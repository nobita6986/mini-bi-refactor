import "server-only";

import type ExcelJS from "exceljs";
import { neutralizeSpreadsheetCell } from "../export/spreadsheet-security.ts";
import type {
  VendorFinanceBalanceDirection,
  VendorFinanceContractType,
  VendorFinanceExportProjectItem,
  VendorFinanceExportVendorItem,
  VendorFinanceMonthlyReportResponse,
  VendorFinancePartnerKind,
  VendorFinanceTaxType,
} from "./vendor-finance-contract.ts";

export const VENDOR_FINANCE_EXPORT_XLSX_CONTENT_TYPE =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

export const VENDOR_FINANCE_EXPORT_WORKSHEET_NAME = "Danh sách đối tác";
export const VENDOR_FINANCE_EXPORT_PROJECTS_WORKSHEET_NAME = "Danh sách theo dự án";

export const VENDOR_FINANCE_MONTHLY_SUMMARY_SHEET_NAME = "Tổng hợp KT × Dự án";
export const VENDOR_FINANCE_MONTHLY_PROJECT_SUMMARY_SHEET_NAME = "Tổng hợp theo Dự án";
export const VENDOR_FINANCE_MONTHLY_PARTNER_SUMMARY_SHEET_NAME = "Tổng hợp theo Đối tác";
export const VENDOR_FINANCE_MONTHLY_DETAIL_SHEET_NAME = "Chi tiết Dự án × KT × Đối tác";
export const VENDOR_FINANCE_MONTHLY_NON_PROJECT_SHEET_NAME = "Ứng dùng chung & Sổ cũ";
export const VENDOR_FINANCE_MONTHLY_PERIOD_TAX_SHEET_NAME = "Tồn đọng Nợ & Thuế theo Kỳ";

export type VendorFinanceXlsxTaxOptions = {
  includeTax?: boolean;
};

export const VENDOR_FINANCE_EXPORT_COLUMNS = [
  { key: "stt", header: "STT", width: 8 },
  { key: "partner_kind_label", header: "Loại đối tác", width: 14 },
  { key: "vendor_id", header: "Mã đối tác", width: 20 },
  { key: "display_name", header: "Tên đối tác", width: 34 },
  { key: "tax_type_label", header: "Loại thuế", width: 16 },
  { key: "status_label", header: "Trạng thái", width: 18 },
  { key: "sub_ledger_count", header: "Số sổ dự án", width: 14 },
  { key: "opening_balance_total_minor", header: "Số dư đầu kỳ (VND)", width: 22 },
  { key: "period_payable_total_minor", header: "Nợ trong kỳ (VND)", width: 22 },
  { key: "period_paid_total_minor", header: "Đã thanh toán (VND)", width: 22 },
  { key: "payable_total_minor", header: "Công nợ phải trả (VND)", width: 24 },
  { key: "advance_total_minor", header: "Đang dư ứng theo sổ (VND)", width: 24 },
  { key: "shared_advance_balance_minor", header: "Số dư ứng dùng chung (VND)", width: 26 },
  { key: "overdue_alert_label", header: "Cảnh báo quá hạn", width: 18 },
  { key: "overdue_payable_minor", header: "Nợ quá hạn (VND)", width: 22 },
  { key: "overdue_entry_count", header: "Số khoản quá hạn", width: 16 },
  { key: "last_effective_date", header: "Ngày thực hiện giao dịch gần nhất", width: 28 },
  { key: "period_tax_incurred_total_minor", header: "Thuế phát sinh kỳ (VND)", width: 22 },
  { key: "period_total_cost_minor", header: "Tổng chi phí kỳ (Có thuế) (VND)", width: 26 },
  { key: "unpaid_vat_total_minor", header: "VAT chưa trả ĐT (VND)", width: 22 },
  { key: "unpaid_tncn_total_minor", header: "TNCN chưa nộp NN (VND)", width: 22 },
  { key: "total_payable_with_unpaid_tax_minor", header: "Tổng phải trả + Thuế tồn (VND)", width: 26 },
] as const;

export const VENDOR_FINANCE_EXPORT_PROJECT_COLUMNS = [
  { key: "stt", header: "STT", width: 8 },
  { key: "project_id", header: "Mã dự án", width: 20 },
  { key: "project_display_name", header: "Tên dự án", width: 34 },
  { key: "status_label", header: "Trạng thái", width: 18 },
  { key: "partner_count", header: "Số đối tác", width: 14 },
  { key: "sub_ledger_count", header: "Số sổ dự án", width: 14 },
  { key: "opening_balance_total_minor", header: "Số dư đầu kỳ (VND)", width: 22 },
  { key: "period_payable_total_minor", header: "Nợ trong kỳ (VND)", width: 22 },
  { key: "period_paid_total_minor", header: "Đã thanh toán (VND)", width: 22 },
  { key: "payable_total_minor", header: "Công nợ phải trả (VND)", width: 24 },
  { key: "advance_total_minor", header: "Đang dư ứng (VND)", width: 24 },
  { key: "overdue_alert_label", header: "Cảnh báo quá hạn", width: 18 },
  { key: "overdue_payable_minor", header: "Nợ quá hạn (VND)", width: 22 },
  { key: "overdue_entry_count", header: "Số khoản quá hạn", width: 16 },
  { key: "entry_count", header: "Số bút toán", width: 14 },
  { key: "last_effective_date", header: "Ngày thực hiện giao dịch gần nhất", width: 28 },
  { key: "period_tax_incurred_total_minor", header: "Thuế phát sinh kỳ (VND)", width: 22 },
  { key: "period_total_cost_minor", header: "Tổng chi phí kỳ (Có thuế) (VND)", width: 26 },
  { key: "unpaid_vat_total_minor", header: "VAT chưa trả ĐT (VND)", width: 22 },
  { key: "unpaid_tncn_total_minor", header: "TNCN chưa nộp NN (VND)", width: 22 },
  { key: "total_payable_with_unpaid_tax_minor", header: "Tổng phải trả + Thuế tồn (VND)", width: 26 },
] as const;

