import type ExcelJS from "exceljs";
import {
  resolveBrandingIdentity,
  type OrgBrandingIdentity,
} from "../appearance/contract.ts";
import {
  buildStandardXlsxDownloadHeaders,
  neutralizeSpreadsheetCell,
} from "../export/spreadsheet-security.ts";
import {
  formatVnDateOrEmpty,
  parseVnDateInputToIso,
} from "../vn-date-format.ts";
import { normalizePayrollAliasKey } from "./contract.ts";

export const CANONICAL_PAYROLL_TEMPLATE_V2_SCHEMA_VERSION =
  "canonical_payroll_v2" as const;
export const CANONICAL_PAYROLL_TEMPLATE_V2_SHEET_NAME =
  "Bang_Luong_Chuan_V2" as const;
export const CANONICAL_PAYROLL_TEMPLATE_V2_GUIDE_SHEET_NAME =
  "HuongDan" as const;
export const CANONICAL_PAYROLL_TEMPLATE_V2_DEFAULT_FILENAME =
  "khung_luong_chuan_v2.xlsx" as const;
export const CANONICAL_PAYROLL_TEMPLATE_V2_HEADER_ROW = 5 as const;
export const CANONICAL_PAYROLL_TEMPLATE_V2_MAX_BYTES = 15 * 1024 * 1024;

const MAX_SCANNED_ROWS = 10_000;
const HEADER_SCAN_ROWS = 15;
const MAX_VND_ABS = 99_999_999_999_999;

export type CanonicalPayrollNetDisposition =
  | "PAYABLE"
  | "ZERO_SETTLED"
  | "NEGATIVE_CARRYOVER_NEXT"
  | "PM_RECOVERY";

export type CanonicalPayrollProviderType = "hrp" | "vendor";

export type CanonicalPayrollV2ColumnKey =
  | "stt"
  | "worker_code"
  | "employee_code"
  | "worker_name"
  | "recruiter_name"
  | "provider_type"
  | "vendor_name"
  | "join_date"
  | "leave_date"
  | "bank_account_number"
  | "bank_name"
  | "bcc_total_hours"
  | "carryover_prev_hours"
  | "base_and_shift_salary_vnd"
  | "allowance_bonus_vnd"
  | "gross_income_vnd"
  | "advance_deduction_vnd"
  | "weekly_paid_w1_vnd"
  | "weekly_paid_w2_vnd"
  | "weekly_paid_w3_vnd"
  | "weekly_paid_w4_vnd"
  | "weekly_paid_w5_vnd"
  | "weekly_paid_total_vnd"
  | "uniform_gear_deduction_vnd"
  | "late_penalty_deduction_vnd"
  | "prev_negative_carryover_vnd"
  | "total_deduction_vnd"
  | "payable_before_rounding_vnd"
  | "net_pay_vnd"
  | "net_disposition"
  | "overpaid_weekly_warning"
  | "note";

export type CanonicalPayrollV2ColumnDef = Readonly<{
  index: number;
  col: string;
  key: CanonicalPayrollV2ColumnKey;
  header: string;
  width: number;
  aliases: readonly string[];
}>;

/** Exact 32 columns A:AF for Canonical Payroll Template 2.0. */
export const CANONICAL_PAYROLL_V2_COLUMNS: readonly CanonicalPayrollV2ColumnDef[] =
  Object.freeze([
    {
      index: 1,
      col: "A",
      key: "stt",
      header: "STT",
      width: 6,
      aliases: ["stt", "so thu tu", "no"],
    },
    {
      index: 2,
      col: "B",
      key: "worker_code",
      header: "Mã NLĐ",
      width: 14,
      aliases: ["ma nld", "worker code", "ma cong nhan"],
    },
    {
      index: 3,
      col: "C",
      key: "employee_code",
      header: "Mã NV",
      width: 14,
      aliases: ["ma nv", "ma nhan vien", "employee code", "ma the"],
    },
    {
      index: 4,
      col: "D",
      key: "worker_name",
      header: "Họ tên",
      width: 24,
      aliases: ["ho ten", "ho va ten", "ho ten nld", "worker name"],
    },
    {
      index: 5,
      col: "E",
      key: "recruiter_name",
      header: "Người tuyển (chuẩn BI)",
      width: 22,
      aliases: ["nguoi tuyen chuan bi", "nguoi tuyen", "recruiter", "recruiter name"],
    },
    {
      index: 6,
      col: "F",
      key: "provider_type",
      header: "Nguồn (Nội bộ/Vendor)",
      width: 18,
      aliases: [
        "nguon noi bo vendor",
        "nguon",
        "provider type",
        "loai nguon",
        "noi bo vendor",
      ],
    },
    {
      index: 7,
      col: "G",
      key: "vendor_name",
      header: "Tên Vendor",
      width: 20,
      aliases: ["ten vendor", "vendor", "vendor name", "nha thau"],
    },
    {
      index: 8,
      col: "H",
      key: "join_date",
      header: "Ngày vào",
      width: 12,
      aliases: ["ngay vao", "ngay vao lam", "join date", "hire date"],
    },
    {
      index: 9,
      col: "I",
      key: "leave_date",
      header: "Ngày nghỉ",
      width: 12,
      aliases: ["ngay nghi", "ngay nghi viec", "leave date"],
    },
    {
      index: 10,
      col: "J",
      key: "bank_account_number",
      header: "Số TK",
      width: 20,
      aliases: ["so tk", "so tai khoan", "stk", "bank account", "bank account number"],
    },
    {
      index: 11,
      col: "K",
      key: "bank_name",
      header: "Ngân hàng",
      width: 20,
      aliases: ["ngan hang", "ten ngan hang", "bank", "bank name"],
    },
    {
      index: 12,
      col: "L",
      key: "bcc_total_hours",
      header: "Tổng giờ BCC",
      width: 14,
      aliases: ["tong gio bcc", "tong gio", "bcc total hours", "gio bcc"],
    },
    {
      index: 13,
      col: "M",
      key: "carryover_prev_hours",
      header: "Giờ gối kỳ trước",
      width: 15,
      aliases: [
        "gio goi ky truoc",
        "gio goi thang truoc",
        "carryover prev hours",
      ],
    },
    {
      index: 14,
      col: "N",
      key: "base_and_shift_salary_vnd",
      header: "Lương cơ bản + Ca",
      width: 17,
      aliases: [
        "luong co ban ca",
        "luong co ban + ca",
        "luong co ban",
        "base salary",
        "base and shift salary vnd",
      ],
    },
    {
      index: 15,
      col: "O",
      key: "allowance_bonus_vnd",
      header: "Phụ cấp / Thưởng",
      width: 16,
      aliases: [
        "phu cap thuong",
        "phu cap / thuong",
        "phu cap",
        "allowance bonus",
        "allowance bonus vnd",
      ],
    },
    {
      index: 16,
      col: "P",
      key: "gross_income_vnd",
      header: "Tổng lương (Gross)",
      width: 17,
      aliases: [
        "tong luong gross",
        "tong luong",
        "tong thu nhap",
        "gross income",
        "gross income vnd",
      ],
    },
    {
      index: 17,
      col: "Q",
      key: "advance_deduction_vnd",
      header: "Trừ ứng lương",
      width: 15,
      aliases: [
        "tru ung luong",
        "khau tru ung luong",
        "advance deduction",
        "advance deduction vnd",
      ],
    },
    {
      index: 18,
      col: "R",
      key: "weekly_paid_w1_vnd",
      header: "Lương tuần W1",
      width: 14,
      aliases: ["luong tuan w1", "tuan 1", "weekly paid w1 vnd", "w1"],
    },
    {
      index: 19,
      col: "S",
      key: "weekly_paid_w2_vnd",
      header: "Lương tuần W2",
      width: 14,
      aliases: ["luong tuan w2", "tuan 2", "weekly paid w2 vnd", "w2"],
    },
    {
      index: 20,
      col: "T",
      key: "weekly_paid_w3_vnd",
      header: "Lương tuần W3",
      width: 14,
      aliases: ["luong tuan w3", "tuan 3", "weekly paid w3 vnd", "w3"],
    },
    {
      index: 21,
      col: "U",
      key: "weekly_paid_w4_vnd",
      header: "Lương tuần W4",
      width: 14,
      aliases: ["luong tuan w4", "tuan 4", "weekly paid w4 vnd", "w4"],
    },
    {
      index: 22,
      col: "V",
      key: "weekly_paid_w5_vnd",
      header: "Lương tuần W5",
      width: 14,
      aliases: ["luong tuan w5", "tuan 5", "weekly paid w5 vnd", "w5"],
    },
    {
      index: 23,
      col: "W",
      key: "weekly_paid_total_vnd",
      header: "Tổng lương tuần đã chi",
      width: 18,
      aliases: [
        "tong luong tuan da chi",
        "tong luong tuan",
        "system weekly paid total vnd",
        "weekly paid total vnd",
      ],
    },
    {
      index: 24,
      col: "X",
      key: "uniform_gear_deduction_vnd",
      header: "Trừ đồ/Thẻ/Khóa",
      width: 16,
      aliases: [
        "tru do the khoa",
        "tru do",
        "uniform gear deduction vnd",
      ],
    },
    {
      index: 25,
      col: "Y",
      key: "late_penalty_deduction_vnd",
      header: "Phạt muộn/dưới 3 công",
      width: 17,
      aliases: [
        "phat muon duoi 3 cong",
        "phat muon",
        "late penalty deduction vnd",
      ],
    },
    {
      index: 26,
      col: "Z",
      key: "prev_negative_carryover_vnd",
      header: "Gối trừ âm kỳ trước",
      width: 17,
      aliases: [
        "goi tru am ky truoc",
        "goi tru am thang truoc",
        "prev negative carryover vnd",
      ],
    },
    {
      index: 27,
      col: "AA",
      key: "total_deduction_vnd",
      header: "Tổng khấu trừ",
      width: 16,
      aliases: ["tong khau tru", "total deduction", "total deduction vnd"],
    },
    {
      index: 28,
      col: "AB",
      key: "payable_before_rounding_vnd",
      header: "Thanh toán",
      width: 16,
      aliases: ["thanh toan", "payable before rounding vnd", "con lai"],
    },
    {
      index: 29,
      col: "AC",
      key: "net_pay_vnd",
      header: "Thực nhận (làm tròn -3)",
      width: 18,
      aliases: [
        "thuc nhan lam tron -3",
        "thuc nhan lam tron 3",
        "thuc nhan",
        "thuc linh",
        "net pay",
        "net pay vnd",
      ],
    },
    {
      index: 30,
      col: "AD",
      key: "net_disposition",
      header: "Xử lý âm lương",
      width: 24,
      aliases: ["xu ly am luong", "net disposition", "phan loai am luong"],
    },
    {
      index: 31,
      col: "AE",
      key: "overpaid_weekly_warning",
      header: "Cảnh báo công tuần",
      width: 26,
      aliases: [
        "canh bao cong tuan",
        "overpaid weekly warning",
        "canh bao vuot cong tuan",
      ],
    },
    {
      index: 32,
      col: "AF",
      key: "note",
      header: "Ghi chú",
      width: 28,
      aliases: ["ghi chu", "note", "note raw"],
    },
  ]);

