import {
  resolveBrandingIdentity,
  type OrgBrandingIdentity,
} from "../appearance/contract.ts";
import type { ApplicationExportRow } from "./applications-contract.ts";

export const APPLICATION_EXPORT_XLSX_CONTENT_TYPE =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

export const APPLICATION_EXPORT_COLUMNS = [
  "Tin tuyển",
  "Họ và tên",
  "Số điện thoại",
  "Thời điểm gửi",
  "Trạng thái đọc",
] as const;

const FORMULA_TRIGGER_PATTERN = /^\s*[=+\-@\t\r]/;
const CONTROL_CHAR_STRIP_PATTERN = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g;
const LINE_BREAK_TAB_PATTERN = /[\t\r\n]+/g;

/**
 * Sanitize control chars and neutralize spreadsheet formula triggers
 * (`^[=+\-@\t\r]` after optional leading whitespace -> prefix `'`).
 */
export function sanitizeSpreadsheetCellText(
  value: string | null | undefined,
): string {
  if (value === null || value === undefined) return "";
  const cleaned = value
    .replace(CONTROL_CHAR_STRIP_PATTERN, "")
    .replace(LINE_BREAK_TAB_PATTERN, " ");
  if (FORMULA_TRIGGER_PATTERN.test(value) || FORMULA_TRIGGER_PATTERN.test(cleaned)) {
    return "'" + cleaned;
  }
  return cleaned;
}

const vnDateTimeFormatter = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Ho_Chi_Minh",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});

export function formatApplicationSubmittedAtVn(isoTimestamp: string): string {
  const date = new Date(isoTimestamp);
  if (Number.isNaN(date.getTime())) return sanitizeSpreadsheetCellText(isoTimestamp);
  const parts = vnDateTimeFormatter.formatToParts(date);
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? "";
  return `${get("day")}/${get("month")}/${get("year")} ${get("hour")}:${get("minute")}:${get("second")}`;
}

export async function buildApplicationsExportXlsx(
  rows: readonly ApplicationExportRow[],
  branding: Partial<OrgBrandingIdentity> | null = null,
): Promise<Uint8Array> {
  const { brandName } = resolveBrandingIdentity(branding);
  const imported = await import("exceljs");
  const excel = imported.default;
  const workbook = new excel.Workbook();
  workbook.creator = `${brandName} BI`;
  const sheet = workbook.addWorksheet("Đơn ứng tuyển");

  sheet.addRow([...APPLICATION_EXPORT_COLUMNS]);
  sheet.views = [{ state: "frozen", ySplit: 1 }];
  const columnWidths = [38, 26, 16, 22, 16];
  for (let index = 1; index <= APPLICATION_EXPORT_COLUMNS.length; index += 1) {
    sheet.getColumn(index).width = columnWidths[index - 1] ?? 22;
    const headerCell = sheet.getRow(1).getCell(index);
    headerCell.font = { bold: true };
    headerCell.numFmt = "@";
  }

  for (const row of rows) {
    const postTitle = `${row.customer_name} - ${row.industrial_park_name} (${row.province_name})`;
    const isRead = row.read_at !== null;
    const readStatusLabel = isRead ? "Đã đọc" : "Chưa đọc";
    const added = sheet.addRow([
      sanitizeSpreadsheetCellText(postTitle),
      isRead ? sanitizeSpreadsheetCellText(row.applicant_name) : "",
      isRead ? sanitizeSpreadsheetCellText(row.applicant_phone) : "",
      sanitizeSpreadsheetCellText(formatApplicationSubmittedAtVn(row.submitted_at)),
      sanitizeSpreadsheetCellText(readStatusLabel),
    ]);
    for (let index = 1; index <= APPLICATION_EXPORT_COLUMNS.length; index += 1) {
      added.getCell(index).numFmt = "@";
    }
  }

  const buffer = await workbook.xlsx.writeBuffer({ useSharedStrings: true });
  return new Uint8Array(buffer);
}

export function applicationExportFilename(isoDate: string): string {
  const safe = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(isoDate)
    ? isoDate
    : new Date().toISOString().slice(0, 10);
  return `don-ung-tuyen-${safe}.xlsx`;
}
