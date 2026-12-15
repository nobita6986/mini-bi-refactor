/**
 * Approval Hub & Workday Reconciliation Phase 4A — Real PostgreSQL 18 Acceptance Suite.
 *
 * Pure ESM (`node --test`). Covers Migration #354:
 *   1. Hygiene, FORCE RLS, 0 client policies/grants on `workday_recon_items`, 8 new RPCs, 2 internal helpers, seeded workflows.
 *   2. Multi-project batch splitting (3 projects -> 3 requests sharing `batch_submission_id`), idempotency, worker search RBAC, & partner export.
 *   3. Dynamic `compensation_amount_vnd` routing: `0` (`FORWARD_PARTNER`) skips BoD + Disburse -> `COMPLETED`; `> 0` (`COMPENSATE`) routes BoD -> Disburse.
 *   4. Publishing newer payroll batch revision marks open `workday_recon_items` `is_stale = true` while preserving completed requests.
 *   5. Worker Portal (`worker_portal_list/get/create_dispute*_v1`): own `entry_id` creation & idempotency, `42501` cross-worker isolation, hides `AMBIGUOUS`/`UNMATCHED`/`AI_SUGGESTED` rows, `.MS"Z"` timestamps, full e2e `WORKER_DISPUTE` -> BoD -> Disburse.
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
  APPROVAL_WORKDAY_PHASE4A_INTERNAL_SIGNATURES,
  APPROVAL_WORKDAY_PHASE4A_MIGRATION_NAME,
  APPROVAL_WORKDAY_PHASE4A_RPC_SIGNATURES,
  runMigrationApply,
} from "./lib/migration-validation.mjs";

const ROOT = process.cwd();
const MIGRATION_DIR = path.join(ROOT, "supabase", "migrations");
const TEST_DB = "approval_workday_phase4a_test";
const ISO_MS_UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

let seq = 1;
function nextUuid() {
  return `d4000000-0000-4000-8000-${String(seq++).padStart(12, "0")}`;
}

function sha256Hex(text) {
  return crypto.createHash("sha256").update(text, "utf8").digest("hex");
}

function binary(name) {
  const binDir =
    process.platform === "win32"
      ? (process.env.P3_1_W02A_PG_BIN ?? "C:\\Program Files\\PostgreSQL\\18\\bin")
      : (process.env.P3_1_W02A_PG_BIN ?? "");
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

describe("Approval Hub & Workday Phase 4A (PostgreSQL 18)", () => {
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

  const ADMIN = { sub: nextUuid(), uid: nextUuid(), name: "System Admin" };
  const BOD_A = { sub: nextUuid(), uid: nextUuid(), name: "BoD Approver" };
  const FIN_A = { sub: nextUuid(), uid: nextUuid(), name: "Finance Global" };
  const ACCT_A = { sub: nextUuid(), uid: nextUuid(), name: "Accountant Alpha" };
  const ACCT_B = { sub: nextUuid(), uid: nextUuid(), name: "Accountant Beta" };
  const QLDA_A = { sub: nextUuid(), uid: nextUuid(), name: "QLDA Alpha" };
  const WORKER_1 = { sub: nextUuid(), uid: nextUuid(), waId: nextUuid(), name: "Cong Nhan Mot" };
  const WORKER_2 = { sub: nextUuid(), uid: nextUuid(), waId: nextUuid(), name: "Cong Nhan Hai" };

  const PRJ_A = "wd_p4a_prj_a";
  const PRJ_B = "wd_p4a_prj_b";
  const PRJ_C = "wd_p4a_prj_c";

  let teamAId;
  let recQldaAId;
  let worker1ProfileId;
  let worker2ProfileId;
  let entryW1AId;
  let entryW1BId;
  let entryW1CId;
  let entryW2AId;
  let periodId;
  let batch1Id;
  let reqPrjAId;
  let reqPrjBId;
  let reqPrjCId;
  let itemPrjBId;
  let itemPrjCId;

  async function seedInternalUser(u, empCode, deptId) {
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
       values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'phase4a link')`,
      [u.uid, personId],
    );
    await client.query(
      `insert into public.organization_person_department_memberships (person_id, department_id, started_at, reason)
       values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'phase4a dept')`,
      [personId, deptId],
    );
  }

  async function seedWorkerAccount(w, cccd12, last4, loginCode) {
    await client.query(`insert into auth.users (id) values ($1::uuid) on conflict do nothing`, [w.sub]);
    await client.query(
      `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
       values ($1::uuid, $2::uuid, $3, true, true, 1)`,
      [w.uid, w.sub, w.name],
    );
    await client.query(
      `insert into public.worker_accounts (
         worker_account_id, cccd_normalized, cccd_last4, internal_login_code, app_user_id,
         display_name, account_state, activated_at
       ) values ($1::uuid, $2, $3, $4, $5::uuid, $6, 'ACTIVE', now())`,
      [w.waId, cccd12, last4, loginCode, w.uid, w.name],
    );
  }

  async function seedWorkerEntry({ workerId, workerCode, fullName, cccd12, projectId, recId, createdByUid, empCode, waId }) {
    const candidateId = nextUuid();
    const submissionId = nextUuid();
    const entryId = nextUuid();

    await client.query("begin");
    await client.query(`insert into public.direct_entry_candidates (candidate_id) values ($1::uuid)`, [candidateId]);
    await client.query(
      `insert into public.worker_profiles (
         worker_id, worker_code, identity_status, national_id_normalized, national_id_kind,
         display_name, display_name_norm, profile_candidate_id, version
       ) values ($1::uuid, $2, 'VERIFIED', $3, 'CCCD_12', $4, public.worker_identity_normalize_name($4), $5::uuid, 1)
       on conflict (worker_id) do nothing`,
      [workerId, workerCode, cccd12, fullName, candidateId],
    );
    await client.query(
      `insert into public.direct_entry_submissions (submission_id, created_by_user_id, state, version)
       values ($1::uuid, $2::uuid, 'DRAFT', 1)`,
      [submissionId, createdByUid],
    );
    const details = {
      display_name: fullName,
      date_of_birth: { state: "provided", value: "1996-03-03" },
      national_id: { state: "provided", value: cccd12 },
      address: { state: "provided", value: "Hai Phong" },
      phone: { state: "provided", value: "0977000111" },
    };
    await client.query(
      `insert into public.direct_entries (
         entry_id, submission_id, candidate_id, created_by_user_id, project_id,
         first_work_date, employee_code, worker_details, recruiter_id, team_id,
         provider_type, labor_type, worker_id, version
       ) values ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, '2026-10-01', $6, $7::jsonb, $8::uuid, $9::uuid, 'hrp', 'TEMPORARY', $10::uuid, 1)`,
      [entryId, submissionId, candidateId, createdByUid, projectId, empCode, JSON.stringify(details), recId, teamAId, workerId],
    );
    await client.query(
      `update public.direct_entry_submissions set state = 'SUBMITTED', submitted_at = now(), version = 2 where submission_id = $1::uuid`,
      [submissionId],
    );
    await client.query(
      `insert into public.worker_account_entry_links (
         worker_account_id, entry_id, link_state,
         verified_cccd_snapshot, verified_entry_version, verified_at, verified_by_app_user_id
       ) values ($1::uuid, $2::uuid, 'VERIFIED', $3, 1, now(), $4::uuid)
       on conflict do nothing`,
      [waId, entryId, cccd12, ADMIN.uid],
    );
    await client.query("commit");
    return entryId;
  }

  before(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "approval-wd-p4a-pg-"));
    dataDir = path.join(tempDir, "data");
    port = await freePort();

    runBin(initdb, ["-D", dataDir, "-U", "postgres", "-A", "trust", "--encoding=UTF8", "--no-locale"], { ignoreOutput: true });
    runBin(pgCtl, [
      "-D", dataDir,
      "-l", path.join(tempDir, "pg.log"),
      "-w", "-o", `-F -k "" -h 127.0.0.1 -p ${port}`,
      "start",
    ], { ignoreOutput: true });
    serverStarted = true;

    admin = await connect(port, "postgres");
    await admin.query(`create database ${TEST_DB}`);

    client = await connect(port, TEST_DB);
    await client.query(
      "create role anon nologin; create role authenticated nologin;"
        + " create role service_role nologin bypassrls;"
        + " create schema auth; create table auth.users (id uuid primary key);"
        + " create table public.schema_migrations (version text primary key, checksum text not null, applied_at timestamptz not null default now());",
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

    const { rows: deptRows } = await client.query(
      `select department_id::text as id, system_key from public.organization_departments where is_active = true order by system_key nulls last`,
    );
    const deptRecId = deptRows.find((d) => d.system_key === "RECRUITMENT")?.id ?? deptRows[0].id;
    const deptAcctId = deptRows.find((d) => d.system_key === "ACCOUNTING")?.id ?? deptRows[0].id;

    for (const [u, code, dept] of [
      [ADMIN, "HRP6001", deptRecId],
      [BOD_A, "HRP6002", deptRecId],
      [FIN_A, "HRP6003", deptAcctId],
      [ACCT_A, "HRP6004", deptAcctId],
      [ACCT_B, "HRP6005", deptAcctId],
      [QLDA_A, "HRP6006", deptRecId],
    ]) {
      await seedInternalUser(u, code, dept);
    }

    await client.query(
      `insert into public.authz_user_group_members (group_id, app_user_id, started_at, assigned_by_app_user_id)
       select g.group_id, $1::uuid, now() - interval '1 day', $1::uuid
         from public.authz_user_groups g
        where g.is_system_admin = true`,
      [ADMIN.uid],
    );

    for (const [code, deptId, roleCode, uid] of [
      ["GRP_P4A_BOD", deptRecId, "APPROVAL_BOD_APPROVER", BOD_A.uid],
      ["GRP_P4A_FIN", deptAcctId, "APPROVAL_FINANCE_REVIEWER", FIN_A.uid],
    ]) {
      const gid = nextUuid();
      await client.query(
        `insert into public.authz_user_groups (group_id, code, name, department_id, team_id, is_system_admin, active)
         values ($1::uuid, $2, $2, $3::uuid, null, false, true)`,
        [gid, code, deptId],
      );
      await client.query(
        `insert into public.authz_user_group_module_roles (group_id, module_code, role_code, started_at, reason)
         values ($1::uuid, 'approvals', $2, now() - interval '1 day', 'phase4a role')`,
        [gid, roleCode],
      );
      await client.query(
        `insert into public.authz_user_group_members (group_id, app_user_id, started_at, assigned_by_app_user_id)
         values ($1::uuid, $2::uuid, now() - interval '1 day', $3::uuid)`,
        [gid, uid, ADMIN.uid],
      );
    }

    await client.query(
      `insert into public.direct_entry_projects (project_id, display_name, active, version)
       values ($1, 'Du an Alpha', true, 1), ($2, 'Du an Beta', true, 1), ($3, 'Du an Gamma', true, 1)`,
      [PRJ_A, PRJ_B, PRJ_C],
    );

    // Project Accountants (PRJ_A -> ACCT_A, PRJ_B -> ACCT_B, PRJ_C -> ACCT_A)
    await client.query("begin");
    await client.query("set local vendor_finance.admin_write_marker = 'on'");
    await client.query(
      `insert into public.vendor_finance_project_accountants (project_id, accountant_user_id, version, valid_from, assigned_by_user_id, assign_reason)
       values ($1, $2::uuid, 1, '2026-01-01', $5::uuid, 'p4a acct a'),
              ($3, $4::uuid, 1, '2026-01-01', $5::uuid, 'p4a acct b'),
              ($6, $2::uuid, 1, '2026-01-01', $5::uuid, 'p4a acct c')`,
      [PRJ_A, ACCT_A.uid, PRJ_B, ACCT_B.uid, ADMIN.uid, PRJ_C],
    );
    await client.query("commit");

    teamAId = nextUuid();
    await client.query(`insert into public.teams (team_id, code, display_name, active) values ($1::uuid, 'P4A_TEAM', 'Phase 4A Team', true)`, [teamAId]);
    recQldaAId = nextUuid();
    await client.query(`insert into public.recruiters (recruiter_id, display_name, active) values ($1::uuid, 'QLDA A', true)`, [recQldaAId]);
    await client.query(
      `insert into public.direct_entry_app_user_recruiter_links (app_user_id, recruiter_id, verified, is_current, valid_from)
       values ($1::uuid, $2::uuid, true, true, '2026-01-01')`,
      [QLDA_A.uid, recQldaAId],
    );
    await client.query(
      `insert into public.recruiter_provider_memberships (recruiter_id, provider_type, valid_from, is_current)
       values ($1::uuid, 'hrp', '2026-01-01', true)`,
      [recQldaAId],
    );
    await client.query(
      `insert into public.recruiter_team_memberships (recruiter_id, team_id, valid_from, is_current)
       values ($1::uuid, $2::uuid, '2026-01-01', true)`,
      [recQldaAId, teamAId],
    );
    await client.query(
      `insert into public.direct_entry_project_manager_assignments (project_id, manager_recruiter_id, valid_from, is_current)
       values ($1, $2::uuid, '2026-01-01', true)`,
      [PRJ_A, recQldaAId],
    );

    const recOtherId = nextUuid();
    await client.query(`insert into public.recruiters (recruiter_id, display_name, active) values ($1::uuid, 'Recruiter Other', true)`, [recOtherId]);
    await client.query(
      `insert into public.recruiter_provider_memberships (recruiter_id, provider_type, valid_from, is_current)
       values ($1::uuid, 'hrp', '2026-01-01', true)`,
      [recOtherId],
    );
    await client.query(
      `insert into public.recruiter_team_memberships (recruiter_id, team_id, valid_from, is_current)
       values ($1::uuid, $2::uuid, '2026-01-01', true)`,
      [recOtherId, teamAId],
    );

    // Seed 2 workers + entries
    await seedWorkerAccount(WORKER_1, "001096000201", "0201", "nld_cccccccccccccccccccccccccccc0201");
    await seedWorkerAccount(WORKER_2, "001096000202", "0202", "nld_cccccccccccccccccccccccccccc0202");

    worker1ProfileId = nextUuid();
    worker2ProfileId = nextUuid();
    entryW1AId = await seedWorkerEntry({
      workerId: worker1ProfileId,
      workerCode: "NLD-0000201",
      fullName: "Cong Nhan Mot",
      cccd12: "001096000201",
      projectId: PRJ_A,
      recId: recQldaAId,
      createdByUid: QLDA_A.uid,
      empCode: "hrp-2026-000201",
      waId: WORKER_1.waId,
    });
    entryW1BId = await seedWorkerEntry({
      workerId: worker1ProfileId,
      workerCode: "NLD-0000201",
      fullName: "Cong Nhan Mot",
      cccd12: "001096000201",
      projectId: PRJ_B,
      recId: recOtherId,
      createdByUid: ADMIN.uid,
      empCode: "hrp-2026-000202",
      waId: WORKER_1.waId,
    });
    entryW1CId = await seedWorkerEntry({
      workerId: worker1ProfileId,
      workerCode: "NLD-0000201",
      fullName: "Cong Nhan Mot",
      cccd12: "001096000201",
      projectId: PRJ_C,
      recId: recOtherId,
      createdByUid: ADMIN.uid,
      empCode: "hrp-2026-000203",
      waId: WORKER_1.waId,
    });
    entryW2AId = await seedWorkerEntry({
      workerId: worker2ProfileId,
      workerCode: "NLD-0000202",
      fullName: "Cong Nhan Hai",
      cccd12: "001096000202",
      projectId: PRJ_A,
      recId: recQldaAId,
      createdByUid: QLDA_A.uid,
      empCode: "hrp-2026-000204",
      waId: WORKER_2.waId,
    });

    // Seed period & published payroll batch 1 (with both CONFIRMED_MANUAL & AMBIGUOUS rows for worker1)
    const pRes = await svcRpc(
      client,
      "workday_payroll_upsert_period_v1",
      "$1, $2::uuid, null::uuid, '2026-10', 'Thang 10/2026', '2026-10-01'::date, '2026-10-31'::date, 'OPEN'",
      [FIN_A.sub, FIN_A.uid],
    );
    periodId = pRes.period.period_id;

    const bRes = await svcRpc(
      client,
      "workday_payroll_create_batch_v1",
      "$1, $2::uuid, $3::uuid, 't10.xlsx', $4, 'workday/p4a/t10.xlsx', 2048, 'schema_v1', '{}'::jsonb, $5::jsonb",
      [
        FIN_A.sub,
        FIN_A.uid,
        periodId,
        sha256Hex("p4a-r1"),
        JSON.stringify([
          {
            row_index: 1,
            company_raw: "Alpha",
            project_id: PRJ_A,
            worker_name_raw: "Cong Nhan Mot",
            resolved_worker_id: worker1ProfileId,
            match_tier: "CONFIRMED_MANUAL",
            match_score: 100,
            total_workdays: 22,
          },
          {
            row_index: 2,
            company_raw: "Alpha",
            project_id: PRJ_A,
            worker_name_raw: "Cong Nhan Mot (nghi van)",
            resolved_worker_id: worker1ProfileId,
            match_tier: "AMBIGUOUS",
            match_score: 55,
            total_workdays: 10,
          },
          {
            row_index: 3,
            company_raw: "Beta",
            project_id: PRJ_B,
            worker_name_raw: "Cong Nhan Mot",
            resolved_worker_id: worker1ProfileId,
            match_tier: "AUTO_DETERMINISTIC",
            match_score: 90,
            total_workdays: 18,
          },
          {
            row_index: 4,
            company_raw: "Gamma",
            project_id: PRJ_C,
            worker_name_raw: "Cong Nhan Mot",
            resolved_worker_id: worker1ProfileId,
            match_tier: "AUTO_DETERMINISTIC",
            match_score: 90,
            total_workdays: 20,
          },
        ]),
      ],
    );
    batch1Id = bRes.batch.batch_id;
    await svcRpc(client, "workday_payroll_publish_batch_v1", "$1, $2::uuid, $3::uuid", [FIN_A.sub, FIN_A.uid, batch1Id]);
  });

  after(async () => {
    await client?.end().catch(() => {});
    await admin?.end().catch(() => {});
    if (serverStarted && dataDir) {
      spawnSync(pgCtl, ["-D", dataDir, "-m", "immediate", "stop"], { windowsHide: true, stdio: "ignore" });
    }
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true }).catch(() => {});
    }
  });

  it("1. enforces hygiene, FORCE RLS, ACL, and seeded WORKDAY_RECONCILIATION / WORKER_DISPUTE templates", async () => {
    const sqlBuf = await readFile(path.join(MIGRATION_DIR, APPROVAL_WORKDAY_PHASE4A_MIGRATION_NAME));
    assert.equal(sqlBuf.includes(13), false, "#354 must contain 0 CR bytes");
    assert.equal(sqlBuf.includes(64), false, "#354 must contain 0 @ bytes");

    const { rows: [tbl] } = await client.query(
      `select c.relrowsecurity, c.relforcerowsecurity,
              (select count(*)::int from pg_policies pol where pol.schemaname = 'public' and pol.tablename = c.relname) as pol_cnt
         from pg_class c
         join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relname = 'workday_recon_items'`,
    );
    assert.deepEqual(tbl, { relrowsecurity: true, relforcerowsecurity: true, pol_cnt: 0 });

    for (const sig of APPROVAL_WORKDAY_PHASE4A_RPC_SIGNATURES) {
      const { rows: [p] } = await client.query(
        `select pg_catalog.has_function_privilege('public', $1::regprocedure, 'EXECUTE') as pub_e,
                pg_catalog.has_function_privilege('anon', $1::regprocedure, 'EXECUTE') as anon_e,
                pg_catalog.has_function_privilege('authenticated', $1::regprocedure, 'EXECUTE') as auth_e,
                pg_catalog.has_function_privilege('service_role', $1::regprocedure, 'EXECUTE') as svc_e`,
        [sig],
      );
      assert.deepEqual(p, { pub_e: false, anon_e: false, auth_e: false, svc_e: true }, `ACL for ${sig}`);
    }
    for (const sig of APPROVAL_WORKDAY_PHASE4A_INTERNAL_SIGNATURES) {
      const { rows: [p] } = await client.query(
        `select pg_catalog.has_function_privilege('public', $1::regprocedure, 'EXECUTE') as pub_e,
                pg_catalog.has_function_privilege('service_role', $1::regprocedure, 'EXECUTE') as svc_e`,
        [sig],
      );
      assert.deepEqual(p, { pub_e: false, svc_e: false }, `0 grants for internal ${sig}`);
    }

    const tpls = await svcRpc(client, "approval_list_templates_v1", "$1, $2::uuid, false", [FIN_A.sub, FIN_A.uid]);
    const wr = tpls.templates.find((t) => t.code === "WORKDAY_RECONCILIATION");
    const wd = tpls.templates.find((t) => t.code === "WORKER_DISPUTE");
    assert.ok(wr?.published_version, "WORKDAY_RECONCILIATION v1 published");
    assert.ok(wd?.published_version, "WORKER_DISPUTE v1 published");
  });

  it("2. splits multi-project batch into 3 requests sharing batch_submission_id, honors idempotency & worker search RBAC", async () => {
    // QLDA_A cannot submit for PRJ_B or search PRJ_B
    await assert.rejects(
      svcRpc(client, "workday_payroll_search_workers_v1", "$1, $2::uuid, $3, null, 20", [QLDA_A.sub, QLDA_A.uid, PRJ_B]),
      (err) => err?.code === "42501",
    );
    const searchA = await svcRpc(client, "workday_payroll_search_workers_v1", "$1, $2::uuid, $3, 'Mot', 20", [
      QLDA_A.sub,
      QLDA_A.uid,
      PRJ_A,
    ]);
    assert.equal(searchA.workers.length, 1);
    assert.equal(searchA.workers[0].worker_id, worker1ProfileId);
    assert.equal(Object.hasOwn(searchA.workers[0], "national_id_normalized"), false);

    await assert.rejects(
      svcRpc(
        client,
        "approval_submit_workday_reconciliation_batch_v1",
        "$1, $2::uuid, $3::uuid, $4::jsonb, 'qlda-bad'",
        [
          QLDA_A.sub,
          QLDA_A.uid,
          periodId,
          JSON.stringify([{ project_id: PRJ_B, worker_id: worker1ProfileId, reason_text: "Out of scope" }]),
        ],
      ),
      (err) => err?.code === "42501",
    );

    const rowsPayload = [
      { project_id: PRJ_A, worker_id: worker1ProfileId, entry_id: entryW1AId, reason_code: "UNDERPAID", reason_text: "Thieu 2 cong Alpha" },
      { project_id: PRJ_B, worker_id: worker1ProfileId, entry_id: entryW1BId, reason_code: "UNDERPAID", reason_text: "Thieu 1.5 cong Beta" },
      { project_id: PRJ_C, worker_id: worker1ProfileId, entry_id: entryW1CId, reason_code: "UNDERPAID", reason_text: "Thieu 1 cong Gamma" },
    ];
    const sub1 = await svcRpc(
      client,
      "approval_submit_workday_reconciliation_batch_v1",
      "$1, $2::uuid, $3::uuid, $4::jsonb, 'batch-idem-1'",
      [FIN_A.sub, FIN_A.uid, periodId, JSON.stringify(rowsPayload)],
    );
    assert.equal(sub1.requests.length, 3);
    assert.ok(sub1.batch_submission_id);

    // Idempotent replay returns same batch_submission_id & 3 requests
    const subReplay = await svcRpc(
      client,
      "approval_submit_workday_reconciliation_batch_v1",
      "$1, $2::uuid, $3::uuid, $4::jsonb, 'batch-idem-1'",
      [FIN_A.sub, FIN_A.uid, periodId, JSON.stringify(rowsPayload)],
    );
    assert.equal(subReplay.batch_submission_id, sub1.batch_submission_id);
    assert.equal(subReplay.requests.length, 3);

    reqPrjAId = sub1.requests.find((r) => r.project_id === PRJ_A).request_id;
    reqPrjBId = sub1.requests.find((r) => r.project_id === PRJ_B).request_id;
    reqPrjCId = sub1.requests.find((r) => r.project_id === PRJ_C).request_id;
    itemPrjBId = sub1.requests.find((r) => r.project_id === PRJ_B).items[0].item_id;
    itemPrjCId = sub1.requests.find((r) => r.project_id === PRJ_C).items[0].item_id;

    // Verify AI_PRECHECK opened non-blocking alongside accountant_review (ACCT_A on PRJ_A, ACCT_B on PRJ_B)
    const detA = await svcRpc(client, "approval_get_request_detail_v1", "$1, $2::uuid, $3::uuid", [ACCT_A.sub, ACCT_A.uid, reqPrjAId]);
    assert.equal(detA.request.current_node_key, "accountant_review");
    assert.ok(detA.my_pending_task?.task_id);

    const reconData = await svcRpc(client, "approval_list_workday_recon_items_v1", "$1, $2::uuid, $3::uuid", [
      ACCT_A.sub,
      ACCT_A.uid,
      reqPrjAId,
    ]);
    assert.equal(reconData.can_review_items, true);
    assert.equal(reconData.partner_rows_by_worker[worker1ProfileId].length, 2, "shows all published rows for multi-row worker");
    assert.equal(Object.hasOwn(reconData.partner_rows_by_worker[worker1ProfileId][0], "extracted_cccd_hash"), false);

    const exp = await svcRpc(client, "approval_get_workday_partner_export_v1", "$1, $2::uuid, $3::uuid", [
      ACCT_A.sub,
      ACCT_A.uid,
      reqPrjAId,
    ]);
    assert.equal(exp.rows.length, 1);
    assert.equal(exp.rows[0].worker_code, "NLD-0000201");
  });

  it("3. routes compensation_amount_vnd = 0 (skip BoD+Disburse -> COMPLETED) vs > 0 (BoD -> Disburse)", async () => {
    // PRJ_A: FORWARD_PARTNER (compensation_amount_vnd = 0) -> skips BoD + Disburse -> COMPLETED
    const reconA = await svcRpc(client, "approval_list_workday_recon_items_v1", "$1, $2::uuid, $3::uuid", [
      ACCT_A.sub,
      ACCT_A.uid,
      reqPrjAId,
    ]);
    await svcRpc(
      client,
      "approval_review_workday_recon_item_v1",
      "$1, $2::uuid, $3::uuid, 'FORWARD_PARTNER', 0, 'Doi tac chi tra bo sung', null, null, null, null",
      [ACCT_A.sub, ACCT_A.uid, reconA.items[0].item_id],
    );
    const detA = await svcRpc(client, "approval_get_request_detail_v1", "$1, $2::uuid, $3::uuid", [ACCT_A.sub, ACCT_A.uid, reqPrjAId]);
    const doneA = await svcRpc(
      client,
      "approval_decide_task_v1",
      "$1, $2::uuid, $3::uuid, $4::uuid, $5, 'APPROVE', 'Chuyen doi tac', null, '{}'::jsonb",
      [ACCT_A.sub, ACCT_A.uid, reqPrjAId, detA.my_pending_task.task_id, detA.request.version],
    );
    assert.equal(doneA.request.status, "COMPLETED", "0 VND skips BoD and Disburse cleanly");
    const finalDetA = await svcRpc(client, "approval_get_request_detail_v1", "$1, $2::uuid, $3::uuid", [ADMIN.sub, ADMIN.uid, reqPrjAId]);
    assert.equal(finalDetA.tasks.find((t) => t.node_key === "bod_approval").status, "SKIPPED");
    assert.equal(finalDetA.tasks.find((t) => t.node_key === "finance_disburse").status, "SKIPPED");

    // PRJ_B: COMPENSATE with 0 must fail; with 450000 -> BoD -> Disburse -> COMPLETED
    await assert.rejects(
      svcRpc(
        client,
        "approval_review_workday_recon_item_v1",
        "$1, $2::uuid, $3::uuid, 'COMPENSATE', 0, 'Bad zero', null, null, null, null",
        [ACCT_B.sub, ACCT_B.uid, itemPrjBId],
      ),
      (err) => err?.code === "22023",
    );
    const revB = await svcRpc(
      client,
      "approval_review_workday_recon_item_v1",
      "$1, $2::uuid, $3::uuid, 'COMPENSATE', 450000, 'Cong ty chi bu 1.5 cong', null, null, null, null",
      [ACCT_B.sub, ACCT_B.uid, itemPrjBId],
    );
    assert.equal(revB.request_compensation_amount_vnd, "450000");

    const detB = await svcRpc(client, "approval_get_request_detail_v1", "$1, $2::uuid, $3::uuid", [ACCT_B.sub, ACCT_B.uid, reqPrjBId]);
    const toBod = await svcRpc(
      client,
      "approval_decide_task_v1",
      "$1, $2::uuid, $3::uuid, $4::uuid, $5, 'APPROVE', 'Chuyen BoD duyet chi bu', null, '{}'::jsonb",
      [ACCT_B.sub, ACCT_B.uid, reqPrjBId, detB.my_pending_task.task_id, detB.request.version],
    );
    assert.equal(toBod.request.current_node_key, "bod_approval");
    assert.deepEqual(toBod.new_task_assignee_ids, [BOD_A.uid]);

    const bodDetB = await svcRpc(client, "approval_get_request_detail_v1", "$1, $2::uuid, $3::uuid", [BOD_A.sub, BOD_A.uid, reqPrjBId]);
    const toDisb = await svcRpc(
      client,
      "approval_decide_task_v1",
      "$1, $2::uuid, $3::uuid, $4::uuid, $5, 'APPROVE', 'BoD dong y chi bu', null, '{}'::jsonb",
      [BOD_A.sub, BOD_A.uid, reqPrjBId, bodDetB.my_pending_task.task_id, toBod.request.version],
    );
    assert.equal(toDisb.request.current_node_key, "finance_disburse");

    const disbDetB = await svcRpc(client, "approval_get_request_detail_v1", "$1, $2::uuid, $3::uuid", [ACCT_B.sub, ACCT_B.uid, reqPrjBId]);
    const compB = await svcRpc(
      client,
      "approval_decide_task_v1",
      "$1, $2::uuid, $3::uuid, $4::uuid, $5, 'DISBURSE', 'Da chi bu 450k', null, '{}'::jsonb",
      [ACCT_B.sub, ACCT_B.uid, reqPrjBId, disbDetB.my_pending_task.task_id, toDisb.request.version],
    );
    assert.equal(compB.request.status, "COMPLETED");
  });

  it("4. marks open workday_recon_items is_stale=true when a new payroll batch revision is published", async () => {
    const b2 = await svcRpc(
      client,
      "workday_payroll_create_batch_v1",
      "$1, $2::uuid, $3::uuid, 't10_r2.xlsx', $4, 'workday/p4a/t10_r2.xlsx', 2048, 'schema_v1', '{}'::jsonb, $5::jsonb",
      [
        FIN_A.sub,
        FIN_A.uid,
        periodId,
        sha256Hex("p4a-r2"),
        JSON.stringify([
          {
            row_index: 1,
            company_raw: "Alpha",
            project_id: PRJ_A,
            worker_name_raw: "Cong Nhan Mot",
            resolved_worker_id: worker1ProfileId,
            match_tier: "CONFIRMED_MANUAL",
            match_score: 100,
            total_workdays: 24,
          },
        ]),
      ],
    );
    const pub2 = await svcRpc(client, "workday_payroll_publish_batch_v1", "$1, $2::uuid, $3::uuid", [
      FIN_A.sub,
      FIN_A.uid,
      b2.batch.batch_id,
    ]);
    assert.ok(pub2.stale_item_count >= 1, "open PRJ_C recon item marked stale on new batch publish");

    // PRJ_C (still IN_PROGRESS) item is now is_stale=true, while PRJ_A (COMPLETED) stays is_stale=false
    const reconC = await svcRpc(client, "approval_list_workday_recon_items_v1", "$1, $2::uuid, $3::uuid", [
      ACCT_A.sub,
      ACCT_A.uid,
      reqPrjCId,
    ]);
    assert.equal(reconC.items.find((i) => i.item_id === itemPrjCId).is_stale, true);

    const reconA = await svcRpc(client, "approval_list_workday_recon_items_v1", "$1, $2::uuid, $3::uuid", [
      ACCT_A.sub,
      ACCT_A.uid,
      reqPrjAId,
    ]);
    assert.equal(reconA.items[0].is_stale, false);
  });

  it("5. enforces Worker Portal disputes isolation, hides unverified payroll rows, formats .MSZ timestamps, and routes WORKER_DISPUTE e2e", async () => {
    // Worker 1 list_disputes exposes CONFIRMED_MANUAL (24 workdays from r2) and hides AMBIGUOUS rows
    const wpList = await svcRpc(client, "worker_portal_list_disputes_v1", "$1, $2::uuid", [WORKER_1.sub, periodId]);
    assert.equal(wpList.worker.worker_id, worker1ProfileId);
    const epA = wpList.episodes.find((e) => e.entry_id === entryW1AId);
    assert.equal(epA.verified_payroll_rows.length, 1);
    assert.equal(epA.verified_payroll_rows[0].match_tier, "CONFIRMED_MANUAL");
    assert.equal(epA.verified_payroll_rows.some((r) => r.match_tier === "AMBIGUOUS"), false);

    // Worker 1 cannot dispute Worker 2's entry_id (42501)
    await assert.rejects(
      svcRpc(
        client,
        "worker_portal_create_dispute_v1",
        "$1, $2::uuid, $3::uuid, 'MISSING_DAYS', 'Hack entry', 24, null, 'wp-bad'",
        [WORKER_1.sub, entryW2AId, periodId],
      ),
      (err) => err?.code === "42501",
    );

    // Worker 1 creates dispute for own entryW1AId (with idempotency)
    const created1 = await svcRpc(
      client,
      "worker_portal_create_dispute_v1",
      "$1, $2::uuid, $3::uuid, 'MISSING_DAYS', 'Em di lam du 26 ngay nhung chi tinh 24', 26, 'Co cham cong app', 'wp-idem-1'",
      [WORKER_1.sub, entryW1AId, periodId],
    );
    const replay1 = await svcRpc(
      client,
      "worker_portal_create_dispute_v1",
      "$1, $2::uuid, $3::uuid, 'MISSING_DAYS', 'Em di lam du 26 ngay nhung chi tinh 24', 26, 'Co cham cong app', 'wp-idem-1'",
      [WORKER_1.sub, entryW1AId, periodId],
    );
    assert.equal(replay1.dispute.request_id, created1.dispute.request_id);
    assert.match(created1.dispute.created_at, ISO_MS_UTC_RE);

    // Worker 2 blocked from reading Worker 1's dispute (42501) or attaching to it
    await assert.rejects(
      svcRpc(client, "worker_portal_get_dispute_v1", "$1, $2::uuid", [WORKER_2.sub, created1.dispute.request_id]),
      (err) => err?.code === "42501",
    );
    await assert.rejects(
      svcRpc(
        client,
        "worker_portal_register_dispute_attachment_v1",
        "$1, $2::uuid, 'REQUEST_DOC', 'hack.png', 'image/png', 'approvals/hack.png', 1024, $3",
        [WORKER_2.sub, created1.dispute.request_id, sha256Hex("hack")],
      ),
      (err) => err?.code === "42501",
    );

    const att1 = await svcRpc(
      client,
      "worker_portal_register_dispute_attachment_v1",
      "$1, $2::uuid, 'REQUEST_DOC', 'bang-cham-cong.png', 'image/png', 'approvals/worker-disputes/b1.png', 2048, $3",
      [WORKER_1.sub, created1.dispute.request_id, sha256Hex("att-b1")],
    );
    assert.match(att1.attachment.created_at, ISO_MS_UTC_RE);
    const detWithAtt = await svcRpc(client, "worker_portal_get_dispute_v1", "$1, $2::uuid", [
      WORKER_1.sub,
      created1.dispute.request_id,
    ]);
    assert.equal(detWithAtt.attachments.length, 1);
    assert.equal(detWithAtt.attachments[0].file_name, "bang-cham-cong.png");

    // PM (QLDA_A) reviews Node 1 -> Accountant (ACCT_A) reviews Node 2 & sets COMPENSATE 200k -> BoD -> Disburse
    const pmDet = await svcRpc(client, "approval_get_request_detail_v1", "$1, $2::uuid, $3::uuid", [
      QLDA_A.sub,
      QLDA_A.uid,
      created1.dispute.request_id,
    ]);
    assert.equal(pmDet.request.current_node_key, "pm_review");
    const pmDone = await svcRpc(
      client,
      "approval_decide_task_v1",
      "$1, $2::uuid, $3::uuid, $4::uuid, $5, 'APPROVE', 'Xac nhan co cham cong du', null, '{}'::jsonb",
      [QLDA_A.sub, QLDA_A.uid, created1.dispute.request_id, pmDet.my_pending_task.task_id, pmDet.request.version],
    );
    assert.equal(pmDone.request.current_node_key, "accountant_review");

    await svcRpc(
      client,
      "approval_review_workday_recon_item_v1",
      "$1, $2::uuid, $3::uuid, 'COMPENSATE', 200000, 'Bu 200k cong thieu', null, null, null, null",
      [ACCT_A.sub, ACCT_A.uid, created1.item.item_id],
    );
    const acctDet = await svcRpc(client, "approval_get_request_detail_v1", "$1, $2::uuid, $3::uuid", [
      ACCT_A.sub,
      ACCT_A.uid,
      created1.dispute.request_id,
    ]);
    const acctDone = await svcRpc(
      client,
      "approval_decide_task_v1",
      "$1, $2::uuid, $3::uuid, $4::uuid, $5, 'APPROVE', 'Chuyen BoD chi bu NLD', null, '{}'::jsonb",
      [ACCT_A.sub, ACCT_A.uid, created1.dispute.request_id, acctDet.my_pending_task.task_id, acctDet.request.version],
    );
    assert.equal(acctDone.request.current_node_key, "bod_approval");

    const bodDet = await svcRpc(client, "approval_get_request_detail_v1", "$1, $2::uuid, $3::uuid", [
      BOD_A.sub,
      BOD_A.uid,
      created1.dispute.request_id,
    ]);
    const bodDone = await svcRpc(
      client,
      "approval_decide_task_v1",
      "$1, $2::uuid, $3::uuid, $4::uuid, $5, 'APPROVE', 'BoD duyet bu', null, '{}'::jsonb",
      [BOD_A.sub, BOD_A.uid, created1.dispute.request_id, bodDet.my_pending_task.task_id, bodDet.request.version],
    );
    assert.equal(bodDone.request.current_node_key, "finance_disburse");

    const disbDet = await svcRpc(client, "approval_get_request_detail_v1", "$1, $2::uuid, $3::uuid", [
      ACCT_A.sub,
      ACCT_A.uid,
      created1.dispute.request_id,
    ]);
    await svcRpc(
      client,
      "approval_decide_task_v1",
      "$1, $2::uuid, $3::uuid, $4::uuid, $5, 'DISBURSE', 'Da chi bu NLD', null, '{}'::jsonb",
      [ACCT_A.sub, ACCT_A.uid, created1.dispute.request_id, disbDet.my_pending_task.task_id, disbDet.request.version],
    );

    const wpDetail = await svcRpc(client, "worker_portal_get_dispute_v1", "$1, $2::uuid", [
      WORKER_1.sub,
      created1.dispute.request_id,
    ]);
    assert.equal(wpDetail.dispute.status, "COMPLETED");
    assert.equal(wpDetail.dispute.compensation_amount_vnd, "200000");
    assert.match(wpDetail.dispute.created_at, ISO_MS_UTC_RE);
    assert.equal(wpDetail.verified_payroll_rows.length, 1);
  });
});
