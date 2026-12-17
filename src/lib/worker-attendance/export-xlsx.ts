import {
  resolveBrandingIdentity,
  type OrgBrandingIdentity,
} from "../appearance/contract.ts";
import {
  formatWorkerShiftDateVi,
  formatWorkerShiftStatusLabel,
  formatWorkerShiftTimeVi,
  type WorkerAttendanceReconciliationItem,
} from "./reconciliation-contract.ts";

export const WORKER_ATTENDANCE_EXPORT_XLSX_CONTENT_TYPE =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

export const WORKER_ATTENDANCE_EXPORT_COLUMNS = [
  "STT",
  "Ngày chấm",
  "Mã NLĐ",
  "Họ tên",
  "Dự án",
  "Giờ Vào",
  "Giờ Ra",
  "Trạng thái",
] as const;

const FORMULA_TRIGGER_PATTERN = /^\s*[=+\-@\t\r]/;
const CONTROL_CHAR_STRIP_PATTERN = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g;
const LINE_BREAK_TAB_PATTERN = /[\t\r\n]+/g;

/**
 * Strip ASCII control characters and neutralize spreadsheet formula triggers
 * (`^[=+\-@\t\r]` after optional leading whitespace -> prefix `'`).
 */
export function sanitizeSpreadsheetCellText(
  value: string | null | undefined,
): string {
  if (value === null || value === undefined) return "";
  const cleaned = value
    .replace(CONTROL_CHAR_STRIP_PATTERN, "")
    .replace(LINE_BREAK_TAB_PATTERN, " ");
  if (
    FORMULA_TRIGGER_PATTERN.test(value) ||
    FORMULA_TRIGGER_PATTERN.test(cleaned)
  ) {
    return "'" + cleaned;
  }
  return cleaned;
}

export async function buildWorkerAttendanceReconciliationXlsx(
  rows: readonly WorkerAttendanceReconciliationItem[],
  branding: Partial<OrgBrandingIdentity> | null = null,
): Promise<Uint8Array> {
  const { brandName } = resolveBrandingIdentity(branding);
  const imported = await import("exceljs");
  const excel = imported.default;
  const workbook = new excel.Workbook();
  workbook.creator = `${brandName} BI`;
  const sheet = workbook.addWorksheet("Chấm công NLĐ");

  sheet.addRow([...WORKER_ATTENDANCE_EXPORT_COLUMNS]);
  sheet.views = [{ state: "frozen", ySplit: 1 }];
  const columnWidths = [8, 14, 18, 28, 28, 24, 24, 22];
  for (
    let index = 1;
    index <= WORKER_ATTENDANCE_EXPORT_COLUMNS.length;
    index += 1
  ) {
    sheet.getColumn(index).width = columnWidths[index - 1] ?? 20;
    const headerCell = sheet.getRow(1).getCell(index);
    headerCell.font = { bold: true };
    headerCell.numFmt = "@";
  }

  for (let rowIdx = 0; rowIdx < rows.length; rowIdx += 1) {
    const row = rows[rowIdx];
    const added = sheet.addRow([
      String(rowIdx + 1),
      sanitizeSpreadsheetCellText(
        formatWorkerShiftDateVi(row.shift_business_date),
      ),
      sanitizeSpreadsheetCellText(row.employee_code_snapshot),
      sanitizeSpreadsheetCellText(row.worker_full_name),
      sanitizeSpreadsheetCellText(row.project_display_name),
      sanitizeSpreadsheetCellText(
        formatWorkerShiftTimeVi(row.checkin_at, row.shift_business_date),
      ),
      sanitizeSpreadsheetCellText(
        formatWorkerShiftTimeVi(row.checkout_at, row.shift_business_date),
      ),
      sanitizeSpreadsheetCellText(
        formatWorkerShiftStatusLabel(row.shift_status),
      ),
    ]);
    for (
      let colIdx = 1;
      colIdx <= WORKER_ATTENDANCE_EXPORT_COLUMNS.length;
      colIdx += 1
    ) {
      added.getCell(colIdx).numFmt = "@";
    }
  }

  const buffer = await workbook.xlsx.writeBuffer({ useSharedStrings: true });
  return new Uint8Array(buffer);
}

export function workerAttendanceExportFilename(
  fromDate: string,
  toDate: string,
): string {
  const fallback = new Date().toISOString().slice(0, 10);
  const safeFrom = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(fromDate)
    ? fromDate
    : fallback;
  const safeTo = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(toDate)
    ? toDate
    : fallback;
  return `cham-cong-nld-${safeFrom}_${safeTo}.xlsx`;
}
