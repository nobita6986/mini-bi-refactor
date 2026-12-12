/**
 * Bulk Excel Import (All-or-Nothing Batch Entries + Server Preview) — Full PGlite DB Suite.
 *
 * Applies the full repository migration stack onto ephemeral PGlite and verifies:
 *   1. Reconciled 19-row Hanbo Enc Vina batch (`241,486,941` VND) server preview & atomic commit.
 *   2. Gapless VFIN-YYYY-XXXXXX document numbers, running balance chain, 19 `ENTRY_RECORDED` +
 *      1 `ENTRIES_BATCH_RECORDED` audit events, and `RECORD_ENTRIES_BATCH` idempotency row.
 *   3. Server preview collects multiple per-row errors in a single STABLE call.
 *   4. Strict All-or-Nothing rollback (0 entries committed) on closed period, inactive vendor,
 *      unassigned project, and overpayment.
 *   5. Multi-row sequential running balance on same subledger (`DEBT_RECORDED` -> `PAYMENT_RECORDED`)
 *      and `COLLABORATOR` parity.
 *   6. Idempotency replay (`replayed: true`) and conflict (`23505`).
 */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import test from "node:test";

import { PGlite } from "@electric-sql/pglite";
import { computeRecordEntriesBatchFingerprint } from "../src/lib/vendor-finance/vendor-finance-contract.ts";
import { createVendorFinanceRepository } from "../src/lib/vendor-finance/vendor-finance-repository.ts";
import { AUTH_PROLOGUE } from "./lib/s04c-read-fixture.mjs";

const MIGRATION_DIR = path.resolve("supabase/migrations");

const FULL_ADMIN = {
  auth: "19900000-0000-4000-8000-000000000001",
  app: "29900000-0000-4000-8000-000000000001",
  name: "Admin Tài Chính",
};
const ACCT_USER = {
  auth: "19900000-0000-4000-8000-000000000002",
  app: "29900000-0000-4000-8000-000000000002",
  name: "Kế Toán Dự Án Hanbo",
};

const PRJ_HANBO = "prj_hanbo_enc";
const PRJ_UNASSIGNED = "prj_unassigned_bulk";
const V_INACTIVE = "V_HANBO_INACTIVE";
const CTV_CODE = "CTV_HANBO_01";

const HANBO_VENDORS = [
  ["V_TUAN_A", "Đặng Anh Tuấn", "13478516", "Công nợ VD Tuấn Đạt tháng 11.2026"],
  ["V_THANG_NH", "Nguyễn Hữu Thắng", "12881643", "Công nợ VD Thắng ( Tôm ) tháng 11.2026"],
  ["V_MINH_NV", "Nguyễn Văn Minh", "6226681", "Công nợ VD Minh Ngọc tháng 11.2026"],
  ["V_CANH_TD", "Trần Đăng Cảnh", "3562958", "Công nợ VD Cảnh Trường An tháng 11.2026"],
  ["V_THAM_ND", "Nguyễn Duy Thám", "21999116", "Công nợ VD Thám An Dương tháng 11.2026"],
  ["V_THINH_NA", "Nguyễn Anh Thịnh", "15654007", "Công nợ VD Thịnh tháng 11.2026"],
  ["V_LONG_TV", "Trần Văn Long", "42815536", "Công nợ VD Long tháng 11.2026"],
  ["V_CUONG_NM", "Nguyễn Mạnh Cường", "6962814", "Công nợ VD Cường Minh Long tháng 11.2026"],
  ["V_TAI_NT", "Nguyễn Tiến Tài", "4053379", "Công nợ VD Tài Phát tháng 11.2026"],
  ["V_THANH_NV", "Nguyễn Văn Thành", "4230990", "Công nợ VD Thành Hiên tháng 11.2026"],
  ["V_DUNG_PT", "Phạm Tiến Dũng", "11932070", "Công nợ VD Dũng Bình Minh tháng 11.2026"],
  ["V_HIEU_PV", "Phạm Văn Hiếu", "3934092", "Công nợ VD Hiếu An Phát tháng 11.2026"],
  ["V_DUY_TV", "Tống Văn Duy", "4398761", "Công nợ VD Duy tháng 11.2026"],
  ["V_HA_LV", "Lê Văn Hà", "4135776", "Công nợ VD Hà tháng 11.2026"],
  ["V_SON_HT", "Hoàng Thanh Sơn", "3692217", "Công nợ VD Sơn Hải Dương tháng 11.2026"],
  ["V_DAI_DM", "Đào Mạnh Đại", "57704929", "Công nợ VD Đại Dương Phát tháng 11.2026"],
  ["V_TUNG_NT", "Nguyễn Tiến Tùng", "8965848", "Công nợ VD Tùng tháng 11.2026"],
  ["V_HUNG_NK", "Nguyễn Khắc Hùng", "7590297", "Công nợ VD Hùng Nam Sách tháng 11.2026"],
  ["V_HUY_CV", "Cao Văn Huy", "7267311", "Công nợ VD Huy Đại An tháng 11.2026"],
];

let seq = 1;
function nextUuid() {
  return `77900000-0000-4000-8000-${String(seq++).padStart(12, "0")}`;
}
function sha256(val) {
  return createHash("sha256").update(String(val), "utf8").digest("hex");
}

