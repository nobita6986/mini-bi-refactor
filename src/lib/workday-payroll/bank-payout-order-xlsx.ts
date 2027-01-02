import type ExcelJS from "exceljs";
import {
  resolveBrandingIdentity,
  type OrgBrandingIdentity,
} from "../appearance/contract.ts";
import {
  buildStandardXlsxDownloadHeaders,
  neutralizeSpreadsheetCell,
} from "../export/spreadsheet-security.ts";

export const BANK_PAYOUT_ORDER_SHEET_NAME = "Lenh_Chuyen_Khoan" as const;
export const BANK_PAYOUT_MISSING_STK_SHEET_NAME =
  "Canh_Bao_Thieu_STK" as const;
export const BANK_PAYOUT_ORDER_DEFAULT_FILENAME =
  "lenh_chuyen_khoan_luong.xlsx" as const;
export const BANK_PAYOUT_ORDER_HEADER_ROW = 4 as const;
export const BANK_PAYOUT_MISSING_STK_HEADER_ROW = 4 as const;

export type BankPayoutOrderColumnKey =
  | "stt"
  | "worker_name"
  | "bank_account_number"
  | "amount_vnd"
  | "transfer_content"
  | "bank_name";

export type BankPayoutOrderColumnDef = Readonly<{
  index: number;
  col: "A" | "B" | "C" | "D" | "E" | "F";
  key: BankPayoutOrderColumnKey;
  header: string;
  width: number;
}>;

/** Exact 6 columns on primary sheet `Lenh_Chuyen_Khoan`. */
export const BANK_PAYOUT_ORDER_COLUMNS: readonly BankPayoutOrderColumnDef[] =
  Object.freeze([
    { index: 1, col: "A", key: "stt", header: "STT", width: 7 },
    {
      index: 2,
      col: "B",
      key: "worker_name",
      header: "Họ và tên",
      width: 26,
    },
    {
      index: 3,
      col: "C",
      key: "bank_account_number",
      header: "Số tài khoản",
      width: 22,
    },
    { index: 4, col: "D", key: "amount_vnd", header: "Số tiền", width: 18 },
    {
      index: 5,
      col: "E",
      key: "transfer_content",
      header: "Nội dung chuyển tiền",
      width: 38,
    },
    { index: 6, col: "F", key: "bank_name", header: "Ngân hàng", width: 24 },
  ]);

export const BANK_PAYOUT_MISSING_STK_COLUMNS = Object.freeze([
  { index: 1, col: "A", header: "STT", width: 7 },
  { index: 2, col: "B", header: "Mã NLĐ", width: 14 },
  { index: 3, col: "C", header: "Mã NV", width: 14 },
  { index: 4, col: "D", header: "Họ và tên", width: 26 },
  { index: 5, col: "E", header: "Người tuyển", width: 22 },
  { index: 6, col: "F", header: "Số TK hiện tại", width: 20 },
  { index: 7, col: "G", header: "Ngân hàng hiện tại", width: 20 },
  { index: 8, col: "H", header: "Số tiền chờ chi", width: 18 },
  { index: 9, col: "I", header: "Lý do thiếu thông tin", width: 32 },
] as const);

export type BankPayoutRowInput = {
  payslip_row_id?: string | null;
  worker_code?: string | null;
  employee_code?: string | null;
  worker_name: string;
  recruiter_name?: string | null;
  bank_account_number?: string | null;
  bank_name?: string | null;
  net_pay_vnd: number | string;
  net_disposition?: string | null;
  transfer_content?: string | null;
};

export type BankPayoutMissingWarningInput = {
  payslip_row_id?: string | null;
  worker_code?: string | null;
  employee_code?: string | null;
  worker_name: string;
  recruiter_name?: string | null;
  bank_account_number?: string | null;
  bank_name?: string | null;
  net_pay_vnd: number | string;
  missing_reason?: string | null;
};

export type BankPayoutOrderInput = {
  payslip_batch_id?: string | null;
  batch_code?: string | null;
  project_id: string;
  project_name?: string | null;
  period_month?: string | null;
  period_code?: string | null;
  period_label?: string | null;
  transfer_content_prefix?: string | null;
  rows: readonly BankPayoutRowInput[];
  missing_bank_warnings?: readonly BankPayoutMissingWarningInput[] | null;
};

