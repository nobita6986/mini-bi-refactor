import type ExcelJS from "exceljs";
import {
  resolveBrandingIdentity,
  type OrgBrandingIdentity,
} from "../appearance/contract.ts";
import {
  buildStandardXlsxDownloadHeaders,
  neutralizeSpreadsheetCell,
} from "../export/spreadsheet-security.ts";
import { normalizePayrollAliasKey } from "./contract.ts";

export const PAYSLIP_TEMPLATE_FILENAME = "payroll_payslip_template_v1.xlsx" as const;
export const PAYSLIP_TEMPLATE_SHEET_NAME = "Bang_Luong_Du_An" as const;
export const PAYSLIP_TEMPLATE_GUIDE_SHEET_NAME = "Huong_Dan" as const;
export const PAYSLIP_SCHEMA_VERSION = "payslip_v1" as const;
export const PAYSLIP_MAX_IMPORT_XLSX_BYTES = 10 * 1024 * 1024;
const MAX_SCANNED_ROWS = 5_000;
const HEADER_SCAN_ROWS = 15;

export type PayslipTemplateColumnKey =
  | "stt"
  | "worker_code"
  | "worker_name"
  | "total_workdays"
  | "base_salary_vnd"
  | "overtime_salary_vnd"
  | "allowance_bonus_vnd"
  | "gross_income_vnd"
  | "system_advance_total_vnd"
  | "system_advance_breakdown"
  | "imported_advance_deduction_vnd"
  | "other_deduction_vnd"
  | "net_pay_vnd"
  | "note";

export type PayslipTemplateColumnDef = Readonly<{
  index: number;
  col: "A" | "B" | "C" | "D" | "E" | "F" | "G" | "H" | "I" | "J" | "K" | "L" | "M" | "N";
  key: PayslipTemplateColumnKey;
  header: string;
  required: boolean;
  aliases: readonly string[];
}>;

export const PAYSLIP_TEMPLATE_COLUMNS: readonly PayslipTemplateColumnDef[] = Object.freeze([
  {
    index: 1,
    col: "A",
    key: "stt",
    header: "STT",
    required: false,
    aliases: ["stt", "so thu tu", "no"],
  },
  {
    index: 2,
    col: "B",
    key: "worker_code",
    header: "Mã NLĐ",
    required: true,
    aliases: ["ma nld", "ma cong nhan", "ma nhan vien", "worker code", "employee code"],
  },
  {
    index: 3,
    col: "C",
    key: "worker_name",
    header: "Họ tên NLĐ",
    required: true,
    aliases: ["ho ten nld", "ho va ten", "ho ten", "ho ten cong nhan", "worker name"],
  },
  {
    index: 4,
    col: "D",
    key: "total_workdays",
    header: "Tổng công",
    required: false,
    aliases: ["tong cong", "total workdays", "so cong"],
  },
  {
    index: 5,
    col: "E",
    key: "base_salary_vnd",
    header: "Lương cơ bản (VNĐ)",
    required: false,
    aliases: ["luong co ban vnd", "luong co ban", "base salary", "base salary vnd"],
  },
  {
    index: 6,
    col: "F",
    key: "overtime_salary_vnd",
    header: "Lương tăng ca (VNĐ)",
    required: false,
    aliases: ["luong tang ca vnd", "luong tang ca", "tang ca", "overtime salary", "overtime salary vnd"],
  },
  {
    index: 7,
    col: "G",
    key: "allowance_bonus_vnd",
    header: "Phụ cấp & Thưởng (VNĐ)",
    required: false,
    aliases: ["phu cap thuong vnd", "phu cap thuong", "phu cap", "allowance bonus", "allowance bonus vnd"],
  },
  {
    index: 8,
    col: "H",
    key: "gross_income_vnd",
    header: "Tổng thu nhập (VNĐ)",
    required: false,
    aliases: ["tong thu nhap vnd", "tong thu nhap", "gross income", "gross income vnd"],
  },
  {
    index: 9,
    col: "I",
    key: "system_advance_total_vnd",
    header: "Đã ứng lương BI (VNĐ)",
    required: false,
    aliases: ["da ung luong bi vnd", "da ung luong bi", "ung luong bi", "system advance deduction vnd"],
  },
  {
    index: 10,
    col: "J",
    key: "system_advance_breakdown",
    header: "Ứng lương BI (Đã chi / Chưa chi)",
    required: false,
    aliases: ["ung luong bi da chi chua chi", "chi tiet ung luong bi", "advance breakdown"],
  },
  {
    index: 11,
    col: "K",
    key: "imported_advance_deduction_vnd",
    header: "Khấu trừ ứng lương (VNĐ)",
    required: true,
    aliases: ["khau tru ung luong vnd", "khau tru ung luong", "tru ung luong", "imported advance deduction vnd"],
  },
  {
    index: 12,
    col: "L",
    key: "other_deduction_vnd",
    header: "Khấu trừ khác (VNĐ)",
    required: false,
    aliases: ["khau tru khac vnd", "khau tru khac", "other deduction", "other deduction vnd"],
  },
  {
    index: 13,
    col: "M",
    key: "net_pay_vnd",
    header: "Thực lĩnh (VNĐ)",
    required: true,
    aliases: ["thuc linh vnd", "thuc linh", "luong thuc linh", "net pay", "net pay vnd"],
  },
  {
    index: 14,
    col: "N",
    key: "note",
    header: "Ghi chú",
    required: false,
    aliases: ["ghi chu", "note", "note raw"],
  },
]);

