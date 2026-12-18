import type ExcelJS from "exceljs";
import {
  resolveBrandingIdentity,
  type OrgBrandingIdentity,
} from "../appearance/contract.ts";
import { neutralizeSpreadsheetCell } from "../export/spreadsheet-security.ts";
import type {
  ClassifiedVendorFinanceContractType,
  FinanceAccountingPeriod,
  NormalVendorFinanceEntryType,
  VendorFinanceActorContextOptionsResponse,
  VendorFinanceBatchEntryInputItem,
  VendorFinancePartnerKind,
} from "./vendor-finance-contract.ts";

export const VENDOR_FINANCE_BULK_TEMPLATE_CONTENT_TYPE =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

export const VENDOR_FINANCE_BULK_TEMPLATE_SHEET_NAME = "Nhap_Cong_No";
export const VENDOR_FINANCE_BULK_REFERENCE_SHEET_NAME = "Danh_Muc_Tham_Chieu";
export const MAX_BULK_IMPORT_XLSX_BYTES = 5 * 1024 * 1024;
export const MAX_BULK_IMPORT_ROWS = 500;
export const MAX_BULK_IMPORT_SCAN_COLUMNS = 64;
const MAX_BULK_IMPORT_SCANNED_ROWS = 2_000;

export type BulkImportDateOrder = "DMY" | "MDY";

export type VendorFinanceBulkTemplateInput = {
  authorization_date?: string;
  projects?: ReadonlyArray<{
    project_id: string;
    display_name: string;
    active: boolean;
  }>;
  vendors?: ReadonlyArray<{
    vendor_id: string;
    display_name: string;
    active: boolean;
  }>;
  collaborators?: ReadonlyArray<{
    collaborator_id: string;
    display_name: string;
    active: boolean;
  }>;
  periods?: ReadonlyArray<
    Pick<
      FinanceAccountingPeriod,
      "period_id" | "period_code" | "label" | "start_date" | "end_date" | "status"
    >
  >;
  default_project_name?: string;
};

export type ParsedBulkImportRow = {
  row_index: number;
  excel_row_number: number;
  partner_kind_raw: string | null;
  partner_kind: VendorFinancePartnerKind;
  partner_raw: string;
  project_raw: string | null;
  period_raw: string | null;
  contract_type_raw: string;
  contract_type: ClassifiedVendorFinanceContractType | null;
  entry_type_raw: string;
  entry_type: NormalVendorFinanceEntryType | null;
  amount_raw: string;
  amount_minor: string | null;
  effective_date_raw: string;
  effective_date: string | null;
  effective_date_source: "excel_serial" | "iso" | "text" | null;
  effective_date_ambiguous: boolean;
  due_date_raw: string | null;
  due_date: string | null;
  reference_document_no: string | null;
  reason: string | null;
  tax_rate_raw?: string | null;
  tax_rate_bps?: number | null;
  tax_amount_raw?: string | null;
  tax_amount_minor?: string | null;
  parse_errors: readonly string[];
};

export type ParsedBulkImportWorkbook = {
  sheet_name: string;
  header_row_number: number;
  sheet_default_project_raw: string | null;
  sheet_default_period_raw: string | null;
  rows: readonly ParsedBulkImportRow[];
  detected_excel_total_minor: string | null;
  detected_excel_total_row_number: number | null;
  parsed_positive_total_minor: string;
  parsed_negative_total_minor: string;
  parsed_net_delta_minor: string;
  excel_total_matches_sum: boolean | null;
  warnings: readonly string[];
};

export type ResolvedBulkImportRow = ParsedBulkImportRow & {
  resolved_partner_kind: VendorFinancePartnerKind;
  resolved_partner_id: string | null;
  resolved_partner_display_name: string | null;
  partner_match_status: "matched" | "unmatched" | "ambiguous";
  resolved_project_id: string | null;
  resolved_project_display_name: string | null;
  project_match_status: "matched" | "unmatched" | "ambiguous" | "missing";
  resolved_period_id: string | null;
  resolved_period_code: string | null;
  resolved_period_label: string | null;
  period_match_status: "matched" | "unmatched" | "ambiguous" | "closed" | "missing";
  ready_for_server_preview: boolean;
  local_errors: readonly string[];
  api_item: VendorFinanceBatchEntryInputItem | null;
};

export type BulkImportRowOverride = {
  partner_kind?: VendorFinancePartnerKind;
  partner_id?: string | null;
  project_id?: string | null;
  period_id?: string | null;
  contract_type?: ClassifiedVendorFinanceContractType;
  entry_type?: NormalVendorFinanceEntryType;
  effective_date?: string;
};

const CONTRACT_TYPE_VI_LABELS: Record<ClassifiedVendorFinanceContractType, string> = {
  SEASONAL: "Thời vụ",
  OFFICIAL: "Chính thức",
};

const ENTRY_TYPE_VI_LABELS: Partial<Record<NormalVendorFinanceEntryType, string>> = {
  DEBT_RECORDED: "Ghi nhận phát sinh công nợ",
  PAYROLL_RECORDED: "Ghi nhận bảng lương",
  PAYMENT_RECORDED: "Thanh toán công nợ",
  ADJUSTMENT_INCREASE: "Điều chỉnh tăng",
  ADJUSTMENT_DECREASE: "Điều chỉnh giảm",
};

async function loadExcelJs(): Promise<typeof import("exceljs")> {
  const imported = await import("exceljs");
  return (imported as { default?: typeof import("exceljs") }).default ?? imported;
}