export const VENDOR_FINANCE_MONTHLY_SUMMARY_EXPORT_COLUMNS = [
  { key: "stt", header: "STT", width: 8 },
  { key: "project_id", header: "Mã dự án", width: 18 },
  { key: "project_display_name", header: "Dự án", width: 32 },
  { key: "contract_type_label", header: "Loại hợp đồng", width: 16 },
  { key: "responsible_accountant_display_name", header: "Kế toán phụ trách", width: 26 },
  { key: "assignment_status_label", header: "Trạng thái phụ trách", width: 20 },
  { key: "vendor_count", header: "Số đối tác", width: 12 },
  { key: "obligations_in_month_minor", header: "Phát sinh kỳ (VND)", width: 22 },
  { key: "paid_and_advanced_in_month_minor", header: "Đã TT & tạm ứng (VND)", width: 22 },
  { key: "paid_in_month_minor", header: "Đã thanh toán (VND)", width: 22 },
  { key: "advanced_in_month_minor", header: "Tạm ứng kỳ (VND)", width: 22 },
  { key: "advance_offset_in_month_minor", header: "Khấu trừ ứng (VND)", width: 22 },
  { key: "closing_payable_minor", header: "Phải trả cuối kỳ (VND)", width: 24 },
  { key: "closing_advance_minor", header: "Dư ứng cuối kỳ (VND)", width: 24 },
  { key: "overdue_alert_label", header: "Cảnh báo quá hạn", width: 18 },
  { key: "overdue_payable_minor", header: "Nợ quá hạn (VND)", width: 22 },
  { key: "overdue_entry_count", header: "Số khoản quá hạn", width: 16 },
  { key: "in_month_entry_count", header: "Số GD trong kỳ", width: 18 },
  { key: "tax_incurred_in_month_minor", header: "Thuế phát sinh kỳ (VND)", width: 22 },
  { key: "total_cost_in_month_minor", header: "Tổng chi phí kỳ (Có thuế) (VND)", width: 26 },
  { key: "tax_paid_in_month_minor", header: "Thuế đã TT trong kỳ (VND)", width: 22 },
  { key: "closing_unpaid_vat_minor", header: "VAT chưa trả ĐT cuối kỳ (VND)", width: 24 },
  { key: "closing_unpaid_tncn_minor", header: "TNCN chưa nộp NN cuối kỳ (VND)", width: 24 },
] as const;

export const VENDOR_FINANCE_MONTHLY_PROJECT_SUMMARY_EXPORT_COLUMNS = [
  { key: "stt", header: "STT", width: 8 },
  { key: "project_id", header: "Mã dự án", width: 18 },
  { key: "project_display_name", header: "Dự án", width: 32 },
  { key: "partner_count", header: "Số đối tác", width: 12 },
  { key: "sub_ledger_count", header: "Số sổ dự án", width: 14 },
  { key: "obligations_in_month_minor", header: "Phát sinh kỳ (VND)", width: 22 },
  { key: "paid_and_advanced_in_month_minor", header: "Đã TT & tạm ứng (VND)", width: 22 },
  { key: "paid_in_month_minor", header: "Đã thanh toán (VND)", width: 22 },
  { key: "advanced_in_month_minor", header: "Tạm ứng kỳ (VND)", width: 22 },
  { key: "advance_offset_in_month_minor", header: "Khấu trừ ứng (VND)", width: 22 },
  { key: "closing_payable_minor", header: "Phải trả cuối kỳ (VND)", width: 24 },
  { key: "closing_advance_minor", header: "Dư ứng cuối kỳ (VND)", width: 24 },
  { key: "overdue_alert_label", header: "Cảnh báo quá hạn", width: 18 },
  { key: "overdue_payable_minor", header: "Nợ quá hạn (VND)", width: 22 },
  { key: "overdue_entry_count", header: "Số khoản quá hạn", width: 16 },
  { key: "in_month_entry_count", header: "Số GD trong kỳ", width: 18 },
  { key: "tax_incurred_in_month_minor", header: "Thuế phát sinh kỳ (VND)", width: 22 },
  { key: "total_cost_in_month_minor", header: "Tổng chi phí kỳ (Có thuế) (VND)", width: 26 },
  { key: "tax_paid_in_month_minor", header: "Thuế đã TT trong kỳ (VND)", width: 22 },
  { key: "closing_unpaid_vat_minor", header: "VAT chưa trả ĐT cuối kỳ (VND)", width: 24 },
  { key: "closing_unpaid_tncn_minor", header: "TNCN chưa nộp NN cuối kỳ (VND)", width: 24 },
] as const;