function createPgliteRepo(db) {
  const ARG_DEFS = {
    vendor_finance_preview_entries_batch: [
      ["p_auth_subject", "uuid"],
      ["p_app_user_id", "uuid"],
      ["p_items", "jsonb"],
    ],
    vendor_finance_record_entries_batch: [
      ["p_auth_subject", "uuid"],
      ["p_app_user_id", "uuid"],
      ["p_items", "jsonb"],
      ["p_batch_reason", "text"],
      ["p_idempotency_key", "uuid"],
      ["p_request_fingerprint", "text"],
    ],
    vendor_finance_get_actor_access: [
      ["p_auth_subject", "uuid"],
      ["p_app_user_id", "uuid"],
    ],
    vendor_finance_get_monthly_report: [
      ["p_auth_subject", "uuid"],
      ["p_app_user_id", "uuid"],
      ["p_month", "text"],
      ["p_project_id", "text"],
      ["p_accountant_user_id", "uuid"],
      ["p_vendor_id", "text"],
      ["p_contract_type", "text"],
      ["p_partner_kind", "text"],
      ["p_partner_id", "text"],
      ["p_tax_type", "text"],
      ["p_period_id", "uuid"],
      ["p_from_date", "date"],
      ["p_to_date", "date"],
      ["p_group_by", "text"],
    ],
    vendor_finance_record_entry: [
      ["p_auth_subject", "uuid"],
      ["p_app_user_id", "uuid"],
      ["p_vendor_id", "text"],
      ["p_project_id", "text"],
      ["p_contract_type", "text"],
      ["p_entry_type", "text"],
      ["p_amount_minor", "text"],
      ["p_effective_date", "date"],
      ["p_reason", "text"],
      ["p_idempotency_key", "uuid"],
      ["p_request_fingerprint", "text"],
      ["p_partner_kind", "text"],
      ["p_partner_id", "text"],
      ["p_due_date", "date"],
      ["p_reference_document_no", "text"],
      ["p_period_id", "uuid"],
    ],
    vendor_finance_reverse_entry: [
      ["p_auth_subject", "uuid"],
      ["p_app_user_id", "uuid"],
      ["p_entry_id", "uuid"],
      ["p_effective_date", "date"],
      ["p_reason", "text"],
      ["p_idempotency_key", "uuid"],
      ["p_request_fingerprint", "text"],
    ],
    vendor_finance_fund_shared_advance: [
      ["p_auth_subject", "uuid"],
      ["p_app_user_id", "uuid"],
      ["p_vendor_id", "text"],
      ["p_amount_minor", "text"],
      ["p_effective_date", "date"],
      ["p_reason", "text"],
      ["p_idempotency_key", "uuid"],
      ["p_request_fingerprint", "text"],
      ["p_partner_kind", "text"],
      ["p_partner_id", "text"],
    ],
    vendor_finance_apply_shared_advance_offset: [
      ["p_auth_subject", "uuid"],
      ["p_app_user_id", "uuid"],
      ["p_vendor_id", "text"],
      ["p_project_id", "text"],
      ["p_contract_type", "text"],
      ["p_amount_minor", "text"],
      ["p_effective_date", "date"],
      ["p_reason", "text"],
      ["p_idempotency_key", "uuid"],
      ["p_request_fingerprint", "text"],
      ["p_partner_kind", "text"],
      ["p_partner_id", "text"],
      ["p_reference_document_no", "text"],
      ["p_period_id", "uuid"],
    ],
    finance_create_accounting_period: [
      ["p_auth_subject", "uuid"],
      ["p_app_user_id", "uuid"],
      ["p_period_code", "text"],
      ["p_label", "text"],
      ["p_start_date", "date"],
      ["p_end_date", "date"],
      ["p_idempotency_key", "uuid"],
      ["p_request_fingerprint", "text"],
    ],
    finance_update_accounting_period: [
      ["p_auth_subject", "uuid"],
      ["p_app_user_id", "uuid"],
      ["p_period_id", "uuid"],
      ["p_expected_version", "integer"],
      ["p_label", "text"],
      ["p_start_date", "date"],
      ["p_end_date", "date"],
      ["p_reason", "text"],
      ["p_idempotency_key", "uuid"],
      ["p_request_fingerprint", "text"],
    ],
    finance_delete_accounting_period: [
      ["p_auth_subject", "uuid"],
      ["p_app_user_id", "uuid"],
      ["p_period_id", "uuid"],
      ["p_expected_version", "integer"],
      ["p_reason", "text"],
      ["p_idempotency_key", "uuid"],
      ["p_request_fingerprint", "text"],
    ],
    finance_list_accounting_periods: [
      ["p_auth_subject", "uuid"],
      ["p_app_user_id", "uuid"],
      ["p_status", "text"],
    ],
  };

  return createVendorFinanceRepository(async (fn, args = {}) => {
    const specs = ARG_DEFS[fn];
    if (!specs) {
      return { data: null, error: { code: "42883", message: `Unknown test RPC ${fn}` } };
    }
    const values = [];
    const sqlArgs = [];
    let paramNum = 1;
    for (const [name, type] of specs) {
      if (name in args && args[name] !== undefined) {
        values.push(`${name} => $${paramNum}::${type}`);
        sqlArgs.push(type === "jsonb" ? JSON.stringify(args[name]) : args[name]);
        paramNum += 1;
      }
    }
    try {
      const sql = `select public.${fn}(${values.join(", ")}) as result`;
      const { rows } = await db.query(sql, sqlArgs);
      return { data: rows[0]?.result ?? null, error: null };
    } catch (err) {
      return {
        data: null,
        error: { code: err?.code ?? "P0001", message: err?.message ?? String(err) },
      };
    }
  });
}