export function normalizeVietnameseMatchKey(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .toLowerCase()
    .replace(/[^a-z0-9._:/-]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function escapeExcelFormulaCell(value: string): string {
  return neutralizeSpreadsheetCell(value);
}

function stripLeadingApostropheEscape(value: string): string {
  return value.startsWith("'") ? value.slice(1) : value;
}

function formatIsoDateUtc(date: Date): string | null {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
    return null;
  }
  const year = date.getUTCFullYear();
  if (year < 1970 || year > 2999) {
    return null;
  }
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function buildValidatedIsoDate(year: number, month: number, day: number): string | null {
  if (year < 1970 || year > 2999 || month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }
  const d = new Date(Date.UTC(year, month - 1, day));
  if (
    d.getUTCFullYear() !== year ||
    d.getUTCMonth() !== month - 1 ||
    d.getUTCDate() !== day
  ) {
    return null;
  }
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function parseExcelCellRawText(cell: ExcelJS.Cell): {
  rawText: string;
  formula: string | null;
  result: unknown;
  value: unknown;
} {
  const val = cell.value;
  if (val === null || val === undefined) {
    return { rawText: "", formula: null, result: null, value: null };
  }
  if (val instanceof Date) {
    return {
      rawText: formatIsoDateUtc(val) ?? "",
      formula: null,
      result: null,
      value: val,
    };
  }
  if (typeof val === "object") {
    const record = val as unknown as Record<string, unknown>;
    if ("formula" in record && typeof record.formula === "string") {
      const res = "result" in record ? record.result : null;
      const resText =
        typeof res === "number" || typeof res === "string" ? String(res).trim() : "";
      return {
        rawText: resText,
        formula: record.formula.trim(),
        result: res,
        value: val,
      };
    }
    if ("richText" in record && Array.isArray(record.richText)) {
      const joined = record.richText
        .map((part) =>
          part && typeof part === "object" && "text" in part
            ? String((part as { text?: unknown }).text ?? "")
            : "",
        )
        .join("");
      return {
        rawText: joined.trim(),
        formula: null,
        result: null,
        value: joined,
      };
    }
    if ("text" in record && typeof record.text === "string") {
      return {
        rawText: record.text.trim(),
        formula: null,
        result: null,
        value: record.text,
      };
    }
  }
  return {
    rawText: stripLeadingApostropheEscape(String(val).trim()),
    formula: null,
    result: null,
    value: val,
  };
}

function parseOptionalNonNegativeVndInteger(
  cell: ExcelJS.Cell,
):
  | { ok: true; canonical: string | null; rawDisplay: string | null }
  | { ok: false; reason: string; rawDisplay: string } {
  const info = parseExcelCellRawText(cell);
  if (info.formula !== null) {
    return {
      ok: false,
      reason: "Không hỗ trợ công thức Excel trong cột Tiền thuế.",
      rawDisplay: `=${info.formula}`,
    };
  }
  if (!info.rawText) {
    return { ok: true, canonical: null, rawDisplay: null };
  }
  if (typeof info.value === "number") {
    if (!Number.isSafeInteger(info.value) || info.value < 0) {
      return {
        ok: false,
        reason: "Tiền thuế phải là số nguyên VND >= 0.",
        rawDisplay: info.rawText,
      };
    }
    return {
      ok: true,
      canonical: BigInt(info.value).toString(),
      rawDisplay: info.rawText,
    };
  }
  const compact = info.rawText
    .replace(/[\s₫đĐ]|vnd/gi, "")
    .replace(/[.,](?=\d{3}(?:[.,]|$))/g, "");
  if (!/^\d{1,18}$/.test(compact)) {
    return {
      ok: false,
      reason: "Tiền thuế phải là số nguyên VND >= 0.",
      rawDisplay: info.rawText,
    };
  }
  return {
    ok: true,
    canonical: BigInt(compact).toString(),
    rawDisplay: info.rawText,
  };
}

function parseOptionalTaxRateBpsCell(
  cell: ExcelJS.Cell,
):
  | { ok: true; bps: number | null; rawDisplay: string | null }
  | { ok: false; reason: string; rawDisplay: string } {
  const info = parseExcelCellRawText(cell);
  if (info.formula !== null) {
    return {
      ok: false,
      reason: "Không hỗ trợ công thức Excel trong cột % Thuế.",
      rawDisplay: `=${info.formula}`,
    };
  }
  if (!info.rawText) {
    return { ok: true, bps: null, rawDisplay: null };
  }

  // Excel percentage-formatted numeric cell (e.g. 8% stored as 0.08 with '%' numFmt)
  const isPercentFmt = typeof cell.numFmt === "string" && cell.numFmt.includes("%");
  if (typeof info.value === "number" && isPercentFmt && Number.isFinite(info.value)) {
    if (info.value < 0 || info.value > 1) {
      return {
        ok: false,
        reason: "% Thuế phải nằm trong khoảng 0% - 100% (tối đa 2 chữ số thập phân).",
        rawDisplay: info.rawText,
      };
    }
    const decimalText = info.value.toFixed(6);
    const decMatch = /^(-?\d+)\.(\d{6})$/.exec(decimalText);
    if (!decMatch) {
      return {
        ok: false,
        reason: "% Thuế phải nằm trong khoảng 0% - 100% (tối đa 2 chữ số thập phân).",
        rawDisplay: info.rawText,
      };
    }
    const scaledMicro = BigInt(decMatch[1]) * BigInt(1_000_000) + BigInt(decMatch[2]);
    if (
      scaledMicro < BigInt(0) ||
      scaledMicro > BigInt(1_000_000) ||
      scaledMicro % BigInt(100) !== BigInt(0)
    ) {
      return {
        ok: false,
        reason: "% Thuế phải nằm trong khoảng 0% - 100% (tối đa 2 chữ số thập phân).",
        rawDisplay: info.rawText,
      };
    }
    return {
      ok: true,
      bps: Number(scaledMicro / BigInt(100)),
      rawDisplay: info.rawText,
    };
  }

  const normalized = info.rawText.replace(/\s+/g, "").replace(/%$/, "").replace(",", ".");
  const match = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(normalized);
  if (!match) {
    return {
      ok: false,
      reason: "% Thuế phải nằm trong khoảng 0% - 100% (tối đa 2 chữ số thập phân).",
      rawDisplay: info.rawText,
    };
  }
  const whole = Number(match[1]);
  const fracText = (match[2] ?? "").padEnd(2, "0");
  const frac = fracText ? Number(fracText) : 0;
  const bps = whole * 100 + frac;
  if (bps < 0 || bps > 10_000) {
    return {
      ok: false,
      reason: "% Thuế phải nằm trong khoảng 0% - 100%.",
      rawDisplay: info.rawText,
    };
  }
  return { ok: true, bps, rawDisplay: info.rawText };
}

function parsePositiveVndInteger(
  cell: ExcelJS.Cell,
): { ok: true; canonical: string; rawDisplay: string } | { ok: false; reason: string; rawDisplay: string } {
  const info = parseExcelCellRawText(cell);
  if (info.formula !== null) {
    return {
      ok: false,
      reason: "Không hỗ trợ công thức Excel trong dòng dữ liệu.",
      rawDisplay: `=${info.formula}`,
    };
  }
  if (info.value === null || info.value === undefined || info.rawText === "") {
    return { ok: false, reason: "Thiếu số tiền nguyên dương.", rawDisplay: "" };
  }
  if (typeof info.value === "number") {
    if (!Number.isFinite(info.value) || !Number.isInteger(info.value)) {
      return {
        ok: false,
        reason: "Số tiền phải là số nguyên VND (không chứa phần thập phân).",
        rawDisplay: String(info.value),
      };
    }
    if (info.value <= 0) {
      return {
        ok: false,
        reason: "Số tiền phải là số nguyên dương (> 0 VND).",
        rawDisplay: String(info.value),
      };
    }
    return {
      ok: true,
      canonical: BigInt(info.value).toString(),
      rawDisplay: String(info.value),
    };
  }

  const trimmed = info.rawText.trim();
  const normalizedGrouped =
    /^\d{1,3}(?:,\d{3})+$/.test(trimmed) || /^\d{1,3}(?:\.\d{3})+$/.test(trimmed)
      ? trimmed.replace(/[.,]/g, "")
      : /^\d[\d\s]*$/.test(trimmed)
        ? trimmed.replace(/\s+/g, "")
        : trimmed;

  if (!/^[1-9][0-9]{0,18}$/.test(normalizedGrouped)) {
    return {
      ok: false,
      reason: "Số tiền không hợp lệ (chỉ chấp nhận số nguyên dương VND).",
      rawDisplay: trimmed,
    };
  }

  return {
    ok: true,
    canonical: normalizedGrouped,
    rawDisplay: trimmed,
  };
}

function parseExcelDateCell(
  cell: ExcelJS.Cell,
  dateOrder: BulkImportDateOrder,
): {
  isoDate: string | null;
  rawDisplay: string;
  source: "excel_serial" | "iso" | "text" | null;
  ambiguous: boolean;
  error: string | null;
} {
  const info = parseExcelCellRawText(cell);
  if (info.formula !== null) {
    return {
      isoDate: null,
      rawDisplay: `=${info.formula}`,
      source: null,
      ambiguous: false,
      error: "Không hỗ trợ công thức Excel tại cột ngày.",
    };
  }
  if (info.value === null || info.value === undefined || info.rawText === "") {
    return {
      isoDate: null,
      rawDisplay: "",
      source: null,
      ambiguous: false,
      error: "Thiếu ngày thực hiện giao dịch.",
    };
  }
  if (info.value instanceof Date) {
    const iso = formatIsoDateUtc(info.value);
    if (!iso) {
      return {
        isoDate: null,
        rawDisplay: info.rawText,
        source: "excel_serial",
        ambiguous: false,
        error: "Ngày Excel không hợp lệ.",
      };
    }
    return {
      isoDate: iso,
      rawDisplay: iso,
      source: "excel_serial",
      ambiguous: false,
      error: null,
    };
  }

  const text = info.rawText.trim();
  const isoMatch = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(text);
  if (isoMatch) {
    const iso = buildValidatedIsoDate(
      Number(isoMatch[1]),
      Number(isoMatch[2]),
      Number(isoMatch[3]),
    );
    return iso
      ? { isoDate: iso, rawDisplay: text, source: "iso", ambiguous: false, error: null }
      : { isoDate: null, rawDisplay: text, source: "iso", ambiguous: false, error: "Ngày YYYY-MM-DD không hợp lệ." };
  }

  const slashMatch = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(text);
  if (slashMatch) {
    const first = Number(slashMatch[1]);
    const second = Number(slashMatch[2]);
    const year = Number(slashMatch[3]);
    let day: number;
    let month: number;
    let ambiguous = false;

    if (first > 12 && second <= 12) {
      day = first;
      month = second;
    } else if (second > 12 && first <= 12) {
      month = first;
      day = second;
    } else if (first === second) {
      day = first;
      month = second;
    } else {
      ambiguous = true;
      if (dateOrder === "MDY") {
        month = first;
        day = second;
      } else {
        day = first;
        month = second;
      }
    }

    const iso = buildValidatedIsoDate(year, month, day);
    return iso
      ? { isoDate: iso, rawDisplay: text, source: "text", ambiguous, error: null }
      : {
          isoDate: null,
          rawDisplay: text,
          source: "text",
          ambiguous: false,
          error: "Ngày thực hiện giao dịch không hợp lệ.",
        };
  }

  return {
    isoDate: null,
    rawDisplay: text,
    source: "text",
    ambiguous: false,
    error: "Định dạng ngày phải là ô Ngày Excel, DD/MM/YYYY hoặc YYYY-MM-DD.",
  };
}

export function normalizeBulkContractType(
  raw: string,
): ClassifiedVendorFinanceContractType | null {
  const key = normalizeVietnameseMatchKey(raw);
  if (!key) return null;
  if (key === "seasonal" || key.includes("thoi vu")) {
    return "SEASONAL";
  }
  if (
    key === "official" ||
    key.includes("chinh thuc") ||
    key.includes("dai han") ||
    key.includes("co dinh")
  ) {
    return "OFFICIAL";
  }
  return null;
}

export function normalizeBulkEntryType(
  raw: string,
): { entry_type: NormalVendorFinanceEntryType | null; error?: string } {
  const key = normalizeVietnameseMatchKey(raw);
  if (!key) return { entry_type: null, error: "Thiếu loại bút toán." };

  if (key === "advance_recorded" || key.includes("tam ung")) {
    return {
      entry_type: null,
      error: "Không hỗ trợ nhập hàng loạt 'Tạm ứng' (vui lòng dùng chức năng Tạm ứng dùng chung).",
    };
  }

  if (
    key === "debt_recorded" ||
    key.includes("phat sinh cong no") ||
    key.includes("ghi nhan no") ||
    key === "cong no"
  ) {
    return { entry_type: "DEBT_RECORDED" };
  }
  if (key === "payroll_recorded" || key.includes("bang luong") || key.includes("ghi nhan luong")) {
    return { entry_type: "PAYROLL_RECORDED" };
  }
  if (key === "payment_recorded" || key.includes("thanh toan") || key.includes("chi tra")) {
    return { entry_type: "PAYMENT_RECORDED" };
  }
  if (key === "adjustment_increase" || key.includes("dieu chinh tang")) {
    return { entry_type: "ADJUSTMENT_INCREASE" };
  }
  if (key === "adjustment_decrease" || key.includes("dieu chinh giam")) {
    return { entry_type: "ADJUSTMENT_DECREASE" };
  }

  return {
    entry_type: null,
    error: `Loại bút toán không hợp lệ: "${raw}".`,
  };
}

export function normalizeBulkPartnerKind(raw: string | null): VendorFinancePartnerKind {
  if (!raw) return "VENDOR";
  const key = normalizeVietnameseMatchKey(raw);
  if (key === "collaborator" || key === "ctv" || key.includes("cong tac vien")) {
    return "COLLABORATOR";
  }
  return "VENDOR";
}

type ColumnMap = {
  partnerCol: number;
  partnerKindCol: number | null;
  projectCol: number | null;
  periodCol: number | null;
  contractTypeCol: number;
  entryTypeCol: number;
  amountCol: number;
  effectiveDateCol: number;
  dueDateCol: number | null;
  refDocCol: number | null;
  taxRateCol: number | null;
  taxAmountCol: number | null;
  reasonCol: number;
};

type HeaderFieldKey = keyof ColumnMap;

function classifyHeaderCell(rawHeader: string): HeaderFieldKey | null {
  const key = normalizeVietnameseMatchKey(rawHeader);
  if (!key) return null;

  if (key === "loai doi tac" || key === "partner_kind" || key === "doi tuong loai") {
    return "partnerKindCol";
  }
  if (key === "du an" || key === "project" || key === "project_id" || key.startsWith("du an ")) {
    return "projectCol";
  }
  if (
    key === "period" ||
    key === "period_id" ||
    key === "period_code" ||
    key === "ky" ||
    key === "ky cong no" ||
    key === "ma ky" ||
    key === "ma ky cong no" ||
    key.startsWith("ky cong no ")
  ) {
    return "periodCol";
  }
  if (
    key === "vd" ||
    key === "vendor" ||
    key === "nha cung cap" ||
    key === "doi tac" ||
    key === "nha cung cap / ctv" ||
    key === "partner" ||
    key === "partner_id" ||
    key === "vendor_id"
  ) {
    return "partnerCol";
  }
  if (
    key === "contract_type" ||
    key.includes("loai hop dong") ||
    key.includes("so rieng")
  ) {
    return "contractTypeCol";
  }
  if (
    key === "entry_type" ||
    key.includes("loai but toan") ||
    key.includes("loai giao dich")
  ) {
    return "entryTypeCol";
  }
  if (
    key === "tax_rate_bps" ||
    key === "tax_rate" ||
    key === "thue suat" ||
    key.startsWith("thue suat ") ||
    key === "muc thue" ||
    (rawHeader.includes("%") && key.includes("thue"))
  ) {
    return "taxRateCol";
  }
  if (
    key === "tax_amount_minor" ||
    key === "tax_amount" ||
    key === "tien thue" ||
    key.startsWith("tien thue ") ||
    key.includes("so tien thue")
  ) {
    return "taxAmountCol";
  }
  if (
    key === "amount_minor" ||
    key === "amount" ||
    key.includes("so tien")
  ) {
    return "amountCol";
  }
  if (
    key === "effective_date" ||
    key.includes("ngay thuc hien giao dich") ||
    key === "ngay giao dich" ||
    key.includes("ngay hach toan") ||
    key === "ngay chung tu"
  ) {
    return "effectiveDateCol";
  }
  if (key === "due_date" || key.includes("han thanh toan")) {
    return "dueDateCol";
  }
  if (
    key === "reference_document_no" ||
    key.includes("chung tu tham chieu") ||
    key.includes("so tham chieu")
  ) {
    return "refDocCol";
  }
  if (
    key === "reason" ||
    key.includes("ly do") ||
    key.includes("dien giai")
  ) {
    return "reasonCol";
  }
  return null;
}

function detectHeaderRow(sheet: ExcelJS.Worksheet): {
  headerRowNumber: number;
  columns: ColumnMap;
} | null {
  const maxScanRow = Math.min(sheet.rowCount || 20, 20);
  for (let r = 1; r <= maxScanRow; r += 1) {
    const row = sheet.getRow(r);
    const maxCol = Math.min(Math.max(row.cellCount, 20), MAX_BULK_IMPORT_SCAN_COLUMNS);
    const detected: Partial<ColumnMap> = {};
    let score = 0;

    for (let c = 1; c <= maxCol; c += 1) {
      const text = parseExcelCellRawText(row.getCell(c)).rawText;
      if (!text) continue;
      const field = classifyHeaderCell(text);
      if (field && detected[field] === undefined) {
        detected[field] = c;
        score += 1;
      }
    }

    if (
      score >= 6 &&
      detected.partnerCol !== undefined &&
      detected.contractTypeCol !== undefined &&
      detected.entryTypeCol !== undefined &&
      detected.amountCol !== undefined &&
      detected.effectiveDateCol !== undefined &&
      detected.reasonCol !== undefined
    ) {
      return {
        headerRowNumber: r,
        columns: {
          partnerCol: detected.partnerCol,
          partnerKindCol: detected.partnerKindCol ?? null,
          projectCol: detected.projectCol ?? null,
          periodCol: detected.periodCol ?? null,
          contractTypeCol: detected.contractTypeCol,
          entryTypeCol: detected.entryTypeCol,
          amountCol: detected.amountCol,
          effectiveDateCol: detected.effectiveDateCol,
          dueDateCol: detected.dueDateCol ?? null,
          refDocCol: detected.refDocCol ?? null,
          taxRateCol: detected.taxRateCol ?? null,
          taxAmountCol: detected.taxAmountCol ?? null,
          reasonCol: detected.reasonCol,
        },
      };
    }
  }
  return null;
}

function isBannerInstructionText(text: string): boolean {
  const key = normalizeVietnameseMatchKey(text);
  return (
    key.startsWith("mau nhap") ||
    key.startsWith("huong dan") ||
    key.startsWith("ghi chu") ||
    key.startsWith("bang ke") ||
    key.startsWith("danh sach") ||
    key === "du an mac dinh" ||
    key === "ky cong no mac dinh" ||
    key === "ky mac dinh"
  );
}

function detectSheetDefaultMetadata(
  sheet: ExcelJS.Worksheet,
  headerRowNumber: number,
  partnerCol: number,
): { defaultProjectRaw: string | null; defaultPeriodRaw: string | null } {
  let defaultProjectRaw: string | null = null;
  let defaultPeriodRaw: string | null = null;
  let hasExplicitProjectLabel = false;

  for (let r = 1; r < headerRowNumber; r += 1) {
    const row = sheet.getRow(r);
    const maxScanCol = Math.min(
      Math.max(partnerCol + 8, row.cellCount || 12),
      MAX_BULK_IMPORT_SCAN_COLUMNS,
    );
    for (let c = 1; c <= maxScanCol; c += 1) {
      const info = parseExcelCellRawText(row.getCell(c));
      if (!info.rawText || info.formula) continue;
      const key = normalizeVietnameseMatchKey(info.rawText).replace(/:+$/, "").trim();
      if (key === "du an mac dinh") {
        hasExplicitProjectLabel = true;
        const nextInfo = parseExcelCellRawText(row.getCell(c + 1));
        if (nextInfo.rawText && !nextInfo.formula && !isBannerInstructionText(nextInfo.rawText)) {
          defaultProjectRaw = nextInfo.rawText;
        }
      } else if (key === "ky cong no mac dinh" || key === "ky mac dinh") {
        const nextInfo = parseExcelCellRawText(row.getCell(c + 1));
        if (nextInfo.rawText && !nextInfo.formula && !isBannerInstructionText(nextInfo.rawText)) {
          defaultPeriodRaw = nextInfo.rawText;
        }
      }
    }
  }

  if (!hasExplicitProjectLabel) {
    for (let r = 1; r < headerRowNumber; r += 1) {
      const row = sheet.getRow(r);
      for (let c = partnerCol; c <= partnerCol + 4; c += 1) {
        const info = parseExcelCellRawText(row.getCell(c));
        if (!info.rawText || info.formula) continue;
        if (/^[0-9.,\s]+$/.test(info.rawText)) continue;
        if (isBannerInstructionText(info.rawText)) continue;
        defaultProjectRaw = info.rawText;
        break;
      }
      if (defaultProjectRaw) break;
    }
  }

  return { defaultProjectRaw, defaultPeriodRaw };
}

function isTotalLabelText(text: string): boolean {
  if (!text) return true;
  const key = normalizeVietnameseMatchKey(text);
  return key === "tong" || key === "tong cong" || key === "total" || key === "sum";
}

function pickTargetWorksheet(workbook: ExcelJS.Workbook): ExcelJS.Worksheet | null {
  const named = workbook.getWorksheet(VENDOR_FINANCE_BULK_TEMPLATE_SHEET_NAME);
  if (named) return named;
  for (const sheet of workbook.worksheets) {
    if (
      sheet.name === VENDOR_FINANCE_BULK_REFERENCE_SHEET_NAME ||
      sheet.name.startsWith("_")
    ) {
      continue;
    }
    return sheet;
  }
  return workbook.worksheets[0] ?? null;
}

export async function buildVendorFinanceBulkTemplateXlsx(
  input: VendorFinanceBulkTemplateInput = {},
  branding: Partial<OrgBrandingIdentity> | null = null,
): Promise<Uint8Array> {
  const { shortName } = resolveBrandingIdentity(branding);
  const excel = await loadExcelJs();
  const workbook = new excel.Workbook();
  workbook.creator = `${shortName} BI Vendor Finance`;
  workbook.created = new Date();

  const sheet = workbook.addWorksheet(VENDOR_FINANCE_BULK_TEMPLATE_SHEET_NAME, {
    views: [{ state: "frozen", ySplit: 4 }],
  });

  sheet.mergeCells("C1:M1");
  const banner = sheet.getCell("C1");
  banner.value =
    "Mẫu nhập công nợ hàng loạt (tối đa 500 dòng/lô). Giữ nguyên hàng tiêu đề dòng 4; chọn Kỳ công nợ (bắt buộc) ở ô F2 hoặc cột Kỳ công nợ (M); điền Dự án mặc định tại ô C2 hoặc cột Dự án (I).";
  banner.font = { bold: true, size: 10, color: { argb: "FF1E293B" } };
  banner.fill = {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb: "FFEFF6FF" },
  };

  sheet.getCell("B2").value = "Dự án mặc định:";
  sheet.getCell("B2").font = { bold: true, size: 10 };
  const defaultProjectCell = sheet.getCell("C2");
  defaultProjectCell.value = input.default_project_name
    ? escapeExcelFormulaCell(input.default_project_name)
    : "";
  defaultProjectCell.font = { bold: true, size: 11, color: { argb: "FF0F172A" } };
  defaultProjectCell.fill = {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb: "FFFEF3C7" },
  };

  sheet.getCell("E2").value = "Kỳ công nợ mặc định:";
  sheet.getCell("E2").font = { bold: true, size: 10 };
  const defaultPeriodCell = sheet.getCell("F2");
  defaultPeriodCell.value = "";
  defaultPeriodCell.font = { bold: true, size: 11, color: { argb: "FF0F172A" } };
  defaultPeriodCell.fill = {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb: "FFFEF3C7" },
  };

  const headers = [
    "VD",
    "Loại hợp đồng (sổ riêng)",
    "Loại bút toán",
    "Số tiền nguyên dương",
    "Ngày thực hiện giao dịch",
    "Lý do/ Diễn giải chứng từ",
    "Dự án",
    "Loại đối tác",
    "Hạn thanh toán",
    "Số chứng từ tham chiếu",
    "Kỳ công nợ",
    "% Thuế",
    "Tiền thuế",
  ];

  const headerRow = sheet.getRow(4);
  headers.forEach((label, offset) => {
    const cell = headerRow.getCell(3 + offset);
    cell.value = label;
    cell.font = { bold: true, color: { argb: "FFFFFFFF" } };
    cell.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: "FF0F172A" },
    };
    cell.alignment = { vertical: "middle", horizontal: "left", wrapText: true };
  });
  headerRow.height = 28;

  const widths: Record<number, number> = {
    1: 4,
    2: 18,
    3: 28,
    4: 24,
    5: 30,
    6: 22,
    7: 16,
    8: 44,
    9: 28,
    10: 16,
    11: 16,
    12: 24,
    13: 22,
    14: 14,
    15: 20,
  };
  Object.entries(widths).forEach(([colIdx, width]) => {
    sheet.getColumn(Number(colIdx)).width = width;
  });

  // Add reference sheet first so Excel dropdowns can guide users cleanly.
  const refSheet = workbook.addWorksheet(VENDOR_FINANCE_BULK_REFERENCE_SHEET_NAME);
  refSheet.getRow(1).values = [
    "Loại hợp đồng",
    "Loại bút toán",
    "Loại đối tác",
    "Dự án (Mã)",
    "Dự án (Tên)",
    "Trạng thái DA",
    "Vendor (Mã)",
    "Vendor (Tên)",
    "CTV (Mã)",
    "CTV (Tên)",
    "Kỳ công nợ (Mã)",
    "Kỳ công nợ (Tên)",
    "Từ ngày",
    "Đến ngày",
  ];
  refSheet.getRow(1).font = { bold: true };

  const contractLabels = Object.values(CONTRACT_TYPE_VI_LABELS);
  const entryLabels = Object.values(ENTRY_TYPE_VI_LABELS).filter(
    (label): label is string => Boolean(label),
  );
  const partnerKinds = ["Vendor", "CTV"];
  const projects = input.projects ?? [];
  const vendors = input.vendors ?? [];
  const collaborators = input.collaborators ?? [];
  const openPeriods = (input.periods ?? []).filter((p) => p.status === "OPEN");
  const maxRefRows = Math.max(
    contractLabels.length,
    entryLabels.length,
    partnerKinds.length,
    projects.length,
    vendors.length,
    collaborators.length,
    openPeriods.length,
    1,
  );

  for (let i = 0; i < maxRefRows; i += 1) {
    const r = refSheet.getRow(2 + i);
    r.getCell(1).value = contractLabels[i] ?? null;
    r.getCell(2).value = entryLabels[i] ?? null;
    r.getCell(3).value = partnerKinds[i] ?? null;
    if (projects[i]) {
      r.getCell(4).value = escapeExcelFormulaCell(projects[i].project_id);
      r.getCell(5).value = escapeExcelFormulaCell(projects[i].display_name);
      r.getCell(6).value = projects[i].active ? "Đang hoạt động" : "Ngừng hoạt động";
    }
    if (vendors[i]) {
      r.getCell(7).value = escapeExcelFormulaCell(vendors[i].vendor_id);
      r.getCell(8).value = escapeExcelFormulaCell(vendors[i].display_name);
    }
    if (collaborators[i]) {
      r.getCell(9).value = escapeExcelFormulaCell(collaborators[i].collaborator_id);
      r.getCell(10).value = escapeExcelFormulaCell(collaborators[i].display_name);
    }
    if (openPeriods[i]) {
      r.getCell(11).value = escapeExcelFormulaCell(openPeriods[i].period_code);
      r.getCell(12).value = escapeExcelFormulaCell(openPeriods[i].label);
      r.getCell(13).value = openPeriods[i].start_date;
      r.getCell(14).value = openPeriods[i].end_date;
    }
  }
  [20, 32, 16, 20, 34, 16, 20, 32, 20, 32, 18, 22, 14, 14].forEach((w, idx) => {
    refSheet.getColumn(idx + 1).width = w;
  });

  // Formatting & dropdown validation for rows 5..504
  for (let rowNum = 5; rowNum <= 504; rowNum += 1) {
    const row = sheet.getRow(rowNum);
    row.getCell(4).dataValidation = {
      type: "list",
      allowBlank: true,
      formulae: [`="${contractLabels.join(",")}"`],
    };
    row.getCell(5).dataValidation = {
      type: "list",
      allowBlank: true,
      formulae: [`="${entryLabels.join(",")}"`],
    };
    row.getCell(6).numFmt = "#,##0";
    row.getCell(7).numFmt = "dd/mm/yyyy";
    row.getCell(10).dataValidation = {
      type: "list",
      allowBlank: true,
      formulae: [`="${partnerKinds.join(",")}"`],
    };
    row.getCell(11).numFmt = "dd/mm/yyyy";
  }

  const buffer = await workbook.xlsx.writeBuffer({ useSharedStrings: true });
  return buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
}

