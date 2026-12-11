/**
 * CRM V1 Phase 4 (Navigation Cleanup, Priority Auto-Assign X1/X2, Weighted Soft Auto-Dispatch,
 * BoD 0-PII Dispatch Weights, Voluntary Release to Queue & Priority-Reclaim Cron)
 * — Self-Contained Real PG18 + Next.js + Headless Chrome CDP E2E Suite.
 *
 * Flows verified:
 *   1. Hạng mục 1 (Navigation & Redirects):
 *      - Navbar displays `CRM` (never "Chăm sóc NLĐ" or "NLĐ nghỉ việc").
 *      - `/dashboard` has NO standalone `offboarding` tab.
 *      - `/workforce/offboarding` & `/dashboard?tab=offboarding` redirect (Hotfix #3):
 *        * `CRM_MANAGER` (`can_manage_crm = true`) -> `/crm/re-engagement`
 *        * `CRM_AGENT_A` (`can_operate = true, can_manage_crm = false`) -> `/crm/leads` (and direct `/crm/re-engagement` -> Access Denied)
 *        * non-CRM user (`can_operate = false`) -> `/dashboard`
 *   2. Hạng mục 2 (Admin Policy Settings X1/X2 & Weighted Auto-Dispatch toggle):
 *      - `CRM_ADMIN` updates `X1`, `X2`, `auto_weighted_dispatch_enabled` on `/crm/management?tab=settings`,
 *        saves & reloads to confirm persistence.
 *   3. Hạng mục 2, 3 & UAT Item 4 (BoD 0-PII Weights + Campaigns fallback, Manager Read-Only,
 *      Queue Weighted Dispatch, Standalone `tab=campaigns`, `/crm/re-engagement` no-project enqueue):
 *      - `CRM_BOD_VIEWER` opens `/crm/management?tab=weights` & `?tab=campaigns` (falls back to
 *        `analytics`, `crm-tab-campaigns` hidden, 0 applicant PII in DOM & API, 403 on PII routes),
 *        edits `CRM_AGENT_A` weight to `1.50`, saves & reloads to verify persistence.
 *      - `CRM_MANAGER` verifies `crm-tab-campaigns` at tab #2 with active count pill, `tab=queue`
 *        no longer renders campaigns card, creates/searches/toggles campaign on `tab=campaigns`,
 *        verifies `/crm/re-engagement` manage-campaigns link & zero `#enq-project`/`#enq-kcn`,
 *        and enqueues eligible `OFF` worker with `target_project_id === null` + `previous_project_id`.
 *   4. Hạng mục 3 & UAT Items 1-2 (Agent Priority Badge, Voluntary Release, Reclaim Banner, Cron & Copy Hygiene):
 *      - `CRM_AGENT_A` opens `CrmLeadDrawer` for a priority-assigned lead -> verifies
 *        `crm-priority-badge`, clicks `crm-release-to-queue-btn`, enters reason (>= 3 chars),
 *        confirms -> verifies release + `crm-reclaim-reason-banner` on a reclaimed lead.
 *      - `POST /api/cron/crm-priority-reclaim` returns `401` on wrong secret & `200` on valid
 *        Bearer `CRON_SECRET`, reclaiming the expired priority lead.
 *      - DOM copy hygiene gate verifies 0 occurrences of internal jargon (`Tầng 1/2/3`, `(DNC)`,
 *        `Kho chờ QUEUED`, `(APPROVE)`, `(REJECT)`, `(10 màu)`, etc.) across 6 CRM surfaces.
 *   5. 3-Source Offboarding Routing & Dedicated Vendor Pool:
 *      - `/crm/re-engagement`: origin filter (`""`, `"HRP_DIRECT"`, `"HRP_CTV"`, `"VENDOR"`) and
 *        origin badges (`HRP trực tiếp`, `NLĐ nghỉ · CTV`, `Nguồn Vendor`) + partner names next to `last_project_name`.
 *      - `/crm/management?tab=queue`: toggle `Kho chờ` (`crm-queue-mode-general`) vs `Kho NLĐ Vendor nghỉ`
 *        (`crm-queue-mode-vendor`), Vendor lead appears ONLY in `Kho NLĐ Vendor nghỉ`,
 *        `crm-auto-dispatch-weighted-btn` hidden on `Kho NLĐ Vendor nghỉ` & weighted dispatch in `Kho chờ`
 *        never touches Vendor leads, and `Nguồn Vendor` / `NLĐ nghỉ · CTV` badges render.
 *      - `/crm` & `/crm/leads` (Hotfix #4 Manager-Only Vendor Pool): `CRM_AGENT_A` does NOT see
 *        `crm-today-vendor-pool-card` or `crm-chip-vendor-pool`, `?pool_bucket=VENDOR_OFFBOARDING`
 *        sanitizes cleanly to `GENERAL` with 0 Vendor leads/403s, direct Vendor pool API returns 403;
 *        `CRM_MANAGER` sees `crm-today-vendor-pool-card`, `crm-chip-vendor-pool`, `Nguồn Vendor`, and
 *        partner name; after Manager explicitly `ASSIGN`s a Vendor lead to `CRM_AGENT_A`, Agent sees
 *        unmasked phone + neutral `NLĐ cũ nghỉ` with ZERO `Nguồn Vendor` or partner name on Table,
 *        Kanban, and `CrmLeadDrawer` (while `NLĐ nghỉ · CTV` remains unredacted).
 *   6. Responsive & Dual-Skin Matrix (`hr-partner` & `hrpartner-glass` × `1440x900` & `390x844`):
 *      - Full-window screenshots & layout checks across `/crm/management?tab=weights`,
 *        `/crm/management?tab=settings`, `/crm/management?tab=queue` (General & `Kho NLĐ Vendor nghỉ`),
 *        `/crm/management?tab=campaigns`, `/crm/leads` (Drawer open & `Kho NLĐ Vendor nghỉ`),
 *        `/crm/re-engagement`, and `/dashboard`.
 *      - Global gates: `max_overflow_px === 0`, `page_error_count === 0`,
 *        `console_error_count === 0`, `http_5xx_count === 0`, and `0` forbidden copy strings.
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
const DEFAULT_EVIDENCE_DIR = path.join(os.tmpdir(), "crm-v1-phase4-e2e-evidence");
const EVIDENCE_DIR = process.env.CRM_PHASE4_E2E_EVIDENCE_DIR || DEFAULT_EVIDENCE_DIR;

function resolveChromePath() {
  const candidates = [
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
mkdirSync(EVIDENCE_DIR, { recursive: true });

// Deterministic local-only test secrets for ephemeral E2E server
const TEST_TOKEN_ENCRYPTION_KEY =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const TEST_CRON_SECRET = "e2e-phase4-cron-secret-2026";
const ZALO_EXT_ID = "oa_e2e_phase4_001";

const checks = [];
const overflowChecks = [];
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
const nextUuid = () => `e4e00000-0000-4000-8000-${String(seq++).padStart(12, "0")}`;
const nextIdem = (prefix = "p4e2e") => `${prefix}_${String(seq++).padStart(6, "0")}_1234567890`;
const sha256 = (text) => createHash("sha256").update(text, "utf8").digest("hex");

// RSA JWT issuer for local Supabase Auth mock
const { publicKey: jwtPublicKey, privateKey: jwtPrivateKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
});
const jwtPublicJwk = {
  ...jwtPublicKey.export({ format: "jwk" }),
  kid: "crm-phase4-e2e-kid-1",
  alg: "RS256",
  use: "sig",
};

function makeJwt(sub, sessionId) {
  const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url");
  const signingInput =
    b64({ alg: "RS256", typ: "JWT", kid: "crm-phase4-e2e-kid-1" }) +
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
  for (const s of allSessions) {
    for (const e of s.allPageErrors) pageErrors.push({ session: s.label, error: e });
    for (const e of s.allConsoleErrors) consoleErrors.push({ session: s.label, error: e });
    for (const e of s.allResponses5xx) http5xx.push({ session: s.label, ...e });
  }
  return {
    page_error_count: pageErrors.length,
    console_error_count: consoleErrors.length,
    http_5xx_count: http5xx.length,
    page_errors: pageErrors,
    console_errors: consoleErrors,
    http_5xx: http5xx,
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
      telemetry.http_5xx_count === 0,
    error: runError ? String(runError?.stack || runError) : null,
    passed_cases: checks.filter((c) => c.ok).length,
    total_cases: checks.length,
    max_overflow_px: maxOverflowPx,
    overflow_checks: overflowChecks,
    telemetry,
    screenshots,
    cases: checks,
  };
  const summaryPath = path.join(EVIDENCE_DIR, "e2e-summary.json");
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

  tmpDir = mkdtempSync(path.join(os.tmpdir(), "crm-phase4-e2e-pg18-"));
  pgData = path.join(tmpDir, "data");
  pgLog = path.join(tmpDir, "postgres.log");
  chromeProfileDir = mkdtempSync(path.join(os.tmpdir(), "crm-phase4-e2e-cdp-"));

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
    loadConfig: async () => ({ databaseUrl: dbUrl, projectRef: "crmphase4e2e", usesPooler: false }),
    createClient: (url) => new Client({ connectionString: url }),
    log: () => {},
    errorLog: (m) => console.error(m),
  });
  record("0a. PG18 started & all 318+ migrations applied", applyRes.appliedCount >= 318, {
    pgPort,
    appliedCount: applyRes.appliedCount,
  });

  pool = new Pool({
    host: "127.0.0.1",
    port: pgPort,
    user: "postgres",
    database: "postgres",
    max: 12,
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
  // Seed Actors, Org Links, Projects, Briefs, Weights, Leads & Glass Skin
  // =========================================================================
  const OWNER = {
    auth: "e4e10000-0000-4000-8000-000000000001",
    app: "e4e10000-0000-4000-8000-000000000002",
    session: "e4e10000-0000-4000-8000-000000000003",
    email: "owner.phase4e2e@hrpartner.vn",
    displayName: "Owner Phase4 E2E",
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
     select g.group_id, $1::uuid, 'ADMIN_ASSIGNMENT', 'Seed Phase4 E2E full admin'
       from public.authz_user_groups g where g.code = 'SYSTEM_ADMIN'`,
    [OWNER.app],
  );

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
    let empCode = null;
    if (withPerson) {
      const personId = nextUuid();
      empCode = `HRP${String(9400 + seq).padStart(4, "0")}`;
      await pool.query(
        `insert into public.organization_persons (person_id, employee_code, full_name, status, version)
         values ($1::uuid, $2, $3, 'ACTIVE', 1)`,
        [personId, empCode, displayName],
      );
      await pool.query(
        `insert into public.organization_account_person_links (app_user_id, person_id, started_at, source_kind, reason)
         values ($1::uuid, $2::uuid, '2026-01-01T00:00:00Z', 'ADMIN_MUTATION', 'Seed Phase4 E2E person link')`,
        [app, personId],
      );
      const deptId = deptByKey[deptKey] ?? deptByKey.MARKETING ?? deptByKey.RECRUITMENT;
      if (deptId) {
        await pool.query(
          `insert into public.organization_person_department_memberships (person_id, department_id, started_at, reason)
           values ($1::uuid, $2::uuid, '2026-01-01T00:00:00Z', 'Seed Phase4 E2E dept membership')`,
          [personId, deptId],
        );
      }
    }
    return { auth, app, session, email, displayName, empCode };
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

  const crmAdmin = await seedUser("p4.admin", "CRM Admin P4", { withPerson: true, deptKey: "MARKETING" });
  const bodViewer = await seedUser("p4.bod", "BOD Viewer P4", { withPerson: false });
  const manager = await seedUser("p4.manager", "CRM Manager P4", { withPerson: true, deptKey: "MARKETING" });
  const agentA = await seedUser("p4.agent.a", "Nguyễn Thị Hoa A", { withPerson: true, deptKey: "MARKETING" });
  const agentB = await seedUser("p4.agent.b", "Trần Văn Nam B", { withPerson: true, deptKey: "RECRUITMENT" });
  const nonCrmUser = await seedUser("p4.regular", "Nhân Sự Thường P4", { withPerson: true, deptKey: "RECRUITMENT" });

  await createCrmGroupAndAssign("P4_ADMIN_GRP", "Nhóm Quản trị CRM P4", "CRM_ADMIN", [crmAdmin]);
  await createCrmGroupAndAssign("P4_BOD_GRP", "Nhóm BOD 0-PII P4", "CRM_BOD_VIEWER", [bodViewer]);
  await createCrmGroupAndAssign("P4_MGR_GRP", "Nhóm Quản lý CRM P4", "CRM_MANAGER", [manager]);
  await createCrmGroupAndAssign("P4_AGENT_GRP", "Nhóm Chuyên viên CRM P4", "CRM_AGENT", [agentA, agentB]);

  const ACTORS = { owner: OWNER, crmAdmin, bodViewer, manager, agentA, agentB, nonCrmUser };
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

  // Seed industrial park, projects, team, recruiter & active recruitment briefs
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
      "insert into public.administrative_provinces (province_id, province_code, display_name) values ($1::uuid, 'P4_BN', 'Bắc Ninh')",
      [provinceId],
    );
    await pool.query(
      "insert into public.industrial_parks (industrial_park_id, industrial_park_code, province_id, display_name, active) values ($1::uuid, 'P4_QV', $2::uuid, 'KCN Quế Võ', true)",
      [parkId, provinceId],
    );
  }

  await pool.query(
    `insert into public.direct_entry_projects (project_id, display_name, location_address, active)
     values ('PROJ_P4_FOX', 'Dự án Foxconn Bắc Ninh', 'Cổng số 2, KCN Quế Võ, Bắc Ninh', true),
            ('PROJ_P4_GOER', 'Dự án Goertek Quế Võ', 'Cổng chính KCN Nam Sơn', true)`,
  );
  await pool.query(
    `insert into public.direct_entry_labor_types (labor_type_key, display_name, reporting_key, sort_order, active)
     values ('CHINH_THUC', 'Chính thức', 'chinh_thuc', 10, true)
     on conflict (labor_type_key) do update set active = true`,
  );

  // Link agentA as sole HRP PM of PROJ_P4_FOX so Web Quick-Apply naturally triggers PRIORITY_WEB_PROJECT_PM
  const teamId = nextUuid();
  const recAgentAId = nextUuid();
  await pool.query(
    "insert into public.teams (team_id, code, display_name, active) values ($1::uuid, 'P4_TEAM', 'Đội Tuyển dụng Phase4 E2E', true)",
    [teamId],
  );
  await pool.query(
    "insert into public.recruiters (recruiter_id, display_name, active) values ($1::uuid, $2, true)",
    [recAgentAId, agentA.displayName],
  );
  await pool.query(
    "insert into public.recruiter_provider_memberships (recruiter_id, provider_type, valid_from, is_current) values ($1::uuid, 'hrp', '2020-01-01', true)",
    [recAgentAId],
  );
  await pool.query(
    "insert into public.recruiter_team_memberships (recruiter_id, team_id, valid_from, is_current) values ($1::uuid, $2::uuid, '2020-01-01', true)",
    [recAgentAId, teamId],
  );
  await pool.query(
    "insert into public.direct_entry_app_user_recruiter_links (app_user_id, recruiter_id, verified, valid_from, is_current) values ($1::uuid, $2::uuid, true, '2020-01-01', true)",
    [agentA.app, recAgentAId],
  );
  await pool.query(
    `insert into public.direct_entry_project_manager_assignments (project_id, manager_recruiter_id, valid_from, is_current)
     values ('PROJ_P4_FOX', $1::uuid, '2026-01-01', true),
            ('PROJ_P4_GOER', $1::uuid, '2026-01-01', true)`,
    [recAgentAId],
  );

  const briefPayload = (projectId, customerName) => ({
    project_id: projectId,
    industrial_park_id: parkId,
    general: {
      customer_name: customerName,
      investment_origin: "Đài Loan",
      manufacturing_industry: "Điện tử",
      job_description: "Lắp ráp linh kiện điện tử phòng sạch",
      environment_types: ["CLEAN_ROOM"],
      work_postures: ["SITTING"],
      shift_pattern: "TWO_SHIFTS",
      shift_details: "Ca ngày 08h-20h / Ca đêm 20h-08h",
      manager_name: agentA.displayName,
      manager_phone: "0911222333",
      labor_type_keys: ["CHINH_THUC"],
      supply_schedule_text: "Đón ứng viên lúc 07h30 hàng ngày",
      expected_headcount: 100,
    },
    candidate: {
      age_min: 18,
      age_max: 42,
      gender_requirement: "ANY",
      education_requirement: "NONE",
      experience_required: false,
      experience_details: null,
      accept_former_customer_workers: true,
      entry_assessment_text: null,
      other_requirements_text: null,
    },
    compensation: {
      base_salary_vnd: "6800000",
      base_salary_conditions: "Đủ 26 công",
      attendance_bonus_vnd: "500000",
      attendance_bonus_conditions: "Đi làm đủ chuyên cần",
      living_allowance_vnd: "800000",
      living_allowance_conditions: "Hỗ trợ nhà ở + đi lại",
      seniority_allowance_vnd: null,
      seniority_allowance_conditions: null,
      eyesight_allowance_vnd: null,
      eyesight_allowance_conditions: null,
      other_allowance_text: "Phụ cấp phòng sạch 300k",
      average_income_min_vnd: "9500000",
      average_income_max_vnd: "13000000",
      salary_payment_schedule: "Ngày 10 hàng tháng",
      salary_advance_available: true,
      salary_advance_amount_vnd: "2000000",
      salary_advance_schedule: "Ứng ngày 25",
      weekly_salary_available: false,
      weekly_salary_payment_schedule: null,
      day_shift_8h_vnd: null,
      day_shift_11h_vnd: null,
      night_shift_8h_vnd: null,
      night_shift_11h_vnd: null,
      sunday_day_11h_vnd: null,
      sunday_night_11h_vnd: null,
      holiday_day_11h_vnd: null,
      holiday_night_11h_vnd: null,
      ppe_provided: true,
      ppe_details: "Áo phòng sạch",
      other_benefits: "Hỗ trợ KTX",
    },
    documents: {
      require_original_cccd_and_copy: true,
      require_certified_resume: false,
      require_health_certificate_within_6_months: true,
      require_photo_3x4: true,
      require_degree_or_certificate: false,
      require_social_insurance_book: false,
      require_other_documents: false,
      other_documents_text: null,
    },
  });

  const foxBrief = await rpcDirect(
    "recruitment_post_create",
    [agentA.auth, agentA.app, JSON.stringify(briefPayload("PROJ_P4_FOX", "Foxconn Bắc Ninh")), nextUuid()],
    ["uuid", "uuid", "jsonb", "text"],
  );
  await rpcDirect(
    "recruitment_post_create",
    [agentA.auth, agentA.app, JSON.stringify(briefPayload("PROJ_P4_GOER", "Goertek Quế Võ")), nextUuid()],
    ["uuid", "uuid", "jsonb", "text"],
  );
  const { rows: [foxAlias] } = await pool.query(
    "select alias_slug from public.recruitment_project_brief_slug_aliases where brief_id = $1::uuid and is_canonical = true",
    [foxBrief.post.brief_id],
  );
  const foxSlug = foxAlias?.alias_slug;
  assert.ok(foxSlug, `Foxconn brief must have canonical alias_slug: ${JSON.stringify(foxBrief)}`);

  // Seed initial dispatch weights: agentA starts at 1.25 (BoD will edit to 1.50 via UI!),
  // agentB at 1.00, while manager/crmAdmin have auto_dispatch_enabled = false so weighted dispatch targets agents.
  const upsertWeightCasts = [
    "uuid", "uuid", "uuid", "numeric", "boolean", "integer", "text", "integer", "text",
  ];
  await rpcDirect(
    "crm_upsert_dispatch_weight_v1",
    [crmAdmin.auth, crmAdmin.app, agentA.app, 1.25, true, 40, "Initial Agent A", 0, nextIdem("w_a")],
    upsertWeightCasts,
  );
  await rpcDirect(
    "crm_upsert_dispatch_weight_v1",
    [crmAdmin.auth, crmAdmin.app, agentB.app, 1.00, true, 40, "Initial Agent B", 0, nextIdem("w_b")],
    upsertWeightCasts,
  );
  await rpcDirect(
    "crm_upsert_dispatch_weight_v1",
    [crmAdmin.auth, crmAdmin.app, manager.app, 0, false, null, "Manager excluded from auto-dispatch", 0, nextIdem("w_m")],
    upsertWeightCasts,
  );
  await rpcDirect(
    "crm_upsert_dispatch_weight_v1",
    [crmAdmin.auth, crmAdmin.app, crmAdmin.app, 0, false, null, "Admin excluded from auto-dispatch", 0, nextIdem("w_adm")],
    upsertWeightCasts,
  );
  await rpcDirect(
    "crm_upsert_dispatch_weight_v1",
    [crmAdmin.auth, crmAdmin.app, OWNER.app, 0, false, null, "Owner excluded from auto-dispatch", 0, nextIdem("w_own")],
    upsertWeightCasts,
  );

  // Track all applicant PII strings for strict 0-PII assertions on BoD screens
  const KNOWN_APPLICANT_PII = [];
  const trackPii = (...vals) => {
    for (const v of vals) if (v) KNOWN_APPLICANT_PII.push(v);
  };

  // Seed 5 QUEUED leads for Manager "Chia tự động theo Trọng số"
  const createManualCasts = [
    "uuid", "uuid", "text", "text", "text", "uuid", "text", "uuid",
    "uuid", "text", "text", "integer", "text", "boolean", "boolean", "text",
  ];
  const queuedCycleIds = [];
  for (let i = 1; i <= 5; i += 1) {
    const name = `Lê Kho Chờ Trọng Số ${i}`;
    const phone = `097810000${i}`;
    trackPii(name, phone);
    const created = await rpcDirect(
      "crm_create_manual_lead_v1",
      [
        manager.auth, manager.app, name, phone, "FACEBOOK", null,
        i % 2 === 0 ? "PROJ_P4_GOER" : "PROJ_P4_FOX", parkId, provinceId,
        "Quế Võ", `Lead kho chung số ${i} chờ chia trọng số`, 1997, "Nam",
        false, false, nextIdem(`q_lead_${i}`),
      ],
      createManualCasts,
    );
    assert.ok(created?.care_cycle_id, `queued lead ${i} must be seeded`);
    queuedCycleIds.push(created.care_cycle_id);
  }

  // Helper to fetch cycle_id by phone
  async function findOpenCycleByPhone(phone) {
    const { rows: [row] } = await pool.query(
      `select c.care_cycle_id::text, c.queue_state, c.assigned_app_user_id::text,
              c.assignment_origin, c.priority_reclaim_due_at,
              c.previous_assigned_app_user_id::text, c.last_reclaim_reason, c.reclaimed_to_pool_count
         from public.crm_care_cycles c
         join public.crm_contact_phones cp on cp.contact_id = c.contact_id and cp.active = true
        where cp.phone_normalized = $1
        order by c.created_at desc
        limit 1`,
      [phone],
    );
    return row;
  }

  // Priority Lead 1: active priority-assigned to agentA (agentA will inspect badge & release to queue via UI)
  const PRIORITY_RELEASE_NAME = "Nguyễn Ưu Tiên Trả Kho";
  const PRIORITY_RELEASE_PHONE = "0978200001";
  trackPii(PRIORITY_RELEASE_NAME, PRIORITY_RELEASE_PHONE);
  await rpcDirect(
    "recruitment_post_public_portal_apply_v1",
    [foxSlug, PRIORITY_RELEASE_NAME, PRIORITY_RELEASE_PHONE, nextIdem("web_prio_rel")],
    ["text", "text", "text", "text"],
  );
  const priorityReleaseRow = await findOpenCycleByPhone(PRIORITY_RELEASE_PHONE);
  assert.equal(priorityReleaseRow?.assigned_app_user_id, agentA.app, "priority release lead assigned to agentA");
  assert.ok(priorityReleaseRow?.priority_reclaim_due_at, "priority release lead must have priority_reclaim_due_at");

  // Priority Lead 2: expired priority_reclaim_due_at (cron endpoint will reclaim it!)
  const PRIORITY_EXPIRED_NAME = "Phạm Quá Hạn Ưu Tiên";
  const PRIORITY_EXPIRED_PHONE = "0978200002";
  trackPii(PRIORITY_EXPIRED_NAME, PRIORITY_EXPIRED_PHONE);
  await rpcDirect(
    "recruitment_post_public_portal_apply_v1",
    [foxSlug, PRIORITY_EXPIRED_NAME, PRIORITY_EXPIRED_PHONE, nextIdem("web_prio_exp")],
    ["text", "text", "text", "text"],
  );
  const priorityExpiredRow = await findOpenCycleByPhone(PRIORITY_EXPIRED_PHONE);
  assert.equal(priorityExpiredRow?.assigned_app_user_id, agentA.app, "expired priority lead assigned to agentA");
  await pool.query(
    "update public.crm_care_cycles set priority_reclaim_due_at = now() - interval '2 hours' where care_cycle_id = $1::uuid",
    [priorityExpiredRow.care_cycle_id],
  );

  // Priority Lead 3: showcase lead kept active for responsive Drawer screenshots across both skins & viewports
  const PRIORITY_SHOWCASE_NAME = "Trần Ưu Tiên Trưng Bày";
  const PRIORITY_SHOWCASE_PHONE = "0978200003";
  trackPii(PRIORITY_SHOWCASE_NAME, PRIORITY_SHOWCASE_PHONE);
  await rpcDirect(
    "recruitment_post_public_portal_apply_v1",
    [foxSlug, PRIORITY_SHOWCASE_NAME, PRIORITY_SHOWCASE_PHONE, nextIdem("web_prio_show")],
    ["text", "text", "text", "text"],
  );
  const priorityShowcaseRow = await findOpenCycleByPhone(PRIORITY_SHOWCASE_PHONE);
  assert.equal(priorityShowcaseRow?.assigned_app_user_id, agentA.app, "showcase priority lead assigned to agentA");

  // Reclaimed Lead: previously owned by agentB -> released via RELEASE_TO_QUEUE -> assigned to agentA so crm-reclaim-reason-banner displays!
  const RECLAIMED_LEAD_NAME = "Đỗ Từng Thu Hồi";
  const RECLAIMED_LEAD_PHONE = "0978300001";
  const RECLAIMED_SEED_REASON = "Ứng viên muốn chuyển ca ngày tại KCN Quế Võ";
  trackPii(RECLAIMED_LEAD_NAME, RECLAIMED_LEAD_PHONE, "079200099988");
  const reclaimedCreated = await rpcDirect(
    "crm_create_manual_lead_v1",
    [
      agentB.auth, agentB.app, RECLAIMED_LEAD_NAME, RECLAIMED_LEAD_PHONE, "MANUAL", null,
      "PROJ_P4_GOER", parkId, provinceId, "Bắc Ninh", "Lead đã trả kho từ Agent B", 1995, "Nữ",
      true, false, nextIdem("recl_seed"),
    ],
    createManualCasts,
  );
  const assignClaimCasts = ["uuid", "uuid", "text", "uuid[]", "uuid", "integer", "text", "text"];
  await rpcDirect(
    "crm_assign_or_claim_cycles_v1",
    [agentB.auth, agentB.app, "RELEASE_TO_QUEUE", [reclaimedCreated.care_cycle_id], null, null, RECLAIMED_SEED_REASON, nextIdem("recl_rel_b")],
    assignClaimCasts,
  );
  await rpcDirect(
    "crm_assign_or_claim_cycles_v1",
    [manager.auth, manager.app, "ASSIGN", [reclaimedCreated.care_cycle_id], agentA.app, null, "Giao lead sau thu hồi cho Agent A", nextIdem("recl_assign_a")],
    assignClaimCasts,
  );

  // Seed initial active CRM campaign so `crm-tab-campaigns` displays active count pill
  const seededCampaign = await rpcDirect(
    "crm_upsert_campaign_v1",
    [
      manager.auth, manager.app, null, null,
      "P4_RECARE_INIT", "Chiến dịch Tái chăm sóc P4", "OFFBOARDING",
      null, null, manager.app, true, nextIdem("camp_p4_init"),
    ],
    ["uuid", "uuid", "uuid", "integer", "text", "text", "text", "text", "uuid", "uuid", "boolean", "text"],
  );
  assert.ok(seededCampaign?.campaign_id, "seededCampaign must be created");

  // Seed 3-source offboarding actors: collaborator (CTV) & vendor + vendor recruiter
  const CTV_PARTNER_ID = "ctv_p4_e2e";
  const CTV_PARTNER_NAME = "CTV Minh Tâm Bắc Ninh";
  const VENDOR_PARTNER_ID = "vnd_p4_e2e";
  const VENDOR_PARTNER_NAME = "NCC Hưng Thịnh P4";
  await pool.query(
    `insert into public.collaborators (collaborator_id, display_name, active, version)
     values ($1, $2, true, 1)
     on conflict (collaborator_id) do update set display_name = excluded.display_name, active = true`,
    [CTV_PARTNER_ID, CTV_PARTNER_NAME],
  );
  await pool.query(
    `insert into public.vendors (vendor_id, display_name, active, version)
     values ($1, $2, true, 1)
     on conflict (vendor_id) do update set display_name = excluded.display_name, active = true`,
    [VENDOR_PARTNER_ID, VENDOR_PARTNER_NAME],
  );
  const { rows: [sysVendorTeamRow] } = await pool.query(
    "select public.direct_entry_system_vendor_team_id()::text as team_id",
  );
  const sysVendorTeamId = sysVendorTeamRow.team_id;
  const recVendorId = nextUuid();
  await pool.query(
    "insert into public.recruiters (recruiter_id, display_name, active) values ($1::uuid, 'CTV Vendor P4 E2E', true)",
    [recVendorId],
  );
  await pool.query(
    "insert into public.recruiter_provider_memberships (recruiter_id, provider_type, vendor_id, valid_from, is_current) values ($1::uuid, 'vendor', $2, '2020-01-01', true)",
    [recVendorId, VENDOR_PARTNER_ID],
  );

  // Helper to seed SUBMITTED -> OFF entries cleanly across HRP_DIRECT / HRP_CTV / VENDOR
  async function seedOffboardingEntry({
    projectId = "PROJ_P4_FOX",
    displayName,
    phone,
    cccd,
    recruiterId = recAgentAId,
    entryTeamId = teamId,
    providerType = "hrp",
    collaboratorId = null,
    vendorId = null,
    workDaysAgo = 60,
    offDaysAgo = 35,
    leaveReason = "Hết hợp đồng dự án cũ",
    disableOffboardingAutoTrigger = false,
  }) {
    trackPii(displayName, phone, cccd);
    const { rows: [dates] } = await pool.query(
      `select
         (public.direct_entry_authorization_date() - ($1::integer * interval '1 day'))::date::text as work_date,
         (public.direct_entry_authorization_date() - ($2::integer * interval '1 day'))::date::text as off_date`,
      [workDaysAgo, offDaysAgo],
    );
    const workerId = nextUuid();
    const workerCode = `NLD-${String(8600000 + seq++).padStart(7, "0")}`;
    await pool.query(
      `insert into public.worker_profiles (
         worker_id, worker_code, identity_status, national_id_normalized, national_id_kind,
         display_name, display_name_norm, phone, created_by_user_id, updated_by_user_id
       ) values (
         $1::uuid, $2, 'VERIFIED', $3, 'CCCD_12',
         $4, public.worker_identity_normalize_name($4), $5, $6::uuid, $6::uuid
       )`,
      [workerId, workerCode, cccd, displayName, phone, OWNER.app],
    );

    const candId = nextUuid();
    const subId = nextUuid();
    const entryId = nextUuid();
    const empCode = `hrp-2026-${String(760000 + seq++).padStart(6, "0")}`;
    const details = {
      display_name: displayName,
      date_of_birth: { state: "unknown" },
      national_id: { state: "provided", value: cccd },
      address: { state: "unknown" },
      phone: { state: "provided", value: phone },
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
           provider_type, collaborator_id, vendor_id, labor_type, worker_id,
           intake_confirmation_status, intake_confirmed_at, transfer_activation_pending
         ) values (
           $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5,
           $6::date, $7, $8::jsonb, $9::uuid, $10::uuid,
           $11, $12, $13, 'TEMPORARY', $14::uuid,
           'CONFIRMED', now(), false
         )`,
        [
          entryId,
          subId,
          candId,
          OWNER.app,
          projectId,
          dates.work_date,
          empCode,
          JSON.stringify(details),
          recruiterId,
          entryTeamId,
          providerType,
          providerType === "hrp" ? collaboratorId : null,
          providerType === "vendor" ? vendorId : null,
          workerId,
        ],
      );
      await c.query(
        "update public.direct_entry_submissions set state = 'SUBMITTED', version = version + 1 where submission_id = $1::uuid",
        [subId],
      );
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
          [entryId, dates.work_date, OWNER.app, r1, dates.off_date, leaveReason, r2],
        );
      } finally {
        if (disableOffboardingAutoTrigger) {
          await c.query(
            "alter table public.direct_entry_employment_status_events enable trigger crm_direct_entry_employment_status_offboarding_trg",
          );
        }
      }
      await c.query("commit");
    } catch (err) {
      await c.query("rollback").catch(() => {});
      throw err;
    } finally {
      c.release();
    }
    return { entryId, workerId, workerCode, empCode };
  }

  // Historical eligible OFF workers for `/crm/re-engagement` (Flow 3d + Flow 3d-bis origin filter)
  const OFF_WORKER_NAME = "Phạm Văn Nghỉ Việc P4";
  const OFF_WORKER_PHONE = "0978400001";
  const OFF_WORKER_CCCD = "079200044455";
  await seedOffboardingEntry({
    projectId: "PROJ_P4_FOX",
    displayName: OFF_WORKER_NAME,
    phone: OFF_WORKER_PHONE,
    cccd: OFF_WORKER_CCCD,
    recruiterId: recAgentAId,
    entryTeamId: teamId,
    providerType: "hrp",
    workDaysAgo: 60,
    offDaysAgo: 35,
    leaveReason: "Hết hợp đồng dự án cũ",
    disableOffboardingAutoTrigger: true,
  });

  const REENGAGE_DIRECT_NAME = "Hoàng Văn Nghỉ Trực Tiếp P4";
  const REENGAGE_DIRECT_PHONE = "0978400004";
  const REENGAGE_CTV_NAME = "Vũ Thị Nghỉ CTV P4";
  const REENGAGE_CTV_PHONE = "0978400002";
  const REENGAGE_VENDOR_NAME = "Bùi Văn Nghỉ Vendor P4";
  const REENGAGE_VENDOR_PHONE = "0978400003";

  await seedOffboardingEntry({
    projectId: "PROJ_P4_FOX",
    displayName: REENGAGE_DIRECT_NAME,
    phone: REENGAGE_DIRECT_PHONE,
    cccd: "079200044458",
    recruiterId: recAgentAId,
    entryTeamId: teamId,
    providerType: "hrp",
    workDaysAgo: 58,
    offDaysAgo: 28,
    leaveReason: "Chuyển chỗ ở",
    disableOffboardingAutoTrigger: true,
  });
  await seedOffboardingEntry({
    projectId: "PROJ_P4_GOER",
    displayName: REENGAGE_CTV_NAME,
    phone: REENGAGE_CTV_PHONE,
    cccd: "079200044456",
    recruiterId: recAgentAId,
    entryTeamId: teamId,
    providerType: "hrp",
    collaboratorId: CTV_PARTNER_ID,
    workDaysAgo: 55,
    offDaysAgo: 25,
    leaveReason: "Về quê việc gia đình",
    disableOffboardingAutoTrigger: true,
  });
  await seedOffboardingEntry({
    projectId: "PROJ_P4_GOER",
    displayName: REENGAGE_VENDOR_NAME,
    phone: REENGAGE_VENDOR_PHONE,
    cccd: "079200044457",
    recruiterId: recVendorId,
    entryTeamId: sysVendorTeamId,
    providerType: "vendor",
    vendorId: VENDOR_PARTNER_ID,
    workDaysAgo: 52,
    offDaysAgo: 22,
    leaveReason: "Hết đợt tăng cường Vendor",
    disableOffboardingAutoTrigger: true,
  });

  // Live-trigger SUBMITTED -> OFF entries (trigger enabled) for Queue / Vendor Pool / Today / Leads / Drawer
  const LIVE_VENDOR_CLAIM_NAME = "Trần Văn Vendor Rời Dự Án 1";
  const LIVE_VENDOR_CLAIM_PHONE = "0978500001";
  const LIVE_VENDOR_KEEP_NAME = "Ngô Thị Vendor Rời Dự Án 2";
  const LIVE_VENDOR_KEEP_PHONE = "0978500002";
  const LIVE_CTV_NAME = "Lê Thị CTV Nghỉ Việc";
  const LIVE_CTV_PHONE = "0978500003";
  const LIVE_DIRECT_NAME = "Đặng Văn HRP Trực Tiếp";
  const LIVE_DIRECT_PHONE = "0978500004";

  await seedOffboardingEntry({
    projectId: "PROJ_P4_FOX",
    displayName: LIVE_VENDOR_CLAIM_NAME,
    phone: LIVE_VENDOR_CLAIM_PHONE,
    cccd: "079200055501",
    recruiterId: recVendorId,
    entryTeamId: sysVendorTeamId,
    providerType: "vendor",
    vendorId: VENDOR_PARTNER_ID,
    workDaysAgo: 40,
    offDaysAgo: 2,
    leaveReason: "Nghỉ dự án Vendor 1",
    disableOffboardingAutoTrigger: false,
  });
  await seedOffboardingEntry({
    projectId: "PROJ_P4_GOER",
    displayName: LIVE_VENDOR_KEEP_NAME,
    phone: LIVE_VENDOR_KEEP_PHONE,
    cccd: "079200055502",
    recruiterId: recVendorId,
    entryTeamId: sysVendorTeamId,
    providerType: "vendor",
    vendorId: VENDOR_PARTNER_ID,
    workDaysAgo: 40,
    offDaysAgo: 2,
    leaveReason: "Nghỉ dự án Vendor 2",
    disableOffboardingAutoTrigger: false,
  });
  await seedOffboardingEntry({
    projectId: "PROJ_P4_FOX",
    displayName: LIVE_CTV_NAME,
    phone: LIVE_CTV_PHONE,
    cccd: "079200055503",
    recruiterId: recAgentAId,
    entryTeamId: teamId,
    providerType: "hrp",
    collaboratorId: CTV_PARTNER_ID,
    workDaysAgo: 40,
    offDaysAgo: 2,
    leaveReason: "Nghỉ việc CTV",
    disableOffboardingAutoTrigger: false,
  });
  await seedOffboardingEntry({
    projectId: "PROJ_P4_GOER",
    displayName: LIVE_DIRECT_NAME,
    phone: LIVE_DIRECT_PHONE,
    cccd: "079200055504",
    recruiterId: recAgentAId,
    entryTeamId: teamId,
    providerType: "hrp",
    workDaysAgo: 40,
    offDaysAgo: 2,
    leaveReason: "Nghỉ việc trực tiếp",
    disableOffboardingAutoTrigger: false,
  });

  const liveVendorClaimSeedRow = await findOpenCycleByPhone(LIVE_VENDOR_CLAIM_PHONE);
  const liveVendorKeepSeedRow = await findOpenCycleByPhone(LIVE_VENDOR_KEEP_PHONE);
  const liveCtvSeedRow = await findOpenCycleByPhone(LIVE_CTV_PHONE);
  const liveDirectSeedRow = await findOpenCycleByPhone(LIVE_DIRECT_PHONE);
  assert.equal(liveVendorClaimSeedRow?.queue_state, "QUEUED");
  assert.equal(liveVendorClaimSeedRow?.assigned_app_user_id, null);
  assert.equal(liveVendorKeepSeedRow?.queue_state, "QUEUED");
  assert.equal(liveVendorKeepSeedRow?.assigned_app_user_id, null);
  assert.equal(liveCtvSeedRow?.queue_state, "ASSIGNED");
  assert.equal(liveCtvSeedRow?.assigned_app_user_id, agentA.app);
  assert.equal(liveCtvSeedRow?.assignment_origin, "PRIORITY_OFFBOARDING_RECRUITER");
  assert.equal(liveDirectSeedRow?.queue_state, "ASSIGNED");
  assert.equal(liveDirectSeedRow?.assigned_app_user_id, agentA.app);
  assert.equal(liveDirectSeedRow?.assignment_origin, "PRIORITY_OFFBOARDING_RECRUITER");

  // Install official HRPartner Glass skin so Flow 5 switches cleanly between hr-partner & hrpartner-glass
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
      "topnav",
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
  // Start Local Supabase Auth + Real PG18 PostgREST RPC HTTP Shim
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
  record("0b. Compiled Next.js server ready (`next start`)", nextReady, { nextPort });

  // =========================================================================
  // Start Headless Chrome & Zero-Dep CDP Helpers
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

  const onceEvent = (sessionId, method, timeoutMs = 20000) =>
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
      if (url.includes("/api/crm/") && status >= 400) {
        let bodyText = "";
        try {
          const bodyRes = await cdp("Network.getResponseBody", { requestId: p.requestId }, sessionId);
          bodyText = bodyRes.body || "";
        } catch {}
        apiFailures.push({ url, status, bodyText });
      }
      if (url.includes("/api/crm/") && status === 200 && p.type === "Fetch") {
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
          bodySample: (document.body?.innerText || "").slice(0, 600),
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
        return this.evalJs(`({
          theme: document.documentElement.getAttribute("data-theme"),
          scrollWidth: document.documentElement.scrollWidth,
          clientWidth: document.documentElement.clientWidth,
          overflowPx: Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth),
        })`);
      },
      async screenshot(filename, caption) {
        const { data } = await cdp("Page.captureScreenshot", { format: "png" }, sessionId);
        const out = path.join(EVIDENCE_DIR, filename);
        writeFileSync(out, Buffer.from(data, "base64"));
        screenshots.push({ path: out, caption });
        return out;
      },
    };
    allSessions.push(session);
    return session;
  }

  // =========================================================================
  // FLOW 1: Hạng mục 1 — Navbar ("CRM" only) & Offboarding Redirects
  // =========================================================================
  const tabOwner = await openSession("owner", 1440, 900);
  await tabOwner.setAuthCookie("owner");
  await tabOwner.goto(`${BI_ORIGIN}/dashboard`);
  await tabOwner.waitForFn(
    `Boolean(document.querySelector('nav[aria-label="Điều hướng chính"]')) && Boolean(document.querySelector('[data-bi-page-frame="true"]'))`,
    "Owner /dashboard & main navbar rendered",
  );

  const navAndDashAudit = await tabOwner.evalJs(`(() => {
    const header = document.querySelector("header");
    const nav = document.querySelector('nav[aria-label="Điều hướng chính"]');
    const navText = nav?.innerText || "";
    const headerText = header?.innerText || "";
    const topItems = Array.from(nav?.querySelectorAll('[data-nav-top-item="true"]') || []).map((el) => (el.innerText || "").trim());
    const tabButtons = Array.from(document.querySelectorAll('[data-bi-report-tabs="true"] [role="tab"]')).map((el) => ({
      id: el.id,
      text: (el.innerText || "").trim(),
    }));
    const hasOffboardingHref = Boolean(document.querySelector('a[href*="/workforce/offboarding"], a[href*="tab=offboarding"]'));
    return {
      topItems,
      hasCrmLabel: topItems.some((t) => t === "CRM" || t.includes("CRM")),
      hasOldChamSocNld: headerText.includes("Chăm sóc NLĐ") || navText.includes("Chăm sóc NLĐ"),
      hasOldNldNghiViec: headerText.includes("NLĐ nghỉ việc") || navText.includes("NLĐ nghỉ việc"),
      tabButtons,
      hasOffboardingTab: tabButtons.some(
        (t) => t.id.includes("offboarding") || t.text.toLowerCase().includes("nghỉ việc") || t.text.toLowerCase().includes("offboarding"),
      ),
      hasOffboardingHref,
    };
  })()`);

  await tabOwner.screenshot(
    "01-dashboard-nav-crm-1440.png",
    "Dashboard navbar displays CRM without offboarding tab",
  );
  record(
    "Flow 1a. Navbar displays `CRM` (never 'Chăm sóc NLĐ'/'NLĐ nghỉ việc') & /dashboard has NO standalone offboarding tab",
    navAndDashAudit.hasCrmLabel &&
      !navAndDashAudit.hasOldChamSocNld &&
      !navAndDashAudit.hasOldNldNghiViec &&
      !navAndDashAudit.hasOffboardingTab &&
      !navAndDashAudit.hasOffboardingHref,
    navAndDashAudit,
  );

  // 1b. Hotfix #3 redirects: CRM_MANAGER -> `/crm/re-engagement`, CRM_AGENT_A -> `/crm/leads` (+ `/crm/re-engagement` AccessDenied)
  const tabMgr = await openSession("manager", 1440, 900);
  await tabMgr.setAuthCookie("manager");

  await tabMgr.goto(`${BI_ORIGIN}/workforce/offboarding`);
  await tabMgr.waitForFn(
    `window.location.pathname === "/crm/re-engagement"`,
    "CRM_MANAGER redirected from /workforce/offboarding to /crm/re-engagement",
  );
  await tabMgr.waitForText("Tái chăm sóc NLĐ nghỉ");
  const mgrRedirect1 = await tabMgr.evalJs(`({
    pathname: window.location.pathname,
    navText: document.querySelector('nav[aria-label="Điều hướng chính"]')?.innerText || "",
  })`);

  await tabMgr.goto(`${BI_ORIGIN}/dashboard?tab=offboarding`);
  await tabMgr.waitForFn(
    `window.location.pathname === "/crm/re-engagement"`,
    "CRM_MANAGER redirected from /dashboard?tab=offboarding to /crm/re-engagement",
  );
  await tabMgr.waitForText("Tái chăm sóc NLĐ nghỉ");
  const mgrRedirect2 = await tabMgr.evalJs(`({
    pathname: window.location.pathname,
    search: window.location.search,
  })`);

  const tabAgent = await openSession("agentA", 1440, 900);
  await tabAgent.setAuthCookie("agentA");

  await tabAgent.goto(`${BI_ORIGIN}/workforce/offboarding`);
  await tabAgent.waitForFn(
    `window.location.pathname === "/crm/leads"`,
    "CRM_AGENT_A redirected from /workforce/offboarding to /crm/leads",
  );
  const agentRedirect1 = await tabAgent.evalJs(`({
    pathname: window.location.pathname,
    navText: document.querySelector('nav[aria-label="Điều hướng chính"]')?.innerText || "",
  })`);

  await tabAgent.goto(`${BI_ORIGIN}/dashboard?tab=offboarding`);
  await tabAgent.waitForFn(
    `window.location.pathname === "/crm/leads"`,
    "CRM_AGENT_A redirected from /dashboard?tab=offboarding to /crm/leads",
  );
  const agentRedirect2 = await tabAgent.evalJs(`({
    pathname: window.location.pathname,
    search: window.location.search,
  })`);

  await tabAgent.goto(`${BI_ORIGIN}/crm/re-engagement`);
  await tabAgent.waitForFn(
    `Boolean(document.querySelector('[role="alert"]')) && !document.querySelector('#re-search')`,
    "CRM_AGENT_A denied direct access to /crm/re-engagement",
  );
  const agentDirectReengage = await tabAgent.evalJs(`({
    pathname: window.location.pathname,
    hasAlert: Boolean(document.querySelector('[role="alert"]')),
    hasReengageSearch: Boolean(document.querySelector('#re-search')),
  })`);

  record(
    "Flow 1b. Hotfix #3 redirects: CRM_MANAGER -> /crm/re-engagement, CRM_AGENT_A -> /crm/leads & direct /crm/re-engagement denied",
    mgrRedirect1.pathname === "/crm/re-engagement" &&
      mgrRedirect1.navText.includes("CRM") &&
      !mgrRedirect1.navText.includes("Chăm sóc NLĐ") &&
      !mgrRedirect1.navText.includes("NLĐ nghỉ việc") &&
      mgrRedirect2.pathname === "/crm/re-engagement" &&
      agentRedirect1.pathname === "/crm/leads" &&
      agentRedirect1.navText.includes("CRM") &&
      !agentRedirect1.navText.includes("Chăm sóc NLĐ") &&
      !agentRedirect1.navText.includes("NLĐ nghỉ việc") &&
      agentRedirect2.pathname === "/crm/leads" &&
      agentDirectReengage.hasAlert &&
      !agentDirectReengage.hasReengageSearch,
    { mgrRedirect1, mgrRedirect2, agentRedirect1, agentRedirect2, agentDirectReengage },
  );

  // 1c. Non-CRM user (`can_operate = false`) redirects cleanly to `/dashboard`
  const tabRegular = await openSession("nonCrmUser", 1440, 900);
  await tabRegular.setAuthCookie("nonCrmUser");

  await tabRegular.goto(`${BI_ORIGIN}/workforce/offboarding`);
  await tabRegular.waitForFn(
    `window.location.pathname === "/dashboard"`,
    "non-CRM user redirected from /workforce/offboarding to /dashboard",
  );
  const regRedirect1 = await tabRegular.evalJs(`({
    pathname: window.location.pathname,
    search: window.location.search,
    hasPageFrame: Boolean(document.querySelector('[data-bi-page-frame="true"]')),
  })`);

  await tabRegular.goto(`${BI_ORIGIN}/dashboard?tab=offboarding`);
  await tabRegular.waitForFn(
    `window.location.pathname === "/dashboard" && !window.location.search.includes("tab=offboarding")`,
    "non-CRM user redirected from /dashboard?tab=offboarding to /dashboard",
  );
  const regRedirect2 = await tabRegular.evalJs(`({
    pathname: window.location.pathname,
    search: window.location.search,
    hasPageFrame: Boolean(document.querySelector('[data-bi-page-frame="true"]')),
  })`);

  record(
    "Flow 1c. Non-CRM user (`can_operate=false`) redirects /workforce/offboarding & /dashboard?tab=offboarding -> /dashboard",
    regRedirect1.pathname === "/dashboard" &&
      regRedirect1.hasPageFrame &&
      regRedirect2.pathname === "/dashboard" &&
      !regRedirect2.search.includes("tab=offboarding") &&
      regRedirect2.hasPageFrame,
    { regRedirect1, regRedirect2 },
  );

  // =========================================================================
  // FLOW 2: Hạng mục 2 — CRM_ADMIN Policy Settings (X1, X2, auto_weighted_dispatch)
  // =========================================================================
  const tabAdmin = await openSession("crmAdmin", 1440, 900);
  await tabAdmin.setAuthCookie("crmAdmin");
  await tabAdmin.goto(`${BI_ORIGIN}/crm/management?tab=settings`);
  await tabAdmin.waitForFn(
    `Boolean(document.querySelector('[data-testid="crm-policy-x1-days"]')) && !document.querySelector('[data-testid="crm-policy-x1-days"]').disabled`,
    "CRM_ADMIN editable Phase 4 policy inputs loaded",
  );

  const policyBefore = await tabAdmin.evalJs(`({
    x1: document.querySelector('[data-testid="crm-policy-x1-days"]')?.value,
    x2: document.querySelector('[data-testid="crm-policy-x2-days"]')?.value,
    autoWeighted: Boolean(document.querySelector('[data-testid="crm-policy-auto-weighted"]')?.checked),
  })`);

  await tabAdmin.setInputValue('[data-testid="crm-policy-x1-days"]', "10");
  await tabAdmin.setInputValue('[data-testid="crm-policy-x2-days"]', "5");
  if (!policyBefore.autoWeighted) {
    await tabAdmin.clickElement(`document.querySelector('[data-testid="crm-policy-auto-weighted"]')`);
  }
  await tabAdmin.setInputValue("#pol-reason", "E2E Phase 4: X1=10, X2=5, bat chia trong so");
  await tabAdmin.clickElement(`(() => {
    const form = document.querySelector('[data-testid="crm-policy-priority-section"]')?.closest("form");
    return form?.querySelector('button[type="submit"]') || null;
  })()`);
  await tabAdmin.waitForText("Đã lưu Chính sách bảo hộ & điều phối Lead động.");

  // Reload to verify real DB persistence
  await tabAdmin.reload();
  await tabAdmin.waitForFn(
    `Boolean(document.querySelector('[data-testid="crm-policy-x1-days"]')) && !document.querySelector('[data-testid="crm-policy-x1-days"]').disabled && document.querySelector('[data-testid="crm-policy-x1-days"]').value === "10"`,
    "CRM_ADMIN reloaded policy reflects X1=10",
  );
  const policyAfter = await tabAdmin.evalJs(`({
    x1: document.querySelector('[data-testid="crm-policy-x1-days"]')?.value,
    x2: document.querySelector('[data-testid="crm-policy-x2-days"]')?.value,
    autoWeighted: Boolean(document.querySelector('[data-testid="crm-policy-auto-weighted"]')?.checked),
    autoOffboarding: Boolean(document.querySelector('[data-testid="crm-policy-auto-offboarding"]')?.checked),
    autoWebPm: Boolean(document.querySelector('[data-testid="crm-policy-auto-web-pm"]')?.checked),
  })`);
  await tabAdmin.evalJs(
    `document.querySelector('[data-testid="crm-policy-priority-section"]')?.scrollIntoView({ block: "center" })`,
  );
  await new Promise((r) => setTimeout(r, 200));
  await tabAdmin.screenshot(
    "02-admin-policy-settings-1440.png",
    "Admin Settings X1 X2 and weighted auto-dispatch saved",
  );
  record(
    "Flow 2. CRM_ADMIN updates X1=10, X2=5, auto_weighted_dispatch_enabled=true & reload verifies persistence",
    policyAfter.x1 === "10" && policyAfter.x2 === "5" && policyAfter.autoWeighted === true,
    { policyBefore, policyAfter },
  );

  // =========================================================================
  // FLOW 3: BoD 0-PII Weights Edit + Manager Read-Only Weights & Queue Weighted Auto-Dispatch
  // =========================================================================
  const tabBod = await openSession("bodViewer", 1440, 900);
  await tabBod.setAuthCookie("bodViewer");
  tabBod.capturedJsonResponses.length = 0;
  await tabBod.goto(`${BI_ORIGIN}/crm/management?tab=weights`);
  await tabBod.waitForFn(
    `Boolean(document.querySelector('[data-testid="crm-weights-panel"]')) && Boolean(document.querySelector('[data-testid="crm-weight-input-${agentA.app}"]'))`,
    "CRM_BOD_VIEWER dispatch weights table loaded with Agent A",
  );

  // Check tabs visibility, 0-PII DOM & API, and 403 on PII endpoints
  const bodCookieHeader = `sb-127-auth-token=${buildAuthCookieValue("bodViewer")}`;
  const [bodLeadsRes, bodInboxRes] = await Promise.all([
    fetch(`${BI_ORIGIN}/api/crm/leads`, { headers: { Cookie: bodCookieHeader } }),
    fetch(`${BI_ORIGIN}/api/crm/inbox/conversations`, { headers: { Cookie: bodCookieHeader } }),
  ]);

  const FORBIDDEN_CRM_COPY = [
    "3 tầng",
    "Tầng 1",
    "Tầng 2",
    "Tầng 3",
    "(DNC)",
    "sau DNC",
    "/ DNC",
    "Kho chờ QUEUED",
    "(QUEUED)",
    "Đưa vào QUEUED",
    "(ASSIGNED)",
    "(RECLAIM_EXPIRED)",
    "(APPROVE)",
    "(REJECT)",
    "(10 màu)",
  ];
  const hygieneResults = [];
  async function checkDomCopyHygiene(session, surfaceLabel) {
    const bodyText = await session.evalJs(`document.body?.innerText || ""`);
    const hits = FORBIDDEN_CRM_COPY.filter((term) => bodyText.includes(term));
    hygieneResults.push({ surface: surfaceLabel, hits });
    return hits;
  }

  const bodWeightsAudit = await tabBod.evalJs(`(() => {
    const piiTokens = ${JSON.stringify(KNOWN_APPLICANT_PII)};
    const domStr = (document.body?.innerText || "") + "\\n" + (document.documentElement?.innerHTML || "");
    const leaked = piiTokens.filter((t) => domStr.includes(t));
    const inputEl = document.querySelector('[data-testid="crm-weight-input-${agentA.app}"]');
    return {
      hasAnalyticsTab: Boolean(document.querySelector('[data-testid="crm-tab-analytics"]')),
      hasWeightsTab: Boolean(document.querySelector('[data-testid="crm-tab-weights"]')),
      hasCampaignsTab: Boolean(document.querySelector('[data-testid="crm-tab-campaigns"]')),
      hasQueueTab: Boolean(document.querySelector('[data-testid="crm-tab-queue"]')),
      hasReconcileTab: Boolean(document.querySelector('[data-testid="crm-tab-reconcile"]')),
      hasSettingsTab: Boolean(document.querySelector('[data-testid="crm-tab-settings"]')),
      inputDisabled: Boolean(inputEl?.disabled),
      initialWeightValue: inputEl?.value || "",
      hasSaveBtn: Boolean(document.querySelector('[data-testid="crm-weight-save-${agentA.app}"]')),
      hasPhoneHeader: (document.querySelector('[data-testid="crm-weights-panel"]')?.innerText || "").includes("Số điện thoại"),
      hasCccdHeader: (document.querySelector('[data-testid="crm-weights-panel"]')?.innerText || "").includes("CCCD"),
      leakedInDom: leaked,
    };
  })()`);

  const weightsApiRaw = tabBod.capturedJsonResponses
    .filter((r) => r.url.includes("/api/crm/dispatch-weights"))
    .map((r) => r.raw)
    .join("\n");
  const leakedInApi = KNOWN_APPLICANT_PII.filter((t) => weightsApiRaw.includes(t));

  // Edit CRM_AGENT_A weight -> 1.50 -> click Save -> reload & verify persisted
  await tabBod.setInputValue(`[data-testid="crm-weight-input-${agentA.app}"]`, "1.50");
  await tabBod.clickElement(`document.querySelector('[data-testid="crm-weight-save-${agentA.app}"]')`);
  await tabBod.waitForText(`Đã lưu trọng số chia Lead cho ${agentA.displayName}`);

  await tabBod.reload();
  await tabBod.waitForFn(
    `Boolean(document.querySelector('[data-testid="crm-weight-input-${agentA.app}"]')) && Number(document.querySelector('[data-testid="crm-weight-input-${agentA.app}"]').value) === 1.5`,
    "CRM_BOD_VIEWER reload reflects Agent A weight 1.50",
  );
  const bodSavedWeight = await tabBod.evalJs(
    `Number(document.querySelector('[data-testid="crm-weight-input-${agentA.app}"]')?.value)`,
  );
  await tabBod.screenshot(
    "03-bod-weights-0pii-1440.png",
    "BoD 0-PII Weights table with Agent A saved at 1.50",
  );

  // Verify BoD can also switch to tab=analytics cleanly
  await tabBod.clickElement(`document.querySelector('[data-testid="crm-tab-analytics"]')`);
  await tabBod.waitForText("Hiệu suất Đa kênh (0-PII)");

  record(
    "Flow 3a. CRM_BOD_VIEWER accesses weights & analytics (PII & campaigns tabs hidden, 0-PII DOM/API, 403 on PII routes) & persists Agent A weight=1.50",
    bodWeightsAudit.hasAnalyticsTab &&
      bodWeightsAudit.hasWeightsTab &&
      !bodWeightsAudit.hasCampaignsTab &&
      !bodWeightsAudit.hasQueueTab &&
      !bodWeightsAudit.hasReconcileTab &&
      !bodWeightsAudit.hasSettingsTab &&
      !bodWeightsAudit.inputDisabled &&
      bodWeightsAudit.hasSaveBtn &&
      !bodWeightsAudit.hasPhoneHeader &&
      !bodWeightsAudit.hasCccdHeader &&
      bodWeightsAudit.leakedInDom.length === 0 &&
      leakedInApi.length === 0 &&
      bodLeadsRes.status === 403 &&
      bodInboxRes.status === 403 &&
      bodSavedWeight === 1.5,
    {
      bodWeightsAudit,
      leakedInApi,
      bodLeadsStatus: bodLeadsRes.status,
      bodInboxStatus: bodInboxRes.status,
      bodSavedWeight,
    },
  );

  // 3a-bis. CRM_BOD_VIEWER navigating to /crm/management?tab=campaigns falls back safely to analytics (0-PII)
  await tabBod.goto(`${BI_ORIGIN}/crm/management?tab=campaigns`);
  await tabBod.waitForText("Hiệu suất Đa kênh (0-PII)");
  const bodCampaignFallback = await tabBod.evalJs(`(() => {
    const piiTokens = ${JSON.stringify(KNOWN_APPLICANT_PII)};
    const domStr = (document.body?.innerText || "") + "\\n" + (document.documentElement?.innerHTML || "");
    const activeTabBtn = document.querySelector('[role="tablist"] [role="tab"][aria-selected="true"]');
    return {
      activeTabTestId: activeTabBtn?.getAttribute("data-testid") || null,
      hasCampaignsTab: Boolean(document.querySelector('[data-testid="crm-tab-campaigns"]')),
      hasCampaignsPanel: Boolean(document.querySelector('[data-testid="crm-campaigns-panel"]')),
      leakedInDom: piiTokens.filter((t) => domStr.includes(t)),
    };
  })()`);
  record(
    "Flow 3a-bis. CRM_BOD_VIEWER on /crm/management?tab=campaigns falls back to analytics (0-PII, crm-tab-campaigns hidden)",
    bodCampaignFallback.activeTabTestId === "crm-tab-analytics" &&
      !bodCampaignFallback.hasCampaignsTab &&
      !bodCampaignFallback.hasCampaignsPanel &&
      bodCampaignFallback.leakedInDom.length === 0,
    bodCampaignFallback,
  );

  // 3b. CRM_MANAGER: read-only weights + Queue weighted auto-dispatch (reusing tabMgr opened in Flow 1b)
  await tabMgr.goto(`${BI_ORIGIN}/crm/management?tab=weights`);
  await tabMgr.waitForFn(
    `Boolean(document.querySelector('[data-testid="crm-weights-readonly-banner"]')) && Boolean(document.querySelector('[data-testid="crm-weight-input-${agentA.app}"]'))`,
    "CRM_MANAGER read-only weights view loaded",
  );
  const mgrWeightsAudit = await tabMgr.evalJs(`({
    hasReadonlyBanner: Boolean(document.querySelector('[data-testid="crm-weights-readonly-banner"]')),
    inputDisabled: Boolean(document.querySelector('[data-testid="crm-weight-input-${agentA.app}"]')?.disabled),
    hasSaveBtn: Boolean(document.querySelector('[data-testid="crm-weight-save-${agentA.app}"]')),
  })`);

  // Open tab=queue, verify Kho chờ vs Kho NLĐ Vendor nghỉ isolation, then click "Chia tự động theo Trọng số"
  await tabMgr.goto(`${BI_ORIGIN}/crm/management?tab=queue`);
  await tabMgr.waitForFn(
    `Boolean(document.querySelector('[data-testid="crm-auto-dispatch-weighted-btn"]')) && Boolean(document.querySelector('[data-testid="crm-tab-campaigns"]')) && (document.body?.innerText || "").includes("Lê Kho Chờ Trọng Số 1")`,
    "CRM_MANAGER queue tab loaded with seeded QUEUED leads & campaigns tab",
  );
  const queueTabStructure = await tabMgr.evalJs(`(() => {
    const tabs = Array.from(document.querySelectorAll('[role="tablist"] [role="tab"]'));
    const tabIds = tabs.map((t) => t.getAttribute("data-testid"));
    const campTabText = document.querySelector('[data-testid="crm-tab-campaigns"]')?.innerText || "";
    const bodyText = document.body?.innerText || "";
    return {
      tabIds,
      campaignsIsTab2: tabIds[0] === "crm-tab-queue" && tabIds[1] === "crm-tab-campaigns",
      campaignsTabPillVisible: campTabText.includes("1"),
      hasCampaignsPanelInQueue: Boolean(document.querySelector('[data-testid="crm-campaigns-panel"]')),
      hasCampaignCardTitleInQueue: bodyText.includes("Quản lý Chiến dịch tuyển dụng & Tái chăm sóc"),
      vendorHiddenInGeneral: !bodyText.includes(${JSON.stringify(LIVE_VENDOR_CLAIM_NAME)}) && !bodyText.includes(${JSON.stringify(LIVE_VENDOR_KEEP_NAME)}),
      hasGeneralModeBtn: Boolean(document.querySelector('[data-testid="crm-queue-mode-general"]')),
      hasVendorModeBtn: Boolean(document.querySelector('[data-testid="crm-queue-mode-vendor"]')),
    };
  })()`);

  // Toggle to Kho NLĐ Vendor nghỉ (crm-queue-mode-vendor) & verify isolation + hidden weighted dispatch button
  await tabMgr.clickElement(`document.querySelector('[data-testid="crm-queue-mode-vendor"]')`);
  await tabMgr.waitForFn(
    `Boolean(document.querySelector('[data-testid="crm-queue-vendor-banner"]')) && (document.body?.innerText || "").includes(${JSON.stringify(LIVE_VENDOR_CLAIM_NAME)})`,
    "CRM_MANAGER Kho NLĐ Vendor nghỉ loaded with Vendor leads",
  );
  await checkDomCopyHygiene(tabMgr, "/crm/management?tab=queue (Kho NLĐ Vendor nghỉ)");
  const vendorQueueAudit = await tabMgr.evalJs(`(() => {
    const bodyText = document.body?.innerText || "";
    const tr = Array.from(document.querySelectorAll("tbody tr")).find((r) => r.innerText.includes(${JSON.stringify(LIVE_VENDOR_CLAIM_NAME)}));
    return {
      hasVendorBanner: Boolean(document.querySelector('[data-testid="crm-queue-vendor-banner"]')),
      weightedBtnHidden: document.querySelector('[data-testid="crm-auto-dispatch-weighted-btn"]') === null,
      hasVendorClaimLead: bodyText.includes(${JSON.stringify(LIVE_VENDOR_CLAIM_NAME)}),
      hasVendorKeepLead: bodyText.includes(${JSON.stringify(LIVE_VENDOR_KEEP_NAME)}),
      generalLeadAbsent: !bodyText.includes("Lê Kho Chờ Trọng Số 1"),
      hasVendorBadge: Boolean(tr && tr.innerText.includes("Nguồn Vendor") && tr.innerText.includes(${JSON.stringify(VENDOR_PARTNER_NAME)})),
    };
  })()`);

  // Switch back to Kho chờ (crm-queue-mode-general) & run weighted auto-dispatch
  await tabMgr.clickElement(`document.querySelector('[data-testid="crm-queue-mode-general"]')`);
  await tabMgr.waitForFn(
    `Boolean(document.querySelector('[data-testid="crm-auto-dispatch-weighted-btn"]')) && (document.body?.innerText || "").includes("Lê Kho Chờ Trọng Số 1")`,
    "Switched back to Kho chờ with weighted dispatch button visible",
  );
  await checkDomCopyHygiene(tabMgr, "/crm/management?tab=queue");
  await tabMgr.clickElement(`document.querySelector('[data-testid="crm-auto-dispatch-weighted-btn"]')`);
  await tabMgr.waitForText("Đã chia tự động 5 Lead theo Trọng số");

  const { rows: dispatchedRows } = await pool.query(
    `select care_cycle_id::text, queue_state, assigned_app_user_id::text, assignment_origin
       from public.crm_care_cycles
      where care_cycle_id = any($1::uuid[])`,
    [queuedCycleIds],
  );
  const { rows: vendorAfterWeightedRows } = await pool.query(
    `select care_cycle_id::text, queue_state, assigned_app_user_id, assignment_origin, offboarding_origin_kind
       from public.crm_care_cycles
      where care_cycle_id = any($1::uuid[])`,
    [[liveVendorClaimSeedRow.care_cycle_id, liveVendorKeepSeedRow.care_cycle_id]],
  );
  const vendorUntouchedByWeighted =
    vendorAfterWeightedRows.length === 2 &&
    vendorAfterWeightedRows.every(
      (r) =>
        r.queue_state === "QUEUED" &&
        r.assigned_app_user_id === null &&
        r.assignment_origin === null &&
        r.offboarding_origin_kind === "VENDOR",
    );
  const allDispatchedToAgents =
    dispatchedRows.length === 5 &&
    dispatchedRows.every(
      (r) =>
        r.queue_state === "ASSIGNED" &&
        r.assignment_origin === "WEIGHTED_AUTO_DISPATCH" &&
        (r.assigned_app_user_id === agentA.app || r.assigned_app_user_id === agentB.app),
    );
  const countA = dispatchedRows.filter((r) => r.assigned_app_user_id === agentA.app).length;
  const countB = dispatchedRows.filter((r) => r.assigned_app_user_id === agentB.app).length;

  await tabMgr.screenshot(
    "04-manager-queue-weighted-dispatch-1440.png",
    "Manager Queue after weighted auto-dispatch of 5 leads",
  );

  // Verify Đang phụ trách displays NLĐ nghỉ · CTV badge + partner name
  await tabMgr.clickElement(`document.querySelector('[data-testid="crm-queue-mode-assigned"]')`);
  await tabMgr.waitForFn(
    `(document.body?.innerText || "").includes(${JSON.stringify(LIVE_CTV_NAME)})`,
    "Đang phụ trách mode shows live HRP_CTV lead",
  );
  const ctvBadgeInQueue = await tabMgr.evalJs(`(() => {
    const tr = Array.from(document.querySelectorAll("tbody tr")).find((r) => r.innerText.includes(${JSON.stringify(LIVE_CTV_NAME)}));
    return {
      found: Boolean(tr),
      hasCtvBadge: Boolean(tr && tr.innerText.includes("NLĐ nghỉ · CTV") && tr.innerText.includes(${JSON.stringify(CTV_PARTNER_NAME)})),
    };
  })()`);

  record(
    "Flow 3b. CRM_MANAGER sees weights read-only, Queue has no campaigns card & weighted auto-dispatch distributes 5 QUEUED leads",
    mgrWeightsAudit.hasReadonlyBanner &&
      mgrWeightsAudit.inputDisabled &&
      !mgrWeightsAudit.hasSaveBtn &&
      queueTabStructure.campaignsIsTab2 &&
      queueTabStructure.campaignsTabPillVisible &&
      !queueTabStructure.hasCampaignsPanelInQueue &&
      !queueTabStructure.hasCampaignCardTitleInQueue &&
      allDispatchedToAgents,
    { mgrWeightsAudit, queueTabStructure, dispatchedCount: dispatchedRows.length, countA, countB },
  );
  record(
    "Flow 3b-bis. Queue pool isolation (Kho chờ vs Kho NLĐ Vendor nghỉ), hidden weighted dispatch on Vendor pool, weighted dispatch leaves Vendor leads QUEUED & Nguồn Vendor / NLĐ nghỉ · CTV badges render",
    queueTabStructure.hasGeneralModeBtn &&
      queueTabStructure.hasVendorModeBtn &&
      queueTabStructure.vendorHiddenInGeneral &&
      vendorQueueAudit.hasVendorBanner &&
      vendorQueueAudit.weightedBtnHidden &&
      vendorQueueAudit.hasVendorClaimLead &&
      vendorQueueAudit.hasVendorKeepLead &&
      vendorQueueAudit.generalLeadAbsent &&
      vendorQueueAudit.hasVendorBadge &&
      vendorUntouchedByWeighted &&
      ctvBadgeInQueue.found &&
      ctvBadgeInQueue.hasCtvBadge,
    { vendorQueueAudit, vendorAfterWeightedRows, ctvBadgeInQueue },
  );

  // 3c. Item 4: Standalone /crm/management?tab=campaigns (search, create, toggle)
  await tabMgr.clickElement(`document.querySelector('[data-testid="crm-tab-campaigns"]')`);
  await tabMgr.waitForFn(
    `Boolean(document.querySelector('[data-testid="crm-campaigns-panel"]')) && Boolean(document.querySelector('[data-testid="crm-campaigns-search"]')) && (document.body?.innerText || "").includes("P4_RECARE_INIT")`,
    "CRM_MANAGER standalone campaigns tab panel loaded",
  );
  await checkDomCopyHygiene(tabMgr, "/crm/management?tab=campaigns");

  // Create a new campaign via "+ Tạo chiến dịch"
  await tabMgr.clickElement(`Array.from(document.querySelectorAll('[data-testid="crm-campaigns-panel"] button')).find((b) => b.innerText.includes("Tạo chiến dịch"))`);
  await tabMgr.waitForFn(`Boolean(document.querySelector("#camp-code"))`, "Create campaign modal opened");
  await tabMgr.setInputValue("#camp-code", "P4_UAT_CAMP");
  await tabMgr.setInputValue("#camp-name", "Chiến dịch UAT Item 4");
  await tabMgr.clickElement(`document.querySelector('[role="dialog"] button[type="submit"]')`);
  await tabMgr.waitForText("Chiến dịch UAT Item 4");

  const pillCountAfterCreate = await tabMgr.evalJs(
    `document.querySelector('[data-testid="crm-tab-campaigns"]')?.innerText || ""`,
  );

  // Search filter
  await tabMgr.setInputValue('[data-testid="crm-campaigns-search"]', "P4_UAT_CAMP");
  await tabMgr.waitForFn(
    `(document.querySelector('[data-testid="crm-campaigns-panel"]')?.innerText || "").includes("Chiến dịch UAT Item 4") && !(document.querySelector('[data-testid="crm-campaigns-panel"]')?.innerText || "").includes("P4_RECARE_INIT")`,
    "Campaign search filters table to P4_UAT_CAMP",
  );
  await tabMgr.setInputValue('[data-testid="crm-campaigns-search"]', "");
  await tabMgr.waitForFn(
    `(document.querySelector('[data-testid="crm-campaigns-panel"]')?.innerText || "").includes("P4_RECARE_INIT")`,
    "Clearing campaign search restores all campaigns",
  );

  // Toggle P4_UAT_CAMP inactive ("Tạm dừng")
  await tabMgr.clickElement(`(() => {
    const tr = Array.from(document.querySelectorAll('[data-testid="crm-campaigns-panel"] tbody tr')).find((r) => r.innerText.includes("P4_UAT_CAMP"));
    return tr ? Array.from(tr.querySelectorAll("button")).find((b) => b.innerText.trim() === "Tạm dừng") : null;
  })()`);
  await tabMgr.waitForFn(`(() => {
    const tr = Array.from(document.querySelectorAll('[data-testid="crm-campaigns-panel"] tbody tr')).find((r) => r.innerText.includes("P4_UAT_CAMP"));
    return Boolean(tr && tr.innerText.includes("Tạm dừng") && tr.innerText.includes("Kích hoạt"));
  })()`, "Campaign toggled to Tạm dừng");
  const pillCountAfterToggle = await tabMgr.evalJs(
    `document.querySelector('[data-testid="crm-tab-campaigns"]')?.innerText || ""`,
  );
  await tabMgr.screenshot(
    "04b-manager-campaigns-tab-1440.png",
    "Manager standalone Campaigns tab with search and toggled status",
  );
  record(
    "Flow 3c. Item 4 — Standalone /crm/management?tab=campaigns supports create, search, and toggle with live active count pill",
    pillCountAfterCreate.includes("2") && pillCountAfterToggle.includes("1"),
    { pillCountAfterCreate, pillCountAfterToggle },
  );

  // 3d. Item 3: /crm/re-engagement manage-campaigns link, zero #enq-project/#enq-kcn & target_project_id === null
  await tabMgr.goto(`${BI_ORIGIN}/crm/re-engagement`);
  await tabMgr.waitForFn(
    `Boolean(document.querySelector('[data-testid="crm-reengage-manage-campaigns-link"]')) && (document.body?.innerText || "").includes(${JSON.stringify(OFF_WORKER_NAME)})`,
    "CRM_MANAGER /crm/re-engagement loaded with eligible OFF worker & manage-campaigns link",
  );
  await checkDomCopyHygiene(tabMgr, "/crm/re-engagement");

  const reengageDomAudit = await tabMgr.evalJs(`(() => {
    const link = document.querySelector('[data-testid="crm-reengage-manage-campaigns-link"]');
    return {
      linkHref: link?.getAttribute("href") || null,
      hasEnqProject: Boolean(document.querySelector("#enq-project")),
      hasEnqKcn: Boolean(document.querySelector("#enq-kcn")),
      hasEnqCampaign: Boolean(document.querySelector("#enq-campaign")),
    };
  })()`);

  await tabMgr.clickElement(`document.querySelector('input[aria-label="Chọn ${OFF_WORKER_NAME}"]')`);
  await tabMgr.setSelectValue("#enq-campaign", "");
  await tabMgr.clickElement(`Array.from(document.querySelectorAll('section[aria-label="Hành động đưa vào kho tái chăm sóc"] button')).find((b) => b.innerText.trim() === "Đưa vào Kho chờ")`);
  await tabMgr.waitForText("Kết quả xử lý: đã đưa 1 hồ sơ");

  const { rows: [enqOffP4Row] } = await pool.query(
    `select c.care_cycle_id::text, c.queue_state, c.assignment_origin,
            c.target_project_id, c.target_industrial_park_id::text,
            c.latest_source_channel, ls.campaign_id::text, ls.raw_context
       from public.crm_contacts ct
       join public.crm_contact_phones cp on cp.contact_id = ct.contact_id and cp.active = true
       join public.crm_care_cycles c on c.contact_id = ct.contact_id
       join public.crm_lead_sources ls on ls.care_cycle_id = c.care_cycle_id
      where cp.phone_normalized = $1
      order by c.created_at desc
      limit 1`,
    [OFF_WORKER_PHONE],
  );
  record(
    "Flow 3d. Item 3 — /crm/re-engagement shows manage-campaigns link, removes #enq-project/#enq-kcn & sets target_project_id=null while preserving previous_project_id",
    reengageDomAudit.linkHref === "/crm/management?tab=campaigns" &&
      !reengageDomAudit.hasEnqProject &&
      !reengageDomAudit.hasEnqKcn &&
      reengageDomAudit.hasEnqCampaign &&
      (enqOffP4Row?.queue_state === "QUEUED" || enqOffP4Row?.queue_state === "ASSIGNED") &&
      enqOffP4Row?.latest_source_channel === "OFFBOARDING" &&
      enqOffP4Row?.campaign_id === null &&
      enqOffP4Row?.target_project_id === null &&
      enqOffP4Row?.target_industrial_park_id === null &&
      enqOffP4Row?.raw_context?.previous_project_id === "PROJ_P4_FOX",
    { reengageDomAudit, enqOffP4Row },
  );

  // 3d-bis. /crm/re-engagement origin filter ("" / "HRP_DIRECT" / "HRP_CTV" / "VENDOR") & badges next to last_project_name
  async function applyOriginFilterAndInspect(originValue) {
    await tabMgr.setSelectValue('[data-testid="crm-reengage-origin-filter"]', originValue);
    await tabMgr.clickElement(
      `Array.from(document.querySelectorAll('form button[type="submit"]')).find((b) => b.innerText.includes("Áp dụng lọc"))`,
    );
    await new Promise((r) => setTimeout(r, 350));
    await tabMgr.waitForFn(
      `document.querySelectorAll('tbody tr').length > 0`,
      `re-engagement rows loaded for origin_kind=${originValue || "ALL"}`,
    );
    return tabMgr.evalJs(`(() => {
      const rows = Array.from(document.querySelectorAll("tbody tr")).map((tr) => ({
        text: tr.innerText,
        projectCell: tr.querySelector('td[data-label="Dự án cũ"]')?.innerText || "",
      }));
      const findRow = (name) => rows.find((r) => r.text.includes(name)) || null;
      return {
        rowCount: rows.length,
        directRow: findRow(${JSON.stringify(REENGAGE_DIRECT_NAME)}),
        ctvRow: findRow(${JSON.stringify(REENGAGE_CTV_NAME)}),
        vendorRow: findRow(${JSON.stringify(REENGAGE_VENDOR_NAME)}),
      };
    })()`);
  }

  const originAll = await applyOriginFilterAndInspect("");
  const originDirect = await applyOriginFilterAndInspect("HRP_DIRECT");
  const originCtv = await applyOriginFilterAndInspect("HRP_CTV");
  const originVendor = await applyOriginFilterAndInspect("VENDOR");
  await applyOriginFilterAndInspect("");

  record(
    "Flow 3d-bis. /crm/re-engagement origin filter ('', HRP_DIRECT, HRP_CTV, VENDOR) & origin badges + partner names next to last_project_name",
    Boolean(originAll.directRow) &&
      Boolean(originAll.ctvRow) &&
      Boolean(originAll.vendorRow) &&
      originAll.directRow.projectCell.includes("Dự án Foxconn Bắc Ninh") &&
      originAll.directRow.projectCell.includes("HRP trực tiếp") &&
      originAll.ctvRow.projectCell.includes("Dự án Goertek Quế Võ") &&
      originAll.ctvRow.projectCell.includes("NLĐ nghỉ · CTV") &&
      originAll.ctvRow.projectCell.includes(CTV_PARTNER_NAME) &&
      originAll.vendorRow.projectCell.includes("Dự án Goertek Quế Võ") &&
      originAll.vendorRow.projectCell.includes("Nguồn Vendor") &&
      originAll.vendorRow.projectCell.includes(VENDOR_PARTNER_NAME) &&
      Boolean(originDirect.directRow) &&
      !originDirect.ctvRow &&
      !originDirect.vendorRow &&
      originDirect.rowCount >= 1 &&
      Boolean(originCtv.ctvRow) &&
      !originCtv.directRow &&
      !originCtv.vendorRow &&
      originCtv.rowCount === 1 &&
      Boolean(originVendor.vendorRow) &&
      !originVendor.directRow &&
      !originVendor.ctvRow &&
      originVendor.rowCount === 1,
    { originAll, originDirect, originCtv, originVendor },
  );

  // 3e. Check DOM hygiene on remaining Management tabs: reconcile & settings
  await tabMgr.goto(`${BI_ORIGIN}/crm/management?tab=reconcile`);
  await tabMgr.waitForText("Tổng cộng");
  await checkDomCopyHygiene(tabMgr, "/crm/management?tab=reconcile");

  await tabMgr.goto(`${BI_ORIGIN}/crm/management?tab=settings`);
  await tabMgr.waitForText("Danh mục Tag Chăm sóc Phân màu");
  await checkDomCopyHygiene(tabMgr, "/crm/management?tab=settings");

  // =========================================================================
  // FLOW 4: Agent Priority Badge, Voluntary Release to Queue, Reclaim Banner & Priority-Reclaim Cron
  // =========================================================================
  await tabAgent.goto(`${BI_ORIGIN}/crm/leads`);
  await tabAgent.waitForText(PRIORITY_RELEASE_NAME);

  // Open CrmLeadDrawer for PRIORITY_RELEASE_NAME
  await tabAgent.clickElement(`(() => {
    const btns = Array.from(document.querySelectorAll("tbody tr button"));
    return btns.find((b) => b.innerText.includes(${JSON.stringify(PRIORITY_RELEASE_NAME)})) || null;
  })()`);
  await tabAgent.waitForFn(
    `Boolean(document.querySelector('[data-testid="crm-priority-badge"]')) && Boolean(document.querySelector('[data-testid="crm-release-to-queue-btn"]'))`,
    "CrmLeadDrawer priority badge and release button rendered",
  );
  await checkDomCopyHygiene(tabAgent, "/crm/leads (Drawer open)");

  const priorityBadgeText = await tabAgent.evalJs(
    `document.querySelector('[data-testid="crm-priority-badge"]')?.innerText || ""`,
  );

  // Open inline Release to Queue form & verify <3 char guard
  await tabAgent.clickElement(`document.querySelector('[data-testid="crm-release-to-queue-btn"]')`);
  await tabAgent.waitForFn(
    `Boolean(document.querySelector('[data-testid="crm-release-reason-input"]')) && Boolean(document.querySelector('[data-testid="crm-release-confirm-btn"]'))`,
    "Release to Queue reason input rendered",
  );
  await tabAgent.setInputValue('[data-testid="crm-release-reason-input"]', "ab");
  const confirmDisabledShort = await tabAgent.evalJs(
    `Boolean(document.querySelector('[data-testid="crm-release-confirm-btn"]')?.disabled)`,
  );

  const RELEASE_REASON = "Ứng viên muốn chuyển sang dự án KCN Quế Võ";
  await tabAgent.setInputValue('[data-testid="crm-release-reason-input"]', RELEASE_REASON);
  await tabAgent.screenshot(
    "05-agent-drawer-priority-release-1440.png",
    "Agent Lead Drawer priority badge and release reason form",
  );
  await tabAgent.clickElement(`document.querySelector('[data-testid="crm-release-confirm-btn"]')`);
  await tabAgent.waitForText("Đã trả hồ sơ");

  const afterReleaseRow = await findOpenCycleByPhone(PRIORITY_RELEASE_PHONE);
  record(
    "Flow 4a. Agent opens priority lead Drawer, verifies crm-priority-badge & releases lead to queue with >=3-char reason",
    priorityBadgeText.includes("Ưu tiên QLDA dự án") &&
      priorityBadgeText.includes("còn") &&
      confirmDisabledShort === true &&
      afterReleaseRow?.previous_assigned_app_user_id === agentA.app &&
      afterReleaseRow?.last_reclaim_reason === RELEASE_REASON &&
      afterReleaseRow?.reclaimed_to_pool_count === 1 &&
      afterReleaseRow?.priority_reclaim_due_at === null &&
      afterReleaseRow?.assigned_app_user_id !== agentA.app,
    { priorityBadgeText, confirmDisabledShort, afterReleaseRow },
  );

  // 4b. Verify crm-reclaim-reason-banner renders on a reclaimed lead in Drawer
  await tabAgent.goto(`${BI_ORIGIN}/crm/leads?open_cycle_id=${reclaimedCreated.care_cycle_id}`);
  await tabAgent.waitForFn(
    `Boolean(document.querySelector('[data-testid="crm-reclaim-reason-banner"]'))`,
    "crm-reclaim-reason-banner rendered in Drawer for reclaimed lead",
  );
  const reclaimBannerText = await tabAgent.evalJs(
    `document.querySelector('[data-testid="crm-reclaim-reason-banner"]')?.innerText || ""`,
  );
  await tabAgent.screenshot(
    "06-agent-drawer-reclaim-banner-1440.png",
    "Agent Lead Drawer showing reclaim reason context banner",
  );
  record(
    "Flow 4b. crm-reclaim-reason-banner renders prior reclaim count and reason on reclaimed lead",
    reclaimBannerText.includes("Hồ sơ từng trả / thu hồi về Kho chung") &&
      reclaimBannerText.includes(RECLAIMED_SEED_REASON),
    { reclaimBannerText },
  );

  // 4c. POST /api/cron/crm-priority-reclaim: 401 on wrong secret, 200 on valid Bearer CRON_SECRET
  const cronWrongRes = await fetch(`${BI_ORIGIN}/api/cron/crm-priority-reclaim`, {
    method: "POST",
    headers: { Authorization: "Bearer wrong-phase4-cron-secret" },
  });
  const cronOkRes = await fetch(`${BI_ORIGIN}/api/cron/crm-priority-reclaim`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${TEST_CRON_SECRET}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ limit: 50 }),
  });
  const cronOkJson = await cronOkRes.json();
  const afterCronRow = await findOpenCycleByPhone(PRIORITY_EXPIRED_PHONE);

  record(
    "Flow 4c. POST /api/cron/crm-priority-reclaim rejects wrong secret (401) & reclaims expired priority lead (200 ok:true)",
    cronWrongRes.status === 401 &&
      cronOkRes.status === 200 &&
      cronOkJson?.ok === true &&
      cronOkJson?.data?.reclaimed_count >= 1 &&
      Array.isArray(cronOkJson?.data?.reclaimed_cycle_ids) &&
      cronOkJson.data.reclaimed_cycle_ids.includes(priorityExpiredRow.care_cycle_id) &&
      afterCronRow?.priority_reclaim_due_at === null &&
      afterCronRow?.previous_assigned_app_user_id === agentA.app &&
      afterCronRow?.last_reclaim_reason === "PRIORITY_WINDOW_EXPIRED:PRIORITY_WEB_PROJECT_PM" &&
      afterCronRow?.assigned_app_user_id !== agentA.app,
    { cronWrongStatus: cronWrongRes.status, cronOkJson, afterCronRow },
  );

  // 4d. Items 1 & 2: DOM Copy Hygiene across all 6+ CRM surfaces
  const totalHygieneHits = hygieneResults.reduce((sum, r) => sum + r.hits.length, 0);
  record(
    "Flow 4d. Items 1 & 2 — 0 forbidden internal jargon terms in rendered DOM across CRM surfaces",
    hygieneResults.length >= 6 && totalHygieneHits === 0,
    { hygieneResults },
  );

  // 4e. Hotfix #4 Manager-Only Vendor Pool on `/crm` & `/crm/leads`:
  // Agent A cannot see/access Vendor pool & sees assigned Vendor lead redacted as neutral `NLĐ cũ nghỉ`;
  // Manager retains full `Kho NLĐ Vendor nghỉ` visibility & explicit `ASSIGN` control.
  await tabAgent.goto(`${BI_ORIGIN}/crm`);
  await tabAgent.waitForFn(
    `(document.body?.innerText || "").includes(${JSON.stringify(LIVE_CTV_NAME)})`,
    "Agent A /crm Today loaded with live HRP_CTV due row",
  );
  await checkDomCopyHygiene(tabAgent, "/crm (Today)");
  const agentTodayAudit = await tabAgent.evalJs(`(() => {
    const bodyText = document.body?.innerText || "";
    return {
      hasVendorPoolCard: Boolean(document.querySelector('[data-testid="crm-today-vendor-pool-card"]')),
      hasVendorPoolCopy: bodyText.includes("Kho NLĐ Vendor nghỉ"),
      vendorAbsentToday:
        !bodyText.includes(${JSON.stringify(LIVE_VENDOR_CLAIM_NAME)}) &&
        !bodyText.includes(${JSON.stringify(LIVE_VENDOR_KEEP_NAME)}) &&
        !bodyText.includes(${JSON.stringify(VENDOR_PARTNER_NAME)}),
      hasLiveCtvDueRow: bodyText.includes(${JSON.stringify(LIVE_CTV_NAME)}) && bodyText.includes("NLĐ nghỉ · CTV"),
    };
  })()`);

  // Navigate to `/crm/leads` default view (GENERAL): Vendor chip hidden & Vendor leads MUST NOT appear
  await tabAgent.goto(`${BI_ORIGIN}/crm/leads`);
  await tabAgent.waitForFn(
    `Boolean(document.querySelector('[data-testid="crm-chip-general-pool"]')) && Boolean(document.querySelector("table"))`,
    "Agent A /crm/leads loaded with general pool chip",
  );
  const leadsDefaultAudit = await tabAgent.evalJs(`(() => {
    const bodyText = document.body?.innerText || "";
    return {
      vendorChipAbsent: document.querySelector('[data-testid="crm-chip-vendor-pool"]') === null,
      vendorAbsentDefault:
        !bodyText.includes(${JSON.stringify(LIVE_VENDOR_CLAIM_NAME)}) &&
        !bodyText.includes(${JSON.stringify(LIVE_VENDOR_KEEP_NAME)}),
    };
  })()`);

  // Click Kho chờ (crm-chip-general-pool) -> Vendor leads STILL MUST NOT appear
  await tabAgent.clickElement(`document.querySelector('[data-testid="crm-chip-general-pool"]')`);
  await tabAgent.waitForFn(
    `document.querySelector('[data-testid="crm-chip-general-pool"]')?.getAttribute("data-active") === "true"`,
    "Kho chờ chip active on /crm/leads",
  );
  await new Promise((r) => setTimeout(r, 400));
  const leadsGeneralAudit = await tabAgent.evalJs(`(() => {
    const bodyText = document.body?.innerText || "";
    return {
      vendorAbsentGeneral:
        !bodyText.includes(${JSON.stringify(LIVE_VENDOR_CLAIM_NAME)}) &&
        !bodyText.includes(${JSON.stringify(LIVE_VENDOR_KEEP_NAME)}),
    };
  })()`);

  // Direct URL `/crm/leads?queue_state=QUEUED&pool_bucket=VENDOR_OFFBOARDING` as Agent A sanitizes to GENERAL (0 403s, 0 Vendor rows)
  const agentApiFailuresBeforeSanitize = tabAgent.apiFailures.length;
  await tabAgent.goto(`${BI_ORIGIN}/crm/leads?queue_state=QUEUED&pool_bucket=VENDOR_OFFBOARDING`);
  await tabAgent.waitForFn(
    `Boolean(document.querySelector('[data-testid="crm-chip-general-pool"]')) && !window.location.search.includes("VENDOR_OFFBOARDING")`,
    "Agent A direct VENDOR_OFFBOARDING URL sanitized to GENERAL",
  );
  await new Promise((r) => setTimeout(r, 350));
  const agentSanitizeAudit = await tabAgent.evalJs(`(() => {
    const bodyText = document.body?.innerText || "";
    return {
      searchUrl: window.location.search,
      vendorChipAbsent: document.querySelector('[data-testid="crm-chip-vendor-pool"]') === null,
      vendorAbsentAfterSanitize:
        !bodyText.includes(${JSON.stringify(LIVE_VENDOR_CLAIM_NAME)}) &&
        !bodyText.includes(${JSON.stringify(LIVE_VENDOR_KEEP_NAME)}),
    };
  })()`);
  const agentSanitizeApiFailures = tabAgent.apiFailures.length - agentApiFailuresBeforeSanitize;

  // Direct API probe as Agent A MUST fail closed with 403 CRM_FORBIDDEN on Vendor pool & QUEUED Vendor detail
  const agentCookieHeader = `sb-127-auth-token=${buildAuthCookieValue("agentA")}`;
  const [agentVendorListRes, agentVendorDetailRes] = await Promise.all([
    fetch(`${BI_ORIGIN}/api/crm/leads?queue_state=QUEUED&pool_bucket=VENDOR_OFFBOARDING`, {
      headers: { Cookie: agentCookieHeader },
    }),
    fetch(`${BI_ORIGIN}/api/crm/leads/${liveVendorClaimSeedRow.care_cycle_id}`, {
      headers: { Cookie: agentCookieHeader },
    }),
  ]);

  // Manager retains full Vendor pool visibility on `/crm` & `/crm/leads?queue_state=QUEUED&pool_bucket=VENDOR_OFFBOARDING`
  await tabMgr.goto(`${BI_ORIGIN}/crm`);
  await tabMgr.waitForFn(
    `Boolean(document.querySelector('[data-testid="crm-today-vendor-pool-card"]'))`,
    "Manager /crm Today renders crm-today-vendor-pool-card",
  );
  const mgrTodayVendorAudit = await tabMgr.evalJs(`(() => {
    const card = document.querySelector('[data-testid="crm-today-vendor-pool-card"]');
    return {
      cardText: card?.innerText || "",
      linkHref: card?.querySelector("a")?.getAttribute("href") || null,
    };
  })()`);

  await tabMgr.goto(`${BI_ORIGIN}/crm/leads?queue_state=QUEUED&pool_bucket=VENDOR_OFFBOARDING`);
  await tabMgr.waitForFn(
    `document.querySelector('[data-testid="crm-chip-vendor-pool"]')?.getAttribute("data-active") === "true" && (document.body?.innerText || "").includes(${JSON.stringify(LIVE_VENDOR_CLAIM_NAME)})`,
    "Manager /crm/leads Kho NLĐ Vendor nghỉ active with Vendor leads",
  );
  await checkDomCopyHygiene(tabMgr, "/crm/leads (Kho NLĐ Vendor nghỉ)");
  const mgrVendorPoolAudit = await tabMgr.evalJs(`(() => {
    const tr = Array.from(document.querySelectorAll("tbody tr")).find((r) => r.innerText.includes(${JSON.stringify(LIVE_VENDOR_CLAIM_NAME)}));
    const text = tr?.innerText || "";
    return {
      rowFound: Boolean(tr),
      hasVendorBadge: text.includes("Nguồn Vendor") && text.includes(${JSON.stringify(VENDOR_PARTNER_NAME)}),
    };
  })()`);

  // Manager explicitly ASSIGNs LIVE_VENDOR_CLAIM_NAME to Agent A (leaving LIVE_VENDOR_KEEP_NAME queued for Flow 5)
  const mgrAssignVendorRes = await rpcDirect(
    "crm_assign_or_claim_cycles_v2",
    [
      manager.auth,
      manager.app,
      "ASSIGN",
      [liveVendorClaimSeedRow.care_cycle_id],
      agentA.app,
      null,
      "QL giao lead vendor cho Agent A (E2E HF4)",
      nextIdem("e2e_hf4_mgr_assign"),
      "VENDOR_OFFBOARDING",
    ],
    ["uuid", "uuid", "text", "uuid[]", "uuid", "integer", "text", "text", "text"],
  );
  assert.equal(mgrAssignVendorRes?.affected_count, 1, "Manager ASSIGN of Vendor lead to Agent A must succeed");

  // Agent A views assigned Vendor lead in "Của tôi": unmasked phone + neutral `NLĐ cũ nghỉ` badge, ZERO `Nguồn Vendor` or partner name
  await tabAgent.goto(`${BI_ORIGIN}/crm/leads`);
  await tabAgent.waitForFn(
    `Boolean(Array.from(document.querySelectorAll("button")).find((b) => b.innerText.trim() === "Của tôi"))`,
    "Agent A /crm/leads reloaded after Manager ASSIGN",
  );
  await tabAgent.clickElement(`Array.from(document.querySelectorAll("button")).find((b) => b.innerText.trim() === "Của tôi")`);
  await tabAgent.waitForFn(
    `(document.body?.innerText || "").includes(${JSON.stringify(LIVE_VENDOR_CLAIM_NAME)}) && (document.body?.innerText || "").includes(${JSON.stringify(LIVE_VENDOR_CLAIM_PHONE)})`,
    "Assigned Vendor lead appears in Agent A Của tôi with unmasked phone",
  );
  const afterAssignTableAudit = await tabAgent.evalJs(`(() => {
    const tr = Array.from(document.querySelectorAll("tbody tr")).find((r) => r.innerText.includes(${JSON.stringify(LIVE_VENDOR_CLAIM_NAME)}));
    const text = tr?.innerText || "";
    return {
      hasUnmaskedPhone: text.includes(${JSON.stringify(LIVE_VENDOR_CLAIM_PHONE)}),
      hasNeutralOffBadge: text.includes("NLĐ cũ nghỉ"),
      vendorRedacted: !text.includes("Nguồn Vendor") && !text.includes(${JSON.stringify(VENDOR_PARTNER_NAME)}),
    };
  })()`);

  // Switch briefly to Kanban to assert redacted card + neutral `NLĐ cũ nghỉ` badge, then back to Table
  await tabAgent.clickElement(`Array.from(document.querySelectorAll("button")).find((b) => b.innerText.includes("Kanban"))`);
  await tabAgent.waitForFn(
    `Array.from(document.querySelectorAll("article")).some((a) => a.innerText.includes(${JSON.stringify(LIVE_VENDOR_CLAIM_NAME)}))`,
    "Kanban card rendered for assigned Vendor lead",
  );
  const afterAssignKanbanAudit = await tabAgent.evalJs(`(() => {
    const card = Array.from(document.querySelectorAll("article")).find((a) => a.innerText.includes(${JSON.stringify(LIVE_VENDOR_CLAIM_NAME)}));
    const text = card?.innerText || "";
    return {
      cardFound: Boolean(card),
      hasUnmaskedPhone: text.includes(${JSON.stringify(LIVE_VENDOR_CLAIM_PHONE)}),
      hasNeutralOffBadge: text.includes("NLĐ cũ nghỉ"),
      vendorRedacted: !text.includes("Nguồn Vendor") && !text.includes(${JSON.stringify(VENDOR_PARTNER_NAME)}),
    };
  })()`);
  await tabAgent.clickElement(`Array.from(document.querySelectorAll("button")).find((b) => b.innerText.trim() === "Bảng")`);
  await tabAgent.waitForFn(
    `Array.from(document.querySelectorAll("tbody tr button")).some((b) => b.innerText.includes(${JSON.stringify(LIVE_VENDOR_CLAIM_NAME)}))`,
    "Switched back to Table view",
  );

  // Open CrmLeadDrawer for LIVE_VENDOR_CLAIM_NAME & verify neutral `NLĐ cũ nghỉ` + unmasked phone + 0 Vendor leakage
  await tabAgent.clickElement(`(() => {
    const btns = Array.from(document.querySelectorAll("tbody tr button"));
    return btns.find((b) => b.innerText.includes(${JSON.stringify(LIVE_VENDOR_CLAIM_NAME)})) || null;
  })()`);
  await tabAgent.waitForFn(
    `Boolean(document.querySelector('[role="dialog"]')) && (document.querySelector('[role="dialog"]')?.innerText || "").includes(${JSON.stringify(LIVE_VENDOR_CLAIM_PHONE)})`,
    "CrmLeadDrawer opened for assigned Vendor lead",
  );
  const afterAssignDrawerAudit = await tabAgent.evalJs(`(() => {
    const dlg = document.querySelector('[role="dialog"]');
    const text = dlg?.innerText || "";
    return {
      hasName: text.includes(${JSON.stringify(LIVE_VENDOR_CLAIM_NAME)}),
      hasUnmaskedPhone: text.includes(${JSON.stringify(LIVE_VENDOR_CLAIM_PHONE)}),
      hasNeutralOffBadge: text.includes("NLĐ cũ nghỉ"),
      vendorRedacted: !text.includes("Nguồn Vendor") && !text.includes(${JSON.stringify(VENDOR_PARTNER_NAME)}),
    };
  })()`);

  record(
    "Flow 4e. Hotfix #4 Manager-Only Vendor Pool — Agent A hidden/blocked from Vendor pool & sees assigned Vendor lead redacted as NLĐ cũ nghỉ; Manager retains full Vendor pool + ASSIGN",
    !agentTodayAudit.hasVendorPoolCard &&
      !agentTodayAudit.hasVendorPoolCopy &&
      agentTodayAudit.vendorAbsentToday &&
      agentTodayAudit.hasLiveCtvDueRow &&
      leadsDefaultAudit.vendorChipAbsent &&
      leadsDefaultAudit.vendorAbsentDefault &&
      leadsGeneralAudit.vendorAbsentGeneral &&
      agentSanitizeAudit.vendorChipAbsent &&
      agentSanitizeAudit.vendorAbsentAfterSanitize &&
      agentSanitizeApiFailures === 0 &&
      agentVendorListRes.status === 403 &&
      agentVendorDetailRes.status === 403 &&
      mgrTodayVendorAudit.cardText.includes("Kho NLĐ Vendor nghỉ") &&
      mgrTodayVendorAudit.cardText.includes("2") &&
      mgrTodayVendorAudit.linkHref === "/crm/leads?queue_state=QUEUED&pool_bucket=VENDOR_OFFBOARDING" &&
      mgrVendorPoolAudit.rowFound &&
      mgrVendorPoolAudit.hasVendorBadge &&
      afterAssignTableAudit.hasUnmaskedPhone &&
      afterAssignTableAudit.hasNeutralOffBadge &&
      afterAssignTableAudit.vendorRedacted &&
      afterAssignKanbanAudit.cardFound &&
      afterAssignKanbanAudit.hasUnmaskedPhone &&
      afterAssignKanbanAudit.hasNeutralOffBadge &&
      afterAssignKanbanAudit.vendorRedacted &&
      afterAssignDrawerAudit.hasName &&
      afterAssignDrawerAudit.hasUnmaskedPhone &&
      afterAssignDrawerAudit.hasNeutralOffBadge &&
      afterAssignDrawerAudit.vendorRedacted,
    {
      agentTodayAudit,
      leadsDefaultAudit,
      leadsGeneralAudit,
      agentSanitizeAudit,
      agentSanitizeApiFailures,
      agentVendorListStatus: agentVendorListRes.status,
      agentVendorDetailStatus: agentVendorDetailRes.status,
      mgrTodayVendorAudit,
      mgrVendorPoolAudit,
      afterAssignTableAudit,
      afterAssignKanbanAudit,
      afterAssignDrawerAudit,
    },
  );

  // =========================================================================
  // FLOW 5: Both Skins (`hr-partner` & `hrpartner-glass`) × Both Viewports (`1440x900` & `390x844`)
  // =========================================================================
  const responsiveSurfaces = [
    {
      key: "weights",
      label: "/crm/management?tab=weights",
      url: `${BI_ORIGIN}/crm/management?tab=weights`,
      waitExpr: `Boolean(document.querySelector('[data-testid="crm-weights-panel"]')) && (document.body?.innerText || "").includes(${JSON.stringify(agentA.displayName)})`,
      caption: "Dispatch Weights panel",
    },
    {
      key: "settings",
      label: "/crm/management?tab=settings",
      url: `${BI_ORIGIN}/crm/management?tab=settings`,
      waitExpr: `Boolean(document.querySelector('[data-testid="crm-policy-priority-section"]'))`,
      caption: "Policy Settings X1 X2 section",
    },
    {
      key: "queue",
      label: "/crm/management?tab=queue",
      url: `${BI_ORIGIN}/crm/management?tab=queue`,
      waitExpr: `Boolean(document.querySelector('[data-testid="crm-auto-dispatch-weighted-btn"]'))`,
      caption: "Queue and weighted dispatch toolbar",
    },
    {
      key: "queue-vendor",
      label: "/crm/management?tab=queue (Kho NLĐ Vendor nghỉ)",
      url: `${BI_ORIGIN}/crm/management?tab=queue`,
      waitExpr: `Boolean(document.querySelector('[data-testid="crm-queue-mode-vendor"]'))`,
      afterGoto: async (session) => {
        await session.clickElement(`document.querySelector('[data-testid="crm-queue-mode-vendor"]')`);
        await session.waitForFn(
          `Boolean(document.querySelector('[data-testid="crm-queue-vendor-banner"]')) && (document.body?.innerText || "").includes(${JSON.stringify(LIVE_VENDOR_KEEP_NAME)})`,
          "Kho NLĐ Vendor nghỉ rendered on /crm/management?tab=queue",
        );
      },
      caption: "Queue Kho NLĐ Vendor nghỉ view",
    },
    {
      key: "campaigns",
      label: "/crm/management?tab=campaigns",
      url: `${BI_ORIGIN}/crm/management?tab=campaigns`,
      waitExpr: `Boolean(document.querySelector('[data-testid="crm-campaigns-panel"]'))`,
      caption: "Standalone Campaigns management tab",
    },
    {
      key: "leads-vendor-pool",
      label: "/crm/leads (Kho NLĐ Vendor nghỉ)",
      url: `${BI_ORIGIN}/crm/leads?queue_state=QUEUED&pool_bucket=VENDOR_OFFBOARDING`,
      waitExpr: `document.querySelector('[data-testid="crm-chip-vendor-pool"]')?.getAttribute("data-active") === "true" && (document.body?.innerText || "").includes(${JSON.stringify(LIVE_VENDOR_KEEP_NAME)})`,
      caption: "Leads workspace Kho NLĐ Vendor nghỉ pool",
    },
    {
      key: "leads-drawer",
      label: "/crm/leads (Drawer open)",
      url: `${BI_ORIGIN}/crm/leads?open_cycle_id=${priorityShowcaseRow.care_cycle_id}`,
      waitExpr: `Boolean(document.querySelector('[data-testid="crm-priority-badge"]')) && Boolean(document.querySelector('[data-testid="crm-release-to-queue-btn"]'))`,
      caption: "Leads workspace with priority Drawer open",
    },
    {
      key: "re-engagement",
      label: "/crm/re-engagement",
      url: `${BI_ORIGIN}/crm/re-engagement`,
      waitExpr: `(document.body?.innerText || "").includes("Tái chăm sóc NLĐ nghỉ")`,
      caption: "Re-engagement offboarding workspace",
    },
    {
      key: "dashboard",
      label: "/dashboard",
      url: `${BI_ORIGIN}/dashboard`,
      waitExpr: `Boolean(document.querySelector('[data-bi-page-frame="true"]'))`,
      caption: "Dashboard overview without offboarding tab",
    },
  ];

  const responsiveHygieneHits = [];
  for (const skin of ["hr-partner", "hrpartner-glass"]) {
    await tabAdmin.goto(`${BI_ORIGIN}/crm/management?tab=weights`);
    await tabAdmin.evalJs(`localStorage.setItem("mini-bi-theme", ${JSON.stringify(skin)})`);

    for (const vp of [
      { name: "1440x900", tag: "1440", w: 1440, h: 900 },
      { name: "390x844", tag: "390", w: 390, h: 844 },
    ]) {
      await tabAdmin.setViewport(vp.w, vp.h);
      tabAdmin.clearDiagnostics();

      for (const s of responsiveSurfaces) {
        await tabAdmin.goto(s.url);
        await tabAdmin.waitForFn(s.waitExpr, `${skin} ${vp.name} ${s.label} ready`);
        if (s.afterGoto) {
          await s.afterGoto(tabAdmin);
        }
        // Allow drawer/panel transitions to settle before screenshot & overflow check
        await new Promise((r) => setTimeout(r, 300));
        const m = await tabAdmin.measureLayout();
        const hits = await checkDomCopyHygiene(tabAdmin, `${skin} ${vp.name} ${s.label}`);
        if (hits.length > 0) {
          responsiveHygieneHits.push({ skin, viewport: vp.name, surface: s.label, hits });
        }
        overflowChecks.push({ skin, viewport: vp.name, surface: s.label, ...m });
        await tabAdmin.screenshot(
          `resp-${skin}-${vp.tag}-${s.key}.png`,
          `${s.caption} (${skin} ${vp.name})`,
        );
      }

      const batch = overflowChecks.filter((c) => c.skin === skin && c.viewport === vp.name);
      const allZeroOverflow = batch.every((c) => c.overflowPx === 0);
      const allThemeMatch = batch.every((c) => c.theme === skin);
      const batchHygieneZero = !responsiveHygieneHits.some(
        (h) => h.skin === skin && h.viewport === vp.name,
      );

      record(
        `Flow 5 [${skin} / ${vp.name}] overflowPx === 0 across all ${responsiveSurfaces.length} surfaces, 0 forbidden copy & 0 errors`,
        allThemeMatch &&
          allZeroOverflow &&
          batchHygieneZero &&
          tabAdmin.pageErrors.length === 0 &&
          tabAdmin.consoleErrors.length === 0 &&
          tabAdmin.responses5xx.length === 0,
        {
          surfaces: batch.map((b) => ({ surface: b.surface, overflowPx: b.overflowPx, theme: b.theme })),
          hygieneHits: responsiveHygieneHits.filter((h) => h.skin === skin && h.viewport === vp.name),
          pageErrors: tabAdmin.pageErrors,
          consoleErrors: tabAdmin.consoleErrors,
          responses5xx: tabAdmin.responses5xx,
        },
      );
    }
  }

  // =========================================================================
  // FLOW 6: Global Telemetry Gate Across ALL Sessions
  // =========================================================================
  const finalTelemetry = collectTelemetry();
  record(
    "Flow 6. Global telemetry gate (page_error_count === 0, console_error_count === 0, http_5xx_count === 0)",
    finalTelemetry.page_error_count === 0 &&
      finalTelemetry.console_error_count === 0 &&
      finalTelemetry.http_5xx_count === 0,
    finalTelemetry,
  );
} catch (err) {
  runError = err;
  console.error("\nE2E RUN FAILED:", err);
  process.exitCode = 1;
} finally {
  const { summaryPath, summary } = writeSummaryFile();
  await cleanup();
  console.log("\n=== CRM V1 PHASE 4 E2E SUMMARY ===");
  console.log(`SUMMARY_JSON=${summaryPath}`);
  console.log(`PASSED_CASES=${summary.passed_cases}/${summary.total_cases}`);
  console.log(`MAX_OVERFLOW_PX=${summary.max_overflow_px}`);
  console.log(
    `TELEMETRY=page_errors:${summary.telemetry.page_error_count} console_errors:${summary.telemetry.console_error_count} http_5xx:${summary.telemetry.http_5xx_count}`,
  );
  for (const s of summary.screenshots) {
    console.log(`Screenshot: ${s.path} | ${s.caption}`);
  }
}
