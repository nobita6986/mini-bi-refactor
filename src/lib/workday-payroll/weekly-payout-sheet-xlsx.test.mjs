import assert from "node:assert/strict";
import { describe, it } from "node:test";

import ExcelJS from "exceljs";

import {
  PAYOUT_SIGN_SHEET_COLUMNS,
  PAYOUT_SIGN_SHEET_HEADER_ROW,
  PAYOUT_SIGN_SHEET_NAME,
  buildPayoutSignSheetDownloadHeaders,
  buildPayoutSignSheetFilename,
  buildPayoutSignSheetInputFromBatchDetail,
  buildPayoutSignSheetXlsx,
  formatPayoutSignSheetSubtitle,
  formatPayoutSignSheetTitle,
  formatPayoutSignSheetWarningText,
  normalizePayoutSignSheetRows,
} from "./weekly-payout-sheet-xlsx.ts";

const ACME_BRANDING = Object.freeze({
  brandName: "AcmeStaff",
  shortName: "ACME",
  companyLegalName: "Acme Staffing JSC",
  supportHotline: "1900 8888",
});

const LEAK_PATTERN = /hr\s*partner|\bHRP\b|0366[\s.-]?060[\s.-]?116|0366060116/i;

async function loadSheet(bytes) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(bytes));
  const sheet = wb.getWorksheet(PAYOUT_SIGN_SHEET_NAME);
  assert.ok(sheet, `Expected worksheet ${PAYOUT_SIGN_SHEET_NAME}`);
  return { wb, sheet };
}

