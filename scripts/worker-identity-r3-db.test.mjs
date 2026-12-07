/**
 * UAT Hotfix Round 3 (R3) — Root-Profile Worker Portal Account, Zero-Episode Login,
 * Legacy Backfill & Review Queue, Per-Field Merge Selection & Already-Merged Empty-Field
 * Backfill (Real PG18, LC_COLLATE='C').
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { Client } from "pg";

import { runMigrationApply } from "./lib/migration-validation.mjs";

const ROOT = process.cwd();
const MIGRATION_DIR = path.join(ROOT, "supabase", "migrations");

const PRJ_A = "prj_wid_r3_a";
const PRJ_B = "prj_wid_r3_b";
const TEAM_A = "98920000-0000-4000-8000-000000000001";
const REC_A = "98920000-0000-4000-8000-000000000002";

const OWNER = {
  auth: "98920000-0000-4000-8000-000000000010",
  app: "98920000-0000-4000-8000-000000000011",
};
const OTHER_USER = {
  auth: "98920000-0000-4000-8000-000000000020",
  app: "98920000-0000-4000-8000-000000000021",
};

let seq = 1;
let codeSeq = 1;
function nextUuid() {
  return `98930000-0000-4000-8000-${String(seq++).padStart(12, "0")}`;
}
function nextKey(prefix) {
  return `wid_r3_${prefix}_${seq++}`;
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
async function connect(port, appName = "worker_identity_r3_test") {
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

describe("UAT Hotfix Round 3 — Root-Profile Accounts, Backfill & Per-Field Merge (PG18, LC_COLLATE=C)", () => {
  const clients = [];
  let tmpDir = "";
  let pgData = "";
  let pgLog = "";
  let pgCtl = null;
  let port = 0;
  let started = false;
  let setup = null;

  async function roleRpcOn(client, role, fn, args, casts) {
    const placeholders = args.map((_, i) => `$${i + 1}::${casts[i]}`).join(", ");
    await client.query("begin");
    try {
      await client.query(`set local role ${role}`);
      const { rows } = await client.query(`select public.${fn}(${placeholders}) as res`, args);
      await client.query("commit");
      return rows[0].res;
    } catch (err) {
      await client.query("rollback").catch(() => {});
      throw err;
    }
  }
  async function serviceRpc(fn, args, casts) {
    return roleRpcOn(setup, "service_role", fn, args, casts);
  }
  async function tryRoleRpc(role, fn, args, casts) {
    try {
      const res = await roleRpcOn(setup, role, fn, args, casts);
      return { ok: true, res };
    } catch (err) {
      return { ok: false, code: err.code, message: err.message, detail: err.detail };
    }
  }
  async function tryServiceRpc(fn, args, casts) {
    return tryRoleRpc("service_role", fn, args, casts);
  }

  async function seedProfile({
    status = "VERIFIED",
    displayName,
    cccd = null,
    nidKind = cccd ? "CCCD_12" : "NONE",
    dob = null,
    gender = null,
    phone = null,
    address = null,
    issuedAt = null,
    issuedPlace = null,
    sourceFlow = "BACKFILL_APPLY",
  }) {
    const res = await setup.query(
      `select public.worker_identity_create_profile_guarded(
         $1, $2, $3, $4, $5::date, $6, $7, $8, $9::date, $10, null, $11::uuid, $12
       ) as res`,
      [status, displayName, cccd, nidKind, dob, gender, phone, address, issuedAt, issuedPlace, OWNER.app, sourceFlow],
    );
    return res.rows[0].res;
  }

  async function seedEntry({
    workerId = null,
    cccd = null,
    displayName,
    dob = "1995-05-05",
    gender = null,
    phone = "0912345678",
    address = "Bac Ninh, VN",
    issuedAt = null,
    issuedPlace = null,
    projectId = PRJ_A,
    firstWorkDate = "2026-10-01",
    createdAt = null,
    status = "ON",
    submitted = true,
  }) {
    const candidateId = nextUuid();
    const submissionId = nextUuid();
    const entryId = nextUuid();
    const empCode = `hrp-2026-${String(950000 + codeSeq++)}`;
    const details = {
      display_name: displayName,
      national_id: cccd === null ? { state: "unknown" } : { state: "provided", value: cccd },
      date_of_birth: dob === null ? { state: "unknown" } : { state: "provided", value: dob },
      address: address === null ? { state: "unknown" } : { state: "provided", value: address },
      phone: phone === null ? { state: "unknown" } : { state: "provided", value: phone },
      ...(gender !== null ? { gender: { state: "provided", value: gender } } : {}),
      ...(issuedAt !== null ? { national_id_issued_at: { state: "provided", value: issuedAt } } : {}),
      ...(issuedPlace !== null ? { national_id_issued_place: { state: "provided", value: issuedPlace } } : {}),
    };

    await setup.query("begin");
    try {
      await setup.query("insert into public.direct_entry_candidates(candidate_id) values ($1::uuid)", [candidateId]);
      await setup.query(
        "insert into public.direct_entry_submissions(submission_id, created_by_user_id, state) values ($1::uuid, $2::uuid, 'DRAFT')",
        [submissionId, OWNER.app],
      );
      await setup.query(
        `insert into public.direct_entries (
           entry_id, submission_id, candidate_id, created_by_user_id, project_id,
           first_work_date, employee_code, worker_details, recruiter_id, team_id,
           provider_type, labor_type, version, worker_id, created_at
         ) values ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, $6::date, $7, $8::jsonb, $9::uuid, $10::uuid, 'hrp', 'TEMPORARY', 1, $11::uuid, coalesce($12::timestamptz, now()))`,
        [entryId, submissionId, candidateId, OWNER.app, projectId, firstWorkDate, empCode, JSON.stringify(details), REC_A, TEAM_A, workerId, createdAt],
      );
      if (submitted) {
        await setup.query("update public.direct_entry_submissions set state = 'SUBMITTED', version = 2 where submission_id = $1::uuid", [submissionId]);
      }
      if (status) {
        const { rows: [rRow] } = await setup.query(
          "insert into public.direct_entry_restricted_reasons(actor_user_id, reason_text) values ($1::uuid, 'Seed status') returning reason_id",
          [OWNER.app],
        );
        if (status === "OFF") {
          await setup.query(
            `insert into public.direct_entry_employment_status_events (
               entry_id, status, effective_date, version, actor_user_id, reason_id
             ) values ($1::uuid, 'ON', $2::date, 1, $3::uuid, $4::uuid)`,
            [entryId, firstWorkDate, OWNER.app, rRow.reason_id],
          );
          await setup.query(
            `insert into public.direct_entry_employment_status_events (
               entry_id, status, effective_date, leave_date, leave_reason_text,
               version, actor_user_id, reason_id
             ) values ($1::uuid, 'OFF', $2::date, $2::date, 'Seed off', 2, $3::uuid, $4::uuid)`,
            [entryId, firstWorkDate, OWNER.app, rRow.reason_id],
          );
        } else {
          await setup.query(
            `insert into public.direct_entry_employment_status_events (
               entry_id, status, effective_date, version, actor_user_id, reason_id
             ) values ($1::uuid, $2, $3::date, 1, $4::uuid, $5::uuid)`,
            [entryId, status, firstWorkDate, OWNER.app, rRow.reason_id],
          );
        }
      }
      await setup.query("commit");
    } catch (err) {
      await setup.query("rollback").catch(() => {});
      throw err;
    }
    return { entryId, submissionId, candidateId, empCode };
  }

  before(async () => {
    const initdb = binary("initdb");
    pgCtl = binary("pg_ctl");
    if (!initdb || !pgCtl) {
      throw new Error("PG18 binaries not found");
    }
    tmpDir = await mkdtemp(path.join(os.tmpdir(), "worker-id-r3-db-"));
    pgData = path.join(tmpDir, "data");
    pgLog = path.join(tmpDir, "pg.log");

    runBin(initdb, ["-D", pgData, "-U", "postgres", "-A", "trust", "--encoding=UTF8", "--locale=C"], { ignoreOutput: true });
    port = await freePort();
    runBin(
      pgCtl,
      [
        "-D",
        pgData,
        "-l",
        pgLog,
        "-o",
        `-F -h 127.0.0.1 -p ${port} ${process.platform === "win32" ? "" : '-k "" '}-c deadlock_timeout=100ms -c log_min_messages=warning`,
        "-w",
        "start",
      ],
      { ignoreOutput: true },
    );
    started = true;

    setup = await connect(port, "r3_setup");
    clients.push(setup);

    await setup.query(
      "create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;" +
        " create schema auth;" +
        " create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}'::jsonb);" +
        " create table auth.sessions (id uuid primary key, user_id uuid not null, created_at timestamptz not null default now(), not_after timestamptz);",
    );

    const databaseUrl = `postgres://postgres@127.0.0.1:${port}/postgres`;
    await runMigrationApply({
      directory: MIGRATION_DIR,
      loadConfig: async () => ({ databaseUrl, projectRef: "r3db", usesPooler: false }),
      createClient: (url) => new Client({ connectionString: url }),
      log: () => {},
      errorLog: (m) => console.error(m),
    });

    await setup.query("begin");
    try {
      const { rows: depts } = await setup.query(
        "select department_id::text, system_key from public.organization_departments where is_active = true",
      );
      const deptByKey = Object.fromEntries(depts.map((d) => [d.system_key, d.department_id]));
      const { rows: grps } = await setup.query(
        "select group_id::text, code from public.authz_user_groups where active = true",
      );
      const grpByCode = Object.fromEntries(grps.map((g) => [g.code, g.group_id]));

      await setup.query("insert into auth.users(id, email) values ($1::uuid, 'owner@r3.local'), ($2::uuid, 'other@r3.local')", [OWNER.auth, OTHER_USER.auth]);
      await setup.query(
        `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
         values ($1::uuid, $2::uuid, 'R3 Owner', true, true, 1), ($3::uuid, $4::uuid, 'R3 Other', true, true, 1)`,
        [OWNER.app, OWNER.auth, OTHER_USER.app, OTHER_USER.auth],
      );
      const ownerPersonId = nextUuid();
      await setup.query(
        `insert into public.organization_persons (person_id, employee_code, full_name, joined_on, status, version)
         values ($1::uuid, 'EMP-R3-OWNER', 'R3 Owner', '2025-01-01', 'ACTIVE', 1)`,
        [ownerPersonId],
      );
      await setup.query(
        `insert into public.organization_account_person_links (app_user_id, person_id, started_at, reason)
         values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'Seed owner link')`,
        [OWNER.app, ownerPersonId],
      );
      await setup.query(
        `insert into public.organization_person_department_memberships (person_id, department_id, started_at, reason)
         values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'Seed owner dept')`,
        [ownerPersonId, deptByKey.MANAGEMENT_BOD],
      );
      await setup.query(
        `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason, is_protected, protected_reason)
         values ($1::uuid, $2::uuid, 'ADMIN_ASSIGNMENT', 'Seed R3 Owner', true, 'PROTECTED_OWNER_ADMIN')`,
        [grpByCode.SYSTEM_ADMIN, OWNER.app],
      );
      await setup.query(
        `insert into public.teams (team_id, code, display_name)
         values ($1::uuid, 'TEAM_R3_A', 'Team R3 A')`,
        [TEAM_A],
      );
      await setup.query(
        `insert into public.recruiters (recruiter_id, display_name)
         values ($1::uuid, 'Rec R3')`,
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
      await setup.query(
        `insert into public.direct_entry_projects (project_id, display_name, active, version)
         values ($1, 'Dự án R3 A', true, 1), ($2, 'Dự án R3 B', true, 1)`,
        [PRJ_A, PRJ_B],
      );
      await setup.query("commit");
    } catch (err) {
      await setup.query("rollback").catch(() => {});
      throw err;
    }
  });

  after(async () => {
    for (const c of clients) await c.end().catch(() => {});
    if (started && pgCtl) runBin(pgCtl, ["-D", pgData, "-m", "immediate", "-w", "stop"], { ignoreOutput: true });
    if (tmpDir) await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  });

  it("1. Unblocks NLD-0003432 (different historical DOB formats/names) and NLD-0003433 (2 ON same project) via profile & entry RPCs", async () => {
    // NLD-0003432: 2 episodes with legacy DOB format vs ISO DOB format and different display names
    const wp3432 = await seedProfile({
      displayName: "Nguyễn Văn A (Root)",
      cccd: "009095003432",
      dob: "1995-05-05",
    });
    const ep3432_1 = await seedEntry({
      workerId: wp3432.worker_id,
      cccd: "009095003432",
      displayName: "Nguyen Van A Cu",
      dob: "05/05/1995",
      projectId: PRJ_A,
      status: "OFF",
    });
    const ep3432_2 = await seedEntry({
      workerId: wp3432.worker_id,
      cccd: "009095003432",
      displayName: "Nguyễn Văn A",
      dob: "1995-05-05",
      projectId: PRJ_B,
      status: "ON",
    });

    const pStat3432 = await serviceRpc(
      "worker_account_get_profile_status",
      [OWNER.auth, OWNER.app, wp3432.worker_id],
      ["uuid", "uuid", "uuid"],
    );
    assert.equal(pStat3432.ui_state, "NOT_CREATED");
    assert.deepEqual(pStat3432.reconciliation_reasons, []);
    assert.equal(pStat3432.eligible_episode_count, 2);

    const eStat3432 = await serviceRpc(
      "worker_account_get_entry_status",
      [OWNER.auth, OWNER.app, ep3432_1.entryId],
      ["uuid", "uuid", "uuid"],
    );
    assert.equal(eStat3432.ui_state, "NOT_CREATED");
    assert.equal(eStat3432.worker_id, wp3432.worker_id);
    assert.deepEqual(eStat3432.reconciliation_reasons, []);

    const beg3432 = await serviceRpc(
      "worker_account_provision_profile_begin",
      [OWNER.auth, OWNER.app, wp3432.worker_id, wp3432.version, "Provision NLD-0003432", nextKey("3432_b")],
      ["uuid", "uuid", "uuid", "integer", "text", "text"],
    );
    assert.equal(beg3432.mode, "PROVISION_AUTH");
    assert.equal(beg3432.worker_id, wp3432.worker_id);
    const auth3432 = nextUuid();
    await setup.query("insert into auth.users(id, email) values ($1::uuid, $2)", [auth3432, beg3432.auth_email]);
    const fin3432 = await serviceRpc(
      "worker_account_provision_profile_finalize",
      [OWNER.auth, OWNER.app, wp3432.worker_id, beg3432.intent_id, beg3432.intent_token, auth3432, nextKey("3432_f")],
      ["uuid", "uuid", "uuid", "uuid", "uuid", "uuid", "text"],
    );
    assert.equal(fin3432.account_state, "ACTIVE");
    assert.equal(fin3432.auto_links_created_count, 2);

    // NLD-0003433: 2 ON episodes on the SAME project PRJ_A
    const wp3433 = await seedProfile({
      displayName: "Trần Thị B (Same Prj ON)",
      cccd: "009095003433",
      dob: "1996-06-06",
    });
    const ep3433_1 = await seedEntry({
      workerId: wp3433.worker_id,
      cccd: "009095003433",
      displayName: "Trần Thị B",
      projectId: PRJ_A,
      firstWorkDate: "2026-10-01",
      status: "ON",
    });
    await seedEntry({
      workerId: wp3433.worker_id,
      cccd: "009095003433",
      displayName: "Trần Thị B",
      projectId: PRJ_A,
      firstWorkDate: "2026-10-10",
      status: "ON",
    });

    const eStat3433 = await serviceRpc(
      "worker_account_get_entry_status",
      [OWNER.auth, OWNER.app, ep3433_1.entryId],
      ["uuid", "uuid", "uuid"],
    );
    assert.equal(eStat3433.ui_state, "NOT_CREATED");
    assert.deepEqual(eStat3433.reconciliation_reasons, []);

    const beg3433 = await serviceRpc(
      "worker_account_provision_begin",
      [OWNER.auth, OWNER.app, ep3433_1.entryId, 1, "Provision NLD-0003433", nextKey("3433_b")],
      ["uuid", "uuid", "uuid", "integer", "text", "text"],
    );
    const auth3433 = nextUuid();
    await setup.query("insert into auth.users(id, email) values ($1::uuid, $2)", [auth3433, beg3433.auth_email]);
    const fin3433 = await serviceRpc(
      "worker_account_provision_finalize",
      [OWNER.auth, OWNER.app, ep3433_1.entryId, beg3433.intent_id, beg3433.intent_token, auth3433, nextKey("3433_f")],
      ["uuid", "uuid", "uuid", "uuid", "uuid", "uuid", "text"],
    );
    assert.equal(fin3433.account_state, "ACTIVE");
    assert.equal(fin3433.worker_id, wp3433.worker_id);

    // Search profiles v2 exposes additive root-profile account fields
    const searchRes = await serviceRpc(
      "worker_identity_search_profiles_v2",
      [OWNER.auth, OWNER.app, null, "009095003432", null, 10, 0, false, null],
      ["uuid", "uuid", "text", "text", "text", "integer", "integer", "boolean", "date"],
    );
    assert.equal(searchRes.items.length, 1);
    assert.equal(searchRes.items[0].worker_account_state, "EXISTS");
    assert.equal(searchRes.items[0].worker_account_linked, true);
    assert.equal(searchRes.items[0].worker_account_id, fin3432.worker_account_id);
    assert.equal(searchRes.items[0].can_reset_worker_password, true);

    // Worker list also includes worker_profile_version
    const listWorkers = await serviceRpc(
      "worker_identity_list_workers_filtered",
      [OWNER.app, "all", wp3432.worker_id, null, null, null, 50, null, null, null, null, null, null, null, null, true],
      ["uuid", "text", "uuid", "text", "text", "text", "integer", "date", "uuid", "text", "text", "date", "date", "text", "text", "boolean"],
    );
    const item3432 = listWorkers.items.find((r) => r.entry_id === ep3432_2.entryId);
    assert.ok(item3432);
    assert.equal(item3432.worker_profile_version, wp3432.version);
    assert.equal(item3432.worker_account_state, "EXISTS");
    assert.equal(item3432.cccd_locked, true);
  });

  it("2. Provisions 0-episode VERIFIED root profile, supports empty Worker Portal + Attendance reads, then auto-links later episode", async () => {
    const wpZero = await seedProfile({
      displayName: "Lê Không Đợt",
      cccd: "009095000010",
      dob: "1993-03-03",
      phone: "0988000010",
    });

    const pStat = await serviceRpc(
      "worker_account_get_profile_status",
      [OWNER.auth, OWNER.app, wpZero.worker_id],
      ["uuid", "uuid", "uuid"],
    );
    assert.equal(pStat.ui_state, "NOT_CREATED");
    assert.equal(pStat.eligible_episode_count, 0);
    assert.equal(pStat.verified_episode_count, 0);
    assert.deepEqual(pStat.reconciliation_reasons, []);

    const beg = await serviceRpc(
      "worker_account_provision_profile_begin",
      [OWNER.auth, OWNER.app, wpZero.worker_id, wpZero.version, "0-episode provision", nextKey("zero_b")],
      ["uuid", "uuid", "uuid", "integer", "text", "text"],
    );
    const authZero = nextUuid();
    await setup.query("insert into auth.users(id, email) values ($1::uuid, $2)", [authZero, beg.auth_email]);
    const fin = await serviceRpc(
      "worker_account_provision_profile_finalize",
      [OWNER.auth, OWNER.app, wpZero.worker_id, beg.intent_id, beg.intent_token, authZero, nextKey("zero_f")],
      ["uuid", "uuid", "uuid", "uuid", "uuid", "uuid", "text"],
    );
    assert.equal(fin.account_state, "ACTIVE");
    assert.equal(fin.auto_links_created_count, 0);

    const loginRes = await serviceRpc("worker_account_resolve_login_identifier", ["009095000010"], ["text"]);
    assert.equal(loginRes.found, true);
    assert.equal(loginRes.internal_login_code, beg.internal_login_code);
    assert.equal(loginRes.account_state, "ACTIVE");
    assert.equal(loginRes.enabled, true);

    const portalProf = await serviceRpc("worker_portal_get_profile", [authZero, fin.app_user_id], ["uuid", "uuid"]);
    assert.equal(portalProf.worker_id, wpZero.worker_id);
    assert.equal(portalProf.worker_code, wpZero.worker_code);
    assert.equal(portalProf.display_name, "Lê Không Đợt");
    assert.equal(portalProf.verified_episode_count, 0);

    const portalEps = await serviceRpc("worker_portal_list_episodes", [authZero, fin.app_user_id, 1, 20], ["uuid", "uuid", "integer", "integer"]);
    assert.equal(portalEps.total, 0);
    assert.deepEqual(portalEps.episodes, []);

    const applyContact = await serviceRpc("worker_portal_get_apply_contact", [authZero, fin.app_user_id], ["uuid", "uuid"]);
    assert.equal(applyContact.display_name, "Lê Không Đợt");
    assert.equal(applyContact.phone_raw, "0988000010");
    assert.equal(applyContact.phone_masked, "******0010");

    const sessId = nextUuid();
    await setup.query(
      `insert into auth.sessions (id, user_id, created_at, not_after)
       values ($1::uuid, $2::uuid, pg_catalog.clock_timestamp() + interval '1 millisecond', null)`,
      [sessId, authZero],
    );
    const attCtx = await serviceRpc("worker_attendance_get_context", [authZero, fin.app_user_id, sessId, 16], ["uuid", "uuid", "uuid", "integer"]);
    assert.deepEqual(attCtx.eligible_episodes, []);
    assert.equal(attCtx.open_shift, null);

    // Later adding a SUBMITTED episode on wpZero auto-links cleanly into portal
    const laterEp = await seedEntry({ workerId: wpZero.worker_id, cccd: "009095000010", displayName: "Lê Không Đợt" });
    const portalAfter = await serviceRpc("worker_portal_list_episodes", [authZero, fin.app_user_id, 1, 20], ["uuid", "uuid", "integer", "integer"]);
    assert.equal(portalAfter.total, 1);
    assert.equal(portalAfter.episodes[0].entry_id, laterEp.entryId);
  });

  it("3. Enforces blocked profile cases, worker_accounts_worker_id_uidx constraint, concurrent begin & finalize retry idempotency", async () => {
    const missingProfErr = await tryServiceRpc("worker_account_get_profile_status", [OWNER.auth, OWNER.app, nextUuid()], ["uuid", "uuid", "uuid"]);
    assert.equal(missingProfErr.ok, false);
    assert.equal(missingProfErr.code, "P0002");
    assert.equal(missingProfErr.message, "WORKER_PROFILE_NOT_FOUND");
    const { rows: [missReasonRow] } = await setup.query(
      "select public.worker_account__internal_profile_provision_reasons($1::uuid) as reasons",
      [nextUuid()],
    );
    assert.ok(missReasonRow.reasons.includes("PROFILE_NOT_FOUND"));

    const wpNoCccd = await seedProfile({ displayName: "Thiếu CCCD", cccd: null, nidKind: null, status: "LEGACY_UNVERIFIED" });
    const statNoCccd = await serviceRpc("worker_account_get_profile_status", [OWNER.auth, OWNER.app, wpNoCccd.worker_id], ["uuid", "uuid", "uuid"]);
    assert.ok(statNoCccd.reconciliation_reasons.includes("MISSING_CCCD"));
    assert.ok(statNoCccd.reconciliation_reasons.includes("PROFILE_NOT_VERIFIED"));

    const wpUnver = await seedProfile({ displayName: "Chưa Xác Minh", cccd: "009095000020", nidKind: "CCCD_12", status: "LEGACY_UNVERIFIED" });
    const statUnver = await serviceRpc("worker_account_get_profile_status", [OWNER.auth, OWNER.app, wpUnver.worker_id], ["uuid", "uuid", "uuid"]);
    assert.ok(statUnver.reconciliation_reasons.includes("PROFILE_NOT_VERIFIED"));

    // Standard intake PENDING_VERIFICATION profile with valid CCCD_12 IS eligible
    const wpIntakePending = await seedProfile({ displayName: "Nhập Tay Hợp Lệ", cccd: "009095000023", nidKind: "CCCD_12", status: "PENDING_VERIFICATION" });
    const statIntakePending = await serviceRpc("worker_account_get_profile_status", [OWNER.auth, OWNER.app, wpIntakePending.worker_id], ["uuid", "uuid", "uuid"]);
    assert.equal(statIntakePending.ui_state, "NOT_CREATED");
    assert.deepEqual(statIntakePending.reconciliation_reasons, []);

    // OPEN hold blocks provisioning
    const wpHold = await seedProfile({ displayName: "Đang Hold", cccd: "009095000021" });
    const epHold = await seedEntry({ workerId: wpHold.worker_id, cccd: "009095000021", displayName: "Đang Hold" });
    await setup.query(
      `insert into public.worker_identity_review_holds (hold_status, hold_reason, worker_id, target_entry_id, national_id_normalized)
       values ('OPEN', 'LEGACY_IDENTITY_CONFLICT', $1::uuid, $2::uuid, '009095000097')`,
      [wpHold.worker_id, epHold.entryId],
    );
    const statHold = await serviceRpc("worker_account_get_profile_status", [OWNER.auth, OWNER.app, wpHold.worker_id], ["uuid", "uuid", "uuid"]);
    assert.equal(statHold.ui_state, "NEEDS_RECONCILIATION");
    assert.ok(statHold.reconciliation_reasons.includes("IDENTITY_REVIEW_HOLD_OPEN"));

    // Concurrency test: 2 separate PG connections call provision_profile_begin simultaneously + finalize retry
    const wpConc = await seedProfile({ displayName: "Đồng Thời Profile", cccd: "009095000022" });
    const c1 = await connect(port, "r3_conc_1");
    const c2 = await connect(port, "r3_conc_2");
    clients.push(c1, c2);

    const key1 = nextKey("conc_1");
    const key2 = nextKey("conc_2");
    const [r1, r2] = await Promise.all([
      roleRpcOn(c1, "service_role", "worker_account_provision_profile_begin", [OWNER.auth, OWNER.app, wpConc.worker_id, wpConc.version, "Race 1", key1], ["uuid", "uuid", "uuid", "integer", "text", "text"]),
      roleRpcOn(c2, "service_role", "worker_account_provision_profile_begin", [OWNER.auth, OWNER.app, wpConc.worker_id, wpConc.version, "Race 2", key2], ["uuid", "uuid", "uuid", "integer", "text", "text"]),
    ]);
    assert.equal(r1.worker_account_id, r2.worker_account_id);
    assert.equal(r1.intent_id, r2.intent_id);
    assert.equal(r1.internal_login_code, r2.internal_login_code);

    const authConc = nextUuid();
    await setup.query("insert into auth.users(id, email) values ($1::uuid, $2)", [authConc, r1.auth_email]);
    const fKey1 = nextKey("fin_retry_1");
    const f1 = await serviceRpc(
      "worker_account_provision_profile_finalize",
      [OWNER.auth, OWNER.app, wpConc.worker_id, r1.intent_id, r1.intent_token, authConc, fKey1],
      ["uuid", "uuid", "uuid", "uuid", "uuid", "uuid", "text"],
    );
    // Timeout retry with new idempotency_key converges onto the exact same app_user_id
    const f2 = await serviceRpc(
      "worker_account_provision_profile_finalize",
      [OWNER.auth, OWNER.app, wpConc.worker_id, r1.intent_id, r1.intent_token, authConc, nextKey("fin_retry_2")],
      ["uuid", "uuid", "uuid", "uuid", "uuid", "uuid", "text"],
    );
    assert.equal(f2.worker_account_id, f1.worker_account_id);
    assert.equal(f2.app_user_id, f1.app_user_id);
    assert.equal(f2.resumed, true);

    // Unique index worker_accounts_worker_id_uidx rejects 2nd worker_account for same worker_id
    await assert.rejects(
      setup.query(
        `insert into public.worker_accounts (
           worker_id, cccd_normalized, cccd_last4, internal_login_code, display_name, account_state
         ) values ($1::uuid, '009095999999', '9999', $2, 'Dup Uidx', 'PROVISIONING')`,
        [wpConc.worker_id, `nld_${"b".repeat(32)}`],
      ),
      /worker_accounts_worker_id_uidx/i,
    );
  });

  it("4. Backfills legacy worker_accounts (mapped vs all 5 review queue reasons), masks PII, and auto-links after hold resolve", async () => {
    let legCodeSeq = 1;
    const insertLegacyAccount = async ({ cccd, displayName, accountState = "ACTIVE", workerId = null, revokedEntryId = null, verifiedEntryId = null }) => {
      const loginCode = `nld_${String(legCodeSeq++).padStart(32, "0")}`;
      const aId = nextUuid();
      await setup.query("insert into auth.users(id, email) values ($1::uuid, $2)", [aId, `${loginCode}@hrpartner.vn`]);
      const { rows: [uRow] } = await setup.query(
        `insert into public.direct_entry_app_users(auth_subject, display_name, enabled, authz_managed)
         values ($1::uuid, $2, true, true) returning app_user_id`,
        [aId, displayName ?? loginCode],
      );
      const { rows: [waRow] } = await setup.query(
        `insert into public.worker_accounts (
           worker_id, cccd_normalized, cccd_last4, internal_login_code, app_user_id,
           display_name, account_state, activated_at,
           locked_at, lock_reason, session_revoked_before, password_changed_at
         ) values (
           $1::uuid, $2, right($2, 4), $3, $4::uuid, $5, $6, now(),
           case when $6 = 'LOCKED' then now() else null end,
           case when $6 = 'LOCKED' then 'Legacy lock' else null end,
           '2026-10-02T00:00:00Z'::timestamptz,
           '2026-10-03T00:00:00Z'::timestamptz
         ) returning worker_account_id`,
        [workerId, cccd, loginCode, uRow.app_user_id, displayName ?? loginCode, accountState],
      );
      if (verifiedEntryId) {
        await setup.query(
          `insert into public.worker_account_entry_links (worker_account_id, entry_id, link_state, verified_cccd_snapshot, verified_entry_version, verified_at, verified_by_app_user_id)
           values ($1::uuid, $2::uuid, 'VERIFIED', $3, 1, now(), $4::uuid)`,
          [waRow.worker_account_id, verifiedEntryId, cccd, OWNER.app],
        );
      }
      if (revokedEntryId) {
        await setup.query(
          `insert into public.worker_account_entry_links (worker_account_id, entry_id, link_state, verified_cccd_snapshot, verified_entry_version, verified_at, verified_by_app_user_id, revoked_at, revocation_reason)
           values ($1::uuid, $2::uuid, 'REVOKED', $3, 1, now(), $4::uuid, now(), 'MANUAL_REVOKED')`,
          [waRow.worker_account_id, revokedEntryId, cccd, OWNER.app],
        );
      }
      return { workerAccountId: waRow.worker_account_id, appUserId: uRow.app_user_id, loginCode };
    };

    // Case A: clean unique mapped account (ACTIVE auto-links epCleanAuto & preserves timestamps; plus LOCKED mapped account preserves lock_reason)
    const wpClean = await seedProfile({ displayName: "Legacy Clean", cccd: "009095000031" });
    const epClean1 = await seedEntry({ workerId: wpClean.worker_id, cccd: "009095000031", displayName: "Legacy Clean", projectId: PRJ_A });
    const epCleanRev = await seedEntry({ workerId: wpClean.worker_id, cccd: "009095000031", displayName: "Legacy Clean", projectId: PRJ_B });
    const epCleanAuto = await seedEntry({ workerId: wpClean.worker_id, cccd: "009095000031", displayName: "Legacy Clean", projectId: PRJ_A, firstWorkDate: "2026-10-20" });
    const accClean = await insertLegacyAccount({
      cccd: "009095000031",
      displayName: "Legacy Clean",
      accountState: "ACTIVE",
      verifiedEntryId: epClean1.entryId,
      revokedEntryId: epCleanRev.entryId,
    });
    const wpCleanLocked = await seedProfile({ displayName: "Legacy Locked", cccd: "009095000038" });
    const epCleanLocked1 = await seedEntry({ workerId: wpCleanLocked.worker_id, cccd: "009095000038", displayName: "Legacy Locked", projectId: PRJ_A });
    const accCleanLocked = await insertLegacyAccount({
      cccd: "009095000038",
      displayName: "Legacy Locked",
      accountState: "LOCKED",
      verifiedEntryId: epCleanLocked1.entryId,
    });

    // Case B: MISSING_PROFILE
    const accMissing = await insertLegacyAccount({ cccd: "009095000032", displayName: "Legacy Missing" });

    // Case C: CONFLICTING_CCCD (verified link points to profile with different CCCD)
    const wpDiffCccd = await seedProfile({ displayName: "Diff CCCD", cccd: "009095000099" });
    const epDiff = await seedEntry({ workerId: wpDiffCccd.worker_id, cccd: "009095000099", displayName: "Diff CCCD" });
    const accDiffCccd = await insertLegacyAccount({ cccd: "009095000033", displayName: "Legacy Diff CCCD", verifiedEntryId: epDiff.entryId });

    // Case D: CONFLICTING_PROFILES (2 verified links pointing to 2 distinct profiles)
    const wpConf1 = await seedProfile({ displayName: "Conf P1", cccd: "009095000034" });
    const wpConf2 = await seedProfile({ displayName: "Conf P2", cccd: "009095000098" });
    const epC1 = await seedEntry({ workerId: wpConf1.worker_id, cccd: "009095000034", displayName: "Conf P1" });
    const epC2 = await seedEntry({ workerId: wpConf2.worker_id, cccd: "009095000098", displayName: "Conf P2" });
    const accConfProf = await insertLegacyAccount({ cccd: "009095000034", displayName: "Legacy Conf Prof", verifiedEntryId: epC1.entryId });
    await setup.query(
      `insert into public.worker_account_entry_links (worker_account_id, entry_id, link_state, verified_cccd_snapshot, verified_entry_version, verified_at, verified_by_app_user_id)
       values ($1::uuid, $2::uuid, 'VERIFIED', '009095000034', 1, now(), $3::uuid)`,
      [accConfProf.workerAccountId, epC2.entryId, OWNER.app],
    );

    // Case E: IDENTITY_REVIEW_HOLD_OPEN + Step 4 hold resolve auto-link
    const epHoldLegacy = await seedEntry({ workerId: null, cccd: "009095000035", displayName: "Hold Resolve Legacy", dob: null });
    const { rows: [holdRow] } = await setup.query(
      `insert into public.worker_identity_review_holds (hold_status, hold_reason, target_entry_id, source_entry_ids, national_id_normalized)
       values ('OPEN', 'LEGACY_MISSING_DOB', $1::uuid, array[$1::uuid], '009095000035') returning hold_id`,
      [epHoldLegacy.entryId],
    );
    const accHold = await insertLegacyAccount({ cccd: "009095000035", displayName: "Legacy Hold", verifiedEntryId: epHoldLegacy.entryId });

    // Case F: PROFILE_ALREADY_HAS_ACCOUNT (existing account owns wpAlready; 2nd unlinked legacy account resolves cleanly to same wpAlready)
    const wpAlready = await seedProfile({ displayName: "Already Has Acc", cccd: "009095000036" });
    const epAlready = await seedEntry({ workerId: wpAlready.worker_id, cccd: "009095000036", displayName: "Already Has Acc" });
    await insertLegacyAccount({ cccd: "009095000037", displayName: "Owner 1", workerId: wpAlready.worker_id });
    const accDupTarget = await insertLegacyAccount({ cccd: "009095000036", displayName: "Owner 2", verifiedEntryId: epAlready.entryId });

    // Dry run first -> 0 DB writes
    const dry = await serviceRpc("worker_account_backfill_worker_id_links", [true], ["boolean"]);
    assert.equal(dry.dry_run, true);
    assert.equal(dry.mapped_count, 2);
    assert.equal(dry.review_queue_count, 5);
    assert.equal(JSON.stringify(dry).match(/\b009095\d{6}\b/), null, "Dry-run report must mask CCCDs");

    // Apply backfill
    const applied = await serviceRpc("worker_account_backfill_worker_id_links", [false], ["boolean"]);
    assert.equal(applied.dry_run, false);
    assert.equal(applied.mapped_count, 2);
    assert.equal(applied.review_queue_count, 5);
    assert.ok(applied.mapped_items.some((m) => m.worker_account_id === accClean.workerAccountId));
    assert.ok(applied.mapped_items.some((m) => m.worker_account_id === accCleanLocked.workerAccountId));

    // Check preserved fields, REVOKED link untouched, auto-link created on epCleanAuto, event emitted
    const { rows: [waCleanAfter] } = await setup.query(
      `select worker_id, app_user_id, internal_login_code, account_state, session_revoked_before, password_changed_at from public.worker_accounts where worker_account_id = $1::uuid`,
      [accClean.workerAccountId],
    );
    assert.equal(waCleanAfter.worker_id, wpClean.worker_id);
    assert.equal(waCleanAfter.app_user_id, accClean.appUserId);
    assert.equal(waCleanAfter.internal_login_code, accClean.loginCode);
    assert.equal(waCleanAfter.account_state, "ACTIVE");
    assert.equal(new Date(waCleanAfter.session_revoked_before).toISOString(), "2026-10-02T00:00:00.000Z");
    assert.equal(new Date(waCleanAfter.password_changed_at).toISOString(), "2026-10-03T00:00:00.000Z");

    const { rows: [waLockedAfter] } = await setup.query(
      `select worker_id, account_state, lock_reason from public.worker_accounts where worker_account_id = $1::uuid`,
      [accCleanLocked.workerAccountId],
    );
    assert.equal(waLockedAfter.worker_id, wpCleanLocked.worker_id);
    assert.equal(waLockedAfter.account_state, "LOCKED");
    assert.equal(waLockedAfter.lock_reason, "Legacy lock");

    const { rows: cleanLinks } = await setup.query(
      `select entry_id, link_state from public.worker_account_entry_links where worker_account_id = $1::uuid`,
      [accClean.workerAccountId],
    );
    assert.equal(cleanLinks.find((l) => l.entry_id === epCleanRev.entryId)?.link_state, "REVOKED");
    assert.equal(cleanLinks.find((l) => l.entry_id === epCleanAuto.entryId)?.link_state, "VERIFIED");

    const { rows: reviewRows } = await setup.query(
      `select worker_account_id, review_reason, evidence::text as ev_text from public.worker_account_mapping_reviews where review_status = 'OPEN'`,
    );
    const reasonByAcc = new Map(reviewRows.map((r) => [r.worker_account_id, r.review_reason]));
    assert.equal(reasonByAcc.get(accMissing.workerAccountId), "MISSING_PROFILE");
    assert.equal(reasonByAcc.get(accDiffCccd.workerAccountId), "CONFLICTING_CCCD");
    assert.equal(reasonByAcc.get(accConfProf.workerAccountId), "CONFLICTING_PROFILES");
    assert.equal(reasonByAcc.get(accHold.workerAccountId), "IDENTITY_REVIEW_HOLD_OPEN");
    assert.equal(reasonByAcc.get(accDupTarget.workerAccountId), "PROFILE_ALREADY_HAS_ACCOUNT");
    for (const r of reviewRows) {
      assert.equal(r.ev_text.match(/\b009095\d{6}\b/), null, "evidence must contain masked CCCD only");
    }

    // Re-running apply is idempotent (0 newly mapped)
    const rerun = await serviceRpc("worker_account_backfill_worker_id_links", [false], ["boolean"]);
    assert.equal(rerun.mapped_count, 0);

    // Step 4 hold resolve triggers auto-link by worker_id/CCCD when an ACTIVE account matches and no OPEN mapping review blocks it
    const epAuto1 = await seedEntry({ workerId: null, cccd: "009095000039", displayName: "Hold Auto Link 1", dob: null });
    const epAuto2 = await seedEntry({ workerId: null, cccd: "009095000039", displayName: "Hold Auto Link 2", projectId: PRJ_B });
    const { rows: [holdAutoRow] } = await setup.query(
      `insert into public.worker_identity_review_holds (hold_status, hold_reason, target_entry_id, source_entry_ids, national_id_normalized)
       values ('OPEN', 'LEGACY_MISSING_DOB', $1::uuid, array[$1::uuid, $2::uuid], '009095000039') returning hold_id`,
      [epAuto1.entryId, epAuto2.entryId],
    );
    await insertLegacyAccount({ cccd: "009095000039", displayName: "Hold Auto Acc" });
    const recRes = await serviceRpc(
      "worker_identity_reconcile_legacy_hold",
      [OWNER.app, holdAutoRow.hold_id, [epAuto1.entryId, epAuto2.entryId], "CREATE_NEW", null, "Hold Auto Link", "1992-02-02", "MALE", null, null, null, null, "Resolve & auto-link"],
      ["uuid", "uuid", "uuid[]", "text", "uuid", "text", "date", "text", "text", "text", "date", "text", "text"],
    );
    assert.equal(recRes.hold_status, "RESOLVED");
    assert.equal(recRes.account_links_created_count, 2);
  });

  it("5. Selects per-field merge values accurately (status-edit non-bump, invalid discard, tie-breaker) and backfills empty fields respecting direct edits", async () => {
    const cccd = "009095000041";
    const epOld = await seedEntry({
      workerId: null,
      cccd,
      displayName: "Nguyễn Mới Nhất",
      dob: "15/08/1992",
      gender: "MALE",
      phone: "0911111111",
      address: "Hà Nội cũ",
      issuedAt: "01/02/2020",
      issuedPlace: "Cục CSQLHC cũ",
      projectId: PRJ_A,
      firstWorkDate: "2026-09-01",
      createdAt: "2026-09-01T10:00:00Z",
      status: null,
    });
    const epNew = await seedEntry({
      workerId: null,
      cccd,
      displayName: "", // empty display_name with valid 12-digit CCCD -> discarded by normalizer
      dob: "31/02/1995", // invalid calendar date -> discarded by flexible date parser
      gender: null, // omitted -> fallback to epOld
      phone: "0922222222", // valid newer phone!
      address: "--", // placeholder -> discarded unless updated
      issuedAt: "2022-03-04", // valid newer issued_at!
      issuedPlace: null,
      projectId: PRJ_B,
      firstWorkDate: "2026-10-05",
      createdAt: "2026-10-05T10:00:00Z",
      status: null,
    });

    // Simulate an unrelated employment-status OFF edit at 2026-11-01 on epOld (does NOT touch worker_details!)
    const { rows: [rsnOld] } = await setup.query(
      "insert into public.direct_entry_restricted_reasons(actor_user_id, reason_text) values ($1::uuid, 'Offboard only') returning reason_id",
      [OWNER.app],
    );
    const { rows: [{ worker_details: wdOld }] } = await setup.query("select worker_details from public.direct_entries where entry_id = $1::uuid", [epOld.entryId]);
    const { rows: [oldRev] } = await setup.query(
      `insert into public.direct_entry_revisions (
         entry_id, version, actor_user_id, reason_id, before_snapshot, after_snapshot, created_at
       ) values ($1::uuid, 2, $2::uuid, $3::uuid, $4::jsonb, $4::jsonb, '2026-11-01T00:00:00Z')
       returning revision_id`,
      [epOld.entryId, OWNER.app, rsnOld.reason_id, JSON.stringify({ worker_details: wdOld })],
    );
    await setup.query(
      `insert into public.direct_entry_worker_revision_snapshots (revision_id, entry_id, version, before_snapshot, after_snapshot, created_at)
       values ($1::uuid, $2::uuid, 2, $3::jsonb, $3::jsonb, '2026-11-01T00:00:00Z')`,
      [oldRev.revision_id, epOld.entryId, JSON.stringify({ worker_details: wdOld })],
    );

    // Insert a real address revision on epNew at 2026-10-15
    const { rows: [rsnNew] } = await setup.query(
      "insert into public.direct_entry_restricted_reasons(actor_user_id, reason_text) values ($1::uuid, 'Fix addr') returning reason_id",
      [OWNER.app],
    );
    const { rows: [{ worker_details: wdNewBefore }] } = await setup.query("select worker_details from public.direct_entries where entry_id = $1::uuid", [epNew.entryId]);
    const { rows: [{ worker_details: wdNewAfter }] } = await setup.query(
      `update public.direct_entries
          set worker_details = jsonb_set(worker_details, '{address}', '{"state":"provided","value":"Bắc Ninh mới"}'::jsonb),
              version = 2
        where entry_id = $1::uuid
        returning worker_details`,
      [epNew.entryId],
    );
    const { rows: [addrRev] } = await setup.query(
      `insert into public.direct_entry_revisions (
         entry_id, version, actor_user_id, reason_id, before_snapshot, after_snapshot, created_at
       ) values ($1::uuid, 2, $2::uuid, $3::uuid, $4::jsonb, $5::jsonb, '2026-10-15T00:00:00Z')
       returning revision_id`,
      [epNew.entryId, OWNER.app, rsnNew.reason_id, JSON.stringify({ worker_details: wdNewBefore }), JSON.stringify({ worker_details: wdNewAfter })],
    );
    await setup.query(
      `insert into public.direct_entry_worker_revision_snapshots (revision_id, entry_id, version, before_snapshot, after_snapshot, created_at)
       values ($1::uuid, $2::uuid, 2, $3::jsonb, $4::jsonb, '2026-10-15T00:00:00Z')`,
      [addrRev.revision_id, epNew.entryId, JSON.stringify({ worker_details: wdNewBefore }), JSON.stringify({ worker_details: wdNewAfter })],
    );

    const { rows: [hold] } = await setup.query(
      `insert into public.worker_identity_review_holds (hold_status, hold_reason, target_entry_id, source_entry_ids, national_id_normalized)
       values ('OPEN', 'LEGACY_IDENTITY_CONFLICT', $1::uuid, array[$1::uuid, $2::uuid], $3) returning hold_id`,
      [epNew.entryId, epOld.entryId, cccd],
    );

    const holdsPage = await serviceRpc("worker_identity_list_review_holds_paged", [OWNER.app, "OPEN", 20, 0], ["uuid", "text", "integer", "integer"]);
    const hItem = holdsPage.items.find((h) => h.hold_id === hold.hold_id);
    assert.ok(hItem);
    assert.equal(hItem.proposed_fields.display_name, "Nguyễn Mới Nhất");
    assert.equal(hItem.proposed_fields.date_of_birth, "1992-08-15");
    assert.equal(hItem.proposed_fields.gender, "MALE");
    assert.equal(hItem.proposed_fields.phone, "0922222222");
    assert.equal(hItem.proposed_fields.address, "Bắc Ninh mới");
    assert.equal(hItem.proposed_fields.national_id_issued_at, "2022-03-04");
    assert.equal(hItem.proposed_fields.national_id_issued_place, "Cục CSQLHC cũ");
    // Unrelated status edit at 2026-11-01 MUST NOT bump epOld's display_name timestamp above 2026-09-01
    const oldSrc = hItem.source_entries.find((s) => s.entry_id === epOld.entryId);
    assert.ok(oldSrc.created_at);
    assert.ok(oldSrc.field_candidates.display_name.last_modified_at.startsWith("2026-09-01"));

    // Resolve hold and verify field_provenance is returned and persisted on worker_profile_revisions
    const rec = await serviceRpc(
      "worker_identity_reconcile_legacy_hold",
      [
        OWNER.app, hold.hold_id, [epOld.entryId, epNew.entryId], "CREATE_NEW", null,
        hItem.proposed_fields.display_name, hItem.proposed_fields.date_of_birth,
        hItem.proposed_fields.gender, hItem.proposed_fields.phone,
        hItem.proposed_fields.address, hItem.proposed_fields.national_id_issued_at,
        hItem.proposed_fields.national_id_issued_place, "Reconcile 7 fields",
      ],
      ["uuid", "uuid", "uuid[]", "text", "uuid", "text", "date", "text", "text", "text", "date", "text", "text"],
    );
    assert.equal(rec.field_provenance.phone.source_entry_id, epNew.entryId);
    const { rows: [revRow] } = await setup.query(
      `select field_provenance from public.worker_profile_revisions where worker_id = $1::uuid order by version asc limit 1`,
      [rec.worker_id],
    );
    assert.equal(revRow.field_provenance.address.source_entry_id, epNew.entryId);

    // Already-merged empty-field backfill: fills missing phone, preserves direct-cleared address, leaves direct_entries untouched
    const wpMerged = await seedProfile({
      displayName: "Đã Gộp Thiếu Field",
      cccd: "009095000042",
      dob: "1991-01-02",
      gender: "FEMALE",
      phone: null,
      address: null,
      sourceFlow: "RECONCILE_MERGE",
    });
    const epMerged = await seedEntry({
      workerId: wpMerged.worker_id,
      cccd: "009095000042",
      displayName: "Đã Gộp Thiếu Field",
      phone: "0933333333",
      address: "Should Not Overwrite Direct Clear",
    });
    const { rows: [{ version: epVerBefore }] } = await setup.query("select version from public.direct_entries where entry_id = $1::uuid", [epMerged.entryId]);
    // Record an explicit INTAKE_UPDATE clear of `address`
    await setup.query(
      `insert into public.worker_profile_revisions (
         worker_id, version, source_flow, actor_user_id, changed_fields, before_snapshot, after_snapshot
       ) values ($1::uuid, 2, 'INTAKE_UPDATE', $2::uuid, array['address'], '{"address":"Old"}'::jsonb, '{"address":null}'::jsonb)`,
      [wpMerged.worker_id, OWNER.app],
    );
    await setup.query(`update public.worker_profiles set version = 2 where worker_id = $1::uuid`, [wpMerged.worker_id]);

    const bfDry = await serviceRpc("worker_identity_backfill_profile_empty_fields", [OWNER.app, [wpMerged.worker_id], true], ["uuid", "uuid[]", "boolean"]);
    assert.equal(bfDry.updated_count, 1);
    assert.ok(bfDry.updated_items[0].filled_fields.includes("phone"));
    assert.ok(bfDry.updated_items[0].skipped_protected_fields.includes("address"));

    const bfApp = await serviceRpc("worker_identity_backfill_profile_empty_fields", [OWNER.app, [wpMerged.worker_id], false], ["uuid", "uuid[]", "boolean"]);
    assert.equal(bfApp.updated_count, 1);
    const { rows: [wpAfterBf] } = await setup.query(`select phone, address from public.worker_profiles where worker_id = $1::uuid`, [wpMerged.worker_id]);
    assert.equal(wpAfterBf.phone, "0933333333");
    assert.equal(wpAfterBf.address, null);
    const { rows: [{ version: epVerAfter }] } = await setup.query("select version from public.direct_entries where entry_id = $1::uuid", [epMerged.entryId]);
    assert.equal(epVerAfter, epVerBefore, "direct_entries must remain untouched");
  });

  it("6. Enforces strict ACL/RLS boundary on worker_account_mapping_reviews and all R3 RPCs", async () => {
    for (const role of ["anon", "authenticated"]) {
      await assert.rejects(roleRpcOn(setup, role, "worker_account_backfill_worker_id_links", [true], ["boolean"]), /permission denied/i);
      await assert.rejects(roleRpcOn(setup, role, "worker_account_get_profile_status", [OWNER.auth, OWNER.app, nextUuid()], ["uuid", "uuid", "uuid"]), /permission denied/i);
      await assert.rejects(roleRpcOn(setup, role, "worker_account_provision_profile_begin", [OWNER.auth, OWNER.app, nextUuid(), 1, "x", nextKey("acl")], ["uuid", "uuid", "uuid", "integer", "text", "text"]), /permission denied/i);
      await assert.rejects(roleRpcOn(setup, role, "worker_account_provision_profile_finalize", [OWNER.auth, OWNER.app, nextUuid(), nextUuid(), nextUuid(), nextUuid(), nextKey("aclf")], ["uuid", "uuid", "uuid", "uuid", "uuid", "uuid", "text"]), /permission denied/i);
      await assert.rejects(roleRpcOn(setup, role, "worker_identity_backfill_profile_empty_fields", [OWNER.app, null, true], ["uuid", "uuid[]", "boolean"]), /permission denied/i);

      await setup.query("begin");
      await assert.rejects(
        (async () => {
          await setup.query(`set local role ${role}`);
          return setup.query("select * from public.worker_account_mapping_reviews limit 1");
        })(),
        /permission denied/i,
      );
      await setup.query("rollback").catch(() => {});
    }
  });
});