export const VENDOR_FINANCE_MONTHLY_PARTNER_SUMMARY_EXPORT_COLUMNS = [
  { key: "stt", header: "STT", width: 8 },
  { key: "partner_kind_label", header: "Loại đối tác", width: 14 },
  { key: "partner_id", header: "Mã đối tác", width: 18 },
  { key: "display_name", header: "Tên đối tác", width: 32 },
  { key: "tax_type_label", header: "Loại thuế", width: 16 },
  { key: "sub_ledger_count", header: "Số sổ dự án", width: 14 },
  { key: "obligations_in_month_minor", header: "Phát sinh kỳ (VND)", width: 22 },
  { key: "paid_and_advanced_in_month_minor", header: "Đã TT & tạm ứng (VND)", width: 22 },
  { key: "paid_in_month_minor", header: "Đã thanh toán (VND)", width: 22 },
  { key: "advanced_in_month_minor", header: "Tạm ứng kỳ (VND)", width: 22 },
  { key: "advance_offset_in_month_minor", header: "Khấu trừ ứng (VND)", width: 22 },
  { key: "closing_payable_minor", header: "Phải trả cuối kỳ (VND)", width: 24 },
  { key: "closing_advance_minor", header: "Dư ứng cuối kỳ (VND)", width: 24 },
  { key: "shared_advance_closing_minor", header: "Dư ứng dùng chung (VND)", width: 24 },
  { key: "overdue_alert_label", header: "Cảnh báo quá hạn", width: 18 },
  { key: "overdue_payable_minor", header: "Nợ quá hạn (VND)", width: 22 },
  { key: "overdue_entry_count", header: "Số khoản quá hạn", width: 16 },
  { key: "in_month_entry_count", header: "Số GD trong kỳ", width: 18 },
  { key: "tax_incurred_in_month_minor", header: "Thuế phát sinh kỳ (VND)", width: 22 },
  { key: "total_cost_in_month_minor", header: "Tổng chi phí kỳ (Có thuế) (VND)", width: 26 },
  { key: "tax_paid_in_month_minor", header: "Thuế đã TT trong kỳ (VND)", width: 22 },
  { key: "closing_unpaid_vat_minor", header: "VAT chưa trả ĐT cuối kỳ (VND)", width: 24 },
  { key: "closing_unpaid_tncn_minor", header: "TNCN chưa nộp NN cuối kỳ (VND)", width: 24 },
] as const;

export const VENDOR_FINANCE_MONTHLY_DETAIL_EXPORT_COLUMNS = [
  { key: "stt", header: "STT", width: 8 },
  { key: "project_id", header: "Mã dự án", width: 18 },
  { key: "project_display_name", header: "Dự án", width: 32 },
  { key: "responsible_accountant_display_name", header: "Kế toán phụ trách", width: 26 },
  { key: "assignment_status_label", header: "Trạng thái phụ trách", width: 20 },
  { key: "partner_kind_label", header: "Loại đối tác", width: 14 },
  { key: "vendor_id", header: "Mã đối tác", width: 18 },
  { key: "vendor_display_name", header: "Tên đối tác", width: 32 },
  { key: "tax_type_label", header: "Loại thuế", width: 16 },
  { key: "contract_type_label", header: "Loại hợp đồng", width: 16 },
  { key: "balance_before_month_minor", header: "Số dư đầu kỳ (VND)", width: 24 },
  { key: "opening_payable_in_month_minor", header: "Mở sổ nợ trong kỳ (VND)", width: 26 },
  { key: "opening_advance_in_month_minor", header: "Mở sổ ứng trong kỳ (VND)", width: 26 },
  { key: "obligations_in_month_minor", header: "Phát sinh kỳ (+) (VND)", width: 24 },
  { key: "paid_and_advanced_in_month_minor", header: "TT & Tạm ứng (-) (VND)", width: 24 },
  { key: "paid_in_month_minor", header: "Đã thanh toán (VND)", width: 22 },
  { key: "advanced_in_month_minor", header: "Tạm ứng kỳ (VND)", width: 22 },
  { key: "advance_offset_in_month_minor", header: "Khấu trừ ứng (-) (VND)", width: 24 },
  { key: "closing_balance_minor", header: "Số dư cuối kỳ (VND)", width: 24 },
  { key: "closing_direction_label", header: "Trạng thái cuối kỳ", width: 22 },
  { key: "closing_payable_minor", header: "Phải trả cuối kỳ (VND)", width: 24 },
  { key: "closing_advance_minor", header: "Dư ứng cuối kỳ (VND)", width: 24 },
  { key: "overdue_alert_label", header: "Cảnh báo quá hạn", width: 18 },
  { key: "overdue_payable_minor", header: "Nợ quá hạn (VND)", width: 22 },
  { key: "overdue_entry_count", header: "Số khoản quá hạn", width: 16 },
  { key: "in_month_entry_count", header: "Số GD trong kỳ", width: 18 },
  { key: "tax_incurred_in_month_minor", header: "Thuế phát sinh kỳ (VND)", width: 22 },
  { key: "total_cost_in_month_minor", header: "Tổng chi phí kỳ (Có thuế) (VND)", width: 26 },
  { key: "tax_paid_in_month_minor", header: "Thuế đã TT trong kỳ (VND)", width: 22 },
  { key: "closing_unpaid_vat_minor", header: "VAT chưa trả ĐT cuối kỳ (VND)", width: 24 },
  { key: "closing_unpaid_tncn_minor", header: "TNCN chưa nộp NN cuối kỳ (VND)", width: 24 },
] as const;

export const VENDOR_FINANCE_MONTHLY_PERIOD_TAX_EXPORT_COLUMNS = [
  { key: "stt", header: "STT", width: 8 },
  { key: "period_code", header: "Mã kỳ", width: 14 },
  { key: "period_label", header: "Tên kỳ công nợ", width: 26 },
  { key: "start_date", header: "Từ ngày", width: 14 },
  { key: "end_date", header: "Đến ngày", width: 14 },
  { key: "base_obligations_minor", header: "Phát sinh gốc (VND)", width: 22 },
  { key: "tax_incurred_minor", header: "Thuế phát sinh (VND)", width: 22 },
  { key: "total_cost_minor", header: "Tổng chi phí (Có thuế) (VND)", width: 26 },
  { key: "tax_paid_minor", header: "Thuế đã TT/nộp (VND)", width: 22 },
  { key: "remaining_payable_minor", header: "Công nợ gốc còn nợ (VND)", width: 24 },
  { key: "unpaid_vat_minor", header: "VAT chưa trả ĐT (VND)", width: 24 },
  { key: "unpaid_tncn_minor", header: "TNCN chưa nộp NN (VND)", width: 24 },
  { key: "unpaid_tax_minor", header: "Tổng thuế tồn (VND)", width: 24 },
  { key: "unpaid_tax_entry_count", header: "Số CT còn thuế tồn", width: 18 },
] as const;