export type PayslipTemplateFrameRow = {
  worker_id: string;
  worker_code: string;
  worker_name: string;
  employee_code?: string | null;
  total_workdays: number | null;
  system_advance_deduction_vnd: number;
  system_advance_disbursed_vnd: number;
  system_advance_approved_unpaid_vnd: number;
};

export type PayslipTemplateInput = {
  period_code: string;
  period_label?: string | null;
  project_id: string;
  project_name?: string | null;
  rows: readonly PayslipTemplateFrameRow[];
};

export type ParsedPayslipRow = {
  row_index: number;
  excel_row_number: number;
  worker_code: string;
  worker_name: string;
  worker_name_norm: string;
  total_workdays: number | null;
  base_salary_vnd: number;
  overtime_salary_vnd: number;
  allowance_bonus_vnd: number;
  gross_income_vnd: number;
  imported_advance_deduction_vnd: number;
  other_deduction_vnd: number;
  net_pay_vnd: number;
  note_raw: string | null;
};

export type ParsedPayslipWorkbook =
  | {
      ok: true;
      schema_version: typeof PAYSLIP_SCHEMA_VERSION;
      sheet_name: string;
      header_row_number: number;
      total_data_rows: number;
      rows: ParsedPayslipRow[];
    }
  | {
      ok: false;
      error: string;
      details?: Record<string, unknown>;
    };

async function loadExcelJs(): Promise<typeof import("exceljs")> {
  const imported = await import("exceljs");
  return (imported as { default?: typeof import("exceljs") }).default ?? imported;
}

function formatVndPlain(amount: number): string {
  return Math.round(amount).toLocaleString("en-US");
}

function sanitizeFilenameSegment(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 48);
  return cleaned || "project";
}

export function buildPayslipTemplateFilename(
  projectId?: string | null,
  periodCode?: string | null,
): string {
  if (!projectId && !periodCode) return PAYSLIP_TEMPLATE_FILENAME;
  const parts = ["payroll_payslip_frame"];
  if (projectId) parts.push(sanitizeFilenameSegment(projectId));
  if (periodCode) parts.push(sanitizeFilenameSegment(periodCode));
  return `${parts.join("_")}.xlsx`;
}

