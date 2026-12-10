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
import { copyFile, mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { Client } from "pg";

import {
  CRM_V1_HOTFIX2_MIGRATION_NAME,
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
        [subId, OWNER.app],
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
          entryId, subId, candId, OWNER.app, projectId,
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

    // 1D. INTERVIEW (SCHEDULED) consolidates handoff_phone_normalized auto-fill, INTERVIEW_SCHEDULED stage & TIER2_HANDOFF_PHONE protection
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
    assert.equal(appt1.conversion_status, "WAITING_ENTRY");
    assert.ok(appt1.conversion_id);

    const { rows: [appt1Row] } = await db.query(
      "select appointment_kind, handoff_phone_normalized from public.crm_appointments where appointment_id = $1::uuid",
      [appt1.appointment_id],
    );
    assert.equal(appt1Row.appointment_kind, "INTERVIEW");
    assert.equal(appt1Row.handoff_phone_normalized, "0977100001");

    const { rows: [conv1Row] } = await db.query(
      "select match_tier, status, target_project_id from public.crm_conversions where conversion_id = $1::uuid",
      [appt1.conversion_id],
    );
    assert.equal(conv1Row.match_tier, "TIER2_HANDOFF_PHONE");
    assert.equal(conv1Row.status, "WAITING_ENTRY");
    assert.equal(conv1Row.target_project_id, "PROJ_HF2_A");

    // 1E. Retroactive match on INTERVIEW (COMPLETED) against pre-existing direct_entries within ±handoff_auto_match_days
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
        "PROJ_HF2_A", parkId, null, "PV hoàn tất — khớp hồi tố", nextIdem("appt_retro"),
      ],
      CASTS.upsertAppt,
    );
    assert.equal(apptRetro.conversion_status, "CONFIRMED");
    assert.equal(apptRetro.cycle_stage, "CONVERTED");
    assert.equal(apptRetro.cycle_queue_state, "CLOSED");

    const { rows: [retroConv] } = await db.query(
      "select entry_id::text, status, match_tier from public.crm_conversions where conversion_id = $1::uuid",
      [apptRetro.conversion_id],
    );
    assert.equal(retroConv.entry_id, eRetro.entryId);
    assert.equal(retroConv.status, "CONFIRMED");
    assert.equal(retroConv.match_tier, "TIER2_HANDOFF_PHONE");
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

    // Entry submitted on PROJ_HF2_B under Recruiter B (recAgentB -> agentB != agentA)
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
    assert.equal(cycleCross.stage, "INTERVIEW_SCHEDULED");

    const { rows: [entryRecRow] } = await db.query(
      "select recruiter_id::text from public.direct_entries where entry_id = $1::uuid",
      [eCross.entryId],
    );
    assert.equal(entryRecRow.recruiter_id, recAgentBId, "direct_entries.recruiter_id must remain untouched");

    // Contrast check: cross-project under SAME recruiter (recAgentA -> agentA) still auto-confirms Tier 2!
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
    const { rows: [convSameRec] } = await db.query(
      "select match_tier, status, entry_id::text from public.crm_conversions where care_cycle_id = $1::uuid",
      [leadSameRec.care_cycle_id],
    );
    assert.equal(convSameRec.status, "CONFIRMED");
    assert.equal(convSameRec.match_tier, "TIER2_HANDOFF_PHONE");
    assert.equal(convSameRec.entry_id, eSameRec.entryId);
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
        null, null, null, null, null,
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

    // IDOR regression (#976): non-manager omitting p_care_cycle_id must NOT leak another agent's cycle/attempts/appointments/chats
    const pmNullCycleDisp = await rpcOn(
      db,
      "crm_create_attribution_dispute_v1",
      [
        actors.pmCrm.auth, actors.pmCrm.app, eDisp1.entryId,
        "Kiểm tra không rò rỉ dữ liệu chăm sóc của NVTD khác khi để trống cycle.",
        null, nextIdem("idor_null_cycle"),
      ],
      CASTS.createDispute,
    );
    assert.equal(pmNullCycleDisp.care_cycle_id, null);
    assert.equal(pmNullCycleDisp.evidence_snapshot.cycle, null);
    assert.equal(pmNullCycleDisp.evidence_snapshot.contact_attempts_count, 0);
    assert.equal(pmNullCycleDisp.evidence_snapshot.appointments_count, 0);
    assert.equal(pmNullCycleDisp.evidence_snapshot.chat_messages_count, 0);
    await rpcOn(
      db,
      "crm_resolve_attribution_dispute_v1",
      [actors.manager.auth, actors.manager.app, pmNullCycleDisp.dispute_id, 1, "REJECT", "Đóng mẫu kiểm thử không liên quan", nextIdem("idor_null_rej")],
      CASTS.resolveDispute,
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

    // Verify conversion transferred to claimant (CONFIRMED, TIER3_MANAGER_RECONCILED), recruiter_id UNTOUCHED, claimant cycle CLOSED/CONVERTED
    const { rows: confirmedConvs } = await db.query(
      `select conversion_id::text, marketing_owner_app_user_id::text, match_tier, status, care_cycle_id::text
         from public.crm_conversions
        where entry_id = $1::uuid and status = 'CONFIRMED'`,
      [eDisp1.entryId],
    );
    assert.equal(confirmedConvs.length, 1);
    assert.equal(confirmedConvs[0].marketing_owner_app_user_id, actors.agentA.app);
    assert.equal(confirmedConvs[0].match_tier, "TIER3_MANAGER_RECONCILED");
    assert.equal(confirmedConvs[0].care_cycle_id, leadA1.care_cycle_id);

    const { rows: [disp1RecRow] } = await db.query(
      "select recruiter_id::text from public.direct_entries where entry_id = $1::uuid",
      [eDisp1.entryId],
    );
    assert.equal(disp1RecRow.recruiter_id, recAgentBId, "APPROVE_CLAIMANT must NEVER mutate direct_entries.recruiter_id");

    const { rows: [claimantCycleAfter] } = await db.query(
      "select queue_state, stage from public.crm_care_cycles where care_cycle_id = $1::uuid",
      [leadA1.care_cycle_id],
    );
    assert.equal(claimantCycleAfter.queue_state, "CLOSED");
    assert.equal(claimantCycleAfter.stage, "CONVERTED");

    // Verify BOTH claimant (agentA) and previous CRM owner (agentB) received ATTRIBUTION_DISPUTE_RESOLVED
    for (const actor of [actors.agentA, actors.agentB]) {
      const nList = await rpcOn(db, "crm_list_notifications_v1", [actor.auth, actor.app, 30], CASTS.listNotifications);
      assert.ok(
        nList.items.some((n) => n.dispute_id === d1.dispute_id && n.kind === "ATTRIBUTION_DISPUTE_RESOLVED"),
        `${actor.displayName} must receive ATTRIBUTION_DISPUTE_RESOLVED notification`,
      );
    }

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
          actors.agentB.auth, actors.agentB.app, eRace2.entryId,
          `Khiếu nại đồng thời với đối soát chuyển đổi vòng ${iter}.`,
          null, nextIdem(`r2_disp_${iter}`),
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

      // Final invariant: EXACTLY ONE CONFIRMED conversion for eRace2, owned by claimant agentB (dispute always wins either directly or by reattributing)
      const { rows: finalConvs } = await db.query(
        "select conversion_id::text, marketing_owner_app_user_id::text, status from public.crm_conversions where entry_id = $1::uuid and status = 'CONFIRMED'",
        [eRace2.entryId],
      );
      assert.equal(finalConvs.length, 1, `iter ${iter}: exact 1 CONFIRMED conversion must exist`);
      assert.equal(finalConvs[0].marketing_owner_app_user_id, actors.agentB.app);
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
});
