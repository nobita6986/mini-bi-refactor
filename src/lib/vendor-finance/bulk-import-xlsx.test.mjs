import assert from "node:assert/strict";
import test from "node:test";
import ExcelJS from "exceljs";

import {
  buildVendorFinanceBulkTemplateXlsx,
  matchBulkImportRowsAgainstContext,
  parseVendorFinanceBulkWorkbook,
} from "./bulk-import-xlsx.ts";

const HANBO_FIXTURE_ROWS = [
  ["Đặng Anh Tuấn", "Thời vụ", "Ghi nhận phát sinh công nợ", 13478516, "Công nợ VD Tuấn Đạt tháng 11.2026"],
  ["Nguyễn Hữu Thắng", "Thời vụ", "Ghi nhận phát sinh công nợ", 12881643, "Công nợ VD Thắng ( Tôm ) tháng 11.2026"],
  ["Nguyễn Văn Minh", "Thời vụ", "Ghi nhận phát sinh công nợ", 6226681, "Công nợ VD Minh Ngọc tháng 11.2026"],
  ["Trần Đăng Cảnh", "Thời vụ", "Ghi nhận phát sinh công nợ", 3562958, "Công nợ VD Cảnh Trường An tháng 11.2026"],
  ["Nguyễn Duy Thám", "Thời vụ", "Ghi nhận phát sinh công nợ", 21999116, "Công nợ VD Thám An Dương tháng 11.2026"],
  ["Nguyễn Anh Thịnh", "Thời vụ", "Ghi nhận phát sinh công nợ", 15654007, "Công nợ VD Thịnh tháng 11.2026"],
  ["Trần Văn Long", "Thời vụ", "Ghi nhận phát sinh công nợ", 42815536, "Công nợ VD Long tháng 11.2026"],
  ["Nguyễn Mạnh Cường", "Thời vụ", "Ghi nhận phát sinh công nợ", 6962814, "Công nợ VD Cường Minh Long tháng 11.2026"],
  ["Nguyễn Tiến Tài", "Thời vụ", "Ghi nhận phát sinh công nợ", 4053379, "Công nợ VD Tài Phát tháng 11.2026"],
  ["Nguyễn Văn Thành", "Thời vụ", "Ghi nhận phát sinh công nợ", 4230990, "Công nợ VD Thành Hiên tháng 11.2026"],
  ["Phạm Tiến Dũng", "Thời vụ", "Ghi nhận phát sinh công nợ", 11932070, "Công nợ VD Dũng Bình Minh tháng 11.2026"],
  ["Phạm Văn Hiếu", "Thời vụ", "Ghi nhận phát sinh công nợ", 3934092, "Công nợ VD Hiếu An Phát tháng 11.2026"],
  ["Tống Văn Duy", "Thời vụ", "Ghi nhận phát sinh công nợ", 4398761, "Công nợ VD Duy tháng 11.2026"],
  ["Lê Văn Hà", "Thời vụ", "Ghi nhận phát sinh công nợ", 4135776, "Công nợ VD Hà tháng 11.2026"],
  ["Hoàng Thanh Sơn", "Thời vụ", "Ghi nhận phát sinh công nợ", 3692217, "Công nợ VD Sơn Hải Dương tháng 11.2026"],
  ["Đào Mạnh Đại", "Thời vụ", "Ghi nhận phát sinh công nợ", 57704929, "Công nợ VD Đại Dương Phát tháng 11.2026"],
  ["Nguyễn Tiến Tùng", "Thời vụ", "Ghi nhận phát sinh công nợ", 8965848, "Công nợ VD Tùng tháng 11.2026"],
  ["Nguyễn Khắc Hùng", "Thời vụ", "Ghi nhận phát sinh công nợ", 7590297, "Công nợ VD Hùng Nam Sách tháng 11.2026"],
  ["Cao Văn Huy", "Thời vụ", "Ghi nhận phát sinh công nợ", 7267311, "Công nợ VD Huy Đại An tháng 11.2026"],
];

