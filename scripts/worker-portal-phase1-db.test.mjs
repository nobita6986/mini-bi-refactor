/**
 * Worker Portal Phase 1 — Real PostgreSQL 18 Acceptance, Authz Coupling,
 * 4-Way Isolation, Lifecycle & Concurrency Suite.
 *
 * Pure ESM (`node --conditions=react-server --test scripts/worker-portal-phase1-db.test.mjs`)
 * running against a dedicated native PostgreSQL 18 cluster (`initdb` + `pg_ctl`) with
 * full migration replay, verifying:
 *   1. Authz capability constraints, SYSTEM_ADMIN seeding, coupled group create/update,
 *      team group prohibition, and 3 direct-capability RPCs (+ non-admin provisioner).
 *   2. 4-way isolation of worker accounts across internal, work-report, partner,
 *      group-assignment, and actor-context RPCs.
 *   3. Leading-zero CCCD normalization, get_entry_status, stale version PT409,
 *      crash-safe begin/resume/finalize, multi-episode ALREADY_ACTIVE linking,
 *      and real 2-connection PG concurrency race on identical CCCD.
 *   4. Reconciliation conflicts, direct_entries sync trigger auto-revocation,
 *      VERIFY_LINK / REVOKE_LINK, and correct_cccd_admin preserving verified links.
 *   5. Lock/unlock, password reset session revocation, verify_session,
 *      mark_password_changed, worker_portal_* read RPCs, and masked event logs.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { Client } from "pg";

import {
  projectWorkerExportEnvelope,
  WORKER_EXPORT_COLUMNS,
} from "../src/lib/direct-entry/worker-export-contract.ts";
import { buildWorkerExportXlsx } from "../src/lib/direct-entry/worker-export-xlsx.ts";
import { runMigrationApply } from "./lib/migration-validation.mjs";

const ROOT = process.cwd();
const MIGRATION_DIR = path.join(ROOT, "supabase", "migrations");

const PRJ_A = "prj_wp1_a";
const PRJ_B = "prj_wp1_b";
const TEAM_A = "99100000-0000-4000-8000-000000000001";
const REC_A = "99100000-0000-4000-8000-000000000002";

let seq = 1;
let codeSeq = 1;
function nextUuid() {
  return `99200000-0000-4000-8000-${String(seq++).padStart(12, "0")}`;
}
function nextKey(prefix) {
  return `wp1_${prefix}_${seq++}`;
}
function sha256(val) {
  return createHash("sha256").update(String(val), "utf8").digest("hex");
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

describe("Worker Portal Phase 1 — PG18 Integration, Authz, Isolation & Concurrency", () => {
  const clients = [];
  let tmpDir = "";
  let pgData = "";
  let pgLog = "";
  let pgCtl = null;
  let port = 0;
  let started = false;
  let setup = null;

  let deptByKey = {};
  let grpByCode = {};
  let OWNER = null;
  let STAFF = null;
  let OTHER_USER = null;
  let PARTNER = null;
  let PARTNER_CTV = null;

  async function roleRpcOn(client, roleName, fnName, args = [], casts = []) {
    const placeholders = args
      .map((_, i) => (casts[i] ? `$${i + 1}::${casts[i]}` : `$${i + 1}`))
      .join(", ");
    const sql = `select public.${fnName}(${placeholders}) as data`;
    await client.query(`begin; set local statement_timeout = '15s'; set local role ${roleName}`);
    try {
      const res = await client.query(sql, args);
      await client.query("commit");
      return res.rows[0]?.data;
    } catch (err) {
      await client.query("rollback").catch(() => {});
      throw err;
    }
  }

  async function serviceRpc(fnName, args = [], casts = []) {
    return roleRpcOn(setup, "service_role", fnName, args, casts);
  }

  async function tryServiceRpc(fnName, args = [], casts = [], client = setup) {
    try {
      const data = await roleRpcOn(client, "service_role", fnName, args, casts);
      return { ok: true, data };
    } catch (err) {
      return {
        ok: false,
        code: err?.code ?? "ERR",
        message: err?.message ?? String(err),
        detail: err?.detail ?? null,
      };
    }
  }

  async function seedPerson({ slug, displayName, deptId }) {
    const auth = nextUuid();
    const app = nextUuid();
    const personId = nextUuid();
    const empCode = `EMP-WP1-${slug.toUpperCase()}-${seq}`;
    await setup.query("insert into auth.users (id, email) values ($1::uuid, $2)", [
      auth,
      `${slug}@hrpartner.local`,
    ]);
    await setup.query(
      `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
       values ($1::uuid, $2::uuid, $3, true, true, 1)`,
      [app, auth, displayName],
    );
    if (deptId) {
      await setup.query(
        `insert into public.organization_persons (person_id, employee_code, full_name, joined_on, status, version)
         values ($1::uuid, $2, $3, '2025-01-01', 'ACTIVE', 1)`,
        [personId, empCode, displayName],
      );
      await setup.query(
        `insert into public.organization_account_person_links (app_user_id, person_id, started_at, reason)
         values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'Seed link')`,
        [app, personId],
      );
      await setup.query(
        `insert into public.organization_person_department_memberships (person_id, department_id, started_at, reason)
         values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'Seed dept')`,
        [personId, deptId],
      );
    }
    return { auth, app, name: displayName };
  }

  async function seedEntry({
    cccd,
    displayName,
    birthDate = "1995-05-05",
    gender = undefined,
    projectId = PRJ_A,
    firstWorkDate = "2026-10-01",
    createdByAppUserId = OWNER.app,
    employmentStatus = "ON",
    submitted = true,
    linkProfile = true,
    profileStatus = "VERIFIED",
  }) {
    const candidateId = nextUuid();
    const submissionId = nextUuid();
    const entryId = nextUuid();
    const empCode = `hrp-2026-${String(910000 + codeSeq++)}`;
    const details = {
      display_name: displayName,
      date_of_birth: birthDate === null ? { state: "unknown" } : { state: "provided", value: birthDate },
      national_id: cccd === null ? { state: "unknown" } : { state: "provided", value: cccd },
      ...(gender !== undefined ? { gender: { state: "provided", value: gender } } : {}),
      address: { state: "provided", value: "Bac Ninh, VN" },
      phone: { state: "provided", value: "0912345678" },
    };

    let workerId = null;
    await setup.query("begin");
    try {
      if (linkProfile && cccd !== null) {
        const { rows: [normRow] } = await setup.query(
          `select public.worker_identity_normalize_cccd_12($1) as norm`,
          [cccd],
        );
        if (normRow?.norm) {
          const { rows: [existingWp] } = await setup.query(
            `select worker_id
               from public.worker_profiles
              where national_id_kind = 'CCCD_12'
                and national_id_normalized = $1
                and merged_into_worker_id is null
              limit 1`,
            [normRow.norm],
          );
          if (existingWp) {
            workerId = existingWp.worker_id;
          } else {
            const isoDob = typeof birthDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(birthDate) ? birthDate : null;
            const { rows: [createdWp] } = await setup.query(
              `select public.worker_identity_create_profile_guarded(
                 $1, $2, $3, 'CCCD_12', $4::date, $5, '0912345678', 'Bac Ninh, VN',
                 null, null, null, $6::uuid, 'BACKFILL_APPLY'
               )->>'worker_id' as worker_id`,
              [profileStatus, displayName, normRow.norm, isoDob, gender ?? null, createdByAppUserId],
            );
            workerId = createdWp.worker_id;
          }
        }
      }
      await setup.query("insert into public.direct_entry_candidates (candidate_id) values ($1::uuid)", [
        candidateId,
      ]);
      await setup.query(
        `insert into public.direct_entry_submissions (submission_id, created_by_user_id, state)
         values ($1::uuid, $2::uuid, 'DRAFT')`,
        [submissionId, createdByAppUserId],
      );
      await setup.query(
        `insert into public.direct_entries (
           entry_id, submission_id, candidate_id, created_by_user_id,
           project_id, first_work_date, employee_code, worker_details,
           recruiter_id, team_id, provider_type, labor_type, version, worker_id
         ) values ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, $6::date, $7, $8::jsonb, $9::uuid, $10::uuid, 'hrp', 'TEMPORARY', 1, $11::uuid)`,
        [
          entryId,
          submissionId,
          candidateId,
          createdByAppUserId,
          projectId,
          firstWorkDate,
          empCode,
          JSON.stringify(details),
          REC_A,
          TEAM_A,
          workerId,
        ],
      );
      if (submitted) {
        await setup.query(
          `update public.direct_entry_submissions set state = 'SUBMITTED', version = 2 where submission_id = $1::uuid`,
          [submissionId],
        );
      }
      if (employmentStatus) {
        const { rows: [reasonRow] } = await setup.query(
          `insert into public.direct_entry_restricted_reasons (actor_user_id, reason_text)
           values ($1::uuid, 'Seed initial employment status')
           returning reason_id::text as id`,
          [createdByAppUserId],
        );
        await setup.query(
          `insert into public.direct_entry_employment_status_events (
             entry_id, status, effective_date, leave_date, leave_reason_text,
             version, actor_user_id, reason_id, supersedes_event_id
           ) values ($1::uuid, $2, $3::date, case when $2 = 'OFF' then $3::date else null end,
             case when $2 = 'OFF' then 'Seed off' else null end, 1, $4::uuid, $5::uuid, null)`,
          [entryId, employmentStatus, firstWorkDate, createdByAppUserId, reasonRow.id],
        );
      }
      await setup.query("commit");
    } catch (err) {
      await setup.query("rollback").catch(() => {});
      throw err;
    }
    return { entryId, submissionId, candidateId, empCode, workerId };
  }

  async function seedSession(authSubject, createdAtIso) {
    const sessionId = nextUuid();
    await setup.query(
      `insert into auth.sessions (id, user_id, created_at, not_after)
       values ($1::uuid, $2::uuid, coalesce($3::timestamptz, clock_timestamp()), clock_timestamp() + interval '1 day')`,
      [sessionId, authSubject, createdAtIso ?? null],
    );
    return sessionId;
  }

  before(async () => {
    const initdb = binary("initdb");
    pgCtl = binary("pg_ctl");
    assert.ok(initdb && pgCtl, "PostgreSQL 18 initdb and pg_ctl binaries are required");

    tmpDir = await mkdtemp(path.join(os.tmpdir(), "worker-portal-p1-pg18-"));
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

    setup = await connect(port, "worker-portal-p1-setup");
    clients.push(setup);

    await setup.query(
      "create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;" +
        " create schema auth;" +
        " create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}'::jsonb);" +
        " create table auth.sessions (id uuid primary key, user_id uuid not null, created_at timestamptz not null default now(), not_after timestamptz);",
    );

    const databaseUrl = `postgres://postgres@127.0.0.1:${port}/postgres`;
    const applyRes = await runMigrationApply({
      directory: MIGRATION_DIR,
      loadConfig: async () => ({ databaseUrl, projectRef: "pg18workerportal", usesPooler: false }),
      createClient: (url) => new Client({ connectionString: url }),
      log: () => {},
    });
    const allMigs = (await readdir(MIGRATION_DIR)).filter((f) => f.endsWith(".sql")).sort();
    assert.equal(applyRes.totalCount, allMigs.length);
    assert.equal(applyRes.appliedCount, allMigs.length);

    const { rows: depts } = await setup.query(
      "select department_id::text, system_key from public.organization_departments where is_active = true",
    );
    deptByKey = Object.fromEntries(depts.map((d) => [d.system_key, d.department_id]));

    const { rows: grps } = await setup.query(
      "select group_id::text, code from public.authz_user_groups where active = true",
    );
    grpByCode = Object.fromEntries(grps.map((g) => [g.code, g.group_id]));

    OWNER = await seedPerson({ slug: "owner", displayName: "Owner Admin WP1", deptId: deptByKey.MANAGEMENT_BOD });
    await setup.query(
      `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason, is_protected, protected_reason)
       values ($1::uuid, $2::uuid, 'ADMIN_ASSIGNMENT', 'Seed Owner', true, 'PROTECTED_OWNER_ADMIN')`,
      [grpByCode.SYSTEM_ADMIN, OWNER.app],
    );

    STAFF = await seedPerson({ slug: "staff", displayName: "HR Provisioner Candidate", deptId: deptByKey.RECRUITMENT });
    OTHER_USER = await seedPerson({ slug: "other", displayName: "Normal Creator User", deptId: deptByKey.RECRUITMENT });

    await setup.query(
      `insert into public.direct_entry_projects (project_id, display_name, active, version)
       values ($1, 'Dự Án Worker A', true, 1), ($2, 'Dự Án Worker B', true, 1)`,
      [PRJ_A, PRJ_B],
    );
    await setup.query(
      `insert into public.teams (team_id, code, display_name) values ($1::uuid, 'TEAM_WP1', 'Team WP1')`,
      [TEAM_A],
    );
    await setup.query(
      `insert into public.recruiters (recruiter_id, display_name) values ($1::uuid, 'Recruiter WP1')`,
      [REC_A],
    );
    await setup.query(
      `insert into public.recruiter_provider_memberships (recruiter_id, provider_type, valid_from)
       values ($1::uuid, 'hrp', '2024-01-01')`,
      [REC_A],
    );
    await setup.query(
      `insert into public.recruiter_team_memberships (recruiter_id, team_id, valid_from)
       values ($1::uuid, $2::uuid, '2024-01-01')`,
      [REC_A, TEAM_A],
    );

    // Seed a partner account (Vendor) so direct-capability refusal on partners & cross-authz can be verified.
    await serviceRpc(
      "direct_entry_create_vendor",
      [OWNER.auth, OWNER.app, 0, "V_WP1_1", "Vendor Test WP1", "2025-01-01", "Seed vendor", nextKey("cv")],
      ["uuid", "uuid", "integer", "text", "text", "date", "text", "text"],
    );
    const pb = await serviceRpc(
      "partner_account_provision_begin",
      [OWNER.auth, OWNER.app, "VENDOR", "V_WP1_1", "Begin vendor", nextKey("pb")],
      ["uuid", "uuid", "text", "text", "text", "text"],
    );
    const partnerAuth = nextUuid();
    await setup.query("insert into auth.users (id, email) values ($1::uuid, $2)", [
      partnerAuth,
      "vendor.wp1@hrpartner.vn",
    ]);
    const pf = await serviceRpc(
      "partner_account_provision_finalize",
      [OWNER.auth, OWNER.app, "VENDOR", "V_WP1_1", pb.intent_id, pb.intent_token, partnerAuth, null, null, nextKey("pf")],
      ["uuid", "uuid", "text", "text", "uuid", "uuid", "uuid", "text", "timestamptz", "text"],
    );
    PARTNER = { auth: partnerAuth, app: pf.app_user_id };

    await serviceRpc(
      "direct_entry_create_collaborator",
      [OWNER.auth, OWNER.app, 0, "CTV_WP1_1", "Collaborator Test WP1", "Seed ctv", nextKey("cc")],
      ["uuid", "uuid", "integer", "text", "text", "text", "text"],
    );
    PARTNER_CTV = { code: "CTV_WP1_1" };
  });

  after(async () => {
    for (const c of clients) {
      await c.end().catch(() => {});
    }
    if (started && pgCtl && pgData) {
      spawnSync(pgCtl, ["-D", pgData, "-m", "immediate", "stop"], { stdio: "ignore", windowsHide: true });
    }
    if (tmpDir) {
      await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  });

  it("1. Seeds SYSTEM_ADMIN, couples group capabilities, prohibits team groups, and manages direct grants cleanly", async () => {
    const ownerCtx = await serviceRpc("direct_entry_resolve_actor_context", [OWNER.auth], ["uuid"]);
    assert.ok(ownerCtx.capabilities.includes("worker_account_provision"));
    assert.ok(ownerCtx.capabilities.includes("vendor_account_provision"));

    // Team group must reject provisioning capabilities.
    const teamGrpFail = await tryServiceRpc(
      "direct_entry_authz_create_group_admin",
      [
        OWNER.auth,
        OWNER.app,
        "GRP_TEAM_PROV_FAIL",
        "Invalid Team Prov Group",
        "Must fail",
        deptByKey.RECRUITMENT,
        TEAM_A,
        ["worker_account_provision"],
        "[]",
        "Attempt team provision group",
        nextUuid(),
        sha256("team_grp_fail"),
      ],
      ["uuid", "uuid", "text", "text", "text", "uuid", "uuid", "text[]", "jsonb", "text", "uuid", "text"],
    );
    assert.equal(teamGrpFail.ok, false);

    // Non-team department group specifying only worker_account_provision couples both!
    const createKey = nextUuid();
    const createdGrp = await serviceRpc(
      "direct_entry_authz_create_group_admin",
      [
        OWNER.auth,
        OWNER.app,
        "GRP_DEPT_PROV_COUPLED",
        "Dept Provision Coupled",
        "Test coupling",
        deptByKey.RECRUITMENT,
        null,
        ["worker_account_provision"],
        "[]",
        "Create non-team group with coupled cap",
        createKey,
        sha256(`create:${createKey}`),
      ],
      ["uuid", "uuid", "text", "text", "text", "uuid", "uuid", "text[]", "jsonb", "text", "uuid", "text"],
    );
    const grpId = createdGrp.group_id;
    const { rows: grpCapsAfterCreate } = await setup.query(
      `select capability from public.authz_user_group_capabilities
        where group_id = $1::uuid and ended_at is null order by capability`,
      [grpId],
    );
    assert.deepEqual(
      grpCapsAfterCreate.map((r) => r.capability),
      ["vendor_account_provision", "worker_account_provision"],
    );

    // Updating group removing ONLY vendor_account_provision removes BOTH!
    const updKey = nextUuid();
    await serviceRpc(
      "direct_entry_authz_update_group_admin",
      [
        OWNER.auth,
        OWNER.app,
        grpId,
        createdGrp.version,
        "Dept Provision Coupled",
        "Remove pair",
        deptByKey.RECRUITMENT,
        null,
        true,
        ["worker_account_provision", "entry_own"].filter((c) => c === "entry_own"),
        "[]",
        "Update removes one -> removes both",
        updKey,
        sha256(`upd:${updKey}`),
      ],
      [
        "uuid",
        "uuid",
        "uuid",
        "integer",
        "text",
        "text",
        "uuid",
        "uuid",
        "boolean",
        "text[]",
        "jsonb",
        "text",
        "uuid",
        "text",
      ],
    );
    const { rows: grpCapsAfterRemove } = await setup.query(
      `select capability from public.authz_user_group_capabilities
        where group_id = $1::uuid and ended_at is null order by capability`,
      [grpId],
    );
    assert.deepEqual(
      grpCapsAfterRemove.map((r) => r.capability),
      ["entry_own"],
    );

    // Non-admin cannot grant direct capability.
    const nonAdminGrant = await tryServiceRpc(
      "direct_entry_authz_grant_direct_capability_admin",
      [
        STAFF.auth,
        STAFF.app,
        OTHER_USER.app,
        "worker_account_provision",
        "Unauthorized grant",
        nextUuid(),
        sha256("unauth"),
      ],
      ["uuid", "uuid", "uuid", "text", "text", "uuid", "text"],
    );
    assert.equal(nonAdminGrant.ok, false);
    assert.equal(nonAdminGrant.code, "42501");

    // Cannot target partner account with direct capability grant.
    const partnerTargetFail = await tryServiceRpc(
      "direct_entry_authz_grant_direct_capability_admin",
      [
        OWNER.auth,
        OWNER.app,
        PARTNER.app,
        "worker_account_provision",
        "Refuse partner target",
        nextUuid(),
        sha256("refuse_partner"),
      ],
      ["uuid", "uuid", "uuid", "text", "text", "uuid", "text"],
    );
    assert.equal(partnerTargetFail.ok, false);

    // Grant coupled direct capability pair to STAFF (without Full Admin!).
    const gKey = nextUuid();
    const gHash = sha256(`grant:${STAFF.app}:${gKey}`);
    const granted = await serviceRpc(
      "direct_entry_authz_grant_direct_capability_admin",
      [
        OWNER.auth,
        OWNER.app,
        STAFF.app,
        "worker_account_provision",
        "Delegate worker and partner account provisioning",
        gKey,
        gHash,
      ],
      ["uuid", "uuid", "uuid", "text", "text", "uuid", "text"],
    );
    assert.deepEqual(
      [...(granted.granted_capabilities ?? [])].sort(),
      ["vendor_account_provision", "worker_account_provision"],
    );
    assert.deepEqual(
      (granted.direct_grants ?? []).map((g) => g.capability).sort(),
      ["vendor_account_provision", "worker_account_provision"],
    );

    // STAFF list direct capabilities & resolve actor context show both coupled capabilities.
    const listedDirect = await serviceRpc(
      "direct_entry_authz_list_account_direct_capabilities_admin",
      [OWNER.auth, OWNER.app, STAFF.app],
      ["uuid", "uuid", "uuid"],
    );
    assert.equal(listedDirect.direct_grants.length, 2);

    const staffCtx = await serviceRpc("direct_entry_resolve_actor_context", [STAFF.auth], ["uuid"]);
    assert.ok(staffCtx.capabilities.includes("worker_account_provision"));
    assert.ok(staffCtx.capabilities.includes("vendor_account_provision"));

    // Non-admin STAFF can now read vendor catalog + preflight + provision VENDOR account,
    // while COLLABORATOR (CTV) catalog & provisioning remain forbidden to non-admin STAFF!
    const preflight = await serviceRpc(
      "partner_account_preflight_conflicts_admin",
      [STAFF.auth, STAFF.app],
      ["uuid", "uuid"],
    );
    assert.ok(preflight);

    const vendorList = await serviceRpc(
      "direct_entry_list_vendors_admin",
      [STAFF.auth, STAFF.app],
      ["uuid", "uuid"],
    );
    assert.ok(Array.isArray(vendorList.vendors) && vendorList.vendors.length >= 1);

    // Non-admin STAFF provisions VENDOR V_WP1_STAFF cleanly.
    await serviceRpc(
      "direct_entry_create_vendor",
      [OWNER.auth, OWNER.app, 0, "V_WP1_STAFF", "Vendor For Staff Provision", "2025-01-01", "Seed vendor", nextKey("cv_staff")],
      ["uuid", "uuid", "integer", "text", "text", "date", "text", "text"],
    );
    const vendorBegin = await serviceRpc(
      "partner_account_provision_begin",
      [STAFF.auth, STAFF.app, "VENDOR", "V_WP1_STAFF", "Non-admin staff provisions VENDOR", nextKey("staff_v_beg")],
      ["uuid", "uuid", "text", "text", "text", "text"],
    );
    assert.ok(vendorBegin.intent_id);
    const vendorStaffAuth = nextUuid();
    await setup.query("insert into auth.users (id, email) values ($1::uuid, $2)", [vendorStaffAuth, "vendor.staff.wp1@hrpartner.vn"]);
    const vendorFin = await serviceRpc(
      "partner_account_provision_finalize",
      [
        STAFF.auth,
        STAFF.app,
        "VENDOR",
        "V_WP1_STAFF",
        vendorBegin.intent_id,
        vendorBegin.intent_token,
        vendorStaffAuth,
        null,
        null,
        nextKey("staff_v_fin"),
      ],
      ["uuid", "uuid", "text", "text", "uuid", "uuid", "uuid", "text", "timestamptz", "text"],
    );
    assert.equal(vendorFin.account_state, "ACTIVE");

    // Non-admin STAFF MUST BE DENIED (42501) on COLLABORATOR catalog reads & provisioning!
    for (const [fn, args, casts] of [
      ["direct_entry_list_collaborators_admin", [STAFF.auth, STAFF.app], ["uuid", "uuid"]],
      ["direct_entry_get_collaborator_admin", [STAFF.auth, STAFF.app, PARTNER_CTV.code], ["uuid", "uuid", "text"]],
      ["partner_account_provision_begin", [STAFF.auth, STAFF.app, "COLLABORATOR", PARTNER_CTV.code, "Staff must NOT provision CTV", nextKey("staff_ctv_deny")], ["uuid", "uuid", "text", "text", "text", "text"]],
    ]) {
      const deniedCtv = await tryServiceRpc(fn, args, casts);
      assert.equal(deniedCtv.ok, false, `Non-admin STAFF must be denied on ${fn}`);
      assert.equal(deniedCtv.code, "42501");
    }

    // Full Admin OWNER begins CTV provision -> non-admin STAFF MUST ALSO be denied on finalize!
    const ctvBegin = await serviceRpc(
      "partner_account_provision_begin",
      [OWNER.auth, OWNER.app, "COLLABORATOR", PARTNER_CTV.code, "Full admin provisions CTV", nextKey("owner_ctv")],
      ["uuid", "uuid", "text", "text", "text", "text"],
    );
    assert.ok(ctvBegin.intent_id);
    const ctvAuth = nextUuid();
    await setup.query("insert into auth.users (id, email) values ($1::uuid, $2)", [ctvAuth, "ctv.wp1@hrpartner.vn"]);

    const staffCtvFinDenied = await tryServiceRpc(
      "partner_account_provision_finalize",
      [
        STAFF.auth,
        STAFF.app,
        "COLLABORATOR",
        PARTNER_CTV.code,
        ctvBegin.intent_id,
        ctvBegin.intent_token,
        ctvAuth,
        null,
        null,
        nextKey("staff_ctv_fin_deny"),
      ],
      ["uuid", "uuid", "text", "text", "uuid", "uuid", "uuid", "text", "timestamptz", "text"],
    );
    assert.equal(staffCtvFinDenied.ok, false, "Non-admin STAFF must be denied on COLLABORATOR finalize");
    assert.equal(staffCtvFinDenied.code, "42501");

    // Full Admin OWNER completes COLLABORATOR finalize cleanly!
    const ctvFin = await serviceRpc(
      "partner_account_provision_finalize",
      [
        OWNER.auth,
        OWNER.app,
        "COLLABORATOR",
        PARTNER_CTV.code,
        ctvBegin.intent_id,
        ctvBegin.intent_token,
        ctvAuth,
        null,
        null,
        nextKey("owner_ctv_fin"),
      ],
      ["uuid", "uuid", "text", "text", "uuid", "uuid", "uuid", "text", "timestamptz", "text"],
    );
    assert.equal(ctvFin.account_state, "ACTIVE");
  });

  it("2. Provisions worker account with leading-zero CCCD, supports crash-resume, links 2nd episode without duplicate Auth user, and enforces 4-way isolation", async () => {
    const cccdRaw = "001 095-000.001";
    const cccdNormalized = "001095000001";
    const cccdSecond = "001095000002";

    const ep1 = await seedEntry({ cccd: cccdNormalized, displayName: "Nguyễn Văn A" });
    const ep2 = await seedEntry({
      cccd: cccdNormalized,
      displayName: "Nguyễn Văn A",
      projectId: PRJ_B,
      firstWorkDate: "2026-10-15",
    });

    // Give OTHER_USER entry_own only so OTHER_USER can call get_entry_status on own entry, not provision.
    await setup.query(
      `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
       values ($1::uuid, $2::uuid, 'Own Entry Reader', true, true, 1)
       on conflict (app_user_id) do nothing`,
      [OTHER_USER.app, OTHER_USER.auth],
    );
    const epOwn = await seedEntry({
      cccd: "001095000099",
      displayName: "Creator Own Entry",
      createdByAppUserId: OTHER_USER.app,
    });
    // Grant entry_own via direct_entry_authz_create_group_admin + assign.
    const ownGrpKey = nextUuid();
    const ownGrp = await serviceRpc(
      "direct_entry_authz_create_group_admin",
      [
        OWNER.auth,
        OWNER.app,
        "GRP_OWN_READER",
        "Own Reader",
        "Entry own reader",
        deptByKey.RECRUITMENT,
        null,
        ["entry_own"],
        "[]",
        "Create entry_own group",
        ownGrpKey,
        sha256(`own_grp:${ownGrpKey}`),
      ],
      ["uuid", "uuid", "text", "text", "text", "uuid", "uuid", "text[]", "jsonb", "text", "uuid", "text"],
    );
    const assignOwnKey = nextUuid();
    await serviceRpc(
      "direct_entry_authz_assign_group_member_admin",
      [
        OWNER.auth,
        OWNER.app,
        OTHER_USER.app,
        ownGrp.group_id,
        1,
        "Assign own reader",
        assignOwnKey,
        sha256(`assign:${assignOwnKey}`),
      ],
      ["uuid", "uuid", "uuid", "uuid", "integer", "text", "uuid", "text"],
    );

    const statusOwn = await serviceRpc(
      "worker_account_get_entry_status",
      [OTHER_USER.auth, OTHER_USER.app, epOwn.entryId],
      ["uuid", "uuid", "uuid"],
    );
    assert.equal(statusOwn.ui_state, "NOT_CREATED");
    assert.equal(statusOwn.cccd_masked, "********0099");
    assert.equal(JSON.stringify(statusOwn).includes("001095000099"), false);

    // Unprivileged OTHER_USER cannot call get_entry_status on ep1 or provision_begin.
    const forbiddenStatus = await tryServiceRpc(
      "worker_account_get_entry_status",
      [OTHER_USER.auth, OTHER_USER.app, ep1.entryId],
      ["uuid", "uuid", "uuid"],
    );
    assert.equal(forbiddenStatus.ok, false);
    assert.equal(forbiddenStatus.code, "42501");

    const forbiddenBegin = await tryServiceRpc(
      "worker_account_provision_begin",
      [OTHER_USER.auth, OTHER_USER.app, epOwn.entryId, 1, "Cannot provision", nextKey("no_perm")],
      ["uuid", "uuid", "uuid", "integer", "text", "text"],
    );
    assert.equal(forbiddenBegin.ok, false);
    assert.equal(forbiddenBegin.code, "42501");

    // Stale entry version -> PT409.
    const staleVer = await tryServiceRpc(
      "worker_account_provision_begin",
      [STAFF.auth, STAFF.app, ep1.entryId, 99, "Stale version", nextKey("stale")],
      ["uuid", "uuid", "uuid", "integer", "text", "text"],
    );
    assert.equal(staleVer.ok, false);
    assert.equal(staleVer.code, "PT409");

    // STAFF begins provisioning ep1 -> PROVISION_AUTH + synthetic internal_login_code.
    const begin1 = await serviceRpc(
      "worker_account_provision_begin",
      [STAFF.auth, STAFF.app, ep1.entryId, 1, "Provision Nguyen Van A", nextKey("wb1")],
      ["uuid", "uuid", "uuid", "integer", "text", "text"],
    );
    assert.equal(begin1.mode, "PROVISION_AUTH");
    assert.equal(begin1.resumed, false);
    assert.match(begin1.internal_login_code, /^nld_[a-f0-9]{32}$/);

    // Crash-recovery resume: calling begin again before finalize returns resumed: true with same intent!
    const begin1Resume = await serviceRpc(
      "worker_account_provision_begin",
      [STAFF.auth, STAFF.app, ep1.entryId, 1, "Resume after auth/db crash", nextKey("wb1_resume")],
      ["uuid", "uuid", "uuid", "integer", "text", "text"],
    );
    assert.equal(begin1Resume.mode, "PROVISION_AUTH");
    assert.equal(begin1Resume.resumed, true);
    assert.equal(begin1Resume.intent_id, begin1.intent_id);
    assert.equal(begin1Resume.intent_token, begin1.intent_token);
    assert.equal(begin1Resume.internal_login_code, begin1.internal_login_code);

    // Unfinalized (PROVISIONING) accounts do not resolve for login yet.
    const unresolvedBeforeFinalize = await serviceRpc(
      "worker_account_resolve_login_identifier",
      [cccdRaw],
      ["text"],
    );
    assert.equal(unresolvedBeforeFinalize.found, false);

    // Finalize provisioning for ep1.
    const workerAuth = nextUuid();
    await setup.query("insert into auth.users (id, email) values ($1::uuid, $2)", [
      workerAuth,
      `${begin1.internal_login_code}@worker.hrpartner.local`,
    ]);
    const fin1 = await serviceRpc(
      "worker_account_provision_finalize",
      [STAFF.auth, STAFF.app, ep1.entryId, begin1.intent_id, begin1.intent_token, workerAuth, nextKey("wf1")],
      ["uuid", "uuid", "uuid", "uuid", "uuid", "uuid", "text"],
    );
    assert.equal(fin1.account_state, "ACTIVE");
    assert.ok(fin1.link_id);

    // Once ACTIVE, resolve login identifier preserves leading zero & strips formatting.
    const resolvedLogin = await serviceRpc("worker_account_resolve_login_identifier", [cccdRaw], ["text"]);
    assert.equal(resolvedLogin.found, true);
    assert.equal(resolvedLogin.account_state, "ACTIVE");
    assert.equal(resolvedLogin.internal_login_code, begin1.internal_login_code);
    const workerId = fin1.worker_account_id;
    const workerAppId = fin1.app_user_id;

    // 2nd episode with same CCCD (001095000001) links cleanly as ALREADY_ACTIVE without creating a 2nd account!
    const begin2 = await serviceRpc(
      "worker_account_provision_begin",
      [STAFF.auth, STAFF.app, ep2.entryId, 1, "Link 2nd episode to existing worker", nextKey("wb2")],
      ["uuid", "uuid", "uuid", "integer", "text", "text"],
    );
    assert.equal(begin2.mode, "ALREADY_ACTIVE");
    assert.equal(begin2.worker_account_id, workerId);
    assert.ok(begin2.link_id);

    const { rows: countRows } = await setup.query(
      "select count(*)::int as cnt from public.worker_accounts where cccd_normalized = $1",
      [cccdNormalized],
    );
    assert.equal(countRows[0].cnt, 1);

    // Real 2-connection PG concurrency race on a fresh CCCD (2 different entries, same CCCD).
    const epRace1 = await seedEntry({ cccd: cccdSecond, displayName: "Trần Thị Race", projectId: PRJ_A });
    const epRace2 = await seedEntry({ cccd: cccdSecond, displayName: "Trần Thị Race", projectId: PRJ_B });
    const c1 = await connect(port, "race-conn-1");
    const c2 = await connect(port, "race-conn-2");
    clients.push(c1, c2);
    const [r1, r2] = await Promise.all([
      tryServiceRpc(
        "worker_account_provision_begin",
        [STAFF.auth, STAFF.app, epRace1.entryId, 1, "Race 1", nextKey("race1")],
        ["uuid", "uuid", "uuid", "integer", "text", "text"],
        c1,
      ),
      tryServiceRpc(
        "worker_account_provision_begin",
        [STAFF.auth, STAFF.app, epRace2.entryId, 1, "Race 2", nextKey("race2")],
        ["uuid", "uuid", "uuid", "integer", "text", "text"],
        c2,
      ),
    ]);
    // Both serialize via advisory lock: one gets resumed=false, the other sees the unresolved intent and returns resumed=true with the SAME worker_account_id & intent!
    assert.equal(r1.ok, true);
    assert.equal(r2.ok, true);
    assert.equal(r1.data.worker_account_id, r2.data.worker_account_id);
    assert.equal(r1.data.intent_id, r2.data.intent_id);
    assert.equal(r1.data.intent_token, r2.data.intent_token);
    assert.equal(r1.data.internal_login_code, r2.data.internal_login_code);
    assert.deepEqual([r1.data.resumed, r2.data.resumed].sort(), [false, true]);
    const { rows: raceAccCount } = await setup.query(
      "select count(*)::int as cnt from public.worker_accounts where cccd_normalized = $1",
      [cccdSecond],
    );
    assert.equal(raceAccCount[0].cnt, 1);

    // Finalizing the creator entry promotes the single account to ACTIVE, and linking the 2nd episode hits ALREADY_ACTIVE!
    const creatorEntryId = r2.data.resumed === false ? epRace2.entryId : epRace1.entryId;
    const otherEntryId = creatorEntryId === epRace1.entryId ? epRace2.entryId : epRace1.entryId;
    const raceAuth = nextUuid();
    await setup.query("insert into auth.users (id, email) values ($1::uuid, $2)", [
      raceAuth,
      `${r1.data.internal_login_code}@worker.hrpartner.local`,
    ]);
    const finRace = await serviceRpc(
      "worker_account_provision_finalize",
      [
        STAFF.auth,
        STAFF.app,
        creatorEntryId,
        r1.data.intent_id,
        r1.data.intent_token,
        raceAuth,
        nextKey("race_fin"),
      ],
      ["uuid", "uuid", "uuid", "uuid", "uuid", "uuid", "text"],
    );
    assert.equal(finRace.account_state, "ACTIVE");
    const linkOtherRace = await serviceRpc(
      "worker_account_provision_begin",
      [STAFF.auth, STAFF.app, otherEntryId, 1, "Link other race entry", nextKey("race_link2")],
      ["uuid", "uuid", "uuid", "integer", "text", "text"],
    );
    assert.equal(linkOtherRace.mode, "ALREADY_ACTIVE");
    assert.equal(linkOtherRace.worker_account_id, finRace.worker_account_id);

    // 4-way actor isolation checks on active worker account!
    const workerCtx = await serviceRpc("direct_entry_resolve_actor_context", [workerAuth], ["uuid"]);
    assert.deepEqual(workerCtx.capabilities, []);
    assert.deepEqual(workerCtx.team_scope_grants, []);
    assert.deepEqual(workerCtx.all_scope_grants, []);
    assert.deepEqual(workerCtx.effective_grants, []);
    assert.equal(workerCtx.partner_account ?? null, null);
    assert.equal(workerCtx.worker_account.worker_account_id, workerId);
    assert.equal(workerCtx.worker_account.cccd_masked, "********0001");
    assert.equal(workerCtx.worker_account.verified_episode_count, 2);
    const serializedCtx = JSON.stringify(workerCtx);
    assert.equal(serializedCtx.includes(cccdNormalized), false, "actor context must NEVER expose raw CCCD");
    assert.equal(serializedCtx.includes(begin1.internal_login_code), false, "actor context must NEVER expose internal_login_code");

    for (const [fnName, args, casts] of [
      ["direct_entry_assert_actor_mapping", [workerAuth, workerAppId], ["uuid", "uuid"]],
      ["direct_entry_assert_actor_external_account_provisioner", [workerAuth, workerAppId], ["uuid", "uuid"]],
      ["work_report_assert_actor", [workerAuth, workerAppId], ["uuid", "uuid"]],
      ["partner__internal_assert_partner_session", [workerAuth, workerAppId], ["uuid", "uuid"]],
    ]) {
      const iso = await tryServiceRpc(fnName, args, casts);
      assert.equal(iso.ok, false, `${fnName} must reject worker accounts`);
      assert.equal(iso.code, "42501");
    }

    const assignWorkerToGroup = await tryServiceRpc(
      "direct_entry_authz_assign_group_member_admin",
      [
        OWNER.auth,
        OWNER.app,
        workerAppId,
        ownGrp.group_id,
        1,
        "Cannot add worker to permission group",
        nextUuid(),
        sha256("forbid_worker_grp"),
      ],
      ["uuid", "uuid", "uuid", "uuid", "integer", "text", "uuid", "text"],
    );
    assert.equal(assignWorkerToGroup.ok, false);
    assert.equal(assignWorkerToGroup.code, "42501");

    // Cleanup direct provisioner grant via revoke_direct_capability_admin verifies revocation removes BOTH.
    const revKey = nextUuid();
    const revoked = await serviceRpc(
      "direct_entry_authz_revoke_direct_capability_admin",
      [
        OWNER.auth,
        OWNER.app,
        STAFF.app,
        "vendor_account_provision",
        "Revoke direct provisioning pair",
        revKey,
        sha256(`rev:${revKey}`),
      ],
      ["uuid", "uuid", "uuid", "text", "text", "uuid", "text"],
    );
    assert.deepEqual(revoked.direct_grants, []);
    const staffCtxAfterRev = await serviceRpc("direct_entry_resolve_actor_context", [STAFF.auth], ["uuid"]);
    assert.equal(staffCtxAfterRev.capabilities.includes("worker_account_provision"), false);
    assert.equal(staffCtxAfterRev.capabilities.includes("vendor_account_provision"), false);
  });

  it("3. Handles reconciliation conflicts, direct_entries auto-revocation, reconcile_entry_link, and correct_cccd_admin", async () => {
    const cccdConf = "002095000100";
    const epMissing = await seedEntry({ cccd: null, displayName: "Missing CCCD" });
    const epInvalid = await seedEntry({ cccd: "012345678", displayName: "Legacy CMND 9 Digits" });

    assert.equal(
      (await serviceRpc("worker_account_get_entry_status", [OWNER.auth, OWNER.app, epMissing.entryId], ["uuid", "uuid", "uuid"]))
        .ui_state,
      "NEEDS_RECONCILIATION",
    );
    assert.ok(
      (
        await serviceRpc(
          "worker_account_get_entry_status",
          [OWNER.auth, OWNER.app, epInvalid.entryId],
          ["uuid", "uuid", "uuid"],
        )
      ).reconciliation_reasons.includes("INVALID_CCCD"),
    );

    // R3 root-profile eligibility: same canonical VERIFIED profile across different historical
    // display_name / DOB / same-project ON episodes is ELIGIBLE (no legacy entry conflicts).
    const epC1 = await seedEntry({
      cccd: cccdConf,
      displayName: "Lê Văn Một",
      birthDate: "1994-01-01",
      projectId: PRJ_A,
    });
    const epC2 = await seedEntry({
      cccd: cccdConf,
      displayName: "Lê Văn Hai",
      birthDate: "1994-02-02",
      projectId: PRJ_A,
    });
    assert.equal(epC1.workerId, epC2.workerId);

    const stConf = await serviceRpc(
      "worker_account_get_entry_status",
      [OWNER.auth, OWNER.app, epC1.entryId],
      ["uuid", "uuid", "uuid"],
    );
    assert.equal(stConf.ui_state, "NOT_CREATED");
    assert.deepEqual(stConf.reconciliation_reasons, []);

    // Unlinked entry and LEGACY_UNVERIFIED profile still block provisioning via root-profile eligibility.
    const epUnlinked = await seedEntry({
      cccd: "002095000101",
      displayName: "Chưa Link Hồ Sơ",
      linkProfile: false,
    });
    const stUnlinked = await serviceRpc(
      "worker_account_get_entry_status",
      [OWNER.auth, OWNER.app, epUnlinked.entryId],
      ["uuid", "uuid", "uuid"],
    );
    assert.equal(stUnlinked.ui_state, "NEEDS_RECONCILIATION");
    assert.ok(stUnlinked.reconciliation_reasons.includes("PROFILE_NOT_LINKED"));

    const beginUnlinkedFail = await tryServiceRpc(
      "worker_account_provision_begin",
      [OWNER.auth, OWNER.app, epUnlinked.entryId, 1, "Should block", nextKey("conf_blk")],
      ["uuid", "uuid", "uuid", "integer", "text", "text"],
    );
    assert.equal(beginUnlinkedFail.ok, false);

    const epPendingProf = await seedEntry({
      cccd: "002095000102",
      displayName: "Hồ Sơ Chưa Xác Minh",
      profileStatus: "LEGACY_UNVERIFIED",
    });
    const stPendingProf = await serviceRpc(
      "worker_account_get_entry_status",
      [OWNER.auth, OWNER.app, epPendingProf.entryId],
      ["uuid", "uuid", "uuid"],
    );
    assert.equal(stPendingProf.ui_state, "NEEDS_RECONCILIATION");
    assert.ok(stPendingProf.reconciliation_reasons.includes("PROFILE_NOT_VERIFIED"));

    // Test sync trigger auto-revocation + VERIFY_LINK + correct_cccd_admin on a clean pair.
    const oldCccd = "003095000200";
    const newCccd = "003095000299";
    const epA = await seedEntry({ cccd: oldCccd, displayName: "Phạm Thị Clean", projectId: PRJ_A });
    const epB = await seedEntry({ cccd: oldCccd, displayName: "Phạm Thị Clean", projectId: PRJ_B });

    const bA = await serviceRpc(
      "worker_account_provision_begin",
      [OWNER.auth, OWNER.app, epA.entryId, 1, "Prov Clean A", nextKey("clean_ba")],
      ["uuid", "uuid", "uuid", "integer", "text", "text"],
    );
    const authClean = nextUuid();
    await setup.query("insert into auth.users (id, email) values ($1::uuid, $2)", [
      authClean,
      `${bA.internal_login_code}@worker.hrpartner.local`,
    ]);
    const fA = await serviceRpc(
      "worker_account_provision_finalize",
      [OWNER.auth, OWNER.app, epA.entryId, bA.intent_id, bA.intent_token, authClean, nextKey("clean_fa")],
      ["uuid", "uuid", "uuid", "uuid", "uuid", "uuid", "text"],
    );
    await serviceRpc(
      "worker_account_provision_begin",
      [OWNER.auth, OWNER.app, epB.entryId, 1, "Link Clean B", nextKey("clean_bb")],
      ["uuid", "uuid", "uuid", "integer", "text", "text"],
    );

    // Mutate epB CCCD in direct_entries -> trigger auto-revokes VERIFIED link!
    await setup.query(
      `update public.direct_entries
          set worker_details = jsonb_set(worker_details, '{national_id,value}', '"999000111222"'::jsonb),
              version = version + 1
        where entry_id = $1::uuid`,
      [epB.entryId],
    );
    const stBRevoked = await serviceRpc(
      "worker_account_get_entry_status",
      [OWNER.auth, OWNER.app, epB.entryId],
      ["uuid", "uuid", "uuid"],
    );
    assert.equal(stBRevoked.links[0].link_state, "REVOKED");
    assert.equal(stBRevoked.links[0].revocation_reason, "ENTRY_CCCD_MISMATCH");

    // Restore epB CCCD back to oldCccd, then call VERIFY_LINK -> re-verifies clean link!
    await setup.query(
      `update public.direct_entries
          set worker_details = jsonb_set(worker_details, '{national_id,value}', $2::jsonb),
              version = version + 1
        where entry_id = $1::uuid`,
      [epB.entryId, JSON.stringify(oldCccd)],
    );
    const verifiedAgain = await serviceRpc(
      "worker_account_reconcile_entry_link",
      [
        OWNER.auth,
        OWNER.app,
        epB.entryId,
        "VERIFY_LINK",
        3,
        true,
        fA.worker_account_id,
        "CCCD restored and re-verified",
        nextKey("rec_verify"),
      ],
      ["uuid", "uuid", "uuid", "text", "integer", "boolean", "uuid", "text", "text"],
    );
    assert.equal(verifiedAgain.link_state, "VERIFIED");

    // Now correct_cccd_admin moves worker + BOTH verified episodes to newCccd keeping BOTH VERIFIED!
    const corrected = await serviceRpc(
      "worker_account_correct_cccd_admin",
      [OWNER.auth, OWNER.app, fA.worker_account_id, newCccd, "Typo correction across entries", nextKey("corr")],
      ["uuid", "uuid", "uuid", "text", "text", "text"],
    );
    assert.equal(corrected.cccd_masked, "********0299");
    const { rows: linksAfterCorr } = await setup.query(
      `select l.link_state, l.verified_cccd_snapshot, e.worker_details->'national_id'->>'value' as entry_cccd
         from public.worker_account_entry_links l
         join public.direct_entries e on e.entry_id = l.entry_id
        where l.worker_account_id = $1::uuid and l.link_state = 'VERIFIED'`,
      [fA.worker_account_id],
    );
    assert.equal(linksAfterCorr.length, 2);
    for (const r of linksAfterCorr) {
      assert.equal(r.verified_cccd_snapshot, newCccd);
      assert.equal(r.entry_cccd, newCccd);
    }

    // Soft-delete epB -> trigger auto-revokes epB link with ENTRY_DELETED!
    await setup.query(
      `update public.direct_entries
          set deleted_at = clock_timestamp(), version = version + 1
        where entry_id = $1::uuid`,
      [epB.entryId],
    );
    const { rows: [epBLinkAfterDel] } = await setup.query(
      `select link_state, revocation_reason from public.worker_account_entry_links
        where entry_id = $1::uuid order by created_at desc limit 1`,
      [epB.entryId],
    );
    assert.equal(epBLinkAfterDel.link_state, "REVOKED");
    assert.equal(epBLinkAfterDel.revocation_reason, "ENTRY_DELETED");
  });

  it("4. Enforces lock/unlock, password reset session revocation, worker_portal_* reads, and masked events", async () => {
    const rawCccd = "004095000333";
    const epActive = await seedEntry({ cccd: rawCccd, displayName: "Hoàng Văn Portal", projectId: PRJ_A });
    const epRevoked = await seedEntry({ cccd: rawCccd, displayName: "Hoàng Văn Portal", projectId: PRJ_B });

    const beg = await serviceRpc(
      "worker_account_provision_begin",
      [OWNER.auth, OWNER.app, epActive.entryId, 1, "Prov Portal", nextKey("p_b")],
      ["uuid", "uuid", "uuid", "integer", "text", "text"],
    );
    const authSub = nextUuid();
    await setup.query("insert into auth.users (id, email) values ($1::uuid, $2)", [
      authSub,
      `${beg.internal_login_code}@worker.hrpartner.local`,
    ]);
    const fin = await serviceRpc(
      "worker_account_provision_finalize",
      [OWNER.auth, OWNER.app, epActive.entryId, beg.intent_id, beg.intent_token, authSub, nextKey("p_f")],
      ["uuid", "uuid", "uuid", "uuid", "uuid", "uuid", "text"],
    );
    await serviceRpc(
      "worker_account_provision_begin",
      [OWNER.auth, OWNER.app, epRevoked.entryId, 1, "Link 2nd", nextKey("p_b2")],
      ["uuid", "uuid", "uuid", "integer", "text", "text"],
    );
    // Revoke 2nd link manually so list_episodes only exposes epActive!
    await serviceRpc(
      "worker_account_reconcile_entry_link",
      [OWNER.auth, OWNER.app, epRevoked.entryId, "REVOKE_LINK", 1, false, fin.worker_account_id, "Manual revoke", nextKey("p_rev")],
      ["uuid", "uuid", "uuid", "text", "integer", "boolean", "uuid", "text", "text"],
    );

    const oldSess = await seedSession(authSub, "2026-01-01T00:00:00Z");
    const freshSess = await seedSession(authSub, null);

    // Old session created before session_revoked_before fails; fresh session succeeds.
    const oldCheck = await serviceRpc("worker_account_verify_session", [authSub, oldSess], ["uuid", "uuid"]);
    assert.equal(oldCheck.ok, false);
    const freshCheck = await serviceRpc("worker_account_verify_session", [authSub, freshSess], ["uuid", "uuid"]);
    assert.equal(freshCheck.ok, true);
    assert.equal(freshCheck.is_worker, true);

    // Worker reads profile, episode list (only 1 verified non-revoked), and episode detail.
    const profile = await serviceRpc("worker_portal_get_profile", [authSub, fin.app_user_id], ["uuid", "uuid"]);
    assert.equal(profile.cccd_masked, "********0333");
    assert.equal(profile.must_change_password, false);
    assert.equal(profile.password_changed_at, null);
    assert.equal(profile.verified_episode_count, 1);

    // Seed confidential payment & future-dated OFF event + past OFF with leave_reason_text check:
    // 1) Payment row exists on epActive -> MUST NOT leak into worker_portal_get_episode_detail!
    await setup.query(
      `insert into public.direct_entry_banks (bank_id, display_name, active, version)
       values ('VCB_WP1', 'Vietcombank WP1', true, 1)
       on conflict (bank_id) do nothing`,
    );
    await setup.query(
      `insert into public.direct_entry_payments (entry_id, state, account_number, bank_id, account_holder_name)
       values ($1::uuid, 'provided', '012345678999', 'VCB_WP1', 'PHAM VAN C')`,
      [epActive.entryId],
    );

    // 2) Add a future-dated OFF event (effective_date = today_vn + 5 days) ->
    // list & detail MUST still report employment_status = 'ON' today and hide leave_reason_text!
    const { rows: [futureReason] } = await setup.query(
      `insert into public.direct_entry_restricted_reasons (actor_user_id, reason_text)
       values ($1::uuid, 'Future planned resignation')
       returning reason_id::text as id`,
      [OWNER.app],
    );
    await setup.query(
      "alter table public.direct_entry_employment_status_events disable trigger direct_entry_status_date_check",
    );
    await setup.query(
      `insert into public.direct_entry_employment_status_events (
         entry_id, status, effective_date, leave_date, leave_reason_text,
         version, actor_user_id, reason_id, supersedes_event_id
       ) values (
         $1::uuid, 'OFF',
         public.direct_entry_authorization_date() + 5,
         public.direct_entry_authorization_date() + 5,
         'Confidential reason must not leak',
         2, $2::uuid, $3::uuid, null
       )`,
      [epActive.entryId, OWNER.app, futureReason.id],
    );
    await setup.query(
      "alter table public.direct_entry_employment_status_events enable trigger direct_entry_status_date_check",
    );

    const episodes = await serviceRpc(
      "worker_portal_list_episodes",
      [authSub, fin.app_user_id, 1, 20],
      ["uuid", "uuid", "integer", "integer"],
    );
    assert.equal(episodes.total, 1);
    assert.equal(episodes.episodes[0].entry_id, epActive.entryId);
    assert.equal(episodes.episodes[0].employment_status, "ON", "Future OFF must not mark worker OFF today");
    assert.equal(episodes.episodes[0].leave_date, null);

    const detail = await serviceRpc(
      "worker_portal_get_episode_detail",
      [authSub, fin.app_user_id, epActive.entryId],
      ["uuid", "uuid", "uuid"],
    );
    assert.equal(detail.entry_id, epActive.entryId);
    assert.equal(detail.employment_status, "ON");
    assert.equal(detail.leave_date, null);
    assert.equal(detail.phone_masked, "******5678");
    assert.equal(detail.address_masked, "***, VN");
    assert.equal("phone" in detail, false, "Raw phone must not be returned");
    assert.equal("address" in detail, false, "Raw address must not be returned");
    assert.equal("payment" in detail, false, "Payment/bank info must not be returned in Phase 1");
    assert.equal("documents" in detail, false, "Documents must not be returned in Phase 1");
    assert.equal(detail.employment_status_history.length, 1);
    for (const histItem of detail.employment_status_history) {
      assert.equal("leave_reason_text" in histItem, false, "leave_reason_text must not be returned");
      assert.equal(histItem.status, "ON");
    }

    const revokedDetailFail = await tryServiceRpc(
      "worker_portal_get_episode_detail",
      [authSub, fin.app_user_id, epRevoked.entryId],
      ["uuid", "uuid", "uuid"],
    );
    assert.equal(revokedDetailFail.ok, false);

    // Mark password changed clears must_change_password.
    const pwdChanged = await serviceRpc(
      "worker_account_mark_password_changed",
      [authSub, fin.app_user_id],
      ["uuid", "uuid"],
    );
    assert.equal(pwdChanged.must_change_password, false);
    assert.ok(pwdChanged.password_changed_at);

    // Lock account -> blocks portal RPCs & verify_session; unlock restores access.
    await serviceRpc(
      "worker_account_set_locked_admin",
      [OWNER.auth, OWNER.app, fin.worker_account_id, true, "Security lock", nextKey("lock")],
      ["uuid", "uuid", "uuid", "boolean", "text", "text"],
    );
    assert.equal((await serviceRpc("worker_account_verify_session", [authSub, freshSess], ["uuid", "uuid"])).ok, false);
    assert.equal(
      (await tryServiceRpc("worker_portal_get_profile", [authSub, fin.app_user_id], ["uuid", "uuid"])).ok,
      false,
    );

    await serviceRpc(
      "worker_account_set_locked_admin",
      [OWNER.auth, OWNER.app, fin.worker_account_id, false, "Unlock account", nextKey("unlock")],
      ["uuid", "uuid", "uuid", "boolean", "text", "text"],
    );
    // Old session from before lock still revoked; new session succeeds.
    assert.equal((await serviceRpc("worker_account_verify_session", [authSub, freshSess], ["uuid", "uuid"])).ok, false);
    const postUnlockSess = await seedSession(authSub, null);
    assert.equal((await serviceRpc("worker_account_verify_session", [authSub, postUnlockSess], ["uuid", "uuid"])).ok, true);

    // Two-phase password reset admin: Reset #1 (begin + finalize APPLIED), Reset #2, then delayed replay of Reset #1!
    const rstKey1 = nextKey("rst1");
    const rstBegin1 = await serviceRpc(
      "worker_account_password_reset_begin",
      [OWNER.auth, OWNER.app, fin.worker_account_id, "Admin password reset 1", rstKey1],
      ["uuid", "uuid", "uuid", "text", "text"],
    );
    assert.equal(rstBegin1.mode, "RESET_AUTH");
    assert.equal(rstBegin1.replayed, false);
    assert.ok(rstBegin1.intent_id);

    // While Reset #1 is IN_FLIGHT, a second competing reset key MUST fail with PT409 WORKER_PASSWORD_RESET_IN_FLIGHT!
    const overlappingRst = await tryServiceRpc(
      "worker_account_password_reset_begin",
      [OWNER.auth, OWNER.app, fin.worker_account_id, "Overlapping reset", nextKey("rst_overlap")],
      ["uuid", "uuid", "uuid", "text", "text"],
    );
    assert.equal(overlappingRst.ok, false);
    assert.equal(overlappingRst.code, "PT409");

    const rstFin1 = await serviceRpc(
      "worker_account_password_reset_finalize",
      [
        OWNER.auth,
        OWNER.app,
        fin.worker_account_id,
        rstBegin1.intent_id,
        rstBegin1.intent_token,
        "APPLIED",
        null,
        rstKey1,
      ],
      ["uuid", "uuid", "uuid", "uuid", "uuid", "text", "text", "text"],
    );
    assert.equal(rstFin1.outcome, "APPLIED");

    assert.equal((await serviceRpc("worker_account_verify_session", [authSub, postUnlockSess], ["uuid", "uuid"])).ok, false);
    const postResetSess = await seedSession(authSub, null);
    const afterResetCheck = await serviceRpc("worker_account_verify_session", [authSub, postResetSess], ["uuid", "uuid"]);
    assert.equal(afterResetCheck.ok, true);
    const profileAfterReset = await serviceRpc("worker_portal_get_profile", [authSub, fin.app_user_id], ["uuid", "uuid"]);
    assert.equal(profileAfterReset.must_change_password, false);

    // Reset #2 advances version & session_revoked_before again.
    const rstKey2 = nextKey("rst2");
    const rstBegin2 = await serviceRpc(
      "worker_account_password_reset_begin",
      [OWNER.auth, OWNER.app, fin.worker_account_id, "Admin password reset 2", rstKey2],
      ["uuid", "uuid", "uuid", "text", "text"],
    );
    const rstFin2 = await serviceRpc(
      "worker_account_password_reset_finalize",
      [OWNER.auth, OWNER.app, fin.worker_account_id, rstBegin2.intent_id, rstBegin2.intent_token, "APPLIED", null, rstKey2],
      ["uuid", "uuid", "uuid", "uuid", "uuid", "text", "text", "text"],
    );
    assert.equal(rstFin2.version, rstFin1.version + 1);

    // Delayed replay of Reset #1 MUST return mode = 'ALREADY_APPLIED', replayed = true with Reset #1's snapshot
    // and MUST NOT advance version or overwrite Reset #2!
    const rstReplay1 = await serviceRpc(
      "worker_account_password_reset_begin",
      [OWNER.auth, OWNER.app, fin.worker_account_id, "Admin password reset 1", rstKey1],
      ["uuid", "uuid", "uuid", "text", "text"],
    );
    assert.equal(rstReplay1.mode, "ALREADY_APPLIED");
    assert.equal(rstReplay1.replayed, true);
    assert.equal(rstReplay1.version, rstFin1.version);

    const profileAfterReplay = await serviceRpc("worker_portal_get_profile", [authSub, fin.app_user_id], ["uuid", "uuid"]);
    assert.equal(profileAfterReplay.version, rstFin2.version);

    // FAILED reset intent records FAILED without bumping version & blocks replay with same key.
    const rstKeyFail = nextKey("rst_fail");
    const rstBeginFail = await serviceRpc(
      "worker_account_password_reset_begin",
      [OWNER.auth, OWNER.app, fin.worker_account_id, "Admin password reset fail", rstKeyFail],
      ["uuid", "uuid", "uuid", "text", "text"],
    );
    const rstFinFail = await serviceRpc(
      "worker_account_password_reset_finalize",
      [OWNER.auth, OWNER.app, fin.worker_account_id, rstBeginFail.intent_id, rstBeginFail.intent_token, "FAILED", "weak_password", rstKeyFail],
      ["uuid", "uuid", "uuid", "uuid", "uuid", "text", "text", "text"],
    );
    assert.equal(rstFinFail.outcome, "FAILED");
    assert.equal(rstFinFail.version, rstFin2.version);
    const replayFail = await tryServiceRpc(
      "worker_account_password_reset_begin",
      [OWNER.auth, OWNER.app, fin.worker_account_id, "Admin password reset fail", rstKeyFail],
      ["uuid", "uuid", "uuid", "text", "text"],
    );
    assert.equal(replayFail.ok, false);
    assert.equal(replayFail.code, "PT409");

    // INDETERMINATE reset locks the worker account across DIFFERENT idempotency keys until reconciled (INDETERMINATE -> APPLIED).
    const rstKeyIndet = nextKey("rst_indet");
    const rstBeginIndet = await serviceRpc(
      "worker_account_password_reset_begin",
      [OWNER.auth, OWNER.app, fin.worker_account_id, "Admin password reset indet", rstKeyIndet],
      ["uuid", "uuid", "uuid", "text", "text"],
    );
    const rstFinIndet = await serviceRpc(
      "worker_account_password_reset_finalize",
      [
        OWNER.auth,
        OWNER.app,
        fin.worker_account_id,
        rstBeginIndet.intent_id,
        rstBeginIndet.intent_token,
        "INDETERMINATE",
        "auth_unknown",
        rstKeyIndet,
      ],
      ["uuid", "uuid", "uuid", "uuid", "uuid", "text", "text", "text"],
    );
    assert.equal(rstFinIndet.outcome, "INDETERMINATE");
    assert.equal(rstFinIndet.version, rstFin2.version);

    const blockedOtherKey = await tryServiceRpc(
      "worker_account_password_reset_begin",
      [OWNER.auth, OWNER.app, fin.worker_account_id, "Competing key while indet", nextKey("rst_after_indet_blocked")],
      ["uuid", "uuid", "uuid", "text", "text"],
    );
    assert.equal(blockedOtherKey.ok, false);
    assert.equal(blockedOtherKey.code, "PT409");
    assert.equal(blockedOtherKey.message, "WORKER_PASSWORD_RESET_INDETERMINATE");
    const indetDetails = JSON.parse(blockedOtherKey.detail);
    assert.equal(indetDetails.intent_id, rstBeginIndet.intent_id);
    assert.equal(indetDetails.intent_token, rstBeginIndet.intent_token);
    assert.equal(indetDetails.idempotency_key, rstKeyIndet);
    assert.equal(indetDetails.auth_subject, authSub);

    // Reconcile INDETERMINATE -> APPLIED (proven done in Auth) lifts the lock and advances version.
    const rstFinIndetReconciled = await serviceRpc(
      "worker_account_password_reset_finalize",
      [
        OWNER.auth,
        OWNER.app,
        fin.worker_account_id,
        rstBeginIndet.intent_id,
        rstBeginIndet.intent_token,
        "APPLIED",
        null,
        rstKeyIndet,
      ],
      ["uuid", "uuid", "uuid", "uuid", "uuid", "text", "text", "text"],
    );
    assert.equal(rstFinIndetReconciled.outcome, "APPLIED");
    assert.equal(rstFinIndetReconciled.version, rstFin2.version + 1);

    // Subsequent reset with a new key now succeeds cleanly.
    const rstKeyPostIndet = nextKey("rst_post_indet");
    const rstBeginPostIndet = await serviceRpc(
      "worker_account_password_reset_begin",
      [OWNER.auth, OWNER.app, fin.worker_account_id, "Reset after reconcile", rstKeyPostIndet],
      ["uuid", "uuid", "uuid", "text", "text"],
    );
    assert.equal(rstBeginPostIndet.mode, "RESET_AUTH");
    const rstFinPostIndet = await serviceRpc(
      "worker_account_password_reset_finalize",
      [
        OWNER.auth,
        OWNER.app,
        fin.worker_account_id,
        rstBeginPostIndet.intent_id,
        rstBeginPostIndet.intent_token,
        "APPLIED",
        null,
        rstKeyPostIndet,
      ],
      ["uuid", "uuid", "uuid", "uuid", "uuid", "text", "text", "text"],
    );
    assert.equal(rstFinPostIndet.version, rstFin2.version + 2);

    // Worker account events MUST NEVER contain raw 12-digit CCCD values!
    const { rows: evRows } = await setup.query(
      "select cccd_masked, payload::text as payload_text from public.worker_account_events where worker_account_id = $1::uuid",
      [fin.worker_account_id],
    );
    assert.ok(evRows.length >= 4);
    for (const row of evRows) {
      assert.equal(row.cccd_masked, "********0333");
      assert.equal(row.payload_text.includes(rawCccd), false, "worker_account_events payload must never store raw CCCD");
    }
  });

  it("5. Enforces SUBMITTED-only provisioning, linking, actor counts, and portal episode reads", async () => {
    const rawCccd = "005095000555";
    const directoryCasts = ["uuid", "uuid", "text", "text", "uuid", "text", "text", "integer", "text", "date", "date", "text", "text"];
    const directoryArgs = [OWNER.auth, OWNER.app, "all", null, null, null, null, 100, null, null, null, null, null];
    const directoryWithoutCccd = await seedEntry({ cccd: null, displayName: "Hồ sơ thiếu CCCD" });
    const readAccountActions = () => serviceRpc("direct_entry_list_workers_with_account_state", directoryArgs, directoryCasts);


    const draftFresh = await seedEntry({ cccd: rawCccd, displayName: "Trần Văn Nháp", projectId: PRJ_A, submitted: false });

    const before = await readAccountActions();
    assert.equal(before.items.find((row) => row.entry_id === directoryWithoutCccd.entryId)?.worker_account_state, "MISSING_CCCD");
    assert.equal(before.items.some((row) => row.entry_id === draftFresh.entryId), false);

    // 1) DRAFT entry reports NEEDS_RECONCILIATION + ENTRY_NOT_SUBMITTED and cannot provision
    const draftStatus = await serviceRpc(
      "worker_account_get_entry_status",
      [OWNER.auth, OWNER.app, draftFresh.entryId],
      ["uuid", "uuid", "uuid"],
    );
    assert.equal(draftStatus.ui_state, "NEEDS_RECONCILIATION");
    assert.equal(draftStatus.reconciliation_reasons.includes("ENTRY_NOT_SUBMITTED"), true);

    const beginDraftFail = await tryServiceRpc(
      "worker_account_provision_begin",
      [OWNER.auth, OWNER.app, draftFresh.entryId, 1, "Attempt draft begin", nextKey("draft_b1")],
      ["uuid", "uuid", "uuid", "integer", "text", "text"],
    );
    assert.equal(beginDraftFail.ok, false);
    assert.equal(beginDraftFail.code, "PT409");
    assert.equal(beginDraftFail.message, "WORKER_ENTRY_NOT_SUBMITTED");

    const verifyDraftFail = await tryServiceRpc(
      "worker_account_reconcile_entry_link",
      [OWNER.auth, OWNER.app, draftFresh.entryId, "VERIFY_LINK", 1, true, null, "Attempt draft reconcile", nextKey("draft_r1")],
      ["uuid", "uuid", "uuid", "text", "integer", "boolean", "uuid", "text", "text"],
    );
    assert.equal(verifyDraftFail.ok, false);
    assert.equal(verifyDraftFail.code, "PT409");
    assert.equal(verifyDraftFail.message, "WORKER_ENTRY_NOT_SUBMITTED");

    // 2) Provision succeeds once SUBMITTED, and finalize rejects if submission reverts to DRAFT mid-flight.
    await setup.query(
      `update public.direct_entry_submissions set state = 'SUBMITTED', version = 2 where submission_id = $1::uuid`,
      [draftFresh.submissionId],
    );
    const afterSubmit = await readAccountActions();
    const freshRow = afterSubmit.items.find((row) => row.entry_id === draftFresh.entryId);
    assert.equal(freshRow?.worker_account_state, "AVAILABLE");
    assert.equal(JSON.stringify(freshRow).includes(rawCccd), false);
    const begSub = await serviceRpc(
      "worker_account_provision_begin",
      [OWNER.auth, OWNER.app, draftFresh.entryId, 1, "Prov submitted", nextKey("sub_b1")],
      ["uuid", "uuid", "uuid", "integer", "text", "text"],
    );
    const authSub = nextUuid();
    await setup.query("insert into auth.users (id, email) values ($1::uuid, $2)", [
      authSub,
      `${begSub.internal_login_code}@worker.hrpartner.local`,
    ]);

    // Simulate pre-existing/out-of-band DRAFT state before finalize -> finalize MUST reject with PT409 WORKER_ENTRY_NOT_SUBMITTED!
    await setup.query("begin");
    await setup.query("set local session_replication_role = 'replica'");
    await setup.query(
      `update public.direct_entry_submissions set state = 'DRAFT', submitted_at = null, version = 3 where submission_id = $1::uuid`,
      [draftFresh.submissionId],
    );
    await setup.query("commit");
    const finDraftFail = await tryServiceRpc(
      "worker_account_provision_finalize",
      [OWNER.auth, OWNER.app, draftFresh.entryId, begSub.intent_id, begSub.intent_token, authSub, nextKey("sub_f1")],
      ["uuid", "uuid", "uuid", "uuid", "uuid", "uuid", "text"],
    );
    assert.equal(finDraftFail.ok, false);
    assert.equal(finDraftFail.code, "PT409");
    assert.equal(finDraftFail.message, "WORKER_ENTRY_NOT_SUBMITTED");

    // Restore to SUBMITTED and complete finalize cleanly
    await setup.query(
      `update public.direct_entry_submissions set state = 'SUBMITTED', version = 4 where submission_id = $1::uuid`,
      [draftFresh.submissionId],
    );
    const finSub = await serviceRpc(
      "worker_account_provision_finalize",
      [OWNER.auth, OWNER.app, draftFresh.entryId, begSub.intent_id, begSub.intent_token, authSub, nextKey("sub_f1")],
      ["uuid", "uuid", "uuid", "uuid", "uuid", "uuid", "text"],
    );
    assert.equal(finSub.account_state, "ACTIVE");
    assert.equal((await readAccountActions()).items.find((row) => row.entry_id === draftFresh.entryId)?.worker_account_state, "EXISTS");

    // 3) Second DRAFT entry sharing the same CCCD cannot auto-link or show up in worker portal
    const draftSecond = await seedEntry({ cccd: rawCccd, displayName: "Trần Văn Nháp", projectId: PRJ_B, submitted: false });
    const beginSecondDraftFail = await tryServiceRpc(
      "worker_account_provision_begin",
      [OWNER.auth, OWNER.app, draftSecond.entryId, 1, "Second draft", nextKey("draft_b2")],
      ["uuid", "uuid", "uuid", "integer", "text", "text"],
    );
    assert.equal(beginSecondDraftFail.ok, false);
    assert.equal(beginSecondDraftFail.code, "PT409");
    assert.equal(beginSecondDraftFail.message, "WORKER_ENTRY_NOT_SUBMITTED");

    // Simulate a legacy/pre-existing VERIFIED link whose submission is DRAFT: portal list, detail, profile & actor context MUST hide it!
    await setup.query(
      `update public.direct_entry_submissions set state = 'SUBMITTED', version = 2 where submission_id = $1::uuid`,
      [draftSecond.submissionId],
    );
    // Submitting a 2nd episode linked to the same root worker_id auto-links it to the active account!
    const autoLinkedSecond = await serviceRpc(
      "worker_account_get_entry_status",
      [OWNER.auth, OWNER.app, draftSecond.entryId],
      ["uuid", "uuid", "uuid"],
    );
    assert.equal(autoLinkedSecond.ui_state, "ALREADY_CREATED");
    assert.equal(autoLinkedSecond.entry_linked, true);
    await setup.query("begin");
    await setup.query("set local session_replication_role = 'replica'");
    await setup.query(
      `update public.direct_entry_submissions set state = 'DRAFT', submitted_at = null, version = 3 where submission_id = $1::uuid`,
      [draftSecond.submissionId],
    );
    await setup.query("commit");

    const hiddenStatus = await serviceRpc(
      "worker_account_get_entry_status",
      [OWNER.auth, OWNER.app, draftSecond.entryId],
      ["uuid", "uuid", "uuid"],
    );
    assert.equal(hiddenStatus.ui_state, "NEEDS_RECONCILIATION");
    assert.equal(hiddenStatus.reconciliation_reasons.includes("ENTRY_NOT_SUBMITTED"), true);

    const ctxWhileDraft = await serviceRpc("direct_entry_resolve_actor_context", [authSub], ["uuid"]);
    assert.equal(ctxWhileDraft.worker_account.verified_episode_count, 1);

    const profWhileDraft = await serviceRpc("worker_portal_get_profile", [authSub, finSub.app_user_id], ["uuid", "uuid"]);
    assert.equal(profWhileDraft.verified_episode_count, 1);

    const epsWhileDraft = await serviceRpc("worker_portal_list_episodes", [authSub, finSub.app_user_id, 1, 25], ["uuid", "uuid", "integer", "integer"]);
    assert.equal(epsWhileDraft.total, 1);
    assert.equal(epsWhileDraft.episodes.length, 1);
    assert.equal(epsWhileDraft.episodes[0].entry_id, draftFresh.entryId);

    const detailWhileDraft = await tryServiceRpc(
      "worker_portal_get_episode_detail",
      [authSub, finSub.app_user_id, draftSecond.entryId],
      ["uuid", "uuid", "uuid"],
    );
    assert.equal(detailWhileDraft.ok, false);

    // Move back to SUBMITTED -> immediately visible in actor context, profile, list, and detail
    await setup.query(
      `update public.direct_entry_submissions set state = 'SUBMITTED', version = 4 where submission_id = $1::uuid`,
      [draftSecond.submissionId],
    );
    const epsAfterSubmit = await serviceRpc("worker_portal_list_episodes", [authSub, finSub.app_user_id, 1, 25], ["uuid", "uuid", "integer", "integer"]);
    assert.equal(epsAfterSubmit.total, 2);
    const detailAfterSubmit = await serviceRpc(
      "worker_portal_get_episode_detail",
      [authSub, finSub.app_user_id, draftSecond.entryId],
      ["uuid", "uuid", "uuid"],
    );
    assert.equal(detailAfterSubmit.entry_id, draftSecond.entryId);
  });

  it("6. Exports login account statuses, exposes reset-password signals, and locks CCCD edits except Full Admin correction", async () => {
    const cccdLinked = "006095000601";
    const cccdUnlinkedValid = "006095000602";
    const cccdLegacy9Digits = "123456789";
    const newCorrectedCccd = "006095000699";

    const epLinked = await seedEntry({ cccd: cccdLinked, displayName: "NLĐ Có Tài Khoản", gender: "MALE", projectId: PRJ_A });
    const epAvailable = await seedEntry({ cccd: cccdUnlinkedValid, displayName: "NLĐ Chưa Có Tài Khoản", gender: "FEMALE", projectId: PRJ_A });
    await seedEntry({ cccd: null, displayName: "NLĐ Không Có CCCD", gender: "OTHER", projectId: PRJ_B });
    await seedEntry({ cccd: cccdLegacy9Digits, displayName: "NLĐ 9 Số", projectId: PRJ_B });
    const epUnlinkedPreCr = await seedEntry({ cccd: "006095000603", displayName: "NLĐ Duyệt Sau Gắn", projectId: PRJ_A });

    // Link OWNER, STAFF, and OTHER_USER to verified recruiters and assign them as PRJ_A PMs
    // so STAFF can propose Change Requests while OWNER reviews (4-eyes check) and directory scopes work.
    await setup.query(
      `insert into public.direct_entry_app_user_recruiter_links (app_user_id, recruiter_id, verified, valid_from, is_current)
       values ($1::uuid, $2::uuid, true, '2026-01-01', true)
       on conflict do nothing`,
      [OWNER.app, REC_A],
    );
    await serviceRpc(
      "direct_entry_assign_project_manager",
      [OWNER.auth, OWNER.app, PRJ_A, REC_A, null, 1, "PM assignment for Test 6 CR", nextKey("t6_pm")],
      ["uuid", "uuid", "text", "uuid", "date", "integer", "text", "text"],
    );
    for (const [u, label] of [
      [STAFF, "Staff"],
      [OTHER_USER, "Other"],
    ]) {
      const recId = nextUuid();
      await setup.query(
        `insert into public.recruiters (recruiter_id, display_name, active) values ($1::uuid, $2, true)`,
        [recId, `Recruiter ${label} Test6`],
      );
      await setup.query(
        `insert into public.recruiter_provider_memberships (recruiter_id, provider_type, valid_from)
         values ($1::uuid, 'hrp', '2026-01-01')`,
        [recId],
      );
      await setup.query(
        `insert into public.recruiter_team_memberships (recruiter_id, team_id, valid_from)
         values ($1::uuid, $2::uuid, '2026-01-01')`,
        [recId, TEAM_A],
      );
      await setup.query(
        `insert into public.direct_entry_app_user_recruiter_links (app_user_id, recruiter_id, verified, valid_from, is_current)
         values ($1::uuid, $2::uuid, true, '2026-01-01', true)`,
        [u.app, recId],
      );
      const { rows: [projRow] } = await setup.query(
        `select version from public.direct_entry_projects where project_id = $1`,
        [PRJ_A],
      );
      await serviceRpc(
        "direct_entry_assign_project_manager",
        [OWNER.auth, OWNER.app, PRJ_A, recId, null, projRow.version, `PM ${label} Test6`, nextKey(`t6_pm_${label}`)],
        ["uuid", "uuid", "text", "uuid", "date", "integer", "text", "text"],
      );
    }

    // Create a pending change request on epUnlinkedPreCr BEFORE account linking (proposed by STAFF so OWNER can review).
    const preLinkCr = await serviceRpc(
      "direct_entry_create_change_request",
      [
        STAFF.auth,
        STAFF.app,
        JSON.stringify([
          {
            entry_id: epUnlinkedPreCr.entryId,
            target_kind: "ENTRY_FIELD",
            expected_version: 1,
            proposal: {
              worker_details: {
                display_name: "NLĐ Duyệt Sau Gắn",
                date_of_birth: { state: "provided", value: "1995-05-05" },
                national_id: { state: "provided", value: "006095000688" },
                address: { state: "provided", value: "Bac Ninh, VN" },
                phone: { state: "provided", value: "0912345678" },
              },
            },
          },
        ]),
        "Pending CCCD change created prior to linking",
        nextKey("prelink_cr"),
      ],
      ["uuid", "uuid", "jsonb", "text", "text"],
    );
    assert.equal(preLinkCr.state, "PENDING");

    // Link & provision epLinked AND epUnlinkedPreCr into ACTIVE worker accounts.
    for (const [ep, tag] of [
      [epLinked, "linked6"],
      [epUnlinkedPreCr, "precr6"],
    ]) {
      const beg = await serviceRpc(
        "worker_account_provision_begin",
        [OWNER.auth, OWNER.app, ep.entryId, 1, `Provision ${tag}`, nextKey(`beg_${tag}`)],
        ["uuid", "uuid", "uuid", "integer", "text", "text"],
      );
      const authId = nextUuid();
      await setup.query("insert into auth.users (id, email) values ($1::uuid, $2)", [
        authId,
        `${beg.internal_login_code}@worker.hrpartner.local`,
      ]);
      await serviceRpc(
        "worker_account_provision_finalize",
        [OWNER.auth, OWNER.app, ep.entryId, beg.intent_id, beg.intent_token, authId, nextKey(`fin_${tag}`)],
        ["uuid", "uuid", "uuid", "uuid", "uuid", "uuid", "text"],
      );
    }

    // 1) Excel export: all 3 login account statuses + all 4 gender cases + preserves scope denial.
    const exportRes = await serviceRpc(
      "direct_entry_export_workers",
      [OWNER.auth, OWNER.app, "all", null, null, null, "Export wave1 account state", null, null, null, null, null],
      ["uuid", "uuid", "text", "text", "uuid", "text", "text", "text", "date", "date", "text", "text"],
    );
    assert.equal(exportRes.status, "ok");
    const byName = new Map(exportRes.rows.map((r) => [r.display_name, r]));
    assert.equal(byName.get("NLĐ Có Tài Khoản")?.worker_login_account_status, "Đã có tài khoản");
    assert.equal(byName.get("NLĐ Có Tài Khoản")?.gender, "MALE");
    assert.equal(byName.get("NLĐ Chưa Có Tài Khoản")?.worker_login_account_status, "Chưa có tài khoản");
    assert.equal(byName.get("NLĐ Chưa Có Tài Khoản")?.gender, "FEMALE");
    assert.equal(byName.get("NLĐ Không Có CCCD")?.worker_login_account_status, "Thiếu CCCD");
    assert.equal(byName.get("NLĐ Không Có CCCD")?.gender, "OTHER");
    assert.equal(byName.get("NLĐ 9 Số")?.worker_login_account_status, "Thiếu CCCD");
    assert.equal(byName.get("NLĐ 9 Số")?.gender, null);

    const projectedExport = projectWorkerExportEnvelope(exportRes);
    assert.ok(projectedExport && projectedExport.status === "ok");
    const xlsxBytes = await buildWorkerExportXlsx(projectedExport.rows);
    const excel = (await import("exceljs")).default;
    const wb = new excel.Workbook();
    await wb.xlsx.load(Buffer.from(xlsxBytes));
    const sheet = wb.getWorksheet("Người lao động");
    assert.equal(WORKER_EXPORT_COLUMNS.length, 26);
    assert.equal(sheet.getRow(1).getCell(15).value, "Tài khoản đăng nhập");
    assert.equal(sheet.getRow(1).getCell(24).value, "Giới tính");
    assert.equal(sheet.getRow(1).getCell(25).value, "Nguồn Ads");
    assert.equal(sheet.getRow(1).getCell(26).value, "Kênh Ads");
    const xlsxByName = new Map();
    for (let r = 2; r <= sheet.actualRowCount; r += 1) {
      const row = sheet.getRow(r);
      xlsxByName.set(row.getCell(3).value, {
        login: row.getCell(15).value,
        gender: row.getCell(24).value,
      });
    }
    assert.deepEqual(xlsxByName.get("NLĐ Có Tài Khoản"), { login: "Đã có tài khoản", gender: "Nam" });
    assert.deepEqual(xlsxByName.get("NLĐ Chưa Có Tài Khoản"), { login: "Chưa có tài khoản", gender: "Nữ" });
    assert.deepEqual(xlsxByName.get("NLĐ Không Có CCCD"), { login: "Thiếu CCCD", gender: "Khác" });
    const missingRow = xlsxByName.get("NLĐ 9 Số");
    assert.equal(missingRow?.login, "Thiếu CCCD");
    assert.ok(missingRow?.gender === null || missingRow?.gender === "");

    const exportDenied = await tryServiceRpc(
      "direct_entry_export_workers",
      [OTHER_USER.auth, OTHER_USER.app, "all", null, null, null, "Unprivileged export", null, null, null, null, null],
      ["uuid", "uuid", "text", "text", "uuid", "text", "text", "text", "date", "date", "text", "text"],
    );
    assert.equal(exportDenied.ok, false);
    assert.equal(exportDenied.code, "42501");

    // 2) Directory paginated signals: Full Admin sees can_reset_worker_password=true ONLY on verified-linked rows;
    //    Non-admin provisioner & regular PM reader see can_reset_worker_password=false.
    const dirCasts = ["uuid", "uuid", "text", "text", "uuid", "text", "text", "integer", "text", "date", "date", "text", "text"];
    const ownerDir = await serviceRpc(
      "direct_entry_list_workers_with_account_state",
      [OWNER.auth, OWNER.app, "all", null, null, null, null, 100, null, null, null, null, null],
      dirCasts,
    );
    const ownerLinkedRow = ownerDir.items.find((r) => r.entry_id === epLinked.entryId);
    const ownerAvailRow = ownerDir.items.find((r) => r.entry_id === epAvailable.entryId);
    assert.equal(ownerLinkedRow?.worker_account_state, "EXISTS");
    assert.equal(ownerLinkedRow?.worker_account_linked, true);
    assert.equal(ownerLinkedRow?.can_reset_worker_password, true);
    assert.equal(ownerLinkedRow?.cccd_locked, true);
    assert.equal(ownerAvailRow?.worker_account_linked, false);
    assert.equal(ownerAvailRow?.can_reset_worker_password, false);
    assert.equal(ownerAvailRow?.cccd_locked, false);

    // Grant STAFF worker_account_provision (revoked at the end of Test 2), still NOT Full Admin.
    const staffGrantKey = nextUuid();
    await serviceRpc(
      "direct_entry_authz_grant_direct_capability_admin",
      [
        OWNER.auth,
        OWNER.app,
        STAFF.app,
        "worker_account_provision",
        "Grant non-admin STAFF provisioning for Test 6",
        staffGrantKey,
        sha256(`grant:${STAFF.app}:${staffGrantKey}`),
      ],
      ["uuid", "uuid", "uuid", "text", "text", "uuid", "text"],
    );

    const staffDir = await serviceRpc(
      "direct_entry_list_workers_with_account_state",
      [STAFF.auth, STAFF.app, "managed", PRJ_A, null, null, null, 100, null, null, null, null, null],
      dirCasts,
    );
    const staffLinkedRow = staffDir.items.find((r) => r.entry_id === epLinked.entryId);
    assert.equal(staffLinkedRow?.worker_account_state, "EXISTS");
    assert.equal(staffLinkedRow?.worker_account_linked, true);
    assert.equal(staffLinkedRow?.can_reset_worker_password, false, "Non-admin provisioner cannot reset password");
    assert.equal(staffLinkedRow?.cccd_locked, true);

    const otherDir = await serviceRpc(
      "direct_entry_list_workers_with_account_state",
      [OTHER_USER.auth, OTHER_USER.app, "managed", PRJ_A, null, null, null, 100, null, null, null, null, null],
      dirCasts,
    );
    const otherLinkedRow = otherDir.items.find((r) => r.entry_id === epLinked.entryId);
    assert.equal("worker_account_state" in otherLinkedRow, false);
    assert.equal(otherLinkedRow?.worker_account_linked, true);
    assert.equal(otherLinkedRow?.can_reset_worker_password, false);
    assert.equal(otherLinkedRow?.cccd_locked, true);

    // Clicking reset password looks up existing_account.worker_account_id via get_entry_status;
    // Full Admin succeeds and non-admin is denied with 42501.
    const linkedStatus = await serviceRpc(
      "worker_account_get_entry_status",
      [OWNER.auth, OWNER.app, epLinked.entryId],
      ["uuid", "uuid", "uuid"],
    );
    const linkedWaId = linkedStatus.existing_account.worker_account_id;
    const nonAdminResetDeny = await tryServiceRpc(
      "worker_account_password_reset_begin",
      [STAFF.auth, STAFF.app, linkedWaId, "Unauthorized reset", nextKey("staff_rst_deny")],
      ["uuid", "uuid", "uuid", "text", "text"],
    );
    assert.equal(nonAdminResetDeny.ok, false);
    assert.equal(nonAdminResetDeny.code, "42501");

    // 3) CCCD lock across detail projection, privileged edit, and change-request create/approve.
    const linkedProj = await serviceRpc(
      "direct_entry_read_projection",
      [OWNER.auth, OWNER.app, epLinked.entryId],
      ["uuid", "uuid", "uuid"],
    );
    const unlinkedProj = await serviceRpc(
      "direct_entry_read_projection",
      [OWNER.auth, OWNER.app, epAvailable.entryId],
      ["uuid", "uuid", "uuid"],
    );
    assert.equal(linkedProj.cccd_locked, true);
    assert.equal(unlinkedProj.cccd_locked, false);

    // Privileged edit changing CCCD on verified-linked entry -> PT409 WORKER_CCCD_LOCKED_BY_ACCOUNT
    const privCccdDeny = await tryServiceRpc(
      "direct_entry_privileged_edit",
      [
        OWNER.auth,
        OWNER.app,
        epLinked.entryId,
        1,
        JSON.stringify({
          worker_details: {
            display_name: "NLĐ Có Tài Khoản",
            date_of_birth: { state: "provided", value: "1995-05-05" },
            national_id: { state: "provided", value: "006095000677" },
            address: { state: "provided", value: "Bac Ninh, VN" },
            phone: { state: "provided", value: "0912345678" },
          },
        }),
        "Try edit locked CCCD",
        nextKey("priv_cccd_deny"),
      ],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text", "text"],
    );
    assert.equal(privCccdDeny.ok, false);
    assert.equal(privCccdDeny.code, "PT409");
    assert.equal(privCccdDeny.message, "WORKER_CCCD_LOCKED_BY_ACCOUNT");

    // Privileged edit keeping CCCD unchanged while updating phone -> SUCCEEDS (version 1 -> 2)!
    const privPhoneOk = await serviceRpc(
      "direct_entry_privileged_edit",
      [
        OWNER.auth,
        OWNER.app,
        epLinked.entryId,
        1,
        JSON.stringify({
          worker_details: {
            display_name: "NLĐ Có Tài Khoản",
            date_of_birth: { state: "provided", value: "1995-05-05" },
            national_id: { state: "provided", value: cccdLinked },
            address: { state: "provided", value: "Bac Ninh, VN" },
            phone: { state: "provided", value: "0988777666" },
          },
        }),
        "Update phone only",
        nextKey("priv_phone_ok"),
      ],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text", "text"],
    );
    assert.equal(privPhoneOk.version, 2);

    // Change request proposing a CCCD change on linked entry -> PT409 WORKER_CCCD_LOCKED_BY_ACCOUNT
    const crCccdDeny = await tryServiceRpc(
      "direct_entry_create_change_request",
      [
        STAFF.auth,
        STAFF.app,
        JSON.stringify([
          {
            entry_id: epLinked.entryId,
            target_kind: "ENTRY_FIELD",
            expected_version: 2,
            proposal: {
              worker_details: {
                display_name: "NLĐ Có Tài Khoản",
                date_of_birth: { state: "provided", value: "1995-05-05" },
                national_id: { state: "provided", value: "006095000677" },
                address: { state: "provided", value: "Bac Ninh, VN" },
                phone: { state: "provided", value: "0988777666" },
              },
            },
          },
        ]),
        "Propose locked CCCD",
        nextKey("cr_cccd_deny"),
      ],
      ["uuid", "uuid", "jsonb", "text", "text"],
    );
    assert.equal(crCccdDeny.ok, false);
    assert.equal(crCccdDeny.code, "PT409");
    assert.equal(crCccdDeny.message, "WORKER_CCCD_LOCKED_BY_ACCOUNT");

    // Pre-link pending change request changing CCCD MUST also fail at approve time now that entry is linked!
    const preLinkApproveDeny = await tryServiceRpc(
      "direct_entry_approve_change_request",
      [OWNER.auth, OWNER.app, preLinkCr.request_id, 1, "Attempt approve stale CCCD CR", nextKey("cr_pre_app")],
      ["uuid", "uuid", "uuid", "integer", "text", "text"],
    );
    assert.equal(preLinkApproveDeny.ok, false);
    assert.equal(preLinkApproveDeny.code, "PT409");
    assert.equal(preLinkApproveDeny.message, "WORKER_CCCD_LOCKED_BY_ACCOUNT");

    // Change request proposing another field (address) while keeping CCCD unchanged -> creates & approves cleanly!
    const crAddrOk = await serviceRpc(
      "direct_entry_create_change_request",
      [
        STAFF.auth,
        STAFF.app,
        JSON.stringify([
          {
            entry_id: epLinked.entryId,
            target_kind: "ENTRY_FIELD",
            expected_version: 2,
            proposal: {
              worker_details: {
                display_name: "NLĐ Có Tài Khoản",
                date_of_birth: { state: "provided", value: "1995-05-05" },
                national_id: { state: "provided", value: cccdLinked },
                address: { state: "provided", value: "Hai Phong, VN" },
                phone: { state: "provided", value: "0988777666" },
              },
            },
          },
        ]),
        "Approve address update keeping CCCD",
        nextKey("cr_addr_ok"),
      ],
      ["uuid", "uuid", "jsonb", "text", "text"],
    );
    const crAddrApproved = await serviceRpc(
      "direct_entry_approve_change_request",
      [OWNER.auth, OWNER.app, crAddrOk.request_id, 1, "Approve non-CCCD update", nextKey("cr_addr_app")],
      ["uuid", "uuid", "uuid", "integer", "text", "text"],
    );
    assert.equal(crAddrApproved.state, "APPROVED");

    // Full Admin Correct CCCD moves login identifier + entry CCCD while preserving VERIFIED link & portal history.
    const corrected = await serviceRpc(
      "worker_account_correct_cccd_admin",
      [OWNER.auth, OWNER.app, linkedWaId, newCorrectedCccd, "Owner fix CCCD", nextKey("t6_corr")],
      ["uuid", "uuid", "uuid", "text", "text", "text"],
    );
    assert.equal(corrected.cccd_masked, "********0699");
    assert.equal(corrected.preserved_verified_link_count, 1);

    const oldLogin = await serviceRpc("worker_account_resolve_login_identifier", [cccdLinked], ["text"]);
    const newLogin = await serviceRpc("worker_account_resolve_login_identifier", [newCorrectedCccd], ["text"]);
    assert.equal(oldLogin.found, false);
    assert.equal(newLogin.found, true);

    const portalAfterCorr = await serviceRpc(
      "worker_portal_list_episodes",
      [
        (await setup.query(`select auth_subject::text from public.direct_entry_app_users where app_user_id = $1::uuid`, [linkedStatus.existing_account.app_user_id])).rows[0].auth_subject,
        linkedStatus.existing_account.app_user_id,
        1,
        25,
      ],
      ["uuid", "uuid", "integer", "integer"],
    );
    assert.equal(portalAfterCorr.total, 1);
    assert.equal(portalAfterCorr.episodes[0].entry_id, epLinked.entryId);
  });

  it("7. Worker Portal salary advances RPCs enforce IDOR isolation, WITHDRAWN/retake filtering, evidence_kind preservation, month filter, and summary sums", async () => {
    // Helper to format YYYY-MM and YYYY-MM-DD in Asia/Ho_Chi_Minh
    const vnParts = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Ho_Chi_Minh",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(new Date());
    const vnYear = Number(vnParts.find((p) => p.type === "year").value);
    const vnMonth = Number(vnParts.find((p) => p.type === "month").value);
    const curMonth = `${String(vnYear).padStart(4, "0")}-${String(vnMonth).padStart(2, "0")}`;
    const prevDate = new Date(Date.UTC(vnYear, vnMonth - 2, 15, 3, 0, 0));
    const prevMonth = `${prevDate.getUTCFullYear()}-${String(prevDate.getUTCMonth() + 1).padStart(2, "0")}`;
    const curIsoMid = `${curMonth}-10T03:00:00Z`;
    const curIsoLate = `${curMonth}-12T04:00:00Z`;
    const prevIso = `${prevMonth}-15T05:00:00Z`;

    // Provision Worker A & Worker B cleanly
    const epA = await seedEntry({
      projectId: PRJ_A,
      cccd: "007095000701",
      displayName: "NLĐ Ứng Lương A",
      firstWorkDate: "2026-10-01",
    });
    const epB = await seedEntry({
      projectId: PRJ_A,
      cccd: "007095000702",
      displayName: "NLĐ Ứng Lương B",
      firstWorkDate: "2026-10-02",
    });

    async function provisionWorkerForEntry(entryId, slug) {
      const begin = await serviceRpc(
        "worker_account_provision_begin",
        [OWNER.auth, OWNER.app, entryId, 1, `Provision ${slug}`, nextKey(`sa_pb_${slug}`)],
        ["uuid", "uuid", "uuid", "integer", "text", "text"],
      );
      const authSubj = nextUuid();
      await setup.query("insert into auth.users (id, email) values ($1::uuid, $2)", [
        authSubj,
        begin.auth_email,
      ]);
      const fin = await serviceRpc(
        "worker_account_provision_finalize",
        [
          OWNER.auth,
          OWNER.app,
          entryId,
          begin.intent_id,
          begin.intent_token,
          authSubj,
          nextKey(`sa_pf_${slug}`),
        ],
        ["uuid", "uuid", "uuid", "uuid", "uuid", "uuid", "text"],
      );
      return { auth: authSubj, app: fin.app_user_id, waId: fin.worker_account_id };
    }

    const workerA = await provisionWorkerForEntry(epA.entryId, "wa");
    const workerB = await provisionWorkerForEntry(epB.entryId, "wb");

    const reqA1 = nextUuid(); // Current month, APPROVED + DISBURSED (CASH request, but evidence_kind overridden to BANK_TRANSFER_RECEIPT!)
    const reqA2 = nextUuid(); // Previous month, APPROVED + NOT disbursed
    const reqA3 = nextUuid(); // Current month, OPEN (pending)
    const reqA4 = nextUuid(); // Current month, WITHDRAWN (must be excluded everywhere)
    const reqB1 = nextUuid(); // Worker B current month, APPROVED + DISBURSED (must never leak to Worker A)

    const evA1v1Key = `salary-advance/requests/${reqA1}/evidence/${nextUuid()}`;
    const evA1v2Key = `salary-advance/requests/${reqA1}/evidence/${nextUuid()}`;
    const evB1v1Key = `salary-advance/requests/${reqB1}/evidence/${nextUuid()}`;
    const dummySha = sha256("dummy-evidence-bytes");
    const evA1v1Id = nextUuid();
    const evA1v2Id = nextUuid();
    const evB1v1Id = nextUuid();

    await setup.query("begin");
    try {
      await setup.query("select pg_catalog.set_config('salary_advance.write_marker', 'on', true)");

      // reqA1: CASH request, APPROVED + disbursed, active evidence v2 with BANK_TRANSFER_RECEIPT kind (simulates post-upload payment_method switch!)
      await setup.query(
        `insert into public.salary_advance_requests (
           request_id, project_id, worker_entry_id, requested_amount_vnd,
           initial_content, payment_method, request_state, evidence_review_state,
           version, created_by_user_id, decided_by_user_id, decided_at, decision_note,
           disbursed_by_user_id, disbursed_at, disbursed_note,
           current_evidence_version, current_evidence_event_id,
           current_evidence_storage_key, current_evidence_mime_type,
           current_evidence_size_bytes, current_evidence_checksum_sha256,
           current_evidence_uploaded_by_user_id, current_evidence_uploaded_at,
           last_actor_user_id, created_at, updated_at
         ) values (
           $1::uuid, $2, $3::uuid, 1500000,
           'SECRET_INTERNAL_INITIAL_A1', 'CASH', 'APPROVED', 'PENDING_REVIEW',
           3, $4::uuid, $4::uuid, $5::timestamptz, 'SECRET_DECISION_A1',
           $4::uuid, $6::timestamptz, 'SECRET_DISBURSED_A1',
           2, $7::uuid,
           $8, 'image/jpeg',
           245120, $9,
           $4::uuid, $6::timestamptz,
           $4::uuid, $5::timestamptz, $6::timestamptz
         )`,
        [reqA1, PRJ_A, epA.entryId, OWNER.app, curIsoMid, curIsoLate, evA1v2Id, evA1v2Key, dummySha],
      );

      // Events for reqA1: v1 uploaded (pre-retake) -> retake requested -> v2 uploaded (BANK_TRANSFER_RECEIPT!)
      await setup.query(
        `insert into public.salary_advance_events (
           event_id, request_id, event_seq, event_type, actor_user_id, actor_role,
           from_request_state, to_request_state,
           from_evidence_review_state, to_evidence_review_state,
           evidence_kind, evidence_version, evidence_storage_key,
           evidence_mime_type, evidence_size_bytes, evidence_checksum_sha256,
           created_at
         ) values
         (
           $1::uuid, $2::uuid, 1, 'EVIDENCE_UPLOADED', $3::uuid, 'PROJECT_MANAGER',
           'APPROVED', 'APPROVED', 'NOT_UPLOADED', 'PENDING_REVIEW',
           'CASH_HANDOVER_PHOTO', 1, $4, 'image/jpeg', 120000, $5, $6::timestamptz
         ),
         (
           gen_random_uuid(), $2::uuid, 2, 'EVIDENCE_RETAKE_REQUESTED', $3::uuid, 'PROJECT_ACCOUNTANT',
           'APPROVED', 'APPROVED', 'PENDING_REVIEW', 'RETAKE_REQUIRED',
           'CASH_HANDOVER_PHOTO', 1, null, null, null, null, $7::timestamptz
         ),
         (
           $8::uuid, $2::uuid, 3, 'EVIDENCE_UPLOADED', $3::uuid, 'PROJECT_ACCOUNTANT',
           'APPROVED', 'APPROVED', 'RETAKE_REQUIRED', 'PENDING_REVIEW',
           'BANK_TRANSFER_RECEIPT', 2, $9, 'image/png', 245120, $5, $10::timestamptz
         )`,
        [evA1v1Id, reqA1, OWNER.app, evA1v1Key, dummySha, curIsoMid, curIsoMid, evA1v2Id, evA1v2Key, curIsoLate],
      );

      // reqA2: Previous month, APPROVED (not disbursed)
      await setup.query(
        `insert into public.salary_advance_requests (
           request_id, project_id, worker_entry_id, requested_amount_vnd,
           initial_content, payment_method, request_state, evidence_review_state,
           version, created_by_user_id, decided_by_user_id, decided_at, decision_note,
           last_actor_user_id, created_at, updated_at
         ) values (
           $1::uuid, $2, $3::uuid, 1000000,
           'SECRET_INTERNAL_A2', 'CASH', 'APPROVED', 'NOT_UPLOADED',
           2, $4::uuid, $4::uuid, $5::timestamptz, 'SECRET_DECISION_A2',
           $4::uuid, $5::timestamptz, $5::timestamptz
         )`,
        [reqA2, PRJ_A, epA.entryId, OWNER.app, prevIso],
      );

      // reqA3: Current month, OPEN (pending)
      await setup.query(
        `insert into public.salary_advance_requests (
           request_id, project_id, worker_entry_id, requested_amount_vnd,
           initial_content, payment_method, request_state, evidence_review_state,
           version, created_by_user_id, last_actor_user_id, created_at, updated_at
         ) values (
           $1::uuid, $2, $3::uuid, 500000,
           'SECRET_INTERNAL_A3', 'CASH', 'OPEN', 'NOT_UPLOADED',
           1, $4::uuid, $4::uuid, $5::timestamptz, $5::timestamptz
         )`,
        [reqA3, PRJ_A, epA.entryId, OWNER.app, curIsoMid],
      );

      // reqA4: WITHDRAWN (must be excluded from list, summary, and preview!)
      await setup.query(
        `insert into public.salary_advance_requests (
           request_id, project_id, worker_entry_id, requested_amount_vnd,
           initial_content, payment_method, request_state, evidence_review_state,
           version, created_by_user_id, withdrawn_by_user_id, withdrawn_at,
           last_actor_user_id, created_at, updated_at
         ) values (
           $1::uuid, $2, $3::uuid, 9999000,
           'SECRET_INTERNAL_A4', 'CASH', 'WITHDRAWN', 'NOT_UPLOADED',
           2, $4::uuid, $4::uuid, $5::timestamptz,
           $4::uuid, $5::timestamptz, $5::timestamptz
         )`,
        [reqA4, PRJ_A, epA.entryId, OWNER.app, curIsoMid],
      );

      // reqB1: Worker B request with evidence v1
      await setup.query(
        `insert into public.salary_advance_requests (
           request_id, project_id, worker_entry_id, requested_amount_vnd,
           initial_content, payment_method, request_state, evidence_review_state,
           version, created_by_user_id, decided_by_user_id, decided_at,
           disbursed_by_user_id, disbursed_at,
           current_evidence_version, current_evidence_event_id,
           current_evidence_storage_key, current_evidence_mime_type,
           current_evidence_size_bytes, current_evidence_checksum_sha256,
           current_evidence_uploaded_by_user_id, current_evidence_uploaded_at,
           last_actor_user_id, created_at, updated_at
         ) values (
           $1::uuid, $2, $3::uuid, 2000000,
           'SECRET_INTERNAL_B1', 'CASH', 'APPROVED', 'PENDING_REVIEW',
           3, $4::uuid, $4::uuid, $5::timestamptz,
           $4::uuid, $5::timestamptz,
           1, $6::uuid,
           $7, 'image/jpeg',
           111000, $8,
           $4::uuid, $5::timestamptz,
           $4::uuid, $5::timestamptz, $5::timestamptz
         )`,
        [reqB1, PRJ_A, epB.entryId, OWNER.app, curIsoLate, evB1v1Id, evB1v1Key, dummySha],
      );

      await setup.query(
        `insert into public.salary_advance_events (
           event_id, request_id, event_seq, event_type, actor_user_id, actor_role,
           from_request_state, to_request_state,
           from_evidence_review_state, to_evidence_review_state,
           evidence_kind, evidence_version, evidence_storage_key,
           evidence_mime_type, evidence_size_bytes, evidence_checksum_sha256,
           created_at
         ) values (
           $1::uuid, $2::uuid, 1, 'EVIDENCE_UPLOADED', $3::uuid, 'PROJECT_MANAGER',
           'APPROVED', 'APPROVED', 'NOT_UPLOADED', 'PENDING_REVIEW',
           'CASH_HANDOVER_PHOTO', 1, $4, 'image/jpeg', 111000, $5, $6::timestamptz
         )`,
        [evB1v1Id, reqB1, OWNER.app, evB1v1Key, dummySha, curIsoLate],
      );

      await setup.query("commit");
    } catch (err) {
      await setup.query("rollback").catch(() => {});
      throw err;
    }

    // 1. Worker A full list: excludes WITHDRAWN & Worker B, preserves ev.evidence_kind, hides pre-retake v1
    const listAll = await serviceRpc(
      "worker_portal_list_salary_advances",
      [workerA.auth, workerA.app, null, 1, 25],
      ["uuid", "uuid", "text", "integer", "integer"],
    );
    const listJson = JSON.stringify(listAll);
    assert.equal(listAll.worker_account_id, workerA.waId);
    assert.equal(listAll.total, 3);
    assert.equal(listAll.items.length, 3);
    assert.deepEqual(listAll.available_months, [curMonth, prevMonth]);
    assert.deepEqual(listAll.summary, {
      total_count: 3,
      approved_count: 2,
      approved_amount_vnd: "2500000",
      disbursed_count: 1,
      disbursed_amount_vnd: "1500000",
      pending_count: 1,
      this_month_amount_vnd: "1500000",
    });
    assert.deepEqual(
      listAll.items.map((r) => r.request_id),
      [reqA1, reqA3, reqA2],
    );
    assert.equal(listJson.includes("SECRET_INTERNAL"), false);
    assert.equal(listJson.includes("SECRET_DECISION"), false);
    assert.equal(listJson.includes("SECRET_DISBURSED"), false);
    assert.equal(listJson.includes(reqA4), false, "WITHDRAWN request must be excluded");
    assert.equal(listJson.includes(reqB1), false, "Worker B request must never leak to Worker A");

    const itemA1 = listAll.items.find((r) => r.request_id === reqA1);
    assert.equal(itemA1.payment_method, "CASH");
    assert.equal(itemA1.is_disbursed, true);
    assert.equal(itemA1.evidence_photos.length, 1, "Pre-retake v1 must be hidden");
    assert.equal(itemA1.evidence_photos[0].version, 2);
    assert.equal(
      itemA1.evidence_photos[0].evidence_kind,
      "BANK_TRANSFER_RECEIPT",
      "ev.evidence_kind must be preserved even when payment_method differs",
    );

    // 2. Month filter scopes items & total while preserving summary across all non-withdrawn requests
    const listPrev = await serviceRpc(
      "worker_portal_list_salary_advances",
      [workerA.auth, workerA.app, prevMonth, 1, 25],
      ["uuid", "uuid", "text", "integer", "integer"],
    );
    assert.equal(listPrev.month, prevMonth);
    assert.equal(listPrev.total, 1);
    assert.deepEqual(listPrev.items.map((r) => r.request_id), [reqA2]);
    assert.equal(listPrev.summary.total_count, 3);
    assert.deepEqual(listPrev.available_months, [curMonth, prevMonth]);

    // 3. Preview RPC: post-retake v2 succeeds preserving BANK_TRANSFER_RECEIPT
    const previewOk = await serviceRpc(
      "worker_portal_get_salary_advance_evidence_preview_context",
      [workerA.auth, workerA.app, reqA1, 2],
      ["uuid", "uuid", "uuid", "integer"],
    );
    assert.equal(previewOk.storage_key, evA1v2Key);
    assert.equal(previewOk.evidence_version, 2);
    assert.equal(previewOk.evidence_kind, "BANK_TRANSFER_RECEIPT");
    assert.equal(previewOk.mime_type, "image/png");

    // 4. Preview RPC: pre-retake v1 returns P0002 WORKER_NOT_FOUND
    const previewRetaken = await tryServiceRpc(
      "worker_portal_get_salary_advance_evidence_preview_context",
      [workerA.auth, workerA.app, reqA1, 1],
      ["uuid", "uuid", "uuid", "integer"],
    );
    assert.equal(previewRetaken.ok, false);
    assert.equal(previewRetaken.code, "P0002");
    assert.equal(previewRetaken.message, "WORKER_NOT_FOUND");

    // 5. Preview RPC: Worker A attempting Worker B's request -> P0002 WORKER_NOT_FOUND (zero IDOR oracle)
    const previewIdor = await tryServiceRpc(
      "worker_portal_get_salary_advance_evidence_preview_context",
      [workerA.auth, workerA.app, reqB1, 1],
      ["uuid", "uuid", "uuid", "integer"],
    );
    assert.equal(previewIdor.ok, false);
    assert.equal(previewIdor.code, "P0002");
    assert.equal(previewIdor.message, "WORKER_NOT_FOUND");

    // 6. Preview RPC: WITHDRAWN request -> P0002 WORKER_NOT_FOUND
    const previewWithdrawn = await tryServiceRpc(
      "worker_portal_get_salary_advance_evidence_preview_context",
      [workerA.auth, workerA.app, reqA4, 1],
      ["uuid", "uuid", "uuid", "integer"],
    );
    assert.equal(previewWithdrawn.ok, false);
    assert.equal(previewWithdrawn.code, "P0002");
    assert.equal(previewWithdrawn.message, "WORKER_NOT_FOUND");
  });
});
