import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { readFile } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import pg from "pg";
import { runMigrationApply } from "./lib/migration-validation.mjs";

const { Client } = pg;

const MIGRATION_DIR = path.resolve("supabase/migrations");
const ADS_MIGRATION_NAME =
  "20261212100000_crm_oa_fb_ads_attribution_and_credit_audit_fixes.sql";

function findPgBin() {
  if (process.env.PG_BIN && existsSync(path.join(process.env.PG_BIN, "initdb.exe"))) {
    return process.env.PG_BIN;
  }
  for (const ver of ["18", "17", "16", "15"]) {
    const dir = `C:\\Program Files\\PostgreSQL\\${ver}\\bin`;
    if (existsSync(path.join(dir, "initdb.exe"))) return dir;
  }
  const pgBins = [
    path.join("C:\\Program Files\\PostgreSQL\\18\\bin", "initdb"),
    "/usr/lib/postgresql/18/bin/initdb",
    "/usr/lib/postgresql/17/bin/initdb",
    "/usr/lib/postgresql/16/bin/initdb",
    "initdb",
  ];
  for (const cand of pgBins) {
    if (cand.includes(path.sep) && existsSync(cand)) return path.dirname(cand);
  }
  return null;
}

function runBin(binPath, args, { ignoreOutput = false } = {}) {
  if (ignoreOutput) {
    const res = spawnSync(binPath, args, { stdio: "ignore" });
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

async function connect(port, roleName = "postgres", appName = "crm_oa_fb_ads_credit_test") {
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
      if (expectedCode) {
        assert.equal(
          err?.code,
          expectedCode,
          `expected ${expectedCode} from ${fn}, got ${err?.code}: ${err?.message}`,
        );
      }
      if (msgPattern) {
        assert.match(String(err?.message ?? ""), msgPattern);
      }
      return true;
    },
  );
}

let seq = 1;
function nextUuid() {
  const n = seq++;
  return `88880000-0000-4000-8000-${String(n).padStart(12, "0")}`;
}

const CASTS = {
  homeSummary: ["uuid", "uuid"],
  resolveHold: ["uuid", "uuid", "text", "text", "boolean"],
  ingestWebhook: [
    "text", "text", "text", "text", "text", "text", "text", "jsonb",
    "text", "text", "text", "text", "text", "timestamptz",
  ],
  ingestExternal: [
    "text", "text", "text", "text", "text", "text", "uuid", "uuid",
    "text", "text", "integer", "text", "text", "jsonb",
  ],
  attachPhone: ["uuid", "uuid", "uuid", "text", "boolean", "text"],
  assignCycles: [
    "uuid", "uuid", "text", "uuid[]", "uuid", "integer", "text", "text",
    "text", "text", "text", "text", "uuid", "integer", "boolean", "text",
  ],
  assignConv: ["uuid", "uuid", "text", "uuid", "uuid", "text", "text"],
  createManualLead: [
    "uuid", "uuid", "text", "text", "text", "uuid", "text", "uuid",
    "uuid", "text", "text", "integer", "text", "boolean", "boolean", "text",
  ],
  upsertAppointment: [
    "uuid", "uuid", "uuid", "uuid", "integer", "text", "text", "timestamptz",
    "text", "uuid", "text", "text", "text",
  ],
  linkTier1: ["uuid", "uuid", "uuid", "uuid", "text", "text", "text"],
  resolveReconcile: [
    "uuid", "uuid", "uuid", "integer", "text", "text", "uuid", "text",
  ],
  privilegedEdit: ["uuid", "uuid", "uuid", "integer", "jsonb", "text", "text"],
  reportingOverview: ["uuid", "uuid", "date", "date", "text"],
  reportingScopedFacts: ["uuid", "uuid", "jsonb"],
  reportingTeamDrillDown: ["uuid", "uuid", "text", "jsonb", "text", "integer"],
  exportWorkers: [
    "uuid", "uuid", "text", "text", "uuid", "text", "text",
    "text", "date", "date", "text", "text",
  ],
  createWorker: [
    "text", "text", "text", "text", "date", "text", "text", "text",
    "date", "text", "uuid", "uuid", "text", "uuid", "text",
  ],
  upsertChannel: [
    "uuid", "uuid", "uuid", "integer", "text", "text", "text", "text", "text",
    "text", "text", "timestamptz", "timestamptz", "text", "text", "boolean", "text",
  ],
};

