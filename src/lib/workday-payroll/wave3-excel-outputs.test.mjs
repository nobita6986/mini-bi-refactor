import assert from "node:assert/strict";
import { describe, it } from "node:test";

import ExcelJS from "exceljs";

import {
  BANK_PAYOUT_MISSING_STK_HEADER_ROW,
  BANK_PAYOUT_MISSING_STK_SHEET_NAME,
  BANK_PAYOUT_ORDER_COLUMNS,
  BANK_PAYOUT_ORDER_HEADER_ROW,
  BANK_PAYOUT_ORDER_SHEET_NAME,
  buildBankPayoutOrderDownloadHeaders,
  buildBankPayoutOrderFilename,
  buildBankPayoutOrderXlsx,
  normalizeBankPayoutOrder,
} from "./bank-payout-order-xlsx.ts";
import {
  CANONICAL_PAYROLL_TEMPLATE_V2_GUIDE_SHEET_NAME,
  CANONICAL_PAYROLL_TEMPLATE_V2_HEADER_ROW,
  CANONICAL_PAYROLL_TEMPLATE_V2_SCHEMA_VERSION,
  CANONICAL_PAYROLL_TEMPLATE_V2_SHEET_NAME,
  CANONICAL_PAYROLL_V2_COLUMNS,
  buildCanonicalPayrollTemplateV2DownloadHeaders,
  buildCanonicalPayrollTemplateV2Filename,
  buildCanonicalPayrollTemplateV2Xlsx,
  parseCanonicalPayrollTemplateV2Xlsx,
  roundDownThousandPositive,
} from "./canonical-payroll-template-v2-xlsx.ts";
import {
  VENDOR_SETTLEMENT_DETAIL_SHEET_NAME,
  VENDOR_SETTLEMENT_HEADER_ROW,
  VENDOR_SETTLEMENT_SUMMARY_COLUMNS,
  VENDOR_SETTLEMENT_SUMMARY_SHEET_NAME,
  buildVendorSettlementDownloadHeaders,
  buildVendorSettlementFilename,
  buildVendorSettlementXlsx,
  normalizeVendorSettlement,
} from "./vendor-settlement-xlsx.ts";

const ACME_BRANDING = Object.freeze({
  brandName: "AcmeStaff",
  shortName: "ACME",
  companyLegalName: "Acme Staffing JSC",
  supportHotline: "1900 8888",
});

const BRAND_LEAK_RE = /hr\s*partner|\bHRP\b|0366[\s.-]?060[\s.-]?116|0366060116/i;

async function loadWorkbook(bytes) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(bytes));
  return wb;
}

function collectWorkbookText(wb) {
  const out = [wb.creator ?? ""];
  for (const ws of wb.worksheets) {
    ws.eachRow((row) => {
      row.eachCell((cell) => {
        const val = cell.value;
        if (val === null || val === undefined) return;
        if (typeof val === "object" && "result" in val) {
          out.push(String(val.result ?? ""));
        } else {
          out.push(String(val));
        }
      });
    });
  }
  return out.join("\n");
}

