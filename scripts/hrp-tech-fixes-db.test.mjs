/**
 * Real PostgreSQL 18 DB & TS-boundary integration tests for the 3 independent
 * technical bug fixes in `20261208090000_hrp_tech_fixes_session_revoke_pm_and_workforce_filter.sql`:
 *
 *   1. Deterministic internal HRP session revocation on admin password reset
 *      (works WITHOUT target JWT for both Web and Mobile cookie sessions).
 *   2. Real runtime PM assignment effectiveness in
 *      `direct_entry_list_project_manager_assignments`,
 *      `direct_entry_list_projects_admin`, and `direct_entry_get_project_admin`.
 *   3. Workforce snapshot `hrp_direct` / `hrp_ctv` / `hrp` / `vendor` channel
 *      filter parity across `overview`, `deep`, `full`, and `direct_entry_reporting_scoped_facts`.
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

import { createAuthSessionResponse } from "../src/lib/auth/auth-session-core.ts";
import { resolveDirectEntrySession } from "../src/lib/auth/direct-entry-session-core.ts";
import { resolveActor } from "../src/lib/auth/direct-entry-v2.ts";
import { runMigrationApply } from "./lib/migration-validation.mjs";

const ROOT = process.cwd();
const MIGRATION_DIR = path.join(ROOT, "supabase", "migrations");

let seq = 1;
let codeSeq = 1;
function nextUuid() {
  return `99800000-0000-4000-8000-${String(seq++).padStart(12, "0")}`;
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

describe("HRP Technical Bug Fixes — Session Revocation, PM Effectiveness & Workforce Filter (PG18)", () => {
  const clients = [];
  let tmpDir = "";
  let pgData = "";
  let pgLog = "";
  let pgCtl = null;
  let port = 0;
  let started = false;
  let db = null;

  let grpByCode = {};
  let OWNER = null;
  let TARGET_HRP = null;
  let PM_USER = null;
  let PM_REC_ID = null;
  let TEAM_A = null;
  let VENDOR_REC_ID = null;
  let VENDOR_TEAM_ID = null;
  let VENDOR_ID = "vnd_tech_fix_01";
  let COLLAB_ID = "ctv_tech_fix_01";
  let PM_PROJECT_ID = "prj_tech_fix_pm";
  let WF_PROJECT_ID = "prj_tech_fix_wf";
  let TODAY_VN = null;

  async function roleRpc(roleName, fnName, args = [], casts = []) {
    const placeholders = args
      .map((_, i) => (casts[i] ? `$${i + 1}::${casts[i]}` : `$${i + 1}`))
      .join(", ");
    await db.query(`begin; set local statement_timeout = '15s'; set local role ${roleName}`);
    try {
      const res = await db.query(`select public.${fnName}(${placeholders}) as data`, args);
      await db.query("commit");
      return res.rows[0]?.data;
    } catch (err) {
      await db.query("rollback").catch(() => {});
      throw err;
    }
  }

  async function serviceRpc(fnName, args = [], casts = []) {
    return roleRpc("service_role", fnName, args, casts);
  }

  async function seedHrpUser({ slug, displayName, groupCode = null, isProtected = false }) {
    const auth = nextUuid();
    const app = nextUuid();
    await db.query("insert into auth.users (id, email) values ($1::uuid, $2)", [
      auth,
      `${slug}@hrpartner.vn`,
    ]);
    await db.query(
      `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
       values ($1::uuid, $2::uuid, $3, true, true, 1)`,
      [app, auth, displayName],
    );
    if (groupCode) {
      await db.query(
        `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason, is_protected, protected_reason)
         values ($1::uuid, $2::uuid, 'ADMIN_ASSIGNMENT', 'Seed test group', $3::boolean, $4)`,
        [grpByCode[groupCode], app, isProtected, isProtected ? "PROTECTED_OWNER_ADMIN" : null],
      );
    }
    return { auth, app };
  }

  async function seedSession(authSubject, createdAtSql, notAfterSql = "pg_catalog.clock_timestamp() + interval '1 day'") {
    const sessionId = nextUuid();
    await db.query(
      `insert into auth.sessions (id, user_id, created_at, not_after)
       values ($1::uuid, $2::uuid, ${createdAtSql}, ${notAfterSql})`,
      [sessionId, authSubject],
    );
    return sessionId;
  }

  function makeLiveActorRepository() {
    return {
      async loadByAuthSubject(authSubject) {
        return serviceRpc("direct_entry_resolve_actor_context", [authSubject], ["uuid"]);
      },
      async verifyInternalSession(authSubject, sessionId) {
        const res = await serviceRpc(
          "direct_entry_verify_internal_session",
          [authSubject, sessionId],
          ["uuid", "uuid"],
        );
        if (res && res.ok === true) return { ok: true };
        if (res && res.reason === "ACTOR_DISABLED") {
          return { ok: false, reason: "ACTOR_DISABLED" };
        }
        return { ok: false, reason: "UNAUTHENTICATED" };
      },
    };
  }

  function makeCookieSessionResolver(authSubject, sessionId, repository) {
    return () =>
      resolveDirectEntrySession({
        resolveActor,
        createClient: () => ({
          auth: {
            async getUser() {
              return { data: { user: { id: authSubject, last_sign_in_at: null } }, error: null };
            },
            async getClaims() {
              return {
                data: {
                  claims: sessionId
                    ? { sub: authSubject, session_id: sessionId }
                    : { sub: authSubject },
                },
                error: null,
              };
            },
          },
        }),
        supabaseUrl: "https://synthetic.supabase.invalid",
        publishableKey: "synthetic-publishable-key",
        cookieStore: { getAll: () => [], set() {} },
        repository,
        at: new Date().toISOString(),
      });
  }

  async function seedSubmittedEntry({
    projectId,
    firstWorkDate,
    recruiterId,
    teamId,
    providerType,
    vendorId = null,
    collaboratorId = null,
    displayName,
    status = "ON",
  }) {
    const entryId = nextUuid();
    const submissionId = nextUuid();
    const candidateId = nextUuid();
    const empCode = `hrp-2026-${String(880000 + codeSeq++).padStart(6, "0")}`;
    await db.query("begin");
    try {
      await db.query("insert into public.direct_entry_candidates (candidate_id) values ($1::uuid)", [
        candidateId,
      ]);
      await db.query(
        "insert into public.direct_entry_submissions (submission_id, created_by_user_id, state) values ($1::uuid, $2::uuid, 'DRAFT')",
        [submissionId, OWNER.app],
      );
      await db.query(
        `insert into public.direct_entries (
           entry_id, submission_id, candidate_id, created_by_user_id, project_id,
           first_work_date, employee_code, worker_details, recruiter_id, team_id,
           provider_type, vendor_id, collaborator_id, labor_type, version
         ) values (
           $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5,
           $6::date, $7, $8::jsonb, $9::uuid, $10::uuid,
           $11, $12, $13, 'TEMPORARY', 1
         )`,
        [
          entryId,
          submissionId,
          candidateId,
          OWNER.app,
          projectId,
          firstWorkDate,
          empCode,
          JSON.stringify(workerDetails(displayName)),
          recruiterId,
          teamId,
          providerType,
          vendorId,
          collaboratorId,
        ],
      );
      await db.query(
        "update public.direct_entry_submissions set state = 'SUBMITTED', submitted_at = now(), version = 2 where submission_id = $1::uuid",
        [submissionId],
      );
      const { rows: [reasonRow] } = await db.query(
        "insert into public.direct_entry_restricted_reasons (actor_user_id, reason_text) values ($1::uuid, 'Seed workforce entry') returning reason_id",
        [OWNER.app],
      );
      await db.query(
        `insert into public.direct_entry_employment_status_events (
           entry_id, status, effective_date, version, actor_user_id, reason_id
         ) values ($1::uuid, $2, $3::date, 1, $4::uuid, $5::uuid)`,
        [entryId, status, firstWorkDate, OWNER.app, reasonRow.reason_id],
      );
      await db.query("commit");
    } catch (err) {
      await db.query("rollback").catch(() => {});
      throw err;
    }
    return entryId;
  }

  before(async () => {
    const initdb = binary("initdb");
    pgCtl = binary("pg_ctl");
    assert.ok(initdb && pgCtl, "PostgreSQL 18 initdb and pg_ctl binaries are required");

    tmpDir = await mkdtemp(path.join(os.tmpdir(), "hrp-tech-fixes-pg18-"));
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
      { ignoreOutput: true, logFile: pgLog },
    );
    started = true;

    db = await connect(port, "hrp-tech-fixes-setup");
    clients.push(db);

    await db.query(
      "create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;" +
        " create schema auth;" +
        " create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}'::jsonb);" +
        " create table auth.sessions (id uuid primary key, user_id uuid not null, created_at timestamptz not null default now(), not_after timestamptz);",
    );

    const databaseUrl = `postgres://postgres@127.0.0.1:${port}/postgres`;
    const applyRes = await runMigrationApply({
      directory: MIGRATION_DIR,
      loadConfig: async () => ({ databaseUrl, projectRef: "pg18hrpfixes", usesPooler: false }),
      createClient: (url) => new Client({ connectionString: url }),
      log: () => {},
    });
    const allMigs = (await readdir(MIGRATION_DIR)).filter((f) => f.endsWith(".sql")).sort();
    assert.equal(applyRes.totalCount, allMigs.length);
    assert.equal(applyRes.appliedCount, allMigs.length);

    const { rows: grps } = await db.query(
      "select group_id::text, code from public.authz_user_groups where active = true",
    );
    grpByCode = Object.fromEntries(grps.map((g) => [g.code, g.group_id]));

    const { rows: [todayRow] } = await db.query(
      "select public.direct_entry_authorization_date()::text as today",
    );
    TODAY_VN = todayRow.today;

    OWNER = await seedHrpUser({
      slug: "owner_tf",
      displayName: "Owner Tech Fixes",
      groupCode: "SYSTEM_ADMIN",
      isProtected: true,
    });
    TARGET_HRP = await seedHrpUser({
      slug: "staff_tf",
      displayName: "Staff Target Reset",
      groupCode: "RECRUITER_OPERATIONS",
    });
    PM_USER = await seedHrpUser({
      slug: "pm_tf",
      displayName: "PM Target User",
      groupCode: "RECRUITER_OPERATIONS",
    });

    TEAM_A = nextUuid();
    await db.query(
      "insert into public.teams (team_id, code, display_name, active) values ($1::uuid, 'TEAM_TF_A', 'Team Tech Fix A', true)",
      [TEAM_A],
    );

    const { rows: [sysVendorTeam] } = await db.query(
      `insert into public.teams (code, display_name, active)
       values ('__system_vendor__', 'Vendor', true)
       on conflict (code) do update set display_name = 'Vendor', active = true
       returning team_id::text`,
    );
    VENDOR_TEAM_ID = sysVendorTeam.team_id;

    PM_REC_ID = nextUuid();
    await db.query(
      "insert into public.recruiters (recruiter_id, display_name, personnel_code, active, version) values ($1::uuid, 'PM Recruiter TF', 'pm_tf', true, 1)",
      [PM_REC_ID],
    );
    await db.query(
      "insert into public.recruiter_provider_memberships (recruiter_id, provider_type, valid_from, is_current) values ($1::uuid, 'hrp', '2025-01-01', true)",
      [PM_REC_ID],
    );
    await db.query(
      "insert into public.recruiter_team_memberships (recruiter_id, team_id, valid_from, is_current) values ($1::uuid, $2::uuid, '2025-01-01', true)",
      [PM_REC_ID, TEAM_A],
    );
    await db.query(
      "insert into public.direct_entry_app_user_recruiter_links (app_user_id, recruiter_id, verified, valid_from, is_current) values ($1::uuid, $2::uuid, true, '2025-01-01', true)",
      [PM_USER.app, PM_REC_ID],
    );

    await db.query(
      "insert into public.vendors (vendor_id, display_name, active, version) values ($1, 'Vendor Tech Fix 01', true, 1)",
      [VENDOR_ID],
    );

    VENDOR_REC_ID = nextUuid();
    await db.query(
      "insert into public.recruiters (recruiter_id, display_name, active, version) values ($1::uuid, 'Vendor Recruiter TF', true, 1)",
      [VENDOR_REC_ID],
    );
    await db.query(
      "insert into public.recruiter_provider_memberships (recruiter_id, provider_type, vendor_id, valid_from, is_current) values ($1::uuid, 'vendor', $2, '2025-01-01', true)",
      [VENDOR_REC_ID, VENDOR_ID],
    );

    await db.query(
      "insert into public.collaborators (collaborator_id, display_name, active, version) values ($1, 'CTV Tech Fix 01', true, 1)",
      [COLLAB_ID],
    );

    await db.query(
      "insert into public.direct_entry_projects (project_id, display_name, active, version) values ($1, 'Project Tech Fix PM', true, 1), ($2, 'Project Tech Fix WF', true, 1)",
      [PM_PROJECT_ID, WF_PROJECT_ID],
    );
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
      await rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
    }
  });

  it("Fix 1: deterministic HRP session revocation on admin RESET_PASSWORD works without target JWT for Web & Mobile", async () => {
    // 0. ACL & SECURITY DEFINER posture for new RPC
    const { rows: [rpcMeta] } = await db.query(
      `select p.prosecdef,
              p.proconfig,
              pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec,
              pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
              pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
              pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec
         from pg_catalog.pg_proc p
        where p.oid = 'public.direct_entry_verify_internal_session(uuid, uuid)'::pg_catalog.regprocedure`,
    );
    assert.equal(rpcMeta.prosecdef, true);
    assert.ok(rpcMeta.proconfig.includes("search_path=pg_catalog, public"));
    assert.equal(rpcMeta.svc_exec, true);
    assert.equal(rpcMeta.anon_exec, false);
    assert.equal(rpcMeta.auth_exec, false);
    assert.equal(rpcMeta.pub_exec, false);

    // 1. Seed pre-reset Web & Mobile cookie sessions
    const oldWebSession = await seedSession(
      TARGET_HRP.auth,
      "pg_catalog.clock_timestamp() - interval '5 minutes'",
    );
    const oldMobileSession = await seedSession(
      TARGET_HRP.auth,
      "pg_catalog.clock_timestamp() - interval '2 minutes'",
    );

    const ctxBefore = await serviceRpc("direct_entry_resolve_actor_context", [TARGET_HRP.auth], ["uuid"]);
    assert.equal("session_revoked_before" in ctxBefore, false);
    assert.equal(ctxBefore.session_revoked_before, undefined);

    const repo = makeLiveActorRepository();
    const preWebRes = await createAuthSessionResponse(
      makeCookieSessionResolver(TARGET_HRP.auth, oldWebSession, repo),
    );
    assert.equal(preWebRes.status, 200);
    const preWebJson = await preWebRes.json();
    assert.equal(preWebJson.ok, true);
    assert.deepEqual(
      Object.keys(preWebJson.actor).sort(),
      ["app_user_id", "capabilities", "display_name", "scopes", "self_recruiter_suggestion"],
      "actorProjection keys remain byte-for-byte unchanged and never expose session_revoked_before",
    );

    // 2. FAILED reset must NOT stamp session_revoked_before
    const failedIntent = await serviceRpc(
      "direct_entry_account_operation_begin",
      [OWNER.auth, OWNER.app, "RESET_PASSWORD", null, null, TARGET_HRP.app, "failed reset probe", nextUuid()],
      ["uuid", "uuid", "text", "text", "text", "uuid", "text", "text"],
    );
    await serviceRpc(
      "direct_entry_account_operation_claim",
      [OWNER.auth, OWNER.app, failedIntent.intent_id, failedIntent.intent_token],
      ["uuid", "uuid", "uuid", "uuid"],
    );
    await serviceRpc(
      "direct_entry_account_operation_finish",
      [OWNER.auth, OWNER.app, failedIntent.intent_id, "FAILED", "auth_error"],
      ["uuid", "uuid", "uuid", "text", "text"],
    );
    const ctxAfterFail = await serviceRpc("direct_entry_resolve_actor_context", [TARGET_HRP.auth], ["uuid"]);
    assert.equal("session_revoked_before" in ctxAfterFail, false, "FAILED reset must not stamp session_revoked_before");
    assert.equal(ctxAfterFail.session_revoked_before, undefined, "FAILED reset must not revoke sessions");

    // 3. Admin completes RESET_PASSWORD -> APPLIED without any target JWT
    const appliedIntent = await serviceRpc(
      "direct_entry_account_operation_begin",
      [OWNER.auth, OWNER.app, "RESET_PASSWORD", null, null, TARGET_HRP.app, "admin password reset", nextUuid()],
      ["uuid", "uuid", "text", "text", "text", "uuid", "text", "text"],
    );
    await serviceRpc(
      "direct_entry_account_operation_claim",
      [OWNER.auth, OWNER.app, appliedIntent.intent_id, appliedIntent.intent_token],
      ["uuid", "uuid", "uuid", "uuid"],
    );
    const finishRes = await serviceRpc(
      "direct_entry_account_operation_finish",
      [OWNER.auth, OWNER.app, appliedIntent.intent_id, "APPLIED", null],
      ["uuid", "uuid", "uuid", "text", "text"],
    );
    assert.equal(finishRes.state, "APPLIED");
    assert.equal(typeof finishRes.session_revoked_before, "string");

    // Audit event records session_revoked_before in changed_fields
    const { rows: [auditRow] } = await db.query(
      "select changed_fields from public.direct_entry_audit_events where resource_ref = $1 and action = 'account_operation_finish'",
      [appliedIntent.intent_id],
    );
    assert.deepEqual(auditRow.changed_fields, ["session_revoked_before"]);

    // Internal actor context carries non-null session_revoked_before
    const ctxAfterReset = await serviceRpc("direct_entry_resolve_actor_context", [TARGET_HRP.auth], ["uuid"]);
    assert.equal(typeof ctxAfterReset.session_revoked_before, "string");

    // 4. Direct RPC verification checks: old Web, old Mobile, missing session_id, expired session -> rejected
    assert.deepEqual(
      await serviceRpc("direct_entry_verify_internal_session", [TARGET_HRP.auth, oldWebSession], ["uuid", "uuid"]),
      { ok: false, reason: "UNAUTHENTICATED" },
    );
    assert.deepEqual(
      await serviceRpc("direct_entry_verify_internal_session", [TARGET_HRP.auth, oldMobileSession], ["uuid", "uuid"]),
      { ok: false, reason: "UNAUTHENTICATED" },
    );
    assert.deepEqual(
      await serviceRpc("direct_entry_verify_internal_session", [TARGET_HRP.auth, null], ["uuid", "uuid"]),
      { ok: false, reason: "UNAUTHENTICATED" },
    );
    const expiredPostResetSession = await seedSession(
      TARGET_HRP.auth,
      "pg_catalog.clock_timestamp() + interval '1 second'",
      "pg_catalog.clock_timestamp() - interval '1 second'",
    );
    assert.deepEqual(
      await serviceRpc(
        "direct_entry_verify_internal_session",
        [TARGET_HRP.auth, expiredPostResetSession],
        ["uuid", "uuid"],
      ),
      { ok: false, reason: "UNAUTHENTICATED" },
    );

    // 5. New post-reset session -> ACCEPTED by RPC
    const newSession = await seedSession(
      TARGET_HRP.auth,
      "pg_catalog.clock_timestamp() + interval '1 second'",
    );
    const verifyNew = await serviceRpc(
      "direct_entry_verify_internal_session",
      [TARGET_HRP.auth, newSession],
      ["uuid", "uuid"],
    );
    assert.equal(verifyNew.ok, true);
    assert.equal(typeof verifyNew.session_created_at, "string");

    // 6. Full TS resolveDirectEntrySession + createAuthSessionResponse (Web / Mobile / protected API style)
    const oldWebSessionRes = await createAuthSessionResponse(
      makeCookieSessionResolver(TARGET_HRP.auth, oldWebSession, repo),
    );
    assert.equal(oldWebSessionRes.status, 401);
    assert.deepEqual(await oldWebSessionRes.json(), { ok: false, code: "AUTH_UNAUTHENTICATED" });

    const oldMobileApiSession = await makeCookieSessionResolver(
      TARGET_HRP.auth,
      oldMobileSession,
      repo,
    )();
    assert.deepEqual(oldMobileApiSession.actor, { ok: false, reason: "UNAUTHENTICATED" });

    const missingSidApiSession = await makeCookieSessionResolver(
      TARGET_HRP.auth,
      null,
      repo,
    )();
    assert.deepEqual(missingSidApiSession.actor, { ok: false, reason: "UNAUTHENTICATED" });

    const newSessionRes = await createAuthSessionResponse(
      makeCookieSessionResolver(TARGET_HRP.auth, newSession, repo),
    );
    assert.equal(newSessionRes.status, 200);
    const newSessionJson = await newSessionRes.json();
    assert.equal(newSessionJson.ok, true);
    assert.equal(newSessionJson.actor.app_user_id, TARGET_HRP.app);
    assert.equal("session_revoked_before" in newSessionJson.actor, false);
    assert.deepEqual(
      Object.keys(newSessionJson.actor).sort(),
      ["app_user_id", "capabilities", "display_name", "scopes", "self_recruiter_suggestion"],
    );

    // 7. Disabled actor returns ACTOR_DISABLED from direct_entry_verify_internal_session
    await db.query("update public.direct_entry_app_users set enabled = false where app_user_id = $1::uuid", [
      TARGET_HRP.app,
    ]);
    assert.deepEqual(
      await serviceRpc("direct_entry_verify_internal_session", [TARGET_HRP.auth, newSession], ["uuid", "uuid"]),
      { ok: false, reason: "ACTOR_DISABLED" },
    );
    await db.query("update public.direct_entry_app_users set enabled = true where app_user_id = $1::uuid", [
      TARGET_HRP.app,
    ]);
  });

  it("Fix 2: PM assignment effective flag and active_assignment_count match runtime authority across disable/inactive/unlink/restore", async () => {
    const assigned = await serviceRpc(
      "direct_entry_assign_project_manager",
      [OWNER.auth, OWNER.app, PM_PROJECT_ID, PM_REC_ID, TODAY_VN, 1, "assign PM tech fix", nextUuid()],
      ["uuid", "uuid", "text", "uuid", "date", "integer", "text", "text"],
    );
    assert.equal(assigned.already_assigned, false);

    async function assertPmState(expectedEffective, label) {
      const expectedCount = expectedEffective ? 1 : 0;
      const listPm = await serviceRpc(
        "direct_entry_list_project_manager_assignments",
        [OWNER.auth, OWNER.app, PM_PROJECT_ID, false],
        ["uuid", "uuid", "text", "boolean"],
      );
      const listPmHistory = await serviceRpc(
        "direct_entry_list_project_manager_assignments",
        [OWNER.auth, OWNER.app, PM_PROJECT_ID, true],
        ["uuid", "uuid", "text", "boolean"],
      );
      const listProjects = await serviceRpc(
        "direct_entry_list_projects_admin",
        [OWNER.auth, OWNER.app, true],
        ["uuid", "uuid", "boolean"],
      );
      const getProject = await serviceRpc(
        "direct_entry_get_project_admin",
        [OWNER.auth, OWNER.app, PM_PROJECT_ID],
        ["uuid", "uuid", "text"],
      );
      const { rows: [runtimeRow] } = await db.query(
        "select public.direct_entry_project_assignment_effective($1::uuid, $2::text) as eff",
        [PM_USER.app, PM_PROJECT_ID],
      );

      const projRow = listProjects.projects.find((p) => p.project_id === PM_PROJECT_ID);
      assert.ok(projRow, `${label}: project present in list_projects_admin`);
      assert.equal(runtimeRow.eff, expectedEffective, `${label}: runtime helper matches`);
      assert.equal(listPm.active_assignment_count, expectedCount, `${label}: list_assignments active_assignment_count`);
      assert.equal(projRow.active_assignment_count, expectedCount, `${label}: list_projects_admin active_assignment_count`);
      assert.equal(getProject.active_assignment_count, expectedCount, `${label}: get_project_admin active_assignment_count`);

      const row = listPmHistory.assignments.find((a) => a.assignment_id === assigned.assignment_id);
      assert.ok(row, `${label}: assignment present in history`);
      assert.equal(row.effective, expectedEffective, `${label}: assignment.effective matches`);
    }

    // Baseline: active PM
    await assertPmState(true, "baseline active PM");

    // 1. Disable PM user account -> effective=false, active_assignment_count=0
    await db.query("update public.direct_entry_app_users set enabled = false where app_user_id = $1::uuid", [
      PM_USER.app,
    ]);
    await assertPmState(false, "after disabling PM account");

    // Restore enabled + link is_current (trigger cleared is_current on disable)
    await db.query("update public.direct_entry_app_users set enabled = true where app_user_id = $1::uuid", [
      PM_USER.app,
    ]);
    await db.query(
      "update public.direct_entry_app_user_recruiter_links set is_current = true, suspended_by_account_disable = false where app_user_id = $1::uuid and recruiter_id = $2::uuid",
      [PM_USER.app, PM_REC_ID],
    );
    await assertPmState(true, "after re-enabling PM account");

    // 2. Deactivate recruiter -> effective=false, active_assignment_count=0
    await db.query("update public.recruiters set active = false where recruiter_id = $1::uuid", [
      PM_REC_ID,
    ]);
    await assertPmState(false, "after deactivating PM recruiter");

    // Restore recruiter active + link + assignment current marker (trigger cleared them on deactivate)
    await db.query("update public.recruiters set active = true where recruiter_id = $1::uuid", [
      PM_REC_ID,
    ]);
    await db.query(
      "update public.direct_entry_app_user_recruiter_links set is_current = true where app_user_id = $1::uuid and recruiter_id = $2::uuid",
      [PM_USER.app, PM_REC_ID],
    );
    await db.query(
      "update public.direct_entry_project_manager_assignments set is_current = true where assignment_id = $1::uuid",
      [assigned.assignment_id],
    );
    await assertPmState(true, "after reactivating PM recruiter");

    // 3. Unlink recruiter -> effective=false, active_assignment_count=0
    await db.query(
      "update public.direct_entry_app_user_recruiter_links set is_current = false, valid_to = $3::date where app_user_id = $1::uuid and recruiter_id = $2::uuid",
      [PM_USER.app, PM_REC_ID, TODAY_VN],
    );
    await assertPmState(false, "after unlinking PM recruiter");

    // Restore link -> effective=true, active_assignment_count=1
    await db.query(
      "update public.direct_entry_app_user_recruiter_links set is_current = true, valid_to = null where app_user_id = $1::uuid and recruiter_id = $2::uuid",
      [PM_USER.app, PM_REC_ID],
    );
    await assertPmState(true, "after restoring PM recruiter link");
  });

  it("Fix 3: workforce snapshot overview & deep modes filter hrp_direct, hrp_ctv, hrp, and vendor matching scoped facts", async () => {
    const workDate = "2026-04-10";
    // Seed 2 hrp_direct, 1 hrp_ctv, 1 vendor submitted ON entries
    await seedSubmittedEntry({
      projectId: WF_PROJECT_ID,
      firstWorkDate: workDate,
      recruiterId: PM_REC_ID,
      teamId: TEAM_A,
      providerType: "hrp",
      collaboratorId: null,
      displayName: "WF Direct 1",
    });
    await seedSubmittedEntry({
      projectId: WF_PROJECT_ID,
      firstWorkDate: workDate,
      recruiterId: PM_REC_ID,
      teamId: TEAM_A,
      providerType: "hrp",
      collaboratorId: null,
      displayName: "WF Direct 2",
    });
    await seedSubmittedEntry({
      projectId: WF_PROJECT_ID,
      firstWorkDate: workDate,
      recruiterId: PM_REC_ID,
      teamId: TEAM_A,
      providerType: "hrp",
      collaboratorId: COLLAB_ID,
      displayName: "WF CTV 1",
    });
    await seedSubmittedEntry({
      projectId: WF_PROJECT_ID,
      firstWorkDate: workDate,
      recruiterId: VENDOR_REC_ID,
      teamId: VENDOR_TEAM_ID,
      providerType: "vendor",
      vendorId: VENDOR_ID,
      collaboratorId: null,
      displayName: "WF Vendor 1",
    });

    const cases = [
      { provider: "hrp_direct", expected: 2 },
      { provider: "hrp_ctv", expected: 1 },
      { provider: "hrp", expected: 3 },
      { provider: "vendor", expected: 1 },
      { provider: null, expected: 4 },
    ];

    for (const { provider, expected } of cases) {
      const baseFilters = {
        from: "2026-04-01",
        to: "2026-04-30",
        project: "project tech fix wf",
        ...(provider ? { provider } : {}),
      };

      const factsRes = await serviceRpc(
        "direct_entry_reporting_scoped_facts",
        [OWNER.auth, OWNER.app, JSON.stringify(baseFilters)],
        ["uuid", "uuid", "jsonb"],
      );
      const factsCount = factsRes.facts.length;
      assert.equal(factsCount, expected, `scoped_facts count for provider=${provider ?? "ALL"}`);

      const overviewRes = await serviceRpc(
        "direct_entry_workforce_reporting_scoped",
        [OWNER.auth, OWNER.app, JSON.stringify({ ...baseFilters, mode: "overview" })],
        ["uuid", "uuid", "jsonb"],
      );
      assert.equal(
        overviewRes.snapshot.eligible_episode_total,
        expected,
        `workforce overview eligible_episode_total for provider=${provider ?? "ALL"}`,
      );
      assert.equal(
        overviewRes.snapshot.on_count,
        expected,
        `workforce overview on_count for provider=${provider ?? "ALL"}`,
      );
      assert.equal(
        overviewRes.snapshot.eligible_episode_total,
        factsCount,
        `workforce overview matches scoped_facts for provider=${provider ?? "ALL"}`,
      );

      // Also verify overview without from/to (the else branch in overview mode)
      const overviewAllTimeRes = await serviceRpc(
        "direct_entry_workforce_reporting_scoped",
        [
          OWNER.auth,
          OWNER.app,
          JSON.stringify({
            project: "project tech fix wf",
            as_of: "2026-04-30",
            mode: "overview",
            ...(provider ? { provider } : {}),
          }),
        ],
        ["uuid", "uuid", "jsonb"],
      );
      assert.equal(
        overviewAllTimeRes.snapshot.eligible_episode_total,
        expected,
        `workforce overview (all-time branch) for provider=${provider ?? "ALL"}`,
      );

      const deepRes = await serviceRpc(
        "direct_entry_workforce_reporting_scoped",
        [OWNER.auth, OWNER.app, JSON.stringify({ ...baseFilters, mode: "deep" })],
        ["uuid", "uuid", "jsonb"],
      );
      assert.equal(
        deepRes.snapshot.eligible_episode_total,
        expected,
        `workforce deep eligible_episode_total for provider=${provider ?? "ALL"}`,
      );
      assert.equal(
        deepRes.snapshot.on_count,
        expected,
        `workforce deep on_count for provider=${provider ?? "ALL"}`,
      );
      assert.equal(
        deepRes.snapshot.eligible_episode_total,
        factsCount,
        `workforce deep matches scoped_facts for provider=${provider ?? "ALL"}`,
      );
    }
  });
});
