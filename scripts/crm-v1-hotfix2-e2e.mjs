/**
 * CRM V1 Hotfix 2 (Header Megaphone & Unified Bell, 4-Column Responsive Kanban with Expanded
 * Left Sidebar & Zero "Hẹn ra cổng", Offboarding Phone Filter & Vietnamese Copy, PM
 * PROJECT_APPOINTMENT Bell Alert & Today Card, Cross-Project Guard & Attribution Disputes UI)
 * — Self-Contained Real PG18 (319+ migrations) + Next.js + Headless Chrome CDP E2E Suite.
 *
 * Output directory is configured via `CRM_HOTFIX2_E2E_OUT_DIR`
 * (defaults to `path.join(os.tmpdir(), "crm-hotfix2-e2e")`).
 */
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash, createSign, generateKeyPairSync } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import pg from "pg";

import { runMigrationApply } from "./lib/migration-validation.mjs";

const { Client, Pool } = pg;

const WORKSPACE = path.resolve(import.meta.dirname, "..");
const MIGRATION_DIR = path.join(WORKSPACE, "supabase", "migrations");
const DEFAULT_OUT_DIR = path.join(os.tmpdir(), "crm-hotfix2-e2e");
const OUT_DIR = process.env.CRM_HOTFIX2_E2E_OUT_DIR || DEFAULT_OUT_DIR;

function resolveChromePath() {
  const candidates = [
    process.env.CRM_HOTFIX2_E2E_CHROME_PATH,
    process.env.CRM_PHASE4_E2E_CHROME_PATH,
    process.env.CRM_E2E_CHROME_PATH,
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ].filter(Boolean);
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  return candidates[0] || "";
}

const CHROME_PATH = resolveChromePath();
mkdirSync(OUT_DIR, { recursive: true });

// Deterministic local-only test secrets for ephemeral E2E server
const TEST_TOKEN_ENCRYPTION_KEY =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const TEST_CRON_SECRET = "e2e-hotfix2-cron-secret-2026";
const ZALO_EXT_ID = "oa_e2e_hf2_001";
const ZALO_APP_ID = "zalo_app_e2e_hf2";

const checks = [];
const overflowChecks = [];
const kanbanMetrics = [];
const screenshots = [];
const allSessions = [];

function record(name, ok, detail) {
  const entry = { name, ok: ok === true, ...(detail !== undefined ? { detail } : {}) };
  checks.push(entry);
  console.log(
    `${entry.ok ? "PASS" : "FAIL"} | ${name}${detail !== undefined ? ` | ${JSON.stringify(detail)}` : ""}`,
  );
  if (!entry.ok) {
    throw new Error(`E2E check failed: ${name} -> ${JSON.stringify(detail)}`);
  }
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
  assert.equal(
    result.status,
    0,
    `${path.basename(file)} failed:\n${result.stderr || result.stdout}`,
  );
}

async function freePort() {
  const srv = net.createServer();
  await new Promise((resolve, reject) => {
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", resolve);
  });
  const { port } = srv.address();
  await new Promise((resolve) => srv.close(resolve));
  return port;
}

let seq = 1;
const nextUuid = () => `cf200000-0000-4000-8000-${String(seq++).padStart(12, "0")}`;
const nextIdem = (prefix = "hf2e2e") => `${prefix}_${String(seq++).padStart(6, "0")}_1234567890`;
const sha256 = (text) => createHash("sha256").update(text, "utf8").digest("hex");

// RSA JWT issuer for local Supabase Auth mock
const { publicKey: jwtPublicKey, privateKey: jwtPrivateKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
});
const jwtPublicJwk = {
  ...jwtPublicKey.export({ format: "jwk" }),
  kid: "crm-hotfix2-e2e-kid-1",
  alg: "RS256",
  use: "sig",
};

function makeJwt(sub, sessionId) {
  const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url");
  const signingInput =
    b64({ alg: "RS256", typ: "JWT", kid: "crm-hotfix2-e2e-kid-1" }) +
    "." +
    b64({
      sub,
      session_id: sessionId,
      aud: "authenticated",
      role: "authenticated",
      exp: Math.floor(Date.now() / 1000) + 7200,
    });
  const sig = createSign("RSA-SHA256")
    .update(signingInput)
    .sign(jwtPrivateKey)
    .toString("base64url");
  return `${signingInput}.${sig}`;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function mapPgErrorToHttp(err) {
  const code = String(err?.code ?? "");
  if (code === "PT409" || code === "23505" || code === "40001") return 409;
  if (code === "PT403" || code === "42501") return 403;
  if (code === "P0002" || code === "PT404") return 404;
  if (code === "PT400" || code === "22023" || code === "23514") return 400;
  return 500;
}

const ident = (name) => `"${String(name).replace(/"/g, '""')}"`;

let pgData = "";
let pgLog = "";
let tmpDir = "";
let chromeProfileDir = "";
let pgCtl = null;
let pgStarted = false;
let pool = null;
let supabaseServer = null;
let nextChild = null;
let chromeChild = null;
let browserWs = null;
let cleaning = false;
let runError = null;

function collectTelemetry() {
  const pageErrors = [];
  const consoleErrors = [];
  const http5xx = [];
  const bodHttp403 = [];
  for (const s of allSessions) {
    for (const e of s.allPageErrors) pageErrors.push({ session: s.label, error: e });
    for (const e of s.allConsoleErrors) consoleErrors.push({ session: s.label, error: e });
    for (const e of s.allResponses5xx) http5xx.push({ session: s.label, ...e });
    if (s.label === "bodViewer") {
      for (const e of s.allResponses403) bodHttp403.push({ session: s.label, ...e });
    }
  }
  return {
    page_error_count: pageErrors.length,
    console_error_count: consoleErrors.length,
    http_5xx_count: http5xx.length,
    bod_http_403_count: bodHttp403.length,
    page_errors: pageErrors,
    console_errors: consoleErrors,
    http_5xx: http5xx,
    bod_http_403: bodHttp403,
  };
}

function writeSummaryFile() {
  const telemetry = collectTelemetry();
  const maxOverflowPx = overflowChecks.reduce(
    (max, item) => Math.max(max, item.overflowPx ?? 0),
    0,
  );
  const summary = {
    passed:
      runError === null &&
      checks.length > 0 &&
      checks.every((c) => c.ok) &&
      maxOverflowPx === 0 &&
      telemetry.page_error_count === 0 &&
      telemetry.console_error_count === 0 &&
      telemetry.http_5xx_count === 0 &&
      telemetry.bod_http_403_count === 0,
    error: runError ? String(runError?.stack || runError) : null,
    passed_cases: checks.filter((c) => c.ok).length,
    total_cases: checks.length,
    max_overflow_px: maxOverflowPx,
    kanban_metrics: kanbanMetrics,
    overflow_checks: overflowChecks,
    telemetry,
    screenshots,
    cases: checks,
  };
  const summaryPath = path.join(OUT_DIR, "e2e-summary.json");
  writeFileSync(summaryPath, JSON.stringify(summary, null, 2), "utf8");
  return { summaryPath, summary };
}

async function cleanup() {
  if (cleaning) return;
  cleaning = true;
  try {
    if (browserWs) browserWs.close();
  } catch {}
  for (const child of [chromeChild, nextChild]) {
    if (child && child.exitCode === null) {
      try {
        if (process.platform === "win32" && child.pid) {
          spawnSync("taskkill", ["/F", "/T", "/PID", String(child.pid)], {
            windowsHide: true,
            stdio: "ignore",
          });
        } else {
          child.kill("SIGKILL");
        }
      } catch {}
    }
  }
  try {
    if (supabaseServer) await new Promise((r) => supabaseServer.close(() => r()));
  } catch {}
  try {
    if (pool) await pool.end();
  } catch {}
  if (pgStarted && pgCtl && pgData) {
    try {
      spawnSync(pgCtl, ["-D", pgData, "-m", "immediate", "stop"], {
        windowsHide: true,
        stdio: "ignore",
      });
    } catch {}
  }
  for (const dir of [chromeProfileDir, tmpDir]) {
    if (dir) {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {}
    }
  }
}

for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, async () => {
    await cleanup();
    process.exit(130);
  });
}