export async function parseVendorFinanceBulkWorkbook(
  input: Uint8Array | ArrayBuffer,
  options: { defaultDateOrder?: BulkImportDateOrder } = {},
): Promise<ParsedBulkImportWorkbook> {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_BULK_IMPORT_XLSX_BYTES) {
    throw new Error("Tệp Excel trống hoặc vượt quá giới hạn 5 MB.");
  }

  const excel = await loadExcelJs();
  const workbook = new excel.Workbook();
  const arrayBufferSlice = bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  );
  await workbook.xlsx.load(
    arrayBufferSlice as unknown as Parameters<typeof workbook.xlsx.load>[0],
  );

  const sheet = pickTargetWorksheet(workbook);
  if (!sheet) {
    throw new Error("Không tìm thấy sheet dữ liệu trong tệp Excel.");
  }

  const headerInfo = detectHeaderRow(sheet);
  if (!headerInfo) {
    throw new Error(
      "Không tìm thấy hàng tiêu đề hợp lệ (cần tối thiểu: VD/Đối tác, Loại hợp đồng, Loại bút toán, Số tiền, Ngày thực hiện giao dịch, Lý do).",
    );
  }

  const { headerRowNumber, columns } = headerInfo;
  const dateOrder: BulkImportDateOrder = options.defaultDateOrder ?? "DMY";
  const { defaultProjectRaw: sheetDefaultProjectRaw, defaultPeriodRaw: sheetDefaultPeriodRaw } =
    detectSheetDefaultMetadata(sheet, headerRowNumber, columns.partnerCol);

  const parsedRows: ParsedBulkImportRow[] = [];
  const warnings: string[] = [];
  let detectedExcelTotalMinor: string | null = null;
  let detectedExcelTotalRowNumber: number | null = null;
  let positiveTotal = BigInt(0);
  let negativeTotal = BigInt(0);
  let netDelta = BigInt(0);

  let scannedDataRows = 0;
  sheet.eachRow({ includeEmpty: false }, (row, r) => {
    if (r <= headerRowNumber) {
      return;
    }
    scannedDataRows += 1;
    if (scannedDataRows > MAX_BULK_IMPORT_SCANNED_ROWS) {
      throw new Error(
        `Tệp Excel vượt quá tối đa ${MAX_BULK_IMPORT_ROWS} dòng dữ liệu cho một lô import.`,
      );
    }

    const partnerInfo = parseExcelCellRawText(row.getCell(columns.partnerCol));
    const partnerKindInfo = columns.partnerKindCol
      ? parseExcelCellRawText(row.getCell(columns.partnerKindCol))
      : null;
    const projectInfo = columns.projectCol
      ? parseExcelCellRawText(row.getCell(columns.projectCol))
      : null;
    const periodInfo = columns.periodCol
      ? parseExcelCellRawText(row.getCell(columns.periodCol))
      : null;
    const contractInfo = parseExcelCellRawText(row.getCell(columns.contractTypeCol));
    const entryInfo = parseExcelCellRawText(row.getCell(columns.entryTypeCol));
    const amountCell = row.getCell(columns.amountCol);
    const amountCellInfo = parseExcelCellRawText(amountCell);
    const effCell = row.getCell(columns.effectiveDateCol);
    const effCellInfo = parseExcelCellRawText(effCell);
    const dueCell = columns.dueDateCol ? row.getCell(columns.dueDateCol) : null;
    const refDocInfo = columns.refDocCol
      ? parseExcelCellRawText(row.getCell(columns.refDocCol))
      : null;
    const taxRateCell = columns.taxRateCol ? row.getCell(columns.taxRateCol) : null;
    const taxAmountCell = columns.taxAmountCol ? row.getCell(columns.taxAmountCol) : null;
    const reasonInfo = parseExcelCellRawText(row.getCell(columns.reasonCol));

    // Check trailing =SUM(...) total row before checking empty row or rejecting formulas.
    if (
      amountCellInfo.formula &&
      /^sum\s*\(/i.test(amountCellInfo.formula) &&
      isTotalLabelText(partnerInfo.rawText) &&
      !contractInfo.rawText &&
      !entryInfo.rawText &&
      !effCellInfo.rawText &&
      !reasonInfo.rawText
    ) {
      if (
        typeof amountCellInfo.result === "number" &&
        Number.isSafeInteger(amountCellInfo.result) &&
        amountCellInfo.result >= 0
      ) {
        detectedExcelTotalMinor = BigInt(amountCellInfo.result).toString();
        detectedExcelTotalRowNumber = r;
      }
      return;
    }

    const rowIsBlank =
      !partnerInfo.rawText &&
      !contractInfo.rawText &&
      !entryInfo.rawText &&
      !amountCellInfo.rawText &&
      !amountCellInfo.formula &&
      !effCellInfo.rawText &&
      !reasonInfo.rawText &&
      !(projectInfo?.rawText ?? "") &&
      !(periodInfo?.rawText ?? "");

    if (rowIsBlank) {
      return;
    }

    if (parsedRows.length >= MAX_BULK_IMPORT_ROWS) {
      throw new Error(
        `Tệp Excel vượt quá tối đa ${MAX_BULK_IMPORT_ROWS} dòng dữ liệu cho một lô import.`,
      );
    }

    const errors: string[] = [];

    if (!partnerInfo.rawText) {
      errors.push("Thiếu tên hoặc mã đối tác (VD/CTV).");
    }

    const partnerKind = normalizeBulkPartnerKind(partnerKindInfo?.rawText ?? null);
    const contractType = normalizeBulkContractType(contractInfo.rawText);
    if (!contractType) {
      errors.push(
        contractInfo.rawText
          ? `Loại hợp đồng không hợp lệ: "${contractInfo.rawText}".`
          : "Thiếu loại hợp đồng (Thời vụ / Chính thức).",
      );
    }

    const entryResult = normalizeBulkEntryType(entryInfo.rawText);
    if (!entryResult.entry_type) {
      errors.push(entryResult.error ?? "Thiếu hoặc sai loại bút toán.");
    }

    const amountResult = parsePositiveVndInteger(amountCell);
    if (!amountResult.ok) {
      errors.push(amountResult.reason);
    }

    const effResult = parseExcelDateCell(effCell, dateOrder);
    if (effResult.error) {
      errors.push(effResult.error);
    }

    let dueDateIso: string | null = null;
    let dueDateRaw: string | null = null;
    if (dueCell) {
      const dueRawInfo = parseExcelCellRawText(dueCell);
      if (dueRawInfo.rawText || dueRawInfo.formula) {
        dueDateRaw = dueRawInfo.formula ? `=${dueRawInfo.formula}` : dueRawInfo.rawText;
        const parsedDue = parseExcelDateCell(dueCell, dateOrder);
        if (parsedDue.error || !parsedDue.isoDate) {
          errors.push(parsedDue.error ?? "Hạn thanh toán không hợp lệ.");
        } else if (
          entryResult.entry_type &&
          entryResult.entry_type !== "DEBT_RECORDED" &&
          entryResult.entry_type !== "PAYROLL_RECORDED" &&
          entryResult.entry_type !== "ADJUSTMENT_INCREASE"
        ) {
          errors.push("Chỉ cho phép Hạn thanh toán với bút toán phát sinh công nợ / tăng.");
        } else if (effResult.isoDate && parsedDue.isoDate < effResult.isoDate) {
          errors.push("Hạn thanh toán không được nhỏ hơn Ngày thực hiện giao dịch.");
        } else {
          dueDateIso = parsedDue.isoDate;
        }
      }
    }

    const reasonText = reasonInfo.rawText.trim();
    if (!reasonText) {
      errors.push("Thiếu Lý do / Diễn giải chứng từ.");
    } else if (reasonText.length > 500) {
      errors.push("Lý do vượt quá 500 ký tự.");
    }

    const refDocNo = refDocInfo?.rawText.trim() ? refDocInfo.rawText.trim() : null;
    if (refDocNo && refDocNo.length > 128) {
      errors.push("Số chứng từ tham chiếu vượt quá 128 ký tự.");
    }

    let taxRateBps: number | null = null;
    let taxRateRaw: string | null = null;
    if (taxRateCell) {
      const parsedTaxRate = parseOptionalTaxRateBpsCell(taxRateCell);
      if (!parsedTaxRate.ok) {
        errors.push(parsedTaxRate.reason);
        taxRateRaw = parsedTaxRate.rawDisplay;
      } else {
        taxRateBps = parsedTaxRate.bps;
        taxRateRaw = parsedTaxRate.rawDisplay;
      }
    }

    let taxAmountMinor: string | null = null;
    let taxAmountRaw: string | null = null;
    if (taxAmountCell) {
      const parsedTaxAmt = parseOptionalNonNegativeVndInteger(taxAmountCell);
      if (!parsedTaxAmt.ok) {
        errors.push(parsedTaxAmt.reason);
        taxAmountRaw = parsedTaxAmt.rawDisplay;
      } else {
        taxAmountMinor = parsedTaxAmt.canonical;
        taxAmountRaw = parsedTaxAmt.rawDisplay;
      }
    }

    if (
      (taxRateBps !== null && taxRateBps > 0) ||
      (taxAmountMinor !== null && BigInt(taxAmountMinor) > BigInt(0))
    ) {
      if (entryResult.entry_type === "PAYMENT_RECORDED" || entryResult.entry_type === "ADVANCE_RECORDED") {
        errors.push("Bút toán Thanh toán / Tạm ứng không áp dụng thuế phát sinh.");
      }
    }

    if (amountResult.ok && entryResult.entry_type) {
      const amtBig = BigInt(amountResult.canonical);
      if (
        entryResult.entry_type === "DEBT_RECORDED" ||
        entryResult.entry_type === "PAYROLL_RECORDED" ||
        entryResult.entry_type === "ADJUSTMENT_INCREASE"
      ) {
        positiveTotal += amtBig;
        netDelta += amtBig;
      } else {
        negativeTotal += amtBig;
        netDelta -= amtBig;
      }
    }

    parsedRows.push({
      row_index: parsedRows.length,
      excel_row_number: r,
      partner_kind_raw: partnerKindInfo?.rawText ?? null,
      partner_kind: partnerKind,
      partner_raw: partnerInfo.rawText,
      project_raw: projectInfo?.rawText ? projectInfo.rawText : null,
      period_raw: periodInfo?.rawText ? periodInfo.rawText : null,
      contract_type_raw: contractInfo.rawText,
      contract_type: contractType,
      entry_type_raw: entryInfo.rawText,
      entry_type: entryResult.entry_type,
      amount_raw: amountResult.rawDisplay,
      amount_minor: amountResult.ok ? amountResult.canonical : null,
      effective_date_raw: effResult.rawDisplay,
      effective_date: effResult.isoDate,
      effective_date_source: effResult.source,
      effective_date_ambiguous: effResult.ambiguous,
      due_date_raw: dueDateRaw,
      due_date: dueDateIso,
      reference_document_no: refDocNo,
      reason: reasonText || null,
      tax_rate_raw: taxRateRaw,
      tax_rate_bps: taxRateBps,
      tax_amount_raw: taxAmountRaw,
      tax_amount_minor: taxAmountMinor,
      parse_errors: errors,
    });
  });

  if (parsedRows.length === 0) {
    throw new Error("Không tìm thấy dòng dữ liệu nào bên dưới hàng tiêu đề.");
  }

  if (parsedRows.some((row) => row.effective_date_ambiguous)) {
    warnings.push(
      "Một số ô ngày dạng văn bản có thể hiểu theo DD/MM/YYYY hoặc MM/DD/YYYY — vui lòng kiểm tra lại cột Ngày thực hiện giao dịch trong bảng xem trước.",
    );
  }

  let excelTotalMatchesSum: boolean | null = null;
  if (detectedExcelTotalMinor !== null) {
    const detectedBig = BigInt(detectedExcelTotalMinor);
    excelTotalMatchesSum =
      detectedBig === positiveTotal || detectedBig === netDelta;
    if (!excelTotalMatchesSum) {
      warnings.push(
        `Tổng dòng =SUM() trong Excel (${detectedExcelTotalMinor} đ) khác tổng phát sinh đọc được (${positiveTotal.toString()} đ).`,
      );
    }
  }

  return {
    sheet_name: sheet.name,
    header_row_number: headerRowNumber,
    sheet_default_project_raw: sheetDefaultProjectRaw,
    sheet_default_period_raw: sheetDefaultPeriodRaw,
    rows: parsedRows,
    detected_excel_total_minor: detectedExcelTotalMinor,
    detected_excel_total_row_number: detectedExcelTotalRowNumber,
    parsed_positive_total_minor: positiveTotal.toString(),
    parsed_negative_total_minor: negativeTotal.toString(),
    parsed_net_delta_minor: netDelta.toString(),
    excel_total_matches_sum: excelTotalMatchesSum,
    warnings,
  };
}

