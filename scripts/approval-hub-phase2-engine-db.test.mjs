/**
 * Approval Hub V2 Phase 2 Dynamic Workflow Engine — Real PostgreSQL 18 Acceptance Suite.
 *
 * Pure ESM (`node --test`). Covers Migration #352:
 *   1. ACL, FORCE RLS & SQL hygiene (0 CR bytes, 0 `@`, 9 Group A tables, 21+2 RPCs, 16 helpers, 2 seeded v1 templates).
 *   2. Config Admin RBAC, BoD publish guardrail (`APPROVAL_SPENDING_REQUIRES_BOD`), JSON Logic validation, Dry-Run simulator.
 *   3. `PROCUREMENT_EXPENSE` e2e (`AI_PRECHECK` non-blocking, frozen `blueprint_snapshot` across v2 publish, `early_close_on_disburse` skipping Node 5-6).
 *   4. `CHANGES_REQUESTED` Iteration #2 (`RESUME_AT_NODE` & `RESTART_FROM_FIRST`), `WITHDRAW`, append-only audit triggers (`55000`).
 *   5. Over-budget settlement (`settled_amount_vnd > amount_vnd`) spawning `parent_request_id` supplement request to BoD.
 *   6. Consensus modes (`PARALLEL_ANY` 2-connection concurrency race + `40001`, `PARALLEL_ALL`, `MAJORITY`, `SEQUENTIAL`).
 *   7. Self-approval ban, delegation resolution + cycle guard (`A->B->A`), unresolved node (`APPROVAL_NODE_UNRESOLVED`).
 *   8. Attachments, comments, notifications, `approval_resolve_push_targets_internal_v1`, and `/approvals` inbox/counts integration.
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
  APPROVAL_HUB_PHASE2_INTERNAL_SIGNATURES,
  APPROVAL_HUB_PHASE2_MIGRATION_NAME,
  APPROVAL_HUB_PHASE2_RPC_SIGNATURES,
  BRANCH_360_PHASE2_AND_3_RETIRED_RPC_SIGNATURES,
  runMigrationApply,
} from "./lib/migration-validation.mjs";

const ROOT = process.cwd();
const MIGRATION_DIR = path.join(ROOT, "supabase", "migrations");
const TEST_DB = "approval_hub_phase2_test";

let seq = 1;
function nextUuid() {
  return `b2000000-0000-4000-8000-${String(seq++).padStart(12, "0")}`;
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

describe("Approval Hub Phase 2 Dynamic Workflow Engine (PostgreSQL 18)", () => {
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
  const CONFIG_ADMIN = { sub: nextUuid(), uid: nextUuid(), name: "Config Admin" };
  const BOD_A = { sub: nextUuid(), uid: nextUuid(), name: "BoD Approver A" };
  const FIN_A = { sub: nextUuid(), uid: nextUuid(), name: "Finance Reviewer A" };
  const TL_A = { sub: nextUuid(), uid: nextUuid(), name: "Team Leader A" };
  const STAFF_A = { sub: nextUuid(), uid: nextUuid(), name: "Staff Requester A" };
  const STAFF_B = { sub: nextUuid(), uid: nextUuid(), name: "Staff Peer B" };
  const STAFF_C = { sub: nextUuid(), uid: nextUuid(), name: "Staff Peer C" };
  const DELEGATE_D = { sub: nextUuid(), uid: nextUuid(), name: "Delegate D" };
  const OUTSIDER = { sub: nextUuid(), uid: nextUuid(), name: "Outsider Staff" };
  const PARTNER_U = { sub: nextUuid(), uid: nextUuid(), name: "Partner Blocked" };

  let deptRecId;
  let deptAcctId;
  let teamAId;
  let procurementTplId;
  let salaryAdvTplId;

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
       values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'phase2 db test link')`,
      [u.uid, personId],
    );
    await client.query(
      `insert into public.organization_person_department_memberships (person_id, department_id, started_at, reason)
       values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'phase2 db test dept')`,
      [personId, deptId],
    );
  }

  async function seedApprovalsRoleGroup(code, deptId, roleCode, userUids) {
    const gid = nextUuid();
    await client.query(
      `insert into public.authz_user_groups (group_id, code, name, department_id, team_id, is_system_admin, active)
       values ($1::uuid, $2, $3, $4::uuid, null, false, true)`,
      [gid, code, code, deptId],
    );
    await client.query(
      `insert into public.authz_user_group_module_roles (group_id, module_code, role_code, started_at, reason)
       values ($1::uuid, 'approvals', $2, now() - interval '1 day', 'phase2 db test seed')`,
      [gid, roleCode],
    );
    for (const uid of userUids) {
      await client.query(
        `insert into public.authz_user_group_members (group_id, app_user_id, started_at, assigned_by_app_user_id)
         values ($1::uuid, $2::uuid, now() - interval '1 day', $3::uuid)`,
        [gid, uid, ADMIN.uid],
      );
    }
    return gid;
  }

  before(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "approval-hub-p2-pg-"));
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
      `select department_id::text as id, system_key
         from public.organization_departments
        where is_active = true
        order by system_key nulls last`,
    );
    deptRecId = deptRows.find((d) => d.system_key === "RECRUITMENT")?.id ?? deptRows[0].id;
    deptAcctId = deptRows.find((d) => d.system_key === "ACCOUNTING")?.id ?? deptRows[0].id;

    for (const [u, code, dept] of [
      [ADMIN, "HRP8001", deptRecId],
      [CONFIG_ADMIN, "HRP8002", deptRecId],
      [BOD_A, "HRP8003", deptRecId],
      [FIN_A, "HRP8004", deptAcctId],
      [TL_A, "HRP8005", deptRecId],
      [STAFF_A, "HRP8006", deptRecId],
      [STAFF_B, "HRP8007", deptRecId],
      [STAFF_C, "HRP8008", deptRecId],
      [DELEGATE_D, "HRP8009", deptRecId],
      [OUTSIDER, "HRP8010", deptRecId],
      [PARTNER_U, "PART901", deptRecId],
    ]) {
      await seedUser(u, code, dept);
    }

    // Grant SYSTEM_ADMIN to ADMIN
    await client.query(
      `insert into public.authz_user_group_members (group_id, app_user_id, started_at, assigned_by_app_user_id)
       select g.group_id, $1::uuid, now() - interval '1 day', $1::uuid
         from public.authz_user_groups g
        where g.is_system_admin = true`,
      [ADMIN.uid],
    );

    await seedApprovalsRoleGroup("GRP_APPR_CONFIG", deptRecId, "APPROVAL_CONFIG_ADMIN", [CONFIG_ADMIN.uid]);
    await seedApprovalsRoleGroup("GRP_APPR_BOD", deptRecId, "APPROVAL_BOD_APPROVER", [BOD_A.uid]);
    await seedApprovalsRoleGroup("GRP_APPR_FIN", deptAcctId, "APPROVAL_FINANCE_REVIEWER", [FIN_A.uid]);

    // Partner account via vendors + partner_accounts
    await client.query(
      `insert into public.vendors (vendor_id, display_name, active, version)
       values ('vnd_ah_p2', 'Vendor AH P2', true, 1)`,
    );
    await client.query(
      `update public.partner_accounts
          set app_user_id = $1::uuid,
              username = 'partner.ah.p2',
              account_state = 'ACTIVE',
              activated_at = now(),
              must_change_password = false
        where vendor_id = 'vnd_ah_p2'`,
      [PARTNER_U.uid],
    );

    // Team + Team Leader assignment for TL_A -> STAFF_A
    teamAId = nextUuid();
    await client.query(
      `insert into public.teams (team_id, code, display_name, active)
       values ($1::uuid, 'APPR_TEAM_A', 'Approval Team A', true)`,
      [teamAId],
    );
    const staffRecId = nextUuid();
    const tlRecId = nextUuid();
    await client.query(
      `insert into public.recruiters (recruiter_id, display_name, active)
       values ($1::uuid, 'Rec Staff A', true), ($2::uuid, 'Rec TL A', true)`,
      [staffRecId, tlRecId],
    );
    await client.query(
      `insert into public.direct_entry_app_user_recruiter_links (app_user_id, recruiter_id, verified, is_current, valid_from)
       values ($1::uuid, $2::uuid, true, true, '2026-01-01'), ($3::uuid, $4::uuid, true, true, '2026-01-01')`,
      [STAFF_A.uid, staffRecId, TL_A.uid, tlRecId],
    );
    await client.query(
      `insert into public.recruiter_provider_memberships (recruiter_id, provider_type, valid_from, is_current)
       values ($1::uuid, 'hrp', '2026-01-01', true), ($2::uuid, 'hrp', '2026-01-01', true)`,
      [staffRecId, tlRecId],
    );
    await client.query(
      `insert into public.recruiter_team_memberships (recruiter_id, team_id, valid_from, is_current)
       values ($1::uuid, $2::uuid, '2026-01-01', true), ($3::uuid, $2::uuid, '2026-01-01', true)`,
      [staffRecId, teamAId, tlRecId],
    );
    await client.query(
      `insert into public.direct_entry_team_leader_assignments (team_id, leader_app_user_id, leader_recruiter_id, valid_from, is_current)
       values ($1::uuid, $2::uuid, $3::uuid, '2026-01-01', true)`,
      [teamAId, TL_A.uid, tlRecId],
    );

    const tplList = await svcRpc(client, "approval_list_templates_v1", "$1, $2::uuid, true", [ADMIN.sub, ADMIN.uid]);
    procurementTplId = tplList.templates.find((t) => t.code === "PROCUREMENT_EXPENSE")?.template_id;
    salaryAdvTplId = tplList.templates.find((t) => t.code === "STAFF_SALARY_ADVANCE")?.template_id;
    assert.ok(procurementTplId, "PROCUREMENT_EXPENSE seeded");
    assert.ok(salaryAdvTplId, "STAFF_SALARY_ADVANCE seeded");

    await client.query(
      `insert into public.attendance_branches (branch_id, branch_code, display_name, branch_kind, active, updated_by_user_id)
       values ('b2000000-0000-4000-8000-000000009999'::uuid, 'CN-P2-TEST', 'Chi nhanh P2 Test', 'BRANCH', true, $1::uuid)`,
      [ADMIN.uid],
    );
    await svcRpc(
      client,
      "branch_assign_leader_v1",
      "$1::uuid, $2::uuid, 'b2000000-0000-4000-8000-000000009999'::uuid, $3::uuid, 'MANAGER', '2026-01-01'::date, 'Seed', $4::uuid, $5",
      [ADMIN.sub, ADMIN.uid, TL_A.uid, nextUuid(), "a".repeat(64)],
    );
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

  it("1. enforces hygiene, FORCE RLS, ACL, and seeded published templates", async () => {
    const sqlBuf = await readFile(path.join(MIGRATION_DIR, APPROVAL_HUB_PHASE2_MIGRATION_NAME));
    assert.equal(sqlBuf.includes(13), false, "#352 must contain 0 CR bytes");
    assert.equal(sqlBuf.includes(64), false, "#352 must contain 0 @ bytes");

    const { rows: rlsRows } = await client.query(
      `select c.relname, c.relrowsecurity, c.relforcerowsecurity,
              (select count(*)::int from pg_policies pol where pol.schemaname = 'public' and pol.tablename = c.relname) as pol_cnt
         from pg_class c
         join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public'
          and c.relname in (
            'approval_templates', 'approval_workflow_versions', 'approval_delegations',
            'approval_requests', 'approval_iterations', 'approval_tasks',
            'approval_events', 'approval_attachments', 'approval_notifications'
          )`,
    );
    assert.equal(rlsRows.length, 9);
    for (const r of rlsRows) {
      assert.equal(r.relrowsecurity, true, `${r.relname} RLS enabled`);
      assert.equal(r.relforcerowsecurity, true, `${r.relname} FORCE RLS enabled`);
      assert.equal(r.pol_cnt, 0, `${r.relname} has 0 client policies`);
    }

    const activePhase2Rpcs = [
      ...APPROVAL_HUB_PHASE2_RPC_SIGNATURES.filter(
        (s) => !BRANCH_360_PHASE2_AND_3_RETIRED_RPC_SIGNATURES.includes(s),
      ),
      "public.approval_create_or_update_request_v1(text, uuid, uuid, integer, text, text, text, uuid, numeric, text, jsonb, text, uuid)",
    ];
    for (const sig of activePhase2Rpcs) {
      const { rows: [p] } = await client.query(
        `select pg_catalog.has_function_privilege('public', $1::regprocedure, 'EXECUTE') as pub_e,
                pg_catalog.has_function_privilege('anon', $1::regprocedure, 'EXECUTE') as anon_e,
                pg_catalog.has_function_privilege('authenticated', $1::regprocedure, 'EXECUTE') as auth_e,
                pg_catalog.has_function_privilege('service_role', $1::regprocedure, 'EXECUTE') as svc_e`,
        [sig],
      );
      assert.deepEqual(p, { pub_e: false, anon_e: false, auth_e: false, svc_e: true }, `ACL for ${sig}`);
    }

    for (const sig of APPROVAL_HUB_PHASE2_INTERNAL_SIGNATURES) {
      const { rows: [p] } = await client.query(
        `select pg_catalog.has_function_privilege('public', $1::regprocedure, 'EXECUTE') as pub_e,
                pg_catalog.has_function_privilege('service_role', $1::regprocedure, 'EXECUTE') as svc_e`,
        [sig],
      );
      assert.deepEqual(p, { pub_e: false, svc_e: false }, `0 grants for internal ${sig}`);
    }

    const tpls = await svcRpc(client, "approval_list_templates_v1", "$1, $2::uuid, true", [STAFF_A.sub, STAFF_A.uid]);
    const pe = tpls.templates.find((t) => t.code === "PROCUREMENT_EXPENSE");
    const ssa = tpls.templates.find((t) => t.code === "STAFF_SALARY_ADVANCE");
    assert.equal(pe.active, true);
    assert.equal(pe.published_version.nodes_json.length, 6);
    assert.equal(ssa.active, false);
    assert.equal(ssa.published_version.nodes_json.length, 4);

    await assert.rejects(
      svcRpc(client, "approval_get_actor_access_v1", "$1, $2::uuid", [PARTNER_U.sub, PARTNER_U.uid]),
      (err) => err?.code === "42501" && /APPROVAL_FORBIDDEN/.test(err.message),
    );
  });

  it("2. enforces config admin RBAC, BoD publish guardrail, JSON Logic whitelist, and dry-run", async () => {
    const cfgAccess = await svcRpc(client, "approval_get_actor_access_v1", "$1, $2::uuid", [CONFIG_ADMIN.sub, CONFIG_ADMIN.uid]);
    assert.equal(cfgAccess.is_config_admin, true);
    assert.equal(cfgAccess.can_config_workflows, true);

    await assert.rejects(
      svcRpc(client, "approval_admin_list_versions_v1", "$1, $2::uuid, $3::uuid", [STAFF_A.sub, STAFF_A.uid, procurementTplId]),
      (err) => err?.code === "42501" && /APPROVAL_FORBIDDEN/.test(err.message),
    );

    // Invalid JSON Logic operator must fail immediately
    await assert.rejects(
      svcRpc(
        client,
        "approval_admin_upsert_draft_version_v1",
        "$1, $2::uuid, $3::uuid, null::uuid, $4, $5::jsonb",
        [
          CONFIG_ADMIN.sub,
          CONFIG_ADMIN.uid,
          procurementTplId,
          "Bad logic",
          JSON.stringify([
            {
              node_key: "bod_ok",
              title: "BoD",
              node_type: "APPROVAL",
              requires_bod_role: true,
              consensus_mode: "PARALLEL_ANY",
              run_if_json: { eval_js: ["1+1"] },
              assignee_spec: { source: "MODULE_ROLE", role_code: "APPROVAL_BOD_APPROVER" },
            },
          ]),
        ],
      ),
      (err) => err?.code === "22023" && /APPROVAL_INVALID_WORKFLOW/.test(err.message),
    );

    // Spending draft missing requires_bod_role=true before ACTION_DISBURSE saves as draft, fails publish
    const badDraft = await svcRpc(
      client,
      "approval_admin_upsert_draft_version_v1",
      "$1, $2::uuid, $3::uuid, null::uuid, $4, $5::jsonb",
      [
        CONFIG_ADMIN.sub,
        CONFIG_ADMIN.uid,
        procurementTplId,
        "No BoD draft",
        JSON.stringify([
          {
            node_key: "tl_only",
            title: "TL",
            node_type: "APPROVAL",
            requires_bod_role: false,
            consensus_mode: "PARALLEL_ANY",
            assignee_spec: { source: "DIRECT_TEAM_LEADER", fallback_policy: "ADMIN_FALLBACK" },
          },
          {
            node_key: "disb",
            title: "Disburse",
            node_type: "ACTION_DISBURSE",
            requires_bod_role: false,
            consensus_mode: "PARALLEL_ANY",
            assignee_spec: { source: "MODULE_ROLE", role_code: "APPROVAL_FINANCE_REVIEWER" },
          },
        ]),
      ],
    );
    await assert.rejects(
      svcRpc(client, "approval_admin_publish_version_v1", "$1, $2::uuid, $3::uuid", [
        CONFIG_ADMIN.sub,
        CONFIG_ADMIN.uid,
        badDraft.version.version_id,
      ]),
      (err) => err?.code === "22023" && /APPROVAL_SPENDING_REQUIRES_BOD/.test(err.message),
    );

    // Dry-run v1 of PROCUREMENT_EXPENSE with early_close_on_disburse=true skips Node 5-6
    const versions = await svcRpc(client, "approval_admin_list_versions_v1", "$1, $2::uuid, $3::uuid", [
      CONFIG_ADMIN.sub,
      CONFIG_ADMIN.uid,
      procurementTplId,
    ]);
    const pubV1 = versions.versions.find((v) => v.version_number === 1);
    const dry = await svcRpc(client, "approval_admin_dry_run_version_v1", "$1, $2::uuid, $3::uuid, $4::jsonb", [
      CONFIG_ADMIN.sub,
      CONFIG_ADMIN.uid,
      pubV1.version_id,
      JSON.stringify({ requester_app_user_id: STAFF_A.uid, amount_vnd: 5000000, early_close_on_disburse: true }),
    ]);
    assert.equal(dry.steps.length, 6);
    assert.equal(dry.steps[1].assignees[0].app_user_id, TL_A.uid);
    assert.equal(dry.steps[2].assignees[0].app_user_id, BOD_A.uid);
    assert.equal(dry.steps[4].will_run, false);
    assert.equal(dry.steps[4].skip_reason, "EARLY_CLOSE_ON_DISBURSE");
    assert.equal(dry.steps[5].will_run, false);
  });

  it("3. runs PROCUREMENT_EXPENSE e2e with AI_PRECHECK non-blocking, frozen snapshot across v2 publish, and early close", async () => {
    await client.query(
      `update public.approval_workflow_versions set status = 'ARCHIVED'
        where template_id = $1::uuid and status = 'PUBLISHED'`,
      [procurementTplId],
    );
    await client.query(
      `update public.approval_workflow_versions set status = 'PUBLISHED'
        where template_id = $1::uuid and version_number = 1`,
      [procurementTplId],
    );

    const created = await svcRpc(
      client,
      "approval_create_or_update_request_v1",
      "$1, $2::uuid, null::uuid, null::integer, $3, $4, $5, $6::uuid, $7, null, $8::jsonb, $9, 'b2000000-0000-4000-8000-000000009999'::uuid",
      [
        STAFF_A.sub,
        STAFF_A.uid,
        "PROCUREMENT_EXPENSE",
        "Mua man hinh test",
        "Mua 2 man hinh",
        deptRecId,
        4000000,
        JSON.stringify({ vendor_or_payee: "Phong Vu" }),
        "idem-pe-early-1",
      ],
    );
    const reqId = created.request.request_id;
    assert.match(created.request.request_code, /^DX-\d{4}-\d{6}$/);
    const v1VersionId = created.request.workflow_version_id;

    // Submit -> opens AI_PRECHECK + TL_A simultaneously without blocking on AI
    const subRes = await svcRpc(client, "approval_submit_request_v1", "$1, $2::uuid, $3::uuid, $4, $5", [
      STAFF_A.sub,
      STAFF_A.uid,
      reqId,
      created.request.version,
      "sub-idem-1",
    ]);
    assert.equal(subRes.request.status, "IN_PROGRESS");
    assert.equal(subRes.request.current_node_key, "tl_review");
    assert.deepEqual(subRes.new_task_assignee_ids, [TL_A.uid]);

    // Publish v2 of PROCUREMENT_EXPENSE while request is IN_PROGRESS -> frozen snapshot unchanged
    const v2Draft = await svcRpc(
      client,
      "approval_admin_upsert_draft_version_v1",
      "$1, $2::uuid, $3::uuid, null::uuid, $4, $5::jsonb",
      [
        CONFIG_ADMIN.sub,
        CONFIG_ADMIN.uid,
        procurementTplId,
        "v2 custom",
        JSON.stringify([
          {
            node_key: "bod_v2",
            title: "BoD v2",
            node_type: "APPROVAL",
            requires_bod_role: true,
            consensus_mode: "PARALLEL_ANY",
            assignee_spec: { source: "MODULE_ROLE", role_code: "APPROVAL_BOD_APPROVER", fallback_policy: "ADMIN_FALLBACK" },
          },
        ]),
      ],
    );
    await svcRpc(client, "approval_admin_publish_version_v1", "$1, $2::uuid, $3::uuid", [
      CONFIG_ADMIN.sub,
      CONFIG_ADMIN.uid,
      v2Draft.version.version_id,
    ]);

    const detailMid = await svcRpc(client, "approval_get_request_detail_v1", "$1, $2::uuid, $3::uuid", [
      TL_A.sub,
      TL_A.uid,
      reqId,
    ]);
    assert.equal(detailMid.request.workflow_version_id, v1VersionId);
    assert.equal(detailMid.request.blueprint_snapshot.nodes.length, 6);
    assert.ok(detailMid.tasks.some((t) => t.node_type === "AI_PRECHECK" && t.status === "PENDING"));
    const tlTask = detailMid.my_pending_task;
    assert.ok(tlTask?.task_id);

    // TL approves -> BoD task opens
    const d1 = await svcRpc(
      client,
      "approval_decide_task_v1",
      "$1, $2::uuid, $3::uuid, $4::uuid, $5, $6, $7, $8, $9::jsonb",
      [TL_A.sub, TL_A.uid, reqId, tlTask.task_id, detailMid.request.version, "APPROVE", "Dong y", "d1-idem", "{}"],
    );
    assert.equal(d1.request.current_node_key, "bod_approval");
    assert.deepEqual(d1.new_task_assignee_ids, [BOD_A.uid]);

    const bodDetail = await svcRpc(client, "approval_get_request_detail_v1", "$1, $2::uuid, $3::uuid", [
      BOD_A.sub,
      BOD_A.uid,
      reqId,
    ]);
    const d2 = await svcRpc(
      client,
      "approval_decide_task_v1",
      "$1, $2::uuid, $3::uuid, $4::uuid, $5, $6, $7, $8, $9::jsonb",
      [BOD_A.sub, BOD_A.uid, reqId, bodDetail.my_pending_task.task_id, d1.request.version, "APPROVE", "OK BoD", "d2-idem", "{}"],
    );
    assert.equal(d2.request.current_node_key, "finance_disburse");
    assert.deepEqual(d2.new_task_assignee_ids, [FIN_A.uid]);

    // Finance disburses with early_close_on_disburse=true -> skips Node 5 & 6 -> COMPLETED
    const finDetail = await svcRpc(client, "approval_get_request_detail_v1", "$1, $2::uuid, $3::uuid", [
      FIN_A.sub,
      FIN_A.uid,
      reqId,
    ]);
    const d3 = await svcRpc(
      client,
      "approval_decide_task_v1",
      "$1, $2::uuid, $3::uuid, $4::uuid, $5, $6, $7, $8, $9::jsonb",
      [
        FIN_A.sub,
        FIN_A.uid,
        reqId,
        finDetail.my_pending_task.task_id,
        d2.request.version,
        "DISBURSE",
        "Da chi truc tiep",
        "d3-idem",
        JSON.stringify({ disbursed_amount_vnd: 4000000, early_close_on_disburse: true }),
      ],
    );
    assert.equal(d3.request.status, "COMPLETED");
    assert.equal(d3.request.early_close_on_disburse, true);
    assert.equal(d3.request.settlement_mode, "DIRECT_FINAL");

    const finalDetail = await svcRpc(client, "approval_get_request_detail_v1", "$1, $2::uuid, $3::uuid", [
      STAFF_A.sub,
      STAFF_A.uid,
      reqId,
    ]);
    const n5 = finalDetail.tasks.find((t) => t.node_key === "submit_settlement_evidence");
    const n6 = finalDetail.tasks.find((t) => t.node_key === "finance_settlement_review");
    assert.equal(n5.status, "SKIPPED");
    assert.equal(n5.skip_reason, "EARLY_CLOSE_ON_DISBURSE");
    assert.equal(n6.status, "SKIPPED");
    assert.equal(n6.skip_reason, "EARLY_CLOSE_ON_DISBURSE");

    // Restore PROCUREMENT_EXPENSE v1 as published for remaining tests
    const restoreDraft = await svcRpc(
      client,
      "approval_admin_upsert_draft_version_v1",
      "$1, $2::uuid, $3::uuid, null::uuid, $4, $5::jsonb",
      [CONFIG_ADMIN.sub, CONFIG_ADMIN.uid, procurementTplId, "Restore v1", JSON.stringify(pubClone(detailMid.request.blueprint_snapshot))],
    );
    await svcRpc(client, "approval_admin_publish_version_v1", "$1, $2::uuid, $3::uuid", [
      CONFIG_ADMIN.sub,
      CONFIG_ADMIN.uid,
      restoreDraft.version.version_id,
    ]);
  });

  it("4. supports CHANGES_REQUESTED Iteration #2 (RESUME_AT_NODE vs RESTART_FROM_FIRST), WITHDRAW, and append-only triggers", async () => {
    await client.query(`update public.approval_templates set active = true where code = 'STAFF_SALARY_ADVANCE'`);
    const cr = await svcRpc(
      client,
      "approval_create_or_update_request_v1",
      "$1, $2::uuid, null::uuid, null::integer, $3, $4, $5, $6::uuid, $7, null, '{}'::jsonb, null",
      [STAFF_A.sub, STAFF_A.uid, "STAFF_SALARY_ADVANCE", "Tam ung thang 12", "Can tam ung", deptRecId, 3000000],
    );
    const s1 = await svcRpc(client, "approval_submit_request_v1", "$1, $2::uuid, $3::uuid, $4, null", [
      STAFF_A.sub,
      STAFF_A.uid,
      cr.request.request_id,
      cr.request.version,
    ]);
    const tlDet = await svcRpc(client, "approval_get_request_detail_v1", "$1, $2::uuid, $3::uuid", [
      TL_A.sub,
      TL_A.uid,
      cr.request.request_id,
    ]);
    // TL approves -> opens finance_check
    const dTl = await svcRpc(
      client,
      "approval_decide_task_v1",
      "$1, $2::uuid, $3::uuid, $4::uuid, $5, $6, $7, null, '{}'::jsonb",
      [TL_A.sub, TL_A.uid, cr.request.request_id, tlDet.my_pending_task.task_id, s1.request.version, "APPROVE", "OK"],
    );
    // Finance requests changes without note -> fails
    const finDet = await svcRpc(client, "approval_get_request_detail_v1", "$1, $2::uuid, $3::uuid", [
      FIN_A.sub,
      FIN_A.uid,
      cr.request.request_id,
    ]);
    await assert.rejects(
      svcRpc(
        client,
        "approval_decide_task_v1",
        "$1, $2::uuid, $3::uuid, $4::uuid, $5, $6, $7, null, '{}'::jsonb",
        [FIN_A.sub, FIN_A.uid, cr.request.request_id, finDet.my_pending_task.task_id, dTl.request.version, "REQUEST_CHANGES", "   "],
      ),
      (err) => err?.code === "22023" && /APPROVAL_COMMENT_REQUIRED/.test(err.message),
    );
    const chg = await svcRpc(
      client,
      "approval_decide_task_v1",
      "$1, $2::uuid, $3::uuid, $4::uuid, $5, $6, $7, null, '{}'::jsonb",
      [FIN_A.sub, FIN_A.uid, cr.request.request_id, finDet.my_pending_task.task_id, dTl.request.version, "REQUEST_CHANGES", "Bo sung giay xac nhan"],
    );
    assert.equal(chg.request.status, "CHANGES_REQUESTED");

    // Staff edits & resubmits -> Iteration #2 RESUME_AT_NODE jumps straight back to finance_check
    const upd = await svcRpc(
      client,
      "approval_create_or_update_request_v1",
      "$1, $2::uuid, $3::uuid, $4, null, $5, null, null, $6, null, null, null",
      [STAFF_A.sub, STAFF_A.uid, cr.request.request_id, chg.request.version, "Tam ung T12 (bo sung)", 2500000],
    );
    const s2 = await svcRpc(client, "approval_submit_request_v1", "$1, $2::uuid, $3::uuid, $4, null", [
      STAFF_A.sub,
      STAFF_A.uid,
      cr.request.request_id,
      upd.request.version,
    ]);
    assert.equal(s2.request.current_iteration, 2);
    assert.equal(s2.request.current_node_key, "finance_check");

    // Withdraw works in IN_PROGRESS
    const wd = await svcRpc(client, "approval_withdraw_request_v1", "$1, $2::uuid, $3::uuid, $4, $5", [
      STAFF_A.sub,
      STAFF_A.uid,
      cr.request.request_id,
      s2.request.version,
      "Khong can nua",
    ]);
    assert.equal(wd.request.status, "WITHDRAWN");

    // Append-only triggers block UPDATE/DELETE on approval_iterations & approval_events
    await assert.rejects(
      client.query(`update public.approval_iterations set entry_node_key = 'hack' where request_id = $1::uuid`, [cr.request.request_id]),
      (err) => err?.code === "55000",
    );
    await assert.rejects(
      client.query(`delete from public.approval_events where request_id = $1::uuid`, [cr.request.request_id]),
      (err) => err?.code === "55000",
    );

    // RESTART_FROM_FIRST custom template check
    const customId = nextUuid();
    await client.query(
      `insert into public.approval_templates (template_id, code, name, category, requires_bod_approval)
       values ($1::uuid, 'CUSTOM_RESTART_FLOW', 'Custom Restart Flow', 'GENERAL', false)`,
      [customId],
    );
    const vCustom = await svcRpc(
      client,
      "approval_admin_upsert_draft_version_v1",
      "$1, $2::uuid, $3::uuid, null::uuid, $4, $5::jsonb",
      [
        CONFIG_ADMIN.sub,
        CONFIG_ADMIN.uid,
        customId,
        "Restart v1",
        JSON.stringify({
          settings: { resubmit_mode: "RESTART_FROM_FIRST" },
          nodes: [
            { node_key: "step_one", title: "Step 1", node_type: "APPROVAL", consensus_mode: "PARALLEL_ANY", assignee_spec: { source: "SPECIFIC_USERS", user_ids: [STAFF_B.uid] } },
            { node_key: "step_two", title: "Step 2", node_type: "APPROVAL", consensus_mode: "PARALLEL_ANY", assignee_spec: { source: "SPECIFIC_USERS", user_ids: [STAFF_C.uid] } },
          ],
        }),
      ],
    );
    await svcRpc(client, "approval_admin_publish_version_v1", "$1, $2::uuid, $3::uuid", [
      CONFIG_ADMIN.sub,
      CONFIG_ADMIN.uid,
      vCustom.version.version_id,
    ]);
    const rc = await svcRpc(
      client,
      "approval_create_or_update_request_v1",
      "$1, $2::uuid, null::uuid, null::integer, $3, $4, null, null, 0, null, '{}'::jsonb, null",
      [STAFF_A.sub, STAFF_A.uid, "CUSTOM_RESTART_FLOW", "Restart check"],
    );
    const rs1 = await svcRpc(client, "approval_submit_request_v1", "$1, $2::uuid, $3::uuid, $4, null", [
      STAFF_A.sub,
      STAFF_A.uid,
      rc.request.request_id,
      rc.request.version,
    ]);
    const rd1 = await svcRpc(client, "approval_get_request_detail_v1", "$1, $2::uuid, $3::uuid", [STAFF_B.sub, STAFF_B.uid, rc.request.request_id]);
    const a1 = await svcRpc(client, "approval_decide_task_v1", "$1, $2::uuid, $3::uuid, $4::uuid, $5, 'APPROVE', null, null, '{}'::jsonb", [
      STAFF_B.sub, STAFF_B.uid, rc.request.request_id, rd1.my_pending_task.task_id, rs1.request.version,
    ]);
    const rd2 = await svcRpc(client, "approval_get_request_detail_v1", "$1, $2::uuid, $3::uuid", [STAFF_C.sub, STAFF_C.uid, rc.request.request_id]);
    const chg2 = await svcRpc(client, "approval_decide_task_v1", "$1, $2::uuid, $3::uuid, $4::uuid, $5, 'REQUEST_CHANGES', 'Redo from top', null, '{}'::jsonb", [
      STAFF_C.sub, STAFF_C.uid, rc.request.request_id, rd2.my_pending_task.task_id, a1.request.version,
    ]);
    const rs2 = await svcRpc(client, "approval_submit_request_v1", "$1, $2::uuid, $3::uuid, $4, null", [
      STAFF_A.sub,
      STAFF_A.uid,
      rc.request.request_id,
      chg2.request.version,
    ]);
    assert.equal(rs2.request.current_iteration, 2);
    assert.equal(rs2.request.current_node_key, "step_one", "RESTART_FROM_FIRST returns to node 1");
  });

  it("5. spawns child supplement request to BoD when settled_amount_vnd > amount_vnd", async () => {
    const cr = await svcRpc(
      client,
      "approval_create_or_update_request_v1",
      "$1, $2::uuid, null::uuid, null::integer, $3, $4, null, $5::uuid, $6, null, '{}'::jsonb, null, 'b2000000-0000-4000-8000-000000009999'::uuid",
      [STAFF_A.sub, STAFF_A.uid, "PROCUREMENT_EXPENSE", "Su kien tuyen dung", deptRecId, 1000000],
    );
    let cur = (await svcRpc(client, "approval_submit_request_v1", "$1, $2::uuid, $3::uuid, $4, null", [
      STAFF_A.sub, STAFF_A.uid, cr.request.request_id, cr.request.version,
    ])).request;

    for (const [actor, action, payload] of [
      [TL_A, "APPROVE", {}],
      [BOD_A, "APPROVE", {}],
      [FIN_A, "DISBURSE", { disbursed_amount_vnd: 1000000, early_close_on_disburse: false }],
    ]) {
      const det = await svcRpc(client, "approval_get_request_detail_v1", "$1, $2::uuid, $3::uuid", [actor.sub, actor.uid, cur.request_id]);
      cur = (await svcRpc(
        client,
        "approval_decide_task_v1",
        "$1, $2::uuid, $3::uuid, $4::uuid, $5, $6, 'OK', null, $7::jsonb",
        [actor.sub, actor.uid, cur.request_id, det.my_pending_task.task_id, cur.version, action, JSON.stringify(payload)],
      )).request;
    }
    assert.equal(cur.current_node_key, "submit_settlement_evidence");

    // Requester submits over-budget invoice: 1,350,000 > 1,000,000 -> spawns 350,000 supplement to BoD
    const reqDet = await svcRpc(client, "approval_get_request_detail_v1", "$1, $2::uuid, $3::uuid", [STAFF_A.sub, STAFF_A.uid, cur.request_id]);
    const evRes = await svcRpc(
      client,
      "approval_decide_task_v1",
      "$1, $2::uuid, $3::uuid, $4::uuid, $5, 'SUBMIT_EVIDENCE', 'Hoa don thuc te 1.35M', null, $6::jsonb",
      [STAFF_A.sub, STAFF_A.uid, cur.request_id, reqDet.my_pending_task.task_id, cur.version, JSON.stringify({ settled_amount_vnd: 1350000 })],
    );
    assert.ok(evRes.child_supplement_request_id, "child supplement request created");
    assert.ok(evRes.new_task_assignee_ids.includes(BOD_A.uid), "BoD notified on supplement");

    const childDet = await svcRpc(client, "approval_get_request_detail_v1", "$1, $2::uuid, $3::uuid", [
      BOD_A.sub,
      BOD_A.uid,
      evRes.child_supplement_request_id,
    ]);
    assert.equal(childDet.request.parent_request_id, cur.request_id);
    assert.equal(childDet.request.amount_vnd, "350000");
    assert.equal(childDet.request.settlement_mode, "DIRECT_FINAL");
    assert.equal(childDet.request.status, "IN_PROGRESS");
    assert.ok(childDet.my_pending_task?.task_id, "BoD has PENDING task on supplement");
  });

  it("6. enforces PARALLEL_ANY 2-connection race + OCC PT409, PARALLEL_ALL, MAJORITY, and SEQUENTIAL", async () => {
    const modeTplId = nextUuid();
    await client.query(
      `insert into public.approval_templates (template_id, code, name, category, requires_bod_approval)
       values ($1::uuid, 'CONSENSUS_TEST', 'Consensus Test', 'GENERAL', false)`,
      [modeTplId],
    );
    const vMode = await svcRpc(
      client,
      "approval_admin_upsert_draft_version_v1",
      "$1, $2::uuid, $3::uuid, null::uuid, $4, $5::jsonb",
      [
        CONFIG_ADMIN.sub,
        CONFIG_ADMIN.uid,
        modeTplId,
        "Consensus v1",
        JSON.stringify([
          { node_key: "p_any", title: "Parallel Any", node_type: "APPROVAL", consensus_mode: "PARALLEL_ANY", assignee_spec: { source: "SPECIFIC_USERS", user_ids: [STAFF_B.uid, STAFF_C.uid] } },
          { node_key: "p_all", title: "Parallel All", node_type: "APPROVAL", consensus_mode: "PARALLEL_ALL", assignee_spec: { source: "SPECIFIC_USERS", user_ids: [STAFF_B.uid, STAFF_C.uid] } },
          { node_key: "p_maj", title: "Majority", node_type: "APPROVAL", consensus_mode: "MAJORITY", assignee_spec: { source: "SPECIFIC_USERS", user_ids: [STAFF_B.uid, STAFF_C.uid, DELEGATE_D.uid] } },
          { node_key: "p_seq", title: "Sequential", node_type: "APPROVAL", consensus_mode: "SEQUENTIAL", assignee_spec: { source: "SPECIFIC_USERS", user_ids: [STAFF_B.uid, STAFF_C.uid] } },
        ]),
      ],
    );
    await svcRpc(client, "approval_admin_publish_version_v1", "$1, $2::uuid, $3::uuid", [
      CONFIG_ADMIN.sub,
      CONFIG_ADMIN.uid,
      vMode.version.version_id,
    ]);

    const cr = await svcRpc(
      client,
      "approval_create_or_update_request_v1",
      "$1, $2::uuid, null::uuid, null::integer, 'CONSENSUS_TEST', 'Race test', null, null, 0, null, '{}'::jsonb, null",
      [STAFF_A.sub, STAFF_A.uid],
    );
    const sub = await svcRpc(client, "approval_submit_request_v1", "$1, $2::uuid, $3::uuid, $4, null", [
      STAFF_A.sub,
      STAFF_A.uid,
      cr.request.request_id,
      cr.request.version,
    ]);
    const dB = await svcRpc(client, "approval_get_request_detail_v1", "$1, $2::uuid, $3::uuid", [STAFF_B.sub, STAFF_B.uid, cr.request.request_id]);
    const dC = await svcRpc(client, "approval_get_request_detail_v1", "$1, $2::uuid, $3::uuid", [STAFF_C.sub, STAFF_C.uid, cr.request.request_id]);

    // Real 2-connection race on PARALLEL_ANY
    const c1 = await connect(port, TEST_DB);
    const c2 = await connect(port, TEST_DB);
    try {
      const outcomes = await Promise.allSettled([
        svcRpc(c1, "approval_decide_task_v1", "$1, $2::uuid, $3::uuid, $4::uuid, $5, 'APPROVE', null, null, '{}'::jsonb", [
          STAFF_B.sub, STAFF_B.uid, cr.request.request_id, dB.my_pending_task.task_id, sub.request.version,
        ]),
        svcRpc(c2, "approval_decide_task_v1", "$1, $2::uuid, $3::uuid, $4::uuid, $5, 'APPROVE', null, null, '{}'::jsonb", [
          STAFF_C.sub, STAFF_C.uid, cr.request.request_id, dC.my_pending_task.task_id, sub.request.version,
        ]),
      ]);
      const fulfilled = outcomes.filter((o) => o.status === "fulfilled");
      const rejected = outcomes.filter((o) => o.status === "rejected");
      assert.equal(fulfilled.length, 1, "exactly 1 winner in PARALLEL_ANY race");
      assert.equal(rejected.length, 1, "loser fails with OCC PT409");
      assert.equal(rejected[0].reason?.code, "PT409");
    } finally {
      await c1.end().catch(() => {});
      await c2.end().catch(() => {});
    }

    let det = await svcRpc(client, "approval_get_request_detail_v1", "$1, $2::uuid, $3::uuid", [STAFF_A.sub, STAFF_A.uid, cr.request.request_id]);
    assert.equal(det.request.current_node_key, "p_all");
    const anyTasks = det.tasks.filter((t) => t.node_key === "p_any");
    assert.equal(anyTasks.filter((t) => t.status === "APPROVED").length, 1);
    assert.equal(anyTasks.filter((t) => t.status === "SKIPPED" && t.skip_reason === "SIBLING_PARALLEL_ANY").length, 1);

    // PARALLEL_ALL: 1st approve stays on p_all; 2nd advances to p_maj
    const pAllB = det.tasks.find((t) => t.node_key === "p_all" && t.assignee_app_user_id === STAFF_B.uid);
    const pAllC = det.tasks.find((t) => t.node_key === "p_all" && t.assignee_app_user_id === STAFF_C.uid);
    const a1 = await svcRpc(client, "approval_decide_task_v1", "$1, $2::uuid, $3::uuid, $4::uuid, $5, 'APPROVE', null, null, '{}'::jsonb", [
      STAFF_B.sub, STAFF_B.uid, cr.request.request_id, pAllB.task_id, det.request.version,
    ]);
    assert.equal(a1.request.current_node_key, "p_all", "PARALLEL_ALL waits for 2nd approver");
    const a2 = await svcRpc(client, "approval_decide_task_v1", "$1, $2::uuid, $3::uuid, $4::uuid, $5, 'APPROVE', null, null, '{}'::jsonb", [
      STAFF_C.sub, STAFF_C.uid, cr.request.request_id, pAllC.task_id, a1.request.version,
    ]);
    assert.equal(a2.request.current_node_key, "p_maj");

    // MAJORITY (2 of 3): 2nd approval advances to p_seq and skips 3rd
    det = await svcRpc(client, "approval_get_request_detail_v1", "$1, $2::uuid, $3::uuid", [STAFF_A.sub, STAFF_A.uid, cr.request.request_id]);
    const mB = det.tasks.find((t) => t.node_key === "p_maj" && t.assignee_app_user_id === STAFF_B.uid);
    const mC = det.tasks.find((t) => t.node_key === "p_maj" && t.assignee_app_user_id === STAFF_C.uid);
    const rMaj1 = await svcRpc(client, "approval_decide_task_v1", "$1, $2::uuid, $3::uuid, $4::uuid, $5, 'APPROVE', null, null, '{}'::jsonb", [
      STAFF_B.sub, STAFF_B.uid, cr.request.request_id, mB.task_id, det.request.version,
    ]);
    assert.equal(rMaj1.request.current_node_key, "p_maj");
    const rMaj2 = await svcRpc(client, "approval_decide_task_v1", "$1, $2::uuid, $3::uuid, $4::uuid, $5, 'APPROVE', null, null, '{}'::jsonb", [
      STAFF_C.sub, STAFF_C.uid, cr.request.request_id, mC.task_id, rMaj1.request.version,
    ]);
    assert.equal(rMaj2.request.current_node_key, "p_seq");

    // SEQUENTIAL: STAFF_B PENDING, STAFF_C QUEUED -> STAFF_B approves -> STAFF_C becomes PENDING -> completes
    det = await svcRpc(client, "approval_get_request_detail_v1", "$1, $2::uuid, $3::uuid", [STAFF_A.sub, STAFF_A.uid, cr.request.request_id]);
    const seqB = det.tasks.find((t) => t.node_key === "p_seq" && t.assignee_app_user_id === STAFF_B.uid);
    const seqC = det.tasks.find((t) => t.node_key === "p_seq" && t.assignee_app_user_id === STAFF_C.uid);
    assert.equal(seqB.status, "PENDING");
    assert.equal(seqC.status, "QUEUED");

    await assert.rejects(
      svcRpc(client, "approval_decide_task_v1", "$1, $2::uuid, $3::uuid, $4::uuid, $5, 'APPROVE', null, null, '{}'::jsonb", [
        STAFF_C.sub, STAFF_C.uid, cr.request.request_id, seqC.task_id, det.request.version,
      ]),
      (err) => err?.code === "PT409",
    );
    const sBRes = await svcRpc(client, "approval_decide_task_v1", "$1, $2::uuid, $3::uuid, $4::uuid, $5, 'APPROVE', null, null, '{}'::jsonb", [
      STAFF_B.sub, STAFF_B.uid, cr.request.request_id, seqB.task_id, det.request.version,
    ]);
    assert.equal(sBRes.request.status, "IN_PROGRESS");
    const sCRes = await svcRpc(client, "approval_decide_task_v1", "$1, $2::uuid, $3::uuid, $4::uuid, $5, 'APPROVE', null, null, '{}'::jsonb", [
      STAFF_C.sub, STAFF_C.uid, cr.request.request_id, seqC.task_id, sBRes.request.version,
    ]);
    assert.equal(sCRes.request.status, "COMPLETED");
  });

  it("7. enforces self-approval ban, delegation resolution + cycle guard (A->B->A), and APPROVAL_NODE_UNRESOLVED", async () => {
    // Self-approval only template without fallback fails on submit (APPROVAL_NODE_UNRESOLVED)
    const selfTpl = nextUuid();
    await client.query(
      `insert into public.approval_templates (template_id, code, name, category, requires_bod_approval)
       values ($1::uuid, 'SELF_BAN_TEST', 'Self Ban Test', 'GENERAL', false)`,
      [selfTpl],
    );
    const vSelf = await svcRpc(
      client,
      "approval_admin_upsert_draft_version_v1",
      "$1, $2::uuid, $3::uuid, null::uuid, 'v1', $4::jsonb",
      [
        CONFIG_ADMIN.sub,
        CONFIG_ADMIN.uid,
        selfTpl,
        JSON.stringify([
          { node_key: "only_staff_a", title: "Only A", node_type: "APPROVAL", consensus_mode: "PARALLEL_ANY", assignee_spec: { source: "SPECIFIC_USERS", user_ids: [STAFF_A.uid], fallback_policy: "NONE" } },
        ]),
      ],
    );
    await svcRpc(client, "approval_admin_publish_version_v1", "$1, $2::uuid, $3::uuid", [
      CONFIG_ADMIN.sub,
      CONFIG_ADMIN.uid,
      vSelf.version.version_id,
    ]);
    const unresReq = await svcRpc(
      client,
      "approval_create_or_update_request_v1",
      "$1, $2::uuid, null::uuid, null::integer, 'SELF_BAN_TEST', 'Unresolved', null, null, 0, null, '{}'::jsonb, null",
      [STAFF_A.sub, STAFF_A.uid],
    );
    await assert.rejects(
      svcRpc(client, "approval_submit_request_v1", "$1, $2::uuid, $3::uuid, $4, null", [
        STAFF_A.sub, STAFF_A.uid, unresReq.request.request_id, unresReq.request.version,
      ]),
      (err) => err?.code === "22023" && /APPROVAL_NODE_UNRESOLVED/.test(err.message),
    );

    // Delegation TL_A -> DELEGATE_D, then cycle guard DELEGATE_D -> TL_A blocked
    await svcRpc(
      client,
      "approval_upsert_delegation_v1",
      "$1, $2::uuid, $3::uuid, null, current_date - 1, current_date + 7, 'Nghi phep', 'UPSERT'",
      [TL_A.sub, TL_A.uid, DELEGATE_D.uid],
    );
    await assert.rejects(
      svcRpc(
        client,
        "approval_upsert_delegation_v1",
        "$1, $2::uuid, $3::uuid, null, current_date - 1, current_date + 7, 'Cycle', 'UPSERT'",
        [DELEGATE_D.sub, DELEGATE_D.uid, TL_A.uid],
      ),
      (err) => err?.code === "22023" && /APPROVAL_DELEGATION_CYCLE/.test(err.message),
    );

    // Submitting STAFF_SALARY_ADVANCE now routes TL_A task to DELEGATE_D with original_assignee_app_user_id = TL_A
    const delReq = await svcRpc(
      client,
      "approval_create_or_update_request_v1",
      "$1, $2::uuid, null::uuid, null::integer, 'STAFF_SALARY_ADVANCE', 'Delegated adv', null, null, 1500000, null, '{}'::jsonb, null",
      [STAFF_A.sub, STAFF_A.uid],
    );
    const delSub = await svcRpc(client, "approval_submit_request_v1", "$1, $2::uuid, $3::uuid, $4, null", [
      STAFF_A.sub, STAFF_A.uid, delReq.request.request_id, delReq.request.version,
    ]);
    assert.deepEqual(delSub.new_task_assignee_ids, [DELEGATE_D.uid]);

    const delDet = await svcRpc(client, "approval_get_request_detail_v1", "$1, $2::uuid, $3::uuid", [
      DELEGATE_D.sub, DELEGATE_D.uid, delReq.request.request_id,
    ]);
    const routedTask = delDet.tasks.find((t) => t.node_key === "tl_approval");
    assert.equal(routedTask.assignee_app_user_id, DELEGATE_D.uid);
    assert.equal(routedTask.original_assignee_app_user_id, TL_A.uid);
    assert.ok(routedTask.delegation_id);

    // Revoke delegation so subsequent tests aren't affected
    await svcRpc(
      client,
      "approval_upsert_delegation_v1",
      "$1, $2::uuid, $3::uuid, null, current_date, current_date, null, 'REVOKE'",
      [TL_A.sub, TL_A.uid, DELEGATE_D.uid],
    );
  });

  it("8. handles attachments, comments, notifications, push targets, and /approvals inbox/counts without leakage", async () => {
    const cr = await svcRpc(
      client,
      "approval_create_or_update_request_v1",
      "$1, $2::uuid, null::uuid, null::integer, 'STAFF_SALARY_ADVANCE', 'Inbox visibility test', null, null, 2000000, null, '{}'::jsonb, null",
      [STAFF_A.sub, STAFF_A.uid],
    );
    await svcRpc(client, "approval_submit_request_v1", "$1, $2::uuid, $3::uuid, $4, null", [
      STAFF_A.sub, STAFF_A.uid, cr.request.request_id, cr.request.version,
    ]);

    const att = await svcRpc(
      client,
      "approval_register_attachment_v1",
      "$1, $2::uuid, $3::uuid, null::uuid, 'REQUEST_DOC', 'invoice.pdf', 'application/pdf', 'approvals/test/invoice.pdf', 10240, null",
      [STAFF_A.sub, STAFF_A.uid, cr.request.request_id],
    );
    assert.equal(att.attachment.file_name, "invoice.pdf");
    const gotAtt = await svcRpc(client, "approval_get_attachment_meta_v1", "$1, $2::uuid, $3::uuid", [
      TL_A.sub, TL_A.uid, att.attachment.attachment_id,
    ]);
    assert.equal(gotAtt.attachment.storage_key, "approvals/test/invoice.pdf");

    await svcRpc(client, "approval_add_comment_v1", "$1, $2::uuid, $3::uuid, 'Vui long duyet som'", [
      STAFF_A.sub, STAFF_A.uid, cr.request.request_id,
    ]);

    // Outsider cannot read request detail or attachment
    await assert.rejects(
      svcRpc(client, "approval_get_request_detail_v1", "$1, $2::uuid, $3::uuid", [OUTSIDER.sub, OUTSIDER.uid, cr.request.request_id]),
      (err) => err?.code === "42501" && /APPROVAL_FORBIDDEN/.test(err.message),
    );
    await assert.rejects(
      svcRpc(client, "approval_get_attachment_meta_v1", "$1, $2::uuid, $3::uuid", [OUTSIDER.sub, OUTSIDER.uid, att.attachment.attachment_id]),
      (err) => err?.code === "42501" && /APPROVAL_FORBIDDEN/.test(err.message),
    );

    const delAtt = await svcRpc(client, "approval_delete_attachment_v1", "$1, $2::uuid, $3::uuid", [
      STAFF_A.sub, STAFF_A.uid, att.attachment.attachment_id,
    ]);
    assert.equal(delAtt.deleted, true);

    // Notifications & read sync for TL_A
    const notifs = await svcRpc(client, "approval_list_notifications_v1", "$1, $2::uuid, 30", [TL_A.sub, TL_A.uid]);
    assert.ok(notifs.unread_count >= 1);
    const marked = await svcRpc(client, "approval_mark_notifications_read_v1", "$1, $2::uuid, null::uuid, true", [TL_A.sub, TL_A.uid]);
    assert.equal(marked.unread_count, 0);

    // Push targets resolve active internal user devices and exclude Partner
    await client.query(
      `insert into public.user_push_devices (app_user_id, platform, device_id, push_token, apns_environment, app_bundle_id, active)
       values
         ($1::uuid, 'android_fcm', 'device-tl-0001', 'fcm-token-tl-00000000000000000000000001', 'production', 'vn.hrp.app', true),
         ($2::uuid, 'ios_apns', 'device-part-0001', 'apns-token-part-00000000000000000000001', 'production', 'vn.hrp.app', true)`,
      [TL_A.uid, PARTNER_U.uid],
    );
    const pushTargets = await svcRpc(client, "approval_resolve_push_targets_internal_v1", "$1::uuid[]", [[TL_A.uid, PARTNER_U.uid]]);
    assert.equal(pushTargets.targets.length, 1);
    assert.equal(pushTargets.targets[0].app_user_id, TL_A.uid);

    // /approvals unified inbox & counts integration
    const tlCounts = await svcRpc(client, "approval_hub_get_counts_v1", "$1, $2::uuid", [TL_A.sub, TL_A.uid]);
    assert.ok(tlCounts.by_source.STAFF_SALARY_ADVANCE >= 1);
    const tlInbox = await svcRpc(
      client,
      "approval_hub_list_inbox_v1",
      "$1, $2::uuid, 'ACTION_REQUIRED', 'STAFF_SALARY_ADVANCE', null, null, 50, 0",
      [TL_A.sub, TL_A.uid],
    );
    assert.ok(tlInbox.items.some((it) => it.source_id === cr.request.request_id && it.quick_actions.includes("APPROVE")));

    const outsiderInbox = await svcRpc(
      client,
      "approval_hub_list_inbox_v1",
      "$1, $2::uuid, 'MONITORING', null, null, null, 50, 0",
      [OUTSIDER.sub, OUTSIDER.uid],
    );
    assert.equal(outsiderInbox.items.some((it) => it.source_id === cr.request.request_id), false);
  });
});

function pubClone(bp) {
  return JSON.parse(JSON.stringify(bp));
}