export type NormalizedBankPayoutRow = {
  stt: number;
  worker_name: string;
  bank_account_number: string;
  amount_vnd: number;
  transfer_content: string;
  bank_name: string;
};

export type NormalizedBankMissingWarning = {
  stt: number;
  worker_code: string;
  employee_code: string;
  worker_name: string;
  recruiter_name: string;
  bank_account_number: string;
  bank_name: string;
  amount_vnd: number;
  missing_reason: string;
};

export type NormalizedBankPayoutOrder = {
  payableRows: NormalizedBankPayoutRow[];
  missingBankWarnings: NormalizedBankMissingWarning[];
  totalPayableAmountVnd: number;
  totalMissingAmountVnd: number;
};

const HEADER_FILL_ARGB = "FFE2E8F0";
const TOTAL_FILL_ARGB = "FFF1F5F9";
const AMBER_FILL_ARGB = "FFFEF3C7";
const AMBER_TEXT_ARGB = "FF92400E";
const BORDER_COLOR_ARGB = "FFCBD5E1";
const DARK_BORDER_ARGB = "FF475569";
const TEXT_DARK_ARGB = "FF0F172A";
const TEXT_MUTED_ARGB = "FF475569";

async function loadExcelJs(): Promise<typeof import("exceljs")> {
  const imported = await import("exceljs");
  return (imported as { default?: typeof import("exceljs") }).default ?? imported;
}