const TEST_CONTEXT = {
  projects: [
    { project_id: "PRJ_HANBO", display_name: "Công Ty Tnhh Hanbo Enc Vina", active: true },
    { project_id: "PRJ_OTHER", display_name: "Dự án Bắc Ninh", active: true },
  ],
  vendors: HANBO_FIXTURE_ROWS.map(([name], idx) => ({
    vendor_id: `V_HANBO_${String(idx + 1).padStart(2, "0")}`,
    display_name: String(name),
    active: true,
    tax_type: "VAT",
  })),
  collaborators: [
    {
      collaborator_id: "CTV_01",
      display_name: "Nguyễn Thị Hoa",
      active: true,
      tax_type: "TNCN",
    },
  ],
  periods: [
    {
      period_id: "90000000-0000-4000-8000-000000000010",
      period_code: "2026-10",
      label: "Tháng 10/2026",
      start_date: "2026-10-01",
      end_date: "2026-10-31",
      status: "CLOSED",
    },
    {
      period_id: "90000000-0000-4000-8000-000000000011",
      period_code: "2026-11",
      label: "Tháng 11/2026",
      start_date: "2026-11-01",
      end_date: "2026-11-30",
      status: "OPEN",
    },
    {
      period_id: "90000000-0000-4000-8000-000000000012",
      period_code: "2026-12",
      label: "Tháng 12/2026",
      start_date: "2026-12-01",
      end_date: "2026-12-31",
      status: "OPEN",
    },
  ],
};

test("buildVendorFinanceBulkTemplateXlsx + round-trip parse and formula injection escape", async () => {
  const bytes = await buildVendorFinanceBulkTemplateXlsx({
    authorization_date: "2026-12-11",
    default_project_name: "=CMD()",
    projects: TEST_CONTEXT.projects,
    vendors: TEST_CONTEXT.vendors.slice(0, 3),
    collaborators: TEST_CONTEXT.collaborators,
    periods: TEST_CONTEXT.periods.filter((p) => p.status === "OPEN"),
  });

  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(bytes);
  const mainSheet = wb.getWorksheet("Nhap_Cong_No");
  const refSheet = wb.getWorksheet("Danh_Muc_Tham_Chieu");
  assert.ok(mainSheet, "Nhap_Cong_No sheet exists");
  assert.ok(refSheet, "Danh_Muc_Tham_Chieu sheet exists");
  assert.equal(mainSheet.getCell("C2").value, "'=CMD()");
  assert.equal(mainSheet.getCell("E2").value, "Kỳ công nợ mặc định:");
  assert.equal(mainSheet.getCell("F2").value ?? "", "");
  assert.equal(mainSheet.getCell("G4").value, "Ngày thực hiện giao dịch");
  assert.equal(mainSheet.getCell("M4").value, "Kỳ công nợ");
  assert.equal(refSheet.getCell("K2").value, "2026-11");

  mainSheet.getCell("C2").value = "Công Ty Tnhh Hanbo Enc Vina";
  mainSheet.getCell("F2").value = "2026-11";
  mainSheet.getCell("C5").value = "Đặng Anh Tuấn";
  mainSheet.getCell("D5").value = "Thời vụ";
  mainSheet.getCell("E5").value = "Ghi nhận phát sinh công nợ";
  mainSheet.getCell("F5").value = 13478516;
  mainSheet.getCell("G5").value = new Date(Date.UTC(2026, 11, 11));
  mainSheet.getCell("H5").value = "Công nợ tháng 11";
  mainSheet.getCell("J5").value = "Vendor";

  mainSheet.getCell("C6").value = "CTV_01";
  mainSheet.getCell("D6").value = "Chính thức";
  mainSheet.getCell("E6").value = "Thanh toán công nợ";
  mainSheet.getCell("F6").value = 500000;
  mainSheet.getCell("G6").value = new Date(Date.UTC(2026, 11, 12));
  mainSheet.getCell("H6").value = "Thanh toán CTV";
  mainSheet.getCell("I6").value = "PRJ_OTHER";
  mainSheet.getCell("J6").value = "CTV";
  mainSheet.getCell("M6").value = "Tháng 12/2026";

  const filled = await wb.xlsx.writeBuffer();
  const parsed = await parseVendorFinanceBulkWorkbook(filled);
  assert.equal(parsed.sheet_default_period_raw, "2026-11");
  assert.equal(parsed.rows.length, 2);
  assert.equal(parsed.parsed_positive_total_minor, "13478516");
  assert.equal(parsed.parsed_negative_total_minor, "500000");
  assert.equal(parsed.parsed_net_delta_minor, "12978516");

  const resolved = matchBulkImportRowsAgainstContext(parsed, TEST_CONTEXT);
  assert.equal(resolved[0].ready_for_server_preview, true);
  assert.equal(resolved[0].resolved_partner_kind, "VENDOR");
  assert.equal(resolved[0].resolved_partner_id, "V_HANBO_01");
  assert.equal(resolved[0].resolved_project_id, "PRJ_HANBO");
  assert.equal(resolved[0].resolved_period_id, "90000000-0000-4000-8000-000000000011");
  assert.equal(resolved[0].api_item?.effective_date, "2026-12-11");
  assert.equal(resolved[0].api_item?.period_id, "90000000-0000-4000-8000-000000000011");

  assert.equal(resolved[1].ready_for_server_preview, true);
  assert.equal(resolved[1].resolved_partner_kind, "COLLABORATOR");
  assert.equal(resolved[1].resolved_partner_id, "CTV_01");
  assert.equal(resolved[1].resolved_project_id, "PRJ_OTHER");
  assert.equal(resolved[1].resolved_period_id, "90000000-0000-4000-8000-000000000012");
  assert.equal(resolved[1].api_item?.contract_type, "OFFICIAL");
  assert.equal(resolved[1].api_item?.entry_type, "PAYMENT_RECORDED");
});