export async function buildProjectPayslipTemplateXlsx(
  input: PayslipTemplateInput,
  branding: Partial<OrgBrandingIdentity> | null = null,
): Promise<Uint8Array> {
  const { brandName } = resolveBrandingIdentity(branding);
  const excel = await loadExcelJs();
  const workbook = new excel.Workbook();
  workbook.creator = `${brandName} BI`;

  const sheet = workbook.addWorksheet(PAYSLIP_TEMPLATE_SHEET_NAME);
  const headerRow = sheet.addRow(
    PAYSLIP_TEMPLATE_COLUMNS.map((c) => neutralizeSpreadsheetCell(c.header)),
  );
  headerRow.font = { bold: true };
  sheet.views = [{ state: "frozen", ySplit: 1 }];

  const widths = [7, 16, 26, 12, 18, 18, 20, 20, 20, 26, 22, 18, 20, 28];
  for (let i = 0; i < PAYSLIP_TEMPLATE_COLUMNS.length; i += 1) {
    sheet.getColumn(i + 1).width = widths[i] ?? 18;
    headerRow.getCell(i + 1).numFmt = "@";
  }

  input.rows.forEach((row, idx) => {
    const breakdown = `Đã chi: ${formatVndPlain(row.system_advance_disbursed_vnd)} / Chưa chi: ${formatVndPlain(row.system_advance_approved_unpaid_vnd)}`;
    const excelRow = sheet.addRow([
      idx + 1,
      neutralizeSpreadsheetCell(row.worker_code),
      neutralizeSpreadsheetCell(row.worker_name),
      row.total_workdays ?? 0,
      0,
      0,
      0,
      0,
      Math.round(row.system_advance_deduction_vnd),
      neutralizeSpreadsheetCell(breakdown),
      Math.round(row.system_advance_deduction_vnd),
      0,
      0,
      "",
    ]);
    excelRow.getCell(2).numFmt = "@";
    excelRow.getCell(3).numFmt = "@";
    excelRow.getCell(10).numFmt = "@";
    excelRow.getCell(14).numFmt = "@";
    for (const colIdx of [5, 6, 7, 8, 9, 11, 12, 13]) {
      excelRow.getCell(colIdx).numFmt = "#,##0";
    }
  });

  const guide = workbook.addWorksheet(PAYSLIP_TEMPLATE_GUIDE_SHEET_NAME);
  guide.getColumn(1).width = 24;
  guide.getColumn(2).width = 84;
  const gHeader = guide.addRow(["Mục", "Hướng dẫn lập bảng lương dự án (payslip_v1)"]);
  gHeader.font = { bold: true };
  const guideItems: ReadonlyArray<readonly [string, string]> = [
    ["Kỳ công–lương", input.period_label ? `${input.period_code} (${input.period_label})` : input.period_code],
    ["Dự án", input.project_name ? `${input.project_id} — ${input.project_name}` : input.project_id],
    ["Cột B–D", "Mã NLĐ, Họ tên NLĐ và Tổng công được kéo sẵn từ Bảng công đã chốt (không sửa Mã NLĐ)."],
    ["Cột I–J", "Tổng tiền ứng lương đã duyệt trên BI trong kỳ (tách rõ Đã giải ngân / Đã duyệt chưa giải ngân) để Kế toán đối chiếu."],
    ["Cột K (Khấu trừ ứng lương)", "Mặc định điền sẵn bằng cột I; nếu chỉnh khác số BI, hệ thống sẽ đánh dấu cảnh báo đỏ trên màn hình đối chiếu trước khi phát hành."],
    ["Cột E–H, L–M", "Nhập số nguyên VNĐ. Nếu để trống cột H (Tổng thu nhập) hệ thống tự tính E+F+G; nếu để trống cột M (Thực lĩnh) tự tính H-K-L."],
  ];
  for (const [topic, desc] of guideItems) {
    const r = guide.addRow([
      neutralizeSpreadsheetCell(topic),
      neutralizeSpreadsheetCell(desc),
    ]);
    r.getCell(1).numFmt = "@";
    r.getCell(2).numFmt = "@";
  }

  const buffer = await workbook.xlsx.writeBuffer({ useSharedStrings: true });
  return new Uint8Array(buffer);
}

export function buildPayslipTemplateDownloadHeaders(
  byteLength: number,
  filename: string = PAYSLIP_TEMPLATE_FILENAME,
): Record<string, string> {
  return buildStandardXlsxDownloadHeaders(filename, {
    "Content-Length": String(byteLength),
  });
}