try {
  const initdb = binary("initdb");
  pgCtl = binary("pg_ctl");
  assert.ok(initdb && pgCtl, "PostgreSQL 18 binaries (initdb/pg_ctl) are required");
  assert.ok(CHROME_PATH && existsSync(CHROME_PATH), `Chrome not found at ${CHROME_PATH}`);

  tmpDir = mkdtempSync(path.join(os.tmpdir(), "crm-hotfix2-e2e-pg18-"));
  pgData = path.join(tmpDir, "data");
  pgLog = path.join(tmpDir, "postgres.log");
  chromeProfileDir = mkdtempSync(path.join(os.tmpdir(), "crm-hotfix2-e2e-cdp-"));

  const pgPort = await freePort();
  const supaPort = await freePort();
  const nextPort = await freePort();

  runBin(initdb, [
    "-D",
    pgData,
    "-U",
    "postgres",
    "-A",
    "trust",
    "--encoding=UTF8",
    "--locale=C",
  ]);
  runBin(
    pgCtl,
    [
      "-D",
      pgData,
      "-l",
      pgLog,
      "-o",
      `-p ${pgPort} -k "" -c listen_addresses=127.0.0.1`,
      "start",
    ],
    { ignoreOutput: true },
  );
  pgStarted = true;

  const dbUrl = `postgres://postgres@127.0.0.1:${pgPort}/postgres`;
  const setupClient = new Client({ connectionString: dbUrl });
  await setupClient.connect();
  await setupClient.query(
    "create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;",
  );
  await setupClient.query(
    "create schema if not exists auth;" +
      " create table if not exists auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}'::jsonb);" +
      " create table if not exists auth.sessions (id uuid primary key, user_id uuid not null, created_at timestamptz not null default now(), not_after timestamptz);",
  );
  await setupClient.end();

  const applyRes = await runMigrationApply({
    directory: MIGRATION_DIR,
    loadConfig: async () => ({ databaseUrl: dbUrl, projectRef: "crmhf2e2e", usesPooler: false }),
    createClient: (url) => new Client({ connectionString: url }),
    log: () => {},
    errorLog: (m) => console.error(m),
  });
  record("0a. Ephemeral PG18 started & all 319+ migrations applied", applyRes.appliedCount >= 319, {
    pgPort,
    appliedCount: applyRes.appliedCount,
  });

  pool = new Pool({
    host: "127.0.0.1",
    port: pgPort,
    user: "postgres",
    database: "postgres",
    max: 14,
    connectionTimeoutMillis: 5000,
  });

  async function rpcDirect(fn, args, casts) {
    const placeholders = args.map((_, i) => `$${i + 1}::${casts[i]}`).join(", ");
    const c = await pool.connect();
    try {
      await c.query("begin");
      await c.query("set local statement_timeout = '15s'");
      await c.query("set local role service_role");
      const { rows } = await c.query(`select public.${ident(fn)}(${placeholders}) as res`, args);
      await c.query("commit");
      return rows[0]?.res;
    } catch (err) {
      await c.query("rollback").catch(() => {});
      throw err;
    } finally {
      c.release();
    }
  }

  // Introspect all public.* functions for live PostgREST RPC shim
  const { rows: procRows } = await pool.query(`
    select p.proname,
           p.proretset,
           coalesce(p.proargnames, array[]::text[]) as arg_names,
           coalesce(p.proargmodes::text[], array[]::text[]) as arg_modes,
           array(
             select pg_catalog.format_type(t, null)
             from unnest(coalesce(p.proallargtypes, p.proargtypes::oid[])) as t
           ) as arg_types
    from pg_catalog.pg_proc p
    where p.pronamespace = 'public'::regnamespace
      and p.prokind = 'f'
  `);
  const rpcCatalog = new Map();
  for (const row of procRows) {
    const paramTypes = {};
    const modes = row.arg_modes;
    for (let i = 0; i < row.arg_types.length; i += 1) {
      const mode = modes.length > 0 ? modes[i] : "i";
      if (mode === "i" || mode === "b" || mode === "v") {
        const name = row.arg_names[i];
        if (name) paramTypes[name] = row.arg_types[i];
      }
    }
    const list = rpcCatalog.get(row.proname) || [];
    list.push({ proretset: row.proretset, paramTypes });
    rpcCatalog.set(row.proname, list);
  }

  // =========================================================================
  // Seed Actors, Projects, PMs, Appearance (LEFT SIDEBAR + Glass Skin), Leads
  // =========================================================================
  const OWNER = {
    auth: "cf210000-0000-4000-8000-000000000001",
    app: "cf210000-0000-4000-8000-000000000002",
    session: "cf210000-0000-4000-8000-000000000003",
    email: "owner.hf2e2e@hrpartner.vn",
    displayName: "Owner HF2 E2E",
  };
  await pool.query("insert into auth.users (id, email) values ($1::uuid, $2)", [
    OWNER.auth,
    OWNER.email,
  ]);
  await pool.query(
    `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
     values ($1::uuid, $2::uuid, $3, true, true, 1)`,
    [OWNER.app, OWNER.auth, OWNER.displayName],
  );
  await pool.query(
    `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason)
     select g.group_id, $1::uuid, 'ADMIN_ASSIGNMENT', 'Seed HF2 E2E full admin'
       from public.authz_user_groups g where g.code = 'SYSTEM_ADMIN'`,
    [OWNER.app],
  );

  const { rows: [dateRow] } = await pool.query(
    "select public.direct_entry_authorization_date()::text as today, (public.direct_entry_authorization_date() + 1)::text as tomorrow",
  );
  const todayVn = dateRow.today;
  const tomorrowVn = dateRow.tomorrow;

  const { rows: depts } = await pool.query(
    "select department_id::text, system_key from public.organization_departments where system_key is not null",
  );
  const deptByKey = Object.fromEntries(depts.map((d) => [d.system_key, d.department_id]));

  async function seedUser(prefix, displayName, { withPerson = true, deptKey = "MARKETING" } = {}) {
    const auth = nextUuid();
    const app = nextUuid();
    const session = nextUuid();
    const email = `${prefix}@hrpartner.vn`;
    await pool.query("insert into auth.users (id, email) values ($1::uuid, $2)", [auth, email]);
    await pool.query(
      `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
       values ($1::uuid, $2::uuid, $3, true, true, 1)`,
      [app, auth, displayName],
    );
    if (withPerson) {
      const personId = nextUuid();
      const empCode = `HF2${String(9500 + seq).padStart(4, "0")}`;
      await pool.query(
        `insert into public.organization_persons (person_id, employee_code, full_name, status, version)
         values ($1::uuid, $2, $3, 'ACTIVE', 1)`,
        [personId, empCode, displayName],
      );
      await pool.query(
        `insert into public.organization_account_person_links (app_user_id, person_id, started_at, source_kind, reason)
         values ($1::uuid, $2::uuid, '2026-01-01T00:00:00Z', 'ADMIN_MUTATION', 'Seed HF2 E2E person link')`,
        [app, personId],
      );
      const deptId = deptByKey[deptKey] ?? deptByKey.MARKETING ?? deptByKey.RECRUITMENT;
      if (deptId) {
        await pool.query(
          `insert into public.organization_person_department_memberships (person_id, department_id, started_at, reason)
           values ($1::uuid, $2::uuid, '2026-01-01T00:00:00Z', 'Seed HF2 E2E dept membership')`,
          [personId, deptId],
        );
      }
    }
    return { auth, app, session, email, displayName };
  }

  async function createCrmGroupAndAssign(code, name, roleCode, members) {
    const idem = nextUuid();
    const deptId = deptByKey.MARKETING ?? deptByKey.RECRUITMENT;
    const grp = await rpcDirect(
      "direct_entry_authz_create_group_admin",
      [
        OWNER.auth,
        OWNER.app,
        code,
        name,
        `Nhóm ${roleCode}`,
        deptId,
        null,
        [],
        JSON.stringify([{ module_code: "crm", role_code: roleCode }]),
        `Seed ${roleCode}`,
        idem,
        sha256(`grp:${code}:${idem}`),
      ],
      [
        "uuid", "uuid", "text", "text", "text", "uuid",
        "uuid", "text[]", "jsonb", "text", "uuid", "text",
      ],
    );
    const groupId = grp.group?.group_id ?? grp.group_id;
    for (const m of members) {
      const aIdem = nextUuid();
      await rpcDirect(
        "direct_entry_authz_assign_group_member_admin",
        [
          OWNER.auth,
          OWNER.app,
          m.app,
          groupId,
          1,
          `Assign ${roleCode}`,
          aIdem,
          sha256(`mem:${m.app}:${groupId}:${aIdem}`),
        ],
        ["uuid", "uuid", "uuid", "uuid", "integer", "text", "uuid", "text"],
      );
    }
    return groupId;
  }

  const crmAdmin = await seedUser("hf2.admin", "CRM Admin HF2", { deptKey: "MARKETING" });
  const bodViewer = await seedUser("hf2.bod", "BOD Viewer HF2", { withPerson: false });
  const manager = await seedUser("hf2.manager", "CRM Manager HF2", { deptKey: "MARKETING" });
  const agentA = await seedUser("hf2.agenta", "NVTD Agent A", { deptKey: "RECRUITMENT" });
  const agentB = await seedUser("hf2.agentb", "NVTD Agent B", { deptKey: "RECRUITMENT" });
  const pmCrm = await seedUser("hf2.pmcrm", "QLDA Có CRM", { deptKey: "RECRUITMENT" });
  const pmPure = await seedUser("hf2.pmpure", "QLDA Thuần Không CRM", { deptKey: "RECRUITMENT" });

  await createCrmGroupAndAssign("HF2_ADMIN_GRP", "Nhóm Quản trị CRM HF2", "CRM_ADMIN", [crmAdmin]);
  await createCrmGroupAndAssign("HF2_BOD_GRP", "Nhóm BOD 0-PII HF2", "CRM_BOD_VIEWER", [bodViewer]);
  await createCrmGroupAndAssign("HF2_MGR_GRP", "Nhóm Quản lý CRM HF2", "CRM_MANAGER", [manager]);
  await createCrmGroupAndAssign("HF2_AGENT_GRP", "Nhóm Chuyên viên CRM HF2", "CRM_AGENT", [
    agentA,
    agentB,
    pmCrm,
  ]);

  const ACTORS = { owner: OWNER, crmAdmin, bodViewer, manager, agentA, agentB, pmCrm, pmPure };
  const tokens = Object.fromEntries(
    Object.entries(ACTORS).map(([k, a]) => [k, makeJwt(a.auth, a.session)]),
  );

  function buildAuthCookieValue(roleKey) {
    const a = ACTORS[roleKey];
    const sessionObj = {
      access_token: tokens[roleKey],
      refresh_token: `mock-refresh-${roleKey}`,
      token_type: "bearer",
      expires_in: 3600,
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: {
        id: a.auth,
        aud: "authenticated",
        role: "authenticated",
        email: a.email,
        last_sign_in_at: "2026-12-10T01:00:00.000Z",
      },
    };
    return "base64-" + Buffer.from(JSON.stringify(sessionObj), "utf8").toString("base64url");
  }

  // Seed industrial park, projects, team, recruiters, PM assignments
  const { rows: parkRows } = await pool.query(
    "select industrial_park_id::text, province_id::text from public.industrial_parks where active = true limit 1",
  );
  let parkId;
  let provinceId;
  if (parkRows[0]) {
    parkId = parkRows[0].industrial_park_id;
    provinceId = parkRows[0].province_id;
  } else {
    provinceId = nextUuid();
    parkId = nextUuid();
    await pool.query(
      "insert into public.administrative_provinces (province_id, province_code, display_name) values ($1::uuid, 'HF2_BN', 'Bắc Ninh')",
      [provinceId],
    );
    await pool.query(
      "insert into public.industrial_parks (industrial_park_id, industrial_park_code, province_id, display_name, active) values ($1::uuid, 'HF2_QV', $2::uuid, 'KCN Quế Võ', true)",
      [parkId, provinceId],
    );
  }

  await pool.query(
    `insert into public.direct_entry_projects (project_id, display_name, location_address, active)
     values ('PROJ_HF2_A', 'Dự án Foxconn Quế Võ', 'Cổng số 2, KCN Quế Võ, Bắc Ninh', true),
            ('PROJ_HF2_B', 'Dự án Goertek Nam Sơn', 'Cổng chính KCN Nam Sơn, Bắc Ninh', true),
            ('PROJ_HF2_C', 'Dự án Luxshare Vân Trung', 'KCN Vân Trung, Bắc Giang', true)`,
  );

  const teamId = nextUuid();
  await pool.query(
    "insert into public.teams (team_id, code, display_name, active) values ($1::uuid, 'HF2_TEAM', 'Đội Tuyển dụng HF2', true)",
    [teamId],
  );

  async function seedHrpRecruiter(displayName, actor) {
    const recId = nextUuid();
    await pool.query(
      "insert into public.recruiters (recruiter_id, display_name, active) values ($1::uuid, $2, true)",
      [recId, displayName],
    );
    await pool.query(
      "insert into public.recruiter_provider_memberships (recruiter_id, provider_type, valid_from, is_current) values ($1::uuid, 'hrp', '2020-01-01', true)",
      [recId],
    );
    await pool.query(
      "insert into public.recruiter_team_memberships (recruiter_id, team_id, valid_from, is_current) values ($1::uuid, $2::uuid, '2020-01-01', true)",
      [recId, teamId],
    );
    await pool.query(
      "insert into public.direct_entry_app_user_recruiter_links (app_user_id, recruiter_id, verified, valid_from, is_current) values ($1::uuid, $2::uuid, true, '2020-01-01', true)",
      [actor.app, recId],
    );
    return recId;
  }

  const recAgentAId = await seedHrpRecruiter(agentA.displayName, agentA);
  const recAgentBId = await seedHrpRecruiter(agentB.displayName, agentB);
  const recPmCrmId = await seedHrpRecruiter(pmCrm.displayName, pmCrm);
  const recPmPureId = await seedHrpRecruiter(pmPure.displayName, pmPure);
  const recMgrId = await seedHrpRecruiter(manager.displayName, manager);

  // Assign pmPure (NO CRM role) & pmCrm (CRM role) as PMs of PROJ_HF2_A; manager as PM of PROJ_HF2_C
  await pool.query(
    `insert into public.direct_entry_project_manager_assignments (project_id, manager_recruiter_id, valid_from, is_current)
     values ('PROJ_HF2_A', $1::uuid, '2026-01-01', true),
            ('PROJ_HF2_A', $2::uuid, '2026-01-01', true),
            ('PROJ_HF2_C', $3::uuid, '2026-01-01', true)`,
    [recPmPureId, recPmCrmId, recMgrId],
  );

  // Seed Zalo OA channel so /crm/inbox & Dispute evidence_snapshot have real chat messages
  const chRes = await rpcDirect(
    "crm_upsert_channel_account_v1",
    [
      crmAdmin.auth, crmAdmin.app, null, null,
      "ZALO_OA", ZALO_EXT_ID, "Zalo OA HF2 E2E", ZALO_APP_ID, null,
      "v1:hf2_e2e_access:tag", "v1:hf2_e2e_refresh:tag",
      new Date(Date.now() + 24 * 3600_000).toISOString(),
      new Date(Date.now() + 90 * 24 * 3600_000).toISOString(),
      "zns_tpl_hf2", "https://zalo.me/hrpartner", true, nextIdem("ch_hf2"),
    ],
    [
      "uuid", "uuid", "uuid", "integer", "text", "text", "text", "text", "text",
      "text", "text", "timestamptz", "timestamptz", "text", "text", "boolean", "text",
    ],
  );
  const zaloChannelId = chRes.channel_account.channel_account_id;

  // Helper: create verified worker profile & SUBMITTED direct_entry (optionally OFF)
  async function createWorkerProfile({ displayName, phone = null, cccd }) {
    const res = await rpcDirect(
      "worker_identity_create_profile_guarded",
      [
        "VERIFIED", displayName, cccd, "CCCD_12", "1995-05-15", "MALE", phone,
        "Bắc Ninh", null, null, null, OWNER.app, "INTAKE_CREATE", null, null,
      ],
      [
        "text", "text", "text", "text", "date", "text", "text",
        "text", "date", "text", "uuid", "uuid", "text", "uuid", "text",
      ],
    );
    return { workerId: res.worker_id, workerCode: res.worker_code, cccd };
  }

  async function createSubmittedEntry({
    projectId,
    displayName,
    phone = null,
    cccd = null,
    workerId = null,
    workDaysAgo = 0,
    offDaysAgo = null,
    leaveReason = "Hết hợp đồng dự án cũ",
    recruiterId = recAgentAId,
    disableOffboardingAutoTrigger = true,
  }) {
    const { rows: [d] } = await pool.query(
      `select (public.direct_entry_authorization_date() - ($1::integer * interval '1 day'))::date::text as work_date,
              case when $2::integer is not null
                   then (public.direct_entry_authorization_date() - ($2::integer * interval '1 day'))::date::text
                   else null end as off_date`,
      [workDaysAgo, offDaysAgo],
    );
    const candId = nextUuid();
    const subId = nextUuid();
    const entryId = nextUuid();
    const empCode = `hrp-2026-${String(820000 + seq++).padStart(6, "0")}`;
    const details = {
      display_name: displayName,
      date_of_birth: { state: "unknown" },
      national_id: cccd ? { state: "provided", value: cccd } : { state: "unknown" },
      address: { state: "unknown" },
      phone: phone ? { state: "provided", value: phone } : { state: "unknown" },
    };
    const c = await pool.connect();
    try {
      await c.query("begin");
      await c.query("insert into public.direct_entry_candidates (candidate_id) values ($1::uuid)", [candId]);
      await c.query(
        "insert into public.direct_entry_submissions (submission_id, created_by_user_id, state) values ($1::uuid, $2::uuid, 'DRAFT')",
        [subId, OWNER.app],
      );
      await c.query(
        `insert into public.direct_entries (
           entry_id, submission_id, candidate_id, created_by_user_id, project_id,
           first_work_date, employee_code, worker_details, recruiter_id, team_id,
           provider_type, labor_type, worker_id,
           intake_confirmation_status, intake_confirmed_at, transfer_activation_pending
         ) values (
           $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5,
           $6::date, $7, $8::jsonb, $9::uuid, $10::uuid,
           'hrp', 'TEMPORARY', $11::uuid,
           'CONFIRMED', now(), false
         )`,
        [
          entryId, subId, candId, OWNER.app, projectId,
          d.work_date, empCode, JSON.stringify(details), recruiterId, teamId, workerId,
        ],
      );
      await c.query(
        "update public.direct_entry_submissions set state = 'SUBMITTED', version = version + 1 where submission_id = $1::uuid",
        [subId],
      );
      if (d.off_date) {
        if (disableOffboardingAutoTrigger) {
          await c.query(
            "alter table public.direct_entry_employment_status_events disable trigger crm_direct_entry_employment_status_offboarding_trg",
          );
        }
        try {
          const r1 = nextUuid();
          const r2 = nextUuid();
          await c.query(
            "insert into public.direct_entry_restricted_reasons (reason_id, actor_user_id, reason_text) values ($1::uuid, $2::uuid, 'Seed ON'), ($3::uuid, $2::uuid, 'Seed OFF')",
            [r1, OWNER.app, r2],
          );
          await c.query(
            `insert into public.direct_entry_employment_status_events (
               entry_id, status, effective_date, leave_date, leave_reason_text,
               version, actor_user_id, reason_id
             ) values
               ($1::uuid, 'ON', $2::date, null, null, 1, $3::uuid, $4::uuid),
               ($1::uuid, 'OFF', $5::date, $5::date, $6, 2, $3::uuid, $7::uuid)`,
            [entryId, d.work_date, OWNER.app, r1, d.off_date, leaveReason, r2],
          );
        } finally {
          if (disableOffboardingAutoTrigger) {
            await c.query(
              "alter table public.direct_entry_employment_status_events enable trigger crm_direct_entry_employment_status_offboarding_trg",
            );
          }
        }
      }
      await c.query("commit");
    } catch (err) {
      await c.query("rollback").catch(() => {});
      throw err;
    } finally {
      c.release();
    }
    return { entryId, empCode };
  }

  const CREATE_MANUAL_CASTS = [
    "uuid", "uuid", "text", "text", "text", "uuid", "text", "uuid",
    "uuid", "text", "text", "integer", "text", "boolean", "boolean", "text",
  ];
  const RECORD_ATTEMPT_CASTS = [
    "uuid", "uuid", "uuid", "integer", "text", "text", "text", "boolean",
    "text", "timestamptz", "text", "text", "text", "boolean", "text", "text",
  ];
  const UPSERT_APPT_CASTS = [
    "uuid", "uuid", "uuid", "uuid", "integer", "text", "text", "timestamptz",
    "text", "uuid", "text", "text", "text",
  ];

  // -------------------------------------------------------------------------
  // Seed Flow 1 data: Manager has 1 Transfer Notification + 2 CRM Notifications
  //   (1 PROJECT_APPOINTMENT on PROJ_HF2_C + 1 ATTRIBUTION_DISPUTE_OPENED)
  //   AND BoD has a synthetic crm_notifications probe row (must NEVER leak!).
  // -------------------------------------------------------------------------
  const wTransfer = await createWorkerProfile({
    displayName: "Nguyễn Điều Chuyển HF2",
    phone: "0981000011",
    cccd: "079200081011",
  });
  const eTransSrc = await createSubmittedEntry({
    projectId: "PROJ_HF2_C",
    displayName: "Nguyễn Điều Chuyển HF2",
    phone: "0981000011",
    cccd: wTransfer.cccd,
    workerId: wTransfer.workerId,
    workDaysAgo: 15,
    recruiterId: recMgrId,
  });
  const eTransDst = await createSubmittedEntry({
    projectId: "PROJ_HF2_B",
    displayName: "Nguyễn Điều Chuyển HF2",
    phone: "0981000011",
    cccd: wTransfer.cccd,
    workerId: wTransfer.workerId,
    workDaysAgo: 1,
    recruiterId: recAgentBId,
  });

  const mgrTransferNotifId = nextUuid();
  await pool.query(
    `insert into public.worker_identity_transfer_notifications (
       notification_id, event_key, worker_id, source_entry_id, source_project_id,
       target_entry_id, target_project_id, recipient_app_user_id, recipient_recruiter_id,
       worker_display_name, source_project_name, action_summary, deep_link_path, channel_state
     ) values (
       $1::uuid, 'hf2_transfer_evt_1', $2::uuid, $3::uuid, 'PROJ_HF2_C',
       $4::uuid, 'PROJ_HF2_B', $5::uuid, $6::uuid,
       'Nguyễn Điều Chuyển HF2', 'Dự án Luxshare Vân Trung',
       'NLĐ chuyển sang Dự án Goertek Nam Sơn — cần xác nhận điều chuyển',
       '/direct-entry/workers?scope=managed', 'IN_APP_READY'
     )`,
    [mgrTransferNotifId, wTransfer.workerId, eTransSrc.entryId, eTransDst.entryId, manager.app, recMgrId],
  );

  // CRM PROJECT_APPOINTMENT for manager (via Agent B booking INTERVIEW on PROJ_HF2_C)
  const leadMgrBellAppt = await rpcDirect(
    "crm_create_manual_lead_v1",
    [
      agentB.auth, agentB.app, "Phạm Hẹn Dự Án C", "0981000012",
      "MANUAL", null, "PROJ_HF2_C", parkId, provinceId,
      "Bắc Giang", "Ứng viên hẹn phỏng vấn Luxshare", 1996, "Nữ", true, false, nextIdem("mgr_bell_lead"),
    ],
    CREATE_MANUAL_CASTS,
  );
  await rpcDirect(
    "crm_upsert_appointment_v1",
    [
      agentB.auth, agentB.app, leadMgrBellAppt.care_cycle_id, null, null,
      "INTERVIEW", "SCHEDULED", `${tomorrowVn}T10:00:00+07:00`,
      "PROJ_HF2_C", parkId, null, "Đón cổng A Luxshare", nextIdem("mgr_bell_appt"),
    ],
    UPSERT_APPT_CASTS,
  );

  // CRM ATTRIBUTION_DISPUTE_OPENED for manager (separate seed entry disputed by Agent B)
  const wSeedDisp = await createWorkerProfile({
    displayName: "Lê Khiếu Nại Mẫu Flow 1",
    phone: "0981000013",
    cccd: "079200081013",
  });
  const eSeedDisp = await createSubmittedEntry({
    projectId: "PROJ_HF2_B",
    displayName: "Lê Khiếu Nại Mẫu Flow 1",
    phone: "0981000013",
    cccd: wSeedDisp.cccd,
    workerId: wSeedDisp.workerId,
    workDaysAgo: 2,
    recruiterId: recAgentAId,
  });
  const seedDisputeFlow1 = await rpcDirect(
    "crm_create_attribution_dispute_v1",
    [
      agentB.auth, agentB.app, eSeedDisp.entryId,
      "Khiếu nại mẫu cho kiểm tra chuông hợp nhất Flow 1 trên header",
      null, nextIdem("seed_disp_f1"),
    ],
    ["uuid", "uuid", "uuid", "text", "uuid", "text"],
  );
  assert.ok(seedDisputeFlow1?.dispute_id, "seedDisputeFlow1 created");

  // Synthetic 0-PII probe row directly in crm_notifications for BoD Viewer (must return 0 items!)
  await pool.query(
    `insert into public.crm_notifications (
       recipient_app_user_id, kind, event_key, project_id, title, body, deep_link_path
     ) values ($1::uuid, 'PROJECT_APPOINTMENT', 'hf2_bod_0pii_probe', 'PROJ_HF2_A',
       'Sensitive BOD Probe', 'SĐT bí mật 0999888777', '/crm')`,
    [bodViewer.app],
  );

  // -------------------------------------------------------------------------
  // Seed Flow 2 data: Rich 4-column Kanban cards (NEW, CONTACTING, INTERVIEW_SCHEDULED, CONVERTED)
  // -------------------------------------------------------------------------
  // 1. NEW
  const leadK1 = await rpcDirect(
    "crm_create_manual_lead_v1",
    [
      agentA.auth, agentA.app, "Nguyễn Thị Minh Khai", "0982100001",
      "FACEBOOK", null, "PROJ_HF2_A", parkId, provinceId,
      "Quế Võ", "Quan tâm ca ngày phòng sạch", 1998, "Nữ", true, false, nextIdem("k1_new"),
    ],
    CREATE_MANUAL_CASTS,
  );
  assert.ok(leadK1?.care_cycle_id, "Kanban col 1 seed lead created");
  // 2. CONTACTING
  const leadK2 = await rpcDirect(
    "crm_create_manual_lead_v1",
    [
      agentA.auth, agentA.app, "Trần Văn Hoàng Long", "0982100002",
      "ZALO_OA", null, "PROJ_HF2_B", parkId, provinceId,
      "Nam Sơn", "Đã trao đổi chế độ lương phụ cấp", 1995, "Nam", true, false, nextIdem("k2_cont"),
    ],
    CREATE_MANUAL_CASTS,
  );
  await rpcDirect(
    "crm_record_contact_attempt_v1",
    [
      agentA.auth, agentA.app, leadK2.care_cycle_id, 1,
      "CALL", "OUTBOUND", "CONNECTED_INTERESTED", true,
      "Khách hỏi thêm về xe đưa đón KCN", `${tomorrowVn}T14:00:00+07:00`, "CONTACTING",
      null, null, false, null, nextIdem("k2_att"),
    ],
    RECORD_ATTEMPT_CASTS,
  );
  // 3. INTERVIEW_SCHEDULED
  const leadK3 = await rpcDirect(
    "crm_create_manual_lead_v1",
    [
      agentA.auth, agentA.app, "Lê Thị Quỳnh Như", "0982100003",
      "OTHER", null, "PROJ_HF2_B", parkId, provinceId,
      "Bắc Ninh", "Đã chốt lịch phỏng vấn sáng mai", 1997, "Nữ", true, false, nextIdem("k3_int"),
    ],
    CREATE_MANUAL_CASTS,
  );
  await rpcDirect(
    "crm_upsert_appointment_v1",
    [
      agentA.auth, agentA.app, leadK3.care_cycle_id, null, null,
      "INTERVIEW", "SCHEDULED", `${tomorrowVn}T08:30:00+07:00`,
      "PROJ_HF2_B", parkId, null, "Phỏng vấn cổng chính Goertek", nextIdem("k3_appt"),
    ],
    UPSERT_APPT_CASTS,
  );
  // 4. CONVERTED (via INTERVIEW + submitted entry under same recruiter -> CONFIRMED -> CONVERTED!)
  const leadK4 = await rpcDirect(
    "crm_create_manual_lead_v1",
    [
      agentA.auth, agentA.app, "Phạm Quốc Khánh", "0982100004",
      "MANUAL", null, "PROJ_HF2_B", parkId, provinceId,
      "Từ Sơn", "Đã đi làm chính thức", 1994, "Nam", true, false, nextIdem("k4_conv"),
    ],
    CREATE_MANUAL_CASTS,
  );
  await rpcDirect(
    "crm_upsert_appointment_v1",
    [
      agentA.auth, agentA.app, leadK4.care_cycle_id, null, null,
      "INTERVIEW", "SCHEDULED", `${todayVn}T08:00:00+07:00`,
      "PROJ_HF2_B", parkId, null, "Hoàn tất phỏng vấn", nextIdem("k4_appt"),
    ],
    UPSERT_APPT_CASTS,
  );
  const wK4 = await createWorkerProfile({
    displayName: "Phạm Quốc Khánh",
    phone: "0982100004",
    cccd: "079200082004",
  });
  await createSubmittedEntry({
    projectId: "PROJ_HF2_B",
    displayName: "Phạm Quốc Khánh",
    phone: "0982100004",
    cccd: wK4.cccd,
    workerId: wK4.workerId,
    workDaysAgo: 0,
    recruiterId: recAgentAId,
  });
  const { rows: [k4Check] } = await pool.query(
    "select stage, queue_state from public.crm_care_cycles where care_cycle_id = $1::uuid",
    [leadK4.care_cycle_id],
  );
  assert.equal(k4Check?.stage, "CONVERTED", "Kanban col 4 seed lead must be CONVERTED");

  // -------------------------------------------------------------------------
  // Seed Flow 3 data: Eligible OFF workers WITH phone & WITHOUT phone
  // -------------------------------------------------------------------------
  const OFF_WITH_PHONE_NAME = "Nguyễn Có SĐT Nghỉ Việc";
  const OFF_WITH_PHONE_NUM = "0983100001";
  const OFF_NO_PHONE_NAME = "Trần Không SĐT Nghỉ Việc";
  const wOffWithPhone = await createWorkerProfile({
    displayName: OFF_WITH_PHONE_NAME,
    phone: OFF_WITH_PHONE_NUM,
    cccd: "079200083001",
  });
  await createSubmittedEntry({
    projectId: "PROJ_HF2_A",
    displayName: OFF_WITH_PHONE_NAME,
    phone: OFF_WITH_PHONE_NUM,
    cccd: wOffWithPhone.cccd,
    workerId: wOffWithPhone.workerId,
    workDaysAgo: 60,
    offDaysAgo: 30,
    leaveReason: "Về quê việc gia đình",
    recruiterId: recAgentAId,
    disableOffboardingAutoTrigger: true,
  });
  const wOffNoPhone = await createWorkerProfile({
    displayName: OFF_NO_PHONE_NAME,
    phone: null,
    cccd: "079200083002",
  });
  await createSubmittedEntry({
    projectId: "PROJ_HF2_A",
    displayName: OFF_NO_PHONE_NAME,
    phone: null,
    cccd: wOffNoPhone.cccd,
    workerId: wOffNoPhone.workerId,
    workDaysAgo: 60,
    offDaysAgo: 30,
    leaveReason: "Hết hợp đồng thời vụ",
    recruiterId: recAgentAId,
    disableOffboardingAutoTrigger: true,
  });

  // -------------------------------------------------------------------------
  // Seed Flow 4 data: Lead owned by Agent A for booking INTERVIEW via Drawer UI
  // -------------------------------------------------------------------------
  const PM_APPT_LEAD_NAME = "Lê Thị Hẹn Phỏng Vấn PM";
  const PM_APPT_LEAD_PHONE = "0984100001";
  const PM_APPT_WELCOME_NOTE = "Đón tại cổng số 2 KCN Quế Võ lúc 09h30";
  const leadPmAppt = await rpcDirect(
    "crm_create_manual_lead_v1",
    [
      agentA.auth, agentA.app, PM_APPT_LEAD_NAME, PM_APPT_LEAD_PHONE,
      "MANUAL", null, "PROJ_HF2_A", parkId, provinceId,
      "Quế Võ", "Sẵn sàng phỏng vấn dự án Foxconn", 1999, "Nữ", true, false, nextIdem("pm_appt_lead"),
    ],
    CREATE_MANUAL_CASTS,
  );

  // -------------------------------------------------------------------------
  // Seed Flow 5 data:
  //   5A: Cross-project + different-recruiter -> PENDING_RECONCILE
  //   5B: Disputed entry (Agent B holds CONFIRMED conversion on PROJ_HF2_B;
  //       Agent A has full CRM timeline evidence: attempt + appointment + Zalo chat)
  // -------------------------------------------------------------------------
  const CROSS_LEAD_NAME = "Hoàng Chéo Dự Án";
  const CROSS_LEAD_PHONE = "0985100001";
  const leadCross = await rpcDirect(
    "crm_create_manual_lead_v1",
    [
      agentA.auth, agentA.app, CROSS_LEAD_NAME, CROSS_LEAD_PHONE,
      "MANUAL", null, "PROJ_HF2_A", parkId, provinceId,
      "Bắc Ninh", "Tư vấn dự án Foxconn A", 1996, "Nam", true, false, nextIdem("cross_lead"),
    ],
    CREATE_MANUAL_CASTS,
  );
  await rpcDirect(
    "crm_upsert_appointment_v1",
    [
      agentA.auth, agentA.app, leadCross.care_cycle_id, null, null,
      "INTERVIEW", "SCHEDULED", `${todayVn}T10:00:00+07:00`,
      "PROJ_HF2_A", parkId, null, "Hẹn phỏng vấn Foxconn A", nextIdem("cross_appt"),
    ],
    UPSERT_APPT_CASTS,
  );
  const wCross = await createWorkerProfile({
    displayName: CROSS_LEAD_NAME,
    phone: CROSS_LEAD_PHONE,
    cccd: "079200085101",
  });
  const eCross = await createSubmittedEntry({
    projectId: "PROJ_HF2_B",
    displayName: CROSS_LEAD_NAME,
    phone: CROSS_LEAD_PHONE,
    cccd: wCross.cccd,
    workerId: wCross.workerId,
    workDaysAgo: 0,
    recruiterId: recAgentBId,
  });

  // 5B: Disputed entry
  const DISPUTE_NAME = "Đỗ Văn Tranh Chấp Ghi Công";
  const DISPUTE_PHONE = "0985200001";
  const leadDispB = await rpcDirect(
    "crm_create_manual_lead_v1",
    [
      agentB.auth, agentB.app, DISPUTE_NAME, DISPUTE_PHONE,
      "MANUAL", null, "PROJ_HF2_B", parkId, provinceId,
      "Bắc Ninh", "Hồ sơ đứng tên Agent B", 1993, "Nam", true, false, nextIdem("disp_b_lead"),
    ],
    CREATE_MANUAL_CASTS,
  );
  await rpcDirect(
    "crm_upsert_appointment_v1",
    [
      agentB.auth, agentB.app, leadDispB.care_cycle_id, null, null,
      "INTERVIEW", "SCHEDULED", `${todayVn}T09:00:00+07:00`,
      "PROJ_HF2_B", parkId, null, "Agent B đặt hẹn", nextIdem("disp_b_appt"),
    ],
    UPSERT_APPT_CASTS,
  );
  const wDisp = await createWorkerProfile({
    displayName: DISPUTE_NAME,
    phone: DISPUTE_PHONE,
    cccd: "079200085201",
  });
  const eDisp = await createSubmittedEntry({
    projectId: "PROJ_HF2_B",
    displayName: DISPUTE_NAME,
    phone: DISPUTE_PHONE,
    cccd: wDisp.cccd,
    workerId: wDisp.workerId,
    workDaysAgo: 0,
    recruiterId: recAgentBId,
  });

  // Now Agent A has an active care cycle with attempt + callback appointment + Zalo OA chat!
  const leadDispA = await rpcDirect(
    "crm_create_manual_lead_v1",
    [
      agentA.auth, agentA.app, DISPUTE_NAME, DISPUTE_PHONE,
      "ZALO_OA", null, "PROJ_HF2_A", parkId, provinceId,
      "Bắc Ninh", "Agent A tư vấn chi tiết chế độ", 1993, "Nam", true, false, nextIdem("disp_a_lead"),
    ],
    CREATE_MANUAL_CASTS,
  );
  await rpcDirect(
    "crm_record_contact_attempt_v1",
    [
      agentA.auth, agentA.app, leadDispA.care_cycle_id, 1,
      "CALL", "OUTBOUND", "CONNECTED_INTERESTED", true,
      "Agent A đã tư vấn lương và gửi lịch hẹn", null, "CONTACTING",
      null, null, false, null, nextIdem("disp_a_att"),
    ],
    RECORD_ATTEMPT_CASTS,
  );
  await rpcDirect(
    "crm_upsert_appointment_v1",
    [
      agentA.auth, agentA.app, leadDispA.care_cycle_id, null, null,
      "CALLBACK", "SCHEDULED", `${tomorrowVn}T15:30:00+07:00`,
      "PROJ_HF2_A", parkId, null, "Hẹn gọi xác nhận ca làm", nextIdem("disp_a_appt"),
    ],
    UPSERT_APPT_CASTS,
  );
  const inChat = await rpcDirect(
    "crm_ingest_webhook_event_v1",
    [
      "ZALO_OA", ZALO_EXT_ID, "zuser_hf2_e2e_disp", "INBOUND_CUSTOMER", "TEXT", "z_hf2_e2e_in_1",
      `Em xác nhận đi làm qua tư vấn của Agent A, SĐT ${DISPUTE_PHONE}`, "{}", DISPUTE_NAME,
      null, null, null, null, null,
    ],
    [
      "text", "text", "text", "text", "text", "text", "text", "jsonb",
      "text", "text", "text", "text", "text", "timestamptz",
    ],
  );
  await rpcDirect(
    "crm_record_outbound_message_v1",
    [
      agentA.auth, agentA.app, inChat.conversation_id, null, null, zaloChannelId,
      "OUTBOUND_AGENT", "TEXT", "Agent A đã gửi hướng dẫn chuẩn bị hồ sơ", "z_hf2_e2e_out_1",
      "{}", "SENT", null, nextIdem("disp_a_chat"),
    ],
    [
      "uuid", "uuid", "uuid", "uuid", "uuid", "uuid", "text", "text",
      "text", "text", "jsonb", "text", "text", "text",
    ],
  );

  // Install HRPartner Glass skin & enable LEFT SIDEBAR (`layout_id = "sidebar"`) globally!
  const glassManifest = JSON.parse(
    readFileSync(
      path.join(WORKSPACE, "src", "lib", "appearance", "skins", "hrpartner-glass.json"),
      "utf8",
    ),
  );
  await rpcDirect(
    "org_skin_package_install_v1",
    [
      OWNER.app,
      glassManifest.id,
      glassManifest.schemaVersion,
      glassManifest.name,
      glassManifest.supportedLayouts,
      JSON.stringify(glassManifest),
      null,
    ],
    ["uuid", "text", "integer", "text", "text[]", "jsonb", "uuid"],
  );
  await rpcDirect(
    "org_theme_layout_settings_save_v2",
    [
      OWNER.app,
      1,
      "sidebar",
      "hr-partner",
      [
        "hr-partner",
        "royal-navy",
        "ocean-trust",
        "emerald-growth",
        "violet-future",
        "executive-gold",
        "hrpartner-glass",
      ],
      true,
    ],
    ["uuid", "integer", "text", "text", "text[]", "boolean"],
  );

  // =========================================================================
  // Local Supabase Auth + Real PG18 PostgREST RPC Shim
  // =========================================================================
  supabaseServer = http.createServer(async (req, res) => {
    const urlPath = (req.url || "/").split("?")[0];
    const sendJson = (status, body) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };

    if (req.method === "GET" && urlPath === "/auth/v1/user") {
      const token = (req.headers.authorization || "").replace(/^Bearer\s+/i, "").trim();
      const actorKey = Object.keys(tokens).find((k) => tokens[k] === token);
      if (!actorKey) return sendJson(401, { message: "Invalid JWT" });
      const a = ACTORS[actorKey];
      return sendJson(200, {
        id: a.auth,
        aud: "authenticated",
        role: "authenticated",
        email: a.email,
        last_sign_in_at: "2026-12-10T01:00:00.000Z",
      });
    }

    if (req.method === "GET" && urlPath === "/auth/v1/.well-known/jwks.json") {
      return sendJson(200, { keys: [jwtPublicJwk] });
    }

    if (req.method === "POST" && urlPath === "/auth/v1/logout") {
      res.writeHead(204).end();
      return;
    }

    if (req.method === "POST" && urlPath.startsWith("/rest/v1/rpc/")) {
      const fnName = urlPath.slice("/rest/v1/rpc/".length);
      const raw = await readBody(req);
      let args = {};
      if (raw.length > 0) {
        try {
          args = JSON.parse(raw.toString("utf8")) || {};
        } catch {
          return sendJson(400, { code: "22P02", message: "Invalid JSON body" });
        }
      }

      const candidates = rpcCatalog.get(fnName);
      if (!candidates || candidates.length === 0) {
        return sendJson(404, { code: "PGRST202", message: `Function ${fnName} not found` });
      }
      const argKeys = Object.entries(args)
        .filter(([, v]) => v !== undefined)
        .map(([k]) => k);
      const sig =
        candidates.find((c) =>
          argKeys.every((k) => Object.prototype.hasOwnProperty.call(c.paramTypes, k)),
        ) || candidates[0];

      const bindings = [];
      const values = [];
      let idx = 1;
      for (const [k, v] of Object.entries(args)) {
        if (v === undefined) continue;
        const pgType = sig.paramTypes[k];
        if (!pgType) continue;
        bindings.push(`${ident(k)} => $${idx}::${pgType}`);
        if ((pgType === "jsonb" || pgType === "json") && v !== null) {
          values.push(typeof v === "string" ? v : JSON.stringify(v));
        } else {
          values.push(v);
        }
        idx += 1;
      }

      const sql = sig.proretset
        ? `select * from public.${ident(fnName)}(${bindings.join(", ")})`
        : `select public.${ident(fnName)}(${bindings.join(", ")}) as res`;

      const c = await pool.connect();
      try {
        await c.query("begin");
        await c.query("set local statement_timeout = '15s'");
        await c.query("set local role service_role");
        const { rows } = await c.query(sql, values);
        await c.query("commit");
        return sendJson(200, sig.proretset ? rows : (rows[0]?.res ?? null));
      } catch (err) {
        await c.query("rollback").catch(() => {});
        const status = mapPgErrorToHttp(err);
        return sendJson(status, {
          code: err?.code || "50000",
          message: err?.message || "PG error",
          details: err?.detail || null,
          hint: err?.hint || null,
        });
      } finally {
        c.release();
      }
    }

    return sendJson(404, { error: "not_found", path: urlPath });
  });

  await new Promise((resolve) => supabaseServer.listen(supaPort, "127.0.0.1", resolve));

  // =========================================================================
  // Start Compiled Next.js Production Server (`next start`)
  // =========================================================================
  const nextEnv = {
    ...process.env,
    NEXT_PUBLIC_SUPABASE_URL: `http://127.0.0.1:${supaPort}`,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "mock-publishable-key",
    SUPABASE_SECRET_KEY: "mock-secret-key",
    PUBLIC_JOBS_PREVIEW_HOST: "public-preview.localhost",
    PUBLIC_JOBS_TILE_ORIGIN: "off",
    DIRECT_ENTRY_UI_ENABLED: "true",
    DIRECT_ENTRY_API_ENABLED: "true",
    WORK_REPORTS_API_ENABLED: "true",
    WORKER_PORTAL_ENABLED: "true",
    WORKER_PORTAL_ATTENDANCE_ENABLED: "true",
    WORKER_ATTENDANCE_ENABLED: "true",
    CRM_CHANNEL_MOCK_TRANSPORT: "true",
    CRM_CHANNEL_TOKEN_ENCRYPTION_KEY: TEST_TOKEN_ENCRYPTION_KEY,
    CRON_SECRET: TEST_CRON_SECRET,
    NEXT_PUBLIC_ZALO_OA_ID: ZALO_EXT_ID,
  };

  nextChild = spawn(
    process.execPath,
    [
      "--max-http-header-size=32768",
      "node_modules/next/dist/bin/next",
      "start",
      "-p",
      String(nextPort),
    ],
    { cwd: WORKSPACE, env: nextEnv, stdio: ["ignore", "pipe", "pipe"] },
  );
  nextChild.stderr.on("data", (d) => {
    const s = String(d);
    if (s.includes("Error") || s.includes("Unhandled")) process.stderr.write(`[next-err] ${s}`);
  });

  const BI_ORIGIN = `http://127.0.0.1:${nextPort}`;
  const startDeadline = Date.now() + 60_000;
  let nextReady = false;
  while (Date.now() < startDeadline) {
    try {
      const r = await fetch(`${BI_ORIGIN}/login`);
      if (r.status < 500) {
        nextReady = true;
        break;
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 300));
  }
  record("0b. Compiled Next.js production server ready (`next start`)", nextReady, { nextPort });

  // =========================================================================
  // Headless Chrome + CDP Helpers
  // =========================================================================
  chromeChild = spawn(
    CHROME_PATH,
    [
      "--headless=new",
      "--remote-debugging-port=0",
      `--user-data-dir=${chromeProfileDir}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-gpu",
      "about:blank",
    ],
    { stdio: "ignore" },
  );

  let cdpPort = null;
  const portFile = path.join(chromeProfileDir, "DevToolsActivePort");
  for (let i = 0; i < 100; i += 1) {
    await new Promise((r) => setTimeout(r, 150));
    if (existsSync(portFile)) {
      const line = readFileSync(portFile, "utf8").split(/\r?\n/)[0]?.trim();
      if (line) {
        cdpPort = line;
        break;
      }
    }
  }
  assert.ok(cdpPort, "Chrome DevToolsActivePort missing");

  const versionInfo = await (await fetch(`http://127.0.0.1:${cdpPort}/json/version`)).json();
  browserWs = new WebSocket(versionInfo.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    browserWs.onopen = resolve;
    browserWs.onerror = reject;
  });

  let nextMsgId = 0;
  const pending = new Map();
  const eventListeners = new Map();
  browserWs.onmessage = (ev) => {
    const msg = JSON.parse(String(ev.data));
    if (msg.id) {
      const p = pending.get(msg.id);
      if (p) {
        pending.delete(msg.id);
        if (msg.error) p.reject(new Error(`${msg.error.message} (${msg.error.code})`));
        else p.resolve(msg.result);
      }
    } else if (msg.method) {
      const key = `${msg.sessionId || ""}:${msg.method}`;
      for (const fn of eventListeners.get(key) || []) fn(msg.params);
    }
  };

  const cdp = (method, params = {}, sessionId = undefined) =>
    new Promise((resolve, reject) => {
      const id = ++nextMsgId;
      pending.set(id, { resolve, reject });
      const payload = sessionId ? { id, method, params, sessionId } : { id, method, params };
      browserWs.send(JSON.stringify(payload));
    });

  const onEvent = (sessionId, method, fn) => {
    const key = `${sessionId || ""}:${method}`;
    const arr = eventListeners.get(key) || [];
    arr.push(fn);
    eventListeners.set(key, arr);
    return () => {
      const cur = eventListeners.get(key) || [];
      eventListeners.set(
        key,
        cur.filter((x) => x !== fn),
      );
    };
  };

  const onceEvent = (sessionId, method, timeoutMs = 25000) =>
    new Promise((resolve, reject) => {
      let off = () => {};
      const timer = setTimeout(() => {
        off();
        reject(new Error(`Timeout waiting for ${method}`));
      }, timeoutMs);
      off = onEvent(sessionId, method, (params) => {
        clearTimeout(timer);
        off();
        resolve(params);
      });
    });

  async function openSession(label, width = 1440, height = 900) {
    const { browserContextId } = await cdp("Target.createBrowserContext");
    const { targetId } = await cdp("Target.createTarget", {
      url: "about:blank",
      browserContextId,
    });
    const { sessionId } = await cdp("Target.attachToTarget", { targetId, flatten: true });
    await cdp("Page.enable", {}, sessionId);
    await cdp("Runtime.enable", {}, sessionId);
    await cdp("Network.enable", {}, sessionId);
    await cdp("Log.enable", {}, sessionId);
    await cdp(
      "Emulation.setDeviceMetricsOverride",
      { width, height, deviceScaleFactor: 1, mobile: width < 500 },
      sessionId,
    );

    const allPageErrors = [];
    const allConsoleErrors = [];
    const allResponses5xx = [];
    const allResponses403 = [];
    const pageErrors = [];
    const consoleErrors = [];
    const responses5xx = [];
    const apiFailures = [];
    const capturedJsonResponses = [];

    onEvent(sessionId, "Runtime.exceptionThrown", (p) => {
      const err = p?.exceptionDetails?.text || JSON.stringify(p);
      pageErrors.push(err);
      allPageErrors.push(err);
    });
    onEvent(sessionId, "Runtime.consoleAPICalled", (p) => {
      if (p.type === "error") {
        const msg = (p.args || []).map((a) => a.value ?? a.description ?? "").join(" ");
        consoleErrors.push(msg);
        allConsoleErrors.push(msg);
      }
    });
    onEvent(sessionId, "Network.responseReceived", async (p) => {
      const url = p.response?.url || "";
      const status = p.response?.status || 0;
      if (status >= 500) {
        responses5xx.push({ url, status });
        allResponses5xx.push({ url, status });
      }
      if (status === 403) {
        allResponses403.push({ url, status });
      }
      if ((url.includes("/api/crm/") || url.includes("/api/direct-entry/")) && status >= 400) {
        let bodyText = "";
        try {
          const bodyRes = await cdp("Network.getResponseBody", { requestId: p.requestId }, sessionId);
          bodyText = bodyRes.body || "";
        } catch {}
        apiFailures.push({ url, status, bodyText });
      }
      if (
        (url.includes("/api/crm/") || url.includes("/api/direct-entry/worker-profiles/notifications")) &&
        status >= 200 &&
        status < 300 &&
        p.type === "Fetch"
      ) {
        try {
          const bodyRes = await cdp("Network.getResponseBody", { requestId: p.requestId }, sessionId);
          const parsed = JSON.parse(bodyRes.body || "{}");
          capturedJsonResponses.push({ url, status, body: parsed, raw: bodyRes.body || "" });
        } catch {}
      }
    });

    const session = {
      label,
      sessionId,
      allPageErrors,
      allConsoleErrors,
      allResponses5xx,
      allResponses403,
      pageErrors,
      consoleErrors,
      responses5xx,
      capturedJsonResponses,
      apiFailures,
      clearDiagnostics() {
        pageErrors.length = 0;
        consoleErrors.length = 0;
        responses5xx.length = 0;
      },
      async setViewport(w, h) {
        await cdp(
          "Emulation.setDeviceMetricsOverride",
          { width: w, height: h, deviceScaleFactor: 1, mobile: w < 500 },
          sessionId,
        );
        await new Promise((r) => setTimeout(r, 250));
      },
      async setAuthCookie(roleKey) {
        await cdp(
          "Network.setCookie",
          {
            name: "sb-127-auth-token",
            value: buildAuthCookieValue(roleKey),
            url: `${BI_ORIGIN}/`,
            path: "/",
            httpOnly: false,
            secure: false,
            sameSite: "Lax",
          },
          sessionId,
        );
      },
      async goto(url) {
        const loadP = onceEvent(sessionId, "Page.loadEventFired", 25000);
        await cdp("Page.navigate", { url }, sessionId);
        await loadP;
        await new Promise((r) => setTimeout(r, 500));
      },
      async reload() {
        const loadP = onceEvent(sessionId, "Page.loadEventFired", 25000);
        await cdp("Page.reload", { ignoreCache: true }, sessionId);
        await loadP;
        await new Promise((r) => setTimeout(r, 500));
      },
      async evalJs(expr) {
        const res = await cdp(
          "Runtime.evaluate",
          { expression: expr, returnByValue: true, awaitPromise: true },
          sessionId,
        );
        if (res.exceptionDetails) {
          throw new Error(
            `JS error: ${res.exceptionDetails.text} ${JSON.stringify(res.exceptionDetails.exception)}`,
          );
        }
        return res.result?.value;
      },
      async waitForFn(jsBoolExpr, waitLabel, timeoutMs = 15000) {
        const dl = Date.now() + timeoutMs;
        while (Date.now() < dl) {
          const ok = await this.evalJs(`Boolean(${jsBoolExpr})`);
          if (ok) return true;
          await new Promise((r) => setTimeout(r, 150));
        }
        const diag = await this.evalJs(`({
          url: window.location.href,
          title: document.title,
          bodySample: (document.body?.innerText || "").slice(0, 700),
          toastText: Array.from(document.querySelectorAll('[role="status"], [aria-live]')).map(e => e.innerText).join(" | "),
        })`).catch(() => ({}));
        throw new Error(
          `Timed out waiting for: ${waitLabel} | diag=${JSON.stringify(diag)} | apiFailures=${JSON.stringify(apiFailures.slice(-5))}`,
        );
      },
      async waitForText(substr, timeoutMs = 15000) {
        await this.waitForFn(
          `document.body && (document.body.innerText.includes(${JSON.stringify(substr)}) || document.body.textContent.includes(${JSON.stringify(substr)}))`,
          `text "${substr}"`,
          timeoutMs,
        );
      },
      async setInputValue(selector, value) {
        const ok = await this.evalJs(`(() => {
          const el = document.querySelector(${JSON.stringify(selector)});
          if (!el) return false;
          const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
          const setter = Object.getOwnPropertyDescriptor(proto, "value").set;
          setter.call(el, ${JSON.stringify(value)});
          el.dispatchEvent(new Event("input", { bubbles: true }));
          el.dispatchEvent(new Event("change", { bubbles: true }));
          return true;
        })()`);
        if (!ok) throw new Error(`Input not found: ${selector}`);
      },
      async setSelectValue(selector, value) {
        const ok = await this.evalJs(`(() => {
          const el = document.querySelector(${JSON.stringify(selector)});
          if (!el) return false;
          const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set;
          setter.call(el, ${JSON.stringify(value)});
          el.dispatchEvent(new Event("change", { bubbles: true }));
          return true;
        })()`);
        if (!ok) throw new Error(`Select not found: ${selector}`);
      },
      async clickElement(evalElExpr) {
        await this.evalJs(`(() => {
          const el = ${evalElExpr};
          if (!el) return;
          el.scrollIntoView({ block: "center", inline: "center" });
          const r = el.getBoundingClientRect();
          const x = Math.round(r.left + r.width / 2);
          const y = Math.round(r.top + r.height / 2);
          const hit = document.elementFromPoint(x, y);
          if (hit && hit !== el && !el.contains(hit)) {
            for (const btn of document.querySelectorAll('[role="status"] button, [aria-live] button')) {
              btn.click();
            }
          }
        })()`);
        await new Promise((r) => setTimeout(r, 80));
        const rect = await this.evalJs(`(() => {
          const el = ${evalElExpr};
          if (!el) return null;
          el.scrollIntoView({ block: "center", inline: "center" });
          const r = el.getBoundingClientRect();
          return {
            x: Math.round(r.left + r.width / 2),
            y: Math.round(r.top + r.height / 2),
            disabled: Boolean(el.disabled),
            w: Math.round(r.width),
            h: Math.round(r.height),
          };
        })()`);
        if (!rect) throw new Error(`Element not found for click: ${evalElExpr}`);
        if (rect.disabled) throw new Error(`Element is disabled for click: ${evalElExpr}`);
        await cdp(
          "Input.dispatchMouseEvent",
          { type: "mousePressed", x: rect.x, y: rect.y, button: "left", clickCount: 1 },
          sessionId,
        );
        await cdp(
          "Input.dispatchMouseEvent",
          { type: "mouseReleased", x: rect.x, y: rect.y, button: "left", clickCount: 1 },
          sessionId,
        );
        await new Promise((r) => setTimeout(r, 250));
      },
      async measureLayout() {
        return this.evalJs(`(() => {
          const aside = document.querySelector('aside[data-bi-chrome="sidebar"]');
          const ar = aside ? aside.getBoundingClientRect() : null;
          const asideStyle = aside ? window.getComputedStyle(aside) : null;
          return {
            theme: document.documentElement.getAttribute("data-theme"),
            layout: document.querySelector("[data-bi-layout]")?.getAttribute("data-bi-layout") || null,
            innerWidth: window.innerWidth,
            scrollWidth: document.documentElement.scrollWidth,
            clientWidth: document.documentElement.clientWidth,
            overflowPx: Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth),
            sidebarVisible: Boolean(ar && ar.width >= 200 && ar.height >= 400 && asideStyle?.display !== "none"),
            sidebarRect: ar ? { left: Math.round(ar.left), right: Math.round(ar.right), width: Math.round(ar.width), height: Math.round(ar.height) } : null,
          };
        })()`);
      },
      async screenshot(filename, caption) {
        const { data } = await cdp("Page.captureScreenshot", { format: "png" }, sessionId);
        const out = path.join(OUT_DIR, filename);
        writeFileSync(out, Buffer.from(data, "base64"));
        screenshots.push({ path: out, caption });
        return out;
      },
    };
    allSessions.push(session);
    return session;
  }

  // =========================================================================
  // FLOW 1 (Item 1): Header Megaphone Icon & Unified Bell + BoD 0-PII
  // =========================================================================
  const tabMgr = await openSession("manager", 1440, 900);
  await tabMgr.setAuthCookie("manager");
  await tabMgr.goto(`${BI_ORIGIN}/crm/leads`);
  await tabMgr.waitForFn(
    `Boolean(document.querySelector('[data-testid="bulletins-header-link"]')) && document.querySelector('[data-testid="transfer-notifications-badge"]')?.innerText?.trim() === "3"`,
    "Manager header bulletins Megaphone & unified bell badge=3 loaded",
  );

  const headerIconAudit = await tabMgr.evalJs(`(() => {
    const header = document.querySelector("header");
    const bulletinsLink = header?.querySelector('[data-testid="bulletins-header-link"]');
    const bulletinsSvgClass = bulletinsLink?.querySelector("svg")?.getAttribute("class") || "";
    const bellTriggers = Array.from(header?.querySelectorAll('[data-testid="transfer-notifications-trigger"]') || []);
    const bellTriggerSvgClass = bellTriggers[0]?.querySelector("svg")?.getAttribute("class") || "";
    const plainBellSvgs = Array.from(header?.querySelectorAll("svg.lucide-bell") || []).filter(
      (svg) => !(svg.getAttribute("class") || "").includes("lucide-bell-ring"),
    );
    const allBellRingSvgs = Array.from(header?.querySelectorAll("svg.lucide-bell-ring") || []);
    return {
      hasBulletinsLink: Boolean(bulletinsLink),
      bulletinsHasMegaphone: bulletinsSvgClass.includes("lucide-megaphone"),
      bulletinsHasBell: bulletinsSvgClass.includes("lucide-bell"),
      bellTriggerCount: bellTriggers.length,
      bellTriggerHasBellRing: bellTriggerSvgClass.includes("lucide-bell-ring"),
      plainBellSvgCount: plainBellSvgs.length,
      bellRingSvgCount: allBellRingSvgs.length,
      badgeText: document.querySelector('[data-testid="transfer-notifications-badge"]')?.innerText?.trim() || "",
    };
  })()`);

  // Open unified bell dropdown & confirm all 3 kinds appear together
  await tabMgr.clickElement(`document.querySelector('[data-testid="transfer-notifications-trigger"]')`);
  await tabMgr.waitForFn(
    `Boolean(document.querySelector('[data-testid="transfer-notifications-menu"]')) && (document.querySelector('[data-testid="transfer-notifications-menu"]')?.innerText || "").includes("Điều chuyển") && (document.querySelector('[data-testid="transfer-notifications-menu"]')?.innerText || "").includes("Lịch hẹn dự án") && (document.querySelector('[data-testid="transfer-notifications-menu"]')?.innerText || "").includes("Khiếu nại ghi công")`,
    "Unified bell dropdown shows Điều chuyển, Lịch hẹn dự án & Khiếu nại ghi công",
  );
  await tabMgr.screenshot(
    "01-unified-bell-combined-1440.png",
    "Header Megaphone icon and unified bell combining transfer and CRM alerts",
  );

  const bellMenuBefore = await tabMgr.evalJs(`(() => {
    const menu = document.querySelector('[data-testid="transfer-notifications-menu"]');
    const text = menu?.innerText || "";
    const crmItems = Array.from(menu?.querySelectorAll('[data-testid^="crm-notification-item-"]') || []).map((el) => ({
      testId: el.getAttribute("data-testid"),
      text: el.innerText,
    }));
    const transferItems = Array.from(menu?.querySelectorAll('[data-testid^="transfer-notification-item-"]') || []).map((el) => ({
      testId: el.getAttribute("data-testid"),
      text: el.innerText,
    }));
    return {
      menuTextHasAllThree:
        text.includes("Điều chuyển") &&
        text.includes("Lịch hẹn dự án") &&
        text.includes("Khiếu nại ghi công"),
      crmCount: crmItems.length,
      transferCount: transferItems.length,
      hasMarkAllBtn: Boolean(menu?.querySelector('[data-testid="transfer-notifications-mark-all"]')),
    };
  })()`);

  // Click the Khiếu nại ghi công CRM item -> marks it read AND navigates to /crm/management?tab=reconcile
  await tabMgr.clickElement(`(() => {
    const btns = Array.from(document.querySelectorAll('[data-testid^="crm-notification-item-"]'));
    return btns.find((b) => b.innerText.includes("Khiếu nại ghi công")) || null;
  })()`);
  await tabMgr.waitForFn(
    `window.location.pathname === "/crm/management" && window.location.search.includes("tab=reconcile")`,
    "Clicking CRM Khiếu nại ghi công item navigates to /crm/management?tab=reconcile",
  );
  await tabMgr.waitForFn(
    `document.querySelector('[data-testid="transfer-notifications-badge"]')?.innerText?.trim() === "2"`,
    "Unified bell unread badge decremented from 3 to 2 after item click",
  );
  const { rows: [mgrReadCheck1] } = await pool.query(
    `select count(*) filter (where read_at is not null)::integer as read_crm,
            count(*) filter (where read_at is null)::integer as unread_crm
       from public.crm_notifications
      where recipient_app_user_id = $1::uuid`,
    [manager.app],
  );

  // Re-open unified bell & click "Đánh dấu tất cả đã đọc" -> clears BOTH transfer + CRM sources
  await tabMgr.clickElement(`document.querySelector('[data-testid="transfer-notifications-trigger"]')`);
  await tabMgr.waitForFn(
    `Boolean(document.querySelector('[data-testid="transfer-notifications-mark-all"]'))`,
    "Mark-all button visible in unified bell dropdown",
  );
  await tabMgr.clickElement(`document.querySelector('[data-testid="transfer-notifications-mark-all"]')`);
  await tabMgr.waitForFn(
    `document.querySelector('[data-testid="transfer-notifications-badge"]') === null`,
    "Unified bell badge cleared after Đánh dấu tất cả đã đọc",
  );
  await new Promise((r) => setTimeout(r, 300));
  const { rows: [mgrAfterMarkAll] } = await pool.query(
    `select
       (select count(*)::integer from public.worker_identity_transfer_notifications
         where recipient_app_user_id = $1::uuid and read_at is null) as unread_transfer,
       (select count(*)::integer from public.crm_notifications
         where recipient_app_user_id = $1::uuid and read_at is null) as unread_crm`,
    [manager.app],
  );

  record(
    "Flow 1a. Header uses Megaphone (no Bell duplicate), single BellRing combines Transfer + CRM alerts, item-click marks read & navigates, Mark-All clears both sources",
    headerIconAudit.hasBulletinsLink &&
      headerIconAudit.bulletinsHasMegaphone &&
      !headerIconAudit.bulletinsHasBell &&
      headerIconAudit.bellTriggerCount === 1 &&
      headerIconAudit.bellTriggerHasBellRing &&
      headerIconAudit.plainBellSvgCount === 0 &&
      headerIconAudit.bellRingSvgCount === 1 &&
      headerIconAudit.badgeText === "3" &&
      bellMenuBefore.menuTextHasAllThree &&
      bellMenuBefore.crmCount === 2 &&
      bellMenuBefore.transferCount === 1 &&
      bellMenuBefore.hasMarkAllBtn &&
      mgrReadCheck1.read_crm === 1 &&
      mgrReadCheck1.unread_crm === 1 &&
      mgrAfterMarkAll.unread_transfer === 0 &&
      mgrAfterMarkAll.unread_crm === 0,
    { headerIconAudit, bellMenuBefore, mgrReadCheck1, mgrAfterMarkAll },
  );

  // Flow 1b: CRM_BOD_VIEWER gets 0 CRM items with 0 console / HTTP 403 / 5xx errors
  const tabBod = await openSession("bodViewer", 1440, 900);
  await tabBod.setAuthCookie("bodViewer");
  await tabBod.goto(`${BI_ORIGIN}/crm/management?tab=analytics`);
  await tabBod.waitForText("Hiệu suất Đa kênh (0-PII)");
  await new Promise((r) => setTimeout(r, 400));

  await tabBod.clickElement(`document.querySelector('[data-testid="transfer-notifications-trigger"]')`);
  await tabBod.waitForFn(
    `Boolean(document.querySelector('[data-testid="transfer-notifications-menu"]')) && !(document.querySelector('[data-testid="transfer-notifications-menu"]')?.innerText || "").includes("Đang tải")`,
    "BoD Viewer unified bell dropdown finished loading",
  );
  const bodBellAudit = await tabBod.evalJs(`(() => {
    const menu = document.querySelector('[data-testid="transfer-notifications-menu"]');
    const text = menu?.innerText || "";
    return {
      hasBadge: Boolean(document.querySelector('[data-testid="transfer-notifications-badge"]')),
      crmItemCount: menu?.querySelectorAll('[data-testid^="crm-notification-item-"]').length || 0,
      leakedProbe: text.includes("Sensitive BOD Probe") || text.includes("0999888777"),
      emptyCopyVisible: text.includes("Không có thông báo mới"),
    };
  })()`);
  const bodCrmNotifResp = tabBod.capturedJsonResponses.find((r) =>
    r.url.includes("/api/crm/notifications"),
  );

  record(
    "Flow 1b. CRM_BOD_VIEWER gets 0 CRM notifications (0-PII even with DB probe row) and 0 console / HTTP 403 / 5xx errors",
    !bodBellAudit.hasBadge &&
      bodBellAudit.crmItemCount === 0 &&
      !bodBellAudit.leakedProbe &&
      bodBellAudit.emptyCopyVisible &&
      bodCrmNotifResp?.status === 200 &&
      bodCrmNotifResp?.body?.ok === true &&
      bodCrmNotifResp?.body?.data?.unread_count === 0 &&
      Array.isArray(bodCrmNotifResp?.body?.data?.items) &&
      bodCrmNotifResp.body.data.items.length === 0 &&
      tabBod.allResponses403.length === 0 &&
      tabBod.allConsoleErrors.length === 0 &&
      tabBod.allResponses5xx.length === 0,
    {
      bodBellAudit,
      bodCrmNotifStatus: bodCrmNotifResp?.status,
      bodCrmNotifData: bodCrmNotifResp?.body?.data,
      bod403: tabBod.allResponses403,
      bodConsoleErrors: tabBod.allConsoleErrors,
    },
  );

  // =========================================================================
  // FLOW 2 (Item 2): 4-Column Kanban Responsive + Sidebar Expanded Proof & Zero "Hẹn ra cổng"
  // =========================================================================
  const RETIRED_JOINING_TERMS = ["Hẹn ra cổng", "Phiếu hẹn ra cổng", "Ra cổng nhận việc"];
  const retiredTermHits = [];
  async function assertZeroRetiredTerms(session, surfaceLabel) {
    const bodyText = await session.evalJs(`document.body?.innerText || ""`);
    const hits = RETIRED_JOINING_TERMS.filter((term) => bodyText.includes(term));
    retiredTermHits.push({ surface: surfaceLabel, hits });
    return hits;
  }

  const tabAgent = await openSession("agentA", 1440, 900);
  await tabAgent.setAuthCookie("agentA");

  // Check zero retired copy on /crm, /crm/inbox, /crm/leads (table + drawer), /crm/management
  await tabAgent.goto(`${BI_ORIGIN}/crm`);
  await tabAgent.waitForText("Việc cần xử lý hôm nay");
  await assertZeroRetiredTerms(tabAgent, "/crm");

  await tabAgent.goto(`${BI_ORIGIN}/crm/inbox`);
  await tabAgent.waitForFn(
    `(document.body?.innerText || "").includes("Hộp thư") || (document.body?.innerText || "").includes(${JSON.stringify(DISPUTE_NAME)})`,
    "Agent A /crm/inbox loaded",
  );
  await new Promise((r) => setTimeout(r, 400));
  // Click the seeded conversation if visible so Col 3 appointment/convert panel renders
  await tabAgent.evalJs(`(() => {
    const btn = Array.from(document.querySelectorAll("button")).find((b) => b.innerText.includes(${JSON.stringify(DISPUTE_NAME)}));
    if (btn) btn.click();
  })()`);
  await new Promise((r) => setTimeout(r, 400));
  await assertZeroRetiredTerms(tabAgent, "/crm/inbox");

  await tabAgent.goto(`${BI_ORIGIN}/crm/leads`);
  await tabAgent.waitForText("Nguyễn Thị Minh Khai");
  await assertZeroRetiredTerms(tabAgent, "/crm/leads (Table)");

  // Open CrmLeadDrawer on leadK1 and check zero retired copy
  await tabAgent.clickElement(`Array.from(document.querySelectorAll("tbody tr button")).find((b) => b.innerText.includes("Nguyễn Thị Minh Khai"))`);
  await tabAgent.waitForFn(
    `Boolean(document.querySelector('[data-testid="crm-drawer-open-dispute-btn"]')) && (document.querySelector('[role="dialog"]')?.innerText || "").includes("Đặt lịch gọi lại & Hẹn phỏng vấn")`,
    "CrmLeadDrawer opened for retired-copy check",
  );
  await assertZeroRetiredTerms(tabAgent, "CrmLeadDrawer");
  await tabAgent.clickElement(`document.querySelector('[role="dialog"] button[aria-label="Đóng hồ sơ"]')`);
  await new Promise((r) => setTimeout(r, 250));

  // Check /crm/management (Queue, Reconcile, Settings, Analytics)
  for (const mTab of ["queue", "reconcile", "settings", "analytics"]) {
    await tabMgr.goto(`${BI_ORIGIN}/crm/management?tab=${mTab}`);
    await tabMgr.waitForFn(
      `Boolean(document.querySelector('[data-testid="crm-tab-${mTab}"]'))`,
      `Manager /crm/management?tab=${mTab} loaded`,
    );
    await new Promise((r) => setTimeout(r, 350));
    await assertZeroRetiredTerms(tabMgr, `/crm/management?tab=${mTab}`);
  }

  // Switch /crm/leads to "Kanban 4 cột" and verify columns + 8 viewport×skin DOM proof with Left Sidebar Expanded!
  const EXPECTED_KANBAN_COLUMNS = [
    "Mới tiếp nhận",
    "Đang chăm sóc",
    "Hẹn phỏng vấn",
    "Đã chuyển đổi",
  ];
  const VIEWPORTS = [
    { name: "1440x900", tag: "1440", w: 1440, h: 900, expectSidebar: true, expectCol4MinW: 180 },
    { name: "1280x800", tag: "1280", w: 1280, h: 800, expectSidebar: true, expectCol4MinW: 180 },
    { name: "1024x768", tag: "1024", w: 1024, h: 768, expectSidebar: true, expectCol4MinW: 180 },
    { name: "390x844", tag: "390", w: 390, h: 844, expectSidebar: false, expectCol4MinW: 250 },
  ];

  async function measureKanbanDom(session) {
    return session.evalJs(`(() => {
      const aside = document.querySelector('aside[data-bi-chrome="sidebar"]');
      const ar = aside ? aside.getBoundingClientRect() : null;
      const asideStyle = aside ? window.getComputedStyle(aside) : null;
      const kanbanBtn = Array.from(document.querySelectorAll("button")).find((b) => b.innerText.includes("Kanban 4 cột"));
      const board = document.querySelector('[class*="kanbanBoard"]');
      const colEls = board ? Array.from(board.children) : [];
      const columns = colEls.map((col) => {
        const r = col.getBoundingClientRect();
        const title = (col.querySelector('[class*="kanbanColumnHeader"] span, span')?.innerText || "").trim();
        const cards = Array.from(col.querySelectorAll("article")).map((card) => {
          const cr = card.getBoundingClientRect();
          return {
            left: Math.round(cr.left * 10) / 10,
            right: Math.round(cr.right * 10) / 10,
            width: Math.round(cr.width * 10) / 10,
            overflowsCol: cr.right > r.right + 2,
          };
        });
        return {
          title,
          left: Math.round(r.left * 10) / 10,
          right: Math.round(r.right * 10) / 10,
          top: Math.round(r.top * 10) / 10,
          width: Math.round(r.width * 10) / 10,
          height: Math.round(r.height * 10) / 10,
          cardCount: cards.length,
          anyCardOverflowsCol: cards.some((c) => c.overflowsCol),
        };
      });
      return {
        theme: document.documentElement.getAttribute("data-theme"),
        layout: document.querySelector("[data-bi-layout]")?.getAttribute("data-bi-layout") || null,
        hasKanban4ColBtn: Boolean(kanbanBtn),
        innerWidth: window.innerWidth,
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
        overflowPx: Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth),
        sidebarVisible: Boolean(ar && ar.width >= 200 && ar.height >= 400 && asideStyle?.display !== "none"),
        sidebarRect: ar ? { left: Math.round(ar.left), right: Math.round(ar.right), width: Math.round(ar.width), height: Math.round(ar.height) } : null,
        columnCount: columns.length,
        columnTitles: columns.map((c) => c.title),
        columns,
      };
    })()`);
  }

  for (const skin of ["hr-partner", "hrpartner-glass"]) {
    await tabAgent.goto(`${BI_ORIGIN}/crm/leads`);
    await tabAgent.evalJs(`localStorage.setItem("mini-bi-theme", ${JSON.stringify(skin)})`);

    for (const vp of VIEWPORTS) {
      await tabAgent.setViewport(vp.w, vp.h);
      tabAgent.clearDiagnostics();
      await tabAgent.goto(`${BI_ORIGIN}/crm/leads`);
      await tabAgent.waitForFn(
        `Array.from(document.querySelectorAll("button")).some((b) => b.innerText.includes("Kanban 4 cột")) && (document.body?.innerText || "").includes("Nguyễn Thị Minh Khai")`,
        `${skin} ${vp.name} /crm/leads ready`,
      );
      await tabAgent.clickElement(
        `Array.from(document.querySelectorAll("button")).find((b) => b.innerText.includes("Kanban 4 cột"))`,
      );
      await tabAgent.waitForFn(
        `document.querySelectorAll("article").length >= 4 && (document.body?.innerText || "").includes("Đã chuyển đổi") && (document.body?.innerText || "").includes("Phạm Quốc Khánh")`,
        `${skin} ${vp.name} 4-column Kanban cards loaded`,
      );
      await new Promise((r) => setTimeout(r, 300));

      const km = await measureKanbanDom(tabAgent);
      await assertZeroRetiredTerms(tabAgent, `/crm/leads Kanban (${skin} ${vp.name})`);
      const col4 = km.columns.find((c) => c.title === "Đã chuyển đổi") || null;
      const allColsWithinViewport =
        km.columns.length === 4 &&
        km.columns.every((c) => c.left >= -1 && c.right <= km.innerWidth + 1 && !c.anyCardOverflowsCol);

      kanbanMetrics.push({
        skin,
        viewport: vp.name,
        theme: km.theme,
        layout: km.layout,
        sidebarVisible: km.sidebarVisible,
        sidebarWidth: km.sidebarRect?.width ?? 0,
        innerWidth: km.innerWidth,
        scrollWidth: km.scrollWidth,
        clientWidth: km.clientWidth,
        overflowPx: km.overflowPx,
        columnCount: km.columnCount,
        col4Rect: col4
          ? { left: col4.left, right: col4.right, width: col4.width, top: col4.top, cardCount: col4.cardCount }
          : null,
        allColsWithinViewport,
      });
      overflowChecks.push({
        skin,
        viewport: vp.name,
        surface: "/crm/leads (Kanban 4 cột)",
        theme: km.theme,
        overflowPx: km.overflowPx,
        scrollWidth: km.scrollWidth,
        clientWidth: km.clientWidth,
      });

      // Scroll slightly to show the 4-column board cleanly in viewport before capturing screenshot
      await tabAgent.evalJs(`(() => {
        document.querySelector('[class*="kanbanBoard"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
      })()`);
      await new Promise((r) => setTimeout(r, 150));
      await tabAgent.screenshot(
        `kanban-${skin}-${vp.tag}.png`,
        `4-column Kanban with sidebar on ${vp.name} (${skin})`,
      );

      record(
        `Flow 2 [${skin} / ${vp.name}] Kanban 4-col zero overflow, sidebar=${vp.expectSidebar ? "expanded" : "mobile"}, col4 unclipped`,
        km.theme === skin &&
          km.layout === "sidebar" &&
          km.hasKanban4ColBtn &&
          km.sidebarVisible === vp.expectSidebar &&
          km.overflowPx === 0 &&
          km.columnCount === 4 &&
          JSON.stringify(km.columnTitles) === JSON.stringify(EXPECTED_KANBAN_COLUMNS) &&
          col4 !== null &&
          col4.right <= km.innerWidth + 1 &&
          col4.width >= vp.expectCol4MinW &&
          allColsWithinViewport &&
          tabAgent.pageErrors.length === 0 &&
          tabAgent.consoleErrors.length === 0 &&
          tabAgent.responses5xx.length === 0,
        {
          skin,
          viewport: vp.name,
          theme: km.theme,
          layout: km.layout,
          sidebarVisible: km.sidebarVisible,
          sidebarRect: km.sidebarRect,
          overflowPx: km.overflowPx,
          columnTitles: km.columnTitles,
          columns: km.columns,
        },
      );
    }
  }

  // Reset Agent A back to 1440x900 hr-partner for Flows 3-5
  await tabAgent.setViewport(1440, 900);
  await tabAgent.evalJs(`localStorage.setItem("mini-bi-theme", "hr-partner")`);

  const totalRetiredHits = retiredTermHits.reduce((sum, r) => sum + r.hits.length, 0);
  record(
    "Flow 2-copy. Zero retired 'Hẹn ra cổng' / 'Phiếu hẹn ra cổng' / 'Ra cổng nhận việc' across all CRM surfaces",
    retiredTermHits.length >= 8 && totalRetiredHits === 0,
    { surfaceCount: retiredTermHits.length, retiredTermHits },
  );

  // =========================================================================
  // FLOW 3 (Item 3): /crm/re-engagement Phone Filter & Vietnamese Copy
  // =========================================================================
  await tabMgr.setViewport(1440, 900);
  await tabMgr.goto(`${BI_ORIGIN}/crm/re-engagement`);
  await tabMgr.waitForFn(
    `Boolean(document.querySelector('[data-testid="crm-reengagement-only-with-phone"]')) && (document.body?.innerText || "").includes(${JSON.stringify(OFF_WITH_PHONE_NAME)})`,
    "Re-engagement page loaded with phone filter checkbox and phone-having worker",
  );

  const reengageDefault = await tabMgr.evalJs(`(() => {
    const cb = document.querySelector('[data-testid="crm-reengagement-only-with-phone"]');
    const body = document.body?.innerText || "";
    return {
      checkedDefault: Boolean(cb?.checked),
      hasWithPhone: body.includes(${JSON.stringify(OFF_WITH_PHONE_NAME)}),
      hasNoPhone: body.includes(${JSON.stringify(OFF_NO_PHONE_NAME)}),
      hasLabelWaitCall: body.includes("Thời gian chờ gọi lại (ngày)"),
      hasSummaryWaitCall: body.includes("chờ gọi lại"),
      hasRawCooldown: /cooldown/i.test(body),
    };
  })()`);

  await tabMgr.screenshot(
    "03-reengagement-phone-filter-default-1440.png",
    "Re-engagement default phone filter checked with Vietnamese copy",
  );

  // Uncheck checkbox -> click "Áp dụng lọc" -> phone-less worker appears!
  await tabMgr.clickElement(`document.querySelector('[data-testid="crm-reengagement-only-with-phone"]')`);
  await tabMgr.clickElement(
    `Array.from(document.querySelectorAll('form button[type="submit"]')).find((b) => b.innerText.includes("Áp dụng lọc"))`,
  );
  await tabMgr.waitForFn(
    `(document.body?.innerText || "").includes(${JSON.stringify(OFF_NO_PHONE_NAME)})`,
    "Unchecking Có số điện thoại reveals phone-less worker",
  );
  const reengageUnchecked = await tabMgr.evalJs(`({
    checked: Boolean(document.querySelector('[data-testid="crm-reengagement-only-with-phone"]')?.checked),
    hasWithPhone: (document.body?.innerText || "").includes(${JSON.stringify(OFF_WITH_PHONE_NAME)}),
    hasNoPhone: (document.body?.innerText || "").includes(${JSON.stringify(OFF_NO_PHONE_NAME)}),
  })`);

  // Click "Mặc định chính sách" -> re-checks checkbox & hides phone-less worker again!
  await tabMgr.clickElement(
    `Array.from(document.querySelectorAll("button")).find((b) => b.innerText.includes("Mặc định chính sách"))`,
  );
  await tabMgr.waitForFn(
    `Boolean(document.querySelector('[data-testid="crm-reengagement-only-with-phone"]')?.checked) && !(document.body?.innerText || "").includes(${JSON.stringify(OFF_NO_PHONE_NAME)})`,
    "Mặc định chính sách re-checks Có số điện thoại and hides phone-less worker",
  );
  const reengageAfterReset = await tabMgr.evalJs(`({
    checked: Boolean(document.querySelector('[data-testid="crm-reengagement-only-with-phone"]')?.checked),
    hasWithPhone: (document.body?.innerText || "").includes(${JSON.stringify(OFF_WITH_PHONE_NAME)}),
    hasNoPhone: (document.body?.innerText || "").includes(${JSON.stringify(OFF_NO_PHONE_NAME)}),
  })`);

  // Also check /crm/management?tab=settings for ZERO raw "Cooldown"
  await tabMgr.goto(`${BI_ORIGIN}/crm/management?tab=settings`);
  await tabMgr.waitForText("Thời gian chờ gọi lại sau khi kết thúc đợt chăm sóc");
  const settingsCooldownAudit = await tabMgr.evalJs(`(() => {
    const body = document.body?.innerText || "";
    return {
      hasWaitCallSettingsLabel: body.includes("Thời gian chờ gọi lại sau khi kết thúc đợt chăm sóc"),
      hasRawCooldown: /cooldown/i.test(body),
    };
  })()`);

  record(
    "Flow 3. /crm/re-engagement Có số điện thoại checked by default, uncheck reveals phone-less worker, reset re-checks, & zero raw 'Cooldown' copy",
    reengageDefault.checkedDefault === true &&
      reengageDefault.hasWithPhone === true &&
      reengageDefault.hasNoPhone === false &&
      reengageDefault.hasLabelWaitCall === true &&
      reengageDefault.hasSummaryWaitCall === true &&
      reengageDefault.hasRawCooldown === false &&
      reengageUnchecked.checked === false &&
      reengageUnchecked.hasWithPhone === true &&
      reengageUnchecked.hasNoPhone === true &&
      reengageAfterReset.checked === true &&
      reengageAfterReset.hasWithPhone === true &&
      reengageAfterReset.hasNoPhone === false &&
      settingsCooldownAudit.hasWaitCallSettingsLabel === true &&
      settingsCooldownAudit.hasRawCooldown === false,
    { reengageDefault, reengageUnchecked, reengageAfterReset, settingsCooldownAudit },
  );

  // =========================================================================
  // FLOW 4 (Item 4): PM PROJECT_APPOINTMENT Bell Alert & /crm Today Card
  // =========================================================================
  await tabAgent.goto(`${BI_ORIGIN}/crm/leads?open_cycle_id=${leadPmAppt.care_cycle_id}`);
  await tabAgent.waitForFn(
    `Boolean(document.querySelector('[role="dialog"] select[aria-label="Loại lịch hẹn"]'))`,
    "Agent A CrmLeadDrawer appointment form ready",
  );
  await tabAgent.setSelectValue('[role="dialog"] select[aria-label="Loại lịch hẹn"]', "INTERVIEW");
  await tabAgent.setInputValue(
    '[role="dialog"] input[aria-label="Thời gian hẹn"]',
    `${tomorrowVn}T09:30`,
  );
  await tabAgent.setSelectValue('[role="dialog"] select[aria-label="Dự án lịch hẹn"]', "PROJ_HF2_A");
  await tabAgent.setInputValue(
    '[role="dialog"] input[aria-label="Ghi chú tiếp đón"]',
    PM_APPT_WELCOME_NOTE,
  );
  await tabAgent.clickElement(
    `Array.from(document.querySelectorAll('[role="dialog"] button')).find((b) => b.innerText.includes("Đặt lịch phỏng vấn"))`,
  );
  await tabAgent.waitForText("Đã đặt lịch hẹn phỏng vấn");

  // 4a. Pure internal PM (NO CRM role!) logs in -> sees PROJECT_APPOINTMENT in unified bell -> deep_link '/direct-entry/workers' -> marks read
  const tabPmPure = await openSession("pmPure", 1440, 900);
  await tabPmPure.setAuthCookie("pmPure");
  await tabPmPure.goto(`${BI_ORIGIN}/dashboard`);
  await tabPmPure.waitForFn(
    `Boolean(document.querySelector('[data-testid="transfer-notifications-badge"]'))`,
    "Pure internal PM unified bell badge rendered on /dashboard",
  );
  const pureNotifResp = tabPmPure.capturedJsonResponses.find((r) =>
    r.url.includes("/api/crm/notifications"),
  );
  const purePmNotifItem = pureNotifResp?.body?.data?.items?.find(
    (n) => n.kind === "PROJECT_APPOINTMENT" && String(n.body || "").includes(PM_APPT_LEAD_PHONE),
  );

  await tabPmPure.clickElement(`document.querySelector('[data-testid="transfer-notifications-trigger"]')`);
  await tabPmPure.waitForFn(
    `Boolean(document.querySelector('[data-testid="transfer-notifications-menu"]')) && (document.querySelector('[data-testid="transfer-notifications-menu"]')?.innerText || "").includes("Lịch hẹn dự án") && (document.querySelector('[data-testid="transfer-notifications-menu"]')?.innerText || "").includes(${JSON.stringify(PM_APPT_LEAD_NAME)})`,
    "Pure internal PM bell menu shows Lịch hẹn dự án notification",
  );
  await tabPmPure.screenshot(
    "04a-pure-pm-bell-alert-1440.png",
    "Pure internal PM without CRM role receives PROJECT_APPOINTMENT bell alert",
  );
  await tabPmPure.clickElement(
    `document.querySelector('[data-testid="crm-notification-item-${purePmNotifItem.notification_id}"]')`,
  );
  await tabPmPure.waitForFn(
    `window.location.pathname === "/direct-entry/workers"`,
    "Pure internal PM clicking PROJECT_APPOINTMENT navigates to /direct-entry/workers",
  );
  await new Promise((r) => setTimeout(r, 400));
  const { rows: [purePmDbRow] } = await pool.query(
    "select read_at is not null as is_read, deep_link_path from public.crm_notifications where notification_id = $1::uuid",
    [purePmNotifItem.notification_id],
  );

  // 4b. PM WITH CRM role logs in -> sees PROJECT_APPOINTMENT ('/crm') AND Today card with unmasked phone while ownership stays with Agent A
  const tabPmCrm = await openSession("pmCrm", 1440, 900);
  await tabPmCrm.setAuthCookie("pmCrm");
  await tabPmCrm.goto(`${BI_ORIGIN}/crm`);
  await tabPmCrm.waitForFn(
    `Boolean(document.querySelector('[data-testid="crm-today-managed-project-appointments"]')) && Boolean(document.querySelector('[data-testid="transfer-notifications-badge"]'))`,
    "CRM PM /crm Today managed-project card & bell badge loaded",
  );

  const crmPmNotifResp = tabPmCrm.capturedJsonResponses.find((r) =>
    r.url.includes("/api/crm/notifications"),
  );
  const crmPmNotifItem = crmPmNotifResp?.body?.data?.items?.find(
    (n) => n.kind === "PROJECT_APPOINTMENT" && String(n.body || "").includes(PM_APPT_LEAD_PHONE),
  );

  const pmTodayCardAudit = await tabPmCrm.evalJs(`(() => {
    const sec = document.querySelector('[data-testid="crm-today-managed-project-appointments"]');
    const text = sec?.innerText || "";
    return {
      present: Boolean(sec),
      hasHeading: text.includes("Ứng viên hẹn đến dự án tôi quản lý"),
      hasCandidateName: text.includes(${JSON.stringify(PM_APPT_LEAD_NAME)}),
      hasUnmaskedPhone: text.includes(${JSON.stringify(PM_APPT_LEAD_PHONE)}),
      hasProjectName: text.includes("Dự án Foxconn Quế Võ"),
      hasWelcomeNote: text.includes(${JSON.stringify(PM_APPT_WELCOME_NOTE)}),
      hasAdvisorName: text.includes(${JSON.stringify(agentA.displayName)}),
      hasIntakeLink: Boolean(sec?.querySelector('a[href^="/direct-entry/workers"]')),
      otherAdvisorNameIsPlainSpan: !Array.from(sec?.querySelectorAll("button") || []).some((b) =>
        b.innerText.includes(${JSON.stringify(PM_APPT_LEAD_NAME)}),
      ),
    };
  })()`);

  await tabPmCrm.evalJs(
    `document.querySelector('[data-testid="crm-today-managed-project-appointments"]')?.scrollIntoView({ block: "center" })`,
  );
  await new Promise((r) => setTimeout(r, 200));
  await tabPmCrm.screenshot(
    "04b-crm-pm-today-managed-appointments-1440.png",
    "CRM PM Today workspace shows managed project candidate with unmasked phone",
  );

  // Mark CRM PM notification read via bell dropdown click
  await tabPmCrm.clickElement(`document.querySelector('[data-testid="transfer-notifications-trigger"]')`);
  await tabPmCrm.waitForFn(
    `Boolean(document.querySelector('[data-testid="crm-notification-item-${crmPmNotifItem.notification_id}"]'))`,
    "CRM PM bell shows PROJECT_APPOINTMENT item",
  );
  await tabPmCrm.clickElement(
    `document.querySelector('[data-testid="crm-notification-item-${crmPmNotifItem.notification_id}"]')`,
  );
  await new Promise((r) => setTimeout(r, 400));

  const { rows: [pmOwnerCheck] } = await pool.query(
    `select
       (select assigned_app_user_id::text from public.crm_care_cycles where care_cycle_id = $1::uuid) as cycle_owner,
       (select read_at is not null from public.crm_notifications where notification_id = $2::uuid) as crm_pm_read`,
    [leadPmAppt.care_cycle_id, crmPmNotifItem.notification_id],
  );

  record(
    "Flow 4. Agent books INTERVIEW -> pure internal PM gets /direct-entry/workers bell alert & marks read; CRM PM gets /crm bell alert & sees unmasked phone in Today card while advisor keeps ownership",
    Boolean(purePmNotifItem) &&
      purePmNotifItem.deep_link_path === "/direct-entry/workers" &&
      purePmDbRow?.is_read === true &&
      Boolean(crmPmNotifItem) &&
      crmPmNotifItem.deep_link_path === "/crm" &&
      pmTodayCardAudit.present &&
      pmTodayCardAudit.hasHeading &&
      pmTodayCardAudit.hasCandidateName &&
      pmTodayCardAudit.hasUnmaskedPhone &&
      pmTodayCardAudit.hasProjectName &&
      pmTodayCardAudit.hasWelcomeNote &&
      pmTodayCardAudit.hasAdvisorName &&
      pmTodayCardAudit.hasIntakeLink &&
      pmTodayCardAudit.otherAdvisorNameIsPlainSpan &&
      pmOwnerCheck?.cycle_owner === agentA.app &&
      pmOwnerCheck?.crm_pm_read === true,
    { purePmNotifItem, purePmDbRow, crmPmNotifItem, pmTodayCardAudit, pmOwnerCheck },
  );

  // =========================================================================
  // FLOW 5 (Item 5): Cross-Project Guard & Attribution Disputes End-to-End UI
  // =========================================================================
  // 5A. Verify cross-project + different-recruiter entry landed in PENDING_RECONCILE
  const { rows: [crossConvRow] } = await pool.query(
    `select status, match_tier, entry_id::text, candidate_entry_id::text, match_confidence_note
       from public.crm_conversions
      where care_cycle_id = $1::uuid`,
    [leadCross.care_cycle_id],
  );
  const { rows: [crossEntryRow] } = await pool.query(
    "select recruiter_id::text from public.direct_entries where entry_id = $1::uuid",
    [eCross.entryId],
  );

  await tabMgr.goto(`${BI_ORIGIN}/crm/management?tab=reconcile`);
  await tabMgr.waitForFn(
    `(document.querySelector('[data-testid="crm-tab-reconcile"]')?.innerText || "").includes("Đối soát & Khiếu nại") && (document.body?.innerText || "").includes(${JSON.stringify(CROSS_LEAD_NAME)})`,
    "Manager /crm/management?tab=reconcile shows Đối soát & Khiếu nại with cross-project PENDING_RECONCILE row",
  );
  const crossReconcileUiOk = await tabMgr.evalJs(`(() => {
    const tabText = document.querySelector('[data-testid="crm-tab-reconcile"]')?.innerText || "";
    const body = document.body?.innerText || "";
    return {
      tabHasNewLabel: tabText.includes("Đối soát & Khiếu nại"),
      hasCrossLeadName: body.includes(${JSON.stringify(CROSS_LEAD_NAME)}),
      hasCrossProjectNote: body.includes("khác dự án tư vấn"),
    };
  })()`);

  record(
    "Flow 5a. Cross-project + different-recruiter entry lands in PENDING_RECONCILE on 'Đối soát & Khiếu nại' without altering recruiter_id",
    crossConvRow?.status === "PENDING_RECONCILE" &&
      crossConvRow?.match_tier === "TIER3_MANAGER_RECONCILED" &&
      crossConvRow?.entry_id === null &&
      crossConvRow?.candidate_entry_id === eCross.entryId &&
      crossEntryRow?.recruiter_id === recAgentBId &&
      crossReconcileUiOk.tabHasNewLabel &&
      crossReconcileUiOk.hasCrossLeadName &&
      crossReconcileUiOk.hasCrossProjectNote,
    { crossConvRow, crossEntryRow, crossReconcileUiOk },
  );

  // 5B. Agent A verifies Drawer dispute trigger, opens CrmDisputeDialog from /crm/leads, looks up phone, submits dispute
  await tabAgent.goto(`${BI_ORIGIN}/crm/leads?open_cycle_id=${leadDispA.care_cycle_id}`);
  await tabAgent.waitForFn(
    `Boolean(document.querySelector('[data-testid="crm-drawer-open-dispute-btn"]'))`,
    "CrmLeadDrawer displays crm-drawer-open-dispute-btn",
  );
  const drawerDisputeTriggerVisible = await tabAgent.evalJs(
    `Boolean(document.querySelector('[data-testid="crm-drawer-open-dispute-btn"]'))`,
  );
  await tabAgent.clickElement(`document.querySelector('[role="dialog"] button[aria-label="Đóng hồ sơ"]')`);
  await new Promise((r) => setTimeout(r, 250));

  await tabAgent.clickElement(`document.querySelector('[data-testid="crm-leads-open-dispute-btn"]')`);
  await tabAgent.waitForFn(
    `Boolean(document.querySelector('[data-testid="crm-dispute-dialog"]'))`,
    "CrmDisputeDialog opened from /crm/leads toolbar",
  );
  await tabAgent.setInputValue('[data-testid="crm-dispute-lookup-input"]', DISPUTE_PHONE);
  await tabAgent.clickElement(`document.querySelector('[data-testid="crm-dispute-lookup-btn"]')`);
  await tabAgent.waitForFn(
    `Boolean(document.querySelector('[data-testid="crm-dispute-entry-${eDisp.entryId}"]'))`,
    "Lookup returned disputed direct_entries row",
  );

  // Ensure the entry radio is selected
  const radioChecked = await tabAgent.evalJs(
    `Boolean(document.querySelector('[data-testid="crm-dispute-entry-${eDisp.entryId}"] input[type="radio"]')?.checked)`,
  );
  if (!radioChecked) {
    await tabAgent.clickElement(
      `document.querySelector('[data-testid="crm-dispute-entry-${eDisp.entryId}"] input[type="radio"]')`,
    );
  }
  const DISPUTE_REASON =
    "Tôi đã gọi tư vấn đầy đủ chế độ lương, gửi tin nhắn Zalo OA và đặt lịch cho ứng viên Đỗ Văn Tranh Chấp Ghi Công.";
  await tabAgent.setInputValue('[data-testid="crm-dispute-reason-input"]', DISPUTE_REASON);
  await tabAgent.clickElement(`document.querySelector('[data-testid="crm-dispute-submit-btn"]')`);
  await tabAgent.waitForFn(
    `(document.querySelector('[data-testid="crm-dispute-my-list"]')?.innerText || "").includes("Đang chờ duyệt") && (document.querySelector('[data-testid="crm-dispute-my-list"]')?.innerText || "").includes(${JSON.stringify(DISPUTE_NAME)})`,
    "Agent A sees Đang chờ duyệt under Khiếu nại của tôi",
  );
  await tabAgent.screenshot(
    "05a-agent-dispute-dialog-submitted-1440.png",
    "Agent A submits attribution dispute and sees Đang chờ duyệt",
  );

  const { rows: [createdDisputeRow] } = await pool.query(
    `select dispute_id::text, status, version
       from public.crm_attribution_disputes
      where entry_id = $1::uuid and claimant_app_user_id = $2::uuid
      order by created_at desc
      limit 1`,
    [eDisp.entryId, agentA.app],
  );
  assert.ok(createdDisputeRow?.dispute_id, "Dispute row must exist in DB");
  const disputeId = createdDisputeRow.dispute_id;

  // Manager checks unified bell -> sees ATTRIBUTION_DISPUTE_OPENED -> navigates to /crm/management?tab=reconcile -> resolves!
  await tabMgr.goto(`${BI_ORIGIN}/crm/leads`);
  await tabMgr.waitForFn(
    `Boolean(document.querySelector('[data-testid="transfer-notifications-badge"]'))`,
    "Manager unified bell shows new unread ATTRIBUTION_DISPUTE_OPENED badge",
  );
  await tabMgr.clickElement(`document.querySelector('[data-testid="transfer-notifications-trigger"]')`);
  await tabMgr.waitForFn(
    `Array.from(document.querySelectorAll('[data-testid^="crm-notification-item-"]')).some((b) => b.innerText.includes("Khiếu nại ghi công") && b.innerText.includes(${JSON.stringify(DISPUTE_NAME)}))`,
    "Manager unified bell shows ATTRIBUTION_DISPUTE_OPENED for Agent A",
  );
  await tabMgr.clickElement(`(() => {
    const btns = Array.from(document.querySelectorAll('[data-testid^="crm-notification-item-"]'));
    return btns.find((b) => b.innerText.includes("Khiếu nại ghi công") && b.innerText.includes(${JSON.stringify(DISPUTE_NAME)})) || null;
  })()`);
  await tabMgr.waitForFn(
    `window.location.pathname === "/crm/management" && window.location.search.includes("tab=reconcile") && Boolean(document.querySelector('[data-testid="crm-dispute-card-${disputeId}"]'))`,
    "Manager navigated to /crm/management?tab=reconcile and sees dispute card",
  );

  const mgrDisputeCardAudit = await tabMgr.evalJs(`(() => {
    const card = document.querySelector('[data-testid="crm-dispute-card-${disputeId}"]');
    const link = document.querySelector('[data-testid="crm-dispute-open-worker-${disputeId}"]');
    const text = card?.innerText || "";
    return {
      cardFound: Boolean(card),
      hasEvidenceAttempts: text.includes("1 tương tác"),
      hasEvidenceAppts: text.includes("1 lịch hẹn"),
      hasEvidenceChats: text.includes("2 tin OA/FB") || text.includes("tin OA/FB"),
      hasActualEntryName: text.includes(${JSON.stringify(DISPUTE_NAME)}),
      hasActualProject: text.includes("Dự án Goertek Nam Sơn"),
      hasRecruiterName: text.includes(${JSON.stringify(agentB.displayName)}),
      hasWorkerLink: Boolean(link),
      workerLinkText: link?.innerText?.trim() || "",
      workerLinkHref: link?.getAttribute("href") || "",
    };
  })()`);

  const MGR_RESOLUTION_NOTE =
    "Đã đối chiếu cuộc gọi + lịch hẹn + tin nhắn Zalo OA xác nhận Agent A chăm sóc trước; duyệt chuyển ghi công CRM.";
  await tabMgr.setInputValue(`[data-testid="crm-dispute-note-${disputeId}"]`, MGR_RESOLUTION_NOTE);
  await tabMgr.evalJs(
    `document.querySelector('[data-testid="crm-dispute-card-${disputeId}"]')?.scrollIntoView({ block: "center" })`,
  );
  await new Promise((r) => setTimeout(r, 200));
  await tabMgr.screenshot(
    "05b-manager-reconcile-dispute-evidence-1440.png",
    "Manager Reconcile and Disputes tab comparing CRM evidence vs actual entry",
  );

  await tabMgr.clickElement(`document.querySelector('[data-testid="crm-dispute-approve-${disputeId}"]')`);
  await tabMgr.waitForText("Đã chấp nhận chuyển ghi công CRM cho người khiếu nại");
  await tabMgr.waitForFn(
    `document.querySelector('[data-testid="crm-dispute-card-${disputeId}"]') === null`,
    "Approved dispute card cleared from OPEN list",
  );

  // Verify DB state after approval: APPROVED_FOR_CLAIMANT + direct_entries.recruiter_id UNTOUCHED!
  const { rows: [afterResolveDb] } = await pool.query(
    `select
       (select status from public.crm_attribution_disputes where dispute_id = $1::uuid) as dispute_status,
       (select resolution_note from public.crm_attribution_disputes where dispute_id = $1::uuid) as resolution_note,
       (select recruiter_id::text from public.direct_entries where entry_id = $2::uuid) as entry_recruiter_id,
       (select marketing_owner_app_user_id::text from public.crm_conversions where entry_id = $2::uuid and status = 'CONFIRMED' limit 1) as confirmed_crm_owner`,
    [disputeId, eDisp.entryId],
  );

  // Agent A sees ATTRIBUTION_DISPUTE_RESOLVED in unified bell!
  await tabAgent.goto(`${BI_ORIGIN}/crm/leads`);
  await tabAgent.waitForFn(
    `Boolean(document.querySelector('[data-testid="transfer-notifications-badge"]'))`,
    "Agent A unified bell badge shows ATTRIBUTION_DISPUTE_RESOLVED",
  );
  await tabAgent.clickElement(`document.querySelector('[data-testid="transfer-notifications-trigger"]')`);
  await tabAgent.waitForFn(
    `Array.from(document.querySelectorAll('[data-testid^="crm-notification-item-"]')).some((b) => b.innerText.includes("Khiếu nại ghi công"))`,
    "Agent A unified bell lists ATTRIBUTION_DISPUTE_RESOLVED",
  );
  const agentResolvedNotif = tabAgent.capturedJsonResponses
    .filter((r) => r.url.includes("/api/crm/notifications"))
    .flatMap((r) => r.body?.data?.items || [])
    .find((n) => n.kind === "ATTRIBUTION_DISPUTE_RESOLVED" && n.dispute_id === disputeId);

  record(
    "Flow 5b. Attribution Dispute end-to-end: Agent submits from CrmDisputeDialog -> Manager reviews evidence & approves -> APPROVED_FOR_CLAIMANT, direct_entries.recruiter_id untouched, Agent receives ATTRIBUTION_DISPUTE_RESOLVED bell",
    drawerDisputeTriggerVisible &&
      mgrDisputeCardAudit.cardFound &&
      mgrDisputeCardAudit.hasEvidenceAttempts &&
      mgrDisputeCardAudit.hasEvidenceAppts &&
      mgrDisputeCardAudit.hasEvidenceChats &&
      mgrDisputeCardAudit.hasActualEntryName &&
      mgrDisputeCardAudit.hasActualProject &&
      mgrDisputeCardAudit.hasRecruiterName &&
      mgrDisputeCardAudit.hasWorkerLink &&
      mgrDisputeCardAudit.workerLinkText.includes("Mở hồ sơ NLĐ") &&
      mgrDisputeCardAudit.workerLinkHref.startsWith("/direct-entry/workers?search=") &&
      afterResolveDb?.dispute_status === "APPROVED_FOR_CLAIMANT" &&
      afterResolveDb?.resolution_note === MGR_RESOLUTION_NOTE &&
      afterResolveDb?.entry_recruiter_id === recAgentAId &&
      afterResolveDb?.confirmed_crm_owner === agentA.app &&
      Boolean(agentResolvedNotif),
    {
      drawerDisputeTriggerVisible,
      disputeId,
      mgrDisputeCardAudit,
      afterResolveDb,
      agentResolvedNotif,
    },
  );

  // =========================================================================
  // Additional Key-Surface Overflow Checks across both skins (1440x900 & 390x844)
  // =========================================================================
  const extraSurfaces = [
    {
      label: "/crm/re-engagement",
      url: `${BI_ORIGIN}/crm/re-engagement`,
      waitExpr: `Boolean(document.querySelector('[data-testid="crm-reengagement-only-with-phone"]'))`,
    },
    {
      label: "/crm/management?tab=reconcile",
      url: `${BI_ORIGIN}/crm/management?tab=reconcile`,
      waitExpr: `Boolean(document.querySelector('[data-testid="crm-disputes-manager-section"]'))`,
    },
  ];
  for (const skin of ["hr-partner", "hrpartner-glass"]) {
    await tabMgr.goto(`${BI_ORIGIN}/crm/re-engagement`);
    await tabMgr.evalJs(`localStorage.setItem("mini-bi-theme", ${JSON.stringify(skin)})`);
    for (const vp of VIEWPORTS) {
      await tabMgr.setViewport(vp.w, vp.h);
      for (const s of extraSurfaces) {
        await tabMgr.goto(s.url);
        await tabMgr.waitForFn(s.waitExpr, `${skin} ${vp.name} ${s.label}`);
        await new Promise((r) => setTimeout(r, 200));
        const m = await tabMgr.measureLayout();
        overflowChecks.push({
          skin,
          viewport: vp.name,
          surface: s.label,
          theme: m.theme,
          overflowPx: m.overflowPx,
          scrollWidth: m.scrollWidth,
          clientWidth: m.clientWidth,
        });
      }
    }
  }
  const extraOverflowMax = overflowChecks.reduce((mx, c) => Math.max(mx, c.overflowPx ?? 0), 0);
  record(
    "Flow 5c. Zero horizontal overflow across /crm/re-engagement & /crm/management?tab=reconcile on all 4 viewports × 2 skins",
    extraOverflowMax === 0,
    { checkedCount: overflowChecks.length, maxOverflowPx: extraOverflowMax },
  );

  // =========================================================================
  // FLOW 6: Global Telemetry Gate Across ALL Sessions
  // =========================================================================
  const finalTelemetry = collectTelemetry();
  record(
    "Flow 6. Global telemetry gate (page_error_count === 0, console_error_count === 0, http_5xx_count === 0, bod_http_403_count === 0)",
    finalTelemetry.page_error_count === 0 &&
      finalTelemetry.console_error_count === 0 &&
      finalTelemetry.http_5xx_count === 0 &&
      finalTelemetry.bod_http_403_count === 0,
    finalTelemetry,
  );
} catch (err) {
  runError = err;
  console.error("\nE2E RUN FAILED:", err);
  process.exitCode = 1;
} finally {
  const { summaryPath, summary } = writeSummaryFile();
  await cleanup();
  console.log("\n=== CRM V1 HOTFIX 2 E2E SUMMARY ===");
  console.log(`SUMMARY_JSON=${summaryPath}`);
  console.log(`PASSED_CASES=${summary.passed_cases}/${summary.total_cases}`);
  console.log(`MAX_OVERFLOW_PX=${summary.max_overflow_px}`);
  console.log(
    `TELEMETRY=page_errors:${summary.telemetry.page_error_count} console_errors:${summary.telemetry.console_error_count} http_5xx:${summary.telemetry.http_5xx_count} bod_403:${summary.telemetry.bod_http_403_count}`,
  );
  for (const s of summary.screenshots) {
    console.log(`Screenshot: ${s.path} | ${s.caption}`);
  }
}