describe("Wave 3 · Canonical Payroll Template 2.0 (generate → edit → parse)", () => {
  it("generates exact 32-column Template 2.0 with formulas, rose/amber highlights, text STK, frozen header, protected HuongDan, and zero brand leaks", async () => {
    const bytes = await buildCanonicalPayrollTemplateV2Xlsx(
      {
        project_id: "proj_synth_value",
        project_name: "Nhà máy Synthetic Value",
        pay_stream: "TEMPORARY",
        period_month: "2026-11",
        period_label: "Tháng 11/2026",
        cycle_start_date: "2026-11-01",
        cycle_end_date: "2026-11-30",
        rows: [
          {
            worker_code: "NLD-1001",
            employee_code: "VST001",
            worker_name: "Nguyễn Văn Mẫu 1",
            recruiter_name: "Tuyển Dụng A",
            provider_type: "hrp",
            join_date: "2026-10-01",
            leave_date: null,
            bank_account_number: "001100998877",
            bank_name: "Vietcombank",
            bcc_total_hours: 208.5,
            carryover_prev_hours: 8,
            base_and_shift_salary_vnd: 8_500_000,
            allowance_bonus_vnd: 750_890,
            advance_deduction_vnd: 1_500_000,
            weekly_paid_w1_vnd: 0,
            weekly_paid_w2_vnd: 0,
            weekly_paid_w3_vnd: 0,
            weekly_paid_w4_vnd: 0,
            weekly_paid_w5_vnd: 0,
            uniform_gear_deduction_vnd: 150_000,
            late_penalty_deduction_vnd: 50_000,
            prev_negative_carryover_vnd: 0,
            note: "Bình thường",
          },
          {
            worker_code: "NLD-1002",
            employee_code: "VST002",
            worker_name: "Trần Thị Mẫu 2",
            recruiter_name: "Tuyển Dụng B",
            provider_type: "hrp",
            join_date: "2026-10-15",
            leave_date: "2026-11-18",
            bank_account_number: "000999888777",
            bank_name: "Techcombank",
            bcc_total_hours: 80,
            base_and_shift_salary_vnd: 3_000_000,
            allowance_bonus_vnd: 0,
            advance_deduction_vnd: 0,
            weekly_paid_w1_vnd: 1_800_000,
            weekly_paid_w2_vnd: 1_900_000,
            uniform_gear_deduction_vnd: 100_000,
            late_penalty_deduction_vnd: 0,
            prev_negative_carryover_vnd: 0,
            overpaid_weekly_warning: true,
            weekly_vs_bcc_diff_hours: 16.5,
            net_disposition: "PM_RECOVERY",
            note: "Nghỉ ngang sau tuần 2",
          },
          {
            worker_code: "NLD-1003",
            employee_code: "VST003",
            worker_name: "Lê Văn Mẫu 3",
            recruiter_name: "Vendor Alpha",
            provider_type: "vendor",
            vendor_name: "Vendor Alpha Co.",
            join_date: "2026-11-01",
            bank_account_number: "012345678901",
            bank_name: "MB Bank",
            bcc_total_hours: 40,
            base_and_shift_salary_vnd: 1_200_000,
            allowance_bonus_vnd: 0,
            advance_deduction_vnd: 1_500_000,
            prev_negative_carryover_vnd: 250_500,
          },
        ],
      },
      ACME_BRANDING,
    );

    const wb = await loadWorkbook(bytes);
    assert.equal(wb.creator, "AcmeStaff BI");
    assert.equal(
      BRAND_LEAK_RE.test(collectWorkbookText(wb)),
      false,
      "Expected zero brand leaks in Template 2.0",
    );

    const sheet = wb.getWorksheet(CANONICAL_PAYROLL_TEMPLATE_V2_SHEET_NAME);
    const guide = wb.getWorksheet(CANONICAL_PAYROLL_TEMPLATE_V2_GUIDE_SHEET_NAME);
    assert.ok(sheet, "Primary sheet must exist");
    assert.ok(guide, "HuongDan sheet must exist");
    assert.ok(guide.sheetProtection, "HuongDan sheet must be read-only protected");

    // Frozen header row 5
    assert.equal(sheet.views[0]?.state, "frozen");
    assert.equal(sheet.views[0]?.ySplit, CANONICAL_PAYROLL_TEMPLATE_V2_HEADER_ROW);

    // Exact 32 headers
    const expectedHeaders = [
      "STT",
      "Mã NLĐ",
      "Mã NV",
      "Họ tên",
      "Người tuyển (chuẩn BI)",
      "Nguồn (Nội bộ/Vendor)",
      "Tên Vendor",
      "Ngày vào",
      "Ngày nghỉ",
      "Số TK",
      "Ngân hàng",
      "Tổng giờ BCC",
      "Giờ gối kỳ trước",
      "Lương cơ bản + Ca",
      "Phụ cấp / Thưởng",
      "Tổng lương (Gross)",
      "Trừ ứng lương",
      "Lương tuần W1",
      "Lương tuần W2",
      "Lương tuần W3",
      "Lương tuần W4",
      "Lương tuần W5",
      "Tổng lương tuần đã chi",
      "Trừ đồ/Thẻ/Khóa",
      "Phạt muộn/dưới 3 công",
      "Gối trừ âm kỳ trước",
      "Tổng khấu trừ",
      "Thanh toán",
      "Thực nhận (làm tròn -3)",
      "Xử lý âm lương",
      "Cảnh báo công tuần",
      "Ghi chú",
    ];
    assert.equal(CANONICAL_PAYROLL_V2_COLUMNS.length, 32);
    const actualHeaders = [];
    for (let c = 1; c <= 32; c += 1) {
      actualHeaders.push(String(sheet.getRow(5).getCell(c).value));
    }
    assert.deepEqual(actualHeaders, expectedHeaders);

    // Row 6: positive row, leading-zero STK preserved as text `@`, formulas intact
    const row1 = sheet.getRow(6);
    assert.equal(row1.getCell(6).value, "Nội bộ");
    assert.equal(row1.getCell(10).value, "001100998877");
    assert.equal(row1.getCell(10).numFmt, "@");
    assert.equal(row1.getCell(16).value.formula, "N6+O6");
    assert.equal(row1.getCell(16).value.result, 9_250_890);
    assert.equal(row1.getCell(23).value.formula, "SUM(R6:V6)");
    assert.equal(row1.getCell(27).value.formula, "Q6+W6+X6+Y6+Z6");
    assert.equal(row1.getCell(27).value.result, 1_700_000);
    assert.equal(row1.getCell(28).value.formula, "P6-AA6");
    assert.equal(row1.getCell(28).value.result, 7_550_890);
    assert.equal(row1.getCell(29).value.formula, "IF(AB6>0,ROUNDDOWN(AB6,-3),AB6)");
    assert.equal(row1.getCell(29).value.result, 7_550_000);

    // Row 7: overpaid_weekly_warning highlighted in soft rose #FEE2E2, negative cols in amber #FEF3C7
    const row2 = sheet.getRow(7);
    assert.equal(row2.getCell(4).fill?.fgColor?.argb, "FFFEE2E2");
    assert.equal(row2.getCell(31).fill?.fgColor?.argb, "FFFEE2E2");
    assert.match(String(row2.getCell(31).value), /Vượt công BCC \(\+16\.5 giờ\)/);
    assert.equal(row2.getCell(29).fill?.fgColor?.argb, "FFFEF3C7");
    assert.equal(row2.getCell(29).value.result, -800_000);
    assert.equal(row2.getCell(30).value, "PM_RECOVERY");

    // Row 8: negative net (without overpaid warning) highlighted in soft amber #FEF3C7
    const row3 = sheet.getRow(8);
    assert.equal(row3.getCell(6).value, "Vendor");
    assert.equal(row3.getCell(7).value, "Vendor Alpha Co.");
    assert.equal(row3.getCell(4).fill?.fgColor?.argb, "FFFEF3C7");
    assert.equal(row3.getCell(29).value.result, -550_500);
    assert.equal(row3.getCell(30).value.result, "NEGATIVE_CARRYOVER_NEXT");

    // Edit in ExcelJS WITHOUT updating cached formula `.result` (simulating accountant edit
    // saved by a tool that does not evaluate formulas) -> parser must recalculate cleanly in TS!
    row1.getCell(14).value = 9_000_000; // bump base salary by +500,000
    row1.getCell(15).value = 250_750; // Gross becomes 9,250,750; Payable = 7,550,750 -> Net = 7,550,000
    row1.getCell(16).value = { formula: "N6+O6" }; // intentionally missing cached result
    row1.getCell(28).value = { formula: "P6-AA6" }; // intentionally missing cached result
    row1.getCell(29).value = { formula: "IF(AB6>0,ROUNDDOWN(AB6,-3),AB6)" };

    // Edit row 3 to test Vietnamese PM_RECOVERY alias
    row3.getCell(30).value = "Trừ QLDA";

    const editedBuf = new Uint8Array(await wb.xlsx.writeBuffer());
    const parsed = await parseCanonicalPayrollTemplateV2Xlsx(editedBuf);

    assert.equal(parsed.ok, true, `Unexpected parse errors: ${JSON.stringify(parsed.errors)}`);
    assert.equal(parsed.schema_version, CANONICAL_PAYROLL_TEMPLATE_V2_SCHEMA_VERSION);
    assert.equal(parsed.total_data_rows, 3);
    assert.equal(parsed.errors.length, 0);

    // Verify Row 1 recalculated accurately & preserved leading-zero STK
    const p1 = parsed.rows[0];
    assert.equal(p1.worker_code, "NLD-1001");
    assert.equal(p1.bank_account_number, "001100998877");
    assert.equal(p1.provider_type, "hrp");
    assert.equal(p1.join_date, "2026-10-01");
    assert.equal(p1.bcc_total_hours, 208.5);
    assert.equal(p1.carryover_prev_hours, 8);
    assert.equal(p1.gross_income_vnd, 9_250_750);
    assert.equal(p1.total_deduction_vnd, 1_700_000);
    assert.equal(p1.payable_before_rounding_vnd, 7_550_750);
    assert.equal(p1.net_pay_vnd, 7_550_000);
    assert.equal(p1.net_disposition, "PAYABLE");
    assert.equal(p1.overpaid_weekly_warning, false);

    // Verify Row 2 negative + overpaid warning + PM_RECOVERY
    const p2 = parsed.rows[1];
    assert.equal(p2.bank_account_number, "000999888777");
    assert.equal(p2.leave_date, "2026-11-18");
    assert.equal(p2.system_weekly_paid_total_vnd, 3_700_000);
    assert.equal(p2.net_pay_vnd, -800_000);
    assert.equal(p2.net_disposition, "PM_RECOVERY");
    assert.equal(p2.overpaid_weekly_warning, true);

    // Verify Row 3 vendor + Vietnamese PM_RECOVERY alias + exact negative amount
    const p3 = parsed.rows[2];
    assert.equal(p3.provider_type, "vendor");
    assert.equal(p3.vendor_name, "Vendor Alpha Co.");
    assert.equal(p3.bank_account_number, "012345678901");
    assert.equal(p3.prev_negative_carryover_vnd, 250_500);
    assert.equal(p3.net_pay_vnd, -550_500);
    assert.equal(p3.net_disposition, "PM_RECOVERY");

    // Verify ROUNDDOWN helper edge cases
    assert.equal(roundDownThousandPositive(4_567_999), 4_567_000);
    assert.equal(roundDownThousandPositive(999), 0);
    assert.equal(roundDownThousandPositive(0), 0);
    assert.equal(roundDownThousandPositive(-123_456), -123_456);
  });

  it("returns structured validation errors for duplicate worker codes, invalid numbers, invalid provider, and invalid disposition", async () => {
    const bytes = await buildCanonicalPayrollTemplateV2Xlsx(
      {
        project_id: "proj_err_check",
        period_month: "2026-11",
        rows: [
          {
            worker_code: "DUP-01",
            worker_name: "Người A",
            base_and_shift_salary_vnd: 5_000_000,
          },
          {
            worker_code: "DUP-01",
            worker_name: "Người B",
            base_and_shift_salary_vnd: 4_000_000,
          },
        ],
      },
      ACME_BRANDING,
    );

    const wb = await loadWorkbook(bytes);
    const ws = wb.getWorksheet(CANONICAL_PAYROLL_TEMPLATE_V2_SHEET_NAME);
    ws.getRow(6).getCell(14).value = "abc_not_a_number";
    ws.getRow(7).getCell(6).value = "InvalidSource";
    ws.getRow(7).getCell(30).value = "UNKNOWN_ACTION";

    const parsed = await parseCanonicalPayrollTemplateV2Xlsx(
      new Uint8Array(await wb.xlsx.writeBuffer()),
    );
    assert.equal(parsed.ok, false);
    const codes = new Set(parsed.errors.map((e) => e.code));
    assert.ok(codes.has("INVALID_NUMBER"));
    assert.ok(codes.has("DUPLICATE_WORKER_CODE"));
    assert.ok(codes.has("INVALID_PROVIDER_TYPE"));
    assert.ok(codes.has("INVALID_NET_DISPOSITION"));
  });

  it("builds safe filenames and download headers for Template 2.0", () => {
    assert.equal(
      buildCanonicalPayrollTemplateV2Filename({
        project_id: "proj-jahwa",
        pay_stream: "TEMPORARY",
        period_month: "2026-11",
      }),
      "khung_luong_chuan_v2_proj-jahwa_temporary_2026-11.xlsx",
    );
    const headers = buildCanonicalPayrollTemplateV2DownloadHeaders(
      9876,
      "khung_luong_chuan_v2.xlsx",
    );
    assert.equal(headers["Content-Length"], "9876");
    assert.equal(headers["Cache-Control"], "private, no-store");
    assert.equal(headers["X-Content-Type-Options"], "nosniff");
  });
});