test("parseVendorFinanceBulkWorkbook handles exact Owner C2/C4:H23 + row 24 =SUM(F5:F23) workbook layout", async () => {
  const wb = new ExcelJS.Workbook();
  const sheet = wb.addWorksheet("Sheet1");
  sheet.getCell("C2").value = "Công Ty Tnhh Hanbo Enc Vina";
  const headers = [
    "VD",
    "Loại hợp đồng (sổ riêng)",
    "Loại bút toán",
    "Số tiền nguyên dương",
    "Ngày hạch toán",
    "Lý do/ Diễn giải chứng từ",
  ];
  headers.forEach((h, idx) => {
    sheet.getCell(4, 3 + idx).value = h;
  });

  HANBO_FIXTURE_ROWS.forEach(([vendorName, contract, entryType, amount, reason], i) => {
    const r = 5 + i;
    sheet.getCell(r, 3).value = vendorName;
    sheet.getCell(r, 4).value = contract;
    sheet.getCell(r, 5).value = entryType;
    sheet.getCell(r, 6).value = amount;
    sheet.getCell(r, 7).value = new Date(Date.UTC(2026, 11, 11));
    sheet.getCell(r, 7).numFmt = "mm-dd-yy";
    sheet.getCell(r, 8).value = reason;
  });

  sheet.getCell("F24").value = { formula: "SUM(F5:F23)", result: 241486941 };

  const buf = await wb.xlsx.writeBuffer();
  const parsed = await parseVendorFinanceBulkWorkbook(buf);

  assert.equal(parsed.header_row_number, 4);
  assert.equal(parsed.sheet_default_project_raw, "Công Ty Tnhh Hanbo Enc Vina");
  assert.equal(parsed.rows.length, 19);
  assert.equal(parsed.detected_excel_total_row_number, 24);
  assert.equal(parsed.detected_excel_total_minor, "241486941");
  assert.equal(parsed.parsed_positive_total_minor, "241486941");
  assert.equal(parsed.excel_total_matches_sum, true);
  assert.ok(parsed.rows.every((row) => row.effective_date === "2026-12-11"));
  assert.ok(parsed.rows.every((row) => row.parse_errors.length === 0));

  const missingPeriodRes = matchBulkImportRowsAgainstContext(parsed, TEST_CONTEXT);
  assert.ok(missingPeriodRes.every((row) => row.period_match_status === "missing" && !row.ready_for_server_preview));

  const resolved = matchBulkImportRowsAgainstContext(parsed, TEST_CONTEXT, {
    defaultPeriodId: "90000000-0000-4000-8000-000000000011",
  });
  assert.ok(resolved.every((row) => row.ready_for_server_preview));
  assert.ok(resolved.every((row) => row.resolved_project_id === "PRJ_HANBO"));
  assert.ok(resolved.every((row) => row.resolved_period_id === "90000000-0000-4000-8000-000000000011"));

  const closedPeriodRes = matchBulkImportRowsAgainstContext(parsed, TEST_CONTEXT, {
    defaultPeriodId: "90000000-0000-4000-8000-000000000010",
  });
  assert.ok(closedPeriodRes.every((row) => row.period_match_status === "closed" && !row.ready_for_server_preview));
});

