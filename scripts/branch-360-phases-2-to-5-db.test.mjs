/**
 * Branch 360 Phases 2–5 Acceptance Suite (Real PostgreSQL 18):
 *   1. Hygiene (0 CR, 0 @), S0-T1-C global postconditions, FORCE RLS, 0 grants on 8 new tables & 16 internals,
 *      27 service_role-only RPC ACLs, 2 retired overloads absent, append-only company_asset_events trigger.
 *   2. Phase 2: Approval Hub + Branch Scope (`PROCUREMENT_EXPENSE` v2 without `AI_PRECHECK`, `BRANCH_MANAGER` node 1
 *      + `ADMIN_FALLBACK`, `requires_branch_scope`, project->branch auto-infer, `p_branch_id` inbox filter),
 *      `ASSET_TRANSFER` & `ASSET_DISPOSAL` (`LOST_WRITE_OFF` / `LIQUIDATE`) auto-apply on `COMPLETED`.
 *   3. Secret-Blocker Guard (`ASSET_SECRET_FORBIDDEN` / `22023` on PEM private keys, `ghp_*`, `sk-*`, JWT `eyJ*`).
 *   4. Phase 3: Warehouses, `TS-YYYY-NNNN` & `BQ-YYYY-NNNN` atomic counters, Physical/Intangible/SIM/Bulk CCDC,
 *      1-step `asset_intake_from_approval_v1` + atomic employee handover + duplicate-intake block,
 *      `asset_acknowledge_holding_v1` + OCC `40001`, bulk partial assign/return, QR `asset_code` detail & stocktake,
 *      `asset_list_person_holdings_v1` RBAC, and `company_attachments` (`owner_kind = 'ASSET'`) CRUD.
 *   5. Phase 4: `branch_finance_list_overview_v1` (BoD/Admin/Finance only, `HO` cost share, `UNASSIGNED_PROJECTS`
 *      reconciling 100% of `vendor_finance_entries` without double-counting `PAYMENT_RECORDED`, Phase 5 efficiency
 *      metrics), `branch_finance_get_period_pnl_v1` 3-tier SQL column slicing (`BRANCH_OPS` strips Revenue, Payroll,
 *      `RENT_FACILITY`, Lease Rent, and Net P&L in SQL), `LOCKED` period guard, `copy_recurring_from_prev`, and
 *      `approval_get_branch_spend_context_v1` What-If + Warehouse Stock Match + 12-month Vietnamese-folded
 *      Duplicate Detector (`HIGH_MATCH` >= 0.6 & `SAME_CATEGORY`).
 *   6. Phase 5: Fail-closed Offboarding Asset Guard (`asset_enforce_offboarding_guard_v1` + DB trigger on
 *      `organization_persons` `ACTIVE` -> `INACTIVE` + `OFFBOARDING_OVERRIDE_LOGGED`) and Zero-PII
 *      `branch_and_asset_scan_expirations_v1`.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import pg from "pg";

import {
  BRANCH_360_PHASE2_AND_3_ADDED_RPC_SIGNATURES,
  BRANCH_360_PHASE2_AND_3_INTERNAL_SIGNATURES,
  BRANCH_360_PHASE2_AND_3_MIGRATION_NAME,
  BRANCH_360_PHASE2_AND_3_RETIRED_RPC_SIGNATURES,
  BRANCH_360_PHASE4_AND_5_INTERNAL_SIGNATURES,
  BRANCH_360_PHASE4_AND_5_MIGRATION_NAME,
  BRANCH_360_PHASE4_AND_5_RPC_SIGNATURES,
  S0_T1_C_MIGRATION_NAME,
  buildS0T1CAppliedFlags,
  runMigrationApply,
  verifyS0T1CSecurityPostconditions,
} from "./lib/migration-validation.mjs";

const { Client } = pg;
const ROOT = process.cwd();
const MIGRATION_DIR = path.join(ROOT, "supabase", "migrations");
const TEST_DB = "branch_360_p25_test";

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
    const candidate = path.join(dir, exe);
    if (existsSync(candidate)) return candidate;
  }
  const probe = spawnSync(exe, ["--version"], { encoding: "utf8", windowsHide: true });
  return probe.error ? null : exe;
}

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
function nextUuid() {
  return `f3600000-0000-4000-8000-${String(seq++).padStart(12, "0")}`;
}

async function svcRpc(client, fnName, sqlArgs, params = []) {
  await client.query("begin");
  try {
    await client.query("set local role service_role");
    const { rows } = await client.query(`select public.${fnName}(${sqlArgs}) as res`, params);
    await client.query("commit");
    return rows[0]?.res;
  } catch (err) {
    await client.query("rollback").catch(() => {});
    throw err;
  }
}

describe("Branch 360 Phases 2–5 (#367 & #368, PostgreSQL 18)", () => {
  const initdb = resolvePgBin("initdb");
  const pgCtl = resolvePgBin("pg_ctl");

  if (!initdb || !pgCtl) {
    it("requires PostgreSQL binaries", { skip: "PostgreSQL binaries not found" }, () => {});
    return;
  }

  let tempDir;
  let dataDir;
  let port;
  let admin;
  let client;
  let serverStarted = false;

  let TODAY_VN;
  let CURRENT_PERIOD;
  let PREV_PERIOD;
  let deptByKey = {};

  let FULL_ADMIN;
  let BOD_EXEC;
  let HR_OPERATOR;
  let FINANCE_VIEWER;
  let MANAGER_BN;
  let CUSTODIAN_BN;
  let STAFF_BN;
  let STAFF_OUTSIDER;

  let hoBranchId;
  let hoPhysicalWhId;
  let hoDigitalWhId;
  let cnBnId;
  let bnPhysicalWhId;
  let bnDigitalWhId;
  let cnHpId;
  let hpPhysicalWhId;

  before(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "b360-p25-pg18-"));
    dataDir = path.join(tempDir, "data");
    port = await freePort();

    runBin(initdb, ["-D", dataDir, "-U", "postgres", "-A", "trust", "--encoding=UTF8", "--no-locale"], {
      ignoreOutput: true,
    });
    runBin(
      pgCtl,
      ["-D", dataDir, "-l", path.join(tempDir, "pg.log"), "-w", "-o", `-F -k "" -h 127.0.0.1 -p ${port}`, "start"],
      { ignoreOutput: true },
    );
    serverStarted = true;

    admin = await connect(port, "postgres");
    await admin.query(`create database ${TEST_DB}`);

    client = await connect(port, TEST_DB);
    await client.query(`
      create role anon nologin;
      create role authenticated nologin;
      create role service_role nologin bypassrls;
      create schema if not exists auth;
      create table if not exists auth.users (
        id uuid primary key,
        email text,
        raw_user_meta_data jsonb not null default '{}'::jsonb
      );
      create table if not exists auth.sessions (
        id uuid primary key,
        user_id uuid not null,
        created_at timestamptz not null default now(),
        not_after timestamptz
      );
      create table if not exists public.schema_migrations (
        version text primary key,
        checksum text not null,
        applied_at timestamptz not null default now()
      );
    `);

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

    const {
      rows: [dtRow],
    } = await client.query(`
      select to_char((clock_timestamp() at time zone 'Asia/Ho_Chi_Minh')::date, 'YYYY-MM-DD') as today_vn,
             to_char((clock_timestamp() at time zone 'Asia/Ho_Chi_Minh')::date, 'YYYY-MM') as cur_pm,
             to_char(((date_trunc('month', (clock_timestamp() at time zone 'Asia/Ho_Chi_Minh')::date) - interval '1 month'))::date, 'YYYY-MM') as prev_pm
    `);
    TODAY_VN = dtRow.today_vn;
    CURRENT_PERIOD = dtRow.cur_pm;
    PREV_PERIOD = dtRow.prev_pm;

    const { rows: depts } = await client.query(
      "select department_id::text, system_key from public.organization_departments where is_active = true",
    );
    deptByKey = Object.fromEntries(depts.map((d) => [d.system_key, d.department_id]));
    const {
      rows: [sysAdminGrp],
    } = await client.query("select group_id from public.authz_user_groups where code = 'SYSTEM_ADMIN'");

    let empIdx = 1;
    async function seedActor({ slug, fullName, deptId }) {
      const auth = nextUuid();
      const app = nextUuid();
      const personId = nextUuid();
      const empCode = `HRP9${String(empIdx++).padStart(3, "0")}`;
      await client.query("insert into auth.users (id, email) values ($1::uuid, $2)", [
        auth,
        `${slug}@hrpartner.local`,
      ]);
      await client.query(
        `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
         values ($1::uuid, $2::uuid, $3, true, true, 1)`,
        [app, auth, fullName],
      );
      await client.query(
        `insert into public.organization_persons (person_id, employee_code, full_name, joined_on, status, version)
         values ($1::uuid, $2, $3, '2025-01-01', 'ACTIVE', 1)`,
        [personId, empCode, fullName],
      );
      await client.query(
        `insert into public.organization_account_person_links (app_user_id, person_id, started_at, reason)
         values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'Seed link')`,
        [app, personId],
      );
      await client.query(
        `insert into public.organization_person_department_memberships (person_id, department_id, started_at, reason)
         values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'Seed dept')`,
        [personId, deptId],
      );
      return { auth, app, personId, empCode, fullName };
    }

    async function seedGroup(code, name, deptId, capabilities = [], moduleRoles = []) {
      const groupId = nextUuid();
      await client.query(
        `insert into public.authz_user_groups (group_id, code, name, description, department_id, team_id, is_system_admin, active, version)
         values ($1::uuid, $2, $3, 'Branch 360 P25 group', $4::uuid, null, false, true, 1)`,
        [groupId, code, name, deptId],
      );
      for (const cap of capabilities) {
        await client.query(
          `insert into public.authz_user_group_capabilities (group_id, capability, started_at, reason)
           values ($1::uuid, $2, '2025-01-01T00:00:00Z', 'Seed cap')`,
          [groupId, cap],
        );
      }
      for (const mr of moduleRoles) {
        await client.query(
          `insert into public.authz_user_group_module_roles (group_id, module_code, role_code, started_at, reason)
           values ($1::uuid, $2, $3, '2025-01-01T00:00:00Z', 'Seed role')`,
          [groupId, mr.module, mr.role],
        );
      }
      return groupId;
    }

    async function addMember(groupId, appUserId, isProtected = false) {
      await client.query(
        `insert into public.authz_user_group_members (
           group_id, app_user_id, source_kind, reason, is_protected, protected_reason
         ) values ($1::uuid, $2::uuid, 'ADMIN_ASSIGNMENT', 'Seed', $3, case when $3 then 'PROTECTED_OWNER_ADMIN' else null end)`,
        [groupId, appUserId, isProtected],
      );
    }

    FULL_ADMIN = await seedActor({ slug: "admin.p25", fullName: "Nguyễn Quản Trị", deptId: deptByKey.MANAGEMENT_BOD });
    await addMember(sysAdminGrp.group_id, FULL_ADMIN.app, true);

    BOD_EXEC = await seedActor({ slug: "bod.p25", fullName: "Trần Ban Giám Đốc", deptId: deptByKey.MANAGEMENT_BOD });
    const bodGrp = await seedGroup(
      "P25_BOD_GRP",
      "Ban Giám Đốc",
      deptByKey.MANAGEMENT_BOD,
      [],
      [
        { module: "approvals", role: "APPROVAL_BOD_APPROVER" },
        { module: "crm", role: "CRM_BOD_VIEWER" },
      ],
    );
    await addMember(bodGrp, BOD_EXEC.app);

    HR_OPERATOR = await seedActor({ slug: "hr.p25", fullName: "Lê Nhân Sự HCNS", deptId: deptByKey.MANAGEMENT_BOD });
    const hrGrp = await seedGroup(
      "P25_HR_GRP",
      "HCNS Vận Hành",
      deptByKey.MANAGEMENT_BOD,
      [],
      [{ module: "leave", role: "HR_LEAVE_OPERATOR" }],
    );
    await addMember(hrGrp, HR_OPERATOR.app);

    FINANCE_VIEWER = await seedActor({ slug: "fin.p25", fullName: "Phạm Kế Toán", deptId: deptByKey.ACCOUNTING });
    const finGrp = await seedGroup(
      "P25_FIN_GRP",
      "Kế Toán Kiểm Soát",
      deptByKey.ACCOUNTING,
      [],
      [{ module: "approvals", role: "APPROVAL_FINANCE_REVIEWER" }],
    );
    await addMember(finGrp, FINANCE_VIEWER.app);

    MANAGER_BN = await seedActor({ slug: "mgr.bn", fullName: "Hoàng Trưởng CN Bắc Ninh", deptId: deptByKey.RECRUITMENT });
    CUSTODIAN_BN = await seedActor({ slug: "cust.bn", fullName: "Đặng Thủ Kho Bắc Ninh", deptId: deptByKey.RECRUITMENT });
    STAFF_BN = await seedActor({ slug: "staff.bn", fullName: "Đỗ Nhân Viên Bắc Ninh", deptId: deptByKey.RECRUITMENT });
    STAFF_OUTSIDER = await seedActor({ slug: "staff.out", fullName: "Vũ Nhân Viên Khác", deptId: deptByKey.RECRUITMENT });

    // Seed HO via attendance_set_hq_location (auto-creates HO + KHO-HO + KHO-SO-HO)
    await svcRpc(
      client,
      "attendance_set_hq_location",
      "$1::uuid, $2::uuid, 21.028511::double precision, 105.804817::double precision, 0, $3::uuid, $4",
      [FULL_ADMIN.auth, FULL_ADMIN.app, nextUuid(), sha256Hex("hq-seed")],
    );
    const branchList0 = await svcRpc(client, "branch_list_v1", "$1::uuid, $2::uuid, null, 'ALL', 'ALL'", [
      FULL_ADMIN.auth,
      FULL_ADMIN.app,
    ]);
    hoBranchId = branchList0.items.find((b) => b.branch_kind === "HO").branch_id;
    const hoDet = await svcRpc(client, "branch_get_detail_v1", "$1::uuid, $2::uuid, $3::uuid", [
      FULL_ADMIN.auth,
      FULL_ADMIN.app,
      hoBranchId,
    ]);
    hoPhysicalWhId = hoDet.warehouses.find((w) => w.warehouse_kind === "PHYSICAL").warehouse_id;
    hoDigitalWhId = hoDet.warehouses.find((w) => w.warehouse_kind === "DIGITAL").warehouse_id;

    // Create CN-BN01 (with active MANAGER_BN & CUSTODIAN_BN) and CN-HP01 (NO manager -> tests ADMIN_FALLBACK)
    const bnCreated = await svcRpc(
      client,
      "branch_upsert_v1",
      "$1::uuid, $2::uuid, null::uuid, 'CN-BN01', 'Chi nhánh Bắc Ninh', 'BRANCH', 'ACTIVE', '18 Lý Thái Tổ, Bắc Ninh', null::uuid, '02223888999', 'bn@hrpartner.vn', 21.186::double precision, 106.076::double precision, 250, '2025-01-01'::date, null::date, 'CN Bắc Ninh', 0, $3::uuid, $4",
      [HR_OPERATOR.auth, HR_OPERATOR.app, nextUuid(), sha256Hex("create-bn")],
    );
    cnBnId = bnCreated.branch_id;
    const bnDet = await svcRpc(client, "branch_get_detail_v1", "$1::uuid, $2::uuid, $3::uuid", [
      FULL_ADMIN.auth,
      FULL_ADMIN.app,
      cnBnId,
    ]);
    bnPhysicalWhId = bnDet.warehouses.find((w) => w.warehouse_kind === "PHYSICAL").warehouse_id;
    const bnDigitalCreated = await svcRpc(
      client,
      "branch_upsert_warehouse_v1",
      "$1::uuid, $2::uuid, $3::uuid, null::uuid, 'KHO-SO-CN-BN01', 'Kho số CN Bắc Ninh', 'DIGITAL', null::uuid, '', '', true, 0, $4::uuid, $5",
      [FULL_ADMIN.auth, FULL_ADMIN.app, cnBnId, nextUuid(), sha256Hex("create-bn-dig-wh")],
    );
    bnDigitalWhId = bnDigitalCreated.warehouse_id;

    await svcRpc(
      client,
      "branch_assign_leader_v1",
      "$1::uuid, $2::uuid, $3::uuid, $4::uuid, 'MANAGER', '2025-01-01'::date, 'Bổ nhiệm Trưởng CN BN', $5::uuid, $6",
      [HR_OPERATOR.auth, HR_OPERATOR.app, cnBnId, MANAGER_BN.app, nextUuid(), sha256Hex("mgr-bn")],
    );
    await svcRpc(
      client,
      "branch_assign_leader_v1",
      "$1::uuid, $2::uuid, $3::uuid, $4::uuid, 'CUSTODIAN', '2025-01-01'::date, 'Bổ nhiệm Thủ kho BN', $5::uuid, $6",
      [HR_OPERATOR.auth, HR_OPERATOR.app, cnBnId, CUSTODIAN_BN.app, nextUuid(), sha256Hex("cust-bn")],
    );
    await svcRpc(
      client,
      "branch_assign_staff_v1",
      "$1::uuid, $2::uuid, $3::uuid, $4::uuid, '2025-01-01'::date, $5::uuid, $6",
      [HR_OPERATOR.auth, HR_OPERATOR.app, cnBnId, STAFF_BN.app, nextUuid(), sha256Hex("staff-bn")],
    );

    // Update CN-BN01 lease (for Phase 4 lease slicing & Phase 5 expiration scanner: expires in 14 days)
    const {
      rows: [leaseDt],
    } = await client.query(`
      select ((clock_timestamp() at time zone 'Asia/Ho_Chi_Minh')::date + 14)::text as lease_end_14d,
             extract(day from ((clock_timestamp() at time zone 'Asia/Ho_Chi_Minh')::date + 7))::smallint as rent_due_day_7d
    `);
    const bnCur = await svcRpc(client, "branch_get_detail_v1", "$1::uuid, $2::uuid, $3::uuid", [
      FULL_ADMIN.auth,
      FULL_ADMIN.app,
      cnBnId,
    ]);
    await svcRpc(
      client,
      "branch_update_lease_v1",
      "$1::uuid, $2::uuid, $3::uuid, 'Chủ nhà Bắc Ninh', '0912000111', 120.5::numeric, 15000000::bigint, 30000000::bigint, '2025-01-01'::date, $4::date, $5::smallint, $6::integer, $7::uuid, $8",
      [
        FULL_ADMIN.auth,
        FULL_ADMIN.app,
        cnBnId,
        leaseDt.lease_end_14d,
        leaseDt.rent_due_day_7d,
        bnCur.branch?.version ?? bnCur.version ?? 1,
        nextUuid(),
        sha256Hex("lease-bn"),
      ],
    );

    const hpCreated = await svcRpc(
      client,
      "branch_upsert_v1",
      "$1::uuid, $2::uuid, null::uuid, 'CN-HP01', 'Chi nhánh Hải Phòng', 'BRANCH', 'ACTIVE', '22 Lạch Tray, Hải Phòng', null::uuid, '02253888999', 'hp@hrpartner.vn', 20.844::double precision, 106.688::double precision, 250, '2025-01-01'::date, null::date, 'CN Hải Phòng', 0, $3::uuid, $4",
      [HR_OPERATOR.auth, HR_OPERATOR.app, nextUuid(), sha256Hex("create-hp")],
    );
    cnHpId = hpCreated.branch_id;
    const hpDet = await svcRpc(client, "branch_get_detail_v1", "$1::uuid, $2::uuid, $3::uuid", [
      FULL_ADMIN.auth,
      FULL_ADMIN.app,
      cnHpId,
    ]);
    hpPhysicalWhId = hpDet.warehouses.find((w) => w.warehouse_kind === "PHYSICAL").warehouse_id;

    // Seed 2 projects: 'luxshare-bn' assigned to CN-BN01, and 'unassigned-prj' with branch_id = NULL
    await client.query(
      `insert into public.direct_entry_projects (project_id, display_name, active, lifecycle_status, branch_id, version)
       values
         ('luxshare-bn', 'Luxshare Bắc Ninh', true, 'ACTIVE', $1::uuid, 1),
         ('unassigned-prj', 'Dự án chưa gán CN', true, 'ACTIVE', null, 1)`,
      [cnBnId],
    );
  });

  after(async () => {
    if (client) await client.end().catch(() => {});
    if (admin) await admin.end().catch(() => {});
    if (serverStarted) {
      spawnSync(pgCtl, ["-D", dataDir, "-m", "immediate", "stop"], { stdio: "ignore", windowsHide: true });
    }
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true }).catch(() => {});
    }
  });

  it("1. enforces SQL hygiene (0 CR, 0 @), S0-T1-C postconditions, FORCE RLS, 0 table grants, and RPC ACLs", async () => {
    for (const migName of [BRANCH_360_PHASE2_AND_3_MIGRATION_NAME, BRANCH_360_PHASE4_AND_5_MIGRATION_NAME]) {
      const raw = await readFile(path.join(MIGRATION_DIR, migName));
      assert.equal(raw.includes(13), false, `${migName} must have 0 CR bytes`);
      assert.equal(raw.includes(64), false, `${migName} must have 0 '@' bytes`);
    }

    const allNames = (await readdir(MIGRATION_DIR)).filter((n) => n.endsWith(".sql")).sort();
    const s0Sql = await readFile(path.join(MIGRATION_DIR, S0_T1_C_MIGRATION_NAME), "utf8");
    const postcond = await verifyS0T1CSecurityPostconditions(
      client,
      s0Sql,
      buildS0T1CAppliedFlags(new Set(allNames)),
    );
    assert.equal(postcond.ok, true, `S0-T1-C security postconditions failed: ${postcond.reason}`);

    const expectedTables = [
      "company_asset_counters",
      "company_assets",
      "company_asset_holdings",
      "company_asset_events",
      "company_asset_mutation_idempotency",
      "branch_period_plans",
      "branch_finance_entries",
      "branch_finance_mutation_idempotency",
    ];
    for (const tbl of expectedTables) {
      const {
        rows: [rls],
      } = await client.query(
        `select c.relrowsecurity as rls,
                c.relforcerowsecurity as force_rls,
                (select count(*)::int from pg_catalog.pg_policies p where p.schemaname = 'public' and p.tablename = c.relname) as pol_cnt
           from pg_catalog.pg_class c
           join pg_catalog.pg_namespace n on n.oid = c.relnamespace
          where n.nspname = 'public' and c.relname = $1`,
        [tbl],
      );
      assert.deepEqual(rls, { rls: true, force_rls: true, pol_cnt: 0 }, `${tbl} FORCE RLS + 0 policies`);

      const {
        rows: [gr],
      } = await client.query(
        `select count(*)::int as cnt
           from information_schema.role_table_grants
          where table_schema = 'public'
            and table_name = $1
            and grantee in ('PUBLIC', 'anon', 'authenticated', 'service_role')`,
        [tbl],
      );
      assert.equal(gr.cnt, 0, `${tbl} has 0 table grants`);
    }

    for (const retired of BRANCH_360_PHASE2_AND_3_RETIRED_RPC_SIGNATURES) {
      const {
        rows: [ex],
      } = await client.query(`select to_regprocedure($1) as oid`, [retired]);
      assert.equal(ex.oid, null, `Retired overload ${retired} must be dropped`);
    }

    for (const sig of [
      ...BRANCH_360_PHASE2_AND_3_ADDED_RPC_SIGNATURES,
      ...BRANCH_360_PHASE4_AND_5_RPC_SIGNATURES,
    ]) {
      const {
        rows: [acl],
      } = await client.query(
        `select p.prosecdef,
                ('search_path=pg_catalog, public' = any(coalesce(p.proconfig, array[]::text[]))) as sp_ok,
                pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_e,
                pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_e,
                pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_e,
                pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_e
           from pg_catalog.pg_proc p
          where p.oid = $1::pg_catalog.regprocedure`,
        [sig],
      );
      assert.deepEqual(
        acl,
        { prosecdef: true, sp_ok: true, pub_e: false, anon_e: false, auth_e: false, svc_e: true },
        `service_role-only ACL for ${sig}`,
      );
    }

    for (const sig of [
      ...BRANCH_360_PHASE2_AND_3_INTERNAL_SIGNATURES,
      ...BRANCH_360_PHASE4_AND_5_INTERNAL_SIGNATURES,
    ]) {
      const {
        rows: [acl],
      } = await client.query(
        `select pg_catalog.has_function_privilege('public', $1::pg_catalog.regprocedure, 'EXECUTE') as pub_e,
                pg_catalog.has_function_privilege('service_role', $1::pg_catalog.regprocedure, 'EXECUTE') as svc_e`,
        [sig],
      );
      assert.deepEqual(acl, { pub_e: false, svc_e: false }, `0 grants on internal helper ${sig}`);
    }
  });

  it("2. enforces Phase 2 Approval Branch Scope, PROCUREMENT_EXPENSE v3 (TL/Dept -> Ops IT -> BoD), deactivated unused templates, and ASSET_TRANSFER / ASSET_DISPOSAL auto-apply", async () => {
    const activeTpls = await svcRpc(client, "approval_list_templates_v1", "$1, $2::uuid, false", [
      STAFF_BN.auth,
      STAFF_BN.app,
    ]);
    const allTpls = await svcRpc(client, "approval_list_templates_v1", "$1, $2::uuid, true", [
      STAFF_BN.auth,
      STAFF_BN.app,
    ]);
    const pe = activeTpls.templates.find((t) => t.code === "PROCUREMENT_EXPENSE");
    const tr = allTpls.templates.find((t) => t.code === "ASSET_TRANSFER");
    const dp = allTpls.templates.find((t) => t.code === "ASSET_DISPOSAL");
    assert.ok(pe, "PROCUREMENT_EXPENSE must stay active");
    assert.equal(pe.name, "Đề xuất mua sắm / chi phí");
    assert.equal(pe.supports_branch_scope, true);
    assert.equal(pe.requires_branch_scope, true);
    assert.equal(
      pe.published_version.nodes_json.some((n) => n.node_type === "AI_PRECHECK"),
      false,
      "PROCUREMENT_EXPENSE v3 must not include AI_PRECHECK",
    );
    assert.equal(pe.published_version.nodes_json.length, 6);
    assert.equal(pe.published_version.nodes_json[0].assignee_spec.source, "DIRECT_TEAM_LEADER");
    assert.equal(pe.published_version.nodes_json[0].title, "Tổ trưởng / Trưởng phòng xác nhận");
    assert.equal(pe.published_version.nodes_json[1].assignee_spec.source, "DEPARTMENT_HEAD");
    assert.equal(pe.published_version.nodes_json[1].assignee_spec.department_code, "IT");
    assert.equal(pe.published_version.nodes_json[1].title, "Phòng Vận hành xác nhận");
    assert.equal(pe.published_version.nodes_json[2].requires_bod_role, true);
    assert.ok(tr && tr.requires_branch_scope === true && tr.active === false);
    assert.equal(tr.name, "Luân chuyển tài sản giữa chi nhánh");
    assert.ok(dp && dp.requires_branch_scope === true && dp.active === false);
    assert.equal(dp.name, "Thanh lý / Báo hỏng / Báo mất tài sản");

    for (const [code, reqBranch] of [
      ["STAFF_SALARY_ADVANCE", false],
      ["BUSINESS_TRIP_REQUEST", false],
      ["BRANCH_RECURRING_PAYMENT", true],
      ["ASSET_ALLOCATION_REQUEST", true],
      ["RECRUITMENT_REQUEST", false],
      ["CONTRACT_SIGNING_REQUEST", false],
    ]) {
      const tpl = allTpls.templates.find((t) => t.code === code);
      assert.ok(tpl, `${code} must exist in catalog`);
      assert.equal(tpl.active, false, `${code} must be soft-disabled by Migration #378`);
      assert.equal(tpl.published_version?.version_number, 1, `${code} must have published v1`);
      assert.equal(tpl.requires_branch_scope, reqBranch, `${code} requires_branch_scope`);
    }

    // Assignee directory exposes active departments including IT
    const dir = await svcRpc(client, "approval_admin_list_assignee_directory_v1", "$1, $2::uuid", [
      FULL_ADMIN.auth,
      FULL_ADMIN.app,
    ]);
    assert.ok(
      Array.isArray(dir.departments) && dir.departments.some((d) => d.code === "IT"),
      "assignee directory must expose active IT department",
    );

    // Migration #379: Admin template active toggle & delete unused version guards
    const toggledOn = await svcRpc(client, "approval_admin_set_template_active_v1", "$1, $2::uuid, $3::uuid, true", [
      FULL_ADMIN.auth,
      FULL_ADMIN.app,
      tr.template_id,
    ]);
    assert.equal(toggledOn.template.active, true);
    const toggledOff = await svcRpc(client, "approval_admin_set_template_active_v1", "$1, $2::uuid, $3::uuid, false", [
      FULL_ADMIN.auth,
      FULL_ADMIN.app,
      tr.template_id,
    ]);
    assert.equal(toggledOff.template.active, false);

    // System template WORKDAY_RECONCILIATION cannot be disabled
    const wrTpl = activeTpls.templates.find((t) => t.code === "WORKDAY_RECONCILIATION");
    assert.ok(wrTpl);
    await assert.rejects(
      svcRpc(client, "approval_admin_set_template_active_v1", "$1, $2::uuid, $3::uuid, false", [
        FULL_ADMIN.auth,
        FULL_ADMIN.app,
        wrTpl.template_id,
      ]),
      (err) => err?.code === "22023" && /APPROVAL_TEMPLATE_SYSTEM_LOCKED/.test(err.message),
    );

    // Non-admin rejected 42501
    await assert.rejects(
      svcRpc(client, "approval_admin_set_template_active_v1", "$1, $2::uuid, $3::uuid, true", [
        STAFF_BN.auth,
        STAFF_BN.app,
        tr.template_id,
      ]),
      (err) => err?.code === "42501" && /APPROVAL_FORBIDDEN/.test(err.message),
    );

    // Published version cannot be deleted; unused draft CAN be deleted cleanly
    await assert.rejects(
      svcRpc(client, "approval_admin_delete_version_v1", "$1, $2::uuid, $3::uuid, $4::uuid", [
        FULL_ADMIN.auth,
        FULL_ADMIN.app,
        pe.template_id,
        pe.published_version.version_id,
      ]),
      (err) => err?.code === "22023" && /APPROVAL_VERSION_PUBLISHED_CANNOT_DELETE/.test(err.message),
    );
    const tempDraft = await svcRpc(
      client,
      "approval_admin_upsert_draft_version_v1",
      "$1, $2::uuid, $3::uuid, null::uuid, 'Draft to delete', $4::jsonb",
      [FULL_ADMIN.auth, FULL_ADMIN.app, pe.template_id, JSON.stringify(pe.published_version.nodes_json)],
    );
    const delDraft = await svcRpc(client, "approval_admin_delete_version_v1", "$1, $2::uuid, $3::uuid, $4::uuid", [
      FULL_ADMIN.auth,
      FULL_ADMIN.app,
      pe.template_id,
      tempDraft.version.version_id,
    ]);
    assert.equal(delDraft.deleted, true);

    // 1. Submitting PROCUREMENT_EXPENSE without branch_id or branch-linked project -> 22023 APPROVAL_BRANCH_REQUIRED
    const noBranchDraft = await svcRpc(
      client,
      "approval_create_or_update_request_v1",
      "$1, $2::uuid, null::uuid, null::integer, 'PROCUREMENT_EXPENSE', 'Mua máy in thiếu CN', null, $3::uuid, 3000000, null, '{}'::jsonb, null, null::uuid",
      [STAFF_BN.auth, STAFF_BN.app, deptByKey.RECRUITMENT],
    );
    await assert.rejects(
      svcRpc(client, "approval_submit_request_v1", "$1, $2::uuid, $3::uuid, $4, null", [
        STAFF_BN.auth,
        STAFF_BN.app,
        noBranchDraft.request.request_id,
        noBranchDraft.request.version,
      ]),
      (err) => err?.code === "22023" && /APPROVAL_BRANCH_REQUIRED/.test(err.message),
    );

    // 2. Passing project_id = 'luxshare-bn' auto-infers branch_id = cnBnId & routes Node 1 to MANAGER_BN
    const autoBranchReq = await svcRpc(
      client,
      "approval_create_or_update_request_v1",
      "$1, $2::uuid, null::uuid, null::integer, 'PROCUREMENT_EXPENSE', 'Mua nồi cơm điện công nghiệp Sharp 10L', 'Phục vụ bếp ăn CN Bắc Ninh', $3::uuid, 4500000, 'luxshare-bn', $4::jsonb, 'pe-auto-bn-1', null::uuid",
      [
        STAFF_BN.auth,
        STAFF_BN.app,
        deptByKey.RECRUITMENT,
        JSON.stringify({
          items: [
            {
              name: "Nồi cơm điện công nghiệp Sharp 10L",
              quantity: 1,
              unit_price_vnd: 4500000,
              item_kind: "PHYSICAL_ASSET",
              cost_category_code: "KITCHEN_APPLIANCE",
            },
          ],
        }),
      ],
    );
    assert.equal(autoBranchReq.request.branch_id, cnBnId);
    assert.equal(autoBranchReq.request.branch_code, "CN-BN01");

    const subBn = await svcRpc(client, "approval_submit_request_v1", "$1, $2::uuid, $3::uuid, $4, null", [
      STAFF_BN.auth,
      STAFF_BN.app,
      autoBranchReq.request.request_id,
      autoBranchReq.request.version,
    ]);
    assert.deepEqual(subBn.new_task_assignee_ids, [MANAGER_BN.app]);

    // Inbox filtered by p_branch_id = cnBnId surfaces request with branch metadata, and excludes cnHpId
    const mgrInboxBn = await svcRpc(
      client,
      "approval_hub_list_inbox_v1",
      "$1, $2::uuid, 'ACTION_REQUIRED', 'PROCUREMENT_EXPENSE', null, null, 20, 0, $3::uuid",
      [MANAGER_BN.auth, MANAGER_BN.app, cnBnId],
    );
    const foundItem = mgrInboxBn.items.find((i) => i.source_id === autoBranchReq.request.request_id);
    assert.ok(foundItem);
    assert.equal(foundItem.meta.branch_id, cnBnId);
    assert.equal(foundItem.meta.branch_code, "CN-BN01");

    const mgrInboxHp = await svcRpc(
      client,
      "approval_hub_list_inbox_v1",
      "$1, $2::uuid, 'ACTION_REQUIRED', 'PROCUREMENT_EXPENSE', null, null, 20, 0, $3::uuid",
      [MANAGER_BN.auth, MANAGER_BN.app, cnHpId],
    );
    assert.equal(
      mgrInboxHp.items.some((i) => i.source_id === autoBranchReq.request.request_id),
      false,
    );

    // CUSTODIAN_BN can view request detail of CN-BN01; STAFF_OUTSIDER cannot (42501)
    const custDet = await svcRpc(client, "approval_get_request_detail_v1", "$1, $2::uuid, $3::uuid", [
      CUSTODIAN_BN.auth,
      CUSTODIAN_BN.app,
      autoBranchReq.request.request_id,
    ]);
    assert.equal(custDet.request.branch_id, cnBnId);
    await assert.rejects(
      svcRpc(client, "approval_get_request_detail_v1", "$1, $2::uuid, $3::uuid", [
        STAFF_OUTSIDER.auth,
        STAFF_OUTSIDER.app,
        autoBranchReq.request.request_id,
      ]),
      (err) => err?.code === "42501",
    );

    // 3. Branch without active BRANCH_MANAGER (cnHpId) -> Node 1 falls back to FULL_ADMIN (ADMIN_FALLBACK)
    const hpReq = await svcRpc(
      client,
      "approval_create_or_update_request_v1",
      "$1, $2::uuid, null::uuid, null::integer, 'PROCUREMENT_EXPENSE', 'Mua VPP Hải Phòng', null, $3::uuid, 800000, null, $4::jsonb, null, $5::uuid",
      [
        STAFF_OUTSIDER.auth,
        STAFF_OUTSIDER.app,
        deptByKey.RECRUITMENT,
        JSON.stringify({
          items: [
            {
              name: "Giấy in A4 Double A",
              quantity: 10,
              unit_price_vnd: 80000,
              item_kind: "CONSUMABLE_OR_SERVICE",
              cost_category_code: "STATIONERY",
            },
          ],
        }),
        cnHpId,
      ],
    );
    const subHp = await svcRpc(client, "approval_submit_request_v1", "$1, $2::uuid, $3::uuid, $4, null", [
      STAFF_OUTSIDER.auth,
      STAFF_OUTSIDER.app,
      hpReq.request.request_id,
      hpReq.request.version,
    ]);
    assert.ok(subHp.new_task_assignee_ids.includes(FULL_ADMIN.app), "ADMIN_FALLBACK assigns FULL_ADMIN when branch has no manager");

    // 4. Only FULL_ADMIN (Admin / BoD) can create opening-balance assets manually or increase BULK total_quantity;
    //    MANAGER_BN, CUSTODIAN_BN, and STAFF_OUTSIDER must fail with 42501 ASSET_FORBIDDEN.
    for (const deniedActor of [MANAGER_BN, CUSTODIAN_BN, STAFF_OUTSIDER]) {
      await assert.rejects(
        svcRpc(
          client,
          "asset_upsert_v1",
          "$1::uuid, $2::uuid, $3::jsonb, $4::uuid",
          [
            deniedActor.auth,
            deniedActor.app,
            JSON.stringify({
              branch_id: cnBnId,
              warehouse_id: bnPhysicalWhId,
              asset_class: "PHYSICAL",
              tracking_mode: "SERIALIZED",
              cost_category_code: "COOLING_ELECTRICAL",
              display_name: "Tạo thủ công trái phép",
              total_quantity: 1,
            }),
            nextUuid(),
          ],
        ),
        (err) => err?.code === "42501" && /ASSET_FORBIDDEN/.test(err.message),
      );
    }

    // Create an asset in CN-BN01 (Admin/BoD opening balance), then run ASSET_TRANSFER -> COMPLETED moves it to CN-HP01,
    // and ASSET_DISPOSAL ('LOST_WRITE_OFF') -> COMPLETED marks it 'LOST' and logs company_asset_events!
    const xferAsset = await svcRpc(
      client,
      "asset_upsert_v1",
      "$1::uuid, $2::uuid, $3::jsonb, $4::uuid",
      [
        FULL_ADMIN.auth,
        FULL_ADMIN.app,
        JSON.stringify({
          branch_id: cnBnId,
          warehouse_id: bnPhysicalWhId,
          asset_class: "PHYSICAL",
          tracking_mode: "SERIALIZED",
          cost_category_code: "COOLING_ELECTRICAL",
          display_name: "Quạt công nghiệp Dasin",
          purchase_cost_vnd: 3200000,
        }),
        nextUuid(),
      ],
    );
    const xferAssetId = xferAsset.asset.asset_id;
    const xferAssetCode = xferAsset.asset.asset_code;
    assert.match(xferAssetCode, /^TS-\d{4}-\d{4}$/);

    // Append-only guard on company_asset_events
    await assert.rejects(
      client.query(`delete from public.company_asset_events where asset_id = $1::uuid`, [xferAssetId]),
      (err) => err?.code === "55000",
    );

    // Re-enable ASSET_TRANSFER & ASSET_DISPOSAL inside this test to verify auto-apply hooks
    await client.query(
      `update public.approval_templates set active = true where code in ('ASSET_TRANSFER', 'ASSET_DISPOSAL')`,
    );

    const trDraft = await svcRpc(
      client,
      "approval_create_or_update_request_v1",
      "$1, $2::uuid, null::uuid, null::integer, 'ASSET_TRANSFER', 'Điều chuyển quạt sang CN Hải Phòng', null, $3::uuid, 0, null, $4::jsonb, null, $5::uuid",
      [
        STAFF_BN.auth,
        STAFF_BN.app,
        deptByKey.RECRUITMENT,
        JSON.stringify({
          asset_id: xferAssetCode,
          asset_code: xferAssetCode,
          from_branch_id: cnBnId,
          to_branch_id: cnHpId,
          to_warehouse_id: hpPhysicalWhId,
          reason: "Tăng cường thiết bị mùa hè cho CN Hải Phòng",
        }),
        cnBnId,
      ],
    );
    let trCur = (
      await svcRpc(client, "approval_submit_request_v1", "$1, $2::uuid, $3::uuid, $4, null", [
        STAFF_BN.auth,
        STAFF_BN.app,
        trDraft.request.request_id,
        trDraft.request.version,
      ])
    ).request;
    for (const actor of [MANAGER_BN, BOD_EXEC]) {
      const det = await svcRpc(client, "approval_get_request_detail_v1", "$1, $2::uuid, $3::uuid", [
        actor.auth,
        actor.app,
        trCur.request_id,
      ]);
      trCur = (
        await svcRpc(
          client,
          "approval_decide_task_v1",
          "$1, $2::uuid, $3::uuid, $4::uuid, $5, 'APPROVE', 'Đồng ý điều chuyển', null, '{}'::jsonb",
          [actor.auth, actor.app, trCur.request_id, det.my_pending_task.task_id, trCur.version],
        )
      ).request;
    }
    assert.equal(trCur.status, "COMPLETED");

    const afterTransfer = await svcRpc(client, "asset_get_detail_v1", "$1::uuid, $2::uuid, $3", [
      FULL_ADMIN.auth,
      FULL_ADMIN.app,
      xferAssetCode,
    ]);
    assert.equal(afterTransfer.asset.branch_id, cnHpId);
    assert.equal(afterTransfer.asset.warehouse_id, hpPhysicalWhId);
    assert.equal(
      afterTransfer.events.some((e) => e.event_kind === "BRANCH_TRANSFERRED"),
      true,
    );

    // ASSET_DISPOSAL with disposal_kind = 'LOST_WRITE_OFF' -> COMPLETED transitions status to 'LOST'
    const dpDraft = await svcRpc(
      client,
      "approval_create_or_update_request_v1",
      "$1, $2::uuid, null::uuid, null::integer, 'ASSET_DISPOSAL', 'Báo mất quạt khi vận chuyển', null, $3::uuid, 0, null, $4::jsonb, null, $5::uuid",
      [
        STAFF_OUTSIDER.auth,
        STAFF_OUTSIDER.app,
        deptByKey.RECRUITMENT,
        JSON.stringify({
          asset_id: xferAssetId,
          asset_code: xferAssetCode,
          disposal_kind: "LOST_WRITE_OFF",
          reason: "Thất lạc khi chuyển kho",
        }),
        cnHpId,
      ],
    );
    let dpCur = (
      await svcRpc(client, "approval_submit_request_v1", "$1, $2::uuid, $3::uuid, $4, null", [
        STAFF_OUTSIDER.auth,
        STAFF_OUTSIDER.app,
        dpDraft.request.request_id,
        dpDraft.request.version,
      ])
    ).request;
    for (const actor of [FULL_ADMIN, BOD_EXEC]) {
      const det = await svcRpc(client, "approval_get_request_detail_v1", "$1, $2::uuid, $3::uuid", [
        actor.auth,
        actor.app,
        dpCur.request_id,
      ]);
      dpCur = (
        await svcRpc(
          client,
          "approval_decide_task_v1",
          "$1, $2::uuid, $3::uuid, $4::uuid, $5, 'APPROVE', 'Xác nhận ghi giảm', null, '{}'::jsonb",
          [actor.auth, actor.app, dpCur.request_id, det.my_pending_task.task_id, dpCur.version],
        )
      ).request;
    }
    assert.equal(dpCur.status, "COMPLETED");

    const afterDisposal = await svcRpc(client, "asset_get_detail_v1", "$1::uuid, $2::uuid, $3", [
      FULL_ADMIN.auth,
      FULL_ADMIN.app,
      xferAssetId,
    ]);
    assert.equal(afterDisposal.asset.status, "LOST");
    assert.equal(afterDisposal.asset.available_quantity, 0);
    assert.equal(
      afterDisposal.events.some((e) => e.event_kind === "DISPOSAL_APPROVED"),
      true,
    );
  });

  it("3. blocks raw secrets (PEM private key, ghp_*, sk-*, JWT eyJ*) with 22023 ASSET_SECRET_FORBIDDEN in RPCs & DB triggers", async () => {
    const secretPayloads = [
      "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSj",
      "ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789",
      "sk-live-abcdefghijklmnopqrstuvwxyz012345",
      "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyLTEyMyJ9.c2lnbmF0dXJlX3Rva2VuXzEyMzQ1",
    ];
    for (const secret of secretPayloads) {
      await assert.rejects(
        svcRpc(client, "asset_upsert_v1", "$1::uuid, $2::uuid, $3::jsonb, $4::uuid", [
          FULL_ADMIN.auth,
          FULL_ADMIN.app,
          JSON.stringify({
            branch_id: hoBranchId,
            warehouse_id: hoDigitalWhId,
            asset_class: "INTANGIBLE",
            tracking_mode: "SERIALIZED",
            cost_category_code: "SOFTWARE_LICENSE",
            display_name: "Key test",
            credential_vault_ref: secret,
          }),
          nextUuid(),
        ]),
        (err) => err?.code === "22023" && /ASSET_SECRET_FORBIDDEN/.test(err.message),
      );
    }

    // Direct SQL INSERT bypassing RPC must also be blocked by trigger
    await assert.rejects(
      client.query(
        `insert into public.company_assets (
           asset_code, branch_id, warehouse_id, asset_class, tracking_mode, cost_category_code,
           display_name, description, status, total_quantity, available_quantity,
           created_by_user_id, updated_by_user_id
         ) values (
           'BQ-2026-9999', $1::uuid, $2::uuid, 'INTANGIBLE', 'SERIALIZED', 'SOFTWARE_LICENSE',
           'Bypass test', 'token sk-proj-1234567890abcdefghij123456', 'IN_STOCK', 1, 1,
           $3::uuid, $3::uuid
         )`,
        [hoBranchId, hoDigitalWhId, FULL_ADMIN.app],
      ),
      (err) => err?.code === "22023" && /ASSET_SECRET_FORBIDDEN/.test(err.message),
    );
  });

  it("4. runs Phase 3 e2e: 1-step Approval Intake + atomic handover, employee acknowledge, BULK CCDC partial custody, SIM/Intangible renewal, QR stocktake, person holdings & attachments", async () => {
    // Disbursed PROCUREMENT_EXPENSE with 3 lines: PHYSICAL_ASSET, INTANGIBLE_ASSET, CONSUMABLE_OR_SERVICE
    const procDraft = await svcRpc(
      client,
      "approval_create_or_update_request_v1",
      "$1, $2::uuid, null::uuid, null::integer, 'PROCUREMENT_EXPENSE', 'Mua Laptop, Tên miền & Giấy in T12', null, $3::uuid, 21500000, 'luxshare-bn', $4::jsonb, null, $5::uuid",
      [
        STAFF_BN.auth,
        STAFF_BN.app,
        deptByKey.RECRUITMENT,
        JSON.stringify({
          items: [
            {
              name: "Laptop Lenovo ThinkPad E14",
              quantity: 1,
              unit_price_vnd: 18000000,
              item_kind: "PHYSICAL_ASSET",
              cost_category_code: "IT_HARDWARE",
              warehouse_id: bnPhysicalWhId,
              intended_recipient_person_id: STAFF_BN.personId,
            },
            {
              name: "Tên miền tuyendung-bn.vn (1 năm)",
              quantity: 1,
              unit_price_vnd: 2500000,
              item_kind: "INTANGIBLE_ASSET",
              cost_category_code: "DOMAIN_HOSTING",
              warehouse_id: bnDigitalWhId,
            },
            {
              name: "Giấy in văn phòng A4",
              quantity: 10,
              unit_price_vnd: 100000,
              item_kind: "CONSUMABLE_OR_SERVICE",
              cost_category_code: "STATIONERY",
            },
          ],
        }),
        cnBnId,
      ],
    );
    let cur = (
      await svcRpc(client, "approval_submit_request_v1", "$1, $2::uuid, $3::uuid, $4, null", [
        STAFF_BN.auth,
        STAFF_BN.app,
        procDraft.request.request_id,
        procDraft.request.version,
      ])
    ).request;
    for (const [actor, action, payload] of [
      [MANAGER_BN, "APPROVE", {}],
      [FULL_ADMIN, "APPROVE", {}],
      [BOD_EXEC, "APPROVE", {}],
      [FINANCE_VIEWER, "DISBURSE", { disbursed_amount_vnd: 21500000, early_close_on_disburse: true }],
    ]) {
      const det = await svcRpc(client, "approval_get_request_detail_v1", "$1, $2::uuid, $3::uuid", [
        actor.auth,
        actor.app,
        cur.request_id,
      ]);
      cur = (
        await svcRpc(
          client,
          "approval_decide_task_v1",
          "$1, $2::uuid, $3::uuid, $4::uuid, $5, $6, 'OK', null, $7::jsonb",
          [actor.auth, actor.app, cur.request_id, det.my_pending_task.task_id, cur.version, action, JSON.stringify(payload)],
        )
      ).request;
    }
    assert.equal(cur.status, "COMPLETED");

    // Pending intakes returns ONLY line 0 (PHYSICAL_ASSET) & line 1 (INTANGIBLE_ASSET), skipping line 2 (CONSUMABLE_OR_SERVICE)
    const pendingBefore = await svcRpc(
      client,
      "asset_list_pending_intakes_v1",
      "$1::uuid, $2::uuid, $3::uuid",
      [CUSTODIAN_BN.auth, CUSTODIAN_BN.app, cnBnId],
    );
    const forReq = pendingBefore.items.filter((i) => i.request_id === cur.request_id);
    assert.deepEqual(
      forReq.map((i) => i.line_index),
      [0, 1],
    );

    // 1-step intake line 0 (Laptop) + atomic handover to STAFF_BN.personId
    const intakeIdem = nextUuid();
    const {
      rows: [expDt],
    } = await client.query(`
      select ((clock_timestamp() at time zone 'Asia/Ho_Chi_Minh')::date + 30)::text as warranty_30d,
             ((clock_timestamp() at time zone 'Asia/Ho_Chi_Minh')::date + 1)::text as expires_1d
    `);
    const intakePayload = {
      request_id: cur.request_id,
      line_index: 0,
      warehouse_id: bnPhysicalWhId,
      tracking_mode: "SERIALIZED",
      quantity: 1,
      serial_or_imei: "SN-LENOVO-BN-001",
      warranty_expires_on: expDt.warranty_30d,
      assign_to_person_id: STAFF_BN.personId,
      assigned_quantity: 1,
      handover_note: "Giao laptop phục vụ tuyển dụng CN Bắc Ninh",
    };
    const intake1 = await svcRpc(
      client,
      "asset_intake_from_approval_v1",
      "$1::uuid, $2::uuid, $3::jsonb, $4::uuid",
      [CUSTODIAN_BN.auth, CUSTODIAN_BN.app, JSON.stringify(intakePayload), intakeIdem],
    );
    assert.equal(intake1.replayed, false);
    assert.match(intake1.asset.asset_code, /^TS-\d{4}-\d{4}$/);
    assert.equal(intake1.asset.status, "IN_USE");
    assert.equal(intake1.asset.available_quantity, 0);
    assert.ok(intake1.holding_id);

    // Replay same idempotency_key -> replayed: true
    const intakeReplay = await svcRpc(
      client,
      "asset_intake_from_approval_v1",
      "$1::uuid, $2::uuid, $3::jsonb, $4::uuid",
      [CUSTODIAN_BN.auth, CUSTODIAN_BN.app, JSON.stringify(intakePayload), intakeIdem],
    );
    assert.equal(intakeReplay.replayed, true);

    // Duplicate intake on (request_id, line_index = 0) with new key -> PT409 ASSET_INTAKE_ALREADY_RECORDED
    await assert.rejects(
      svcRpc(
        client,
        "asset_intake_from_approval_v1",
        "$1::uuid, $2::uuid, $3::jsonb, $4::uuid",
        [CUSTODIAN_BN.auth, CUSTODIAN_BN.app, JSON.stringify(intakePayload), nextUuid()],
      ),
      (err) => err?.code === "PT409" && /ASSET_INTAKE_ALREADY_RECORDED/.test(err.message),
    );

    // Intake line 1 (Intangible domain) -> generates BQ-YYYY-NNNN & expires in 1 day (for Phase 5 scanner)
    const intakeDomain = await svcRpc(
      client,
      "asset_intake_from_approval_v1",
      "$1::uuid, $2::uuid, $3::jsonb, $4::uuid",
      [
        CUSTODIAN_BN.auth,
        CUSTODIAN_BN.app,
        JSON.stringify({
          request_id: cur.request_id,
          line_index: 1,
          warehouse_id: bnDigitalWhId,
          tracking_mode: "SERIALIZED",
          quantity: 1,
          account_identifier: "admin@tuyendung-bn.vn",
          credential_vault_ref: "Vault: Bitwarden/BN/domain-tuyendung-bn",
          expires_on: expDt.expires_1d,
        }),
        nextUuid(),
      ],
    );
    assert.match(intakeDomain.asset.asset_code, /^BQ-\d{4}-\d{4}$/);

    // Holder employee (STAFF_BN) acknowledges receipt; outsider blocked 42501; stale version fails 40001
    await assert.rejects(
      svcRpc(
        client,
        "asset_acknowledge_holding_v1",
        "$1::uuid, $2::uuid, $3::uuid, 1, $4::uuid",
        [STAFF_OUTSIDER.auth, STAFF_OUTSIDER.app, intake1.holding_id, nextUuid()],
      ),
      (err) => err?.code === "42501",
    );
    const ackOk = await svcRpc(
      client,
      "asset_acknowledge_holding_v1",
      "$1::uuid, $2::uuid, $3::uuid, 1, $4::uuid",
      [STAFF_BN.auth, STAFF_BN.app, intake1.holding_id, nextUuid()],
    );
    assert.ok(ackOk.acknowledged_at);
    assert.equal(ackOk.version, 2);

    await assert.rejects(
      svcRpc(
        client,
        "asset_acknowledge_holding_v1",
        "$1::uuid, $2::uuid, $3::uuid, 1, $4::uuid",
        [STAFF_BN.auth, STAFF_BN.app, intake1.holding_id, nextUuid()],
      ),
      (err) => err?.code === "40001",
    );

    // Person holdings: null -> own profile; HR/Admin/Branch Manager can read STAFF_BN; outsider blocked 42501
    const ownHoldings = await svcRpc(
      client,
      "asset_list_person_holdings_v1",
      "$1::uuid, $2::uuid, null::uuid",
      [STAFF_BN.auth, STAFF_BN.app],
    );
    assert.equal(ownHoldings.summary.active_count, 1);
    const mgrViewHoldings = await svcRpc(
      client,
      "asset_list_person_holdings_v1",
      "$1::uuid, $2::uuid, $3::uuid",
      [MANAGER_BN.auth, MANAGER_BN.app, STAFF_BN.personId],
    );
    assert.equal(mgrViewHoldings.summary.active_count, 1);
    await assert.rejects(
      svcRpc(
        client,
        "asset_list_person_holdings_v1",
        "$1::uuid, $2::uuid, $3::uuid",
        [STAFF_OUTSIDER.auth, STAFF_OUTSIDER.app, STAFF_BN.personId],
      ),
      (err) => err?.code === "42501",
    );

    // BULK CCDC (20 uniforms, created by FULL_ADMIN opening balance) + partial assign (5 + 15) + partial return (GOOD vs CONSUMED)
    const bulkCreated = await svcRpc(
      client,
      "asset_upsert_v1",
      "$1::uuid, $2::uuid, $3::jsonb, $4::uuid",
      [
        FULL_ADMIN.auth,
        FULL_ADMIN.app,
        JSON.stringify({
          branch_id: cnBnId,
          warehouse_id: bnPhysicalWhId,
          asset_class: "PHYSICAL",
          tracking_mode: "BULK",
          cost_category_code: "UNIFORM_PPE",
          display_name: "Áo khoác đồng phục mùa đông",
          total_quantity: 20,
          purchase_cost_vnd: 5000000,
        }),
        nextUuid(),
      ],
    );
    // Branch Manager cannot increase total_quantity of an existing BULK asset via upsert (42501 ASSET_FORBIDDEN),
    // but CAN update descriptive metadata without changing total_quantity.
    await assert.rejects(
      svcRpc(
        client,
        "asset_upsert_v1",
        "$1::uuid, $2::uuid, $3::jsonb, $4::uuid",
        [
          MANAGER_BN.auth,
          MANAGER_BN.app,
          JSON.stringify({
            asset_id: bulkCreated.asset.asset_id,
            expected_version: bulkCreated.asset.version,
            total_quantity: 25,
          }),
          nextUuid(),
        ],
      ),
      (err) => err?.code === "42501" && /ASSET_FORBIDDEN/.test(err.message),
    );
    const mgrMetaUpdate = await svcRpc(
      client,
      "asset_upsert_v1",
      "$1::uuid, $2::uuid, $3::jsonb, $4::uuid",
      [
        MANAGER_BN.auth,
        MANAGER_BN.app,
        JSON.stringify({
          asset_id: bulkCreated.asset.asset_id,
          expected_version: bulkCreated.asset.version,
          vendor_name: "Xưởng may Bắc Ninh",
        }),
        nextUuid(),
      ],
    );
    assert.equal(mgrMetaUpdate.asset.total_quantity, 20);
    assert.equal(mgrMetaUpdate.asset.version, bulkCreated.asset.version + 1);
    const bulkId = bulkCreated.asset.asset_id;
    assert.equal(bulkCreated.asset.available_quantity, 20);

    const h1 = await svcRpc(
      client,
      "asset_assign_to_person_v1",
      "$1::uuid, $2::uuid, $3::jsonb, $4::uuid",
      [
        CUSTODIAN_BN.auth,
        CUSTODIAN_BN.app,
        JSON.stringify({ asset_id: bulkId, holder_person_id: STAFF_BN.personId, assigned_quantity: 5 }),
        nextUuid(),
      ],
    );
    assert.equal(h1.asset.available_quantity, 15);
    assert.equal(h1.asset.status, "IN_STOCK");

    // Stale expected_version on asset_assign_to_person_v1 rejects with 40001 VERSION_CONFLICT
    await assert.rejects(
      svcRpc(
        client,
        "asset_assign_to_person_v1",
        "$1::uuid, $2::uuid, $3::jsonb, $4::uuid",
        [
          CUSTODIAN_BN.auth,
          CUSTODIAN_BN.app,
          JSON.stringify({
            asset_id: bulkId,
            holder_person_id: CUSTODIAN_BN.personId,
            assigned_quantity: 15,
            expected_version: 1,
          }),
          nextUuid(),
        ],
      ),
      (err) => err?.code === "40001" && /VERSION_CONFLICT/.test(err.message),
    );

    // Seed attachments on shared BULK asset: GENERAL, INVOICE, coworker HANDOVER_DOC, and STAFF_BN's own HANDOVER_DOC
    const generalAttId = nextUuid();
    const invoiceAttId = nextUuid();
    const coworkerHandoverAttId = nextUuid();
    const ownHandoverAttId = nextUuid();
    for (const [aid, cat, title, fn] of [
      [generalAttId, "GENERAL", "Hướng dẫn bảo quản áo", "guide.webp"],
      [invoiceAttId, "INVOICE", "Hóa đơn VAT lô áo", "invoice.pdf"],
      [coworkerHandoverAttId, "HANDOVER_DOC", "Biên bản giao Thủ kho", "handover-cust.pdf"],
      [ownHandoverAttId, "HANDOVER_DOC", "Biên bản giao NV Bắc Ninh", "handover-staff.pdf"],
    ]) {
      const mime = fn.endsWith(".pdf") ? "application/pdf" : "image/webp";
      await svcRpc(
        client,
        "asset_create_attachment_v1",
        "$1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, $6, $7, $8, $9, 2048, $10, $11::uuid, $12",
        [
          CUSTODIAN_BN.auth,
          CUSTODIAN_BN.app,
          bulkId,
          aid,
          cat,
          title,
          fn,
          `dev/company-attachments/asset/${fn}`,
          mime,
          sha256Hex(fn),
          nextUuid(),
          sha256Hex(`fp-${fn}`),
        ],
      );
    }
    await client.query(
      `update public.company_asset_holdings set attachment_id = $1::uuid where holding_id = $2::uuid`,
      [ownHandoverAttId, h1.holding_id],
    );

    const h2 = await svcRpc(
      client,
      "asset_assign_to_person_v1",
      "$1::uuid, $2::uuid, $3::jsonb, $4::uuid",
      [
        CUSTODIAN_BN.auth,
        CUSTODIAN_BN.app,
        JSON.stringify({
          asset_id: bulkId,
          holder_person_id: CUSTODIAN_BN.personId,
          assigned_quantity: 15,
          attachment_id: coworkerHandoverAttId,
          expected_version: h1.asset.version,
        }),
        nextUuid(),
      ],
    );
    assert.equal(h2.asset.available_quantity, 0);
    assert.equal(h2.asset.status, "IN_USE");

    // Shared BULK co-holder isolation: STAFF_BN sees ONLY own entry in active_holders & active_holdings,
    // cannot search by coworker name in MY_HOLDINGS, and sees ONLY GENERAL + own HANDOVER_DOC (never INVOICE or coworker HANDOVER_DOC)
    const staffMyList = await svcRpc(
      client,
      "asset_list_v1",
      "$1::uuid, $2::uuid, $3::jsonb",
      [STAFF_BN.auth, STAFF_BN.app, JSON.stringify({ scope: "MY_HOLDINGS" })],
    );
    const bulkInMyList = staffMyList.items.find((i) => i.asset_id === bulkId);
    assert.ok(bulkInMyList);
    assert.deepEqual(
      bulkInMyList.active_holders.map((ah) => ah.holder_person_id),
      [STAFF_BN.personId],
      "MY_HOLDINGS must strip coworker active_holders on shared BULK assets",
    );

    const staffDetailOnBulk = await svcRpc(
      client,
      "asset_get_detail_v1",
      "$1::uuid, $2::uuid, $3",
      [STAFF_BN.auth, STAFF_BN.app, bulkId],
    );
    assert.deepEqual(
      staffDetailOnBulk.asset.active_holders.map((ah) => ah.holder_person_id),
      [STAFF_BN.personId],
      "asset_get_detail_v1 must strip coworker active_holders for regular staff",
    );
    assert.deepEqual(
      staffDetailOnBulk.active_holdings.map((ah) => ah.holder_person_id),
      [STAFF_BN.personId],
    );
    assert.deepEqual(
      new Set(staffDetailOnBulk.attachments.map((a) => a.attachment_id)),
      new Set([generalAttId, ownHandoverAttId]),
      "regular staff sees only general/photo/warranty + own active holding attachment",
    );

    const staffOwnAttAccess = await svcRpc(
      client,
      "asset_get_attachment_access_v1",
      "$1::uuid, $2::uuid, $3, $4::uuid",
      [STAFF_BN.auth, STAFF_BN.app, bulkId, ownHandoverAttId],
    );
    assert.equal(staffOwnAttAccess.attachment_id, ownHandoverAttId);

    for (const forbiddenAttId of [invoiceAttId, coworkerHandoverAttId]) {
      await assert.rejects(
        svcRpc(
          client,
          "asset_get_attachment_access_v1",
          "$1::uuid, $2::uuid, $3, $4::uuid",
          [STAFF_BN.auth, STAFF_BN.app, bulkId, forbiddenAttId],
        ),
        (err) => err?.code === "42501" && /ASSET_FORBIDDEN/.test(err.message),
      );
    }

    // Return h1 as GOOD -> restores 5 available_quantity -> IN_STOCK; post-return STAFF_BN is immediately blocked 42501!
    const ret1 = await svcRpc(
      client,
      "asset_return_holding_v1",
      "$1::uuid, $2::uuid, $3::jsonb, $4::uuid",
      [
        CUSTODIAN_BN.auth,
        CUSTODIAN_BN.app,
        JSON.stringify({
          asset_id: bulkId,
          holding_id: h1.holding_id,
          expected_version: 1,
          return_condition: "GOOD",
          returned_to_warehouse_id: bnPhysicalWhId,
        }),
        nextUuid(),
      ],
    );
    assert.equal(ret1.asset.available_quantity, 5);
    assert.equal(ret1.asset.total_quantity, 20);
    assert.equal(ret1.asset.status, "IN_STOCK");

    await assert.rejects(
      svcRpc(client, "asset_get_detail_v1", "$1::uuid, $2::uuid, $3", [
        STAFF_BN.auth,
        STAFF_BN.app,
        bulkId,
      ]),
      (err) => err?.code === "42501" && /ASSET_FORBIDDEN/.test(err.message),
    );
    await assert.rejects(
      svcRpc(client, "asset_get_attachment_access_v1", "$1::uuid, $2::uuid, $3, $4::uuid", [
        STAFF_BN.auth,
        STAFF_BN.app,
        bulkId,
        ownHandoverAttId,
      ]),
      (err) => err?.code === "42501" && /ASSET_FORBIDDEN/.test(err.message),
    );

    // Clean up test attachments before single-attachment assertion below
    for (const [idx, aid] of [generalAttId, invoiceAttId, coworkerHandoverAttId, ownHandoverAttId].entries()) {
      await svcRpc(
        client,
        "asset_delete_attachment_v1",
        "$1::uuid, $2::uuid, $3, $4::uuid, $5::uuid, $6",
        [CUSTODIAN_BN.auth, CUSTODIAN_BN.app, bulkId, aid, nextUuid(), sha256Hex(`cleanup-att-${idx}`)],
      );
    }

    const ret2 = await svcRpc(
      client,
      "asset_return_holding_v1",
      "$1::uuid, $2::uuid, $3::jsonb, $4::uuid",
      [
        CUSTODIAN_BN.auth,
        CUSTODIAN_BN.app,
        JSON.stringify({
          asset_id: bulkId,
          holding_id: h2.holding_id,
          expected_version: 1,
          return_condition: "CONSUMED",
        }),
        nextUuid(),
      ],
    );
    assert.equal(ret2.asset.total_quantity, 5);
    assert.equal(ret2.asset.available_quantity, 5);

    // QR Stocktake + Attachment CRUD (STOCKTAKE_PHOTO)
    const stockRes = await svcRpc(
      client,
      "asset_verify_stocktake_v1",
      "$1::uuid, $2::uuid, $3::uuid, 'Đã quét QR kiểm kê đủ 5 áo tại kho BN', $4::uuid",
      [CUSTODIAN_BN.auth, CUSTODIAN_BN.app, bulkId, nextUuid()],
    );
    assert.ok(stockRes.asset.last_stocktake_at);

    const attId = nextUuid();
    const createdAtt = await svcRpc(
      client,
      "asset_create_attachment_v1",
      "$1::uuid, $2::uuid, $3::uuid, $4::uuid, 'STOCKTAKE_PHOTO', 'Ảnh kiểm kê', 'stock.webp', 'dev/company-attachments/asset/stock.webp', 'image/webp', 4096, $5, $6::uuid, $7",
      [
        CUSTODIAN_BN.auth,
        CUSTODIAN_BN.app,
        bulkId,
        attId,
        sha256Hex("webp-bytes"),
        nextUuid(),
        sha256Hex("att-fp"),
      ],
    );
    assert.equal(createdAtt.replayed, false);
    const attList = await svcRpc(client, "asset_list_attachments_v1", "$1::uuid, $2::uuid, $3", [
      CUSTODIAN_BN.auth,
      CUSTODIAN_BN.app,
      bulkCreated.asset.asset_code,
    ]);
    assert.equal((attList.attachments ?? attList.items ?? []).length, 1);

    const delAtt = await svcRpc(
      client,
      "asset_delete_attachment_v1",
      "$1::uuid, $2::uuid, $3, $4::uuid, $5::uuid, $6",
      [CUSTODIAN_BN.auth, CUSTODIAN_BN.app, bulkCreated.asset.asset_code, attId, nextUuid(), sha256Hex("del-att")],
    );
    assert.equal(delAtt.replayed, false);

    // Also seed a KITCHEN_APPLIANCE stock item at HO so Phase 4 Warehouse Stock Match finds HO stock!
    await svcRpc(
      client,
      "asset_upsert_v1",
      "$1::uuid, $2::uuid, $3::jsonb, $4::uuid",
      [
        FULL_ADMIN.auth,
        FULL_ADMIN.app,
        JSON.stringify({
          branch_id: hoBranchId,
          warehouse_id: hoPhysicalWhId,
          asset_class: "PHYSICAL",
          tracking_mode: "BULK",
          cost_category_code: "KITCHEN_APPLIANCE",
          display_name: "Nồi cơm điện Sharp dự phòng tại HO",
          total_quantity: 3,
        }),
        nextUuid(),
      ],
    );
  });

  it("5. enforces Phase 4 Branch Finance P&L, 3-tier SQL column slicing, Vendor reconciliation, Copy-Recurring, Spend Context & Vietnamese Duplicate Detector", async () => {
    // Seed vendor_finance_entries on 'luxshare-bn' (CN-BN01) AND 'unassigned-prj' (NULL branch),
    // including PAYMENT_RECORDED to verify zero double-counting of incurred vendor worker cost!
    await svcRpc(
      client,
      "direct_entry_create_vendor",
      "$1::uuid, $2::uuid, 0, 'NCC_P25', 'Vendor P25', '2025-01-01'::date, 'Seed vendor', 'p25-v1', null, null",
      [FULL_ADMIN.auth, FULL_ADMIN.app],
    );
    const {
      rows: [vRow],
    } = await client.query(`select vendor_id from public.vendors where vendor_id = 'NCC_P25'`);
    assert.ok(vRow?.vendor_id);

    await svcRpc(
      client,
      "org_department_assign_accounting_member",
      "$1::uuid, $2::uuid, $3::uuid, 0, $4::date, 'Assign FINANCE_VIEWER as accountant', $5::uuid, $6",
      [FULL_ADMIN.auth, FULL_ADMIN.app, FINANCE_VIEWER.app, TODAY_VN, nextUuid(), sha256Hex("acct-mem-fin")],
    );
    for (const prj of ["luxshare-bn", "unassigned-prj"]) {
      await svcRpc(
        client,
        "vendor_finance_assign_project_accountant_admin",
        "$1::uuid, $2::uuid, $3, $4::uuid, 0, $5::date, 'Seed project accountant', $6::uuid, $7",
        [FULL_ADMIN.auth, FULL_ADMIN.app, prj, FINANCE_VIEWER.app, TODAY_VN, nextUuid(), sha256Hex(`pa-${prj}`)],
      );
    }
    await svcRpc(
      client,
      "vendor_finance_record_entry",
      "$1::uuid, $2::uuid, $3, 'luxshare-bn', 'SEASONAL', 'PAYROLL_RECORDED', '40000000', $4::date, 'Công nhân T12 BN', $5::uuid, $6",
      [FULL_ADMIN.auth, FULL_ADMIN.app, vRow.vendor_id, TODAY_VN, nextUuid(), sha256Hex("vf-bn-1")],
    );
    await svcRpc(
      client,
      "vendor_finance_record_entry",
      "$1::uuid, $2::uuid, $3, 'luxshare-bn', 'SEASONAL', 'PAYMENT_RECORDED', '25000000', $4::date, 'Thanh toán đợt 1 (không tính trùng chi phí)', $5::uuid, $6",
      [FULL_ADMIN.auth, FULL_ADMIN.app, vRow.vendor_id, TODAY_VN, nextUuid(), sha256Hex("vf-bn-pay")],
    );
    await svcRpc(
      client,
      "vendor_finance_record_entry",
      "$1::uuid, $2::uuid, $3, 'unassigned-prj', 'SEASONAL', 'DEBT_RECORDED', '12000000', $4::date, 'Công nợ dự án chưa gán CN', $5::uuid, $6",
      [FULL_ADMIN.auth, FULL_ADMIN.app, vRow.vendor_id, TODAY_VN, nextUuid(), sha256Hex("vf-unassigned")],
    );

    // Save period plans for HO & CN-BN01
    await svcRpc(
      client,
      "branch_finance_save_period_plan_v1",
      "$1::uuid, $2::uuid, $3::jsonb, $4::uuid",
      [
        FINANCE_VIEWER.auth,
        FINANCE_VIEWER.app,
        JSON.stringify({
          branch_id: hoBranchId,
          period_month: CURRENT_PERIOD,
          revenue_expected_vnd: 0,
          opex_budget_vnd: 60000000,
          status: "OPEN",
        }),
        nextUuid(),
      ],
    );
    await svcRpc(
      client,
      "branch_finance_save_period_plan_v1",
      "$1::uuid, $2::uuid, $3::jsonb, $4::uuid",
      [
        FINANCE_VIEWER.auth,
        FINANCE_VIEWER.app,
        JSON.stringify({
          branch_id: cnBnId,
          period_month: CURRENT_PERIOD,
          revenue_expected_vnd: 250000000,
          opex_budget_vnd: 50000000,
          status: "OPEN",
          notes: "Ghi chú nhạy cảm nội bộ BoD",
        }),
        nextUuid(),
      ],
    );

    // Previous-month recurring OPEX -> copy_recurring_from_prev copies it + auto-adds RENT_FACILITY lease rent
    await svcRpc(
      client,
      "branch_finance_create_entry_v1",
      "$1::uuid, $2::uuid, $3::jsonb, $4::uuid",
      [
        FINANCE_VIEWER.auth,
        FINANCE_VIEWER.app,
        JSON.stringify({
          branch_id: cnBnId,
          period_month: PREV_PERIOD,
          line_kind: "OPEX_RECURRING",
          cost_category_code: "UTILITIES",
          amount_vnd: 3200000,
          description: "Internet cáp quang FPT CN Bắc Ninh",
          occurred_on: `${PREV_PERIOD}-05`,
        }),
        nextUuid(),
      ],
    );
    const copied = await svcRpc(
      client,
      "branch_finance_copy_recurring_from_prev_v1",
      "$1::uuid, $2::uuid, $3::jsonb, $4::uuid",
      [
        FINANCE_VIEWER.auth,
        FINANCE_VIEWER.app,
        JSON.stringify({
          branch_id: cnBnId,
          period_month: CURRENT_PERIOD,
          include_lease_rent: true,
        }),
        nextUuid(),
      ],
    );
    assert.equal(copied.copied_count >= 1, true);

    // Revenue, Staff Payroll, and HO OPEX entries in CURRENT_PERIOD
    await svcRpc(
      client,
      "branch_finance_create_entry_v1",
      "$1::uuid, $2::uuid, $3::jsonb, $4::uuid",
      [
        FINANCE_VIEWER.auth,
        FINANCE_VIEWER.app,
        JSON.stringify({
          branch_id: cnBnId,
          period_month: CURRENT_PERIOD,
          project_id: "luxshare-bn",
          line_kind: "REVENUE_ACTUAL",
          cost_category_code: "OTHER",
          amount_vnd: 200000000,
          description: "Doanh thu dịch vụ Luxshare kỳ T12",
          occurred_on: TODAY_VN,
        }),
        nextUuid(),
      ],
    );
    await svcRpc(
      client,
      "branch_finance_create_entry_v1",
      "$1::uuid, $2::uuid, $3::jsonb, $4::uuid",
      [
        FINANCE_VIEWER.auth,
        FINANCE_VIEWER.app,
        JSON.stringify({
          branch_id: cnBnId,
          period_month: CURRENT_PERIOD,
          line_kind: "STAFF_PAYROLL",
          cost_category_code: "OTHER",
          amount_vnd: 35000000,
          description: "Quỹ lương nhân sự vận hành CN Bắc Ninh",
          occurred_on: TODAY_VN,
        }),
        nextUuid(),
      ],
    );
    const toVoid = await svcRpc(
      client,
      "branch_finance_create_entry_v1",
      "$1::uuid, $2::uuid, $3::jsonb, $4::uuid",
      [
        FINANCE_VIEWER.auth,
        FINANCE_VIEWER.app,
        JSON.stringify({
          branch_id: hoBranchId,
          period_month: CURRENT_PERIOD,
          line_kind: "OPEX_ADHOC",
          cost_category_code: "OFFICE_EQUIPMENT",
          amount_vnd: 20000000,
          description: "Chi phí vận hành trụ sở HO",
          occurred_on: TODAY_VN,
        }),
        nextUuid(),
      ],
    );
    assert.ok(toVoid.entry.entry_id);

    // Overview: BoD sees HO % company revenue + CN-BN01 (vendor cost = 40M, NOT 65M!) + UNASSIGNED_PROJECTS (12M)
    const overview = await svcRpc(
      client,
      "branch_finance_list_overview_v1",
      "$1::uuid, $2::uuid, $3",
      [BOD_EXEC.auth, BOD_EXEC.app, CURRENT_PERIOD],
    );
    const ovHo = overview.rows.find((r) => r.branch_kind === "HO");
    const ovBn = overview.rows.find((r) => r.branch_id === cnBnId);
    const ovUnassigned = overview.rows.find((r) => r.branch_code === "UNASSIGNED_PROJECTS");
    assert.equal(Number(ovBn.worker_payroll_vendor_vnd), 40000000, "PAYMENT_RECORDED must NOT double-count incurred vendor cost");
    assert.equal(Number(ovUnassigned.worker_payroll_vendor_vnd), 12000000, "UNASSIGNED_PROJECTS reconciles null-branch projects 100%");
    assert.equal(Number(ovHo.ho_cost_share_of_company_revenue_pct), 10);
    assert.equal(ovBn.project_count, 1);

    // MANAGER_BN and STAFF_BN MUST be rejected 42501 from company-wide overview!
    for (const denied of [MANAGER_BN, STAFF_BN]) {
      await assert.rejects(
        svcRpc(client, "branch_finance_list_overview_v1", "$1::uuid, $2::uuid, $3", [
          denied.auth,
          denied.app,
          CURRENT_PERIOD,
        ]),
        (err) => err?.code === "42501",
      );
    }

    // 3-Tier SQL Column Slicing on branch_finance_get_period_pnl_v1:
    // BOD_EXEC gets FULL_FINANCE; MANAGER_BN gets BRANCH_OPS with NULL sensitive columns and RENT_FACILITY stripped in SQL!
    const fullPnl = await svcRpc(
      client,
      "branch_finance_get_period_pnl_v1",
      "$1::uuid, $2::uuid, $3::uuid, $4",
      [BOD_EXEC.auth, BOD_EXEC.app, cnBnId, CURRENT_PERIOD],
    );
    assert.equal(fullPnl.access_tier, "FULL_FINANCE");
    assert.equal(Number(fullPnl.summary.revenue_actual_vnd), 200000000);
    assert.equal(Number(fullPnl.summary.staff_payroll_vnd), 35000000);
    assert.equal(Number(fullPnl.summary.lease_monthly_rent_vnd), 15000000);

    const opsPnl = await svcRpc(
      client,
      "branch_finance_get_period_pnl_v1",
      "$1::uuid, $2::uuid, $3::uuid, $4",
      [MANAGER_BN.auth, MANAGER_BN.app, cnBnId, CURRENT_PERIOD],
    );
    assert.equal(opsPnl.access_tier, "BRANCH_OPS");
    assert.equal(opsPnl.plan.revenue_expected_vnd, null);
    assert.equal(opsPnl.plan.notes, "");
    assert.equal(opsPnl.summary.revenue_expected_vnd, null);
    assert.equal(opsPnl.summary.revenue_actual_vnd, null);
    assert.equal(opsPnl.summary.worker_payroll_hrp_vnd, null);
    assert.equal(opsPnl.summary.worker_payroll_vendor_vnd, null);
    assert.equal(opsPnl.summary.staff_payroll_vnd, null);
    assert.equal(opsPnl.summary.lease_monthly_rent_vnd, null);
    assert.equal(opsPnl.summary.gross_margin_vnd, null);
    assert.equal(opsPnl.summary.net_operating_vnd, null);
    assert.equal(opsPnl.summary.net_after_capex_vnd, null);
    assert.equal(
      opsPnl.manual_entries.some(
        (e) =>
          e.cost_category_code === "RENT_FACILITY" ||
          e.line_kind === "REVENUE_ACTUAL" ||
          e.line_kind === "STAFF_PAYROLL",
      ),
      false,
      "BRANCH_OPS SQL must strip RENT_FACILITY, REVENUE_ACTUAL, and STAFF_PAYROLL rows",
    );
    assert.deepEqual(opsPnl.vendor_project_costs, []);
    assert.equal(
      opsPnl.six_month_trend.every((pt) => pt.revenue_vnd === null),
      true,
    );

    // MANAGER_BN blocked 42501 on another branch (CN-HP01)
    await assert.rejects(
      svcRpc(
        client,
        "branch_finance_get_period_pnl_v1",
        "$1::uuid, $2::uuid, $3::uuid, $4",
        [MANAGER_BN.auth, MANAGER_BN.app, cnHpId, CURRENT_PERIOD],
      ),
      (err) => err?.code === "42501",
    );

    // LOCKED period guard blocks create/void on locked month
    await svcRpc(
      client,
      "branch_finance_save_period_plan_v1",
      "$1::uuid, $2::uuid, $3::jsonb, $4::uuid",
      [
        FINANCE_VIEWER.auth,
        FINANCE_VIEWER.app,
        JSON.stringify({
          branch_id: hoBranchId,
          period_month: CURRENT_PERIOD,
          revenue_expected_vnd: 0,
          opex_budget_vnd: 60000000,
          status: "LOCKED",
          expected_version: 1,
        }),
        nextUuid(),
      ],
    );
    await assert.rejects(
      svcRpc(
        client,
        "branch_finance_void_entry_v1",
        "$1::uuid, $2::uuid, $3::jsonb, $4::uuid",
        [
          FINANCE_VIEWER.auth,
          FINANCE_VIEWER.app,
          JSON.stringify({ entry_id: toVoid.entry.entry_id, void_reason: "Thử hủy kỳ đã khóa" }),
          nextUuid(),
        ],
      ),
      (err) => err?.code === "PT409" && /BRANCH_PERIOD_LOCKED/.test(err.message),
    );

    // Approval Spend Context + Warehouse Stock Match + Vietnamese-folded Duplicate Detector:
    // Submit a second KITCHEN_APPLIANCE request ("Mua noi com dien cong nghiep Sharp 10 lit") on CN-BN01!
    const dupDraft = await svcRpc(
      client,
      "approval_create_or_update_request_v1",
      "$1, $2::uuid, null::uuid, null::integer, 'PROCUREMENT_EXPENSE', 'Mua noi com dien cong nghiep Sharp 10 lit', null, $3::uuid, 4600000, null, $4::jsonb, null, $5::uuid",
      [
        STAFF_BN.auth,
        STAFF_BN.app,
        deptByKey.RECRUITMENT,
        JSON.stringify({
          items: [
            {
              name: "Mua noi com dien cong nghiep Sharp 10 lit",
              quantity: 1,
              unit_price_vnd: 4600000,
              item_kind: "PHYSICAL_ASSET",
              cost_category_code: "KITCHEN_APPLIANCE",
            },
          ],
        }),
        cnBnId,
      ],
    );
    await svcRpc(client, "approval_submit_request_v1", "$1, $2::uuid, $3::uuid, $4, null", [
      STAFF_BN.auth,
      STAFF_BN.app,
      dupDraft.request.request_id,
      dupDraft.request.version,
    ]);

    const bodSpendCtx = await svcRpc(
      client,
      "approval_get_branch_spend_context_v1",
      "$1::uuid, $2::uuid, $3::uuid, $4",
      [BOD_EXEC.auth, BOD_EXEC.app, dupDraft.request.request_id, CURRENT_PERIOD],
    );
    assert.equal(bodSpendCtx.access_tier, "FULL_FINANCE");
    assert.equal(Number(bodSpendCtx.what_if.baseline_ceiling_vnd), 200000000, "FULL_FINANCE compares against Revenue");
    assert.equal(
      bodSpendCtx.stock_matches.some((s) => s.cost_category_code === "KITCHEN_APPLIANCE" && s.ho_in_stock_qty >= 3),
      true,
      "Surfaces available KITCHEN_APPLIANCE stock at HO warehouse",
    );
    assert.equal(
      bodSpendCtx.duplicate_alerts.some((a) => a.severity === "HIGH_MATCH" && Number(a.overlap_score) >= 0.6),
      true,
      "12-month Vietnamese-folded duplicate detector flags HIGH_MATCH >= 0.6",
    );

    const mgrSpendCtx = await svcRpc(
      client,
      "approval_get_branch_spend_context_v1",
      "$1::uuid, $2::uuid, $3::uuid, $4",
      [MANAGER_BN.auth, MANAGER_BN.app, dupDraft.request.request_id, CURRENT_PERIOD],
    );
    assert.equal(mgrSpendCtx.access_tier, "BRANCH_OPS");
    assert.equal(Number(mgrSpendCtx.what_if.baseline_ceiling_vnd), 50000000, "BRANCH_OPS compares against OPEX Budget, NEVER leaking Revenue");
  });

  it("6. enforces Phase 5 Fail-Closed Offboarding Asset Guard (RPC + DB trigger + override audit) and Zero-PII Expiration Scanner", async () => {
    // STAFF_BN still holds the ThinkPad E14 laptop from test 4 -> guard returns allowed: false
    const checkBlocked = await svcRpc(
      client,
      "asset_enforce_offboarding_guard_v1",
      "$1::uuid, $2::uuid, $3::uuid, null::uuid, 1, null, 'off-chk-1'",
      [FULL_ADMIN.auth, FULL_ADMIN.app, STAFF_BN.personId],
    );
    assert.equal(checkBlocked.allowed, false);
    assert.equal(checkBlocked.code, "PERSON_HAS_UNRETURNED_ASSETS");
    assert.equal(checkBlocked.unreturned_count, 1);

    // Production offboarding RPC transition ACTIVE -> INACTIVE without override event MUST fail PT409 PERSON_HAS_UNRETURNED_ASSETS
    await assert.rejects(
      svcRpc(
        client,
        "org_department_update_person_admin",
        "$1::uuid, $2::uuid, $3::uuid, 1, $4, $5, '2025-01-01'::date, 'INACTIVE', 'Nghỉ việc T12', $6::uuid, $7",
        [
          FULL_ADMIN.auth,
          FULL_ADMIN.app,
          STAFF_BN.personId,
          STAFF_BN.empCode,
          STAFF_BN.fullName,
          nextUuid(),
          sha256Hex("offboard-no-override"),
        ],
      ),
      (err) => err?.code === "PT409" && /PERSON_HAS_UNRETURNED_ASSETS/.test(err.message),
    );

    // Explicit override reason (>= 5 chars) logs OFFBOARDING_OVERRIDE_LOGGED and unlocks ACTIVE -> INACTIVE
    const checkOverride = await svcRpc(
      client,
      "asset_enforce_offboarding_guard_v1",
      "$1::uuid, $2::uuid, $3::uuid, null::uuid, 1, 'Khấu trừ kỳ lương cuối T12/2026', 'off-ovr-1'",
      [FULL_ADMIN.auth, FULL_ADMIN.app, STAFF_BN.personId],
    );
    assert.equal(checkOverride.allowed, true);
    assert.equal(checkOverride.override_logged, true);

    const deactivatedPerson = await svcRpc(
      client,
      "org_department_update_person_admin",
      "$1::uuid, $2::uuid, $3::uuid, 1, $4, $5, '2025-01-01'::date, 'INACTIVE', 'Nghỉ việc T12', $6::uuid, $7",
      [
        FULL_ADMIN.auth,
        FULL_ADMIN.app,
        STAFF_BN.personId,
        STAFF_BN.empCode,
        STAFF_BN.fullName,
        nextUuid(),
        sha256Hex("offboard-with-override"),
      ],
    );
    assert.equal(deactivatedPerson.person.status, "INACTIVE");
    const {
      rows: [evCnt],
    } = await client.query(
      `select count(*)::int as cnt
         from public.company_asset_events
        where event_kind = 'OFFBOARDING_OVERRIDE_LOGGED'
          and (payload_json->>'person_id') = $1`,
      [STAFF_BN.personId],
    );
    assert.equal(evCnt.cnt, 1);

    // Phase 5 Expiration Scanner returns upcoming Branch Lease Expiry (14d), Rent Due (7d), Warranty (30d), Intangible (1d) with 0 PII
    const scan = await svcRpc(
      client,
      "branch_and_asset_scan_expirations_v1",
      "array[30, 14, 7, 1]::integer[], 200",
      [],
    );
    assert.ok(scan.total_count >= 4, `Expected >= 4 expiration alerts, got ${scan.total_count}`);
    const kinds = new Set(scan.items.map((i) => i.alert_kind));
    assert.equal(kinds.has("BRANCH_LEASE_EXPIRY"), true);
    assert.equal(kinds.has("BRANCH_RENT_DUE"), true);
    assert.equal(kinds.has("ASSET_WARRANTY_EXPIRY"), true);
    assert.equal(kinds.has("INTANGIBLE_ASSET_EXPIRY"), true);

    const serializedScan = JSON.stringify(scan);
    assert.equal(/credential_vault_ref|national_id|bank_account/i.test(serializedScan), false);
  });

  it("7. verifies Migration #386 bidirectional handover notifications, active holdings directory, bulk quick stocktake, and procurement auto-skip self-approver", async () => {
    // A. Create a new asset and assign to CUSTODIAN_BN -> creates unread ASSET_HANDOVER_PENDING notification
    const created = await svcRpc(
      client,
      "asset_upsert_v1",
      "$1::uuid, $2::uuid, $3::jsonb, $4::uuid",
      [
        FULL_ADMIN.auth,
        FULL_ADMIN.app,
        JSON.stringify({
          branch_id: cnBnId,
          warehouse_id: bnPhysicalWhId,
          asset_class: "PHYSICAL",
          tracking_mode: "SERIALIZED",
          cost_category_code: "IT_HARDWARE",
          display_name: "Máy in hóa đơn Epson TM-T82",
          purchase_cost_vnd: 4200000,
          serial_or_imei: "EPSON-2026-0099",
        }),
        nextUuid(),
      ],
    );
    const assetId = created.asset.asset_id;
    const assetCode = created.asset.asset_code;

    const assigned = await svcRpc(
      client,
      "asset_assign_to_person_v1",
      "$1::uuid, $2::uuid, $3::jsonb, $4::uuid",
      [
        MANAGER_BN.auth,
        MANAGER_BN.app,
        JSON.stringify({
          asset_id: assetId,
          holder_person_id: CUSTODIAN_BN.personId,
          assigned_quantity: 1,
          handover_note: "Bàn giao máy in quầy lễ tân BN",
        }),
        nextUuid(),
      ],
    );
    assert.equal(assigned.recipient_app_user_id, CUSTODIAN_BN.app);

    // Custodian sees unread ASSET_HANDOVER_PENDING notification
    const custNotifs = await svcRpc(
      client,
      "asset_list_notifications_v1",
      "$1::uuid, $2::uuid, 30",
      [CUSTODIAN_BN.auth, CUSTODIAN_BN.app],
    );
    const pendingNotif = custNotifs.items.find(
      (n) => n.holding_id === assigned.holding_id && n.notification_type === "ASSET_HANDOVER_PENDING",
    );
    assert.ok(pendingNotif, "Expected ASSET_HANDOVER_PENDING notification for recipient");
    assert.equal(pendingNotif.is_read, false);

    // B. Active holdings directory lists the assigned asset + holder details, enforces branch scope
    const activeHoldingsBn = await svcRpc(
      client,
      "asset_list_active_holdings_v1",
      "$1::uuid, $2::uuid, $3::jsonb",
      [
        MANAGER_BN.auth,
        MANAGER_BN.app,
        JSON.stringify({ branch_id: cnBnId, ack_state: "PENDING", q: "EPSON-2026-0099" }),
      ],
    );
    assert.equal(activeHoldingsBn.total, 1);
    assert.equal(activeHoldingsBn.items[0].asset_code, assetCode);
    assert.equal(activeHoldingsBn.items[0].holder_person_id, CUSTODIAN_BN.personId);
    assert.equal(activeHoldingsBn.items[0].holder_display_name, CUSTODIAN_BN.fullName);

    // Staff without company asset scope is denied (42501)
    await assert.rejects(
      svcRpc(client, "asset_list_active_holdings_v1", "$1::uuid, $2::uuid, '{}'::jsonb", [
        STAFF_OUTSIDER.auth,
        STAFF_OUTSIDER.app,
      ]),
      (err) => err?.code === "42501",
    );

    // C. Employee acknowledges handover -> auto-marks pending notification read AND notifies assigner (MANAGER_BN)
    const acked = await svcRpc(
      client,
      "asset_acknowledge_holding_v1",
      "$1::uuid, $2::uuid, $3::uuid, 1, $4::uuid",
      [CUSTODIAN_BN.auth, CUSTODIAN_BN.app, assigned.holding_id, nextUuid()],
    );
    assert.equal(acked.assigned_by_user_id, MANAGER_BN.app);

    const custNotifsAfter = await svcRpc(
      client,
      "asset_list_notifications_v1",
      "$1::uuid, $2::uuid, 30",
      [CUSTODIAN_BN.auth, CUSTODIAN_BN.app],
    );
    const pendingNotifAfter = custNotifsAfter.items.find(
      (n) => n.notification_id === pendingNotif.notification_id,
    );
    assert.equal(pendingNotifAfter.is_read, true, "Handover pending notification auto-marked read on ack");

    const mgrNotifs = await svcRpc(
      client,
      "asset_list_notifications_v1",
      "$1::uuid, $2::uuid, 30",
      [MANAGER_BN.auth, MANAGER_BN.app],
    );
    const ackNotif = mgrNotifs.items.find(
      (n) => n.holding_id === assigned.holding_id && n.notification_type === "ASSET_HANDOVER_ACKNOWLEDGED",
    );
    assert.ok(ackNotif, "Assigner receives reverse ASSET_HANDOVER_ACKNOWLEDGED notification");
    assert.equal(ackNotif.is_read, false);

    const markedMgr = await svcRpc(
      client,
      "asset_mark_notifications_read_v1",
      "$1::uuid, $2::uuid, $3::uuid, false",
      [MANAGER_BN.auth, MANAGER_BN.app, ackNotif.notification_id],
    );
    assert.equal(markedMgr.marked_count, 1);

    // D. Quick stocktake filter & bulk verify (idempotent + audit events)
    const neverStocktake = await svcRpc(
      client,
      "asset_list_v1",
      "$1::uuid, $2::uuid, $3::jsonb",
      [
        MANAGER_BN.auth,
        MANAGER_BN.app,
        JSON.stringify({ scope: "COMPANY", branch_id: cnBnId, stocktake_filter: "NEVER", q: assetCode }),
      ],
    );
    assert.equal(neverStocktake.total, 1);

    const bulkIdem = nextUuid();
    const bulkRes1 = await svcRpc(
      client,
      "asset_bulk_verify_stocktake_v1",
      "$1::uuid, $2::uuid, $3::uuid[], $4, $5::uuid",
      [MANAGER_BN.auth, MANAGER_BN.app, [assetId], "Kiểm kê nhanh T12/2026", bulkIdem],
    );
    assert.equal(bulkRes1.replayed, false);
    assert.equal(bulkRes1.verified_count, 1);

    const bulkRes2 = await svcRpc(
      client,
      "asset_bulk_verify_stocktake_v1",
      "$1::uuid, $2::uuid, $3::uuid[], $4, $5::uuid",
      [MANAGER_BN.auth, MANAGER_BN.app, [assetId], "Kiểm kê nhanh T12/2026", bulkIdem],
    );
    assert.equal(bulkRes2.replayed, true);

    const verifiedList = await svcRpc(
      client,
      "asset_list_v1",
      "$1::uuid, $2::uuid, $3::jsonb",
      [
        MANAGER_BN.auth,
        MANAGER_BN.app,
        JSON.stringify({ scope: "COMPANY", branch_id: cnBnId, stocktake_filter: "VERIFIED_30D", q: assetCode }),
      ],
    );
    assert.equal(verifiedList.total, 1);
    assert.ok(verifiedList.items[0].last_stocktake_at);

    // E. Procurement AUTO_SKIP when Branch Manager (with no team leader / dept head above) creates request:
    //    Step 1 (`team_or_dept_review`) auto-skips with SELF_REQUESTER_IS_APPROVER instead of falling back to ADMIN_FALLBACK!
    const mgrProcDraft = await svcRpc(
      client,
      "approval_create_or_update_request_v1",
      "$1, $2::uuid, null::uuid, null::integer, 'PROCUREMENT_EXPENSE', 'Trưởng CN Bắc Ninh mua bàn làm việc', null, $3::uuid, 3500000, null, $4::jsonb, null, $5::uuid",
      [
        MANAGER_BN.auth,
        MANAGER_BN.app,
        deptByKey.RECRUITMENT,
        JSON.stringify({
          items: [
            {
              name: "Bàn làm việc Hòa Phát",
              quantity: 1,
              unit_price_vnd: 3500000,
              item_kind: "PHYSICAL_ASSET",
              cost_category_code: "FURNITURE",
            },
          ],
        }),
        cnBnId,
      ],
    );
    const mgrProcSub = await svcRpc(
      client,
      "approval_submit_request_v1",
      "$1, $2::uuid, $3::uuid, $4, null",
      [
        MANAGER_BN.auth,
        MANAGER_BN.app,
        mgrProcDraft.request.request_id,
        mgrProcDraft.request.version,
      ],
    );
    assert.notEqual(
      mgrProcSub.request.current_node_key,
      "team_or_dept_review",
      "Step 1 must auto-skip when Branch Manager creates request instead of assigning ADMIN_FALLBACK",
    );
    const {
      rows: [skippedRow],
    } = await client.query(
      `select status, skip_reason
         from public.approval_tasks
        where request_id = $1::uuid
          and node_key = 'team_or_dept_review'
        limit 1`,
      [mgrProcDraft.request.request_id],
    );
    assert.equal(skippedRow?.status, "SKIPPED");
    assert.equal(skippedRow?.skip_reason, "SELF_REQUESTER_IS_APPROVER");
  });
});