describe("Wave 3 · Bank Payout Order (.xlsx 6-col + missing-STK + SEC-20/21)", () => {
  it("generates exact 6-column Lenh_Chuyen_Khoan with text STK, excludes non-payable/zero/negative, adds Canh_Bao_Thieu_STK, and neutralizes formula triggers", async () => {
    const input = {
      payslip_batch_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      batch_code: "BL-202611-01",
      project_id: "proj_synth_bank",
      project_name: "Nhà máy Synthetic Bank",
      period_month: "2026-11",
      period_label: "Tháng 11/2026",
      rows: [
        {
          worker_code: "NLD-01",
          worker_name: "Nguyễn Văn Một",
          bank_account_number: "000888123456",
          bank_name: "Vietcombank",
          net_pay_vnd: 6_540_000,
          net_disposition: "PAYABLE",
        },
        {
          worker_code: "NLD-02",
          worker_name: "=HYPERLINK(\"http://evil\",\"Click\")",
          bank_account_number: "009911223344",
          bank_name: "+Techcombank",
          net_pay_vnd: 4_200_000,
          net_disposition: "PAYABLE",
          transfer_content: "@SUM(A1:A2) Luong T11",
        },
        {
          worker_code: "NLD-03",
          worker_name: "Trần Thị Thiếu STK",
          recruiter_name: "Tuyển Dụng X",
          bank_account_number: "",
          bank_name: "BIDV",
          net_pay_vnd: 3_100_000,
          net_disposition: "PAYABLE",
        },
        {
          worker_code: "NLD-04",
          worker_name: "Phạm Văn Thiếu Cả Hai",
          recruiter_name: "Tuyển Dụng Y",
          bank_account_number: null,
          bank_name: null,
          net_pay_vnd: 2_500_000,
          net_disposition: "PAYABLE",
        },
        {
          worker_code: "NLD-05",
          worker_name: "Lê Văn Âm Lương",
          bank_account_number: "0111222333",
          bank_name: "MB Bank",
          net_pay_vnd: -500_000,
          net_disposition: "NEGATIVE_CARRYOVER_NEXT",
        },
        {
          worker_code: "NLD-06",
          worker_name: "Hoàng Văn Bằng Không",
          bank_account_number: "0222333444",
          bank_name: "ACB",
          net_pay_vnd: 0,
          net_disposition: "ZERO_SETTLED",
        },
        {
          worker_code: "NLD-07",
          worker_name: "Vũ Văn Trừ QLDA",
          bank_account_number: "0333444555",
          bank_name: "VPBank",
          net_pay_vnd: 1_000_000,
          net_disposition: "PM_RECOVERY",
        },
      ],
    };

    const normalized = normalizeBankPayoutOrder(input);
    assert.equal(normalized.payableRows.length, 2);
    assert.equal(normalized.missingBankWarnings.length, 2);
    assert.equal(normalized.totalPayableAmountVnd, 10_740_000);
    assert.equal(normalized.totalMissingAmountVnd, 5_600_000);

    const bytes = await buildBankPayoutOrderXlsx(input, ACME_BRANDING);
    const wb = await loadWorkbook(bytes);

    assert.equal(wb.creator, "AcmeStaff BI");
    assert.equal(
      BRAND_LEAK_RE.test(collectWorkbookText(wb)),
      false,
      "Expected zero brand leaks in Bank Payout Order",
    );
    assert.equal(wb.worksheets.length, 2);

    const primary = wb.getWorksheet(BANK_PAYOUT_ORDER_SHEET_NAME);
    const warnSheet = wb.getWorksheet(BANK_PAYOUT_MISSING_STK_SHEET_NAME);
    assert.ok(primary);
    assert.ok(warnSheet);

    // Exact 6 column headers
    const headers = [];
    for (let c = 1; c <= 6; c += 1) {
      headers.push(String(primary.getRow(BANK_PAYOUT_ORDER_HEADER_ROW).getCell(c).value));
    }
    assert.deepEqual(headers, [
      "STT",
      "Họ và tên",
      "Số tài khoản",
      "Số tiền",
      "Nội dung chuyển tiền",
      "Ngân hàng",
    ]);
    assert.equal(BANK_PAYOUT_ORDER_COLUMNS.length, 6);

    // Row 5: Leading-zero STK strictly text `@`
    const r1 = primary.getRow(5);
    assert.equal(r1.getCell(1).value, 1);
    assert.equal(r1.getCell(2).value, "Nguyễn Văn Một");
    assert.equal(r1.getCell(3).value, "000888123456");
    assert.equal(r1.getCell(3).numFmt, "@");
    assert.equal(r1.getCell(4).value, 6_540_000);
    assert.match(String(r1.getCell(5).value), /Thanh toan luong 2026-11/);
    assert.equal(r1.getCell(6).value, "Vietcombank");

    // Row 6: Formula injection neutralized on name, content, bank
    const r2 = primary.getRow(6);
    assert.equal(r2.getCell(2).value, "'=HYPERLINK(\"http://evil\",\"Click\")");
    assert.equal(r2.getCell(3).value, "009911223344");
    assert.equal(r2.getCell(5).value, "'@SUM(A1:A2) Luong T11");
    assert.equal(r2.getCell(6).value, "'+Techcombank");

    // Row 7: TỔNG CỘNG
    const totalRow = primary.getRow(7);
    assert.equal(totalRow.getCell(1).value, "TỔNG CỘNG (2 NLĐ)");
    assert.equal(totalRow.getCell(4).value, 10_740_000);

    // Sheet 2: Canh_Bao_Thieu_STK
    assert.equal(
      warnSheet.getRow(BANK_PAYOUT_MISSING_STK_HEADER_ROW + 1).getCell(4).value,
      "Trần Thị Thiếu STK",
    );
    assert.equal(
      warnSheet.getRow(BANK_PAYOUT_MISSING_STK_HEADER_ROW + 1).getCell(9).value,
      "Thiếu số tài khoản",
    );
    assert.equal(
      warnSheet.getRow(BANK_PAYOUT_MISSING_STK_HEADER_ROW + 2).getCell(9).value,
      "Thiếu số tài khoản và tên ngân hàng",
    );
    assert.equal(
      warnSheet.getRow(BANK_PAYOUT_MISSING_STK_HEADER_ROW + 3).getCell(8).value,
      5_600_000,
    );
  });

  it("omits Canh_Bao_Thieu_STK sheet when all payable workers have valid STK and Bank", async () => {
    const bytes = await buildBankPayoutOrderXlsx(
      {
        project_id: "proj_clean_bank",
        period_month: "2026-11",
        rows: [
          {
            worker_name: "Nguyễn Văn Đủ",
            bank_account_number: "0012345678",
            bank_name: "ACB",
            net_pay_vnd: 5_000_000,
            net_disposition: "PAYABLE",
          },
        ],
      },
      ACME_BRANDING,
    );

    const wb = await loadWorkbook(bytes);
    assert.equal(wb.worksheets.length, 1);
    assert.equal(wb.worksheets[0].name, BANK_PAYOUT_ORDER_SHEET_NAME);

    assert.equal(
      buildBankPayoutOrderFilename({
        project_id: "proj_clean_bank",
        period_month: "2026-11",
      }),
      "lenh_chuyen_khoan_luong_proj_clean_bank_2026-11.xlsx",
    );
    const headers = buildBankPayoutOrderDownloadHeaders(1234);
    assert.equal(headers["Content-Length"], "1234");
    assert.equal(headers["Cache-Control"], "private, no-store");
  });
});

