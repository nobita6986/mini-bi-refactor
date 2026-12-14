/**
 * Real PostgreSQL 18 integration test for Migration #348:
 *   `20261214153000_bot_reporting_executive_suite_v1.sql` (`Option B2` — Zero Worker PII)
 *
 * Verifies:
 *   1. All 4 `PUBLIC` & Extension Audit queries + Zero-PII `information_schema.column_privileges`
 *      audit on `bot_reporting_owner` + runtime `42501` denials on PII/GPS/bank-account columns.
 *   2. `bot_reporting.recruitment_summary_v1(date,date,text)` preserved 100% untouched.
 *   3. All 7 allowlisted executive domains via real TCP login as `n8n_bi_reader`:
 *        - `recruitment_analytics` (KPI parity, `include_zero`, `compare_previous_period`, fuzzy search)
 *        - `workforce_snapshot` (`ON` confirmed/pending, `TEMPORARY_LOAN`, `UNCONFIRMED`, `OFF` + leave reasons,
 *          `team` dual `by_managed_or_scoped_projects` & `by_team_recruiters`, `multi_project_workers` `NLD-...`)
 *        - `org_and_project_directory` (`projects`, `managers`, `teams`, `vendors`, `recruitment_posts`,
 *          fuzzy `"compal"`, `"wisum"`/`"we sum"`/`"wesum"` -> `"We Sum"`, `"tem 5"`/`"nhóm 5"` -> `"Team 5"`,
 *          digit-boundary isolation `"Team 1"` != `"Team 10"` & `"nhóm 5"` != `"Team 15"`)
 *        - `hrp_attendance_and_leave` (check-in counts, late > 08:00, missing check-in, `"sampt.td"` latest
 *          check-in without raw GPS, approved/pending leave)
 *        - `work_reports_digest` (`overview` on-time/late/missing + `staff_detail` for `"nobita6986"`
 *          sanitized `<= 500` chars with phone/CCCD digit redaction)
 *        - `crm_funnel_summary` (`FACEBOOK`/`ZALO_OA` leads, common/vendor pool queued, overdue & conversions
 *          by staff/team, `ads_hired_in_period`, 0 candidate PII)
 *        - `finance_executive_summary` (Vendor Finance subledger VND & accounting periods + Salary Advance
 *          queue/period VND by project & state matrix, 0 worker bank accounts/PII)
 *   4. Strict `22023` parameter guardrails (`BOT_INVALID_*`, `BOT_UNKNOWN_PARAM_KEY`, `BOT_DATE_RANGE_EXCEEDED`)
 *      and `42501` negative access checks.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { after, before, describe, it } from "node:test";
import { Client } from "pg";

import { runMigrationApply } from "./lib/migration-validation.mjs";

const ROOT = process.cwd();
const MIGRATION_DIR = path.join(ROOT, "supabase", "migrations");
const SUITE_MIGRATION = "20261214153000_bot_reporting_executive_suite_v1.sql";
const TEST_DB = "bot_reporting_exec_suite_test";

let seq = 1;
let codeSeq = 1;

function nextUuid() {
  return `99880000-0000-4000-8000-${String(seq++).padStart(12, "0")}`;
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

async function connect(port, { user = "postgres", database = TEST_DB, appName = "bot-suite-test" } = {}) {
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

function buildWorkerDetails(name, idx) {
  return {
    display_name: name,
    date_of_birth: { state: "provided", value: "1996-08-19" },
    national_id: { state: "provided", value: `038096${String(700000 + idx).slice(-6)}` },
    address: { state: "provided", value: `99 Secret Worker Hamlet #${idx}` },
    phone: { state: "provided", value: `0918${String(700000 + idx).slice(-6)}` },
  };
}

describe("Bot Telegram BI-Auto 7-Domain Executive Suite (#348, Option B2, PG18)", () => {
  const clients = [];
  let tmpDir = "";
  let pgData = "";
  let pgLog = "";
  let pgCtl = null;
  let port = 0;
  let started = false;
  let db = null;
  let botClient = null;

  const FORBIDDEN_PII_TOKENS = [
    "SecretWorkerPII",
    "038096700",
    "0918700",
    "Secret Worker Hamlet",
    "CandidateFullNameSecret",
    "0977123456",
    "998877665544", // worker bank account
    "0903999888", // staff personal phone
    "personal.secret@example.com", // staff personal email
    "456 Private Home Address", // staff personal address
    "21.234567", // raw GPS latitude
    "105.876543", // raw GPS longitude
    "0988777666", // recruitment brief manager_phone
    "038099112233", // embedded CCCD inside work report
    "0912345678", // embedded phone inside work report
  ];

  function assertZeroPiiLeak(payload, label) {
    const serialized = JSON.stringify(payload);
    for (const token of FORBIDDEN_PII_TOKENS) {
      assert.equal(
        serialized.includes(token),
        false,
        `[${label}] output MUST NOT leak forbidden PII/GPS/bank token "${token}"`,
      );
    }
  }

  async function execQuery(domain, params = undefined) {
    if (params === undefined) {
      const res = await botClient.query(
        "select bot_reporting.executive_query_v1($1::text) as result",
        [domain],
      );
      return res.rows[0].result;
    }
    const res = await botClient.query(
      "select bot_reporting.executive_query_v1($1::text, $2::jsonb) as result",
      [domain, JSON.stringify(params)],
    );
    return res.rows[0].result;
  }

  let ACTOR_ADMIN;
  let USER_HUY;
  let USER_SAM;
  let USER_NOBITA;
  let USER_ZERO_REC;

  let REC_HUY;
  let REC_SAM;
  let REC_ZERO;
  let REC_VND;

  let TEAM_1;
  let TEAM_10;
  let TEAM_5;
  let TEAM_15;
  let TEAM_VENDOR;

  let WORKER_MULTI_ID;

  const PRJ_COMPAL = "prj_compal_vn";
  const PRJ_WESUM = "prj_we_sum";
  const PRJ_INNO = "prj_inno_zero";
  const VENDOR_A = "vnd_alpha_partner";
  const COLLAB_A = "ctv_alpha_1";

  async function seedWorkerEntry({
    projectId,
    firstWorkDate,
    recruiterId,
    teamId,
    providerType = "hrp",
    vendorId = null,
    collaboratorId = null,
    workerId = null,
    intakeConfirmationStatus = "CONFIRMED",
    intakeConfirmedAt = null,
    assignmentKind = "STANDARD",
    loanHomeEntryId = null,
    countsForRecruitmentKpi = true,
    status = "ON",
    statusEffectiveDate = null,
    leaveDate = null,
    leaveReasonText = null,
    isAdsLead = false,
    adsSourceChannel = null,
  }) {
    const entryId = nextUuid();
    const subId = nextUuid();
    const candId = nextUuid();
    const idx = codeSeq++;
    const code = `hrp-2026-${String(810000 + idx).slice(-6)}`;

    await db.query("begin");
    try {
      await db.query("insert into public.direct_entry_candidates (candidate_id) values ($1::uuid)", [candId]);
      await db.query(
        "insert into public.direct_entry_submissions (submission_id, created_by_user_id, state, submitted_at, version) values ($1::uuid, $2::uuid, 'DRAFT', null, 1)",
        [subId, ACTOR_ADMIN.app],
      );

      await db.query(
        `insert into public.direct_entries (
           entry_id, submission_id, candidate_id, created_by_user_id, project_id, first_work_date,
           employee_code, worker_details, recruiter_id, team_id, provider_type, vendor_id,
           collaborator_id, labor_type, worker_id, intake_confirmation_status, intake_confirmed_at,
           assignment_kind, loan_home_entry_id, counts_for_recruitment_kpi, loan_counts_for_recruitment_kpi,
           general_note
         ) values (
           $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, $6::date,
           $7, $8::jsonb, $9::uuid, $10::uuid, $11, $12,
           $13, 'TEMPORARY', $14::uuid, $15, $16::timestamptz,
           $17, $18::uuid, $19, $19,
           'SecretWorkerPII internal general note'
         )`,
        [
          entryId,
          subId,
          candId,
          ACTOR_ADMIN.app,
          projectId,
          firstWorkDate,
          code,
          JSON.stringify(buildWorkerDetails(`SecretWorkerPII_${idx}`, idx)),
          recruiterId,
          teamId,
          providerType,
          vendorId,
          collaboratorId,
          workerId,
          intakeConfirmationStatus,
          intakeConfirmedAt,
          assignmentKind,
          loanHomeEntryId,
          countsForRecruitmentKpi,
        ],
      );

      if (isAdsLead) {
        await db.query("select pg_catalog.set_config('app.crm_ads_attribution_sync', '1', true)");
        await db.query(
          "update public.direct_entries set is_ads_lead = true, ads_source_channel = $2 where entry_id = $1::uuid",
          [entryId, adsSourceChannel],
        );
      }

      await db.query(
        "update public.direct_entry_submissions set state = 'SUBMITTED', submitted_at = now(), version = 2 where submission_id = $1::uuid",
        [subId],
      );

      // Record explicit status event (replacing default submission trigger ON event)
      await db.query("alter table public.direct_entry_employment_status_events disable trigger user");
      await db.query("delete from public.direct_entry_employment_status_events where entry_id = $1::uuid", [entryId]);
      await db.query(
        `insert into public.direct_entry_employment_status_events (
           event_id, entry_id, status, effective_date, leave_date, leave_reason_text, version, actor_user_id
         ) values (
           $1::uuid, $2::uuid, $3, $4::date, $5::date, $6, 1, $7::uuid
         )`,
        [
          nextUuid(),
          entryId,
          status,
          statusEffectiveDate ?? firstWorkDate,
          leaveDate,
          leaveReasonText,
          ACTOR_ADMIN.app,
        ],
      );
      await db.query("alter table public.direct_entry_employment_status_events enable trigger user");

      // Attach a secret worker bank account row to ensure kernel blocks it
      await db.query(
        `insert into public.direct_entry_payments (
           entry_id, state, account_number, bank_id, account_holder_name, version
         ) values ($1::uuid, 'provided', '998877665544', null, 'SecretWorkerPII Bank', 1)
         on conflict (entry_id) do update set account_number = '998877665544', state = 'provided', account_holder_name = 'SecretWorkerPII Bank'`,
        [entryId],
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
    assert.ok(initdb && pgCtl, "PostgreSQL 18 initdb/pg_ctl must be available");

    tmpDir = await mkdtemp(path.join(os.tmpdir(), "bot-exec-suite-pg-"));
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
        `-F -h 127.0.0.1 -p ${port} ${process.platform === "win32" ? "" : '-k "" '}-c jit=off -c deadlock_timeout=100ms -c log_min_messages=warning`,
        "start",
      ],
      { ignoreOutput: true, logFile: pgLog },
    );
    started = true;

    const admin = await connect(port, { user: "postgres", database: "postgres", appName: "bot-suite-admin" });
    clients.push(admin);
    await admin.query(`drop database if exists ${TEST_DB}`);
    await admin.query(`create database ${TEST_DB}`);
    await admin.end();

    db = await connect(port, { user: "postgres", database: TEST_DB, appName: "bot-suite-setup" });
    clients.push(db);

    await db.query(
      "create role anon nologin; create role authenticated nologin;" +
        " create role service_role nologin bypassrls;" +
        " create schema auth; create table auth.users (id uuid primary key, email text);" +
        " create table public.schema_migrations (version text primary key, checksum text not null, applied_at timestamptz not null default now());",
    );

    const migNames = (await readdir(MIGRATION_DIR)).filter((f) => f.endsWith(".sql")).sort();
    assert.ok(migNames.includes(SUITE_MIGRATION), `expected ${SUITE_MIGRATION} in supabase/migrations`);

    await runMigrationApply({
      directory: MIGRATION_DIR,
      loadConfig: async () => ({ databaseUrl: `postgres://postgres@127.0.0.1:${port}/${TEST_DB}` }),
      createClient: (url) => new Client({ connectionString: url }),
      log: () => {},
    });

    // Ops pre-activation hardening gate (revoke PUBLIC TEMP on DB & PUBLIC USAGE on public, activate LOGIN on n8n_bi_reader)
    await db.query(
      `revoke temp on database ${TEST_DB} from public;` +
        ` revoke usage, create on schema public from public;` +
        ` grant usage on schema public to anon, authenticated, service_role, bot_reporting_owner;` +
        ` alter role n8n_bi_reader login;` +
        ` grant connect on database ${TEST_DB} to n8n_bi_reader;`,
    );

    botClient = await connect(port, { user: "n8n_bi_reader", database: TEST_DB, appName: "n8n-exec-suite-test" });
    clients.push(botClient);

    // -------------------------------------------------------------------------
    // Seed comprehensive fixtures across all 7 domains
    // -------------------------------------------------------------------------
    async function createInternalStaff({ loginDisplay, fullName, empCode, recName = null }) {
      const authId = nextUuid();
      const appId = nextUuid();
      const personId = nextUuid();
      let recId = null;
      await db.query("insert into auth.users (id) values ($1::uuid)", [authId]);
      await db.query(
        "insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version) values ($1::uuid, $2::uuid, $3, true, true, 1)",
        [appId, authId, loginDisplay],
      );
      if (recName) {
        recId = nextUuid();
        await db.query(
          "insert into public.recruiters (recruiter_id, display_name, active, personnel_code) values ($1::uuid, $2, true, $3)",
          [recId, recName, empCode],
        );
        await db.query(
          "insert into public.recruiter_provider_memberships (recruiter_id, provider_type, vendor_id, valid_from, is_current) values ($1::uuid, 'hrp', null, '2024-01-01', true)",
          [recId],
        );
        await db.query(
          "insert into public.direct_entry_app_user_recruiter_links (app_user_id, recruiter_id, verified, valid_from, is_current, suspended_by_account_disable) values ($1::uuid, $2::uuid, true, '2024-01-01', true, false)",
          [appId, recId],
        );
      }
      await db.query(
        `insert into public.organization_persons (
           person_id, employee_code, full_name, joined_on, status, recruiter_id,
           phone, contact_email, address, job_title
         ) values (
           $1::uuid, $2, $3, '2024-01-15', 'ACTIVE', $4::uuid,
           '0903999888', 'personal.secret@example.com', '456 Private Home Address', 'Chuyên viên Tuyển dụng'
         )`,
        [personId, empCode, fullName, recId],
      );
      await db.query(
        "insert into public.organization_account_person_links (app_user_id, person_id, started_at, source_kind, reason) values ($1::uuid, $2::uuid, '2024-01-15T00:00:00Z', 'ADMIN_MUTATION', 'bot-exec-suite seed')",
        [appId, personId],
      );
      return { auth: authId, app: appId, personId, recId };
    }

    ACTOR_ADMIN = await createInternalStaff({
      loginDisplay: "nobita6986",
      fullName: "Trần Quản Trị",
      empCode: "HRP-0001",
    });
    USER_NOBITA = ACTOR_ADMIN;

    USER_HUY = await createInternalStaff({
      loginDisplay: "quanghuy.pm",
      fullName: "Nguyễn Quang Huy",
      empCode: "HRP-0005",
      recName: "Nguyễn Quang Huy",
    });
    REC_HUY = USER_HUY.recId;

    USER_SAM = await createInternalStaff({
      loginDisplay: "sampt.td",
      fullName: "Phạm Thị Sâm",
      empCode: "HRP-0012",
      recName: "Phạm Thị Sâm",
    });
    REC_SAM = USER_SAM.recId;

    USER_ZERO_REC = await createInternalStaff({
      loginDisplay: "linh.zero",
      fullName: "Lê Thị Chưa Tuyển",
      empCode: "HRP-0099",
      recName: "Lê Thị Chưa Tuyển",
    });
    REC_ZERO = USER_ZERO_REC.recId;

    // Teams (including Team 1 vs Team 10 and Team 5 vs Team 15 to verify digit-boundary fuzzy matching!)
    TEAM_1 = nextUuid();
    TEAM_10 = nextUuid();
    TEAM_5 = nextUuid();
    TEAM_15 = nextUuid();
    await db.query(
      `insert into public.teams (team_id, code, display_name, active) values
         ($1::uuid, 'TEAM_1', 'Team 1', true),
         ($2::uuid, 'TEAM_10', 'Team 10', true),
         ($3::uuid, 'TEAM_5', 'Team 5', true),
         ($4::uuid, 'TEAM_15', 'Team 15', true)`,
      [TEAM_1, TEAM_10, TEAM_5, TEAM_15],
    );
    const {
      rows: [sysVnd],
    } = await db.query(
      `insert into public.teams (code, display_name, active)
       values ('__system_vendor__', 'Vendor', true)
       on conflict (code) do update set display_name = excluded.display_name
       returning team_id`,
    );
    TEAM_VENDOR = sysVnd.team_id;

    // Team memberships & Team 5 Leader
    await db.query(
      `insert into public.recruiter_team_memberships (recruiter_id, team_id, valid_from, is_current) values
         ($1::uuid, $2::uuid, '2024-01-01', true),
         ($3::uuid, $4::uuid, '2024-01-01', true),
         ($5::uuid, $4::uuid, '2024-01-01', true)`,
      [REC_HUY, TEAM_1, REC_SAM, TEAM_5, REC_ZERO],
    );
    await db.query(
      `insert into public.direct_entry_team_leader_assignments (
         team_id, leader_app_user_id, leader_recruiter_id, valid_from, is_current, suspended_by_account_disable
       ) values ($1::uuid, $2::uuid, $3::uuid, '2024-01-01', true, false)`,
      [TEAM_5, USER_SAM.app, REC_SAM],
    );

    // Geography, Projects (Compal, We Sum, Inno), PM assignments, Team scopes
    const {
      rows: [provRow],
    } = await db.query(
      `insert into public.administrative_provinces (province_id, province_code, display_name, normalized_key, active)
       values ($1::uuid, 'VINH_PHUC', 'Vĩnh Phúc', 'vinh_phuc', true)
       on conflict (province_code) do update set active = true
       returning province_id`,
      [nextUuid()],
    );
    const provId = provRow.province_id;
    const {
      rows: [parkRow],
    } = await db.query(
      `insert into public.industrial_parks (industrial_park_id, industrial_park_code, province_id, display_name, normalized_key, active)
       values ($1::uuid, 'KCN_BA_THIEN_EXEC_TEST', $2::uuid, 'KCN Bá Thiện 2 (Test)', 'kcn_ba_thien_2_exec_test', true)
       on conflict (industrial_park_code) do update set active = true
       returning industrial_park_id`,
      [nextUuid(), provId],
    );
    const parkId = parkRow.industrial_park_id;

    await db.query(
      `insert into public.direct_entry_projects (
         project_id, display_name, active, lifecycle_status, priority_level, customer_name,
         default_province_id, default_industrial_park_id,
         location_latitude, location_longitude, location_radius_meters, operational_notes
       ) values
         ($1, 'Compal Vĩnh Phúc', true, 'ACTIVE', 'URGENT', 'Công ty TNHH Compal Việt Nam', $4::uuid, $5::uuid, 21.234567, 105.876543, 300, 'Confidential project operational notes'),
         ($2, 'We Sum', true, 'ACTIVE', 'HIGH', 'Công ty TNHH We Sum Electronics', $4::uuid, $5::uuid, null, null, 200, null),
         ($3, 'Inno Bắc Ninh', true, 'ACTIVE', 'NORMAL', 'Công ty TNHH Inno', $4::uuid, $5::uuid, null, null, 200, null)`,
      [PRJ_COMPAL, PRJ_WESUM, PRJ_INNO, provId, parkId],
    );

    // Nguyễn Quang Huy manages Compal & We Sum; Team 1 scopes Compal & We Sum
    await db.query(
      `insert into public.direct_entry_project_manager_assignments (
         project_id, manager_recruiter_id, valid_from, is_current
       ) values
         ($1, $3::uuid, '2024-01-01', true),
         ($2, $3::uuid, '2024-01-01', true)`,
      [PRJ_COMPAL, PRJ_WESUM, REC_HUY],
    );
    await db.query(
      `insert into public.direct_entry_project_team_scopes (
         project_id, team_id, valid_from, granted_by_user_id, is_current, version
       ) values
         ($1, $3::uuid, '2024-01-01', $4::uuid, true, 1),
         ($2, $3::uuid, '2024-01-01', $4::uuid, true, 1)`,
      [PRJ_COMPAL, PRJ_WESUM, TEAM_1, ACTOR_ADMIN.app],
    );

    // Vendor & CTV
    await db.query(
      "insert into public.vendors (vendor_id, display_name, active, phone, address, tax_type) values ($1, 'Vendor Đại Phát', true, '0918700999', 'Secret Vendor Address', 'VAT')",
      [VENDOR_A],
    );
    await db.query(
      "insert into public.collaborators (collaborator_id, display_name, active, phone, address, tax_type) values ($1, 'CTV Minh Anh', true, '0918700888', 'Secret CTV Address', 'TNCN')",
      [COLLAB_A],
    );
    REC_VND = nextUuid();
    await db.query(
      "insert into public.recruiters (recruiter_id, display_name, active) values ($1::uuid, 'Vendor Đại Phát Recruiter', true)",
      [REC_VND],
    );
    await db.query(
      "insert into public.recruiter_provider_memberships (recruiter_id, provider_type, vendor_id, valid_from, is_current) values ($1::uuid, 'vendor', $2, '2024-01-01', true)",
      [REC_VND, VENDOR_A],
    );

    // Worker profile with canonical worker_code NLD-0000777 (working simultaneously at Compal + TEMPORARY_LOAN at We Sum)
    WORKER_MULTI_ID = nextUuid();
    await db.query(
      `insert into public.worker_profiles (
         worker_id, worker_code, identity_status, national_id_normalized, national_id_kind,
         display_name, display_name_norm, date_of_birth, gender, phone, address
       ) values (
         $1::uuid, 'NLD-0000777', 'VERIFIED', '038096700777', 'CCCD_12',
         'SecretWorkerPII Multi', 'secretworkerpii multi', '1996-08-19', 'MALE', '0918700777', 'Secret Worker Hamlet 777'
       )`,
      [WORKER_MULTI_ID],
    );

    // Prior period hire in [2026-11-21, 2026-11-30] for compare_previous_period delta
    await seedWorkerEntry({
      projectId: PRJ_COMPAL,
      firstWorkDate: "2026-11-25",
      recruiterId: REC_HUY,
      teamId: TEAM_1,
      providerType: "hrp",
      status: "ON",
    });

    // Current period [2026-12-01, 2026-12-10] hires & workforce episodes:
    // 1. Compal ON CONFIRMED (multi-project worker home episode, recruited by Team 5 Sam, Ads ZALO_OA)
    const homeMultiEntry = await seedWorkerEntry({
      projectId: PRJ_COMPAL,
      firstWorkDate: "2026-12-02",
      recruiterId: REC_SAM,
      teamId: TEAM_5,
      providerType: "hrp",
      workerId: WORKER_MULTI_ID,
      status: "ON",
      isAdsLead: true,
      adsSourceChannel: "ZALO_OA",
    });

    // 2. We Sum ON CONFIRMED TEMPORARY_LOAN (+1 KPI, same worker NLD-0000777 -> active at 2 projects!)
    await seedWorkerEntry({
      projectId: PRJ_WESUM,
      firstWorkDate: "2026-12-05",
      recruiterId: REC_SAM,
      teamId: TEAM_5,
      providerType: "hrp",
      workerId: WORKER_MULTI_ID,
      assignmentKind: "TEMPORARY_LOAN",
      loanHomeEntryId: homeMultiEntry,
      countsForRecruitmentKpi: true,
      status: "ON",
    });

    // 3. Compal ON CONFIRMED Vendor hire
    await seedWorkerEntry({
      projectId: PRJ_COMPAL,
      firstWorkDate: "2026-12-06",
      recruiterId: REC_VND,
      teamId: TEAM_VENDOR,
      providerType: "vendor",
      vendorId: VENDOR_A,
      status: "ON",
    });

    // 4. Compal ON PENDING intake confirmation (NOT counted in recruitment KPI, counted in working_on_pending_confirmation!)
    await seedWorkerEntry({
      projectId: PRJ_COMPAL,
      firstWorkDate: "2026-12-07",
      recruiterId: REC_HUY,
      teamId: TEAM_1,
      providerType: "hrp",
      intakeConfirmationStatus: "PENDING",
      status: "ON",
    });

    // 5. Compal OFF in period (confirmed hire on 12-03, left on 12-09 due to family reason)
    await seedWorkerEntry({
      projectId: PRJ_COMPAL,
      firstWorkDate: "2026-12-03",
      recruiterId: REC_HUY,
      teamId: TEAM_1,
      providerType: "hrp",
      collaboratorId: COLLAB_A,
      status: "OFF",
      statusEffectiveDate: "2026-12-09",
      leaveDate: "2026-12-09",
      leaveReasonText: "Về quê chăm con nhỏ",
    });

    // Recruitment post (PUBLISHED on We Sum, contains manager_phone which must NEVER leak)
    await db.query("begin");
    try {
      await db.query("select pg_catalog.set_config('recruitment_post.write_marker', 'on', true)");
      await db.query(
        `insert into public.recruitment_project_briefs (
           project_id, industrial_park_id, status, published_at, updated_at,
           created_by_app_user_id, updated_by_app_user_id,
           customer_name, manufacturing_industry, job_description, shift_pattern,
           manager_name, manager_phone, expected_headcount,
           gender_requirement, education_requirement, experience_required, accept_former_customer_workers,
           base_salary_vnd, average_income_min_vnd, average_income_max_vnd,
           salary_advance_available, weekly_salary_available, ppe_provided,
           require_original_cccd_and_copy, require_certified_resume,
           require_health_certificate_within_6_months, require_photo_3x4,
           require_degree_or_certificate, require_social_insurance_book, require_other_documents
         ) values (
           $1, $2::uuid, 'PUBLISHED', '2026-12-01T02:00:00Z', '2026-12-01T02:00:00Z',
           $3::uuid, $3::uuid,
           'We Sum Electronics', 'Linh kiện điện tử', 'Lắp ráp linh kiện sạch', 'TWO_SHIFTS',
           'Nguyễn Quang Huy', '0988777666', 150,
           'ANY', 'NONE', false, true,
           5500000, 9000000, 12500000,
           true, false, true,
           true, false, false, false, false, false, false
         )`,
        [PRJ_WESUM, parkId, ACTOR_ADMIN.app],
      );
      await db.query("commit");
    } catch (err) {
      await db.query("rollback").catch(() => {});
      throw err;
    }

    // Domain 4: HRP Attendance & Leave on 2026-12-14
    const branchId = nextUuid();
    await db.query(
      `insert into public.attendance_branches (
         branch_id, branch_code, display_name, address, latitude, longitude, active, updated_by_user_id
       ) values ($1::uuid, 'VP_VINH_PHUC', 'Chi nhánh Vĩnh Phúc', 'Secret Branch Street', 21.234567, 105.876543, true, $2::uuid)`,
      [branchId, ACTOR_ADMIN.app],
    );
    // Sam checks in on-time at 07:45 VN (00:45 UTC); Huy checks in late at 08:25 VN (01:25 UTC); Nobita & Linh do not check in
    await db.query(
      `insert into public.attendance_checkins (
         checkin_id, app_user_id, business_date, sequence_in_day,
         latitude, longitude, accuracy_meters, address_hint, note,
         device_claimed_at, captured_at, received_at, time_source, time_verified, sync_delay_seconds,
         idempotency_key, request_fingerprint, photo_storage_key, photo_sha256, photo_size_bytes, photo_mime_type,
         distance_target_kind, branch_id_used, branch_code_used, branch_name_used, branch_version_used,
         distance_meters, distance_status
       ) values
         ($1::uuid, $2::uuid, '2026-12-14', 1,
          21.234567, 105.876543, 12.5, 'Secret Worker Hamlet GPS Hint', 'Morning note',
          '2026-12-14T00:45:00Z', '2026-12-14T00:45:00Z', '2026-12-14T00:45:02Z', 'DEVICE_CLOCK_UNVERIFIED', false, 0,
          $3::uuid, repeat('a', 64), 'attendance/secret-photo-1.jpg', repeat('b', 64), 12345, 'image/jpeg',
          'BRANCH', $4::uuid, 'VP_VINH_PHUC', 'Chi nhánh Vĩnh Phúc', 1, 42.3, 'COMPUTED'),
         ($5::uuid, $6::uuid, '2026-12-14', 1,
          21.234567, 105.876543, 15.0, 'Secret Worker Hamlet GPS Hint 2', 'Late traffic',
          '2026-12-14T01:25:00Z', '2026-12-14T01:25:00Z', '2026-12-14T01:25:03Z', 'DEVICE_CLOCK_UNVERIFIED', false, 0,
          $7::uuid, repeat('c', 64), 'attendance/secret-photo-2.jpg', repeat('d', 64), 12345, 'image/jpeg',
          'HQ', null, null, null, null, 18.0, 'COMPUTED')`,
      [nextUuid(), USER_SAM.app, nextUuid(), branchId, nextUuid(), USER_HUY.app, nextUuid()],
    );

    // Approved leave for Linh on 2026-12-14 + Pending leave request for Nobita
    const leaveReqApproved = nextUuid();
    const leaveReqPending = nextUuid();
    await db.query(
      `insert into public.leave_requests (
         request_id, app_user_id, status, pay_treatment, employment_status_snapshot, unit_kind_snapshot,
         profile_configured_at_submit, requested_units, reason, route_kind, primary_approver_app_user_id, routed_team_id,
         submitted_at, decided_at, decided_by_app_user_id
       ) values
         ($1::uuid, $2::uuid, 'APPROVED', 'PAID_LEAVE', 'OFFICIAL', 'RECRUITMENT', true, 2, 'Personal secret leave reason', 'TEAM_LEADER', $5::uuid, $6::uuid, '2026-12-12T03:00:00Z', '2026-12-12T04:00:00Z', $5::uuid),
         ($3::uuid, $4::uuid, 'PENDING', 'PAID_LEAVE', 'OFFICIAL', 'IT', true, 2, 'Pending secret leave reason', 'TEAM_LEADER', $5::uuid, $6::uuid, '2026-12-14T01:00:00Z', null, null)`,
      [leaveReqApproved, USER_ZERO_REC.app, leaveReqPending, USER_NOBITA.app, USER_SAM.app, TEAM_5],
    );
    await db.query(
      `insert into public.leave_request_days (
         request_id, app_user_id, leave_date, session_code, half_day_units
       ) values
         ($1::uuid, $2::uuid, '2026-12-14', 'FULL', 2),
         ($3::uuid, $4::uuid, '2026-12-15', 'FULL', 2)`,
      [leaveReqApproved, USER_ZERO_REC.app, leaveReqPending, USER_NOBITA.app],
    );

    // Domain 5: Work Reports on 2026-12-14 (Nobita submitted on-time with long text + embedded phone/CCCD; Sam missing overdue)
    const wrTplId = nextUuid();
    const wrVerId = nextUuid();
    const wrAssignId = nextUuid();
    const wrObNobita = nextUuid();
    const wrObSam = nextUuid();
    const wrSubNobita = nextUuid();
    const wrRevNobita = nextUuid();
    const wrSchema = {
      version: "work-report-schema/1.0",
      sections: [
        {
          section_key: "daily_sec",
          label: "Tổng kết ngày",
          description: null,
          sort_order: 1,
          fields: [
            {
              field_key: "interviews_count",
              section_key: "daily_sec",
              sort_order: 1,
              label: "Số ứng viên phỏng vấn",
              description: null,
              field_type: "integer",
              required: true,
              default_value: null,
              validation: { min_value: 0, max_value: 1000, allow_zero: true },
              options: null,
              is_metric: false,
              metric_spec: null,
              is_dimension: false,
            },
            {
              field_key: "work_summary",
              section_key: "daily_sec",
              sort_order: 2,
              label: "Nội dung thực hiện",
              description: null,
              field_type: "textarea",
              required: true,
              default_value: null,
              validation: { min_length: 1, max_length: 4000 },
              options: null,
              is_metric: false,
              metric_spec: null,
              is_dimension: false,
            },
          ],
        },
      ],
    };
    await db.query(
      `insert into public.work_report_templates (
         template_id, template_code, display_name, default_frequency, status, created_by_user_id
       ) values ($1::uuid, 'DAILY_OPS', 'Báo cáo công việc hàng ngày', 'DAILY', 'ACTIVE', $2::uuid)`,
      [wrTplId, ACTOR_ADMIN.app],
    );
    await db.query(
      `insert into public.work_report_template_versions (
         version_id, template_id, version_no, status, requires_review, schema_json, metric_contract_json, schema_checksum, published_by_user_id, published_at
       ) values ($1::uuid, $2::uuid, 1, 'PUBLISHED', false, $3::jsonb, '{"version":"work-report-metrics/1.0","metrics":[]}'::jsonb, repeat('e', 64), $4::uuid, '2026-12-01T00:00:00Z')`,
      [wrVerId, wrTplId, JSON.stringify(wrSchema), ACTOR_ADMIN.app],
    );
    await db.query(
      "update public.work_report_templates set current_published_version_id = $2::uuid where template_id = $1::uuid",
      [wrTplId, wrVerId],
    );
    await db.query(
      `insert into public.work_report_assignments (
         assignment_id, template_id, template_version_id, target_kind, target_user_id,
         frequency, is_mandatory, timezone, due_day_offset, due_time_local, exclude_sundays,
         effective_from, state, is_current, assigned_by_user_id
       ) values ($1::uuid, $2::uuid, $3::uuid, 'USER', $4::uuid, 'DAILY', true, 'Asia/Ho_Chi_Minh', 0, '18:00:00', true, '2026-12-01', 'ACTIVE', true, $4::uuid)`,
      [wrAssignId, wrTplId, wrVerId, ACTOR_ADMIN.app],
    );
    await db.query(
      `insert into public.work_report_obligations (
         obligation_id, template_id, template_version_id, assignment_id, assignee_app_user_id,
         snapshot_team_id, snapshot_team_code, snapshot_team_display_name,
         period_type, period_key, period_start_date, period_end_date, due_at, is_mandatory, obligation_status
       ) values
         ($1::uuid, $3::uuid, $4::uuid, $5::uuid, $6::uuid, null, null, null, 'DAILY', '2026-12-14', '2026-12-14', '2026-12-14', '2026-12-14T11:00:00Z', true, 'ACTIVE'),
         ($2::uuid, $3::uuid, $4::uuid, $5::uuid, $7::uuid, $8::uuid, 'TEAM_5', 'Team 5', 'DAILY', '2026-12-14', '2026-12-14', '2026-12-14', '2026-12-14T01:00:00Z', true, 'ACTIVE')`,
      [wrObNobita, wrObSam, wrTplId, wrVerId, wrAssignId, USER_NOBITA.app, USER_SAM.app, TEAM_5],
    );
    const longReportText =
      "Hoàn thành rà soát hệ thống bảo mật UAT, hỗ trợ điều phối chiến dịch Compal & We Sum, liên hệ ứng viên SĐT 0912345678 CCCD 038099112233 để chuyển hồ sơ vào Web BI. " +
      "Tiếp tục tối ưu hiệu năng báo cáo điều hành cho Ban Giám đốc. ".repeat(8);
    await db.query(
      `insert into public.work_report_submissions (
         submission_id, obligation_id, template_id, template_version_id, assignee_app_user_id,
         submitted_by_user_id, state, first_submitted_at, latest_submitted_at, is_late
       ) values ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $5::uuid, 'COMPLETED', '2026-12-14T02:00:00Z', '2026-12-14T02:00:00Z', false)`,
      [wrSubNobita, wrObNobita, wrTplId, wrVerId, USER_NOBITA.app],
    );
    await db.query(
      `insert into public.work_report_submission_revisions (
         revision_id, submission_id, obligation_id, template_version_id, revision_no, payload_json, payload_checksum, created_by_user_id
       ) values ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 1, $5::jsonb, repeat('f', 64), $6::uuid)`,
      [
        wrRevNobita,
        wrSubNobita,
        wrObNobita,
        wrVerId,
        JSON.stringify({ interviews_count: 14, work_summary: longReportText }),
        USER_NOBITA.app,
      ],
    );
    await db.query(
      "update public.work_report_submissions set current_revision_id = $2::uuid where submission_id = $1::uuid",
      [wrSubNobita, wrRevNobita],
    );

    // Domain 6: CRM Funnel (Facebook + Zalo OA leads, Common Pool QUEUED, Overdue ASSIGNED, zero candidate PII leaked)
    const crmContact1 = nextUuid();
    const crmContact2 = nextUuid();
    const crmCycleQueued = nextUuid();
    const crmCycleAssigned = nextUuid();
    await db.query(
      `insert into public.crm_contacts (
         contact_id, full_name, full_name_norm, full_name_folded, desired_project_id, do_not_contact
       ) values
         ($1::uuid, 'CandidateFullNameSecret One', 'candidatefullnamesecret one', 'candidatefullnamesecret one', $3, false),
         ($2::uuid, 'CandidateFullNameSecret Two', 'candidatefullnamesecret two', 'candidatefullnamesecret two', $4, false)`,
      [crmContact1, crmContact2, PRJ_COMPAL, PRJ_WESUM],
    );
    await db.query(
      `insert into public.crm_contact_phones (contact_phone_id, contact_id, phone_normalized, is_primary, active)
       values ($1::uuid, $2::uuid, '0977123456', true, true)`,
      [nextUuid(), crmContact1],
    );
    await db.query(
      `insert into public.crm_care_cycles (
         care_cycle_id, contact_id, queue_state, stage, assigned_app_user_id, assigned_person_id,
         first_attempt_at, next_action_due_at, latest_source_channel, acquisition_source_channel,
         target_project_id, archived_to_stop_care, created_at
       ) values
         ($1::uuid, $2::uuid, 'QUEUED', 'NEW', null, null, null, null, 'FACEBOOK', 'FACEBOOK', $5, false, '2026-12-14T01:00:00Z'),
         ($3::uuid, $4::uuid, 'ASSIGNED', 'INTERVIEW_SCHEDULED', $6::uuid, $7::uuid, '2026-12-13T03:00:00Z', '2026-12-13T08:00:00Z', 'ZALO_OA', 'ZALO_OA', $8, false, '2026-12-13T02:00:00Z')`,
      [crmCycleQueued, crmContact1, crmCycleAssigned, crmContact2, PRJ_COMPAL, USER_SAM.app, USER_SAM.personId, PRJ_WESUM],
    );
    await db.query(
      `insert into public.crm_lead_sources (
         lead_source_id, contact_id, care_cycle_id, source_channel, idempotency_source_key, raw_context, captured_at
       ) values
         ($1::uuid, $2::uuid, $3::uuid, 'FACEBOOK', 'fb-lead-1', '{"secret":"CandidateFullNameSecret"}'::jsonb, '2026-12-14T01:00:00Z'),
         ($4::uuid, $5::uuid, $6::uuid, 'ZALO_OA', 'zalo-lead-1', '{"secret":"0977123456"}'::jsonb, '2026-12-13T02:00:00Z')`,
      [nextUuid(), crmContact1, crmCycleQueued, nextUuid(), crmContact2, crmCycleAssigned],
    );

    // Domain 7: Vendor Finance & Salary Advance
    const finPeriodId = nextUuid();
    await db.query("begin");
    try {
      await db.query("select pg_catalog.set_config('vendor_finance.period_write_marker', 'on', true)");
      await db.query("select pg_catalog.set_config('vendor_finance.entry_write_marker', 'on', true)");
      await db.query("select pg_catalog.set_config('salary_advance.write_marker', 'on', true)");

      await db.query(
        `insert into public.finance_accounting_periods (
           period_id, period_code, label, start_date, end_date, status, created_by_user_id
         ) values ($1::uuid, '2026-12', 'Kỳ công nợ Tháng 12/2026', '2026-12-01', '2026-12-31', 'OPEN', $2::uuid)`,
        [finPeriodId, ACTOR_ADMIN.app],
      );

      // Vendor Finance debt 15,000,000 VND (overdue due_date 2026-12-05) - partial payment 5,000,000 VND = 10,000,000 VND payable & overdue
      await db.query(
        `insert into public.vendor_finance_entries (
           entry_id, vendor_id, partner_kind, vendor_sequence, entry_type,
           amount_minor, balance_delta_minor, balance_before_minor, balance_after_minor,
           effective_date, due_date, reason, document_no, vendor_display_name_snapshot,
           created_by_user_id, created_by_display_name_snapshot, idempotency_key, request_fingerprint,
           ledger_scope, project_id, project_display_name_snapshot,
           responsible_accountant_user_id, responsible_accountant_display_name_snapshot,
           contract_type, period_id
         ) values
           ($1::uuid, $3, 'VENDOR', 1, 'DEBT_RECORDED',
            15000000, 15000000, 0, 15000000,
            '2026-12-02', '2026-12-05', 'Công nợ đợt 1', 'VFIN-2026-000001', 'Vendor Đại Phát',
            $5::uuid, 'Trần Quản Trị', $6::uuid, repeat('1', 64),
            'PROJECT_ACCOUNTANT', $4, 'Compal Vĩnh Phúc',
            $5::uuid, 'Trần Quản Trị',
            'SEASONAL', $7::uuid),
           ($2::uuid, $3, 'VENDOR', 2, 'PAYMENT_RECORDED',
            5000000, -5000000, 15000000, 10000000,
            '2026-12-08', null, 'Thanh toán đợt 1', 'VFIN-2026-000002', 'Vendor Đại Phát',
            $5::uuid, 'Trần Quản Trị', $8::uuid, repeat('2', 64),
            'PROJECT_ACCOUNTANT', $4, 'Compal Vĩnh Phúc',
            $5::uuid, 'Trần Quản Trị',
            'SEASONAL', $7::uuid)`,
        [nextUuid(), nextUuid(), VENDOR_A, PRJ_COMPAL, ACTOR_ADMIN.app, nextUuid(), finPeriodId, nextUuid()],
      );

      // Salary Advance requests on Compal (1 OPEN 2,000,000 VND + 1 APPROVED/PENDING_REVIEW 3,500,000 VND with secret bank snapshot)
      const saEvId = nextUuid();
      const saReqApproved = nextUuid();
      await db.query(
        `insert into public.salary_advance_requests (
           request_id, project_id, worker_entry_id, requested_amount_vnd, initial_content,
           request_state, evidence_review_state, created_by_user_id, last_actor_user_id,
           created_at, payment_method, payment_destination_snapshot
         ) values (
           $1::uuid, $2, $3::uuid, 2000000, 'Ứng lương SecretWorkerPII 998877665544',
           'OPEN', 'NOT_UPLOADED', $4::uuid, $4::uuid,
           '2026-12-12T03:00:00Z', 'BANK_TRANSFER', '{"institution_name":"Vietcombank","account_number":"998877665544","account_number_masked":"********5544","account_holder_name":"SecretWorkerPII","normalized_holder_name":"SECRETWORKERPII"}'::jsonb
         )`,
        [nextUuid(), PRJ_COMPAL, homeMultiEntry, USER_HUY.app],
      );
      await db.query(
        `insert into public.salary_advance_requests (
           request_id, project_id, worker_entry_id, requested_amount_vnd, initial_content,
           request_state, evidence_review_state, decided_by_user_id, decided_at,
           current_evidence_version, current_evidence_event_id,
           current_evidence_storage_key, current_evidence_mime_type, current_evidence_size_bytes,
           current_evidence_checksum_sha256, current_evidence_uploaded_by_user_id, current_evidence_uploaded_at,
           created_by_user_id, last_actor_user_id, created_at, payment_method, payment_destination_snapshot
         ) values (
           $1::uuid, $2, $3::uuid, 3500000, 'Ứng lương đã duyệt SecretWorkerPII',
           'APPROVED', 'PENDING_REVIEW', $4::uuid, '2026-12-13T04:00:00Z',
           1, $5::uuid,
           $6, 'image/jpeg', 54321,
           repeat('9', 64), $7::uuid, '2026-12-13T05:00:00Z',
           $7::uuid, $7::uuid, '2026-12-13T02:00:00Z', 'BANK_TRANSFER', '{"institution_name":"Vietcombank","account_number":"998877665544","account_number_masked":"********5544","account_holder_name":"SecretWorkerPII","normalized_holder_name":"SECRETWORKERPII"}'::jsonb
         )`,
        [
          saReqApproved,
          PRJ_COMPAL,
          homeMultiEntry,
          ACTOR_ADMIN.app,
          saEvId,
          `salary-advance/requests/${saReqApproved}/evidence/${saEvId}`,
          USER_HUY.app,
        ],
      );
      await db.query("commit");
    } catch (err) {
      await db.query("rollback").catch(() => {});
      throw err;
    }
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
      await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  });

  it("1. Passes all 4 PUBLIC & Extension Audit queries + Zero-PII column privilege audit on bot_reporting_owner", async () => {
    // Query 1: Relations accessible by n8n_bi_reader MUST be 0 rows
    const { rows: q1 } = await db.query(`
      SELECT n.nspname, c.relname, c.relkind
        FROM pg_catalog.pg_class c
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
         AND n.nspname NOT LIKE 'pg_%'
         AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
         AND (
           (c.relkind <> 'S' AND (
             pg_catalog.has_table_privilege('n8n_bi_reader', c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
             OR pg_catalog.has_any_column_privilege('n8n_bi_reader', c.oid, 'SELECT, INSERT, UPDATE, REFERENCES')
           ))
           OR (c.relkind = 'S' AND pg_catalog.has_sequence_privilege('n8n_bi_reader', c.oid, 'USAGE, SELECT, UPDATE'))
         )
       ORDER BY 1, 2
    `);
    assert.deepEqual(q1, [], "Audit Query 1: n8n_bi_reader must have 0 accessible relations");

    // Query 2: Executable routines for n8n_bi_reader MUST be ONLY the exact 2 RPCs
    const { rows: q2 } = await db.query(`
      SELECT n.nspname,
             p.oid::pg_catalog.regprocedure::text AS routine_signature,
             p.prosecdef
        FROM pg_catalog.pg_proc p
        JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
         AND n.nspname NOT LIKE 'pg_%'
         AND pg_catalog.has_schema_privilege('n8n_bi_reader', n.oid, 'USAGE')
         AND pg_catalog.has_function_privilege('n8n_bi_reader', p.oid, 'EXECUTE')
       ORDER BY 1, 2
    `);
    assert.deepEqual(q2, [
      { nspname: "bot_reporting", routine_signature: "bot_reporting.executive_query_v1(text,jsonb)", prosecdef: true },
      { nspname: "bot_reporting", routine_signature: "bot_reporting.recruitment_summary_v1(date,date,text)", prosecdef: true },
    ]);

    // Query 3: Schema USAGE MUST be true ONLY on bot_reporting
    const { rows: q3 } = await db.query(`
      SELECT n.nspname AS schema_name,
             pg_catalog.has_schema_privilege('n8n_bi_reader', n.oid, 'USAGE') AS reader_can_use_schema
        FROM pg_catalog.pg_namespace n
       WHERE n.nspname IN ('net', 'vault', 'pgsodium', 'extensions', 'graphql', 'graphql_public', 'realtime', 'storage', 'auth', 'public', 'bot_reporting')
       ORDER BY 1
    `);
    for (const row of q3) {
      assert.equal(
        row.reader_can_use_schema,
        row.schema_name === "bot_reporting",
        `Audit Query 3: unexpected USAGE=${row.reader_can_use_schema} on schema ${row.schema_name}`,
      );
    }

    // Query 4: reader_has_temp = false, membership_count = 0
    const {
      rows: [q4],
    } = await db.query(`
      SELECT pg_catalog.has_database_privilege('n8n_bi_reader', pg_catalog.current_database(), 'TEMP') AS reader_has_temp,
             (SELECT count(*)::integer FROM pg_catalog.pg_auth_members WHERE member = 'n8n_bi_reader'::pg_catalog.regrole) AS membership_count
    `);
    assert.deepEqual(q4, { reader_has_temp: false, membership_count: 0 });

    // Query 5: Zero-PII column privileges on bot_reporting_owner
    const { rows: piiCols } = await db.query(`
      SELECT table_name, column_name
        FROM information_schema.column_privileges
       WHERE grantee = 'bot_reporting_owner'
         AND (
           (table_name = 'direct_entries' AND column_name IN ('worker_details', 'general_note', 'employee_code'))
           OR (table_name = 'worker_profiles' AND column_name IN ('display_name', 'display_name_norm', 'national_id_normalized', 'national_id_kind', 'phone', 'address', 'date_of_birth'))
           OR table_name IN ('direct_entry_payments', 'worker_accounts', 'crm_contact_phones', 'crm_conversation_messages', 'recruitment_job_applications')
           OR (table_name = 'salary_advance_requests' AND column_name IN ('worker_entry_id', 'initial_content', 'payment_destination_snapshot'))
           OR (table_name = 'crm_contacts' AND column_name IN ('full_name', 'full_name_norm', 'full_name_folded', 'birth_year', 'area_text', 'demand_note'))
           OR (table_name = 'organization_persons' AND column_name IN ('phone', 'contact_email', 'address'))
           OR (table_name IN ('attendance_checkins', 'attendance_branches') AND column_name IN ('latitude', 'longitude', 'address_hint', 'address'))
           OR (table_name = 'direct_entry_projects' AND column_name IN ('location_latitude', 'location_longitude', 'operational_notes'))
           OR (table_name = 'recruitment_project_briefs' AND column_name = 'manager_phone')
         )
    `);
    assert.deepEqual(piiCols, [], "bot_reporting_owner must hold ZERO privileges on PII/GPS/bank columns");
  });

  it("2. Domain 1 (recruitment_analytics): KPI parity, fuzzy search, include_zero, and compare_previous_period", async () => {
    const res = await execQuery("recruitment_analytics", {
      from_date: "2026-12-01",
      to_date: "2026-12-10",
      group_by: "project",
      include_zero: true,
      compare_previous_period: true,
    });
    assertZeroPiiLeak(res, "recruitment_analytics.project");

    // Confirmed KPI hires in [2026-12-01, 2026-12-10]:
    //   Compal: 12-02 (hrp_direct Ads ZALO_OA) + 12-03 (hrp_ctv) + 12-06 (vendor) = 3 (12-07 PENDING excluded!)
    //   We Sum: 12-05 (TEMPORARY_LOAN +1 KPI) = 1
    //   Inno: 0 (active zero-hire project!)
    //   Prior window [2026-11-21, 2026-11-30]: 1 hire on 11-25
    assert.equal(res.summary.total_hired, 4);
    assert.equal(res.summary.temporary_loan_hired_count, 1);
    assert.deepEqual(res.summary.by_channel, {
      hrp_direct: 2,
      hrp_direct_self: 1,
      hrp_direct_ads: 1,
      ads_zalo_oa: 1,
      ads_facebook: 0,
      hrp_ctv: 1,
      vendor: 1,
    });
    assert.equal(res.summary.zero_hire_entities_count, 1);
    assert.equal(res.zero_hire_items.length, 1);
    assert.equal(res.zero_hire_items[0].display_name, "Inno Bắc Ninh");
    assert.equal(res.previous_period.from_date, "2026-11-21");
    assert.equal(res.previous_period.to_date, "2026-11-30");
    assert.equal(res.previous_period.total_hired, 1);
    assert.equal(res.previous_period.delta_hired, 3);
    assert.equal(res.previous_period.delta_pct, 300);

    // Zero-hire active HRP recruiting staff
    const recZero = await execQuery("recruitment_analytics", {
      from_date: "2026-12-01",
      to_date: "2026-12-10",
      group_by: "recruiter",
      include_zero: true,
    });
    assertZeroPiiLeak(recZero, "recruitment_analytics.recruiter_zero");
    assert.ok(
      recZero.zero_hire_items.some((r) => r.display_name === "Lê Thị Chưa Tuyển"),
      "include_zero=true on group_by=recruiter must surface active 0-hire HRP recruiter",
    );

    // Fuzzy search "compal"
    const compalOnly = await execQuery("recruitment_analytics", {
      from_date: "2026-12-01",
      to_date: "2026-12-10",
      group_by: "project",
      search: "compal",
    });
    assert.equal(compalOnly.summary.total_hired, 3);
  });

  it("3. Domain 2 (workforce_snapshot): Compal headcount, Team dual perspectives, digit boundaries, and multi_project_workers (0 PII)", async () => {
    const compal = await execQuery("workforce_snapshot", {
      search: "compal",
      group_by: "project",
      from_date: "2026-12-01",
      to_date: "2026-12-10",
    });
    assertZeroPiiLeak(compal, "workforce_snapshot.compal");
    // Compal episodes as of 2026-12-10:
    //   11-25 ON CONFIRMED, 12-02 ON CONFIRMED, 12-06 ON CONFIRMED, 12-07 ON PENDING => working_on_total=4 (confirmed=3, pending=1)
    //   12-03 OFF on 12-09 (personal_or_family) => off_in_period=1
    assert.equal(compal.summary.working_on_total, 4);
    assert.equal(compal.summary.working_on_confirmed, 3);
    assert.equal(compal.summary.working_on_pending_confirmation, 1);
    assert.equal(compal.summary.off_in_period, 1);
    assert.equal(compal.summary.leave_reasons_in_period.personal_or_family, 1);

    // Team search: "Team 1" must NOT match "Team 10"; "nhóm 5" & "tem 5" MUST match "Team 5" and NOT "Team 15"
    const team1 = await execQuery("workforce_snapshot", {
      search: "nhóm 1",
      group_by: "team",
      from_date: "2026-12-01",
      to_date: "2026-12-10",
    });
    assertZeroPiiLeak(team1, "workforce_snapshot.team1");
    assert.equal(team1.by_managed_or_scoped_projects.length, 1);
    assert.equal(team1.by_managed_or_scoped_projects[0].team_name, "Team 1");
    // Team 1 scopes Compal (4 ON) + We Sum (1 ON TEMPORARY_LOAN) = 5 ON total
    assert.equal(team1.by_managed_or_scoped_projects[0].working_on_total, 5);
    assert.equal(team1.by_managed_or_scoped_projects[0].working_temporary_loan, 1);
    // By Team 1 recruiters directly: 11-25 ON + 12-07 ON PENDING = 2 ON
    assert.equal(team1.by_team_recruiters[0].working_on_total, 2);

    const team5 = await execQuery("workforce_snapshot", {
      search: "tem 5",
      group_by: "team",
      from_date: "2026-12-01",
      to_date: "2026-12-10",
    });
    assert.equal(team5.by_team_recruiters.length, 1);
    assert.equal(team5.by_team_recruiters[0].team_name, "Team 5");
    assert.equal(team5.by_team_recruiters[0].working_on_total, 2);

    // Multi-project workers: returns NLD-0000777 & project names ONLY (0 worker names/CCCD/phones!)
    const multi = await execQuery("workforce_snapshot", {
      group_by: "multi_project_workers",
      from_date: "2026-12-01",
      to_date: "2026-12-10",
    });
    assertZeroPiiLeak(multi, "workforce_snapshot.multi");
    assert.equal(multi.summary.multi_project_workers_count, 1);
    assert.deepEqual(multi.items, [
      {
        worker_code: "NLD-0000777",
        active_projects_count: 2,
        active_episodes_count: 2,
        has_temporary_loan: true,
        projects: ["Compal Vĩnh Phúc", "We Sum"],
      },
    ]);
  });

  it("4. Domain 3 (org_and_project_directory): wisum/we sum/wesum fuzzy match, PM Quang Huy, Team 5 members, Vendors, and Open Posts", async () => {
    for (const variant of ["wisum", "we sum", "wesum"]) {
      const prj = await execQuery("org_and_project_directory", {
        topic: "projects",
        search: variant,
        from_date: "2026-12-01",
        to_date: "2026-12-10",
      });
      assertZeroPiiLeak(prj, `org_and_project_directory.projects.${variant}`);
      assert.equal(prj.items.length, 1, `fuzzy variant "${variant}" must match We Sum`);
      assert.equal(prj.items[0].project_name, "We Sum");
      assert.equal(prj.items[0].managers[0].manager_name, "Nguyễn Quang Huy");
      assert.equal(prj.items[0].working_on_count, 1);
      assert.equal(prj.items[0].period_hired_count, 1);
    }

    const mgr = await execQuery("org_and_project_directory", {
      topic: "managers",
      search: "nguyễn quang huy",
      from_date: "2026-12-01",
      to_date: "2026-12-10",
    });
    assertZeroPiiLeak(mgr, "org_and_project_directory.managers");
    assert.equal(mgr.items.length, 1);
    assert.equal(mgr.items[0].managed_projects_count, 2);
    assert.equal(mgr.items[0].total_working_on_count, 5);
    assert.equal(mgr.items[0].total_period_hired_count, 4);

    const tm5 = await execQuery("org_and_project_directory", {
      topic: "teams",
      search: "nhóm 5",
      from_date: "2026-12-01",
      to_date: "2026-12-10",
    });
    assertZeroPiiLeak(tm5, "org_and_project_directory.teams");
    assert.equal(tm5.items.length, 1);
    assert.equal(tm5.items[0].team_name, "Team 5");
    assert.equal(tm5.items[0].leaders[0].leader_name, "Phạm Thị Sâm");
    assert.equal(tm5.items[0].active_members_count, 2);

    const vnds = await execQuery("org_and_project_directory", {
      topic: "vendors",
      from_date: "2026-12-01",
      to_date: "2026-12-10",
    });
    assertZeroPiiLeak(vnds, "org_and_project_directory.vendors");
    assert.equal(vnds.summary.active_vendors_count, 1);
    assert.equal(vnds.items[0].vendor_name, "Vendor Đại Phát");

    const posts = await execQuery("org_and_project_directory", {
      topic: "recruitment_posts",
    });
    assertZeroPiiLeak(posts, "org_and_project_directory.recruitment_posts");
    assert.equal(posts.summary.published_open_count, 1);
    assert.equal(posts.items[0].project_name, "We Sum");
    assert.equal(posts.items[0].expected_headcount, 150);
  });

  it("5. Domain 4 (hrp_attendance_and_leave): check-ins, late > 08:00, missing check-in, sampt.td latest (0 GPS), and leave", async () => {
    const att = await execQuery("hrp_attendance_and_leave", {
      date: "2026-12-14",
      late_after_hhmm: "08:00",
    });
    assertZeroPiiLeak(att, "hrp_attendance_and_leave.overview");
    assert.equal(att.summary.active_hrp_staff_count, 4);
    assert.equal(att.summary.checked_in_staff_count, 2);
    assert.equal(att.summary.on_time_staff_count, 1);
    assert.equal(att.summary.late_staff_count, 1);
    assert.equal(att.summary.not_checked_in_staff_count, 2);
    assert.equal(att.summary.not_checked_in_without_approved_leave_count, 1); // Linh has APPROVED leave; Nobita does not
    assert.equal(att.summary.approved_leave_on_date_count, 1);
    assert.equal(att.summary.pending_leave_inbox_total_count, 1);
    assert.equal(att.late_items[0].staff_name, "Nguyễn Quang Huy");
    assert.equal(att.late_items[0].minutes_after_threshold, 25);

    const samLatest = await execQuery("hrp_attendance_and_leave", {
      date: "2026-12-14",
      search: "sampt.td",
    });
    assertZeroPiiLeak(samLatest, "hrp_attendance_and_leave.sampt");
    assert.equal(samLatest.staff_latest_checkins.length, 1);
    assert.equal(samLatest.staff_latest_checkins[0].account_display_name, "sampt.td");
    assert.equal(samLatest.staff_latest_checkins[0].location_name, "Chi nhánh Vĩnh Phúc");
    assert.equal(samLatest.staff_latest_checkins[0].distance_status, "COMPUTED");
  });

  it("6. Domain 5 (work_reports_digest): daily overview & nobita6986 sanitized <= 500 char snippet", async () => {
    const ov = await execQuery("work_reports_digest", {
      date: "2026-12-14",
      mode: "overview",
    });
    assertZeroPiiLeak(ov, "work_reports_digest.overview");
    assert.equal(ov.summary.total_obligations, 2);
    assert.equal(ov.summary.submitted_total_count, 1);
    assert.equal(ov.summary.submitted_on_time_count, 1);
    assert.equal(ov.summary.missing_total_count, 1);
    assert.equal(ov.missing_items[0].staff_name, "Phạm Thị Sâm");

    const detail = await execQuery("work_reports_digest", {
      date: "2026-12-14",
      search: "nobita6986",
      mode: "staff_detail",
    });
    assertZeroPiiLeak(detail, "work_reports_digest.staff_detail");
    assert.equal(detail.staff_reports.length, 1);
    const snippet = detail.staff_reports[0].summary_snippet;
    assert.ok(snippet.length > 0 && snippet.length <= 500, `snippet length must be <= 500, got ${snippet.length}`);
    assert.ok(snippet.includes("[REDACTED]"), "embedded 10-digit phone and 12-digit CCCD must be redacted");
    assert.ok(snippet.includes("Số ứng viên phỏng vấn: 14"), "schema field labels must be rendered");
  });

  it("7. Domain 6 (crm_funnel_summary) & Domain 7 (finance_executive_summary): exact metrics with zero candidate/worker PII or bank accounts", async () => {
    const crm = await execQuery("crm_funnel_summary", {
      from_date: "2026-12-01",
      to_date: "2026-12-14",
    });
    assertZeroPiiLeak(crm, "crm_funnel_summary");
    assert.equal(crm.new_leads_in_period.lead_sources_captured_total, 2);
    assert.equal(crm.new_leads_in_period.by_source_channel.FACEBOOK, 1);
    assert.equal(crm.new_leads_in_period.by_source_channel.ZALO_OA, 1);
    assert.equal(crm.pool_and_queue_live.common_pool_queued_count, 1);
    assert.equal(crm.pool_and_queue_live.active_assigned_count, 1);
    assert.equal(crm.pool_and_queue_live.overdue_care_count, 1);
    assert.equal(crm.funnel_in_period.ads_hired_in_period.zalo_oa, 1);
    assert.equal(crm.by_staff[0].staff_name, "Phạm Thị Sâm");
    assert.equal(crm.by_staff[0].overdue_care_count, 1);

    const fin = await execQuery("finance_executive_summary", {
      topic: "all",
      from_date: "2026-12-01",
      to_date: "2026-12-14",
    });
    assertZeroPiiLeak(fin, "finance_executive_summary");
    assert.equal(fin.currency, "VND");
    assert.equal(fin.vendor_finance.summary.total_current_payable_vnd, 10000000);
    assert.equal(fin.vendor_finance.summary.overdue_payable_vnd, 10000000);
    assert.equal(fin.vendor_finance.summary.period_debt_added_vnd, 15000000);
    assert.equal(fin.vendor_finance.summary.period_paid_or_reduced_vnd, 5000000);
    assert.equal(fin.vendor_finance.by_accounting_period[0].period_code, "2026-12");
    assert.equal(fin.salary_advance.live_queue_summary.open_pending_approval_count, 1);
    assert.equal(fin.salary_advance.live_queue_summary.open_pending_approval_amount_vnd, 2000000);
    assert.equal(fin.salary_advance.live_queue_summary.approved_pending_evidence_review_count, 1);
    assert.equal(fin.salary_advance.live_queue_summary.approved_pending_evidence_review_amount_vnd, 3500000);
  });

  it("8. Strict 22023 parameter guardrails and 42501 direct table/helper denials as n8n_bi_reader", async () => {
    const invalid22023 = [
      { call: () => botClient.query("select bot_reporting.executive_query_v1(null, '{}'::jsonb)"), re: /BOT_INVALID_DOMAIN/ },
      { call: () => execQuery("unknown_domain", {}), re: /BOT_INVALID_DOMAIN/ },
      { call: () => execQuery("workforce_snapshot'; drop table public.direct_entries;--", {}), re: /BOT_INVALID_DOMAIN/ },
      { call: () => botClient.query("select bot_reporting.executive_query_v1('workforce_snapshot', null)"), re: /BOT_INVALID_PARAMS/ },
      { call: () => botClient.query("select bot_reporting.executive_query_v1('workforce_snapshot', '[]'::jsonb)"), re: /BOT_INVALID_PARAMS/ },
      { call: () => execQuery("workforce_snapshot", { evil_key: 1 }), re: /BOT_UNKNOWN_PARAM_KEY/ },
      { call: () => execQuery("recruitment_analytics", { from_date: "2026-12-01" }), re: /BOT_INVALID_DATE_RANGE/ },
      { call: () => execQuery("recruitment_analytics", { from_date: "2026-02-30", to_date: "2026-03-01" }), re: /BOT_INVALID_DATE_RANGE/ },
      { call: () => execQuery("recruitment_analytics", { from_date: "2026-12-15", to_date: "2026-12-01" }), re: /BOT_INVALID_DATE_RANGE/ },
      { call: () => execQuery("recruitment_analytics", { from_date: "2025-01-01", to_date: "2026-01-05" }), re: /BOT_DATE_RANGE_EXCEEDED/ },
      { call: () => execQuery("recruitment_analytics", { from_date: "2026-12-01", to_date: "2026-12-10", provider: "bad" }), re: /BOT_INVALID_PROVIDER/ },
      { call: () => execQuery("workforce_snapshot", { group_by: "raw_workers" }), re: /BOT_INVALID_GROUP_BY/ },
      { call: () => execQuery("org_and_project_directory", { topic: "worker_pii" }), re: /BOT_INVALID_TOPIC/ },
      { call: () => execQuery("hrp_attendance_and_leave", { late_after_hhmm: "25:00" }), re: /BOT_INVALID_TIME_FORMAT/ },
      { call: () => execQuery("work_reports_digest", { mode: "raw_dump" }), re: /BOT_INVALID_MODE/ },
      { call: () => execQuery("work_reports_digest", { limit: 51 }), re: /BOT_INVALID_LIMIT/ },
      { call: () => execQuery("workforce_snapshot", { limit: 0 }), re: /BOT_INVALID_LIMIT/ },
      { call: () => execQuery("workforce_snapshot", { limit: 101 }), re: /BOT_INVALID_LIMIT/ },
      { call: () => execQuery("crm_funnel_summary", { source_channel: "TIKTOK" }), re: /BOT_INVALID_SOURCE_CHANNEL/ },
      { call: () => execQuery("workforce_snapshot", { search: "a".repeat(121) }), re: /BOT_INVALID_SEARCH/ },
      { call: () => execQuery("workforce_snapshot", { search: "bad\u0007char" }), re: /BOT_INVALID_SEARCH/ },
      { call: () => execQuery("workforce_snapshot", { search: "bad\nchar" }), re: /BOT_INVALID_SEARCH/ },
    ];

    for (const tc of invalid22023) {
      await assert.rejects(
        tc.call,
        (err) => err?.code === "22023" && tc.re.test(err.message),
        `expected 22023 matching ${tc.re}`,
      );
    }

    const denied42501 = [
      "select * from public.direct_entries limit 1",
      "select * from public.worker_profiles limit 1",
      "select * from public.direct_entry_payments limit 1",
      "select * from public.crm_contacts limit 1",
      "select * from public.crm_contact_phones limit 1",
      "select * from public.organization_persons limit 1",
      "select * from public.attendance_checkins limit 1",
      "select * from public.salary_advance_requests limit 1",
      "select bot_reporting._norm_words('compal')",
      "select bot_reporting._fuzzy_match('We Sum', 'wisum')",
      "select bot_reporting._fuzzy_match_norm('We Sum', 'wesum', 'wesum')",
      "set role bot_reporting_owner",
    ];
    for (const sql of denied42501) {
      await assert.rejects(
        () => botClient.query(sql),
        (err) => err?.code === "42501",
        `n8n_bi_reader must receive 42501 on: ${sql}`,
      );
    }
  });

  it("9. UAT-scale performance benchmark (5,000+ entries, 7,500+ status events, 2,000+ CRM/work-report rows): all 7 domains & fuzzy searches < 500 ms", async (t) => {
    await db.query("begin");
    try {
      await db.query("alter table public.direct_entries disable trigger user");
      await db.query("alter table public.direct_entry_submissions disable trigger user");
      await db.query("alter table public.direct_entry_employment_status_events disable trigger user");
      await db.query("alter table public.work_report_obligations disable trigger user");
      await db.query("alter table public.crm_contacts disable trigger user");
      await db.query("alter table public.crm_care_cycles disable trigger user");

      await db.query(
        `with batch as (
           select
             g,
             pg_catalog.gen_random_uuid() as entry_id,
             pg_catalog.gen_random_uuid() as sub_id,
             pg_catalog.gen_random_uuid() as cand_id,
             pg_catalog.gen_random_uuid() as ev_on_id,
             pg_catalog.gen_random_uuid() as ev_off_id,
             case
               when g % 3 = 0 then $1::text
               when g % 3 = 1 then $2::text
               else $3::text
             end as project_id,
             case when g % 2 = 0 then $4::uuid else $5::uuid end as rec_id,
             case when g % 2 = 0 then $6::uuid else $7::uuid end as team_id,
             ('2026-01-01'::date + (g % 340)) as work_date
           from pg_catalog.generate_series(1, 5000) as g
         ),
         ins_cand as (
           insert into public.direct_entry_candidates (candidate_id)
           select b.cand_id from batch b
         ),
         ins_sub as (
           insert into public.direct_entry_submissions (
             submission_id, created_by_user_id, state, submitted_at, version
           )
           select b.sub_id, $8::uuid, 'SUBMITTED', now(), 1
           from batch b
         ),
         ins_entries as (
           insert into public.direct_entries (
             entry_id, submission_id, candidate_id, created_by_user_id, project_id, first_work_date,
             employee_code, worker_details, recruiter_id, team_id, provider_type,
             labor_type, intake_confirmation_status, assignment_kind,
             counts_for_recruitment_kpi, loan_counts_for_recruitment_kpi
           )
           select
             b.entry_id,
             b.sub_id,
             b.cand_id,
             $8::uuid,
             b.project_id,
             b.work_date,
             'hrp-2026-' || pg_catalog.lpad((900000 + b.g)::text, 6, '0'),
             '{"display_name":"PerfWorker","date_of_birth":{"state":"unknown"},"national_id":{"state":"unknown"},"address":{"state":"unknown"},"phone":{"state":"unknown"}}'::jsonb,
             b.rec_id,
             b.team_id,
             'hrp',
             'TEMPORARY',
             'CONFIRMED',
             'STANDARD',
             true,
             true
           from batch b
         ),
         ins_ev_on as (
           insert into public.direct_entry_employment_status_events (
             event_id, entry_id, status, effective_date, version, actor_user_id
           )
           select b.ev_on_id, b.entry_id, 'ON', b.work_date, 1, $8::uuid
           from batch b
         )
         insert into public.direct_entry_employment_status_events (
           event_id, entry_id, status, effective_date, leave_date, leave_reason_text, version, actor_user_id
         )
         select
           b.ev_off_id,
           b.entry_id,
           'OFF',
           b.work_date + 5,
           b.work_date + 5,
           'Về quê việc gia đình',
           2,
           $8::uuid
         from batch b
         where b.g % 2 = 0`,
        [PRJ_COMPAL, PRJ_WESUM, PRJ_INNO, REC_HUY, REC_SAM, TEAM_1, TEAM_5, ACTOR_ADMIN.app],
      );

      await db.query(
        `with crm_batch as (
           select
             g,
             pg_catalog.gen_random_uuid() as contact_id,
             pg_catalog.gen_random_uuid() as cycle_id
           from pg_catalog.generate_series(1, 2000) as g
         ),
         ins_contacts as (
           insert into public.crm_contacts (
             contact_id, full_name, full_name_norm, full_name_folded, desired_project_id, do_not_contact
           )
           select
             cb.contact_id,
             'Perf Candidate ' || cb.g,
             'perf candidate ' || cb.g,
             'perf candidate ' || cb.g,
             case when cb.g % 2 = 0 then $1::text else $2::text end,
             false
           from crm_batch cb
         )
         insert into public.crm_care_cycles (
           care_cycle_id, contact_id, queue_state, stage, assigned_app_user_id, assigned_person_id,
           latest_source_channel, acquisition_source_channel, target_project_id, archived_to_stop_care, created_at
         )
         select
           cb.cycle_id,
           cb.contact_id,
           case when cb.g % 3 = 0 then 'QUEUED' else 'ASSIGNED' end,
           'NEW',
           case when cb.g % 3 = 0 then null else $3::uuid end,
           case when cb.g % 3 = 0 then null else $4::uuid end,
           case when cb.g % 2 = 0 then 'FACEBOOK' else 'ZALO_OA' end,
           case when cb.g % 2 = 0 then 'FACEBOOK' else 'ZALO_OA' end,
           case when cb.g % 2 = 0 then $1::text else $2::text end,
           false,
           '2026-12-05T02:00:00Z'::timestamptz
         from crm_batch cb`,
        [PRJ_COMPAL, PRJ_WESUM, USER_SAM.app, USER_SAM.personId],
      );

      const {
        rows: [wrRef],
      } = await db.query(
        "select template_id, template_version_id, assignment_id from public.work_report_obligations limit 1",
      );
      await db.query(
        `insert into public.work_report_obligations (
           obligation_id, template_id, template_version_id, assignment_id, assignee_app_user_id,
           snapshot_team_id, snapshot_team_code, snapshot_team_display_name,
           period_type, period_key, period_start_date, period_end_date, due_at, is_mandatory, obligation_status
         )
         select
           pg_catalog.gen_random_uuid(),
           $1::uuid,
           $2::uuid,
           $3::uuid,
           case when g % 2 = 0 then $4::uuid else $5::uuid end,
           $6::uuid,
           'TEAM_5',
           'Team 5',
           'DAILY',
           '2026-perf-' || g::text,
           ('2026-01-01'::date + (g % 340)),
           ('2026-01-01'::date + (g % 340)),
           '2026-12-14T11:00:00Z'::timestamptz,
           true,
           'ACTIVE'
         from pg_catalog.generate_series(1, 2100) as g`,
        [wrRef.template_id, wrRef.template_version_id, wrRef.assignment_id, USER_NOBITA.app, USER_SAM.app, TEAM_5],
      );

      await db.query("alter table public.direct_entries enable trigger user");
      await db.query("alter table public.direct_entry_submissions enable trigger user");
      await db.query("alter table public.direct_entry_employment_status_events enable trigger user");
      await db.query("alter table public.work_report_obligations enable trigger user");
      await db.query("alter table public.crm_contacts enable trigger user");
      await db.query("alter table public.crm_care_cycles enable trigger user");
      await db.query("commit");
    } catch (err) {
      await db.query("rollback").catch(() => {});
      throw err;
    }

    await db.query(
      "analyze public.direct_entries, public.direct_entry_submissions, public.direct_entry_employment_status_events, public.work_report_obligations, public.crm_contacts, public.crm_care_cycles",
    );

    // Warm PL/pgSQL plan cache on botClient
    await execQuery("workforce_snapshot", { group_by: "project" });

    const benchmarkProbes = [
      {
        label: "workforce_snapshot(project, search='compal') [UAT #117 blocker 1]",
        domain: "workforce_snapshot",
        params: { group_by: "project", search: "compal" },
      },
      {
        label: "recruitment_analytics(project, 2026 YTD, search='compal') [UAT #117 blocker 2]",
        domain: "recruitment_analytics",
        params: { from_date: "2026-01-01", to_date: "2026-12-14", group_by: "project", search: "compal" },
      },
      {
        label: "recruitment_analytics(team, 2026 YTD, search='tem 5') [UAT #117 blocker 3]",
        domain: "recruitment_analytics",
        params: { from_date: "2026-01-01", to_date: "2026-12-14", group_by: "team", search: "tem 5" },
      },
      {
        label: "workforce_snapshot(project, no search)",
        domain: "workforce_snapshot",
        params: { group_by: "project", from_date: "2026-01-01", to_date: "2026-12-14" },
      },
      {
        label: "org_and_project_directory(projects, search='wisum')",
        domain: "org_and_project_directory",
        params: { topic: "projects", search: "wisum", from_date: "2026-01-01", to_date: "2026-12-14" },
      },
      {
        label: "hrp_attendance_and_leave(search='sampt.td')",
        domain: "hrp_attendance_and_leave",
        params: { date: "2026-12-14", search: "sampt.td" },
      },
      {
        label: "work_reports_digest(2026 YTD, search='nobita6986', staff_detail)",
        domain: "work_reports_digest",
        params: { from_date: "2026-01-01", to_date: "2026-12-14", search: "nobita6986", mode: "staff_detail" },
      },
      {
        label: "crm_funnel_summary(2026 YTD, search='compal')",
        domain: "crm_funnel_summary",
        params: { from_date: "2026-01-01", to_date: "2026-12-14", search: "compal" },
      },
      {
        label: "finance_executive_summary(all, search='compal')",
        domain: "finance_executive_summary",
        params: { topic: "all", from_date: "2026-01-01", to_date: "2026-12-14", search: "compal" },
      },
    ];

    const timings = [];
    for (const probe of benchmarkProbes) {
      const t0 = performance.now();
      const res = await execQuery(probe.domain, probe.params);
      const elapsedMs = Math.round((performance.now() - t0) * 10) / 10;
      assert.equal(res.schema_version, "bot_reporting.executive_query.v1");
      assert.ok(
        elapsedMs < 500,
        `[${probe.label}] must finish in < 500 ms at UAT scale, took ${elapsedMs} ms`,
      );
      timings.push(`${probe.label}: ${elapsedMs} ms`);
    }
    t.diagnostic(`UAT-scale timings -> ${timings.join(" | ")}`);
  });
});
