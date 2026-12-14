import ExcelJS from "exceljs";
import {
  buildStandardXlsxDownloadHeaders,
  neutralizeSpreadsheetCell,
} from "../export/spreadsheet-security.ts";
import type { OffboardingReportExport } from "./offboarding-report-contract.ts";
import { formatVnDateOrEmpty } from "../vn-date-format.ts";

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const STRING_COLUMN_INDICES = [1, 2, 3, 4, 5, 7] as const;

export function offboardingExportFilename(authorizationDate: string): string {
  const safeDate =
    typeof authorizationDate === "string" && ISO_DATE_RE.test(authorizationDate)
      ? authorizationDate
      : new Date().toISOString().slice(0, 10);
  return `bao-cao-nld-nghi-viec-${safeDate}.xlsx`;
}

/**
 * Excel export for the offboarding report. May include the full phone number for the
 * authorized all-scope audience, but NEVER includes the CCCD (the RPC does not return it).
 */
export async function buildOffboardingExcel(data: OffboardingReportExport): Promise<Response> {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Báo cáo NLĐ nghỉ việc", {
    views: [{ state: "frozen", ySplit: 1 }],
  });

  sheet.columns = [
    { header: "Họ tên", key: "display_name", width: 28 },
    { header: "Mã NLĐ", key: "employee_code", width: 20 },
    { header: "Dự án / công việc cuối", key: "project_display", width: 32 },
    { header: "Người tuyển cuối", key: "recruiter_display", width: 28 },
    { header: "Ngày nghỉ việc", key: "off_effective_date", width: 16 },
    { header: "Số ngày đã nghỉ", key: "days_since_off", width: 14 },
    { header: "Số điện thoại", key: "phone", width: 16 },
  ];

  for (const colIdx of STRING_COLUMN_INDICES) {
    sheet.getColumn(colIdx).numFmt = "@";
  }
  const headerRow = sheet.getRow(1);
  for (let colIdx = 1; colIdx <= 7; colIdx += 1) {
    headerRow.getCell(colIdx).numFmt = "@";
  }

  for (const item of data.items) {
    const addedRow = sheet.addRow({
      display_name: neutralizeSpreadsheetCell(item.display_name),
      employee_code: neutralizeSpreadsheetCell(item.employee_code),
      project_display: neutralizeSpreadsheetCell(item.project_display),
      recruiter_display: neutralizeSpreadsheetCell(item.recruiter_display),
      off_effective_date: neutralizeSpreadsheetCell(formatVnDateOrEmpty(item.off_effective_date)),
      days_since_off: item.days_since_off,
      phone: neutralizeSpreadsheetCell(item.phone ?? ""),
    });
    for (const colIdx of STRING_COLUMN_INDICES) {
      addedRow.getCell(colIdx).numFmt = "@";
    }
  }

  const buffer = await workbook.xlsx.writeBuffer({ useSharedStrings: true });
  const body = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer as ArrayBuffer);
  return new Response(body, {
    status: 200,
    headers: buildStandardXlsxDownloadHeaders(offboardingExportFilename(data.authorization_date)),
  });
}
