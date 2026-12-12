/**
 * PRE-W2-P1 - worker export contract (pure validator/projection).
 *
 * Khoa: body allowlist (unknown/type/enum/filter), strict row + envelope shape, khong fallback.
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  projectWorkerExportEnvelope,
  projectWorkerExportRequest,
  projectWorkerExportRow,
  WORKER_EXPORT_COLUMNS,
  WORKER_EXPORT_ROW_KEYS,
  WORKER_EXPORT_ROW_LIMIT,
} from "./worker-export-contract.ts";

function validRow(overrides = {}) {
  return {
    employee_code: "hrp-2026-300001",
    display_name: "Nguyen Van A",
    date_of_birth: "1990-01-01",
    national_id: "012345678901",
    national_id_issued_at: "2020-01-01",
    phone: "0900000001",
    address: "1 Street",
    project_display: "Project A",
    first_work_date: "2026-10-01",
    labor_type_display: "Thời vụ",
    recruiter_display: "Recruiter A",
    provider_type: "HRP",
    employment_status: "ON",
    leave_date: null,
    leave_reason: null,
    account_number: "012345678901",
    bank_name: "Bank",
    account_holder_name: "Holder",
    payment_note: null,
    general_note: "Synthetic note",
    ...overrides,
  };
}

test("the request accepts the exact allowlist and optional/null filters and reasons", () => {
  assert.deepEqual(projectWorkerExportRequest({ scope: "recruited", reason: "  ly do  " }), {
    scope: "recruited", project_id: null, recruiter_id: null, employment_status: null,
    search: null, first_work_date_from: null, first_work_date_to: null, provider_type: null,
    labor_type: null,
    reason: "ly do",
  });
  assert.deepEqual(projectWorkerExportRequest({
    scope: "managed", project_id: "proj_a", recruiter_id: null, employment_status: "OFF",
    search: "  Nguyễn  ", first_work_date_from: "2026-10-01", first_work_date_to: "2026-10-31",
    provider_type: "vendor", labor_type: "TEMPORARY",
    reason: "x",
  }), {
    scope: "managed", project_id: "proj_a", recruiter_id: null, employment_status: "OFF",
    search: "Nguyễn", first_work_date_from: "2026-10-01", first_work_date_to: "2026-10-31",
    provider_type: "vendor", labor_type: "TEMPORARY",
    reason: "x",
  });
  assert.deepEqual(projectWorkerExportRequest({ scope: "all", reason: "audit all" }), {
    scope: "all", project_id: null, recruiter_id: null, employment_status: null,
    search: null, first_work_date_from: null, first_work_date_to: null, provider_type: null,
    labor_type: null,
    reason: "audit all",
  });
  for (const reason of [undefined, null, "", "  "]) {
    const body = { scope: "team" };
    if (reason !== undefined) body.reason = reason;
    assert.deepEqual(projectWorkerExportRequest(body), {
      scope: "team", project_id: null, recruiter_id: null, employment_status: null,
      search: null, first_work_date_from: null, first_work_date_to: null, provider_type: null,
      labor_type: null,
      reason: null,
    });
  }
});

test("the request rejects unknown keys, wrong types, invalid enums and filters", () => {
  for (const body of [
    null,
    [],
    { scope: "recruited", reason: "x".repeat(4001) },
    { scope: "recruited", reason: 123 },
    { scope: "everything", reason: "x" },
    { scope: "recruited", reason: "x", idempotency_key: "abc" },
    { scope: "recruited", reason: "x", auth_subject: "s" },
    { scope: "recruited", reason: "x", project_id: "bad project" },
    { scope: "recruited", reason: "x", recruiter_id: "not-a-uuid" },
    { scope: "recruited", reason: "x", employment_status: "MAYBE" },
    { scope: "recruited", reason: "x", search: "x".repeat(101) },
    { scope: "recruited", reason: "x", first_work_date_from: "2026-02-30" },
    { scope: "recruited", reason: "x", first_work_date_from: "2026-10-15", first_work_date_to: "2026-10-01" },
    { scope: "recruited", reason: "x", provider_type: "other" },
    { scope: "recruited", reason: "x", labor_type: "" },
    { scope: "recruited", reason: "x", labor_type: "temporary" },
    { scope: "recruited", reason: "x", scope_extra: 1 },
  ]) {
    assert.equal(projectWorkerExportRequest(body), null, JSON.stringify(body));
  }
});

test("the row projection keeps the 20 fields and fails closed on malformed rows", () => {
  assert.deepEqual(Object.keys(projectWorkerExportRow(validRow())).sort(),
    [...WORKER_EXPORT_ROW_KEYS].sort());
  for (const bad of [
    null,
    validRow({ extra: 1 }),
    (() => { const r = validRow(); delete r.national_id; return r; })(),
    (() => { const r = validRow(); delete r.national_id_issued_at; return r; })(),
    (() => { const r = validRow(); delete r.general_note; return r; })(),
    validRow({ date_of_birth: "x".repeat(65) }),
    validRow({ national_id_issued_at: "x".repeat(65) }),
    validRow({ provider_type: "Other" }),
    validRow({ employment_status: "MAYBE" }),
    validRow({ payment_note: "fabricated" }),
    validRow({ general_note: "x".repeat(4001) }),
    validRow({ project_display: "" }),
    validRow({ recruiter_display: "" }),
  ]) {
    assert.equal(projectWorkerExportRow(bad), null, JSON.stringify(bad));
  }
  assert.equal("payment_note" in projectWorkerExportRow(validRow({ payment_note: "" })), true);
  assert.equal("general_note" in projectWorkerExportRow(validRow({ general_note: null })), true);
});

test("historical date-of-birth text is preserved instead of rejecting the whole export", () => {
  for (const dateValue of ["14/10/1990", "19901014", "unknown-format"]) {
    const row = projectWorkerExportRow(validRow({
      date_of_birth: dateValue,
      national_id_issued_at: dateValue,
      first_work_date: dateValue,
      leave_date: dateValue,
    }));
    assert.equal(row?.date_of_birth, dateValue);
    assert.equal(row?.national_id_issued_at, dateValue);
    assert.equal(row?.first_work_date, dateValue);
    assert.equal(row?.leave_date, dateValue);
  }
  assert.equal(projectWorkerExportRow(validRow({ date_of_birth: null }))?.date_of_birth, null);
});

test("the envelope accepts exactly ok/rows or too_many_rows/limit", () => {
  const ok = projectWorkerExportEnvelope({ status: "ok", rows: [validRow()] });
  assert.equal(ok.status, "ok");
  assert.equal(ok.rows.length, 1);
  assert.deepEqual(projectWorkerExportEnvelope({ status: "ok", rows: [] }),
    { status: "ok", rows: [] });

  assert.deepEqual(projectWorkerExportEnvelope({ status: "too_many_rows", limit: 10000 }), {
    status: "too_many_rows", limit: WORKER_EXPORT_ROW_LIMIT,
  });
  for (const bad of [
    null,
    { status: "ok" },
    { status: "ok", rows: [validRow({ extra: 1 })] },
    { status: "too_many_rows" },
    { status: "too_many_rows", limit: 9999 },
    { status: "too_many_rows", limit: 10000, rows: [] },
    { status: "done", rows: [] },
  ]) {
    assert.equal(projectWorkerExportEnvelope(bad), null, JSON.stringify(bad));
  }
});

test("the XLSX column contract has 26 ordered text columns with Mã NLĐ, Mã nhân viên, Giới tính, Nguồn Ads and Kênh Ads", () => {
  assert.equal(WORKER_EXPORT_COLUMNS.length, 26);
  assert.deepEqual(WORKER_EXPORT_COLUMNS.map((c) => c.header), [
    "Mã NLĐ", "Mã nhân viên", "Họ và tên", "Ngày sinh", "CCCD", "Ngày cấp CCCD", "Số điện thoại", "Địa chỉ", "Dự án",
    "Ngày bắt đầu", "Loại hình lao động", "Người tuyển", "Nhà cung cấp", "CTV", "Tài khoản đăng nhập",
    "Trạng thái làm việc", "Ngày nghỉ", "Lý do nghỉ", "Số tài khoản", "Ngân hàng",
    "Chủ tài khoản", "Ghi chú thanh toán", "Ghi chú", "Giới tính", "Nguồn Ads", "Kênh Ads",
  ]);
  assert.ok(WORKER_EXPORT_COLUMNS.every((column) => column.text));
  assert.equal(projectWorkerExportRow(validRow({ worker_code: "NLD-0000001" }))?.worker_code, "NLD-0000001");
  assert.equal(projectWorkerExportRow(validRow({ worker_code: null }))?.worker_code, null);
  assert.equal(projectWorkerExportRow(validRow({ worker_code: 123 })), null);

  for (const status of ["Đã có tài khoản", "Chưa có tài khoản", "Thiếu CCCD"]) {
    assert.equal(
      projectWorkerExportRow(validRow({ worker_login_account_status: status }))?.worker_login_account_status,
      status,
    );
  }
  assert.equal(projectWorkerExportRow(validRow({ worker_login_account_status: "INVALID" })), null);

  for (const gender of ["MALE", "FEMALE", "OTHER", null]) {
    assert.equal(projectWorkerExportRow(validRow({ gender }))?.gender, gender);
  }
  for (const badGender of ["INVALID", "", "Nam", 123]) {
    assert.equal(projectWorkerExportRow(validRow({ gender: badGender })), null);
  }

  assert.equal(projectWorkerExportRow(validRow({ is_ads_lead: true, ads_source_channel: "ZALO_OA" }))?.is_ads_lead, true);
  assert.equal(projectWorkerExportRow(validRow({ is_ads_lead: true, ads_source_channel: "FACEBOOK" }))?.ads_source_channel, "FACEBOOK");
  assert.equal(projectWorkerExportRow(validRow({ is_ads_lead: false, ads_source_channel: null }))?.ads_source_channel, null);
  assert.equal(projectWorkerExportRow(validRow({ is_ads_lead: "yes" })), null);
  assert.equal(projectWorkerExportRow(validRow({ ads_source_channel: "OTHER" })), null);
  assert.equal(projectWorkerExportRow(validRow({ ads_source_channel: "TIKTOK" })), null);
});
