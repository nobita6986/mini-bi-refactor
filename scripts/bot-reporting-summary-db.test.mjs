/**
 * Real PostgreSQL 18 DB integration test for Bot Telegram BI-Auto DB Gate (Option B2):
 *   1. Migration post-state: `n8n_bi_reader` & `bot_reporting_owner` created in NOLOGIN state
 *      with strict least-privilege role attributes, CONNECTION LIMIT 5, and role GUCs.
 *   2. 100% KPI parity between `bot_reporting.recruitment_summary_v1` (executed via real TCP
 *      login as `n8n_bi_reader` after test-scoped `ALTER ROLE n8n_bi_reader LOGIN`) and
 *      `public.direct_entry_reporting_overview` (`ALL` scope admin) across:
 *        - Standard CONFIRMED (`hrp_direct`, `hrp_ctv`, `vendor`), including peak_date tie-break
 *        - PENDING standard intake & PENDING temporary loan (excluded)
 *        - +1 KPI TEMPORARY_LOAN (included)
 *        - 0 KPI TEMPORARY_LOAN (`loan_counts_for_recruitment_kpi = false`, excluded)
 *        - 30-day suppressed TEMPORARY_LOAN (`loan_counts_for_recruitment_kpi = true`,
 *          `counts_for_recruitment_kpi = false`, excluded)
 *        - Rejected TEMPORARY_LOAN (`loan_rejected_at IS NOT NULL`, excluded)
 *        - Voided (`voided_at IS NOT NULL`), soft-deleted (`deleted_at IS NOT NULL`), DRAFT (excluded)
 *        - 4-point VN timezone boundary (`Asia/Ho_Chi_Minh`, UTC+7) on `intake_confirmed_at`
 *        - All 4 providers (`all`, `hrp_direct`, `hrp_ctv`, `vendor`) + normalization & defaults
 *        - Empty date range (`daily_series = []`, `total_hired = 0`, `active_days_count = 0`,
 *          `avg_daily_count = 0`, `peak_daily_count = 0`, `peak_date = null`)
 *        - Non-PII v1 JSON contract (zero PII, zero UUIDs, zero entity/staff names)
 *   3. Negative ACL & kernel-level isolation tests as `n8n_bi_reader` and `bot_reporting_owner`:
 *        - Session GUCs enforced automatically on login (`default_transaction_read_only=on`, etc.)
 *        - Denied (`42501`) on `direct_entries`, `direct_entry_submissions`,
 *          `direct_entry_app_users`, `worker_profiles`, `schema_migrations`,
 *          `direct_entry_reporting_overview`, `SET ROLE bot_reporting_owner`, `SET ROLE service_role`
 *        - Denied (`25006`) on `CREATE TEMP TABLE` in default read-only session
 *        - Denied (`42501`) on `SET default_transaction_read_only = off` + `INSERT`
 *        - `SET statement_timeout = '0'` cannot weaken function-pinned `proconfig` timeouts
 *        - Catalog-wide scan confirming 0 accessible non-system tables/views/sequences and
 *          ONLY `bot_reporting.recruitment_summary_v1(date,date,text)` executable
 *        - Runtime `CONNECTION LIMIT 5` enforcement (`53300` on 6th connection)
 *        - Parameter guardrails (`22023`): `BOT_INVALID_DATE_RANGE`, `BOT_DATE_RANGE_EXCEEDED`,
 *          `BOT_INVALID_PROVIDER` (plus 366-day leap-year acceptance)
 *        - `bot_reporting_owner` denied (`42501`) on `SELECT worker_details FROM public.direct_entries`,
 *          `SELECT *`, `employee_code`, `general_note`, `direct_entry_app_users`, `worker_profiles`,
 *          while narrow RLS strictly filters eligible `direct_entries` and `SUBMITTED` submissions.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { Client } from "pg";

import { runMigrationApply } from "./lib/migration-validation.mjs";

const ROOT = process.cwd();
const MIGRATION_DIR = path.join(ROOT, "supabase", "migrations");
const BOT_MIGRATION = "20261214110000_bot_reporting_recruitment_summary_v1.sql";
const TEST_DB = "bot_reporting_summary_test";

let seq = 1;
let codeSeq = 1;

function nextUuid() {
  return `99810000-0000-4000-8000-${String(seq++).padStart(12, "0")}`;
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
        // log file may not exist yet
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

async function connect(port, { user = "postgres", database = TEST_DB, appName = "bot-reporting-test" } = {}) {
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
    date_of_birth: { state: "provided", value: "1995-05-20" },
    national_id: { state: "provided", value: `001095${String(100000 + idx).slice(-6)}` },
    address: { state: "provided", value: `123 Confidential Street #${idx}` },
    phone: { state: "provided", value: `0909${String(100000 + idx).slice(-6)}` },
  };
}

describe("Bot Telegram BI-Auto DB Gate (Option B2, PG18 Integration)", () => {
  const clients = [];
  let tmpDir = "";
  let pgData = "";
  let pgLog = "";
  let pgCtl = null;
  let port = 0;
  let started = false;
  let db = null;
  let botClient = null;

  const PRJ_A = "prj_bot_alpha";
  const PRJ_B = "prj_bot_beta";
  const VENDOR_ID = "vnd_bot_1";
  const COLLAB_ID = "ctv_bot_1";

  let TEAM_A;
  let TEAM_VENDOR;
  let REC_HRP;
  let REC_VND;
  let ACTOR_ADMIN;

  const seededIds = {
    includedInPeriod: [],
    excludedEntries: [],
    eligibleRlsEntryIds: [],
    submittedSubIds: [],
    draftSubIds: [],
  };

  async function callOverviewAll({ from, to, provider = "all" }) {
    await db.query("begin; set local statement_timeout = '15s'; set local role service_role");
    try {
      const res = await db.query(
        "select public.direct_entry_reporting_overview($1::uuid, $2::uuid, $3::date, $4::date, $5::text) as payload",
        [ACTOR_ADMIN.auth, ACTOR_ADMIN.app, from, to, provider],
      );
      await db.query("commit");
      return res.rows[0].payload;
    } catch (err) {
      await db.query("rollback").catch(() => {});
      throw err;
    }
  }

  async function callBotSummary({ from, to, provider = "all", useDefaultProvider = false }) {
    if (useDefaultProvider) {
      const res = await botClient.query(
        "select bot_reporting.recruitment_summary_v1($1::date, $2::date) as payload",
        [from, to],
      );
      return res.rows[0].payload;
    }
    const res = await botClient.query(
      "select bot_reporting.recruitment_summary_v1($1::date, $2::date, $3::text) as payload",
      [from, to, provider],
    );
    return res.rows[0].payload;
  }

  async function seedEntry({
    projectId = PRJ_A,
    firstWorkDate,
    recruiterId = REC_HRP,
    teamId = TEAM_A,
    providerType = "hrp",
    vendorId = null,
    collaboratorId = null,
    laborType = "TEMPORARY",
    submitted = true,
    existingSubmissionId = null,
    deletedAt = null,
    voidedAt = null,
    intakeConfirmationStatus = "CONFIRMED",
    intakeConfirmedAt = null,
    assignmentKind = "STANDARD",
    loanHomeEntryId = null,
    countsForRecruitmentKpi = true,
    loanCountsForRecruitmentKpi = true,
    loanRejectedAt = null,
    generalNote = "Confidential internal note",
  }) {
    const entryId = nextUuid();
    const subId = existingSubmissionId ?? nextUuid();
    const candId = nextUuid();
    const idx = codeSeq++;
    const year = firstWorkDate.slice(0, 4);
    const code = `hrp-${year}-${String(950000 + idx).slice(-6)}`;

    await db.query("begin");
    try {
      await db.query("insert into public.direct_entry_candidates (candidate_id) values ($1::uuid)", [candId]);
      if (!existingSubmissionId) {
        await db.query(
          "insert into public.direct_entry_submissions (submission_id, created_by_user_id, state, submitted_at, version) values ($1::uuid, $2::uuid, 'DRAFT', null, 1)",
          [subId, ACTOR_ADMIN.app],
        );
      }

      let voidReasonId = null;
      if (voidedAt !== null) {
        voidReasonId = nextUuid();
        await db.query(
          "insert into public.direct_entry_restricted_reasons (reason_id, actor_user_id, reason_text) values ($1::uuid, $2::uuid, 'void bot test entry')",
          [voidReasonId, ACTOR_ADMIN.app],
        );
      }

      await db.query(
        `insert into public.direct_entries (
           entry_id, submission_id, candidate_id, created_by_user_id, project_id, first_work_date,
           employee_code, worker_details, recruiter_id, team_id, provider_type, vendor_id,
           collaborator_id, labor_type, deleted_at, voided_at, voided_by_user_id, void_reason_id,
           intake_confirmation_status, intake_confirmed_at, assignment_kind, loan_home_entry_id,
           counts_for_recruitment_kpi, loan_counts_for_recruitment_kpi, loan_rejected_at, general_note
         ) values (
           $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, $6::date,
           $7, $8::jsonb, $9::uuid, $10::uuid, $11, $12,
           $13, $14, $15::timestamptz, $16::timestamptz, $17::uuid, $18::uuid,
           $19, $20::timestamptz, $21, $22::uuid,
           $23, $24, $25::timestamptz, $26
         )`,
        [
          entryId,
          subId,
          candId,
          ACTOR_ADMIN.app,
          projectId,
          firstWorkDate,
          code,
          JSON.stringify(buildWorkerDetails(`Secret Worker ${idx}`, idx)),
          recruiterId,
          teamId,
          providerType,
          vendorId,
          collaboratorId,
          laborType,
          deletedAt,
          voidedAt,
          voidedAt !== null ? ACTOR_ADMIN.app : null,
          voidReasonId,
          intakeConfirmationStatus,
          intakeConfirmedAt,
          assignmentKind,
          loanHomeEntryId,
          countsForRecruitmentKpi,
          loanCountsForRecruitmentKpi,
          loanRejectedAt,
          generalNote,
        ],
      );

      if (submitted && !existingSubmissionId) {
        await db.query(
          "update public.direct_entry_submissions set state = 'SUBMITTED', submitted_at = now(), version = 2 where submission_id = $1::uuid",
          [subId],
        );
      }

      await db.query("commit");
    } catch (err) {
      await db.query("rollback").catch(() => {});
      throw err;
    }

    if (!existingSubmissionId) {
      if (submitted) seededIds.submittedSubIds.push(subId);
      else seededIds.draftSubIds.push(subId);
    }

    const passesEntryRls =
      deletedAt === null &&
      voidedAt === null &&
      loanRejectedAt === null;
    if (passesEntryRls) {
      seededIds.eligibleRlsEntryIds.push(entryId);
    } else {
      seededIds.excludedEntries.push(entryId);
    }

    return { entryId, subId };
  }

  before(async () => {
    const initdb = binary("initdb");
    pgCtl = binary("pg_ctl");
    assert.ok(initdb && pgCtl, "PostgreSQL 18 initdb/pg_ctl must be available");

    tmpDir = await mkdtemp(path.join(os.tmpdir(), "bot-reporting-pg-"));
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

    const admin = await connect(port, { user: "postgres", database: "postgres", appName: "bot-reporting-admin" });
    clients.push(admin);
    await admin.query(`drop database if exists ${TEST_DB}`);
    await admin.query(`create database ${TEST_DB}`);
    await admin.end();

    db = await connect(port, { user: "postgres", database: TEST_DB, appName: "bot-reporting-setup" });
    clients.push(db);

    await db.query(
      "create role anon nologin; create role authenticated nologin;" +
        " create role service_role nologin bypassrls;" +
        " create schema auth; create table auth.users (id uuid primary key, email text);" +
        " create table public.schema_migrations (version text primary key, checksum text not null, applied_at timestamptz not null default now());",
    );

    const migNames = (await readdir(MIGRATION_DIR)).filter((f) => f.endsWith(".sql")).sort();
    assert.ok(migNames.includes(BOT_MIGRATION), `expected ${BOT_MIGRATION} in migration directory`);

    await runMigrationApply({
      directory: MIGRATION_DIR,
      loadConfig: async () => ({ databaseUrl: `postgres://postgres@127.0.0.1:${port}/${TEST_DB}` }),
      createClient: (url) => new Client({ connectionString: url }),
      log: () => {},
    });

    // Verify migration left both bot roles in NOLOGIN state before test-scoped activation
    const { rows: preLoginRoles } = await db.query(
      `select rolname, rolcanlogin, rolinherit, rolsuper, rolcreatedb, rolcreaterole,
              rolreplication, rolbypassrls, rolconnlimit
         from pg_catalog.pg_roles
        where rolname in ('bot_reporting_owner', 'n8n_bi_reader')
        order by rolname`,
    );
    assert.deepEqual(preLoginRoles, [
      {
        rolname: "bot_reporting_owner",
        rolcanlogin: false,
        rolinherit: false,
        rolsuper: false,
        rolcreatedb: false,
        rolcreaterole: false,
        rolreplication: false,
        rolbypassrls: false,
        rolconnlimit: -1,
      },
      {
        rolname: "n8n_bi_reader",
        rolcanlogin: false,
        rolinherit: false,
        rolsuper: false,
        rolcreatedb: false,
        rolcreaterole: false,
        rolreplication: false,
        rolbypassrls: false,
        rolconnlimit: 5,
      },
    ]);

    // Test-scoped activation of n8n_bi_reader for real TCP login verification
    await db.query(`alter role n8n_bi_reader login; grant connect on database ${TEST_DB} to n8n_bi_reader;`);
    botClient = await connect(port, { user: "n8n_bi_reader", database: TEST_DB, appName: "n8n-bi-auto-test" });
    clients.push(botClient);

    // Seed master data & ALL-scope admin actor for direct_entry_reporting_overview parity
    TEAM_A = nextUuid();
    await db.query(
      "insert into public.teams (team_id, code, display_name, active) values ($1::uuid, 'TEAM_BOT_A', 'Confidential Team Alpha', true)",
      [TEAM_A],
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

    await db.query(
      `insert into public.direct_entry_projects (project_id, display_name, active) values
         ($1, 'Secret Client Project Alpha', true),
         ($2, 'Secret Client Project Beta', true)`,
      [PRJ_A, PRJ_B],
    );
    await db.query("insert into public.vendors (vendor_id, display_name, active) values ($1, 'Secret Vendor One', true)", [
      VENDOR_ID,
    ]);
    await db.query(
      "insert into public.collaborators (collaborator_id, display_name, active) values ($1, 'Secret CTV One', true)",
      [COLLAB_ID],
    );

    REC_HRP = nextUuid();
    REC_VND = nextUuid();
    await db.query(
      `insert into public.recruiters (recruiter_id, display_name, active) values
         ($1::uuid, 'Staff Recruiter Secret', true),
         ($2::uuid, 'Vendor Recruiter Secret', true)`,
      [REC_HRP, REC_VND],
    );
    await db.query(
      `insert into public.recruiter_provider_memberships (recruiter_id, provider_type, vendor_id, valid_from, is_current) values
         ($1::uuid, 'hrp', null, '2020-01-01', true),
         ($2::uuid, 'vendor', $3, '2020-01-01', true)`,
      [REC_HRP, REC_VND, VENDOR_ID],
    );
    await db.query(
      "insert into public.recruiter_team_memberships (recruiter_id, team_id, valid_from, is_current) values ($1::uuid, $2::uuid, '2020-01-01', true)",
      [REC_HRP, TEAM_A],
    );
    await db.query(
      `insert into public.recruiter_aliases (recruiter_id, reporting_key, valid_from) values
         ($1::uuid, 'staff recruiter secret', '2020-01-01'),
         ($2::uuid, 'vendor recruiter secret', '2020-01-01')`,
      [REC_HRP, REC_VND],
    );

    const adminAuth = nextUuid();
    const adminApp = nextUuid();
    await db.query("insert into auth.users (id) values ($1::uuid)", [adminAuth]);
    await db.query(
      "insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version) values ($1::uuid, $2::uuid, 'Admin Bot Parity', true, true, 1)",
      [adminApp, adminAuth],
    );
    ACTOR_ADMIN = { auth: adminAuth, app: adminApp };

    const {
      rows: [sysAdminGroup],
    } = await db.query("select group_id from public.authz_user_groups where code = 'SYSTEM_ADMIN' and active = true");
    await db.query(
      "insert into public.authz_user_group_members (group_id, app_user_id, source_kind, is_protected, protected_reason, reason, assigned_by_app_user_id) values ($1::uuid, $2::uuid, 'ADMIN_ASSIGNMENT', true, 'PROTECTED_OWNER_ADMIN', 'bot test seed', $2::uuid)",
      [sysAdminGroup.group_id, ACTOR_ADMIN.app],
    );

    // -------------------------------------------------------------------------
    // Seed comprehensive dataset for period [2026-10-01, 2026-10-20]
    // -------------------------------------------------------------------------

    // 1. Pre-period home entry (2026-09-10) used as loan_home_entry_id for temporary loan cases (OUTSIDE [10-01, 10-20])
    const { entryId: homeEntryId, subId: homeSubId } = await seedEntry({
      projectId: PRJ_A,
      firstWorkDate: "2026-09-10",
      providerType: "hrp",
    });

    // 2. Standard CONFIRMED hrp_direct on 2026-10-05 (counts: 10-05 #1)
    const eStdDirect1 = await seedEntry({
      projectId: PRJ_A,
      firstWorkDate: "2026-10-05",
      providerType: "hrp",
    });
    seededIds.includedInPeriod.push(eStdDirect1.entryId);

    // 3. Standard CONFIRMED hrp_ctv on 2026-10-05 (counts: 10-05 #2 -> ties peak=2 with 10-12!)
    const eStdCtv = await seedEntry({
      projectId: PRJ_A,
      firstWorkDate: "2026-10-05",
      providerType: "hrp",
      collaboratorId: COLLAB_ID,
    });
    seededIds.includedInPeriod.push(eStdCtv.entryId);

    // 4. Standard CONFIRMED vendor on 2026-10-12 (counts: 10-12 #1)
    const eStdVendor = await seedEntry({
      projectId: PRJ_B,
      firstWorkDate: "2026-10-12",
      recruiterId: REC_VND,
      teamId: TEAM_VENDOR,
      providerType: "vendor",
      vendorId: VENDOR_ID,
    });
    seededIds.includedInPeriod.push(eStdVendor.entryId);

    // 5. Standard CONFIRMED hrp_direct on 2026-10-12 (counts: 10-12 #2 -> peak tie-break MUST pick earliest 2026-10-05!)
    const eStdDirect2 = await seedEntry({
      projectId: PRJ_B,
      firstWorkDate: "2026-10-12",
      providerType: "hrp",
    });
    seededIds.includedInPeriod.push(eStdDirect2.entryId);

    // 6. +1 KPI TEMPORARY_LOAN (CONFIRMED, counts_for_recruitment_kpi=true, loan_counts_for_recruitment_kpi=true) -> INCLUDED on 2026-10-10
    const eLoanPlusOne = await seedEntry({
      projectId: PRJ_B,
      firstWorkDate: "2026-10-09",
      providerType: "hrp",
      assignmentKind: "TEMPORARY_LOAN",
      loanHomeEntryId: homeEntryId,
      intakeConfirmationStatus: "CONFIRMED",
      intakeConfirmedAt: "2026-10-10T02:00:00Z", // 2026-10-10 09:00 +07:00
      countsForRecruitmentKpi: true,
      loanCountsForRecruitmentKpi: true,
    });
    seededIds.includedInPeriod.push(eLoanPlusOne.entryId);

    // 7. 0 KPI TEMPORARY_LOAN (explicitly opted out: loan_counts_for_recruitment_kpi=false, counts_for_recruitment_kpi=false) -> EXCLUDED
    await seedEntry({
      projectId: PRJ_B,
      firstWorkDate: "2026-10-11",
      providerType: "hrp",
      assignmentKind: "TEMPORARY_LOAN",
      loanHomeEntryId: homeEntryId,
      intakeConfirmationStatus: "CONFIRMED",
      intakeConfirmedAt: "2026-10-11T03:00:00Z",
      countsForRecruitmentKpi: false,
      loanCountsForRecruitmentKpi: false,
    });

    // 8. 30-day suppressed TEMPORARY_LOAN (loan_counts_for_recruitment_kpi=true, but counts_for_recruitment_kpi=false due to 30-day window) -> EXCLUDED
    await seedEntry({
      projectId: PRJ_B,
      firstWorkDate: "2026-10-14",
      providerType: "hrp",
      assignmentKind: "TEMPORARY_LOAN",
      loanHomeEntryId: homeEntryId,
      intakeConfirmationStatus: "CONFIRMED",
      intakeConfirmedAt: "2026-10-14T04:00:00Z",
      countsForRecruitmentKpi: false,
      loanCountsForRecruitmentKpi: true,
    });

    // 9. Rejected TEMPORARY_LOAN (loan_rejected_at IS NOT NULL) -> EXCLUDED even if confirmed/kpi flag were true
    await seedEntry({
      projectId: PRJ_B,
      firstWorkDate: "2026-10-13",
      providerType: "hrp",
      assignmentKind: "TEMPORARY_LOAN",
      loanHomeEntryId: homeEntryId,
      intakeConfirmationStatus: "CONFIRMED",
      intakeConfirmedAt: "2026-10-13T05:00:00Z",
      countsForRecruitmentKpi: true,
      loanCountsForRecruitmentKpi: true,
      loanRejectedAt: "2026-10-13T06:00:00Z",
    });

    // 10. PENDING standard intake -> EXCLUDED
    await seedEntry({
      projectId: PRJ_A,
      firstWorkDate: "2026-10-06",
      providerType: "hrp",
      intakeConfirmationStatus: "PENDING",
      countsForRecruitmentKpi: true,
    });

    // 11. PENDING temporary loan -> EXCLUDED
    await seedEntry({
      projectId: PRJ_B,
      firstWorkDate: "2026-10-07",
      providerType: "hrp",
      assignmentKind: "TEMPORARY_LOAN",
      loanHomeEntryId: homeEntryId,
      intakeConfirmationStatus: "PENDING",
      countsForRecruitmentKpi: false,
      loanCountsForRecruitmentKpi: true,
    });

    // 12. Voided entry -> EXCLUDED
    await seedEntry({
      projectId: PRJ_A,
      firstWorkDate: "2026-10-08",
      providerType: "hrp",
      voidedAt: "2026-10-09T00:00:00Z",
    });

    // 13. Soft-deleted entry (attached to submitted submission) -> EXCLUDED
    await seedEntry({
      projectId: PRJ_A,
      firstWorkDate: "2026-10-08",
      providerType: "hrp",
      existingSubmissionId: homeSubId,
      deletedAt: "2026-10-09T00:00:00Z",
    });

    // 14. DRAFT submission -> EXCLUDED (passes entry RLS but filtered out by submissions RLS & JOIN state='SUBMITTED')
    await seedEntry({
      projectId: PRJ_A,
      firstWorkDate: "2026-10-08",
      providerType: "hrp",
      submitted: false,
    });

    // 15. VN timezone boundary (Asia/Ho_Chi_Minh = UTC+7) via intake_confirmed_at:
    //   15a. 2026-09-30T17:30:00Z = 2026-10-01 00:30:00 +07 -> INSIDE on 2026-10-01 (overrides first_work_date 2026-09-29!)
    const eTzInLower = await seedEntry({
      projectId: PRJ_A,
      firstWorkDate: "2026-09-29",
      providerType: "hrp",
      intakeConfirmationStatus: "CONFIRMED",
      intakeConfirmedAt: "2026-09-30T17:30:00Z",
    });
    seededIds.includedInPeriod.push(eTzInLower.entryId);

    //   15b. 2026-09-30T16:59:59Z = 2026-09-30 23:59:59 +07 -> OUTSIDE (before 2026-10-01, overrides first_work_date 2026-10-02!)
    await seedEntry({
      projectId: PRJ_A,
      firstWorkDate: "2026-10-02",
      providerType: "hrp",
      intakeConfirmationStatus: "CONFIRMED",
      intakeConfirmedAt: "2026-09-30T16:59:59Z",
    });

    //   15c. 2026-10-20T16:59:59Z = 2026-10-20 23:59:59 +07 -> INSIDE on 2026-10-20 (overrides first_work_date 2026-10-18!)
    const eTzInUpper = await seedEntry({
      projectId: PRJ_A,
      firstWorkDate: "2026-10-18",
      providerType: "hrp",
      collaboratorId: COLLAB_ID,
      intakeConfirmationStatus: "CONFIRMED",
      intakeConfirmedAt: "2026-10-20T16:59:59Z",
    });
    seededIds.includedInPeriod.push(eTzInUpper.entryId);

    //   15d. 2026-10-20T17:15:00Z = 2026-10-21 00:15:00 +07 -> OUTSIDE (after 2026-10-20, overrides first_work_date 2026-10-20!)
    await seedEntry({
      projectId: PRJ_A,
      firstWorkDate: "2026-10-20",
      providerType: "hrp",
      intakeConfirmationStatus: "CONFIRMED",
      intakeConfirmedAt: "2026-10-20T17:15:00Z",
    });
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

  it("1. 100% KPI parity vs direct_entry_reporting_overview across all 4 providers, loan KPI rules, exclusions, and VN TZ boundaries", async () => {
    const from = "2026-10-01";
    const to = "2026-10-20";

    // Expected in [2026-10-01, 2026-10-20]:
    //   2026-10-01: 1 (hrp_direct, TZ boundary lower IN)
    //   2026-10-05: 2 (hrp_direct + hrp_ctv) -> peak=2, earliest tie-break date!
    //   2026-10-10: 1 (hrp_direct, +1 KPI TEMPORARY_LOAN)
    //   2026-10-12: 2 (vendor + hrp_direct)
    //   2026-10-20: 1 (hrp_ctv, TZ boundary upper IN)
    // Total = 7 (hrp_direct=4, hrp_ctv=2, vendor=1), active_days=5, period_days=20, avg=round(7/20,2)=0.35, peak=2, peak_date=2026-10-05
    const expectedTotals = {
      all: 7,
      hrp_direct: 4,
      hrp_ctv: 2,
      vendor: 1,
    };

    const byProvider = {};
    for (const provider of ["all", "hrp_direct", "hrp_ctv", "vendor"]) {
      const bot = await callBotSummary({ from, to, provider });
      const ov = await callOverviewAll({ from, to, provider });
      byProvider[provider] = bot;

      // Exact top-level and nested v1 contract keys
      assert.deepEqual(Object.keys(bot).sort(), [
        "daily_series",
        "kpi_definition",
        "period",
        "schema_version",
        "summary",
      ]);
      assert.equal(bot.schema_version, "bot_reporting.recruitment_summary.v1");
      assert.deepEqual(bot.period, {
        from_date: from,
        to_date: to,
        period_days: 20,
        timezone: "Asia/Ho_Chi_Minh",
        provider,
      });
      assert.deepEqual(bot.kpi_definition, {
        entity: "eligible_submitted_direct_entries",
        hired_rule: "confirmed_and_counts_for_recruitment_kpi_v2",
      });

      // Exact 100% parity with direct_entry_reporting_overview->'hiring_pace'
      assert.equal(bot.summary.total_hired, expectedTotals[provider], `total_hired for ${provider}`);
      assert.equal(bot.summary.total_hired, ov.kpi.hired_in_period_count, `kpi parity for ${provider}`);
      assert.equal(bot.summary.total_hired, ov.hiring_pace.total_hired, `hiring_pace.total_hired parity for ${provider}`);
      assert.equal(bot.period.period_days, ov.hiring_pace.period_days, `period_days parity for ${provider}`);
      assert.equal(bot.summary.active_days_count, ov.hiring_pace.active_days_count, `active_days_count parity for ${provider}`);
      assert.equal(bot.summary.avg_daily_count, ov.hiring_pace.avg_daily_count, `avg_daily_count parity for ${provider}`);
      assert.equal(bot.summary.peak_daily_count, ov.hiring_pace.peak_daily_count, `peak_daily_count parity for ${provider}`);
      assert.equal(bot.summary.peak_date, ov.hiring_pace.peak_date, `peak_date parity for ${provider}`);
      assert.deepEqual(bot.daily_series, ov.hiring_pace.daily_series, `daily_series parity for ${provider}`);

      // Every daily_series row has count >= 1 and strictly ascending dates
      let prevDate = "";
      for (const row of bot.daily_series) {
        assert.deepEqual(Object.keys(row).sort(), ["count", "date"]);
        assert.ok(row.count >= 1, "daily_series must only include days with count >= 1");
        assert.ok(row.date > prevDate, "daily_series must be sorted strictly ascending");
        prevDate = row.date;
      }

      // Zero PII, zero UUIDs, zero internal entity/staff names
      const serialized = JSON.stringify(bot);
      assert.equal(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(serialized), false, "zero UUIDs in output");
      for (const forbidden of [
        "Secret Worker",
        "001095",
        "0909",
        "Confidential",
        "Staff Recruiter",
        "Vendor Recruiter",
        "Secret Client",
        "Secret Vendor",
        "Secret CTV",
        PRJ_A,
        PRJ_B,
        VENDOR_ID,
        COLLAB_ID,
      ]) {
        assert.equal(serialized.includes(forbidden), false, `output must not leak ${forbidden}`);
      }
    }

    assert.equal(
      byProvider.hrp_direct.summary.total_hired +
        byProvider.hrp_ctv.summary.total_hired +
        byProvider.vendor.summary.total_hired,
      byProvider.all.summary.total_hired,
      "sum of 3 provider filters equals all",
    );

    // Explicit peak tie-break verification (10-05=2 vs 10-12=2 => earliest 2026-10-05)
    assert.deepEqual(byProvider.all.summary, {
      total_hired: 7,
      active_days_count: 5,
      avg_daily_count: 0.35,
      peak_daily_count: 2,
      peak_date: "2026-10-05",
    });
    assert.deepEqual(byProvider.all.daily_series, [
      { date: "2026-10-01", count: 1 },
      { date: "2026-10-05", count: 2 },
      { date: "2026-10-10", count: 1 },
      { date: "2026-10-12", count: 2 },
      { date: "2026-10-20", count: 1 },
    ]);

    // Default / NULL / case-and-whitespace provider normalization
    const defaultCall = await callBotSummary({ from, to, useDefaultProvider: true });
    assert.deepEqual(defaultCall, byProvider.all);

    const nullProviderCall = await callBotSummary({ from, to, provider: null });
    assert.deepEqual(nullProviderCall, byProvider.all);

    const trimmedUpperCall = await callBotSummary({ from, to, provider: "  HRP_CTV  " });
    assert.deepEqual(trimmedUpperCall, byProvider.hrp_ctv);
  });

  it("2. Empty date range returns clean zeroed v1 JSON matching direct_entry_reporting_overview", async () => {
    const from = "2025-01-01";
    const to = "2025-01-10";
    const bot = await callBotSummary({ from, to, provider: "all" });
    const ov = await callOverviewAll({ from, to, provider: "all" });

    assert.deepEqual(bot, {
      schema_version: "bot_reporting.recruitment_summary.v1",
      period: {
        from_date: from,
        to_date: to,
        period_days: 10,
        timezone: "Asia/Ho_Chi_Minh",
        provider: "all",
      },
      kpi_definition: {
        entity: "eligible_submitted_direct_entries",
        hired_rule: "confirmed_and_counts_for_recruitment_kpi_v2",
      },
      summary: {
        total_hired: 0,
        active_days_count: 0,
        avg_daily_count: 0,
        peak_daily_count: 0,
        peak_date: null,
      },
      daily_series: [],
    });

    assert.equal(bot.summary.total_hired, ov.hiring_pace.total_hired);
    assert.equal(bot.summary.active_days_count, ov.hiring_pace.active_days_count);
    assert.equal(bot.summary.avg_daily_count, ov.hiring_pace.avg_daily_count);
    assert.equal(bot.summary.peak_daily_count, ov.hiring_pace.peak_daily_count);
    assert.equal(bot.summary.peak_date, ov.hiring_pace.peak_date);
    assert.deepEqual(bot.daily_series, ov.hiring_pace.daily_series);
  });

  it("3. Parameter guardrails (22023) reject null/inverted/excessive ranges and invalid providers while allowing 366-day leap year", async () => {
    // 366-day leap year range MUST succeed
    const leap = await callBotSummary({ from: "2024-01-01", to: "2024-12-31", provider: "all" });
    assert.equal(leap.period.period_days, 366);
    assert.equal(leap.summary.total_hired, 0);

    // Single-day range (period_days = 1) MUST succeed
    const singleDay = await callBotSummary({ from: "2026-10-05", to: "2026-10-05", provider: "all" });
    assert.equal(singleDay.period.period_days, 1);
    assert.equal(singleDay.summary.total_hired, 2);
    assert.equal(singleDay.summary.avg_daily_count, 2);

    const invalidCases = [
      { params: { from: null, to: "2026-10-20", provider: "all" }, msg: /BOT_INVALID_DATE_RANGE/ },
      { params: { from: "2026-10-01", to: null, provider: "all" }, msg: /BOT_INVALID_DATE_RANGE/ },
      { params: { from: "2026-10-21", to: "2026-10-01", provider: "all" }, msg: /BOT_INVALID_DATE_RANGE/ },
      { params: { from: "2024-01-01", to: "2025-01-01", provider: "all" }, msg: /BOT_DATE_RANGE_EXCEEDED/ }, // 367 days
      { params: { from: "2026-01-01", to: "2027-01-02", provider: "all" }, msg: /BOT_DATE_RANGE_EXCEEDED/ },
      { params: { from: "2026-10-01", to: "2026-10-20", provider: "" }, msg: /BOT_INVALID_PROVIDER/ },
      { params: { from: "2026-10-01", to: "2026-10-20", provider: "   " }, msg: /BOT_INVALID_PROVIDER/ },
      { params: { from: "2026-10-01", to: "2026-10-20", provider: "unknown_provider" }, msg: /BOT_INVALID_PROVIDER/ },
      {
        params: { from: "2026-10-01", to: "2026-10-20", provider: "all'; drop table public.direct_entries;--" },
        msg: /BOT_INVALID_PROVIDER/,
      },
    ];

    for (const tc of invalidCases) {
      await assert.rejects(
        () => callBotSummary(tc.params),
        (err) => err?.code === "22023" && tc.msg.test(err.message),
        `expected 22023 ${tc.msg} for ${JSON.stringify(tc.params)}`,
      );
    }
  });

  it("4. Negative ACL, session GUC enforcement, write/temp denials, catalog-wide privilege scan, and CONNECTION LIMIT 5 as n8n_bi_reader", async () => {
    // 4.1 Verify role GUC defaults applied automatically upon TCP login
    const {
      rows: [gucs],
    } = await botClient.query(`
      select pg_catalog.current_setting('default_transaction_read_only') as ro,
             pg_catalog.current_setting('statement_timeout') as stmt_timeout,
             pg_catalog.current_setting('lock_timeout') as lock_timeout,
             pg_catalog.current_setting('idle_in_transaction_session_timeout') as idle_timeout,
             pg_catalog.current_setting('search_path') as search_path,
             pg_catalog.current_schemas(false)::text[] as active_schemas,
             pg_catalog.current_setting('transaction_timeout') as tx_timeout
    `);
    assert.equal(gucs.ro, "on");
    assert.equal(gucs.stmt_timeout, "10s");
    assert.equal(gucs.lock_timeout, "2s");
    assert.equal(gucs.idle_timeout, "15s");
    assert.ok(gucs.search_path === "" || gucs.search_path === '""', `expected empty search_path, got ${gucs.search_path}`);
    assert.deepEqual(gucs.active_schemas, [], "search_path must resolve zero non-implicit schemas");
    assert.equal(gucs.tx_timeout, "15s");

    // 4.2 Direct table, RPC, and role escalation denials (42501)
    const deniedQueries = [
      { sql: "select * from public.direct_entries limit 1", params: [] },
      { sql: "select entry_id from public.direct_entries limit 1", params: [] },
      { sql: "select * from public.direct_entry_submissions limit 1", params: [] },
      { sql: "select * from public.direct_entry_app_users limit 1", params: [] },
      { sql: "select * from public.worker_profiles limit 1", params: [] },
      { sql: "select * from public.schema_migrations limit 1", params: [] },
      {
        sql: "select public.direct_entry_reporting_overview($1::uuid, $2::uuid, '2026-10-01'::date, '2026-10-20'::date, 'all')",
        params: [ACTOR_ADMIN.auth, ACTOR_ADMIN.app],
      },
      { sql: "set role bot_reporting_owner", params: [] },
      { sql: "set role service_role", params: [] },
      { sql: "set role postgres", params: [] },
    ];
    for (const q of deniedQueries) {
      await assert.rejects(
        () => botClient.query(q.sql, q.params),
        (err) => err?.code === "42501",
        `n8n_bi_reader must get 42501 on: ${q.sql}`,
      );
    }

    // 4.3 CREATE TEMP TABLE denied in default read-only transaction (25006)
    await assert.rejects(
      () => botClient.query("create temp table bot_reader_temp_probe (x integer)"),
      (err) => err?.code === "25006",
      "CREATE TEMP TABLE must fail closed with 25006 in default read-only session",
    );

    // 4.4 Overriding session default_transaction_read_only = off STILL fails closed on INSERT (42501)
    await botClient.query("set default_transaction_read_only = off");
    try {
      await assert.rejects(
        () => botClient.query("insert into public.direct_entry_candidates (candidate_id) values (pg_catalog.gen_random_uuid())"),
        (err) => err?.code === "42501",
        "INSERT into direct_entry_candidates must fail with 42501 even after SET default_transaction_read_only = off",
      );
      await assert.rejects(
        () =>
          botClient.query(
            "insert into public.schema_migrations (version, checksum) values ('9999_evil.sql', 'deadbeef')",
          ),
        (err) => err?.code === "42501",
        "INSERT into schema_migrations must fail with 42501 even after SET default_transaction_read_only = off",
      );
    } finally {
      await botClient.query("set default_transaction_read_only = on");
    }

    // 4.5 Overriding client statement_timeout='0' cannot clear function-pinned proconfig timeouts
    await botClient.query("set statement_timeout = '0'");
    try {
      const {
        rows: [fnMeta],
      } = await db.query(`
        select p.prosecdef, p.proconfig
          from pg_catalog.pg_proc p
          join pg_catalog.pg_namespace n on n.oid = p.pronamespace
         where n.nspname = 'bot_reporting'
           and p.proname = 'recruitment_summary_v1'
      `);
      assert.equal(fnMeta.prosecdef, true);
      assert.ok(fnMeta.proconfig.includes("search_path=pg_catalog"));
      assert.ok(fnMeta.proconfig.includes("statement_timeout=10s"));
      assert.ok(fnMeta.proconfig.includes("lock_timeout=2s"));

      const summaryAfterTimeoutOverride = await callBotSummary({ from: "2026-10-01", to: "2026-10-20", provider: "all" });
      assert.equal(summaryAfterTimeoutOverride.summary.total_hired, 7);
    } finally {
      await botClient.query("set statement_timeout = '10s'");
    }

    // 4.6 Catalog-wide privilege scan confirming ZERO non-system tables/views/sequences and ONLY recruitment_summary_v1 executable
    const { rows: accessibleRelations } = await db.query(`
      select n.nspname, c.relname, c.relkind
        from pg_catalog.pg_class c
        join pg_catalog.pg_namespace n on n.oid = c.relnamespace
       where n.nspname not in ('pg_catalog', 'information_schema')
         and n.nspname not like 'pg_%'
         and c.relkind in ('r', 'p', 'v', 'm', 'f', 'S')
         and (
           (c.relkind <> 'S' and (
             pg_catalog.has_table_privilege('n8n_bi_reader', c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
             or pg_catalog.has_any_column_privilege('n8n_bi_reader', c.oid, 'SELECT, INSERT, UPDATE, REFERENCES')
           ))
           or (c.relkind = 'S' and pg_catalog.has_sequence_privilege('n8n_bi_reader', c.oid, 'USAGE, SELECT, UPDATE'))
         )
       order by 1, 2
    `);
    assert.deepEqual(
      accessibleRelations,
      [],
      `n8n_bi_reader must have ZERO privileges on non-system tables/views/sequences, found: ${JSON.stringify(accessibleRelations)}`,
    );

    const { rows: executableRoutines } = await db.query(`
      select n.nspname, p.oid::pg_catalog.regprocedure::text as sig
        from pg_catalog.pg_proc p
        join pg_catalog.pg_namespace n on n.oid = p.pronamespace
       where n.nspname not in ('pg_catalog', 'information_schema')
         and n.nspname not like 'pg_%'
         and pg_catalog.has_function_privilege('n8n_bi_reader', p.oid, 'EXECUTE')
       order by 1, 2
    `);
    assert.deepEqual(executableRoutines, [
      { nspname: "bot_reporting", sig: "bot_reporting.executive_query_v1(text,jsonb)" },
      { nspname: "bot_reporting", sig: "bot_reporting.recruitment_summary_v1(date,date,text)" },
    ]);

    // Verify zero role memberships for n8n_bi_reader and bot_reporting_owner
    const { rows: memberships } = await db.query(`
      select r.rolname as member_name, target.rolname as role_name
        from pg_catalog.pg_auth_members m
        join pg_catalog.pg_roles r on r.oid = m.member
        join pg_catalog.pg_roles target on target.oid = m.roleid
       where r.rolname in ('n8n_bi_reader', 'bot_reporting_owner')
    `);
    assert.deepEqual(memberships, []);

    // Verify bot_reporting schema & function are invisible to API roles and PUBLIC
    const {
      rows: [apiExposure],
    } = await db.query(`
      select pg_catalog.has_schema_privilege('public', 'bot_reporting', 'USAGE') as pub_schema,
             pg_catalog.has_schema_privilege('anon', 'bot_reporting', 'USAGE') as anon_schema,
             pg_catalog.has_schema_privilege('authenticated', 'bot_reporting', 'USAGE') as auth_schema,
             pg_catalog.has_schema_privilege('service_role', 'bot_reporting', 'USAGE') as svc_schema,
             pg_catalog.has_schema_privilege('n8n_bi_reader', 'bot_reporting', 'USAGE') as reader_schema_usage,
             pg_catalog.has_schema_privilege('n8n_bi_reader', 'bot_reporting', 'CREATE') as reader_schema_create,
             pg_catalog.has_function_privilege('public', 'bot_reporting.recruitment_summary_v1(date,date,text)', 'EXECUTE') as pub_fn,
             pg_catalog.has_function_privilege('anon', 'bot_reporting.recruitment_summary_v1(date,date,text)', 'EXECUTE') as anon_fn,
             pg_catalog.has_function_privilege('authenticated', 'bot_reporting.recruitment_summary_v1(date,date,text)', 'EXECUTE') as auth_fn,
             pg_catalog.has_function_privilege('service_role', 'bot_reporting.recruitment_summary_v1(date,date,text)', 'EXECUTE') as svc_fn
    `);
    assert.deepEqual(apiExposure, {
      pub_schema: false,
      anon_schema: false,
      auth_schema: false,
      svc_schema: false,
      reader_schema_usage: true,
      reader_schema_create: false,
      pub_fn: false,
      anon_fn: false,
      auth_fn: false,
      svc_fn: false,
    });

    // 4.7 CONNECTION LIMIT 5 enforced at runtime (botClient is #1; open #2..#5, verify #6 fails with 53300)
    const extraBotClients = [];
    try {
      for (let i = 2; i <= 5; i += 1) {
        const c = await connect(port, { user: "n8n_bi_reader", database: TEST_DB, appName: `n8n-conn-${i}` });
        extraBotClients.push(c);
      }
      await assert.rejects(
        async () => {
          const overflow = await connect(port, { user: "n8n_bi_reader", database: TEST_DB, appName: "n8n-conn-6" });
          extraBotClients.push(overflow);
        },
        (err) => err?.code === "53300",
        "6th concurrent n8n_bi_reader connection must fail with 53300 (too_many_connections)",
      );
    } finally {
      for (const c of extraBotClients) {
        await c.end().catch(() => {});
      }
    }
  });

  it("5. Kernel-level PII isolation on bot_reporting_owner: denied on worker_details/PII/sensitive tables and bounded by narrow RLS", async () => {
    const ownerDeniedQueries = [
      "select worker_details from public.direct_entries limit 1",
      "select * from public.direct_entries limit 1",
      "select employee_code from public.direct_entries limit 1",
      "select general_note from public.direct_entries limit 1",
      "select * from public.direct_entry_submissions limit 1",
      "select created_by_user_id from public.direct_entry_submissions limit 1",
      "select * from public.direct_entry_app_users limit 1",
      "select auth_subject from public.direct_entry_app_users limit 1",
      "select * from public.worker_profiles limit 1",
      "select display_name from public.worker_profiles limit 1",
      "select national_id_normalized from public.worker_profiles limit 1",
      "select phone from public.worker_profiles limit 1",
      "select address from public.worker_profiles limit 1",
      "select date_of_birth from public.worker_profiles limit 1",
      "select * from public.direct_entry_payments limit 1",
      "select * from public.schema_migrations limit 1",
    ];

    for (const sql of ownerDeniedQueries) {
      await db.query("begin; set local role bot_reporting_owner");
      try {
        await assert.rejects(
          () => db.query(sql),
          (err) => err?.code === "42501",
          `bot_reporting_owner must get 42501 on: ${sql}`,
        );
      } finally {
        await db.query("rollback").catch(() => {});
      }
    }

    // Verify narrow RLS policies on direct_entries & direct_entry_submissions
    await db.query("begin; set local role bot_reporting_owner");
    try {
      const { rows: visibleEntries } = await db.query(
        "select entry_id from public.direct_entries order by entry_id",
      );
      const visibleEntryIds = visibleEntries.map((r) => r.entry_id).sort();
      const expectedRlsEntryIds = [...seededIds.eligibleRlsEntryIds].sort();
      assert.deepEqual(
        visibleEntryIds,
        expectedRlsEntryIds,
        "bot_reporting_owner must see ONLY RLS-eligible rows in public.direct_entries",
      );
      for (const excludedId of seededIds.excludedEntries) {
        assert.equal(
          visibleEntryIds.includes(excludedId),
          false,
          `excluded entry ${excludedId} must be hidden by RLS`,
        );
      }

      const { rows: visibleSubs } = await db.query(
        "select submission_id, state from public.direct_entry_submissions order by submission_id",
      );
      assert.ok(visibleSubs.every((r) => r.state === "SUBMITTED"), "only SUBMITTED submissions visible");
      const visibleSubIds = visibleSubs.map((r) => r.submission_id).sort();
      assert.deepEqual(
        visibleSubIds,
        [...seededIds.submittedSubIds].sort(),
        "bot_reporting_owner must see ONLY SUBMITTED rows in public.direct_entry_submissions",
      );
      for (const draftId of seededIds.draftSubIds) {
        assert.equal(visibleSubIds.includes(draftId), false, `DRAFT submission ${draftId} must be hidden by RLS`);
      }
    } finally {
      await db.query("rollback").catch(() => {});
    }
  });
});
