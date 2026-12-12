/**
 * PRE-W2-P1 - server XLSX builder (round-trip reload).
 *
 * Chứng minh: 20 cot dung thu tu; moi cot la text (numFmt "@"); khong co
 * cell formula/hyperlink/error; chuoi bat dau "=", "+", "-", "@" va chuoi chua tab/CR/LF van la
 * literal text; cot 18 rong khi khong co nguon ghi chu.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { buildWorkerExportXlsx, workerExportFilename } from "./worker-export-xlsx.ts";
import { WORKER_EXPORT_COLUMNS } from "./worker-export-contract.ts";

function row(overrides = {}) {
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
    general_note: "Ghi chú NLĐ",
    ...overrides,
  };
}

async function reload(bytes) {
  const excel = (await import("exceljs")).default;
  const workbook = new excel.Workbook();
  await workbook.xlsx.load(Buffer.from(bytes));
  return { excel, sheet: workbook.getWorksheet("Người lao động") };
}

test("the workbook has exactly the 26 headers in order with separate Mã NLĐ, Mã nhân viên, Nguồn Ads, and Kênh Ads", async () => {
  const { sheet } = await reload(await buildWorkerExportXlsx([row({ worker_code: "NLD-0000001" })]));
  const header = sheet.getRow(1);
  assert.deepEqual(
    WORKER_EXPORT_COLUMNS.map((_, index) => header.getCell(index + 1).value),
    WORKER_EXPORT_COLUMNS.map((column) => column.header));
  assert.equal(WORKER_EXPORT_COLUMNS.length, 26);
  assert.equal(header.getCell(1).value, "Mã NLĐ");
  assert.equal(header.getCell(2).value, "Mã nhân viên");
  assert.equal(header.getCell(15).value, "Tài khoản đăng nhập");
  assert.equal(header.getCell(24).value, "Giới tính");
  assert.equal(header.getCell(25).value, "Nguồn Ads");
  assert.equal(header.getCell(26).value, "Kênh Ads");
  assert.equal(sheet.getRow(2).getCell(1).value, "NLD-0000001");
  assert.equal(sheet.getRow(2).getCell(2).value, "hrp-2026-300001");
});

test("exports Nguồn Ads (Có/Không) and Kênh Ads (Zalo OA / Facebook / empty) as literal text", async () => {
  const { sheet } = await reload(await buildWorkerExportXlsx([
    row({ is_ads_lead: true, ads_source_channel: "ZALO_OA" }),
    row({ is_ads_lead: true, ads_source_channel: "FACEBOOK" }),
    row({ is_ads_lead: false, ads_source_channel: null }),
    row(),
  ]));
  const adsFlagIndex = WORKER_EXPORT_COLUMNS.findIndex((c) => c.key === "is_ads_lead") + 1;
  const adsChIndex = WORKER_EXPORT_COLUMNS.findIndex((c) => c.key === "ads_source_channel") + 1;
  assert.equal(adsFlagIndex, 25);
  assert.equal(adsChIndex, 26);
  assert.equal(sheet.getRow(2).getCell(adsFlagIndex).value, "Có");
  assert.equal(sheet.getRow(2).getCell(adsChIndex).value, "Zalo OA");
  assert.equal(sheet.getRow(3).getCell(adsFlagIndex).value, "Có");
  assert.equal(sheet.getRow(3).getCell(adsChIndex).value, "Facebook");
  assert.equal(sheet.getRow(4).getCell(adsFlagIndex).value, "Không");
  const r4Ch = sheet.getRow(4).getCell(adsChIndex).value;
  assert.ok(r4Ch === null || r4Ch === "");
  const r5Flag = sheet.getRow(5).getCell(adsFlagIndex).value;
  assert.ok(r5Flag === null || r5Flag === "");
  assert.equal(sheet.getRow(2).getCell(adsFlagIndex).numFmt, "@");
  assert.equal(sheet.getRow(2).getCell(adsChIndex).numFmt, "@");
});

test("exports the 3 worker_login_account_status values as literal text", async () => {
  const { sheet } = await reload(await buildWorkerExportXlsx([
    row({ worker_login_account_status: "Đã có tài khoản" }),
    row({ worker_login_account_status: "Chưa có tài khoản" }),
    row({ national_id: null, worker_login_account_status: "Thiếu CCCD" }),
  ]));
  const colIndex = WORKER_EXPORT_COLUMNS.findIndex((c) => c.key === "worker_login_account_status") + 1;
  assert.equal(sheet.getRow(2).getCell(colIndex).value, "Đã có tài khoản");
  assert.equal(sheet.getRow(3).getCell(colIndex).value, "Chưa có tài khoản");
  assert.equal(sheet.getRow(4).getCell(colIndex).value, "Thiếu CCCD");
  assert.equal(sheet.getRow(2).getCell(colIndex).numFmt, "@");
});

test("exports Giới tính at column 24 for MALE, FEMALE, OTHER, and missing/null", async () => {
  const { sheet } = await reload(await buildWorkerExportXlsx([
    row({ gender: "MALE", worker_login_account_status: "Đã có tài khoản" }),
    row({ gender: "FEMALE", worker_login_account_status: "Chưa có tài khoản" }),
    row({ gender: "OTHER", national_id: null, worker_login_account_status: "Thiếu CCCD" }),
    row({ gender: null }),
    row(),
  ]));
  const genderIndex = WORKER_EXPORT_COLUMNS.findIndex((c) => c.key === "gender") + 1;
  const loginIndex = WORKER_EXPORT_COLUMNS.findIndex((c) => c.key === "worker_login_account_status") + 1;
  assert.equal(genderIndex, 24);
  assert.equal(loginIndex, 15);
  assert.equal(sheet.getRow(2).getCell(genderIndex).value, "Nam");
  assert.equal(sheet.getRow(2).getCell(loginIndex).value, "Đã có tài khoản");
  assert.equal(sheet.getRow(3).getCell(genderIndex).value, "Nữ");
  assert.equal(sheet.getRow(3).getCell(loginIndex).value, "Chưa có tài khoản");
  assert.equal(sheet.getRow(4).getCell(genderIndex).value, "Khác");
  assert.equal(sheet.getRow(4).getCell(loginIndex).value, "Thiếu CCCD");
  for (const r of [5, 6]) {
    const val = sheet.getRow(r).getCell(genderIndex).value;
    assert.ok(val === null || val === "", `row ${r} missing gender must export empty`);
  }
  assert.equal(sheet.getRow(2).getCell(genderIndex).numFmt, "@");
});

test("all exported columns use Excel text format and leading zeros survive as string cells", async () => {
  const bytes = await buildWorkerExportXlsx([
    row({ worker_code: "NLD-0000042", national_id: "001234567890" }),
  ]);
  assert.equal(Buffer.from(bytes).includes("xl/sharedStrings.xml"), true, "workbook uses shared strings (t=s)");
  const { excel, sheet } = await reload(bytes);
  const dataRow = sheet.getRow(2);
  const index = (key) => WORKER_EXPORT_COLUMNS.findIndex((c) => c.key === key) + 1;

  const cccdCell = dataRow.getCell(index("national_id"));
  assert.equal(cccdCell.type, excel.ValueType.String);
  assert.equal(cccdCell.value, "001234567890");
  assert.equal(dataRow.getCell(index("worker_code")).value, "NLD-0000042");
  assert.equal(dataRow.getCell(index("employee_code")).value, "hrp-2026-300001");
  assert.equal(dataRow.getCell(index("phone")).value, "0900000001");
  assert.equal(dataRow.getCell(index("account_number")).value, "012345678901");
  for (const column of WORKER_EXPORT_COLUMNS) {
    assert.equal(dataRow.getCell(index(column.key)).numFmt, "@", column.key + " must be text");
  }
});

test("historical date text is exported literally while ISO YYYY-MM-DD dates normalize to DD/MM/YYYY text", async () => {
  const { excel, sheet } = await reload(await buildWorkerExportXlsx([
    row({
      date_of_birth: "14/10/1990",
      national_id_issued_at: "19901014",
      first_work_date: "2026-09-07",
      leave_date: "2026-07-09",
    }),
    row({
      date_of_birth: "2026-09-07",
      national_id_issued_at: "2026-07-09",
      first_work_date: "2026-07-09",
      leave_date: "2026-09-07",
    }),
  ]));
  const col = (key) => WORKER_EXPORT_COLUMNS.findIndex((c) => c.key === key) + 1;
  // Row 2: legacy verbatim + ISO normalized
  assert.equal(sheet.getRow(2).getCell(col("date_of_birth")).value, "14/10/1990");
  assert.equal(sheet.getRow(2).getCell(col("national_id_issued_at")).value, "19901014");
  assert.equal(sheet.getRow(2).getCell(col("first_work_date")).value, "07/09/2026");
  assert.equal(sheet.getRow(2).getCell(col("leave_date")).value, "09/07/2026");
  // Row 3: all 4 ISO date columns normalized cleanly without month/day swap
  assert.equal(sheet.getRow(3).getCell(col("date_of_birth")).value, "07/09/2026");
  assert.equal(sheet.getRow(3).getCell(col("national_id_issued_at")).value, "09/07/2026");
  assert.equal(sheet.getRow(3).getCell(col("first_work_date")).value, "09/07/2026");
  assert.equal(sheet.getRow(3).getCell(col("leave_date")).value, "07/09/2026");
  for (const key of ["date_of_birth", "national_id_issued_at", "first_work_date", "leave_date"]) {
    const cell = sheet.getRow(3).getCell(col(key));
    assert.equal(cell.type, excel.ValueType.String, `${key} must remain literal string`);
    assert.equal(cell.numFmt, "@", `${key} must keep text numFmt`);
  }
});

test("multi-episode worker exports 1 row per episode sharing Mã NLĐ and unlinked row exports empty Mã NLĐ", async () => {
  const { sheet } = await reload(await buildWorkerExportXlsx([
    row({
      worker_code: "NLD-0000010",
      employee_code: "hrp-2026-300001",
      project_display: "Dự án A",
      employment_status: "ON",
      first_work_date: "2026-09-07",
      leave_date: null,
    }),
    row({
      worker_code: "NLD-0000010",
      employee_code: "hrp-2026-300002",
      project_display: "Dự án B",
      employment_status: "OFF",
      first_work_date: "2026-07-09",
      leave_date: "2026-08-15",
      leave_reason: "Nghỉ việc",
    }),
    row({
      worker_code: null,
      employee_code: "hrp-2026-300003",
      project_display: "Dự án C",
      employment_status: "ON",
      first_work_date: "2026-10-01",
      leave_date: null,
    }),
  ]));
  const col = (key) => WORKER_EXPORT_COLUMNS.findIndex((c) => c.key === key) + 1;
  assert.equal(sheet.actualRowCount, 4); // header + 3 episodes

  // Episode 1 (ON) & Episode 2 (OFF) share Mã NLĐ with separate Mã nhân viên, project & status
  assert.equal(sheet.getRow(2).getCell(col("worker_code")).value, "NLD-0000010");
  assert.equal(sheet.getRow(2).getCell(col("employee_code")).value, "hrp-2026-300001");
  assert.equal(sheet.getRow(2).getCell(col("project_display")).value, "Dự án A");
  assert.equal(sheet.getRow(2).getCell(col("employment_status")).value, "ON");
  assert.equal(sheet.getRow(2).getCell(col("first_work_date")).value, "07/09/2026");

  assert.equal(sheet.getRow(3).getCell(col("worker_code")).value, "NLD-0000010");
  assert.equal(sheet.getRow(3).getCell(col("employee_code")).value, "hrp-2026-300002");
  assert.equal(sheet.getRow(3).getCell(col("project_display")).value, "Dự án B");
  assert.equal(sheet.getRow(3).getCell(col("employment_status")).value, "OFF");
  assert.equal(sheet.getRow(3).getCell(col("first_work_date")).value, "09/07/2026");
  assert.equal(sheet.getRow(3).getCell(col("leave_date")).value, "15/08/2026");

  // Unlinked row keeps Mã nhân viên with empty Mã NLĐ
  const unlinkedWorkerCode = sheet.getRow(4).getCell(col("worker_code")).value;
  assert.ok(unlinkedWorkerCode === "" || unlinkedWorkerCode === null);
  assert.equal(sheet.getRow(4).getCell(col("employee_code")).value, "hrp-2026-300003");
});

test("no cell is a formula/hyperlink/error; dangerous strings stay literal", async () => {
  const { excel, sheet } = await reload(await buildWorkerExportXlsx([
    row({ display_name: "=cmd|'/c calc'!A1" }),
    row({ display_name: "+1+1" }),
    row({ display_name: "-1+1" }),
    row({ display_name: "@SUM(A1)" }),
    row({ address: "line1\nline2", display_name: "=1+1" }),
    row({ bank_name: "=hyperlink()" }),
  ]));
  const forbidden = [excel.ValueType.Formula, excel.ValueType.Hyperlink, excel.ValueType.Error];
  for (let r = 2; r <= 7; r += 1) {
    const dataRow = sheet.getRow(r);
    for (let c = 1; c <= WORKER_EXPORT_COLUMNS.length; c += 1) {
      assert.ok(!forbidden.includes(dataRow.getCell(c).type),
        `cell ${r}:${c} must not be a formula/hyperlink/error`);
    }
  }
  const nameIndex = WORKER_EXPORT_COLUMNS.findIndex((c) => c.key === "display_name") + 1;
  assert.equal(sheet.getRow(2).getCell(nameIndex).value, "=cmd|'/c calc'!A1");
  assert.equal(sheet.getRow(3).getCell(nameIndex).value, "+1+1");
  assert.equal(sheet.getRow(4).getCell(nameIndex).value, "-1+1");
  assert.equal(sheet.getRow(5).getCell(nameIndex).value, "@SUM(A1)");
  assert.equal(sheet.getRow(6).getCell(nameIndex).value, "=1+1");
  const addressIndex = WORKER_EXPORT_COLUMNS.findIndex((c) => c.key === "address") + 1;
  assert.equal(sheet.getRow(6).getCell(addressIndex).value, "line1\nline2");
});

test("payment_note stays empty while general_note carries the source value", async () => {
  const { sheet } = await reload(await buildWorkerExportXlsx([
    row({ payment_note: null, general_note: "=1+1\nnote" }),
  ]));
  const paymentIndex = WORKER_EXPORT_COLUMNS.findIndex((c) => c.key === "payment_note") + 1;
  const paymentCell = sheet.getRow(2).getCell(paymentIndex);
  assert.ok(paymentCell.value === null || paymentCell.value === "",
    "the payment note cell must be empty, never fabricated");

  const noteIndex = WORKER_EXPORT_COLUMNS.findIndex((c) => c.key === "general_note") + 1;
  const noteCell = sheet.getRow(2).getCell(noteIndex);
  assert.equal(noteCell.value, "=1+1\nnote", "general_note is literal text, never a formula");
});

test("an empty authorized result still produces a header-only file", async () => {
  const { sheet } = await reload(await buildWorkerExportXlsx([]));
  assert.equal(sheet.getRow(1).getCell(1).value, "Mã NLĐ");
  assert.equal(sheet.actualRowCount, 1);
});

test("the filename carries no PII", () => {
  assert.equal(workerExportFilename("2026-10-13"), "danh-sach-nguoi-lao-dong-2026-10-13.xlsx");
  assert.match(workerExportFilename("garbage"), /^danh-sach-nguoi-lao-dong-[0-9]{4}-[0-9]{2}-[0-9]{2}\.xlsx$/);
});