export type CanonicalPayrollTemplateV2RowInput = {
  stt?: number | null;
  worker_id?: string | null;
  worker_entry_id?: string | null;
  worker_code?: string | null;
  employee_code?: string | null;
  worker_name: string;
  recruiter_name?: string | null;
  provider_type?: CanonicalPayrollProviderType | string | null;
  vendor_id?: string | null;
  vendor_name?: string | null;
  join_date?: string | null;
  leave_date?: string | null;
  bank_account_number?: string | null;
  bank_name?: string | null;
  bcc_total_hours?: number | string | null;
  carryover_prev_hours?: number | string | null;
  base_and_shift_salary_vnd?: number | string | null;
  base_salary_vnd?: number | string | null;
  overtime_salary_vnd?: number | string | null;
  allowance_bonus_vnd?: number | string | null;
  advance_deduction_vnd?: number | string | null;
  system_advance_deduction_vnd?: number | string | null;
  weekly_paid_w1_vnd?: number | string | null;
  weekly_paid_w2_vnd?: number | string | null;
  weekly_paid_w3_vnd?: number | string | null;
  weekly_paid_w4_vnd?: number | string | null;
  weekly_paid_w5_vnd?: number | string | null;
  uniform_gear_deduction_vnd?: number | string | null;
  late_penalty_deduction_vnd?: number | string | null;
  prev_negative_carryover_vnd?: number | string | null;
  net_disposition?: CanonicalPayrollNetDisposition | string | null;
  overpaid_weekly_warning?: boolean | null;
  weekly_vs_bcc_diff_hours?: number | string | null;
  overpaid_weekly_warning_text?: string | null;
  note?: string | null;
};

export type CanonicalPayrollTemplateV2Input = {
  project_id: string;
  project_name?: string | null;
  pay_stream?: string | null;
  labor_track?: string | null;
  period_month: string;
  period_label?: string | null;
  cycle_start_date?: string | null;
  cycle_end_date?: string | null;
  rows: readonly CanonicalPayrollTemplateV2RowInput[];
};

export type UnifiedPayslipImportRow = {
  row_index: number;
  excel_row_number: number;
  worker_code: string;
  employee_code: string | null;
  worker_name: string;
  worker_name_norm: string;
  recruiter_name: string | null;
  provider_type: CanonicalPayrollProviderType;
  vendor_name: string | null;
  join_date: string | null;
  leave_date: string | null;
  bank_account_number: string | null;
  bank_name: string | null;
  bcc_total_hours: number;
  carryover_prev_hours: number;
  base_and_shift_salary_vnd: number;
  base_salary_vnd: number;
  overtime_salary_vnd: number;
  allowance_bonus_vnd: number;
  gross_income_vnd: number;
  advance_deduction_vnd: number;
  imported_advance_deduction_vnd: number;
  weekly_paid_w1_vnd: number;
  weekly_paid_w2_vnd: number;
  weekly_paid_w3_vnd: number;
  weekly_paid_w4_vnd: number;
  weekly_paid_w5_vnd: number;
  system_weekly_paid_total_vnd: number;
  uniform_gear_deduction_vnd: number;
  late_penalty_deduction_vnd: number;
  prev_negative_carryover_vnd: number;
  other_deduction_vnd: number;
  total_deduction_vnd: number;
  payable_before_rounding_vnd: number;
  net_pay_vnd: number;
  net_disposition: CanonicalPayrollNetDisposition;
  overpaid_weekly_warning: boolean;
  overpaid_weekly_warning_text: string | null;
  note_raw: string | null;
};

export type CanonicalPayrollValidationErrorCode =
  | "MISSING_WORKER_IDENTIFIER"
  | "INVALID_NUMBER"
  | "NEGATIVE_NOT_ALLOWED"
  | "INVALID_PROVIDER_TYPE"
  | "INVALID_NET_DISPOSITION"
  | "DUPLICATE_WORKER_CODE";

export type CanonicalPayrollValidationError = {
  excel_row_number: number;
  row_index: number;
  column_key: CanonicalPayrollV2ColumnKey | "row";
  code: CanonicalPayrollValidationErrorCode;
  message: string;
};

export type ParsedCanonicalPayrollV2Result = {
  ok: boolean;
  schema_version: typeof CANONICAL_PAYROLL_TEMPLATE_V2_SCHEMA_VERSION;
  sheet_name: string | null;
  header_row_number: number;
  total_data_rows: number;
  rows: UnifiedPayslipImportRow[];
  errors: CanonicalPayrollValidationError[];
  fatal_error?: string;
};

const ROSE_FILL_ARGB = "FFFEE2E2";
const ROSE_TEXT_ARGB = "FF991B1B";
const AMBER_FILL_ARGB = "FFFEF3C7";
const AMBER_TEXT_ARGB = "FF92400E";
const HEADER_FILL_ARGB = "FFE2E8F0";
const HEADER_ACCENT_FILL_ARGB = "FFDBEAFE";
const TOTAL_FILL_ARGB = "FFF1F5F9";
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

function toFiniteNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string") {
    const trimmed = value.trim().replace(/,/g, "");
    if (!trimmed) return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function roundVnd(value: unknown): number {
  const n = toFiniteNumber(value);
  return n === null ? 0 : Math.round(n);
}

function roundHours(value: unknown): number {
  const n = toFiniteNumber(value);
  return n === null ? 0 : Math.round(n * 100) / 100;
}

/**
 * Matches Excel `=IF(payable > 0, ROUNDDOWN(payable, -3), payable)`.
 * Positive payouts round down to nearest 1,000 VND; zero/negative values remain exact.
 */
export function roundDownThousandPositive(amountVnd: number): number {
  const rounded = Math.round(amountVnd);
  return rounded > 0 ? Math.floor(rounded / 1000) * 1000 : rounded;
}

export function deriveCanonicalNetDisposition(
  netPayVnd: number,
  explicit?: string | null,
): CanonicalPayrollNetDisposition {
  const parsed = parseNetDispositionToken(explicit);
  if (netPayVnd > 0) return "PAYABLE";
  if (netPayVnd === 0) return "ZERO_SETTLED";
  if (parsed === "PM_RECOVERY") return "PM_RECOVERY";
  return "NEGATIVE_CARRYOVER_NEXT";
}