describe("weekly-payout-sheet-xlsx", () => {
  it("builds A4 landscape weekly sign sheet with 14 columns, amber highlight on guaranteed row, TỔNG CỘNG math, and 3-party signature block", async () => {
    const input = {
      payslip_batch_id: "11111111-1111-4111-8111-111111111111",
      batch_kind: "WEEKLY",
      batch_code: "LT-202611-W1-01",
      revision: 2,
      status: "PUBLISHED",
      project_id: "proj_synthetic_alpha",
      project_name: "Nhà máy Synthetic Alpha",
      period_code: "2026-11",
      period_label: "Tháng 11/2026",
      subperiod_label: "Tuần 1 (01/11–07/11/2026)",
      subperiod_start_date: "2026-11-01",
      subperiod_end_date: "2026-11-07",
      pm_display_name: "Nguyễn Văn Mẫu QLDA",
      accountant_display_name: "Trần Thị Mẫu KT",
      disburser_display_name: "Lê Văn Mẫu Chi",
      payout_scope: "PM_HANDOVER",
      rows: [
        {
          employee_code: "NV-001",
          worker_code: "NLD-0001",
          worker_name: "Phạm Văn Thử 1",
          recruiter_name: "Tuyển Dụng A",
          hire_date: "2026-10-15",
          total_work_hours: 48,
          base_salary_vnd: 1_920_000,
          overtime_salary_vnd: 480_000,
          allowance_bonus_vnd: 200_000,
          advance_deduction_vnd: 0,
          other_deduction_vnd: 100_000,
          net_pay_vnd: 2_500_000,
          holdback_warning_codes: [],
          pm_guaranteed: false,
        },
        {
          employee_code: "NV-002",
          worker_code: "NLD-0002",
          worker_name: "Hoàng Thị Thử 2",
          recruiter_name: "Tuyển Dụng B",
          hire_date: "2026-11-03",
          total_work_hours: 32.5,
          salary_subtotal_vnd: 1_300_000,
          allowance_bonus_vnd: 150_000,
          gross_income_vnd: 1_450_000,
          total_deduction_vnd: 50_000,
          net_pay_vnd: 1_400_000,
          holdback_warning_codes: ["HOLDBACK_INSUFFICIENT_WORKDAYS"],
          pm_guaranteed: true,
          pm_guarantee_note: "NLĐ làm ổn định, QLDA chịu trách nhiệm",
        },
        {
          employee_code: "NV-003",
          worker_code: "NLD-0003",
          worker_name: "=SUM(A1:A2)", // formula injection test
          recruiter_name: "Tuyển Dụng C",
          hire_date: "2026-10-01",
          total_work_hours: 40,
          base_salary_vnd: 1_600_000,
          overtime_salary_vnd: 0,
          allowance_bonus_vnd: 0,
          advance_deduction_vnd: 200_000,
          other_deduction_vnd: 0,
          net_pay_vnd: 1_400_000,
          mode_transition_note: "Chuyển từ Lương tháng sang Tuần từ 01/11",
        },
      ],
    };

    const bytes = await buildPayoutSignSheetXlsx(input, ACME_BRANDING);
    assert.ok(bytes instanceof Uint8Array && bytes.byteLength > 2000);

    const { wb, sheet } = await loadSheet(bytes);

    // White-label check (zero HRPartner/HRP leaks when ACME branding passed)
    assert.equal(wb.creator, "AcmeStaff BI");
    const allTexts = [];
    sheet.eachRow((r) => {
      r.eachCell((c) => {
        if (c.value !== null && c.value !== undefined) {
          allTexts.push(String(c.value));
        }
      });
    });
    assert.equal(
      LEAK_PATTERN.test(allTexts.join("\n")),
      false,
      "Expected zero default brand leaks in workbook cells",
    );
    assert.equal(sheet.getRow(1).getCell(1).value, "ACME STAFFING JSC");

    // A4 Landscape + Fit-to-1-page-wide + repeating header row 5:5
    assert.equal(sheet.pageSetup.paperSize, 9);
    assert.equal(sheet.pageSetup.orientation, "landscape");
    assert.equal(sheet.pageSetup.fitToPage, true);
    assert.equal(sheet.pageSetup.fitToWidth, 1);
    assert.equal(sheet.pageSetup.fitToHeight, 0);
    assert.equal(sheet.pageSetup.printTitlesRow, "5:5");

    // Dynamic weekly title & subtitle
    assert.equal(
      sheet.getRow(2).getCell(1).value,
      "GIẤY KÝ NHẬN LƯƠNG TUẦN NHÀ MÁY SYNTHETIC ALPHA — TUẦN 1 (01/11–07/11/2026)",
    );
    const subtitle = String(sheet.getRow(3).getCell(1).value);
    assert.match(subtitle, /LT-202611-W1-01 \(Rev 2\)/);
    assert.match(subtitle, /Nguyễn Văn Mẫu QLDA/);
    assert.match(subtitle, /Trần Thị Mẫu KT/);
    assert.match(subtitle, /Tổng NLĐ: 3 \(Có 1 ca QLDA bảo lãnh gối công\)/);

    // Exact 14 column headers at row 5
    const headerRow = sheet.getRow(PAYOUT_SIGN_SHEET_HEADER_ROW);
    const headers = [];
    for (let i = 1; i <= 14; i += 1) {
      headers.push(String(headerRow.getCell(i).value));
    }
    assert.deepEqual(
      headers,
      PAYOUT_SIGN_SHEET_COLUMNS.map((c) => c.header),
    );
    assert.equal(headers.length, 14);
    assert.ok(sheet.getColumn(14).width >= 20, "Signature column must be wide (~20+)");

    // Row 6 (normal worker)
    const row1 = sheet.getRow(6);
    assert.equal(row1.getCell(1).value, 1);
    assert.equal(row1.getCell(2).value, "NV-001");
    assert.equal(row1.getCell(3).value, "NLD-0001");
    assert.equal(row1.getCell(4).value, "Phạm Văn Thử 1");
    assert.equal(row1.getCell(5).value, "Tuyển Dụng A");
    assert.equal(row1.getCell(6).value, "15/10/2026");
    assert.equal(row1.getCell(7).value, 48);
    assert.equal(row1.getCell(8).value, 2_400_000);
    assert.equal(row1.getCell(9).value, 200_000);
    assert.equal(row1.getCell(10).value, 2_600_000);
    assert.equal(row1.getCell(11).value, 100_000);
    assert.equal(row1.getCell(12).value, 2_500_000);
    assert.equal(row1.getCell(12).font?.bold, true);
    assert.equal(row1.getCell(12).numFmt, "#,##0");
    assert.equal(row1.getCell(13).value, "");
    assert.equal(row1.getCell(14).value, "");

    // Row 7 (guaranteed holdback warning row -> soft amber fill #FEF3C7)
    const row2 = sheet.getRow(7);
    const warnText = String(row2.getCell(13).value);
    assert.match(warnText, /⚠ Chưa đủ 3 công gối — QLDA bảo lãnh: NLĐ làm ổn định, QLDA chịu trách nhiệm/);
    assert.equal(row2.getCell(13).fill?.type, "pattern");
    assert.equal(row2.getCell(13).fill?.fgColor?.argb, "FFFEF3C7");

    // Row 8 (formula injection neutralized + mode_transition_note highlighted)
    const row3 = sheet.getRow(8);
    assert.equal(row3.getCell(4).value, "'=SUM(A1:A2)");
    assert.match(String(row3.getCell(13).value), /Chuyển chế độ: Chuyển từ Lương tháng sang Tuần/);
    assert.equal(row3.getCell(13).fill?.fgColor?.argb, "FFFEF3C7");

    // TỔNG CỘNG footer row at row 9
    const totalRow = sheet.getRow(9);
    assert.equal(totalRow.getCell(1).value, "TỔNG CỘNG (3 NLĐ)");
    assert.equal(totalRow.getCell(7).value, 120.5); // 48 + 32.5 + 40
    assert.equal(totalRow.getCell(8).value, 5_300_000); // 2,400,000 + 1,300,000 + 1,600,000
    assert.equal(totalRow.getCell(9).value, 350_000); // 200,000 + 150,000 + 0
    assert.equal(totalRow.getCell(10).value, 5_650_000); // 2,600,000 + 1,450,000 + 1,600,000
    assert.equal(totalRow.getCell(11).value, 350_000); // 100,000 + 50,000 + 200,000
    assert.equal(totalRow.getCell(12).value, 5_300_000); // 2,500,000 + 1,400,000 + 1,400,000
    assert.equal(totalRow.getCell(12).font?.bold, true);

    // 3-party signature block
    const sigTitleRow = sheet.getRow(12);
    assert.equal(sigTitleRow.getCell(1).value, "Người lập biểu (Kế toán)");
    assert.equal(sigTitleRow.getCell(6).value, "Quản lý dự án phát lương & bảo lãnh");
    assert.equal(sigTitleRow.getCell(11).value, "Thủ quỹ / Kế toán chi tiền");
    const sigNameRow = sheet.getRow(17);
    assert.equal(sigNameRow.getCell(1).value, "Trần Thị Mẫu KT");
    assert.equal(sigNameRow.getCell(6).value, "Nguyễn Văn Mẫu QLDA");
    assert.equal(sigNameRow.getCell(11).value, "Lê Văn Mẫu Chi");
  });

  it("formats monthly title cleanly without duplicating 'THÁNG' and falls back to workdays when hours are absent", async () => {
    const monthlyInput = {
      batch_kind: "MONTHLY",
      batch_code: "ML-202611-01",
      revision: 1,
      project_id: "proj_beta",
      project_name: "Nhà máy Beta",
      period_code: "2026-11",
      period_label: "Tháng 11/2026",
      pm_display_name: "QLDA Beta",
      accountant_display_name: "Kế toán Beta",
      rows: [
        {
          employee_code: "B001",
          worker_code: "W-100",
          worker_name: "Nguyễn Văn B",
          recruiter_name: "Recruiter 1",
          hire_date: "2026-09-01",
          total_workdays: 26,
          base_salary_vnd: 6_500_000,
          overtime_salary_vnd: 1_500_000,
          allowance_bonus_vnd: 500_000,
          advance_deduction_vnd: 1_000_000,
          other_deduction_vnd: 200_000,
          net_pay_vnd: 7_300_000,
        },
      ],
    };

    assert.equal(
      formatPayoutSignSheetTitle(monthlyInput),
      "GIẤY KÝ NHẬN LƯƠNG THÁNG 11/2026 — NHÀ MÁY BETA",
    );
    assert.equal(
      formatPayoutSignSheetSubtitle(monthlyInput),
      "Mã đợt: ML-202611-01 (Rev 1) · QLDA phụ trách: QLDA Beta · Kế toán lập: Kế toán Beta · Tổng NLĐ: 1",
    );

    const bytes = await buildPayoutSignSheetXlsx(monthlyInput, ACME_BRANDING);
    const { sheet } = await loadSheet(bytes);
    assert.equal(
      sheet.getRow(2).getCell(1).value,
      "GIẤY KÝ NHẬN LƯƠNG THÁNG 11/2026 — NHÀ MÁY BETA",
    );
    assert.equal(sheet.getRow(6).getCell(7).value, 26);
    assert.equal(sheet.getRow(6).getCell(12).value, 7_300_000);
    assert.equal(sheet.getRow(7).getCell(7).value, 26);
    assert.equal(sheet.getRow(7).getCell(12).value, 7_300_000);
  });

  it("maps WorkdayPayslipBatchDetailResult safely (Wave 1 monthly & Wave 2 weekly optional fields)", () => {
    const detail = {
      batch: {
        payslip_batch_id: "22222222-2222-4222-8222-222222222222",
        period_id: "33333333-3333-4333-8333-333333333333",
        project_id: "proj_gamma",
        project_name: "Gamma Plant",
        revision: 3,
        status: "PUBLISHED",
        batch_kind: "WEEKLY",
        subperiod_label: "Tuần 2 (08/11–14/11/2026)",
        nomination_code: "LT-202611-W2-01",
        pm_display_name: "PM Gamma",
        published_by_name: "KT Gamma",
        paid_by_name: "Chi Gamma",
        is_stale: false,
        file_name: "weekly.xlsx",
        file_sha256: "a".repeat(64),
        file_size_bytes: 1024,
        source_workday_batch_id: null,
        summary_json: {
          total_rows: 1,
          matched_worker_count: 1,
          unmatched_worker_count: 0,
          advance_mismatch_count: 0,
          unpaid_advance_warning_count: 0,
          total_gross_vnd: "2000000",
          total_system_advance_vnd: "0",
          total_imported_advance_vnd: "0",
          total_other_deduction_vnd: "0",
          total_net_pay_vnd: "2000000",
        },
        uploaded_by_app_user_id: null,
        uploaded_by_name: null,
        published_by_app_user_id: null,
        published_at: null,
        paid_by_app_user_id: null,
        paid_at: null,
        has_payment_evidence: false,
        payment_evidence_file_name: null,
        payment_evidence_mime_type: null,
        payment_evidence_byte_size: null,
        payment_note: null,
        rejected_by_app_user_id: null,
        rejected_at: null,
        rejection_reason: null,
        can_publish: false,
        can_reject: false,
        can_mark_paid: false,
        created_at: "2026-11-15T02:00:00Z",
        updated_at: "2026-11-15T02:00:00Z",
      },
      period: {
        period_id: "33333333-3333-4333-8333-333333333333",
        period_code: "2026-11",
        label: "Tháng 11/2026",
        default_start_date: "2026-11-01",
        default_end_date: "2026-11-30",
        status: "OPEN",
      },
      rows: [
        {
          payslip_row_id: "44444444-4444-4444-8444-444444444444",
          payslip_batch_id: "22222222-2222-4222-8222-222222222222",
          period_id: "33333333-3333-4333-8333-333333333333",
          project_id: "proj_gamma",
          row_index: 1,
          source_workday_row_id: null,
          resolved_worker_id: "55555555-5555-4555-8555-555555555555",
          resolved_worker_code: "NLD-999",
          resolved_worker_name: "Trần Mẫu Gamma",
          worker_code_raw: "NLD-999",
          employee_code_raw: "EMP-999",
          worker_name_raw: "Trần Mẫu Gamma",
          total_workdays: 5,
          total_work_hours: 44,
          recruiter_name_snapshot: "Recruiter Gamma",
          hire_date_snapshot: "2026-10-20",
          base_salary_vnd: "1800000",
          overtime_salary_vnd: "0",
          allowance_bonus_vnd: "200000",
          gross_income_vnd: "2000000",
          system_advance_deduction_vnd: "0",
          system_advance_disbursed_vnd: "0",
          system_advance_approved_unpaid_vnd: "0",
          imported_advance_deduction_vnd: "0",
          advance_reconcile_diff_vnd: "0",
          other_deduction_vnd: "0",
          net_pay_vnd: "2000000",
          payment_status: "UNPAID",
          note_raw: null,
          is_stale: false,
          confirmation_state: null,
          worker_confirmed_at: null,
          dispute_request_id: null,
          holdback_warning_codes: ["HOLDBACK_WORKER_OFF"],
          pm_guaranteed: true,
          pm_guarantee_note: "Xác nhận phát đủ",
        },
      ],
    };

    const mapped = buildPayoutSignSheetInputFromBatchDetail(detail);
    assert.equal(mapped.batch_kind, "WEEKLY");
    assert.equal(mapped.batch_code, "LT-202611-W2-01");
    assert.equal(mapped.pm_display_name, "PM Gamma");
    assert.equal(mapped.accountant_display_name, "KT Gamma");
    assert.equal(mapped.disburser_display_name, "Chi Gamma");
    assert.equal(mapped.rows.length, 1);

    const { rows, totals } = normalizePayoutSignSheetRows(mapped.rows);
    assert.equal(rows[0].work_quantity, 44);
    assert.equal(rows[0].work_unit, "hours");
    assert.equal(rows[0].recruiter_name, "Recruiter Gamma");
    assert.equal(rows[0].hire_date_display, "20/10/2026");
    assert.equal(totals.guaranteed_count, 1);
    assert.equal(totals.total_net_pay_vnd, 2_000_000);
  });

  it("generates ASCII-safe filenames, strict download headers, and warning text variations", () => {
    assert.equal(
      buildPayoutSignSheetFilename({
        batch_kind: "WEEKLY",
        project_id: "proj-profiber",
        subperiod_label: "Tuần 1 (01/11-07/11)",
        revision: 2,
      }),
      "giay_ky_nhan_luong_tuan_proj-profiber_Tuan_1_01_11-07_11_rev2.xlsx",
    );
    assert.equal(
      buildPayoutSignSheetFilename({
        batch_kind: "MONTHLY",
        project_id: "proj_uti",
        period_code: "2026-11",
        revision: 1,
      }),
      "giay_ky_nhan_luong_thang_proj_uti_2026-11_rev1.xlsx",
    );

    const headers = buildPayoutSignSheetDownloadHeaders(
      4321,
      "giay_ky_nhan_luong_tuan.xlsx",
    );
    assert.equal(headers["Content-Length"], "4321");
    assert.equal(headers["Cache-Control"], "private, no-store");
    assert.equal(headers["X-Content-Type-Options"], "nosniff");
    assert.equal(headers["Referrer-Policy"], "no-referrer");
    assert.match(headers["Content-Disposition"], /attachment; filename="giay_ky_nhan_luong_tuan\.xlsx"/);

    assert.deepEqual(
      formatPayoutSignSheetWarningText({
        holdback_warning_codes: [],
        pm_guaranteed: false,
      }),
      { text: "", hasWarning: false },
    );
    assert.equal(
      formatPayoutSignSheetWarningText({
        holdback_warning_codes: [],
        pm_guaranteed: true,
        pm_guarantee_note: "Bảo lãnh cá nhân",
      }).text,
      "⚠ QLDA bảo lãnh gối công: Bảo lãnh cá nhân",
    );
  });

  it("maps all 4 Migration #422 DB holdback warning codes to Vietnamese labels in formatter and Excel output", async () => {
    const dbCodes = [
      ["EMPLOYMENT_STATUS_OFF", "NLĐ đã nghỉ việc (OFF)"],
      ["INSUFFICIENT_HOLDBACK_TENURE", "Mới vào làm chưa đủ ngày gối công"],
      ["HOLDBACK_WINDOW_NOT_MET", "Chưa đủ 3 công gối sau kỳ tuần"],
      [
        "BCC_HOLDBACK_UNVERIFIED_AFTER_SUBPERIOD",
        "Chưa đủ công gối đối chiếu trên BCC sau kỳ tuần",
      ],
    ];

    for (const [code, expectedLabel] of dbCodes) {
      const formatted = formatPayoutSignSheetWarningText({
        holdback_warning_codes: [code],
        pm_guaranteed: true,
        pm_guarantee_note: "QLDA ký cam kết",
      });
      assert.equal(formatted.hasWarning, true);
      assert.ok(
        formatted.text.includes(expectedLabel),
        `Expected ${code} to render "${expectedLabel}", got "${formatted.text}"`,
      );
      assert.equal(
        formatted.text.includes(code),
        false,
        `Raw DB enum ${code} must not leak into sign sheet warning text`,
      );
    }

    const bytes = await buildPayoutSignSheetXlsx(
      {
        batch_kind: "WEEKLY",
        project_id: "proj_db_codes",
        project_name: "Synthetic Codes Plant",
        subperiod_label: "Tuần 3 (15/11–21/11/2026)",
        rows: dbCodes.map(([code], idx) => ({
          employee_code: `EC-${idx + 1}`,
          worker_code: `WC-${idx + 1}`,
          worker_name: `Công nhân Mẫu ${idx + 1}`,
          total_work_hours: 40,
          net_pay_vnd: 1_500_000,
          holdback_warning_codes: [code],
          pm_guaranteed: true,
          pm_guarantee_note: "Xác nhận",
        })),
      },
      ACME_BRANDING,
    );

    const { sheet } = await loadSheet(bytes);
    dbCodes.forEach(([code, expectedLabel], idx) => {
      const cell = sheet.getRow(6 + idx).getCell(13);
      const cellText = String(cell.value ?? "");
      assert.ok(cellText.includes(expectedLabel));
      assert.equal(cellText.includes(code), false);
      assert.equal(cell.fill?.fgColor?.argb, "FFFEF3C7");
    });
  });
});
