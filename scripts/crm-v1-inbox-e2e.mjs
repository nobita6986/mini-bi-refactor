/**
 * CRM V1 Phase 3 (Omnichannel Inbox) — Self-Contained Real PG18 + Next.js + Headless Chrome CDP E2E Suite.
 *
 * Flows verified:
 *   1. Webhook challenge & signed ingestion (`POST /api/webhooks/zalo-oa` with X-ZEvent-Signature,
 *      `GET/POST /api/webhooks/facebook` with X-Hub-Signature-256), Bot n8n echo vs Customer bubble,
 *      Manager `/crm/inbox` (4 buckets, SLA > 10m badge & filter, 0-phone direct assign to Agent).
 *   2. Agent `/crm/inbox` (2 tabs: `Hội thoại của tôi` & `Kho chờ tự nhận`), strict phone redaction
 *      (`09****...`) on unassigned queued conversation in DOM + JSON, `/ Mẫu câu dự án` Quick Replies
 *      from active `recruitment_project_briefs`, outbound mock send (`OUTBOUND_AGENT` bubble),
 *      customer reply auto phone extraction & linkage, and Col 3 Tier 1 CCCD 12-digit Convert.
 *   3. `/crm/leads` `CrmLeadDrawer` ZNS Invite CTA for phone-only lead (`Gửi lời mời tư vấn Zalo OA (ZNS)`).
 *   4. `CRM_BOD_VIEWER` redirect `/crm/inbox` -> `/crm/management?tab=analytics` with 0-PII
 *      `Hiệu suất Đa kênh (0-PII)` KPI strip + HTTP 403 on inbox endpoints;
 *      `CRM_ADMIN` `/crm/management?tab=settings` `Kết nối Kênh Zalo OA & Fanpage` (0 secret leaks) +
 *      `POST /api/cron/crm-channel-tokens` (Bearer `CRON_SECRET`) -> 200 `{ ok: true }`.
 *   5. Both skins (`hr-partner` & `hrpartner-glass`) × Both viewports (`1440x900` & `390x844`) across
 *      `/crm/inbox` (including mobile List / Chat / Profile panes), `/crm/leads`, `/crm/management`:
 *      `overflowPx === 0`, `page_error_count === 0`, `console_error_count === 0`, `http_5xx_count === 0`.
 */
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash, createHmac, createSign, generateKeyPairSync } from "node:crypto";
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
const DEFAULT_EVIDENCE_DIR = path.join(os.tmpdir(), "crm-v1-inbox-e2e-evidence");
const EVIDENCE_DIR = process.env.CRM_INBOX_E2E_EVIDENCE_DIR || DEFAULT_EVIDENCE_DIR;