test("parseVendorFinanceBulkWorkbook rejects formulas in data rows, fractional/zero amounts, and handles ambiguous text dates + unmatched partners", async () => {
  const wb = new ExcelJS.Workbook();
  const sheet = wb.addWorksheet("Import");
  sheet.getRow(1).values = [
    null,
    "VD",
    "Loại hợp đồng",
    "Loại bút toán",
    "Số tiền",
    "Ngày hạch toán",
    "Lý do",
  ];
  sheet.getRow(2).values = [null, "Đặng Anh Tuấn", "Thời vụ", "Ghi nhận phát sinh công nợ", 100.5, "11/12/2026", "Số lẻ"];
  sheet.getRow(3).values = [null, "Đặng Anh Tuấn", "Thời vụ", "Ghi nhận phát sinh công nợ", { formula: "100*2", result: 200 }, "2026-12-11", "Công thức"];
  sheet.getRow(4).values = [null, "Đối tác lạ XYZ", "Thời vụ", "Tạm ứng", 0, "11/12/2026", ""];

  const buf = await wb.xlsx.writeBuffer();
  const parsedDmy = await parseVendorFinanceBulkWorkbook(buf, { defaultDateOrder: "DMY" });
  assert.equal(parsedDmy.rows[0].effective_date, "2026-12-11");
  assert.equal(parsedDmy.rows[0].effective_date_ambiguous, true);
  assert.ok(parsedDmy.rows[0].parse_errors.some((e) => e.includes("nguyên VND")));

  assert.ok(parsedDmy.rows[1].parse_errors.some((e) => e.includes("công thức Excel")));
  assert.ok(parsedDmy.rows[2].parse_errors.some((e) => e.includes("Tạm ứng")));
  assert.ok(parsedDmy.rows[2].parse_errors.some((e) => e.includes("> 0 VND")));
  assert.ok(parsedDmy.rows[2].parse_errors.some((e) => e.includes("Lý do")));

  const parsedMdy = await parseVendorFinanceBulkWorkbook(buf, { defaultDateOrder: "MDY" });
  assert.equal(parsedMdy.rows[0].effective_date, "2026-11-12");

  const matched = matchBulkImportRowsAgainstContext(parsedDmy, TEST_CONTEXT);
  assert.equal(matched[2].partner_match_status, "unmatched");
  assert.equal(matched[2].project_match_status, "missing");
  assert.equal(matched[2].period_match_status, "missing");
  assert.equal(matched[2].ready_for_server_preview, false);
});