type NamedOption = { id: string; display_name: string };
type PeriodMatchOption = {
  period_id: string;
  period_code: string;
  label: string;
  status: "OPEN" | "CLOSED";
};

function matchPeriodByRaw(
  rawValue: string | null,
  periods: readonly PeriodMatchOption[],
): {
  status: "matched" | "unmatched" | "ambiguous";
  period: PeriodMatchOption | null;
} {
  if (!rawValue) return { status: "unmatched", period: null };
  const trimmed = rawValue.trim();
  const exactId = periods.find((p) => p.period_id.toLowerCase() === trimmed.toLowerCase());
  if (exactId) return { status: "matched", period: exactId };

  const normKey = normalizeVietnameseMatchKey(trimmed);
  if (!normKey) return { status: "unmatched", period: null };

  const codeMatches = periods.filter(
    (p) => normalizeVietnameseMatchKey(p.period_code) === normKey,
  );
  if (codeMatches.length === 1) return { status: "matched", period: codeMatches[0] };
  if (codeMatches.length > 1) return { status: "ambiguous", period: null };

  const labelMatches = periods.filter(
    (p) => normalizeVietnameseMatchKey(p.label) === normKey,
  );
  if (labelMatches.length === 1) return { status: "matched", period: labelMatches[0] };
  if (labelMatches.length > 1) return { status: "ambiguous", period: null };

  return { status: "unmatched", period: null };
}

