/**
 * Phase 2 Worker Identity Backend — Real PostgreSQL 18 Acceptance & Concurrency Suite.
 *
 * Runs against an isolated PG18 cluster with UAT-equivalent locale (`LC_COLLATE='C'`,
 * `LC_CTYPE='C'`) and full migration replay, verifying:
 *   1. Lookup tri-state, leading-zero preservation, role-based CCCD visibility & invalid/unauthorized gates.
 *   2. 2-connection concurrent create race (1 profile, 1 NLD- code, 0 deadlocks), unmapped legacy barrier
 *      WITHOUT holds table, and OPEN review holds barrier.
 *   3. Lost-response retry idempotency (`Idempotency-Key`) for BOTH profile create & project attach.
 *   4. Zero-episode profile create -> later ICU/C-locale Vietnamese/CCCD/code search -> multi-project attach
 *      under one `NLD-`, legacy `hrp-` resolution, duplicate-episode guard (`visible: true/false`), & project authz.
 *   5. Intake edit (PENDING_VERIFICATION & VERIFIED), CCCD immutability, OCC version conflicts,
 *      privileged edit (multi-project PM denial, dup/hold/unmapped/account-lock guards, cross-entry sync & revisions).
 *   6. All unified legacy write paths (`full_profile_batch` v1.1/v1.2, `create_batch`, `update_own_draft_row`,
 *      `transition_submission` + `duplicate_cccd_confirmed`, `privileged_edit`, `change_request` create+approve,
 *      `resolve_cccd_review` + `apply_cccd_manual_resolution`, `worker_account_correct_cccd_admin`) + legacy reads.
 *   7. Fail-closed ACL isolation on all 7 `worker_identity_*` RPCs and all `worker_identity__internal_*` functions.
 *   8. Regression guards: coexisting unmapped legacy barrier, cross-PM DRAFT privacy, LEGACY_UNVERIFIED CCCD guard,
 *      and 2-connection deadlock-free concurrency.
 *   9. T0 review regressions: cross-project intake edit pre-attach, view-only lookup scope tightening,
 *      legacy duplicate-episode barrier (`PT409 WORKER_DUPLICATE_EPISODE`), and legacy edit personal-info sync.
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

import { runMigrationApply } from "./lib/migration-validation.mjs";

const ROOT = process.cwd();
const MIGRATION_DIR = path.join(ROOT, "supabase", "migrations");

const PRJ_1 = "prj_wid_p2_1";
const PRJ_2 = "prj_wid_p2_2";
const PRJ_3 = "prj_wid_p2_3";
const TEAM_A = "98800000-0000-4000-8000-000000000001";

let seq = 1;
let codeSeq = 1;
function nextUuid() {
  return `98810000-0000-4000-8000-${String(seq++).padStart(12, "0")}`;
}
function nextKey(prefix) {
  return `wid_p2_${prefix}_${seq++}`;
}
function nextEmpCode(year = "2026") {
  return `hrp-${year}-${String(800000 + codeSeq++).padStart(6, "0")}`;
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

async function connect(port, appName = "worker_identity_phase2") {
  const client = new Client({
    host: "127.0.0.1",
    port,
    user: "postgres",
    database: "postgres",
    application_name: appName,
    connectionTimeoutMillis: 5000,
  });
  await client.connect();
  return client;
}

describe("Phase 2 Worker Identity Backend (PG18, LC_COLLATE=C)", () => {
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
  let ADMIN = null;
  let OP_A = null;
  let OP_B = null;
  let PM_1 = null;
  let VIEWER = null;
  let OUTSIDER = null;
  let NO_ACCESS = null;
  let DISABLED = null;
  let PARTNER = null;
  let WORKER_ACTOR = null;

  let REC_A = null;
  let REC_B = null;

  const shared = {
    unmappedCccd: "002095000222",
    holdCccd: "002095000333",
    holdId: null,
    profile1Cccd: "001095000123",
    profile1Id: null,
    lockedCccd: "005095000666",
    lockedWorkerId: null,
    lockedEntryId: null,
    lockedAccountId: null,
    attachedEntryId: null,
    attachedEmpCode: null,
    attachedWorkerId: null,
    attachedWorkerCode: null,
  };

  async function roleRpcOn(client, roleName, fnName, args = [], casts = []) {
    const placeholders = args
      .map((_, i) => (casts[i] ? `$${i + 1}::${casts[i]}` : `$${i + 1}`))
      .join(", ");
    const sql = `select public.${fnName}(${placeholders}) as data`;
    await client.query(`begin; set local deadlock_timeout = '100ms'; set local statement_timeout = '15s'; set local role ${roleName}`);
    try {
      const res = await client.query(sql, args);
      await client.query("commit");
      return res.rows[0]?.data;
    } catch (err) {
      await client.query("rollback").catch(() => {});
      throw err;
    }
  }

  async function serviceRpc(fnName, args = [], casts = [], client = setup) {
    return roleRpcOn(client, "service_role", fnName, args, casts);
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
      };
    }
  }

  async function expectRpcError(fnName, args, casts, expectedCode, expectedPattern, client = setup) {
    const res = await tryServiceRpc(fnName, args, casts, client);
    assert.equal(
      res.ok,
      false,
      `Expected ${fnName} to fail with ${expectedCode}, but it succeeded: ${JSON.stringify(res.data)}`,
    );
    assert.equal(res.code, expectedCode, `Expected SQLSTATE ${expectedCode} on ${fnName}, got ${res.code}: ${res.message}`);
    if (expectedPattern) {
      assert.match(res.message, expectedPattern, `Unexpected error message on ${fnName}: ${res.message}`);
    }
    return res;
  }

  async function getNldCounter() {
    const { rows } = await setup.query(
      "select last_value::bigint as val from public.worker_code_counters where counter_key = 'NLD'",
    );
    return Number(rows[0].val);
  }

  async function getEmpCodeCounter(year = 2026) {
    const { rows } = await setup.query(
      "select coalesce((select last_sequence from public.direct_entry_employee_code_counters where employee_year = $1), 0)::int as val",
      [year],
    );
    return Number(rows[0].val);
  }

  async function seedPerson({ slug, displayName, deptId, enabled = true }) {
    const auth = nextUuid();
    const app = nextUuid();
    const personId = nextUuid();
    const empCode = `EMP-WID2-${slug.toUpperCase()}-${seq}`;
    await setup.query("insert into auth.users (id, email) values ($1::uuid, $2)", [
      auth,
      `${slug}@hrpartner.local`,
    ]);
    await setup.query(
      `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
       values ($1::uuid, $2::uuid, $3, $4, true, 1)`,
      [app, auth, displayName, enabled],
    );
    if (deptId) {
      await setup.query(
        `insert into public.organization_persons (person_id, employee_code, full_name, joined_on, status, version)
         values ($1::uuid, $2, $3, '2025-01-01', 'ACTIVE', 1)`,
        [personId, empCode, displayName],
      );
      await setup.query(
        `insert into public.organization_account_person_links (app_user_id, person_id, started_at, reason)
         values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'Seed person link')`,
        [app, personId],
      );
      await setup.query(
        `insert into public.organization_person_department_memberships (person_id, department_id, started_at, reason)
         values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'Seed dept membership')`,
        [personId, deptId],
      );
    }
    return { auth, app, name: displayName };
  }

  async function seedGroup(code, name, deptId, capabilities, teamId = null) {
    const groupId = nextUuid();
    await setup.query(
      `insert into public.authz_user_groups (group_id, code, name, description, department_id, team_id, is_system_admin, active, version)
       values ($1::uuid, $2, $3, 'Test group', $4::uuid, $5::uuid, false, true, 1)`,
      [groupId, code, name, deptId, teamId],
    );
    for (const cap of capabilities) {
      await setup.query(
        `insert into public.authz_user_group_capabilities (group_id, capability, started_at, reason)
         values ($1::uuid, $2, '2025-01-01T00:00:00Z', 'Seed cap')`,
        [groupId, cap],
      );
    }
    return groupId;
  }

  async function addGroupMember(groupId, appUserId) {
    await setup.query(
      `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason)
       values ($1::uuid, $2::uuid, 'ADMIN_ASSIGNMENT', 'Seed member')`,
      [groupId, appUserId],
    );
  }

  async function seedRecruiterAndPm({ name, appUserId, projectIds = [] }) {
    const recId = nextUuid();
    await setup.query(
      `insert into public.recruiters (recruiter_id, display_name, active, version)
       values ($1::uuid, $2, true, 1)`,
      [recId, name],
    );
    await setup.query(
      `insert into public.recruiter_provider_memberships (recruiter_id, provider_type, valid_from, is_current)
       values ($1::uuid, 'hrp', '2024-01-01', true)`,
      [recId],
    );
    await setup.query(
      `insert into public.recruiter_team_memberships (recruiter_id, team_id, valid_from, is_current)
       values ($1::uuid, $2::uuid, '2024-01-01', true)`,
      [recId, TEAM_A],
    );
    if (appUserId) {
      await setup.query(
        `insert into public.direct_entry_app_user_recruiter_links (
           app_user_id, recruiter_id, verified, is_current, valid_from, suspended_by_account_disable
         ) values ($1::uuid, $2::uuid, true, true, '2024-01-01', false)`,
        [appUserId, recId],
      );
      for (const projectId of projectIds) {
        await setup.query(
          `insert into public.direct_entry_project_manager_assignments (
             project_id, manager_recruiter_id, is_current, valid_from
           ) values ($1, $2::uuid, true, '2024-01-01')`,
          [projectId, recId],
        );
      }
    }
    return recId;
  }

  async function seedRawLegacyEntry({
    cccd,
    displayName,
    projectId = PRJ_1,
    firstWorkDate = "2026-03-01",
    createdByAppUserId = OP_A.app,
    recruiterId = REC_A,
    state = "SUBMITTED",
    workerId = null,
  }) {
    const candidateId = nextUuid();
    const submissionId = nextUuid();
    const entryId = nextUuid();
    const empCode = nextEmpCode("2026");
    const details = {
      display_name: displayName,
      gender: { state: "provided", value: "MALE" },
      date_of_birth: { state: "provided", value: "1995-05-05" },
      national_id: cccd ? { state: "provided", value: cccd } : { state: "omitted" },
      national_id_issued_at: { state: "omitted" },
      national_id_issued_place: { state: "provided", value: "Bộ Công An" },
      address: { state: "provided", value: "Hà Nội" },
      phone: { state: "provided", value: "0912000111" },
    };
    await setup.query("begin");
    try {
      await setup.query("insert into public.direct_entry_candidates (candidate_id) values ($1::uuid)", [candidateId]);
      await setup.query(
        `insert into public.direct_entry_submissions (submission_id, created_by_user_id, state, submitted_at)
         values ($1::uuid, $2::uuid, $3, null)`,
        [submissionId, createdByAppUserId, state === "REVIEW" ? "REVIEW" : "DRAFT"],
      );
      await setup.query(
        `insert into public.direct_entries (
           entry_id, submission_id, candidate_id, created_by_user_id,
           project_id, first_work_date, employee_code, worker_details,
           recruiter_id, team_id, provider_type, labor_type, version, worker_id
         ) values (
           $1::uuid, $2::uuid, $3::uuid, $4::uuid,
           $5, $6::date, $7, $8::jsonb,
           $9::uuid, $10::uuid, 'hrp', 'TEMPORARY', 1, $11::uuid
         )`,
        [
          entryId,
          submissionId,
          candidateId,
          createdByAppUserId,
          projectId,
          firstWorkDate,
          empCode,
          JSON.stringify(details),
          recruiterId,
          TEAM_A,
          workerId,
        ],
      );
      await setup.query(
        `insert into public.direct_entry_employment_status_events (
           entry_id, status, effective_date, version, actor_user_id, reason_id
         ) values ($1::uuid, 'ON', $2::date, 1, $3::uuid, null)`,
        [entryId, firstWorkDate, createdByAppUserId],
      );
      if (state === "SUBMITTED") {
        await setup.query(
          `update public.direct_entry_submissions
              set state = 'SUBMITTED', submitted_at = now(), version = 2
            where submission_id = $1::uuid`,
          [submissionId],
        );
      }
      await setup.query("commit");
    } catch (err) {
      await setup.query("rollback").catch(() => {});
      throw err;
    }
    return { entryId, submissionId, candidateId, empCode };
  }

  async function provisionWorkerAccountForEntry(entryId, expectedVersion = 1) {
    const beg = await serviceRpc(
      "worker_account_provision_begin",
      [ADMIN.auth, ADMIN.app, entryId, expectedVersion, "Provision worker account", nextKey("wa_beg")],
      ["uuid", "uuid", "uuid", "integer", "text", "text"],
    );
    const workerAuth = nextUuid();
    await setup.query("insert into auth.users (id, email) values ($1::uuid, $2)", [
      workerAuth,
      `${beg.internal_login_code}@worker.hrpartner.local`,
    ]);
    const fin = await serviceRpc(
      "worker_account_provision_finalize",
      [ADMIN.auth, ADMIN.app, entryId, beg.intent_id, beg.intent_token, workerAuth, nextKey("wa_fin")],
      ["uuid", "uuid", "uuid", "uuid", "uuid", "uuid", "text"],
    );
    return {
      auth: workerAuth,
      app: fin.app_user_id,
      workerAccountId: fin.worker_account_id,
    };
  }

  before(async () => {
    const initdb = binary("initdb");
    pgCtl = binary("pg_ctl");
    assert.ok(initdb && pgCtl, "PostgreSQL 18 initdb and pg_ctl binaries are required");

    tmpDir = await mkdtemp(path.join(os.tmpdir(), "worker-id-p2-pg18-"));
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

    setup = await connect(port, "worker_id_p2_setup");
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
      loadConfig: async () => ({ databaseUrl, projectRef: "pg18widp2", usesPooler: false }),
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

    await setup.query(
      `insert into public.direct_entry_projects (project_id, display_name, active, version)
       values ($1, 'Dự Án Phase2 Một', true, 1),
              ($2, 'Dự Án Phase2 Hai', true, 1),
              ($3, 'Dự Án Phase2 Ba', true, 1)`,
      [PRJ_1, PRJ_2, PRJ_3],
    );
    await setup.query(
      `insert into public.teams (team_id, code, display_name) values ($1::uuid, 'TEAM_WID2', 'Team WID2')`,
      [TEAM_A],
    );

    ADMIN = await seedPerson({ slug: "admin", displayName: "Admin Phase2", deptId: deptByKey.MANAGEMENT_BOD });
    await setup.query(
      `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason, is_protected, protected_reason)
       values ($1::uuid, $2::uuid, 'ADMIN_ASSIGNMENT', 'Seed Owner', true, 'PROTECTED_OWNER_ADMIN')`,
      [grpByCode.SYSTEM_ADMIN, ADMIN.app],
    );

    const grpIntake = await seedGroup("GRP_WID2_INTAKE", "Intake Operators", deptByKey.RECRUITMENT, [
      "entry_create",
      "entry_own",
      "submission_create",
      "change_request_create",
      "document_upload",
      "document_view",
    ]);
    const grpViewer = await seedGroup(
      "GRP_WID2_VIEWER",
      "View Only Non Intake",
      deptByKey.RECRUITMENT,
      ["change_review"],
      TEAM_A,
    );

    OP_A = await seedPerson({ slug: "op_a", displayName: "Operator A", deptId: deptByKey.RECRUITMENT });
    await addGroupMember(grpIntake, OP_A.app);
    REC_A = await seedRecruiterAndPm({ name: "Recruiter Op A", appUserId: OP_A.app, projectIds: [PRJ_1, PRJ_2] });

    OP_B = await seedPerson({ slug: "op_b", displayName: "Operator B", deptId: deptByKey.RECRUITMENT });
    await addGroupMember(grpIntake, OP_B.app);
    REC_B = await seedRecruiterAndPm({ name: "Recruiter Op B", appUserId: OP_B.app, projectIds: [PRJ_1] });

    PM_1 = await seedPerson({ slug: "pm_1", displayName: "Single Project PM", deptId: deptByKey.RECRUITMENT });
    await seedRecruiterAndPm({ name: "Recruiter PM1", appUserId: PM_1.app, projectIds: [PRJ_1] });

    VIEWER = await seedPerson({ slug: "viewer", displayName: "Viewer Non Intake", deptId: deptByKey.RECRUITMENT });
    await addGroupMember(grpViewer, VIEWER.app);

    OUTSIDER = await seedPerson({ slug: "outsider", displayName: "Outsider Intake", deptId: deptByKey.RECRUITMENT });
    await addGroupMember(grpIntake, OUTSIDER.app);

    NO_ACCESS = await seedPerson({ slug: "no_access", displayName: "No Access User", deptId: deptByKey.RECRUITMENT });

    DISABLED = await seedPerson({
      slug: "disabled",
      displayName: "Disabled Admin",
      deptId: deptByKey.MANAGEMENT_BOD,
      enabled: false,
    });
    await addGroupMember(grpByCode.SYSTEM_ADMIN, DISABLED.app);

    // Real Vendor Partner account (for 42501 isolation check)
    await serviceRpc(
      "direct_entry_create_vendor",
      [ADMIN.auth, ADMIN.app, 0, "V_WID2_1", "Vendor WID2", "2025-01-01", "Seed vendor", nextKey("cv")],
      ["uuid", "uuid", "integer", "text", "text", "date", "text", "text"],
    );
    const pb = await serviceRpc(
      "partner_account_provision_begin",
      [ADMIN.auth, ADMIN.app, "VENDOR", "V_WID2_1", "Begin vendor", nextKey("pb")],
      ["uuid", "uuid", "text", "text", "text", "text"],
    );
    const partnerAuth = nextUuid();
    await setup.query("insert into auth.users (id, email) values ($1::uuid, $2)", [
      partnerAuth,
      "vendor.wid2@hrpartner.local",
    ]);
    const pf = await serviceRpc(
      "partner_account_provision_finalize",
      [ADMIN.auth, ADMIN.app, "VENDOR", "V_WID2_1", pb.intent_id, pb.intent_token, partnerAuth, null, null, nextKey("pf")],
      ["uuid", "uuid", "text", "text", "uuid", "uuid", "uuid", "text", "timestamptz", "text"],
    );
    PARTNER = { auth: partnerAuth, app: pf.app_user_id };

    // Real Worker Portal account (for 42501 isolation check in Scenario 1)
    const workerSeedProfile = await serviceRpc(
      "worker_identity_create_profile",
      [
        ADMIN.auth,
        ADMIN.app,
        JSON.stringify({ national_id: "099095000999", display_name: "Người Lao Động Portal", date_of_birth: "1995-09-09" }),
        nextKey("w_seed_p"),
      ],
      ["uuid", "uuid", "jsonb", "text"],
    );
    const workerSeedEp = await serviceRpc(
      "worker_identity_attach_project",
      [
        ADMIN.auth,
        ADMIN.app,
        workerSeedProfile.profile.worker_id,
        JSON.stringify({
          project_id: PRJ_1,
          first_work_date: "2026-02-01",
          recruiter_id: REC_A,
          labor_type: "TEMPORARY",
          submission_state: "SUBMITTED",
        }),
        nextKey("w_seed_a"),
      ],
      ["uuid", "uuid", "uuid", "jsonb", "text"],
    );
    WORKER_ACTOR = await provisionWorkerAccountForEntry(workerSeedEp.entry_id, 1);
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

  it("1. Lookup tri-state, leading-zero CCCD preservation, role-based visibility & unauthorized/invalid rejection", async () => {
    const { rows: [locale] } = await setup.query(
      "select datcollate as collate_val, datctype as ctype_val from pg_catalog.pg_database where datname = current_database()",
    );
    assert.equal(locale.collate_val, "C", "PG18 cluster must run with UAT-equivalent LC_COLLATE=C");
    assert.equal(locale.ctype_val, "C", "PG18 cluster must run with UAT-equivalent LC_CTYPE=C");

    const cccd = shared.profile1Cccd; // "001095000123"
    const expectedRef = `CCCD#${sha256(cccd).slice(0, 8)}`;

    // NOT_FOUND before creation; intake operator sees full CCCD + masked + cccd_ref
    const beforeCreate = await serviceRpc(
      "worker_identity_lookup_by_cccd",
      [OP_A.auth, OP_A.app, cccd],
      ["uuid", "uuid", "text"],
    );
    assert.equal(beforeCreate.status, "NOT_FOUND");
    assert.equal(beforeCreate.national_id, cccd);
    assert.equal(beforeCreate.national_id_masked, "001******123");
    assert.equal(beforeCreate.cccd_ref, expectedRef);
    assert.equal(beforeCreate.profile, null);
    assert.equal(beforeCreate.reconciliation, null);

    // Create canonical profile preserving leading zeros
    const created = await serviceRpc(
      "worker_identity_create_profile",
      [
        OP_A.auth,
        OP_A.app,
        JSON.stringify({
          national_id: cccd,
          display_name: "Nguyễn Văn Một",
          date_of_birth: "1995-01-15",
          gender: "MALE",
          phone: "0901000123",
          address: "Hà Nội",
        }),
        nextKey("s1_create"),
      ],
      ["uuid", "uuid", "jsonb", "text"],
    );
    assert.equal(created.outcome, "CREATED");
    assert.equal(created.created, true);
    assert.equal(created.replayed, false);
    assert.equal(created.profile.national_id, cccd);
    assert.equal(created.profile.national_id_masked, "001******123");
    assert.equal(created.profile.cccd_ref, expectedRef);
    assert.match(created.profile.worker_code, /^NLD-[0-9]{7,}$/);
    shared.profile1Id = created.profile.worker_id;

    // EXISTING_PROFILE for intake operator -> full CCCD + masked + cccd_ref
    const intakeLookup = await serviceRpc(
      "worker_identity_lookup_by_cccd",
      [OP_A.auth, OP_A.app, cccd],
      ["uuid", "uuid", "text"],
    );
    assert.equal(intakeLookup.status, "EXISTING_PROFILE");
    assert.equal(intakeLookup.national_id, cccd);
    assert.equal(intakeLookup.national_id_masked, "001******123");
    assert.equal(intakeLookup.cccd_ref, expectedRef);
    assert.equal(intakeLookup.profile.worker_id, shared.profile1Id);
    assert.equal(intakeLookup.profile.national_id, cccd);
    assert.equal(intakeLookup.profile.national_id_masked, "001******123");
    assert.equal(intakeLookup.profile.cccd_ref, expectedRef);

    // SEC-27: Out-of-scope view-only non-intake user BEFORE attaching TEAM_A episode -> uniform NOT_FOUND (zero existence oracle & 0 PII leaked)
    const viewerPreAttachLookup = await serviceRpc(
      "worker_identity_lookup_by_cccd",
      [VIEWER.auth, VIEWER.app, cccd],
      ["uuid", "uuid", "text"],
    );
    assert.equal(viewerPreAttachLookup.status, "NOT_FOUND");
    assert.equal(viewerPreAttachLookup.profile, null);
    assert.equal(viewerPreAttachLookup.national_id, null);
    assert.equal(viewerPreAttachLookup.national_id_masked, "001******123");
    assert.equal(viewerPreAttachLookup.cccd_ref, expectedRef);
    const viewerPreAttachJson = JSON.stringify(viewerPreAttachLookup);
    for (const secret of ["Nguyễn Văn Một", "0901000123", "Hà Nội", "1995-01-15", shared.profile1Id]) {
      assert.equal(viewerPreAttachJson.includes(secret), false, `Out-of-scope lookup must not leak ${secret}`);
    }

    // Attach a TEAM_A episode so team-scoped VIEWER is now in scope for lookup_by_cccd and get_profile
    await serviceRpc(
      "worker_identity_attach_project",
      [
        OP_A.auth,
        OP_A.app,
        shared.profile1Id,
        JSON.stringify({
          project_id: PRJ_1,
          first_work_date: "2026-02-15",
          recruiter_id: REC_A,
          labor_type: "TEMPORARY",
          submission_state: "SUBMITTED",
        }),
        nextKey("s1_attach"),
      ],
      ["uuid", "uuid", "uuid", "jsonb", "text"],
    );

    // In-scope view-only non-intake lookup_by_cccd -> national_id = null, masked + cccd_ref preserved
    const viewerLookup = await serviceRpc(
      "worker_identity_lookup_by_cccd",
      [VIEWER.auth, VIEWER.app, cccd],
      ["uuid", "uuid", "text"],
    );
    assert.equal(viewerLookup.status, "EXISTING_PROFILE");
    assert.equal(viewerLookup.national_id, null);
    assert.equal(viewerLookup.national_id_masked, "001******123");
    assert.equal(viewerLookup.cccd_ref, expectedRef);
    assert.equal(viewerLookup.profile.national_id, null);
    assert.equal(viewerLookup.profile.national_id_masked, "001******123");
    assert.equal(viewerLookup.profile.cccd_ref, expectedRef);

    // View-only non-intake get_profile with revisions masks raw CCCD in both summary and revision snapshots
    const viewerDetail = await serviceRpc(
      "worker_identity_get_profile",
      [VIEWER.auth, VIEWER.app, shared.profile1Id, true],
      ["uuid", "uuid", "uuid", "boolean"],
    );
    assert.equal(viewerDetail.national_id, null);
    assert.equal(viewerDetail.national_id_masked, "001******123");
    assert.equal(viewerDetail.revisions[0].after_snapshot.national_id_normalized, "001******123");

    // Unauthorized, disabled, partner, and worker actors all fail with 42501
    for (const deniedActor of [NO_ACCESS, DISABLED, PARTNER, WORKER_ACTOR]) {
      await expectRpcError(
        "worker_identity_lookup_by_cccd",
        [deniedActor.auth, deniedActor.app, cccd],
        ["uuid", "uuid", "text"],
        "42501",
      );
    }

    // Invalid CCCDs fail with 22023 WORKER_NATIONAL_ID_INVALID
    for (const badCccd of ["000000000000", "123456789", "abc"]) {
      await expectRpcError(
        "worker_identity_lookup_by_cccd",
        [OP_A.auth, OP_A.app, badCccd],
        ["uuid", "uuid", "text"],
        "22023",
        /WORKER_NATIONAL_ID_INVALID/,
      );
      await expectRpcError(
        "worker_identity_create_profile",
        [OP_A.auth, OP_A.app, JSON.stringify({ national_id: badCccd, display_name: "Bad CCCD" }), nextKey("bad_cccd")],
        ["uuid", "uuid", "jsonb", "text"],
        "22023",
        /WORKER_NATIONAL_ID_INVALID/,
      );
    }
  });

  it("2. Concurrent create by 2 accounts (strictly 1 row & 1 counter) + unmapped legacy barrier WITHOUT holds + OPEN hold", async () => {
    const raceCccd = "002095000111";
    const c1 = await connect(port, "wid_p2_race_a");
    const c2 = await connect(port, "wid_p2_race_b");
    clients.push(c1, c2);

    const counterBeforeRace = await getNldCounter();
    const [rA, rB] = await Promise.all([
      tryServiceRpc(
        "worker_identity_create_profile",
        [
          OP_A.auth,
          OP_A.app,
          JSON.stringify({ national_id: raceCccd, display_name: "Concurrent Worker A" }),
          nextKey("race_a"),
        ],
        ["uuid", "uuid", "jsonb", "text"],
        c1,
      ),
      tryServiceRpc(
        "worker_identity_create_profile",
        [
          OP_B.auth,
          OP_B.app,
          JSON.stringify({ national_id: raceCccd, display_name: "Concurrent Worker B" }),
          nextKey("race_b"),
        ],
        ["uuid", "uuid", "jsonb", "text"],
        c2,
      ),
    ]);

    assert.equal(rA.ok, true, `Account A should succeed: ${JSON.stringify(rA)}`);
    assert.equal(rB.ok, true, `Account B should succeed: ${JSON.stringify(rB)}`);
    assert.notEqual(rA.code, "40P01");
    assert.notEqual(rB.code, "40P01");

    const outcomes = [rA.data, rB.data];
    const createdOnes = outcomes.filter((o) => o.outcome === "CREATED" && o.created === true);
    const existingOnes = outcomes.filter((o) => o.outcome === "EXISTING_PROFILE" && o.created === false);
    assert.equal(createdOnes.length, 1, `Expected strictly 1 CREATED, got ${JSON.stringify(outcomes)}`);
    assert.equal(existingOnes.length, 1, `Expected strictly 1 EXISTING_PROFILE, got ${JSON.stringify(outcomes)}`);
    assert.equal(rA.data.profile.worker_id, rB.data.profile.worker_id);
    assert.equal(rA.data.profile.worker_code, rB.data.profile.worker_code);

    const { rows: raceRows } = await setup.query(
      "select worker_id::text, worker_code from public.worker_profiles where national_id_normalized = $1",
      [raceCccd],
    );
    assert.equal(raceRows.length, 1);
    assert.equal(await getNldCounter(), counterBeforeRace + 1, "worker_code_counters must increment by strictly 1");

    // Unmapped legacy SUBMITTED direct_entries row while worker_identity_review_holds is EMPTY
    const { rows: [holdsBefore] } = await setup.query(
      "select count(*)::int as cnt from public.worker_identity_review_holds",
    );
    assert.equal(holdsBefore.cnt, 0, "worker_identity_review_holds must be empty for unmapped-legacy test");

    await seedRawLegacyEntry({
      cccd: shared.unmappedCccd,
      displayName: "Legacy Unmapped Worker",
      state: "SUBMITTED",
      workerId: null,
    });

    const unmappedLookup = await serviceRpc(
      "worker_identity_lookup_by_cccd",
      [OP_A.auth, OP_A.app, shared.unmappedCccd],
      ["uuid", "uuid", "text"],
    );
    assert.equal(unmappedLookup.status, "NEEDS_RECONCILIATION");
    assert.equal(unmappedLookup.profile, null);
    assert.equal(unmappedLookup.reconciliation.reason, "UNMAPPED_LEGACY_ENTRIES");
    assert.equal(unmappedLookup.reconciliation.unmapped_entry_count, 1);
    assert.equal(unmappedLookup.reconciliation.hold_id, null);

    const counterBeforeUnmapped = await getNldCounter();
    await expectRpcError(
      "worker_identity_create_profile",
      [
        OP_A.auth,
        OP_A.app,
        JSON.stringify({ national_id: shared.unmappedCccd, display_name: "Must Block" }),
        nextKey("unmapped_create"),
      ],
      ["uuid", "uuid", "jsonb", "text"],
      "PT409",
      /WORKER_IDENTITY_REVIEW_REQUIRED/,
    );
    const { rows: unmappedProfiles } = await setup.query(
      "select count(*)::int as cnt from public.worker_profiles where national_id_normalized = $1",
      [shared.unmappedCccd],
    );
    assert.equal(unmappedProfiles[0].cnt, 0);
    assert.equal(await getNldCounter(), counterBeforeUnmapped, "blocked unmapped create must not burn NLD- counter");

    // OPEN hold in worker_identity_review_holds
    const { rows: [holdRow] } = await setup.query(
      `insert into public.worker_identity_review_holds (national_id_normalized, hold_status, hold_reason)
       values ($1, 'OPEN', 'LEGACY_IDENTITY_CONFLICT')
       returning hold_id::text`,
      [shared.holdCccd],
    );
    shared.holdId = holdRow.hold_id;

    const holdLookup = await serviceRpc(
      "worker_identity_lookup_by_cccd",
      [OP_A.auth, OP_A.app, shared.holdCccd],
      ["uuid", "uuid", "text"],
    );
    assert.equal(holdLookup.status, "NEEDS_RECONCILIATION");
    assert.equal(holdLookup.reconciliation.reason, "HOLD_OPEN");
    assert.equal(holdLookup.reconciliation.hold_id, shared.holdId);
    assert.equal(holdLookup.reconciliation.hold_reason, "LEGACY_IDENTITY_CONFLICT");

    await expectRpcError(
      "worker_identity_create_profile",
      [
        OP_A.auth,
        OP_A.app,
        JSON.stringify({ national_id: shared.holdCccd, display_name: "Hold Blocked" }),
        nextKey("hold_create"),
      ],
      ["uuid", "uuid", "jsonb", "text"],
      "PT409",
      /WORKER_IDENTITY_REVIEW_REQUIRED/,
    );
    assert.equal(await getNldCounter(), counterBeforeUnmapped, "blocked OPEN hold create must not burn NLD- counter");
  });

  it("3. Lost response after server commit + retry idempotency (separate keys for create & attach)", async () => {
    const createCccd = "003095000111";
    const createKey = nextKey("idem_create");
    const createPayload = {
      national_id: createCccd,
      display_name: "Phạm Thị Retry",
      date_of_birth: "1996-03-10",
      gender: "FEMALE",
    };

    const firstCreate = await serviceRpc(
      "worker_identity_create_profile",
      [OP_A.auth, OP_A.app, JSON.stringify(createPayload), createKey],
      ["uuid", "uuid", "jsonb", "text"],
    );
    assert.equal(firstCreate.outcome, "CREATED");
    assert.equal(firstCreate.created, true);
    assert.equal(firstCreate.replayed, false);
    const nldAfterFirstCreate = await getNldCounter();

    // Replay same key + same payload -> exact saved worker_id & worker_code, replayed=true, zero counter burn
    const replayedCreate = await serviceRpc(
      "worker_identity_create_profile",
      [OP_A.auth, OP_A.app, JSON.stringify(createPayload), createKey],
      ["uuid", "uuid", "jsonb", "text"],
    );
    assert.equal(replayedCreate.replayed, true);
    assert.equal(replayedCreate.profile.worker_id, firstCreate.profile.worker_id);
    assert.equal(replayedCreate.profile.worker_code, firstCreate.profile.worker_code);
    assert.equal(await getNldCounter(), nldAfterFirstCreate);

    const { rows: createRows } = await setup.query(
      "select count(*)::int as cnt from public.worker_profiles where national_id_normalized = $1",
      [createCccd],
    );
    assert.equal(createRows[0].cnt, 1);

    // Same key + different payload -> 22023 idempotency key reused with different input
    await expectRpcError(
      "worker_identity_create_profile",
      [
        OP_A.auth,
        OP_A.app,
        JSON.stringify({ ...createPayload, display_name: "Different Payload Name" }),
        createKey,
      ],
      ["uuid", "uuid", "jsonb", "text"],
      "22023",
      /idempotency key reused with different input/i,
    );

    // Attach project uses a SEPARATE Idempotency-Key
    const attachKey = nextKey("idem_attach");
    assert.notEqual(attachKey, createKey);
    const attachPayload = {
      project_id: PRJ_1,
      first_work_date: "2026-04-01",
      recruiter_id: REC_A,
      labor_type: "TEMPORARY",
      submission_state: "SUBMITTED",
    };

    const firstAttach = await serviceRpc(
      "worker_identity_attach_project",
      [OP_A.auth, OP_A.app, firstCreate.profile.worker_id, JSON.stringify(attachPayload), attachKey],
      ["uuid", "uuid", "uuid", "jsonb", "text"],
    );
    assert.equal(firstAttach.outcome, "CREATED");
    assert.equal(firstAttach.created, true);
    assert.equal(firstAttach.replayed, false);
    assert.match(firstAttach.employee_code, /^hrp-2026-[0-9]{6}$/);
    const hrpAfterFirstAttach = await getEmpCodeCounter(2026);

    // Replay same attach key + same payload -> exact entry_id & employee_code, replayed=true, zero hrp- burn
    const replayedAttach = await serviceRpc(
      "worker_identity_attach_project",
      [OP_A.auth, OP_A.app, firstCreate.profile.worker_id, JSON.stringify(attachPayload), attachKey],
      ["uuid", "uuid", "uuid", "jsonb", "text"],
    );
    assert.equal(replayedAttach.replayed, true);
    assert.equal(replayedAttach.entry_id, firstAttach.entry_id);
    assert.equal(replayedAttach.employee_code, firstAttach.employee_code);
    assert.equal(await getEmpCodeCounter(2026), hrpAfterFirstAttach);

    const { rows: epRows } = await setup.query(
      "select count(*)::int as cnt from public.direct_entries where worker_id = $1::uuid",
      [firstCreate.profile.worker_id],
    );
    assert.equal(epRows[0].cnt, 1);

    // Same attach key + different payload -> 22023
    await expectRpcError(
      "worker_identity_attach_project",
      [
        OP_A.auth,
        OP_A.app,
        firstCreate.profile.worker_id,
        JSON.stringify({ ...attachPayload, first_work_date: "2026-04-02" }),
        attachKey,
      ],
      ["uuid", "uuid", "uuid", "jsonb", "text"],
      "22023",
      /idempotency key reused with different input/i,
    );
  });

  it("4. Zero-episode profile -> search back (Vietnamese C-locale / CCCD / NLD-) -> attach multiple projects & duplicate/scope guards", async () => {
    const workerCccd = "004095000444";
    const created = await serviceRpc(
      "worker_identity_create_profile",
      [
        OP_A.auth,
        OP_A.app,
        JSON.stringify({
          national_id: workerCccd,
          display_name: "Nguyễn Thị Ánh",
          date_of_birth: "1997-07-07",
          gender: "FEMALE",
        }),
        nextKey("s4_create"),
      ],
      ["uuid", "uuid", "jsonb", "text"],
    );
    const workerId = created.profile.worker_id;
    const workerCode = created.profile.worker_code;
    assert.equal(created.profile.episode_count, 0);

    // (a) Search by uppercase/accented and NFD Vietnamese name on LC_COLLATE='C'
    for (const q of ["NGUYỄN THỊ ÁNH", "thị ánh", "Nguyê\u0303n Thi\u0323 A\u0301nh"]) {
      const res = await serviceRpc(
        "worker_identity_search_profiles",
        [OP_A.auth, OP_A.app, q, null, null, 20, 0],
        ["uuid", "uuid", "text", "text", "text", "integer", "integer"],
      );
      assert.equal(res.total, 1, `Vietnamese search '${q}' must find zero-episode profile`);
      assert.equal(res.items[0].worker_id, workerId);
      assert.equal(res.items[0].episode_count, 0);
      assert.equal(res.items[0].matched_via, "NAME");
    }

    // (b) Search by exact CCCD with leading zeros
    const byCccd = await serviceRpc(
      "worker_identity_search_profiles",
      [OP_A.auth, OP_A.app, null, workerCccd, null, 20, 0],
      ["uuid", "uuid", "text", "text", "text", "integer", "integer"],
    );
    assert.equal(byCccd.total, 1);
    assert.equal(byCccd.items[0].worker_id, workerId);
    assert.equal(byCccd.items[0].national_id, workerCccd);
    assert.equal(byCccd.items[0].matched_via, "CCCD");

    // (c) Search by primary NLD- worker_code
    const byCode = await serviceRpc(
      "worker_identity_search_profiles",
      [OP_A.auth, OP_A.app, null, null, workerCode, 20, 0],
      ["uuid", "uuid", "text", "text", "text", "integer", "integer"],
    );
    assert.equal(byCode.total, 1);
    assert.equal(byCode.items[0].worker_id, workerId);
    assert.equal(byCode.items[0].worker_code, workerCode);
    assert.equal(byCode.items[0].matched_via, "CODE");

    // Unrelated intake actor without scope can discover profile globally (Item 5.1) with masked PII & 0 episodes; non-intake VIEWER still sees 0 / 42501
    const outsiderSearch = await serviceRpc(
      "worker_identity_search_profiles",
      [OUTSIDER.auth, OUTSIDER.app, "Nguyễn Thị Ánh", null, null, 20, 0],
      ["uuid", "uuid", "text", "text", "text", "integer", "integer"],
    );
    assert.equal(outsiderSearch.total, 1);
    assert.equal(outsiderSearch.items.length, 1);
    assert.equal(outsiderSearch.items[0].worker_id, workerId);
    assert.equal(outsiderSearch.items[0].in_my_scope, false);
    assert.equal(outsiderSearch.items[0].national_id, null);
    assert.equal(outsiderSearch.items[0].national_id_masked, "004******444");
    assert.equal(outsiderSearch.items[0].phone, null);
    assert.equal(outsiderSearch.items[0].phone_masked, false);

    const outsiderProfile = await serviceRpc(
      "worker_identity_get_profile",
      [OUTSIDER.auth, OUTSIDER.app, workerId, false],
      ["uuid", "uuid", "uuid", "boolean"],
    );
    assert.equal(outsiderProfile.worker_id, workerId);
    assert.equal(outsiderProfile.national_id, null);
    assert.equal(outsiderProfile.national_id_masked, "004******444");
    assert.equal(outsiderProfile.phone, null);
    assert.equal(outsiderProfile.phone_masked, false);
    assert.deepEqual(outsiderProfile.episodes, []);

    const viewerSearch = await serviceRpc(
      "worker_identity_search_profiles",
      [VIEWER.auth, VIEWER.app, "Nguyễn Thị Ánh", null, null, 20, 0],
      ["uuid", "uuid", "text", "text", "text", "integer", "integer"],
    );
    assert.equal(viewerSearch.total, 0);
    await expectRpcError(
      "worker_identity_get_profile",
      [VIEWER.auth, VIEWER.app, workerId, false],
      ["uuid", "uuid", "uuid", "boolean"],
      "42501",
      /WORKER_PROFILE_ACCESS_DENIED/,
    );

    // Attach Project 1 (SUBMITTED) and Project 2 (SUBMITTED) under same NLD-
    const ep1 = await serviceRpc(
      "worker_identity_attach_project",
      [
        OP_A.auth,
        OP_A.app,
        workerId,
        JSON.stringify({
          project_id: PRJ_1,
          first_work_date: "2026-05-01",
          recruiter_id: REC_A,
          labor_type: "TEMPORARY",
          submission_state: "SUBMITTED",
        }),
        nextKey("s4_ep1"),
      ],
      ["uuid", "uuid", "uuid", "jsonb", "text"],
    );
    const ep2 = await serviceRpc(
      "worker_identity_attach_project",
      [
        OP_A.auth,
        OP_A.app,
        workerId,
        JSON.stringify({
          project_id: PRJ_2,
          first_work_date: "2026-05-10",
          recruiter_id: REC_A,
          labor_type: "TEMPORARY",
          submission_state: "SUBMITTED",
        }),
        nextKey("s4_ep2"),
      ],
      ["uuid", "uuid", "uuid", "jsonb", "text"],
    );

    assert.equal(ep1.outcome, "CREATED");
    assert.equal(ep2.outcome, "CREATED");
    assert.notEqual(ep1.entry_id, ep2.entry_id);
    assert.notEqual(ep1.employee_code, ep2.employee_code);
    assert.equal(ep1.worker_id, workerId);
    assert.equal(ep2.worker_id, workerId);
    assert.equal(ep1.worker_code, workerCode);
    assert.equal(ep2.worker_code, workerCode);

    shared.attachedEntryId = ep1.entry_id;
    shared.attachedEmpCode = ep1.employee_code;
    shared.attachedWorkerId = workerId;
    shared.attachedWorkerCode = workerCode;

    // Project 1's employee_code & history remain intact
    const detail = await serviceRpc(
      "worker_identity_get_profile",
      [OP_A.auth, OP_A.app, workerId, false],
      ["uuid", "uuid", "uuid", "boolean"],
    );
    assert.equal(detail.episode_count, 2);
    const ep1Detail = detail.episodes.find((e) => e.entry_id === ep1.entry_id);
    assert.equal(ep1Detail.employee_code, ep1.employee_code);
    assert.equal(ep1Detail.project_id, PRJ_1);

    // Search by legacy hrp- employee_code resolves exact (worker_id, matched_entry_id)
    const byLegacyCode = await serviceRpc(
      "worker_identity_search_profiles",
      [OP_A.auth, OP_A.app, null, null, ep1.employee_code, 20, 0],
      ["uuid", "uuid", "text", "text", "text", "integer", "integer"],
    );
    assert.equal(byLegacyCode.total, 1);
    assert.equal(byLegacyCode.items[0].worker_id, workerId);
    assert.equal(byLegacyCode.items[0].matched_via, "CODE");
    assert.equal(byLegacyCode.items[0].matched_entry_id, ep1.entry_id);

    const resolvedCode = await serviceRpc("worker_identity_resolve_code", [ep1.employee_code], ["text"]);
    assert.equal(resolvedCode.found, true);
    assert.equal(resolvedCode.resolution_kind, "LEGACY_ENTRY_CODE");
    assert.equal(resolvedCode.worker_id, workerId);
    assert.equal(resolvedCode.worker_code, workerCode);
    assert.equal(resolvedCode.entry_id, ep1.entry_id);

    // Duplicate (worker_id, project_id_1, first_work_date) with NEW Idempotency-Key -> EXISTING_EPISODE, no hrp- burn
    const hrpBeforeDup = await getEmpCodeCounter(2026);
    const dupEp = await serviceRpc(
      "worker_identity_attach_project",
      [
        OP_A.auth,
        OP_A.app,
        workerId,
        JSON.stringify({
          project_id: PRJ_1,
          first_work_date: "2026-05-01",
          recruiter_id: REC_A,
          labor_type: "TEMPORARY",
          submission_state: "SUBMITTED",
        }),
        nextKey("s4_ep1_dup"),
      ],
      ["uuid", "uuid", "uuid", "jsonb", "text"],
    );
    assert.equal(dupEp.outcome, "EXISTING_EPISODE");
    assert.equal(dupEp.created, false);
    assert.equal(dupEp.entry_id, ep1.entry_id);
    assert.equal(dupEp.employee_code, ep1.employee_code);
    assert.equal(dupEp.visible, true);
    assert.equal(await getEmpCodeCounter(2026), hrpBeforeDup);

    // Another user owns an existing DRAFT -> other PM on same project gets visible: false (no draft leak)
    const draftEp = await serviceRpc(
      "worker_identity_attach_project",
      [
        OP_A.auth,
        OP_A.app,
        workerId,
        JSON.stringify({
          project_id: PRJ_1,
          first_work_date: "2026-06-15",
          recruiter_id: REC_A,
          labor_type: "TEMPORARY",
          submission_state: "DRAFT",
        }),
        nextKey("s4_draft_a"),
      ],
      ["uuid", "uuid", "uuid", "jsonb", "text"],
    );
    assert.equal(draftEp.outcome, "CREATED");
    assert.equal(draftEp.submission_state, "DRAFT");
    assert.equal(draftEp.visible, true);

    const hiddenDraftCollision = await serviceRpc(
      "worker_identity_attach_project",
      [
        OP_B.auth,
        OP_B.app,
        workerId,
        JSON.stringify({
          project_id: PRJ_1,
          first_work_date: "2026-06-15",
          recruiter_id: REC_B,
          labor_type: "TEMPORARY",
          submission_state: "SUBMITTED",
        }),
        nextKey("s4_draft_b"),
      ],
      ["uuid", "uuid", "uuid", "jsonb", "text"],
    );
    assert.equal(hiddenDraftCollision.outcome, "EXISTING_EPISODE");
    assert.equal(hiddenDraftCollision.created, false);
    assert.equal(hiddenDraftCollision.submission_state, "DRAFT");
    assert.equal(hiddenDraftCollision.visible, false);
    assert.equal(hiddenDraftCollision.entry_id, null);
    assert.equal(hiddenDraftCollision.employee_code, null);
    assert.equal(hiddenDraftCollision.submission_id, null);

    // Target project authorization enforced (42501 when actor lacks permission on target project)
    await expectRpcError(
      "worker_identity_attach_project",
      [
        OP_B.auth,
        OP_B.app,
        workerId,
        JSON.stringify({
          project_id: PRJ_2,
          first_work_date: "2026-06-20",
          recruiter_id: REC_B,
          labor_type: "TEMPORARY",
        }),
        nextKey("s4_unauth_prj2"),
      ],
      ["uuid", "uuid", "uuid", "jsonb", "text"],
      "42501",
      /PROJECT_SCOPE_DENIED/,
    );
    await expectRpcError(
      "worker_identity_attach_project",
      [
        OP_A.auth,
        OP_A.app,
        workerId,
        JSON.stringify({
          project_id: PRJ_3,
          first_work_date: "2026-06-20",
          recruiter_id: REC_A,
          labor_type: "TEMPORARY",
        }),
        nextKey("s4_unauth_prj3"),
      ],
      ["uuid", "uuid", "uuid", "jsonb", "text"],
      "42501",
      /PROJECT_SCOPE_DENIED/,
    );
  });

  it("5. Intake edit (PENDING_VERIFICATION & VERIFIED), CCCD immutability, OCC conflicts, privileged edit, multi-project PM denial & account lock", async () => {
    const startCccd = "005095000555";
    const created = await serviceRpc(
      "worker_identity_create_profile",
      [
        OP_A.auth,
        OP_A.app,
        JSON.stringify({
          national_id: startCccd,
          display_name: "Trần Văn Năm",
          date_of_birth: "1994-05-05",
          gender: "MALE",
          phone: "0905000111",
          address: "Hà Nội",
        }),
        nextKey("s5_create"),
      ],
      ["uuid", "uuid", "jsonb", "text"],
    );
    const workerId = created.profile.worker_id;
    assert.equal(created.profile.identity_status, "PENDING_VERIFICATION");
    assert.equal(created.profile.version, 1);

    // Attach PRJ_1 and PRJ_2 so worker is multi-project
    const ep1 = await serviceRpc(
      "worker_identity_attach_project",
      [
        OP_A.auth,
        OP_A.app,
        workerId,
        JSON.stringify({
          project_id: PRJ_1,
          first_work_date: "2026-07-01",
          recruiter_id: REC_A,
          labor_type: "TEMPORARY",
          submission_state: "SUBMITTED",
        }),
        nextKey("s5_ep1"),
      ],
      ["uuid", "uuid", "uuid", "jsonb", "text"],
    );
    const ep2 = await serviceRpc(
      "worker_identity_attach_project",
      [
        OP_A.auth,
        OP_A.app,
        workerId,
        JSON.stringify({
          project_id: PRJ_2,
          first_work_date: "2026-07-02",
          recruiter_id: REC_A,
          labor_type: "TEMPORARY",
          submission_state: "SUBMITTED",
        }),
        nextKey("s5_ep2"),
      ],
      ["uuid", "uuid", "uuid", "jsonb", "text"],
    );

    // Intake edit on PENDING_VERIFICATION
    const upd1 = await serviceRpc(
      "worker_identity_update_profile_intake",
      [
        OP_A.auth,
        OP_A.app,
        workerId,
        1,
        JSON.stringify({ display_name: "Trần Văn Năm Mới", phone: "0905000222", address: "Đà Nẵng" }),
        nextKey("s5_intake_1"),
      ],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text"],
    );
    assert.equal(upd1.version, 2);
    assert.deepEqual([...upd1.changed_fields].sort(), ["address", "display_name", "phone"]);

    const { rows: [rev2] } = await setup.query(
      `select source_flow, actor_user_id::text, changed_fields, before_snapshot, after_snapshot
         from public.worker_profile_revisions
        where worker_id = $1::uuid and version = 2`,
      [workerId],
    );
    assert.equal(rev2.source_flow, "INTAKE_UPDATE");
    assert.equal(rev2.actor_user_id, OP_A.app);
    assert.deepEqual([...rev2.changed_fields].sort(), ["address", "display_name", "phone"]);
    assert.equal(rev2.before_snapshot.display_name, "Trần Văn Năm");
    assert.equal(rev2.after_snapshot.display_name, "Trần Văn Năm Mới");
    assert.equal(rev2.before_snapshot.phone, "0905000111");
    assert.equal(rev2.after_snapshot.phone, "0905000222");

    // Promote profile to VERIFIED and confirm intake edit STILL updates personal fields
    await setup.query(
      "update public.worker_profiles set identity_status = 'VERIFIED' where worker_id = $1::uuid",
      [workerId],
    );
    const upd2 = await serviceRpc(
      "worker_identity_update_profile_intake",
      [
        OP_A.auth,
        OP_A.app,
        workerId,
        2,
        JSON.stringify({ phone: "0905000333", address: "Hải Phòng" }),
        nextKey("s5_intake_2"),
      ],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text"],
    );
    assert.equal(upd2.version, 3);
    assert.equal(upd2.profile.identity_status, "VERIFIED");
    assert.equal(upd2.profile.phone, "0905000333");
    assert.equal(upd2.profile.address, "Hải Phòng");

    // Intake edit attempting to alter saved national_id -> 42501 WORKER_CCCD_IMMUTABLE_IN_INTAKE
    await expectRpcError(
      "worker_identity_update_profile_intake",
      [OP_A.auth, OP_A.app, workerId, 3, JSON.stringify({ national_id: "005095000599" }), nextKey("s5_cccd_block")],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text"],
      "42501",
      /WORKER_CCCD_IMMUTABLE_IN_INTAKE/,
    );

    // OCC version conflict on BOTH intake edit and privileged edit -> PT409 VERSION_CONFLICT
    await expectRpcError(
      "worker_identity_update_profile_intake",
      [OP_A.auth, OP_A.app, workerId, 1, JSON.stringify({ phone: "0905000444" }), nextKey("s5_occ_intake")],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text"],
      "PT409",
      /VERSION_CONFLICT/,
    );
    await expectRpcError(
      "worker_identity_privileged_edit_profile",
      [ADMIN.auth, ADMIN.app, workerId, 1, JSON.stringify({ phone: "0905000444" }), "OCC check", nextKey("s5_occ_priv")],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text", "text"],
      "PT409",
      /VERSION_CONFLICT/,
    );

    // Single-project PM changing CCCD of multi-project worker -> 42501 WORKER_PROFILE_MULTI_EPISODE_EDIT_DENIED
    await expectRpcError(
      "worker_identity_privileged_edit_profile",
      [
        PM_1.auth,
        PM_1.app,
        workerId,
        3,
        JSON.stringify({ national_id: "005095000577" }),
        "PM attempting multi-project edit",
        nextKey("s5_pm_multi"),
      ],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text", "text"],
      "42501",
      /WORKER_PROFILE_MULTI_EPISODE_EDIT_DENIED/,
    );

    // Zero-authority outsider -> 42501 WORKER_PRIVILEGED_EDIT_DENIED
    await expectRpcError(
      "worker_identity_privileged_edit_profile",
      [
        OUTSIDER.auth,
        OUTSIDER.app,
        workerId,
        3,
        JSON.stringify({ phone: "0905000777" }),
        "Outsider edit",
        nextKey("s5_outsider_priv"),
      ],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text", "text"],
      "42501",
      /WORKER_PRIVILEGED_EDIT_DENIED/,
    );

    // Duplicate CCCD -> 23505 WORKER_IDENTITY_DUPLICATE_CCCD
    await expectRpcError(
      "worker_identity_privileged_edit_profile",
      [
        ADMIN.auth,
        ADMIN.app,
        workerId,
        3,
        JSON.stringify({ national_id: shared.profile1Cccd }),
        "Dup CCCD test",
        nextKey("s5_priv_dup"),
      ],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text", "text"],
      "23505",
      /WORKER_IDENTITY_DUPLICATE_CCCD/,
    );

    // OPEN hold CCCD -> PT409 WORKER_IDENTITY_REVIEW_REQUIRED
    await expectRpcError(
      "worker_identity_privileged_edit_profile",
      [
        ADMIN.auth,
        ADMIN.app,
        workerId,
        3,
        JSON.stringify({ national_id: shared.holdCccd }),
        "Hold CCCD test",
        nextKey("s5_priv_hold"),
      ],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text", "text"],
      "PT409",
      /WORKER_IDENTITY_REVIEW_REQUIRED/,
    );

    // Unmapped legacy CCCD -> PT409 WORKER_IDENTITY_REVIEW_REQUIRED
    await expectRpcError(
      "worker_identity_privileged_edit_profile",
      [
        ADMIN.auth,
        ADMIN.app,
        workerId,
        3,
        JSON.stringify({ national_id: shared.unmappedCccd }),
        "Unmapped legacy CCCD test",
        nextKey("s5_priv_unmapped"),
      ],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text", "text"],
      "PT409",
      /WORKER_IDENTITY_REVIEW_REQUIRED/,
    );

    // Linked ACTIVE & LOCKED worker_accounts blocks CCCD change -> PT409 WORKER_CCCD_LOCKED_BY_ACCOUNT
    const lockedProfile = await serviceRpc(
      "worker_identity_create_profile",
      [
        ADMIN.auth,
        ADMIN.app,
        JSON.stringify({
          national_id: shared.lockedCccd,
          display_name: "Người Lao Động Khóa CCCD",
          date_of_birth: "1993-06-06",
        }),
        nextKey("s5_locked_p"),
      ],
      ["uuid", "uuid", "jsonb", "text"],
    );
    const lockedEp = await serviceRpc(
      "worker_identity_attach_project",
      [
        ADMIN.auth,
        ADMIN.app,
        lockedProfile.profile.worker_id,
        JSON.stringify({
          project_id: PRJ_1,
          first_work_date: "2026-07-10",
          recruiter_id: REC_A,
          labor_type: "TEMPORARY",
          submission_state: "SUBMITTED",
        }),
        nextKey("s5_locked_ep"),
      ],
      ["uuid", "uuid", "uuid", "jsonb", "text"],
    );
    const provisioned = await provisionWorkerAccountForEntry(lockedEp.entry_id, 1);
    shared.lockedWorkerId = lockedProfile.profile.worker_id;
    shared.lockedEntryId = lockedEp.entry_id;
    shared.lockedAccountId = provisioned.workerAccountId;

    // ACTIVE account lock
    await expectRpcError(
      "worker_identity_privileged_edit_profile",
      [
        ADMIN.auth,
        ADMIN.app,
        shared.lockedWorkerId,
        1,
        JSON.stringify({ national_id: "005095000699" }),
        "Attempt edit while ACTIVE account",
        nextKey("s5_locked_active"),
      ],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text", "text"],
      "PT409",
      /WORKER_CCCD_LOCKED_BY_ACCOUNT/,
    );

    // LOCKED account lock (via real worker_account_set_locked_admin RPC)
    await serviceRpc(
      "worker_account_set_locked_admin",
      [ADMIN.auth, ADMIN.app, shared.lockedAccountId, true, "Lock for CCCD guard test", nextKey("s5_lock_on")],
      ["uuid", "uuid", "uuid", "boolean", "text", "text"],
    );
    await expectRpcError(
      "worker_identity_privileged_edit_profile",
      [
        ADMIN.auth,
        ADMIN.app,
        shared.lockedWorkerId,
        1,
        JSON.stringify({ national_id: "005095000698" }),
        "Attempt edit while LOCKED account",
        nextKey("s5_locked_state"),
      ],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text", "text"],
      "PT409",
      /WORKER_CCCD_LOCKED_BY_ACCOUNT/,
    );
    // Restore to ACTIVE for Scenario 6 worker_account_correct_cccd_admin checks
    await serviceRpc(
      "worker_account_set_locked_admin",
      [ADMIN.auth, ADMIN.app, shared.lockedAccountId, false, "Unlock for Scenario 6", nextKey("s5_lock_off")],
      ["uuid", "uuid", "uuid", "boolean", "text", "text"],
    );

    // Authorized admin privileged CCCD edit on unlocked multi-project worker succeeds & syncs ALL linked direct_entries
    const newCccd = "005095000588";
    const privEdit = await serviceRpc(
      "worker_identity_privileged_edit_profile",
      [
        ADMIN.auth,
        ADMIN.app,
        workerId,
        3,
        JSON.stringify({ national_id: newCccd }),
        "Hiệu chỉnh CCCD chính xác theo bản gốc",
        nextKey("s5_priv_ok"),
      ],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text", "text"],
    );
    assert.equal(privEdit.version, 4);
    assert.equal(privEdit.synced_entry_count, 2);
    assert.equal(privEdit.profile.national_id, newCccd);
    assert.ok(privEdit.changed_fields.includes("national_id_normalized"));

    const { rows: [rev4] } = await setup.query(
      `select source_flow, actor_user_id::text, reason_id::text, reason_note, created_at,
              before_snapshot, after_snapshot
         from public.worker_profile_revisions
        where worker_id = $1::uuid and version = 4`,
      [workerId],
    );
    assert.equal(rev4.source_flow, "PRIVILEGED_EDIT");
    assert.equal(rev4.actor_user_id, ADMIN.app);
    assert.ok(rev4.reason_id);
    assert.equal(rev4.reason_note, "Hiệu chỉnh CCCD chính xác theo bản gốc");
    assert.ok(rev4.created_at);
    assert.equal(rev4.before_snapshot.national_id_normalized, startCccd);
    assert.equal(rev4.after_snapshot.national_id_normalized, newCccd);

    const { rows: syncedEntries } = await setup.query(
      `select entry_id::text, version, worker_details->'national_id'->>'value' as nid
         from public.direct_entries
        where entry_id = any($1::uuid[])
        order by entry_id`,
      [[ep1.entry_id, ep2.entry_id]],
    );
    assert.equal(syncedEntries.length, 2);
    for (const row of syncedEntries) {
      assert.equal(row.nid, newCccd);
      assert.equal(row.version, 2);
    }
  });

  it("6. Unified legacy write paths & legacy read API compatibility", async () => {
    // (a) direct_entry_create_full_profile_batch (v1.1 & v1.2 via _v2)
    const v11Cccd = "006095000101";
    const v11Res = await serviceRpc(
      "direct_entry_create_full_profile_batch_v2",
      [
        OP_A.auth,
        OP_A.app,
        "worker-profile/1.1",
        JSON.stringify([
          {
            project_id: PRJ_1,
            first_work_date: "2026-08-01",
            recruiter_id: REC_A,
            provider_type: "hrp",
            labor_type: "TEMPORARY",
            display_name: "Lê Legacy V11",
            worker_details: {
              gender: { state: "provided", value: "MALE" },
              date_of_birth: { state: "provided", value: "1992-01-01" },
              national_id: { state: "provided", value: v11Cccd },
              national_id_issued_at: { state: "omitted" },
              national_id_issued_place: { state: "omitted" },
              address: { state: "omitted" },
              phone: { state: "omitted" },
            },
            general_note: { state: "omitted" },
            payment: null,
            employment: { initial_status: "ON" },
          },
        ]),
        nextUuid(),
      ],
      ["uuid", "uuid", "text", "jsonb", "text"],
    );
    const v11EntryId = v11Res.entry_ids[0];
    const { rows: [v11Entry] } = await setup.query(
      "select worker_id::text, employee_code from public.direct_entries where entry_id = $1::uuid",
      [v11EntryId],
    );
    assert.ok(v11Entry.worker_id, "v1.1 full-profile batch must link canonical worker_id");
    const v11Alias = await serviceRpc("worker_identity_resolve_code", [v11Entry.employee_code], ["text"]);
    assert.equal(v11Alias.resolution_kind, "LEGACY_ENTRY_CODE");
    assert.equal(v11Alias.worker_id, v11Entry.worker_id);
    assert.equal(v11Alias.entry_id, v11EntryId);

    // v1.1 blocks on unmapped legacy & OPEN hold
    for (const blockedCccd of [shared.unmappedCccd, shared.holdCccd]) {
      await expectRpcError(
        "direct_entry_create_full_profile_batch_v2",
        [
          OP_A.auth,
          OP_A.app,
          "worker-profile/1.1",
          JSON.stringify([
            {
              project_id: PRJ_1,
              first_work_date: "2026-08-01",
              recruiter_id: REC_A,
              provider_type: "hrp",
              labor_type: "TEMPORARY",
              display_name: "Blocked V11",
              worker_details: {
                gender: { state: "omitted" },
                date_of_birth: { state: "omitted" },
                national_id: { state: "provided", value: blockedCccd },
                national_id_issued_at: { state: "omitted" },
                national_id_issued_place: { state: "omitted" },
                address: { state: "omitted" },
                phone: { state: "omitted" },
              },
              general_note: { state: "omitted" },
              payment: null,
              employment: { initial_status: "ON" },
            },
          ]),
          nextUuid(),
        ],
        ["uuid", "uuid", "text", "jsonb", "text"],
        "PT409",
        /WORKER_IDENTITY_REVIEW_REQUIRED/,
      );
    }

    // v1.2 blank display_name defers cleanly without crashing (and blocks OPEN hold)
    const v12BlankRes = await serviceRpc(
      "direct_entry_create_full_profile_batch_v2",
      [
        OP_A.auth,
        OP_A.app,
        "worker-profile/1.2",
        JSON.stringify([
          {
            project_id: PRJ_1,
            first_work_date: "2026-08-02",
            recruiter_id: REC_A,
            provider_type: "hrp",
            labor_type: "TEMPORARY",
            display_name: "",
            worker_details: {
              gender: { state: "omitted" },
              date_of_birth: { state: "omitted" },
              national_id: { state: "provided", value: "006095000102" },
              national_id_issued_at: { state: "omitted" },
              national_id_issued_place: { state: "omitted" },
              address: { state: "omitted" },
              phone: { state: "omitted" },
            },
            general_note: { state: "omitted" },
            payment: null,
            employment: { initial_status: "ON" },
          },
        ]),
        nextUuid(),
      ],
      ["uuid", "uuid", "text", "jsonb", "text"],
    );
    const { rows: [v12BlankEntry] } = await setup.query(
      "select worker_id from public.direct_entries where entry_id = $1::uuid",
      [v12BlankRes.entry_ids[0]],
    );
    assert.equal(v12BlankEntry.worker_id, null, "v1.2 blank display_name must defer cleanly without crashing");

    await expectRpcError(
      "direct_entry_create_full_profile_batch_v2",
      [
        OP_A.auth,
        OP_A.app,
        "worker-profile/1.2",
        JSON.stringify([
          {
            project_id: PRJ_1,
            first_work_date: "2026-08-02",
            recruiter_id: REC_A,
            provider_type: "hrp",
            labor_type: "TEMPORARY",
            display_name: "",
            worker_details: {
              gender: { state: "omitted" },
              date_of_birth: { state: "omitted" },
              national_id: { state: "provided", value: shared.holdCccd },
              national_id_issued_at: { state: "omitted" },
              national_id_issued_place: { state: "omitted" },
              address: { state: "omitted" },
              phone: { state: "omitted" },
            },
            general_note: { state: "omitted" },
            payment: null,
            employment: { initial_status: "ON" },
          },
        ]),
        nextUuid(),
      ],
      ["uuid", "uuid", "text", "jsonb", "text"],
      "PT409",
      /WORKER_IDENTITY_REVIEW_REQUIRED/,
    );

    // (b) direct_entry_create_batch: links 12-digit CCCD, leaves omitted CCCD NULL, blocks hold/unmapped
    const batchCccd = "006095000201";
    const batchCode1 = nextEmpCode("2026");
    const batchCode2 = nextEmpCode("2026");
    const batchRes = await serviceRpc(
      "direct_entry_create_batch",
      [
        OP_A.auth,
        OP_A.app,
        JSON.stringify([
          {
            project_id: PRJ_1,
            first_work_date: "2026-08-05",
            employee_code: batchCode1,
            recruiter_id: REC_A,
            labor_type: "TEMPORARY",
            worker_details: {
              display_name: "Batch With CCCD",
              national_id: { state: "provided", value: batchCccd },
              date_of_birth: { state: "omitted" },
              address: { state: "omitted" },
              phone: { state: "omitted" },
            },
          },
          {
            project_id: PRJ_1,
            first_work_date: "2026-08-05",
            employee_code: batchCode2,
            recruiter_id: REC_A,
            labor_type: "TEMPORARY",
            worker_details: {
              display_name: "Batch Omitted CCCD",
              national_id: { state: "omitted" },
              date_of_birth: { state: "omitted" },
              address: { state: "omitted" },
              phone: { state: "omitted" },
            },
          },
        ]),
        nextKey("s6_batch"),
      ],
      ["uuid", "uuid", "jsonb", "text"],
    );
    const [batchEntryWithCccd, batchEntryOmitted] = batchRes.entry_ids;
    const { rows: batchEntries } = await setup.query(
      "select entry_id::text, worker_id::text from public.direct_entries where entry_id = any($1::uuid[])",
      [[batchEntryWithCccd, batchEntryOmitted]],
    );
    const byEntryId = Object.fromEntries(batchEntries.map((r) => [r.entry_id, r.worker_id]));
    assert.ok(byEntryId[batchEntryWithCccd], "12-digit CCCD row in create_batch must link canonical worker_id");
    assert.equal(byEntryId[batchEntryOmitted], null, "omitted CCCD row in create_batch must keep worker_id IS NULL");

    for (const blockedCccd of [shared.unmappedCccd, shared.holdCccd]) {
      await expectRpcError(
        "direct_entry_create_batch",
        [
          OP_A.auth,
          OP_A.app,
          JSON.stringify([
            {
              project_id: PRJ_1,
              first_work_date: "2026-08-05",
              employee_code: nextEmpCode("2026"),
              recruiter_id: REC_A,
              labor_type: "TEMPORARY",
              worker_details: {
                display_name: "Batch Blocked",
                national_id: { state: "provided", value: blockedCccd },
                date_of_birth: { state: "omitted" },
                address: { state: "omitted" },
                phone: { state: "omitted" },
              },
            },
          ]),
          nextKey("s6_batch_blk"),
        ],
        ["uuid", "uuid", "jsonb", "text"],
        "PT409",
        /WORKER_IDENTITY_REVIEW_REQUIRED/,
      );
    }

    // (c) direct_entry_update_own_draft_row blocks changing CCCD on a worker_id-linked draft
    await expectRpcError(
      "direct_entry_update_own_draft_row",
      [
        OP_A.auth,
        OP_A.app,
        batchEntryWithCccd,
        1,
        JSON.stringify({ worker_details: { national_id: { state: "provided", value: "006095000299" } } }),
        nextKey("s6_draft_cccd_block"),
      ],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text"],
      "42501",
      /WORKER_CCCD_IMMUTABLE_IN_INTAKE/,
    );

    // (d) direct_entry_transition_submission & duplicate_cccd_confirmed (DRAFT -> SUBMITTED)
    // Pre-existing unlinked DRAFT links cleanly on submit without bumping entry.version
    const transCccd = "006095000301";
    const unlinkedDraft = await seedRawLegacyEntry({
      cccd: transCccd,
      displayName: "Transition Link Worker",
      projectId: PRJ_1,
      firstWorkDate: "2026-08-08",
      createdByAppUserId: OP_A.app,
      recruiterId: REC_A,
      state: "DRAFT",
      workerId: null,
    });
    const transRes = await serviceRpc(
      "direct_entry_transition_submission",
      [OP_A.auth, OP_A.app, unlinkedDraft.submissionId, 1, "SUBMITTED", nextKey("s6_trans_ok")],
      ["uuid", "uuid", "uuid", "integer", "text", "text"],
    );
    assert.equal(transRes.state, "SUBMITTED");

    const { rows: [afterTrans] } = await setup.query(
      "select worker_id::text, version from public.direct_entries where entry_id = $1::uuid",
      [unlinkedDraft.entryId],
    );
    assert.ok(afterTrans.worker_id, "DRAFT -> SUBMITTED must link canonical worker_id");
    assert.equal(afterTrans.version, 1, "linking worker_id on submit must not break entry.version OCC");

    // Prove duplicate_cccd_confirmed CANNOT bypass unmapped legacy entries
    const draftAgainstUnmapped = await seedRawLegacyEntry({
      cccd: shared.unmappedCccd,
      displayName: "Dup Confirm Unmapped",
      projectId: PRJ_2,
      firstWorkDate: "2026-08-09",
      createdByAppUserId: OP_A.app,
      recruiterId: REC_A,
      state: "DRAFT",
      workerId: null,
    });
    await expectRpcError(
      "direct_entry_transition_submission_duplicate_cccd_confirmed",
      [
        OP_A.auth,
        OP_A.app,
        draftAgainstUnmapped.submissionId,
        1,
        "SUBMITTED",
        nextKey("s6_dup_unmapped"),
        "0".repeat(64),
        1,
      ],
      ["uuid", "uuid", "uuid", "integer", "text", "text", "text", "integer"],
      "PT409",
      /WORKER_IDENTITY_REVIEW_REQUIRED/,
    );

    // Prove duplicate_cccd_confirmed CANNOT bypass OPEN hold
    await seedRawLegacyEntry({
      cccd: shared.holdCccd,
      displayName: "Existing Hold Entry",
      projectId: PRJ_1,
      firstWorkDate: "2026-08-01",
      createdByAppUserId: OP_A.app,
      recruiterId: REC_A,
      state: "SUBMITTED",
      workerId: null,
    });
    const draftAgainstHold = await seedRawLegacyEntry({
      cccd: shared.holdCccd,
      displayName: "Dup Confirm Hold",
      projectId: PRJ_2,
      firstWorkDate: "2026-08-10",
      createdByAppUserId: OP_A.app,
      recruiterId: REC_A,
      state: "DRAFT",
      workerId: null,
    });
    await expectRpcError(
      "direct_entry_transition_submission_duplicate_cccd_confirmed",
      [
        OP_A.auth,
        OP_A.app,
        draftAgainstHold.submissionId,
        1,
        "SUBMITTED",
        nextKey("s6_dup_hold"),
        "0".repeat(64),
        1,
      ],
      ["uuid", "uuid", "uuid", "integer", "text", "text", "text", "integer"],
      "PT409",
      /WORKER_IDENTITY_REVIEW_REQUIRED/,
    );

    // (e) direct_entry_privileged_edit + direct_entry_create_change_request + direct_entry_approve_change_request
    const { rows: [transRowForEdit] } = await setup.query(
      "select worker_details from public.direct_entries where entry_id = $1::uuid",
      [unlinkedDraft.entryId],
    );
    const makeDetailsWithCccd = (base, cccdVal) => ({
      ...base,
      national_id: { state: "provided", value: cccdVal },
    });

    // direct_entry_privileged_edit enforces hold, dup, and account lock
    await expectRpcError(
      "direct_entry_privileged_edit",
      [
        ADMIN.auth,
        ADMIN.app,
        unlinkedDraft.entryId,
        1,
        JSON.stringify({ worker_details: makeDetailsWithCccd(transRowForEdit.worker_details, shared.holdCccd) }),
        "Hold guard check",
        nextKey("s6_pe_hold"),
      ],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text", "text"],
      "PT409",
      /WORKER_IDENTITY_REVIEW_REQUIRED/,
    );
    await expectRpcError(
      "direct_entry_privileged_edit",
      [
        ADMIN.auth,
        ADMIN.app,
        unlinkedDraft.entryId,
        1,
        JSON.stringify({ worker_details: makeDetailsWithCccd(transRowForEdit.worker_details, shared.profile1Cccd) }),
        "Dup guard check",
        nextKey("s6_pe_dup"),
      ],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text", "text"],
      "23505",
      /WORKER_IDENTITY_DUPLICATE_CCCD/,
    );
    const { rows: [lockedEntryRow] } = await setup.query(
      "select version, worker_details from public.direct_entries where entry_id = $1::uuid",
      [shared.lockedEntryId],
    );
    await expectRpcError(
      "direct_entry_privileged_edit",
      [
        ADMIN.auth,
        ADMIN.app,
        shared.lockedEntryId,
        lockedEntryRow.version,
        JSON.stringify({ worker_details: makeDetailsWithCccd(lockedEntryRow.worker_details, "006095000999") }),
        "Account lock check",
        nextKey("s6_pe_lock"),
      ],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text", "text"],
      "PT409",
      /WORKER_CCCD_LOCKED_BY_ACCOUNT/,
    );

    // direct_entry_privileged_edit valid CCCD update syncs worker_profiles + worker_profile_revisions
    const peNewCccd = "006095000302";
    const peOk = await serviceRpc(
      "direct_entry_privileged_edit",
      [
        ADMIN.auth,
        ADMIN.app,
        unlinkedDraft.entryId,
        1,
        JSON.stringify({ worker_details: makeDetailsWithCccd(transRowForEdit.worker_details, peNewCccd) }),
        "Privileged entry CCCD sync",
        nextKey("s6_pe_ok"),
      ],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text", "text"],
    );
    assert.equal(peOk.version, 2);
    const { rows: [wpAfterPe] } = await setup.query(
      "select national_id_normalized, version from public.worker_profiles where worker_id = $1::uuid",
      [afterTrans.worker_id],
    );
    assert.equal(wpAfterPe.national_id_normalized, peNewCccd);
    assert.equal(wpAfterPe.version, 2);

    // direct_entry_create_change_request enforces hold, dup & account lock; approve syncs worker_profiles + revisions
    await expectRpcError(
      "direct_entry_create_change_request",
      [
        OP_A.auth,
        OP_A.app,
        JSON.stringify([
          {
            entry_id: unlinkedDraft.entryId,
            target_kind: "ENTRY_FIELD",
            expected_version: 2,
            proposal: { worker_details: makeDetailsWithCccd(transRowForEdit.worker_details, shared.holdCccd) },
          },
        ]),
        "CR hold guard",
        nextKey("s6_cr_hold"),
      ],
      ["uuid", "uuid", "jsonb", "text", "text"],
      "PT409",
      /WORKER_IDENTITY_REVIEW_REQUIRED/,
    );
    await expectRpcError(
      "direct_entry_create_change_request",
      [
        OP_A.auth,
        OP_A.app,
        JSON.stringify([
          {
            entry_id: shared.lockedEntryId,
            target_kind: "ENTRY_FIELD",
            expected_version: lockedEntryRow.version,
            proposal: { worker_details: makeDetailsWithCccd(lockedEntryRow.worker_details, "006095000998") },
          },
        ]),
        "CR account lock guard",
        nextKey("s6_cr_lock"),
      ],
      ["uuid", "uuid", "jsonb", "text", "text"],
      "PT409",
      /WORKER_CCCD_LOCKED_BY_ACCOUNT/,
    );

    const crNewCccd = "006095000303";
    const crCreated = await serviceRpc(
      "direct_entry_create_change_request",
      [
        OP_A.auth,
        OP_A.app,
        JSON.stringify([
          {
            entry_id: unlinkedDraft.entryId,
            target_kind: "ENTRY_FIELD",
            expected_version: 2,
            proposal: { worker_details: makeDetailsWithCccd(transRowForEdit.worker_details, crNewCccd) },
          },
        ]),
        "CR valid CCCD change",
        nextKey("s6_cr_ok"),
      ],
      ["uuid", "uuid", "jsonb", "text", "text"],
    );
    await serviceRpc(
      "direct_entry_approve_change_request",
      [ADMIN.auth, ADMIN.app, crCreated.request_id, 1, "Approve CCCD change", nextKey("s6_cr_approve")],
      ["uuid", "uuid", "uuid", "integer", "text", "text"],
    );
    const { rows: [wpAfterCr] } = await setup.query(
      "select national_id_normalized, version from public.worker_profiles where worker_id = $1::uuid",
      [afterTrans.worker_id],
    );
    assert.equal(wpAfterCr.national_id_normalized, crNewCccd);
    assert.equal(wpAfterCr.version, 3);
    const { rows: [revAfterCr] } = await setup.query(
      "select source_flow, after_snapshot->>'national_id_normalized' as nid from public.worker_profile_revisions where worker_id = $1::uuid and version = 3",
      [afterTrans.worker_id],
    );
    assert.equal(revAfterCr.source_flow, "PRIVILEGED_EDIT");
    assert.equal(revAfterCr.nid, crNewCccd);

    // (f) direct_entry_resolve_cccd_review & direct_entry_apply_cccd_manual_resolution
    // creator_own CCCD mutation bypass is CLOSED (42501) on submitted/linked entry
    const cccdRevProfile = await serviceRpc(
      "worker_identity_create_profile",
      [
        OUTSIDER.auth,
        OUTSIDER.app,
        JSON.stringify({ national_id: "006095000401", display_name: "CCCD Review Target" }),
        nextKey("s6_rev_p"),
      ],
      ["uuid", "uuid", "jsonb", "text"],
    );
    // Seed a SUBMITTED linked entry owned by OUTSIDER (pure creator_own, NOT PM/admin)
    const revEntry = await seedRawLegacyEntry({
      cccd: "006095000401",
      displayName: "CCCD Review Target",
      projectId: PRJ_1,
      firstWorkDate: "2026-08-12",
      createdByAppUserId: OUTSIDER.app,
      recruiterId: REC_A,
      state: "SUBMITTED",
      workerId: cccdRevProfile.profile.worker_id,
    });

    await expectRpcError(
      "direct_entry_resolve_cccd_review",
      [
        OUTSIDER.auth,
        OUTSIDER.app,
        revEntry.entryId,
        1,
        "UPDATE_ENTERED_CCCD",
        JSON.stringify({ national_id: "006095000499", note: "Creator bypass attempt" }),
        nextKey("s6_rev_bypass1"),
      ],
      ["uuid", "uuid", "uuid", "integer", "text", "jsonb", "text"],
      "42501",
    );
    await expectRpcError(
      "direct_entry_apply_cccd_manual_resolution",
      [
        OUTSIDER.auth,
        OUTSIDER.app,
        revEntry.entryId,
        1,
        JSON.stringify({ national_id: "006095000499", display_name: "CCCD Review Target", reason: "Bypass" }),
        nextKey("s6_rev_bypass2"),
      ],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text"],
      "42501",
    );

    // Linked-account lock enforced on BOTH cccd review RPCs (PT409 WORKER_CCCD_LOCKED_BY_ACCOUNT)
    await expectRpcError(
      "direct_entry_resolve_cccd_review",
      [
        ADMIN.auth,
        ADMIN.app,
        shared.lockedEntryId,
        lockedEntryRow.version,
        "UPDATE_ENTERED_CCCD",
        JSON.stringify({ national_id: "006095000997" }),
        nextKey("s6_rev_lock1"),
      ],
      ["uuid", "uuid", "uuid", "integer", "text", "jsonb", "text"],
      "PT409",
      /WORKER_CCCD_LOCKED_BY_ACCOUNT/,
    );
    await expectRpcError(
      "direct_entry_apply_cccd_manual_resolution",
      [
        ADMIN.auth,
        ADMIN.app,
        shared.lockedEntryId,
        lockedEntryRow.version,
        JSON.stringify({ national_id: "006095000997", display_name: "Locked Name" }),
        nextKey("s6_rev_lock2"),
      ],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text"],
      "PT409",
      /WORKER_CCCD_LOCKED_BY_ACCOUNT/,
    );

    // Same-key different-payload reuse fails (22023) on BOTH cccd review RPCs + valid call syncs worker_profiles
    const revKey1 = nextKey("s6_rev_idem1");
    const revOk1 = await serviceRpc(
      "direct_entry_resolve_cccd_review",
      [
        ADMIN.auth,
        ADMIN.app,
        revEntry.entryId,
        1,
        "UPDATE_ENTERED_CCCD",
        JSON.stringify({ national_id: "006095000402", note: "Admin review update" }),
        revKey1,
      ],
      ["uuid", "uuid", "uuid", "integer", "text", "jsonb", "text"],
    );
    assert.equal(revOk1.entry_version, 2);
    await expectRpcError(
      "direct_entry_resolve_cccd_review",
      [
        ADMIN.auth,
        ADMIN.app,
        revEntry.entryId,
        1,
        "UPDATE_ENTERED_CCCD",
        JSON.stringify({ national_id: "006095000409", note: "Different payload same key" }),
        revKey1,
      ],
      ["uuid", "uuid", "uuid", "integer", "text", "jsonb", "text"],
      "22023",
      /idempotency key reused with different input/i,
    );

    const revKey2 = nextKey("s6_rev_idem2");
    const revOk2 = await serviceRpc(
      "direct_entry_apply_cccd_manual_resolution",
      [
        ADMIN.auth,
        ADMIN.app,
        revEntry.entryId,
        2,
        JSON.stringify({ national_id: "006095000403", display_name: "CCCD Review Target", reason: "Manual fix" }),
        revKey2,
      ],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text"],
    );
    assert.equal(revOk2.entry_version, 3);
    await expectRpcError(
      "direct_entry_apply_cccd_manual_resolution",
      [
        ADMIN.auth,
        ADMIN.app,
        revEntry.entryId,
        2,
        JSON.stringify({ national_id: "006095000408", display_name: "CCCD Review Target", reason: "Diff payload" }),
        revKey2,
      ],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text"],
      "22023",
      /idempotency key reused with different input/i,
    );
    const { rows: [wpAfterRev] } = await setup.query(
      "select national_id_normalized from public.worker_profiles where worker_id = $1::uuid",
      [cccdRevProfile.profile.worker_id],
    );
    assert.equal(wpAfterRev.national_id_normalized, "006095000403");

    // (g) worker_account_correct_cccd_admin: blocks OPEN hold / unmapped legacy / other worker_profiles,
    //     and when valid updates worker_profiles + ADMIN_CCCD_CORRECT revision + direct_entry_worker_revision_snapshots
    await expectRpcError(
      "worker_account_correct_cccd_admin",
      [ADMIN.auth, ADMIN.app, shared.lockedAccountId, shared.holdCccd, "Try hold", nextKey("s6_wac_hold")],
      ["uuid", "uuid", "uuid", "text", "text", "text"],
      "PT409",
      /WORKER_IDENTITY_REVIEW_REQUIRED/,
    );
    await expectRpcError(
      "worker_account_correct_cccd_admin",
      [ADMIN.auth, ADMIN.app, shared.lockedAccountId, shared.unmappedCccd, "Try unmapped", nextKey("s6_wac_unmapped")],
      ["uuid", "uuid", "uuid", "text", "text", "text"],
      "PT409",
      /WORKER_IDENTITY_REVIEW_REQUIRED/,
    );
    await expectRpcError(
      "worker_account_correct_cccd_admin",
      [ADMIN.auth, ADMIN.app, shared.lockedAccountId, shared.profile1Cccd, "Try existing profile", nextKey("s6_wac_dup")],
      ["uuid", "uuid", "uuid", "text", "text", "text"],
      "PT409",
      /WORKER_CCCD_CONFLICT/,
    );

    const { rows: [snapsBefore] } = await setup.query(
      "select count(*)::int as cnt from public.direct_entry_worker_revision_snapshots where entry_id = $1::uuid",
      [shared.lockedEntryId],
    );
    const adminCorrectedCccd = "005095000677";
    const wacOk = await serviceRpc(
      "worker_account_correct_cccd_admin",
      [ADMIN.auth, ADMIN.app, shared.lockedAccountId, adminCorrectedCccd, "Admin CCCD fix", nextKey("s6_wac_ok")],
      ["uuid", "uuid", "uuid", "text", "text", "text"],
    );
    assert.equal(wacOk.ok, true);
    assert.equal(wacOk.cccd_last4, "0677");

    const { rows: [wpAfterWac] } = await setup.query(
      "select national_id_normalized, version from public.worker_profiles where worker_id = $1::uuid",
      [shared.lockedWorkerId],
    );
    assert.equal(wpAfterWac.national_id_normalized, adminCorrectedCccd);
    assert.equal(wpAfterWac.version, 2);

    const { rows: [wacRev] } = await setup.query(
      `select source_flow, before_snapshot->>'national_id_normalized' as before_nid,
              after_snapshot->>'national_id_normalized' as after_nid
         from public.worker_profile_revisions
        where worker_id = $1::uuid and version = 2`,
      [shared.lockedWorkerId],
    );
    assert.equal(wacRev.source_flow, "ADMIN_CCCD_CORRECT");
    assert.equal(wacRev.before_nid, shared.lockedCccd);
    assert.equal(wacRev.after_nid, adminCorrectedCccd);

    const { rows: [snapsAfter] } = await setup.query(
      "select count(*)::int as cnt from public.direct_entry_worker_revision_snapshots where entry_id = $1::uuid",
      [shared.lockedEntryId],
    );
    assert.ok(snapsAfter.cnt > snapsBefore.cnt, "worker_account_correct_cccd_admin must populate direct_entry_worker_revision_snapshots");

    // (h) Legacy read APIs read BOTH newly attached and legacy-created episodes cleanly
    // Submit v11Res so it is visible in direct_entry_list_workers too
    await serviceRpc(
      "direct_entry_transition_submission",
      [OP_A.auth, OP_A.app, v11Res.submission_id, 1, "SUBMITTED", nextKey("s6_v11_sub")],
      ["uuid", "uuid", "uuid", "integer", "text", "text"],
    );

    const projAttached = await serviceRpc(
      "direct_entry_read_projection",
      [ADMIN.auth, ADMIN.app, shared.attachedEntryId],
      ["uuid", "uuid", "uuid"],
    );
    assert.equal(projAttached.entry_id, shared.attachedEntryId);
    assert.equal(projAttached.employee_code, shared.attachedEmpCode);

    const projLegacy = await serviceRpc(
      "direct_entry_read_projection",
      [ADMIN.auth, ADMIN.app, v11EntryId],
      ["uuid", "uuid", "uuid"],
    );
    assert.equal(projLegacy.entry_id, v11EntryId);
    assert.equal(projLegacy.employee_code, v11Entry.employee_code);

    const listAttached = await serviceRpc(
      "direct_entry_list_workers",
      [ADMIN.auth, ADMIN.app, "all", null, null, null, null, 20, shared.attachedEmpCode, null, null, null, null],
      ["uuid", "uuid", "text", "text", "uuid", "text", "text", "integer", "text", "date", "date", "text", "text"],
    );
    assert.ok(listAttached.items.some((i) => i.entry_id === shared.attachedEntryId && i.employee_code === shared.attachedEmpCode));

    const listLegacy = await serviceRpc(
      "direct_entry_list_workers",
      [ADMIN.auth, ADMIN.app, "all", null, null, null, null, 20, v11Entry.employee_code, null, null, null, null],
      ["uuid", "uuid", "text", "text", "uuid", "text", "text", "integer", "text", "date", "date", "text", "text"],
    );
    assert.ok(listLegacy.items.some((i) => i.entry_id === v11EntryId && i.employee_code === v11Entry.employee_code));

    const epLookupAttached = await serviceRpc(
      "direct_entry_lookup_worker_episodes",
      [ADMIN.auth, ADMIN.app, PRJ_1, null, "004095000444", 20, 0],
      ["uuid", "uuid", "text", "text", "text", "integer", "integer"],
    );
    assert.ok(epLookupAttached.workers.some((w) => w.episode_count >= 2));

    const epLookupLegacy = await serviceRpc(
      "direct_entry_lookup_worker_episodes",
      [ADMIN.auth, ADMIN.app, PRJ_1, null, v11Cccd, 20, 0],
      ["uuid", "uuid", "text", "text", "text", "integer", "integer"],
    );
    assert.ok(epLookupLegacy.workers.some((w) => w.employee_code === v11Entry.employee_code));

    const resolveAttached = await serviceRpc("worker_identity_resolve_code", [shared.attachedEmpCode], ["text"]);
    assert.equal(resolveAttached.entry_id, shared.attachedEntryId);
    assert.equal(resolveAttached.worker_id, shared.attachedWorkerId);
    assert.equal(resolveAttached.worker_code, shared.attachedWorkerCode);
  });

  it("7. ACL isolation: anon/authenticated/PUBLIC have 0 EXECUTE on all 7 worker_identity_* RPCs; service_role has 0 EXECUTE on all worker_identity__internal_* functions", async () => {
    const publicRpcs = [
      "public.worker_identity_lookup_by_cccd(uuid, uuid, text)",
      "public.worker_identity_search_profiles(uuid, uuid, text, text, text, integer, integer)",
      "public.worker_identity_get_profile(uuid, uuid, uuid, boolean)",
      "public.worker_identity_create_profile(uuid, uuid, jsonb, text)",
      "public.worker_identity_update_profile_intake(uuid, uuid, uuid, integer, jsonb, text)",
      "public.worker_identity_privileged_edit_profile(uuid, uuid, uuid, integer, jsonb, text, text)",
      "public.worker_identity_attach_project(uuid, uuid, uuid, jsonb, text)",
    ];

    for (const sig of publicRpcs) {
      const { rows: [fn] } = await setup.query(
        `select p.prosecdef,
                p.proconfig,
                pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
           from pg_catalog.pg_proc p
          where p.oid = $1::pg_catalog.regprocedure`,
        [sig],
      );
      assert.ok(fn, `RPC missing: ${sig}`);
      assert.equal(fn.prosecdef, true, `${sig} must be SECURITY DEFINER`);
      assert.ok(fn.proconfig?.includes("search_path=pg_catalog, public"), `${sig} must pin search_path`);
      assert.equal(fn.pub_exec, false, `${sig} zero PUBLIC EXECUTE`);
      assert.equal(fn.anon_exec, false, `${sig} zero anon EXECUTE`);
      assert.equal(fn.auth_exec, false, `${sig} zero authenticated EXECUTE`);
      assert.equal(fn.svc_exec, true, `${sig} must allow service_role EXECUTE`);
    }

    const { rows: internalFns } = await setup.query(
      `select p.oid::pg_catalog.regprocedure::text as sig,
              pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
              pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
              pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
              pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
         from pg_catalog.pg_proc p
         join pg_catalog.pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public'
          and p.proname like 'worker\\_identity\\_\\_internal\\_%' escape '\\'
        order by 1`,
    );
    assert.ok(internalFns.length >= 23, `Expected >=23 worker_identity__internal_* functions, found ${internalFns.length}`);
    for (const helperName of [
      "worker_identity__internal_assert_no_duplicate_episode",
      "worker_identity__internal_sync_profile_from_entry_edit",
    ]) {
      assert.ok(
        internalFns.some((fn) => fn.sig.includes(helperName)),
        `Expected ${helperName} to be covered by internal ACL isolation check`,
      );
    }
    for (const fn of internalFns) {
      assert.equal(fn.pub_exec, false, `${fn.sig} zero PUBLIC EXECUTE`);
      assert.equal(fn.anon_exec, false, `${fn.sig} zero anon EXECUTE`);
      assert.equal(fn.auth_exec, false, `${fn.sig} zero authenticated EXECUTE`);
      assert.equal(fn.svc_exec, false, `${fn.sig} zero service_role EXECUTE`);
    }
  });

  it("8. Regression guards: coexisting unmapped legacy barrier, cross-PM DRAFT privacy, LEGACY_UNVERIFIED intake CCCD guard & 2-connection deadlock-free concurrency", async () => {
    // (a) Unmapped legacy SUBMITTED entry coexisting with an existing canonical worker_profiles row
    //     MUST return NEEDS_RECONCILIATION on lookup_by_cccd and block attach_project (PT409).
    const coexistCccd = "008095000111";
    const coexistProfile = await serviceRpc(
      "worker_identity_create_profile",
      [
        OP_A.auth,
        OP_A.app,
        JSON.stringify({ national_id: coexistCccd, display_name: "Coexist Canonical Worker" }),
        nextKey("s8_coexist_p"),
      ],
      ["uuid", "uuid", "jsonb", "text"],
    );
    await seedRawLegacyEntry({
      cccd: coexistCccd,
      displayName: "Coexist Unmapped Legacy",
      projectId: PRJ_1,
      firstWorkDate: "2026-09-01",
      createdByAppUserId: OP_A.app,
      recruiterId: REC_A,
      state: "SUBMITTED",
      workerId: null,
    });

    const coexistLookup = await serviceRpc(
      "worker_identity_lookup_by_cccd",
      [OP_A.auth, OP_A.app, coexistCccd],
      ["uuid", "uuid", "text"],
    );
    assert.equal(coexistLookup.status, "NEEDS_RECONCILIATION");
    assert.equal(coexistLookup.profile, null);
    assert.equal(coexistLookup.reconciliation.reason, "UNMAPPED_LEGACY_ENTRIES");
    assert.equal(coexistLookup.reconciliation.unmapped_entry_count, 1);

    await expectRpcError(
      "worker_identity_attach_project",
      [
        OP_A.auth,
        OP_A.app,
        coexistProfile.profile.worker_id,
        JSON.stringify({
          project_id: PRJ_2,
          first_work_date: "2026-09-02",
          recruiter_id: REC_A,
          labor_type: "TEMPORARY",
        }),
        nextKey("s8_coexist_attach"),
      ],
      ["uuid", "uuid", "uuid", "jsonb", "text"],
      "PT409",
      /WORKER_IDENTITY_REVIEW_REQUIRED/,
    );

    // (b) Cross-PM DRAFT privacy: another PM on PRJ_1 (OP_B) must NOT see OP_A's unsubmitted DRAFT
    //     in get_profile or lookup_by_cccd (both draft-only profile and mixed draft+submitted profile).
    const draftPrivCccd = "008095000222";
    const draftPrivProfile = await serviceRpc(
      "worker_identity_create_profile",
      [
        OP_A.auth,
        OP_A.app,
        JSON.stringify({ national_id: draftPrivCccd, display_name: "Draft Private Worker" }),
        nextKey("s8_dp_p"),
      ],
      ["uuid", "uuid", "jsonb", "text"],
    );
    const draftPrivId = draftPrivProfile.profile.worker_id;
    const opADraftEp = await serviceRpc(
      "worker_identity_attach_project",
      [
        OP_A.auth,
        OP_A.app,
        draftPrivId,
        JSON.stringify({
          project_id: PRJ_1,
          first_work_date: "2026-09-05",
          recruiter_id: REC_A,
          labor_type: "TEMPORARY",
          submission_state: "DRAFT",
        }),
        nextKey("s8_dp_draft"),
      ],
      ["uuid", "uuid", "uuid", "jsonb", "text"],
    );

    // Draft-only profile: intake actor OP_B sees out-of-scope profile summary with 0 episodes (draft hidden) & null raw CCCD
    const opBGetDraftProfile = await serviceRpc(
      "worker_identity_get_profile",
      [OP_B.auth, OP_B.app, draftPrivId, false],
      ["uuid", "uuid", "uuid", "boolean"],
    );
    assert.equal(opBGetDraftProfile.worker_id, draftPrivId);
    assert.equal(opBGetDraftProfile.national_id, null);
    assert.equal(opBGetDraftProfile.episodes.length, 0);
    const opBLookupDraftOnly = await serviceRpc(
      "worker_identity_lookup_by_cccd",
      [OP_B.auth, OP_B.app, draftPrivCccd],
      ["uuid", "uuid", "text"],
    );
    assert.equal(opBLookupDraftOnly.status, "EXISTING_PROFILE");
    assert.equal(opBLookupDraftOnly.profile.episode_count, 0);
    assert.equal(opBLookupDraftOnly.profile.active_episodes.length, 0);
    assert.equal(opBLookupDraftOnly.profile.allowed_actions.can_intake_edit, false);
    assert.equal(opBLookupDraftOnly.profile.pii_redacted, true);

    // After attaching a SUBMITTED episode on PRJ_1, OP_B can view profile, sees ONLY SUBMITTED episode (not OP_A's DRAFT)
    const opASubmittedEp = await serviceRpc(
      "worker_identity_attach_project",
      [
        OP_A.auth,
        OP_A.app,
        draftPrivId,
        JSON.stringify({
          project_id: PRJ_1,
          first_work_date: "2026-09-06",
          recruiter_id: REC_A,
          labor_type: "TEMPORARY",
          submission_state: "SUBMITTED",
        }),
        nextKey("s8_dp_sub"),
      ],
      ["uuid", "uuid", "uuid", "jsonb", "text"],
    );
    const opBGetMixed = await serviceRpc(
      "worker_identity_get_profile",
      [OP_B.auth, OP_B.app, draftPrivId, false],
      ["uuid", "uuid", "uuid", "boolean"],
    );
    assert.equal(opBGetMixed.episodes.length, 1);
    assert.equal(opBGetMixed.episodes[0].entry_id, opASubmittedEp.entry_id);
    assert.ok(opBGetMixed.episodes.every((e) => e.entry_id !== opADraftEp.entry_id));

    // (c) First-time CCCD in worker_identity_update_profile_intake on LEGACY_UNVERIFIED (null CCCD):
    //     blocked when active episodes exist (42501 WORKER_CCCD_IMMUTABLE_IN_INTAKE), allowed when 0 episodes.
    const legWithEp = await serviceRpc(
      "worker_identity_create_profile_guarded",
      ["LEGACY_UNVERIFIED", "Legacy With Episode", null, null, null, null, null, null, null, null, null, OP_A.app, "BACKFILL_APPLY", null, null],
      ["text", "text", "text", "text", "date", "text", "text", "text", "date", "text", "uuid", "uuid", "text", "uuid", "text"],
    );
    await serviceRpc(
      "worker_identity_attach_project",
      [
        OP_A.auth,
        OP_A.app,
        legWithEp.worker_id,
        JSON.stringify({
          project_id: PRJ_1,
          first_work_date: "2026-09-07",
          recruiter_id: REC_A,
          labor_type: "TEMPORARY",
          submission_state: "SUBMITTED",
        }),
        nextKey("s8_leg_ep"),
      ],
      ["uuid", "uuid", "uuid", "jsonb", "text"],
    );
    await expectRpcError(
      "worker_identity_update_profile_intake",
      [OP_A.auth, OP_A.app, legWithEp.worker_id, 1, JSON.stringify({ national_id: "008095000333" }), nextKey("s8_leg_blk")],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text"],
      "42501",
      /WORKER_CCCD_IMMUTABLE_IN_INTAKE/,
    );

    const legZeroEp = await serviceRpc(
      "worker_identity_create_profile_guarded",
      ["LEGACY_UNVERIFIED", "Legacy Zero Episodes", null, null, null, null, null, null, null, null, null, OP_A.app, "BACKFILL_APPLY", null, null],
      ["text", "text", "text", "text", "date", "text", "text", "text", "date", "text", "uuid", "uuid", "text", "uuid", "text"],
    );
    const legZeroOk = await serviceRpc(
      "worker_identity_update_profile_intake",
      [OP_A.auth, OP_A.app, legZeroEp.worker_id, 1, JSON.stringify({ national_id: "008095000334" }), nextKey("s8_leg_ok")],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text"],
    );
    assert.equal(legZeroOk.version, 2);
    assert.equal(legZeroOk.profile.national_id, "008095000334");

    // (d) Real 2-connection concurrency races: 0 SQLSTATE 40P01 deadlocks across all lock-hierarchy edges
    const r1 = await connect(port, "wid_p2_dl_1");
    const r2 = await connect(port, "wid_p2_dl_2");
    clients.push(r1, r2);

    // Race 1: worker_identity_privileged_edit_profile vs direct_entry_privileged_edit on 2-episode worker
    const raceW = await serviceRpc(
      "worker_identity_create_profile",
      [
        ADMIN.auth,
        ADMIN.app,
        JSON.stringify({ national_id: "008095000401", display_name: "Deadlock Race Worker", date_of_birth: "1995-08-08" }),
        nextKey("s8_dl_w"),
      ],
      ["uuid", "uuid", "jsonb", "text"],
    );
    const raceEp1 = await serviceRpc(
      "worker_identity_attach_project",
      [
        ADMIN.auth,
        ADMIN.app,
        raceW.profile.worker_id,
        JSON.stringify({ project_id: PRJ_1, first_work_date: "2026-09-10", recruiter_id: REC_A, labor_type: "TEMPORARY" }),
        nextKey("s8_dl_ep1"),
      ],
      ["uuid", "uuid", "uuid", "jsonb", "text"],
    );
    const raceEp2 = await serviceRpc(
      "worker_identity_attach_project",
      [
        ADMIN.auth,
        ADMIN.app,
        raceW.profile.worker_id,
        JSON.stringify({ project_id: PRJ_2, first_work_date: "2026-09-11", recruiter_id: REC_A, labor_type: "TEMPORARY" }),
        nextKey("s8_dl_ep2"),
      ],
      ["uuid", "uuid", "uuid", "jsonb", "text"],
    );

    for (let round = 0; round < 3; round += 1) {
      const { rows: [wpNow] } = await setup.query(
        "select version from public.worker_profiles where worker_id = $1::uuid",
        [raceW.profile.worker_id],
      );
      const { rows: [epNow] } = await setup.query(
        "select version, worker_details from public.direct_entries where entry_id = $1::uuid",
        [raceEp1.entry_id],
      );
      const cccdA = `0080950004${10 + round * 2}`;
      const cccdB = `0080950004${11 + round * 2}`;
      const [resA, resB] = await Promise.all([
        tryServiceRpc(
          "worker_identity_privileged_edit_profile",
          [
            ADMIN.auth,
            ADMIN.app,
            raceW.profile.worker_id,
            wpNow.version,
            JSON.stringify({ national_id: cccdA }),
            `Race priv profile r${round}`,
            nextKey(`s8_dl_p_${round}`),
          ],
          ["uuid", "uuid", "uuid", "integer", "jsonb", "text", "text"],
          r1,
        ),
        tryServiceRpc(
          "direct_entry_privileged_edit",
          [
            ADMIN.auth,
            ADMIN.app,
            raceEp1.entry_id,
            epNow.version,
            JSON.stringify({
              worker_details: { ...epNow.worker_details, national_id: { state: "provided", value: cccdB } },
            }),
            `Race priv entry r${round}`,
            nextKey(`s8_dl_e_${round}`),
          ],
          ["uuid", "uuid", "uuid", "integer", "jsonb", "text", "text"],
          r2,
        ),
      ]);
      assert.notEqual(resA.code, "40P01", `Round ${round} privileged_edit_profile deadlocked`);
      assert.notEqual(resB.code, "40P01", `Round ${round} direct_entry_privileged_edit deadlocked`);
      assert.ok(resA.ok || resB.ok, `Round ${round} expected at least one winner: ${JSON.stringify([resA, resB])}`);
    }

    // Race 2: sibling E1 vs E2 concurrent direct_entry_privileged_edit CCCD edits (0 deadlocks)
    {
      const { rows: [e1] } = await setup.query(
        "select version, worker_details from public.direct_entries where entry_id = $1::uuid",
        [raceEp1.entry_id],
      );
      const { rows: [e2] } = await setup.query(
        "select version, worker_details from public.direct_entries where entry_id = $1::uuid",
        [raceEp2.entry_id],
      );
      const [sib1, sib2] = await Promise.all([
        tryServiceRpc(
          "direct_entry_privileged_edit",
          [
            ADMIN.auth,
            ADMIN.app,
            raceEp1.entry_id,
            e1.version,
            JSON.stringify({ worker_details: { ...e1.worker_details, national_id: { state: "provided", value: "008095000451" } } }),
            "Sibling E1 race",
            nextKey("s8_dl_sib1"),
          ],
          ["uuid", "uuid", "uuid", "integer", "jsonb", "text", "text"],
          r1,
        ),
        tryServiceRpc(
          "direct_entry_privileged_edit",
          [
            ADMIN.auth,
            ADMIN.app,
            raceEp2.entry_id,
            e2.version,
            JSON.stringify({ worker_details: { ...e2.worker_details, national_id: { state: "provided", value: "008095000452" } } }),
            "Sibling E2 race",
            nextKey("s8_dl_sib2"),
          ],
          ["uuid", "uuid", "uuid", "integer", "jsonb", "text", "text"],
          r2,
        ),
      ]);
      assert.notEqual(sib1.code, "40P01", "Sibling E1 deadlocked");
      assert.notEqual(sib2.code, "40P01", "Sibling E2 deadlocked");
      assert.ok(sib1.ok || sib2.ok, `Expected at least one sibling winner: ${JSON.stringify([sib1, sib2])}`);
    }

    // Race 3: worker_identity_update_profile_intake & attach_project vs worker_account_correct_cccd_admin (0 deadlocks)
    {
      const { rows: [lockedWpNow] } = await setup.query(
        "select version from public.worker_profiles where worker_id = $1::uuid",
        [shared.lockedWorkerId],
      );
      const [intakeRes, acctRes] = await Promise.all([
        tryServiceRpc(
          "worker_identity_update_profile_intake",
          [
            ADMIN.auth,
            ADMIN.app,
            shared.lockedWorkerId,
            lockedWpNow.version,
            JSON.stringify({ phone: "0908888777" }),
            nextKey("s8_dl_intake"),
          ],
          ["uuid", "uuid", "uuid", "integer", "jsonb", "text"],
          r1,
        ),
        tryServiceRpc(
          "worker_account_correct_cccd_admin",
          [ADMIN.auth, ADMIN.app, shared.lockedAccountId, "005095000678", "Concurrent admin CCCD move", nextKey("s8_dl_wac1")],
          ["uuid", "uuid", "uuid", "text", "text", "text"],
          r2,
        ),
      ]);
      assert.notEqual(intakeRes.code, "40P01", "update_profile_intake deadlocked against correct_cccd_admin");
      assert.notEqual(acctRes.code, "40P01", "correct_cccd_admin deadlocked against update_profile_intake");
      assert.ok(intakeRes.ok || acctRes.ok);

      const [attachRes, acctRes2] = await Promise.all([
        tryServiceRpc(
          "worker_identity_attach_project",
          [
            ADMIN.auth,
            ADMIN.app,
            shared.lockedWorkerId,
            JSON.stringify({ project_id: PRJ_2, first_work_date: "2026-09-15", recruiter_id: REC_A, labor_type: "TEMPORARY" }),
            nextKey("s8_dl_attach"),
          ],
          ["uuid", "uuid", "uuid", "jsonb", "text"],
          r1,
        ),
        tryServiceRpc(
          "worker_account_correct_cccd_admin",
          [ADMIN.auth, ADMIN.app, shared.lockedAccountId, "005095000679", "Concurrent admin CCCD move 2", nextKey("s8_dl_wac2")],
          ["uuid", "uuid", "uuid", "text", "text", "text"],
          r2,
        ),
      ]);
      assert.notEqual(attachRes.code, "40P01", "attach_project deadlocked against correct_cccd_admin");
      assert.notEqual(acctRes2.code, "40P01", "correct_cccd_admin deadlocked against attach_project");
      assert.ok(attachRes.ok || acctRes2.ok);
    }

    // Race 4: reversed [B, A] vs [A, B] batch creates (0 deadlocks, both succeed)
    {
      const mkRow = (cccd, name) => ({
        project_id: PRJ_1,
        first_work_date: "2026-09-20",
        employee_code: nextEmpCode("2026"),
        recruiter_id: REC_A,
        labor_type: "TEMPORARY",
        worker_details: {
          display_name: name,
          national_id: { state: "provided", value: cccd },
          date_of_birth: { state: "omitted" },
          address: { state: "omitted" },
          phone: { state: "omitted" },
        },
      });
      const [b1, b2] = await Promise.all([
        tryServiceRpc(
          "direct_entry_create_batch",
          [OP_A.auth, OP_A.app, JSON.stringify([mkRow("008095000501", "Rev A"), mkRow("008095000502", "Rev B")]), nextKey("s8_rev_ab")],
          ["uuid", "uuid", "jsonb", "text"],
          r1,
        ),
        tryServiceRpc(
          "direct_entry_create_batch",
          [OP_B.auth, OP_B.app, JSON.stringify([mkRow("008095000502", "Rev B"), mkRow("008095000501", "Rev A")]), nextKey("s8_rev_ba")],
          ["uuid", "uuid", "jsonb", "text"],
          r2,
        ),
      ]);
      assert.equal(b1.ok, true, `Batch [A,B] failed: ${JSON.stringify(b1)}`);
      assert.equal(b2.ok, true, `Batch [B,A] failed: ${JSON.stringify(b2)}`);
      assert.notEqual(b1.code, "40P01");
      assert.notEqual(b2.code, "40P01");
    }
  });

  it("9. T0 review regressions: cross-project intake edit, view-only lookup scope, legacy duplicate-episode barrier, and legacy edit personal-info sync", async () => {
    // 9(a) Project B intake edit pre-attach: worker has SUBMITTED episode on PRJ_2 (OP_A);
    //      OP_B (scoped only to PRJ_1, no view scope on PRJ_2) looks up by exact CCCD,
    //      edits personal info pre-attach, still cannot alter CCCD, then attaches PRJ_1 with updated info.
    const cccd9a = "009095000101";
    const w9aCreated = await serviceRpc(
      "worker_identity_create_profile",
      [
        OP_A.auth,
        OP_A.app,
        JSON.stringify({
          national_id: cccd9a,
          display_name: "Nguyễn Dự Án A",
          date_of_birth: "1994-03-10",
          gender: "MALE",
          phone: "0909100001",
          address: "Số 1 Dự Án A, Hà Nội",
        }),
        nextKey("s9a_create"),
      ],
      ["uuid", "uuid", "jsonb", "text"],
    );
    const w9aId = w9aCreated.profile.worker_id;

    await serviceRpc(
      "worker_identity_attach_project",
      [
        OP_A.auth,
        OP_A.app,
        w9aId,
        JSON.stringify({
          project_id: PRJ_2,
          first_work_date: "2026-10-01",
          recruiter_id: REC_A,
          labor_type: "TEMPORARY",
          submission_state: "SUBMITTED",
        }),
        nextKey("s9a_attach_a"),
      ],
      ["uuid", "uuid", "uuid", "jsonb", "text"],
    );

    // SEC-02: OP_B (intake actor without view scope on PRJ_2) CANNOT confirm phone of out-of-scope worker via search_profiles_v2,
    // and get_profile masks phone/CCCD and hides address/DOB/revisions and PRJ_2 episodes.
    const opBPhoneSearch = await serviceRpc(
      "worker_identity_search_profiles_v2",
      [OP_B.auth, OP_B.app, "+84 909 100 001", null, null, 20, 0, false, null],
      ["uuid", "uuid", "text", "text", "text", "integer", "integer", "boolean", "date"],
    );
    assert.equal(opBPhoneSearch.total, 0, "SEC-02: out-of-scope phone search must not match hidden phone");

    const opBShortPhoneSearch = await serviceRpc(
      "worker_identity_search_profiles_v2",
      [OP_B.auth, OP_B.app, "0001", null, null, 20, 0, false, null],
      ["uuid", "uuid", "text", "text", "text", "integer", "integer", "boolean", "date"],
    );
    assert.equal(opBShortPhoneSearch.total, 0, "4-digit phone suffix must NOT match in global search");

    const opB9aProfile = await serviceRpc(
      "worker_identity_get_profile",
      [OP_B.auth, OP_B.app, w9aId, true],
      ["uuid", "uuid", "uuid", "boolean"],
    );
    assert.equal(opB9aProfile.worker_id, w9aId);
    assert.equal(opB9aProfile.phone, "09****0001");
    assert.equal(opB9aProfile.phone_masked, true);
    assert.equal(opB9aProfile.national_id, null);
    assert.equal(opB9aProfile.national_id_masked, "009******101");
    assert.equal(opB9aProfile.address, null, "SEC-02: out-of-scope address must be null");
    assert.equal(opB9aProfile.date_of_birth, null, "SEC-02: out-of-scope date_of_birth must be null");
    assert.equal(opB9aProfile.episode_count, 1, "Out-of-scope get_profile preserves true episode_count without leaking episode details");
    assert.equal(opB9aProfile.episodes.length, 0);
    assert.equal(opB9aProfile.revisions.length, 0, "SEC-02: out-of-scope get_profile must hide revisions");
    const opB9aLookup = await serviceRpc(
      "worker_identity_lookup_by_cccd",
      [OP_B.auth, OP_B.app, cccd9a],
      ["uuid", "uuid", "text"],
    );
    assert.equal(opB9aLookup.status, "EXISTING_PROFILE");
    assert.equal(opB9aLookup.profile.worker_id, w9aId);
    assert.equal(opB9aLookup.profile.allowed_actions.can_intake_edit, false);
    assert.equal(opB9aLookup.profile.pii_redacted, true);
    assert.equal(opB9aLookup.profile.episode_count, 0);
    assert.equal(opB9aLookup.profile.active_episodes.length, 0);

    // SEC-01: Out-of-scope OP_B cannot overwrite populated demographic fields; in-scope OP_A records INTAKE_UPDATE revision
    await expectRpcError(
      "worker_identity_update_profile_intake",
      [
        OP_B.auth,
        OP_B.app,
        w9aId,
        1,
        JSON.stringify({
          display_name: "Nguyễn Dự Án B Mới",
          phone: "0909200002",
          address: "Số 2 Dự Án B, TP.HCM",
        }),
        nextKey("s9a_edit_b_denied"),
      ],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text"],
      "42501",
      /WORKER_PROFILE_ACCESS_DENIED/,
    );

    const opA9aEdit = await serviceRpc(
      "worker_identity_update_profile_intake",
      [
        OP_A.auth,
        OP_A.app,
        w9aId,
        1,
        JSON.stringify({
          display_name: "Nguyễn Dự Án B Mới",
          phone: "0909200002",
          address: "Số 2 Dự Án B, TP.HCM",
        }),
        nextKey("s9a_edit_a"),
      ],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text"],
    );
    assert.equal(opA9aEdit.version, 2);
    assert.equal(opA9aEdit.profile.display_name, "Nguyễn Dự Án B Mới");
    assert.equal(opA9aEdit.profile.phone, "0909200002");
    assert.equal(opA9aEdit.profile.address, "Số 2 Dự Án B, TP.HCM");

    const { rows: [rev9a] } = await setup.query(
      `select source_flow, actor_user_id::text, changed_fields, before_snapshot, after_snapshot
         from public.worker_profile_revisions
        where worker_id = $1::uuid and version = 2`,
      [w9aId],
    );
    assert.equal(rev9a.source_flow, "INTAKE_UPDATE");
    assert.equal(rev9a.actor_user_id, OP_A.app);
    assert.deepEqual([...rev9a.changed_fields].sort(), ["address", "display_name", "phone"]);
    assert.equal(rev9a.before_snapshot.display_name, "Nguyễn Dự Án A");
    assert.equal(rev9a.before_snapshot.phone, "0909100001");
    assert.equal(rev9a.before_snapshot.address, "Số 1 Dự Án A, Hà Nội");
    assert.equal(rev9a.after_snapshot.display_name, "Nguyễn Dự Án B Mới");
    assert.equal(rev9a.after_snapshot.phone, "0909200002");
    assert.equal(rev9a.after_snapshot.address, "Số 2 Dự Án B, TP.HCM");

    // Trying to alter CCCD in intake edit still fails with 42501 WORKER_CCCD_IMMUTABLE_IN_INTAKE
    await expectRpcError(
      "worker_identity_update_profile_intake",
      [OP_B.auth, OP_B.app, w9aId, 2, JSON.stringify({ national_id: "009095000199" }), nextKey("s9a_cccd_blk")],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text"],
      "42501",
      /WORKER_CCCD_IMMUTABLE_IN_INTAKE/,
    );

    // OP_B attaches Project B (PRJ_1) and receives the updated personal info
    const opB9aAttach = await serviceRpc(
      "worker_identity_attach_project",
      [
        OP_B.auth,
        OP_B.app,
        w9aId,
        JSON.stringify({
          project_id: PRJ_1,
          first_work_date: "2026-10-02",
          recruiter_id: REC_B,
          labor_type: "TEMPORARY",
          submission_state: "SUBMITTED",
        }),
        nextKey("s9a_attach_b"),
      ],
      ["uuid", "uuid", "uuid", "jsonb", "text"],
    );
    assert.equal(opB9aAttach.outcome, "CREATED");
    const { rows: [ep9aB] } = await setup.query(
      "select worker_id::text, worker_details from public.direct_entries where entry_id = $1::uuid",
      [opB9aAttach.entry_id],
    );
    assert.equal(ep9aB.worker_id, w9aId);
    assert.equal(ep9aB.worker_details.display_name, "Nguyễn Dự Án B Mới");
    assert.equal(ep9aB.worker_details.phone.value, "0909200002");
    assert.equal(ep9aB.worker_details.address.value, "Số 2 Dự Án B, TP.HCM");

    // 9(b) View-only out-of-scope lookup tightened: view-only user scoped to TEAM_B (outside worker's TEAM_A episodes)
    //      is rejected with 42501 WORKER_PROFILE_ACCESS_DENIED with zero PII leaked.
    const TEAM_B = "98800000-0000-4000-8000-000000000002";
    await setup.query(
      "insert into public.teams (team_id, code, display_name) values ($1::uuid, 'TEAM_WID2_B', 'Team WID2 B')",
      [TEAM_B],
    );
    const grpViewerB = await seedGroup(
      "GRP_WID2_VIEWER_B",
      "View Only Team B",
      deptByKey.RECRUITMENT,
      ["change_review"],
      TEAM_B,
    );
    const VIEWER_B = await seedPerson({
      slug: "viewer_b",
      displayName: "Viewer Out Of Scope",
      deptId: deptByKey.RECRUITMENT,
    });
    await addGroupMember(grpViewerB, VIEWER_B.app);

    const viewerBLookup = await serviceRpc(
      "worker_identity_lookup_by_cccd",
      [VIEWER_B.auth, VIEWER_B.app, cccd9a],
      ["uuid", "uuid", "text"],
    );
    assert.equal(viewerBLookup.status, "NOT_FOUND", "SEC-27: out-of-scope view-only lookup returns uniform NOT_FOUND");
    assert.equal(viewerBLookup.profile, null);
    assert.equal(viewerBLookup.national_id, null);
    const viewerBJson = JSON.stringify(viewerBLookup);
    for (const secret of ["Nguyễn Dự Án B Mới", "0909200002", "TP.HCM", "1994-03-10", w9aId]) {
      assert.equal(viewerBJson.includes(secret), false, `Out-of-scope lookup must not leak ${secret}`);
    }
    const viewerInScope = await serviceRpc(
      "worker_identity_lookup_by_cccd",
      [VIEWER.auth, VIEWER.app, cccd9a],
      ["uuid", "uuid", "text"],
    );
    assert.equal(viewerInScope.status, "EXISTING_PROFILE");
    assert.equal(viewerInScope.national_id, null);
    assert.equal(viewerInScope.national_id_masked, "009******101");

    // 9(c) Legacy duplicate-episode barrier (PT409 WORKER_DUPLICATE_EPISODE)
    const cccd9c = "009095000201";
    const dateD = "2026-10-05";
    const dateD2 = "2026-10-07";
    const dateD3 = "2026-10-08";
    const dateD4 = "2026-10-09";
    const w9cCreated = await serviceRpc(
      "worker_identity_create_profile",
      [
        OP_A.auth,
        OP_A.app,
        JSON.stringify({ national_id: cccd9c, display_name: "Lê Trùng Ca", date_of_birth: "1995-04-04" }),
        nextKey("s9c_create"),
      ],
      ["uuid", "uuid", "jsonb", "text"],
    );
    const w9cId = w9cCreated.profile.worker_id;

    await serviceRpc(
      "worker_identity_attach_project",
      [
        OP_A.auth,
        OP_A.app,
        w9cId,
        JSON.stringify({
          project_id: PRJ_1,
          first_work_date: dateD,
          recruiter_id: REC_A,
          labor_type: "TEMPORARY",
          submission_state: "SUBMITTED",
        }),
        nextKey("s9c_attach_d"),
      ],
      ["uuid", "uuid", "uuid", "jsonb", "text"],
    );

    const makeFullProfileRow = (displayName, firstWorkDate) => ({
      project_id: PRJ_1,
      first_work_date: firstWorkDate,
      recruiter_id: REC_A,
      provider_type: "hrp",
      labor_type: "TEMPORARY",
      display_name: displayName,
      worker_details: {
        gender: { state: "omitted" },
        date_of_birth: { state: "omitted" },
        national_id: { state: "provided", value: cccd9c },
        national_id_issued_at: { state: "omitted" },
        national_id_issued_place: { state: "omitted" },
        address: { state: "omitted" },
        phone: { state: "omitted" },
      },
      general_note: { state: "omitted" },
      payment: null,
      employment: { initial_status: "ON" },
    });
    const makeBatchRow = ({ projectId = PRJ_1, firstWorkDate, cccd = cccd9c, displayName = "Lê Trùng Ca" }) => ({
      project_id: projectId,
      first_work_date: firstWorkDate,
      employee_code: nextEmpCode("2026"),
      recruiter_id: REC_A,
      labor_type: "TEMPORARY",
      worker_details: {
        display_name: displayName,
        national_id: cccd ? { state: "provided", value: cccd } : { state: "omitted" },
        date_of_birth: { state: "omitted" },
        address: { state: "omitted" },
        phone: { state: "omitted" },
      },
    });

    // Re-enter same (W, PRJ_1, D) via full_profile_batch_v2 (v1.1 and v1.2) -> PT409 WORKER_DUPLICATE_EPISODE
    for (const [schemaVer, name] of [
      ["worker-profile/1.1", "Lê Trùng Ca"],
      ["worker-profile/1.2", ""],
    ]) {
      await expectRpcError(
        "direct_entry_create_full_profile_batch_v2",
        [OP_A.auth, OP_A.app, schemaVer, JSON.stringify([makeFullProfileRow(name, dateD)]), nextUuid()],
        ["uuid", "uuid", "text", "jsonb", "text"],
        "PT409",
        /WORKER_DUPLICATE_EPISODE/,
      );
    }

    // Re-enter same (W, PRJ_1, D) via direct_entry_create_batch -> PT409 WORKER_DUPLICATE_EPISODE
    await expectRpcError(
      "direct_entry_create_batch",
      [OP_A.auth, OP_A.app, JSON.stringify([makeBatchRow({ firstWorkDate: dateD })]), nextKey("s9c_batch_dup")],
      ["uuid", "uuid", "jsonb", "text"],
      "PT409",
      /WORKER_DUPLICATE_EPISODE/,
    );

    // Re-enter same (W, PRJ_1, D) via direct_entry_update_own_draft_row (moving date onto D & linking CCCD onto D)
    const draftOtherDate = await serviceRpc(
      "direct_entry_create_batch",
      [OP_A.auth, OP_A.app, JSON.stringify([makeBatchRow({ firstWorkDate: "2026-10-06" })]), nextKey("s9c_draft_mv")],
      ["uuid", "uuid", "jsonb", "text"],
    );
    await expectRpcError(
      "direct_entry_update_own_draft_row",
      [OP_A.auth, OP_A.app, draftOtherDate.entry_ids[0], 1, JSON.stringify({ first_work_date: dateD }), nextKey("s9c_upd_dt")],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text"],
      "PT409",
      /WORKER_DUPLICATE_EPISODE/,
    );
    const draftNoCccdOnD = await serviceRpc(
      "direct_entry_create_batch",
      [OP_A.auth, OP_A.app, JSON.stringify([makeBatchRow({ firstWorkDate: dateD, cccd: null })]), nextKey("s9c_draft_nc")],
      ["uuid", "uuid", "jsonb", "text"],
    );
    await expectRpcError(
      "direct_entry_update_own_draft_row",
      [
        OP_A.auth,
        OP_A.app,
        draftNoCccdOnD.entry_ids[0],
        1,
        JSON.stringify({ worker_details: { national_id: { state: "provided", value: cccd9c } } }),
        nextKey("s9c_upd_cccd"),
      ],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text"],
      "PT409",
      /WORKER_DUPLICATE_EPISODE/,
    );

    // Intra-batch duplicate: 2 rows for same (CCCD, PRJ_1, D2) in one direct_entry_create_batch -> PT409 WORKER_DUPLICATE_EPISODE
    await expectRpcError(
      "direct_entry_create_batch",
      [
        OP_A.auth,
        OP_A.app,
        JSON.stringify([makeBatchRow({ firstWorkDate: dateD2 }), makeBatchRow({ firstWorkDate: dateD2 })]),
        nextKey("s9c_intrabatch"),
      ],
      ["uuid", "uuid", "jsonb", "text"],
      "PT409",
      /WORKER_DUPLICATE_EPISODE/,
    );
    const { rows: [d2Count] } = await setup.query(
      "select count(*)::int as cnt from public.direct_entries where worker_id = $1::uuid and project_id = $2 and first_work_date = $3::date",
      [w9cId, PRJ_1, dateD2],
    );
    assert.equal(d2Count.cnt, 0);

    // Two independent DRAFTs for same (W, PRJ_1, D3): 1st submits, 2nd fails even with duplicate_cccd_confirmed
    const d3Draft1 = await serviceRpc(
      "direct_entry_create_batch",
      [OP_A.auth, OP_A.app, JSON.stringify([makeBatchRow({ firstWorkDate: dateD3 })]), nextKey("s9c_d3_1")],
      ["uuid", "uuid", "jsonb", "text"],
    );
    const d3Draft2 = await serviceRpc(
      "direct_entry_create_batch",
      [OP_A.auth, OP_A.app, JSON.stringify([makeBatchRow({ firstWorkDate: dateD3 })]), nextKey("s9c_d3_2")],
      ["uuid", "uuid", "jsonb", "text"],
    );
    const d3Sub1 = await serviceRpc(
      "direct_entry_transition_submission_duplicate_cccd_confirmed",
      [
        OP_A.auth,
        OP_A.app,
        d3Draft1.submission_id,
        1,
        "SUBMITTED",
        nextKey("s9c_d3_sub1"),
        "0".repeat(64),
        1,
      ],
      ["uuid", "uuid", "uuid", "integer", "text", "text", "text", "integer"],
    );
    assert.equal(d3Sub1.state, "SUBMITTED");

    await expectRpcError(
      "direct_entry_transition_submission_duplicate_cccd_confirmed",
      [
        OP_A.auth,
        OP_A.app,
        d3Draft2.submission_id,
        1,
        "SUBMITTED",
        nextKey("s9c_d3_sub2"),
        "0".repeat(64),
        1,
      ],
      ["uuid", "uuid", "uuid", "integer", "text", "text", "text", "integer"],
      "PT409",
      /WORKER_DUPLICATE_EPISODE/,
    );
    const { rows: [d3SubmittedCnt] } = await setup.query(
      `select count(*)::int as cnt
         from public.direct_entries e
         join public.direct_entry_submissions s on s.submission_id = e.submission_id
        where e.worker_id = $1::uuid
          and e.project_id = $2
          and e.first_work_date = $3::date
          and e.deleted_at is null
          and e.voided_at is null
          and s.state = 'SUBMITTED'`,
      [w9cId, PRJ_1, dateD3],
    );
    assert.equal(d3SubmittedCnt.cnt, 1, "DB must have strictly 1 SUBMITTED episode for (W, PRJ_1, D3)");

    // Control check: SAME worker on DIFFERENT project_id OR DIFFERENT first_work_date with duplicate_cccd_confirmed STILL succeeds
    for (const [label, projectId, firstWorkDate] of [
      ["diff_prj", PRJ_2, dateD3],
      ["diff_date", PRJ_1, dateD4],
    ]) {
      const ctrlDraft = await serviceRpc(
        "direct_entry_create_batch",
        [OP_A.auth, OP_A.app, JSON.stringify([makeBatchRow({ projectId, firstWorkDate })]), nextKey(`s9c_ctrl_${label}`)],
        ["uuid", "uuid", "jsonb", "text"],
      );
      const ctrlSub = await serviceRpc(
        "direct_entry_transition_submission_duplicate_cccd_confirmed",
        [
          OP_A.auth,
          OP_A.app,
          ctrlDraft.submission_id,
          1,
          "SUBMITTED",
          nextKey(`s9c_ctrl_sub_${label}`),
          "0".repeat(64),
          1,
        ],
        ["uuid", "uuid", "uuid", "integer", "text", "text", "text", "integer"],
      );
      assert.equal(ctrlSub.state, "SUBMITTED");
    }

    // 9(d) Legacy edit screen sync to worker_profiles + worker_profile_revisions + 0 deadlocks
    const cccd9d = "009095000301";
    const w9dCreated = await serviceRpc(
      "worker_identity_create_profile",
      [
        ADMIN.auth,
        ADMIN.app,
        JSON.stringify({
          national_id: cccd9d,
          display_name: "Phạm Tên Cũ",
          date_of_birth: "1993-04-12",
          gender: "FEMALE",
          phone: "0909300001",
          address: "Địa Chỉ Cũ",
        }),
        nextKey("s9d_create"),
      ],
      ["uuid", "uuid", "jsonb", "text"],
    );
    const w9dId = w9dCreated.profile.worker_id;

    const ep9dA = await serviceRpc(
      "worker_identity_attach_project",
      [
        ADMIN.auth,
        ADMIN.app,
        w9dId,
        JSON.stringify({
          project_id: PRJ_1,
          first_work_date: "2026-10-10",
          recruiter_id: REC_A,
          labor_type: "TEMPORARY",
          submission_state: "SUBMITTED",
        }),
        nextKey("s9d_ep_a"),
      ],
      ["uuid", "uuid", "uuid", "jsonb", "text"],
    );

    const readEntry9d = async (entryId) => {
      const { rows: [row] } = await setup.query(
        "select version, worker_details from public.direct_entries where entry_id = $1::uuid",
        [entryId],
      );
      return row;
    };

    // (1) direct_entry_privileged_edit updating display_name + phone + address -> syncs worker_profiles & revisions;
    //     subsequent attach_project automatically receives updated info.
    const epA1 = await readEntry9d(ep9dA.entry_id);
    await serviceRpc(
      "direct_entry_privileged_edit",
      [
        ADMIN.auth,
        ADMIN.app,
        ep9dA.entry_id,
        epA1.version,
        JSON.stringify({
          worker_details: {
            ...epA1.worker_details,
            display_name: "Phạm Tên Mới Priv",
            phone: { state: "provided", value: "0909300002" },
            address: { state: "provided", value: "Địa Chỉ Mới Priv" },
          },
        }),
        "Privileged personal info edit",
        nextKey("s9d_pe_info"),
      ],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text", "text"],
    );

    const epA2 = await readEntry9d(ep9dA.entry_id);
    assert.equal(epA2.worker_details.display_name, "Phạm Tên Mới Priv");
    assert.equal(epA2.worker_details.phone.value, "0909300002");
    assert.equal(epA2.worker_details.address.value, "Địa Chỉ Mới Priv");

    const { rows: [wp9d2] } = await setup.query(
      "select display_name, display_name_norm, phone, address, version from public.worker_profiles where worker_id = $1::uuid",
      [w9dId],
    );
    assert.equal(wp9d2.display_name, "Phạm Tên Mới Priv");
    assert.equal(wp9d2.display_name_norm, "phạm tên mới priv");
    assert.equal(wp9d2.phone, "0909300002");
    assert.equal(wp9d2.address, "Địa Chỉ Mới Priv");
    assert.equal(wp9d2.version, 2);

    const { rows: [rev9d2] } = await setup.query(
      "select changed_fields, before_snapshot, after_snapshot from public.worker_profile_revisions where worker_id = $1::uuid and version = 2",
      [w9dId],
    );
    assert.deepEqual([...rev9d2.changed_fields].sort(), ["address", "display_name", "phone"]);
    assert.equal(rev9d2.before_snapshot.display_name, "Phạm Tên Cũ");
    assert.equal(rev9d2.after_snapshot.display_name, "Phạm Tên Mới Priv");
    assert.equal(rev9d2.before_snapshot.phone, "0909300001");
    assert.equal(rev9d2.after_snapshot.phone, "0909300002");

    const ep9dB = await serviceRpc(
      "worker_identity_attach_project",
      [
        ADMIN.auth,
        ADMIN.app,
        w9dId,
        JSON.stringify({
          project_id: PRJ_2,
          first_work_date: "2026-10-11",
          recruiter_id: REC_A,
          labor_type: "TEMPORARY",
          submission_state: "SUBMITTED",
        }),
        nextKey("s9d_ep_b"),
      ],
      ["uuid", "uuid", "uuid", "jsonb", "text"],
    );
    const epB1 = await readEntry9d(ep9dB.entry_id);
    assert.equal(epB1.worker_details.display_name, "Phạm Tên Mới Priv");
    assert.equal(epB1.worker_details.phone.value, "0909300002");
    assert.equal(epB1.worker_details.address.value, "Địa Chỉ Mới Priv");

    // (2) Approved change_request (ENTRY_FIELD) updating display_name -> syncs worker_profiles & revisions atomically
    const cr9d = await serviceRpc(
      "direct_entry_create_change_request",
      [
        OP_A.auth,
        OP_A.app,
        JSON.stringify([
          {
            entry_id: ep9dA.entry_id,
            target_kind: "ENTRY_FIELD",
            expected_version: epA2.version,
            proposal: { worker_details: { ...epA2.worker_details, display_name: "Phạm Tên Mới CR" } },
          },
        ]),
        "CR personal display_name sync",
        nextKey("s9d_cr_create"),
      ],
      ["uuid", "uuid", "jsonb", "text", "text"],
    );
    await serviceRpc(
      "direct_entry_approve_change_request",
      [ADMIN.auth, ADMIN.app, cr9d.request_id, 1, "Approve display_name CR", nextKey("s9d_cr_approve")],
      ["uuid", "uuid", "uuid", "integer", "text", "text"],
    );
    const { rows: [wp9d3] } = await setup.query(
      "select display_name, display_name_norm, version from public.worker_profiles where worker_id = $1::uuid",
      [w9dId],
    );
    assert.equal(wp9d3.display_name, "Phạm Tên Mới CR");
    assert.equal(wp9d3.display_name_norm, "phạm tên mới cr");
    assert.equal(wp9d3.version, 3);
    const { rows: [rev9d3] } = await setup.query(
      "select changed_fields, before_snapshot->>'display_name' as before_name, after_snapshot->>'display_name' as after_name from public.worker_profile_revisions where worker_id = $1::uuid and version = 3",
      [w9dId],
    );
    assert.deepEqual(rev9d3.changed_fields, ["display_name"]);
    assert.equal(rev9d3.before_name, "Phạm Tên Mới Priv");
    assert.equal(rev9d3.after_name, "Phạm Tên Mới CR");

    // (3) direct_entry_apply_cccd_manual_resolution updating display_name -> syncs worker_profiles & revisions atomically
    const epA3 = await readEntry9d(ep9dA.entry_id);
    await serviceRpc(
      "direct_entry_apply_cccd_manual_resolution",
      [
        ADMIN.auth,
        ADMIN.app,
        ep9dA.entry_id,
        epA3.version,
        JSON.stringify({
          national_id: cccd9d,
          display_name: "Phạm Tên Mới Manual",
          date_of_birth: "1993-04-12",
          gender: "FEMALE",
          address: "Địa Chỉ Mới Priv",
          reason: "Manual resolution display_name sync",
        }),
        nextKey("s9d_manual"),
      ],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text"],
    );
    const { rows: [wp9d4] } = await setup.query(
      "select display_name, display_name_norm, version from public.worker_profiles where worker_id = $1::uuid",
      [w9dId],
    );
    assert.equal(wp9d4.display_name, "Phạm Tên Mới Manual");
    assert.equal(wp9d4.display_name_norm, "phạm tên mới manual");
    assert.equal(wp9d4.version, 4);
    const { rows: [rev9d4] } = await setup.query(
      "select changed_fields, before_snapshot->>'display_name' as before_name, after_snapshot->>'display_name' as after_name from public.worker_profile_revisions where worker_id = $1::uuid and version = 4",
      [w9dId],
    );
    assert.deepEqual(rev9d4.changed_fields, ["display_name"]);
    assert.equal(rev9d4.before_name, "Phạm Tên Mới CR");
    assert.equal(rev9d4.after_name, "Phạm Tên Mới Manual");

    // (4) Combined edit changing BOTH national_id AND display_name in ONE direct_entry_privileged_edit ->
    //     strictly ONE version bump (+1) and ONE worker_profile_revisions row listing both changed fields.
    const epA4 = await readEntry9d(ep9dA.entry_id);
    const { rows: [revCntBefore] } = await setup.query(
      "select count(*)::int as cnt from public.worker_profile_revisions where worker_id = $1::uuid",
      [w9dId],
    );
    const cccd9dNew = "009095000302";
    await serviceRpc(
      "direct_entry_privileged_edit",
      [
        ADMIN.auth,
        ADMIN.app,
        ep9dA.entry_id,
        epA4.version,
        JSON.stringify({
          worker_details: {
            ...epA4.worker_details,
            national_id: { state: "provided", value: cccd9dNew },
            display_name: "Phạm Tên Và CCCD Mới",
          },
        }),
        "Combined CCCD and display_name edit",
        nextKey("s9d_combo"),
      ],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text", "text"],
    );

    const { rows: [wp9d5] } = await setup.query(
      "select national_id_normalized, display_name, display_name_norm, version from public.worker_profiles where worker_id = $1::uuid",
      [w9dId],
    );
    assert.equal(wp9d5.version, 5, "Combined CCCD+display_name edit must bump worker_profiles.version by strictly 1");
    assert.equal(wp9d5.national_id_normalized, cccd9dNew);
    assert.equal(wp9d5.display_name, "Phạm Tên Và CCCD Mới");
    assert.equal(wp9d5.display_name_norm, "phạm tên và cccd mới");

    const { rows: [revCntAfter] } = await setup.query(
      "select count(*)::int as cnt from public.worker_profile_revisions where worker_id = $1::uuid",
      [w9dId],
    );
    assert.equal(revCntAfter.cnt, revCntBefore.cnt + 1, "Combined edit must insert strictly 1 worker_profile_revisions row");

    const { rows: [rev9d5] } = await setup.query(
      "select changed_fields, before_snapshot, after_snapshot from public.worker_profile_revisions where worker_id = $1::uuid and version = 5",
      [w9dId],
    );
    assert.deepEqual([...rev9d5.changed_fields].sort(), ["display_name", "national_id_normalized"]);
    assert.equal(rev9d5.before_snapshot.national_id_normalized, cccd9d);
    assert.equal(rev9d5.after_snapshot.national_id_normalized, cccd9dNew);
    assert.equal(rev9d5.before_snapshot.display_name, "Phạm Tên Mới Manual");
    assert.equal(rev9d5.after_snapshot.display_name, "Phạm Tên Và CCCD Mới");

    const epB2 = await readEntry9d(ep9dB.entry_id);
    assert.equal(epB2.worker_details.national_id.value, cccd9dNew);

    // (5) 2-connection concurrency stress: direct_entry_privileged_edit (personal-info) vs
    //     worker_identity_update_profile_intake & worker_identity_attach_project -> 0 40P01 deadlocks
    const s1 = await connect(port, "wid_p2_s9d_1");
    const s2 = await connect(port, "wid_p2_s9d_2");
    clients.push(s1, s2);

    for (let round = 0; round < 3; round += 1) {
      const epCur = await readEntry9d(ep9dA.entry_id);
      const { rows: [wpCur] } = await setup.query(
        "select version from public.worker_profiles where worker_id = $1::uuid",
        [w9dId],
      );
      const [peRes, intakeRes] = await Promise.all([
        tryServiceRpc(
          "direct_entry_privileged_edit",
          [
            ADMIN.auth,
            ADMIN.app,
            ep9dA.entry_id,
            epCur.version,
            JSON.stringify({
              worker_details: {
                ...epCur.worker_details,
                display_name: `Phạm Stress PE ${round}`,
                phone: { state: "provided", value: `090930010${round}` },
              },
            }),
            `Stress personal edit vs intake r${round}`,
            nextKey(`s9d_stress_pe_i_${round}`),
          ],
          ["uuid", "uuid", "uuid", "integer", "jsonb", "text", "text"],
          s1,
        ),
        tryServiceRpc(
          "worker_identity_update_profile_intake",
          [
            ADMIN.auth,
            ADMIN.app,
            w9dId,
            wpCur.version,
            JSON.stringify({ address: `Stress Intake Addr ${round}` }),
            nextKey(`s9d_stress_i_${round}`),
          ],
          ["uuid", "uuid", "uuid", "integer", "jsonb", "text"],
          s2,
        ),
      ]);
      assert.notEqual(peRes.code, "40P01", `Round ${round} direct_entry_privileged_edit deadlocked vs intake`);
      assert.notEqual(intakeRes.code, "40P01", `Round ${round} worker_identity_update_profile_intake deadlocked vs PE`);
      assert.ok(peRes.ok || intakeRes.ok, `Round ${round} expected at least one winner: ${JSON.stringify([peRes, intakeRes])}`);

      const epCur2 = await readEntry9d(ep9dA.entry_id);
      const [peRes2, attachRes] = await Promise.all([
        tryServiceRpc(
          "direct_entry_privileged_edit",
          [
            ADMIN.auth,
            ADMIN.app,
            ep9dA.entry_id,
            epCur2.version,
            JSON.stringify({
              worker_details: {
                ...epCur2.worker_details,
                display_name: `Phạm Stress Attach ${round}`,
              },
            }),
            `Stress personal edit vs attach r${round}`,
            nextKey(`s9d_stress_pe_a_${round}`),
          ],
          ["uuid", "uuid", "uuid", "integer", "jsonb", "text", "text"],
          s1,
        ),
        tryServiceRpc(
          "worker_identity_attach_project",
          [
            ADMIN.auth,
            ADMIN.app,
            w9dId,
            JSON.stringify({
              project_id: PRJ_2,
              first_work_date: `2026-10-${20 + round}`,
              recruiter_id: REC_A,
              labor_type: "TEMPORARY",
              submission_state: "SUBMITTED",
            }),
            nextKey(`s9d_stress_a_${round}`),
          ],
          ["uuid", "uuid", "uuid", "jsonb", "text"],
          s2,
        ),
      ]);
      assert.notEqual(peRes2.code, "40P01", `Round ${round} direct_entry_privileged_edit deadlocked vs attach`);
      assert.notEqual(attachRes.code, "40P01", `Round ${round} worker_identity_attach_project deadlocked vs PE`);
      assert.equal(peRes2.ok, true, `Round ${round} direct_entry_privileged_edit failed: ${JSON.stringify(peRes2)}`);
      assert.equal(attachRes.ok, true, `Round ${round} worker_identity_attach_project failed: ${JSON.stringify(attachRes)}`);
    }
  });

  it("10. T0 submit-gate regressions: REVIEW -> SUBMITTED links worker & blocks dup episodes, and v1.2 blank-name awaits QR still blocks dup episodes", async () => {
    // 10(a) Legacy REVIEW -> SUBMITTED must inspect, link canonical worker_id, register alias, and pass lookup
    const revCccd = "010095000101";
    const revOne = await seedRawLegacyEntry({
      cccd: revCccd,
      displayName: "Nguyễn Review Một",
      projectId: PRJ_1,
      firstWorkDate: "2026-10-20",
      createdByAppUserId: OP_A.app,
      recruiterId: REC_A,
      state: "REVIEW",
      workerId: null,
    });

    const revTransRes = await serviceRpc(
      "direct_entry_transition_submission",
      [OP_A.auth, OP_A.app, revOne.submissionId, 1, "SUBMITTED", nextKey("t10_rev_submit")],
      ["uuid", "uuid", "uuid", "integer", "text", "text"],
    );
    assert.equal(revTransRes.state, "SUBMITTED");

    const { rows: [revEntry] } = await setup.query(
      "select worker_id::text, version from public.direct_entries where entry_id = $1::uuid",
      [revOne.entryId],
    );
    assert.ok(revEntry.worker_id, "REVIEW -> SUBMITTED must link canonical worker_id");
    assert.equal(revEntry.version, 1, "linking worker_id on REVIEW -> SUBMITTED must preserve entry.version");

    const revAlias = await serviceRpc("worker_identity_resolve_code", [revOne.empCode], ["text"]);
    assert.equal(revAlias.found, true);
    assert.equal(revAlias.worker_id, revEntry.worker_id);
    assert.equal(revAlias.entry_id, revOne.entryId);

    const revLookup = await serviceRpc(
      "worker_identity_lookup_by_cccd",
      [OP_A.auth, OP_A.app, revCccd],
      ["uuid", "uuid", "text"],
    );
    assert.equal(revLookup.status, "EXISTING_PROFILE", "REVIEW -> SUBMITTED must leave lookup in EXISTING_PROFILE, not NEEDS_RECONCILIATION");
    assert.equal(revLookup.profile.worker_id, revEntry.worker_id);
    assert.equal(revLookup.profile.worker_code, revAlias.worker_code);

    // 10(b) Second REVIEW submission with same (CCCD, PRJ_1, 2026-10-20) -> SUBMITTED must fail PT409 WORKER_DUPLICATE_EPISODE
    const revTwo = await seedRawLegacyEntry({
      cccd: revCccd,
      displayName: "Nguyễn Review Một",
      projectId: PRJ_1,
      firstWorkDate: "2026-10-20",
      createdByAppUserId: OP_A.app,
      recruiterId: REC_A,
      state: "REVIEW",
      workerId: null,
    });
    await expectRpcError(
      "direct_entry_transition_submission",
      [OP_A.auth, OP_A.app, revTwo.submissionId, 1, "SUBMITTED", nextKey("t10_rev_dup")],
      ["uuid", "uuid", "uuid", "integer", "text", "text"],
      "PT409",
      /WORKER_DUPLICATE_EPISODE/,
    );
    const { rows: [revCount] } = await setup.query(
      `select count(*)::int as cnt
         from public.direct_entries e
         join public.direct_entry_submissions s on s.submission_id = e.submission_id
        where e.project_id = $1 and e.first_work_date = '2026-10-20'::date
          and s.state = 'SUBMITTED' and e.deleted_at is null and e.voided_at is null
          and public.worker_identity_normalize_cccd_12(e.worker_details->'national_id'->>'value') = $2`,
      [PRJ_1, revCccd],
    );
    assert.equal(revCount.cnt, 1, "strictly 1 SUBMITTED episode allowed for (revCccd, PRJ_1, 2026-10-20)");

    // (c) v1.2 blank-name awaiting QR (worker_id IS NULL) duplicate-episode barriers
    const v12Cccd = "010095000202";
    const mkV12BlankRow = (firstWorkDate, cccd = v12Cccd) => ({
      project_id: PRJ_1,
      first_work_date: firstWorkDate,
      recruiter_id: REC_A,
      provider_type: "hrp",
      labor_type: "TEMPORARY",
      display_name: "",
      worker_details: {
        gender: { state: "omitted" },
        date_of_birth: { state: "omitted" },
        national_id: { state: "provided", value: cccd },
        national_id_issued_at: { state: "omitted" },
        national_id_issued_place: { state: "omitted" },
        address: { state: "omitted" },
        phone: { state: "omitted" },
      },
      general_note: { state: "omitted" },
      payment: null,
      employment: { initial_status: "ON" },
    });

    // Intra-batch 2 blank-name rows on same (CCCD, PRJ_1, 2026-10-21) blocked atomically
    await expectRpcError(
      "direct_entry_create_full_profile_batch_v2",
      [
        OP_A.auth,
        OP_A.app,
        "worker-profile/1.2",
        JSON.stringify([mkV12BlankRow("2026-10-21"), mkV12BlankRow("2026-10-21")]),
        nextUuid(),
      ],
      ["uuid", "uuid", "text", "jsonb", "text"],
      "PT409",
      /WORKER_DUPLICATE_EPISODE/,
    );

    // Subsequent v1.2 blank-name batch against an already SUBMITTED blank-name episode on (CCCD, PRJ_1, 2026-10-22) blocks at write time!
    const v12Sub1 = await serviceRpc(
      "direct_entry_create_full_profile_batch_v2",
      [OP_A.auth, OP_A.app, "worker-profile/1.2", JSON.stringify([mkV12BlankRow("2026-10-22")]), nextUuid()],
      ["uuid", "uuid", "text", "jsonb", "text"],
    );
    const v12Sub1Res = await serviceRpc(
      "direct_entry_transition_submission",
      [OP_A.auth, OP_A.app, v12Sub1.submission_id, v12Sub1.version, "SUBMITTED", nextKey("t10_v12_sub1")],
      ["uuid", "uuid", "uuid", "integer", "text", "text"],
    );
    assert.equal(v12Sub1Res.state, "SUBMITTED");

    await expectRpcError(
      "direct_entry_create_full_profile_batch_v2",
      [OP_A.auth, OP_A.app, "worker-profile/1.2", JSON.stringify([mkV12BlankRow("2026-10-22")]), nextUuid()],
      ["uuid", "uuid", "text", "jsonb", "text"],
      "PT409",
      /WORKER_DUPLICATE_EPISODE/,
    );

    // Two concurrent v1.2 blank-name DRAFT submissions created before submit on same (v12RaceCccd, PRJ_1, 2026-10-24):
    // 1st confirms warning & becomes SUBMITTED; 2nd (even with duplicate_cccd_confirmed) MUST fail PT409 WORKER_DUPLICATE_EPISODE!
    const v12RaceCccd = "010095000204";
    const v12RaceA = await serviceRpc(
      "direct_entry_create_full_profile_batch_v2",
      [OP_A.auth, OP_A.app, "worker-profile/1.2", JSON.stringify([mkV12BlankRow("2026-10-24", v12RaceCccd)]), nextUuid()],
      ["uuid", "uuid", "text", "jsonb", "text"],
    );
    const v12RaceB = await serviceRpc(
      "direct_entry_create_full_profile_batch_v2",
      [OP_A.auth, OP_A.app, "worker-profile/1.2", JSON.stringify([mkV12BlankRow("2026-10-24", v12RaceCccd)]), nextUuid()],
      ["uuid", "uuid", "text", "jsonb", "text"],
    );

    const raceARes = await serviceRpc(
      "direct_entry_transition_submission",
      [OP_A.auth, OP_A.app, v12RaceA.submission_id, v12RaceA.version, "SUBMITTED", nextKey("t10_v12_race_a")],
      ["uuid", "uuid", "uuid", "integer", "text", "text"],
    );
    assert.equal(raceARes.state, "SUBMITTED");

    await expectRpcError(
      "direct_entry_transition_submission_duplicate_cccd_confirmed",
      [
        OP_A.auth,
        OP_A.app,
        v12RaceB.submission_id,
        v12RaceB.version,
        "SUBMITTED",
        nextKey("t10_v12_race_b_dup"),
        "0".repeat(64),
        1,
      ],
      ["uuid", "uuid", "uuid", "integer", "text", "text", "text", "integer"],
      "PT409",
      /WORKER_DUPLICATE_EPISODE/,
    );

    const { rows: [v12Count] } = await setup.query(
      `select count(*)::int as cnt
         from public.direct_entries e
         join public.direct_entry_submissions s on s.submission_id = e.submission_id
        where e.project_id = $1 and e.first_work_date = '2026-10-24'::date
          and s.state = 'SUBMITTED' and e.deleted_at is null and e.voided_at is null
          and public.worker_identity_normalize_cccd_12(e.worker_details->'national_id'->>'value') = $2`,
      [PRJ_1, v12RaceCccd],
    );
    assert.equal(v12Count.cnt, 1, "strictly 1 SUBMITTED episode allowed for blank-name v1.2 (v12RaceCccd, PRJ_1, 2026-10-24)");

    // Single DRAFT submission with 2 raw-seeded blank-name entries for same (v12Cccd, PRJ_1, 2026-10-23) must fail on submit
    const multiSubId = nextUuid();
    const multiC1 = nextUuid();
    const multiC2 = nextUuid();
    const multiE1 = nextUuid();
    const multiE2 = nextUuid();
    const blankDetailsJson = JSON.stringify({
      display_name: "",
      ...mkV12BlankRow("2026-10-23").worker_details,
      national_id: { state: "provided", value: "010095000203" },
    });
    await setup.query("begin");
    try {
      await setup.query("insert into public.direct_entry_candidates (candidate_id) values ($1::uuid), ($2::uuid)", [
        multiC1,
        multiC2,
      ]);
      await setup.query(
        `insert into public.direct_entry_submissions (submission_id, created_by_user_id, state, submitted_at)
         values ($1::uuid, $2::uuid, 'DRAFT', null)`,
        [multiSubId, OP_A.app],
      );
      for (const [eid, cid] of [
        [multiE1, multiC1],
        [multiE2, multiC2],
      ]) {
        await setup.query(
          `insert into public.direct_entries (
             entry_id, submission_id, candidate_id, created_by_user_id,
             project_id, first_work_date, employee_code, worker_details,
             recruiter_id, team_id, provider_type, labor_type, version, worker_id
           ) values (
             $1::uuid, $2::uuid, $3::uuid, $4::uuid,
             $5, '2026-10-23'::date, $6, $7::jsonb,
             $8::uuid, $9::uuid, 'hrp', 'TEMPORARY', 1, null
           )`,
          [eid, multiSubId, cid, OP_A.app, PRJ_1, nextEmpCode("2026"), blankDetailsJson, REC_A, TEAM_A],
        );
        await setup.query(
          `insert into public.direct_entry_employment_status_events (
             entry_id, status, effective_date, version, actor_user_id, reason_id
           ) values ($1::uuid, 'ON', '2026-10-23'::date, 1, $2::uuid, null)`,
          [eid, OP_A.app],
        );
      }
      await setup.query("commit");
    } catch (err) {
      await setup.query("rollback").catch(() => {});
      throw err;
    }
    await expectRpcError(
      "direct_entry_transition_submission_duplicate_cccd_confirmed",
      [
        OP_A.auth,
        OP_A.app,
        multiSubId,
        1,
        "SUBMITTED",
        nextKey("t10_multi_blank_dup"),
        "0".repeat(64),
        1,
      ],
      ["uuid", "uuid", "uuid", "integer", "text", "text", "text", "integer"],
      "PT409",
      /WORKER_DUPLICATE_EPISODE/,
    );
    const { rows: [multiCount] } = await setup.query(
      `select count(*)::int as cnt
         from public.direct_entries e
         join public.direct_entry_submissions s on s.submission_id = e.submission_id
        where e.project_id = $1 and e.first_work_date = '2026-10-23'::date
          and s.state = 'SUBMITTED' and e.deleted_at is null and e.voided_at is null`,
      [PRJ_1],
    );
    assert.equal(multiCount.cnt, 0, "neither duplicate blank-name row may transition to SUBMITTED");
  });
});