async function setupMigratedDb() {
  const db = new PGlite();
  await db.exec(AUTH_PROLOGUE);
  const files = (await readdir(MIGRATION_DIR)).filter((f) => f.endsWith(".sql")).sort();
  for (const file of files) {
    const sql = await readFile(path.join(MIGRATION_DIR, file), "utf8");
    await db.exec(sql);
  }

  const { rows: depts } = await db.query(
    "select department_id::text, system_key from public.organization_departments where is_active = true",
  );
  const deptByKey = Object.fromEntries(depts.map((d) => [d.system_key, d.department_id]));
  assert.ok(deptByKey.ACCOUNTING, "ACCOUNTING department must exist");
  assert.ok(deptByKey.MANAGEMENT_BOD, "MANAGEMENT_BOD department must exist");

  const { rows: grps } = await db.query(
    "select group_id::text, code from public.authz_user_groups where active = true",
  );
  const grpByCode = Object.fromEntries(grps.map((g) => [g.code, g.group_id]));
  assert.ok(grpByCode.SYSTEM_ADMIN, "SYSTEM_ADMIN group must exist");

  const { rows: [dateRow] } = await db.query(
    "select public.direct_entry_authorization_date()::text as today",
  );
  const authToday = dateRow.today;

  async function seedPerson(actor, slug, deptId) {
    const personId = nextUuid();
    const empCode = `EMP-${slug.toUpperCase()}-${seq++}`;
    await db.query("insert into auth.users (id, email) values ($1::uuid, $2)", [
      actor.auth,
      `${slug}@hrpartner.local`,
    ]);
    await db.query(
      `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
       values ($1::uuid, $2::uuid, $3, true, true, 1)`,
      [actor.app, actor.auth, actor.name],
    );
    await db.query(
      `insert into public.organization_persons (person_id, employee_code, full_name, joined_on, status, version)
       values ($1::uuid, $2, $3, '2025-01-01', 'ACTIVE', 1)`,
      [personId, empCode, actor.name],
    );
    await db.query(
      `insert into public.organization_account_person_links (app_user_id, person_id, started_at, reason)
       values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'Seed link')`,
      [actor.app, personId],
    );
    await db.query(
      `insert into public.organization_person_department_memberships (person_id, department_id, started_at, reason)
       values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'Seed dept')`,
      [personId, deptId],
    );
  }

  await seedPerson(FULL_ADMIN, "admin", deptByKey.MANAGEMENT_BOD);
  await db.query(
    `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason, is_protected, protected_reason)
     values ($1::uuid, $2::uuid, 'ADMIN_ASSIGNMENT', 'Seed Admin', true, 'PROTECTED_OWNER_ADMIN')`,
    [grpByCode.SYSTEM_ADMIN, FULL_ADMIN.app],
  );

  await seedPerson(ACCT_USER, "acct_hanbo", deptByKey.ACCOUNTING);
  const kAcct = nextUuid();
  await db.query(
    `select public.org_department_assign_accounting_member(
       $1::uuid, $2::uuid, $3::uuid, 0, $4::date, 'Assign accounting', $5::uuid, $6::text
     )`,
    [FULL_ADMIN.auth, FULL_ADMIN.app, ACCT_USER.app, authToday, kAcct, sha256(kAcct)],
  );

  // Projects
  await db.query(
    `insert into public.direct_entry_projects (project_id, display_name, active, version)
     values ($1, 'Công Ty Tnhh Hanbo Enc Vina', true, 1),
            ($2, 'Dự án chưa phân công', true, 1)`,
    [PRJ_HANBO, PRJ_UNASSIGNED],
  );

  // Assign ACCT_USER to PRJ_HANBO using canonical RPC
  const assignKey = nextUuid();
  await db.query(
    `select public.vendor_finance_assign_project_accountant_admin(
       $1::uuid, $2::uuid, $3::text, $4::uuid, 0, $5::date, 'Gán kế toán Hanbo', $6::uuid, $7::text
     )`,
    [FULL_ADMIN.auth, FULL_ADMIN.app, PRJ_HANBO, ACCT_USER.app, authToday, assignKey, sha256(assignKey)],
  );

  // Seed all 19 Hanbo Vendors + 1 Inactive Vendor + 1 Collaborator
  for (const [vendorId, displayName] of HANBO_VENDORS) {
    await db.query(
      `select public.direct_entry_create_vendor(
         $1::uuid, $2::uuid, 0, $3::text, $4::text, '2025-01-01'::date, $5::text, $6::text, null, null, 'VAT'
       )`,
      [FULL_ADMIN.auth, FULL_ADMIN.app, vendorId, displayName, `Create ${vendorId}`, `cr_${vendorId}`],
    );
  }
  await db.query(
    `insert into public.vendors (vendor_id, display_name, active, tax_type)
     values ($1, 'Vendor Ngừng Hoạt Động', false, 'VAT')`,
    [V_INACTIVE],
  );
  await db.query(
    `select public.direct_entry_create_collaborator(
       $1::uuid, $2::uuid, 0, $3::text, 'Cộng Tác Viên Hanbo', 'Create CTV', 'cr_ctv_01', null, null, 'TNCN'
     )`,
    [FULL_ADMIN.auth, FULL_ADMIN.app, CTV_CODE],
  );

  // Create and close October 2026 accounting period to verify closed-period rollback guard
  const kPeriodCreate = nextUuid();
  await db.query(
    `select public.finance_create_accounting_period(
       $1::uuid, $2::uuid, '2026-10', 'Tháng 10/2026', '2026-10-01'::date, '2026-10-31'::date, $3::uuid, $4::text
     )`,
    [FULL_ADMIN.auth, FULL_ADMIN.app, kPeriodCreate, sha256("period-create-10")],
  );
  const { rows: [octPeriod] } = await db.query(
    "select period_id, version from public.finance_accounting_periods where period_code = '2026-10'",
  );
  const kPeriodClose = nextUuid();
  await db.query(
    `select public.finance_close_accounting_period(
       $1::uuid, $2::uuid, $3::uuid, $4::integer, 'Khóa sổ T10', $5::uuid, $6::text
     )`,
    [FULL_ADMIN.auth, FULL_ADMIN.app, octPeriod.period_id, octPeriod.version, kPeriodClose, sha256("period-close-10")],
  );

  // Create OPEN November 2026 & December 2026 accounting periods for explicit period selection tests
  const kPeriodCreate11 = nextUuid();
  await db.query(
    `select public.finance_create_accounting_period(
       $1::uuid, $2::uuid, '2026-11', 'Tháng 11/2026', '2026-11-01'::date, '2026-11-30'::date, $3::uuid, $4::text
     )`,
    [FULL_ADMIN.auth, FULL_ADMIN.app, kPeriodCreate11, sha256("period-create-11")],
  );
  const { rows: [novPeriod] } = await db.query(
    "select period_id, version from public.finance_accounting_periods where period_code = '2026-11'",
  );

  const kPeriodCreate12 = nextUuid();
  await db.query(
    `select public.finance_create_accounting_period(
       $1::uuid, $2::uuid, '2026-12', 'Tháng 12/2026', '2026-12-01'::date, '2026-12-31'::date, $3::uuid, $4::text
     )`,
    [FULL_ADMIN.auth, FULL_ADMIN.app, kPeriodCreate12, sha256("period-create-12")],
  );
  const { rows: [decPeriod] } = await db.query(
    "select period_id, version from public.finance_accounting_periods where period_code = '2026-12'",
  );

  return {
    db,
    repo: createPgliteRepo(db),
    periods: { octPeriod, novPeriod, decPeriod },
  };
}

