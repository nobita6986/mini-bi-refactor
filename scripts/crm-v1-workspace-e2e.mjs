/**
 * CRM V1 Workspace — Self-Contained Real PG18 + Next.js + Headless Chrome CDP E2E Suite.
 *
 * Flows verified:
 *   1. Public `/viec-lam` Quick-Apply -> CRM `QUEUED` & `<ApplicationNotificationsControl />` removed
 *      while `<TransferNotificationsControl />` and Bulletins bell remain in internal BI AppShell.
 *   2. `CRM_AGENT`: `CRM` nav, `/crm` Today, `/crm/leads` masked `09****...` in DOM + JSON,
 *      "Nhận chăm sóc" unmask + `tel:`/`zalo.me`, `+ Tag`, `Bảng ⇄ Kanban`, 360° Drawer
 *      `"Lưu & Qua người tiếp theo"`, `Nhập Lead mới` Live Phone Check (`NLD-...`, 0 CCCD),
 *      Tier 1 CCCD convert + Tier 2 `JOINING` auto-confirm with immutable QLDA `recruiter_id`.
 *   3. `CRM_MANAGER`: Tab 1 Assign `QUEUED` -> agent, `/crm/re-engagement` filter & enqueue `OFF` worker,
 *      Tab 3 create colored Tag, Tab 2 approve Tier 3 `PENDING_RECONCILE`.
 *   4. `CRM_BOD_VIEWER`: `/crm` redirects to `/crm/management?tab=analytics` (0-PII funnel & UX-7 matrix),
 *      HTTP 403 on `/api/crm/leads`, `/api/crm/reconcile`, `/api/crm/offboarding`.
 *   5. Skins (`hr-partner` & `hrpartner-glass`) × Viewports (`1440x900` & `390x844`) across
 *      `/crm/leads` (Table & Kanban), `/crm/re-engagement`, `/crm/management`:
 *      0px horizontal overflow, 0 pageerror, 0 console.error, 0 unexpected 5xx.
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
const ARTIFACT_DIR =
  process.env.CRM_E2E_ARTIFACT_DIR || path.join(os.tmpdir(), "crm-v1-workspace-e2e");
const CHROME_PATH =
  process.env.CRM_E2E_CHROME_PATH ||
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";

mkdirSync(ARTIFACT_DIR, { recursive: true });

const checks = [];
const screenshots = [];

function record(name, ok, detail) {
  const entry = { name, ok: ok === true, ...(detail !== undefined ? { detail } : {}) };
  checks.push(entry);
  console.log(`${entry.ok ? "PASS" : "FAIL"} | ${name}${detail !== undefined ? ` | ${JSON.stringify(detail)}` : ""}`);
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
  assert.equal(result.status, 0, `${path.basename(file)} failed:\n${result.stderr || result.stdout}`);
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
const nextUuid = () => `e2e00000-0000-4000-8000-${String(seq++).padStart(12, "0")}`;
const nextIdem = (prefix = "e2e") => `${prefix}_${String(seq++).padStart(6, "0")}_1234567890`;
const sha256 = (text) => createHash("sha256").update(text).digest("hex");

// RSA JWT issuer for Supabase Auth mock
const { publicKey: jwtPublicKey, privateKey: jwtPrivateKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
});
const jwtPublicJwk = {
  ...jwtPublicKey.export({ format: "jwk" }),
  kid: "crm-e2e-kid-1",
  alg: "RS256",
  use: "sig",
};

function makeJwt(sub, sessionId) {
  const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url");
  const signingInput =
    b64({ alg: "RS256", typ: "JWT", kid: "crm-e2e-kid-1" }) +
    "." +
    b64({
      sub,
      session_id: sessionId,
      aud: "authenticated",
      role: "authenticated",
      exp: Math.floor(Date.now() / 1000) + 7200,
    });
  const sig = createSign("RSA-SHA256").update(signingInput).sign(jwtPrivateKey).toString("base64url");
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

// State managed across PG18, HTTP shim, Next.js, and Chrome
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
  assert.ok(existsSync(CHROME_PATH), `Chrome not found at ${CHROME_PATH}`);

  tmpDir = mkdtempSync(path.join(os.tmpdir(), "crm-e2e-pg18-"));
  pgData = path.join(tmpDir, "data");
  pgLog = path.join(tmpDir, "postgres.log");
  chromeProfileDir = mkdtempSync(path.join(os.tmpdir(), "crm-e2e-cdp-"));

  const pgPort = await freePort();
  const supaPort = await freePort();
  const nextPort = await freePort();

  runBin(initdb, ["-D", pgData, "-U", "postgres", "-A", "trust", "--encoding=UTF8", "--locale=C"]);
  runBin(
    pgCtl,
    ["-D", pgData, "-l", pgLog, "-o", `-p ${pgPort} -k "" -c listen_addresses=127.0.0.1`, "start"],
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
    loadConfig: async () => ({ databaseUrl: dbUrl, projectRef: "crme2epg18", usesPooler: false }),
    createClient: (url) => new Client({ connectionString: url }),
    log: () => {},
    errorLog: (m) => console.error(m),
  });
  record("0a. PG18 started & all migrations applied", applyRes.appliedCount >= 312, {
    pgPort,
    appliedCount: applyRes.appliedCount,
  });

  pool = new Pool({
    host: "127.0.0.1",
    port: pgPort,
    user: "postgres",
    database: "postgres",
    max: 10,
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

  // Introspect all public.* functions from pg_proc for the live PostgREST RPC shim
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
  // Seed baseline actors, org data, recruitment posts, glass skin & test data
  // =========================================================================
  const OWNER = {
    auth: "e2e10000-0000-4000-8000-000000000001",
    app: "e2e10000-0000-4000-8000-000000000002",
    session: "e2e10000-0000-4000-8000-000000000003",
    email: "owner.e2e@hrpartner.vn",
    name: "Owner E2E Admin",
  };
  await pool.query("insert into auth.users (id, email) values ($1::uuid, $2)", [OWNER.auth, OWNER.email]);
  await pool.query(
    `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
     values ($1::uuid, $2::uuid, $3, true, true, 1)`,
    [OWNER.app, OWNER.auth, OWNER.name],
  );
  await pool.query(
    `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason)
     select g.group_id, $1::uuid, 'ADMIN_ASSIGNMENT', 'Seed E2E full admin'
       from public.authz_user_groups g where g.code = 'SYSTEM_ADMIN'`,
    [OWNER.app],
  );

  const { rows: [dRow] } = await pool.query("select public.direct_entry_authorization_date()::text as today");
  const todayVn = dRow.today;
  const addDaysVn = async (offset) => {
    const { rows: [r] } = await pool.query("select ($1::date + $2::integer)::text as d", [todayVn, offset]);
    return r.d;
  };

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
      const empCode = `HRP${String(9700 + seq).padStart(4, "0")}`;
      await pool.query(
        `insert into public.organization_persons (person_id, employee_code, full_name, status, version)
         values ($1::uuid, $2, $3, 'ACTIVE', 1)`,
        [personId, empCode, displayName],
      );
      await pool.query(
        `insert into public.organization_account_person_links (app_user_id, person_id, started_at, source_kind, reason)
         values ($1::uuid, $2::uuid, '2026-01-01T00:00:00Z', 'ADMIN_MUTATION', 'Seed E2E person link')`,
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
        OWNER.auth, OWNER.app, code, name, `Nhóm ${roleCode}`,
        deptId, null, [], JSON.stringify([{ module_code: "crm", role_code: roleCode }]),
        `Seed ${roleCode}`, idem, sha256(`grp:${code}:${idem}`),
      ],
      ["uuid", "uuid", "text", "text", "text", "uuid", "uuid", "text[]", "jsonb", "text", "uuid", "text"],
    );
    const groupId = grp.group?.group_id ?? grp.group_id;
    for (const m of members) {
      const aIdem = nextUuid();
      await rpcDirect(
        "direct_entry_authz_assign_group_member_admin",
        [OWNER.auth, OWNER.app, m.app, groupId, 1, `Assign ${roleCode}`, aIdem, sha256(`mem:${m.app}:${groupId}:${aIdem}`)],
        ["uuid", "uuid", "uuid", "uuid", "integer", "text", "uuid", "text"],
      );
    }
    return groupId;
  }

  // Location, Projects, Team, Recruiters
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
      "insert into public.administrative_provinces (province_id, province_code, display_name) values ($1::uuid, 'E2E_BN', 'Bắc Ninh')",
      [provinceId],
    );
    await pool.query(
      "insert into public.industrial_parks (industrial_park_id, industrial_park_code, province_id, display_name, active) values ($1::uuid, 'E2E_QV', $2::uuid, 'KCN Quế Võ', true)",
      [parkId, provinceId],
    );
  }

  await pool.query(
    `insert into public.direct_entry_projects (project_id, display_name, active)
     values ('PROJ_CRM_1', 'Dự án Foxconn Bắc Ninh', true),
            ('PROJ_CRM_2', 'Dự án Goertek Quế Võ', true)`,
  );
  await pool.query(
    `insert into public.direct_entry_labor_types (labor_type_key, display_name, reporting_key, sort_order, active)
     values ('CHINH_THUC', 'Chính thức', 'chinh_thuc', 10, true)
     on conflict (labor_type_key) do update set active = true`,
  );

  const teamId = nextUuid();
  const recQldaId = nextUuid();
  const pmActor = await seedUser("qlda.pm", "QLDA Trường Sơn", { withPerson: true });
  await pool.query("insert into public.teams (team_id, code, display_name, active) values ($1::uuid, 'E2E_TEAM', 'Đội Tuyển dụng E2E', true)", [teamId]);
  await pool.query("insert into public.recruiters (recruiter_id, display_name, active) values ($1::uuid, 'QLDA Trường Sơn', true)", [recQldaId]);
  await pool.query("insert into public.recruiter_provider_memberships (recruiter_id, provider_type, valid_from, is_current) values ($1::uuid, 'hrp', '2020-01-01', true)", [recQldaId]);
  await pool.query("insert into public.recruiter_team_memberships (recruiter_id, team_id, valid_from, is_current) values ($1::uuid, $2::uuid, '2020-01-01', true)", [recQldaId, teamId]);
  await pool.query("insert into public.direct_entry_app_user_recruiter_links (app_user_id, recruiter_id, verified, valid_from, is_current) values ($1::uuid, $2::uuid, true, '2020-01-01', true)", [pmActor.app, recQldaId]);
  await pool.query(
    `insert into public.direct_entry_project_manager_assignments (project_id, manager_recruiter_id, valid_from, is_current)
     values ('PROJ_CRM_1', $1::uuid, '2026-01-01', true),
            ('PROJ_CRM_2', $1::uuid, '2026-01-01', true)`,
    [recQldaId],
  );

  const makeBriefPayload = (projectId, customerName) => ({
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
      shift_details: null,
      manager_name: "PM E2E",
      manager_phone: "0911222333",
      labor_type_keys: ["CHINH_THUC"],
      supply_schedule_text: null,
      expected_headcount: 80,
    },
    candidate: {
      age_min: 18,
      age_max: 40,
      gender_requirement: "ANY",
      education_requirement: "NONE",
      experience_required: false,
      experience_details: null,
      accept_former_customer_workers: true,
      entry_assessment_text: null,
      other_requirements_text: null,
    },
    compensation: {
      base_salary_vnd: "6500000",
      base_salary_conditions: null,
      attendance_bonus_vnd: null,
      attendance_bonus_conditions: null,
      living_allowance_vnd: null,
      living_allowance_conditions: null,
      seniority_allowance_vnd: null,
      seniority_allowance_conditions: null,
      eyesight_allowance_vnd: null,
      eyesight_allowance_conditions: null,
      other_allowance_text: null,
      average_income_min_vnd: "9000000",
      average_income_max_vnd: "12000000",
      salary_payment_schedule: null,
      salary_advance_available: true,
      salary_advance_amount_vnd: "2000000",
      salary_advance_schedule: null,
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
      ppe_provided: false,
      ppe_details: null,
      other_benefits: null,
    },
    documents: {
      require_original_cccd_and_copy: true,
      require_certified_resume: false,
      require_health_certificate_within_6_months: false,
      require_photo_3x4: true,
      require_degree_or_certificate: false,
      require_social_insurance_book: false,
      require_other_documents: false,
      other_documents_text: null,
    },
  });

  await rpcDirect(
    "recruitment_post_create",
    [pmActor.auth, pmActor.app, JSON.stringify(makeBriefPayload("PROJ_CRM_1", "Foxconn Bắc Ninh")), nextUuid()],
    ["uuid", "uuid", "jsonb", "text"],
  );
  await rpcDirect(
    "recruitment_post_create",
    [pmActor.auth, pmActor.app, JSON.stringify(makeBriefPayload("PROJ_CRM_2", "Goertek Quế Võ")), nextUuid()],
    ["uuid", "uuid", "jsonb", "text"],
  );

  // Seed CRM actors
  const agent1 = await seedUser("crm.agent1", "MKT Agent Một", { withPerson: true });
  const agent2 = await seedUser("crm.agent2", "MKT Agent Hai", { withPerson: true });
  const manager = await seedUser("crm.manager", "MKT Manager", { withPerson: true });
  const crmAdmin = await seedUser("crm.admin", "CRM Admin", { withPerson: true });
  const bodViewer = await seedUser("crm.bod", "BOD Viewer");

  await createCrmGroupAndAssign("CRM_AGENT_GRP", "Nhóm Chuyên viên MKT CRM", "CRM_AGENT", [agent1, agent2]);
  await createCrmGroupAndAssign("CRM_MGR_GRP", "Nhóm Quản lý CRM", "CRM_MANAGER", [manager]);
  await createCrmGroupAndAssign("CRM_ADMIN_GRP", "Nhóm Quản trị CRM", "CRM_ADMIN", [crmAdmin]);
  await createCrmGroupAndAssign("CRM_BOD_GRP", "Nhóm BOD Xem Tổng hợp CRM", "CRM_BOD_VIEWER", [bodViewer]);

  const ACTORS = {
    owner: OWNER,
    agent1,
    agent2,
    manager,
    crmAdmin,
    bodViewer,
  };
  const tokens = Object.fromEntries(
    Object.entries(ACTORS).map(([k, a]) => [k, makeJwt(a.auth, a.session)]),
  );

  // Install official HRPartner Glass skin so Flow 5 can switch between hr-partner & hrpartner-glass
  const glassManifest = JSON.parse(
    readFileSync(path.join(WORKSPACE, "src", "lib", "appearance", "skins", "hrpartner-glass.json"), "utf8"),
  );
  await rpcDirect(
    "org_skin_package_install_v1",
    [
      OWNER.app, glassManifest.id, glassManifest.schemaVersion,
      glassManifest.name, glassManifest.supportedLayouts, JSON.stringify(glassManifest), null,
    ],
    ["uuid", "text", "integer", "text", "text[]", "jsonb", "uuid"],
  );
  await rpcDirect(
    "org_theme_layout_settings_save_v2",
    [
      OWNER.app, 1, "topnav", "hr-partner",
      ["hr-partner", "royal-navy", "ocean-trust", "emerald-growth", "violet-future", "executive-gold", "hrpartner-glass"],
      true,
    ],
    ["uuid", "integer", "text", "text", "text[]", "boolean"],
  );

  // Helpers to seed worker profiles & QLDA direct_entries directly via SQL
  async function createWorkerProfile({ displayName, phone = null, cccd }) {
    const workerId = nextUuid();
    const workerCode = `NLD-${String(8500000 + seq++).padStart(7, "0")}`;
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
    return { workerId, workerCode, cccd };
  }

  async function insertQldaDirectEntry({
    projectId,
    displayName,
    phone = null,
    cccd = null,
    workerId = null,
    firstWorkDate = todayVn,
    intakeStatus = "CONFIRMED",
    statusEvents = [],
    disableOffboardingAutoTrigger = false,
  }) {
    const candId = nextUuid();
    const subId = nextUuid();
    const entryId = nextUuid();
    const empCode = `hrp-2026-${String(750000 + seq++).padStart(6, "0")}`;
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
        [subId, pmActor.app],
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
           $12, case when $12 = 'CONFIRMED' then now() else null end, false
         )`,
        [
          entryId, subId, candId, pmActor.app, projectId,
          firstWorkDate, empCode, JSON.stringify(details), recQldaId, teamId,
          workerId, intakeStatus,
        ],
      );
      await c.query(
        "update public.direct_entry_submissions set state = 'SUBMITTED', version = version + 1 where submission_id = $1::uuid",
        [subId],
      );
      const suppressOffTrg =
        disableOffboardingAutoTrigger && statusEvents.some((ev) => ev.status === "OFF");
      if (suppressOffTrg) {
        await c.query(
          "alter table public.direct_entry_employment_status_events disable trigger crm_direct_entry_employment_status_offboarding_trg",
        );
      }
      try {
        let evVer = 1;
        for (const ev of statusEvents) {
          const reasonId = nextUuid();
          await c.query(
            "insert into public.direct_entry_restricted_reasons (reason_id, actor_user_id, reason_text) values ($1::uuid, $2::uuid, $3)",
            [reasonId, OWNER.app, ev.reason ?? "E2E status seed"],
          );
          await c.query(
            `insert into public.direct_entry_employment_status_events (
               entry_id, status, effective_date, leave_date, leave_reason_text,
               version, actor_user_id, reason_id
             ) values ($1::uuid, $2, $3::date, $4::date, $5, $6, $7::uuid, $8::uuid)`,
            [
              entryId,
              ev.status,
              ev.effectiveDate,
              ev.status === "OFF" ? (ev.leaveDate ?? ev.effectiveDate) : null,
              ev.status === "OFF" ? (ev.leaveReason ?? "Nghỉ việc cá nhân") : null,
              evVer++,
              OWNER.app,
              reasonId,
            ],
          );
        }
      } finally {
        if (suppressOffTrg) {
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
    return { entryId, subId, empCode };
  }

  // Seed Campaign for re-engagement & analytics (no fixed target project/park)
  const campRecare = await rpcDirect(
    "crm_upsert_campaign_v1",
    [
      manager.auth, manager.app, null, null,
      "RECARE_E2E_Q4", "Chiến dịch Tái chăm sóc E2E", "OFFBOARDING",
      null, null, manager.app, true, nextIdem("campe2e"),
    ],
    ["uuid", "uuid", "uuid", "integer", "text", "text", "text", "text", "uuid", "uuid", "boolean", "text"],
  );

  // Seed 2 offboarded former workers:
  // (A) wFormerCheck: used in Flow 2 Live Phone Check inside New Lead Drawer (not enqueued yet)
  const work45DaysAgo = await addDaysVn(-45);
  const off25DaysAgo = await addDaysVn(-25);
  const off20DaysAgo = await addDaysVn(-20);

  const wFormerCheck = await createWorkerProfile({
    displayName: "Nguyễn Văn Từng Làm",
    phone: "0966111222",
    cccd: "079200055566",
  });
  await insertQldaDirectEntry({
    projectId: "PROJ_CRM_1",
    displayName: "Nguyễn Văn Từng Làm",
    phone: "0966111222",
    cccd: wFormerCheck.cccd,
    workerId: wFormerCheck.workerId,
    firstWorkDate: work45DaysAgo,
    statusEvents: [
      { status: "ON", effectiveDate: work45DaysAgo },
      { status: "OFF", effectiveDate: off25DaysAgo, leaveReason: "Về quê chăm con nhỏ" },
    ],
    disableOffboardingAutoTrigger: true,
  });

  // (B) wOffboarding: used in Flow 3 `/crm/re-engagement` filter + enqueue
  const wOffboarding = await createWorkerProfile({
    displayName: "Lê Thị Cựu Nhân Viên",
    phone: "0966222333",
    cccd: "079200066677",
  });
  await insertQldaDirectEntry({
    projectId: "PROJ_CRM_1",
    displayName: "Lê Thị Cựu Nhân Viên",
    phone: "0966222333",
    cccd: wOffboarding.cccd,
    workerId: wOffboarding.workerId,
    firstWorkDate: work45DaysAgo,
    statusEvents: [
      { status: "ON", effectiveDate: work45DaysAgo },
      { status: "OFF", effectiveDate: off20DaysAgo, leaveReason: "Hết hợp đồng mùa vụ" },
    ],
    disableOffboardingAutoTrigger: true,
  });

  // Seed 1 assigned cycle for agent1 so "Lưu & Qua người tiếp theo →" has >= 2 items to advance through
  await rpcDirect(
    "crm_create_manual_lead_v1",
    [
      agent1.auth, agent1.app, "Võ Thị Tiếp Nối", "0967111001",
      "MANUAL", null, "PROJ_CRM_1", parkId, provinceId,
      "Yên Phong", "Lead dự phòng cho Next button", 1996, "Nữ", true, false, nextIdem("seednext"),
    ],
    ["uuid", "uuid", "text", "text", "text", "uuid", "text", "uuid", "uuid", "text", "text", "integer", "text", "boolean", "boolean", "text"],
  );

  // Seed 1 QUEUED lead for Manager Flow 3 Dispatch/Assign
  await rpcDirect(
    "crm_ingest_external_lead_v1",
    [
      nextIdem("seed_mgr_q"), "FACEBOOK", "Đoàn Văn Điều Phối", "0968111002",
      null, "PROJ_CRM_1", parkId, provinceId,
      "Quế Võ", "Lead chờ Manager giao việc", 1995, "Nam", "fb_mgr_1", "{}",
    ],
    ["text", "text", "text", "text", "text", "text", "uuid", "uuid", "text", "text", "integer", "text", "text", "jsonb"],
  );

  // Seed 1 Tier 3 PENDING_RECONCILE conversion for Manager Flow 3 Approve
  const t3Lead = await rpcDirect(
    "crm_create_manual_lead_v1",
    [
      agent2.auth, agent2.app, "Đặng Thị Quỳnh Như", "0974000004",
      "MANUAL", null, "PROJ_CRM_2", parkId, provinceId,
      null, "Cần đối soát Tầng 3", 1999, "Nữ", true, false, nextIdem("t3seed"),
    ],
    ["uuid", "uuid", "text", "text", "text", "uuid", "text", "uuid", "uuid", "text", "text", "integer", "text", "boolean", "boolean", "text"],
  );
  await rpcDirect(
    "crm_upsert_appointment_v1",
    [
      agent2.auth, agent2.app, t3Lead.care_cycle_id, null, null,
      "INTERVIEW", "SCHEDULED", new Date().toISOString(),
      "PROJ_CRM_2", parkId, null, "Hẹn phỏng vấn Goertek", nextIdem("t3appt"),
    ],
    ["uuid", "uuid", "uuid", "uuid", "integer", "text", "text", "timestamptz", "text", "uuid", "text", "text", "text"],
  );
  const wT3 = await createWorkerProfile({
    displayName: "DANG THI QUYNH NHU",
    phone: "0979998877",
    cccd: "079200044455",
  });
  await insertQldaDirectEntry({
    projectId: "PROJ_CRM_2",
    displayName: "DANG THI QUYNH NHU",
    phone: "0979998877",
    cccd: wT3.cccd,
    workerId: wT3.workerId,
    firstWorkDate: todayVn,
    intakeStatus: "CONFIRMED",
  });

  // =========================================================================
  // Start Supabase Auth + Real PG18 PostgREST RPC HTTP Shim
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
        last_sign_in_at: "2026-12-09T10:00:00.000Z",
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
        candidates.find((c) => argKeys.every((k) => Object.prototype.hasOwnProperty.call(c.paramTypes, k))) ||
        candidates[0];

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
  // Start `next start` against real PG18 shim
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
  };

  nextChild = spawn(
    process.execPath,
    ["--max-http-header-size=32768", "node_modules/next/dist/bin/next", "start", "-p", String(nextPort)],
    { cwd: WORKSPACE, env: nextEnv, stdio: ["ignore", "pipe", "pipe"] },
  );
  nextChild.stderr.on("data", (d) => {
    const s = String(d);
    if (s.includes("Error") || s.includes("Unhandled")) process.stderr.write(`[next-err] ${s}`);
  });

  const startDeadline = Date.now() + 60_000;
  let nextReady = false;
  while (Date.now() < startDeadline) {
    try {
      const r = await fetch(`http://127.0.0.1:${nextPort}/login`);
      if (r.status < 500) {
        nextReady = true;
        break;
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 300));
  }
  record("0b. next start ready", nextReady, { nextPort });

  // =========================================================================
  // Start Headless Chrome & CDP helpers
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
      "--host-resolver-rules=MAP public-preview.localhost 127.0.0.1",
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
      eventListeners.set(key, cur.filter((x) => x !== fn));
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

  async function openSession(width = 1440, height = 900) {
    const { browserContextId } = await cdp("Target.createBrowserContext");
    const { targetId } = await cdp("Target.createTarget", { url: "about:blank", browserContextId });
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

    const pageErrors = [];
    const consoleErrors = [];
    const responses5xx = [];
    const apiFailures = [];
    const capturedJsonResponses = [];
    const phoneCheckRequests = [];

    onEvent(sessionId, "Runtime.exceptionThrown", (p) => {
      pageErrors.push(p?.exceptionDetails?.text || JSON.stringify(p));
    });
    onEvent(sessionId, "Runtime.consoleAPICalled", (p) => {
      if (p.type === "error") {
        consoleErrors.push((p.args || []).map((a) => a.value ?? a.description ?? "").join(" "));
      }
    });
    onEvent(sessionId, "Network.requestWillBeSent", (p) => {
      const url = p.request?.url || "";
      if (url.includes("/api/crm/leads/phone-check")) {
        phoneCheckRequests.push({ url, method: p.request?.method || "" });
      }
    });
    onEvent(sessionId, "Network.responseReceived", async (p) => {
      const url = p.response?.url || "";
      const status = p.response?.status || 0;
      if (status >= 500) {
        responses5xx.push({ url, status });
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
          capturedJsonResponses.push({ url, status, body: parsed });
        } catch {}
      }
    });

    return {
      sessionId,
      pageErrors,
      consoleErrors,
      responses5xx,
      capturedJsonResponses,
      apiFailures,
      phoneCheckRequests,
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
      async setAuthCookie(roleKey, originHost = "127.0.0.1") {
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
            last_sign_in_at: "2026-12-09T10:00:00.000Z",
          },
        };
        const cookieVal = "base64-" + Buffer.from(JSON.stringify(sessionObj), "utf8").toString("base64url");
        await cdp(
          "Network.setCookie",
          {
            name: "sb-127-auth-token",
            value: cookieVal,
            url: `http://${originHost}:${nextPort}/`,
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
          throw new Error(`JS error: ${res.exceptionDetails.text} ${JSON.stringify(res.exceptionDetails.exception)}`);
        }
        return res.result?.value;
      },
      async waitForFn(jsBoolExpr, label, timeoutMs = 15000) {
        const dl = Date.now() + timeoutMs;
        while (Date.now() < dl) {
          const ok = await this.evalJs(`Boolean(${jsBoolExpr})`);
          if (ok) return true;
          await new Promise((r) => setTimeout(r, 150));
        }
        const diag = await this.evalJs(`({
          dialogText: document.querySelector('[role="dialog"]')?.innerText?.slice(0, 600) || null,
          toastText: Array.from(document.querySelectorAll('[role="status"], [aria-live]')).map(e => e.innerText).join(" | "),
        })`).catch(() => ({}));
        throw new Error(`Timed out waiting for: ${label} | diag=${JSON.stringify(diag)} | apiFailures=${JSON.stringify(apiFailures.slice(-5))}`);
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
        const out = path.join(ARTIFACT_DIR, filename);
        writeFileSync(out, Buffer.from(data, "base64"));
        screenshots.push({ out, caption });
        return out;
      },
    };
  }

  const BI_ORIGIN = `http://127.0.0.1:${nextPort}`;
  const PUBLIC_ORIGIN = `http://public-preview.localhost:${nextPort}`;

  // =========================================================================
  // FLOW 1: Public /viec-lam Quick-Apply -> CRM QUEUED & AppShell Bell Check
  // =========================================================================
  const tabPublic = await openSession(1440, 900);
  await tabPublic.goto(`${PUBLIC_ORIGIN}/viec-lam`);
  await tabPublic.waitForText("Foxconn Bắc Ninh");
  await tabPublic.clickElement(`document.querySelector(".card-apply-btn")`);
  await tabPublic.waitForFn(`document.querySelector('[data-testid="quick-apply-modal"]')`, "quick-apply-modal");

  const QA_NAME = "Nguyễn Thị Tuyết Mai";
  const QA_PHONE = "0988776655";
  const QA_MASKED = "09****6655";

  await tabPublic.setInputValue('[data-testid="quick-apply-modal"] input[name="applicant_name"]', QA_NAME);
  await tabPublic.setInputValue('[data-testid="quick-apply-modal"] input[name="applicant_phone"]', QA_PHONE);
  await tabPublic.clickElement(`document.querySelector('[data-testid="quick-apply-submit-btn"]')`);
  await tabPublic.waitForFn(`document.querySelector('[data-testid="quick-apply-success"]')`, "quick-apply-success");

  const { rows: qaCycleRows } = await pool.query(
    `select c.care_cycle_id::text, c.queue_state, c.stage, ls.source_channel
       from public.crm_contacts ct
       join public.crm_contact_phones cp on cp.contact_id = ct.contact_id and cp.active = true
       join public.crm_care_cycles c on c.contact_id = ct.contact_id
       join public.crm_lead_sources ls on ls.care_cycle_id = c.care_cycle_id
      where cp.phone_normalized = $1`,
    [QA_PHONE],
  );
  record(
    "Flow 1a. Public /viec-lam Quick-Apply ingests directly into CRM QUEUED",
    qaCycleRows.length === 1 &&
      qaCycleRows[0].queue_state === "QUEUED" &&
      qaCycleRows[0].stage === "NEW" &&
      qaCycleRows[0].source_channel === "WEB_PORTAL",
    qaCycleRows[0],
  );
  const qaCycleId = qaCycleRows[0].care_cycle_id;

  // Verify AppShell header bell removal
  const tabAgent = await openSession(1440, 900);
  await tabAgent.setAuthCookie("agent1", "127.0.0.1");
  await tabAgent.goto(`${BI_ORIGIN}/crm`);
  await tabAgent.waitForText("Việc cần xử lý hôm nay");

  const bellCheck = await tabAgent.evalJs(`({
    hasAppNotifBell: Boolean(document.querySelector('[data-testid="application-notifications-trigger"]')),
    hasTransferBell: Boolean(document.querySelector('[data-testid="transfer-notifications-trigger"]')),
    hasBulletinsBell: Boolean(document.querySelector('[data-testid="bulletins-header-link"]')),
    headerText: document.querySelector("header")?.innerText || "",
  })`);
  record(
    "Flow 1b. AppShell removes ApplicationNotificationsControl while keeping Transfer & Bulletins bells",
    !bellCheck.hasAppNotifBell && bellCheck.hasTransferBell && bellCheck.hasBulletinsBell,
    bellCheck,
  );

  // =========================================================================
  // FLOW 2: CRM_AGENT Workflow (Masking, Claim, Tag, Kanban, Drawer, Live Check, Tier 1 & Tier 2)
  // =========================================================================
  record(
    "Flow 2a. CRM_AGENT sees CRM nav group & /crm Today workspace",
    bellCheck.headerText.includes("CRM"),
    { navHasCrmGroup: bellCheck.headerText.includes("CRM") },
  );

  tabAgent.capturedJsonResponses.length = 0;
  await tabAgent.goto(`${BI_ORIGIN}/crm/leads?queue_state=QUEUED`);
  await tabAgent.waitForText(QA_NAME);

  const leadsQueuedJson = tabAgent.capturedJsonResponses.find(
    (r) => r.url.includes("/api/crm/leads") && !r.url.includes("phone-check"),
  );
  const qaApiItem = leadsQueuedJson?.body?.data?.items?.find((i) => i.care_cycle_id === qaCycleId);
  const queuedDomState = await tabAgent.evalJs(`({
    hasMaskedInDom: document.body.innerText.includes(${JSON.stringify(QA_MASKED)}),
    hasRawInDom: document.body.innerText.includes(${JSON.stringify(QA_PHONE)}),
    hasTelLink: Boolean(document.querySelector('a[href="tel:${QA_PHONE}"]')),
    hasZaloLink: Boolean(document.querySelector('a[href="https://zalo.me/${QA_PHONE}"]')),
  })`);
  record(
    "Flow 2b. QUEUED lead phone is masked (09****...) in BOTH JSON response & DOM with tel/zalo locked",
    qaApiItem?.phone_masked === true &&
      qaApiItem?.primary_phone === QA_MASKED &&
      queuedDomState.hasMaskedInDom &&
      !queuedDomState.hasRawInDom &&
      !queuedDomState.hasTelLink &&
      !queuedDomState.hasZaloLink,
    { apiItem: { phone_masked: qaApiItem?.phone_masked, primary_phone: qaApiItem?.primary_phone }, queuedDomState },
  );

  // Click "Nhận chăm sóc" on QA_NAME row
  await tabAgent.clickElement(`(() => {
    const rows = Array.from(document.querySelectorAll("tbody tr"));
    const tr = rows.find((r) => r.innerText.includes(${JSON.stringify(QA_NAME)}));
    return tr ? Array.from(tr.querySelectorAll("button")).find((b) => b.innerText.includes("Nhận chăm sóc")) : null;
  })()`);
  await tabAgent.waitForText("Của tôi");
  // Switch filter to ASSIGNED ("Của tôi") or wait until unmasked phone appears
  await tabAgent.clickElement(`Array.from(document.querySelectorAll("button")).find((b) => b.innerText.trim() === "Của tôi")`);
  await tabAgent.waitForFn(
    `document.body.innerText.includes(${JSON.stringify(QA_PHONE)}) && Boolean(document.querySelector('a[href="tel:${QA_PHONE}"]')) && Boolean(document.querySelector('a[href="https://zalo.me/${QA_PHONE}"]'))`,
    "claimed unmasked phone + tel + zalo",
  );
  record("Flow 2c. Clicking 'Nhận chăm sóc' claims lead & unlocks real phone + tel:/zalo.me", true);

  // Attach colored Tag via + Tag popover
  await tabAgent.clickElement(`(() => {
    const tr = Array.from(document.querySelectorAll("tbody tr")).find((r) => r.innerText.includes(${JSON.stringify(QA_NAME)}));
    return tr ? tr.querySelector('button[aria-label="Gắn hoặc gỡ tag chăm sóc"]') : null;
  })()`);
  await tabAgent.waitForFn(
    `Boolean(document.querySelector('[data-ui-popover-motion="true"] button:not([aria-label="Đóng"])'))`,
    "tag picker popover opened",
  );
  await tabAgent.clickElement(`(() => {
    const pop = document.querySelector('[data-ui-popover-motion="true"]');
    return pop ? pop.querySelector('button:not([aria-label="Đóng"])') : null;
  })()`);
  await tabAgent.waitForFn(`(() => {
    const tr = Array.from(document.querySelectorAll("tbody tr")).find((r) => r.innerText.includes(${JSON.stringify(QA_NAME)}));
    return tr ? tr.querySelectorAll('[data-color]').length >= 1 : false;
  })()`, "tag pill attached on row");
  // Close popover
  await tabAgent.clickElement(`document.querySelector('[data-ui-popover-motion="true"] button[aria-label="Đóng"]')`);
  record("Flow 2d. Colored Tag attached via + Tag popover", true);

  // Toggle Table <-> Kanban 5 columns
  await tabAgent.clickElement(`Array.from(document.querySelectorAll("button")).find((b) => b.innerText.includes("Kanban 5 cột"))`);
  await tabAgent.waitForFn(
    `document.querySelectorAll("article").length > 0 && Boolean(Array.from(document.querySelectorAll("article button")).find((b) => b.innerText.includes(${JSON.stringify(QA_NAME)})))`,
    "kanban cards rendered",
  );
  await tabAgent.screenshot("crm-e2e-leads-kanban-1440.png", "CRM Leads 5-column Kanban desktop view");
  record("Flow 2e. Bảng ⇄ Kanban 5 cột toggle renders cards across columns", true);

  // Open 360° Drawer and click "Lưu & Qua người tiếp theo →"
  await tabAgent.clickElement(`Array.from(document.querySelectorAll("article button")).find((b) => b.innerText.includes(${JSON.stringify(QA_NAME)}))`);
  await tabAgent.waitForText("Dòng thời gian chăm sóc");
  await tabAgent.waitForText("Lưu & Qua người tiếp theo");
  await tabAgent.screenshot("crm-e2e-lead-drawer-1440.png", "CRM 360 Lead Drawer with Tier 1 & Tier 2 convert");
  const titleBeforeAdvance = await tabAgent.evalJs(`document.querySelector('[role="dialog"] h2')?.innerText?.trim() || ""`);
  await tabAgent.setInputValue('[role="dialog"] textarea', "Đã gọi trao đổi nhu cầu ca ngày");
  await tabAgent.clickElement(`Array.from(document.querySelectorAll('[role="dialog"] button')).find((b) => b.innerText.includes("Lưu & Qua người tiếp theo"))`);
  await tabAgent.waitForFn(
    `(() => {
      const t = document.querySelector('[role="dialog"] h2')?.innerText?.trim() || "";
      return t.length > 0 && t !== ${JSON.stringify(titleBeforeAdvance)};
    })()`,
    "drawer advances to next lead",
  );
  await tabAgent.clickElement(`document.querySelector('[role="dialog"] button[aria-label="Đóng hồ sơ"]')`);
  record("Flow 2f. 360° Drawer 'Lưu & Qua người tiếp theo' saves attempt and advances", true, {
    from: titleBeforeAdvance,
  });

  // Switch back to Table view
  await tabAgent.clickElement(`Array.from(document.querySelectorAll("button")).find((b) => b.innerText.trim() === "Bảng")`);
  await tabAgent.waitForText("Ứng viên / SĐT");

  // Open "Nhập Lead mới" Drawer & test Live Phone Check on seeded former worker (NLD-..., 0 CCCD)
  await tabAgent.clickElement(`Array.from(document.querySelectorAll("button")).find((b) => b.innerText.includes("+ Thêm lead"))`);
  await tabAgent.waitForText("Thêm lead mới");
  await tabAgent.setInputValue('[role="dialog"] input[type="tel"]', wFormerCheck.phone ?? "0966111222");
  await tabAgent.waitForText(wFormerCheck.workerCode);
  const liveCheckText = await tabAgent.evalJs(`document.querySelector('[role="dialog"]')?.innerText || ""`);
  const phoneCheckOk =
    tabAgent.phoneCheckRequests.length > 0 &&
    tabAgent.phoneCheckRequests.every((r) => {
      const u = new URL(r.url);
      return r.method === "POST" && !r.url.includes("?") && !/\d/.test(u.pathname);
    });
  record(
    "Flow 2g. New Lead Drawer Live Phone Check uses POST (0 PII in URL) & shows former worker NLD badge with 0 CCCD leaked",
    phoneCheckOk &&
      liveCheckText.includes("NLĐ cũ của HRPartner") &&
      liveCheckText.includes(wFormerCheck.workerCode) &&
      !liveCheckText.includes(wFormerCheck.cccd),
    { workerCode: wFormerCheck.workerCode, phoneCheckRequests: tabAgent.phoneCheckRequests },
  );

  // Create Lead #1 for Tier 1 CCCD convert
  const T1_NAME = "Trần Văn Tầng Một";
  const T1_PHONE = "0977111222";
  const T1_CCCD = "079200077788";
  await tabAgent.setInputValue('[role="dialog"] input[type="text"]', T1_NAME);
  await tabAgent.setInputValue('[role="dialog"] input[type="tel"]', T1_PHONE);
  await tabAgent.evalJs(`(() => {
    const sel = document.querySelector('[role="dialog"] select');
    if (sel) {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(sel, "MANUAL");
      sel.dispatchEvent(new Event("change", { bubbles: true }));
    }
  })()`);
  // Wait for phone-check settle then submit
  await new Promise((r) => setTimeout(r, 450));
  await tabAgent.clickElement(`Array.from(document.querySelectorAll('[role="dialog"] button[type="submit"]')).find((b) => b.innerText.includes("Lưu lead mới"))`);
  // onCreated automatically opens the 360° Lead Drawer for the newly created lead
  await tabAgent.waitForFn(
    `(document.querySelector('[role="dialog"] h2')?.innerText || "").includes(${JSON.stringify(T1_NAME)}) && Boolean(document.querySelector('[role="dialog"] input[placeholder="001200012345"]'))`,
    "Tier 1 CrmLeadDrawer loaded for T1_NAME",
  );
  await tabAgent.setInputValue('[role="dialog"] input[placeholder="001200012345"]', T1_CCCD);
  await tabAgent.clickElement(`Array.from(document.querySelectorAll('[role="dialog"] button')).find((b) => b.innerText.includes("Chốt nhận việc theo CCCD"))`);
  await tabAgent.waitForText("Đã gắn NLĐ NLD-");

  // Simulate QLDA inserting & confirming direct_entry for Tier 1 -> must auto-confirm & keep QLDA recruiter_id
  const { rows: [t1WorkerRow] } = await pool.query(
    "select worker_id::text, worker_code from public.worker_profiles where national_id_normalized = $1",
    [T1_CCCD],
  );
  assert.ok(t1WorkerRow?.worker_id, "Tier 1 convert must create/link VERIFIED worker_profile");
  const eTier1 = await insertQldaDirectEntry({
    projectId: "PROJ_CRM_1",
    displayName: T1_NAME,
    phone: T1_PHONE,
    cccd: T1_CCCD,
    workerId: t1WorkerRow.worker_id,
    firstWorkDate: todayVn,
    intakeStatus: "CONFIRMED",
  });
  await tabAgent.clickElement(`document.querySelector('[role="dialog"] button[aria-label="Đóng hồ sơ"]')`);
  const { rows: [t1ConvDb] } = await pool.query(
    `select c.queue_state, c.stage, cv.status as conv_status, cv.match_tier, de.recruiter_id::text
       from public.crm_contacts ct
       join public.crm_contact_phones cp on cp.contact_id = ct.contact_id and cp.active = true
       join public.crm_care_cycles c on c.contact_id = ct.contact_id
       join public.crm_conversions cv on cv.care_cycle_id = c.care_cycle_id
       join public.direct_entries de on de.entry_id = cv.entry_id
      where cp.phone_normalized = $1`,
    [T1_PHONE],
  );
  record(
    "Flow 2h. Tier 1 CCCD convert + QLDA CONFIRMED direct_entry closes cycle CONVERTED & preserves QLDA recruiter_id",
    t1ConvDb?.conv_status === "CONFIRMED" &&
      t1ConvDb?.stage === "CONVERTED" &&
      t1ConvDb?.queue_state === "CLOSED" &&
      t1ConvDb?.match_tier === "TIER1_WORKER_ID" &&
      t1ConvDb?.recruiter_id === recQldaId,
    { workerCode: t1WorkerRow.worker_code, eTier1: eTier1.entryId, t1ConvDb },
  );

  // Create Lead #2 for Tier 2 JOINING appointment -> QLDA direct_entry auto-confirms
  const T2_NAME = "Phạm Thị Tầng Hai";
  const T2_PHONE = "0977222333";
  const T2_CCCD = "079200088899";
  await tabAgent.clickElement(`Array.from(document.querySelectorAll("button")).find((b) => b.innerText.includes("+ Thêm lead"))`);
  await tabAgent.waitForText("Thêm lead mới");
  await tabAgent.setInputValue('[role="dialog"] input[type="text"]', T2_NAME);
  await tabAgent.setInputValue('[role="dialog"] input[type="tel"]', T2_PHONE);
  await new Promise((r) => setTimeout(r, 450));
  await tabAgent.clickElement(`Array.from(document.querySelectorAll('[role="dialog"] button[type="submit"]')).find((b) => b.innerText.includes("Lưu lead mới"))`);
  // onCreated automatically opens the 360° Lead Drawer for the newly created lead
  await tabAgent.waitForFn(
    `(document.querySelector('[role="dialog"] h2')?.innerText || "").includes(${JSON.stringify(T2_NAME)}) && (document.querySelector('[role="dialog"]')?.innerText || "").includes("Hẹn ra cổng (chưa có CCCD)")`,
    "Tier 2 CrmLeadDrawer loaded for T2_NAME",
  );
  await tabAgent.clickElement(`Array.from(document.querySelectorAll('[role="dialog"] button')).find((b) => b.innerText.includes("Hẹn ra cổng (chưa có CCCD)"))`);
  await tabAgent.waitForText("Tạo phiếu hẹn ra cổng");
  // Select project PROJ_CRM_1 for joining appointment
  await tabAgent.evalJs(`(() => {
    const dlg = document.querySelector('[role="dialog"]');
    const sel = Array.from(dlg.querySelectorAll("select")).find((s) => Array.from(s.options).some((o) => o.value === "PROJ_CRM_1") && s.closest("label")?.innerText?.includes("Dự án hẹn ra cổng"));
    if (sel) {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(sel, "PROJ_CRM_1");
      sel.dispatchEvent(new Event("change", { bubbles: true }));
    }
  })()`);
  await tabAgent.clickElement(`Array.from(document.querySelectorAll('[role="dialog"] button')).find((b) => b.innerText.includes("Tạo phiếu hẹn ra cổng"))`);
  await tabAgent.waitForText("Chờ QLDA nhập hồ sơ");

  const wT2 = await createWorkerProfile({ displayName: T2_NAME, phone: T2_PHONE, cccd: T2_CCCD });
  const eTier2 = await insertQldaDirectEntry({
    projectId: "PROJ_CRM_1",
    displayName: T2_NAME,
    phone: T2_PHONE,
    cccd: T2_CCCD,
    workerId: wT2.workerId,
    firstWorkDate: todayVn,
    intakeStatus: "CONFIRMED",
  });
  await tabAgent.clickElement(`document.querySelector('[role="dialog"] button[aria-label="Đóng hồ sơ"]')`);

  const { rows: [t2ConvDb] } = await pool.query(
    `select c.queue_state, c.stage, cv.status as conv_status, cv.match_tier, de.recruiter_id::text
       from public.crm_contacts ct
       join public.crm_contact_phones cp on cp.contact_id = ct.contact_id and cp.active = true
       join public.crm_care_cycles c on c.contact_id = ct.contact_id
       join public.crm_conversions cv on cv.care_cycle_id = c.care_cycle_id
       join public.direct_entries de on de.entry_id = cv.entry_id
      where cp.phone_normalized = $1`,
    [T2_PHONE],
  );
  record(
    "Flow 2i. Tier 2 JOINING appointment + QLDA CONFIRMED direct_entry auto-advances to CONVERTED (CONFIRMED) with immutable QLDA recruiter_id",
    t2ConvDb?.conv_status === "CONFIRMED" &&
      t2ConvDb?.stage === "CONVERTED" &&
      t2ConvDb?.queue_state === "CLOSED" &&
      t2ConvDb?.match_tier === "TIER2_HANDOFF_PHONE" &&
      t2ConvDb?.recruiter_id === recQldaId,
    { eTier2: eTier2.entryId, t2ConvDb },
  );

  // =========================================================================
  // FLOW 3: CRM_MANAGER Workflow (Assign QUEUED, Re-engagement Enqueue, Tag CRUD, Tier 3 Approve)
  // =========================================================================
  const tabMgr = await openSession(1440, 900);
  await tabMgr.setAuthCookie("manager", "127.0.0.1");

  // 3a. Tab 1: Dispatch/Assign QUEUED lead -> agent2
  await tabMgr.goto(`${BI_ORIGIN}/crm/management?tab=queue`);
  await tabMgr.waitForText("Đoàn Văn Điều Phối");
  await tabMgr.clickElement(`document.querySelector('input[aria-label="Chọn Đoàn Văn Điều Phối"]')`);
  await tabMgr.setSelectValue("#assign-target-user", agent2.app);
  await tabMgr.clickElement(`Array.from(document.querySelectorAll("button")).find((b) => b.innerText.trim() === "Giao việc")`);
  await tabMgr.waitForFn(`!document.body.innerText.includes("Đoàn Văn Điều Phối")`, "assigned lead leaves QUEUED table");
  const { rows: [assignedCheck] } = await pool.query(
    `select c.queue_state, c.assigned_app_user_id::text
       from public.crm_contacts ct
       join public.crm_contact_phones cp on cp.contact_id = ct.contact_id and cp.active = true
       join public.crm_care_cycles c on c.contact_id = ct.contact_id
      where cp.phone_normalized = '0968111002'`,
  );
  record(
    "Flow 3a. CRM_MANAGER dispatches QUEUED lead to CRM_AGENT",
    assignedCheck?.queue_state === "ASSIGNED" && assignedCheck?.assigned_app_user_id === agent2.app,
    assignedCheck,
  );

  // 3b. /crm/re-engagement: filter & enqueue OFF worker into campaign
  await tabMgr.goto(`${BI_ORIGIN}/crm/re-engagement`);
  await tabMgr.waitForText("Lê Thị Cựu Nhân Viên");
  await tabMgr.setInputValue("#re-search", "0966222333");
  await tabMgr.clickElement(`Array.from(document.querySelectorAll("button[type='submit']")).find((b) => b.innerText.includes("Áp dụng lọc"))`);
  await tabMgr.waitForText("Lê Thị Cựu Nhân Viên");
  await tabMgr.clickElement(`document.querySelector('input[aria-label="Chọn Lê Thị Cựu Nhân Viên"]')`);
  const reengageSelectCheck = await tabMgr.evalJs(`({
    hasEnqProject: Boolean(document.querySelector("#enq-project")),
    hasEnqKcn: Boolean(document.querySelector("#enq-kcn")),
  })`);
  await tabMgr.setSelectValue("#enq-campaign", campRecare.campaign_id);
  await tabMgr.clickElement(`Array.from(document.querySelectorAll('section[aria-label="Hành động đưa vào kho tái chăm sóc"] button')).find((b) => b.innerText.trim() === "Đưa vào Kho chờ")`);
  await tabMgr.waitForText("Kết quả xử lý: đã đưa 1 hồ sơ");
  const { rows: [enqOffRow] } = await pool.query(
    `select c.queue_state, c.target_project_id, c.target_industrial_park_id::text,
            ls.source_channel, ls.campaign_id::text, ls.raw_context
       from public.crm_contacts ct
       join public.crm_contact_phones cp on cp.contact_id = ct.contact_id and cp.active = true
       join public.crm_care_cycles c on c.contact_id = ct.contact_id
       join public.crm_lead_sources ls on ls.care_cycle_id = c.care_cycle_id
      where cp.phone_normalized = '0966222333'`,
  );
  record(
    "Flow 3b. CRM_MANAGER filters & enqueues OFF worker into no-project campaign on /crm/re-engagement (target_project_id=null, #enq-project/#enq-kcn removed)",
    !reengageSelectCheck.hasEnqProject &&
      !reengageSelectCheck.hasEnqKcn &&
      enqOffRow?.queue_state === "QUEUED" &&
      enqOffRow?.source_channel === "OFFBOARDING" &&
      enqOffRow?.campaign_id === campRecare.campaign_id &&
      enqOffRow?.target_project_id === null &&
      enqOffRow?.target_industrial_park_id === null &&
      enqOffRow?.raw_context?.previous_project_id === "PROJ_CRM_1",
    { reengageSelectCheck, enqOffRow },
  );

  // 3c. /crm/management?tab=settings: Create a new colored Tag
  await tabMgr.goto(`${BI_ORIGIN}/crm/management?tab=settings`);
  await tabMgr.waitForText("Danh mục Tag Chăm sóc Phân màu");
  await tabMgr.setInputValue("#tag-code-input", "E2E_VIP_TAG");
  await tabMgr.setInputValue("#tag-label-input", "VIP E2E");
  await tabMgr.clickElement(`Array.from(document.querySelectorAll("button")).find((b) => b.innerText.trim() === "Tím")`);
  await tabMgr.clickElement(`Array.from(document.querySelectorAll("button[type='submit']")).find((b) => b.innerText.includes("Tạo Tag mới"))`);
  await tabMgr.waitForText("VIP E2E");
  const { rows: [newTagRow] } = await pool.query(
    "select code, label, color_key from public.crm_tags where code = 'E2E_VIP_TAG'",
  );
  record(
    "Flow 3c. CRM_MANAGER creates new colored Tag on /crm/management?tab=settings",
    newTagRow?.label === "VIP E2E" && newTagRow?.color_key === "violet",
    newTagRow,
  );

  // 3d. /crm/management?tab=reconcile: Approve Tier 3 PENDING_RECONCILE conversion
  await tabMgr.goto(`${BI_ORIGIN}/crm/management?tab=reconcile`);
  await tabMgr.waitForText("Đặng Thị Quỳnh Như");
  await tabMgr.clickElement(`Array.from(document.querySelectorAll("button")).find((b) => b.innerText.includes("Duyệt ghi công"))`);
  await tabMgr.waitForText("Xác nhận Duyệt");
  await tabMgr.setInputValue("#resolve-reason-input", "Khớp đúng hồ sơ Goertek khi đối soát E2E");
  await tabMgr.clickElement(`Array.from(document.querySelectorAll('[role="dialog"] button[type="submit"]')).find((b) => b.innerText.includes("Xác nhận Duyệt"))`);
  await tabMgr.waitForFn(`!document.body.innerText.includes("Đặng Thị Quỳnh Như")`, "approved Tier 3 item leaves PENDING_RECONCILE list");
  const { rows: [t3Db] } = await pool.query(
    `select cv.status, c.stage, c.queue_state
       from public.crm_conversions cv
       join public.crm_care_cycles c on c.care_cycle_id = cv.care_cycle_id
      where cv.care_cycle_id = $1::uuid`,
    [t3Lead.care_cycle_id],
  );
  record(
    "Flow 3d. CRM_MANAGER approves Tier 3 PENDING_RECONCILE -> CONFIRMED & CONVERTED",
    t3Db?.status === "CONFIRMED" && t3Db?.stage === "CONVERTED" && t3Db?.queue_state === "CLOSED",
    t3Db,
  );

  // =========================================================================
  // FLOW 4: CRM_BOD_VIEWER Isolation
  // =========================================================================
  const tabBod = await openSession(1440, 900);
  await tabBod.setAuthCookie("bodViewer", "127.0.0.1");
  await tabBod.goto(`${BI_ORIGIN}/crm`);
  await tabBod.waitForText("Chế độ BOD · 0-PII");
  await tabBod.waitForText("Convert Tuyển mới");
  await tabBod.waitForText("Convert NLĐ cũ OFF");

  const bodCheck = await tabBod.evalJs(`(async () => {
    const resLeads = await fetch("/api/crm/leads");
    const resReconcile = await fetch("/api/crm/reconcile");
    const resOffboarding = await fetch("/api/crm/offboarding");
    const text = (document.body.innerText || "") + "\\n" + (document.body.textContent || "");
    return {
      path: window.location.pathname,
      search: window.location.search,
      leadsStatus: resLeads.status,
      reconcileStatus: resReconcile.status,
      offboardingStatus: resOffboarding.status,
      hasConvertMatrixCols: text.includes("Convert Tuyển mới") && text.includes("Convert NLĐ cũ OFF"),
      leakedPii:
        text.includes(${JSON.stringify(T1_PHONE)}) ||
        text.includes(${JSON.stringify(T1_CCCD)}) ||
        text.includes(${JSON.stringify(T1_NAME)}) ||
        text.includes(${JSON.stringify(QA_PHONE)}) ||
        text.includes(${JSON.stringify(QA_NAME)}),
    };
  })()`);
  await tabBod.screenshot("crm-e2e-bod-analytics-1440.png", "CRM BOD Viewer 0-PII Funnel and MKT Matrix");
  record(
    "Flow 4. CRM_BOD_VIEWER redirects /crm -> /crm/management?tab=analytics (0-PII) & gets HTTP 403 on PII endpoints",
    bodCheck.path === "/crm/management" &&
      bodCheck.search.includes("tab=analytics") &&
      bodCheck.hasConvertMatrixCols &&
      !bodCheck.leakedPii &&
      bodCheck.leadsStatus === 403 &&
      bodCheck.reconcileStatus === 403 &&
      bodCheck.offboardingStatus === 403,
    bodCheck,
  );

  // =========================================================================
  // FLOW 5: Skins (Default `hr-partner` & Glass `hrpartner-glass`) × Viewports (1440x900 & 390x844)
  // =========================================================================
  const matrixResults = [];
  for (const skin of ["hr-partner", "hrpartner-glass"]) {
    await tabMgr.goto(`${BI_ORIGIN}/crm/leads`);
    await tabMgr.evalJs(`localStorage.setItem("mini-bi-theme", ${JSON.stringify(skin)})`);

    for (const vp of [
      { name: "desktop", w: 1440, h: 900 },
      { name: "mobile", w: 390, h: 844 },
    ]) {
      await tabMgr.setViewport(vp.w, vp.h);

      // /crm/leads (Table + Kanban)
      tabMgr.clearDiagnostics();
      await tabMgr.goto(`${BI_ORIGIN}/crm/leads`);
      await tabMgr.waitForText("Hồ sơ & Chăm sóc");
      const leadsTableMetrics = await tabMgr.evalJs(`({
        theme: document.documentElement.getAttribute("data-theme"),
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
      })`);
      await tabMgr.clickElement(`Array.from(document.querySelectorAll("button")).find((b) => b.innerText.includes("Kanban 5 cột"))`);
      await tabMgr.waitForFn(`Boolean(document.querySelector('[class*="kanbanBoard"]'))`, "kanban board rendered in Flow 5");
      const leadsKanbanMetrics = await tabMgr.evalJs(`({
        theme: document.documentElement.getAttribute("data-theme"),
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
      })`);

      // /crm/re-engagement
      await tabMgr.goto(`${BI_ORIGIN}/crm/re-engagement`);
      await tabMgr.waitForText("Tái chăm sóc NLĐ nghỉ");
      const reengageMetrics = await tabMgr.evalJs(`({
        theme: document.documentElement.getAttribute("data-theme"),
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
      })`);

      // /crm/management
      await tabMgr.goto(`${BI_ORIGIN}/crm/management?tab=analytics`);
      await tabMgr.waitForText("Đối soát & Quản lý CRM");
      const mgmtMetrics = await tabMgr.evalJs(`({
        theme: document.documentElement.getAttribute("data-theme"),
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
      })`);

      if (skin === "hrpartner-glass" && vp.name === "mobile") {
        await tabMgr.goto(`${BI_ORIGIN}/crm/leads`);
        await tabMgr.waitForText("Hồ sơ & Chăm sóc");
        await tabMgr.screenshot("crm-e2e-glass-mobile-390.png", "CRM Leads Glass Skin Mobile 390px 0px overflow");
      }

      const row = {
        skin,
        viewport: vp.name,
        leadsTableOverflow: leadsTableMetrics.scrollWidth - leadsTableMetrics.clientWidth,
        leadsKanbanOverflow: leadsKanbanMetrics.scrollWidth - leadsKanbanMetrics.clientWidth,
        reengageOverflow: reengageMetrics.scrollWidth - reengageMetrics.clientWidth,
        mgmtOverflow: mgmtMetrics.scrollWidth - mgmtMetrics.clientWidth,
        themesMatch:
          leadsTableMetrics.theme === skin &&
          leadsKanbanMetrics.theme === skin &&
          reengageMetrics.theme === skin &&
          mgmtMetrics.theme === skin,
        pageErrors: [...tabMgr.pageErrors],
        consoleErrors: [...tabMgr.consoleErrors],
        responses5xx: [...tabMgr.responses5xx],
      };
      matrixResults.push(row);

      record(
        `Flow 5 [${skin} / ${vp.name}] 0px overflow, 0 pageerror, 0 console.error, 0 5xx`,
        row.themesMatch &&
          row.leadsTableOverflow <= 0 &&
          row.leadsKanbanOverflow <= 0 &&
          row.reengageOverflow <= 0 &&
          row.mgmtOverflow <= 0 &&
          row.pageErrors.length === 0 &&
          row.consoleErrors.length === 0 &&
          row.responses5xx.length === 0,
        row,
      );
    }
  }

  console.log("\n=== CRM V1 WORKSPACE E2E SUMMARY ===");
  console.log(`PASSED_CHECKS=${checks.length}/${checks.length}`);
  for (const s of screenshots) {
    console.log(`Screenshot: ${s.out} | ${s.caption}`);
  }
} finally {
  await cleanup();
}
