import type ExcelJS from "exceljs";
import {
  normalizePayrollAliasKey,
  SYSTEM_POOL_RECRUITER_KEYS,
  WORKDAY_MAX_HOURS_WARNING_THRESHOLD,
  WORKDAY_MAX_IMPORT_XLSX_BYTES,
  WORKDAY_SCHEMA_VERSION,
  WORKDAY_TEMPLATE_COLUMNS,
  WORKDAY_TEMPLATE_GUIDE_SHEET_NAME,
  WORKDAY_TEMPLATE_SHEET_NAME,
  type ParsedPayrollMetric,
  type ParsedPayrollRow,
  type ParsedPayrollWorkbook,
  type PayrollCompanyAlias,
  type PayrollRecruiterAlias,
  type UnmappedAliasSummary,
  type WorkdayParseIssue,
  type WorkdayParseIssueCode,
  type WorkdayScenarioCode,
  type WorkdayTemplateColumnDef,
} from "./contract.ts";

export type ParseWorkdayPayrollOptions = {
  companyAliases?: readonly PayrollCompanyAlias[];
  recruiterAliases?: readonly PayrollRecruiterAlias[];
  dateOrder?: "DMY" | "MDY";
  sheetName?: string;
};

const MAX_SCANNED_ROWS = 5_000;
const HEADER_SCAN_ROWS = 15;
const EXCEL_FORMULA_ERROR_RE = /^#(REF!|VALUE!|N\/A|DIV\/0!|NAME\?|NUM!|NULL!|GETTING_DATA)$/i;
const CCCD_12_RE = /(?<!\d)(\d{12})(?!\d)/;
const HANZI_RE = /[\u4E00-\u9FFF\u3400-\u4DBF\uF900-\uFAFF\u3000-\u303F]+/g;
const LEADING_WORKER_CODE_RE = /^\s*(\d{2,10})\s*[-–—:.]?\s+(.+)$/;
const MULTIPLIER_FORMULA_RE = /\*\s*\d+(?:\.\d+)?|\d+(?:\.\d+)?\s*\*/;

async function loadExcelJs(): Promise<typeof import("exceljs")> {
  const imported = await import("exceljs");
  return (imported as { default?: typeof import("exceljs") }).default ?? imported;
}