test("SEC-20 & SEC-32: bulk-import escapes leading-whitespace formulas and parses sparse high-row-index workbooks without scanning empty rows", async () => {
  const tplBytes = await buildVendorFinanceBulkTemplateXlsx({
    default_project_name: "  +SUM(A1)",
    projects: [{ project_id: "\tPRJ_TAB", display_name: "  @Dự án", active: true }],
  });
  const tplWb = new ExcelJS.Workbook();
  await tplWb.xlsx.load(tplBytes);
  assert.equal(tplWb.getWorksheet("Nhap_Cong_No").getCell("C2").value, "'  +SUM(A1)");
  assert.equal(tplWb.getWorksheet("Danh_Muc_Tham_Chieu").getCell("D2").value, "'\tPRJ_TAB");
  assert.equal(tplWb.getWorksheet("Danh_Muc_Tham_Chieu").getCell("E2").value, "'  @Dự án");

  // Sparse workbook with a valid data row at row 50,000 must parse fast via eachRow({ includeEmpty: false })
  const sparseWb = new ExcelJS.Workbook();
  const sheet = sparseWb.addWorksheet("Import");
  sheet.getRow(1).values = [
    null,
    "VD",
    "Loại hợp đồng",
    "Loại bút toán",
    "Số tiền",
    "Ngày hạch toán",
    "Lý do",
  ];
  sheet.getRow(50_000).values = [
    null,
    "Đặng Anh Tuấn",
    "Thời vụ",
    "Ghi nhận phát sinh công nợ",
    100000,
    "2026-12-11",
    "Sparse row",
  ];
  const sparseBuf = await sparseWb.xlsx.writeBuffer();
  const parsedSparse = await parseVendorFinanceBulkWorkbook(sparseBuf);
  assert.equal(parsedSparse.rows.length, 1);
  assert.equal(parsedSparse.rows[0].excel_row_number, 50_000);
  assert.equal(parsedSparse.rows[0].amount_minor, "100000");

  // Exceeding 500 rows aborts early
  const overWb = new ExcelJS.Workbook();
  const overSheet = overWb.addWorksheet("Import");
  overSheet.getRow(1).values = [
    null,
    "VD",
    "Loại hợp đồng",
    "Loại bút toán",
    "Số tiền",
    "Ngày hạch toán",
    "Lý do",
  ];
  for (let i = 0; i < 501; i += 1) {
    overSheet.getRow(2 + i).values = [
      null,
      "Đặng Anh Tuấn",
      "Thời vụ",
      "Ghi nhận phát sinh công nợ",
      1000,
      "2026-12-11",
      `Row ${i + 1}`,
    ];
  }
  const overBuf = await overWb.xlsx.writeBuffer();
  await assert.rejects(
    () => parseVendorFinanceBulkWorkbook(overBuf),
    /vượt quá tối đa 500 dòng/,
  );

  // Tax columns (% Thuế & Tiền thuế) parse into tax_rate_bps, tax_amount_minor, apply_tax, and api_item
  const taxWb = new ExcelJS.Workbook();
  const taxSheet = taxWb.addWorksheet("Import");
  taxSheet.getRow(1).values = [
    null,
    "VD",
    "Dự án",
    "Kỳ công nợ",
    "Loại hợp đồng",
    "Loại bút toán",
    "Số tiền",
    "% Thuế",
    "Tiền thuế",
    "Ngày thực hiện giao dịch",
    "Lý do",
  ];
  taxSheet.getRow(2).values = [
    null,
    "VND_ALPHA",
    "PRJ_NORTH",
    "P2026-12",
    "Thời vụ",
    "Ghi nhận phát sinh công nợ",
    15_000_000,
    "8%",
    1_200_000,
    "2026-12-15",
    "Phí dịch vụ có VAT 8%",
  ];
  taxSheet.getRow(3).values = [
    null,
    "VND_ALPHA",
    "PRJ_NORTH",
    "P2026-12",
    "Thời vụ",
    "Ghi nhận phát sinh công nợ",
    10_000_000,
    "0%",
    0,
    "2026-12-16",
    "Phí miễn thuế",
  ];
  const parsedTax = await parseVendorFinanceBulkWorkbook(await taxWb.xlsx.writeBuffer());
  assert.equal(parsedTax.rows.length, 2);
  assert.equal(parsedTax.rows[0].tax_rate_bps, 800);
  assert.equal(parsedTax.rows[0].tax_amount_minor, "1200000");
  assert.equal(parsedTax.rows[1].tax_rate_bps, 0);
  assert.equal(parsedTax.rows[1].tax_amount_minor, "0");

  // Negative Excel percentage-formatted numeric cell (-0.08 formatted as "-8%") must fail validation
  const negTaxWb = new ExcelJS.Workbook();
  const negTaxSheet = negTaxWb.addWorksheet("Import");
  negTaxSheet.getRow(1).values = [
    null,
    "VD",
    "Loại hợp đồng",
    "Loại bút toán",
    "Số tiền",
    "% Thuế",
    "Ngày thực hiện giao dịch",
    "Lý do",
  ];
  negTaxSheet.getRow(2).values = [
    null,
    "VND_ALPHA",
    "Thời vụ",
    "Ghi nhận phát sinh công nợ",
    10_000_000,
    -0.08,
    "2026-12-15",
    "Negative tax rate cell",
  ];
  negTaxSheet.getCell("F2").numFmt = "0%";
  const parsedNegTax = await parseVendorFinanceBulkWorkbook(await negTaxWb.xlsx.writeBuffer());
  assert.equal(parsedNegTax.rows.length, 1);
  assert.equal(parsedNegTax.rows[0].tax_rate_bps, null);
  assert.ok(parsedNegTax.rows[0].parse_errors.some((e) => e.includes("% Thuế")));
});
