import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import test from "node:test";

import { PGlite } from "@electric-sql/pglite";
import {
  ATTENDANCE_PHOTO_MIME_TYPE,
  computeAttendanceRequestFingerprint,
} from "../src/lib/attendance/attendance-contract.ts";
import { computeHqLocationRequestFingerprint } from "../src/lib/attendance/attendance-report-api.ts";
import { computeBranchRequestFingerprint } from "../src/lib/branches/branch-repository.ts";
import {
  BRANCH_360_PHASE1_INTERNAL_SIGNATURES,
  BRANCH_360_PHASE1_MIGRATION_NAME,
  BRANCH_360_PHASE1_RPC_SIGNATURES,
  S0_T1_C_MIGRATION_NAME,
  buildS0T1CAppliedFlags,
  migrationChecksum,
  verifyS0T1CSecurityPostconditions,
} from "./lib/migration-validation.mjs";

const MIGRATION_DIR = path.resolve("supabase/migrations");

const ROLE_PREAMBLE = `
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
`;

let seq = 1;
function nextUuid() {
  return `b3600000-0000-4000-8000-${String(seq++).padStart(12, "0")}`;
}

function sha256Hex(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

async function loadAllMigrations() {
  const names = (await readdir(MIGRATION_DIR)).filter((n) => n.endsWith(".sql")).sort();
  return Promise.all(
    names.map(async (name) => {
      const rawBytes = await readFile(path.join(MIGRATION_DIR, name));
      const sql = rawBytes.toString("utf8");
      return { name, rawBytes, sql, checksum: migrationChecksum(sql) };
    }),
  );
}

async function serviceRpc(db, fnName, args = [], casts = []) {
  const placeholders = args
    .map((_, idx) => (casts[idx] ? `$${idx + 1}::${casts[idx]}` : `$${idx + 1}`))
    .join(", ");
  await db.exec("begin; set local role service_role;");
  try {
    const res = await db.query(`select public.${fnName}(${placeholders}) as data`, args);
    await db.exec("commit;");
    return res.rows[0]?.data;
  } catch (err) {
    await db.exec("rollback;");
    throw err;
  }
}

test("Branch 360 Phase 1 (#366, PGlite): RLS/ACL, bot_reporting isolation, HO <-> HQ 2-way sync, default warehouses, leader overlap, 3-tier SQL column slicing, OCC & Idempotency", async () => {
  const migrations = await loadAllMigrations();
  const mig366 = migrations.find((m) => m.name === BRANCH_360_PHASE1_MIGRATION_NAME);
  assert.ok(mig366, `Found ${BRANCH_360_PHASE1_MIGRATION_NAME}`);
  assert.equal(
    mig366.rawBytes.includes(13),
    false,
    `${BRANCH_360_PHASE1_MIGRATION_NAME} must be strict LF (0 CR bytes)`,
  );
  assert.equal(
    mig366.rawBytes.includes(64),
    false,
    `${BRANCH_360_PHASE1_MIGRATION_NAME} must contain 0 '@' bytes`,
  );

  // ---------------------------------------------------------------------------
  // A. Apply all >= 366 migrations onto an isolated PGlite instance
  // ---------------------------------------------------------------------------
  const db = new PGlite();
  await db.exec(ROLE_PREAMBLE);
  const appliedSet = new Set();
  for (const m of migrations) {
    await db.exec(m.sql);
    await db.query(
      "insert into public.schema_migrations (version, checksum) values ($1, $2)",
      [m.name, m.checksum],
    );
    appliedSet.add(m.name);
  }
  assert.ok(migrations.length >= 366, `Expected >= 366 migrations, got ${migrations.length}`);

  // Verify S0-T1-C global security postconditions
  const s0Mig = migrations.find((m) => m.name === S0_T1_C_MIGRATION_NAME);
  const postcond = await verifyS0T1CSecurityPostconditions(
    db,
    s0Mig.sql,
    buildS0T1CAppliedFlags(appliedSet),
  );
  assert.equal(postcond.ok, true, `S0-T1-C postconditions failed: ${postcond.reason}`);

  // ---------------------------------------------------------------------------
  // B. Verify RLS, Table Grants, bot_reporting_owner 4-column isolation & RPC ACLs
  // ---------------------------------------------------------------------------
  const newTables = [
    "branch_manager_assignments",
    "branch_warehouses",
    "company_attachments",
    "branch_events",
    "branch_mutation_idempotency",
  ];
  for (const tbl of newTables) {
    const {
      rows: [rlsRow],
    } = await db.query(
      `select c.relrowsecurity as rls, c.relforcerowsecurity as force_rls
         from pg_catalog.pg_class c
         join pg_catalog.pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relname = $1`,
      [tbl],
    );
    assert.deepEqual(rlsRow, { rls: true, force_rls: true }, `${tbl} must have ENABLE + FORCE RLS`);

    const {
      rows: [grantRow],
    } = await db.query(
      `select count(*)::int as cnt
         from information_schema.role_table_grants
        where table_schema = 'public'
          and table_name = $1
          and grantee in ('PUBLIC', 'anon', 'authenticated', 'service_role', 'bot_reporting_owner', 'n8n_bi_reader')`,
      [tbl],
    );
    assert.equal(grantRow.cnt, 0, `${tbl} must have 0 table grants`);
  }

  // Verify bot_reporting_owner strictly reads ONLY the 4 legacy columns on attendance_branches
  const allowedBotCols = ["branch_id", "branch_code", "display_name", "active"];
  for (const col of allowedBotCols) {
    const {
      rows: [r],
    } = await db.query(
      `select pg_catalog.has_column_privilege('bot_reporting_owner', 'public.attendance_branches'::regclass, $1, 'SELECT') as allowed`,
      [col],
    );
    assert.equal(r.allowed, true, `bot_reporting_owner must keep SELECT on ${col}`);
  }
  const forbiddenBotCols = [
    "branch_kind",
    "lifecycle_status",
    "province_id",
    "phone",
    "email",
    "geofence_radius_meters",
    "opened_on",
    "closed_on",
    "operational_notes",
    "lease_landlord_name",
    "lease_landlord_phone",
    "lease_area_sqm",
    "lease_monthly_rent_vnd",
    "lease_deposit_vnd",
    "lease_start_date",
    "lease_end_date",
    "lease_payment_day",
    "created_by_user_id",
    "address",
    "latitude",
    "longitude",
  ];
  for (const col of forbiddenBotCols) {
    const {
      rows: [r],
    } = await db.query(
      `select pg_catalog.has_column_privilege('bot_reporting_owner', 'public.attendance_branches'::regclass, $1, 'SELECT') as allowed`,
      [col],
    );
    assert.equal(r.allowed, false, `bot_reporting_owner MUST NOT have SELECT on ${col}`);
  }

  // Verify 0 grants on branch__internal_* and service_role-only on branch_*_v1
  for (const internalSig of BRANCH_360_PHASE1_INTERNAL_SIGNATURES) {
    const {
      rows: [ir],
    } = await db.query(
      `select pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub,
              pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon,
              pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth,
              pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc
         from pg_catalog.pg_proc p
        where p.oid = $1::pg_catalog.regprocedure`,
      [internalSig],
    );
    assert.deepEqual(ir, { pub: false, anon: false, auth: false, svc: false }, internalSig);
  }
  for (const rpcSig of BRANCH_360_PHASE1_RPC_SIGNATURES) {
    const {
      rows: [rr],
    } = await db.query(
      `select pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub,
              pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon,
              pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth,
              pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc
         from pg_catalog.pg_proc p
        where p.oid = $1::pg_catalog.regprocedure`,
      [rpcSig],
    );
    assert.deepEqual(rr, { pub: false, anon: false, auth: false, svc: true }, rpcSig);
  }

  // On empty PGlite, 0 branches were seeded
  const {
    rows: [emptyBranchCnt],
  } = await db.query("select count(*)::int as cnt from public.attendance_branches");
  assert.equal(emptyBranchCnt.cnt, 0, "Empty PGlite DB must have 0 seeded branches");

  // ---------------------------------------------------------------------------
  // C. Seed Actors across all 5 Tiers:
  //    FULL_ADMIN, BOD_EXEC, HR_OPERATOR, FINANCE_VIEWER,
  //    MANAGER_BN, CUSTODIAN_BN, STAFF_REGULAR, STAFF_HO, DISABLED_USER
  // ---------------------------------------------------------------------------
  const {
    rows: [todayRow],
  } = await db.query(
    "select to_char(clock_timestamp() at time zone 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD') as today_vn",
  );
  const TODAY_VN = todayRow.today_vn;

  const { rows: depts } = await db.query(
    "select department_id::text, system_key from public.organization_departments where is_active = true",
  );
  const deptByKey = Object.fromEntries(depts.map((d) => [d.system_key, d.department_id]));
  const {
    rows: [sysAdminGrp],
  } = await db.query("select group_id from public.authz_user_groups where code = 'SYSTEM_ADMIN'");

  let empIdx = 1;
  async function seedActor({ slug, fullName, deptId, phone = null, enabled = true }) {
    const auth = nextUuid();
    const app = nextUuid();
    const personId = nextUuid();
    const empCode = `HRP8${String(empIdx++).padStart(3, "0")}`;
    await db.query("insert into auth.users (id, email) values ($1::uuid, $2)", [
      auth,
      `${slug}@hrpartner.local`,
    ]);
    await db.query(
      `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
       values ($1::uuid, $2::uuid, $3, $4, true, 1)`,
      [app, auth, fullName, enabled],
    );
    await db.query(
      `insert into public.organization_persons (person_id, employee_code, full_name, phone, joined_on, status, version)
       values ($1::uuid, $2, $3, $4, '2025-01-01', 'ACTIVE', 1)`,
      [personId, empCode, fullName, phone],
    );
    await db.query(
      `insert into public.organization_account_person_links (app_user_id, person_id, started_at, reason)
       values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'Seed link')`,
      [app, personId],
    );
    await db.query(
      `insert into public.organization_person_department_memberships (person_id, department_id, started_at, reason)
       values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'Seed dept')`,
      [personId, deptId],
    );
    return { auth, app, personId, empCode, fullName };
  }

  async function seedGroup(code, name, deptId, capabilities = [], moduleRoles = []) {
    const groupId = nextUuid();
    await db.query(
      `insert into public.authz_user_groups (group_id, code, name, description, department_id, team_id, is_system_admin, active, version)
       values ($1::uuid, $2, $3, 'Branch 360 test group', $4::uuid, null, false, true, 1)`,
      [groupId, code, name, deptId],
    );
    for (const cap of capabilities) {
      await db.query(
        `insert into public.authz_user_group_capabilities (group_id, capability, started_at, reason)
         values ($1::uuid, $2, '2025-01-01T00:00:00Z', 'Seed cap')`,
        [groupId, cap],
      );
    }
    for (const mr of moduleRoles) {
      await db.query(
        `insert into public.authz_user_group_module_roles (group_id, module_code, role_code, started_at, reason)
         values ($1::uuid, $2, $3, '2025-01-01T00:00:00Z', 'Seed module role')`,
        [groupId, mr.module, mr.role],
      );
    }
    return groupId;
  }

  async function addMember(groupId, appUserId, isProtected = false) {
    await db.query(
      `insert into public.authz_user_group_members (
         group_id, app_user_id, source_kind, reason, is_protected, protected_reason
       ) values ($1::uuid, $2::uuid, 'ADMIN_ASSIGNMENT', 'Seed', $3, case when $3 then 'PROTECTED_OWNER_ADMIN' else null end)`,
      [groupId, appUserId, isProtected],
    );
  }

  const FULL_ADMIN = await seedActor({
    slug: "admin.b360",
    fullName: "Nguyễn Quản Trị",
    deptId: deptByKey.MANAGEMENT_BOD,
    phone: "0901000001",
  });
  await addMember(sysAdminGrp.group_id, FULL_ADMIN.app, true);

  const BOD_EXEC = await seedActor({
    slug: "bod.b360",
    fullName: "Trần Ban Giám Đốc",
    deptId: deptByKey.MANAGEMENT_BOD,
    phone: "0901000002",
  });
  const bodGrp = await seedGroup(
    "B360_BOD_GRP",
    "Ban Giám Đốc",
    deptByKey.MANAGEMENT_BOD,
    [],
    [
      { module: "approvals", role: "APPROVAL_BOD_APPROVER" },
      { module: "crm", role: "CRM_BOD_VIEWER" },
    ],
  );
  await addMember(bodGrp, BOD_EXEC.app);

  const HR_OPERATOR = await seedActor({
    slug: "hr.b360",
    fullName: "Lê Nhân Sự HCNS",
    deptId: deptByKey.MANAGEMENT_BOD,
    phone: "0901000003",
  });
  const hrGrp = await seedGroup(
    "B360_HR_GRP",
    "HCNS Vận Hành",
    deptByKey.MANAGEMENT_BOD,
    [],
    [{ module: "leave", role: "HR_LEAVE_OPERATOR" }],
  );
  await addMember(hrGrp, HR_OPERATOR.app);

  const FINANCE_VIEWER = await seedActor({
    slug: "fin.b360",
    fullName: "Phạm Kế Toán",
    deptId: deptByKey.ACCOUNTING,
    phone: "0901000004",
  });
  const finGrp = await seedGroup(
    "B360_FIN_GRP",
    "Kế Toán Kiểm Soát",
    deptByKey.ACCOUNTING,
    [],
    [{ module: "approvals", role: "APPROVAL_FINANCE_REVIEWER" }],
  );
  await addMember(finGrp, FINANCE_VIEWER.app);

  const MANAGER_BN = await seedActor({
    slug: "mgr.bn",
    fullName: "Hoàng Trưởng CN Bắc Ninh",
    deptId: deptByKey.RECRUITMENT,
    phone: "0901000005",
  });
  const MANAGER_BN_2 = await seedActor({
    slug: "mgr.bn2",
    fullName: "Vũ Trưởng CN Thay Thế",
    deptId: deptByKey.RECRUITMENT,
    phone: "0901000006",
  });
  const CUSTODIAN_BN_1 = await seedActor({
    slug: "cust.bn1",
    fullName: "Đặng Thủ Kho 1",
    deptId: deptByKey.RECRUITMENT,
  });
  const CUSTODIAN_BN_2 = await seedActor({
    slug: "cust.bn2",
    fullName: "Bùi Thủ Kho 2",
    deptId: deptByKey.RECRUITMENT,
  });
  const STAFF_REGULAR = await seedActor({
    slug: "staff.reg",
    fullName: "Đỗ Nhân Viên Thường",
    deptId: deptByKey.RECRUITMENT,
  });
  const STAFF_HO = await seedActor({
    slug: "staff.ho",
    fullName: "Ngô Nhân Viên HO",
    deptId: deptByKey.MANAGEMENT_BOD,
  });
  const DISABLED_USER = await seedActor({
    slug: "staff.disabled",
    fullName: "Tài Khoản Khóa",
    deptId: deptByKey.RECRUITMENT,
    enabled: false,
  });

  // Seed 1 active province and 1 project
  const provinceId = nextUuid();
  await db.query(
    `insert into public.administrative_provinces (
       province_id, province_code, display_name, normalized_key, active, version, created_by_user_id, updated_by_user_id
     ) values (
       $1::uuid, 'BAC_NINH', 'Tỉnh Bắc Ninh', public.administrative_province_normalize_key('Tỉnh Bắc Ninh'), true, 1, $2::uuid, $2::uuid
     )`,
    [provinceId, FULL_ADMIN.app],
  );
  await db.query(
    `insert into public.direct_entry_projects (project_id, display_name, active, lifecycle_status, version)
     values ('luxshare-bn', 'Luxshare Bắc Ninh', true, 'ACTIVE', 1)`,
  );

  // ---------------------------------------------------------------------------
  // D. Bidirectional Sync: attendance_set_hq_location <-> HO row & HO Check-In
  // ---------------------------------------------------------------------------
  const hqKey1 = nextUuid();
  const hqFp1 = computeHqLocationRequestFingerprint({
    app_user_id: FULL_ADMIN.app,
    latitude: 21.028511,
    longitude: 105.804817,
    expected_version: 0,
  });
  const hqSetRes = await serviceRpc(
    db,
    "attendance_set_hq_location",
    [FULL_ADMIN.auth, FULL_ADMIN.app, 21.028511, 105.804817, 0, hqKey1, hqFp1],
    ["uuid", "uuid", "double precision", "double precision", "integer", "uuid", "text"],
  );
  assert.equal(hqSetRes.replayed, false);
  assert.equal(hqSetRes.hq.version, 1);

  // Legacy attendance_list_branches_admin MUST NOT expose HO
  const legacyList = await serviceRpc(
    db,
    "attendance_list_branches_admin",
    [FULL_ADMIN.auth, FULL_ADMIN.app, true],
    ["uuid", "uuid", "boolean"],
  );
  assert.equal(legacyList.branches.length, 0, "attendance_list_branches_admin must exclude HO");

  // Legacy attendance_upsert_branch_admin MUST block branch_code = 'HO'
  await assert.rejects(
    () =>
      serviceRpc(
        db,
        "attendance_upsert_branch_admin",
        [
          FULL_ADMIN.auth,
          FULL_ADMIN.app,
          null,
          "HO",
          "Fake HO",
          "",
          null,
          null,
          true,
          0,
          nextUuid(),
          "a".repeat(64),
        ],
        [
          "uuid",
          "uuid",
          "uuid",
          "text",
          "text",
          "text",
          "double precision",
          "double precision",
          "boolean",
          "integer",
          "uuid",
          "text",
        ],
      ),
    (err) => /ATTENDANCE_BRANCH_INVALID/.test(err.message),
  );

  // Branch 360 list sees auto-created HO with KHO-HO + KHO-SO-HO default warehouses
  const initialList = await serviceRpc(
    db,
    "branch_list_v1",
    [FULL_ADMIN.auth, FULL_ADMIN.app, null, "ALL", "ALL"],
    ["uuid", "uuid", "text", "text", "text"],
  );
  assert.equal(initialList.items.length, 1);
  const hoItem = initialList.items[0];
  assert.equal(hoItem.branch_kind, "HO");
  assert.equal(hoItem.branch_code, "HO");
  assert.equal(hoItem.latitude, 21.028511);
  assert.equal(hoItem.longitude, 105.804817);
  assert.equal(hoItem.warehouse_count, 2);

  const hoDetail1 = await serviceRpc(
    db,
    "branch_get_detail_v1",
    [FULL_ADMIN.auth, FULL_ADMIN.app, hoItem.branch_id],
    ["uuid", "uuid", "uuid"],
  );
  assert.deepEqual(
    hoDetail1.warehouses.map((w) => [w.warehouse_code, w.warehouse_kind, w.is_default]),
    [
      ["KHO-HO", "PHYSICAL", true],
      ["KHO-SO-HO", "DIGITAL", true],
    ],
  );

  // Updating HO coordinates via branch_upsert_v1 MUST append HQ revision v2
  const hoUpdateIdem = nextUuid();
  const hoUpdateFp = computeBranchRequestFingerprint({ op: "ho_gps_v2" });
  const hoUpd = await serviceRpc(
    db,
    "branch_upsert_v1",
    [
      HR_OPERATOR.auth,
      HR_OPERATOR.app,
      hoItem.branch_id,
      "HO",
      "Trụ sở chính HRPartner (HO)",
      "HO",
      "ACTIVE",
      "Tòa nhà Keangnam, Hà Nội",
      null,
      "0243000111",
      "ho@hrpartner.vn",
      21.016842,
      105.784112,
      250,
      "2024-01-01",
      null,
      "Trụ sở trung tâm",
      hoItem.version,
      hoUpdateIdem,
      hoUpdateFp,
    ],
    [
      "uuid",
      "uuid",
      "uuid",
      "text",
      "text",
      "text",
      "text",
      "text",
      "uuid",
      "text",
      "text",
      "double precision",
      "double precision",
      "integer",
      "date",
      "date",
      "text",
      "integer",
      "uuid",
      "text",
    ],
  );
  assert.equal(hoUpd.version, 2);

  const {
    rows: [latestHqRev],
  } = await db.query(
    "select version, latitude, longitude from public.attendance_hq_location_revisions order by version desc limit 1",
  );
  assert.deepEqual(latestHqRev, {
    version: 2,
    latitude: 21.016842,
    longitude: 105.784112,
  });

  // Once HO / HQ has coordinates, clearing HO GPS to NULL via branch_upsert_v1 MUST fail 22023 BRANCH_INPUT_INVALID
  await assert.rejects(
    () =>
      serviceRpc(
        db,
        "branch_upsert_v1",
        [
          FULL_ADMIN.auth,
          FULL_ADMIN.app,
          hoItem.branch_id,
          "HO",
          "Trụ sở chính HRPartner (HO)",
          "HO",
          "ACTIVE",
          "Tòa nhà Keangnam, Hà Nội",
          null,
          "0243000111",
          "ho@hrpartner.vn",
          null,
          null,
          250,
          "2024-01-01",
          null,
          "Xóa trắng GPS",
          2,
          nextUuid(),
          computeBranchRequestFingerprint({ op: "ho_clear_gps_forbidden" }),
        ],
        [
          "uuid",
          "uuid",
          "uuid",
          "text",
          "text",
          "text",
          "text",
          "text",
          "uuid",
          "text",
          "text",
          "double precision",
          "double precision",
          "integer",
          "date",
          "date",
          "text",
          "integer",
          "uuid",
          "text",
        ],
      ),
    (err) => err.code === "22023" && /BRANCH_INPUT_INVALID/.test(err.message),
  );

  // Legacy attendance_assign_employee_branch_admin MUST block assigning directly to HO
  await assert.rejects(
    () =>
      serviceRpc(
        db,
        "attendance_assign_employee_branch_admin",
        [
          FULL_ADMIN.auth,
          FULL_ADMIN.app,
          STAFF_HO.app,
          hoItem.branch_id,
          TODAY_VN,
          2,
          nextUuid(),
          computeBranchRequestFingerprint({ op: "legacy_assign_ho_forbidden" }),
        ],
        ["uuid", "uuid", "uuid", "uuid", "date", "integer", "uuid", "text"],
      ),
    (err) => err.code === "22023" && /ATTENDANCE_BRANCH_INVALID/.test(err.message),
  );

  // Cannot pause/close HO or create a second HO
  await assert.rejects(
    () =>
      serviceRpc(
        db,
        "branch_upsert_v1",
        [
          FULL_ADMIN.auth,
          FULL_ADMIN.app,
          hoItem.branch_id,
          "HO",
          "Trụ sở chính HRPartner (HO)",
          "HO",
          "PAUSED",
          "",
          null,
          "",
          "",
          21.016842,
          105.784112,
          250,
          null,
          null,
          "",
          2,
          nextUuid(),
          "b".repeat(64),
        ],
        [
          "uuid",
          "uuid",
          "uuid",
          "text",
          "text",
          "text",
          "text",
          "text",
          "uuid",
          "text",
          "text",
          "double precision",
          "double precision",
          "integer",
          "date",
          "date",
          "text",
          "integer",
          "uuid",
          "text",
        ],
      ),
    (err) => err.code === "22023" && /BRANCH_HO_IMMUTABLE/.test(err.message),
  );

  await assert.rejects(
    () =>
      serviceRpc(
        db,
        "branch_upsert_v1",
        [
          FULL_ADMIN.auth,
          FULL_ADMIN.app,
          null,
          "HO",
          "HO Thứ 2",
          "HO",
          "ACTIVE",
          "",
          null,
          "",
          "",
          null,
          null,
          200,
          null,
          null,
          "",
          0,
          nextUuid(),
          "c".repeat(64),
        ],
        [
          "uuid",
          "uuid",
          "uuid",
          "text",
          "text",
          "text",
          "text",
          "text",
          "uuid",
          "text",
          "text",
          "double precision",
          "double precision",
          "integer",
          "date",
          "date",
          "text",
          "integer",
          "uuid",
          "text",
        ],
      ),
    (err) => err.code === "PT409" && /BRANCH_SINGLE_HO_CONFLICT/.test(err.message),
  );

  // Assign STAFF_HO directly to HO and verify:
  // (1) legacy attendance_list_branches_admin still hides HO from branches[] while surfacing HO assignment in assignments[]
  // (2) attendance_record_checkin STILL records distance_target_kind = 'HQ'!
  await serviceRpc(
    db,
    "branch_assign_staff_v1",
    [
      HR_OPERATOR.auth,
      HR_OPERATOR.app,
      hoItem.branch_id,
      STAFF_HO.app,
      TODAY_VN,
      nextUuid(),
      computeBranchRequestFingerprint({ op: "assign_staff_ho" }),
    ],
    ["uuid", "uuid", "uuid", "uuid", "date", "uuid", "text"],
  );

  const legacyAfterHoAssign = await serviceRpc(
    db,
    "attendance_list_branches_admin",
    [FULL_ADMIN.auth, FULL_ADMIN.app, true],
    ["uuid", "uuid", "boolean"],
  );
  assert.deepEqual(legacyAfterHoAssign.branches, []);
  assert.equal(legacyAfterHoAssign.assignments.length, 1);
  assert.equal(legacyAfterHoAssign.assignments[0].branch_code, "HO");
  assert.equal(legacyAfterHoAssign.assignments[0].app_user_id, STAFF_HO.app);

  const nowIso = new Date().toISOString();
  const photoSha = "e".repeat(64);
  const tokenDigest = "f".repeat(64);
  const checkinFp = computeAttendanceRequestFingerprint({
    app_user_id: STAFF_HO.app,
    latitude: 21.016842,
    longitude: 105.784112,
    accuracy_meters: 10,
    address_hint: "Keangnam",
    note: "",
    client_captured_at_ms: Date.parse(nowIso),
    time_source: "SERVER_ANCHORED",
    time_token_digest: tokenDigest,
    elapsed_since_anchor_ms: 0,
    photo_sha256: photoSha,
  });
  const hoCheckin = await serviceRpc(
    db,
    "attendance_record_checkin",
    [
      STAFF_HO.auth,
      STAFF_HO.app,
      nextUuid(),
      checkinFp,
      21.016842,
      105.784112,
      10,
      "Keangnam",
      "",
      nowIso,
      "SERVER_ANCHORED",
      nowIso,
      0,
      tokenDigest,
      "test/attendance/ho.jpg",
      photoSha,
      1024,
      ATTENDANCE_PHOTO_MIME_TYPE,
      nowIso,
    ],
    [
      "uuid",
      "uuid",
      "uuid",
      "text",
      "double precision",
      "double precision",
      "double precision",
      "text",
      "text",
      "timestamptz",
      "text",
      "timestamptz",
      "bigint",
      "text",
      "text",
      "text",
      "integer",
      "text",
      "timestamptz",
    ],
  );
  const {
    rows: [checkinSnap],
  } = await db.query(
    `select distance_target_kind, branch_id_used, hq_version_used, distance_status, distance_meters
       from public.attendance_checkins
      where checkin_id = $1::uuid`,
    [hoCheckin.checkin_id],
  );
  assert.deepEqual(checkinSnap, {
    distance_target_kind: "HQ",
    branch_id_used: null,
    hq_version_used: 2,
    distance_status: "COMPUTED",
    distance_meters: 0,
  });

  // ---------------------------------------------------------------------------
  // E. Create Branches CN-BN01 & CN-HP01, Auto-Seed Default Warehouses,
  //    Block Deactivating Default Warehouse, OCC & Idempotency Replay/Conflict
  // ---------------------------------------------------------------------------
  const createBnKey = nextUuid();
  const createBnFp = computeBranchRequestFingerprint({ op: "create_bn01" });
  const createBnArgs = [
    HR_OPERATOR.auth,
    HR_OPERATOR.app,
    null,
    "CN-BN01",
    "Chi nhánh Bắc Ninh",
    "BRANCH",
    "ACTIVE",
    "Số 18 Lý Thái Tổ, TP Bắc Ninh",
    provinceId,
    "02223888999",
    "bacninh@hrpartner.vn",
    21.186082,
    106.076314,
    300,
    "2025-03-01",
    null,
    "Ghi chú ban đầu CN Bắc Ninh",
    0,
    createBnKey,
    createBnFp,
  ];
  const createBnCasts = [
    "uuid",
    "uuid",
    "uuid",
    "text",
    "text",
    "text",
    "text",
    "text",
    "uuid",
    "text",
    "text",
    "double precision",
    "double precision",
    "integer",
    "date",
    "date",
    "text",
    "integer",
    "uuid",
    "text",
  ];

  const bnCreated = await serviceRpc(db, "branch_upsert_v1", createBnArgs, createBnCasts);
  assert.equal(bnCreated.replayed, false);
  assert.equal(bnCreated.version, 1);
  const cnBnId = bnCreated.branch_id;

  // Replay with identical Idempotency-Key + fingerprint returns replayed: true
  const bnReplayed = await serviceRpc(db, "branch_upsert_v1", createBnArgs, createBnCasts);
  assert.equal(bnReplayed.replayed, true);
  assert.equal(bnReplayed.branch_id, cnBnId);

  // Reusing same Idempotency-Key with different fingerprint fails 23505 IDEMPOTENCY_CONFLICT
  const conflictArgs = [...createBnArgs];
  conflictArgs[19] = computeBranchRequestFingerprint({ op: "different_payload" });
  await assert.rejects(
    () => serviceRpc(db, "branch_upsert_v1", conflictArgs, createBnCasts),
    (err) => err.code === "23505" && /IDEMPOTENCY_CONFLICT/.test(err.message),
  );

  // Create second branch CN-HP01 for cross-branch isolation test
  const hpCreated = await serviceRpc(
    db,
    "branch_upsert_v1",
    [
      FULL_ADMIN.auth,
      FULL_ADMIN.app,
      null,
      "CN-HP01",
      "Chi nhánh Hải Phòng",
      "BRANCH",
      "ACTIVE",
      "Lê Hồng Phong, Hải Phòng",
      null,
      "02253111222",
      "haiphong@hrpartner.vn",
      20.844912,
      106.688084,
      200,
      "2025-06-01",
      null,
      "Ghi chú mật Hải Phòng",
      0,
      nextUuid(),
      computeBranchRequestFingerprint({ op: "create_hp01" }),
    ],
    createBnCasts,
  );
  const cnHpId = hpCreated.branch_id;

  // Verify default warehouse KHO-CN-BN01 auto-seeded and CANNOT be deactivated
  const bnDetailInit = await serviceRpc(
    db,
    "branch_get_detail_v1",
    [HR_OPERATOR.auth, HR_OPERATOR.app, cnBnId],
    ["uuid", "uuid", "uuid"],
  );
  assert.equal(bnDetailInit.warehouses.length, 1);
  const defaultBnWh = bnDetailInit.warehouses[0];
  assert.equal(defaultBnWh.warehouse_code, "KHO-CN-BN01");
  assert.equal(defaultBnWh.is_default, true);
  assert.equal(defaultBnWh.active, true);

  await assert.rejects(
    () =>
      serviceRpc(
        db,
        "branch_upsert_warehouse_v1",
        [
          FULL_ADMIN.auth,
          FULL_ADMIN.app,
          cnBnId,
          defaultBnWh.warehouse_id,
          null,
          defaultBnWh.display_name,
          "PHYSICAL",
          null,
          "",
          "",
          false,
          defaultBnWh.version,
          nextUuid(),
          computeBranchRequestFingerprint({ op: "deactivate_default_wh" }),
        ],
        [
          "uuid",
          "uuid",
          "uuid",
          "uuid",
          "text",
          "text",
          "text",
          "uuid",
          "text",
          "text",
          "boolean",
          "integer",
          "uuid",
          "text",
        ],
      ),
    (err) => err.code === "22023" && /BRANCH_DEFAULT_WAREHOUSE_CANNOT_DEACTIVATE/.test(err.message),
  );

  // ---------------------------------------------------------------------------
  // F. Leader Constraints: Max 1 Active MANAGER + Interval Overlap + Multiple CUSTODIANs
  // ---------------------------------------------------------------------------
  const mgrAssign1 = await serviceRpc(
    db,
    "branch_assign_leader_v1",
    [
      HR_OPERATOR.auth,
      HR_OPERATOR.app,
      cnBnId,
      MANAGER_BN.app,
      "MANAGER",
      "2026-01-01",
      "Bổ nhiệm Trưởng CN Bắc Ninh",
      nextUuid(),
      computeBranchRequestFingerprint({ op: "mgr1" }),
    ],
    ["uuid", "uuid", "uuid", "uuid", "text", "date", "text", "uuid", "text"],
  );
  assert.ok(mgrAssign1.assignment_id);

  // Second overlapping MANAGER on same branch MUST fail PT409 BRANCH_MANAGER_INTERVAL_OVERLAP
  await assert.rejects(
    () =>
      serviceRpc(
        db,
        "branch_assign_leader_v1",
        [
          HR_OPERATOR.auth,
          HR_OPERATOR.app,
          cnBnId,
          MANAGER_BN_2.app,
          "MANAGER",
          "2026-02-01",
          "Chồng lấn ngày",
          nextUuid(),
          computeBranchRequestFingerprint({ op: "mgr2_overlap" }),
        ],
        ["uuid", "uuid", "uuid", "uuid", "text", "date", "text", "uuid", "text"],
      ),
    (err) => err.code === "PT409" && /BRANCH_MANAGER_INTERVAL_OVERLAP/.test(err.message),
  );

  // Multiple CUSTODIANs on the same branch ARE allowed simultaneously
  const cust1 = await serviceRpc(
    db,
    "branch_assign_leader_v1",
    [
      HR_OPERATOR.auth,
      HR_OPERATOR.app,
      cnBnId,
      CUSTODIAN_BN_1.app,
      "CUSTODIAN",
      "2026-01-01",
      "Thủ kho ca 1",
      nextUuid(),
      computeBranchRequestFingerprint({ op: "cust1" }),
    ],
    ["uuid", "uuid", "uuid", "uuid", "text", "date", "text", "uuid", "text"],
  );
  const cust2 = await serviceRpc(
    db,
    "branch_assign_leader_v1",
    [
      HR_OPERATOR.auth,
      HR_OPERATOR.app,
      cnBnId,
      CUSTODIAN_BN_2.app,
      "CUSTODIAN",
      "2026-01-01",
      "Thủ kho ca 2",
      nextUuid(),
      computeBranchRequestFingerprint({ op: "cust2" }),
    ],
    ["uuid", "uuid", "uuid", "uuid", "text", "date", "text", "uuid", "text"],
  );
  assert.notEqual(cust1.assignment_id, cust2.assignment_id);

  // Link project + assign staff to CN-BN01
  await serviceRpc(
    db,
    "branch_set_project_assignment_v1",
    [
      HR_OPERATOR.auth,
      HR_OPERATOR.app,
      cnBnId,
      "luxshare-bn",
      true,
      nextUuid(),
      computeBranchRequestFingerprint({ op: "link_proj" }),
    ],
    ["uuid", "uuid", "uuid", "text", "boolean", "uuid", "text"],
  );
  await serviceRpc(
    db,
    "branch_assign_staff_v1",
    [
      HR_OPERATOR.auth,
      HR_OPERATOR.app,
      cnBnId,
      STAFF_REGULAR.app,
      TODAY_VN,
      nextUuid(),
      computeBranchRequestFingerprint({ op: "assign_staff_bn" }),
    ],
    ["uuid", "uuid", "uuid", "uuid", "date", "uuid", "text"],
  );

  // ---------------------------------------------------------------------------
  // G. Sensitive Lease Data, Attachments & 3-Tier SQL Column Slicing Verification
  // ---------------------------------------------------------------------------
  // HR_OPERATOR and MANAGER_BN MUST be denied 42501 on branch_update_lease_v1
  for (const deniedActor of [HR_OPERATOR, MANAGER_BN, STAFF_REGULAR]) {
    await assert.rejects(
      () =>
        serviceRpc(
          db,
          "branch_update_lease_v1",
          [
            deniedActor.auth,
            deniedActor.app,
            cnBnId,
            "Chủ nhà Nguyễn Văn A",
            "0912345678",
            120.5,
            25000000,
            50000000,
            "2025-03-01",
            "2028-03-01",
            5,
            1,
            nextUuid(),
            computeBranchRequestFingerprint({ op: "denied_lease", who: deniedActor.app }),
          ],
          [
            "uuid",
            "uuid",
            "uuid",
            "text",
            "text",
            "numeric",
            "bigint",
            "bigint",
            "date",
            "date",
            "smallint",
            "integer",
            "uuid",
            "text",
          ],
        ),
      (err) => err.code === "42501" && /BRANCH_FORBIDDEN/.test(err.message),
    );
  }

  // FINANCE_VIEWER updates lease on CN-BN01 (version 1 -> 2)
  const leaseUpd = await serviceRpc(
    db,
    "branch_update_lease_v1",
    [
      FINANCE_VIEWER.auth,
      FINANCE_VIEWER.app,
      cnBnId,
      "Chủ nhà Nguyễn Văn A",
      "0912345678",
      120.5,
      25000000,
      50000000,
      "2025-03-01",
      "2028-03-01",
      5,
      1,
      nextUuid(),
      computeBranchRequestFingerprint({ op: "fin_lease_ok" }),
    ],
    [
      "uuid",
      "uuid",
      "uuid",
      "text",
      "text",
      "numeric",
      "bigint",
      "bigint",
      "date",
      "date",
      "smallint",
      "integer",
      "uuid",
      "text",
    ],
  );
  assert.equal(leaseUpd.version, 2);

  // Stale OCC version 1 MUST fail PT409 BRANCH_VERSION_CONFLICT
  await assert.rejects(
    () =>
      serviceRpc(
        db,
        "branch_update_notes_v1",
        [
          MANAGER_BN.auth,
          MANAGER_BN.app,
          cnBnId,
          "Stale notes",
          1,
          nextUuid(),
          computeBranchRequestFingerprint({ op: "stale_occ" }),
        ],
        ["uuid", "uuid", "uuid", "text", "integer", "uuid", "text"],
      ),
    (err) => err.code === "PT409" && /BRANCH_VERSION_CONFLICT/.test(err.message),
  );

  // Finance uploads LEASE_CONTRACT attachment; Branch Manager uploads EXTERIOR_PHOTO attachment
  const leaseAttId = nextUuid();
  await serviceRpc(
    db,
    "branch_create_attachment_v1",
    [
      FINANCE_VIEWER.auth,
      FINANCE_VIEWER.app,
      cnBnId,
      leaseAttId,
      "LEASE_CONTRACT",
      "HĐ thuê mặt bằng 2025-2028",
      "hd-thue-bn.pdf",
      `dev/company-attachments/branch/${cnBnId}/${leaseAttId}.pdf`,
      "application/pdf",
      204800,
      sha256Hex("lease-pdf-bytes"),
      nextUuid(),
      computeBranchRequestFingerprint({ op: "att_lease" }),
    ],
    [
      "uuid",
      "uuid",
      "uuid",
      "uuid",
      "text",
      "text",
      "text",
      "text",
      "text",
      "integer",
      "text",
      "uuid",
      "text",
    ],
  );

  // HR_OPERATOR and MANAGER_BN MUST be denied 42501 when uploading/downloading/deleting LEASE_CONTRACT
  for (const deniedActor of [HR_OPERATOR, MANAGER_BN]) {
    await assert.rejects(
      () =>
        serviceRpc(
          db,
          "branch_create_attachment_v1",
          [
            deniedActor.auth,
            deniedActor.app,
            cnBnId,
            nextUuid(),
            "LEASE_CONTRACT",
            "Illegal lease upload",
            "illegal.pdf",
            `dev/company-attachments/branch/${cnBnId}/${nextUuid()}.pdf`,
            "application/pdf",
            1024,
            sha256Hex("x"),
            nextUuid(),
            computeBranchRequestFingerprint({ op: "att_denied", who: deniedActor.app }),
          ],
          [
            "uuid",
            "uuid",
            "uuid",
            "uuid",
            "text",
            "text",
            "text",
            "text",
            "text",
            "integer",
            "text",
            "uuid",
            "text",
          ],
        ),
      (err) => err.code === "42501",
    );
    await assert.rejects(
      () =>
        serviceRpc(
          db,
          "branch_get_attachment_access_v1",
          [deniedActor.auth, deniedActor.app, cnBnId, leaseAttId],
          ["uuid", "uuid", "uuid", "uuid"],
        ),
      (err) => err.code === "42501",
    );
  }

  const photoAttId = nextUuid();
  await serviceRpc(
    db,
    "branch_create_attachment_v1",
    [
      MANAGER_BN.auth,
      MANAGER_BN.app,
      cnBnId,
      photoAttId,
      "EXTERIOR_PHOTO",
      "Ảnh biển hiệu mặt tiền",
      "mat-tien.webp",
      `dev/company-attachments/branch/${cnBnId}/${photoAttId}.webp`,
      "image/webp",
      51200,
      sha256Hex("photo-webp"),
      nextUuid(),
      computeBranchRequestFingerprint({ op: "att_photo" }),
    ],
    [
      "uuid",
      "uuid",
      "uuid",
      "uuid",
      "text",
      "text",
      "text",
      "text",
      "text",
      "integer",
      "text",
      "uuid",
      "text",
    ],
  );

  // 1) BoD & Finance see full lease, LEASE_CONTRACT attachment, and LEASE_UPDATED payload
  for (const privilegedLeaseViewer of [BOD_EXEC, FINANCE_VIEWER]) {
    const nav = await serviceRpc(
      db,
      "branch_check_nav_access_v1",
      [privilegedLeaseViewer.auth, privilegedLeaseViewer.app],
      ["uuid", "uuid"],
    );
    assert.equal(nav.has_branch_hub_access, true);

    const detail = await serviceRpc(
      db,
      "branch_get_detail_v1",
      [privilegedLeaseViewer.auth, privilegedLeaseViewer.app, cnBnId],
      ["uuid", "uuid", "uuid"],
    );
    assert.equal(detail.permissions.can_view_lease, true);
    assert.equal(detail.profile.lease.monthly_rent_vnd, 25000000);
    assert.equal(detail.profile.lease.deposit_vnd, 50000000);
    assert.equal(detail.profile.lease.area_sqm, 120.5);
    assert.equal(detail.attachments.length, 2);
    assert.ok(detail.attachments.some((a) => a.category === "LEASE_CONTRACT"));
    const leaseEv = detail.events.find((e) => e.event_kind === "LEASE_UPDATED");
    assert.ok(leaseEv);
    assert.equal(leaseEv.summary, "Cập nhật thông tin hợp đồng thuê mặt bằng");
    assert.equal(leaseEv.payload.monthly_rent_vnd, 25000000);
  }

  // 2) HR_OPERATOR & MANAGER_BN: lease === null, LEASE_CONTRACT hidden, LEASE_UPDATED payload === {}
  for (const nonLeaseFullViewer of [HR_OPERATOR, MANAGER_BN]) {
    const nav = await serviceRpc(
      db,
      "branch_check_nav_access_v1",
      [nonLeaseFullViewer.auth, nonLeaseFullViewer.app],
      ["uuid", "uuid"],
    );
    assert.equal(nav.has_branch_hub_access, true);

    const list = await serviceRpc(
      db,
      "branch_list_v1",
      [nonLeaseFullViewer.auth, nonLeaseFullViewer.app, null, "ALL", "ALL"],
      ["uuid", "uuid", "text", "text", "text"],
    );
    const bnListItem = list.items.find((i) => i.branch_id === cnBnId);
    assert.equal(bnListItem.lease_summary, null, "lease_summary must be null without can_view_lease");

    const detail = await serviceRpc(
      db,
      "branch_get_detail_v1",
      [nonLeaseFullViewer.auth, nonLeaseFullViewer.app, cnBnId],
      ["uuid", "uuid", "uuid"],
    );
    assert.equal(detail.permissions.can_view_full_tabs, true);
    assert.equal(detail.permissions.can_view_lease, false);
    assert.equal(detail.profile.lease, null);
    assert.equal(detail.attachments.length, 1);
    assert.equal(detail.attachments[0].category, "EXTERIOR_PHOTO");
    const leaseEv = detail.events.find((e) => e.event_kind === "LEASE_UPDATED");
    assert.ok(leaseEv);
    assert.equal(leaseEv.summary, "Cập nhật thông tin hợp đồng thuê mặt bằng");
    assert.equal(/\d/.test(leaseEv.summary), false, "LEASE_UPDATED summary must contain 0 digits");
    assert.deepEqual(leaseEv.payload, {});
  }

  // MANAGER_BN can update operational_notes and existing warehouse on CN-BN01,
  // but is blocked 42501 on CN-HP01!
  const mgrNotesUpd = await serviceRpc(
    db,
    "branch_update_notes_v1",
    [
      MANAGER_BN.auth,
      MANAGER_BN.app,
      cnBnId,
      "Trưởng CN Bắc Ninh cập nhật giờ mở cửa 07:30",
      2,
      nextUuid(),
      computeBranchRequestFingerprint({ op: "mgr_notes_ok" }),
    ],
    ["uuid", "uuid", "uuid", "text", "integer", "uuid", "text"],
  );
  assert.equal(mgrNotesUpd.version, 3);

  const mgrWhUpd = await serviceRpc(
    db,
    "branch_upsert_warehouse_v1",
    [
      MANAGER_BN.auth,
      MANAGER_BN.app,
      cnBnId,
      defaultBnWh.warehouse_id,
      null,
      "Kho Chính CN Bắc Ninh",
      "PHYSICAL",
      CUSTODIAN_BN_1.app,
      "Tầng 1 số 18 Lý Thái Tổ",
      "Kho thiết bị văn phòng",
      true,
      1,
      nextUuid(),
      computeBranchRequestFingerprint({ op: "mgr_wh_ok" }),
    ],
    [
      "uuid",
      "uuid",
      "uuid",
      "uuid",
      "text",
      "text",
      "text",
      "uuid",
      "text",
      "text",
      "boolean",
      "integer",
      "uuid",
      "text",
    ],
  );
  assert.equal(mgrWhUpd.version, 2);

  await assert.rejects(
    () =>
      serviceRpc(
        db,
        "branch_update_notes_v1",
        [
          MANAGER_BN.auth,
          MANAGER_BN.app,
          cnHpId,
          "Sửa trộm CN Hải Phòng",
          1,
          nextUuid(),
          computeBranchRequestFingerprint({ op: "mgr_other_branch_denied" }),
        ],
        ["uuid", "uuid", "uuid", "text", "integer", "uuid", "text"],
      ),
    (err) => err.code === "42501" && /BRANCH_FORBIDDEN/.test(err.message),
  );

  // 3) Ordinary employee STAFF_REGULAR (STAFF_DIRECTORY): stripped directory view ONLY
  const staffNav = await serviceRpc(
    db,
    "branch_check_nav_access_v1",
    [STAFF_REGULAR.auth, STAFF_REGULAR.app],
    ["uuid", "uuid"],
  );
  assert.equal(staffNav.has_branch_hub_access, false);

  const staffList = await serviceRpc(
    db,
    "branch_list_v1",
    [STAFF_REGULAR.auth, STAFF_REGULAR.app, null, "ALL", "ALL"],
    ["uuid", "uuid", "text", "text", "text"],
  );
  assert.equal(staffList.viewer.tier, "STAFF_DIRECTORY");
  assert.deepEqual(staffList.employee_options, []);
  for (const item of staffList.items) {
    assert.equal(item.latitude, null);
    assert.equal(item.longitude, null);
    assert.equal(item.lease_summary, null);
  }

  const staffDetail = await serviceRpc(
    db,
    "branch_get_detail_v1",
    [STAFF_REGULAR.auth, STAFF_REGULAR.app, cnBnId],
    ["uuid", "uuid", "uuid"],
  );
  assert.equal(staffDetail.permissions.tier, "STAFF_DIRECTORY");
  assert.equal(staffDetail.permissions.can_view_full_tabs, false);
  assert.equal(staffDetail.profile.lease, null);
  assert.equal(staffDetail.profile.latitude, null);
  assert.equal(staffDetail.profile.longitude, null);
  assert.equal(staffDetail.profile.operational_notes, "");
  assert.equal(staffDetail.profile.current_manager.display_name, MANAGER_BN.fullName);
  assert.deepEqual(staffDetail.warehouses, []);
  assert.deepEqual(staffDetail.leaders, []);
  assert.deepEqual(staffDetail.staff.assignments, []);
  assert.equal(staffDetail.staff.active_assigned_count, 1);
  assert.deepEqual(staffDetail.projects.linked_projects, []);
  assert.deepEqual(staffDetail.attachments, []);
  assert.deepEqual(staffDetail.events, []);

  // Disabled account fails closed with 42501 (and false on check_nav_access)
  const disabledNav = await serviceRpc(
    db,
    "branch_check_nav_access_v1",
    [DISABLED_USER.auth, DISABLED_USER.app],
    ["uuid", "uuid"],
  );
  assert.equal(disabledNav.has_branch_hub_access, false);
  await assert.rejects(
    () =>
      serviceRpc(
        db,
        "branch_list_v1",
        [DISABLED_USER.auth, DISABLED_USER.app, null, "ALL", "ALL"],
        ["uuid", "uuid", "text", "text", "text"],
      ),
    (err) => err.code === "42501",
  );

  // Revoking MANAGER_BN allows assigning replacement MANAGER_BN_2 today while blocking historical overlap
  await serviceRpc(
    db,
    "branch_revoke_leader_v1",
    [
      HR_OPERATOR.auth,
      HR_OPERATOR.app,
      cnBnId,
      mgrAssign1.assignment_id,
      TODAY_VN,
      "Bàn giao Trưởng chi nhánh",
      1,
      nextUuid(),
      computeBranchRequestFingerprint({ op: "revoke_mgr1" }),
    ],
    ["uuid", "uuid", "uuid", "uuid", "date", "text", "integer", "uuid", "text"],
  );

  await assert.rejects(
    () =>
      serviceRpc(
        db,
        "branch_assign_leader_v1",
        [
          HR_OPERATOR.auth,
          HR_OPERATOR.app,
          cnBnId,
          MANAGER_BN_2.app,
          "MANAGER",
          "2026-01-15",
          "Backdated overlap",
          nextUuid(),
          computeBranchRequestFingerprint({ op: "mgr2_backdated_overlap" }),
        ],
        ["uuid", "uuid", "uuid", "uuid", "text", "date", "text", "uuid", "text"],
      ),
    (err) => err.code === "PT409" && /BRANCH_MANAGER_INTERVAL_OVERLAP/.test(err.message),
  );

  const replacementMgr = await serviceRpc(
    db,
    "branch_assign_leader_v1",
    [
      HR_OPERATOR.auth,
      HR_OPERATOR.app,
      cnBnId,
      MANAGER_BN_2.app,
      "MANAGER",
      TODAY_VN,
      "Tiếp nhận Trưởng chi nhánh mới",
      nextUuid(),
      computeBranchRequestFingerprint({ op: "mgr2_handover_today" }),
    ],
    ["uuid", "uuid", "uuid", "uuid", "text", "date", "text", "uuid", "text"],
  );
  assert.ok(replacementMgr.assignment_id);

  // Immutability trigger on branch_events blocks UPDATE and DELETE
  await assert.rejects(
    () => db.query("update public.branch_events set summary = 'Tampered'"),
    (err) => /ATTENDANCE_CHECKINS_IMMUTABLE/.test(err.message),
  );
  await assert.rejects(
    () => db.query("delete from public.branch_events"),
    (err) => /ATTENDANCE_CHECKINS_IMMUTABLE/.test(err.message),
  );

  await db.close();
});
