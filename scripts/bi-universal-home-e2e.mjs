/**
 * BI Universal Home (`/`, `/dashboard`, `/crm`, `/profile`, `/api/home/summary`)
 * — Self-Contained Real PG18 + Compiled Next.js (`next start`) + Headless Chrome CDP E2E Suite.
 *
 * Verifies:
 *   1. 7 Core Personas + Office Staff + External Portal Boundaries:
 *      - NVTD (`CRM_AGENT`): Card 1 MINE-only (0 pool / 0 unassigned / 0 self-claim),
 *        protection badge (`Bảo hộ NLĐ nghỉ`) & `Đề xuất ngừng chăm sóc`, Card 3 Recruit Ops,
 *        Card 0 `/profile` self-editable banner when incomplete (`Cập nhật để hoàn tất hồ sơ cá nhân`) and hidden when complete.
 *      - QLDA (`Project Manager` + `CRM_AGENT`): Card 1 `Bảo hộ đơn Web` & `Lịch PV dự án`
 *        cross-agent appointment on managed project; Card 3 `Quản lý Dự án & Tuyển dụng`
 *        with `Điều chuyển cần cho nghỉ`, `Ứng lương dự án` & `Chấm công NLĐ`.
 *      - Team Leader (`Nhân sự Phép/Công`): Card 4 `Duyệt & Quản lý Tổ/Phòng` hot queues
 *        excluding self-approval, `leave_pending_count` matching `[data-testid="leave-approvals-nav-badge"]`.
 *      - Project Accountant (`Kế toán/Đối tác`): Card 6 scoped `Ứng lương NLĐ & Công nợ Đối tác`
 *        (overdue & due-today subledgers, anti-self-approval salary advance items).
 *      - CRM Manager: Card 2 `Điều phối & Đối soát CRM` with all 4 KPIs (`Đối soát chờ duyệt`,
 *        `Hộp thư chờ phân công`, `Quá 10 phút toàn đội`, `Kho chờ phân bổ`).
 *      - BoD (`BOD` & `CRM_BOD_VIEWER`): Card 8 `Điều hành Toàn công ty` strict 0-PII
 *        (0 PII canaries, 0 phone/CCCD patterns, 0 `@` emails in DOM and JSON);
 *        `CRM_BOD_VIEWER` has 0 Card 1 / Card 2.
 *      - Full Admin (`SYSTEM_ADMIN`): Card 7 `Quản trị Hệ thống` with maintenance banner,
 *        active/total users, open review holds, CCCD review count, unlinked accounts.
 *      - Office Staff (`EMPLOYEE_BASE`): Balanced 2-column `card_attendance_self`,
 *        `OverviewModeSwitcher` hidden on `/`.
 *      - `worker_account`: `GET /` returns HTTP 200 with `<AccessDenied />` (NOT 404, NOT `/worker/profile`),
 *        `GET /crm` returns `<AccessDenied />`, `GET /api/home/summary` returns 403.
 *      - `partner_account`: `GET /` redirects (307 -> `/partner` -> `/partner/recruitment`),
 *        `GET /api/home/summary` returns 403.
 *   2. Navigation, Cutover & Interactive Flows:
 *      - `/` <-> `/dashboard` via `[data-testid="overview-mode-switcher"]`
 *      - `/dashboard?tab=cccd-review` stays intact (`Rà soát hồ sơ NLĐ`)
 *      - `/crm` returns HTTP 307 -> `/?focus=crm` for `CRM_AGENT` and focuses `#home-card-crm-operate`
 *      - DesktopNav `CRM` dropdown has exactly 3 items (`crm-leads`, `crm-inbox`, `crm-management`),
 *        zero `crm-today` / `CRM Hôm nay` / `/crm/re-engagement`
 *      - Smart Quick-Launch pin / unpin persistence across page reload (`localStorage`)
 *      - Card 0 `/profile` link opens `/profile` cleanly (read-only self profile)
 *      - `?fresh=1` bypasses server 30s BoD cache (`GET /api/home/summary` vs `?fresh=1` & UI `Làm mới`)
 *      - Zero forbidden strings across all rendered pages & JSON responses
 *        (`Tầng 1/2/3`, `(DNC)`, `QUEUED`, `(ASSIGNED)`, `Hẹn ra cổng`,
 *         `/finance/opening-balance`, `/crm/re-engagement`)
 *   3. Dual-Skin × Light/Dark × 3-Viewport Responsive & Touch-Target Matrix:
 *      - Skins: `hr-partner`, `hrpartner-glass`
 *      - Modes: `light`, `dark` (`prefers-color-scheme`)
 *      - Viewports: `1440×900`, `1024×768`, `390×844`
 *      - Asserts `overflowPx === 0` at all 12 matrix points, mobile interactive touch targets
 *        `>= 44px` at `390×844`, `page_error_count === 0`, `console_error_count === 0`,
 *        and `http_5xx_count === 0`.
 *
 * Output directory is configured via `BI_HOME_E2E_OUT_DIR`
 * (defaults to `path.join(os.tmpdir(), "bi-universal-home-e2e")`).
 */
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createSign, generateKeyPairSync } from "node:crypto";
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
const DEFAULT_OUT_DIR = path.join(os.tmpdir(), "bi-universal-home-e2e");
const OUT_DIR = process.env.BI_HOME_E2E_OUT_DIR || DEFAULT_OUT_DIR;

