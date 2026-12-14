/**
 * PR #107 — Mobile & Satellite Backward Compatibility Fixes (Migration #343, PG18).
 *
 * Verifies against an isolated real PostgreSQL 18 cluster with all 343 migrations applied:
 *   1. Migration #343 hygiene (strict LF 0 CR bytes, 0 '@' outside comments, 0 savepoints,
 *      exact 343 migrations) + S0-T1-C RPC ACL postconditions (`service_role` ONLY on callable
 *      RPCs, 0 EXECUTE grants on internal functions, BYPASSRLS owner alignment).
 *   2. [P1 #048] `public.direct_entry_read_projection`:
 *      - Emits `allowed_actions: { direct_edit: boolean }` matching `direct_entry_resolve_direct_edit_authority`.
 *      - Regular recruiter (`direct_edit: false`) vs Team Leader / QLDA / Admin / `entry_privileged_edit@OWN`
 *        (`direct_edit: true`), plus fail-closed `42501` for out-of-scope actors.
 *   3. [P1 #049] `public.direct_entry_assert_document_download_access` & `public.direct_entry_document_direct_context`:
 *      - Assigned QLDA, Team Leader, and entry creator holding `document_view` can download `CCCD_FRONT`,
 *        `CCCD_BACK`, and `EMPLOYMENT_CONTRACT` on `SUBMITTED` entries.
 *      - QLDA on a subsequent episode (`PRJ_B`) can download inherited worker `CCCD_FRONT` / `CCCD_BACK`
 *        from a prior episode (`PRJ_A`), while `EMPLOYMENT_CONTRACT` from `PRJ_A` is NOT inherited (`42501`).
 *      - Fail-closed `42501` for out-of-scope QLDA, readers lacking `document_view`, dual-role
 *        `change_review@ALL` + `document_view@OWN` on another user's entry, and `WORKER_PORTRAIT` download.
 *   4. [P1 #050] `public.direct_entry_assert_document_upload_access`:
 *      - Evaluates direct-edit authority (`team_leader` / `project_manager` / `privileged_*`) BEFORE the
 *        self-created `SUBMITTED` `'own'` shortcut so Team Leaders (including dual-grant `TEAM_LEADER` +
 *        `entry_privileged_edit@OWN`) receive `'team'` scope and can upload supplemental documents with
 *        `p_reason` on self-created `SUBMITTED` entries.
 *      - Regular recruiters without direct-edit authority still receive `'own'` scope and remain fail-closed
 *        (`42501`) when attempting supplemental uploads with `p_reason` on `SUBMITTED` entries.
 *   5. [P1 #134] `public.worker_attendance_list_history`:
 *      - Formats `recorded_at` and non-null `checkout_at` as 3-digit millisecond UTC ISO
 *        (`YYYY-MM-DDTHH:MM:SS.sssZ`, `.MS"Z"`), keeps `checkout_at: null` on open shifts, preserves exact
 *        item keys and microsecond sort order.
 *   6. [P1 #065] `public.worker_identity_update_profile_intake`:
 *      - When caller lacks full-phone view permission (`NOT v_can_view_full_phone`) and profile has
 *        `phone IS NOT NULL`, echoing masked `'*'` strings, `null`/empty strings, or 3–4 digit / stripped-`*`
 *        stubs preserves the real DB phone untouched without leaking unmasked phone in the returned summary.
 *      - Valid new full phones (`>= 8` digits, no `'*'`) update cleanly; non-masked invalid garbage
 *        (`"abc12345"`, unrelated short digits) and `'*'` on `phone IS NULL` or in-scope callers fail closed
 *        (`22023 WORKER_PHONE_INVALID`).
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { Client } from "pg";

import {
  buildS0T1CAppliedFlags,
  runMigrationApply,
  S0_T1_C_MIGRATION_NAME,
  verifyS0T1CSecurityPostconditions,
} from "./lib/migration-validation.mjs";

const ROOT = process.cwd();
const MIGRATION_DIR = path.join(ROOT, "supabase", "migrations");
const MIGRATION_343_NAME = "20261213120000_mobile_satellite_compat_fixes.sql";

const PRJ_A = "prj_mob_compat_a";
const PRJ_B = "prj_mob_compat_b";
const PRJ_C = "prj_mob_compat_c";
const TEAM_MAIN = "98cd0000-0000-4000-8000-000000000001";
const TEAM_OTHER = "98cd0000-0000-4000-8000-000000000002";

let seq = 1;
let cccdSeq = 1;
function nextUuid() {
  return `98ce0000-0000-4000-8000-${String(seq++).padStart(12, "0")}`;
}
function nextKey(prefix) {
  return `mcompat_${prefix}_${seq++}`;
}
function nextCccd() {
  return `036095${String(cccdSeq++).padStart(6, "0")}`;
}
function sha256(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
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

async function connect(port, appName = "mobile_satellite_compat") {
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

describe("PR #107 Mobile & Satellite Backward Compatibility Fixes (#343, PG18)", () => {
  const clients = [];
  let tmpDir = "";
  let pgData = "";
  let pgLog = "";
  let pgCtl = null;
  let port = 0;
  let started = false;
  let setup = null;

  let TODAY_VN = "";
  let D_5 = "";
  let D_2 = "";

  let ADMIN = null;
  let PM_A = null;
  let PM_B = null;
  let PM_C = null;
  let PM_NO_DOC_VIEW = null;
  let TL_A = null;
  let REC_REG = null;
  let REC_OTHER = null;

  let REC_ID_PM_A = null;
  let REC_ID_TL_A = null;
  let REC_ID_REG = null;
  let REC_ID_OTHER = null;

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
    assert.equal(
      res.code,
      expectedCode,
      `Expected SQLSTATE ${expectedCode} on ${fnName}, got ${res.code}: ${res.message}`,
    );
    if (expectedPattern) {
      assert.match(res.message, expectedPattern);
    }
    return res;
  }

  async function expectQueryError(sql, params, expectedCode, expectedPattern) {
    let caught = null;
    try {
      await setup.query(sql, params);
    } catch (err) {
      caught = err;
    }
    assert.ok(caught, `Expected query to fail with ${expectedCode}`);
    assert.equal(caught.code, expectedCode, `Expected ${expectedCode}, got ${caught.code}: ${caught.message}`);
    if (expectedPattern) {
      assert.match(caught.message, expectedPattern);
    }
    return caught;
  }

  async function seedPerson({ slug, fullName, deptId }) {
    const auth = nextUuid();
    const app = nextUuid();
    const personId = nextUuid();
    const empCode = `HRP8${String(seq).padStart(3, "0")}`;
    await setup.query("insert into auth.users (id, email) values ($1::uuid, $2)", [
      auth,
      `${slug}@hrpartner.local`,
    ]);
    await setup.query(
      `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
       values ($1::uuid, $2::uuid, $3, true, true, 1)`,
      [app, auth, slug],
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
       values ($1::uuid, $2, $3, 'PR107 mobile compat test group', $4::uuid, null, false, true, 1)`,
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

  async function seedRecruiter({ name, appUserId, teamId = TEAM_MAIN, projectIds = [] }) {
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
      [recId, teamId],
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

  let empCodeSeq = 900101;
  async function createSubmittedRecruiterEntry(
    actor,
    { projectId = PRJ_A, recruiterId, displayName, cccd = nextCccd(), firstWorkDate = D_5 },
  ) {
    const row = {
      project_id: projectId,
      first_work_date: firstWorkDate,
      employee_code: `hrp-2026-${empCodeSeq++}`,
      recruiter_id: recruiterId,
      labor_type: "TEMPORARY",
      display_name: displayName,
      worker_details: {
        gender: { state: "provided", value: "MALE" },
        date_of_birth: { state: "provided", value: "1998-04-15" },
        national_id: { state: "provided", value: cccd },
        national_id_issued_at: { state: "omitted" },
        national_id_issued_place: { state: "omitted" },
        address: { state: "provided", value: "Bắc Ninh" },
        phone: { state: "provided", value: "0912345678" },
      },
      general_note: { state: "omitted" },
      payment: null,
      employment: null,
    };
    const created = await serviceRpc(
      "direct_entry_create_full_profile_batch",
      [actor.auth, actor.app, "worker-profile/1.0", JSON.stringify([row]), nextUuid()],
      ["uuid", "uuid", "text", "jsonb", "text"],
    );
    await serviceRpc(
      "direct_entry_transition_submission",
      [actor.auth, actor.app, created.submission_id, 1, "SUBMITTED", nextUuid()],
      ["uuid", "uuid", "uuid", "integer", "text", "text"],
    );
    return { entryId: created.entry_ids[0], submissionId: created.submission_id, cccd };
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

  async function seedReadyDocument(actor, entryId, documentType, mimeType = "image/jpeg") {
    const {
      rows: [entryRow],
    } = await setup.query(
      "select version from public.direct_entries where entry_id = $1::uuid",
      [entryId],
    );
    const reserved = await serviceRpc(
      "direct_entry_reserve_document_direct_upload",
      [
        actor.auth,
        actor.app,
        entryId,
        Number(entryRow.version),
        documentType,
        nextKey(`res_${documentType}`),
        1024,
        mimeType,
        null,
      ],
      ["uuid", "uuid", "uuid", "integer", "text", "text", "bigint", "text", "text"],
    );
    const finalized = await serviceRpc(
      "direct_entry_finalize_document_direct_upload",
      [
        actor.auth,
        actor.app,
        entryId,
        reserved.document_id,
        Number(reserved.entry_version),
        nextKey(`fin_${documentType}`),
        "validated",
        sha256(`doc:${entryId}:${documentType}:${reserved.document_id}`),
        1024,
        mimeType,
      ],
      ["uuid", "uuid", "uuid", "uuid", "integer", "text", "text", "text", "bigint", "text"],
    );
    return finalized.document_id;
  }

  before(async () => {
    const initdb = binary("initdb");
    pgCtl = binary("pg_ctl");
    assert.ok(initdb && pgCtl, "PostgreSQL 18 initdb and pg_ctl are required");

    tmpDir = await mkdtemp(path.join(os.tmpdir(), "mobile-satellite-compat-pg18-"));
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

    setup = await connect(port, "mcompat-setup");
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
      loadConfig: async () => ({ databaseUrl, projectRef: "pg18mcompat", usesPooler: false }),
      createClient: (url) => new Client({ connectionString: url }),
      log: () => {},
    });
    assert.ok(applyRes.totalCount >= 343, `Expected >= 343 migrations, got ${applyRes.totalCount}`);
    assert.equal(applyRes.appliedCount, applyRes.totalCount);

    const {
      rows: [dates],
    } = await setup.query(`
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

    const {
      rows: [sysGrp],
    } = await setup.query(
      "select group_id from public.authz_user_groups where code = 'SYSTEM_ADMIN'",
    );

    await setup.query(
      `insert into public.teams (team_id, code, display_name, active)
       values ($1::uuid, 'TEAM_MCOMPAT_1', 'Team Mobile Compat 1', true),
              ($2::uuid, 'TEAM_MCOMPAT_2', 'Team Mobile Compat 2', true)`,
      [TEAM_MAIN, TEAM_OTHER],
    );

    for (const [pid, pname] of [
      [PRJ_A, "Dự Án Compat Alpha"],
      [PRJ_B, "Dự Án Compat Beta"],
      [PRJ_C, "Dự Án Compat Gamma"],
    ]) {
      await setup.query(
        `insert into public.direct_entry_projects (project_id, display_name, active, version)
         values ($1, $2, true, 1)`,
        [pid, pname],
      );
    }

    ADMIN = await seedPerson({
      slug: "luanpt.compat",
      fullName: "Phạm Thành Luân",
      deptId: deptByKey.MANAGEMENT_BOD,
    });
    await setup.query(
      `insert into public.authz_user_group_members (
         group_id, app_user_id, source_kind, reason, is_protected, protected_reason
       ) values ($1::uuid, $2::uuid, 'ADMIN_ASSIGNMENT', 'Seed Owner', true, 'PROTECTED_OWNER_ADMIN')`,
      [sysGrp.group_id, ADMIN.app],
    );

    for (const pid of [PRJ_A, PRJ_B, PRJ_C]) {
      for (const tid of [TEAM_MAIN, TEAM_OTHER]) {
        await setup.query(
          `insert into public.direct_entry_project_team_scopes (
             project_id, team_id, is_current, valid_from, version, granted_by_user_id
           ) values ($1, $2::uuid, true, '2024-01-01', 1, $3::uuid)`,
          [pid, tid, ADMIN.app],
        );
      }
    }

    const stdRecruiterGroup = await seedGroup(
      "MCOMPAT_RECRUITER_GRP",
      "Tuyển Dụng Mobile Compat",
      deptByKey.RECRUITMENT,
      [
        "entry_create",
        "entry_own",
        "submission_create",
        "change_request_create",
        "document_upload",
        "document_view",
      ],
    );

    const noDocViewGroup = await seedGroup(
      "MCOMPAT_NO_DOC_VIEW_GRP",
      "QLDA Không Có Quyền Xem Tài Liệu",
      deptByKey.RECRUITMENT,
      ["entry_create", "entry_own", "submission_create"],
    );

    PM_A = await seedPerson({
      slug: "vietnt.compat",
      fullName: "Nguyễn Thế Việt",
      deptId: deptByKey.RECRUITMENT,
    });
    await addGroupMember(stdRecruiterGroup, PM_A.app);
    REC_ID_PM_A = await seedRecruiter({
      name: "Nguyễn Thế Việt",
      appUserId: PM_A.app,
      projectIds: [PRJ_A],
    });

    PM_B = await seedPerson({
      slug: "lanht.compat",
      fullName: "Hoàng Thị Lan",
      deptId: deptByKey.RECRUITMENT,
    });
    await addGroupMember(stdRecruiterGroup, PM_B.app);
    await seedRecruiter({
      name: "Hoàng Thị Lan",
      appUserId: PM_B.app,
      projectIds: [PRJ_B],
    });

    PM_C = await seedPerson({
      slug: "minhnv.compat",
      fullName: "Nguyễn Văn Minh",
      deptId: deptByKey.RECRUITMENT,
    });
    await addGroupMember(stdRecruiterGroup, PM_C.app);
    await seedRecruiter({
      name: "Nguyễn Văn Minh",
      appUserId: PM_C.app,
      projectIds: [PRJ_C],
    });

    PM_NO_DOC_VIEW = await seedPerson({
      slug: "nodoc.qlda",
      fullName: "Trần Không Xem Tài Liệu",
      deptId: deptByKey.RECRUITMENT,
    });
    await addGroupMember(noDocViewGroup, PM_NO_DOC_VIEW.app);
    await seedRecruiter({
      name: "Trần Không Xem Tài Liệu",
      appUserId: PM_NO_DOC_VIEW.app,
    });
    // Seed raw PM assignment without contextual role / direct_entry_app_user_recruiter_links PM contextual grant
    //Wait: contextual PROJECT_MANAGER role automatically grants document_view@CONTEXT_PROJECT!
    // So to test an entry reader in valid read scope WITHOUT document_view, use an entry creator in noDocViewGroup!

    TL_A = await seedPerson({
      slug: "truongnhom.compat",
      fullName: "Lê Trưởng Nhóm",
      deptId: deptByKey.RECRUITMENT,
    });
    await addGroupMember(stdRecruiterGroup, TL_A.app);
    REC_ID_TL_A = await seedRecruiter({
      name: "Lê Trưởng Nhóm",
      appUserId: TL_A.app,
      teamId: TEAM_MAIN,
    });
    const {
      rows: [teamRow],
    } = await setup.query("select version from public.teams where team_id = $1::uuid", [TEAM_MAIN]);
    await serviceRpc(
      "direct_entry_designate_team_leader",
      [
        ADMIN.auth,
        ADMIN.app,
        TEAM_MAIN,
        TL_A.app,
        null,
        Number(teamRow.version),
        "Assign TL_A for PR107 mobile compat suite",
        nextKey("designate_tl_a"),
      ],
      ["uuid", "uuid", "uuid", "uuid", "date", "integer", "text", "text"],
    );

    REC_REG = await seedPerson({
      slug: "tuyendung.reg",
      fullName: "Đỗ Tuyển Dụng Viên",
      deptId: deptByKey.RECRUITMENT,
    });
    await addGroupMember(stdRecruiterGroup, REC_REG.app);
    REC_ID_REG = await seedRecruiter({
      name: "Đỗ Tuyển Dụng Viên",
      appUserId: REC_REG.app,
      teamId: TEAM_MAIN,
    });

    REC_OTHER = await seedPerson({
      slug: "tuyendung.other",
      fullName: "Vũ Nhóm Khác",
      deptId: deptByKey.RECRUITMENT,
    });
    await addGroupMember(stdRecruiterGroup, REC_OTHER.app);
    REC_ID_OTHER = await seedRecruiter({
      name: "Vũ Nhóm Khác",
      appUserId: REC_OTHER.app,
      teamId: TEAM_OTHER,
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

  it("1. Migration #343 hygiene (strict LF 0 CR bytes, >=343 migrations) and S0-T1-C RPC ACL postconditions", async () => {
    const allMigrations = (await readdir(MIGRATION_DIR)).filter((f) => f.endsWith(".sql")).sort();
    assert.ok(allMigrations.length >= 343, "Total SQL migrations must include at least 343 migrations");
    assert.ok(allMigrations.includes(MIGRATION_343_NAME), `Missing migration ${MIGRATION_343_NAME}`);

    const rawBytes = await readFile(path.join(MIGRATION_DIR, MIGRATION_343_NAME));
    assert.equal(rawBytes.includes(0x0d), false, "Migration #343 must contain zero CR (0x0d) bytes");

    const sqlText = rawBytes.toString("utf8");
    assert.equal(
      sqlText.replace(/--[^\n]*/g, "").includes("@"),
      false,
      "Migration #343 must contain zero '@' outside comments",
    );
    assert.equal(/\bsavepoint\b/i.test(sqlText), false);
    assert.equal(/\balter\s+default\s+privileges\b/i.test(sqlText), false);
    assert.equal(/\bdrop\b[\s\S]{0,80}\bcascade\b/i.test(sqlText), false);

    const s0Sql = await readFile(path.join(MIGRATION_DIR, S0_T1_C_MIGRATION_NAME), "utf8");
    const { rows: appliedRows } = await setup.query("select version from public.schema_migrations");
    const flags = buildS0T1CAppliedFlags(new Set(appliedRows.map((r) => r.version)));

    const postcond = await verifyS0T1CSecurityPostconditions(setup, s0Sql, flags);
    assert.equal(postcond.ok, true, JSON.stringify(postcond));

    for (const sig of [
      "public.direct_entry_read_projection(uuid, uuid, uuid)",
      "public.direct_entry_document_direct_context(uuid, uuid, uuid, uuid, text)",
      "public.worker_attendance_list_history(uuid, uuid, uuid, integer)",
      "public.worker_identity_update_profile_intake(uuid, uuid, uuid, integer, jsonb, text)",
    ]) {
      const {
        rows: [acl],
      } = await setup.query(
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

    for (const internalSig of [
      "public.direct_entry_assert_document_download_access(uuid, uuid, uuid, uuid, uuid, uuid, date)",
      "public.direct_entry_assert_document_upload_access(uuid, uuid, uuid)",
    ]) {
      const {
        rows: [acl],
      } = await setup.query(
        `select pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
           from pg_catalog.pg_proc p
          where p.oid = $1::pg_catalog.regprocedure`,
        [internalSig],
      );
      assert.deepEqual(acl, {
        pub_exec: false,
        anon_exec: false,
        auth_exec: false,
        svc_exec: false,
      });
    }

    for (const untrustedRole of ["anon", "authenticated"]) {
      const denied = await tryRoleRpc(
        untrustedRole,
        "direct_entry_read_projection",
        [ADMIN.auth, ADMIN.app, nextUuid()],
        ["uuid", "uuid", "uuid"],
      );
      assert.equal(denied.ok, false);
      assert.equal(denied.code, "42501");
    }
  });

  it("2. [P1 #048] direct_entry_read_projection emits accurate allowed_actions.direct_edit across roles", async () => {
    const { entryId } = await createSubmittedRecruiterEntry(REC_REG, {
      projectId: PRJ_A,
      recruiterId: REC_ID_REG,
      displayName: "Nguyễn Công Nhân #048",
    });

    // Regular recruiter reading own SUBMITTED entry -> direct_edit: false (shows 'Đề xuất sửa' on iOS)
    const regProj = await serviceRpc(
      "direct_entry_read_projection",
      [REC_REG.auth, REC_REG.app, entryId],
      ["uuid", "uuid", "uuid"],
    );
    assert.deepEqual(regProj.allowed_actions, { direct_edit: false });

    // Linked recruiter reading an entry created by PM_A ('recruited' scope, no direct-edit authority) -> direct_edit: false
    const recruitedBatch = await commitBatch(PM_A.app, [
      {
        national_id: nextCccd(),
        display_name: "Trần Thuộc Tuyển Dụng #048",
        date_of_birth: "1999-09-09",
        gender: "FEMALE",
        phone: "0912345848",
        address: "Bắc Giang",
        project_id: PRJ_A,
        first_work_date: D_5,
        recruiter_id: REC_ID_REG,
        provider_type: "hrp",
        labor_type: "TEMPORARY",
        employment_status: "ON",
      },
    ]);
    const recruitedProj = await serviceRpc(
      "direct_entry_read_projection",
      [REC_REG.auth, REC_REG.app, recruitedBatch.items[0].entry_id],
      ["uuid", "uuid", "uuid"],
    );
    assert.equal(recruitedProj.scope_kind, "recruited");
    assert.deepEqual(recruitedProj.allowed_actions, { direct_edit: false });

    // Team Leader of TEAM_MAIN -> direct_edit: true
    const tlProj = await serviceRpc(
      "direct_entry_read_projection",
      [TL_A.auth, TL_A.app, entryId],
      ["uuid", "uuid", "uuid"],
    );
    assert.deepEqual(tlProj.allowed_actions, { direct_edit: true });

    // Assigned Project Manager (QLDA) of PRJ_A -> direct_edit: true
    const pmProj = await serviceRpc(
      "direct_entry_read_projection",
      [PM_A.auth, PM_A.app, entryId],
      ["uuid", "uuid", "uuid"],
    );
    assert.deepEqual(pmProj.allowed_actions, { direct_edit: true });

    // Full Admin -> direct_edit: true
    const adminProj = await serviceRpc(
      "direct_entry_read_projection",
      [ADMIN.auth, ADMIN.app, entryId],
      ["uuid", "uuid", "uuid"],
    );
    assert.deepEqual(adminProj.allowed_actions, { direct_edit: true });

    // Out-of-scope QLDA (PM_C on PRJ_C) -> fail-closed 42501
    await expectRpcError(
      "direct_entry_read_projection",
      [PM_C.auth, PM_C.app, entryId],
      ["uuid", "uuid", "uuid"],
      "42501",
    );
  });

  it("3. [P1 #049] QLDA & authorized entry readers holding document_view can download CCCD_FRONT/CCCD_BACK (including inherited CCCDs) while unauthorized actors fail closed", async () => {
    const cccd = nextCccd();
    const batchA = await commitBatch(PM_A.app, [
      {
        national_id: cccd,
        display_name: "Trần Hồ Sơ #049",
        date_of_birth: "1997-08-20",
        gender: "FEMALE",
        phone: "0912345049",
        address: "Hải Dương",
        project_id: PRJ_A,
        first_work_date: D_5,
        recruiter_id: REC_ID_REG,
        provider_type: "hrp",
        labor_type: "TEMPORARY",
        employment_status: "OFF",
        leave_date: D_2,
        leave_reason_text: "Kết thúc đợt 1",
      },
    ]);
    const entryA = batchA.items[0].entry_id;
    const workerId = batchA.items[0].worker_id;

    const frontDocId = await seedReadyDocument(ADMIN, entryA, "CCCD_FRONT", "image/jpeg");
    const backDocId = await seedReadyDocument(ADMIN, entryA, "CCCD_BACK", "image/jpeg");
    const contractDocId = await seedReadyDocument(ADMIN, entryA, "EMPLOYMENT_CONTRACT", "application/pdf");
    const portraitDocId = await seedReadyDocument(ADMIN, entryA, "WORKER_PORTRAIT", "image/jpeg");

    // Assigned QLDA (PM_A), Team Leader (TL_A), and linked recruiter (REC_REG) can all download CCCD_FRONT, CCCD_BACK, and EMPLOYMENT_CONTRACT
    for (const actor of [PM_A, TL_A, REC_REG, ADMIN]) {
      for (const [docId, expectedType] of [
        [frontDocId, "CCCD_FRONT"],
        [backDocId, "CCCD_BACK"],
        [contractDocId, "EMPLOYMENT_CONTRACT"],
      ]) {
        const ctx = await serviceRpc(
          "direct_entry_document_direct_context",
          [actor.auth, actor.app, entryA, docId, "download"],
          ["uuid", "uuid", "uuid", "uuid", "text"],
        );
        assert.equal(ctx.document_id, docId);
        assert.equal(ctx.document_type, expectedType);
        assert.equal(ctx.upload_status, "READY");
      }
    }

    // Episode B on PRJ_B created by ADMIN (so PM_B is non-creator QLDA of PRJ_B):
    // PM_B downloads inherited CCCD_FRONT & CCCD_BACK through entryB via project read scope
    const attachB = await serviceRpc(
      "worker_identity_attach_project",
      [
        ADMIN.auth,
        ADMIN.app,
        workerId,
        JSON.stringify({
          project_id: PRJ_B,
          first_work_date: TODAY_VN,
          recruiter_id: REC_ID_OTHER,
          provider_type: "hrp",
          labor_type: "TEMPORARY",
          employment_status: "ON",
          submission_state: "SUBMITTED",
        }),
        nextKey("attach_049_b"),
      ],
      ["uuid", "uuid", "uuid", "jsonb", "text"],
    );
    const entryB = attachB.entry_id;

    for (const [docId, expectedType] of [
      [frontDocId, "CCCD_FRONT"],
      [backDocId, "CCCD_BACK"],
    ]) {
      const inheritedCtx = await serviceRpc(
        "direct_entry_document_direct_context",
        [PM_B.auth, PM_B.app, entryB, docId, "download"],
        ["uuid", "uuid", "uuid", "uuid", "text"],
      );
      assert.equal(inheritedCtx.document_id, docId);
      assert.equal(inheritedCtx.document_type, expectedType);
    }

    // EMPLOYMENT_CONTRACT from Episode A MUST NOT be downloadable through Episode B (42501 for PM_B, P0002 for ADMIN)
    await expectRpcError(
      "direct_entry_document_direct_context",
      [PM_B.auth, PM_B.app, entryB, contractDocId, "download"],
      ["uuid", "uuid", "uuid", "uuid", "text"],
      "42501",
    );
    await expectRpcError(
      "direct_entry_document_direct_context",
      [ADMIN.auth, ADMIN.app, entryB, contractDocId, "download"],
      ["uuid", "uuid", "uuid", "uuid", "text"],
      "P0002",
    );

    // Out-of-scope QLDA (PM_C on PRJ_C) MUST fail closed (42501)
    await expectRpcError(
      "direct_entry_document_direct_context",
      [PM_C.auth, PM_C.app, entryA, frontDocId, "download"],
      ["uuid", "uuid", "uuid", "uuid", "text"],
      "42501",
    );

    // Out-of-scope recruiter from another team (REC_OTHER on TEAM_OTHER) MUST fail closed (42501)
    await expectRpcError(
      "direct_entry_document_direct_context",
      [REC_OTHER.auth, REC_OTHER.app, entryA, frontDocId, "download"],
      ["uuid", "uuid", "uuid", "uuid", "text"],
      "42501",
    );

    // Entry reader in valid read scope ('own') WITHOUT document_view MUST fail closed (42501)
    const { entryId: noDocEntry } = await createSubmittedRecruiterEntry(PM_NO_DOC_VIEW, {
      projectId: PRJ_A,
      recruiterId: REC_ID_PM_A,
      displayName: "Lê Không Quyền Doc #049",
    });
    const noDocFrontId = await seedReadyDocument(ADMIN, noDocEntry, "CCCD_FRONT", "image/jpeg");
    await expectRpcError(
      "direct_entry_document_direct_context",
      [PM_NO_DOC_VIEW.auth, PM_NO_DOC_VIEW.app, noDocEntry, noDocFrontId, "download"],
      ["uuid", "uuid", "uuid", "uuid", "text"],
      "42501",
      /document view denied/,
    );

    // WORKER_PORTRAIT with purpose='download' continues rejecting in SQL so presigned R2 URLs never leak
    const portraitDownloadAttempt = await tryRoleRpc(
      "service_role",
      "direct_entry_document_direct_context",
      [PM_A.auth, PM_A.app, entryA, portraitDocId, "download"],
      ["uuid", "uuid", "uuid", "uuid", "text"],
    );
    assert.equal(portraitDownloadAttempt.ok, false);
    assert.ok(["42501", "P0002"].includes(portraitDownloadAttempt.code));
  });

  it("4. [P1 #050] Team Leader can upload supplemental documents (with reason) on self-created SUBMITTED entries while regular recruiters remain denied", async () => {
    // 4a. Team Leader self-created SUBMITTED entry -> scope is 'team' and supplemental upload with reason succeeds
    const { entryId: tlOwnEntryId } = await createSubmittedRecruiterEntry(TL_A, {
      projectId: PRJ_A,
      recruiterId: REC_ID_TL_A,
      displayName: "Phạm Tự Nhập TL #050",
    });

    const {
      rows: [tlScopeRow],
    } = await setup.query(
      "select public.direct_entry_assert_document_upload_access($1::uuid, $2::uuid, $3::uuid) as scope",
      [TL_A.auth, TL_A.app, tlOwnEntryId],
    );
    assert.equal(tlScopeRow.scope, "team");

    const tlReserved = await serviceRpc(
      "direct_entry_reserve_document_direct_upload",
      [
        TL_A.auth,
        TL_A.app,
        tlOwnEntryId,
        1,
        "CCCD_FRONT",
        nextKey("tl_self_supp"),
        2048,
        "image/jpeg",
        "Bổ sung hồ sơ còn thiếu cho công nhân",
      ],
      ["uuid", "uuid", "uuid", "integer", "text", "text", "bigint", "text", "text"],
    );
    assert.equal(tlReserved.upload_status, "QUEUED");

    // Dual-grant check: even if TL_A ALSO holds entry_privileged_edit@OWN ('privileged_own'), TL_A still resolves 'team'
    await setup.query(
      `insert into public.authz_direct_capability_grants (
         app_user_id, capability, scope_kind, scope_id, source_kind, reason, granted_by_app_user_id
       ) values ($1::uuid, 'entry_privileged_edit', 'OWN', null, 'EXCEPTION_GRANT', 'Test dual TL+privileged_own', $2::uuid)`,
      [TL_A.app, ADMIN.app],
    );
    const {
      rows: [tlDualScopeRow],
    } = await setup.query(
      "select public.direct_entry_assert_document_upload_access($1::uuid, $2::uuid, $3::uuid) as scope",
      [TL_A.auth, TL_A.app, tlOwnEntryId],
    );
    assert.equal(tlDualScopeRow.scope, "team");

    const tlDualReserved = await serviceRpc(
      "direct_entry_reserve_document_direct_upload",
      [
        TL_A.auth,
        TL_A.app,
        tlOwnEntryId,
        Number(tlReserved.entry_version),
        "CCCD_BACK",
        nextKey("tl_dual_supp"),
        2048,
        "image/jpeg",
        "Bổ sung mặt sau CCCD hồ sơ còn thiếu",
      ],
      ["uuid", "uuid", "uuid", "integer", "text", "text", "bigint", "text", "text"],
    );
    assert.equal(tlDualReserved.upload_status, "QUEUED");

    // 4b. Regular recruiter self-created SUBMITTED entry -> scope is 'own'; upload WITHOUT reason succeeds, WITH reason fails closed (42501)
    const { entryId: regOwnEntryId } = await createSubmittedRecruiterEntry(REC_REG, {
      projectId: PRJ_A,
      recruiterId: REC_ID_REG,
      displayName: "Hoàng Tự Nhập Rec #050",
    });

    const {
      rows: [regScopeRow],
    } = await setup.query(
      "select public.direct_entry_assert_document_upload_access($1::uuid, $2::uuid, $3::uuid) as scope",
      [REC_REG.auth, REC_REG.app, regOwnEntryId],
    );
    assert.equal(regScopeRow.scope, "own");

    await expectRpcError(
      "direct_entry_reserve_document_direct_upload",
      [
        REC_REG.auth,
        REC_REG.app,
        regOwnEntryId,
        1,
        "CCCD_FRONT",
        nextKey("reg_self_supp_denied"),
        2048,
        "image/jpeg",
        "Bổ sung hồ sơ còn thiếu",
      ],
      ["uuid", "uuid", "uuid", "integer", "text", "text", "bigint", "text", "text"],
      "42501",
      /missing document upload denied for recruiter/,
    );

    // Background attachment upload with null reason on own SUBMITTED entry still works for regular recruiter
    const regBgUpload = await serviceRpc(
      "direct_entry_reserve_document_direct_upload",
      [
        REC_REG.auth,
        REC_REG.app,
        regOwnEntryId,
        1,
        "CCCD_FRONT",
        nextKey("reg_self_bg_ok"),
        2048,
        "image/jpeg",
        null,
      ],
      ["uuid", "uuid", "uuid", "integer", "text", "text", "bigint", "text", "text"],
    );
    assert.equal(regBgUpload.upload_status, "QUEUED");

    // 4c. Team Leader attempting upload on another team's SUBMITTED entry -> fails closed 42501
    const { entryId: otherTeamEntryId } = await createSubmittedRecruiterEntry(REC_OTHER, {
      projectId: PRJ_C,
      recruiterId: REC_ID_OTHER,
      displayName: "Ngô Nhóm Khác #050",
    });
    await expectQueryError(
      "select public.direct_entry_assert_document_upload_access($1::uuid, $2::uuid, $3::uuid)",
      [TL_A.auth, TL_A.app, otherTeamEntryId],
      "42501",
    );
  });

  it("5. [P1 #134] worker_attendance_list_history normalizes recorded_at and checkout_at to 3-digit millisecond UTC ISO (.MS\"Z\")", async () => {
    const attBatch = await commitBatch(PM_A.app, [
      {
        national_id: nextCccd(),
        display_name: "Đặng Chấm Công #134",
        date_of_birth: "2000-03-10",
        gender: "MALE",
        phone: "0912345134",
        address: "Bắc Ninh",
        project_id: PRJ_A,
        first_work_date: D_5,
        recruiter_id: REC_ID_PM_A,
        provider_type: "hrp",
        labor_type: "TEMPORARY",
        employment_status: "ON",
      },
    ]);
    const entryId = attBatch.items[0].entry_id;

    const {
      rows: [entryVer],
    } = await setup.query("select version, employee_code from public.direct_entries where entry_id = $1::uuid", [
      entryId,
    ]);

    const beginRes = await serviceRpc(
      "worker_account_provision_begin",
      [ADMIN.auth, ADMIN.app, entryId, Number(entryVer.version), "Provision attendance worker #134", nextKey("wa_begin")],
      ["uuid", "uuid", "uuid", "integer", "text", "text"],
    );
    const workerAuth = nextUuid();
    await setup.query("insert into auth.users (id, email) values ($1::uuid, $2)", [
      workerAuth,
      beginRes.auth_email,
    ]);
    const finRes = await serviceRpc(
      "worker_account_provision_finalize",
      [ADMIN.auth, ADMIN.app, entryId, beginRes.intent_id, beginRes.intent_token, workerAuth, nextKey("wa_fin")],
      ["uuid", "uuid", "uuid", "uuid", "uuid", "uuid", "text"],
    );
    const sessionId = nextUuid();
    await setup.query(
      `insert into auth.sessions (id, user_id, created_at, not_after)
       select $1::uuid, $2::uuid, greatest(wa.session_revoked_before, pg_catalog.clock_timestamp()), null
       from public.worker_accounts wa
       where wa.worker_account_id = $3::uuid`,
      [sessionId, workerAuth, finRes.worker_account_id],
    );

    const ci1 = nextUuid();
    const co1 = nextUuid();
    const ci2 = nextUuid();
    await setup.query(
      `insert into public.worker_attendance_events (
         event_id, worker_account_id, entry_id, employee_code_snapshot, project_id, project_version_snapshot,
         punch_type, paired_checkin_id, shift_business_date, recorded_at,
         latitude, longitude, accuracy_meters, gps_captured_at,
         project_latitude_snapshot, project_longitude_snapshot, radius_meters_used, distance_meters_exact,
         client_request_id, request_fingerprint
       ) values
         ($1::uuid, $4::uuid, $5::uuid, $6, $7, 1,
          'CHECK_IN', null, $8::date, '2026-12-12T01:15:42.999456Z'::timestamptz,
          21.1861, 106.0763, 10.0, '2026-12-12T01:15:40.000Z'::timestamptz,
          21.1861, 106.0763, 200, 0.0,
          $9::uuid, $10),
         ($2::uuid, $4::uuid, $5::uuid, $6, $7, 1,
          'CHECK_OUT', $1::uuid, $8::date, '2026-12-12T10:30:05.087912Z'::timestamptz,
          21.1861, 106.0763, 10.0, '2026-12-12T10:30:03.000Z'::timestamptz,
          21.1861, 106.0763, 200, 0.0,
          $11::uuid, $12),
         ($3::uuid, $4::uuid, $5::uuid, $6, $7, 1,
          'CHECK_IN', null, $13::date, (pg_catalog.clock_timestamp() - interval '15 minutes'),
          21.1861, 106.0763, 10.0, (pg_catalog.clock_timestamp() - interval '15 minutes'),
          21.1861, 106.0763, 200, 0.0,
          $14::uuid, $15)`,
      [
        ci1,
        co1,
        ci2,
        finRes.worker_account_id,
        entryId,
        entryVer.employee_code,
        PRJ_A,
        D_2,
        nextUuid(),
        sha256("ci1"),
        nextUuid(),
        sha256("co1"),
        TODAY_VN,
        nextUuid(),
        sha256("ci2"),
      ],
    );

    const history = await serviceRpc(
      "worker_attendance_list_history",
      [workerAuth, finRes.app_user_id, sessionId, 1],
      ["uuid", "uuid", "uuid", "integer"],
    );

    assert.equal(history.has_more, false);
    assert.equal(history.items.length, 2);

    const msUtcIsoRe = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
    const openItem = history.items[0];
    const completedItem = history.items[1];

    assert.deepEqual(
      Object.keys(completedItem).sort(),
      [
        "checkin_photo_state",
        "checkout_at",
        "checkout_event_id",
        "checkout_photo_state",
        "event_id",
        "project",
        "recorded_at",
        "status",
      ],
    );

    assert.equal(openItem.event_id, ci2);
    assert.equal(openItem.status, "OPEN");
    assert.match(openItem.recorded_at, msUtcIsoRe);
    assert.equal(openItem.checkout_at, null);

    assert.equal(completedItem.event_id, ci1);
    assert.equal(completedItem.status, "COMPLETED");
    assert.equal(completedItem.recorded_at, "2026-12-12T01:15:42.999Z");
    assert.equal(completedItem.checkout_at, "2026-12-12T10:30:05.087Z");
    assert.match(completedItem.recorded_at, msUtcIsoRe);
    assert.match(completedItem.checkout_at, msUtcIsoRe);
  });

  it("6. [P1 #065] worker_identity_update_profile_intake protects masked worker phones from legacy mobile overwrite/wipe while allowing real >=8-digit updates", async () => {
    const cccd = nextCccd();
    const realPhone = "0395052856";
    const batch = await commitBatch(PM_A.app, [
      {
        national_id: cccd,
        display_name: "Vũ Bảo Vệ SĐT #065",
        date_of_birth: "1996-07-07",
        gender: "MALE",
        phone: realPhone,
        address: "Bắc Ninh",
        project_id: PRJ_A,
        first_work_date: D_5,
        recruiter_id: REC_ID_PM_A,
        provider_type: "hrp",
        labor_type: "TEMPORARY",
        employment_status: "ON",
      },
    ]);
    const workerId = batch.items[0].worker_id;

    // Out-of-scope PM_B sees masked phone '03****2856'
    const lookupMasked = await serviceRpc(
      "worker_identity_lookup_by_cccd",
      [PM_B.auth, PM_B.app, cccd],
      ["uuid", "uuid", "text"],
    );
    assert.equal(lookupMasked.profile.phone, "03****2856");
    assert.equal(lookupMasked.profile.phone_masked, true);

    let expectedVersion = Number(lookupMasked.profile.version);

    // SEC-01: Out-of-scope caller sending exact masked phone, blank, or null on a no-op / fill-only
    // intake update MUST keep realPhone untouched, keep summary masked, and NEVER return national_id.
    const safePreservedPhonePayloads = [
      "03****2856",
      "",
      "   ",
      null,
    ];

    for (let i = 0; i < safePreservedPhonePayloads.length; i += 1) {
      const incomingPhone = safePreservedPhonePayloads[i];
      const res = await serviceRpc(
        "worker_identity_update_profile_intake",
        [
          PM_B.auth,
          PM_B.app,
          workerId,
          expectedVersion,
          JSON.stringify({ display_name: "Vũ Bảo Vệ SĐT #065", phone: incomingPhone }),
          nextKey(`legacy_mask_${i}`),
        ],
        ["uuid", "uuid", "uuid", "integer", "jsonb", "text"],
      );
      expectedVersion = Number(res.version);
      assert.deepEqual(res.changed_fields, [], `case ${i} (${JSON.stringify(incomingPhone)}) must not mark phone changed`);
      assert.equal(res.profile.phone, "03****2856", `case ${i} summary must stay masked`);
      assert.equal(res.profile.phone_masked, true, `case ${i} phone_masked must remain true`);
      assert.equal(res.profile.national_id, null, `case ${i} out-of-scope intake update must strip national_id`);

      const {
        rows: [dbRow],
      } = await setup.query("select phone, address from public.worker_profiles where worker_id = $1::uuid", [
        workerId,
      ]);
      assert.equal(dbRow.phone, realPhone, `case ${i} (${JSON.stringify(incomingPhone)}) must preserve real DB phone`);
      assert.equal(dbRow.address, "Bắc Ninh");
    }

    // SEC-01: Mismatched '*' placeholders, 1-7 digit phone prefix/suffix stubs, and non-numeric strings
    // MUST ALL fail closed uniformly with 22023 WORKER_PHONE_INVALID (zero phone prefix oracle).
    for (const invalidPhone of [
      "039***856",
      "***2856",
      "****",
      "2856",
      "856",
      "039",
      "0395",
      "032856",
      "abc12345",
      "0912abc345",
      "55555",
    ]) {
      await expectRpcError(
        "worker_identity_update_profile_intake",
        [
          PM_B.auth,
          PM_B.app,
          workerId,
          expectedVersion,
          JSON.stringify({ phone: invalidPhone }),
          nextKey("invalid_phone"),
        ],
        ["uuid", "uuid", "uuid", "integer", "jsonb", "text"],
        "22023",
        /WORKER_PHONE_INVALID/,
      );
    }

    // SEC-01: Out-of-scope PM_B cannot overwrite populated demographic fields or populated phone
    for (const forbiddenPatch of [{ address: "Địa chỉ ghi đè" }, { phone: "0988777666" }]) {
      await expectRpcError(
        "worker_identity_update_profile_intake",
        [
          PM_B.auth,
          PM_B.app,
          workerId,
          expectedVersion,
          JSON.stringify(forbiddenPatch),
          nextKey("out_of_scope_overwrite"),
        ],
        ["uuid", "uuid", "uuid", "integer", "jsonb", "text"],
        "42501",
        /WORKER_PROFILE_ACCESS_DENIED/,
      );
    }

    // In-scope PM_A supplying a valid new full phone (>= 8 digits, no '*') updates DB phone cleanly
    const updatedPhoneRes = await serviceRpc(
      "worker_identity_update_profile_intake",
      [
        PM_A.auth,
        PM_A.app,
        workerId,
        expectedVersion,
        JSON.stringify({ phone: "0988777666" }),
        nextKey("valid_new_phone"),
      ],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text"],
    );
    expectedVersion = Number(updatedPhoneRes.version);
    assert.deepEqual(updatedPhoneRes.changed_fields, ["phone"]);
    assert.equal(updatedPhoneRes.profile.phone, "0988777666");
    assert.equal(updatedPhoneRes.profile.phone_masked, false);

    const {
      rows: [afterValidUpdate],
    } = await setup.query("select phone from public.worker_profiles where worker_id = $1::uuid", [workerId]);
    assert.equal(afterValidUpdate.phone, "0988777666");

    // In-scope PM_A (who holds full-phone view permission) still rejects '*' and can intentionally clear phone to null
    await expectRpcError(
      "worker_identity_update_profile_intake",
      [
        PM_A.auth,
        PM_A.app,
        workerId,
        expectedVersion,
        JSON.stringify({ phone: "09****7666" }),
        nextKey("inscope_star_rejected"),
      ],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text"],
      "22023",
      /WORKER_PHONE_INVALID/,
    );

    const clearedByInScope = await serviceRpc(
      "worker_identity_update_profile_intake",
      [
        PM_A.auth,
        PM_A.app,
        workerId,
        expectedVersion,
        JSON.stringify({ phone: null }),
        nextKey("inscope_clear_null"),
      ],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text"],
    );
    expectedVersion = Number(clearedByInScope.version);
    assert.deepEqual(clearedByInScope.changed_fields, ["phone"]);
    assert.equal(clearedByInScope.profile.phone, null);

    // When profile currently has phone IS NULL, out-of-scope PM_B sending '*' or short stub rejects 22023
    for (const badOnNull of ["09****7666", "7666"]) {
      await expectRpcError(
        "worker_identity_update_profile_intake",
        [
          PM_B.auth,
          PM_B.app,
          workerId,
          expectedVersion,
          JSON.stringify({ phone: badOnNull }),
          nextKey("null_phone_reject"),
        ],
        ["uuid", "uuid", "uuid", "integer", "jsonb", "text"],
        "22023",
        /WORKER_PHONE_INVALID/,
      );
    }
  });
});
