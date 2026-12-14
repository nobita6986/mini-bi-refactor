import assert from "node:assert/strict";
import test from "node:test";

import { projectApplicationExportEnvelope } from "./applications-contract.ts";
import {
  APPLICATION_EXPORT_COLUMNS,
  applicationExportFilename,
  buildApplicationsExportXlsx,
  sanitizeSpreadsheetCellText,
} from "./applications-export-xlsx.ts";

function sampleRow(overrides = {}) {
  return {
    customer_name: "Công ty Điện tử ABC",
    industrial_park_name: "KCN Bá Thiện 2",
    province_name: "Vĩnh Phúc",
    post_status: "PUBLISHED",
    applicant_name: "Nguyễn Văn A",
    applicant_phone: "0912345678",
    submitted_at: "2026-11-28T15:30:45.123456Z",
    read_at: "2026-11-28T16:00:00.000000Z",
    ...overrides,
  };
}

async function reload(bytes) {
  const excel = (await import("exceljs")).default;
  const workbook = new excel.Workbook();
  await workbook.xlsx.load(Buffer.from(bytes));
  return { excel, sheet: workbook.getWorksheet("Đơn ứng tuyển") };
}

test("applications export XLSX has exact 5 columns in order, preserves leading zeros for read rows, and masks unread rows (SEC-22)", async () => {
  const bytes = await buildApplicationsExportXlsx([
    sampleRow({
      applicant_name: null,
      applicant_phone: null,
      read_at: null,
    }),
    sampleRow({
      applicant_phone: "01234567890",
      read_at: "2026-11-28T16:00:00.000000Z",
    }),
    // Defense-in-depth: even if caller passed non-null PII on an unread row, XLSX must leave it blank
    sampleRow({
      applicant_name: "Leaked Unread Name",
      applicant_phone: "0988777666",
      read_at: null,
    }),
  ]);
  const { sheet } = await reload(bytes);
  assert.ok(sheet);

  const headerValues = APPLICATION_EXPORT_COLUMNS.map(
    (_, index) => sheet.getRow(1).getCell(index + 1).value,
  );
  assert.deepEqual(headerValues, [
    "Tin tuyển",
    "Họ và tên",
    "Số điện thoại",
    "Thời điểm gửi",
    "Trạng thái đọc",
  ]);

  const row1 = sheet.getRow(2);
  assert.equal(row1.getCell(1).value, "Công ty Điện tử ABC - KCN Bá Thiện 2 (Vĩnh Phúc)");
  assert.ok(row1.getCell(2).value === "" || row1.getCell(2).value === null);
  assert.ok(row1.getCell(3).value === "" || row1.getCell(3).value === null);
  assert.equal(row1.getCell(4).value, "28/11/2026 22:30:45");
  assert.equal(row1.getCell(5).value, "Chưa đọc");

  const row2 = sheet.getRow(3);
  assert.equal(row2.getCell(2).value, "Nguyễn Văn A");
  assert.equal(row2.getCell(3).value, "01234567890");
  assert.equal(typeof row2.getCell(3).value, "string");
  assert.equal(row2.getCell(5).value, "Đã đọc");

  const row3 = sheet.getRow(4);
  assert.ok(row3.getCell(2).value === "" || row3.getCell(2).value === null);
  assert.ok(row3.getCell(3).value === "" || row3.getCell(3).value === null);
  assert.equal(row3.getCell(5).value, "Chưa đọc");

  for (const r of [1, 2, 3, 4]) {
    for (let c = 1; c <= 5; c += 1) {
      assert.equal(sheet.getRow(r).getCell(c).numFmt, "@", `row ${r} col ${c} numFmt`);
    }
  }
});