function resolveChromePath() {
  const candidates = [
    process.env.BI_HOME_E2E_CHROME_PATH,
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

const TEST_TOKEN_ENCRYPTION_KEY =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const TEST_CRON_SECRET = "e2e-bi-universal-home-cron-2026";

const checks = [];
const matrixMetrics = [];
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
const nextUuid = () => `b1000000-0000-4000-8000-${String(seq++).padStart(12, "0")}`;

const { publicKey: jwtPublicKey, privateKey: jwtPrivateKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
});
const jwtPublicJwk = {
  ...jwtPublicKey.export({ format: "jwk" }),
  kid: "bi-home-e2e-kid-1",
  alg: "RS256",
  use: "sig",
};

function makeJwt(sub, sessionId) {
  const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url");
  const signingInput =
    b64({ alg: "RS256", typ: "JWT", kid: "bi-home-e2e-kid-1" }) +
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

const FORBIDDEN_PATTERNS = [
  { label: "Tầng 1", re: /Tầng\s*1\b/i },
  { label: "Tầng 2", re: /Tầng\s*2\b/i },
  { label: "Tầng 3", re: /Tầng\s*3\b/i },
  { label: "(DNC)", re: /\(DNC\)/i },
  { label: "QUEUED", re: /\bQUEUED\b/ },
  { label: "(ASSIGNED)", re: /\(ASSIGNED\)/ },
  { label: "Hẹn ra cổng", re: /Hẹn ra cổng/i },
  { label: "/finance/opening-balance", re: /\/finance\/opening-balance/i },
  { label: "/crm/re-engagement", re: /\/crm\/re-engagement/i },
];

function findForbiddenHits(text) {
  const hits = [];
  for (const rule of FORBIDDEN_PATTERNS) {
    if (rule.re.test(text)) hits.push(rule.label);
  }
  return hits;
}

const PII_CANARIES = [
  "Nguyen Thi Worker Alpha",
  "Tran Van Worker Beta",
  "Le Thi Lead Secret",
  "Pham Van Contact Gamma",
  "0987654321",
  "0912345678",
  "0909888777",
  "036199000111",
  "036199000222",
  "036199000333",
  "secret-worker@example.com",
  "NVTD-SECRET-CODE-99",
];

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
  const maxOverflowPx = matrixMetrics.reduce(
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
    matrix_metrics: matrixMetrics,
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

  tmpDir = mkdtempSync(path.join(os.tmpdir(), "bi-home-e2e-pg18-"));
  pgData = path.join(tmpDir, "data");
  pgLog = path.join(tmpDir, "postgres.log");
  chromeProfileDir = mkdtempSync(path.join(os.tmpdir(), "bi-home-e2e-cdp-"));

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
      `-F -p ${pgPort} ${process.platform === "win32" ? "" : '-k "" '}-c listen_addresses=127.0.0.1 -c deadlock_timeout=100ms`,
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
    loadConfig: async () => ({ databaseUrl: dbUrl, projectRef: "bihomee2e", usesPooler: false }),
    createClient: (url) => new Client({ connectionString: url }),
    log: () => {},
    errorLog: (m) => console.error(m),
  });
  record("0a. Ephemeral PG18 started & all 323+ migrations applied", applyRes.appliedCount >= 323, {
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

  // Introspect public.* functions for live PostgREST RPC shim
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
  // Seed Actors, Projects, Teams, CRM, Leave/Attendance, Finance & Appearance
  // =========================================================================
  const { rows: [dRow] } = await pool.query(`
    select
      public.direct_entry_authorization_date()::text as today,
      pg_catalog.date_trunc('week', public.direct_entry_authorization_date()::timestamp)::date::text as week_start,
      (public.direct_entry_authorization_date() - 1)::text as yesterday
  `);
  const todayVn = dRow.today;
  const weekStartVn = dRow.week_start;
  const yesterdayVn = dRow.yesterday;

  const { rows: depts } = await pool.query(
    "select department_id::text, system_key from public.organization_departments where system_key is not null",
  );
  const deptByKey = Object.fromEntries(depts.map((d) => [d.system_key, d.department_id]));

  const ADMIN = { auth: nextUuid(), app: nextUuid(), session: nextUuid(), name: "Nguyễn Quản Trị", code: "HR-ADM-001", email: "admin.home@hrpartner.local" };
  const NVTD = { auth: nextUuid(), app: nextUuid(), session: nextUuid(), name: "Trần Chuyên Viên CRM", code: "HR-REC-001", email: "nvtd.home@hrpartner.local" };
  const QLDA = { auth: nextUuid(), app: nextUuid(), session: nextUuid(), name: "Lê Quản Lý Dự Án", code: "HR-QLD-001", email: "qlda.home@hrpartner.local" };
  const TL = { auth: nextUuid(), app: nextUuid(), session: nextUuid(), name: "Phạm Trưởng Nhóm", code: "HR-TLD-001", email: "tl.home@hrpartner.local" };
  const TEAM_MEMBER = { auth: nextUuid(), app: nextUuid(), session: nextUuid(), name: "Vũ Nhân Viên Tổ", code: "HR-MEM-001", email: "member.home@hrpartner.local" };
  const CRM_MGR = { auth: nextUuid(), app: nextUuid(), session: nextUuid(), name: "Hoàng Điều Phối CRM", code: "HR-CMG-001", email: "crmmgr.home@hrpartner.local" };
  const OTHER_AGENT = { auth: nextUuid(), app: nextUuid(), session: nextUuid(), name: "Đỗ Tư Vấn Khác", code: "HR-OTH-001", email: "other.home@hrpartner.local" };
  const ACCT = { auth: nextUuid(), app: nextUuid(), session: nextUuid(), name: "Đặng Kế Toán Dự Án", code: "HR-ACC-001", email: "acct.home@hrpartner.local" };
  const BOD = { auth: nextUuid(), app: nextUuid(), session: nextUuid(), name: "Bùi Giám Đốc BoD", code: "HR-BOD-001", email: "bod.home@hrpartner.local" };
  const BOD_CRM_ONLY = { auth: nextUuid(), app: nextUuid(), session: nextUuid(), name: "Ngô Xem Báo Cáo CRM", code: "HR-BCV-001", email: "bcv.home@hrpartner.local" };
  const OFFICE_STAFF = { auth: nextUuid(), app: nextUuid(), session: nextUuid(), name: "Lý Nhân Viên Văn Phòng", code: "HR-STF-001", email: "staff.home@hrpartner.local" };
  const THUAN = { auth: nextUuid(), app: nextUuid(), session: nextUuid(), name: "Đỗ Đức Thuận", appDisplayName: "thuandd.td", code: "HR-THUAN-001", email: "thuan.home@hrpartner.local" };
  const CASE_B_USER = { auth: nextUuid(), app: nextUuid(), session: nextUuid(), name: "Phạm Văn Bình", code: "HR-CASEB-001", email: "caseb.home@hrpartner.local" };
  const HAYNT = { auth: nextUuid(), app: nextUuid(), session: nextUuid(), name: "Nguyễn Thị Hà", appDisplayName: "haynt.td", code: "HR-HAY-001", email: "haynt.home@hrpartner.local" };
  const MAYNT = { auth: nextUuid(), app: nextUuid(), session: nextUuid(), name: "Nguyễn Thị Mây", appDisplayName: "maynt.td", personName: "maynt.td", recruiterName: "Nguyễn Thị Mây", code: "HR-MAY-001", email: "maynt.home@hrpartner.local" };
  const PARTNER_USER = { auth: nextUuid(), app: nextUuid(), session: nextUuid(), name: "Đối Tác Vendor Test", email: "partner.home@hrpartner.local" };
  const WORKER_USER = { auth: nextUuid(), app: nextUuid(), session: nextUuid(), name: "Công Nhân Portal Test", email: "worker.home@hrpartner.local" };

  const ACTORS = {
    admin: ADMIN,
    nvtd: NVTD,
    qlda: QLDA,
    tl: TL,
    teamMember: TEAM_MEMBER,
    crmMgr: CRM_MGR,
    otherAgent: OTHER_AGENT,
    acct: ACCT,
    bod: BOD,
    bodCrmOnly: BOD_CRM_ONLY,
    officeStaff: OFFICE_STAFF,
    thuan: THUAN,
    caseB: CASE_B_USER,
    haynt: HAYNT,
    maynt: MAYNT,
    partner: PARTNER_USER,
    worker: WORKER_USER,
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

  async function seedUser(spec, { withPerson = true, completeProfile = false, deptKey = "RECRUITMENT" } = {}) {
    await pool.query("insert into auth.users (id, email) values ($1::uuid, $2)", [spec.auth, spec.email]);
    await pool.query(
      "insert into auth.sessions (id, user_id, created_at, not_after) values ($1::uuid, $2::uuid, now() - interval '1 minute', now() + interval '4 hours')",
      [spec.session, spec.auth],
    );
    await pool.query(
      `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
       values ($1::uuid, $2::uuid, $3, true, true, 1)`,
      [spec.app, spec.auth, spec.appDisplayName ?? spec.name],
    );
    if (!withPerson) return null;
    const personId = nextUuid();
    await pool.query(
      `insert into public.organization_persons (
         person_id, employee_code, full_name, joined_on, status, version,
         phone, contact_email, address, job_title
       ) values ($1::uuid, $2, $3, $4::date, 'ACTIVE', 1, $5, $6, $7, $8)`,
      [
        personId,
        spec.code,
        spec.personName ?? spec.name,
        completeProfile ? "2025-01-01" : null,
        completeProfile ? "0977000111" : null,
        completeProfile ? spec.email : null,
        completeProfile ? "Hà Nội" : null,
        completeProfile ? "Chuyên viên nhân sự" : null,
      ],
    );
    await pool.query(
      `insert into public.organization_account_person_links (
         app_user_id, person_id, started_at, source_kind, reason
       ) values ($1::uuid, $2::uuid, now(), 'ADMIN_MUTATION', 'bi-universal-home-e2e seed')`,
      [spec.app, personId],
    );
    const deptId = deptByKey[deptKey];
    if (deptId) {
      await pool.query(
        `insert into public.organization_person_department_memberships (person_id, department_id, started_at, reason)
         values ($1::uuid, $2::uuid, now() - interval '1 day', 'bi-universal-home-e2e dept seed')`,
        [personId, deptId],
      );
    }
    if (completeProfile) {
      await pool.query(
        `insert into public.leave_employee_profiles (
           app_user_id, employment_status,
           work_start_date, official_effective_date, next_seniority_units, row_version
         ) values ($1::uuid, 'OFFICIAL', '2025-01-01'::date, '2025-03-01'::date, 0, 1)
         on conflict (app_user_id) do nothing`,
        [spec.app],
      );
    }
    return personId;
  }

  async function createCapabilityGroup(code, name, caps, { deptId = null, teamId = null, moduleRoles = [] } = {}) {
    const groupId = nextUuid();
    await pool.query(
      `insert into public.authz_user_groups (group_id, code, name, description, department_id, team_id, is_system_admin, active)
       values ($1::uuid, $2, $3, $4, $5::uuid, $6::uuid, false, true)`,
      [groupId, code, name, `${name} (E2E)`, deptId, teamId],
    );
    for (const cap of caps) {
      await pool.query(
        `insert into public.authz_user_group_capabilities (group_id, capability, reason)
         values ($1::uuid, $2, 'E2E cap') on conflict do nothing`,
        [groupId, cap],
      );
    }
    for (const [modCode, roleCode] of moduleRoles) {
      await pool.query(
        `insert into public.authz_user_group_module_roles (group_id, module_code, role_code, reason)
         values ($1::uuid, $2, $3, 'E2E module role') on conflict do nothing`,
        [groupId, modCode, roleCode],
      );
    }
  }

  async function assignGroupByCode(appUserId, groupCode) {
    await pool.query(
      `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason)
       select g.group_id, $1::uuid, 'ADMIN_ASSIGNMENT', 'E2E grant'
         from public.authz_user_groups g where g.code = $2`,
      [appUserId, groupCode],
    );
  }

  async function createRecruiterForUser(spec, recTeamId) {
    const recruiterId = nextUuid();
    await pool.query(
      "insert into public.recruiters (recruiter_id, display_name, active, version) values ($1::uuid, $2, true, 1)",
      [recruiterId, spec.recruiterName ?? spec.name],
    );
    await pool.query(
      "insert into public.recruiter_provider_memberships (recruiter_id, provider_type, valid_from, is_current) values ($1::uuid, 'hrp', '2025-01-01'::date, true)",
      [recruiterId],
    );
    if (recTeamId) {
      await pool.query(
        "insert into public.recruiter_team_memberships (recruiter_id, team_id, valid_from, is_current) values ($1::uuid, $2::uuid, '2025-01-01'::date, true)",
        [recruiterId, recTeamId],
      );
    }
    await pool.query(
      "insert into public.direct_entry_app_user_recruiter_links (app_user_id, recruiter_id, verified, valid_from, is_current) values ($1::uuid, $2::uuid, true, '2025-01-01'::date, true)",
      [spec.app, recruiterId],
    );
    return recruiterId;
  }

  await seedUser(ADMIN, { completeProfile: true, deptKey: "MANAGEMENT_BOD" });
  await assignGroupByCode(ADMIN.app, "SYSTEM_ADMIN");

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
      "insert into public.recruitment_provinces (province_id, province_code, display_name) values ($1::uuid, 'BN_E2E', 'Bắc Ninh') on conflict do nothing",
      [provinceId],
    );
    await pool.query(
      "insert into public.industrial_parks (industrial_park_id, province_id, industrial_park_code, display_name, active) values ($1::uuid, $2::uuid, 'KCN_E2E', 'KCN E2E', true)",
      [parkId, provinceId],
    );
  }

  const teamId = nextUuid();
  await pool.query(
    "insert into public.teams (team_id, department_id, code, display_name, active, version) values ($1::uuid, $2::uuid, 'TEAM_E2E_REC', 'Tổ Tuyển Dụng E2E', true, 1)",
    [teamId, deptByKey.RECRUITMENT],
  );

  const prjMine = "PRJ-HOME-MINE";
  const prjQlda = "PRJ-HOME-QLDA";
  const prjThuan = "PRJ-HOME-THUAN";
  const prjCaseB = "PRJ-HOME-CASEB";
  const vendorId = "VND-HOME-01";
  const collabId = "CTV-HOME-01";
  await pool.query(
    "insert into public.direct_entry_projects (project_id, display_name, active) values ($1, 'Dự án Foxconn Quế Võ', true), ($2, 'Dự án Goertek Nam Sơn', true), ($3, 'Dự án Luxshare Bắc Giang', true), ($4, 'Dự án Canon Tiên Sơn', true)",
    [prjMine, prjQlda, prjThuan, prjCaseB],
  );
  await pool.query(
    "insert into public.vendors (vendor_id, display_name, active) values ($1, 'Đối tác Vendor E2E', true)",
    [vendorId],
  );
  await pool.query(
    "insert into public.collaborators (collaborator_id, display_name, active) values ($1, 'CTV E2E 01', true)",
    [collabId],
  );

  await createCapabilityGroup("E2E_NVTD_CRM", "Nhóm NVTD + CRM Agent", ["entry_own", "submission_create"], {
    deptId: deptByKey.RECRUITMENT,
    moduleRoles: [["crm", "CRM_AGENT"]],
  });
  await createCapabilityGroup("E2E_QLDA", "Nhóm QLDA + CRM Agent", ["entry_own", "submission_create"], {
    deptId: deptByKey.RECRUITMENT,
    moduleRoles: [["crm", "CRM_AGENT"]],
  });
  await createCapabilityGroup(
    "E2E_TEAM_LEAD",
    "Nhóm Trưởng Nhóm",
    ["entry_team", "report_review", "report_analytics_view"],
    { deptId: deptByKey.RECRUITMENT, teamId },
  );
  await createCapabilityGroup("E2E_CRM_MGR", "Nhóm Điều Phối CRM", [], {
    deptId: deptByKey.RECRUITMENT,
    moduleRoles: [["crm", "CRM_MANAGER"]],
  });
  await createCapabilityGroup("E2E_ACCT", "Nhóm Kế Toán Dự Án", [], {
    deptId: deptByKey.ACCOUNTING,
  });
  await createCapabilityGroup("E2E_BOD_FULL", "Nhóm BoD 0-PII", [], {
    deptId: deptByKey.MANAGEMENT_BOD,
    moduleRoles: [
      ["crm", "CRM_BOD_VIEWER"],
      ["vendor_finance", "GLOBAL_VIEWER"],
      ["leave", "LEAVE_ADMIN_BOD_APPROVER"],
    ],
  });
  await createCapabilityGroup("E2E_BOD_CRM_ONLY", "Nhóm BoD CRM Viewer", [], {
    deptId: deptByKey.MANAGEMENT_BOD,
    moduleRoles: [["crm", "CRM_BOD_VIEWER"]],
  });
  await createCapabilityGroup("E2E_STAFF_BASE", "Nhóm Nhân Viên Văn Phòng", [], {
    deptId: deptByKey.ACCOUNTING,
  });

  // Seed persona accounts
  await seedUser(NVTD, { completeProfile: false, deptKey: "RECRUITMENT" });
  await assignGroupByCode(NVTD.app, "E2E_NVTD_CRM");
  const nvtdRecruiterId = await createRecruiterForUser(NVTD, teamId);

  await seedUser(QLDA, { completeProfile: true, deptKey: "RECRUITMENT" });
  await assignGroupByCode(QLDA.app, "E2E_QLDA");
  const qldaRecruiterId = await createRecruiterForUser(QLDA, teamId);
  await pool.query(
    "insert into public.direct_entry_project_manager_assignments (project_id, manager_recruiter_id, is_current) values ($1, $2::uuid, true)",
    [prjQlda, qldaRecruiterId],
  );

  await seedUser(TL, { completeProfile: true, deptKey: "RECRUITMENT" });
  await assignGroupByCode(TL.app, "E2E_TEAM_LEAD");
  const tlRecruiterId = await createRecruiterForUser(TL, teamId);
  await pool.query(
    "insert into public.direct_entry_team_leader_assignments (team_id, leader_app_user_id, leader_recruiter_id, valid_from, is_current) values ($1::uuid, $2::uuid, $3::uuid, $4::date, true)",
    [teamId, TL.app, tlRecruiterId, weekStartVn],
  );

  await seedUser(TEAM_MEMBER, { completeProfile: true, deptKey: "RECRUITMENT" });
  await assignGroupByCode(TEAM_MEMBER.app, "E2E_STAFF_BASE");
  await createRecruiterForUser(TEAM_MEMBER, teamId);

  await seedUser(CRM_MGR, { completeProfile: true, deptKey: "RECRUITMENT" });
  await assignGroupByCode(CRM_MGR.app, "E2E_CRM_MGR");

  await seedUser(OTHER_AGENT, { completeProfile: true, deptKey: "RECRUITMENT" });
  await assignGroupByCode(OTHER_AGENT.app, "E2E_NVTD_CRM");
  const otherRecruiterId = await createRecruiterForUser(OTHER_AGENT, teamId);

  await seedUser(ACCT, { completeProfile: true, deptKey: "ACCOUNTING" });
  await assignGroupByCode(ACCT.app, "E2E_ACCT");
  await pool.query("begin");
  try {
    await pool.query("select pg_catalog.set_config('vendor_finance.admin_write_marker', 'on', true)");
    await pool.query(
      `insert into public.vendor_finance_project_accountants (project_id, accountant_user_id, version, valid_from, assigned_by_user_id, assign_reason)
       values ($1, $2::uuid, 1, $3::date, $4::uuid, 'E2E Acct'), ($5, $2::uuid, 1, $3::date, $4::uuid, 'E2E Acct')`,
      [prjQlda, ACCT.app, weekStartVn, ADMIN.app, prjMine],
    );
    await pool.query("commit");
  } catch (err) {
    await pool.query("rollback").catch(() => {});
    throw err;
  }

  await seedUser(BOD, { completeProfile: true, deptKey: "MANAGEMENT_BOD" });
  await assignGroupByCode(BOD.app, "SYSTEM_ADMIN");
  await assignGroupByCode(BOD.app, "E2E_BOD_FULL");

  await seedUser(BOD_CRM_ONLY, { completeProfile: true, deptKey: "MANAGEMENT_BOD" });
  await assignGroupByCode(BOD_CRM_ONLY.app, "E2E_BOD_CRM_ONLY");

  await seedUser(OFFICE_STAFF, { completeProfile: true, deptKey: null });
  await assignGroupByCode(OFFICE_STAFF.app, "E2E_STAFF_BASE");

  await seedUser(THUAN, { completeProfile: true, deptKey: "RECRUITMENT" });
  await assignGroupByCode(THUAN.app, "E2E_QLDA");
  const thuanRecruiterId = await createRecruiterForUser(THUAN, teamId);
  await pool.query(
    "insert into public.direct_entry_project_manager_assignments (project_id, manager_recruiter_id, is_current) values ($1, $2::uuid, true)",
    [prjThuan, thuanRecruiterId],
  );

  await seedUser(HAYNT, { completeProfile: true, deptKey: "RECRUITMENT" });
  await assignGroupByCode(HAYNT.app, "E2E_NVTD_CRM");

  await seedUser(MAYNT, { completeProfile: true, deptKey: "RECRUITMENT" });
  await assignGroupByCode(MAYNT.app, "E2E_STAFF_BASE");
  await createRecruiterForUser(MAYNT, teamId);

  await seedUser(PARTNER_USER, { withPerson: false });
  await pool.query(
    "insert into public.partner_code_registry (canonical_code, partner_kind, vendor_id) values (lower($1), 'VENDOR', $1) on conflict do nothing",
    [vendorId],
  );
  await pool.query(
    `insert into public.partner_accounts (
       partner_account_id, partner_kind, vendor_id, canonical_code, app_user_id, username,
       account_state, activated_at, must_change_password
     ) values ($1::uuid, 'VENDOR', $2, lower($2), $3::uuid, 'vndhome01', 'ACTIVE', now() - interval '5 minutes', false)
     on conflict (vendor_id) do update
       set app_user_id = excluded.app_user_id, username = excluded.username,
           account_state = excluded.account_state, activated_at = excluded.activated_at,
           must_change_password = excluded.must_change_password`,
    [nextUuid(), vendorId, PARTNER_USER.app],
  );

  await seedUser(WORKER_USER, { withPerson: false });
  await pool.query(
    `insert into public.worker_accounts (
       worker_account_id, cccd_normalized, cccd_last4, internal_login_code, app_user_id, display_name,
       account_state, activated_at, session_revoked_before
     ) values ($1::uuid, '036199887766', '7766', 'nld_00001111222233334444555566667766', $2::uuid, $3, 'ACTIVE', now() - interval '5 minutes', now() - interval '5 minutes')`,
    [nextUuid(), WORKER_USER.app, WORKER_USER.name],
  );

  // Helper to seed worker entry
  let empSeq = 910001;
  let workerSeq = 9100001;
  async function seedWorkerEntry({
    projectId,
    recruiterId,
    entryTeamId,
    createdByUserId,
    fullName,
    cccd,
    firstWorkDate,
    providerType = "hrp",
    vendorIdParam = null,
    collaboratorIdParam = null,
    intakeStatus = "CONFIRMED",
    employmentStatus = "ON",
  }) {
    const candidateId = nextUuid();
    const workerId = nextUuid();
    const subId = nextUuid();
    const entryId = nextUuid();
    const empCode = `hrp-${firstWorkDate.slice(0, 4)}-${String(empSeq++).padStart(6, "0")}`;
    const workerCode = `NLD-${String(workerSeq++).padStart(7, "0")}`;
    const { rows: [reasonRow] } = await pool.query(
      "select reason_id from public.direct_entry_restricted_reasons limit 1",
    );
    let reasonId = reasonRow ? reasonRow.reason_id : null;
    if (!reasonId) {
      reasonId = nextUuid();
      await pool.query(
        "insert into public.direct_entry_restricted_reasons (reason_id, actor_user_id, reason_text) values ($1::uuid, $2::uuid, 'E2E reason')",
        [reasonId, createdByUserId],
      );
    }

    const c = await pool.connect();
    try {
      await c.query("begin");
      await c.query("insert into public.direct_entry_candidates (candidate_id) values ($1::uuid)", [candidateId]);
      await c.query(
        `insert into public.worker_profiles (
           worker_id, worker_code, identity_status, national_id_normalized, national_id_kind,
           display_name, display_name_norm, profile_candidate_id
         ) values ($1::uuid, $2, 'VERIFIED', $3, 'CCCD_12', $4, lower($4), $5::uuid)`,
        [workerId, workerCode, cccd, fullName, candidateId],
      );
      await c.query(
        "insert into public.direct_entry_submissions (submission_id, created_by_user_id, state, submitted_at, version) values ($1::uuid, $2::uuid, 'SUBMITTED', now(), 1)",
        [subId, createdByUserId],
      );
      const details = {
        display_name: fullName,
        date_of_birth: { state: "provided", value: "1995-04-12" },
        national_id: { state: "provided", value: cccd },
        address: { state: "provided", value: "Bắc Ninh" },
        phone: { state: "provided", value: "0987654321" },
      };
      await c.query("alter table public.direct_entries disable trigger user");
      await c.query(
        `insert into public.direct_entries (
           entry_id, submission_id, candidate_id, created_by_user_id, project_id, first_work_date,
           employee_code, worker_details, recruiter_id, team_id, vendor_id, collaborator_id,
           provider_type, labor_type, worker_id, version,
           intake_confirmation_status, intake_confirmed_at
         ) values (
           $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, $6::date,
           $7, $8::jsonb, $9::uuid, $10::uuid, $11, $12,
           $13, 'TEMPORARY', $14::uuid, 1,
           $15, $16
         )`,
        [
          entryId, subId, candidateId, createdByUserId, projectId, firstWorkDate,
          empCode, JSON.stringify(details), recruiterId, entryTeamId, vendorIdParam, collaboratorIdParam,
          providerType, workerId, intakeStatus, intakeStatus === "CONFIRMED" ? new Date() : null,
        ],
      );
      await c.query("alter table public.direct_entries enable trigger user");
      await c.query("alter table public.direct_entry_employment_status_events disable trigger user");
      await c.query(
        `insert into public.direct_entry_employment_status_events (
           entry_id, status, effective_date, version, actor_user_id, reason_id
         ) values ($1::uuid, $2, $3::date, 1, $4::uuid, $5::uuid)`,
        [entryId, employmentStatus, firstWorkDate, createdByUserId, reasonId],
      );
      await c.query("alter table public.direct_entry_employment_status_events enable trigger user");
      await c.query("commit");
    } catch (err) {
      await c.query("rollback").catch(() => {});
      throw err;
    } finally {
      c.release();
    }
    return { entryId, subId, workerId, candidateId, empCode };
  }

  const vendorTeamRes = await pool.query("select public.direct_entry_system_vendor_team_id() as id");
  const vendorTeamId = vendorTeamRes.rows[0].id;
  const vendorRepRecruiterId = nextUuid();
  await pool.query(
    "insert into public.recruiters (recruiter_id, display_name, active, version) values ($1::uuid, 'Đại diện Vendor', true, 1)",
    [vendorRepRecruiterId],
  );

  const wDirectMine = await seedWorkerEntry({
    projectId: prjMine,
    recruiterId: nvtdRecruiterId,
    entryTeamId: teamId,
    createdByUserId: NVTD.app,
    fullName: PII_CANARIES[0],
    cccd: PII_CANARIES[7],
    firstWorkDate: todayVn,
    providerType: "hrp",
    intakeStatus: "CONFIRMED",
  });
  const wPendingMine = await seedWorkerEntry({
    projectId: prjMine,
    recruiterId: nvtdRecruiterId,
    entryTeamId: teamId,
    createdByUserId: NVTD.app,
    fullName: PII_CANARIES[1],
    cccd: PII_CANARIES[8],
    firstWorkDate: todayVn,
    providerType: "hrp",
    intakeStatus: "PENDING",
  });
  await seedWorkerEntry({
    projectId: prjQlda,
    recruiterId: vendorRepRecruiterId,
    entryTeamId: vendorTeamId,
    createdByUserId: QLDA.app,
    fullName: "Công Nhân Kênh Vendor",
    cccd: PII_CANARIES[9],
    firstWorkDate: yesterdayVn,
    providerType: "vendor",
    vendorIdParam: vendorId,
    intakeStatus: "CONFIRMED",
  });
  await seedWorkerEntry({
    projectId: prjMine,
    recruiterId: otherRecruiterId,
    entryTeamId: teamId,
    createdByUserId: OTHER_AGENT.app,
    fullName: "Công Nhân Kênh CTV",
    cccd: "036199000444",
    firstWorkDate: yesterdayVn,
    providerType: "hrp",
    collaboratorIdParam: collabId,
    intakeStatus: "CONFIRMED",
  });

  const cccdRecId = nextUuid();
  await pool.query(
    "insert into public.direct_entry_cccd_reconciliations (entry_id, candidate_id, status, entered_national_id) values ($1::uuid, $2::uuid, 'MISMATCH', $3)",
    [wDirectMine.entryId, wDirectMine.candidateId, PII_CANARIES[7]],
  );
  await pool.query(
    "insert into public.worker_identity_review_holds (hold_id, national_id_normalized, hold_status, hold_reason, source_entry_ids, source_reconciliation_ids) values ($1::uuid, '036199000999', 'OPEN', 'LEGACY_IDENTITY_CONFLICT', array[$2::uuid], array[$3::uuid])",
    [nextUuid(), wDirectMine.entryId, cccdRecId],
  );
  await pool.query(
    `insert into public.worker_identity_transfer_notifications (
       event_key, worker_id, source_entry_id, source_project_id, target_entry_id, target_project_id,
       recipient_app_user_id, worker_display_name, source_project_name, action_summary, deep_link_path, channel_state
     ) values (
       'evt-home-e2e-1', $1::uuid, $2::uuid, $3, $4::uuid, $5,
       $6::uuid, 'Nguyễn Điều Chuyển E2E', 'Dự án Foxconn Quế Võ', 'Điều chuyển dự án', '/direct-entry/workers?scope=managed', 'IN_APP_READY'
     )`,
    [wDirectMine.workerId, wDirectMine.entryId, prjMine, wPendingMine.entryId, prjQlda, QLDA.app],
  );

  await pool.query("begin");
  try {
    await pool.query("select pg_catalog.set_config('recruitment_post.write_marker', 'on', true)");
    await pool.query(
      `insert into public.recruitment_project_briefs (
         brief_id, project_id, industrial_park_id, status, version, published_at, updated_at,
         created_by_app_user_id, updated_by_app_user_id, customer_name,
         job_description, shift_pattern, manager_name, manager_phone,
         gender_requirement, education_requirement, experience_required, accept_former_customer_workers,
         salary_advance_available, weekly_salary_available, ppe_provided,
         require_original_cccd_and_copy, require_certified_resume, require_health_certificate_within_6_months,
         require_photo_3x4, require_degree_or_certificate, require_social_insurance_book, require_other_documents
       ) values (
         $1::uuid, $2, $3::uuid, 'PUBLISHED', 1, now(), now(),
         $4::uuid, $4::uuid, 'Khách hàng Foxconn',
         'Lắp ráp linh kiện điện tử', 'TWO_SHIFTS', 'Quản lý mẫu', '0981111222',
         'ANY', 'NONE', false, true,
         true, false, false,
         true, false, false,
         false, false, false, false
       )`,
      [nextUuid(), prjMine, parkId, NVTD.app],
    );
    await pool.query("commit");
  } catch (err) {
    await pool.query("rollback").catch(() => {});
    throw err;
  }

  // CRM contacts, care cycles, appointments, conversions, disputes, omnichannel inbox
  const cMine = nextUuid();
  const cMineStop = nextUuid();
  const cOther = nextUuid();
  const cPool1 = nextUuid();
  const cPoolVendor = nextUuid();
  const cQldaWeb = nextUuid();
  const cHayAppt = nextUuid();
  for (const [cid, name, phone] of [
    [cMine, PII_CANARIES[2], PII_CANARIES[4]],
    [cMineStop, "Archived Stop Care Lead", "0988111222"],
    [cOther, PII_CANARIES[3], PII_CANARIES[5]],
    [cPool1, "Hồ Sơ Kho Chờ Chung", "0988333444"],
    [cPoolVendor, "Hồ Sơ Kho Vendor Nghỉ", "0988555666"],
    [cQldaWeb, "Ứng Viên Web QLDA", PII_CANARIES[6]],
    [cHayAppt, "Ứng Viên Lịch Hẹn Hà", "0988777999"],
  ]) {
    await pool.query(
      "insert into public.crm_contacts (contact_id, full_name, full_name_norm, full_name_folded) values ($1::uuid, $2, lower($2), lower($2))",
      [cid, name],
    );
    await pool.query(
      "insert into public.crm_contact_phones (contact_id, phone_normalized, is_primary) values ($1::uuid, $2, true)",
      [cid, phone],
    );
  }

  const cycMine = nextUuid();
  const cycMineArchived = nextUuid();
  const cycOther = nextUuid();
  const cycPool1 = nextUuid();
  const cycPoolVendor = nextUuid();
  const cycQlda = nextUuid();
  const cycHayAppt = nextUuid();

  await pool.query(
    `insert into public.crm_care_cycles (
       care_cycle_id, contact_id, stage, latest_source_channel, queue_state, assigned_app_user_id, assigned_at,
       assignment_origin, priority_reclaim_due_at, target_project_id, next_action_due_at,
       last_attempt_at, stop_care_proposed_at, stop_care_proposed_by_app_user_id, stop_care_proposed_note,
       version
     ) values (
       $1::uuid, $2::uuid, 'CONTACTING', 'OFFBOARDING', 'ASSIGNED', $3::uuid, now() - interval '2 hours',
       'PRIORITY_OFFBOARDING_RECRUITER', now() + interval '4 hours', $4, now() - interval '30 minutes',
       now() - interval '3 hours', now() - interval '15 minutes', $3::uuid, 'Đề xuất dừng chăm sóc mẫu',
       1
     )`,
    [cycMine, cMine, NVTD.app, prjMine],
  );
  await pool.query(
    `insert into public.crm_care_cycles (
       care_cycle_id, contact_id, stage, latest_source_channel, queue_state, assigned_app_user_id,
       archived_to_stop_care, stop_care_at, closed_at, version
     ) values ($1::uuid, $2::uuid, 'CLOSED_NO_CONVERT', 'MANUAL', 'CLOSED', $3::uuid, true, now(), now(), 1)`,
    [cycMineArchived, cMineStop, NVTD.app],
  );
  await pool.query(
    `insert into public.crm_care_cycles (
       care_cycle_id, contact_id, stage, latest_source_channel, queue_state, assigned_app_user_id, assigned_at,
       target_project_id, next_action_due_at, version
     ) values ($1::uuid, $2::uuid, 'INTERVIEW_SCHEDULED', 'FACEBOOK', 'ASSIGNED', $3::uuid, now(), $4, now() + interval '2 hours', 1)`,
    [cycOther, cOther, OTHER_AGENT.app, prjQlda],
  );
  await pool.query(
    `insert into public.crm_care_cycles (
       care_cycle_id, contact_id, stage, latest_source_channel, queue_state, assigned_app_user_id, assigned_at,
       assignment_origin, priority_reclaim_due_at, target_project_id, next_action_due_at, version
     ) values ($1::uuid, $2::uuid, 'CONTACTING', 'WEB_PORTAL', 'ASSIGNED', $3::uuid, now(), 'PRIORITY_WEB_PROJECT_PM', now() + interval '6 hours', $4, now() + interval '1 hour', 1)`,
    [cycQlda, cQldaWeb, QLDA.app, prjQlda],
  );
  await pool.query(
    `insert into public.crm_care_cycles (
       care_cycle_id, contact_id, stage, latest_source_channel, queue_state, offboarding_origin_kind, version
     ) values
       ($1::uuid, $2::uuid, 'NEW', 'WEB_PORTAL', 'QUEUED', null, 1),
       ($3::uuid, $4::uuid, 'NEW', 'OFFBOARDING', 'QUEUED', 'VENDOR', 1)`,
    [cycPool1, cPool1, cycPoolVendor, cPoolVendor],
  );
  await pool.query(
    `insert into public.crm_care_cycles (
       care_cycle_id, contact_id, stage, latest_source_channel, queue_state, assigned_app_user_id, assigned_at,
       target_project_id, next_action_due_at, version
     ) values ($1::uuid, $2::uuid, 'INTERVIEW_SCHEDULED', 'FACEBOOK', 'ASSIGNED', $3::uuid, now(), $4, now() + interval '2 hours', 1)`,
    [cycHayAppt, cHayAppt, HAYNT.app, prjQlda],
  );
  await pool.query(
    `insert into public.crm_appointments (
       appointment_id, contact_id, care_cycle_id, appointment_kind, status, scheduled_at, scheduled_date_vn,
       target_project_id, note, created_by_app_user_id
     ) values
       ($1::uuid, $2::uuid, $3::uuid, 'INTERVIEW', 'SCHEDULED', (($7::date::text || ' 14:00:00+07')::timestamptz), $7::date, $5, 'Lịch hẹn NVTD', $4::uuid),
       ($6::uuid, $8::uuid, $9::uuid, 'INTERVIEW', 'SCHEDULED', (($7::date::text || ' 15:30:00+07')::timestamptz), $7::date, $11, 'Lịch hẹn QLDA', $10::uuid),
       ($12::uuid, $13::uuid, $14::uuid, 'INTERVIEW', 'SCHEDULED', (($7::date::text || ' 16:30:00+07')::timestamptz), $7::date, $11, 'Lịch hẹn HayNT', $15::uuid)`,
    [nextUuid(), cMine, cycMine, NVTD.app, prjMine, nextUuid(), todayVn, cOther, cycOther, OTHER_AGENT.app, prjQlda, nextUuid(), cHayAppt, cycHayAppt, HAYNT.app],
  );
  const convId = nextUuid();
  await pool.query(
    `insert into public.crm_conversions (
       conversion_id, contact_id, care_cycle_id, marketing_owner_app_user_id, match_tier, status,
       protection_expires_at, entry_id, target_project_id
     ) values ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'TIER2_HANDOFF_PHONE', 'PENDING_RECONCILE', now() + interval '30 days', $5::uuid, $6)`,
    [convId, cMine, cycMine, NVTD.app, wDirectMine.entryId, prjMine],
  );
  await pool.query(
    `insert into public.crm_attribution_disputes (
       dispute_id, entry_id, care_cycle_id, conversion_id, claimant_app_user_id, status, reason
     ) values ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, 'OPEN', 'Khiếu nại ghi công mẫu đủ mười ký tự')`,
    [nextUuid(), wDirectMine.entryId, cycMine, convId, OTHER_AGENT.app],
  );

  const chAccId = nextUuid();
  await pool.query(
    "insert into public.crm_channel_accounts (channel_account_id, channel_kind, external_account_id, display_name, app_id, active) values ($1::uuid, 'ZALO_OA', 'oa-home-e2e', 'Zalo OA Home', 'zalo-app-home-e2e', true)",
    [chAccId],
  );
  await pool.query(
    `insert into public.crm_conversations (
       conversation_id, channel_account_id, external_user_id, contact_id, care_cycle_id, external_display_name,
       needs_human_attention, handover_mode, human_active_until, unread_count, waiting_agent_reply_since
     ) values
       ($1::uuid, $2::uuid, 'zalo-u-nvtd-1', $3::uuid, $4::uuid, 'Ứng viên Zalo Của Tôi', true, 'HUMAN_TALKING', now() + interval '1 hour', 2, now() - interval '25 minutes'),
       ($5::uuid, $2::uuid, 'zalo-u-unassigned-1', $6::uuid, $7::uuid, 'Hội Thoại Chưa Phân Công', true, 'HUMAN_TALKING', now() + interval '1 hour', 1, now() - interval '20 minutes')`,
    [nextUuid(), chAccId, cMine, cycMine, nextUuid(), cPool1, cycPool1],
  );

  // Leave, explanations, work reports, attendance checkins, bulletins
  await pool.query(
    `insert into public.leave_lots (
       lot_id, app_user_id, leave_year, lot_kind, granted_units, reserved_units, consumed_units, expired_units,
       usable_from_date, source_ref
     ) values ($1::uuid, $2::uuid, extract(year from $3::date)::integer, 'OPENING_CURRENT_YEAR', 24, 0, 4, 0, '2026-01-01'::date, 'bi-home-e2e-lot')`,
    [nextUuid(), OFFICE_STAFF.app, todayVn],
  );

  const reqMember = nextUuid();
  const reqTlSelf = nextUuid();
  await pool.query(
    `insert into public.leave_requests (
       request_id, app_user_id, status, pay_treatment, employment_status_snapshot, unit_kind_snapshot,
       profile_configured_at_submit, requested_units, reason, route_kind, primary_approver_app_user_id, routed_team_id
     ) values
       ($1::uuid, $2::uuid, 'PENDING', 'PAID_LEAVE', 'OFFICIAL', 'RECRUITMENT', true, 2, 'Xin nghỉ phép E2E', 'TEAM_LEADER', $3::uuid, $4::uuid),
       ($5::uuid, $3::uuid, 'PENDING', 'PAID_LEAVE', 'OFFICIAL', 'RECRUITMENT', true, 2, 'TL tự xin phép', 'TEAM_LEADER', $3::uuid, $4::uuid)`,
    [reqMember, TEAM_MEMBER.app, TL.app, teamId, reqTlSelf],
  );
  await pool.query(
    `insert into public.leave_request_days (request_id, app_user_id, leave_date, session_code, half_day_units)
     values
       ($1::uuid, $2::uuid, ($3::date + 2), 'FULL', 2),
       ($4::uuid, $5::uuid, ($3::date + 3), 'FULL', 2)`,
    [reqMember, TEAM_MEMBER.app, todayVn, reqTlSelf, TL.app],
  );

  for (const [idx, u] of [[1, OFFICE_STAFF], [2, TEAM_MEMBER]]) {
    await pool.query(
      `insert into public.attendance_checkins (
         app_user_id, business_date, sequence_in_day, latitude, longitude, accuracy_meters,
         device_claimed_at, captured_at, time_source, time_verified, sync_delay_seconds,
         idempotency_key, request_fingerprint, photo_storage_key, photo_sha256, photo_size_bytes, photo_mime_type
       ) values (
         $1::uuid, $2::date, 1, 21.0285, 105.8542, 12.0,
         now(), now(), 'DEVICE_CLOCK_UNVERIFIED', false, 0,
         $3::uuid, $4, $5, repeat('a', 64), 1024, 'image/jpeg'
       )`,
      [u.app, todayVn, nextUuid(), String(idx).repeat(64), `attendance/home-e2e-${idx}.jpg`],
    );
  }

  await pool.query(
    `insert into public.attendance_explanations (
       explanation_id, app_user_id, business_date, slot_code, slot_index, slot_label, session_code,
       target_time, grace_before_minutes, grace_after_minutes, policy_version_used,
       original_slot_status, related_checkins_snapshot, reason, status, unit_kind_snapshot,
       route_kind, primary_approver_app_user_id, routed_team_id
     ) values (
       $1::uuid, $2::uuid, $3::date, 'SLOT_1', 1, 'Ca 1 sáng', 'AM',
       '08:00', 15, 15, 1,
       'MISSING', '[]'::jsonb, 'Quên chấm công sáng E2E', 'PENDING', 'RECRUITMENT',
       'TEAM_LEADER', $4::uuid, $5::uuid
     )`,
    [nextUuid(), TEAM_MEMBER.app, todayVn, TL.app, teamId],
  );

  const tplId = nextUuid();
  const tplVerId = nextUuid();
  const wrAssignId = nextUuid();
  const wrOblId = nextUuid();
  await pool.query(
    "insert into public.work_report_templates (template_id, template_code, display_name, default_frequency, status, created_by_user_id) values ($1::uuid, 'TPL_HOME_E2E', 'Báo cáo ngày E2E', 'DAILY', 'ACTIVE', $2::uuid)",
    [tplId, ADMIN.app],
  );
  const wrSchema = {
    version: "work-report-schema/1.0",
    sections: [
      {
        section_key: "sec_main",
        label: "Kết quả ngày",
        description: null,
        sort_order: 1,
        fields: [
          {
            field_key: "note_text",
            section_key: "sec_main",
            sort_order: 1,
            label: "Ghi chú",
            description: null,
            field_type: "textarea",
            required: false,
            default_value: null,
            validation: { min_length: 0, max_length: 4000 },
            options: null,
            is_metric: false,
            metric_spec: null,
            is_dimension: false,
          },
        ],
      },
    ],
  };
  await pool.query(
    `insert into public.work_report_template_versions (
       version_id, template_id, version_no, status, requires_review, schema_json, metric_contract_json, schema_checksum, published_at, published_by_user_id
     ) values ($1::uuid, $2::uuid, 1, 'PUBLISHED', true, $3::jsonb, '{"version":"work-report-metrics/1.0","metrics":[]}'::jsonb, repeat('c', 64), now(), $4::uuid)`,
    [tplVerId, tplId, JSON.stringify(wrSchema), ADMIN.app],
  );
  await pool.query(
    `insert into public.work_report_assignments (
       assignment_id, template_id, template_version_id, target_kind, target_team_id, frequency,
       effective_from, state, is_current, assigned_by_user_id
     ) values ($1::uuid, $2::uuid, $3::uuid, 'TEAM', $4::uuid, 'DAILY', $5::date, 'ACTIVE', true, $6::uuid)`,
    [wrAssignId, tplId, tplVerId, teamId, weekStartVn, ADMIN.app],
  );
  await pool.query(
    `insert into public.work_report_obligations (
       obligation_id, template_id, template_version_id, assignment_id, assignee_app_user_id, snapshot_team_id,
       period_type, period_key, period_start_date, period_end_date, due_at, obligation_status
     ) values ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6::uuid, 'DAILY', $7::text, $8::date, $8::date, now() + interval '4 hours', 'ACTIVE')`,
    [wrOblId, tplId, tplVerId, wrAssignId, TEAM_MEMBER.app, teamId, todayVn, todayVn],
  );
  await pool.query(
    `insert into public.work_report_submissions (
       submission_id, obligation_id, template_id, template_version_id, assignee_app_user_id,
       submitted_by_user_id, submitted_team_id, state, first_submitted_at, latest_submitted_at
     ) values ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $5::uuid, $6::uuid, 'PENDING_REVIEW', now(), now())`,
    [nextUuid(), wrOblId, tplId, tplVerId, TEAM_MEMBER.app, teamId],
  );

  await pool.query(
    `insert into public.work_report_obligations (
       obligation_id, template_id, template_version_id, assignment_id, assignee_app_user_id, snapshot_team_id,
       period_type, period_key, period_start_date, period_end_date, due_at, obligation_status
     ) values ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6::uuid, 'DAILY', $7::text, $8::date, $8::date, now() - interval '2 hours', 'ACTIVE')`,
    [nextUuid(), tplId, tplVerId, wrAssignId, THUAN.app, teamId, yesterdayVn, yesterdayVn],
  );

  const bulletinId = nextUuid();
  await pool.query(
    `insert into public.hr_bulletins (
       bulletin_id, title, category, summary, content_sections, status, published_at, created_by, updated_by
     ) values ($1::uuid, 'Thông báo lịch làm việc tháng 12', 'HR_NEWS', 'Tóm tắt bản tin nội bộ E2E', '[{"title":"Chi tiết","body":"Nội dung thông báo mẫu"}]'::jsonb, 'PUBLISHED', now() - interval '1 minute', $2::uuid, $2::uuid)`,
    [bulletinId, ADMIN.app],
  );

  await seedUser(CASE_B_USER, { completeProfile: true, deptKey: "RECRUITMENT" });
  await pool.query(
    `update public.organization_persons p
        set joined_on = ($2::date + 1)
       from public.organization_account_person_links l
      where l.person_id = p.person_id
        and l.app_user_id = $1::uuid`,
    [CASE_B_USER.app, todayVn],
  );
  await assignGroupByCode(CASE_B_USER.app, "E2E_QLDA");
  const caseBRecruiterId = await createRecruiterForUser(CASE_B_USER, teamId);
  await pool.query(
    "insert into public.direct_entry_project_manager_assignments (project_id, manager_recruiter_id, is_current) values ($1, $2::uuid, true)",
    [prjCaseB, caseBRecruiterId],
  );
  await pool.query(
    "insert into public.hr_bulletin_reads (bulletin_id, app_user_id, read_at) values ($1::uuid, $2::uuid, now()) on conflict do nothing",
    [bulletinId, CASE_B_USER.app],
  );

  // Salary advances & Vendor finance
  await pool.query("begin");
  try {
    await pool.query("select pg_catalog.set_config('salary_advance.write_marker', 'on', true)");
    await pool.query("select pg_catalog.set_config('vendor_finance.entry_write_marker', 'on', true)");
    await pool.query("select pg_catalog.set_config('vendor_finance.classify_write_marker', 'on', true)");

    const saRetakeReqId = nextUuid();
    const saRetakeEvId = nextUuid();
    await pool.query(
      `insert into public.salary_advance_requests (
         request_id, project_id, worker_entry_id, requested_amount_vnd, initial_content,
         request_state, evidence_review_state, created_by_user_id, last_activity_at, last_actor_user_id,
         current_evidence_version, current_evidence_event_id, current_evidence_storage_key,
         current_evidence_mime_type, current_evidence_size_bytes, current_evidence_checksum_sha256,
         current_evidence_uploaded_by_user_id, current_evidence_uploaded_at
       ) values
         ($1::uuid, $2, $3::uuid, 1500000, 'Tạm ứng cần bổ sung', 'NEEDS_INFO', 'NOT_UPLOADED', $4::uuid, now(), $4::uuid, 0, null, null, null, null, null, null, null),
         ($5::uuid, $2, $3::uuid, 2000000, 'Tạm ứng chụp lại bill', 'APPROVED', 'RETAKE_REQUIRED', $4::uuid, now(), $4::uuid, 1, $6::uuid, $7, 'image/jpeg', 2048, repeat('d', 64), $4::uuid, now()),
         ($8::uuid, $2, $3::uuid, 1000000, 'Tạm ứng chờ tải ảnh', 'APPROVED', 'NOT_UPLOADED', $4::uuid, now(), $4::uuid, 0, null, null, null, null, null, null, null),
         ($9::uuid, $10, $11::uuid, 1800000, 'Tạm ứng mở chờ kế toán', 'OPEN', 'NOT_UPLOADED', $4::uuid, now(), $4::uuid, 0, null, null, null, null, null, null, null),
         ($12::uuid, $10, $11::uuid, 1200000, 'Tạm ứng tự tạo bởi kế toán', 'OPEN', 'NOT_UPLOADED', $13::uuid, now(), $13::uuid, 0, null, null, null, null, null, null, null)`,
      [
        nextUuid(), prjQlda, wDirectMine.entryId, QLDA.app,
        saRetakeReqId, saRetakeEvId, `salary-advance/requests/${saRetakeReqId}/evidence/${saRetakeEvId}`,
        nextUuid(),
        nextUuid(), prjMine, wDirectMine.entryId,
        nextUuid(), ACCT.app,
      ],
    );

    await pool.query(
      `insert into public.vendor_finance_entries (
         entry_id, partner_kind, vendor_id, ledger_scope, project_id, project_display_name_snapshot,
         responsible_accountant_user_id, responsible_accountant_display_name_snapshot,
         contract_type, vendor_sequence, entry_type, amount_minor, balance_delta_minor,
         balance_before_minor, balance_after_minor, effective_date, due_date, reason, document_no,
         vendor_display_name_snapshot, created_by_user_id, created_by_display_name_snapshot,
         idempotency_key, request_fingerprint
       ) values
         ($1::uuid, 'VENDOR', $2, 'PROJECT_ACCOUNTANT', $3, 'Dự án Goertek Nam Sơn', $4::uuid, $11, 'SEASONAL', 1, 'DEBT_RECORDED', 5000000, 5000000, 0, 5000000, ($6::date - 5), ($6::date - 2), 'Công nợ quá hạn E2E', 'VFIN-2026-991001', 'Đối tác Vendor E2E', $7::uuid, 'Admin', $8::uuid, repeat('e', 64)),
         ($9::uuid, 'VENDOR', $2, 'PROJECT_ACCOUNTANT', $3, 'Dự án Goertek Nam Sơn', $4::uuid, $11, 'SEASONAL', 2, 'DEBT_RECORDED', 3000000, 3000000, 5000000, 8000000, $5::date, $6::date, 'Công nợ đến hạn hôm nay E2E', 'VFIN-2026-991002', 'Đối tác Vendor E2E', $7::uuid, 'Admin', $10::uuid, repeat('f', 64))`,
      [nextUuid(), vendorId, prjQlda, ACCT.app, yesterdayVn, todayVn, ADMIN.app, nextUuid(), nextUuid(), nextUuid(), ACCT.name],
    );
    await pool.query("commit");
  } catch (err) {
    await pool.query("rollback").catch(() => {});
    throw err;
  }

  // Enable portal_enabled maintenance only (BI active) so Card 7 renders maintenance badge
  await pool.query(
    "update public.org_maintenance_settings set portal_enabled = true, portal_message = 'Bảo trì cổng ngoài định kỳ', updated_by = $1::uuid where id = 1",
    [ADMIN.app],
  );

  // Install HRPartner Glass skin & keep topnav layout (so DesktopNav CRM dropdown is directly tested)
  const glassManifest = JSON.parse(
    readFileSync(path.join(WORKSPACE, "src", "lib", "appearance", "skins", "hrpartner-glass.json"), "utf8"),
  );
  await rpcDirect(
    "org_skin_package_install_v1",
    [
      ADMIN.app,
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
      ADMIN.app,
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

    onEvent(sessionId, "Runtime.exceptionThrown", (p) => {
      const err = p?.exceptionDetails?.text || JSON.stringify(p);
      allPageErrors.push(err);
    });
    onEvent(sessionId, "Runtime.consoleAPICalled", (p) => {
      if (p.type === "error") {
        const msg = (p.args || []).map((a) => a.value ?? a.description ?? "").join(" ");
        allConsoleErrors.push(msg);
      }
    });
    onEvent(sessionId, "Network.responseReceived", (p) => {
      const url = p.response?.url || "";
      const status = p.response?.status || 0;
      if (status >= 500) allResponses5xx.push({ url, status });
      if (status === 403) allResponses403.push({ url, status });
    });

    const session = {
      label,
      sessionId,
      allPageErrors,
      allConsoleErrors,
      allResponses5xx,
      allResponses403,
      async setViewport(w, h) {
        await cdp(
          "Emulation.setDeviceMetricsOverride",
          { width: w, height: h, deviceScaleFactor: 1, mobile: w < 500 },
          sessionId,
        );
        await new Promise((r) => setTimeout(r, 250));
      },
      async setColorScheme(mode) {
        await cdp(
          "Emulation.setEmulatedMedia",
          { features: [{ name: "prefers-color-scheme", value: mode }] },
          sessionId,
        );
        await new Promise((r) => setTimeout(r, 200));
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
        })`).catch(() => ({}));
        throw new Error(`Timed out waiting for: ${waitLabel} | diag=${JSON.stringify(diag)}`);
      },
      async waitForText(substr, timeoutMs = 15000) {
        await this.waitForFn(
          `document.body && (document.body.innerText.includes(${JSON.stringify(substr)}) || document.body.textContent.includes(${JSON.stringify(substr)}))`,
          `text "${substr}"`,
          timeoutMs,
        );
      },
      async clickElement(evalElExpr) {
        const rect = await this.evalJs(`(() => {
          const el = ${evalElExpr};
          if (!el) return null;
          el.scrollIntoView({ block: "center", inline: "center" });
          const r = el.getBoundingClientRect();
          return {
            x: Math.round(r.left + r.width / 2),
            y: Math.round(r.top + r.height / 2),
            disabled: Boolean(el.disabled),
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
      async checkForbiddenCopy(surfaceName) {
        const text = await this.evalJs(`document.body?.innerText || ""`);
        const hits = findForbiddenHits(text);
        if (hits.length > 0) {
          throw new Error(`Forbidden copy on ${surfaceName}: ${hits.join(", ")}`);
        }
        return true;
      },
    };
    allSessions.push(session);
    return session;
  }

  // =========================================================================
  // 1. Persona 1: NVTD (`CRM_AGENT`) — MINE-only, Card 0 /profile, Card 3,
  //    CRM 3-item Dropdown, `/crm` -> 307 `/?focus=crm`, `/` <-> `/dashboard`,
  //    `/dashboard?tab=cccd-review`, Smart Quick-Launch pin/unpin persistence
  // =========================================================================
  const tabNvtd = await openSession("nvtd", 1440, 900);
  await tabNvtd.setAuthCookie("nvtd");

  // Direct HTTP 307 check on `/crm`
  const crmRedirectResp = await fetch(`${BI_ORIGIN}/crm`, {
    method: "GET",
    redirect: "manual",
    headers: { Cookie: `sb-127-auth-token=${encodeURIComponent(buildAuthCookieValue("nvtd"))}` },
  });
  const crmRedirectLocation = crmRedirectResp.headers.get("location") || "";

  await tabNvtd.goto(`${BI_ORIGIN}/crm`);
  await tabNvtd.waitForFn(
    `window.location.pathname === "/" && window.location.search.includes("focus=crm") && Boolean(document.querySelector('[data-testid="home-card-crm-operate"]'))`,
    "NVTD /crm redirects to /?focus=crm and loads Card 1",
  );
  await tabNvtd.checkForbiddenCopy("NVTD /?focus=crm");

  const nvtdAudit = await tabNvtd.evalJs(`(() => {
    const body = document.body?.innerText || "";
    const banner = document.querySelector('[data-testid="home-card-profile-banner"]');
    const bannerLink = document.querySelector('[data-testid="profile-banner-link"]');
    const card1 = document.querySelector('[data-testid="home-card-crm-operate"]');
    const card1Text = card1?.innerText || "";
    return {
      hasProfileBanner: Boolean(banner),
      hasEditableBannerCopy:
        (banner?.innerText || "").includes("Cập nhật để hoàn tất hồ sơ cá nhân") &&
        (bannerLink?.innerText || "").includes("Cập nhật hồ sơ"),
      hasAddBioHint: body.includes("+ Thêm Bio cá nhân…"),
      bannerHref: bannerLink?.getAttribute("href"),
      hasCard1: Boolean(card1),
      hasCard2: Boolean(document.querySelector('[data-testid="home-card-crm-manage"]')),
      hasCard3: Boolean(document.querySelector('[data-testid="home-card-recruit-ops"]')),
      hasMineScopeLabel: card1Text.includes("Hồ sơ & hội thoại của tôi"),
      hasOffboardingBadge: Boolean(card1?.querySelector('[data-testid="protection-badge-offboarding"]')),
      hasStopCareBadge: Boolean(card1?.querySelector('[data-testid="stop-care-proposed-badge"]')),
      leakedPool: body.includes("Kho chờ") || body.includes("Tự nhận việc") || body.includes("Hồ Sơ Kho Chờ Chung") || body.includes("Hội Thoại Chưa Phân Công") || body.includes("Archived Stop Care Lead") || body.includes(${JSON.stringify(PII_CANARIES[3])}),
    };
  })()`);

  // Check DesktopNav CRM dropdown has exact 3 entries (no crm-today / re-engagement)
  await tabNvtd.clickElement(`document.querySelector('nav[aria-label="Điều hướng chính"] button[aria-label="CRM"]')`);
  await tabNvtd.waitForFn(
    `Boolean(document.querySelector('[role="menu"]'))`,
    "CRM dropdown menu opened",
  );
  const crmDropdownAudit = await tabNvtd.evalJs(`(() => {
    const items = Array.from(document.querySelectorAll('[role="menu"] [role="menuitem"]'));
    return items.map((el) => ({
      text: (el.innerText || "").trim(),
      href: el.getAttribute("href") || "",
    }));
  })()`);
  await tabNvtd.evalJs(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
  await new Promise((r) => setTimeout(r, 200));

  // Smart Quick-Launch pin/unpin + persistence across reload
  await tabNvtd.clickElement(`document.querySelector('[data-testid="quick-launch-customize-btn"]')`);
  await tabNvtd.waitForFn(
    `Boolean(document.querySelector('[data-testid="quick-launch-pin-option-crm-leads"]'))`,
    "Quick launch customize popover opened",
  );
  await tabNvtd.clickElement(`document.querySelector('[data-testid="quick-launch-pin-option-crm-leads"]')`);
  await tabNvtd.clickElement(`document.querySelector('[data-testid="quick-launch-pin-option-direct-entry"]')`);
  await tabNvtd.evalJs(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
  await tabNvtd.waitForFn(
    `document.querySelector('[data-testid="quick-launch-slot-crm-leads"]')?.getAttribute("data-pinned") === "true" && document.querySelector('[data-testid="quick-launch-slot-direct-entry"]')?.getAttribute("data-pinned") === "true"`,
    "Two quick-launch items pinned",
  );
  await tabNvtd.reload();
  await tabNvtd.waitForFn(
    `document.querySelector('[data-testid="quick-launch-slot-crm-leads"]')?.getAttribute("data-pinned") === "true" && document.querySelector('[data-testid="quick-launch-slot-direct-entry"]')?.getAttribute("data-pinned") === "true"`,
    "Pinned quick-launch items persisted across reload",
  );
  const pinnedPersisted = await tabNvtd.evalJs(`({
    crmLeadsPinned: document.querySelector('[data-testid="quick-launch-slot-crm-leads"]')?.getAttribute("data-pinned"),
    directEntryPinned: document.querySelector('[data-testid="quick-launch-slot-direct-entry"]')?.getAttribute("data-pinned"),
    customizeText: document.querySelector('[data-testid="quick-launch-customize-btn"]')?.innerText?.trim(),
  })`);
  // Unpin direct-entry & verify persistence after reload
  await tabNvtd.clickElement(`document.querySelector('[data-testid="quick-launch-customize-btn"]')`);
  await tabNvtd.waitForFn(
    `Boolean(document.querySelector('[data-testid="quick-launch-pin-option-direct-entry"]'))`,
    "Quick launch customize popover re-opened",
  );
  await tabNvtd.clickElement(`document.querySelector('[data-testid="quick-launch-pin-option-direct-entry"]')`);
  await tabNvtd.evalJs(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
  await tabNvtd.reload();
  await tabNvtd.waitForFn(
    `document.querySelector('[data-testid="quick-launch-slot-crm-leads"]')?.getAttribute("data-pinned") === "true" && document.querySelector('[data-testid="quick-launch-slot-direct-entry"]')?.getAttribute("data-pinned") === "false"`,
    "Unpinned quick-launch item persisted across reload",
  );

  await tabNvtd.screenshot("01-nvtd-home-mine-only-1440.png", "NVTD CRM_AGENT Home MINE-only desktop");

  // Switch `/` <-> `/dashboard` via OverviewModeSwitcher & test `/dashboard?tab=cccd-review` & `/profile`
  await tabNvtd.clickElement(`document.querySelector('[data-testid="overview-mode-switcher"] a[href="/dashboard"]')`);
  await tabNvtd.waitForFn(
    `window.location.pathname === "/dashboard" && Boolean(document.querySelector('[data-testid="overview-mode-switcher"]'))`,
    "Switched from / to /dashboard via OverviewModeSwitcher",
  );
  await tabNvtd.checkForbiddenCopy("NVTD /dashboard");
  await tabNvtd.clickElement(`document.querySelector('[data-testid="overview-mode-switcher"] a[href="/"]')`);
  await tabNvtd.waitForFn(
    `window.location.pathname === "/" && Boolean(document.querySelector('[data-testid="home-workspace"]'))`,
    "Switched back from /dashboard to / via OverviewModeSwitcher",
  );

  // Visit `/profile` via Card 0 link
  await tabNvtd.clickElement(`document.querySelector('[data-testid="profile-banner-link"]')`);
  await tabNvtd.waitForFn(
    `window.location.pathname === "/profile" && (document.body?.innerText || "").includes("Hồ sơ")`,
    "Card 0 Cập nhật hồ sơ navigates cleanly to /profile",
  );
  await tabNvtd.checkForbiddenCopy("NVTD /profile");

  record(
    "1. NVTD (CRM_AGENT) MINE-only + Card 0 /profile + CRM 3-item dropdown + /crm 307 + Quick-Launch persistence + / <-> /dashboard",
    crmRedirectResp.status === 307 &&
      crmRedirectLocation === "/?focus=crm" &&
      nvtdAudit.hasProfileBanner &&
      nvtdAudit.hasEditableBannerCopy &&
      nvtdAudit.hasAddBioHint &&
      nvtdAudit.bannerHref === "/profile" &&
      nvtdAudit.hasCard1 &&
      !nvtdAudit.hasCard2 &&
      nvtdAudit.hasCard3 &&
      nvtdAudit.hasMineScopeLabel &&
      nvtdAudit.hasOffboardingBadge &&
      nvtdAudit.hasStopCareBadge &&
      !nvtdAudit.leakedPool &&
      crmDropdownAudit.length === 2 &&
      crmDropdownAudit.map((x) => x.href).join(",") === "/crm/leads,/crm/inbox" &&
      pinnedPersisted.crmLeadsPinned === "true" &&
      pinnedPersisted.directEntryPinned === "true" &&
      pinnedPersisted.customizeText.includes("2/2"),
    { crmRedirectStatus: crmRedirectResp.status, crmRedirectLocation, nvtdAudit, crmDropdownAudit, pinnedPersisted },
  );

  // =========================================================================
  // 2. Persona 2: QLDA (`Project Manager` + `CRM_AGENT`)
  // =========================================================================
  const tabQlda = await openSession("qlda", 1440, 900);
  await tabQlda.setAuthCookie("qlda");
  await tabQlda.goto(`${BI_ORIGIN}/`);
  await tabQlda.waitForFn(
    `Boolean(document.querySelector('[data-testid="home-card-recruit-ops"]'))`,
    "QLDA Home loaded",
  );
  await tabQlda.checkForbiddenCopy("QLDA /");

  const hasWebBadge = await tabQlda.evalJs(
    `Boolean(document.querySelector('[data-testid="home-card-crm-operate"] [data-testid="protection-badge-web"]'))`,
  );

  // Click "Lịch PV dự án" tab in Card 1 and "Ứng lương dự án" tab in Card 3
  await tabQlda.clickElement(`Array.from(document.querySelectorAll('[data-testid="home-card-crm-operate"] [role="tab"]')).find(b => b.innerText.includes("Lịch PV dự án"))`);
  await tabQlda.waitForText(PII_CANARIES[3]);
  await tabQlda.clickElement(`Array.from(document.querySelectorAll('[data-testid="home-card-recruit-ops"] [role="tab"]')).find(b => b.innerText.includes("Ứng lương dự án"))`);
  await tabQlda.waitForText("Cần chụp lại chứng từ");

  const qldaAudit = await tabQlda.evalJs(`(() => {
    const card1 = document.querySelector('[data-testid="home-card-crm-operate"]');
    const card3 = document.querySelector('[data-testid="home-card-recruit-ops"]');
    const c1Text = card1?.innerText || "";
    const c3Text = card3?.innerText || "";
    return {
      hasWebBadge: ${hasWebBadge},
      hasManagedApptCandidate: c1Text.includes(${JSON.stringify(PII_CANARIES[3])}),
      card3TitlePm: c3Text.includes("Quản lý Dự án & Tuyển dụng"),
      hasTransferLabel: c3Text.includes("Điều chuyển cần cho nghỉ"),
      hasSalaryAdvanceTab: c3Text.includes("Ứng lương dự án"),
      hasWorkerAttendanceTab: c3Text.includes("Chấm công NLĐ"),
    };
  })()`);
  record(
    "2. QLDA sees WEB protection, managed project appointments, transfer alerts & salary advance / worker attendance tabs",
    qldaAudit.hasWebBadge &&
      qldaAudit.hasManagedApptCandidate &&
      qldaAudit.card3TitlePm &&
      qldaAudit.hasTransferLabel &&
      qldaAudit.hasSalaryAdvanceTab &&
      qldaAudit.hasWorkerAttendanceTab,
    qldaAudit,
  );

  // =========================================================================
  // 3. Persona 3: Team Leader (`Nhân sự Phép/Công`) — hot metrics match nav badge
  // =========================================================================
  const tabTl = await openSession("tl", 1440, 900);
  await tabTl.setAuthCookie("tl");
  await tabTl.goto(`${BI_ORIGIN}/`);
  await tabTl.waitForFn(
    `Boolean(document.querySelector('[data-testid="home-card-manager-people"]'))`,
    "Team Leader Home loaded",
  );
  await tabTl.checkForbiddenCopy("Team Leader /");

  // Open `Công & Phép` dropdown in DesktopNav to verify `leave-approvals-nav-badge` matches Card 4
  await tabTl.clickElement(`document.querySelector('nav[aria-label="Điều hướng chính"] button[aria-label="Công & Phép"]')`);
  await tabTl.waitForFn(
    `Boolean(document.querySelector('[data-testid="leave-approvals-nav-badge"]'))`,
    "Leave approvals nav badge rendered",
  );
  const tlNavBadgeText = await tabTl.evalJs(
    `document.querySelector('[data-testid="leave-approvals-nav-badge"]')?.childNodes?.[0]?.textContent?.trim() || ""`,
  );
  await tabTl.evalJs(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
  await new Promise((r) => setTimeout(r, 150));

  const tlAudit = await tabTl.evalJs(`(() => {
    const card4 = document.querySelector('[data-testid="home-card-manager-people"]');
    const kpiBoxes = Array.from(card4?.querySelectorAll('[class*="kpiBox"]') || []).map(el => el.innerText.replace(/\\s+/g, " ").trim());
    const leaveRows = card4?.querySelectorAll('[data-testid="manager-leave-row"]')?.length || 0;
    const text = card4?.innerText || "";
    return {
      kpiBoxes,
      leaveRows,
      hasMemberName: text.includes(${JSON.stringify(TEAM_MEMBER.name)}),
      hasSelfRequestLeak: text.includes(${JSON.stringify(TL.name)}),
      hasExplanationsTab: text.includes("Giải trình công"),
      hasWorkReportsTab: text.includes("Báo cáo CV"),
      hasAttendanceTab: text.includes("Chấm công HRP"),
    };
  })()`);
  const leaveKpiBox = tlAudit.kpiBoxes.find((s) => s.includes("Nghỉ phép chờ duyệt")) || "";
  const leaveKpiCount = leaveKpiBox.replace("Nghỉ phép chờ duyệt", "").trim();

  record(
    "3. Team Leader Card 4 hot metrics match nav badge (`1`), anti-self-approval enforced",
    tlNavBadgeText === "1" &&
      leaveKpiCount === "1" &&
      tlAudit.leaveRows === 1 &&
      tlAudit.hasMemberName &&
      !tlAudit.hasSelfRequestLeak &&
      tlAudit.hasExplanationsTab &&
      tlAudit.hasWorkReportsTab &&
      tlAudit.hasAttendanceTab,
    { tlNavBadgeText, leaveKpiCount, tlAudit },
  );

  // =========================================================================
  // 4. Persona 4: Project Accountant (`Kế toán/Đối tác`) — Card 6
  // =========================================================================
  const tabAcct = await openSession("acct", 1440, 900);
  await tabAcct.setAuthCookie("acct");
  await tabAcct.goto(`${BI_ORIGIN}/`);
  await tabAcct.waitForFn(
    `Boolean(document.querySelector('[data-testid="home-card-partner-finance"]'))`,
    "Project Accountant Home loaded",
  );
  await tabAcct.checkForbiddenCopy("Accountant /");

  const acctAdvText = await tabAcct.evalJs(
    `document.querySelector('[data-testid="home-card-partner-finance"]')?.innerText || ""`,
  );
  await tabAcct.clickElement(`Array.from(document.querySelectorAll('[data-testid="home-card-partner-finance"] [role="tab"]')).find(b => b.innerText.includes("Công nợ Vendor & CTV"))`);
  await tabAcct.waitForText("5.000.000");
  const acctVendorText = await tabAcct.evalJs(
    `document.querySelector('[data-testid="home-card-partner-finance"]')?.innerText || ""`,
  );

  record(
    "4. Project Accountant sees Card 6 Salary Advances & Scoped Vendor Finance (5.000.000 overdue, 3.000.000 due today)",
    acctAdvText.includes("Ứng lương NLĐ & Công nợ Đối tác") &&
      acctAdvText.includes("Theo dự án được phân công phụ trách") &&
      acctAdvText.includes("Chờ quyết định") &&
      acctVendorText.includes("5.000.000") &&
      acctVendorText.includes("3.000.000") &&
      acctVendorText.includes("Đối tác Vendor E2E"),
    { hasAdv: acctAdvText.includes("Chờ quyết định"), hasVendorAmounts: acctVendorText.includes("5.000.000") },
  );

  // =========================================================================
  // 5. Persona 5: CRM Manager — Card 2 with all 4 KPIs
  // =========================================================================
  const tabCrmMgr = await openSession("crmMgr", 1440, 900);
  await tabCrmMgr.setAuthCookie("crmMgr");
  await tabCrmMgr.goto(`${BI_ORIGIN}/`);
  await tabCrmMgr.waitForFn(
    `Boolean(document.querySelector('[data-testid="home-card-crm-manage"]'))`,
    "CRM Manager Home loaded",
  );
  await tabCrmMgr.checkForbiddenCopy("CRM Manager /");

  const crmMgrAudit = await tabCrmMgr.evalJs(`(() => {
    const card2 = document.querySelector('[data-testid="home-card-crm-manage"]');
    const kpiBoxes = Array.from(card2?.querySelectorAll('[class*="kpiBox"]') || []).map(el => el.innerText.replace(/\\s+/g, " ").trim());
    const text = card2?.innerText || "";
    return {
      kpiBoxes,
      hasReconcileKpi: kpiBoxes.some(s => s.includes("Đối soát chờ duyệt") && s.includes("1")),
      hasUnassignedInboxKpi: kpiBoxes.some(s => s.includes("Hộp thư chờ phân công") && s.includes("1")),
      hasSlaTeamKpi: kpiBoxes.some(s => s.includes("Quá 10 phút toàn đội") && s.includes("2")),
      hasCommonPoolKpi: kpiBoxes.some(s => s.includes("Kho chờ phân bổ") && s.includes("2")),
      hasVendorPoolBadge: text.includes("hồ sơ kho NLĐ Vendor nghỉ"),
      hasDisputeBadge: text.includes("khiếu nại ghi công"),
      hasStopCareBadge: text.includes("đề xuất ngừng chăm sóc"),
    };
  })()`);
  record(
    "5. CRM Manager sees Card 2 with all 4 KPIs (Đối soát, Hộp thư chờ phân công, SLA 10p toàn đội, Kho chờ phân bổ)",
    crmMgrAudit.kpiBoxes.length === 4 &&
      crmMgrAudit.hasReconcileKpi &&
      crmMgrAudit.hasUnassignedInboxKpi &&
      crmMgrAudit.hasSlaTeamKpi &&
      crmMgrAudit.hasCommonPoolKpi &&
      crmMgrAudit.hasVendorPoolBadge &&
      crmMgrAudit.hasDisputeBadge &&
      crmMgrAudit.hasStopCareBadge,
    crmMgrAudit,
  );

  // =========================================================================
  // 6. Persona 6: BoD & CRM_BOD_VIEWER — Card 8 Strict 0-PII + `?fresh=1` bypass cache
  // =========================================================================
  const tabBodOnly = await openSession("bodCrmOnly", 1440, 900);
  await tabBodOnly.setAuthCookie("bodCrmOnly");
  await tabBodOnly.goto(`${BI_ORIGIN}/`);
  await tabBodOnly.waitForFn(
    `Boolean(document.querySelector('[data-testid="home-card-bod-0pii"]'))`,
    "CRM_BOD_VIEWER Home loaded",
  );
  const bodOnlyAudit = await tabBodOnly.evalJs(`(() => {
    const card8 = document.querySelector('[data-testid="home-card-bod-0pii"]')?.innerText || "";
    return {
      hasCard8: Boolean(document.querySelector('[data-testid="home-card-bod-0pii"]')),
      hasCard1: Boolean(document.querySelector('[data-testid="home-card-crm-operate"]')),
      hasCard2: Boolean(document.querySelector('[data-testid="home-card-crm-manage"]')),
      card8Text: card8,
    };
  })()`);

  const tabBod = await openSession("bod", 1440, 900);
  await tabBod.setAuthCookie("bod");
  await tabBod.goto(`${BI_ORIGIN}/`);
  await tabBod.waitForFn(
    `Boolean(document.querySelector('[data-testid="home-card-bod-0pii"]'))`,
    "Full BoD Home loaded",
  );
  await tabBod.checkForbiddenCopy("BoD /");
  await tabBod.screenshot("02-bod-0pii-home-1440.png", "BoD 0-PII executive overview on Home");

  // Check `/dashboard?tab=cccd-review` stays intact for BoD/Admin
  await tabBod.goto(`${BI_ORIGIN}/dashboard?tab=cccd-review`);
  await tabBod.waitForFn(
    `window.location.pathname === "/dashboard" && window.location.search.includes("tab=cccd-review") && (document.body?.innerText || "").includes("Rà soát hồ sơ NLĐ")`,
    "BoD /dashboard?tab=cccd-review stays intact",
  );

  // Return to `/` and test `?fresh=1` bypass cache against `/api/home/summary`
  await tabBod.goto(`${BI_ORIGIN}/`);
  await tabBod.waitForFn(
    `Boolean(document.querySelector('[data-testid="home-card-bod-0pii"]'))`,
    "BoD returned to /",
  );

  const bodCookieHeader = `sb-127-auth-token=${encodeURIComponent(buildAuthCookieValue("bod"))}`;
  const apiCached1 = await (
    await fetch(`${BI_ORIGIN}/api/home/summary`, { headers: { Cookie: bodCookieHeader } })
  ).json();
  const initialCycles = apiCached1.data.card_bod_0pii.crm_30d_and_omnichannel.total_cycles_30d;

  // Insert one new CRM care cycle in PG18 while 30s server cache is warm
  const extraCId = nextUuid();
  const extraCycId = nextUuid();
  await pool.query(
    "insert into public.crm_contacts (contact_id, full_name, full_name_norm, full_name_folded) values ($1::uuid, 'Ứng Viên Cache Bypass Test', 'ung vien cache bypass test', 'ung vien cache bypass test')",
    [extraCId],
  );
  await pool.query(
    "insert into public.crm_care_cycles (care_cycle_id, contact_id, stage, latest_source_channel, queue_state, version) values ($1::uuid, $2::uuid, 'NEW', 'MANUAL', 'QUEUED', 1)",
    [extraCycId, extraCId],
  );

  const apiCachedHit = await (
    await fetch(`${BI_ORIGIN}/api/home/summary`, { headers: { Cookie: bodCookieHeader } })
  ).json();
  const apiFreshRes = await fetch(`${BI_ORIGIN}/api/home/summary?fresh=1`, {
    headers: { Cookie: bodCookieHeader },
  });
  const apiFreshJson = await apiFreshRes.json();
  const freshCycles = apiFreshJson.data.card_bod_0pii.crm_30d_and_omnichannel.total_cycles_30d;

  // Also test UI Refresh button (`Làm mới` -> `/api/home/summary?fresh=1`)
  await tabBod.clickElement(`document.querySelector('[data-testid="home-refresh-btn"]')`);
  await tabBod.waitForFn(
    `(document.querySelector('[data-testid="home-card-bod-0pii"]')?.innerText || "").includes(String(${freshCycles}))`,
    "UI Làm mới updated BoD Card 8 via ?fresh=1",
  );

  const bodDomText = await tabBod.evalJs(
    `document.querySelector('[data-testid="home-card-bod-0pii"]')?.innerText || ""`,
  );
  const bodApiStr = JSON.stringify(apiFreshJson.data.card_bod_0pii);
  const bodLeakedCanaries = PII_CANARIES.filter(
    (c) => bodDomText.includes(c) || bodApiStr.includes(c),
  );
  const bodHasPhoneOrEmail =
    /\b0[0-9]{9,11}\b/.test(bodDomText) ||
    /\b0[0-9]{9,11}\b/.test(bodApiStr) ||
    /@/.test(bodDomText) ||
    /@/.test(bodApiStr);

  record(
    "6. BoD & CRM_BOD_VIEWER strict 0-PII + /dashboard?tab=cccd-review intact + ?fresh=1 cache bypass",
    bodOnlyAudit.hasCard8 &&
      !bodOnlyAudit.hasCard1 &&
      !bodOnlyAudit.hasCard2 &&
      bodLeakedCanaries.length === 0 &&
      !bodHasPhoneOrEmail &&
      apiCachedHit.data.card_bod_0pii.crm_30d_and_omnichannel.total_cycles_30d === initialCycles &&
      freshCycles === initialCycles + 1 &&
      (apiFreshRes.headers.get("cache-control") || "").includes("no-store"),
    {
      bodOnlyHasCard8: bodOnlyAudit.hasCard8,
      bodLeakedCanaries,
      bodHasPhoneOrEmail,
      initialCycles,
      cachedHitCycles: apiCachedHit.data.card_bod_0pii.crm_30d_and_omnichannel.total_cycles_30d,
      freshCycles,
    },
  );

  // =========================================================================
  // 7. Persona 7: Full Admin (`SYSTEM_ADMIN`) — Card 7 + Office Staff
  // =========================================================================
  const tabAdmin = await openSession("admin", 1440, 900);
  await tabAdmin.setAuthCookie("admin");
  await tabAdmin.goto(`${BI_ORIGIN}/`);
  await tabAdmin.waitForFn(
    `Boolean(document.querySelector('[data-testid="home-card-admin"]'))`,
    "Full Admin Home loaded",
  );
  await tabAdmin.checkForbiddenCopy("Admin /");

  const adminAudit = await tabAdmin.evalJs(`(() => {
    const card7 = document.querySelector('[data-testid="home-card-admin"]');
    const text = card7?.innerText || "";
    return {
      hasCard7: Boolean(card7),
      hasMaintenanceNotice: text.includes("Đang bật chế độ bảo trì") && text.includes("Cổng việc làm & đối tác"),
      hasActiveUsersKpi: text.includes("Tài khoản hoạt động"),
      hasReviewHoldsKpi: text.includes("Hồ sơ tạm giữ rà soát"),
      hasCccdReviewKpi: text.includes("Rà soát CCCD"),
      hasUnlinkedUsersKpi: text.includes("Tài khoản chưa liên kết"),
    };
  })()`);

  // Verify Full Admin DesktopNav CRM dropdown has exact 3 entries (crm-leads, crm-inbox, crm-management)
  await tabAdmin.clickElement(`document.querySelector('nav[aria-label="Điều hướng chính"] button[aria-label="CRM"]')`);
  await tabAdmin.waitForFn(
    `Boolean(document.querySelector('[role="menu"]'))`,
    "Admin CRM dropdown menu opened",
  );
  const adminCrmDropdown = await tabAdmin.evalJs(`(() => {
    const items = Array.from(document.querySelectorAll('[role="menu"] [role="menuitem"]'));
    return items.map((el) => ({
      text: (el.innerText || "").trim(),
      href: el.getAttribute("href") || "",
    }));
  })()`);
  await tabAdmin.evalJs(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
  await new Promise((r) => setTimeout(r, 150));

  const tabStaff = await openSession("officeStaff", 1440, 900);
  await tabStaff.setAuthCookie("officeStaff");
  await tabStaff.goto(`${BI_ORIGIN}/`);
  await tabStaff.waitForFn(
    `Boolean(document.querySelector('[data-testid="home-office-layout"]'))`,
    "Office Staff balanced 2-column layout loaded",
  );
  const staffAudit = await tabStaff.evalJs(`(() => ({
    hasOfficeLayout: Boolean(document.querySelector('[data-testid="home-office-layout"]')),
    hasCard5: Boolean(document.querySelector('[data-testid="home-card-attendance-self"]')),
    hasSwitcher: Boolean(document.querySelector('[data-testid="overview-mode-switcher"]')),
    profileBannerHidden: !document.querySelector('[data-testid="home-card-profile-banner"]'),
    hasHeroBio: (document.body?.innerText || "").includes("Chuyên viên nhân sự"),
  }))()`);

  record(
    "7. Full Admin sees Card 7 & 3-item CRM dropdown + Office Staff sees balanced layout without OverviewModeSwitcher",
    adminAudit.hasCard7 &&
      adminAudit.hasMaintenanceNotice &&
      adminAudit.hasActiveUsersKpi &&
      adminAudit.hasReviewHoldsKpi &&
      adminAudit.hasCccdReviewKpi &&
      adminAudit.hasUnlinkedUsersKpi &&
      adminCrmDropdown.length === 3 &&
      adminCrmDropdown.map((x) => x.href).join(",") === "/crm/leads,/crm/inbox,/crm/management" &&
      staffAudit.hasOfficeLayout &&
      staffAudit.hasCard5 &&
      !staffAudit.hasSwitcher &&
      staffAudit.profileBannerHidden &&
      staffAudit.hasHeroBio,
    { adminAudit, adminCrmDropdown, staffAudit },
  );

  // =========================================================================
  // 8. External Boundaries: `worker_account` -> `<AccessDenied />`, `partner_account` -> `/partner`
  // =========================================================================
  // Reset portal maintenance flag before testing partner portal redirect so /partner loads 200 without 503
  await pool.query(
    "update public.org_maintenance_settings set portal_enabled = false, updated_by = $1::uuid where id = 1",
    [ADMIN.app],
  );
  const workerCookie = `sb-127-auth-token=${encodeURIComponent(buildAuthCookieValue("worker"))}`;
  const workerRootResp = await fetch(`${BI_ORIGIN}/`, {
    method: "GET",
    redirect: "manual",
    headers: { Cookie: workerCookie },
  });
  const workerRootHtml = await workerRootResp.text();
  const workerApiResp = await fetch(`${BI_ORIGIN}/api/home/summary`, {
    headers: { Cookie: workerCookie },
  });
  const tabWorker = await openSession("worker", 1440, 900);
  await tabWorker.setAuthCookie("worker");
  await tabWorker.goto(`${BI_ORIGIN}/`);
  await tabWorker.waitForFn(
    `Boolean(document.querySelector('[role="alert"]'))`,
    "Worker on / sees AccessDenied alert",
  );
  const workerDom = await tabWorker.evalJs(`({
    pathname: window.location.pathname,
    alertText: document.querySelector('[role="alert"]')?.innerText || "",
    hasHomeWorkspace: Boolean(document.querySelector('[data-testid="home-workspace"]')),
  })`);

  const partnerCookie = `sb-127-auth-token=${encodeURIComponent(buildAuthCookieValue("partner"))}`;
  const partnerRootResp = await fetch(`${BI_ORIGIN}/`, {
    method: "GET",
    redirect: "manual",
    headers: { Cookie: partnerCookie },
  });
  const partnerRootLoc = partnerRootResp.headers.get("location") || "";
  const partnerApiResp = await fetch(`${BI_ORIGIN}/api/home/summary`, {
    headers: { Cookie: partnerCookie },
  });
  const tabPartner = await openSession("partner", 1440, 900);
  await tabPartner.setAuthCookie("partner");
  await tabPartner.goto(`${BI_ORIGIN}/`);
  await tabPartner.waitForFn(
    `window.location.pathname.startsWith("/partner")`,
    "Partner on / redirected to /partner",
  );
  const partnerFinalPath = await tabPartner.evalJs(`window.location.pathname`);

  record(
    "8. External boundary: worker_account receives <AccessDenied /> (not 404 /worker/profile) & partner_account redirects to /partner",
    workerRootResp.status === 200 &&
      workerRootHtml.includes("Bạn không có quyền truy cập") &&
      workerApiResp.status === 403 &&
      workerDom.pathname === "/" &&
      workerDom.alertText.includes("Bạn không có quyền truy cập") &&
      !workerDom.hasHomeWorkspace &&
      partnerRootResp.status === 307 &&
      partnerRootLoc === "/partner" &&
      partnerApiResp.status === 403 &&
      partnerFinalPath.startsWith("/partner"),
    {
      workerStatus: workerRootResp.status,
      workerApiStatus: workerApiResp.status,
      workerDom,
      partnerStatus: partnerRootResp.status,
      partnerRootLoc,
      partnerApiStatus: partnerApiResp.status,
      partnerFinalPath,
    },
  );

  // =========================================================================
  // 9. UAT Case A (Đỗ Đức Thuận: CRM P2 + Recruit P2 + Attendance P0) & Case B (All 3 P2)
  // =========================================================================
  const thuanCookie = `sb-127-auth-token=${encodeURIComponent(buildAuthCookieValue("thuan"))}`;
  const thuanApiJson = await (
    await fetch(`${BI_ORIGIN}/api/home/summary?fresh=1`, { headers: { Cookie: thuanCookie } })
  ).json();

  const tabThuan = await openSession("thuan", 1440, 900);
  await tabThuan.setAuthCookie("thuan");
  await tabThuan.goto(`${BI_ORIGIN}/`);
  await tabThuan.waitForFn(
    `Boolean(document.querySelector('[data-testid="home-two-column-layout"]')) && Boolean(document.querySelector('[data-testid="home-card-recruit-ops"]'))`,
    "Case A Đỗ Đức Thuận two-column layout loaded",
  );
  await tabThuan.checkForbiddenCopy("Case A Đỗ Đức Thuận /");

  const thuanDomAudit = await tabThuan.evalJs(`(() => {
    const heroTitle = document.querySelector('h1')?.innerText || "";
    const layout = document.querySelector('[data-testid="home-two-column-layout"]');
    const mainCol = document.querySelector('[data-testid="home-main-column"]');
    const sideCol = document.querySelector('[data-testid="home-side-column"]');
    const cardCrm = mainCol?.querySelector('[data-testid="home-card-crm-operate"]');
    const cardRecruit = mainCol?.querySelector('[data-testid="home-card-recruit-ops"]');
    const cardSelf = sideCol?.querySelector('[data-testid="home-card-attendance-self"]');
    const quietSection = document.querySelector('[data-testid="home-quiet-section"]');
    const quietBars = document.querySelectorAll('[data-testid^="home-quiet-"]').length;
    const workspaceText = document.querySelector('[data-testid="home-workspace"]')?.innerText || "";
    const bodyText = document.body?.innerText || "";
    const mainRect = mainCol?.getBoundingClientRect();
    const sideRect = sideCol?.getBoundingClientRect();
    return {
      heroTitle,
      leakedLoginCode: workspaceText.includes("thuandd.td"),
      hasTwoColumnLayout: Boolean(layout),
      hasMainCol: Boolean(mainCol),
      hasSideCol: Boolean(sideCol),
      crmInMainExpanded: Boolean(cardCrm),
      recruitInMainExpanded: Boolean(cardRecruit),
      selfInSideExpanded: Boolean(cardSelf),
      hasNhapHoSoBtn: Array.from(cardRecruit?.querySelectorAll('a[href="/direct-entry"]') || []).some((a) => (a.innerText || "").includes("+ Nhập hồ sơ")),
      hasCrmLeadsBtn: Array.from(cardCrm?.querySelectorAll('a[href="/crm/leads"]') || []).some((a) => (a.innerText || "").includes("Hồ sơ & CS")),
      hasQuietSection: Boolean(quietSection),
      quietBars,
      hiddenInKhongCoViecTonDong: bodyText.includes("Không có việc tồn đọng"),
      mainRect: mainRect ? { width: Math.round(mainRect.width * 10) / 10, height: Math.round(mainRect.height * 10) / 10 } : null,
      sideRect: sideRect ? { width: Math.round(sideRect.width * 10) / 10, height: Math.round(sideRect.height * 10) / 10 } : null,
    };
  })()`);

  const caseBCookie = `sb-127-auth-token=${encodeURIComponent(buildAuthCookieValue("caseB"))}`;
  const caseBApiJson = await (
    await fetch(`${BI_ORIGIN}/api/home/summary?fresh=1`, { headers: { Cookie: caseBCookie } })
  ).json();

  const tabCaseB = await openSession("caseB", 1440, 900);
  await tabCaseB.setAuthCookie("caseB");
  await tabCaseB.goto(`${BI_ORIGIN}/`);
  await tabCaseB.waitForFn(
    `Boolean(document.querySelector('[data-testid="home-two-column-layout"]')) && Boolean(document.querySelector('[data-testid="home-card-attendance-self"]'))`,
    "Case B all-P2 two-column layout loaded",
  );
  await tabCaseB.checkForbiddenCopy("Case B /");

  const caseBDomAudit = await tabCaseB.evalJs(`(() => {
    const mainCol = document.querySelector('[data-testid="home-main-column"]');
    const sideCol = document.querySelector('[data-testid="home-side-column"]');
    const cardCrm = mainCol?.querySelector('[data-testid="home-card-crm-operate"]');
    const cardRecruit = mainCol?.querySelector('[data-testid="home-card-recruit-ops"]');
    const cardSelf = sideCol?.querySelector('[data-testid="home-card-attendance-self"]');
    const mainRect = mainCol?.getBoundingClientRect();
    const sideRect = sideCol?.getBoundingClientRect();
    const bodyText = document.body?.innerText || "";
    return {
      hasTwoColumnLayout: Boolean(document.querySelector('[data-testid="home-two-column-layout"]')),
      crmInMainExpanded: Boolean(cardCrm),
      recruitInMainExpanded: Boolean(cardRecruit),
      selfInSideExpanded: Boolean(cardSelf),
      hasNhapHoSoBtn: Array.from(cardRecruit?.querySelectorAll('a[href="/direct-entry"]') || []).some((a) => (a.innerText || "").includes("+ Nhập hồ sơ")),
      hasCrmLeadsBtn: Array.from(cardCrm?.querySelectorAll('a[href="/crm/leads"]') || []).some((a) => (a.innerText || "").includes("Hồ sơ & CS")),
      hasQuietSection: Boolean(document.querySelector('[data-testid="home-quiet-section"]')),
      quietBars: document.querySelectorAll('[data-testid^="home-quiet-"]').length,
      hiddenInKhongCoViecTonDong: bodyText.includes("Không có việc tồn đọng"),
      mainRect: mainRect ? { width: Math.round(mainRect.width * 10) / 10, height: Math.round(mainRect.height * 10) / 10 } : null,
      sideRect: sideRect ? { width: Math.round(sideRect.width * 10) / 10, height: Math.round(sideRect.height * 10) / 10 } : null,
    };
  })()`);

  const caseACrmP2 =
    thuanApiJson?.data?.card_crm_operate?.overdue_count === 0 &&
    thuanApiJson?.data?.card_crm_operate?.due_today_count === 0 &&
    thuanApiJson?.data?.card_crm_operate?.sla_breached_count === 0 &&
    thuanApiJson?.data?.card_crm_operate?.total_active_count === 0;
  const caseARecruitP2 =
    thuanApiJson?.data?.card_recruit_ops?.pending_confirmation_count === 0 &&
    thuanApiJson?.data?.card_recruit_ops?.cccd_needs_review_count === 0 &&
    thuanApiJson?.data?.card_recruit_ops?.transfer_unread_count === 0 &&
    thuanApiJson?.data?.card_recruit_ops?.my_open_posts_count === 0;
  const caseASelfP0 = (thuanApiJson?.data?.card_attendance_self?.my_work_reports?.overdue_count ?? 0) >= 1;

  const caseBAllP2 =
    caseBApiJson?.data?.card_crm_operate?.total_active_count === 0 &&
    caseBApiJson?.data?.card_crm_operate?.overdue_count === 0 &&
    caseBApiJson?.data?.card_recruit_ops?.pending_confirmation_count === 0 &&
    caseBApiJson?.data?.card_recruit_ops?.cccd_needs_review_count === 0 &&
    caseBApiJson?.data?.card_recruit_ops?.transfer_unread_count === 0 &&
    caseBApiJson?.data?.card_attendance_self?.my_work_reports?.overdue_count === 0 &&
    caseBApiJson?.data?.card_attendance_self?.my_work_reports?.rejected_count === 0 &&
    caseBApiJson?.data?.card_attendance_self?.my_work_reports?.active_count === 0 &&
    caseBApiJson?.data?.card_attendance_self?.bulletins?.unread_count === 0 &&
    caseBApiJson?.data?.card_attendance_self?.my_explanations?.today_eligible_missing_or_late_count === 0;

  record(
    "9. UAT Case A (Đỗ Đức Thuận: CRM P2 + Recruit P2 + Attendance P0) & Case B (all 3 P2): 0 empty columns, expanded cards, 0 quiet hide",
    thuanApiJson?.data?.actor?.display_name === "Đỗ Đức Thuận" &&
      caseACrmP2 &&
      caseARecruitP2 &&
      caseASelfP0 &&
      thuanDomAudit.heroTitle.includes("Xin chào, Đỗ Đức Thuận") &&
      !thuanDomAudit.leakedLoginCode &&
      thuanDomAudit.hasTwoColumnLayout &&
      thuanDomAudit.crmInMainExpanded &&
      thuanDomAudit.recruitInMainExpanded &&
      thuanDomAudit.selfInSideExpanded &&
      thuanDomAudit.hasNhapHoSoBtn &&
      thuanDomAudit.hasCrmLeadsBtn &&
      !thuanDomAudit.hasQuietSection &&
      thuanDomAudit.quietBars === 0 &&
      !thuanDomAudit.hiddenInKhongCoViecTonDong &&
      thuanDomAudit.mainRect?.width > 240 &&
      thuanDomAudit.mainRect?.height > 120 &&
      thuanDomAudit.sideRect?.width > 240 &&
      thuanDomAudit.sideRect?.height > 120 &&
      caseBAllP2 &&
      caseBDomAudit.hasTwoColumnLayout &&
      caseBDomAudit.crmInMainExpanded &&
      caseBDomAudit.recruitInMainExpanded &&
      caseBDomAudit.selfInSideExpanded &&
      caseBDomAudit.hasNhapHoSoBtn &&
      caseBDomAudit.hasCrmLeadsBtn &&
      !caseBDomAudit.hasQuietSection &&
      caseBDomAudit.quietBars === 0 &&
      !caseBDomAudit.hiddenInKhongCoViecTonDong &&
      caseBDomAudit.mainRect?.width > 240 &&
      caseBDomAudit.mainRect?.height > 120 &&
      caseBDomAudit.sideRect?.width > 240 &&
      caseBDomAudit.sideRect?.height > 120,
    { thuanDomAudit, caseBDomAudit, caseACrmP2, caseARecruitP2, caseASelfP0, caseBAllP2, caseBAttendanceSelf: caseBApiJson?.data?.card_attendance_self },
  );

  // =========================================================================
  // 10. Real Full Name Priority (`haynt.td` -> `Nguyễn Thị Hà`, `maynt.td` -> `Nguyễn Thị Mây`,
  //     and `managed_project_appointments[].assigned_display_name` -> `Nguyễn Thị Hà`)
  // =========================================================================
  const tabHay = await openSession("haynt", 1440, 900);
  await tabHay.setAuthCookie("haynt");
  await tabHay.goto(`${BI_ORIGIN}/`);
  await tabHay.waitForFn(
    `(document.querySelector('h1')?.innerText || "").includes("Xin chào,")`,
    "HAYNT Home loaded",
  );
  const hayDom = await tabHay.evalJs(`({
    heroTitle: document.querySelector('h1')?.innerText || "",
    leakedCode: (document.querySelector('[data-testid="home-workspace"]')?.innerText || "").includes("haynt.td"),
  })`);

  const tabMay = await openSession("maynt", 1440, 900);
  await tabMay.setAuthCookie("maynt");
  await tabMay.goto(`${BI_ORIGIN}/`);
  await tabMay.waitForFn(
    `(document.querySelector('h1')?.innerText || "").includes("Xin chào,")`,
    "MAYNT Home loaded",
  );
  const mayDom = await tabMay.evalJs(`({
    heroTitle: document.querySelector('h1')?.innerText || "",
    leakedCode: (document.querySelector('[data-testid="home-workspace"]')?.innerText || "").includes("maynt.td"),
  })`);

  const qldaCookie = `sb-127-auth-token=${encodeURIComponent(buildAuthCookieValue("qlda"))}`;
  const qldaSummaryJson = await (
    await fetch(`${BI_ORIGIN}/api/home/summary?fresh=1`, { headers: { Cookie: qldaCookie } })
  ).json();
  const hayApptItem = (qldaSummaryJson?.data?.card_crm_operate?.managed_project_appointments || []).find(
    (a) => a.assigned_app_user_id === HAYNT.app,
  );

  await tabQlda.reload();
  await tabQlda.waitForFn(
    `Boolean(document.querySelector('[data-testid="home-card-crm-operate"]'))`,
    "QLDA Home reloaded for appointment name check",
  );
  await tabQlda.clickElement(`Array.from(document.querySelectorAll('[data-testid="home-card-crm-operate"] [role="tab"]')).find(b => b.innerText.includes("Lịch PV dự án"))`);
  await tabQlda.waitForText("Nguyễn Thị Hà");
  const qldaApptDom = await tabQlda.evalJs(`(() => {
    const card1Text = document.querySelector('[data-testid="home-card-crm-operate"]')?.innerText || "";
    return {
      hasFullName: card1Text.includes("Phụ trách: Nguyễn Thị Hà"),
      leakedLoginCode: card1Text.includes("haynt.td"),
    };
  })()`);

  record(
    "10. Real full names replace login-like codes (haynt.td -> Nguyễn Thị Hà, maynt.td -> Nguyễn Thị Mây, QLDA appointment assignee)",
    hayDom.heroTitle.includes("Xin chào, Nguyễn Thị Hà") &&
      !hayDom.leakedCode &&
      mayDom.heroTitle.includes("Xin chào, Nguyễn Thị Mây") &&
      !mayDom.leakedCode &&
      hayApptItem?.assigned_display_name === "Nguyễn Thị Hà" &&
      qldaApptDom.hasFullName &&
      !qldaApptDom.leakedLoginCode,
    { hayDom, mayDom, hayApptItem, qldaApptDom },
  );

  // =========================================================================
  // 11. Dual-Skin × 4-Viewport + Sidebar (`1280×800`) `getBoundingClientRect()` & Responsive Matrix:
  //     - Case Đỗ Đức Thuận: 2 skins (`hr-partner`, `hrpartner-glass`) ×
  //       (`1440×900` TopNav, `1280×800` TopNav, `1280×800` Sidebar, `1024×768` TopNav, `390×844` Mobile)
  //       verifying desktop column `width > 240` & `height > 120`, `overflowPx === 0`, mobile touch >= 44px
  //     - Admin: 2 skins × 2 modes (`light`, `dark`) × 3 viewports (`1440×900`, `1024×768`, `390×844`)
  // =========================================================================
  const adminCookie = `sb-127-auth-token=${encodeURIComponent(buildAuthCookieValue("admin"))}`;
  async function setOrgLayoutMode(layoutId) {
    const getRes = await fetch(`${BI_ORIGIN}/api/admin/settings/appearance`, {
      headers: { Cookie: adminCookie },
    });
    const getJson = await getRes.json();
    assert.equal(getRes.status, 200, `GET appearance failed: ${JSON.stringify(getJson)}`);
    const theme = getJson.data.theme;
    const postRes = await fetch(`${BI_ORIGIN}/api/admin/settings/appearance/theme`, {
      method: "POST",
      headers: {
        Cookie: adminCookie,
        "Content-Type": "application/json",
        Origin: BI_ORIGIN,
      },
      body: JSON.stringify({
        expected_version: theme.version,
        layout_id: layoutId,
        default_theme_id: theme.defaultThemeId,
        enabled_theme_ids: theme.enabledThemeIds,
        allow_user_theme_override: theme.allowUserThemeOverride,
      }),
    });
    const postJson = await postRes.json();
    assert.equal(postRes.status, 200, `POST appearance theme (${layoutId}) failed: ${JSON.stringify(postJson)}`);
    return postJson.data.theme;
  }

  const thuanColumnRects = [];
  const THUAN_CASES = [
    { name: "1440x900", w: 1440, h: 900, layout: "topnav", shotSlug: "1440", shotDesc: "1440x900" },
    { name: "1280x800", w: 1280, h: 800, layout: "topnav", shotSlug: null, shotDesc: null },
    { name: "1280x800-sidebar", w: 1280, h: 800, layout: "sidebar", shotSlug: "sidebar-1280", shotDesc: "sidebar 1280x800" },
    { name: "1024x768", w: 1024, h: 768, layout: "topnav", shotSlug: "1024", shotDesc: "1024x768" },
    { name: "390x844", w: 390, h: 844, layout: "topnav", shotSlug: "390", shotDesc: "390x844 mobile" },
  ];

  await tabThuan.setColorScheme("light");
  try {
    let shotSeq = 7;
    for (const skin of ["hr-partner", "hrpartner-glass"]) {
      await tabThuan.evalJs(`localStorage.setItem("mini-bi-theme", ${JSON.stringify(skin)})`);
      await tabThuan.reload();
      await tabThuan.waitForFn(
        `document.documentElement.getAttribute("data-theme") === ${JSON.stringify(skin)}`,
        `Thuan skin ${skin} active`,
      );

      let currentLayout = "topnav";
      for (const tc of THUAN_CASES) {
        if (tc.layout !== currentLayout) {
          await setOrgLayoutMode(tc.layout);
          currentLayout = tc.layout;
        }
        await tabThuan.setViewport(tc.w, tc.h);
        await tabThuan.reload();
        await tabThuan.waitForFn(
          `document.documentElement.getAttribute("data-theme") === ${JSON.stringify(skin)} && document.querySelector('[data-bi-layout]')?.getAttribute('data-bi-layout') === ${JSON.stringify(tc.layout)} && Boolean(document.querySelector('[data-testid="home-two-column-layout"]'))`,
          `Thuan ${skin} ${tc.name} ready`,
        );
        await new Promise((r) => setTimeout(r, 250));

        const m = await tabThuan.evalJs(`(() => {
          const overflowPx = Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth);
          const mainEl = document.querySelector('[data-testid="home-main-column"]');
          const sideEl = document.querySelector('[data-testid="home-side-column"]');
          const sidebarEl = document.querySelector('aside[data-bi-chrome="sidebar"]');
          const mainR = mainEl?.getBoundingClientRect();
          const sideR = sideEl?.getBoundingClientRect();
          const sidebarR = sidebarEl?.getBoundingClientRect();
          const touchTargets = Array.from(
            document.querySelectorAll('[data-testid="home-workspace"] a[data-home-touch="true"], [data-testid="home-workspace"] button[data-home-touch="true"], [data-testid="home-workspace"] [role="tab"]')
          )
            .map((el) => {
              const r = el.getBoundingClientRect();
              const style = window.getComputedStyle(el);
              return {
                text: (el.innerText || "").trim().slice(0, 32),
                width: Math.round(r.width * 10) / 10,
                height: Math.round(r.height * 10) / 10,
                visible: r.width > 0 && r.height > 0 && style.display !== "none" && style.visibility !== "hidden",
              };
            })
            .filter((t) => t.visible);
          return {
            theme: document.documentElement.getAttribute("data-theme"),
            layout: document.querySelector('[data-bi-layout]')?.getAttribute('data-bi-layout') || null,
            sidebarWidth: sidebarR ? Math.round(sidebarR.width * 10) / 10 : 0,
            overflowPx,
            mainColumn: mainR ? { width: Math.round(mainR.width * 10) / 10, height: Math.round(mainR.height * 10) / 10 } : null,
            sideColumn: sideR ? { width: Math.round(sideR.width * 10) / 10, height: Math.round(sideR.height * 10) / 10 } : null,
            undersizedMobile: touchTargets.filter((t) => t.height < 43.5),
          };
        })()`);

        const row = {
          actor: "thuan",
          skin,
          colorMode: "light",
          viewport: tc.name,
          ...m,
        };
        thuanColumnRects.push(row);
        matrixMetrics.push(row);

        if (tc.shotSlug) {
          const prefix = String(shotSeq++).padStart(2, "0");
          const skinSlug = skin === "hr-partner" ? "hrpartner" : "glass";
          await tabThuan.screenshot(
            `${prefix}-thuan-${skinSlug}-${tc.shotSlug}.png`,
            `Case Do Duc Thuan ${skin} ${tc.shotDesc}`,
          );
        }
      }
      if (currentLayout !== "topnav") {
        await setOrgLayoutMode("topnav");
      }
    }
  } finally {
    await setOrgLayoutMode("topnav").catch(() => {});
  }

  const VIEWPORTS = [
    { name: "1440x900", w: 1440, h: 900 },
    { name: "1024x768", w: 1024, h: 768 },
    { name: "390x844", w: 390, h: 844 },
  ];

  await tabAdmin.goto(`${BI_ORIGIN}/`);
  await tabAdmin.waitForFn(`Boolean(document.querySelector('[data-testid="home-workspace"]'))`, "Admin Home ready for matrix");

  for (const skin of ["hr-partner", "hrpartner-glass"]) {
    await tabAdmin.evalJs(`localStorage.setItem("mini-bi-theme", ${JSON.stringify(skin)})`);
    await tabAdmin.reload();
    await tabAdmin.waitForFn(
      `document.documentElement.getAttribute("data-theme") === ${JSON.stringify(skin)}`,
      `Skin ${skin} active`,
    );

    for (const colorMode of ["light", "dark"]) {
      await tabAdmin.setColorScheme(colorMode);

      for (const vp of VIEWPORTS) {
        await tabAdmin.setViewport(vp.w, vp.h);
        await new Promise((r) => setTimeout(r, 250));

        const m = await tabAdmin.evalJs(`(() => {
          const overflowPx = Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth);
          const mainEl = document.querySelector('[data-testid="home-main-column"]');
          const sideEl = document.querySelector('[data-testid="home-side-column"]');
          const mainR = mainEl?.getBoundingClientRect();
          const sideR = sideEl?.getBoundingClientRect();
          const touchTargets = Array.from(
            document.querySelectorAll('[data-testid="home-workspace"] a[data-home-touch="true"], [data-testid="home-workspace"] button[data-home-touch="true"], [data-testid="home-workspace"] [role="tab"]')
          )
            .map((el) => {
              const r = el.getBoundingClientRect();
              const style = window.getComputedStyle(el);
              return {
                text: (el.innerText || "").trim().slice(0, 32),
                width: Math.round(r.width * 10) / 10,
                height: Math.round(r.height * 10) / 10,
                visible: r.width > 0 && r.height > 0 && style.display !== "none" && style.visibility !== "hidden",
              };
            })
            .filter((t) => t.visible);
          const undersizedMobile = touchTargets.filter((t) => t.height < 43.5);
          return {
            theme: document.documentElement.getAttribute("data-theme"),
            colorScheme: document.documentElement.style.colorScheme,
            innerWidth: window.innerWidth,
            scrollWidth: document.documentElement.scrollWidth,
            clientWidth: document.documentElement.clientWidth,
            overflowPx,
            mainColumn: mainR ? { width: Math.round(mainR.width * 10) / 10, height: Math.round(mainR.height * 10) / 10 } : null,
            sideColumn: sideR ? { width: Math.round(sideR.width * 10) / 10, height: Math.round(sideR.height * 10) / 10 } : null,
            touchTargetCount: touchTargets.length,
            undersizedMobile,
          };
        })()`);

        matrixMetrics.push({
          actor: "admin",
          skin,
          colorMode,
          viewport: vp.name,
          ...m,
        });

        if (skin === "hrpartner-glass" && colorMode === "dark" && vp.name === "1440x900") {
          await tabAdmin.screenshot(
            "03-admin-glass-dark-1440.png",
            "Admin Home hrpartner-glass dark mode 1440x900",
          );
        }
        if (skin === "hrpartner-glass" && colorMode === "light" && vp.name === "390x844") {
          await tabAdmin.screenshot(
            "04-admin-glass-light-390.png",
            "Admin Home hrpartner-glass light mode 390x844 mobile",
          );
        }
        if (skin === "hr-partner" && colorMode === "light" && vp.name === "1024x768") {
          await tabAdmin.screenshot(
            "05-admin-hrpartner-light-1024.png",
            "Admin Home hr-partner light mode 1024x768",
          );
        }
      }
    }
  }

  // Also capture NVTD mobile 390x844 screenshot in hr-partner light
  await tabNvtd.goto(`${BI_ORIGIN}/`);
  await tabNvtd.waitForFn(`Boolean(document.querySelector('[data-testid="home-card-crm-operate"]'))`, "NVTD Home for mobile screenshot");
  await tabNvtd.setViewport(390, 844);
  await new Promise((r) => setTimeout(r, 250));
  const nvtdMobileTouch = await tabNvtd.evalJs(`(() => {
    const overflowPx = Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth);
    const targets = Array.from(
      document.querySelectorAll('[data-testid="home-workspace"] a[data-home-touch="true"], [data-testid="home-workspace"] button[data-home-touch="true"], [data-testid="home-workspace"] [role="tab"]')
    )
      .map((el) => {
        const r = el.getBoundingClientRect();
        return { text: (el.innerText || "").trim().slice(0, 32), height: Math.round(r.height * 10) / 10, visible: r.width > 0 && r.height > 0 };
      })
      .filter((t) => t.visible);
    return {
      overflowPx,
      touchTargetCount: targets.length,
      undersized: targets.filter((t) => t.height < 43.5),
    };
  })()`);
  await tabNvtd.screenshot("06-nvtd-mobile-390.png", "NVTD Home mobile 390x844 touch targets");

  const maxOverflowPx = matrixMetrics.reduce((mx, m) => Math.max(mx, m.overflowPx ?? 0), 0);
  const mobileMatrixRows = matrixMetrics.filter((m) => m.viewport === "390x844");
  const allMobileUndersized = mobileMatrixRows.flatMap((m) =>
    (m.undersizedMobile || []).map((u) => ({ actor: m.actor, skin: m.skin, colorMode: m.colorMode, ...u })),
  );
  const desktopThuanRows = thuanColumnRects.filter((r) => r.viewport !== "390x844");
  const desktopColumnsOk =
    desktopThuanRows.length === 8 &&
    desktopThuanRows.every(
      (r) =>
        r.mainColumn &&
        r.sideColumn &&
        r.mainColumn.width > 240 &&
        r.mainColumn.height > 120 &&
        r.sideColumn.width > 240 &&
        r.sideColumn.height > 120,
    );
  const sidebarRowsOk = thuanColumnRects
    .filter((r) => r.viewport === "1280x800-sidebar")
    .every((r) => r.layout === "sidebar" && r.sidebarWidth > 200);

  record(
    "11. 2 skins × 4 viewports + 1280x800 Sidebar + Light/Dark matrix: column rects > (240x120), 0px overflow & touch >= 44px",
    thuanColumnRects.length === 10 &&
      matrixMetrics.length === 22 &&
      desktopColumnsOk &&
      sidebarRowsOk &&
      maxOverflowPx === 0 &&
      nvtdMobileTouch.overflowPx === 0 &&
      allMobileUndersized.length === 0 &&
      nvtdMobileTouch.undersized.length === 0,
    {
      thuanMatrixCells: thuanColumnRects.length,
      totalMatrixCells: matrixMetrics.length,
      desktopColumnsOk,
      sidebarRowsOk,
      maxOverflowPx,
      allMobileUndersized,
      nvtdMobileTouch,
      thuanColumnRects: thuanColumnRects.map((r) => ({
        skin: r.skin,
        viewport: r.viewport,
        layout: r.layout,
        sidebarWidth: r.sidebarWidth,
        overflowPx: r.overflowPx,
        mainColumn: r.mainColumn,
        sideColumn: r.sideColumn,
      })),
    },
  );

  // =========================================================================
  // 12. Global Telemetry Gate Across ALL Browser Sessions
  // =========================================================================
  const finalTelemetry = collectTelemetry();
  record(
    "12. Global telemetry gate: 0 pageerrors, 0 console errors, 0 HTTP >= 500",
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
  console.log("\n=== BI UNIVERSAL HOME E2E SUMMARY ===");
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
