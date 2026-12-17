import {
  resolveBrandingIdentity,
  type OrgBrandingIdentity,
} from "../appearance/contract.ts";
import {
  buildStandardXlsxDownloadHeaders,
  neutralizeSpreadsheetCell,
} from "../export/spreadsheet-security.ts";

export const PARTNER_EXPORT_SHEET_NAME = "Doi_Chieu_Cong_Doi_Tac" as const;

export const PARTNER_EXPORT_COLUMNS = [
  "STT",
  "Kỳ đối soát",
  "Mã phiếu",
  "Dự án / Công ty",
  "Mã NLĐ",
  "Họ tên NLĐ",
  "Ngày vào (BI)",
  "Ngày nghỉ (BI)",
  "Công đối tác",
  "Công BI thực tế",
  "Chênh lệch công",
  "Mã tình huống",
  "Quyết định đề xuất",
  "Ghi chú đối soát",
] as const;

export type PartnerExportRow = {
  period_code: string;
  request_code: string;
  project_name: string;
  worker_code: string;
  worker_name: string;
  bi_join_date: string | null;
  bi_leave_date: string | null;
  payroll_workdays: number;
  bi_workdays: number;
  discrepancy_workdays: number;
  scenario_codes: readonly string[];
  decision_label: string;
  note: string | null;
};

async function loadExcelJs(): Promise<typeof import("exceljs")> {
  const imported = await import("exceljs");
  return (imported as { default?: typeof import("exceljs") }).default ?? imported;
}

/**
 * Generates an Excel workbook to send to factory partners for workday
 * reconciliation disputes, neutralizing all formula-injection triggers (SEC-20/21)
 * and omitting sensitive PII (CCCD, phone, bank account).
 */
export async function buildPartnerReconciliationExportXlsx(
  rows: readonly PartnerExportRow[],
  branding: Partial<OrgBrandingIdentity> | null = null,
): Promise<Uint8Array> {
  const { brandName } = resolveBrandingIdentity(branding);
  const excel = await loadExcelJs();
  const workbook = new excel.Workbook();
  workbook.creator = `${brandName} BI`;

  const sheet = workbook.addWorksheet(PARTNER_EXPORT_SHEET_NAME);
  const headerRow = sheet.addRow(
    PARTNER_EXPORT_COLUMNS.map((h) => neutralizeSpreadsheetCell(h)),
  );
  headerRow.font = { bold: true };
  sheet.views = [{ state: "frozen", ySplit: 1 }];

  const widths = [7, 13, 16, 26, 14, 24, 14, 14, 14, 14, 15, 24, 20, 36];
  for (let i = 0; i < PARTNER_EXPORT_COLUMNS.length; i += 1) {
    sheet.getColumn(i + 1).width = widths[i] ?? 18;
    headerRow.getCell(i + 1).numFmt = "@";
  }

  rows.forEach((row, index) => {
    const added = sheet.addRow([
      index + 1,
      neutralizeSpreadsheetCell(row.period_code),
      neutralizeSpreadsheetCell(row.request_code),
      neutralizeSpreadsheetCell(row.project_name),
      neutralizeSpreadsheetCell(row.worker_code),
      neutralizeSpreadsheetCell(row.worker_name),
      neutralizeSpreadsheetCell(row.bi_join_date ?? ""),
      neutralizeSpreadsheetCell(row.bi_leave_date ?? "ON"),
      row.payroll_workdays,
      row.bi_workdays,
      row.discrepancy_workdays,
      neutralizeSpreadsheetCell(row.scenario_codes.join(", ")),
      neutralizeSpreadsheetCell(row.decision_label),
      neutralizeSpreadsheetCell(row.note ?? ""),
    ]);

    // Enforce text format `@` on all non-numeric columns so leading zeros & neutralized strings stay verbatim
    for (const colIdx of [2, 3, 4, 5, 6, 7, 8, 12, 13, 14]) {
      added.getCell(colIdx).numFmt = "@";
    }
  });

  const buffer = await workbook.xlsx.writeBuffer({ useSharedStrings: true });
  return new Uint8Array(buffer);
}

export function partnerExportFilename(periodCode: string, requestCode?: string): string {
  const safePeriod = /^[0-9]{4}-[0-9]{2}$/.test(periodCode) ? periodCode : "period";
  const safeReq = requestCode ? `-${requestCode.replace(/[^a-zA-Z0-9_-]/g, "_")}` : "";
  return `doi-chieu-cong-doi-tac-${safePeriod}${safeReq}.xlsx`;
}

export function buildPartnerExportDownloadHeaders(
  filename: string,
  byteLength: number,
): Record<string, string> {
  return buildStandardXlsxDownloadHeaders(filename, {
    "Content-Length": String(byteLength),
  });
}