async function sha256Hex(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

type CellInspection = {
  rawText: string;
  formula: string | null;
  result: unknown;
  value: unknown;
  formulaError: string | null;
};

function extractFormulaErrorToken(val: unknown): string | null {
  if (typeof val === "string") {
    const trimmed = val.trim();
    return EXCEL_FORMULA_ERROR_RE.test(trimmed) ? trimmed.toUpperCase() : null;
  }
  if (val && typeof val === "object" && "error" in val) {
    const err = String((val as { error?: unknown }).error ?? "").trim();
    return EXCEL_FORMULA_ERROR_RE.test(err) ? err.toUpperCase() : err || "#ERROR!";
  }
  return null;
}

function inspectCell(cell: ExcelJS.Cell): CellInspection {
  const val = cell.value;
  if (val === null || val === undefined) {
    return { rawText: "", formula: null, result: null, value: null, formulaError: null };
  }
  if (val instanceof Date) {
    return {
      rawText: formatIsoDateUtc(val) ?? "",
      formula: null,
      result: null,
      value: val,
      formulaError: null,
    };
  }
  if (typeof val === "object") {
    const record = val as unknown as Record<string, unknown>;
    const directErr = extractFormulaErrorToken(record);
    if (directErr) {
      return {
        rawText: directErr,
        formula: null,
        result: record,
        value: val,
        formulaError: directErr,
      };
    }
    if ("formula" in record && typeof record.formula === "string") {
      const res = "result" in record ? record.result : null;
      const resErr = extractFormulaErrorToken(res);
      if (resErr) {
        return {
          rawText: resErr,
          formula: record.formula.trim(),
          result: res,
          value: val,
          formulaError: resErr,
        };
      }
      const resText =
        res instanceof Date
          ? formatIsoDateUtc(res) ?? ""
          : typeof res === "number" || typeof res === "string"
            ? String(res).trim()
            : "";
      return {
        rawText: resText,
        formula: record.formula.trim(),
        result: res,
        value: val,
        formulaError: null,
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
        formulaError: extractFormulaErrorToken(joined),
      };
    }
    if ("text" in record && typeof record.text === "string") {
      return {
        rawText: record.text.trim(),
        formula: null,
        result: null,
        value: record.text,
        formulaError: extractFormulaErrorToken(record.text),
      };
    }
  }
  const str = String(val).trim();
  const stripped = str.startsWith("'") ? str.slice(1) : str;
  return {
    rawText: stripped,
    formula: null,
    result: null,
    value: val,
    formulaError: extractFormulaErrorToken(stripped),
  };
}

function formatIsoDateUtc(date: Date): string | null {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return null;
  const year = date.getUTCFullYear();
  if (year < 1899 || year > 2999) return null;
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function buildValidatedIsoDate(year: number, month: number, day: number): string | null {
  if (year < 1900 || year > 2999 || month < 1 || month > 12 || day < 1 || day > 31) {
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

function excelSerialToIso(serial: number): { iso: string | null; isZeroEpoch: boolean } {
  if (!Number.isFinite(serial)) return { iso: null, isZeroEpoch: false };
  const whole = Math.floor(serial);
  if (whole === 0) return { iso: null, isZeroEpoch: true };
  if (whole < 0 || whole > 2958465) return { iso: null, isZeroEpoch: false };
  // Excel epoch 1899-12-30 UTC (accounts for Lotus 1900 leap-year bug for serial >= 60)
  const utcMs = Date.UTC(1899, 11, 30) + whole * 86_400_000;
  const d = new Date(utcMs);
  return { iso: formatIsoDateUtc(d), isZeroEpoch: false };
}

function parseMixedDateCell(
  cell: ExcelJS.Cell,
  col: WorkdayTemplateColumnDef["col"],
  isLeaveCol: boolean,
  dateOrder: "DMY" | "MDY",
): {
  isoDate: string | null;
  rawDisplay: string;
  isCurrentlyWorking: boolean;
  issues: WorkdayParseIssue[];
} {
  const info = inspectCell(cell);
  const issues: WorkdayParseIssue[] = [];

  if (info.formulaError) {
    issues.push({
      code: "FORMULA_ERROR_CELL",
      severity: "ERROR",
      column: col,
      message: `Ô ngày (${col}) chứa lỗi công thức ${info.formulaError}.`,
      detail: { error_token: info.formulaError },
    });
    return { isoDate: null, rawDisplay: info.rawText, isCurrentlyWorking: false, issues };
  }

  // Handle Date instance (style 1)
  if (info.value instanceof Date || info.result instanceof Date) {
    const dt = (info.value instanceof Date ? info.value : info.result) as Date;
    const iso = formatIsoDateUtc(dt);
    if (iso === "1899-12-30" || iso === "1899-12-31") {
      return {
        isoDate: null,
        rawDisplay: iso,
        isCurrentlyWorking: isLeaveCol,
        issues,
      };
    }
    if (!iso) {
      issues.push({
        code: "DATE_INVALID",
        severity: "WARNING",
        column: col,
        message: `Ngày Excel không hợp lệ tại cột ${col}.`,
      });
      return { isoDate: null, rawDisplay: info.rawText, isCurrentlyWorking: false, issues };
    }
    return { isoDate: iso, rawDisplay: iso, isCurrentlyWorking: false, issues };
  }

  // Handle numeric Excel serial (style 2)
  if (typeof info.value === "number" || typeof info.result === "number") {
    const num = typeof info.value === "number" ? info.value : (info.result as number);
    const serial = excelSerialToIso(num);
    if (serial.isZeroEpoch) {
      return {
        isoDate: null,
        rawDisplay: "0",
        isCurrentlyWorking: isLeaveCol,
        issues,
      };
    }
    if (!serial.iso || serial.iso === "1899-12-30") {
      issues.push({
        code: "DATE_INVALID",
        severity: "WARNING",
        column: col,
        message: `Số serial ngày không hợp lệ (${num}) tại cột ${col}.`,
      });
      return { isoDate: null, rawDisplay: String(num), isCurrentlyWorking: false, issues };
    }
    return { isoDate: serial.iso, rawDisplay: serial.iso, isCurrentlyWorking: false, issues };
  }

  const raw = info.rawText.trim();
  if (raw === "") {
    return {
      isoDate: null,
      rawDisplay: "",
      isCurrentlyWorking: isLeaveCol,
      issues,
    };
  }

  // Style 3: "ON" / "0" / "30/12/1899" / "1899-12-30"
  const normText = normalizePayrollAliasKey(raw);
  if (
    isLeaveCol &&
    (normText === "on" ||
      normText === "dang lam" ||
      normText === "0" ||
      raw === "30/12/1899" ||
      raw === "1899-12-30")
  ) {
    return {
      isoDate: null,
      rawDisplay: raw,
      isCurrentlyWorking: true,
      issues,
    };
  }

  // Strip optional trailing time portion ("05/10/2026 08:00:00" or "2026-10-05T00:00:00Z")
  const datePart = raw
    .replace(/[T\s]+\d{1,2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?$/i, "")
    .trim();

  // Style 4: ISO YYYY-MM-DD or YYYY/MM/DD
  const isoMatch = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(datePart);
  if (isoMatch) {
    const year = Number(isoMatch[1]);
    const month = Number(isoMatch[2]);
    const day = Number(isoMatch[3]);
    if (year === 1899 && month === 12 && day === 30) {
      return { isoDate: null, rawDisplay: raw, isCurrentlyWorking: isLeaveCol, issues };
    }
    const iso = buildValidatedIsoDate(year, month, day);
    if (!iso) {
      issues.push({
        code: "DATE_INVALID",
        severity: "WARNING",
        column: col,
        message: `Ngày không hợp lệ "${raw}" tại cột ${col}.`,
      });
      return { isoDate: null, rawDisplay: raw, isCurrentlyWorking: false, issues };
    }
    return { isoDate: iso, rawDisplay: raw, isCurrentlyWorking: false, issues };
  }

  // Style 5 & 6: DD/MM/YYYY, DD-MM-YYYY, DD.MM.YYYY (or MM/DD/YYYY)
  const dmy4Match = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(datePart);
  if (dmy4Match) {
    const first = Number(dmy4Match[1]);
    const second = Number(dmy4Match[2]);
    const year = Number(dmy4Match[3]);
    if (year === 1899 && second === 12 && first === 30) {
      return { isoDate: null, rawDisplay: raw, isCurrentlyWorking: isLeaveCol, issues };
    }
    const resolved = resolveDayMonthOrder(first, second, dateOrder);
    if (resolved.ambiguous) {
      issues.push({
        code: "DATE_FORMAT_AMBIGUOUS",
        severity: "WARNING",
        column: col,
        message: `Định dạng ngày "${raw}" có thể hiểu theo DMY hoặc MDY; tạm hiểu theo ${dateOrder}.`,
        detail: { raw },
      });
    }
    const iso = buildValidatedIsoDate(year, resolved.month, resolved.day);
    if (!iso) {
      issues.push({
        code: "DATE_INVALID",
        severity: "WARNING",
        column: col,
        message: `Ngày không hợp lệ "${raw}" tại cột ${col}.`,
      });
      return { isoDate: null, rawDisplay: raw, isCurrentlyWorking: false, issues };
    }
    return { isoDate: iso, rawDisplay: raw, isCurrentlyWorking: false, issues };
  }

  // Style 7: Short 2-digit year DD/MM/YY, DD-MM-YY, DD.MM.YY
  const dmy2Match = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2})$/.exec(datePart);
  if (dmy2Match) {
    const first = Number(dmy2Match[1]);
    const second = Number(dmy2Match[2]);
    const yy = Number(dmy2Match[3]);
    const year = yy >= 70 ? 1900 + yy : 2000 + yy;
    const resolved = resolveDayMonthOrder(first, second, dateOrder);
    if (resolved.ambiguous) {
      issues.push({
        code: "DATE_FORMAT_AMBIGUOUS",
        severity: "WARNING",
        column: col,
        message: `Định dạng ngày 2 chữ số năm "${raw}" có thể hiểu theo DMY hoặc MDY.`,
        detail: { raw },
      });
    }
    const iso = buildValidatedIsoDate(year, resolved.month, resolved.day);
    if (!iso) {
      issues.push({
        code: "DATE_INVALID",
        severity: "WARNING",
        column: col,
        message: `Ngày không hợp lệ "${raw}" tại cột ${col}.`,
      });
      return { isoDate: null, rawDisplay: raw, isCurrentlyWorking: false, issues };
    }
    return { isoDate: iso, rawDisplay: raw, isCurrentlyWorking: false, issues };
  }

  // Pure numeric string serial
  if (/^\d{1,6}$/.test(datePart)) {
    const serial = excelSerialToIso(Number(datePart));
    if (serial.isZeroEpoch) {
      return { isoDate: null, rawDisplay: raw, isCurrentlyWorking: isLeaveCol, issues };
    }
    if (serial.iso) {
      return { isoDate: serial.iso, rawDisplay: raw, isCurrentlyWorking: false, issues };
    }
  }

  issues.push({
    code: "DATE_INVALID",
    severity: "WARNING",
    column: col,
    message: `Không nhận diện được định dạng ngày "${raw}" tại cột ${col}.`,
  });
  return { isoDate: null, rawDisplay: raw, isCurrentlyWorking: false, issues };
}

function resolveDayMonthOrder(
  first: number,
  second: number,
  dateOrder: "DMY" | "MDY",
): { day: number; month: number; ambiguous: boolean } {
  if (first > 12 && second <= 12) return { day: first, month: second, ambiguous: false };
  if (second > 12 && first <= 12) return { day: second, month: first, ambiguous: false };
  if (first === second) return { day: first, month: second, ambiguous: false };
  return dateOrder === "MDY"
    ? { day: second, month: first, ambiguous: true }
    : { day: first, month: second, ambiguous: true };
}

function parseNumericCell(
  cell: ExcelJS.Cell,
  col: WorkdayTemplateColumnDef["col"],
): {
  value: number | null;
  formula: string | null;
  rawText: string;
  issues: WorkdayParseIssue[];
  hadFormulaError: boolean;
} {
  const info = inspectCell(cell);
  const issues: WorkdayParseIssue[] = [];

  if (info.formulaError) {
    issues.push({
      code: "FORMULA_ERROR_CELL",
      severity: "ERROR",
      column: col,
      message: `Ô số (${col}) có lỗi công thức ${info.formulaError}; không được phép ép về 0.`,
      detail: { error_token: info.formulaError, formula: info.formula },
    });
    return {
      value: null,
      formula: info.formula,
      rawText: info.rawText,
      issues,
      hadFormulaError: true,
    };
  }

  if (info.value === null || info.value === undefined || info.rawText === "") {
    return {
      value: null,
      formula: info.formula,
      rawText: "",
      issues,
      hadFormulaError: false,
    };
  }

  if (typeof info.value === "number") {
    return {
      value: Number.isFinite(info.value) ? round2(info.value) : null,
      formula: info.formula,
      rawText: String(info.value),
      issues,
      hadFormulaError: false,
    };
  }

  if (typeof info.result === "number" && Number.isFinite(info.result)) {
    return {
      value: round2(info.result),
      formula: info.formula,
      rawText: String(info.result),
      issues,
      hadFormulaError: false,
    };
  }

  const trimmed = info.rawText.trim();
  // Support Vietnamese comma decimal (e.g. "24,5") or standard dot decimal ("24.5")
  const normalized = /^-?\d+,\d{1,2}$/.test(trimmed)
    ? trimmed.replace(",", ".")
    : trimmed.replace(/,/g, "");
  if (/^-?\d+(?:\.\d+)?$/.test(normalized)) {
    const parsed = Number(normalized);
    if (Number.isFinite(parsed)) {
      return {
        value: round2(parsed),
        formula: info.formula,
        rawText: trimmed,
        issues,
        hadFormulaError: false,
      };
    }
  }

  issues.push({
    code: "FORMULA_ERROR_CELL",
    severity: "ERROR",
    column: col,
    message: `Giá trị "${trimmed}" tại cột ${col} không phải số hợp lệ.`,
    detail: { raw: trimmed },
  });
  return {
    value: null,
    formula: info.formula,
    rawText: trimmed,
    issues,
    hadFormulaError: true,
  };
}

async function cleanWorkerNameCell(rawInput: string): Promise<{
  maskedRaw: string;
  cleanName: string;
  normName: string;
  factoryWorkerCode: string | null;
  teamLeader: string | null;
  duplicateMarker: string | null;
  extractedCccdHash: string | null;
  hasEmbeddedCccd: boolean;
}> {
  const nfc = rawInput.normalize("NFC").trim();
  const lines = nfc.split(/\r?\n/);
  let mainLine = (lines[0] ?? "").trim();
  const teamLeaderRaw =
    lines
      .slice(1)
      .map((s) => s.trim())
      .filter(Boolean)
      .join(" / ") || null;

  let extractedCccdHash: string | null = null;
  let hasEmbeddedCccd = false;
  let maskedRaw = nfc;

  const cccdMatch = CCCD_12_RE.exec(nfc);
  if (cccdMatch) {
    const digits = cccdMatch[1];
    hasEmbeddedCccd = true;
    extractedCccdHash = await sha256Hex(digits);
    const maskToken = `***${digits.slice(-4)}`;
    maskedRaw = nfc.replace(new RegExp(digits, "g"), maskToken);
    mainLine = mainLine
      .replace(new RegExp(`\\(\\s*${digits}\\s*\\)`, "g"), " ")
      .replace(new RegExp(`\\[\\s*${digits}\\s*\\]`, "g"), " ")
      .replace(new RegExp(`(?<!\\d)${digits}(?!\\d)`, "g"), " ")
      .replace(/[-–—:]\s*$/, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  let factoryWorkerCode: string | null = null;
  const codeMatch = LEADING_WORKER_CODE_RE.exec(mainLine);
  if (codeMatch) {
    factoryWorkerCode = codeMatch[1];
    mainLine = codeMatch[2].trim();
  }

  // Strip Hanzi/CJK characters and empty parentheses left behind
  mainLine = mainLine
    .replace(HANZI_RE, " ")
    .replace(/\(\s*\)|\[\s*\]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  // Detect duplicate suffix markers (- 2, (2), - B) while keeping cleanName intact
  let duplicateMarker: string | null = null;
  let nameWithoutDupMarker = mainLine;
  const dashMarker = /\s*[-–]\s*(\d{1,2}|[B-Z])\s*$/.exec(mainLine);
  if (dashMarker) {
    duplicateMarker = dashMarker[1].toUpperCase();
    nameWithoutDupMarker = mainLine.slice(0, dashMarker.index).trim();
  } else {
    const parenMarker = /\s*\(\s*(\d{1,2})\s*\)\s*$/.exec(mainLine);
    if (parenMarker) {
      duplicateMarker = parenMarker[1];
      nameWithoutDupMarker = mainLine.slice(0, parenMarker.index).trim();
    } else {
      const trailingBMaker = /^(.+\s+.+\s+.+?)\s+([B-Z])\s*$/.exec(mainLine);
      if (trailingBMaker) {
        duplicateMarker = trailingBMaker[2];
        nameWithoutDupMarker = trailingBMaker[1].trim();
      }
    }
  }

  return {
    maskedRaw,
    cleanName: mainLine,
    normName: normalizePayrollAliasKey(nameWithoutDupMarker),
    factoryWorkerCode,
    teamLeader: teamLeaderRaw,
    duplicateMarker,
    extractedCccdHash,
    hasEmbeddedCccd,
  };
}

function headerMatchesColumn(headerText: string, colDef: WorkdayTemplateColumnDef): boolean {
  const norm = normalizePayrollAliasKey(headerText);
  if (!norm) return false;
  return colDef.aliases.includes(norm);
}

function pickWorksheet(
  workbook: ExcelJS.Workbook,
  preferredName?: string,
): ExcelJS.Worksheet | null {
  if (preferredName) {
    const exact = workbook.getWorksheet(preferredName);
    if (exact) return exact;
  }
  const canonical = workbook.getWorksheet(WORKDAY_TEMPLATE_SHEET_NAME);
  if (canonical) return canonical;
  for (const sheet of workbook.worksheets) {
    if (sheet.name !== WORKDAY_TEMPLATE_GUIDE_SHEET_NAME && sheet.rowCount > 0) {
      return sheet;
    }
  }
  return workbook.worksheets[0] ?? null;
}

function findHeaderRow(sheet: ExcelJS.Worksheet): {
  headerRowNumber: number;
  columnErrors: string[];
} {
  const limit = Math.min(sheet.rowCount, HEADER_SCAN_ROWS);
  let bestRowNumber = 1;
  let bestMatchCount = -1;

  for (let r = 1; r <= limit; r += 1) {
    const row = sheet.getRow(r);
    let matches = 0;
    for (let c = 1; c <= WORKDAY_TEMPLATE_COLUMNS.length; c += 1) {
      const text = inspectCell(row.getCell(c)).rawText;
      if (headerMatchesColumn(text, WORKDAY_TEMPLATE_COLUMNS[c - 1])) {
        matches += 1;
      }
    }
    if (matches > bestMatchCount) {
      bestMatchCount = matches;
      bestRowNumber = r;
    }
    if (matches === WORKDAY_TEMPLATE_COLUMNS.length) {
      return { headerRowNumber: r, columnErrors: [] };
    }
  }

  const row = sheet.getRow(bestRowNumber);
  const columnErrors: string[] = [];
  for (let c = 1; c <= WORKDAY_TEMPLATE_COLUMNS.length; c += 1) {
    const expected = WORKDAY_TEMPLATE_COLUMNS[c - 1];
    const actual = inspectCell(row.getCell(c)).rawText;
    if (!headerMatchesColumn(actual, expected)) {
      columnErrors.push(
        `Cột ${expected.col}: kỳ vọng "${expected.header}", thực tế "${actual || "(trống)"}"`,
      );
    }
  }
  return { headerRowNumber: bestRowNumber, columnErrors };
}

function isRowBlank(row: ExcelJS.Row): boolean {
  for (let c = 1; c <= WORKDAY_TEMPLATE_COLUMNS.length; c += 1) {
    const text = inspectCell(row.getCell(c)).rawText.trim();
    if (text !== "") return false;
  }
  return true;
}

function buildEmptyIssueCounts(): Record<WorkdayParseIssueCode, number> {
  return {
    HOURS_FORMULA_MULTIPLIER: 0,
    HOURS_ANOMALY_OVER_450: 0,
    DATE_FORMAT_AMBIGUOUS: 0,
    DATE_INVALID: 0,
    FORMULA_ERROR_CELL: 0,
    WORKDAY_SUM_MISMATCH: 0,
    ZERO_WORKDAY_NONZERO_HOURS: 0,
    DUPLICATE_NAME_IN_PROJECT_BATCH: 0,
    MISSING_REQUIRED_FIELD: 0,
  };
}

function buildRowMetrics(row: {
  prev_month_workdays: number | null;
  hc_workdays: number | null;
  cn_workdays: number | null;
  holiday_workdays: number | null;
  total_workdays: number | null;
  total_hours: number | null;
}): ParsedPayrollMetric[] {
  const out: ParsedPayrollMetric[] = [];
  const push = (
    metric_code: ParsedPayrollMetric["metric_code"],
    val: number | null,
    unit: "days" | "hours",
    source_column: WorkdayTemplateColumnDef["col"],
  ) => {
    if (val !== null) out.push({ metric_code, numeric_value: val, unit, source_column });
  };
  push("PREV_MONTH_WORKDAYS", row.prev_month_workdays, "days", "F");
  push("HC_WORKDAYS", row.hc_workdays, "days", "G");
  push("CN_WORKDAYS", row.cn_workdays, "days", "H");
  push("HOLIDAY_WORKDAYS", row.holiday_workdays, "days", "I");
  push("TOTAL_WORKDAYS", row.total_workdays, "days", "J");
  push("TOTAL_HOURS", row.total_hours, "hours", "K");
  return out;
}

/**
 * Parses and normalizes a partner Excel payroll workbook (`schema_v1` A:M).
 */
export async function parseWorkdayPayrollWorkbook(
  fileBytes: ArrayBuffer | Uint8Array,
  options: ParseWorkdayPayrollOptions = {},
): Promise<ParsedPayrollWorkbook> {
  const bytes = fileBytes instanceof Uint8Array ? fileBytes : new Uint8Array(fileBytes);
  if (bytes.byteLength === 0 || bytes.byteLength > WORKDAY_MAX_IMPORT_XLSX_BYTES) {
    return {
      ok: false,
      schema_version: WORKDAY_SCHEMA_VERSION,
      scenario_code: "FILE-02",
      error:
        bytes.byteLength === 0
          ? "Tệp Excel trống (0 byte)."
          : "Tệp Excel vượt quá dung lượng tối đa 10 MB.",
    };
  }

  const excel = await loadExcelJs();
  const workbook = new excel.Workbook();
  try {
    const arrayBuf = new ArrayBuffer(bytes.byteLength);
    new Uint8Array(arrayBuf).set(bytes);
    await workbook.xlsx.load(arrayBuf);
  } catch {
    return {
      ok: false,
      schema_version: WORKDAY_SCHEMA_VERSION,
      scenario_code: "FILE-02",
      error: "Không thể đọc tệp Excel (.xlsx) do sai định dạng hoặc tệp bị hỏng.",
    };
  }

  const sheet = pickWorksheet(workbook, options.sheetName);
  if (!sheet || sheet.rowCount === 0) {
    return {
      ok: false,
      schema_version: WORKDAY_SCHEMA_VERSION,
      scenario_code: "FILE-02",
      error: "Tệp Excel không có sheet hoặc không có dữ liệu.",
    };
  }

  const { headerRowNumber, columnErrors } = findHeaderRow(sheet);
  if (columnErrors.length > 0) {
    return {
      ok: false,
      schema_version: WORKDAY_SCHEMA_VERSION,
      scenario_code: "FILE-03",
      error: `Sai cấu trúc 13 cột chuẩn A:M (schema_v1): ${columnErrors.slice(0, 4).join("; ")}`,
      details: { headerRowNumber, columnErrors },
    };
  }

  const companyAliasMap = new Map<string, PayrollCompanyAlias>();
  for (const alias of options.companyAliases ?? []) {
    if (alias.active !== false) {
      companyAliasMap.set(normalizePayrollAliasKey(alias.normalized_alias || alias.raw_alias), alias);
    }
  }
  const recruiterAliasMap = new Map<string, PayrollRecruiterAlias>();
  for (const alias of options.recruiterAliases ?? []) {
    if (alias.active !== false) {
      recruiterAliasMap.set(normalizePayrollAliasKey(alias.normalized_alias || alias.raw_alias), alias);
    }
  }

  const dateOrder = options.dateOrder ?? "DMY";
  const maxRow = Math.min(sheet.rowCount, MAX_SCANNED_ROWS);
  let lastNonBlankExcelRow = headerRowNumber;
  for (let r = maxRow; r > headerRowNumber; r -= 1) {
    if (!isRowBlank(sheet.getRow(r))) {
      lastNonBlankExcelRow = r;
      break;
    }
  }
  const trailingBlankRows = Math.max(0, sheet.rowCount - lastNonBlankExcelRow);

  const fileAuditFlags = new Set<WorkdayScenarioCode>();
  if (trailingBlankRows > 0) {
    fileAuditFlags.add("FILE-07");
  }

  const rows: ParsedPayrollRow[] = [];
  const unmappedCompanyBuckets = new Map<string, UnmappedAliasSummary>();
  const unmappedRecruiterBuckets = new Map<string, UnmappedAliasSummary>();
  let templateGuideRowsSkipped = 0;

  for (let r = headerRowNumber + 1; r <= lastNonBlankExcelRow; r += 1) {
    const excelRow = sheet.getRow(r);
    if (isRowBlank(excelRow)) {
      fileAuditFlags.add("FILE-07");
      continue;
    }

    const sttRaw = inspectCell(excelRow.getCell(1)).rawText.trim();
    const companyRaw = inspectCell(excelRow.getCell(2)).rawText.trim();
    const rawNameCellText = inspectCell(excelRow.getCell(3)).rawText;

    // Skip untouched template guidance row
    if (sttRaw.toUpperCase() === "HD" && companyRaw.startsWith("VD:")) {
      templateGuideRowsSkipped += 1;
      continue;
    }
    // Skip summary/total footer rows
    if (
      companyRaw === "" &&
      inspectCell(excelRow.getCell(4)).rawText.trim() === "" &&
      /^(tổng|tổng cộng|total|cộng)$/i.test(rawNameCellText.trim())
    ) {
      fileAuditFlags.add("FILE-07");
      continue;
    }

    const rowIndex = rows.length + 1;
    const issues: WorkdayParseIssue[] = [];

    const cleanedName = await cleanWorkerNameCell(rawNameCellText);
    const companyNorm = normalizePayrollAliasKey(companyRaw);
    const companyAlias = companyNorm ? companyAliasMap.get(companyNorm) : undefined;
    const projectId = companyAlias?.project_id ?? null;

    if (companyNorm && !companyAlias) {
      const bucket = unmappedCompanyBuckets.get(companyNorm) ?? {
        normalized_alias: companyNorm,
        raw_samples: [],
        row_count: 0,
        row_indices: [],
      };
      if (!bucket.raw_samples.includes(companyRaw)) bucket.raw_samples.push(companyRaw);
      bucket.row_count += 1;
      bucket.row_indices.push(rowIndex);
      unmappedCompanyBuckets.set(companyNorm, bucket);
      fileAuditFlags.add("FILE-04");
    }

    const recruiterRaw = inspectCell(excelRow.getCell(12)).rawText.trim();
    const recruiterNorm = normalizePayrollAliasKey(recruiterRaw);
    let resolvedRecruiterUserId: string | null = null;
    let recruiterPoolCode: "SYSTEM_POOL" | null = null;

    if (SYSTEM_POOL_RECRUITER_KEYS.has(recruiterNorm)) {
      recruiterPoolCode = "SYSTEM_POOL";
    } else {
      const recAlias = recruiterAliasMap.get(recruiterNorm);
      if (recAlias) {
        resolvedRecruiterUserId = recAlias.app_user_id;
        recruiterPoolCode = recAlias.pool_code ?? (recAlias.app_user_id ? null : "SYSTEM_POOL");
      } else {
        const bucket = unmappedRecruiterBuckets.get(recruiterNorm) ?? {
          normalized_alias: recruiterNorm,
          raw_samples: [],
          row_count: 0,
          row_indices: [],
        };
        if (!bucket.raw_samples.includes(recruiterRaw)) bucket.raw_samples.push(recruiterRaw);
        bucket.row_count += 1;
        bucket.row_indices.push(rowIndex);
        unmappedRecruiterBuckets.set(recruiterNorm, bucket);
        fileAuditFlags.add("FILE-04");
      }
    }

    const joinDateRes = parseMixedDateCell(excelRow.getCell(4), "D", false, dateOrder);
    const leaveDateRes = parseMixedDateCell(excelRow.getCell(5), "E", true, dateOrder);
    issues.push(...joinDateRes.issues, ...leaveDateRes.issues);

    const prevMonthRes = parseNumericCell(excelRow.getCell(6), "F");
    const hcRes = parseNumericCell(excelRow.getCell(7), "G");
    const cnRes = parseNumericCell(excelRow.getCell(8), "H");
    const holidayRes = parseNumericCell(excelRow.getCell(9), "I");
    const totalWorkdaysRes = parseNumericCell(excelRow.getCell(10), "J");
    const totalHoursRes = parseNumericCell(excelRow.getCell(11), "K");

    issues.push(
      ...prevMonthRes.issues,
      ...hcRes.issues,
      ...cnRes.issues,
      ...holidayRes.issues,
      ...totalWorkdaysRes.issues,
      ...totalHoursRes.issues,
    );

    if (
      prevMonthRes.hadFormulaError ||
      hcRes.hadFormulaError ||
      cnRes.hadFormulaError ||
      holidayRes.hadFormulaError ||
      totalWorkdaysRes.hadFormulaError ||
      totalHoursRes.hadFormulaError ||
      issues.some((iss) => iss.code === "FORMULA_ERROR_CELL")
    ) {
      fileAuditFlags.add("FILE-05");
    }

    // PA 1A: never multiply K; flag multiplier formula or > 450 actual hours
    if (totalHoursRes.formula && MULTIPLIER_FORMULA_RE.test(totalHoursRes.formula)) {
      issues.push({
        code: "HOURS_FORMULA_MULTIPLIER",
        severity: "WARNING",
        column: "K",
        message: `Cột Tổng số giờ chứa công thức nhân (=${totalHoursRes.formula}). Theo PA 1A, cần ghi giờ thực tế ở K và tách hệ số sang M.`,
        detail: { formula: totalHoursRes.formula, parsed_hours: totalHoursRes.value },
      });
      fileAuditFlags.add("FILE-08");
    }
    if (totalHoursRes.value !== null && totalHoursRes.value > WORKDAY_MAX_HOURS_WARNING_THRESHOLD) {
      issues.push({
        code: "HOURS_ANOMALY_OVER_450",
        severity: "WARNING",
        column: "K",
        message: `Tổng số giờ (${totalHoursRes.value}) vượt ngưỡng ${WORKDAY_MAX_HOURS_WARNING_THRESHOLD} giờ/tháng.`,
        detail: { hours: totalHoursRes.value, threshold: WORKDAY_MAX_HOURS_WARNING_THRESHOLD },
      });
      fileAuditFlags.add("FILE-08");
    }

    // FILE-06: cross-check G + H + I == J
    const hasSplitWorkdays =
      hcRes.value !== null || cnRes.value !== null || holidayRes.value !== null;
    if (hasSplitWorkdays && totalWorkdaysRes.value !== null) {
      const expectedSum = round2(
        (hcRes.value ?? 0) + (cnRes.value ?? 0) + (holidayRes.value ?? 0),
      );
      if (Math.abs(expectedSum - totalWorkdaysRes.value) > 0.01) {
        issues.push({
          code: "WORKDAY_SUM_MISMATCH",
          severity: "WARNING",
          column: "J",
          message: `Tổng công (J=${totalWorkdaysRes.value}) không khớp G+H+I (${expectedSum}).`,
          detail: {
            hc: hcRes.value ?? 0,
            cn: cnRes.value ?? 0,
            holiday: holidayRes.value ?? 0,
            expected_sum: expectedSum,
            actual_total: totalWorkdaysRes.value,
            prev_month: prevMonthRes.value,
          },
        });
        fileAuditFlags.add("FILE-06");
      }
    }

    // 0 workdays & > 0 hours
    const effectiveWorkdays =
      totalWorkdaysRes.value ??
      (hasSplitWorkdays
        ? round2((hcRes.value ?? 0) + (cnRes.value ?? 0) + (holidayRes.value ?? 0))
        : null);
    if (
      effectiveWorkdays !== null &&
      effectiveWorkdays <= 0 &&
      totalHoursRes.value !== null &&
      totalHoursRes.value > 0
    ) {
      issues.push({
        code: "ZERO_WORKDAY_NONZERO_HOURS",
        severity: "WARNING",
        column: "K",
        message: `Số công = ${effectiveWorkdays} nhưng Tổng số giờ = ${totalHoursRes.value} (> 0).`,
      });
      fileAuditFlags.add("FILE-08");
    }

    // Missing required fields (B, C, J)
    if (!companyRaw) {
      issues.push({
        code: "MISSING_REQUIRED_FIELD",
        severity: "ERROR",
        column: "B",
        message: "Thiếu tên Công ty (cột B).",
      });
    }
    if (!cleanedName.cleanName) {
      issues.push({
        code: "MISSING_REQUIRED_FIELD",
        severity: "ERROR",
        column: "C",
        message: "Thiếu họ tên công nhân (cột C).",
      });
    }
    if (totalWorkdaysRes.value === null && !totalWorkdaysRes.hadFormulaError) {
      issues.push({
        code: "MISSING_REQUIRED_FIELD",
        severity: "ERROR",
        column: "J",
        message: "Thiếu TỔNG CÔNG (cột J).",
      });
    }

    const noteRaw = inspectCell(excelRow.getCell(13)).rawText.trim();
    const metrics = buildRowMetrics({
      prev_month_workdays: prevMonthRes.value,
      hc_workdays: hcRes.value,
      cn_workdays: cnRes.value,
      holiday_workdays: holidayRes.value,
      total_workdays: totalWorkdaysRes.value,
      total_hours: totalHoursRes.value,
    });

    rows.push({
      row_index: rowIndex,
      excel_row_number: r,
      stt_raw: sttRaw,
      company_raw: companyRaw,
      company_norm: companyNorm,
      project_id: projectId,
      worker_name_raw: cleanedName.maskedRaw,
      worker_name_clean: cleanedName.cleanName,
      worker_name_norm: cleanedName.normName,
      factory_worker_code_raw: cleanedName.factoryWorkerCode,
      team_leader_raw: cleanedName.teamLeader,
      duplicate_marker: cleanedName.duplicateMarker,
      extracted_cccd_hash: cleanedName.extractedCccdHash,
      has_embedded_cccd: cleanedName.hasEmbeddedCccd,
      join_date: joinDateRes.isoDate,
      join_date_raw: joinDateRes.rawDisplay,
      leave_date: leaveDateRes.isoDate,
      leave_date_raw: leaveDateRes.rawDisplay,
      is_currently_working: leaveDateRes.isCurrentlyWorking,
      prev_month_workdays: prevMonthRes.value,
      hc_workdays: hcRes.value,
      cn_workdays: cnRes.value,
      holiday_workdays: holidayRes.value,
      total_workdays: totalWorkdaysRes.value,
      total_hours: totalHoursRes.value,
      total_hours_formula: totalHoursRes.formula,
      recruiter_raw: recruiterRaw,
      recruiter_norm: recruiterNorm,
      resolved_recruiter_user_id: resolvedRecruiterUserId,
      recruiter_pool_code: recruiterPoolCode,
      note_raw: noteRaw,
      parse_issues: issues,
      metrics,
      raw_row: {
        stt: sttRaw || null,
        company: companyRaw || null,
        worker_name: cleanedName.maskedRaw || null,
        join_date: joinDateRes.rawDisplay || null,
        leave_date: leaveDateRes.rawDisplay || null,
        prev_month_workdays: prevMonthRes.value,
        hc_workdays: hcRes.value,
        cn_workdays: cnRes.value,
        holiday_workdays: holidayRes.value,
        total_workdays: totalWorkdaysRes.value,
        total_hours: totalHoursRes.value,
        recruiter: recruiterRaw || null,
        note: noteRaw || null,
      },
    });
  }

  if (rows.length === 0) {
    return {
      ok: false,
      schema_version: WORKDAY_SCHEMA_VERSION,
      scenario_code: "FILE-02",
      error: "File bảng công không có dòng dữ liệu hợp lệ nào.",
    };
  }

  // Flag DUPLICATE_NAME_IN_PROJECT_BATCH while preserving every row by row_index
  const groupCounts = new Map<string, ParsedPayrollRow[]>();
  for (const row of rows) {
    if (!row.worker_name_norm) continue;
    const scopeKey = `${row.project_id ?? row.company_norm}::${row.worker_name_norm}`;
    const list = groupCounts.get(scopeKey) ?? [];
    list.push(row);
    groupCounts.set(scopeKey, list);
  }
  for (const group of groupCounts.values()) {
    if (group.length > 1) {
      for (const row of group) {
        row.parse_issues.push({
          code: "DUPLICATE_NAME_IN_PROJECT_BATCH",
          severity: "INFO",
          column: "C",
          message: `Tên "${row.worker_name_clean}" xuất hiện ${group.length} lần trong cùng dự án/công ty ở lô này (giữ nguyên theo row_index=${row.row_index}).`,
          detail: {
            occurrences: group.length,
            row_indices: group.map((g) => g.row_index),
          },
        });
      }
    }
  }

  const issueCounts = buildEmptyIssueCounts();
  for (const row of rows) {
    for (const issue of row.parse_issues) {
      issueCounts[issue.code] += 1;
    }
  }

  return {
    ok: true,
    schema_version: WORKDAY_SCHEMA_VERSION,
    sheet_name: sheet.name,
    header_row_number: headerRowNumber,
    total_data_rows: rows.length,
    trailing_blank_rows_stripped: trailingBlankRows,
    template_guide_rows_skipped: templateGuideRowsSkipped,
    file_audit_flags: Array.from(fileAuditFlags).sort(),
    rows,
    unmapped_companies: Array.from(unmappedCompanyBuckets.values()),
    unmapped_recruiters: Array.from(unmappedRecruiterBuckets.values()),
    issue_counts: issueCounts,
  };
}