function cleanText(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function cleanBankAccount(value: unknown): string {
  return cleanText(value).replace(/\s+/g, "");
}

function toFiniteVnd(value: unknown): number {
  if (typeof value === "number") return Number.isFinite(value) ? Math.round(value) : 0;
  if (typeof value === "string") {
    const cleaned = value.trim().replace(/,/g, "");
    if (!cleaned) return 0;
    const n = Number(cleaned);
    return Number.isFinite(n) ? Math.round(n) : 0;
  }
  return 0;
}

function toAsciiPlain(raw: string): string {
  return raw
    .normalize("NFC")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .replace(/\s+/g, " ")
    .trim();
}

function sanitizeAsciiSegment(raw: string, fallback: string): string {
  const ascii = toAsciiPlain(raw)
    .replace(/[^a-zA-Z0-9._-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 48);
  return ascii || fallback;
}

export function buildDefaultTransferContent(
  input: Pick<
    BankPayoutOrderInput,
    "project_id" | "project_name" | "period_month" | "period_code" | "transfer_content_prefix"
  >,
  workerName: string,
): string {
  const prefix = cleanText(input.transfer_content_prefix);
  const periodToken =
    cleanText(input.period_month) || cleanText(input.period_code) || "KY_LUONG";
  const projectToken = cleanText(input.project_name) || cleanText(input.project_id);
  const base = prefix || `Thanh toan luong ${periodToken}`;
  const parts = [base];
  if (projectToken) parts.push(projectToken);
  if (cleanText(workerName)) parts.push(cleanText(workerName));
  return toAsciiPlain(parts.join(" - "));
}

function deriveMissingBankReason(
  bankAccount: string,
  bankName: string,
  explicit?: string | null,
): string {
  const custom = cleanText(explicit);
  if (custom) return custom;
  if (!bankAccount && !bankName) return "Thiếu số tài khoản và tên ngân hàng";
  if (!bankAccount) return "Thiếu số tài khoản";
  return "Thiếu tên ngân hàng";
}

function isPayableDisposition(disposition?: string | null): boolean {
  const norm = cleanText(disposition).toUpperCase();
  return norm === "" || norm === "PAYABLE";
}

export function normalizeBankPayoutOrder(
  input: BankPayoutOrderInput,
): NormalizedBankPayoutOrder {
  const payableRows: NormalizedBankPayoutRow[] = [];
  const missingBankWarnings: NormalizedBankMissingWarning[] = [];
  const seenMissingKeys = new Set<string>();

  let totalPayableAmountVnd = 0;
  let totalMissingAmountVnd = 0;

  for (const row of input.rows) {
    const amountVnd = toFiniteVnd(row.net_pay_vnd);
    if (!isPayableDisposition(row.net_disposition) || amountVnd <= 0) {
      continue;
    }

    const bankAccount = cleanBankAccount(row.bank_account_number);
    const bankName = cleanText(row.bank_name);
    const workerName = cleanText(row.worker_name);

    if (!bankAccount || !bankName) {
      const dedupeKey =
        cleanText(row.payslip_row_id) ||
        `${cleanText(row.worker_code).toUpperCase()}|${workerName.toUpperCase()}`;
      if (!seenMissingKeys.has(dedupeKey)) {
        seenMissingKeys.add(dedupeKey);
        totalMissingAmountVnd += amountVnd;
        missingBankWarnings.push({
          stt: missingBankWarnings.length + 1,
          worker_code: cleanText(row.worker_code),
          employee_code: cleanText(row.employee_code),
          worker_name: workerName,
          recruiter_name: cleanText(row.recruiter_name),
          bank_account_number: bankAccount,
          bank_name: bankName,
          amount_vnd: amountVnd,
          missing_reason: deriveMissingBankReason(bankAccount, bankName),
        });
      }
      continue;
    }

    totalPayableAmountVnd += amountVnd;
    const transferContent =
      cleanText(row.transfer_content) ||
      buildDefaultTransferContent(input, workerName);

    payableRows.push({
      stt: payableRows.length + 1,
      worker_name: workerName,
      bank_account_number: bankAccount,
      amount_vnd: amountVnd,
      transfer_content: transferContent,
      bank_name: bankName,
    });
  }

  if (Array.isArray(input.missing_bank_warnings)) {
    for (const warn of input.missing_bank_warnings) {
      const amountVnd = toFiniteVnd(warn.net_pay_vnd);
      if (amountVnd <= 0) continue;
      const workerName = cleanText(warn.worker_name);
      const dedupeKey =
        cleanText(warn.payslip_row_id) ||
        `${cleanText(warn.worker_code).toUpperCase()}|${workerName.toUpperCase()}`;
      if (seenMissingKeys.has(dedupeKey)) continue;
      seenMissingKeys.add(dedupeKey);
      const bankAccount = cleanBankAccount(warn.bank_account_number);
      const bankName = cleanText(warn.bank_name);
      totalMissingAmountVnd += amountVnd;
      missingBankWarnings.push({
        stt: missingBankWarnings.length + 1,
        worker_code: cleanText(warn.worker_code),
        employee_code: cleanText(warn.employee_code),
        worker_name: workerName,
        recruiter_name: cleanText(warn.recruiter_name),
        bank_account_number: bankAccount,
        bank_name: bankName,
        amount_vnd: amountVnd,
        missing_reason: deriveMissingBankReason(
          bankAccount,
          bankName,
          warn.missing_reason,
        ),
      });
    }
  }

  return {
    payableRows,
    missingBankWarnings,
    totalPayableAmountVnd,
    totalMissingAmountVnd,
  };
}

export function buildBankPayoutOrderFilename(
  input?: Partial<
    Pick<BankPayoutOrderInput, "project_id" | "period_month" | "period_code">
  > | null,
): string {
  if (!input) return BANK_PAYOUT_ORDER_DEFAULT_FILENAME;
  const parts = ["lenh_chuyen_khoan_luong"];
  if (input.project_id) {
    parts.push(sanitizeAsciiSegment(input.project_id, "du_an"));
  }
  const periodToken = cleanText(input.period_month) || cleanText(input.period_code);
  if (periodToken) {
    parts.push(sanitizeAsciiSegment(periodToken, "ky"));
  }
  return `${parts.join("_")}.xlsx`;
}

export function buildBankPayoutOrderDownloadHeaders(
  byteLength: number,
  filename: string = BANK_PAYOUT_ORDER_DEFAULT_FILENAME,
): Record<string, string> {
  return buildStandardXlsxDownloadHeaders(filename, {
    "Content-Length": String(byteLength),
  });
}

function applyThinBorder(cell: ExcelJS.Cell): void {
  cell.border = {
    top: { style: "thin", color: { argb: BORDER_COLOR_ARGB } },
    left: { style: "thin", color: { argb: BORDER_COLOR_ARGB } },
    bottom: { style: "thin", color: { argb: BORDER_COLOR_ARGB } },
    right: { style: "thin", color: { argb: BORDER_COLOR_ARGB } },
  };
}

export async function buildBankPayoutOrderXlsx(
  input: BankPayoutOrderInput,
  branding: Partial<OrgBrandingIdentity> | null = null,
): Promise<Uint8Array> {
  const { brandName, companyLegalName } = resolveBrandingIdentity(branding);
  const excel = await loadExcelJs();
  const workbook = new excel.Workbook();
  workbook.creator = `${brandName} BI`;
  workbook.created = new Date();

  const normalized = normalizeBankPayoutOrder(input);
  const projectDisplay =
    cleanText(input.project_name) || cleanText(input.project_id) || "Dự án";
  const periodDisplay =
    cleanText(input.period_label) ||
    cleanText(input.period_month) ||
    cleanText(input.period_code) ||
    "Kỳ lương";

  // Sheet 1: Lenh_Chuyen_Khoan (Exact 6 columns A..F)
  const sheet = workbook.addWorksheet(BANK_PAYOUT_ORDER_SHEET_NAME, {
    pageSetup: {
      paperSize: 9,
      orientation: "landscape",
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
      printTitlesRow: `${BANK_PAYOUT_ORDER_HEADER_ROW}:${BANK_PAYOUT_ORDER_HEADER_ROW}`,
    },
  });

  for (const colDef of BANK_PAYOUT_ORDER_COLUMNS) {
    sheet.getColumn(colDef.index).width = colDef.width;
  }

  // Row 1: Org legal name + BI label
  sheet.mergeCells("A1:C1");
  sheet.mergeCells("D1:F1");
  const r1 = sheet.getRow(1);
  r1.height = 18;
  r1.getCell(1).value = neutralizeSpreadsheetCell(
    companyLegalName.toLocaleUpperCase("vi-VN"),
  );
  r1.getCell(1).font = {
    name: "Arial",
    size: 10,
    bold: true,
    color: { argb: TEXT_DARK_ARGB },
  };
  r1.getCell(1).alignment = { vertical: "middle", horizontal: "left" };

  r1.getCell(4).value = neutralizeSpreadsheetCell(
    `Hệ thống ${brandName} BI · Lệnh đi lương ngân hàng`,
  );
  r1.getCell(4).font = {
    name: "Arial",
    size: 9,
    italic: true,
    color: { argb: TEXT_MUTED_ARGB },
  };
  r1.getCell(4).alignment = { vertical: "middle", horizontal: "right" };

  // Row 2: Title
  sheet.mergeCells("A2:F2");
  const r2 = sheet.getRow(2);
  r2.height = 24;
  r2.getCell(1).value = neutralizeSpreadsheetCell(
    `LỆNH CHUYỂN KHOẢN LƯƠNG — ${projectDisplay.toLocaleUpperCase("vi-VN")} — ${periodDisplay.toLocaleUpperCase("vi-VN")}`,
  );
  r2.getCell(1).font = {
    name: "Arial",
    size: 12.5,
    bold: true,
    color: { argb: TEXT_DARK_ARGB },
  };
  r2.getCell(1).alignment = { vertical: "middle", horizontal: "center" };

  // Row 3: Summary strip
  sheet.mergeCells("A3:F3");
  const r3 = sheet.getRow(3);
  r3.height = 18;
  const batchRef =
    cleanText(input.batch_code) ||
    (cleanText(input.payslip_batch_id)
      ? cleanText(input.payslip_batch_id).slice(0, 8).toUpperCase()
      : "—");
  const missingNote =
    normalized.missingBankWarnings.length > 0
      ? ` · Cảnh báo thiếu STK/NH: ${normalized.missingBankWarnings.length} NLĐ (xem sheet ${BANK_PAYOUT_MISSING_STK_SHEET_NAME})`
      : "";
  r3.getCell(1).value = neutralizeSpreadsheetCell(
    `Mã đợt: ${batchRef} · Số lệnh chuyển khoản: ${normalized.payableRows.length}${missingNote}`,
  );
  r3.getCell(1).font = {
    name: "Arial",
    size: 9,
    italic: true,
    color: { argb: TEXT_MUTED_ARGB },
  };
  r3.getCell(1).alignment = { vertical: "middle", horizontal: "center" };

  // Row 4: Exact 6-column header
  const headerRow = sheet.getRow(BANK_PAYOUT_ORDER_HEADER_ROW);
  headerRow.height = 28;
  for (const colDef of BANK_PAYOUT_ORDER_COLUMNS) {
    const cell = headerRow.getCell(colDef.index);
    cell.value = neutralizeSpreadsheetCell(colDef.header);
    cell.numFmt = "@";
    cell.font = {
      name: "Arial",
      size: 9.5,
      bold: true,
      color: { argb: TEXT_DARK_ARGB },
    };
    cell.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: HEADER_FILL_ARGB },
    };
    cell.alignment = {
      vertical: "middle",
      horizontal: "center",
      wrapText: true,
    };
    cell.border = {
      top: { style: "medium", color: { argb: DARK_BORDER_ARGB } },
      left: { style: "thin", color: { argb: BORDER_COLOR_ARGB } },
      bottom: { style: "medium", color: { argb: DARK_BORDER_ARGB } },
      right: { style: "thin", color: { argb: BORDER_COLOR_ARGB } },
    };
  }

  sheet.views = [{ state: "frozen", ySplit: BANK_PAYOUT_ORDER_HEADER_ROW }];

  // Rows 5+: Payable rows with valid STK/Bank
  let rowNum = BANK_PAYOUT_ORDER_HEADER_ROW + 1;
  for (const row of normalized.payableRows) {
    const excelRow = sheet.getRow(rowNum);
    excelRow.height = 22;

    excelRow.getCell(1).value = row.stt;
    excelRow.getCell(2).value = neutralizeSpreadsheetCell(row.worker_name);
    // Strict text format `@` preserves leading zeros on bank account numbers
    excelRow.getCell(3).value = neutralizeSpreadsheetCell(row.bank_account_number);
    excelRow.getCell(4).value = row.amount_vnd;
    excelRow.getCell(5).value = neutralizeSpreadsheetCell(row.transfer_content);
    excelRow.getCell(6).value = neutralizeSpreadsheetCell(row.bank_name);

    for (let c = 1; c <= 6; c += 1) {
      const cell = excelRow.getCell(c);
      applyThinBorder(cell);
      cell.font = {
        name: "Arial",
        size: 9.5,
        bold: c === 4,
        color: { argb: TEXT_DARK_ARGB },
      };
      if (c === 1) {
        cell.alignment = { vertical: "middle", horizontal: "center" };
      } else if (c === 4) {
        cell.alignment = { vertical: "middle", horizontal: "right" };
      } else {
        cell.alignment = {
          vertical: "middle",
          horizontal: "left",
          wrapText: c === 5,
        };
      }
    }

    excelRow.getCell(2).numFmt = "@";
    excelRow.getCell(3).numFmt = "@";
    excelRow.getCell(4).numFmt = "#,##0";
    excelRow.getCell(5).numFmt = "@";
    excelRow.getCell(6).numFmt = "@";

    rowNum += 1;
  }

  // Bold TỔNG CỘNG row
  sheet.mergeCells(`A${rowNum}:C${rowNum}`);
  const totalRow = sheet.getRow(rowNum);
  totalRow.height = 24;
  totalRow.getCell(1).value = neutralizeSpreadsheetCell(
    `TỔNG CỘNG (${normalized.payableRows.length} NLĐ)`,
  );
  totalRow.getCell(4).value = normalized.totalPayableAmountVnd;
  totalRow.getCell(5).value = "";
  totalRow.getCell(6).value = "";

  for (let c = 1; c <= 6; c += 1) {
    const cell = totalRow.getCell(c);
    cell.font = {
      name: "Arial",
      size: 9.5,
      bold: true,
      color: { argb: TEXT_DARK_ARGB },
    };
    cell.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: TOTAL_FILL_ARGB },
    };
    cell.border = {
      top: { style: "medium", color: { argb: DARK_BORDER_ARGB } },
      left: { style: "thin", color: { argb: BORDER_COLOR_ARGB } },
      bottom: { style: "double", color: { argb: DARK_BORDER_ARGB } },
      right: { style: "thin", color: { argb: BORDER_COLOR_ARGB } },
    };
    cell.alignment = {
      vertical: "middle",
      horizontal: c === 1 ? "center" : c === 4 ? "right" : "left",
    };
  }
  totalRow.getCell(4).numFmt = "#,##0";

  // Optional Sheet 2: Canh_Bao_Thieu_STK (only when missingBankWarnings.length > 0)
  if (normalized.missingBankWarnings.length > 0) {
    const warnSheet = workbook.addWorksheet(BANK_PAYOUT_MISSING_STK_SHEET_NAME, {
      pageSetup: {
        paperSize: 9,
        orientation: "landscape",
        fitToPage: true,
        fitToWidth: 1,
        fitToHeight: 0,
        printTitlesRow: `${BANK_PAYOUT_MISSING_STK_HEADER_ROW}:${BANK_PAYOUT_MISSING_STK_HEADER_ROW}`,
      },
    });

    for (const colDef of BANK_PAYOUT_MISSING_STK_COLUMNS) {
      warnSheet.getColumn(colDef.index).width = colDef.width;
    }

    warnSheet.mergeCells("A1:I1");
    const wr1 = warnSheet.getRow(1);
    wr1.height = 18;
    wr1.getCell(1).value = neutralizeSpreadsheetCell(
      `${companyLegalName.toLocaleUpperCase("vi-VN")} · ${brandName} BI`,
    );
    wr1.getCell(1).font = {
      name: "Arial",
      size: 9.5,
      bold: true,
      color: { argb: TEXT_MUTED_ARGB },
    };

    warnSheet.mergeCells("A2:I2");
    const wr2 = warnSheet.getRow(2);
    wr2.height = 24;
    wr2.getCell(1).value = neutralizeSpreadsheetCell(
      `DANH SÁCH NLĐ THIẾU SỐ TÀI KHOẢN / NGÂN HÀNG — ${projectDisplay.toLocaleUpperCase("vi-VN")} — ${periodDisplay.toLocaleUpperCase("vi-VN")}`,
    );
    wr2.getCell(1).font = {
      name: "Arial",
      size: 12,
      bold: true,
      color: { argb: AMBER_TEXT_ARGB },
    };
    wr2.getCell(1).alignment = { vertical: "middle", horizontal: "center" };

    warnSheet.mergeCells("A3:I3");
    const wr3 = warnSheet.getRow(3);
    wr3.height = 18;
    wr3.getCell(1).value = neutralizeSpreadsheetCell(
      `Tổng ${normalized.missingBankWarnings.length} NLĐ đủ điều kiện chi nhưng thiếu STK/Ngân hàng — Đề nghị QLDA bổ sung ngay để chuyển khoản.`,
    );
    wr3.getCell(1).font = {
      name: "Arial",
      size: 9,
      italic: true,
      color: { argb: TEXT_MUTED_ARGB },
    };
    wr3.getCell(1).alignment = { vertical: "middle", horizontal: "center" };

    const wHeader = warnSheet.getRow(BANK_PAYOUT_MISSING_STK_HEADER_ROW);
    wHeader.height = 28;
    for (const colDef of BANK_PAYOUT_MISSING_STK_COLUMNS) {
      const cell = wHeader.getCell(colDef.index);
      cell.value = neutralizeSpreadsheetCell(colDef.header);
      cell.numFmt = "@";
      cell.font = {
        name: "Arial",
        size: 9.5,
        bold: true,
        color: { argb: TEXT_DARK_ARGB },
      };
      cell.fill = {
        type: "pattern",
        pattern: "solid",
        fgColor: { argb: HEADER_FILL_ARGB },
      };
      cell.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
      cell.border = {
        top: { style: "medium", color: { argb: DARK_BORDER_ARGB } },
        left: { style: "thin", color: { argb: BORDER_COLOR_ARGB } },
        bottom: { style: "medium", color: { argb: DARK_BORDER_ARGB } },
        right: { style: "thin", color: { argb: BORDER_COLOR_ARGB } },
      };
    }

    warnSheet.views = [
      { state: "frozen", ySplit: BANK_PAYOUT_MISSING_STK_HEADER_ROW },
    ];

    let wRowNum = BANK_PAYOUT_MISSING_STK_HEADER_ROW + 1;
    for (const item of normalized.missingBankWarnings) {
      const er = warnSheet.getRow(wRowNum);
      er.height = 22;

      er.getCell(1).value = item.stt;
      er.getCell(2).value = neutralizeSpreadsheetCell(item.worker_code);
      er.getCell(3).value = neutralizeSpreadsheetCell(item.employee_code);
      er.getCell(4).value = neutralizeSpreadsheetCell(item.worker_name);
      er.getCell(5).value = neutralizeSpreadsheetCell(item.recruiter_name);
      er.getCell(6).value = neutralizeSpreadsheetCell(item.bank_account_number);
      er.getCell(7).value = neutralizeSpreadsheetCell(item.bank_name);
      er.getCell(8).value = item.amount_vnd;
      er.getCell(9).value = neutralizeSpreadsheetCell(item.missing_reason);

      for (let c = 1; c <= 9; c += 1) {
        const cell = er.getCell(c);
        applyThinBorder(cell);
        cell.font = {
          name: "Arial",
          size: 9.5,
          bold: c === 8 || c === 9,
          color: { argb: c === 9 ? AMBER_TEXT_ARGB : TEXT_DARK_ARGB },
        };
        if (c === 9) {
          cell.fill = {
            type: "pattern",
            pattern: "solid",
            fgColor: { argb: AMBER_FILL_ARGB },
          };
        }
        cell.alignment = {
          vertical: "middle",
          horizontal: c === 1 ? "center" : c === 8 ? "right" : "left",
        };
      }

      for (const textCol of [2, 3, 4, 5, 6, 7, 9]) {
        er.getCell(textCol).numFmt = "@";
      }
      er.getCell(8).numFmt = "#,##0";
      wRowNum += 1;
    }

    warnSheet.mergeCells(`A${wRowNum}:G${wRowNum}`);
    const wTotalRow = warnSheet.getRow(wRowNum);
    wTotalRow.height = 24;
    wTotalRow.getCell(1).value = neutralizeSpreadsheetCell(
      `TỔNG CỘNG CHỜ BỔ SUNG (${normalized.missingBankWarnings.length} NLĐ)`,
    );
    wTotalRow.getCell(8).value = normalized.totalMissingAmountVnd;
    wTotalRow.getCell(9).value = "";

    for (let c = 1; c <= 9; c += 1) {
      const cell = wTotalRow.getCell(c);
      cell.font = {
        name: "Arial",
        size: 9.5,
        bold: true,
        color: { argb: TEXT_DARK_ARGB },
      };
      cell.fill = {
        type: "pattern",
        pattern: "solid",
        fgColor: { argb: TOTAL_FILL_ARGB },
      };
      cell.border = {
        top: { style: "medium", color: { argb: DARK_BORDER_ARGB } },
        left: { style: "thin", color: { argb: BORDER_COLOR_ARGB } },
        bottom: { style: "double", color: { argb: DARK_BORDER_ARGB } },
        right: { style: "thin", color: { argb: BORDER_COLOR_ARGB } },
      };
      cell.alignment = {
        vertical: "middle",
        horizontal: c === 1 ? "center" : c === 8 ? "right" : "left",
      };
    }
    wTotalRow.getCell(8).numFmt = "#,##0";
  }

  const buffer = await workbook.xlsx.writeBuffer({ useSharedStrings: true });
  return new Uint8Array(buffer);
}
