/**
 * CRM V1 Foundation — Real PostgreSQL 18 Integration & Concurrency Suite.
 *
 * Pure ESM (`node --test`). Covers:
 *   1. Module role `'crm'` RBAC & persistence (`CRM_AGENT`, `CRM_MANAGER`, `CRM_ADMIN`,
 *      `CRM_BOD_VIEWER`, Full Admin, disabled, Partner, Worker Portal, ungranted),
 *      including dynamic `allow_agent_self_claim_queue` and 0-PII BOD analytics gate.
 *   2. Web `hrpartner.vn` Quick-Apply -> CRM `QUEUED` routing, dedup/merge, active
 *      protection window inbound touch, expired requeue, DNC reapply flag, silenced bell.
 *   3. n8n Bot OA/FB ingest (`crm_ingest_external_lead_v1`): idempotency replay & PT409
 *      conflict, dynamic protection window, DNC, campaign lookup, text `desired_project_id`.
 *   4. 3-Tier conversion engine & `direct_entries`/`direct_entry_submissions` triggers:
 *      Tier 1 (`worker_id` PENDING -> CONFIRMED), Tier 2 (handoff `JOINING` phone),
 *      Tier 3 (`PENDING_RECONCILE` for shared phone + folded-name/project/appointment),
 *      Manager `APPROVE`/`REJECT`, void/delete rollback, and 100% immutable `recruiter_id`.
 *   5. Dynamic offboarding pool exclusions, policy OCC + immutable `crm_policy_revisions`,
 *      filter presets (`SHARED`/`PERSONAL`), campaigns, manual lead, immutable
 *      `crm_contact_attempts`, and real PG18 multi-connection concurrency races.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { Client } from "pg";

import { runMigrationApply } from "./lib/migration-validation.mjs";

const ROOT = process.cwd();
const MIGRATION_DIR = path.join(ROOT, "supabase", "migrations");

const OWNER = {
  auth: "c1000000-0000-4000-8000-000000000001",
  app: "c1000000-0000-4000-8000-000000000002",
  email: "owner.crmv1@hrpartner.vn",
  name: "CRM Owner Admin",
};

let seq = 1;
const nextUuid = () => `c1100000-0000-4000-8000-${String(seq++).padStart(12, "0")}`;
const nextIdem = (prefix = "crm") => `${prefix}_${String(seq++).padStart(6, "0")}_1234567890`;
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

async function connect(port, database = "postgres", appName = "crm_v1_test") {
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
    await client.query("set local statement_timeout = '15s'");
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
  resolve: ["uuid", "uuid"],
  getPolicy: ["uuid", "uuid"],
  updatePolicy: [
    "uuid", "uuid", "integer", "integer", "integer", "integer",
    "integer", "integer", "integer", "text[]", "boolean", "text", "text",
  ],
  upsertPreset: ["uuid", "uuid", "uuid", "integer", "text", "text", "jsonb", "text"],
  deletePreset: ["uuid", "uuid", "uuid", "integer", "text"],
  listCampaigns: ["uuid", "uuid", "boolean", "text"],
  upsertCampaign: [
    "uuid", "uuid", "uuid", "integer", "text", "text",
    "text", "text", "uuid", "uuid", "boolean", "text",
  ],
  createManual: [
    "uuid", "uuid", "text", "text", "text", "uuid", "text", "uuid",
    "uuid", "text", "text", "integer", "text", "boolean", "boolean", "text",
  ],
  ingestExternal: [
    "text", "text", "text", "text", "text", "text", "uuid",
    "uuid", "text", "text", "integer", "text", "text", "jsonb",
  ],
  todayWorkspace: ["uuid", "uuid"],
  listCycles: [
    "uuid", "uuid", "text", "text", "text", "uuid", "text", "uuid",
    "uuid", "text", "boolean", "boolean", "boolean", "integer", "integer",
  ],
  cycleDetail: ["uuid", "uuid", "uuid"],
  assignClaim: ["uuid", "uuid", "text", "uuid[]", "uuid", "integer", "text", "text"],
  recordAttempt: [
    "uuid", "uuid", "uuid", "integer", "text", "text", "text", "boolean",
    "text", "timestamptz", "text", "text", "text", "boolean", "text", "text",
  ],
  upsertAppt: [
    "uuid", "uuid", "uuid", "uuid", "integer", "text", "text",
    "timestamptz", "text", "uuid", "text", "text", "text",
  ],
  linkTier1: ["uuid", "uuid", "uuid", "uuid", "text", "text", "text"],
  listReconcile: ["uuid", "uuid", "text", "integer", "integer"],
  resolveReconcile: ["uuid", "uuid", "uuid", "integer", "text", "text", "uuid", "text"],
  listOffboarding: ["uuid", "uuid", "integer", "integer", "text[]", "text", "uuid", "text", "integer", "integer"],
  enqueueOffboarding: ["uuid", "uuid", "uuid[]", "boolean", "text", "uuid", "uuid", "text"],
  analytics: ["uuid", "uuid", "date", "date", "text", "uuid", "text"],
  webApply: ["text", "text", "text", "text"],
  webNotif: ["uuid", "uuid", "integer"],
  createGroup: [
    "uuid", "uuid", "text", "text", "text", "uuid", "uuid",
    "text[]", "jsonb", "text", "uuid", "text",
  ],
  assignGroup: ["uuid", "uuid", "uuid", "uuid", "integer", "text", "uuid", "text"],
};

function makeBriefPayload(projectId, parkId, customerName) {
  return {
    project_id: projectId,
    industrial_park_id: parkId,
    general: {
      customer_name: customerName,
      investment_origin: "Nhật Bản",
      manufacturing_industry: "Điện tử",
      job_description: "Lắp ráp linh kiện phòng sạch",
      environment_types: ["CLEAN_ROOM"],
      work_postures: ["SITTING"],
      shift_pattern: "TWO_SHIFTS",
      shift_details: null,
      manager_name: "PM CRM",
      manager_phone: "0911222333",
      labor_type_keys: ["CHINH_THUC"],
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
}

describe("CRM V1 Foundation — Real PostgreSQL 18 Integration & Concurrency", () => {
  const clients = [];
  let tmpDir = "";
  let pgData = "";
  let pgLog = "";
  let pgCtl = null;
  let port = 0;
  let started = false;
  let db = null;

  let todayVn = "";
  let deptByKey = {};
  let provinceId = "";
  let parkId = "";
  let teamId = "";
  let recOriginId = "";
  let pmRecId = "";
  let pmActor = null;
  let brief1Id = "";
  let slug1 = "";
  let brief2Id = "";
  let slug2 = "";

  // Role actors seeded in test 1 and reused across subsequent tests
  const actors = {};
  const knownPiiTokens = new Set();

  async function seedUser(prefix, displayName, { enabled = true, withPerson = false } = {}) {
    const auth = nextUuid();
    const app = nextUuid();
    const email = `${prefix}@hrpartner.vn`;
    await db.query("insert into auth.users (id, email) values ($1::uuid, $2)", [auth, email]);
    await db.query(
      `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
       values ($1::uuid, $2::uuid, $3, $4, true, 1)`,
      [app, auth, displayName, enabled],
    );
    let personId = null;
    if (withPerson) {
      personId = nextUuid();
      const empCode = `HRP${String(9500 + seq).padStart(4, "0")}`;
      await db.query(
        `insert into public.organization_persons (person_id, employee_code, full_name, status, version)
         values ($1::uuid, $2, $3, 'ACTIVE', 1)`,
        [personId, empCode, displayName],
      );
      await db.query(
        `insert into public.organization_account_person_links (app_user_id, person_id, started_at, source_kind, reason)
         values ($1::uuid, $2::uuid, '2026-01-01T00:00:00Z', 'ADMIN_MUTATION', 'Seed CRM actor person link')`,
        [app, personId],
      );
    }
    return { auth, app, email, name: displayName, personId };
  }

  async function createCrmGroupAndAssign(code, name, roleCode, memberActors) {
    const idem = nextUuid();
    const deptId = deptByKey.MARKETING ?? deptByKey.RECRUITMENT;
    const grp = await rpcOn(
      db,
      "direct_entry_authz_create_group_admin",
      [
        OWNER.auth,
        OWNER.app,
        code,
        name,
        `Nhóm ${roleCode}`,
        deptId,
        null,
        [],
        JSON.stringify([{ module_code: "crm", role_code: roleCode }]),
        `Seed CRM role ${roleCode}`,
        idem,
        sha256(`grp:${code}:${idem}`),
      ],
      CASTS.createGroup,
    );
    const groupId = grp.group?.group_id ?? grp.group_id;
    assert.ok(groupId, `expected group_id from direct_entry_authz_create_group_admin: ${JSON.stringify(grp)}`);
    for (const actor of memberActors) {
      const aIdem = nextUuid();
      await rpcOn(
        db,
        "direct_entry_authz_assign_group_member_admin",
        [
          OWNER.auth,
          OWNER.app,
          actor.app,
          groupId,
          1,
          `Assign ${roleCode}`,
          aIdem,
          sha256(`mem:${actor.app}:${groupId}:${aIdem}`),
        ],
        CASTS.assignGroup,
      );
    }
    return groupId;
  }

  async function createWorkerProfile({ displayName, phone = null, cccd }) {
    const workerId = nextUuid();
    const workerCode = `NLD-${String(8000000 + seq++).padStart(7, "0")}`;
    await db.query(
      `insert into public.worker_profiles (
         worker_id, worker_code, identity_status, national_id_normalized, national_id_kind,
         display_name, display_name_norm, phone, created_by_user_id, updated_by_user_id
       ) values (
         $1::uuid, $2, 'VERIFIED', $3, 'CCCD_12',
         $4, public.worker_identity_normalize_name($4), $5, $6::uuid, $6::uuid
       )`,
      [workerId, workerCode, cccd, displayName, phone, OWNER.app],
    );
    knownPiiTokens.add(displayName);
    if (phone) knownPiiTokens.add(phone);
    if (cccd) knownPiiTokens.add(cccd);
    return { workerId, workerCode, cccd };
  }

  async function createSubmittedEntry({
    projectId,
    displayName,
    phone = null,
    cccd = null,
    workerId = null,
    firstWorkDate = todayVn,
    intakeStatus = "CONFIRMED",
    transferPending = false,
    recruiterId = recOriginId,
    statusEvents = [],
    disableOffboardingAutoTrigger = false,
  }) {
    const candId = nextUuid();
    const subId = nextUuid();
    const entryId = nextUuid();
    const empCode = `hrp-2026-${String(700000 + seq++).padStart(6, "0")}`;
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
           provider_type, labor_type, worker_id,
           intake_confirmation_status, intake_confirmed_at, transfer_activation_pending
         ) values (
           $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5,
           $6::date, $7, $8::jsonb, $9::uuid, $10::uuid,
           'hrp', 'TEMPORARY', $11::uuid,
           $12, case when $12 = 'CONFIRMED' then now() else null end, $13
         )`,
        [
          entryId, subId, candId, OWNER.app, projectId,
          firstWorkDate, empCode, JSON.stringify(details), recruiterId, teamId,
          workerId, intakeStatus, transferPending,
        ],
      );
      // Natural DRAFT -> SUBMITTED transition triggers crm_direct_entry_submissions_conversion_trg
      await db.query(
        "update public.direct_entry_submissions set state = 'SUBMITTED', version = version + 1 where submission_id = $1::uuid",
        [subId],
      );

      // Historical offboarding pool fixtures simulate pre-Phase-4 OFF rows so Phase 1 manual list/enqueue tests remain intact.
      const suppressOffTrg = disableOffboardingAutoTrigger && statusEvents.some((ev) => ev.status === "OFF");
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
            [reasonId, OWNER.app, ev.reason ?? "CRM test status seed"],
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

    if (phone) knownPiiTokens.add(phone);
    if (cccd) knownPiiTokens.add(cccd);
    return { entryId, subId, empCode };
  }

  async function addDaysVn(baseIsoDate, offsetDays) {
    const { rows: [r] } = await db.query(
      "select ($1::date + $2::integer)::text as d",
      [baseIsoDate, offsetDays],
    );
    return r.d;
  }

  before(async () => {
    const initdb = binary("initdb");
    pgCtl = binary("pg_ctl");
    assert.ok(initdb && pgCtl, "PostgreSQL 18 binaries (initdb/pg_ctl) are required");

    tmpDir = await mkdtemp(path.join(os.tmpdir(), "crm-v1-foundation-pg18-"));
    pgData = path.join(tmpDir, "data");
    pgLog = path.join(tmpDir, "postgres.log");
    port = await freePort();

    runBin(initdb, ["-D", pgData, "-U", "postgres", "-A", "trust", "--encoding=UTF8", "--locale=C"]);
    runBin(pgCtl, ["-D", pgData, "-l", pgLog, "-o", `-p ${port} -k "" -c listen_addresses=127.0.0.1`, "start"], {
      ignoreOutput: true,
    });
    started = true;

    db = await connect(port, "postgres", "crm_v1_setup");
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
      loadConfig: async () => ({ databaseUrl: dbUrl, projectRef: "crmv1pg18", usesPooler: false }),
      createClient: (url) => new Client({ connectionString: url }),
      log: () => {},
      errorLog: (m) => console.error(m),
    });
    assert.ok(applyRes.appliedCount >= 311, `expected >= 311 migrations, got ${applyRes.appliedCount}`);

    // Seed Full Admin OWNER
    await db.query("insert into auth.users (id, email) values ($1::uuid, $2)", [OWNER.auth, OWNER.email]);
    await db.query(
      `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
       values ($1::uuid, $2::uuid, $3, true, true, 1)`,
      [OWNER.app, OWNER.auth, OWNER.name],
    );
    await db.query(
      `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason)
       select g.group_id, $1::uuid, 'ADMIN_ASSIGNMENT', 'Seed CRM test full admin'
         from public.authz_user_groups g where g.code = 'SYSTEM_ADMIN'`,
      [OWNER.app],
    );

    const { rows: [dRow] } = await db.query("select public.direct_entry_authorization_date()::text as today");
    todayVn = dRow.today;

    const { rows: depts } = await db.query(
      "select department_id::text, system_key from public.organization_departments where system_key is not null",
    );
    deptByKey = Object.fromEntries(depts.map((d) => [d.system_key, d.department_id]));

    // Seed baseline location, projects, team, recruiters, and 2 published recruitment posts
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
        "insert into public.administrative_provinces (province_id, province_code, display_name) values ($1::uuid, 'CRM_PROV', 'Bắc Ninh')",
        [provinceId],
      );
      await db.query(
        "insert into public.industrial_parks (industrial_park_id, industrial_park_code, province_id, display_name, active) values ($1::uuid, 'CRM_PARK', $2::uuid, 'KCN Quế Võ', true)",
        [parkId, provinceId],
      );
    }

    await db.query(
      `insert into public.direct_entry_projects (project_id, display_name, active)
       values ('PROJ_CRM_1', 'Dự án Foxconn Bắc Ninh', true),
              ('PROJ_CRM_2', 'Dự án Goertek Quế Võ', true)`,
    );
    await db.query(
      `insert into public.direct_entry_labor_types (labor_type_key, display_name, reporting_key, sort_order, active)
       values ('CHINH_THUC', 'Chính thức', 'chinh_thuc', 10, true)
       on conflict (labor_type_key) do update set active = true`,
    );

    teamId = nextUuid();
    recOriginId = nextUuid();
    pmRecId = nextUuid();
    pmActor = await seedUser("pm.crm", "PM Recruitment CRM");

    await db.query(
      "insert into public.teams (team_id, code, display_name, active) values ($1::uuid, 'CRM_REC_TEAM', 'Đội Tuyển dụng CRM', true)",
      [teamId],
    );
    for (const [recId, recName] of [[recOriginId, "Recruiter Origin Immutable"], [pmRecId, "PM Recruitment CRM"]]) {
      await db.query(
        "insert into public.recruiters (recruiter_id, display_name, active) values ($1::uuid, $2, true)",
        [recId, recName],
      );
      await db.query(
        "insert into public.recruiter_provider_memberships (recruiter_id, provider_type, valid_from, is_current) values ($1::uuid, 'hrp', '2020-01-01', true)",
        [recId],
      );
      await db.query(
        "insert into public.recruiter_team_memberships (recruiter_id, team_id, valid_from, is_current) values ($1::uuid, $2::uuid, '2020-01-01', true)",
        [recId, teamId],
      );
    }
    await db.query(
      "insert into public.direct_entry_app_user_recruiter_links (app_user_id, recruiter_id, verified, valid_from, is_current) values ($1::uuid, $2::uuid, true, '2020-01-01', true)",
      [pmActor.app, pmRecId],
    );
    await db.query(
      `insert into public.direct_entry_project_manager_assignments (project_id, manager_recruiter_id, valid_from, is_current)
       values ('PROJ_CRM_1', $1::uuid, '2026-01-01', true),
              ('PROJ_CRM_2', $1::uuid, '2026-01-01', true)`,
      [pmRecId],
    );

    const p1 = await rpcOn(
      db,
      "recruitment_post_create",
      [pmActor.auth, pmActor.app, JSON.stringify(makeBriefPayload("PROJ_CRM_1", parkId, "Foxconn Bắc Ninh")), nextUuid()],
      ["uuid", "uuid", "jsonb", "text"],
    );
    const p2 = await rpcOn(
      db,
      "recruitment_post_create",
      [pmActor.auth, pmActor.app, JSON.stringify(makeBriefPayload("PROJ_CRM_2", parkId, "Goertek Quế Võ")), nextUuid()],
      ["uuid", "uuid", "jsonb", "text"],
    );
    brief1Id = p1.post.brief_id;
    brief2Id = p2.post.brief_id;
    const { rows: aliasRows } = await db.query(
      "select brief_id::text, alias_slug from public.recruitment_project_brief_slug_aliases where is_canonical = true and brief_id = any($1::uuid[])",
      [[brief1Id, brief2Id]],
    );
    const slugMap = new Map(aliasRows.map((r) => [r.brief_id, r.alias_slug]));
    slug1 = slugMap.get(brief1Id);
    slug2 = slugMap.get(brief2Id);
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

  it("1. (a) Module role 'crm' RBAC & persistence, dynamic self-claim policy, BOD 0-PII gate, and external/disabled denials", async () => {
    actors.agent1 = await seedUser("crm.agent1", "MKT Agent Một", { withPerson: true });
    actors.agent2 = await seedUser("crm.agent2", "MKT Agent Hai", { withPerson: true });
    actors.manager = await seedUser("crm.manager", "MKT Manager", { withPerson: true });
    actors.crmAdmin = await seedUser("crm.admin", "CRM Admin", { withPerson: true });
    actors.bodViewer = await seedUser("crm.bod", "BOD Viewer");
    actors.ungranted = await seedUser("crm.ungranted", "Internal No CRM");
    actors.disabled = await seedUser("crm.disabled", "Disabled CRM Admin", { enabled: false });

    // Seed active Partner & Worker Portal external accounts
    actors.partner = await seedUser("crm.partner", "Partner Portal User");
    await db.query(
      `insert into public.vendors (vendor_id, display_name, active, version)
       values ('ncccrm01', 'NCC CRM Test', true, 1)`,
    );
    await db.query(
      `insert into public.partner_accounts (
         partner_kind, vendor_id, canonical_code, app_user_id, username, account_state, activated_at, must_change_password
       ) values ('VENDOR', 'ncccrm01', 'ncccrm01', $1::uuid, 'ncccrm01', 'ACTIVE', now(), false)
       on conflict (vendor_id) do update
         set app_user_id = excluded.app_user_id,
             username = excluded.username,
             account_state = 'ACTIVE',
             activated_at = now(),
             must_change_password = false`,
      [actors.partner.app],
    );

    actors.workerPortal = await seedUser("crm.worker.portal", "Worker Portal User");
    await db.query(
      `insert into public.worker_accounts (
         cccd_normalized, cccd_last4, internal_login_code, app_user_id, display_name, account_state, activated_at
       ) values (
         '079200099999', '9999', 'nld_00000000000000000000000000000001',
         $1::uuid, 'Worker Portal User', 'ACTIVE', now()
       )`,
      [actors.workerPortal.app],
    );

    // Persist CRM permission groups via canonical group-admin RPC
    const agentGroupId = await createCrmGroupAndAssign("CRM_AGENT_GRP", "Nhóm Chuyên viên MKT CRM", "CRM_AGENT", [actors.agent1, actors.agent2]);
    await createCrmGroupAndAssign("CRM_MGR_GRP", "Nhóm Quản lý CRM", "CRM_MANAGER", [actors.manager]);
    const crmAdminGroupId = await createCrmGroupAndAssign("CRM_ADMIN_GRP", "Nhóm Quản trị CRM", "CRM_ADMIN", [actors.crmAdmin]);
    await createCrmGroupAndAssign("CRM_BOD_GRP", "Nhóm BOD Xem Tổng hợp CRM", "CRM_BOD_VIEWER", [actors.bodViewer]);

    // Give disabled account CRM_ADMIN membership directly to prove enabled=false overrides role grants
    await db.query(
      `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason)
       values ($1::uuid, $2::uuid, 'ADMIN_ASSIGNMENT', 'Prove disabled override')`,
      [crmAdminGroupId, actors.disabled.app],
    );

    // Verify module_code = 'crm' persisted in authz_user_group_module_roles & invalid role rejected by domain CHECK
    const { rows: persistedRoles } = await db.query(
      `select distinct role_code from public.authz_user_group_module_roles
        where module_code = 'crm' and ended_at is null order by role_code`,
    );
    assert.deepEqual(
      persistedRoles.map((r) => r.role_code),
      ["CRM_ADMIN", "CRM_AGENT", "CRM_BOD_VIEWER", "CRM_MANAGER"],
    );
    await assert.rejects(
      db.query(
        `insert into public.authz_user_group_module_roles (group_id, module_code, role_code)
         values ($1::uuid, 'crm', 'CRM_BOGUS_ROLE')`,
        [agentGroupId],
      ),
      (err) => err?.code === "23514",
      "invalid CRM module role must be rejected by authz_user_group_module_roles_domain_chk",
    );

    // Check crm_resolve_actor_access across every actor type
    const accAgent = await rpcOn(db, "crm_resolve_actor_access", [actors.agent1.auth, actors.agent1.app], CASTS.resolve);
    assert.deepEqual(accAgent, {
      can_access: true,
      is_full_admin: false,
      is_telesale: false,
      roles: ["CRM_AGENT"],
      can_operate_leads: true,
      can_self_claim_queue: false,
      can_manage_crm: false,
      can_resolve_disputes: false,
      can_admin_crm: false,
      can_view_bod_analytics: false,
      is_branch_scoped_manager: false,
      managed_branch_ids: [],
      managed_branches: [],
      actor_person_id: actors.agent1.personId,
    });

    const accMgr = await rpcOn(db, "crm_resolve_actor_access", [actors.manager.auth, actors.manager.app], CASTS.resolve);
    assert.deepEqual(accMgr, {
      can_access: true,
      is_full_admin: false,
      is_telesale: false,
      roles: ["CRM_MANAGER"],
      can_operate_leads: true,
      can_self_claim_queue: true,
      can_manage_crm: true,
      can_resolve_disputes: true,
      can_admin_crm: false,
      can_view_bod_analytics: true,
      is_branch_scoped_manager: false,
      managed_branch_ids: [],
      managed_branches: [],
      actor_person_id: actors.manager.personId,
    });

    const accCrmAdmin = await rpcOn(db, "crm_resolve_actor_access", [actors.crmAdmin.auth, actors.crmAdmin.app], CASTS.resolve);
    assert.deepEqual(accCrmAdmin, {
      can_access: true,
      is_full_admin: false,
      is_telesale: false,
      roles: ["CRM_ADMIN"],
      can_operate_leads: true,
      can_self_claim_queue: true,
      can_manage_crm: true,
      can_resolve_disputes: true,
      can_admin_crm: true,
      can_view_bod_analytics: true,
      is_branch_scoped_manager: false,
      managed_branch_ids: [],
      managed_branches: [],
      actor_person_id: actors.crmAdmin.personId,
    });

    const accBod = await rpcOn(db, "crm_resolve_actor_access", [actors.bodViewer.auth, actors.bodViewer.app], CASTS.resolve);
    assert.deepEqual(accBod, {
      can_access: true,
      is_full_admin: false,
      is_telesale: false,
      roles: ["CRM_BOD_VIEWER"],
      can_operate_leads: false,
      can_self_claim_queue: false,
      can_manage_crm: false,
      can_resolve_disputes: false,
      can_admin_crm: false,
      can_view_bod_analytics: true,
      is_branch_scoped_manager: false,
      managed_branch_ids: [],
      managed_branches: [],
      actor_person_id: null,
    });

    const accOwner = await rpcOn(db, "crm_resolve_actor_access", [OWNER.auth, OWNER.app], CASTS.resolve);
    assert.equal(accOwner.can_access, true);
    assert.equal(accOwner.is_full_admin, true);
    assert.equal(accOwner.can_operate_leads, true);
    assert.equal(accOwner.can_manage_crm, true);
    assert.equal(accOwner.can_admin_crm, true);
    assert.equal(accOwner.can_view_bod_analytics, true);

    for (const [label, deniedActor] of [
      ["ungranted", actors.ungranted],
      ["disabled", actors.disabled],
      ["partner", actors.partner],
      ["workerPortal", actors.workerPortal],
    ]) {
      const acc = await rpcOn(db, "crm_resolve_actor_access", [deniedActor.auth, deniedActor.app], CASTS.resolve);
      assert.equal(acc.can_access, false, `${label} must have can_access=false`);
      assert.deepEqual(acc.roles, [], `${label} must have empty roles`);
      assert.equal(acc.can_operate_leads, false);
      assert.equal(acc.can_view_bod_analytics, false);
    }

    // Disabled / Partner / Worker Portal fail closed (42501) on operational RPCs; ungranted fails PT403
    for (const extActor of [actors.disabled, actors.partner, actors.workerPortal]) {
      await expectRpcError(db, "crm_get_policy_and_presets_v1", [extActor.auth, extActor.app], CASTS.getPolicy, "42501");
      await expectRpcError(
        db,
        "crm_get_analytics_summary_v1",
        [extActor.auth, extActor.app, null, null, null, null, null],
        CASTS.analytics,
        "42501",
      );
    }
    await expectRpcError(
      db,
      "crm_get_policy_and_presets_v1",
      [actors.ungranted.auth, actors.ungranted.app],
      CASTS.getPolicy,
      "PT403",
      /CRM_FORBIDDEN/,
    );
    await expectRpcError(
      db,
      "crm_get_analytics_summary_v1",
      [actors.ungranted.auth, actors.ungranted.app, null, null, null, null, null],
      CASTS.analytics,
      "PT403",
      /CRM_FORBIDDEN/,
    );

    // CRM_BOD_VIEWER: allowed on analytics & non-PII policy/campaigns, DENIED PT403 on all PII/operate/manage/admin RPCs
    const bodSummary = await rpcOn(
      db,
      "crm_get_analytics_summary_v1",
      [actors.bodViewer.auth, actors.bodViewer.app, null, null, null, null, null],
      CASTS.analytics,
    );
    assert.equal(bodSummary.funnel.total_cycles, 0);
    await rpcOn(db, "crm_get_policy_and_presets_v1", [actors.bodViewer.auth, actors.bodViewer.app], CASTS.getPolicy);
    await rpcOn(db, "crm_list_campaigns_v1", [actors.bodViewer.auth, actors.bodViewer.app, false, null], CASTS.listCampaigns);

    await expectRpcError(db, "crm_get_today_workspace_v1", [actors.bodViewer.auth, actors.bodViewer.app], CASTS.todayWorkspace, "PT403");
    await expectRpcError(
      db,
      "crm_list_care_cycles_v1",
      [actors.bodViewer.auth, actors.bodViewer.app, null, null, null, null, null, null, null, null, false, false, false, 1, 20],
      CASTS.listCycles,
      "PT403",
    );
    await expectRpcError(
      db,
      "crm_get_care_cycle_detail_v1",
      [actors.bodViewer.auth, actors.bodViewer.app, nextUuid()],
      CASTS.cycleDetail,
      "PT403",
    );
    await expectRpcError(
      db,
      "crm_create_manual_lead_v1",
      [actors.bodViewer.auth, actors.bodViewer.app, "Test", "0910000001", "MANUAL", null, null, null, null, null, null, null, null, true, false, nextIdem("bod")],
      CASTS.createManual,
      "PT403",
    );
    await expectRpcError(
      db,
      "crm_list_reconcile_queue_v1",
      [actors.bodViewer.auth, actors.bodViewer.app, "PENDING_RECONCILE", 1, 20],
      CASTS.listReconcile,
      "PT403",
    );
    await expectRpcError(
      db,
      "crm_list_offboarding_candidates_v1",
      [actors.bodViewer.auth, actors.bodViewer.app, null, null, null, null, null, null, 1, 20],
      CASTS.listOffboarding,
      "PT403",
    );
    await expectRpcError(
      db,
      "crm_update_policy_settings_v1",
      [actors.bodViewer.auth, actors.bodViewer.app, 1, 30, 7, 7, 24, 14, 30, ["sa thải"], true, "forbidden", nextIdem("bodpol")],
      CASTS.updatePolicy,
      "PT403",
    );

    // Manager denied ADMIN RPC, Agent denied MANAGE & BOD_ANALYTICS RPCs
    await expectRpcError(
      db,
      "crm_update_policy_settings_v1",
      [actors.manager.auth, actors.manager.app, 1, 30, 7, 7, 24, 14, 30, ["sa thải"], true, "mgr forbidden", nextIdem("mgrpol")],
      CASTS.updatePolicy,
      "PT403",
    );
    await expectRpcError(
      db,
      "crm_list_reconcile_queue_v1",
      [actors.agent1.auth, actors.agent1.app, "PENDING_RECONCILE", 1, 20],
      CASTS.listReconcile,
      "PT403",
    );
    await expectRpcError(
      db,
      "crm_list_offboarding_candidates_v1",
      [actors.agent1.auth, actors.agent1.app, null, null, null, null, null, null, 1, 20],
      CASTS.listOffboarding,
      "PT403",
    );
    await expectRpcError(
      db,
      "crm_enqueue_offboarding_candidates_v1",
      [actors.agent1.auth, actors.agent1.app, [nextUuid()], false, null, null, null, nextIdem("agtoff")],
      CASTS.enqueueOffboarding,
      "PT403",
    );
    await expectRpcError(
      db,
      "crm_get_analytics_summary_v1",
      [actors.agent1.auth, actors.agent1.app, null, null, null, null, null],
      CASTS.analytics,
      "PT403",
    );

    // Unified Pool: allow_agent_self_claim_queue is always forced false & AGENT CLAIM raises PT403 CRM_FORBIDDEN
    const polOff = await rpcOn(
      db,
      "crm_update_policy_settings_v1",
      [
        actors.crmAdmin.auth, actors.crmAdmin.app, 1,
        30, 7, 7, 24, 14, 30,
        ["sa thải", "kỷ luật", "bỏ vị trí"],
        false,
        "Tắt tự nhận lead tạm thời",
        nextIdem("poloff"),
      ],
      CASTS.updatePolicy,
    );
    assert.equal(polOff.policy.version, 2);
    assert.equal(polOff.policy.allow_agent_self_claim_queue, false);

    const accAgentNoClaim = await rpcOn(db, "crm_resolve_actor_access", [actors.agent1.auth, actors.agent1.app], CASTS.resolve);
    assert.equal(accAgentNoClaim.can_self_claim_queue, false);

    await expectRpcError(
      db,
      "crm_assign_or_claim_cycles_v1",
      [actors.agent1.auth, actors.agent1.app, "CLAIM", null, null, 1, null, nextIdem("claimdis")],
      CASTS.assignClaim,
      "PT403",
      /CRM_FORBIDDEN/,
    );

    // Passing allow_agent_self_claim_queue = true via Full Admin OWNER still forces false under Unified Pool
    const polOn = await rpcOn(
      db,
      "crm_update_policy_settings_v1",
      [
        OWNER.auth, OWNER.app, 2,
        30, 7, 7, 24, 14, 30,
        ["sa thải", "kỷ luật", "bỏ vị trí"],
        true,
        "Cố bật lại tự nhận lead (bị ép false)",
        nextIdem("polon"),
      ],
      CASTS.updatePolicy,
    );
    assert.equal(polOn.policy.version, 3);
    assert.equal(polOn.policy.allow_agent_self_claim_queue, false);
    const accAgentStillNoClaim = await rpcOn(db, "crm_resolve_actor_access", [actors.agent1.auth, actors.agent1.app], CASTS.resolve);
    assert.equal(accAgentStillNoClaim.can_self_claim_queue, false);
  });

  it("2. (b) Web hrpartner.vn Quick-Apply -> CRM QUEUED, merge, protection window touch, expired requeue, DNC reapply & silenced bell", async () => {
    const phone1 = "0912345601";
    const name1 = "Nguyễn Thị Lan Anh";
    knownPiiTokens.add(phone1);
    knownPiiTokens.add(name1);

    // 1. New Quick-Apply creates QUEUED/NEW cycle + sets read_at IS NOT NULL + silenced bell
    const app1 = await rpcOn(db, "recruitment_post_public_portal_apply_v1", [slug1, name1, "+84 912 345 601", nextIdem("web1")], CASTS.webApply);
    assert.equal(app1.status, "ACCEPTED");
    assert.equal(app1.idempotent_replay, false);

    const { rows: [a1Row] } = await db.query(
      "select read_at from public.recruitment_job_applications where application_id = $1::uuid",
      [app1.application_id],
    );
    assert.ok(a1Row?.read_at, "quick-apply must set read_at IS NOT NULL");

    const bell = await rpcOn(db, "recruitment_job_application_notifications_v1", [pmActor.auth, pmActor.app, 10], CASTS.webNotif);
    assert.deepEqual(bell, { unread_count: 0, items: [] });

    // CRM_AGENT sees 0 QUEUED leads (MINE-only); CRM_MANAGER sees the QUEUED lead
    const listedAgentQueued = await rpcOn(
      db,
      "crm_list_care_cycles_v1",
      [actors.agent1.auth, actors.agent1.app, "QUEUED", "NEW", "WEB_PORTAL", null, "PROJ_CRM_1", null, null, "lan anh", false, false, false, 1, 20],
      CASTS.listCycles,
    );
    assert.equal(listedAgentQueued.pagination.total_count, 0);

    const listed1 = await rpcOn(
      db,
      "crm_list_care_cycles_v1",
      [actors.manager.auth, actors.manager.app, "QUEUED", "NEW", "WEB_PORTAL", null, "PROJ_CRM_1", null, null, "lan anh", false, false, false, 1, 20],
      CASTS.listCycles,
    );
    assert.equal(listed1.pagination.total_count, 1);
    const cycle1Id = listed1.items[0].care_cycle_id;
    const contact1Id = listed1.items[0].contact_id;

    // 2. Second apply to another brief merges into the SAME QUEUED cycle (Agent blocked PT403 on QUEUED detail)
    const app2 = await rpcOn(db, "recruitment_post_public_portal_apply_v1", [slug2, name1, phone1, nextIdem("web2")], CASTS.webApply);
    assert.equal(app2.status, "ACCEPTED");

    await expectRpcError(
      db,
      "crm_get_care_cycle_detail_v1",
      [actors.agent1.auth, actors.agent1.app, cycle1Id],
      CASTS.cycleDetail,
      "PT403",
      /CRM_FORBIDDEN/,
    );
    const detailMerged = await rpcOn(db, "crm_get_care_cycle_detail_v1", [actors.manager.auth, actors.manager.app, cycle1Id], CASTS.cycleDetail);
    assert.equal(detailMerged.cycle.queue_state, "QUEUED");
    assert.equal(detailMerged.cycle.target_brief_id, brief2Id);
    assert.equal(detailMerged.cycle.target_project_id, "PROJ_CRM_2");
    assert.equal(detailMerged.lead_sources.length, 2);

    // 3. Agent CLAIM is PT403; Manager assigns cycle to Agent 1 -> ASSIGNED within dynamic protection window
    await expectRpcError(
      db,
      "crm_assign_or_claim_cycles_v1",
      [actors.agent1.auth, actors.agent1.app, "CLAIM", [cycle1Id], null, 1, null, nextIdem("claim1_deny")],
      CASTS.assignClaim,
      "PT403",
      /CRM_FORBIDDEN/,
    );
    const assigned = await rpcOn(
      db,
      "crm_assign_or_claim_cycles_v1",
      [actors.manager.auth, actors.manager.app, "ASSIGN", [cycle1Id], actors.agent1.app, 1, "Giao MKT 1", nextIdem("claim1")],
      CASTS.assignClaim,
    );
    assert.equal(assigned.affected_count, 1);

    // Set a far-future next_action_due_at via an outbound attempt
    const futureDue = new Date(Date.now() + 7 * 86400_000).toISOString();
    const att1 = await rpcOn(
      db,
      "crm_record_contact_attempt_v1",
      [
        actors.agent1.auth, actors.agent1.app, cycle1Id, 3,
        "CALL", "OUTBOUND", "CONNECTED_CALLBACK", true,
        "Hẹn gọi lại tuần sau", futureDue, null, null, null, false, null, nextIdem("att1"),
      ],
      CASTS.recordAttempt,
    );
    assert.equal(att1.stage, "CONTACTING");

    await rpcOn(db, "recruitment_post_public_portal_apply_v1", [slug1, name1, phone1, nextIdem("web3")], CASTS.webApply);
    const detailInbound = await rpcOn(db, "crm_get_care_cycle_detail_v1", [actors.agent1.auth, actors.agent1.app, cycle1Id], CASTS.cycleDetail);
    assert.equal(detailInbound.cycle.queue_state, "ASSIGNED");
    assert.equal(detailInbound.cycle.assigned_app_user_id, actors.agent1.app);
    assert.equal(detailInbound.cycle.has_new_inbound_touch, true);
    assert.ok(new Date(detailInbound.cycle.next_action_due_at).getTime() < new Date(futureDue).getTime(), "next_action_due_at must be pulled forward");
    assert.equal(detailInbound.lead_sources.length, 3);

    // 4. Expired ASSIGNED cycle requeues to QUEUED when new apply arrives
    const phoneExp = "0912345602";
    const nameExp = "Phạm Văn Hết Hạn";
    knownPiiTokens.add(phoneExp);
    knownPiiTokens.add(nameExp);
    await rpcOn(db, "recruitment_post_public_portal_apply_v1", [slug1, nameExp, phoneExp, nextIdem("webexp1")], CASTS.webApply);
    const expList = await rpcOn(
      db,
      "crm_list_care_cycles_v1",
      [actors.manager.auth, actors.manager.app, "QUEUED", null, null, null, null, null, null, phoneExp, false, false, false, 1, 10],
      CASTS.listCycles,
    );
    const expCycleId = expList.items[0].care_cycle_id;
    await rpcOn(
      db,
      "crm_assign_or_claim_cycles_v1",
      [actors.manager.auth, actors.manager.app, "ASSIGN", [expCycleId], actors.agent1.app, 1, "Giao thử", nextIdem("asgexp")],
      CASTS.assignClaim,
    );
    // Backdate assigned_at & created_at past 30d lead_protection_window_days
    await db.query(
      `update public.crm_care_cycles
          set assigned_at = now() - interval '45 days',
              created_at = now() - interval '45 days',
              last_meaningful_touch_at = null
        where care_cycle_id = $1::uuid`,
      [expCycleId],
    );
    await rpcOn(db, "recruitment_post_public_portal_apply_v1", [slug2, nameExp, phoneExp, nextIdem("webexp2")], CASTS.webApply);
    const expDetail = await rpcOn(db, "crm_get_care_cycle_detail_v1", [actors.manager.auth, actors.manager.app, expCycleId], CASTS.cycleDetail);
    assert.equal(expDetail.cycle.queue_state, "QUEUED");
    assert.equal(expDetail.cycle.stage, "NEW");
    assert.equal(expDetail.cycle.assigned_app_user_id, null);
    assert.equal(expDetail.cycle.has_new_inbound_touch, true);

    // 5. DNC contact re-applying via Quick-Apply sets reapplied_after_dnc = true & enqueues QUEUED
    // Agent cannot close/DNC directly (PT403); Manager performs DNC closure
    await expectRpcError(
      db,
      "crm_record_contact_attempt_v1",
      [
        actors.agent1.auth, actors.agent1.app, cycle1Id, detailInbound.cycle.version,
        "CALL", "OUTBOUND", "CONNECTED_DO_NOT_CONTACT", true,
        "Ứng viên yêu cầu không làm phiền", null, null, "DO_NOT_CONTACT", null, true, "Khách từ chối liên hệ", nextIdem("dnc1_deny"),
      ],
      CASTS.recordAttempt,
      "PT403",
      /CRM_FORBIDDEN/,
    );
    const dncClose = await rpcOn(
      db,
      "crm_record_contact_attempt_v1",
      [
        actors.manager.auth, actors.manager.app, cycle1Id, detailInbound.cycle.version,
        "CALL", "OUTBOUND", "CONNECTED_DO_NOT_CONTACT", true,
        "Ứng viên yêu cầu không làm phiền", null, null, "DO_NOT_CONTACT", null, true, "Khách từ chối liên hệ", nextIdem("dnc1"),
      ],
      CASTS.recordAttempt,
    );
    assert.equal(dncClose.queue_state, "CLOSED");
    assert.equal(dncClose.stage, "CLOSED_NO_CONVERT");
    assert.equal(dncClose.do_not_contact, true);

    await rpcOn(db, "recruitment_post_public_portal_apply_v1", [slug1, name1, phone1, nextIdem("webdnc")], CASTS.webApply);
    const dncReappliedList = await rpcOn(
      db,
      "crm_list_care_cycles_v1",
      [actors.manager.auth, actors.manager.app, "QUEUED", null, null, null, null, null, null, phone1, false, false, true, 1, 10],
      CASTS.listCycles,
    );
    assert.equal(dncReappliedList.pagination.total_count, 1);
    assert.equal(dncReappliedList.items[0].contact_id, contact1Id);
    assert.notEqual(dncReappliedList.items[0].care_cycle_id, cycle1Id, "must open a fresh QUEUED cycle after CLOSED DNC cycle");
    assert.equal(dncReappliedList.items[0].reapplied_after_dnc, true);
    assert.equal(dncReappliedList.items[0].do_not_contact, true);
  });

  it("3. (c) n8n Bot OA/FB ingest: replay, PT409 conflict, dynamic protection window, DNC, campaign lookup & text desired_project_id", async () => {
    const camp = await rpcOn(
      db,
      "crm_upsert_campaign_v1",
      [
        actors.manager.auth, actors.manager.app, null, null,
        "ZALO_Q4_2026", "Chiến dịch Zalo OA Q4", "ZALO_OA",
        "PROJ_CRM_1", parkId, actors.manager.app, true, nextIdem("camp1"),
      ],
      CASTS.upsertCampaign,
    );
    assert.equal(camp.code, "ZALO_Q4_2026");

    const phoneExt = "0934567801";
    const nameExt = "Trần Minh Quân";
    knownPiiTokens.add(phoneExt);
    knownPiiTokens.add(nameExt);

    const extKey1 = nextIdem("zalo_oa_lead");
    const ing1 = await rpcOn(
      db,
      "crm_ingest_external_lead_v1",
      [
        extKey1, "ZALO_OA", nameExt, "+84 934-567.801",
        "ZALO_Q4_2026", "PROJ_CRM_1", parkId, provinceId,
        "KCN Quế Võ", "Muốn đi làm ca ngày", 1997, "MALE",
        "zalo_uid_001", JSON.stringify({ oa_id: "oa_99" }),
      ],
      CASTS.ingestExternal,
    );
    assert.equal(ing1.replayed, false);
    assert.equal(ing1.queue_state, "QUEUED");
    assert.equal(ing1.stage, "NEW");
    assert.equal(ing1.dedup_outcome, "NEW_CONTACT_AND_CYCLE");

    // Idempotent replay with same key & normalized payload -> replayed: true
    const ing1Replay = await rpcOn(
      db,
      "crm_ingest_external_lead_v1",
      [
        extKey1, "ZALO_OA", "  Trần   Minh   Quân ", phoneExt,
        "ZALO_Q4_2026", "PROJ_CRM_1", parkId, provinceId,
        "KCN Quế Võ", "Muốn đi làm ca ngày", 1997, "MALE",
        "zalo_uid_001", JSON.stringify({ oa_id: "oa_99" }),
      ],
      CASTS.ingestExternal,
    );
    assert.equal(ing1Replay.replayed, true);
    assert.equal(ing1Replay.contact_id, ing1.contact_id);
    assert.equal(ing1Replay.care_cycle_id, ing1.care_cycle_id);
    assert.equal(ing1Replay.lead_source_id, ing1.lead_source_id);

    // Same idempotency key with conflicting payload -> PT409 IDEMPOTENCY_CONFLICT
    await expectRpcError(
      db,
      "crm_ingest_external_lead_v1",
      [
        extKey1, "ZALO_OA", "Người Khác Hoàn Toàn", phoneExt,
        "ZALO_Q4_2026", "PROJ_CRM_1", parkId, provinceId,
        null, null, null, null, null, "{}",
      ],
      CASTS.ingestExternal,
      "PT409",
      /IDEMPOTENCY_CONFLICT/,
    );

    // Invalid desired_project_id -> PT400
    await expectRpcError(
      db,
      "crm_ingest_external_lead_v1",
      [
        nextIdem("bad_proj"), "FACEBOOK", "Test Bad Project", "0934567899",
        null, "NONEXISTENT_PROJ", null, null, null, null, null, null, null, "{}",
      ],
      CASTS.ingestExternal,
      "PT400",
    );

    // Verify campaign lookup linked campaign_id and desired_project_id stored on contact
    const extDetail = await rpcOn(db, "crm_get_care_cycle_detail_v1", [actors.manager.auth, actors.manager.app, ing1.care_cycle_id], CASTS.cycleDetail);
    assert.equal(extDetail.contact.desired_project_id, "PROJ_CRM_1");
    assert.equal(extDetail.lead_sources[0].campaign_id, camp.campaign_id);
    assert.equal(extDetail.lead_sources[0].campaign_code, "ZALO_Q4_2026");

    // Assign to agent1 -> inbound FB lead within protection window keeps owner; expired window requeues
    await rpcOn(
      db,
      "crm_assign_or_claim_cycles_v1",
      [actors.manager.auth, actors.manager.app, "ASSIGN", [ing1.care_cycle_id], actors.agent1.app, 1, "Giao MKT 1", nextIdem("asgext")],
      CASTS.assignClaim,
    );
    const ing2 = await rpcOn(
      db,
      "crm_ingest_external_lead_v1",
      [
        nextIdem("fb_within_win"), "FACEBOOK", nameExt, phoneExt,
        "UNKNOWN_CAMP_CODE", "PROJ_CRM_2", null, null,
        null, "Hỏi thêm ca đêm", null, null, "fb_lead_2", "{}",
      ],
      CASTS.ingestExternal,
    );
    assert.equal(ing2.queue_state, "ASSIGNED");
    assert.equal(ing2.dedup_outcome, "ATTACHED_TO_ASSIGNED_CYCLE");
    assert.equal(ing2.care_cycle_id, ing1.care_cycle_id);

    const detailAfterFb = await rpcOn(db, "crm_get_care_cycle_detail_v1", [actors.agent1.auth, actors.agent1.app, ing1.care_cycle_id], CASTS.cycleDetail);
    assert.equal(detailAfterFb.cycle.assigned_app_user_id, actors.agent1.app);
    assert.equal(detailAfterFb.cycle.has_new_inbound_touch, true);
    assert.equal(
      detailAfterFb.lead_sources.find((s) => s.lead_source_id === ing2.lead_source_id)?.raw_context?.unmatched_campaign_code,
      "UNKNOWN_CAMP_CODE",
    );

    // Expire cycle past protection window -> next OA lead requeues to QUEUED
    await db.query(
      `update public.crm_care_cycles
          set assigned_at = now() - interval '40 days',
              created_at = now() - interval '40 days',
              last_meaningful_touch_at = null
        where care_cycle_id = $1::uuid`,
      [ing1.care_cycle_id],
    );
    const ing3 = await rpcOn(
      db,
      "crm_ingest_external_lead_v1",
      [
        nextIdem("oa_after_exp"), "ZALO_OA", nameExt, phoneExt,
        "ZALO_Q4_2026", "PROJ_CRM_1", null, null, null, null, null, null, null, "{}",
      ],
      CASTS.ingestExternal,
    );
    assert.equal(ing3.queue_state, "QUEUED");
    assert.equal(ing3.dedup_outcome, "REQUEUED_EXPIRED_ASSIGNED_CYCLE");

    // DNC contact receiving external lead -> reapplied_after_dnc = true & QUEUED
    const ingDnc = await rpcOn(
      db,
      "crm_ingest_external_lead_v1",
      [
        nextIdem("fb_dnc_reapply"), "FACEBOOK", "Nguyễn Thị Lan Anh", "0912345601",
        null, "PROJ_CRM_1", null, null, null, null, null, null, null, "{}",
      ],
      CASTS.ingestExternal,
    );
    assert.equal(ingDnc.reapplied_after_dnc, true);
    assert.equal(ingDnc.queue_state, "QUEUED");
  });

  it("4. (d) 3-Tier Conversion Engine (Tier 1/2/3), Manager APPROVE/REJECT, void/delete rollback, immutable recruiter_id & BOD 0-PII", async () => {
    const assertRecruiterUnchanged = async (entryId, label) => {
      const { rows: [r] } = await db.query(
        "select recruiter_id::text from public.direct_entries where entry_id = $1::uuid",
        [entryId],
      );
      assert.equal(r?.recruiter_id, recOriginId, `${label}: direct_entries.recruiter_id must remain 100% unchanged`);
    };

    // --- TIER 1: worker_id link -> PENDING attaches candidate_entry_id -> CONFIRMED closes cycle -> VOID rolls back ---
    const t1Lead = await rpcOn(
      db,
      "crm_create_manual_lead_v1",
      [
        actors.agent1.auth, actors.agent1.app, "Vũ Hoàng Nam", "0971000001",
        "MANUAL", null, "PROJ_CRM_1", parkId, provinceId,
        null, "Tier 1 test", 1995, "MALE", true, false, nextIdem("t1lead"),
      ],
      CASTS.createManual,
    );
    const w1 = await createWorkerProfile({ displayName: "Vũ Hoàng Nam", phone: "0971000001", cccd: "079200001111" });
    const t1Link = await rpcOn(
      db,
      "crm_link_tier1_worker_conversion_v1",
      [actors.agent1.auth, actors.agent1.app, t1Lead.care_cycle_id, w1.workerId, "PROJ_CRM_1", "Đã tạo hồ sơ NLD", nextIdem("t1link")],
      CASTS.linkTier1,
    );
    assert.equal(t1Link.conversion_status, "WAITING_ENTRY");
    assert.equal(t1Link.cycle_stage, "PENDING_INTAKE");

    // Submit PENDING intake entry -> trigger attaches candidate_entry_id, stays WAITING_ENTRY
    const e1 = await createSubmittedEntry({
      projectId: "PROJ_CRM_1",
      displayName: "Vũ Hoàng Nam",
      phone: "0971000001",
      cccd: w1.cccd,
      workerId: w1.workerId,
      intakeStatus: "PENDING",
    });
    await assertRecruiterUnchanged(e1.entryId, "Tier1 PENDING");

    const { rows: [cv1Pending] } = await db.query(
      "select status, match_tier, entry_id::text, candidate_entry_id::text from public.crm_conversions where conversion_id = $1::uuid",
      [t1Link.conversion_id],
    );
    assert.equal(cv1Pending.status, "WAITING_ENTRY");
    assert.equal(cv1Pending.entry_id, null);
    assert.equal(cv1Pending.candidate_entry_id, e1.entryId);

    // Confirm intake -> trigger flips to CONFIRMED, sets entry_id, closes care cycle as CONVERTED
    await db.query(
      `update public.direct_entries
          set intake_confirmation_status = 'CONFIRMED',
              intake_confirmed_at = now(),
              version = version + 1
        where entry_id = $1::uuid`,
      [e1.entryId],
    );
    await assertRecruiterUnchanged(e1.entryId, "Tier1 CONFIRMED");

    const d1Conf = await rpcOn(db, "crm_get_care_cycle_detail_v1", [actors.agent1.auth, actors.agent1.app, t1Lead.care_cycle_id], CASTS.cycleDetail);
    assert.equal(d1Conf.cycle.queue_state, "CLOSED");
    assert.equal(d1Conf.cycle.stage, "CONVERTED");
    assert.equal(d1Conf.conversions[0].status, "CONFIRMED");
    assert.equal(d1Conf.conversions[0].match_tier, "TIER1_WORKER_ID");
    assert.equal(d1Conf.conversions[0].entry_id, e1.entryId);
    assert.ok(d1Conf.conversions[0].confirmed_at);

    // Void confirmed entry -> rolls back conversion to WAITING_ENTRY & reopens care cycle to INTERVIEW_SCHEDULED
    const voidReasonId = nextUuid();
    await db.query(
      "insert into public.direct_entry_restricted_reasons (reason_id, actor_user_id, reason_text) values ($1::uuid, $2::uuid, 'Void Tier1 test')",
      [voidReasonId, OWNER.app],
    );
    await db.query(
      `update public.direct_entries
          set voided_at = now(),
              voided_by_user_id = $2::uuid,
              void_reason_id = $3::uuid,
              version = version + 1
        where entry_id = $1::uuid`,
      [e1.entryId, OWNER.app, voidReasonId],
    );
    await assertRecruiterUnchanged(e1.entryId, "Tier1 VOIDED");

    const d1Void = await rpcOn(db, "crm_get_care_cycle_detail_v1", [actors.agent1.auth, actors.agent1.app, t1Lead.care_cycle_id], CASTS.cycleDetail);
    assert.equal(d1Void.cycle.queue_state, "ASSIGNED");
    assert.equal(d1Void.cycle.stage, "PENDING_INTAKE");
    assert.equal(d1Void.cycle.closed_at, null);
    assert.equal(d1Void.conversions[0].status, "WAITING_ENTRY");
    assert.equal(d1Void.conversions[0].entry_id, null);
    assert.equal(d1Void.conversions[0].confirmed_at, null);

    // --- Step 3 INTERVIEW appointment does NOT create conversion protection or auto-convert on entry ---
    const t2Lead = await rpcOn(
      db,
      "crm_create_manual_lead_v1",
      [
        actors.agent1.auth, actors.agent1.app, "Bùi Thị Hạnh", "0972000002",
        "MANUAL", null, "PROJ_CRM_1", parkId, provinceId,
        null, "Step 3 no protection test", 1998, "FEMALE", true, false, nextIdem("t2lead"),
      ],
      CASTS.createManual,
    );
    const appt2 = await rpcOn(
      db,
      "crm_upsert_appointment_v1",
      [
        actors.agent1.auth, actors.agent1.app, t2Lead.care_cycle_id, null, null,
        "INTERVIEW", "SCHEDULED", new Date().toISOString(),
        "PROJ_CRM_1", parkId, null, "Hẹn phỏng vấn", nextIdem("appt2"),
      ],
      CASTS.upsertAppt,
    );
    assert.equal(appt2.conversion_id, null, "Step 3 INTERVIEW must NOT create crm_conversions row");
    assert.equal(appt2.conversion_status, null, "Step 3 INTERVIEW must NOT open conversion protection");
    assert.equal(appt2.cycle_stage, "INTERVIEW_SCHEDULED");

    const w2 = await createWorkerProfile({ displayName: "Bùi Thị Hạnh", phone: "0972000002", cccd: "079200002222" });
    const plus2Days = await addDaysVn(todayVn, 2);
    const e2 = await createSubmittedEntry({
      projectId: "PROJ_CRM_1",
      displayName: "Bùi Thị Hạnh",
      phone: "0972000002",
      cccd: w2.cccd,
      workerId: w2.workerId,
      firstWorkDate: plus2Days,
      intakeStatus: "CONFIRMED",
    });
    await assertRecruiterUnchanged(e2.entryId, "Step 3 no auto match");

    const d2Check = await rpcOn(db, "crm_get_care_cycle_detail_v1", [actors.agent1.auth, actors.agent1.app, t2Lead.care_cycle_id], CASTS.cycleDetail);
    assert.equal(d2Check.contact.worker_id, null, "Step 3 must NOT auto-link contact.worker_id on entry submission");
    assert.equal(d2Check.cycle.queue_state, "ASSIGNED");
    assert.equal(d2Check.cycle.stage, "INTERVIEW_SCHEDULED");
    assert.equal(d2Check.conversions.length, 0);

    // --- TIER 3A (Step-4 mismatch): Step-4 handoff targeting PROJ_CRM_2 vs entry on PROJ_CRM_1 -> PENDING_RECONCILE -> Manager APPROVE ---
    const { rows: [campRow] } = await db.query(
      "select campaign_id::text from public.crm_campaigns where code = 'ZALO_Q4_2026'",
    );
    const t3aLead = await rpcOn(
      db,
      "crm_create_manual_lead_v1",
      [
        actors.agent1.auth, actors.agent1.app, "Hoàng Văn Chung", "0973000003",
        "MANUAL", campRow.campaign_id, "PROJ_CRM_2", parkId, provinceId,
        null, "Dùng chung SĐT vợ chồng", 1994, "MALE", true, true, nextIdem("t3alead"),
      ],
      CASTS.createManual,
    );
    const w3a = await createWorkerProfile({ displayName: "Hoàng Văn Chung", phone: "0973000003", cccd: "079200003333" });
    await rpcOn(
      db,
      "crm_link_tier1_worker_conversion_v1",
      [actors.agent1.auth, actors.agent1.app, t3aLead.care_cycle_id, w3a.workerId, "PROJ_CRM_2", "Bàn giao Step 4 vào PROJ_CRM_2", nextIdem("t3a_step4")],
      CASTS.linkTier1,
    );
    const e3a = await createSubmittedEntry({
      projectId: "PROJ_CRM_1",
      displayName: "Hoàng Văn Chung",
      phone: "0973000003",
      cccd: w3a.cccd,
      workerId: w3a.workerId,
      intakeStatus: "CONFIRMED",
    });
    await assertRecruiterUnchanged(e3a.entryId, "Tier3A PENDING_RECONCILE");

    const qBefore = await rpcOn(db, "crm_list_reconcile_queue_v1", [actors.manager.auth, actors.manager.app, "PENDING_RECONCILE", 1, 20], CASTS.listReconcile);
    const rec3a = qBefore.items.find((it) => it.care_cycle_id === t3aLead.care_cycle_id);
    assert.ok(rec3a, "Step-4 project mismatch conversion must appear in Manager PENDING_RECONCILE queue");
    assert.equal(rec3a.match_tier, "TIER3_MANAGER_RECONCILED");
    assert.equal(rec3a.candidate_entry_id, e3a.entryId);

    const approved3a = await rpcOn(
      db,
      "crm_resolve_reconcile_conversion_v1",
      [
        actors.manager.auth, actors.manager.app, rec3a.conversion_id, rec3a.version,
        "APPROVE", "Đối chiếu đúng ứng viên bàn giao Step 4", null, nextIdem("app3a"),
      ],
      CASTS.resolveReconcile,
    );
    assert.equal(approved3a.status, "CONFIRMED");
    assert.equal(approved3a.entry_id, e3a.entryId);
    await assertRecruiterUnchanged(e3a.entryId, "Tier3A APPROVED");

    const d3aAfter = await rpcOn(db, "crm_get_care_cycle_detail_v1", [actors.manager.auth, actors.manager.app, t3aLead.care_cycle_id], CASTS.cycleDetail);
    assert.equal(d3aAfter.cycle.queue_state, "CLOSED");
    assert.equal(d3aAfter.cycle.stage, "CONVERTED");

    // --- TIER 3B (Step-4 mismatch rejected): Step-4 handoff targeting PROJ_CRM_1 vs entry on PROJ_CRM_2 -> PENDING_RECONCILE -> Manager REJECT ---
    const t3bLead = await rpcOn(
      db,
      "crm_create_manual_lead_v1",
      [
        actors.agent2.auth, actors.agent2.app, "Đặng Thị Quỳnh Như", "0974000004",
        "MANUAL", null, "PROJ_CRM_1", parkId, provinceId,
        null, "Khác dự án khi đi làm", 1999, "FEMALE", true, false, nextIdem("t3blead"),
      ],
      CASTS.createManual,
    );
    knownPiiTokens.add("Đặng Thị Quỳnh Như");
    knownPiiTokens.add("0974000004");
    const w3b = await createWorkerProfile({ displayName: "Đặng Thị Quỳnh Như", phone: "0974000004", cccd: "079200004444" });
    await rpcOn(
      db,
      "crm_link_tier1_worker_conversion_v1",
      [actors.agent2.auth, actors.agent2.app, t3bLead.care_cycle_id, w3b.workerId, "PROJ_CRM_1", "Bàn giao Step 4 vào PROJ_CRM_1", nextIdem("t3b_step4")],
      CASTS.linkTier1,
    );
    const e3b = await createSubmittedEntry({
      projectId: "PROJ_CRM_2",
      displayName: "Đặng Thị Quỳnh Như",
      phone: "0974000004",
      cccd: w3b.cccd,
      workerId: w3b.workerId,
      firstWorkDate: todayVn,
      intakeStatus: "CONFIRMED",
    });
    await assertRecruiterUnchanged(e3b.entryId, "Tier3B PENDING_RECONCILE");

    const q3b = await rpcOn(db, "crm_list_reconcile_queue_v1", [actors.manager.auth, actors.manager.app, "PENDING_RECONCILE", 1, 20], CASTS.listReconcile);
    const rec3b = q3b.items.find((it) => it.care_cycle_id === t3bLead.care_cycle_id);
    assert.ok(rec3b, "Step-4 project mismatch must appear in PENDING_RECONCILE queue");
    assert.equal(rec3b.match_tier, "TIER3_MANAGER_RECONCILED");
    assert.equal(rec3b.candidate_entry_id, e3b.entryId);

    const rejected3b = await rpcOn(
      db,
      "crm_resolve_reconcile_conversion_v1",
      [
        actors.manager.auth, actors.manager.app, rec3b.conversion_id, rec3b.version,
        "REJECT", "Không ghi nhận chuyển đổi", null, nextIdem("rej3b"),
      ],
      CASTS.resolveReconcile,
    );
    assert.equal(rejected3b.status, "REJECTED");
    await assertRecruiterUnchanged(e3b.entryId, "Tier3B REJECTED");

    const d3bAfter = await rpcOn(db, "crm_get_care_cycle_detail_v1", [actors.agent2.auth, actors.agent2.app, t3bLead.care_cycle_id], CASTS.cycleDetail);
    assert.equal(d3bAfter.cycle.queue_state, "CLOSED", "rejected Step-4 PENDING_INTAKE reconciliation closes the care cycle");
    assert.equal(d3bAfter.cycle.stage, "CLOSED_NO_CONVERT");
    assert.equal(d3bAfter.cycle.close_reason_code, "RECONCILE_REJECTED");

    // --- BOD Viewer 0-PII Analytics Verification with populated PII data ---
    const bodAnalytics = await rpcOn(
      db,
      "crm_get_analytics_summary_v1",
      [actors.bodViewer.auth, actors.bodViewer.app, null, null, null, null, null],
      CASTS.analytics,
    );
    assert.ok(bodAnalytics.funnel.total_cycles >= 6);
    assert.equal(bodAnalytics.funnel.converted_count, 1, "only approved Tier 3A conversion remains confirmed");
    assert.ok(bodAnalytics.by_source_channel.length >= 3);
    assert.ok(bodAnalytics.by_campaign.length >= 1);
    assert.equal(bodAnalytics.by_campaign.find((c) => c.campaign_code === "ZALO_Q4_2026")?.converted_count, 1);
    assert.ok(bodAnalytics.by_mkt_staff.length >= 1);
    assert.ok(bodAnalytics.by_project.length >= 2);

    const serialized = JSON.stringify(bodAnalytics);
    const serializedNoUuids = serialized.replace(
      /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi,
      "<uuid>",
    );
    assert.equal(/(^|[^0-9])0[0-9]{9,10}([^0-9]|$)/.test(serializedNoUuids), false, "BOD analytics must contain zero phone numbers");
    assert.equal(/[0-9]{12}/.test(serializedNoUuids), false, "BOD analytics must contain zero 12-digit CCCDs");
    for (const badKey of ['"phone"', '"primary_phone"', '"full_name"', '"national_id"', '"cccd"', '"contact_id"', '"worker_id"']) {
      assert.equal(serialized.includes(badKey), false, `BOD analytics must not include PII key ${badKey}`);
    }
    for (const token of knownPiiTokens) {
      assert.equal(serialized.includes(token), false, `BOD analytics leaked PII token: ${token}`);
    }
  });

  it("5. (e) Dynamic offboarding pool, policy OCC + immutable revisions, presets, campaigns, immutable attempts & real PG18 concurrency", async () => {
    const off20DaysAgo = await addDaysVn(todayVn, -20);
    const work40DaysAgo = await addDaysVn(todayVn, -40);

    // 5a. Dynamic Offboarding Pool Exclusions (6 workers)
    // (1) Eligible
    const wElig = await createWorkerProfile({ displayName: "Lê Văn Tái Tuyển", phone: "0961000001", cccd: "079200010001" });
    const eElig = await createSubmittedEntry({
      projectId: "PROJ_CRM_1",
      displayName: "Lê Văn Tái Tuyển",
      phone: "0961000001",
      cccd: wElig.cccd,
      workerId: wElig.workerId,
      firstWorkDate: work40DaysAgo,
      statusEvents: [
        { status: "ON", effectiveDate: work40DaysAgo },
        { status: "OFF", effectiveDate: off20DaysAgo, leaveReason: "Về quê có việc gia đình" },
      ],
      disableOffboardingAutoTrigger: true,
    });

    // (2) Currently ON on another project -> EXCLUDED
    const wOnOther = await createWorkerProfile({ displayName: "Lê Văn Đang Làm", phone: "0961000002", cccd: "079200010002" });
    const eOnOtherOff = await createSubmittedEntry({
      projectId: "PROJ_CRM_1",
      displayName: "Lê Văn Đang Làm",
      phone: "0961000002",
      cccd: wOnOther.cccd,
      workerId: wOnOther.workerId,
      firstWorkDate: work40DaysAgo,
      statusEvents: [
        { status: "ON", effectiveDate: work40DaysAgo },
        { status: "OFF", effectiveDate: off20DaysAgo, leaveReason: "Chuyển dự án" },
      ],
      disableOffboardingAutoTrigger: true,
    });
    await createSubmittedEntry({
      projectId: "PROJ_CRM_2",
      displayName: "Lê Văn Đang Làm",
      phone: "0961000002",
      cccd: wOnOther.cccd,
      workerId: wOnOther.workerId,
      firstWorkDate: todayVn,
      statusEvents: [{ status: "ON", effectiveDate: todayVn }],
    });

    // (3) Pending transfer/intake -> EXCLUDED
    const wPend = await createWorkerProfile({ displayName: "Lê Văn Chờ Chuyển", phone: "0961000003", cccd: "079200010003" });
    const ePendOff = await createSubmittedEntry({
      projectId: "PROJ_CRM_1",
      displayName: "Lê Văn Chờ Chuyển",
      phone: "0961000003",
      cccd: wPend.cccd,
      workerId: wPend.workerId,
      firstWorkDate: work40DaysAgo,
      statusEvents: [
        { status: "ON", effectiveDate: work40DaysAgo },
        { status: "OFF", effectiveDate: off20DaysAgo, leaveReason: "Nghỉ cá nhân" },
      ],
      disableOffboardingAutoTrigger: true,
    });
    await createSubmittedEntry({
      projectId: "PROJ_CRM_2",
      displayName: "Lê Văn Chờ Chuyển",
      phone: "0961000003",
      cccd: wPend.cccd,
      workerId: wPend.workerId,
      firstWorkDate: todayVn,
      intakeStatus: "PENDING",
      transferPending: true,
    });

    // (4) Open care cycle exists -> EXCLUDED
    const wOpen = await createWorkerProfile({ displayName: "Lê Văn Đang Chăm", phone: "0961000004", cccd: "079200010004" });
    const eOpenOff = await createSubmittedEntry({
      projectId: "PROJ_CRM_1",
      displayName: "Lê Văn Đang Chăm",
      phone: "0961000004",
      cccd: wOpen.cccd,
      workerId: wOpen.workerId,
      firstWorkDate: work40DaysAgo,
      statusEvents: [
        { status: "ON", effectiveDate: work40DaysAgo },
        { status: "OFF", effectiveDate: off20DaysAgo, leaveReason: "Hết hợp đồng" },
      ],
      disableOffboardingAutoTrigger: true,
    });
    await rpcOn(
      db,
      "crm_create_manual_lead_v1",
      [actors.agent1.auth, actors.agent1.app, "Lê Văn Đang Chăm", "0961000004", "MANUAL", null, "PROJ_CRM_1", null, null, null, null, null, null, true, false, nextIdem("openoff")],
      CASTS.createManual,
    );

    // (5) Do-Not-Contact -> EXCLUDED
    const wDnc = await createWorkerProfile({ displayName: "Lê Văn Từ Chối", phone: "0961000005", cccd: "079200010005" });
    const eDncOff = await createSubmittedEntry({
      projectId: "PROJ_CRM_1",
      displayName: "Lê Văn Từ Chối",
      phone: "0961000005",
      cccd: wDnc.cccd,
      workerId: wDnc.workerId,
      firstWorkDate: work40DaysAgo,
      statusEvents: [
        { status: "ON", effectiveDate: work40DaysAgo },
        { status: "OFF", effectiveDate: off20DaysAgo, leaveReason: "Nghỉ việc" },
      ],
      disableOffboardingAutoTrigger: true,
    });
    const dncLead = await rpcOn(
      db,
      "crm_create_manual_lead_v1",
      [actors.agent1.auth, actors.agent1.app, "Lê Văn Từ Chối", "0961000005", "MANUAL", null, "PROJ_CRM_1", null, null, null, null, null, null, true, false, nextIdem("dncoff")],
      CASTS.createManual,
    );
    await expectRpcError(
      db,
      "crm_record_contact_attempt_v1",
      [actors.agent1.auth, actors.agent1.app, dncLead.care_cycle_id, 1, "CALL", "OUTBOUND", "CONNECTED_DO_NOT_CONTACT", true, "Không gọi lại", null, null, "DO_NOT_CONTACT", null, true, "DNC", nextIdem("dncoffatt_deny")],
      CASTS.recordAttempt,
      "PT403",
      /CRM_FORBIDDEN/,
    );
    await rpcOn(
      db,
      "crm_record_contact_attempt_v1",
      [actors.manager.auth, actors.manager.app, dncLead.care_cycle_id, 1, "CALL", "OUTBOUND", "CONNECTED_DO_NOT_CONTACT", true, "Không gọi lại", null, null, "DO_NOT_CONTACT", null, true, "DNC", nextIdem("dncoffatt")],
      CASTS.recordAttempt,
    );

    // (6) Excluded leave-reason keyword ("Kỷ Luật") -> EXCLUDED by default, INCLUDED with empty keyword override
    const wKw = await createWorkerProfile({ displayName: "Lê Văn Kỷ Luật", phone: "0961000006", cccd: "079200010006" });
    const eKwOff = await createSubmittedEntry({
      projectId: "PROJ_CRM_1",
      displayName: "Lê Văn Kỷ Luật",
      phone: "0961000006",
      cccd: wKw.cccd,
      workerId: wKw.workerId,
      firstWorkDate: work40DaysAgo,
      statusEvents: [
        { status: "ON", effectiveDate: work40DaysAgo },
        { status: "OFF", effectiveDate: off20DaysAgo, leaveReason: "Bị xử lý KỶ LUẬT lao động" },
      ],
      disableOffboardingAutoTrigger: true,
    });

    // Hotfix #3: CRM_AGENT fails closed on offboarding list & enqueue; CRM_MANAGER succeeds
    await expectRpcError(
      db,
      "crm_list_offboarding_candidates_v1",
      [actors.agent1.auth, actors.agent1.app, null, null, null, null, null, null, 1, 50],
      CASTS.listOffboarding,
      "PT403",
    );
    await expectRpcError(
      db,
      "crm_enqueue_offboarding_candidates_v1",
      [actors.agent1.auth, actors.agent1.app, [eElig.entryId], false, "PROJ_CRM_2", parkId, null, nextIdem("enqoff_deny")],
      CASTS.enqueueOffboarding,
      "PT403",
    );

    const offDefault = await rpcOn(
      db,
      "crm_list_offboarding_candidates_v1",
      [actors.manager.auth, actors.manager.app, null, null, null, null, null, null, 1, 50],
      CASTS.listOffboarding,
    );
    const defaultIds = offDefault.items.map((it) => it.entry_id);
    assert.deepEqual(defaultIds, [eElig.entryId], "only eligible offboarded worker must appear under default policy");
    assert.equal(JSON.stringify(offDefault).includes(wElig.cccd), false, "offboarding list must never expose CCCD");

    const offNoKw = await rpcOn(
      db,
      "crm_list_offboarding_candidates_v1",
      [actors.manager.auth, actors.manager.app, null, null, [], null, null, null, 1, 50],
      CASTS.listOffboarding,
    );
    assert.deepEqual(
      offNoKw.items.map((it) => it.entry_id).sort(),
      [eElig.entryId, eKwOff.entryId].sort(),
      "clearing excluded keywords override must surface keyword-filtered worker",
    );

    const enqRes = await rpcOn(
      db,
      "crm_enqueue_offboarding_candidates_v1",
      [
        actors.manager.auth, actors.manager.app,
        [eElig.entryId, eOnOtherOff.entryId, ePendOff.entryId, eOpenOff.entryId, eDncOff.entryId],
        false, "PROJ_CRM_2", parkId, null, nextIdem("enqoff"),
      ],
      CASTS.enqueueOffboarding,
    );
    assert.equal(enqRes.enqueued_count, 1);
    assert.equal(enqRes.skipped_count, 4);
    assert.equal(enqRes.enqueued[0].entry_id, eElig.entryId);
    assert.equal(enqRes.enqueued[0].queue_state, "QUEUED");
    const skipReasonByEntry = new Map(enqRes.skipped.map((s) => [s.entry_id, s.reason]));
    assert.equal(skipReasonByEntry.get(eOnOtherOff.entryId), "CURRENTLY_ON");
    assert.equal(skipReasonByEntry.get(ePendOff.entryId), "PENDING_INTAKE");
    assert.equal(skipReasonByEntry.get(eOpenOff.entryId), "OPEN_CYCLE_EXISTS");
    assert.equal(skipReasonByEntry.get(eDncOff.entryId), "DO_NOT_CONTACT");

    // 5b. Policy OCC + Immutable crm_policy_revisions
    await expectRpcError(
      db,
      "crm_update_policy_settings_v1",
      [actors.crmAdmin.auth, actors.crmAdmin.app, 1, 25, 7, 7, 24, 14, 30, ["sa thải"], true, "stale", nextIdem("stale")],
      CASTS.updatePolicy,
      "PT409",
      /VERSION_CONFLICT/,
    );
    const { rows: revRows } = await db.query("select revision_id::text, version from public.crm_policy_revisions order by version asc");
    assert.ok(revRows.length >= 2, "policy updates must append immutable revision rows");
    await assert.rejects(
      db.query("update public.crm_policy_revisions set reason = 'tamper' where revision_id = $1::uuid", [revRows[0].revision_id]),
      /append-only/i,
      "direct UPDATE on crm_policy_revisions must fail",
    );
    await assert.rejects(
      db.query("delete from public.crm_policy_revisions where revision_id = $1::uuid", [revRows[0].revision_id]),
      /append-only/i,
      "direct DELETE on crm_policy_revisions must fail",
    );

    // 5c. Filter presets (SHARED / PERSONAL) + Campaigns + Today Workspace
    const personalPreset = await rpcOn(
      db,
      "crm_upsert_filter_preset_v1",
      [actors.agent1.auth, actors.agent1.app, null, null, "Lead nóng của tôi", "PERSONAL", JSON.stringify({ only_new_inbound: true }), nextIdem("pres1")],
      CASTS.upsertPreset,
    );
    assert.equal(personalPreset.scope_kind, "PERSONAL");
    await expectRpcError(
      db,
      "crm_upsert_filter_preset_v1",
      [actors.agent1.auth, actors.agent1.app, null, null, "Shared Fail", "SHARED", "{}", nextIdem("presbad")],
      CASTS.upsertPreset,
      "PT403",
    );
    const sharedPreset = await rpcOn(
      db,
      "crm_upsert_filter_preset_v1",
      [actors.manager.auth, actors.manager.app, null, null, "Hàng đợi chung", "SHARED", JSON.stringify({ queue_state: "QUEUED" }), nextIdem("pres2")],
      CASTS.upsertPreset,
    );
    const agent2Pol = await rpcOn(db, "crm_get_policy_and_presets_v1", [actors.agent2.auth, actors.agent2.app], CASTS.getPolicy);
    assert.equal(agent2Pol.presets.some((p) => p.preset_id === sharedPreset.preset_id), true);
    assert.equal(agent2Pol.presets.some((p) => p.preset_id === personalPreset.preset_id), false, "personal preset must stay private");
    await expectRpcError(
      db,
      "crm_delete_filter_preset_v1",
      [actors.agent1.auth, actors.agent1.app, sharedPreset.preset_id, 1, nextIdem("delsharedbad")],
      CASTS.deletePreset,
      "PT403",
    );
    const delShared = await rpcOn(
      db,
      "crm_delete_filter_preset_v1",
      [actors.manager.auth, actors.manager.app, sharedPreset.preset_id, 1, nextIdem("delsharedok")],
      CASTS.deletePreset,
    );
    assert.equal(delShared.deleted, true);

    await expectRpcError(
      db,
      "crm_upsert_campaign_v1",
      [actors.manager.auth, actors.manager.app, null, null, "ZALO_Q4_2026", "Duplicate Code", "ZALO_OA", null, null, null, true, nextIdem("campdup")],
      CASTS.upsertCampaign,
      "PT409",
      /CAMPAIGN_CODE_CONFLICT/,
    );
    const ws = await rpcOn(db, "crm_get_today_workspace_v1", [actors.agent1.auth, actors.agent1.app], CASTS.todayWorkspace);
    assert.equal(ws.today_vn, todayVn);
    assert.ok(ws.counts.my_assigned_open >= 1);

    // 5d. Immutable crm_contact_attempts (direct UPDATE & DELETE must fail!)
    const { rows: [attRow] } = await db.query("select attempt_id::text from public.crm_contact_attempts limit 1");
    assert.ok(attRow?.attempt_id);
    await assert.rejects(
      db.query("update public.crm_contact_attempts set summary_note = 'tampered' where attempt_id = $1::uuid", [attRow.attempt_id]),
      /append-only/i,
      "direct UPDATE on crm_contact_attempts must fail",
    );
    await assert.rejects(
      db.query("delete from public.crm_contact_attempts where attempt_id = $1::uuid", [attRow.attempt_id]),
      /append-only/i,
      "direct DELETE on crm_contact_attempts must fail",
    );

    // 5d2. Manager REASSIGN & RECLAIM_EXPIRED (unworked cycle past unworked_reclaim_hours)
    const reclaimLead = await rpcOn(
      db,
      "crm_create_manual_lead_v1",
      [actors.agent1.auth, actors.agent1.app, "Vũ Chưa Chăm Sóc", "0950000999", "MANUAL", null, "PROJ_CRM_1", null, null, null, null, null, null, true, false, nextIdem("recl")],
      CASTS.createManual,
    );
    const reassRes = await rpcOn(
      db,
      "crm_assign_or_claim_cycles_v1",
      [actors.manager.auth, actors.manager.app, "REASSIGN", [reclaimLead.care_cycle_id], actors.agent2.app, 1, "Chuyển giao", nextIdem("reass")],
      CASTS.assignClaim,
    );
    assert.equal(reassRes.affected_count, 1);
    await db.query(
      "update public.crm_care_cycles set assigned_at = now() - interval '48 hours' where care_cycle_id = $1::uuid",
      [reclaimLead.care_cycle_id],
    );
    const reclaimRes = await rpcOn(
      db,
      "crm_assign_or_claim_cycles_v1",
      [actors.manager.auth, actors.manager.app, "RECLAIM_EXPIRED", [reclaimLead.care_cycle_id], null, 1, "Quá SLA 24h chưa liên hệ", nextIdem("recldo")],
      CASTS.assignClaim,
    );
    assert.equal(reclaimRes.affected_count, 1);
    const reclaimAfter = await rpcOn(db, "crm_get_care_cycle_detail_v1", [actors.manager.auth, actors.manager.app, reclaimLead.care_cycle_id], CASTS.cycleDetail);
    assert.equal(reclaimAfter.cycle.queue_state, "QUEUED");
    assert.equal(reclaimAfter.cycle.assigned_app_user_id, null);

    // 5e. REAL PG18 MULTI-CONNECTION CONCURRENCY RACE #1:
    //     4 concurrent connections contending to CLAIM the exact same 6 QUEUED cycles -> exact 1 winner/cycle, 0 double-assign, 0 deadlocks!
    const raceCycleIds = [];
    for (let i = 0; i < 6; i++) {
      const lead = await rpcOn(
        db,
        "crm_ingest_external_lead_v1",
        [
          nextIdem(`race_claim_${i}`), "ZALO_OA", `Ứng Viên Race ${i}`, `095000010${i}`,
          null, "PROJ_CRM_1", null, null, null, null, null, null, null, "{}",
        ],
        CASTS.ingestExternal,
      );
      raceCycleIds.push(lead.care_cycle_id);
    }

    // Agents are denied CLAIM (PT403); 4 MANAGE/ADMIN actors contend concurrently on the exact same 6 QUEUED cycles
    await expectRpcError(
      db,
      "crm_assign_or_claim_cycles_v1",
      [actors.agent1.auth, actors.agent1.app, "CLAIM", raceCycleIds, null, 6, null, nextIdem("claimrace_ag_deny")],
      CASTS.assignClaim,
      "PT403",
      /CRM_FORBIDDEN/,
    );
    const mgrRace2 = await seedUser("crm.manager2", "MKT Manager Hai", { withPerson: true });
    await createCrmGroupAndAssign("CRM_MGR2_GRP", "Nhóm Quản lý CRM 2", "CRM_MANAGER", [mgrRace2]);
    const claimActors = [actors.manager, actors.crmAdmin, OWNER, mgrRace2];
    const claimConns = await Promise.all(
      claimActors.map((_, idx) => connect(port, "postgres", `crm_claim_race_${idx}`)),
    );
    clients.push(...claimConns);

    const claimSettled = await Promise.allSettled(
      claimActors.map((actor, idx) =>
        rpcOn(
          claimConns[idx],
          "crm_assign_or_claim_cycles_v1",
          [actor.auth, actor.app, "CLAIM", raceCycleIds, null, 6, null, nextIdem(`claimrace_${idx}`)],
          CASTS.assignClaim,
        ),
      ),
    );
    for (const r of claimSettled) {
      assert.equal(r.status, "fulfilled", `concurrent CLAIM must not fail/deadlock: ${r.reason?.code} ${r.reason?.message}`);
    }
    const allClaimedIds = claimSettled.flatMap((r) => r.value.affected_cycle_ids);
    assert.equal(allClaimedIds.length, 6, "exact 6 total claims across 4 contending agents (1 winner per cycle)");
    assert.equal(new Set(allClaimedIds).size, 6, "zero double-assign across concurrent CLAIMs");
    assert.deepEqual([...allClaimedIds].sort(), [...raceCycleIds].sort());

    const { rows: dbRaceCycles } = await db.query(
      "select care_cycle_id::text, queue_state, assigned_app_user_id::text from public.crm_care_cycles where care_cycle_id = any($1::uuid[])",
      [raceCycleIds],
    );
    for (const row of dbRaceCycles) {
      assert.equal(row.queue_state, "ASSIGNED");
      assert.ok(row.assigned_app_user_id);
    }

    // Also test pool-claim (p_care_cycle_ids = null, p_claim_count = 2) under 4 concurrent connections
    const poolCycleIds = [];
    for (let i = 0; i < 6; i++) {
      const lead = await rpcOn(
        db,
        "crm_ingest_external_lead_v1",
        [
          nextIdem(`race_pool_${i}`), "FACEBOOK", `Ứng Viên Pool ${i}`, `095000020${i}`,
          null, "PROJ_CRM_2", null, null, null, null, null, null, null, "{}",
        ],
        CASTS.ingestExternal,
      );
      poolCycleIds.push(lead.care_cycle_id);
    }
    // Count all currently QUEUED cycles before pool race so we assert disjoint non-overlapping claims
    const { rows: [{ queued_before: queuedBeforePool }] } = await db.query(
      "select count(*)::int as queued_before from public.crm_care_cycles where queue_state = 'QUEUED'",
    );
    const poolSettled = await Promise.allSettled(
      claimActors.map((actor, idx) =>
        rpcOn(
          claimConns[idx],
          "crm_assign_or_claim_cycles_v1",
          [actor.auth, actor.app, "CLAIM", null, null, 2, null, nextIdem(`poolrace_${idx}`)],
          CASTS.assignClaim,
        ),
      ),
    );
    for (const r of poolSettled) {
      assert.equal(r.status, "fulfilled", `concurrent pool CLAIM must not deadlock: ${r.reason?.code} ${r.reason?.message}`);
    }
    const poolClaimedIds = poolSettled.flatMap((r) => r.value.affected_cycle_ids);
    assert.equal(new Set(poolClaimedIds).size, poolClaimedIds.length, "zero double-assign in concurrent pool CLAIM");
    assert.equal(poolClaimedIds.length, Math.min(8, queuedBeforePool), "pool CLAIM must claim expected exact count without skipping permanently");

    // 5f. REAL PG18 MULTI-CONNECTION CONCURRENCY RACE #2:
    //     6 concurrent connections calling crm_ingest_external_lead_v1 with DIFFERENT idempotency keys
    //     for the EXACT SAME phone -> exact 1 contact, exact 1 open care cycle, 6 lead sources, 0 23505 / 0 40P01!
    const racePhoneVariants = [
      "+84 989 990 001",
      "84989990001",
      "0989-990-001",
      "0989.990.001",
      "0989 990 001",
      "0989990001",
    ];
    const ingestConns = await Promise.all(
      racePhoneVariants.map((_, idx) => connect(port, "postgres", `crm_ingest_race_${idx}`)),
    );
    clients.push(...ingestConns);

    const ingestSettled = await Promise.allSettled(
      racePhoneVariants.map((phoneRaw, idx) =>
        rpcOn(
          ingestConns[idx],
          "crm_ingest_external_lead_v1",
          [
            nextIdem(`phone_race_${idx}`),
            idx % 2 === 0 ? "ZALO_OA" : "FACEBOOK",
            "Nguyễn Đồng Thời",
            phoneRaw,
            "ZALO_Q4_2026",
            "PROJ_CRM_1",
            parkId,
            provinceId,
            null,
            `Concurrent hit ${idx}`,
            1996,
            "MALE",
            `ext_race_${idx}`,
            JSON.stringify({ idx }),
          ],
          CASTS.ingestExternal,
        ),
      ),
    );
    for (const r of ingestSettled) {
      assert.equal(
        r.status,
        "fulfilled",
        `concurrent external ingest on same phone must not fail with 23505/40P01: ${r.reason?.code} ${r.reason?.message}`,
      );
    }

    const returnedContacts = new Set(ingestSettled.map((r) => r.value.contact_id));
    const returnedCycles = new Set(ingestSettled.map((r) => r.value.care_cycle_id));
    assert.equal(returnedContacts.size, 1, "exact 1 crm_contacts row created under 6-way phone race");
    assert.equal(returnedCycles.size, 1, "exact 1 open crm_care_cycles row created under 6-way phone race");

    const raceContactId = [...returnedContacts][0];
    const raceCycleId = [...returnedCycles][0];
    const { rows: [raceVerify] } = await db.query(
      `select
         (select count(*)::int from public.crm_contact_phones where phone_normalized = '0989990001' and active = true) as phone_rows,
         (select count(*)::int from public.crm_care_cycles where contact_id = $1::uuid and queue_state in ('QUEUED', 'ASSIGNED')) as open_cycles,
         (select count(*)::int from public.crm_lead_sources where care_cycle_id = $2::uuid) as lead_sources`,
      [raceContactId, raceCycleId],
    );
    assert.deepEqual(raceVerify, { phone_rows: 1, open_cycles: 1, lead_sources: 6 });
  });

  it("6. Reviewer regressions (#900/#901): deactivated dept, shared phone promotion & tiebreaker, post-cooldown offboarding re-care, Tier 1 extended protection, DNC truncation & manual PT400 lengths", async () => {
    // 6.1 Deactivated custom department revokes CRM access immediately
    const { rows: [{ id: customDeptId }] } = await db.query(
      "insert into public.organization_departments (code, name, is_active) values ('CRM_CUSTOM_DEPT', 'Phòng CRM Tùy Chỉnh', true) returning department_id::text as id",
    );
    const deptUser = await seedUser("crm.dept.toggle", "CRM Dept Toggle User");
    const customGrpIdem = nextUuid();
    const customGrp = await rpcOn(
      db,
      "direct_entry_authz_create_group_admin",
      [
        OWNER.auth, OWNER.app, "CRM_CUSTOM_DEPT_GRP", "Nhóm CRM Phòng Tùy Chỉnh", "Test dept toggle",
        customDeptId, null, [], JSON.stringify([{ module_code: "crm", role_code: "CRM_AGENT" }]),
        "Seed custom dept CRM group", customGrpIdem, sha256(`grp:CRM_CUSTOM_DEPT_GRP:${customGrpIdem}`),
      ],
      CASTS.createGroup,
    );
    const customGroupId = customGrp.group?.group_id ?? customGrp.group_id;
    const customMemIdem = nextUuid();
    await rpcOn(
      db,
      "direct_entry_authz_assign_group_member_admin",
      [
        OWNER.auth, OWNER.app, deptUser.app, customGroupId, 1,
        "Assign custom dept CRM group", customMemIdem, sha256(`mem:${deptUser.app}:${customGroupId}:${customMemIdem}`),
      ],
      CASTS.assignGroup,
    );
    const activeDeptAcc = await rpcOn(db, "crm_resolve_actor_access", [deptUser.auth, deptUser.app], CASTS.resolve);
    assert.equal(activeDeptAcc.can_access, true);
    assert.deepEqual(activeDeptAcc.roles, ["CRM_AGENT"]);

    await db.query(
      "update public.organization_departments set is_active = false, version = version + 1 where department_id = $1::uuid",
      [customDeptId],
    );
    try {
      const deactivatedAcc = await rpcOn(
        db,
        "crm_resolve_actor_access",
        [deptUser.auth, deptUser.app],
        CASTS.resolve,
      );
      assert.equal(deactivatedAcc.can_access, false, "deactivated dept must revoke CRM access");
      assert.deepEqual(deactivatedAcc.roles, [], "deactivated dept must return empty CRM roles");
      await expectRpcError(
        db,
        "crm_list_care_cycles_v1",
        [deptUser.auth, deptUser.app, null, null, null, null, null, null, null, null, false, false, false, 1, 10],
        CASTS.listCycles,
        "PT403",
      );
    } finally {
      await db.query(
        "update public.organization_departments set is_active = true, version = version + 1 where department_id = $1::uuid",
        [customDeptId],
      );
    }
    const restoredAcc = await rpcOn(
      db,
      "crm_resolve_actor_access",
      [deptUser.auth, deptUser.app],
      CASTS.resolve,
    );
    assert.equal(restoredAcc.can_access, true);
    assert.deepEqual(restoredAcc.roles, ["CRM_AGENT"]);

    // 6.2 Shared phone on an existing unshared contact creates distinct contact, promotes both rows, and routes PENDING_RECONCILE to folded-name match
    const sharedPhone = "0975556677";
    const contactALead = await rpcOn(
      db,
      "crm_create_manual_lead_v1",
      [
        actors.agent1.auth, actors.agent1.app, "Nguyễn Văn Chồng", sharedPhone,
        "MANUAL", null, "PROJ_CRM_1", parkId, provinceId,
        null, "Chủ số ban đầu", 1992, "MALE", true, false, nextIdem("shA"),
      ],
      CASTS.createManual,
    );
    const contactBLead = await rpcOn(
      db,
      "crm_create_manual_lead_v1",
      [
        actors.agent2.auth, actors.agent2.app, "Trần Thị Vợ", sharedPhone,
        "MANUAL", null, "PROJ_CRM_1", parkId, provinceId,
        null, "Dùng chung SĐT với chồng", 1995, "FEMALE", true, true, nextIdem("shB"),
      ],
      CASTS.createManual,
    );
    assert.notEqual(contactBLead.contact_id, contactALead.contact_id, "shared-phone second person must create distinct contact");
    assert.notEqual(contactBLead.care_cycle_id, contactALead.care_cycle_id, "shared-phone second person must get distinct care cycle");

    const { rows: sharedPhoneRows } = await db.query(
      "select contact_id::text, is_shared_phone from public.crm_contact_phones where phone_normalized = $1 and active = true order by contact_id",
      [sharedPhone],
    );
    assert.equal(sharedPhoneRows.length, 2);
    assert.ok(sharedPhoneRows.every((r) => r.is_shared_phone === true), "both active phone rows must be promoted to is_shared_phone = true");

    const wSharedB = await createWorkerProfile({ displayName: "TRAN THI VO", phone: sharedPhone, cccd: "079200055566" });
    const eSharedB = await createSubmittedEntry({
      projectId: "PROJ_CRM_1",
      displayName: "TRAN THI VO",
      phone: sharedPhone,
      cccd: wSharedB.cccd,
      workerId: wSharedB.workerId,
      intakeStatus: "CONFIRMED",
    });
    const { rows: sharedConvsBeforeStep4 } = await db.query(
      "select conversion_id from public.crm_conversions where candidate_entry_id = $1::uuid",
      [eSharedB.entryId],
    );
    assert.equal(sharedConvsBeforeStep4.length, 0, "pre-Step-4 shared-phone lead must NOT trigger false PENDING_RECONCILE");

    // Once Contact B reaches Step 4 handoff (mismatched project PROJ_CRM_2 vs PROJ_CRM_1), PENDING_RECONCILE attaches cleanly to Contact B
    await rpcOn(
      db,
      "crm_link_tier1_worker_conversion_v1",
      [actors.agent2.auth, actors.agent2.app, contactBLead.care_cycle_id, wSharedB.workerId, "PROJ_CRM_2", "Bàn giao Step 4 Contact B", nextIdem("shB_step4")],
      CASTS.linkTier1,
    );
    const { rows: sharedConvs } = await db.query(
      "select care_cycle_id::text, contact_id::text, match_tier, status, candidate_entry_id::text from public.crm_conversions where candidate_entry_id = $1::uuid",
      [eSharedB.entryId],
    );
    assert.equal(sharedConvs.length, 1);
    assert.equal(sharedConvs[0].status, "PENDING_RECONCILE");
    assert.equal(sharedConvs[0].match_tier, "TIER3_MANAGER_RECONCILED");
    assert.equal(sharedConvs[0].care_cycle_id, contactBLead.care_cycle_id, "Step-4 handoff must route PENDING_RECONCILE to Contact B");
    assert.equal(sharedConvs[0].contact_id, contactBLead.contact_id);

    // 6.3 Post-cooldown offboarding re-care opens a NEW QUEUED cycle (not stuck on old CLOSED cycle)
    const off25DaysAgo = await addDaysVn(todayVn, -25);
    const work50DaysAgo = await addDaysVn(todayVn, -50);
    const wRecare = await createWorkerProfile({ displayName: "Đinh Tái Chăm Sóc", phone: "0962000099", cccd: "079200062099" });
    const eRecare = await createSubmittedEntry({
      projectId: "PROJ_CRM_1",
      displayName: "Đinh Tái Chăm Sóc",
      phone: "0962000099",
      cccd: wRecare.cccd,
      workerId: wRecare.workerId,
      firstWorkDate: work50DaysAgo,
      statusEvents: [
        { status: "ON", effectiveDate: work50DaysAgo },
        { status: "OFF", effectiveDate: off25DaysAgo, leaveReason: "Nghỉ ngắn hạn" },
      ],
      disableOffboardingAutoTrigger: true,
    });
    const firstEnq = await rpcOn(
      db,
      "crm_enqueue_offboarding_candidates_v1",
      [actors.manager.auth, actors.manager.app, [eRecare.entryId], true, "PROJ_CRM_1", parkId, null, nextIdem("recare1")],
      CASTS.enqueueOffboarding,
    );
    assert.equal(firstEnq.enqueued_count, 1);
    const firstCycleId = firstEnq.enqueued[0].care_cycle_id;
    await rpcOn(
      db,
      "crm_record_contact_attempt_v1",
      [
        actors.manager.auth, actors.manager.app, firstCycleId, 1,
        "CALL", "OUTBOUND", "CONNECTED_NOT_INTERESTED", true,
        "Chưa sẵn sàng đi làm lại", null, "CLOSED_NO_CONVERT", "NOT_READY", "Đóng đợt 1", false, null, nextIdem("recareclose"),
      ],
      CASTS.recordAttempt,
    );
    await db.query(
      "update public.crm_care_cycles set closed_at = now() - interval '45 days' where care_cycle_id = $1::uuid",
      [firstCycleId],
    );
    const secondEnq = await rpcOn(
      db,
      "crm_enqueue_offboarding_candidates_v1",
      [actors.manager.auth, actors.manager.app, [eRecare.entryId], false, "PROJ_CRM_2", parkId, null, nextIdem("recare2")],
      CASTS.enqueueOffboarding,
    );
    assert.equal(secondEnq.enqueued_count, 1);
    assert.notEqual(secondEnq.enqueued[0].care_cycle_id, firstCycleId, "post-cooldown re-enqueue must open a brand-new cycle");
    assert.equal(secondEnq.enqueued[0].queue_state, "QUEUED");
    assert.equal(secondEnq.enqueued[0].stage, "NEW");

    // 6.4 Tier 1 conversion after extended protection window updates existing WAITING_ENTRY cleanly (zero 23505)
    const extLead = await rpcOn(
      db,
      "crm_create_manual_lead_v1",
      [
        actors.agent1.auth, actors.agent1.app, "Phạm Gia Hạn", "0976667788",
        "MANUAL", null, "PROJ_CRM_1", parkId, provinceId,
        null, "Tier 1 extended protection", 1996, "MALE", true, false, nextIdem("t1extlead"),
      ],
      CASTS.createManual,
    );
    const wExt = await createWorkerProfile({ displayName: "Phạm Gia Hạn", phone: "0976667788", cccd: "079200066677" });
    const extLink = await rpcOn(
      db,
      "crm_link_tier1_worker_conversion_v1",
      [actors.agent1.auth, actors.agent1.app, extLead.care_cycle_id, wExt.workerId, "PROJ_CRM_1", "Link Tier 1", nextIdem("t1extlink")],
      CASTS.linkTier1,
    );
    // Meaningful touch keeps cycle protection active in the future while conversion row's protection_expires_at is stale in the past
    const extDetailPre = await rpcOn(db, "crm_get_care_cycle_detail_v1", [actors.agent1.auth, actors.agent1.app, extLead.care_cycle_id], CASTS.cycleDetail);
    await rpcOn(
      db,
      "crm_record_contact_attempt_v1",
      [
        actors.agent1.auth, actors.agent1.app, extLead.care_cycle_id, extDetailPre.cycle.version,
        "CALL", "OUTBOUND", "CONNECTED_INTERESTED", true,
        "Gia hạn cửa sổ bảo vệ qua trao đổi 2 chiều", null, null, null, null, false, null, nextIdem("t1exttouch"),
      ],
      CASTS.recordAttempt,
    );
    await db.query(
      "update public.crm_conversions set protection_expires_at = now() - interval '2 days' where conversion_id = $1::uuid",
      [extLink.conversion_id],
    );
    const eExt = await createSubmittedEntry({
      projectId: "PROJ_CRM_1",
      displayName: "Phạm Gia Hạn",
      phone: "0976667788",
      cccd: wExt.cccd,
      workerId: wExt.workerId,
      intakeStatus: "CONFIRMED",
    });
    const { rows: extConvs } = await db.query(
      "select conversion_id::text, status, entry_id::text from public.crm_conversions where care_cycle_id = $1::uuid",
      [extLead.care_cycle_id],
    );
    assert.equal(extConvs.length, 1, "must reuse existing conversion without 23505 duplicate insert");
    assert.equal(extConvs[0].conversion_id, extLink.conversion_id);
    assert.equal(extConvs[0].status, "CONFIRMED");
    assert.equal(extConvs[0].entry_id, eExt.entryId);

    // 6.5 DNC >500-char summary_note truncates cleanly + manual lead PT400 length guards
    const dncLongLead = await rpcOn(
      db,
      "crm_create_manual_lead_v1",
      [
        actors.agent1.auth, actors.agent1.app, "Đỗ Ghi Chú Dài", "0977778899",
        "MANUAL", null, "PROJ_CRM_1", null, null,
        null, null, null, null, true, false, nextIdem("dnclonglead"),
      ],
      CASTS.createManual,
    );
    const longSummary = "A".repeat(1200);
    await expectRpcError(
      db,
      "crm_record_contact_attempt_v1",
      [
        actors.agent1.auth, actors.agent1.app, dncLongLead.care_cycle_id, 1,
        "CALL", "OUTBOUND", "CONNECTED_DO_NOT_CONTACT", true,
        longSummary, null, null, null, null, true, null, nextIdem("dnclongatt_deny"),
      ],
      CASTS.recordAttempt,
      "PT403",
      /CRM_FORBIDDEN/,
    );
    const dncLongRes = await rpcOn(
      db,
      "crm_record_contact_attempt_v1",
      [
        actors.manager.auth, actors.manager.app, dncLongLead.care_cycle_id, 1,
        "CALL", "OUTBOUND", "CONNECTED_DO_NOT_CONTACT", true,
        longSummary, null, null, null, null, true, null, nextIdem("dnclongatt"),
      ],
      CASTS.recordAttempt,
    );
    assert.equal(dncLongRes.queue_state, "CLOSED");
    assert.equal(dncLongRes.do_not_contact, true);

    const { rows: [dncLongCheck] } = await db.query(
      `select char_length(ct.dnc_reason)::int as dnc_len,
              char_length(c.close_note)::int as close_len
         from public.crm_care_cycles c
         join public.crm_contacts ct on ct.contact_id = c.contact_id
        where c.care_cycle_id = $1::uuid`,
      [dncLongLead.care_cycle_id],
    );
    assert.deepEqual(dncLongCheck, { dnc_len: 500, close_len: 1000 });

    await expectRpcError(
      db,
      "crm_create_manual_lead_v1",
      [
        actors.agent1.auth, actors.agent1.app, "Quá Dài Area", "0978889900",
        "MANUAL", null, null, null, null,
        "x".repeat(201), null, null, null, true, false, nextIdem("longarea"),
      ],
      CASTS.createManual,
      "PT400",
      /CRM_VALIDATION_ERROR/,
    );
    await expectRpcError(
      db,
      "crm_create_manual_lead_v1",
      [
        actors.agent1.auth, actors.agent1.app, "Quá Dài Note", "0978889901",
        "MANUAL", null, null, null, null,
        null, "y".repeat(1001), null, null, true, false, nextIdem("longnote"),
      ],
      CASTS.createManual,
      "PT400",
      /CRM_VALIDATION_ERROR/,
    );
    await expectRpcError(
      db,
      "crm_create_manual_lead_v1",
      [
        actors.agent1.auth, actors.agent1.app, "Quá Dài Gender", "0978889902",
        "MANUAL", null, null, null, null,
        null, null, null, "z".repeat(33), true, false, nextIdem("longgender"),
      ],
      CASTS.createManual,
      "PT400",
      /CRM_VALIDATION_ERROR/,
    );
  });
});
