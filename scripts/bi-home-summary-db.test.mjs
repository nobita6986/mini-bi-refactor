import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import pg from "pg";
import { runMigrationApply } from "./lib/migration-validation.mjs";

const { Client } = pg;

const REPO_ROOT = process.cwd();
const MIGRATION_DIR = path.join(REPO_ROOT, "supabase", "migrations");
const HOME_MIGRATION_PATH = path.join(MIGRATION_DIR, "20261211090000_bi_universal_home_summary_v1.sql");

function findPgBin() {
  const candidates = [
    process.env.P3_1_W02A_PG_BIN,
    "C:\\Program Files\\PostgreSQL\\18\\bin",
    "C:\\Program Files\\PostgreSQL\\17\\bin",
    "C:\\Program Files\\PostgreSQL\\16\\bin",
    "/usr/lib/postgresql/18/bin",
    "/usr/lib/postgresql/17/bin",
    "/usr/lib/postgresql/16/bin",
    "/opt/homebrew/opt/postgresql@18/bin",
    "/usr/local/opt/postgresql@18/bin",
  ].filter(Boolean);

  for (const dir of candidates) {
    const ext = process.platform === "win32" ? ".exe" : "";
    if (fs.existsSync(path.join(dir, `initdb${ext}`)) && fs.existsSync(path.join(dir, `pg_ctl${ext}`))) {
      return dir;
    }
  }

  for (const dir of (process.env.PATH ?? "").split(path.delimiter).filter(Boolean)) {
    const ext = process.platform === "win32" ? ".exe" : "";
    if (fs.existsSync(path.join(dir, `initdb${ext}`)) && fs.existsSync(path.join(dir, `pg_ctl${ext}`))) {
      return dir;
    }
  }

  return "";
}

const PG_BIN = findPgBin();

function binary(name) {
  const ext = process.platform === "win32" ? ".exe" : "";
  if (PG_BIN && fs.existsSync(path.join(PG_BIN, `${name}${ext}`))) {
    return path.join(PG_BIN, `${name}${ext}`);
  }
  return "";
}

