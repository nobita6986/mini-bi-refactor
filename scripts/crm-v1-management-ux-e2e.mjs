/**
 * CRM V1 Management UX/UI Redesign (`/crm/management` Queue Pool KPI Cards & `<select>` Filters,
 * Hidden Bulk Bar & `<FormDialog>` Stop-Care, 7-Column Paginated Weights & Tags `max-h-72` Scroll,
 * plus BoD 0-PII `?tab=weights`)
 * — Self-Contained Real PG18 (322+ migrations) + Compiled `next start` + Headless Chrome CDP E2E Suite.
 *
 * Output directory is configured via `CRM_MGMT_UX_E2E_OUT_DIR`
 * (defaults to `path.join(os.tmpdir(), "crm-mgmt-ux-e2e")`).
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
const DEFAULT_OUT_DIR = path.join(os.tmpdir(), "crm-mgmt-ux-e2e");
const OUT_DIR = process.env.CRM_MGMT_UX_E2E_OUT_DIR || DEFAULT_OUT_DIR;

function resolveChromePath() {
  const candidates = [
    process.env.CRM_MGMT_UX_E2E_CHROME_PATH,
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
const TEST_CRON_SECRET = "e2e-mgmt-ux-cron-secret-2026";
const ZALO_EXT_ID = "oa_e2e_mgmt_ux_001";

const checks = [];
const layoutMetrics = [];
const overflowChecks = [];
const weightsSaveButtonChecks = [];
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
const nextUuid = () => `cf400000-0000-4000-8000-${String(seq++).padStart(12, "0")}`;
const nextIdem = (prefix = "mgmtux") => `${prefix}_${String(seq++).padStart(6, "0")}_1234567890`;
const sha256 = (text) => createHash("sha256").update(text, "utf8").digest("hex");

// RSA JWT issuer for local Supabase Auth mock
const { publicKey: jwtPublicKey, privateKey: jwtPrivateKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
});
const jwtPublicJwk = {
  ...jwtPublicKey.export({ format: "jwk" }),
  kid: "crm-mgmt-ux-e2e-kid-1",
  alg: "RS256",
  use: "sig",
};

function makeJwt(sub, sessionId) {
  const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url");
  const signingInput =
    b64({ alg: "RS256", typ: "JWT", kid: "crm-mgmt-ux-e2e-kid-1" }) +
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
  const allSaveBtnsClean =
    weightsSaveButtonChecks.length > 0 &&
    weightsSaveButtonChecks.every((w) => w.allButtonsWithinContainer && w.allButtonsWithinViewport);
  const summary = {
    passed:
      runError === null &&
      checks.length > 0 &&
      checks.every((c) => c.ok) &&
      maxOverflowPx === 0 &&
      allSaveBtnsClean &&
      telemetry.page_error_count === 0 &&
      telemetry.console_error_count === 0 &&
      telemetry.http_5xx_count === 0 &&
      telemetry.bod_http_403_count === 0,
    error: runError ? String(runError?.stack || runError) : null,
    passed_cases: checks.filter((c) => c.ok).length,
    total_cases: checks.length,
    max_overflow_px: maxOverflowPx,
    all_weights_save_buttons_unclipped: allSaveBtnsClean,
    weights_save_button_checks: weightsSaveButtonChecks,
    layout_metrics: layoutMetrics,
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

  tmpDir = mkdtempSync(path.join(os.tmpdir(), "crm-mgmt-ux-e2e-pg18-"));
  pgData = path.join(tmpDir, "data");
  pgLog = path.join(tmpDir, "postgres.log");
  chromeProfileDir = mkdtempSync(path.join(os.tmpdir(), "crm-mgmt-ux-e2e-cdp-"));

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
    loadConfig: async () => ({ databaseUrl: dbUrl, projectRef: "crmmgmtuxe2e", usesPooler: false }),
    createClient: (url) => new Client({ connectionString: url }),
    log: () => {},
    errorLog: (m) => console.error(m),
  });
  record("0a. Ephemeral PG18 started & all 322 migrations applied", applyRes.appliedCount >= 322, {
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
  // Seed Actors (>= 15 active internal CRM staff across 4 depts + unassigned)
  // =========================================================================
  const OWNER = {
    auth: "cf410000-0000-4000-8000-000000000001",
    app: "cf410000-0000-4000-8000-000000000002",
    session: "cf410000-0000-4000-8000-000000000003",
    email: "owner.mgmtux@hrpartner.vn",
    displayName: "Owner Hệ Thống UX",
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
     select g.group_id, $1::uuid, 'ADMIN_ASSIGNMENT', 'Seed Mgmt UX E2E full admin'
       from public.authz_user_groups g where g.code = 'SYSTEM_ADMIN'`,
    [OWNER.app],
  );

  const { rows: depts } = await pool.query(
    "select department_id::text, system_key, name from public.organization_departments where system_key is not null",
  );
  const deptByKey = Object.fromEntries(depts.map((d) => [d.system_key, d.department_id]));
  const deptNameByKey = Object.fromEntries(depts.map((d) => [d.system_key, d.name]));

  async function seedUser(
    prefix,
    displayName,
    { withPerson = true, deptKey = "MARKETING", attachDepartment = true, systemAdmin = false } = {},
  ) {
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
      empCode = `HRP${String(9600 + seq).padStart(4, "0")}`;
      await pool.query(
        `insert into public.organization_persons (person_id, employee_code, full_name, status, version)
         values ($1::uuid, $2, $3, 'ACTIVE', 1)`,
        [personId, empCode, displayName],
      );
      await pool.query(
        `insert into public.organization_account_person_links (app_user_id, person_id, started_at, source_kind, reason)
         values ($1::uuid, $2::uuid, '2026-01-01T00:00:00Z', 'ADMIN_MUTATION', 'Seed Mgmt UX E2E person link')`,
        [app, personId],
      );
      if (attachDepartment && deptKey) {
        const deptId = deptByKey[deptKey];
        if (deptId) {
          await pool.query(
            `insert into public.organization_person_department_memberships (person_id, department_id, started_at, reason)
             values ($1::uuid, $2::uuid, '2026-01-01T00:00:00Z', 'Seed Mgmt UX E2E dept membership')`,
            [personId, deptId],
          );
        }
      }
    }
    if (systemAdmin) {
      await pool.query(
        `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason)
         select g.group_id, $1::uuid, 'ADMIN_ASSIGNMENT', 'Seed unassigned dept full admin'
           from public.authz_user_groups g where g.code = 'SYSTEM_ADMIN'`,
        [app],
      );
    }
    return {
      auth,
      app,
      session,
      email,
      displayName,
      empCode,
      deptKey: attachDepartment ? deptKey : null,
      deptName: attachDepartment && deptKey ? (deptNameByKey[deptKey] ?? null) : null,
    };
  }

  async function createCrmGroupAndAssign(code, name, roleCode, deptKey, members) {
    const idem = nextUuid();
    const deptId = deptByKey[deptKey] ?? deptByKey.MARKETING ?? deptByKey.RECRUITMENT;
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

  // Primary sessions
  const crmAdmin = await seedUser("ux.admin", "Nguyễn Quản Trị CRM", { deptKey: "MARKETING" });
  const bodViewer = await seedUser("ux.bod", "Lê Ban Giám Đốc", { withPerson: false });
  const manager = await seedUser("ux.manager", "Trần Quản Lý Điều Phối", { deptKey: "MARKETING" });

  // Dedicated active internal staff with department_name = null (for "Chưa gắn phòng ban")
  const unassignedStaff = await seedUser("ux.nodept", "Vũ Hoàng Minh Chưa PB", {
    withPerson: true,
    deptKey: null,
    attachDepartment: false,
    systemAdmin: true,
  });

  // 14 active CRM_AGENT staff across 4 departments (MARKETING, RECRUITMENT, ACCOUNTING, IT)
  const agentSpecs = [
    { prefix: "ux.mkt1", name: "An Thị Mai Hương", deptKey: "MARKETING", weight: 2.0, enabled: true, cap: 50 },
    { prefix: "ux.mkt2", name: "Bùi Quang Huy", deptKey: "MARKETING", weight: 1.5, enabled: true, cap: 40 },
    { prefix: "ux.mkt3", name: "Cao Ngọc Lan", deptKey: "MARKETING", weight: 1.25, enabled: true, cap: null },
    { prefix: "ux.mkt4", name: "Dương Minh Đức", deptKey: "MARKETING", weight: 0.75, enabled: false, cap: 20 },
    { prefix: "ux.rec1", name: "Đào Thu Trang", deptKey: "RECRUITMENT", weight: 2.5, enabled: true, cap: 60 },
    { prefix: "ux.rec2", name: "Đinh Văn Kiên", deptKey: "RECRUITMENT", weight: 1.75, enabled: true, cap: 45 },
    { prefix: "ux.rec3", name: "Hà Thị Kim Oanh", deptKey: "RECRUITMENT", weight: 1.0, enabled: true, cap: 35 },
    { prefix: "ux.rec4", name: "Hồ Anh Tuấn", deptKey: "RECRUITMENT", weight: 1.25, enabled: true, cap: null },
    { prefix: "ux.rec5", name: "Lâm Thảo Vy", deptKey: "RECRUITMENT", weight: 0.5, enabled: false, cap: 15 },
    { prefix: "ux.acc1", name: "Lý Gia Bảo", deptKey: "ACCOUNTING", weight: 1.5, enabled: true, cap: 30 },
    { prefix: "ux.acc2", name: "Mai Phương Thảo", deptKey: "ACCOUNTING", weight: 1.0, enabled: true, cap: 25 },
    { prefix: "ux.acc3", name: "Ngô Quốc Việt", deptKey: "ACCOUNTING", weight: 0.5, enabled: false, cap: null },
    { prefix: "ux.it1", name: "Phan Thanh Tùng", deptKey: "IT", weight: 1.25, enabled: true, cap: 40 },
    { prefix: "ux.it2", name: "Tạ Khánh Linh", deptKey: "IT", weight: 1.0, enabled: true, cap: 35 },
  ];

  const agents = [];
  for (const spec of agentSpecs) {
    const u = await seedUser(spec.prefix, spec.name, { deptKey: spec.deptKey });
    agents.push({ ...u, ...spec });
  }

  await createCrmGroupAndAssign("UX_ADMIN_GRP", "Nhóm Quản trị CRM UX", "CRM_ADMIN", "MARKETING", [crmAdmin]);
  await createCrmGroupAndAssign("UX_BOD_GRP", "Nhóm BOD 0-PII UX", "CRM_BOD_VIEWER", "MANAGEMENT_BOD", [bodViewer]);
  await createCrmGroupAndAssign("UX_MGR_GRP", "Nhóm Quản lý CRM UX", "CRM_MANAGER", "MARKETING", [manager]);
  await createCrmGroupAndAssign("UX_AGENT_GRP", "Nhóm Chuyên viên CRM UX", "CRM_AGENT", "RECRUITMENT", agents);

  // Seed dispatch weights for all internal CRM operators
  const upsertWeightCasts = [
    "uuid", "uuid", "uuid", "numeric", "boolean", "integer", "text", "integer", "text",
  ];
  for (const ag of agents) {
    await rpcDirect(
      "crm_upsert_dispatch_weight_v1",
      [crmAdmin.auth, crmAdmin.app, ag.app, ag.weight, ag.enabled, ag.cap, `Seed ${ag.deptKey}`, 0, nextIdem("w_ag")],
      upsertWeightCasts,
    );
  }
  await rpcDirect(
    "crm_upsert_dispatch_weight_v1",
    [crmAdmin.auth, crmAdmin.app, crmAdmin.app, 0, false, null, "Admin không nhận tự động", 0, nextIdem("w_adm")],
    upsertWeightCasts,
  );
  await rpcDirect(
    "crm_upsert_dispatch_weight_v1",
    [crmAdmin.auth, crmAdmin.app, manager.app, 0, false, null, "Manager không nhận tự động", 0, nextIdem("w_mgr")],
    upsertWeightCasts,
  );
  await rpcDirect(
    "crm_upsert_dispatch_weight_v1",
    [crmAdmin.auth, crmAdmin.app, OWNER.app, 0, false, null, "Owner không nhận tự động", 0, nextIdem("w_own")],
    upsertWeightCasts,
  );
  await rpcDirect(
    "crm_upsert_dispatch_weight_v1",
    [crmAdmin.auth, crmAdmin.app, unassignedStaff.app, 1.5, true, 30, "Nhân sự chưa gắn phòng ban", 0, nextIdem("w_nodept")],
    upsertWeightCasts,
  );

  // Verify initial weights list via DB RPC before UI starts
  const seedWeightsRes = await rpcDirect(
    "crm_list_dispatch_weights_v1",
    [crmAdmin.auth, crmAdmin.app],
    ["uuid", "uuid"],
  );
  const seededWeightsCount = seedWeightsRes?.items?.length ?? 0;
  const seededUnassignedCount = (seedWeightsRes?.items ?? []).filter((i) => !i.department_name).length;
  const seededDeptSet = new Set(
    (seedWeightsRes?.items ?? []).map((i) => i.department_name).filter(Boolean),
  );
  const seededEnabledCount = (seedWeightsRes?.items ?? []).filter((i) => i.auto_dispatch_enabled).length;
  assert.ok(seededWeightsCount >= 16, `Expected >= 16 weights staff, got ${seededWeightsCount}`);
  assert.ok(seededDeptSet.size >= 3, `Expected >= 3 departments, got ${seededDeptSet.size}`);
  assert.ok(seededUnassignedCount >= 1, `Expected >= 1 unassigned dept staff, got ${seededUnassignedCount}`);

  const ACTORS = {
    owner: OWNER,
    crmAdmin,
    bodViewer,
    manager,
    agent0: agents[0],
    agent1: agents[1],
  };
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

  // Track all applicant PII strings for strict BoD 0-PII assertions
  const KNOWN_APPLICANT_PII = [];
  const trackPii = (...vals) => {
    for (const v of vals) {
      if (v && String(v).trim().length > 0) KNOWN_APPLICANT_PII.push(String(v).trim());
    }
  };

  // =========================================================================
  // Seed Projects, KCN, Web Portal Brief, Offboarding Partners & Leads
  // =========================================================================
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
      "insert into public.administrative_provinces (province_id, province_code, display_name) values ($1::uuid, 'UX_BN', 'Bắc Ninh')",
      [provinceId],
    );
    await pool.query(
      "insert into public.industrial_parks (industrial_park_id, industrial_park_code, province_id, display_name, active) values ($1::uuid, 'UX_QV', $2::uuid, 'KCN Quế Võ', true)",
      [parkId, provinceId],
    );
  }

  await pool.query(
    `insert into public.direct_entry_projects (project_id, display_name, location_address, active)
     values ('PROJ_UX_WEB', 'Dự án Foxconn Quế Võ', 'Cổng số 2, KCN Quế Võ, Bắc Ninh', true),
            ('PROJ_UX_OFF', 'Dự án Goertek Nam Sơn', 'KCN Nam Sơn, Bắc Ninh', true)`,
  );
  await pool.query(
    `insert into public.direct_entry_labor_types (labor_type_key, display_name, reporting_key, sort_order, active)
     values ('CHINH_THUC', 'Chính thức', 'chinh_thuc', 10, true)
     on conflict (labor_type_key) do update set active = true`,
  );

  // Team, non-CRM recruiter + non-CRM PM (no CRM role -> both WEB_PORTAL & OFF HRP/CTV land in COMMON_POOL!)
  const teamId = nextUuid();
  await pool.query(
    "insert into public.teams (team_id, code, display_name, active) values ($1::uuid, 'UX_TEAM', 'Đội Tuyển dụng UX', true)",
    [teamId],
  );
  const pmWebPost = await seedUser("ux.pm.noncrm", "QLDA Không CRM UX", { deptKey: "RECRUITMENT" });
  const recNonCrmId = nextUuid();
  await pool.query(
    "insert into public.recruiters (recruiter_id, display_name, active) values ($1::uuid, 'Tuyển dụng Nội bộ (Không CRM)', true)",
    [recNonCrmId],
  );
  await pool.query(
    "insert into public.recruiter_provider_memberships (recruiter_id, provider_type, valid_from, is_current) values ($1::uuid, 'hrp', '2020-01-01', true)",
    [recNonCrmId],
  );
  await pool.query(
    "insert into public.recruiter_team_memberships (recruiter_id, team_id, valid_from, is_current) values ($1::uuid, $2::uuid, '2020-01-01', true)",
    [recNonCrmId, teamId],
  );
  await pool.query(
    "insert into public.direct_entry_app_user_recruiter_links (app_user_id, recruiter_id, verified, valid_from, is_current) values ($1::uuid, $2::uuid, true, '2020-01-01', true)",
    [pmWebPost.app, recNonCrmId],
  );
  await pool.query(
    "insert into public.direct_entry_project_manager_assignments (project_id, manager_recruiter_id, valid_from, is_current) values ('PROJ_UX_WEB', $1::uuid, '2026-01-01', true)",
    [recNonCrmId],
  );

  // Publish active recruitment brief on PROJ_UX_WEB (PM has no CRM role -> WEB_PORTAL leads land in COMMON_POOL!)
  const briefPayload = {
    project_id: "PROJ_UX_WEB",
    industrial_park_id: parkId,
    general: {
      customer_name: "Foxconn Quế Võ",
      investment_origin: "Đài Loan",
      manufacturing_industry: "Điện tử",
      job_description: "Lắp ráp linh kiện điện tử phòng sạch",
      environment_types: ["CLEAN_ROOM"],
      work_postures: ["SITTING"],
      shift_pattern: "TWO_SHIFTS",
      shift_details: "Ca ngày 08h-20h / Ca đêm 20h-08h",
      manager_name: pmWebPost.displayName,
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
  };
  const webBrief = await rpcDirect(
    "recruitment_post_create",
    [pmWebPost.auth, pmWebPost.app, JSON.stringify(briefPayload), nextUuid()],
    ["uuid", "uuid", "jsonb", "text"],
  );
  const { rows: [webAlias] } = await pool.query(
    "select alias_slug from public.recruitment_project_brief_slug_aliases where brief_id = $1::uuid and is_canonical = true",
    [webBrief.post.brief_id],
  );
  const webSlug = webAlias?.alias_slug;
  assert.ok(webSlug, "Web Portal recruitment brief must have canonical alias_slug");

  const CTV_PARTNER_ID = "ctv_ux_e2e";
  const CTV_PARTNER_NAME = "CTV Minh Tâm Bắc Ninh";
  const VENDOR_PARTNER_ID = "vnd_ux_e2e";
  const VENDOR_PARTNER_NAME = "NCC Hưng Thịnh UX";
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
    "insert into public.recruiters (recruiter_id, display_name, active) values ($1::uuid, 'CTV Vendor UX E2E', true)",
    [recVendorId],
  );
  await pool.query(
    "insert into public.recruiter_provider_memberships (recruiter_id, provider_type, vendor_id, valid_from, is_current) values ($1::uuid, 'vendor', $2, '2020-01-01', true)",
    [recVendorId, VENDOR_PARTNER_ID],
  );

  async function seedOffboardingToCommonPool({
    projectId = "PROJ_UX_OFF",
    displayName,
    phone = null,
    cccd,
    recruiterId = recNonCrmId,
    entryTeamId = teamId,
    providerType = "hrp",
    collaboratorId = null,
    vendorId = null,
    workDaysAgo = 60,
    offDaysAgo = 20,
    leaveReason = "Hết hợp đồng thời vụ",
  }) {
    trackPii(displayName, phone, cccd);
    const { rows: [dates] } = await pool.query(
      `select
         (public.direct_entry_authorization_date() - ($1::integer * interval '1 day'))::date::text as work_date,
         (public.direct_entry_authorization_date() - ($2::integer * interval '1 day'))::date::text as off_date`,
      [workDaysAgo, offDaysAgo],
    );
    const workerId = nextUuid();
    const workerCode = `NLD-${String(8800000 + seq++).padStart(7, "0")}`;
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
    const empCode = `hrp-2026-${String(840000 + seq++).padStart(6, "0")}`;
    const details = {
      display_name: displayName,
      date_of_birth: { state: "unknown" },
      national_id: { state: "provided", value: cccd },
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
      await c.query("commit");
    } catch (err) {
      await c.query("rollback").catch(() => {});
      throw err;
    } finally {
      c.release();
    }

    const { rows: [cyc] } = await pool.query(
      `select c.care_cycle_id::text, c.queue_state, c.offboarding_origin_kind
         from public.crm_care_cycles c
         join public.crm_contacts ct on ct.contact_id = c.contact_id
        where ct.worker_id = $1::uuid
        order by c.created_at desc
        limit 1`,
      [workerId],
    );
    assert.ok(cyc?.care_cycle_id, `Offboarding lead ${displayName} must create care cycle`);
    assert.equal(cyc.queue_state, "QUEUED", `Offboarding lead ${displayName} must be QUEUED in COMMON_POOL`);
    return { entryId, workerId, workerCode, careCycleId: cyc.care_cycle_id };
  }

  // --- Seed COMMON_POOL leads (Web Portal x2, Offboarding HRP/CTV/Vendor + 1 phone-less) ---
  const WEB_LEAD_1_NAME = "Nguyễn Minh Tú Web";
  const WEB_LEAD_1_PHONE = "0961100001";
  const WEB_LEAD_2_NAME = "Trần Bảo Ngọc Web";
  const WEB_LEAD_2_PHONE = "0961100002";
  trackPii(WEB_LEAD_1_NAME, WEB_LEAD_1_PHONE, WEB_LEAD_2_NAME, WEB_LEAD_2_PHONE);

  await rpcDirect(
    "recruitment_post_public_portal_apply_v1",
    [webSlug, WEB_LEAD_1_NAME, WEB_LEAD_1_PHONE, nextIdem("web_apply_1")],
    ["text", "text", "text", "text"],
  );
  await rpcDirect(
    "recruitment_post_public_portal_apply_v1",
    [webSlug, WEB_LEAD_2_NAME, WEB_LEAD_2_PHONE, nextIdem("web_apply_2")],
    ["text", "text", "text", "text"],
  );

  const { rows: [web2Cycle] } = await pool.query(
    `select c.care_cycle_id::text, c.queue_state, c.latest_source_channel
       from public.crm_care_cycles c
       join public.crm_contact_phones cp on cp.contact_id = c.contact_id and cp.active = true
      where cp.phone_normalized = $1
      order by c.created_at desc limit 1`,
    [WEB_LEAD_2_PHONE],
  );
  assert.equal(web2Cycle?.queue_state, "QUEUED", "Web Portal lead 2 must be in COMMON_POOL");
  assert.equal(web2Cycle?.latest_source_channel, "WEB_PORTAL");

  const OFF_HRP_NAME = "Phạm Văn Hùng HRP";
  const OFF_CTV_NAME = "Lê Thị Lan CTV";
  const OFF_VND_NAME = "Hoàng Đức Mạnh Vendor";
  const OFF_NOPHONE_NAME = "Đỗ Không Số Điện Thoại";

  await seedOffboardingToCommonPool({
    displayName: OFF_HRP_NAME,
    phone: "0961200001",
    cccd: "079200091001",
    providerType: "hrp",
    offDaysAgo: 25,
    leaveReason: "Hết hợp đồng thời vụ dự án cũ",
  });
  await seedOffboardingToCommonPool({
    displayName: OFF_CTV_NAME,
    phone: "0961200002",
    cccd: "079200091002",
    providerType: "hrp",
    collaboratorId: CTV_PARTNER_ID,
    offDaysAgo: 18,
    leaveReason: "Về quê chăm sóc gia đình",
  });
  await seedOffboardingToCommonPool({
    displayName: OFF_VND_NAME,
    phone: "0961200003",
    cccd: "079200091003",
    recruiterId: recVendorId,
    entryTeamId: sysVendorTeamId,
    providerType: "vendor",
    vendorId: VENDOR_PARTNER_ID,
    offDaysAgo: 10,
    leaveReason: "Chuyển sang ca hành chính",
  });
  await seedOffboardingToCommonPool({
    displayName: OFF_NOPHONE_NAME,
    phone: null,
    cccd: "079200091004",
    providerType: "hrp",
    offDaysAgo: 20,
    leaveReason: "Tạm nghỉ việc riêng",
  });

  // --- Seed ASSIGNED leads (2 with stop_care_proposed_at + 1 without) ---
  const CREATE_MANUAL_CASTS = [
    "uuid", "uuid", "text", "text", "text", "uuid", "text", "uuid",
    "uuid", "text", "text", "integer", "text", "boolean", "boolean", "text",
  ];
  const STOP_CARE_CASTS = ["uuid", "uuid", "text", "uuid[]", "text", "text", "text"];

  const ASSIGNED_PROP_1_NAME = "Vũ Đề Xuất Ngừng 1";
  const ASSIGNED_PROP_1_PHONE = "0961300001";
  const ASSIGNED_PROP_1_REASON = "HAS_STABLE_JOB";
  const ASSIGNED_PROP_1_NOTE = "Ứng viên xác nhận đã có việc làm ổn định gần nhà";
  const ASSIGNED_PROP_2_NAME = "Bùi Đề Xuất Ngừng 2";
  const ASSIGNED_PROP_2_PHONE = "0961300002";
  const ASSIGNED_NORMAL_NAME = "Ngô Đang Chăm Sóc";
  const ASSIGNED_NORMAL_PHONE = "0961300003";
  trackPii(
    ASSIGNED_PROP_1_NAME, ASSIGNED_PROP_1_PHONE,
    ASSIGNED_PROP_2_NAME, ASSIGNED_PROP_2_PHONE,
    ASSIGNED_NORMAL_NAME, ASSIGNED_NORMAL_PHONE,
  );

  const leadProp1 = await rpcDirect(
    "crm_create_manual_lead_v1",
    [
      agents[0].auth, agents[0].app, ASSIGNED_PROP_1_NAME, ASSIGNED_PROP_1_PHONE,
      "FACEBOOK", null, "PROJ_UX_WEB", parkId, provinceId,
      "Quế Võ", "Ứng viên từng tư vấn ca ngày", 1996, "Nam", true, false, nextIdem("asg_p1"),
    ],
    CREATE_MANUAL_CASTS,
  );
  await rpcDirect(
    "crm_manage_stop_care_v1",
    [
      agents[0].auth, agents[0].app, "PROPOSE_STOP_CARE", [leadProp1.care_cycle_id],
      ASSIGNED_PROP_1_REASON, ASSIGNED_PROP_1_NOTE, nextIdem("prop_1"),
    ],
    STOP_CARE_CASTS,
  );

  const leadProp2 = await rpcDirect(
    "crm_create_manual_lead_v1",
    [
      agents[0].auth, agents[0].app, ASSIGNED_PROP_2_NAME, ASSIGNED_PROP_2_PHONE,
      "ZALO_OA", null, "PROJ_UX_OFF", parkId, provinceId,
      "Nam Sơn", "Ứng viên nhắn tin qua Zalo", 1997, "Nữ", true, false, nextIdem("asg_p2"),
    ],
    CREATE_MANUAL_CASTS,
  );
  await rpcDirect(
    "crm_manage_stop_care_v1",
    [
      agents[0].auth, agents[0].app, "PROPOSE_STOP_CARE", [leadProp2.care_cycle_id],
      "NO_LONGER_INTERESTED", "Ứng viên báo không còn nhu cầu chuyển dự án", nextIdem("prop_2"),
    ],
    STOP_CARE_CASTS,
  );

  const leadAssignedNormal = await rpcDirect(
    "crm_create_manual_lead_v1",
    [
      agents[1].auth, agents[1].app, ASSIGNED_NORMAL_NAME, ASSIGNED_NORMAL_PHONE,
      "MANUAL", null, "PROJ_UX_WEB", parkId, provinceId,
      "Bắc Ninh", "Đang trao đổi lịch phỏng vấn", 1998, "Nam", true, false, nextIdem("asg_norm"),
    ],
    CREATE_MANUAL_CASTS,
  );
  assert.ok(leadAssignedNormal?.care_cycle_id, "Normal ASSIGNED lead seeded");

  // --- Seed STOP_CARE leads (2 rows) ---
  const STOP_CARE_1_NAME = "Đặng Thuê Bao Ngừng CS";
  const STOP_CARE_1_PHONE = "0961400001";
  const STOP_CARE_2_NAME = "Trịnh Kỷ Luật Loại Trừ";
  const STOP_CARE_2_PHONE = "0961400002";
  trackPii(STOP_CARE_1_NAME, STOP_CARE_1_PHONE, STOP_CARE_2_NAME, STOP_CARE_2_PHONE);

  const leadStop1 = await rpcDirect(
    "crm_create_manual_lead_v1",
    [
      crmAdmin.auth, crmAdmin.app, STOP_CARE_1_NAME, STOP_CARE_1_PHONE,
      "MANUAL", null, "PROJ_UX_WEB", parkId, provinceId,
      "Bắc Ninh", "Gọi nhiều lần không liên lạc được", 1995, "Nam", false, false, nextIdem("sc_1"),
    ],
    CREATE_MANUAL_CASTS,
  );
  await rpcDirect(
    "crm_manage_stop_care_v1",
    [
      crmAdmin.auth, crmAdmin.app, "MOVE_TO_STOP_CARE", [leadStop1.care_cycle_id],
      "UNREACHABLE_OR_WRONG_NUMBER", "Gọi 5 lần thuê bao không liên lạc được", nextIdem("sc_mv_1"),
    ],
    STOP_CARE_CASTS,
  );

  const leadStop2 = await rpcDirect(
    "crm_create_manual_lead_v1",
    [
      crmAdmin.auth, crmAdmin.app, STOP_CARE_2_NAME, STOP_CARE_2_PHONE,
      "FACEBOOK", null, "PROJ_UX_OFF", parkId, provinceId,
      "Bắc Giang", "Loại trừ tuyển lại", 1994, "Nam", false, false, nextIdem("sc_2"),
    ],
    CREATE_MANUAL_CASTS,
  );
  await rpcDirect(
    "crm_manage_stop_care_v1",
    [
      crmAdmin.auth, crmAdmin.app, "MOVE_TO_STOP_CARE", [leadStop2.care_cycle_id],
      "DISCIPLINARY_OR_INELIGIBLE", "Nghỉ ngang không báo trước, loại trừ tái tuyển", nextIdem("sc_mv_2"),
    ],
    STOP_CARE_CASTS,
  );

  // --- Seed extra CRM Tags so total tags >= 13 (exercises max-h-72 overflow-y-auto) ---
  const extraTags = [
    { code: "UX_CA_NGAY", label: "Ưu tiên ca ngày", color: "sky", hint: "CONTACTING", order: 110 },
    { code: "UX_CO_XE_DUA_DON", label: "Cần xe đưa đón KCN", color: "teal", hint: null, order: 120 },
    { code: "UX_TAY_NGHE_CAO", label: "Có tay nghề SMT", color: "emerald", hint: "INTERVIEW_SCHEDULED", order: 130 },
    { code: "UX_HEN_GOI_TOI", label: "Hẹn gọi lại buổi tối", color: "amber", hint: "CONTACTING", order: 140 },
    { code: "UX_NHOM_BAN_BE", label: "Đi theo nhóm bạn", color: "violet", hint: "NEW", order: 150 },
  ];
  for (const t of extraTags) {
    await rpcDirect(
      "crm_upsert_tag_v1",
      [crmAdmin.auth, crmAdmin.app, null, null, t.code, t.label, t.color, t.hint, t.order, true, nextIdem("tag")],
      ["uuid", "uuid", "uuid", "integer", "text", "text", "text", "text", "integer", "boolean", "text"],
    );
  }
  const { rows: [tagCountRow] } = await pool.query("select count(*)::integer as cnt from public.crm_tags");
  assert.ok(tagCountRow.cnt >= 10, `Expected >= 10 CRM tags, got ${tagCountRow.cnt}`);

  // Install HRPartner Glass skin & enable LEFT SIDEBAR (`layout_id = "sidebar"`) globally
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
  record("0b. Compiled Next.js production server ready (`next start`)", nextReady, {
    nextPort,
    seededWeightsCount,
    seededDepartments: Array.from(seededDeptSet).sort(),
    seededUnassignedCount,
    seededEnabledCount,
    seededTagsCount: tagCountRow.cnt,
  });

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
      if (url.includes("/api/crm/") && status >= 400) {
        let bodyText = "";
        try {
          const bodyRes = await cdp("Network.getResponseBody", { requestId: p.requestId }, sessionId);
          bodyText = bodyRes.body || "";
        } catch {}
        apiFailures.push({ url, status, bodyText });
      }
      if (url.includes("/api/crm/") && status >= 200 && status < 300 && p.type === "Fetch") {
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

  // Reusable DOM measurement helpers (run inside real Chromium!)
  async function measureQueueSurface(session) {
    return session.evalJs(`(() => {
      const aside = document.querySelector('aside[data-bi-chrome="sidebar"]');
      const ar = aside ? aside.getBoundingClientRect() : null;
      const asideStyle = aside ? window.getComputedStyle(aside) : null;
      const searchEl = document.querySelector('[data-testid="crm-pool-search"]');
      let searchMetrics = null;
      if (searchEl) {
        const sr = searchEl.getBoundingClientRect();
        const cs = window.getComputedStyle(searchEl);
        const canvas = document.createElement("canvas");
        const ctx = canvas.getContext("2d");
        ctx.font = cs.font || (cs.fontWeight + " " + cs.fontSize + " " + cs.fontFamily);
        const placeholderText = searchEl.getAttribute("placeholder") || "";
        const textWidth = Math.ceil(ctx.measureText(placeholderText).width);
        const padL = parseFloat(cs.paddingLeft) || 0;
        const padR = parseFloat(cs.paddingRight) || 0;
        const borderL = parseFloat(cs.borderLeftWidth) || 0;
        const borderR = parseFloat(cs.borderRightWidth) || 0;
        const availableTextWidth = Math.floor(sr.width - padL - padR - borderL - borderR);
        searchMetrics = {
          width: Math.round(sr.width * 10) / 10,
          clientWidth: searchEl.clientWidth,
          paddingLeft: Math.round(padL * 10) / 10,
          paddingRight: Math.round(padR * 10) / 10,
          placeholderText,
          placeholderTextWidth: textWidth,
          availableTextWidth,
          placeholderUntruncated: textWidth <= availableTextWidth + 1,
        };
      }
      const filterHeader = document.querySelector('[data-testid="crm-queue-filter-card"]');
      const filterCardEl = filterHeader?.parentElement || null;
      const filterCardRect = filterCardEl ? filterCardEl.getBoundingClientRect() : null;
      const filterHeaderButtons = filterHeader
        ? Array.from(filterHeader.querySelectorAll("button")).map((b) => {
            const br = b.getBoundingClientRect();
            return {
              testId: b.getAttribute("data-testid") || b.innerText.trim(),
              left: Math.round(br.left * 10) / 10,
              right: Math.round(br.right * 10) / 10,
              width: Math.round(br.width * 10) / 10,
              withinCard: filterCardRect
                ? br.right <= filterCardRect.right + 1 && br.left >= filterCardRect.left - 1
                : false,
              withinViewport: br.right <= window.innerWidth && br.left >= 0,
            };
          })
        : [];
      const poolCards = [
        "crm-pool-view-common",
        "crm-pool-view-assigned",
        "crm-pool-view-stop-care",
      ].map((id) => {
        const el = document.querySelector('[data-testid="' + id + '"]');
        const r = el ? el.getBoundingClientRect() : null;
        return {
          testId: id,
          present: Boolean(el),
          ariaPressed: el?.getAttribute("aria-pressed") || null,
          width: r ? Math.round(r.width * 10) / 10 : 0,
          right: r ? Math.round(r.right * 10) / 10 : 0,
        };
      });
      const legacyPills = document.querySelectorAll('[class*="poolChip"]').length;
      const filterCard = document.querySelector('[data-testid="crm-queue-filter-card"]')?.parentElement;
      const filterPillButtons = filterCard
        ? Array.from(filterCard.querySelectorAll("form button")).filter((b) =>
            (b.getAttribute("class") || "").includes("rounded-full") &&
            b.getAttribute("type") !== "submit" &&
            !b.getAttribute("data-testid"),
          ).length
        : -1;
      return {
        theme: document.documentElement.getAttribute("data-theme"),
        layout: document.querySelector("[data-bi-layout]")?.getAttribute("data-bi-layout") || null,
        innerWidth: window.innerWidth,
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
        overflowPx: Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth),
        sidebarWidth: ar && asideStyle?.display !== "none" ? Math.round(ar.width * 10) / 10 : 0,
        sidebarVisible: Boolean(ar && ar.width >= 220 && ar.height >= 400 && asideStyle?.display !== "none"),
        searchMetrics,
        poolCards,
        legacyPills,
        filterPillButtons,
        filterCardRect: filterCardRect
          ? {
              left: Math.round(filterCardRect.left * 10) / 10,
              right: Math.round(filterCardRect.right * 10) / 10,
              width: Math.round(filterCardRect.width * 10) / 10,
            }
          : null,
        filterHeaderButtons,
        allFilterHeaderButtonsUnclipped: filterHeaderButtons.every(
          (b) => b.withinCard && b.withinViewport,
        ),
        bulkBarRendered: Boolean(document.querySelector('[data-testid="crm-queue-bulk-bar"]')),
      };
    })()`);
  }

  async function measureWeightsSurface(session, { includeTags = false } = {}) {
    return session.evalJs(`(() => {
      const aside = document.querySelector('aside[data-bi-chrome="sidebar"]');
      const ar = aside ? aside.getBoundingClientRect() : null;
      const asideStyle = aside ? window.getComputedStyle(aside) : null;
      const searchEl = document.querySelector("#weights-search");
      let searchMetrics = null;
      if (searchEl) {
        const sr = searchEl.getBoundingClientRect();
        const cs = window.getComputedStyle(searchEl);
        const canvas = document.createElement("canvas");
        const ctx = canvas.getContext("2d");
        ctx.font = cs.font || (cs.fontWeight + " " + cs.fontSize + " " + cs.fontFamily);
        const placeholderText = searchEl.getAttribute("placeholder") || "";
        const textWidth = Math.ceil(ctx.measureText(placeholderText).width);
        const padL = parseFloat(cs.paddingLeft) || 0;
        const padR = parseFloat(cs.paddingRight) || 0;
        const borderL = parseFloat(cs.borderLeftWidth) || 0;
        const borderR = parseFloat(cs.borderRightWidth) || 0;
        const availableTextWidth = Math.floor(sr.width - padL - padR - borderL - borderR);
        searchMetrics = {
          width: Math.round(sr.width * 10) / 10,
          clientWidth: searchEl.clientWidth,
          paddingLeft: Math.round(padL * 10) / 10,
          paddingRight: Math.round(padR * 10) / 10,
          placeholderText,
          placeholderTextWidth: textWidth,
          availableTextWidth,
          placeholderUntruncated: textWidth <= availableTextWidth + 1,
        };
      }
      const panel = document.querySelector('[data-testid="crm-weights-panel"]');
      const table = panel ? panel.querySelector("table") : null;
      const tableContainer = table ? table.parentElement : null;
      const containerRect = tableContainer ? tableContainer.getBoundingClientRect() : null;
      const tableRect = table ? table.getBoundingClientRect() : null;
      const headers = table
        ? Array.from(table.querySelectorAll("thead th")).map((th) =>
            (th.textContent || "").replace(/\\s+/g, " ").trim(),
          )
        : [];
      const rowCount = table ? table.querySelectorAll("tbody tr").length : 0;
      const saveBtns = panel
        ? Array.from(panel.querySelectorAll('[data-testid^="crm-weight-save-"]')).map((btn) => {
            const br = btn.getBoundingClientRect();
            const cs = window.getComputedStyle(btn);
            return {
              testId: btn.getAttribute("data-testid"),
              left: Math.round(br.left * 10) / 10,
              right: Math.round(br.right * 10) / 10,
              width: Math.round(br.width * 10) / 10,
              height: Math.round(br.height * 10) / 10,
              visible: cs.display !== "none" && cs.visibility !== "hidden" && br.width > 0 && br.height > 0,
              withinContainer: containerRect ? br.right <= containerRect.right + 1 && br.left >= containerRect.left - 1 : false,
              withinViewport: br.right <= window.innerWidth && br.left >= 0,
            };
          })
        : [];

      let tagsScroll = null;
      if (${includeTags ? "true" : "false"}) {
        const tagBox = document.querySelector('[data-testid="crm-tags-list-scroll"]');
        if (tagBox) {
          const tcs = window.getComputedStyle(tagBox);
          tagsScroll = {
            present: true,
            itemCount: tagBox.children.length,
            clientHeight: tagBox.clientHeight,
            scrollHeight: tagBox.scrollHeight,
            overflowY: tcs.overflowY,
            maxHeight: tcs.maxHeight,
            hasVerticalScroll: tagBox.scrollHeight > tagBox.clientHeight,
          };
        } else {
          tagsScroll = { present: false };
        }
      }

      return {
        theme: document.documentElement.getAttribute("data-theme"),
        layout: document.querySelector("[data-bi-layout]")?.getAttribute("data-bi-layout") || null,
        innerWidth: window.innerWidth,
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
        overflowPx: Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth),
        sidebarWidth: ar && asideStyle?.display !== "none" ? Math.round(ar.width * 10) / 10 : 0,
        sidebarVisible: Boolean(ar && ar.width >= 220 && ar.height >= 400 && asideStyle?.display !== "none"),
        searchMetrics,
        headers,
        headerCount: headers.length,
        rowCount,
        tableContainerRect: containerRect
          ? {
              left: Math.round(containerRect.left * 10) / 10,
              right: Math.round(containerRect.right * 10) / 10,
              width: Math.round(containerRect.width * 10) / 10,
              scrollWidth: tableContainer.scrollWidth,
              clientWidth: tableContainer.clientWidth,
              internalOverflowPx: Math.max(0, tableContainer.scrollWidth - tableContainer.clientWidth),
            }
          : null,
        tableRect: tableRect
          ? {
              left: Math.round(tableRect.left * 10) / 10,
              right: Math.round(tableRect.right * 10) / 10,
              width: Math.round(tableRect.width * 10) / 10,
            }
          : null,
        saveButtonCount: saveBtns.length,
        maxSaveButtonRight: saveBtns.length > 0 ? Math.max(...saveBtns.map((b) => b.right)) : 0,
        minSaveButtonWidth: saveBtns.length > 0 ? Math.min(...saveBtns.map((b) => b.width)) : 0,
        allButtonsVisible: saveBtns.length > 0 && saveBtns.every((b) => b.visible),
        allButtonsWithinContainer: saveBtns.length > 0 && saveBtns.every((b) => b.withinContainer),
        allButtonsWithinViewport: saveBtns.length > 0 && saveBtns.every((b) => b.withinViewport),
        clippedButtons: saveBtns.filter((b) => !b.withinContainer || !b.withinViewport),
        tagsScroll,
      };
    })()`);
  }

  // =========================================================================
  // Open CRM_ADMIN and CRM_BOD_VIEWER Browser Sessions
  // =========================================================================
  const tabAdmin = await openSession("crmAdmin", 1440, 900);
  await tabAdmin.setAuthCookie("crmAdmin");

  const tabBod = await openSession("bodViewer", 1440, 900);
  await tabBod.setAuthCookie("bodViewer");

  // =========================================================================
  // MATRIX CHECKS: BOTH skins (hr-partner & hrpartner-glass) × ALL 4 viewports
  //   on ?tab=queue, ?tab=settings, and BoD ?tab=weights
  // =========================================================================
  const VIEWPORTS = [
    { name: "1440x900", tag: "1440", w: 1440, h: 900, expectExpandedSidebar: true, checkSearchWide: true, checkDesktopWeights: true },
    { name: "1280x800", tag: "1280", w: 1280, h: 800, expectExpandedSidebar: true, checkSearchWide: true, checkDesktopWeights: true },
    { name: "1024x768", tag: "1024", w: 1024, h: 768, expectExpandedSidebar: false, checkSearchWide: false, checkDesktopWeights: false },
    { name: "390x844", tag: "390", w: 390, h: 844, expectExpandedSidebar: false, checkSearchWide: false, checkDesktopWeights: false },
  ];

  const EXPECTED_WEIGHT_HEADERS = [
    "Nhân viên · Mã NV · Phòng ban",
    "Trọng số (0–10)",
    "Nhận tự động",
    "Giới hạn mở",
    "Đang giữ / Quá hạn",
    "7 ngày (Chia / Chốt)",
    "Lưu",
  ];

  for (const skin of ["hr-partner", "hrpartner-glass"]) {
    // Prime localStorage theme for both tabs
    await tabAdmin.goto(`${BI_ORIGIN}/crm/management?tab=queue`);
    await tabAdmin.evalJs(`localStorage.setItem("mini-bi-theme", ${JSON.stringify(skin)})`);
    await tabBod.goto(`${BI_ORIGIN}/crm/management?tab=weights`);
    await tabBod.evalJs(`localStorage.setItem("mini-bi-theme", ${JSON.stringify(skin)})`);

    for (const vp of VIEWPORTS) {
      await tabAdmin.setViewport(vp.w, vp.h);
      await tabBod.setViewport(vp.w, vp.h);

      // 1) CRM_ADMIN ?tab=queue
      tabAdmin.clearDiagnostics();
      await tabAdmin.goto(`${BI_ORIGIN}/crm/management?tab=queue`);
      await tabAdmin.waitForFn(
        `Boolean(document.querySelector('[data-testid="crm-pool-search"]')) && Boolean(document.querySelector('[data-testid="crm-pool-view-common"]')) && (document.body?.innerText || "").includes(${JSON.stringify(WEB_LEAD_1_NAME)})`,
        `${skin} ${vp.name} ?tab=queue ready`,
      );
      await new Promise((r) => setTimeout(r, 250));
      const qm = await measureQueueSurface(tabAdmin);
      await tabAdmin.screenshot(
        `queue-${skin}-${vp.tag}.png`,
        `Queue KPI cards and select filters ${vp.name} (${skin})`,
      );

      overflowChecks.push({
        skin,
        viewport: vp.name,
        surface: "/crm/management?tab=queue",
        theme: qm.theme,
        overflowPx: qm.overflowPx,
        scrollWidth: qm.scrollWidth,
        clientWidth: qm.clientWidth,
      });
      layoutMetrics.push({
        skin,
        viewport: vp.name,
        surface: "/crm/management?tab=queue",
        sidebarWidth: qm.sidebarWidth,
        searchWidth: qm.searchMetrics?.width ?? 0,
        placeholderUntruncated: qm.searchMetrics?.placeholderUntruncated ?? false,
        overflowPx: qm.overflowPx,
      });

      const queueOk =
        qm.theme === skin &&
        qm.layout === "sidebar" &&
        qm.overflowPx === 0 &&
        (!vp.expectExpandedSidebar || qm.sidebarWidth >= 220) &&
        (!vp.checkSearchWide ||
          (qm.searchMetrics &&
            qm.searchMetrics.width >= 240 &&
            qm.searchMetrics.placeholderUntruncated)) &&
        qm.poolCards.every((c) => c.present) &&
        qm.legacyPills === 0 &&
        qm.filterPillButtons === 0 &&
        qm.allFilterHeaderButtonsUnclipped === true &&
        qm.bulkBarRendered === false &&
        tabAdmin.pageErrors.length === 0 &&
        tabAdmin.consoleErrors.length === 0 &&
        tabAdmin.responses5xx.length === 0;

      record(
        `Matrix [${skin} / ${vp.name}] ?tab=queue: 0 overflow, sidebar=${qm.sidebarWidth}px, search=${qm.searchMetrics?.width}px`,
        queueOk,
        qm,
      );

      // 2) CRM_ADMIN ?tab=settings (7-col paginated Weights + Tags scroll container)
      tabAdmin.clearDiagnostics();
      await tabAdmin.goto(`${BI_ORIGIN}/crm/management?tab=settings`);
      await tabAdmin.waitForFn(
        `Boolean(document.querySelector('#weights-search')) && document.querySelectorAll('[data-testid^="crm-weight-row-"]').length === 10 && Boolean(document.querySelector('[data-testid="crm-tags-list-scroll"]'))`,
        `${skin} ${vp.name} ?tab=settings weights & tags ready`,
      );
      await tabAdmin.evalJs(
        `document.querySelector('[data-testid="crm-weights-panel"]')?.scrollIntoView({ block: "start" })`,
      );
      await new Promise((r) => setTimeout(r, 250));
      const sm = await measureWeightsSurface(tabAdmin, { includeTags: true });
      await tabAdmin.screenshot(
        `settings-weights-${skin}-${vp.tag}.png`,
        `7-col paginated Weights with Save column ${vp.name} (${skin})`,
      );

      if (vp.tag === "1280") {
        await tabAdmin.evalJs(
          `document.querySelector('[data-testid="crm-tags-list-scroll"]')?.scrollIntoView({ block: "center" })`,
        );
        await new Promise((r) => setTimeout(r, 200));
        await tabAdmin.screenshot(
          `settings-tags-${skin}-1280.png`,
          `Tags max-h-72 scroll container 1280x800 (${skin})`,
        );
      }

      overflowChecks.push({
        skin,
        viewport: vp.name,
        surface: "/crm/management?tab=settings",
        theme: sm.theme,
        overflowPx: sm.overflowPx,
        scrollWidth: sm.scrollWidth,
        clientWidth: sm.clientWidth,
      });
      layoutMetrics.push({
        skin,
        viewport: vp.name,
        surface: "/crm/management?tab=settings",
        sidebarWidth: sm.sidebarWidth,
        searchWidth: sm.searchMetrics?.width ?? 0,
        placeholderUntruncated: sm.searchMetrics?.placeholderUntruncated ?? false,
        overflowPx: sm.overflowPx,
        tableContainerRight: sm.tableContainerRect?.right ?? 0,
        maxSaveButtonRight: sm.maxSaveButtonRight,
        internalOverflowPx: sm.tableContainerRect?.internalOverflowPx ?? 0,
      });

      if (vp.checkDesktopWeights) {
        weightsSaveButtonChecks.push({
          skin,
          viewport: vp.name,
          surface: "admin ?tab=settings",
          sidebarWidth: sm.sidebarWidth,
          innerWidth: sm.innerWidth,
          tableContainerRect: sm.tableContainerRect,
          tableRect: sm.tableRect,
          saveButtonCount: sm.saveButtonCount,
          maxSaveButtonRight: sm.maxSaveButtonRight,
          minSaveButtonWidth: sm.minSaveButtonWidth,
          allButtonsWithinContainer: sm.allButtonsWithinContainer,
          allButtonsWithinViewport: sm.allButtonsWithinViewport,
          clippedButtons: sm.clippedButtons,
        });
      }

      const settingsOk =
        sm.theme === skin &&
        sm.layout === "sidebar" &&
        sm.overflowPx === 0 &&
        (!vp.expectExpandedSidebar || sm.sidebarWidth >= 220) &&
        (!vp.checkSearchWide ||
          (sm.searchMetrics &&
            sm.searchMetrics.width >= 240 &&
            sm.searchMetrics.placeholderUntruncated)) &&
        sm.headerCount === 7 &&
        JSON.stringify(sm.headers) === JSON.stringify(EXPECTED_WEIGHT_HEADERS) &&
        sm.rowCount === 10 &&
        (!vp.checkDesktopWeights ||
          (sm.saveButtonCount === 10 &&
            sm.allButtonsVisible &&
            sm.allButtonsWithinContainer &&
            sm.allButtonsWithinViewport &&
            (sm.tableContainerRect?.internalOverflowPx ?? 0) <= 1)) &&
        sm.tagsScroll?.present === true &&
        sm.tagsScroll?.itemCount >= 10 &&
        sm.tagsScroll?.hasVerticalScroll === true &&
        sm.tagsScroll?.clientHeight <= 290 &&
        tabAdmin.pageErrors.length === 0 &&
        tabAdmin.consoleErrors.length === 0 &&
        tabAdmin.responses5xx.length === 0;

      record(
        `Matrix [${skin} / ${vp.name}] ?tab=settings: 0 overflow, 7-col Weights Save unclipped (maxRight=${sm.maxSaveButtonRight} <= container=${sm.tableContainerRect?.right}), Tags scroll=${sm.tagsScroll?.scrollHeight}/${sm.tagsScroll?.clientHeight}`,
        settingsOk,
        sm,
      );

      // 3) CRM_BOD_VIEWER ?tab=weights (0-PII 7-col paginated Weights)
      tabBod.clearDiagnostics();
      await tabBod.goto(`${BI_ORIGIN}/crm/management?tab=weights`);
      await tabBod.waitForFn(
        `Boolean(document.querySelector('#weights-search')) && document.querySelectorAll('[data-testid^="crm-weight-row-"]').length === 10`,
        `${skin} ${vp.name} BoD ?tab=weights ready`,
      );
      await tabBod.evalJs(
        `document.querySelector('[data-testid="crm-weights-panel"]')?.scrollIntoView({ block: "start" })`,
      );
      await new Promise((r) => setTimeout(r, 250));
      const bm = await measureWeightsSurface(tabBod, { includeTags: false });
      const bodBodyText = await tabBod.evalJs(`document.body?.innerText || ""`);
      const bodDomPiiHits = KNOWN_APPLICANT_PII.filter((s) => bodBodyText.includes(s));

      if (vp.tag === "1280" || vp.tag === "1440") {
        await tabBod.screenshot(
          `bod-weights-${skin}-${vp.tag}.png`,
          `BoD 0-PII 7-col paginated Weights ${vp.name} (${skin})`,
        );
      }

      overflowChecks.push({
        skin,
        viewport: vp.name,
        surface: "/crm/management?tab=weights (BoD)",
        theme: bm.theme,
        overflowPx: bm.overflowPx,
        scrollWidth: bm.scrollWidth,
        clientWidth: bm.clientWidth,
      });
      if (vp.checkDesktopWeights) {
        weightsSaveButtonChecks.push({
          skin,
          viewport: vp.name,
          surface: "bod ?tab=weights",
          sidebarWidth: bm.sidebarWidth,
          innerWidth: bm.innerWidth,
          tableContainerRect: bm.tableContainerRect,
          tableRect: bm.tableRect,
          saveButtonCount: bm.saveButtonCount,
          maxSaveButtonRight: bm.maxSaveButtonRight,
          minSaveButtonWidth: bm.minSaveButtonWidth,
          allButtonsWithinContainer: bm.allButtonsWithinContainer,
          allButtonsWithinViewport: bm.allButtonsWithinViewport,
          clippedButtons: bm.clippedButtons,
        });
      }

      const bodWeightsOk =
        bm.theme === skin &&
        bm.layout === "sidebar" &&
        bm.overflowPx === 0 &&
        (!vp.expectExpandedSidebar || bm.sidebarWidth >= 220) &&
        (!vp.checkSearchWide ||
          (bm.searchMetrics &&
            bm.searchMetrics.width >= 240 &&
            bm.searchMetrics.placeholderUntruncated)) &&
        bm.headerCount === 7 &&
        JSON.stringify(bm.headers) === JSON.stringify(EXPECTED_WEIGHT_HEADERS) &&
        bm.rowCount === 10 &&
        (!vp.checkDesktopWeights ||
          (bm.saveButtonCount === 10 &&
            bm.allButtonsVisible &&
            bm.allButtonsWithinContainer &&
            bm.allButtonsWithinViewport &&
            (bm.tableContainerRect?.internalOverflowPx ?? 0) <= 1)) &&
        bodDomPiiHits.length === 0 &&
        tabBod.allResponses403.length === 0 &&
        tabBod.pageErrors.length === 0 &&
        tabBod.consoleErrors.length === 0 &&
        tabBod.responses5xx.length === 0;

      record(
        `Matrix [${skin} / ${vp.name}] BoD ?tab=weights: 0 overflow, 0 PII, 7-col Save unclipped (maxRight=${bm.maxSaveButtonRight} <= container=${bm.tableContainerRect?.right})`,
        bodWeightsOk,
        { ...bm, bodDomPiiHits },
      );
    }
  }

  // Reset both sessions to 1440x900 hr-partner for Interactive Flows 1–3
  await tabAdmin.setViewport(1440, 900);
  await tabBod.setViewport(1440, 900);
  await tabAdmin.evalJs(`localStorage.setItem("mini-bi-theme", "hr-partner")`);
  await tabBod.evalJs(`localStorage.setItem("mini-bi-theme", "hr-partner")`);

  // =========================================================================
  // FLOW 1: Queue Pool KPI Cards & `<select>` Filters
  // =========================================================================
  await tabAdmin.goto(`${BI_ORIGIN}/crm/management?tab=queue`);
  await tabAdmin.waitForFn(
    `Boolean(document.querySelector('[data-testid="crm-pool-view-common"]')) && (document.body?.innerText || "").includes(${JSON.stringify(WEB_LEAD_1_NAME)})`,
    "Flow 1 queue initial load",
  );

  const flow1Initial = await tabAdmin.evalJs(`(() => {
    const commonBtn = document.querySelector('[data-testid="crm-pool-view-common"]');
    const assignedBtn = document.querySelector('[data-testid="crm-pool-view-assigned"]');
    const stopBtn = document.querySelector('[data-testid="crm-pool-view-stop-care"]');
    const badge = document.querySelector('[data-testid="crm-pool-card-stop-care-proposed-badge"]');
    const body = document.body?.innerText || "";
    return {
      commonPressed: commonBtn?.getAttribute("aria-pressed"),
      assignedPressed: assignedBtn?.getAttribute("aria-pressed"),
      stopPressed: stopBtn?.getAttribute("aria-pressed"),
      commonText: commonBtn?.innerText || "",
      assignedText: assignedBtn?.innerText || "",
      stopText: stopBtn?.innerText || "",
      proposalBadgeText: badge?.innerText?.trim() || "",
      legacyPillCount: document.querySelectorAll('[class*="poolChip"]').length,
      onlyWithPhoneChecked: Boolean(document.querySelector('[data-testid="crm-pool-only-with-phone"]')?.checked),
      hasWeb1: body.includes(${JSON.stringify(WEB_LEAD_1_NAME)}),
      hasOffHrp: body.includes(${JSON.stringify(OFF_HRP_NAME)}),
      hasOffCtv: body.includes(${JSON.stringify(OFF_CTV_NAME)}),
      hasOffVendor: body.includes(${JSON.stringify(OFF_VND_NAME)}),
      hasNoPhoneLeadDefault: body.includes(${JSON.stringify(OFF_NOPHONE_NAME)}),
      resetBtnVisibleInitially: Boolean(document.querySelector('[data-testid="crm-queue-reset-filters-btn"]')),
    };
  })()`);

  // Uncheck Có số điện thoại -> phone-less lead appears; re-check -> hidden again
  await tabAdmin.clickElement(`document.querySelector('[data-testid="crm-pool-only-with-phone"]')`);
  await tabAdmin.waitForFn(
    `(document.body?.innerText || "").includes(${JSON.stringify(OFF_NOPHONE_NAME)})`,
    "Unchecking Có số điện thoại shows phone-less lead",
  );
  await tabAdmin.clickElement(`document.querySelector('[data-testid="crm-pool-only-with-phone"]')`);
  await tabAdmin.waitForFn(
    `!(document.body?.innerText || "").includes(${JSON.stringify(OFF_NOPHONE_NAME)})`,
    "Re-checking Có số điện thoại hides phone-less lead",
  );

  // Set OFFBOARDING + HRP_CTV + min_off_days=5 -> verify enabled & filters to CTV lead
  await tabAdmin.setSelectValue('[data-testid="crm-pool-source-filter"]', "OFFBOARDING");
  await tabAdmin.setSelectValue('[data-testid="crm-pool-origin-filter"]', "HRP_CTV");
  await tabAdmin.setInputValue('[data-testid="crm-pool-min-off-days"]', "5");
  await tabAdmin.waitForFn(
    `(document.body?.innerText || "").includes(${JSON.stringify(OFF_CTV_NAME)}) && !(document.body?.innerText || "").includes(${JSON.stringify(WEB_LEAD_1_NAME)})`,
    "OFFBOARDING + HRP_CTV filter narrows table to CTV lead",
  );
  const flow1Offboarding = await tabAdmin.evalJs(`({
    originValue: document.querySelector('[data-testid="crm-pool-origin-filter"]')?.value || "",
    originDisabled: Boolean(document.querySelector('[data-testid="crm-pool-origin-filter"]')?.disabled),
    minOffValue: document.querySelector('[data-testid="crm-pool-min-off-days"]')?.value || "",
    minOffDisabled: Boolean(document.querySelector('[data-testid="crm-pool-min-off-days"]')?.disabled),
    resetVisible: Boolean(document.querySelector('[data-testid="crm-queue-reset-filters-btn"]')),
  })`);

  // Select WEB_PORTAL -> auto-clears & disables crm-pool-origin-filter + crm-pool-min-off-days
  await tabAdmin.setSelectValue('[data-testid="crm-pool-source-filter"]', "WEB_PORTAL");
  await tabAdmin.waitForFn(
    `(document.body?.innerText || "").includes(${JSON.stringify(WEB_LEAD_1_NAME)}) && !(document.body?.innerText || "").includes(${JSON.stringify(OFF_CTV_NAME)})`,
    "WEB_PORTAL filter narrows table to Web Portal leads",
  );
  const flow1WebPortal = await tabAdmin.evalJs(`({
    sourceValue: document.querySelector('[data-testid="crm-pool-source-filter"]')?.value || "",
    originValue: document.querySelector('[data-testid="crm-pool-origin-filter"]')?.value || "",
    originDisabled: Boolean(document.querySelector('[data-testid="crm-pool-origin-filter"]')?.disabled),
    minOffValue: document.querySelector('[data-testid="crm-pool-min-off-days"]')?.value || "",
    minOffDisabled: Boolean(document.querySelector('[data-testid="crm-pool-min-off-days"]')?.disabled),
    hasWeb1: (document.body?.innerText || "").includes(${JSON.stringify(WEB_LEAD_1_NAME)}),
    hasOffCtv: (document.body?.innerText || "").includes(${JSON.stringify(OFF_CTV_NAME)}),
    resetVisible: Boolean(document.querySelector('[data-testid="crm-queue-reset-filters-btn"]')),
  })`);

  // Click Đặt lại bộ lọc -> resets filters cleanly
  await tabAdmin.clickElement(`document.querySelector('[data-testid="crm-queue-reset-filters-btn"]')`);
  await tabAdmin.waitForFn(
    `document.querySelector('[data-testid="crm-queue-reset-filters-btn"]') === null && (document.body?.innerText || "").includes(${JSON.stringify(OFF_HRP_NAME)}) && (document.body?.innerText || "").includes(${JSON.stringify(WEB_LEAD_1_NAME)})`,
    "Đặt lại bộ lọc resets all filters and restores full COMMON_POOL",
  );
  const flow1AfterReset = await tabAdmin.evalJs(`({
    sourceValue: document.querySelector('[data-testid="crm-pool-source-filter"]')?.value || "",
    originDisabled: Boolean(document.querySelector('[data-testid="crm-pool-origin-filter"]')?.disabled),
    minOffDisabled: Boolean(document.querySelector('[data-testid="crm-pool-min-off-days"]')?.disabled),
    onlyWithPhoneChecked: Boolean(document.querySelector('[data-testid="crm-pool-only-with-phone"]')?.checked),
    resetVisible: Boolean(document.querySelector('[data-testid="crm-queue-reset-filters-btn"]')),
  })`);

  record(
    "Flow 1. Queue 3 Pool KPI cards, orange proposal badge, 0 pill rows, WEB_PORTAL clears & disables offboarding sub-filters, Đặt lại bộ lọc resets cleanly",
    flow1Initial.commonPressed === "true" &&
      flow1Initial.assignedPressed === "false" &&
      flow1Initial.stopPressed === "false" &&
      flow1Initial.proposalBadgeText.includes("2") &&
      flow1Initial.proposalBadgeText.includes("đề xuất ngừng CS") &&
      flow1Initial.legacyPillCount === 0 &&
      flow1Initial.onlyWithPhoneChecked === true &&
      flow1Initial.hasWeb1 === true &&
      flow1Initial.hasOffHrp === true &&
      flow1Initial.hasOffCtv === true &&
      flow1Initial.hasOffVendor === true &&
      flow1Initial.hasNoPhoneLeadDefault === false &&
      flow1Initial.resetBtnVisibleInitially === false &&
      flow1Offboarding.originValue === "HRP_CTV" &&
      flow1Offboarding.originDisabled === false &&
      flow1Offboarding.minOffValue === "5" &&
      flow1Offboarding.minOffDisabled === false &&
      flow1Offboarding.resetVisible === true &&
      flow1WebPortal.sourceValue === "WEB_PORTAL" &&
      flow1WebPortal.originValue === "" &&
      flow1WebPortal.originDisabled === true &&
      flow1WebPortal.minOffValue === "" &&
      flow1WebPortal.minOffDisabled === true &&
      flow1WebPortal.hasWeb1 === true &&
      flow1WebPortal.hasOffCtv === false &&
      flow1WebPortal.resetVisible === true &&
      flow1AfterReset.sourceValue === "" &&
      flow1AfterReset.originDisabled === false &&
      flow1AfterReset.minOffDisabled === false &&
      flow1AfterReset.onlyWithPhoneChecked === true &&
      flow1AfterReset.resetVisible === false,
    { flow1Initial, flow1Offboarding, flow1WebPortal, flow1AfterReset },
  );

  // =========================================================================
  // FLOW 2: Hidden Bulk Bar & `<FormDialog>` Stop-Care (COMMON_POOL, ASSIGNED, STOP_CARE)
  // =========================================================================
  const bulkHiddenInitial = await tabAdmin.evalJs(
    `document.querySelector('[data-testid="crm-queue-bulk-bar"]') === null && document.querySelector('[class*="bulkActionBar"]') === null`,
  );

  // Select 1 row on COMMON_POOL -> bulk bar appears with Bỏ chọn & 0 inline stop-care inputs
  await tabAdmin.clickElement(
    `document.querySelector('input[type="checkbox"][aria-label=${JSON.stringify(`Chọn ${WEB_LEAD_2_NAME}`)}]')`,
  );
  await tabAdmin.waitForFn(
    `Boolean(document.querySelector('[data-testid="crm-queue-bulk-bar"]'))`,
    "Bulk bar appears when 1 row selected on COMMON_POOL",
  );
  const commonBulkAudit = await tabAdmin.evalJs(`(() => {
    const bar = document.querySelector('[data-testid="crm-queue-bulk-bar"]');
    return {
      present: Boolean(bar),
      hasClearBtn: Boolean(bar?.querySelector('[data-testid="crm-bulk-clear-selection-btn"]')),
      clearBtnText: bar?.querySelector('[data-testid="crm-bulk-clear-selection-btn"]')?.innerText?.trim() || "",
      hasMoveStopCareBtn: Boolean(bar?.querySelector('[data-testid="crm-pool-move-stop-care-btn"]')),
      inlineStopCareReasonCount: bar?.querySelectorAll('[data-testid="crm-pool-stop-care-reason"], [data-testid="crm-assigned-stop-care-reason"]').length || 0,
      inlineStopCareNoteCount: bar?.querySelectorAll('[data-testid="crm-pool-stop-care-note"], [data-testid="crm-assigned-stop-care-note"], textarea, input[type="text"]').length || 0,
    };
  })()`);

  // Click Bỏ chọn -> bulk bar disappears
  await tabAdmin.clickElement(`document.querySelector('[data-testid="crm-bulk-clear-selection-btn"]')`);
  await tabAdmin.waitForFn(
    `document.querySelector('[data-testid="crm-queue-bulk-bar"]') === null`,
    "Bỏ chọn hides bulk bar",
  );

  // Re-select WEB_LEAD_2_NAME -> click crm-pool-move-stop-care-btn -> open FormDialog & submit
  await tabAdmin.clickElement(
    `document.querySelector('input[type="checkbox"][aria-label=${JSON.stringify(`Chọn ${WEB_LEAD_2_NAME}`)}]')`,
  );
  await tabAdmin.waitForFn(
    `Boolean(document.querySelector('[data-testid="crm-pool-move-stop-care-btn"]'))`,
    "crm-pool-move-stop-care-btn ready",
  );
  await tabAdmin.clickElement(`document.querySelector('[data-testid="crm-pool-move-stop-care-btn"]')`);
  await tabAdmin.waitForFn(
    `Boolean(document.querySelector('[data-testid="crm-stop-care-dialog"]'))`,
    "crm-stop-care-dialog opened from COMMON_POOL",
  );

  const MODAL_NOTE = "Ứng viên xác nhận chuyển hướng tự tìm việc (E2E modal)";
  await tabAdmin.setSelectValue('[data-testid="crm-pool-stop-care-reason"]', "NO_LONGER_INTERESTED");
  await tabAdmin.setInputValue('[data-testid="crm-pool-stop-care-note"]', MODAL_NOTE);
  await tabAdmin.screenshot(
    "flow2-stop-care-dialog-1440.png",
    "Stop-Care FormDialog confirmation modal from Common Pool",
  );

  await tabAdmin.clickElement(`document.querySelector('[data-testid="crm-stop-care-confirm-btn"]')`);
  await tabAdmin.waitForFn(
    `document.querySelector('[data-testid="crm-stop-care-dialog"]') === null && !(document.body?.innerText || "").includes(${JSON.stringify(WEB_LEAD_2_NAME)})`,
    "Submitting Stop-Care FormDialog moves row out of COMMON_POOL and closes dialog",
  );
  const { rows: [web2DbAfter] } = await pool.query(
    `select queue_state, archived_to_stop_care, stop_care_reason_code, stop_care_note
       from public.crm_care_cycles where care_cycle_id = $1::uuid`,
    [web2Cycle.care_cycle_id],
  );

  // Switch to ASSIGNED sub-view
  await tabAdmin.clickElement(`document.querySelector('[data-testid="crm-pool-view-assigned"]')`);
  await tabAdmin.waitForFn(
    `(document.body?.innerText || "").includes(${JSON.stringify(ASSIGNED_PROP_1_NAME)}) && (document.body?.innerText || "").includes(${JSON.stringify(ASSIGNED_NORMAL_NAME)})`,
    "ASSIGNED pool loaded",
  );
  const assignedBulkHiddenInitially = await tabAdmin.evalJs(
    `document.querySelector('[data-testid="crm-queue-bulk-bar"]') === null`,
  );

  // Select non-proposed row -> crm-assigned-reject-stop-care-btn MUST BE HIDDEN
  await tabAdmin.clickElement(
    `document.querySelector('input[type="checkbox"][aria-label=${JSON.stringify(`Chọn ${ASSIGNED_NORMAL_NAME}`)}]')`,
  );
  await tabAdmin.waitForFn(
    `Boolean(document.querySelector('[data-testid="crm-queue-bulk-bar"]'))`,
    "Bulk bar visible on ASSIGNED after selecting non-proposed row",
  );
  const rejectHiddenForNonProposed = await tabAdmin.evalJs(
    `document.querySelector('[data-testid="crm-assigned-reject-stop-care-btn"]') === null && Boolean(document.querySelector('[data-testid="crm-assigned-approve-stop-care-btn"]'))`,
  );
  await tabAdmin.clickElement(`document.querySelector('[data-testid="crm-bulk-clear-selection-btn"]')`);
  await tabAdmin.waitForFn(
    `document.querySelector('[data-testid="crm-queue-bulk-bar"]') === null`,
    "Cleared non-proposed row selection",
  );

  // Select proposed row (leadProp1) -> crm-assigned-reject-stop-care-btn MUST BE SHOWN
  await tabAdmin.clickElement(
    `document.querySelector('input[type="checkbox"][aria-label=${JSON.stringify(`Chọn ${ASSIGNED_PROP_1_NAME}`)}]')`,
  );
  await tabAdmin.waitForFn(
    `Boolean(document.querySelector('[data-testid="crm-assigned-reject-stop-care-btn"]'))`,
    "crm-assigned-reject-stop-care-btn visible when proposed row is selected",
  );
  const rejectShownForProposed = await tabAdmin.evalJs(
    `Boolean(document.querySelector('[data-testid="crm-assigned-reject-stop-care-btn"]'))`,
  );

  // Approve via crm-stop-care-dialog with default BLANK reason & note -> preserves agent's proposed reason & note!
  await tabAdmin.clickElement(`document.querySelector('[data-testid="crm-assigned-approve-stop-care-btn"]')`);
  await tabAdmin.waitForFn(
    `Boolean(document.querySelector('[data-testid="crm-stop-care-dialog"]')) && Boolean(document.querySelector('[data-testid="crm-assigned-stop-care-reason"]'))`,
    "ASSIGNED Stop-Care FormDialog opened",
  );
  const assignedDialogDefaults = await tabAdmin.evalJs(`({
    reasonValue: document.querySelector('[data-testid="crm-assigned-stop-care-reason"]')?.value ?? "MISSING",
    noteValue: document.querySelector('[data-testid="crm-assigned-stop-care-note"]')?.value ?? "MISSING",
  })`);
  await tabAdmin.clickElement(`document.querySelector('[data-testid="crm-stop-care-confirm-btn"]')`);
  await tabAdmin.waitForFn(
    `document.querySelector('[data-testid="crm-stop-care-dialog"]') === null && !(document.body?.innerText || "").includes(${JSON.stringify(ASSIGNED_PROP_1_NAME)})`,
    "Approved proposed ASSIGNED row moved to STOP_CARE",
  );
  const { rows: [prop1DbAfter] } = await pool.query(
    `select queue_state, archived_to_stop_care, stop_care_reason_code, stop_care_note
       from public.crm_care_cycles where care_cycle_id = $1::uuid`,
    [leadProp1.care_cycle_id],
  );

  // Switch to STOP_CARE sub-view & restore leadStop1 via crm-stop-care-bulk-restore-btn
  await tabAdmin.clickElement(`document.querySelector('[data-testid="crm-pool-view-stop-care"]')`);
  await tabAdmin.waitForFn(
    `(document.body?.innerText || "").includes(${JSON.stringify(STOP_CARE_1_NAME)}) && (document.body?.innerText || "").includes(${JSON.stringify(ASSIGNED_PROP_1_NAME)}) && (document.body?.innerText || "").includes(${JSON.stringify(WEB_LEAD_2_NAME)})`,
    "STOP_CARE pool displays newly archived & existing stop-care rows",
  );
  await tabAdmin.clickElement(
    `document.querySelector('input[type="checkbox"][aria-label=${JSON.stringify(`Chọn ${STOP_CARE_1_NAME}`)}]')`,
  );
  await tabAdmin.waitForFn(
    `Boolean(document.querySelector('[data-testid="crm-stop-care-bulk-restore-btn"]'))`,
    "crm-stop-care-bulk-restore-btn visible on STOP_CARE bulk bar",
  );
  await tabAdmin.clickElement(`document.querySelector('[data-testid="crm-stop-care-bulk-restore-btn"]')`);
  await tabAdmin.waitForFn(
    `!(document.body?.innerText || "").includes(${JSON.stringify(STOP_CARE_1_NAME)}) && document.querySelector('[data-testid="crm-queue-bulk-bar"]') === null`,
    "Bulk restore moved row out of STOP_CARE",
  );
  const { rows: [stop1DbAfter] } = await pool.query(
    `select queue_state, archived_to_stop_care from public.crm_care_cycles where care_cycle_id = $1::uuid`,
    [leadStop1.care_cycle_id],
  );

  record(
    "Flow 2. Hidden bulk bar, Bỏ chọn, FormDialog Stop-Care (COMMON_POOL + ASSIGNED blank-reason passthrough + conditional reject btn) & STOP_CARE bulk restore",
    bulkHiddenInitial &&
      commonBulkAudit.present &&
      commonBulkAudit.hasClearBtn &&
      commonBulkAudit.clearBtnText === "Bỏ chọn" &&
      commonBulkAudit.hasMoveStopCareBtn &&
      commonBulkAudit.inlineStopCareReasonCount === 0 &&
      commonBulkAudit.inlineStopCareNoteCount === 0 &&
      web2DbAfter?.queue_state === "CLOSED" &&
      web2DbAfter?.archived_to_stop_care === true &&
      web2DbAfter?.stop_care_reason_code === "NO_LONGER_INTERESTED" &&
      web2DbAfter?.stop_care_note === MODAL_NOTE &&
      assignedBulkHiddenInitially &&
      rejectHiddenForNonProposed &&
      rejectShownForProposed &&
      assignedDialogDefaults.reasonValue === "" &&
      assignedDialogDefaults.noteValue === "" &&
      prop1DbAfter?.queue_state === "CLOSED" &&
      prop1DbAfter?.archived_to_stop_care === true &&
      prop1DbAfter?.stop_care_reason_code === ASSIGNED_PROP_1_REASON &&
      prop1DbAfter?.stop_care_note === ASSIGNED_PROP_1_NOTE &&
      stop1DbAfter?.queue_state === "QUEUED" &&
      stop1DbAfter?.archived_to_stop_care === false,
    {
      bulkHiddenInitial,
      commonBulkAudit,
      web2DbAfter,
      assignedBulkHiddenInitially,
      rejectHiddenForNonProposed,
      rejectShownForProposed,
      assignedDialogDefaults,
      prop1DbAfter,
      stop1DbAfter,
    },
  );

  // =========================================================================
  // FLOW 3: 7-Col Paginated Weights (`?tab=settings`) & BoD 0-PII (`?tab=weights`)
  // =========================================================================
  await tabAdmin.goto(`${BI_ORIGIN}/crm/management?tab=settings`);
  await tabAdmin.waitForFn(
    `document.querySelectorAll('[data-testid^="crm-weight-row-"]').length === 10`,
    "Flow 3 ?tab=settings Weights page 1 loaded with 10 rows",
  );

  const page1Snapshot = await tabAdmin.evalJs(`(() => {
    const panel = document.querySelector('[data-testid="crm-weights-panel"]');
    const headers = Array.from(panel.querySelectorAll("thead th")).map((th) =>
      (th.textContent || "").replace(/\\s+/g, " ").trim(),
    );
    const rowIds = Array.from(panel.querySelectorAll('[data-testid^="crm-weight-row-"]')).map((tr) =>
      tr.getAttribute("data-testid").replace("crm-weight-row-", ""),
    );
    const pagerText = panel.querySelector('nav[aria-label="Phân trang trọng số chia Lead"]')?.parentElement?.querySelector("p")?.innerText?.trim() || "";
    const deptOptions = Array.from(panel.querySelectorAll('[data-testid="crm-weights-dept-filter"] option')).map((o) => ({
      value: o.value,
      label: o.textContent.trim(),
    }));
    return { headers, rowIds, pagerText, deptOptions };
  })()`);

  // Go to page 2 via OffsetPager
  await tabAdmin.clickElement(`(() => {
    const nav = document.querySelector('nav[aria-label="Phân trang trọng số chia Lead"]');
    return Array.from(nav?.querySelectorAll("button") || []).find((b) => b.innerText.includes("Trang sau")) || null;
  })()`);
  await tabAdmin.waitForFn(
    `(document.querySelector('nav[aria-label="Phân trang trọng số chia Lead"]')?.parentElement?.querySelector("p")?.innerText || "").includes("Trang 2 / 2")`,
    "Weights paged to page 2",
  );
  const page2Snapshot = await tabAdmin.evalJs(`(() => {
    const panel = document.querySelector('[data-testid="crm-weights-panel"]');
    const rowIds = Array.from(panel.querySelectorAll('[data-testid^="crm-weight-row-"]')).map((tr) =>
      tr.getAttribute("data-testid").replace("crm-weight-row-", ""),
    );
    const pagerText = panel.querySelector('nav[aria-label="Phân trang trọng số chia Lead"]')?.parentElement?.querySelector("p")?.innerText?.trim() || "";
    return { rowIds, pagerText };
  })()`);

  // While on page 2, filter by department ("Phòng Tuyển dụng") -> resets to page 1!
  const recruitDeptLabel = deptNameByKey.RECRUITMENT;
  await tabAdmin.setSelectValue('[data-testid="crm-weights-dept-filter"]', recruitDeptLabel);
  await tabAdmin.waitForFn(
    `(document.querySelector('nav[aria-label="Phân trang trọng số chia Lead"]')?.parentElement?.querySelector("p")?.innerText || "").includes("Trang 1 / 1")`,
    "Department filter resets pager to page 1",
  );
  const afterDeptFilter = await tabAdmin.evalJs(`(() => {
    const panel = document.querySelector('[data-testid="crm-weights-panel"]');
    const rows = Array.from(panel.querySelectorAll('[data-testid^="crm-weight-row-"]')).map((r) => r.innerText);
    const pagerText = panel.querySelector('nav[aria-label="Phân trang trọng số chia Lead"]')?.parentElement?.querySelector("p")?.innerText?.trim() || "";
    return { count: rows.length, allMatchDept: rows.every((t) => t.includes(${JSON.stringify(recruitDeptLabel)})), pagerText };
  })()`);

  // Test "__UNASSIGNED__" ("Chưa gắn phòng ban") filter
  await tabAdmin.setSelectValue('[data-testid="crm-weights-dept-filter"]', "__UNASSIGNED__");
  await tabAdmin.waitForFn(
    `document.querySelectorAll('[data-testid^="crm-weight-row-"]').length === ${seededUnassignedCount}`,
    "Unassigned department filter shows unassigned staff",
  );
  const afterUnassignedFilter = await tabAdmin.evalJs(`(() => {
    const panel = document.querySelector('[data-testid="crm-weights-panel"]');
    const rows = Array.from(panel.querySelectorAll('[data-testid^="crm-weight-row-"]')).map((r) => r.innerText);
    return {
      count: rows.length,
      allShowUnassigned: rows.every((t) => t.includes("Chưa gắn phòng ban")),
      hasDedicatedUnassigned: rows.some((t) => t.includes(${JSON.stringify(unassignedStaff.displayName)})),
    };
  })()`);

  // Reset dept filter, navigate to page 2, then toggle crm-weights-only-enabled-filter -> resets to page 1!
  await tabAdmin.setSelectValue('[data-testid="crm-weights-dept-filter"]', "");
  await tabAdmin.waitForFn(
    `document.querySelectorAll('[data-testid^="crm-weight-row-"]').length === 10`,
    "Dept filter cleared",
  );
  await tabAdmin.clickElement(`(() => {
    const nav = document.querySelector('nav[aria-label="Phân trang trọng số chia Lead"]');
    return Array.from(nav?.querySelectorAll("button") || []).find((b) => b.innerText.includes("Trang sau")) || null;
  })()`);
  await tabAdmin.waitForFn(
    `(document.querySelector('nav[aria-label="Phân trang trọng số chia Lead"]')?.parentElement?.querySelector("p")?.innerText || "").includes("Trang 2 / 2")`,
    "Back on page 2 before onlyEnabled toggle",
  );
  await tabAdmin.clickElement(`document.querySelector('[data-testid="crm-weights-only-enabled-filter"]')`);
  await tabAdmin.waitForFn(
    `(document.querySelector('nav[aria-label="Phân trang trọng số chia Lead"]')?.parentElement?.querySelector("p")?.innerText || "").startsWith("Trang 1 /")`,
    "onlyEnabled toggle resets to page 1",
  );
  const afterEnabledFilter = await tabAdmin.evalJs(`(() => {
    const panel = document.querySelector('[data-testid="crm-weights-panel"]');
    const cbs = Array.from(panel.querySelectorAll('[data-testid^="crm-weight-enabled-"]'));
    const pagerText = panel.querySelector('nav[aria-label="Phân trang trọng số chia Lead"]')?.parentElement?.querySelector("p")?.innerText?.trim() || "";
    return {
      visibleCount: cbs.length,
      allChecked: cbs.length > 0 && cbs.every((c) => c.checked),
      pagerText,
    };
  })()`);

  // Uncheck onlyEnabled, go to page 2 again, then search in #weights-search -> resets to page 1!
  await tabAdmin.clickElement(`document.querySelector('[data-testid="crm-weights-only-enabled-filter"]')`);
  await tabAdmin.clickElement(`(() => {
    const nav = document.querySelector('nav[aria-label="Phân trang trọng số chia Lead"]');
    return Array.from(nav?.querySelectorAll("button") || []).find((b) => b.innerText.includes("Trang sau")) || null;
  })()`);
  await tabAdmin.waitForFn(
    `(document.querySelector('nav[aria-label="Phân trang trọng số chia Lead"]')?.parentElement?.querySelector("p")?.innerText || "").includes("Trang 2 / 2")`,
    "On page 2 before #weights-search filter",
  );
  await tabAdmin.setInputValue("#weights-search", unassignedStaff.empCode);
  await tabAdmin.waitForFn(
    `document.querySelectorAll('[data-testid^="crm-weight-row-"]').length === 1 && (document.querySelector('nav[aria-label="Phân trang trọng số chia Lead"]')?.parentElement?.querySelector("p")?.innerText || "").includes("Trang 1 / 1")`,
    "#weights-search filters to matching staff & resets to page 1",
  );
  const afterSearchFilter = await tabAdmin.evalJs(`({
    rowCount: document.querySelectorAll('[data-testid^="crm-weight-row-"]').length,
    rowText: document.querySelector('[data-testid^="crm-weight-row-"]')?.innerText || "",
    pagerText: document.querySelector('nav[aria-label="Phân trang trọng số chia Lead"]')?.parentElement?.querySelector("p")?.innerText?.trim() || "",
  })`);

  // Clear search -> dirty Save button toggle + persist on save!
  await tabAdmin.setInputValue("#weights-search", "");
  await tabAdmin.waitForFn(
    `document.querySelectorAll('[data-testid^="crm-weight-row-"]').length === 10`,
    "Search cleared back to 10 rows",
  );
  const targetWeightUserId = page1Snapshot.rowIds[0];
  const beforeDirty = await tabAdmin.evalJs(`(() => {
    const btn = document.querySelector('[data-testid="crm-weight-save-${targetWeightUserId}"]');
    const inp = document.querySelector('[data-testid="crm-weight-input-${targetWeightUserId}"]');
    return {
      initialValue: inp?.value || "",
      dataDirty: btn?.getAttribute("data-dirty"),
      hasBgPrimary: (btn?.className || "").includes("bg-primary"),
    };
  })()`);

  const NEXT_WEIGHT = beforeDirty.initialValue === "2.75" ? "3.25" : "2.75";
  await tabAdmin.setInputValue(`[data-testid="crm-weight-input-${targetWeightUserId}"]`, NEXT_WEIGHT);
  await tabAdmin.waitForFn(
    `document.querySelector('[data-testid="crm-weight-save-${targetWeightUserId}"]')?.getAttribute("data-dirty") === "true"`,
    "Editing weight toggles Save button to dirty/primary",
  );
  const whileDirty = await tabAdmin.evalJs(`(() => {
    const btn = document.querySelector('[data-testid="crm-weight-save-${targetWeightUserId}"]');
    return {
      dataDirty: btn?.getAttribute("data-dirty"),
      hasBgPrimary: (btn?.className || "").includes("bg-primary"),
    };
  })()`);

  await tabAdmin.clickElement(`document.querySelector('[data-testid="crm-weight-save-${targetWeightUserId}"]')`);
  await tabAdmin.waitForText("Đã lưu trọng số chia Lead cho");
  await tabAdmin.waitForFn(
    `document.querySelector('[data-testid="crm-weight-save-${targetWeightUserId}"]')?.getAttribute("data-dirty") === "false"`,
    "Save button returns to clean state after saving",
  );
  await tabAdmin.reload();
  await tabAdmin.waitForFn(
    `document.querySelector('[data-testid="crm-weight-input-${targetWeightUserId}"]')?.value === ${JSON.stringify(NEXT_WEIGHT)}`,
    "Saved weight persisted across page reload",
  );
  const { rows: [savedWeightDb] } = await pool.query(
    "select allocation_weight::text from public.crm_agent_dispatch_weights where app_user_id = $1::uuid",
    [targetWeightUserId],
  );

  // Verify BoD ?tab=weights interactive pagination + strict 0-PII across DOM & ALL captured JSON responses
  await tabBod.goto(`${BI_ORIGIN}/crm/management?tab=weights`);
  await tabBod.waitForFn(
    `document.querySelectorAll('[data-testid^="crm-weight-row-"]').length === 10`,
    "BoD ?tab=weights page 1 loaded",
  );
  await tabBod.clickElement(`(() => {
    const nav = document.querySelector('nav[aria-label="Phân trang trọng số chia Lead"]');
    return Array.from(nav?.querySelectorAll("button") || []).find((b) => b.innerText.includes("Trang sau")) || null;
  })()`);
  await tabBod.waitForFn(
    `(document.querySelector('nav[aria-label="Phân trang trọng số chia Lead"]')?.parentElement?.querySelector("p")?.innerText || "").includes("Trang 2 / 2")`,
    "BoD ?tab=weights paged to page 2",
  );
  const bodPage2Count = await tabBod.evalJs(
    `document.querySelectorAll('[data-testid^="crm-weight-row-"]').length`,
  );
  const bodFinalDomText = await tabBod.evalJs(`document.body?.innerText || ""`);
  const bodAllCapturedJson = tabBod.capturedJsonResponses.map((r) => r.raw).join("\n");
  const bodPiiLeaks = KNOWN_APPLICANT_PII.filter(
    (s) => bodFinalDomText.includes(s) || bodAllCapturedJson.includes(s),
  );

  const page2Disjoint = page2Snapshot.rowIds.every((id) => !page1Snapshot.rowIds.includes(id));

  record(
    "Flow 3. 7-col paginated Weights (10 rows p1 -> p2, dept/unassigned/onlyEnabled/search reset to p1, dirty Save primary toggle & DB persist) + BoD 0-PII ?tab=weights",
    page1Snapshot.headers.length === 7 &&
      JSON.stringify(page1Snapshot.headers) === JSON.stringify(EXPECTED_WEIGHT_HEADERS) &&
      page1Snapshot.rowIds.length === 10 &&
      page1Snapshot.pagerText.includes(`Trang 1 / 2 · ${seededWeightsCount} kết quả`) &&
      page1Snapshot.deptOptions.some((o) => o.value === "__UNASSIGNED__" && o.label === "Chưa gắn phòng ban") &&
      page2Snapshot.rowIds.length === seededWeightsCount - 10 &&
      page2Disjoint &&
      afterDeptFilter.count === 5 &&
      afterDeptFilter.allMatchDept &&
      afterDeptFilter.pagerText.includes("Trang 1 / 1") &&
      afterUnassignedFilter.count === seededUnassignedCount &&
      afterUnassignedFilter.allShowUnassigned &&
      afterUnassignedFilter.hasDedicatedUnassigned &&
      afterEnabledFilter.allChecked &&
      afterEnabledFilter.pagerText.includes(`${seededEnabledCount} kết quả`) &&
      afterSearchFilter.rowCount === 1 &&
      afterSearchFilter.rowText.includes(unassignedStaff.displayName) &&
      beforeDirty.dataDirty === "false" &&
      beforeDirty.hasBgPrimary === false &&
      whileDirty.dataDirty === "true" &&
      whileDirty.hasBgPrimary === true &&
      Number(savedWeightDb?.allocation_weight) === Number(NEXT_WEIGHT) &&
      bodPage2Count === seededWeightsCount - 10 &&
      bodPiiLeaks.length === 0 &&
      tabBod.allResponses403.length === 0,
    {
      seededWeightsCount,
      page1Count: page1Snapshot.rowIds.length,
      page2Count: page2Snapshot.rowIds.length,
      page2Disjoint,
      deptOptions: page1Snapshot.deptOptions,
      afterDeptFilter,
      afterUnassignedFilter,
      afterEnabledFilter,
      afterSearchFilter,
      beforeDirty,
      whileDirty,
      savedWeightDb,
      bodPage2Count,
      bodPiiLeaks,
    },
  );

  // =========================================================================
  // FLOW 4: Global Telemetry Gate Across ALL Sessions
  // =========================================================================
  const finalTelemetry = collectTelemetry();
  record(
    "Flow 4. Global telemetry gate (page_error_count === 0, console_error_count === 0, http_5xx_count === 0, bod_http_403_count === 0)",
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
  console.log("\n=== CRM V1 MANAGEMENT UX E2E SUMMARY ===");
  console.log(`SUMMARY_JSON=${summaryPath}`);
  console.log(`PASSED_CASES=${summary.passed_cases}/${summary.total_cases}`);
  console.log(`MAX_OVERFLOW_PX=${summary.max_overflow_px}`);
  console.log(`ALL_WEIGHTS_SAVE_BUTTONS_UNCLIPPED=${summary.all_weights_save_buttons_unclipped}`);
  console.log(
    `TELEMETRY=page_errors:${summary.telemetry.page_error_count} console_errors:${summary.telemetry.console_error_count} http_5xx:${summary.telemetry.http_5xx_count} bod_403:${summary.telemetry.bod_http_403_count}`,
  );
  for (const s of summary.screenshots) {
    console.log(`Screenshot: ${s.path} | ${s.caption}`);
  }
}
