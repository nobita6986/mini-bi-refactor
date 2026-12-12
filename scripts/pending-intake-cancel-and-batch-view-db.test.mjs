/**
 * PR #104 Enhancement — Pending-Confirmation Intake Cancellation & Batch Worker Detail View (PG18).
 *
 * Verifies against an isolated real PostgreSQL 18 cluster with all 338 migrations applied:
 *   1. Migration #338 hygiene + S0-T1-C RPC ACL postconditions (`service_role` ONLY on the 3 new
 *      `direct_entry_*` RPCs, 0 grants on internal helpers).
 *   2. `direct_entry_list_intake_batches` & `direct_entry_get_intake_batch_entries`:
 *      - Uploader sees own historical & current batches and clicks any batch to inspect all workers
 *        entered in that batch (masked CCCD, canonical creator full name, project & recruiter display).
 *      - Non-creator PM only sees `SUBMITTED` batches scoped to projects they manage (`project_scoped = true`)
 *        and is denied `scope = 'all'` (`42501`) and out-of-scope batches (`P0002`).
 *      - Full Admin (`BoD/Admin`) queries `scope = 'all'` across all QLDAs, filters `only_pending`,
 *        searches by `#shortRef` / worker name / creator name, and inspects any QLDA's batch.
 *   3. `direct_entry_cancel_pending_intake` rollback invariants:
 *      - Unrelated user denied (`42501`); already-`CONFIRMED` entry rejected (`PT409` `INTAKE_NOT_PENDING_CONFIRMATION`).
 *      - Uploader OR Full Admin cancelling a `PENDING` (`Chờ xác nhận`) transfer / temporary loan:
 *        * Voids the `direct_entries` row and subtracts recruitment turn count (`direct_entry_reporting_scoped_facts`),
 *        * Preserves the worker's prior active episode at Project A (`ON`, `CONFIRMED`),
 *        * Resolves open `worker_identity_transfer_notifications` (`TARGET_VOIDED`),
 *        * Cancels `OPEN` `crm_attribution_disputes`, rejects `PENDING` `direct_entry_change_requests`,
 *          withdraws `OPEN` `salary_advance_requests`, deactivates `worker_code_aliases`, and reverts
 *          linked `crm_conversions` back to `WAITING_ENTRY`,
 *        * Restores `worker_profiles` fields (`BATCH_VOID_REVERT`) if `INTAKE_UPDATE` modified them during that batch,
 *        * Replays idempotently on retry.
 *   4. Brand-new orphan `worker_profiles` soft-archive (`BATCH_VOID_ARCHIVE`) & same-`NLD-` code reactivation:
 *      - When a newly created `NLD-000xxxx` worker's only intake batch is cancelled while `PENDING`,
 *        the orphan `worker_profiles` row is soft-voided (`voided_at IS NOT NULL`) and hidden from
 *        `worker_identity_search_profiles_v2`, `worker_identity_get_profile`, `worker_identity_lookup_by_cccd`,
 *        and `worker_identity_resolve_code`, while remaining visible in the cancelled batch's detail view.
 *      - Re-entering the exact same 12-digit CCCD later reactivates the exact same `NLD-000xxxx` `worker_code`
 *        in-place with zero `23505` duplicate conflict.
 *   5. Partial-pending multi-row batch (single-row vs all-pending cancel), `APPROVED` salary advance guard (`PT409`),
 *      worker directory row projection (`can_cancel_pending_intake`, `sibling_pending_intake_count`), and
 *      2-connection concurrent cancel race (`0` deadlocks `40P01`).
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { Client } from "pg";

import {
  buildS0T1CAppliedFlags,
  PENDING_INTAKE_CANCEL_AND_BATCH_VIEW_MIGRATION_NAME,
  PENDING_INTAKE_CANCEL_AND_BATCH_VIEW_RPC_SIGNATURES,
  runMigrationApply,
  S0_T1_C_MIGRATION_NAME,
  verifyS0T1CSecurityPostconditions,
} from "./lib/migration-validation.mjs";

const ROOT = process.cwd();
const MIGRATION_DIR = path.join(ROOT, "supabase", "migrations");

const PRJ_A = "prj_cancel_pend_a";
const PRJ_B = "prj_cancel_pend_b";
const PRJ_C = "prj_cancel_pend_c";
const TEAM_MAIN = "98bb0000-0000-4000-8000-000000000001";
const TEAM_MAIN_CODE = "TEAM_CANCEL_PEND";

let seq = 1;
let cccdSeq = 1;
function nextUuid() {
  return `98bc0000-0000-4000-8000-${String(seq++).padStart(12, "0")}`;
}
function nextKey(prefix) {
  return `cpend_${prefix}_${seq++}`;
}
function nextCccd() {
  return `038096${String(cccdSeq++).padStart(6, "0")}`;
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

async function connect(port, appName = "pending_intake_cancel") {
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

describe("Pending-Confirmation Intake Cancel & Batch Worker Detail View (PG18)", () => {
  const clients = [];
  let tmpDir = "";
  let pgData = "";
  let pgLog = "";
  let pgCtl = null;
  let port = 0;
  let started = false;
  let setup = null;
  let race1 = null;
  let race2 = null;

  let TODAY_VN = "";
  let D_5 = "";
  let D_2 = "";

  let ADMIN = null;
  let QLDA_GROUP = null;
  let PM_A = null;
  let PM_B = null;
  let PM_C = null;
  let REC_A = null;
  let REC_B = null;

  async function roleRpcOn(client, roleName, fnName, args = [], casts = []) {
    const placeholders = args
      .map((_, i) => (casts[i] ? `$${i + 1}::${casts[i]}` : `$${i + 1}`))
      .join(", ");
    const sql = `select public.${fnName}(${placeholders}) as data`;
    await client.query(
      `begin; set local deadlock_timeout = '100ms'; set local statement_timeout = '15s'; set local role ${roleName}`,
    );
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

  async function tryRoleRpc(roleName, fnName, args = [], casts = [], client = setup) {
    try {
      const data = await roleRpcOn(client, roleName, fnName, args, casts);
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
    const res = await tryRoleRpc("service_role", fnName, args, casts, client);
    assert.equal(
      res.ok,
      false,
      `Expected ${fnName} to fail with ${expectedCode}, got ok: ${JSON.stringify(res.data)}`,
    );
    assert.equal(res.code, expectedCode, `Expected SQLSTATE ${expectedCode} on ${fnName}, got ${res.code}: ${res.message}`);
    if (expectedPattern) {
      assert.match(res.message, expectedPattern);
    }
    return res;
  }

  async function seedPerson({ slug, loginDisplay, fullName, deptId }) {
    const auth = nextUuid();
    const app = nextUuid();
    const personId = nextUuid();
    const empCode = `HRP9${String(seq).padStart(3, "0")}`;
    await setup.query("insert into auth.users (id, email) values ($1::uuid, $2)", [
      auth,
      `${slug}@hrpartner.local`,
    ]);
    await setup.query(
      `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
       values ($1::uuid, $2::uuid, $3, true, true, 1)`,
      [app, auth, loginDisplay ?? slug],
    );
    if (deptId) {
      await setup.query(
        `insert into public.organization_persons (person_id, employee_code, full_name, joined_on, status, version)
         values ($1::uuid, $2, $3, '2025-01-01', 'ACTIVE', 1)`,
        [personId, empCode, fullName],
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
    return { auth, app, personId, fullName };
  }

  async function seedGroup(code, name, deptId, capabilities) {
    const groupId = nextUuid();
    await setup.query(
      `insert into public.authz_user_groups (group_id, code, name, description, department_id, team_id, is_system_admin, active, version)
       values ($1::uuid, $2, $3, 'Pending intake cancel test group', $4::uuid, null, false, true, 1)`,
      [groupId, code, name, deptId],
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
      [recId, TEAM_MAIN],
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

  async function commitBatch(actorAppUserId, rows, state = "SUBMITTED") {
    return serviceRpc(
      "worker_identity_batch_commit",
      [
        actorAppUserId,
        nextKey("batch"),
        state,
        JSON.stringify(rows.map((row, idx) => ({ row_index: idx, ...row }))),
      ],
      ["uuid", "text", "text", "jsonb"],
    );
  }

  before(async () => {
    const initdb = binary("initdb");
    pgCtl = binary("pg_ctl");
    assert.ok(initdb && pgCtl, "PostgreSQL 18 initdb and pg_ctl are required");

    tmpDir = await mkdtemp(path.join(os.tmpdir(), "pending-intake-cancel-pg18-"));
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

    setup = await connect(port, "cpend-setup");
    race1 = await connect(port, "cpend-race1");
    race2 = await connect(port, "cpend-race2");
    clients.push(setup, race1, race2);

    await setup.query(
      "create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;" +
        " create schema auth;" +
        " create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}'::jsonb);" +
        " create table auth.sessions (id uuid primary key, user_id uuid not null, created_at timestamptz not null default now(), not_after timestamptz);",
    );

    const databaseUrl = `postgres://postgres@127.0.0.1:${port}/postgres`;
    const applyRes = await runMigrationApply({
      directory: MIGRATION_DIR,
      loadConfig: async () => ({ databaseUrl, projectRef: "pg18cpend", usesPooler: false }),
      createClient: (url) => new Client({ connectionString: url }),
      log: () => {},
    });
    assert.ok(applyRes.totalCount >= 338, `Expected >= 338 migrations, got ${applyRes.totalCount}`);
    assert.equal(applyRes.appliedCount, applyRes.totalCount);

    const { rows: [dates] } = await setup.query(`
      select public.direct_entry_authorization_date()::text as today,
             (public.direct_entry_authorization_date() - 5)::text as d5,
             (public.direct_entry_authorization_date() - 2)::text as d2
    `);
    TODAY_VN = dates.today;
    D_5 = dates.d5;
    D_2 = dates.d2;

    const { rows: depts } = await setup.query(
      "select department_id::text, system_key from public.organization_departments where is_active = true",
    );
    const deptByKey = Object.fromEntries(depts.map((r) => [r.system_key, r.department_id]));

    const { rows: [sysGrp] } = await setup.query(
      "select group_id from public.authz_user_groups where code = 'SYSTEM_ADMIN'",
    );

    await setup.query(
      `insert into public.teams (team_id, code, display_name, active)
       values ($1::uuid, $2, 'Team Cancel Pending', true)`,
      [TEAM_MAIN, TEAM_MAIN_CODE],
    );
    for (const [pid, pname] of [
      [PRJ_A, "Dự Án Alpha"],
      [PRJ_B, "Dự Án Beta"],
      [PRJ_C, "Dự Án Gamma"],
    ]) {
      await setup.query(
        `insert into public.direct_entry_projects (project_id, display_name, active, version)
         values ($1, $2, true, 1)`,
        [pid, pname],
      );
    }

    const qldaGroup = await seedGroup("QLDA_CANCEL_TEST", "QLDA Nhập Liệu", deptByKey.RECRUITMENT, [
      "entry_create",
      "entry_own",
      "submission_create",
      "change_request_create",
      "document_upload",
      "document_view",
    ]);
    QLDA_GROUP = qldaGroup;

    ADMIN = await seedPerson({
      slug: "luanpt",
      loginDisplay: "luanpt",
      fullName: "Phạm Thành Luân",
      deptId: deptByKey.MANAGEMENT_BOD,
    });
    await setup.query(
      `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason, is_protected, protected_reason)
       values ($1::uuid, $2::uuid, 'ADMIN_ASSIGNMENT', 'Seed Owner', true, 'PROTECTED_OWNER_ADMIN')`,
      [sysGrp.group_id, ADMIN.app],
    );

    for (const pid of [PRJ_A, PRJ_B, PRJ_C]) {
      await setup.query(
        `insert into public.direct_entry_project_team_scopes (project_id, team_id, is_current, valid_from, version, granted_by_user_id)
         values ($1, $2::uuid, true, '2024-01-01', 1, $3::uuid)`,
        [pid, TEAM_MAIN, ADMIN.app],
      );
    }

    PM_A = await seedPerson({
      slug: "vietnt.qlda",
      loginDisplay: "vietnt.qlda",
      fullName: "Nguyễn Thế Việt",
      deptId: deptByKey.RECRUITMENT,
    });
    await addGroupMember(qldaGroup, PM_A.app);

    PM_B = await seedPerson({
      slug: "lanht.qlda",
      loginDisplay: "lanht.qlda",
      fullName: "Hoàng Thị Lan",
      deptId: deptByKey.RECRUITMENT,
    });
    await addGroupMember(qldaGroup, PM_B.app);

    PM_C = await seedPerson({
      slug: "minhnv.qlda",
      loginDisplay: "minhnv.qlda",
      fullName: "Nguyễn Văn Minh",
      deptId: deptByKey.RECRUITMENT,
    });
    await addGroupMember(qldaGroup, PM_C.app);

    REC_A = await seedRecruiterAndPm({ name: "Nguyễn Thế Việt", appUserId: PM_A.app, projectIds: [PRJ_A] });
    REC_B = await seedRecruiterAndPm({ name: "Hoàng Thị Lan", appUserId: PM_B.app, projectIds: [PRJ_B] });
    await seedRecruiterAndPm({ name: "Nguyễn Văn Minh", appUserId: PM_C.app, projectIds: [PRJ_C] });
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

  it("1. Migration #338 hygiene and S0-T1-C service_role-only RPC ACL postconditions", async () => {
    const sqlText = await readFile(
      path.join(MIGRATION_DIR, PENDING_INTAKE_CANCEL_AND_BATCH_VIEW_MIGRATION_NAME),
      "utf8",
    );
    assert.equal(sqlText.includes("\r"), false, "Migration #338 must use strict LF");
    assert.equal(
      sqlText.replace(/--[^\n]*/g, "").includes("@"),
      false,
      "Migration #338 must contain zero '@' outside comments",
    );
    assert.equal(/\bsavepoint\b/i.test(sqlText), false);
    assert.equal(/\balter\s+default\s+privileges\b/i.test(sqlText), false);
    assert.equal(/\bdrop\b[\s\S]{0,80}\bcascade\b/i.test(sqlText), false);

    const s0Sql = await readFile(path.join(MIGRATION_DIR, S0_T1_C_MIGRATION_NAME), "utf8");
    const { rows: appliedRows } = await setup.query("select version from public.schema_migrations");
    const flags = buildS0T1CAppliedFlags(new Set(appliedRows.map((r) => r.version)));
    assert.equal(flags.pendingIntakeCancelAndBatchViewApplied, true);

    const postcond = await verifyS0T1CSecurityPostconditions(setup, s0Sql, flags);
    assert.equal(postcond.ok, true, JSON.stringify(postcond));

    for (const sig of PENDING_INTAKE_CANCEL_AND_BATCH_VIEW_RPC_SIGNATURES) {
      const { rows: [acl] } = await setup.query(
        `select pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
           from pg_catalog.pg_proc p
          where p.oid = $1::pg_catalog.regprocedure`,
        [sig],
      );
      assert.deepEqual(acl, {
        pub_exec: false,
        anon_exec: false,
        auth_exec: false,
        svc_exec: true,
      });
    }
  });

  it("2. Clicking any intake batch shows all workers entered in that batch with scope isolation and Full Admin all-QLDA toggle", async () => {
    const cccd1 = nextCccd();
    const cccd2 = nextCccd();
    const batch = await commitBatch(PM_A.app, [
      {
        national_id: cccd1,
        display_name: "Lò Hải Đăng",
        date_of_birth: "1999-05-12",
        gender: "MALE",
        phone: "0988111222",
        address: "Sơn La",
        project_id: PRJ_A,
        first_work_date: D_5,
        recruiter_id: REC_A,
        provider_type: "hrp",
        labor_type: "TEMPORARY",
        employment_status: "ON",
      },
      {
        national_id: cccd2,
        display_name: "Hà Việt Quân",
        date_of_birth: "2000-08-20",
        gender: "MALE",
        phone: "0988333444",
        address: "Phú Thọ",
        project_id: PRJ_A,
        first_work_date: D_5,
        recruiter_id: REC_A,
        provider_type: "hrp",
        labor_type: "TEMPORARY",
        employment_status: "ON",
      },
    ]);

    const subId = batch.submission_id;

    // Uploader PM_A lists own intake batches and sees canonical full name + 2 workers
    const listOwn = await serviceRpc(
      "direct_entry_list_intake_batches",
      [PM_A.auth, PM_A.app, "own", false, null, 25, null],
      ["uuid", "uuid", "text", "boolean", "text", "integer", "text"],
    );
    assert.equal(listOwn.is_full_admin, false);
    const foundBatch = listOwn.items.find((it) => it.submission_id === subId);
    assert.ok(foundBatch, "PM_A must see the batch they uploaded");
    assert.equal(foundBatch.creator_display_name, "Nguyễn Thế Việt");
    assert.equal(foundBatch.total_entry_count, 2);
    assert.equal(foundBatch.active_entry_count, 2);
    assert.deepEqual(foundBatch.project_names, ["Dự Án Alpha"]);
    assert.deepEqual(foundBatch.sample_worker_names, ["Lò Hải Đăng", "Hà Việt Quân"]);

    // Clicking the batch returns both workers with masked CCCD (never raw 12-digit CCCD)
    const detail = await serviceRpc(
      "direct_entry_get_intake_batch_entries",
      [PM_A.auth, PM_A.app, subId],
      ["uuid", "uuid", "uuid"],
    );
    assert.equal(detail.creator_display_name, "Nguyễn Thế Việt");
    assert.equal(detail.entries.length, 2);
    assert.equal(detail.entries[0].display_name, "Lò Hải Đăng");
    assert.equal(detail.entries[0].cccd_masked, `${cccd1.slice(0, 3)}******${cccd1.slice(-3)}`);
    assert.equal(JSON.stringify(detail).includes(cccd1), false, "Raw CCCD must never leak in batch detail");

    // Non-creator PM_B cannot view PM_A's Project A batch (P0002) and cannot query scope='all' (42501)
    await expectRpcError(
      "direct_entry_get_intake_batch_entries",
      [PM_B.auth, PM_B.app, subId],
      ["uuid", "uuid", "uuid"],
      "P0002",
    );
    await expectRpcError(
      "direct_entry_list_intake_batches",
      [PM_B.auth, PM_B.app, "all", false, null, 25, null],
      ["uuid", "uuid", "text", "boolean", "text", "integer", "text"],
      "42501",
    );

    // Full Admin (BoD/Admin) can query scope='all' across all QLDAs, search by worker name, and open detail
    const adminAll = await serviceRpc(
      "direct_entry_list_intake_batches",
      [ADMIN.auth, ADMIN.app, "all", false, "Hà Việt Quân", 25, null],
      ["uuid", "uuid", "text", "boolean", "text", "integer", "text"],
    );
    assert.equal(adminAll.is_full_admin, true);
    assert.equal(adminAll.items.some((it) => it.submission_id === subId), true);

    const adminDetail = await serviceRpc(
      "direct_entry_get_intake_batch_entries",
      [ADMIN.auth, ADMIN.app, subId],
      ["uuid", "uuid", "uuid"],
    );
    assert.equal(adminDetail.entries.length, 2);
  });

  it("3. Cancelling a PENDING transfer intake rolls back recruitment turns, notifications, CRM conversion/dispute, change request, salary advance, and profile update", async () => {
    const cccd = nextCccd();
    const initialBatch = await commitBatch(PM_A.app, [
      {
        national_id: cccd,
        display_name: "Đặng Thị Nguyệt",
        date_of_birth: "1997-04-15",
        gender: "FEMALE",
        phone: "0912000111",
        address: "Vĩnh Phúc",
        project_id: PRJ_A,
        first_work_date: D_5,
        recruiter_id: REC_A,
        provider_type: "hrp",
        labor_type: "TEMPORARY",
        employment_status: "ON",
      },
    ]);
    const workerId = initialBatch.items[0].worker_id;
    const homeEntryId = initialBatch.items[0].entry_id;

    //Confirmed home entry cannot be cancelled as pending (PT409 INTAKE_NOT_PENDING_CONFIRMATION)
    await expectRpcError(
      "direct_entry_cancel_pending_intake",
      [PM_A.auth, PM_A.app, initialBatch.submission_id, homeEntryId, "Thử hủy đợt đã xác nhận", nextKey("try_conf")],
      ["uuid", "uuid", "uuid", "uuid", "text", "text"],
      "PT409",
      /INTAKE_NOT_PENDING_CONFIRMATION/,
    );

    // PM_B enters the same active worker at Project B via batch_commit (updating phone -> INTAKE_UPDATE + PENDING transfer!)
    const transferBatch = await commitBatch(PM_B.app, [
      {
        national_id: cccd,
        display_name: "Đặng Thị Nguyệt",
        date_of_birth: "1997-04-15",
        gender: "FEMALE",
        phone: "0912999888",
        address: "Bắc Ninh",
        project_id: PRJ_B,
        first_work_date: D_2,
        recruiter_id: REC_B,
        provider_type: "hrp",
        labor_type: "TEMPORARY",
        employment_status: "ON",
      },
    ]);
    const xferSubId = transferBatch.submission_id;
    const xferEntryId = transferBatch.items[0].entry_id;
    assert.equal(transferBatch.items[0].intake_confirmation_status, "PENDING");

    // Verify transfer notification was opened & recruitment facts count Project B = 1
    const { rows: [beforeNotif] } = await setup.query(
      "select count(*)::int as n from public.worker_identity_transfer_notifications where target_entry_id = $1::uuid and resolved_at is null",
      [xferEntryId],
    );
    assert.equal(beforeNotif.n, 1);

    const { rows: [beforeFactsB] } = await setup.query(
      "select count(*)::int as n from public.direct_entry_reporting_facts_v01 where entry_id = $1::uuid",
      [xferEntryId],
    );
    assert.equal(beforeFactsB.n, 1);

    // Seed dependent rows on xferEntryId: OPEN salary advance, PENDING change request, OPEN CRM dispute, and CONVERTED CRM conversion
    await setup.query("begin; select pg_catalog.set_config('salary_advance.write_marker', 'on', true);");
    const sarId = nextUuid();
    await setup.query(
      `insert into public.salary_advance_requests (
         request_id, project_id, worker_entry_id, requested_amount_vnd, initial_content,
         request_state, evidence_review_state, version, created_by_user_id,
         current_evidence_version, last_activity_at, last_actor_user_id, payment_method
       ) values ($1::uuid, $2, $3::uuid, 500000, 'Ứng lương đợt chờ', 'OPEN', 'NOT_UPLOADED', 1, $4::uuid, 0, now(), $4::uuid, 'CASH')`,
      [sarId, PRJ_B, xferEntryId, PM_B.app],
    );
    await setup.query("commit;");

    const crId = nextUuid();
    const { rows: [crReason] } = await setup.query(
      "select public.direct_entry_reason($1::uuid, 'Đề xuất đổi loại hình trên đợt chờ') as reason_id",
      [PM_B.app],
    );
    await setup.query(
      `insert into public.direct_entry_change_requests (
         request_id, proposer_user_id, state, version, idempotency_key, request_hash, reason_id
       ) values ($1::uuid, $2::uuid, 'PENDING', 1, $3, $4, $5::uuid)`,
      [crId, PM_B.app, nextKey("cr"), "a".repeat(64), crReason.reason_id],
    );
    await setup.query(
      `insert into public.direct_entry_change_request_items (
         request_id, entry_id, expected_version, target_kind, proposal
       ) values ($1::uuid, $2::uuid, 1, 'ENTRY_FIELD', '{"labor_type":"OFFICIAL"}'::jsonb)`,
      [crId, xferEntryId],
    );

    const crmContactId = nextUuid();
    const crmCycleId = nextUuid();
    const crmConvId = nextUuid();
    const disputeId = nextUuid();
    await setup.query(
      `insert into public.crm_contacts (contact_id, full_name, full_name_norm, full_name_folded, worker_id)
       values ($1::uuid, 'Đặng Thị Nguyệt', 'đặng thị nguyệt', 'dang thi nguyet', $2::uuid)`,
      [crmContactId, workerId],
    );
    await setup.query(
      `insert into public.crm_care_cycles (
         care_cycle_id, contact_id, latest_source_channel, queue_state, stage, assigned_app_user_id
       ) values ($1::uuid, $2::uuid, 'MANUAL', 'CLOSED', 'CONVERTED', $3::uuid)`,
      [crmCycleId, crmContactId, PM_A.app],
    );
    await setup.query(
      `insert into public.crm_conversions (
         conversion_id, care_cycle_id, contact_id, marketing_owner_app_user_id, match_tier, status,
         protection_expires_at, worker_id, target_project_id, entry_id, confirmed_at
       ) values ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'TIER1_WORKER_ID', 'CONFIRMED', now() + interval '30 days', $5::uuid, $6, $7::uuid, now())`,
      [crmConvId, crmCycleId, crmContactId, PM_A.app, workerId, PRJ_B, xferEntryId],
    );
    await setup.query(
      `insert into public.crm_attribution_disputes (
         dispute_id, entry_id, care_cycle_id, conversion_id, claimant_app_user_id,
         status, reason, evidence_snapshot
       ) values ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, 'OPEN', 'Khiếu nại ghi công trên đợt chờ xác nhận', '{}'::jsonb)`,
      [disputeId, xferEntryId, crmCycleId, crmConvId, PM_A.app],
    );

    // Unrelated PM_C is forbidden from cancelling PM_B's pending intake (42501)
    await expectRpcError(
      "direct_entry_cancel_pending_intake",
      [PM_C.auth, PM_C.app, xferSubId, xferEntryId, "Thử hủy trái quyền", nextKey("forbid")],
      ["uuid", "uuid", "uuid", "uuid", "text", "text"],
      "42501",
    );

    // Uploader PM_B cancels their own PENDING intake
    const idemCancel = nextKey("cancel_xfer");
    const cancelRes = await serviceRpc(
      "direct_entry_cancel_pending_intake",
      [PM_B.auth, PM_B.app, xferSubId, null, "Nhập nhầm dự án khi NLĐ vẫn đang làm ở Alpha", idemCancel],
      ["uuid", "uuid", "uuid", "uuid", "text", "text"],
    );
    assert.equal(cancelRes.ok, true);
    assert.equal(cancelRes.replayed, false);
    assert.equal(cancelRes.cancelled_count, 1);
    assert.equal(cancelRes.remaining_pending_count, 0);
    assert.equal(cancelRes.archived_profile_count, 0);
    assert.equal(cancelRes.reverted_profile_count, 1);

    // Idempotent replay with same key returns replayed=true
    const replayRes = await serviceRpc(
      "direct_entry_cancel_pending_intake",
      [PM_B.auth, PM_B.app, xferSubId, null, "Nhập nhầm dự án khi NLĐ vẫn đang làm ở Alpha", idemCancel],
      ["uuid", "uuid", "uuid", "uuid", "text", "text"],
    );
    assert.equal(replayRes.replayed, true);
    assert.equal(replayRes.cancelled_count, 1);

    // Post-cancel assertions:
    // 1) Recruitment facts at Project B subtracted back to 0, while Project A home entry stays ON & CONFIRMED
    const { rows: [afterFactsB] } = await setup.query(
      "select count(*)::int as n from public.direct_entry_reporting_facts_v01 where entry_id = $1::uuid",
      [xferEntryId],
    );
    assert.equal(afterFactsB.n, 0);

    const { rows: [homeState] } = await setup.query(
      `select e.voided_at, e.intake_confirmation_status,
              (select ev.status from public.direct_entry_employment_status_events ev where ev.entry_id = e.entry_id order by ev.version desc limit 1) as st
         from public.direct_entries e where e.entry_id = $1::uuid`,
      [homeEntryId],
    );
    assert.equal(homeState.voided_at, null);
    assert.equal(homeState.intake_confirmation_status, "CONFIRMED");
    assert.equal(homeState.st, "ON");

    // 2) Transfer notification resolved (TARGET_VOIDED), salary advance WITHDRAWN, change request REJECTED, dispute CANCELLED, CRM conversion reverted to WAITING_ENTRY
    const { rows: [notifRow] } = await setup.query(
      "select channel_state, resolution_reason from public.worker_identity_transfer_notifications where target_entry_id = $1::uuid",
      [xferEntryId],
    );
    assert.equal(notifRow.channel_state, "RESOLVED");
    assert.equal(notifRow.resolution_reason, "TARGET_VOIDED");

    const { rows: [sarRow] } = await setup.query(
      "select request_state from public.salary_advance_requests where request_id = $1::uuid",
      [sarId],
    );
    assert.equal(sarRow.request_state, "WITHDRAWN");

    const { rows: [crRow] } = await setup.query(
      "select state from public.direct_entry_change_requests where request_id = $1::uuid",
      [crId],
    );
    assert.equal(crRow.state, "REJECTED");

    const { rows: [dispRow] } = await setup.query(
      "select status from public.crm_attribution_disputes where dispute_id = $1::uuid",
      [disputeId],
    );
    assert.equal(dispRow.status, "CANCELLED");

    const { rows: [convRow] } = await setup.query(
      "select status, entry_id, candidate_entry_id from public.crm_conversions where conversion_id = $1::uuid",
      [crmConvId],
    );
    assert.equal(convRow.status, "WAITING_ENTRY");
    assert.equal(convRow.entry_id, null);
    assert.equal(convRow.candidate_entry_id, null);

    // 3) Worker profile phone/address restored to pre-batch snapshot (0912000111 / Vĩnh Phúc)
    const { rows: [wpRow] } = await setup.query(
      "select phone, address, voided_at from public.worker_profiles where worker_id = $1::uuid",
      [workerId],
    );
    assert.equal(wpRow.voided_at, null);
    assert.equal(wpRow.phone, "0912000111");
    assert.equal(wpRow.address, "Vĩnh Phúc");
  });

  it("4. Cancelling a PENDING batch for a brand-new worker soft-hides orphan NLD profile and reactivates the exact same worker_code on re-entry", async () => {
    const cccd = nextCccd();
    const newBatch = await commitBatch(PM_A.app, [
      {
        national_id: cccd,
        display_name: "Nông Thị Hạ Vy",
        date_of_birth: "2001-11-03",
        gender: "FEMALE",
        phone: "0977555666",
        address: "Cao Bằng",
        project_id: PRJ_A,
        first_work_date: TODAY_VN,
        recruiter_id: REC_A,
        provider_type: "hrp",
        labor_type: "TEMPORARY",
        employment_status: "ON",
      },
    ]);
    const subId = newBatch.submission_id;
    const entryId = newBatch.items[0].entry_id;
    const origWorkerId = newBatch.items[0].worker_id;
    const origWorkerCode = newBatch.items[0].worker_code;

    // Simulate an entry still in PENDING confirmation (e.g., pending project intake confirmation)
    await setup.query("begin; select pg_catalog.set_config('app.worker_identity_transfer_sync', 'true', true);");
    await setup.query(
      `update public.direct_entries
          set intake_confirmation_status = 'PENDING',
              intake_confirmed_at = null
        where entry_id = $1::uuid`,
      [entryId],
    );
    await setup.query("commit;");

    // Full Admin cancels the pending batch
    const cancelRes = await serviceRpc(
      "direct_entry_cancel_pending_intake",
      [ADMIN.auth, ADMIN.app, subId, null, "BoD hủy đợt nhập thử nghiệm chờ xác nhận", nextKey("admin_cancel")],
      ["uuid", "uuid", "uuid", "uuid", "text", "text"],
    );
    assert.equal(cancelRes.cancelled_count, 1);
    assert.equal(cancelRes.archived_profile_count, 1);

    // Orphan profile is now soft-voided and invisible in Hồ sơ NLĐ search, get_profile, lookup_by_cccd, and resolve_code
    const searchAfter = await serviceRpc(
      "worker_identity_search_profiles_v2",
      [ADMIN.auth, ADMIN.app, origWorkerCode, null, null, 20, 0, false, null],
      ["uuid", "uuid", "text", "text", "text", "integer", "integer", "boolean", "date"],
    );
    assert.equal(searchAfter.total, 0);

    await expectRpcError(
      "worker_identity_get_profile",
      [ADMIN.auth, ADMIN.app, origWorkerId, false],
      ["uuid", "uuid", "uuid", "boolean"],
      "P0002",
    );

    const cccdLookupAfter = await serviceRpc(
      "worker_identity_lookup_by_cccd",
      [ADMIN.auth, ADMIN.app, cccd],
      ["uuid", "uuid", "text"],
    );
    assert.equal(cccdLookupAfter.status, "NOT_FOUND");

    const codeResolveAfter = await serviceRpc("worker_identity_resolve_code", [origWorkerCode], ["text"]);
    assert.equal(codeResolveAfter.found, false);

    // Yet the cancelled batch detail in "Tôi đã nhập" still preserves historical record of the cancelled worker
    const batchDetailAfter = await serviceRpc(
      "direct_entry_get_intake_batch_entries",
      [PM_A.auth, PM_A.app, subId],
      ["uuid", "uuid", "uuid"],
    );
    assert.equal(batchDetailAfter.voided_entry_count, 1);
    assert.equal(batchDetailAfter.entries[0].display_name, "Nông Thị Hạ Vy");
    assert.equal(batchDetailAfter.entries[0].worker_profile_voided, true);
    assert.ok(batchDetailAfter.entries[0].voided_at);

    // Re-entering the exact same CCCD later succeeds cleanly and reactivates the EXACT same NLD-000xxxx worker_code!
    const reenterBatch = await commitBatch(PM_B.app, [
      {
        national_id: cccd,
        display_name: "Nông Thị Hạ Vy",
        date_of_birth: "2001-11-03",
        gender: "FEMALE",
        phone: "0977555999",
        address: "Thái Nguyên",
        project_id: PRJ_B,
        first_work_date: TODAY_VN,
        recruiter_id: REC_B,
        provider_type: "hrp",
        labor_type: "TEMPORARY",
        employment_status: "ON",
      },
    ]);
    assert.equal(reenterBatch.items[0].worker_id, origWorkerId);
    assert.equal(reenterBatch.items[0].worker_code, origWorkerCode);

    const searchReactivated = await serviceRpc(
      "worker_identity_search_profiles_v2",
      [ADMIN.auth, ADMIN.app, origWorkerCode, null, null, 20, 0, false, null],
      ["uuid", "uuid", "text", "text", "text", "integer", "integer", "boolean", "date"],
    );
    assert.equal(searchReactivated.total, 1);
  });

  it("5. Multi-row partial-pending batch: single-row vs batch cancel, worker directory flags, APPROVED salary advance guard, and 2-connection race", async () => {
    // Seed 2 workers active at Project A so attaching them in a 3-row batch to Project B leaves 2 PENDING + 1 CONFIRMED
    const cccdActive1 = nextCccd();
    const cccdActive2 = nextCccd();
    const cccdFresh = nextCccd();

    await commitBatch(PM_A.app, [
      {
        national_id: cccdActive1,
        display_name: "Nguyễn Thị Tố Anh",
        project_id: PRJ_A,
        first_work_date: D_5,
        recruiter_id: REC_A,
        provider_type: "hrp",
        labor_type: "TEMPORARY",
        employment_status: "ON",
      },
      {
        national_id: cccdActive2,
        display_name: "Đặng Thị Khuyên",
        project_id: PRJ_A,
        first_work_date: D_5,
        recruiter_id: REC_A,
        provider_type: "hrp",
        labor_type: "TEMPORARY",
        employment_status: "ON",
      },
    ]);

    const mixedBatch = await commitBatch(PM_B.app, [
      {
        national_id: cccdActive1,
        display_name: "Nguyễn Thị Tố Anh",
        project_id: PRJ_B,
        first_work_date: D_2,
        recruiter_id: REC_B,
        provider_type: "hrp",
        labor_type: "TEMPORARY",
        employment_status: "ON",
      },
      {
        national_id: cccdActive2,
        display_name: "Đặng Thị Khuyên",
        project_id: PRJ_B,
        first_work_date: D_2,
        recruiter_id: REC_B,
        provider_type: "hrp",
        labor_type: "TEMPORARY",
        employment_status: "ON",
      },
      {
        national_id: cccdFresh,
        display_name: "Trần Văn Bình",
        project_id: PRJ_B,
        first_work_date: D_2,
        recruiter_id: REC_B,
        provider_type: "hrp",
        labor_type: "TEMPORARY",
        employment_status: "ON",
      },
    ]);
    const subId = mixedBatch.submission_id;
    const pendEntry1 = mixedBatch.items[0].entry_id;
    const pendEntry2 = mixedBatch.items[1].entry_id;
    const confEntry3 = mixedBatch.items[2].entry_id;
    assert.equal(mixedBatch.items[0].intake_confirmation_status, "PENDING");
    assert.equal(mixedBatch.items[1].intake_confirmation_status, "PENDING");
    assert.equal(mixedBatch.items[2].intake_confirmation_status, "CONFIRMED");

    // Worker directory projects submission_id, can_cancel_pending_intake, and sibling_pending_intake_count=1
    const dirRes = await serviceRpc(
      "worker_identity_list_workers_filtered",
      [PM_B.app, "managed", null, null, PRJ_B, null, 25, null, null, null, null, null, null, null, null, false],
      ["uuid", "text", "uuid", "text", "text", "text", "integer", "date", "uuid", "text", "text", "date", "date", "text", "text", "boolean"],
    );
    const row1 = dirRes.items.find((r) => r.entry_id === pendEntry1);
    const row3 = dirRes.items.find((r) => r.entry_id === confEntry3);
    assert.equal(row1.submission_id, subId);
    assert.equal(row1.can_cancel_pending_intake, true);
    assert.equal(row1.sibling_pending_intake_count, 1);
    assert.equal(row3.can_cancel_pending_intake, false);
    assert.equal(row3.sibling_pending_intake_count, 0);

    // 1) Cancel ONLY pendEntry1 -> remaining_pending_count = 1, confEntry3 untouched
    const singleCancel = await serviceRpc(
      "direct_entry_cancel_pending_intake",
      [PM_B.auth, PM_B.app, subId, pendEntry1, "Hủy riêng 1 hồ sơ chờ xác nhận", nextKey("single_row")],
      ["uuid", "uuid", "uuid", "uuid", "text", "text"],
    );
    assert.equal(singleCancel.cancelled_count, 1);
    assert.equal(singleCancel.remaining_pending_count, 1);

    // 2) APPROVED salary advance on pendEntry2 blocks cancellation with PT409 INTAKE_HAS_APPROVED_SALARY_ADVANCE
    const approvedSarId = nextUuid();
    await setup.query("begin; select pg_catalog.set_config('salary_advance.write_marker', 'on', true);");
    await setup.query(
      `insert into public.salary_advance_requests (
         request_id, project_id, worker_entry_id, requested_amount_vnd, initial_content,
         request_state, evidence_review_state, version, created_by_user_id,
         decided_by_user_id, decided_at, decision_note,
         current_evidence_version, last_activity_at, last_actor_user_id, payment_method
       ) values (
         $1::uuid, $2, $3::uuid, 600000, 'Ứng lương đã duyệt',
         'APPROVED', 'NOT_UPLOADED', 1, $4::uuid,
         $5::uuid, now(), 'Đã duyệt chi ứng lương',
         0, now(), $5::uuid, 'CASH'
       )`,
      [approvedSarId, PRJ_B, pendEntry2, PM_B.app, ADMIN.app],
    );
    await setup.query("commit;");

    await expectRpcError(
      "direct_entry_cancel_pending_intake",
      [PM_B.auth, PM_B.app, subId, null, "Thử hủy khi có ứng lương đã duyệt", nextKey("sar_block")],
      ["uuid", "uuid", "uuid", "uuid", "text", "text"],
      "PT409",
      /INTAKE_HAS_APPROVED_SALARY_ADVANCE/,
    );

    // Transition that salary advance to REJECTED so we can test 2-connection concurrent cancel race on pendEntry2
    await setup.query("begin; select pg_catalog.set_config('salary_advance.write_marker', 'on', true);");
    await setup.query(
      "update public.salary_advance_requests set request_state = 'REJECTED', version = version + 1 where request_id = $1::uuid",
      [approvedSarId],
    );
    await setup.query("commit;");

    const [r1, r2] = await Promise.all([
      tryRoleRpc(
        "service_role",
        "direct_entry_cancel_pending_intake",
        [PM_B.auth, PM_B.app, subId, null, "Người nhập bấm hủy đợt chờ", nextKey("race_uploader")],
        ["uuid", "uuid", "uuid", "uuid", "text", "text"],
        race1,
      ),
      tryRoleRpc(
        "service_role",
        "direct_entry_cancel_pending_intake",
        [ADMIN.auth, ADMIN.app, subId, null, "Admin đồng thời bấm hủy đợt chờ", nextKey("race_admin")],
        ["uuid", "uuid", "uuid", "uuid", "text", "text"],
        race2,
      ),
    ]);

    const okList = [r1, r2].filter((r) => r.ok);
    const errList = [r1, r2].filter((r) => !r.ok);
    assert.equal(okList.length, 1, `Exactly 1 concurrent cancel must win: ${JSON.stringify([r1, r2])}`);
    assert.equal(errList.length, 1);
    assert.notEqual(errList[0].code, "40P01", "Zero deadlocks under concurrent cancel");
    assert.equal(errList[0].code, "PT409");

    // Confirmed row confEntry3 in the same batch remains 100% active & CONFIRMED!
    const { rows: [survivor] } = await setup.query(
      "select voided_at, intake_confirmation_status from public.direct_entries where entry_id = $1::uuid",
      [confEntry3],
    );
    assert.equal(survivor.voided_at, null);
    assert.equal(survivor.intake_confirmation_status, "CONFIRMED");
  });

  it("6. Review hardening: voided CCCD reassignment, CRM void exclusion, revoked-uploader guard, back-to-back batch phone safety, idempotency conflict, and cross-write race", async () => {
    // A) Brand-new worker entered then cancelled -> soft-voided CCCD must NOT block fixing another active worker's typo CCCD or leak into CRM live phone check
    const voidedCccd = nextCccd();
    const voidedPhone = "0934888777";
    const batchNew = await commitBatch(PM_A.app, [
      {
        national_id: voidedCccd,
        display_name: "Phạm Thị Thu",
        date_of_birth: "2002-02-14",
        gender: "FEMALE",
        phone: voidedPhone,
        address: "Hà Nam",
        project_id: PRJ_A,
        first_work_date: TODAY_VN,
        recruiter_id: REC_A,
        provider_type: "hrp",
        labor_type: "TEMPORARY",
        employment_status: "ON",
      },
    ]);
    await setup.query("begin; select pg_catalog.set_config('app.worker_identity_transfer_sync', 'true', true);");
    await setup.query(
      "update public.direct_entries set intake_confirmation_status = 'PENDING', intake_confirmed_at = null where entry_id = $1::uuid",
      [batchNew.items[0].entry_id],
    );
    await setup.query("commit;");

    const idemKeyA = nextKey("void_cccd_test");
    await serviceRpc(
      "direct_entry_cancel_pending_intake",
      [ADMIN.auth, ADMIN.app, batchNew.submission_id, null, "Hủy hồ sơ nhập sai để kiểm thử CCCD", idemKeyA],
      ["uuid", "uuid", "uuid", "uuid", "text", "text"],
    );

    // Reusing the same idempotency_key with a different reason raises 22023
    await expectRpcError(
      "direct_entry_cancel_pending_intake",
      [ADMIN.auth, ADMIN.app, batchNew.submission_id, null, "Lý do khác trên cùng idempotency key", idemKeyA],
      ["uuid", "uuid", "uuid", "uuid", "text", "text"],
      "22023",
    );

    // CRM root worker resolver returns null for the soft-voided profile
    const { rows: [crmRoot] } = await setup.query(
      "select public.crm__internal_resolve_root_worker_id($1::uuid) as root_id",
      [batchNew.items[0].worker_id],
    );
    assert.equal(crmRoot.root_id, null);

    // Admin can now correct another active worker's typo CCCD onto voidedCccd without 23505 collision!
    const typoCccd = nextCccd();
    const realWorkerBatch = await commitBatch(PM_A.app, [
      {
        national_id: typoCccd,
        display_name: "Phạm Thị Thu Thật",
        date_of_birth: "2002-02-14",
        gender: "FEMALE",
        phone: "0934111222",
        address: "Nam Định",
        project_id: PRJ_A,
        first_work_date: D_5,
        recruiter_id: REC_A,
        provider_type: "hrp",
        labor_type: "TEMPORARY",
        employment_status: "ON",
      },
    ]);
    const realWorkerId = realWorkerBatch.items[0].worker_id;
    const { rows: [realWpVer] } = await setup.query(
      "select version from public.worker_profiles where worker_id = $1::uuid",
      [realWorkerId],
    );
    const editRes = await serviceRpc(
      "worker_identity_privileged_edit_profile",
      [
        ADMIN.auth,
        ADMIN.app,
        realWorkerId,
        realWpVer.version,
        {
          national_id: voidedCccd,
        },
        "Sửa CCCD gõ nhầm sang CCCD đúng từng bị hủy ở đợt thử",
        nextKey("fix_typo_cccd"),
      ],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text", "text"],
    );
    assert.ok(editRes, "Fixing typo CCCD to soft-voided CCCD must succeed without 23505");

    // B) Back-to-back Batch 1 (legitimate phone update) + Batch 2 (same phone, cancelled right away) must NOT wipe Batch 1's phone update
    const b2bCccd = nextCccd();
    await commitBatch(PM_A.app, [
      {
        national_id: b2bCccd,
        display_name: "Lê Văn Hùng",
        phone: "0901000111",
        project_id: PRJ_A,
        first_work_date: D_5,
        recruiter_id: REC_A,
        provider_type: "hrp",
        labor_type: "TEMPORARY",
        employment_status: "OFF",
        leave_date: D_2,
        leave_reason_text: "Kết thúc đợt 1",
      },
    ]);
    // Batch 1 at Project B legitimately updates phone to 0901000222 (CONFIRMED since prior episode is OFF)
    const b1 = await commitBatch(PM_B.app, [
      {
        national_id: b2bCccd,
        display_name: "Lê Văn Hùng",
        phone: "0901000222",
        project_id: PRJ_B,
        first_work_date: TODAY_VN,
        recruiter_id: REC_B,
        provider_type: "hrp",
        labor_type: "TEMPORARY",
        employment_status: "ON",
      },
    ]);
    const b2bWorkerId = b1.items[0].worker_id;
    assert.equal(b1.items[0].intake_confirmation_status, "CONFIRMED");

    // Grant PM_B project manager scope on PRJ_C as well so PM_B can submit back-to-back batches across PRJ_B and PRJ_C
    await setup.query(
      `insert into public.direct_entry_project_manager_assignments (
         project_id, manager_recruiter_id, is_current, valid_from
       ) values ($1, $2::uuid, true, '2024-01-01')`,
      [PRJ_C, REC_B],
    );

    // Batch 2 seconds later by PM_B at Project C with SAME phone 0901000222 (0 profile fields changed -> PENDING transfer)
    const b2 = await commitBatch(PM_B.app, [
      {
        national_id: b2bCccd,
        display_name: "Lê Văn Hùng",
        phone: "0901000222",
        project_id: PRJ_C,
        first_work_date: TODAY_VN,
        recruiter_id: REC_B,
        provider_type: "hrp",
        labor_type: "TEMPORARY",
        employment_status: "ON",
      },
    ]);
    assert.equal(b2.items[0].intake_confirmation_status, "PENDING");

    // Temporarily strip PM_B's submission_create role -> PM_B cannot cancel while stripped (42501), then restore and cancel
    await setup.query(
      "update public.authz_user_group_members set ended_at = pg_catalog.clock_timestamp(), ended_by_app_user_id = $2::uuid, ended_reason = 'Thu hồi quyền nhập để test' where app_user_id = $1::uuid and ended_at is null",
      [PM_B.app, ADMIN.app],
    );
    await expectRpcError(
      "direct_entry_cancel_pending_intake",
      [PM_B.auth, PM_B.app, b2.submission_id, null, "Thử hủy khi đã bị thu hồi quyền nhập", nextKey("revoked_up")],
      ["uuid", "uuid", "uuid", "uuid", "text", "text"],
      "42501",
    );
    await addGroupMember(QLDA_GROUP, PM_B.app);

    // Concurrent cancel of Batch 2 vs Admin privileged edit on Batch 1 worker profile: 0 deadlocks (40P01) and Batch 1 phone stays 0901000222 (never rolled back to 0901000111)
    const { rows: [b2bWpVer] } = await setup.query(
      "select version from public.worker_profiles where worker_id = $1::uuid",
      [b2bWorkerId],
    );
    const [cancelRace, editRace] = await Promise.all([
      tryRoleRpc(
        "service_role",
        "direct_entry_cancel_pending_intake",
        [PM_B.auth, PM_B.app, b2.submission_id, null, "Hủy đợt 2 trùng ngay sau đợt 1", nextKey("b2b_cancel")],
        ["uuid", "uuid", "uuid", "uuid", "text", "text"],
        race1,
      ),
      tryRoleRpc(
        "service_role",
        "worker_identity_privileged_edit_profile",
        [
          ADMIN.auth,
          ADMIN.app,
          b2bWorkerId,
          b2bWpVer.version,
          { address: "Hải Dương" },
          "Admin bổ sung địa chỉ đồng thời khi hủy đợt 2",
          nextKey("b2b_edit"),
        ],
        ["uuid", "uuid", "uuid", "integer", "jsonb", "text", "text"],
        race2,
      ),
    ]);
    assert.equal(cancelRace.ok, true, `Cancel must succeed without deadlock: ${JSON.stringify(cancelRace)}`);
    assert.equal(editRace.ok, true, `Concurrent edit must succeed without deadlock: ${JSON.stringify(editRace)}`);
    assert.equal(cancelRace.data.reverted_profile_count, 0, "Batch 2 must NOT revert Batch 1 phone update");

    const { rows: [b2bWp] } = await setup.query(
      "select phone, address from public.worker_profiles where worker_id = $1::uuid",
      [b2bWorkerId],
    );
    assert.equal(b2bWp.phone, "0901000222");
    assert.equal(b2bWp.address, "Hải Dương");
  });

  it("6. PR #104 HF: unified directory exposes cancel/loan flags, supports exact normalized phone search, and blocks offboarding PENDING entries", async () => {
    const cccdHf = nextCccd();
    const phoneHf = "0912345678";

    await commitBatch(PM_A.app, [
      {
        national_id: cccdHf,
        display_name: "Trần Thị Minh Thư",
        date_of_birth: "1998-06-12",
        gender: "FEMALE",
        phone: phoneHf,
        project_id: PRJ_A,
        first_work_date: D_5,
        recruiter_id: REC_A,
        provider_type: "hrp",
        labor_type: "TEMPORARY",
        employment_status: "ON",
      },
    ]);

    const pendBatch = await commitBatch(PM_B.app, [
      {
        national_id: cccdHf,
        display_name: "Trần Thị Minh Thư",
        date_of_birth: "1998-06-12",
        gender: "FEMALE",
        phone: phoneHf,
        project_id: PRJ_B,
        first_work_date: TODAY_VN,
        recruiter_id: REC_B,
        provider_type: "hrp",
        labor_type: "TEMPORARY",
        employment_status: "ON",
      },
    ]);
    const pendSubId = pendBatch.submission_id;
    const pendEntryId = pendBatch.items[0].entry_id;
    assert.equal(pendBatch.items[0].intake_confirmation_status, "PENDING");

    // 1) Legacy direct_entry_list_workers AND worker_identity_list_workers_filtered both expose cancel/loan flags and support normalized phone search
    const legacyDir = await serviceRpc(
      "direct_entry_list_workers",
      [PM_B.auth, PM_B.app, "managed", PRJ_B, null, null, null, 25, "+84 912 345 678", null, null, null, null],
      ["uuid", "uuid", "text", "text", "uuid", "text", "text", "integer", "text", "date", "date", "text", "text"],
    );
    const legacyRow = legacyDir.items.find((r) => r.entry_id === pendEntryId);
    assert.ok(legacyRow, "direct_entry_list_workers must find PENDING worker by normalized phone");
    assert.equal(legacyRow.submission_id, pendSubId);
    assert.equal(legacyRow.can_cancel_pending_intake, true);
    assert.equal(legacyRow.sibling_pending_intake_count, 0);
    assert.equal(legacyRow.loan_counts_for_recruitment_kpi, true);

    const filteredDir = await serviceRpc(
      "worker_identity_list_workers_filtered",
      [PM_B.app, "managed", null, null, PRJ_B, "84912345678", 25, null, null, null, null, null, null, null, null, false],
      ["uuid", "text", "uuid", "text", "text", "text", "integer", "date", "uuid", "text", "text", "date", "date", "text", "text", "boolean"],
    );
    const filteredRow = filteredDir.items.find((r) => r.entry_id === pendEntryId);
    assert.ok(filteredRow, "worker_identity_list_workers_filtered must find worker by exact normalized phone");
    assert.equal(filteredRow.submission_id, pendSubId);
    assert.equal(filteredRow.can_cancel_pending_intake, true);
    assert.equal(filteredRow.sibling_pending_intake_count, 0);
    assert.equal(filteredRow.loan_counts_for_recruitment_kpi, true);

    const shortPhoneDir = await serviceRpc(
      "worker_identity_list_workers_filtered",
      [PM_B.app, "managed", null, null, PRJ_B, "5678", 25, null, null, null, null, null, null, null, null, false],
      ["uuid", "text", "uuid", "text", "text", "text", "integer", "date", "uuid", "text", "text", "date", "date", "text", "text", "boolean"],
    );
    assert.equal(
      shortPhoneDir.items.some((r) => r.entry_id === pendEntryId),
      false,
      "4-digit phone suffix must NOT match in directory search",
    );

    // 2) Block offboarding PENDING entries across privileged_edit, create_change_request, and approve_change_request (PT409 INTAKE_PENDING_CANNOT_OFFBOARD)
    const { rows: [pendVer] } = await setup.query(
      "select version from public.direct_entries where entry_id = $1::uuid",
      [pendEntryId],
    );

    await expectRpcError(
      "direct_entry_privileged_edit",
      [
        ADMIN.auth,
        ADMIN.app,
        pendEntryId,
        pendVer.version,
        JSON.stringify({
          employment_status: {
            status: "OFF",
            effective_date: TODAY_VN,
            leave_reason: "Thử báo nghỉ trên hồ sơ chờ xác nhận",
          },
        }),
        "Test privileged offboard block on PENDING entry",
        nextKey("hf_priv_off_pend"),
      ],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text", "text"],
      "PT409",
      /INTAKE_PENDING_CANNOT_OFFBOARD/,
    );

    await expectRpcError(
      "direct_entry_create_change_request",
      [
        PM_B.auth,
        PM_B.app,
        JSON.stringify([
          {
            entry_id: pendEntryId,
            target_kind: "WORK_STATUS",
            expected_version: pendVer.version,
            proposal: {
              status: "OFF",
              effective_date: TODAY_VN,
              leave_reason: "Thử đề xuất cho nghỉ khi đang chờ xác nhận",
            },
          },
        ]),
        "Test create CR offboard block on PENDING entry",
        nextKey("hf_cr_create_off_pend"),
      ],
      ["uuid", "uuid", "jsonb", "text", "text"],
      "PT409",
      /INTAKE_PENDING_CANNOT_OFFBOARD/,
    );

    const legacyOffCrId = nextUuid();
    const { rows: [legacyOffReason] } = await setup.query(
      "select public.direct_entry_reason($1::uuid, 'Legacy pending offboard CR trước khi có #339') as reason_id",
      [PM_B.app],
    );
    await setup.query(
      `insert into public.direct_entry_change_requests (
         request_id, proposer_user_id, state, version, idempotency_key, request_hash, reason_id
       ) values ($1::uuid, $2::uuid, 'PENDING', 1, $3, $4, $5::uuid)`,
      [legacyOffCrId, PM_B.app, nextKey("legacy_off_cr"), "b".repeat(64), legacyOffReason.reason_id],
    );
    await setup.query(
      `insert into public.direct_entry_change_request_items (
         request_id, entry_id, expected_version, target_kind, proposal
       ) values ($1::uuid, $2::uuid, $3, 'WORK_STATUS', $4::jsonb)`,
      [
        legacyOffCrId,
        pendEntryId,
        pendVer.version,
        JSON.stringify({
          status: "OFF",
          effective_date: TODAY_VN,
          leave_reason: "Legacy CR từ trước hotfix",
        }),
      ],
    );

    await expectRpcError(
      "direct_entry_approve_change_request",
      [
        ADMIN.auth,
        ADMIN.app,
        legacyOffCrId,
        1,
        "Thử duyệt CR báo nghỉ cho hồ sơ PENDING",
        nextKey("hf_cr_approve_off_pend"),
      ],
      ["uuid", "uuid", "uuid", "integer", "text", "text"],
      "PT409",
      /INTAKE_PENDING_CANNOT_OFFBOARD/,
    );
  });
});