function matchOptionByRaw(
  rawValue: string | null,
  options: readonly NamedOption[],
): {
  status: "matched" | "unmatched" | "ambiguous";
  option: NamedOption | null;
} {
  if (!rawValue) return { status: "unmatched", option: null };
  const trimmed = rawValue.trim();
  const exactId = options.find((opt) => opt.id === trimmed);
  if (exactId) return { status: "matched", option: exactId };

  const normKey = normalizeVietnameseMatchKey(trimmed);
  if (!normKey) return { status: "unmatched", option: null };

  const normalizedId = options.find(
    (opt) => normalizeVietnameseMatchKey(opt.id) === normKey,
  );
  if (normalizedId) return { status: "matched", option: normalizedId };

  const exactNameMatches = options.filter(
    (opt) => normalizeVietnameseMatchKey(opt.display_name) === normKey,
  );
  if (exactNameMatches.length === 1) {
    return { status: "matched", option: exactNameMatches[0] };
  }
  if (exactNameMatches.length > 1) {
    return { status: "ambiguous", option: null };
  }

  return { status: "unmatched", option: null };
}

export function matchBulkImportRowsAgainstContext(
  parsed: ParsedBulkImportWorkbook,
  context: Pick<
    VendorFinanceActorContextOptionsResponse,
    "projects" | "vendors" | "collaborators"
  > & {
    periods?: VendorFinanceActorContextOptionsResponse["periods"];
  },
  options: {
    defaultProjectId?: string | null;
    defaultPeriodId?: string | null;
    overrides?: Record<number, BulkImportRowOverride>;
  } = {},
): readonly ResolvedBulkImportRow[] {
  const projectOptions: NamedOption[] = context.projects.map((p) => ({
    id: p.project_id,
    display_name: p.display_name,
  }));
  const vendorOptions: NamedOption[] = context.vendors.map((v) => ({
    id: v.vendor_id,
    display_name: v.display_name,
  }));
  const collabOptions: NamedOption[] = (context.collaborators ?? []).map((c) => ({
    id: c.collaborator_id,
    display_name: c.display_name,
  }));
  const periodOptions: PeriodMatchOption[] = (context.periods ?? []).map((p) => ({
    period_id: p.period_id,
    period_code: p.period_code,
    label: p.label,
    status: p.status,
  }));

  const defaultProjectOption = options.defaultProjectId
    ? projectOptions.find((p) => p.id === options.defaultProjectId) ?? null
    : parsed.sheet_default_project_raw
      ? matchOptionByRaw(parsed.sheet_default_project_raw, projectOptions).option
      : null;

  const defaultPeriodMatch = options.defaultPeriodId
    ? (() => {
        const found = periodOptions.find((p) => p.period_id === options.defaultPeriodId) ?? null;
        return found ? { status: "matched" as const, period: found } : { status: "unmatched" as const, period: null };
      })()
    : parsed.sheet_default_period_raw
      ? matchPeriodByRaw(parsed.sheet_default_period_raw, periodOptions)
      : null;

  return parsed.rows.map((row) => {
    const override = options.overrides?.[row.row_index];
    const effectivePartnerKind = override?.partner_kind ?? row.partner_kind;
    const pool = effectivePartnerKind === "COLLABORATOR" ? collabOptions : vendorOptions;

    let partnerStatus: "matched" | "unmatched" | "ambiguous" = "unmatched";
    let matchedPartner: NamedOption | null = null;
    if (override?.partner_id) {
      matchedPartner = pool.find((opt) => opt.id === override.partner_id) ?? null;
      partnerStatus = matchedPartner ? "matched" : "unmatched";
    } else {
      const m = matchOptionByRaw(row.partner_raw, pool);
      partnerStatus = m.status;
      matchedPartner = m.option;
    }

    let projectStatus: "matched" | "unmatched" | "ambiguous" | "missing" = "missing";
    let matchedProject: NamedOption | null = null;
    if (override?.project_id) {
      matchedProject =
        projectOptions.find((opt) => opt.id === override.project_id) ?? null;
      projectStatus = matchedProject ? "matched" : "unmatched";
    } else if (row.project_raw) {
      const m = matchOptionByRaw(row.project_raw, projectOptions);
      projectStatus = m.status;
      matchedProject = m.option;
    } else if (defaultProjectOption) {
      projectStatus = "matched";
      matchedProject = defaultProjectOption;
    } else {
      projectStatus = parsed.sheet_default_project_raw ? "unmatched" : "missing";
    }

    let periodStatus: "matched" | "unmatched" | "ambiguous" | "closed" | "missing" = "missing";
    let matchedPeriod: PeriodMatchOption | null = null;
    if (override?.period_id) {
      matchedPeriod = periodOptions.find((p) => p.period_id === override.period_id) ?? null;
      if (!matchedPeriod) {
        periodStatus = "unmatched";
      } else if (matchedPeriod.status !== "OPEN") {
        periodStatus = "closed";
      } else {
        periodStatus = "matched";
      }
    } else if (row.period_raw) {
      const m = matchPeriodByRaw(row.period_raw, periodOptions);
      if (m.status === "matched" && m.period) {
        matchedPeriod = m.period;
        periodStatus = m.period.status === "OPEN" ? "matched" : "closed";
      } else {
        periodStatus = m.status;
      }
    } else if (options.defaultPeriodId || parsed.sheet_default_period_raw) {
      if (defaultPeriodMatch?.status === "matched" && defaultPeriodMatch.period) {
        matchedPeriod = defaultPeriodMatch.period;
        periodStatus = defaultPeriodMatch.period.status === "OPEN" ? "matched" : "closed";
      } else {
        periodStatus = defaultPeriodMatch?.status ?? "unmatched";
      }
    } else {
      periodStatus = "missing";
    }

    const contractType = override?.contract_type ?? row.contract_type;
    const entryType = override?.entry_type ?? row.entry_type;
    const effectiveDate = override?.effective_date ?? row.effective_date;

    const localErrors = [...row.parse_errors];
    if (partnerStatus === "unmatched") {
      localErrors.push(`Chưa khớp đối tác "${row.partner_raw}" trong danh mục.`);
    } else if (partnerStatus === "ambiguous") {
      localErrors.push(
        `Tên đối tác "${row.partner_raw}" trùng nhiều mã — vui lòng chọn mã cụ thể.`,
      );
    }

    if (projectStatus === "missing") {
      localErrors.push("Chưa có Dự án cho dòng này (chọn Dự án mặc định hoặc gán cho từng dòng).");
    } else if (projectStatus === "unmatched") {
      localErrors.push(
        `Chưa khớp dự án "${row.project_raw ?? parsed.sheet_default_project_raw ?? ""}" trong danh mục.`,
      );
    } else if (projectStatus === "ambiguous") {
      localErrors.push("Tên dự án trùng nhiều mã — vui lòng chọn dự án cụ thể.");
    }

    if (periodStatus === "missing") {
      localErrors.push(
        "Chưa chọn Kỳ công nợ (chọn Kỳ công nợ mặc định hoặc điền cột Kỳ công nợ trong Excel).",
      );
    } else if (periodStatus === "unmatched") {
      localErrors.push(
        `Chưa khớp kỳ công nợ "${row.period_raw ?? parsed.sheet_default_period_raw ?? ""}" trong danh mục kỳ.`,
      );
    } else if (periodStatus === "ambiguous") {
      localErrors.push("Tên kỳ công nợ trùng nhiều mã — vui lòng chọn mã kỳ cụ thể.");
    } else if (periodStatus === "closed" && matchedPeriod) {
      localErrors.push(
        `Kỳ công nợ "${matchedPeriod.label} (${matchedPeriod.period_code})" đã khóa sổ, không thể hạch toán mới.`,
      );
    }

    const amountMinor = row.amount_minor;
    const reasonText = row.reason;
    let apiItem: VendorFinanceBatchEntryInputItem | null = null;
    if (
      localErrors.length === 0 &&
      matchedPartner !== null &&
      matchedProject !== null &&
      matchedPeriod !== null &&
      matchedPeriod.status === "OPEN" &&
      contractType !== null &&
      entryType !== null &&
      amountMinor !== null &&
      effectiveDate !== null &&
      reasonText !== null
    ) {
      apiItem = {
        row_number: row.excel_row_number,
        partner_kind: effectivePartnerKind,
        partner_id: matchedPartner.id,
        project_id: matchedProject.id,
        period_id: matchedPeriod.period_id,
        contract_type: contractType,
        entry_type: entryType,
        amount_minor: amountMinor,
        effective_date: effectiveDate,
        due_date: row.due_date,
        reference_document_no: row.reference_document_no,
        reason: reasonText,
        ...(row.tax_rate_bps !== undefined && row.tax_rate_bps !== null
          ? { tax_rate_bps: row.tax_rate_bps }
          : {}),
        ...(row.tax_amount_minor !== undefined && row.tax_amount_minor !== null
          ? { tax_amount_minor: row.tax_amount_minor }
          : {}),
      };
    }

    return {
      ...row,
      resolved_partner_kind: effectivePartnerKind,
      resolved_partner_id: matchedPartner?.id ?? null,
      resolved_partner_display_name: matchedPartner?.display_name ?? null,
      partner_match_status: partnerStatus,
      resolved_project_id: matchedProject?.id ?? null,
      resolved_project_display_name: matchedProject?.display_name ?? null,
      project_match_status: projectStatus,
      resolved_period_id: matchedPeriod?.period_id ?? null,
      resolved_period_code: matchedPeriod?.period_code ?? null,
      resolved_period_label: matchedPeriod?.label ?? null,
      period_match_status: periodStatus,
      ready_for_server_preview: apiItem !== null,
      local_errors: localErrors,
      api_item: apiItem,
    };
  });
}