function readCellText(cell: ExcelJS.Cell): string {
  const val = cell.value;
  if (val === null || val === undefined) return "";
  if (typeof val === "number") return Number.isFinite(val) ? String(val) : "";
  if (typeof val === "string") return val.trim().replace(/^'/, "");
  if (typeof val === "object") {
    const rec = val as unknown as Record<string, unknown>;
    if ("result" in rec && rec.result !== null && rec.result !== undefined) {
      return typeof rec.result === "number" || typeof rec.result === "string"
        ? String(rec.result).trim()
        : "";
    }
    if ("richText" in rec && Array.isArray(rec.richText)) {
      return rec.richText
        .map((p) => (p && typeof p === "object" && "text" in p ? String((p as { text?: unknown }).text ?? "") : ""))
        .join("")
        .trim();
    }
    if ("text" in rec && typeof rec.text === "string") {
      return rec.text.trim();
    }
  }
  return String(val).trim();
}

function parseNumericCell(cell: ExcelJS.Cell): number | null | "INVALID" {
  const val = cell.value;
  if (val === null || val === undefined) return null;
  if (typeof val === "number") {
    return Number.isFinite(val) ? val : "INVALID";
  }
  if (typeof val === "object") {
    const rec = val as unknown as Record<string, unknown>;
    if ("error" in rec) return "INVALID";
    if ("result" in rec) {
      const r = rec.result;
      if (r === null || r === undefined || r === "") return null;
      if (typeof r === "number") return Number.isFinite(r) ? r : "INVALID";
      if (typeof r === "object" && r !== null && "error" in r) return "INVALID";
      return parseNumericString(String(r));
    }
  }
  return parseNumericString(readCellText(cell));
}

function parseNumericString(raw: string): number | null | "INVALID" {
  const cleaned = raw.trim().replace(/\s+/g, "");
  if (cleaned === "" || cleaned === "-") return null;
  // Support 1,200,000 or 1.200.000 VNĐ formatting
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

function parseVndInteger(
  cell: ExcelJS.Cell,
  options: { allowNegative?: boolean } = {},
): number | null | "INVALID" {
  const num = parseNumericCell(cell);
  if (num === null || num === "INVALID") return num;
  const rounded = Math.round(num);
  if (!Number.isSafeInteger(rounded)) return "INVALID";
  if (!options.allowNegative && rounded < 0) return "INVALID";
  if (Math.abs(rounded) > 99_999_999_999_999) return "INVALID";
  return rounded;
}

export async function parseProjectPayslipWorkbook(
  bytes: Uint8Array,
): Promise<ParsedPayslipWorkbook> {
  if (!bytes || bytes.byteLength === 0 || bytes.byteLength > PAYSLIP_MAX_IMPORT_XLSX_BYTES) {
    return { ok: false, error: "Tệp bảng lương Excel rỗng hoặc vượt quá 10MB." };
  }

  const excel = await loadExcelJs();
  const workbook = new excel.Workbook();
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await workbook.xlsx.load(Buffer.from(bytes) as any);
  } catch {
    return { ok: false, error: "Không thể đọc tệp Excel bảng lương (.xlsx không hợp lệ)." };
  }

  const sheet =
    workbook.getWorksheet(PAYSLIP_TEMPLATE_SHEET_NAME) ??
    workbook.worksheets.find((ws) => ws.name !== PAYSLIP_TEMPLATE_GUIDE_SHEET_NAME) ??
    workbook.worksheets[0];

  if (!sheet) {
    return { ok: false, error: "Tệp Excel không có sheet dữ liệu bảng lương." };
  }

  const aliasToKey = new Map<string, PayslipTemplateColumnKey>();
  for (const col of PAYSLIP_TEMPLATE_COLUMNS) {
    aliasToKey.set(normalizePayrollAliasKey(col.header), col.key);
    for (const a of col.aliases) {
      aliasToKey.set(normalizePayrollAliasKey(a), col.key);
    }
  }

  let headerRowNumber = -1;
  let colMap = new Map<PayslipTemplateColumnKey, number>();

  const maxHeaderRow = Math.min(sheet.rowCount, HEADER_SCAN_ROWS);
  for (let r = 1; r <= maxHeaderRow; r += 1) {
    const row = sheet.getRow(r);
    const candidateMap = new Map<PayslipTemplateColumnKey, number>();
    const maxCol = Math.min(row.cellCount, 30);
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
      (candidateMap.has("net_pay_vnd") || candidateMap.has("gross_income_vnd"))
    ) {
      headerRowNumber = r;
      colMap = candidateMap;
      break;
    }
  }

  if (headerRowNumber < 1) {
    return {
      ok: false,
      error: "Không tìm thấy dòng tiêu đề hợp lệ (cần có cột Mã NLĐ/Họ tên NLĐ và Thực lĩnh/Tổng thu nhập).",
    };
  }

  const rows: ParsedPayslipRow[] = [];
  const lastRow = Math.min(sheet.rowCount, headerRowNumber + MAX_SCANNED_ROWS);

  for (let r = headerRowNumber + 1; r <= lastRow; r += 1) {
    const excelRow = sheet.getRow(r);
    const workerCode = colMap.has("worker_code")
      ? readCellText(excelRow.getCell(colMap.get("worker_code")!))
      : "";
    const workerName = colMap.has("worker_name")
      ? readCellText(excelRow.getCell(colMap.get("worker_name")!))
      : "";

    if (!workerCode && !workerName) continue;
    // Skip summary/total rows at bottom
    const nameNorm = normalizePayrollAliasKey(workerName);
    const codeNorm = normalizePayrollAliasKey(workerCode);
    if (
      !workerCode &&
      (nameNorm === "tong" || nameNorm === "tong cong" || nameNorm === "total")
    ) {
      continue;
    }
    if (codeNorm === "hd" || codeNorm === "tong" || codeNorm === "tong cong") {
      continue;
    }

    const rawWorkdays = colMap.has("total_workdays")
      ? parseNumericCell(excelRow.getCell(colMap.get("total_workdays")!))
      : null;
    if (rawWorkdays === "INVALID" || (rawWorkdays !== null && rawWorkdays < 0)) {
      return {
        ok: false,
        error: `Dòng ${r}: Tổng công không hợp lệ.`,
        details: { excel_row_number: r, column: "total_workdays" },
      };
    }

    const readVnd = (key: PayslipTemplateColumnKey, allowNegative = false): number | null | "INVALID" => {
      const idx = colMap.get(key);
      if (!idx) return null;
      return parseVndInteger(excelRow.getCell(idx), { allowNegative });
    };

    const baseSalary = readVnd("base_salary_vnd");
    const overtimeSalary = readVnd("overtime_salary_vnd");
    const allowanceBonus = readVnd("allowance_bonus_vnd");
    const grossIncomeRaw = readVnd("gross_income_vnd");
    const importedAdvance = readVnd("imported_advance_deduction_vnd");
    const otherDeduction = readVnd("other_deduction_vnd");
    const netPayRaw = readVnd("net_pay_vnd", true);

    if (
      baseSalary === "INVALID" ||
      overtimeSalary === "INVALID" ||
      allowanceBonus === "INVALID" ||
      grossIncomeRaw === "INVALID" ||
      importedAdvance === "INVALID" ||
      otherDeduction === "INVALID" ||
      netPayRaw === "INVALID"
    ) {
      return {
        ok: false,
        error: `Dòng ${r}: Giá trị tiền lương hoặc khấu trừ không phải số nguyên hợp lệ.`,
        details: { excel_row_number: r },
      };
    }

    const base_salary_vnd = baseSalary ?? 0;
    const overtime_salary_vnd = overtimeSalary ?? 0;
    const allowance_bonus_vnd = allowanceBonus ?? 0;
    const gross_income_vnd =
      grossIncomeRaw ?? base_salary_vnd + overtime_salary_vnd + allowance_bonus_vnd;
    const imported_advance_deduction_vnd = importedAdvance ?? 0;
    const other_deduction_vnd = otherDeduction ?? 0;
    const net_pay_vnd =
      netPayRaw ??
      gross_income_vnd - imported_advance_deduction_vnd - other_deduction_vnd;

    const noteRaw = colMap.has("note")
      ? readCellText(excelRow.getCell(colMap.get("note")!)).slice(0, 1000)
      : "";

    rows.push({
      row_index: rows.length + 1,
      excel_row_number: r,
      worker_code: workerCode,
      worker_name: workerName,
      worker_name_norm: nameNorm,
      total_workdays: rawWorkdays === null ? null : Math.round(rawWorkdays * 100) / 100,
      base_salary_vnd,
      overtime_salary_vnd,
      allowance_bonus_vnd,
      gross_income_vnd,
      imported_advance_deduction_vnd,
      other_deduction_vnd,
      net_pay_vnd,
      note_raw: noteRaw.length > 0 ? noteRaw : null,
    });
  }

  if (rows.length === 0) {
    return {
      ok: false,
      error: "Không có dòng dữ liệu bảng lương nào trong tệp Excel.",
    };
  }

  return {
    ok: true,
    schema_version: PAYSLIP_SCHEMA_VERSION,
    sheet_name: sheet.name,
    header_row_number: headerRowNumber,
    total_data_rows: rows.length,
    rows,
  };
}