const CONTROL_CHARS_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
const CANONICAL_SIGNED_MINOR_RE = /^(?:0|-?[1-9][0-9]{0,18})$/;
const SIGNED_INTEGER_MINOR_RE = /^-?\d{1,38}$/;
const CANONICAL_EXACT_INTEGER_RE = /^(?:0|-?[1-9][0-9]*)$/;
const MAX_EXCEL_EXACT_INT_NUMBER = 999_999_999_999_999;
const MIN_EXCEL_EXACT_INT_NUMBER = -999_999_999_999_999;
const MAX_EXCEL_EXACT_INT_BIGINT = BigInt(MAX_EXCEL_EXACT_INT_NUMBER);
const MIN_EXCEL_EXACT_INT_BIGINT = BigInt(MIN_EXCEL_EXACT_INT_NUMBER);

const CONTRACT_TYPE_EXPORT_LABELS: Readonly<Record<VendorFinanceContractType, string>> = {
  SEASONAL: "Thời vụ",
  OFFICIAL: "Chính thức",
  UNCLASSIFIED: "Chưa phân loại",
};

const CLOSING_DIRECTION_EXPORT_LABELS: Readonly<Record<VendorFinanceBalanceDirection, string>> = {
  PAYABLE: "Còn phải trả",
  ADVANCE: "Đang dư ứng",
  BALANCED: "Cân bằng (0 ₫)",
};

function partnerKindLabel(kind: VendorFinancePartnerKind | undefined): string {
  return kind === "COLLABORATOR" ? "CTV" : "Vendor";
}

function taxTypeLabel(taxType: VendorFinanceTaxType | null | undefined): string {
  if (taxType === "VAT") return "VAT";
  if (taxType === "TNCN") return "TNCN";
  return "Chưa phân loại";
}

function overdueAlertLabel(count: number | undefined, payableMinor: string | undefined): string {
  if ((count ?? 0) > 0) return "Quá hạn";
  if (payableMinor && CANONICAL_SIGNED_MINOR_RE.test(payableMinor.trim())) {
    if (BigInt(payableMinor.trim()) > BigInt(0)) return "Quá hạn";
  }
  return "Không quá hạn";
}

function assignmentStatusLabel(isCurrentlyAssigned: boolean): string {
  return isCurrentlyAssigned ? "Đang phụ trách" : "Sổ kỳ trước";
}

function sanitizeExportText(value: string | null | undefined): string {
  return neutralizeSpreadsheetCell(value);
}

function sanitizeCanonicalMinorString(value: string | null | undefined): string {
  if (value === null || value === undefined) return "0";
  const cleaned = value.replace(CONTROL_CHARS_RE, "").trim();
  if (!SIGNED_INTEGER_MINOR_RE.test(cleaned)) {
    return "0";
  }
  return BigInt(cleaned).toString();
}

function computeExportTotalCostString(
  baseMinor: string | null | undefined,
  taxMinor: string | null | undefined,
  includeTax: boolean,
): string {
  const base = BigInt(sanitizeCanonicalMinorString(baseMinor));
  const tax = includeTax ? BigInt(sanitizeCanonicalMinorString(taxMinor)) : BigInt(0);
  return (base + tax).toString();
}

function computeExportSumMinorString(
  leftMinor: string | null | undefined,
  rightMinor: string | null | undefined,
): string {
  return (
    BigInt(sanitizeCanonicalMinorString(leftMinor)) +
    BigInt(sanitizeCanonicalMinorString(rightMinor))
  ).toString();
}

function withTotalCostHeader<T extends { key: string; header: string; width: number }>(
  columns: readonly T[],
  includeTax: boolean,
  totalCostKey: string,
  excludedLabel: string,
): { key: string; header: string; width: number }[] {
  if (includeTax) {
    return columns.map((col) => ({ ...col }));
  }
  return columns.map((col) =>
    col.key === totalCostKey ? { ...col, header: excludedLabel } : { ...col },
  );
}

type ExportCellSpec =
  | { kind: "number"; value: number }
  | { kind: "exact_integer_text"; value: string }
  | { kind: "text"; value: string | null | undefined };

function textCell(value: string | null | undefined): ExportCellSpec {
  return { kind: "text", value };
}

function numericCell(value: string | number): ExportCellSpec {
  if (typeof value === "number") {
    if (Number.isSafeInteger(value)) {
      const normalized = value === 0 ? 0 : value;
      return normalized >= MIN_EXCEL_EXACT_INT_NUMBER && normalized <= MAX_EXCEL_EXACT_INT_NUMBER
        ? { kind: "number", value: normalized }
        : { kind: "exact_integer_text", value: String(normalized) };
    }
    return { kind: "text", value: String(value) };
  }
  // Keep integers up to Excel's 15-significant-digit precision as numeric cells for SUM();
  // preserve longer exact integers (including negatives) verbatim without leading apostrophe.
  const trimmed = value.trim();
  if (CANONICAL_EXACT_INTEGER_RE.test(trimmed)) {
    const parsed = BigInt(trimmed);
    if (parsed >= MIN_EXCEL_EXACT_INT_BIGINT && parsed <= MAX_EXCEL_EXACT_INT_BIGINT) {
      return { kind: "number", value: Number(parsed) };
    }
    return { kind: "exact_integer_text", value: parsed.toString() };
  }
  return { kind: "text", value };
}

function configureFrozenHeader(
  sheet: ExcelJS.Worksheet,
  columns: readonly { header: string; width: number }[],
): void {
  sheet.addRow(columns.map((col) => col.header));
  sheet.views = [{ state: "frozen", ySplit: 1 }];
  for (let index = 1; index <= columns.length; index += 1) {
    sheet.getColumn(index).width = columns[index - 1].width;
    sheet.getRow(1).getCell(index).font = { bold: true };
  }
}

