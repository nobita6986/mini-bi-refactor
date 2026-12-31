/**
 * PR #132 — Borrowed National ID per Work Episode ("Muon CCCD cua NLD") — PostgreSQL 18 Acceptance Suite.
 *
 * Verifies Migration #374 (`20261220150000_worker_borrowed_cccd_episodes.sql`) end-to-end:
 *   1. Migration hygiene (zero CR, zero '@', zero BOM), zero `borrowed_reason` column,
 *      4 columns + CHECK constraint + partial index on `public.direct_entries`, and strict ACLs.
 *   2. Per-episode isolation invariant: worker B creates independent `worker_profiles` row
 *      (including without own CCCD via `allow_without_national_id: true`) and attaches to a project
 *      with holder A's borrowed CCCD. Verifies B's `worker_profiles.national_id_normalized` stays NULL,
 *      B's `worker_details.national_id` stays omitted, and holder A's `worker_profiles` + `worker_accounts`
 *      are completely untouched (no auto-link / no merge).
 *   3. Mandatory pair validation (`BORROWED_HOLDER_NAME_REQUIRED`, `BORROWED_HOLDER_CCCD_INVALID`) on
 *      attach, full-profile batch, and privileged edit; toggling `is_borrowed_id = false` clears all 3 columns.
 *   4. Read projection, directory list/search & `p_borrowed_id_only` filter (matches borrowed holder name
 *      & borrowed CCCD suffix while preserving zero raw-CCCD matching on normal workers).
 *   5. Workday Payroll candidate loading (`workday_payroll_get_matching_context_v1`) & worker search
 *      (`workday_payroll_search_workers_v1`) return borrowed holder metadata + SHA-256 hash.
 *   6. Salary Advance (`salary_advance_list_project_workers`, `salary_advance_create_request`,
 *      `salary_advance_list_requests`, `salary_advance_get_request_detail`): allows BOTH `CASH` and
 *      `BANK_TRANSFER` (relaxing `BANK_ACCOUNT_NOT_SELF_OWNED`) strictly for `is_borrowed_id = true`,
 *      never triggers `WORKER_DUPLICATE_CCCD`, exposes borrowed fields, while keeping
 *      `BANK_ACCOUNT_NOT_SELF_OWNED` strictly enforced for `is_borrowed_id = false`.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { Client } from "pg";

import {
  runMigrationApply,
  WORKER_ACCOUNT_USERNAME_AND_MULTI_LOGIN_DIRECTORY_RETIRED_SIGNATURES,
  WORKER_BORROWED_CCCD_ADDED_RPC_SIGNATURES,
  WORKER_BORROWED_CCCD_INTERNAL_SIGNATURES,
  WORKER_BORROWED_CCCD_MIGRATION_NAME,
} from "./lib/migration-validation.mjs";

const ROOT = process.cwd();
const MIGRATION_DIR = path.join(ROOT, "supabase", "migrations");
const TEST_DB = "worker_borrowed_cccd_test";

let seq = 1;
function nextUuid() {
  return `b3740000-0000-4000-8000-${String(seq++).padStart(12, "0")}`;
}

function sha256Hex(text) {
  return crypto.createHash("sha256").update(text, "utf8").digest("hex");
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

async function connect(port, database) {
  const client = new Client({
    host: "127.0.0.1",
    port,
    user: "postgres",
    database,
  });
  await client.connect();
  return client;
}

async function svcRpc(client, fnName, argsSql, params) {
  await client.query("begin");
  try {
    await client.query("set local role service_role");
    const { rows } = await client.query(`select public.${fnName}(${argsSql}) as res`, params);
    await client.query("commit");
    return rows[0]?.res ?? null;
  } catch (err) {
    await client.query("rollback").catch(() => {});
    throw err;
  }
}

describe("PR #132 Borrowed CCCD per Work Episode (PostgreSQL 18)", () => {
  const initdb = binary("initdb");
  const pgCtl = binary("pg_ctl");

  if (!initdb || !pgCtl) {
    it("requires local PostgreSQL 18 binaries", { skip: "PostgreSQL 18 binaries not found" }, () => {});
    return;
  }

  let tempDir;
  let dataDir;
  let port;
  let admin;
  let client;
  let serverStarted = false;

  const ADMIN = { sub: nextUuid(), uid: nextUuid(), name: "Admin Borrowed" };
  const PM = { sub: nextUuid(), uid: nextUuid(), name: "QLDA Borrowed" };
  const ACCT = { sub: nextUuid(), uid: nextUuid(), name: "Accountant Borrowed" };

  const PRJ_1 = "borrowed_prj_1";
  const PRJ_2 = "borrowed_prj_2";
  const HOLDER_A_CCCD = "001095001122";
  const HOLDER_A_NAME = "Nguyễn Văn A";
  const NORMAL_C_CCCD = "038092009988";

  let teamId;
  let recruiterId;
  let periodId;
  let holderAWorkerId;
  let holderAAccountId;
  let holderAEntryId;
  let workerBId;
  let workerBEntryId;
  let workerCId;
  let workerCEntryId;
  let todayVn;

  async function seedUser(u, empCode, deptId) {
    await client.query(`insert into auth.users (id) values ($1::uuid) on conflict do nothing`, [u.sub]);
    await client.query(
      `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
       values ($1::uuid, $2::uuid, $3, true, true, 1)`,
      [u.uid, u.sub, u.name],
    );
    const personId = nextUuid();
    await client.query(
      `insert into public.organization_persons (person_id, employee_code, full_name, joined_on, status, version)
       values ($1::uuid, $2, $3, '2025-01-01', 'ACTIVE', 1)`,
      [personId, empCode, u.name],
    );
    await client.query(
      `insert into public.organization_account_person_links (app_user_id, person_id, started_at, reason)
       values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'borrowed cccd seed')`,
      [u.uid, personId],
    );
    await client.query(
      `insert into public.organization_person_department_memberships (person_id, department_id, started_at, reason)
       values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'borrowed cccd seed')`,
      [personId, deptId],
    );
  }

  before(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "worker-borrowed-cccd-pg-"));
    dataDir = path.join(tempDir, "data");
    port = await freePort();

    runBin(initdb, ["-D", dataDir, "-U", "postgres", "-A", "trust", "--encoding=UTF8", "--no-locale"], { ignoreOutput: true });
    runBin(
      pgCtl,
      ["-D", dataDir, "-l", path.join(tempDir, "pg.log"), "-w", "-o", `-F -k "" -h 127.0.0.1 -p ${port}`, "start"],
      { ignoreOutput: true },
    );
    serverStarted = true;

    admin = await connect(port, "postgres");
    await admin.query(`create database ${TEST_DB}`);

    client = await connect(port, TEST_DB);
    await client.query(
      "create role anon nologin; create role authenticated nologin;" +
        " create role service_role nologin bypassrls;" +
        " create schema auth; create table auth.users (id uuid primary key);" +
        " create table public.schema_migrations (version text primary key, checksum text not null, applied_at timestamptz not null default now());",
    );

    await runMigrationApply({
      directory: MIGRATION_DIR,
      loadConfig: async () => ({
        databaseUrl: `postgresql://postgres@127.0.0.1:${port}/${TEST_DB}`,
        projectRef: "local",
        usesPooler: false,
      }),
      createClient: (url) => new Client({ connectionString: url }),
      log: () => {},
      errorLog: console.error,
    });

    const { rows: [dateRow] } = await client.query(`select public.direct_entry_authorization_date()::text as d`);
    todayVn = dateRow.d;

    const { rows: deptRows } = await client.query(
      `select department_id::text as id, system_key from public.organization_departments where is_active = true order by system_key nulls last`,
    );
    const deptRecId = deptRows.find((d) => d.system_key === "RECRUITMENT")?.id ?? deptRows[0].id;
    const deptAcctId = deptRows.find((d) => d.system_key === "ACCOUNTING")?.id ?? deptRows[0].id;

    await seedUser(ADMIN, "HRP8101", deptRecId);
    await seedUser(PM, "HRP8102", deptRecId);
    await seedUser(ACCT, "HRP8103", deptAcctId);

    // System admin group for ADMIN
    await client.query(
      `insert into public.authz_user_group_members (group_id, app_user_id, started_at, assigned_by_app_user_id)
       select g.group_id, $1::uuid, now() - interval '1 day', $1::uuid
         from public.authz_user_groups g
        where g.is_system_admin = true`,
      [ADMIN.uid],
    );

    // Projects & Bank
    await client.query(
      `insert into public.direct_entry_projects (project_id, display_name, active, version)
       values ($1, 'Borrowed Test Project 1', true, 1), ($2, 'Borrowed Test Project 2', true, 1)`,
      [PRJ_1, PRJ_2],
    );
    await client.query(
      `insert into public.direct_entry_banks (bank_id, display_name, active)
       values ('VCB', 'Vietcombank', true) on conflict (bank_id) do nothing`,
    );

    // Team & Recruiter
    teamId = nextUuid();
    recruiterId = nextUuid();
    await client.query(
      `insert into public.teams (team_id, code, display_name, active, version) values ($1::uuid, 'TEAM_BORROWED', 'Team Borrowed', true, 1)`,
      [teamId],
    );
    await client.query(
      `insert into public.recruiters (recruiter_id, display_name, active, version) values ($1::uuid, 'Recruiter Borrowed', true, 1)`,
      [recruiterId],
    );
    await client.query(
      `insert into public.direct_entry_app_user_recruiter_links (app_user_id, recruiter_id, verified, is_current, valid_from)
       values ($1::uuid, $2::uuid, true, true, '2025-01-01')`,
      [PM.uid, recruiterId],
    );
    await client.query(
      `insert into public.recruiter_provider_memberships (recruiter_id, provider_type, valid_from, is_current)
       values ($1::uuid, 'hrp', '2025-01-01', true)`,
      [recruiterId],
    );
    await client.query(
      `insert into public.recruiter_team_memberships (recruiter_id, team_id, valid_from, is_current)
       values ($1::uuid, $2::uuid, '2025-01-01', true)`,
      [recruiterId, teamId],
    );

    // Assign PM to PRJ_1 and ACCT as project accountant on PRJ_1
    await client.query(
      `insert into public.direct_entry_project_manager_assignments (project_id, manager_recruiter_id, valid_from, is_current)
       values ($1, $2::uuid, '2025-01-01', true)`,
      [PRJ_1, recruiterId],
    );
    await client.query("begin");
    await client.query("set local vendor_finance.admin_write_marker = 'on'");
    await client.query(
      `insert into public.vendor_finance_project_accountants (project_id, accountant_user_id, version, valid_from, assigned_by_user_id, assign_reason)
       values ($1, $2::uuid, 1, '2025-01-01', $3::uuid, 'Seed Acct Borrowed')`,
      [PRJ_1, ACCT.uid, ADMIN.uid],
    );
    await client.query("commit");

    // Workday recon period covering todayVn
    const periodRes = await svcRpc(
      client,
      "workday_payroll_upsert_period_v1",
      "$1::text, $2::uuid, null, $3::text, $4::text, $5::date, $6::date, 'OPEN'",
      [ADMIN.sub, ADMIN.uid, "2026-12-BORROWED", "Ky 12/2026 Borrowed", "2026-12-01", "2026-12-31"],
    );
    periodId = periodRes.period.period_id;

    // Create Holder A's own profile + active episode at PRJ_2 + worker_account
    const resA = await svcRpc(
      client,
      "worker_identity_create_profile",
      "$1::uuid, $2::uuid, $3::jsonb, $4::text",
      [
        ADMIN.sub,
        ADMIN.uid,
        JSON.stringify({
          national_id: HOLDER_A_CCCD,
          display_name: HOLDER_A_NAME,
          phone: "0901112233",
        }),
        "idem_create_a_1",
      ],
    );
    holderAWorkerId = resA.profile.worker_id;

    const attachA = await svcRpc(
      client,
      "worker_identity_attach_project",
      "$1::uuid, $2::uuid, $3::uuid, $4::jsonb, $5::text",
      [
        ADMIN.sub,
        ADMIN.uid,
        holderAWorkerId,
        JSON.stringify({
          project_id: PRJ_2,
          first_work_date: todayVn,
          recruiter_id: recruiterId,
          labor_type: "TEMPORARY",
          employment_status: "ON",
          submission_state: "SUBMITTED",
        }),
        "idem_attach_a_1",
      ],
    );
    holderAEntryId = attachA.entry_id;

    holderAAccountId = nextUuid();
    const holderAAuthId = nextUuid();
    const holderAAppUserId = nextUuid();
    await client.query(
      `insert into auth.users (id, email) values ($1::uuid, 'holder.a@example.test')`,
      [holderAAuthId],
    );
    await client.query(
      `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
       values ($1::uuid, $2::uuid, $3, true, true, 1)`,
      [holderAAppUserId, holderAAuthId, HOLDER_A_NAME],
    );
    await client.query(
      `insert into public.worker_accounts (
         worker_account_id, cccd_normalized, cccd_last4, internal_login_code,
         app_user_id, display_name, account_state, activated_at
       ) values ($1::uuid, $2, $3, 'nld_0000000000000000000000000000000a', $4::uuid, $5, 'ACTIVE', now())`,
      [holderAAccountId, HOLDER_A_CCCD, HOLDER_A_CCCD.slice(-4), holderAAppUserId, HOLDER_A_NAME],
    );
  });

  after(async () => {
    await client?.end().catch(() => {});
    await admin?.end().catch(() => {});
    if (serverStarted) {
      spawnSync(pgCtl, ["-D", dataDir, "-m", "immediate", "stop"], { stdio: "ignore", windowsHide: true });
    }
    if (tempDir) await rm(tempDir, { recursive: true, force: true }).catch(() => {});
  });

  it("1. enforces SQL hygiene, schema, CHECK constraint, partial index, and zero borrowed_reason", async () => {
    const raw = await readFile(path.join(MIGRATION_DIR, WORKER_BORROWED_CCCD_MIGRATION_NAME));
    assert.equal(raw.includes(0x0d), false, "Migration #374 must use LF only (no CR bytes)");
    assert.equal(raw.includes(0x40), false, "Migration #374 must contain zero '@' bytes");
    assert.equal(raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf, false, "Migration #374 must have no UTF-8 BOM");

    const { rows: cols } = await client.query(
      `select column_name
         from information_schema.columns
        where table_schema = 'public'
          and table_name = 'direct_entries'
          and column_name like '%borrowed%'
        order by column_name`,
    );
    assert.deepEqual(
      cols.map((c) => c.column_name),
      [
        "borrowed_holder_cccd_hash",
        "borrowed_holder_cccd_normalized",
        "borrowed_holder_full_name",
        "is_borrowed_id",
      ],
    );

    const { rows: idxs } = await client.query(
      `select indexname from pg_indexes
        where schemaname = 'public' and tablename = 'direct_entries'
          and indexname = 'direct_entries_project_borrowed_cccd_hash_idx'`,
    );
    assert.equal(idxs.length, 1, "partial index direct_entries_project_borrowed_cccd_hash_idx must exist");

    // CHECK constraint rejects invalid combinations at DB layer
    await assert.rejects(
      client.query(
        `update public.direct_entries
            set is_borrowed_id = true,
                borrowed_holder_full_name = null,
                borrowed_holder_cccd_normalized = $1,
                borrowed_holder_cccd_hash = $2,
                version = version + 1
          where entry_id = $3::uuid`,
        [HOLDER_A_CCCD, sha256Hex(HOLDER_A_CCCD), holderAEntryId],
      ),
      (err) => err.code === "23514",
      "CHECK must reject is_borrowed_id=true without borrowed_holder_full_name",
    );

    await assert.rejects(
      client.query(
        `update public.direct_entries
            set is_borrowed_id = true,
                borrowed_holder_full_name = 'Test A',
                borrowed_holder_cccd_normalized = '12345',
                borrowed_holder_cccd_hash = $1,
                version = version + 1
          where entry_id = $2::uuid`,
        [sha256Hex("12345"), holderAEntryId],
      ),
      (err) => err.code === "23514",
      "CHECK must reject non-12-digit borrowed_holder_cccd_normalized",
    );

    await assert.rejects(
      client.query(
        `update public.direct_entries
            set is_borrowed_id = false,
                borrowed_holder_full_name = 'Dangling',
                version = version + 1
          where entry_id = $1::uuid`,
        [holderAEntryId],
      ),
      (err) => err.code === "23514",
      "CHECK must reject non-null borrowed columns when is_borrowed_id = false",
    );

    const retiredByLaterMigrations = new Set(
      WORKER_ACCOUNT_USERNAME_AND_MULTI_LOGIN_DIRECTORY_RETIRED_SIGNATURES,
    );
    for (const sig of WORKER_BORROWED_CCCD_ADDED_RPC_SIGNATURES) {
      if (retiredByLaterMigrations.has(sig)) continue;
      const { rows: [acl] } = await client.query(
        `select has_function_privilege('anon', $1, 'EXECUTE') as anon_exec,
                has_function_privilege('authenticated', $1, 'EXECUTE') as auth_exec,
                has_function_privilege('service_role', $1, 'EXECUTE') as svc_exec`,
        [sig],
      );
      assert.deepEqual(acl, { anon_exec: false, auth_exec: false, svc_exec: true });
    }
    for (const sig of WORKER_BORROWED_CCCD_INTERNAL_SIGNATURES) {
      const { rows: [acl] } = await client.query(
        `select has_function_privilege('anon', $1, 'EXECUTE') as anon_exec,
                has_function_privilege('authenticated', $1, 'EXECUTE') as auth_exec,
                has_function_privilege('service_role', $1, 'EXECUTE') as svc_exec`,
        [sig],
      );
      assert.deepEqual(acl, { anon_exec: false, auth_exec: false, svc_exec: false });
    }
  });

  it("2. creates independent worker B profile without CCCD and attaches borrowed-ID episode without touching holder A", async () => {
    // Normal create without allow_without_national_id still rejects null national_id
    await assert.rejects(
      svcRpc(client, "worker_identity_create_profile", "$1::uuid, $2::uuid, $3::jsonb, $4::text", [
        ADMIN.sub,
        ADMIN.uid,
        JSON.stringify({ national_id: null, display_name: "Trần Thị B" }),
        "idem_reject_no_cccd",
      ]),
      /WORKER_NATIONAL_ID_INVALID/,
    );

    // Worker B creates independent LEGACY_UNVERIFIED profile with NULL national_id
    const resB = await svcRpc(client, "worker_identity_create_profile", "$1::uuid, $2::uuid, $3::jsonb, $4::text", [
      ADMIN.sub,
      ADMIN.uid,
      JSON.stringify({
        national_id: null,
        allow_without_national_id: true,
        display_name: "Trần Thị B",
        phone: "0988777666",
      }),
      "idem_create_b_1",
    ]);
    assert.equal(resB.outcome, "CREATED");
    workerBId = resB.profile.worker_id;
    assert.notEqual(workerBId, holderAWorkerId, "Worker B must have an independent worker_id");
    assert.equal(resB.profile.national_id, null);
    assert.equal(resB.profile.identity_status, "LEGACY_UNVERIFIED");

    // Validation: is_borrowed_id = true requires BOTH name and 12-digit CCCD
    await assert.rejects(
      svcRpc(client, "worker_identity_attach_project", "$1::uuid, $2::uuid, $3::uuid, $4::jsonb, $5::text", [
        ADMIN.sub,
        ADMIN.uid,
        workerBId,
        JSON.stringify({
          project_id: PRJ_1,
          first_work_date: todayVn,
          recruiter_id: recruiterId,
          labor_type: "TEMPORARY",
          is_borrowed_id: true,
          borrowed_holder_full_name: "   ",
          borrowed_holder_cccd: HOLDER_A_CCCD,
        }),
        "idem_attach_b_bad_name",
      ]),
      /BORROWED_HOLDER_NAME_REQUIRED/,
    );

    await assert.rejects(
      svcRpc(client, "worker_identity_attach_project", "$1::uuid, $2::uuid, $3::uuid, $4::jsonb, $5::text", [
        ADMIN.sub,
        ADMIN.uid,
        workerBId,
        JSON.stringify({
          project_id: PRJ_1,
          first_work_date: todayVn,
          recruiter_id: recruiterId,
          labor_type: "TEMPORARY",
          is_borrowed_id: true,
          borrowed_holder_full_name: HOLDER_A_NAME,
          borrowed_holder_cccd: "000000000000",
        }),
        "idem_attach_b_bad_cccd",
      ]),
      /BORROWED_HOLDER_CCCD_INVALID/,
    );

    // Valid attach with borrowed CCCD + relative/holder bank account (not matching B's name!)
    const attachB = await svcRpc(
      client,
      "worker_identity_attach_project",
      "$1::uuid, $2::uuid, $3::uuid, $4::jsonb, $5::text",
      [
        ADMIN.sub,
        ADMIN.uid,
        workerBId,
        JSON.stringify({
          project_id: PRJ_1,
          first_work_date: todayVn,
          recruiter_id: recruiterId,
          labor_type: "TEMPORARY",
          employment_status: "ON",
          submission_state: "SUBMITTED",
          is_borrowed_id: true,
          borrowed_holder_full_name: HOLDER_A_NAME,
          borrowed_holder_cccd: HOLDER_A_CCCD,
          payment: {
            state: "provided",
            bank_id: "VCB",
            account_number: "1029384756",
            account_holder_name: HOLDER_A_NAME,
          },
        }),
        "idem_attach_b_1",
      ],
    );
    assert.equal(attachB.outcome, "CREATED");
    assert.equal(attachB.is_borrowed_id, true);
    assert.equal(attachB.borrowed_holder_full_name, HOLDER_A_NAME);
    assert.equal(attachB.borrowed_holder_cccd_masked, "***1122");
    workerBEntryId = attachB.entry_id;

    // CRITICAL ISOLATION INVARIANT CHECKS:
    const { rows: [wpB] } = await client.query(
      `select worker_id, national_id_normalized, national_id_kind, merged_into_worker_id
         from public.worker_profiles where worker_id = $1::uuid`,
      [workerBId],
    );
    assert.equal(wpB.national_id_normalized, null, "B's worker_profiles.national_id_normalized must stay NULL");
    assert.equal(wpB.national_id_kind, null);
    assert.equal(wpB.merged_into_worker_id, null, "B must NEVER be merged into holder A");

    const { rows: [deB] } = await client.query(
      `select worker_id, worker_details, is_borrowed_id, borrowed_holder_full_name,
              borrowed_holder_cccd_normalized, borrowed_holder_cccd_hash
         from public.direct_entries where entry_id = $1::uuid`,
      [workerBEntryId],
    );
    assert.equal(deB.worker_id, workerBId);
    assert.equal(deB.worker_details.national_id.state, "omitted", "Borrowed CCCD must NEVER be copied into worker_details.national_id");
    assert.equal(deB.is_borrowed_id, true);
    assert.equal(deB.borrowed_holder_full_name, HOLDER_A_NAME);
    assert.equal(deB.borrowed_holder_cccd_normalized, HOLDER_A_CCCD);
    assert.equal(deB.borrowed_holder_cccd_hash, sha256Hex(HOLDER_A_CCCD));

    // Holder A's worker_account has ZERO link to B's entry
    const { rows: aLinks } = await client.query(
      `select entry_id from public.worker_account_entry_links
        where worker_account_id = $1::uuid and entry_id = $2::uuid`,
      [holderAAccountId, workerBEntryId],
    );
    assert.equal(aLinks.length, 0, "Holder A's worker_accounts must NEVER be linked to worker B's episode");

    // Seed normal worker C at PRJ_1 with non-self-owned bank account (for contrast)
    const resC = await svcRpc(client, "worker_identity_create_profile", "$1::uuid, $2::uuid, $3::jsonb, $4::text", [
      ADMIN.sub,
      ADMIN.uid,
      JSON.stringify({ national_id: NORMAL_C_CCCD, display_name: "Lê Văn C" }),
      "idem_create_c_1",
    ]);
    workerCId = resC.profile.worker_id;
    const attachC = await svcRpc(
      client,
      "worker_identity_attach_project",
      "$1::uuid, $2::uuid, $3::uuid, $4::jsonb, $5::text",
      [
        ADMIN.sub,
        ADMIN.uid,
        workerCId,
        JSON.stringify({
          project_id: PRJ_1,
          first_work_date: todayVn,
          recruiter_id: recruiterId,
          labor_type: "TEMPORARY",
          employment_status: "ON",
          submission_state: "SUBMITTED",
          payment: {
            state: "provided",
            bank_id: "VCB",
            account_number: "9988776655",
            account_holder_name: "NGUOI LA KHAC",
          },
        }),
        "idem_attach_c_1",
      ],
    );
    workerCEntryId = attachC.entry_id;
  });

  it("3. supports read projection, directory search/filter (borrowed_id_only), and privileged edit", async () => {
    const detail = await svcRpc(
      client,
      "direct_entry_read_projection",
      "$1::uuid, $2::uuid, $3::uuid",
      [ADMIN.sub, ADMIN.uid, workerBEntryId],
    );
    assert.equal(detail.is_borrowed_id, true);
    assert.equal(detail.borrowed_holder_full_name, HOLDER_A_NAME);
    assert.equal(detail.borrowed_holder_cccd_masked, "***1122");
    assert.equal(detail.borrowed_holder_cccd, HOLDER_A_CCCD);

    // borrowed_id_only = true returns ONLY worker B's borrowed episode
    const onlyBorrowed = await svcRpc(
      client,
      "worker_identity_list_workers_filtered",
      "$1::uuid, 'all', null, null, null, null, 25, null, null, null, null, null, null, null, null, false, true",
      [ADMIN.uid],
    );
    assert.equal(onlyBorrowed.items.length, 1);
    assert.equal(onlyBorrowed.items[0].entry_id, workerBEntryId);
    assert.equal(onlyBorrowed.items[0].display_name, "Trần Thị B");
    assert.equal(onlyBorrowed.items[0].is_borrowed_id, true);
    assert.equal(onlyBorrowed.items[0].borrowed_holder_full_name, HOLDER_A_NAME);
    assert.equal(onlyBorrowed.items[0].borrowed_holder_cccd_masked, "***1122");

    // Search by borrowed holder name finds worker B
    const byHolderName = await svcRpc(
      client,
      "worker_identity_list_workers_filtered",
      "$1::uuid, 'all', null, null, $2::text, $3::text, 25, null, null, null, null, null, null, null, null, false, false",
      [ADMIN.uid, PRJ_1, "Nguyễn Văn A"],
    );
    assert.ok(byHolderName.items.some((r) => r.entry_id === workerBEntryId));

    // Search by borrowed CCCD suffix (4 digits) finds worker B
    const byHolderSuffix = await svcRpc(
      client,
      "worker_identity_list_workers_filtered",
      "$1::uuid, 'all', null, null, $2::text, $3::text, 25, null, null, null, null, null, null, null, null, false, false",
      [ADMIN.uid, PRJ_1, "1122"],
    );
    assert.ok(byHolderSuffix.items.some((r) => r.entry_id === workerBEntryId));

    // Existing security invariant: normal worker C's own raw CCCD must NOT match via p_search
    const byNormalCccd = await svcRpc(
      client,
      "worker_identity_list_workers_filtered",
      "$1::uuid, 'all', null, null, $2::text, $3::text, 25, null, null, null, null, null, null, null, null, false, false",
      [ADMIN.uid, PRJ_1, NORMAL_C_CCCD],
    );
    assert.equal(byNormalCccd.items.length, 0, "Normal worker raw CCCD must remain unsearchable via p_search");

    // Privileged edit updates borrowed holder name/CCCD, then clears on false, then restores
    const edit1 = await svcRpc(
      client,
      "direct_entry_privileged_edit",
      "$1::uuid, $2::uuid, $3::uuid, $4::integer, $5::jsonb, $6::text, $7::text",
      [
        ADMIN.sub,
        ADMIN.uid,
        workerBEntryId,
        1,
        JSON.stringify({
          is_borrowed_id: true,
          borrowed_holder_full_name: "Nguyễn Văn A Mới",
          borrowed_holder_cccd: "001095009999",
        }),
        "Cập nhật người cho mượn",
        "idem_edit_b_1",
      ],
    );
    assert.equal(edit1.version, 2);

    const edit2 = await svcRpc(
      client,
      "direct_entry_privileged_edit",
      "$1::uuid, $2::uuid, $3::uuid, $4::integer, $5::jsonb, $6::text, $7::text",
      [
        ADMIN.sub,
        ADMIN.uid,
        workerBEntryId,
        2,
        JSON.stringify({ is_borrowed_id: false }),
        "Tắt mượn CCCD",
        "idem_edit_b_2",
      ],
    );
    assert.equal(edit2.version, 3);
    const { rows: [cleared] } = await client.query(
      `select is_borrowed_id, borrowed_holder_full_name, borrowed_holder_cccd_normalized, borrowed_holder_cccd_hash
         from public.direct_entries where entry_id = $1::uuid`,
      [workerBEntryId],
    );
    assert.deepEqual(cleared, {
      is_borrowed_id: false,
      borrowed_holder_full_name: null,
      borrowed_holder_cccd_normalized: null,
      borrowed_holder_cccd_hash: null,
    });

    // Restore borrowed CCCD for downstream payroll & salary advance tests
    await svcRpc(
      client,
      "direct_entry_privileged_edit",
      "$1::uuid, $2::uuid, $3::uuid, $4::integer, $5::jsonb, $6::text, $7::text",
      [
        ADMIN.sub,
        ADMIN.uid,
        workerBEntryId,
        3,
        JSON.stringify({
          is_borrowed_id: true,
          borrowed_holder_full_name: HOLDER_A_NAME,
          borrowed_holder_cccd: HOLDER_A_CCCD,
        }),
        "Khôi phục mượn CCCD",
        "idem_edit_b_3",
      ],
    );
  });

  it("4. exposes borrowed-ID metadata & SHA-256 hash in Workday Payroll matching context and worker search", async () => {
    const ctx = await svcRpc(
      client,
      "workday_payroll_get_matching_context_v1",
      "$1::text, $2::uuid, $3::uuid, $4::text[]",
      [ADMIN.sub, ADMIN.uid, periodId, [PRJ_1]],
    );
    const candB = ctx.candidates.find((c) => c.worker_id === workerBId);
    assert.ok(candB, "Worker B must appear in PRJ_1 matching candidates");
    assert.equal(candB.full_name, "Trần Thị B");
    assert.equal(candB.national_id_hash, null);
    const epB = candB.episodes.find((ep) => ep.episode_id === workerBEntryId);
    assert.ok(epB);
    assert.equal(epB.is_borrowed_id, true);
    assert.equal(epB.borrowed_holder_full_name, HOLDER_A_NAME);
    assert.equal(epB.borrowed_holder_cccd_hash, sha256Hex(HOLDER_A_CCCD));
    assert.equal(epB.borrowed_holder_cccd_masked, "***1122");

    // Normal candidate C has is_borrowed_id = false
    const candC = ctx.candidates.find((c) => c.worker_id === workerCId);
    assert.ok(candC);
    assert.equal(candC.episodes[0].is_borrowed_id, false);
    assert.equal(candC.episodes[0].borrowed_holder_cccd_hash, null);

    // Search workers in PRJ_1 by holder A's name finds worker B
    const searchRes = await svcRpc(
      client,
      "workday_payroll_search_workers_v1",
      "$1::text, $2::uuid, $3::text, $4::text, 20",
      [ADMIN.sub, ADMIN.uid, PRJ_1, HOLDER_A_NAME],
    );
    const hitB = searchRes.workers.find((w) => w.entry_id === workerBEntryId);
    assert.ok(hitB, "workday_payroll_search_workers_v1 must match borrowed holder name");
    assert.equal(hitB.is_borrowed_id, true);
    assert.equal(hitB.borrowed_holder_full_name, HOLDER_A_NAME);
    assert.equal(hitB.borrowed_holder_cccd_masked, "***1122");
  });

  it("5. allows BANK_TRANSFER + CASH for borrowed-ID salary advance while keeping BANK_ACCOUNT_NOT_SELF_OWNED for normal episodes", async () => {
    const listed = await svcRpc(
      client,
      "salary_advance_list_project_workers",
      "$1::uuid, $2::uuid, $3::text, null, null, 25",
      [PM.sub, PM.uid, PRJ_1],
    );
    const saB = listed.workers.find((w) => w.worker_entry_id === workerBEntryId);
    assert.ok(saB, "Worker B must appear in PRJ_1 salary advance worker list");
    assert.equal(saB.is_eligible, true);
    assert.equal(saB.has_duplicate_cccd, false);
    assert.equal(saB.bank_transfer_eligible, true, "Borrowed-ID episode must allow BANK_TRANSFER with holder/relative account");
    assert.equal(saB.bank_ineligible_reason, null);
    assert.equal(saB.bank_account.is_self_owned, false);
    assert.equal(saB.is_borrowed_id, true);
    assert.equal(saB.borrowed_holder_full_name, HOLDER_A_NAME);
    assert.equal(saB.borrowed_holder_cccd_masked, "***1122");

    const saC = listed.workers.find((w) => w.worker_entry_id === workerCEntryId);
    assert.ok(saC, "Normal worker C must appear in PRJ_1 salary advance worker list");
    assert.equal(saC.is_borrowed_id, false);
    assert.equal(saC.bank_transfer_eligible, false, "Normal episode with non-self-owned bank must remain blocked");
    assert.equal(saC.bank_ineligible_reason, "BANK_ACCOUNT_NOT_SELF_OWNED");

    // Create BANK_TRANSFER request for worker B succeeds
    const reqB = await svcRpc(
      client,
      "salary_advance_create_request",
      "$1::uuid, $2::uuid, $3::text, $4::uuid, $5::text, $6::text, $7::text, $8::text, $9::text",
      [
        PM.sub,
        PM.uid,
        PRJ_1,
        workerBEntryId,
        "1000000",
        "Ứng lương CK qua STK người cho mượn CCCD",
        "idem_sa_b_bank_1",
        "fp_sa_b_bank_1_0000000000000000",
        "BANK_TRANSFER",
      ],
    );
    assert.equal(reqB.request.payment_method, "BANK_TRANSFER");
    assert.equal(reqB.request.is_borrowed_id, true);
    assert.equal(reqB.request.borrowed_holder_full_name, HOLDER_A_NAME);
    assert.equal(reqB.request.borrowed_holder_cccd_masked, "***1122");

    // Create CASH request for worker B also succeeds
    const reqBCash = await svcRpc(
      client,
      "salary_advance_create_request",
      "$1::uuid, $2::uuid, $3::text, $4::uuid, $5::text, $6::text, $7::text, $8::text, $9::text",
      [
        PM.sub,
        PM.uid,
        PRJ_1,
        workerBEntryId,
        "500000",
        "Ứng lương tiền mặt cho NLĐ mượn CCCD",
        "idem_sa_b_cash_1",
        "fp_sa_b_cash_1_0000000000000000",
        "CASH",
      ],
    );
    assert.equal(reqBCash.request.payment_method, "CASH");
    assert.equal(reqBCash.request.is_borrowed_id, true);

    // Normal worker C with non-self-owned bank MUST still fail BANK_TRANSFER
    await assert.rejects(
      svcRpc(
        client,
        "salary_advance_create_request",
        "$1::uuid, $2::uuid, $3::text, $4::uuid, $5::text, $6::text, $7::text, $8::text, $9::text",
        [
          PM.sub,
          PM.uid,
          PRJ_1,
          workerCEntryId,
          "1000000",
          "Ứng lương CK sai tên chủ TK",
          "idem_sa_c_bank_1",
          "fp_sa_c_bank_1_0000000000000000",
          "BANK_TRANSFER",
        ],
      ),
      /SALARY_ADVANCE_BANK_ACCOUNT_NOT_SELF_OWNED/,
    );

    // List & Detail RPCs expose borrowed fields to Accountant too
    const acctList = await svcRpc(
      client,
      "salary_advance_list_requests",
      "$1::uuid, $2::uuid, 'ACCOUNTANT', $3::text, null, null, $4::text, null, 25",
      [ACCT.sub, ACCT.uid, PRJ_1, HOLDER_A_NAME],
    );
    assert.ok(acctList.requests.length >= 2);
    assert.equal(acctList.requests[0].is_borrowed_id, true);
    assert.equal(acctList.requests[0].borrowed_holder_full_name, HOLDER_A_NAME);
    assert.equal(acctList.requests[0].borrowed_holder_cccd_masked, "***1122");

    const acctDetail = await svcRpc(
      client,
      "salary_advance_get_request_detail",
      "$1::uuid, $2::uuid, $3::uuid",
      [ACCT.sub, ACCT.uid, reqB.request.request_id],
    );
    assert.equal(acctDetail.request.is_borrowed_id, true);
    assert.equal(acctDetail.request.borrowed_holder_full_name, HOLDER_A_NAME);
    assert.equal(acctDetail.request.borrowed_holder_cccd_masked, "***1122");
  });

  it("6. Migration #377: direct_entry_create_full_profile_batch_v2 (worker-profile/1.2) accepts borrowed CCCD rows with or without borrower own CCCD", async () => {
    const batchRes = await svcRpc(
      client,
      "direct_entry_create_full_profile_batch_v2",
      "$1::uuid, $2::uuid, 'worker-profile/1.2', $3::jsonb, $4::text",
      [
        ADMIN.sub,
        ADMIN.uid,
        JSON.stringify([
          {
            project_id: PRJ_1,
            first_work_date: todayVn,
            provider_type: "hrp",
            recruiter_id: recruiterId,
            labor_type: "TEMPORARY",
            display_name: "Lê Thị Mượn Có CCCD",
            worker_details: {
              gender: { state: "omitted" },
              date_of_birth: { state: "omitted" },
              national_id: { state: "provided", value: "026308009911" },
              national_id_issued_at: { state: "omitted" },
              national_id_issued_place: { state: "omitted" },
              address: { state: "omitted" },
              phone: { state: "omitted" },
            },
            general_note: { state: "omitted" },
            payment: null,
            employment: null,
            is_borrowed_id: true,
            borrowed_holder_full_name: HOLDER_A_NAME,
            borrowed_holder_cccd: HOLDER_A_CCCD,
          },
          {
            project_id: PRJ_1,
            first_work_date: todayVn,
            provider_type: "hrp",
            recruiter_id: recruiterId,
            labor_type: "TEMPORARY",
            display_name: "Phạm Văn Mượn Không CCCD",
            worker_details: {
              gender: { state: "omitted" },
              date_of_birth: { state: "omitted" },
              national_id: { state: "omitted" },
              national_id_issued_at: { state: "omitted" },
              national_id_issued_place: { state: "omitted" },
              address: { state: "omitted" },
              phone: { state: "omitted" },
            },
            general_note: { state: "omitted" },
            payment: null,
            employment: null,
            is_borrowed_id: true,
            borrowed_holder_full_name: HOLDER_A_NAME,
            borrowed_holder_cccd: HOLDER_A_CCCD,
          },
        ]),
        nextUuid(),
      ],
    );

    assert.equal(batchRes.state, "DRAFT");
    assert.equal(batchRes.entry_ids.length, 2);
    assert.equal(batchRes.employee_codes.length, 2);

    const { rows } = await client.query(
      `select e.entry_id, e.is_borrowed_id, e.borrowed_holder_full_name,
              e.borrowed_holder_cccd_normalized, wp.national_id_normalized
         from public.direct_entries e
         join public.worker_profiles wp on wp.worker_id = e.worker_id
        where e.entry_id = any($1::uuid[])
        order by e.employee_code asc`,
      [batchRes.entry_ids],
    );
    assert.equal(rows.length, 2);
    assert.equal(rows[0].is_borrowed_id, true);
    assert.equal(rows[0].borrowed_holder_full_name, HOLDER_A_NAME);
    assert.equal(rows[0].borrowed_holder_cccd_normalized, HOLDER_A_CCCD);
    assert.equal(rows[0].national_id_normalized, "026308009911");
    assert.equal(rows[1].is_borrowed_id, true);
    assert.equal(rows[1].borrowed_holder_full_name, HOLDER_A_NAME);
    assert.equal(rows[1].borrowed_holder_cccd_normalized, HOLDER_A_CCCD);
    assert.equal(rows[1].national_id_normalized, null);
  });
});
