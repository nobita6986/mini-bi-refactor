/**
 * Hotfix: `public.approval__internal_inbox_rows` & `public.approval__internal_dynamic_inbox_rows`
 * UAT-scale performance & 4-role functional parity regression suite (Real PostgreSQL 18).
 *
 * Seeds UAT+ scale data:
 *   - 2,100 `work_report_obligations` across 3 templates x (5 teams + null-team org scope)
 *   -   620 `work_report_submissions` (`PENDING_REVIEW`, `APPROVED`, `REJECTED`, `COMPLETED`, + `DRAFT`)
 *   -   190 `direct_entry_change_requests` across 2 projects & 5 teams (`ENTRY_VOID`, `ENTRY_FIELD`, `PAYMENT`, `WORK_STATUS`)
 *   -   120 `leave_requests` across `TEAM_LEADER` & `DEPARTMENT_HEAD` routes and all statuses
 *   -    90 `attendance_explanations` across `TEAM_LEADER` & `DEPARTMENT_HEAD` routes and all statuses
 *   -    24 `salary_advance_requests`, 16 `crm_attribution_disputes`, and 30 dynamic `approval_requests`
 *
 * Verifies:
 *   1. SQL hygiene (0 CR bytes, 0 `@`), SECURITY DEFINER, `search_path`, BYPASSRLS owner, and 0 grants on `approval__internal_*`.
 *   2. Exact counts, item lists, tabs (`ACTION_REQUIRED`, `MY_SUBMITTED`, `MONITORING`), filters (`source_kind`,
 *      `project_id`, `search`), `deep_link_path`, and `quick_actions` (`["APPROVE","REJECT"]` vs `[]`) across:
 *        - Regular Recruiter (`STAFF_A`)
 *        - Team Leader (`TL_A`)
 *        - Department Head (`DEPT_HEAD_A`)
 *        - Full Admin (`ADMIN`)
 *   3. Performance & N+1 elimination under `statement_timeout = '2s'` + `pg_stat_user_functions` call-count bounds.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { Client } from "pg";

import { runMigrationApply } from "./lib/migration-validation.mjs";

const ROOT = process.cwd();
const MIGRATION_DIR = path.join(ROOT, "supabase", "migrations");
const HF_MIGRATION_FILE = "20261217205500_hf_approval_hub_inbox_perf.sql";

let seq = 1;
const nextUuid = () => `af170000-0000-4000-8000-${String(seq++).padStart(12, "0")}`;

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

async function connect(port, database = "postgres") {
  const client = new Client({
    host: "127.0.0.1",
    port,
    user: "postgres",
    database,
    application_name: "approval_hub_inbox_perf_test",
    connectionTimeoutMillis: 5000,
  });
  await client.connect();
  return client;
}

async function resetFunctionStats(client) {
  await client.query("select pg_stat_force_next_flush()");
  await client.query("select 1");
  await client.query("select pg_stat_reset()");
  await new Promise((resolve) => setTimeout(resolve, 30));
}

async function getFunctionCallCounts(client, names) {
  await client.query("select pg_stat_force_next_flush()");
  await new Promise((resolve) => setTimeout(resolve, 60));
  const { rows } = await client.query(
    `select funcname, calls::integer as calls
       from pg_stat_user_functions
      where schemaname = 'public'
        and funcname = any($1::text[])`,
    [names],
  );
  return Object.fromEntries(rows.map((r) => [r.funcname, r.calls]));
}

async function timedServiceRpc(client, fn, args, casts, timeout = "2s") {
  const placeholders = args.map((_, i) => `$${i + 1}::${casts[i]}`).join(", ");
  const startMs = performance.now();
  await client.query("begin");
  try {
    await client.query(`set local statement_timeout = '${timeout}'`);
    await client.query("set local role service_role");
    const { rows } = await client.query(`select public.${fn}(${placeholders}) as res`, args);
    await client.query("commit");
    return { res: rows[0].res, elapsedMs: performance.now() - startMs };
  } catch (err) {
    await client.query("rollback").catch(() => {});
    throw err;
  }
}

async function getCounts(client, actor, timeout = "2s") {
  return timedServiceRpc(
    client,
    "approval_hub_get_counts_v1",
    [actor.auth, actor.app],
    ["text", "uuid"],
    timeout,
  );
}

async function listInbox(client, actor, opts = {}, timeout = "2s") {
  return timedServiceRpc(
    client,
    "approval_hub_list_inbox_v1",
    [
      actor.auth,
      actor.app,
      opts.tab ?? "ACTION_REQUIRED",
      opts.source_kind ?? null,
      opts.project_id ?? null,
      opts.search ?? null,
      opts.limit ?? 100,
      opts.offset ?? 0,
    ],
    ["text", "uuid", "text", "text", "text", "text", "integer", "integer"],
    timeout,
  );
}

const TRACKED_FUNCS = [
  "work_report__internal_resolve_capability_authority",
  "leave_management__internal_can_actor_decide_request",
  "attendance_explanation__internal_can_actor_decide",
  "direct_entry_change_request_audience",
  "direct_entry_team_leader_request_team",
  "approval__internal_user_summary",
];

const initdb = binary("initdb");
const pgCtl = binary("pg_ctl");
const hasPg = Boolean(initdb && pgCtl);

describe(
  "Hotfix: Approval Hub inbox performance & 4-role parity (PG18)",
  { skip: !hasPg && "PostgreSQL 18 binaries not found" },
  () => {
    let tmpDir;
    let pgData;
    let pgLog;
    let port;
    let started = false;
    let db;

    const ADMIN = { auth: nextUuid(), app: nextUuid(), name: "Admin Toàn Hệ Thống", code: "HRP8001" };
    const TL_A = { auth: nextUuid(), app: nextUuid(), name: "Tổ Trưởng Alpha", code: "HRP8002" };
    const TL_B = { auth: nextUuid(), app: nextUuid(), name: "Tổ Trưởng Beta", code: "HRP8003" };
    const DEPT_HEAD_A = { auth: nextUuid(), app: nextUuid(), name: "Trưởng Phòng Marketing", code: "HRP8004" };
    const DEPT_HEAD_B = { auth: nextUuid(), app: nextUuid(), name: "Trưởng Phòng IT", code: "HRP8005" };
    const ACCT_A = { auth: nextUuid(), app: nextUuid(), name: "Kế Toán Alpha", code: "HRP8006" };
    const STAFF_A = { auth: nextUuid(), app: nextUuid(), name: "Chuyên Viên Tuyển Dụng A1", code: "HRP8010" };
    const STAFF_A2 = { auth: nextUuid(), app: nextUuid(), name: "Chuyên Viên Tuyển Dụng A2", code: "HRP8011" };
    const STAFF_MKT = { auth: nextUuid(), app: nextUuid(), name: "Chuyên Viên Marketing M1", code: "HRP8012" };
    const STAFF_IT = { auth: nextUuid(), app: nextUuid(), name: "Chuyên Viên IT I1", code: "HRP8013" };

    const PRJ_A = "ah_perf_prj_alpha";
    const PRJ_B = "ah_perf_prj_beta";
    const TEAMS = [
      { id: nextUuid(), code: "TEAM_PERF_A", name: "Nhóm Tuyển Dụng Alpha" },
      { id: nextUuid(), code: "TEAM_PERF_B", name: "Nhóm Tuyển Dụng Beta" },
      { id: nextUuid(), code: "TEAM_PERF_C", name: "Nhóm Tuyển Dụng Gamma" },
      { id: nextUuid(), code: "TEAM_PERF_D", name: "Nhóm Tuyển Dụng Delta" },
      { id: nextUuid(), code: "TEAM_PERF_E", name: "Nhóm Tuyển Dụng Epsilon" },
    ];
    const TEAM_A = TEAMS[0].id;
    const TEAM_B = TEAMS[1].id;

    // Pool of 15 extra recruiters across TEAM_B..TEAM_E (3 per team for B,C,D,E + 3 more)
    const POOL_USERS = Array.from({ length: 15 }, (_, idx) => ({
      auth: nextUuid(),
      app: nextUuid(),
      name: `Nhân Viên Nền ${idx + 1}`,
      code: `HRP81${String(idx + 1).padStart(2, "0")}`,
      teamIdx: (idx % 4) + 1, // teams B..E (indices 1..4)
    }));

    async function seedOrgUser(user, deptId) {
      const personId = nextUuid();
      user.personId = personId;
      await db.query("insert into auth.users (id, email) values ($1::uuid, $2)", [
        user.auth,
        `${user.code.toLowerCase()}@hrpartner.test`,
      ]);
      await db.query(
        `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
         values ($1::uuid, $2::uuid, $3, true, true, 1)`,
        [user.app, user.auth, user.name],
      );
      await db.query(
        `insert into public.organization_persons (person_id, employee_code, full_name, joined_on, status, version)
         values ($1::uuid, $2, $3, '2025-01-01', 'ACTIVE', 1)`,
        [personId, user.code, user.name],
      );
      await db.query(
        `insert into public.organization_account_person_links (app_user_id, person_id, started_at, reason)
         values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'Seed AH perf user')`,
        [user.app, personId],
      );
      await db.query(
        `insert into public.organization_person_department_memberships (person_id, department_id, started_at, reason)
         values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'Seed AH perf dept')`,
        [personId, deptId],
      );
    }

    async function linkRecruiterToTeam(user, teamId) {
      const recId = nextUuid();
      user.recId = recId;
      await db.query(
        "insert into public.recruiters (recruiter_id, display_name, personnel_code, active) values ($1::uuid, $2, $3, true)",
        [recId, user.name, user.code],
      );
      await db.query(
        `insert into public.direct_entry_app_user_recruiter_links (app_user_id, recruiter_id, verified, is_current, valid_from)
         values ($1::uuid, $2::uuid, true, true, '2025-01-01')`,
        [user.app, recId],
      );
      await db.query(
        `insert into public.recruiter_provider_memberships (recruiter_id, provider_type, valid_from, is_current)
         values ($1::uuid, 'hrp', '2025-01-01', true)`,
        [recId],
      );
      await db.query(
        `insert into public.recruiter_team_memberships (recruiter_id, team_id, valid_from, is_current)
         values ($1::uuid, $2::uuid, '2025-01-01', true)`,
        [recId, teamId],
      );
      return recId;
    }

    before(async () => {
      tmpDir = await mkdtemp(path.join(os.tmpdir(), "ah-inbox-perf-pg18-"));
      pgData = path.join(tmpDir, "data");
      pgLog = path.join(tmpDir, "postgres.log");
      port = await freePort();

      runBin(initdb, ["-D", pgData, "-U", "postgres", "-A", "trust", "--encoding=UTF8", "--locale=C"], {
        ignoreOutput: true,
      });
      runBin(
        pgCtl,
        [
          "-D",
          pgData,
          "-l",
          pgLog,
          "-o",
          `-F -p ${port} ${process.platform === "win32" ? "" : '-k "" '}-c listen_addresses=127.0.0.1 -c track_functions=all`,
          "start",
        ],
        { ignoreOutput: true },
      );
      started = true;

      db = await connect(port, "postgres");
      await db.query(
        "create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;",
      );
      await db.query(
        "create schema if not exists auth;" +
          " create table if not exists auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}'::jsonb);" +
          " create table if not exists auth.sessions (id uuid primary key, user_id uuid not null, created_at timestamptz not null default now(), not_after timestamptz);",
      );

      const dbUrl = `postgres://postgres@127.0.0.1:${port}/postgres`;
      const applyRes = await runMigrationApply({
        directory: MIGRATION_DIR,
        loadConfig: async () => ({ databaseUrl: dbUrl, projectRef: "ahperfpg18", usesPooler: false }),
        createClient: (url) => new Client({ connectionString: url }),
        log: () => {},
        errorLog: (m) => console.error(m),
      });
      assert.ok(applyRes.appliedCount >= 363, `expected >= 363 migrations, got ${applyRes.appliedCount}`);

      const { rows: deptRows } = await db.query(
        `select department_id::text as id, system_key
           from public.organization_departments
          where is_active = true
          order by system_key nulls last`,
      );
      const deptRec = deptRows.find((d) => d.system_key === "RECRUITMENT")?.id ?? deptRows[0].id;
      const deptMkt = deptRows.find((d) => d.system_key === "MARKETING")?.id ?? deptRows[0].id;
      const deptIt = deptRows.find((d) => d.system_key === "IT")?.id ?? deptRows[0].id;
      const deptAcct = deptRows.find((d) => d.system_key === "ACCOUNTING")?.id ?? deptRows[0].id;

      // Seed actors & background pool
      await seedOrgUser(ADMIN, deptRec);
      await seedOrgUser(TL_A, deptRec);
      await seedOrgUser(TL_B, deptRec);
      await seedOrgUser(DEPT_HEAD_A, deptMkt);
      await seedOrgUser(DEPT_HEAD_B, deptIt);
      await seedOrgUser(ACCT_A, deptAcct);
      await seedOrgUser(STAFF_A, deptRec);
      await seedOrgUser(STAFF_A2, deptRec);
      await seedOrgUser(STAFF_MKT, deptMkt);
      await seedOrgUser(STAFF_IT, deptIt);
      for (const u of POOL_USERS) {
        await seedOrgUser(u, deptRec);
      }

      // SYSTEM_ADMIN
      await db.query(
        `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason, is_protected, protected_reason)
         select g.group_id, $1::uuid, 'ADMIN_ASSIGNMENT', 'Seed AH Perf Admin', true, 'PROTECTED_OWNER_ADMIN'
           from public.authz_user_groups g where g.code = 'SYSTEM_ADMIN'`,
        [ADMIN.app],
      );

      // Projects & Teams
      await db.query(
        `insert into public.direct_entry_projects (project_id, display_name, active, version)
         values ($1, 'Dự Án Alpha Perf', true, 1), ($2, 'Dự Án Beta Perf', true, 1)`,
        [PRJ_A, PRJ_B],
      );
      for (const tm of TEAMS) {
        await db.query(
          "insert into public.teams (team_id, code, display_name, active) values ($1::uuid, $2, $3, true)",
          [tm.id, tm.code, tm.name],
        );
      }

      // Link recruiters & team leaders
      await linkRecruiterToTeam(TL_A, TEAM_A);
      await linkRecruiterToTeam(TL_B, TEAM_B);
      await linkRecruiterToTeam(STAFF_A, TEAM_A);
      await linkRecruiterToTeam(STAFF_A2, TEAM_A);
      for (const u of POOL_USERS) {
        await linkRecruiterToTeam(u, TEAMS[u.teamIdx].id);
      }

      await db.query(
        `insert into public.direct_entry_team_leader_assignments (
           team_id, leader_app_user_id, leader_recruiter_id, valid_from, is_current
         ) values
           ($1::uuid, $2::uuid, $3::uuid, '2025-01-01', true),
           ($4::uuid, $5::uuid, $6::uuid, '2025-01-01', true)`,
        [TEAM_A, TL_A.app, TL_A.recId, TEAM_B, TL_B.app, TL_B.recId],
      );

      // Department heads
      await db.query(
        `insert into public.organization_department_heads (department_id, person_id, started_at, reason)
         values
           ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'Seed Dept Head MKT'),
           ($3::uuid, $4::uuid, '2025-01-01T00:00:00Z', 'Seed Dept Head IT')`,
        [deptMkt, DEPT_HEAD_A.personId, deptIt, DEPT_HEAD_B.personId],
      );

      // Project accountant for PRJ_A
      await db.query("begin");
      await db.query("set local vendor_finance.admin_write_marker = 'on'");
      await db.query(
        `insert into public.vendor_finance_project_accountants (
           project_id, accountant_user_id, version, valid_from, assigned_by_user_id, assign_reason
         ) values ($1, $2::uuid, 1, '2025-01-01', $3::uuid, 'Seed Acct A')`,
        [PRJ_A, ACCT_A.app, ADMIN.app],
      );
      await db.query("commit");

      // Capability groups for TL_A & TL_B (CONTEXT_TEAM scoped)
      for (const [tl, teamId, code] of [
        [TL_A, TEAM_A, "GRP_AH_PERF_TLA"],
        [TL_B, TEAM_B, "GRP_AH_PERF_TLB"],
      ]) {
        const grpId = nextUuid();
        await db.query(
          `insert into public.authz_user_groups (group_id, code, name, department_id, team_id, active, is_system_admin)
           values ($1::uuid, $2, $2, $3::uuid, $4::uuid, true, false)`,
          [grpId, code, deptRec, teamId],
        );
        for (const cap of ["report_review", "report_view", "change_review", "team_manager_assign"]) {
          await db.query(
            `insert into public.authz_user_group_capabilities (group_id, capability, started_at, reason)
             values ($1::uuid, $2, '2025-01-01T00:00:00Z', 'Seed TL perf caps')`,
            [grpId, cap],
          );
        }
        await db.query(
          `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason)
           values ($1::uuid, $2::uuid, 'ADMIN_ASSIGNMENT', 'Seed TL perf member')`,
          [grpId, tl.app],
        );
      }

      const {
        rows: [reasonRow],
      } = await db.query(
        `insert into public.direct_entry_restricted_reasons (actor_user_id, reason_text)
         values ($1::uuid, 'Dieu chinh ho so perf test')
         returning reason_id::text as id`,
        [ADMIN.app],
      );
      const reasonId = reasonRow.id;

      // -----------------------------------------------------------------------
      // 1. Seed 2,100 work_report_obligations & 620 work_report_submissions
      //    across 3 templates x (5 teams + null-team org scope)
      // -----------------------------------------------------------------------
      const minimalWrSchema = JSON.stringify({
        version: "work-report-schema/1.0",
        sections: [
          {
            section_key: "kpi",
            label: "KPI",
            description: null,
            sort_order: 10,
            fields: [
              {
                field_key: "calls",
                section_key: "kpi",
                sort_order: 10,
                label: "Cuộc gọi",
                description: null,
                field_type: "integer",
                required: true,
                default_value: 0,
                validation: { min_value: 0, max_value: 10000, allow_zero: true },
                options: null,
                is_metric: true,
                metric_spec: {
                  metric_key: "calls",
                  unit: "cuộc",
                  aggregations: ["SUM"],
                  null_policy: "EXCLUDE_FROM_AVG",
                  zero_policy: "INCLUDE_AS_ZERO",
                  compatible_group: "perf_calls_v1",
                },
                is_dimension: false,
              },
            ],
          },
        ],
      });
      const minimalWrContract = JSON.stringify({
        version: "work-report-metrics/1.0",
        metrics: [
          {
            metric_key: "calls",
            field_key: "calls",
            field_type: "integer",
            unit: "cuộc",
            aggregations: ["SUM"],
            null_policy: "EXCLUDE_FROM_AVG",
            zero_policy: "INCLUDE_AS_ZERO",
            compatible_group: "perf_calls_v1",
          },
        ],
      });

      const wrTemplates = [
        { id: nextUuid(), verId: nextUuid(), asgnId: nextUuid(), code: "PERF_WR_DAILY", name: "Báo cáo ngày Perf", freq: "DAILY" },
        { id: nextUuid(), verId: nextUuid(), asgnId: nextUuid(), code: "PERF_WR_WEEKLY", name: "Báo cáo tuần Perf", freq: "DAILY" },
        { id: nextUuid(), verId: nextUuid(), asgnId: nextUuid(), code: "PERF_WR_MONTHLY", name: "Báo cáo chuyên đề Perf", freq: "DAILY" },
      ];
      for (const tpl of wrTemplates) {
        await db.query(
          `insert into public.work_report_templates (template_id, template_code, display_name, default_frequency, status, created_by_user_id)
           values ($1::uuid, $2, $3, 'DAILY', 'ACTIVE', $4::uuid)`,
          [tpl.id, tpl.code, tpl.name, ADMIN.app],
        );
        await db.query(
          `insert into public.work_report_template_versions (
             version_id, template_id, version_no, status, requires_review,
             schema_json, metric_contract_json, schema_checksum, published_by_user_id, published_at
           ) values ($1::uuid, $2::uuid, 1, 'PUBLISHED', true, $3::jsonb, $4::jsonb, repeat('a', 64), $5::uuid, now())`,
          [tpl.verId, tpl.id, minimalWrSchema, minimalWrContract, ADMIN.app],
        );
        await db.query(
          "update public.work_report_templates set current_published_version_id = $1::uuid where template_id = $2::uuid",
          [tpl.verId, tpl.id],
        );
        await db.query(
          `insert into public.work_report_assignments (
             assignment_id, template_id, template_version_id, target_kind, target_team_id,
             frequency, effective_from, assigned_by_user_id
           ) values ($1::uuid, $2::uuid, $3::uuid, 'TEAM', $4::uuid, 'DAILY', '2025-01-01', $5::uuid)`,
          [tpl.asgnId, tpl.id, tpl.verId, TEAM_A, ADMIN.app],
        );
      }

      // Deterministic TEAM_A work reports (70 obligations, 51 non-DRAFT submissions + 1 DRAFT):
      //   - STAFF_A own: 2 PENDING_REVIEW + 2 APPROVED + 1 DRAFT (4 visible in inbox; 2 open submitted; actionable for TL_A = 2)
      //   - STAFF_A2 in TEAM_A: 22 PENDING_REVIEW (ACTIVE) + 2 PENDING_REVIEW (CANCELLED -> not actionable, still in monitoring!)
      //                         + 21 APPROVED/REJECTED/COMPLETED = 45 visible in TEAM_A (actionable for TL_A = 22)
      //   - TL_A own in TEAM_A: 1 PENDING_REVIEW + 1 APPROVED = 2 visible (0 actionable for TL_A due to self-review ban; 1 actionable for ADMIN!)
      // Total TEAM_A visible submissions = 4 + 45 + 2 = 51 (TL_A action_required = 2 + 22 = 24, TL_A monitoring = 51).
      await db.query(
        `with spec as (
           -- 1..5: STAFF_A (1..2 PENDING_REVIEW, 3..4 APPROVED, 5 DRAFT)
           select i,
                  $1::uuid as assignee_id,
                  $4::uuid as team_id,
                  'TEAM_PERF_A'::text as team_code,
                  'Nhóm Tuyển Dụng Alpha'::text as team_name,
                  'ACTIVE'::text as ob_status,
                  case when i <= 2 then 'PENDING_REVIEW' when i <= 4 then 'APPROVED' else 'DRAFT' end as sub_state
             from generate_series(1, 5) as s(i)
           union all
           -- 6..50: STAFF_A2 (6..27 ACTIVE PENDING_REVIEW [22], 28..29 CANCELLED PENDING_REVIEW [2], 30..40 APPROVED [11], 41..45 REJECTED [5], 46..50 COMPLETED [5])
           select i,
                  $2::uuid,
                  $4::uuid,
                  'TEAM_PERF_A',
                  'Nhóm Tuyển Dụng Alpha',
                  case when i in (28, 29) then 'CANCELLED' else 'ACTIVE' end,
                  case
                    when i <= 29 then 'PENDING_REVIEW'
                    when i <= 40 then 'APPROVED'
                    when i <= 45 then 'REJECTED'
                    else 'COMPLETED'
                  end
             from generate_series(6, 50) as s(i)
           union all
           -- 51..52: TL_A own (51 PENDING_REVIEW, 52 APPROVED)
           select i,
                  $3::uuid,
                  $4::uuid,
                  'TEAM_PERF_A',
                  'Nhóm Tuyển Dụng Alpha',
                  'ACTIVE',
                  case when i = 51 then 'PENDING_REVIEW' else 'APPROVED' end
             from generate_series(51, 52) as s(i)
           union all
           -- 53..70: unsubmitted TEAM_A obligations (18 rows)
           select i,
                  $2::uuid,
                  $4::uuid,
                  'TEAM_PERF_A',
                  'Nhóm Tuyển Dụng Alpha',
                  'ACTIVE',
                  null::text
             from generate_series(53, 70) as s(i)
         ),
         ins_ob as (
           insert into public.work_report_obligations (
             obligation_id, template_id, template_version_id, assignment_id,
             assignee_app_user_id, snapshot_team_id, snapshot_team_code, snapshot_team_display_name,
             period_type, period_key, period_start_date, period_end_date, due_at, obligation_status
           )
           select gen_random_uuid(),
                  $5::uuid,
                  $6::uuid,
                  $7::uuid,
                  sp.assignee_id,
                  sp.team_id,
                  sp.team_code,
                  sp.team_name,
                  'DAILY',
                  pg_catalog.to_char(date '2026-01-01' + sp.i, 'YYYY-MM-DD'),
                  date '2026-01-01' + sp.i,
                  date '2026-01-01' + sp.i,
                  now() + interval '1 day',
                  sp.ob_status
             from spec sp
           returning obligation_id, assignee_app_user_id, snapshot_team_id, period_start_date
         )
         insert into public.work_report_submissions (
           submission_id, obligation_id, template_id, template_version_id,
           assignee_app_user_id, submitted_by_user_id, submitted_team_id,
           state, first_submitted_at, latest_submitted_at, version
         )
         select gen_random_uuid(),
                ob.obligation_id,
                $5::uuid,
                $6::uuid,
                ob.assignee_app_user_id,
                ob.assignee_app_user_id,
                ob.snapshot_team_id,
                sp.sub_state,
                case when sp.sub_state = 'DRAFT' then null else now() - interval '1 hour' end,
                case when sp.sub_state = 'DRAFT' then null else now() - interval '30 minutes' end,
                1
           from ins_ob ob
           join spec sp
             on (date '2026-01-01' + sp.i) = ob.period_start_date
            and sp.assignee_id = ob.assignee_app_user_id
          where sp.sub_state is not null`,
        [STAFF_A.app, STAFF_A2.app, TL_A.app, TEAM_A, wrTemplates[0].id, wrTemplates[0].verId, wrTemplates[0].asgnId],
      );

      // Background 2,030 obligations across TEAM_B..TEAM_E + null-team MKT/IT across all 3 templates,
      // with 569 non-DRAFT submissions (150 PENDING_REVIEW ACTIVE + 419 APPROVED/REJECTED/COMPLETED) -> total 2,100 obligations & 621 submissions (620 visible to ADMIN!)
      const poolAppIds = [...POOL_USERS.map((u) => u.app), STAFF_MKT.app, STAFF_IT.app];
      const poolTeamIds = [...POOL_USERS.map((u) => TEAMS[u.teamIdx].id), null, null];
      const poolTeamCodes = [...POOL_USERS.map((u) => TEAMS[u.teamIdx].code), null, null];
      const poolTeamNames = [...POOL_USERS.map((u) => TEAMS[u.teamIdx].name), null, null];

      await db.query(
        `with tpls as (
           select *
             from unnest(
               $1::uuid[],
               $2::uuid[],
               $3::uuid[]
             ) with ordinality as t(tpl_id, ver_id, asgn_id, tpl_ord)
         ),
         actors as (
           select *
             from unnest(
               $4::uuid[],
               $5::uuid[],
               $6::text[],
               $7::text[]
             ) with ordinality as a(app_id, team_id, team_code, team_name, act_ord)
         ),
         gen as (
           select i,
                  ((i - 1) % 3) + 1 as tpl_ord,
                  ((i - 1) % 17) + 1 as act_ord,
                  case
                    when i <= 150 then 'PENDING_REVIEW'
                    when i <= 350 then 'APPROVED'
                    when i <= 470 then 'REJECTED'
                    when i <= 569 then 'COMPLETED'
                    else null
                  end as sub_state
             from generate_series(1, 2030) as s(i)
         ),
         ins_ob as (
           insert into public.work_report_obligations (
             obligation_id, template_id, template_version_id, assignment_id,
             assignee_app_user_id, snapshot_team_id, snapshot_team_code, snapshot_team_display_name,
             period_type, period_key, period_start_date, period_end_date, due_at, obligation_status
           )
           select gen_random_uuid(),
                  tp.tpl_id,
                  tp.ver_id,
                  tp.asgn_id,
                  ac.app_id,
                  ac.team_id,
                  ac.team_code,
                  ac.team_name,
                  'DAILY',
                  pg_catalog.to_char(date '2020-01-01' + g.i, 'YYYY-MM-DD'),
                  date '2020-01-01' + g.i,
                  date '2020-01-01' + g.i,
                  now() + interval '2 days',
                  'ACTIVE'
             from gen g
             join tpls tp on tp.tpl_ord = g.tpl_ord
             join actors ac on ac.act_ord = g.act_ord
           returning obligation_id, template_id, template_version_id, assignee_app_user_id, snapshot_team_id, period_start_date
         )
         insert into public.work_report_submissions (
           submission_id, obligation_id, template_id, template_version_id,
           assignee_app_user_id, submitted_by_user_id, submitted_team_id,
           state, first_submitted_at, latest_submitted_at, version
         )
         select gen_random_uuid(),
                ob.obligation_id,
                ob.template_id,
                ob.template_version_id,
                ob.assignee_app_user_id,
                ob.assignee_app_user_id,
                ob.snapshot_team_id,
                g.sub_state,
                now() - interval '2 hours',
                now() - interval '1 hour',
                1
           from ins_ob ob
           join gen g on (date '2020-01-01' + g.i) = ob.period_start_date
          where g.sub_state is not null`,
        [
          wrTemplates.map((t) => t.id),
          wrTemplates.map((t) => t.verId),
          wrTemplates.map((t) => t.asgnId),
          poolAppIds,
          poolTeamIds,
          poolTeamCodes,
          poolTeamNames,
        ],
      );

      // -----------------------------------------------------------------------
      // 2. Seed 200 direct_entries + 190 direct_entry_change_requests
      //    - 1..3: STAFF_A own entries on TEAM_A / PRJ_A -> 2 PENDING + 1 APPROVED (decided by TL_A)
      //    - 4..23: STAFF_A2 entries on TEAM_A / PRJ_A -> 8 PENDING + 12 APPROVED (decided by TL_A)
      //    - 24..190: POOL_USERS[0] entries on TEAM_B / PRJ_B -> 30 PENDING + 137 APPROVED/REJECTED/WITHDRAWN (decided by TL_B)
      //    Total = 190 change requests:
      //      - STAFF_A: action_required=0, my_submitted=3 (2 open), monitoring=0
      //      - TL_A: action_required=10 (2 from STAFF_A + 8 from STAFF_A2), my_submitted=0, monitoring=23
      //      - DEPT_HEAD_A: 0 across all tabs
      //      - ADMIN: action_required=40 (10 TEAM_A + 30 TEAM_B), monitoring=190
      // -----------------------------------------------------------------------
      await db.query(
        `with gen as (
           select i,
                  gen_random_uuid() as cand_id,
                  gen_random_uuid() as sub_id,
                  gen_random_uuid() as entry_id,
                  gen_random_uuid() as cr_id,
                  case
                    when i <= 3 then $1::uuid
                    when i <= 23 then $2::uuid
                    else $3::uuid
                  end as owner_user_id,
                  case
                    when i <= 3 then $4::uuid
                    when i <= 23 then $5::uuid
                    else $6::uuid
                  end as rec_id,
                  case when i <= 23 then $7::uuid else $8::uuid end as team_id,
                  case when i <= 23 then $9::text else $10::text end as project_id
             from generate_series(1, 200) as s(i)
         ),
         ins_cand as (
           insert into public.direct_entry_candidates (candidate_id)
           select cand_id from gen
           returning candidate_id
         ),
         ins_sub as (
           insert into public.direct_entry_submissions (submission_id, created_by_user_id, state, submitted_at, version)
           select sub_id, owner_user_id, 'SUBMITTED', now() - interval '3 days', 1
             from gen
           returning submission_id
         ),
         ins_ent as (
           insert into public.direct_entries (
             entry_id, submission_id, candidate_id, created_by_user_id, project_id,
             first_work_date, employee_code, worker_details, recruiter_id, team_id,
             provider_type, labor_type, version
           )
           select g.entry_id,
                  g.sub_id,
                  g.cand_id,
                  g.owner_user_id,
                  g.project_id,
                  date '2026-10-01',
                  'hrp-2026-' || lpad((700000 + g.i)::text, 6, '0'),
                  pg_catalog.jsonb_build_object(
                    'display_name', 'Công Nhân Perf ' || g.i::text,
                    'date_of_birth', pg_catalog.jsonb_build_object('state', 'unknown'),
                    'national_id', pg_catalog.jsonb_build_object('state', 'unknown'),
                    'address', pg_catalog.jsonb_build_object('state', 'unknown'),
                    'phone', pg_catalog.jsonb_build_object('state', 'unknown')
                  ),
                  g.rec_id,
                  g.team_id,
                  'hrp',
                  'TEMPORARY',
                  1
             from gen g
           returning entry_id
         ),
         ins_cr as (
           insert into public.direct_entry_change_requests (
             request_id, proposer_user_id, state, version, idempotency_key, request_hash,
             reason_id, decided_by_user_id, decided_at, decision_reason_id
           )
           select g.cr_id,
                  g.owner_user_id,
                  case
                    when g.i in (1, 2) then 'PENDING'
                    when g.i = 3 then 'APPROVED'
                    when g.i between 4 and 11 then 'PENDING'
                    when g.i between 12 and 23 then 'APPROVED'
                    when g.i between 24 and 53 then 'PENDING'
                    when g.i between 54 and 130 then 'APPROVED'
                    when g.i between 131 and 170 then 'REJECTED'
                    else 'WITHDRAWN'
                  end,
                  1,
                  'ah_perf_cr_' || g.i::text,
                  pg_catalog.md5(g.i::text) || pg_catalog.md5((g.i * 7)::text),
                  $11::uuid,
                  case
                    when g.i in (1, 2) or (g.i between 4 and 11) or (g.i between 24 and 53) or g.i > 170 then null
                    when g.i <= 23 then $12::uuid
                    else $13::uuid
                  end,
                  case
                    when g.i in (1, 2) or (g.i between 4 and 11) or (g.i between 24 and 53) or g.i > 170 then null
                    else now() - interval '1 hour'
                  end,
                  case
                    when g.i in (1, 2) or (g.i between 4 and 11) or (g.i between 24 and 53) or g.i > 170 then null
                    else $11::uuid
                  end
             from gen g
            where g.i <= 190
           returning request_id
         )
         insert into public.direct_entry_change_request_items (
           request_id, entry_id, target_kind, expected_version, proposal
         )
         select g.cr_id,
                g.entry_id,
                case
                  when g.i <= 3 then 'ENTRY_VOID'
                  when g.i % 3 = 0 then 'PAYMENT'
                  when g.i % 3 = 1 then 'ENTRY_FIELD'
                  else 'WORK_STATUS'
                end,
                1,
                case
                  when g.i <= 3 then '{"reason":"Trung ho so perf"}'::jsonb
                  else '{"note":"Cap nhat perf"}'::jsonb
                end
           from gen g
          where g.i <= 190`,
        [
          STAFF_A.app,
          STAFF_A2.app,
          POOL_USERS[0].app,
          STAFF_A.recId,
          STAFF_A2.recId,
          POOL_USERS[0].recId,
          TEAM_A,
          TEAM_B,
          PRJ_A,
          PRJ_B,
          reasonId,
          TL_A.app,
          TL_B.app,
        ],
      );

      // -----------------------------------------------------------------------
      // 3. Seed 120 leave_requests:
      //    - 1..4: STAFF_A -> TL_A (TEAM_A): 2 PENDING + 2 APPROVED (decided by TL_A)
      //    - 5..20: STAFF_A2 -> TL_A (TEAM_A): 6 PENDING + 10 APPROVED (decided by TL_A)
      //    - 21..38: STAFF_MKT -> DEPT_HEAD_A (MKT): 7 PENDING + 11 APPROVED (decided by DEPT_HEAD_A)
      //    - 39..120: POOL_USERS[1] / STAFF_IT -> TL_B / DEPT_HEAD_B: 20 PENDING + 62 APPROVED/REJECTED/WITHDRAWN
      //    Counts:
      //      - STAFF_A: action=0, my_submitted=4 (2 open), monitoring=0
      //      - TL_A: action=8 (2 STAFF_A + 6 STAFF_A2), monitoring=20
      //      - DEPT_HEAD_A: action=7, monitoring=18
      //      - ADMIN: action=35 (8 + 7 + 20), monitoring=120
      // -----------------------------------------------------------------------
      await db.query(
        `insert into public.leave_requests (
           request_id, app_user_id, status, pay_treatment, employment_status_snapshot,
           unit_kind_snapshot, requested_units, reason, route_kind,
           primary_approver_app_user_id, routed_team_id, routed_team_name,
           routed_department_id, routed_department_name,
           decided_by_app_user_id, decided_at
         )
         select gen_random_uuid(),
                case
                  when i <= 4 then $1::uuid
                  when i <= 20 then $2::uuid
                  when i <= 38 then $3::uuid
                  when i <= 90 then $4::uuid
                  else $5::uuid
                end,
                case
                  when i in (1, 2) or (i between 5 and 10) or (i between 21 and 27) or (i between 39 and 58) then 'PENDING'
                  when i <= 100 then 'APPROVED'
                  when i <= 110 then 'REJECTED'
                  else 'WITHDRAWN'
                end,
                'PAID_LEAVE',
                'OFFICIAL',
                case
                  when i <= 20 then 'RECRUITMENT'
                  when i <= 38 then 'MARKETING'
                  when i <= 90 then 'RECRUITMENT'
                  else 'IT'
                end,
                2,
                'Xin nghi phep lo ' || i::text || case when i = 21 then ' [SEARCH_MKT_TOKEN_100%]' else '' end,
                case
                  when i <= 20 or (i between 39 and 90) then 'TEAM_LEADER'
                  else 'DEPARTMENT_HEAD'
                end,
                case
                  when i <= 20 then $6::uuid
                  when i <= 38 then $7::uuid
                  when i <= 90 then $8::uuid
                  else $9::uuid
                end,
                case
                  when i <= 20 then $10::uuid
                  when i between 39 and 90 then $11::uuid
                  else null
                end,
                case
                  when i <= 20 then 'Nhóm Tuyển Dụng Alpha'
                  when i between 39 and 90 then 'Nhóm Tuyển Dụng Beta'
                  else null
                end,
                case
                  when i between 21 and 38 then $12::uuid
                  when i > 90 then $13::uuid
                  else null
                end,
                case
                  when i between 21 and 38 then 'Marketing'
                  when i > 90 then 'IT'
                  else null
                end,
                case
                  when i in (1, 2) or (i between 5 and 10) or (i between 21 and 27) or (i between 39 and 58) or i > 110 then null
                  when i <= 20 then $6::uuid
                  when i <= 38 then $7::uuid
                  when i <= 90 then $8::uuid
                  else $9::uuid
                end,
                case
                  when i in (1, 2) or (i between 5 and 10) or (i between 21 and 27) or (i between 39 and 58) or i > 110 then null
                  else now() - interval '2 hours'
                end
           from generate_series(1, 120) as s(i)`,
        [
          STAFF_A.app,
          STAFF_A2.app,
          STAFF_MKT.app,
          POOL_USERS[1].app,
          STAFF_IT.app,
          TL_A.app,
          DEPT_HEAD_A.app,
          TL_B.app,
          DEPT_HEAD_B.app,
          TEAM_A,
          TEAM_B,
          deptMkt,
          deptIt,
        ],
      );

      // -----------------------------------------------------------------------
      // 4. Seed 90 attendance_explanations:
      //    - 1..2: STAFF_A -> TL_A (1 PENDING + 1 APPROVED)
      //    - 3..16: STAFF_A2 -> TL_A (5 PENDING + 9 APPROVED/REJECTED)
      //    - 17..30: STAFF_MKT -> DEPT_HEAD_A (6 PENDING + 8 APPROVED/REJECTED)
      //    - 31..90: POOL_USERS[2] / STAFF_IT -> TL_B / DEPT_HEAD_B (15 PENDING + 45 APPROVED/REJECTED)
      //    Counts:
      //      - STAFF_A: action=0, my_submitted=2 (1 open), monitoring=0
      //      - TL_A: action=6 (1 STAFF_A + 5 STAFF_A2), monitoring=16
      //      - DEPT_HEAD_A: action=6, monitoring=14
      //      - ADMIN: action=27 (6 + 6 + 15), monitoring=90
      // -----------------------------------------------------------------------
      await db.query(
        `insert into public.attendance_explanations (
           explanation_id, app_user_id, business_date, slot_code, slot_index, slot_label,
           session_code, target_time, grace_before_minutes, grace_after_minutes,
           policy_version_used, original_slot_status, reason, status,
           unit_kind_snapshot, route_kind, primary_approver_app_user_id,
           routed_team_id, routed_team_name, routed_department_id, routed_department_name,
           decided_by_app_user_id, decided_at
         )
         select gen_random_uuid(),
                case
                  when i <= 2 then $1::uuid
                  when i <= 16 then $2::uuid
                  when i <= 30 then $3::uuid
                  when i <= 70 then $4::uuid
                  else $5::uuid
                end,
                date '2026-01-01' + i,
                'SLOT_1',
                1,
                'Vào ca sáng',
                'AM',
                '08:00',
                15,
                15,
                1,
                'MISSING',
                'Giai trinh cham cong lo ' || i::text,
                case
                  when i = 1 or (i between 3 and 7) or (i between 17 and 22) or (i between 31 and 45) then 'PENDING'
                  when i % 2 = 0 then 'APPROVED'
                  else 'REJECTED'
                end,
                case
                  when i <= 16 or (i between 31 and 70) then 'RECRUITMENT'
                  when i between 17 and 30 then 'MARKETING'
                  else 'IT'
                end,
                case
                  when i <= 16 or (i between 31 and 70) then 'TEAM_LEADER'
                  else 'DEPARTMENT_HEAD'
                end,
                case
                  when i <= 16 then $6::uuid
                  when i <= 30 then $7::uuid
                  when i <= 70 then $8::uuid
                  else $9::uuid
                end,
                case
                  when i <= 16 then $10::uuid
                  when i between 31 and 70 then $11::uuid
                  else null
                end,
                case
                  when i <= 16 then 'Nhóm Tuyển Dụng Alpha'
                  when i between 31 and 70 then 'Nhóm Tuyển Dụng Beta'
                  else null
                end,
                case
                  when i between 17 and 30 then $12::uuid
                  when i > 70 then $13::uuid
                  else null
                end,
                case
                  when i between 17 and 30 then 'Marketing'
                  when i > 70 then 'IT'
                  else null
                end,
                case
                  when i = 1 or (i between 3 and 7) or (i between 17 and 22) or (i between 31 and 45) then null
                  when i <= 16 then $6::uuid
                  when i <= 30 then $7::uuid
                  when i <= 70 then $8::uuid
                  else $9::uuid
                end,
                case
                  when i = 1 or (i between 3 and 7) or (i between 17 and 22) or (i between 31 and 45) then null
                  else now() - interval '1 hour'
                end
           from generate_series(1, 90) as s(i)`,
        [
          STAFF_A.app,
          STAFF_A2.app,
          STAFF_MKT.app,
          POOL_USERS[2].app,
          STAFF_IT.app,
          TL_A.app,
          DEPT_HEAD_A.app,
          TL_B.app,
          DEPT_HEAD_B.app,
          TEAM_A,
          TEAM_B,
          deptMkt,
          deptIt,
        ],
      );

      // -----------------------------------------------------------------------
      // 5. Seed 24 salary_advance_requests & 16 crm_attribution_disputes & 30 dynamic approval_requests
      //    - Salary advances: 12 on PRJ_A (created by TL_B), 12 on PRJ_B (created by TL_B) -> ADMIN sees 24 in monitoring, 0 action_required
      //    - CRM disputes: 16 on PRJ_B (entry created by POOL_USERS[0], claimant POOL_USERS[1], OPEN) -> ADMIN sees 16 in action_required & monitoring
      //    - Dynamic approval_requests (PROCUREMENT_EXPENSE): 30 rows:
      //        * 1..2: requester STAFF_A, IN_PROGRESS, pending APPROVAL task assigned to TL_A (PRJ_A)
      //        * 3..5: requester STAFF_MKT, IN_PROGRESS, pending APPROVAL task assigned to DEPT_HEAD_A (PRJ_A)
      //        * 6..30: requester POOL_USERS[3], COMPLETED (15 on PRJ_A, 10 on PRJ_B), task decided by TL_B
      // -----------------------------------------------------------------------
      const { rows: prjEntries } = await db.query(
        `select entry_id, project_id
           from public.direct_entries
          order by employee_code asc`,
      );
      const prjAEntries = prjEntries.filter((e) => e.project_id === PRJ_A).map((e) => e.entry_id);
      const prjBEntries = prjEntries.filter((e) => e.project_id === PRJ_B).map((e) => e.entry_id);

      await db.query("begin");
      await db.query("set local salary_advance.write_marker = 'on'");
      await db.query(
        `insert into public.salary_advance_requests (
           request_id, project_id, worker_entry_id, requested_amount_vnd, initial_content,
           request_state, created_by_user_id, last_actor_user_id
         )
         select gen_random_uuid(),
                case when i <= 12 then $1::text else $2::text end,
                case when i <= 12 then ($3::uuid[])[i] else ($4::uuid[])[i - 12] end,
                1500000,
                'Tam ung perf ' || i::text,
                case when i % 3 = 0 then 'APPROVED' else 'OPEN' end,
                $5::uuid,
                $5::uuid
           from generate_series(1, 24) as s(i)`,
        [PRJ_A, PRJ_B, prjAEntries.slice(0, 12), prjBEntries.slice(0, 12), TL_B.app],
      );
      await db.query("commit");

      await db.query(
        `insert into public.crm_attribution_disputes (
           dispute_id, entry_id, claimant_app_user_id, current_entry_recruiter_id,
           status, reason, qlda_response_status
         )
         select gen_random_uuid(),
                ($1::uuid[])[i],
                $2::uuid,
                $3::uuid,
                case when i <= 10 then 'OPEN' else 'REJECTED' end,
                'Khieu nai CRM perf ' || i::text,
                'PENDING'
           from generate_series(1, 16) as s(i)`,
        [prjBEntries.slice(20, 36), POOL_USERS[1].app, POOL_USERS[0].recId],
      );

      const {
        rows: [procTpl],
      } = await db.query(
        `select t.template_id, v.version_id, v.blueprint_json
           from public.approval_templates t
           join public.approval_workflow_versions v
             on v.template_id = t.template_id
            and v.status = 'PUBLISHED'
          where t.code = 'PROCUREMENT_EXPENSE'
          limit 1`,
      );

      await db.query(
        `with gen as (
           select i,
                  gen_random_uuid() as req_id,
                  case
                    when i <= 2 then $1::uuid
                    when i <= 5 then $2::uuid
                    else $3::uuid
                  end as requester_id,
                  case
                    when i <= 2 then $4::uuid
                    when i <= 5 then $5::uuid
                    else $6::uuid
                  end as assignee_id,
                  case when i <= 20 then $7::text else $8::text end as project_id,
                  case when i <= 5 then 'IN_PROGRESS' else 'COMPLETED' end as req_status,
                  case when i <= 5 then 'PENDING' else 'APPROVED' end as task_status
             from generate_series(1, 30) as s(i)
         ),
         ins_req as (
           insert into public.approval_requests (
             request_id, request_code, template_id, template_code, workflow_version_id,
             blueprint_snapshot, requester_app_user_id, project_id, status,
             title, summary, amount_vnd, current_iteration,
             current_node_key, current_node_title, current_node_type, submitted_at
           )
           select g.req_id,
                  'DX-2026-' || lpad((900000 + g.i)::text, 6, '0'),
                  $9::uuid,
                  'PROCUREMENT_EXPENSE',
                  $10::uuid,
                  $11::jsonb,
                  g.requester_id,
                  g.project_id,
                  g.req_status,
                  'Đề xuất chi mua sắm Perf ' || g.i::text,
                  'Chi phí thiết bị lô ' || g.i::text,
                  2500000,
                  1,
                  'direct_manager',
                  'Quản lý trực tiếp duyệt',
                  'APPROVAL',
                  now() - interval '1 hour'
             from gen g
           returning request_id
         ),
         ins_iter as (
           insert into public.approval_iterations (
             request_id, iteration_number, trigger_kind, entry_node_key, started_by_app_user_id, snapshot_amount_vnd
           )
           select g.req_id, 1, 'INITIAL_SUBMIT', 'direct_manager', g.requester_id, 2500000
             from gen g
           returning request_id
         )
         insert into public.approval_tasks (
           request_id, iteration_number, node_key, node_position, node_title, node_type,
           requires_bod_role, consensus_mode, task_sequence,
           assignee_app_user_id, original_assignee_app_user_id, resolved_source_kind, status
         )
         select g.req_id,
                1,
                'direct_manager',
                1,
                'Quản lý trực tiếp duyệt',
                'APPROVAL',
                false,
                'PARALLEL_ANY',
                1,
                g.assignee_id,
                g.assignee_id,
                'DIRECT_MANAGER',
                g.task_status
           from gen g`,
        [
          STAFF_A.app,
          STAFF_MKT.app,
          POOL_USERS[3].app,
          TL_A.app,
          DEPT_HEAD_A.app,
          TL_B.app,
          PRJ_A,
          PRJ_B,
          procTpl.template_id,
          procTpl.version_id,
          JSON.stringify(procTpl.blueprint_json),
        ],
      );

      await db.query(
        `analyze
           public.work_report_obligations,
           public.work_report_submissions,
           public.direct_entries,
           public.direct_entry_change_requests,
           public.direct_entry_change_request_items,
           public.leave_requests,
           public.attendance_explanations,
           public.salary_advance_requests,
           public.crm_attribution_disputes,
           public.approval_requests,
           public.approval_tasks`,
      );
    });

    after(async () => {
      await db?.end().catch(() => {});
      if (started && pgCtl) {
        spawnSync(pgCtl, ["-D", pgData, "-m", "immediate", "stop"], { stdio: "ignore", windowsHide: true });
      }
      if (tmpDir) {
        await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
      }
    });

    it("1. enforces strict LF (0 CR bytes), 0 '@' chars, SECURITY DEFINER, BYPASSRLS owner, and 0 grants on approval__internal_*", async () => {
      const migPath = path.join(MIGRATION_DIR, HF_MIGRATION_FILE);
      const rawBuf = await readFile(migPath);
      assert.equal(rawBuf.includes(13), false, `${HF_MIGRATION_FILE} must have 0 CR bytes`);
      assert.equal(rawBuf.includes(64), false, `${HF_MIGRATION_FILE} must have 0 '@' characters`);

      for (const sig of [
        "public.approval__internal_inbox_rows(uuid, uuid, text, text, text)",
        "public.approval__internal_dynamic_inbox_rows(uuid, uuid, text, text, text)",
      ]) {
        const {
          rows: [row],
        } = await db.query(
          `select p.prosecdef,
                  (r.rolsuper or r.rolbypassrls) as owner_bypassrls,
                  ('search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[]))) as sp_ok,
                  pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
                  pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                  pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                  pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
             from pg_catalog.pg_proc p
             join pg_catalog.pg_roles r on r.oid = p.proowner
            where p.oid = $1::pg_catalog.regprocedure`,
          [sig],
        );
        assert.deepEqual(row, {
          prosecdef: true,
          owner_bypassrls: true,
          sp_ok: true,
          pub_exec: false,
          anon_exec: false,
          auth_exec: false,
          svc_exec: false,
        });
      }
    });

    it("2. preserves 100% functional parity across Recruiter, Team Leader, Department Head, and Full Admin (counts, 3 tabs, filters, search, quick_actions)", async () => {
      // --- 2A. Regular Recruiter (STAFF_A) ---
      // Own submitted:
      //   WORK_REPORT: 4 total (2 open PENDING_REVIEW, 2 APPROVED) [DRAFT excluded]
      //   CHANGE_REQUEST: 3 total (2 open PENDING, 1 APPROVED)
      //   LEAVE_REQUEST: 4 total (2 open PENDING, 2 APPROVED)
      //   ATTENDANCE_EXPLANATION: 2 total (1 open PENDING, 1 APPROVED)
      //   PROCUREMENT_EXPENSE (dynamic): 2 total (2 open IN_PROGRESS) -> note dynamic sets flag_monitoring=true for own requests!
      const { res: staffCounts } = await getCounts(db, STAFF_A);
      assert.equal(staffCounts.action_required_total, 0);
      assert.equal(staffCounts.my_submitted_open, 2 + 2 + 2 + 1 + 2); // 9 open submitted
      assert.equal(staffCounts.monitoring_total, 2); // ONLY own 2 dynamic PROCUREMENT_EXPENSE requests, 0 legacy cross-unit leakage!

      const { res: staffAr } = await listInbox(db, STAFF_A, { tab: "ACTION_REQUIRED" });
      assert.equal(staffAr.total_count, 0);
      assert.equal(staffAr.items.length, 0);

      const { res: staffMine } = await listInbox(db, STAFF_A, { tab: "MY_SUBMITTED", limit: 100 });
      assert.equal(staffMine.total_count, 4 + 3 + 4 + 2 + 2); // 15 total own items
      for (const item of staffMine.items) {
        assert.equal(item.requester_code, STAFF_A.code);
        assert.equal(item.action_required, false);
        assert.deepEqual(item.quick_actions, []);
        if (item.source_kind === "WORK_REPORT") {
          assert.match(item.deep_link_path, /^\/work-reports\/my-reports\?obligationId=/);
        }
      }

      // --- 2B. Team Leader (TL_A) ---
      // Action required on TEAM_A:
      //   WORK_REPORT: 24 (2 STAFF_A + 22 STAFF_A2 ACTIVE PENDING_REVIEW; 2 CANCELLED + 1 TL_A own excluded)
      //   CHANGE_REQUEST: 10 (2 STAFF_A + 8 STAFF_A2 PENDING)
      //   LEAVE_REQUEST: 8 (2 STAFF_A + 6 STAFF_A2 PENDING)
      //   ATTENDANCE_EXPLANATION: 6 (1 STAFF_A + 5 STAFF_A2 PENDING)
      //   PROCUREMENT_EXPENSE: 2 (assigned pending tasks)
      // Total action_required = 50
      // Monitoring on TEAM_A:
      //   WORK_REPORT: 51 (all TEAM_A non-draft submissions)
      //   CHANGE_REQUEST: 23 (all TEAM_A change requests)
      //   LEAVE_REQUEST: 20 (all TEAM_A leave requests)
      //   ATTENDANCE_EXPLANATION: 16 (all TEAM_A explanations)
      //   PROCUREMENT_EXPENSE: 2 (task participant)
      // Total monitoring = 112
      const { res: tlCounts } = await getCounts(db, TL_A);
      assert.deepEqual(tlCounts.by_source, {
        SALARY_ADVANCE: 0,
        LEAVE_REQUEST: 8,
        ATTENDANCE_EXPLANATION: 6,
        CRM_DISPUTE: 0,
        CHANGE_REQUEST: 10,
        WORK_REPORT: 24,
        PROCUREMENT_EXPENSE: 2,
        STAFF_SALARY_ADVANCE: 0,
        WORKDAY_RECONCILIATION: 0,
        WORKER_DISPUTE: 0,
      });
      assert.equal(tlCounts.action_required_total, 50);
      assert.equal(tlCounts.my_submitted_open, 1); // TL_A own PENDING_REVIEW work report
      assert.equal(tlCounts.monitoring_total, 112);

      const { res: tlAr } = await listInbox(db, TL_A, { tab: "ACTION_REQUIRED", limit: 100 });
      assert.equal(tlAr.total_count, 50);
      assert.equal(tlAr.items.length, 50);
      for (const item of tlAr.items) {
        assert.equal(item.action_required, true);
        if (item.source_kind === "PROCUREMENT_EXPENSE") {
          assert.deepEqual(item.quick_actions, ["APPROVE", "REQUEST_CHANGES", "REJECT"]);
        } else {
          assert.deepEqual(item.quick_actions, ["APPROVE", "REJECT"]);
        }
        if (item.source_kind === "WORK_REPORT") {
          assert.match(item.deep_link_path, /^\/work-reports\/reviews\?obligationId=/);
        }
      }

      const { res: tlMine } = await listInbox(db, TL_A, { tab: "MY_SUBMITTED" });
      assert.equal(tlMine.total_count, 2); // TL_A own 2 work reports (1 PENDING_REVIEW + 1 APPROVED)
      for (const item of tlMine.items) {
        assert.equal(item.action_required, false);
        assert.deepEqual(item.quick_actions, []);
      }

      const { res: tlPrjFilter } = await listInbox(db, TL_A, { tab: "MONITORING", project_id: PRJ_A, limit: 100 });
      assert.equal(tlPrjFilter.total_count, 23 + 2); // 23 TEAM_A change requests on PRJ_A + 2 dynamic requests on PRJ_A
      const { res: tlOtherPrj } = await listInbox(db, TL_A, { tab: "MONITORING", project_id: PRJ_B });
      assert.equal(tlOtherPrj.total_count, 0); // zero cross-project / cross-team leakage!

      // --- 2C. Department Head (DEPT_HEAD_A — Marketing) ---
      const { res: dhCounts } = await getCounts(db, DEPT_HEAD_A);
      assert.deepEqual(dhCounts.by_source, {
        SALARY_ADVANCE: 0,
        LEAVE_REQUEST: 7,
        ATTENDANCE_EXPLANATION: 6,
        CRM_DISPUTE: 0,
        CHANGE_REQUEST: 0,
        WORK_REPORT: 0,
        PROCUREMENT_EXPENSE: 3,
        STAFF_SALARY_ADVANCE: 0,
        WORKDAY_RECONCILIATION: 0,
        WORKER_DISPUTE: 0,
      });
      assert.equal(dhCounts.action_required_total, 16);
      assert.equal(dhCounts.monitoring_total, 18 + 14 + 3); // 18 MKT leaves + 14 MKT explanations + 3 assigned dynamic requests = 35

      // Escaped wildcard `%` search test on DEPT_HEAD_A
      const { res: dhSearch } = await listInbox(db, DEPT_HEAD_A, {
        tab: "ACTION_REQUIRED",
        source_kind: "LEAVE_REQUEST",
        search: "[SEARCH_MKT_TOKEN_100%]",
      });
      assert.equal(dhSearch.total_count, 1);
      assert.equal(dhSearch.items[0].requester_code, STAFF_MKT.code);

      // --- 2D. Full Admin (ADMIN) ---
      // Company-wide monitoring totals:
      //   WORK_REPORT: 51 (TEAM_A) + 569 (pool) = 620
      //   CHANGE_REQUEST: 190
      //   LEAVE_REQUEST: 120
      //   ATTENDANCE_EXPLANATION: 90
      //   SALARY_ADVANCE: 24 (0 action_required because accountant-only)
      //   CRM_DISPUTE: 16 (10 OPEN action_required)
      //   PROCUREMENT_EXPENSE: 30 (0 action_required for ADMIN because tasks assigned to TL_A/DEPT_HEAD_A)
      // Total monitoring = 620 + 190 + 120 + 90 + 24 + 16 + 30 = 1,090
      const { res: adminCounts } = await getCounts(db, ADMIN);
      assert.equal(adminCounts.monitoring_total, 1090);
      assert.equal(adminCounts.by_source.SALARY_ADVANCE, 0);
      assert.equal(adminCounts.by_source.CRM_DISPUTE, 10);
      assert.equal(adminCounts.by_source.CHANGE_REQUEST, 40); // 10 TEAM_A + 30 TEAM_B
      assert.equal(adminCounts.by_source.LEAVE_REQUEST, 35); // 8 + 7 + 20
      assert.equal(adminCounts.by_source.ATTENDANCE_EXPLANATION, 27); // 6 + 6 + 15
      assert.equal(adminCounts.by_source.WORK_REPORT, 25 + 150); // 24 TEAM_A + 1 TL_A own + 150 pool = 175
      assert.equal(adminCounts.action_required_total, 10 + 40 + 35 + 27 + 175); // 287

      // Search by requester employee code across all 1,090 items
      const { res: adminByCode } = await listInbox(db, ADMIN, {
        tab: "MONITORING",
        search: STAFF_A.code,
        limit: 100,
      });
      assert.equal(adminByCode.total_count, 15);

      // --- 2E. Project Accountant (ACCT_A — PRJ_A only) ---
      const { res: acctCounts } = await getCounts(db, ACCT_A);
      assert.equal(acctCounts.by_source.SALARY_ADVANCE, 8);
      assert.equal(acctCounts.action_required_total, 8);
      const { res: acctSaMon } = await listInbox(db, ACCT_A, { tab: "MONITORING", source_kind: "SALARY_ADVANCE" });
      assert.equal(acctSaMon.total_count, 12);
      assert.equal(acctCounts.monitoring_total, 12 + 20); // 12 PRJ_A salary advances + 20 PRJ_A dynamic requests
      const { res: acctAllMon } = await listInbox(db, ACCT_A, { tab: "MONITORING", limit: 100 });
      assert.equal(acctAllMon.items.every((item) => item.project_id === PRJ_A), true);
    });

    it("3. completes get_counts + list_inbox well under safety threshold (< 1500ms, 2s statement_timeout) with N+1 fanout eliminated across all 4 roles", async (t) => {
      // Warm plan cache once per role, then measure clean execution + exact function call counts
      for (const actor of [STAFF_A, TL_A, DEPT_HEAD_A, ADMIN]) {
        await getCounts(db, actor, "2s");
        await listInbox(db, actor, { tab: "ACTION_REQUIRED" }, "2s");
      }

      // 3A. Regular Recruiter (non-Full-Admin worst-case N+1 victim previously > 16,000ms timeout!)
      await resetFunctionStats(db);
      const staffCountsRun = await getCounts(db, STAFF_A, "2s");
      const staffArRun = await listInbox(db, STAFF_A, { tab: "ACTION_REQUIRED" }, "2s");
      const staffMonRun = await listInbox(db, STAFF_A, { tab: "MONITORING" }, "2s");
      const staffMineRun = await listInbox(db, STAFF_A, { tab: "MY_SUBMITTED" }, "2s");
      const staffFuncCalls = await getFunctionCallCounts(db, TRACKED_FUNCS);

      t.diagnostic(
        `[Recruiter STAFF_A] counts=${staffCountsRun.elapsedMs.toFixed(1)}ms, AR=${staffArRun.elapsedMs.toFixed(1)}ms, MON=${staffMonRun.elapsedMs.toFixed(1)}ms, MINE=${staffMineRun.elapsedMs.toFixed(1)}ms, calls=${JSON.stringify(staffFuncCalls)}`,
      );

      for (const [label, ms] of [
        ["STAFF_A get_counts", staffCountsRun.elapsedMs],
        ["STAFF_A list_inbox(ACTION_REQUIRED)", staffArRun.elapsedMs],
        ["STAFF_A list_inbox(MONITORING)", staffMonRun.elapsedMs],
        ["STAFF_A list_inbox(MY_SUBMITTED)", staffMineRun.elapsedMs],
      ]) {
        assert.ok(ms < 1500, `${label} took ${ms.toFixed(1)}ms (expected < 1500ms on 2,100 obligations / 620 submissions)`);
      }

      // Across 4 RPC invocations (each scanning 620 WR submissions, 190 CRs, 120 leaves, 90 explanations, 30 dynamic):
      // - Previously: work_report__internal_resolve_capability_authority would run 4 * 620 * 5 = 12,400 times!
      //   Now: <= 4 * (18 scopes * 2) = 144 times total (<= 36 per RPC)!
      assert.ok(
        (staffFuncCalls.work_report__internal_resolve_capability_authority ?? 0) <= 144,
        `expected <= 144 WR capability calls across 4 RPCs, got ${staffFuncCalls.work_report__internal_resolve_capability_authority}`,
      );
      assert.equal(
        staffFuncCalls.leave_management__internal_can_actor_decide_request ?? 0,
        0,
        "regular recruiter must invoke leave_management__internal_can_actor_decide_request 0 times",
      );
      assert.equal(
        staffFuncCalls.attendance_explanation__internal_can_actor_decide ?? 0,
        0,
        "regular recruiter must invoke attendance_explanation__internal_can_actor_decide 0 times",
      );
      assert.equal(
        staffFuncCalls.direct_entry_change_request_audience ?? 0,
        0,
        "regular recruiter must invoke direct_entry_change_request_audience 0 times",
      );
      assert.equal(
        staffFuncCalls.direct_entry_team_leader_request_team ?? 0,
        0,
        "regular recruiter must invoke direct_entry_team_leader_request_team 0 times",
      );
      // STAFF_A only ever sees own items (1 distinct user across 5 queues * 4 RPCs <= 20 calls, vs 4 * 1,090 = 4,360 previously!)
      assert.ok(
        (staffFuncCalls.approval__internal_user_summary ?? 0) <= 24,
        `expected <= 24 user_summary calls for STAFF_A across 4 RPCs, got ${staffFuncCalls.approval__internal_user_summary}`,
      );

      // 3B. Team Leader (TL_A), Department Head (DEPT_HEAD_A), and Full Admin (ADMIN)
      for (const [roleLabel, actor] of [
        ["Team Leader TL_A", TL_A],
        ["Department Head DEPT_HEAD_A", DEPT_HEAD_A],
        ["Full Admin ADMIN", ADMIN],
      ]) {
        await resetFunctionStats(db);
        const cRun = await getCounts(db, actor, "2s");
        const arRun = await listInbox(db, actor, { tab: "ACTION_REQUIRED", limit: 50 }, "2s");
        const monRun = await listInbox(db, actor, { tab: "MONITORING", limit: 50 }, "2s");
        const calls = await getFunctionCallCounts(db, TRACKED_FUNCS);

        t.diagnostic(
          `[${roleLabel}] counts=${cRun.elapsedMs.toFixed(1)}ms, AR=${arRun.elapsedMs.toFixed(1)}ms, MON=${monRun.elapsedMs.toFixed(1)}ms, calls=${JSON.stringify(calls)}`,
        );

        assert.ok(cRun.elapsedMs < 1500, `${roleLabel} get_counts took ${cRun.elapsedMs.toFixed(1)}ms (expected < 1500ms)`);
        assert.ok(arRun.elapsedMs < 1500, `${roleLabel} list_inbox(AR) took ${arRun.elapsedMs.toFixed(1)}ms (expected < 1500ms)`);
        assert.ok(monRun.elapsedMs < 1500, `${roleLabel} list_inbox(MON) took ${monRun.elapsedMs.toFixed(1)}ms (expected < 1500ms)`);
        assert.ok(
          (calls.work_report__internal_resolve_capability_authority ?? 0) <= 108,
          `${roleLabel}: expected <= 108 WR capability calls across 3 RPCs, got ${calls.work_report__internal_resolve_capability_authority}`,
        );
        // Only 25 distinct users exist in the entire seeded DB -> across 7 queues * 3 RPCs, deduplicated user_summary <= 200 (vs 3 * 1,090 = 3,270 previously)
        assert.ok(
          (calls.approval__internal_user_summary ?? 0) <= 200,
          `${roleLabel}: expected deduplicated approval__internal_user_summary <= 200 calls across 3 RPCs, got ${calls.approval__internal_user_summary}`,
        );
      }
    });
  },
);