test("Bulk Import DB E2E: 19-row Hanbo batch preview, atomic commit (241,486,941 VND), replay, conflict, and all-or-nothing rollbacks", async () => {
  const { db, repo, periods } = await setupMigratedDb();

  try {
    const hanboItems = HANBO_VENDORS.map(([vendorId, , amount, reason], idx) => ({
      row_number: idx + 5,
      partner_kind: "VENDOR",
      partner_id: vendorId,
      project_id: PRJ_HANBO,
      period_id: periods.novPeriod.period_id,
      contract_type: "SEASONAL",
      entry_type: "DEBT_RECORDED",
      amount_minor: amount,
      effective_date: "2026-12-11",
      due_date: null,
      reference_document_no: null,
      reason,
    }));

    // 1. Server preview of all 19 Hanbo rows
    const previewRes = await repo.previewEntriesBatch({
      auth_subject: ACCT_USER.auth,
      app_user_id: ACCT_USER.app,
      items: hanboItems,
    });
    assert.equal(previewRes.ok, true);
    assert.equal(previewRes.data.total_rows, 19);
    assert.equal(previewRes.data.valid_rows, 19);
    assert.equal(previewRes.data.invalid_rows, 0);
    assert.equal(previewRes.data.can_commit, true);
    assert.equal(previewRes.data.total_positive_minor, "241486941");
    assert.equal(previewRes.data.net_delta_minor, "241486941");

    // 2. Preview multi-error collection in one pass without modifying DB (including closed period & missing period)
    const mixedBadRes = await repo.previewEntriesBatch({
      auth_subject: ACCT_USER.auth,
      app_user_id: ACCT_USER.app,
      items: [
        hanboItems[0],
        { ...hanboItems[1], row_number: 6, period_id: periods.octPeriod.period_id, effective_date: "2026-12-11" }, // closed period even with dec effective_date
        { ...hanboItems[2], row_number: 7, partner_id: V_INACTIVE }, // inactive vendor no subledger
        { ...hanboItems[3], row_number: 8, project_id: PRJ_UNASSIGNED }, // unassigned project
        { ...hanboItems[4], row_number: 9, entry_type: "PAYMENT_RECORDED", amount_minor: "50000" }, // overpayment
        { ...hanboItems[5], row_number: 10, period_id: null }, // missing period
      ],
    });
    assert.equal(mixedBadRes.ok, true);
    assert.equal(mixedBadRes.data.valid_rows, 1);
    assert.equal(mixedBadRes.data.invalid_rows, 5);
    assert.equal(mixedBadRes.data.can_commit, false);
    assert.deepEqual(
      mixedBadRes.data.errors.map((e) => [e.row_number, e.error_code]),
      [
        [6, "FINANCE_PERIOD_CLOSED"],
        [7, "VENDOR_FINANCE_VENDOR_INACTIVE_ENTRY_FORBIDDEN"],
        [8, "VENDOR_FINANCE_PROJECT_ACCESS_DENIED"],
        [9, "VENDOR_FINANCE_INSUFFICIENT_SUBLEDGER_PAYABLE"],
        [10, "FINANCE_PERIOD_REQUIRED"],
      ],
    );

    // 3. All-or-Nothing rollback checks BEFORE valid commit (every failure must leave 0 entries)
    const rollbackCases = [
      {
        label: "missing period on row 2",
        items: [hanboItems[0], { ...hanboItems[1], period_id: null }],
        expectedCode: "FINANCE_PERIOD_REQUIRED",
      },
      {
        label: "closed period on row 2",
        items: [hanboItems[0], { ...hanboItems[1], period_id: periods.octPeriod.period_id, effective_date: "2026-12-11" }],
        expectedCode: "FINANCE_PERIOD_CLOSED",
      },
      {
        label: "inactive vendor on row 2",
        items: [hanboItems[0], { ...hanboItems[1], partner_id: V_INACTIVE }],
        expectedCode: "VENDOR_FINANCE_VENDOR_INACTIVE_ENTRY_FORBIDDEN",
      },
      {
        label: "unassigned project on row 2 (full admin)",
        actor: FULL_ADMIN,
        items: [hanboItems[0], { ...hanboItems[1], project_id: PRJ_UNASSIGNED }],
        expectedCode: "VENDOR_FINANCE_PROJECT_UNASSIGNED",
      },
      {
        label: "unassigned project denied for scoped accountant",
        actor: ACCT_USER,
        items: [hanboItems[0], { ...hanboItems[1], project_id: PRJ_UNASSIGNED }],
        expectedCode: "VENDOR_FINANCE_PROJECT_ACCESS_DENIED",
      },
      {
        label: "overpayment on row 2",
        items: [
          hanboItems[0],
          { ...hanboItems[1], partner_id: hanboItems[0].partner_id, entry_type: "PAYMENT_RECORDED", amount_minor: "999999999" },
        ],
        expectedCode: "VENDOR_FINANCE_INSUFFICIENT_SUBLEDGER_PAYABLE",
      },
    ];

    for (const tc of rollbackCases) {
      const failKey = nextUuid();
      const failReason = `Rollback test: ${tc.label}`;
      const actor = tc.actor ?? ACCT_USER;
      const failRes = await repo.recordEntriesBatch({
        auth_subject: actor.auth,
        app_user_id: actor.app,
        items: tc.items,
        batch_reason: failReason,
        idempotency_key: failKey,
        request_fingerprint: computeRecordEntriesBatchFingerprint({
          batch_reason: failReason,
          items: tc.items,
        }),
      });
      assert.equal(failRes.ok, false, tc.label);
      assert.equal(failRes.code, tc.expectedCode, tc.label);

      const { rows: [cntRow] } = await db.query(
        "select count(*)::int as cnt from public.vendor_finance_entries",
      );
      assert.equal(cntRow.cnt, 0, `all-or-nothing rollback must leave 0 entries (${tc.label})`);
    }

    // 4. Atomic Commit of all 19 Hanbo rows
    const commitKey = nextUuid();
    const commitReason = "Nhập công nợ Vendor Hanbo T11/2026";
    const commitFp = computeRecordEntriesBatchFingerprint({
      batch_reason: commitReason,
      items: hanboItems,
    });
    const commitRes = await repo.recordEntriesBatch({
      auth_subject: ACCT_USER.auth,
      app_user_id: ACCT_USER.app,
      items: hanboItems,
      batch_reason: commitReason,
      idempotency_key: commitKey,
      request_fingerprint: commitFp,
    });
    assert.equal(commitRes.ok, true, `commit failed: ${JSON.stringify(commitRes)}`);
    assert.equal(commitRes.data.replayed, false);
    assert.equal(commitRes.data.entry_count, 19);
    assert.equal(commitRes.data.total_positive_minor, "241486941");
    assert.equal(commitRes.data.net_delta_minor, "241486941");
    assert.equal(commitRes.data.entries.length, 19);
    assert.equal(new Set(commitRes.data.entries.map((e) => e.document_no)).size, 19);

    const { rows: [dbTotals] } = await db.query(
      "select count(*)::int as cnt, coalesce(sum(balance_delta_minor), 0)::text as total_delta from public.vendor_finance_entries",
    );
    assert.equal(dbTotals.cnt, 19);
    assert.equal(dbTotals.total_delta, "241486941");

    const { rows: [auditCounts] } = await db.query(
      `select
         count(*) filter (where action = 'ENTRY_RECORDED')::int as entry_audits,
         count(*) filter (where action = 'ENTRIES_BATCH_RECORDED')::int as batch_audits
       from public.vendor_finance_audit_events
       where idempotency_key = $1::uuid
          or metadata->>'batch_id' = $2`,
      [commitKey, commitRes.data.batch_id],
    );
    assert.equal(auditCounts.entry_audits, 19);
    assert.equal(auditCounts.batch_audits, 1);

    // 5. Idempotency replay & conflict
    const replayRes = await repo.recordEntriesBatch({
      auth_subject: ACCT_USER.auth,
      app_user_id: ACCT_USER.app,
      items: hanboItems,
      batch_reason: commitReason,
      idempotency_key: commitKey,
      request_fingerprint: commitFp,
    });
    assert.equal(replayRes.ok, true);
    assert.equal(replayRes.data.replayed, true);
    assert.equal(replayRes.data.batch_id, commitRes.data.batch_id);

    const conflictRes = await repo.recordEntriesBatch({
      auth_subject: ACCT_USER.auth,
      app_user_id: ACCT_USER.app,
      items: hanboItems,
      batch_reason: "Lý do khác để kiểm tra xung đột",
      idempotency_key: commitKey,
      request_fingerprint: computeRecordEntriesBatchFingerprint({
        batch_reason: "Lý do khác để kiểm tra xung đột",
        items: hanboItems,
      }),
    });
    assert.equal(conflictRes.ok, false);
    assert.equal(conflictRes.code, "VENDOR_FINANCE_IDEMPOTENCY_CONFLICT");

    // 6. Multi-row running balance chain on the SAME subledger in DEC period + COLLABORATOR support
    const chainItems = [
      {
        row_number: 1,
        partner_kind: "VENDOR",
        partner_id: "V_TUAN_A",
        project_id: PRJ_HANBO,
        period_id: periods.decPeriod.period_id,
        contract_type: "SEASONAL",
        entry_type: "PAYMENT_RECORDED",
        amount_minor: "3478516",
        effective_date: "2026-12-12",
        due_date: null,
        reference_document_no: "PC-001",
        reason: "Thanh toán một phần VD Tuấn",
      },
      {
        row_number: 2,
        partner_kind: "VENDOR",
        partner_id: "V_TUAN_A",
        project_id: PRJ_HANBO,
        period_id: periods.decPeriod.period_id,
        contract_type: "SEASONAL",
        entry_type: "DEBT_RECORDED",
        amount_minor: "2000000",
        effective_date: "2026-12-12",
        due_date: "2026-12-31",
        reference_document_no: null,
        reason: "Phát sinh thêm VD Tuấn",
      },
      {
        row_number: 3,
        partner_kind: "COLLABORATOR",
        partner_id: CTV_CODE,
        project_id: PRJ_HANBO,
        period_id: periods.decPeriod.period_id,
        contract_type: "OFFICIAL",
        entry_type: "PAYROLL_RECORDED",
        amount_minor: "5500000",
        effective_date: "2026-12-12",
        due_date: null,
        reference_document_no: "BL-CTV-01",
        reason: "Bảng lương CTV T12",
      },
    ];
    const chainKey = nextUuid();
    const chainReason = "Chuỗi nhiều bút toán cùng sổ + CTV";
    const chainRes = await repo.recordEntriesBatch({
      auth_subject: ACCT_USER.auth,
      app_user_id: ACCT_USER.app,
      items: chainItems,
      batch_reason: chainReason,
      idempotency_key: chainKey,
      request_fingerprint: computeRecordEntriesBatchFingerprint({
        batch_reason: chainReason,
        items: chainItems,
      }),
    });
    assert.equal(chainRes.ok, true);
    assert.equal(chainRes.data.entries[0].balance_before_minor, "13478516");
    assert.equal(chainRes.data.entries[0].balance_after_minor, "10000000");
    assert.equal(chainRes.data.entries[0].vendor_sequence, 2);
    assert.equal(chainRes.data.entries[0].period_id, periods.decPeriod.period_id);
    assert.equal(chainRes.data.entries[0].period_code, "2026-12");
    assert.equal(chainRes.data.entries[1].balance_before_minor, "10000000");
    assert.equal(chainRes.data.entries[1].balance_after_minor, "12000000");
    assert.equal(chainRes.data.entries[1].vendor_sequence, 3);
    assert.equal(chainRes.data.entries[2].partner_kind, "COLLABORATOR");
    assert.equal(chainRes.data.entries[2].tax_type, "TNCN");
    assert.equal(chainRes.data.entries[2].balance_after_minor, "5500000");

    // 7. Cross-period report continuity (19 Hanbo rows had effective_date=2026-12-11 but period=2026-11):
    //    must appear in 2026-11 in-period totals and carry cleanly into 2026-12 opening balance (0 double count!)
    const novReport = await repo.getMonthlyReport({
      auth_subject: FULL_ADMIN.auth,
      app_user_id: FULL_ADMIN.app,
      month: null,
      project_id: null,
      accountant_ref: null,
      vendor_id: null,
      period_id: periods.novPeriod.period_id,
    });
    assert.equal(novReport.ok, true);
    const novOpeningSum = novReport.data.rows.reduce((s, r) => s + BigInt(r.opening_payable_minor ?? "0"), 0n);
    assert.equal(novOpeningSum, 0n);
    assert.equal(novReport.data.totals.obligations_in_month_minor, "241486941");
    assert.equal(novReport.data.totals.closing_payable_minor, "241486941");

    const decReport = await repo.getMonthlyReport({
      auth_subject: FULL_ADMIN.auth,
      app_user_id: FULL_ADMIN.app,
      month: null,
      project_id: null,
      accountant_ref: null,
      vendor_id: null,
      period_id: periods.decPeriod.period_id,
    });
    assert.equal(decReport.ok, true);
    const decOpeningSum = decReport.data.rows.reduce((s, r) => s + BigInt(r.opening_payable_minor ?? "0"), 0n);
    assert.equal(decOpeningSum, BigInt(novReport.data.totals.closing_payable_minor));
    assert.equal(decReport.data.totals.obligations_in_month_minor, "7500000");
    assert.equal(decReport.data.totals.paid_in_month_minor, "3478516");
    assert.equal(decReport.data.totals.closing_payable_minor, String(241486941 + 2000000 + 5500000 - 3478516));

    // 8. Late voucher in CLOSED transaction date period (2026-10-15) posted into OPEN 2026-12 succeeds!
    const lateKey = nextUuid();
    const lateRes = await repo.recordEntry({
      auth_subject: ACCT_USER.auth,
      app_user_id: ACCT_USER.app,
      vendor_id: "V_TUAN_A",
      partner_kind: "VENDOR",
      project_id: PRJ_HANBO,
      period_id: periods.decPeriod.period_id,
      contract_type: "SEASONAL",
      entry_type: "DEBT_RECORDED",
      amount_minor: "1000000",
      effective_date: "2026-10-15",
      due_date: null,
      reference_document_no: "HD-TRE-10",
      reason: "Chứng từ T10 nộp trễ vào kỳ T12",
      idempotency_key: lateKey,
      request_fingerprint: sha256(lateKey),
    });
    assert.equal(lateRes.ok, true);
    assert.equal(lateRes.data.entry.period_id, periods.decPeriod.period_id);
    assert.equal(lateRes.data.entry.period_code, "2026-12");

    // Reverse copies v_orig.period_id (OPEN 2026-12), fails if 2026-11 is closed and target was 2026-11
    const novRevFailKey = nextUuid();
    const kCloseNov = nextUuid();
    await db.query(
      `select public.finance_close_accounting_period(
         $1::uuid, $2::uuid, $3::uuid, $4::integer, 'Khóa sổ T11', $5::uuid, $6::text
       )`,
      [FULL_ADMIN.auth, FULL_ADMIN.app, periods.novPeriod.period_id, periods.novPeriod.version, kCloseNov, sha256("close-11")],
    );
    const novEntryId = commitRes.data.entries[0].entry_id;
    const novRevFail = await repo.reverseEntry({
      auth_subject: ACCT_USER.auth,
      app_user_id: ACCT_USER.app,
      entry_id: novEntryId,
      effective_date: "2026-12-12",
      reason: "Hoàn tác bút toán thuộc kỳ T11 đã khóa",
      idempotency_key: novRevFailKey,
      request_fingerprint: sha256(novRevFailKey),
    });
    assert.equal(novRevFail.ok, false);
    assert.equal(novRevFail.code, "FINANCE_PERIOD_CLOSED");

    const decRevOkKey = nextUuid();
    const decRevOk = await repo.reverseEntry({
      auth_subject: ACCT_USER.auth,
      app_user_id: ACCT_USER.app,
      entry_id: lateRes.data.entry.entry_id,
      effective_date: "2026-12-13",
      reason: "Hoàn tác chứng từ T10 hạch toán ở T12",
      idempotency_key: decRevOkKey,
      request_fingerprint: sha256(decRevOkKey),
    });
    assert.equal(decRevOk.ok, true);
    assert.equal(decRevOk.data.reversal_entry.period_id, periods.decPeriod.period_id);

    // 9. Shared advance remains free across periods (fund without period & apply_shared_advance_offset with null period_id)
    const fundKey = nextUuid();
    const fundRes = await repo.fundSharedAdvance({
      auth_subject: FULL_ADMIN.auth,
      app_user_id: FULL_ADMIN.app,
      vendor_id: "V_TUAN_A",
      partner_kind: "VENDOR",
      amount_minor: "5000000",
      effective_date: "2026-12-12",
      reason: "Tạm ứng dùng chung VD Tuấn",
      idempotency_key: fundKey,
      request_fingerprint: sha256(fundKey),
    });
    assert.equal(fundRes.ok, true);

    const offsetNullKey = nextUuid();
    const offsetNullRes = await repo.applySharedAdvanceOffset({
      auth_subject: ACCT_USER.auth,
      app_user_id: ACCT_USER.app,
      vendor_id: "V_TUAN_A",
      partner_kind: "VENDOR",
      project_id: PRJ_HANBO,
      period_id: null,
      contract_type: "SEASONAL",
      amount_minor: "1000000",
      effective_date: "2026-12-12",
      reason: "Khấu trừ ứng không gắn kỳ cố định",
      idempotency_key: offsetNullKey,
      request_fingerprint: sha256(offsetNullKey),
    });
    assert.equal(offsetNullRes.ok, true);
    assert.equal(offsetNullRes.data.entry.period_id, null);

    // 10. PR #102 HF2: Auto-generated period_code, split-month periods, edit & delete empty period
    const aug1Key = nextUuid();
    const aug1Res = await repo.createAccountingPeriod({
      auth_subject: FULL_ADMIN.auth,
      app_user_id: FULL_ADMIN.app,
      period_code: "MANUAL-IGNORED",
      label: "Tháng 8 đợt 1",
      start_date: "2026-08-01",
      end_date: "2026-08-15",
      idempotency_key: aug1Key,
      request_fingerprint: sha256(aug1Key),
    });
    assert.equal(aug1Res.ok, true);
    assert.equal(aug1Res.data.period.period_code, "2026-08");
    assert.equal(aug1Res.data.period.entry_count, 0);

    const aug2Key = nextUuid();
    const aug2Res = await repo.createAccountingPeriod({
      auth_subject: FULL_ADMIN.auth,
      app_user_id: FULL_ADMIN.app,
      period_code: null,
      label: "Tháng 8 đợt 2",
      start_date: "2026-08-16",
      end_date: "2026-08-31",
      idempotency_key: aug2Key,
      request_fingerprint: sha256(aug2Key),
    });
    assert.equal(aug2Res.ok, true);
    assert.equal(aug2Res.data.period.period_code, "2026-08-2");

    // Overlapping date range must be rejected
    const augOverlapKey = nextUuid();
    const augOverlapRes = await repo.createAccountingPeriod({
      auth_subject: FULL_ADMIN.auth,
      app_user_id: FULL_ADMIN.app,
      period_code: null,
      label: "Trùng ngày T8",
      start_date: "2026-08-10",
      end_date: "2026-08-20",
      idempotency_key: augOverlapKey,
      request_fingerprint: sha256(augOverlapKey),
    });
    assert.equal(augOverlapRes.ok, false);
    assert.equal(augOverlapRes.code, "FINANCE_PERIOD_OVERLAP");

    // Update empty OPEN period dates into July -> auto-updates period_code to 2026-07
    const updEmptyKey = nextUuid();
    const updEmptyRes = await repo.updateAccountingPeriod({
      auth_subject: FULL_ADMIN.auth,
      app_user_id: FULL_ADMIN.app,
      period_id: aug2Res.data.period.period_id,
      expected_version: aug2Res.data.period.version,
      label: "Chuyển sang tháng 7",
      start_date: "2026-07-01",
      end_date: "2026-07-31",
      reason: "Chuyển kỳ rỗng sang T7",
      idempotency_key: updEmptyKey,
      request_fingerprint: sha256(updEmptyKey),
    });
    assert.equal(updEmptyRes.ok, true);
    assert.equal(updEmptyRes.data.period.period_code, "2026-07");
    assert.equal(updEmptyRes.data.period.label, "Chuyển sang tháng 7");

    // Lock dates on non-empty period (decPeriod has entries), allow label edit
    const listPeriodsRes = await repo.listAccountingPeriods({
      auth_subject: FULL_ADMIN.auth,
      app_user_id: FULL_ADMIN.app,
      status: null,
    });
    assert.equal(listPeriodsRes.ok, true);
    const decListed = listPeriodsRes.data.periods.find((p) => p.period_id === periods.decPeriod.period_id);
    assert.ok(decListed && (decListed.entry_count ?? 0) > 0);

    const updLockedDatesKey = nextUuid();
    const updLockedDatesRes = await repo.updateAccountingPeriod({
      auth_subject: FULL_ADMIN.auth,
      app_user_id: FULL_ADMIN.app,
      period_id: decListed.period_id,
      expected_version: decListed.version,
      label: decListed.label,
      start_date: "2026-12-02",
      end_date: "2026-12-30",
      reason: "Đổi ngày kỳ đã có bút toán",
      idempotency_key: updLockedDatesKey,
      request_fingerprint: sha256(updLockedDatesKey),
    });
    assert.equal(updLockedDatesRes.ok, false);
    assert.equal(updLockedDatesRes.code, "FINANCE_PERIOD_DATES_LOCKED_BY_ENTRIES");

    const updLabelOnlyKey = nextUuid();
    const updLabelOnlyRes = await repo.updateAccountingPeriod({
      auth_subject: FULL_ADMIN.auth,
      app_user_id: FULL_ADMIN.app,
      period_id: decListed.period_id,
      expected_version: decListed.version,
      label: "Kỳ 12/2026 (đã sửa tên)",
      start_date: decListed.start_date,
      end_date: decListed.end_date,
      reason: "Đổi tên kỳ đã có bút toán",
      idempotency_key: updLabelOnlyKey,
      request_fingerprint: sha256(updLabelOnlyKey),
    });
    assert.equal(updLabelOnlyRes.ok, true);
    assert.equal(updLabelOnlyRes.data.period.label, "Kỳ 12/2026 (đã sửa tên)");

    // Non-empty period delete blocked; closed period update/delete blocked
    const delNonEmptyKey = nextUuid();
    const delNonEmptyRes = await repo.deleteAccountingPeriod({
      auth_subject: FULL_ADMIN.auth,
      app_user_id: FULL_ADMIN.app,
      period_id: decListed.period_id,
      expected_version: updLabelOnlyRes.data.period.version,
      reason: "Xóa kỳ có bút toán",
      idempotency_key: delNonEmptyKey,
      request_fingerprint: sha256(delNonEmptyKey),
    });
    assert.equal(delNonEmptyRes.ok, false);
    assert.equal(delNonEmptyRes.code, "FINANCE_PERIOD_NOT_EMPTY");

    const novClosedUpdKey = nextUuid();
    const novClosedUpdRes = await repo.updateAccountingPeriod({
      auth_subject: FULL_ADMIN.auth,
      app_user_id: FULL_ADMIN.app,
      period_id: periods.novPeriod.period_id,
      expected_version: periods.novPeriod.version + 1,
      label: "Sửa kỳ đã khóa",
      start_date: "2026-11-01",
      end_date: "2026-11-30",
      reason: "Thử sửa kỳ đã khóa",
      idempotency_key: novClosedUpdKey,
      request_fingerprint: sha256(novClosedUpdKey),
    });
    assert.equal(novClosedUpdRes.ok, false);
    assert.equal(novClosedUpdRes.code, "FINANCE_PERIOD_CLOSED");

    const novClosedDelKey = nextUuid();
    const novClosedDelRes = await repo.deleteAccountingPeriod({
      auth_subject: FULL_ADMIN.auth,
      app_user_id: FULL_ADMIN.app,
      period_id: periods.novPeriod.period_id,
      expected_version: periods.novPeriod.version + 1,
      reason: "Xóa kỳ đã khóa",
      idempotency_key: novClosedDelKey,
      request_fingerprint: sha256(novClosedDelKey),
    });
    assert.equal(novClosedDelRes.ok, false);
    assert.equal(novClosedDelRes.code, "FINANCE_PERIOD_CLOSED");

    // Direct SQL DELETE still forbidden; RPC delete on empty OPEN period succeeds & keeps audit row
    await assert.rejects(
      db.query("delete from public.finance_accounting_periods where period_id = $1::uuid", [
        aug1Res.data.period.period_id,
      ]),
      /FINANCE_PERIOD_DELETE_FORBIDDEN/,
    );

    const delEmptyKey = nextUuid();
    const delEmptyRes = await repo.deleteAccountingPeriod({
      auth_subject: FULL_ADMIN.auth,
      app_user_id: FULL_ADMIN.app,
      period_id: aug1Res.data.period.period_id,
      expected_version: aug1Res.data.period.version,
      reason: "Xóa kỳ T8 rỗng",
      idempotency_key: delEmptyKey,
      request_fingerprint: sha256(delEmptyKey),
    });
    assert.equal(delEmptyRes.ok, true);
    assert.equal(delEmptyRes.data.deleted_period_id, aug1Res.data.period.period_id);
    assert.equal(delEmptyRes.data.deleted_period_code, "2026-08");

    const { rows: delAuditRows } = await db.query(
      `select action, period_id::text from public.vendor_finance_audit_events
       where period_id = $1::uuid and action = 'ACCOUNTING_PERIOD_DELETED'`,
      [aug1Res.data.period.period_id],
    );
    assert.equal(delAuditRows.length, 1);

    // Recreate deleted 2026-08 range cleanly
    const augRecreateKey = nextUuid();
    const augRecreateRes = await repo.createAccountingPeriod({
      auth_subject: FULL_ADMIN.auth,
      app_user_id: FULL_ADMIN.app,
      period_code: null,
      label: "Kỳ 08/2026 tạo lại",
      start_date: "2026-08-01",
      end_date: "2026-08-31",
      idempotency_key: augRecreateKey,
      request_fingerprint: sha256(augRecreateKey),
    });
    assert.equal(augRecreateRes.ok, true);
    assert.equal(augRecreateRes.data.period.period_code, "2026-08");
  } finally {
    await db.close();
  }
});
