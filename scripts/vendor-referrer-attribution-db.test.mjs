/**
 * Vendor Referrer Attribution — Real Isolated PostgreSQL 18 Acceptance Suite.
 *
 * Pure ESM (runs under `node --conditions=react-server --test`) against an isolated
 * native PostgreSQL 18 cluster (`initdb` + `pg_ctl`).
 *
 * Covers:
 *   1. Clean apply including Bản tin HRPartner (via `runMigrationApply` + idempotent re-run),
 *      `vendor_referrer_links` / `vendor_referrer_audit_events` FORCE RLS + 0 policies + 0 grants,
 *      7 service_role-only RPCs (`EXECUTE` only to `service_role`/owner), 4 internal helpers
 *      with 0 EXECUTE and the combined S0-T1-C RPC allowlist.
 *   2. Permission Group capability #30 (`vendor_referrer_manage`): rejected on team groups &
 *      non-BoD department groups (Recruitment/Accounting/Marketing/IT), allowed on `SYSTEM_ADMIN`
 *      and `MANAGEMENT_BOD` department groups, exposed in `direct_entry_resolve_actor_context`;
 *      strict BoD double-key gate rejecting all 7 unauthorized personas (`42501`) and allowing
 *      ONLY active `MANAGEMENT_BOD` + `vendor_referrer_manage @ ALL`.
 *   3. Referrer eligibility & cross-department rule (Recruitment/Marketing/IT HRP recruiters),
 *      rejecting inactive vendor (`22023`), inactive person, missing `recruiter_id`, `vendor`-provider
 *      recruiter, ended Org department membership, and multi-person recruiter collision.
 *   4. One NVTD -> many vendors, interval history, mid-period replace, same-day double replace (`[D, D)`
 *      empty interval + zero double-counting on `D`), revoke -> `unassigned_vendor_turns`,
 *      idempotency replay + conflict (`22023`), OCC mismatch (`PT409`), real 2-connection race (`0`
 *      `40P01`, `0` overlapping intervals), and direct SQL trigger overlap (`23P01`) + immutability (`55000`).
 *   5. Monthly report counting, exclusions (draft, deleted, voided, `hrp`), two unallocated buckets
 *      (`unassigned_vendor_turns` vs `unresolved_vendor_turns` when `vendor_id IS NULL`),
 *      exact conservation equation, filters (`month`/`referrer_person_id`/`vendor_id`/`project_id`),
 *      and Dashboard parity (`direct_entries` + `direct_entry_reporting_facts_v01` untouched).
 *   6. 01/11–11/11–12/11 snapshot semantics via real write RPCs (`create_full_profile_batch_v2`,
 *      `create_batch`, `create_draft_row`, `transition_submission`).
 *   7. Authorized source vs non-source edits (`update_draft_row`, `privileged_edit`, `apply_change_item`),
 *      vendor rename/deactivation preservation, and direct trigger protections (`23514`).
 *   8. Historical pre-#259 -> dry-run (`reconcile-vendor-entry-backfill.mjs`) -> apply #259 ->
 *      post-apply dry-run & idempotent backfill re-run on an isolated DB.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { Client } from "pg";

import { computeCreatePersonFingerprint } from "../src/lib/organization/person-contract.ts";
import {
  buildS0T1CAppliedFlags,
  COLLABORATORS_CATALOG_RPC_SIGNATURES,
  HR_BULLETINS_MIGRATION_NAME,
  HR_BULLETINS_RPC_SIGNATURES,
  PUBLIC_JOBS_PORTAL_RPC_SIGNATURES,
  PARTNER_ACCOUNTS_AND_VENDOR_PORTAL_ADDED_RPC_SIGNATURES,
  PARTNER_ACCOUNTS_AND_VENDOR_PORTAL_RETIRED_RPC_SIGNATURES,
  PARTNER_VENDOR_FINANCE_PORTAL_RPC_SIGNATURES,
  RETIRE_VENDOR_REFERRER_FLOW_MIGRATION_NAME,
  PUBLIC_JOB_APPLICATIONS_RPC_SIGNATURES,
  runMigrationApply,
  S0_T1_C_MIGRATION_NAME,
  VENDOR_REFERRER_ATTRIBUTION_MIGRATION_NAME,
  VENDOR_REFERRER_ATTRIBUTION_RPC_SIGNATURES,
  WORKER_ACCOUNT_PROVISIONING_AUTHZ_RPC_SIGNATURES,
  WORKER_PORTAL_PHASE1_ACCOUNTS_AND_LINKS_RPC_SIGNATURES,
  WORKER_ATTENDANCE_RPC_SIGNATURES,
  FINANCE_V2_ADDED_RPC_SIGNATURES,
  FINANCE_V2_RETIRED_RPC_SIGNATURES,
  FINANCE_V2_UAT_FIX_ADDED_RPC_SIGNATURES,
  FINANCE_V2_UAT_FIX_RETIRED_RPC_SIGNATURES,
  WORKER_ATTENDANCE_RECONCILIATION_REPORT_RPC_SIGNATURES,
  WORKER_ATTENDANCE_MID_SHIFT_TRANSFER_RPC_SIGNATURES,
  WORKER_IDENTITY_R3_ROOT_ACCOUNT_RPC_SIGNATURES,
  ELIMINATE_DUPLICATE_CCCD_RETIRED_RPC_SIGNATURES,
  CRM_V1_FOUNDATION_RPC_SIGNATURES,
  CRM_V1_PHASE2_RPC_SIGNATURES,
  CRM_V1_PHASE3_OMNICHANNEL_RPC_SIGNATURES,
  CRM_V1_PHASE4_DISPATCH_ADDED_RPC_SIGNATURES,
  CRM_V1_PHASE4_DISPATCH_RETIRED_RPC_SIGNATURES,
  CRM_V1_OFFBOARDING_3_SOURCES_RPC_SIGNATURES,
  CRM_V1_HOTFIX2_RPC_SIGNATURES,
  CRM_V1_UNIFIED_POOL_RPC_SIGNATURES,
  VENDOR_FINANCE_ENTRIES_BATCH_RPC_SIGNATURES,
  VENDOR_FINANCE_EXPLICIT_PERIOD_ADDED_RPC_SIGNATURES,
  VENDOR_FINANCE_EXPLICIT_PERIOD_RETIRED_RPC_SIGNATURES,
  VENDOR_FINANCE_AUTO_PERIOD_EDIT_DELETE_RPC_SIGNATURES,
  VENDOR_FINANCE_LIST_PERIOD_METRICS_ADDED_RPC_SIGNATURES,
  VENDOR_FINANCE_LIST_PERIOD_METRICS_RETIRED_RPC_SIGNATURES,
  CRM_QLDA_HANDOFF_RPC_SIGNATURES,
  CRM_PENDING_INTAKE_MISMATCH_RPC_SIGNATURES,
  CRM_DISPUTE_QLDA_AND_RESOLVER_RPC_SIGNATURES,
  PENDING_INTAKE_CANCEL_AND_BATCH_VIEW_RPC_SIGNATURES,
  PROJECT_HUB_360_RPC_SIGNATURES,
  PROJECT_HUB_360_MEDIA_RPC_SIGNATURES,
  SECURITY_AUDIT_HARDENING_RPC_SIGNATURES,
  CRM_PUSH_NOTIFICATIONS_RPC_SIGNATURES,
  CRM_VENDOR_OFFBOARDING_PM_HYBRID_RPC_SIGNATURES,
  CRM_TELESALE_AND_POOL_CLEANUP_RPC_SIGNATURES,
  APPROVAL_HUB_PHASE1_RPC_SIGNATURES,
  APPROVAL_HUB_PHASE2_RPC_SIGNATURES,
  WORKDAY_PAYROLL_PHASE3_RPC_SIGNATURES,
  APPROVAL_WORKDAY_PHASE4A_RPC_SIGNATURES,
  APPROVAL_WORKDAY_PHASE5_RPC_SIGNATURES,
  WORKER_COMPLAINTS_AND_REFERRALS_RPC_SIGNATURES,
  WORKER_COMPLAINTS_GOVERNANCE_V2_RPC_SIGNATURES,
  JOBS_CONTACT_PHONE_AND_FINANCE_FIXES_ADDED_RPC_SIGNATURES,
  JOBS_CONTACT_PHONE_AND_FINANCE_FIXES_RETIRED_RPC_SIGNATURES,
  USER_PERSONAL_APPEARANCE_PREFERENCES_RPC_SIGNATURES,
  BRANCH_360_PHASE1_RPC_SIGNATURES,
  BRANCH_360_PHASE2_AND_3_ADDED_RPC_SIGNATURES,
  BRANCH_360_PHASE2_AND_3_RETIRED_RPC_SIGNATURES,
  BRANCH_360_PHASE4_AND_5_RPC_SIGNATURES,
  VENDOR_FINANCE_TAX_LEDGER_ADDED_RPC_SIGNATURES,
  VENDOR_FINANCE_TAX_LEDGER_RETIRED_RPC_SIGNATURES,
  APPROVAL_ADMIN_TEMPLATE_TOGGLE_AND_DELETE_VERSION_RPC_SIGNATURES,
  APPROVAL_CUSTOM_APPROVER_GROUPS_RPC_SIGNATURES,
  CRM_MULTI_FANPAGE_BRANCH_ROUTING_RPC_SIGNATURES,
  ASSETS_UX_UPGRADES_RPC_SIGNATURES,
  WORKER_BANK_QR_RPC_SIGNATURES,
  ADMIN_DELETE_EPISODE_RPC_SIGNATURES,
  SALARY_ADVANCE_ADMIN_BOD_EDIT_RPC_SIGNATURES,
  SALARY_ADVANCE_DISBURSING_ACCOUNTANTS_RPC_SIGNATURES,
  SALARY_ADVANCE_DISBURSEMENT_BATCHES_RPC_SIGNATURES,
  WORKER_PORTAL_SALARY_ADVANCES_RPC_SIGNATURES,
  CRM_RETURNED_TO_WORK_SYNC_AND_AUDIT_RPC_SIGNATURES,
  LEAVE_APPROVAL_INBOX_FILTERS_AND_HISTORY_RPC_SIGNATURES,
  DIRECT_ENTRY_PERMANENT_OVER_90D_AUDIT_RPC_SIGNATURES,
  CRM_BRANCH_LEADER_HARD_SCOPING_RPC_SIGNATURES,
  CRM_BRANCH_OFFBOARDING_RECALL_RPC_SIGNATURES,
  PROJECT_PAYROLL_SCHEDULE_AND_WORKDAY_CHECK_RPC_SIGNATURES,
  PROJECT_PAYROLL_PAYSLIPS_AND_ADVANCE_RECONCILE_RPC_SIGNATURES,
  ACCOUNTING_KPI_QUANTITATIVE_ENGINE_RPC_SIGNATURES,
  WORKER_APP_NOTIFICATIONS_V2_RPC_SIGNATURES,
  WORKER_ACCOUNT_USERNAME_AND_MULTI_LOGIN_RPC_SIGNATURES,
  UNIFIED_PROJECT_PAY_CYCLES_BCC_ALIASES_RPC_SIGNATURES,
  WEEKLY_PAYROLL_MODE_SWITCH_AND_EVIDENCE_RPC_SIGNATURES,
  UNIFIED_PAYROLL_LEDGER_WAVE3_RPC_SIGNATURES,
  BCC_RECONCILIATION_WAVE4_RPC_SIGNATURES,
  WORKER_GUEST_SELF_REGISTRATION_RPC_SIGNATURES,
  verifyS0T1CSecurityPostconditions,
} from "./lib/migration-validation.mjs";
import { runVendorEntryBackfillDryRun } from "./reconcile-vendor-entry-backfill.mjs";

const VENDOR_SNAPSHOT_MIGRATION_NAME = "20261128120000_vendor_referrer_entry_vendor_snapshot.sql";
const PRE_RETIRE_CUTOFF_MIGRATION_NAME = "20261128230000_partner_direct_login.sql";

const ROOT = process.cwd();
const MIGRATION_DIR = path.join(ROOT, "supabase", "migrations");

const INTERNAL_HELPERS = [
  "public.org_department__internal_user_is_active_bod(uuid, timestamp with time zone)",
  "public.direct_entry_vendor_referrer__internal_assert_bod_actor(uuid, uuid, timestamp with time zone)",
  "public.direct_entry_vendor_referrer__internal_person_is_eligible_hrp_recruiter(uuid, timestamp with time zone)",
  "public.direct_entry_vendor_referrer__internal_guard_link()",
];

let seq = 1;
function nextUuid() {
  return `97100000-0000-4000-8000-${String(seq++).padStart(12, "0")}`;
}
function nextKey(prefix) {
  return `vr_db_${prefix}_${seq++}`;
}
function sha256(val) {
  return createHash("sha256").update(String(val), "utf8").digest("hex");
}
function addDaysIso(isoDate, deltaDays) {
  const [y, m, d] = isoDate.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + deltaDays)).toISOString().slice(0, 10);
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
async function connect(port, appName, database = "postgres") {
  const client = new Client({
    host: "127.0.0.1",
    port,
    user: "postgres",
    database,
    application_name: appName,
    connectionTimeoutMillis: 5000,
  });
  await client.connect();
  return client;
}

describe("Vendor Referrer Attribution — PG18 Acceptance Suite", () => {
  const clients = [];
  let tmpDir = "";
  let pgData = "";
  let pgLog = "";
  let pgCtl = null;
  let port = 0;
  let started = false;
  let databaseUrl = "";
  let preRetireFiles = [];
  let allMigs = [];
  let preRetireExpectedServiceCount = 0;

  let setup = null;
  let c1 = null;
  let c2 = null;

  let today = "";
  let dMinus10 = "";
  let dMinus8 = "";
  let dMinus4 = "";
  let dMinus2 = "";
  let dMinus15 = "";
  let dPlus1 = "";

  let deptByKey = {};
  let grpByCode = {};

  let OWNER = null; // SYSTEM_ADMIN + MANAGEMENT_BOD
  let BOD_CUSTOM = null; // Custom MANAGEMENT_BOD group + vendor_referrer_manage
  let ADMIN_NON_BOD = null; // SYSTEM_ADMIN, NOT in MANAGEMENT_BOD
  let BOD_NO_CAP = null; // MANAGEMENT_BOD, WITHOUT vendor_referrer_manage
  let HR_OP = null; // HR_CATALOG_OPERATOR
  let ACCOUNTING_OP = null; // ACCOUNTING_OPERATIONS
  let TL_USER = null; // Team Leader
  let EMP_USER = null; // Regular RECRUITER_OPERATIONS
  let DISABLED_BOD = null; // SYSTEM_ADMIN + MANAGEMENT_BOD, enabled = false

  let TEAM_A = "";
  let PRJ_1 = "vr-prj-1";
  let PRJ_2 = "vr-prj-2";
  let SYS_VENDOR_TEAM_ID = "";

  let NVTD_REC = null;
  let NVTD_MKT = null;
  let NVTD_IT = null;
  let NVTD_4 = null;

  let VENDOR_A = null;
  let VENDOR_B = null;
  let VENDOR_C = null;
  let VENDOR_INACTIVE = null;

  async function serviceRpc(fnName, args = [], casts = [], client = setup) {
    const placeholders = args
      .map((_, i) => (casts[i] ? `$${i + 1}::${casts[i]}` : `$${i + 1}`))
      .join(", ");
    const sql = `select public.${fnName}(${placeholders}) as data`;
    await client.query("begin; set local statement_timeout = '15s'; set local role service_role");
    try {
      const res = await client.query(sql, args);
      await client.query("commit");
      return res.rows[0]?.data;
    } catch (err) {
      await client.query("rollback").catch(() => {});
      throw err;
    }
  }

  async function tryServiceRpc(fnName, args = [], casts = [], client = setup) {
    try {
      const data = await serviceRpc(fnName, args, casts, client);
      return { ok: true, data };
    } catch (err) {
      return { ok: false, code: err?.code ?? "ERR", message: err?.message ?? String(err) };
    }
  }

  async function getAccountVersion(appUserId) {
    const { rows: [r] } = await setup.query(
      "select version from public.direct_entry_app_users where app_user_id = $1::uuid",
      [appUserId],
    );
    return r.version;
  }

  async function seedAppUser(slug, displayName, { enabled = true } = {}) {
    const auth = nextUuid();
    const app = nextUuid();
    await setup.query("insert into auth.users (id, email) values ($1::uuid, $2)", [
      auth,
      `${slug}@hrpartner.local`,
    ]);
    await setup.query(
      `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
       values ($1::uuid, $2::uuid, $3, $4, true, 1)`,
      [app, auth, displayName, enabled],
    );
    return { auth, app, slug, name: displayName };
  }

  async function assignGroup(actor, targetAppUserId, groupId, reason) {
    const ver = await getAccountVersion(targetAppUserId);
    const idemp = nextUuid();
    return serviceRpc(
      "direct_entry_authz_assign_group_member_admin",
      [actor.auth, actor.app, targetAppUserId, groupId, ver, reason, idemp, sha256(`grp:${targetAppUserId}:${groupId}:${idemp}`)],
      ["uuid", "uuid", "uuid", "uuid", "integer", "text", "uuid", "text"],
    );
  }

  async function seedPersonWithAccount({
    slug,
    displayName,
    deptId,
    withRecruiter = true,
    providerType = "hrp",
    teamId = null,
    groupId = null,
    enabled = true,
    actorForCreate = null,
  }) {
    const acc = await seedAppUser(slug, displayName, { enabled });
    let rec = null;
    const code = `VR_${slug.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 10)}_${seq}`;
    if (withRecruiter) {
      rec = nextUuid();
      await setup.query(
        `insert into public.recruiters (recruiter_id, display_name, personnel_code, personnel_position, active)
         values ($1::uuid, $2, $3, 'STAFF', true)`,
        [rec, displayName, code],
      );
      if (providerType === "hrp") {
        await setup.query(
          `insert into public.recruiter_provider_memberships (recruiter_id, provider_type, valid_from, is_current)
           values ($1::uuid, 'hrp', '2025-01-01', true)`,
          [rec],
        );
      } else if (providerType === "vendor") {
        await setup.query(
          `insert into public.recruiter_provider_memberships (recruiter_id, provider_type, valid_from, valid_to, is_current)
           values ($1::uuid, 'hrp', '2025-01-01', '2025-06-01', false)`,
          [rec],
        );
        await setup.query(
          `insert into public.recruiter_provider_memberships (recruiter_id, provider_type, vendor_id, valid_from, is_current)
           values ($1::uuid, 'vendor', $2, '2025-06-01', true)`,
          [rec, VENDOR_A.vendor_id],
        );
      }
      if (teamId) {
        await setup.query(
          `insert into public.recruiter_team_memberships (recruiter_id, team_id, valid_from, is_current)
           values ($1::uuid, $2::uuid, '2025-01-01', true)`,
          [rec, teamId],
        );
      }
      await setup.query(
        `insert into public.direct_entry_app_user_recruiter_links (app_user_id, recruiter_id, verified, valid_from, is_current)
         values ($1::uuid, $2::uuid, true, '2025-01-01', true)`,
        [acc.app, rec],
      );
    }

    let personId = null;
    if (actorForCreate && deptId) {
      const empCode = `EMP-${code}`;
      const pRes = await serviceRpc("org_department_create_person_admin", [
        actorForCreate.auth,
        actorForCreate.app,
        empCode,
        displayName,
        "2025-01-01",
        deptId,
        acc.app,
        1,
        rec,
        `Seed ${slug}`,
        nextUuid(),
        computeCreatePersonFingerprint(actorForCreate.app, {
          employee_code: empCode,
          full_name: displayName,
          joined_on: "2025-01-01",
          initial_department_ref: deptId,
          account_ref: acc.app,
          expected_account_version: 1,
          recruiter_id: rec,
          reason: `Seed ${slug}`,
        }),
      ]);
      personId = pRes.person.person_id;
    } else if (deptId) {
      personId = nextUuid();
      const empCode = `EMP-${code}`;
      await setup.query(
        `insert into public.organization_persons (person_id, employee_code, full_name, joined_on, status, recruiter_id, version)
         values ($1::uuid, $2, $3, '2025-01-01', 'ACTIVE', $4::uuid, 1)`,
        [personId, empCode, displayName, rec],
      );
      await setup.query(
        `insert into public.organization_account_person_links (app_user_id, person_id, started_at, reason)
         values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'Seed account-person link')`,
        [acc.app, personId],
      );
      await setup.query(
        `insert into public.organization_person_department_memberships (person_id, department_id, started_at, reason)
         values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'Seed person department membership')`,
        [personId, deptId],
      );
    }

    if (groupId && actorForCreate) {
      await assignGroup(actorForCreate, acc.app, groupId, `Assign ${slug}`);
    }

    return { ...acc, rec, personId, code };
  }

  async function seedDirectEntry({
    creatorAppUserId,
    projectId,
    firstWorkDate,
    recruiterId,
    teamId,
    providerType,
    vendorId = null,
    submissionState = "SUBMITTED",
    deletedAt = null,
    voidedAt = null,
    bypassValidationTrigger = false,
  }) {
    const candId = nextUuid();
    const subId = nextUuid();
    const entryId = nextUuid();
    const empCode = `hrp-${firstWorkDate.slice(0, 4)}-${String(seq++).padStart(6, "0")}`;

    await setup.query("begin");
    try {
      await setup.query("insert into public.direct_entry_candidates (candidate_id) values ($1::uuid)", [candId]);
      await setup.query(
        "insert into public.direct_entry_submissions (submission_id, created_by_user_id, state) values ($1::uuid, $2::uuid, 'DRAFT')",
        [subId, creatorAppUserId],
      );

      if (bypassValidationTrigger) {
        await setup.query("alter table public.direct_entries disable trigger direct_entry_validate_identity");
      }
      try {
        await setup.query(
          `insert into public.direct_entries (
             entry_id, submission_id, candidate_id, created_by_user_id, project_id, first_work_date,
             employee_code, worker_details, recruiter_id, team_id, provider_type, vendor_id, labor_type,
             voided_at, voided_by_user_id
           ) values ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, $6::date, $7, $8::jsonb, $9::uuid, $10::uuid, $11, $12, 'TEMPORARY', $13::timestamptz, $14::uuid)`,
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
              national_id: { state: "omitted" },
              address: { state: "unknown" },
              phone: { state: "unknown" },
            }),
            recruiterId,
            teamId,
            providerType,
            providerType === "vendor" ? vendorId : null,
            voidedAt,
            voidedAt ? creatorAppUserId : null,
          ],
        );
      } finally {
        if (bypassValidationTrigger) {
          await setup.query("alter table public.direct_entries enable trigger direct_entry_validate_identity");
        }
      }
      if (submissionState === "SUBMITTED") {
        await setup.query(
          "update public.direct_entry_submissions set state = 'SUBMITTED', submitted_at = now(), version = version + 1 where submission_id = $1::uuid",
          [subId],
        );
      }
      await setup.query("commit");
    } catch (err) {
      await setup.query("rollback").catch(() => {});
      throw err;
    }
    if (deletedAt) {
      await setup.query(
        "update public.direct_entries set deleted_at = $2::timestamptz, version = version + 1 where entry_id = $1::uuid",
        [entryId, deletedAt],
      );
    }
    return entryId;
  }

  before(async () => {
    const initdb = binary("initdb");
    pgCtl = binary("pg_ctl");
    assert.ok(initdb && pgCtl, "PostgreSQL 18 initdb and pg_ctl binaries are required");

    tmpDir = await mkdtemp(path.join(os.tmpdir(), "vr-attribution-pg18-"));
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

    setup = await connect(port, "vr-setup");
    c1 = await connect(port, "vr-race-1");
    c2 = await connect(port, "vr-race-2");
    clients.push(setup, c1, c2);

    await setup.query(
      "create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;" +
        " create schema auth; create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}'::jsonb);",
    );

    databaseUrl = `postgres://postgres@127.0.0.1:${port}/postgres`;
    allMigs = (await readdir(MIGRATION_DIR)).filter((f) => f.endsWith(".sql")).sort();
    assert.ok(allMigs.includes(VENDOR_REFERRER_ATTRIBUTION_MIGRATION_NAME));
    assert.ok(allMigs.includes(VENDOR_SNAPSHOT_MIGRATION_NAME));
    assert.ok(allMigs.includes(PRE_RETIRE_CUTOFF_MIGRATION_NAME));
    assert.ok(allMigs.includes(RETIRE_VENDOR_REFERRER_FLOW_MIGRATION_NAME));
    preRetireFiles = allMigs.filter((f) => f <= PRE_RETIRE_CUTOFF_MIGRATION_NAME);
    const preRetireDir = path.join(tmpDir, "pre-retire-migrations");
    await mkdir(preRetireDir, { recursive: true });
    for (const fileName of preRetireFiles) {
      await copyFile(path.join(MIGRATION_DIR, fileName), path.join(preRetireDir, fileName));
    }

    const applyRes = await runMigrationApply({
      directory: preRetireDir,
      loadConfig: async () => ({ databaseUrl, projectRef: "pg18test", usesPooler: false }),
      createClient: (url) => new Client({ connectionString: url }),
      log: () => {},
    });
    assert.equal(applyRes.totalCount, preRetireFiles.length);
    assert.equal(applyRes.appliedCount, preRetireFiles.length, "Pre-retirement migration chain up to 20261128230000 must apply cleanly from scratch");
    assert.equal(applyRes.skippedCount, 0);
    assert.ok(allMigs.indexOf(HR_BULLETINS_MIGRATION_NAME) >= 0);
    assert.ok(allMigs.indexOf(HR_BULLETINS_MIGRATION_NAME) < allMigs.indexOf(VENDOR_REFERRER_ATTRIBUTION_MIGRATION_NAME));
    assert.ok(allMigs.indexOf(VENDOR_REFERRER_ATTRIBUTION_MIGRATION_NAME) < allMigs.indexOf(VENDOR_SNAPSHOT_MIGRATION_NAME));

    // Idempotent second run skips all pre-retirement migrations & verifies checksums/postconditions
    const rerunRes = await runMigrationApply({
      directory: preRetireDir,
      loadConfig: async () => ({ databaseUrl, projectRef: "pg18test", usesPooler: false }),
      createClient: (url) => new Client({ connectionString: url }),
      log: () => {},
    });
    assert.equal(rerunRes.appliedCount, 0);
    assert.equal(rerunRes.skippedCount, preRetireFiles.length);

    // Compute Vietnam business dates
    const { rows: [dRow] } = await setup.query(
      "select public.direct_entry_authorization_date()::text as today",
    );
    today = dRow.today;
    dMinus15 = addDaysIso(today, -15);
    dMinus10 = addDaysIso(today, -10);
    dMinus8 = addDaysIso(today, -8);
    dMinus4 = addDaysIso(today, -4);
    dMinus2 = addDaysIso(today, -2);
    dPlus1 = addDaysIso(today, 1);

    const { rows: depts } = await setup.query(
      "select department_id::text, system_key from public.organization_departments where is_active = true",
    );
    deptByKey = Object.fromEntries(depts.map((d) => [d.system_key, d.department_id]));
    assert.ok(deptByKey.MANAGEMENT_BOD && deptByKey.RECRUITMENT && deptByKey.ACCOUNTING && deptByKey.MARKETING && deptByKey.IT);

    const { rows: grps } = await setup.query(
      "select group_id::text, code from public.authz_user_groups where active = true",
    );
    grpByCode = Object.fromEntries(grps.map((g) => [g.code, g.group_id]));
    assert.ok(grpByCode.SYSTEM_ADMIN && grpByCode.HR_CATALOG_OPERATOR && grpByCode.RECRUITER_OPERATIONS && grpByCode.ACCOUNTING_OPERATIONS && grpByCode.LEAVE_BOD_APPROVER);

    // Seed Owner (SYSTEM_ADMIN + MANAGEMENT_BOD)
    OWNER = await seedPersonWithAccount({
      slug: "owner",
      displayName: "Owner BoD",
      deptId: deptByKey.MANAGEMENT_BOD,
      withRecruiter: false,
    });
    await setup.query(
      `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason, is_protected, protected_reason)
       values ($1::uuid, $2::uuid, 'ADMIN_ASSIGNMENT', 'Seed Owner', true, 'PROTECTED_OWNER_ADMIN')`,
      [grpByCode.SYSTEM_ADMIN, OWNER.app],
    );

    // Seed team, projects, and system vendor team id
    TEAM_A = nextUuid();
    await setup.query(
      "insert into public.teams (team_id, code, display_name, active, version) values ($1::uuid, 'vr_team_a', 'Đội VR A', true, 1)",
      [TEAM_A],
    );
    await setup.query(
      `insert into public.direct_entry_projects (project_id, display_name, active, version)
       values ($1, 'Dự án VR 1', true, 1), ($2, 'Dự án VR 2', true, 1)`,
      [PRJ_1, PRJ_2],
    );
    await setup.query(
      `insert into public.direct_entry_project_team_scopes (project_id, team_id, valid_from, is_current, version, granted_by_user_id)
       values ($1, $3::uuid, '2025-01-01', true, 1, $4::uuid), ($2, $3::uuid, '2025-01-01', true, 1, $4::uuid)`,
      [PRJ_1, PRJ_2, TEAM_A, OWNER.app],
    );
    const { rows: [svt] } = await setup.query(
      "select public.direct_entry_system_vendor_team_id()::text as team_id",
    );
    SYS_VENDOR_TEAM_ID = svt.team_id;

    // Seed HR_OP & Vendors via direct_entry_create_vendor
    HR_OP = await seedPersonWithAccount({
      slug: "hrop",
      displayName: "HR Catalog Operator",
      deptId: deptByKey.RECRUITMENT,
      withRecruiter: false,
      groupId: grpByCode.HR_CATALOG_OPERATOR,
      actorForCreate: OWNER,
    });

    VENDOR_A = await serviceRpc(
      "direct_entry_create_vendor",
      [OWNER.auth, OWNER.app, 0, "VND_ALPHA", "Vendor Alpha", dMinus10, "Seed Vendor A", nextKey("va")],
      ["uuid", "uuid", "integer", "text", "text", "date", "text", "text"],
    );
    VENDOR_B = await serviceRpc(
      "direct_entry_create_vendor",
      [OWNER.auth, OWNER.app, 0, "VND_BETA", "Vendor Beta", dMinus10, "Seed Vendor B", nextKey("vb")],
      ["uuid", "uuid", "integer", "text", "text", "date", "text", "text"],
    );
    VENDOR_C = await serviceRpc(
      "direct_entry_create_vendor",
      [OWNER.auth, OWNER.app, 0, "VND_GAMMA", "Vendor Gamma", dMinus10, "Seed Vendor C", nextKey("vc")],
      ["uuid", "uuid", "integer", "text", "text", "date", "text", "text"],
    );
    VENDOR_INACTIVE = await serviceRpc(
      "direct_entry_create_vendor",
      [OWNER.auth, OWNER.app, 0, "VND_DEAD", "Vendor Inactive", dMinus10, "Seed Vendor Dead", nextKey("vd")],
      ["uuid", "uuid", "integer", "text", "text", "date", "text", "text"],
    );
    await serviceRpc(
      "direct_entry_set_vendor_active",
      [OWNER.auth, OWNER.app, VENDOR_INACTIVE.vendor_id, false, VENDOR_INACTIVE.version, "Deactivate vendor", nextKey("vd_off")],
      ["uuid", "uuid", "text", "boolean", "integer", "text", "text"],
    );

    // Seed remaining authorization personas
    ADMIN_NON_BOD = await seedPersonWithAccount({
      slug: "admin_non_bod",
      displayName: "Admin Non-BoD",
      deptId: deptByKey.RECRUITMENT,
      withRecruiter: false,
      groupId: grpByCode.SYSTEM_ADMIN,
      actorForCreate: OWNER,
    });
    BOD_NO_CAP = await seedPersonWithAccount({
      slug: "bod_no_cap",
      displayName: "BoD Without Capability",
      deptId: deptByKey.MANAGEMENT_BOD,
      withRecruiter: false,
      groupId: grpByCode.LEAVE_BOD_APPROVER,
      actorForCreate: OWNER,
    });
    ACCOUNTING_OP = await seedPersonWithAccount({
      slug: "acct",
      displayName: "Accounting User",
      deptId: deptByKey.ACCOUNTING,
      withRecruiter: false,
      groupId: grpByCode.ACCOUNTING_OPERATIONS,
      actorForCreate: OWNER,
    });
    EMP_USER = await seedPersonWithAccount({
      slug: "emp",
      displayName: "Regular Employee",
      deptId: deptByKey.RECRUITMENT,
      teamId: TEAM_A,
      groupId: grpByCode.RECRUITER_OPERATIONS,
      actorForCreate: OWNER,
    });
    TL_USER = await seedPersonWithAccount({
      slug: "tl",
      displayName: "Team Leader User",
      deptId: deptByKey.RECRUITMENT,
      teamId: TEAM_A,
      groupId: grpByCode.RECRUITER_OPERATIONS,
      actorForCreate: OWNER,
    });
    await serviceRpc(
      "direct_entry_designate_team_leader",
      [OWNER.auth, OWNER.app, TEAM_A, TL_USER.app, today, 1, "Designate TL", nextKey("tl_des")],
      ["uuid", "uuid", "uuid", "uuid", "date", "integer", "text", "text"],
    );
    DISABLED_BOD = await seedPersonWithAccount({
      slug: "dis_bod",
      displayName: "Disabled BoD",
      deptId: deptByKey.MANAGEMENT_BOD,
      withRecruiter: false,
      groupId: grpByCode.SYSTEM_ADMIN,
      actorForCreate: OWNER,
    });
    await serviceRpc(
      "direct_entry_disable_app_user",
      [OWNER.auth, OWNER.app, DISABLED_BOD.app, await getAccountVersion(DISABLED_BOD.app), "Disable BoD user", nextKey("dis_bod")],
      ["uuid", "uuid", "uuid", "integer", "text", "text"],
    );

    // Seed cross-department eligible HRP recruiters
    NVTD_REC = await seedPersonWithAccount({
      slug: "nvtd_rec",
      displayName: "NVTD Tuyển Dụng",
      deptId: deptByKey.RECRUITMENT,
      teamId: TEAM_A,
      actorForCreate: OWNER,
    });
    NVTD_MKT = await seedPersonWithAccount({
      slug: "nvtd_mkt",
      displayName: "NVTD Marketing",
      deptId: deptByKey.MARKETING,
      actorForCreate: OWNER,
    });
    NVTD_IT = await seedPersonWithAccount({
      slug: "nvtd_it",
      displayName: "NVTD IT",
      deptId: deptByKey.IT,
      actorForCreate: OWNER,
    });
    NVTD_4 = await seedPersonWithAccount({
      slug: "nvtd_4",
      displayName: "NVTD Thứ Tư",
      deptId: deptByKey.RECRUITMENT,
      teamId: TEAM_A,
      actorForCreate: OWNER,
    });
  });

  after(async () => {
    for (const c of clients) {
      await c?.end().catch(() => {});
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

  it("1. Migration hygiene, FORCE RLS, 0 policies/grants, 7 service_role RPCs, and combined S0-T1-C allowlist", async () => {
    for (const migName of [VENDOR_REFERRER_ATTRIBUTION_MIGRATION_NAME, VENDOR_SNAPSHOT_MIGRATION_NAME]) {
      const sqlText = await readFile(path.join(MIGRATION_DIR, migName), "utf8");
      assert.equal(sqlText.includes("\r"), false, `${migName} must use strict LF`);
      assert.equal(sqlText.replace(/--[^\n]*/g, "").includes("@"), false, `Zero literal '@' in ${migName}`);
      assert.equal(/\bsavepoint\b/i.test(sqlText), false, `Zero SAVEPOINT in ${migName}`);
      assert.equal(/\balter\s+default\s+privileges\b/i.test(sqlText), false, `Zero ALTER DEFAULT PRIVILEGES in ${migName}`);
      assert.equal(/\bbtree_gist\b/i.test(sqlText), false, `Zero btree_gist dependency in ${migName}`);
    }

    const { rows: [snapCol] } = await setup.query(
      `select exists (
         select 1
           from information_schema.columns
          where table_schema = 'public'
            and table_name = 'direct_entries'
            and column_name = 'vendor_id'
       ) as has_col,
       exists (
         select 1
           from pg_catalog.pg_indexes
          where schemaname = 'public'
            and tablename = 'direct_entries'
            and indexname = 'direct_entries_vendor_reporting_idx'
       ) as has_idx`,
    );
    assert.equal(snapCol.has_col, true, "direct_entries.vendor_id column present");
    assert.equal(snapCol.has_idx, true, "direct_entries_vendor_reporting_idx index present");

    const { rows: tables } = await setup.query(
      `select c.relname,
              c.relrowsecurity,
              c.relforcerowsecurity,
              (select count(*)::int from pg_catalog.pg_policies p where p.schemaname = 'public' and p.tablename = c.relname) as policy_count,
              pg_catalog.has_table_privilege('public', c.oid, 'SELECT') as pub_sel,
              pg_catalog.has_table_privilege('anon', c.oid, 'SELECT') as anon_sel,
              pg_catalog.has_table_privilege('authenticated', c.oid, 'SELECT') as auth_sel,
              pg_catalog.has_table_privilege('service_role', c.oid, 'SELECT') as svc_sel,
              pg_catalog.has_table_privilege('service_role', c.oid, 'INSERT') as svc_ins,
              pg_catalog.has_table_privilege('service_role', c.oid, 'UPDATE') as svc_upd,
              pg_catalog.has_table_privilege('service_role', c.oid, 'DELETE') as svc_del
         from pg_catalog.pg_class c
         join pg_catalog.pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public'
          and c.relname in ('vendor_referrer_links', 'vendor_referrer_audit_events')
        order by c.relname`,
    );
    assert.equal(tables.length, 2);
    for (const t of tables) {
      assert.equal(t.relrowsecurity, true, `${t.relname} RLS enabled`);
      assert.equal(t.relforcerowsecurity, true, `${t.relname} FORCE RLS enabled`);
      assert.equal(t.policy_count, 0, `${t.relname} must have 0 RLS policies`);
      assert.equal(t.pub_sel, false, `${t.relname} public SELECT revoked`);
      assert.equal(t.anon_sel, false, `${t.relname} anon SELECT revoked`);
      assert.equal(t.auth_sel, false, `${t.relname} authenticated SELECT revoked`);
      assert.equal(t.svc_sel, false, `${t.relname} service_role SELECT revoked`);
      assert.equal(t.svc_ins, false, `${t.relname} service_role INSERT revoked`);
      assert.equal(t.svc_upd, false, `${t.relname} service_role UPDATE revoked`);
      assert.equal(t.svc_del, false, `${t.relname} service_role DELETE revoked`);
    }

    for (const sig of VENDOR_REFERRER_ATTRIBUTION_RPC_SIGNATURES) {
      const { rows: [fn] } = await setup.query(
        `select p.prosecdef,
                p.proconfig,
                pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec,
                pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec
           from pg_catalog.pg_proc p
          where p.oid = $1::pg_catalog.regprocedure`,
        [sig],
      );
      assert.ok(fn, `Missing RPC ${sig}`);
      assert.equal(fn.prosecdef, true, `${sig} SECURITY DEFINER`);
      assert.ok((fn.proconfig ?? []).includes("search_path=pg_catalog, public"), `${sig} locked search_path`);
      assert.equal(fn.svc_exec, true, `${sig} service_role EXECUTE`);
      assert.equal(fn.pub_exec, false, `${sig} public EXECUTE revoked`);
      assert.equal(fn.anon_exec, false, `${sig} anon EXECUTE revoked`);
      assert.equal(fn.auth_exec, false, `${sig} authenticated EXECUTE revoked`);
    }

    for (const sig of INTERNAL_HELPERS) {
      const { rows: [fn] } = await setup.query(
        `select p.prosecdef,
                p.proconfig,
                pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec,
                pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec
           from pg_catalog.pg_proc p
          where p.oid = $1::pg_catalog.regprocedure`,
        [sig],
      );
      assert.ok(fn, `Missing internal helper ${sig}`);
      assert.equal(fn.prosecdef, true, `${sig} SECURITY DEFINER`);
      assert.ok((fn.proconfig ?? []).includes("search_path=pg_catalog, public"), `${sig} locked search_path`);
      assert.equal(fn.svc_exec, false, `${sig} service_role EXECUTE revoked`);
      assert.equal(fn.pub_exec, false, `${sig} public EXECUTE revoked`);
      assert.equal(fn.anon_exec, false, `${sig} anon EXECUTE revoked`);
      assert.equal(fn.auth_exec, false, `${sig} authenticated EXECUTE revoked`);
    }

    const s0Sql = await readFile(path.join(MIGRATION_DIR, S0_T1_C_MIGRATION_NAME), "utf8");
    const appliedFlags = buildS0T1CAppliedFlags(new Set(preRetireFiles));
    const postcond = await verifyS0T1CSecurityPostconditions(
      setup,
      s0Sql,
      appliedFlags,
    );
    assert.equal(postcond.ok, true, `S0-T1-C postcondition failed: ${postcond.reason}`);
    const expectedServiceCount =
      317 +
      Number(appliedFlags.assignmentAccessProbeApplied) +
      HR_BULLETINS_RPC_SIGNATURES.length +
      COLLABORATORS_CATALOG_RPC_SIGNATURES.length +
      (appliedFlags.publicJobsApplied ? PUBLIC_JOBS_PORTAL_RPC_SIGNATURES.length : 0) +
      (appliedFlags.publicJobApplicationsApplied ? PUBLIC_JOB_APPLICATIONS_RPC_SIGNATURES.length : 0) +
      (appliedFlags.partnerAccountsAndVendorPortalApplied
        ? PARTNER_ACCOUNTS_AND_VENDOR_PORTAL_ADDED_RPC_SIGNATURES.length -
          PARTNER_ACCOUNTS_AND_VENDOR_PORTAL_RETIRED_RPC_SIGNATURES.length
        : 0);
    preRetireExpectedServiceCount = expectedServiceCount;
    assert.equal(postcond.details.expectedServiceCount, expectedServiceCount);
    assert.equal(postcond.details.actualServiceCount, expectedServiceCount);
    assert.equal(postcond.details.exposedClientOrPublicCount, 0);
    assert.equal(postcond.details.unsafeSecdefSearchPathCount, 0);
  });

  it("2. Permission Groups ceiling & Strict BoD Authorization Double-Key across all 7 RPCs", async () => {
    // Reject vendor_referrer_manage on team group (via create_group_admin, update_group_admin, and trigger)
    const teamGroupCreateErr = await tryServiceRpc(
      "direct_entry_authz_create_group_admin",
      [
        OWNER.auth,
        OWNER.app,
        "TEAM_VR_BAD",
        "Nhóm tổ sai quyền",
        "",
        deptByKey.RECRUITMENT,
        TEAM_A,
        ["vendor_referrer_manage"],
        null,
        "Test team group rejection",
        nextUuid(),
        sha256("team_vr_bad"),
      ],
      ["uuid", "uuid", "text", "text", "text", "uuid", "uuid", "text[]", "jsonb", "text", "uuid", "text"],
    );
    assert.equal(teamGroupCreateErr.ok, false);
    assert.equal(teamGroupCreateErr.code, "22023");
    assert.match(teamGroupCreateErr.message, /GROUP_CAPABILITY_FORBIDDEN_FOR_TEAM_GROUP/);

    // Create a clean team group, then try update_group_admin adding vendor_referrer_manage
    const cleanTeamGroup = await serviceRpc(
      "direct_entry_authz_create_group_admin",
      [
        OWNER.auth,
        OWNER.app,
        "TEAM_VR_CLEAN",
        "Nhóm tổ sạch",
        "",
        deptByKey.RECRUITMENT,
        TEAM_A,
        ["entry_team"],
        null,
        "Create clean team group",
        nextUuid(),
        sha256("team_vr_clean"),
      ],
      ["uuid", "uuid", "text", "text", "text", "uuid", "uuid", "text[]", "jsonb", "text", "uuid", "text"],
    );
    const teamGroupUpdateErr = await tryServiceRpc(
      "direct_entry_authz_update_group_admin",
      [
        OWNER.auth,
        OWNER.app,
        cleanTeamGroup.group_id,
        cleanTeamGroup.version,
        "Nhóm tổ sạch",
        "",
        deptByKey.RECRUITMENT,
        TEAM_A,
        true,
        ["entry_team", "vendor_referrer_manage"],
        null,
        "Test update team group rejection",
        nextUuid(),
        sha256("team_vr_upd_bad"),
      ],
      ["uuid", "uuid", "uuid", "integer", "text", "text", "uuid", "uuid", "boolean", "text[]", "jsonb", "text", "uuid", "text"],
    );
    assert.equal(teamGroupUpdateErr.ok, false);
    assert.equal(teamGroupUpdateErr.code, "22023");
    assert.match(teamGroupUpdateErr.message, /GROUP_CAPABILITY_FORBIDDEN_FOR_TEAM_GROUP/);

    // Direct SQL trigger check on team group
    await assert.rejects(
      setup.query(
        "insert into public.authz_user_group_capabilities (group_id, capability, reason) values ($1::uuid, 'vendor_referrer_manage', 'Direct trigger probe')",
        [cleanTeamGroup.group_id],
      ),
      (err) => err?.code === "22023" && /GROUP_CAPABILITY_FORBIDDEN_FOR_TEAM_GROUP/.test(err.message),
    );

    // Reject vendor_referrer_manage on non-BoD department groups (Recruitment, Accounting, Marketing, IT)
    for (const deptKey of ["RECRUITMENT", "ACCOUNTING", "MARKETING", "IT"]) {
      const deptErr = await tryServiceRpc(
        "direct_entry_authz_create_group_admin",
        [
          OWNER.auth,
          OWNER.app,
          `DEPT_${deptKey}_VR_BAD`,
          `Nhóm ${deptKey} sai quyền`,
          "",
          deptByKey[deptKey],
          null,
          ["vendor_referrer_manage"],
          null,
          `Reject ${deptKey}`,
          nextUuid(),
          sha256(`dept_bad_${deptKey}`),
        ],
        ["uuid", "uuid", "text", "text", "text", "uuid", "uuid", "text[]", "jsonb", "text", "uuid", "text"],
      );
      assert.equal(deptErr.ok, false, `${deptKey} must reject vendor_referrer_manage`);
      assert.equal(deptErr.code, "22023");
      assert.match(deptErr.message, /GROUP_CAPABILITY_FORBIDDEN_FOR_DEPARTMENT_GROUP/);
    }

    // Also test direct SQL trigger check on non-BoD department group (HR_CATALOG_OPERATOR)
    await assert.rejects(
      setup.query(
        "insert into public.authz_user_group_capabilities (group_id, capability, reason) values ($1::uuid, 'vendor_referrer_manage', 'Direct dept trigger probe')",
        [grpByCode.HR_CATALOG_OPERATOR],
      ),
      (err) => err?.code === "22023" && /GROUP_CAPABILITY_FORBIDDEN_FOR_DEPARTMENT_GROUP/.test(err.message),
    );

    // SYSTEM_ADMIN has vendor_referrer_manage seeded, and MANAGEMENT_BOD department group allows it
    const bodGroup = await serviceRpc(
      "direct_entry_authz_create_group_admin",
      [
        OWNER.auth,
        OWNER.app,
        "BOD_VENDOR_REFERRER",
        "BoD Người giới thiệu Vendor",
        "Quản lý người giới thiệu Vendor",
        deptByKey.MANAGEMENT_BOD,
        null,
        ["vendor_referrer_manage"],
        null,
        "Create BoD vendor referrer group",
        nextUuid(),
        sha256("bod_vr_ok"),
      ],
      ["uuid", "uuid", "text", "text", "text", "uuid", "uuid", "text[]", "jsonb", "text", "uuid", "text"],
    );
    assert.deepEqual(bodGroup.capabilities, ["vendor_referrer_manage"]);

    BOD_CUSTOM = await seedPersonWithAccount({
      slug: "bod_custom",
      displayName: "Custom BoD User",
      deptId: deptByKey.MANAGEMENT_BOD,
      withRecruiter: false,
      groupId: bodGroup.group_id,
      actorForCreate: OWNER,
    });

    // direct_entry_resolve_actor_context exposes vendor_referrer_manage cleanly
    const ownerCtx = await serviceRpc("direct_entry_resolve_actor_context", [OWNER.auth], ["uuid"]);
    assert.ok(ownerCtx.capabilities.includes("vendor_referrer_manage"));
    assert.ok(ownerCtx.capabilities.includes("bulletin_manage"));
    assert.ok(ownerCtx.effective_grants.some(
      (g) => g.capability === "bulletin_manage" && g.scope_kind === "ALL" && g.scope_id === null,
    ));
    assert.ok(
      ownerCtx.effective_grants.some(
        (g) => g.capability === "vendor_referrer_manage" && g.scope_kind === "ALL" && g.scope_id === null,
      ),
    );
    const bulletinArchive = await serviceRpc("hr_bulletin_list_archive", [OWNER.auth, OWNER.app], ["uuid", "uuid"]);
    assert.equal(bulletinArchive.can_manage, true);

    const bodCustomCtx = await serviceRpc("direct_entry_resolve_actor_context", [BOD_CUSTOM.auth], ["uuid"]);
    assert.deepEqual(bodCustomCtx.capabilities, ["vendor_referrer_manage"]);

    // Allowed BoD actors succeed on get_actor_access
    for (const allowed of [OWNER, BOD_CUSTOM]) {
      const access = await serviceRpc("direct_entry_vendor_referrer_get_actor_access", [allowed.auth, allowed.app], ["uuid", "uuid"]);
      assert.deepEqual(access, {
        can_manage: true,
        can_view_report: true,
        has_capability: true,
        is_active_bod: true,
      });
    }

    // All 7 unauthorized personas fail closed (get_actor_access.can_manage = false AND 6 operational RPCs raise 42501)
    const deniedPersonas = [
      { label: "Admin in SYSTEM_ADMIN but NOT active in MANAGEMENT_BOD", user: ADMIN_NON_BOD, expCap: true, expBod: false },
      { label: "MANAGEMENT_BOD member WITHOUT vendor_referrer_manage", user: BOD_NO_CAP, expCap: false, expBod: true },
      { label: "HR operator", user: HR_OP, expCap: false, expBod: false },
      { label: "Accounting / Vendor Finance", user: ACCOUNTING_OP, expCap: false, expBod: false },
      { label: "Team Leader", user: TL_USER, expCap: false, expBod: false },
      { label: "Regular Employee", user: EMP_USER, expCap: false, expBod: false },
      { label: "Disabled BoD user", user: DISABLED_BOD, expCap: null, expBod: null },
    ];

    for (const p of deniedPersonas) {
      if (p.user !== DISABLED_BOD) {
        const acc = await serviceRpc("direct_entry_vendor_referrer_get_actor_access", [p.user.auth, p.user.app], ["uuid", "uuid"]);
        assert.equal(acc.can_manage, false, `${p.label}: can_manage=false`);
        assert.equal(acc.can_view_report, false, `${p.label}: can_view_report=false`);
        assert.equal(acc.has_capability, p.expCap, `${p.label}: has_capability`);
        assert.equal(acc.is_active_bod, p.expBod, `${p.label}: is_active_bod`);
      } else {
        const accErr = await tryServiceRpc("direct_entry_vendor_referrer_get_actor_access", [p.user.auth, p.user.app], ["uuid", "uuid"]);
        assert.equal(accErr.ok, false);
        assert.equal(accErr.code, "42501");
      }

      const calls = [
        ["direct_entry_vendor_referrer_list_candidates", [p.user.auth, p.user.app, null, 50], ["uuid", "uuid", "text", "integer"]],
        ["direct_entry_vendor_referrer_list_vendors", [p.user.auth, p.user.app, null, false, 1, 25], ["uuid", "uuid", "text", "boolean", "integer", "integer"]],
        ["direct_entry_vendor_referrer_get_history", [p.user.auth, p.user.app, VENDOR_A.vendor_id], ["uuid", "uuid", "text"]],
        ["direct_entry_vendor_referrer_assign", [p.user.auth, p.user.app, VENDOR_A.vendor_id, NVTD_REC.personId, today, null, "Denied probe", nextKey("den_a")], ["uuid", "uuid", "text", "uuid", "date", "uuid", "text", "text"]],
        ["direct_entry_vendor_referrer_revoke", [p.user.auth, p.user.app, VENDOR_A.vendor_id, today, null, "Denied probe", nextKey("den_r")], ["uuid", "uuid", "text", "date", "uuid", "text", "text"]],
        ["direct_entry_vendor_referrer_monthly_report", [p.user.auth, p.user.app, "ALL", null, null, null], ["uuid", "uuid", "text", "uuid", "text", "text"]],
      ];
      for (const [fn, args, casts] of calls) {
        const res = await tryServiceRpc(fn, args, casts);
        assert.equal(res.ok, false, `${p.label}: ${fn} must reject`);
        assert.equal(res.code, "42501", `${p.label}: ${fn} expected 42501, got ${res.code} (${res.message})`);
      }
    }

    // Dynamic BoD double-key revocation: ending MANAGEMENT_BOD membership immediately revokes all 7 RPCs
    const tempBodUser = await seedPersonWithAccount({
      slug: "bod_temp_revoke",
      displayName: "Temp BoD User",
      deptId: deptByKey.MANAGEMENT_BOD,
      withRecruiter: false,
      groupId: bodGroup.group_id,
      actorForCreate: OWNER,
    });
    const tempBefore = await serviceRpc("direct_entry_vendor_referrer_get_actor_access", [tempBodUser.auth, tempBodUser.app], ["uuid", "uuid"]);
    assert.equal(tempBefore.can_manage, true);
    await setup.query(
      `update public.organization_person_department_memberships
          set ended_at = now(),
              ended_reason = 'Transfer out of BoD',
              ended_by_app_user_id = $2::uuid,
              version = version + 1
        where person_id = $1::uuid and ended_at is null`,
      [tempBodUser.personId, OWNER.app],
    );
    const tempAfter = await serviceRpc("direct_entry_vendor_referrer_get_actor_access", [tempBodUser.auth, tempBodUser.app], ["uuid", "uuid"]);
    assert.equal(tempAfter.can_manage, false);
    assert.equal(tempAfter.can_view_report, false);
    assert.equal(tempAfter.has_capability, true);
    assert.equal(tempAfter.is_active_bod, false);
    for (const [fn, args, casts] of [
      ["direct_entry_vendor_referrer_list_candidates", [tempBodUser.auth, tempBodUser.app, null, 50], ["uuid", "uuid", "text", "integer"]],
      ["direct_entry_vendor_referrer_list_vendors", [tempBodUser.auth, tempBodUser.app, null, false, 1, 25], ["uuid", "uuid", "text", "boolean", "integer", "integer"]],
      ["direct_entry_vendor_referrer_get_history", [tempBodUser.auth, tempBodUser.app, VENDOR_A.vendor_id], ["uuid", "uuid", "text"]],
      ["direct_entry_vendor_referrer_assign", [tempBodUser.auth, tempBodUser.app, VENDOR_A.vendor_id, NVTD_REC.personId, today, null, "Revoked BoD", nextKey("bod_rev_a")], ["uuid", "uuid", "text", "uuid", "date", "uuid", "text", "text"]],
      ["direct_entry_vendor_referrer_revoke", [tempBodUser.auth, tempBodUser.app, VENDOR_A.vendor_id, today, null, "Revoked BoD", nextKey("bod_rev_r")], ["uuid", "uuid", "text", "date", "uuid", "text", "text"]],
      ["direct_entry_vendor_referrer_monthly_report", [tempBodUser.auth, tempBodUser.app, "ALL", null, null, null], ["uuid", "uuid", "text", "uuid", "text", "text"]],
    ]) {
      const res = await tryServiceRpc(fn, args, casts);
      assert.equal(res.ok, false, `Ended BoD user: ${fn} must fail closed`);
      assert.equal(res.code, "42501");
    }
  });

  it("3. Referrer eligibility, cross-department rule (Recruitment/Marketing/IT), and Vendor lifecycle", async () => {
    // Seed 5 ineligible persons
    const inactivePerson = await seedPersonWithAccount({
      slug: "inelig_inactive",
      displayName: "Ineligible Inactive Person",
      deptId: deptByKey.RECRUITMENT,
      teamId: TEAM_A,
      actorForCreate: OWNER,
    });
    await setup.query(
      "update public.organization_persons set status = 'INACTIVE', deactivated_at = now() where person_id = $1::uuid",
      [inactivePerson.personId],
    );

    const noRecruiterPerson = await seedPersonWithAccount({
      slug: "inelig_norec",
      displayName: "Ineligible No Recruiter",
      deptId: deptByKey.MARKETING,
      withRecruiter: false,
      actorForCreate: OWNER,
    });

    const vendorRecruiterPerson = await seedPersonWithAccount({
      slug: "inelig_vendor_rec",
      displayName: "Ineligible Vendor Recruiter",
      deptId: deptByKey.RECRUITMENT,
      providerType: "vendor",
    });

    const endedDeptPerson = await seedPersonWithAccount({
      slug: "inelig_ended_dept",
      displayName: "Ineligible Ended Dept",
      deptId: deptByKey.IT,
      actorForCreate: OWNER,
    });
    await setup.query(
      "update public.organization_person_department_memberships set ended_at = now(), ended_reason = 'Ended dept membership', ended_by_app_user_id = $2::uuid, version = version + 1 where person_id = $1::uuid and ended_at is null",
      [endedDeptPerson.personId, OWNER.app],
    );

    const sharedRecParent = await seedPersonWithAccount({
      slug: "inelig_coll_a",
      displayName: "Ineligible Collision A",
      deptId: deptByKey.RECRUITMENT,
      teamId: TEAM_A,
      actorForCreate: OWNER,
    });
    const sharedRecSecondId = nextUuid();
    await setup.query(
      `insert into public.organization_persons (person_id, employee_code, full_name, joined_on, status, recruiter_id, version)
       values ($1::uuid, 'EMP-COLL-B', 'Ineligible Collision B', '2025-01-01', 'ACTIVE', null, 1)`,
      [sharedRecSecondId],
    );
    await setup.query(
      "update public.organization_account_person_links set ended_at = now(), ended_reason = 'Re-link probe', ended_by_app_user_id = $2::uuid, version = version + 1 where app_user_id = $1::uuid and ended_at is null",
      [sharedRecParent.app, OWNER.app],
    );
    await setup.query(
      `insert into public.organization_account_person_links (app_user_id, person_id, started_at, reason)
       values ($1::uuid, $2::uuid, now(), 'Collision probe')`,
      [sharedRecParent.app, sharedRecSecondId],
    );
    const sharedRecCloneId = sharedRecSecondId;

    // list_candidates includes cross-department eligible HRP recruiters (RECRUITMENT, MARKETING, IT), excludes all ineligible
    const candList = await serviceRpc(
      "direct_entry_vendor_referrer_list_candidates",
      [BOD_CUSTOM.auth, BOD_CUSTOM.app, null, 200],
      ["uuid", "uuid", "text", "integer"],
    );
    const candIds = new Set(candList.items.map((c) => c.person_id));
    assert.ok(candIds.has(NVTD_REC.personId), "RECRUITMENT HRP recruiter eligible");
    assert.ok(candIds.has(NVTD_MKT.personId), "MARKETING HRP recruiter eligible");
    assert.ok(candIds.has(NVTD_IT.personId), "IT HRP recruiter eligible");
    assert.ok(candIds.has(NVTD_4.personId), "NVTD_4 eligible");

    for (const badId of [
      inactivePerson.personId,
      noRecruiterPerson.personId,
      vendorRecruiterPerson.personId,
      endedDeptPerson.personId,
      sharedRecParent.personId,
      sharedRecCloneId,
    ]) {
      assert.equal(candIds.has(badId), false, `Ineligible person ${badId} must not appear in candidates`);
      const err = await tryServiceRpc(
        "direct_entry_vendor_referrer_assign",
        [OWNER.auth, OWNER.app, VENDOR_C.vendor_id, badId, today, null, "Try ineligible", nextKey("inelig")],
        ["uuid", "uuid", "text", "uuid", "date", "uuid", "text", "text"],
      );
      assert.equal(err.ok, false);
      assert.equal(err.code, "22023");
      assert.match(err.message, /VENDOR_REFERRER_CANDIDATE_INELIGIBLE/);
    }

    // Reject assign on inactive vendor
    const inactiveVendorErr = await tryServiceRpc(
      "direct_entry_vendor_referrer_assign",
      [OWNER.auth, OWNER.app, VENDOR_INACTIVE.vendor_id, NVTD_REC.personId, today, null, "Inactive vendor", nextKey("inact_v")],
      ["uuid", "uuid", "text", "uuid", "date", "uuid", "text", "text"],
    );
    assert.equal(inactiveVendorErr.ok, false);
    assert.equal(inactiveVendorErr.code, "22023");
    assert.match(inactiveVendorErr.message, /VENDOR_REFERRER_VENDOR_INACTIVE/);

    // list_vendors respects include_inactive
    const activeOnly = await serviceRpc(
      "direct_entry_vendor_referrer_list_vendors",
      [OWNER.auth, OWNER.app, null, false, 1, 50],
      ["uuid", "uuid", "text", "boolean", "integer", "integer"],
    );
    assert.equal(activeOnly.items.some((v) => v.vendor_id === VENDOR_INACTIVE.vendor_id), false);
    const withInactive = await serviceRpc(
      "direct_entry_vendor_referrer_list_vendors",
      [OWNER.auth, OWNER.app, null, true, 1, 50],
      ["uuid", "uuid", "text", "boolean", "integer", "integer"],
    );
    assert.equal(withInactive.items.some((v) => v.vendor_id === VENDOR_INACTIVE.vendor_id), true);
  });

  it("4. 1 NVTD -> many vendors, mid-period replace, same-day double replace, revoke, idempotency, OCC, 2-conn race & SQL triggers", async () => {
    // 1 NVTD (NVTD_REC) assigned concurrently to VENDOR_A (D-10) and VENDOR_B (D-10)
    const assignA = await serviceRpc(
      "direct_entry_vendor_referrer_assign",
      [OWNER.auth, OWNER.app, VENDOR_A.vendor_id, NVTD_REC.personId, dMinus10, null, "Assign A initial", nextKey("a1")],
      ["uuid", "uuid", "text", "uuid", "date", "uuid", "text", "text"],
    );
    assert.equal(assignA.action, "ASSIGN");
    assert.equal(assignA.replayed, false);

    // Idempotency replay on assign (exact same key + payload)
    const replayKey = nextKey("b_idem");
    const assignB = await serviceRpc(
      "direct_entry_vendor_referrer_assign",
      [OWNER.auth, OWNER.app, VENDOR_B.vendor_id, NVTD_REC.personId, dMinus10, null, "Assign B initial", replayKey],
      ["uuid", "uuid", "text", "uuid", "date", "uuid", "text", "text"],
    );
    const assignBReplay = await serviceRpc(
      "direct_entry_vendor_referrer_assign",
      [OWNER.auth, OWNER.app, VENDOR_B.vendor_id, NVTD_REC.personId, dMinus10, null, "Assign B initial", replayKey],
      ["uuid", "uuid", "text", "uuid", "date", "uuid", "text", "text"],
    );
    assert.equal(assignBReplay.replayed, true);
    assert.equal(assignBReplay.current_link.link_id, assignB.current_link.link_id);

    // Idempotency conflict (same key + different payload -> 22023)
    const idemConflict = await tryServiceRpc(
      "direct_entry_vendor_referrer_assign",
      [OWNER.auth, OWNER.app, VENDOR_B.vendor_id, NVTD_MKT.personId, dMinus10, assignB.current_link.link_id, "Different reason", replayKey],
      ["uuid", "uuid", "text", "uuid", "date", "uuid", "text", "text"],
    );
    assert.equal(idemConflict.ok, false);
    assert.equal(idemConflict.code, "22023");

    // Same referrer rejected (22023)
    const sameRefErr = await tryServiceRpc(
      "direct_entry_vendor_referrer_assign",
      [OWNER.auth, OWNER.app, VENDOR_A.vendor_id, NVTD_REC.personId, dMinus4, assignA.current_link.link_id, "Same referrer", nextKey("same")],
      ["uuid", "uuid", "text", "uuid", "date", "uuid", "text", "text"],
    );
    assert.equal(sameRefErr.ok, false);
    assert.equal(sameRefErr.code, "22023");
    assert.match(sameRefErr.message, /VENDOR_REFERRER_SAME_REFERRER/);

    // Future date rejected (22023)
    const futureErr = await tryServiceRpc(
      "direct_entry_vendor_referrer_assign",
      [OWNER.auth, OWNER.app, VENDOR_A.vendor_id, NVTD_MKT.personId, dPlus1, assignA.current_link.link_id, "Future date", nextKey("fut")],
      ["uuid", "uuid", "text", "uuid", "date", "uuid", "text", "text"],
    );
    assert.equal(futureErr.ok, false);
    assert.equal(futureErr.code, "22023");

    // OCC expected_current_link_id mismatch -> PT409
    const occErr = await tryServiceRpc(
      "direct_entry_vendor_referrer_assign",
      [OWNER.auth, OWNER.app, VENDOR_A.vendor_id, NVTD_MKT.personId, dMinus4, nextUuid(), "Stale OCC", nextKey("occ")],
      ["uuid", "uuid", "text", "uuid", "date", "uuid", "text", "text"],
    );
    assert.equal(occErr.ok, false);
    assert.equal(occErr.code, "PT409");

    // Mid-period replace on VENDOR_A: NVTD_REC (D-10) -> NVTD_MKT (D-4)
    const repA1 = await serviceRpc(
      "direct_entry_vendor_referrer_assign",
      [OWNER.auth, OWNER.app, VENDOR_A.vendor_id, NVTD_MKT.personId, dMinus4, assignA.current_link.link_id, "Mid-period replace to MKT", nextKey("a_rep1")],
      ["uuid", "uuid", "text", "uuid", "date", "uuid", "text", "text"],
    );
    assert.equal(repA1.action, "REPLACE");
    assert.equal(repA1.replaced_link_id, assignA.current_link.link_id);

    // Same-day double replace on VENDOR_A (both default effective_date = today = D):
    // NVTD_MKT -> NVTD_IT (on today), THEN NVTD_IT -> NVTD_4 (on today)
    const repA2 = await serviceRpc(
      "direct_entry_vendor_referrer_assign",
      [BOD_CUSTOM.auth, BOD_CUSTOM.app, VENDOR_A.vendor_id, NVTD_IT.personId, null, repA1.current_link.link_id, "Same-day replace 1", nextKey("a_rep2")],
      ["uuid", "uuid", "text", "uuid", "date", "uuid", "text", "text"],
    );
    const repA3 = await serviceRpc(
      "direct_entry_vendor_referrer_assign",
      [OWNER.auth, OWNER.app, VENDOR_A.vendor_id, NVTD_4.personId, null, repA2.current_link.link_id, "Same-day replace 2", nextKey("a_rep3")],
      ["uuid", "uuid", "text", "uuid", "date", "uuid", "text", "text"],
    );
    assert.equal(repA2.current_link.effective_from, today);
    assert.equal(repA3.current_link.effective_from, today);

    // Check history on VENDOR_A: 4 links (superseded same-day link has effective_from === today, effective_to === today -> [D, D) empty interval)
    const histA = await serviceRpc(
      "direct_entry_vendor_referrer_get_history",
      [OWNER.auth, OWNER.app, VENDOR_A.vendor_id],
      ["uuid", "uuid", "text"],
    );
    assert.equal(histA.links.length, 4);
    const sameDaySuperseded = histA.links.find((l) => l.link_id === repA2.current_link.link_id);
    assert.equal(sameDaySuperseded.is_current, false);
    assert.equal(sameDaySuperseded.effective_from, today);
    assert.equal(sameDaySuperseded.effective_to, today);
    assert.deepEqual(
      histA.audit_events.map((e) => e.action).reverse(),
      ["ASSIGN", "REPLACE", "REPLACE", "REPLACE"],
    );

    // Revoke VENDOR_B at D-4 (so D-8 counts for NVTD_REC, D-2 falls into unassigned_vendor_turns)
    const revB = await serviceRpc(
      "direct_entry_vendor_referrer_revoke",
      [OWNER.auth, OWNER.app, VENDOR_B.vendor_id, dMinus4, assignB.current_link.link_id, "Revoke B at D-4", nextKey("b_rev")],
      ["uuid", "uuid", "text", "date", "uuid", "text", "text"],
    );
    assert.equal(revB.action, "REVOKE");
    assert.equal(revB.current_link, null);
    assert.equal(revB.revoked_link_id, assignB.current_link.link_id);
    const histB = await serviceRpc(
      "direct_entry_vendor_referrer_get_history",
      [OWNER.auth, OWNER.app, VENDOR_B.vendor_id],
      ["uuid", "uuid", "text"],
    );
    assert.equal(histB.vendor.current_link, null);
    assert.equal(histB.links.length, 1);
    assert.equal(histB.links[0].effective_to, dMinus4);
    assert.equal(histB.audit_events[0].action, "REVOKE");

    // Direct SQL trigger checks: overlapping INSERT -> 23P01, historical UPDATE -> 55000, DELETE -> 55000
    await assert.rejects(
      setup.query(
        `insert into public.vendor_referrer_links (vendor_id, referrer_person_id, effective_from, effective_to, is_current, reason, created_by_app_user_id)
         values ($1, $2::uuid, $3::date, null, false, 'Overlap probe', $4::uuid)`,
        [VENDOR_A.vendor_id, NVTD_REC.personId, dMinus8, OWNER.app],
      ),
      (err) => err?.code === "23P01" && /VENDOR_REFERRER_LINK_OVERLAP/.test(err.message),
    );
    await assert.rejects(
      setup.query(
        "update public.vendor_referrer_links set ended_reason = 'Tamper' where link_id = $1::uuid",
        [assignA.current_link.link_id],
      ),
      (err) => err?.code === "55000",
    );
    await assert.rejects(
      setup.query("delete from public.vendor_referrer_links where link_id = $1::uuid", [assignA.current_link.link_id]),
      (err) => err?.code === "55000",
    );
    await assert.rejects(
      setup.query("delete from public.vendor_referrer_audit_events where vendor_id = $1", [VENDOR_A.vendor_id]),
      (err) => err?.code === "55000",
    );

    // Real 2-connection concurrency race on VENDOR_C (Promise.all across c1 & c2)
    for (let trial = 0; trial < 3; trial += 1) {
      const vRace = await serviceRpc(
        "direct_entry_create_vendor",
        [OWNER.auth, OWNER.app, 0, `VND_RACE_${trial}`, `Vendor Race ${trial}`, dMinus10, "Seed race vendor", nextKey(`vr_${trial}`)],
        ["uuid", "uuid", "integer", "text", "text", "date", "text", "text"],
      );
      const [r1, r2] = await Promise.all([
        tryServiceRpc(
          "direct_entry_vendor_referrer_assign",
          [OWNER.auth, OWNER.app, vRace.vendor_id, NVTD_REC.personId, today, null, "Race 1", nextKey(`race1_${trial}`)],
          ["uuid", "uuid", "text", "uuid", "date", "uuid", "text", "text"],
          c1,
        ),
        tryServiceRpc(
          "direct_entry_vendor_referrer_assign",
          [BOD_CUSTOM.auth, BOD_CUSTOM.app, vRace.vendor_id, NVTD_MKT.personId, today, null, "Race 2", nextKey(`race2_${trial}`)],
          ["uuid", "uuid", "text", "uuid", "date", "uuid", "text", "text"],
          c2,
        ),
      ]);
      assert.notEqual(r1.code, "40P01", "Zero deadlocks allowed");
      assert.notEqual(r2.code, "40P01", "Zero deadlocks allowed");
      assert.equal(Number(r1.ok) + Number(r2.ok), 1, `Trial ${trial}: exactly 1 concurrent assign wins`);
      const loser = r1.ok ? r2 : r1;
      assert.ok(loser.code === "PT409" || loser.code === "40001", `Unexpected loser code: ${loser.code} (${loser.message})`);

      const { rows: [cnt] } = await setup.query(
        "select count(*)::int as n from public.vendor_referrer_links where vendor_id = $1 and is_current = true",
        [vRace.vendor_id],
      );
      assert.equal(cnt.n, 1);
    }
  });

  it("5. Monthly report counting, exclusions, two unallocated buckets, conservation, filters & Dashboard parity", async () => {
    // Attributed submitted Vendor entries on VENDOR_A across intervals:
    // D-8 -> NVTD_REC (PRJ_1)
    await seedDirectEntry({
      creatorAppUserId: OWNER.app,
      projectId: PRJ_1,
      firstWorkDate: dMinus8,
      recruiterId: VENDOR_A.recruiter_id,
      teamId: SYS_VENDOR_TEAM_ID,
      providerType: "vendor",
      vendorId: VENDOR_A.vendor_id,
      submissionState: "SUBMITTED",
    });
    // D-2 -> NVTD_MKT (PRJ_2)
    await seedDirectEntry({
      creatorAppUserId: OWNER.app,
      projectId: PRJ_2,
      firstWorkDate: dMinus2,
      recruiterId: VENDOR_A.recruiter_id,
      teamId: SYS_VENDOR_TEAM_ID,
      providerType: "vendor",
      vendorId: VENDOR_A.vendor_id,
      submissionState: "SUBMITTED",
    });
    // today (D) -> exclusively 1 turn for NVTD_4 (same-day double replace, zero double-count!)
    await seedDirectEntry({
      creatorAppUserId: OWNER.app,
      projectId: PRJ_1,
      firstWorkDate: today,
      recruiterId: VENDOR_A.recruiter_id,
      teamId: SYS_VENDOR_TEAM_ID,
      providerType: "vendor",
      vendorId: VENDOR_A.vendor_id,
      submissionState: "SUBMITTED",
    });

    // VENDOR_B: D-8 -> attributed to NVTD_REC; D-2 (after revoke at D-4) -> unassigned_vendor_turns
    await seedDirectEntry({
      creatorAppUserId: OWNER.app,
      projectId: PRJ_1,
      firstWorkDate: dMinus8,
      recruiterId: VENDOR_B.recruiter_id,
      teamId: SYS_VENDOR_TEAM_ID,
      providerType: "vendor",
      vendorId: VENDOR_B.vendor_id,
      submissionState: "SUBMITTED",
    });
    await seedDirectEntry({
      creatorAppUserId: OWNER.app,
      projectId: PRJ_2,
      firstWorkDate: dMinus2,
      recruiterId: VENDOR_B.recruiter_id,
      teamId: SYS_VENDOR_TEAM_ID,
      providerType: "vendor",
      vendorId: VENDOR_B.vendor_id,
      submissionState: "SUBMITTED",
    });

    // VENDOR_C (never assigned) -> unassigned_vendor_turns
    await seedDirectEntry({
      creatorAppUserId: OWNER.app,
      projectId: PRJ_1,
      firstWorkDate: today,
      recruiterId: VENDOR_C.recruiter_id,
      teamId: SYS_VENDOR_TEAM_ID,
      providerType: "vendor",
      vendorId: VENDOR_C.vendor_id,
      submissionState: "SUBMITTED",
    });

    // Unresolved legacy Vendor turn: pre-#259 entry whose vendor_id snapshot remains NULL
    await seedDirectEntry({
      creatorAppUserId: OWNER.app,
      projectId: PRJ_1,
      firstWorkDate: dMinus15,
      recruiterId: VENDOR_A.recruiter_id,
      teamId: SYS_VENDOR_TEAM_ID,
      providerType: "vendor",
      vendorId: null,
      submissionState: "SUBMITTED",
      bypassValidationTrigger: true,
    });

    // Excluded entries: DRAFT, soft-deleted, voided, and HRP-provider
    await seedDirectEntry({
      creatorAppUserId: OWNER.app,
      projectId: PRJ_1,
      firstWorkDate: today,
      recruiterId: VENDOR_A.recruiter_id,
      teamId: SYS_VENDOR_TEAM_ID,
      providerType: "vendor",
      vendorId: VENDOR_A.vendor_id,
      submissionState: "DRAFT",
    });
    await seedDirectEntry({
      creatorAppUserId: OWNER.app,
      projectId: PRJ_1,
      firstWorkDate: today,
      recruiterId: VENDOR_A.recruiter_id,
      teamId: SYS_VENDOR_TEAM_ID,
      providerType: "vendor",
      vendorId: VENDOR_A.vendor_id,
      submissionState: "SUBMITTED",
      deletedAt: `${today}T01:00:00Z`,
    });
    await seedDirectEntry({
      creatorAppUserId: OWNER.app,
      projectId: PRJ_1,
      firstWorkDate: today,
      recruiterId: VENDOR_A.recruiter_id,
      teamId: SYS_VENDOR_TEAM_ID,
      providerType: "vendor",
      vendorId: VENDOR_A.vendor_id,
      submissionState: "SUBMITTED",
      voidedAt: `${today}T02:00:00Z`,
    });
    await seedDirectEntry({
      creatorAppUserId: OWNER.app,
      projectId: PRJ_1,
      firstWorkDate: today,
      recruiterId: NVTD_REC.rec,
      teamId: TEAM_A,
      providerType: "hrp",
      vendorId: null,
      submissionState: "SUBMITTED",
    });

    // Snapshot direct_entries + direct_entry_reporting_facts_v01 before an additional referrer mutation
    const { rows: [dashBefore] } = await setup.query(
      `select count(*)::int as total_vendor_turns,
              count(distinct e.recruiter_id)::int as vendor_recruiters
         from public.direct_entry_reporting_facts_v01 f
         join public.direct_entries e on e.entry_id = f.entry_id
        where e.voided_at is null
          and f.provider_type_key = 'vendor'`,
    );

    // Full ALL-period report verification
    const allReport = await serviceRpc(
      "direct_entry_vendor_referrer_monthly_report",
      [OWNER.auth, OWNER.app, "ALL", null, null, null],
      ["uuid", "uuid", "text", "uuid", "text", "text"],
    );
    assert.equal(allReport.reconciliation.total_vendor_turns, 7);
    assert.equal(allReport.reconciliation.attributed_turns, 4, "NVTD_REC(2) + NVTD_MKT(1) + NVTD_4(1) = 4");
    assert.equal(allReport.reconciliation.unassigned_vendor_turns, 2, "VENDOR_B post-revoke + VENDOR_C");
    assert.equal(allReport.reconciliation.unresolved_vendor_turns, 1, "Legacy entry with null vendor_id snapshot");
    assert.equal(
      allReport.reconciliation.attributed_turns +
        allReport.reconciliation.unassigned_vendor_turns +
        allReport.reconciliation.unresolved_vendor_turns,
      allReport.reconciliation.total_vendor_turns,
      "Exact conservation equation",
    );
    assert.equal(
      allReport.reconciliation.matched_vendor_turns,
      allReport.reconciliation.attributed_turns + allReport.reconciliation.unassigned_vendor_turns,
    );

    const byRefMap = Object.fromEntries(allReport.by_referrer.map((r) => [r.referrer_person_id, r.turns]));
    assert.equal(byRefMap[NVTD_REC.personId], 2);
    assert.equal(byRefMap[NVTD_MKT.personId], 1);
    assert.equal(byRefMap[NVTD_4.personId], 1);
    assert.equal(byRefMap[NVTD_IT.personId], undefined, "Superseded same-day NVTD_IT gets 0 turns");

    // Dashboard parity check: direct_entry_reporting_facts_v01 & direct_entry_reporting_scoped_facts
    assert.equal(allReport.reconciliation.total_vendor_turns, dashBefore.total_vendor_turns);
    const scopedDash = await serviceRpc(
      "direct_entry_reporting_scoped_facts",
      [OWNER.auth, OWNER.app, JSON.stringify({ provider: "vendor" })],
      ["uuid", "uuid", "jsonb"],
    );
    assert.equal(scopedDash.facts.length, allReport.reconciliation.total_vendor_turns);

    // Mutate VENDOR_C referrer -> verify direct_entries and Dashboard facts remain 100% untouched
    await serviceRpc(
      "direct_entry_vendor_referrer_assign",
      [OWNER.auth, OWNER.app, VENDOR_C.vendor_id, NVTD_IT.personId, today, null, "Assign C after report", nextKey("c_after")],
      ["uuid", "uuid", "text", "uuid", "date", "uuid", "text", "text"],
    );
    const { rows: [dashAfter] } = await setup.query(
      `select count(*)::int as total_vendor_turns,
              count(distinct e.recruiter_id)::int as vendor_recruiters
         from public.direct_entry_reporting_facts_v01 f
         join public.direct_entries e on e.entry_id = f.entry_id
        where e.voided_at is null
          and f.provider_type_key = 'vendor'`,
    );
    assert.deepEqual(dashAfter, dashBefore, "Referrer attribution never mutates Dashboard facts");

    // Filter checks: referrer_person_id, vendor_id, project_id, and specific month
    const filteredByRef = await serviceRpc(
      "direct_entry_vendor_referrer_monthly_report",
      [OWNER.auth, OWNER.app, "ALL", NVTD_REC.personId, null, null],
      ["uuid", "uuid", "text", "uuid", "text", "text"],
    );
    assert.equal(filteredByRef.filtered_summary.attributed_turns, 2);
    assert.equal(filteredByRef.reconciliation.total_vendor_turns, 7, "Period reconciliation remains un-filtered total");

    const filteredByVendorAndProject = await serviceRpc(
      "direct_entry_vendor_referrer_monthly_report",
      [OWNER.auth, OWNER.app, "ALL", null, VENDOR_A.vendor_id, PRJ_1],
      ["uuid", "uuid", "text", "uuid", "text", "text"],
    );
    assert.equal(filteredByVendorAndProject.filtered_summary.attributed_turns, 2, "VENDOR_A on PRJ_1: D-8 + today");

    const monthToday = today.slice(0, 7);
    const monthReport = await serviceRpc(
      "direct_entry_vendor_referrer_monthly_report",
      [OWNER.auth, OWNER.app, monthToday, null, null, null],
      ["uuid", "uuid", "text", "uuid", "text", "text"],
    );
    assert.equal(monthReport.month, monthToday);
    assert.equal(
      monthReport.reconciliation.attributed_turns +
        monthReport.reconciliation.unassigned_vendor_turns +
        monthReport.reconciliation.unresolved_vendor_turns,
      monthReport.reconciliation.total_vendor_turns,
      "Month conservation equation holds",
    );
  });

  it("5b. Forward retirement migration 20261129010000 preserves historical data & retires capability/RPCs cleanly", async () => {
    const retireSql = await readFile(path.join(MIGRATION_DIR, RETIRE_VENDOR_REFERRER_FLOW_MIGRATION_NAME), "utf8");
    assert.equal(retireSql.includes("\r"), false, `${RETIRE_VENDOR_REFERRER_FLOW_MIGRATION_NAME} must use strict LF`);
    assert.equal(retireSql.replace(/--[^\n]*/g, "").includes("@"), false, `Zero literal '@' in ${RETIRE_VENDOR_REFERRER_FLOW_MIGRATION_NAME}`);
    assert.equal(/\bsavepoint\b/i.test(retireSql), false, `Zero SAVEPOINT in ${RETIRE_VENDOR_REFERRER_FLOW_MIGRATION_NAME}`);
    assert.equal(/\balter\s+default\s+privileges\b/i.test(retireSql), false, `Zero ALTER DEFAULT PRIVILEGES in ${RETIRE_VENDOR_REFERRER_FLOW_MIGRATION_NAME}`);
    assert.equal(/\bbtree_gist\b/i.test(retireSql), false, `Zero btree_gist dependency in ${RETIRE_VENDOR_REFERRER_FLOW_MIGRATION_NAME}`);
    assert.equal(/\bdrop\s+.*\bcascade\b/i.test(retireSql), false, `Zero DROP ... CASCADE in ${RETIRE_VENDOR_REFERRER_FLOW_MIGRATION_NAME}`);

    // Snapshot historical links, audit events, and active vendor_referrer_manage rows before retirement
    const { rows: preLinks } = await setup.query(
      "select link_id::text, vendor_id, referrer_person_id::text, is_current from public.vendor_referrer_links order by link_id",
    );
    const { rows: preAudits } = await setup.query(
      "select event_id::text, vendor_id, action from public.vendor_referrer_audit_events order by event_id",
    );
    const { rows: preActiveCaps } = await setup.query(
      `select g.code, gc.group_capability_id::text
         from public.authz_user_group_capabilities gc
         join public.authz_user_groups g on g.group_id = gc.group_id
        where gc.capability = 'vendor_referrer_manage'
          and gc.ended_at is null
        order by g.code`,
    );
    assert.ok(preLinks.length >= 6, "Pre-retirement historical vendor_referrer_links exist");
    assert.ok(preAudits.length >= 6, "Pre-retirement historical vendor_referrer_audit_events exist");
    assert.deepEqual(
      preActiveCaps.map((r) => r.code),
      ["BOD_VENDOR_REFERRER", "SYSTEM_ADMIN"],
      "Both SYSTEM_ADMIN and custom MANAGEMENT_BOD group hold active vendor_referrer_manage before retirement",
    );

    // Apply forward retirement migration 20261129010000 + idempotent second apply
    const retireApply = await runMigrationApply({
      directory: MIGRATION_DIR,
      loadConfig: async () => ({ databaseUrl, projectRef: "pg18retire", usesPooler: false }),
      createClient: (url) => new Client({ connectionString: url }),
      log: () => {},
    });
    assert.equal(retireApply.appliedCount, allMigs.length - preRetireFiles.length, "All post-cutoff migrations including 20261129010000_retire_vendor_referrer_flow.sql are newly applied");
    assert.equal(retireApply.skippedCount, preRetireFiles.length);

    const retireRerun = await runMigrationApply({
      directory: MIGRATION_DIR,
      loadConfig: async () => ({ databaseUrl, projectRef: "pg18retire", usesPooler: false }),
      createClient: (url) => new Client({ connectionString: url }),
      log: () => {},
    });
    assert.equal(retireRerun.appliedCount, 0);
    assert.equal(retireRerun.skippedCount, allMigs.length);

    // S0-T1-C security postconditions hold with the 7 retired RPCs removed from allowlist
    const s0Sql = await readFile(path.join(MIGRATION_DIR, S0_T1_C_MIGRATION_NAME), "utf8");
    const postAppliedFlags = buildS0T1CAppliedFlags(new Set(allMigs));
    const postcond = await verifyS0T1CSecurityPostconditions(setup, s0Sql, postAppliedFlags);
    assert.equal(postcond.ok, true, `Post-retirement S0-T1-C postcondition failed: ${postcond.reason}`);
    const expectedPostServiceCount =
      preRetireExpectedServiceCount -
      VENDOR_REFERRER_ATTRIBUTION_RPC_SIGNATURES.length +
      (postAppliedFlags.partnerVendorFinancePortalApplied
        ? PARTNER_VENDOR_FINANCE_PORTAL_RPC_SIGNATURES.length
        : 0) +
      (postAppliedFlags.workerAccountProvisioningAuthzApplied
        ? WORKER_ACCOUNT_PROVISIONING_AUTHZ_RPC_SIGNATURES.length
        : 0) +
      (postAppliedFlags.workerPortalPhase1AccountsAndLinksApplied
        ? WORKER_PORTAL_PHASE1_ACCOUNTS_AND_LINKS_RPC_SIGNATURES.length
        : 0) +
      (postAppliedFlags.workerAttendanceDot2Applied
        ? WORKER_ATTENDANCE_RPC_SIGNATURES.length
        : 0) +
      (postAppliedFlags.workerDirectoryAccountActionsApplied ? 1 : 0) +
      (postAppliedFlags.workerPortalQuickApplyContactApplied ? 1 : 0) +
      (postAppliedFlags.reportingOverviewApiApplied ? 1 : 0) +
      (postAppliedFlags.financeV2RpcsApplied
        ? FINANCE_V2_ADDED_RPC_SIGNATURES.length - FINANCE_V2_RETIRED_RPC_SIGNATURES.length
        : 0) +
      (postAppliedFlags.financeV2UatFixApplied
        ? FINANCE_V2_UAT_FIX_ADDED_RPC_SIGNATURES.length - FINANCE_V2_UAT_FIX_RETIRED_RPC_SIGNATURES.length
        : 0) +
      (postAppliedFlags.workerAttendanceReconciliationReportApplied
        ? WORKER_ATTENDANCE_RECONCILIATION_REPORT_RPC_SIGNATURES.length
        : 0) +
      (postAppliedFlags.workerAttendanceMidShiftTransferApplied
        ? WORKER_ATTENDANCE_MID_SHIFT_TRANSFER_RPC_SIGNATURES.length
        : 0) +
      (postAppliedFlags.workerIdentityR3RootAccountApplied
        ? WORKER_IDENTITY_R3_ROOT_ACCOUNT_RPC_SIGNATURES.length
        : 0) +
      (postAppliedFlags.hrpTechFixesSessionPmFilterApplied ? 1 : 0) -
      (postAppliedFlags.eliminateDuplicateCccdApplied
        ? ELIMINATE_DUPLICATE_CCCD_RETIRED_RPC_SIGNATURES.length
        : 0) +
      (postAppliedFlags.crmV1FoundationApplied
        ? CRM_V1_FOUNDATION_RPC_SIGNATURES.length
        : 0) +
      (postAppliedFlags.crmV1Phase2Applied
        ? CRM_V1_PHASE2_RPC_SIGNATURES.length
        : 0) +
      (postAppliedFlags.crmV1Phase3OmnichannelApplied
        ? CRM_V1_PHASE3_OMNICHANNEL_RPC_SIGNATURES.length
        : 0) +
      (postAppliedFlags.crmV1Phase4DispatchApplied
        ? CRM_V1_PHASE4_DISPATCH_ADDED_RPC_SIGNATURES.length -
          CRM_V1_PHASE4_DISPATCH_RETIRED_RPC_SIGNATURES.length
        : 0) +
      (postAppliedFlags.crmV1Offboarding3SourcesApplied
        ? CRM_V1_OFFBOARDING_3_SOURCES_RPC_SIGNATURES.length
        : 0) +
      (postAppliedFlags.crmV1Hotfix2Applied
        ? CRM_V1_HOTFIX2_RPC_SIGNATURES.length
        : 0) +
      (postAppliedFlags.crmV1UnifiedPoolApplied
        ? CRM_V1_UNIFIED_POOL_RPC_SIGNATURES.length
        : 0) +
      (postAppliedFlags.vendorFinanceEntriesBatchApplied
        ? VENDOR_FINANCE_ENTRIES_BATCH_RPC_SIGNATURES.length
        : 0) +
      (postAppliedFlags.vendorFinanceExplicitPeriodApplied
        ? VENDOR_FINANCE_EXPLICIT_PERIOD_ADDED_RPC_SIGNATURES.length -
          VENDOR_FINANCE_EXPLICIT_PERIOD_RETIRED_RPC_SIGNATURES.length
        : 0) +
      (postAppliedFlags.vendorFinanceAutoPeriodEditDeleteApplied
        ? VENDOR_FINANCE_AUTO_PERIOD_EDIT_DELETE_RPC_SIGNATURES.length
        : 0) +
      (postAppliedFlags.vendorFinanceListPeriodMetricsApplied
        ? VENDOR_FINANCE_LIST_PERIOD_METRICS_ADDED_RPC_SIGNATURES.length -
          VENDOR_FINANCE_LIST_PERIOD_METRICS_RETIRED_RPC_SIGNATURES.length
        : 0) +
      (postAppliedFlags.crmQldaHandoffApplied
        ? CRM_QLDA_HANDOFF_RPC_SIGNATURES.length
        : 0) +
      (postAppliedFlags.crmPendingIntakeMismatchApplied
        ? CRM_PENDING_INTAKE_MISMATCH_RPC_SIGNATURES.length
        : 0) +
      (postAppliedFlags.crmDisputeQldaAndResolverApplied
        ? CRM_DISPUTE_QLDA_AND_RESOLVER_RPC_SIGNATURES.length
        : 0) +
      (postAppliedFlags.pendingIntakeCancelAndBatchViewApplied
        ? PENDING_INTAKE_CANCEL_AND_BATCH_VIEW_RPC_SIGNATURES.length
        : 0) +
      (postAppliedFlags.projectHub360Applied
        ? PROJECT_HUB_360_RPC_SIGNATURES.length
        : 0) +
      (postAppliedFlags.projectHub360MediaApplied
        ? PROJECT_HUB_360_MEDIA_RPC_SIGNATURES.length
        : 0) +
      (postAppliedFlags.securityAuditHardeningApplied
        ? SECURITY_AUDIT_HARDENING_RPC_SIGNATURES.length
        : 0) +
      (postAppliedFlags.crmPushNotificationsApplied
        ? CRM_PUSH_NOTIFICATIONS_RPC_SIGNATURES.length
        : 0) +
      (postAppliedFlags.crmVendorOffboardingPmHybridApplied
        ? CRM_VENDOR_OFFBOARDING_PM_HYBRID_RPC_SIGNATURES.length
        : 0) +
      (postAppliedFlags.crmTelesaleAndPoolCleanupApplied
        ? CRM_TELESALE_AND_POOL_CLEANUP_RPC_SIGNATURES.length
        : 0) +
      (postAppliedFlags.approvalHubPhase1Applied
        ? APPROVAL_HUB_PHASE1_RPC_SIGNATURES.length
        : 0) +
      (postAppliedFlags.approvalHubPhase2Applied
        ? APPROVAL_HUB_PHASE2_RPC_SIGNATURES.length
        : 0) +
      (postAppliedFlags.workdayPayrollPhase3Applied
        ? WORKDAY_PAYROLL_PHASE3_RPC_SIGNATURES.length
        : 0) +
      (postAppliedFlags.approvalWorkdayPhase4aApplied
        ? APPROVAL_WORKDAY_PHASE4A_RPC_SIGNATURES.length
        : 0) +
      (postAppliedFlags.approvalWorkdayPhase5Applied
        ? APPROVAL_WORKDAY_PHASE5_RPC_SIGNATURES.length
        : 0) +
      (postAppliedFlags.workerComplaintsAndReferralsApplied
        ? WORKER_COMPLAINTS_AND_REFERRALS_RPC_SIGNATURES.length
        : 0) +
      (postAppliedFlags.workerComplaintsGovernanceV2Applied
        ? WORKER_COMPLAINTS_GOVERNANCE_V2_RPC_SIGNATURES.length
        : 0) +
      (postAppliedFlags.jobsContactPhoneAndFinanceFixesApplied
        ? JOBS_CONTACT_PHONE_AND_FINANCE_FIXES_ADDED_RPC_SIGNATURES.length -
          JOBS_CONTACT_PHONE_AND_FINANCE_FIXES_RETIRED_RPC_SIGNATURES.length
        : 0) +
      (postAppliedFlags.userPersonalAppearancePreferencesApplied
        ? USER_PERSONAL_APPEARANCE_PREFERENCES_RPC_SIGNATURES.length
        : 0) +
      (postAppliedFlags.branch360Phase1Applied
        ? BRANCH_360_PHASE1_RPC_SIGNATURES.length
        : 0) +
      (postAppliedFlags.branch360Phase2And3Applied
        ? BRANCH_360_PHASE2_AND_3_ADDED_RPC_SIGNATURES.length -
          BRANCH_360_PHASE2_AND_3_RETIRED_RPC_SIGNATURES.length
        : 0) +
      (postAppliedFlags.branch360Phase4And5Applied
        ? BRANCH_360_PHASE4_AND_5_RPC_SIGNATURES.length
        : 0) +
      (postAppliedFlags.vendorFinanceTaxLedgerApplied
        ? VENDOR_FINANCE_TAX_LEDGER_ADDED_RPC_SIGNATURES.length -
          VENDOR_FINANCE_TAX_LEDGER_RETIRED_RPC_SIGNATURES.length
        : 0) +
      (postAppliedFlags.approvalAdminTemplateToggleAndDeleteVersionApplied
        ? APPROVAL_ADMIN_TEMPLATE_TOGGLE_AND_DELETE_VERSION_RPC_SIGNATURES.length
        : 0) +
      (postAppliedFlags.approvalCustomApproverGroupsApplied
        ? APPROVAL_CUSTOM_APPROVER_GROUPS_RPC_SIGNATURES.length
        : 0) +
      (postAppliedFlags.crmMultiFanpageBranchRoutingApplied
        ? CRM_MULTI_FANPAGE_BRANCH_ROUTING_RPC_SIGNATURES.length
        : 0) +
      (postAppliedFlags.assetsUxUpgradesApplied
        ? ASSETS_UX_UPGRADES_RPC_SIGNATURES.length
        : 0) +
      (postAppliedFlags.workerBankQrApplied
        ? WORKER_BANK_QR_RPC_SIGNATURES.length
        : 0) +
      (postAppliedFlags.adminDeleteEpisodeApplied
        ? ADMIN_DELETE_EPISODE_RPC_SIGNATURES.length
        : 0) +
      (postAppliedFlags.salaryAdvanceAdminBodEditApplied
        ? SALARY_ADVANCE_ADMIN_BOD_EDIT_RPC_SIGNATURES.length
        : 0) +
      (postAppliedFlags.salaryAdvanceDisbursingAccountantsApplied
        ? SALARY_ADVANCE_DISBURSING_ACCOUNTANTS_RPC_SIGNATURES.length
        : 0) +
      (postAppliedFlags.salaryAdvanceDisbursementBatchesApplied
        ? SALARY_ADVANCE_DISBURSEMENT_BATCHES_RPC_SIGNATURES.length
        : 0) +
      (postAppliedFlags.workerPortalSalaryAdvancesApplied
        ? WORKER_PORTAL_SALARY_ADVANCES_RPC_SIGNATURES.length
        : 0) +
      (postAppliedFlags.crmReturnedToWorkSyncAndAuditApplied
        ? CRM_RETURNED_TO_WORK_SYNC_AND_AUDIT_RPC_SIGNATURES.length
        : 0) +
      (postAppliedFlags.leaveApprovalInboxFiltersAndHistoryApplied
        ? LEAVE_APPROVAL_INBOX_FILTERS_AND_HISTORY_RPC_SIGNATURES.length
        : 0) +
      (postAppliedFlags.directEntryPermanentOver90dAuditApplied
        ? DIRECT_ENTRY_PERMANENT_OVER_90D_AUDIT_RPC_SIGNATURES.length
        : 0) +
      (postAppliedFlags.crmBranchLeaderHardScopingApplied
        ? CRM_BRANCH_LEADER_HARD_SCOPING_RPC_SIGNATURES.length
        : 0) +
      (postAppliedFlags.crmBranchOffboardingRecallApplied
        ? CRM_BRANCH_OFFBOARDING_RECALL_RPC_SIGNATURES.length
        : 0) +
      (postAppliedFlags.projectPayrollScheduleAndWorkdayCheckApplied
        ? PROJECT_PAYROLL_SCHEDULE_AND_WORKDAY_CHECK_RPC_SIGNATURES.length
        : 0) +
      (postAppliedFlags.projectPayrollPayslipsAndAdvanceReconcileApplied
        ? PROJECT_PAYROLL_PAYSLIPS_AND_ADVANCE_RECONCILE_RPC_SIGNATURES.length
        : 0) +
      (postAppliedFlags.accountingKpiQuantitativeEngineApplied
        ? ACCOUNTING_KPI_QUANTITATIVE_ENGINE_RPC_SIGNATURES.length
        : 0) +
      (postAppliedFlags.workerAppNotificationsV2Applied
        ? WORKER_APP_NOTIFICATIONS_V2_RPC_SIGNATURES.length
        : 0) +
      (postAppliedFlags.workerAccountUsernameAndMultiLoginApplied
        ? WORKER_ACCOUNT_USERNAME_AND_MULTI_LOGIN_RPC_SIGNATURES.length
        : 0) +
      (postAppliedFlags.unifiedProjectPayCyclesBccAliasesApplied
        ? UNIFIED_PROJECT_PAY_CYCLES_BCC_ALIASES_RPC_SIGNATURES.length
        : 0) +
      (postAppliedFlags.weeklyPayrollModeSwitchAndEvidenceApplied
        ? WEEKLY_PAYROLL_MODE_SWITCH_AND_EVIDENCE_RPC_SIGNATURES.length
        : 0) +
      (postAppliedFlags.unifiedPayrollLedgerWave3Applied
        ? UNIFIED_PAYROLL_LEDGER_WAVE3_RPC_SIGNATURES.length
        : 0) +
      (postAppliedFlags.bccReconciliationWave4Applied
        ? BCC_RECONCILIATION_WAVE4_RPC_SIGNATURES.length
        : 0) +
      (postAppliedFlags.workerGuestSelfRegistrationApplied
        ? WORKER_GUEST_SELF_REGISTRATION_RPC_SIGNATURES.length
        : 0);
    assert.equal(postcond.details.expectedServiceCount, expectedPostServiceCount);
    assert.equal(postcond.details.actualServiceCount, expectedPostServiceCount);

    // All 7 retired RPCs + 3 helpers are dropped (to_regprocedure is null) and calling any retired RPC fails with 42883
    const droppedAll = [
      ...VENDOR_REFERRER_ATTRIBUTION_RPC_SIGNATURES,
      "public.direct_entry_vendor_referrer__internal_assert_bod_actor(uuid, uuid, timestamp with time zone)",
      "public.direct_entry_vendor_referrer__internal_person_is_eligible_hrp_recruiter(uuid, timestamp with time zone)",
      "public.org_department__internal_user_is_active_bod(uuid, timestamp with time zone)",
    ];
    for (const sig of droppedAll) {
      const { rows: [regRow] } = await setup.query(
        "select pg_catalog.to_regprocedure($1) as reg",
        [sig],
      );
      assert.equal(regRow.reg, null, `Retired routine must be dropped: ${sig}`);
    }
    for (const [fn, args, casts] of [
      ["direct_entry_vendor_referrer_get_actor_access", [OWNER.auth, OWNER.app], ["uuid", "uuid"]],
      ["direct_entry_vendor_referrer_list_candidates", [OWNER.auth, OWNER.app, null, 50], ["uuid", "uuid", "text", "integer"]],
      ["direct_entry_vendor_referrer_list_vendors", [OWNER.auth, OWNER.app, null, false, 1, 25], ["uuid", "uuid", "text", "boolean", "integer", "integer"]],
      ["direct_entry_vendor_referrer_get_history", [OWNER.auth, OWNER.app, VENDOR_A.vendor_id], ["uuid", "uuid", "text"]],
      ["direct_entry_vendor_referrer_assign", [OWNER.auth, OWNER.app, VENDOR_A.vendor_id, NVTD_REC.personId, today, null, "Retired probe", nextKey("ret_a")], ["uuid", "uuid", "text", "uuid", "date", "uuid", "text", "text"]],
      ["direct_entry_vendor_referrer_revoke", [OWNER.auth, OWNER.app, VENDOR_A.vendor_id, today, null, "Retired probe", nextKey("ret_r")], ["uuid", "uuid", "text", "date", "uuid", "text", "text"]],
      ["direct_entry_vendor_referrer_monthly_report", [OWNER.auth, OWNER.app, "ALL", null, null, null], ["uuid", "uuid", "text", "uuid", "text", "text"]],
    ]) {
      const res = await tryServiceRpc(fn, args, casts);
      assert.equal(res.ok, false, `Retired RPC ${fn} must fail`);
      assert.equal(res.code, "42883", `Retired RPC ${fn} must fail with 42883 (got ${res.code}: ${res.message})`);
    }

    // Historical vendor_referrer_links & vendor_referrer_audit_events data, FORCE RLS, 0 policies, 0 grants, and triggers remain intact
    const { rows: postLinks } = await setup.query(
      "select link_id::text, vendor_id, referrer_person_id::text, is_current from public.vendor_referrer_links order by link_id",
    );
    const { rows: postAudits } = await setup.query(
      "select event_id::text, vendor_id, action from public.vendor_referrer_audit_events order by event_id",
    );
    assert.deepEqual(postLinks, preLinks, "Historical vendor_referrer_links rows preserved identically");
    assert.deepEqual(postAudits, preAudits, "Historical vendor_referrer_audit_events rows preserved identically");

    const { rows: histTbls } = await setup.query(
      `select c.relname,
              c.relrowsecurity,
              c.relforcerowsecurity,
              (select count(*)::int from pg_catalog.pg_policies p where p.schemaname = 'public' and p.tablename = c.relname) as policy_count,
              pg_catalog.has_table_privilege('public', c.oid, 'SELECT, INSERT, UPDATE, DELETE') as pub_priv,
              pg_catalog.has_table_privilege('anon', c.oid, 'SELECT, INSERT, UPDATE, DELETE') as anon_priv,
              pg_catalog.has_table_privilege('authenticated', c.oid, 'SELECT, INSERT, UPDATE, DELETE') as auth_priv,
              pg_catalog.has_table_privilege('service_role', c.oid, 'SELECT, INSERT, UPDATE, DELETE') as svc_priv
         from pg_catalog.pg_class c
         join pg_catalog.pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public'
          and c.relname in ('vendor_referrer_links', 'vendor_referrer_audit_events')
        order by c.relname`,
    );
    assert.equal(histTbls.length, 2);
    for (const t of histTbls) {
      assert.equal(t.relrowsecurity, true);
      assert.equal(t.relforcerowsecurity, true);
      assert.equal(t.policy_count, 0);
      assert.equal(t.pub_priv, false);
      assert.equal(t.anon_priv, false);
      assert.equal(t.auth_priv, false);
      assert.equal(t.svc_priv, false);
    }

    // Interval guard & immutability triggers still protect historical tables
    const { rows: [guardFn] } = await setup.query(
      "select pg_catalog.to_regprocedure('public.direct_entry_vendor_referrer__internal_guard_link()') as reg",
    );
    assert.ok(guardFn.reg, "Interval guard function preserved");
    await assert.rejects(
      setup.query(
        `insert into public.vendor_referrer_links (vendor_id, referrer_person_id, effective_from, effective_to, is_current, reason, created_by_app_user_id)
         values ($1, $2::uuid, $3::date, null, false, 'Post-retire overlap probe', $4::uuid)`,
        [VENDOR_A.vendor_id, NVTD_REC.personId, dMinus8, OWNER.app],
      ),
      (err) => err?.code === "23P01" && /VENDOR_REFERRER_LINK_OVERLAP/.test(err.message),
    );
    await assert.rejects(
      setup.query("delete from public.vendor_referrer_audit_events where vendor_id = $1", [VENDOR_A.vendor_id]),
      (err) => err?.code === "55000",
    );

    // vendor_referrer_manage rows are closed (ended_at IS NOT NULL) while historical rows remain
    const { rows: capRowsAfter } = await setup.query(
      `select g.code, gc.ended_at is not null as is_ended
         from public.authz_user_group_capabilities gc
         join public.authz_user_groups g on g.group_id = gc.group_id
        where gc.capability = 'vendor_referrer_manage'
        order by g.code`,
    );
    assert.deepEqual(
      capRowsAfter,
      [
        { code: "BOD_VENDOR_REFERRER", is_ended: true },
        { code: "SYSTEM_ADMIN", is_ended: true },
      ],
      "Historical vendor_referrer_manage rows preserved with ended_at IS NOT NULL and zero active rows",
    );

    // Reject vendor_referrer_manage on create_group_admin, update_group_admin, and direct SQL INSERT (including MANAGEMENT_BOD & SYSTEM_ADMIN)
    const bodCreateErr = await tryServiceRpc(
      "direct_entry_authz_create_group_admin",
      [
        OWNER.auth,
        OWNER.app,
        "BOD_VR_RETIRED_BAD",
        "BoD retired cap bad",
        "",
        deptByKey.MANAGEMENT_BOD,
        null,
        ["vendor_referrer_manage"],
        null,
        "Reject retired capability on BoD group",
        nextUuid(),
        sha256("bod_vr_retired_bad"),
      ],
      ["uuid", "uuid", "text", "text", "text", "uuid", "uuid", "text[]", "jsonb", "text", "uuid", "text"],
    );
    assert.equal(bodCreateErr.ok, false);
    assert.equal(bodCreateErr.code, "22023");
    assert.match(bodCreateErr.message, /GROUP_CAPABILITY_FORBIDDEN_FOR_DEPARTMENT_GROUP/);

    const bodGroupsList = await serviceRpc(
      "direct_entry_authz_list_groups_admin",
      [OWNER.auth, OWNER.app, deptByKey.MANAGEMENT_BOD, false],
      ["uuid", "uuid", "uuid", "boolean"],
    );
    const bodCustomGroup = bodGroupsList.groups.find((g) => g.code === "BOD_VENDOR_REFERRER");
    assert.ok(bodCustomGroup, "BOD_VENDOR_REFERRER group exists");
    assert.deepEqual(bodCustomGroup.capabilities, [], "list_groups_admin omits retired vendor_referrer_manage");
    const sysAdminGroup = bodGroupsList.groups.find((g) => g.code === "SYSTEM_ADMIN");
    assert.ok(sysAdminGroup);
    assert.equal(sysAdminGroup.capabilities.includes("vendor_referrer_manage"), false);
    assert.equal(sysAdminGroup.capabilities.includes("bulletin_manage"), true);

    const bodUpdateErr = await tryServiceRpc(
      "direct_entry_authz_update_group_admin",
      [
        OWNER.auth,
        OWNER.app,
        bodCustomGroup.group_id,
        bodCustomGroup.version,
        "BoD Người giới thiệu Vendor",
        "",
        deptByKey.MANAGEMENT_BOD,
        null,
        true,
        ["vendor_referrer_manage"],
        null,
        "Reject retired capability on update",
        nextUuid(),
        sha256("bod_vr_retired_upd"),
      ],
      ["uuid", "uuid", "uuid", "integer", "text", "text", "uuid", "uuid", "boolean", "text[]", "jsonb", "text", "uuid", "text"],
    );
    assert.equal(bodUpdateErr.ok, false);
    assert.equal(bodUpdateErr.code, "22023");
    assert.match(bodUpdateErr.message, /GROUP_CAPABILITY_FORBIDDEN_FOR_DEPARTMENT_GROUP/);

    for (const [grpId, errPat] of [
      [grpByCode.SYSTEM_ADMIN, /GROUP_CAPABILITY_FORBIDDEN_FOR_SYSTEM_ADMIN/],
      [bodCustomGroup.group_id, /GROUP_CAPABILITY_FORBIDDEN_FOR_DEPARTMENT_GROUP/],
      [grpByCode.HR_CATALOG_OPERATOR, /GROUP_CAPABILITY_FORBIDDEN_FOR_DEPARTMENT_GROUP/],
    ]) {
      await assert.rejects(
        setup.query(
          "insert into public.authz_user_group_capabilities (group_id, capability, reason) values ($1::uuid, 'vendor_referrer_manage', 'Direct post-retire probe')",
          [grpId],
        ),
        (err) => err?.code === "22023" && errPat.test(err.message),
      );
    }

    // SYSTEM_ADMIN still forbids closing non-retired capabilities (GROUP_SYSTEM_ADMIN_IMMUTABLE)
    await assert.rejects(
      setup.query(
        "update public.authz_user_group_capabilities set ended_at = now() where group_id = $1::uuid and capability = 'bulletin_manage' and ended_at is null",
        [grpByCode.SYSTEM_ADMIN],
      ),
      (err) => err?.code === "PT409" && /GROUP_SYSTEM_ADMIN_IMMUTABLE/.test(err.message),
    );

    // resolve_actor_context and direct_entry_authz__internal_resolve_effective_grants omit vendor_referrer_manage
    const ownerCtxAfter = await serviceRpc("direct_entry_resolve_actor_context", [OWNER.auth], ["uuid"]);
    assert.equal(ownerCtxAfter.capabilities.includes("vendor_referrer_manage"), false);
    assert.equal(ownerCtxAfter.capabilities.includes("bulletin_manage"), true);
    assert.equal(
      ownerCtxAfter.effective_grants.some((g) => g.capability === "vendor_referrer_manage"),
      false,
    );
    const bodCustomCtxAfter = await serviceRpc("direct_entry_resolve_actor_context", [BOD_CUSTOM.auth], ["uuid"]);
    assert.deepEqual(bodCustomCtxAfter.capabilities, []);
    assert.deepEqual(bodCustomCtxAfter.effective_grants, []);

    const { rows: [effGrantsRow] } = await setup.query(
      "select public.direct_entry_authz__internal_resolve_effective_grants($1::uuid) as grants",
      [OWNER.app],
    );
    assert.equal(
      effGrantsRow.grants.some((g) => g.capability === "vendor_referrer_manage"),
      false,
    );
  });

  it("6. 01/11-11/11-12/11 snapshot semantics via real write RPCs (full_profile_v2, create_batch, create_draft_row)", async () => {
    // Timeline: first_work_date = D-11 ("01/11"), Vendor created valid_from = D-1 ("11/11"), Entry saved today ("12/11")
    const dMinus11 = addDaysIso(today, -11);
    const dMinus1 = addDaysIso(today, -1);

    const vX1 = await serviceRpc(
      "direct_entry_create_vendor",
      [OWNER.auth, OWNER.app, 0, "VND_X1", "Vendor X1 Snapshot", dMinus1, "Vendor X1 created D-1", nextKey("vx1")],
      ["uuid", "uuid", "integer", "text", "text", "date", "text", "text"],
    );
    const vX2 = await serviceRpc(
      "direct_entry_create_vendor",
      [OWNER.auth, OWNER.app, 0, "VND_X2", "Vendor X2 Snapshot", dMinus1, "Vendor X2 created D-1", nextKey("vx2")],
      ["uuid", "uuid", "integer", "text", "text", "date", "text", "text"],
    );

    // 1) Save via direct_entry_create_full_profile_batch_v2 + submit
    const fullBatch = await serviceRpc(
      "direct_entry_create_full_profile_batch_v2",
      [
        OWNER.auth,
        OWNER.app,
        "worker-profile/1.1",
        JSON.stringify([
          {
            project_id: PRJ_1,
            first_work_date: dMinus11,
            provider_type: "vendor",
            recruiter_id: vX1.recruiter_id,
            labor_type: "TEMPORARY",
            display_name: "Worker X1 Snapshot",
            worker_details: {
              date_of_birth: { state: "unknown" },
              national_id: { state: "omitted" },
              address: { state: "unknown" },
              phone: { state: "unknown" },
            },
            general_note: { state: "omitted" },
            payment: { state: "omitted" },
            employment: { initial_status: "ON" },
          },
        ]),
        nextUuid(),
      ],
      ["uuid", "uuid", "text", "jsonb", "text"],
    );
    const entryX1Id = fullBatch.entry_ids[0];
    await serviceRpc(
      "direct_entry_transition_submission",
      [OWNER.auth, OWNER.app, fullBatch.submission_id, 1, "SUBMITTED", nextUuid()],
      ["uuid", "uuid", "uuid", "integer", "text", "text"],
    );

    const { rows: [rowX1] } = await setup.query(
      `select e.vendor_id, e.first_work_date::text as first_work_date, rpm.valid_from::text as rpm_valid_from,
              (select after_snapshot->>'vendor_id' from public.direct_entry_revisions rev where rev.entry_id = e.entry_id order by version desc limit 1) as snap_vendor_id
         from public.direct_entries e
         join public.recruiter_provider_memberships rpm on rpm.recruiter_id = e.recruiter_id and rpm.is_current = true
        where e.entry_id = $1::uuid`,
      [entryX1Id],
    );
    assert.equal(rowX1.vendor_id, vX1.vendor_id);
    assert.equal(rowX1.first_work_date, dMinus11, "first_work_date preserved at D-11");
    assert.equal(rowX1.rpm_valid_from, dMinus1, "original rpm.valid_from preserved at D-1");
    assert.equal(rowX1.snap_vendor_id, vX1.vendor_id, "revision snapshot captures vendor_id");

    // 2) Save via direct_entry_create_batch + direct_entry_create_draft_row + submit
    const batchX2 = await serviceRpc(
      "direct_entry_create_batch",
      [
        OWNER.auth,
        OWNER.app,
        JSON.stringify([
          {
            project_id: PRJ_1,
            first_work_date: dMinus11,
            employee_code: `hrp-${dMinus11.slice(0, 4)}-880001`,
            worker_details: {
              display_name: "Worker X2 Snapshot",
              date_of_birth: { state: "unknown" },
              national_id: { state: "omitted" },
              address: { state: "unknown" },
              phone: { state: "unknown" },
            },
            recruiter_id: vX2.recruiter_id,
            labor_type: "TEMPORARY",
          },
        ]),
        nextKey("cb_x2"),
      ],
      ["uuid", "uuid", "jsonb", "text"],
    );
    const { rows: [draftRowRes] } = await setup.query(
      `select public.direct_entry_create_draft_row(
         $1::uuid, $2::uuid, $3::uuid, $4::integer, $5::jsonb, $6::text
       ) as data`,
      [
        OWNER.auth,
        OWNER.app,
        batchX2.submission_id,
        1,
        JSON.stringify({
          project_id: PRJ_2,
          first_work_date: dMinus11,
          employee_code: `hrp-${dMinus11.slice(0, 4)}-880002`,
          worker_details: {
            display_name: "Worker X2 Draft Row",
            date_of_birth: { state: "unknown" },
            national_id: { state: "omitted" },
            address: { state: "unknown" },
            phone: { state: "unknown" },
          },
          recruiter_id: vX2.recruiter_id,
          labor_type: "TEMPORARY",
        }),
        nextKey("dr_x2"),
      ],
    );
    assert.ok(draftRowRes.data.entry_id);
    await serviceRpc(
      "direct_entry_transition_submission",
      [OWNER.auth, OWNER.app, batchX2.submission_id, 2, "SUBMITTED", nextUuid()],
      ["uuid", "uuid", "uuid", "integer", "text", "text"],
    );
    const { rows: x2Entries } = await setup.query(
      "select vendor_id, first_work_date::text as first_work_date from public.direct_entries where submission_id = $1::uuid",
      [batchX2.submission_id],
    );
    assert.equal(x2Entries.length, 2);
    for (const r of x2Entries) {
      assert.equal(r.vendor_id, vX2.vendor_id);
      assert.equal(r.first_work_date, dMinus11);
    }

    // 3) Verify direct_entries.vendor_id & reporting facts preserve both vX1 and vX2 despite first_work_date (D-11) < vendor.valid_from (D-1)
    const { rows: x2EntryIds } = await setup.query(
      "select entry_id from public.direct_entries where submission_id = $1::uuid",
      [batchX2.submission_id],
    );
    const { rows: earlyFactsByVendor } = await setup.query(
      `select e.vendor_id, count(*)::int as turns
         from public.direct_entry_reporting_facts_v01 f
         join public.direct_entries e on e.entry_id = f.entry_id
        where e.entry_id = any($1::uuid[])
          and e.voided_at is null
        group by e.vendor_id`,
      [[entryX1Id, ...x2EntryIds.map((r) => r.entry_id)]],
    );
    const earlyCounts = Object.fromEntries(earlyFactsByVendor.map((r) => [r.vendor_id, r.turns]));
    assert.equal(earlyCounts[vX1.vendor_id], 1, "Vendor X1 snapshot retained on D-11 < D-1 entry");
    assert.equal(earlyCounts[vX2.vendor_id], 2, "Vendor X2 snapshot retained on D-11 < D-1 entries");
  });

  it("7. Source vs non-source edits (update_draft_row, privileged_edit, apply_change_item), vendor rename/deactivation & trigger guards", async () => {
    // Part A: direct_entry_update_draft_row (via direct_entry_update_own_draft_row)
    const draftBatch = await serviceRpc(
      "direct_entry_create_batch",
      [
        OWNER.auth,
        OWNER.app,
        JSON.stringify([
          {
            project_id: PRJ_1,
            first_work_date: today,
            employee_code: `hrp-${today.slice(0, 4)}-880101`,
            worker_details: {
              display_name: "Worker Draft Edit",
              date_of_birth: { state: "unknown" },
              national_id: { state: "omitted" },
              address: { state: "unknown" },
              phone: { state: "unknown" },
            },
            recruiter_id: VENDOR_A.recruiter_id,
            labor_type: "TEMPORARY",
          },
        ]),
        nextKey("dr_edit_init"),
      ],
      ["uuid", "uuid", "jsonb", "text"],
    );
    const draftEntryId = draftBatch.entry_ids[0];

    // Vendor A -> Vendor B
    await serviceRpc(
      "direct_entry_update_own_draft_row",
      [OWNER.auth, OWNER.app, draftEntryId, 1, JSON.stringify({ recruiter_id: VENDOR_B.recruiter_id }), nextKey("dr_v2b")],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text"],
    );
    // first_work_date-only edit preserves Vendor B
    await serviceRpc(
      "direct_entry_update_own_draft_row",
      [OWNER.auth, OWNER.app, draftEntryId, 2, JSON.stringify({ first_work_date: dMinus4 }), nextKey("dr_dt")],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text"],
    );
    const { rows: [draftAfterB] } = await setup.query(
      `select e.provider_type, e.vendor_id, e.team_id::text as team_id, e.first_work_date::text as first_work_date,
              (select after_snapshot->>'vendor_id' from public.direct_entry_revisions rev where rev.entry_id = e.entry_id order by version desc limit 1) as latest_snap_vendor_id
         from public.direct_entries e where e.entry_id = $1::uuid`,
      [draftEntryId],
    );
    assert.equal(draftAfterB.provider_type, "vendor");
    assert.equal(draftAfterB.vendor_id, VENDOR_B.vendor_id);
    assert.equal(draftAfterB.latest_snap_vendor_id, VENDOR_B.vendor_id);
    assert.equal(draftAfterB.first_work_date, dMinus4);

    // Vendor B -> HRP clears vendor_id
    await serviceRpc(
      "direct_entry_update_own_draft_row",
      [OWNER.auth, OWNER.app, draftEntryId, 3, JSON.stringify({ recruiter_id: NVTD_REC.rec }), nextKey("dr_hrp")],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text"],
    );
    const { rows: [draftAfterHrp] } = await setup.query(
      "select provider_type, vendor_id, team_id::text as team_id from public.direct_entries where entry_id = $1::uuid",
      [draftEntryId],
    );
    assert.equal(draftAfterHrp.provider_type, "hrp");
    assert.equal(draftAfterHrp.vendor_id, null);
    assert.equal(draftAfterHrp.team_id, TEAM_A);

    // Part B: direct_entry_privileged_edit & direct_entry_apply_change_item + rename & deactivation
    const vDisp = await serviceRpc(
      "direct_entry_create_vendor",
      [OWNER.auth, OWNER.app, 0, "VND_DISP", "Vendor Disposable Original", dMinus10, "Seed disposable vendor", nextKey("vdisp")],
      ["uuid", "uuid", "integer", "text", "text", "date", "text", "text"],
    );

    const subDisp = await serviceRpc(
      "direct_entry_create_batch",
      [
        OWNER.auth,
        OWNER.app,
        JSON.stringify([
          {
            project_id: PRJ_1,
            first_work_date: dMinus8,
            employee_code: `hrp-${dMinus8.slice(0, 4)}-880201`,
            worker_details: {
              display_name: "Worker Disp Priv",
              date_of_birth: { state: "unknown" },
              national_id: { state: "omitted" },
              address: { state: "unknown" },
              phone: { state: "unknown" },
            },
            recruiter_id: vDisp.recruiter_id,
            labor_type: "TEMPORARY",
          },
          {
            project_id: PRJ_1,
            first_work_date: dMinus8,
            employee_code: `hrp-${dMinus8.slice(0, 4)}-880202`,
            worker_details: {
              display_name: "Worker Disp CR",
              date_of_birth: { state: "unknown" },
              national_id: { state: "omitted" },
              address: { state: "unknown" },
              phone: { state: "unknown" },
            },
            recruiter_id: vDisp.recruiter_id,
            labor_type: "TEMPORARY",
          },
        ]),
        nextKey("sub_disp"),
      ],
      ["uuid", "uuid", "jsonb", "text"],
    );
    await serviceRpc(
      "direct_entry_transition_submission",
      [OWNER.auth, OWNER.app, subDisp.submission_id, 1, "SUBMITTED", nextUuid()],
      ["uuid", "uuid", "uuid", "integer", "text", "text"],
    );
    const privEntryId = subDisp.entry_ids[0];
    const crEntryId = subDisp.entry_ids[1];

    // Rename vDisp -> verify stable vendor_id, updated display_name in monthly report & worker_edit_history_snapshot
    const renamedDisp = await serviceRpc(
      "direct_entry_update_vendor",
      [OWNER.auth, OWNER.app, vDisp.vendor_id, vDisp.version, "Vendor Disposable Renamed", "Rename vendor display name", nextKey("ren_disp")],
      ["uuid", "uuid", "text", "integer", "text", "text", "text"],
    );
    const { rows: [histSnapRenamed] } = await setup.query(
      "select public.worker_edit_history_snapshot($1::uuid) as snap",
      [privEntryId],
    );
    assert.equal(histSnapRenamed.snap.vendor_id, vDisp.vendor_id);
    assert.equal(histSnapRenamed.snap.vendor_name, "Vendor Disposable Renamed");

    // On privEntryId before deactivation: test Vendor -> Vendor B -> HRP -> back to vDisp via direct_entry_privileged_edit
    await serviceRpc(
      "direct_entry_privileged_edit",
      [OWNER.auth, OWNER.app, privEntryId, 1, JSON.stringify({ recruiter_id: VENDOR_B.recruiter_id }), "Priv edit Vendor->B", nextKey("pe_v2b")],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text", "text"],
    );
    const { rows: [peB] } = await setup.query(
      "select vendor_id, provider_type from public.direct_entries where entry_id = $1::uuid",
      [privEntryId],
    );
    assert.equal(peB.vendor_id, VENDOR_B.vendor_id);
    await serviceRpc(
      "direct_entry_privileged_edit",
      [OWNER.auth, OWNER.app, privEntryId, 2, JSON.stringify({ recruiter_id: NVTD_REC.rec }), "Priv edit B->HRP", nextKey("pe_b2h")],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text", "text"],
    );
    const { rows: [peHrp] } = await setup.query(
      "select vendor_id, provider_type from public.direct_entries where entry_id = $1::uuid",
      [privEntryId],
    );
    assert.equal(peHrp.provider_type, "hrp");
    assert.equal(peHrp.vendor_id, null);
    await serviceRpc(
      "direct_entry_privileged_edit",
      [OWNER.auth, OWNER.app, privEntryId, 3, JSON.stringify({ recruiter_id: vDisp.recruiter_id }), "Priv edit HRP->vDisp", nextKey("pe_h2d")],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text", "text"],
    );

    // Deactivate vDisp
    await serviceRpc(
      "direct_entry_set_vendor_active",
      [OWNER.auth, OWNER.app, vDisp.vendor_id, false, renamedDisp.version, "Deactivate disposable vendor", nextKey("deact_disp")],
      ["uuid", "uuid", "text", "boolean", "integer", "text", "text"],
    );

    // New entry creation on deactivated vendor must fail closed
    const newEntryDeactErr = await tryServiceRpc(
      "direct_entry_create_full_profile_batch_v2",
      [
        OWNER.auth,
        OWNER.app,
        "worker-profile/1.1",
        JSON.stringify([
          {
            project_id: PRJ_1,
            first_work_date: today,
            provider_type: "vendor",
            recruiter_id: vDisp.recruiter_id,
            labor_type: "TEMPORARY",
            display_name: "Blocked Deactivated Vendor Worker",
            worker_details: {
              date_of_birth: { state: "unknown" },
              national_id: { state: "omitted" },
              address: { state: "unknown" },
              phone: { state: "unknown" },
            },
            general_note: { state: "omitted" },
            payment: { state: "omitted" },
            employment: { initial_status: "ON" },
          },
        ]),
        nextUuid(),
      ],
      ["uuid", "uuid", "text", "jsonb", "text"],
    );
    assert.equal(newEntryDeactErr.ok, false);
    assert.ok(
      (newEntryDeactErr.code === "23514" && /provider vendor_id invalid/.test(newEntryDeactErr.message)) ||
        (newEntryDeactErr.code === "22023" && /RECRUITER_MEMBERSHIP_INVALID/.test(newEntryDeactErr.message)),
      `Unexpected deactivated vendor error: ${newEntryDeactErr.code} ${newEntryDeactErr.message}`,
    );

    // Non-source first_work_date edit via direct_entry_privileged_edit AFTER deactivation succeeds & keeps vDisp.vendor_id
    await serviceRpc(
      "direct_entry_privileged_edit",
      [OWNER.auth, OWNER.app, privEntryId, 4, JSON.stringify({ first_work_date: dMinus4 }), "Date-only edit after vendor deactivation", nextKey("pe_dt_deact")],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text", "text"],
    );
    const { rows: [peAfterDeact] } = await setup.query(
      "select vendor_id, provider_type, first_work_date::text as first_work_date from public.direct_entries where entry_id = $1::uuid",
      [privEntryId],
    );
    assert.equal(peAfterDeact.vendor_id, vDisp.vendor_id, "privileged_edit date-only preserves deactivated vendor_id");
    assert.equal(peAfterDeact.first_work_date, dMinus4);

    // direct_entry_apply_change_item (ENTRY_FIELD via create_change_request + decide_change_request):
    // Seed an assigned Project Manager proposer with change_request_create @ ALL (distinct from OWNER reviewer)
    const pmProposer = await seedPersonWithAccount({
      slug: "pm_cr_prop",
      displayName: "PM Change Proposer",
      deptId: deptByKey.RECRUITMENT,
      teamId: TEAM_A,
      groupId: grpByCode.SYSTEM_ADMIN,
      actorForCreate: OWNER,
    });
    await setup.query(
      `insert into public.direct_entry_project_manager_assignments (project_id, manager_recruiter_id, valid_from, is_current, created_by_user_id)
       values ($1, $2::uuid, '2025-01-01', true, $3::uuid)`,
      [PRJ_1, pmProposer.rec, OWNER.app],
    );

    // 1) first_work_date-only change AFTER deactivation keeps vDisp.vendor_id
    const crDate = await serviceRpc(
      "direct_entry_create_change_request",
      [
        pmProposer.auth,
        pmProposer.app,
        JSON.stringify([
          {
            entry_id: crEntryId,
            target_kind: "ENTRY_FIELD",
            expected_version: 1,
            proposal: { first_work_date: dMinus4 },
          },
        ]),
        "Change date only on deactivated vendor entry",
        nextKey("cr_dt"),
      ],
      ["uuid", "uuid", "jsonb", "text", "text"],
    );
    await serviceRpc(
      "direct_entry_approve_change_request",
      [OWNER.auth, OWNER.app, crDate.request_id, 1, "Approve date-only change", nextKey("cr_dt_ok")],
      ["uuid", "uuid", "uuid", "integer", "text", "text"],
    );
    const { rows: [crAfterDate] } = await setup.query(
      "select vendor_id, first_work_date::text as first_work_date, version from public.direct_entries where entry_id = $1::uuid",
      [crEntryId],
    );
    assert.equal(crAfterDate.vendor_id, vDisp.vendor_id, "apply_change_item date-only preserves deactivated vendor_id");
    assert.equal(crAfterDate.first_work_date, dMinus4);

    // 2) recruiter_id change via ENTRY_FIELD updates vendor_id -> VENDOR_B, then HRP -> null
    const crRecB = await serviceRpc(
      "direct_entry_create_change_request",
      [
        pmProposer.auth,
        pmProposer.app,
        JSON.stringify([
          {
            entry_id: crEntryId,
            target_kind: "ENTRY_FIELD",
            expected_version: crAfterDate.version,
            proposal: { recruiter_id: VENDOR_B.recruiter_id },
          },
        ]),
        "Switch deactivated vendor to Vendor B",
        nextKey("cr_vb"),
      ],
      ["uuid", "uuid", "jsonb", "text", "text"],
    );
    await serviceRpc(
      "direct_entry_approve_change_request",
      [OWNER.auth, OWNER.app, crRecB.request_id, 1, "Approve Vendor B change", nextKey("cr_vb_ok")],
      ["uuid", "uuid", "uuid", "integer", "text", "text"],
    );
    const { rows: [crAfterB] } = await setup.query(
      "select vendor_id, provider_type, version from public.direct_entries where entry_id = $1::uuid",
      [crEntryId],
    );
    assert.equal(crAfterB.vendor_id, VENDOR_B.vendor_id);

    const crHrp = await serviceRpc(
      "direct_entry_create_change_request",
      [
        pmProposer.auth,
        pmProposer.app,
        JSON.stringify([
          {
            entry_id: crEntryId,
            target_kind: "ENTRY_FIELD",
            expected_version: crAfterB.version,
            proposal: { recruiter_id: NVTD_REC.rec },
          },
        ]),
        "Switch Vendor B to HRP",
        nextKey("cr_hrp"),
      ],
      ["uuid", "uuid", "jsonb", "text", "text"],
    );
    await serviceRpc(
      "direct_entry_approve_change_request",
      [OWNER.auth, OWNER.app, crHrp.request_id, 1, "Approve HRP change", nextKey("cr_hrp_ok")],
      ["uuid", "uuid", "uuid", "integer", "text", "text"],
    );
    const { rows: [crAfterHrp] } = await setup.query(
      "select vendor_id, provider_type from public.direct_entries where entry_id = $1::uuid",
      [crEntryId],
    );
    assert.equal(crAfterHrp.provider_type, "hrp");
    assert.equal(crAfterHrp.vendor_id, null);

    // Historical snapshot still resolves deactivated + renamed vDisp on privEntryId
    const { rows: [dispRow] } = await setup.query(
      `select e.vendor_id, v.display_name as vendor_display_name, v.active as vendor_active
         from public.direct_entries e
         join public.vendors v on v.vendor_id = e.vendor_id
        where e.entry_id = $1::uuid`,
      [privEntryId],
    );
    assert.equal(dispRow.vendor_id, vDisp.vendor_id);
    assert.equal(dispRow.vendor_display_name, "Vendor Disposable Renamed");
    assert.equal(dispRow.vendor_active, false);

    // Direct SQL trigger rejects standalone vendor_id tampering on already-snapshotted entry
    await assert.rejects(
      setup.query("update public.direct_entries set vendor_id = $2 where entry_id = $1::uuid", [
        privEntryId,
        VENDOR_B.vendor_id,
      ]),
      (err) => err?.code === "23514" && /provider vendor_id invalid/.test(err.message),
    );
  });

  it("8. Historical backfill & dry-run reconciliation (pre-#259 -> dry-run -> apply #259 -> idempotent re-run)", async () => {
    const preMigDir = path.join(tmpDir, "pre-259-migrations");
    await mkdir(preMigDir, { recursive: true });
    const allSqlFiles = (await readdir(MIGRATION_DIR)).filter((f) => f.endsWith(".sql")).sort();
    const preFiles = allSqlFiles.filter((f) => f < VENDOR_SNAPSHOT_MIGRATION_NAME);
    for (const fileName of preFiles) {
      await copyFile(path.join(MIGRATION_DIR, fileName), path.join(preMigDir, fileName));
    }

    await setup.query("create database vr_backfill_test");
    const preDb = await connect(port, "vr-backfill-pre259", "vr_backfill_test");
    clients.push(preDb);

    await preDb.query(
      "create schema auth; create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}'::jsonb);",
    );
    const preUrl = `postgres://postgres@127.0.0.1:${port}/vr_backfill_test`;
    const preApply = await runMigrationApply({
      directory: preMigDir,
      loadConfig: async () => ({ databaseUrl: preUrl, projectRef: "pg18pre", usesPooler: false }),
      createClient: (url) => new Client({ connectionString: url }),
      log: () => {},
    });
    assert.equal(preApply.appliedCount, preFiles.length);

    async function preRpc(fnName, args, casts) {
      const ph = args.map((_, i) => (casts[i] ? `$${i + 1}::${casts[i]}` : `$${i + 1}`)).join(", ");
      await preDb.query("begin; set local role service_role");
      try {
        const res = await preDb.query(`select public.${fnName}(${ph}) as data`, args);
        await preDb.query("commit");
        return res.rows[0]?.data;
      } catch (err) {
        await preDb.query("rollback").catch(() => {});
        throw err;
      }
    }

    // Seed Owner, Project, Team & Vendors in vr_backfill_test
    const { rows: preDepts } = await preDb.query(
      "select department_id::text, system_key from public.organization_departments where is_active = true",
    );
    const preDept = Object.fromEntries(preDepts.map((d) => [d.system_key, d.department_id]));
    const { rows: preGrps } = await preDb.query(
      "select group_id::text, code from public.authz_user_groups where active = true",
    );
    const preGrp = Object.fromEntries(preGrps.map((g) => [g.code, g.group_id]));

    const preOwnerAuth = nextUuid();
    const preOwnerApp = nextUuid();
    const preOwnerPerson = nextUuid();
    await preDb.query("insert into auth.users (id, email) values ($1::uuid, 'preowner@hrpartner.local')", [preOwnerAuth]);
    await preDb.query(
      "insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version) values ($1::uuid, $2::uuid, 'Pre Owner', true, true, 1)",
      [preOwnerApp, preOwnerAuth],
    );
    await preDb.query(
      "insert into public.organization_persons (person_id, employee_code, full_name, joined_on, status, version) values ($1::uuid, 'EMP-PRE-OWN', 'Pre Owner', '2025-01-01', 'ACTIVE', 1)",
      [preOwnerPerson],
    );
    await preDb.query(
      "insert into public.organization_account_person_links (app_user_id, person_id, started_at, reason) values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'Seed pre-owner')",
      [preOwnerApp, preOwnerPerson],
    );
    await preDb.query(
      "insert into public.organization_person_department_memberships (person_id, department_id, started_at, reason) values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'Seed pre-owner BoD')",
      [preOwnerPerson, preDept.MANAGEMENT_BOD],
    );
    await preDb.query(
      "insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason, is_protected, protected_reason) values ($1::uuid, $2::uuid, 'ADMIN_ASSIGNMENT', 'Seed pre-owner', true, 'PROTECTED_OWNER_ADMIN')",
      [preGrp.SYSTEM_ADMIN, preOwnerApp],
    );

    const prePrj = "vr-pre-prj";
    await preDb.query(
      "insert into public.direct_entry_projects (project_id, display_name, active, version) values ($1, 'Pre Project', true, 1)",
      [prePrj],
    );
    const { rows: [preSvt] } = await preDb.query("select public.direct_entry_system_vendor_team_id()::text as team_id");
    const preSysTeamId = preSvt.team_id;

    const vPreA = await preRpc(
      "direct_entry_create_vendor",
      [preOwnerAuth, preOwnerApp, 0, "PRE_VA", "Pre Vendor A", "2026-11-01", "Seed Pre Vendor A", nextKey("pva")],
      ["uuid", "uuid", "integer", "text", "text", "date", "text", "text"],
    );
    const vPreB = await preRpc(
      "direct_entry_create_vendor",
      [preOwnerAuth, preOwnerApp, 0, "PRE_VB", "Pre Vendor B", "2026-11-05", "Seed Pre Vendor B", nextKey("pvb")],
      ["uuid", "uuid", "integer", "text", "text", "date", "text", "text"],
    );
    const vPreLate = await preRpc(
      "direct_entry_create_vendor",
      [preOwnerAuth, preOwnerApp, 0, "PRE_VLATE", "Pre Vendor Late", "2026-11-20", "Seed Pre Vendor Late", nextKey("pvl")],
      ["uuid", "uuid", "integer", "text", "text", "date", "text", "text"],
    );

    // Pin rpm.created_at timestamps cleanly
    await preDb.query(
      "update public.recruiter_provider_memberships set created_at = '2026-11-01T01:00:00Z' where recruiter_id = $1::uuid",
      [vPreA.recruiter_id],
    );
    await preDb.query(
      "update public.recruiter_provider_memberships set created_at = '2026-11-05T01:00:00Z' where recruiter_id = $1::uuid",
      [vPreB.recruiter_id],
    );
    await preDb.query(
      "update public.recruiter_provider_memberships set created_at = '2026-11-20T01:00:00Z' where recruiter_id = $1::uuid",
      [vPreLate.recruiter_id],
    );

    async function seedPreEntry({ employeeCode, firstWorkDate, createdAt, recruiterId, bypassTrigger = false }) {
      const candId = nextUuid();
      const subId = nextUuid();
      const entryId = nextUuid();
      await preDb.query("begin");
      try {
        await preDb.query("insert into public.direct_entry_candidates (candidate_id) values ($1::uuid)", [candId]);
        await preDb.query(
          "insert into public.direct_entry_submissions (submission_id, created_by_user_id, state) values ($1::uuid, $2::uuid, 'DRAFT')",
          [subId, preOwnerApp],
        );
        if (bypassTrigger) {
          await preDb.query("alter table public.direct_entries disable trigger direct_entry_validate_identity");
        }
        try {
          await preDb.query(
            `insert into public.direct_entries (
               entry_id, submission_id, candidate_id, created_by_user_id, project_id, first_work_date,
               employee_code, worker_details, recruiter_id, team_id, provider_type, labor_type, created_at
             ) values ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, $6::date, $7, $8::jsonb, $9::uuid, $10::uuid, 'vendor', 'TEMPORARY', $11::timestamptz)`,
            [
              entryId,
              subId,
              candId,
              preOwnerApp,
              prePrj,
              firstWorkDate,
              employeeCode,
              JSON.stringify({
                display_name: `Pre Worker ${employeeCode}`,
                date_of_birth: { state: "unknown" },
                national_id: { state: "omitted" },
                address: { state: "unknown" },
                phone: { state: "unknown" },
              }),
              recruiterId,
              preSysTeamId,
              createdAt,
            ],
          );
        } finally {
          if (bypassTrigger) {
            await preDb.query("alter table public.direct_entries enable trigger direct_entry_validate_identity");
          }
        }
        await preDb.query(
          "update public.direct_entry_submissions set state = 'SUBMITTED', submitted_at = $2::timestamptz, version = version + 1 where submission_id = $1::uuid",
          [subId, createdAt],
        );
        await preDb.query("commit");
      } catch (err) {
        await preDb.query("rollback").catch(() => {});
        throw err;
      }
      return entryId;
    }

    // (a) hrp-2026-003553-style UNIQUE_MATCH (no revisions; rpm.created_at <= direct_entries.created_at)
    const eUniqueA = await seedPreEntry({
      employeeCode: "hrp-2026-003553",
      firstWorkDate: "2026-11-01",
      createdAt: "2026-11-12T04:00:00Z",
      recruiterId: vPreA.recruiter_id,
    });

    // (b) Revised entry UNIQUE_MATCH (changed from vPreA -> vPreB in rev 2 at 2026-11-13T05:00:00Z)
    const eUniqueRevB = await seedPreEntry({
      employeeCode: "hrp-2026-003554",
      firstWorkDate: "2026-11-13",
      createdAt: "2026-11-13T02:00:00Z",
      recruiterId: vPreB.recruiter_id,
    });
    await preDb.query(
      `insert into public.direct_entry_revisions (revision_id, entry_id, actor_user_id, before_snapshot, after_snapshot, version, created_at)
       values
         ($1::uuid, $2::uuid, $3::uuid, null, $4::jsonb, 1, '2026-11-13T02:00:00Z'),
         ($5::uuid, $2::uuid, $3::uuid, $4::jsonb, $6::jsonb, 2, '2026-11-13T05:00:00Z')`,
      [
        nextUuid(),
        eUniqueRevB,
        preOwnerApp,
        JSON.stringify({ recruiter_id: vPreA.recruiter_id, provider_type: "vendor" }),
        nextUuid(),
        JSON.stringify({ recruiter_id: vPreB.recruiter_id, provider_type: "vendor" }),
      ],
    );

    // (c) MISSING_EVIDENCE: entry created 2026-11-10T04:00:00Z before vPreLate rpm.created_at (2026-11-20)
    const eMissing = await seedPreEntry({
      employeeCode: "hrp-2026-003555",
      firstWorkDate: "2026-11-10",
      createdAt: "2026-11-10T04:00:00Z",
      recruiterId: vPreLate.recruiter_id,
      bypassTrigger: true,
    });

    // (d) CONFLICTING_EVIDENCE: latest revision after_snapshot disagrees with current entry recruiter_id
    const eConflict = await seedPreEntry({
      employeeCode: "hrp-2026-003556",
      firstWorkDate: "2026-11-14",
      createdAt: "2026-11-14T04:00:00Z",
      recruiterId: vPreA.recruiter_id,
    });
    await preDb.query(
      `insert into public.direct_entry_revisions (revision_id, entry_id, actor_user_id, before_snapshot, after_snapshot, version, created_at)
       values ($1::uuid, $2::uuid, $3::uuid, $4::jsonb, $5::jsonb, 1, '2026-11-14T05:00:00Z')`,
      [
        nextUuid(),
        eConflict,
        preOwnerApp,
        JSON.stringify({ recruiter_id: vPreA.recruiter_id, provider_type: "vendor" }),
        JSON.stringify({ recruiter_id: vPreB.recruiter_id, provider_type: "vendor" }),
      ],
    );

    // (e) Valid change requests created BEFORE #259:
    //   - Proposer submits change request on eUniqueA (stays version 1 across backfill) -> approved AFTER #259 SUCCEEDS
    //   - Proposer submits change request on eStaleCr (version 1), then real privileged_edit bumps eStaleCr to version 2 before/around #259 -> approval AFTER #259 FAILS with PT409
    const preReviewerAuth = nextUuid();
    const preReviewerApp = nextUuid();
    await preDb.query("insert into auth.users (id, email) values ($1::uuid, 'prereviewer@hrpartner.local')", [preReviewerAuth]);
    await preDb.query(
      "insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version) values ($1::uuid, $2::uuid, 'Pre Reviewer', true, true, 1)",
      [preReviewerApp, preReviewerAuth],
    );
    await preDb.query(
      "insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason) values ($1::uuid, $2::uuid, 'ADMIN_ASSIGNMENT', 'Seed pre-reviewer')",
      [preGrp.SYSTEM_ADMIN, preReviewerApp],
    );

    const preOwnerRec = nextUuid();
    await preDb.query(
      "insert into public.recruiters (recruiter_id, display_name, personnel_code, personnel_position, active) values ($1::uuid, 'Pre Owner', 'PRE_OWN_REC', 'STAFF', true)",
      [preOwnerRec],
    );
    await preDb.query(
      "insert into public.direct_entry_app_user_recruiter_links (app_user_id, recruiter_id, verified, valid_from, is_current) values ($1::uuid, $2::uuid, true, '2025-01-01', true)",
      [preOwnerApp, preOwnerRec],
    );
    await preDb.query(
      "insert into public.direct_entry_project_manager_assignments (project_id, manager_recruiter_id, valid_from, is_current, created_by_user_id) values ($1, $2::uuid, '2025-01-01', true, $3::uuid)",
      [prePrj, preOwnerRec, preOwnerApp],
    );

    const eStaleCr = await seedPreEntry({
      employeeCode: "hrp-2026-003557",
      firstWorkDate: "2026-11-12",
      createdAt: "2026-11-12T04:00:00Z",
      recruiterId: vPreA.recruiter_id,
    });
    const { rows: [preRevCounts] } = await preDb.query(
      "select version from public.direct_entries where entry_id = $1::uuid",
      [eUniqueA],
    );
    assert.equal(preRevCounts.version, 1);

    const crValidPre = await preRpc(
      "direct_entry_create_change_request",
      [
        preOwnerAuth,
        preOwnerApp,
        JSON.stringify([
          {
            entry_id: eUniqueA,
            target_kind: "ENTRY_FIELD",
            expected_version: 1,
            proposal: { first_work_date: "2026-11-02" },
          },
        ]),
        "Change date on backfilled entry",
        nextKey("cr_pre_ok"),
      ],
      ["uuid", "uuid", "jsonb", "text", "text"],
    );
    const crStalePre = await preRpc(
      "direct_entry_create_change_request",
      [
        preOwnerAuth,
        preOwnerApp,
        JSON.stringify([
          {
            entry_id: eStaleCr,
            target_kind: "ENTRY_FIELD",
            expected_version: 1,
            proposal: { first_work_date: "2026-11-03" },
          },
        ]),
        "Change date before concurrent real edit",
        nextKey("cr_pre_stale"),
      ],
      ["uuid", "uuid", "jsonb", "text", "text"],
    );

    // Real edit bumps eStaleCr version 1 -> 2 before migration runs
    await preRpc(
      "direct_entry_privileged_edit",
      [
        preReviewerAuth,
        preReviewerApp,
        eStaleCr,
        1,
        JSON.stringify({ labor_type: "PERMANENT" }),
        "Real edit bumps version before backfill",
        nextKey("pe_stale_lt"),
      ],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text", "text"],
    );

    // 1) Dry-run BEFORE #259
    const dryBefore = await runVendorEntryBackfillDryRun(preDb, {
      employeeCode: "hrp-2026-003553",
      manageTransaction: true,
    });
    assert.equal(dryBefore.schema.mode, "pre_259");
    assert.equal(dryBefore.schema.has_vendor_id_column, false);
    assert.deepEqual(dryBefore.groups, {
      already_snapshotted: { entries: 0, active_submitted_turns: 0 },
      unique_match: { entries: 3, active_submitted_turns: 3 },
      missing_evidence: { entries: 1, active_submitted_turns: 1 },
      conflicting_evidence: { entries: 1, active_submitted_turns: 1 },
    });
    assert.equal(dryBefore.summary.conservation.entries_conserved, true);
    assert.equal(dryBefore.summary.conservation.active_submitted_turns_conserved, true);
    assert.equal(dryBefore.employee_lookup.found, true);
    assert.equal(dryBefore.employee_lookup.employee_code, "hrp-2026-003553");
    assert.equal(dryBefore.employee_lookup.classification, "UNIQUE_MATCH");
    assert.equal(dryBefore.employee_lookup.matched_vendor_id, vPreA.vendor_id);
    assert.equal(dryBefore.employee_lookup.existing_vendor_id, null);

    const preReport = await preRpc(
      "direct_entry_vendor_referrer_monthly_report",
      [preOwnerAuth, preOwnerApp, "ALL", null, null, null],
      ["uuid", "uuid", "text", "uuid", "text", "text"],
    );
    const totalTurnsBefore = preReport.reconciliation.total_vendor_turns;
    assert.equal(totalTurnsBefore, 5);

    // 2) Apply #259 onto vr_backfill_test
    const apply259 = await runMigrationApply({
      directory: MIGRATION_DIR,
      loadConfig: async () => ({ databaseUrl: preUrl, projectRef: "pg18post", usesPooler: false }),
      createClient: (url) => new Client({ connectionString: url }),
      log: () => {},
    });
    assert.equal(apply259.appliedCount, allSqlFiles.length - preFiles.length, "Migrations from #259 onward are newly applied");
    assert.equal(apply259.skippedCount, preFiles.length);

    // 3) Verify ONLY UNIQUE_MATCH rows were backfilled with version preserved; MISSING_EVIDENCE & CONFLICTING_EVIDENCE remain NULL
    const { rows: postEntries } = await preDb.query(
      "select entry_id::text, vendor_id, version from public.direct_entries order by employee_code",
    );
    const postByEntry = Object.fromEntries(postEntries.map((r) => [r.entry_id, r]));
    assert.equal(postByEntry[eUniqueA].vendor_id, vPreA.vendor_id);
    assert.equal(postByEntry[eUniqueA].version, 1, "Backfill preserves entry version on eUniqueA");
    assert.equal(postByEntry[eUniqueRevB].vendor_id, vPreB.vendor_id);
    assert.equal(postByEntry[eUniqueRevB].version, 1, "Backfill preserves entry version on eUniqueRevB");
    assert.equal(postByEntry[eStaleCr].vendor_id, vPreA.vendor_id);
    assert.equal(postByEntry[eStaleCr].version, 2, "Backfill preserves entry version (2) on eStaleCr");
    assert.equal(postByEntry[eMissing].vendor_id, null);
    assert.equal(postByEntry[eConflict].vendor_id, null);

    const { rows: backfillAudits } = await preDb.query(
      `select resource_ref, outcome, changed_fields
         from public.direct_entry_audit_events
        where action = 'vendor_entry_snapshot_backfill'
        order by resource_ref`,
    );
    assert.deepEqual(
      backfillAudits.map((a) => a.resource_ref).sort(),
      [eUniqueA, eUniqueRevB, eStaleCr].sort(),
    );

    const { rows: [postSummary] } = await preDb.query(
      `select count(*)::int as total_vendor_turns,
              count(*) filter (where vendor_id is not null)::int as matched_vendor_turns,
              count(*) filter (where vendor_id is null)::int as unresolved_vendor_turns
         from public.direct_entries
        where deleted_at is null and voided_at is null and provider_type = 'vendor'`,
    );
    assert.equal(postSummary.total_vendor_turns, totalTurnsBefore, "total_vendor_turns BEFORE == AFTER");
    assert.equal(postSummary.matched_vendor_turns, 3);
    assert.equal(postSummary.unresolved_vendor_turns, 2);
    const { rows: [retiredReportFn] } = await preDb.query(
      "select pg_catalog.to_regprocedure('public.direct_entry_vendor_referrer_monthly_report(uuid, uuid, text, uuid, text, text)') as reg",
    );
    assert.equal(retiredReportFn.reg, null, "monthly report RPC is retired after full migration apply");

    // 3b) Approve pre-migration valid change request -> SUCCEEDS (version 1 preserved across backfill -> becomes version 2, preserves vendor_id)
    const crApproved = await preRpc(
      "direct_entry_approve_change_request",
      [
        preReviewerAuth,
        preReviewerApp,
        crValidPre.request_id,
        1,
        "Approve valid change request created before #259 backfill",
        nextKey("cr_pre_ok_approve"),
      ],
      ["uuid", "uuid", "uuid", "integer", "text", "text"],
    );
    assert.equal(crApproved.state, "APPROVED");
    const { rows: [eAfterCr] } = await preDb.query(
      "select version, vendor_id, first_work_date::text from public.direct_entries where entry_id = $1::uuid",
      [eUniqueA],
    );
    assert.equal(eAfterCr.version, 2);
    assert.equal(eAfterCr.vendor_id, vPreA.vendor_id);
    assert.equal(eAfterCr.first_work_date, "2026-11-02");

    // 3c) Approve pre-migration stale change request (real edit bumped version 1 -> 2) -> FAILS with PT409
    await assert.rejects(
      () =>
        preRpc(
          "direct_entry_approve_change_request",
          [
            preReviewerAuth,
            preReviewerApp,
            crStalePre.request_id,
            1,
            "Approve stale change request must fail 409",
            nextKey("cr_pre_stale_approve"),
          ],
          ["uuid", "uuid", "uuid", "integer", "text", "text"],
        ),
      (err) => err.code === "PT409" && /change item version conflict/i.test(err.message),
    );

    // 4) Dry-run AFTER #259
    const dryAfter = await runVendorEntryBackfillDryRun(preDb, {
      employeeCode: "hrp-2026-003553",
      manageTransaction: true,
    });
    assert.equal(dryAfter.schema.mode, "post_259");
    assert.equal(dryAfter.schema.has_vendor_id_column, true);
    assert.deepEqual(dryAfter.groups, {
      already_snapshotted: { entries: 3, active_submitted_turns: 3 },
      unique_match: { entries: 0, active_submitted_turns: 0 },
      missing_evidence: { entries: 1, active_submitted_turns: 1 },
      conflicting_evidence: { entries: 1, active_submitted_turns: 1 },
    });
    assert.equal(dryAfter.employee_lookup.classification, "ALREADY_SNAPSHOTTED");
    assert.equal(dryAfter.employee_lookup.existing_vendor_id, vPreA.vendor_id);

    // 5) Re-run Section 5 backfill SQL block -> 0 updates, 0 new audit events
    const mig259Sql = await readFile(path.join(MIGRATION_DIR, VENDOR_SNAPSHOT_MIGRATION_NAME), "utf8");
    const backfillBlockMatch = mig259Sql.match(/do \$backfill_vendor_entry_snapshots\$[\s\S]*?\$backfill_vendor_entry_snapshots\$;/);
    assert.ok(backfillBlockMatch, "Extract Section 5 backfill DO block");
    await preDb.query(backfillBlockMatch[0]);
    const { rows: [auditCountAfter] } = await preDb.query(
      "select count(*)::int as n from public.direct_entry_audit_events where action = 'vendor_entry_snapshot_backfill'",
    );
    assert.equal(auditCountAfter.n, 3, "Idempotent backfill re-run writes 0 additional audit rows");
  });
});