function appendSpecRows(
  sheet: ExcelJS.Worksheet,
  rows: readonly (readonly ExportCellSpec[])[],
): void {
  for (const specs of rows) {
    const resolved = specs.map((spec) => {
      if (spec.kind === "number") return spec.value;
      if (spec.kind === "exact_integer_text") return spec.value;
      return sanitizeExportText(spec.value);
    });
    const added = sheet.addRow(resolved);
    for (let colIdx = 1; colIdx <= specs.length; colIdx += 1) {
      const cell = added.getCell(colIdx);
      cell.value = resolved[colIdx - 1];
      cell.numFmt = specs[colIdx - 1].kind === "number" ? "#,##0" : "@";
    }
  }
}

function appendSectionHeaderRow(sheet: ExcelJS.Worksheet, title: string, headers: readonly string[]): void {
  const titleRow = sheet.addRow([title]);
  titleRow.getCell(1).font = { bold: true };
  const headerRow = sheet.addRow([...headers]);
  for (let i = 1; i <= headers.length; i += 1) {
    headerRow.getCell(i).font = { bold: true };
  }
}

function populateNonProjectAndReconciliationSheet(
  sheet: ExcelJS.Worksheet,
  report: VendorFinanceMonthlyReportResponse,
): void {
  const colWidths = [8, 14, 18, 32, 16, 22, 22, 22, 22, 22, 18, 22, 16, 16];
  colWidths.forEach((width, index) => {
    sheet.getColumn(index + 1).width = width;
  });

  const sharedRows = report.shared_advance_rows ?? [];
  appendSectionHeaderRow(sheet, "1. Tạm ứng dùng chung (SHARED_ADVANCE - tính 1 lần theo đối tác)", [
    "STT",
    "Loại đối tác",
    "Mã đối tác",
    "Tên đối tác",
    "Loại thuế",
    "Số dư đầu kỳ (VND)",
    "Nạp ứng trong kỳ (VND)",
    "Hoàn ứng trong kỳ (VND)",
    "Khấu trừ ứng trong kỳ (VND)",
    "Số dư cuối kỳ (VND)",
  ]);
  appendSpecRows(
    sheet,
    sharedRows.map((row, idx) => [
      numericCell(idx + 1),
      textCell(partnerKindLabel(row.partner_kind)),
      textCell(row.partner_id),
      textCell(row.display_name),
      textCell(taxTypeLabel(row.tax_type)),
      numericCell(row.opening_balance_minor),
      numericCell(row.funded_in_period_minor),
      numericCell(row.refunded_in_period_minor),
      numericCell(row.offset_in_period_minor),
      numericCell(row.closing_balance_minor),
    ]),
  );

  sheet.addRow([]);

  appendSectionHeaderRow(sheet, "2. Sổ cũ chưa phân bổ dự án (LEGACY_UNALLOCATED - tính 1 lần theo đối tác)", [
    "STT",
    "Loại đối tác",
    "Mã đối tác",
    "Tên đối tác",
    "Loại thuế",
    "Số dư đầu kỳ (VND)",
    "Phát sinh kỳ (VND)",
    "TT & Tạm ứng (VND)",
    "Số dư cuối kỳ (VND)",
    "Trạng thái cuối kỳ",
    "Cảnh báo quá hạn",
    "Nợ quá hạn (VND)",
    "Số khoản quá hạn",
    "Số GD trong kỳ",
  ]);
  appendSpecRows(
    sheet,
    report.legacy_unallocated_rows.map((row, idx) => [
      numericCell(idx + 1),
      textCell(partnerKindLabel(row.partner_kind)),
      textCell(row.partner_id ?? row.vendor_id),
      textCell(row.partner_display_name ?? row.vendor_display_name),
      textCell(taxTypeLabel(row.tax_type)),
      numericCell(row.balance_before_month_minor),
      numericCell(row.obligations_in_month_minor),
      numericCell(row.paid_and_advanced_in_month_minor),
      numericCell(row.closing_balance_minor),
      textCell(CLOSING_DIRECTION_EXPORT_LABELS[row.closing_direction]),
      textCell(overdueAlertLabel(row.overdue_entry_count, row.overdue_payable_minor)),
      numericCell(row.overdue_payable_minor ?? "0"),
      numericCell(row.overdue_entry_count ?? 0),
      numericCell(row.in_month_entry_count),
    ]),
  );

  sheet.addRow([]);

  appendSectionHeaderRow(sheet, "3. Tổng hợp đối chiếu toàn kỳ (Khớp số liệu theo Đối tác & Dự án)", [
    "Chỉ tiêu",
    "Phát sinh kỳ (VND)",
    "Đã TT & tạm ứng (VND)",
    "Đã thanh toán (VND)",
    "Tạm ứng kỳ (VND)",
    "Khấu trừ ứng (VND)",
    "Phải trả cuối kỳ (VND)",
    "Dư ứng cuối kỳ (VND)",
    "Dư ứng dùng chung (VND)",
    "Nợ quá hạn (VND)",
    "Số khoản quá hạn",
  ]);
  appendSpecRows(sheet, [
    [
      textCell("Tổng cộng"),
      numericCell(report.totals.obligations_in_month_minor),
      numericCell(report.totals.paid_and_advanced_in_month_minor),
      numericCell(report.totals.paid_in_month_minor),
      numericCell(report.totals.advanced_in_month_minor),
      numericCell(report.totals.advance_offset_in_month_minor),
      numericCell(report.totals.closing_payable_minor),
      numericCell(report.totals.closing_advance_minor),
      numericCell(report.totals.shared_advance_closing_minor ?? "0"),
      numericCell(report.totals.overdue_payable_minor ?? "0"),
      numericCell(report.totals.overdue_entry_count ?? 0),
    ],
  ]);
}

