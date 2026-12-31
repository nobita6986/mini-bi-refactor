import type ExcelJS from "exceljs";
import {
  resolveBrandingIdentity,
  type OrgBrandingIdentity,
} from "../appearance/contract.ts";
import {
  buildStandardXlsxDownloadHeaders,
  neutralizeSpreadsheetCell,
} from "../export/spreadsheet-security.ts";

export const VENDOR_SETTLEMENT_SUMMARY_SHEET_NAME = "Tong_Hop_Vendor" as const;
export const VENDOR_SETTLEMENT_DETAIL_SHEET_NAME =
  "Chi_Tiet_NLD_Vendor" as const;
export const VENDOR_SETTLEMENT_DEFAULT_FILENAME =
  "quyet_toan_luong_vendor.xlsx" as const;
export const VENDOR_SETTLEMENT_HEADER_ROW = 4 as const;

export type VendorSettlementSummaryColumnKey =
  | "stt"
  | "vendor_code"
  | "vendor_name"
  | "worker_count"
  | "total_hours"
  | "gross_vendor_payroll_vnd"
  | "vendor_deduction_vnd"
  | "advance_and_weekly_paid_vnd"
  | "management_fee_profit_vnd"
  | "tax_pit_vat_vnd"
  | "net_vendor_payable_vnd";

export type VendorSettlementSummaryColumnDef = Readonly<{
  index: number;
  col: string;
  key: VendorSettlementSummaryColumnKey;
  header: string;
  width: number;
}>;

/** Exact 11 columns for Sheet 1 `Tong_Hop_Vendor`. */
export const VENDOR_SETTLEMENT_SUMMARY_COLUMNS: readonly VendorSettlementSummaryColumnDef[] =
  Object.freeze([
    { index: 1, col: "A", key: "stt", header: "STT", width: 6 },
    {
      index: 2,
      col: "B",
      key: "vendor_code",
      header: "Mã Vendor",
      width: 16,
    },
    {
      index: 3,
      col: "C",
      key: "vendor_name",
      header: "Tên Vendor",
      width: 26,
    },
    {
      index: 4,
      col: "D",
      key: "worker_count",
      header: "Số NLĐ",
      width: 10,
    },
    {
      index: 5,
      col: "E",
      key: "total_hours",
      header: "Tổng giờ",
      width: 13,
    },
    {
      index: 6,
      col: "F",
      key: "gross_vendor_payroll_vnd",
      header: "Tổng LCN Vendor",
      width: 18,
    },
    {
      index: 7,
      col: "G",
      key: "vendor_deduction_vnd",
      header: "Trừ đồ/Phạt Vendor",
      width: 18,
    },
    {
      index: 8,
      col: "H",
      key: "advance_and_weekly_paid_vnd",
      header: "Đã tạm ứng/Lương tuần",
      width: 20,
    },
    {
      index: 9,
      col: "I",
      key: "management_fee_profit_vnd",
      header: "Lợi nhuận/Phí quản lý",
      width: 20,
    },
    {
      index: 10,
      col: "J",
      key: "tax_pit_vat_vnd",
      header: "Thuế TNCN/VAT",
      width: 17,
    },
    {
      index: 11,
      col: "K",
      key: "net_vendor_payable_vnd",
      header: "Thực thanh toán Vendor",
      width: 21,
    },
  ]);

export const VENDOR_SETTLEMENT_DETAIL_COLUMNS = Object.freeze([
  { index: 1, col: "A", header: "STT", width: 6 },
  { index: 2, col: "B", header: "Mã Vendor", width: 15 },
  { index: 3, col: "C", header: "Tên Vendor", width: 24 },
  { index: 4, col: "D", header: "Mã NLĐ", width: 14 },
  { index: 5, col: "E", header: "Mã NV", width: 14 },
  { index: 6, col: "F", header: "Họ tên", width: 24 },
  { index: 7, col: "G", header: "Tổng giờ", width: 12 },
  { index: 8, col: "H", header: "Tổng lương (LCN)", width: 17 },
  { index: 9, col: "I", header: "Trừ đồ/Phạt Vendor", width: 17 },
  { index: 10, col: "J", header: "Đã ứng/Lương tuần", width: 18 },
  { index: 11, col: "K", header: "Thực nhận NLĐ", width: 17 },
  { index: 12, col: "L", header: "Chi tiết mục trừ Vendor", width: 32 },
  { index: 13, col: "M", header: "Ghi chú", width: 24 },
] as const);

export type VendorSettlementDeductionItemInput = {
  item_type?: string | null;
  item_label?: string | null;
  amount_vnd: number | string;
  note?: string | null;
};