function parseNetDispositionToken(
  raw?: string | null,
): CanonicalPayrollNetDisposition | null {
  const norm = normalizePayrollAliasKey(cleanText(raw));
  if (!norm) return null;
  if (
    norm === "pm recovery" ||
    norm === "pm_recovery" ||
    norm === "tru qlda" ||
    norm === "tru quan ly du an" ||
    norm === "quy trach nhiem qlda" ||
    norm === "qlda"
  ) {
    return "PM_RECOVERY";
  }
  if (
    norm === "negative carryover next" ||
    norm === "negative_carryover_next" ||
    norm === "carryover next period" ||
    norm === "carryover_next_period" ||
    norm === "goi ky sau" ||
    norm === "goi thang sau" ||
    norm === "am luong goi ky sau"
  ) {
    return "NEGATIVE_CARRYOVER_NEXT";
  }
  if (
    norm === "zero settled" ||
    norm === "zero_settled" ||
    norm === "bang 0" ||
    norm === "khong phai chi"
  ) {
    return "ZERO_SETTLED";
  }
  if (
    norm === "payable" ||
    norm === "chi luong" ||
    norm === "du dieu kien chi"
  ) {
    return "PAYABLE";
  }
  return null;
}

function normalizeProviderTypeInput(
  raw?: string | null,
): CanonicalPayrollProviderType | "INVALID" {
  const norm = normalizePayrollAliasKey(cleanText(raw));
  if (!norm) return "hrp";
  if (
    norm === "vendor" ||
    norm === "nha thau" ||
    norm === "doi tac" ||
    norm === "thau phu"
  ) {
    return "vendor";
  }
  if (
    norm === "hrp" ||
    norm === "noi bo" ||
    norm === "truc tiep" ||
    norm === "internal" ||
    norm === "cong ty"
  ) {
    return "hrp";
  }
  return "INVALID";
}

function formatProviderDisplayLabel(providerType: CanonicalPayrollProviderType): string {
  return providerType === "vendor" ? "Vendor" : "Nội bộ";
}

function formatPayStreamLabel(payStream?: string | null, laborTrack?: string | null): string {
  const token = cleanText(payStream || laborTrack).toUpperCase();
  if (token === "PERMANENT" || token === "CHINH_THUC") return "Chính thức";
  if (token === "TEMPORARY" || token === "THOI_VU") return "Thời vụ";
  return token || "Tổng hợp";
}

function formatOverpaidWarningText(row: CanonicalPayrollTemplateV2RowInput): string {
  const explicit = cleanText(row.overpaid_weekly_warning_text);
  if (explicit) return explicit;
  if (row.overpaid_weekly_warning !== true) return "";
  const diff = toFiniteNumber(row.weekly_vs_bcc_diff_hours);
  if (diff !== null && diff > 0) {
    return `⚠ Vượt công BCC (+${roundHours(diff)} giờ)`;
  }
  return "⚠ Lương tuần vượt công BCC";
}

function sanitizeAsciiSegment(raw: string, fallback: string): string {
  const ascii = raw
    .normalize("NFC")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 48);
  return ascii || fallback;
}

export function buildCanonicalPayrollTemplateV2Filename(
  input?: Partial<
    Pick<
      CanonicalPayrollTemplateV2Input,
      "project_id" | "pay_stream" | "labor_track" | "period_month"
    >
  > | null,
): string {
  if (!input) return CANONICAL_PAYROLL_TEMPLATE_V2_DEFAULT_FILENAME;
  const parts = ["khung_luong_chuan_v2"];
  if (input.project_id) {
    parts.push(sanitizeAsciiSegment(input.project_id, "du_an"));
  }
  const stream = cleanText(input.pay_stream || input.labor_track);
  if (stream) {
    parts.push(sanitizeAsciiSegment(stream.toLowerCase(), "luong"));
  }
  if (input.period_month) {
    parts.push(sanitizeAsciiSegment(input.period_month, "ky"));
  }
  return `${parts.join("_")}.xlsx`;
}

export function buildCanonicalPayrollTemplateV2DownloadHeaders(
  byteLength: number,
  filename: string = CANONICAL_PAYROLL_TEMPLATE_V2_DEFAULT_FILENAME,
): Record<string, string> {
  return buildStandardXlsxDownloadHeaders(filename, {
    "Content-Length": String(byteLength),
  });
}

function applyThinGridBorder(cell: ExcelJS.Cell): void {
  cell.border = {
    top: { style: "thin", color: { argb: BORDER_COLOR_ARGB } },
    left: { style: "thin", color: { argb: BORDER_COLOR_ARGB } },
    bottom: { style: "thin", color: { argb: BORDER_COLOR_ARGB } },
    right: { style: "thin", color: { argb: BORDER_COLOR_ARGB } },
  };
}

const FORMULA_COL_KEYS = new Set<CanonicalPayrollV2ColumnKey>([
  "gross_income_vnd",
  "weekly_paid_total_vnd",
  "total_deduction_vnd",
  "payable_before_rounding_vnd",
  "net_pay_vnd",
]);

const MONEY_COL_INDICES = new Set<number>([
  14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29,
]);

const TEXT_COL_INDICES = new Set<number>([
  2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 30, 31, 32,
]);

