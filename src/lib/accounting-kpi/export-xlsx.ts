import {
  resolveBrandingIdentity,
  type OrgBrandingIdentity,
} from "../appearance/contract.ts";
import {
  buildStandardXlsxDownloadHeaders,
  neutralizeSpreadsheetCell,
} from "../export/spreadsheet-security.ts";
import {
  accountingKpiGradeLabel,
  accountingKpiRoleLabel,
  type AccountingKpiDisbursingAccountantMetrics,
  type AccountingKpiListResult,
  type AccountingKpiProjectAccountantMetrics,
  type DisbursingAccountantBreakdownItem,
  type ProjectAccountantBreakdownItem,
} from "./contract.ts";

async function loadExcelJs(): Promise<typeof import("exceljs")> {
  const imported = await import("exceljs");
  return (imported as { default?: typeof import("exceljs") }).default ?? imported;
}

function statusLabel(status: string): string {
  switch (status) {
    case "ON_TIME":
      return "Đúng hạn";
    case "LATE":
      return "Trễ hạn";
    case "UNPAID":
      return "Chưa chi";
    case "MISSING":
      return "Chưa thực hiện";
    default:
      return status;
  }
}

function numScore(val: unknown): number {
  const n = typeof val === "number" ? val : Number(val ?? 0);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
}

export function buildAccountingKpiExportFilename(periodCode: string): string {
  const safePeriod = periodCode.replace(/[^0-9-]/g, "").slice(0, 7) || "ky";
  return `KPI_Phong_Ke_Toan_${safePeriod}.xlsx`;
}