export type VendorSettlementWorkerRowInput = {
  vendor_id?: string | null;
  vendor_code?: string | null;
  vendor_name?: string | null;
  worker_code?: string | null;
  employee_code?: string | null;
  worker_name: string;
  total_hours?: number | string | null;
  gross_income_vnd?: number | string | null;
  vendor_deduction_vnd?: number | string | null;
  advance_deduction_vnd?: number | string | null;
  weekly_paid_total_vnd?: number | string | null;
  advance_and_weekly_paid_vnd?: number | string | null;
  net_pay_vnd?: number | string | null;
  deduction_items?: readonly VendorSettlementDeductionItemInput[] | null;
  note?: string | null;
};

export type VendorSettlementSummaryInput = {
  vendor_id?: string | null;
  vendor_code?: string | null;
  vendor_name: string;
  worker_count?: number | string | null;
  total_hours?: number | string | null;
  gross_vendor_payroll_vnd?: number | string | null;
  vendor_deduction_vnd?: number | string | null;
  advance_and_weekly_paid_vnd?: number | string | null;
  management_fee_profit_vnd?: number | string | null;
  tax_pit_vat_vnd?: number | string | null;
  net_vendor_payable_vnd?: number | string | null;
};

export type VendorSettlementXlsxInput = {
  project_id: string;
  project_name?: string | null;
  period_month?: string | null;
  period_code?: string | null;
  period_label?: string | null;
  vendors?: readonly VendorSettlementSummaryInput[] | null;
  rows?: readonly VendorSettlementWorkerRowInput[] | null;
};

export type NormalizedVendorSummaryRow = {
  stt: number;
  vendor_key: string;
  vendor_code: string;
  vendor_name: string;
  worker_count: number;
  total_hours: number;
  gross_vendor_payroll_vnd: number;
  vendor_deduction_vnd: number;
  advance_and_weekly_paid_vnd: number;
  management_fee_profit_vnd: number;
  tax_pit_vat_vnd: number;
  net_vendor_payable_vnd: number;
};

export type NormalizedVendorDetailRow = {
  stt: number;
  vendor_key: string;
  vendor_code: string;
  vendor_name: string;
  worker_code: string;
  employee_code: string;
  worker_name: string;
  total_hours: number;
  gross_income_vnd: number;
  vendor_deduction_vnd: number;
  advance_and_weekly_paid_vnd: number;
  net_pay_vnd: number;
  deduction_items_text: string;
  note: string;
};

export type NormalizedVendorSettlement = {
  vendors: NormalizedVendorSummaryRow[];
  detailRowsByVendor: Map<string, NormalizedVendorDetailRow[]>;
  allDetailRows: NormalizedVendorDetailRow[];
  totals: {
    vendor_count: number;
    worker_count: number;
    total_hours: number;
    gross_vendor_payroll_vnd: number;
    vendor_deduction_vnd: number;
    advance_and_weekly_paid_vnd: number;
    management_fee_profit_vnd: number;
    tax_pit_vat_vnd: number;
    net_vendor_payable_vnd: number;
    detail_net_pay_vnd: number;
  };
};

const DEDUCTION_TYPE_LABELS: Readonly<Record<string, string>> = Object.freeze({
  UNIFORM: "Đồng phục",
  IC_CARD: "Thẻ IC",
  LOCKER_KEY: "Chìa khóa tủ",
  UNDER_3_DAYS_PENALTY: "Phạt dưới 3 công",
  LATE_EARLY: "Đi muộn/về sớm",
  OTHER: "Khấu trừ khác",
});

const HEADER_FILL_ARGB = "FFE2E8F0";
const GROUP_SUBTOTAL_FILL_ARGB = "FFEFF6FF";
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
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : null;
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

function resolveVendorKey(
  vendorId?: string | null,
  vendorCode?: string | null,
  vendorName?: string | null,
): string {
  const id = cleanText(vendorId);
  if (id) return id.toLowerCase();
  const code = cleanText(vendorCode);
  if (code) return code.toLowerCase();
  const name = cleanText(vendorName);
  if (name) return name.toLowerCase();
  return "unassigned_vendor";
}

