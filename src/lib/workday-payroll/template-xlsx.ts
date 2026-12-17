import {
  resolveBrandingIdentity,
  type OrgBrandingIdentity,
} from "../appearance/contract.ts";
import {
  buildStandardXlsxDownloadHeaders,
  neutralizeSpreadsheetCell,
} from "../export/spreadsheet-security.ts";
import {
  WORKDAY_TEMPLATE_COLUMNS,
  WORKDAY_TEMPLATE_FILENAME,
  WORKDAY_TEMPLATE_GUIDE_SHEET_NAME,
  WORKDAY_TEMPLATE_SHEET_NAME,
} from "./contract.ts";

export type WorkdayTemplateInput = {
  period_code?: string;
  companies?: readonly string[];
  recruiters?: readonly string[];
};

async function loadExcelJs(): Promise<typeof import("exceljs")> {
  const imported = await import("exceljs");
  return (imported as { default?: typeof import("exceljs") }).default ?? imported;
}

const GUIDE_EXAMPLE_ROW: readonly string[] = [
  "HD",
  "VD: Glitter",
  "VD: Nguyễn Văn A (không nhập CCCD)",
  "01/10/2026",
  "ON",
  "0",
  "24",
  "2",
  "0",
  "26",
  "208",
  "Hải HR1",
  "Cột K ghi giờ thực tế; hệ số quy đổi (VD: x3) ghi tại cột M",
];

const GUIDE_LINES: ReadonlyArray<readonly [string, string]> = [
  ["Phiên bản mẫu", "schema_v1 (13 cột cố định A:M, KHÔNG có cột CCCD)"],
  ["Cột A:M", "Giữ nguyên đúng thứ tự 13 tiêu đề cột ở Sheet Bang_Cong_Chuan; có thể xóa dòng HD ở hàng 2 khi paste dữ liệu."],
  ["Cột C (HỌ TÊN)", "Không nhập số CCCD; hệ thống tự chuẩn hóa NFC và giữ nguyên nhiều dòng nếu NLĐ làm nhiều đợt/tổ."],
  ["Cột D & E (Ngày)", "Hỗ trợ định dạng DD/MM/YYYY hoặc ô ngày Excel. Nếu NLĐ đang làm việc, để trống cột NGÀY NGHỈ hoặc điền ON."],
  ["Cột K (PA 1A)", "Luôn ghi số giờ làm thực tế của NLĐ (không đặt công thức nhân *3 ở cột K); ghi hệ số quy đổi nội bộ sang cột M."],
  ["Cột L (NHÂN VIÊN)", "Điền mã/tên nhân viên tuyển dụng (VD: Hải HR1, maynt.td) hoặc nhãn nguồn chung (HR, MKT, CTV, VENDOR)."],
];

/**
 * Builds the standard 13-column (`A:M`) Workday Payroll Excel template (`schema_v1`).
 */
export async function buildWorkdayPayrollTemplateXlsx(
  input: WorkdayTemplateInput = {},
  branding: Partial<OrgBrandingIdentity> | null = null,
): Promise<Uint8Array> {
  const { brandName } = resolveBrandingIdentity(branding);
  const excel = await loadExcelJs();
  const workbook = new excel.Workbook();
  workbook.creator = `${brandName} BI`;

  const sheet = workbook.addWorksheet(WORKDAY_TEMPLATE_SHEET_NAME);
  const headerRow = sheet.addRow(
    WORKDAY_TEMPLATE_COLUMNS.map((col) => neutralizeSpreadsheetCell(col.header)),
  );
  headerRow.font = { bold: true };
  sheet.views = [{ state: "frozen", ySplit: 1 }];

  const colWidths = [8, 22, 28, 14, 14, 16, 12, 12, 12, 14, 22, 18, 32];
  for (let i = 0; i < WORKDAY_TEMPLATE_COLUMNS.length; i += 1) {
    sheet.getColumn(i + 1).width = colWidths[i] ?? 18;
    headerRow.getCell(i + 1).numFmt = "@";
  }

  const guideRow = sheet.addRow(
    GUIDE_EXAMPLE_ROW.map((cell) => neutralizeSpreadsheetCell(cell)),
  );
  guideRow.font = { italic: true };
  for (let i = 1; i <= WORKDAY_TEMPLATE_COLUMNS.length; i += 1) {
    guideRow.getCell(i).numFmt = "@";
  }

  const guideSheet = workbook.addWorksheet(WORKDAY_TEMPLATE_GUIDE_SHEET_NAME);
  guideSheet.getColumn(1).width = 24;
  guideSheet.getColumn(2).width = 80;
  const gHeader = guideSheet.addRow(["Mục", "Hướng dẫn nhập bảng công đối tác (schema_v1)"]);
  gHeader.font = { bold: true };
  gHeader.getCell(1).numFmt = "@";
  gHeader.getCell(2).numFmt = "@";

  if (input.period_code) {
    const row = guideSheet.addRow([
      "Kỳ đối soát",
      neutralizeSpreadsheetCell(input.period_code),
    ]);
    row.getCell(1).numFmt = "@";
    row.getCell(2).numFmt = "@";
  }

  for (const [topic, description] of GUIDE_LINES) {
    const row = guideSheet.addRow([
      neutralizeSpreadsheetCell(topic),
      neutralizeSpreadsheetCell(description),
    ]);
    row.getCell(1).numFmt = "@";
    row.getCell(2).numFmt = "@";
  }

  if (input.companies && input.companies.length > 0) {
    const row = guideSheet.addRow([
      "Công ty tham chiếu",
      neutralizeSpreadsheetCell(input.companies.join(", ")),
    ]);
    row.getCell(1).numFmt = "@";
    row.getCell(2).numFmt = "@";
  }

  if (input.recruiters && input.recruiters.length > 0) {
    const row = guideSheet.addRow([
      "Nhân viên tham chiếu",
      neutralizeSpreadsheetCell(input.recruiters.join(", ")),
    ]);
    row.getCell(1).numFmt = "@";
    row.getCell(2).numFmt = "@";
  }

  const buffer = await workbook.xlsx.writeBuffer({ useSharedStrings: true });
  return new Uint8Array(buffer);
}

export function buildWorkdayTemplateDownloadHeaders(
  byteLength: number,
): Record<string, string> {
  return buildStandardXlsxDownloadHeaders(WORKDAY_TEMPLATE_FILENAME, {
    "Content-Length": String(byteLength),
  });
}
