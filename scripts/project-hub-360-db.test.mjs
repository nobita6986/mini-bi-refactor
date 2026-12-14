/**
 * Project Hub 360 (#344, PG18) Database Acceptance & Compatibility Suite.
 *
 * Verifies against an isolated real PostgreSQL 18 cluster with all 344 migrations applied:
 *   1. Migration #344 hygiene (strict LF 0 CR bytes, 0 '@' anywhere, 0 savepoints,
 *      0 ALTER DEFAULT PRIVILEGES, 0 DROP ... CASCADE, single begin/commit) +
 *      S0-T1-C security postconditions & service_role-only EXECUTE ACLs.
 *   2. Bidirectional lifecycle_status <-> active sync, direct_entry_project_snapshot
 *      additive fields, and preservation of direct_entry_list/get_project_admin.
 *   3. PREPARING intake block + team scope auto-enable on PREPARING -> ACTIVE,
 *      plus PAUSED/CLOSED team scope grant block (22023 PROJECT_TEAM_SCOPE_STATUS_FORBIDDEN).
 *   4. Province <-> industrial park auto-fill & mismatch error (22023 PROJECT_INDUSTRIAL_PARK_PROVINCE_MISMATCH),
 *      plus rehire cooldown constraints.
 *   5. GPS RBAC (Admin/Catalog Operator OR effective PM), radius 50..2000m, clear, OCC (40001).
 *   6. Strict finance_summary isolation (null unless visibility_scope='ALL' or active PA on project),
 *      exact FIFO overdue + due_today + OPEN periods + salary_advance_requests,
 *      timeline accountant reason redaction, and PT403 for partner/worker/disabled/unmanaged.
 *   7. Workforce summary 0-PII accuracy: 6 channels, pending confirm, hired/off 30d,
 *      early off <7d, avg_off_reporting_lag_days_60d, attendance_anomalies_7d.
 *   8. Accent-insensitive search (crm__internal_fold_vietnamese) and exact 3-digit
 *      millisecond .MS"Z" UTC ISO timestamps on every project_hub_*_v1 RPC response.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { Client } from "pg";

import {
  buildS0T1CAppliedFlags,
  PROJECT_HUB_360_MIGRATION_NAME,
  PROJECT_HUB_360_MEDIA_MIGRATION_NAME,
  runMigrationApply,
  S0_T1_C_MIGRATION_NAME,
  verifyS0T1CSecurityPostconditions,
} from "./lib/migration-validation.mjs";

const ROOT = process.cwd();
const MIGRATION_DIR = path.join(ROOT, "supabase", "migrations");
const ISO_3MS_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const ISO_LIKE_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/;

const TEAM_MAIN = "98df0000-0000-4000-8000-000000000001";
const TEAM_SECOND = "98df0000-0000-4000-8000-000000000002";

let seq = 1;
let cccdSeq = 1;
let empCodeSeq = 910101;
function nextUuid() {
  return `98e00000-0000-4000-8000-${String(seq++).padStart(12, "0")}`;
}
function nextKey(prefix) {
  return `phub_${prefix}_${seq++}`;
}
function nextCccd() {
  return `036096${String(cccdSeq++).padStart(6, "0")}`;
}
function sha256(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function assertAllTimestamps3Ms(value, trail = "root") {
  if (value === null || value === undefined) return;
  if (Array.isArray(value)) {
    value.forEach((item, idx) => assertAllTimestamps3Ms(item, `${trail}[${idx}]`));
    return;
  }
  if (typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      assertAllTimestamps3Ms(v, `${trail}.${k}`);
    }
    return;
  }
  if (typeof value === "string" && ISO_LIKE_RE.test(value)) {
    assert.match(value, ISO_3MS_RE, `Timestamp at ${trail} must use exact 3-digit .MS"Z": ${value}`);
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
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address();
  await new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  return port;
}

async function connect(port, appName = "project_hub_360") {
  const client = new Client({
    host: "127.0.0.1",
    port,
    user: "postgres",
    database: "postgres",
    application_name: appName,
    connectionTimeoutMillis: 5000,
  });
  await client.connect();
  return client;
}

describe("Project Hub 360 (#344, PG18)", () => {
  const clients = [];
  let tmpDir = "";
  let pgData = "";
  let pgLog = "";
  let pgCtl = null;
  let port = 0;
  let started = false;
  let setup = null;

  let TODAY_VN = "";
  let D_5 = "";
  let D_2 = "";
  let D_35 = "";

  let deptByKey = {};
  let ADMIN = null;
  let PM_A = null;
  let PM_B = null;
  let TL_A = null;
  let ACCT_A = null;
  let ACCT_B = null;
  let REC_REG = null;
  let BOD_VIEWER = null;
  let PARTNER_ACTOR = null;
  let WORKER_ACTOR = null;
  let UNMANAGED_ACTOR = null;
  let DISABLED_ACTOR = null;

  let REC_ID_PM_A = null;
  let REC_ID_PM_B = null;
  let REC_ID_REG = null;

  let PROV_1 = null;
  let PROV_2 = null;
  let PARK_1 = null;
  let PARK_2 = null;
  let VENDOR_1 = null;

  async function roleRpcOn(client, roleName, fnName, args = [], casts = []) {
    const placeholders = args
      .map((_, i) => (casts[i] ? `$${i + 1}::${casts[i]}` : `$${i + 1}`))
      .join(", ");
    const sql = `select public.${fnName}(${placeholders}) as data`;
    await client.query(
      `begin; set local deadlock_timeout = '100ms'; set local statement_timeout = '15s'; set local role ${roleName}`,
    );
    try {
      const res = await client.query(sql, args);
      await client.query("commit");
      return res.rows[0]?.data;
    } catch (err) {
      await client.query("rollback").catch(() => {});
      throw err;
    }
  }

  async function serviceRpc(fnName, args = [], casts = [], client = setup) {
    return roleRpcOn(client, "service_role", fnName, args, casts);
  }

  async function tryRoleRpc(roleName, fnName, args = [], casts = [], client = setup) {
    try {
      const data = await roleRpcOn(client, roleName, fnName, args, casts);
      return { ok: true, data };
    } catch (err) {
      return {
        ok: false,
        code: err?.code ?? "ERR",
        message: err?.message ?? String(err),
      };
    }
  }

  async function expectRpcError(fnName, args, casts, expectedCode, expectedPattern) {
    const res = await tryRoleRpc("service_role", fnName, args, casts);
    assert.equal(
      res.ok,
      false,
      `Expected ${fnName} to fail with ${expectedCode}, got ok: ${JSON.stringify(res.data)}`,
    );
    assert.equal(
      res.code,
      expectedCode,
      `Expected SQLSTATE ${expectedCode} on ${fnName}, got ${res.code}: ${res.message}`,
    );
    if (expectedPattern) {
      assert.match(res.message, expectedPattern);
    }
    return res;
  }

  async function seedPerson({ slug, fullName, deptId, authzManaged = true, enabled = true }) {
    const auth = nextUuid();
    const app = nextUuid();
    const personId = nextUuid();
    const empCode = `HRP9${String(seq).padStart(3, "0")}`;
    await setup.query("insert into auth.users (id, email) values ($1::uuid, $2)", [
      auth,
      `${slug}@hrpartner.local`,
    ]);
    await setup.query(
      `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
       values ($1::uuid, $2::uuid, $3, $4, $5, 1)`,
      [app, auth, slug, enabled, authzManaged],
    );
    if (deptId) {
      await setup.query(
        `insert into public.organization_persons (person_id, employee_code, full_name, joined_on, status, version)
         values ($1::uuid, $2, $3, '2025-01-01', 'ACTIVE', 1)`,
        [personId, empCode, fullName],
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
    return { auth, app, personId, fullName, empCode };
  }

  async function seedGroup(code, name, deptId, capabilities, moduleRoles = []) {
    const groupId = nextUuid();
    await setup.query(
      `insert into public.authz_user_groups (group_id, code, name, description, department_id, team_id, is_system_admin, active, version)
       values ($1::uuid, $2, $3, 'Project Hub 360 test group', $4::uuid, null, false, true, 1)`,
      [groupId, code, name, deptId],
    );
    for (const cap of capabilities) {
      await setup.query(
        `insert into public.authz_user_group_capabilities (group_id, capability, started_at, reason)
         values ($1::uuid, $2, '2025-01-01T00:00:00Z', 'Seed cap')`,
        [groupId, cap],
      );
    }
    for (const mr of moduleRoles) {
      await setup.query(
        `insert into public.authz_user_group_module_roles (group_id, module_code, role_code, started_at, reason)
         values ($1::uuid, $2, $3, '2025-01-01T00:00:00Z', 'Seed module role')`,
        [groupId, mr.module, mr.role],
      );
    }
    return groupId;
  }

  async function addGroupMember(groupId, appUserId) {
    await setup.query(
      `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason)
       values ($1::uuid, $2::uuid, 'ADMIN_ASSIGNMENT', 'Seed member')`,
      [groupId, appUserId],
    );
  }

  async function seedRecruiter({ name, appUserId, teamId = TEAM_MAIN }) {
    const recId = nextUuid();
    await setup.query(
      `insert into public.recruiters (recruiter_id, display_name, active, version)
       values ($1::uuid, $2, true, 1)`,
      [recId, name],
    );
    await setup.query(
      `insert into public.recruiter_provider_memberships (recruiter_id, provider_type, valid_from, is_current)
       values ($1::uuid, 'hrp', '2024-01-01', true)`,
      [recId],
    );
    await setup.query(
      `insert into public.recruiter_team_memberships (recruiter_id, team_id, valid_from, is_current)
       values ($1::uuid, $2::uuid, '2024-01-01', true)`,
      [recId, teamId],
    );
    if (appUserId) {
      await setup.query(
        `insert into public.direct_entry_app_user_recruiter_links (
           app_user_id, recruiter_id, verified, is_current, valid_from, suspended_by_account_disable
         ) values ($1::uuid, $2::uuid, true, true, '2024-01-01', false)`,
        [appUserId, recId],
      );
    }
    return recId;
  }

  async function createSubmittedEntryDirect({
    projectId,
    recruiterId,
    creatorAppUserId,
    teamId = TEAM_MAIN,
    firstWorkDate = D_5,
    providerType = "hrp",
    vendorId = null,
    collaboratorId = null,
    isAdsLead = false,
    adsSourceChannel = null,
    assignmentKind = "STANDARD",
    loanHomeEntryId = null,
    intakeStatus = "CONFIRMED",
    status = "ON",
    offEffectiveDate = null,
    offAppliedAt = null,
  }) {
    const entryId = nextUuid();
    const candId = nextUuid();
    const subId = nextUuid();
    const empCode = `hrp-2026-${empCodeSeq++}`;
    const cccd = nextCccd();
    const reasonId = nextUuid();

    await setup.query("begin");
    try {
      await setup.query("insert into public.direct_entry_candidates (candidate_id) values ($1::uuid)", [
        candId,
      ]);
      await setup.query(
        `insert into public.direct_entry_submissions (submission_id, created_by_user_id, state, submitted_at)
         values ($1::uuid, $2::uuid, 'SUBMITTED', now())`,
        [subId, creatorAppUserId],
      );
      await setup.query(
        `insert into public.direct_entries (
           entry_id, submission_id, candidate_id, created_by_user_id, project_id, first_work_date,
           employee_code, worker_details, recruiter_id, team_id, provider_type, vendor_id,
           collaborator_id, labor_type, intake_confirmation_status, intake_confirmed_at,
           assignment_kind, loan_home_entry_id, is_ads_lead, ads_source_channel
         ) values (
           $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, $6::date,
           $7, $8::jsonb, $9::uuid, $10::uuid, $11, $12,
           $13, 'TEMPORARY', $14, case when $14 = 'CONFIRMED' then now() else null end,
           $15, $16::uuid, $17, $18
         )`,
        [
          entryId,
          subId,
          candId,
          creatorAppUserId,
          projectId,
          firstWorkDate,
          empCode,
          JSON.stringify({
            display_name: `Worker ${empCode}`,
            date_of_birth: { state: "unknown" },
            national_id: { state: "provided", value: cccd },
            address: { state: "unknown" },
            phone: { state: "unknown" },
          }),
          recruiterId,
          teamId,
          providerType,
          vendorId,
          collaboratorId,
          intakeStatus,
          assignmentKind,
          loanHomeEntryId,
          isAdsLead,
          adsSourceChannel,
        ],
      );
      await setup.query("commit");
    } catch (err) {
      await setup.query("rollback").catch(() => {});
      throw err;
    }

    await setup.query(
      `insert into public.direct_entry_restricted_reasons (reason_id, actor_user_id, reason_text)
       values ($1::uuid, $2::uuid, 'Seed status')`,
      [reasonId, creatorAppUserId],
    );

    const onEventId = nextUuid();
    await setup.query(
      `insert into public.direct_entry_employment_status_events (
         event_id, entry_id, status, effective_date, version, actor_user_id, reason_id, applied_at
       ) values ($1::uuid, $2::uuid, $3, $4::date, 1, $5::uuid, $6::uuid, now())`,
      [onEventId, entryId, status === "OFF" ? "ON" : status, firstWorkDate, creatorAppUserId, reasonId],
    );

    if (status === "OFF") {
      const offEventId = nextUuid();
      await setup.query(
        `insert into public.direct_entry_employment_status_events (
           event_id, entry_id, status, effective_date, leave_date, leave_reason_text,
           version, actor_user_id, reason_id, applied_at
         ) values (
           $1::uuid, $2::uuid, 'OFF', $3::date, $3::date, 'Resigned in test',
           2, $4::uuid, $5::uuid, coalesce($6::timestamptz, now())
         )`,
        [offEventId, entryId, offEffectiveDate ?? firstWorkDate, creatorAppUserId, reasonId, offAppliedAt],
      );
    }

    return { entryId, candId, subId, empCode };
  }

  before(async () => {
    const initdb = binary("initdb");
    pgCtl = binary("pg_ctl");
    assert.ok(initdb && pgCtl, "PostgreSQL 18 initdb and pg_ctl are required");

    tmpDir = await mkdtemp(path.join(os.tmpdir(), "project-hub-360-pg18-"));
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
      { ignoreOutput: true },
    );
    started = true;

    setup = await connect(port, "phub-setup");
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
      loadConfig: async () => ({ databaseUrl, projectRef: "pg18phub", usesPooler: false }),
      createClient: (url) => new Client({ connectionString: url }),
      log: () => {},
    });
    assert.ok(applyRes.totalCount >= 344, `Expected >= 344 migrations, got ${applyRes.totalCount}`);
    assert.equal(applyRes.appliedCount, applyRes.totalCount);

    const {
      rows: [dates],
    } = await setup.query(`
      select public.direct_entry_authorization_date()::text as today,
             (public.direct_entry_authorization_date() - 5)::text as d5,
             (public.direct_entry_authorization_date() - 2)::text as d2,
             (public.direct_entry_authorization_date() - 35)::text as d35
    `);
    TODAY_VN = dates.today;
    D_5 = dates.d5;
    D_2 = dates.d2;
    D_35 = dates.d35;

    const { rows: depts } = await setup.query(
      "select department_id::text, system_key from public.organization_departments where is_active = true",
    );
    deptByKey = Object.fromEntries(depts.map((r) => [r.system_key, r.department_id]));

    const {
      rows: [sysGrp],
    } = await setup.query(
      "select group_id from public.authz_user_groups where code = 'SYSTEM_ADMIN'",
    );

    await setup.query(
      `insert into public.teams (team_id, code, display_name, active)
       values ($1::uuid, 'TEAM_PHUB_1', 'Team Project Hub 1', true),
              ($2::uuid, 'TEAM_PHUB_2', 'Team Project Hub 2', true)`,
      [TEAM_MAIN, TEAM_SECOND],
    );

    ADMIN = await seedPerson({
      slug: "admin.phub",
      fullName: "Quản Trị Dự Án",
      deptId: deptByKey.MANAGEMENT_BOD,
    });
    await setup.query(
      `insert into public.authz_user_group_members (
         group_id, app_user_id, source_kind, reason, is_protected, protected_reason
       ) values ($1::uuid, $2::uuid, 'ADMIN_ASSIGNMENT', 'Seed Owner', true, 'PROTECTED_OWNER_ADMIN')`,
      [sysGrp.group_id, ADMIN.app],
    );

    const recruiterGrp = await seedGroup("PHUB_REC_GRP", "Nhóm Tuyển Dụng Hub", deptByKey.RECRUITMENT, [
      "entry_create",
      "entry_own",
      "submission_create",
      "change_request_create",
    ]);
    const acctGrp = await seedGroup("PHUB_ACCT_GRP", "Nhóm Kế Toán Dự Án", deptByKey.ACCOUNTING, []);
    const bodGrp = await seedGroup(
      "PHUB_BOD_GRP",
      "Nhóm BOD Viewer",
      deptByKey.MANAGEMENT_BOD,
      [],
      [{ module: "crm", role: "CRM_BOD_VIEWER" }],
    );

    PM_A = await seedPerson({
      slug: "pma.phub",
      fullName: "Nguyễn Quản Lý A",
      deptId: deptByKey.RECRUITMENT,
    });
    await addGroupMember(recruiterGrp, PM_A.app);
    REC_ID_PM_A = await seedRecruiter({ name: "Nguyễn Quản Lý A", appUserId: PM_A.app });

    PM_B = await seedPerson({
      slug: "pmb.phub",
      fullName: "Trần Quản Lý B",
      deptId: deptByKey.RECRUITMENT,
    });
    await addGroupMember(recruiterGrp, PM_B.app);
    REC_ID_PM_B = await seedRecruiter({ name: "Trần Quản Lý B", appUserId: PM_B.app });

    TL_A = await seedPerson({
      slug: "tla.phub",
      fullName: "Lê Trưởng Nhóm A",
      deptId: deptByKey.RECRUITMENT,
    });
    await addGroupMember(recruiterGrp, TL_A.app);
    const tlRecId = await seedRecruiter({ name: "Lê Trưởng Nhóm A", appUserId: TL_A.app });
    await setup.query(
      `insert into public.direct_entry_team_leader_assignments (
         team_id, leader_app_user_id, leader_recruiter_id, valid_from, is_current
       ) values ($1::uuid, $2::uuid, $3::uuid, '2024-01-01', true)`,
      [TEAM_MAIN, TL_A.app, tlRecId],
    );

    ACCT_A = await seedPerson({
      slug: "accta.phub",
      fullName: "Phạm Kế Toán A",
      deptId: deptByKey.ACCOUNTING,
    });
    await addGroupMember(acctGrp, ACCT_A.app);

    ACCT_B = await seedPerson({
      slug: "acctb.phub",
      fullName: "Vũ Kế Toán B",
      deptId: deptByKey.ACCOUNTING,
    });
    await addGroupMember(acctGrp, ACCT_B.app);

    REC_REG = await seedPerson({
      slug: "rec.phub",
      fullName: "Hoàng Nhân Viên Tuyển Dụng",
      deptId: deptByKey.RECRUITMENT,
    });
    await addGroupMember(recruiterGrp, REC_REG.app);
    REC_ID_REG = await seedRecruiter({ name: "Hoàng Nhân Viên Tuyển Dụng", appUserId: REC_REG.app });

    BOD_VIEWER = await seedPerson({
      slug: "bod.phub",
      fullName: "Đặng Giám Đốc",
      deptId: deptByKey.MANAGEMENT_BOD,
    });
    await addGroupMember(bodGrp, BOD_VIEWER.app);

    PARTNER_ACTOR = await seedPerson({ slug: "partner.phub", fullName: "Partner User", deptId: null });
    WORKER_ACTOR = await seedPerson({ slug: "worker.phub", fullName: "Worker User", deptId: null });
    UNMANAGED_ACTOR = await seedPerson({
      slug: "unmanaged.phub",
      fullName: "Unmanaged User",
      deptId: null,
      authzManaged: false,
    });
    DISABLED_ACTOR = await seedPerson({
      slug: "disabled.phub",
      fullName: "Disabled User",
      deptId: null,
      enabled: false,
    });

    // Seed vendor + partner account + worker account
    VENDOR_1 = "vendor_phub_1";
    await setup.query(
      `insert into public.vendors (vendor_id, display_name, active, version)
       values ($1, 'Nhà Cung Cấp Hub 1', true, 1)`,
      [VENDOR_1],
    );
    await setup.query(
      `update public.partner_accounts
          set app_user_id = $2::uuid,
              username = 'partner.phub',
              account_state = 'ACTIVE',
              activated_at = now(),
              must_change_password = false
        where vendor_id = $1`,
      [VENDOR_1, PARTNER_ACTOR.app],
    );
    await setup.query(
      `insert into public.worker_accounts (
         worker_account_id, cccd_normalized, cccd_last4, internal_login_code,
         app_user_id, display_name, account_state, activated_at
       ) values ($1::uuid, '036096999001', '9001', $2, $3::uuid, 'Worker User', 'ACTIVE', now())`,
      [nextUuid(), `nld_${"1".repeat(32)}`, WORKER_ACTOR.app],
    );

    // Fetch existing provinces & parks seeded by recruitment location foundation
    const { rows: provRows } = await setup.query(
      "select province_id::text, province_code, display_name from public.administrative_provinces where active = true order by province_code asc limit 2",
    );
    assert.ok(provRows.length >= 2, "Expected >= 2 active provinces");
    PROV_1 = provRows[0].province_id;
    PROV_2 = provRows[1].province_id;

    const {
      rows: [p1Park],
    } = await setup.query(
      "select industrial_park_id::text from public.industrial_parks where province_id = $1::uuid and active = true limit 1",
      [PROV_1],
    );
    const {
      rows: [p2Park],
    } = await setup.query(
      "select industrial_park_id::text from public.industrial_parks where province_id = $1::uuid and active = true limit 1",
      [PROV_2],
    );
    assert.ok(p1Park && p2Park, "Expected active parks in both provinces");
    PARK_1 = p1Park.industrial_park_id;
    PARK_2 = p2Park.industrial_park_id;
  });

  after(async () => {
    for (const c of clients) {
      await c.end().catch(() => {});
    }
    if (started && pgCtl && pgData) {
      spawnSync(pgCtl, ["-D", pgData, "-m", "fast", "-w", "stop"], {
        encoding: "utf8",
        windowsHide: true,
        stdio: "ignore",
      });
    }
    if (tmpDir) {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("1. verifies #344 SQL hygiene and S0-T1-C ACL postconditions", async () => {
    const sqlPath = path.join(MIGRATION_DIR, PROJECT_HUB_360_MIGRATION_NAME);
    const sqlText = await readFile(sqlPath, "utf8");
    assert.equal(sqlText.includes("\r"), false, "strict LF: zero CR bytes");
    assert.equal(sqlText.includes("@"), false, "zero '@' anywhere in #344");
    assert.equal(/\bsavepoint\b/i.test(sqlText), false, "zero SAVEPOINT");
    assert.equal(/\balter\s+default\s+privileges\b/i.test(sqlText), false, "zero ALTER DEFAULT PRIVILEGES");
    assert.equal(/\bdrop\b[\s\S]{0,60}\bcascade\b/i.test(sqlText), false, "zero DROP ... CASCADE");

    const s0Sql = await readFile(path.join(MIGRATION_DIR, S0_T1_C_MIGRATION_NAME), "utf8");
    const { rows: applied } = await setup.query("select version from public.schema_migrations");
    const flags = buildS0T1CAppliedFlags(new Set(applied.map((r) => r.version)));
    assert.equal(flags.projectHub360Applied, true);

    const post = await verifyS0T1CSecurityPostconditions(setup, s0Sql, flags);
    assert.equal(post.ok, true, post.reason);
  });

  it("2. enforces strict internal actor gate (PT403) and preserves legacy direct_entry_* contracts", async () => {
    for (const bad of [PARTNER_ACTOR, WORKER_ACTOR, UNMANAGED_ACTOR, DISABLED_ACTOR]) {
      await expectRpcError(
        "project_hub_get_filter_catalogs_v1",
        [bad.auth, bad.app],
        ["uuid", "uuid"],
        "PT403",
        /PROJECT_HUB_FORBIDDEN/,
      );
      await expectRpcError(
        "project_hub_list_projects_v1",
        [bad.auth, bad.app],
        ["uuid", "uuid"],
        "PT403",
        /PROJECT_HUB_FORBIDDEN/,
      );
    }

    const catalogs = await serviceRpc("project_hub_get_filter_catalogs_v1", [ADMIN.auth, ADMIN.app], [
      "uuid",
      "uuid",
    ]);
    assertAllTimestamps3Ms(catalogs, "catalogs");
    assert.ok(catalogs.provinces.length >= 2);
    assert.ok(catalogs.industrial_parks.length >= 2);
    assert.ok(catalogs.manager_candidates.some((m) => m.recruiter_id === REC_ID_PM_A));
    assert.ok(catalogs.accountant_candidates.some((a) => a.app_user_id === ACCT_A.app));
    assert.ok(catalogs.teams.some((t) => t.team_id === TEAM_MAIN));
    assert.equal(catalogs.permissions.can_edit_master, true);
    assert.equal(catalogs.permissions.can_view_finance_summary, true);
  });

  it("3. enforces province<->park consistency, PREPARING intake block, PAUSED/CLOSED team scope block, and auto-enable on activation", async () => {
    // Mismatched province + park -> 22023 PROJECT_INDUSTRIAL_PARK_PROVINCE_MISMATCH
    await expectRpcError(
      "project_hub_create_project_v1",
      [
        ADMIN.auth,
        ADMIN.app,
        "prj_mismatch",
        "Dự Án Mismatch",
        "ACTIVE",
        "NORMAL",
        null,
        null,
        PROV_1,
        PARK_2,
        "ALLOWED",
        null,
        null,
        "Test mismatch",
        nextUuid(),
      ],
      ["uuid", "uuid", "text", "text", "text", "text", "text", "text", "uuid", "uuid", "text", "integer", "text", "text", "text"],
      "22023",
      /PROJECT_INDUSTRIAL_PARK_PROVINCE_MISMATCH/,
    );

    // Create PREPARING project with park only -> auto-fills default_province_id = PROV_1 and sets active = false
    const prepCreated = await serviceRpc(
      "project_hub_create_project_v1",
      [
        ADMIN.auth,
        ADMIN.app,
        "prj_prep_360",
        "Dự Án Chuẩn Bị Alpha",
        "PREPARING",
        "URGENT",
        "Khách Hàng Alpha",
        "Điện tử",
        null,
        PARK_1,
        "AFTER_COOLDOWN",
        30,
        "Lưu ý vận hành ban đầu",
        "Khởi tạo dự án chuẩn bị",
        nextUuid(),
      ],
      ["uuid", "uuid", "text", "text", "text", "text", "text", "text", "uuid", "uuid", "text", "integer", "text", "text", "text"],
    );
    assert.equal(prepCreated.active, false);
    assert.equal(prepCreated.lifecycle_status, "PREPARING");
    assert.equal(prepCreated.default_province_id, PROV_1);
    assert.equal(prepCreated.default_industrial_park_id, PARK_1);

    // Verify snapshot stored in direct_entry_project_revisions contains additive fields
    const {
      rows: [rev1],
    } = await setup.query(
      "select after_snapshot from public.direct_entry_project_revisions where project_id = 'prj_prep_360' and version = 1",
    );
    assert.equal(rev1.after_snapshot.lifecycle_status, "PREPARING");
    assert.equal(rev1.after_snapshot.priority_level, "URGENT");
    assert.equal(rev1.after_snapshot.rehire_cooldown_days, 30);

    // Grant team scope on PREPARING -> allowed, is_current = false!
    const prepScope = await serviceRpc(
      "project_hub_grant_team_scope_v1",
      [ADMIN.auth, ADMIN.app, "prj_prep_360", TEAM_MAIN, 0, null, "Gán tổ khi PREPARING", nextUuid()],
      ["uuid", "uuid", "text", "uuid", "integer", "date", "text", "text"],
    );
    assert.equal(prepScope.is_current, false);
    assertAllTimestamps3Ms(prepScope, "prepScope");

    // Assign PM_A to PREPARING project (for later tests)
    await setup.query(
      `insert into public.direct_entry_project_manager_assignments (project_id, manager_recruiter_id, is_current, valid_from)
       values ('prj_prep_360', $1::uuid, true, $2::date)`,
      [REC_ID_PM_A, D_35],
    );

    // Verify intake is blocked while PREPARING (active = false)
    await expectRpcError(
      "direct_entry_create_full_profile_batch",
      [
        PM_A.auth,
        PM_A.app,
        "worker-profile/1.0",
        JSON.stringify([
          {
            project_id: "prj_prep_360",
            first_work_date: TODAY_VN,
            employee_code: `hrp-2026-${empCodeSeq++}`,
            recruiter_id: REC_ID_PM_A,
            labor_type: "TEMPORARY",
            display_name: "Blocked Worker",
            worker_details: {
              gender: { state: "provided", value: "MALE" },
              date_of_birth: { state: "provided", value: "1998-01-01" },
              national_id: { state: "provided", value: nextCccd() },
              national_id_issued_at: { state: "omitted" },
              national_id_issued_place: { state: "omitted" },
              address: { state: "provided", value: "Bắc Ninh" },
              phone: { state: "provided", value: "0911111111" },
            },
            general_note: { state: "omitted" },
            payment: null,
            employment: null,
          },
        ]),
        nextUuid(),
      ],
      ["uuid", "uuid", "text", "jsonb", "text"],
      "22023",
      /PROJECT_NOT_ACTIVE/,
    );

    // Transition PREPARING -> ACTIVE -> active flips true AND team scope auto-enables is_current = true!
    const activated = await serviceRpc(
      "project_hub_update_profile_v1",
      [
        ADMIN.auth,
        ADMIN.app,
        "prj_prep_360",
        1,
        JSON.stringify({ lifecycle_status: "ACTIVE" }),
        "Chính thức mở tuyển",
        nextUuid(),
      ],
      ["uuid", "uuid", "text", "integer", "jsonb", "text", "text"],
    );
    assert.equal(activated.active, true);
    assert.equal(activated.lifecycle_status, "ACTIVE");
    assert.equal(activated.version, 2);

    const {
      rows: [scopeAfterActivate],
    } = await setup.query(
      "select is_current from public.direct_entry_project_team_scopes where mapping_id = $1::uuid",
      [prepScope.mapping_id],
    );
    assert.equal(scopeAfterActivate.is_current, true, "Team scope auto-enabled when PREPARING -> ACTIVE");

    // Create a CLOSED project -> grant team scope blocked with 22023 PROJECT_TEAM_SCOPE_STATUS_FORBIDDEN
    await serviceRpc(
      "project_hub_create_project_v1",
      [
        ADMIN.auth,
        ADMIN.app,
        "prj_closed_360",
        "Dự Án Đã Đóng Beta",
        "CLOSED",
        "NORMAL",
        null,
        null,
        PROV_2,
        PARK_2,
        "NOT_ALLOWED",
        null,
        null,
        "Khởi tạo dự án đóng",
        nextUuid(),
      ],
      ["uuid", "uuid", "text", "text", "text", "text", "text", "text", "uuid", "uuid", "text", "integer", "text", "text", "text"],
    );
    await expectRpcError(
      "project_hub_grant_team_scope_v1",
      [ADMIN.auth, ADMIN.app, "prj_closed_360", TEAM_MAIN, 0, null, "Blocked closed", nextUuid()],
      ["uuid", "uuid", "text", "uuid", "integer", "date", "text", "text"],
      "22023",
      /PROJECT_TEAM_SCOPE_STATUS_FORBIDDEN/,
    );

    // Legacy direct_entry_set_project_active bidirectional sync: active=false -> PAUSED, active=true -> ACTIVE
    await serviceRpc(
      "direct_entry_set_project_active",
      [ADMIN.auth, ADMIN.app, "prj_prep_360", false, 2, "Tạm ngưng thử nghiệm", nextUuid()],
      ["uuid", "uuid", "text", "boolean", "integer", "text", "text"],
    );
    const {
      rows: [pausedRow],
    } = await setup.query(
      "select active, lifecycle_status, version from public.direct_entry_projects where project_id = 'prj_prep_360'",
    );
    assert.equal(pausedRow.active, false);
    assert.equal(pausedRow.lifecycle_status, "PAUSED");

    await serviceRpc(
      "direct_entry_set_project_active",
      [ADMIN.auth, ADMIN.app, "prj_prep_360", true, pausedRow.version, "Kích hoạt lại", nextUuid()],
      ["uuid", "uuid", "text", "boolean", "integer", "text", "text"],
    );
    const {
      rows: [reactivatedRow],
    } = await setup.query(
      "select active, lifecycle_status, version from public.direct_entry_projects where project_id = 'prj_prep_360'",
    );
    assert.equal(reactivatedRow.active, true);
    assert.equal(reactivatedRow.lifecycle_status, "ACTIVE");

    // Legacy direct_entry_list_projects_admin and direct_entry_get_project_admin preserve exact 11-key shape
    const legacyAdmin = await serviceRpc(
      "direct_entry_get_project_admin",
      [ADMIN.auth, ADMIN.app, "prj_prep_360"],
      ["uuid", "uuid", "text"],
    );
    assert.deepEqual(
      Object.keys(legacyAdmin).sort(),
      [
        "active",
        "active_assignment_count",
        "can_assign_managers",
        "can_manage_project_master",
        "created_at",
        "display_name",
        "location",
        "project_id",
        "revision_count",
        "updated_at",
        "version",
      ],
    );
  });

  it("4. enforces GPS RBAC, radius bounds, clear, and OCC (40001)", async () => {
    const {
      rows: [pRow],
    } = await setup.query("select version from public.direct_entry_projects where project_id = 'prj_prep_360'");
    let ver = Number(pRow.version);

    // PM_B (not assigned to prj_prep_360) and REC_REG are denied (42501)
    await expectRpcError(
      "project_hub_update_location_v1",
      [PM_B.auth, PM_B.app, "prj_prep_360", ver, "KCN A", 21.1234567, 106.1234567, 250, false, "Try GPS", nextUuid()],
      ["uuid", "uuid", "text", "integer", "text", "numeric", "numeric", "integer", "boolean", "text", "text"],
      "42501",
      /PROJECT_GPS_DENIED/,
    );
    await expectRpcError(
      "project_hub_update_location_v1",
      [REC_REG.auth, REC_REG.app, "prj_prep_360", ver, "KCN A", 21.1234567, 106.1234567, 250, false, "Try GPS", nextUuid()],
      ["uuid", "uuid", "text", "integer", "text", "numeric", "numeric", "integer", "boolean", "text", "text"],
      "42501",
      /PROJECT_GPS_DENIED/,
    );

    // Radius out of 50..2000 -> 22023
    await expectRpcError(
      "project_hub_update_location_v1",
      [PM_A.auth, PM_A.app, "prj_prep_360", ver, "KCN A", 21.1234567, 106.1234567, 49, false, "Bad radius", nextUuid()],
      ["uuid", "uuid", "text", "integer", "text", "numeric", "numeric", "integer", "boolean", "text", "text"],
      "22023",
      /PROJECT_LOCATION_INVALID/,
    );

    // Stale OCC version -> 40001
    await expectRpcError(
      "project_hub_update_location_v1",
      [PM_A.auth, PM_A.app, "prj_prep_360", ver - 1, "KCN A", 21.1234567, 106.1234567, 300, false, "Stale OCC", nextUuid()],
      ["uuid", "uuid", "text", "integer", "text", "numeric", "numeric", "integer", "boolean", "text", "text"],
      "40001",
      /VERSION_CONFLICT/,
    );

    // Effective PM_A sets GPS cleanly
    const gpsSet = await serviceRpc(
      "project_hub_update_location_v1",
      [PM_A.auth, PM_A.app, "prj_prep_360", ver, "Lô B2 KCN Quế Võ", 21.1357912, 106.1468023, 350, false, "Ghim GPS cổng chính", nextUuid()],
      ["uuid", "uuid", "text", "integer", "text", "numeric", "numeric", "integer", "boolean", "text", "text"],
    );
    assertAllTimestamps3Ms(gpsSet, "gpsSet");
    assert.equal(gpsSet.version, ver + 1);
    assert.equal(gpsSet.location.radius_meters, 350);
    assert.match(gpsSet.location.confirmed_at, ISO_3MS_RE);

    // Clear GPS cleanly
    const gpsCleared = await serviceRpc(
      "project_hub_update_location_v1",
      [ADMIN.auth, ADMIN.app, "prj_prep_360", gpsSet.version, null, null, null, 200, true, "Xóa ghim cũ", nextUuid()],
      ["uuid", "uuid", "text", "integer", "text", "numeric", "numeric", "integer", "boolean", "text", "text"],
    );
    assert.equal(gpsCleared.location, null);
    assert.equal(gpsCleared.version, gpsSet.version + 1);
  });

  it("5. isolates finance_summary fail-closed, computes FIFO overdue/due_today + workforce lag + 6 channels + 3ms timestamps", async () => {
    // Create active second project for cross-project accountant & loan isolation
    await serviceRpc(
      "project_hub_create_project_v1",
      [
        ADMIN.auth,
        ADMIN.app,
        "prj_active_b",
        "Dự Án Active Beta",
        "ACTIVE",
        "NORMAL",
        null,
        null,
        PROV_2,
        PARK_2,
        "ALLOWED",
        null,
        null,
        "Tạo dự án B cho kiểm thử phân quyền kế toán",
        nextUuid(),
      ],
      ["uuid", "uuid", "text", "text", "text", "text", "text", "text", "uuid", "uuid", "text", "integer", "text", "text", "text"],
    );

    // Assign ACCT_A to prj_prep_360, ACCT_B to prj_active_b via canonical RPC
    await serviceRpc(
      "vendor_finance_assign_project_accountant_admin",
      [ADMIN.auth, ADMIN.app, "prj_prep_360", ACCT_A.app, 0, TODAY_VN, "Lý do kế toán nhạy cảm A", nextUuid(), "e".repeat(64)],
      ["uuid", "uuid", "text", "uuid", "integer", "date", "text", "uuid", "text"],
    );
    await serviceRpc(
      "vendor_finance_assign_project_accountant_admin",
      [ADMIN.auth, ADMIN.app, "prj_active_b", ACCT_B.app, 0, TODAY_VN, "Lý do kế toán nhạy cảm B", nextUuid(), "f".repeat(64)],
      ["uuid", "uuid", "text", "uuid", "integer", "date", "text", "uuid", "text"],
    );

    // Seed open accounting period + vendor_finance_entries (1 overdue debt 500k, 1 due_today debt 200k, 1 payment 100k -> FIFO remaining overdue=400k, due_today=200k, total=600k)
    await setup.query("begin");
    await setup.query("set local vendor_finance.period_write_marker = 'on'");
    const {
      rows: [periodRow],
    } = await setup.query(
      `insert into public.finance_accounting_periods (
         period_code, label, start_date, end_date, status, created_by_user_id
       ) values ('KY_2026_12', 'Kỳ công nợ tháng 12/2026', $1::date, $2::date, 'OPEN', $3::uuid)
       returning period_id`,
      [D_35, TODAY_VN, ADMIN.app],
    );
    await setup.query("commit");

    await serviceRpc(
      "vendor_finance_record_entry",
      [
        ADMIN.auth,
        ADMIN.app,
        VENDOR_1,
        "prj_prep_360",
        "SEASONAL",
        "DEBT_RECORDED",
        "500000",
        D_5,
        "Nợ quá hạn",
        nextUuid(),
        "a".repeat(64),
        "VENDOR",
        VENDOR_1,
        D_2,
        null,
        periodRow.period_id,
      ],
      ["uuid", "uuid", "text", "text", "text", "text", "text", "date", "text", "uuid", "text", "text", "text", "date", "text", "uuid"],
    );
    await serviceRpc(
      "vendor_finance_record_entry",
      [
        ADMIN.auth,
        ADMIN.app,
        VENDOR_1,
        "prj_prep_360",
        "SEASONAL",
        "DEBT_RECORDED",
        "200000",
        D_2,
        "Nợ đến hạn hôm nay",
        nextUuid(),
        "b".repeat(64),
        "VENDOR",
        VENDOR_1,
        TODAY_VN,
        null,
        periodRow.period_id,
      ],
      ["uuid", "uuid", "text", "text", "text", "text", "text", "date", "text", "uuid", "text", "text", "text", "date", "text", "uuid"],
    );
    await serviceRpc(
      "vendor_finance_record_entry",
      [
        ADMIN.auth,
        ADMIN.app,
        VENDOR_1,
        "prj_prep_360",
        "SEASONAL",
        "PAYMENT_RECORDED",
        "100000",
        D_2,
        "Trả một phần",
        nextUuid(),
        "c".repeat(64),
        "VENDOR",
        VENDOR_1,
        null,
        null,
        periodRow.period_id,
      ],
      ["uuid", "uuid", "text", "text", "text", "text", "text", "date", "text", "uuid", "text", "text", "text", "date", "text", "uuid"],
    );

    // Seed workforce entries across 6 channels + OFF lag (2d & 4d => avg 3.0d) + early off (<7d) + pending confirm
    await setup.query(
      `insert into public.collaborators (collaborator_id, display_name, active, version)
       values ('ctv_phub_1', 'CTV Test 1', true, 1)`,
    );
    const homeEntry = await createSubmittedEntryDirect({
      projectId: "prj_prep_360",
      recruiterId: REC_ID_PM_A,
      creatorAppUserId: PM_A.app,
      firstWorkDate: D_5,
      status: "ON",
    });
    // hrp_ads_on
    await createSubmittedEntryDirect({
      projectId: "prj_prep_360",
      recruiterId: REC_ID_PM_A,
      creatorAppUserId: PM_A.app,
      firstWorkDate: D_5,
      isAdsLead: true,
      adsSourceChannel: "ZALO_OA",
      status: "ON",
    });
    // hrp_ctv_on
    await createSubmittedEntryDirect({
      projectId: "prj_prep_360",
      recruiterId: REC_ID_PM_A,
      creatorAppUserId: PM_A.app,
      firstWorkDate: D_5,
      collaboratorId: "ctv_phub_1",
      status: "ON",
    });
    // vendor_on (requires a vendor-affiliated recruiter + __system_vendor__ team)
    const {
      rows: [sysVendorTeam],
    } = await setup.query("select public.direct_entry_system_vendor_team_id()::text as team_id");
    const vendorRecId = nextUuid();
    await setup.query(
      `insert into public.recruiters (recruiter_id, display_name, active, version)
       values ($1::uuid, 'Recruiter NCC 1', true, 1)`,
      [vendorRecId],
    );
    await setup.query(
      `insert into public.recruiter_provider_memberships (recruiter_id, provider_type, vendor_id, valid_from, is_current)
       values ($1::uuid, 'vendor', $2, '2024-01-01', true)`,
      [vendorRecId, VENDOR_1],
    );
    await createSubmittedEntryDirect({
      projectId: "prj_prep_360",
      recruiterId: vendorRecId,
      creatorAppUserId: PM_A.app,
      teamId: sysVendorTeam.team_id,
      firstWorkDate: D_5,
      providerType: "vendor",
      vendorId: VENDOR_1,
      status: "ON",
    });
    // temp_loan_in_on (borrowed from prj_active_b)
    const closedHome = await createSubmittedEntryDirect({
      projectId: "prj_active_b",
      recruiterId: REC_ID_PM_B,
      creatorAppUserId: PM_B.app,
      firstWorkDate: D_35,
      status: "ON",
    });
    await createSubmittedEntryDirect({
      projectId: "prj_prep_360",
      recruiterId: REC_ID_PM_A,
      creatorAppUserId: PM_A.app,
      firstWorkDate: D_2,
      assignmentKind: "TEMPORARY_LOAN",
      loanHomeEntryId: closedHome.entryId,
      status: "ON",
    });
    // temp_loan_out_on (homeEntry loaned to prj_active_b)
    await createSubmittedEntryDirect({
      projectId: "prj_active_b",
      recruiterId: REC_ID_PM_B,
      creatorAppUserId: PM_B.app,
      firstWorkDate: D_2,
      assignmentKind: "TEMPORARY_LOAN",
      loanHomeEntryId: homeEntry.entryId,
      status: "ON",
    });
    // Pending confirmation entry
    await createSubmittedEntryDirect({
      projectId: "prj_prep_360",
      recruiterId: REC_ID_REG,
      creatorAppUserId: REC_REG.app,
      firstWorkDate: D_2,
      intakeStatus: "PENDING",
      status: "UNCONFIRMED",
    });
    // Two OFF entries: D_5 work -> D_5 off reported TODAY_VN (5d lag) & D_2 work -> D_2 off reported D_2 (0d lag) => avg 2.5d? Let's compute exact lag from D_2 -> TODAY_VN (2d) and D_5 -> D_2 (3d) => wait: use VN noon timestamps!
    const {
      rows: [lagTs],
    } = await setup.query(
      `select (($1::date)::timestamp + interval '12 hours') at time zone 'Asia/Ho_Chi_Minh' as ts_today,
              (($2::date)::timestamp + interval '12 hours') at time zone 'Asia/Ho_Chi_Minh' as ts_d2`,
      [TODAY_VN, D_2],
    );
    // Entry 1: first_work_date = D_5, off_effective_date = D_5 (0d tenure -> early_off <7d), applied_at = ts_today -> lag = 5 days!
    const off1 = await createSubmittedEntryDirect({
      projectId: "prj_prep_360",
      recruiterId: REC_ID_PM_A,
      creatorAppUserId: PM_A.app,
      firstWorkDate: D_5,
      status: "OFF",
      offEffectiveDate: D_5,
      offAppliedAt: lagTs.ts_today,
    });
    // Entry 2: first_work_date = D_35, off_effective_date = D_5 (30d tenure -> NOT early off), applied_at = ts_d2 -> lag = 3 days!
    await createSubmittedEntryDirect({
      projectId: "prj_prep_360",
      recruiterId: REC_ID_PM_A,
      creatorAppUserId: PM_A.app,
      firstWorkDate: D_35,
      status: "OFF",
      offEffectiveDate: D_5,
      offAppliedAt: lagTs.ts_d2,
    });
    // Seed 1 salary advance request (OPEN, 500k)
    await setup.query("begin");
    await setup.query("set local salary_advance.write_marker = 'on'");
    await setup.query(
      `insert into public.salary_advance_requests (
         project_id, worker_entry_id, requested_amount_vnd, initial_content, request_state, created_by_user_id, last_actor_user_id
       ) values ('prj_prep_360', $1::uuid, 500000, 'Tạm ứng test', 'OPEN', $2::uuid, $2::uuid)`,
      [homeEntry.entryId, PM_A.app],
    );
    await setup.query("commit");
    // Seed 1 worker attendance event out-of-radius + missing checkout
    const {
      rows: [waRow],
    } = await setup.query(
      "select worker_account_id from public.worker_accounts where app_user_id = $1::uuid",
      [WORKER_ACTOR.app],
    );
    await setup.query(
      `insert into public.worker_attendance_events (
         worker_account_id, entry_id, employee_code_snapshot, project_id, project_version_snapshot,
         punch_type, shift_business_date, recorded_at, latitude, longitude, accuracy_meters,
         gps_captured_at, project_latitude_snapshot, project_longitude_snapshot,
         radius_meters_used, distance_meters_exact, client_request_id, request_fingerprint
       ) values (
         $1::uuid, $2::uuid, $3, 'prj_prep_360', 1,
         'CHECK_IN', $4::date, now() - interval '24 hours', 21.1, 106.1, 10,
         now() - interval '24 hours', 21.1, 106.1,
         200, 450.5, $5::uuid, repeat('d', 64)
       )`,
      [waRow.worker_account_id, homeEntry.entryId, homeEntry.empCode, D_2, nextUuid()],
    );

    // 1) ACCT_A (assigned PA on prj_prep_360) sees finance_summary, NOT workforce_summary
    const detailAcctA = await serviceRpc(
      "project_hub_get_project_detail_v1",
      [ACCT_A.auth, ACCT_A.app, "prj_prep_360"],
      ["uuid", "uuid", "text"],
    );
    assertAllTimestamps3Ms(detailAcctA, "detailAcctA");
    assert.equal(detailAcctA.permissions.can_view_finance_summary, true);
    assert.equal(detailAcctA.permissions.can_view_workforce_stats, false);
    assert.equal(detailAcctA.workforce_summary, null);
    assert.ok(detailAcctA.finance_summary !== null);
    assert.equal(detailAcctA.finance_summary.net_balance_minor, "600000");
    assert.equal(detailAcctA.finance_summary.overdue_payable_minor, "400000");
    assert.equal(detailAcctA.finance_summary.overdue_entry_count, 1);
    assert.equal(detailAcctA.finance_summary.due_today_payable_minor, "200000");
    assert.equal(detailAcctA.finance_summary.due_today_entry_count, 1);
    assert.ok(detailAcctA.finance_summary.open_periods.some((p) => p.period_code === "KY_2026_12"));
    assert.equal(detailAcctA.finance_summary.salary_advance_summary.open_count, 1);
    assert.equal(detailAcctA.finance_summary.salary_advance_summary.open_amount_vnd, "500000");

    // 2) ACCT_B (only assigned to prj_closed_360), PM_A, TL_A, BOD_VIEWER, REC_REG -> finance_summary STRICTLY null on prj_prep_360!
    for (const actor of [ACCT_B, PM_A, TL_A, BOD_VIEWER, REC_REG]) {
      const det = await serviceRpc(
        "project_hub_get_project_detail_v1",
        [actor.auth, actor.app, "prj_prep_360"],
        ["uuid", "uuid", "text"],
      );
      assert.equal(det.permissions.can_view_finance_summary, false, `${actor.fullName} must NOT have finance permission`);
      assert.equal(det.finance_summary, null, `${actor.fullName} must receive finance_summary === null`);
    }

    // 3) PM_A, TL_A, BOD_VIEWER see workforce_summary; REC_REG gets workforce_summary === null
    const detRec = await serviceRpc(
      "project_hub_get_project_detail_v1",
      [REC_REG.auth, REC_REG.app, "prj_prep_360"],
      ["uuid", "uuid", "text"],
    );
    assert.equal(detRec.permissions.can_view_workforce_stats, false);
    assert.equal(detRec.workforce_summary, null);

    const detPmA = await serviceRpc(
      "project_hub_get_project_detail_v1",
      [PM_A.auth, PM_A.app, "prj_prep_360"],
      ["uuid", "uuid", "text"],
    );
    assertAllTimestamps3Ms(detPmA, "detPmA");
    assert.equal(detPmA.permissions.can_view_workforce_stats, true);
    const wf = detPmA.workforce_summary;
    assert.ok(wf !== null);
    assert.equal(wf.active_on_count, 5);
    assert.equal(wf.pending_confirm_count, 1);
    assert.equal(wf.off_30d_count, 2);
    assert.equal(wf.early_off_lt_7d_30d_count, 1);
    assert.equal(wf.avg_off_reporting_lag_days_60d, 4); // avg(5, 3) = 4.0
    assert.deepEqual(wf.channel_split, {
      hrp_self_on: 1,
      hrp_ads_on: 1,
      hrp_ctv_on: 1,
      vendor_on: 1,
      temp_loan_in_on: 1,
      temp_loan_out_on: 1,
    });
    assert.equal(wf.attendance_anomalies_breakdown.missing_checkout_count, 1);
    assert.equal(wf.attendance_anomalies_breakdown.out_of_radius_count, 1);
    assert.equal(wf.attendance_anomalies_7d, 2);

    // 4) Timeline accountant reason redaction when not can_view_finance_summary
    const tlPm = await serviceRpc(
      "project_hub_list_timeline_v1",
      [PM_A.auth, PM_A.app, "prj_prep_360", 30, 0],
      ["uuid", "uuid", "text", "integer", "integer"],
    );
    assertAllTimestamps3Ms(tlPm, "tlPm");
    const pmAcctEvt = tlPm.items.find((i) => i.event_kind === "ACCOUNTANT_ASSIGNED");
    assert.ok(pmAcctEvt, "Accountant event appears in timeline");
    assert.equal(pmAcctEvt.reason, null, "PM without finance permission cannot see accountant assign_reason");

    const tlAcct = await serviceRpc(
      "project_hub_list_timeline_v1",
      [ACCT_A.auth, ACCT_A.app, "prj_prep_360", 30, 0],
      ["uuid", "uuid", "text", "integer", "integer"],
    );
    const acctAcctEvt = tlAcct.items.find((i) => i.event_kind === "ACCOUNTANT_ASSIGNED");
    assert.equal(acctAcctEvt.reason, "Lý do kế toán nhạy cảm A");

    // 5) List projects: accent-insensitive search & filters & facets
    const listRes = await serviceRpc(
      "project_hub_list_projects_v1",
      [PM_A.auth, PM_A.app, "chuan bi alpha", "ACTIVE", "URGENT", PROV_1, PARK_1, REC_ID_PM_A, ACCT_A.app, true, true, 50, 0],
      ["uuid", "uuid", "text", "text", "text", "uuid", "uuid", "uuid", "uuid", "boolean", "boolean", "integer", "integer"],
    );
    assertAllTimestamps3Ms(listRes, "listRes");
    assert.equal(listRes.items.length, 1);
    assert.equal(listRes.items[0].project_id, "prj_prep_360");
    assert.equal(listRes.items[0].active_on_worker_count, 5);
    assert.equal(listRes.items[0].is_my_project, true);
    assert.ok(listRes.facets.active_count >= 1);
    assert.ok(listRes.facets.closed_count >= 1);
    assert.ok(listRes.facets.my_projects_count >= 1);
  });

  it("6. verifies #345 hygiene, S0-T1-C ACL, media RBAC matrix, cover uniqueness, album delete modes, and quick-create", async () => {
    const sqlPath = path.join(MIGRATION_DIR, PROJECT_HUB_360_MEDIA_MIGRATION_NAME);
    const sqlText = await readFile(sqlPath, "utf8");
    assert.equal(sqlText.includes("\r"), false, "strict LF: zero CR bytes in #345");
    assert.equal(sqlText.includes("@"), false, "zero '@' anywhere in #345");
    assert.equal(/\bsavepoint\b/i.test(sqlText), false, "zero SAVEPOINT in #345");
    assert.equal(/\balter\s+default\s+privileges\b/i.test(sqlText), false, "zero ALTER DEFAULT PRIVILEGES in #345");
    assert.equal(/\bdrop\b[\s\S]{0,60}\bcascade\b/i.test(sqlText), false, "zero DROP ... CASCADE in #345");

    const s0Sql = await readFile(path.join(MIGRATION_DIR, S0_T1_C_MIGRATION_NAME), "utf8");
    const { rows: applied } = await setup.query("select version from public.schema_migrations");
    const flags = buildS0T1CAppliedFlags(new Set(applied.map((r) => r.version)));
    assert.equal(flags.projectHub360MediaApplied, true);
    const post = await verifyS0T1CSecurityPostconditions(setup, s0Sql, flags);
    assert.equal(post.ok, true, post.reason);

    // RBAC matrix for can_manage_media on prj_prep_360 (TEAM_MAIN is in scope; PM_A is assigned PM)
    const expectedCanManagePrep = [
      [ADMIN, true, "ADMIN"],
      [PM_A, true, "Assigned PM_A"],
      [TL_A, true, "Team leader TL_A in scope"],
      [PM_B, false, "Unassigned PM_B"],
      [REC_REG, false, "Regular NVTD"],
      [ACCT_A, false, "Accountant ACCT_A"],
      [BOD_VIEWER, false, "BoD viewer"],
    ];
    for (const [actor, expected, label] of expectedCanManagePrep) {
      const det = await serviceRpc(
        "project_hub_get_project_detail_v1",
        [actor.auth, actor.app, "prj_prep_360"],
        ["uuid", "uuid", "text"],
      );
      assert.equal(det.permissions.can_manage_media, expected, `${label} can_manage_media=${expected}`);
      const listMedia = await serviceRpc(
        "project_hub_list_media_v1",
        [actor.auth, actor.app, "prj_prep_360"],
        ["uuid", "uuid", "text"],
      );
      assertAllTimestamps3Ms(listMedia, `listMedia_${label}`);
      assert.equal(listMedia.can_manage_media, expected, `${label} list_media can_manage_media`);
      if (!expected) {
        await expectRpcError(
          "project_hub_create_media_album_v1",
          [actor.auth, actor.app, "prj_prep_360", `Denied ${seq}`, null, true, 0],
          ["uuid", "uuid", "text", "text", "text", "boolean", "integer"],
          "PT403",
          /PROJECT_MEDIA_DENIED/,
        );
      }
    }

    // TL_A out of scope on prj_active_b -> can_manage_media = false & PT403 PROJECT_MEDIA_DENIED
    const tlOutOfScope = await serviceRpc(
      "project_hub_list_media_v1",
      [TL_A.auth, TL_A.app, "prj_active_b"],
      ["uuid", "uuid", "text"],
    );
    assert.equal(tlOutOfScope.can_manage_media, false);
    await expectRpcError(
      "project_hub_create_media_album_v1",
      [TL_A.auth, TL_A.app, "prj_active_b", "TL Out Scope Album", null, true, 0],
      ["uuid", "uuid", "text", "text", "text", "boolean", "integer"],
      "PT403",
      /PROJECT_MEDIA_DENIED/,
    );

    // Worker / partner rejected with PT403 PROJECT_HUB_FORBIDDEN
    for (const ext of [PARTNER_ACTOR, WORKER_ACTOR]) {
      await expectRpcError(
        "project_hub_list_media_v1",
        [ext.auth, ext.app, "prj_prep_360"],
        ["uuid", "uuid", "text"],
        "PT403",
        /PROJECT_HUB_FORBIDDEN/,
      );
      await expectRpcError(
        "project_hub_get_media_photo_meta_v1",
        [ext.auth, ext.app, "prj_prep_360", nextUuid()],
        ["uuid", "uuid", "text", "uuid"],
        "PT403",
        /PROJECT_HUB_FORBIDDEN/,
      );
    }

    // Create album by TL_A in scope + unique active title check (case-insensitive)
    const album1 = await serviceRpc(
      "project_hub_create_media_album_v1",
      [TL_A.auth, TL_A.app, "prj_prep_360", "Khu vực sản xuất", "Mô tả\nnhiều dòng", true, 10],
      ["uuid", "uuid", "text", "text", "text", "boolean", "integer"],
    );
    assertAllTimestamps3Ms(album1, "album1");
    assert.equal(album1.title, "Khu vực sản xuất");
    assert.equal(album1.version, 1);

    await expectRpcError(
      "project_hub_create_media_album_v1",
      [PM_A.auth, PM_A.app, "prj_prep_360", "  khu vực sản xuất  ", null, true, 0],
      ["uuid", "uuid", "text", "text", "text", "boolean", "integer"],
      "PT409",
      /PROJECT_MEDIA_ALBUM_TITLE_EXISTS/,
    );

    // Update album with OCC conflict + success
    await expectRpcError(
      "project_hub_update_media_album_v1",
      [PM_A.auth, PM_A.app, "prj_prep_360", album1.album_id, 99, JSON.stringify({ sort_order: 5 })],
      ["uuid", "uuid", "text", "uuid", "integer", "jsonb"],
      "40001",
      /VERSION_CONFLICT/,
    );
    const album1Updated = await serviceRpc(
      "project_hub_update_media_album_v1",
      [PM_A.auth, PM_A.app, "prj_prep_360", album1.album_id, 1, JSON.stringify({ sort_order: 2 })],
      ["uuid", "uuid", "text", "uuid", "integer", "jsonb"],
    );
    assertAllTimestamps3Ms(album1Updated, "album1Updated");
    assert.equal(album1Updated.version, 2);
    assert.equal(album1Updated.sort_order, 2);

    // Register photo 1 as cover + photo 2 quick-creating a private album, then reuse same album by title
    const p1Id = nextUuid();
    const p1Key = `preview/project-media/prj_prep_360/${p1Id}.webp`;
    const reg1 = await serviceRpc(
      "project_hub_register_media_photo_v1",
      [
        PM_A.auth,
        PM_A.app,
        "prj_prep_360",
        p1Id,
        album1.album_id,
        null,
        true,
        p1Key,
        "image/webp",
        12345,
        1200,
        800,
        "a".repeat(64),
        "Cổng chính nhà máy",
        true,
      ],
      ["uuid", "uuid", "text", "uuid", "uuid", "text", "boolean", "text", "text", "integer", "integer", "integer", "text", "text", "boolean"],
    );
    assertAllTimestamps3Ms(reg1, "reg1");
    assert.equal(reg1.photo.is_cover, true);
    assert.equal("storage_key" in reg1.photo, false, "storage_key never exposed in register photo response");
    assert.equal(reg1.photo.uploaded_by_display_name, "Nguyễn Quản Lý A");

    const p2Id = nextUuid();
    const p2Key = `preview/project-media/prj_prep_360/${p2Id}.webp`;
    const reg2 = await serviceRpc(
      "project_hub_register_media_photo_v1",
      [
        TL_A.auth,
        TL_A.app,
        "prj_prep_360",
        p2Id,
        null,
        "Tài liệu nội bộ",
        false,
        p2Key,
        "image/webp",
        23456,
        1600,
        900,
        "b".repeat(64),
        "Sơ đồ nội bộ",
        true,
      ],
      ["uuid", "uuid", "text", "uuid", "uuid", "text", "boolean", "text", "text", "integer", "integer", "integer", "text", "text", "boolean"],
    );
    assert.equal(reg2.album.title, "Tài liệu nội bộ");
    assert.equal(reg2.album.is_public, false);
    assert.equal(reg2.photo.is_cover, true);

    // SEC-05: Duplicate new_album_title (case-insensitive) fails closed with PT409 PROJECT_MEDIA_ALBUM_TITLE_EXISTS
    const p3Id = nextUuid();
    const p3Key = `preview/project-media/prj_prep_360/${p3Id}.webp`;
    await expectRpcError(
      "project_hub_register_media_photo_v1",
      [
        TL_A.auth,
        TL_A.app,
        "prj_prep_360",
        p3Id,
        null,
        "  tài liệu nội bộ ",
        true,
        p3Key,
        "image/webp",
        34567,
        800,
        600,
        "c".repeat(64),
        null,
        false,
      ],
      ["uuid", "uuid", "text", "uuid", "uuid", "text", "boolean", "text", "text", "integer", "integer", "integer", "text", "text", "boolean"],
      "PT409",
      /PROJECT_MEDIA_ALBUM_TITLE_EXISTS/,
    );
    // Register p3 explicitly into the existing album by p_album_id
    const reg3 = await serviceRpc(
      "project_hub_register_media_photo_v1",
      [
        TL_A.auth,
        TL_A.app,
        "prj_prep_360",
        p3Id,
        reg2.album.album_id,
        null,
        null,
        p3Key,
        "image/webp",
        34567,
        800,
        600,
        "c".repeat(64),
        null,
        false,
      ],
      ["uuid", "uuid", "text", "uuid", "uuid", "text", "boolean", "text", "text", "integer", "integer", "integer", "text", "text", "boolean"],
    );
    assert.equal(reg3.album.album_id, reg2.album.album_id, "explicit album_id registers into existing active album");

    // Verify p1 is no longer cover (single cover per project)
    const listAfterCover = await serviceRpc(
      "project_hub_list_media_v1",
      [ADMIN.auth, ADMIN.app, "prj_prep_360"],
      ["uuid", "uuid", "text"],
    );
    assert.equal(listAfterCover.cover_photo_id, p2Id);
    assert.equal(listAfterCover.total_photo_count, 3);
    const p1InList = listAfterCover.albums
      .flatMap((a) => a.photos)
      .find((p) => p.photo_id === p1Id);
    assert.equal(p1InList.is_cover, false);
    assert.equal("storage_key" in p1InList, false, "storage_key never exposed in list_media");

    // EMPTY_ONLY blocked when active photos exist
    await expectRpcError(
      "project_hub_delete_media_album_v1",
      [PM_A.auth, PM_A.app, "prj_prep_360", reg2.album.album_id, 1, "EMPTY_ONLY", null],
      ["uuid", "uuid", "text", "uuid", "integer", "text", "uuid"],
      "PT409",
      /PROJECT_MEDIA_ALBUM_NOT_EMPTY/,
    );

    // Create temp album, register 1 photo, MOVE_PHOTOS to album1, then create another and DELETE_WITH_PHOTOS
    const tempAlbum = await serviceRpc(
      "project_hub_create_media_album_v1",
      [ADMIN.auth, ADMIN.app, "prj_prep_360", "Album tạm", null, true, 5],
      ["uuid", "uuid", "text", "text", "text", "boolean", "integer"],
    );
    const p4Id = nextUuid();
    const p4Key = `preview/project-media/prj_prep_360/${p4Id}.webp`;
    await serviceRpc(
      "project_hub_register_media_photo_v1",
      [ADMIN.auth, ADMIN.app, "prj_prep_360", p4Id, tempAlbum.album_id, null, true, p4Key, "image/webp", 5000, 640, 480, "d".repeat(64), "Ảnh chuyển", false],
      ["uuid", "uuid", "text", "uuid", "uuid", "text", "boolean", "text", "text", "integer", "integer", "integer", "text", "text", "boolean"],
    );
    const moveDelRes = await serviceRpc(
      "project_hub_delete_media_album_v1",
      [ADMIN.auth, ADMIN.app, "prj_prep_360", tempAlbum.album_id, 1, "MOVE_PHOTOS", album1.album_id],
      ["uuid", "uuid", "text", "uuid", "integer", "text", "uuid"],
    );
    assert.deepEqual(moveDelRes, {
      album_id: tempAlbum.album_id,
      deleted: true,
      moved_photo_count: 1,
      deleted_photo_count: 0,
      deleted_storage_keys: [],
    });

    // Reuse title "Album tạm" after archive!
    const tempAlbum2 = await serviceRpc(
      "project_hub_create_media_album_v1",
      [ADMIN.auth, ADMIN.app, "prj_prep_360", "Album tạm", null, true, 6],
      ["uuid", "uuid", "text", "text", "text", "boolean", "integer"],
    );
    const p5Id = nextUuid();
    const p5Key = `preview/project-media/prj_prep_360/${p5Id}.webp`;
    await serviceRpc(
      "project_hub_register_media_photo_v1",
      [ADMIN.auth, ADMIN.app, "prj_prep_360", p5Id, tempAlbum2.album_id, null, true, p5Key, "image/webp", 6000, 640, 480, "e".repeat(64), "Ảnh xóa kèm", true],
      ["uuid", "uuid", "text", "uuid", "uuid", "text", "boolean", "text", "text", "integer", "integer", "integer", "text", "text", "boolean"],
    );
    const delWithPhotosRes = await serviceRpc(
      "project_hub_delete_media_album_v1",
      [ADMIN.auth, ADMIN.app, "prj_prep_360", tempAlbum2.album_id, 1, "DELETE_WITH_PHOTOS", null],
      ["uuid", "uuid", "text", "uuid", "integer", "text", "uuid"],
    );
    assert.deepEqual(delWithPhotosRes, {
      album_id: tempAlbum2.album_id,
      deleted: true,
      moved_photo_count: 0,
      deleted_photo_count: 1,
      deleted_storage_keys: [p5Key],
    });
    // Deleted photo meta returns null
    const deletedMeta = await serviceRpc(
      "project_hub_get_media_photo_meta_v1",
      [REC_REG.auth, REC_REG.app, "prj_prep_360", p5Id],
      ["uuid", "uuid", "text", "uuid"],
    );
    assert.equal(deletedMeta, null);

    // Update p1 as cover via update_media_photo_v1 (so cover is now in public album1)
    const p1Updated = await serviceRpc(
      "project_hub_update_media_photo_v1",
      [PM_A.auth, PM_A.app, "prj_prep_360", p1Id, JSON.stringify({ is_cover: true, caption: "Ảnh bìa chính" })],
      ["uuid", "uuid", "text", "uuid", "jsonb"],
    );
    assertAllTimestamps3Ms(p1Updated, "p1Updated");
    assert.equal(p1Updated.is_cover, true);
    assert.equal(p1Updated.caption, "Ảnh bìa chính");
    assert.equal("storage_key" in p1Updated, false);
  });

  it("7. enforces hard public isolation on public_jobs_get_project_media_by_slug_v1 & public_jobs_get_public_photo_meta_v1", async () => {
    // List current photos on prj_prep_360: public album1 has p1 (cover) & p4; private album2 has p2 & p3.
    const mediaList = await serviceRpc(
      "project_hub_list_media_v1",
      [ADMIN.auth, ADMIN.app, "prj_prep_360"],
      ["uuid", "uuid", "text"],
    );
    const pubAlbum = mediaList.albums.find((a) => a.is_public === true);
    const privAlbum = mediaList.albums.find((a) => a.is_public === false);
    assert.ok(pubAlbum && privAlbum);
    const pubPhoto = pubAlbum.photos.find((p) => p.is_cover === true);
    const privPhoto = privAlbum.photos[0];
    assert.ok(pubPhoto && privPhoto);

    // Also create an empty public album (must NOT appear on public portal)
    await serviceRpc(
      "project_hub_create_media_album_v1",
      [ADMIN.auth, ADMIN.app, "prj_prep_360", "Album rỗng công khai", null, true, 99],
      ["uuid", "uuid", "text", "text", "text", "boolean", "integer"],
    );

    // 1. Create a brief via canonical RPC and withdraw it -> both public RPCs MUST return null
    const {
      rows: [ltRow],
    } = await setup.query(
      "select labor_type_key from public.direct_entry_labor_types where active = true order by sort_order asc limit 1",
    );
    assert.ok(ltRow, "Expected active labor type");
    const briefPayload = {
      project_id: "prj_prep_360",
      industrial_park_id: PARK_1,
      general: {
        customer_name: "Khách Hàng Alpha",
        investment_origin: "Nhật Bản",
        manufacturing_industry: "Điện tử",
        job_description: "Lắp ráp linh kiện phòng sạch",
        environment_types: ["CLEAN_ROOM"],
        work_postures: ["SITTING"],
        shift_pattern: "TWO_SHIFTS",
        shift_details: null,
        manager_name: "PM Brief Contact",
        manager_phone: "0900000001",
        labor_type_keys: [ltRow.labor_type_key],
        supply_schedule_text: null,
        expected_headcount: 50,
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
    };

    const createdToWithdraw = await serviceRpc(
      "recruitment_post_create",
      [PM_A.auth, PM_A.app, JSON.stringify(briefPayload), nextUuid()],
      ["uuid", "uuid", "jsonb", "text"],
    );
    const withdrawnBriefId = createdToWithdraw.post.brief_id;
    await serviceRpc(
      "recruitment_post_withdraw",
      [PM_A.auth, PM_A.app, withdrawnBriefId, createdToWithdraw.post.version, nextUuid()],
      ["uuid", "uuid", "uuid", "integer", "text"],
    );

    const withdrawnMedia = await serviceRpc(
      "public_jobs_get_project_media_by_slug_v1",
      [withdrawnBriefId],
      ["text"],
    );
    assert.equal(withdrawnMedia, null, "WITHDRAWN brief returns null");
    const withdrawnPhotoMeta = await serviceRpc(
      "public_jobs_get_public_photo_meta_v1",
      [pubPhoto.photo_id],
      ["uuid"],
    );
    assert.equal(withdrawnPhotoMeta, null, "No PUBLISHED brief -> public_photo_meta returns null");

    // 2. Create a PUBLISHED brief via canonical RPC + alias slug
    const createdPublished = await serviceRpc(
      "recruitment_post_create",
      [PM_A.auth, PM_A.app, JSON.stringify(briefPayload), nextUuid()],
      ["uuid", "uuid", "jsonb", "text"],
    );
    const publishedBriefId = createdPublished.post.brief_id;
    const {
      rows: [canonRow],
    } = await setup.query(
      "select alias_slug from public.recruitment_project_brief_slug_aliases where brief_id = $1::uuid and is_canonical = true",
      [publishedBriefId],
    );
    const aliasSlug = "legacy-alpha-slug";
    await setup.query(
      `insert into public.recruitment_project_brief_slug_aliases (alias_slug, brief_id, is_canonical)
       values ($1, $2::uuid, false)`,
      [aliasSlug, publishedBriefId],
    );

    // Resolve via canonical, alias, raw UUID, and bi-UUID
    for (const lookup of [canonRow.alias_slug, aliasSlug, publishedBriefId, `bi-${publishedBriefId}`]) {
      const pubRes = await serviceRpc("public_jobs_get_project_media_by_slug_v1", [lookup], ["text"]);
      assert.ok(pubRes !== null, `Lookup ${lookup} resolves`);
      assert.equal(pubRes.canonical_slug, canonRow.alias_slug);
      assert.equal(pubRes.total_photo_count, 2, "only photos from non-empty public albums counted");
      assert.equal(pubRes.cover_photo_id, pubPhoto.photo_id);
      assert.equal(pubRes.albums.length, 1, "private album and empty album excluded");
      assert.equal(pubRes.albums[0].album_id, pubAlbum.album_id);
      for (const ph of pubRes.albums[0].photos) {
        assert.equal(ph.url, `/api/public/project-photos/${ph.photo_id}`);
        assert.equal("storage_key" in ph, false);
        assert.equal("uploaded_by_user_id" in ph, false);
        assert.equal("uploaded_by_display_name" in ph, false);
        assert.equal("project_id" in ph, false);
      }
      assert.equal(JSON.stringify(pubRes).includes("Nguyễn Quản Lý A"), false, "0 PII in public media");
      assert.equal(JSON.stringify(pubRes).includes("preview/project-media"), false, "0 storage_key in public media");
    }

    // Public photo meta: allowed for public album photo, DENIED (null) for private album photo
    const pubMetaOk = await serviceRpc(
      "public_jobs_get_public_photo_meta_v1",
      [pubPhoto.photo_id],
      ["uuid"],
    );
    assert.ok(pubMetaOk !== null);
    assert.equal(pubMetaOk.photo_id, pubPhoto.photo_id);
    assert.match(pubMetaOk.storage_key, /^preview\/project-media\/prj_prep_360\//);

    const privMetaBlocked = await serviceRpc(
      "public_jobs_get_public_photo_meta_v1",
      [privPhoto.photo_id],
      ["uuid"],
    );
    assert.equal(privMetaBlocked, null, "is_public=false album photo MUST return null on public meta RPC");

    // If cover is moved to private album, public cover_photo_id MUST become null
    await serviceRpc(
      "project_hub_update_media_photo_v1",
      [PM_A.auth, PM_A.app, "prj_prep_360", privPhoto.photo_id, JSON.stringify({ is_cover: true })],
      ["uuid", "uuid", "text", "uuid", "jsonb"],
    );
    const pubAfterPrivateCover = await serviceRpc(
      "public_jobs_get_project_media_by_slug_v1",
      [canonRow.alias_slug],
      ["text"],
    );
    assert.equal(pubAfterPrivateCover.cover_photo_id, null, "private cover photo_id must not leak to public");

    // Soft-delete public photo -> public_jobs_get_public_photo_meta_v1 immediately returns null
    const delPubPhoto = await serviceRpc(
      "project_hub_delete_media_photo_v1",
      [PM_A.auth, PM_A.app, "prj_prep_360", pubPhoto.photo_id],
      ["uuid", "uuid", "text", "uuid"],
    );
    assert.equal(delPubPhoto.deleted, true);
    assert.ok(delPubPhoto.storage_key.includes(pubPhoto.photo_id));
    const afterDeletePublicMeta = await serviceRpc(
      "public_jobs_get_public_photo_meta_v1",
      [pubPhoto.photo_id],
      ["uuid"],
    );
    assert.equal(afterDeletePublicMeta, null);
  });
});