function formatDeductionItemsSummary(
  items?: readonly VendorSettlementDeductionItemInput[] | null,
): { text: string; sumVnd: number } {
  if (!Array.isArray(items) || items.length === 0) {
    return { text: "", sumVnd: 0 };
  }
  const parts: string[] = [];
  let sumVnd = 0;
  for (const item of items) {
    const amt = roundVnd(item.amount_vnd);
    sumVnd += amt;
    const rawType = cleanText(item.item_type).toUpperCase();
    const label =
      cleanText(item.item_label) ||
      DEDUCTION_TYPE_LABELS[rawType] ||
      (rawType || "Khấu trừ");
    const note = cleanText(item.note);
    const amtStr = amt.toLocaleString("en-US");
    parts.push(note ? `${label}: ${amtStr} (${note})` : `${label}: ${amtStr}`);
  }
  return { text: parts.join("; "), sumVnd };
}

export function normalizeVendorSettlement(
  input: VendorSettlementXlsxInput,
): NormalizedVendorSettlement {
  const detailRowsByVendor = new Map<string, NormalizedVendorDetailRow[]>();
  const vendorMetaFromDetails = new Map<
    string,
    { vendor_code: string; vendor_name: string }
  >();

  // Group worker detail rows by vendor
  for (const raw of input.rows ?? []) {
    const vendorKey = resolveVendorKey(
      raw.vendor_id,
      raw.vendor_code,
      raw.vendor_name,
    );
    const vendorCode =
      cleanText(raw.vendor_code) || cleanText(raw.vendor_id) || "VENDOR";
    const vendorName =
      cleanText(raw.vendor_name) || vendorCode || "Vendor chưa định danh";

    if (!vendorMetaFromDetails.has(vendorKey)) {
      vendorMetaFromDetails.set(vendorKey, {
        vendor_code: vendorCode,
        vendor_name: vendorName,
      });
    }

    const { text: itemsText, sumVnd: itemsSum } = formatDeductionItemsSummary(
      raw.deduction_items,
    );
    const explicitVendorDed = toFiniteNumber(raw.vendor_deduction_vnd);
    const vendorDed =
      explicitVendorDed !== null ? Math.round(explicitVendorDed) : itemsSum;

    const explicitAdvWeekly = toFiniteNumber(raw.advance_and_weekly_paid_vnd);
    const advWeekly =
      explicitAdvWeekly !== null
        ? Math.round(explicitAdvWeekly)
        : roundVnd(raw.advance_deduction_vnd) +
          roundVnd(raw.weekly_paid_total_vnd);

    const grossVnd = roundVnd(raw.gross_income_vnd);
    const explicitNet = toFiniteNumber(raw.net_pay_vnd);
    const netPay =
      explicitNet !== null
        ? Math.round(explicitNet)
        : grossVnd - vendorDed - advWeekly;

    const bucket = detailRowsByVendor.get(vendorKey) ?? [];
    bucket.push({
      stt: 0, // assigned after sorting/grouping
      vendor_key: vendorKey,
      vendor_code: vendorCode,
      vendor_name: vendorName,
      worker_code: cleanText(raw.worker_code),
      employee_code: cleanText(raw.employee_code),
      worker_name: cleanText(raw.worker_name),
      total_hours: roundHours(raw.total_hours),
      gross_income_vnd: grossVnd,
      vendor_deduction_vnd: vendorDed,
      advance_and_weekly_paid_vnd: advWeekly,
      net_pay_vnd: netPay,
      deduction_items_text: itemsText,
      note: cleanText(raw.note),
    });
    detailRowsByVendor.set(vendorKey, bucket);
  }

  // Build vendor summaries from explicit `input.vendors`, or derive from grouped detail rows
  const vendors: NormalizedVendorSummaryRow[] = [];
  const seenVendorKeys = new Set<string>();

  for (const rawVendor of input.vendors ?? []) {
    const vendorKey = resolveVendorKey(
      rawVendor.vendor_id,
      rawVendor.vendor_code,
      rawVendor.vendor_name,
    );
    seenVendorKeys.add(vendorKey);
    const groupedDetails = detailRowsByVendor.get(vendorKey) ?? [];

    const detailWorkerCount = groupedDetails.length;
    const detailHours = groupedDetails.reduce((s, r) => s + r.total_hours, 0);
    const detailGross = groupedDetails.reduce(
      (s, r) => s + r.gross_income_vnd,
      0,
    );
    const detailDed = groupedDetails.reduce(
      (s, r) => s + r.vendor_deduction_vnd,
      0,
    );
    const detailAdvWeekly = groupedDetails.reduce(
      (s, r) => s + r.advance_and_weekly_paid_vnd,
      0,
    );

    const workerCount =
      toFiniteNumber(rawVendor.worker_count) !== null
        ? Math.max(0, Math.trunc(toFiniteNumber(rawVendor.worker_count)!))
        : detailWorkerCount;
    const totalHours =
      toFiniteNumber(rawVendor.total_hours) !== null
        ? roundHours(rawVendor.total_hours)
        : roundHours(detailHours);
    const grossVendorPayroll =
      toFiniteNumber(rawVendor.gross_vendor_payroll_vnd) !== null
        ? roundVnd(rawVendor.gross_vendor_payroll_vnd)
        : detailGross;
    const vendorDed =
      toFiniteNumber(rawVendor.vendor_deduction_vnd) !== null
        ? roundVnd(rawVendor.vendor_deduction_vnd)
        : detailDed;
    const advWeekly =
      toFiniteNumber(rawVendor.advance_and_weekly_paid_vnd) !== null
        ? roundVnd(rawVendor.advance_and_weekly_paid_vnd)
        : detailAdvWeekly;
    const mgmtFeeProfit = roundVnd(rawVendor.management_fee_profit_vnd);
    const taxPitVat = roundVnd(rawVendor.tax_pit_vat_vnd);
    const explicitNetPayable = toFiniteNumber(rawVendor.net_vendor_payable_vnd);
    const netVendorPayable =
      explicitNetPayable !== null
        ? Math.round(explicitNetPayable)
        : grossVendorPayroll -
          vendorDed -
          advWeekly +
          mgmtFeeProfit -
          taxPitVat;

    vendors.push({
      stt: vendors.length + 1,
      vendor_key: vendorKey,
      vendor_code:
        cleanText(rawVendor.vendor_code) ||
        cleanText(rawVendor.vendor_id) ||
        vendorMetaFromDetails.get(vendorKey)?.vendor_code ||
        "VENDOR",
      vendor_name: cleanText(rawVendor.vendor_name),
      worker_count: workerCount,
      total_hours: totalHours,
      gross_vendor_payroll_vnd: grossVendorPayroll,
      vendor_deduction_vnd: vendorDed,
      advance_and_weekly_paid_vnd: advWeekly,
      management_fee_profit_vnd: mgmtFeeProfit,
      tax_pit_vat_vnd: taxPitVat,
      net_vendor_payable_vnd: netVendorPayable,
    });
  }

  // Append any vendors that appeared only in `input.rows`
  for (const [vendorKey, groupedDetails] of detailRowsByVendor.entries()) {
    if (seenVendorKeys.has(vendorKey)) continue;
    const meta = vendorMetaFromDetails.get(vendorKey)!;
    const totalHours = roundHours(
      groupedDetails.reduce((s, r) => s + r.total_hours, 0),
    );
    const grossVendorPayroll = groupedDetails.reduce(
      (s, r) => s + r.gross_income_vnd,
      0,
    );
    const vendorDed = groupedDetails.reduce(
      (s, r) => s + r.vendor_deduction_vnd,
      0,
    );
    const advWeekly = groupedDetails.reduce(
      (s, r) => s + r.advance_and_weekly_paid_vnd,
      0,
    );
    const netVendorPayable = grossVendorPayroll - vendorDed - advWeekly;

    vendors.push({
      stt: vendors.length + 1,
      vendor_key: vendorKey,
      vendor_code: meta.vendor_code,
      vendor_name: meta.vendor_name,
      worker_count: groupedDetails.length,
      total_hours: totalHours,
      gross_vendor_payroll_vnd: grossVendorPayroll,
      vendor_deduction_vnd: vendorDed,
      advance_and_weekly_paid_vnd: advWeekly,
      management_fee_profit_vnd: 0,
      tax_pit_vat_vnd: 0,
      net_vendor_payable_vnd: netVendorPayable,
    });
  }

  // Number all detail rows sequentially in vendor order
  const allDetailRows: NormalizedVendorDetailRow[] = [];
  for (const v of vendors) {
    const grouped = detailRowsByVendor.get(v.vendor_key) ?? [];
    for (const d of grouped) {
      d.stt = allDetailRows.length + 1;
      allDetailRows.push(d);
    }
  }

  const totals = {
    vendor_count: vendors.length,
    worker_count: vendors.reduce((s, v) => s + v.worker_count, 0),
    total_hours: roundHours(vendors.reduce((s, v) => s + v.total_hours, 0)),
    gross_vendor_payroll_vnd: vendors.reduce(
      (s, v) => s + v.gross_vendor_payroll_vnd,
      0,
    ),
    vendor_deduction_vnd: vendors.reduce(
      (s, v) => s + v.vendor_deduction_vnd,
      0,
    ),
    advance_and_weekly_paid_vnd: vendors.reduce(
      (s, v) => s + v.advance_and_weekly_paid_vnd,
      0,
    ),
    management_fee_profit_vnd: vendors.reduce(
      (s, v) => s + v.management_fee_profit_vnd,
      0,
    ),
    tax_pit_vat_vnd: vendors.reduce((s, v) => s + v.tax_pit_vat_vnd, 0),
    net_vendor_payable_vnd: vendors.reduce(
      (s, v) => s + v.net_vendor_payable_vnd,
      0,
    ),
    detail_net_pay_vnd: allDetailRows.reduce((s, r) => s + r.net_pay_vnd, 0),
  };

  return {
    vendors,
    detailRowsByVendor,
    allDetailRows,
    totals,
  };
}