export async function buildCanonicalPayrollTemplateV2Xlsx(
  input: CanonicalPayrollTemplateV2Input,
  branding: Partial<OrgBrandingIdentity> | null = null,
): Promise<Uint8Array> {
  const { brandName, companyLegalName } = resolveBrandingIdentity(branding);
  const excel = await loadExcelJs();
  const workbook = new excel.Workbook();
  workbook.creator = `${brandName} BI`;
  workbook.created = new Date();

  const sheet = workbook.addWorksheet(CANONICAL_PAYROLL_TEMPLATE_V2_SHEET_NAME, {
    pageSetup: {
      paperSize: 9,
      orientation: "landscape",
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
      printTitlesRow: `${CANONICAL_PAYROLL_TEMPLATE_V2_HEADER_ROW}:${CANONICAL_PAYROLL_TEMPLATE_V2_HEADER_ROW}`,
    },
  });

  for (const colDef of CANONICAL_PAYROLL_V2_COLUMNS) {
    sheet.getColumn(colDef.index).width = colDef.width;
  }

  const projectDisplay =
    cleanText(input.project_name) || cleanText(input.project_id) || "Dự án";
  const streamDisplay = formatPayStreamLabel(input.pay_stream, input.labor_track);
  const periodDisplay =
    cleanText(input.period_label) || cleanText(input.period_month);

  // Row 1: Org legal name + BI system label
  sheet.mergeCells("A1:P1");
  sheet.mergeCells("Q1:AF1");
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

  r1.getCell(17).value = neutralizeSpreadsheetCell(
    `Hệ thống ${brandName} BI · Khung lương chuẩn 2.0 (${CANONICAL_PAYROLL_TEMPLATE_V2_SCHEMA_VERSION})`,
  );
  r1.getCell(17).font = {
    name: "Arial",
    size: 9,
    italic: true,
    color: { argb: TEXT_MUTED_ARGB },
  };
  r1.getCell(17).alignment = { vertical: "middle", horizontal: "right" };

  // Row 2: Title
  sheet.mergeCells("A2:AF2");
  const r2 = sheet.getRow(2);
  r2.height = 24;
  r2.getCell(1).value = neutralizeSpreadsheetCell(
    `BẢNG LƯƠNG TỔNG HỢP CHUẨN 2.0 — ${projectDisplay.toLocaleUpperCase("vi-VN")} (${streamDisplay.toLocaleUpperCase("vi-VN")}) — KỲ ${periodDisplay.toLocaleUpperCase("vi-VN")}`,
  );
  r2.getCell(1).font = {
    name: "Arial",
    size: 12.5,
    bold: true,
    color: { argb: TEXT_DARK_ARGB },
  };
  r2.getCell(1).alignment = { vertical: "middle", horizontal: "center" };

  // Row 3: Metadata strip
  sheet.mergeCells("A3:AF3");
  const r3 = sheet.getRow(3);
  r3.height = 18;
  const dateRangeBits: string[] = [
    `Mã dự án: ${input.project_id}`,
    `Luồng: ${streamDisplay}`,
    `Kỳ: ${input.period_month}`,
  ];
  const startFmt = formatVnDateOrEmpty(input.cycle_start_date);
  const endFmt = formatVnDateOrEmpty(input.cycle_end_date);
  if (startFmt && endFmt) {
    dateRangeBits.push(`Chu kỳ: ${startFmt} – ${endFmt}`);
  }
  dateRangeBits.push(`Tổng dòng: ${input.rows.length}`);
  r3.getCell(1).value = neutralizeSpreadsheetCell(dateRangeBits.join(" · "));
  r3.getCell(1).font = {
    name: "Arial",
    size: 9,
    italic: true,
    color: { argb: TEXT_MUTED_ARGB },
  };
  r3.getCell(1).alignment = { vertical: "middle", horizontal: "center" };

  // Row 4: Legend strip
  sheet.mergeCells("A4:AF4");
  const r4 = sheet.getRow(4);
  r4.height = 16;
  r4.getCell(1).value = neutralizeSpreadsheetCell(
    "Màu hồng nhạt (#FEE2E2): Cảnh báo công tuần vượt BCC · Màu vàng nhạt (#FEF3C7): Dòng âm lương (chọn NEGATIVE_CARRYOVER_NEXT hoặc PM_RECOVERY ở cột AD) · Cột J (Số TK) khóa định dạng text (@).",
  );
  r4.getCell(1).font = {
    name: "Arial",
    size: 8.5,
    color: { argb: TEXT_MUTED_ARGB },
  };
  r4.getCell(1).alignment = { vertical: "middle", horizontal: "left" };

  // Row 5: 32-column table header
  const headerRow = sheet.getRow(CANONICAL_PAYROLL_TEMPLATE_V2_HEADER_ROW);
  headerRow.height = 34;
  for (const colDef of CANONICAL_PAYROLL_V2_COLUMNS) {
    const cell = headerRow.getCell(colDef.index);
    cell.value = neutralizeSpreadsheetCell(colDef.header);
    cell.numFmt = "@";
    cell.font = {
      name: "Arial",
      size: 9,
      bold: true,
      color: { argb: TEXT_DARK_ARGB },
    };
    cell.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: {
        argb: FORMULA_COL_KEYS.has(colDef.key)
          ? HEADER_ACCENT_FILL_ARGB
          : HEADER_FILL_ARGB,
      },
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

  // Freeze header rows (rows 1..5) and identity columns (A..D)
  sheet.views = [
    {
      state: "frozen",
      ySplit: CANONICAL_PAYROLL_TEMPLATE_V2_HEADER_ROW,
      xSplit: 4,
    },
  ];

  const firstDataRow = CANONICAL_PAYROLL_TEMPLATE_V2_HEADER_ROW + 1;
  let currentRowNum = firstDataRow;

  // Running totals for cached footer values
  let sumBccHours = 0;
  let sumCarryHours = 0;
  let sumBaseShift = 0;
  let sumAllowance = 0;
  let sumGross = 0;
  let sumAdvance = 0;
  let sumW1 = 0;
  let sumW2 = 0;
  let sumW3 = 0;
  let sumW4 = 0;
  let sumW5 = 0;
  let sumWeeklyTotal = 0;
  let sumUniform = 0;
  let sumLatePenalty = 0;
  let sumPrevNeg = 0;
  let sumTotalDed = 0;
  let sumPayable = 0;
  let sumNetPay = 0;

  input.rows.forEach((raw, idx) => {
    const r = currentRowNum;
    const excelRow = sheet.getRow(r);
    excelRow.height = 22;

    const providerParsed = normalizeProviderTypeInput(raw.provider_type);
    const providerType: CanonicalPayrollProviderType =
      providerParsed === "vendor" ? "vendor" : "hrp";

    const bccHours = roundHours(raw.bcc_total_hours);
    const carryHours = roundHours(raw.carryover_prev_hours);
    const baseAndShift =
      raw.base_and_shift_salary_vnd !== undefined &&
      raw.base_and_shift_salary_vnd !== null
        ? roundVnd(raw.base_and_shift_salary_vnd)
        : roundVnd(raw.base_salary_vnd) + roundVnd(raw.overtime_salary_vnd);
    const allowanceBonus = roundVnd(raw.allowance_bonus_vnd);
    const grossVnd = baseAndShift + allowanceBonus;

    const advanceVnd =
      raw.advance_deduction_vnd !== undefined &&
      raw.advance_deduction_vnd !== null
        ? roundVnd(raw.advance_deduction_vnd)
        : roundVnd(raw.system_advance_deduction_vnd);

    const w1 = roundVnd(raw.weekly_paid_w1_vnd);
    const w2 = roundVnd(raw.weekly_paid_w2_vnd);
    const w3 = roundVnd(raw.weekly_paid_w3_vnd);
    const w4 = roundVnd(raw.weekly_paid_w4_vnd);
    const w5 = roundVnd(raw.weekly_paid_w5_vnd);
    const weeklyTotal = w1 + w2 + w3 + w4 + w5;

    const uniformDed = roundVnd(raw.uniform_gear_deduction_vnd);
    const latePenalty = roundVnd(raw.late_penalty_deduction_vnd);
    const prevNegCarry = roundVnd(raw.prev_negative_carryover_vnd);
    const totalDed =
      advanceVnd + weeklyTotal + uniformDed + latePenalty + prevNegCarry;
    const payableBeforeRound = grossVnd - totalDed;
    const netPay = roundDownThousandPositive(payableBeforeRound);
    const disposition = deriveCanonicalNetDisposition(netPay, raw.net_disposition);
    const warningText = formatOverpaidWarningText(raw);
    const isOverpaid = raw.overpaid_weekly_warning === true || warningText.length > 0;
    const isNegative = netPay < 0;

    sumBccHours = Math.round((sumBccHours + bccHours) * 100) / 100;
    sumCarryHours = Math.round((sumCarryHours + carryHours) * 100) / 100;
    sumBaseShift += baseAndShift;
    sumAllowance += allowanceBonus;
    sumGross += grossVnd;
    sumAdvance += advanceVnd;
    sumW1 += w1;
    sumW2 += w2;
    sumW3 += w3;
    sumW4 += w4;
    sumW5 += w5;
    sumWeeklyTotal += weeklyTotal;
    sumUniform += uniformDed;
    sumLatePenalty += latePenalty;
    sumPrevNeg += prevNegCarry;
    sumTotalDed += totalDed;
    sumPayable += payableBeforeRound;
    sumNetPay += netPay;

    const stt =
      typeof raw.stt === "number" && Number.isFinite(raw.stt) && raw.stt > 0
        ? Math.trunc(raw.stt)
        : idx + 1;

    excelRow.getCell(1).value = stt;
    excelRow.getCell(2).value = neutralizeSpreadsheetCell(cleanText(raw.worker_code));
    excelRow.getCell(3).value = neutralizeSpreadsheetCell(cleanText(raw.employee_code));
    excelRow.getCell(4).value = neutralizeSpreadsheetCell(cleanText(raw.worker_name));
    excelRow.getCell(5).value = neutralizeSpreadsheetCell(cleanText(raw.recruiter_name));
    excelRow.getCell(6).value = neutralizeSpreadsheetCell(
      formatProviderDisplayLabel(providerType),
    );
    excelRow.getCell(7).value = neutralizeSpreadsheetCell(
      providerType === "vendor" ? cleanText(raw.vendor_name) : "",
    );
    excelRow.getCell(8).value = neutralizeSpreadsheetCell(
      formatVnDateOrEmpty(raw.join_date),
    );
    excelRow.getCell(9).value = neutralizeSpreadsheetCell(
      formatVnDateOrEmpty(raw.leave_date),
    );
    // Strict string value + `@` numFmt preserves leading zeros in STK
    excelRow.getCell(10).value = neutralizeSpreadsheetCell(
      cleanText(raw.bank_account_number),
    );
    excelRow.getCell(11).value = neutralizeSpreadsheetCell(cleanText(raw.bank_name));
    excelRow.getCell(12).value = bccHours;
    excelRow.getCell(13).value = carryHours;
    excelRow.getCell(14).value = baseAndShift;
    excelRow.getCell(15).value = allowanceBonus;
    excelRow.getCell(16).value = {
      formula: `N${r}+O${r}`,
      result: grossVnd,
    };
    excelRow.getCell(17).value = advanceVnd;
    excelRow.getCell(18).value = w1;
    excelRow.getCell(19).value = w2;
    excelRow.getCell(20).value = w3;
    excelRow.getCell(21).value = w4;
    excelRow.getCell(22).value = w5;
    excelRow.getCell(23).value = {
      formula: `SUM(R${r}:V${r})`,
      result: weeklyTotal,
    };
    excelRow.getCell(24).value = uniformDed;
    excelRow.getCell(25).value = latePenalty;
    excelRow.getCell(26).value = prevNegCarry;
    excelRow.getCell(27).value = {
      formula: `Q${r}+W${r}+X${r}+Y${r}+Z${r}`,
      result: totalDed,
    };
    excelRow.getCell(28).value = {
      formula: `P${r}-AA${r}`,
      result: payableBeforeRound,
    };
    excelRow.getCell(29).value = {
      formula: `IF(AB${r}>0,ROUNDDOWN(AB${r},-3),AB${r})`,
      result: netPay,
    };
    excelRow.getCell(30).value =
      disposition === "PM_RECOVERY"
        ? "PM_RECOVERY"
        : {
            formula: `IF(AC${r}>0,"PAYABLE",IF(AC${r}=0,"ZERO_SETTLED","NEGATIVE_CARRYOVER_NEXT"))`,
            result: disposition,
          };
    excelRow.getCell(31).value = neutralizeSpreadsheetCell(warningText);
    excelRow.getCell(32).value = neutralizeSpreadsheetCell(cleanText(raw.note));

    for (let c = 1; c <= CANONICAL_PAYROLL_V2_COLUMNS.length; c += 1) {
      const cell = excelRow.getCell(c);
      applyThinGridBorder(cell);
      cell.font = {
        name: "Arial",
        size: 9.5,
        bold: c === 29,
        color: { argb: TEXT_DARK_ARGB },
      };

      if (c === 1 || c === 6 || c === 8 || c === 9) {
        cell.alignment = { vertical: "middle", horizontal: "center" };
      } else if (c === 12 || c === 13 || MONEY_COL_INDICES.has(c)) {
        cell.alignment = { vertical: "middle", horizontal: "right" };
      } else {
        cell.alignment = {
          vertical: "middle",
          horizontal: "left",
          wrapText: c === 4 || c === 31 || c === 32,
        };
      }

      if (TEXT_COL_INDICES.has(c)) {
        cell.numFmt = "@";
      } else if (c === 12 || c === 13) {
        cell.numFmt = "#,##0.##";
      } else if (MONEY_COL_INDICES.has(c)) {
        cell.numFmt = "#,##0";
      }

      // Row highlighting: soft rose for overpaid_weekly_warning, soft amber for negative net
      if (isOverpaid) {
        cell.fill = {
          type: "pattern",
          pattern: "solid",
          fgColor: { argb: ROSE_FILL_ARGB },
        };
      } else if (isNegative) {
        cell.fill = {
          type: "pattern",
          pattern: "solid",
          fgColor: { argb: AMBER_FILL_ARGB },
        };
      }
    }

    if (isOverpaid) {
      const warnCell = excelRow.getCell(31);
      warnCell.font = {
        name: "Arial",
        size: 9,
        bold: true,
        color: { argb: ROSE_TEXT_ARGB },
      };
    }

    if (isNegative) {
      for (const negCol of [28, 29, 30]) {
        const negCell = excelRow.getCell(negCol);
        negCell.fill = {
          type: "pattern",
          pattern: "solid",
          fgColor: { argb: AMBER_FILL_ARGB },
        };
        negCell.font = {
          name: "Arial",
          size: 9.5,
          bold: true,
          color: { argb: AMBER_TEXT_ARGB },
        };
      }
    }

    currentRowNum += 1;
  });

  // Footer TỔNG CỘNG row
  const lastDataRow = currentRowNum - 1;
  const totalRowNum = currentRowNum;
  sheet.mergeCells(`A${totalRowNum}:K${totalRowNum}`);
  const totalRow = sheet.getRow(totalRowNum);
  totalRow.height = 24;
  totalRow.getCell(1).value = neutralizeSpreadsheetCell(
    `TỔNG CỘNG (${input.rows.length} NLĐ)`,
  );

  const sumSpec: ReadonlyArray<readonly [number, string, number, string]> = [
    [12, "L", sumBccHours, "#,##0.##"],
    [13, "M", sumCarryHours, "#,##0.##"],
    [14, "N", sumBaseShift, "#,##0"],
    [15, "O", sumAllowance, "#,##0"],
    [16, "P", sumGross, "#,##0"],
    [17, "Q", sumAdvance, "#,##0"],
    [18, "R", sumW1, "#,##0"],
    [19, "S", sumW2, "#,##0"],
    [20, "T", sumW3, "#,##0"],
    [21, "U", sumW4, "#,##0"],
    [22, "V", sumW5, "#,##0"],
    [23, "W", sumWeeklyTotal, "#,##0"],
    [24, "X", sumUniform, "#,##0"],
    [25, "Y", sumLatePenalty, "#,##0"],
    [26, "Z", sumPrevNeg, "#,##0"],
    [27, "AA", sumTotalDed, "#,##0"],
    [28, "AB", sumPayable, "#,##0"],
    [29, "AC", sumNetPay, "#,##0"],
  ];

  for (const [colIdx, colLetter, cachedTotal, fmt] of sumSpec) {
    const cell = totalRow.getCell(colIdx);
    cell.value =
      lastDataRow >= firstDataRow
        ? {
            formula: `SUM(${colLetter}${firstDataRow}:${colLetter}${lastDataRow})`,
            result: cachedTotal,
          }
        : 0;
    cell.numFmt = fmt;
  }

  for (let c = 1; c <= CANONICAL_PAYROLL_V2_COLUMNS.length; c += 1) {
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
      horizontal: c === 1 ? "center" : c >= 12 && c <= 29 ? "right" : "left",
    };
  }

  // Read-only HuongDan sheet
  const guide = workbook.addWorksheet(
    CANONICAL_PAYROLL_TEMPLATE_V2_GUIDE_SHEET_NAME,
  );
  guide.getColumn(1).width = 28;
  guide.getColumn(2).width = 96;
  const gHeader = guide.addRow([
    neutralizeSpreadsheetCell("Hạng mục"),
    neutralizeSpreadsheetCell(
      `Hướng dẫn sử dụng Khung Lương Chuẩn 2.0 (${brandName} BI)`,
    ),
  ]);
  gHeader.font = { name: "Arial", size: 10, bold: true };
  gHeader.fill = {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb: HEADER_FILL_ARGB },
  };

  const guideLines: ReadonlyArray<readonly [string, string]> = [
    ["Mã dự án / Luồng / Kỳ", `${input.project_id} · ${streamDisplay} · ${input.period_month}`],
    [
      "Cột A–K (Định danh & Ngân hàng)",
      "Được hệ thống đổ sẵn từ hồ sơ chuẩn BI. Không xóa Mã NLĐ (cột B). Cột J (Số TK) khóa định dạng Text (@) để không bao giờ mất số 0 đầu.",
    ],
    [
      "Cột L–M (Giờ công)",
      "Tổng giờ BCC lấy từ dữ liệu bảng chấm công đã import; Giờ gối kỳ trước (nếu có) nhập số thập phân >= 0.",
    ],
    [
      "Cột N–P (Thu nhập Gross)",
      "Kế toán nhập Lương cơ bản + Ca (cột N) và Phụ cấp / Thưởng (cột O). Cột P tự tính =N+O.",
    ],
    [
      "Cột Q–Z (Khấu trừ tự động)",
      "Trừ ứng lương, Lương tuần W1..W5 đã chi, Trừ đồ/Thẻ/Khóa (phần nội bộ), Phạt muộn/dưới 3 công và Gối trừ âm kỳ trước được đổ sẵn. Cột W tự tính =SUM(R:V); cột AA tự tính tổng khấu trừ.",
    ],
    [
      "Cột AB–AC (Thanh toán & Thực nhận)",
      "Cột AB = P - AA. Cột AC làm tròn xuống hàng nghìn cho dòng dương: =IF(AB>0, ROUNDDOWN(AB,-3), AB). Dòng âm giữ nguyên số âm để theo dõi công nợ.",
    ],
    [
      "Cột AD (Xử lý âm lương)",
      "Giá trị hợp lệ: PAYABLE (dương), ZERO_SETTLED (= 0), NEGATIVE_CARRYOVER_NEXT (âm gối kỳ sau), PM_RECOVERY (âm quy trách nhiệm trừ QLDA).",
    ],
    [
      "Cột AE (Cảnh báo công tuần)",
      "Dòng tô hồng nhạt (#FEE2E2) báo hiệu lương tuần đã chi vượt giờ công BCC thực tế; cần đối soát lại trước khi chốt chi.",
    ],
  ];

  for (const [topic, desc] of guideLines) {
    const row = guide.addRow([
      neutralizeSpreadsheetCell(topic),
      neutralizeSpreadsheetCell(desc),
    ]);
    row.getCell(1).numFmt = "@";
    row.getCell(2).numFmt = "@";
    row.getCell(1).font = { name: "Arial", size: 9.5, bold: true };
    row.getCell(2).font = { name: "Arial", size: 9.5 };
    row.getCell(2).alignment = { wrapText: true, vertical: "top" };
  }

  await guide.protect("", {
    selectLockedCells: true,
    selectUnlockedCells: true,
  });

  const buffer = await workbook.xlsx.writeBuffer({ useSharedStrings: true });
  return new Uint8Array(buffer);
}