test("applications export XLSX neutralizes spreadsheet formula triggers and strips control chars", async () => {
  assert.equal(sanitizeSpreadsheetCellText("=1+1 Nguyen Test"), "'=1+1 Nguyen Test");
  assert.equal(sanitizeSpreadsheetCellText("  +SUM(A1)"), "'  +SUM(A1)");
  assert.equal(sanitizeSpreadsheetCellText("-1+1"), "'-1+1");
  assert.equal(sanitizeSpreadsheetCellText("@HYPERLINK()"), "'@HYPERLINK()");
  assert.equal(sanitizeSpreadsheetCellText("\t=1+1"), "' =1+1");
  assert.equal(sanitizeSpreadsheetCellText("Nguyễn\u0000\u0007 Văn A"), "Nguyễn Văn A");

  const bytes = await buildApplicationsExportXlsx([
    sampleRow({ applicant_name: "=1+1 Nguyen Test" }),
    sampleRow({ applicant_name: "+cmd|'/c calc'!A1" }),
    sampleRow({ applicant_name: "  -SUM(A1)" }),
    sampleRow({ applicant_name: "@IMPORTXML()" }),
    sampleRow({ customer_name: "=HYPERLINK(\"https://evil.example\")" }),
  ]);
  const { excel, sheet } = await reload(bytes);
  const forbidden = [
    excel.ValueType.Formula,
    excel.ValueType.Hyperlink,
    excel.ValueType.Error,
  ];
  for (let r = 2; r <= 6; r += 1) {
    const dataRow = sheet.getRow(r);
    for (let c = 1; c <= 5; c += 1) {
      assert.ok(!forbidden.includes(dataRow.getCell(c).type), `row ${r} col ${c}`);
    }
  }
  assert.equal(sheet.getRow(2).getCell(2).value, "'=1+1 Nguyen Test");
  assert.equal(sheet.getRow(3).getCell(2).value, "'+cmd|'/c calc'!A1");
  assert.equal(sheet.getRow(4).getCell(2).value, "'  -SUM(A1)");
  assert.equal(sheet.getRow(5).getCell(2).value, "'@IMPORTXML()");
  assert.equal(
    sheet.getRow(6).getCell(1).value,
    "'=HYPERLINK(\"https://evil.example\") - KCN Bá Thiện 2 (Vĩnh Phúc)",
  );
});

test("empty applications export yields header-only workbook and non-PII filename", async () => {
  const { sheet } = await reload(await buildApplicationsExportXlsx([]));
  assert.equal(sheet.rowCount, 1);
  assert.equal(
    applicationExportFilename("2026-11-28"),
    "don-ung-tuyen-2026-11-28.xlsx",
  );
  assert.match(
    applicationExportFilename("bad-name"),
    /^don-ung-tuyen-\d{4}-\d{2}-\d{2}\.xlsx$/,
  );
});

test("SEC-22: projectApplicationExportEnvelope accepts null PII for unread rows and enforces non-null PII for read rows", () => {
  const unreadMasked = sampleRow({
    applicant_name: null,
    applicant_phone: null,
    read_at: null,
  });
  const readRow = sampleRow();

  const projected = projectApplicationExportEnvelope({
    status: "ok",
    rows: [unreadMasked, readRow],
  });
  assert.deepEqual(projected, {
    status: "ok",
    rows: [unreadMasked, readRow],
  });

  // Unread row leaking applicant PII MUST fail closed (matching list_v1)
  assert.equal(
    projectApplicationExportEnvelope({
      status: "ok",
      rows: [sampleRow({ read_at: null })],
    }),
    null,
  );
  assert.equal(
    projectApplicationExportEnvelope({
      status: "ok",
      rows: [sampleRow({ applicant_name: null, read_at: null })],
    }),
    null,
  );

  // Read row missing applicant_name or applicant_phone MUST still fail closed
  assert.equal(
    projectApplicationExportEnvelope({
      status: "ok",
      rows: [sampleRow({ applicant_name: null })],
    }),
    null,
  );
  assert.equal(
    projectApplicationExportEnvelope({
      status: "ok",
      rows: [sampleRow({ applicant_phone: null })],
    }),
    null,
  );
});