async function buildSingleSheetTextExportXlsx(
  worksheetName: string,
  columns: readonly { header: string; width: number }[],
  rows: readonly (readonly string[])[],
): Promise<Uint8Array> {
  const imported = await import("exceljs");
  const excel = imported.default;
  const workbook = new excel.Workbook();
  workbook.creator = "Vendor Finance";
  const sheet = workbook.addWorksheet(worksheetName);

  configureFrozenHeader(sheet, columns);

  for (const rowValues of rows) {
    const added = sheet.addRow([...rowValues]);
    for (let colIdx = 1; colIdx <= columns.length; colIdx += 1) {
      const cell = added.getCell(colIdx);
      cell.value = rowValues[colIdx - 1];
      cell.numFmt = "@";
    }
  }

  const buffer = await workbook.xlsx.writeBuffer({ useSharedStrings: true });
  return new Uint8Array(buffer);
}

export async function buildVendorFinanceExportXlsx(
  vendors: readonly VendorFinanceExportVendorItem[],
  options?: VendorFinanceXlsxTaxOptions,
): Promise<Uint8Array> {
  const includeTax = options?.includeTax ?? true;
  const columns = withTotalCostHeader(
    VENDOR_FINANCE_EXPORT_COLUMNS,
    includeTax,
    "period_total_cost_minor",
    "Tổng chi phí kỳ (Chưa thuế) (VND)",
  );
  return buildSingleSheetTextExportXlsx(
    VENDOR_FINANCE_EXPORT_WORKSHEET_NAME,
    columns,
    vendors.map((vendor, rowIndex) => {
      const overdueCount = vendor.overdue_entry_count ?? 0;
      const overduePayable = vendor.overdue_payable_minor ?? "0";
      const periodPayable = vendor.period_payable_total_minor ?? vendor.payable_total_minor;
      const periodTax = vendor.period_tax_total_minor ?? "0";
      const unpaidTax =
        vendor.unpaid_tax_minor ??
        computeExportSumMinorString(vendor.unpaid_vat_tax_minor, vendor.unpaid_tncn_tax_minor);
      return [
        String(rowIndex + 1),
        partnerKindLabel(vendor.partner_kind),
        sanitizeExportText(vendor.partner_id ?? vendor.vendor_id),
        sanitizeExportText(vendor.display_name),
        taxTypeLabel(vendor.tax_type),
        vendor.active ? "Đang hoạt động" : "Ngừng hoạt động",
        String(vendor.sub_ledger_count),
        sanitizeCanonicalMinorString(vendor.opening_balance_total_minor ?? "0"),
        sanitizeCanonicalMinorString(vendor.period_payable_total_minor ?? "0"),
        sanitizeCanonicalMinorString(vendor.period_paid_total_minor ?? "0"),
        sanitizeCanonicalMinorString(vendor.payable_total_minor),
        sanitizeCanonicalMinorString(vendor.advance_total_minor ?? "0"),
        sanitizeCanonicalMinorString(vendor.shared_advance_balance_minor),
        overdueAlertLabel(overdueCount, overduePayable),
        sanitizeCanonicalMinorString(overduePayable),
        String(overdueCount),
        sanitizeExportText(vendor.last_effective_date),
        sanitizeCanonicalMinorString(periodTax),
        computeExportTotalCostString(periodPayable, periodTax, includeTax),
        sanitizeCanonicalMinorString(vendor.unpaid_vat_tax_minor ?? "0"),
        sanitizeCanonicalMinorString(vendor.unpaid_tncn_tax_minor ?? "0"),
        computeExportSumMinorString(vendor.payable_total_minor, unpaidTax),
      ];
    }),
  );
}

export async function buildVendorFinanceProjectExportXlsx(
  projects: readonly VendorFinanceExportProjectItem[],
  options?: VendorFinanceXlsxTaxOptions,
): Promise<Uint8Array> {
  const includeTax = options?.includeTax ?? true;
  const columns = withTotalCostHeader(
    VENDOR_FINANCE_EXPORT_PROJECT_COLUMNS,
    includeTax,
    "period_total_cost_minor",
    "Tổng chi phí kỳ (Chưa thuế) (VND)",
  );
  return buildSingleSheetTextExportXlsx(
    VENDOR_FINANCE_EXPORT_PROJECTS_WORKSHEET_NAME,
    columns,
    projects.map((project, rowIndex) => {
      const periodPayable = project.period_payable_total_minor ?? project.payable_total_minor;
      const periodTax = project.period_tax_total_minor ?? "0";
      const unpaidTax =
        project.unpaid_tax_minor ??
        computeExportSumMinorString(
          project.unpaid_vat_tax_minor,
          project.unpaid_tncn_tax_minor,
        );
      return [
        String(rowIndex + 1),
        sanitizeExportText(project.project_id),
        sanitizeExportText(project.project_display_name),
        project.project_active ? "Đang hoạt động" : "Ngừng hoạt động",
        String(project.partner_count),
        String(project.sub_ledger_count),
        sanitizeCanonicalMinorString(project.opening_balance_total_minor ?? "0"),
        sanitizeCanonicalMinorString(project.period_payable_total_minor ?? "0"),
        sanitizeCanonicalMinorString(project.period_paid_total_minor ?? "0"),
        sanitizeCanonicalMinorString(project.payable_total_minor),
        sanitizeCanonicalMinorString(project.advance_total_minor),
        overdueAlertLabel(project.overdue_entry_count, project.overdue_payable_minor),
        sanitizeCanonicalMinorString(project.overdue_payable_minor),
        String(project.overdue_entry_count),
        String(project.entry_count),
        sanitizeExportText(project.last_effective_date),
        sanitizeCanonicalMinorString(periodTax),
        computeExportTotalCostString(periodPayable, periodTax, includeTax),
        sanitizeCanonicalMinorString(project.unpaid_vat_tax_minor ?? "0"),
        sanitizeCanonicalMinorString(project.unpaid_tncn_tax_minor ?? "0"),
        computeExportSumMinorString(project.payable_total_minor, unpaidTax),
      ];
    }),
  );
}

/**
 * Builds the multi-sheet periodic partner-finance XLSX workbook supporting both
 * `group_by=partner` and `group_by=project` (counting SHARED_ADVANCE & LEGACY_UNALLOCATED
 * once in their own dedicated section so totals reconcile identically across modes),
 * without any project-revenue column.
 */