// ---------------------------------------------------------------------------
// Parser: Canonical Payroll Template 2.0 (.xlsx) -> UnifiedPayslipImportRow[]
// ---------------------------------------------------------------------------

function readCellText(cell: ExcelJS.Cell): string {
  const val = cell.value;
  if (val === null || val === undefined) return "";
  if (typeof val === "number") return Number.isFinite(val) ? String(val) : "";
  if (typeof val === "string") return val.trim().replace(/^'/, "");
  if (val instanceof Date) {
    const yyyy = val.getUTCFullYear();
    const mm = String(val.getUTCMonth() + 1).padStart(2, "0");
    const dd = String(val.getUTCDate()).padStart(2, "0");
    return `${yyyy}-${mm}-${dd}`;
  }
  if (typeof val === "object") {
    const rec = val as unknown as Record<string, unknown>;
    if ("result" in rec && rec.result !== null && rec.result !== undefined) {
      if (typeof rec.result === "number" || typeof rec.result === "string") {
        return String(rec.result).trim().replace(/^'/, "");
      }
      return "";
    }
    if ("richText" in rec && Array.isArray(rec.richText)) {
      return rec.richText
        .map((p) =>
          p && typeof p === "object" && "text" in p
            ? String((p as { text?: unknown }).text ?? "")
            : "",
        )
        .join("")
        .trim()
        .replace(/^'/, "");
    }
    if ("text" in rec && typeof rec.text === "string") {
      return rec.text.trim().replace(/^'/, "");
    }
  }
  return String(val).trim().replace(/^'/, "");
}

function parseNumericString(raw: string): number | null | "INVALID" {
  const cleaned = raw.trim().replace(/\s+/g, "");
  if (cleaned === "" || cleaned === "-" || cleaned === "—") return null;
  let normalized = cleaned.replace(/[₫đvnd]/gi, "");
  if (/^-?\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(normalized)) {
    normalized = normalized.replace(/,/g, "");
  } else if (/^-?\d{1,3}(?:\.\d{3})+$/.test(normalized)) {
    normalized = normalized.replace(/\./g, "");
  } else if (/^-?\d+,\d{1,2}$/.test(normalized)) {
    normalized = normalized.replace(",", ".");
  }
  const num = Number(normalized);
  return Number.isFinite(num) ? num : "INVALID";
}

type ExtractedNumericCell =
  | { kind: "empty" }
  | { kind: "literal"; value: number }
  | { kind: "formula"; formula: string; cachedResult: number | null }
  | { kind: "invalid" };

function extractNumericCell(cell: ExcelJS.Cell): ExtractedNumericCell {
  const val = cell.value;
  if (val === null || val === undefined) return { kind: "empty" };
  if (typeof val === "number") {
    return Number.isFinite(val) ? { kind: "literal", value: val } : { kind: "invalid" };
  }
  if (typeof val === "string") {
    const parsed = parseNumericString(val.replace(/^'/, ""));
    if (parsed === null) return { kind: "empty" };
    if (parsed === "INVALID") return { kind: "invalid" };
    return { kind: "literal", value: parsed };
  }
  if (typeof val === "object") {
    const rec = val as unknown as Record<string, unknown>;
    if ("formula" in rec || "sharedFormula" in rec) {
      const formula =
        typeof rec.formula === "string"
          ? rec.formula.trim()
          : typeof rec.sharedFormula === "string"
            ? rec.sharedFormula.trim()
            : "";
      const res = rec.result;
      if (res === null || res === undefined || res === "") {
        return { kind: "formula", formula, cachedResult: null };
      }
      if (typeof res === "number") {
        return Number.isFinite(res)
          ? { kind: "formula", formula, cachedResult: res }
          : { kind: "invalid" };
      }
      if (typeof res === "object" && res !== null && "error" in res) {
        return { kind: "formula", formula, cachedResult: null };
      }
      const parsedRes = parseNumericString(String(res));
      if (parsedRes === "INVALID") {
        return { kind: "formula", formula, cachedResult: null };
      }
      return { kind: "formula", formula, cachedResult: parsedRes };
    }
    if ("error" in rec) return { kind: "invalid" };
    const text = readCellText(cell);
    const parsed = parseNumericString(text);
    if (parsed === null) return { kind: "empty" };
    if (parsed === "INVALID") return { kind: "invalid" };
    return { kind: "literal", value: parsed };
  }
  return { kind: "invalid" };
}

function toSafeVnd(value: number): number | "INVALID" {
  const rounded = Math.round(value);
  if (!Number.isSafeInteger(rounded) || Math.abs(rounded) > MAX_VND_ABS) {
    return "INVALID";
  }
  return rounded;
}

function parseDateCellToIso(cell: ExcelJS.Cell): string | null {
  const text = readCellText(cell);
  if (!text) return null;
  const upper = text.toUpperCase();
  if (upper === "ON" || upper === "-" || upper === "—") return null;
  return parseVnDateInputToIso(text);
}

function parseOverpaidFlag(text: string): boolean {
  const norm = normalizePayrollAliasKey(text);
  if (!norm) return false;
  if (
    norm === "0" ||
    norm === "false" ||
    norm === "no" ||
    norm === "khong" ||
    norm === "ok" ||
    norm === "binh thuong"
  ) {
    return false;
  }
  return true;
}

function isStandardTemplateFormula(formula: string, expectedPattern: RegExp): boolean {
  const compact = formula.replace(/\s+/g, "").replace(/^=/, "").toUpperCase();
  return compact.length === 0 || expectedPattern.test(compact);
}

export async function parseCanonicalPayrollTemplateV2Xlsx(
  buffer: Uint8Array | ArrayBuffer | Buffer,
): Promise<ParsedCanonicalPayrollV2Result> {
  const bytes =
    buffer instanceof Uint8Array
      ? buffer
      : new Uint8Array(buffer);

  if (
    !bytes ||
    bytes.byteLength === 0 ||
    bytes.byteLength > CANONICAL_PAYROLL_TEMPLATE_V2_MAX_BYTES
  ) {
    return {
      ok: false,
      schema_version: CANONICAL_PAYROLL_TEMPLATE_V2_SCHEMA_VERSION,
      sheet_name: null,
      header_row_number: -1,
      total_data_rows: 0,
      rows: [],
      errors: [],
      fatal_error: "Tệp Khung lương chuẩn 2.0 rỗng hoặc vượt quá 15MB.",
    };
  }

  const excel = await loadExcelJs();
  const workbook = new excel.Workbook();
  try {
    await workbook.xlsx.load(
      Buffer.from(bytes) as unknown as Parameters<ExcelJS.Xlsx["load"]>[0],
    );
  } catch {
    return {
      ok: false,
      schema_version: CANONICAL_PAYROLL_TEMPLATE_V2_SCHEMA_VERSION,
      sheet_name: null,
      header_row_number: -1,
      total_data_rows: 0,
      rows: [],
      errors: [],
      fatal_error: "Không thể đọc tệp Excel Khung lương chuẩn 2.0 (.xlsx không hợp lệ).",
    };
  }

  const sheet =
    workbook.getWorksheet(CANONICAL_PAYROLL_TEMPLATE_V2_SHEET_NAME) ??
    workbook.worksheets.find(
      (ws) =>
        normalizePayrollAliasKey(ws.name) !==
        normalizePayrollAliasKey(CANONICAL_PAYROLL_TEMPLATE_V2_GUIDE_SHEET_NAME),
    ) ??
    workbook.worksheets[0];

  if (!sheet) {
    return {
      ok: false,
      schema_version: CANONICAL_PAYROLL_TEMPLATE_V2_SCHEMA_VERSION,
      sheet_name: null,
      header_row_number: -1,
      total_data_rows: 0,
      rows: [],
      errors: [],
      fatal_error: "Tệp Excel không có sheet dữ liệu bảng lương.",
    };
  }

  const aliasToKey = new Map<string, CanonicalPayrollV2ColumnKey>();
  for (const col of CANONICAL_PAYROLL_V2_COLUMNS) {
    aliasToKey.set(normalizePayrollAliasKey(col.header), col.key);
    for (const alias of col.aliases) {
      aliasToKey.set(normalizePayrollAliasKey(alias), col.key);
    }
  }

  let headerRowNumber = -1;
  let colMap = new Map<CanonicalPayrollV2ColumnKey, number>();

  const maxHeaderRow = Math.min(sheet.rowCount, HEADER_SCAN_ROWS);
  for (let r = 1; r <= maxHeaderRow; r += 1) {
    const row = sheet.getRow(r);
    const candidateMap = new Map<CanonicalPayrollV2ColumnKey, number>();
    const maxCol = Math.min(Math.max(row.cellCount, 32), 50);
    for (let c = 1; c <= maxCol; c += 1) {
      const text = readCellText(row.getCell(c));
      if (!text) continue;
      const key = aliasToKey.get(normalizePayrollAliasKey(text));
      if (key && !candidateMap.has(key)) {
        candidateMap.set(key, c);
      }
    }
    if (
      (candidateMap.has("worker_code") || candidateMap.has("worker_name")) &&
      (candidateMap.has("net_pay_vnd") ||
        candidateMap.has("gross_income_vnd") ||
        candidateMap.has("base_and_shift_salary_vnd"))
    ) {
      headerRowNumber = r;
      colMap = candidateMap;
      break;
    }
  }

  if (headerRowNumber < 1) {
    return {
      ok: false,
      schema_version: CANONICAL_PAYROLL_TEMPLATE_V2_SCHEMA_VERSION,
      sheet_name: sheet.name,
      header_row_number: -1,
      total_data_rows: 0,
      rows: [],
      errors: [],
      fatal_error:
        "Không tìm thấy dòng tiêu đề Khung lương chuẩn 2.0 hợp lệ (cần cột Mã NLĐ/Họ tên và Lương/Thực nhận).",
    };
  }

  const rows: UnifiedPayslipImportRow[] = [];
  const errors: CanonicalPayrollValidationError[] = [];
  const seenWorkerCodes = new Set<string>();
  const lastRow = Math.min(sheet.rowCount, headerRowNumber + MAX_SCANNED_ROWS);

  const getCell = (excelRow: ExcelJS.Row, key: CanonicalPayrollV2ColumnKey) => {
    const colIdx = colMap.get(key);
    return colIdx ? excelRow.getCell(colIdx) : null;
  };

  for (let r = headerRowNumber + 1; r <= lastRow; r += 1) {
    const excelRow = sheet.getRow(r);
    const sttText = getCell(excelRow, "stt") ? readCellText(getCell(excelRow, "stt")!) : "";
    const workerCode = getCell(excelRow, "worker_code")
      ? readCellText(getCell(excelRow, "worker_code")!)
      : "";
    const employeeCode = getCell(excelRow, "employee_code")
      ? readCellText(getCell(excelRow, "employee_code")!)
      : "";
    const workerName = getCell(excelRow, "worker_name")
      ? readCellText(getCell(excelRow, "worker_name")!)
      : "";

    // Skip footer TỔNG CỘNG rows and blank rows
    const sttNorm = normalizePayrollAliasKey(sttText);
    const nameNorm = normalizePayrollAliasKey(workerName);
    const codeNorm = normalizePayrollAliasKey(workerCode);
    if (
      sttNorm.startsWith("tong cong") ||
      sttNorm === "tong" ||
      sttNorm === "total" ||
      (!workerCode &&
        (nameNorm.startsWith("tong cong") || nameNorm === "tong" || nameNorm === "total")) ||
      codeNorm.startsWith("tong cong") ||
      codeNorm === "tong"
    ) {
      continue;
    }

    const hasAnyCoreValue =
      workerCode.length > 0 || employeeCode.length > 0 || workerName.length > 0;
    if (!hasAnyCoreValue) {
      continue;
    }

    const rowIndex = rows.length + 1;

    if (!workerCode && !employeeCode) {
      errors.push({
        excel_row_number: r,
        row_index: rowIndex,
        column_key: "worker_code",
        code: "MISSING_WORKER_IDENTIFIER",
        message: `Dòng ${r}: Thiếu cả Mã NLĐ và Mã NV.`,
      });
    } else if (workerCode) {
      const dedupeKey = workerCode.toUpperCase();
      if (seenWorkerCodes.has(dedupeKey)) {
        errors.push({
          excel_row_number: r,
          row_index: rowIndex,
          column_key: "worker_code",
          code: "DUPLICATE_WORKER_CODE",
          message: `Dòng ${r}: Trùng Mã NLĐ "${workerCode}" trong cùng tệp.`,
        });
      } else {
        seenWorkerCodes.add(dedupeKey);
      }
    }

    if (!workerName) {
      errors.push({
        excel_row_number: r,
        row_index: rowIndex,
        column_key: "worker_name",
        code: "MISSING_WORKER_IDENTIFIER",
        message: `Dòng ${r}: Thiếu Họ tên NLĐ.`,
      });
    }

    const readNonNegativeHours = (key: CanonicalPayrollV2ColumnKey): number => {
      const cell = getCell(excelRow, key);
      if (!cell) return 0;
      const extracted = extractNumericCell(cell);
      if (extracted.kind === "empty") return 0;
      if (extracted.kind === "invalid") {
        errors.push({
          excel_row_number: r,
          row_index: rowIndex,
          column_key: key,
          code: "INVALID_NUMBER",
          message: `Dòng ${r}: Giá trị giờ ở cột ${key} không hợp lệ.`,
        });
        return 0;
      }
      const val =
        extracted.kind === "literal"
          ? extracted.value
          : (extracted.cachedResult ?? 0);
      if (val < 0) {
        errors.push({
          excel_row_number: r,
          row_index: rowIndex,
          column_key: key,
          code: "NEGATIVE_NOT_ALLOWED",
          message: `Dòng ${r}: Giá trị giờ ở cột ${key} không được âm.`,
        });
        return 0;
      }
      return Math.round(val * 100) / 100;
    };

    const readDirectVnd = (
      key: CanonicalPayrollV2ColumnKey,
      allowNegative = false,
    ): number => {
      const cell = getCell(excelRow, key);
      if (!cell) return 0;
      const extracted = extractNumericCell(cell);
      if (extracted.kind === "empty") return 0;
      if (extracted.kind === "invalid") {
        errors.push({
          excel_row_number: r,
          row_index: rowIndex,
          column_key: key,
          code: "INVALID_NUMBER",
          message: `Dòng ${r}: Giá trị tiền ở cột ${key} không hợp lệ.`,
        });
        return 0;
      }
      const rawVal =
        extracted.kind === "literal"
          ? extracted.value
          : (extracted.cachedResult ?? 0);
      const safe = toSafeVnd(rawVal);
      if (safe === "INVALID") {
        errors.push({
          excel_row_number: r,
          row_index: rowIndex,
          column_key: key,
          code: "INVALID_NUMBER",
          message: `Dòng ${r}: Giá trị tiền ở cột ${key} vượt giới hạn an toàn.`,
        });
        return 0;
      }
      if (!allowNegative && safe < 0) {
        errors.push({
          excel_row_number: r,
          row_index: rowIndex,
          column_key: key,
          code: "NEGATIVE_NOT_ALLOWED",
          message: `Dòng ${r}: Giá trị ở cột ${key} không được âm.`,
        });
        return 0;
      }
      return safe;
    };

    const resolveFormulaVnd = (
      key: CanonicalPayrollV2ColumnKey,
      computedValue: number,
      standardPattern: RegExp,
      allowNegative: boolean,
    ): number => {
      const cell = getCell(excelRow, key);
      if (!cell) return computedValue;
      const extracted = extractNumericCell(cell);
      if (extracted.kind === "empty") return computedValue;
      if (extracted.kind === "invalid") {
        errors.push({
          excel_row_number: r,
          row_index: rowIndex,
          column_key: key,
          code: "INVALID_NUMBER",
          message: `Dòng ${r}: Giá trị ở cột ${key} không hợp lệ.`,
        });
        return computedValue;
      }
      if (extracted.kind === "literal") {
        const safe = toSafeVnd(extracted.value);
        if (safe === "INVALID") {
          errors.push({
            excel_row_number: r,
            row_index: rowIndex,
            column_key: key,
            code: "INVALID_NUMBER",
            message: `Dòng ${r}: Giá trị ở cột ${key} vượt giới hạn an toàn.`,
          });
          return computedValue;
        }
        if (!allowNegative && safe < 0) {
          errors.push({
            excel_row_number: r,
            row_index: rowIndex,
            column_key: key,
            code: "NEGATIVE_NOT_ALLOWED",
            message: `Dòng ${r}: Giá trị ở cột ${key} không được âm.`,
          });
          return computedValue;
        }
        return safe;
      }
      // Formula cell: always recalculate cleanly in TS for standard template formulas
      // (ExcelJS / programmatic edits often leave stale or missing cached `.result`).
      if (isStandardTemplateFormula(extracted.formula, standardPattern)) {
        return computedValue;
      }
      if (extracted.cachedResult !== null) {
        const safe = toSafeVnd(extracted.cachedResult);
        if (safe !== "INVALID") return safe;
      }
      return computedValue;
    };

    const providerRaw = getCell(excelRow, "provider_type")
      ? readCellText(getCell(excelRow, "provider_type")!)
      : "";
    const providerParsed = normalizeProviderTypeInput(providerRaw);
    let providerType: CanonicalPayrollProviderType = "hrp";
    if (providerParsed === "INVALID") {
      errors.push({
        excel_row_number: r,
        row_index: rowIndex,
        column_key: "provider_type",
        code: "INVALID_PROVIDER_TYPE",
        message: `Dòng ${r}: Nguồn "${providerRaw}" không hợp lệ (chỉ chấp nhận Nội bộ hoặc Vendor).`,
      });
    } else {
      providerType = providerParsed;
    }

    const recruiterName = getCell(excelRow, "recruiter_name")
      ? readCellText(getCell(excelRow, "recruiter_name")!)
      : "";
    const vendorName = getCell(excelRow, "vendor_name")
      ? readCellText(getCell(excelRow, "vendor_name")!)
      : "";
    const joinDate = getCell(excelRow, "join_date")
      ? parseDateCellToIso(getCell(excelRow, "join_date")!)
      : null;
    const leaveDate = getCell(excelRow, "leave_date")
      ? parseDateCellToIso(getCell(excelRow, "leave_date")!)
      : null;
    const bankAccountNumber = getCell(excelRow, "bank_account_number")
      ? readCellText(getCell(excelRow, "bank_account_number")!).replace(/\s+/g, "")
      : "";
    const bankName = getCell(excelRow, "bank_name")
      ? readCellText(getCell(excelRow, "bank_name")!)
      : "";

    const bccTotalHours = readNonNegativeHours("bcc_total_hours");
    const carryoverPrevHours = readNonNegativeHours("carryover_prev_hours");
    const baseAndShiftVnd = readDirectVnd("base_and_shift_salary_vnd", false);
    const allowanceBonusVnd = readDirectVnd("allowance_bonus_vnd", false);

    const grossIncomeVnd = resolveFormulaVnd(
      "gross_income_vnd",
      baseAndShiftVnd + allowanceBonusVnd,
      /^(?:N\d+\+O\d+|SUM\(N\d+:O\d+\))$/,
      false,
    );

    const advanceDeductionVnd = readDirectVnd("advance_deduction_vnd", false);
    const w1 = readDirectVnd("weekly_paid_w1_vnd", false);
    const w2 = readDirectVnd("weekly_paid_w2_vnd", false);
    const w3 = readDirectVnd("weekly_paid_w3_vnd", false);
    const w4 = readDirectVnd("weekly_paid_w4_vnd", false);
    const w5 = readDirectVnd("weekly_paid_w5_vnd", false);

    const weeklyPaidTotalVnd = resolveFormulaVnd(
      "weekly_paid_total_vnd",
      w1 + w2 + w3 + w4 + w5,
      /^(?:SUM\(R\d+:V\d+\)|R\d+\+S\d+\+T\d+\+U\d+\+V\d+)$/,
      false,
    );

    const uniformGearVnd = readDirectVnd("uniform_gear_deduction_vnd", false);
    const latePenaltyVnd = readDirectVnd("late_penalty_deduction_vnd", false);
    const prevNegCarryVnd = readDirectVnd("prev_negative_carryover_vnd", false);

    const totalDeductionVnd = resolveFormulaVnd(
      "total_deduction_vnd",
      advanceDeductionVnd +
        weeklyPaidTotalVnd +
        uniformGearVnd +
        latePenaltyVnd +
        prevNegCarryVnd,
      /^(?:Q\d+\+W\d+\+X\d+\+Y\d+\+Z\d+|SUM\(Q\d+,W\d+,X\d+,Y\d+,Z\d+\))$/,
      false,
    );

    const payableBeforeRoundingVnd = resolveFormulaVnd(
      "payable_before_rounding_vnd",
      grossIncomeVnd - totalDeductionVnd,
      /^P\d+-AA\d+$/,
      true,
    );

    const netPayVnd = resolveFormulaVnd(
      "net_pay_vnd",
      roundDownThousandPositive(payableBeforeRoundingVnd),
      /^IF\(AB\d+>0,ROUNDDOWN\(AB\d+,-3\),AB\d+\)$/,
      true,
    );

    // Resolve net_disposition (honor explicit PM_RECOVERY on negative rows; flag unknown strings)
    const dispCell = getCell(excelRow, "net_disposition");
    const dispCellRawVal = dispCell?.value;
    const isDispFormula =
      typeof dispCellRawVal === "object" &&
      dispCellRawVal !== null &&
      ("formula" in (dispCellRawVal as unknown as Record<string, unknown>) ||
        "sharedFormula" in (dispCellRawVal as unknown as Record<string, unknown>));
    const dispText = dispCell ? readCellText(dispCell) : "";
    let explicitDisp: CanonicalPayrollNetDisposition | null = null;
    if (!isDispFormula && dispText) {
      explicitDisp = parseNetDispositionToken(dispText);
      if (explicitDisp === null) {
        errors.push({
          excel_row_number: r,
          row_index: rowIndex,
          column_key: "net_disposition",
          code: "INVALID_NET_DISPOSITION",
          message: `Dòng ${r}: Xử lý âm lương "${dispText}" không hợp lệ (dùng PAYABLE, ZERO_SETTLED, NEGATIVE_CARRYOVER_NEXT hoặc PM_RECOVERY).`,
        });
      }
    }
    const netDisposition = deriveCanonicalNetDisposition(netPayVnd, explicitDisp);

    const warnText = getCell(excelRow, "overpaid_weekly_warning")
      ? readCellText(getCell(excelRow, "overpaid_weekly_warning")!)
      : "";
    const overpaidWeeklyWarning =
      parseOverpaidFlag(warnText) ||
      (weeklyPaidTotalVnd > 0 && weeklyPaidTotalVnd > grossIncomeVnd);

    const noteRaw = getCell(excelRow, "note")
      ? readCellText(getCell(excelRow, "note")!).slice(0, 1000)
      : "";

    rows.push({
      row_index: rowIndex,
      excel_row_number: r,
      worker_code: workerCode,
      employee_code: employeeCode || null,
      worker_name: workerName,
      worker_name_norm: nameNorm,
      recruiter_name: recruiterName || null,
      provider_type: providerType,
      vendor_name: providerType === "vendor" && vendorName ? vendorName : null,
      join_date: joinDate,
      leave_date: leaveDate,
      bank_account_number: bankAccountNumber || null,
      bank_name: bankName || null,
      bcc_total_hours: bccTotalHours,
      carryover_prev_hours: carryoverPrevHours,
      base_and_shift_salary_vnd: baseAndShiftVnd,
      base_salary_vnd: baseAndShiftVnd,
      overtime_salary_vnd: 0,
      allowance_bonus_vnd: allowanceBonusVnd,
      gross_income_vnd: grossIncomeVnd,
      advance_deduction_vnd: advanceDeductionVnd,
      imported_advance_deduction_vnd: advanceDeductionVnd,
      weekly_paid_w1_vnd: w1,
      weekly_paid_w2_vnd: w2,
      weekly_paid_w3_vnd: w3,
      weekly_paid_w4_vnd: w4,
      weekly_paid_w5_vnd: w5,
      system_weekly_paid_total_vnd: weeklyPaidTotalVnd,
      uniform_gear_deduction_vnd: uniformGearVnd,
      late_penalty_deduction_vnd: latePenaltyVnd,
      prev_negative_carryover_vnd: prevNegCarryVnd,
      other_deduction_vnd: uniformGearVnd + latePenaltyVnd + prevNegCarryVnd,
      total_deduction_vnd: totalDeductionVnd,
      payable_before_rounding_vnd: payableBeforeRoundingVnd,
      net_pay_vnd: netPayVnd,
      net_disposition: netDisposition,
      overpaid_weekly_warning: overpaidWeeklyWarning,
      overpaid_weekly_warning_text: warnText || null,
      note_raw: noteRaw || null,
    });
  }

  if (rows.length === 0) {
    return {
      ok: false,
      schema_version: CANONICAL_PAYROLL_TEMPLATE_V2_SCHEMA_VERSION,
      sheet_name: sheet.name,
      header_row_number: headerRowNumber,
      total_data_rows: 0,
      rows: [],
      errors,
      fatal_error: "Không có dòng dữ liệu bảng lương nào trong tệp Excel.",
    };
  }

  return {
    ok: errors.length === 0,
    schema_version: CANONICAL_PAYROLL_TEMPLATE_V2_SCHEMA_VERSION,
    sheet_name: sheet.name,
    header_row_number: headerRowNumber,
    total_data_rows: rows.length,
    rows,
    errors,
  };
}