describe(
  "PR #104 Tracks (C) Credit Audit Fixes & (D) Automatic OA/FB Ads Attribution — Real PG18",
  { timeout: 240000 },
  () => {
    let tmpDir;
    let pgData;
    let pgLog;
    let port;
    let pgCtl;
    let started = false;
    let db;
    const clients = [];

    let todayVn;
    let yesterdayVn;
    let old40dVn;
    let deptByKey = {};
    let teamId;
    let teamCode = "ADS_TEAM";
    let parkId;
    let provinceId;
    const prjA = "PRJ_ADS_A";
    const prjB = "PRJ_ADS_B";
    const ctvId = "ctv_ads_01";
    const vendorId = "vnd_ads_01";

    const ADMIN = { auth: nextUuid(), app: nextUuid(), name: "Full Admin Ads", email: "admin-ads@test.local" };
    const CRM_MGR = { auth: nextUuid(), app: nextUuid(), name: "CRM Manager NonAdmin", email: "crm-mgr@test.local" };
    const AGENT_A = { auth: nextUuid(), app: nextUuid(), name: "Nguyen Thi Recruiter A", email: "agent-a@test.local" };
    const AGENT_B = { auth: nextUuid(), app: nextUuid(), name: "Tran Van Recruiter B", email: "agent-b@test.local" };
    const QLDA_A = { auth: nextUuid(), app: nextUuid(), name: "Le Thi PM A", email: "qlda-a@test.local" };
    const VND_REC = { auth: nextUuid(), app: nextUuid(), name: "Vendor Recruiter Ads", email: "vnd-rec@test.local" };

    let recAgentAId;
    let recAgentBId;
    let recVendorId;

    async function seedUser(spec) {
      await db.query("insert into auth.users (id, email) values ($1::uuid, $2)", [spec.auth, spec.email]);
      await db.query(
        `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
         values ($1::uuid, $2::uuid, $3, true, true, 1)`,
        [spec.app, spec.auth, spec.name],
      );
      const personId = nextUuid();
      await db.query(
        `insert into public.organization_persons (
           person_id, employee_code, full_name, joined_on, status, version
         ) values ($1::uuid, $2, $3, '2025-01-01'::date, 'ACTIVE', 1)`,
        [personId, `HR-${spec.app.slice(-6)}`, spec.name],
      );
      await db.query(
        `insert into public.organization_account_person_links (
           app_user_id, person_id, started_at, source_kind, reason
         ) values ($1::uuid, $2::uuid, now(), 'ADMIN_MUTATION', 'ads credit test seed')`,
        [spec.app, personId],
      );
      const deptId = deptByKey.RECRUITMENT ?? deptByKey.MARKETING;
      if (deptId) {
        await db.query(
          `insert into public.organization_person_department_memberships (person_id, department_id, started_at, reason)
           values ($1::uuid, $2::uuid, '2026-01-01T00:00:00Z', 'ads credit test dept')`,
          [personId, deptId],
        );
      }
    }

    async function grantCustomGroup(appUserId, code, caps, moduleRoles, isSystemAdmin = false) {
      const gid = nextUuid();
      const deptId = deptByKey.RECRUITMENT ?? deptByKey.MARKETING ?? Object.values(deptByKey)[0];
      await db.query(
        `insert into public.authz_user_groups (group_id, code, name, description, department_id, is_system_admin, active)
         values ($1::uuid, $2, $2, $2, $3::uuid, $4, true)
         on conflict (code) do update set active = true`,
        [gid, code, isSystemAdmin ? null : deptId, isSystemAdmin],
      );
      const { rows: [gRow] } = await db.query(
        "select group_id from public.authz_user_groups where code = $1",
        [code],
      );
      for (const cap of caps) {
        await db.query(
          `insert into public.authz_user_group_capabilities (group_id, capability, reason)
           values ($1::uuid, $2, 'ads credit test') on conflict do nothing`,
          [gRow.group_id, cap],
        );
      }
      for (const [mod, role] of moduleRoles) {
        await db.query(
          `insert into public.authz_user_group_module_roles (group_id, module_code, role_code, reason)
           values ($1::uuid, $2, $3, 'ads credit test') on conflict do nothing`,
          [gRow.group_id, mod, role],
        );
      }
      await db.query(
        `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason)
         values ($1::uuid, $2::uuid, 'ADMIN_ASSIGNMENT', 'ads credit test')
         on conflict do nothing`,
        [gRow.group_id, appUserId],
      );
    }

    async function createRecruiterFor(spec, { provider = "hrp", vndId = null } = {}) {
      const recId = nextUuid();
      await db.query(
        "insert into public.recruiters (recruiter_id, display_name, active, version) values ($1::uuid, $2, true, 1)",
        [recId, spec.name],
      );
      await db.query(
        "insert into public.recruiter_provider_memberships (recruiter_id, provider_type, vendor_id, valid_from, is_current) values ($1::uuid, $2, $3, '2020-01-01', true)",
        [recId, provider, vndId],
      );
      if (provider === "hrp") {
        await db.query(
          "insert into public.recruiter_team_memberships (recruiter_id, team_id, valid_from, is_current) values ($1::uuid, $2::uuid, '2020-01-01', true)",
          [recId, teamId],
        );
      }
      await db.query(
        "insert into public.direct_entry_app_user_recruiter_links (app_user_id, recruiter_id, verified, valid_from, is_current) values ($1::uuid, $2::uuid, true, '2020-01-01', true)",
        [spec.app, recId],
      );
      return recId;
    }

    async function createWorkerProfile({ displayName, phone = null, cccd }) {
      const res = await rpcOn(
        db,
        "worker_identity_create_profile_guarded",
        [
          "VERIFIED", displayName, cccd, cccd ? "CCCD_12" : null,
          "1996-05-15", "MALE", phone, "Bắc Ninh",
          null, null, null, ADMIN.app, "INTAKE_CREATE", null, null,
        ],
        CASTS.createWorker,
      );
      return { workerId: res.worker_id, workerCode: res.worker_code, cccd };
    }

    async function createEntry({
      creatorAppId = ADMIN.app,
      projectId = prjA,
      displayName,
      phone = null,
      cccd = null,
      workerId = null,
      firstWorkDate = todayVn,
      recruiterId = recAgentAId,
      providerType = "hrp",
      vendorIdParam = null,
      collaboratorIdParam = null,
      intakeStatus = "CONFIRMED",
      assignmentKind = "STANDARD",
      loanHomeEntryId = null,
      countsForKpi = true,
      loanRejectedAt = null,
      transferActivationPending = false,
      statusEvents = [],
      disableOffboardingTrigger = false,
    }) {
      const candId = nextUuid();
      const subId = nextUuid();
      const entryId = nextUuid();
      const empCode = `hrp-2026-${String(950000 + seq++).padStart(6, "0")}`;
      const details = {
        display_name: displayName,
        date_of_birth: { state: "unknown" },
        national_id: cccd ? { state: "provided", value: cccd } : { state: "unknown" },
        address: { state: "unknown" },
        phone: phone ? { state: "provided", value: phone } : { state: "unknown" },
      };

      const entryTeamId = providerType === "vendor"
        ? (await db.query("select public.direct_entry_system_vendor_team_id() as id")).rows[0].id
        : teamId;

      await db.query("begin");
      try {
        await db.query("insert into public.direct_entry_candidates (candidate_id) values ($1::uuid)", [candId]);
        await db.query(
          "insert into public.direct_entry_submissions (submission_id, created_by_user_id, state) values ($1::uuid, $2::uuid, 'DRAFT')",
          [subId, creatorAppId],
        );
        await db.query(
          `insert into public.direct_entries (
             entry_id, submission_id, candidate_id, created_by_user_id, project_id,
             first_work_date, employee_code, worker_details, recruiter_id, team_id,
             provider_type, vendor_id, collaborator_id, labor_type, worker_id,
             intake_confirmation_status, intake_confirmed_at,
             assignment_kind, loan_home_entry_id, counts_for_recruitment_kpi, loan_rejected_at, transfer_activation_pending
           ) values (
             $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5,
             $6::date, $7, $8::jsonb, $9::uuid, $10::uuid,
             $11, $12, $13, 'TEMPORARY', $14::uuid,
             $15, case when $15 = 'CONFIRMED' then ($6::date + time '09:00:00') at time zone 'Asia/Ho_Chi_Minh' else null end,
             $16, $17::uuid, $18, $19::timestamptz, $20
           )`,
          [
            entryId, subId, candId, creatorAppId, projectId,
            firstWorkDate, empCode, JSON.stringify(details), recruiterId, entryTeamId,
            providerType, vendorIdParam, collaboratorIdParam, workerId, intakeStatus,
            assignmentKind, loanHomeEntryId, countsForKpi, loanRejectedAt, transferActivationPending,
          ],
        );
        await db.query(
          "update public.direct_entry_submissions set state = 'SUBMITTED', submitted_at = now(), version = version + 1 where submission_id = $1::uuid",
          [subId],
        );

        if (disableOffboardingTrigger && statusEvents.some((e) => e.status === "OFF")) {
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
              [reasonId, creatorAppId, ev.reason ?? "Ads credit test status"],
            );
            await db.query(
              `insert into public.direct_entry_employment_status_events (
                 entry_id, status, effective_date, leave_date, leave_reason_text,
                 supersedes_event_id, version, actor_user_id, reason_id
               ) values ($1::uuid, $2, $3::date, $4::date, $5, $6::uuid, $7, $8::uuid, $9::uuid)`,
              [
                entryId,
                ev.status,
                ev.effectiveDate,
                ev.status === "OFF" ? (ev.leaveDate ?? ev.effectiveDate) : null,
                ev.status === "OFF" ? (ev.leaveReason ?? "Nghỉ việc") : null,
                ev.supersedesEventId ?? null,
                evVer++,
                creatorAppId,
                reasonId,
              ],
            );
          }
        } finally {
          if (disableOffboardingTrigger && statusEvents.some((e) => e.status === "OFF")) {
            await db.query(
              "alter table public.direct_entry_employment_status_events enable trigger crm_direct_entry_employment_status_offboarding_trg",
            );
          }
        }

        await db.query("commit");
        return { entryId, subId, empCode };
      } catch (err) {
        await db.query("rollback").catch(() => {});
        throw err;
      }
    }

    before(async () => {
      const binDir = findPgBin();
      assert.ok(binDir, "PostgreSQL 15-18 binaries required");

      tmpDir = mkdtempSync(path.join(os.tmpdir(), "crm-oa-fb-ads-credit-"));
      pgData = path.join(tmpDir, "pgdata");
      pgLog = path.join(tmpDir, "pg.log");
      port = await freePort();
      pgCtl = path.join(binDir, process.platform === "win32" ? "pg_ctl.exe" : "pg_ctl");
      const initdb = path.join(binDir, process.platform === "win32" ? "initdb.exe" : "initdb");

      runBin(
        initdb,
        ["-D", pgData, "-U", "postgres", "-A", "trust", "--encoding=UTF8", "--locale=C"],
        { ignoreOutput: true },
      );
      runBin(
        pgCtl,
        [
          "-D", pgData, "-l", pgLog,
          "-o", `-F -p ${port} ${process.platform === "win32" ? "" : `-k "${tmpDir}" `}-c listen_addresses=127.0.0.1`,
          "start",
        ],
        { ignoreOutput: true },
      );
      started = true;

      db = await connect(port, "postgres", "crm_oa_fb_ads_credit_setup");
      clients.push(db);
      await db.query("create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;");
      await db.query(
        "create schema if not exists auth;" +
        " create table if not exists auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}'::jsonb);" +
        " create table if not exists auth.sessions (id uuid primary key, user_id uuid not null, created_at timestamptz not null default now(), not_after timestamptz);",
      );

      const migSql = await readFile(path.join(MIGRATION_DIR, ADS_MIGRATION_NAME), "utf8");
      assert.equal(migSql.includes("\r"), false, "migration #337 must use strict LF");
      assert.equal(migSql.startsWith("\uFEFF"), false, "migration #337 must have no UTF-8 BOM");
      assert.equal(migSql.replace(/--[^\n]*/g, "").includes("@"), false, "migration #337 must contain zero literal '@'");
      assert.equal(/\bsavepoint\b/i.test(migSql), false, "migration #337 must contain zero SAVEPOINT");
      assert.equal(/\balter\s+default\s+privileges\b/i.test(migSql), false, "migration #337 must contain zero ALTER DEFAULT PRIVILEGES");
      assert.equal(/\bdrop\b[^;]*\bcascade\b/i.test(migSql), false, "migration #337 must contain zero DROP CASCADE");

      const dbUrl = `postgres://postgres@127.0.0.1:${port}/postgres`;
      const applyRes = await runMigrationApply({
        directory: MIGRATION_DIR,
        loadConfig: async () => ({ databaseUrl: dbUrl, projectRef: "ads337", usesPooler: false }),
        createClient: (url) => new Client({ connectionString: url }),
        log: () => {},
        errorLog: (m) => console.error(m),
      });
      assert.ok(applyRes.appliedCount >= 1, `expected migrations applied, got ${applyRes.appliedCount}`);

      const { rows: [dates] } = await db.query(
        `select public.direct_entry_authorization_date()::text as today,
                (public.direct_entry_authorization_date() - 1)::text as yesterday,
                (public.direct_entry_authorization_date() - 40)::text as old40`,
      );
      todayVn = dates.today;
      yesterdayVn = dates.yesterday;
      old40dVn = dates.old40;

      const { rows: deptRows } = await db.query(
        "select department_id::text, system_key from public.organization_departments where system_key is not null",
      );
      for (const d of deptRows) deptByKey[d.system_key] = d.department_id;

      teamId = nextUuid();
      await db.query(
        `insert into public.teams (team_id, department_id, code, display_name, active, version)
         values ($1::uuid, $2::uuid, $3, 'Nhóm Tuyển Dụng Ads', true, 1)`,
        [teamId, deptByKey.RECRUITMENT, teamCode],
      );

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
          "insert into public.administrative_provinces (province_id, province_code, display_name) values ($1::uuid, 'BN_ADS', 'Bắc Ninh')",
          [provinceId],
        );
        await db.query(
          "insert into public.industrial_parks (industrial_park_id, industrial_park_code, province_id, display_name, active) values ($1::uuid, 'KCN_QV', $2::uuid, 'KCN Quế Võ', true)",
          [parkId, provinceId],
        );
      }

      await db.query(
        `insert into public.direct_entry_projects (project_id, display_name, active)
         values ($1, 'Dự án Ads Alpha', true), ($2, 'Dự án Ads Beta', true)`,
        [prjA, prjB],
      );

      await db.query(
        `insert into public.collaborators (collaborator_id, display_name, active)
         values ($1, 'CTV Tuyển Dụng Ads 01', true) on conflict do nothing`,
        [ctvId],
      );
      await db.query(
        `insert into public.vendors (vendor_id, display_name, active)
         values ($1, 'Vendor Tuyển Dụng Ads 01', true) on conflict do nothing`,
        [vendorId],
      );

      for (const u of [ADMIN, CRM_MGR, AGENT_A, AGENT_B, QLDA_A, VND_REC]) {
        await seedUser(u);
      }

      await db.query(
        `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason)
         select g.group_id, $1::uuid, 'ADMIN_ASSIGNMENT', 'ads credit test admin'
           from public.authz_user_groups g where g.code = 'SYSTEM_ADMIN'`,
        [ADMIN.app],
      );
      await grantCustomGroup(CRM_MGR.app, "TEST_CRM_MGR", [], [["crm", "CRM_MANAGER"]]);
      await grantCustomGroup(AGENT_A.app, "TEST_AGENT_A", ["entry_own", "submission_create"], [["crm", "CRM_AGENT"]]);
      await grantCustomGroup(AGENT_B.app, "TEST_AGENT_B", ["entry_own", "submission_create"], [["crm", "CRM_AGENT"]]);
      await grantCustomGroup(QLDA_A.app, "TEST_QLDA", ["entry_own", "submission_create"], []);
      await grantCustomGroup(VND_REC.app, "TEST_VND_REC", ["entry_own", "submission_create"], []);

      recAgentAId = await createRecruiterFor(AGENT_A);
      recAgentBId = await createRecruiterFor(AGENT_B);
      recVendorId = await createRecruiterFor(VND_REC, { provider: "vendor", vndId: vendorId });
      const recQldaAId = await createRecruiterFor(QLDA_A);

      await db.query(
        `insert into public.direct_entry_project_manager_assignments (project_id, manager_recruiter_id, valid_from, is_current)
         values ($1, $2::uuid, '2020-01-01', true), ($3, $2::uuid, '2020-01-01', true)`,
        [prjA, recQldaAId, prjB],
      );

      await rpcOn(
        db,
        "crm_upsert_channel_account_v1",
        [
          ADMIN.auth, ADMIN.app, null, null, "ZALO_OA", "zalo_oa_ads_01",
          "Zalo OA Tuyển Dụng", "zapp1", null, null, null, null, null, null, null, true,
          `ch_zalo_${nextUuid()}`,
        ],
        CASTS.upsertChannel,
      );
      await rpcOn(
        db,
        "crm_upsert_channel_account_v1",
        [
          ADMIN.auth, ADMIN.app, null, null, "FACEBOOK_PAGE", "fb_page_ads_01",
          "Fanpage Tuyển Dụng", "fbapp1", null, null, null, null, null, null, null, true,
          `ch_fb_${nextUuid()}`,
        ],
        CASTS.upsertChannel,
      );
    });

    after(async () => {
      for (const c of clients) {
        await c.end().catch(() => {});
      }
      if (started && pgCtl && pgData) {
        try {
          runBin(pgCtl, ["-D", pgData, "stop", "-m", "fast"], { ignoreOutput: true });
        } catch {
          // ignore
        }
      }
      if (tmpDir) {
        rmSync(tmpDir, { recursive: true, force: true });
      }
    });

    test("1. Strict Zero-Bloat schema, zero retired RPCs, and 0-grant internal helpers", async () => {
      const { rows: removedRpcs } = await db.query(
        `select p.proname
           from pg_proc p
           join pg_namespace n on n.oid = p.pronamespace
          where n.nspname = 'public'
            and p.proname in (
              'crm_set_care_cycle_ads_source_v1',
              'crm_set_campaign_ads_flag_v1',
              'crm_override_entry_ads_source_v1'
            )`,
      );
      assert.equal(removedRpcs.length, 0, "Zero manual Ads RPCs allowed");

      const { rows: extraCols } = await db.query(
        `select table_name, column_name
           from information_schema.columns
          where table_schema = 'public'
            and (
              (table_name = 'crm_campaigns' and column_name = 'is_ads_campaign')
              or (table_name = 'crm_conversations' and column_name in ('referral_is_ads', 'referral_ads_channel', 'referral_meta'))
              or (table_name = 'crm_lead_sources' and column_name in ('is_ads_lead', 'ads_source_channel', 'ads_mark_origin', 'ads_external_ref', 'ads_marked_by_app_user_id', 'ads_marked_at'))
              or (table_name = 'crm_care_cycles' and column_name in ('is_ads_lead', 'ads_source_channel', 'ads_mark_origin', 'ads_external_ref', 'ads_marked_by_app_user_id', 'ads_marked_at'))
            )`,
      );
      assert.equal(extraCols.length, 0, `Zero bloat columns allowed, found: ${JSON.stringify(extraCols)}`);

      const { rows: cycleAcq } = await db.query(
        `select column_name from information_schema.columns
          where table_schema = 'public' and table_name = 'crm_care_cycles' and column_name = 'acquisition_source_channel'`,
      );
      assert.equal(cycleAcq.length, 1);

      const { rows: entryCols } = await db.query(
        `select column_name from information_schema.columns
          where table_schema = 'public' and table_name = 'direct_entries'
            and column_name in ('is_ads_lead', 'ads_source_channel', 'source_crm_conversion_id', 'source_crm_care_cycle_id')
          order by column_name`,
      );
      assert.deepEqual(entryCols.map((r) => r.column_name), [
        "ads_source_channel",
        "is_ads_lead",
        "source_crm_care_cycle_id",
        "source_crm_conversion_id",
      ]);

      const { rows: internalAcls } = await db.query(
        `select p.oid::regprocedure::text as sig,
                has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
           from pg_proc p
           join pg_namespace n on n.oid = p.pronamespace
          where n.nspname = 'public'
            and p.proname in (
              'crm__internal_resolve_cycle_acquisition_channel',
              'crm__internal_ingest_lead',
              'crm__internal_trg_employment_status_offboarding',
              'crm__internal_trg_conversion_ads_sync',
              'crm__internal_sync_entry_recruiter_on_approval',
              'direct_entry_entry_version_guard',
              'direct_entry_reporting__internal_scoped_facts_entries'
            )`,
      );
      assert.equal(internalAcls.length, 7);
      for (const r of internalAcls) {
        assert.equal(r.pub_exec, false, `${r.sig} PUBLIC execute must be false`);
        assert.equal(r.anon_exec, false, `${r.sig} anon execute must be false`);
        assert.equal(r.auth_exec, false, `${r.sig} authenticated execute must be false`);
        assert.equal(r.svc_exec, false, `${r.sig} service_role execute must be false`);
      }
    });

    test("2. All 4 OA/FB ingress paths auto-set crm_care_cycles.acquisition_source_channel", async () => {
      // Path 1: Zalo OA webhook
      const whZalo = await rpcOn(
        db,
        "crm_ingest_webhook_event_v1",
        [
          "ZALO_OA", "zalo_oa_ads_01", "z_user_path1", "INBOUND_CUSTOMER",
          "TEXT", `zmsg_${nextUuid()}`, "Em muốn xin việc 0982000101", {},
          "Khách Zalo P1", null, null, null, null, null,
        ],
        CASTS.ingestWebhook,
      );
      assert.ok(whZalo.care_cycle_id);
      const { rows: [cZalo] } = await db.query(
        "select acquisition_source_channel, latest_source_channel from public.crm_care_cycles where care_cycle_id = $1::uuid",
        [whZalo.care_cycle_id],
      );
      assert.equal(cZalo.acquisition_source_channel, "ZALO_OA");
      assert.equal(cZalo.latest_source_channel, "ZALO_OA");

      // Path 2: Facebook Page webhook
      const whFb = await rpcOn(
        db,
        "crm_ingest_webhook_event_v1",
        [
          "FACEBOOK_PAGE", "fb_page_ads_01", "fb_user_path2", "INBOUND_CUSTOMER",
          "TEXT", `fmsg_${nextUuid()}`, "Chị ơi em apply 0982000102", {},
          "Khách FB P2", null, null, null, null, null,
        ],
        CASTS.ingestWebhook,
      );
      assert.ok(whFb.care_cycle_id);
      const { rows: [cFb] } = await db.query(
        "select acquisition_source_channel from public.crm_care_cycles where care_cycle_id = $1::uuid",
        [whFb.care_cycle_id],
      );
      assert.equal(cFb.acquisition_source_channel, "FACEBOOK");

      // Path 3: n8n external lead (FACEBOOK)
      const extKey = `n8n_ext_${nextUuid()}`;
      const extFb = await rpcOn(
        db,
        "crm_ingest_external_lead_v1",
        [
          extKey, "FACEBOOK", "Nguyễn Văn N8N", "0982000103",
          null, prjA, parkId, provinceId, null, null, 1998, "MALE", "ext_ref_103", {},
        ],
        CASTS.ingestExternal,
      );
      const { rows: [cExt] } = await db.query(
        "select acquisition_source_channel from public.crm_care_cycles where care_cycle_id = $1::uuid",
        [extFb.care_cycle_id],
      );
      assert.equal(cExt.acquisition_source_channel, "FACEBOOK");

      // Path 4a: Phone-less FB conversation -> crm_assign_or_claim_conversation_v1 -> crm_attach_phone_to_social_contact_v1
      const whSocialOnly = await rpcOn(
        db,
        "crm_ingest_webhook_event_v1",
        [
          "FACEBOOK_PAGE", "fb_page_ads_01", "fb_phoneless_p4", "INBOUND_CUSTOMER",
          "TEXT", `fmsg_${nextUuid()}`, "Cho em hỏi lương ạ", {},
          "Khách FB Chưa SĐT", null, null, null, null, null,
        ],
        CASTS.ingestWebhook,
      );
      assert.equal(whSocialOnly.care_cycle_id, null);

      const claimed = await rpcOn(
        db,
        "crm_assign_or_claim_conversation_v1",
        [CRM_MGR.auth, CRM_MGR.app, "ASSIGN", whSocialOnly.conversation_id, AGENT_A.app, "Giao tư vấn", `asg_${nextUuid()}`],
        CASTS.assignConv,
      );
      assert.ok(claimed.care_cycle_id);
      const { rows: [cClaimed] } = await db.query(
        "select acquisition_source_channel from public.crm_care_cycles where care_cycle_id = $1::uuid",
        [claimed.care_cycle_id],
      );
      assert.equal(cClaimed.acquisition_source_channel, "FACEBOOK");

      // Path 4b: Phone-less Zalo conversation -> attach phone -> opens QUEUED cycle with ZALO_OA
      const whZaloNoPhone = await rpcOn(
        db,
        "crm_ingest_webhook_event_v1",
        [
          "ZALO_OA", "zalo_oa_ads_01", "z_phoneless_p4b", "INBOUND_CUSTOMER",
          "TEXT", `zmsg_${nextUuid()}`, "Xin chào", {},
          "Khách Zalo Chưa SĐT", null, null, null, null, null,
        ],
        CASTS.ingestWebhook,
      );
      const attached = await rpcOn(
        db,
        "crm_attach_phone_to_social_contact_v1",
        [CRM_MGR.auth, CRM_MGR.app, whZaloNoPhone.conversation_id, "0982000104", false, `att_${nextUuid()}`],
        CASTS.attachPhone,
      );
      const { rows: [cAttached] } = await db.query(
        "select acquisition_source_channel from public.crm_care_cycles where care_cycle_id = $1::uuid",
        [attached.care_cycle_id],
      );
      assert.equal(cAttached.acquisition_source_channel, "ZALO_OA");

      // Path 4c: Manual lead with ZALO_OA channel
      const manZalo = await rpcOn(
        db,
        "crm_create_manual_lead_v1",
        [
          AGENT_A.auth, AGENT_A.app, "Trần Thị Manual Zalo", "0982000105",
          "ZALO_OA", null, prjA, parkId, provinceId, null, null, 1999, "FEMALE",
          true, false, `manz_${nextUuid()}`,
        ],
        CASTS.createManualLead,
      );
      const { rows: [cManZalo] } = await db.query(
        "select acquisition_source_channel from public.crm_care_cycles where care_cycle_id = $1::uuid",
        [manZalo.care_cycle_id],
      );
      assert.equal(cManZalo.acquisition_source_channel, "ZALO_OA");
    });

    test("3. Tu tuyen protection keeps MANUAL on protected ASSIGNED cycle; QUEUED & expired ASSIGNED promote to OA/FB", async () => {
      // 3A. Active ASSIGNED MANUAL cycle within protection window receives Zalo OA inbound -> stays MANUAL
      const manProtected = await rpcOn(
        db,
        "crm_create_manual_lead_v1",
        [
          AGENT_A.auth, AGENT_A.app, "Lê Văn Tự Tuyển Bảo Vệ", "0983000101",
          "MANUAL", null, prjA, parkId, provinceId, null, null, 1995, "MALE",
          true, false, `man_prot_${nextUuid()}`,
        ],
        CASTS.createManualLead,
      );
      const whTouchProtected = await rpcOn(
        db,
        "crm_ingest_webhook_event_v1",
        [
          "ZALO_OA", "zalo_oa_ads_01", "z_prot_101", "INBOUND_CUSTOMER",
          "TEXT", `zmsg_${nextUuid()}`, "Số em 0983000101 ạ", {},
          "Lê Văn Tự Tuyển Bảo Vệ", null, "0983000101", null, null, null,
        ],
        CASTS.ingestWebhook,
      );
      assert.equal(whTouchProtected.care_cycle_id, manProtected.care_cycle_id);
      const { rows: [cProt] } = await db.query(
        "select acquisition_source_channel, latest_source_channel, has_new_inbound_touch from public.crm_care_cycles where care_cycle_id = $1::uuid",
        [manProtected.care_cycle_id],
      );
      assert.equal(cProt.acquisition_source_channel, "MANUAL", "Active protected Tu tuyen cycle must keep MANUAL");
      assert.equal(cProt.latest_source_channel, "ZALO_OA");
      assert.equal(cProt.has_new_inbound_touch, true);

      // 3B. QUEUED MANUAL cycle receives FB webhook -> updates acquisition_source_channel to FACEBOOK
      const manQueued = await rpcOn(
        db,
        "crm_create_manual_lead_v1",
        [
          CRM_MGR.auth, CRM_MGR.app, "Phạm Thị Queued", "0983000102",
          "MANUAL", null, prjA, parkId, provinceId, null, null, 1997, "FEMALE",
          false, false, `man_q_${nextUuid()}`,
        ],
        CASTS.createManualLead,
      );
      const whTouchQueued = await rpcOn(
        db,
        "crm_ingest_webhook_event_v1",
        [
          "FACEBOOK_PAGE", "fb_page_ads_01", "fb_queued_102", "INBOUND_CUSTOMER",
          "TEXT", `fmsg_${nextUuid()}`, "Em ở đây 0983000102", {},
          "Phạm Thị Queued", null, null, null, null, null,
        ],
        CASTS.ingestWebhook,
      );
      assert.equal(whTouchQueued.care_cycle_id, manQueued.care_cycle_id);
      const { rows: [cQueued] } = await db.query(
        "select acquisition_source_channel from public.crm_care_cycles where care_cycle_id = $1::uuid",
        [manQueued.care_cycle_id],
      );
      assert.equal(cQueued.acquisition_source_channel, "FACEBOOK");

      // 3C. Expired ASSIGNED MANUAL cycle -> attach phone from social chat -> promotes to ZALO_OA
      const manExpired = await rpcOn(
        db,
        "crm_create_manual_lead_v1",
        [
          AGENT_A.auth, AGENT_A.app, "Hoàng Văn Hết Hạn", "0983000103",
          "MANUAL", null, prjA, parkId, provinceId, null, null, 1994, "MALE",
          true, false, `man_exp_${nextUuid()}`,
        ],
        CASTS.createManualLead,
      );
      // Force protection expiry far into the past
      await db.query(
        `update public.crm_care_cycles
            set assigned_at = now() - interval '60 days',
                last_attempt_at = null,
                last_meaningful_touch_at = null
          where care_cycle_id = $1::uuid`,
        [manExpired.care_cycle_id],
      );
      const whZaloSocial = await rpcOn(
        db,
        "crm_ingest_webhook_event_v1",
        [
          "ZALO_OA", "zalo_oa_ads_01", "z_exp_103", "INBOUND_CUSTOMER",
          "TEXT", `zmsg_${nextUuid()}`, "Em hỏi việc", {},
          "Hoàng Văn Hết Hạn", null, null, null, null, null,
        ],
        CASTS.ingestWebhook,
      );
      await rpcOn(
        db,
        "crm_assign_or_claim_conversation_v1",
        [CRM_MGR.auth, CRM_MGR.app, "ASSIGN", whZaloSocial.conversation_id, AGENT_B.app, "Giao Agent B", `asg_exp_${nextUuid()}`],
        CASTS.assignConv,
      );
      const mergedExpired = await rpcOn(
        db,
        "crm_attach_phone_to_social_contact_v1",
        [CRM_MGR.auth, CRM_MGR.app, whZaloSocial.conversation_id, "0983000103", false, `att_exp_${nextUuid()}`],
        CASTS.attachPhone,
      );
      assert.equal(mergedExpired.care_cycle_id, manExpired.care_cycle_id);
      const { rows: [cExpired] } = await db.query(
        "select acquisition_source_channel, assigned_app_user_id from public.crm_care_cycles where care_cycle_id = $1::uuid",
        [manExpired.care_cycle_id],
      );
      assert.equal(cExpired.acquisition_source_channel, "ZALO_OA");
      assert.equal(cExpired.assigned_app_user_id, AGENT_B.app);
    });

    test("4. Conversion confirm & unconfirm trigger sync + approval sync clearing collaborator_id on OA/FB only", async () => {
      // 4A. Zalo OA cycle -> Tier 1 worker conversion -> Entry confirmed -> auto-syncs without bumping entry version
      const wAds = await createWorkerProfile({ displayName: "Đỗ Thị Ads Sync", phone: "0984000101", cccd: "001299000401" });
      const whZalo = await rpcOn(
        db,
        "crm_ingest_webhook_event_v1",
        [
          "ZALO_OA", "zalo_oa_ads_01", "z_conv_401", "INBOUND_CUSTOMER",
          "TEXT", `zmsg_${nextUuid()}`, "SĐT em 0984000101", {},
          "Đỗ Thị Ads Sync", null, null, null, null, null,
        ],
        CASTS.ingestWebhook,
      );
      await rpcOn(
        db,
        "crm_assign_or_claim_cycles_v3",
        [
          CRM_MGR.auth, CRM_MGR.app, "ASSIGN", [whZalo.care_cycle_id], AGENT_A.app,
          null, "Assign cycle", `cyc_asg_${nextUuid()}`, "ALL", null, null, null, null, null, true, null,
        ],
        CASTS.assignCycles,
      );
      await rpcOn(
        db,
        "crm_link_tier1_worker_conversion_v1",
        [AGENT_A.auth, AGENT_A.app, whZalo.care_cycle_id, wAds.workerId, prjA, "Chốt Zalo Ads", `t1_${nextUuid()}`],
        CASTS.linkTier1,
      );

      const eAds = await createEntry({
        creatorAppId: AGENT_A.app,
        projectId: prjA,
        displayName: "Đỗ Thị Ads Sync",
        phone: "0984000101",
        cccd: wAds.cccd,
        workerId: wAds.workerId,
        recruiterId: recAgentAId,
      });

      const { rows: [eAfterConf] } = await db.query(
        `select version, is_ads_lead, ads_source_channel, source_crm_conversion_id, source_crm_care_cycle_id
           from public.direct_entries where entry_id = $1::uuid`,
        [eAds.entryId],
      );
      assert.equal(eAfterConf.version, 1, "Conversion sync must NOT bump entry.version");
      assert.equal(eAfterConf.is_ads_lead, true);
      assert.equal(eAfterConf.ads_source_channel, "ZALO_OA");
      assert.equal(eAfterConf.source_crm_care_cycle_id, whZalo.care_cycle_id);
      assert.ok(eAfterConf.source_crm_conversion_id);

      // Unconfirm: simulate conversion leaving CONFIRMED (e.g. manager rejects/reopens via status transition)
      await db.query(
        `update public.crm_conversions
            set status = 'REJECTED', entry_id = null, confirmed_at = null, version = version + 1
          where conversion_id = $1::uuid`,
        [eAfterConf.source_crm_conversion_id],
      );
      const { rows: [eAfterUnconf] } = await db.query(
        `select is_ads_lead, ads_source_channel, source_crm_conversion_id, source_crm_care_cycle_id
           from public.direct_entries where entry_id = $1::uuid`,
        [eAds.entryId],
      );
      assert.deepEqual(eAfterUnconf, {
        is_ads_lead: false,
        ads_source_channel: null,
        source_crm_conversion_id: null,
        source_crm_care_cycle_id: null,
      });

      // 4B. Approval sync: Entry under AGENT_A + CTV, matched to AGENT_A's FACEBOOK cycle on different project -> PENDING_RECONCILE -> LINK_CRM
      // Even though recruiter_id already matches AGENT_A, OA/FB approval MUST clear collaborator_id and record changed_fields!
      const whFbCtv = await rpcOn(
        db,
        "crm_ingest_webhook_event_v1",
        [
          "FACEBOOK_PAGE", "fb_page_ads_01", "fb_ctv_402", "INBOUND_CUSTOMER",
          "TEXT", `fmsg_${nextUuid()}`, "Em 0984000102", {},
          "Ngô Văn CTV OA", null, null, null, null, null,
        ],
        CASTS.ingestWebhook,
      );
      await rpcOn(
        db,
        "crm_assign_or_claim_cycles_v3",
        [
          CRM_MGR.auth, CRM_MGR.app, "ASSIGN", [whFbCtv.care_cycle_id], AGENT_A.app,
          null, "Assign FB cycle", `cyc_fb_${nextUuid()}`, "ALL", null, null, null, null, null, true, null,
        ],
        CASTS.assignCycles,
      );
      const apptFb = await rpcOn(
        db,
        "crm_upsert_appointment_v1",
        [
          AGENT_A.auth, AGENT_A.app, whFbCtv.care_cycle_id, null, null,
          "INTERVIEW", "SCHEDULED", new Date(Date.now() + 86400000).toISOString(),
          prjB, parkId, "0984000102", "Hẹn prjB", `appt_fb_${nextUuid()}`,
        ],
        CASTS.upsertAppointment,
      );
      assert.equal(apptFb.conversion_id, null, "Step-3 INTERVIEW must not create conversion");

      const wCtvFb = await createWorkerProfile({ displayName: "Ngô Văn CTV OA", phone: "0984000102", cccd: "001299000402" });
      await rpcOn(
        db,
        "crm_link_tier1_worker_conversion_v1",
        [AGENT_A.auth, AGENT_A.app, whFbCtv.care_cycle_id, wCtvFb.workerId, prjB, "Bàn giao Step 4 vào prjB", `t1_fb_${nextUuid()}`],
        CASTS.linkTier1,
      );
      const eCtvFb = await createEntry({
        creatorAppId: AGENT_A.app,
        projectId: prjA, // mismatch vs prjB -> PENDING_RECONCILE
        displayName: "Ngô Văn CTV OA",
        phone: "0984000102",
        cccd: wCtvFb.cccd,
        workerId: wCtvFb.workerId,
        recruiterId: recAgentAId,
        collaboratorIdParam: ctvId,
      });

      const { rows: [pendConvFb] } = await db.query(
        "select conversion_id, version, status from public.crm_conversions where care_cycle_id = $1::uuid",
        [whFbCtv.care_cycle_id],
      );
      assert.equal(pendConvFb.status, "PENDING_RECONCILE");

      await rpcOn(
        db,
        "crm_resolve_reconcile_conversion_v1",
        [
          CRM_MGR.auth, CRM_MGR.app, pendConvFb.conversion_id, pendConvFb.version,
          "APPROVE", "Duyệt ghi công Facebook Ads", eCtvFb.entryId, `rec_fb_${nextUuid()}`,
        ],
        CASTS.resolveReconcile,
      );

      const { rows: [eCtvFbAfter] } = await db.query(
        `select recruiter_id, collaborator_id, is_ads_lead, ads_source_channel,
                source_crm_conversion_id, source_crm_care_cycle_id
           from public.direct_entries where entry_id = $1::uuid`,
        [eCtvFb.entryId],
      );
      assert.equal(eCtvFbAfter.recruiter_id, recAgentAId);
      assert.equal(eCtvFbAfter.collaborator_id, null, "OA/FB approval MUST clear collaborator_id even under same recruiter");
      assert.equal(eCtvFbAfter.is_ads_lead, true);
      assert.equal(eCtvFbAfter.ads_source_channel, "FACEBOOK");
      assert.equal(eCtvFbAfter.source_crm_conversion_id, pendConvFb.conversion_id);

      const { rows: auditCleared } = await db.query(
        `select changed_fields
           from public.direct_entry_audit_events
          where resource_ref = $1 and action = 'entry_privileged_edit'
          order by created_at desc limit 1`,
        [eCtvFb.entryId],
      );
      assert.ok(auditCleared[0]?.changed_fields?.includes("collaborator_id"));

      // 4C. Non-OA/FB (MANUAL) cycle under SAME recruiter with collaborator_id -> approval MUST KEEP collaborator_id
      const manCtv = await rpcOn(
        db,
        "crm_create_manual_lead_v1",
        [
          AGENT_A.auth, AGENT_A.app, "Vũ Thị CTV Tự Tuyển", "0984000103",
          "MANUAL", null, prjB, parkId, provinceId, null, null, 1996, "FEMALE",
          true, false, `man_ctv_${nextUuid()}`,
        ],
        CASTS.createManualLead,
      );
      const apptMan = await rpcOn(
        db,
        "crm_upsert_appointment_v1",
        [
          AGENT_A.auth, AGENT_A.app, manCtv.care_cycle_id, null, null,
          "INTERVIEW", "SCHEDULED", new Date(Date.now() + 86400000).toISOString(),
          prjB, parkId, "0984000103", "Hẹn prjB", `appt_mctv_${nextUuid()}`,
        ],
        CASTS.upsertAppointment,
      );
      assert.equal(apptMan.conversion_id, null, "Step-3 INTERVIEW must not create conversion");
      const wCtvMan = await createWorkerProfile({ displayName: "Vũ Thị CTV Tự Tuyển", phone: "0984000103", cccd: "001299000403" });
      await rpcOn(
        db,
        "crm_link_tier1_worker_conversion_v1",
        [AGENT_A.auth, AGENT_A.app, manCtv.care_cycle_id, wCtvMan.workerId, prjB, "Bàn giao Step 4 vào prjB", `t1_mctv_${nextUuid()}`],
        CASTS.linkTier1,
      );
      const eCtvMan = await createEntry({
        creatorAppId: AGENT_A.app,
        projectId: prjA, // mismatch -> PENDING_RECONCILE
        displayName: "Vũ Thị CTV Tự Tuyển",
        phone: "0984000103",
        cccd: wCtvMan.cccd,
        workerId: wCtvMan.workerId,
        recruiterId: recAgentAId,
        collaboratorIdParam: ctvId,
      });
      const { rows: [pendConvMan] } = await db.query(
        "select conversion_id, version from public.crm_conversions where care_cycle_id = $1::uuid",
        [manCtv.care_cycle_id],
      );
      await rpcOn(
        db,
        "crm_resolve_reconcile_conversion_v1",
        [
          CRM_MGR.auth, CRM_MGR.app, pendConvMan.conversion_id, pendConvMan.version,
          "APPROVE", "Duyệt ghi công Tự tuyển CTV", eCtvMan.entryId, `rec_mctv_${nextUuid()}`,
        ],
        CASTS.resolveReconcile,
      );
      const { rows: [eCtvManAfter] } = await db.query(
        `select collaborator_id, is_ads_lead, ads_source_channel, source_crm_conversion_id
           from public.direct_entries where entry_id = $1::uuid`,
        [eCtvMan.entryId],
      );
      assert.equal(eCtvManAfter.collaborator_id, ctvId, "Non-OA/FB cycle under same recruiter must KEEP collaborator_id");
      assert.equal(eCtvManAfter.is_ads_lead, false);
      assert.equal(eCtvManAfter.ads_source_channel, null);
      assert.equal(eCtvManAfter.source_crm_conversion_id, pendConvMan.conversion_id);
    });

    test("5. 2-way direct_entry_privileged_edit HRP <-> Vendor/CTV auto-normalization & restoration + 42501 guard", async () => {
      const wNorm = await createWorkerProfile({ displayName: "Bùi Văn Chuẩn Hóa 2 Chiều", phone: "0985000101", cccd: "001299000501" });
      const whZalo = await rpcOn(
        db,
        "crm_ingest_webhook_event_v1",
        [
          "ZALO_OA", "zalo_oa_ads_01", "z_norm_501", "INBOUND_CUSTOMER",
          "TEXT", `zmsg_${nextUuid()}`, "Em 0985000101", {},
          "Bùi Văn Chuẩn Hóa 2 Chiều", null, null, null, null, null,
        ],
        CASTS.ingestWebhook,
      );
      await rpcOn(
        db,
        "crm_assign_or_claim_cycles_v3",
        [
          CRM_MGR.auth, CRM_MGR.app, "ASSIGN", [whZalo.care_cycle_id], AGENT_A.app,
          null, "Assign", `asg_n_${nextUuid()}`, "ALL", null, null, null, null, null, true, null,
        ],
        CASTS.assignCycles,
      );
      await rpcOn(
        db,
        "crm_link_tier1_worker_conversion_v1",
        [AGENT_A.auth, AGENT_A.app, whZalo.care_cycle_id, wNorm.workerId, prjA, "Link", `t1_n_${nextUuid()}`],
        CASTS.linkTier1,
      );
      const entry = await createEntry({
        creatorAppId: AGENT_A.app,
        projectId: prjA,
        displayName: "Bùi Văn Chuẩn Hóa 2 Chiều",
        phone: "0985000101",
        cccd: wNorm.cccd,
        workerId: wNorm.workerId,
        recruiterId: recAgentAId,
      });

      // Verify direct tampering without app.crm_ads_attribution_sync raises 42501
      await assert.rejects(
        () => db.query("update public.direct_entries set is_ads_lead = false where entry_id = $1::uuid", [entry.entryId]),
        (err) => err?.code === "42501" && /CRM_ADS_ATTRIBUTION_IMMUTABLE/.test(err?.message),
      );
      await assert.rejects(
        () => db.query("update public.direct_entries set ads_source_channel = 'FACEBOOK', version = version + 1 where entry_id = $1::uuid", [entry.entryId]),
        (err) => err?.code === "42501" && /CRM_ADS_ATTRIBUTION_IMMUTABLE/.test(err?.message),
      );

      // Edit 1: HRP -> Vendor (must succeed with ZERO 23514, clear is_ads_lead/ads_source_channel, keep source_crm_*)
      const { rows: [cur1] } = await db.query(
        "select version, source_crm_conversion_id, source_crm_care_cycle_id from public.direct_entries where entry_id = $1::uuid",
        [entry.entryId],
      );
      await rpcOn(
        db,
        "direct_entry_privileged_edit",
        [
          ADMIN.auth, ADMIN.app, entry.entryId, cur1.version,
          JSON.stringify({ recruiter_id: recVendorId }),
          "Đổi sang Vendor", `pe_vnd_${nextUuid()}`,
        ],
        CASTS.privilegedEdit,
      );
      const { rows: [afterVendor] } = await db.query(
        `select version, provider_type, collaborator_id, is_ads_lead, ads_source_channel,
                source_crm_conversion_id, source_crm_care_cycle_id
           from public.direct_entries where entry_id = $1::uuid`,
        [entry.entryId],
      );
      assert.equal(afterVendor.provider_type, "vendor");
      assert.equal(afterVendor.is_ads_lead, false);
      assert.equal(afterVendor.ads_source_channel, null);
      assert.equal(afterVendor.source_crm_conversion_id, cur1.source_crm_conversion_id);
      assert.equal(afterVendor.source_crm_care_cycle_id, cur1.source_crm_care_cycle_id);

      // Edit 2: Vendor -> HRP (must succeed with ZERO 23514 and RESTORE is_ads_lead = true, ads_source_channel = 'ZALO_OA')
      await rpcOn(
        db,
        "direct_entry_privileged_edit",
        [
          ADMIN.auth, ADMIN.app, entry.entryId, afterVendor.version,
          JSON.stringify({ recruiter_id: recAgentAId }),
          "Khôi phục về HRP", `pe_hrp_${nextUuid()}`,
        ],
        CASTS.privilegedEdit,
      );
      const { rows: [afterRestore] } = await db.query(
        `select version, provider_type, collaborator_id, is_ads_lead, ads_source_channel
           from public.direct_entries where entry_id = $1::uuid`,
        [entry.entryId],
      );
      assert.equal(afterRestore.provider_type, "hrp");
      assert.equal(afterRestore.collaborator_id, null);
      assert.equal(afterRestore.is_ads_lead, true);
      assert.equal(afterRestore.ads_source_channel, "ZALO_OA");

      // Edit 3: HRP -> HRP + CTV -> clears is_ads_lead/ads_source_channel; then CTV -> null -> restores!
      await rpcOn(
        db,
        "direct_entry_privileged_edit",
        [
          ADMIN.auth, ADMIN.app, entry.entryId, afterRestore.version,
          JSON.stringify({ collaborator_id: ctvId }),
          "Gán CTV", `pe_ctv_${nextUuid()}`,
        ],
        CASTS.privilegedEdit,
      );
      const { rows: [afterCtv] } = await db.query(
        "select version, collaborator_id, is_ads_lead, ads_source_channel from public.direct_entries where entry_id = $1::uuid",
        [entry.entryId],
      );
      assert.equal(afterCtv.collaborator_id, ctvId);
      assert.equal(afterCtv.is_ads_lead, false);
      assert.equal(afterCtv.ads_source_channel, null);

      await rpcOn(
        db,
        "direct_entry_privileged_edit",
        [
          ADMIN.auth, ADMIN.app, entry.entryId, afterCtv.version,
          JSON.stringify({ collaborator_id: null }),
          "Bỏ CTV", `pe_noctv_${nextUuid()}`,
        ],
        CASTS.privilegedEdit,
      );
      const { rows: [afterUnCtv] } = await db.query(
        "select collaborator_id, is_ads_lead, ads_source_channel from public.direct_entries where entry_id = $1::uuid",
        [entry.entryId],
      );
      assert.equal(afterUnCtv.collaborator_id, null);
      assert.equal(afterUnCtv.is_ads_lead, true);
      assert.equal(afterUnCtv.ads_source_channel, "ZALO_OA");
    });

    test("6. review_hold rejects rejected loan (PT409) & applies 30-day loan KPI dedup + Home/Reporting/Export fixes", async () => {
      // 6A. Review hold rejected loan & 30d KPI dedup
      const wLoan = await createWorkerProfile({ displayName: "Nguyễn Văn Loan Hold", phone: "0986000101", cccd: "001299000601" });
      const homeEntry = await createEntry({
        displayName: "Nguyễn Văn Loan Hold",
        phone: "0986000101",
        cccd: wLoan.cccd,
        workerId: wLoan.workerId,
        projectId: prjA,
        firstWorkDate: old40dVn,
        recruiterId: recAgentAId,
        disableOffboardingTrigger: true,
        statusEvents: [
          { status: "ON", effectiveDate: old40dVn },
          { status: "OFF", effectiveDate: old40dVn, leaveDate: old40dVn, leaveReason: "Kết thúc đợt cũ" },
        ],
      });

      // Existing confirmed entry on prjB yesterday -> within 30d of todayVn
      await createEntry({
        displayName: "Nguyễn Văn Loan Hold",
        phone: "0986000101",
        cccd: wLoan.cccd,
        workerId: wLoan.workerId,
        projectId: prjB,
        firstWorkDate: yesterdayVn,
        recruiterId: recAgentAId,
        disableOffboardingTrigger: true,
        statusEvents: [
          { status: "ON", effectiveDate: yesterdayVn },
          { status: "OFF", effectiveDate: yesterdayVn, leaveDate: yesterdayVn, leaveReason: "Tạm nghỉ" },
        ],
      });

      // Rejected TEMPORARY_LOAN entry on review hold -> MUST reject confirm with PT409 LOAN_ALREADY_REJECTED
      const rejectedLoanEntry = await createEntry({
        displayName: "Nguyễn Văn Loan Hold",
        phone: "0986000101",
        cccd: wLoan.cccd,
        workerId: wLoan.workerId,
        projectId: prjB,
        firstWorkDate: todayVn,
        recruiterId: recAgentAId,
        intakeStatus: "PENDING",
        assignmentKind: "TEMPORARY_LOAN",
        loanHomeEntryId: homeEntry.entryId,
        countsForKpi: false,
        loanRejectedAt: new Date().toISOString(),
        transferActivationPending: true,
        statusEvents: [{ status: "ON", effectiveDate: todayVn }],
      });
      const holdRejId = nextUuid();
      await db.query(
        `insert into public.worker_identity_review_holds (
           hold_id, hold_reason, hold_status, worker_id, national_id_normalized,
           target_entry_id, source_entry_ids
         ) values ($1::uuid, 'SOURCE_ENTRY_VOIDED', 'OPEN', $2::uuid, $3, $4::uuid, array[$5::uuid])`,
        [holdRejId, wLoan.workerId, wLoan.cccd, rejectedLoanEntry.entryId, homeEntry.entryId],
      );
      await expectRpcError(
        db,
        "worker_identity_resolve_review_hold",
        [ADMIN.app, holdRejId, "CONFIRMED_TARGET", "Confirm rejected loan", true],
        CASTS.resolveHold,
        "PT409",
        /LOAN_ALREADY_REJECTED/,
      );

      // Non-rejected PENDING TEMPORARY_LOAN on review hold with existing prjB hire within 30d -> confirms with counts_for_recruitment_kpi = false!
      const dupLoanEntry = await createEntry({
        displayName: "Nguyễn Văn Loan Hold",
        phone: "0986000101",
        cccd: wLoan.cccd,
        workerId: wLoan.workerId,
        projectId: prjB,
        firstWorkDate: todayVn,
        recruiterId: recAgentAId,
        intakeStatus: "PENDING",
        assignmentKind: "TEMPORARY_LOAN",
        loanHomeEntryId: homeEntry.entryId,
        countsForKpi: true,
        transferActivationPending: true,
        statusEvents: [{ status: "ON", effectiveDate: todayVn }],
      });
      const holdDupId = nextUuid();
      await db.query(
        `insert into public.worker_identity_review_holds (
           hold_id, hold_reason, hold_status, worker_id, national_id_normalized,
           target_entry_id, source_entry_ids
         ) values ($1::uuid, 'SOURCE_ENTRY_VOIDED', 'OPEN', $2::uuid, $3, $4::uuid, array[$5::uuid])`,
        [holdDupId, wLoan.workerId, wLoan.cccd, dupLoanEntry.entryId, homeEntry.entryId],
      );
      await rpcOn(
        db,
        "worker_identity_resolve_review_hold",
        [ADMIN.app, holdDupId, "CONFIRMED_TARGET", "Confirm dup loan hold", true],
        CASTS.resolveHold,
      );
      const { rows: [dupLoanAfter] } = await db.query(
        "select intake_confirmation_status, counts_for_recruitment_kpi from public.direct_entries where entry_id = $1::uuid",
        [dupLoanEntry.entryId],
      );
      assert.equal(dupLoanAfter.intake_confirmation_status, "CONFIRMED");
      assert.equal(dupLoanAfter.counts_for_recruitment_kpi, false, "30-day duplicate loan must suppress counts_for_recruitment_kpi");

      // 6B. Verify export excludes loan_rejected_at and superseded status events
      const supOffId = nextUuid();
      const reasonSup0 = nextUuid();
      const reasonSup1 = nextUuid();
      const reasonSup2 = nextUuid();
      const wSup = await createWorkerProfile({ displayName: "Phạm Thị Export Status", phone: "0986000102", cccd: "001299000602" });
      const eSup = await createEntry({
        displayName: "Phạm Thị Export Status",
        phone: "0986000102",
        cccd: wSup.cccd,
        workerId: wSup.workerId,
        projectId: prjA,
        firstWorkDate: yesterdayVn,
        recruiterId: recAgentAId,
      });
      await db.query("begin");
      try {
        await db.query(
          "insert into public.direct_entry_restricted_reasons (reason_id, actor_user_id, reason_text) values ($1::uuid, $2::uuid, 'r0'), ($3::uuid, $2::uuid, 'r1'), ($4::uuid, $2::uuid, 'r2')",
          [reasonSup0, ADMIN.app, reasonSup1, reasonSup2],
        );
        await db.query(
          `insert into public.direct_entry_employment_status_events (entry_id, status, effective_date, version, actor_user_id, reason_id)
           values ($1::uuid, 'ON', $2::date, 1, $3::uuid, $4::uuid)`,
          [eSup.entryId, yesterdayVn, ADMIN.app, reasonSup0],
        );
        await db.query(
          `insert into public.direct_entry_employment_status_events (event_id, entry_id, status, effective_date, leave_date, leave_reason_text, version, actor_user_id, reason_id)
           values ($1::uuid, $2::uuid, 'OFF', $3::date, $3::date, 'Nhầm OFF', 2, $4::uuid, $5::uuid)`,
          [supOffId, eSup.entryId, todayVn, ADMIN.app, reasonSup1],
        );
        await db.query(
          `insert into public.direct_entry_employment_status_events (entry_id, status, effective_date, supersedes_event_id, version, actor_user_id, reason_id)
           values ($1::uuid, 'ON', $2::date, $3::uuid, 3, $4::uuid, $5::uuid)`,
          [eSup.entryId, todayVn, supOffId, ADMIN.app, reasonSup2],
        );
        await db.query("commit");
      } catch (err) {
        await db.query("rollback").catch(() => {});
        throw err;
      }

      const exported = await rpcOn(
        db,
        "direct_entry_export_workers",
        [ADMIN.auth, ADMIN.app, "all", null, null, null, "Export check", null, null, null, null, null],
        CASTS.exportWorkers,
      );
      assert.equal(exported.status, "ok");
      const exportedRejected = exported.rows.find((r) => r.employee_code === rejectedLoanEntry.empCode);
      assert.equal(exportedRejected, undefined, "Export MUST exclude loan_rejected_at is not null");
      const exportedSup = exported.rows.find((r) => r.employee_code === eSup.empCode);
      assert.equal(exportedSup?.employment_status, "ON", "Export MUST ignore superseded OFF event even if its effective_date was newer");
      assert.equal(typeof exportedSup?.is_ads_lead, "boolean");

      // 6C. Reporting scoped_facts non_ads strictly excludes Vendor & CTV + overview & Home BoD parity
      const wVnd = await createWorkerProfile({ displayName: "Nguyễn Văn Vendor Test", phone: "0986000103", cccd: "001299000603" });
      await createEntry({
        displayName: "Nguyễn Văn Vendor Test",
        phone: "0986000103",
        cccd: wVnd.cccd,
        workerId: wVnd.workerId,
        projectId: prjA,
        firstWorkDate: todayVn,
        recruiterId: recVendorId,
        providerType: "vendor",
        vendorIdParam: vendorId,
      });

      const factsAll = await rpcOn(
        db,
        "direct_entry_reporting_scoped_facts",
        [ADMIN.auth, ADMIN.app, JSON.stringify({ from: old40dVn, to: todayVn })],
        CASTS.reportingScopedFacts,
      );
      const factsNonAds = await rpcOn(
        db,
        "direct_entry_reporting_scoped_facts",
        [ADMIN.auth, ADMIN.app, JSON.stringify({ from: old40dVn, to: todayVn, ads_source: "non_ads" })],
        CASTS.reportingScopedFacts,
      );
      const factsAds = await rpcOn(
        db,
        "direct_entry_reporting_scoped_facts",
        [ADMIN.auth, ADMIN.app, JSON.stringify({ from: old40dVn, to: todayVn, ads_source: "ads" })],
        CASTS.reportingScopedFacts,
      );
      const factsZalo = await rpcOn(
        db,
        "direct_entry_reporting_scoped_facts",
        [ADMIN.auth, ADMIN.app, JSON.stringify({ from: old40dVn, to: todayVn, ads_source: "zalo_ads" })],
        CASTS.reportingScopedFacts,
      );
      const factsFb = await rpcOn(
        db,
        "direct_entry_reporting_scoped_facts",
        [ADMIN.auth, ADMIN.app, JSON.stringify({ from: old40dVn, to: todayVn, ads_source: "fb_ads" })],
        CASTS.reportingScopedFacts,
      );

      for (const f of factsNonAds.facts) {
        assert.equal(f.recruitment_channel, "hrp_direct", "ads_source=non_ads MUST NEVER return vendor or hrp_ctv");
        assert.equal(f.is_ads_lead, false);
      }
      const totalHrpDirectFacts = factsAll.facts.filter((f) => f.recruitment_channel === "hrp_direct").length;
      assert.equal(factsNonAds.facts.length + factsAds.facts.length, totalHrpDirectFacts);
      assert.equal(factsZalo.facts.length + factsFb.facts.length, factsAds.facts.length);
      assert.equal(
        factsAll.facts.some((f) => f.entry_id === rejectedLoanEntry.entryId),
        false,
        "scoped_facts must exclude loan_rejected_at",
      );

      await expectRpcError(
        db,
        "direct_entry_reporting_scoped_facts",
        [ADMIN.auth, ADMIN.app, JSON.stringify({ ads_source: "zalo_oa" })],
        CASTS.reportingScopedFacts,
        "22023",
      );

      const ov = await rpcOn(
        db,
        "direct_entry_reporting_overview",
        [ADMIN.auth, ADMIN.app, old40dVn, todayVn, "all"],
        CASTS.reportingOverview,
      );
      assert.equal(ov.kpi.hrp_direct_self_count, factsNonAds.facts.length);
      assert.equal(ov.kpi.hrp_direct_ads_count, factsAds.facts.length);
      assert.equal(ov.kpi.ads_zalo_oa_count, factsZalo.facts.length);
      assert.equal(ov.kpi.ads_facebook_count, factsFb.facts.length);
      assert.equal("ads_other_count" in ov.kpi, false, "NO ads_other_count clutter");

      const ctvChannelRow = ov.breakdowns.by_channel.find((c) => c.key === "hrp_ctv");
      assert.ok(ctvChannelRow);
      assert.equal(ctvChannelRow.self_count, 0);
      assert.equal(ctvChannelRow.ads_count, 0);

      const drill = await rpcOn(
        db,
        "direct_entry_reporting_team_drill_down",
        [
          ADMIN.auth, ADMIN.app,
          `team.${Buffer.from(teamCode, "utf8").toString("base64url")}`,
          JSON.stringify({ from: old40dVn, to: todayVn }),
          null, 50,
        ],
        CASTS.reportingTeamDrillDown,
      );
      assert.equal(
        Object.keys(drill.rows[0]).sort().join(","),
        "business_date,employment_type_display,first_work_date,project_display,provider_type_display,recruited_count,recruiter_display",
      );

      const home = await rpcOn(db, "bi_home_get_summary_v1", [ADMIN.auth, ADMIN.app], CASTS.homeSummary);
      const wf3 = home.card_bod_0pii.workforce_3_channels;
      const sumChannelHired30d = wf3.channels.reduce((acc, c) => acc + c.hired_30d, 0);
      assert.equal(sumChannelHired30d, wf3.hired_30d_total, "channels[].hired_30d must match hired_30d_total (exclude suppressed/rejected loans)");
      assert.equal(
        wf3.hrp_direct_self_30d + wf3.hrp_direct_ads_30d,
        wf3.channels.find((c) => c.channel_key === "hrp_direct").hired_30d,
      );
      assert.equal(wf3.ads_zalo_oa_30d + wf3.ads_facebook_30d, wf3.hrp_direct_ads_30d);
    });

    test("7. Rehire isolation & idempotent backfill", async () => {
      // 7A. Rehire isolation: Cycle 1 (ZALO_OA) -> Entry 1 (is_ads_lead=true) -> OFF -> Entry 2 manual rehire -> Entry 2 MUST have is_ads_lead=false
      const wRehire = await createWorkerProfile({ displayName: "Đinh Văn Tái Tuyển", phone: "0987000101", cccd: "001299000701" });
      const whZalo = await rpcOn(
        db,
        "crm_ingest_webhook_event_v1",
        [
          "ZALO_OA", "zalo_oa_ads_01", "z_rehire_701", "INBOUND_CUSTOMER",
          "TEXT", `zmsg_${nextUuid()}`, "Em 0987000101", {},
          "Đinh Văn Tái Tuyển", null, null, null, null, null,
        ],
        CASTS.ingestWebhook,
      );
      await rpcOn(
        db,
        "crm_assign_or_claim_cycles_v3",
        [
          CRM_MGR.auth, CRM_MGR.app, "ASSIGN", [whZalo.care_cycle_id], AGENT_A.app,
          null, "Assign", `asg_r_${nextUuid()}`, "ALL", null, null, null, null, null, true, null,
        ],
        CASTS.assignCycles,
      );
      await rpcOn(
        db,
        "crm_link_tier1_worker_conversion_v1",
        [AGENT_A.auth, AGENT_A.app, whZalo.care_cycle_id, wRehire.workerId, prjA, "Link", `t1_r_${nextUuid()}`],
        CASTS.linkTier1,
      );
      const e1 = await createEntry({
        creatorAppId: AGENT_A.app,
        projectId: prjA,
        displayName: "Đinh Văn Tái Tuyển",
        phone: "0987000101",
        cccd: wRehire.cccd,
        workerId: wRehire.workerId,
        firstWorkDate: todayVn,
        recruiterId: recAgentAId,
        statusEvents: [{ status: "ON", effectiveDate: todayVn }],
      });
      const { rows: [e1Row] } = await db.query(
        "select version, is_ads_lead, ads_source_channel from public.direct_entries where entry_id = $1::uuid",
        [e1.entryId],
      );
      assert.equal(e1Row.is_ads_lead, true);
      assert.equal(e1Row.ads_source_channel, "ZALO_OA");

      // Mark e1 OFF via privileged_edit (disable offboarding trigger so no OFFBOARDING cycle interferes)
      await db.query("alter table public.direct_entry_employment_status_events disable trigger crm_direct_entry_employment_status_offboarding_trg");
      try {
        await rpcOn(
          db,
          "direct_entry_privileged_edit",
          [
            ADMIN.auth, ADMIN.app, e1.entryId, e1Row.version,
            JSON.stringify({ employment_status: { status: "OFF", effective_date: todayVn, leave_reason: "Nghỉ đợt 1" } }),
            "Nghỉ đợt 1", `pe_off_r_${nextUuid()}`,
          ],
          CASTS.privilegedEdit,
        );
      } finally {
        await db.query("alter table public.direct_entry_employment_status_events enable trigger crm_direct_entry_employment_status_offboarding_trg");
      }

      // Rehire on prjB directly (no active Ads cycle)
      const e2 = await createEntry({
        creatorAppId: AGENT_B.app,
        projectId: prjB,
        displayName: "Đinh Văn Tái Tuyển",
        phone: "0987000101",
        cccd: wRehire.cccd,
        workerId: wRehire.workerId,
        firstWorkDate: todayVn,
        recruiterId: recAgentBId,
      });
      const { rows: [e2Row] } = await db.query(
        "select is_ads_lead, ads_source_channel, source_crm_conversion_id, source_crm_care_cycle_id from public.direct_entries where entry_id = $1::uuid",
        [e2.entryId],
      );
      assert.equal(e2Row.is_ads_lead, false, "Rehire of former Ads lead without new Ads cycle MUST be non-Ads");
      assert.equal(e2Row.ads_source_channel, null);
      assert.equal(e2Row.source_crm_conversion_id, null);
      assert.equal(e2Row.source_crm_care_cycle_id, null);

      // 7B. Idempotent backfill verification
      await db.query("begin");
      await db.query("set local app.crm_ads_attribution_sync = '1'");
      await db.query("update public.crm_care_cycles set acquisition_source_channel = null where care_cycle_id = $1::uuid", [whZalo.care_cycle_id]);
      await db.query(
        "update public.direct_entries set is_ads_lead = false, ads_source_channel = null, source_crm_conversion_id = null, source_crm_care_cycle_id = null where entry_id = $1::uuid",
        [e1.entryId],
      );
      await db.query("commit");

      const runBackfill = async () => {
        await db.query("begin");
        await db.query("set local app.crm_ads_attribution_sync = '1'");
        const r1 = await db.query(
          `with derived as (
             select c.care_cycle_id,
                    coalesce(
                      (select ls.source_channel from public.crm_lead_sources ls where ls.care_cycle_id = c.care_cycle_id order by ls.captured_at asc, ls.lead_source_id asc limit 1),
                      c.latest_source_channel
                    ) as acq_channel
               from public.crm_care_cycles c
              where c.acquisition_source_channel is null
           )
           update public.crm_care_cycles c
              set acquisition_source_channel = d.acq_channel
             from derived d
            where c.care_cycle_id = d.care_cycle_id
              and d.acq_channel is not null
              and c.acquisition_source_channel is distinct from d.acq_channel`,
        );
        const r2 = await db.query(
          `with latest_confirmed as (
             select distinct on (cv.entry_id)
               cv.entry_id, cv.conversion_id, cv.care_cycle_id, c.acquisition_source_channel
             from public.crm_conversions cv
             join public.crm_care_cycles c on c.care_cycle_id = cv.care_cycle_id
             where cv.status = 'CONFIRMED' and cv.entry_id is not null
             order by cv.entry_id asc, cv.confirmed_at desc nulls last, cv.conversion_id desc
           ),
           computed as (
             select e.entry_id, lc.conversion_id as target_conv_id, lc.care_cycle_id as target_cycle_id,
                    (coalesce(lc.acquisition_source_channel, '') in ('ZALO_OA', 'FACEBOOK') and e.provider_type = 'hrp' and e.collaborator_id is null) as target_is_ads,
                    case when coalesce(lc.acquisition_source_channel, '') in ('ZALO_OA', 'FACEBOOK') and e.provider_type = 'hrp' and e.collaborator_id is null then lc.acquisition_source_channel else null end as target_ads_channel
               from public.direct_entries e
               join latest_confirmed lc on lc.entry_id = e.entry_id
           )
           update public.direct_entries e
              set source_crm_conversion_id = cp.target_conv_id,
                  source_crm_care_cycle_id = cp.target_cycle_id,
                  is_ads_lead = cp.target_is_ads,
                  ads_source_channel = cp.target_ads_channel
             from computed cp
            where e.entry_id = cp.entry_id
              and (
                e.source_crm_conversion_id is distinct from cp.target_conv_id
                or e.source_crm_care_cycle_id is distinct from cp.target_cycle_id
                or e.is_ads_lead is distinct from cp.target_is_ads
                or e.ads_source_channel is distinct from cp.target_ads_channel
              )`,
        );
        await db.query("commit");
        return { cyclesUpdated: r1.rowCount, entriesUpdated: r2.rowCount };
      };

      const firstRun = await runBackfill();
      assert.equal(firstRun.cyclesUpdated, 1);
      assert.equal(firstRun.entriesUpdated, 1);

      const secondRun = await runBackfill();
      assert.equal(secondRun.cyclesUpdated, 0);
      assert.equal(secondRun.entriesUpdated, 0);

      const { rows: [e1Restored] } = await db.query(
        "select is_ads_lead, ads_source_channel from public.direct_entries where entry_id = $1::uuid",
        [e1.entryId],
      );
      assert.equal(e1Restored.is_ads_lead, true);
      assert.equal(e1Restored.ads_source_channel, "ZALO_OA");
    });
  },
);
