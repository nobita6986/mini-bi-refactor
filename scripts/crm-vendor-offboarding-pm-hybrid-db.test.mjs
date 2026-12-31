/**
 * Migration #351: CRM Vendor Offboarding -> Nearest Project Manager Hybrid Dispatch
 * Real PostgreSQL 18 Integration Suite.
 *
 * Pure ESM (`node --test`). Covers:
 *   1. Vendor OFF with valid phone -> immediate auto-assign to project PM
 *      (`PRIORITY_OFFBOARDING_VENDOR_PM`, `priority_reclaim_due_at = assigned_at + X3`),
 *      accurate `crm_assignment_events` (`PRIORITY_AUTO_ASSIGN` + metadata).
 *   2. Vendor OFF without phone -> stays `QUEUED` (never auto-assigned).
 *   3. Daily auto-assign cap brake (`vendor_offboarding_pm_daily_cap = 2`) -> 3rd Vendor OFF
 *      same day stays `QUEUED` (never pushed into `WEIGHTED_AUTO_DISPATCH`).
 *   4. Multi-PM project (2 active CRM PMs) -> balances across both PMs; when PM1 hits daily cap,
 *      PM2 receives until both hit cap, then excess lands in `QUEUED`.
 *   5. Disabled toggle (`auto_assign_vendor_offboarding_to_pm = false`) or 0 eligible CRM PMs ->
 *      stays `QUEUED`.
 *   6. Priority expiry reclaim (`X3`) -> `crm_reclaim_expired_priority_cycles_internal_v1` reclaims
 *      back to `QUEUED` with `PRIORITY_WINDOW_EXPIRED:PRIORITY_OFFBOARDING_VENDOR_PM` and NEVER
 *      auto-dispatches VENDOR cycles to `WEIGHTED_AUTO_DISPATCH` even when enabled.
 *   7. Manual 1-click `ASSIGN_TO_LAST_PROJECT_PM` (both targeted IDs & filter-aware Kho Lead batch):
 *      - Manager/Admin allowed, regular `CRM_AGENT` rejected with `PT403 CRM_FORBIDDEN`.
 *      - Bypasses auto `daily_cap`, sets `PRIORITY_OFFBOARDING_VENDOR_PM` + `X3`, balances 2+ PMs
 *        via `v_batch_map`, skips 0-PM projects with exact `skipped_no_pm_count`.
 *   8. `crm_update_policy_settings_v2`: bounds validation (`1..90` & `1..200`), OCC (`PT409`),
 *      RBAC (`PT403`), `crm_policy_revisions` before/after snapshots, backward-compat `null`
 *      optional params preserving saved values, and zero PGRST203 overloads.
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
  auth: "e5100000-0000-4000-8000-000000000001",
  app: "e5100000-0000-4000-8000-000000000002",
  email: "owner.vpm351@hrpartner.vn",
  name: "Vendor PM Hybrid Owner",
};

let seq = 1;
const nextUuid = () => `e5110000-0000-4000-8000-${String(seq++).padStart(12, "0")}`;
const nextIdem = (prefix = "vpm351") => `${prefix}_${String(seq++).padStart(6, "0")}_1234567890`;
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

async function connect(port, database = "postgres", appName = "crm_vpm351_test") {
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

async function expectRpcError(client, fn, args, casts, expectedCode, msgRegex = null) {
  let caught = null;
  try {
    await rpcOn(client, fn, args, casts);
  } catch (err) {
    caught = err;
  }
  assert.ok(caught, `expected ${fn} to reject with ${expectedCode}`);
  assert.equal(caught.code, expectedCode, `expected code ${expectedCode}, got ${caught.code}: ${caught.message}`);
  if (msgRegex) {
    assert.match(caught.message, msgRegex);
  }
  return caught;
}

const CASTS = {
  createGroup: ["uuid", "uuid", "text", "text", "text", "uuid", "uuid", "text[]", "jsonb", "text", "uuid", "text"],
  assignGroup: ["uuid", "uuid", "uuid", "uuid", "integer", "text", "uuid", "text"],
  createWorker: [
    "text", "text", "text", "text", "date", "text", "text", "text",
    "date", "text", "uuid", "uuid", "text", "uuid", "text",
  ],
  getPolicy: ["uuid", "uuid"],
  updatePolicy18: [
    "uuid", "uuid", "integer",
    "integer", "integer", "integer", "integer", "integer", "integer",
    "text[]", "boolean", "text", "text",
    "boolean", "integer", "boolean", "integer", "boolean",
  ],
  updatePolicy21: [
    "uuid", "uuid", "integer",
    "integer", "integer", "integer", "integer", "integer", "integer",
    "text[]", "boolean", "text", "text",
    "boolean", "integer", "boolean", "integer", "boolean",
    "boolean", "integer", "integer",
  ],
  assignClaimV3: [
    "uuid", "uuid", "text", "uuid[]", "uuid", "integer", "text", "text",
    "text", "text", "text", "text", "uuid", "integer", "boolean", "text",
  ],
  reclaimInternal: ["integer"],
};

describe("Migration #351: CRM Vendor Offboarding -> Nearest PM Hybrid Dispatch (Real PG18)", () => {
  let pgCtl;
  let tmpDir;
  let pgData;
  let pgLog;
  let port;
  let started = false;
  let db;

  let work30Ago;
  let off1Ago;
  let deptByKey = {};
  let teamId;
  let sysVendorTeamId;
  let recVendorId;
  let recHrpId;

  const actors = {};

  async function seedUser(slug, displayName, { deptKey = "RECRUITMENT" } = {}) {
    const auth = nextUuid();
    const app = nextUuid();
    const personId = nextUuid();
    const email = `${slug}@hrpartner.vn`;
    await db.query("insert into auth.users (id, email) values ($1::uuid, $2)", [auth, email]);
    await db.query(
      `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
       values ($1::uuid, $2::uuid, $3, true, true, 1)`,
      [app, auth, displayName],
    );
    const empCode = `VPM-${String(seq++).padStart(4, "0")}`;
    await db.query(
      `insert into public.organization_persons (person_id, employee_code, full_name, status, version)
       values ($1::uuid, $2, $3, 'ACTIVE', 1)`,
      [personId, empCode, displayName],
    );
    await db.query(
      `insert into public.organization_account_person_links (app_user_id, person_id, started_at, source_kind, reason)
       values ($1::uuid, $2::uuid, '2026-01-01T00:00:00Z', 'ADMIN_MUTATION', 'Seed VPM351 person link')`,
      [app, personId],
    );
    const deptId = deptByKey[deptKey] ?? deptByKey.RECRUITMENT ?? deptByKey.MARKETING;
    if (deptId) {
      await db.query(
        `insert into public.organization_person_department_memberships (person_id, department_id, started_at, reason)
         values ($1::uuid, $2::uuid, '2026-01-01T00:00:00Z', 'Seed VPM351 dept membership')`,
        [personId, deptId],
      );
    }
    return { auth, app, email, displayName, personId };
  }

  async function createCrmGroup(code, name, roleCode, members = []) {
    const idem = nextUuid();
    const deptId = deptByKey.MARKETING ?? deptByKey.RECRUITMENT;
    const created = await rpcOn(
      db,
      "direct_entry_authz_create_group_admin",
      [
        OWNER.auth, OWNER.app, code, name, "CRM VPM351 test group",
        deptId, null, [], JSON.stringify([{ module_code: "crm", role_code: roleCode }]),
        "Create CRM VPM351 group", idem, sha256(`grp:${code}:${idem}`),
      ],
      CASTS.createGroup,
    );
    const groupId = created.group?.group_id ?? created.group_id;
    assert.ok(groupId);
    for (const member of members) {
      const { rows: [u] } = await db.query(
        "select version from public.direct_entry_app_users where app_user_id = $1::uuid",
        [member.app],
      );
      const aIdem = nextUuid();
      await rpcOn(
        db,
        "direct_entry_authz_assign_group_member_admin",
        [OWNER.auth, OWNER.app, member.app, groupId, u.version, "Assign VPM351 role", aIdem, sha256(`mem:${member.app}:${groupId}:${aIdem}`)],
        CASTS.assignGroup,
      );
    }
    return groupId;
  }

  async function seedHrpRecruiter(displayName, linkedActor) {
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
    await db.query(
      "insert into public.direct_entry_app_user_recruiter_links (app_user_id, recruiter_id, verified, valid_from, is_current) values ($1::uuid, $2::uuid, true, '2020-01-01', true)",
      [linkedActor.app, recId],
    );
    return recId;
  }

  async function createWorkerProfile({ displayName, phone, cccd }) {
    const res = await rpcOn(
      db,
      "worker_identity_create_profile_guarded",
      ["VERIFIED", displayName, cccd, "CCCD_12", "1995-03-15", "MALE", phone, "Bắc Ninh", null, null, null, OWNER.app, "INTAKE_CREATE", null, null],
      CASTS.createWorker,
    );
    return { workerId: res.worker_id, workerCode: res.worker_code, cccd };
  }

  async function triggerVendorOff({
    projectId,
    displayName,
    phone = null,
    cccd,
    leaveReason = "Hết thời vụ",
    offDate = off1Ago,
    createProfile = true,
  }) {
    let workerId = null;
    if (createProfile) {
      const wp = await createWorkerProfile({ displayName, phone, cccd });
      workerId = wp.workerId;
    }
    const candId = nextUuid();
    const subId = nextUuid();
    const entryId = nextUuid();
    const empCode = `hrp-2026-${String(351000 + seq++).padStart(6, "0")}`;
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
           'vendor', 'vpm_vnd', null, 'TEMPORARY', $11::uuid,
           'CONFIRMED', now(), false
         )`,
        [
          entryId, subId, candId, OWNER.app, projectId,
          work30Ago, empCode, JSON.stringify(details), recVendorId, sysVendorTeamId, workerId,
        ],
      );
      await db.query(
        "update public.direct_entry_submissions set state = 'SUBMITTED', version = version + 1 where submission_id = $1::uuid",
        [subId],
      );
      let evVer = 1;
      for (const ev of [
        { status: "ON", effectiveDate: work30Ago },
        { status: "OFF", effectiveDate: offDate, leaveReason },
      ]) {
        const reasonId = nextUuid();
        await db.query(
          "insert into public.direct_entry_restricted_reasons (reason_id, actor_user_id, reason_text) values ($1::uuid, $2::uuid, $3)",
          [reasonId, OWNER.app, "VPM351 status event"],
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
            ev.status === "OFF" ? ev.effectiveDate : null,
            ev.status === "OFF" ? ev.leaveReason : null,
            evVer++,
            OWNER.app,
            reasonId,
          ],
        );
      }
      await db.query("commit");
    } catch (err) {
      await db.query("rollback").catch(() => {});
      throw err;
    }

    const { rows: [cycle] } = await db.query(
      `select c.care_cycle_id::text, c.contact_id::text, c.queue_state, c.stage,
              c.assigned_app_user_id::text, c.assigned_at, c.assignment_origin,
              c.priority_reclaim_due_at, c.offboarding_origin_kind,
              c.offboarding_last_project_id, c.archived_to_stop_care,
              extract(epoch from (c.priority_reclaim_due_at - c.assigned_at)) / 86400.0 as priority_days
         from public.crm_lead_sources ls
         join public.crm_care_cycles c on c.care_cycle_id = ls.care_cycle_id
        where ls.offboarding_entry_id = $1::uuid`,
      [entryId],
    );
    return { entryId, workerId, cycle };
  }

  async function updatePolicyV2(actor, overrides = {}) {
    const cur = (await rpcOn(db, "crm_get_policy_and_presets_v1", [actor.auth, actor.app], CASTS.getPolicy)).policy;
    return rpcOn(
      db,
      "crm_update_policy_settings_v2",
      [
        actor.auth,
        actor.app,
        overrides.expected_version ?? cur.version,
        overrides.lead_protection_window_days ?? cur.lead_protection_window_days,
        overrides.appointment_protection_grace_days ?? cur.appointment_protection_grace_days,
        overrides.handoff_auto_match_days ?? cur.handoff_auto_match_days,
        overrides.unworked_reclaim_hours ?? cur.unworked_reclaim_hours,
        overrides.default_offboarding_cooldown_days ?? cur.default_offboarding_cooldown_days,
        overrides.recare_cooldown_after_closed_cycle_days ?? cur.recare_cooldown_after_closed_cycle_days,
        overrides.excluded_leave_reason_keywords ?? cur.excluded_leave_reason_keywords,
        overrides.allow_agent_self_claim_queue ?? cur.allow_agent_self_claim_queue,
        overrides.reason ?? "VPM351 policy update",
        overrides.idempotency_key ?? nextIdem("polv2"),
        overrides.auto_assign_offboarding_to_recruiter ?? cur.auto_assign_offboarding_to_recruiter,
        overrides.recruiter_offboarding_priority_days ?? cur.recruiter_offboarding_priority_days,
        overrides.auto_assign_web_lead_to_pm ?? cur.auto_assign_web_lead_to_pm,
        overrides.web_lead_pm_priority_days ?? cur.web_lead_pm_priority_days,
        overrides.auto_weighted_dispatch_enabled ?? cur.auto_weighted_dispatch_enabled,
        "auto_assign_vendor_offboarding_to_pm" in overrides
          ? overrides.auto_assign_vendor_offboarding_to_pm
          : cur.auto_assign_vendor_offboarding_to_pm,
        "vendor_offboarding_pm_priority_days" in overrides
          ? overrides.vendor_offboarding_pm_priority_days
          : cur.vendor_offboarding_pm_priority_days,
        "vendor_offboarding_pm_daily_cap" in overrides
          ? overrides.vendor_offboarding_pm_daily_cap
          : cur.vendor_offboarding_pm_daily_cap,
      ],
      CASTS.updatePolicy21,
    );
  }

  before(async () => {
    const initdb = binary("initdb");
    pgCtl = binary("pg_ctl");
    assert.ok(initdb && pgCtl, "PostgreSQL 18 binaries (initdb/pg_ctl) are required");

    tmpDir = await mkdtemp(path.join(os.tmpdir(), "crm-vpm351-pg18-"));
    pgData = path.join(tmpDir, "data");
    pgLog = path.join(tmpDir, "postgres.log");
    port = await freePort();

    runBin(initdb, ["-D", pgData, "-U", "postgres", "-A", "trust", "--encoding=UTF8", "--locale=C"]);
    runBin(
      pgCtl,
      [
        "-D", pgData, "-l", pgLog,
        "-o", `-F -p ${port} ${process.platform === "win32" ? "" : '-k "" '}-c listen_addresses=127.0.0.1`,
        "start",
      ],
      { ignoreOutput: true },
    );
    started = true;

    db = await connect(port, "postgres", "crm_vpm351_setup");
    await db.query("create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;");
    await db.query(
      "create schema if not exists auth;" +
        " create table if not exists auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}'::jsonb);" +
        " create table if not exists auth.sessions (id uuid primary key, user_id uuid not null, created_at timestamptz not null default now(), not_after timestamptz);",
    );

    const dbUrl = `postgres://postgres@127.0.0.1:${port}/postgres`;
    const applyRes = await runMigrationApply({
      directory: MIGRATION_DIR,
      loadConfig: async () => ({ databaseUrl: dbUrl, projectRef: "crmvpm351pg18", usesPooler: false }),
      createClient: (url) => new Client({ connectionString: url }),
      log: () => {},
      errorLog: (m) => console.error(m),
    });
    assert.ok(applyRes.appliedCount >= 351, `expected >= 351 migrations, got ${applyRes.appliedCount}`);

    await db.query("insert into auth.users (id, email) values ($1::uuid, $2)", [OWNER.auth, OWNER.email]);
    await db.query(
      `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
       values ($1::uuid, $2::uuid, $3, true, true, 1)`,
      [OWNER.app, OWNER.auth, OWNER.name],
    );
    await db.query(
      `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason)
       select g.group_id, $1::uuid, 'ADMIN_ASSIGNMENT', 'Seed VPM351 owner'
         from public.authz_user_groups g where g.code = 'SYSTEM_ADMIN'`,
      [OWNER.app],
    );

    const { rows: [dRow] } = await db.query(
      `select (public.direct_entry_authorization_date() - 30)::text as d30,
              (public.direct_entry_authorization_date() - 1)::text as d1`,
    );
    work30Ago = dRow.d30;
    off1Ago = dRow.d1;

    const { rows: depts } = await db.query(
      "select department_id::text, system_key from public.organization_departments where system_key is not null",
    );
    deptByKey = Object.fromEntries(depts.map((d) => [d.system_key, d.department_id]));

    await db.query(
      `insert into public.direct_entry_projects (project_id, display_name, active)
       values ('PROJ_VPM_1PM', 'Dự án 1 QLDA Vendor', true),
              ('PROJ_VPM_2PM', 'Dự án 2 QLDA Vendor', true),
              ('PROJ_VPM_0PM', 'Dự án 0 QLDA CRM', true),
              ('PROJ_VPM_NOPM', 'Dự án Chưa Gán QLDA', true),
              ('PROJ_VPM_RACE_A', 'Dự án Race A', true),
              ('PROJ_VPM_RACE_B', 'Dự án Race B', true),
              ('PROJ_VPM_TZ', 'Dự án Múi Giờ VN', true)`,
    );
    await db.query(
      `insert into public.direct_entry_labor_types (labor_type_key, display_name, reporting_key, sort_order, active)
       values ('CHINH_THUC', 'Chính thức', 'chinh_thuc', 10, true)
       on conflict (labor_type_key) do update set active = true`,
    );

    teamId = nextUuid();
    await db.query(
      "insert into public.teams (team_id, code, display_name, active) values ($1::uuid, 'VPM351_TEAM', 'Đội Tuyển Dụng VPM351', true)",
      [teamId],
    );
    const { rows: [svt] } = await db.query("select public.direct_entry_system_vendor_team_id()::text as team_id");
    sysVendorTeamId = svt.team_id;

    await db.query(
      "insert into public.vendors (vendor_id, display_name, active, version) values ('vpm_vnd', 'NCC Vendor Hybrid 351', true, 1)",
    );
    recVendorId = nextUuid();
    await db.query(
      "insert into public.recruiters (recruiter_id, display_name, active) values ($1::uuid, 'CTV Vendor 351', true)",
      [recVendorId],
    );
    await db.query(
      "insert into public.recruiter_provider_memberships (recruiter_id, provider_type, vendor_id, valid_from, is_current) values ($1::uuid, 'vendor', 'vpm_vnd', '2020-01-01', true)",
      [recVendorId],
    );

    actors.pmSingle = await seedUser("vpm.pm1", "QLDA Dự Án Một");
    actors.pmMultiA = await seedUser("vpm.pma", "QLDA Nhóm A");
    actors.pmMultiB = await seedUser("vpm.pmb", "QLDA Nhóm B");
    actors.pmRace = await seedUser("vpm.pmrace", "QLDA Race Liên Dự Án");
    actors.pmTz = await seedUser("vpm.pmtz", "QLDA Múi Giờ VN");
    actors.hrpRec = await seedUser("vpm.hrprec", "NVTD Gốc HRP 351");
    actors.pmNoCrm = await seedUser("vpm.nocrm", "QLDA Chưa Bật CRM");
    actors.agent = await seedUser("vpm.agent", "NVTD Thường", { deptKey: "MARKETING" });
    actors.manager = await seedUser("vpm.mgr", "Quản Lý CRM", { deptKey: "MARKETING" });
    actors.admin = await seedUser("vpm.adm", "Quản Trị CRM", { deptKey: "MARKETING" });

    await createCrmGroup("VPM351_AGENT", "VPM351 Agents", "CRM_AGENT", [
      actors.pmSingle, actors.pmMultiA, actors.pmMultiB, actors.pmRace, actors.pmTz, actors.hrpRec, actors.agent,
    ]);
    await createCrmGroup("VPM351_MGR", "VPM351 Managers", "CRM_MANAGER", [actors.manager]);
    await createCrmGroup("VPM351_ADM", "VPM351 Admins", "CRM_ADMIN", [actors.admin]);

    const recPmSingle = await seedHrpRecruiter("QLDA Dự Án Một", actors.pmSingle);
    const recPmMultiA = await seedHrpRecruiter("QLDA Nhóm A", actors.pmMultiA);
    const recPmMultiB = await seedHrpRecruiter("QLDA Nhóm B", actors.pmMultiB);
    const recPmRace = await seedHrpRecruiter("QLDA Race Liên Dự Án", actors.pmRace);
    const recPmTz = await seedHrpRecruiter("QLDA Múi Giờ VN", actors.pmTz);
    recHrpId = await seedHrpRecruiter("NVTD Gốc HRP 351", actors.hrpRec);
    const recPmNoCrm = await seedHrpRecruiter("QLDA Chưa Bật CRM", actors.pmNoCrm);

    await db.query(
      `insert into public.direct_entry_project_manager_assignments (project_id, manager_recruiter_id, valid_from, is_current)
       values ('PROJ_VPM_1PM', $1::uuid, '2026-01-01', true),
              ('PROJ_VPM_2PM', $2::uuid, '2026-01-01', true),
              ('PROJ_VPM_2PM', $3::uuid, '2026-01-01', true),
              ('PROJ_VPM_0PM', $4::uuid, '2026-01-01', true),
              ('PROJ_VPM_RACE_A', $5::uuid, '2026-01-01', true),
              ('PROJ_VPM_RACE_B', $5::uuid, '2026-01-01', true),
              ('PROJ_VPM_TZ', $6::uuid, '2026-01-01', true)`,
      [recPmSingle, recPmMultiA, recPmMultiB, recPmNoCrm, recPmRace, recPmTz],
    );
  });

  after(async () => {
    if (db) await db.end().catch(() => {});
    if (started && pgCtl) {
      spawnSync(pgCtl, ["-D", pgData, "-m", "immediate", "stop"], { windowsHide: true, stdio: "ignore" });
    }
    if (tmpDir) {
      await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  });

  it("8. crm_update_policy_settings_v2 defaults, bounds, audit revisions & null-preserving backward compatibility", async () => {
    // Zero PGRST203 overloads across crm_update_policy_settings_v1 & v2
    const { rows: sigRows } = await db.query(
      `select p.proname, p.pronargs
         from pg_catalog.pg_proc p
         join pg_catalog.pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public'
          and p.proname in ('crm_update_policy_settings_v1', 'crm_update_policy_settings_v2')
        order by p.proname`,
    );
    assert.deepEqual(sigRows, [
      { proname: "crm_update_policy_settings_v1", pronargs: 18 },
      { proname: "crm_update_policy_settings_v2", pronargs: 21 },
    ]);

    // Defaults (Migration #394: auto_assign_vendor_offboarding_to_pm defaults to FALSE -> dedicated Kho Vendor)
    const init = await rpcOn(db, "crm_get_policy_and_presets_v1", [actors.admin.auth, actors.admin.app], CASTS.getPolicy);
    assert.equal(init.policy.auto_assign_vendor_offboarding_to_pm, false);
    assert.equal(init.policy.vendor_offboarding_pm_priority_days, 7);
    assert.equal(init.policy.vendor_offboarding_pm_daily_cap, 15);

    // RBAC: manager denied
    await expectRpcError(
      db,
      "crm_update_policy_settings_v2",
      [
        actors.manager.auth, actors.manager.app, init.policy.version,
        30, 7, 7, 24, 14, 30, ["sa thải"], false, "mgr forbidden", nextIdem("mgr_forb"),
        true, 7, true, 3, false, true, 10, 20,
      ],
      CASTS.updatePolicy21,
      "PT403",
      /CRM_FORBIDDEN/,
    );

    // Bounds: X3 priority_days 0 / 91 & daily_cap 0 / 201 -> PT400
    for (const [days, cap] of [[0, 15], [91, 15], [7, 0], [7, 201]]) {
      await expectRpcError(
        db,
        "crm_update_policy_settings_v2",
        [
          actors.admin.auth, actors.admin.app, init.policy.version,
          30, 7, 7, 24, 14, 30, ["sa thải"], false, "bad bounds", nextIdem("bad_bnd"),
          true, 7, true, 3, false, true, days, cap,
        ],
        CASTS.updatePolicy21,
        "PT400",
        /CRM_VALIDATION_ERROR/,
      );
    }

    // Valid update: set X3 = 10 days, daily_cap = 25, auto = true
    const updated = await updatePolicyV2(actors.admin, {
      auto_assign_vendor_offboarding_to_pm: true,
      vendor_offboarding_pm_priority_days: 10,
      vendor_offboarding_pm_daily_cap: 25,
      reason: "Chỉnh thử X3 và trần ngày",
    });
    assert.equal(updated.policy.auto_assign_vendor_offboarding_to_pm, true);
    assert.equal(updated.policy.vendor_offboarding_pm_priority_days, 10);
    assert.equal(updated.policy.vendor_offboarding_pm_daily_cap, 25);

    // Stale expected_version -> PT409
    await expectRpcError(
      db,
      "crm_update_policy_settings_v2",
      [
        actors.admin.auth, actors.admin.app, init.policy.version,
        30, 7, 7, 24, 14, 30, ["sa thải"], false, "stale", nextIdem("stale_v2"),
        true, 7, true, 3, false, true, 7, 15,
      ],
      CASTS.updatePolicy21,
      "PT409",
      /VERSION_CONFLICT/,
    );

    // Audit revision captures before & after snapshots for all 3 new fields
    const { rows: [rev] } = await db.query(
      "select before_snapshot, after_snapshot from public.crm_policy_revisions where version = $1",
      [updated.policy.version],
    );
    assert.equal(rev.before_snapshot.auto_assign_vendor_offboarding_to_pm, false);
    assert.equal(rev.before_snapshot.vendor_offboarding_pm_priority_days, 7);
    assert.equal(rev.before_snapshot.vendor_offboarding_pm_daily_cap, 15);
    assert.equal(rev.after_snapshot.auto_assign_vendor_offboarding_to_pm, true);
    assert.equal(rev.after_snapshot.vendor_offboarding_pm_priority_days, 10);
    assert.equal(rev.after_snapshot.vendor_offboarding_pm_daily_cap, 25);

    // Backward compatibility: passing NULL for the 3 optional params preserves saved values!
    const preserved = await updatePolicyV2(actors.admin, {
      auto_assign_vendor_offboarding_to_pm: null,
      vendor_offboarding_pm_priority_days: null,
      vendor_offboarding_pm_daily_cap: null,
      reason: "Cập nhật khác không chạm X3",
    });
    assert.equal(preserved.policy.auto_assign_vendor_offboarding_to_pm, true);
    assert.equal(preserved.policy.vendor_offboarding_pm_priority_days, 10);
    assert.equal(preserved.policy.vendor_offboarding_pm_daily_cap, 25);

    // Enable opt-in auto_assign_vendor_offboarding_to_pm=true for Flow A PM-priority tests below
    const restored = await updatePolicyV2(actors.admin, {
      auto_assign_vendor_offboarding_to_pm: true,
      vendor_offboarding_pm_priority_days: 7,
      vendor_offboarding_pm_daily_cap: 15,
      auto_weighted_dispatch_enabled: false,
      reason: "Bật opt-in tự giao QLDA để test luồng Flow A",
    });
    assert.equal(restored.policy.auto_assign_vendor_offboarding_to_pm, true);
    assert.equal(restored.policy.vendor_offboarding_pm_priority_days, 7);
    assert.equal(restored.policy.vendor_offboarding_pm_daily_cap, 15);
  });

  it("1 & 2. Vendor OFF with phone -> auto-assigned immediately to PM (PRIORITY_OFFBOARDING_VENDOR_PM, X3); without phone -> stays QUEUED", async () => {
    // 1. Vendor OFF with valid phone -> auto-assigned to pmSingle with X3 = 7d
    const resPhone = await triggerVendorOff({
      projectId: "PROJ_VPM_1PM",
      displayName: "Nguyễn Vendor Có SĐT 1",
      phone: "0985100001",
      cccd: "079200351001",
    });
    assert.ok(resPhone.cycle);
    assert.equal(resPhone.cycle.queue_state, "ASSIGNED");
    assert.equal(resPhone.cycle.assigned_app_user_id, actors.pmSingle.app);
    assert.equal(resPhone.cycle.assignment_origin, "PRIORITY_OFFBOARDING_VENDOR_PM");
    assert.equal(resPhone.cycle.offboarding_origin_kind, "VENDOR");
    assert.equal(resPhone.cycle.offboarding_last_project_id, "PROJ_VPM_1PM");
    assert.ok(
      Math.abs(Number(resPhone.cycle.priority_days) - 7) < 0.05,
      `expected ~7d X3 priority window, got ${resPhone.cycle.priority_days}`,
    );

    const { rows: [ev] } = await db.query(
      `select event_kind, to_app_user_id::text, reason, metadata
         from public.crm_assignment_events
        where care_cycle_id = $1::uuid`,
      [resPhone.cycle.care_cycle_id],
    );
    assert.equal(ev.event_kind, "PRIORITY_AUTO_ASSIGN");
    assert.equal(ev.to_app_user_id, actors.pmSingle.app);
    assert.equal(ev.reason, "PRIORITY_OFFBOARDING_VENDOR_PM");
    assert.equal(ev.metadata.entry_id, resPhone.entryId);
    assert.equal(ev.metadata.project_id, "PROJ_VPM_1PM");
    assert.equal(ev.metadata.offboarding_origin_kind, "VENDOR");
    assert.equal(ev.metadata.priority_days, 7);
    assert.equal(ev.metadata.daily_cap, 15);

    // 2. Vendor OFF without phone -> Option A: MUST NOT enter CRM / Kho Lead chung
    const resNoPhone = await triggerVendorOff({
      projectId: "PROJ_VPM_1PM",
      displayName: "Trần Vendor Không SĐT",
      phone: null,
      cccd: "079200351002",
      createProfile: false,
    });
    assert.equal(resNoPhone.cycle ?? null, null, "Option A: phone-less Vendor offboarding must NOT create CRM care_cycle");
  });

  it("3 & 4. Daily cap brake (cap = 2) on 1-PM & 2-PM projects balances PMs and keeps excess in QUEUED (never WEIGHTED_AUTO_DISPATCH)", async () => {
    // Enable auto_weighted_dispatch_enabled = true to prove VENDOR excess NEVER falls through to weighted dispatch
    // Set daily_cap = 2 (note: pmSingle already received 1 auto-assign in Test 1 today!)
    await updatePolicyV2(actors.admin, {
      auto_assign_vendor_offboarding_to_pm: true,
      vendor_offboarding_pm_priority_days: 7,
      vendor_offboarding_pm_daily_cap: 2,
      auto_weighted_dispatch_enabled: true,
      reason: "Test phanh daily_cap = 2",
    });

    // On PROJ_VPM_1PM: pmSingle already has 1 today -> 2nd succeeds, 3rd stays QUEUED!
    const single2 = await triggerVendorOff({
      projectId: "PROJ_VPM_1PM",
      displayName: "Lê Vendor Single 2",
      phone: "0985100003",
      cccd: "079200351003",
    });
    assert.equal(single2.cycle.queue_state, "ASSIGNED");
    assert.equal(single2.cycle.assigned_app_user_id, actors.pmSingle.app);
    assert.equal(single2.cycle.assignment_origin, "PRIORITY_OFFBOARDING_VENDOR_PM");

    const single3Overflow = await triggerVendorOff({
      projectId: "PROJ_VPM_1PM",
      displayName: "Phạm Vendor Single 3 Vượt Trần",
      phone: "0985100004",
      cccd: "079200351004",
    });
    assert.equal(single3Overflow.cycle.queue_state, "QUEUED", "3rd Vendor OFF same day must hit daily_cap=2 brake and stay QUEUED");
    assert.equal(single3Overflow.cycle.assigned_app_user_id, null);
    assert.equal(single3Overflow.cycle.assignment_origin, null);
    assert.equal(single3Overflow.cycle.priority_reclaim_due_at, null);

    // On PROJ_VPM_2PM (2 PMs: pmMultiA & pmMultiB, each cap = 2 -> total 4 auto-assigned, 5th stays QUEUED)
    const multiResults = [];
    for (let i = 1; i <= 5; i += 1) {
      multiResults.push(
        await triggerVendorOff({
          projectId: "PROJ_VPM_2PM",
          displayName: `Vũ Vendor 2PM ${i}`,
          phone: `098510010${i}`,
          cccd: `07920035110${i}`,
        }),
      );
    }

    const first4 = multiResults.slice(0, 4);
    assert.ok(first4.every((r) => r.cycle.queue_state === "ASSIGNED"));
    assert.ok(first4.every((r) => r.cycle.assignment_origin === "PRIORITY_OFFBOARDING_VENDOR_PM"));
    const countA = first4.filter((r) => r.cycle.assigned_app_user_id === actors.pmMultiA.app).length;
    const countB = first4.filter((r) => r.cycle.assigned_app_user_id === actors.pmMultiB.app).length;
    assert.equal(countA, 2, `pmMultiA must receive exact 2 (up to daily_cap=2), got ${countA}`);
    assert.equal(countB, 2, `pmMultiB must receive exact 2 (up to daily_cap=2), got ${countB}`);

    const fifthOverflow = multiResults[4];
    assert.equal(fifthOverflow.cycle.queue_state, "QUEUED", "5th Vendor OFF on 2-PM project (both capped at 2) must stay QUEUED");
    assert.equal(fifthOverflow.cycle.assigned_app_user_id, null);
    assert.equal(fifthOverflow.cycle.assignment_origin, null);
  });

  it("5. Disabled toggle or 0 eligible CRM PMs keeps Vendor OFF in QUEUED", async () => {
    // 0 eligible CRM PMs (PROJ_VPM_0PM has PM without CRM role; PROJ_VPM_NOPM has 0 PMs)
    const res0Pm = await triggerVendorOff({
      projectId: "PROJ_VPM_0PM",
      displayName: "Đặng Vendor 0PM CRM",
      phone: "0985100201",
      cccd: "079200351201",
    });
    assert.equal(res0Pm.cycle.queue_state, "QUEUED");
    assert.equal(res0Pm.cycle.assigned_app_user_id, null);
    assert.equal(res0Pm.cycle.assignment_origin, null);

    const resNoPm = await triggerVendorOff({
      projectId: "PROJ_VPM_NOPM",
      displayName: "Hoàng Vendor Chưa Có QLDA",
      phone: "0985100202",
      cccd: "079200351202",
    });
    assert.equal(resNoPm.cycle.queue_state, "QUEUED");
    assert.equal(resNoPm.cycle.assigned_app_user_id, null);

    // Toggle off auto_assign_vendor_offboarding_to_pm = false (even with high cap=15 on 1-PM project)
    await updatePolicyV2(actors.admin, {
      auto_assign_vendor_offboarding_to_pm: false,
      vendor_offboarding_pm_priority_days: 7,
      vendor_offboarding_pm_daily_cap: 15,
      auto_weighted_dispatch_enabled: true,
      reason: "Tắt tự động giao Vendor OFF cho QLDA",
    });
    const resDisabled = await triggerVendorOff({
      projectId: "PROJ_VPM_1PM",
      displayName: "Bùi Vendor Tắt Auto",
      phone: "0985100203",
      cccd: "079200351203",
    });
    assert.equal(resDisabled.cycle.queue_state, "QUEUED");
    assert.equal(resDisabled.cycle.assigned_app_user_id, null);
    assert.equal(resDisabled.cycle.assignment_origin, null);

    // Excluded leave reason still routes directly to Kho Ngừng chăm sóc when keywords are explicitly configured
    await updatePolicyV2(actors.admin, {
      excluded_leave_reason_keywords: ["sa thải", "kỷ luật"],
      auto_assign_vendor_offboarding_to_pm: true,
      vendor_offboarding_pm_priority_days: 7,
      vendor_offboarding_pm_daily_cap: 15,
      auto_weighted_dispatch_enabled: true,
      reason: "Bật lại auto để kiểm tra loại trừ kỷ luật",
    });
    const resDisciplinary = await triggerVendorOff({
      projectId: "PROJ_VPM_1PM",
      displayName: "Đỗ Vendor Kỷ Luật",
      phone: "0985100204",
      cccd: "079200351204",
      leaveReason: "Vi phạm kỷ luật nặng bị sa thải",
    });
    assert.equal(resDisciplinary.cycle.queue_state, "CLOSED");
    assert.equal(resDisciplinary.cycle.archived_to_stop_care, true);
    assert.equal(resDisciplinary.cycle.assigned_app_user_id, null);
  });

  it("6. Expired X3 priority cycle reclaimed to QUEUED by cron RPC and NEVER auto-dispatched to WEIGHTED_AUTO_DISPATCH", async () => {
    await updatePolicyV2(actors.admin, {
      auto_assign_vendor_offboarding_to_pm: true,
      vendor_offboarding_pm_priority_days: 5,
      vendor_offboarding_pm_daily_cap: 15,
      auto_weighted_dispatch_enabled: true,
      reason: "Bật auto_weighted để xác minh reclaim Vendor không đẩy sang weighted",
    });

    const expTarget = await triggerVendorOff({
      projectId: "PROJ_VPM_1PM",
      displayName: "Ngô Vendor Quá Hạn X3",
      phone: "0985100301",
      cccd: "079200351301",
    });
    assert.equal(expTarget.cycle.queue_state, "ASSIGNED");
    assert.equal(expTarget.cycle.assignment_origin, "PRIORITY_OFFBOARDING_VENDOR_PM");
    assert.ok(Math.abs(Number(expTarget.cycle.priority_days) - 5) < 0.05);

    // Backdate priority_reclaim_due_at into the past
    await db.query(
      `update public.crm_care_cycles
          set priority_reclaim_due_at = now() - interval '2 hours'
        where care_cycle_id = $1::uuid`,
      [expTarget.cycle.care_cycle_id],
    );

    const reclaimRes = await rpcOn(
      db,
      "crm_reclaim_expired_priority_cycles_internal_v1",
      [200],
      CASTS.reclaimInternal,
    );
    assert.ok(reclaimRes.reclaimed_cycle_ids.includes(expTarget.cycle.care_cycle_id));
    assert.equal(
      reclaimRes.assignments.some((a) => a.care_cycle_id === expTarget.cycle.care_cycle_id),
      false,
      "Expired VENDOR PM priority cycle must NEVER be pushed to WEIGHTED_AUTO_DISPATCH",
    );

    const { rows: [afterReclaim] } = await db.query(
      `select queue_state, assigned_app_user_id, assignment_origin, priority_reclaim_due_at,
              previous_assigned_app_user_id::text, last_reclaim_reason, reclaimed_to_pool_count
         from public.crm_care_cycles
        where care_cycle_id = $1::uuid`,
      [expTarget.cycle.care_cycle_id],
    );
    assert.equal(afterReclaim.queue_state, "QUEUED");
    assert.equal(afterReclaim.assigned_app_user_id, null);
    assert.equal(afterReclaim.assignment_origin, null);
    assert.equal(afterReclaim.priority_reclaim_due_at, null);
    assert.equal(afterReclaim.previous_assigned_app_user_id, actors.pmSingle.app);
    assert.equal(afterReclaim.last_reclaim_reason, "PRIORITY_WINDOW_EXPIRED:PRIORITY_OFFBOARDING_VENDOR_PM");
    assert.equal(afterReclaim.reclaimed_to_pool_count, 1);

    const { rows: [reclaimEv] } = await db.query(
      `select event_kind, from_app_user_id::text, reason, metadata
         from public.crm_assignment_events
        where care_cycle_id = $1::uuid
          and event_kind = 'RECLAIM_PRIORITY_EXPIRED'`,
      [expTarget.cycle.care_cycle_id],
    );
    assert.equal(reclaimEv.from_app_user_id, actors.pmSingle.app);
    assert.equal(reclaimEv.metadata.previous_assignment_origin, "PRIORITY_OFFBOARDING_VENDOR_PM");
  });

  it("7. Manual 1-click ASSIGN_TO_LAST_PROJECT_PM: RBAC, targeted IDs (bypass daily_cap + skipped_no_pm_count) & filtered 2-PM balanced batch", async () => {
    // Tighten daily_cap to 1 (pmSingle, pmMultiA, pmMultiB ALREADY exceeded cap=1 today!)
    // and disable auto-assign so new Vendor OFF entries land in QUEUED for manual 1-click testing
    await updatePolicyV2(actors.admin, {
      auto_assign_vendor_offboarding_to_pm: false,
      vendor_offboarding_pm_priority_days: 9,
      vendor_offboarding_pm_daily_cap: 1,
      auto_weighted_dispatch_enabled: false,
      reason: "Chuẩn bị dữ liệu xả tay ASSIGN_TO_LAST_PROJECT_PM",
    });

    const qSingle = await triggerVendorOff({
      projectId: "PROJ_VPM_1PM",
      displayName: "Trịnh Thủ Công 1PM",
      phone: "0985100401",
      cccd: "079200351401",
    });
    const qNoPm = await triggerVendorOff({
      projectId: "PROJ_VPM_NOPM",
      displayName: "Phan Thủ Công 0PM",
      phone: "0985100402",
      cccd: "079200351402",
    });
    assert.equal(qSingle.cycle.queue_state, "QUEUED");
    assert.equal(qNoPm.cycle.queue_state, "QUEUED");

    // Pick an already-ASSIGNED cycle to verify targeted skipped vs skipped_no_pm_count distinction
    const { rows: [alreadyAssigned] } = await db.query(
      `select care_cycle_id::text from public.crm_care_cycles where queue_state = 'ASSIGNED' limit 1`,
    );
    assert.ok(alreadyAssigned?.care_cycle_id);

    // RBAC: CRM_AGENT (and PM without CRM_MANAGER) rejected with PT403 CRM_FORBIDDEN
    for (const deniedActor of [actors.agent, actors.pmSingle]) {
      await expectRpcError(
        db,
        "crm_assign_or_claim_cycles_v3",
        [
          deniedActor.auth, deniedActor.app, "ASSIGN_TO_LAST_PROJECT_PM",
          [qSingle.cycle.care_cycle_id], null, null, "Agent thử chia", nextIdem("deny_lpm"),
          "ALL", null, null, null, null, null, true, null,
        ],
        CASTS.assignClaimV3,
        "PT403",
        /CRM_FORBIDDEN/,
      );
    }

    // Mode A: Manager targeted IDs [qSingle (1PM, already past daily_cap=1!), qNoPm (0PM), alreadyAssigned]
    const manualTargeted = await rpcOn(
      db,
      "crm_assign_or_claim_cycles_v3",
      [
        actors.manager.auth, actors.manager.app, "ASSIGN_TO_LAST_PROJECT_PM",
        [qSingle.cycle.care_cycle_id, qNoPm.cycle.care_cycle_id, alreadyAssigned.care_cycle_id],
        null, null, "Quản lý xả tay theo dự án gần nhất", nextIdem("man_lpm_ids"),
        "ALL", null, null, null, null, null, true, null,
      ],
      CASTS.assignClaimV3,
    );
    assert.equal(manualTargeted.action, "ASSIGN_TO_LAST_PROJECT_PM");
    assert.equal(manualTargeted.affected_count, 1);
    assert.equal(manualTargeted.dispatched_count, 1);
    assert.deepEqual(manualTargeted.affected_cycle_ids, [qSingle.cycle.care_cycle_id]);
    assert.equal(manualTargeted.skipped_no_pm_count, 1, "exact 1 cycle skipped due to 0 eligible PM");
    assert.equal(manualTargeted.skipped_count, 2, "total skipped = 1 no-PM + 1 already-assigned");
    assert.equal(manualTargeted.assignments.length, 1);
    assert.equal(manualTargeted.assignments[0].care_cycle_id, qSingle.cycle.care_cycle_id);
    assert.equal(manualTargeted.assignments[0].project_id, "PROJ_VPM_1PM");
    assert.equal(manualTargeted.assignments[0].assigned_app_user_id, actors.pmSingle.app);
    assert.ok(manualTargeted.assignments[0].priority_reclaim_due_at);

    // Verify DB state & MANUAL_ASSIGN audit event
    const { rows: [afterManualSingle] } = await db.query(
      `select queue_state, assigned_app_user_id::text, assignment_origin,
              extract(epoch from (priority_reclaim_due_at - assigned_at)) / 86400.0 as priority_days
         from public.crm_care_cycles
        where care_cycle_id = $1::uuid`,
      [qSingle.cycle.care_cycle_id],
    );
    assert.equal(afterManualSingle.queue_state, "ASSIGNED");
    assert.equal(afterManualSingle.assigned_app_user_id, actors.pmSingle.app);
    assert.equal(afterManualSingle.assignment_origin, "PRIORITY_OFFBOARDING_VENDOR_PM");
    assert.ok(Math.abs(Number(afterManualSingle.priority_days) - 9) < 0.05);

    const { rows: [manualEv] } = await db.query(
      `select event_kind, actor_app_user_id::text, to_app_user_id::text, reason, metadata
         from public.crm_assignment_events
        where care_cycle_id = $1::uuid
        order by created_at desc limit 1`,
      [qSingle.cycle.care_cycle_id],
    );
    assert.equal(manualEv.event_kind, "MANUAL_ASSIGN");
    assert.equal(manualEv.actor_app_user_id, actors.manager.app);
    assert.equal(manualEv.to_app_user_id, actors.pmSingle.app);
    assert.equal(manualEv.reason, "Quản lý xả tay theo dự án gần nhất");
    assert.equal(manualEv.metadata.project_id, "PROJ_VPM_1PM");
    assert.equal(manualEv.metadata.priority_days, 9);
    assert.equal(manualEv.metadata.assignment_origin, "PRIORITY_OFFBOARDING_VENDOR_PM");

    // Verify qNoPm remained QUEUED
    const { rows: [stillQueuedNoPm] } = await db.query(
      "select queue_state, assigned_app_user_id from public.crm_care_cycles where care_cycle_id = $1::uuid",
      [qNoPm.cycle.care_cycle_id],
    );
    assert.equal(stillQueuedNoPm.queue_state, "QUEUED");
    assert.equal(stillQueuedNoPm.assigned_app_user_id, null);

    // Mode B: Filter-aware Kho Lead batch on 2-PM project (4 QUEUED Vendor leads -> balanced across BOTH pmMultiA & pmMultiB)
    const batchQueuedIds = [];
    for (let i = 1; i <= 4; i += 1) {
      const r = await triggerVendorOff({
        projectId: "PROJ_VPM_2PM",
        displayName: `Lý Thủ Công Batch 2PM ${i}`,
        phone: `098510050${i}`,
        cccd: `07920035150${i}`,
      });
      assert.equal(r.cycle.queue_state, "QUEUED");
      batchQueuedIds.push(r.cycle.care_cycle_id);
    }

    const manualFiltered = await rpcOn(
      db,
      "crm_assign_or_claim_cycles_v3",
      [
        actors.manager.auth, actors.manager.app, "ASSIGN_TO_LAST_PROJECT_PM",
        null, null, 20, null, nextIdem("man_lpm_batch"),
        "VENDOR_OFFBOARDING", "OFFBOARDING", "VENDOR", "PROJ_VPM_2PM",
        null, null, true, "Lý Thủ Công Batch 2PM",
      ],
      CASTS.assignClaimV3,
    );
    assert.equal(manualFiltered.affected_count, 4);
    assert.equal(manualFiltered.dispatched_count, 4);
    assert.equal(manualFiltered.skipped_no_pm_count, 0);
    assert.deepEqual(manualFiltered.affected_cycle_ids.slice().sort(), batchQueuedIds.slice().sort());
    const batchCountA = manualFiltered.assignments.filter((a) => a.assigned_app_user_id === actors.pmMultiA.app).length;
    const batchCountB = manualFiltered.assignments.filter((a) => a.assigned_app_user_id === actors.pmMultiB.app).length;
    assert.equal(batchCountA + batchCountB, 4);
    assert.ok(batchCountA >= 1 && batchCountB >= 1, `expected balanced load across 2 PMs via v_batch_map, got A=${batchCountA}, B=${batchCountB}`);
    assert.ok(manualFiltered.assignments.every((a) => a.project_id === "PROJ_VPM_2PM"));

    // Filter-aware batch on 0-PM project reports exact skipped_no_pm_count and leaves rows QUEUED
    const manualNoPmBatch = await rpcOn(
      db,
      "crm_assign_or_claim_cycles_v3",
      [
        actors.manager.auth, actors.manager.app, "ASSIGN_TO_LAST_PROJECT_PM",
        null, null, 20, null, nextIdem("man_lpm_nopm_batch"),
        "VENDOR_OFFBOARDING", "OFFBOARDING", "VENDOR", "PROJ_VPM_NOPM",
        null, null, true, null,
      ],
      CASTS.assignClaimV3,
    );
    assert.equal(manualNoPmBatch.affected_count, 0);
    assert.equal(manualNoPmBatch.dispatched_count, 0);
    assert.ok(manualNoPmBatch.skipped_no_pm_count >= 2);
    assert.equal(manualNoPmBatch.skipped_count, manualNoPmBatch.skipped_no_pm_count);
  });

  it("9. Cross-project concurrent daily_cap race (2 parallel PG18 connections on 2 projects sharing 1 PM): 0 deadlocks, 0 overshoot", async () => {
    await updatePolicyV2(actors.admin, {
      auto_assign_vendor_offboarding_to_pm: true,
      vendor_offboarding_pm_priority_days: 7,
      vendor_offboarding_pm_daily_cap: 2,
      auto_weighted_dispatch_enabled: true,
      reason: "Test race daily_cap liên dự án",
    });

    // Bring pmRace to daily_cap - 1 (= 1)
    const first = await triggerVendorOff({
      projectId: "PROJ_VPM_RACE_A",
      displayName: "Race Pre Cap 1",
      phone: "0985200001",
      cccd: "079200352001",
    });
    assert.equal(first.cycle.queue_state, "ASSIGNED");
    assert.equal(first.cycle.assigned_app_user_id, actors.pmRace.app);

    // Pre-create 2 ON Vendor entries on 2 DIFFERENT projects both managed by pmRace
    async function seedOnVendorEntry(projectId, displayName, phone, cccd) {
      const wp = await createWorkerProfile({ displayName, phone, cccd });
      const candId = nextUuid();
      const subId = nextUuid();
      const entryId = nextUuid();
      const empCode = `hrp-2026-${String(352000 + seq++).padStart(6, "0")}`;
      const details = {
        display_name: displayName,
        date_of_birth: { state: "unknown" },
        national_id: { state: "provided", value: cccd },
        address: { state: "unknown" },
        phone: { state: "provided", value: phone },
      };
      await db.query("begin");
      try {
        await db.query("insert into public.direct_entry_candidates (candidate_id) values ($1::uuid)", [candId]);
        await db.query("insert into public.direct_entry_submissions (submission_id, created_by_user_id, state) values ($1::uuid, $2::uuid, 'DRAFT')", [subId, OWNER.app]);
        await db.query(
          `insert into public.direct_entries (
             entry_id, submission_id, candidate_id, created_by_user_id, project_id,
             first_work_date, employee_code, worker_details, recruiter_id, team_id,
             provider_type, vendor_id, collaborator_id, labor_type, worker_id,
             intake_confirmation_status, intake_confirmed_at, transfer_activation_pending
           ) values (
             $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5,
             $6::date, $7, $8::jsonb, $9::uuid, $10::uuid,
             'vendor', 'vpm_vnd', null, 'TEMPORARY', $11::uuid,
             'CONFIRMED', now(), false
           )`,
          [entryId, subId, candId, OWNER.app, projectId, work30Ago, empCode, JSON.stringify(details), recVendorId, sysVendorTeamId, wp.workerId],
        );
        await db.query("update public.direct_entry_submissions set state = 'SUBMITTED', version = version + 1 where submission_id = $1::uuid", [subId]);
        const reasonId = nextUuid();
        await db.query("insert into public.direct_entry_restricted_reasons (reason_id, actor_user_id, reason_text) values ($1::uuid, $2::uuid, 'Race ON')", [reasonId, OWNER.app]);
        await db.query(
          `insert into public.direct_entry_employment_status_events (
             entry_id, status, effective_date, version, actor_user_id, reason_id
           ) values ($1::uuid, 'ON', $2::date, 1, $3::uuid, $4::uuid)`,
          [entryId, work30Ago, OWNER.app, reasonId],
        );
        await db.query("commit");
      } catch (err) {
        await db.query("rollback").catch(() => {});
        throw err;
      }
      return entryId;
    }

    const entryRaceA = await seedOnVendorEntry("PROJ_VPM_RACE_A", "Race Concurrent A", "0985200002", "079200352002");
    const entryRaceB = await seedOnVendorEntry("PROJ_VPM_RACE_B", "Race Concurrent B", "0985200003", "079200352003");

    const conn1 = await connect(port, "postgres", "vpm351_race_1");
    const conn2 = await connect(port, "postgres", "vpm351_race_2");
    try {
      async function fireOff(client, entryId) {
        const reasonId = nextUuid();
        await client.query("begin");
        try {
          await client.query(
            "insert into public.direct_entry_restricted_reasons (reason_id, actor_user_id, reason_text) values ($1::uuid, $2::uuid, 'Concurrent OFF')",
            [reasonId, OWNER.app],
          );
          await client.query(
            `insert into public.direct_entry_employment_status_events (
               entry_id, status, effective_date, leave_date, leave_reason_text,
               version, actor_user_id, reason_id
             ) values ($1::uuid, 'OFF', $2::date, $2::date, 'Nghỉ đồng thời liên dự án', 2, $3::uuid, $4::uuid)`,
            [entryId, off1Ago, OWNER.app, reasonId],
          );
          await client.query("commit");
        } catch (err) {
          await client.query("rollback").catch(() => {});
          throw err;
        }
      }

      await Promise.all([fireOff(conn1, entryRaceA), fireOff(conn2, entryRaceB)]);
    } finally {
      await conn1.end().catch(() => {});
      await conn2.end().catch(() => {});
    }

    const { rows: raceCycles } = await db.query(
      `select ls.offboarding_entry_id::text, c.queue_state, c.assigned_app_user_id::text, c.assignment_origin
         from public.crm_lead_sources ls
         join public.crm_care_cycles c on c.care_cycle_id = ls.care_cycle_id
        where ls.offboarding_entry_id = any($1::uuid[])`,
      [[entryRaceA, entryRaceB]],
    );
    assert.equal(raceCycles.length, 2);
    const assignedRace = raceCycles.filter((r) => r.queue_state === "ASSIGNED");
    const queuedRace = raceCycles.filter((r) => r.queue_state === "QUEUED");
    assert.equal(assignedRace.length, 1, "exactly 1 concurrent cross-project OFF must be assigned at cap-1");
    assert.equal(queuedRace.length, 1, "exactly 1 concurrent cross-project OFF must be held in QUEUED");
    assert.equal(assignedRace[0].assigned_app_user_id, actors.pmRace.app);
    assert.equal(assignedRace[0].assignment_origin, "PRIORITY_OFFBOARDING_VENDOR_PM");
    assert.equal(queuedRace[0].assigned_app_user_id, null);

    const { rows: [capCount] } = await db.query(
      `select count(*)::integer as cnt
         from public.crm_assignment_events
        where to_app_user_id = $1::uuid
          and event_kind = 'PRIORITY_AUTO_ASSIGN'
          and reason = 'PRIORITY_OFFBOARDING_VENDOR_PM'`,
      [actors.pmRace.app],
    );
    assert.equal(capCount.cnt, 2, "pmRace must never exceed daily_cap=2 across concurrent multi-project OFFs");
  });

  it("10. Filtered batch starvation guard (25 no-PM leads ahead of 3 valid-PM leads), opt-out PM balance & idempotency replay/PT409", async () => {
    await updatePolicyV2(actors.admin, {
      auto_assign_vendor_offboarding_to_pm: false,
      vendor_offboarding_pm_priority_days: 7,
      vendor_offboarding_pm_daily_cap: 15,
      auto_weighted_dispatch_enabled: false,
      reason: "Test chống đói lô lọc và idempotency",
    });

    // Seed 25 older QUEUED Vendor leads on PROJ_VPM_NOPM ahead of 3 newer leads on PROJ_VPM_2PM
    for (let i = 1; i <= 25; i += 1) {
      await triggerVendorOff({
        projectId: "PROJ_VPM_NOPM",
        displayName: `StarveBatch351 NoPM ${String(i).padStart(2, "0")}`,
        phone: `098530${String(i).padStart(4, "0")}`,
        cccd: `0792003530${String(i).padStart(2, "0")}`,
      });
    }
    const validIds = [];
    for (let i = 1; i <= 3; i += 1) {
      const r = await triggerVendorOff({
        projectId: "PROJ_VPM_2PM",
        displayName: `StarveBatch351 ValidPM ${i}`,
        phone: `098531000${i}`,
        cccd: `07920035310${i}`,
      });
      validIds.push(r.cycle.care_cycle_id);
    }

    // Opt pmMultiA OUT of general weighted auto-dispatch -> resolver must STILL balance across both pmMultiA & pmMultiB
    await db.query(
      `insert into public.crm_agent_dispatch_weights (app_user_id, allocation_weight, auto_dispatch_enabled, note)
       values ($1::uuid, 1.00, false, 'Opted out of general weighted pool')
       on conflict (app_user_id) do update set auto_dispatch_enabled = false`,
      [actors.pmMultiA.app],
    );

    const idemKey = nextIdem("starve_lpm");
    const firstCall = await rpcOn(
      db,
      "crm_assign_or_claim_cycles_v3",
      [
        actors.manager.auth, actors.manager.app, "ASSIGN_TO_LAST_PROJECT_PM",
        null, null, 20, "Xả tay chống đói lô lọc", idemKey,
        "VENDOR_OFFBOARDING", "OFFBOARDING", "VENDOR", null,
        null, null, true, "StarveBatch351",
      ],
      CASTS.assignClaimV3,
    );
    assert.equal(firstCall.affected_count, 3, "must collect all 3 valid-PM leads behind 25 no-PM leads");
    assert.equal(firstCall.dispatched_count, 3);
    assert.equal(firstCall.skipped_no_pm_count, 25);
    assert.deepEqual(firstCall.affected_cycle_ids.slice().sort(), validIds.slice().sort());

    // Exact idempotency replay -> replayed: true with identical counts
    const replayCall = await rpcOn(
      db,
      "crm_assign_or_claim_cycles_v3",
      [
        actors.manager.auth, actors.manager.app, "ASSIGN_TO_LAST_PROJECT_PM",
        null, null, 20, "Xả tay chống đói lô lọc", idemKey,
        "VENDOR_OFFBOARDING", "OFFBOARDING", "VENDOR", null,
        null, null, true, "StarveBatch351",
      ],
      CASTS.assignClaimV3,
    );
    assert.equal(replayCall.replayed, true);
    assert.equal(replayCall.affected_count, 3);
    assert.equal(replayCall.skipped_no_pm_count, 25);

    // Same idempotency key with different payload -> PT409 IDEMPOTENCY_CONFLICT
    await expectRpcError(
      db,
      "crm_assign_or_claim_cycles_v3",
      [
        actors.manager.auth, actors.manager.app, "ASSIGN_TO_LAST_PROJECT_PM",
        null, null, 10, "Khác tham số", idemKey,
        "VENDOR_OFFBOARDING", "OFFBOARDING", "VENDOR", null,
        null, null, true, "StarveBatch351",
      ],
      CASTS.assignClaimV3,
      "PT409",
      /IDEMPOTENCY_CONFLICT/,
    );
  });

  it("11. Consistent only_with_phone, accurate non-Vendor assignment_origin, and post-reclaim no-phone guard (cron + RECLAIM_EXPIRED)", async () => {
    await updatePolicyV2(actors.admin, {
      auto_assign_vendor_offboarding_to_pm: false,
      vendor_offboarding_pm_priority_days: 7,
      vendor_offboarding_pm_daily_cap: 15,
      auto_weighted_dispatch_enabled: true,
      reason: "Test only_with_phone và nhãn non-Vendor + guard không SĐT hậu reclaim",
    });

    // 1) Option A rejects fresh phone-less Vendor OFF; then seed a legacy phone-less Vendor cycle
    //    (trigger with phone, strip crm_contact_phones, reset to QUEUED) to keep testing only_with_phone guards.
    const vendNoPhoneSkip = await triggerVendorOff({
      projectId: "PROJ_VPM_1PM",
      displayName: "NoPhone351 Vendor Skipped",
      phone: null,
      cccd: "079200354099",
      createProfile: false,
    });
    assert.equal(vendNoPhoneSkip.cycle ?? null, null, "Option A: phone-less Vendor OFF must NOT create CRM care_cycle");

    const vendNoPhone = await triggerVendorOff({
      projectId: "PROJ_VPM_1PM",
      displayName: "NoPhone351 Vendor",
      phone: "0983540001",
      cccd: "079200354001",
      createProfile: false,
    });
    await db.query("delete from public.crm_contact_phones where contact_id = $1::uuid", [vendNoPhone.cycle.contact_id]);
    assert.equal(vendNoPhone.cycle.queue_state, "QUEUED");

    // 2) Two legacy non-Vendor (HRP_DIRECT) OFF leads without phone on PROJ_VPM_1PM
    async function seedHrpNoPhoneOff(displayName, cccd) {
      const seedPhone = `098354${String(1000 + seq).slice(-4)}`;
      const candId = nextUuid();
      const subId = nextUuid();
      const entryId = nextUuid();
      const empCode = `hrp-2026-${String(354000 + seq++).padStart(6, "0")}`;
      const details = {
        display_name: displayName,
        date_of_birth: { state: "unknown" },
        national_id: { state: "provided", value: cccd },
        address: { state: "unknown" },
        phone: { state: "provided", value: seedPhone },
      };
      await db.query("begin");
      try {
        await db.query("insert into public.direct_entry_candidates (candidate_id) values ($1::uuid)", [candId]);
        await db.query("insert into public.direct_entry_submissions (submission_id, created_by_user_id, state) values ($1::uuid, $2::uuid, 'DRAFT')", [subId, OWNER.app]);
        await db.query(
          `insert into public.direct_entries (
             entry_id, submission_id, candidate_id, created_by_user_id, project_id,
             first_work_date, employee_code, worker_details, recruiter_id, team_id,
             provider_type, vendor_id, collaborator_id, labor_type, worker_id,
             intake_confirmation_status, intake_confirmed_at, transfer_activation_pending
           ) values (
             $1::uuid, $2::uuid, $3::uuid, $4::uuid, 'PROJ_VPM_1PM',
             $5::date, $6, $7::jsonb, $8::uuid, $9::uuid,
             'hrp', null, null, 'TEMPORARY', null,
             'CONFIRMED', now(), false
           )`,
          [entryId, subId, candId, OWNER.app, work30Ago, empCode, JSON.stringify(details), recHrpId, teamId],
        );
        await db.query("update public.direct_entry_submissions set state = 'SUBMITTED', version = version + 1 where submission_id = $1::uuid", [subId]);
        let evVer = 1;
        for (const ev of [
          { status: "ON", effectiveDate: work30Ago },
          { status: "OFF", effectiveDate: off1Ago, leaveReason: "Xin nghỉ cá nhân" },
        ]) {
          const reasonId = nextUuid();
          await db.query("insert into public.direct_entry_restricted_reasons (reason_id, actor_user_id, reason_text) values ($1::uuid, $2::uuid, 'HRP no-phone')", [reasonId, OWNER.app]);
          await db.query(
            `insert into public.direct_entry_employment_status_events (
               entry_id, status, effective_date, leave_date, leave_reason_text,
               version, actor_user_id, reason_id
             ) values ($1::uuid, $2, $3::date, $4::date, $5, $6, $7::uuid, $8::uuid)`,
            [entryId, ev.status, ev.effectiveDate, ev.status === "OFF" ? ev.effectiveDate : null, ev.status === "OFF" ? ev.leaveReason : null, evVer++, OWNER.app, reasonId],
          );
        }
        await db.query("commit");
      } catch (err) {
        await db.query("rollback").catch(() => {});
        throw err;
      }
      const { rows: [c] } = await db.query(
        `select c.care_cycle_id::text, c.contact_id::text, c.queue_state, c.offboarding_origin_kind
           from public.crm_lead_sources ls
           join public.crm_care_cycles c on c.care_cycle_id = ls.care_cycle_id
          where ls.offboarding_entry_id = $1::uuid`,
        [entryId],
      );
      await db.query("delete from public.crm_contact_phones where contact_id = $1::uuid", [c.contact_id]);
      await db.query(
        `update public.crm_care_cycles
            set queue_state = 'QUEUED',
                assigned_app_user_id = null,
                assigned_person_id = null,
                assigned_at = null,
                assignment_origin = null,
                priority_reclaim_due_at = null
          where care_cycle_id = $1::uuid`,
        [c.care_cycle_id],
      );
      return { ...c, queue_state: "QUEUED" };
    }

    const hrpNoPhone1 = await seedHrpNoPhoneOff("NoPhone351 HRP 1", "079200354002");
    const hrpNoPhone2 = await seedHrpNoPhoneOff("NoPhone351 HRP 2", "079200354003");
    assert.equal(hrpNoPhone1.queue_state, "QUEUED");
    assert.equal(hrpNoPhone1.offboarding_origin_kind, "HRP_DIRECT");

    // Targeted ASSIGN_TO_LAST_PROJECT_PM with only_with_phone = true -> MUST skip phone-less leads
    const skippedPhoneTargeted = await rpcOn(
      db,
      "crm_assign_or_claim_cycles_v3",
      [
        actors.manager.auth, actors.manager.app, "ASSIGN_TO_LAST_PROJECT_PM",
        [vendNoPhone.cycle.care_cycle_id, hrpNoPhone1.care_cycle_id],
        null, null, "Test only_with_phone=true targeted", nextIdem("np_tgt_true"),
        "ALL", null, null, null, null, null, true, null,
      ],
      CASTS.assignClaimV3,
    );
    assert.equal(skippedPhoneTargeted.affected_count, 0);
    assert.equal(skippedPhoneTargeted.skipped_count, 2);
    assert.equal(skippedPhoneTargeted.skipped_no_pm_count, 0);

    // Filtered ASSIGN_TO_LAST_PROJECT_PM with only_with_phone = true -> MUST skip phone-less leads
    const skippedPhoneFiltered = await rpcOn(
      db,
      "crm_assign_or_claim_cycles_v3",
      [
        actors.manager.auth, actors.manager.app, "ASSIGN_TO_LAST_PROJECT_PM",
        null, null, 20, "Test only_with_phone=true filtered", nextIdem("np_flt_true"),
        "ALL", null, null, "PROJ_VPM_1PM", null, null, true, "NoPhone351",
      ],
      CASTS.assignClaimV3,
    );
    assert.equal(skippedPhoneFiltered.affected_count, 0);

    // Targeted ASSIGN_TO_LAST_PROJECT_PM with only_with_phone = false -> assigns all 3 with ACCURATE assignment_origin!
    const assignedNoPhone = await rpcOn(
      db,
      "crm_assign_or_claim_cycles_v3",
      [
        actors.manager.auth, actors.manager.app, "ASSIGN_TO_LAST_PROJECT_PM",
        [vendNoPhone.cycle.care_cycle_id, hrpNoPhone1.care_cycle_id, hrpNoPhone2.care_cycle_id],
        null, null, "Chủ động tắt only_with_phone", nextIdem("np_tgt_false"),
        "ALL", null, null, null, null, null, false, null,
      ],
      CASTS.assignClaimV3,
    );
    assert.equal(assignedNoPhone.affected_count, 3);
    const byCycle = new Map(assignedNoPhone.assignments.map((a) => [a.care_cycle_id, a]));
    assert.equal(byCycle.get(vendNoPhone.cycle.care_cycle_id)?.assignment_origin, "PRIORITY_OFFBOARDING_VENDOR_PM");
    assert.equal(byCycle.get(hrpNoPhone1.care_cycle_id)?.assignment_origin, "PRIORITY_WEB_PROJECT_PM", "non-Vendor lead must NOT be mislabeled PRIORITY_OFFBOARDING_VENDOR_PM");
    assert.equal(byCycle.get(hrpNoPhone2.care_cycle_id)?.assignment_origin, "PRIORITY_WEB_PROJECT_PM");

    // Backdate priority_reclaim_due_at on both non-Vendor phone-less leads -> NEITHER cron NOR RECLAIM_EXPIRED may leak them into WEIGHTED_AUTO_DISPATCH!
    await db.query(
      `update public.crm_care_cycles
          set priority_reclaim_due_at = now() - interval '1 hour'
        where care_cycle_id = any($1::uuid[])`,
      [[hrpNoPhone1.care_cycle_id, hrpNoPhone2.care_cycle_id]],
    );

    const reclaimManual = await rpcOn(
      db,
      "crm_assign_or_claim_cycles_v3",
      [
        actors.manager.auth, actors.manager.app, "RECLAIM_EXPIRED",
        [hrpNoPhone1.care_cycle_id], null, null, "Thu hồi tay không SĐT", nextIdem("rec_np_man"),
        "ALL", null, null, null, null, null, true, null,
      ],
      CASTS.assignClaimV3,
    );
    assert.equal(reclaimManual.affected_count, 1);
    assert.equal(reclaimManual.dispatched_count, 0, "RECLAIM_EXPIRED must NEVER weighted-dispatch phone-less non-Vendor lead");

    const reclaimCron = await rpcOn(
      db,
      "crm_reclaim_expired_priority_cycles_internal_v1",
      [200],
      CASTS.reclaimInternal,
    );
    assert.ok(reclaimCron.reclaimed_cycle_ids.includes(hrpNoPhone2.care_cycle_id));
    assert.equal(
      reclaimCron.assignments.some((a) => a.care_cycle_id === hrpNoPhone2.care_cycle_id),
      false,
      "cron reclaim must NEVER weighted-dispatch phone-less non-Vendor lead",
    );
    const { rows: npAfter } = await db.query(
      "select care_cycle_id::text, queue_state, assigned_app_user_id from public.crm_care_cycles where care_cycle_id = any($1::uuid[])",
      [[hrpNoPhone1.care_cycle_id, hrpNoPhone2.care_cycle_id]],
    );
    assert.ok(npAfter.every((r) => r.queue_state === "QUEUED" && r.assigned_app_user_id === null));
  });

  it("12. Midnight 00:00 Asia/Ho_Chi_Minh daily_cap boundary + HRP_DIRECT X1 + TEMPORARY_LOAN + legacy v1 18-arg policy regression", async () => {
    // 12A. Midnight Asia/Ho_Chi_Minh boundary: yesterday 23:55+07 event must NOT consume today's cap=1
    await updatePolicyV2(actors.admin, {
      auto_assign_vendor_offboarding_to_pm: true,
      vendor_offboarding_pm_priority_days: 7,
      vendor_offboarding_pm_daily_cap: 1,
      auto_weighted_dispatch_enabled: false,
      reason: "Test ranh giới 00:00 Asia/Ho_Chi_Minh",
    });

    const { rows: [anyCycle] } = await db.query("select care_cycle_id::text from public.crm_care_cycles limit 1");
    await db.query(
      `insert into public.crm_assignment_events (
         care_cycle_id, event_kind, from_app_user_id, to_app_user_id,
         actor_app_user_id, reason, metadata, created_at
       ) values (
         $1::uuid, 'PRIORITY_AUTO_ASSIGN', null, $2::uuid,
         null, 'PRIORITY_OFFBOARDING_VENDOR_PM', '{}'::jsonb,
         (public.direct_entry_authorization_date()::timestamp at time zone 'Asia/Ho_Chi_Minh') - interval '5 minutes'
       )`,
      [anyCycle.care_cycle_id, actors.pmTz.app],
    );

    // Today's 1st Vendor OFF on PROJ_VPM_TZ must succeed (yesterday 23:55+07 doesn't count against today's cap=1)
    const tzToday1 = await triggerVendorOff({
      projectId: "PROJ_VPM_TZ",
      displayName: "TZ Today 1",
      phone: "0985400001",
      cccd: "079200355001",
    });
    assert.equal(tzToday1.cycle.queue_state, "ASSIGNED");
    assert.equal(tzToday1.cycle.assigned_app_user_id, actors.pmTz.app);

    // Today's 2nd Vendor OFF on PROJ_VPM_TZ must hit cap=1 -> QUEUED
    const tzToday2 = await triggerVendorOff({
      projectId: "PROJ_VPM_TZ",
      displayName: "TZ Today 2 Cap Hit",
      phone: "0985400002",
      cccd: "079200355002",
    });
    assert.equal(tzToday2.cycle.queue_state, "QUEUED");

    // 12B. Regression HRP_DIRECT X1 priority recruiter on PROJ_VPM_1PM (still assigns to hrpRec, NOT pmSingle)
    const wpHrp = await createWorkerProfile({ displayName: "HRP Direct X1 Reg", phone: "0985400010", cccd: "079200355010" });
    const candHrp = nextUuid();
    const subHrp = nextUuid();
    const entryHrp = nextUuid();
    await db.query("begin");
    try {
      await db.query("insert into public.direct_entry_candidates (candidate_id) values ($1::uuid)", [candHrp]);
      await db.query("insert into public.direct_entry_submissions (submission_id, created_by_user_id, state) values ($1::uuid, $2::uuid, 'DRAFT')", [subHrp, OWNER.app]);
      await db.query(
        `insert into public.direct_entries (
           entry_id, submission_id, candidate_id, created_by_user_id, project_id,
           first_work_date, employee_code, worker_details, recruiter_id, team_id,
           provider_type, vendor_id, collaborator_id, labor_type, worker_id,
           intake_confirmation_status, intake_confirmed_at, transfer_activation_pending
         ) values (
           $1::uuid, $2::uuid, $3::uuid, $4::uuid, 'PROJ_VPM_1PM',
           $5::date, $6, $7::jsonb, $8::uuid, $9::uuid,
           'hrp', null, null, 'TEMPORARY', $10::uuid,
           'CONFIRMED', now(), false
         )`,
        [
          entryHrp, subHrp, candHrp, OWNER.app, work30Ago,
          `hrp-2026-${String(355000 + seq++).padStart(6, "0")}`,
          JSON.stringify({
            display_name: "HRP Direct X1 Reg",
            date_of_birth: { state: "unknown" },
            national_id: { state: "provided", value: wpHrp.cccd },
            address: { state: "unknown" },
            phone: { state: "provided", value: "0985400010" },
          }),
          recHrpId, teamId, wpHrp.workerId,
        ],
      );
      await db.query("update public.direct_entry_submissions set state = 'SUBMITTED', version = version + 1 where submission_id = $1::uuid", [subHrp]);
      let v = 1;
      for (const ev of [{ status: "ON", effectiveDate: work30Ago }, { status: "OFF", effectiveDate: off1Ago }]) {
        const rid = nextUuid();
        await db.query("insert into public.direct_entry_restricted_reasons (reason_id, actor_user_id, reason_text) values ($1::uuid, $2::uuid, 'HRP X1 reg')", [rid, OWNER.app]);
        await db.query(
          `insert into public.direct_entry_employment_status_events (
             entry_id, status, effective_date, leave_date, leave_reason_text,
             version, actor_user_id, reason_id
           ) values ($1::uuid, $2, $3::date, $4::date, $5, $6, $7::uuid, $8::uuid)`,
          [entryHrp, ev.status, ev.effectiveDate, ev.status === "OFF" ? ev.effectiveDate : null, ev.status === "OFF" ? "Nghỉ việc riêng" : null, v++, OWNER.app, rid],
        );
      }
      await db.query("commit");
    } catch (err) {
      await db.query("rollback").catch(() => {});
      throw err;
    }
    const { rows: [hrpCyc] } = await db.query(
      `select c.queue_state, c.assigned_app_user_id::text, c.assignment_origin
         from public.crm_lead_sources ls
         join public.crm_care_cycles c on c.care_cycle_id = ls.care_cycle_id
        where ls.offboarding_entry_id = $1::uuid`,
      [entryHrp],
    );
    assert.equal(hrpCyc.queue_state, "ASSIGNED");
    assert.equal(hrpCyc.assigned_app_user_id, actors.hrpRec.app);
    assert.equal(hrpCyc.assignment_origin, "PRIORITY_OFFBOARDING_RECRUITER");

    // 12C. Regression TEMPORARY_LOAN: Vendor OFF suppressed while worker has active ON TEMPORARY_LOAN
    const wpLoan = await createWorkerProfile({ displayName: "Vendor Đang Biệt Phái", phone: "0985400011", cccd: "079200355011" });
    const homeEntryId = nextUuid();
    const loanEntryId = nextUuid();
    await db.query("begin");
    try {
      const c1 = nextUuid(); const s1 = nextUuid();
      const c2 = nextUuid(); const s2 = nextUuid();
      const dJson = JSON.stringify({
        display_name: "Vendor Đang Biệt Phái",
        date_of_birth: { state: "unknown" },
        national_id: { state: "provided", value: wpLoan.cccd },
        address: { state: "unknown" },
        phone: { state: "provided", value: "0985400011" },
      });
      await db.query("insert into public.direct_entry_candidates (candidate_id) values ($1::uuid), ($2::uuid)", [c1, c2]);
      await db.query("insert into public.direct_entry_submissions (submission_id, created_by_user_id, state) values ($1::uuid, $3::uuid, 'DRAFT'), ($2::uuid, $3::uuid, 'DRAFT')", [s1, s2, OWNER.app]);
      await db.query(
        `insert into public.direct_entries (
           entry_id, submission_id, candidate_id, created_by_user_id, project_id,
           first_work_date, employee_code, worker_details, recruiter_id, team_id,
           provider_type, vendor_id, collaborator_id, labor_type, worker_id,
           intake_confirmation_status, intake_confirmed_at, transfer_activation_pending
         ) values (
           $1::uuid, $2::uuid, $3::uuid, $4::uuid, 'PROJ_VPM_1PM',
           $5::date, $6, $7::jsonb, $8::uuid, $9::uuid,
           'vendor', 'vpm_vnd', null, 'TEMPORARY', $10::uuid,
           'CONFIRMED', now(), false
         )`,
        [homeEntryId, s1, c1, OWNER.app, work30Ago, `hrp-2026-${String(355100 + seq++).padStart(6, "0")}`, dJson, recVendorId, sysVendorTeamId, wpLoan.workerId],
      );
      await db.query(
        `insert into public.direct_entries (
           entry_id, submission_id, candidate_id, created_by_user_id, project_id,
           first_work_date, employee_code, worker_details, recruiter_id, team_id,
           provider_type, vendor_id, collaborator_id, labor_type, worker_id,
           intake_confirmation_status, intake_confirmed_at, transfer_activation_pending,
           assignment_kind, loan_home_entry_id
         ) values (
           $1::uuid, $2::uuid, $3::uuid, $4::uuid, 'PROJ_VPM_2PM',
           $5::date, $6, $7::jsonb, $8::uuid, $9::uuid,
           'hrp', null, null, 'TEMPORARY', $10::uuid,
           'CONFIRMED', now(), false,
           'TEMPORARY_LOAN', $11::uuid
         )`,
        [loanEntryId, s2, c2, OWNER.app, work30Ago, `hrp-2026-${String(355200 + seq++).padStart(6, "0")}`, dJson, recHrpId, teamId, wpLoan.workerId, homeEntryId],
      );
      await db.query("update public.direct_entry_submissions set state = 'SUBMITTED', version = version + 1 where submission_id = any($1::uuid[])", [[s1, s2]]);
      const rOn1 = nextUuid(); const rOn2 = nextUuid(); const rOff1 = nextUuid();
      await db.query("insert into public.direct_entry_restricted_reasons (reason_id, actor_user_id, reason_text) values ($1::uuid, $4::uuid, 'ON home'), ($2::uuid, $4::uuid, 'ON loan'), ($3::uuid, $4::uuid, 'OFF home')", [rOn1, rOn2, rOff1, OWNER.app]);
      await db.query("insert into public.direct_entry_employment_status_events (entry_id, status, effective_date, version, actor_user_id, reason_id) values ($1::uuid, 'ON', $3::date, 1, $4::uuid, $5::uuid), ($2::uuid, 'ON', $3::date, 1, $4::uuid, $6::uuid)", [homeEntryId, loanEntryId, work30Ago, OWNER.app, rOn1, rOn2]);
      await db.query("insert into public.direct_entry_employment_status_events (entry_id, status, effective_date, leave_date, leave_reason_text, version, actor_user_id, reason_id) values ($1::uuid, 'OFF', $2::date, $2::date, 'Tạm nghỉ gốc', 2, $3::uuid, $4::uuid)", [homeEntryId, off1Ago, OWNER.app, rOff1]);
      await db.query("commit");
    } catch (err) {
      await db.query("rollback").catch(() => {});
      throw err;
    }
    const { rows: loanCycles } = await db.query(
      "select care_cycle_id from public.crm_lead_sources where offboarding_entry_id = $1::uuid",
      [homeEntryId],
    );
    assert.equal(loanCycles.length, 0, "Vendor OFF must be suppressed while worker still has active ON TEMPORARY_LOAN");

    // 12D. Legacy 18-arg crm_update_policy_settings_v1 still succeeds and preserves the 3 new Vendor PM columns intact
    await updatePolicyV2(actors.admin, {
      auto_assign_vendor_offboarding_to_pm: false,
      vendor_offboarding_pm_priority_days: 14,
      vendor_offboarding_pm_daily_cap: 30,
      reason: "Seed custom X3 before legacy v1 probe",
    });
    const beforeV1 = (await rpcOn(db, "crm_get_policy_and_presets_v1", [actors.admin.auth, actors.admin.app], CASTS.getPolicy)).policy;
    await rpcOn(
      db,
      "crm_update_policy_settings_v1",
      [
        actors.admin.auth, actors.admin.app, beforeV1.version,
        beforeV1.lead_protection_window_days,
        beforeV1.appointment_protection_grace_days,
        beforeV1.handoff_auto_match_days,
        beforeV1.unworked_reclaim_hours,
        beforeV1.default_offboarding_cooldown_days,
        beforeV1.recare_cooldown_after_closed_cycle_days,
        beforeV1.excluded_leave_reason_keywords,
        false, "Legacy v1 18-arg update", nextIdem("leg_v1"),
        true, 7, true, 3, false,
      ],
      CASTS.updatePolicy18,
    );
    const afterV1 = (await rpcOn(db, "crm_get_policy_and_presets_v1", [actors.admin.auth, actors.admin.app], CASTS.getPolicy)).policy;
    assert.equal(afterV1.version, beforeV1.version + 1);
    assert.equal(afterV1.auto_assign_vendor_offboarding_to_pm, false, "legacy v1 must preserve auto_assign_vendor_offboarding_to_pm");
    assert.equal(afterV1.vendor_offboarding_pm_priority_days, 14, "legacy v1 must preserve vendor_offboarding_pm_priority_days");
    assert.equal(afterV1.vendor_offboarding_pm_daily_cap, 30, "legacy v1 must preserve vendor_offboarding_pm_daily_cap");
  });
});