describe("Wave 3 · Vendor Settlement (.xlsx Tong_Hop_Vendor + Chi_Tiet_NLD_Vendor)", () => {
  it("builds 2-sheet Vendor Settlement with exact 11 summary columns, grouped worker details, vendor deduction items, and reconciled totals", async () => {
    const input = {
      project_id: "proj_synth_vendor",
      project_name: "Nhà máy Synthetic Vendor",
      period_month: "2026-11",
      period_label: "Tháng 11/2026",
      vendors: [
        {
          vendor_id: "vnd_alpha",
          vendor_code: "VND-ALPHA",
          vendor_name: "Công ty Vendor Alpha",
          management_fee_profit_vnd: 800_000,
          tax_pit_vat_vnd: 640_000,
        },
        {
          vendor_id: "vnd_beta",
          vendor_code: "VND-BETA",
          vendor_name: "-Vendor Beta Inject",
          management_fee_profit_vnd: 500_000,
          tax_pit_vat_vnd: 350_000,
        },
      ],
      rows: [
        {
          vendor_id: "vnd_alpha",
          vendor_code: "VND-ALPHA",
          vendor_name: "Công ty Vendor Alpha",
          worker_code: "NLD-V01",
          employee_code: "EV01",
          worker_name: "Nguyễn Văn V1",
          total_hours: 180,
          gross_income_vnd: 7_200_000,
          advance_deduction_vnd: 1_000_000,
          weekly_paid_total_vnd: 500_000,
          deduction_items: [
            { item_type: "IC_CARD", amount_vnd: 50_000 },
            { item_type: "UNIFORM", amount_vnd: 150_000, note: "2 bộ" },
          ],
        },
        {
          vendor_id: "vnd_alpha",
          vendor_code: "VND-ALPHA",
          vendor_name: "Công ty Vendor Alpha",
          worker_code: "NLD-V02",
          employee_code: "EV02",
          worker_name: "Trần Thị V2",
          total_hours: 160.5,
          gross_income_vnd: 6_400_000,
          advance_deduction_vnd: 500_000,
          weekly_paid_total_vnd: 0,
          deduction_items: [{ item_type: "LOCKER_KEY", amount_vnd: 30_000 }],
        },
        {
          vendor_id: "vnd_beta",
          vendor_code: "VND-BETA",
          vendor_name: "-Vendor Beta Inject",
          worker_code: "NLD-V03",
          employee_code: "EV03",
          worker_name: "Phạm Văn V3",
          total_hours: 120,
          gross_income_vnd: 4_800_000,
          advance_and_weekly_paid_vnd: 800_000,
          vendor_deduction_vnd: 100_000,
          deduction_items: [
            { item_type: "UNDER_3_DAYS_PENALTY", amount_vnd: 100_000 },
          ],
        },
      ],
    };

    const normalized = normalizeVendorSettlement(input);
    assert.equal(normalized.vendors.length, 2);
    // Vendor Alpha: gross 13,600,000 - ded 230,000 - adv/weekly 2,000,000 + fee 800,000 - tax 640,000 = 11,530,000
    assert.equal(normalized.vendors[0].worker_count, 2);
    assert.equal(normalized.vendors[0].total_hours, 340.5);
    assert.equal(normalized.vendors[0].gross_vendor_payroll_vnd, 13_600_000);
    assert.equal(normalized.vendors[0].vendor_deduction_vnd, 230_000);
    assert.equal(normalized.vendors[0].advance_and_weekly_paid_vnd, 2_000_000);
    assert.equal(normalized.vendors[0].net_vendor_payable_vnd, 11_530_000);

    // Vendor Beta: gross 4,800,000 - ded 100,000 - adv/weekly 800,000 + fee 500,000 - tax 350,000 = 4,050,000
    assert.equal(normalized.vendors[1].worker_count, 1);
    assert.equal(normalized.vendors[1].net_vendor_payable_vnd, 4_050_000);

    const bytes = await buildVendorSettlementXlsx(input, ACME_BRANDING);
    const wb = await loadWorkbook(bytes);

    assert.equal(wb.creator, "AcmeStaff BI");
    assert.equal(
      BRAND_LEAK_RE.test(collectWorkbookText(wb)),
      false,
      "Expected zero brand leaks in Vendor Settlement",
    );

    const summarySheet = wb.getWorksheet(VENDOR_SETTLEMENT_SUMMARY_SHEET_NAME);
    const detailSheet = wb.getWorksheet(VENDOR_SETTLEMENT_DETAIL_SHEET_NAME);
    assert.ok(summarySheet);
    assert.ok(detailSheet);

    // Exact 11 summary columns
    const headers = [];
    for (let c = 1; c <= 11; c += 1) {
      headers.push(String(summarySheet.getRow(VENDOR_SETTLEMENT_HEADER_ROW).getCell(c).value));
    }
    assert.deepEqual(headers, [
      "STT",
      "Mã Vendor",
      "Tên Vendor",
      "Số NLĐ",
      "Tổng giờ",
      "Tổng LCN Vendor",
      "Trừ đồ/Phạt Vendor",
      "Đã tạm ứng/Lương tuần",
      "Lợi nhuận/Phí quản lý",
      "Thuế TNCN/VAT",
      "Thực thanh toán Vendor",
    ]);
    assert.equal(VENDOR_SETTLEMENT_SUMMARY_COLUMNS.length, 11);

    // Verify formula neutralization on vendor name starting with '-'
    assert.equal(summarySheet.getRow(6).getCell(3).value, "'-Vendor Beta Inject");

    // Verify Summary TỔNG CỘNG row (row 7)
    const sTotal = summarySheet.getRow(7);
    assert.equal(sTotal.getCell(1).value, "TỔNG CỘNG (2 Vendor)");
    assert.equal(sTotal.getCell(4).value, 3);
    assert.equal(sTotal.getCell(5).value, 460.5);
    assert.equal(sTotal.getCell(6).value, 18_400_000);
    assert.equal(sTotal.getCell(7).value, 330_000);
    assert.equal(sTotal.getCell(8).value, 2_800_000);
    assert.equal(sTotal.getCell(9).value, 1_300_000);
    assert.equal(sTotal.getCell(10).value, 990_000);
    assert.equal(sTotal.getCell(11).value, 15_580_000);

    // Verify Sheet 2 Detail rows grouped by vendor + deduction item text + reconciled totals
    // Rows: 5 (V1), 6 (V2), 7 (Subtotal Alpha), 8 (V3), 9 (Subtotal Beta), 10 (Grand Total)
    assert.match(
      String(detailSheet.getRow(5).getCell(12).value),
      /Thẻ IC: 50,000; Đồng phục: 150,000 \(2 bộ\)/,
    );
    assert.match(
      String(detailSheet.getRow(7).getCell(1).value),
      /Cộng nhóm Vendor: Công ty Vendor Alpha \(2 NLĐ\)/,
    );
    assert.equal(detailSheet.getRow(7).getCell(8).value, 13_600_000);
    assert.equal(detailSheet.getRow(7).getCell(9).value, 230_000);

    const dTotal = detailSheet.getRow(10);
    assert.equal(dTotal.getCell(1).value, "TỔNG CỘNG CHI TIẾT (3 NLĐ)");
    assert.equal(dTotal.getCell(7).value, 460.5);
    assert.equal(dTotal.getCell(8).value, 18_400_000);
    assert.equal(dTotal.getCell(9).value, 330_000);
    assert.equal(dTotal.getCell(10).value, 2_800_000);

    assert.equal(
      buildVendorSettlementFilename({
        project_id: "proj_synth_vendor",
        period_month: "2026-11",
      }),
      "quyet_toan_luong_vendor_proj_synth_vendor_2026-11.xlsx",
    );
    const headersMap = buildVendorSettlementDownloadHeaders(4567);
    assert.equal(headersMap["Content-Length"], "4567");
    assert.equal(headersMap["Cache-Control"], "private, no-store");
  });
});
