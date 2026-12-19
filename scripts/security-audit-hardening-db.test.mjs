/**
 * Security Audit AuthZ & PII Hardening (#346, PG18) Database Regression Suite.
 *
 * Verifies every SQL/RPC security fix in `20261214100000_security_audit_authz_and_pii_hardening.sql`
 * against an isolated real PostgreSQL 18 cluster with all migrations applied:
 *   1. Migration #346 hygiene (strict LF 0 CR bytes, 0 '@', 0 SAVEPOINT, 0 ALTER DEFAULT PRIVILEGES,
 *      0 DROP CASCADE, single begin/commit), SEC-32 dropped `direct_entry_hf_replace_proc_source`,
 *      SEC-16 `project_media_albums.is_public` default `false`, `SECURITY DEFINER` + pinned
 *      `search_path = pg_catalog, public`, and strict `service_role`-only / 0-grant ACLs across
 *      all 33 created/updated functions (including new `project_hub_assert_manage_media_v1`).
 *   2. SEC-01, SEC-02, SEC-27 — Worker Identity PII/CCCD hardening:
 *      - Out-of-scope intake PATCH strips `national_id` to `null`, rejects overwriting/clearing
 *        existing non-null demographic fields (`42501 WORKER_PROFILE_ACCESS_DENIED`) with zero
 *        equality oracle on hidden fields, allows fill-only on NULL optional fields, eliminates
 *        1-7 digit phone prefix/suffix oracle (`22023 WORKER_PHONE_INVALID`), and preserves exact
 *        masked phone / null / blank.
 *      - Out-of-scope `search_profiles` & `search_profiles_v2` restrict empty query to `in_my_scope`,
 *        block phone search on hidden phones, and null `address`/`date_of_birth`.
 *      - Out-of-scope `get_profile(..., true)` returns `revisions = []` and nulls hidden PII.
 *      - Non-intake `lookup_by_cccd` returns uniform `NOT_FOUND` for out-of-scope existing,
 *        reconciliation, and non-existent CCCDs (zero existence oracle).
 *   3. SEC-03, SEC-04, SEC-10, SEC-12 — CRM thread, dispute, shared phone & webhook hardening:
 *      - Closed cycle `C1` cannot read newer `ASSIGNED` cycle `C2` (`PT403 CRM_FORBIDDEN`).
 *      - Unrelated `care_cycle_id` or zero-nexus non-manager dispute rejected (`PT403`);
 *        legitimate non-owner claimant receives filtered `evidence_snapshot` + masked
 *        `handoff_phone_normalized` in create & list while Manager sees full snapshot.
 *      - Non-manager blocked from cross-contact `is_shared_phone = true`, blocked from reopening
 *        `do_not_contact` or Stop-Care archived contacts (`PT403`), and capped by
 *        `crm_agent_dispatch_weights.max_open_assigned` (`PT409 CRM_AGENT_CAPACITY_REACHED`).
 *      - Unverified free-text phone matching active `ASSIGNED` or multi-identity contact stays
 *        isolated (`merged_contact = false`, `needs_human_attention = true`).
 *   4. SEC-05, SEC-14, SEC-15, SEC-16, SEC-28 — Project Hub 360 & Media Albums hardening:
 *      - `project_hub_create_media_album_v1` & `register_media_photo_v1` default `is_public = false`.
 *      - Duplicate case-insensitive `new_album_title` fails closed (`PT409 PROJECT_MEDIA_ALBUM_TITLE_EXISTS`).
 *      - `project_hub_assert_manage_media_v1` enforces RBAC (`PT403` / `P0002`).
 *      - `project_hub_list_projects_v1` returns `active_on_worker_count = null` when unauthorized.
 *      - Public media RPCs return `null` when project is `PAUSED`, `CLOSED`, or `PREPARING`.
 *      - Suspended TL (`is_current = false` or non-ACTIVE/PREPARING project) loses media/workforce
 *        permissions; `project_hub_list_timeline_v1` redacts reasons & snapshots for plain employees.
 *   5. SEC-07, SEC-19 — Partner, Worker & Internal session revocation alignment:
 *      - `partner_account_verify_session` & `worker_account_verify_session` honor
 *        `direct_entry_app_users.session_revoked_before`.
 *      - `direct_entry_disable_app_user` stamps `session_revoked_before` so pre-disable sessions
 *        stay permanently rejected even after re-enabling.
 *   6. SEC-09 — Legacy `direct_entry_lookup_worker_episodes` hides cross-project, voided & DRAFT rows.
 *   7. SEC-13, SEC-21 — Vendor Finance shared-advance scoping for `PROJECT_SCOPED`/filtered reports,
 *      `vendor_finance_list_shared_advance_movements` gate, and 10,000-row caps (`22023 ROW_LIMIT_EXCEEDED`).
 *   8. SEC-17, SEC-26 — Work Reports template-scoped group delegation check, non-employee exclusions
 *      in `work_report__internal_assert_read_actor`, and uniform `42501` before table lookup.
 *   9. SEC-22 — `recruitment_job_application_export_v1` masks unread `applicant_name` & `applicant_phone`.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { Client } from "pg";

import { runMigrationApply } from "./lib/migration-validation.mjs";

const ROOT = process.cwd();
const MIGRATION_DIR = path.join(ROOT, "supabase", "migrations");
const SEC_MIGRATION = "20261214100000_security_audit_authz_and_pii_hardening.sql";
const TEST_DB = "security_audit_hardening_test";

let seq = 1;
let cccdSeq = 1;
let empSeq = 850001;

function nextUuid() {
  return `99a00000-0000-4000-8000-${String(seq++).padStart(12, "0")}`;
}
function nextKey(prefix) {
  return `sec346_${prefix}_${seq++}`;
}
function nextCccd() {
  return `036095${String(cccdSeq++).padStart(6, "0")}`;
}
function nextEmpCode() {
  return `hrp-2026-${String(empSeq++).padStart(6, "0")}`;
}
function sha256(val) {
  return createHash("sha256").update(val, "utf8").digest("hex");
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
        // ignore missing log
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

async function connect(port, { user = "postgres", database = TEST_DB, appName = "sec-hardening-test" } = {}) {
  const client = new Client({
    host: "127.0.0.1",
    port,
    user,
    database,
    application_name: appName,
    connectionTimeoutMillis: 5000,
  });
  await client.connect();
  return client;
}

describe("Security Audit AuthZ & PII Hardening (#346, PG18)", () => {
  const clients = [];
  let tmpDir = "";
  let pgData = "";
  let pgLog = "";
  let pgCtl = null;
  let port = 0;
  let started = false;
  let db = null;

  let TEAM_A;
  let TEAM_B;
  const PRJ_A = "prj_sec_alpha";
  const PRJ_B = "prj_sec_beta";
  const PRJ_PREP = "prj_sec_prep";
  const VND_A = "vnd_sec_alpha";
  const VND_B = "vnd_sec_beta";

  let ADMIN;
  let PM_A;
  let PM_B;
  let VIEWER_B;
  let TL_A;
  let PLAIN_EMP;
  let CRM_ADMIN;
  let CRM_MGR;
  let CRM_AGENT_A;
  let CRM_AGENT_B;
  let CASH_HOLDER;
  let ACCT_SCOPED;

  let REC_PM_A;
  let REC_PM_B;
  let REC_AGENT_B;

  let PROVINCE_ID;
  let PARK_ID;
  let DEPT_ID;

  async function serviceRpc(fn, args = [], casts = []) {
    const placeholders = args.map((_, i) => (casts[i] ? `$${i + 1}::${casts[i]}` : `$${i + 1}`)).join(", ");
    await db.query("begin; set local role service_role");
    try {
      const res = await db.query(`select public.${fn}(${placeholders}) as data`, args);
      await db.query("commit");
      return res.rows[0]?.data;
    } catch (err) {
      await db.query("rollback").catch(() => {});
      throw err;
    }
  }

  async function expectRpcError(fn, args, casts, expectedCode, msgPattern = null) {
    let caught = null;
    try {
      await serviceRpc(fn, args, casts);
    } catch (err) {
      caught = err;
    }
    assert.ok(caught, `expected ${fn} to reject with ${expectedCode}`);
    assert.equal(
      caught.code,
      expectedCode,
      `expected ${fn} SQLSTATE=${expectedCode}, got ${caught.code}: ${caught.message}`,
    );
    if (msgPattern) {
      assert.match(String(caught.message ?? ""), msgPattern);
    }
    return caught;
  }

  async function seedAppUser({ displayName, email, authzManaged = true, deptId = null }) {
    const auth = nextUuid();
    const app = nextUuid();
    const personId = nextUuid();
    const empCode = `HRP${String(8000 + seq).padStart(4, "0")}`;
    await db.query("insert into auth.users (id, email) values ($1::uuid, $2)", [auth, email]);
    await db.query(
      `insert into public.direct_entry_app_users (app_user_id, auth_subject, enabled, display_name, authz_managed, version)
       values ($1::uuid, $2::uuid, true, $3, $4, 1)`,
      [app, auth, displayName, authzManaged],
    );
    await db.query(
      `insert into public.organization_persons (person_id, employee_code, full_name, joined_on, status, version)
       values ($1::uuid, $2, $3, '2025-01-01', 'ACTIVE', 1)`,
      [personId, empCode, displayName],
    );
    await db.query(
      `insert into public.organization_account_person_links (app_user_id, person_id, started_at, source_kind, reason)
       values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'ADMIN_MUTATION', 'Seed security test actor')`,
      [app, personId],
    );
    await db.query(
      `insert into public.organization_person_department_memberships (person_id, department_id, started_at, reason)
       values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'Seed security test dept')`,
      [personId, deptId ?? DEPT_ID],
    );
    return { auth, app, personId, displayName, email };
  }

  async function seedRecruiter({ displayName, teamId, providerType = "hrp", appUserId = null }) {
    const recId = nextUuid();
    await db.query(
      "insert into public.recruiters (recruiter_id, display_name) values ($1::uuid, $2)",
      [recId, displayName],
    );
    await db.query(
      `insert into public.recruiter_provider_memberships (recruiter_id, provider_type, valid_from, is_current)
       values ($1::uuid, $2, '2020-01-01', true)`,
      [recId, providerType],
    );
    if (providerType !== "vendor" && teamId) {
      await db.query(
        `insert into public.recruiter_team_memberships (recruiter_id, team_id, valid_from, is_current)
         values ($1::uuid, $2::uuid, '2020-01-01', true)`,
        [recId, teamId],
      );
    }
    if (appUserId) {
      await db.query(
        `insert into public.direct_entry_app_user_recruiter_links (app_user_id, recruiter_id, verified, valid_from, is_current)
         values ($1::uuid, $2::uuid, true, '2020-01-01', true)`,
        [appUserId, recId],
      );
    }
    return recId;
  }

  async function seedPermissionGroup({ code, name, teamId = null, capabilities = [], moduleRoles = [], members = [] }) {
    const groupId = nextUuid();
    await db.query(
      `insert into public.authz_user_groups (group_id, code, name, description, department_id, team_id, is_system_admin, active, version)
       values ($1::uuid, $2, $3, 'Security test group', $4::uuid, $5::uuid, false, true, 1)`,
      [groupId, code, name, DEPT_ID, teamId],
    );
    for (const cap of capabilities) {
      await db.query(
        `insert into public.authz_user_group_capabilities (group_id, capability, started_at, reason)
         values ($1::uuid, $2, '2025-01-01T00:00:00Z', 'Seed security test cap')`,
        [groupId, cap],
      );
    }
    for (const mr of moduleRoles) {
      await db.query(
        `insert into public.authz_user_group_module_roles (group_id, module_code, role_code, granted_by_app_user_id, reason)
         values ($1::uuid, $2, $3, $4::uuid, 'Seed security test role')`,
        [groupId, mr.module_code, mr.role_code, ADMIN.app],
      );
    }
    for (const m of members) {
      await db.query(
        `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason)
         values ($1::uuid, $2::uuid, 'ADMIN_ASSIGNMENT', 'Seed security test membership')`,
        [groupId, m.app],
      );
    }
    return groupId;
  }

  async function seedSubmittedEntry({
    projectId,
    recruiterId,
    teamId,
    createdByUserId,
    workerId = null,
    cccd,
    displayName,
    phone = "0901234567",
    address = "123 Test St",
    dob = "1995-04-12",
    firstWorkDate = "2026-12-01",
    submissionState = "SUBMITTED",
    voided = false,
    providerType = "hrp",
    vendorId = null,
    employmentStatus = "ON",
  }) {
    const subId = nextUuid();
    const candId = nextUuid();
    const entryId = nextUuid();
    const code = nextEmpCode();
    await db.query("begin");
    try {
      await db.query("insert into public.direct_entry_candidates (candidate_id) values ($1::uuid)", [candId]);
      await db.query(
        `insert into public.direct_entry_submissions (submission_id, created_by_user_id, state, submitted_at, version)
         values ($1::uuid, $2::uuid, 'DRAFT', null, 1)`,
        [subId, createdByUserId],
      );
      let voidReasonId = null;
      if (voided) {
        voidReasonId = nextUuid();
        await db.query(
          `insert into public.direct_entry_restricted_reasons (reason_id, actor_user_id, reason_text)
           values ($1::uuid, $2::uuid, 'void sec test entry')`,
          [voidReasonId, ADMIN.app],
        );
      }
      const details = {
        display_name: displayName,
        date_of_birth: { state: "provided", value: dob },
        national_id: { state: "provided", value: cccd },
        address: { state: "provided", value: address },
        phone: phone ? { state: "provided", value: phone } : { state: "unknown" },
      };
      await db.query(
        `insert into public.direct_entries (
           entry_id, submission_id, candidate_id, created_by_user_id, project_id,
           first_work_date, employee_code, worker_details, recruiter_id, team_id,
           provider_type, vendor_id, labor_type, worker_id,
           intake_confirmation_status, intake_confirmed_at,
           voided_at, voided_by_user_id, void_reason_id
         ) values (
           $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5,
           $6::date, $7, $8::jsonb, $9::uuid, $10::uuid,
           $11, $12, 'TEMPORARY', $13::uuid,
           'CONFIRMED', now(),
           $14::timestamptz, $15::uuid, $16::uuid
         )`,
        [
          entryId,
          subId,
          candId,
          createdByUserId,
          projectId,
          firstWorkDate,
          code,
          JSON.stringify(details),
          recruiterId,
          teamId,
          providerType,
          vendorId,
          workerId,
          voided ? new Date().toISOString() : null,
          voided ? ADMIN.app : null,
          voidReasonId,
        ],
      );
      if (submissionState === "SUBMITTED") {
        await db.query(
          `update public.direct_entry_submissions
              set state = 'SUBMITTED', submitted_at = now(), version = 2
            where submission_id = $1::uuid`,
          [subId],
        );
      }
      if (employmentStatus) {
        const reasonId = nextUuid();
        await db.query(
          `insert into public.direct_entry_restricted_reasons (reason_id, actor_user_id, reason_text)
           values ($1::uuid, $2::uuid, 'seed status')`,
          [reasonId, ADMIN.app],
        );
        const steps = employmentStatus === "OFF" ? ["ON", "OFF"] : [employmentStatus];
        for (let sIdx = 0; sIdx < steps.length; sIdx += 1) {
          const st = steps[sIdx];
          await db.query(
            `insert into public.direct_entry_employment_status_events (
               entry_id, status, effective_date, leave_date, leave_reason_text, version, actor_user_id, reason_id
             ) values (
               $1::uuid, $2, $3::date,
               case when $2 = 'OFF' then $3::date else null end,
               case when $2 = 'OFF' then 'Seed off status' else null end,
               $4, $5::uuid, $6::uuid
             )`,
            [entryId, st, firstWorkDate, sIdx + 1, ADMIN.app, reasonId],
          );
        }
      }
      await db.query("commit");
    } catch (err) {
      await db.query("rollback").catch(() => {});
      throw err;
    }
    return { entryId, subId, employeeCode: code };
  }

  before(async () => {
    const initdb = binary("initdb");
    pgCtl = binary("pg_ctl");
    assert.ok(initdb && pgCtl, "PostgreSQL 18 initdb/pg_ctl must be available");

    tmpDir = await mkdtemp(path.join(os.tmpdir(), "sec-hardening-pg-"));
    pgData = path.join(tmpDir, "data");
    pgLog = path.join(tmpDir, "pg.log");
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

    const admin = await connect(port, { user: "postgres", database: "postgres", appName: "sec-admin" });
    clients.push(admin);
    await admin.query(`drop database if exists ${TEST_DB}`);
    await admin.query(`create database ${TEST_DB}`);
    await admin.end();

    db = await connect(port, { user: "postgres", database: TEST_DB, appName: "sec-setup" });
    clients.push(db);

    await db.query(
      "create role anon nologin; create role authenticated nologin;" +
        " create role service_role nologin bypassrls;" +
        " create schema auth;" +
        " create table auth.users (id uuid primary key, email text);" +
        " create table auth.sessions (id uuid primary key, user_id uuid not null, created_at timestamptz not null, not_after timestamptz);" +
        " create table public.schema_migrations (version text primary key, checksum text not null, applied_at timestamptz not null default now());",
    );

    const migNames = (await readdir(MIGRATION_DIR)).filter((f) => f.endsWith(".sql")).sort();
    assert.ok(migNames.includes(SEC_MIGRATION), `expected ${SEC_MIGRATION} in migration directory`);

    await runMigrationApply({
      directory: MIGRATION_DIR,
      loadConfig: async () => ({ databaseUrl: `postgres://postgres@127.0.0.1:${port}/${TEST_DB}` }),
      createClient: (connectionString) => new Client({ connectionString, application_name: "sec-migrator" }),
      log: () => {},
      errorLog: () => {},
    });

    // Lookup seeded province, industrial park & department
    const { rows: [prov] } = await db.query(
      "select province_id from public.administrative_provinces where active = true order by province_code asc limit 1",
    );
    PROVINCE_ID = prov.province_id;
    const { rows: [park] } = await db.query(
      "select industrial_park_id from public.industrial_parks where province_id = $1::uuid and active = true order by industrial_park_code asc limit 1",
      [PROVINCE_ID],
    );
    PARK_ID = park.industrial_park_id;
    const { rows: depts } = await db.query(
      "select department_id::text, system_key from public.organization_departments where is_active = true",
    );
    const deptByKey = Object.fromEntries(depts.map((d) => [d.system_key, d.department_id]));
    DEPT_ID = deptByKey.RECRUITMENT;

    // Seed core org entities
    TEAM_A = nextUuid();
    TEAM_B = nextUuid();
    await db.query(
      `insert into public.teams (team_id, code, display_name) values
         ($1::uuid, 'TEAM_SEC_A', 'Team Sec Alpha'),
         ($2::uuid, 'TEAM_SEC_B', 'Team Sec Beta')`,
      [TEAM_A, TEAM_B],
    );

    await db.query(
      `insert into public.direct_entry_projects (
         project_id, display_name, active, lifecycle_status
       ) values
         ($1, 'Dự án Sec Alpha', true, 'ACTIVE'),
         ($2, 'Dự án Sec Beta', true, 'ACTIVE'),
         ($3, 'Dự án Sec Preparing', false, 'PREPARING')`,
      [PRJ_A, PRJ_B, PRJ_PREP],
    );

    await db.query(
      `insert into public.vendors (vendor_id, display_name, active, tax_type) values
         ($1, 'Vendor Sec Alpha', true, 'VAT'),
         ($2, 'Vendor Sec Beta', false, 'VAT')`,
      [VND_A, VND_B],
    );

    const { rows: grps } = await db.query(
      "select group_id::text, code from public.authz_user_groups where active = true",
    );
    const grpByCode = Object.fromEntries(grps.map((g) => [g.code, g.group_id]));
    const { rows: [todayRow] } = await db.query(
      "select public.direct_entry_authorization_date()::text as today",
    );
    const authToday = todayRow.today;

    ADMIN = await seedAppUser({
      displayName: "Admin Sec",
      email: "admin.sec@example.test",
    });
    await db.query(
      `insert into public.authz_user_group_members (
         group_id, app_user_id, source_kind, reason, is_protected, protected_reason
       ) values ($1::uuid, $2::uuid, 'ADMIN_ASSIGNMENT', 'Seed Owner', true, 'PROTECTED_OWNER_ADMIN')`,
      [grpByCode.SYSTEM_ADMIN, ADMIN.app],
    );

    CASH_HOLDER = await seedAppUser({
      displayName: "Cash Holder Sec",
      email: "cash.sec@example.test",
      deptId: deptByKey.ACCOUNTING,
    });
    const kCash = nextUuid();
    await serviceRpc(
      "direct_entry_authz_assign_group_member_admin",
      [ADMIN.auth, ADMIN.app, CASH_HOLDER.app, grpByCode.VFIN_CASH_HOLDER, 1, "Assign cash holder", kCash, sha256(kCash)],
      ["uuid", "uuid", "uuid", "uuid", "integer", "text", "uuid", "text"],
    );

    PM_A = await seedAppUser({
      displayName: "PM Alpha",
      email: "pm.alpha@example.test",
    });
    PM_B = await seedAppUser({
      displayName: "PM Beta",
      email: "pm.beta@example.test",
    });
    TL_A = await seedAppUser({
      displayName: "Team Leader Alpha",
      email: "tl.alpha@example.test",
    });
    await seedPermissionGroup({
      code: "GRP_SEC_REC",
      name: "Recruiters Sec",
      capabilities: ["entry_create", "entry_own", "submission_create", "change_request_create"],
      members: [PM_A, PM_B, TL_A],
    });

    VIEWER_B = await seedAppUser({
      displayName: "Viewer Beta",
      email: "viewer.beta@example.test",
    });
    await seedPermissionGroup({
      code: "GRP_SEC_VIEWER_B",
      name: "Viewer B Team",
      teamId: TEAM_B,
      capabilities: ["change_review"],
      members: [VIEWER_B],
    });

    const recTlA = await seedRecruiter({ displayName: "Rec TL Alpha", teamId: TEAM_A, appUserId: TL_A.app });
    await db.query(
      `insert into public.direct_entry_team_leader_assignments (team_id, leader_app_user_id, leader_recruiter_id, valid_from, is_current)
       values ($1::uuid, $2::uuid, $3::uuid, '2020-01-01', true)`,
      [TEAM_A, TL_A.app, recTlA],
    );

    const scopeReasonId = nextUuid();
    await db.query(
      `insert into public.direct_entry_restricted_reasons (reason_id, actor_user_id, reason_text)
       values ($1::uuid, $2::uuid, 'Seed project team scope')`,
      [scopeReasonId, ADMIN.app],
    );
    await db.query(
      `insert into public.direct_entry_project_team_scopes (
         project_id, team_id, valid_from, version, granted_by_user_id, reason_id, is_current
       ) values
         ($1, $3::uuid, '2020-01-01', 1, $4::uuid, $5::uuid, true),
         ($2, $3::uuid, '2020-01-01', 1, $4::uuid, $5::uuid, false)`,
      [PRJ_A, PRJ_PREP, TEAM_A, ADMIN.app, scopeReasonId],
    );

    PLAIN_EMP = await seedAppUser({
      displayName: "Plain Employee",
      email: "plain.emp@example.test",
      authzManaged: true,
    });

    CRM_ADMIN = await seedAppUser({
      displayName: "CRM Admin",
      email: "crm.admin@example.test",
      authzManaged: true,
    });
    CRM_MGR = await seedAppUser({
      displayName: "CRM Manager",
      email: "crm.mgr@example.test",
      authzManaged: true,
    });
    CRM_AGENT_A = await seedAppUser({
      displayName: "CRM Agent Alpha",
      email: "crm.agent.a@example.test",
      authzManaged: true,
    });
    CRM_AGENT_B = await seedAppUser({
      displayName: "CRM Agent Beta",
      email: "crm.agent.b@example.test",
      authzManaged: true,
    });
    await seedPermissionGroup({
      code: "GRP_SEC_CRM_ADMIN",
      name: "CRM Admin Sec",
      moduleRoles: [{ module_code: "crm", role_code: "CRM_ADMIN" }],
      members: [CRM_ADMIN],
    });
    await seedPermissionGroup({
      code: "GRP_SEC_CRM_MGR",
      name: "CRM Manager Sec",
      moduleRoles: [{ module_code: "crm", role_code: "CRM_MANAGER" }],
      members: [CRM_MGR],
    });
    await seedPermissionGroup({
      code: "GRP_SEC_CRM_AGENTS",
      name: "CRM Agents Sec",
      moduleRoles: [{ module_code: "crm", role_code: "CRM_AGENT" }],
      members: [CRM_AGENT_A, CRM_AGENT_B],
    });

    ACCT_SCOPED = await seedAppUser({
      displayName: "Project Accountant Alpha",
      email: "acct.alpha@example.test",
      deptId: deptByKey.ACCOUNTING,
    });
    const kAcctMem = nextUuid();
    await serviceRpc(
      "org_department_assign_accounting_member",
      [ADMIN.auth, ADMIN.app, ACCT_SCOPED.app, 0, authToday, "Assign accounting member", kAcctMem, sha256(kAcctMem)],
      ["uuid", "uuid", "uuid", "integer", "date", "text", "uuid", "text"],
    );
    const kPa = nextUuid();
    await serviceRpc(
      "vendor_finance_assign_project_accountant_admin",
      [ADMIN.auth, ADMIN.app, PRJ_A, ACCT_SCOPED.app, 0, authToday, "Assign Alpha accountant", kPa, sha256(kPa)],
      ["uuid", "uuid", "text", "uuid", "integer", "date", "text", "uuid", "text"],
    );

    REC_PM_A = await seedRecruiter({ displayName: "Rec PM Alpha", teamId: TEAM_A, appUserId: PM_A.app });
    REC_PM_B = await seedRecruiter({ displayName: "Rec PM Beta", teamId: TEAM_B, appUserId: PM_B.app });
    await seedRecruiter({ displayName: "Rec Agent Alpha", teamId: TEAM_A, appUserId: CRM_AGENT_A.app });
    REC_AGENT_B = await seedRecruiter({ displayName: "Rec Agent Beta", teamId: TEAM_B, appUserId: CRM_AGENT_B.app });

    await db.query(
      `insert into public.direct_entry_project_manager_assignments (project_id, manager_recruiter_id, valid_from, is_current) values
         ($1, $3::uuid, '2020-01-01', true),
         ($2, $4::uuid, '2020-01-01', true)`,
      [PRJ_A, PRJ_B, REC_PM_A, REC_PM_B],
    );
  });

  after(async () => {
    for (const client of clients) {
      await client.end().catch(() => {});
    }
    if (started && pgCtl) {
      spawnSync(pgCtl, ["-D", pgData, "-m", "immediate", "stop"], {
        encoding: "utf8",
        windowsHide: true,
        stdio: "ignore",
      });
    }
    if (tmpDir) {
      await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  });

  it("1. Migration #346 hygiene, DDL defaults (SEC-16), dropped helper (SEC-32), and S0-T1-C ACL/search_path invariants", async () => {
    const raw = await readFile(path.join(MIGRATION_DIR, SEC_MIGRATION), "utf8");
    assert.equal((raw.match(/\r/g) || []).length, 0, "#346 must be strict LF (0 CR bytes)");
    assert.equal((raw.match(/@/g) || []).length, 0, "#346 must contain 0 '@' characters");
    assert.equal((raw.match(/\bsavepoint\b/gi) || []).length, 0, "#346 must contain 0 SAVEPOINTs");
    assert.equal((raw.match(/alter\s+default\s+privileges/gi) || []).length, 0, "#346 must contain 0 ALTER DEFAULT PRIVILEGES");
    assert.equal((raw.match(/drop\s+[^\n;]*cascade/gi) || []).length, 0, "#346 must contain 0 DROP ... CASCADE");

    // SEC-32: leftover DDL helper dropped
    const { rows: droppedRows } = await db.query(
      `select proname from pg_catalog.pg_proc p
         join pg_catalog.pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proname = 'direct_entry_hf_replace_proc_source'`,
    );
    assert.equal(droppedRows.length, 0, "SEC-32: direct_entry_hf_replace_proc_source must be dropped");

    // SEC-16: project_media_albums.is_public default is false
    const { rows: [colDef] } = await db.query(
      `select pg_catalog.pg_get_expr(d.adbin, d.adrelid) as def_expr
         from pg_catalog.pg_attribute a
         join pg_catalog.pg_class c on c.oid = a.attrelid
         join pg_catalog.pg_namespace n on n.oid = c.relnamespace
         left join pg_catalog.pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
        where n.nspname = 'public' and c.relname = 'project_media_albums' and a.attname = 'is_public'`,
    );
    assert.equal(colDef.def_expr, "false", "SEC-16: project_media_albums.is_public default must be false");

    // Verify all 28 RPCs + 5 internal helpers created/updated in #346
    const expectedRpcs = [
      "public.worker_identity_update_profile_intake(uuid,uuid,uuid,integer,jsonb,text)",
      "public.worker_identity_search_profiles_v2(uuid,uuid,text,text,text,integer,integer,boolean,date)",
      "public.worker_identity_search_profiles(uuid,uuid,text,text,text,integer,integer)",
      "public.worker_identity_get_profile(uuid,uuid,uuid,boolean)",
      "public.worker_identity_lookup_by_cccd(uuid,uuid,text)",
      "public.crm_get_conversation_thread_v1(uuid,uuid,uuid,uuid,uuid,integer)",
      "public.crm_create_attribution_dispute_v1(uuid,uuid,uuid,text,uuid,text)",
      "public.crm_list_attribution_disputes_v1(uuid,uuid,text,integer,integer)",
      "public.crm_attach_phone_to_social_contact_v1(uuid,uuid,uuid,text,boolean,text)",
      "public.crm_ingest_webhook_event_v1(text,text,text,text,text,text,text,jsonb,text,text,text,text,text,timestamptz)",
      "public.project_hub_assert_manage_media_v1(uuid,uuid,text)",
      "public.project_hub_create_media_album_v1(uuid,uuid,text,text,text,boolean,integer)",
      "public.project_hub_register_media_photo_v1(uuid,uuid,text,uuid,uuid,text,boolean,text,text,integer,integer,integer,text,text,boolean)",
      "public.project_hub_list_projects_v1(uuid,uuid,text,text,text,uuid,uuid,uuid,uuid,boolean,boolean,integer,integer)",
      "public.public_jobs_get_project_media_by_slug_v1(text)",
      "public.public_jobs_get_public_photo_meta_v1(uuid)",
      "public.project_hub_list_timeline_v1(uuid,uuid,text,integer,integer)",
      "public.partner_account_verify_session(uuid,uuid)",
      "public.worker_account_verify_session(uuid,uuid)",
      "public.direct_entry_lookup_worker_episodes(uuid,uuid,text,text,text,integer,integer)",
      "public.vendor_finance_get_monthly_report(uuid,uuid,text,text,uuid,text,text,text,text,text,uuid,date,date,text,text,text)",
      "public.vendor_finance_list_shared_advance_movements(uuid,uuid,text,bigint,text,integer,text,text)",
      "public.direct_entry_offboarding_report_export(uuid,uuid)",
      "public.work_report_update_group(uuid,uuid,uuid,integer,text,text,uuid[],text)",
      "public.work_report_set_group_active(uuid,uuid,uuid,integer,boolean,text)",
      "public.work_report_get_assignment_detail(uuid,uuid,uuid)",
      "public.work_report_get_review_submission(uuid,uuid,uuid)",
      "public.recruitment_job_application_export_v1(uuid,uuid,uuid,date,date,text)",
    ];
    const expectedInternals = [
      "public.worker_identity__internal_build_profile_summary(uuid,uuid,uuid,boolean)",
      "public.crm__internal_filter_dispute_evidence(jsonb,uuid)",
      "public.project_hub__internal_resolve_permissions(uuid,uuid,text)",
      "public.direct_entry_mutate_app_user_status(uuid,uuid,uuid,integer,text,text,boolean)",
      "public.work_report__internal_assert_read_actor(uuid,uuid,text)",
    ];

    for (const sig of [...expectedRpcs, ...expectedInternals]) {
      const isInternal = expectedInternals.includes(sig);
      const { rows: [row] } = await db.query(
        `select p.prosecdef,
                coalesce('search_path=pg_catalog, public' = any(p.proconfig), false) as pinned_search_path,
                has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
           from pg_catalog.pg_proc p
          where p.oid = $1::regprocedure`,
        [sig],
      );
      assert.equal(row.prosecdef, true, `${sig} must be SECURITY DEFINER`);
      assert.equal(row.pinned_search_path, true, `${sig} must pin search_path = pg_catalog, public`);
      assert.equal(row.pub_exec, false, `${sig} must not grant PUBLIC`);
      assert.equal(row.anon_exec, false, `${sig} must not grant anon`);
      assert.equal(row.auth_exec, false, `${sig} must not grant authenticated`);
      assert.equal(
        row.svc_exec,
        !isInternal,
        `${sig} service_role EXECUTE must be ${!isInternal}`,
      );
    }
  });

  it("2. SEC-01, SEC-02, SEC-27 — Worker Identity out-of-scope PII/CCCD isolation, fill-only intake, zero phone/existence oracles", async () => {
    const cccd1 = nextCccd();
    const realPhone = "0395052856";
    const created = await serviceRpc(
      "worker_identity_create_profile",
      [
        PM_A.auth,
        PM_A.app,
        JSON.stringify({
          national_id: cccd1,
          display_name: "Trần Bí Mật",
          date_of_birth: "1995-04-12",
          gender: "MALE",
          phone: realPhone,
          address: "99 Đường Mật, Hà Nội",
          national_id_issued_at: "2022-01-10",
          national_id_issued_place: null,
        }),
        nextKey("sec01_create"),
      ],
      ["uuid", "uuid", "jsonb", "text"],
    );
    const workerId = created.profile.worker_id;

    await serviceRpc(
      "worker_identity_attach_project",
      [
        PM_A.auth,
        PM_A.app,
        workerId,
        JSON.stringify({
          project_id: PRJ_A,
          first_work_date: "2026-12-01",
          recruiter_id: REC_PM_A,
          labor_type: "TEMPORARY",
          submission_state: "SUBMITTED",
        }),
        nextKey("sec01_attach"),
      ],
      ["uuid", "uuid", "uuid", "jsonb", "text"],
    );

    // SEC-01(a)&(b): Out-of-scope PM_B fill-only on NULL field succeeds, strips national_id & pre-existing hidden PII
    const fillRes = await serviceRpc(
      "worker_identity_update_profile_intake",
      [
        PM_B.auth,
        PM_B.app,
        workerId,
        1,
        JSON.stringify({
          national_id_issued_place: "Cục CS QLHC",
          phone: "03****2856",
        }),
        nextKey("sec01_fill_null"),
      ],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text"],
    );
    assert.equal(fillRes.version, 2);
    assert.deepEqual(fillRes.changed_fields, ["national_id_issued_place"]);
    assert.equal(fillRes.profile.national_id, null, "SEC-01: out-of-scope intake update must strip national_id");
    assert.equal(fillRes.profile.phone, "03****2856");
    assert.equal(fillRes.profile.phone_masked, true);
    assert.equal(fillRes.profile.address, null);
    assert.equal(fillRes.profile.date_of_birth, null);
    assert.equal(fillRes.profile.national_id_issued_at, null);
    assert.equal(fillRes.profile.national_id_issued_place, "Cục CS QLHC");

    // SEC-01(b): Out-of-scope PM_B cannot overwrite OR clear OR probe equality on any populated field
    for (const forbiddenPatch of [
      { display_name: "Tên Giả Mạo" },
      { date_of_birth: "1995-04-12" },
      { date_of_birth: null },
      { gender: "FEMALE" },
      { gender: null },
      { phone: "0988777666" },
      { address: "99 Đường Mật, Hà Nội" },
      { address: null },
      { national_id_issued_at: "2022-01-10" },
      { national_id_issued_at: null },
      { national_id_issued_place: "Nơi Cấp Mới" },
      { national_id_issued_place: null },
    ]) {
      await expectRpcError(
        "worker_identity_update_profile_intake",
        [PM_B.auth, PM_B.app, workerId, 2, JSON.stringify(forbiddenPatch), nextKey("sec01_forbid")],
        ["uuid", "uuid", "uuid", "integer", "jsonb", "text"],
        "42501",
        /WORKER_PROFILE_ACCESS_DENIED/,
      );
    }

    // SEC-01(c): Phone prefix/suffix oracle removed — all 1-7 digit stubs & mismatched '*' fail uniformly 22023
    for (const probe of ["039", "0395", "2856", "032856", "55555", "039***856", "****", "04****2856"]) {
      await expectRpcError(
        "worker_identity_update_profile_intake",
        [PM_B.auth, PM_B.app, workerId, 2, JSON.stringify({ phone: probe }), nextKey("sec01_oracle")],
        ["uuid", "uuid", "uuid", "integer", "jsonb", "text"],
        "22023",
        /WORKER_PHONE_INVALID/,
      );
    }

    // In-scope PM_A retains full intake edit and sees full national_id
    const inScopeEdit = await serviceRpc(
      "worker_identity_update_profile_intake",
      [
        PM_A.auth,
        PM_A.app,
        workerId,
        2,
        JSON.stringify({ address: "100 Đường Cập Nhật, Hà Nội" }),
        nextKey("sec01_inscope"),
      ],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text"],
    );
    assert.equal(inScopeEdit.version, 3);
    assert.equal(inScopeEdit.profile.national_id, cccd1);
    assert.equal(inScopeEdit.profile.address, "100 Đường Cập Nhật, Hà Nội");

    // SEC-02: Blank query search restricted to in_my_scope (PM_B gets 0 for PRJ_A worker)
    const blankSearchV2 = await serviceRpc(
      "worker_identity_search_profiles_v2",
      [PM_B.auth, PM_B.app, "", null, null, 50, 0, false, null],
      ["uuid", "uuid", "text", "text", "text", "integer", "integer", "boolean", "date"],
    );
    assert.equal(blankSearchV2.items.some((r) => r.worker_id === workerId), false);

    const blankSearchV1 = await serviceRpc(
      "worker_identity_search_profiles",
      [PM_B.auth, PM_B.app, null, null, null, 50, 0],
      ["uuid", "uuid", "text", "text", "text", "integer", "integer"],
    );
    assert.equal(blankSearchV1.items.some((r) => r.worker_id === workerId), false);

    // SEC-02: Phone filter must NOT match out-of-scope worker
    const phoneSearch = await serviceRpc(
      "worker_identity_search_profiles_v2",
      [PM_B.auth, PM_B.app, realPhone, null, null, 20, 0, false, null],
      ["uuid", "uuid", "text", "text", "text", "integer", "integer", "boolean", "date"],
    );
    assert.equal(phoneSearch.total, 0);

    // SEC-02: Exact CCCD search out-of-scope echoes caller's CCCD while nulling address/date_of_birth;
    // worker_code search out-of-scope nulls national_id, address & date_of_birth (preserving all JSON keys)
    const cccdSearch = await serviceRpc(
      "worker_identity_search_profiles_v2",
      [PM_B.auth, PM_B.app, null, cccd1, null, 20, 0, false, null],
      ["uuid", "uuid", "text", "text", "text", "integer", "integer", "boolean", "date"],
    );
    assert.equal(cccdSearch.total, 1);
    assert.equal("address" in cccdSearch.items[0], true);
    assert.equal("date_of_birth" in cccdSearch.items[0], true);
    assert.equal(cccdSearch.items[0].address, null);
    assert.equal(cccdSearch.items[0].date_of_birth, null);
    assert.equal(cccdSearch.items[0].national_id, cccd1);

    const codeSearch = await serviceRpc(
      "worker_identity_search_profiles_v2",
      [PM_B.auth, PM_B.app, null, null, created.profile.worker_code, 20, 0, false, null],
      ["uuid", "uuid", "text", "text", "text", "integer", "integer", "boolean", "date"],
    );
    assert.equal(codeSearch.total, 1);
    assert.equal(codeSearch.items[0].address, null);
    assert.equal(codeSearch.items[0].date_of_birth, null);
    assert.equal(codeSearch.items[0].national_id, null);

    // SEC-02: get_profile(..., true) out-of-scope hides revisions & hidden PII; in-scope shows them
    const outProfile = await serviceRpc(
      "worker_identity_get_profile",
      [PM_B.auth, PM_B.app, workerId, true],
      ["uuid", "uuid", "uuid", "boolean"],
    );
    assert.deepEqual(outProfile.revisions, []);
    assert.equal(outProfile.address, null);
    assert.equal(outProfile.date_of_birth, null);
    assert.equal(outProfile.national_id_issued_at, null);
    assert.equal(outProfile.national_id_issued_place, null);
    assert.equal(outProfile.national_id, null);

    const inProfile = await serviceRpc(
      "worker_identity_get_profile",
      [PM_A.auth, PM_A.app, workerId, true],
      ["uuid", "uuid", "uuid", "boolean"],
    );
    assert.ok(inProfile.revisions.length >= 2);
    assert.equal(inProfile.address, "100 Đường Cập Nhật, Hà Nội");
    assert.equal(inProfile.date_of_birth, "1995-04-12");

    // SEC-02: lookup_by_cccd for intake operator echoes national_id while nulling out-of-scope PII
    const outLookupIntake = await serviceRpc(
      "worker_identity_lookup_by_cccd",
      [PM_B.auth, PM_B.app, cccd1],
      ["uuid", "uuid", "text"],
    );
    assert.equal(outLookupIntake.status, "EXISTING_PROFILE");
    assert.equal(outLookupIntake.national_id, cccd1);
    assert.equal(outLookupIntake.profile.national_id, cccd1);
    assert.equal(outLookupIntake.profile.address, null);
    assert.equal(outLookupIntake.profile.date_of_birth, null);
    assert.equal(outLookupIntake.profile.national_id_issued_at, null);
    assert.equal(outLookupIntake.profile.national_id_issued_place, null);

    // SEC-27: Non-intake VIEWER_B receives identical uniform NOT_FOUND for existing, reconciliation, and missing CCCDs
    const reconCccd = nextCccd();
    await seedSubmittedEntry({
      projectId: PRJ_A,
      recruiterId: REC_PM_A,
      teamId: TEAM_A,
      createdByUserId: PM_A.app,
      workerId: null,
      cccd: reconCccd,
      displayName: "Legacy Unmapped Recon",
    });
    const missingCccd = nextCccd();

    for (const testCccd of [cccd1, reconCccd, missingCccd]) {
      const res = await serviceRpc(
        "worker_identity_lookup_by_cccd",
        [VIEWER_B.auth, VIEWER_B.app, testCccd],
        ["uuid", "uuid", "text"],
      );
      assert.equal(res.status, "NOT_FOUND");
      assert.equal(res.profile, null);
      assert.equal(res.reconciliation, null);
      assert.equal(res.national_id, null);
    }
  });

  it("3. SEC-03, SEC-04, SEC-10, SEC-12 — CRM closed-cycle isolation, dispute nexus & snapshot filtering, shared-phone/stop-care/capacity & free-text isolation", async () => {
    const ZALO_EXT = "zalo_sec_oa_01";
    const chanRes = await serviceRpc(
      "crm_upsert_channel_account_v1",
      [
        CRM_ADMIN.auth, CRM_ADMIN.app, null, null, "ZALO_OA", ZALO_EXT, "Zalo OA Sec",
        "zalo_app_sec", "zalo_bot_sec", "v1:YWNjZXNzX3NlYw==:tag1", "v1:cmVmcmVzaF9zZWM=:tag1",
        "2027-01-01T00:00:00Z", "2027-06-01T00:00:00Z", null, null, true, nextKey("chan_sec"),
      ],
      [
        "uuid", "uuid", "uuid", "integer", "text", "text", "text", "text", "text",
        "text", "text", "timestamptz", "timestamptz", "text", "text", "boolean", "text",
      ],
    );
    const channelId = chanRes.channel_account_id;

    // --- SEC-03: Closed cycle C1 of Agent A cannot read live ASSIGNED cycle C2 of Agent B ---
    const phoneX = "0971112233";
    const leadX = await serviceRpc(
      "crm_create_manual_lead_v1",
      [
        CRM_AGENT_A.auth, CRM_AGENT_A.app, "Khách Sec03", phoneX, "MANUAL", null,
        PRJ_A, PARK_ID, PROVINCE_ID, null, "Lead C1 của Agent A", 1995, "MALE", true, false, nextKey("sec03_lead"),
      ],
      ["uuid", "uuid", "text", "text", "text", "uuid", "text", "uuid", "uuid", "text", "text", "integer", "text", "boolean", "boolean", "text"],
    );
    const convX = await serviceRpc(
      "crm_ingest_webhook_event_v1",
      [
        "ZALO_OA", ZALO_EXT, "zuser_sec03_x", "INBOUND_CUSTOMER", "TEXT", "z_sec03_1",
        "Tin nhắn ban đầu", "{}", "Khách Sec03", null, phoneX, null, null, null,
      ],
      ["text", "text", "text", "text", "text", "text", "text", "jsonb", "text", "text", "text", "text", "text", "timestamptz"],
    );
    assert.equal(convX.care_cycle_id, leadX.care_cycle_id);

    // Record Agent A's legitimate attempt, appointment, and outbound message while C1 is still ASSIGNED
    const { rows: [c1Ver] } = await db.query(
      "select version from public.crm_care_cycles where care_cycle_id = $1::uuid",
      [leadX.care_cycle_id],
    );
    await serviceRpc(
      "crm_record_contact_attempt_v1",
      [
        CRM_AGENT_A.auth, CRM_AGENT_A.app, leadX.care_cycle_id, c1Ver.version, "CALL", "OUTBOUND", "CONNECTED_INTERESTED", true,
        "Ghi chú riêng của Agent A", null, "CONTACTING", null, null, false, null, nextKey("sec04_att_a"),
      ],
      ["uuid", "uuid", "uuid", "integer", "text", "text", "text", "boolean", "text", "timestamptz", "text", "text", "text", "boolean", "text", "text"],
    );
    await serviceRpc(
      "crm_upsert_appointment_v1",
      [
        CRM_AGENT_A.auth, CRM_AGENT_A.app, leadX.care_cycle_id, null, null,
        "CALLBACK", "SCHEDULED", "2026-12-20T10:00:00+07:00", PRJ_A, PARK_ID, null, "Hẹn A", nextKey("sec04_appt_a"),
      ],
      ["uuid", "uuid", "uuid", "uuid", "integer", "text", "text", "timestamptz", "text", "uuid", "text", "text", "text"],
    );
    await serviceRpc(
      "crm_record_outbound_message_v1",
      [
        CRM_AGENT_A.auth, CRM_AGENT_A.app, convX.conversation_id, null, null, channelId,
        "OUTBOUND_AGENT", "TEXT", "Tin nhắn hợp lệ của Agent A", "z_sec03_a_out",
        "{}", "SENT", null, nextKey("sec03_a_msg"),
      ],
      ["uuid", "uuid", "uuid", "uuid", "uuid", "uuid", "text", "text", "text", "text", "jsonb", "text", "text", "text"],
    );

    await db.query(
      `update public.crm_care_cycles
          set queue_state = 'CLOSED', stage = 'CLOSED_NO_CONVERT', closed_at = now()
        where care_cycle_id = $1::uuid`,
      [leadX.care_cycle_id],
    );
    const { rows: [c2Row] } = await db.query(
      `insert into public.crm_care_cycles (
         contact_id, queue_state, stage, assigned_app_user_id, previous_assigned_app_user_id,
         assigned_at, latest_source_channel
       ) values ($1::uuid, 'ASSIGNED', 'CONTACTING', $2::uuid, $3::uuid, now(), 'MANUAL')
       returning care_cycle_id`,
      [leadX.contact_id, CRM_AGENT_B.app, CRM_AGENT_A.app],
    );
    await db.query(
      `update public.crm_conversations set care_cycle_id = $2::uuid where conversation_id = $1::uuid`,
      [convX.conversation_id, c2Row.care_cycle_id],
    );
    await serviceRpc(
      "crm_record_outbound_message_v1",
      [
        CRM_AGENT_B.auth, CRM_AGENT_B.app, convX.conversation_id, null, null, channelId,
        "OUTBOUND_AGENT", "TEXT", "Tin nhắn riêng của Agent B trên C2", "z_sec03_b_out",
        "{}", "SENT", null, nextKey("sec03_b_msg"),
      ],
      ["uuid", "uuid", "uuid", "uuid", "uuid", "uuid", "text", "text", "text", "text", "jsonb", "text", "text", "text"],
    );
    const { rows: [c2Ver] } = await db.query(
      "select version from public.crm_care_cycles where care_cycle_id = $1::uuid",
      [c2Row.care_cycle_id],
    );
    await serviceRpc(
      "crm_record_contact_attempt_v1",
      [
        CRM_AGENT_B.auth, CRM_AGENT_B.app, c2Row.care_cycle_id, c2Ver.version, "CALL", "OUTBOUND", "CONNECTED_INTERESTED", true,
        "Ghi chú bí mật của Agent B", null, "CONTACTING", null, null, false, null, nextKey("sec04_att_b"),
      ],
      ["uuid", "uuid", "uuid", "integer", "text", "text", "text", "boolean", "text", "timestamptz", "text", "text", "text", "boolean", "text", "text"],
    );
    await serviceRpc(
      "crm_upsert_appointment_v1",
      [
        CRM_AGENT_B.auth, CRM_AGENT_B.app, c2Row.care_cycle_id, null, null,
        "INTERVIEW", "SCHEDULED", "2026-12-21T10:00:00+07:00", PRJ_A, PARK_ID, null, "Hẹn bí mật B", nextKey("sec04_appt_b"),
      ],
      ["uuid", "uuid", "uuid", "uuid", "integer", "text", "text", "timestamptz", "text", "uuid", "text", "text", "text"],
    );
    await db.query(
      "update public.crm_appointments set handoff_phone_normalized = $2 where care_cycle_id = $1::uuid",
      [leadX.care_cycle_id, phoneX],
    );
    await db.query(
      "update public.crm_appointments set handoff_phone_normalized = '0988112233' where care_cycle_id = $1::uuid",
      [c2Row.care_cycle_id],
    );

    await expectRpcError(
      "crm_get_conversation_thread_v1",
      [CRM_AGENT_A.auth, CRM_AGENT_A.app, null, leadX.care_cycle_id, null, 60],
      ["uuid", "uuid", "uuid", "uuid", "uuid", "integer"],
      "PT403",
      /CRM_FORBIDDEN/,
    );
    await expectRpcError(
      "crm_get_conversation_thread_v1",
      [CRM_AGENT_A.auth, CRM_AGENT_A.app, convX.conversation_id, null, null, 60],
      ["uuid", "uuid", "uuid", "uuid", "uuid", "integer"],
      "PT403",
      /CRM_FORBIDDEN/,
    );
    const threadB = await serviceRpc(
      "crm_get_conversation_thread_v1",
      [CRM_AGENT_B.auth, CRM_AGENT_B.app, convX.conversation_id, null, null, 60],
      ["uuid", "uuid", "uuid", "uuid", "uuid", "integer"],
    );
    assert.equal(threadB.cycle.care_cycle_id, c2Row.care_cycle_id);
    assert.equal(threadB.phone_masked, false);

    // --- SEC-04: Reassigned cycle handover scenario (Agent A touched C_HANDOVER -> reassigned to Agent B who added private notes/phone) ---
    const phoneH = "0971112244";
    const leadH = await serviceRpc(
      "crm_create_manual_lead_v1",
      [
        CRM_AGENT_A.auth, CRM_AGENT_A.app, "Khách Sec04 Handover", phoneH, "MANUAL", null,
        PRJ_A, PARK_ID, PROVINCE_ID, null, "Lead handover ban đầu của Agent A", 1995, "MALE", true, false, nextKey("sec04_lead"),
      ],
      ["uuid", "uuid", "text", "text", "text", "uuid", "text", "uuid", "uuid", "text", "text", "integer", "text", "boolean", "boolean", "text"],
    );
    const convH = await serviceRpc(
      "crm_ingest_webhook_event_v1",
      [
        "ZALO_OA", ZALO_EXT, "zuser_sec04_h", "INBOUND_CUSTOMER", "TEXT", "z_sec04_1",
        "Hỏi việc handover", "{}", "Khách Sec04 Handover", null, phoneH, null, null, null,
      ],
      ["text", "text", "text", "text", "text", "text", "text", "jsonb", "text", "text", "text", "text", "text", "timestamptz"],
    );
    const { rows: [hVer1] } = await db.query(
      "select version from public.crm_care_cycles where care_cycle_id = $1::uuid",
      [leadH.care_cycle_id],
    );
    await serviceRpc(
      "crm_record_contact_attempt_v1",
      [
        CRM_AGENT_A.auth, CRM_AGENT_A.app, leadH.care_cycle_id, hVer1.version, "CALL", "OUTBOUND", "CONNECTED_INTERESTED", true,
        "Ghi chú riêng của Agent A", null, "CONTACTING", null, null, false, null, nextKey("sec04_h_att_a"),
      ],
      ["uuid", "uuid", "uuid", "integer", "text", "text", "text", "boolean", "text", "timestamptz", "text", "text", "text", "boolean", "text", "text"],
    );
    await serviceRpc(
      "crm_upsert_appointment_v1",
      [
        CRM_AGENT_A.auth, CRM_AGENT_A.app, leadH.care_cycle_id, null, null,
        "CALLBACK", "SCHEDULED", "2026-12-20T10:00:00+07:00", PRJ_A, PARK_ID, null, "Hẹn A", nextKey("sec04_h_appt_a"),
      ],
      ["uuid", "uuid", "uuid", "uuid", "integer", "text", "text", "timestamptz", "text", "uuid", "text", "text", "text"],
    );
    await serviceRpc(
      "crm_record_outbound_message_v1",
      [
        CRM_AGENT_A.auth, CRM_AGENT_A.app, convH.conversation_id, null, null, channelId,
        "OUTBOUND_AGENT", "TEXT", "Tin nhắn hợp lệ của Agent A", "z_sec04_a_out",
        "{}", "SENT", null, nextKey("sec04_h_msg_a"),
      ],
      ["uuid", "uuid", "uuid", "uuid", "uuid", "uuid", "text", "text", "text", "text", "jsonb", "text", "text", "text"],
    );
    // Reassign SAME care_cycle_id to Agent B; Agent B adds private notes, appointment & chat
    await db.query(
      `update public.crm_care_cycles
          set previous_assigned_app_user_id = $2::uuid,
              assigned_app_user_id = $3::uuid,
              version = version + 1
        where care_cycle_id = $1::uuid`,
      [leadH.care_cycle_id, CRM_AGENT_A.app, CRM_AGENT_B.app],
    );
    const { rows: [hVer2] } = await db.query(
      "select version from public.crm_care_cycles where care_cycle_id = $1::uuid",
      [leadH.care_cycle_id],
    );
    await serviceRpc(
      "crm_record_contact_attempt_v1",
      [
        CRM_AGENT_B.auth, CRM_AGENT_B.app, leadH.care_cycle_id, hVer2.version, "CALL", "OUTBOUND", "CONNECTED_INTERESTED", true,
        "Ghi chú bí mật của Agent B", null, "CONTACTING", null, null, false, null, nextKey("sec04_h_att_b"),
      ],
      ["uuid", "uuid", "uuid", "integer", "text", "text", "text", "boolean", "text", "timestamptz", "text", "text", "text", "boolean", "text", "text"],
    );
    await serviceRpc(
      "crm_upsert_appointment_v1",
      [
        CRM_AGENT_B.auth, CRM_AGENT_B.app, leadH.care_cycle_id, null, null,
        "INTERVIEW", "SCHEDULED", "2026-12-21T10:00:00+07:00", PRJ_A, PARK_ID, null, "Hẹn bí mật B", nextKey("sec04_h_appt_b"),
      ],
      ["uuid", "uuid", "uuid", "uuid", "integer", "text", "text", "timestamptz", "text", "uuid", "text", "text", "text"],
    );
    await serviceRpc(
      "crm_record_outbound_message_v1",
      [
        CRM_AGENT_B.auth, CRM_AGENT_B.app, convH.conversation_id, null, null, channelId,
        "OUTBOUND_AGENT", "TEXT", "Tin nhắn riêng của Agent B trên handover", "z_sec04_b_out",
        "{}", "SENT", null, nextKey("sec04_h_msg_b"),
      ],
      ["uuid", "uuid", "uuid", "uuid", "uuid", "uuid", "text", "text", "text", "text", "jsonb", "text", "text", "text"],
    );
    await db.query(
      "update public.crm_appointments set handoff_phone_normalized = $2 where care_cycle_id = $1::uuid and created_by_app_user_id = $3::uuid",
      [leadH.care_cycle_id, phoneH, CRM_AGENT_A.app],
    );
    await db.query(
      "update public.crm_appointments set handoff_phone_normalized = '0988112233' where care_cycle_id = $1::uuid and created_by_app_user_id = $2::uuid",
      [leadH.care_cycle_id, CRM_AGENT_B.app],
    );

    const wX = await serviceRpc(
      "worker_identity_create_profile",
      [
        PM_A.auth, PM_A.app,
        JSON.stringify({ national_id: nextCccd(), display_name: "Khách Sec04 Handover", phone: phoneH }),
        nextKey("sec04_wx"),
      ],
      ["uuid", "uuid", "jsonb", "text"],
    );
    const eX = await seedSubmittedEntry({
      projectId: PRJ_A,
      recruiterId: REC_AGENT_B,
      teamId: TEAM_B,
      createdByUserId: PM_A.app,
      workerId: wX.profile.worker_id,
      cccd: wX.profile.national_id,
      displayName: "Khách Sec04 Handover",
      phone: phoneH,
    });
    const wUnrel = await serviceRpc(
      "worker_identity_create_profile",
      [
        PM_B.auth, PM_B.app,
        JSON.stringify({ national_id: nextCccd(), display_name: "Người Không Liên Quan", phone: "0979998877" }),
        nextKey("sec04_wunrel"),
      ],
      ["uuid", "uuid", "jsonb", "text"],
    );
    const eUnrel = await seedSubmittedEntry({
      projectId: PRJ_B,
      recruiterId: REC_AGENT_B,
      teamId: TEAM_B,
      createdByUserId: PM_B.app,
      workerId: wUnrel.profile.worker_id,
      cccd: wUnrel.profile.national_id,
      displayName: "Người Không Liên Quan",
      phone: "0979998877",
    });

    await expectRpcError(
      "crm_create_attribution_dispute_v1",
      [
        CRM_AGENT_A.auth, CRM_AGENT_A.app, eUnrel.entryId,
        "Thử ghép cycle không khớp NLĐ để đọc dữ liệu.", leadH.care_cycle_id, nextKey("sec04_mismatch"),
      ],
      ["uuid", "uuid", "uuid", "text", "uuid", "text"],
      "PT403",
      /CRM_FORBIDDEN/,
    );
    await expectRpcError(
      "crm_create_attribution_dispute_v1",
      [
        CRM_AGENT_A.auth, CRM_AGENT_A.app, eUnrel.entryId,
        "Thử khiếu nại hồ sơ không hề có liên hệ nào.", null, nextKey("sec04_nonexus"),
      ],
      ["uuid", "uuid", "uuid", "text", "uuid", "text"],
      "PT403",
      /CRM_FORBIDDEN/,
    );

    await expectRpcError(
      "crm_create_attribution_dispute_v1",
      [
        CRM_AGENT_A.auth, CRM_AGENT_A.app, eX.entryId,
        "Thử khiếu nại khi mới ở bước hẹn phỏng vấn.", leadH.care_cycle_id, nextKey("sec04_pre_step4"),
      ],
      ["uuid", "uuid", "uuid", "text", "uuid", "text"],
      "PT409",
      /DISPUTE_REQUIRES_STEP4_HANDOFF/,
    );
    await db.query(
      `update public.crm_care_cycles
          set stage = 'PENDING_INTAKE',
              version = version + 1
        where care_cycle_id = $1::uuid`,
      [leadH.care_cycle_id],
    );

    const dispX = await serviceRpc(
      "crm_create_attribution_dispute_v1",
      [
        CRM_AGENT_A.auth, CRM_AGENT_A.app, eX.entryId,
        "Tôi từng chăm sóc ứng viên trên chu kỳ trước khi bàn giao.", leadH.care_cycle_id, nextKey("sec04_valid"),
      ],
      ["uuid", "uuid", "uuid", "text", "uuid", "text"],
    );
    const dispXJson = JSON.stringify(dispX.evidence_snapshot);
    assert.equal(dispXJson.includes("Ghi chú bí mật của Agent B"), false, "SEC-04: must strip Agent B attempt note");
    assert.equal(dispXJson.includes("Tin nhắn riêng của Agent B"), false, "SEC-04: must strip Agent B chat message");
    assert.equal(dispXJson.includes("Hẹn bí mật B"), false, "SEC-04: must strip Agent B appointment");
    assert.equal(dispXJson.includes("0988112233"), false, "SEC-04: must not leak Agent B handoff phone");
    assert.equal(dispXJson.includes(phoneH), false, "SEC-04: non-owner claimant must receive masked handoff phone");
    assert.ok(dispXJson.includes("Ghi chú riêng của Agent A"), "claimant keeps own attempt note");

    const listA = await serviceRpc(
      "crm_list_attribution_disputes_v1",
      [CRM_AGENT_A.auth, CRM_AGENT_A.app, "OPEN", 1, 20],
      ["uuid", "uuid", "text", "integer", "integer"],
    );
    const seenByA = listA.items.find((d) => d.dispute_id === dispX.dispute_id);
    assert.ok(seenByA);
    assert.equal(JSON.stringify(seenByA.evidence_snapshot).includes("Ghi chú bí mật của Agent B"), false);

    const listMgr = await serviceRpc(
      "crm_list_attribution_disputes_v1",
      [CRM_MGR.auth, CRM_MGR.app, "OPEN", 1, 20],
      ["uuid", "uuid", "text", "integer", "integer"],
    );
    const seenByMgr = listMgr.items.find((d) => d.dispute_id === dispX.dispute_id);
    assert.ok(seenByMgr);
    const mgrEvJson = JSON.stringify(seenByMgr.evidence_snapshot);
    assert.ok(mgrEvJson.includes("Ghi chú bí mật của Agent B"), "Manager must retain full dispute evidence");
    assert.ok(mgrEvJson.includes("0988112233"), "Manager must see full handoff phone");

    // --- SEC-12: Unverified free-text phone matching active ASSIGNED contact stays isolated ---
    const hijackAttempt = await serviceRpc(
      "crm_ingest_webhook_event_v1",
      [
        "ZALO_OA", ZALO_EXT, "zuser_attacker_sec12", "INBOUND_CUSTOMER", "TEXT", "z_sec12_hijack",
        `Alo em gửi số ${phoneX} nhé`, "{}", "Kẻ Giả Mạo", null, null, null, null, null,
      ],
      ["text", "text", "text", "text", "text", "text", "text", "jsonb", "text", "text", "text", "text", "text", "timestamptz"],
    );
    assert.equal(hijackAttempt.merged_contact, false, "SEC-12: unverified free-text phone must NOT merge/hijack");
    assert.equal(hijackAttempt.phone_captured, false);
    assert.notEqual(hijackAttempt.contact_id, leadX.contact_id);
    const { rows: [attConvRow] } = await db.query(
      "select needs_human_attention from public.crm_conversations where conversation_id = $1::uuid",
      [hijackAttempt.conversation_id],
    );
    assert.equal(attConvRow.needs_human_attention, true, "SEC-12: isolated collision must flag needs_human_attention");

    // --- SEC-10: Shared phone cross-contact, do_not_contact / Stop-Care reopen, and open-lead capacity cap ---
    await serviceRpc(
      "crm_assign_or_claim_conversation_v1",
      [CRM_MGR.auth, CRM_MGR.app, "ASSIGN", hijackAttempt.conversation_id, CRM_AGENT_B.app, null, nextKey("sec10_asg")],
      ["uuid", "uuid", "text", "uuid", "uuid", "text", "text"],
    );

    await expectRpcError(
      "crm_attach_phone_to_social_contact_v1",
      [CRM_AGENT_B.auth, CRM_AGENT_B.app, hijackAttempt.conversation_id, phoneX, true, nextKey("sec10_sh_deny")],
      ["uuid", "uuid", "uuid", "text", "boolean", "text"],
      "PT403",
    );

    const dncPhone = "0972223344";
    const dncLead = await serviceRpc(
      "crm_create_manual_lead_v1",
      [
        CRM_MGR.auth, CRM_MGR.app, "Khách DNC", dncPhone, "MANUAL", null,
        PRJ_A, PARK_ID, PROVINCE_ID, null, "DNC", 1994, "FEMALE", false, false, nextKey("sec10_dnc_lead"),
      ],
      ["uuid", "uuid", "text", "text", "text", "uuid", "text", "uuid", "uuid", "text", "text", "integer", "text", "boolean", "boolean", "text"],
    );
    await db.query("update public.crm_contacts set do_not_contact = true where contact_id = $1::uuid", [dncLead.contact_id]);
    await expectRpcError(
      "crm_attach_phone_to_social_contact_v1",
      [CRM_AGENT_B.auth, CRM_AGENT_B.app, hijackAttempt.conversation_id, dncPhone, false, nextKey("sec10_dnc_deny")],
      ["uuid", "uuid", "uuid", "text", "boolean", "text"],
      "PT403",
    );

    const stopPhone = "0973334455";
    const stopLead = await serviceRpc(
      "crm_create_manual_lead_v1",
      [
        CRM_MGR.auth, CRM_MGR.app, "Khách StopCare", stopPhone, "MANUAL", null,
        PRJ_A, PARK_ID, PROVINCE_ID, null, "StopCare", 1994, "FEMALE", false, false, nextKey("sec10_stop_lead"),
      ],
      ["uuid", "uuid", "text", "text", "text", "uuid", "text", "uuid", "uuid", "text", "text", "integer", "text", "boolean", "boolean", "text"],
    );
    await db.query(
      `update public.crm_care_cycles
          set queue_state = 'CLOSED', stage = 'CLOSED_NO_CONVERT', closed_at = now(), archived_to_stop_care = true
        where care_cycle_id = $1::uuid`,
      [stopLead.care_cycle_id],
    );
    await expectRpcError(
      "crm_attach_phone_to_social_contact_v1",
      [CRM_AGENT_B.auth, CRM_AGENT_B.app, hijackAttempt.conversation_id, stopPhone, false, nextKey("sec10_stop_deny")],
      ["uuid", "uuid", "uuid", "text", "boolean", "text"],
      "PT403",
    );

    const queuedPhone = "0974445566";
    await serviceRpc(
      "crm_create_manual_lead_v1",
      [
        CRM_MGR.auth, CRM_MGR.app, "Khách Queued Cap", queuedPhone, "MANUAL", null,
        PRJ_A, PARK_ID, PROVINCE_ID, null, "Cap test", 1996, "MALE", false, false, nextKey("sec10_cap_lead"),
      ],
      ["uuid", "uuid", "text", "text", "text", "uuid", "text", "uuid", "uuid", "text", "text", "integer", "text", "boolean", "boolean", "text"],
    );
    await db.query(
      `insert into public.crm_agent_dispatch_weights (app_user_id, allocation_weight, auto_dispatch_enabled, max_open_assigned)
       values ($1::uuid, 1.00, true, 1)
       on conflict (app_user_id) do update set max_open_assigned = 1, auto_dispatch_enabled = true`,
      [CRM_AGENT_B.app],
    );
    const capConv = await serviceRpc(
      "crm_ingest_webhook_event_v1",
      [
        "ZALO_OA", ZALO_EXT, "zuser_cap_sec10", "INBOUND_CUSTOMER", "TEXT", "z_sec10_cap",
        "Hỏi việc capacity", "{}", "Khách Cap", null, null, null, null, null,
      ],
      ["text", "text", "text", "text", "text", "text", "text", "jsonb", "text", "text", "text", "text", "text", "timestamptz"],
    );
    await serviceRpc(
      "crm_assign_or_claim_conversation_v1",
      [CRM_MGR.auth, CRM_MGR.app, "ASSIGN", capConv.conversation_id, CRM_AGENT_B.app, null, nextKey("sec10_cap_asg")],
      ["uuid", "uuid", "text", "uuid", "uuid", "text", "text"],
    );
    await expectRpcError(
      "crm_attach_phone_to_social_contact_v1",
      [CRM_AGENT_B.auth, CRM_AGENT_B.app, capConv.conversation_id, queuedPhone, false, nextKey("sec10_cap_deny")],
      ["uuid", "uuid", "uuid", "text", "boolean", "text"],
      "PT409",
      /CRM_AGENT_CAPACITY_REACHED/,
    );
  });

  it("4. SEC-05, SEC-14, SEC-15, SEC-16, SEC-28 — Project Hub 360 media defaults, duplicate title block, assert_manage_media, workforce stats, public lifecycle & timeline redaction", async () => {
    const adminAssert = await serviceRpc(
      "project_hub_assert_manage_media_v1",
      [ADMIN.auth, ADMIN.app, PRJ_A],
      ["uuid", "uuid", "text"],
    );
    assert.deepEqual(adminAssert, { project_id: PRJ_A, can_manage_media: true });

    const pmAssert = await serviceRpc(
      "project_hub_assert_manage_media_v1",
      [PM_A.auth, PM_A.app, PRJ_A],
      ["uuid", "uuid", "text"],
    );
    assert.deepEqual(pmAssert, { project_id: PRJ_A, can_manage_media: true });

    const tlAssert = await serviceRpc(
      "project_hub_assert_manage_media_v1",
      [TL_A.auth, TL_A.app, PRJ_A],
      ["uuid", "uuid", "text"],
    );
    assert.deepEqual(tlAssert, { project_id: PRJ_A, can_manage_media: true });

    await expectRpcError(
      "project_hub_assert_manage_media_v1",
      [PLAIN_EMP.auth, PLAIN_EMP.app, PRJ_A],
      ["uuid", "uuid", "text"],
      "PT403",
      /PROJECT_MEDIA_DENIED/,
    );
    await expectRpcError(
      "project_hub_assert_manage_media_v1",
      [ADMIN.auth, ADMIN.app, "prj_nonexistent_sec15"],
      ["uuid", "uuid", "text"],
      "P0002",
      /PROJECT_NOT_FOUND/,
    );

    const defaultAlbum = await serviceRpc(
      "project_hub_create_media_album_v1",
      [PM_A.auth, PM_A.app, PRJ_A, "Album Mặc Định Nội Bộ"],
      ["uuid", "uuid", "text", "text"],
    );
    assert.equal(defaultAlbum.is_public, false, "SEC-16: default album must be private");

    const pubAlbum = await serviceRpc(
      "project_hub_create_media_album_v1",
      [PM_A.auth, PM_A.app, PRJ_A, "Nhà xưởng", "Ảnh nhà xưởng công khai", true, 1],
      ["uuid", "uuid", "text", "text", "text", "boolean", "integer"],
    );
    assert.equal(pubAlbum.is_public, true);

    const pubPhotoId = nextUuid();
    await serviceRpc(
      "project_hub_register_media_photo_v1",
      [
        PM_A.auth, PM_A.app, PRJ_A, pubPhotoId, pubAlbum.album_id, null, null,
        `preview/project-media/${PRJ_A}/${pubPhotoId}.webp`, "image/webp", 12000, 800, 600, "a".repeat(64), "Ảnh public", true,
      ],
      ["uuid", "uuid", "text", "uuid", "uuid", "text", "boolean", "text", "text", "integer", "integer", "integer", "text", "text", "boolean"],
    );

    const leakPhotoId = nextUuid();
    await expectRpcError(
      "project_hub_register_media_photo_v1",
      [
        PM_A.auth, PM_A.app, PRJ_A, leakPhotoId, null, "  nhà XƯỞNG  ", false,
        `preview/project-media/${PRJ_A}/${leakPhotoId}.webp`, "image/webp", 15000, 800, 600, "b".repeat(64), "Ảnh mật", false,
      ],
      ["uuid", "uuid", "text", "uuid", "uuid", "text", "boolean", "text", "text", "integer", "integer", "integer", "text", "text", "boolean"],
      "PT409",
      /PROJECT_MEDIA_ALBUM_TITLE_EXISTS/,
    );
    const { rows: [pubCount] } = await db.query(
      "select count(*)::int as cnt from public.project_media_photos where album_id = $1::uuid and deleted_at is null",
      [pubAlbum.album_id],
    );
    assert.equal(pubCount.cnt, 1, "SEC-05: 0 private photos leaked into public album");

    const quickPrivPhotoId = nextUuid();
    const quickPriv = await serviceRpc(
      "project_hub_register_media_photo_v1",
      [
        PM_A.auth, PM_A.app, PRJ_A, quickPrivPhotoId, null, "Album Nhanh Mặc Định", null,
        `preview/project-media/${PRJ_A}/${quickPrivPhotoId}.webp`, "image/webp", 11000, 800, 600, "c".repeat(64), null, false,
      ],
      ["uuid", "uuid", "text", "uuid", "uuid", "text", "boolean", "text", "text", "integer", "integer", "integer", "text", "text", "boolean"],
    );
    assert.equal(quickPriv.album.is_public, false, "SEC-16: register quick album must default is_public=false");

    const listPlain = await serviceRpc(
      "project_hub_list_projects_v1",
      [PLAIN_EMP.auth, PLAIN_EMP.app, PRJ_A, "ALL", null, null, null, null, null, false, false, 20, 0],
      ["uuid", "uuid", "text", "text", "text", "uuid", "uuid", "uuid", "uuid", "boolean", "boolean", "integer", "integer"],
    );
    const prjPlain = listPlain.items.find((p) => p.project_id === PRJ_A);
    assert.ok(prjPlain);
    assert.equal(prjPlain.active_on_worker_count, null, "SEC-14: unauthorized employee must get active_on_worker_count=null");

    const listPm = await serviceRpc(
      "project_hub_list_projects_v1",
      [PM_A.auth, PM_A.app, PRJ_A, "ALL", null, null, null, null, null, false, false, 20, 0],
      ["uuid", "uuid", "text", "text", "text", "uuid", "uuid", "uuid", "uuid", "boolean", "boolean", "integer", "integer"],
    );
    const prjPm = listPm.items.find((p) => p.project_id === PRJ_A);
    assert.ok(prjPm && typeof prjPm.active_on_worker_count === "number");

    // SEC-15: Create published recruitment post for PRJ_A via real RPC (PM_A is assigned manager of PRJ_A)
    const { rows: [ltRow] } = await db.query(
      "select labor_type_key from public.direct_entry_labor_types where active = true order by labor_type_key asc limit 1",
    );
    await serviceRpc(
      "recruitment_post_create",
      [
        PM_A.auth,
        PM_A.app,
        JSON.stringify({
          project_id: PRJ_A,
          industrial_park_id: PARK_ID,
          general: {
            customer_name: "Khách Hàng Sec Alpha",
            investment_origin: "Nhật Bản",
            manufacturing_industry: "Điện tử",
            job_description: "Lắp ráp linh kiện phòng sạch",
            environment_types: ["CLEAN_ROOM"],
            work_postures: ["SITTING"],
            shift_pattern: "TWO_SHIFTS",
            shift_details: "Ca ngày 08h-20h / Ca đêm 20h-08h",
            manager_name: "PM Alpha",
            manager_phone: "0911222333",
            labor_type_keys: [ltRow.labor_type_key],
            supply_schedule_text: "Đón cổng lúc 07h30 hàng ngày",
            expected_headcount: 50,
          },
          candidate: {
            age_min: 18,
            age_max: 42,
            gender_requirement: "ANY",
            education_requirement: "SECONDARY",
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
            attendance_bonus_conditions: "Không nghỉ phép",
            living_allowance_vnd: "800000",
            living_allowance_conditions: "Nhà ở + đi lại",
            seniority_allowance_vnd: null,
            seniority_allowance_conditions: null,
            eyesight_allowance_vnd: null,
            eyesight_allowance_conditions: null,
            other_allowance_text: null,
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
    const { rows: [briefRow] } = await db.query(
      `select s.alias_slug
         from public.recruitment_project_briefs b
         join public.recruitment_project_brief_slug_aliases s
           on s.brief_id = b.brief_id and s.is_canonical = true
        where b.project_id = $1
        limit 1`,
      [PRJ_A],
    );
    const slugA = briefRow.alias_slug;
    assert.ok(slugA);

    const mediaActive = await serviceRpc("public_jobs_get_project_media_by_slug_v1", [slugA], ["text"]);
    assert.ok(mediaActive && mediaActive.albums.length === 1);
    const photoMetaActive = await serviceRpc("public_jobs_get_public_photo_meta_v1", [pubPhotoId], ["uuid"]);
    assert.ok(photoMetaActive && photoMetaActive.photo_id === pubPhotoId);

    // Pause PRJ_A -> both public RPCs MUST return null!
    await db.query(
      "update public.direct_entry_projects set lifecycle_status = 'PAUSED', active = false where project_id = $1",
      [PRJ_A],
    );
    assert.equal(await serviceRpc("public_jobs_get_project_media_by_slug_v1", [slugA], ["text"]), null);
    assert.equal(await serviceRpc("public_jobs_get_public_photo_meta_v1", [pubPhotoId], ["uuid"]), null);

    // SEC-28: TL on PAUSED project loses can_manage_media; still holds media on PREPARING project
    await expectRpcError(
      "project_hub_assert_manage_media_v1",
      [TL_A.auth, TL_A.app, PRJ_A],
      ["uuid", "uuid", "text"],
      "PT403",
      /PROJECT_MEDIA_DENIED/,
    );
    const tlPrepAssert = await serviceRpc(
      "project_hub_assert_manage_media_v1",
      [TL_A.auth, TL_A.app, PRJ_PREP],
      ["uuid", "uuid", "text"],
    );
    assert.deepEqual(tlPrepAssert, { project_id: PRJ_PREP, can_manage_media: true });

    // Restore PRJ_A to ACTIVE, then revoke TL_A's project_team_scopes row (is_current=false) -> TL_A loses media permission
    await db.query(
      "update public.direct_entry_projects set lifecycle_status = 'ACTIVE', active = true where project_id = $1",
      [PRJ_A],
    );
    const revokeScopeReasonId = nextUuid();
    await db.query(
      `insert into public.direct_entry_restricted_reasons (reason_id, actor_user_id, reason_text)
       values ($1::uuid, $2::uuid, 'Revoke team scope SEC-28 test')`,
      [revokeScopeReasonId, ADMIN.app],
    );
    await db.query(
      `update public.direct_entry_project_team_scopes
          set is_current = false,
              valid_to = current_date,
              revoked_at = now(),
              revoked_by_user_id = $3::uuid,
              revoke_reason_id = $4::uuid,
              version = version + 1
        where project_id = $1 and team_id = $2::uuid and is_current = true`,
      [PRJ_A, TEAM_A, ADMIN.app, revokeScopeReasonId],
    );
    await expectRpcError(
      "project_hub_assert_manage_media_v1",
      [TL_A.auth, TL_A.app, PRJ_A],
      ["uuid", "uuid", "text"],
      "PT403",
      /PROJECT_MEDIA_DENIED/,
    );

    // SEC-28: project_hub_list_timeline_v1 redacts reason & before/after snapshots for plain employee, preserves for Admin
    const privReasonId = nextUuid();
    await db.query(
      `insert into public.direct_entry_restricted_reasons (reason_id, actor_user_id, reason_text)
       values ($1::uuid, $2::uuid, 'Lý do quản trị nội bộ mật')`,
      [privReasonId, ADMIN.app],
    );
    await db.query(
      `insert into public.direct_entry_project_revisions (
         project_id, version, actor_user_id, reason_id, before_snapshot, after_snapshot
       ) values (
         $1, 99, $2::uuid, $3::uuid,
         '{"secret_before":"old_val"}'::jsonb, '{"secret_after":"new_val"}'::jsonb
       )`,
      [PRJ_A, ADMIN.app, privReasonId],
    );
    const tlPlain = await serviceRpc(
      "project_hub_list_timeline_v1",
      [PLAIN_EMP.auth, PLAIN_EMP.app, PRJ_A, 30, 0],
      ["uuid", "uuid", "text", "integer", "integer"],
    );
    const tlPlainJson = JSON.stringify(tlPlain.items);
    assert.equal(tlPlainJson.includes("Lý do quản trị nội bộ mật"), false, "SEC-28: plain employee must not see restricted reason");
    assert.equal(tlPlainJson.includes("secret_before"), false, "SEC-28: plain employee must not see before_snapshot");
    assert.equal(tlPlainJson.includes("secret_after"), false, "SEC-28: plain employee must not see after_snapshot");

    const tlAdmin = await serviceRpc(
      "project_hub_list_timeline_v1",
      [ADMIN.auth, ADMIN.app, PRJ_A, 30, 0],
      ["uuid", "uuid", "text", "integer", "integer"],
    );
    const tlAdminJson = JSON.stringify(tlAdmin.items);
    assert.ok(tlAdminJson.includes("Lý do quản trị nội bộ mật"), "Admin sees timeline reason");
    assert.ok(tlAdminJson.includes("secret_before"), "Admin sees before_snapshot");
  });

  it("5. SEC-07, SEC-19 — Partner, Worker & Internal session revocation alignment", async () => {
    const t1 = "2026-12-10T01:00:00Z";
    const t2OldSession = "2026-12-10T02:00:00Z";
    const t3Revoke = "2026-12-10T03:00:00Z";
    const t4FreshSession = "2026-12-10T04:00:00Z";

    // Partner account (row auto-provisioned as UNPROVISIONED by vendors trigger -> activate it)
    const partnerUser = await seedAppUser({
      displayName: "Partner Sec07",
      email: "partner.sec07@example.test",
    });
    await db.query(
      `update public.partner_accounts
          set app_user_id = $2::uuid,
              username = 'vnd_sec_alpha',
              account_state = 'ACTIVE',
              activated_at = $3::timestamptz
        where vendor_id = $1`,
      [VND_A, partnerUser.app, t1],
    );
    const pSessOld = nextUuid();
    const pSessFresh = nextUuid();
    await db.query(
      `insert into auth.sessions (id, user_id, created_at) values
         ($1::uuid, $3::uuid, $4::timestamptz),
         ($2::uuid, $3::uuid, $5::timestamptz)`,
      [pSessOld, pSessFresh, partnerUser.auth, t2OldSession, t4FreshSession],
    );

    const pBefore = await serviceRpc("partner_account_verify_session", [partnerUser.auth, pSessOld], ["uuid", "uuid"]);
    assert.equal(pBefore.ok, true);

    await db.query(
      "update public.direct_entry_app_users set session_revoked_before = $2::timestamptz where app_user_id = $1::uuid",
      [partnerUser.app, t3Revoke],
    );
    const pAfterOld = await serviceRpc("partner_account_verify_session", [partnerUser.auth, pSessOld], ["uuid", "uuid"]);
    assert.equal(pAfterOld.ok, false);
    assert.equal(pAfterOld.reason, "UNAUTHENTICATED");
    const pAfterFresh = await serviceRpc("partner_account_verify_session", [partnerUser.auth, pSessFresh], ["uuid", "uuid"]);
    assert.equal(pAfterFresh.ok, true);

    // Worker account + old & fresh auth.sessions
    const workerUser = await seedAppUser({
      displayName: "Worker Sec19",
      email: "worker.sec19@example.test",
    });
    const wCccd = nextCccd();
    await db.query(
      `insert into public.worker_accounts (
         cccd_normalized, cccd_last4, internal_login_code, app_user_id,
         display_name, account_state, activated_at, session_revoked_before, must_change_password
       ) values ($1, right($1, 4), $2, $3::uuid, 'Worker Portal Sec19', 'ACTIVE', $4::timestamptz, $4::timestamptz, false)`,
      [wCccd, `nld_${sha256(wCccd).slice(0, 32)}`, workerUser.app, t1],
    );
    const wSessOld = nextUuid();
    const wSessFresh = nextUuid();
    await db.query(
      `insert into auth.sessions (id, user_id, created_at) values
         ($1::uuid, $3::uuid, $4::timestamptz),
         ($2::uuid, $3::uuid, $5::timestamptz)`,
      [wSessOld, wSessFresh, workerUser.auth, t2OldSession, t4FreshSession],
    );

    const wBefore = await serviceRpc("worker_account_verify_session", [workerUser.auth, wSessOld], ["uuid", "uuid"]);
    assert.equal(wBefore.ok, true);

    await db.query(
      "update public.direct_entry_app_users set session_revoked_before = $2::timestamptz where app_user_id = $1::uuid",
      [workerUser.app, t3Revoke],
    );
    const wAfterOld = await serviceRpc("worker_account_verify_session", [workerUser.auth, wSessOld], ["uuid", "uuid"]);
    assert.equal(wAfterOld.ok, false);
    assert.equal(wAfterOld.reason, "UNAUTHENTICATED");
    const wAfterFresh = await serviceRpc("worker_account_verify_session", [workerUser.auth, wSessFresh], ["uuid", "uuid"]);
    assert.equal(wAfterFresh.ok, true);

    // SEC-19: Disabling internal user via direct_entry_disable_app_user stamps session_revoked_before (persists across re-enable)
    const staffTarget = await seedAppUser({
      displayName: "Staff Disable Target",
      email: "staff.disable@example.test",
    });
    const { rows: [beforeDisable] } = await db.query(
      "select version, session_revoked_before from public.direct_entry_app_users where app_user_id = $1::uuid",
      [staffTarget.app],
    );
    assert.equal(beforeDisable.session_revoked_before, null);

    await serviceRpc(
      "direct_entry_disable_app_user",
      [ADMIN.auth, ADMIN.app, staffTarget.app, beforeDisable.version, "Thu hồi tài khoản kiểm thử SEC-19", nextKey("sec19_dis")],
      ["uuid", "uuid", "uuid", "integer", "text", "text"],
    );
    const { rows: [afterDisable] } = await db.query(
      "select enabled, version, session_revoked_before from public.direct_entry_app_users where app_user_id = $1::uuid",
      [staffTarget.app],
    );
    assert.equal(afterDisable.enabled, false);
    assert.ok(afterDisable.session_revoked_before !== null, "SEC-19: disable must stamp session_revoked_before");

    await serviceRpc(
      "direct_entry_enable_app_user",
      [ADMIN.auth, ADMIN.app, staffTarget.app, afterDisable.version, "Mở lại tài khoản kiểm thử SEC-19", nextKey("sec19_en")],
      ["uuid", "uuid", "uuid", "integer", "text", "text"],
    );
    const { rows: [afterReenable] } = await db.query(
      "select enabled, session_revoked_before from public.direct_entry_app_users where app_user_id = $1::uuid",
      [staffTarget.app],
    );
    assert.equal(afterReenable.enabled, true);
    assert.equal(
      new Date(afterReenable.session_revoked_before).getTime(),
      new Date(afterDisable.session_revoked_before).getTime(),
      "SEC-19: re-enabling must NOT clear session_revoked_before",
    );
  });

  it("6. SEC-09 — Legacy direct_entry_lookup_worker_episodes enforces episode scope, SUBMITTED state & non-void", async () => {
    const cccd = nextCccd();
    const epA = await seedSubmittedEntry({
      projectId: PRJ_A,
      recruiterId: REC_PM_A,
      teamId: TEAM_A,
      createdByUserId: PM_A.app,
      cccd,
      displayName: "Worker Sec09",
      firstWorkDate: "2026-10-01",
      employmentStatus: "OFF",
    });
    const epB = await seedSubmittedEntry({
      projectId: PRJ_B,
      recruiterId: REC_PM_B,
      teamId: TEAM_B,
      createdByUserId: PM_B.app,
      cccd,
      displayName: "Worker Sec09",
      firstWorkDate: "2026-10-15",
      employmentStatus: "OFF",
    });
    await seedSubmittedEntry({
      projectId: PRJ_A,
      recruiterId: REC_PM_A,
      teamId: TEAM_A,
      createdByUserId: PM_A.app,
      cccd,
      displayName: "Worker Sec09",
      firstWorkDate: "2026-11-01",
      voided: true,
      employmentStatus: null,
    });
    await seedSubmittedEntry({
      projectId: PRJ_A,
      recruiterId: REC_PM_A,
      teamId: TEAM_A,
      createdByUserId: ADMIN.app,
      cccd,
      displayName: "Worker Sec09",
      firstWorkDate: "2026-11-10",
      submissionState: "DRAFT",
      employmentStatus: null,
    });

    const resPmA = await serviceRpc(
      "direct_entry_lookup_worker_episodes",
      [PM_A.auth, PM_A.app, PRJ_A, null, cccd, 20, 0],
      ["uuid", "uuid", "text", "text", "text", "integer", "integer"],
    );
    assert.equal(resPmA.workers.length, 1);
    assert.equal(resPmA.workers[0].episode_count, 1, "SEC-09: PM_A must see ONLY PRJ_A non-void SUBMITTED episode");
    assert.deepEqual(resPmA.workers[0].episodes.map((e) => e.entry_id), [epA.entryId]);

    const resAdmin = await serviceRpc(
      "direct_entry_lookup_worker_episodes",
      [ADMIN.auth, ADMIN.app, PRJ_A, null, cccd, 20, 0],
      ["uuid", "uuid", "text", "text", "text", "integer", "integer"],
    );
    assert.equal(resAdmin.workers.length, 1);
    assert.equal(resAdmin.workers[0].episode_count, 2, "SEC-09: ADMIN sees both SUBMITTED non-void episodes, excluding voided & DRAFT");
    assert.deepEqual(
      resAdmin.workers[0].episodes.map((e) => e.entry_id).sort(),
      [epA.entryId, epB.entryId].sort(),
    );
  });

  it("7. SEC-13, SEC-21 — Vendor Finance shared-advance scoping & 10,000-row export caps", async () => {
    const kPer = nextUuid();
    await serviceRpc(
      "finance_create_accounting_period",
      [ADMIN.auth, ADMIN.app, "2026-12-SEC", "Kỳ 12/2026 Sec", "2026-12-01", "2026-12-31", kPer, sha256(kPer)],
      ["uuid", "uuid", "text", "text", "date", "date", "uuid", "text"],
    );
    await db.query("begin; set local vendor_finance.admin_write_marker = 'on'");
    await db.query(
      `insert into public.vendor_finance_project_vendors (
         project_id, vendor_id, active, version, created_by_user_id, updated_by_user_id, reason
       ) values
         ($1, $3, true, 1, $5::uuid, $5::uuid, 'Link VND_A to PRJ_A'),
         ($2, $4, true, 1, $5::uuid, $5::uuid, 'Link VND_B to PRJ_B')`,
      [PRJ_A, PRJ_B, VND_A, VND_B, ADMIN.app],
    );
    await db.query("commit");
    // Record an initial debt entry on VND_A/PRJ_A (as ACCT_SCOPED) and VND_B/PRJ_B (via marker before deactivating VND_B)
    // so both partners have active books in book_metrics_enriched.
    const recAKey = nextUuid();
    await serviceRpc(
      "vendor_finance_record_entry",
      [
        ACCT_SCOPED.auth, ACCT_SCOPED.app, VND_A, PRJ_A, "SEASONAL", "DEBT_RECORDED",
        "200000", "2026-12-06", "Debt VND_A", recAKey, sha256(recAKey), "VENDOR", VND_A, null, null,
      ],
      ["uuid", "uuid", "text", "text", "text", "text", "text", "date", "text", "uuid", "text", "text", "text", "date", "text"],
    );
    // Temporarily activate VND_B while funding shared advance & seeding its PRJ_B entry,
    // then deactivate VND_B to test inactive unrelated vendor gate.
    await db.query("update public.vendors set active = true where vendor_id = $1", [VND_B]);
    await db.query("begin; set local vendor_finance.entry_write_marker = 'on'");
    try {
      await db.query(
        `insert into public.vendor_finance_entries (
           partner_kind, vendor_id, vendor_sequence, ledger_scope, project_id, project_display_name_snapshot,
           responsible_accountant_user_id, responsible_accountant_display_name_snapshot, contract_type,
           entry_type, amount_minor, balance_delta_minor, balance_before_minor, balance_after_minor,
           effective_date, reason, document_no, vendor_display_name_snapshot, tax_type_snapshot,
           created_by_user_id, created_by_display_name_snapshot, idempotency_key, request_fingerprint
         ) values (
           'VENDOR', $1, 1, 'PROJECT_ACCOUNTANT', $2, 'Dự án Sec Beta',
           $3::uuid, 'Admin Sec', 'SEASONAL',
           'DEBT_RECORDED', 300000, 300000, 0, 300000,
           '2026-12-06', 'Debt VND_B', 'VFIN-2026-900001', 'Vendor Sec Beta', 'VAT',
           $3::uuid, 'Admin Sec', gen_random_uuid(), $4
         )`,
        [VND_B, PRJ_B, ADMIN.app, sha256("debt_vnd_b_sec13")],
      );
      await db.query("commit");
    } catch (err) {
      await db.query("rollback").catch(() => {});
      throw err;
    }

    // Fund shared advances for VND_A (1,000,000) and VND_B (5,000,000) via real RPC as CASH_HOLDER
    const fundAKey = nextUuid();
    await serviceRpc(
      "vendor_finance_fund_shared_advance",
      [CASH_HOLDER.auth, CASH_HOLDER.app, null, "1000000", "2026-12-05", "Fund VND_A", fundAKey, sha256(fundAKey), "VENDOR", VND_A],
      ["uuid", "uuid", "text", "text", "date", "text", "uuid", "text", "text", "text"],
    );
    const fundBKey = nextUuid();
    await serviceRpc(
      "vendor_finance_fund_shared_advance",
      [CASH_HOLDER.auth, CASH_HOLDER.app, null, "5000000", "2026-12-05", "Fund VND_B", fundBKey, sha256(fundBKey), "VENDOR", VND_B],
      ["uuid", "uuid", "text", "text", "date", "text", "uuid", "text", "text", "text"],
    );
    await db.query("update public.vendors set active = false where vendor_id = $1", [VND_B]);

    // SEC-13: PROJECT_SCOPED accountant ACCT_SCOPED (PRJ_A only) must NOT see VND_B in monthly report shared advances
    const scopedReport = await serviceRpc(
      "vendor_finance_get_monthly_report",
      [ACCT_SCOPED.auth, ACCT_SCOPED.app, "2026-12", null, null, null, "all", "ALL", null, "all", null, null, null, "partner"],
      ["uuid", "uuid", "text", "text", "uuid", "text", "text", "text", "text", "text", "uuid", "date", "date", "text"],
    );
    const scopedSharedIds = (scopedReport.shared_advance_rows ?? []).map((r) => r.partner_id ?? r.vendor_id);
    assert.equal(scopedSharedIds.includes(VND_B), false, "SEC-13: PROJECT_SCOPED must not leak VND_B shared advance");
    assert.equal(Number(scopedReport.totals.shared_advance_closing_minor), 1000000);

    // SEC-13: Admin filtering by p_project_id = PRJ_A also scopes shared advances to PRJ_A's partner (VND_A)
    const filteredAdminReport = await serviceRpc(
      "vendor_finance_get_monthly_report",
      [ADMIN.auth, ADMIN.app, "2026-12", PRJ_A, null, null, "all", "ALL", null, "all", null, null, null, "partner"],
      ["uuid", "uuid", "text", "text", "uuid", "text", "text", "text", "text", "text", "uuid", "date", "date", "text"],
    );
    const filteredSharedIds = (filteredAdminReport.shared_advance_rows ?? []).map((r) => r.partner_id ?? r.vendor_id);
    assert.equal(filteredSharedIds.includes(VND_B), false, "SEC-13: project-filtered monthly report must exclude VND_B");
    assert.equal(Number(filteredAdminReport.totals.shared_advance_closing_minor), 1000000);

    // SEC-13: vendor_finance_list_shared_advance_movements denies PROJECT_SCOPED on inactive unrelated VND_B (42501), allows VND_A
    await expectRpcError(
      "vendor_finance_list_shared_advance_movements",
      [ACCT_SCOPED.auth, ACCT_SCOPED.app, VND_B, null, null, 25, "VENDOR", VND_B],
      ["uuid", "uuid", "text", "bigint", "text", "integer", "text", "text"],
      "42501",
    );
    const allowedMov = await serviceRpc(
      "vendor_finance_list_shared_advance_movements",
      [ACCT_SCOPED.auth, ACCT_SCOPED.app, VND_A, null, null, 25, "VENDOR", VND_A],
      ["uuid", "uuid", "text", "bigint", "text", "integer", "text", "text"],
    );
    assert.ok(allowedMov.movements.length >= 1);

    // SEC-21: 10,000-row cap verification for direct_entry_offboarding_report_export
    await db.query("begin");
    try {
      await db.query("set local session_replication_role = 'replica'");
      const bulkSubId = nextUuid();
      const bulkReasonId = nextUuid();
      await db.query(
        `insert into public.direct_entry_submissions (submission_id, created_by_user_id, state, submitted_at, version)
         values ($1::uuid, $2::uuid, 'SUBMITTED', now(), 2)`,
        [bulkSubId, ADMIN.app],
      );
      await db.query(
        `insert into public.direct_entry_restricted_reasons (reason_id, actor_user_id, reason_text)
         values ($1::uuid, $2::uuid, 'bulk offboard cap test')`,
        [bulkReasonId, ADMIN.app],
      );
      await db.query(
        `with gen as (
           select g, gen_random_uuid() as cid, gen_random_uuid() as eid
             from generate_series(1, 10005) as g
         ),
         ins_c as (
           insert into public.direct_entry_candidates (candidate_id)
           select cid from gen
         ),
         ins_e as (
           insert into public.direct_entries (
             entry_id, submission_id, candidate_id, created_by_user_id, project_id,
             first_work_date, employee_code, worker_details, recruiter_id, team_id,
             provider_type, labor_type, intake_confirmation_status, intake_confirmed_at
           )
           select eid, $1::uuid, cid, $2::uuid, $3,
                  '2026-11-01'::date, 'hrp-2026-' || lpad((600000 + g)::text, 6, '0'),
                  jsonb_build_object(
                    'display_name', 'Cap Worker ' || g::text,
                    'date_of_birth', jsonb_build_object('state', 'provided', 'value', '1995-01-01'),
                    'national_id', jsonb_build_object('state', 'provided', 'value', '0361' || lpad(g::text, 8, '0')),
                    'address', jsonb_build_object('state', 'provided', 'value', 'HN'),
                    'phone', jsonb_build_object('state', 'provided', 'value', '0901000001')
                  ),
                  $4::uuid, $5::uuid, 'hrp', 'TEMPORARY', 'CONFIRMED', now()
             from gen
           returning entry_id
         ),
         ins_on as (
           insert into public.direct_entry_employment_status_events (
             entry_id, status, effective_date, version, actor_user_id, reason_id
           )
           select entry_id, 'ON', '2026-11-01'::date, 1, $2::uuid, $6::uuid
             from ins_e
           returning entry_id
         )
         insert into public.direct_entry_employment_status_events (
           entry_id, status, effective_date, leave_date, leave_reason_text, version, actor_user_id, reason_id
         )
         select entry_id, 'OFF', '2026-11-05'::date, '2026-11-05'::date, 'Offboard cap test', 2, $2::uuid, $6::uuid
           from ins_on`,
        [bulkSubId, ADMIN.app, PRJ_A, REC_PM_A, TEAM_A, bulkReasonId],
      );

      await db.query("set local session_replication_role = 'origin'");
      await db.query("set local role service_role");
      let offCapErr = null;
      try {
        await db.query(
          "select public.direct_entry_offboarding_report_export($1::uuid, $2::uuid)",
          [ADMIN.auth, ADMIN.app],
        );
      } catch (err) {
        offCapErr = err;
      }
      assert.ok(offCapErr, "SEC-21: offboarding export must reject >10,000 rows");
      assert.equal(offCapErr.code, "22023");
      assert.match(String(offCapErr.message), /ROW_LIMIT_EXCEEDED/);
    } finally {
      await db.query("rollback");
    }

    // SEC-21: vendor_finance_get_monthly_report >10,000 vendor books cap
    await db.query("begin");
    try {
      await db.query("set local session_replication_role = 'replica'");
      await db.query(
        `insert into public.vendors (vendor_id, display_name, active, tax_type)
         select 'vnd_cap_' || g::text, 'Vendor Cap ' || g::text, true, 'VAT'
           from generate_series(1, 10005) as g`,
      );
      await db.query(
        `insert into public.vendor_finance_entries (
           partner_kind, vendor_id, vendor_sequence, ledger_scope, project_id, project_display_name_snapshot,
           responsible_accountant_user_id, responsible_accountant_display_name_snapshot, contract_type,
           entry_type, amount_minor, balance_delta_minor, balance_before_minor, balance_after_minor,
           effective_date, reason, document_no, vendor_display_name_snapshot, tax_type_snapshot,
           created_by_user_id, created_by_display_name_snapshot, idempotency_key, request_fingerprint
         )
         select 'VENDOR', 'vnd_cap_' || g::text, 1, 'PROJECT_ACCOUNTANT', $1, 'Dự án Sec Alpha',
                $2::uuid, 'Project Accountant Alpha', 'SEASONAL',
                'DEBT_RECORDED', 10000, 10000, 0, 10000,
                '2026-12-10', 'Cap test entry', 'VFIN-2026-' || lpad((800000 + g)::text, 6, '0'),
                'Vendor Cap ' || g::text, 'VAT',
                $2::uuid, 'Project Accountant Alpha', gen_random_uuid(), md5('vcap:' || g::text) || md5('vcap2:' || g::text)
           from generate_series(1, 10005) as g`,
        [PRJ_A, ACCT_SCOPED.app],
      );
      await db.query("set local session_replication_role = 'origin'");
      await db.query("set local role service_role");
      let vfCapErr = null;
      try {
        await db.query(
          "select public.vendor_finance_get_monthly_report($1::uuid, $2::uuid, '2026-12'::text, $3::text, null::uuid, null::text, 'all'::text, 'ALL'::text, null::text, 'all'::text, null::uuid, null::date, null::date, 'partner'::text)",
          [ADMIN.auth, ADMIN.app, PRJ_A],
        );
      } catch (err) {
        vfCapErr = err;
      }
      assert.ok(vfCapErr, "SEC-21: vendor finance monthly report must reject >10,000 rows");
      assert.equal(vfCapErr.code, "22023");
      assert.match(String(vfCapErr.message), /ROW_LIMIT_EXCEEDED/);
    } finally {
      await db.query("rollback");
    }
  });

  it("8. SEC-17, SEC-26 — Work Reports template-scoped group delegation, non-employee exclusions & uniform 403", async () => {
    const t1Id = nextUuid();
    const t2Id = nextUuid();
    const tv1Id = nextUuid();
    const tv2Id = nextUuid();
    const emptyChecksum = sha256("{}");
    await db.query(
      `insert into public.work_report_templates (
         template_id, template_code, display_name, default_frequency, status, created_by_user_id, version
       ) values
         ($1::uuid, 'TPL_SEC_1', 'Template Sec 1', 'DAILY', 'ACTIVE', $3::uuid, 1),
         ($2::uuid, 'TPL_SEC_2', 'Template Sec 2', 'DAILY', 'ACTIVE', $3::uuid, 1)`,
      [t1Id, t2Id, ADMIN.app],
    );
    await db.query(
      `insert into public.work_report_template_versions (
         version_id, template_id, version_no, status, requires_review,
         schema_json, metric_contract_json, schema_checksum, published_by_user_id, published_at
       ) values
         ($1::uuid, $3::uuid, 1, 'PUBLISHED', false, '{}'::jsonb, '{}'::jsonb, $5, $6::uuid, now()),
         ($2::uuid, $4::uuid, 1, 'PUBLISHED', false, '{}'::jsonb, '{}'::jsonb, $5, $6::uuid, now())`,
      [tv1Id, tv2Id, t1Id, t2Id, emptyChecksum, ADMIN.app],
    );
    await db.query(
      "update public.work_report_templates set current_published_version_id = $2::uuid where template_id = $1::uuid",
      [t1Id, tv1Id],
    );
    await db.query(
      "update public.work_report_templates set current_published_version_id = $2::uuid where template_id = $1::uuid",
      [t2Id, tv2Id],
    );

    const DEL_1 = await seedAppUser({
      displayName: "Delegate T1 Only",
      email: "del.t1@example.test",
    });
    const EMP_1 = await seedAppUser({
      displayName: "Member Emp 1",
      email: "emp1.wr@example.test",
    });
    const EMP_2 = await seedAppUser({
      displayName: "Member Emp 2",
      email: "emp2.wr@example.test",
    });

    await db.query(
      `insert into public.work_report_delegations (
         grantor_user_id, delegate_app_user_id, capability, template_id, template_version_id,
         scope_kind, effective_from, effective_to, state, is_current
       ) values (
         $1::uuid, $2::uuid, 'report_assign', $3::uuid, $4::uuid,
         'all', now() - interval '1 day', now() + interval '30 days', 'ACTIVE', true
       )`,
      [ADMIN.app, DEL_1.app, t1Id, tv1Id],
    );

    const g1Id = nextUuid();
    await db.query(
      `insert into public.work_report_groups (group_id, display_name, active, version, created_by_user_id, updated_by_user_id)
       values ($1::uuid, 'Group Bound To T2', true, 1, $2::uuid, $2::uuid)`,
      [g1Id, ADMIN.app],
    );
    await db.query(
      `insert into public.work_report_group_members (group_id, member_user_id, added_by_user_id)
       values ($1::uuid, $2::uuid, $3::uuid)`,
      [g1Id, EMP_1.app, ADMIN.app],
    );
    const asgT2Id = nextUuid();
    await db.query(
      `insert into public.work_report_assignments (
         assignment_id, template_id, template_version_id, target_kind, target_group_id,
         frequency, is_mandatory, timezone, due_day_offset, due_time_local,
         effective_from, state, is_current, assigned_by_user_id
       ) values (
         $1::uuid, $2::uuid, $3::uuid, 'GROUP', $4::uuid,
         'DAILY', true, 'Asia/Ho_Chi_Minh', 0, '18:00:00'::time,
         '2026-12-01'::date, 'ACTIVE', true, $5::uuid
       )`,
      [asgT2Id, t2Id, tv2Id, g1Id, ADMIN.app],
    );

    // SEC-17: DEL_1 (delegated ONLY on T1) CANNOT modify or toggle Group G1 bound to T2!
    await expectRpcError(
      "work_report_update_group",
      [DEL_1.auth, DEL_1.app, g1Id, 1, "Hijacked Group", null, [EMP_1.app, EMP_2.app], nextKey("sec17_upd_deny")],
      ["uuid", "uuid", "uuid", "integer", "text", "text", "uuid[]", "text"],
      "42501",
    );
    await expectRpcError(
      "work_report_set_group_active",
      [DEL_1.auth, DEL_1.app, g1Id, 1, false, nextKey("sec17_tog_deny")],
      ["uuid", "uuid", "uuid", "integer", "boolean", "text"],
      "42501",
    );

    const adminUpd = await serviceRpc(
      "work_report_update_group",
      [ADMIN.auth, ADMIN.app, g1Id, 1, "Group Bound To T2 Updated", "Ok", [EMP_1.app, EMP_2.app], nextKey("sec17_adm_ok")],
      ["uuid", "uuid", "uuid", "integer", "text", "text", "uuid[]", "text"],
    );
    assert.equal(adminUpd.version, 2);

    // SEC-26: Unauthorized employee receives uniform 42501 (NEVER P0002 existence oracle) on random non-existent UUIDs
    const randomUuid = nextUuid();
    await expectRpcError(
      "work_report_get_assignment_detail",
      [PLAIN_EMP.auth, PLAIN_EMP.app, randomUuid],
      ["uuid", "uuid", "uuid"],
      "42501",
    );
    await expectRpcError(
      "work_report_get_review_submission",
      [PLAIN_EMP.auth, PLAIN_EMP.app, randomUuid],
      ["uuid", "uuid", "uuid"],
      "42501",
    );

    // SEC-26: Partner & Worker accounts rejected by work_report__internal_assert_read_actor (42501)
    const partnerWr = await seedAppUser({
      displayName: "Partner WR Blocked",
      email: "partner.wr@example.test",
    });
    await db.query(
      `update public.partner_accounts
          set app_user_id = $2::uuid,
              username = 'vnd_sec_beta',
              account_state = 'ACTIVE',
              activated_at = now()
        where vendor_id = $1`,
      [VND_B, partnerWr.app],
    );
    await expectRpcError(
      "work_report_get_assignment_detail",
      [partnerWr.auth, partnerWr.app, asgT2Id],
      ["uuid", "uuid", "uuid"],
      "42501",
    );
    await expectRpcError(
      "work_report_get_review_submission",
      [partnerWr.auth, partnerWr.app, randomUuid],
      ["uuid", "uuid", "uuid"],
      "42501",
    );
    // Direct check on internal helper as superuser confirming partner exclusion even when p_capability IS NULL
    let directPartnerErr = null;
    try {
      await db.query("select public.work_report__internal_assert_read_actor($1::uuid, $2::uuid, null::text)", [
        partnerWr.auth,
        partnerWr.app,
      ]);
    } catch (err) {
      directPartnerErr = err;
    }
    assert.ok(directPartnerErr && directPartnerErr.code === "42501", "SEC-26: work_report__internal_assert_read_actor must reject partner account");
  });

  it("9. SEC-22 — recruitment_job_application_export_v1 masks applicant_name & applicant_phone when read_at IS NULL", async () => {
    const { rows: [brief] } = await db.query(
      "select brief_id from public.recruitment_project_briefs where project_id = $1 limit 1",
      [PRJ_A],
    );
    const unreadAppId = nextUuid();
    const readAppId = nextUuid();
    const unreadKey = nextKey("app_unread");
    const readKey = nextKey("app_read");
    await db.query(
      `insert into public.recruitment_job_applications (
         application_id, brief_id, recipient_app_user_id, applicant_name, applicant_phone,
         idempotency_key, request_fingerprint, read_at
       ) values
         ($1::uuid, $3::uuid, $4::uuid, 'Ứng Viên Chưa Đọc', '0981111222', $5, $7, null),
         ($2::uuid, $3::uuid, $4::uuid, 'Ứng Viên Đã Đọc', '0983333444', $6, $8, now())`,
      [unreadAppId, readAppId, brief.brief_id, PM_A.app, unreadKey, readKey, sha256(unreadKey), sha256(readKey)],
    );

    const exported = await serviceRpc(
      "recruitment_job_application_export_v1",
      [PM_A.auth, PM_A.app, brief.brief_id, null, null, "ALL"],
      ["uuid", "uuid", "uuid", "date", "date", "text"],
    );
    assert.equal(exported.status, "ok");
    assert.equal(exported.rows.length, 2);

    const unreadRow = exported.rows.find((r) => r.read_at === null);
    const readRow = exported.rows.find((r) => r.read_at !== null);
    assert.ok(unreadRow, "unread application row must be present");
    assert.equal("applicant_name" in unreadRow, true, "JSON key applicant_name preserved");
    assert.equal("applicant_phone" in unreadRow, true, "JSON key applicant_phone preserved");
    assert.equal(unreadRow.applicant_name, null, "SEC-22: unread export row must mask applicant_name as null");
    assert.equal(unreadRow.applicant_phone, null, "SEC-22: unread export row must mask applicant_phone as null");

    assert.ok(readRow, "read application row must be present");
    assert.equal(readRow.applicant_name, "Ứng Viên Đã Đọc");
    assert.equal(readRow.applicant_phone, "0983333444");
  });
});
