/**
 * Phase 5 Migration (#355) Acceptance Suite (Real PostgreSQL 18):
 *   1. Hygiene (0 CR, 0 @), FORCE RLS, 0 client policies, 0 grants on internal helpers, service_role ACLs.
 *   2. AI Outbox enqueue/list/status + non-blocking AI_PRECHECK result (PASS|WARNING|HIGH_RISK) & idempotency.
 *   3. AI_MATCH_RESOLVER sets AI_SUGGESTED without auto-setting resolved_worker_id and skips CONFIRMED_MANUAL.
 *   4. SLA escalation scanner triggers SLA_OVERDUE once and is idempotent on repeat calls.
 *   5. KPI-01..05 (recruiter attribution, multi-row threshold aggregation, historical department_id at default_end_date,
 *      stale propagation on new batch publish, SYSTEM_POOL bucket, and RBAC read scoping).
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import pg from "pg";
import {
  APPROVAL_WORKDAY_PHASE5_INTERNAL_SIGNATURES,
  APPROVAL_WORKDAY_PHASE5_MIGRATION_NAME,
  APPROVAL_WORKDAY_PHASE5_RPC_SIGNATURES,
  runMigrationApply,
} from "./lib/migration-validation.mjs";

const { Client } = pg;
const ROOT = process.cwd();
const MIGRATION_DIR = path.join(ROOT, "supabase", "migrations");
const TEST_DB = "approval_wd_phase5_test";
const ISO_MS_UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

function resolvePgBin(name) {
  const exe = process.platform === "win32" ? `${name}.exe` : name;
  for (const envDir of [process.env.P3_1_W02A_PG_BIN, process.env.PG_BIN_DIR]) {
    if (envDir && existsSync(path.join(envDir, exe))) {
      return path.join(envDir, exe);
    }
  }
  const probeDirs =
    process.platform === "win32"
      ? ["18", "17", "16"].map((v) => `C:\\Program Files\\PostgreSQL\\${v}\\bin`)
      : ["18", "17", "16"].map((v) => `/usr/lib/postgresql/${v}/bin`);
  for (const dir of probeDirs) {
    const c = path.join(dir, exe);
    if (existsSync(c)) return c;
  }
  return exe;
}

const initdb = resolvePgBin("initdb");
const pgCtl = resolvePgBin("pg_ctl");

function runBin(bin, args, { ignoreOutput = false } = {}) {
  const res = spawnSync(bin, args, {
    encoding: "utf8",
    windowsHide: true,
    ...(ignoreOutput ? { stdio: "ignore" } : {}),
  });
  if (res.status !== 0) {
    throw new Error(`${bin} failed (${res.status}): ${ignoreOutput ? "" : res.stderr || res.stdout}`);
  }
}

async function freePort() {
  return await new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function connect(port, database) {
  const c = new Client({ host: "127.0.0.1", port, user: "postgres", database });
  await c.connect();
  return c;
}

function sha256Hex(v) {
  return createHash("sha256").update(v, "utf8").digest("hex");
}

let seq = 1;
const nextUuid = () => `e5000000-0000-4000-8000-${String(seq++).padStart(12, "0")}`;

async function svcRpc(client, fnName, sqlArgs, params = []) {
  await client.query("begin");
  try {
    await client.query("set local role service_role");
    const { rows } = await client.query(`select public.${fnName}(${sqlArgs}) as res`, params);
    await client.query("commit");
    return rows[0]?.res;
  } catch (err) {
    await client.query("rollback");
    throw err;
  }
}

describe("Approval Hub & Workday Phase 5 (PostgreSQL 18)", () => {
  let tempDir;
  let dataDir;
  let port;
  let serverStarted = false;
  let admin;
  let client;

  const ADMIN = { sub: "e5100000-0000-4000-8000-000000000001", uid: "e5200000-0000-4000-8000-000000000001", name: "Admin P5" };
  const FIN_A = { sub: "e5100000-0000-4000-8000-000000000002", uid: "e5200000-0000-4000-8000-000000000002", name: "Finance P5" };
  const ACCT_A = { sub: "e5100000-0000-4000-8000-000000000003", uid: "e5200000-0000-4000-8000-000000000003", name: "Acct A P5" };
  const REC_A = { sub: "e5100000-0000-4000-8000-000000000004", uid: "e5200000-0000-4000-8000-000000000004", name: "Recruiter A" };
  const REC_B = { sub: "e5100000-0000-4000-8000-000000000005", uid: "e5200000-0000-4000-8000-000000000005", name: "Recruiter B" };

  const PRJ_A = "P5-ALPHA";
  const PRJ_B = "P5-BETA";

  let deptRecId;
  let deptAcctId;
  let periodId;
  let batch1Id;
  let worker1Id;
  let worker2Id;
  let ambigRowId;
  let confirmedRowId;
  let procurementTplId;

  async function seedInternalUser(u, empCode, deptId, endedAt = null) {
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
       values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'phase5 link')`,
      [u.uid, personId],
    );
    await client.query(
      `insert into public.organization_person_department_memberships (person_id, department_id, started_at, ended_at, reason)
       values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', $3::timestamptz, 'phase5 dept')`,
      [personId, deptId, endedAt],
    );
    return personId;
  }

  async function seedWorkerProfileAndEntry({ workerId, workerCode, fullName, cccd12, projectId, recId, createdByUid, empCode }) {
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
      date_of_birth: { state: "provided", value: "1995-05-05" },
      national_id: { state: "provided", value: cccd12 },
      address: { state: "provided", value: "Bac Ninh" },
      phone: { state: "provided", value: "0988111222" },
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
    await client.query("commit");
    return entryId;
  }

  let teamAId;
  let recAPersonId;

  before(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "approval-wd-p5-pg-"));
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
    deptRecId = deptRows.find((d) => d.system_key === "RECRUITMENT")?.id ?? deptRows[0].id;
    deptAcctId = deptRows.find((d) => d.system_key === "ACCOUNTING")?.id ?? deptRows[1]?.id ?? deptRecId;

    await seedInternalUser(ADMIN, "HRP7001", deptRecId);
    await seedInternalUser(FIN_A, "HRP7002", deptAcctId);
    await seedInternalUser(ACCT_A, "HRP7003", deptAcctId);
    recAPersonId = await seedInternalUser(REC_A, "HRP7004", deptRecId, "2026-11-10T00:00:00Z");
    await seedInternalUser(REC_B, "HRP7005", deptRecId);

    // Simulate REC_A transferring from RECRUITMENT to ACCOUNTING on 2026-11-10 (for KPI-03 historical department snapshot test!)
    await client.query(
      `insert into public.organization_person_department_memberships (person_id, department_id, started_at, reason)
       values ($1::uuid, $2::uuid, '2026-11-10T00:00:00Z', 'transfer after oct')`,
      [recAPersonId, deptAcctId],
    );

    await client.query(
      `insert into public.authz_user_group_members (group_id, app_user_id, started_at, assigned_by_app_user_id)
       select g.group_id, $1::uuid, now() - interval '1 day', $1::uuid
         from public.authz_user_groups g
        where g.is_system_admin = true`,
      [ADMIN.uid],
    );

    const gidFin = nextUuid();
    await client.query(
      `insert into public.authz_user_groups (group_id, code, name, department_id, team_id, is_system_admin, active)
       values ($1::uuid, 'GRP_P5_FIN', 'GRP_P5_FIN', $2::uuid, null, false, true)`,
      [gidFin, deptAcctId],
    );
    await client.query(
      `insert into public.authz_user_group_module_roles (group_id, module_code, role_code, started_at, reason)
       values ($1::uuid, 'approvals', 'APPROVAL_FINANCE_REVIEWER', now() - interval '1 day', 'phase5 role')`,
      [gidFin],
    );
    await client.query(
      `insert into public.authz_user_group_members (group_id, app_user_id, started_at, assigned_by_app_user_id)
       values ($1::uuid, $2::uuid, now() - interval '1 day', $3::uuid)`,
      [gidFin, FIN_A.uid, ADMIN.uid],
    );

    await client.query(
      `insert into public.direct_entry_projects (project_id, display_name, active, version)
       values ($1, 'Alpha P5', true, 1), ($2, 'Beta P5', true, 1)`,
      [PRJ_A, PRJ_B],
    );

    await client.query("begin");
    await client.query("set local vendor_finance.admin_write_marker = 'on'");
    await client.query(
      `insert into public.vendor_finance_project_accountants (project_id, accountant_user_id, version, valid_from, assigned_by_user_id, assign_reason)
       values ($1, $2::uuid, 1, '2026-01-01', $3::uuid, 'p5 acct a')`,
      [PRJ_A, ACCT_A.uid, ADMIN.uid],
    );
    await client.query("commit");

    teamAId = nextUuid();
    await client.query(`insert into public.teams (team_id, code, display_name, active) values ($1::uuid, 'P5_TEAM', 'Phase 5 Team', true)`, [teamAId]);
    const recAId = nextUuid();
    const recBId = nextUuid();
    await client.query(
      `insert into public.recruiters (recruiter_id, display_name, active)
       values ($1::uuid, 'Recruiter A', true), ($2::uuid, 'Recruiter B', true)`,
      [recAId, recBId],
    );
    await client.query(
      `insert into public.direct_entry_app_user_recruiter_links (app_user_id, recruiter_id, verified, is_current, valid_from)
       values ($1::uuid, $2::uuid, true, true, '2026-01-01'), ($3::uuid, $4::uuid, true, true, '2026-01-01')`,
      [REC_A.uid, recAId, REC_B.uid, recBId],
    );
    await client.query(
      `insert into public.recruiter_provider_memberships (recruiter_id, provider_type, valid_from, is_current)
       values ($1::uuid, 'hrp', '2026-01-01', true), ($2::uuid, 'hrp', '2026-01-01', true)`,
      [recAId, recBId],
    );
    await client.query(
      `insert into public.recruiter_team_memberships (recruiter_id, team_id, valid_from, is_current)
       values ($1::uuid, $3::uuid, '2026-01-01', true), ($2::uuid, $3::uuid, '2026-01-01', true)`,
      [recAId, recBId, teamAId],
    );
    await client.query(
      `insert into public.direct_entry_project_manager_assignments (project_id, manager_recruiter_id, valid_from, is_current)
       values ($1, $2::uuid, '2026-01-01', true)`,
      [PRJ_A, recAId],
    );

    worker1Id = nextUuid();
    worker2Id = nextUuid();
    await seedWorkerProfileAndEntry({
      workerId: worker1Id,
      workerCode: "NLD-0000501",
      fullName: "Nguyen Van Mot",
      cccd12: "001095000501",
      projectId: PRJ_A,
      recId: recAId,
      createdByUid: REC_A.uid,
      empCode: "hrp-2026-000501",
    });
    await seedWorkerProfileAndEntry({
      workerId: worker2Id,
      workerCode: "NLD-0000502",
      fullName: "Tran Thi Hai",
      cccd12: "001095000502",
      projectId: PRJ_B,
      recId: recBId,
      createdByUid: REC_B.uid,
      empCode: "hrp-2026-000502",
    });

    // Period 2026-10 (default_end_date = 2026-10-31 -> REC_A was still in deptRecId)
    const pRes = await svcRpc(
      client,
      "workday_payroll_upsert_period_v1",
      "$1, $2::uuid, null::uuid, '2026-10', 'Thang 10/2026', '2026-10-01'::date, '2026-10-31'::date, 'OPEN'",
      [FIN_A.sub, FIN_A.uid],
    );
    periodId = pRes.period.period_id;

    // Policy on PRJ_A: threshold total_workdays >= 10
    await svcRpc(
      client,
      "workday_payroll_create_policy_version_v1",
      "$1, $2::uuid, $3, 'ALL', '2026-10-01'::date, null::date, 1, 0, 350000, $4::jsonb",
      [
        FIN_A.sub,
        FIN_A.uid,
        PRJ_A,
        JSON.stringify([
          { rule_code: "MIN_DAYS", label: "Toi thieu 10 cong", metric: "total_workdays", operator: ">=", threshold: 10 },
        ]),
      ],
    );

    // Recruiter aliases: 'rec_a_alias' -> REC_A, 'pool_hr' -> SYSTEM_POOL
    await svcRpc(
      client,
      "workday_payroll_upsert_recruiter_alias_v1",
      "$1, $2::uuid, null::uuid, 'rec_a_alias', 'rec_a_alias', $3::uuid, null, null, true",
      [FIN_A.sub, FIN_A.uid, REC_A.uid],
    );
    await svcRpc(
      client,
      "workday_payroll_upsert_recruiter_alias_v1",
      "$1, $2::uuid, null::uuid, 'pool_hr', 'pool_hr', null::uuid, null, 'SYSTEM_POOL', true",
      [FIN_A.sub, FIN_A.uid],
    );

    const b1 = await svcRpc(
      client,
      "workday_payroll_create_batch_v1",
      "$1, $2::uuid, $3::uuid, 'p5_r1.xlsx', $4, 'workday/p5/r1.xlsx', 4096, 'schema_v1', '{}'::jsonb, $5::jsonb",
      [
        FIN_A.sub,
        FIN_A.uid,
        periodId,
        sha256Hex("p5-r1"),
        JSON.stringify([
          // Worker 1 split across 2 rows on PRJ_A (6 + 6 = 12 >= 10 -> ELIGIBLE!) attributed to REC_A
          {
            row_index: 1,
            company_raw: "Alpha",
            project_id: PRJ_A,
            worker_name_raw: "Nguyen Van Mot",
            recruiter_raw: "rec_a_alias",
            resolved_worker_id: worker1Id,
            match_tier: "CONFIRMED_MANUAL",
            match_score: 100,
            total_workdays: 6,
            hc_workdays: 6,
            total_hours: 48,
          },
          {
            row_index: 2,
            company_raw: "Alpha",
            project_id: PRJ_A,
            worker_name_raw: "Nguyen Van Mot",
            recruiter_raw: "rec_a_alias",
            resolved_worker_id: worker1Id,
            match_tier: "AUTO_DETERMINISTIC",
            match_score: 100,
            total_workdays: 6,
            hc_workdays: 6,
            total_hours: 48,
          },
          // Ambiguous row on PRJ_A attributed to SYSTEM_POOL (for AI_MATCH_RESOLVER & KPI-05)
          {
            row_index: 3,
            company_raw: "Alpha",
            project_id: PRJ_A,
            worker_name_raw: "Le Van Ba",
            recruiter_raw: "pool_hr",
            resolved_worker_id: null,
            match_tier: "AMBIGUOUS",
            match_score: 65,
            total_workdays: 5,
            total_hours: 40,
          },
          // Worker 2 on PRJ_B attributed to REC_B
          {
            row_index: 4,
            company_raw: "Beta",
            project_id: PRJ_B,
            worker_name_raw: "Tran Thi Hai",
            resolved_recruiter_user_id: REC_B.uid,
            resolved_worker_id: worker2Id,
            match_tier: "CONFIRMED_MANUAL",
            match_score: 100,
            total_workdays: 8,
            total_hours: 64,
          },
        ]),
      ],
    );
    batch1Id = b1.batch.batch_id;
    await svcRpc(client, "workday_payroll_publish_batch_v1", "$1, $2::uuid, $3::uuid", [FIN_A.sub, FIN_A.uid, batch1Id]);

    const { rows: rowsFetched } = await client.query(
      `select row_id, row_index from public.payroll_import_rows where batch_id = $1::uuid order by row_index asc`,
      [batch1Id],
    );
    confirmedRowId = rowsFetched.find((r) => r.row_index === 1).row_id;
    ambigRowId = rowsFetched.find((r) => r.row_index === 3).row_id;

    const tpls = await svcRpc(client, "approval_list_templates_v1", "$1, $2::uuid", [ADMIN.sub, ADMIN.uid]);
    procurementTplId = tpls.templates.find((t) => t.code === "PROCUREMENT_EXPENSE").template_id;

    // Seed branch on PRJ_A & activate legacy v1 blueprint with AI_PRECHECK node for Phase 5 outbox regression
    const p5BranchId = nextUuid();
    await client.query(
      `insert into public.attendance_branches (branch_id, branch_code, display_name, branch_kind, active, updated_by_user_id)
       values ($1::uuid, 'CN-P5-AI', 'Chi nhanh P5 AI Test', 'BRANCH', true, $2::uuid)`,
      [p5BranchId, ADMIN.uid],
    );
    await client.query(`update public.direct_entry_projects set branch_id = $1::uuid where project_id = $2`, [p5BranchId, PRJ_A]);
    await client.query(
      `update public.approval_workflow_versions
          set status = 'ARCHIVED'
        where template_id = $1::uuid and status = 'PUBLISHED'`,
      [procurementTplId],
    );
    await client.query(
      `update public.approval_workflow_versions
          set status = 'PUBLISHED'
        where template_id = $1::uuid and version_number = 1`,
      [procurementTplId],
    );
  });

  after(async () => {
    if (client) await client.end().catch(() => {});
    if (admin) await admin.end().catch(() => {});
    if (serverStarted) runBin(pgCtl, ["-D", dataDir, "-m", "immediate", "stop"], { ignoreOutput: true });
    if (tempDir) await rm(tempDir, { recursive: true, force: true }).catch(() => {});
  });

  it("1. enforces hygiene (0 CR, 0 @), FORCE RLS, 0 grants on internals, and service_role-only ACLs", async () => {
    const raw = await readFile(path.join(MIGRATION_DIR, APPROVAL_WORKDAY_PHASE5_MIGRATION_NAME));
    assert.equal(raw.includes(13), false, "Migration #355 must be strict LF");
    assert.equal(raw.includes(64), false, "Migration #355 must contain 0 @ bytes");

    const { rows: rls } = await client.query(
      `select c.relname, c.relrowsecurity, c.relforcerowsecurity,
              (select count(*)::int from pg_catalog.pg_policies p where p.schemaname='public' and p.tablename=c.relname) as pol_cnt
         from pg_catalog.pg_class c
         join pg_catalog.pg_namespace n on n.oid = c.relnamespace
        where n.nspname='public' and c.relname in ('approval_ai_outbox', 'recruiter_payroll_kpi_snapshots')
        order by c.relname`,
    );
    assert.equal(rls.length, 2);
    for (const row of rls) {
      assert.equal(row.relrowsecurity, true);
      assert.equal(row.relforcerowsecurity, true);
      assert.equal(row.pol_cnt, 0);
    }

    for (const sig of APPROVAL_WORKDAY_PHASE5_INTERNAL_SIGNATURES) {
      const { rows: [g] } = await client.query(
        `select pg_catalog.has_function_privilege('service_role', $1::pg_catalog.regprocedure, 'EXECUTE') as svc`,
        [sig],
      );
      assert.equal(g.svc, false, `${sig} has 0 EXECUTE grants`);
    }
    for (const sig of APPROVAL_WORKDAY_PHASE5_RPC_SIGNATURES) {
      const { rows: [g] } = await client.query(
        `select pg_catalog.has_function_privilege('authenticated', $1::pg_catalog.regprocedure, 'EXECUTE') as auth,
                pg_catalog.has_function_privilege('service_role', $1::pg_catalog.regprocedure, 'EXECUTE') as svc`,
        [sig],
      );
      assert.equal(g.auth, false, `${sig} denies authenticated`);
      assert.equal(g.svc, true, `${sig} grants service_role`);
    }
  });

  it("2. enqueues/updates AI outbox idempotently and records non-blocking AI_PRECHECK verdicts (PASS/WARNING/HIGH_RISK)", async () => {
    // REC_A submits a PROCUREMENT_EXPENSE request (has AI_PRECHECK node 1 + human nodes)
    const created = await svcRpc(
      client,
      "approval_create_or_update_request_v1",
      "$1, $2::uuid, null::uuid, null::integer, 'PROCUREMENT_EXPENSE', 'Mua VPP P5', 'Test AI precheck', $3::uuid, 1500000, $4, '{}'::jsonb, 'p5-req-1'",
      [REC_A.sub, REC_A.uid, deptRecId, PRJ_A],
    );
    const sub = await svcRpc(
      client,
      "approval_submit_request_v1",
      "$1, $2::uuid, $3::uuid, $4, null",
      [REC_A.sub, REC_A.uid, created.request.request_id, created.request.version],
    );
    const reqId = sub.request.request_id;
    const det0 = await svcRpc(client, "approval_get_request_detail_v1", "$1, $2::uuid, $3::uuid", [REC_A.sub, REC_A.uid, reqId]);
    const aiTask = det0.tasks.find((t) => t.node_type === "AI_PRECHECK");
    assert.ok(aiTask, "AI_PRECHECK task exists");

    // REC_B (out of scope) blocked from enqueueing or listing AI outbox on REC_A's request
    await assert.rejects(
      svcRpc(client, "approval_enqueue_ai_outbox_v1", "$1, $2::uuid, 'AI_PRECHECK', $3::uuid, $4::uuid, null::uuid, '{}'::jsonb, 'bad-recb'", [
        REC_B.sub,
        REC_B.uid,
        reqId,
        aiTask.task_id,
      ]),
      (err) => err?.code === "42501",
    );

    const enq1 = await svcRpc(
      client,
      "approval_enqueue_ai_outbox_v1",
      "$1, $2::uuid, 'AI_PRECHECK', $3::uuid, $4::uuid, null::uuid, '{\"source\":\"n8n-test\"}'::jsonb, 'ai-pre-idem-1'",
      [REC_A.sub, REC_A.uid, reqId, aiTask.task_id],
    );
    assert.equal(enq1.replayed, false);
    assert.equal(enq1.outbox.status, "PENDING");
    assert.equal(enq1.outbox.payload_json.request_code, created.request.request_code);
    assert.match(enq1.outbox.created_at, ISO_MS_UTC_RE);

    const enqReplay = await svcRpc(
      client,
      "approval_enqueue_ai_outbox_v1",
      "$1, $2::uuid, 'AI_PRECHECK', $3::uuid, $4::uuid, null::uuid, '{}'::jsonb, 'ai-pre-idem-1'",
      [REC_A.sub, REC_A.uid, reqId, aiTask.task_id],
    );
    assert.equal(enqReplay.replayed, true);
    assert.equal(enqReplay.outbox.outbox_id, enq1.outbox.outbox_id);

    const disp = await svcRpc(client, "approval_update_ai_outbox_status_v1", "$1::uuid, 'DISPATCHED', null::jsonb, null", [
      enq1.outbox.outbox_id,
    ]);
    assert.equal(disp.outbox.attempt_count, 1);
    assert.match(disp.outbox.dispatched_at, ISO_MS_UTC_RE);

    const rec = await svcRpc(
      client,
      "approval_record_ai_precheck_result_v1",
      "$1::uuid, 'WARNING', 'Can kiem tra them hoa don VAT', $2::jsonb, 'Kinh gui doi tac bo sung hoa don', '{\"model\":\"gemini-2.5\"}'::jsonb, 'cb-idem-1'",
      [aiTask.task_id, JSON.stringify([{ code: "MISSING_VAT", severity: "WARNING", message: "Chua thay VAT" }])],
    );
    assert.equal(rec.replayed, false);
    assert.equal(rec.task.ai_precheck_status, "WARNING");
    assert.equal(rec.outbox_updated_count, 1);

    const recReplay = await svcRpc(
      client,
      "approval_record_ai_precheck_result_v1",
      "$1::uuid, 'WARNING', 'Can kiem tra them hoa don VAT', '[]'::jsonb, null, '{}'::jsonb, 'cb-idem-1'",
      [aiTask.task_id],
    );
    assert.equal(recReplay.replayed, true);

    const det1 = await svcRpc(client, "approval_get_request_detail_v1", "$1, $2::uuid, $3::uuid", [REC_A.sub, REC_A.uid, reqId]);
    const aiAfter = det1.tasks.find((t) => t.task_id === aiTask.task_id);
    assert.equal(aiAfter.ai_precheck_status, "WARNING");
    assert.equal(det1.request.status, "IN_PROGRESS", "AI precheck callback never blocks/closes request");
    const listOut = await svcRpc(client, "approval_list_ai_outbox_v1", "$1, $2::uuid, $3::uuid, null::uuid", [REC_A.sub, REC_A.uid, reqId]);
    assert.equal(listOut.items[0].status, "COMPLETED");
  });

  it("3. records AI_MATCH_RESOLVER suggestion without touching resolved_worker_id and skips CONFIRMED_MANUAL", async () => {
    const enq = await svcRpc(
      client,
      "approval_enqueue_ai_outbox_v1",
      "$1, $2::uuid, 'AI_MATCH_RESOLVER', null::uuid, null::uuid, $3::uuid, '{}'::jsonb, 'ai-match-idem-1'",
      [FIN_A.sub, FIN_A.uid, ambigRowId],
    );
    assert.equal(enq.outbox.outbox_kind, "AI_MATCH_RESOLVER");
    assert.ok(Array.isArray(enq.outbox.payload_json.candidate_profiles));
    assert.equal(Object.hasOwn(enq.outbox.payload_json.candidate_profiles[0], "national_id_normalized"), false);

    const sug = await svcRpc(
      client,
      "workday_payroll_record_ai_match_suggestion_v1",
      "$1::uuid, $2::jsonb, 'Goi y trung khop 88%', 'ai-match-idem-1'",
      [
        ambigRowId,
        JSON.stringify([{ worker_id: worker1Id, score: 88, reason: "Cung du an Alpha" }]),
      ],
    );
    assert.equal(sug.applied, true);
    assert.equal(sug.row.match_tier, "AI_SUGGESTED");
    assert.equal(sug.row.resolved_worker_id, null, "CRITICAL: must NEVER auto-write resolved_worker_id");
    assert.equal(sug.row.ai_match_candidates.length, 1);

    // CONFIRMED_MANUAL row must NEVER be overwritten
    const skip = await svcRpc(
      client,
      "workday_payroll_record_ai_match_suggestion_v1",
      "$1::uuid, $2::jsonb, 'Late callback', 'ai-match-skip-1'",
      [confirmedRowId, JSON.stringify([{ worker_id: worker2Id, score: 50 }])],
    );
    assert.equal(skip.applied, false);
    assert.equal(skip.skipped_reason, "ALREADY_MATCHED");
    assert.equal(skip.row.match_tier, "CONFIRMED_MANUAL");
    assert.equal(skip.row.resolved_worker_id, worker1Id);
  });

  it("4. scans overdue PENDING tasks for SLA escalation once and stays idempotent on repeat scans", async () => {
    // Pick an open PENDING human task and backdate its due_at
    const { rows: [pendingTk] } = await client.query(
      `select tk.task_id, tk.request_id, tk.assignee_app_user_id
         from public.approval_tasks tk
         join public.approval_requests r on r.request_id = tk.request_id
        where tk.status = 'PENDING'
          and tk.node_type <> 'AI_PRECHECK'
          and r.status = 'IN_PROGRESS'
        limit 1`,
    );
    assert.ok(pendingTk?.task_id);
    await client.query(`update public.approval_tasks set due_at = now() - interval '2 hours' where task_id = $1::uuid`, [pendingTk.task_id]);

    const scan1 = await svcRpc(client, "approval_scan_sla_escalations_v1", "100", []);
    assert.equal(scan1.escalated_count, 1);
    assert.equal(scan1.tasks[0].task_id, pendingTk.task_id);
    assert.match(scan1.tasks[0].due_at, ISO_MS_UTC_RE);

    const { rows: notifs } = await client.query(
      `select notification_type from public.approval_notifications where task_id = $1::uuid and notification_type = 'SLA_OVERDUE'`,
      [pendingTk.task_id],
    );
    assert.equal(notifs.length, 1);

    const scan2 = await svcRpc(client, "approval_scan_sla_escalations_v1", "100", []);
    assert.equal(scan2.scanned_count, 0);
    assert.equal(scan2.escalated_count, 0);
  });

  it("5. enforces KPI-01..05 (attribution, multi-row threshold, historical dept at default_end_date, stale on republish, SYSTEM_POOL, RBAC)", async () => {
    const comp = await svcRpc(
      client,
      "workday_payroll_compute_kpi_snapshots_v1",
      "$1, $2::uuid, $3::uuid, null",
      [FIN_A.sub, FIN_A.uid, periodId],
    );
    assert.equal(comp.snapshot_count, 3);

    const kpiRecA = comp.snapshots.find((s) => s.project_id === PRJ_A && s.recruiter_app_user_id === REC_A.uid);
    const kpiPoolA = comp.snapshots.find((s) => s.project_id === PRJ_A && s.recruiter_pool_code === "SYSTEM_POOL");
    const kpiRecB = comp.snapshots.find((s) => s.project_id === PRJ_B && s.recruiter_app_user_id === REC_B.uid);

    // KPI-01 + KPI-02: Worker1 split across 2 rows (6 + 6 = 12 >= 10) -> 1 eligible worker, 12 workdays
    assert.equal(kpiRecA.total_payroll_rows, 2);
    assert.equal(kpiRecA.eligible_worker_count, 1);
    assert.equal(kpiRecA.ineligible_worker_count, 0);
    assert.equal(Number(kpiRecA.eligible_workdays_sum), 12);
    // KPI-03: REC_A transferred to ACCOUNTING on 2026-11-10, so 2026-10-31 snapshot MUST preserve deptRecId
    assert.equal(kpiRecA.department_id, deptRecId);
    assert.equal(kpiRecA.is_stale, false);
    assert.match(kpiRecA.computed_at, ISO_MS_UTC_RE);

    // KPI-05: SYSTEM_POOL receives ambiguous/pool row
    assert.equal(kpiPoolA.recruiter_app_user_id, null);
    assert.equal(kpiPoolA.total_payroll_rows, 1);
    assert.equal(kpiPoolA.unmatched_row_count, 1);

    // REC_B on PRJ_B
    assert.equal(kpiRecB.total_payroll_rows, 1);

    // RBAC: QLDA (REC_A) sees project PRJ_A snapshots (own + SYSTEM_POOL), blocked 42501 on PRJ_B;
    // regular recruiter REC_B sees only own KPI on PRJ_B and is blocked 42501 on PRJ_A
    const recAList = await svcRpc(client, "workday_payroll_list_kpi_snapshots_v1", "$1, $2::uuid, $3::uuid, $4", [
      REC_A.sub,
      REC_A.uid,
      periodId,
      PRJ_A,
    ]);
    assert.equal(recAList.snapshots.length, 2);
    assert.equal(recAList.snapshots.some((s) => s.recruiter_app_user_id === REC_A.uid), true);
    await assert.rejects(
      svcRpc(client, "workday_payroll_list_kpi_snapshots_v1", "$1, $2::uuid, $3::uuid, $4", [REC_A.sub, REC_A.uid, periodId, PRJ_B]),
      (err) => err?.code === "42501",
    );

    const recBList = await svcRpc(client, "workday_payroll_list_kpi_snapshots_v1", "$1, $2::uuid, $3::uuid, $4", [
      REC_B.sub,
      REC_B.uid,
      periodId,
      PRJ_B,
    ]);
    assert.equal(recBList.snapshots.length, 1);
    assert.equal(recBList.snapshots[0].recruiter_app_user_id, REC_B.uid);
    await assert.rejects(
      svcRpc(client, "workday_payroll_list_kpi_snapshots_v1", "$1, $2::uuid, $3::uuid, $4", [REC_B.sub, REC_B.uid, periodId, PRJ_A]),
      (err) => err?.code === "42501",
    );

    // KPI-04: Publishing batch revision 2 marks existing KPI snapshots is_stale = true
    const b2 = await svcRpc(
      client,
      "workday_payroll_create_batch_v1",
      "$1, $2::uuid, $3::uuid, 'p5_r2.xlsx', $4, 'workday/p5/r2.xlsx', 4096, 'schema_v1', '{}'::jsonb, $5::jsonb",
      [
        FIN_A.sub,
        FIN_A.uid,
        periodId,
        sha256Hex("p5-r2"),
        JSON.stringify([
          {
            row_index: 1,
            company_raw: "Alpha",
            project_id: PRJ_A,
            worker_name_raw: "Nguyen Van Mot",
            recruiter_raw: "rec_a_alias",
            resolved_worker_id: worker1Id,
            match_tier: "CONFIRMED_MANUAL",
            match_score: 100,
            total_workdays: 8,
            total_hours: 64,
          },
        ]),
      ],
    );
    const pub2 = await svcRpc(client, "workday_payroll_publish_batch_v1", "$1, $2::uuid, $3::uuid", [
      FIN_A.sub,
      FIN_A.uid,
      b2.batch.batch_id,
    ]);
    assert.equal(pub2.stale_kpi_snapshot_count, 3);

    const listStale = await svcRpc(client, "workday_payroll_list_kpi_snapshots_v1", "$1, $2::uuid, $3::uuid, null", [
      FIN_A.sub,
      FIN_A.uid,
      periodId,
    ]);
    assert.equal(listStale.snapshots.every((s) => s.is_stale === true), true);

    // Recompute clears is_stale and reflects batch 2 (8 < 10 -> ineligible!)
    const comp2 = await svcRpc(
      client,
      "workday_payroll_compute_kpi_snapshots_v1",
      "$1, $2::uuid, $3::uuid, null",
      [FIN_A.sub, FIN_A.uid, periodId],
    );
    assert.equal(comp2.snapshot_count, 1);
    assert.equal(comp2.stale_cleared, 3);
    assert.equal(comp2.snapshots[0].is_stale, false);
    assert.equal(comp2.snapshots[0].eligible_worker_count, 0);
    assert.equal(comp2.snapshots[0].ineligible_worker_count, 1);
  });
});