export async function buildVendorFinanceMonthlyReportExportXlsx(
  report: VendorFinanceMonthlyReportResponse,
  options?: VendorFinanceXlsxTaxOptions,
): Promise<Uint8Array> {
  const includeTax = options?.includeTax ?? true;
  const imported = await import("exceljs");
  const excel = imported.default;
  const workbook = new excel.Workbook();
  workbook.creator = "Vendor Finance";

  const groupBy = report.filters.group_by;

  if (groupBy === "partner") {
    const partnerSheet = workbook.addWorksheet(
      VENDOR_FINANCE_MONTHLY_PARTNER_SUMMARY_SHEET_NAME,
    );
    configureFrozenHeader(
      partnerSheet,
      withTotalCostHeader(
        VENDOR_FINANCE_MONTHLY_PARTNER_SUMMARY_EXPORT_COLUMNS,
        includeTax,
        "total_cost_in_month_minor",
        "Tổng chi phí kỳ (Chưa thuế) (VND)",
      ),
    );
    appendSpecRows(
      partnerSheet,
      (report.partner_summaries ?? []).map((item, idx) => [
        numericCell(idx + 1),
        textCell(partnerKindLabel(item.partner_kind)),
        textCell(item.partner_id),
        textCell(item.display_name),
        textCell(taxTypeLabel(item.tax_type)),
        numericCell(item.sub_ledger_count),
        numericCell(item.obligations_in_month_minor),
        numericCell(item.paid_and_advanced_in_month_minor),
        numericCell(item.paid_in_month_minor),
        numericCell(item.advanced_in_month_minor),
        numericCell(item.advance_offset_in_month_minor),
        numericCell(item.closing_payable_minor),
        numericCell(item.closing_advance_minor),
        numericCell(item.shared_advance_closing_minor),
        textCell(overdueAlertLabel(item.overdue_entry_count, item.overdue_payable_minor)),
        numericCell(item.overdue_payable_minor),
        numericCell(item.overdue_entry_count),
        numericCell(item.in_month_entry_count),
        numericCell(item.tax_in_month_minor ?? "0"),
        numericCell(
          computeExportTotalCostString(
            item.obligations_in_month_minor,
            item.tax_in_month_minor,
            includeTax,
          ),
        ),
        numericCell(item.tax_paid_in_month_minor ?? "0"),
        numericCell(item.closing_unpaid_vat_minor ?? "0"),
        numericCell(item.closing_unpaid_tncn_minor ?? "0"),
      ]),
    );
  } else {
    if (groupBy === "project") {
      const projectSheet = workbook.addWorksheet(
        VENDOR_FINANCE_MONTHLY_PROJECT_SUMMARY_SHEET_NAME,
      );
      configureFrozenHeader(
        projectSheet,
        withTotalCostHeader(
          VENDOR_FINANCE_MONTHLY_PROJECT_SUMMARY_EXPORT_COLUMNS,
          includeTax,
          "total_cost_in_month_minor",
          "Tổng chi phí kỳ (Chưa thuế) (VND)",
        ),
      );
      appendSpecRows(
        projectSheet,
        (report.project_summaries ?? []).map((item, idx) => [
          numericCell(idx + 1),
          textCell(item.project_id),
          textCell(item.project_display_name),
          numericCell(item.partner_count),
          numericCell(item.sub_ledger_count),
          numericCell(item.obligations_in_month_minor),
          numericCell(item.paid_and_advanced_in_month_minor),
          numericCell(item.paid_in_month_minor),
          numericCell(item.advanced_in_month_minor),
          numericCell(item.advance_offset_in_month_minor),
          numericCell(item.closing_payable_minor),
          numericCell(item.closing_advance_minor),
          textCell(overdueAlertLabel(item.overdue_entry_count, item.overdue_payable_minor)),
          numericCell(item.overdue_payable_minor),
          numericCell(item.overdue_entry_count),
          numericCell(item.in_month_entry_count),
          numericCell(item.tax_in_month_minor ?? "0"),
          numericCell(
            computeExportTotalCostString(
              item.obligations_in_month_minor,
              item.tax_in_month_minor,
              includeTax,
            ),
          ),
          numericCell(item.tax_paid_in_month_minor ?? "0"),
          numericCell(item.closing_unpaid_vat_minor ?? "0"),
          numericCell(item.closing_unpaid_tncn_minor ?? "0"),
        ]),
      );
    }

    const summarySheet = workbook.addWorksheet(VENDOR_FINANCE_MONTHLY_SUMMARY_SHEET_NAME);
    configureFrozenHeader(
      summarySheet,
      withTotalCostHeader(
        VENDOR_FINANCE_MONTHLY_SUMMARY_EXPORT_COLUMNS,
        includeTax,
        "total_cost_in_month_minor",
        "Tổng chi phí kỳ (Chưa thuế) (VND)",
      ),
    );
    appendSpecRows(
      summarySheet,
      report.project_accountant_summaries.map((item, idx) => [
        numericCell(idx + 1),
        textCell(item.project_id),
        textCell(item.project_display_name),
        textCell(CONTRACT_TYPE_EXPORT_LABELS[item.contract_type]),
        textCell(item.responsible_accountant_display_name),
        textCell(assignmentStatusLabel(item.is_currently_assigned)),
        numericCell(item.partner_count ?? item.vendor_count),
        numericCell(item.obligations_in_month_minor),
        numericCell(item.paid_and_advanced_in_month_minor),
        numericCell(item.paid_in_month_minor),
        numericCell(item.advanced_in_month_minor),
        numericCell(item.advance_offset_in_month_minor),
        numericCell(item.closing_payable_minor),
        numericCell(item.closing_advance_minor),
        textCell(overdueAlertLabel(item.overdue_entry_count, item.overdue_payable_minor)),
        numericCell(item.overdue_payable_minor ?? "0"),
        numericCell(item.overdue_entry_count ?? 0),
        numericCell(item.in_month_entry_count),
        numericCell(item.tax_in_month_minor ?? "0"),
        numericCell(
          computeExportTotalCostString(
            item.obligations_in_month_minor,
            item.tax_in_month_minor,
            includeTax,
          ),
        ),
        numericCell(item.tax_paid_in_month_minor ?? "0"),
        numericCell(item.closing_unpaid_vat_minor ?? "0"),
        numericCell(item.closing_unpaid_tncn_minor ?? "0"),
      ]),
    );
  }

  const detailSheet = workbook.addWorksheet(VENDOR_FINANCE_MONTHLY_DETAIL_SHEET_NAME);
  configureFrozenHeader(
    detailSheet,
    withTotalCostHeader(
      VENDOR_FINANCE_MONTHLY_DETAIL_EXPORT_COLUMNS,
      includeTax,
      "total_cost_in_month_minor",
      "Tổng chi phí kỳ (Chưa thuế) (VND)",
    ),
  );
  appendSpecRows(
    detailSheet,
    report.rows.map((row, idx) => [
      numericCell(idx + 1),
      textCell(row.project_id),
      textCell(row.project_display_name),
      textCell(row.responsible_accountant_display_name),
      textCell(assignmentStatusLabel(row.is_currently_assigned)),
      textCell(partnerKindLabel(row.partner_kind)),
      textCell(row.partner_id ?? row.vendor_id),
      textCell(row.partner_display_name ?? row.vendor_display_name),
      textCell(taxTypeLabel(row.tax_type)),
      textCell(CONTRACT_TYPE_EXPORT_LABELS[row.contract_type]),
      numericCell(row.balance_before_month_minor),
      numericCell(row.opening_payable_in_month_minor),
      numericCell(row.opening_advance_in_month_minor),
      numericCell(row.obligations_in_month_minor),
      numericCell(row.paid_and_advanced_in_month_minor),
      numericCell(row.paid_in_month_minor),
      numericCell(row.advanced_in_month_minor),
      numericCell(row.advance_offset_in_month_minor),
      numericCell(row.closing_balance_minor),
      textCell(CLOSING_DIRECTION_EXPORT_LABELS[row.closing_direction]),
      numericCell(row.closing_payable_minor),
      numericCell(row.closing_advance_minor),
      textCell(overdueAlertLabel(row.overdue_entry_count, row.overdue_payable_minor)),
      numericCell(row.overdue_payable_minor ?? "0"),
      numericCell(row.overdue_entry_count ?? 0),
      numericCell(row.in_month_entry_count),
      numericCell(row.tax_in_month_minor ?? "0"),
      numericCell(
        computeExportTotalCostString(
          row.obligations_in_month_minor,
          row.tax_in_month_minor,
          includeTax,
        ),
      ),
      numericCell(row.tax_paid_in_month_minor ?? "0"),
      numericCell(row.closing_unpaid_vat_minor ?? "0"),
      numericCell(row.closing_unpaid_tncn_minor ?? "0"),
    ]),
  );

  if ((report.period_tax_summaries?.length ?? 0) > 0) {
    const periodTaxSheet = workbook.addWorksheet(VENDOR_FINANCE_MONTHLY_PERIOD_TAX_SHEET_NAME);
    configureFrozenHeader(
      periodTaxSheet,
      withTotalCostHeader(
        VENDOR_FINANCE_MONTHLY_PERIOD_TAX_EXPORT_COLUMNS,
        includeTax,
        "total_cost_minor",
        "Tổng chi phí (Chưa thuế) (VND)",
      ),
    );
    appendSpecRows(
      periodTaxSheet,
      (report.period_tax_summaries ?? []).map((item, idx) => [
        numericCell(idx + 1),
        textCell(item.period_code ?? "—"),
        textCell(item.period_label),
        textCell(item.start_date),
        textCell(item.end_date),
        numericCell(item.base_obligations_minor),
        numericCell(item.tax_incurred_minor),
        numericCell(
          computeExportTotalCostString(
            item.base_obligations_minor,
            item.tax_incurred_minor,
            includeTax,
          ),
        ),
        numericCell(item.tax_paid_minor),
        numericCell(item.remaining_payable_minor),
        numericCell(item.unpaid_vat_minor),
        numericCell(item.unpaid_tncn_minor),
        numericCell(item.unpaid_tax_minor),
        numericCell(item.unpaid_tax_entry_count),
      ]),
    );
  }

  const hasNonProjectRows =
    (report.shared_advance_rows?.length ?? 0) > 0 ||
    report.legacy_unallocated_rows.length > 0 ||
    groupBy === "partner" ||
    groupBy === "project";
  if (hasNonProjectRows) {
    const nonProjectSheet = workbook.addWorksheet(VENDOR_FINANCE_MONTHLY_NON_PROJECT_SHEET_NAME);
    populateNonProjectAndReconciliationSheet(nonProjectSheet, report);
  }

  const buffer = await workbook.xlsx.writeBuffer({ useSharedStrings: true });
  return new Uint8Array(buffer);
}

/** Safe filename without PII or vendor names. */
export function vendorFinanceExportFilename(authorizationDate?: string | null): string {
  const safe =
    typeof authorizationDate === "string" && /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(authorizationDate)
      ? authorizationDate
      : new Date().toISOString().slice(0, 10);
  return `danh-sach-vendor-cong-no-${safe}.xlsx`;
}

/** Safe monthly/periodic report filename (`bao-cao-cong-no-vendor-<period>.xlsx`). */
export function vendorFinanceMonthlyReportExportFilename(periodSlug?: string | null): string {
  const safeSlug =
    typeof periodSlug === "string" && /^[a-zA-Z0-9._-]{1,64}$/.test(periodSlug)
      ? periodSlug
      : new Date().toISOString().slice(0, 7);
  return `bao-cao-cong-no-vendor-${safeSlug}.xlsx`;
}