function resolveChromePath() {
  const candidates = [
    process.env.CRM_INBOX_E2E_CHROME_PATH,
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

// Deterministic test secrets for ephemeral local server only (never real production keys)
const TEST_TOKEN_ENCRYPTION_KEY =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const TEST_ZALO_OA_SECRET = "e2e-zalo-oa-secret-key-2026";
const TEST_META_APP_SECRET = "e2e-meta-app-secret-2026";
const TEST_META_VERIFY_TOKEN = "e2e-meta-verify-token-2026";
const TEST_CRON_SECRET = "e2e-cron-secret-2026";

const ZALO_EXT_ID = "oa_e2e_hrp_001";
const ZALO_APP_ID = "zalo_app_e2e_001";
const ZALO_BOT_APP_ID = "zalo_bot_n8n_001";
const FB_EXT_ID = "fb_page_e2e_001";
const FB_APP_ID = "fb_app_e2e_001";
const FB_BOT_APP_ID = "fb_bot_n8n_001";

const SECRET_ZALO_AT = "SECRET_ZALO_ACCESS_TOKEN_E2E_991";
const SECRET_ZALO_RT = "SECRET_ZALO_REFRESH_TOKEN_E2E_992";
const SECRET_FB_AT = "SECRET_FB_PAGE_ACCESS_TOKEN_E2E_993";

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
const nextUuid = () => `e3e00000-0000-4000-8000-${String(seq++).padStart(12, "0")}`;
const nextIdem = (prefix = "inbe2e") => `${prefix}_${String(seq++).padStart(6, "0")}_1234567890`;
const sha256 = (text) => createHash("sha256").update(text, "utf8").digest("hex");

function signZaloPayload(payloadObj, secretKey = TEST_ZALO_OA_SECRET) {
  const rawBody = JSON.stringify(payloadObj);
  const appId = String(payloadObj.app_id ?? "");
  const timestamp = String(payloadObj.timestamp ?? "");
  const mac = createHash("sha256")
    .update(`${appId}${rawBody}${timestamp}${secretKey}`, "utf8")
    .digest("hex");
  return { rawBody, signature: `mac=${mac}` };
}

function signMetaPayload(payloadObj, appSecret = TEST_META_APP_SECRET) {
  const rawBody = JSON.stringify(payloadObj);
  const sig = createHmac("sha256", appSecret).update(rawBody, "utf8").digest("hex");
  return { rawBody, signature: `sha256=${sig}` };
}

// RSA JWT issuer for local Supabase Auth mock
const { publicKey: jwtPublicKey, privateKey: jwtPrivateKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
});
const jwtPublicJwk = {
  ...jwtPublicKey.export({ format: "jwk" }),
  kid: "crm-inbox-e2e-kid-1",
  alg: "RS256",
  use: "sig",
};

function makeJwt(sub, sessionId) {
  const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url");
  const signingInput =
    b64({ alg: "RS256", typ: "JWT", kid: "crm-inbox-e2e-kid-1" }) +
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

  tmpDir = mkdtempSync(path.join(os.tmpdir(), "crm-inbox-e2e-pg18-"));
  pgData = path.join(tmpDir, "data");
  pgLog = path.join(tmpDir, "postgres.log");
  chromeProfileDir = mkdtempSync(path.join(os.tmpdir(), "crm-inbox-e2e-cdp-"));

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
    loadConfig: async () => ({ databaseUrl: dbUrl, projectRef: "crminboxe2e", usesPooler: false }),
    createClient: (url) => new Client({ connectionString: url }),
    log: () => {},
    errorLog: (m) => console.error(m),
  });
  record("0a. PG18 started & all 314+ migrations applied", applyRes.appliedCount >= 314, {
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

  // Introspect all public.* functions from pg_proc for live PostgREST RPC shim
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
  // Seed baseline actors, org data, recruitment brief (Quick Replies), glass skin & ZNS lead
  // =========================================================================
  const OWNER = {
    auth: "e3e10000-0000-4000-8000-000000000001",
    app: "e3e10000-0000-4000-8000-000000000002",
    session: "e3e10000-0000-4000-8000-000000000003",
    email: "owner.inboxe2e@hrpartner.vn",
    displayName: "Owner Inbox E2E",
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
     select g.group_id, $1::uuid, 'ADMIN_ASSIGNMENT', 'Seed Inbox E2E full admin'
       from public.authz_user_groups g where g.code = 'SYSTEM_ADMIN'`,
    [OWNER.app],
  );

  const { rows: depts } = await pool.query(
    "select department_id::text, system_key from public.organization_departments where system_key is not null",
  );
  const deptByKey = Object.fromEntries(depts.map((d) => [d.system_key, d.department_id]));

  async function seedUser(prefix, displayName, { withPerson = false } = {}) {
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
      const empCode = `HRP${String(9800 + seq).padStart(4, "0")}`;
      await pool.query(
        `insert into public.organization_persons (person_id, employee_code, full_name, status, version)
         values ($1::uuid, $2, $3, 'ACTIVE', 1)`,
        [personId, empCode, displayName],
      );
      await pool.query(
        `insert into public.organization_account_person_links (app_user_id, person_id, started_at, source_kind, reason)
         values ($1::uuid, $2::uuid, '2026-01-01T00:00:00Z', 'ADMIN_MUTATION', 'Seed Inbox E2E person link')`,
        [app, personId],
      );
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
        "uuid",
        "uuid",
        "text",
        "text",
        "text",
        "uuid",
        "uuid",
        "text[]",
        "jsonb",
        "text",
        "uuid",
        "text",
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
      "insert into public.administrative_provinces (province_id, province_code, display_name) values ($1::uuid, 'INB_BN', 'Bắc Ninh')",
      [provinceId],
    );
    await pool.query(
      "insert into public.industrial_parks (industrial_park_id, industrial_park_code, province_id, display_name, active) values ($1::uuid, 'INB_QV', $2::uuid, 'KCN Quế Võ', true)",
      [parkId, provinceId],
    );
  }

  await pool.query(
    `insert into public.direct_entry_projects (project_id, display_name, location_address, active)
     values ('PROJ_INBOX_FOX', 'Dự án Foxconn Bắc Ninh', 'Cổng số 2, KCN Quế Võ, Bắc Ninh', true),
            ('PROJ_INBOX_GOER', 'Dự án Goertek Quế Võ', 'Cổng chính KCN Nam Sơn', true)`,
  );
  await pool.query(
    `insert into public.direct_entry_labor_types (labor_type_key, display_name, reporting_key, sort_order, active)
     values ('CHINH_THUC', 'Chính thức', 'chinh_thuc', 10, true)
     on conflict (labor_type_key) do update set active = true`,
  );

  const teamId = nextUuid();
  const recQldaId = nextUuid();
  const pmActor = await seedUser("qlda.inbox.pm", "QLDA Inbox PM", { withPerson: true });
  await pool.query(
    "insert into public.teams (team_id, code, display_name, active) values ($1::uuid, 'INB_TEAM', 'Đội Tuyển dụng Inbox E2E', true)",
    [teamId],
  );
  await pool.query(
    "insert into public.recruiters (recruiter_id, display_name, active) values ($1::uuid, 'QLDA Inbox PM', true)",
    [recQldaId],
  );
  await pool.query(
    "insert into public.recruiter_provider_memberships (recruiter_id, provider_type, valid_from, is_current) values ($1::uuid, 'hrp', '2020-01-01', true)",
    [recQldaId],
  );
  await pool.query(
    "insert into public.recruiter_team_memberships (recruiter_id, team_id, valid_from, is_current) values ($1::uuid, $2::uuid, '2020-01-01', true)",
    [recQldaId, teamId],
  );
  await pool.query(
    "insert into public.direct_entry_app_user_recruiter_links (app_user_id, recruiter_id, verified, valid_from, is_current) values ($1::uuid, $2::uuid, true, '2020-01-01', true)",
    [pmActor.app, recQldaId],
  );
  await pool.query(
    `insert into public.direct_entry_project_manager_assignments (project_id, manager_recruiter_id, valid_from, is_current)
     values ('PROJ_INBOX_FOX', $1::uuid, '2026-01-01', true),
            ('PROJ_INBOX_GOER', $1::uuid, '2026-01-01', true)`,
    [recQldaId],
  );

  // Seed active recruitment_project_briefs with full salary/allowance/shift/docs/gate for Quick Replies
  await rpcDirect(
    "recruitment_post_create",
    [
      pmActor.auth,
      pmActor.app,
      JSON.stringify({
        project_id: "PROJ_INBOX_FOX",
        industrial_park_id: parkId,
        general: {
          customer_name: "Foxconn Bắc Ninh",
          investment_origin: "Đài Loan",
          manufacturing_industry: "Điện tử",
          job_description: "Lắp ráp linh kiện điện tử phòng sạch",
          environment_types: ["CLEAN_ROOM"],
          work_postures: ["SITTING"],
          shift_pattern: "TWO_SHIFTS",
          shift_details: "Ca ngày 08h-20h / Ca đêm 20h-08h",
          manager_name: "PM Foxconn",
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
      }),
      nextUuid(),
    ],
    ["uuid", "uuid", "jsonb", "text"],
  );

  // Seed CRM actors
  const agent1 = await seedUser("inbox.agent1", "MKT Agent Một", { withPerson: true });
  const agent2 = await seedUser("inbox.agent2", "MKT Agent Hai", { withPerson: true });
  const manager = await seedUser("inbox.manager", "MKT Manager", { withPerson: true });
  const crmAdmin = await seedUser("inbox.admin", "CRM Admin", { withPerson: true });
  const bodViewer = await seedUser("inbox.bod", "BOD Viewer");

  await createCrmGroupAndAssign("INB_AGENT_GRP", "Nhóm Chuyên viên Inbox", "CRM_AGENT", [
    agent1,
    agent2,
  ]);
  await createCrmGroupAndAssign("INB_MGR_GRP", "Nhóm Quản lý Inbox", "CRM_MANAGER", [manager]);
  await createCrmGroupAndAssign("INB_ADMIN_GRP", "Nhóm Quản trị Inbox", "CRM_ADMIN", [crmAdmin]);
  await createCrmGroupAndAssign("INB_BOD_GRP", "Nhóm BOD Inbox 0-PII", "CRM_BOD_VIEWER", [
    bodViewer,
  ]);

  const ACTORS = { owner: OWNER, agent1, agent2, manager, crmAdmin, bodViewer };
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

  // Install official HRPartner Glass skin so Flow 5 can switch between hr-partner & hrpartner-glass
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

  // Seed phone-only lead assigned to agent1 (no social conversation yet) for Drawer ZNS Invite test
  const ZNS_LEAD_NAME = "Phạm Văn Mời ZNS";
  const ZNS_LEAD_PHONE = "0969112233";
  const znsLead = await rpcDirect(
    "crm_create_manual_lead_v1",
    [
      agent1.auth,
      agent1.app,
      ZNS_LEAD_NAME,
      ZNS_LEAD_PHONE,
      "MANUAL",
      null,
      "PROJ_INBOX_FOX",
      parkId,
      provinceId,
      "Quế Võ",
      "Lead chỉ có SĐT, cần mời kết nối Zalo OA (ZNS)",
      1996,
      "Nam",
      true,
      false,
      nextIdem("zns_lead"),
    ],
    [
      "uuid",
      "uuid",
      "text",
      "text",
      "text",
      "uuid",
      "text",
      "uuid",
      "uuid",
      "text",
      "text",
      "integer",
      "text",
      "boolean",
      "boolean",
      "text",
    ],
  );
  assert.ok(znsLead?.care_cycle_id, "phone-only lead must be seeded");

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
  // Start compiled Next.js production server (`next start`)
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
    ZALO_OA_SECRET_KEY: TEST_ZALO_OA_SECRET,
    META_APP_SECRET: TEST_META_APP_SECRET,
    META_WEBHOOK_VERIFY_TOKEN: TEST_META_VERIFY_TOKEN,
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
  record("0b. next start ready", nextReady, { nextPort });

  // Seed Zalo OA (expiring in 2h so cron refreshes it) + Facebook Page via real POST /api/crm/channels
  const adminCookieHeader = `sb-127-auth-token=${buildAuthCookieValue("crmAdmin")}`;
  const expSoonIso = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
  const expRefreshIso = new Date(Date.now() + 90 * 24 * 60 * 60 * 1000).toISOString();

  async function seedChannelViaApi(payload) {
    const idem = nextIdem("ch_seed");
    const res = await fetch(`${BI_ORIGIN}/api/crm/channels`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: BI_ORIGIN,
        Cookie: adminCookieHeader,
        "Idempotency-Key": idem,
      },
      body: JSON.stringify({ ...payload, idempotency_key: idem }),
    });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {}
    assert.equal(res.status, 200, `seedChannelViaApi failed (${res.status}): ${text}`);
    assert.equal(json?.ok, true, `seedChannelViaApi ok!==true: ${text}`);
    assert.equal(text.includes(SECRET_ZALO_AT), false, "API response must never leak Zalo AT");
    assert.equal(text.includes(SECRET_ZALO_RT), false, "API response must never leak Zalo RT");
    assert.equal(text.includes(SECRET_FB_AT), false, "API response must never leak FB AT");
    return json.data.channel_account;
  }

  const zaloChannel = await seedChannelViaApi({
    channel_kind: "ZALO_OA",
    external_account_id: ZALO_EXT_ID,
    display_name: "Zalo OA HRPartner E2E",
    app_id: ZALO_APP_ID,
    bot_app_id: ZALO_BOT_APP_ID,
    access_token: SECRET_ZALO_AT,
    refresh_token: SECRET_ZALO_RT,
    token_expires_at: expSoonIso,
    refresh_expires_at: expRefreshIso,
    zns_invite_template_id: "zns_tpl_e2e_001",
    oa_public_url: "https://zalo.me/hrpartner",
    active: true,
  });

  const fbChannel = await seedChannelViaApi({
    channel_kind: "FACEBOOK_PAGE",
    external_account_id: FB_EXT_ID,
    display_name: "Fanpage HRPartner E2E",
    app_id: FB_APP_ID,
    bot_app_id: FB_BOT_APP_ID,
    access_token: SECRET_FB_AT,
    active: true,
  });

  record(
    "0c. Seeded encrypted Zalo OA & Facebook Page channels via POST /api/crm/channels (0 secret leaks)",
    Boolean(zaloChannel?.channel_account_id && fbChannel?.channel_account_id),
    {
      zaloChannelId: zaloChannel.channel_account_id,
      fbChannelId: fbChannel.channel_account_id,
    },
  );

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
  // FLOW 1: Signed Webhooks -> Bot Echo -> SLA Breach -> Manager Inbox (`/crm/inbox`)
  // =========================================================================

  // 1a. Verify GET /api/webhooks/facebook challenge (valid 200 & invalid 403)
  const fbChallengeOk = await fetch(
    `${BI_ORIGIN}/api/webhooks/facebook?hub.mode=subscribe&hub.verify_token=${encodeURIComponent(TEST_META_VERIFY_TOKEN)}&hub.challenge=e2e_fb_challenge_2026`,
  );
  const fbChallengeBody = await fbChallengeOk.text();
  const fbChallengeBad = await fetch(
    `${BI_ORIGIN}/api/webhooks/facebook?hub.mode=subscribe&hub.verify_token=wrong_token&hub.challenge=e2e_fb_challenge_2026`,
  );
  record(
    "Flow 1a. GET /api/webhooks/facebook challenge verification (valid 200 + invalid 403)",
    fbChallengeOk.status === 200 &&
      fbChallengeBody === "e2e_fb_challenge_2026" &&
      fbChallengeBad.status === 403,
    { okStatus: fbChallengeOk.status, challenge: fbChallengeBody, badStatus: fbChallengeBad.status },
  );

  // 1b. Signed POST /api/webhooks/zalo-oa: 0-phone customer message + Bot n8n echo (`oa_send_text`)
  const ZALO_CUST_NAME = "Nguyễn Thị Lan Zalo";
  const ZALO_CUST_UID = "zuser_e2e_0phone_001";
  const nowTs = String(Date.now());
  const zaloCustomerPayload = {
    app_id: ZALO_APP_ID,
    oa_id: ZALO_EXT_ID,
    event_name: "user_send_text",
    timestamp: nowTs,
    sender: { id: ZALO_CUST_UID, name: ZALO_CUST_NAME },
    recipient: { id: ZALO_EXT_ID },
    user_display_name: ZALO_CUST_NAME,
    message: {
      msg_id: "z_e2e_cust_msg_1",
      text: "Chào shop, em muốn gặp nhân viên tư vấn việc làm Foxconn ngay ạ!",
    },
  };
  const zaloBadSigRes = await fetch(`${BI_ORIGIN}/api/webhooks/zalo-oa`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-ZEvent-Signature": "mac=deadbeef" },
    body: JSON.stringify(zaloCustomerPayload),
  });
  const zaloCustSigned = signZaloPayload(zaloCustomerPayload);
  const zaloCustRes = await fetch(`${BI_ORIGIN}/api/webhooks/zalo-oa`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-ZEvent-Signature": zaloCustSigned.signature,
    },
    body: zaloCustSigned.rawBody,
  });
  const zaloCustJson = await zaloCustRes.json();

  const zaloBotPayload = {
    app_id: ZALO_BOT_APP_ID,
    oa_id: ZALO_EXT_ID,
    event_name: "oa_send_text",
    timestamp: String(Date.now() + 1000),
    sender: { id: ZALO_EXT_ID },
    recipient: { id: ZALO_CUST_UID },
    message: {
      msg_id: "z_e2e_bot_echo_1",
      text: "Bot n8n: Chào chị Lan, hệ thống đã ghi nhận và đang nối máy tới nhân viên tư vấn ạ!",
    },
  };
  const zaloBotSigned = signZaloPayload(zaloBotPayload);
  const zaloBotRes = await fetch(`${BI_ORIGIN}/api/webhooks/zalo-oa`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-ZEvent-Signature": zaloBotSigned.signature,
    },
    body: zaloBotSigned.rawBody,
  });
  const zaloBotJson = await zaloBotRes.json();

  const { rows: [zaloConvRow] } = await pool.query(
    `select conversation_id::text, has_phone, needs_human_attention
       from public.crm_conversations
      where external_user_id = $1`,
    [ZALO_CUST_UID],
  );
  record(
    "Flow 1b. Signed POST /api/webhooks/zalo-oa ingests 0-phone customer message & Bot n8n echo (rejects bad sig)",
    zaloBadSigRes.status === 401 &&
      zaloCustRes.status === 200 &&
      zaloCustJson?.data?.processed === 1 &&
      zaloBotRes.status === 200 &&
      zaloBotJson?.data?.processed === 1 &&
      Boolean(zaloConvRow?.conversation_id) &&
      zaloConvRow.has_phone === false &&
      zaloConvRow.needs_human_attention === true,
    { badSig: zaloBadSigRes.status, zaloCustJson, zaloBotJson, zaloConvRow },
  );
  const zaloConvId = zaloConvRow.conversation_id;

  // 1c. Signed POST /api/webhooks/facebook: queued conversation WITH phone for Agent redaction check
  const FB_QUEUED_PHONE = "0981223344";
  const FB_QUEUED_MASKED = "09****3344";
  const FB_QUEUED_PSID = "psid_e2e_queued_phone_01";
  const fbWebhookPayload = {
    object: "page",
    entry: [
      {
        id: FB_EXT_ID,
        time: Date.now(),
        messaging: [
          {
            sender: { id: FB_QUEUED_PSID },
            recipient: { id: FB_EXT_ID },
            timestamp: Date.now(),
            message: {
              mid: "fb_e2e_mid_1",
              text: "Em tên Hùng, gọi em tư vấn việc làm số 0981 223 344 nhé!",
            },
          },
        ],
      },
    ],
  };
  const fbBadSigRes = await fetch(`${BI_ORIGIN}/api/webhooks/facebook`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Hub-Signature-256": "sha256=bad" },
    body: JSON.stringify(fbWebhookPayload),
  });
  const fbSigned = signMetaPayload(fbWebhookPayload);
  const fbPostRes = await fetch(`${BI_ORIGIN}/api/webhooks/facebook`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Hub-Signature-256": fbSigned.signature,
    },
    body: fbSigned.rawBody,
  });
  const fbPostJson = await fbPostRes.json();

  const { rows: [fbConvRow] } = await pool.query(
    `select conversation_id::text, has_phone
       from public.crm_conversations
      where external_user_id = $1`,
    [FB_QUEUED_PSID],
  );
  record(
    "Flow 1c. Signed POST /api/webhooks/facebook ingests phone message into QUEUED pool (rejects bad sig)",
    fbBadSigRes.status === 401 &&
      fbPostRes.status === 200 &&
      fbPostJson?.data?.processed === 1 &&
      Boolean(fbConvRow?.conversation_id) &&
      fbConvRow.has_phone === true,
    { badSig: fbBadSigRes.status, fbPostJson, fbConvRow },
  );
  const fbQueuedConvId = fbConvRow.conversation_id;

  // 1d. Seed an SLA > 10m breached conversation assigned to agent2
  const SLA_CUST_NAME = "Bùi Văn Trễ SLA";
  const slaPayload = {
    app_id: ZALO_APP_ID,
    oa_id: ZALO_EXT_ID,
    event_name: "user_send_text",
    timestamp: String(Date.now() - 15 * 60 * 1000),
    sender: { id: "zuser_e2e_sla_01", name: SLA_CUST_NAME },
    recipient: { id: ZALO_EXT_ID },
    user_display_name: SLA_CUST_NAME,
    message: {
      msg_id: "z_e2e_sla_msg_1",
      text: "Alo nhân viên ơi em chờ lâu rồi phản hồi em với ạ!",
    },
  };
  const slaSigned = signZaloPayload(slaPayload);
  const slaRes = await fetch(`${BI_ORIGIN}/api/webhooks/zalo-oa`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-ZEvent-Signature": slaSigned.signature },
    body: slaSigned.rawBody,
  });
  assert.equal(slaRes.status, 200, "SLA webhook ingest must succeed");
  const { rows: [slaConvRow] } = await pool.query(
    "select conversation_id::text from public.crm_conversations where external_user_id = 'zuser_e2e_sla_01'",
  );
  await rpcDirect(
    "crm_assign_or_claim_conversation_v1",
    [manager.auth, manager.app, "ASSIGN", slaConvRow.conversation_id, agent2.app, "SLA seed", nextIdem("sla_asg")],
    ["uuid", "uuid", "text", "uuid", "uuid", "text", "text"],
  );
  await pool.query(
    "update public.crm_conversations set waiting_agent_reply_since = now() - interval '15 minutes' where conversation_id = $1::uuid",
    [slaConvRow.conversation_id],
  );

  // 1e. Manager Inbox UI (/crm/inbox): 4 buckets, SLA > 10m badge, Bot vs Customer bubble, assign 0-phone Zalo -> agent1
  const tabMgr = await openSession("manager", 1440, 900);
  await tabMgr.setAuthCookie("manager");
  await tabMgr.goto(`${BI_ORIGIN}/crm/inbox`);
  await tabMgr.waitForText("Hộp thư OA & Fanpage");
  await tabMgr.waitForText(ZALO_CUST_NAME);

  const mgrBucketsCheck = await tabMgr.evalJs(`({
    needsAssign: Boolean(document.querySelector('[data-testid="inbox-bucket-tab-NEEDS_ASSIGNMENT"]')),
    botActive: Boolean(document.querySelector('[data-testid="inbox-bucket-tab-BOT_ACTIVE"]')),
    humanActive: Boolean(document.querySelector('[data-testid="inbox-bucket-tab-HUMAN_ACTIVE"]')),
    captured: Boolean(document.querySelector('[data-testid="inbox-bucket-tab-CAPTURED_OR_CONVERTED"]')),
    headerSlaBadge: document.querySelector('[data-testid="inbox-header-sla-badge"]')?.innerText || "",
    slaToggleText: document.querySelector('[data-testid="inbox-sla-toggle"]')?.innerText || "",
  })`);

  // Click 0-phone Zalo thread and verify Customer vs Bot bubbles
  await tabMgr.clickElement(
    `document.querySelector('[data-testid="inbox-conversation-item-${zaloConvId}"]')`,
  );
  await tabMgr.waitForFn(
    `Boolean(document.querySelector('[data-testid="inbox-bubble-INBOUND_CUSTOMER"]')) && Boolean(document.querySelector('[data-testid="inbox-bubble-OUTBOUND_BOT"]'))`,
    "Customer and Bot bubbles rendered in Manager Inbox",
  );
  const mgrThreadCheck = await tabMgr.evalJs(`({
    customerBubbleText: document.querySelector('[data-testid="inbox-bubble-INBOUND_CUSTOMER"]')?.innerText || "",
    botBubbleText: document.querySelector('[data-testid="inbox-bubble-OUTBOUND_BOT"]')?.innerText || "",
    headerText: document.querySelector('[data-testid="inbox-chat-header"]')?.innerText || "",
    hasAssignSelect: Boolean(document.querySelector('[data-testid="inbox-assign-select"]')),
  })`);

  // Wait for Col 3 profile entrance transition to settle before capturing Manager Inbox screenshot
  await tabMgr.waitForFn(
    `document.querySelector('[data-testid="inbox-col-profile"]')?.innerText?.includes("Thông tin liên hệ")`,
    "Col 3 profile loaded before screenshot",
  );
  await new Promise((r) => setTimeout(r, 400));
  await tabMgr.screenshot(
    "01-manager-inbox-desktop-1440.png",
    "Manager Inbox 4 buckets SLA badge and Bot vs Customer bubbles",
  );

  // Assign 0-phone Zalo thread directly to agent1 via chat header dropdown
  await tabMgr.waitForFn(
    `Array.from(document.querySelectorAll('[data-testid="inbox-assign-select"] option')).some((o) => o.value === ${JSON.stringify(agent1.app)})`,
    "agent1 option populated in inbox-assign-select",
  );
  await tabMgr.setSelectValue('[data-testid="inbox-assign-select"]', agent1.app);
  await tabMgr.waitForText(`Phụ trách: ${agent1.displayName}`);

  // Also verify SLA > 10m filter toggle surfaces the backdated SLA-breached thread
  await tabMgr.clickElement(`document.querySelector('[data-testid="inbox-sla-toggle"]')`);
  await tabMgr.waitForText(SLA_CUST_NAME);

  record(
    "Flow 1e. Manager /crm/inbox shows 4 buckets, SLA > 10m badge & filter, Bot vs Customer bubbles, and assigns 0-phone thread to Agent",
    mgrBucketsCheck.needsAssign &&
      mgrBucketsCheck.botActive &&
      mgrBucketsCheck.humanActive &&
      mgrBucketsCheck.captured &&
      mgrBucketsCheck.headerSlaBadge.includes("Quá hạn") &&
      mgrThreadCheck.customerBubbleText.includes("Foxconn") &&
      mgrThreadCheck.botBubbleText.includes("Bot Trợ lý OA (n8n)") &&
      mgrThreadCheck.headerText.includes("Chưa có SĐT") &&
      mgrThreadCheck.hasAssignSelect,
    { mgrBucketsCheck, assignedTo: agent1.displayName, slaThreadVisible: SLA_CUST_NAME },
  );

  // =========================================================================
  // FLOW 2: Agent Chat + Redaction + /Quick Reply + Auto-Extract Phone -> Tier 1 CCCD Convert
  // =========================================================================
  const tabAgent = await openSession("agent1", 1440, 900);
  await tabAgent.setAuthCookie("agent1");
  tabAgent.capturedJsonResponses.length = 0;
  await tabAgent.goto(`${BI_ORIGIN}/crm/inbox`);
  await tabAgent.waitForText("Hội thoại của tôi");
  await tabAgent.waitForText(ZALO_CUST_NAME);

  const agentTabsCheck = await tabAgent.evalJs(`({
    myAssigned: Boolean(document.querySelector('[data-testid="inbox-bucket-tab-MY_ASSIGNED"]')),
    claimable: Boolean(document.querySelector('[data-testid="inbox-bucket-tab-CLAIMABLE_QUEUE"]')),
    hasMgrNeedsAssign: Boolean(document.querySelector('[data-testid="inbox-bucket-tab-NEEDS_ASSIGNMENT"]')),
    hasMgrBotActive: Boolean(document.querySelector('[data-testid="inbox-bucket-tab-BOT_ACTIVE"]')),
  })`);

  // 2a. Switch to `Kho chờ tự nhận` and verify strict phone redaction on unassigned FB conversation
  tabAgent.capturedJsonResponses.length = 0;
  await tabAgent.clickElement(
    `document.querySelector('[data-testid="inbox-bucket-tab-CLAIMABLE_QUEUE"]')`,
  );
  await tabAgent.waitForFn(
    `Boolean(document.querySelector('[data-testid="inbox-conversation-item-${fbQueuedConvId}"]'))`,
    "queued Facebook conversation rendered in CLAIMABLE_QUEUE",
  );
  await tabAgent.clickElement(
    `document.querySelector('[data-testid="inbox-conversation-item-${fbQueuedConvId}"]')`,
  );
  await tabAgent.waitForFn(
    `document.querySelector('[data-testid="inbox-messages-list"]')?.innerText?.includes(${JSON.stringify(FB_QUEUED_MASKED)})`,
    "redacted phone in queued FB thread messages",
  );
  const redactionCheck = await tabAgent.evalJs(`({
    domTextHasMasked: (document.body?.innerText || "").includes(${JSON.stringify(FB_QUEUED_MASKED)}),
    domTextHasRaw:
      (document.body?.innerText || "").includes(${JSON.stringify(FB_QUEUED_PHONE)}) ||
      (document.body?.innerText || "").includes("0981 223 344"),
    composerDisabled: Boolean(document.querySelector('[data-testid="inbox-composer-input"]')?.disabled),
    hasClaimBtn: Boolean(document.querySelector('[data-testid="inbox-claim-thread-btn"]')),
  })`);
  const capturedInboxRaw = tabAgent.capturedJsonResponses
    .filter((r) => r.url.includes("/api/crm/inbox/"))
    .map((r) => r.raw)
    .join("\n");
  const jsonRedactionClean =
    capturedInboxRaw.includes(FB_QUEUED_MASKED) &&
    !capturedInboxRaw.includes(FB_QUEUED_PHONE) &&
    !capturedInboxRaw.includes("0981 223 344");

  record(
    "Flow 2a. CRM_AGENT sees 2 tabs & queued conversation phone is strictly redacted (09****3344) in DOM + JSON",
    agentTabsCheck.myAssigned &&
      agentTabsCheck.claimable &&
      !agentTabsCheck.hasMgrNeedsAssign &&
      !agentTabsCheck.hasMgrBotActive &&
      redactionCheck.domTextHasMasked &&
      !redactionCheck.domTextHasRaw &&
      redactionCheck.composerDisabled &&
      redactionCheck.hasClaimBtn &&
      jsonRedactionClean,
    { agentTabsCheck, redactionCheck, jsonRedactionClean },
  );

  // 2b. Switch back to `Hội thoại của tôi`, open assigned 0-phone Zalo thread, insert `/ Mẫu câu dự án` Quick Reply & Send
  await tabAgent.clickElement(
    `document.querySelector('[data-testid="inbox-bucket-tab-MY_ASSIGNED"]')`,
  );
  await tabAgent.waitForFn(
    `Boolean(document.querySelector('[data-testid="inbox-conversation-item-${zaloConvId}"]'))`,
    "assigned Zalo thread visible in MY_ASSIGNED",
  );
  await tabAgent.clickElement(
    `document.querySelector('[data-testid="inbox-conversation-item-${zaloConvId}"]')`,
  );
  await tabAgent.waitForFn(
    `Boolean(document.querySelector('[data-testid="inbox-quick-replies-btn"]')) && !document.querySelector('[data-testid="inbox-quick-replies-btn"]').disabled`,
    "quick replies button enabled on assigned thread",
  );
  await tabAgent.clickElement(`document.querySelector('[data-testid="inbox-quick-replies-btn"]')`);
  await tabAgent.waitForFn(
    `Boolean(document.querySelector('[data-testid="inbox-quick-reply-item-PROJ_INBOX_FOX-luong"]'))`,
    "Foxconn /luong quick reply snippet loaded from recruitment_project_briefs",
  );
  await tabAgent.clickElement(
    `document.querySelector('[data-testid="inbox-quick-reply-item-PROJ_INBOX_FOX-luong"]')`,
  );
  const composerAfterQuickReply = await tabAgent.evalJs(
    `document.querySelector('[data-testid="inbox-composer-input"]')?.value || ""`,
  );
  assert.ok(
    composerAfterQuickReply.includes("6,800,000"),
    `Quick reply must populate salary into composer, got: ${composerAfterQuickReply}`,
  );
  await tabAgent.clickElement(`document.querySelector('[data-testid="inbox-send-btn"]')`);
  await tabAgent.waitForFn(
    `Boolean(document.querySelector('[data-testid="inbox-bubble-OUTBOUND_AGENT"]'))`,
    "OUTBOUND_AGENT bubble rendered after mock transport send",
  );
  const agentBubbleText = await tabAgent.evalJs(
    `document.querySelector('[data-testid="inbox-bubble-OUTBOUND_AGENT"]')?.innerText || ""`,
  );
  record(
    "Flow 2b. Agent inserts /luong Quick Reply & sends OUTBOUND_AGENT via mock transport (sender name & time rendered)",
    agentBubbleText.includes(agent1.displayName) &&
      agentBubbleText.includes("6,800,000") &&
      agentBubbleText.includes("Đã gửi"),
    { agentBubblePreview: agentBubbleText.slice(0, 140) },
  );

  // 2c. Customer replies with VN phone via signed Zalo webhook -> auto-extract & linkage -> Col 3 Tier 1 CCCD Convert
  const EXTRACTED_PHONE = "0912345678";
  const CONVERT_CCCD = "079200091234";
  const zaloReplyWithPhone = {
    app_id: ZALO_APP_ID,
    oa_id: ZALO_EXT_ID,
    event_name: "user_send_text",
    timestamp: String(Date.now() + 5000),
    sender: { id: ZALO_CUST_UID, name: ZALO_CUST_NAME },
    recipient: { id: ZALO_EXT_ID },
    user_display_name: ZALO_CUST_NAME,
    message: {
      msg_id: "z_e2e_cust_phone_reply_2",
      text: "Dạ em cảm ơn chị, số điện thoại của em là 0912.345.678 gọi em làm hồ sơ nhé!",
    },
  };
  const zaloPhoneSigned = signZaloPayload(zaloReplyWithPhone);
  const zaloPhoneRes = await fetch(`${BI_ORIGIN}/api/webhooks/zalo-oa`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-ZEvent-Signature": zaloPhoneSigned.signature,
    },
    body: zaloPhoneSigned.rawBody,
  });
  const zaloPhoneJson = await zaloPhoneRes.json();
  assert.equal(zaloPhoneRes.status, 200);
  assert.equal(zaloPhoneJson?.data?.processed, 1);

  await tabAgent.goto(`${BI_ORIGIN}/crm/inbox?conversationId=${zaloConvId}`);
  await tabAgent.waitForText(`Đã nhận diện SĐT: ${EXTRACTED_PHONE}`);
  const profileAfterExtract = await tabAgent.evalJs(
    `document.querySelector('[data-testid="inbox-col-profile"]')?.innerText || ""`,
  );
  record(
    "Flow 2c. Signed Zalo reply auto-extracts VN phone (0912345678) & links it to Col 3 profile",
    profileAfterExtract.includes(EXTRACTED_PHONE),
    { extractedPhone: EXTRACTED_PHONE },
  );

  // Perform Tier 1 CCCD 12-digit Convert directly from Col 3
  await tabAgent.setInputValue(
    '[data-testid="inbox-profile-tier1-form"] input[aria-label="Số CCCD 12 chữ số"]',
    CONVERT_CCCD,
  );
  await tabAgent.setSelectValue(
    '[data-testid="inbox-profile-tier1-form"] select[aria-label="Dự án dự kiến vào làm"]',
    "PROJ_INBOX_FOX",
  );
  await tabAgent.clickElement(
    `document.querySelector('[data-testid="inbox-profile-tier1-form"] button[type="submit"]')`,
  );
  await tabAgent.waitForText("Đã gắn hồ sơ Người lao động (Worker ID)");

  const { rows: [convCheckRow] } = await pool.query(
    `select wp.worker_code, cv.match_tier, cv.status as conv_status, c.stage
       from public.worker_profiles wp
       join public.crm_contacts ct on ct.worker_id = wp.worker_id
       join public.crm_care_cycles c on c.contact_id = ct.contact_id
       join public.crm_conversions cv on cv.care_cycle_id = c.care_cycle_id
      where wp.national_id_normalized = $1`,
    [CONVERT_CCCD],
  );
  await tabAgent.screenshot(
    "02-agent-inbox-chat-convert-1440.png",
    "Agent Inbox Quick Reply sent auto phone extracted and Tier 1 converted",
  );
  record(
    "Flow 2d. Col 3 Tier 1 CCCD 12-digit Convert links worker_profile & creates conversion",
    Boolean(convCheckRow?.worker_code) && convCheckRow.match_tier === "TIER1_WORKER_ID",
    convCheckRow,
  );

  // =========================================================================
  // FLOW 3: Drawer ZNS Invite (`/crm/leads`) for Phone-Only Lead
  // =========================================================================
  await tabAgent.goto(`${BI_ORIGIN}/crm/leads`);
  await tabAgent.waitForText(ZNS_LEAD_NAME);
  await tabAgent.clickElement(`(() => {
    const btns = Array.from(document.querySelectorAll("tbody tr button"));
    return btns.find((b) => b.innerText.includes(${JSON.stringify(ZNS_LEAD_NAME)})) || null;
  })()`);
  await tabAgent.waitForFn(
    `Boolean(document.querySelector('[data-testid="drawer-zns-empty-state"]')) && Boolean(document.querySelector('[data-testid="drawer-zns-invite-btn"]'))`,
    "CrmLeadDrawer ZNS invite button rendered for phone-only lead",
  );
  await tabAgent.clickElement(`document.querySelector('[data-testid="drawer-zns-invite-btn"]')`);
  await tabAgent.waitForText("Đã gửi lời mời tư vấn Zalo OA (ZNS) thành công.");

  const { rows: [znsAttemptRow] } = await pool.query(
    `select channel, direction, summary_note
       from public.crm_contact_attempts
      where care_cycle_id = $1::uuid
      order by created_at desc
      limit 1`,
    [znsLead.care_cycle_id],
  );
  await tabAgent.screenshot(
    "03-lead-drawer-zns-invite-1440.png",
    "CrmLeadDrawer phone-only lead ZNS invite sent successfully",
  );
  record(
    "Flow 3. /crm/leads CrmLeadDrawer sends Zalo OA ZNS Invite for phone-only lead",
    Boolean(znsAttemptRow?.channel),
    znsAttemptRow,
  );

  // =========================================================================
  // FLOW 4: BOD 0-PII Redirect & Analytics + Admin Channel Settings + Cron Refresh
  // =========================================================================

  // 4a. CRM_BOD_VIEWER: /crm/inbox -> redirect to /crm/management?tab=analytics (0-PII)
  const tabBod = await openSession("bodViewer", 1440, 900);
  await tabBod.setAuthCookie("bodViewer");
  await tabBod.goto(`${BI_ORIGIN}/crm/inbox`);
  await tabBod.waitForFn(
    `Boolean(document.querySelector('[data-testid="crm-omnichannel-analytics-strip"]'))`,
    "BOD omnichannel 0-PII analytics strip rendered after redirect",
  );

  const bodAudit = await tabBod.evalJs(`(async () => {
    const rConv = await fetch("/api/crm/inbox/conversations");
    const rChan = await fetch("/api/crm/channels");
    const rQr = await fetch("/api/crm/inbox/quick-replies");
    const text = (document.body?.innerText || "") + "\\n" + (document.body?.textContent || "");
    return {
      pathname: window.location.pathname,
      search: window.location.search,
      stripText: document.querySelector('[data-testid="crm-omnichannel-analytics-strip"]')?.innerText || "",
      totalVal: document.querySelector('[data-testid="omni-kpi-total"]')?.innerText || "",
      slaVal: document.querySelector('[data-testid="omni-kpi-sla"]')?.innerText || "",
      convStatus: rConv.status,
      chanStatus: rChan.status,
      qrStatus: rQr.status,
      leakedPii:
        text.includes(${JSON.stringify(EXTRACTED_PHONE)}) ||
        text.includes(${JSON.stringify(FB_QUEUED_PHONE)}) ||
        text.includes(${JSON.stringify(ZNS_LEAD_PHONE)}) ||
        text.includes(${JSON.stringify(CONVERT_CCCD)}) ||
        text.includes(${JSON.stringify(ZALO_CUST_NAME)}) ||
        text.includes(${JSON.stringify(ZNS_LEAD_NAME)}) ||
        text.includes(${JSON.stringify(SLA_CUST_NAME)}) ||
        text.includes(${JSON.stringify(SECRET_ZALO_AT)}),
    };
  })()`);
  await tabBod.screenshot(
    "04-bod-analytics-0pii-1440.png",
    "BOD Viewer redirected to 0-PII Omnichannel Analytics strip",
  );
  record(
    "Flow 4a. CRM_BOD_VIEWER redirects /crm/inbox -> /crm/management?tab=analytics, shows 0-PII Omnichannel KPI strip & 403 on PII routes",
    bodAudit.pathname === "/crm/management" &&
      bodAudit.search.includes("tab=analytics") &&
      bodAudit.stripText.includes("Hiệu suất Đa kênh (0-PII)") &&
      !bodAudit.leakedPii &&
      bodAudit.convStatus === 403 &&
      bodAudit.chanStatus === 403 &&
      bodAudit.qrStatus === 403,
    bodAudit,
  );

  // 4b. CRM_ADMIN: /crm/management?tab=settings Channel Settings Card (0 secret exposure) + Cron Refresh
  const tabAdmin = await openSession("crmAdmin", 1440, 900);
  await tabAdmin.setAuthCookie("crmAdmin");
  tabAdmin.capturedJsonResponses.length = 0;
  await tabAdmin.goto(`${BI_ORIGIN}/crm/management?tab=settings`);
  await tabAdmin.waitForFn(
    `Boolean(document.querySelector('[data-testid="crm-channels-card"]')) && (document.querySelector('[data-testid="crm-channels-card"]')?.innerText || "").includes("Zalo OA HRPartner E2E")`,
    "CRM_ADMIN channel settings card loaded with seeded channels",
  );

  // Test cron auth rejection + valid Bearer CRON_SECRET refresh
  const cronUnauth = await fetch(`${BI_ORIGIN}/api/cron/crm-channel-tokens`, {
    method: "POST",
    headers: { Authorization: "Bearer wrong-cron-secret" },
  });
  const cronOkRes = await fetch(`${BI_ORIGIN}/api/cron/crm-channel-tokens`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${TEST_CRON_SECRET}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ expiring_within_minutes: 240 }),
  });
  const cronOkJson = await cronOkRes.json();

  // Reload Settings to reflect newly refreshed 25h Zalo token health
  await tabAdmin.reload();
  await tabAdmin.waitForFn(
    `Boolean(document.querySelector('[data-testid="crm-channels-card"]')) && (document.querySelector('[data-testid="crm-channels-card"]')?.innerText || "").includes("Token tốt")`,
    "refreshed Zalo OA token health shown on settings card",
  );

  const adminSecretsAudit = await tabAdmin.evalJs(`(() => {
    const card = document.querySelector('[data-testid="crm-channels-card"]');
    const allText = (document.body?.innerText || "") + "\\n" + (document.documentElement?.innerHTML || "");
    return {
      cardText: card?.innerText || "",
      leakedSecret:
        allText.includes(${JSON.stringify(SECRET_ZALO_AT)}) ||
        allText.includes(${JSON.stringify(SECRET_ZALO_RT)}) ||
        allText.includes(${JSON.stringify(SECRET_FB_AT)}) ||
        allText.includes("encrypted_access_token") ||
        allText.includes("encrypted_refresh_token"),
    };
  })()`);
  const channelsApiRaw = tabAdmin.capturedJsonResponses
    .filter((r) => r.url.includes("/api/crm/channels"))
    .map((r) => r.raw)
    .join("\n");
  const channelsJsonClean =
    !channelsApiRaw.includes(SECRET_ZALO_AT) &&
    !channelsApiRaw.includes(SECRET_ZALO_RT) &&
    !channelsApiRaw.includes(SECRET_FB_AT) &&
    !channelsApiRaw.includes("encrypted_access_token") &&
    !channelsApiRaw.includes("encrypted_refresh_token");

  await tabAdmin.evalJs(
    `document.querySelector('[data-testid="crm-channels-card"]')?.scrollIntoView({ block: "center" })`,
  );
  await new Promise((r) => setTimeout(r, 250));
  await tabAdmin.screenshot(
    "05-admin-channels-settings-1440.png",
    "Admin Channels card with healthy refreshed Zalo token and 0 secrets",
  );

  record(
    "Flow 4b. CRM_ADMIN Channels card renders with 0 secret leaks & POST /api/cron/crm-channel-tokens refreshes expiring Zalo token (200 ok:true)",
    adminSecretsAudit.cardText.includes("Zalo OA HRPartner E2E") &&
      adminSecretsAudit.cardText.includes("Fanpage HRPartner E2E") &&
      !adminSecretsAudit.leakedSecret &&
      channelsJsonClean &&
      cronUnauth.status === 401 &&
      cronOkRes.status === 200 &&
      cronOkJson?.ok === true &&
      cronOkJson?.data?.checked === 1 &&
      cronOkJson?.data?.refreshed === 1 &&
      cronOkJson?.data?.failed === 0,
    {
      cronUnauthStatus: cronUnauth.status,
      cronOkJson,
      leakedSecret: adminSecretsAudit.leakedSecret,
      channelsJsonClean,
    },
  );

  // =========================================================================
  // FLOW 5: Both Skins (`hr-partner` & `hrpartner-glass`) × Viewports (`1440x900` & `390x844`)
  // =========================================================================
  for (const skin of ["hr-partner", "hrpartner-glass"]) {
    await tabAdmin.goto(`${BI_ORIGIN}/crm/inbox`);
    await tabAdmin.evalJs(`localStorage.setItem("mini-bi-theme", ${JSON.stringify(skin)})`);

    for (const vp of [
      { name: "1440x900", w: 1440, h: 900 },
      { name: "390x844", w: 390, h: 844 },
    ]) {
      await tabAdmin.setViewport(vp.w, vp.h);
      tabAdmin.clearDiagnostics();

      // Surface 1: /crm/inbox (with thread loaded)
      await tabAdmin.goto(`${BI_ORIGIN}/crm/inbox?conversationId=${zaloConvId}`);
      await tabAdmin.waitForText("Hộp thư OA & Fanpage");
      await tabAdmin.waitForText(ZALO_CUST_NAME);

      if (vp.w < 500) {
        // Mobile 390x844: check ALL 3 view-switcher tabs (chat -> list -> profile)
        const chatM = await tabAdmin.measureLayout();
        overflowChecks.push({ skin, viewport: vp.name, surface: "/crm/inbox#chat", ...chatM });

        if (skin === "hr-partner") {
          await tabAdmin.screenshot(
            "07-inbox-default-mobile-390.png",
            "Inbox Mobile 390px default hr-partner skin 0px overflow",
          );
        } else {
          await tabAdmin.screenshot(
            "08-inbox-glass-mobile-390.png",
            "Inbox Mobile 390px hrpartner-glass skin 0px overflow",
          );
        }

        await tabAdmin.clickElement(`document.querySelector('[data-testid="inbox-mobile-tab-list"]')`);
        await new Promise((r) => setTimeout(r, 200));
        const listM = await tabAdmin.measureLayout();
        overflowChecks.push({ skin, viewport: vp.name, surface: "/crm/inbox#list", ...listM });

        await tabAdmin.clickElement(
          `document.querySelector('[data-testid="inbox-mobile-tab-profile"]')`,
        );
        await new Promise((r) => setTimeout(r, 200));
        const profileM = await tabAdmin.measureLayout();
        overflowChecks.push({ skin, viewport: vp.name, surface: "/crm/inbox#profile", ...profileM });
      } else {
        const inboxDesktopM = await tabAdmin.measureLayout();
        overflowChecks.push({ skin, viewport: vp.name, surface: "/crm/inbox", ...inboxDesktopM });
        if (skin === "hrpartner-glass") {
          await tabAdmin.screenshot(
            "06-inbox-glass-desktop-1440.png",
            "Inbox Desktop 1440px hrpartner-glass skin 3-column layout",
          );
        }
      }

      // Surface 2: /crm/leads
      await tabAdmin.goto(`${BI_ORIGIN}/crm/leads`);
      await tabAdmin.waitForText("Hồ sơ & Chăm sóc");
      const leadsM = await tabAdmin.measureLayout();
      overflowChecks.push({ skin, viewport: vp.name, surface: "/crm/leads", ...leadsM });

      // Surface 3: /crm/management?tab=settings
      await tabAdmin.goto(`${BI_ORIGIN}/crm/management?tab=settings`);
      await tabAdmin.waitForText("Kết nối Kênh Zalo OA & Fanpage");
      const settingsM = await tabAdmin.measureLayout();
      overflowChecks.push({
        skin,
        viewport: vp.name,
        surface: "/crm/management?tab=settings",
        ...settingsM,
      });

      // Surface 4: /crm/management?tab=analytics
      await tabAdmin.goto(`${BI_ORIGIN}/crm/management?tab=analytics`);
      await tabAdmin.waitForText("Hiệu suất Đa kênh (0-PII)");
      const analyticsM = await tabAdmin.measureLayout();
      overflowChecks.push({
        skin,
        viewport: vp.name,
        surface: "/crm/management?tab=analytics",
        ...analyticsM,
      });

      const batch = overflowChecks.filter((c) => c.skin === skin && c.viewport === vp.name);
      const allZeroOverflow = batch.every((c) => c.overflowPx === 0);
      const allThemeMatch = batch.every((c) => c.theme === skin);

      record(
        `Flow 5 [${skin} / ${vp.name}] overflowPx === 0 across all surfaces & 0 errors`,
        allThemeMatch &&
          allZeroOverflow &&
          tabAdmin.pageErrors.length === 0 &&
          tabAdmin.consoleErrors.length === 0 &&
          tabAdmin.responses5xx.length === 0,
        {
          surfaces: batch.map((b) => ({ surface: b.surface, overflowPx: b.overflowPx, theme: b.theme })),
          pageErrors: tabAdmin.pageErrors,
          consoleErrors: tabAdmin.consoleErrors,
          responses5xx: tabAdmin.responses5xx,
        },
      );
    }
  }

  // Final global telemetry gate across ALL sessions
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
  console.log("\n=== CRM V1 OMNICHANNEL INBOX E2E SUMMARY ===");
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