export function buildVendorSettlementFilename(
  input?: Partial<
    Pick<VendorSettlementXlsxInput, "project_id" | "period_month" | "period_code">
  > | null,
): string {
  if (!input) return VENDOR_SETTLEMENT_DEFAULT_FILENAME;
  const parts = ["quyet_toan_luong_vendor"];
  if (input.project_id) {
    parts.push(sanitizeAsciiSegment(input.project_id, "du_an"));
  }
  const periodToken =
    cleanText(input.period_month) || cleanText(input.period_code);
  if (periodToken) {
    parts.push(sanitizeAsciiSegment(periodToken, "ky"));
  }
  return `${parts.join("_")}.xlsx`;
}

export function buildVendorSettlementDownloadHeaders(
  byteLength: number,
  filename: string = VENDOR_SETTLEMENT_DEFAULT_FILENAME,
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

export async function buildVendorSettlementXlsx(
  input: VendorSettlementXlsxInput,
  branding: Partial<OrgBrandingIdentity> | null = null,
): Promise<Uint8Array> {
  const { brandName, companyLegalName } = resolveBrandingIdentity(branding);
  const excel = await loadExcelJs();
  const workbook = new excel.Workbook();
  workbook.creator = `${brandName} BI`;
  workbook.created = new Date();

  const normalized = normalizeVendorSettlement(input);
  const projectDisplay =
    cleanText(input.project_name) || cleanText(input.project_id) || "Dự án";
  const periodDisplay =
    cleanText(input.period_label) ||
    cleanText(input.period_month) ||
    cleanText(input.period_code) ||
    "Kỳ lương";

  // -------------------------------------------------------------------------
  // Sheet 1: Tong_Hop_Vendor
  // -------------------------------------------------------------------------
  const summarySheet = workbook.addWorksheet(
    VENDOR_SETTLEMENT_SUMMARY_SHEET_NAME,
    {
      pageSetup: {
        paperSize: 9,
        orientation: "landscape",
        fitToPage: true,
        fitToWidth: 1,
        fitToHeight: 0,
        printTitlesRow: `${VENDOR_SETTLEMENT_HEADER_ROW}:${VENDOR_SETTLEMENT_HEADER_ROW}`,
      },
    },
  );

  for (const colDef of VENDOR_SETTLEMENT_SUMMARY_COLUMNS) {
    summarySheet.getColumn(colDef.index).width = colDef.width;
  }

  summarySheet.mergeCells("A1:F1");
  summarySheet.mergeCells("G1:K1");
  const s1 = summarySheet.getRow(1);
  s1.height = 18;
  s1.getCell(1).value = neutralizeSpreadsheetCell(
    companyLegalName.toLocaleUpperCase("vi-VN"),
  );
  s1.getCell(1).font = {
    name: "Arial",
    size: 10,
    bold: true,
    color: { argb: TEXT_DARK_ARGB },
  };
  s1.getCell(7).value = neutralizeSpreadsheetCell(
    `Hệ thống ${brandName} BI · Quyết toán Vendor`,
  );
  s1.getCell(7).font = {
    name: "Arial",
    size: 9,
    italic: true,
    color: { argb: TEXT_MUTED_ARGB },
  };
  s1.getCell(7).alignment = { vertical: "middle", horizontal: "right" };

  summarySheet.mergeCells("A2:K2");
  const s2 = summarySheet.getRow(2);
  s2.height = 24;
  s2.getCell(1).value = neutralizeSpreadsheetCell(
    `TỔNG HỢP QUYẾT TOÁN VENDOR — ${projectDisplay.toLocaleUpperCase("vi-VN")} — ${periodDisplay.toLocaleUpperCase("vi-VN")}`,
  );
  s2.getCell(1).font = {
    name: "Arial",
    size: 12.5,
    bold: true,
    color: { argb: TEXT_DARK_ARGB },
  };
  s2.getCell(1).alignment = { vertical: "middle", horizontal: "center" };

  summarySheet.mergeCells("A3:K3");
  const s3 = summarySheet.getRow(3);
  s3.height = 18;
  s3.getCell(1).value = neutralizeSpreadsheetCell(
    `Mã dự án: ${input.project_id} · Số Vendor: ${normalized.totals.vendor_count} · Tổng NLĐ Vendor: ${normalized.totals.worker_count}`,
  );
  s3.getCell(1).font = {
    name: "Arial",
    size: 9,
    italic: true,
    color: { argb: TEXT_MUTED_ARGB },
  };
  s3.getCell(1).alignment = { vertical: "middle", horizontal: "center" };

  const sHeader = summarySheet.getRow(VENDOR_SETTLEMENT_HEADER_ROW);
  sHeader.height = 30;
  for (const colDef of VENDOR_SETTLEMENT_SUMMARY_COLUMNS) {
    const cell = sHeader.getCell(colDef.index);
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

  summarySheet.views = [
    { state: "frozen", ySplit: VENDOR_SETTLEMENT_HEADER_ROW },
  ];

  let sRowNum = VENDOR_SETTLEMENT_HEADER_ROW + 1;
  for (const v of normalized.vendors) {
    const er = summarySheet.getRow(sRowNum);
    er.height = 22;

    er.getCell(1).value = v.stt;
    er.getCell(2).value = neutralizeSpreadsheetCell(v.vendor_code);
    er.getCell(3).value = neutralizeSpreadsheetCell(v.vendor_name);
    er.getCell(4).value = v.worker_count;
    er.getCell(5).value = v.total_hours;
    er.getCell(6).value = v.gross_vendor_payroll_vnd;
    er.getCell(7).value = v.vendor_deduction_vnd;
    er.getCell(8).value = v.advance_and_weekly_paid_vnd;
    er.getCell(9).value = v.management_fee_profit_vnd;
    er.getCell(10).value = v.tax_pit_vat_vnd;
    er.getCell(11).value = v.net_vendor_payable_vnd;

    for (let c = 1; c <= 11; c += 1) {
      const cell = er.getCell(c);
      applyThinBorder(cell);
      cell.font = {
        name: "Arial",
        size: 9.5,
        bold: c === 11,
        color: { argb: TEXT_DARK_ARGB },
      };
      cell.alignment = {
        vertical: "middle",
        horizontal: c === 1 ? "center" : c >= 4 ? "right" : "left",
      };
    }

    er.getCell(2).numFmt = "@";
    er.getCell(3).numFmt = "@";
    er.getCell(4).numFmt = "#,##0";
    er.getCell(5).numFmt = "#,##0.##";
    for (const moneyCol of [6, 7, 8, 9, 10, 11]) {
      er.getCell(moneyCol).numFmt = "#,##0";
    }
    sRowNum += 1;
  }

  // Summary TỔNG CỘNG row
  summarySheet.mergeCells(`A${sRowNum}:C${sRowNum}`);
  const sTotal = summarySheet.getRow(sRowNum);
  sTotal.height = 24;
  sTotal.getCell(1).value = neutralizeSpreadsheetCell(
    `TỔNG CỘNG (${normalized.totals.vendor_count} Vendor)`,
  );
  sTotal.getCell(4).value = normalized.totals.worker_count;
  sTotal.getCell(5).value = normalized.totals.total_hours;
  sTotal.getCell(6).value = normalized.totals.gross_vendor_payroll_vnd;
  sTotal.getCell(7).value = normalized.totals.vendor_deduction_vnd;
  sTotal.getCell(8).value = normalized.totals.advance_and_weekly_paid_vnd;
  sTotal.getCell(9).value = normalized.totals.management_fee_profit_vnd;
  sTotal.getCell(10).value = normalized.totals.tax_pit_vat_vnd;
  sTotal.getCell(11).value = normalized.totals.net_vendor_payable_vnd;

  for (let c = 1; c <= 11; c += 1) {
    const cell = sTotal.getCell(c);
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
      horizontal: c === 1 ? "center" : c >= 4 ? "right" : "left",
    };
  }
  sTotal.getCell(4).numFmt = "#,##0";
  sTotal.getCell(5).numFmt = "#,##0.##";
  for (const moneyCol of [6, 7, 8, 9, 10, 11]) {
    sTotal.getCell(moneyCol).numFmt = "#,##0";
  }

  // -------------------------------------------------------------------------
  // Sheet 2: Chi_Tiet_NLD_Vendor (grouped by Vendor + per-Vendor subtotals)
  // -------------------------------------------------------------------------
  const detailSheet = workbook.addWorksheet(
    VENDOR_SETTLEMENT_DETAIL_SHEET_NAME,
    {
      pageSetup: {
        paperSize: 9,
        orientation: "landscape",
        fitToPage: true,
        fitToWidth: 1,
        fitToHeight: 0,
        printTitlesRow: `${VENDOR_SETTLEMENT_HEADER_ROW}:${VENDOR_SETTLEMENT_HEADER_ROW}`,
      },
    },
  );

  for (const colDef of VENDOR_SETTLEMENT_DETAIL_COLUMNS) {
    detailSheet.getColumn(colDef.index).width = colDef.width;
  }

  detailSheet.mergeCells("A1:G1");
  detailSheet.mergeCells("H1:M1");
  const d1 = detailSheet.getRow(1);
  d1.height = 18;
  d1.getCell(1).value = neutralizeSpreadsheetCell(
    companyLegalName.toLocaleUpperCase("vi-VN"),
  );
  d1.getCell(1).font = {
    name: "Arial",
    size: 10,
    bold: true,
    color: { argb: TEXT_DARK_ARGB },
  };
  d1.getCell(8).value = neutralizeSpreadsheetCell(
    `Hệ thống ${brandName} BI · Chi tiết NLĐ theo Vendor`,
  );
  d1.getCell(8).font = {
    name: "Arial",
    size: 9,
    italic: true,
    color: { argb: TEXT_MUTED_ARGB },
  };
  d1.getCell(8).alignment = { vertical: "middle", horizontal: "right" };

  detailSheet.mergeCells("A2:M2");
  const d2 = detailSheet.getRow(2);
  d2.height = 24;
  d2.getCell(1).value = neutralizeSpreadsheetCell(
    `CHI TIẾT LƯƠNG & KHẤU TRỪ NLĐ VENDOR — ${projectDisplay.toLocaleUpperCase("vi-VN")} — ${periodDisplay.toLocaleUpperCase("vi-VN")}`,
  );
  d2.getCell(1).font = {
    name: "Arial",
    size: 12.5,
    bold: true,
    color: { argb: TEXT_DARK_ARGB },
  };
  d2.getCell(1).alignment = { vertical: "middle", horizontal: "center" };

  detailSheet.mergeCells("A3:M3");
  const d3 = detailSheet.getRow(3);
  d3.height = 18;
  d3.getCell(1).value = neutralizeSpreadsheetCell(
    `Phân nhóm theo từng Vendor · Tổng ${normalized.allDetailRows.length} NLĐ chi tiết`,
  );
  d3.getCell(1).font = {
    name: "Arial",
    size: 9,
    italic: true,
    color: { argb: TEXT_MUTED_ARGB },
  };
  d3.getCell(1).alignment = { vertical: "middle", horizontal: "center" };

  const dHeader = detailSheet.getRow(VENDOR_SETTLEMENT_HEADER_ROW);
  dHeader.height = 30;
  for (const colDef of VENDOR_SETTLEMENT_DETAIL_COLUMNS) {
    const cell = dHeader.getCell(colDef.index);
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

  detailSheet.views = [
    { state: "frozen", ySplit: VENDOR_SETTLEMENT_HEADER_ROW },
  ];

  let dRowNum = VENDOR_SETTLEMENT_HEADER_ROW + 1;
  let grandDetailHours = 0;
  let grandDetailGross = 0;
  let grandDetailVendorDed = 0;
  let grandDetailAdvWeekly = 0;
  let grandDetailNet = 0;

  for (const vendor of normalized.vendors) {
    const groupRows = normalized.detailRowsByVendor.get(vendor.vendor_key) ?? [];
    if (groupRows.length === 0) continue;

    let grpHours = 0;
    let grpGross = 0;
    let grpDed = 0;
    let grpAdvWeekly = 0;
    let grpNet = 0;

    for (const r of groupRows) {
      const er = detailSheet.getRow(dRowNum);
      er.height = 22;

      er.getCell(1).value = r.stt;
      er.getCell(2).value = neutralizeSpreadsheetCell(r.vendor_code);
      er.getCell(3).value = neutralizeSpreadsheetCell(r.vendor_name);
      er.getCell(4).value = neutralizeSpreadsheetCell(r.worker_code);
      er.getCell(5).value = neutralizeSpreadsheetCell(r.employee_code);
      er.getCell(6).value = neutralizeSpreadsheetCell(r.worker_name);
      er.getCell(7).value = r.total_hours;
      er.getCell(8).value = r.gross_income_vnd;
      er.getCell(9).value = r.vendor_deduction_vnd;
      er.getCell(10).value = r.advance_and_weekly_paid_vnd;
      er.getCell(11).value = r.net_pay_vnd;
      er.getCell(12).value = neutralizeSpreadsheetCell(r.deduction_items_text);
      er.getCell(13).value = neutralizeSpreadsheetCell(r.note);

      for (let c = 1; c <= 13; c += 1) {
        const cell = er.getCell(c);
        applyThinBorder(cell);
        cell.font = {
          name: "Arial",
          size: 9.5,
          bold: c === 11,
          color: { argb: TEXT_DARK_ARGB },
        };
        cell.alignment = {
          vertical: "middle",
          horizontal: c === 1 ? "center" : c >= 7 && c <= 11 ? "right" : "left",
          wrapText: c === 12 || c === 13,
        };
      }
      for (const textCol of [2, 3, 4, 5, 6, 12, 13]) {
        er.getCell(textCol).numFmt = "@";
      }
      er.getCell(7).numFmt = "#,##0.##";
      for (const moneyCol of [8, 9, 10, 11]) {
        er.getCell(moneyCol).numFmt = "#,##0";
      }

      grpHours = roundHours(grpHours + r.total_hours);
      grpGross += r.gross_income_vnd;
      grpDed += r.vendor_deduction_vnd;
      grpAdvWeekly += r.advance_and_weekly_paid_vnd;
      grpNet += r.net_pay_vnd;

      dRowNum += 1;
    }

    grandDetailHours = roundHours(grandDetailHours + grpHours);
    grandDetailGross += grpGross;
    grandDetailVendorDed += grpDed;
    grandDetailAdvWeekly += grpAdvWeekly;
    grandDetailNet += grpNet;

    // Vendor group subtotal row
    detailSheet.mergeCells(`A${dRowNum}:F${dRowNum}`);
    const subRow = detailSheet.getRow(dRowNum);
    subRow.height = 22;
    subRow.getCell(1).value = neutralizeSpreadsheetCell(
      `Cộng nhóm Vendor: ${vendor.vendor_name} (${groupRows.length} NLĐ)`,
    );
    subRow.getCell(7).value = grpHours;
    subRow.getCell(8).value = grpGross;
    subRow.getCell(9).value = grpDed;
    subRow.getCell(10).value = grpAdvWeekly;
    subRow.getCell(11).value = grpNet;
    subRow.getCell(12).value = "";
    subRow.getCell(13).value = "";

    for (let c = 1; c <= 13; c += 1) {
      const cell = subRow.getCell(c);
      applyThinBorder(cell);
      cell.font = {
        name: "Arial",
        size: 9.5,
        bold: true,
        color: { argb: TEXT_DARK_ARGB },
      };
      cell.fill = {
        type: "pattern",
        pattern: "solid",
        fgColor: { argb: GROUP_SUBTOTAL_FILL_ARGB },
      };
      cell.alignment = {
        vertical: "middle",
        horizontal: c === 1 ? "left" : c >= 7 && c <= 11 ? "right" : "left",
      };
    }
    subRow.getCell(7).numFmt = "#,##0.##";
    for (const moneyCol of [8, 9, 10, 11]) {
      subRow.getCell(moneyCol).numFmt = "#,##0";
    }
    dRowNum += 1;
  }

  // Detail grand TỔNG CỘNG row
  detailSheet.mergeCells(`A${dRowNum}:F${dRowNum}`);
  const dTotal = detailSheet.getRow(dRowNum);
  dTotal.height = 24;
  dTotal.getCell(1).value = neutralizeSpreadsheetCell(
    `TỔNG CỘNG CHI TIẾT (${normalized.allDetailRows.length} NLĐ)`,
  );
  dTotal.getCell(7).value = grandDetailHours;
  dTotal.getCell(8).value = grandDetailGross;
  dTotal.getCell(9).value = grandDetailVendorDed;
  dTotal.getCell(10).value = grandDetailAdvWeekly;
  dTotal.getCell(11).value = grandDetailNet;
  dTotal.getCell(12).value = "";
  dTotal.getCell(13).value = "";

  for (let c = 1; c <= 13; c += 1) {
    const cell = dTotal.getCell(c);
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
      horizontal: c === 1 ? "center" : c >= 7 && c <= 11 ? "right" : "left",
    };
  }
  dTotal.getCell(7).numFmt = "#,##0.##";
  for (const moneyCol of [8, 9, 10, 11]) {
    dTotal.getCell(moneyCol).numFmt = "#,##0";
  }

  const buffer = await workbook.xlsx.writeBuffer({ useSharedStrings: true });
  return new Uint8Array(buffer);
}
