/**
 * CRM QLDA Handoff, Blank-CCCD Auto-Reuse, Historical OFF False-Match Prevention,
 * Idempotent Pre-#323 Data Repair & Inactive-Recruiter PM Assignment Cleanup
 * — Real PostgreSQL 18 Integration & Migration Upgrade Suite.
 *
 * Pure ESM (`node --test`). Covers:
 *   1. (Item 2 & Item 3) Historical OFF episode does NOT false-match on Tier 1 handoff or
 *      INTERVIEW appointment; `crm_get_care_cycle_detail_v1` & `crm_get_conversation_thread_v1`
 *      return `linked_worker_profile` (null when unlinked; PT403 for BoD-only);
 *      `TARGET_PROJECT_REQUIRED` (`PT400`) on omitted `target_project_id`; blank-CCCD
 *      auto-reuse of linked `CCCD_12` worker (`created_new_worker = false`, stays
 *      `WAITING_ENTRY`, sends `PROJECT_HANDOFF` notification to pure internal PM without CRM role).
 *   2. (Item 3) Pre-#323 -> #323 isolated upgrade data repair: automatically resets
 *      pre-fix false-matched historical `CONFIRMED` conversion (reproducing `NLD-0002947` -> `Coasia`)
 *      back to `WAITING_ENTRY` (`entry_id = null, confirmed_at = null`) and reopens care cycle
 *      to `ASSIGNED / INTERVIEW_SCHEDULED`, while preserving legitimate conversions and remaining
 *      100% idempotent on re-run.
 *   3. (Item 3) `crm_list_pm_pending_handoffs_v1` & `crm_reject_pm_handoff_v1`: project-scoped
 *      pure internal PM visibility, BoD/external/disabled `PT403` (0 PII), new entry auto-confirm
 *      crediting CRM advisor with immutable `direct_entries.recruiter_id`, PM reject lifecycle,
 *      `PROJECT_HANDOFF_REJECTED` notification (`/crm/leads`), idempotent replay, conflict,
 *      and `PT409 HANDOFF_NOT_PENDING` on duplicate reject.
 *   4. (Item 4.1) Pre-#323 -> #323 isolated upgrade closes orphaned open
 *      `direct_entry_project_manager_assignments` rows for inactive recruiters (`valid_to IS NOT NULL`,
 *      `revoked_at IS NOT NULL`, `is_current = false`) with 0 constraint violations while leaving
 *      active-recruiter PM assignments intact.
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
  CRM_QLDA_HANDOFF_MIGRATION_NAME,
  CRM_V1_UNIFIED_POOL_MIGRATION_NAME,
  runMigrationApply,
} from "./lib/migration-validation.mjs";

const ROOT = process.cwd();
const MIGRATION_DIR = path.join(ROOT, "supabase", "migrations");

const OWNER = {
  auth: "cf300000-0000-4000-8000-000000000001",
  app: "cf300000-0000-4000-8000-000000000002",
  email: "owner.qlda.handoff@hrpartner.vn",
  name: "QLDA Handoff Owner",
};

let seq = 1;
const nextUuid = () => `cf310000-0000-4000-8000-${String(seq++).padStart(12, "0")}`;
const nextIdem = (prefix = "qlda") => `${prefix}_${String(seq++).padStart(6, "0")}_1234567890`;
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

async function connect(port, database = "postgres", appName = "crm_qlda_handoff_test") {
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
      assert.equal(
        err?.code,
        expectedCode,
        `expected ${expectedCode} from ${fn}, got ${err?.code}: ${err?.message}`,
      );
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
  cycleDetail: ["uuid", "uuid", "uuid"],
  getThread: ["uuid", "uuid", "uuid", "uuid", "uuid", "integer"],
  convertTier1Cccd: [
    "uuid", "uuid", "uuid", "text", "text", "date", "text", "text",
    "text", "text", "text", "text",
  ],
  linkTier1: ["uuid", "uuid", "uuid", "uuid", "text", "text", "text"],
  upsertAppt: [
    "uuid", "uuid", "uuid", "uuid", "integer", "text", "text", "timestamptz",
    "text", "uuid", "text", "text", "text",
  ],
  listNotifications: ["uuid", "uuid", "integer"],
  listPendingHandoffs: ["uuid", "uuid", "text"],
  rejectHandoff: ["uuid", "uuid", "uuid", "text", "text"],
  upsertChannel: [
    "uuid", "uuid", "uuid", "integer", "text", "text", "text", "text", "text",
    "text", "text", "timestamptz", "timestamptz", "text", "text", "boolean", "text",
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
  getWorkerProfile: ["uuid", "uuid", "uuid", "boolean"],
  homeSummary: ["uuid", "uuid"],
  acknowledgeMismatch: ["uuid", "uuid", "uuid", "text", "text"],
  createDispute: ["uuid", "uuid", "uuid", "text", "uuid", "text"],
  resolveDispute: ["uuid", "uuid", "uuid", "integer", "text", "text", "text"],
  listCyclesV4: [
    "uuid", "uuid", "text", "text", "text", "uuid", "text", "uuid",
    "uuid", "text", "boolean", "boolean", "boolean", "integer", "integer",
    "uuid[]", "text", "text", "text", "text", "integer", "boolean", "boolean", "text",
  ],
};

describe("CRM QLDA Handoff, Blank-CCCD Reuse, False-Match Repair & Inactive PM Cleanup — Real PG18", () => {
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
  let provinceId;
  let teamId;
  let zaloChannelId;

  let recAgentAId;
  let recPmAId;
  let recPmBPureId;
  let recPmBCrmId;

  const actors = {};

  async function seedUserOn(targetDb, prefix, displayName, { enabled = true, withPerson = true, deptKey = "RECRUITMENT" } = {}) {
    const auth = nextUuid();
    const app = nextUuid();
    const email = `${prefix}.${seq}@hrpartner.vn`;
    await targetDb.query("insert into auth.users (id, email) values ($1::uuid, $2)", [auth, email]);
    await targetDb.query(
      `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
       values ($1::uuid, $2::uuid, $3, $4, true, 1)`,
      [app, auth, displayName, enabled],
    );
    let personId = null;
    if (withPerson) {
      personId = nextUuid();
      const empCode = `QH${String(9100 + seq).padStart(4, "0")}`;
      await targetDb.query(
        `insert into public.organization_persons (person_id, employee_code, full_name, status, version)
         values ($1::uuid, $2, $3, 'ACTIVE', 1)`,
        [personId, empCode, displayName],
      );
      await targetDb.query(
        `insert into public.organization_account_person_links (app_user_id, person_id, started_at, source_kind, reason)
         values ($1::uuid, $2::uuid, '2026-01-01T00:00:00Z', 'ADMIN_MUTATION', 'Seed QLDA handoff actor')`,
        [app, personId],
      );
      const deptId = deptByKey[deptKey] ?? deptByKey.RECRUITMENT ?? deptByKey.MARKETING;
      if (deptId) {
        await targetDb.query(
          `insert into public.organization_person_department_memberships (person_id, department_id, started_at, reason)
           values ($1::uuid, $2::uuid, '2026-01-01T00:00:00Z', 'Seed QLDA handoff dept')`,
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
      [OWNER.auth, OWNER.app, member.app, groupId, u.version, "Assign QLDA test role", aIdem, sha256(`mem:${member.app}:${groupId}:${aIdem}`)],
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
        OWNER.auth, OWNER.app, code, name, "CRM QLDA Handoff test group",
        mktDeptId, null, [], JSON.stringify([{ module_code: "crm", role_code: roleCode }]),
        "Create QLDA test group", idem, sha256(`grp:${code}:${idem}`),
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

  async function seedHrpRecruiterOn(targetDb, displayName, targetTeamId, linkedActor = null, { active = true } = {}) {
    const recId = nextUuid();
    await targetDb.query(
      "insert into public.recruiters (recruiter_id, display_name, active) values ($1::uuid, $2, $3)",
      [recId, displayName, active],
    );
    await targetDb.query(
      "insert into public.recruiter_provider_memberships (recruiter_id, provider_type, valid_from, is_current) values ($1::uuid, 'hrp', '2020-01-01', true)",
      [recId],
    );
    await targetDb.query(
      "insert into public.recruiter_team_memberships (recruiter_id, team_id, valid_from, is_current) values ($1::uuid, $2::uuid, '2020-01-01', true)",
      [recId, targetTeamId],
    );
    if (linkedActor) {
      await targetDb.query(
        "insert into public.direct_entry_app_user_recruiter_links (app_user_id, recruiter_id, verified, valid_from, is_current) values ($1::uuid, $2::uuid, true, '2020-01-01', true)",
        [linkedActor.app, recId],
      );
    }
    return recId;
  }

  async function addDaysVnOn(targetDb, baseIsoDate, offsetDays) {
    const { rows: [r] } = await targetDb.query(
      "select ($1::date + $2::integer)::text as d",
      [baseIsoDate, offsetDays],
    );
    return r.d;
  }

  async function createWorkerProfileOn(targetDb, actorAppId, {
    displayName,
    phone = null,
    cccd = null,
    cccdKind = "CCCD_12",
    identityStatus = "VERIFIED",
    dob = "1995-04-12",
    gender = "MALE",
    address = "Bắc Ninh",
  }) {
    const res = await rpcOn(
      targetDb,
      "worker_identity_create_profile_guarded",
      [
        identityStatus, displayName, cccd, cccd ? cccdKind : null,
        dob, gender, phone, address,
        null, null, null, actorAppId, "INTAKE_CREATE", null, null,
      ],
      CASTS.createWorker,
    );
    return { workerId: res.worker_id, workerCode: res.worker_code, cccd };
  }

  async function createSubmittedEntryOn(targetDb, creatorAppId, {
    projectId,
    displayName,
    phone = null,
    cccd = null,
    workerId = null,
    firstWorkDate = todayVn,
    recruiterId = recAgentAId,
    entryTeamId = teamId,
    intakeStatus = "CONFIRMED",
    statusEvents = [],
    disableOffboardingAutoTrigger = false,
    backdateDays = 0,
  }) {
    const candId = nextUuid();
    const subId = nextUuid();
    const entryId = nextUuid();
    const empCode = `hrp-2026-${String(930000 + seq++).padStart(6, "0")}`;
    const details = {
      display_name: displayName,
      date_of_birth: { state: "unknown" },
      national_id: cccd ? { state: "provided", value: cccd } : { state: "unknown" },
      address: { state: "unknown" },
      phone: phone ? { state: "provided", value: phone } : { state: "unknown" },
    };

    await targetDb.query("begin");
    try {
      await targetDb.query("insert into public.direct_entry_candidates (candidate_id) values ($1::uuid)", [candId]);
      await targetDb.query(
        "insert into public.direct_entry_submissions (submission_id, created_by_user_id, state) values ($1::uuid, $2::uuid, 'DRAFT')",
        [subId, creatorAppId],
      );
      await targetDb.query(
        `insert into public.direct_entries (
           entry_id, submission_id, candidate_id, created_by_user_id, project_id,
           first_work_date, employee_code, worker_details, recruiter_id, team_id,
           provider_type, labor_type, worker_id,
           intake_confirmation_status, intake_confirmed_at, transfer_activation_pending
         ) values (
           $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5,
           $6::date, $7, $8::jsonb, $9::uuid, $10::uuid,
           'hrp', 'TEMPORARY', $11::uuid,
           $12, case when $12 = 'CONFIRMED' then now() else null end, false
         )`,
        [
          entryId, subId, candId, creatorAppId, projectId,
          firstWorkDate, empCode, JSON.stringify(details), recruiterId, entryTeamId,
          workerId, intakeStatus,
        ],
      );
      await targetDb.query(
        "update public.direct_entry_submissions set state = 'SUBMITTED', submitted_at = now(), version = version + 1 where submission_id = $1::uuid",
        [subId],
      );

      const suppressOffTrg =
        disableOffboardingAutoTrigger && statusEvents.some((ev) => ev.status === "OFF");
      if (suppressOffTrg) {
        await targetDb.query(
          "alter table public.direct_entry_employment_status_events disable trigger crm_direct_entry_employment_status_offboarding_trg",
        );
      }
      try {
        let evVer = 1;
        for (const ev of statusEvents) {
          const reasonId = nextUuid();
          await targetDb.query(
            "insert into public.direct_entry_restricted_reasons (reason_id, actor_user_id, reason_text) values ($1::uuid, $2::uuid, $3)",
            [reasonId, creatorAppId, ev.reason ?? "QLDA Handoff status event"],
          );
          await targetDb.query(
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
              creatorAppId,
              reasonId,
            ],
          );
        }
      } finally {
        if (suppressOffTrg) {
          await targetDb.query(
            "alter table public.direct_entry_employment_status_events enable trigger crm_direct_entry_employment_status_offboarding_trg",
          );
        }
      }

      await targetDb.query("commit");
    } catch (err) {
      await targetDb.query("rollback").catch(() => {});
      throw err;
    }

    if (backdateDays > 0) {
      const backdateInterval = `${backdateDays} days`;
      await targetDb.query("begin");
      try {
        await targetDb.query(
          "alter table public.direct_entry_submissions disable trigger direct_entry_submission_transition",
        );
        await targetDb.query(
          `update public.direct_entry_submissions
              set submitted_at = now() - $2::interval,
                  created_at = now() - $2::interval
            where submission_id = $1::uuid`,
          [subId, backdateInterval],
        );
        await targetDb.query(
          "alter table public.direct_entry_submissions enable trigger direct_entry_submission_transition",
        );
        await targetDb.query(
          `update public.direct_entries
              set created_at = now() - $2::interval,
                  intake_confirmed_at = case when intake_confirmed_at is not null then now() - $2::interval else null end,
                  version = version + 1
            where entry_id = $1::uuid`,
          [entryId, backdateInterval],
        );
        await targetDb.query("commit");
      } catch (err) {
        await targetDb.query("rollback").catch(() => {});
        throw err;
      }
    }

    return { entryId, subId, empCode };
  }

  async function bootPre323IsolatedDb(dbName) {
    await db.query(`create database ${dbName}`);
    const upg = await connect(port, dbName, `qlda_${dbName}`);
    clients.push(upg);
    await upg.query(
      "create schema if not exists auth;" +
        " create table if not exists auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}'::jsonb);" +
        " create table if not exists auth.sessions (id uuid primary key, user_id uuid not null, created_at timestamptz not null default now(), not_after timestamptz);",
    );

    const allMigFiles = (await readdir(MIGRATION_DIR)).filter((f) => f.endsWith(".sql")).sort();
    const pre323Files = allMigFiles.filter((f) => f <= CRM_V1_UNIFIED_POOL_MIGRATION_NAME);
    assert.ok(allMigFiles.includes(CRM_V1_UNIFIED_POOL_MIGRATION_NAME));
    assert.ok(allMigFiles.includes(CRM_QLDA_HANDOFF_MIGRATION_NAME));
    assert.equal(pre323Files.includes(CRM_QLDA_HANDOFF_MIGRATION_NAME), false);

    const preDir = path.join(tmpDir, `pre323-${dbName}`);
    await mkdir(preDir, { recursive: true });
    for (const fileName of pre323Files) {
      await copyFile(path.join(MIGRATION_DIR, fileName), path.join(preDir, fileName));
    }

    const dbUrl = `postgres://postgres@127.0.0.1:${port}/${dbName}`;
    const preRes = await runMigrationApply({
      directory: preDir,
      loadConfig: async () => ({ databaseUrl: dbUrl, projectRef: dbName, usesPooler: false }),
      createClient: (url) => new Client({ connectionString: url }),
      log: () => {},
      errorLog: (m) => console.error(m),
    });
    assert.equal(preRes.appliedCount, pre323Files.length);
    return { upg, dbUrl, preCount: pre323Files.length };
  }

  before(async () => {
    const initdb = binary("initdb");
    pgCtl = binary("pg_ctl");
    assert.ok(initdb && pgCtl, "PostgreSQL 18 binaries (initdb/pg_ctl) are required");

    tmpDir = await mkdtemp(path.join(os.tmpdir(), "crm-qlda-handoff-pg18-"));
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

    db = await connect(port, "postgres", "crm_qlda_handoff_setup");
    clients.push(db);
    await db.query("create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;");
    await db.query(
      "create schema if not exists auth;" +
        " create table if not exists auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}'::jsonb);" +
        " create table if not exists auth.sessions (id uuid primary key, user_id uuid not null, created_at timestamptz not null default now(), not_after timestamptz);",
    );

    const mig323Sql = await readFile(path.join(MIGRATION_DIR, CRM_QLDA_HANDOFF_MIGRATION_NAME), "utf8");
    assert.equal(mig323Sql.includes("\r"), false, "migration #323 must use strict LF");
    assert.equal(mig323Sql.startsWith("\uFEFF"), false, "migration #323 must have no UTF-8 BOM");
    assert.equal(mig323Sql.replace(/--[^\n]*/g, "").includes("@"), false, "migration #323 must contain zero literal '@'");
    assert.equal(/\bsavepoint\b/i.test(mig323Sql), false, "migration #323 must contain zero SAVEPOINT");
    assert.equal(/\balter\s+default\s+privileges\b/i.test(mig323Sql), false, "migration #323 must contain zero ALTER DEFAULT PRIVILEGES");
    assert.equal(/\bdrop\b[^;]*\bcascade\b/i.test(mig323Sql), false, "migration #323 must contain zero DROP CASCADE");

    const dbUrl = `postgres://postgres@127.0.0.1:${port}/postgres`;
    const applyRes = await runMigrationApply({
      directory: MIGRATION_DIR,
      loadConfig: async () => ({ databaseUrl: dbUrl, projectRef: "qlda323", usesPooler: false }),
      createClient: (url) => new Client({ connectionString: url }),
      log: () => {},
      errorLog: (m) => console.error(m),
    });
    assert.ok(applyRes.appliedCount >= 323, `expected >= 323 migrations, got ${applyRes.appliedCount}`);

    // Idempotent second run skips all migrations & verifies postconditions
    const rerunRes = await runMigrationApply({
      directory: MIGRATION_DIR,
      loadConfig: async () => ({ databaseUrl: dbUrl, projectRef: "qlda323", usesPooler: false }),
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
       select g.group_id, $1::uuid, 'ADMIN_ASSIGNMENT', 'Seed QLDA Handoff full admin'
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
      "select industrial_park_id::text, province_id::text from public.industrial_parks where active = true limit 1",
    );
    if (parkRows[0]) {
      parkId = parkRows[0].industrial_park_id;
      provinceId = parkRows[0].province_id;
    } else {
      provinceId = nextUuid();
      parkId = nextUuid();
      await db.query(
        "insert into public.administrative_provinces (province_id, province_code, display_name) values ($1::uuid, 'QH_PROV', 'Bắc Ninh')",
        [provinceId],
      );
      await db.query(
        "insert into public.industrial_parks (industrial_park_id, industrial_park_code, province_id, display_name, active) values ($1::uuid, 'QH_PARK', $2::uuid, 'KCN Quế Võ QH', true)",
        [parkId, provinceId],
      );
    }

    await db.query(
      `insert into public.direct_entry_projects (project_id, display_name, active)
       values ('PROJ_QH_A', 'Dự án QLDA A (Coasia)', true),
              ('PROJ_QH_B', 'Dự án QLDA B (Mới)', true)`,
    );

    teamId = nextUuid();
    await db.query(
      "insert into public.teams (team_id, code, display_name, active) values ($1::uuid, 'QH_TEAM', 'Đội Tuyển Dụng QH', true)",
      [teamId],
    );

    // Seed actors
    actors.agentA = await seedUserOn(db, "qh.agenta", "NVTD Agent A", { deptKey: "RECRUITMENT" });
    actors.agentB = await seedUserOn(db, "qh.agentb", "NVTD Agent B", { deptKey: "RECRUITMENT" });
    actors.pmA = await seedUserOn(db, "qh.pma", "QLDA Dự Án A", { deptKey: "RECRUITMENT" });
    actors.pmBPure = await seedUserOn(db, "qh.pmbpure", "QLDA Thuần Dự Án B", { deptKey: "RECRUITMENT" });
    actors.pmBCrm = await seedUserOn(db, "qh.pmbcrm", "QLDA Có CRM Dự Án B", { deptKey: "RECRUITMENT" });
    actors.manager = await seedUserOn(db, "qh.mgr", "CRM Manager QH", { deptKey: "MARKETING" });
    actors.crmAdmin = await seedUserOn(db, "qh.admin", "CRM Admin QH", { deptKey: "MARKETING" });
    actors.bod = await seedUserOn(db, "qh.bod", "BoD Viewer QH", { withPerson: false });
    actors.plainInternal = await seedUserOn(db, "qh.plain", "Nhân sự Nội bộ Thường", { deptKey: "RECRUITMENT" });
    actors.externalWorker = await seedUserOn(db, "qh.ext", "Tài khoản NLD Ngoài", { withPerson: false });
    actors.disabledUser = await seedUserOn(db, "qh.disabled", "Tài khoản Bị Khóa", { enabled: false, withPerson: false });

    await db.query(
      `insert into public.worker_accounts (
         cccd_normalized, cccd_last4, internal_login_code, app_user_id, display_name, account_state, activated_at
       ) values (
         '079298880001', '0001', 'nld_abcdef0123456789abcdef0123456789', $1::uuid, 'Tài khoản NLD Ngoài', 'ACTIVE', now()
       )`,
      [actors.externalWorker.app],
    );

    // Note: pmA and pmBPure intentionally have NO CRM role (pure internal PMs!)
    await createCrmGroup("QH_AGENT_GRP", "CRM QH Agents", "CRM_AGENT", [
      actors.agentA, actors.agentB, actors.pmBCrm,
    ]);
    await createCrmGroup("QH_MGR_GRP", "CRM QH Managers", "CRM_MANAGER", [actors.manager]);
    await createCrmGroup("QH_ADMIN_GRP", "CRM QH Admins", "CRM_ADMIN", [actors.crmAdmin]);
    await createCrmGroup("QH_BOD_GRP", "CRM QH BoD", "CRM_BOD_VIEWER", [actors.bod]);

    recAgentAId = await seedHrpRecruiterOn(db, "NVTD Agent A", teamId, actors.agentA);
    recPmAId = await seedHrpRecruiterOn(db, "QLDA Dự Án A", teamId, actors.pmA);
    recPmBPureId = await seedHrpRecruiterOn(db, "QLDA Thuần Dự Án B", teamId, actors.pmBPure);
    recPmBCrmId = await seedHrpRecruiterOn(db, "QLDA Có CRM Dự Án B", teamId, actors.pmBCrm);

    await db.query(
      `insert into public.direct_entry_project_manager_assignments (project_id, manager_recruiter_id, valid_from, is_current)
       values ('PROJ_QH_A', $1::uuid, '2026-01-01', true),
              ('PROJ_QH_B', $2::uuid, '2026-01-01', true),
              ('PROJ_QH_B', $3::uuid, '2026-01-01', true)`,
      [recPmAId, recPmBPureId, recPmBCrmId],
    );

    const ch = await rpcOn(
      db,
      "crm_upsert_channel_account_v1",
      [
        actors.crmAdmin.auth, actors.crmAdmin.app, null, null,
        "ZALO_OA", "oa_hrp_qh_001", "Zalo OA QH", "zalo_app_qh_bi", null,
        "v1:qh_cipher_access:tag", "v1:qh_cipher_refresh:tag",
        new Date(Date.now() + 24 * 3600_000).toISOString(),
        new Date(Date.now() + 90 * 24 * 3600_000).toISOString(),
        "zns_tpl_qh", "https://zalo.me/hrpartner", true, nextIdem("ch_qh"),
      ],
      CASTS.upsertChannel,
    );
    zaloChannelId = ch.channel_account.channel_account_id;
  });

  after(async () => {
    for (const c of clients) {
      await c?.end().catch(() => {});
    }
    if (started && pgCtl) {
      spawnSync(pgCtl, ["-D", pgData, "-m", "immediate", "stop"], { windowsHide: true, stdio: "ignore" });
    }
    if (tmpDir) {
      await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  });

  it("1. (Item 2 & Item 3) Historical OFF episode never false-matches; linked_worker_profile + TARGET_PROJECT_REQUIRED + blank-CCCD auto-reuse + PM PROJECT_HANDOFF alert", async () => {
    const cccdOff = "079295001122";
    const phoneOff = "0981112233";
    const wOff = await createWorkerProfileOn(db, OWNER.app, {
      displayName: "Nguyễn Văn Cũ Coasia",
      phone: phoneOff,
      cccd: cccdOff,
      dob: "1995-04-12",
      gender: "MALE",
      address: "Quế Võ, Bắc Ninh",
    });

    const dMinus60 = await addDaysVnOn(db, todayVn, -60);
    const dMinus30 = await addDaysVnOn(db, todayVn, -30);

    const histEntry = await createSubmittedEntryOn(db, OWNER.app, {
      projectId: "PROJ_QH_A",
      displayName: "Nguyễn Văn Cũ Coasia",
      phone: phoneOff,
      cccd: cccdOff,
      workerId: wOff.workerId,
      firstWorkDate: dMinus60,
      recruiterId: recAgentAId,
      intakeStatus: "CONFIRMED",
      statusEvents: [
        { status: "ON", effectiveDate: dMinus60 },
        { status: "OFF", effectiveDate: dMinus30, leaveReason: "Về quê nghỉ việc" },
      ],
      disableOffboardingAutoTrigger: true,
      backdateDays: 60,
    });

    // Seed OFFBOARDING lead linked to wOff (with target_project_id = NULL initially)
    const offContactId = nextUuid();
    const offCycleId = nextUuid();
    const offConvId = nextUuid();
    await db.query(
      `insert into public.crm_contacts (contact_id, full_name, full_name_norm, full_name_folded, worker_id)
       values ($1::uuid, 'Nguyễn Văn Cũ Coasia', 'nguyễn văn cũ coasia', 'nguyen van cu coasia', $2::uuid)`,
      [offContactId, wOff.workerId],
    );
    await db.query(
      `insert into public.crm_contact_phones (contact_id, phone_normalized, is_primary, active)
       values ($1::uuid, $2, true, true)`,
      [offContactId, phoneOff],
    );
    await db.query(
      `insert into public.crm_care_cycles (
         care_cycle_id, contact_id, queue_state, stage, assigned_app_user_id, assigned_person_id,
         assigned_at, latest_source_channel, latest_source_at,
         offboarding_origin_kind, offboarding_last_project_id, offboarding_last_off_date, offboarding_leave_reason
       ) values (
         $1::uuid, $2::uuid, 'ASSIGNED', 'CONTACTING', $3::uuid, $4::uuid,
         now(), 'OFFBOARDING', now(),
         'HRP_DIRECT', 'PROJ_QH_A', $5::date, 'Về quê nghỉ việc'
       )`,
      [offCycleId, offContactId, actors.agentA.app, actors.agentA.personId, dMinus30],
    );
    await db.query(
      `insert into public.crm_lead_sources (care_cycle_id, contact_id, source_channel, offboarding_entry_id, raw_context, idempotency_source_key)
       values ($1::uuid, $2::uuid, 'OFFBOARDING', $3::uuid, $4::jsonb, $5)`,
      [
        offCycleId,
        offContactId,
        histEntry.entryId,
        JSON.stringify({ entry_id: histEntry.entryId, project_id: "PROJ_QH_A" }),
        `offboarding_seed:${histEntry.entryId}`,
      ],
    );
    await db.query(
      `insert into public.crm_conversations (
         conversation_id, channel_account_id, external_user_id, contact_id, care_cycle_id,
         external_display_name, has_phone, last_message_at
       ) values ($1::uuid, $2::uuid, 'zuser_qh_off_01', $3::uuid, $4::uuid, 'Nguyễn Văn Cũ Coasia', true, now())`,
      [offConvId, zaloChannelId, offContactId, offCycleId],
    );

    // 1A. Verify crm__internal_entry_eligible_for_cycle rejects historical OFF entry
    const { rows: [eligRow] } = await db.query(
      "select public.crm__internal_entry_eligible_for_cycle($1::uuid, $2::uuid) as eligible, public.crm__internal_entry_latest_status($1::uuid) as latest_status",
      [histEntry.entryId, offCycleId],
    );
    assert.equal(eligRow.latest_status, "OFF");
    assert.equal(eligRow.eligible, false, "historical OFF offboarding entry must NOT be eligible for new care cycle");

    // 1B. Verify linked_worker_profile on crm_get_care_cycle_detail_v1 & crm_get_conversation_thread_v1
    const detail = await rpcOn(
      db,
      "crm_get_care_cycle_detail_v1",
      [actors.agentA.auth, actors.agentA.app, offCycleId],
      CASTS.cycleDetail,
    );
    assert.deepEqual(detail.linked_worker_profile, {
      worker_id: wOff.workerId,
      worker_code: wOff.workerCode,
      has_cccd_12: true,
      national_id_12: cccdOff,
      display_name: "Nguyễn Văn Cũ Coasia",
      date_of_birth: "1995-04-12",
      gender: "MALE",
      address: "Quế Võ, Bắc Ninh",
    });

    const thread = await rpcOn(
      db,
      "crm_get_conversation_thread_v1",
      [actors.agentA.auth, actors.agentA.app, offConvId, null, null, 20],
      CASTS.getThread,
    );
    assert.deepEqual(thread.linked_worker_profile, detail.linked_worker_profile);

    // CRM_BOD_VIEWER-only denied with PT403 (0 PII leak on both detail & thread)
    await expectRpcError(
      db,
      "crm_get_care_cycle_detail_v1",
      [actors.bod.auth, actors.bod.app, offCycleId],
      CASTS.cycleDetail,
      "PT403",
      /CRM_FORBIDDEN/,
    );
    await expectRpcError(
      db,
      "crm_get_conversation_thread_v1",
      [actors.bod.auth, actors.bod.app, offConvId, null, null, 20],
      CASTS.getThread,
      "PT403",
      /CRM_FORBIDDEN/,
    );

    // Unlinked lead returns linked_worker_profile = null
    const unlinkedLead = await rpcOn(
      db,
      "crm_create_manual_lead_v1",
      [
        actors.agentA.auth, actors.agentA.app, "Ứng Viên Chưa Có Hồ Sơ", "0981112299",
        "MANUAL", null, null, parkId, provinceId,
        null, "Chưa có worker_profiles", 1998, "FEMALE", true, false, nextIdem("unlinked"),
      ],
      CASTS.createManual,
    );
    const unlinkedDetail = await rpcOn(
      db,
      "crm_get_care_cycle_detail_v1",
      [actors.agentA.auth, actors.agentA.app, unlinkedLead.care_cycle_id],
      CASTS.cycleDetail,
    );
    assert.equal(unlinkedDetail.linked_worker_profile, null);

    // 1C. TARGET_PROJECT_REQUIRED (PT400) when both p_target_project_id and cycle.target_project_id are null
    await expectRpcError(
      db,
      "crm_convert_tier1_by_cccd_v1",
      [
        actors.agentA.auth, actors.agentA.app, offCycleId,
        null, null, null, null, null, null,
        null, "Thiếu dự án", nextIdem("no_proj_cccd"),
      ],
      CASTS.convertTier1Cccd,
      "PT400",
      /TARGET_PROJECT_REQUIRED/,
    );
    await expectRpcError(
      db,
      "crm_link_tier1_worker_conversion_v1",
      [
        actors.agentA.auth, actors.agentA.app, offCycleId, wOff.workerId,
        null, "Thiếu dự án link", nextIdem("no_proj_link"),
      ],
      CASTS.linkTier1,
      "PT400",
      /TARGET_PROJECT_REQUIRED/,
    );

    // Blank CCCD on unlinked contact still fails closed with 22023 WORKER_CCCD_12_INVALID
    await expectRpcError(
      db,
      "crm_convert_tier1_by_cccd_v1",
      [
        actors.agentA.auth, actors.agentA.app, unlinkedLead.care_cycle_id,
        null, null, null, null, null, null,
        "PROJ_QH_B", "Không có CCCD", nextIdem("no_cccd_unlinked"),
      ],
      CASTS.convertTier1Cccd,
      "22023",
      /WORKER_CCCD_12_INVALID/,
    );

    // 1D. Blank-CCCD + blank-display_name auto-reuse handoff to Project B -> MUST NOT false-match old OFF Project A episode!
    const handoffRes = await rpcOn(
      db,
      "crm_convert_tier1_by_cccd_v1",
      [
        actors.agentA.auth, actors.agentA.app, offCycleId,
        null, null, null, null, null, null,
        "PROJ_QH_B", "Ứng viên đi làm sáng mai", nextIdem("blank_cccd_handoff"),
      ],
      CASTS.convertTier1Cccd,
    );
    assert.equal(handoffRes.created_new_worker, false);
    assert.equal(handoffRes.worker_id, wOff.workerId);
    assert.equal(handoffRes.worker_code, wOff.workerCode);
    assert.equal(handoffRes.conversion.conversion_status, "WAITING_ENTRY", "must stay WAITING_ENTRY and never false-match old OFF episode");
    assert.equal(handoffRes.conversion.entry_id, null);
    assert.equal(handoffRes.conversion.candidate_entry_id, null);
    assert.equal(handoffRes.conversion.target_project_id, "PROJ_QH_B");
    assert.equal(handoffRes.conversion.handoff_note, "Ứng viên đi làm sáng mai");
    assert.equal(handoffRes.conversion.cycle_queue_state, "ASSIGNED");
    assert.equal(handoffRes.conversion.cycle_stage, "PENDING_INTAKE");

    // Verify detail reflects additive conversions[].handoff_note
    const detailAfter = await rpcOn(
      db,
      "crm_get_care_cycle_detail_v1",
      [actors.agentA.auth, actors.agentA.app, offCycleId],
      CASTS.cycleDetail,
    );
    assert.equal(detailAfter.conversions.length, 1);
    assert.equal(detailAfter.conversions[0].status, "WAITING_ENTRY");
    assert.equal(detailAfter.conversions[0].entry_id, null);
    assert.equal(detailAfter.conversions[0].handoff_note, "Ứng viên đi làm sáng mai");

    // Verify PROJECT_HANDOFF notifications sent to BOTH pure internal PM (no CRM role!) and CRM PM of Project B
    const pmBPureNotifs = await rpcOn(
      db,
      "crm_list_notifications_v1",
      [actors.pmBPure.auth, actors.pmBPure.app, 20],
      CASTS.listNotifications,
    );
    const pureAlert = pmBPureNotifs.items.find(
      (n) => n.kind === "PROJECT_HANDOFF" && n.care_cycle_id === offCycleId,
    );
    assert.ok(pureAlert, "pure internal PM without CRM role must receive PROJECT_HANDOFF notification");
    assert.equal(pureAlert.deep_link_path, "/workforce/workers?tab=crm-handoff");
    assert.equal(pureAlert.project_id, "PROJ_QH_B");
    assert.ok(pureAlert.body.includes(wOff.workerCode), "notification body includes worker_code");
    assert.ok(pureAlert.body.includes("Ứng viên đi làm sáng mai"), "notification body includes handoff note");

    const pmBCrmNotifs = await rpcOn(
      db,
      "crm_list_notifications_v1",
      [actors.pmBCrm.auth, actors.pmBCrm.app, 20],
      CASTS.listNotifications,
    );
    assert.ok(
      pmBCrmNotifs.items.some(
        (n) =>
          n.kind === "PROJECT_HANDOFF" &&
          n.care_cycle_id === offCycleId &&
          n.deep_link_path === "/workforce/workers?tab=crm-handoff",
      ),
      "CRM-enabled PM of Project B must also receive PROJECT_HANDOFF notification",
    );

    // Project A PM and advisor must NOT receive Project B's handoff notification
    const pmANotifs = await rpcOn(
      db,
      "crm_list_notifications_v1",
      [actors.pmA.auth, actors.pmA.app, 20],
      CASTS.listNotifications,
    );
    assert.equal(
      pmANotifs.items.some((n) => n.kind === "PROJECT_HANDOFF" && n.care_cycle_id === offCycleId),
      false,
      "Project A PM must not receive Project B handoff alert",
    );

    // Scheduling an INTERVIEW appointment also never false-matches historical OFF episode
    const apptRes = await rpcOn(
      db,
      "crm_upsert_appointment_v1",
      [
        actors.agentA.auth, actors.agentA.app, offCycleId, null, null,
        "INTERVIEW", "SCHEDULED", new Date(Date.now() + 24 * 3600_000).toISOString(),
        "PROJ_QH_B", parkId, phoneOff, "Hẹn sáng mai ra cổng B", nextIdem("appt_no_false"),
      ],
      CASTS.upsertAppt,
    );
    assert.equal(apptRes.conversion_status, "WAITING_ENTRY");
    assert.equal(apptRes.cycle_queue_state, "ASSIGNED");
  });

  it("2. (Item 3) Idempotent data repair of pre-#323 false-matched historical CONFIRMED conversion (NLD-0002947 -> Coasia)", async () => {
    const { upg, dbUrl, preCount } = await bootPre323IsolatedDb("qlda_repair_test");

    const upgOwner = await seedUserOn(upg, "rep.owner", "Repair Owner", { withPerson: false });
    await upg.query(
      `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason)
       select g.group_id, $1::uuid, 'ADMIN_ASSIGNMENT', 'Seed repair admin'
         from public.authz_user_groups g where g.code = 'SYSTEM_ADMIN'`,
      [upgOwner.app],
    );
    const upgAdvisor = await seedUserOn(upg, "rep.adv", "NV Tư Vấn Repair", { withPerson: false });
    const upgTeam = nextUuid();
    await upg.query(
      "insert into public.teams (team_id, code, display_name, active) values ($1::uuid, 'REP_TEAM', 'Đội Repair', true)",
      [upgTeam],
    );
    const upgRec = await seedHrpRecruiterOn(upg, "NVTD Repair", upgTeam, upgAdvisor);
    await upg.query(
      `insert into public.direct_entry_projects (project_id, display_name, active)
       values ('PROJ_COASIA', 'Coasia', true),
              ('PROJ_TARGET', 'Dự án Đích Mới', true)`,
    );

    const { rows: [dRow] } = await upg.query("select public.direct_entry_authorization_date()::text as today");
    const upgToday = dRow.today;
    const upgMinus90 = await addDaysVnOn(upg, upgToday, -90);
    const upgMinus45 = await addDaysVnOn(upg, upgToday, -45);

    // 2A. Reproduce pre-#323 false-matched historical conversion (entry created > 24h before care_cycle.created_at)
    const wFalse = await createWorkerProfileOn(upg, upgOwner.app, {
      displayName: "Nguyễn Văn Coasia Cũ",
      phone: "0982223344",
      cccd: "079295002947",
    });
    const histCoasiaEntry = await createSubmittedEntryOn(upg, upgOwner.app, {
      projectId: "PROJ_COASIA",
      displayName: "Nguyễn Văn Coasia Cũ",
      phone: "0982223344",
      cccd: "079295002947",
      workerId: wFalse.workerId,
      firstWorkDate: upgMinus90,
      recruiterId: upgRec,
      entryTeamId: upgTeam,
      intakeStatus: "CONFIRMED",
      statusEvents: [
        { status: "ON", effectiveDate: upgMinus90 },
        { status: "OFF", effectiveDate: upgMinus45, leaveReason: "Nghỉ Coasia trước đây" },
      ],
      disableOffboardingAutoTrigger: true,
      backdateDays: 90,
    });

    const falseContactId = nextUuid();
    const falseCycleId = nextUuid();
    const falseConvId = nextUuid();
    await upg.query(
      `insert into public.crm_contacts (contact_id, full_name, full_name_norm, full_name_folded, worker_id)
       values ($1::uuid, 'Nguyễn Văn Coasia Cũ', 'nguyễn văn coasia cũ', 'nguyen van coasia cu', $2::uuid)`,
      [falseContactId, wFalse.workerId],
    );
    await upg.query(
      `insert into public.crm_care_cycles (
         care_cycle_id, contact_id, queue_state, stage, assigned_app_user_id, assigned_at,
         latest_source_channel, latest_source_at, target_project_id, closed_at, close_reason_code
       ) values (
         $1::uuid, $2::uuid, 'CLOSED', 'CONVERTED', $3::uuid, now(),
         'OFFBOARDING', now(), 'PROJ_TARGET', now(), 'CONVERTED_TIER1'
       )`,
      [falseCycleId, falseContactId, upgAdvisor.app],
    );
    await upg.query(
      `insert into public.crm_conversions (
         conversion_id, care_cycle_id, contact_id, marketing_owner_app_user_id,
         match_tier, status, protection_expires_at, worker_id, entry_id,
         target_project_id, match_confidence_note, confirmed_at
       ) values (
         $1::uuid, $2::uuid, $3::uuid, $4::uuid,
         'TIER1_WORKER_ID', 'CONFIRMED', now() + interval '7 days', $5::uuid, $6::uuid,
         'PROJ_TARGET', 'Pre-#323 false match to historical Coasia OFF entry', now()
       )`,
      [falseConvId, falseCycleId, falseContactId, upgAdvisor.app, wFalse.workerId, histCoasiaEntry.entryId],
    );

    // 2B. Control case: legitimate post-cycle CONFIRMED conversion must remain untouched
    const wLegit = await createWorkerProfileOn(upg, upgOwner.app, {
      displayName: "Trần Thị Hợp Lệ",
      phone: "0982223355",
      cccd: "079295002948",
    });
    const legitContactId = nextUuid();
    const legitCycleId = nextUuid();
    const legitConvId = nextUuid();
    await upg.query(
      `insert into public.crm_contacts (contact_id, full_name, full_name_norm, full_name_folded, worker_id)
       values ($1::uuid, 'Trần Thị Hợp Lệ', 'trần thị hợp lệ', 'tran thi hop le', $2::uuid)`,
      [legitContactId, wLegit.workerId],
    );
    await upg.query(
      `insert into public.crm_care_cycles (
         care_cycle_id, contact_id, queue_state, stage, assigned_app_user_id, assigned_at,
         latest_source_channel, latest_source_at, target_project_id, closed_at, close_reason_code
       ) values (
         $1::uuid, $2::uuid, 'CLOSED', 'CONVERTED', $3::uuid, now(),
         'MANUAL', now(), 'PROJ_TARGET', now(), 'CONVERTED_TIER1'
       )`,
      [legitCycleId, legitContactId, upgAdvisor.app],
    );
    const legitEntry = await createSubmittedEntryOn(upg, upgOwner.app, {
      projectId: "PROJ_TARGET",
      displayName: "Trần Thị Hợp Lệ",
      phone: "0982223355",
      cccd: "079295002948",
      workerId: wLegit.workerId,
      firstWorkDate: upgToday,
      recruiterId: upgRec,
      entryTeamId: upgTeam,
      intakeStatus: "CONFIRMED",
      statusEvents: [{ status: "ON", effectiveDate: upgToday }],
    });
    await upg.query(
      `insert into public.crm_conversions (
         conversion_id, care_cycle_id, contact_id, marketing_owner_app_user_id,
         match_tier, status, protection_expires_at, worker_id, entry_id,
         target_project_id, match_confidence_note, confirmed_at
       ) values (
         $1::uuid, $2::uuid, $3::uuid, $4::uuid,
         'TIER1_WORKER_ID', 'CONFIRMED', now() + interval '7 days', $5::uuid, $6::uuid,
         'PROJ_TARGET', 'Legitimate post-cycle match', now()
       )`,
      [legitConvId, legitCycleId, legitContactId, upgAdvisor.app, wLegit.workerId, legitEntry.entryId],
    );

    // Apply migration #323 via official runner
    const upgRes = await runMigrationApply({
      directory: MIGRATION_DIR,
      loadConfig: async () => ({ databaseUrl: dbUrl, projectRef: "qlda_repair", usesPooler: false }),
      createClient: (url) => new Client({ connectionString: url }),
      log: () => {},
      errorLog: (m) => console.error(m),
    });
    assert.equal(upgRes.skippedCount, preCount);
    assert.ok(upgRes.appliedCount >= 1);

    // Verify false-matched conversion & cycle automatically repaired
    const { rows: [repairedConv] } = await upg.query(
      `select status, entry_id::text, candidate_entry_id::text, confirmed_at, version
         from public.crm_conversions where conversion_id = $1::uuid`,
      [falseConvId],
    );
    assert.equal(repairedConv.status, "WAITING_ENTRY");
    assert.equal(repairedConv.entry_id, null);
    assert.equal(repairedConv.candidate_entry_id, null);
    assert.equal(repairedConv.confirmed_at, null);

    const { rows: [repairedCycle] } = await upg.query(
      `select queue_state, stage, closed_at, close_reason_code, version
         from public.crm_care_cycles where care_cycle_id = $1::uuid`,
      [falseCycleId],
    );
    assert.equal(repairedCycle.queue_state, "ASSIGNED");
    assert.equal(repairedCycle.stage, "PENDING_INTAKE");
    assert.equal(repairedCycle.closed_at, null);
    assert.equal(repairedCycle.close_reason_code, null);

    // Verify legitimate conversion untouched
    const { rows: [legitConvAfter] } = await upg.query(
      `select status, entry_id::text, confirmed_at from public.crm_conversions where conversion_id = $1::uuid`,
      [legitConvId],
    );
    assert.equal(legitConvAfter.status, "CONFIRMED");
    assert.equal(legitConvAfter.entry_id, legitEntry.entryId);
    assert.ok(legitConvAfter.confirmed_at);

    // Re-applying migration #323 SQL directly is 100% idempotent (0 errors, versions unchanged)
    const mig323Sql = await readFile(path.join(MIGRATION_DIR, CRM_QLDA_HANDOFF_MIGRATION_NAME), "utf8");
    await upg.query(mig323Sql);

    const { rows: [repairedConv2] } = await upg.query(
      "select status, entry_id::text, version from public.crm_conversions where conversion_id = $1::uuid",
      [falseConvId],
    );
    const { rows: [repairedCycle2] } = await upg.query(
      "select queue_state, stage, version from public.crm_care_cycles where care_cycle_id = $1::uuid",
      [falseCycleId],
    );
    assert.equal(repairedConv2.status, "WAITING_ENTRY");
    assert.equal(repairedConv2.entry_id, null);
    assert.equal(repairedConv2.version, repairedConv.version, "re-applying repair must be a pure no-op");
    assert.equal(repairedCycle2.version, repairedCycle.version, "re-applying repair must not touch reopened cycle");
  });

  it("3. (Item 3) PM pending handoffs list, new entry auto-confirm with immutable recruiter_id, PM reject & BoD 0-PII", async () => {
    // --- Branch 1: Accept via new direct_entries row ---
    const acceptPhone = "0983334411";
    const acceptCccd = "079296003311";
    const leadAccept = await rpcOn(
      db,
      "crm_create_manual_lead_v1",
      [
        actors.agentA.auth, actors.agentA.app, "Lê Thị Tiếp Nhận", acceptPhone,
        "MANUAL", null, "PROJ_QH_B", parkId, provinceId,
        null, "Lead nhận việc B", 1996, "FEMALE", true, false, nextIdem("lead_accept"),
      ],
      CASTS.createManual,
    );
    const handoffAccept = await rpcOn(
      db,
      "crm_convert_tier1_by_cccd_v1",
      [
        actors.agentA.auth, actors.agentA.app, leadAccept.care_cycle_id,
        acceptCccd, "Lê Thị Tiếp Nhận", "1996-05-20", "FEMALE", acceptPhone, "Bắc Ninh",
        "PROJ_QH_B", "Ca ngày xưởng B", nextIdem("handoff_accept"),
      ],
      CASTS.convertTier1Cccd,
    );
    assert.equal(handoffAccept.conversion.conversion_status, "WAITING_ENTRY");
    const convAcceptId = handoffAccept.conversion.conversion_id;

    // Pure internal PM of Project B (NO CRM role!) sees exact pending handoff
    const pmBList = await rpcOn(
      db,
      "crm_list_pm_pending_handoffs_v1",
      [actors.pmBPure.auth, actors.pmBPure.app, null],
      CASTS.listPendingHandoffs,
    );
    const acceptItem = pmBList.items.find((i) => i.conversion_id === convAcceptId);
    assert.ok(acceptItem, "Project B pure internal PM must see pending handoff");
    assert.equal(acceptItem.care_cycle_id, leadAccept.care_cycle_id);
    assert.equal(acceptItem.worker_id, handoffAccept.worker_id);
    assert.equal(acceptItem.worker_code, handoffAccept.worker_code);
    assert.equal(acceptItem.full_name, "Lê Thị Tiếp Nhận");
    assert.equal(acceptItem.national_id, acceptCccd);
    assert.ok(typeof acceptItem.national_id_masked === "string" && acceptItem.national_id_masked.includes("*"));
    assert.equal(acceptItem.phone, acceptPhone);
    assert.equal(acceptItem.target_project_id, "PROJ_QH_B");
    assert.equal(acceptItem.target_project_name, "Dự án QLDA B (Mới)");
    assert.equal(acceptItem.advisor_app_user_id, actors.agentA.app);
    assert.equal(acceptItem.advisor_display_name, "NVTD Agent A");
    assert.equal(acceptItem.advisor_recruiter_id, recAgentAId);
    assert.equal(acceptItem.handoff_note, "Ca ngày xưởng B");
    assert.ok(acceptItem.created_at);
    assert.ok(acceptItem.protection_expires_at);

    // Project A PM sees 0 items for Project B; non-PM internal sees empty list
    const pmAList = await rpcOn(
      db,
      "crm_list_pm_pending_handoffs_v1",
      [actors.pmA.auth, actors.pmA.app, null],
      CASTS.listPendingHandoffs,
    );
    assert.equal(pmAList.items.some((i) => i.target_project_id === "PROJ_QH_B"), false);
    assert.equal(pmAList.total_count, 0);

    const plainList = await rpcOn(
      db,
      "crm_list_pm_pending_handoffs_v1",
      [actors.plainInternal.auth, actors.plainInternal.app, null],
      CASTS.listPendingHandoffs,
    );
    assert.deepEqual(plainList, {
      total_count: 0,
      items: [],
      qlda_disputes_count: 0,
      qlda_disputes: [],
      actionable_total_count: 0,
    });

    // Full Admin sees Project B item and honors optional p_project_id filter
    const adminListB = await rpcOn(
      db,
      "crm_list_pm_pending_handoffs_v1",
      [OWNER.auth, OWNER.app, "PROJ_QH_B"],
      CASTS.listPendingHandoffs,
    );
    assert.ok(adminListB.items.some((i) => i.conversion_id === convAcceptId));
    const adminListA = await rpcOn(
      db,
      "crm_list_pm_pending_handoffs_v1",
      [OWNER.auth, OWNER.app, "PROJ_QH_A"],
      CASTS.listPendingHandoffs,
    );
    assert.equal(adminListA.items.some((i) => i.conversion_id === convAcceptId), false);

    // BoD-only, external account, and disabled user all fail closed with PT403 (0 PII!)
    for (const deniedActor of [actors.bod, actors.externalWorker, actors.disabledUser]) {
      await expectRpcError(
        db,
        "crm_list_pm_pending_handoffs_v1",
        [deniedActor.auth, deniedActor.app, null],
        CASTS.listPendingHandoffs,
        "PT403",
        /CRM_FORBIDDEN/,
      );
    }

    // Project B PM creates & submits a new direct_entries row using prefilled advisor_recruiter_id -> trigger auto-confirms & preserves recruiter_id
    const newEntry = await createSubmittedEntryOn(db, actors.pmBPure.app, {
      projectId: "PROJ_QH_B",
      displayName: "Lê Thị Tiếp Nhận",
      phone: acceptPhone,
      cccd: acceptCccd,
      workerId: handoffAccept.worker_id,
      firstWorkDate: todayVn,
      recruiterId: acceptItem.advisor_recruiter_id,
      intakeStatus: "CONFIRMED",
      statusEvents: [{ status: "ON", effectiveDate: todayVn }],
    });

    const { rows: [confirmedRow] } = await db.query(
      `select cv.status, cv.entry_id::text, cv.marketing_owner_app_user_id::text,
              c.queue_state, c.stage, e.recruiter_id::text as entry_recruiter_id
         from public.crm_conversions cv
         join public.crm_care_cycles c on c.care_cycle_id = cv.care_cycle_id
         join public.direct_entries e on e.entry_id = cv.entry_id
        where cv.conversion_id = $1::uuid`,
      [convAcceptId],
    );
    assert.equal(confirmedRow.status, "CONFIRMED");
    assert.equal(confirmedRow.entry_id, newEntry.entryId);
    assert.equal(confirmedRow.marketing_owner_app_user_id, actors.agentA.app, "CRM advisor credited");
    assert.equal(confirmedRow.queue_state, "CLOSED");
    assert.equal(confirmedRow.stage, "CONVERTED");
    assert.equal(confirmedRow.entry_recruiter_id, recAgentAId, "direct_entries.recruiter_id must remain 100% untouched");

    // Accepted handoff disappears from crm_list_pm_pending_handoffs_v1
    const pmBListAfterAccept = await rpcOn(
      db,
      "crm_list_pm_pending_handoffs_v1",
      [actors.pmBPure.auth, actors.pmBPure.app, null],
      CASTS.listPendingHandoffs,
    );
    assert.equal(
      pmBListAfterAccept.items.some((i) => i.conversion_id === convAcceptId),
      false,
      "confirmed handoff must disappear from pending list",
    );

    // --- Branch 2: PM Reject ---
    const rejectPhone = "0983334422";
    const rejectCccd = "079296003322";
    const leadReject = await rpcOn(
      db,
      "crm_create_manual_lead_v1",
      [
        actors.agentA.auth, actors.agentA.app, "Phạm Văn Trả Lại", rejectPhone,
        "MANUAL", null, "PROJ_QH_B", parkId, provinceId,
        null, "Lead test từ chối", 1994, "MALE", true, false, nextIdem("lead_reject"),
      ],
      CASTS.createManual,
    );
    const handoffReject = await rpcOn(
      db,
      "crm_convert_tier1_by_cccd_v1",
      [
        actors.agentA.auth, actors.agentA.app, leadReject.care_cycle_id,
        rejectCccd, "Phạm Văn Trả Lại", "1994-08-10", "MALE", rejectPhone, "Bắc Ninh",
        "PROJ_QH_B", "Hẹn đầu giờ chiều", nextIdem("handoff_reject"),
      ],
      CASTS.convertTier1Cccd,
    );
    const convRejectId = handoffReject.conversion.conversion_id;

    // Cross-project PM (Project A PM), plain internal, BoD-only, external, disabled -> PT403
    for (const deniedActor of [
      actors.pmA,
      actors.plainInternal,
      actors.bod,
      actors.externalWorker,
      actors.disabledUser,
    ]) {
      await expectRpcError(
        db,
        "crm_reject_pm_handoff_v1",
        [deniedActor.auth, deniedActor.app, convRejectId, "Không có quyền từ chối", nextIdem("rej_denied")],
        CASTS.rejectHandoff,
        "PT403",
        /CRM_FORBIDDEN/,
      );
    }

    // Short reason (< 3 chars) -> PT400; unknown conversion -> P0002
    await expectRpcError(
      db,
      "crm_reject_pm_handoff_v1",
      [actors.pmBPure.auth, actors.pmBPure.app, convRejectId, "ab", nextIdem("rej_short")],
      CASTS.rejectHandoff,
      "PT400",
      /CRM_VALIDATION_ERROR/,
    );
    await expectRpcError(
      db,
      "crm_reject_pm_handoff_v1",
      [actors.pmBPure.auth, actors.pmBPure.app, nextUuid(), "Không tồn tại", nextIdem("rej_404")],
      CASTS.rejectHandoff,
      "P0002",
      /CONVERSION_NOT_FOUND/,
    );

    // Valid reject by Project B pure internal PM
    const rejKey = nextIdem("rej_ok");
    const rejRes = await rpcOn(
      db,
      "crm_reject_pm_handoff_v1",
      [actors.pmBPure.auth, actors.pmBPure.app, convRejectId, "Ứng viên không đến nhận việc sáng nay", rejKey],
      CASTS.rejectHandoff,
    );
    assert.equal(rejRes.conversion_id, convRejectId);
    assert.equal(rejRes.care_cycle_id, leadReject.care_cycle_id);
    assert.equal(rejRes.status, "REJECTED");
    assert.equal(rejRes.reason, "Ứng viên không đến nhận việc sáng nay");
    assert.equal(rejRes.cycle_stage, "CONTACTING");
    assert.equal(rejRes.replayed, false);

    // Verify DB state: REJECTED conversion + cycle stays ASSIGNED / CONTACTING
    const { rows: [rejDb] } = await db.query(
      `select cv.status, cv.reconcile_reason, cv.reconciled_by_app_user_id::text, cv.reconciled_at,
              c.queue_state, c.stage
         from public.crm_conversions cv
         join public.crm_care_cycles c on c.care_cycle_id = cv.care_cycle_id
        where cv.conversion_id = $1::uuid`,
      [convRejectId],
    );
    assert.equal(rejDb.status, "REJECTED");
    assert.equal(rejDb.reconcile_reason, "Ứng viên không đến nhận việc sáng nay");
    assert.equal(rejDb.reconciled_by_app_user_id, actors.pmBPure.app);
    assert.ok(rejDb.reconciled_at);
    assert.equal(rejDb.queue_state, "ASSIGNED");
    assert.equal(rejDb.stage, "CONTACTING");

    // Rejected handoff removed from pending list
    const pmBListAfterReject = await rpcOn(
      db,
      "crm_list_pm_pending_handoffs_v1",
      [actors.pmBPure.auth, actors.pmBPure.app, null],
      CASTS.listPendingHandoffs,
    );
    assert.equal(pmBListAfterReject.items.some((i) => i.conversion_id === convRejectId), false);

    // Advisor receives PROJECT_HANDOFF_REJECTED notification with deep_link_path = '/crm/leads'
    const advNotifs = await rpcOn(
      db,
      "crm_list_notifications_v1",
      [actors.agentA.auth, actors.agentA.app, 20],
      CASTS.listNotifications,
    );
    const rejNotif = advNotifs.items.find(
      (n) => n.kind === "PROJECT_HANDOFF_REJECTED" && n.care_cycle_id === leadReject.care_cycle_id,
    );
    assert.ok(rejNotif, "advisor must receive PROJECT_HANDOFF_REJECTED notification");
    assert.equal(
      rejNotif.deep_link_path,
      `/crm/leads?open_cycle_id=${leadReject.care_cycle_id}`,
    );
    assert.equal(rejNotif.project_id, "PROJ_QH_B");
    assert.ok(rejNotif.body.includes("Ứng viên không đến nhận việc sáng nay"));

    // Idempotent replay with same key & same reason -> replayed = true
    const rejReplay = await rpcOn(
      db,
      "crm_reject_pm_handoff_v1",
      [actors.pmBPure.auth, actors.pmBPure.app, convRejectId, "Ứng viên không đến nhận việc sáng nay", rejKey],
      CASTS.rejectHandoff,
    );
    assert.equal(rejReplay.replayed, true);
    assert.equal(rejReplay.status, "REJECTED");

    // Same key with different payload -> PT409 IDEMPOTENCY_CONFLICT
    await expectRpcError(
      db,
      "crm_reject_pm_handoff_v1",
      [actors.pmBPure.auth, actors.pmBPure.app, convRejectId, "Lý do khác biệt", rejKey],
      CASTS.rejectHandoff,
      "PT409",
      /IDEMPOTENCY_CONFLICT/,
    );

    // Duplicate reject with a NEW key -> PT409 HANDOFF_NOT_PENDING
    await expectRpcError(
      db,
      "crm_reject_pm_handoff_v1",
      [actors.pmBPure.auth, actors.pmBPure.app, convRejectId, "Từ chối lần hai", nextIdem("rej_dup")],
      CASTS.rejectHandoff,
      "PT409",
      /HANDOFF_NOT_PENDING/,
    );
  });

  it("4. (Item 4.1) Pre-#323 -> #323 upgrade closes orphaned open PM assignments for inactive recruiters with 0 constraint violations", async () => {
    const { upg, dbUrl, preCount } = await bootPre323IsolatedDb("qlda_inactive_pm_test");

    const upgTeam = nextUuid();
    await upg.query(
      "insert into public.teams (team_id, code, display_name, active) values ($1::uuid, 'ORPHAN_PM_TEAM', 'Đội PM Cũ', true)",
      [upgTeam],
    );
    await upg.query(
      "insert into public.direct_entry_projects (project_id, display_name, active) values ('PROJ_ORPHAN_PM', 'Dự án PM Cleanup', true)",
    );

    const { rows: [dRow] } = await upg.query("select public.direct_entry_authorization_date()::text as today");
    const futureValidFrom = await addDaysVnOn(upg, dRow.today, 10);

    const activePmUser = await seedUserOn(upg, "pm.active", "QLDA Đang Hoạt Động", { withPerson: false });
    const inactivePastUser = await seedUserOn(upg, "pm.inact.past", "QLDA Đã Nghỉ Quá Khứ", { withPerson: false });
    const inactiveFutureUser = await seedUserOn(upg, "pm.inact.fut", "QLDA Đã Nghỉ Tương Lai", { withPerson: false });

    const recInactivePast = await seedHrpRecruiterOn(upg, "QLDA Đã Nghỉ Quá Khứ", upgTeam, inactivePastUser, { active: true });
    const recInactiveFuture = await seedHrpRecruiterOn(upg, "QLDA Đã Nghỉ Tương Lai", upgTeam, inactiveFutureUser, { active: true });
    const recActiveControl = await seedHrpRecruiterOn(upg, "QLDA Đang Hoạt Động", upgTeam, activePmUser, { active: true });

    await upg.query(
      `insert into public.direct_entry_project_manager_assignments (project_id, manager_recruiter_id, valid_from, valid_to, revoked_at, is_current)
       values ('PROJ_ORPHAN_PM', $1::uuid, '2025-01-01', null, null, true),
              ('PROJ_ORPHAN_PM', $2::uuid, $4::date, null, null, true),
              ('PROJ_ORPHAN_PM', $3::uuid, '2025-01-01', null, null, true)`,
      [recInactivePast, recInactiveFuture, recActiveControl, futureValidFrom],
    );

    // Deactivate both recruiters while leaving their PM assignment rows open (reproducing real orphaned state)
    await upg.query(
      "update public.recruiters set active = false where recruiter_id = any($1::uuid[])",
      [[recInactivePast, recInactiveFuture]],
    );

    const { rows: preRows } = await upg.query(
      `select manager_recruiter_id::text, valid_to, revoked_at
         from public.direct_entry_project_manager_assignments
        where project_id = 'PROJ_ORPHAN_PM'
          and manager_recruiter_id = any($1::uuid[])`,
      [[recInactivePast, recInactiveFuture]],
    );
    assert.equal(preRows.length, 2);
    for (const r of preRows) {
      assert.equal(r.valid_to, null, "pre-#323 inactive-recruiter assignment starts with valid_to = null");
      assert.equal(r.revoked_at, null, "pre-#323 inactive-recruiter assignment starts with revoked_at = null");
    }

    const upgRes = await runMigrationApply({
      directory: MIGRATION_DIR,
      loadConfig: async () => ({ databaseUrl: dbUrl, projectRef: "qlda_pm_clean", usesPooler: false }),
      createClient: (url) => new Client({ connectionString: url }),
      log: () => {},
      errorLog: (m) => console.error(m),
    });
    assert.equal(upgRes.skippedCount, preCount);
    assert.ok(upgRes.appliedCount >= 1);

    const { rows } = await upg.query(
      `select manager_recruiter_id::text, valid_from::text, valid_to::text, revoked_at, is_current
         from public.direct_entry_project_manager_assignments
        where project_id = 'PROJ_ORPHAN_PM'`,
    );
    const byRec = Object.fromEntries(rows.map((r) => [r.manager_recruiter_id, r]));

    assert.equal(byRec[recInactivePast].is_current, false);
    assert.ok(byRec[recInactivePast].valid_to, "past inactive PM assignment must have valid_to set");
    assert.ok(byRec[recInactivePast].revoked_at, "past inactive PM assignment must have revoked_at set");
    assert.ok(byRec[recInactivePast].valid_to >= byRec[recInactivePast].valid_from);

    assert.equal(byRec[recInactiveFuture].is_current, false);
    assert.equal(byRec[recInactiveFuture].valid_to, futureValidFrom, "future valid_from closed cleanly with valid_to >= valid_from");
    assert.ok(byRec[recInactiveFuture].revoked_at);

    assert.equal(byRec[recActiveControl].is_current, true, "active recruiter PM assignment must stay untouched");
    assert.equal(byRec[recActiveControl].valid_to, null);
    assert.equal(byRec[recActiveControl].revoked_at, null);
  });

  it("5. (Reviewer #1060 Regressions) Pending handoff PM profile view + isolation, strict TIER1/candidate_entry_id=NULL handoff queue, and merged-worker blank-CCCD auto-reuse", async () => {
    // --- Finding #1A: Brand-new CRM worker (0 episodes) handed off to Project B -> pure internal PM B can view profile; PM A / BoD / plain denied; access revoked immediately on reject ---
    const f1Phone = "0985551101";
    const f1Cccd = "079297005501";
    const f1Lead = await rpcOn(
      db,
      "crm_create_manual_lead_v1",
      [
        actors.agentA.auth, actors.agentA.app, "Đỗ Văn Mới Tinh", f1Phone,
        "MANUAL", null, "PROJ_QH_B", parkId, provinceId,
        null, "Lead 0 episode cho PM B", 1997, "MALE", true, false, nextIdem("f1_lead"),
      ],
      CASTS.createManual,
    );
    const f1Handoff = await rpcOn(
      db,
      "crm_convert_tier1_by_cccd_v1",
      [
        actors.agentA.auth, actors.agentA.app, f1Lead.care_cycle_id,
        f1Cccd, "Đỗ Văn Mới Tinh", "1997-02-15", "MALE", f1Phone, "Bắc Ninh",
        "PROJ_QH_B", "Bàn giao PM B xem chi tiết", nextIdem("f1_handoff"),
      ],
      CASTS.convertTier1Cccd,
    );
    assert.equal(f1Handoff.created_new_worker, true);

    const pmBProfileView = await rpcOn(
      db,
      "worker_identity_get_profile",
      [actors.pmBPure.auth, actors.pmBPure.app, f1Handoff.worker_id, false],
      CASTS.getWorkerProfile,
    );
    assert.equal(pmBProfileView.worker_id, f1Handoff.worker_id);
    assert.equal(pmBProfileView.worker_code, f1Handoff.worker_code);
    assert.deepEqual(pmBProfileView.episodes, []);

    for (const deniedActor of [actors.bod, actors.plainInternal, actors.externalWorker]) {
      await expectRpcError(
        db,
        "worker_identity_get_profile",
        [deniedActor.auth, deniedActor.app, f1Handoff.worker_id, false],
        CASTS.getWorkerProfile,
        "42501",
      );
    }

    // Pure PM A (intake actor without PROJ_QH_B scope) sees masked out-of-scope identity only with 0 episodes leaked
    const pmAOutScopeView = await rpcOn(
      db,
      "worker_identity_get_profile",
      [actors.pmA.auth, actors.pmA.app, f1Handoff.worker_id, false],
      CASTS.getWorkerProfile,
    );
    assert.equal(pmAOutScopeView.worker_id, f1Handoff.worker_id);
    assert.equal(pmAOutScopeView.phone, "09****1101");
    assert.equal(pmAOutScopeView.phone_masked, true);
    assert.equal(pmAOutScopeView.national_id, null);
    assert.equal(pmAOutScopeView.national_id_masked, "079******501");
    assert.deepEqual(pmAOutScopeView.episodes, []);

    // Reject handoff -> PM B in-scope access to worker profile ends immediately (falls back to masked intake summary with 0 episodes)
    await rpcOn(
      db,
      "crm_reject_pm_handoff_v1",
      [actors.pmBPure.auth, actors.pmBPure.app, f1Handoff.conversion.conversion_id, "Không đạt yêu cầu phỏng vấn", nextIdem("f1_rej")],
      CASTS.rejectHandoff,
    );
    const pmBAfterRejectView = await rpcOn(
      db,
      "worker_identity_get_profile",
      [actors.pmBPure.auth, actors.pmBPure.app, f1Handoff.worker_id, false],
      CASTS.getWorkerProfile,
    );
    assert.equal(pmBAfterRejectView.worker_id, f1Handoff.worker_id);
    assert.equal(pmBAfterRejectView.phone, "09****1101");
    assert.equal(pmBAfterRejectView.phone_masked, true);
    assert.equal(pmBAfterRejectView.national_id, null);
    assert.equal(pmBAfterRejectView.national_id_masked, "079******501");
    assert.deepEqual(pmBAfterRejectView.episodes, []);

    // --- Finding #1B: Offboarded Project A worker handed off to Project B -> PM B views profile with 0 Project A episodes leaked ---
    const f1bPhone = "0985551102";
    const f1bCccd = "079297005502";
    const wOffCross = await createWorkerProfileOn(db, OWNER.app, {
      displayName: "Trịnh Thị Nghỉ Dự Án A",
      phone: f1bPhone,
      cccd: f1bCccd,
    });
    const dMinus50 = await addDaysVnOn(db, todayVn, -50);
    const dMinus20 = await addDaysVnOn(db, todayVn, -20);
    const histEntryA = await createSubmittedEntryOn(db, OWNER.app, {
      projectId: "PROJ_QH_A",
      displayName: "Trịnh Thị Nghỉ Dự Án A",
      phone: f1bPhone,
      cccd: f1bCccd,
      workerId: wOffCross.workerId,
      firstWorkDate: dMinus50,
      recruiterId: recAgentAId,
      intakeStatus: "CONFIRMED",
      statusEvents: [
        { status: "ON", effectiveDate: dMinus50 },
        { status: "OFF", effectiveDate: dMinus20 },
      ],
      disableOffboardingAutoTrigger: true,
      backdateDays: 50,
    });
    const f1bContactId = nextUuid();
    const f1bCycleId = nextUuid();
    await db.query(
      `insert into public.crm_contacts (contact_id, full_name, full_name_norm, full_name_folded, worker_id)
       values ($1::uuid, 'Trịnh Thị Nghỉ Dự Án A', 'trịnh thị nghỉ dự án a', 'trinh thi nghi du an a', $2::uuid)`,
      [f1bContactId, wOffCross.workerId],
    );
    await db.query(
      `insert into public.crm_contact_phones (contact_id, phone_normalized, is_primary, active)
       values ($1::uuid, $2, true, true)`,
      [f1bContactId, f1bPhone],
    );
    await db.query(
      `insert into public.crm_care_cycles (
         care_cycle_id, contact_id, queue_state, stage, assigned_app_user_id, assigned_person_id,
         assigned_at, latest_source_channel, latest_source_at, offboarding_last_project_id, offboarding_last_off_date
       ) values ($1::uuid, $2::uuid, 'ASSIGNED', 'CONTACTING', $3::uuid, $4::uuid, now(), 'OFFBOARDING', now(), 'PROJ_QH_A', $5::date)`,
      [f1bCycleId, f1bContactId, actors.agentA.app, actors.agentA.personId, dMinus20],
    );
    await db.query(
      `insert into public.crm_lead_sources (care_cycle_id, contact_id, source_channel, offboarding_entry_id, raw_context, idempotency_source_key)
       values ($1::uuid, $2::uuid, 'OFFBOARDING', $3::uuid, $4::jsonb, $5)`,
      [f1bCycleId, f1bContactId, histEntryA.entryId, JSON.stringify({ entry_id: histEntryA.entryId }), `off_f1b:${histEntryA.entryId}`],
    );

    await rpcOn(
      db,
      "crm_convert_tier1_by_cccd_v1",
      [actors.agentA.auth, actors.agentA.app, f1bCycleId, null, null, null, null, null, null, "PROJ_QH_B", "Chuyển sang B", nextIdem("f1b_handoff")],
      CASTS.convertTier1Cccd,
    );
    const pmBCrossView = await rpcOn(
      db,
      "worker_identity_get_profile",
      [actors.pmBPure.auth, actors.pmBPure.app, wOffCross.workerId, false],
      CASTS.getWorkerProfile,
    );
    assert.equal(pmBCrossView.worker_id, wOffCross.workerId);
    assert.equal(
      (pmBCrossView.episodes ?? []).some((ep) => ep.project_id === "PROJ_QH_A"),
      false,
      "Project B PM must NOT see Project A episodes when viewing a handed-off offboarded worker",
    );

    // --- Finding #2a: Interview-only TIER2_HANDOFF_PHONE on linked worker MUST NOT leak into QLDA handoff queue or grant PM profile view ---
    const f2aPhone = "0985552201";
    const f2aCccd = "079297005521";
    const wInterviewOnly = await createWorkerProfileOn(db, OWNER.app, {
      displayName: "Ngô Văn Hẹn Phỏng Vấn",
      phone: f2aPhone,
      cccd: f2aCccd,
    });
    const f2aContactId = nextUuid();
    const f2aCycleId = nextUuid();
    await db.query(
      `insert into public.crm_contacts (contact_id, full_name, full_name_norm, full_name_folded, worker_id)
       values ($1::uuid, 'Ngô Văn Hẹn Phỏng Vấn', 'ngô văn hẹn phỏng vấn', 'ngo van hen phong van', $2::uuid)`,
      [f2aContactId, wInterviewOnly.workerId],
    );
    await db.query(
      `insert into public.crm_contact_phones (contact_id, phone_normalized, is_primary, active)
       values ($1::uuid, $2, true, true)`,
      [f2aContactId, f2aPhone],
    );
    await db.query(
      `insert into public.crm_care_cycles (
         care_cycle_id, contact_id, queue_state, stage, assigned_app_user_id, assigned_person_id,
         assigned_at, latest_source_channel, latest_source_at
       ) values ($1::uuid, $2::uuid, 'ASSIGNED', 'CONTACTING', $3::uuid, $4::uuid, now(), 'OFFBOARDING', now())`,
      [f2aCycleId, f2aContactId, actors.agentA.app, actors.agentA.personId],
    );

    const apptOnly = await rpcOn(
      db,
      "crm_upsert_appointment_v1",
      [
        actors.agentA.auth, actors.agentA.app, f2aCycleId, null, null,
        "INTERVIEW", "SCHEDULED", new Date(Date.now() + 24 * 3600_000).toISOString(),
        "PROJ_QH_B", parkId, f2aPhone, "Chỉ mới hẹn PV, chưa bàn giao", nextIdem("f2a_appt"),
      ],
      CASTS.upsertAppt,
    );
    assert.ok(apptOnly.conversion_id);
    assert.equal(apptOnly.conversion_status, "WAITING_ENTRY");

    const pmBListWithInterview = await rpcOn(
      db,
      "crm_list_pm_pending_handoffs_v1",
      [actors.pmBPure.auth, actors.pmBPure.app, null],
      CASTS.listPendingHandoffs,
    );
    assert.equal(
      pmBListWithInterview.items.some((i) => i.conversion_id === apptOnly.conversion_id),
      false,
      "interview-only TIER2_HANDOFF_PHONE row must NOT leak into Chờ tiếp nhận từ CRM",
    );
    await expectRpcError(
      db,
      "crm_reject_pm_handoff_v1",
      [actors.pmBPure.auth, actors.pmBPure.app, apptOnly.conversion_id, "Thử từ chối lịch hẹn PV", nextIdem("f2a_rej")],
      CASTS.rejectHandoff,
      "PT409",
      /HANDOFF_NOT_PENDING/,
    );
    const pmBInterviewOutScope = await rpcOn(
      db,
      "worker_identity_get_profile",
      [actors.pmBPure.auth, actors.pmBPure.app, wInterviewOnly.workerId, false],
      CASTS.getWorkerProfile,
    );
    assert.equal(pmBInterviewOutScope.worker_id, wInterviewOnly.workerId);
    assert.equal(pmBInterviewOutScope.phone, "09****2201");
    assert.equal(pmBInterviewOutScope.phone_masked, true);
    assert.equal(pmBInterviewOutScope.national_id, null);
    assert.equal(pmBInterviewOutScope.national_id_masked, "079******521");
    assert.deepEqual(pmBInterviewOutScope.episodes, []);

    // --- Finding #2b: PENDING transfer intake (candidate_entry_id IS NOT NULL) exits pending handoff queue & blocks duplicate reject ---
    const f2bPhone = "0985552202";
    const f2bCccd = "079297005522";
    const f2bLead = await rpcOn(
      db,
      "crm_create_manual_lead_v1",
      [
        actors.agentA.auth, actors.agentA.app, "Bùi Thị Chuyển Dự Án", f2bPhone,
        "MANUAL", null, "PROJ_QH_B", parkId, provinceId,
        null, "Test PENDING intake", 1995, "FEMALE", true, false, nextIdem("f2b_lead"),
      ],
      CASTS.createManual,
    );
    const f2bHandoff = await rpcOn(
      db,
      "crm_convert_tier1_by_cccd_v1",
      [
        actors.agentA.auth, actors.agentA.app, f2bLead.care_cycle_id,
        f2bCccd, "Bùi Thị Chuyển Dự Án", "1995-07-07", "FEMALE", f2bPhone, "Bắc Ninh",
        "PROJ_QH_B", "Chuyển xưởng B", nextIdem("f2b_handoff"),
      ],
      CASTS.convertTier1Cccd,
    );
    const f2bConvId = f2bHandoff.conversion.conversion_id;

    // Before PENDING intake, item IS in pending handoffs
    const beforePending = await rpcOn(
      db,
      "crm_list_pm_pending_handoffs_v1",
      [actors.pmBPure.auth, actors.pmBPure.app, null],
      CASTS.listPendingHandoffs,
    );
    assert.ok(beforePending.items.some((i) => i.conversion_id === f2bConvId));

    // PM submits PENDING intake entry -> trigger attaches candidate_entry_id while keeping status = WAITING_ENTRY
    const pendingEntry = await createSubmittedEntryOn(db, actors.pmBPure.app, {
      projectId: "PROJ_QH_B",
      displayName: "Bùi Thị Chuyển Dự Án",
      phone: f2bPhone,
      cccd: f2bCccd,
      workerId: f2bHandoff.worker_id,
      firstWorkDate: todayVn,
      recruiterId: recPmBPureId,
      intakeStatus: "PENDING",
    });
    const { rows: [pendingConvRow] } = await db.query(
      "select status, candidate_entry_id::text from public.crm_conversions where conversion_id = $1::uuid",
      [f2bConvId],
    );
    assert.equal(pendingConvRow.status, "WAITING_ENTRY");
    assert.equal(pendingConvRow.candidate_entry_id, pendingEntry.entryId);

    const afterPending = await rpcOn(
      db,
      "crm_list_pm_pending_handoffs_v1",
      [actors.pmBPure.auth, actors.pmBPure.app, null],
      CASTS.listPendingHandoffs,
    );
    assert.equal(
      afterPending.items.some((i) => i.conversion_id === f2bConvId),
      false,
      "PENDING transfer intake (candidate_entry_id IS NOT NULL) must leave Chờ tiếp nhận từ CRM",
    );
    await expectRpcError(
      db,
      "crm_reject_pm_handoff_v1",
      [actors.pmBPure.auth, actors.pmBPure.app, f2bConvId, "Thử từ chối sau khi đã nhập PENDING", nextIdem("f2b_rej")],
      CASTS.rejectHandoff,
      "PT409",
      /HANDOFF_NOT_PENDING/,
    );

    // --- Finding #3: Merged worker blank-CCCD auto-reuse normalizes crm_contacts.worker_id to root & auto-confirms ---
    const f3Phone = "0985553301";
    const f3Cccd = "079297005531";
    const wRoot = await createWorkerProfileOn(db, OWNER.app, {
      displayName: "Hoàng Văn Gốc Hợp Nhất",
      phone: f3Phone,
      cccd: f3Cccd,
      dob: "1993-11-11",
      gender: "MALE",
      address: "Từ Sơn, Bắc Ninh",
    });
    const wMerged = await createWorkerProfileOn(db, OWNER.app, {
      displayName: "Hoàng Văn Gốc Hợp Nhất (Cũ)",
      phone: f3Phone,
      cccd: null,
      identityStatus: "LEGACY_UNVERIFIED",
    });
    await db.query(
      "update public.worker_profiles set merged_into_worker_id = $1::uuid, version = version + 1 where worker_id = $2::uuid",
      [wRoot.workerId, wMerged.workerId],
    );

    const f3ContactId = nextUuid();
    const f3CycleId = nextUuid();
    await db.query(
      `insert into public.crm_contacts (contact_id, full_name, full_name_norm, full_name_folded, worker_id)
       values ($1::uuid, 'Hoàng Văn Gốc Hợp Nhất', 'hoàng văn gốc hợp nhất', 'hoang van goc hop nhat', $2::uuid)`,
      [f3ContactId, wMerged.workerId],
    );
    await db.query(
      `insert into public.crm_contact_phones (contact_id, phone_normalized, is_primary, active)
       values ($1::uuid, $2, true, true)`,
      [f3ContactId, f3Phone],
    );
    await db.query(
      `insert into public.crm_care_cycles (
         care_cycle_id, contact_id, queue_state, stage, assigned_app_user_id, assigned_person_id,
         assigned_at, latest_source_channel, latest_source_at
       ) values ($1::uuid, $2::uuid, 'ASSIGNED', 'CONTACTING', $3::uuid, $4::uuid, now(), 'OFFBOARDING', now())`,
      [f3CycleId, f3ContactId, actors.agentA.app, actors.agentA.personId],
    );

    // Detail resolves linked_worker_profile to canonical root profile
    const mergedDetail = await rpcOn(
      db,
      "crm_get_care_cycle_detail_v1",
      [actors.agentA.auth, actors.agentA.app, f3CycleId],
      CASTS.cycleDetail,
    );
    assert.equal(mergedDetail.linked_worker_profile.worker_id, wRoot.workerId);
    assert.equal(mergedDetail.linked_worker_profile.has_cccd_12, true);
    assert.equal(mergedDetail.linked_worker_profile.national_id_12, f3Cccd);

    // Blank-CCCD handoff succeeds without PT409 CONTACT_ALREADY_LINKED_TO_OTHER_WORKER & normalizes crm_contacts.worker_id
    const mergedHandoff = await rpcOn(
      db,
      "crm_convert_tier1_by_cccd_v1",
      [
        actors.agentA.auth, actors.agentA.app, f3CycleId,
        null, null, null, null, null, null,
        "PROJ_QH_B", "Hồ sơ đã hợp nhất", nextIdem("f3_merged_handoff"),
      ],
      CASTS.convertTier1Cccd,
    );
    assert.equal(mergedHandoff.created_new_worker, false);
    assert.equal(mergedHandoff.worker_id, wRoot.workerId);
    assert.equal(mergedHandoff.worker_code, wRoot.workerCode);
    assert.equal(mergedHandoff.conversion.conversion_status, "WAITING_ENTRY");

    const { rows: [normContact] } = await db.query(
      "select worker_id::text from public.crm_contacts where contact_id = $1::uuid",
      [f3ContactId],
    );
    assert.equal(normContact.worker_id, wRoot.workerId, "crm_contacts.worker_id must be normalized to root worker_id");

    // PM B sees merged-worker handoff & can view root worker profile; submitting CONFIRMED entry auto-confirms
    const pmBMergedList = await rpcOn(
      db,
      "crm_list_pm_pending_handoffs_v1",
      [actors.pmBPure.auth, actors.pmBPure.app, null],
      CASTS.listPendingHandoffs,
    );
    assert.ok(pmBMergedList.items.some((i) => i.conversion_id === mergedHandoff.conversion.conversion_id && i.worker_id === wRoot.workerId));

    const mergedRootView = await rpcOn(
      db,
      "worker_identity_get_profile",
      [actors.pmBPure.auth, actors.pmBPure.app, wRoot.workerId, false],
      CASTS.getWorkerProfile,
    );
    assert.equal(mergedRootView.worker_id, wRoot.workerId);

    const mergedEntry = await createSubmittedEntryOn(db, actors.pmBPure.app, {
      projectId: "PROJ_QH_B",
      displayName: "Hoàng Văn Gốc Hợp Nhất",
      phone: f3Phone,
      cccd: f3Cccd,
      workerId: wRoot.workerId,
      firstWorkDate: todayVn,
      recruiterId: recAgentAId,
      intakeStatus: "CONFIRMED",
    });
    const { rows: [mergedConf] } = await db.query(
      "select status, entry_id::text from public.crm_conversions where conversion_id = $1::uuid",
      [mergedHandoff.conversion.conversion_id],
    );
    assert.equal(mergedConf.status, "CONFIRMED");
    assert.equal(mergedConf.entry_id, mergedEntry.entryId);
  });

  it("6. Column 4 PENDING_INTAKE, Homepage crm_pending_handoffs (0-PII BoD), Dual-Parameter Mismatch Alert & Acknowledge vs Dispute Resolution", async () => {
    // 6A. Hand off worker -> sits in Column 4 PENDING_INTAKE (next_action_due_at cleared) & surfaces on Universal Homepage for PM B (never BoD)
    const m1Phone = "0986661101";
    const m1Cccd = "079298006101";
    const leadM1 = await rpcOn(
      db,
      "crm_create_manual_lead_v1",
      [
        actors.agentA.auth, actors.agentA.app, "Hoàng Thị Dung Mẫu", m1Phone,
        "MANUAL", null, "PROJ_QH_B", parkId, provinceId,
        null, "Chờ tiếp nhận & kiểm tra lệch nguồn", 1996, "FEMALE", true, false, nextIdem("m1_lead"),
      ],
      CASTS.createManual,
    );
    const handoffM1 = await rpcOn(
      db,
      "crm_convert_tier1_by_cccd_v1",
      [
        actors.agentA.auth, actors.agentA.app, leadM1.care_cycle_id,
        m1Cccd, "Hoàng Thị Dung Mẫu", "1996-06-15", "FEMALE", m1Phone, "Bắc Ninh",
        "PROJ_QH_B", "Bàn giao từ CRM", nextIdem("m1_handoff"),
      ],
      CASTS.convertTier1Cccd,
    );
    assert.equal(handoffM1.conversion.cycle_stage, "PENDING_INTAKE");

    const pmHome = await rpcOn(
      db,
      "bi_home_get_summary_v1",
      [actors.pmBPure.auth, actors.pmBPure.app],
      CASTS.homeSummary,
    );
    assert.ok(pmHome.card_recruit_ops?.crm_pending_handoffs?.total_count >= 1);
    const homeItem = pmHome.card_recruit_ops.crm_pending_handoffs.items.find(
      (i) => i.conversion_id === handoffM1.conversion.conversion_id,
    );
    assert.ok(homeItem, "Universal Homepage card_recruit_ops must include pending CRM handoff for QLDA");
    assert.equal(homeItem.advisor_recruiter_id, recAgentAId);

    const bodHome = await rpcOn(
      db,
      "bi_home_get_summary_v1",
      [actors.bod.auth, actors.bod.app],
      CASTS.homeSummary,
    );
    assert.equal(bodHome.card_recruit_ops, null, "BoD-only summary must keep card_recruit_ops = null (0 PII)");

    // 6B. PM B submits CONFIRMED entry on same project PROJ_QH_B BUT changes recruiterId to recPmBPureId (Source Mismatch!)
    const entryM1 = await createSubmittedEntryOn(db, actors.pmBPure.app, {
      projectId: "PROJ_QH_B",
      displayName: "Hoàng Thị Dung Mẫu",
      phone: m1Phone,
      cccd: m1Cccd,
      workerId: handoffM1.worker_id,
      firstWorkDate: todayVn,
      recruiterId: recPmBPureId,
      intakeStatus: "CONFIRMED",
    });

    // Stays in Column 4 (queue_state = 'ASSIGNED', stage = 'PENDING_INTAKE') with PENDING_RECONCILE & INTAKE_MISMATCH_ALERT
    const openListBeforeAck = await rpcOn(
      db,
      "crm_list_care_cycles_v4",
      [
        actors.agentA.auth, actors.agentA.app, "OPEN", null, null, null, null, null,
        null, "Hoàng Thị Dung Mẫu", false, false, false, 1, 20,
        null, null, "ALL", "MINE", null, null, false, false, null,
      ],
      CASTS.listCyclesV4,
    );
    assert.equal(openListBeforeAck.items.length, 1);
    const cardM1 = openListBeforeAck.items[0];
    assert.equal(cardM1.stage, "PENDING_INTAKE");
    assert.equal(cardM1.intake_status.conversion_status, "PENDING_RECONCILE");
    assert.equal(cardM1.intake_status.project_mismatch, false);
    assert.equal(cardM1.intake_status.source_mismatch, true);
    assert.equal(cardM1.intake_status.has_mismatch, true);
    assert.equal(cardM1.intake_status.can_acknowledge_or_dispute, true);
    assert.equal(cardM1.intake_status.candidate_entry_id, entryM1.entryId);

    const agentNotifs = await rpcOn(
      db,
      "crm_list_notifications_v1",
      [actors.agentA.auth, actors.agentA.app, 20],
      CASTS.listNotifications,
    );
    assert.ok(
      agentNotifs.items.some(
        (n) =>
          n.kind === "INTAKE_MISMATCH_ALERT" &&
          n.care_cycle_id === leadM1.care_cycle_id &&
          n.deep_link_path === `/crm/leads?open_cycle_id=${leadM1.care_cycle_id}`,
      ),
      "CRM advisor must receive INTAKE_MISMATCH_ALERT bell notification",
    );

    // Other agent (agentB) cannot acknowledge agentA's mismatch -> PT403
    await expectRpcError(
      db,
      "crm_acknowledge_intake_mismatch_v1",
      [actors.agentB.auth, actors.agentB.app, leadM1.care_cycle_id, "Cố bấm hộ", nextIdem("m1_forbid")],
      CASTS.acknowledgeMismatch,
      "PT403",
      /CRM_FORBIDDEN/,
    );

    // Advisor acknowledges ("Đồng ý kết quả") -> confirms conversion, closes cycle (leaves Column 4!), keeps direct_entries.recruiter_id untouched
    const ackIdem = nextIdem("m1_ack");
    const ackRes = await rpcOn(
      db,
      "crm_acknowledge_intake_mismatch_v1",
      [actors.agentA.auth, actors.agentA.app, leadM1.care_cycle_id, "Đồng ý kết quả tiếp nhận", ackIdem],
      CASTS.acknowledgeMismatch,
    );
    assert.equal(ackRes.replayed, false);
    assert.equal(ackRes.conversion_status, "CONFIRMED");
    assert.equal(ackRes.cycle_queue_state, "CLOSED");
    assert.equal(ackRes.cycle_stage, "CONVERTED");
    assert.equal(ackRes.entry_id, entryM1.entryId);

    const ackReplay = await rpcOn(
      db,
      "crm_acknowledge_intake_mismatch_v1",
      [actors.agentA.auth, actors.agentA.app, leadM1.care_cycle_id, "Đồng ý kết quả tiếp nhận", ackIdem],
      CASTS.acknowledgeMismatch,
    );
    assert.equal(ackReplay.replayed, true);

    await expectRpcError(
      db,
      "crm_acknowledge_intake_mismatch_v1",
      [actors.agentA.auth, actors.agentA.app, leadM1.care_cycle_id, "Bấm lần 2", nextIdem("m1_dup")],
      CASTS.acknowledgeMismatch,
      "PT409",
      /MISMATCH_NOT_PENDING/,
    );

    const openListAfterAck = await rpcOn(
      db,
      "crm_list_care_cycles_v4",
      [
        actors.agentA.auth, actors.agentA.app, "OPEN", null, null, null, null, null,
        null, "Hoàng Thị Dung Mẫu", false, false, false, 1, 20,
        null, null, "ALL", "MINE", null, null, false, false, null,
      ],
      CASTS.listCyclesV4,
    );
    assert.equal(openListAfterAck.items.length, 0, "acknowledged cycle must leave active Column 4 OPEN list");

    const { rows: [m1EntryAfter] } = await db.query(
      "select recruiter_id::text from public.direct_entries where entry_id = $1::uuid",
      [entryM1.entryId],
    );
    assert.equal(m1EntryAfter.recruiter_id, recPmBPureId, "direct_entries.recruiter_id must remain immutable");

    // 6C. Branch B ("Khiếu nại ghi công"): Project + Source mismatch -> open dispute blocks acknowledge -> resolving dispute closes Column 4
    const m2Phone = "0986661102";
    const m2Cccd = "079298006102";
    const leadM2 = await rpcOn(
      db,
      "crm_create_manual_lead_v1",
      [
        actors.agentA.auth, actors.agentA.app, "Trần Văn Khiếu Nại Cột Bốn", m2Phone,
        "MANUAL", null, "PROJ_QH_B", parkId, provinceId,
        null, "Test khiếu nại cột 4", 1995, "MALE", true, false, nextIdem("m2_lead"),
      ],
      CASTS.createManual,
    );
    const handoffM2 = await rpcOn(
      db,
      "crm_convert_tier1_by_cccd_v1",
      [
        actors.agentA.auth, actors.agentA.app, leadM2.care_cycle_id,
        m2Cccd, "Trần Văn Khiếu Nại Cột Bốn", "1995-03-10", "MALE", m2Phone, "Bắc Ninh",
        "PROJ_QH_B", "Chỉ định vào dự án B", nextIdem("m2_handoff"),
      ],
      CASTS.convertTier1Cccd,
    );
    const entryM2 = await createSubmittedEntryOn(db, actors.pmA.app, {
      projectId: "PROJ_QH_A",
      displayName: "Trần Văn Khiếu Nại Cột Bốn",
      phone: m2Phone,
      cccd: m2Cccd,
      workerId: handoffM2.worker_id,
      firstWorkDate: todayVn,
      recruiterId: recPmAId,
      intakeStatus: "CONFIRMED",
    });

    const disputeRes = await rpcOn(
      db,
      "crm_create_attribution_dispute_v1",
      [
        actors.agentA.auth, actors.agentA.app, entryM2.entryId,
        "Ứng viên đã được tôi tư vấn và gửi sang cổng từ hôm trước",
        leadM2.care_cycle_id, nextIdem("m2_dispute"),
      ],
      CASTS.createDispute,
    );
    const disputeId = disputeRes.dispute_id;

    // While dispute is OPEN, card remains in Column 4 with open_dispute_id and blocks acknowledge with PT409 DISPUTE_OPEN_CANNOT_ACKNOWLEDGE
    const detailDuringDispute = await rpcOn(
      db,
      "crm_get_care_cycle_detail_v1",
      [actors.agentA.auth, actors.agentA.app, leadM2.care_cycle_id],
      CASTS.cycleDetail,
    );
    assert.equal(detailDuringDispute.cycle.queue_state, "ASSIGNED");
    assert.equal(detailDuringDispute.cycle.stage, "PENDING_INTAKE");
    assert.equal(detailDuringDispute.intake_status.project_mismatch, true);
    assert.equal(detailDuringDispute.intake_status.source_mismatch, true);
    assert.equal(detailDuringDispute.intake_status.open_dispute_id, disputeId);
    assert.equal(detailDuringDispute.intake_status.can_acknowledge_or_dispute, false);

    await expectRpcError(
      db,
      "crm_acknowledge_intake_mismatch_v1",
      [actors.agentA.auth, actors.agentA.app, leadM2.care_cycle_id, "Thử đồng ý khi đang khiếu nại", nextIdem("m2_ack_blocked")],
      CASTS.acknowledgeMismatch,
      "PT409",
      /DISPUTE_OPEN_CANNOT_ACKNOWLEDGE/,
    );

    // Manager resolves dispute (REJECT) -> closes pending conversion & cycle -> vanishes from Column 4 OPEN list
    await rpcOn(
      db,
      "crm_resolve_attribution_dispute_v1",
      [
        actors.manager.auth, actors.manager.app, disputeId, 1,
        "REJECT", "Ứng viên tự nộp trực tiếp tại cổng dự án A", nextIdem("m2_resolve_rej"),
      ],
      CASTS.resolveDispute,
    );

    const openListAfterDisputeResolve = await rpcOn(
      db,
      "crm_list_care_cycles_v4",
      [
        actors.agentA.auth, actors.agentA.app, "OPEN", null, null, null, null, null,
        null, "Trần Văn Khiếu Nại Cột Bốn", false, false, false, 1, 20,
        null, null, "ALL", "MINE", null, null, false, false, null,
      ],
      CASTS.listCyclesV4,
    );
    assert.equal(openListAfterDisputeResolve.items.length, 0, "resolved dispute must remove cycle from Column 4 OPEN list");
  });
});