export async function buildAccountingKpiExportXlsx(
  input: AccountingKpiListResult,
  branding: Partial<OrgBrandingIdentity> | null = null,
): Promise<Uint8Array> {
  const { brandName } = resolveBrandingIdentity(branding);
  const excel = await loadExcelJs();
  const workbook = new excel.Workbook();
  workbook.creator = `${brandName} BI`;

  // Sheet 1: Summary
  const summarySheet = workbook.addWorksheet("Tong_Hop_KPI_Ke_Toan");
  const titleRow = summarySheet.addRow([
    neutralizeSpreadsheetCell(
      `BẢNG CHẤM ĐIỂM KPI PHÒNG KẾ TOÁN — KỲ ${input.period_code} (${input.start_date} đến ${input.end_date})`,
    ),
  ]);
  titleRow.font = { bold: true, size: 13 };
  summarySheet.addRow([
    neutralizeSpreadsheetCell(
      `Trạng thái kỳ: ${input.is_locked ? "ĐÃ KHÓA" : "ĐANG MỞ"} | Dữ liệu: ${input.has_stale_snapshots ? "Cần tính lại (Stale)" : "Mới nhất"} | Quy tắc: Bill ứng lương tùy chọn không trừ điểm KT chi tiền`,
    ),
  ]);
  summarySheet.addRow([]);

  const summaryHeader = summarySheet.addRow([
    "STT",
    "Mã NV",
    "Họ và tên Kế toán",
    "Vai trò KPI",
    "Tổng điểm (/100)",
    "Xếp loại",
    "Chi tiết điểm theo nhóm tiêu chí",
    "Số dự án",
    "Trạng thái",
    "Thời điểm tính",
  ]);
  summaryHeader.font = { bold: true };
  summarySheet.views = [{ state: "frozen", ySplit: 4 }];
  const summaryWidths = [6, 14, 24, 28, 16, 18, 56, 10, 18, 22];
  summaryWidths.forEach((w, i) => {
    summarySheet.getColumn(i + 1).width = w;
  });

  input.snapshots.forEach((snap, idx) => {
    let detailSummary = "";
    if (snap.role_kind === "PROJECT_ACCOUNTANT") {
      const m = snap.metric_scores_json as AccountingKpiProjectAccountantMetrics;
      detailSummary = [
        `Chốt công: ${numScore(m.workday_publish_timeliness?.score)}/25`,
        `Check & KN: ${numScore(m.workday_check_and_dispute_sla?.score)}/20`,
        `Bảng lương: ${numScore(m.payslip_publish_timeliness?.score)}/25`,
        `Chính xác: ${numScore(m.payroll_and_advance_accuracy?.score)}/15`,
        `Ứng & Vendor: ${numScore(m.advance_approval_and_vendor_reconcile?.score)}/15`,
      ].join(" | ");
    } else {
      const m = snap.metric_scores_json as AccountingKpiDisbursingAccountantMetrics;
      detailSummary = [
        `Chi lương DA: ${numScore(m.payroll_payout_timeliness?.score)}/40`,
        `Giải ngân Ứng (24h, không phạt bill): ${numScore(m.salary_advance_disbursement_sla?.score)}/35`,
        `Vendor AP/Thuế/Phiếu chi: ${numScore(m.vendor_ap_tax_and_disburse_tasks?.score)}/25`,
      ].join(" | ");
    }

    const total = numScore(snap.total_score);
    const statusText = snap.is_locked
      ? "Đã khóa"
      : snap.is_stale
        ? "Cũ (Cần tính lại)"
        : "Mới nhất";

    const row = summarySheet.addRow([
      idx + 1,
      neutralizeSpreadsheetCell(snap.employee_code ?? ""),
      neutralizeSpreadsheetCell(snap.accountant_name ?? snap.accountant_app_user_id),
      neutralizeSpreadsheetCell(accountingKpiRoleLabel(snap.role_kind)),
      total,
      neutralizeSpreadsheetCell(accountingKpiGradeLabel(total)),
      neutralizeSpreadsheetCell(detailSummary),
      Array.isArray(snap.project_breakdown_json) ? snap.project_breakdown_json.length : 0,
      neutralizeSpreadsheetCell(statusText),
      neutralizeSpreadsheetCell(snap.computed_at ?? ""),
    ]);
    row.getCell(5).numFmt = "0.00";
  });

  // Sheet 2: Project Accountant Project Breakdown
  const paSheet = workbook.addWorksheet("Chi_Tiet_KT_Du_An");
  const paHeader = paSheet.addRow([
    "Kế toán dự án",
    "Mã dự án",
    "Tên dự án",
    "Trạng thái chu kỳ",
    "Hạn chốt công",
    "Đánh giá chốt công",
    "Đánh giá check công",
    "Hạn bảng lương",
    "Đánh giá bảng lương",
    "Tổng dòng lương",
    "Dòng lỗi",
    "Lệch ứng lương",
    "Khiếu nại đúng hạn",
    "Duyệt ứng đúng hạn",
    "Đối soát Vendor",
  ]);
  paHeader.font = { bold: true };
  paSheet.views = [{ state: "frozen", ySplit: 1 }];
  [24, 16, 26, 18, 14, 16, 16, 14, 18, 14, 10, 14, 18, 18, 16].forEach((w, i) => {
    paSheet.getColumn(i + 1).width = w;
  });

  for (const snap of input.snapshots) {
    if (snap.role_kind !== "PROJECT_ACCOUNTANT") continue;
    for (const rawItem of snap.project_breakdown_json ?? []) {
      const item = rawItem as ProjectAccountantBreakdownItem;
      paSheet.addRow([
        neutralizeSpreadsheetCell(snap.accountant_name ?? snap.accountant_app_user_id),
        neutralizeSpreadsheetCell(item.project_id),
        neutralizeSpreadsheetCell(item.project_name),
        neutralizeSpreadsheetCell(item.cycle_status),
        neutralizeSpreadsheetCell(item.cutoff_due_date ?? ""),
        neutralizeSpreadsheetCell(statusLabel(item.workday_status)),
        neutralizeSpreadsheetCell(statusLabel(item.check_status)),
        neutralizeSpreadsheetCell(item.payslip_due_date ?? ""),
        neutralizeSpreadsheetCell(statusLabel(item.payslip_status)),
        item.payslip_total_rows ?? 0,
        item.payslip_error_rows ?? 0,
        item.advance_mismatch_rows ?? 0,
        neutralizeSpreadsheetCell(
          `${item.dispute_on_time_count ?? 0}/${item.dispute_total_count ?? 0}`,
        ),
        neutralizeSpreadsheetCell(
          `${item.advance_on_time_count ?? 0}/${item.advance_total_count ?? 0}`,
        ),
        neutralizeSpreadsheetCell(
          `${item.vendor_reconcile_done ?? 0}/${item.vendor_reconcile_total ?? 0}`,
        ),
      ]);
    }
  }

  // Sheet 3: Disbursing Accountant Project Breakdown
  const daSheet = workbook.addWorksheet("Chi_Tiet_KT_Chi_Tien");
  const daHeader = daSheet.addRow([
    "Kế toán chi tiền",
    "Mã dự án",
    "Tên dự án",
    "Trạng thái chu kỳ",
    "Hạn chi lương",
    "Thời điểm chi thực tế",
    "Đánh giá tiến độ chi",
    "Có UNC chi lương",
  ]);
  daHeader.font = { bold: true };
  daSheet.views = [{ state: "frozen", ySplit: 1 }];
  [24, 16, 26, 18, 14, 22, 18, 16].forEach((w, i) => {
    daSheet.getColumn(i + 1).width = w;
  });

  for (const snap of input.snapshots) {
    if (snap.role_kind !== "DISBURSING_ACCOUNTANT") continue;
    for (const rawItem of snap.project_breakdown_json ?? []) {
      const item = rawItem as DisbursingAccountantBreakdownItem;
      daSheet.addRow([
        neutralizeSpreadsheetCell(snap.accountant_name ?? snap.accountant_app_user_id),
        neutralizeSpreadsheetCell(item.project_id),
        neutralizeSpreadsheetCell(item.project_name),
        neutralizeSpreadsheetCell(item.cycle_status),
        neutralizeSpreadsheetCell(item.payout_due_date ?? ""),
        neutralizeSpreadsheetCell(item.payroll_paid_at ?? ""),
        neutralizeSpreadsheetCell(statusLabel(item.payout_status)),
        item.has_payment_evidence ? "Có" : "Chưa đính kèm",
      ]);
    }
  }

  const buffer = await workbook.xlsx.writeBuffer({ useSharedStrings: true });
  return new Uint8Array(buffer);
}

export function buildAccountingKpiExportDownloadHeaders(
  byteLength: number,
  periodCode: string,
): Record<string, string> {
  return buildStandardXlsxDownloadHeaders(
    buildAccountingKpiExportFilename(periodCode),
    { "Content-Length": String(byteLength) },
  );
}