function runBin(binPath, args, { ignoreOutput = false } = {}) {
  if (ignoreOutput) {
    const res = spawnSync(binPath, args, { stdio: "ignore", encoding: "utf8" });
    if (res.status !== 0) {
      throw new Error(`${path.basename(binPath)} failed with exit code ${res.status}`);
    }
    return "";
  }
  return execFileSync(binPath, args, { encoding: "utf8" });
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

async function connect(port, roleName = "postgres", appName = "bi_home_db_test") {
  const client = new Client({
    host: "127.0.0.1",
    port,
    user: "postgres",
    database: "postgres",
    application_name: appName,
  });
  await client.connect();
  if (roleName !== "postgres") {
    await client.query(`set role ${roleName}`);
  }
  return client;
}

let seq = 1;
function nextUuid() {
  const n = seq++;
  const hex = n.toString(16).padStart(12, "0");
  return `77770000-0000-4000-8000-${hex}`;
}

async function expectRpcError(promise, expectedCode, expectedMessageIncludes) {
  let caught = null;
  try {
    await promise;
  } catch (err) {
    caught = err;
  }
  assert.ok(caught, `Expected RPC error (${expectedCode}), but call succeeded`);
  if (expectedCode) {
    assert.equal(caught.code, expectedCode, `Expected SQLSTATE ${expectedCode}, got ${caught.code}: ${caught.message}`);
  }
  if (expectedMessageIncludes) {
    assert.ok(
      String(caught.message).includes(expectedMessageIncludes),
      `Expected message to include "${expectedMessageIncludes}", got "${caught.message}"`,
    );
  }
  return caught;
}

describe("BI Universal Home summary RPC v1 (PostgreSQL 18 DB integration)", { timeout: 240000 }, () => {
  let tmpDir;
  let pgData;
  let pgLog;
  let port;
  let pgCtl;
  let started = false;
  let db;
  const clients = [];

  let todayVn;
  let weekStartVn;
  let yesterdayVn;
  let deptByKey = {};
  let parkId;
  let provinceId;

  const ADMIN = { auth: nextUuid(), app: nextUuid(), name: "Owner Full Admin", code: "HR-ADM-001" };
  const NVTD = { auth: nextUuid(), app: nextUuid(), name: "Nguyen Van Recruiter", code: "HR-REC-001" };
  const QLDA = { auth: nextUuid(), app: nextUuid(), name: "Tran Thi ProjectMgr", code: "HR-QLD-001" };
  const TL = { auth: nextUuid(), app: nextUuid(), name: "Le Van TeamLead", code: "HR-TLD-001" };
  const TEAM_MEMBER = { auth: nextUuid(), app: nextUuid(), name: "Pham Thi Member", code: "HR-MEM-001" };
  const CRM_MGR = { auth: nextUuid(), app: nextUuid(), name: "Hoang Van CrmMgr", code: "HR-CMG-001" };
  const OTHER_AGENT = { auth: nextUuid(), app: nextUuid(), name: "Vo Van OtherAgent", code: "HR-OTH-001" };
  const ACCT = { auth: nextUuid(), app: nextUuid(), name: "Dang Thi Accountant", code: "HR-ACC-001" };
  const BOD = { auth: nextUuid(), app: nextUuid(), name: "Bui Director BoD", code: "HR-BOD-001" };
  const BOD_CRM_ONLY = { auth: nextUuid(), app: nextUuid(), name: "Do CrmBodViewer", code: "HR-BCV-001" };
  const OFFICE_STAFF = { auth: nextUuid(), app: nextUuid(), name: "Ly Office Staff", code: "HR-STF-001" };
  const DISABLED_USER = { auth: nextUuid(), app: nextUuid(), name: "Disabled User", code: "HR-DIS-001" };
  const UNMANAGED_USER = { auth: nextUuid(), app: nextUuid(), name: "Unmanaged User", code: "HR-UNM-001" };
  const PARTNER_USER = { auth: nextUuid(), app: nextUuid(), name: "Partner Portal User" };
  const WORKER_USER = { auth: nextUuid(), app: nextUuid(), name: "Worker Portal User" };

  let nvtdRecruiterId;
  let otherRecruiterId;
  let qldaRecruiterId;
  let teamId;
  let prjMine;
  let prjQlda;
  let vendorId;
  let collabId;

  // Known PII strings that MUST NEVER appear inside BoD 0-PII card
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

  async function seedUser(spec, { enabled = true, authzManaged = true, withPerson = true, completeProfile = false } = {}) {
    await db.query("insert into auth.users (id, email) values ($1::uuid, $2)", [
      spec.auth,
      `${spec.app.slice(0, 8)}@bi-home.local`,
    ]);
    await db.query(
      `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
       values ($1::uuid, $2::uuid, $3, $4, $5, 1)`,
      [spec.app, spec.auth, spec.name, enabled, authzManaged],
    );

    if (!withPerson) return null;

    const personId = nextUuid();
    await db.query(
      `insert into public.organization_persons (
         person_id, employee_code, full_name, joined_on, status, version,
         phone, contact_email, address, job_title
       ) values ($1::uuid, $2, $3, $4::date, 'ACTIVE', 1, $5, $6, $7, $8)`,
      [
        personId,
        spec.code ?? `HR-${spec.app.slice(0, 6)}`,
        spec.name,
        completeProfile ? "2025-01-01" : null,
        completeProfile ? "0977000111" : null,
        completeProfile ? `${spec.app.slice(0, 8)}@hrpartner.local` : null,
        completeProfile ? "Hà Nội" : null,
        completeProfile ? "Chuyên viên nhân sự" : null,
      ],
    );
    await db.query(
      `insert into public.organization_account_person_links (
         app_user_id, person_id, started_at, source_kind, reason
       ) values ($1::uuid, $2::uuid, now(), 'ADMIN_MUTATION', 'bi-home-summary-db test seed')`,
      [spec.app, personId],
    );
    if (completeProfile) {
      await db.query(
        `insert into public.leave_employee_profiles (
           app_user_id, employment_status,
           work_start_date, official_effective_date, next_seniority_units, row_version
         ) values ($1::uuid, 'OFFICIAL', '2025-01-01'::date, '2025-03-01'::date, 0, 1)
         on conflict (app_user_id) do update
           set work_start_date = excluded.work_start_date,
               official_effective_date = excluded.official_effective_date`,
        [spec.app],
      );
    }
    return personId;
  }

  async function createCapabilityGroup(code, name, caps, { deptId = null, teamId = null, isSystemAdmin = false, moduleRoles = [] } = {}) {
    const groupId = nextUuid();
    await db.query(
      `insert into public.authz_user_groups (group_id, code, name, description, department_id, team_id, is_system_admin, active)
       values ($1::uuid, $2, $3, $4, $5::uuid, $6::uuid, $7, true)`,
      [groupId, code, name, `${name} (bi-home test)`, deptId, teamId, isSystemAdmin],
    );
    for (const cap of caps) {
      await db.query(
        `insert into public.authz_user_group_capabilities (group_id, capability, reason)
         values ($1::uuid, $2, 'bi-home test cap') on conflict do nothing`,
        [groupId, cap],
      );
    }
    for (const [modCode, roleCode] of moduleRoles) {
      await db.query(
        `insert into public.authz_user_group_module_roles (group_id, module_code, role_code, reason)
         values ($1::uuid, $2, $3, 'bi-home test module role') on conflict do nothing`,
        [groupId, modCode, roleCode],
      );
    }
    return groupId;
  }

  async function assignGroupByCode(appUserId, groupCode) {
    await db.query(
      `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason)
       select g.group_id, $1::uuid, 'ADMIN_ASSIGNMENT', 'bi-home test grant'
         from public.authz_user_groups g where g.code = $2`,
      [appUserId, groupCode],
    );
  }

  async function createRecruiterForUser(spec, recTeamId, { providerType = "hrp", providerVendorId = null } = {}) {
    const recruiterId = nextUuid();
    await db.query(
      `insert into public.recruiters (recruiter_id, display_name, active, version)
       values ($1::uuid, $2, true, 1)`,
      [recruiterId, spec.name],
    );
    await db.query(
      `insert into public.recruiter_provider_memberships (recruiter_id, provider_type, valid_from, vendor_id, is_current)
       values ($1::uuid, $2, '2025-01-01'::date, $3, true)`,
      [recruiterId, providerType, providerVendorId],
    );
    if (providerType === "hrp" && recTeamId) {
      await db.query(
        `insert into public.recruiter_team_memberships (recruiter_id, team_id, valid_from, is_current)
         values ($1::uuid, $2::uuid, '2025-01-01'::date, true)`,
        [recruiterId, recTeamId],
      );
    }
    await db.query(
      `insert into public.direct_entry_app_user_recruiter_links (app_user_id, recruiter_id, verified, valid_from, is_current)
       values ($1::uuid, $2::uuid, true, '2025-01-01'::date, true)`,
      [spec.app, recruiterId],
    );
    return recruiterId;
  }

  let empSeq = 900001;
  let workerSeq = 9000001;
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
    submitted = true,
  }) {
    const candidateId = nextUuid();
    const workerId = nextUuid();
    const subId = nextUuid();
    const entryId = nextUuid();
    const yyyy = firstWorkDate.slice(0, 4);
    const empCode = `hrp-${yyyy}-${String(empSeq++).padStart(6, "0")}`;
    const workerCode = `NLD-${String(workerSeq++).padStart(7, "0")}`;

    const { rows: [reasonRow] } = await db.query(
      "select reason_id from public.direct_entry_restricted_reasons limit 1",
    );
    let reasonId = reasonRow ? reasonRow.reason_id : null;
    if (!reasonId) {
      reasonId = nextUuid();
      await db.query(
        "insert into public.direct_entry_restricted_reasons (reason_id, actor_user_id, reason_text) values ($1::uuid, $2::uuid, 'bi-home test seed reason')",
        [reasonId, createdByUserId],
      );
    }

    await db.query("begin");
    try {
      await db.query("insert into public.direct_entry_candidates (candidate_id) values ($1::uuid)", [candidateId]);
      await db.query(
        `insert into public.worker_profiles (
           worker_id, worker_code, identity_status, national_id_normalized, national_id_kind,
           display_name, display_name_norm, profile_candidate_id
         ) values ($1::uuid, $2, 'VERIFIED', $3, 'CCCD_12', $4, lower($4), $5::uuid)`,
        [workerId, workerCode, cccd, fullName, candidateId],
      );
      await db.query(
        `insert into public.direct_entry_submissions (
           submission_id, created_by_user_id, state, submitted_at, version
         ) values ($1::uuid, $2::uuid, $3, $4, 1)`,
        [subId, createdByUserId, submitted ? "SUBMITTED" : "DRAFT", submitted ? new Date() : null],
      );

      const details = {
        display_name: fullName,
        date_of_birth: { state: "provided", value: "1995-04-12" },
        national_id: { state: "provided", value: cccd },
        address: { state: "provided", value: "Bắc Ninh" },
        phone: { state: "provided", value: "0987654321" },
      };

      await db.query("alter table public.direct_entries disable trigger user");
      await db.query(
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
          entryId,
          subId,
          candidateId,
          createdByUserId,
          projectId,
          firstWorkDate,
          empCode,
          JSON.stringify(details),
          recruiterId,
          entryTeamId,
          vendorIdParam,
          collaboratorIdParam,
          providerType,
          workerId,
          intakeStatus,
          intakeStatus === "CONFIRMED" ? new Date() : null,
        ],
      );
      await db.query("alter table public.direct_entries enable trigger user");

      if (submitted) {
        await db.query("alter table public.direct_entry_employment_status_events disable trigger user");
        await db.query(
          `insert into public.direct_entry_employment_status_events (
             entry_id, status, effective_date, version, actor_user_id, reason_id
           ) values ($1::uuid, $2, $3::date, 1, $4::uuid, $5::uuid)`,
          [entryId, employmentStatus, firstWorkDate, createdByUserId, reasonId],
        );
        await db.query("alter table public.direct_entry_employment_status_events enable trigger user");
      }

      await db.query("commit");
    } catch (err) {
      await db.query("rollback").catch(() => {});
      throw err;
    }

    return { entryId, subId, workerId, candidateId, empCode };
  }

  async function callHomeSummary(client, actorSpec) {
    const { rows: [row] } = await client.query(
      "select public.bi_home_get_summary_v1($1::uuid, $2::uuid) as summary",
      [actorSpec.auth, actorSpec.app],
    );
    return row.summary;
  }

  before(async () => {
    const initdb = binary("initdb");
    pgCtl = binary("pg_ctl");
    assert.ok(initdb && pgCtl, "PostgreSQL 18 binaries (initdb/pg_ctl) are required");

    tmpDir = await mkdtemp(path.join(os.tmpdir(), "bi-home-summary-pg18-"));
    pgData = path.join(tmpDir, "data");
    pgLog = path.join(tmpDir, "postgres.log");
    port = await freePort();

    runBin(initdb, ["-D", pgData, "-U", "postgres", "-A", "trust", "--encoding=UTF8", "--locale=C"]);
    runBin(
      pgCtl,
      [
        "-D",
        pgData,
        "-l",
        pgLog,
        "-o",
        `-F -p ${port} ${process.platform === "win32" ? "" : '-k "" '}-c listen_addresses=127.0.0.1 -c deadlock_timeout=100ms`,
        "start",
      ],
      { ignoreOutput: true },
    );
    started = true;

    db = await connect(port, "postgres", "bi_home_setup");
    clients.push(db);
    await db.query("create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;");
    await db.query(
      "create schema if not exists auth;" +
        " create table if not exists auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}'::jsonb);" +
        " create table if not exists auth.sessions (id uuid primary key, user_id uuid not null, created_at timestamptz not null default now(), not_after timestamptz);",
    );

    const dbUrl = `postgres://postgres@127.0.0.1:${port}/postgres`;
    const applyRes = await runMigrationApply({
      directory: MIGRATION_DIR,
      loadConfig: async () => ({ databaseUrl: dbUrl, projectRef: "bihomepg18", usesPooler: false }),
      createClient: (url) => new Client({ connectionString: url }),
      log: () => {},
      errorLog: (m) => console.error(m),
    });
    assert.ok(applyRes.appliedCount >= 323, `expected >= 323 migrations, got ${applyRes.appliedCount}`);

    // Dates in VN timezone
    const { rows: [dRow] } = await db.query(
      `select
         public.direct_entry_authorization_date()::text as today,
         pg_catalog.date_trunc('week', public.direct_entry_authorization_date()::timestamp)::date::text as week_start,
         (public.direct_entry_authorization_date() - 1)::text as yesterday`,
    );
    todayVn = dRow.today;
    weekStartVn = dRow.week_start;
    yesterdayVn = dRow.yesterday;

    // Seed core admin
    await seedUser(ADMIN, { completeProfile: true });
    await assignGroupByCode(ADMIN.app, "SYSTEM_ADMIN");

    const { rows: depts } = await db.query(
      "select department_id::text, system_key from public.organization_departments where system_key is not null",
    );
    deptByKey = Object.fromEntries(depts.map((d) => [d.system_key, d.department_id]));

    const { rows: parkRows } = await db.query(
      "select industrial_park_id::text, province_id::text from public.industrial_parks where active = true limit 1",
    );
    if (parkRows[0]) {
      parkId = parkRows[0].industrial_park_id;
      provinceId = parkRows[0].province_id;
    } else {
      provinceId = nextUuid();
      parkId = nextUuid();
      await db.query(
        "insert into public.recruitment_provinces (province_id, province_code, display_name) values ($1::uuid, 'BN_HOME', 'Bắc Ninh') on conflict do nothing",
        [provinceId],
      );
      await db.query(
        "insert into public.industrial_parks (industrial_park_id, province_id, industrial_park_code, display_name, active) values ($1::uuid, $2::uuid, 'KCN_HOME', 'KCN Home Test', true)",
        [parkId, provinceId],
      );
    }

    // Create teams
    teamId = nextUuid();
    await db.query(
      `insert into public.teams (team_id, department_id, code, display_name, active, version)
       values ($1::uuid, $2::uuid, 'TEAM_HOME_REC', 'Tổ Tuyển Dụng Home', true, 1)`,
      [teamId, deptByKey.RECRUITMENT],
    );

    // Seed projects & partners
    prjMine = "PRJ-HOME-MINE";
    prjQlda = "PRJ-HOME-QLDA";
    vendorId = "VND-HOME-01";
    collabId = "CTV-HOME-01";
    await db.query(
      `insert into public.direct_entry_projects (project_id, display_name, active)
       values ($1, 'Dự án Home Mine', true), ($2, 'Dự án Home QLDA', true)`,
      [prjMine, prjQlda],
    );
    await db.query(
      `insert into public.vendors (vendor_id, display_name, active)
       values ($1, 'Đối tác Vendor Home', true)`,
      [vendorId],
    );
    await db.query(
      `insert into public.collaborators (collaborator_id, display_name, active)
       values ($1, 'CTV Home 01', true)`,
      [collabId],
    );

    // Create custom capability groups matching exact production authz schema
    await createCapabilityGroup("TEST_NVTD_CRM", "Test NVTD + CRM Agent", [
      "entry_own",
      "submission_create",
    ], {
      deptId: deptByKey.RECRUITMENT,
      moduleRoles: [["crm", "CRM_AGENT"]],
    });

    await createCapabilityGroup("TEST_QLDA", "Test QLDA + NVTD", [
      "entry_own",
      "submission_create",
    ], {
      deptId: deptByKey.RECRUITMENT,
      moduleRoles: [["crm", "CRM_AGENT"]],
    });

    await createCapabilityGroup("TEST_TEAM_LEAD", "Test Team Leader", [
      "entry_team",
      "report_review",
      "report_analytics_view",
    ], {
      deptId: deptByKey.RECRUITMENT,
      teamId,
    });

    await createCapabilityGroup("TEST_CRM_MGR", "Test CRM Manager", [], {
      deptId: deptByKey.RECRUITMENT,
      moduleRoles: [["crm", "CRM_MANAGER"]],
    });

    await createCapabilityGroup("TEST_ACCT", "Test Project Accountant", [], {
      deptId: deptByKey.ACCOUNTING,
    });

    await createCapabilityGroup("TEST_BOD_MOD", "Test BoD Module Roles", [], {
      deptId: deptByKey.MANAGEMENT_BOD,
      moduleRoles: [
        ["crm", "CRM_BOD_VIEWER"],
        ["vendor_finance", "GLOBAL_VIEWER"],
        ["leave", "LEAVE_ADMIN_BOD_APPROVER"],
      ],
    });

    await createCapabilityGroup("TEST_BOD_CRM_ONLY", "Test BoD CRM Viewer Only", [], {
      deptId: deptByKey.MANAGEMENT_BOD,
      moduleRoles: [["crm", "CRM_BOD_VIEWER"]],
    });

    await createCapabilityGroup("TEST_STAFF_BASE", "Test Staff Base", [], {
      deptId: deptByKey.ACCOUNTING,
    });

    // Seed persona users
    await seedUser(NVTD, { completeProfile: false }); // missing phone, contact_email, address, job_title, joined_on
    await assignGroupByCode(NVTD.app, "TEST_NVTD_CRM");
    nvtdRecruiterId = await createRecruiterForUser(NVTD, teamId);

    await seedUser(QLDA, { completeProfile: true });
    await assignGroupByCode(QLDA.app, "TEST_QLDA");
    qldaRecruiterId = await createRecruiterForUser(QLDA, teamId);
    await db.query(
      `insert into public.direct_entry_project_manager_assignments (project_id, manager_recruiter_id, is_current)
       values ($1, $2::uuid, true)`,
      [prjQlda, qldaRecruiterId],
    );

    const tlPersonId = await seedUser(TL, { completeProfile: true });
    await assignGroupByCode(TL.app, "TEST_TEAM_LEAD");
    const tlRecruiterId = await createRecruiterForUser(TL, teamId);
    await db.query(
      `insert into public.organization_person_department_memberships (person_id, department_id, started_at, reason)
       values ($1::uuid, $2::uuid, now() - interval '1 day', 'TL dept seed')`,
      [tlPersonId, deptByKey.RECRUITMENT],
    );
    await db.query(
      `insert into public.direct_entry_team_leader_assignments (team_id, leader_app_user_id, leader_recruiter_id, valid_from, is_current)
       values ($1::uuid, $2::uuid, $3::uuid, $4::date, true)`,
      [teamId, TL.app, tlRecruiterId, weekStartVn],
    );

    const memberPersonId = await seedUser(TEAM_MEMBER, { completeProfile: true });
    await assignGroupByCode(TEAM_MEMBER.app, "TEST_STAFF_BASE");
    await createRecruiterForUser(TEAM_MEMBER, teamId);
    await db.query(
      `insert into public.organization_person_department_memberships (person_id, department_id, started_at, reason)
       values ($1::uuid, $2::uuid, now() - interval '1 day', 'Member dept seed')`,
      [memberPersonId, deptByKey.RECRUITMENT],
    );

    await seedUser(CRM_MGR, { completeProfile: true });
    await assignGroupByCode(CRM_MGR.app, "TEST_CRM_MGR");

    await seedUser(OTHER_AGENT, { completeProfile: true });
    await assignGroupByCode(OTHER_AGENT.app, "TEST_NVTD_CRM");
    otherRecruiterId = await createRecruiterForUser(OTHER_AGENT, teamId);

    const acctPersonId = await seedUser(ACCT, { completeProfile: true });
    await assignGroupByCode(ACCT.app, "TEST_ACCT");
    await db.query(
      `insert into public.organization_person_department_memberships (person_id, department_id, started_at, reason)
       values ($1::uuid, $2::uuid, now() - interval '1 day', 'Acct dept seed')`,
      [acctPersonId, deptByKey.ACCOUNTING],
    );
    await db.query("begin");
    try {
      await db.query("select pg_catalog.set_config('vendor_finance.admin_write_marker', 'on', true)");
      await db.query(
        `insert into public.vendor_finance_project_accountants (project_id, accountant_user_id, version, valid_from, assigned_by_user_id, assign_reason)
         values ($1, $2::uuid, 1, $3::date, $4::uuid, 'Acct seed'), ($5, $2::uuid, 1, $3::date, $4::uuid, 'Acct seed')`,
        [prjQlda, ACCT.app, weekStartVn, ADMIN.app, prjMine],
      );
      await db.query("commit");
    } catch (err) {
      await db.query("rollback").catch(() => {});
      throw err;
    }

    await seedUser(BOD, { completeProfile: true });
    await assignGroupByCode(BOD.app, "SYSTEM_ADMIN");
    await assignGroupByCode(BOD.app, "TEST_BOD_MOD");

    await seedUser(BOD_CRM_ONLY, { completeProfile: true });
    await assignGroupByCode(BOD_CRM_ONLY.app, "TEST_BOD_CRM_ONLY");

    await seedUser(OFFICE_STAFF, { completeProfile: true });
    await assignGroupByCode(OFFICE_STAFF.app, "TEST_STAFF_BASE");

    // Disabled / unmanaged / external boundary users
    await seedUser(DISABLED_USER, { enabled: false, withPerson: false });
    await seedUser(UNMANAGED_USER, { enabled: true, authzManaged: false, withPerson: false });

    await seedUser(PARTNER_USER, { withPerson: false });
    await db.query(
      `insert into public.partner_code_registry (canonical_code, partner_kind, vendor_id)
       values (lower($1), 'VENDOR', $1)
       on conflict do nothing`,
      [vendorId],
    );
    await db.query(
      `insert into public.partner_accounts (
         partner_account_id, partner_kind, vendor_id, canonical_code, app_user_id, username,
         account_state, activated_at, must_change_password
       ) values ($1::uuid, 'VENDOR', $2, lower($2), $3::uuid, 'vndhome01', 'ACTIVE', now(), false)
       on conflict (vendor_id) do update
         set app_user_id = excluded.app_user_id,
             username = excluded.username,
             account_state = excluded.account_state,
             activated_at = excluded.activated_at,
             must_change_password = excluded.must_change_password`,
      [nextUuid(), vendorId, PARTNER_USER.app],
    );

    await seedUser(WORKER_USER, { withPerson: false });
    await db.query(
      `insert into public.worker_accounts (
         worker_account_id, cccd_normalized, cccd_last4, internal_login_code, app_user_id, display_name,
         account_state, activated_at
       ) values ($1::uuid, '036199887766', '7766', 'nld_00001111222233334444555566667766', $2::uuid, $3, 'ACTIVE', now())`,
      [nextUuid(), WORKER_USER.app, WORKER_USER.name],
    );

    // -------------------------------------------------------------------------
    // Seed domain data across all cards
    // -------------------------------------------------------------------------
    const vendorTeamRes = await db.query("select public.direct_entry_system_vendor_team_id() as id");
    const vendorTeamId = vendorTeamRes.rows[0].id;
    const vendorRepRecruiterId = nextUuid();
    await db.query(
      "insert into public.recruiters (recruiter_id, display_name, active, version) values ($1::uuid, 'Vendor Rep Test', true, 1)",
      [vendorRepRecruiterId],
    );

    // 1. Worker entries across DIRECT / VENDOR / COLLABORATOR + CCCD reconcile + transfer notif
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
      fullName: "Worker Vendor Channel",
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
      fullName: "Worker CTV Channel",
      cccd: "036199000444",
      firstWorkDate: yesterdayVn,
      providerType: "hrp",
      collaboratorIdParam: collabId,
      intakeStatus: "CONFIRMED",
    });

    // CCCD needs review
    const cccdRecId = nextUuid();
    await db.query(
      `insert into public.direct_entry_cccd_reconciliations (
         entry_id, candidate_id, status, entered_national_id
       ) values ($1::uuid, $2::uuid, 'MISMATCH', $3)`,
      [wDirectMine.entryId, wDirectMine.candidateId, PII_CANARIES[7]],
    );

    // Worker identity review hold (Admin card)
    await db.query(
      `insert into public.worker_identity_review_holds (
         hold_id, national_id_normalized, hold_status, hold_reason, source_entry_ids, source_reconciliation_ids
       ) values ($1::uuid, $2, 'OPEN', 'LEGACY_IDENTITY_CONFLICT', array[$3::uuid], array[$4::uuid])`,
      [nextUuid(), "036199000999", wDirectMine.entryId, cccdRecId],
    );

    // Transfer notification for NVTD
    await db.query(
      `insert into public.worker_identity_transfer_notifications (
         event_key, worker_id, source_entry_id, source_project_id, target_entry_id, target_project_id,
         recipient_app_user_id, worker_display_name, source_project_name, action_summary, deep_link_path, channel_state
       ) values (
         'evt-home-01', $1::uuid, $2::uuid, $3, $4::uuid, $5,
         $6::uuid, 'Worker Transfer Test', 'Dự án Home Mine', 'Điều chuyển dự án', '/direct-entry', 'IN_APP_READY'
       )`,
      [wDirectMine.workerId, wDirectMine.entryId, prjMine, wPendingMine.entryId, prjQlda, NVTD.app],
    );

    // Published recruitment brief
    await db.query("begin");
    try {
      await db.query("select pg_catalog.set_config('recruitment_post.write_marker', 'on', true)");
      await db.query(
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
           $4::uuid, $4::uuid, 'Khách hàng Home Brief',
           'Lắp ráp linh kiện test', 'TWO_SHIFTS', 'Quản lý mẫu', '0981111222',
           'ANY', 'NONE', false, true,
           true, false, false,
           true, false, false,
           false, false, false, false
         )`,
        [nextUuid(), prjMine, parkId, NVTD.app],
      );
      await db.query("commit");
    } catch (err) {
      await db.query("rollback").catch(() => {});
      throw err;
    }

    // 2. CRM contacts, care cycles, appointments, conversions, disputes, omnichannel inbox
    const cMine = nextUuid();
    const cMineStop = nextUuid();
    const cOther = nextUuid();
    const cPool1 = nextUuid();
    const cPoolVendor = nextUuid();
    const cQldaWeb = nextUuid();

    for (const [cid, name, phone] of [
      [cMine, PII_CANARIES[2], PII_CANARIES[4]],
      [cMineStop, "Archived Stop Care Lead", "0988111222"],
      [cOther, PII_CANARIES[3], PII_CANARIES[5]],
      [cPool1, "Pool Common Lead", "0988333444"],
      [cPoolVendor, "Pool Vendor Lead", "0988555666"],
      [cQldaWeb, "QLDA Web Lead", PII_CANARIES[6]],
    ]) {
      await db.query(
        `insert into public.crm_contacts (contact_id, full_name, full_name_norm, full_name_folded)
         values ($1::uuid, $2, lower($2), lower($2))`,
        [cid, name],
      );
      await db.query(
        `insert into public.crm_contact_phones (contact_id, phone_normalized, is_primary)
         values ($1::uuid, $2, true)`,
        [cid, phone],
      );
    }

    const cycMine = nextUuid();
    const cycMineArchived = nextUuid();
    const cycOther = nextUuid();
    const cycPool1 = nextUuid();
    const cycPoolVendor = nextUuid();
    const cycQlda = nextUuid();

    // NVTD own overdue active cycle with active OFFBOARDING protection + stop_care_proposed_at
    await db.query(
      `insert into public.crm_care_cycles (
         care_cycle_id, contact_id, stage, latest_source_channel, queue_state, assigned_app_user_id, assigned_at,
         assignment_origin, priority_reclaim_due_at, target_project_id, next_action_due_at,
         last_attempt_at, stop_care_proposed_at, stop_care_proposed_by_app_user_id, stop_care_proposed_note,
         version
       ) values (
         $1::uuid, $2::uuid, 'CONTACTING', 'OFFBOARDING', 'ASSIGNED', $3::uuid, now() - interval '2 hours',
         'PRIORITY_OFFBOARDING_RECRUITER', now() + interval '4 hours', $4, now() - interval '30 minutes',
         now() - interval '3 hours', now() - interval '15 minutes', $3::uuid, 'Xin dừng chăm test',
         1
       )`,
      [cycMine, cMine, NVTD.app, prjMine],
    );

    // NVTD archived_to_stop_care cycle -> MUST NOT appear in NVTD card_crm_operate
    await db.query(
      `insert into public.crm_care_cycles (
         care_cycle_id, contact_id, stage, latest_source_channel, queue_state, assigned_app_user_id,
         archived_to_stop_care, stop_care_at, closed_at, version
       ) values ($1::uuid, $2::uuid, 'CLOSED_NO_CONVERT', 'MANUAL', 'CLOSED', $3::uuid, true, now(), now(), 1)`,
      [cycMineArchived, cMineStop, NVTD.app],
    );

    // Other agent cycle (also targeting prjQlda for appointment visibility check)
    await db.query(
      `insert into public.crm_care_cycles (
         care_cycle_id, contact_id, stage, latest_source_channel, queue_state, assigned_app_user_id, assigned_at,
         target_project_id, next_action_due_at, version
       ) values ($1::uuid, $2::uuid, 'INTERVIEW_SCHEDULED', 'FACEBOOK', 'ASSIGNED', $3::uuid, now(), $4, now() + interval '2 hours', 1)`,
      [cycOther, cOther, OTHER_AGENT.app, prjQlda],
    );

    // QLDA own active cycle with WEB protection
    await db.query(
      `insert into public.crm_care_cycles (
         care_cycle_id, contact_id, stage, latest_source_channel, queue_state, assigned_app_user_id, assigned_at,
         assignment_origin, priority_reclaim_due_at, target_project_id, next_action_due_at, version
       ) values ($1::uuid, $2::uuid, 'CONTACTING', 'WEB_PORTAL', 'ASSIGNED', $3::uuid, now(), 'PRIORITY_WEB_PROJECT_PM', now() + interval '6 hours', $4, now() + interval '1 hour', 1)`,
      [cycQlda, cQldaWeb, QLDA.app, prjQlda],
    );

    // 2 queued pool cycles (1 common, 1 vendor offboarding)
    await db.query(
      `insert into public.crm_care_cycles (
         care_cycle_id, contact_id, stage, latest_source_channel, queue_state, offboarding_origin_kind, version
       ) values
         ($1::uuid, $2::uuid, 'NEW', 'WEB_PORTAL', 'QUEUED', null, 1),
         ($3::uuid, $4::uuid, 'NEW', 'OFFBOARDING', 'QUEUED', 'VENDOR', 1)`,
      [cycPool1, cPool1, cycPoolVendor, cPoolVendor],
    );

    // Today's INTERVIEW appointments (1 for NVTD, 1 for OTHER_AGENT targeting prjQlda)
    await db.query(
      `insert into public.crm_appointments (
         appointment_id, contact_id, care_cycle_id, appointment_kind, status, scheduled_at, scheduled_date_vn,
         target_project_id, note, created_by_app_user_id
       ) values
         ($1::uuid, $2::uuid, $3::uuid, 'INTERVIEW', 'SCHEDULED', (($7::date::text || ' 14:00:00+07')::timestamptz), $7::date, $5, 'Hen NVTD', $4::uuid),
         ($6::uuid, $8::uuid, $9::uuid, 'INTERVIEW', 'SCHEDULED', (($7::date::text || ' 15:30:00+07')::timestamptz), $7::date, $11, 'Hen QLDA', $10::uuid)`,
      [nextUuid(), cMine, cycMine, NVTD.app, prjMine, nextUuid(), todayVn, cOther, cycOther, OTHER_AGENT.app, prjQlda],
    );

    // Pending reconcile conversion + open attribution dispute
    const convId = nextUuid();
    await db.query(
      `insert into public.crm_conversions (
         conversion_id, contact_id, care_cycle_id, marketing_owner_app_user_id, match_tier, status,
         protection_expires_at, entry_id, target_project_id
       ) values ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'TIER2_HANDOFF_PHONE', 'PENDING_RECONCILE', now() + interval '30 days', $5::uuid, $6)`,
      [convId, cMine, cycMine, NVTD.app, wDirectMine.entryId, prjMine],
    );
    await db.query(
      `insert into public.crm_attribution_disputes (
         dispute_id, entry_id, care_cycle_id, conversion_id, claimant_app_user_id, status, reason
       ) values ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, 'OPEN', 'Tranh chấp ghi nhận nguồn test đủ 10 ký tự')`,
      [nextUuid(), wDirectMine.entryId, cycMine, convId, OTHER_AGENT.app],
    );

    // Omnichannel inbox: 1 ASSIGNED to NVTD (SLA breached), 1 UNASSIGNED (SLA breached)
    const chAccId = nextUuid();
    await db.query(
      `insert into public.crm_channel_accounts (
         channel_account_id, channel_kind, external_account_id, display_name, app_id, active
       ) values ($1::uuid, 'ZALO_OA', 'oa-home-01', 'Zalo OA Home', 'zalo-app-home-01', true)`,
      [chAccId],
    );
    await db.query(
      `insert into public.crm_conversations (
         conversation_id, channel_account_id, external_user_id, contact_id, care_cycle_id, external_display_name,
         needs_human_attention, handover_mode, human_active_until, unread_count, waiting_agent_reply_since
       ) values
         ($1::uuid, $2::uuid, 'zalo-u-nvtd-1', $3::uuid, $4::uuid, 'Ung vien Zalo 1', true, 'HUMAN_TALKING', now() + interval '1 hour', 2, now() - interval '25 minutes'),
         ($5::uuid, $2::uuid, 'zalo-u-unassigned-1', $6::uuid, $7::uuid, 'Khach chua gan 1', true, 'HUMAN_TALKING', now() + interval '1 hour', 1, now() - interval '20 minutes')`,
      [nextUuid(), chAccId, cMine, cycMine, nextUuid(), cPool1, cycPool1],
    );

    // 3. Leave + Attendance Checkin + Explanations + Work Reports + Bulletins
    await db.query(
      `insert into public.leave_employee_profiles (
         app_user_id, employment_status,
         work_start_date, official_effective_date, next_seniority_units, row_version
       ) values
         ($1::uuid, 'OFFICIAL', '2025-01-01'::date, '2025-03-01'::date, 0, 1),
         ($2::uuid, 'OFFICIAL', '2025-01-01'::date, '2025-03-01'::date, 0, 1)
       on conflict (app_user_id) do nothing`,
      [TEAM_MEMBER.app, TL.app],
    );
    await db.query(
      `insert into public.leave_lots (
         lot_id, app_user_id, leave_year, lot_kind, granted_units, reserved_units, consumed_units, expired_units,
         usable_from_date, source_ref
       ) values ($1::uuid, $2::uuid, extract(year from $3::date)::integer, 'OPENING_CURRENT_YEAR', 24, 0, 4, 0, '2026-01-01'::date, 'bi-home-test-lot')`,
      [nextUuid(), OFFICE_STAFF.app, todayVn],
    );

    // Pending leave request from TEAM_MEMBER routed to TEAM_LEADER (TL), PLUS TL's own leave request (anti-self-approval)
    const reqMember = nextUuid();
    const reqTlSelf = nextUuid();
    await db.query(
      `insert into public.leave_requests (
         request_id, app_user_id, status, pay_treatment, employment_status_snapshot, unit_kind_snapshot,
         profile_configured_at_submit, requested_units, reason, route_kind, primary_approver_app_user_id, routed_team_id
       ) values
         ($1::uuid, $2::uuid, 'PENDING', 'PAID_LEAVE', 'OFFICIAL', 'RECRUITMENT', true, 2, 'Xin nghi phep test', 'TEAM_LEADER', $3::uuid, $4::uuid),
         ($5::uuid, $3::uuid, 'PENDING', 'PAID_LEAVE', 'OFFICIAL', 'RECRUITMENT', true, 2, 'TL tu xin phep', 'TEAM_LEADER', $3::uuid, $4::uuid)`,
      [reqMember, TEAM_MEMBER.app, TL.app, teamId, reqTlSelf],
    );
    await db.query(
      `insert into public.leave_request_days (request_id, app_user_id, leave_date, session_code, half_day_units)
       values
         ($1::uuid, $2::uuid, ($3::date + 2), 'FULL', 2),
         ($4::uuid, $5::uuid, ($3::date + 3), 'FULL', 2)`,
      [reqMember, TEAM_MEMBER.app, todayVn, reqTlSelf, TL.app],
    );

    // Today checkin for OFFICE_STAFF & TEAM_MEMBER
    for (const [idx, u] of [[1, OFFICE_STAFF], [2, TEAM_MEMBER]]) {
      await db.query(
        `insert into public.attendance_checkins (
           app_user_id, business_date, sequence_in_day, latitude, longitude, accuracy_meters,
           device_claimed_at, captured_at, time_source, time_verified, sync_delay_seconds,
           idempotency_key, request_fingerprint, photo_storage_key, photo_sha256, photo_size_bytes, photo_mime_type
         ) values (
           $1::uuid, $2::date, 1, 21.0285, 105.8542, 12.0,
           now(), now(), 'DEVICE_CLOCK_UNVERIFIED', false, 0,
           $3::uuid, $4, $5, repeat('a', 64), 1024, 'image/jpeg'
         )`,
        [u.app, todayVn, nextUuid(), String(idx).repeat(64), `attendance/home-${idx}.jpg`],
      );
    }

    // Pending SLOT_1 explanation from TEAM_MEMBER routed to TL
    await db.query(
      `insert into public.attendance_explanations (
         explanation_id, app_user_id, business_date, slot_code, slot_index, slot_label, session_code,
         target_time, grace_before_minutes, grace_after_minutes, policy_version_used,
         original_slot_status, related_checkins_snapshot, reason, status, unit_kind_snapshot,
         route_kind, primary_approver_app_user_id, routed_team_id
       ) values (
         $1::uuid, $2::uuid, $3::date, 'SLOT_1', 1, 'Ca 1 sang', 'AM',
         '08:00', 15, 15, 1,
         'MISSING', '[]'::jsonb, 'Quen cham cong sang test', 'PENDING', 'RECRUITMENT',
         'TEAM_LEADER', $4::uuid, $5::uuid
       )`,
      [nextUuid(), TEAM_MEMBER.app, todayVn, TL.app, teamId],
    );

    // Pending work report submission from TEAM_MEMBER (reviewed by TL)
    const tplId = nextUuid();
    const tplVerId = nextUuid();
    const wrAssignId = nextUuid();
    const wrOblId = nextUuid();
    await db.query(
      `insert into public.work_report_templates (
         template_id, template_code, display_name, default_frequency, status, created_by_user_id
       ) values ($1::uuid, 'TPL_HOME_DAILY', 'Báo cáo ngày Home', 'DAILY', 'ACTIVE', $2::uuid)`,
      [tplId, ADMIN.app],
    );
    const wrSchema = {
      version: "work-report-schema/1.0",
      sections: [
        {
          section_key: "sec_main",
          label: "Ket qua ngay",
          description: null,
          sort_order: 1,
          fields: [
            {
              field_key: "note_text",
              section_key: "sec_main",
              sort_order: 1,
              label: "Ghi chu",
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
    const wrMetricContract = { version: "work-report-metrics/1.0", metrics: [] };
    await db.query(
      `insert into public.work_report_template_versions (
         version_id, template_id, version_no, status, requires_review, schema_json, metric_contract_json, schema_checksum, published_at, published_by_user_id
       ) values ($1::uuid, $2::uuid, 1, 'PUBLISHED', true, $3::jsonb, $4::jsonb, repeat('c', 64), now(), $5::uuid)`,
      [tplVerId, tplId, JSON.stringify(wrSchema), JSON.stringify(wrMetricContract), ADMIN.app],
    );
    await db.query(
      `insert into public.work_report_assignments (
         assignment_id, template_id, template_version_id, target_kind, target_team_id, frequency,
         effective_from, state, is_current, assigned_by_user_id
       ) values ($1::uuid, $2::uuid, $3::uuid, 'TEAM', $4::uuid, 'DAILY', $5::date, 'ACTIVE', true, $6::uuid)`,
      [wrAssignId, tplId, tplVerId, teamId, weekStartVn, ADMIN.app],
    );
    await db.query(
      `insert into public.work_report_obligations (
         obligation_id, template_id, template_version_id, assignment_id, assignee_app_user_id, snapshot_team_id,
         period_type, period_key, period_start_date, period_end_date, due_at, obligation_status
       ) values ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6::uuid, 'DAILY', $7::text, $8::date, $8::date, now() + interval '4 hours', 'ACTIVE')`,
      [wrOblId, tplId, tplVerId, wrAssignId, TEAM_MEMBER.app, teamId, todayVn, todayVn],
    );
    await db.query(
      `insert into public.work_report_submissions (
         submission_id, obligation_id, template_id, template_version_id, assignee_app_user_id,
         submitted_by_user_id, submitted_team_id, state, first_submitted_at, latest_submitted_at
       ) values ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $5::uuid, $6::uuid, 'PENDING_REVIEW', now(), now())`,
      [nextUuid(), wrOblId, tplId, tplVerId, TEAM_MEMBER.app, teamId],
    );

    // HR Bulletin (unread by OFFICE_STAFF)
    await db.query(
      `insert into public.hr_bulletins (
         bulletin_id, title, category, summary, content_sections, status, published_at, created_by, updated_by
       ) values ($1::uuid, 'Thong bao lich nghi le Home', 'HR_NEWS', 'Tom tat ban tin test', '[{"title":"Chi tiet","body":"Noi dung test"}]'::jsonb, 'PUBLISHED', now(), $2::uuid, $2::uuid)`,
      [nextUuid(), ADMIN.app],
    );

    // 4. Salary advance + Vendor finance + Maintenance
    await db.query("begin");
    try {
      await db.query("select pg_catalog.set_config('salary_advance.write_marker', 'on', true)");
      await db.query("select pg_catalog.set_config('vendor_finance.entry_write_marker', 'on', true)");
      await db.query("select pg_catalog.set_config('vendor_finance.classify_write_marker', 'on', true)");

      const saRetakeReqId = nextUuid();
      const saRetakeEvId = nextUuid();
      await db.query(
        `insert into public.salary_advance_requests (
           request_id, project_id, worker_entry_id, requested_amount_vnd, initial_content,
           request_state, evidence_review_state, created_by_user_id, last_activity_at, last_actor_user_id,
           current_evidence_version, current_evidence_event_id, current_evidence_storage_key,
           current_evidence_mime_type, current_evidence_size_bytes, current_evidence_checksum_sha256,
           current_evidence_uploaded_by_user_id, current_evidence_uploaded_at
         ) values
           ($1::uuid, $2, $3::uuid, 1500000, 'Tam ung QLDA needs info', 'NEEDS_INFO', 'NOT_UPLOADED', $4::uuid, now(), $4::uuid, 0, null, null, null, null, null, null, null),
           ($5::uuid, $2, $3::uuid, 2000000, 'Tam ung QLDA retake', 'APPROVED', 'RETAKE_REQUIRED', $4::uuid, now(), $4::uuid, 1, $6::uuid, $7, 'image/jpeg', 2048, repeat('d', 64), $4::uuid, now()),
           ($8::uuid, $2, $3::uuid, 1000000, 'Tam ung QLDA pending bill', 'APPROVED', 'NOT_UPLOADED', $4::uuid, now(), $4::uuid, 0, null, null, null, null, null, null, null),
           ($9::uuid, $10, $11::uuid, 1800000, 'Tam ung Open cho ke toan', 'OPEN', 'NOT_UPLOADED', $4::uuid, now(), $4::uuid, 0, null, null, null, null, null, null, null),
           ($12::uuid, $10, $11::uuid, 1200000, 'Tam ung tu tao boi ke toan', 'OPEN', 'NOT_UPLOADED', $13::uuid, now(), $13::uuid, 0, null, null, null, null, null, null, null)`,
        [
          nextUuid(), prjQlda, wDirectMine.entryId, QLDA.app,
          saRetakeReqId, saRetakeEvId, `salary-advance/requests/${saRetakeReqId}/evidence/${saRetakeEvId}`,
          nextUuid(),
          nextUuid(), prjMine, wDirectMine.entryId,
          nextUuid(), ACCT.app,
        ],
      );

      // Vendor finance entries: 1 overdue payable + 1 due_today payable assigned to ACCT
      await db.query(
        `insert into public.vendor_finance_entries (
           entry_id, partner_kind, vendor_id, ledger_scope, project_id, project_display_name_snapshot,
           responsible_accountant_user_id, responsible_accountant_display_name_snapshot,
           contract_type, vendor_sequence, entry_type, amount_minor, balance_delta_minor,
           balance_before_minor, balance_after_minor, effective_date, due_date, reason, document_no,
           vendor_display_name_snapshot, created_by_user_id, created_by_display_name_snapshot,
           idempotency_key, request_fingerprint
         ) values
           ($1::uuid, 'VENDOR', $2, 'PROJECT_ACCOUNTANT', $3, 'Dự án Home QLDA', $4::uuid, $11, 'SEASONAL', 1, 'DEBT_RECORDED', 5000000, 5000000, 0, 5000000, ($6::date - 5), ($6::date - 2), 'Cong no qua han test', 'VFIN-2026-990001', 'Đối tác Vendor Home', $7::uuid, 'Owner', $8::uuid, repeat('e', 64)),
           ($9::uuid, 'VENDOR', $2, 'PROJECT_ACCOUNTANT', $3, 'Dự án Home QLDA', $4::uuid, $11, 'SEASONAL', 2, 'DEBT_RECORDED', 3000000, 3000000, 5000000, 8000000, $5::date, $6::date, 'Cong no den han hom nay', 'VFIN-2026-990002', 'Đối tác Vendor Home', $7::uuid, 'Owner', $10::uuid, repeat('f', 64))`,
        [nextUuid(), vendorId, prjQlda, ACCT.app, yesterdayVn, todayVn, ADMIN.app, nextUuid(), nextUuid(), nextUuid(), ACCT.name],
      );
      await db.query("commit");
    } catch (err) {
      await db.query("rollback").catch(() => {});
      throw err;
    }

    // Enable portal maintenance only so Admin card verifies flags cleanly
    await db.query(
      `update public.org_maintenance_settings
          set portal_enabled = true,
              portal_message = 'Bảo trì portal định kỳ',
              updated_by = $1::uuid
        where id = 1`,
      [ADMIN.app],
    );
  });

  after(async () => {
    for (const c of clients) {
      await c.end().catch(() => {});
    }
    if (started && pgCtl && pgData) {
      spawnSync(pgCtl, ["-D", pgData, "-m", "immediate", "stop"], { stdio: "ignore" });
    }
    if (tmpDir) {
      await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  });

  it("1. Rejects anon/authenticated and invalid/disabled/external actors with 42501 / PT403", async () => {
    const anonClient = await connect(port, "anon", "bi_home_anon");
    clients.push(anonClient);
    await expectRpcError(callHomeSummary(anonClient, ADMIN), "42501");

    const authClient = await connect(port, "authenticated", "bi_home_auth");
    clients.push(authClient);
    await expectRpcError(callHomeSummary(authClient, ADMIN), "42501");

    const svcClient = await connect(port, "service_role", "bi_home_svc");
    clients.push(svcClient);

    await expectRpcError(
      svcClient.query("select public.bi_home_get_summary_v1(null, $1::uuid)", [ADMIN.app]),
      "PT403",
      "BI_HOME_FORBIDDEN",
    );
    await expectRpcError(callHomeSummary(svcClient, { auth: ADMIN.auth, app: NVTD.app }), "PT403", "BI_HOME_FORBIDDEN");
    await expectRpcError(callHomeSummary(svcClient, DISABLED_USER), "PT403", "BI_HOME_FORBIDDEN");
    await expectRpcError(callHomeSummary(svcClient, UNMANAGED_USER), "PT403", "BI_HOME_FORBIDDEN");
    await expectRpcError(callHomeSummary(svcClient, PARTNER_USER), "PT403", "BI_HOME_FORBIDDEN");
    await expectRpcError(callHomeSummary(svcClient, WORKER_USER), "PT403", "BI_HOME_FORBIDDEN");
  });

  it("2. NVTD + CRM_AGENT gets MINE-only card_crm_operate (ZERO pool/unassigned) + card_recruit_ops + profile_banner", async () => {
    const svc = await connect(port, "service_role", "bi_home_nvtd");
    clients.push(svc);

    const res = await callHomeSummary(svc, NVTD);
    assert.equal(res.actor.app_user_id, NVTD.app);
    assert.equal(res.actor.recruiter_id, nvtdRecruiterId);

    // Profile banner self-editable missing fields (only phone/contact_email/address)
    assert.equal(res.cards_status.profile_banner, "ok");
    assert.equal(res.profile_banner.read_only, false);
    assert.equal(res.profile_banner.href, "/profile");
    assert.equal(res.profile_banner.is_complete, false);
    assert.deepEqual(res.profile_banner.missing_fields, ["phone", "contact_email", "address"]);

    // Updating only the 3 contact fields marks profile_banner complete even without job_title / official_effective_date
    const { rows: [nvtdPerson] } = await db.query(
      "select version from public.organization_persons where person_id = $1::uuid",
      [res.actor.person_id],
    );
    await svc.query(
      "select public.hrp_profile_update_fields_admin($1::uuid, $2::uuid, $3::uuid, $4::integer, $5::text, $6::text, $7::text, $8::text, $9::text, $10::text)",
      [
        NVTD.auth,
        NVTD.app,
        res.actor.person_id,
        nvtdPerson.version,
        "0912000111",
        "nvtd@hrpartner.vn",
        "789 Giai Phong, Ha Noi",
        null,
        "",
        "bi-home-nvtd-complete-1",
      ],
    );
    const resAfterProfile = await callHomeSummary(svc, NVTD);
    assert.ok(resAfterProfile.profile_banner !== null);
    assert.equal(resAfterProfile.profile_banner.read_only, false);
    assert.equal(resAfterProfile.profile_banner.is_complete, true);
    assert.equal(resAfterProfile.profile_banner.missing_count, 0);
    assert.deepEqual(resAfterProfile.profile_banner.missing_fields, []);

    // Card 1 CRM operate strictly MINE-only
    assert.equal(res.cards_status.card_crm_operate, "ok");
    assert.equal(res.cards_status.card_crm_manage, "disabled");
    assert.equal(res.card_crm_manage, null);
    assert.equal(res.card_crm_operate.scope_mode, "MINE");
    assert.equal(res.card_crm_operate.overdue_count, 1);
    assert.equal(res.card_crm_operate.today_appointments_count, 1);
    assert.equal(res.card_crm_operate.sla_breached_count, 1);
    assert.equal(res.card_crm_operate.total_active_count, 1);
    assert.equal(res.card_crm_operate.items.length, 1);
    assert.equal(res.card_crm_operate.items[0].protection_kind, "OFFBOARDING");
    assert.equal(res.card_crm_operate.items[0].stop_care_proposed, true);
    assert.equal(res.card_crm_operate.inbox_items.length, 1);
    assert.equal(res.card_crm_operate.inbox_items[0].sla_breached, true);
    assert.equal("common_pool_queued" in res.card_crm_operate, false);

    // Ensure zero leakage of archived cycle, other agent cycle, or unassigned inbox
    const crmStr = JSON.stringify(res.card_crm_operate);
    assert.equal(crmStr.includes("Archived Stop Care Lead"), false);
    assert.equal(crmStr.includes("Pool Common Lead"), false);
    assert.equal(crmStr.includes("Khach chua gan 1"), false);
    assert.equal(crmStr.includes(PII_CANARIES[3]), false);

    // Card 3 Recruit ops
    assert.equal(res.cards_status.card_recruit_ops, "ok");
    assert.equal(res.card_recruit_ops.is_project_manager, false);
    assert.equal(res.card_recruit_ops.my_hired_week_count, 1);
    assert.equal(res.card_recruit_ops.my_hired_month_count, 1);
    assert.equal(res.card_recruit_ops.pending_confirmation_count, 1);
    assert.equal(res.card_recruit_ops.cccd_needs_review_count, 1);
    assert.equal(res.card_recruit_ops.transfer_unread_count, 1);
    assert.equal(res.card_recruit_ops.qlda_salary_advance_attention, null);

    // Non-granted cards strictly disabled
    for (const disabledKey of ["card_crm_manage", "card_manager_people", "card_partner_finance", "card_admin", "card_bod_0pii"]) {
      assert.equal(res.cards_status[disabledKey], "disabled");
      assert.equal(res[disabledKey], null);
    }
  });

  it("3. NVTD + QLDA receives managed_project_appointments and salary advance / attendance anomaly attention", async () => {
    const svc = await connect(port, "service_role", "bi_home_qlda");
    clients.push(svc);

    const res = await callHomeSummary(svc, QLDA);
    assert.equal(res.cards_status.card_crm_operate, "ok");
    assert.equal(res.card_crm_operate.items[0].protection_kind, "WEB");
    assert.ok(
      res.card_crm_operate.managed_project_appointments.some(
        (a) => a.project_id === prjQlda && a.full_name === PII_CANARIES[3],
      ),
      "QLDA must see INTERVIEW appointments scheduled by other agents for managed projects",
    );

    assert.equal(res.cards_status.card_recruit_ops, "ok");
    assert.equal(res.card_recruit_ops.is_project_manager, true);
    assert.deepEqual(res.card_recruit_ops.qlda_salary_advance_attention, {
      needs_info_count: 1,
      retake_required_count: 1,
      not_uploaded_count: 1,
      items: res.card_recruit_ops.qlda_salary_advance_attention.items,
    });
    assert.equal(res.card_recruit_ops.qlda_salary_advance_attention.items.length, 3);
    assert.ok(res.card_recruit_ops.worker_attendance_anomalies);
  });

  it("4. Team Leader receives card_manager_people hot queues excluding self-approval", async () => {
    const svc = await connect(port, "service_role", "bi_home_tl");
    clients.push(svc);

    const res = await callHomeSummary(svc, TL);
    assert.equal(res.cards_status.card_manager_people, "ok");
    assert.equal(res.card_manager_people.can_approve_leave, true);
    assert.equal(res.card_manager_people.can_review_work_reports, true);
    // Excludes TL's own pending request -> count = 1 (TEAM_MEMBER only)
    assert.equal(res.card_manager_people.leave_pending_count, 1);
    assert.equal(res.card_manager_people.leave_pending_items.length, 1);
    assert.equal(res.card_manager_people.leave_pending_items[0].employee_name, TEAM_MEMBER.name);
    assert.equal(res.card_manager_people.leave_pending_items[0].employee_code, TEAM_MEMBER.code);
    assert.equal(res.card_manager_people.explanation_pending_count, 1);
    assert.equal(res.card_manager_people.work_report_pending_count, 1);
    assert.ok(res.card_manager_people.today_attendance);
    assert.ok(res.card_manager_people.today_attendance.checked_in_employees_count >= 1);
  });

  it("5. CRM Manager receives all 4 card_crm_manage metrics", async () => {
    const svc = await connect(port, "service_role", "bi_home_crm_mgr");
    clients.push(svc);

    const res = await callHomeSummary(svc, CRM_MGR);
    assert.equal(res.capabilities.can_manage_crm, true);
    assert.equal(res.capabilities.can_admin_crm, false);
    assert.equal(res.capabilities.can_view_vendor_finance_all, false);
    assert.equal(res.cards_status.card_crm_manage, "ok");
    assert.equal(res.card_crm_manage.common_pool_queued, 2);
    assert.equal(res.card_crm_manage.vendor_queued_available, 1);
    assert.equal(res.card_crm_manage.stop_care_proposed_count, 1);
    assert.equal(res.card_crm_manage.pending_reconcile_count, 1);
    assert.equal(res.card_crm_manage.open_disputes_count, 1);
    assert.equal(res.card_crm_manage.inbox_needs_assignment_count, 1);
    assert.equal(res.card_crm_manage.inbox_sla_breached_count, 2);
  });

  it("6. Project Accountant sees scoped vendor finance & salary advance queue with anti-self-approval flag", async () => {
    const svc = await connect(port, "service_role", "bi_home_acct");
    clients.push(svc);

    const res = await callHomeSummary(svc, ACCT);
    assert.equal(res.capabilities.can_view_vendor_finance, true);
    assert.equal(res.capabilities.can_view_vendor_finance_all, false);
    assert.equal(res.capabilities.can_admin_crm, false);
    assert.equal(res.cards_status.card_partner_finance, "ok");
    assert.equal(res.card_partner_finance.visibility_scope, "PROJECT_SCOPED");
    assert.equal(res.card_partner_finance.vendor_finance.overdue_payable_minor, 5000000);
    assert.equal(res.card_partner_finance.vendor_finance.due_today_payable_minor, 3000000);
    assert.equal(res.card_partner_finance.vendor_finance.partners_with_overdue_count, 1);
    assert.equal(res.card_partner_finance.salary_advance_accountant.open_count, 2);

    const ownOpen = res.card_partner_finance.salary_advance_accountant.items.find((x) => x.request_state === "OPEN" && !x.can_decide);
    const otherOpen = res.card_partner_finance.salary_advance_accountant.items.find((x) => x.request_state === "OPEN" && x.can_decide);
    assert.ok(ownOpen, "Accountant's own salary advance request must have can_decide=false");
    assert.ok(otherOpen, "Other's salary advance request must have can_decide=true");
  });

  it("7. BoD & CRM_BOD_VIEWER enforce strict 0-PII and CRM_BOD_VIEWER cannot operate CRM", async () => {
    const svc = await connect(port, "service_role", "bi_home_bod");
    clients.push(svc);

    const bodRes = await callHomeSummary(svc, BOD);
    assert.equal(bodRes.capabilities.can_view_vendor_finance_all, true);
    assert.equal(bodRes.cards_status.card_bod_0pii, "ok");
    assert.equal(bodRes.card_bod_0pii.strict_zero_pii, true);
    assert.ok(bodRes.card_bod_0pii.workforce_3_channels);
    assert.ok(bodRes.card_bod_0pii.crm_30d_and_omnichannel);
    assert.ok(bodRes.card_bod_0pii.salary_advance_supervisory);
    assert.ok(bodRes.card_bod_0pii.vendor_finance_overdue);

    const bodJson = JSON.stringify(bodRes.card_bod_0pii);
    for (const canary of PII_CANARIES) {
      assert.equal(bodJson.includes(canary), false, `BoD 0-PII leaked canary: ${canary}`);
    }
    assert.equal(/\b0[0-9]{9,11}\b/.test(bodJson), false, "BoD 0-PII leaked a phone/CCCD-like number");
    assert.equal(/@/.test(bodJson), false, "BoD 0-PII leaked an email address");

    const crmBodOnly = await callHomeSummary(svc, BOD_CRM_ONLY);
    assert.equal(crmBodOnly.capabilities.can_view_vendor_finance_all, false);
    assert.equal(crmBodOnly.capabilities.can_admin_crm, false);
    assert.equal(crmBodOnly.cards_status.card_bod_0pii, "ok");
    assert.equal(crmBodOnly.cards_status.card_crm_operate, "disabled");
    assert.equal(crmBodOnly.cards_status.card_crm_manage, "disabled");
    assert.equal(crmBodOnly.card_crm_operate, null);
    assert.equal(crmBodOnly.card_crm_manage, null);
    assert.ok(crmBodOnly.card_bod_0pii.crm_30d_and_omnichannel);
    assert.equal(crmBodOnly.card_bod_0pii.workforce_3_channels, null);
  });

  it("8. Office staff (EMPLOYEE_BASE) sees only profile_banner + card_attendance_self", async () => {
    const svc = await connect(port, "service_role", "bi_home_staff");
    clients.push(svc);

    const res = await callHomeSummary(svc, OFFICE_STAFF);
    assert.equal(res.profile_banner.is_complete, true);
    assert.equal(res.profile_banner.missing_count, 0);
    assert.equal(res.cards_status.card_attendance_self, "ok");
    assert.equal(res.card_attendance_self.today_checkin.checked_in, true);
    assert.equal(res.card_attendance_self.month_attendance.checked_in_days, 1);
    const expectedOfficeLeaveUnits = 20 + Number(todayVn.slice(5, 7)) * 2;
    assert.equal(res.card_attendance_self.leave.available_units, expectedOfficeLeaveUnits);
    assert.ok(res.card_attendance_self.bulletins.unread_count >= 1);

    for (const key of [
      "card_crm_operate",
      "card_crm_manage",
      "card_recruit_ops",
      "card_manager_people",
      "card_partner_finance",
      "card_admin",
      "card_bod_0pii",
    ]) {
      assert.equal(res.cards_status[key], "disabled", `Expected ${key} disabled for office staff`);
      assert.equal(res[key], null);
    }
  });

  it("9. Full Admin sees card_admin + error isolation degrades broken card without failing RPC", async () => {
    const svc = await connect(port, "service_role", "bi_home_admin");
    clients.push(svc);

    const adminRes = await callHomeSummary(svc, ADMIN);
    assert.equal(adminRes.capabilities.can_view_vendor_finance_all, true);
    assert.equal(typeof adminRes.capabilities.can_admin_crm, "boolean");
    assert.equal(adminRes.cards_status.card_recruit_ops, "ok");
    assert.equal(adminRes.card_recruit_ops.my_hired_week_count, 0);
    assert.equal(adminRes.card_recruit_ops.my_hired_month_count, 0);
    assert.equal(adminRes.card_recruit_ops.pending_confirmation_count, 0);
    assert.equal(adminRes.cards_status.card_admin, "ok");
    assert.equal(adminRes.card_admin.maintenance.portal_enabled, true);
    assert.equal(adminRes.card_admin.maintenance.bi_enabled, false);
    assert.ok(adminRes.card_admin.open_review_holds_count >= 1);
    assert.ok(adminRes.card_admin.cccd_needs_review_count >= 1);
    assert.ok(adminRes.card_admin.disabled_users_count >= 1);

    // Simulate failure in card_admin only inside a rolled-back transaction on the same connection
    // so the ACCESS EXCLUSIVE lock does not block a separate session.
    await db.query("begin");
    try {
      await db.query("alter table public.org_maintenance_settings rename to org_maintenance_settings_broken_test");
      await db.query("set local role service_role");
      const degradedRes = await callHomeSummary(db, ADMIN);
      assert.equal(degradedRes.cards_status.card_admin, "degraded");
      assert.equal(degradedRes.card_admin, null);
      assert.equal(degradedRes.cards_status.profile_banner, "ok");
      assert.equal(degradedRes.cards_status.card_attendance_self, "ok");
      assert.equal(degradedRes.cards_status.card_bod_0pii, "ok");
    } finally {
      await db.query("rollback");
    }
  });

  it("10. Performance (<150ms per warm RPC) and hygiene checks (0 CR bytes, zero retired strings)", async () => {
    const svc = await connect(port, "service_role", "bi_home_perf");
    clients.push(svc);

    // Warm-up once
    await callHomeSummary(svc, ADMIN);
    for (const actor of [ADMIN, NVTD, CRM_MGR, OFFICE_STAFF]) {
      const t0 = performance.now();
      await callHomeSummary(svc, actor);
      const elapsedMs = performance.now() - t0;
      assert.ok(elapsedMs < 150, `Expected <150ms for ${actor.name}, took ${elapsedMs.toFixed(1)}ms`);
    }

    const rawSql = await readFile(HOME_MIGRATION_PATH);
    assert.equal(rawSql.includes(13), false, "Migration SQL must use strict LF (0 CR bytes)");
    const textSql = rawSql.toString("utf8");
    const forbiddenRe = new RegExp(
      [
        "T\\u1ea7ng [123]",
        "\\(DNC\\)",
        "H\\u1eb9n ra c\\u1ed5ng",
        "/finance/opening-balance",
        "/crm/re-engagement",
      ].join("|"),
      "i",
    );
    assert.equal(forbiddenRe.test(textSql), false, "Migration SQL must not contain retired strings or routes");
  });

  it("11. Resolves real user full name over login-like codes for actor.display_name and managed_project_appointments[].assigned_display_name", async () => {
    const svc = await connect(port, "service_role", "bi_home_name_priority");
    clients.push(svc);

    // Case A: app_user.display_name = 'haynt.td', person.full_name = 'Nguyễn Thị Hà' -> 'Nguyễn Thị Hà'
    const HAYNT = { auth: nextUuid(), app: nextUuid(), name: "haynt.td", code: "HR-HAY-001" };
    await seedUser(HAYNT, { withPerson: false });
    await assignGroupByCode(HAYNT.app, "TEST_NVTD_CRM");
    const hayPersonId = nextUuid();
    await db.query(
      `insert into public.organization_persons (person_id, employee_code, full_name, status, version)
       values ($1::uuid, $2, 'Nguyễn Thị Hà', 'ACTIVE', 1)`,
      [hayPersonId, HAYNT.code],
    );
    await db.query(
      `insert into public.organization_account_person_links (app_user_id, person_id, started_at, source_kind, reason)
       values ($1::uuid, $2::uuid, now() - interval '1 minute', 'ADMIN_MUTATION', 'bi-home name priority test')`,
      [HAYNT.app, hayPersonId],
    );

    const hayRes = await callHomeSummary(svc, HAYNT);
    assert.equal(hayRes.actor.display_name, "Nguyễn Thị Hà");

    // Case B: person.full_name = 'maynt.td' (login-like) and verified active recruiter.display_name = 'Nguyễn Thị Mây' -> 'Nguyễn Thị Mây'
    const MAYNT = { auth: nextUuid(), app: nextUuid(), name: "maynt.td", code: "HR-MAY-001" };
    await seedUser(MAYNT, { withPerson: false });
    await assignGroupByCode(MAYNT.app, "TEST_STAFF_BASE");
    const mayPersonId = nextUuid();
    await db.query(
      `insert into public.organization_persons (person_id, employee_code, full_name, status, version)
       values ($1::uuid, $2, 'maynt.td', 'ACTIVE', 1)`,
      [mayPersonId, MAYNT.code],
    );
    await db.query(
      `insert into public.organization_account_person_links (app_user_id, person_id, started_at, source_kind, reason)
       values ($1::uuid, $2::uuid, now() - interval '1 minute', 'ADMIN_MUTATION', 'bi-home name priority test')`,
      [MAYNT.app, mayPersonId],
    );
    const mayRecruiterId = nextUuid();
    await db.query(
      `insert into public.recruiters (recruiter_id, display_name, active, version)
       values ($1::uuid, 'Nguyễn Thị Mây', true, 1)`,
      [mayRecruiterId],
    );
    await db.query(
      `insert into public.direct_entry_app_user_recruiter_links (app_user_id, recruiter_id, verified, valid_from, is_current)
       values ($1::uuid, $2::uuid, true, '2025-01-01'::date, true)`,
      [MAYNT.app, mayRecruiterId],
    );

    const mayRes = await callHomeSummary(svc, MAYNT);
    assert.equal(mayRes.actor.display_name, "Nguyễn Thị Mây");

    // Case C: managed_project_appointments[].assigned_display_name resolves 'Nguyễn Thị Hà' instead of 'haynt.td'
    const contactHayId = nextUuid();
    const cycleHayId = nextUuid();
    const apptHayId = nextUuid();
    await db.query(
      `insert into public.crm_contacts (contact_id, full_name, full_name_norm, full_name_folded)
       values ($1::uuid, 'Ung Vien Hen HayNT', 'ung vien hen haynt', 'ung vien hen haynt')`,
      [contactHayId],
    );
    await db.query(
      `insert into public.crm_care_cycles (
         care_cycle_id, contact_id, stage, latest_source_channel, queue_state, assigned_app_user_id, assigned_at,
         target_project_id, next_action_due_at, version
       ) values ($1::uuid, $2::uuid, 'INTERVIEW_SCHEDULED', 'FACEBOOK', 'ASSIGNED', $3::uuid, now(), $4, now() + interval '2 hours', 1)`,
      [cycleHayId, contactHayId, HAYNT.app, prjQlda],
    );
    await db.query(
      `insert into public.crm_appointments (
         appointment_id, contact_id, care_cycle_id, appointment_kind, status, scheduled_at, scheduled_date_vn,
         target_project_id, note, created_by_app_user_id
       ) values ($1::uuid, $2::uuid, $3::uuid, 'INTERVIEW', 'SCHEDULED', (($5::date::text || ' 16:00:00+07')::timestamptz), $5::date, $4, 'Hen HayNT', $6::uuid)`,
      [apptHayId, contactHayId, cycleHayId, prjQlda, todayVn, HAYNT.app],
    );

    const qldaRes = await callHomeSummary(svc, QLDA);
    const hayAppt = qldaRes.card_crm_operate.managed_project_appointments.find(
      (a) => a.appointment_id === apptHayId,
    );
    assert.ok(hayAppt, "Expected QLDA managed_project_appointments to include appointment assigned to HAYNT");
    assert.equal(hayAppt.assigned_app_user_id, HAYNT.app);
    assert.equal(hayAppt.assigned_display_name, "Nguyễn Thị Hà");
  });
});
