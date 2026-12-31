/**
 * CRM V1 Hotfix 2 (Retire WAITING_INTAKE/JOINING/CONNECTED_SCHEDULED_JOINING,
 * Offboarding only_with_phone, PM PROJECT_APPOINTMENT Alerts & Today Gate View,
 * Cross-Project + Different-Recruiter Guard & Attribution Disputes)
 * — Real PostgreSQL 18 Integration, Migration Upgrade & Concurrency Suite.
 *
 * Pure ESM (`node --test`). Covers:
 *   1. (Item 2) Fresh 319 migrations constraints/FORCE RLS/0-grants + Pre-#319 -> #319 live upgrade
 *      data conversion (WAITING_INTAKE/JOINING/CONNECTED_SCHEDULED_JOINING without tripping
 *      crm_contact_attempts_immutable) + RPC PT400 rejections + INTERVIEW handoff consolidation &
 *      retroactive matching within ±handoff_auto_match_days.
 *   2. (Item 3) Offboarding `only_with_phone` filter via `crm_list_offboarding_candidates_v3`
 *      (default true hides NULL phone, explicit false shows NULL phone) + v1/v2 compatibility +
 *      3-source routing preservation (`HRP_DIRECT`/`HRP_CTV`/`VENDOR`).
 *   3. (Item 4) PM `PROJECT_APPOINTMENT` notifications (pure internal PM without CRM role ->
 *      `/direct-entry/workers`, CRM PM -> `/crm`, advisor not self-notified, 0-PII empty list for
 *      BOD-only/external/plain/disabled accounts, mark single & mark all read) +
 *      `crm_get_today_workspace_v1.managed_project_appointments` with unmasked phone & intact advisor owner.
 *   4. (Item 5A) Cross-project + different-recruiter Tier 2 guard -> `TIER3_MANAGER_RECONCILED` /
 *      `PENDING_RECONCILE` with expected Vietnamese note & immutable `direct_entries.recruiter_id`,
 *      plus same-recruiter & same-project contrast checks.
 *   5. (Item 5B) Attribution Disputes full lifecycle (`lookup`, `create`, `list`, `resolve`), RBAC
 *      (BOD PT403, manager vs agent visibility), evidence snapshot, notifications, OCC PT409,
 *      immutable `direct_entries.recruiter_id`, and real PG18 multi-connection concurrency races
 *      (`APPROVE_CLAIMANT` vs `REJECT`, and dispute resolve vs `crm_resolve_reconcile_conversion_v1`).
 *   6. (Hotfix #3) `RECRUITER_OPERATIONS` auto `crm:CRM_AGENT` grant (actor access, X1 offboarding
 *      priority trigger & X2 Web Quick-Apply PM priority routing) + MANAGE-only lock on all 4
 *      offboarding candidate RPCs (`v1`/`v2`/`v3`/`enqueue_v1`) denying `RECRUITER_OPERATIONS`,
 *      MKT `CRM_AGENT`, and `CRM_BOD_VIEWER` (`PT403 CRM_FORBIDDEN`) while allowing `CRM_MANAGER`
 *      and `CRM_ADMIN`.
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

import {
  CRM_V1_HOTFIX2_MIGRATION_NAME,
  CRM_V1_UNIFIED_POOL_MIGRATION_NAME,
  runMigrationApply,
} from "./lib/migration-validation.mjs";

const ROOT = process.cwd();
const MIGRATION_DIR = path.join(ROOT, "supabase", "migrations");

const OWNER = {
  auth: "cf200000-0000-4000-8000-000000000001",
  app: "cf200000-0000-4000-8000-000000000002",
  email: "owner.crmhf2@hrpartner.vn",
  name: "CRM Hotfix2 Owner",
};

let seq = 1;
const nextUuid = () => `cf210000-0000-4000-8000-${String(seq++).padStart(12, "0")}`;
const nextIdem = (prefix = "crmhf2") => `${prefix}_${String(seq++).padStart(6, "0")}_1234567890`;
const sha256 = (text) => createHash("sha256").update(text).digest("hex");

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

async function connect(port, database = "postgres", appName = "crm_hf2_test") {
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

async function rpcOn(client, fn, args, casts) {
  const placeholders = args.map((_, i) => `$${i + 1}::${casts[i]}`).join(", ");
  await client.query("begin");
  try {
    await client.query("set local statement_timeout = '20s'");
    await client.query("set local role service_role");
    const { rows } = await client.query(`select public.${fn}(${placeholders}) as res`, args);
    await client.query("commit");
    return rows[0]?.res;
  } catch (err) {
    await client.query("rollback").catch(() => {});
    throw err;
  }
}

async function expectRpcError(client, fn, args, casts, expectedCode, msgPattern) {
  await assert.rejects(
    () => rpcOn(client, fn, args, casts),
    (err) => {
      assert.equal(err?.code, expectedCode, `expected ${expectedCode} from ${fn}, got ${err?.code}: ${err?.message}`);
      if (msgPattern) {
        assert.match(String(err?.message ?? ""), msgPattern);
      }
      return true;
    },
  );
}

const CASTS = {
  createManual: [
    "uuid", "uuid", "text", "text", "text", "uuid", "text", "uuid",
    "uuid", "text", "text", "integer", "text", "boolean", "boolean", "text",
  ],
  recordAttempt: [
    "uuid", "uuid", "uuid", "integer", "text", "text", "text", "boolean",
    "text", "timestamptz", "text", "text", "text", "boolean", "text", "text",
  ],
  upsertAppt: [
    "uuid", "uuid", "uuid", "uuid", "integer", "text", "text", "timestamptz",
    "text", "uuid", "text", "text", "text",
  ],
  upsertTag: [
    "uuid", "uuid", "uuid", "integer", "text", "text", "text", "text",
    "integer", "boolean", "text",
  ],
  listCyclesV3: [
    "uuid", "uuid", "text", "text", "text", "uuid", "text", "uuid",
    "uuid", "text", "boolean", "boolean", "boolean", "integer", "integer", "uuid[]", "text", "text",
  ],
  listCyclesV4: [
    "uuid", "uuid", "text", "text", "text", "uuid", "text", "uuid",
    "uuid", "text", "boolean", "boolean", "boolean", "integer", "integer",
    "uuid[]", "text", "text", "text", "text", "integer", "boolean", "boolean", "text",
  ],
  assignClaimV3: [
    "uuid", "uuid", "text", "uuid[]", "uuid", "integer", "text", "text",
    "text", "text", "text", "text", "uuid", "integer", "boolean", "text",
  ],
  manageStopCare: ["uuid", "uuid", "text", "uuid[]", "text", "text", "text"],
  listConvs: ["uuid", "uuid", "text", "text", "uuid", "boolean", "text", "integer", "integer"],
  getThread: ["uuid", "uuid", "uuid", "uuid", "uuid", "integer"],
  assignConv: ["uuid", "uuid", "text", "uuid", "uuid", "text", "text"],
  listDispatchWeights: ["uuid", "uuid"],
  upsertDispatchWeight: ["uuid", "uuid", "uuid", "numeric", "boolean", "integer", "text", "integer", "text"],
  upsertDispatchWeightV2: ["uuid", "uuid", "uuid", "numeric", "boolean", "integer", "text", "integer", "text", "boolean"],
  reclaimInternal: ["integer"],
  cycleDetail: ["uuid", "uuid", "uuid"],
  todayWorkspace: ["uuid", "uuid"],
  analyticsSummary: ["uuid", "uuid", "date", "date", "text", "uuid", "text"],
  listOffboardingV1: [
    "uuid", "uuid", "integer", "integer", "text[]", "text", "uuid", "text", "integer", "integer",
  ],
  listOffboardingV2: [
    "uuid", "uuid", "integer", "integer", "text[]", "text", "uuid", "text", "integer", "integer", "text",
  ],
  listOffboardingV3: [
    "uuid", "uuid", "integer", "integer", "text[]", "text", "uuid", "text", "integer", "integer", "text", "boolean",
  ],
  enqueueOffboarding: ["uuid", "uuid", "uuid[]", "boolean", "text", "uuid", "uuid", "text"],
  resolveAccess: ["uuid", "uuid"],
  createPost: ["uuid", "uuid", "jsonb", "text"],
  publicApply: ["text", "text", "text", "text"],
  listNotifications: ["uuid", "uuid", "integer"],
  markNotificationsRead: ["uuid", "uuid", "uuid[]", "boolean"],
  lookupDisputeEntries: ["uuid", "uuid", "text", "uuid"],
  createDispute: ["uuid", "uuid", "uuid", "text", "uuid", "text"],
  listDisputes: ["uuid", "uuid", "text", "integer", "integer"],
  resolveDispute: ["uuid", "uuid", "uuid", "integer", "text", "text", "text"],
  respondQldaDispute: ["uuid", "uuid", "uuid", "text", "text", "text"],
  recheckCycleDispute: ["uuid", "uuid", "uuid", "text"],
  listPendingHandoffs: ["uuid", "uuid", "text"],
  homeSummary: ["uuid", "uuid"],
  convertTier1Cccd: [
    "uuid", "uuid", "uuid", "text", "text", "date", "text", "text", "text",
    "text", "text", "text",
  ],
  resolveReconcile: ["uuid", "uuid", "uuid", "integer", "text", "text", "uuid", "text"],
  upsertChannel: [
    "uuid", "uuid", "uuid", "integer", "text", "text", "text", "text", "text",
    "text", "text", "timestamptz", "timestamptz", "text", "text", "boolean", "text",
  ],
  ingestWebhook: [
    "text", "text", "text", "text", "text", "text", "text", "jsonb",
    "text", "text", "text", "text", "text", "timestamptz",
  ],
  recordOutbound: [
    "uuid", "uuid", "uuid", "uuid", "uuid", "uuid", "text", "text",
    "text", "text", "jsonb", "text", "text", "text",
  ],
  createGroup: [
    "uuid", "uuid", "text", "text", "text", "uuid", "uuid",
    "text[]", "jsonb", "text", "uuid", "text",
  ],
  assignGroup: ["uuid", "uuid", "uuid", "uuid", "integer", "text", "uuid", "text"],
  createWorker: [
    "text", "text", "text", "text", "date", "text", "text", "text",
    "date", "text", "uuid", "uuid", "text", "uuid", "text",
  ],
};

describe("CRM V1 Hotfix 2 — Real PG18 Retire Joining, Offboarding Phone Filter, PM Alerts & Attribution Disputes", () => {
  let tmpDir;
  let pgData;
  let pgLog;
  let port;
  let pgCtl;
  let started = false;
  let db;
  const clients = [];

  let todayVn;
  let deptByKey = {};
  let parkId;
  let parkName;
  let provinceId;
  let teamId;
  let sysVendorTeamId;

  let recAgentAId;
  let recAgentBId;
  let recPmCrmId;
  let recPmPureId;
  let recVendorId;

  let zaloChannelId;
  const ZALO_EXT_ID = "oa_hrp_hf2_001";
  const ZALO_APP_ID = "zalo_app_hf2_bi";

  const actors = {};

  async function seedUser(prefix, displayName, { enabled = true, withPerson = true, deptKey = "MARKETING" } = {}) {
    const auth = nextUuid();
    const app = nextUuid();
    const email = `${prefix}.${seq}@hrpartner.vn`;
    await db.query("insert into auth.users (id, email) values ($1::uuid, $2)", [auth, email]);
    await db.query(
      `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
       values ($1::uuid, $2::uuid, $3, $4, true, 1)`,
      [app, auth, displayName, enabled],
    );
    let personId = null;
    if (withPerson) {
      personId = nextUuid();
      const empCode = `HF2${String(9100 + seq).padStart(4, "0")}`;
      await db.query(
        `insert into public.organization_persons (person_id, employee_code, full_name, status, version)
         values ($1::uuid, $2, $3, 'ACTIVE', 1)`,
        [personId, empCode, displayName],
      );
      await db.query(
        `insert into public.organization_account_person_links (app_user_id, person_id, started_at, source_kind, reason)
         values ($1::uuid, $2::uuid, '2026-01-01T00:00:00Z', 'ADMIN_MUTATION', 'Seed CRM Hotfix2 actor person link')`,
        [app, personId],
      );
      const deptId = deptByKey[deptKey] ?? deptByKey.MARKETING ?? deptByKey.RECRUITMENT;
      if (deptId) {
        await db.query(
          `insert into public.organization_person_department_memberships (person_id, department_id, started_at, reason)
           values ($1::uuid, $2::uuid, '2026-01-01T00:00:00Z', 'Seed CRM Hotfix2 dept membership')`,
          [personId, deptId],
        );
      }
    }
    return { auth, app, email, displayName, personId };
  }

  async function assignUserToGroup(member, groupId) {
    const { rows: [u] } = await db.query(
      "select version from public.direct_entry_app_users where app_user_id = $1::uuid",
      [member.app],
    );
    const aIdem = nextUuid();
    await rpcOn(
      db,
      "direct_entry_authz_assign_group_member_admin",
      [OWNER.auth, OWNER.app, member.app, groupId, u.version, "Assign CRM HF2 role", aIdem, sha256(`mem:${member.app}:${groupId}:${aIdem}`)],
      CASTS.assignGroup,
    );
  }

  async function createCrmGroup(code, name, roleCode, members = []) {
    const idem = nextUuid();
    const mktDeptId = deptByKey.MARKETING ?? deptByKey.RECRUITMENT;
    const created = await rpcOn(
      db,
      "direct_entry_authz_create_group_admin",
      [
        OWNER.auth, OWNER.app, code, name, "CRM Hotfix2 test group",
        mktDeptId, null, [], JSON.stringify([{ module_code: "crm", role_code: roleCode }]),
        "Create CRM HF2 group", idem, sha256(`grp:${code}:${idem}`),
      ],
      CASTS.createGroup,
    );
    const groupId = created.group?.group_id ?? created.group_id;
    assert.ok(groupId);
    for (const member of members) {
      await assignUserToGroup(member, groupId);
    }
    return groupId;
  }

  async function seedHrpRecruiter(displayName, linkedActor = null) {
    const recId = nextUuid();
    await db.query(
      "insert into public.recruiters (recruiter_id, display_name, active) values ($1::uuid, $2, true)",
      [recId, displayName],
    );
    await db.query(
      "insert into public.recruiter_provider_memberships (recruiter_id, provider_type, valid_from, is_current) values ($1::uuid, 'hrp', '2020-01-01', true)",
      [recId],
    );
    await db.query(
      "insert into public.recruiter_team_memberships (recruiter_id, team_id, valid_from, is_current) values ($1::uuid, $2::uuid, '2020-01-01', true)",
      [recId, teamId],
    );
    if (linkedActor) {
      await db.query(
        "insert into public.direct_entry_app_user_recruiter_links (app_user_id, recruiter_id, verified, valid_from, is_current) values ($1::uuid, $2::uuid, true, '2020-01-01', true)",
        [linkedActor.app, recId],
      );
    }
    return recId;
  }

  async function addDaysVn(baseIsoDate, offsetDays) {
    const { rows: [r] } = await db.query(
      "select ($1::date + $2::integer)::text as d",
      [baseIsoDate, offsetDays],
    );
    return r.d;
  }

  async function createWorkerProfile({ displayName, phone = null, cccd }) {
    const res = await rpcOn(
      db,
      "worker_identity_create_profile_guarded",
      ["VERIFIED", displayName, cccd, "CCCD_12", "1995-04-12", "MALE", phone, "Bắc Ninh", null, null, null, OWNER.app, "INTAKE_CREATE", null, null],
      CASTS.createWorker,
    );
    return { workerId: res.worker_id, workerCode: res.worker_code, cccd };
  }

  async function createSubmittedEntry({
    projectId,
    displayName,
    phone = null,
    cccd = null,
    workerId = null,
    firstWorkDate = todayVn,
    recruiterId = recAgentAId,
    providerType = "hrp",
    vendorId = null,
    collaboratorId = null,
    entryTeamId = teamId,
    createdByUserId = OWNER.app,
    intakeStatus = "CONFIRMED",
    statusEvents = [],
    disableOffboardingAutoTrigger = false,
  }) {
    const candId = nextUuid();
    const subId = nextUuid();
    const entryId = nextUuid();
    const empCode = `hrp-2026-${String(920000 + seq++).padStart(6, "0")}`;
    const details = {
      display_name: displayName,
      date_of_birth: { state: "unknown" },
      national_id: cccd ? { state: "provided", value: cccd } : { state: "unknown" },
      address: { state: "unknown" },
      phone: phone ? { state: "provided", value: phone } : { state: "unknown" },
    };

    await db.query("begin");
    try {
      await db.query("insert into public.direct_entry_candidates (candidate_id) values ($1::uuid)", [candId]);
      await db.query(
        "insert into public.direct_entry_submissions (submission_id, created_by_user_id, state) values ($1::uuid, $2::uuid, 'DRAFT')",
        [subId, createdByUserId],
      );
      await db.query(
        `insert into public.direct_entries (
           entry_id, submission_id, candidate_id, created_by_user_id, project_id,
           first_work_date, employee_code, worker_details, recruiter_id, team_id,
           provider_type, vendor_id, collaborator_id, labor_type, worker_id,
           intake_confirmation_status, intake_confirmed_at, transfer_activation_pending
         ) values (
           $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5,
           $6::date, $7, $8::jsonb, $9::uuid, $10::uuid,
           $11, $12, $13, 'TEMPORARY', $14::uuid,
           $15, case when $15 = 'CONFIRMED' then now() else null end, false
         )`,
        [
          entryId, subId, candId, createdByUserId, projectId,
          firstWorkDate, empCode, JSON.stringify(details), recruiterId, entryTeamId,
          providerType, providerType === "vendor" ? vendorId : null,
          providerType === "hrp" ? collaboratorId : null, workerId, intakeStatus,
        ],
      );
      await db.query(
        "update public.direct_entry_submissions set state = 'SUBMITTED', version = version + 1 where submission_id = $1::uuid",
        [subId],
      );
      const suppressOffTrg =
        disableOffboardingAutoTrigger && statusEvents.some((ev) => ev.status === "OFF");
      if (suppressOffTrg) {
        await db.query(
          "alter table public.direct_entry_employment_status_events disable trigger crm_direct_entry_employment_status_offboarding_trg",
        );
      }
      try {
        let evVer = 1;
        for (const ev of statusEvents) {
          const reasonId = nextUuid();
          await db.query(
            "insert into public.direct_entry_restricted_reasons (reason_id, actor_user_id, reason_text) values ($1::uuid, $2::uuid, $3)",
            [reasonId, OWNER.app, ev.reason ?? "CRM HF2 status event"],
          );
          await db.query(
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
          await db.query(
            "alter table public.direct_entry_employment_status_events enable trigger crm_direct_entry_employment_status_offboarding_trg",
          );
        }
      }
      await db.query("commit");
    } catch (err) {
      await db.query("rollback").catch(() => {});
      throw err;
    }

    return { entryId, subId, empCode };
  }

  before(async () => {
    const initdb = binary("initdb");
    pgCtl = binary("pg_ctl");
    assert.ok(initdb && pgCtl, "PostgreSQL 18 binaries (initdb/pg_ctl) are required");

    tmpDir = await mkdtemp(path.join(os.tmpdir(), "crm-v1-hotfix2-pg18-"));
    pgData = path.join(tmpDir, "data");
    pgLog = path.join(tmpDir, "postgres.log");
    port = await freePort();

    runBin(initdb, ["-D", pgData, "-U", "postgres", "-A", "trust", "--encoding=UTF8", "--locale=C"]);
    runBin(
      pgCtl,
      [
        "-D", pgData, "-l", pgLog,
        "-o", `-F -p ${port} ${process.platform === "win32" ? "" : '-k "" '}-c listen_addresses=127.0.0.1 -c deadlock_timeout=100ms`,
        "start",
      ],
      { ignoreOutput: true },
    );
    started = true;

    db = await connect(port, "postgres", "crm_hf2_setup");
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
      loadConfig: async () => ({ databaseUrl: dbUrl, projectRef: "crmhf2pg18", usesPooler: false }),
      createClient: (url) => new Client({ connectionString: url }),
      log: () => {},
      errorLog: (m) => console.error(m),
    });
    assert.ok(applyRes.appliedCount >= 319, `expected >= 319 migrations, got ${applyRes.appliedCount}`);

    // Idempotent second run skips all migrations & verifies postconditions
    const rerunRes = await runMigrationApply({
      directory: MIGRATION_DIR,
      loadConfig: async () => ({ databaseUrl: dbUrl, projectRef: "crmhf2pg18", usesPooler: false }),
      createClient: (url) => new Client({ connectionString: url }),
      log: () => {},
      errorLog: (m) => console.error(m),
    });
    assert.equal(rerunRes.appliedCount, 0);
    assert.equal(rerunRes.skippedCount, applyRes.totalCount);

    await db.query("insert into auth.users (id, email) values ($1::uuid, $2)", [OWNER.auth, OWNER.email]);
    await db.query(
      `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
       values ($1::uuid, $2::uuid, $3, true, true, 1)`,
      [OWNER.app, OWNER.auth, OWNER.name],
    );
    await db.query(
      `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason)
       select g.group_id, $1::uuid, 'ADMIN_ASSIGNMENT', 'Seed CRM Hotfix2 full admin'
         from public.authz_user_groups g where g.code = 'SYSTEM_ADMIN'`,
      [OWNER.app],
    );

    const { rows: [dRow] } = await db.query("select public.direct_entry_authorization_date()::text as today");
    todayVn = dRow.today;

    const { rows: depts } = await db.query(
      "select department_id::text, system_key from public.organization_departments where system_key is not null",
    );
    deptByKey = Object.fromEntries(depts.map((d) => [d.system_key, d.department_id]));

    const { rows: parkRows } = await db.query(
      "select industrial_park_id::text, province_id::text, display_name from public.industrial_parks where active = true limit 1",
    );
    if (parkRows[0]) {
      parkId = parkRows[0].industrial_park_id;
      provinceId = parkRows[0].province_id;
      parkName = parkRows[0].display_name;
    } else {
      provinceId = nextUuid();
      parkId = nextUuid();
      parkName = "KCN Quế Võ HF2";
      await db.query(
        "insert into public.administrative_provinces (province_id, province_code, display_name) values ($1::uuid, 'CRMHF2_PROV', 'Bắc Ninh')",
        [provinceId],
      );
      await db.query(
        "insert into public.industrial_parks (industrial_park_id, industrial_park_code, province_id, display_name, active) values ($1::uuid, 'CRMHF2_PARK', $2::uuid, $3, true)",
        [parkId, provinceId, parkName],
      );
    }

    await db.query(
      `insert into public.direct_entry_projects (project_id, display_name, active)
       values ('PROJ_HF2_A', 'Dự án Hotfix2 A', true),
              ('PROJ_HF2_B', 'Dự án Hotfix2 B', true)`,
    );

    teamId = nextUuid();
    await db.query(
      "insert into public.teams (team_id, code, display_name, active) values ($1::uuid, 'CRMHF2_TEAM', 'Đội Tuyển dụng HF2', true)",
      [teamId],
    );
    const { rows: [svt] } = await db.query("select public.direct_entry_system_vendor_team_id()::text as team_id");
    sysVendorTeamId = svt.team_id;

    await db.query(
      "insert into public.vendors (vendor_id, display_name, active, version) values ('hf2_vnd', 'NCC Hotfix 2', true, 1)",
    );
    await db.query(
      "insert into public.collaborators (collaborator_id, display_name, active, version) values ('ctv_hf2_01', 'CTV Hotfix 2', true, 1)",
    );

    // Seed actors
    actors.agentA = await seedUser("hf2.agenta", "NVTD Agent A", { deptKey: "RECRUITMENT" });
    actors.agentB = await seedUser("hf2.agentb", "NVTD Agent B", { deptKey: "RECRUITMENT" });
    actors.pmCrm = await seedUser("hf2.pmcrm", "QLDA Có CRM", { deptKey: "RECRUITMENT" });
    actors.pmPure = await seedUser("hf2.pmpure", "QLDA Thuần Không CRM", { deptKey: "RECRUITMENT" });
    actors.manager = await seedUser("hf2.mgr", "CRM Manager HF2");
    actors.crmAdmin = await seedUser("hf2.admin", "CRM Admin HF2");
    actors.bod = await seedUser("hf2.bod", "BoD Viewer HF2", { withPerson: false });
    actors.plainInternal = await seedUser("hf2.plain", "Nhân sự Không CRM Không QLDA", { deptKey: "RECRUITMENT" });
    actors.externalWorker = await seedUser("hf2.ext", "Tài khoản NLD Ngoài", { withPerson: false });
    actors.disabledUser = await seedUser("hf2.disabled", "Tài khoản Bị Khóa", { enabled: false, withPerson: false });

    // Mark externalWorker as external via worker_accounts
    await db.query(
      `insert into public.worker_accounts (
         cccd_normalized, cccd_last4, internal_login_code, app_user_id, display_name, account_state, activated_at
       ) values (
         '079299990001', '0001', 'nld_0123456789abcdef0123456789abcdef', $1::uuid, 'Tài khoản NLD Ngoài', 'ACTIVE', now()
       )`,
      [actors.externalWorker.app],
    );

    await createCrmGroup("HF2_AGENT_GRP", "CRM HF2 Agents", "CRM_AGENT", [
      actors.agentA, actors.agentB, actors.pmCrm,
    ]);
    await createCrmGroup("HF2_MGR_GRP", "CRM HF2 Managers", "CRM_MANAGER", [actors.manager]);
    await createCrmGroup("HF2_ADMIN_GRP", "CRM HF2 Admins", "CRM_ADMIN", [actors.crmAdmin]);
    await createCrmGroup("HF2_BOD_GRP", "CRM HF2 BoD", "CRM_BOD_VIEWER", [actors.bod]);

    recAgentAId = await seedHrpRecruiter("NVTD Agent A", actors.agentA);
    recAgentBId = await seedHrpRecruiter("NVTD Agent B", actors.agentB);
    recPmCrmId = await seedHrpRecruiter("QLDA Có CRM", actors.pmCrm);
    recPmPureId = await seedHrpRecruiter("QLDA Thuần Không CRM", actors.pmPure);

    recVendorId = nextUuid();
    await db.query(
      "insert into public.recruiters (recruiter_id, display_name, active) values ($1::uuid, 'CTV Vendor HF2', true)",
      [recVendorId],
    );
    await db.query(
      "insert into public.recruiter_provider_memberships (recruiter_id, provider_type, vendor_id, valid_from, is_current) values ($1::uuid, 'vendor', 'hf2_vnd', '2020-01-01', true)",
      [recVendorId],
    );

    // Assign both pmCrm (CRM role) and pmPure (NO CRM role) as active PMs on PROJ_HF2_A
    await db.query(
      `insert into public.direct_entry_project_manager_assignments (project_id, manager_recruiter_id, valid_from, is_current)
       values ('PROJ_HF2_A', $1::uuid, '2026-01-01', true),
              ('PROJ_HF2_A', $2::uuid, '2026-01-01', true)`,
      [recPmCrmId, recPmPureId],
    );

    // Seed Zalo OA channel so dispute evidence_snapshot can verify chat messages
    const ch = await rpcOn(
      db,
      "crm_upsert_channel_account_v1",
      [
        actors.crmAdmin.auth, actors.crmAdmin.app, null, null,
        "ZALO_OA", ZALO_EXT_ID, "Zalo OA HF2", ZALO_APP_ID, null,
        "v1:hf2_cipher_access:tag", "v1:hf2_cipher_refresh:tag",
        new Date(Date.now() + 24 * 3600_000).toISOString(),
        new Date(Date.now() + 90 * 24 * 3600_000).toISOString(),
        "zns_tpl_hf2", "https://zalo.me/hrpartner", true, nextIdem("ch_hf2"),
      ],
      CASTS.upsertChannel,
    );
    zaloChannelId = ch.channel_account.channel_account_id;
  });

  after(async () => {
    for (const c of clients) {
      await c.end().catch(() => {});
    }
    if (started && pgCtl) {
      spawnSync(pgCtl, ["-D", pgData, "-m", "immediate", "stop"], { windowsHide: true, stdio: "ignore" });
    }
    if (tmpDir) {
      await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  });

  it("1. (Item 2) Retire WAITING_INTAKE/JOINING/CONNECTED_SCHEDULED_JOINING: fresh checks, live pre-#319 upgrade, PT400 rejections & INTERVIEW handoff consolidation", async () => {
    // 1A. Fresh DB security & constraint checks
    const { rows: tblRows } = await db.query(
      `select c.relname, c.relrowsecurity, c.relforcerowsecurity,
              (select count(*)::integer from pg_catalog.pg_policy pol where pol.polrelid = c.oid) as policy_count,
              pg_catalog.has_table_privilege('public', c.oid, 'SELECT, INSERT, UPDATE, DELETE') as pub_priv,
              pg_catalog.has_table_privilege('anon', c.oid, 'SELECT, INSERT, UPDATE, DELETE') as anon_priv,
              pg_catalog.has_table_privilege('authenticated', c.oid, 'SELECT, INSERT, UPDATE, DELETE') as auth_priv,
              pg_catalog.has_table_privilege('service_role', c.oid, 'SELECT, INSERT, UPDATE, DELETE') as svc_priv
         from pg_catalog.pg_class c
         join pg_catalog.pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public'
          and c.relname in ('crm_attribution_disputes', 'crm_notifications')
        order by c.relname`,
    );
    assert.deepEqual(tblRows.map((r) => r.relname), ["crm_attribution_disputes", "crm_notifications"]);
    for (const row of tblRows) {
      assert.equal(row.relrowsecurity, true, `${row.relname} RLS enabled`);
      assert.equal(row.relforcerowsecurity, true, `${row.relname} FORCE RLS enabled`);
      assert.equal(row.policy_count, 0, `${row.relname} has 0 policies`);
      assert.equal(row.pub_priv, false);
      assert.equal(row.anon_priv, false);
      assert.equal(row.auth_priv, false);
      assert.equal(row.svc_priv, false);
    }
    await db.query("set role service_role");
    try {
      for (const tbl of ["crm_attribution_disputes", "crm_notifications"]) {
        await assert.rejects(
          db.query(`select count(*) from public.${tbl}`),
          (err) => err?.code === "42501",
          `service_role cannot directly SELECT public.${tbl}`,
        );
      }
    } finally {
      await db.query("reset role");
    }

    const analytics = await rpcOn(
      db,
      "crm_get_analytics_summary_v1",
      [actors.manager.auth, actors.manager.app, null, null, null, null, null],
      CASTS.analyticsSummary,
    );
    assert.equal(analytics.funnel.waiting_intake_count, 0);

    const todayWs = await rpcOn(
      db,
      "crm_get_today_workspace_v1",
      [actors.agentA.auth, actors.agentA.app],
      CASTS.todayWorkspace,
    );
    assert.equal(todayWs.counts.today_joinings, 0);

    // 1B. Live Upgrade Test on isolated DB `hf2_upgrade_test` (pre-#319 rows -> apply #319 -> verify conversion + immutable history preserved)
    const upgradeDbName = "hf2_upgrade_test";
    await db.query(`create database ${upgradeDbName}`);
    const upg = await connect(port, upgradeDbName, "crm_hf2_upgrade");
    clients.push(upg);
    await upg.query(
      "create schema if not exists auth;" +
        " create table if not exists auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}'::jsonb);" +
        " create table if not exists auth.sessions (id uuid primary key, user_id uuid not null, created_at timestamptz not null default now(), not_after timestamptz);",
    );

    const allMigFiles = (await readdir(MIGRATION_DIR)).filter((f) => f.endsWith(".sql")).sort();
    const preHf2Files = allMigFiles.filter((f) => f < CRM_V1_HOTFIX2_MIGRATION_NAME);
    assert.ok(allMigFiles.includes(CRM_V1_HOTFIX2_MIGRATION_NAME));
    assert.ok(preHf2Files.length >= 318);

    const preHf2Dir = path.join(tmpDir, "pre-hf2-migrations");
    await mkdir(preHf2Dir, { recursive: true });
    for (const fileName of preHf2Files) {
      await copyFile(path.join(MIGRATION_DIR, fileName), path.join(preHf2Dir, fileName));
    }

    const upgradeDbUrl = `postgres://postgres@127.0.0.1:${port}/${upgradeDbName}`;
    const preApplyRes = await runMigrationApply({
      directory: preHf2Dir,
      loadConfig: async () => ({ databaseUrl: upgradeDbUrl, projectRef: "hf2upg", usesPooler: false }),
      createClient: (url) => new Client({ connectionString: url }),
      log: () => {},
      errorLog: (m) => console.error(m),
    });
    assert.equal(preApplyRes.appliedCount, preHf2Files.length);

    // Seed pre-#319 rows with WAITING_INTAKE cycle, JOINING appointment, WAITING_INTAKE tag, AND immutable CONNECTED_SCHEDULED_JOINING attempt
    const upgAuth = nextUuid();
    const upgApp = nextUuid();
    const upgContactId = nextUuid();
    const upgCycleId = nextUuid();
    const upgApptId = nextUuid();
    const upgAttemptId = nextUuid();
    const upgTagId = nextUuid();

    await upg.query("insert into auth.users (id, email) values ($1::uuid, 'upg@hrpartner.vn')", [upgAuth]);
    await upg.query(
      "insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version) values ($1::uuid, $2::uuid, 'Upgrade Actor', true, true, 1)",
      [upgApp, upgAuth],
    );
    await upg.query(
      "insert into public.crm_contacts (contact_id, full_name, full_name_norm, full_name_folded) values ($1::uuid, 'Nguyễn Nâng Cấp', 'nguyễn nâng cấp', 'nguyen nang cap')",
      [upgContactId],
    );
    await upg.query(
      `insert into public.crm_care_cycles (
         care_cycle_id, contact_id, queue_state, stage, assigned_app_user_id, assigned_at,
         latest_source_channel, latest_source_at, last_outcome_code
       ) values (
         $1::uuid, $2::uuid, 'ASSIGNED', 'WAITING_INTAKE', $3::uuid, now(),
         'MANUAL', now(), 'CONNECTED_SCHEDULED_JOINING'
       )`,
      [upgCycleId, upgContactId, upgApp],
    );
    await upg.query(
      `insert into public.crm_appointments (
         appointment_id, care_cycle_id, contact_id, appointment_kind, status,
         scheduled_at, scheduled_date_vn, created_by_app_user_id
       ) values (
         $1::uuid, $2::uuid, $3::uuid, 'JOINING', 'SCHEDULED',
         now() + interval '1 day', (now() at time zone 'Asia/Ho_Chi_Minh')::date + 1, $4::uuid
       )`,
      [upgApptId, upgCycleId, upgContactId, upgApp],
    );
    await upg.query(
      `insert into public.crm_tags (tag_id, code, label, color_key, stage_hint, sort_order, active)
       values ($1::uuid, 'CUSTOM_WAIT_TAG', 'Tag Chờ Đi Làm', 'emerald', 'WAITING_INTAKE', 95, true)`,
      [upgTagId],
    );
    await upg.query(
      `insert into public.crm_contact_attempts (
         attempt_id, care_cycle_id, contact_id, actor_app_user_id, actor_display_name,
         channel, direction, outcome_code, is_meaningful_two_way, summary_note
       ) values (
         $1::uuid, $2::uuid, $3::uuid, $4::uuid, 'Upgrade Actor',
         'CALL', 'OUTBOUND', 'CONNECTED_SCHEDULED_JOINING', true, 'Lịch sử bất biến trước HF2'
       )`,
      [upgAttemptId, upgCycleId, upgContactId, upgApp],
    );

    // Apply #319 forward migration onto populated DB — MUST succeed without tripping crm_contact_attempts_immutable!
    const hf2ApplyRes = await runMigrationApply({
      directory: MIGRATION_DIR,
      loadConfig: async () => ({ databaseUrl: upgradeDbUrl, projectRef: "hf2upg", usesPooler: false }),
      createClient: (url) => new Client({ connectionString: url }),
      log: () => {},
      errorLog: (m) => console.error(m),
    });
    assert.equal(hf2ApplyRes.appliedCount, allMigFiles.length - preHf2Files.length);

    const { rows: [upgCycleAfter] } = await upg.query(
      "select stage, last_outcome_code from public.crm_care_cycles where care_cycle_id = $1::uuid",
      [upgCycleId],
    );
    assert.equal(upgCycleAfter.stage, "INTERVIEW_SCHEDULED");
    assert.equal(upgCycleAfter.last_outcome_code, "CONNECTED_SCHEDULED_INTERVIEW");

    const { rows: [upgApptAfter] } = await upg.query(
      "select appointment_kind from public.crm_appointments where appointment_id = $1::uuid",
      [upgApptId],
    );
    assert.equal(upgApptAfter.appointment_kind, "INTERVIEW");

    const { rows: [upgTagAfter] } = await upg.query(
      "select stage_hint from public.crm_tags where tag_id = $1::uuid",
      [upgTagId],
    );
    assert.equal(upgTagAfter.stage_hint, "INTERVIEW_SCHEDULED");

    const { rows: [upgAttemptAfter] } = await upg.query(
      "select outcome_code from public.crm_contact_attempts where attempt_id = $1::uuid",
      [upgAttemptId],
    );
    assert.equal(upgAttemptAfter.outcome_code, "CONNECTED_SCHEDULED_JOINING", "immutable historical attempt row must remain untouched");
    await assert.rejects(
      upg.query("update public.crm_contact_attempts set outcome_code = 'OTHER' where attempt_id = $1::uuid", [upgAttemptId]),
      (err) => err?.code === "55000",
      "crm_contact_attempts_immutable trigger must still reject UPDATE",
    );

    // 1C. Runtime RPC PT400 rejections for retired values
    const lead1 = await rpcOn(
      db,
      "crm_create_manual_lead_v1",
      [
        actors.agentA.auth, actors.agentA.app, "Phạm Thị Kiểm Tra", "0977100001",
        "MANUAL", null, "PROJ_HF2_A", parkId, provinceId,
        null, "Test retired values", 1996, "FEMALE", true, false, nextIdem("hf2_lead1"),
      ],
      CASTS.createManual,
    );

    await expectRpcError(
      db,
      "crm_record_contact_attempt_v1",
      [
        actors.agentA.auth, actors.agentA.app, lead1.care_cycle_id, 1,
        "CALL", "OUTBOUND", "CONNECTED_SCHEDULED_JOINING", true,
        "Thử outcome đã bỏ", null, null, null, null, false, null, nextIdem("bad_out"),
      ],
      CASTS.recordAttempt,
      "PT400",
    );
    await expectRpcError(
      db,
      "crm_record_contact_attempt_v1",
      [
        actors.agentA.auth, actors.agentA.app, lead1.care_cycle_id, 1,
        "CALL", "OUTBOUND", "CONNECTED_INTERESTED", true,
        "Thử stage đã bỏ", null, "WAITING_INTAKE", null, null, false, null, nextIdem("bad_stg"),
      ],
      CASTS.recordAttempt,
      "PT400",
    );
    await expectRpcError(
      db,
      "crm_upsert_appointment_v1",
      [
        actors.agentA.auth, actors.agentA.app, lead1.care_cycle_id, null, null,
        "JOINING", "SCHEDULED", `${todayVn}T10:00:00+07:00`,
        "PROJ_HF2_A", parkId, null, "Thử JOINING", nextIdem("bad_join"),
      ],
      CASTS.upsertAppt,
      "PT400",
    );
    await expectRpcError(
      db,
      "crm_upsert_tag_v1",
      [
        actors.manager.auth, actors.manager.app, null, null,
        "BAD_TAG_WI", "Tag sai stage", "emerald", "WAITING_INTAKE", 120, true, nextIdem("bad_tag"),
      ],
      CASTS.upsertTag,
      "PT400",
    );
    await expectRpcError(
      db,
      "crm_list_care_cycles_v3",
      [
        actors.agentA.auth, actors.agentA.app, "ASSIGNED", "WAITING_INTAKE",
        null, null, null, null, null, null, false, false, false, 1, 20, null, null, null,
      ],
      CASTS.listCyclesV3,
      "PT400",
    );

    // 1D. INTERVIEW (SCHEDULED) consolidates handoff_phone_normalized auto-fill & INTERVIEW_SCHEDULED stage without creating crm_conversions protection
    const appt1 = await rpcOn(
      db,
      "crm_upsert_appointment_v1",
      [
        actors.agentA.auth, actors.agentA.app, lead1.care_cycle_id, null, null,
        "INTERVIEW", "SCHEDULED", `${todayVn}T10:30:00+07:00`,
        "PROJ_HF2_A", parkId, null, "Hẹn PV tự điền SĐT", nextIdem("int_sched"),
      ],
      CASTS.upsertAppt,
    );
    assert.equal(appt1.cycle_stage, "INTERVIEW_SCHEDULED");
    assert.equal(appt1.conversion_status, null);
    assert.equal(appt1.conversion_id, null);

    const { rows: [appt1Row] } = await db.query(
      "select appointment_kind, handoff_phone_normalized from public.crm_appointments where appointment_id = $1::uuid",
      [appt1.appointment_id],
    );
    assert.equal(appt1Row.appointment_kind, "INTERVIEW");
    assert.equal(appt1Row.handoff_phone_normalized, "0977100001");

    // 1E. INTERVIEW (COMPLETED) must NOT retroactively confirm pre-existing entries; Step-4 CCCD handoff performs retroactive TIER1_WORKER_ID confirm
    const minus2Days = await addDaysVn(todayVn, -2);
    const wRetro = await createWorkerProfile({
      displayName: "Trịnh Hồi Tố PV",
      phone: "0977100002",
      cccd: "079200011002",
    });
    const eRetro = await createSubmittedEntry({
      projectId: "PROJ_HF2_A",
      displayName: "Trịnh Hồi Tố PV",
      phone: "0977100002",
      cccd: wRetro.cccd,
      workerId: wRetro.workerId,
      firstWorkDate: minus2Days,
      recruiterId: recAgentAId,
      intakeStatus: "CONFIRMED",
    });

    const leadRetro = await rpcOn(
      db,
      "crm_create_manual_lead_v1",
      [
        actors.agentA.auth, actors.agentA.app, "Trịnh Hồi Tố PV", "0977100002",
        "MANUAL", null, "PROJ_HF2_A", parkId, provinceId,
        null, "Đã đi làm từ hôm kia", 1995, "MALE", true, false, nextIdem("lead_retro"),
      ],
      CASTS.createManual,
    );
    const apptRetro = await rpcOn(
      db,
      "crm_upsert_appointment_v1",
      [
        actors.agentA.auth, actors.agentA.app, leadRetro.care_cycle_id, null, null,
        "INTERVIEW", "COMPLETED", `${todayVn}T09:00:00+07:00`,
        "PROJ_HF2_A", parkId, null, "PV hoàn tất — chưa lên Bước 4", nextIdem("appt_retro"),
      ],
      CASTS.upsertAppt,
    );
    assert.equal(apptRetro.conversion_id, null);
    assert.equal(apptRetro.conversion_status, null);
    assert.equal(apptRetro.cycle_stage, "INTERVIEW_SCHEDULED");
    assert.equal(apptRetro.cycle_queue_state, "ASSIGNED");

    const retroHandoff = await rpcOn(
      db,
      "crm_convert_tier1_by_cccd_v1",
      [
        actors.agentA.auth, actors.agentA.app, leadRetro.care_cycle_id,
        wRetro.cccd, "Trịnh Hồi Tố PV", "1995-01-01", "MALE", "0977100002", "Bắc Ninh",
        "PROJ_HF2_A", "Chốt Bước 4 — khớp hồi tố", nextIdem("step4_retro"),
      ],
      CASTS.convertTier1Cccd,
    );
    assert.equal(retroHandoff.conversion.conversion_status, "CONFIRMED");
    assert.equal(retroHandoff.conversion.cycle_stage, "CONVERTED");
    assert.equal(retroHandoff.conversion.cycle_queue_state, "CLOSED");

    const { rows: [retroConv] } = await db.query(
      "select entry_id::text, status, match_tier from public.crm_conversions where conversion_id = $1::uuid",
      [retroHandoff.conversion.conversion_id],
    );
    assert.equal(retroConv.entry_id, eRetro.entryId);
    assert.equal(retroConv.status, "CONFIRMED");
    assert.equal(retroConv.match_tier, "TIER1_WORKER_ID");
  });

  it("2. (Item 3) Offboarding only_with_phone filter (v3 default true / explicit false, v1/v2 compatibility & 3-source routing)", async () => {
    const work45Ago = await addDaysVn(todayVn, -45);
    const off20Ago = await addDaysVn(todayVn, -20);

    const wDirPhone = await createWorkerProfile({ displayName: "Off Direct Có SĐT", phone: "0977200001", cccd: "079200022001" });
    const eDirPhone = await createSubmittedEntry({
      projectId: "PROJ_HF2_A",
      displayName: "Off Direct Có SĐT",
      phone: "0977200001",
      cccd: wDirPhone.cccd,
      workerId: wDirPhone.workerId,
      firstWorkDate: work45Ago,
      recruiterId: recAgentAId,
      providerType: "hrp",
      statusEvents: [
        { status: "ON", effectiveDate: work45Ago },
        { status: "OFF", effectiveDate: off20Ago, leaveReason: "Về quê chăm gia đình" },
      ],
      disableOffboardingAutoTrigger: true,
    });

    const wDirNoPhone = await createWorkerProfile({ displayName: "Off Direct Không SĐT", phone: null, cccd: "079200022002" });
    const eDirNoPhone = await createSubmittedEntry({
      projectId: "PROJ_HF2_A",
      displayName: "Off Direct Không SĐT",
      phone: null,
      cccd: wDirNoPhone.cccd,
      workerId: wDirNoPhone.workerId,
      firstWorkDate: work45Ago,
      recruiterId: recAgentAId,
      providerType: "hrp",
      statusEvents: [
        { status: "ON", effectiveDate: work45Ago },
        { status: "OFF", effectiveDate: off20Ago, leaveReason: "Hết hợp đồng" },
      ],
      disableOffboardingAutoTrigger: true,
    });

    const wCtvNoPhone = await createWorkerProfile({ displayName: "Off CTV Không SĐT", phone: null, cccd: "079200022003" });
    const eCtvNoPhone = await createSubmittedEntry({
      projectId: "PROJ_HF2_A",
      displayName: "Off CTV Không SĐT",
      phone: null,
      cccd: wCtvNoPhone.cccd,
      workerId: wCtvNoPhone.workerId,
      firstWorkDate: work45Ago,
      recruiterId: recAgentAId,
      providerType: "hrp",
      collaboratorId: "ctv_hf2_01",
      statusEvents: [
        { status: "ON", effectiveDate: work45Ago },
        { status: "OFF", effectiveDate: off20Ago, leaveReason: "Chuyển ca không phù hợp" },
      ],
      disableOffboardingAutoTrigger: true,
    });

    const wVendPhone = await createWorkerProfile({ displayName: "Off Vendor Có SĐT", phone: "0977200004", cccd: "079200022004" });
    const eVendPhone = await createSubmittedEntry({
      projectId: "PROJ_HF2_A",
      displayName: "Off Vendor Có SĐT",
      phone: "0977200004",
      cccd: wVendPhone.cccd,
      workerId: wVendPhone.workerId,
      firstWorkDate: work45Ago,
      recruiterId: recVendorId,
      providerType: "vendor",
      vendorId: "hf2_vnd",
      entryTeamId: sysVendorTeamId,
      statusEvents: [
        { status: "ON", effectiveDate: work45Ago },
        { status: "OFF", effectiveDate: off20Ago, leaveReason: "Hết dự án thời vụ" },
      ],
      disableOffboardingAutoTrigger: true,
    });

    // v3 default (p_only_with_phone = null -> true): hides NULL phone workers
    const v3Default = await rpcOn(
      db,
      "crm_list_offboarding_candidates_v3",
      [actors.manager.auth, actors.manager.app, 14, 30, null, null, null, null, 1, 50, null, null],
      CASTS.listOffboardingV3,
    );
    assert.equal(v3Default.applied_policy.only_with_phone, true);
    const defaultIds = new Set(v3Default.items.map((it) => it.entry_id));
    assert.equal(defaultIds.has(eDirPhone.entryId), true);
    assert.equal(defaultIds.has(eVendPhone.entryId), true);
    assert.equal(defaultIds.has(eDirNoPhone.entryId), false, "NULL phone HRP_DIRECT hidden by default");
    assert.equal(defaultIds.has(eCtvNoPhone.entryId), false, "NULL phone HRP_CTV hidden by default");
    assert.ok(v3Default.items.every((it) => it.phone_normalized !== null));

    // v3 explicit false: shows all 4 including NULL-phone workers, preserving 3-source routing
    const v3All = await rpcOn(
      db,
      "crm_list_offboarding_candidates_v3",
      [actors.manager.auth, actors.manager.app, 14, 30, null, null, null, null, 1, 50, null, false],
      CASTS.listOffboardingV3,
    );
    assert.equal(v3All.applied_policy.only_with_phone, false);
    const byEntry = new Map(v3All.items.map((it) => [it.entry_id, it]));
    assert.equal(byEntry.get(eDirPhone.entryId)?.offboarding_origin_kind, "HRP_DIRECT");
    assert.equal(byEntry.get(eDirNoPhone.entryId)?.offboarding_origin_kind, "HRP_DIRECT");
    assert.equal(byEntry.get(eDirNoPhone.entryId)?.phone_normalized, null);
    assert.equal(byEntry.get(eCtvNoPhone.entryId)?.offboarding_origin_kind, "HRP_CTV");
    assert.equal(byEntry.get(eCtvNoPhone.entryId)?.collaborator_id, "ctv_hf2_01");
    assert.equal(byEntry.get(eCtvNoPhone.entryId)?.phone_normalized, null);
    assert.equal(byEntry.get(eVendPhone.entryId)?.offboarding_origin_kind, "VENDOR");
    assert.equal(byEntry.get(eVendPhone.entryId)?.vendor_id, "hf2_vnd");

    // Filter by origin_kind combined with only_with_phone
    const v3CtvPhoneOnly = await rpcOn(
      db,
      "crm_list_offboarding_candidates_v3",
      [actors.manager.auth, actors.manager.app, 14, 30, null, null, null, null, 1, 50, "HRP_CTV", true],
      CASTS.listOffboardingV3,
    );
    assert.equal(v3CtvPhoneOnly.items.some((it) => it.entry_id === eCtvNoPhone.entryId), false);
    const v3CtvIncludeNoPhone = await rpcOn(
      db,
      "crm_list_offboarding_candidates_v3",
      [actors.manager.auth, actors.manager.app, 14, 30, null, null, null, null, 1, 50, "HRP_CTV", false],
      CASTS.listOffboardingV3,
    );
    assert.equal(v3CtvIncludeNoPhone.items.some((it) => it.entry_id === eCtvNoPhone.entryId), true);

    // v1 and v2 backward compatibility: default only_with_phone = true
    const v2Compat = await rpcOn(
      db,
      "crm_list_offboarding_candidates_v2",
      [actors.manager.auth, actors.manager.app, 14, 30, null, null, null, null, 1, 50, "VENDOR"],
      CASTS.listOffboardingV2,
    );
    assert.equal(v2Compat.applied_policy.only_with_phone, true);
    assert.equal(v2Compat.items.some((it) => it.entry_id === eVendPhone.entryId), true);

    const v1Compat = await rpcOn(
      db,
      "crm_list_offboarding_candidates_v1",
      [actors.manager.auth, actors.manager.app, 14, 30, null, null, null, null, 1, 50],
      CASTS.listOffboardingV1,
    );
    assert.equal(v1Compat.applied_policy.only_with_phone, true);
    assert.equal(v1Compat.items.some((it) => it.entry_id === eDirNoPhone.entryId), false);
    assert.equal(v1Compat.items.some((it) => it.entry_id === eDirPhone.entryId), true);
  });

  it("3. (Item 4) PM PROJECT_APPOINTMENT alerts (pure internal PM & CRM PM), 0-PII isolation, mark read & Today managed_project_appointments", async () => {
    const apptTimeToday = `${todayVn}T14:30:00+07:00`;

    // Advisor (agentA) schedules INTERVIEW on PROJ_HF2_A -> notifies pmPure (/direct-entry/workers) & pmCrm (/crm), NOT agentA
    const leadGate = await rpcOn(
      db,
      "crm_create_manual_lead_v1",
      [
        actors.agentA.auth, actors.agentA.app, "Nguyễn Văn Hẹn Cổng", "0977300001",
        "MANUAL", null, "PROJ_HF2_A", parkId, provinceId,
        null, "Ứng viên ra cổng chiều nay", 1997, "MALE", true, false, nextIdem("lead_gate1"),
      ],
      CASTS.createManual,
    );
    const apptGate = await rpcOn(
      db,
      "crm_upsert_appointment_v1",
      [
        actors.agentA.auth, actors.agentA.app, leadGate.care_cycle_id, null, null,
        "INTERVIEW", "SCHEDULED", apptTimeToday,
        "PROJ_HF2_A", parkId, null, "Đón tại cổng B", nextIdem("appt_gate1"),
      ],
      CASTS.upsertAppt,
    );

    // pmCrm schedules INTERVIEW on PROJ_HF2_A -> must NOT notify pmCrm themselves, MUST notify pmPure
    const leadPmSelf = await rpcOn(
      db,
      "crm_create_manual_lead_v1",
      [
        actors.pmCrm.auth, actors.pmCrm.app, "Lê Thị Tự Hẹn", "0977300002",
        "MANUAL", null, "PROJ_HF2_A", parkId, provinceId,
        null, "QLDA tự hẹn ứng viên", 1998, "FEMALE", true, false, nextIdem("lead_gate2"),
      ],
      CASTS.createManual,
    );
    const apptPmSelf = await rpcOn(
      db,
      "crm_upsert_appointment_v1",
      [
        actors.pmCrm.auth, actors.pmCrm.app, leadPmSelf.care_cycle_id, null, null,
        "INTERVIEW", "SCHEDULED", `${todayVn}T15:00:00+07:00`,
        "PROJ_HF2_A", parkId, null, "QLDA tự đón", nextIdem("appt_gate2"),
      ],
      CASTS.upsertAppt,
    );

    // Pure internal PM (NO CRM role!) reads notifications -> receives both with deep_link_path '/direct-entry/workers'
    const pureNotifs = await rpcOn(
      db,
      "crm_list_notifications_v1",
      [actors.pmPure.auth, actors.pmPure.app, 30],
      CASTS.listNotifications,
    );
    const pureGateNotif = pureNotifs.items.find((n) => n.appointment_id === apptGate.appointment_id);
    const pureSelfNotif = pureNotifs.items.find((n) => n.appointment_id === apptPmSelf.appointment_id);
    assert.ok(pureGateNotif, "pure internal PM without CRM role must receive PROJECT_APPOINTMENT alert");
    assert.ok(pureSelfNotif, "pure internal PM must also receive alert for pmCrm's appointment");
    assert.equal(pureGateNotif.kind, "PROJECT_APPOINTMENT");
    assert.equal(pureGateNotif.deep_link_path, "/direct-entry/workers");
    assert.equal(pureGateNotif.project_id, "PROJ_HF2_A");
    assert.equal(pureGateNotif.is_read, false);
    assert.match(pureGateNotif.body, /0977300001/);
    assert.ok(pureNotifs.unread_count >= 2);

    // PM with CRM role receives Agent A's appointment with '/crm', does NOT receive own appointment
    const crmPmNotifs = await rpcOn(
      db,
      "crm_list_notifications_v1",
      [actors.pmCrm.auth, actors.pmCrm.app, 30],
      CASTS.listNotifications,
    );
    const crmPmGateNotif = crmPmNotifs.items.find((n) => n.appointment_id === apptGate.appointment_id);
    assert.ok(crmPmGateNotif, "CRM PM must receive advisor's PROJECT_APPOINTMENT alert");
    assert.equal(crmPmGateNotif.deep_link_path, "/crm");
    assert.equal(
      crmPmNotifs.items.some((n) => n.appointment_id === apptPmSelf.appointment_id),
      false,
      "PM scheduling their own interview must NOT self-notify",
    );

    // Advisor (agentA) must NOT receive PROJECT_APPOINTMENT notification for own appointment
    const agentANotifs = await rpcOn(
      db,
      "crm_list_notifications_v1",
      [actors.agentA.auth, actors.agentA.app, 30],
      CASTS.listNotifications,
    );
    assert.equal(
      agentANotifs.items.some((n) => n.appointment_id === apptGate.appointment_id),
      false,
      "advisor must not receive own PROJECT_APPOINTMENT notification",
    );

    // 0-PII strict isolation: even if rows exist in crm_notifications, BOD-only / external / plain / disabled get empty list & 0 updates
    for (const blocked of [actors.bod, actors.externalWorker, actors.plainInternal, actors.disabledUser]) {
      await db.query(
        `insert into public.crm_notifications (
           recipient_app_user_id, kind, event_key, project_id, title, body, deep_link_path
         ) values ($1::uuid, 'PROJECT_APPOINTMENT', $2, 'PROJ_HF2_A', 'Sensitive Title', 'SĐT 0977300001', '/crm')`,
        [blocked.app, `probe:${blocked.app}`],
      );
      const listed = await rpcOn(
        db,
        "crm_list_notifications_v1",
        [blocked.auth, blocked.app, 30],
        CASTS.listNotifications,
      );
      assert.deepEqual(listed, { unread_count: 0, items: [] }, `${blocked.displayName} must receive 0-PII empty notification payload`);

      const marked = await rpcOn(
        db,
        "crm_mark_notifications_read_v1",
        [blocked.auth, blocked.app, null, true],
        CASTS.markNotificationsRead,
      );
      assert.deepEqual(marked, { updated_count: 0, unread_count: 0 }, `${blocked.displayName} mark_read must be 0-PII no-op`);
    }

    // Spoofed auth_subject -> 42501
    await expectRpcError(
      db,
      "crm_list_notifications_v1",
      [actors.agentA.auth, actors.pmPure.app, 30],
      CASTS.listNotifications,
      "42501",
    );

    // Mark individual notification read, then idempotent replay, then mark_all
    const unreadBefore = pureNotifs.unread_count;
    const markOne = await rpcOn(
      db,
      "crm_mark_notifications_read_v1",
      [actors.pmPure.auth, actors.pmPure.app, [pureGateNotif.notification_id], false],
      CASTS.markNotificationsRead,
    );
    assert.equal(markOne.updated_count, 1);
    assert.equal(markOne.unread_count, unreadBefore - 1);

    const markOneAgain = await rpcOn(
      db,
      "crm_mark_notifications_read_v1",
      [actors.pmPure.auth, actors.pmPure.app, [pureGateNotif.notification_id], false],
      CASTS.markNotificationsRead,
    );
    assert.equal(markOneAgain.updated_count, 0);
    assert.equal(markOneAgain.unread_count, unreadBefore - 1);

    const markAll = await rpcOn(
      db,
      "crm_mark_notifications_read_v1",
      [actors.pmPure.auth, actors.pmPure.app, null, true],
      CASTS.markNotificationsRead,
    );
    assert.equal(markAll.updated_count, unreadBefore - 1);
    assert.equal(markAll.unread_count, 0);

    const pureAfterRead = await rpcOn(
      db,
      "crm_list_notifications_v1",
      [actors.pmPure.auth, actors.pmPure.app, 30],
      CASTS.listNotifications,
    );
    assert.equal(pureAfterRead.unread_count, 0);
    assert.ok(pureAfterRead.items.every((n) => n.is_read === true && n.read_at !== null));

    // Today workspace for CRM PM returns managed_project_appointments with UNMASKED phone & preserves advisor ownership!
    const pmToday = await rpcOn(
      db,
      "crm_get_today_workspace_v1",
      [actors.pmCrm.auth, actors.pmCrm.app],
      CASTS.todayWorkspace,
    );
    const managedGateItem = pmToday.managed_project_appointments.find(
      (a) => a.appointment_id === apptGate.appointment_id,
    );
    assert.ok(managedGateItem, "PM today workspace must list managed_project_appointments for PROJ_HF2_A");
    assert.equal(managedGateItem.phone_normalized, "0977300001", "PM gate reception needs unmasked phone");
    assert.equal(managedGateItem.full_name, "Nguyễn Văn Hẹn Cổng");
    assert.equal(managedGateItem.project_id, "PROJ_HF2_A");
    assert.equal(managedGateItem.assigned_app_user_id, actors.agentA.app, "ownership must stay on advisor Agent A");
    assert.equal(managedGateItem.location_text, parkName);

    const { rows: [cycleOwnerRow] } = await db.query(
      "select assigned_app_user_id::text from public.crm_care_cycles where care_cycle_id = $1::uuid",
      [leadGate.care_cycle_id],
    );
    assert.equal(cycleOwnerRow.assigned_app_user_id, actors.agentA.app);
  });

  it("4. (Item 5A) Cross-project + different-recruiter Tier 2 guard -> PENDING_RECONCILE without auto-confirm or recruiter_id mutation", async () => {
    // Agent A owns cycle targeting PROJ_HF2_A and schedules INTERVIEW
    const leadCross = await rpcOn(
      db,
      "crm_create_manual_lead_v1",
      [
        actors.agentA.auth, actors.agentA.app, "Trần Thị Chéo Dự Án", "0977400001",
        "MANUAL", null, "PROJ_HF2_A", parkId, provinceId,
        null, "Tư vấn dự án A", 1996, "FEMALE", true, false, nextIdem("lead_cross"),
      ],
      CASTS.createManual,
    );
    await rpcOn(
      db,
      "crm_upsert_appointment_v1",
      [
        actors.agentA.auth, actors.agentA.app, leadCross.care_cycle_id, null, null,
        "INTERVIEW", "SCHEDULED", `${todayVn}T10:00:00+07:00`,
        "PROJ_HF2_A", parkId, null, "Hẹn PV dự án A", nextIdem("appt_cross"),
      ],
      CASTS.upsertAppt,
    );

    // Entry submitted on PROJ_HF2_B under Recruiter B while leadCross is ONLY at Step 3 -> 0 false conversions
    const wCross = await createWorkerProfile({
      displayName: "Trần Thị Chéo Dự Án",
      phone: "0977400001",
      cccd: "079200044001",
    });
    const eCross = await createSubmittedEntry({
      projectId: "PROJ_HF2_B",
      displayName: "Trần Thị Chéo Dự Án",
      phone: "0977400001",
      cccd: wCross.cccd,
      workerId: wCross.workerId,
      firstWorkDate: todayVn,
      recruiterId: recAgentBId,
      intakeStatus: "CONFIRMED",
    });
    const { rows: crossBeforeStep4 } = await db.query(
      "select conversion_id from public.crm_conversions where care_cycle_id = $1::uuid",
      [leadCross.care_cycle_id],
    );
    assert.equal(crossBeforeStep4.length, 0, "Step-3 INTERVIEW alone must produce 0 PENDING_RECONCILE rows");

    // Once Agent A advances leadCross to Step 4 targeting PROJ_HF2_A, dual-parameter guard puts it in PENDING_RECONCILE without recruiter mutation
    await rpcOn(
      db,
      "crm_convert_tier1_by_cccd_v1",
      [
        actors.agentA.auth, actors.agentA.app, leadCross.care_cycle_id,
        wCross.cccd, "Trần Thị Chéo Dự Án", "1996-05-01", "FEMALE", "0977400001", "Bắc Ninh",
        "PROJ_HF2_A", "Bàn giao Step 4 dự án A", nextIdem("step4_cross"),
      ],
      CASTS.convertTier1Cccd,
    );

    const { rows: [convCross] } = await db.query(
      `select match_tier, status, entry_id::text, candidate_entry_id::text, match_confidence_note
         from public.crm_conversions
        where care_cycle_id = $1::uuid`,
      [leadCross.care_cycle_id],
    );
    assert.equal(convCross.status, "PENDING_RECONCILE", "cross-project + different-recruiter must NOT auto-confirm");
    assert.equal(convCross.match_tier, "TIER3_MANAGER_RECONCILED");
    assert.equal(convCross.entry_id, null);
    assert.equal(convCross.candidate_entry_id, eCross.entryId);
    assert.equal(
      convCross.match_confidence_note,
      "Ứng viên vào làm khác dự án tư vấn và đứng tên NVTD khác — cần đối soát ghi công",
    );

    const { rows: [cycleCross] } = await db.query(
      "select queue_state, stage from public.crm_care_cycles where care_cycle_id = $1::uuid",
      [leadCross.care_cycle_id],
    );
    assert.equal(cycleCross.queue_state, "ASSIGNED");
    assert.equal(cycleCross.stage, "PENDING_INTAKE");

    const { rows: [entryRecRow] } = await db.query(
      "select recruiter_id::text from public.direct_entries where entry_id = $1::uuid",
      [eCross.entryId],
    );
    assert.equal(entryRecRow.recruiter_id, recAgentBId, "direct_entries.recruiter_id must remain untouched");

    // Dual-parameter verification: cross-project under SAME recruiter enters PENDING_RECONCILE / PENDING_INTAKE until advisor acknowledges mismatch!
    const leadSameRec = await rpcOn(
      db,
      "crm_create_manual_lead_v1",
      [
        actors.agentA.auth, actors.agentA.app, "Đỗ Cùng NVTD Chéo Dự Án", "0977400002",
        "MANUAL", null, "PROJ_HF2_A", parkId, provinceId,
        null, "Chính Agent A chuyển sang B", 1995, "MALE", true, false, nextIdem("lead_samerec"),
      ],
      CASTS.createManual,
    );
    await rpcOn(
      db,
      "crm_upsert_appointment_v1",
      [
        actors.agentA.auth, actors.agentA.app, leadSameRec.care_cycle_id, null, null,
        "INTERVIEW", "SCHEDULED", `${todayVn}T11:00:00+07:00`,
        "PROJ_HF2_A", parkId, null, "Hẹn PV dự án A", nextIdem("appt_samerec"),
      ],
      CASTS.upsertAppt,
    );
    const wSameRec = await createWorkerProfile({
      displayName: "Đỗ Cùng NVTD Chéo Dự Án",
      phone: "0977400002",
      cccd: "079200044002",
    });
    await rpcOn(
      db,
      "crm_convert_tier1_by_cccd_v1",
      [
        actors.agentA.auth, actors.agentA.app, leadSameRec.care_cycle_id,
        wSameRec.cccd, "Đỗ Cùng NVTD Chéo Dự Án", "1995-03-01", "MALE", "0977400002", "Bắc Ninh",
        "PROJ_HF2_A", "Bàn giao Step 4 dự án A", nextIdem("step4_samerec"),
      ],
      CASTS.convertTier1Cccd,
    );
    const eSameRec = await createSubmittedEntry({
      projectId: "PROJ_HF2_B",
      displayName: "Đỗ Cùng NVTD Chéo Dự Án",
      phone: "0977400002",
      cccd: wSameRec.cccd,
      workerId: wSameRec.workerId,
      firstWorkDate: todayVn,
      recruiterId: recAgentAId,
      intakeStatus: "CONFIRMED",
    });
    const { rows: [convSameRecPending] } = await db.query(
      "select match_tier, status, entry_id::text, candidate_entry_id::text from public.crm_conversions where care_cycle_id = $1::uuid",
      [leadSameRec.care_cycle_id],
    );
    assert.equal(convSameRecPending.status, "PENDING_RECONCILE");
    assert.equal(convSameRecPending.candidate_entry_id, eSameRec.entryId);

    const ackSameRec = await rpcOn(
      db,
      "crm_acknowledge_intake_mismatch_v1",
      [actors.agentA.auth, actors.agentA.app, leadSameRec.care_cycle_id, "Đồng ý vào dự án B", nextIdem("ack_samerec")],
      ["uuid", "uuid", "uuid", "text", "text"],
    );
    assert.equal(ackSameRec.conversion_status, "CONFIRMED");
    assert.equal(ackSameRec.cycle_queue_state, "CLOSED");
    assert.equal(ackSameRec.cycle_stage, "CONVERTED");
    assert.equal(ackSameRec.entry_id, eSameRec.entryId);
  });

  it("5. (Item 5B) Attribution Disputes full lifecycle, RBAC, notifications, OCC & real PG18 concurrency", async () => {
    // Seed an entry > 90 days old (must be excluded from lookup)
    const oldDate = await addDaysVn(todayVn, -95);
    const wOld = await createWorkerProfile({ displayName: "Hồ Sơ Quá 90 Ngày", phone: "0977500099", cccd: "079200055099" });
    await createSubmittedEntry({
      projectId: "PROJ_HF2_B",
      displayName: "Hồ Sơ Quá 90 Ngày",
      phone: "0977500099",
      cccd: wOld.cccd,
      workerId: wOld.workerId,
      firstWorkDate: oldDate,
      recruiterId: recAgentBId,
      intakeStatus: "CONFIRMED",
    });

    // Seed primary dispute case: Agent B holds CONFIRMED conversion on eDisp1, then Agent A has an open cycle with attempt + appt + chat
    const leadB1 = await rpcOn(
      db,
      "crm_create_manual_lead_v1",
      [
        actors.agentB.auth, actors.agentB.app, "Vũ Minh Tranh Chấp", "0977500001",
        "MANUAL", null, "PROJ_HF2_B", parkId, provinceId,
        null, "Lead thuộc Agent B", 1994, "MALE", true, false, nextIdem("disp_leadb1"),
      ],
      CASTS.createManual,
    );
    await rpcOn(
      db,
      "crm_upsert_appointment_v1",
      [
        actors.agentB.auth, actors.agentB.app, leadB1.care_cycle_id, null, null,
        "INTERVIEW", "SCHEDULED", `${todayVn}T09:00:00+07:00`,
        "PROJ_HF2_B", parkId, null, "Agent B đặt lịch", nextIdem("disp_apptb1"),
      ],
      CASTS.upsertAppt,
    );
    const wDisp1 = await createWorkerProfile({
      displayName: "Vũ Minh Tranh Chấp",
      phone: "0977500001",
      cccd: "079200055001",
    });
    await rpcOn(
      db,
      "crm_convert_tier1_by_cccd_v1",
      [
        actors.agentB.auth, actors.agentB.app, leadB1.care_cycle_id,
        wDisp1.cccd, "Vũ Minh Tranh Chấp", "1994-01-01", "MALE", "0977500001", "Bắc Ninh",
        "PROJ_HF2_B", "Agent B chốt Step 4", nextIdem("disp_step4_b1"),
      ],
      CASTS.convertTier1Cccd,
    );
    const eDisp1 = await createSubmittedEntry({
      projectId: "PROJ_HF2_B",
      displayName: "Vũ Minh Tranh Chấp",
      phone: "0977500001",
      cccd: wDisp1.cccd,
      workerId: wDisp1.workerId,
      firstWorkDate: todayVn,
      recruiterId: recAgentBId,
      intakeStatus: "CONFIRMED",
    });

    // Agent B's cycle is now CLOSED/CONVERTED; create Agent A's open cycle with full evidence (attempt + appointment + chat)
    const leadA1 = await rpcOn(
      db,
      "crm_create_manual_lead_v1",
      [
        actors.agentA.auth, actors.agentA.app, "Vũ Minh Tranh Chấp", "0977500001",
        "MANUAL", null, "PROJ_HF2_A", parkId, provinceId,
        null, "Agent A đã chăm sóc từ trước", 1994, "MALE", true, false, nextIdem("disp_leada1"),
      ],
      CASTS.createManual,
    );
    await rpcOn(
      db,
      "crm_record_contact_attempt_v1",
      [
        actors.agentA.auth, actors.agentA.app, leadA1.care_cycle_id, 1,
        "CALL", "OUTBOUND", "CONNECTED_INTERESTED", true,
        "Agent A gọi tư vấn đầy đủ chế độ lương", null, "CONTACTING",
        null, null, false, null, nextIdem("disp_att_a1"),
      ],
      CASTS.recordAttempt,
    );
    await rpcOn(
      db,
      "crm_upsert_appointment_v1",
      [
        actors.agentA.auth, actors.agentA.app, leadA1.care_cycle_id, null, null,
        "CALLBACK", "SCHEDULED", `${todayVn}T16:00:00+07:00`,
        "PROJ_HF2_A", parkId, null, "Hẹn gọi chốt ca", nextIdem("disp_appt_a1"),
      ],
      CASTS.upsertAppt,
    );
    const inChat = await rpcOn(
      db,
      "crm_ingest_webhook_event_v1",
      [
        "ZALO_OA", ZALO_EXT_ID, "zuser_hf2_disp1", "INBOUND_CUSTOMER", "TEXT", "z_hf2_in_1",
        "Em đồng ý nhận việc qua anh A, số em 0977500001", "{}", "Vũ Minh Tranh Chấp",
        null, "0977500001", null, null, null,
      ],
      CASTS.ingestWebhook,
    );
    await rpcOn(
      db,
      "crm_record_outbound_message_v1",
      [
        actors.agentA.auth, actors.agentA.app, inChat.conversation_id, null, null, zaloChannelId,
        "OUTBOUND_AGENT", "TEXT", "Anh A xác nhận lịch nhé", "z_hf2_out_1",
        "{}", "SENT", null, nextIdem("disp_chat_a1"),
      ],
      CASTS.recordOutbound,
    );

    // 5a. Lookup validation, BOD PT403, 90-day cutoff, exact phone / exact 12-digit CCCD / care_cycle_id match
    for (const badQuery of ["09775", "09775000%", "09775*", "000000000000", "abc"]) {
      await expectRpcError(
        db,
        "crm_lookup_entries_for_dispute_v1",
        [actors.agentA.auth, actors.agentA.app, badQuery, null],
        CASTS.lookupDisputeEntries,
        "PT400",
      );
    }
    await expectRpcError(
      db,
      "crm_lookup_entries_for_dispute_v1",
      [actors.agentA.auth, actors.agentA.app, null, null],
      CASTS.lookupDisputeEntries,
      "PT400",
    );
    await expectRpcError(
      db,
      "crm_lookup_entries_for_dispute_v1",
      [actors.bod.auth, actors.bod.app, "0977500001", null],
      CASTS.lookupDisputeEntries,
      "PT403",
    );

    const lookupOld = await rpcOn(
      db,
      "crm_lookup_entries_for_dispute_v1",
      [actors.agentA.auth, actors.agentA.app, "0977500099", null],
      CASTS.lookupDisputeEntries,
    );
    assert.deepEqual(lookupOld.items, [], "entries older than 90 days must not be returned");

    const lookupByPhone = await rpcOn(
      db,
      "crm_lookup_entries_for_dispute_v1",
      [actors.agentA.auth, actors.agentA.app, "0977500001", null],
      CASTS.lookupDisputeEntries,
    );
    assert.equal(lookupByPhone.items.length, 1);
    assert.equal(lookupByPhone.items[0].entry_id, eDisp1.entryId);
    assert.equal(lookupByPhone.items[0].crm_conversion_status, "CONFIRMED");
    assert.equal(lookupByPhone.items[0].crm_owner_app_user_id, actors.agentB.app);
    assert.equal(lookupByPhone.items[0].has_open_dispute_by_me, false);

    const lookupByCccd = await rpcOn(
      db,
      "crm_lookup_entries_for_dispute_v1",
      [actors.agentA.auth, actors.agentA.app, "079200055001", null],
      CASTS.lookupDisputeEntries,
    );
    assert.equal(lookupByCccd.items.length, 1);
    assert.equal(lookupByCccd.items[0].entry_id, eDisp1.entryId);

    const lookupByCycle = await rpcOn(
      db,
      "crm_lookup_entries_for_dispute_v1",
      [actors.agentA.auth, actors.agentA.app, null, leadA1.care_cycle_id],
      CASTS.lookupDisputeEntries,
    );
    assert.equal(lookupByCycle.items.length, 1);
    assert.equal(lookupByCycle.items[0].entry_id, eDisp1.entryId);

    // 5b. Create dispute: validation, BOD PT403, evidence_snapshot, idempotent replay, duplicate OPEN PT409, manager/admin notifications
    await expectRpcError(
      db,
      "crm_create_attribution_dispute_v1",
      [actors.agentA.auth, actors.agentA.app, eDisp1.entryId, "quá ngắn", leadA1.care_cycle_id, nextIdem("short_r")],
      CASTS.createDispute,
      "PT400",
    );
    await expectRpcError(
      db,
      "crm_create_attribution_dispute_v1",
      [actors.bod.auth, actors.bod.app, eDisp1.entryId, "BoD không được tạo khiếu nại", null, nextIdem("bod_c")],
      CASTS.createDispute,
      "PT403",
    );
    // IDOR regression (#972/#976): non-manager cannot pass another agent's care_cycle_id to crm_create_attribution_dispute_v1
    for (const otherAgent of [actors.pmCrm, actors.agentB]) {
      await expectRpcError(
        db,
        "crm_create_attribution_dispute_v1",
        [
          otherAgent.auth, otherAgent.app, eDisp1.entryId,
          "Thử chèn care_cycle_id của NVTD khác để đọc evidence snapshot.",
          leadA1.care_cycle_id, nextIdem("idor_cycle"),
        ],
        CASTS.createDispute,
        "PT403",
        /CRM_FORBIDDEN/,
      );
    }

    // Before Agent A reaches Step 4, dispute is blocked with PT409 DISPUTE_REQUIRES_STEP4_HANDOFF
    await expectRpcError(
      db,
      "crm_create_attribution_dispute_v1",
      [
        actors.agentA.auth, actors.agentA.app, eDisp1.entryId,
        "Thử khiếu nại khi chưa bàn giao Bước 4.",
        leadA1.care_cycle_id, nextIdem("disp_pre_step4"),
      ],
      CASTS.createDispute,
      "PT409",
      /DISPUTE_REQUIRES_STEP4_HANDOFF/,
    );

    // Advance Agent A's cycle to Step 4 targeting PROJ_HF2_A -> dispute now succeeds
    await rpcOn(
      db,
      "crm_convert_tier1_by_cccd_v1",
      [
        actors.agentA.auth, actors.agentA.app, leadA1.care_cycle_id,
        "079200055001", "Vũ Minh Tranh Chấp", "1994-01-01", "MALE", "0977500001", "Bắc Ninh",
        "PROJ_HF2_A", "Agent A bàn giao Step 4 dự án A", nextIdem("disp_step4_a1"),
      ],
      CASTS.convertTier1Cccd,
    );

    const d1Idem = nextIdem("disp_create_1");
    const d1 = await rpcOn(
      db,
      "crm_create_attribution_dispute_v1",
      [
        actors.agentA.auth, actors.agentA.app, eDisp1.entryId,
        "Tôi đã gọi tư vấn và chat Zalo với ứng viên trước khi ứng viên vào dự án B.",
        leadA1.care_cycle_id, d1Idem,
      ],
      CASTS.createDispute,
    );
    assert.equal(d1.status, "OPEN");
    assert.equal(d1.version, 1);
    assert.equal(d1.replayed, false);
    assert.equal(d1.claimant_app_user_id, actors.agentA.app);
    assert.equal(d1.current_crm_owner_app_user_id, actors.agentB.app);
    assert.equal(d1.current_entry_recruiter_id, recAgentBId);
    assert.ok(d1.evidence_snapshot.captured_at);
    assert.equal(d1.evidence_snapshot.entry_summary.entry_id, eDisp1.entryId);
    assert.equal(d1.evidence_snapshot.cycle.care_cycle_id, leadA1.care_cycle_id);
    assert.ok(d1.evidence_snapshot.contact_attempts_count >= 1);
    assert.ok(d1.evidence_snapshot.appointments_count >= 1);
    assert.ok(d1.evidence_snapshot.chat_messages_count >= 2);

    // Idempotent replay
    const d1Replay = await rpcOn(
      db,
      "crm_create_attribution_dispute_v1",
      [
        actors.agentA.auth, actors.agentA.app, eDisp1.entryId,
        "Tôi đã gọi tư vấn và chat Zalo với ứng viên trước khi ứng viên vào dự án B.",
        leadA1.care_cycle_id, d1Idem,
      ],
      CASTS.createDispute,
    );
    assert.equal(d1Replay.replayed, true);
    assert.equal(d1Replay.dispute_id, d1.dispute_id);

    // Duplicate OPEN dispute rejected with PT409 DISPUTE_ALREADY_OPEN
    await expectRpcError(
      db,
      "crm_create_attribution_dispute_v1",
      [
        actors.agentA.auth, actors.agentA.app, eDisp1.entryId,
        "Gửi trùng khiếu nại lần hai khi vẫn đang OPEN.",
        leadA1.care_cycle_id, nextIdem("disp_dup_1"),
      ],
      CASTS.createDispute,
      "PT409",
      /DISPUTE_ALREADY_OPEN/,
    );

    // Active CRM_MANAGER & CRM_ADMIN received ATTRIBUTION_DISPUTE_OPENED -> /crm/management?tab=reconcile
    for (const mgrActor of [actors.manager, actors.crmAdmin]) {
      const mNotifs = await rpcOn(
        db,
        "crm_list_notifications_v1",
        [mgrActor.auth, mgrActor.app, 30],
        CASTS.listNotifications,
      );
      const openedNotif = mNotifs.items.find(
        (n) => n.dispute_id === d1.dispute_id && n.kind === "ATTRIBUTION_DISPUTE_OPENED",
      );
      assert.ok(openedNotif, `${mgrActor.displayName} must receive ATTRIBUTION_DISPUTE_OPENED`);
      assert.equal(openedNotif.deep_link_path, "/crm/management?tab=reconcile");
    }

    // 5c. List visibility: Manager sees all, Agent A (claimant) & Agent B (affected) see d1, unrelated pmCrm does NOT, BOD gets PT403
    const listMgr = await rpcOn(
      db,
      "crm_list_attribution_disputes_v1",
      [actors.manager.auth, actors.manager.app, "OPEN", 1, 20],
      CASTS.listDisputes,
    );
    assert.ok(listMgr.items.some((it) => it.dispute_id === d1.dispute_id));

    const listAgentA = await rpcOn(
      db,
      "crm_list_attribution_disputes_v1",
      [actors.agentA.auth, actors.agentA.app, "ALL", 1, 20],
      CASTS.listDisputes,
    );
    assert.ok(listAgentA.items.some((it) => it.dispute_id === d1.dispute_id));

    const listAgentB = await rpcOn(
      db,
      "crm_list_attribution_disputes_v1",
      [actors.agentB.auth, actors.agentB.app, "OPEN", 1, 20],
      CASTS.listDisputes,
    );
    assert.ok(listAgentB.items.some((it) => it.dispute_id === d1.dispute_id));

    const listUnrelated = await rpcOn(
      db,
      "crm_list_attribution_disputes_v1",
      [actors.pmCrm.auth, actors.pmCrm.app, "ALL", 1, 20],
      CASTS.listDisputes,
    );
    assert.equal(listUnrelated.items.some((it) => it.dispute_id === d1.dispute_id), false);

    await expectRpcError(
      db,
      "crm_list_attribution_disputes_v1",
      [actors.bod.auth, actors.bod.app, "ALL", 1, 20],
      CASTS.listDisputes,
      "PT403",
    );

    // IDOR regression (#976 / SEC-04): non-manager with zero nexus omitting p_care_cycle_id is rejected PT403 CRM_FORBIDDEN
    await expectRpcError(
      db,
      "crm_create_attribution_dispute_v1",
      [
        actors.pmCrm.auth, actors.pmCrm.app, eDisp1.entryId,
        "Kiểm tra không rò rỉ dữ liệu chăm sóc của NVTD khác khi để trống cycle.",
        null, nextIdem("idor_null_cycle"),
      ],
      CASTS.createDispute,
      "PT403",
      /CRM_FORBIDDEN/,
    );

    // 5d. Resolve RBAC, OCC PT409, APPROVE_CLAIMANT transfers crm_conversions & closes claimant cycle & leaves recruiter_id untouched & notifies both
    await expectRpcError(
      db,
      "crm_resolve_attribution_dispute_v1",
      [actors.agentA.auth, actors.agentA.app, d1.dispute_id, 1, "APPROVE_CLAIMANT", "Agent không được tự duyệt", nextIdem("res_ag")],
      CASTS.resolveDispute,
      "PT403",
    );
    await expectRpcError(
      db,
      "crm_resolve_attribution_dispute_v1",
      [actors.bod.auth, actors.bod.app, d1.dispute_id, 1, "REJECT", "BOD không được xử lý", nextIdem("res_bod")],
      CASTS.resolveDispute,
      "PT403",
    );
    await expectRpcError(
      db,
      "crm_resolve_attribution_dispute_v1",
      [actors.manager.auth, actors.manager.app, d1.dispute_id, 99, "APPROVE_CLAIMANT", "Sai version OCC", nextIdem("res_occ")],
      CASTS.resolveDispute,
      "PT409",
      /VERSION_CONFLICT/,
    );

    const resApproveIdem = nextIdem("res_app_1");
    const approved = await rpcOn(
      db,
      "crm_resolve_attribution_dispute_v1",
      [
        actors.manager.auth, actors.manager.app, d1.dispute_id, 1,
        "APPROVE_CLAIMANT", "Đủ bằng chứng gọi và chat Zalo từ Agent A", resApproveIdem,
      ],
      CASTS.resolveDispute,
    );
    assert.equal(approved.status, "APPROVED_FOR_CLAIMANT");
    assert.equal(approved.version, 2);
    assert.equal(approved.replayed, false);
    assert.equal(approved.claimant_app_user_id, actors.agentA.app);
    assert.equal(approved.previous_crm_owner_app_user_id, actors.agentB.app);
    assert.equal(approved.entry_recruiter_updated, true);
    assert.equal(approved.updated_recruiter_id, recAgentAId);

    // Idempotent replay of resolve
    const approvedReplay = await rpcOn(
      db,
      "crm_resolve_attribution_dispute_v1",
      [
        actors.manager.auth, actors.manager.app, d1.dispute_id, 1,
        "APPROVE_CLAIMANT", "Đủ bằng chứng gọi và chat Zalo từ Agent A", resApproveIdem,
      ],
      CASTS.resolveDispute,
    );
    assert.equal(approvedReplay.replayed, true);
    assert.equal(approvedReplay.status, "APPROVED_FOR_CLAIMANT");
    assert.equal(approvedReplay.entry_recruiter_updated, true);

    // Verify conversion transferred to claimant (CONFIRMED, TIER3_MANAGER_RECONCILED), direct_entries.recruiter_id auto-synced to recAgentAId + audit revision recorded, claimant cycle CLOSED/CONVERTED
    const { rows: confirmedConvs } = await db.query(
      `select conversion_id::text, marketing_owner_app_user_id::text, match_tier, status, care_cycle_id::text, match_confidence_note
         from public.crm_conversions
        where entry_id = $1::uuid and status = 'CONFIRMED'`,
      [eDisp1.entryId],
    );
    assert.equal(confirmedConvs.length, 1);
    assert.equal(confirmedConvs[0].marketing_owner_app_user_id, actors.agentA.app);
    assert.equal(confirmedConvs[0].match_tier, "TIER3_MANAGER_RECONCILED");
    assert.equal(confirmedConvs[0].care_cycle_id, leadA1.care_cycle_id);
    assert.equal(confirmedConvs[0].match_confidence_note, "Đã duyệt theo khiếu nại ghi công");

    const { rows: [disp1RecRow] } = await db.query(
      "select recruiter_id::text, provider_type, version from public.direct_entries where entry_id = $1::uuid",
      [eDisp1.entryId],
    );
    assert.equal(
      disp1RecRow.recruiter_id,
      recAgentAId,
      "APPROVE_CLAIMANT must auto-sync direct_entries.recruiter_id when claimant is an active HRP recruiter",
    );
    assert.equal(disp1RecRow.provider_type, "hrp");
    assert.ok(disp1RecRow.version >= 2);

    const { rows: disp1Audits } = await db.query(
      `select action, outcome, changed_fields
         from public.direct_entry_audit_events
        where resource_ref = $1 and action = 'entry_privileged_edit'`,
      [eDisp1.entryId],
    );
    assert.equal(disp1Audits.length, 1);
    assert.equal(disp1Audits[0].outcome, "APPLIED");
    assert.ok(disp1Audits[0].changed_fields.includes("recruiter_id"));

    // Verify crm_list_reconcile_queue_v1 returns worker_code, live candidate_recruiter_name & Vietnamese match note
    const recListConfirmed = await rpcOn(
      db,
      "crm_list_reconcile_queue_v1",
      [actors.manager.auth, actors.manager.app, "CONFIRMED", 1, 50],
      ["uuid", "uuid", "text", "integer", "integer"],
    );
    const recDisp1 = recListConfirmed.items.find((r) => r.entry_id === eDisp1.entryId);
    assert.ok(recDisp1, "confirmed dispute conversion appears in reconcile list");
    assert.ok(recDisp1.worker_code?.startsWith("NLD-"), `expected worker_code NLD-*, got ${recDisp1.worker_code}`);
    assert.equal(recDisp1.candidate_recruiter_name, "NVTD Agent A");
    assert.equal(recDisp1.match_confidence_note, "Đã duyệt theo khiếu nại ghi công");

    // Verify crm_list_attribution_disputes_v1 exposes live_entry_recruiter_name vs snapshot current_entry_recruiter_name
    const dispListAfter = await rpcOn(
      db,
      "crm_list_attribution_disputes_v1",
      [actors.manager.auth, actors.manager.app, "APPROVED_FOR_CLAIMANT", 1, 20],
      CASTS.listDisputes,
    );
    const d1ResolvedItem = dispListAfter.items.find((i) => i.dispute_id === d1.dispute_id);
    assert.ok(d1ResolvedItem);
    assert.equal(d1ResolvedItem.current_entry_recruiter_name, "NVTD Agent B");
    assert.equal(d1ResolvedItem.live_entry_recruiter_name, "NVTD Agent A");

    const { rows: [claimantCycleAfter] } = await db.query(
      "select queue_state, stage from public.crm_care_cycles where care_cycle_id = $1::uuid",
      [leadA1.care_cycle_id],
    );
    assert.equal(claimantCycleAfter.queue_state, "CLOSED");
    assert.equal(claimantCycleAfter.stage, "CONVERTED");

    // Verify BOTH claimant (agentA) and previous CRM owner (agentB) received ATTRIBUTION_DISPUTE_RESOLVED with contextual deep_link_path
    const expectedDisputeDeepLink = `/crm/leads?open_dispute=1&dispute_id=${d1.dispute_id}`;
    for (const actor of [actors.agentA, actors.agentB]) {
      const nList = await rpcOn(db, "crm_list_notifications_v1", [actor.auth, actor.app, 30], CASTS.listNotifications);
      const foundNotif = nList.items.find(
        (n) => n.dispute_id === d1.dispute_id && n.kind === "ATTRIBUTION_DISPUTE_RESOLVED",
      );
      assert.ok(
        foundNotif,
        `${actor.displayName} must receive ATTRIBUTION_DISPUTE_RESOLVED notification`,
      );
      assert.equal(foundNotif.deep_link_path, expectedDisputeDeepLink);
    }

    // Pure Marketing CRM agent WITHOUT an HRP recruiter link still gets CRM credit cleanly while leaving direct_entries.recruiter_id intact
    const mktPure = await seedUser("hf2.mktpure", "Chuyên viên MKT Thuần", { deptKey: "MARKETING" });
    await createCrmGroup("HF2_PURE_MKT_GRP", "CRM Pure MKT", "CRM_AGENT", [mktPure]);
    const wPure = await createWorkerProfile({ displayName: "Phạm MKT Thuần", phone: "0977888099", cccd: "079288855099" });
    const ePure = await createSubmittedEntry({
      projectId: "PROJ_HF2_B",
      displayName: "Phạm MKT Thuần",
      phone: "0977888099",
      cccd: wPure.cccd,
      workerId: wPure.workerId,
      firstWorkDate: todayVn,
      recruiterId: recAgentBId,
      intakeStatus: "CONFIRMED",
    });
    // SEC-04: Zero-nexus non-manager cannot file dispute against unrelated entry; with valid CRM nexus, succeeds
    await expectRpcError(
      db,
      "crm_create_attribution_dispute_v1",
      [mktPure.auth, mktPure.app, ePure.entryId, "Không có nexus CRM.", null, nextIdem("disp_pure_no_nexus")],
      CASTS.createDispute,
      "PT403",
    );
    const pureLead = await rpcOn(
      db,
      "crm_create_manual_lead_v1",
      [
        mktPure.auth, mktPure.app, "Phạm MKT Thuần", "0977888099", "MANUAL", null,
        "PROJ_HF2_B", parkId, provinceId, null, "MKT thuần tạo lead trước khi khiếu nại",
        null, null, true, false, nextIdem("lead_pure_nexus"),
      ],
      CASTS.createManual,
    );
    await expectRpcError(
      db,
      "crm_create_attribution_dispute_v1",
      [mktPure.auth, mktPure.app, ePure.entryId, "Chưa lên Bước 4 đã gửi khiếu nại.", null, nextIdem("disp_pure_step3")],
      CASTS.createDispute,
      "PT409",
      /DISPUTE_REQUIRES_STEP4_HANDOFF/,
    );
    await rpcOn(
      db,
      "crm_convert_tier1_by_cccd_v1",
      [
        mktPure.auth, mktPure.app, pureLead.care_cycle_id,
        wPure.cccd, "Phạm MKT Thuần", "1996-01-01", "MALE", "0977888099", "Bắc Ninh",
        "PROJ_HF2_B", "MKT thuần chốt Step 4", nextIdem("step4_pure_nexus"),
      ],
      CASTS.convertTier1Cccd,
    );
    const dPure = await rpcOn(
      db,
      "crm_create_attribution_dispute_v1",
      [mktPure.auth, mktPure.app, ePure.entryId, "MKT thuần chạy quảng cáo và tư vấn trực tiếp cho NLĐ này.", null, nextIdem("disp_pure")],
      CASTS.createDispute,
    );
    const approvedPure = await rpcOn(
      db,
      "crm_resolve_attribution_dispute_v1",
      [actors.manager.auth, actors.manager.app, dPure.dispute_id, 1, "APPROVE_CLAIMANT", "Duyệt công MKT thuần", nextIdem("res_pure")],
      CASTS.resolveDispute,
    );
    assert.equal(approvedPure.status, "APPROVED_FOR_CLAIMANT");
    assert.equal(approvedPure.entry_recruiter_updated, false);
    const { rows: [pureRecRow] } = await db.query(
      "select recruiter_id::text from public.direct_entries where entry_id = $1::uuid",
      [ePure.entryId],
    );
    assert.equal(pureRecRow.recruiter_id, recAgentBId);

    // REJECT path + notification to claimant + DISPUTE_NOT_OPEN guard
    const wDisp2 = await createWorkerProfile({ displayName: "Bùi Từ Chối Khiếu Nại", phone: "0977500002", cccd: "079200055002" });
    const eDisp2 = await createSubmittedEntry({
      projectId: "PROJ_HF2_B",
      displayName: "Bùi Từ Chối Khiếu Nại",
      phone: "0977500002",
      cccd: wDisp2.cccd,
      workerId: wDisp2.workerId,
      firstWorkDate: todayVn,
      recruiterId: recAgentBId,
      intakeStatus: "CONFIRMED",
    });
    const disp2Lead = await rpcOn(
      db,
      "crm_create_manual_lead_v1",
      [
        actors.agentA.auth, actors.agentA.app, "Bùi Từ Chối Khiếu Nại", "0977500002", "MANUAL", null,
        "PROJ_HF2_B", parkId, provinceId, null, "Agent A tạo hồ sơ liên hệ",
        null, null, true, false, nextIdem("lead_disp2_nexus"),
      ],
      CASTS.createManual,
    );
    await rpcOn(
      db,
      "crm_convert_tier1_by_cccd_v1",
      [
        actors.agentA.auth, actors.agentA.app, disp2Lead.care_cycle_id,
        wDisp2.cccd, "Bùi Từ Chối Khiếu Nại", "1995-01-01", "MALE", "0977500002", "Bắc Ninh",
        "PROJ_HF2_B", "Agent A bàn giao Step 4", nextIdem("step4_disp2_nexus"),
      ],
      CASTS.convertTier1Cccd,
    );
    const d2 = await rpcOn(
      db,
      "crm_create_attribution_dispute_v1",
      [actors.agentA.auth, actors.agentA.app, eDisp2.entryId, "Đề nghị xem xét lại công cho hồ sơ này.", null, nextIdem("disp_c2")],
      CASTS.createDispute,
    );
    const rejected2 = await rpcOn(
      db,
      "crm_resolve_attribution_dispute_v1",
      [actors.manager.auth, actors.manager.app, d2.dispute_id, 1, "REJECT", "Không có lịch sử chăm sóc từ Agent A", nextIdem("res_rej2")],
      CASTS.resolveDispute,
    );
    assert.equal(rejected2.status, "REJECTED");
    assert.equal(rejected2.version, 2);

    const agentANotifsAfterRej = await rpcOn(
      db,
      "crm_list_notifications_v1",
      [actors.agentA.auth, actors.agentA.app, 30],
      CASTS.listNotifications,
    );
    assert.ok(
      agentANotifsAfterRej.items.some(
        (n) => n.dispute_id === d2.dispute_id && n.kind === "ATTRIBUTION_DISPUTE_RESOLVED",
      ),
      "claimant must receive notification when dispute is REJECTED",
    );

    await expectRpcError(
      db,
      "crm_resolve_attribution_dispute_v1",
      [actors.manager.auth, actors.manager.app, d2.dispute_id, 2, "APPROVE_CLAIMANT", "Thử duyệt lại sau khi đã REJECT", nextIdem("res_reopen")],
      CASTS.resolveDispute,
      "PT409",
      /DISPUTE_NOT_OPEN/,
    );

    // 5e. Real PG18 multi-connection concurrency Race 1: APPROVE_CLAIMANT vs REJECT on same open dispute
    const wRace1 = await createWorkerProfile({ displayName: "Đặng Tranh Chấp Đồng Thời 1", phone: "0977500003", cccd: "079200055003" });
    const eRace1 = await createSubmittedEntry({
      projectId: "PROJ_HF2_B",
      displayName: "Đặng Tranh Chấp Đồng Thời 1",
      phone: "0977500003",
      cccd: wRace1.cccd,
      workerId: wRace1.workerId,
      firstWorkDate: todayVn,
      recruiterId: recAgentBId,
      intakeStatus: "CONFIRMED",
    });
    const race1Lead = await rpcOn(
      db,
      "crm_create_manual_lead_v1",
      [
        actors.agentA.auth, actors.agentA.app, "Đặng Tranh Chấp Đồng Thời 1", "0977500003", "MANUAL", null,
        "PROJ_HF2_B", parkId, provinceId, null, "Agent A tạo hồ sơ race1",
        null, null, true, false, nextIdem("lead_race1_nexus"),
      ],
      CASTS.createManual,
    );
    await rpcOn(
      db,
      "crm_convert_tier1_by_cccd_v1",
      [
        actors.agentA.auth, actors.agentA.app, race1Lead.care_cycle_id,
        wRace1.cccd, "Đặng Tranh Chấp Đồng Thời 1", "1995-01-01", "MALE", "0977500003", "Bắc Ninh",
        "PROJ_HF2_B", "Agent A chốt Step 4 race1", nextIdem("step4_race1_nexus"),
      ],
      CASTS.convertTier1Cccd,
    );
    const dRace1 = await rpcOn(
      db,
      "crm_create_attribution_dispute_v1",
      [actors.agentA.auth, actors.agentA.app, eRace1.entryId, "Tranh chấp đồng thời approve vs reject.", null, nextIdem("disp_r1")],
      CASTS.createDispute,
    );

    const conn1 = await connect(port, "postgres", "crm_hf2_race1");
    const conn2 = await connect(port, "postgres", "crm_hf2_race2");
    clients.push(conn1, conn2);

    const settledRace1 = await Promise.allSettled([
      rpcOn(
        conn1,
        "crm_resolve_attribution_dispute_v1",
        [actors.manager.auth, actors.manager.app, dRace1.dispute_id, 1, "APPROVE_CLAIMANT", "Race 1 Approve", nextIdem("r1_app")],
        CASTS.resolveDispute,
      ),
      rpcOn(
        conn2,
        "crm_resolve_attribution_dispute_v1",
        [actors.crmAdmin.auth, actors.crmAdmin.app, dRace1.dispute_id, 1, "REJECT", "Race 1 Reject", nextIdem("r1_rej")],
        CASTS.resolveDispute,
      ),
    ]);
    const r1Fulfilled = settledRace1.filter((r) => r.status === "fulfilled");
    const r1Rejected = settledRace1.filter((r) => r.status === "rejected");
    assert.equal(r1Fulfilled.length, 1, "exact 1 winner in concurrent APPROVE_CLAIMANT vs REJECT");
    assert.equal(r1Rejected.length, 1, "exact 1 loser in concurrent APPROVE_CLAIMANT vs REJECT");
    assert.notEqual(r1Rejected[0].reason?.code, "40P01", "zero deadlocks allowed");
    assert.equal(r1Rejected[0].reason?.code, "PT409", `expected PT409 for loser, got ${r1Rejected[0].reason?.code}: ${r1Rejected[0].reason?.message}`);

    const { rows: [dRace1Final] } = await db.query(
      "select status, version from public.crm_attribution_disputes where dispute_id = $1::uuid",
      [dRace1.dispute_id],
    );
    assert.equal(dRace1Final.status, r1Fulfilled[0].value.status);
    assert.equal(dRace1Final.version, 2);

    // 5f. Real PG18 multi-connection concurrency Race 2: crm_resolve_attribution_dispute_v1 vs crm_resolve_reconcile_conversion_v1
    //     Run 3 iterations to exercise both commit orders with 0 deadlocks (40P01), 0 23505, and exact 1 CONFIRMED conversion per entry.
    for (let iter = 1; iter <= 3; iter += 1) {
      const phoneIter = `097750010${iter}`;
      const cccdIter = `07920005510${iter}`;
      const leadRace = await rpcOn(
        db,
        "crm_create_manual_lead_v1",
        [
          actors.agentA.auth, actors.agentA.app, `Đua Đối Soát ${iter}`, phoneIter,
          "MANUAL", null, "PROJ_HF2_A", parkId, provinceId,
          null, "Tư vấn A cho race 2", 1995, "MALE", true, false, nextIdem(`r2_lead_${iter}`),
        ],
        CASTS.createManual,
      );
      await rpcOn(
        db,
        "crm_upsert_appointment_v1",
        [
          actors.agentA.auth, actors.agentA.app, leadRace.care_cycle_id, null, null,
          "INTERVIEW", "SCHEDULED", `${todayVn}T10:00:00+07:00`,
          "PROJ_HF2_A", parkId, null, "Hẹn PV A", nextIdem(`r2_appt_${iter}`),
        ],
        CASTS.upsertAppt,
      );
      const wRace2 = await createWorkerProfile({ displayName: `Đua Đối Soát ${iter}`, phone: phoneIter, cccd: cccdIter });
      await rpcOn(
        db,
        "crm_convert_tier1_by_cccd_v1",
        [
          actors.agentA.auth, actors.agentA.app, leadRace.care_cycle_id,
          cccdIter, `Đua Đối Soát ${iter}`, "1995-01-01", "MALE", phoneIter, "Bắc Ninh",
          "PROJ_HF2_A", `Agent A bàn giao Step 4 vòng ${iter}`, nextIdem(`r2_step4_${iter}`),
        ],
        CASTS.convertTier1Cccd,
      );
      const eRace2 = await createSubmittedEntry({
        projectId: "PROJ_HF2_B",
        displayName: `Đua Đối Soát ${iter}`,
        phone: phoneIter,
        cccd: wRace2.cccd,
        workerId: wRace2.workerId,
        firstWorkDate: todayVn,
        recruiterId: recAgentBId,
        intakeStatus: "CONFIRMED",
      });

      const { rows: [pendConv] } = await db.query(
        "select conversion_id::text, version, status from public.crm_conversions where care_cycle_id = $1::uuid",
        [leadRace.care_cycle_id],
      );
      assert.equal(pendConv.status, "PENDING_RECONCILE");

      const dRace2 = await rpcOn(
        db,
        "crm_create_attribution_dispute_v1",
        [
          actors.agentA.auth, actors.agentA.app, eRace2.entryId,
          `Khiếu nại đồng thời với đối soát chuyển đổi vòng ${iter}.`,
          leadRace.care_cycle_id, nextIdem(`r2_disp_${iter}`),
        ],
        CASTS.createDispute,
      );

      const settledRace2 = await Promise.allSettled([
        rpcOn(
          conn1,
          "crm_resolve_attribution_dispute_v1",
          [actors.manager.auth, actors.manager.app, dRace2.dispute_id, 1, "APPROVE_CLAIMANT", "Duyệt khiếu nại race 2", nextIdem(`r2_dres_${iter}`)],
          CASTS.resolveDispute,
        ),
        rpcOn(
          conn2,
          "crm_resolve_reconcile_conversion_v1",
          [actors.crmAdmin.auth, actors.crmAdmin.app, pendConv.conversion_id, pendConv.version, "APPROVE", "Duyệt đối soát race 2", eRace2.entryId, nextIdem(`r2_rres_${iter}`)],
          CASTS.resolveReconcile,
        ),
      ]);

      for (const r of settledRace2) {
        if (r.status === "rejected") {
          assert.notEqual(r.reason?.code, "40P01", `iter ${iter}: zero deadlocks allowed`);
          assert.notEqual(r.reason?.code, "23505", `iter ${iter}: zero unique violations allowed`);
          assert.equal(r.reason?.code, "PT409", `iter ${iter}: unexpected error ${r.reason?.code}: ${r.reason?.message}`);
        }
      }
      assert.ok(settledRace2.some((r) => r.status === "fulfilled"), `iter ${iter}: at least one transaction must commit`);

      // Final invariant: EXACTLY ONE CONFIRMED conversion for eRace2, owned by Agent A
      const { rows: finalConvs } = await db.query(
        "select conversion_id::text, marketing_owner_app_user_id::text, status from public.crm_conversions where entry_id = $1::uuid and status = 'CONFIRMED'",
        [eRace2.entryId],
      );
      assert.equal(finalConvs.length, 1, `iter ${iter}: exact 1 CONFIRMED conversion must exist`);
      assert.equal(finalConvs[0].marketing_owner_app_user_id, actors.agentA.app);
    }
  });

  it("6. (Hotfix #3) RECRUITER_OPERATIONS auto CRM_AGENT grant (X1 offboarding & X2 Web PM priority) + MANAGE-only lock on offboarding candidate RPCs", async () => {
    const work30Ago = await addDaysVn(todayVn, -30);
    const off20Ago = await addDaysVn(todayVn, -20);
    const off2Ago = await addDaysVn(todayVn, -2);

    // Policy X1 / X2 settings
    const { rows: [policy] } = await db.query(
      `select auto_assign_offboarding_to_recruiter,
              recruiter_offboarding_priority_days,
              auto_assign_web_lead_to_pm,
              web_lead_pm_priority_days
         from public.crm_policy_settings
        where policy_key = 'DEFAULT'`,
    );
    assert.equal(policy.auto_assign_offboarding_to_recruiter, true);
    assert.ok(policy.recruiter_offboarding_priority_days > 0);
    assert.equal(policy.auto_assign_web_lead_to_pm, true);
    assert.ok(policy.web_lead_pm_priority_days > 0);

    // Seed eligible OFF workers for MANAGE-only checks & manager/admin enqueue
    const wHf3Mgr = await createWorkerProfile({ displayName: "Off HF3 Manager Enqueue", phone: "0977600201", cccd: "079200060201" });
    const eHf3Mgr = await createSubmittedEntry({
      projectId: "PROJ_HF2_A",
      displayName: "Off HF3 Manager Enqueue",
      phone: "0977600201",
      cccd: wHf3Mgr.cccd,
      workerId: wHf3Mgr.workerId,
      firstWorkDate: work30Ago,
      recruiterId: recAgentAId,
      statusEvents: [
        { status: "ON", effectiveDate: work30Ago },
        { status: "OFF", effectiveDate: off20Ago, leaveReason: "Xin nghỉ cá nhân" },
      ],
      disableOffboardingAutoTrigger: true,
    });
    const wHf3Adm = await createWorkerProfile({ displayName: "Off HF3 Admin Enqueue", phone: "0977600202", cccd: "079200060202" });
    const eHf3Adm = await createSubmittedEntry({
      projectId: "PROJ_HF2_A",
      displayName: "Off HF3 Admin Enqueue",
      phone: "0977600202",
      cccd: wHf3Adm.cccd,
      workerId: wHf3Adm.workerId,
      firstWorkDate: work30Ago,
      recruiterId: recVendorId,
      providerType: "vendor",
      vendorId: "hf2_vnd",
      entryTeamId: sysVendorTeamId,
      statusEvents: [
        { status: "ON", effectiveDate: work30Ago },
        { status: "OFF", effectiveDate: off20Ago, leaveReason: "Hết dự án thời vụ" },
      ],
      disableOffboardingAutoTrigger: true,
    });

    async function assertAllFourOffboardingRpcsDenied(actor, label) {
      await expectRpcError(
        db,
        "crm_list_offboarding_candidates_v1",
        [actor.auth, actor.app, 14, 30, null, null, null, null, 1, 20],
        CASTS.listOffboardingV1,
        "PT403",
        /CRM_FORBIDDEN/,
      );
      await expectRpcError(
        db,
        "crm_list_offboarding_candidates_v2",
        [actor.auth, actor.app, 14, 30, null, null, null, null, 1, 20, null],
        CASTS.listOffboardingV2,
        "PT403",
        /CRM_FORBIDDEN/,
      );
      await expectRpcError(
        db,
        "crm_list_offboarding_candidates_v3",
        [actor.auth, actor.app, 14, 30, null, null, null, null, 1, 20, null, true],
        CASTS.listOffboardingV3,
        "PT403",
        /CRM_FORBIDDEN/,
      );
      await expectRpcError(
        db,
        "crm_enqueue_offboarding_candidates_v1",
        [actor.auth, actor.app, [eHf3Mgr.entryId], false, null, null, null, nextIdem(`hf3_deny_${label}`)],
        CASTS.enqueueOffboarding,
        "PT403",
        /CRM_FORBIDDEN/,
      );
    }

    // -----------------------------------------------------------------------
    // Test A — RECRUITER_OPERATIONS auto CRM_AGENT grant (NO custom CRM group)
    // -----------------------------------------------------------------------
    const { rows: [recOpsGroup] } = await db.query(
      `select g.group_id::text as group_id
         from public.authz_user_groups g
         join public.organization_departments d on d.department_id = g.department_id and d.is_active = true
        where g.code = 'RECRUITER_OPERATIONS'
          and g.active = true
          and g.team_id is null
          and g.is_system_admin = false`,
    );
    assert.ok(recOpsGroup?.group_id, "active RECRUITER_OPERATIONS system group must exist");

    const recruiterOps = await seedUser("hf3.recops", "NVTD Hệ Thống HF3", { deptKey: "RECRUITMENT" });
    const assignRecOpsIdem = nextUuid();
    await rpcOn(
      db,
      "direct_entry_authz_assign_group_member_admin",
      [
        OWNER.auth, OWNER.app, recruiterOps.app, recOpsGroup.group_id,
        1, "Assign ONLY RECRUITER_OPERATIONS", assignRecOpsIdem,
        sha256(`hf3:${recruiterOps.app}:${recOpsGroup.group_id}:${assignRecOpsIdem}`),
      ],
      CASTS.assignGroup,
    );

    // Prove recruiterOps belongs ONLY to RECRUITER_OPERATIONS (zero custom CRM groups)
    const { rows: recOpsMemberships } = await db.query(
      `select g.code
         from public.authz_user_group_members m
         join public.authz_user_groups g on g.group_id = m.group_id
        where m.app_user_id = $1::uuid and m.ended_at is null`,
      [recruiterOps.app],
    );
    assert.deepEqual(recOpsMemberships.map((r) => r.code), ["RECRUITER_OPERATIONS"]);

    // Actor access resolves automatically to CRM_AGENT
    const recOpsAccess = await rpcOn(
      db,
      "crm_resolve_actor_access",
      [recruiterOps.auth, recruiterOps.app],
      CASTS.resolveAccess,
    );
    assert.equal(recOpsAccess.can_access, true);
    assert.equal(recOpsAccess.can_operate_leads, true);
    assert.equal(recOpsAccess.can_manage_crm, false);
    assert.equal(recOpsAccess.can_admin_crm, false);
    assert.deepEqual(recOpsAccess.roles, ["CRM_AGENT"]);

    // Link recruiterOps as active HRP recruiter & verify automatic X1-day offboarding trigger priority assignment
    const recOpsRecruiterId = await seedHrpRecruiter("NVTD Hệ Thống HF3", recruiterOps);
    const wX1Off = await createWorkerProfile({ displayName: "Lao Động OFF NVTD HF3", phone: "0977600101", cccd: "079200060101" });
    await createSubmittedEntry({
      projectId: "PROJ_HF2_A",
      displayName: "Lao Động OFF NVTD HF3",
      phone: "0977600101",
      cccd: wX1Off.cccd,
      workerId: wX1Off.workerId,
      firstWorkDate: work30Ago,
      recruiterId: recOpsRecruiterId,
      statusEvents: [
        { status: "ON", effectiveDate: work30Ago },
        { status: "OFF", effectiveDate: off2Ago, leaveReason: "Xin nghỉ cá nhân" },
      ],
      disableOffboardingAutoTrigger: false,
    });
    const { rows: [x1Cycle] } = await db.query(
      `select c.queue_state,
              c.assigned_app_user_id::text as assigned_app_user_id,
              c.assignment_origin,
              c.priority_reclaim_due_at,
              extract(epoch from (c.priority_reclaim_due_at - c.assigned_at)) / 86400.0 as priority_days
         from public.crm_care_cycles c
         join public.crm_contacts ct on ct.contact_id = c.contact_id
        where ct.worker_id = $1::uuid`,
      [wX1Off.workerId],
    );
    assert.ok(x1Cycle, "OFF trigger must create care cycle for RECRUITER_OPERATIONS recruiter");
    assert.equal(x1Cycle.queue_state, "ASSIGNED");
    assert.equal(x1Cycle.assigned_app_user_id, recruiterOps.app);
    assert.equal(x1Cycle.assignment_origin, "PRIORITY_OFFBOARDING_RECRUITER");
    assert.ok(x1Cycle.priority_reclaim_due_at, "X1 priority_reclaim_due_at must be set");
    assert.ok(
      Math.abs(Number(x1Cycle.priority_days) - policy.recruiter_offboarding_priority_days) < 0.05,
      `expected X1=${policy.recruiter_offboarding_priority_days}d priority window, got ${x1Cycle.priority_days}`,
    );

    // Assign recruiterOps as sole active PM on PROJ_HF3_PM & verify automatic X2-day Web Quick-Apply priority assignment
    await db.query(
      "insert into public.direct_entry_projects (project_id, display_name, active) values ('PROJ_HF3_PM', 'Dự án PM NVTD HF3', true)",
    );
    await db.query(
      `insert into public.direct_entry_labor_types (labor_type_key, display_name, reporting_key, sort_order, active)
       values ('CHINH_THUC', 'Chính thức', 'chinh_thuc', 10, true)
       on conflict (labor_type_key) do update set active = true`,
    );
    await db.query(
      `insert into public.direct_entry_project_manager_assignments (project_id, manager_recruiter_id, valid_from, is_current)
       values ('PROJ_HF3_PM', $1::uuid, '2026-01-01', true)`,
      [recOpsRecruiterId],
    );
    const briefPayload = {
      project_id: "PROJ_HF3_PM",
      industrial_park_id: parkId,
      general: {
        customer_name: "Khách hàng PM NVTD HF3",
        investment_origin: "Nhật Bản",
        manufacturing_industry: "Điện tử",
        job_description: "Lắp ráp linh kiện điện tử",
        environment_types: ["CLEAN_ROOM"],
        work_postures: ["SITTING"],
        shift_pattern: "TWO_SHIFTS",
        shift_details: "Ca ngày 08h-20h / Ca đêm 20h-08h",
        manager_name: "NVTD Hệ Thống HF3",
        manager_phone: "0911222334",
        labor_type_keys: ["CHINH_THUC"],
        supply_schedule_text: "Đón cổng lúc 07h30",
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
    };
    const hf3Brief = await rpcOn(
      db,
      "recruitment_post_create",
      [recruiterOps.auth, recruiterOps.app, JSON.stringify(briefPayload), nextUuid()],
      CASTS.createPost,
    );
    const { rows: [hf3Alias] } = await db.query(
      "select alias_slug from public.recruitment_project_brief_slug_aliases where brief_id = $1::uuid and is_canonical = true",
      [hf3Brief.post.brief_id],
    );
    assert.ok(hf3Alias?.alias_slug, "published brief slug must exist");

    await rpcOn(
      db,
      "recruitment_post_public_portal_apply_v1",
      [hf3Alias.alias_slug, "Ứng Viên Web HF3", "0977600102", nextIdem("hf3_web_qa")],
      CASTS.publicApply,
    );
    const { rows: [x2Cycle] } = await db.query(
      `select c.queue_state,
              c.assigned_app_user_id::text as assigned_app_user_id,
              c.assignment_origin,
              c.priority_reclaim_due_at,
              extract(epoch from (c.priority_reclaim_due_at - c.assigned_at)) / 86400.0 as priority_days
         from public.crm_care_cycles c
         join public.crm_contact_phones cp on cp.contact_id = c.contact_id and cp.active = true
        where cp.phone_normalized = '0977600102'`,
    );
    assert.ok(x2Cycle, "Web Quick-Apply must create care cycle for RECRUITER_OPERATIONS PM");
    assert.equal(x2Cycle.queue_state, "ASSIGNED");
    assert.equal(x2Cycle.assigned_app_user_id, recruiterOps.app);
    assert.equal(x2Cycle.assignment_origin, "PRIORITY_WEB_PROJECT_PM");
    assert.ok(x2Cycle.priority_reclaim_due_at, "X2 priority_reclaim_due_at must be set");
    assert.ok(
      Math.abs(Number(x2Cycle.priority_days) - policy.web_lead_pm_priority_days) < 0.05,
      `expected X2=${policy.web_lead_pm_priority_days}d priority window, got ${x2Cycle.priority_days}`,
    );

    // RECRUITER_OPERATIONS recruiter fails closed (PT403 CRM_FORBIDDEN) on ALL FOUR offboarding candidate RPCs
    await assertAllFourOffboardingRpcsDenied(recruiterOps, "recops");

    // -----------------------------------------------------------------------
    // Test B — Dedicated MKT CRM_AGENT (NOT in RECRUITER_OPERATIONS) & CRM_BOD_VIEWER fail-closed
    // -----------------------------------------------------------------------
    const mktAgent = await seedUser("hf3.mktagent", "Chuyên viên MKT CRM HF3", { deptKey: "MARKETING" });
    await createCrmGroup("HF3_MKT_AGENT_GRP", "Nhóm MKT CRM HF3", "CRM_AGENT", [mktAgent]);
    const { rows: mktMemberships } = await db.query(
      `select g.code
         from public.authz_user_group_members m
         join public.authz_user_groups g on g.group_id = m.group_id
        where m.app_user_id = $1::uuid and m.ended_at is null`,
      [mktAgent.app],
    );
    assert.deepEqual(mktMemberships.map((r) => r.code), ["HF3_MKT_AGENT_GRP"]);

    await assertAllFourOffboardingRpcsDenied(mktAgent, "mkt");
    await assertAllFourOffboardingRpcsDenied(actors.bod, "bod");

    // -----------------------------------------------------------------------
    // Test C — CRM_MANAGER & CRM_ADMIN full access on all 4 offboarding RPCs
    // -----------------------------------------------------------------------
    for (const [label, actor] of [["manager", actors.manager], ["crmAdmin", actors.crmAdmin]]) {
      const rV1 = await rpcOn(
        db,
        "crm_list_offboarding_candidates_v1",
        [actor.auth, actor.app, 14, 30, null, null, null, null, 1, 50],
        CASTS.listOffboardingV1,
      );
      assert.ok(rV1.items.some((it) => it.entry_id === eHf3Mgr.entryId), `${label} v1 must list eligible worker`);

      const rV2 = await rpcOn(
        db,
        "crm_list_offboarding_candidates_v2",
        [actor.auth, actor.app, 14, 30, null, null, null, null, 1, 50, null],
        CASTS.listOffboardingV2,
      );
      assert.ok(rV2.items.some((it) => it.entry_id === eHf3Adm.entryId), `${label} v2 must list eligible worker`);

      const rV3 = await rpcOn(
        db,
        "crm_list_offboarding_candidates_v3",
        [actor.auth, actor.app, 14, 30, null, null, null, null, 1, 50, null, true],
        CASTS.listOffboardingV3,
      );
      assert.equal(rV3.applied_policy.only_with_phone, true);
      assert.ok(rV3.items.some((it) => it.entry_id === eHf3Mgr.entryId), `${label} v3 must list eligible worker`);
    }

    const mgrEnq = await rpcOn(
      db,
      "crm_enqueue_offboarding_candidates_v1",
      [actors.manager.auth, actors.manager.app, [eHf3Mgr.entryId], true, null, null, null, nextIdem("hf3_mgr_enq")],
      CASTS.enqueueOffboarding,
    );
    assert.equal(mgrEnq.enqueued_count, 1);
    assert.equal(mgrEnq.skipped_count, 0);
    assert.equal(mgrEnq.enqueued[0].queue_state, "ASSIGNED");
    assert.equal(mgrEnq.enqueued[0].assigned_app_user_id, actors.manager.app);

    const admEnq = await rpcOn(
      db,
      "crm_enqueue_offboarding_candidates_v1",
      [actors.crmAdmin.auth, actors.crmAdmin.app, [eHf3Adm.entryId], false, null, null, null, nextIdem("hf3_adm_enq")],
      CASTS.enqueueOffboarding,
    );
    assert.equal(admEnq.enqueued_count, 1);
    assert.equal(admEnq.skipped_count, 0);
    assert.equal(admEnq.enqueued[0].queue_state, "QUEUED");
    assert.equal(admEnq.enqueued[0].offboarding_origin_kind, "VENDOR");
  });

  it("7. (Unified Pool #322) Pillars 1-4: Historical Backfill & Trigger, Agent MINE-Only, Stop-Care Lifecycle & Filtered Weighted Dispatch", async () => {
    const work45Ago = await addDaysVn(todayVn, -45);
    const off25Ago = await addDaysVn(todayVn, -25);
    const off22Ago = await addDaysVn(todayVn, -22);
    const off20Ago = await addDaysVn(todayVn, -20);
    const off15Ago = await addDaysVn(todayVn, -15);
    const off10Ago = await addDaysVn(todayVn, -10);
    const off5Ago = await addDaysVn(todayVn, -5);
    const off2Ago = await addDaysVn(todayVn, -2);

    // =========================================================================
    // PILLAR 1: Idempotent Historical Backfill (pre-#322 -> #322) & Future OFF Trigger
    // =========================================================================
    const bfDbName = "unified_backfill_test";
    await db.query(`create database ${bfDbName}`);
    const bfDb = await connect(port, bfDbName, "crm_unified_backfill");
    clients.push(bfDb);
    await bfDb.query(
      "create schema if not exists auth;" +
        " create table if not exists auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}'::jsonb);" +
        " create table if not exists auth.sessions (id uuid primary key, user_id uuid not null, created_at timestamptz not null default now(), not_after timestamptz);",
    );

    const allMigFiles = (await readdir(MIGRATION_DIR)).filter((f) => f.endsWith(".sql")).sort();
    const preUnifiedFiles = allMigFiles.filter((f) => f < CRM_V1_UNIFIED_POOL_MIGRATION_NAME);
    assert.ok(allMigFiles.includes(CRM_V1_UNIFIED_POOL_MIGRATION_NAME));
    assert.ok(preUnifiedFiles.length >= 321);

    const preUnifiedDir = path.join(tmpDir, "pre-unified-migrations");
    await mkdir(preUnifiedDir, { recursive: true });
    for (const fileName of preUnifiedFiles) {
      await copyFile(path.join(MIGRATION_DIR, fileName), path.join(preUnifiedDir, fileName));
    }

    const bfDbUrl = `postgres://postgres@127.0.0.1:${port}/${bfDbName}`;
    const preUnifApply = await runMigrationApply({
      directory: preUnifiedDir,
      loadConfig: async () => ({ databaseUrl: bfDbUrl, projectRef: "unifbf", usesPooler: false }),
      createClient: (url) => new Client({ connectionString: url }),
      log: () => {},
      errorLog: (m) => console.error(m),
    });
    assert.equal(preUnifApply.appliedCount, preUnifiedFiles.length);

    // Seed owner, recruiter (RECRUITER_OPERATIONS -> CRM_AGENT), vendor, collaborator, projects in bfDb
    const bfOwnerAuth = nextUuid();
    const bfOwnerApp = nextUuid();
    await bfDb.query("insert into auth.users (id, email) values ($1::uuid, 'bf.owner@hrpartner.vn')", [bfOwnerAuth]);
    await bfDb.query(
      "insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version) values ($1::uuid, $2::uuid, 'BF Owner', true, true, 1)",
      [bfOwnerApp, bfOwnerAuth],
    );
    await bfDb.query(
      `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason)
       select g.group_id, $1::uuid, 'ADMIN_ASSIGNMENT', 'Seed BF owner'
         from public.authz_user_groups g where g.code = 'SYSTEM_ADMIN'`,
      [bfOwnerApp],
    );

    const bfRecAuth = nextUuid();
    const bfRecApp = nextUuid();
    await bfDb.query("insert into auth.users (id, email) values ($1::uuid, 'bf.rec@hrpartner.vn')", [bfRecAuth]);
    await bfDb.query(
      "insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version) values ($1::uuid, $2::uuid, 'NVTD Backfill', true, true, 1)",
      [bfRecApp, bfRecAuth],
    );
    await bfDb.query(
      `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason)
       select g.group_id, $1::uuid, 'ADMIN_ASSIGNMENT', 'Seed BF recops'
         from public.authz_user_groups g
         join public.organization_departments d on d.department_id = g.department_id and d.is_active = true
        where g.code = 'RECRUITER_OPERATIONS' and g.active = true and g.team_id is null
        limit 1`,
      [bfRecApp],
    );

    const bfTeamId = nextUuid();
    await bfDb.query("insert into public.teams (team_id, code, display_name, active) values ($1::uuid, 'BF_TEAM', 'Đội BF', true)", [bfTeamId]);
    const { rows: [bfSvt] } = await bfDb.query("select public.direct_entry_system_vendor_team_id()::text as team_id");
    await bfDb.query(
      `insert into public.direct_entry_projects (project_id, display_name, active)
       values ('PROJ_BF_A', 'Dự án BF A', true), ('PROJ_BF_B', 'Dự án BF B', true)`,
    );
    await bfDb.query("insert into public.vendors (vendor_id, display_name, active, version) values ('bf_vnd', 'NCC Backfill Alpha', true, 1)");
    await bfDb.query("insert into public.collaborators (collaborator_id, display_name, active, version) values ('bf_ctv', 'CTV Backfill Beta', true, 1)");

    const bfRecId = nextUuid();
    await bfDb.query("insert into public.recruiters (recruiter_id, display_name, active) values ($1::uuid, 'NVTD Backfill', true)", [bfRecId]);
    await bfDb.query("insert into public.recruiter_provider_memberships (recruiter_id, provider_type, valid_from, is_current) values ($1::uuid, 'hrp', '2020-01-01', true)", [bfRecId]);
    await bfDb.query("insert into public.recruiter_team_memberships (recruiter_id, team_id, valid_from, is_current) values ($1::uuid, $2::uuid, '2020-01-01', true)", [bfRecId, bfTeamId]);
    await bfDb.query("insert into public.direct_entry_app_user_recruiter_links (app_user_id, recruiter_id, verified, valid_from, is_current) values ($1::uuid, $2::uuid, true, '2020-01-01', true)", [bfRecApp, bfRecId]);

    const bfVendRecId = nextUuid();
    await bfDb.query("insert into public.recruiters (recruiter_id, display_name, active) values ($1::uuid, 'Vendor Rec BF', true)", [bfVendRecId]);
    await bfDb.query("insert into public.recruiter_provider_memberships (recruiter_id, provider_type, vendor_id, valid_from, is_current) values ($1::uuid, 'vendor', 'bf_vnd', '2020-01-01', true)", [bfVendRecId]);

    async function seedBfOffEntry({
      projectId, displayName, phone, cccd, providerType = "hrp", vendorId = null,
      collaboratorId = null, offDate, leaveReason, suppressTrigger = true,
    }) {
      const wRes = await rpcOn(
        bfDb,
        "worker_identity_create_profile_guarded",
        ["VERIFIED", displayName, cccd, "CCCD_12", "1995-05-10", "MALE", phone, "Bắc Ninh", null, null, null, bfOwnerApp, "INTAKE_CREATE", null, null],
        CASTS.createWorker,
      );
      const candId = nextUuid();
      const subId = nextUuid();
      const entryId = nextUuid();
      const empCode = `hrp-2026-${String(950000 + seq++).padStart(6, "0")}`;
      const details = {
        display_name: displayName,
        date_of_birth: { state: "unknown" },
        national_id: { state: "provided", value: cccd },
        address: { state: "unknown" },
        phone: phone ? { state: "provided", value: phone } : { state: "unknown" },
      };
      await bfDb.query("begin");
      try {
        await bfDb.query("insert into public.direct_entry_candidates (candidate_id) values ($1::uuid)", [candId]);
        await bfDb.query("insert into public.direct_entry_submissions (submission_id, created_by_user_id, state) values ($1::uuid, $2::uuid, 'DRAFT')", [subId, bfOwnerApp]);
        await bfDb.query(
          `insert into public.direct_entries (
             entry_id, submission_id, candidate_id, created_by_user_id, project_id,
             first_work_date, employee_code, worker_details, recruiter_id, team_id,
             provider_type, vendor_id, collaborator_id, labor_type, worker_id,
             intake_confirmation_status, intake_confirmed_at, transfer_activation_pending
           ) values (
             $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5,
             $6::date, $7, $8::jsonb, $9::uuid, $10::uuid,
             $11, $12, $13, 'TEMPORARY', $14::uuid,
             'CONFIRMED', now(), false
           )`,
          [
            entryId, subId, candId, bfOwnerApp, projectId,
            work45Ago, empCode, JSON.stringify(details),
            providerType === "vendor" ? bfVendRecId : bfRecId,
            providerType === "vendor" ? bfSvt.team_id : bfTeamId,
            providerType, vendorId, collaboratorId, wRes.worker_id,
          ],
        );
        await bfDb.query("update public.direct_entry_submissions set state = 'SUBMITTED', version = version + 1 where submission_id = $1::uuid", [subId]);
        if (suppressTrigger) {
          await bfDb.query("alter table public.direct_entry_employment_status_events disable trigger crm_direct_entry_employment_status_offboarding_trg");
        }
        try {
          const r1 = nextUuid();
          const r2 = nextUuid();
          await bfDb.query("insert into public.direct_entry_restricted_reasons (reason_id, actor_user_id, reason_text) values ($1::uuid, $2::uuid, 'BF ON'), ($3::uuid, $2::uuid, 'BF OFF')", [r1, bfOwnerApp, r2]);
          await bfDb.query(
            `insert into public.direct_entry_employment_status_events (entry_id, status, effective_date, leave_date, leave_reason_text, version, actor_user_id, reason_id)
             values ($1::uuid, 'ON', $2::date, null, null, 1, $3::uuid, $4::uuid),
                    ($1::uuid, 'OFF', $5::date, $5::date, $6, 2, $3::uuid, $7::uuid)`,
            [entryId, work45Ago, bfOwnerApp, r1, offDate, leaveReason, r2],
          );
        } finally {
          if (suppressTrigger) {
            await bfDb.query("alter table public.direct_entry_employment_status_events enable trigger crm_direct_entry_employment_status_offboarding_trg");
          }
        }
        await bfDb.query("commit");
      } catch (err) {
        await bfDb.query("rollback").catch(() => {});
        throw err;
      }
      return { entryId, workerId: wRes.worker_id };
    }

    // 5 pre-#322 historical OFF entries (HRP_DIRECT, HRP_CTV, VENDOR, no-phone, excluded keyword)
    const bfDirect = await seedBfOffEntry({
      projectId: "PROJ_BF_A", displayName: "Lịch Sử HRP Direct", phone: "0978100001", cccd: "079200071001",
      providerType: "hrp", offDate: off20Ago, leaveReason: "Về quê chăm sóc gia đình",
    });
    const bfCtv = await seedBfOffEntry({
      projectId: "PROJ_BF_A", displayName: "Lịch Sử HRP CTV", phone: "0978100002", cccd: "079200071002",
      providerType: "hrp", collaboratorId: "bf_ctv", offDate: off15Ago, leaveReason: "Chuyển ca làm việc",
    });
    const bfVendor = await seedBfOffEntry({
      projectId: "PROJ_BF_B", displayName: "Lịch Sử Vendor", phone: "0978100003", cccd: "079200071003",
      providerType: "vendor", vendorId: "bf_vnd", offDate: off25Ago, leaveReason: "Hết hợp đồng thời vụ",
    });
    const bfNoPhone = await seedBfOffEntry({
      projectId: "PROJ_BF_B", displayName: "Lịch Sử Không SĐT", phone: null, cccd: "079200071004",
      providerType: "hrp", offDate: off22Ago, leaveReason: "Chủ động nghỉ không có SĐT",
    });
    const bfExcluded = await seedBfOffEntry({
      projectId: "PROJ_BF_A", displayName: "Lịch Sử Sa Thải", phone: "0978100005", cccd: "079200071005",
      providerType: "hrp", offDate: off10Ago, leaveReason: "Sa thải do vi phạm kỷ luật",
    });

    const { rows: [preCount] } = await bfDb.query("select count(*)::int as n from public.crm_care_cycles");
    assert.equal(preCount.n, 0, "0 care cycles exist before applying migration #322");

    // Apply migration #322 onto populated pre-#322 DB
    const unifiedApply = await runMigrationApply({
      directory: MIGRATION_DIR,
      loadConfig: async () => ({ databaseUrl: bfDbUrl, projectRef: "unifbf", usesPooler: false }),
      createClient: (url) => new Client({ connectionString: url }),
      log: () => {},
      errorLog: (m) => console.error(m),
    });
    assert.equal(unifiedApply.appliedCount, allMigFiles.length - preUnifiedFiles.length);

    async function fetchBfCycleByWorker(workerId) {
      const { rows } = await bfDb.query(
        `select c.care_cycle_id::text, c.queue_state, c.stage, c.assigned_app_user_id::text,
                c.target_project_id, c.assignment_origin, c.priority_reclaim_due_at,
                c.offboarding_origin_kind, c.offboarding_partner_name,
                c.offboarding_last_project_id, c.offboarding_last_off_date::text as offboarding_last_off_date,
                c.offboarding_leave_reason, c.archived_to_stop_care, c.stop_care_reason_code,
                ct.do_not_contact
           from public.crm_care_cycles c
           join public.crm_contacts ct on ct.contact_id = c.contact_id
          where ct.worker_id = $1::uuid`,
        [workerId],
      );
      return rows;
    }

    // Verify 4 eligible historical OFF workers (HRP_DIRECT, HRP_CTV, VENDOR, no-phone) -> Kho Lead chung (NO 7-day priority!)
    for (const [label, item, expOrigin, expPartner, expProj, expDate, expReason] of [
      ["HRP_DIRECT", bfDirect, "HRP_DIRECT", null, "PROJ_BF_A", off20Ago, "Về quê chăm sóc gia đình"],
      ["HRP_CTV", bfCtv, "HRP_CTV", "CTV Backfill Beta", "PROJ_BF_A", off15Ago, "Chuyển ca làm việc"],
      ["VENDOR", bfVendor, "VENDOR", "NCC Backfill Alpha", "PROJ_BF_B", off25Ago, "Hết hợp đồng thời vụ"],
      ["NO_PHONE", bfNoPhone, "HRP_DIRECT", null, "PROJ_BF_B", off22Ago, "Chủ động nghỉ không có SĐT"],
    ]) {
      const rows = await fetchBfCycleByWorker(item.workerId);
      assert.equal(rows.length, 1, `${label}: backfill must create exact 1 cycle`);
      const c = rows[0];
      assert.equal(c.queue_state, "QUEUED", `${label}: backfilled cycle must be QUEUED`);
      assert.equal(c.stage, "NEW", `${label}: backfilled cycle must be NEW`);
      assert.equal(c.assigned_app_user_id, null, `${label}: historical backfill must NOT priority-assign`);
      assert.equal(c.priority_reclaim_due_at, null, `${label}: historical backfill must have NO 7-day priority`);
      assert.equal(c.target_project_id, null, `${label}: target_project_id must stay NULL`);
      assert.equal(c.archived_to_stop_care, false);
      assert.equal(c.do_not_contact, false);
      assert.equal(c.offboarding_origin_kind, expOrigin);
      assert.equal(c.offboarding_partner_name, expPartner);
      assert.equal(c.offboarding_last_project_id, expProj);
      assert.equal(c.offboarding_last_off_date, expDate);
      assert.equal(c.offboarding_leave_reason, expReason);
    }

    // Verify excluded-keyword historical OFF worker -> directly in Kho Ngừng chăm sóc
    const exclRows = await fetchBfCycleByWorker(bfExcluded.workerId);
    assert.equal(exclRows.length, 1);
    assert.equal(exclRows[0].queue_state, "CLOSED");
    assert.equal(exclRows[0].stage, "CLOSED_NO_CONVERT");
    assert.equal(exclRows[0].archived_to_stop_care, true);
    assert.equal(exclRows[0].stop_care_reason_code, "DISCIPLINARY_OR_INELIGIBLE");
    assert.equal(exclRows[0].do_not_contact, true);
    assert.equal(exclRows[0].assigned_app_user_id, null);
    assert.equal(exclRows[0].offboarding_last_project_id, "PROJ_BF_A");
    assert.equal(exclRows[0].offboarding_leave_reason, "Sa thải do vi phạm kỷ luật");

    // Verify idempotency: re-running migration #322's DO $backfill$ block inserts 0 extra rows
    const mig322Sql = await readFile(path.join(MIGRATION_DIR, CRM_V1_UNIFIED_POOL_MIGRATION_NAME), "utf8");
    const backfillMatch = mig322Sql.match(/do \$backfill\$[\s\S]*?\$backfill\$;/);
    assert.ok(backfillMatch, "extract DO $backfill$ block from migration #322");
    await bfDb.query("begin");
    await bfDb.query(backfillMatch[0]);
    await bfDb.query("commit");
    const { rows: [afterRerunCnt] } = await bfDb.query("select count(*)::int as n from public.crm_care_cycles");
    assert.equal(afterRerunCnt.n, 5, "backfill re-run must be 100% idempotent (still 5 rows)");

    // Verify future OFF trigger on bfDb: HRP_DIRECT/HRP_CTV -> X1 priority, VENDOR -> Kho Lead chung, excluded -> Kho Ngừng chăm sóc
    const futDirect = await seedBfOffEntry({
      projectId: "PROJ_BF_A", displayName: "Tương Lai HRP Direct", phone: "0978100101", cccd: "079200071101",
      providerType: "hrp", offDate: off2Ago, leaveReason: "Xin nghỉ cá nhân", suppressTrigger: false,
    });
    const futCtv = await seedBfOffEntry({
      projectId: "PROJ_BF_A", displayName: "Tương Lai HRP CTV", phone: "0978100102", cccd: "079200071102",
      providerType: "hrp", collaboratorId: "bf_ctv", offDate: off2Ago, leaveReason: "Về quê", suppressTrigger: false,
    });
    const futVendor = await seedBfOffEntry({
      projectId: "PROJ_BF_B", displayName: "Tương Lai Vendor", phone: "0978100103", cccd: "079200071103",
      providerType: "vendor", vendorId: "bf_vnd", offDate: off2Ago, leaveReason: "Hết thời vụ", suppressTrigger: false,
    });
    const futExcluded = await seedBfOffEntry({
      projectId: "PROJ_BF_A", displayName: "Tương Lai Sa Thải", phone: "0978100104", cccd: "079200071104",
      providerType: "hrp", offDate: off2Ago, leaveReason: "Sa thải do vi phạm kỷ luật", suppressTrigger: false,
    });

    const [fdRow] = await fetchBfCycleByWorker(futDirect.workerId);
    assert.equal(fdRow.queue_state, "ASSIGNED");
    assert.equal(fdRow.assigned_app_user_id, bfRecApp);
    assert.equal(fdRow.assignment_origin, "PRIORITY_OFFBOARDING_RECRUITER");
    assert.ok(fdRow.priority_reclaim_due_at, "future HRP_DIRECT OFF preserves X1 priority");
    assert.equal(fdRow.offboarding_last_project_id, "PROJ_BF_A");
    assert.equal(fdRow.offboarding_leave_reason, "Xin nghỉ cá nhân");

    const [fcRow] = await fetchBfCycleByWorker(futCtv.workerId);
    assert.equal(fcRow.queue_state, "ASSIGNED");
    assert.equal(fcRow.assigned_app_user_id, bfRecApp);
    assert.equal(fcRow.assignment_origin, "PRIORITY_OFFBOARDING_RECRUITER");
    assert.ok(fcRow.priority_reclaim_due_at, "future HRP_CTV OFF preserves X1 priority");
    assert.equal(fcRow.offboarding_origin_kind, "HRP_CTV");
    assert.equal(fcRow.offboarding_partner_name, "CTV Backfill Beta");

    const [fvRow] = await fetchBfCycleByWorker(futVendor.workerId);
    assert.equal(fvRow.queue_state, "QUEUED");
    assert.equal(fvRow.assigned_app_user_id, null);
    assert.equal(fvRow.priority_reclaim_due_at, null);
    assert.equal(fvRow.offboarding_origin_kind, "VENDOR");
    assert.equal(fvRow.offboarding_partner_name, "NCC Backfill Alpha");

    // Default excluded_leave_reason_keywords is now empty [] (Migration #396):
    // future OFF workers are no longer auto-excluded by leave-reason keywords and route to original recruiter X1 priority.
    const [feRow] = await fetchBfCycleByWorker(futExcluded.workerId);
    assert.equal(feRow.queue_state, "ASSIGNED");
    assert.equal(feRow.assigned_app_user_id, bfRecApp);
    assert.equal(feRow.assignment_origin, "PRIORITY_OFFBOARDING_RECRUITER");
    assert.equal(feRow.archived_to_stop_care, false);
    assert.equal(feRow.do_not_contact, false);

    // =========================================================================
    // PILLAR 2: Agent MINE-Only Across Leads + Inbox (NVTD RECRUITER_OPERATIONS & MKT CRM_AGENT)
    // =========================================================================
    const { rows: [recOpsGrp] } = await db.query(
      `select g.group_id::text as group_id
         from public.authz_user_groups g
         join public.organization_departments d on d.department_id = g.department_id and d.is_active = true
        where g.code = 'RECRUITER_OPERATIONS' and g.active = true and g.team_id is null and g.is_system_admin = false
        limit 1`,
    );
    assert.ok(recOpsGrp?.group_id);
    const nvtdAgent = await seedUser("unif.nvtd", "NVTD Unified P2", { deptKey: "RECRUITMENT" });
    await assignUserToGroup(nvtdAgent, recOpsGrp.group_id);
    const mktAgent = await seedUser("unif.mkt", "MKT Unified P2", { deptKey: "MARKETING" });
    await createCrmGroup("UNIF_MKT_AGENT_GRP", "Nhóm MKT Unified P2", "CRM_AGENT", [mktAgent]);

    // Seed QUEUED non-Vendor lead + conversation, Agent B's assigned lead + conversation, and 2 QUEUED Vendor cycles to assign
    const queuedGen = await rpcOn(
      db,
      "crm_create_manual_lead_v1",
      [
        actors.manager.auth, actors.manager.app, "Khách Kho Chung P2", "0978200001",
        "FACEBOOK", null, "PROJ_HF2_A", parkId, provinceId, null, "Lead kho chung P2", 1996, "MALE", false, false, nextIdem("unif_qgen"),
      ],
      CASTS.createManual,
    );
    assert.equal(queuedGen.queue_state, "QUEUED");
    const queuedConv = await rpcOn(
      db,
      "crm_ingest_webhook_event_v1",
      [
        "ZALO_OA", ZALO_EXT_ID, "zuser_unif_q_1", "INBOUND_CUSTOMER", "TEXT", "z_unif_q_1",
        "Em hỏi việc ạ, SĐT 0978200001", "{}", "Khách Kho Chung P2", null, null, null, null, null,
      ],
      CASTS.ingestWebhook,
    );

    const otherAgentLead = await rpcOn(
      db,
      "crm_create_manual_lead_v1",
      [
        actors.agentB.auth, actors.agentB.app, "Khách Của Agent B P2", "0978200002",
        "MANUAL", null, "PROJ_HF2_A", parkId, provinceId, null, "Lead riêng của Agent B", 1997, "FEMALE", true, false, nextIdem("unif_agb"),
      ],
      CASTS.createManual,
    );
    const otherAgentConv = await rpcOn(
      db,
      "crm_ingest_webhook_event_v1",
      [
        "ZALO_OA", ZALO_EXT_ID, "zuser_unif_agb_1", "INBOUND_CUSTOMER", "TEXT", "z_unif_agb_1",
        "Em nhắn cho Agent B, SĐT 0978200002", "{}", "Khách Của Agent B P2", null, "0978200002", null, null, null,
      ],
      CASTS.ingestWebhook,
    );

    // Seed 2 Vendor OFF cycles (trigger -> QUEUED) and assign 1 to nvtdAgent and 1 to mktAgent
    const vendAssignedIds = {};
    for (const [key, phone, cccd, targetActor] of [
      ["nvtd", "0978200011", "079200072011", nvtdAgent],
      ["mkt", "0978200012", "079200072012", mktAgent],
    ]) {
      const wV = await createWorkerProfile({ displayName: `Vendor Giao ${key}`, phone, cccd });
      // Use PROJ_HF2_B (0 PMs) so Migration #351 Vendor->PM auto-assign leaves cycle QUEUED for explicit ASSIGN
      await createSubmittedEntry({
        projectId: "PROJ_HF2_B", displayName: `Vendor Giao ${key}`, phone, cccd, workerId: wV.workerId,
        firstWorkDate: work45Ago, recruiterId: recVendorId, providerType: "vendor", vendorId: "hf2_vnd",
        entryTeamId: sysVendorTeamId,
        statusEvents: [
          { status: "ON", effectiveDate: work45Ago },
          { status: "OFF", effectiveDate: off2Ago, leaveReason: "Hết thời vụ" },
        ],
      });
      const { rows: [vc] } = await db.query(
        `select c.care_cycle_id::text from public.crm_care_cycles c
           join public.crm_contacts ct on ct.contact_id = c.contact_id
          where ct.worker_id = $1::uuid`,
        [wV.workerId],
      );
      assert.ok(vc?.care_cycle_id);
      await rpcOn(
        db,
        "crm_assign_or_claim_cycles_v3",
        [
          actors.manager.auth, actors.manager.app, "ASSIGN", [vc.care_cycle_id], targetActor.app,
          null, `Giao Vendor cho ${key}`, nextIdem(`unif_asg_v_${key}`),
          "ALL", null, null, null, null, null, true, null,
        ],
        CASTS.assignClaimV3,
      );
      vendAssignedIds[key] = vc.care_cycle_id;
    }

    for (const [label, ag, ownVendCycleId] of [
      ["nvtdAgent", nvtdAgent, vendAssignedIds.nvtd],
      ["mktAgent", mktAgent, vendAssignedIds.mkt],
    ]) {
      const acc = await rpcOn(db, "crm_resolve_actor_access", [ag.auth, ag.app], CASTS.resolveAccess);
      assert.equal(acc.can_operate_leads, true);
      assert.equal(acc.can_manage_crm, false);
      assert.equal(acc.can_self_claim_queue, false, `${label}: can_self_claim_queue must be false`);

      // COMMON_POOL & STOP_CARE views -> PT403 CRM_FORBIDDEN
      for (const forbiddenView of ["COMMON_POOL", "STOP_CARE"]) {
        await expectRpcError(
          db,
          "crm_list_care_cycles_v4",
          [
            ag.auth, ag.app, null, null, null, null, null, null, null, null,
            false, false, false, 1, 50, null, null, "ALL", forbiddenView,
            null, null, null, false, null,
          ],
          CASTS.listCyclesV4,
          "PT403",
          /CRM_FORBIDDEN/,
        );
      }

      // MINE / null view -> ONLY own assigned non-archived rows, pool_counts all 0, Vendor partner redacted
      const mineList = await rpcOn(
        db,
        "crm_list_care_cycles_v4",
        [
          ag.auth, ag.app, null, null, null, null, null, null, null, null,
          false, false, false, 1, 100, null, null, "ALL", "MINE",
          null, null, null, false, null,
        ],
        CASTS.listCyclesV4,
      );
      assert.deepEqual(mineList.pool_counts, {
        common_pool_queued: 0,
        general_queued: 0,
        vendor_offboarding_queued: 0,
        assigned_active: 0,
        stop_care_proposed_count: 0,
        stop_care_archived: 0,
      });
      assert.ok(mineList.items.every((it) => it.queue_state === "ASSIGNED" && it.assigned_app_user_id === ag.app && !it.archived_to_stop_care));
      assert.equal(mineList.items.some((it) => it.care_cycle_id === queuedGen.care_cycle_id), false);
      assert.equal(mineList.items.some((it) => it.care_cycle_id === otherAgentLead.care_cycle_id), false);
      const ownVendRow = mineList.items.find((it) => it.care_cycle_id === ownVendCycleId);
      assert.ok(ownVendRow, `${label}: own assigned Vendor cycle visible in MINE`);
      assert.equal(ownVendRow.offboarding_origin_kind, null, `${label}: Vendor origin redacted`);
      assert.equal(ownVendRow.offboarding_partner_name, null, `${label}: Vendor partner name redacted`);

      // Detail: PT403 on QUEUED & other agent's cycle; own assigned Vendor cycle redacted
      await expectRpcError(db, "crm_get_care_cycle_detail_v1", [ag.auth, ag.app, queuedGen.care_cycle_id], CASTS.cycleDetail, "PT403", /CRM_FORBIDDEN/);
      await expectRpcError(db, "crm_get_care_cycle_detail_v1", [ag.auth, ag.app, otherAgentLead.care_cycle_id], CASTS.cycleDetail, "PT403", /CRM_FORBIDDEN/);
      const ownDetail = await rpcOn(db, "crm_get_care_cycle_detail_v1", [ag.auth, ag.app, ownVendCycleId], CASTS.cycleDetail);
      assert.equal(ownDetail.cycle.offboarding_origin_kind, null);
      assert.equal(ownDetail.cycle.offboarding_partner_name, null);

      // Inbox MINE-only: CLAIMABLE_QUEUE empty + PT403 on QUEUED & other agent's thread
      const inbQueue = await rpcOn(
        db,
        "crm_list_conversations_v1",
        [ag.auth, ag.app, "CLAIMABLE_QUEUE", null, null, false, null, 1, 50],
        CASTS.listConvs,
      );
      assert.deepEqual(inbQueue.items, []);
      assert.equal(inbQueue.bucket_counts.claimable_queue, 0);
      await expectRpcError(db, "crm_get_conversation_thread_v1", [ag.auth, ag.app, queuedConv.conversation_id, null, null, 60], CASTS.getThread, "PT403", /CRM_FORBIDDEN/);
      await expectRpcError(db, "crm_get_conversation_thread_v1", [ag.auth, ag.app, otherAgentConv.conversation_id, null, null, 60], CASTS.getThread, "PT403", /CRM_FORBIDDEN/);

      // CLAIM blocked PT403 on BOTH v3 cycles & conversations
      await expectRpcError(
        db,
        "crm_assign_or_claim_cycles_v3",
        [ag.auth, ag.app, "CLAIM", [queuedGen.care_cycle_id], null, 1, null, nextIdem(`unif_clm_c_${label}`), "ALL", null, null, null, null, null, true, null],
        CASTS.assignClaimV3,
        "PT403",
        /CRM_FORBIDDEN/,
      );
      await expectRpcError(
        db,
        "crm_assign_or_claim_conversation_v1",
        [ag.auth, ag.app, "CLAIM", queuedConv.conversation_id, null, null, nextIdem(`unif_clm_i_${label}`)],
        CASTS.assignConv,
        "PT403",
        /CRM_FORBIDDEN/,
      );

      // Vendor partner name search oracle blocked for non-manager even on own assigned Vendor cycle
      const vendorOracleSearch = await rpcOn(
        db,
        "crm_list_care_cycles_v4",
        [
          ag.auth, ag.app, null, null, null, null, null, null, null, "NCC Hotfix 2",
          false, false, false, 1, 50, null, null, "ALL", "MINE",
          null, null, null, false, null,
        ],
        CASTS.listCyclesV4,
      );
      assert.equal(vendorOracleSearch.items.length, 0, `${label}: searching Vendor partner name must return 0 rows`);
    }

    // Contrast: Manager searching 'NCC Hotfix 2' finds assigned Vendor cycles
    const mgrVendorSearch = await rpcOn(
      db,
      "crm_list_care_cycles_v4",
      [
        actors.manager.auth, actors.manager.app, null, null, null, null, null, null, null, "NCC Hotfix 2",
        false, false, false, 1, 50, null, null, "ALL", "ASSIGNED",
        null, null, null, false, null,
      ],
      CASTS.listCyclesV4,
    );
    assert.ok(mgrVendorSearch.items.some((it) => it.care_cycle_id === vendAssignedIds.mkt));

    // =========================================================================
    // PILLAR 3: Kho Ngừng chăm sóc Lifecycle & Agent Restrictions
    // =========================================================================
    const cStopAssigned = await rpcOn(
      db,
      "crm_create_manual_lead_v1",
      [
        mktAgent.auth, mktAgent.app, "Ứng Viên Stop Care Assigned", "0978300001",
        "MANUAL", null, "PROJ_HF2_A", parkId, provinceId, null, "Test stop care lifecycle", 1995, "MALE", true, false, nextIdem("unif_sca"),
      ],
      CASTS.createManual,
    );
    const cStopQueued = await rpcOn(
      db,
      "crm_create_manual_lead_v1",
      [
        actors.manager.auth, actors.manager.app, "Ứng Viên Stop Care Queued", "0978300002",
        "MANUAL", null, "PROJ_HF2_A", parkId, provinceId, null, "Test stop care queued", 1995, "FEMALE", false, false, nextIdem("unif_scq"),
      ],
      CASTS.createManual,
    );

    // Agent restricted from direct CLOSED_NO_CONVERT / mark_do_not_contact and from manager stop-care actions
    await expectRpcError(
      db,
      "crm_record_contact_attempt_v1",
      [mktAgent.auth, mktAgent.app, cStopAssigned.care_cycle_id, 1, "CALL", "OUTBOUND", "CONNECTED_NOT_INTERESTED", true, "Đóng trực tiếp", null, "CLOSED_NO_CONVERT", "OTHER", null, false, null, nextIdem("sc_ag_close")],
      CASTS.recordAttempt,
      "PT403",
      /CRM_FORBIDDEN/,
    );
    await expectRpcError(
      db,
      "crm_record_contact_attempt_v1",
      [mktAgent.auth, mktAgent.app, cStopAssigned.care_cycle_id, 1, "CALL", "OUTBOUND", "CONNECTED_DO_NOT_CONTACT", true, "DNC trực tiếp", null, null, null, null, true, "DNC", nextIdem("sc_ag_dnc")],
      CASTS.recordAttempt,
      "PT403",
      /CRM_FORBIDDEN/,
    );
    for (const mgrAction of ["MOVE_TO_STOP_CARE", "REJECT_STOP_CARE_PROPOSAL", "RESTORE_TO_POOL"]) {
      await expectRpcError(
        db,
        "crm_manage_stop_care_v1",
        [mktAgent.auth, mktAgent.app, mgrAction, [cStopAssigned.care_cycle_id], "OTHER", "Thử trái quyền", nextIdem(`sc_ag_${mgrAction}`)],
        CASTS.manageStopCare,
        "PT403",
        /CRM_FORBIDDEN/,
      );
    }

    // Stop-Care IDOR & BOD 0-PII checks:
    // (a) Agent cannot PROPOSE/CANCEL on another agent's cycle or a QUEUED cycle -> PT403 CRM_FORBIDDEN
    for (const targetCycleId of [otherAgentLead.care_cycle_id, cStopQueued.care_cycle_id]) {
      for (const agAction of ["PROPOSE_STOP_CARE", "CANCEL_STOP_CARE_PROPOSAL"]) {
        await expectRpcError(
          db,
          "crm_manage_stop_care_v1",
          [mktAgent.auth, mktAgent.app, agAction, [targetCycleId], "OTHER", "IDOR probe", nextIdem(`sc_idor_${agAction}`)],
          CASTS.manageStopCare,
          "PT403",
          /CRM_FORBIDDEN/,
        );
      }
    }
    // (b) CRM_BOD_VIEWER denied PT403 on crm_manage_stop_care_v1
    for (const bodAction of ["PROPOSE_STOP_CARE", "MOVE_TO_STOP_CARE"]) {
      await expectRpcError(
        db,
        "crm_manage_stop_care_v1",
        [actors.bod.auth, actors.bod.app, bodAction, [cStopAssigned.care_cycle_id], "OTHER", "BOD probe", nextIdem(`sc_bod_${bodAction}`)],
        CASTS.manageStopCare,
        "PT403",
        /CRM_FORBIDDEN/,
      );
    }

    // Agent PROPOSE_STOP_CARE + idempotency replay (replayed: true) + conflict (PT409 IDEMPOTENCY_CONFLICT) + CANCEL_STOP_CARE_PROPOSAL
    const prop1Key = nextIdem("sc_prop1");
    const prop1 = await rpcOn(
      db,
      "crm_manage_stop_care_v1",
      [mktAgent.auth, mktAgent.app, "PROPOSE_STOP_CARE", [cStopAssigned.care_cycle_id], "UNREACHABLE_OR_WRONG_NUMBER", "Gọi 5 lần thuê bao", prop1Key],
      CASTS.manageStopCare,
    );
    assert.equal(prop1.replayed, false);
    assert.equal(prop1.processed_count, 1);
    assert.deepEqual(prop1.processed_cycle_ids, [cStopAssigned.care_cycle_id]);

    const prop1Replay = await rpcOn(
      db,
      "crm_manage_stop_care_v1",
      [mktAgent.auth, mktAgent.app, "PROPOSE_STOP_CARE", [cStopAssigned.care_cycle_id], "UNREACHABLE_OR_WRONG_NUMBER", "Gọi 5 lần thuê bao", prop1Key],
      CASTS.manageStopCare,
    );
    assert.equal(prop1Replay.replayed, true);
    assert.equal(prop1Replay.processed_count, 1);
    assert.deepEqual(prop1Replay.processed_cycle_ids, [cStopAssigned.care_cycle_id]);

    await expectRpcError(
      db,
      "crm_manage_stop_care_v1",
      [mktAgent.auth, mktAgent.app, "PROPOSE_STOP_CARE", [cStopAssigned.care_cycle_id], "OTHER", "Khác nội dung cùng key", prop1Key],
      CASTS.manageStopCare,
      "PT409",
      /IDEMPOTENCY_CONFLICT/,
    );

    const cancel1 = await rpcOn(
      db,
      "crm_manage_stop_care_v1",
      [mktAgent.auth, mktAgent.app, "CANCEL_STOP_CARE_PROPOSAL", [cStopAssigned.care_cycle_id], null, "Khách gọi lại", nextIdem("sc_cancel1")],
      CASTS.manageStopCare,
    );
    assert.equal(cancel1.processed_count, 1);

    // Stale Stop-Care proposal cleanup across REASSIGN, RELEASE_TO_QUEUE, and crm_reclaim_expired_priority_cycles_internal_v1 (#1021/#1023)
    const cPropCleanup = await rpcOn(
      db,
      "crm_create_manual_lead_v1",
      [
        mktAgent.auth, mktAgent.app, "Ứng Viên Dọn Đề Xuất", "0978300099",
        "MANUAL", null, "PROJ_HF2_A", parkId, provinceId, null, "Test clear stale proposal", 1996, "MALE", true, false, nextIdem("unif_prop_clean"),
      ],
      CASTS.createManual,
    );
    async function assertStopCareProposalCleared(cycleId, contextLabel) {
      const { rows: [r] } = await db.query(
        `select stop_care_proposed_at, stop_care_proposed_by_app_user_id,
                stop_care_proposed_reason_code, stop_care_proposed_note
           from public.crm_care_cycles where care_cycle_id = $1::uuid`,
        [cycleId],
      );
      assert.deepEqual(
        r,
        {
          stop_care_proposed_at: null,
          stop_care_proposed_by_app_user_id: null,
          stop_care_proposed_reason_code: null,
          stop_care_proposed_note: null,
        },
        `${contextLabel}: all 4 stop_care_proposed_* columns must be cleared`,
      );
    }

    // (e1) REASSIGN clears stale proposal
    await rpcOn(
      db,
      "crm_manage_stop_care_v1",
      [mktAgent.auth, mktAgent.app, "PROPOSE_STOP_CARE", [cPropCleanup.care_cycle_id], "HAS_STABLE_JOB", "Đề xuất trước REASSIGN", nextIdem("sc_cln_p1")],
      CASTS.manageStopCare,
    );
    await rpcOn(
      db,
      "crm_assign_or_claim_cycles_v3",
      [actors.manager.auth, actors.manager.app, "REASSIGN", [cPropCleanup.care_cycle_id], nvtdAgent.app, null, "Chuyển sang NVTD khác", nextIdem("sc_cln_reasg"), "ALL", null, null, null, null, null, true, null],
      CASTS.assignClaimV3,
    );
    await assertStopCareProposalCleared(cPropCleanup.care_cycle_id, "REASSIGN");

    // (e2) RELEASE_TO_QUEUE clears stale proposal
    await rpcOn(
      db,
      "crm_manage_stop_care_v1",
      [nvtdAgent.auth, nvtdAgent.app, "PROPOSE_STOP_CARE", [cPropCleanup.care_cycle_id], "NO_LONGER_INTERESTED", "Đề xuất trước RELEASE", nextIdem("sc_cln_p2")],
      CASTS.manageStopCare,
    );
    await rpcOn(
      db,
      "crm_assign_or_claim_cycles_v3",
      [nvtdAgent.auth, nvtdAgent.app, "RELEASE_TO_QUEUE", [cPropCleanup.care_cycle_id], null, null, "Trả kho chung test cleanup", nextIdem("sc_cln_rel"), "ALL", null, null, null, null, null, true, null],
      CASTS.assignClaimV3,
    );
    await assertStopCareProposalCleared(cPropCleanup.care_cycle_id, "RELEASE_TO_QUEUE");

    // (e3) crm_reclaim_expired_priority_cycles_internal_v1 clears stale proposal
    await rpcOn(
      db,
      "crm_assign_or_claim_cycles_v3",
      [actors.manager.auth, actors.manager.app, "ASSIGN", [cPropCleanup.care_cycle_id], mktAgent.app, null, "Giao lại test cron reclaim", nextIdem("sc_cln_asg3"), "ALL", null, null, null, null, null, true, null],
      CASTS.assignClaimV3,
    );
    await rpcOn(
      db,
      "crm_manage_stop_care_v1",
      [mktAgent.auth, mktAgent.app, "PROPOSE_STOP_CARE", [cPropCleanup.care_cycle_id], "OTHER", "Đề xuất trước cron reclaim", nextIdem("sc_cln_p3")],
      CASTS.manageStopCare,
    );
    await db.query(
      "update public.crm_care_cycles set priority_reclaim_due_at = now() - interval '5 minutes' where care_cycle_id = $1::uuid",
      [cPropCleanup.care_cycle_id],
    );
    const cronCleared = await rpcOn(db, "crm_reclaim_expired_priority_cycles_internal_v1", [200], CASTS.reclaimInternal);
    assert.ok(cronCleared.reclaimed_cycle_ids.includes(cPropCleanup.care_cycle_id));
    await assertStopCareProposalCleared(cPropCleanup.care_cycle_id, "crm_reclaim_expired_priority_cycles_internal_v1");

    // Agent re-proposes -> Manager REJECT_STOP_CARE_PROPOSAL clears proposal & keeps ASSIGNED
    await rpcOn(
      db,
      "crm_manage_stop_care_v1",
      [mktAgent.auth, mktAgent.app, "PROPOSE_STOP_CARE", [cStopAssigned.care_cycle_id], "HAS_STABLE_JOB", "Đang có việc ổn định", nextIdem("sc_prop2")],
      CASTS.manageStopCare,
    );
    const rejProp = await rpcOn(
      db,
      "crm_manage_stop_care_v1",
      [actors.manager.auth, actors.manager.app, "REJECT_STOP_CARE_PROPOSAL", [cStopAssigned.care_cycle_id], null, "Thử liên hệ lại tháng sau", nextIdem("sc_rej")],
      CASTS.manageStopCare,
    );
    assert.equal(rejProp.processed_count, 1);
    const { rows: [afterRej] } = await db.query(
      "select queue_state, assigned_app_user_id::text, stop_care_proposed_at, archived_to_stop_care from public.crm_care_cycles where care_cycle_id = $1::uuid",
      [cStopAssigned.care_cycle_id],
    );
    assert.equal(afterRej.queue_state, "ASSIGNED");
    assert.equal(afterRej.assigned_app_user_id, mktAgent.app);
    assert.equal(afterRej.stop_care_proposed_at, null);
    assert.equal(afterRej.archived_to_stop_care, false);

    // Manager MOVE_TO_STOP_CARE with temporary reason (NO_LONGER_INTERESTED) on BOTH ASSIGNED & QUEUED
    // -> archived_to_stop_care=true, CLOSED, do_not_contact=false (preserves phone re-care eligibility!)
    const moved = await rpcOn(
      db,
      "crm_manage_stop_care_v1",
      [actors.manager.auth, actors.manager.app, "MOVE_TO_STOP_CARE", [cStopAssigned.care_cycle_id, cStopQueued.care_cycle_id], "NO_LONGER_INTERESTED", "Ngừng chăm sóc theo đề xuất", nextIdem("sc_move")],
      CASTS.manageStopCare,
    );
    assert.equal(moved.processed_count, 2);
    assert.equal(moved.skipped_count, 0);

    const stopCareList = await rpcOn(
      db,
      "crm_list_care_cycles_v4",
      [
        actors.manager.auth, actors.manager.app, null, null, null, null, null, null, null, null,
        false, false, false, 1, 50, null, null, "ALL", "STOP_CARE",
        null, null, null, false, "NO_LONGER_INTERESTED",
      ],
      CASTS.listCyclesV4,
    );
    for (const scId of [cStopAssigned.care_cycle_id, cStopQueued.care_cycle_id]) {
      const scItem = stopCareList.items.find((it) => it.care_cycle_id === scId);
      assert.ok(scItem, `archived cycle ${scId} must appear in STOP_CARE view`);
      assert.equal(scItem.archived_to_stop_care, true);
      assert.equal(scItem.queue_state, "CLOSED");
      assert.equal(scItem.stage, "CLOSED_NO_CONVERT");
      assert.equal(scItem.do_not_contact, false);
      assert.equal(scItem.stop_care_reason_code, "NO_LONGER_INTERESTED");
    }

    // Manager RESTORE_TO_POOL on cStopQueued -> QUEUED/NEW & do_not_contact=false
    const restoredOk = await rpcOn(
      db,
      "crm_manage_stop_care_v1",
      [actors.manager.auth, actors.manager.app, "RESTORE_TO_POOL", [cStopQueued.care_cycle_id], null, "Khôi phục chăm sóc", nextIdem("sc_rest_ok")],
      CASTS.manageStopCare,
    );
    assert.equal(restoredOk.processed_count, 1);

    // DISCIPLINARY_OR_INELIGIBLE MUST still mark do_not_contact=true, and RESTORE_TO_POOL clears it back to false
    const movedDisciplinary = await rpcOn(
      db,
      "crm_manage_stop_care_v1",
      [actors.manager.auth, actors.manager.app, "MOVE_TO_STOP_CARE", [cStopQueued.care_cycle_id], "DISCIPLINARY_OR_INELIGIBLE", "Vi phạm kỷ luật không tuyển lại", nextIdem("sc_move_disc")],
      CASTS.manageStopCare,
    );
    assert.equal(movedDisciplinary.processed_count, 1);
    const { rows: [discRow] } = await db.query(
      `select ct.do_not_contact, c.stop_care_reason_code
         from public.crm_care_cycles c join public.crm_contacts ct on ct.contact_id = c.contact_id
        where c.care_cycle_id = $1::uuid`,
      [cStopQueued.care_cycle_id],
    );
    assert.deepEqual(discRow, {
      do_not_contact: true,
      stop_care_reason_code: "DISCIPLINARY_OR_INELIGIBLE",
    });

    const restoredFromDisc = await rpcOn(
      db,
      "crm_manage_stop_care_v1",
      [actors.manager.auth, actors.manager.app, "RESTORE_TO_POOL", [cStopQueued.care_cycle_id], null, "Khôi phục lại sau kiểm tra", nextIdem("sc_rest_disc")],
      CASTS.manageStopCare,
    );
    assert.equal(restoredFromDisc.processed_count, 1);
    const { rows: [restoredRow] } = await db.query(
      `select c.queue_state, c.stage, c.archived_to_stop_care, c.stop_care_reason_code, ct.do_not_contact
         from public.crm_care_cycles c join public.crm_contacts ct on ct.contact_id = c.contact_id
        where c.care_cycle_id = $1::uuid`,
      [cStopQueued.care_cycle_id],
    );
    assert.deepEqual(restoredRow, {
      queue_state: "QUEUED",
      stage: "NEW",
      archived_to_stop_care: false,
      stop_care_reason_code: null,
      do_not_contact: false,
    });

    // Manager RESTORE_TO_POOL skips safely (0 23505) when contact already has another open cycle!
    await rpcOn(
      db,
      "crm_create_manual_lead_v1",
      [
        mktAgent.auth, mktAgent.app, "Ứng Viên Stop Care Assigned", "0978300001",
        "MANUAL", null, "PROJ_HF2_A", parkId, provinceId, null, "Mở đợt chăm sóc mới", 1995, "MALE", true, false, nextIdem("unif_reopen_same"),
      ],
      CASTS.createManual,
    );
    const restoredSkip = await rpcOn(
      db,
      "crm_manage_stop_care_v1",
      [actors.manager.auth, actors.manager.app, "RESTORE_TO_POOL", [cStopAssigned.care_cycle_id], null, "Thử khôi phục khi đã có open cycle", nextIdem("sc_rest_skip")],
      CASTS.manageStopCare,
    );
    assert.equal(restoredSkip.processed_count, 0);
    assert.equal(restoredSkip.skipped_count, 1);
    assert.deepEqual(restoredSkip.skipped_cycle_ids, [cStopAssigned.care_cycle_id]);

    // =========================================================================
    // PILLAR 4: Filtered Kho Lead chung (v4) & Filtered AUTO_DISPATCH_WEIGHTED (v3)
    // =========================================================================
    await db.query(
      "insert into public.direct_entry_projects (project_id, display_name, active) values ('PROJ_P4_UNIF', 'Dự án Thống Nhất P4', true)",
    );
    await db.query("insert into public.vendors (vendor_id, display_name, active, version) values ('unif_vnd', 'NCC Thống Nhất V4', true, 1)");
    await db.query("insert into public.collaborators (collaborator_id, display_name, active, version) values ('unif_ctv', 'CTV Thống Nhất V4', true, 1)");
    const recUnlinkedHrp = await seedHrpRecruiter("NVTD Unlinked P4", null);
    const recUnifVend = nextUuid();
    await db.query("insert into public.recruiters (recruiter_id, display_name, active) values ($1::uuid, 'CTV Vendor Unif', true)", [recUnifVend]);
    await db.query("insert into public.recruiter_provider_memberships (recruiter_id, provider_type, vendor_id, valid_from, is_current) values ($1::uuid, 'vendor', 'unif_vnd', '2020-01-01', true)", [recUnifVend]);

    async function seedQueuedOff({ displayName, phone, cccd, projectId, providerType, vendorId = null, collaboratorId = null, offDate, leaveReason }) {
      const w = await createWorkerProfile({ displayName, phone, cccd });
      await createSubmittedEntry({
        projectId, displayName, phone, cccd, workerId: w.workerId, firstWorkDate: work45Ago,
        recruiterId: providerType === "vendor" ? recUnifVend : recUnlinkedHrp,
        providerType, vendorId, collaboratorId,
        entryTeamId: providerType === "vendor" ? sysVendorTeamId : teamId,
        statusEvents: [
          { status: "ON", effectiveDate: work45Ago },
          { status: "OFF", effectiveDate: offDate, leaveReason },
        ],
      });
      const { rows: [c] } = await db.query(
        `select c.care_cycle_id::text from public.crm_care_cycles c
           join public.crm_contacts ct on ct.contact_id = c.contact_id
          where ct.worker_id = $1::uuid and c.queue_state = 'QUEUED'`,
        [w.workerId],
      );
      assert.ok(c?.care_cycle_id, `expected QUEUED cycle for ${displayName}`);
      return c.care_cycle_id;
    }

    const cHrpOld = await seedQueuedOff({
      displayName: "Unif HRP Old", phone: "0978900001", cccd: "079200079001",
      projectId: "PROJ_P4_UNIF", providerType: "hrp", offDate: off25Ago, leaveReason: "Nghỉ việc chuyển vùng miền",
    });
    const cCtvNew = await seedQueuedOff({
      displayName: "Unif CTV New", phone: "0978900002", cccd: "079200079002",
      projectId: "PROJ_HF2_B", providerType: "hrp", collaboratorId: "unif_ctv", offDate: off5Ago, leaveReason: "Tạm nghỉ việc riêng",
    });
    const cVendPhone = await seedQueuedOff({
      displayName: "Unif Vendor Phone", phone: "0978900003", cccd: "079200079003",
      projectId: "PROJ_P4_UNIF", providerType: "vendor", vendorId: "unif_vnd", offDate: off22Ago, leaveReason: "Hết đơn hàng vendor quý 4",
    });
    // Option A skips phone-less offboarding; seed a legacy phone-less queued row (trigger with phone then remove phone)
    // to keep testing only_with_phone filtering on legacy queued pool rows.
    const cVendNoPhone = await seedQueuedOff({
      displayName: "Unif Vendor NoPhone", phone: "0978900099", cccd: "079200079004",
      projectId: "PROJ_P4_UNIF", providerType: "vendor", vendorId: "unif_vnd", offDate: off22Ago, leaveReason: "Vendor không có số liên hệ",
    });
    await db.query(
      "delete from public.crm_contact_phones where contact_id = (select contact_id from public.crm_care_cycles where care_cycle_id = $1::uuid)",
      [cVendNoPhone],
    );
    const cFbLead = await rpcOn(
      db,
      "crm_create_manual_lead_v1",
      [
        actors.manager.auth, actors.manager.app, "Unif FB Lead", "0978900005",
        "FACEBOOK", null, "PROJ_P4_UNIF", parkId, provinceId, null, "Ứng tuyển Facebook P4", 1997, "FEMALE", false, false, nextIdem("unif_fb"),
      ],
      CASTS.createManual,
    );

    const listCommon = (overrides = {}) =>
      rpcOn(
        db,
        "crm_list_care_cycles_v4",
        [
          actors.manager.auth, actors.manager.app,
          null, null, overrides.sourceChannel ?? null, null,
          overrides.projectId ?? null, null, null, overrides.search ?? null,
          false, false, false, 1, 100, null, null, "ALL", "COMMON_POOL",
          overrides.originKind ?? null, overrides.minOffDays ?? null,
          overrides.onlyWithPhone ?? null, false, null,
        ],
        CASTS.listCyclesV4,
      );

    // only_with_phone = true hides phone-less; false shows phone-less
    const withPhone = await listCommon({ projectId: "PROJ_P4_UNIF", onlyWithPhone: true });
    const withPhoneIds = new Set(withPhone.items.map((it) => it.care_cycle_id));
    assert.equal(withPhoneIds.has(cHrpOld), true);
    assert.equal(withPhoneIds.has(cVendPhone), true);
    assert.equal(withPhoneIds.has(cFbLead.care_cycle_id), true);
    assert.equal(withPhoneIds.has(cVendNoPhone), false, "only_with_phone=true must hide phone-less cycle");
    assert.equal(withPhoneIds.has(cCtvNew), false, "target_project_id=PROJ_P4_UNIF must exclude PROJ_HF2_B");

    const includeNoPhone = await listCommon({ projectId: "PROJ_P4_UNIF", onlyWithPhone: false });
    assert.equal(includeNoPhone.items.some((it) => it.care_cycle_id === cVendNoPhone), true, "only_with_phone=false must include phone-less cycle");

    // source_channel, offboarding_origin_kind, min_off_days, and search (Vendor name & leave reason)
    const fbOnly = await listCommon({ sourceChannel: "FACEBOOK", projectId: "PROJ_P4_UNIF" });
    assert.deepEqual(fbOnly.items.map((it) => it.care_cycle_id), [cFbLead.care_cycle_id]);

    const hrpOnly = await listCommon({ originKind: "HRP_DIRECT", projectId: "PROJ_P4_UNIF" });
    assert.deepEqual(hrpOnly.items.map((it) => it.care_cycle_id), [cHrpOld]);

    const ctvOnly = await listCommon({ originKind: "HRP_CTV", projectId: "PROJ_HF2_B" });
    assert.equal(ctvOnly.items.some((it) => it.care_cycle_id === cCtvNew), true);
    assert.ok(ctvOnly.items.every((it) => it.offboarding_origin_kind === "HRP_CTV"));

    const minOff20 = await listCommon({ minOffDays: 20, onlyWithPhone: false });
    const minOffIds = new Set(minOff20.items.map((it) => it.care_cycle_id));
    assert.equal(minOffIds.has(cHrpOld), true);
    assert.equal(minOffIds.has(cVendPhone), true);
    assert.equal(minOffIds.has(cVendNoPhone), true);
    assert.equal(minOffIds.has(cCtvNew), false, "5 days off excluded by min_off_days=20");
    assert.equal(minOffIds.has(cFbLead.care_cycle_id), false, "non-offboarding lead excluded by min_off_days=20");

    const searchVendor = await listCommon({ search: "NCC Thống Nhất V4", onlyWithPhone: false });
    assert.deepEqual(searchVendor.items.map((it) => it.care_cycle_id).sort(), [cVendPhone, cVendNoPhone].sort());

    const searchReason = await listCommon({ search: "chuyển vùng miền" });
    assert.deepEqual(searchReason.items.map((it) => it.care_cycle_id), [cHrpOld]);

    // min_off_days 0..3650 parity with API (#1021 Must-fix #5): 1000 allowed, 3651 PT400
    const minOff1000 = await listCommon({ minOffDays: 1000, projectId: "PROJ_P4_UNIF" });
    assert.deepEqual(minOff1000.items, []);
    await expectRpcError(
      db,
      "crm_list_care_cycles_v4",
      [
        actors.manager.auth, actors.manager.app, null, null, null, null, "PROJ_P4_UNIF", null, null, null,
        false, false, false, 1, 20, null, null, "ALL", "COMMON_POOL", null, 3651, true, false, null,
      ],
      CASTS.listCyclesV4,
      "PT400",
      /CRM_VALIDATION_ERROR/,
    );
    const dispMinOff1000 = await rpcOn(
      db,
      "crm_assign_or_claim_cycles_v3",
      [
        actors.manager.auth, actors.manager.app, "AUTO_DISPATCH_WEIGHTED",
        null, null, 20, "Test min_off_days=1000", nextIdem("unif_min1000"),
        "ALL", "OFFBOARDING", null, "PROJ_P4_UNIF", null, 1000, true, null,
      ],
      CASTS.assignClaimV3,
    );
    assert.equal(dispMinOff1000.dispatched_count, 0);
    await expectRpcError(
      db,
      "crm_assign_or_claim_cycles_v3",
      [
        actors.manager.auth, actors.manager.app, "AUTO_DISPATCH_WEIGHTED",
        null, null, 20, "Test min_off_days=3651", nextIdem("unif_min3651"),
        "ALL", "OFFBOARDING", null, "PROJ_P4_UNIF", null, 3651, true, null,
      ],
      CASTS.assignClaimV3,
      "PT400",
      /CRM_VALIDATION_ERROR/,
    );

    // Configure active weighted Telesale dispatch pool (mktAgent & nvtdAgent) and verify filtered AUTO_DISPATCH_WEIGHTED
    const curWeights = await rpcOn(db, "crm_list_dispatch_weights_v1", [actors.crmAdmin.auth, actors.crmAdmin.app], CASTS.listDispatchWeights);
    const curByUser = new Map((curWeights.items ?? []).map((w) => [w.app_user_id, w]));
    for (const [uid, w] of curByUser.entries()) {
      if ((w.is_telesale || w.version > 0) && uid !== mktAgent.app && uid !== nvtdAgent.app) {
        await rpcOn(
          db,
          "crm_upsert_dispatch_weight_v2",
          [actors.crmAdmin.auth, actors.crmAdmin.app, uid, 1, false, null, "Deactivate for Pillar 4", w.version, nextIdem("p4_w_off"), false],
          CASTS.upsertDispatchWeightV2,
        );
      }
    }
    for (const targetAg of [mktAgent, nvtdAgent]) {
      const existing = curByUser.get(targetAg.app);
      await rpcOn(
        db,
        "crm_upsert_dispatch_weight_v2",
        [actors.crmAdmin.auth, actors.crmAdmin.app, targetAg.app, 1.0, true, 100, "Active for Pillar 4", existing?.version ?? null, nextIdem("p4_w_on"), true],
        CASTS.upsertDispatchWeightV2,
      );
    }

    // Migration #394: AUTO_DISPATCH_WEIGHTED must NEVER dispatch VENDOR offboarding cycles (Kho Vendor isolation)
    const blockedAutoVendor = await rpcOn(
      db,
      "crm_assign_or_claim_cycles_v3",
      [
        actors.manager.auth, actors.manager.app, "AUTO_DISPATCH_WEIGHTED",
        null, null, 20, "Check Vendor blocked from weighted dispatch", nextIdem("unif_disp_v_blk"),
        "ALL", "OFFBOARDING", "VENDOR", "PROJ_P4_UNIF", null, 20, true, "NCC Thống Nhất V4",
      ],
      CASTS.assignClaimV3,
    );
    assert.equal(blockedAutoVendor.dispatched_count, 0);

    // Filtered proactive manual batch ASSIGN #1 on Kho Vendor: VENDOR_OFFBOARDING + PROJ_P4_UNIF + min_off_days=20 + only_with_phone=true + search='NCC Thống Nhất V4'
    // -> assigns EXACTLY [cVendPhone] to mktAgent (proves Kho Vendor proactive batch assign works & phone-less cVendNoPhone is skipped!)
    const dispVendor = await rpcOn(
      db,
      "crm_assign_or_claim_cycles_v3",
      [
        actors.manager.auth, actors.manager.app, "ASSIGN",
        null, mktAgent.app, 20, "Cấp phát chủ động Vendor có SĐT", nextIdem("unif_disp_v"),
        "VENDOR_OFFBOARDING", "OFFBOARDING", "VENDOR", "PROJ_P4_UNIF", null, 20, true, "NCC Thống Nhất V4",
      ],
      CASTS.assignClaimV3,
    );
    assert.equal(dispVendor.dispatched_count, 1);
    assert.deepEqual(dispVendor.affected_cycle_ids, [cVendPhone]);

    const { rows: [noPhoneStillQ] } = await db.query(
      "select queue_state, assigned_app_user_id from public.crm_care_cycles where care_cycle_id = $1::uuid",
      [cVendNoPhone],
    );
    assert.equal(noPhoneStillQ.queue_state, "QUEUED", "phone-less VENDOR cycle must stay QUEUED when only_with_phone=true");
    assert.equal(noPhoneStillQ.assigned_app_user_id, null);

    // Filtered AUTO_DISPATCH_WEIGHTED #2: OFFBOARDING + PROJ_P4_UNIF + min_off_days=20 + only_with_phone=true -> dispatches EXACTLY [cHrpOld]
    const dispHrp = await rpcOn(
      db,
      "crm_assign_or_claim_cycles_v3",
      [
        actors.manager.auth, actors.manager.app, "AUTO_DISPATCH_WEIGHTED",
        null, null, 20, "Chia đều Offboarding PROJ_P4_UNIF có SĐT", nextIdem("unif_disp_h"),
        "GENERAL", "OFFBOARDING", null, "PROJ_P4_UNIF", null, 20, true, null,
      ],
      CASTS.assignClaimV3,
    );
    assert.equal(dispHrp.dispatched_count, 1);
    assert.deepEqual(dispHrp.affected_cycle_ids, [cHrpOld]);

    // Filtered proactive manual batch ASSIGN #3 on Kho Vendor: VENDOR_OFFBOARDING + PROJ_P4_UNIF + only_with_phone=false -> assigns EXACTLY [cVendNoPhone]
    const dispNoPhone = await rpcOn(
      db,
      "crm_assign_or_claim_cycles_v3",
      [
        actors.manager.auth, actors.manager.app, "ASSIGN",
        null, nvtdAgent.app, 20, "Cấp phát chủ động Vendor kể cả không SĐT", nextIdem("unif_disp_np"),
        "VENDOR_OFFBOARDING", "OFFBOARDING", "VENDOR", "PROJ_P4_UNIF", null, 20, false, "NCC Thống Nhất V4",
      ],
      CASTS.assignClaimV3,
    );
    assert.equal(dispNoPhone.dispatched_count, 1);
    assert.deepEqual(dispNoPhone.affected_cycle_ids, [cVendNoPhone]);
  });

  it("8. (#329) QLDA dispute notification + Đã xử lý / Từ chối xử lý khiếu nại, delegable CRM_DISPUTE_RESOLVER role (no BoD spam), and CRM Refresh recheck auto-settling Column 4", async () => {
    // 1. Delegate CRM_DISPUTE_RESOLVER to an arbitrary regular staff account via canonical group-admin RPC
    const delegatedStaff = await seedUser("hf2.delegated", "Chuyên Viên Ủy Quyền Khiếu Nại", {
      deptKey: "RECRUITMENT",
    });
    await createCrmGroup(
      "CRM_DISPUTE_DELEGATE_GRP",
      "Nhóm Ủy Quyền Xử Lý Khiếu Nại CRM",
      "CRM_DISPUTE_RESOLVER",
      [delegatedStaff],
    );

    const delAcc = await rpcOn(
      db,
      "crm_resolve_actor_access",
      [delegatedStaff.auth, delegatedStaff.app],
      CASTS.resolveAccess,
    );
    assert.equal(delAcc.can_access, true);
    assert.deepEqual(delAcc.roles, ["CRM_DISPUTE_RESOLVER"]);
    assert.equal(delAcc.can_resolve_disputes, true);
    assert.equal(delAcc.can_manage_crm, false, "delegated resolver must NOT get full CRM manager privileges");
    assert.equal(delAcc.can_operate_leads, false, "delegated resolver must NOT get lead pool privileges");
    assert.equal(delAcc.can_admin_crm, false);
    assert.equal(delAcc.can_view_bod_analytics, false);

    // Strict least-privilege: delegated resolver is denied PT403 on lead pool & policy mutation
    await expectRpcError(
      db,
      "crm_list_care_cycles_v4",
      [
        delegatedStaff.auth, delegatedStaff.app, null, null, null, null, null, null, null, null,
        false, false, false, 1, 20, null, null, "ALL", "COMMON_POOL", null, null, null, false, null,
      ],
      CASTS.listCyclesV4,
      "PT403",
      /CRM_FORBIDDEN/,
    );

    // Helper: create a CRM lead handed off by agentA to PROJ_HF2_A, then entered by pure QLDA (pmPure) with wrong recruiter (recAgentBId)
    async function seedMismatchedHandoffAndEntry(suffix, phone, cccd, fullName) {
      const lead = await rpcOn(
        db,
        "crm_create_manual_lead_v1",
        [
          actors.agentA.auth, actors.agentA.app, fullName, phone,
          "MANUAL", null, "PROJ_HF2_A", parkId, provinceId,
          null, `Test #329 ${suffix}`, 1998, "MALE", true, false, nextIdem(`d329_lead_${suffix}`),
        ],
        CASTS.createManual,
      );
      const handoff = await rpcOn(
        db,
        "crm_convert_tier1_by_cccd_v1",
        [
          actors.agentA.auth, actors.agentA.app, lead.care_cycle_id,
          cccd, fullName, "1998-05-10", "MALE", phone, "Bắc Ninh",
          "PROJ_HF2_A", `Bàn giao ${suffix}`, nextIdem(`d329_ho_${suffix}`),
        ],
        CASTS.convertTier1Cccd,
      );
      // Pure QLDA (pmPure, NO CRM role) creates & submits entry with wrong recruiter recAgentBId
      const entry = await createSubmittedEntry({
        projectId: "PROJ_HF2_A",
        displayName: fullName,
        phone,
        cccd,
        workerId: handoff.worker_id,
        firstWorkDate: todayVn,
        recruiterId: recAgentBId,
        createdByUserId: actors.pmPure.app,
        intakeStatus: "CONFIRMED",
        statusEvents: [{ status: "ON", effectiveDate: todayVn }],
      });
      return { careCycleId: lead.care_cycle_id, workerId: handoff.worker_id, entryId: entry.entryId };
    }

    // --- CASE A: CRM creates dispute -> notifies QLDA creator (pmPure -> /direct-entry/workers?tab=crm-handoff) & delegated resolver (NOT OWNER BoD!) -> QLDA clicks "Đã xử lý" ---
    const caseA = await seedMismatchedHandoffAndEntry("A", "0979329001", "079200329001", "Trần Khiếu Nại QLDA Sửa");
    const { rows: [ownerNotifBefore] } = await db.query(
      "select count(*)::int as cnt from public.crm_notifications where recipient_app_user_id = $1::uuid and kind = 'ATTRIBUTION_DISPUTE'",
      [OWNER.app],
    );

    const dispA = await rpcOn(
      db,
      "crm_create_attribution_dispute_v1",
      [
        actors.agentA.auth, actors.agentA.app, caseA.entryId,
        "Em đã tư vấn và bàn giao NLĐ này vào dự án A, nhờ QLDA kiểm tra lại nguồn tuyển giúp em.",
        caseA.careCycleId, nextIdem("d329_disp_a"),
      ],
      CASTS.createDispute,
    );
    assert.equal(dispA.status, "OPEN");

    // Verify pure QLDA (no CRM role) received notification pointing to /direct-entry/workers?tab=crm-handoff
    const pmPureNotifs = await rpcOn(
      db,
      "crm_list_notifications_v1",
      [actors.pmPure.auth, actors.pmPure.app, 20],
      CASTS.listNotifications,
    );
    const qldaDispNotif = pmPureNotifs.items.find((n) => n.dispute_id === dispA.dispute_id);
    assert.ok(qldaDispNotif, "pure QLDA entry creator must receive ATTRIBUTION_DISPUTE notification");
    assert.equal(qldaDispNotif.deep_link_path, "/direct-entry/workers?tab=crm-handoff");

    // Verify delegated resolver received notification AND Full Admin BoD (OWNER) was NOT spammed!
    const delNotifs = await rpcOn(
      db,
      "crm_list_notifications_v1",
      [delegatedStaff.auth, delegatedStaff.app, 20],
      CASTS.listNotifications,
    );
    const delDispNotif = delNotifs.items.find((n) => n.dispute_id === dispA.dispute_id);
    assert.ok(delDispNotif, "delegated CRM_DISPUTE_RESOLVER must receive ATTRIBUTION_DISPUTE notification");
    assert.equal(delDispNotif.deep_link_path, "/crm/management?tab=reconcile");

    const { rows: [ownerNotifAfter] } = await db.query(
      "select count(*)::int as cnt from public.crm_notifications where recipient_app_user_id = $1::uuid and kind = 'ATTRIBUTION_DISPUTE'",
      [OWNER.app],
    );
    assert.equal(
      ownerNotifAfter.cnt,
      ownerNotifBefore.cnt,
      "Full Admin BoD must NOT be spammed when explicit dispute resolvers / CRM managers exist",
    );

    // Pure QLDA sees dispute in crm_list_pm_pending_handoffs_v1
    const pmHandoffsBefore = await rpcOn(
      db,
      "crm_list_pm_pending_handoffs_v1",
      [actors.pmPure.auth, actors.pmPure.app, null],
      CASTS.listPendingHandoffs,
    );
    assert.ok(pmHandoffsBefore.qlda_disputes.some((d) => d.dispute_id === dispA.dispute_id));
    assert.ok(pmHandoffsBefore.actionable_total_count >= 1);

    // Pure QLDA clicks "Đã xử lý" (HANDLED) -> syncs direct_entries.recruiter_id to recAgentAId, confirms conversion, closes Column 4
    const qldaHandled = await rpcOn(
      db,
      "crm_respond_qlda_attribution_dispute_v1",
      [
        actors.pmPure.auth, actors.pmPure.app, dispA.dispute_id,
        "HANDLED", "Đã kiểm tra lại, xác nhận nguồn của Agent A", nextIdem("d329_qlda_ok"),
      ],
      CASTS.respondQldaDispute,
    );
    assert.equal(qldaHandled.status, "APPROVED_FOR_CLAIMANT");
    assert.equal(qldaHandled.qlda_response_status, "HANDLED");
    assert.equal(qldaHandled.entry_recruiter_updated, true);
    assert.equal(qldaHandled.updated_recruiter_id, recAgentAId);

    const { rows: [afterARow] } = await db.query(
      `select e.recruiter_id::text as rec_id, c.queue_state, c.stage, cv.status as conv_status
         from public.direct_entries e
         join public.crm_care_cycles c on c.care_cycle_id = $2::uuid
         left join public.crm_conversions cv on cv.care_cycle_id = c.care_cycle_id
        where e.entry_id = $1::uuid`,
      [caseA.entryId, caseA.careCycleId],
    );
    assert.equal(afterARow.rec_id, recAgentAId, "direct_entries.recruiter_id updated to CRM advisor");
    assert.equal(afterARow.queue_state, "CLOSED");
    assert.equal(afterARow.stage, "CONVERTED");
    assert.equal(afterARow.conv_status, "CONFIRMED");

    // --- CASE B: QLDA clicks "Từ chối xử lý khiếu nại" (DECLINED) -> Delegated CRM_DISPUTE_RESOLVER resolves & approves ---
    const caseB = await seedMismatchedHandoffAndEntry("B", "0979329002", "079200329002", "Lê Khiếu Nại QLDA Từ Chối");
    const dispB = await rpcOn(
      db,
      "crm_create_attribution_dispute_v1",
      [
        actors.agentA.auth, actors.agentA.app, caseB.entryId,
        "Em đã gửi lịch phỏng vấn qua Zalo cho NLĐ trước 1 ngày.",
        caseB.careCycleId, nextIdem("d329_disp_b"),
      ],
      CASTS.createDispute,
    );
    const qldaDeclined = await rpcOn(
      db,
      "crm_respond_qlda_attribution_dispute_v1",
      [
        actors.pmPure.auth, actors.pmPure.app, dispB.dispute_id,
        "DECLINED", "Agent B báo đã đón ở cổng nhà máy", nextIdem("d329_qlda_dec"),
      ],
      CASTS.respondQldaDispute,
    );
    assert.equal(qldaDeclined.status, "OPEN");
    assert.equal(qldaDeclined.qlda_response_status, "DECLINED");
    assert.equal(qldaDeclined.entry_recruiter_updated, false);

    // Duplicate QLDA response rejected with PT409 DISPUTE_QLDA_ALREADY_RESPONDED
    await expectRpcError(
      db,
      "crm_respond_qlda_attribution_dispute_v1",
      [
        actors.pmPure.auth, actors.pmPure.app, dispB.dispute_id,
        "HANDLED", null, nextIdem("d329_qlda_dup"),
      ],
      CASTS.respondQldaDispute,
      "PT409",
      /DISPUTE_QLDA_ALREADY_RESPONDED/,
    );

    // Delegated CRM_DISPUTE_RESOLVER lists disputes company-wide, sees QLDA's DECLINED note, and approves claimant!
    const delDisputeList = await rpcOn(
      db,
      "crm_list_attribution_disputes_v1",
      [delegatedStaff.auth, delegatedStaff.app, "OPEN", 1, 20],
      CASTS.listDisputes,
    );
    const seenB = delDisputeList.items.find((d) => d.dispute_id === dispB.dispute_id);
    assert.ok(seenB, "delegated resolver must see company-wide OPEN dispute");
    assert.equal(seenB.qlda_response_status, "DECLINED");
    assert.equal(seenB.qlda_response_note, "Agent B báo đã đón ở cổng nhà máy");

    const delResolved = await rpcOn(
      db,
      "crm_resolve_attribution_dispute_v1",
      [
        delegatedStaff.auth, delegatedStaff.app, dispB.dispute_id, seenB.version,
        "APPROVE_CLAIMANT", "Đối chiếu tin nhắn CRM hợp lệ — duyệt ghi công cho Agent A",
        nextIdem("d329_del_approve"),
      ],
      CASTS.resolveDispute,
    );
    assert.equal(delResolved.status, "APPROVED_FOR_CLAIMANT");
    assert.equal(delResolved.entry_recruiter_updated, true);
    assert.equal(delResolved.updated_recruiter_id, recAgentAId);

    // --- CASE C: External manual fix on direct_entries + CRM clicks Refresh (<RefreshCw />) via crm_recheck_cycle_dispute_status_v1 ---
    const caseC = await seedMismatchedHandoffAndEntry("C", "0979329003", "079200329003", "Phạm Tự Sửa Ngoài Bấm Refresh");
    const dispC = await rpcOn(
      db,
      "crm_create_attribution_dispute_v1",
      [
        actors.agentA.auth, actors.agentA.app, caseC.entryId,
        "Nhờ kiểm tra lại nguồn tuyển đã nhập cho NLĐ Phạm Tự Sửa Ngoài.",
        caseC.careCycleId, nextIdem("d329_disp_c"),
      ],
      CASTS.createDispute,
    );

    // Before external fix: recheck returns settled = false
    const recheckBefore = await rpcOn(
      db,
      "crm_recheck_cycle_dispute_status_v1",
      [actors.agentA.auth, actors.agentA.app, caseC.careCycleId, nextIdem("d329_recheck_before")],
      CASTS.recheckCycleDispute,
    );
    assert.equal(recheckBefore.settled, false);

    // Someone with privileged edit fixes direct_entries.recruiter_id directly to recAgentAId
    await db.query(
      "update public.direct_entries set recruiter_id = $2::uuid, version = version + 1 where entry_id = $1::uuid",
      [caseC.entryId, recAgentAId],
    );

    // CRM advisor clicks Refresh icon -> auto-settles conversion, closes Column 4 & open dispute, notifies advisor!
    const recheckAfter = await rpcOn(
      db,
      "crm_recheck_cycle_dispute_status_v1",
      [actors.agentA.auth, actors.agentA.app, caseC.careCycleId, nextIdem("d329_recheck_after")],
      CASTS.recheckCycleDispute,
    );
    assert.equal(recheckAfter.settled, true);
    assert.equal(recheckAfter.outcome, "CONFIRMED_FOR_ADVISOR");
    assert.equal(recheckAfter.auto_fixed, true);
    assert.equal(recheckAfter.queue_state, "CLOSED");
    assert.equal(recheckAfter.stage, "CONVERTED");
    assert.equal(recheckAfter.intake_status, null);

    const { rows: [dispCAfter] } = await db.query(
      "select status, qlda_response_status from public.crm_attribution_disputes where dispute_id = $1::uuid",
      [dispC.dispute_id],
    );
    assert.equal(dispCAfter.status, "APPROVED_FOR_CLAIMANT");
    assert.equal(dispCAfter.qlda_response_status, "HANDLED");
  });

  it("9. (#330) Appointment COMPLETED clears overdue + sets latest_appointment_*, QLDA Đồng ý syncs BOTH project_id + recruiter_id + emits worker_name, and bi_home_get_summary_v1 surfaces disputes for Advisor, QLDA & Resolver", async () => {
    // 1. Appointment transition SCHEDULED -> COMPLETED clears next_action_due_at & projects latest_appointment_*
    const pastDueIso = new Date(Date.now() - 48 * 3600_000).toISOString();
    const leadAppt = await rpcOn(
      db,
      "crm_create_manual_lead_v1",
      [
        actors.agentA.auth, actors.agentA.app, "Trần Hẹn Hoàn Thành", "0979330001",
        "MANUAL", null, "PROJ_HF2_A", parkId, provinceId,
        null, "Test #330 appointment sync", 1997, "FEMALE", true, false, nextIdem("d330_lead_appt"),
      ],
      CASTS.createManual,
    );
    const apptCreated = await rpcOn(
      db,
      "crm_upsert_appointment_v1",
      [
        actors.agentA.auth, actors.agentA.app, leadAppt.care_cycle_id,
        null, null, "INTERVIEW", "SCHEDULED", pastDueIso,
        "PROJ_HF2_A", parkId, null, "Hẹn phỏng vấn quá hạn thử nghiệm", nextIdem("d330_appt_create"),
      ],
      CASTS.upsertAppt,
    );
    const apptId = apptCreated.appointment_id;
    const apptVersion = apptCreated.version;

    // Transition to COMPLETED -> clears next_action_due_at when no other active appointment/overdue override remains
    await rpcOn(
      db,
      "crm_upsert_appointment_v1",
      [
        actors.agentA.auth, actors.agentA.app, leadAppt.care_cycle_id,
        apptId, apptVersion, "INTERVIEW", "COMPLETED", pastDueIso,
        "PROJ_HF2_A", parkId, null, "Đã phỏng vấn xong", nextIdem("d330_appt_done"),
      ],
      CASTS.upsertAppt,
    );

    const { rows: [cycAfterDone] } = await db.query(
      "select next_action_due_at from public.crm_care_cycles where care_cycle_id = $1::uuid",
      [leadAppt.care_cycle_id],
    );
    assert.equal(cycAfterDone.next_action_due_at, null, "COMPLETED appointment must clear stale overdue next_action_due_at");

    const listedDone = await rpcOn(
      db,
      "crm_list_care_cycles_v4",
      [
        actors.agentA.auth, actors.agentA.app, "ASSIGNED", null, null, actors.agentA.app,
        null, null, null, "0979330001", false, false, false, 1, 20,
        null, null, "ALL", "MINE", null, null, null, false, null,
      ],
      CASTS.listCyclesV4,
    );
    const doneItem = listedDone.items.find((x) => x.care_cycle_id === leadAppt.care_cycle_id);
    assert.ok(doneItem);
    assert.equal(doneItem.next_action_due_at, null);
    assert.equal(doneItem.latest_appointment_kind, "INTERVIEW");
    assert.equal(doneItem.latest_appointment_status, "COMPLETED");
    assert.ok(doneItem.latest_appointment_at);

    // 2. Mismatched BOTH project_id (PROJ_HF2_B vs PROJ_HF2_A) AND recruiter_id (recAgentBId vs recAgentAId)
    //    -> bi_home_get_summary_v1 surfaces on Advisor, QLDA, Delegated Resolver;
    //    -> crm_list_pm_pending_handoffs_v1 emits both worker_name & full_name;
    //    -> QLDA 1-click HANDLED syncs BOTH project_id = PROJ_HF2_A AND recruiter_id = recAgentAId!
    const leadBoth = await rpcOn(
      db,
      "crm_create_manual_lead_v1",
      [
        actors.agentA.auth, actors.agentA.app, "Nguyễn Đủ Hai Lệch", "0979330002",
        "MANUAL", null, "PROJ_HF2_A", parkId, provinceId,
        null, "Test #330 sync both project and recruiter", 1999, "MALE", true, false, nextIdem("d330_lead_both"),
      ],
      CASTS.createManual,
    );
    const hoBoth = await rpcOn(
      db,
      "crm_convert_tier1_by_cccd_v1",
      [
        actors.agentA.auth, actors.agentA.app, leadBoth.care_cycle_id,
        "079200330002", "Nguyễn Đủ Hai Lệch", "1999-02-14", "MALE", "0979330002", "Bắc Ninh",
        "PROJ_HF2_A", "Bàn giao dự án A", nextIdem("d330_ho_both"),
      ],
      CASTS.convertTier1Cccd,
    );
    const wrongEntry = await createSubmittedEntry({
      projectId: "PROJ_HF2_B",
      displayName: "Nguyễn Đủ Hai Lệch",
      phone: "0979330002",
      cccd: "079200330002",
      workerId: hoBoth.worker_id,
      firstWorkDate: todayVn,
      recruiterId: recAgentBId,
      createdByUserId: actors.pmPure.app,
      intakeStatus: "CONFIRMED",
      statusEvents: [{ status: "ON", effectiveDate: todayVn }],
    });

    const dispBoth = await rpcOn(
      db,
      "crm_create_attribution_dispute_v1",
      [
        actors.agentA.auth, actors.agentA.app, wrongEntry.entryId,
        "QLDA nhập nhầm sang Dự án B và người khác, nhờ sửa về Dự án A giúp em.",
        leadBoth.care_cycle_id, nextIdem("d330_disp_both"),
      ],
      CASTS.createDispute,
    );
    assert.equal(dispBoth.status, "OPEN");

    // Seed dedicated delegated resolver user for clean isolation verification
    const resolverOnly = await seedUser("hf2.resolver330", "Người Được Ủy Quyền 330", {
      deptKey: "RECRUITMENT",
    });
    await createCrmGroup(
      "CRM_DISPUTE_DELEGATE_330",
      "Nhóm Ủy Quyền Xử Lý Khiếu Nại 330",
      "CRM_DISPUTE_RESOLVER",
      [resolverOnly],
    );

    // Check crm_list_pm_pending_handoffs_v1 emits worker_name, full_name, target_project_name
    const pmHandoffs = await rpcOn(
      db,
      "crm_list_pm_pending_handoffs_v1",
      [actors.pmPure.auth, actors.pmPure.app, null],
      CASTS.listPendingHandoffs,
    );
    const dispHandoffRow = pmHandoffs.qlda_disputes.find((d) => d.dispute_id === dispBoth.dispute_id);
    assert.ok(dispHandoffRow);
    assert.equal(dispHandoffRow.worker_name, "Nguyễn Đủ Hai Lệch");
    assert.equal(dispHandoffRow.full_name, "Nguyễn Đủ Hai Lệch");
    assert.equal(dispHandoffRow.target_project_id, "PROJ_HF2_A");
    assert.equal(dispHandoffRow.target_project_name, "Dự án Hotfix2 A");

    // Check bi_home_get_summary_v1 for Advisor (agentA), QLDA (pmPure), and Delegated Resolver
    const homeAdvisor = await rpcOn(
      db,
      "bi_home_get_summary_v1",
      [actors.agentA.auth, actors.agentA.app],
      CASTS.homeSummary,
    );
    assert.ok((homeAdvisor.card_crm_operate?.mismatch_or_dispute_count ?? 0) >= 1);
    const advisorDispRow = homeAdvisor.card_crm_operate?.dispute_attention_items?.find(
      (x) => x.dispute_id === dispBoth.dispute_id,
    );
    assert.ok(advisorDispRow, "Advisor homepage must surface open dispute");

    const homeQlda = await rpcOn(
      db,
      "bi_home_get_summary_v1",
      [actors.pmPure.auth, actors.pmPure.app],
      CASTS.homeSummary,
    );
    const qldaDispHome = homeQlda.card_recruit_ops?.crm_pending_handoffs?.qlda_disputes?.find(
      (x) => x.dispute_id === dispBoth.dispute_id,
    );
    assert.ok(qldaDispHome, "QLDA homepage must surface pending attribution dispute");
    assert.equal(qldaDispHome.worker_name, "Nguyễn Đủ Hai Lệch");
    assert.equal(qldaDispHome.full_name, "Nguyễn Đủ Hai Lệch");
    assert.equal(qldaDispHome.target_project_name, "Dự án Hotfix2 A");

    const homeResolver = await rpcOn(
      db,
      "bi_home_get_summary_v1",
      [resolverOnly.auth, resolverOnly.app],
      CASTS.homeSummary,
    );
    assert.equal(homeResolver.capabilities?.can_resolve_crm_disputes, true);
    assert.equal(homeResolver.cards_status?.card_crm_manage, "ok");
    assert.equal(homeResolver.card_crm_manage?.resolver_only_mode, true);
    assert.ok((homeResolver.card_crm_manage?.open_disputes_count ?? 0) >= 1);
    assert.ok(
      homeResolver.card_crm_manage?.open_dispute_items?.some((x) => x.dispute_id === dispBoth.dispute_id),
      "Resolver homepage must surface open dispute",
    );
    assert.equal(homeResolver.card_crm_manage?.common_pool_queued, 0);
    assert.equal(homeResolver.card_crm_manage?.vendor_queued_available, 0);
    assert.equal(homeResolver.card_crm_manage?.stop_care_proposed_count, 0);
    assert.ok(Array.isArray(homeResolver.card_crm_manage?.reconcile_items));
    assert.deepEqual(homeResolver.card_crm_manage?.unassigned_inbox_items ?? [], []);

    // QLDA clicks Đồng ý (HANDLED) -> syncs BOTH project_id AND recruiter_id!
    const qldaApprovedBoth = await rpcOn(
      db,
      "crm_respond_qlda_attribution_dispute_v1",
      [
        actors.pmPure.auth, actors.pmPure.app, dispBoth.dispute_id,
        "HANDLED", null, nextIdem("d330_qlda_both_ok"),
      ],
      CASTS.respondQldaDispute,
    );
    assert.equal(qldaApprovedBoth.status, "APPROVED_FOR_CLAIMANT");
    assert.equal(qldaApprovedBoth.entry_recruiter_updated, true);
    assert.equal(qldaApprovedBoth.entry_project_updated, true);
    assert.equal(qldaApprovedBoth.updated_project_id, "PROJ_HF2_A");
    assert.equal(qldaApprovedBoth.updated_recruiter_id, recAgentAId);

    const { rows: [entryAfterBoth] } = await db.query(
      "select project_id, recruiter_id::text as rec_id from public.direct_entries where entry_id = $1::uuid",
      [wrongEntry.entryId],
    );
    assert.equal(entryAfterBoth.project_id, "PROJ_HF2_A");
    assert.equal(entryAfterBoth.rec_id, recAgentAId);
  });
});
