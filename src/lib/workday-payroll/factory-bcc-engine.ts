/**
 * Universal Factory BCC Streaming Engine (.xlsx + .xls).
 *
 * Design & safety invariants:
 * - Bounded memory: MAX_FILE_BYTES = 15 MB, MAX_SCAN_COLS = 160, MAX_SCAN_ROWS = 250_000.
 * - `.xlsx`: streams via `ExcelJS.stream.xlsx.WorkbookReader` (NEVER `wb.xlsx.load()`).
 *   Pre-reads tiny ZIP workbook metadata (`xl/workbook.xml` + rels) to avoid ExcelJS 4.4.0's
 *   zip-entry ordering bug (`this.model` undefined when sheet comes before workbook.xml) and
 *   always resolve exact sheet names & date1904 flag.
 * - `.xls`: reads binary OLE2/CFB BIFF8 via `biff8-xls-reader.ts` (zero formula eval).
 * - Zero-PII guarantee: any 12-digit CCCD (in dedicated column OR embedded in worker name) is
 *   hashed to SHA-256 hex in RAM and immediately stripped/masked. Raw CCCD is NEVER returned.
 * - Supports all 4 factory archetypes:
 *   1. MULTI_ROW_SHIFT_MATRIX (4-row Value bilingual CN-VN, 6-row Jahwa, 9-row Shinsung + meals)
 *   2. DAILY_PUNCH_LOG (DKT 163k+ rows, Value Sheet2 — O(unique workers) streaming aggregation)
 *   3. DAILY_TRIPLE_COL_MATRIX (Partron 3 cols/date: Giờ vào | Giờ về | Giờ làm việc)
 *   4. FLAT_SUMMARY_ROW (Haesung 2-row header & backward-compat schema_v1 13 cols)
 */

import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import { inflateRawSync } from "node:zlib";
import type ExcelJS from "exceljs";
import {
  isOle2CfbMagic,
  readBiff8XlsWorkbook,
  type Biff8CellValue,
  type Biff8MergedRange,
} from "./biff8-xls-reader.ts";
import { normalizePayrollAliasKey } from "./contract.ts";

export const FACTORY_BCC_MAX_FILE_BYTES = 15 * 1024 * 1024;
export const FACTORY_BCC_MAX_SCAN_COLS = 160;
export const FACTORY_BCC_MAX_SCAN_ROWS = 250_000;
export const FACTORY_BCC_INSPECT_SAMPLE_ROWS = 25;

export const FACTORY_BCC_ARCHETYPES = [
  "MULTI_ROW_SHIFT_MATRIX",
  "DAILY_PUNCH_LOG",
  "DAILY_TRIPLE_COL_MATRIX",
  "FLAT_SUMMARY_ROW",
] as const;

export type FactoryBccArchetype = (typeof FACTORY_BCC_ARCHETYPES)[number];

export type ShiftBucketKey =
  | "regular_day_100_h"
  | "regular_night_130_h"
  | "ot_day_150_h"
  | "ot_night_150_h"
  | "ot_night_200_h"
  | "sunday_day_200_h"
  | "sunday_night_270_h"
  | "holiday_day_300_h"
  | "holiday_night_390_h"
  | "night_allowance_30_h"
  | "paid_leave_h"
  | "unpaid_leave_h"
  | "absent_h"
  | "late_minutes"
  | "early_leave_minutes"
  | "meal_count"
  | "total_workdays"
  | "total_hours";

export type BccColumnMap = {
  stt_col?: number | null;
  employee_code_col?: number | null;
  worker_name_col?: number | null;
  cccd_col?: number | null;
  recruiter_col?: number | null;
  join_date_col?: number | null;
  leave_date_col?: number | null;
  department_col?: number | null;
  company_col?: number | null;
  shift_label_col?: number | null;
  // DAILY_PUNCH_LOG columns
  work_date_col?: number | null;
  punch_in_col?: number | null;
  punch_out_col?: number | null;
  work_hours_col?: number | null;
  ot_hours_col?: number | null;
  shift_type_col?: number | null;
  leave_code_col?: number | null;
  // Matrix date column range (1-based inclusive; ignores auxiliary tables outside this range)
  date_col_start?: number | null;
  date_col_end?: number | null;
  cols_per_date?: number | null;
  triple_hours_offset?: number | null;
  // Direct summary/total columns (FLAT_SUMMARY_ROW & optional fallback totals)
  total_cols?: Partial<Record<ShiftBucketKey, number | null>>;
  // Legacy schema_v1 workday breakdown columns
  prev_month_workdays_col?: number | null;
  hc_workdays_col?: number | null;
  cn_workdays_col?: number | null;
  holiday_workdays_col?: number | null;
  note_col?: number | null;
};

export type BccProfileConfig = {
  archetype: FactoryBccArchetype;
  sheet_name?: string | null;
  header_row: number;
  sub_header_row?: number | null;
  data_start_row: number;
  rows_per_worker?: number | null;
  date_header_row?: number | null;
  date_order?: "DMY" | "MDY";
  hours_per_workday?: number;
  shift_label_map?: Record<string, ShiftBucketKey>;
  columns: BccColumnMap;
};

export type FactoryBccOptions = {
  target_period_month?: string | null;
  cycle_start_date?: string | null;
  cycle_end_date?: string | null;
  sheet_name?: string | null;
  date_order?: "DMY" | "MDY";
  hours_per_workday?: number;
};

export type DailyBreakdownEntry = {
  regular_day: number;
  regular_night: number;
  ot_150: number;
  ot_200: number;
  sunday: number;
  holiday: number;
  leave_code: string | null;
};

export type FactoryBccRecruiterSample = {
  raw_label: string;
  normalized_key: string;
  sample_count: number;
};

export type FactoryBccSheetSummary = {
  index: number;
  name: string;
  sample_row_count: number;
  detected_col_count: number;
  detected_archetype: FactoryBccArchetype;
  confidence: number;
};

export type FactoryBccPreviewRow = {
  row_number: number;
  cells: string[];
};

export type FactoryBccInspectSuccess = {
  ok: true;
  file_name: string;
  file_ext: "xlsx" | "xls";
  file_bytes: number;
  selected_sheet_name: string;
  sheets: FactoryBccSheetSummary[];
  detected_archetype: FactoryBccArchetype;
  confidence: number;
  detection_reasons: string[];
  proposed_config: BccProfileConfig;
  detected_date_range: { start_date: string | null; end_date: string | null };
  header_preview: Array<{ col: number; col_letter: string; label: string }>;
  preview_rows: FactoryBccPreviewRow[];
  distinct_recruiters: FactoryBccRecruiterSample[];
  warnings: string[];
};

export type FactoryBccInspectFailure = {
  ok: false;
  file_name: string;
  file_ext: "xlsx" | "xls" | "unknown";
  error_code:
    | "FILE_EMPTY"
    | "FILE_TOO_LARGE"
    | "UNSUPPORTED_FORMAT"
    | "CORRUPT_WORKBOOK"
    | "NO_WORKSHEETS";
  error: string;
};

export type FactoryBccInspectResult = FactoryBccInspectSuccess | FactoryBccInspectFailure;

export type ParsedFactoryBccRow = {
  row_index: number;
  source_excel_row: number;
  employee_code_raw: string | null;
  worker_name_raw: string;
  worker_name_norm: string;
  extracted_cccd_hash: string | null;
  cccd_masked: string | null;
  recruiter_raw: string | null;
  recruiter_norm: string | null;
  join_date_iso: string | null;
  leave_date_iso: string | null;
  is_currently_working: boolean;
  department_raw: string | null;
  company_raw: string | null;
  note_raw: string | null;
  regular_day_100_h: number;
  regular_night_130_h: number;
  ot_day_150_h: number;
  ot_night_150_h: number;
  ot_night_200_h: number;
  sunday_day_200_h: number;
  sunday_night_270_h: number;
  holiday_day_300_h: number;
  holiday_night_390_h: number;
  night_allowance_30_h: number;
  paid_leave_h: number;
  unpaid_leave_h: number;
  absent_h: number;
  late_minutes: number;
  early_leave_minutes: number;
  meal_count: number;
  total_workdays: number;
  total_hours: number;
  daily_breakdown_json: Record<string, DailyBreakdownEntry>;
  warnings: string[];
};

export type ParsedFactoryBccSuccess = {
  ok: true;
  file_name: string;
  file_ext: "xlsx" | "xls";
  sheet_name: string;
  archetype: FactoryBccArchetype;
  config_used: BccProfileConfig;
  detected_date_range: { start_date: string | null; end_date: string | null };
  total_source_rows_scanned: number;
  total_workers: number;
  distinct_recruiters: FactoryBccRecruiterSample[];
  rows: ParsedFactoryBccRow[];
  warnings: string[];
};

export type ParsedFactoryBccFailure = {
  ok: false;
  file_name: string;
  file_ext: "xlsx" | "xls" | "unknown";
  error_code:
    | "FILE_EMPTY"
    | "FILE_TOO_LARGE"
    | "UNSUPPORTED_FORMAT"
    | "CORRUPT_WORKBOOK"
    | "NO_WORKSHEETS"
    | "SHEET_NOT_FOUND"
    | "INVALID_CONFIG";
  error: string;
};

export type ParsedFactoryBccResult = ParsedFactoryBccSuccess | ParsedFactoryBccFailure;

// ---------------------------------------------------------------------------
// Internal Cell Representation & Helpers
// ---------------------------------------------------------------------------

type RawCell =
  | { kind: "empty" }
  | { kind: "string"; value: string }
  | { kind: "number"; value: number; isDateFmt?: boolean }
  | { kind: "date"; value: Date }
  | { kind: "boolean"; value: boolean }
  | { kind: "error"; error: string };

type SparseRow = Map<number, RawCell>;

const EMPTY_CELL: RawCell = { kind: "empty" };
const EXCEL_ERR_RE = /^#(REF!|VALUE!|N\/A|DIV\/0!|NAME\?|NUM!|NULL!|GETTING_DATA)$/i;
const CCCD_12_GLOBAL_RE = /(?<!\d)(\d{12})(?!\d)/g;
const CCCD_12_SINGLE_RE = /(?<!\d)(\d{12})(?!\d)/;
const JAHWA_CCCD_GLOBAL_RE = /(?<![A-Za-z0-9])R\s*(\d{3,8})\s*[-–—.]\s*(\d{4,9})(?![A-Za-z0-9])/gi;
const JAHWA_CCCD_SINGLE_RE = /(?<![A-Za-z0-9])R\s*(\d{3,8})\s*[-–—.]\s*(\d{4,9})(?![A-Za-z0-9])/i;
const APOS_CCCD_GLOBAL_RE = /['‘’](\d{9,12})(?!\d)/g;
const CMND_9_GLOBAL_RE = /(?<!\d)(\d{9})(?!\d)/g;
const CMND_9_IN_NAME_GLOBAL_RE = /(^|[\s([{'‘’\-–—])['‘’]?(\d{9})(?!\d)/g;
const BORROWED_ID_HYPHEN_RE =
  /^([A-Za-zÀ-ỹ]+(?:\s+[A-Za-zÀ-ỹ]+)+)\s+[-–—]\s*([A-Za-zÀ-ỹ]+(?:\s+[A-Za-zÀ-ỹ]+){0,2})$/;
const NOISE_EMP_CODE_RE = /^(?:0+(?:\.0+)?|[-–—_./\\*+=]+|n\/?a|null|none)$/i;
const HANZI_RE = /[\u4E00-\u9FFF\u3400-\u4DBF\uF900-\uFAFF\u3000-\u303F]+/g;
const ZIP_MAGIC_0 = 0x50;
const ZIP_MAGIC_1 = 0x4b;

const LEAVE_CODE_TOKENS = new Set([
  "p",
  "pn",
  "kp",
  "kl",
  "nb",
  "ts",
  "om",
  "off",
  "al",
  "ul",
  "sl",
  "ml",
  "v",
  "nghi",
  "phep",
]);

const RECRUITER_NOISE_KEYS = new Set([
  "",
  "n a",
  "na",
  "on",
  "off",
  "dang lam",
  "nghi viec",
  "nghi",
  "nguoi tuyen",
  "nhan vien",
  "nv tuyen dung",
  "tuyen dung",
  "recruiter",
  "stt",
  "tong",
  "tong cong",
  "total",
  "cong",
  "ghi chu",
  "note",
  "chinh thuc",
  "thoi vu",
  "nha may",
  "xuong",
  "bo phan",
  "ca ngay",
  "ca dem",
  "tang ca",
  "suat an",
  "ho ten",
  "ma nv",
]);

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function maskCccdInText(text: string): string {
  if (!text) return text;
  return text
    .replace(JAHWA_CCCD_GLOBAL_RE, (full, p1: string, p2: string) => {
      const digits = `${p1}${p2}`;
      return digits.length >= 9 && digits.length <= 12 ? `***${digits.slice(-4)}` : full;
    })
    .replace(APOS_CCCD_GLOBAL_RE, (_full, digits: string) => `***${digits.slice(-4)}`)
    .replace(CCCD_12_GLOBAL_RE, (_full, digits: string) => `***${digits.slice(-4)}`);
}

function normalizeEmployeeCode(rawEmpCodeText: string): string | null {
  let empCode = stripLeadingApostrophe(rawEmpCodeText).replace(/\s+/g, " ").trim() || null;
  if (!empCode) return null;
  if (EXCEL_ERR_RE.test(empCode) || NOISE_EMP_CODE_RE.test(empCode)) return null;
  empCode = maskCccdInText(empCode);
  return empCode || null;
}

function extractJahwaCccdDigits(raw: string): string | null {
  const m = JAHWA_CCCD_SINGLE_RE.exec(raw);
  if (!m) return null;
  const digits = `${m[1]}${m[2]}`;
  return digits.length >= 9 && digits.length <= 12 ? digits : null;
}

function extractPrimaryWorkerName(cleanName: string): string {
  const borrowed = BORROWED_ID_HYPHEN_RE.exec(cleanName);
  if (borrowed && borrowed[1].trim().length >= 4) {
    return borrowed[1].trim();
  }
  return cleanName;
}

function colNumberToLetter(col: number): string {
  let n = col;
  let out = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out || "A";
}

function isZipMagic(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 4 &&
    bytes[0] === ZIP_MAGIC_0 &&
    bytes[1] === ZIP_MAGIC_1 &&
    (bytes[2] === 0x03 || bytes[2] === 0x05 || bytes[2] === 0x07) &&
    (bytes[3] === 0x04 || bytes[3] === 0x06 || bytes[3] === 0x08)
  );
}

function detectFileFormat(bytes: Uint8Array, fileName: string): "xlsx" | "xls" | "unknown" {
  if (isOle2CfbMagic(bytes)) return "xls";
  if (isZipMagic(bytes)) return "xlsx";
  const lower = fileName.toLowerCase();
  if (lower.endsWith(".xls")) return "unknown";
  if (lower.endsWith(".xlsx")) return "unknown";
  return "unknown";
}

function stripLeadingApostrophe(s: string): string {
  const trimmed = s.trim();
  return trimmed.startsWith("'") ? trimmed.slice(1).trim() : trimmed;
}

function isGuideOrNonDataSheet(name: string): boolean {
  const norm = normalizePayrollAliasKey(name);
  return (
    norm === "huong dan" ||
    norm === "guide" ||
    norm === "readme" ||
    norm === "instructions" ||
    norm === "lookup" ||
    norm === "ref"
  );
}

function isFooterSummaryLabel(text: string): boolean {
  const norm = normalizePayrollAliasKey(text);
  if (
    norm === "tong" ||
    norm === "tong cong" ||
    norm === "total" ||
    norm === "cong" ||
    norm === "sum" ||
    norm === "grand total" ||
    norm === "subtotal"
  ) {
    return true;
  }
  return /^(合计|小计|总计|總計)/.test(text.trim());
}

function isRecruiterNoise(raw: string): boolean {
  const trimmed = stripLeadingApostrophe(raw);
  if (!trimmed) return true;
  if (EXCEL_ERR_RE.test(trimmed)) return true;
  if (/^[-–—_./\\*+=]+$/.test(trimmed)) return true;
  if (/^\d+(?:[.,]\d+)?$/.test(trimmed)) return true;
  if (/^\d{4}[-/.]\d{1,2}[-/.]\d{1,2}$/.test(trimmed)) return true;
  if (/^\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}$/.test(trimmed)) return true;
  // Filter out pure Hanzi/CJK strings (no Latin letters left after stripping Hanzi)
  const withoutHanzi = trimmed.replace(HANZI_RE, "").trim();
  if (!withoutHanzi || !/[a-zA-ZÀ-ỹ]/.test(withoutHanzi)) return true;
  const norm = normalizePayrollAliasKey(withoutHanzi);
  if (RECRUITER_NOISE_KEYS.has(norm)) return true;
  if (norm.length < 2 || norm.length > 60) return true;
  return false;
}

function cleanRecruiterRaw(raw: string): string | null {
  const stripped = stripLeadingApostrophe(raw).normalize("NFC");
  if (isRecruiterNoise(stripped)) return null;
  // Remove any Hanzi fragments and mask any accidental 12-digit CCCD
  const cleaned = maskCccdInText(stripped.replace(HANZI_RE, " ").replace(/\s+/g, " ").trim());
  if (isRecruiterNoise(cleaned)) return null;
  return cleaned;
}

// ---------------------------------------------------------------------------
// Date Utilities (including Excel Year-1900 bug repair & cross-month cycles)
// ---------------------------------------------------------------------------

function formatIsoDateUtc(date: Date): string | null {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return null;
  const y = date.getUTCFullYear();
  if (y < 1899 || y > 2999) return null;
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  const d = String(date.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function buildIsoDate(year: number, month: number, day: number): string | null {
  if (year < 1900 || year > 2999 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (dt.getUTCFullYear() !== year || dt.getUTCMonth() !== month - 1 || dt.getUTCDate() !== day) {
    return null;
  }
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function excelSerialToUtcDate(serial: number, date1904: boolean): Date | null {
  if (!Number.isFinite(serial) || serial < 0 || serial > 2958465) return null;
  const whole = Math.floor(serial);
  if (whole === 0) return null;
  const epochMs = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30);
  return new Date(epochMs + whole * 86_400_000);
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function shiftMonth(year: number, month: number, deltaMonths: number): { year: number; month: number } {
  const total = year * 12 + (month - 1) + deltaMonths;
  return {
    year: Math.floor(total / 12),
    month: ((total % 12) + 12) % 12 + 1,
  };
}

function parseTargetPeriodMonth(
  targetPeriodMonth?: string | null,
  cycleEndDate?: string | null,
  cycleStartDate?: string | null,
): { year: number; month: number } | null {
  const m1 = /^(\d{4})-(0[1-9]|1[0-2])$/.exec((targetPeriodMonth ?? "").trim());
  if (m1) return { year: Number(m1[1]), month: Number(m1[2]) };
  const m2 = /^(\d{4})-(0[1-9]|1[0-2])-\d{2}$/.exec((cycleEndDate ?? "").trim());
  if (m2) return { year: Number(m2[1]), month: Number(m2[2]) };
  const m3 = /^(\d{4})-(0[1-9]|1[0-2])-\d{2}$/.exec((cycleStartDate ?? "").trim());
  if (m3) return { year: Number(m3[1]), month: Number(m3[2]) };
  return null;
}

function isSundayIso(isoDate: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (!m) return false;
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return dt.getUTCDay() === 0;
}

/**
 * Repairs Excel year-1900 date bug (e.g. `1900-01-26` created when a day integer like `26`
 * is formatted as a Date in Excel) using target_period_month.
 */
function repairYear1900Iso(iso: string, anchor: { year: number; month: number } | null): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (y >= 1990) return iso;
  if (y === 1899) return null;
  if (y === 1900 && anchor) {
    // 1900-01-26 -> day 26 of target_period_month (clamped to month length if needed)
    const maxD = daysInMonth(anchor.year, anchor.month);
    const day = Math.min(d, maxD);
    if (mo === 1 || mo === 2) {
      return buildIsoDate(anchor.year, anchor.month, day);
    }
  }
  return null;
}

function cellToPlainString(cell: RawCell): string {
  switch (cell.kind) {
    case "empty":
      return "";
    case "string":
      return stripLeadingApostrophe(cell.value);
    case "number":
      return Number.isFinite(cell.value) ? String(cell.value) : "";
    case "date":
      return formatIsoDateUtc(cell.value) ?? "";
    case "boolean":
      return cell.value ? "TRUE" : "FALSE";
    case "error":
      return cell.error;
  }
}

function cellToNumeric(cell: RawCell): number | null {
  if (cell.kind === "number") {
    return Number.isFinite(cell.value) ? cell.value : null;
  }
  if (cell.kind === "string") {
    const trimmed = stripLeadingApostrophe(cell.value);
    if (!trimmed || EXCEL_ERR_RE.test(trimmed)) return null;
    const normalized = /^-?\d+,\d{1,2}$/.test(trimmed)
      ? trimmed.replace(",", ".")
      : trimmed.replace(/,/g, "");
    if (/^-?\d+(?:\.\d+)?$/.test(normalized)) {
      const n = Number(normalized);
      return Number.isFinite(n) ? n : null;
    }
  }
  return null;
}

/**
 * Parses a time-of-day cell (either Excel fraction 0..1, Date with time, or "HH:MM" / "HH:MM:SS")
 * into minutes since midnight (0..1439).
 */
function cellToTimeMinutes(cell: RawCell): number | null {
  if (cell.kind === "number" && Number.isFinite(cell.value)) {
    const frac = cell.value - Math.floor(cell.value);
    if (cell.value >= 0 && cell.value < 1) {
      return Math.round(cell.value * 1440);
    }
    if (cell.isDateFmt && frac > 0) {
      return Math.round(frac * 1440);
    }
    return null;
  }
  if (cell.kind === "date") {
    return cell.value.getUTCHours() * 60 + cell.value.getUTCMinutes();
  }
  if (cell.kind === "string") {
    const m = /(?:^|\s)(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(stripLeadingApostrophe(cell.value));
    if (m) {
      const hh = Number(m[1]);
      const mm = Number(m[2]);
      if (hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59) {
        return hh * 60 + mm;
      }
    }
  }
  return null;
}

function parseDateCell(
  cell: RawCell,
  options: {
    isLeaveDate: boolean;
    date1904: boolean;
    dateOrder: "DMY" | "MDY";
    anchor: { year: number; month: number } | null;
    allowYear1900Repair?: boolean;
  },
): { iso: string | null; isActive: boolean } {
  if (cell.kind === "empty") {
    return { iso: null, isActive: options.isLeaveDate };
  }
  if (cell.kind === "error") {
    // Requirement: treat #N/A (and formula errors on leave_date) as active/null without error
    return { iso: null, isActive: options.isLeaveDate };
  }
  if (cell.kind === "boolean") {
    return { iso: null, isActive: options.isLeaveDate };
  }
  if (cell.kind === "date") {
    const iso = formatIsoDateUtc(cell.value);
    if (!iso || iso === "1899-12-30" || iso === "1899-12-31") {
      return { iso: null, isActive: options.isLeaveDate };
    }
    if (iso.startsWith("1900-")) {
      if (options.allowYear1900Repair) {
        const repaired = repairYear1900Iso(iso, options.anchor);
        return { iso: repaired, isActive: false };
      }
      return { iso: null, isActive: options.isLeaveDate };
    }
    return { iso, isActive: false };
  }
  if (cell.kind === "number") {
    if (!Number.isFinite(cell.value) || Math.floor(cell.value) <= 0) {
      return { iso: null, isActive: options.isLeaveDate };
    }
    const whole = Math.floor(cell.value);
    // Serial 1..65 is year 1900 in Excel 1900 system
    if (!options.date1904 && whole >= 1 && whole <= 65) {
      if (options.allowYear1900Repair) {
        const dt = excelSerialToUtcDate(whole, false);
        const iso = dt ? formatIsoDateUtc(dt) : null;
        return { iso: iso ? repairYear1900Iso(iso, options.anchor) : null, isActive: false };
      }
      return { iso: null, isActive: options.isLeaveDate };
    }
    if (whole >= 25000 && whole <= 90000) {
      const dt = excelSerialToUtcDate(whole, options.date1904);
      const iso = dt ? formatIsoDateUtc(dt) : null;
      return { iso, isActive: false };
    }
    return { iso: null, isActive: options.isLeaveDate };
  }

  // String date parsing
  const raw = stripLeadingApostrophe(cell.value);
  if (!raw || EXCEL_ERR_RE.test(raw)) {
    return { iso: null, isActive: options.isLeaveDate };
  }
  const norm = normalizePayrollAliasKey(raw);
  if (
    options.isLeaveDate &&
    (norm === "on" ||
      norm === "0" ||
      norm === "na" ||
      norm === "n a" ||
      norm === "dang lam" ||
      raw === "在职" ||
      raw === "-" ||
      raw === "—" ||
      raw === "30/12/1899" ||
      raw === "1899-12-30")
  ) {
    return { iso: null, isActive: true };
  }

  const datePart = raw
    .replace(/[T\s]+\d{1,2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?$/i, "")
    .trim();

  // YYYY-MM-DD / YYYY/MM/DD / YYYY.MM.DD
  const isoM = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(datePart);
  if (isoM) {
    const y = Number(isoM[1]);
    const mo = Number(isoM[2]);
    const d = Number(isoM[3]);
    if (y === 1899) return { iso: null, isActive: options.isLeaveDate };
    if (y === 1900) {
      if (options.allowYear1900Repair) {
        const rawIso = buildIsoDate(y, mo, d);
        return { iso: rawIso ? repairYear1900Iso(rawIso, options.anchor) : null, isActive: false };
      }
      return { iso: null, isActive: options.isLeaveDate };
    }
    return { iso: buildIsoDate(y, mo, d), isActive: false };
  }

  // DD/MM/YYYY or MM/DD/YYYY
  const dmy4 = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(datePart);
  if (dmy4) {
    const a = Number(dmy4[1]);
    const b = Number(dmy4[2]);
    const y = Number(dmy4[3]);
    if (y === 1899) return { iso: null, isActive: options.isLeaveDate };
    const { day, month } = resolveDayMonth(a, b, options.dateOrder);
    if (y === 1900) {
      if (options.allowYear1900Repair) {
        const rawIso = buildIsoDate(y, month, day);
        return { iso: rawIso ? repairYear1900Iso(rawIso, options.anchor) : null, isActive: false };
      }
      return { iso: null, isActive: options.isLeaveDate };
    }
    return { iso: buildIsoDate(y, month, day), isActive: false };
  }

  // DD/MM/YY
  const dmy2 = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2})$/.exec(datePart);
  if (dmy2) {
    const a = Number(dmy2[1]);
    const b = Number(dmy2[2]);
    const yy = Number(dmy2[3]);
    const y = yy >= 70 ? 1900 + yy : 2000 + yy;
    const { day, month } = resolveDayMonth(a, b, options.dateOrder);
    return { iso: buildIsoDate(y, month, day), isActive: false };
  }

  // DD/MM without year (use anchor year)
  const dm = /^(\d{1,2})[-/.](\d{1,2})$/.exec(datePart);
  if (dm && options.anchor) {
    const a = Number(dm[1]);
    const b = Number(dm[2]);
    const { day, month } = resolveDayMonth(a, b, options.dateOrder);
    let y = options.anchor.year;
    if (options.anchor.month === 1 && month === 12) y -= 1;
    else if (options.anchor.month === 12 && month === 1) y += 1;
    return { iso: buildIsoDate(y, month, day), isActive: false };
  }

  return { iso: null, isActive: false };
}

function resolveDayMonth(
  first: number,
  second: number,
  order: "DMY" | "MDY",
): { day: number; month: number } {
  if (first > 12 && second <= 12) return { day: first, month: second };
  if (second > 12 && first <= 12) return { day: second, month: first };
  return order === "MDY" ? { day: second, month: first } : { day: first, month: second };
}

type DateHeaderToken =
  | { kind: "full"; col: number; iso: string }
  | { kind: "day_month"; col: number; day: number; month: number }
  | { kind: "day_only"; col: number; day: number; fromYear1900: boolean };

function classifyDateHeaderCell(
  col: number,
  cell: RawCell,
  date1904: boolean,
  dateOrder: "DMY" | "MDY",
): DateHeaderToken | null {
  if (cell.kind === "empty" || cell.kind === "error" || cell.kind === "boolean") return null;

  if (cell.kind === "date") {
    const iso = formatIsoDateUtc(cell.value);
    if (!iso) return null;
    const y = cell.value.getUTCFullYear();
    if (y >= 2000 && y <= 2099) {
      return { kind: "full", col, iso };
    }
    if (y === 1900) {
      // Excel year-1900 date bug (e.g. 1900-01-26 or 1900-02-01 from =prev+1)
      return { kind: "day_only", col, day: cell.value.getUTCDate(), fromYear1900: true };
    }
    return null;
  }

  if (cell.kind === "number") {
    if (!Number.isFinite(cell.value)) return null;
    const whole = Math.floor(cell.value);
    // Plain day integer 1..31 (or Excel serial 1..65 formatted as date -> 1900 bug)
    if (whole >= 1 && whole <= 31 && Math.abs(cell.value - whole) < 1e-6) {
      if (cell.isDateFmt && !date1904) {
        return { kind: "day_only", col, day: whole, fromYear1900: true };
      }
      return { kind: "day_only", col, day: whole, fromYear1900: false };
    }
    if (cell.isDateFmt && !date1904 && whole >= 32 && whole <= 65) {
      const dt = excelSerialToUtcDate(whole, false);
      if (dt && dt.getUTCFullYear() === 1900) {
        return { kind: "day_only", col, day: dt.getUTCDate(), fromYear1900: true };
      }
    }
    if (whole >= 36526 && whole <= 73050) {
      // 2000-01-01 to 2099-12-31
      const dt = excelSerialToUtcDate(whole, date1904);
      const iso = dt ? formatIsoDateUtc(dt) : null;
      if (iso) return { kind: "full", col, iso };
    }
    return null;
  }

  // String cell
  const raw = stripLeadingApostrophe(cell.value);
  if (!raw) return null;
  const firstLine = raw.split(/\r?\n/)[0].trim();

  // ISO YYYY-MM-DD
  const isoM = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(firstLine);
  if (isoM) {
    const y = Number(isoM[1]);
    const mo = Number(isoM[2]);
    const d = Number(isoM[3]);
    if (y === 1900) {
      return { kind: "day_only", col, day: d, fromYear1900: true };
    }
    if (y >= 2000 && y <= 2099) {
      const iso = buildIsoDate(y, mo, d);
      if (iso) return { kind: "full", col, iso };
    }
    return null;
  }

  // DD/MM/YYYY
  const dmy4 = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(firstLine);
  if (dmy4) {
    const y = Number(dmy4[3]);
    const { day, month } = resolveDayMonth(Number(dmy4[1]), Number(dmy4[2]), dateOrder);
    if (y === 1900) return { kind: "day_only", col, day, fromYear1900: true };
    if (y >= 2000 && y <= 2099) {
      const iso = buildIsoDate(y, month, day);
      if (iso) return { kind: "full", col, iso };
    }
    return null;
  }

  // DD/MM/YY
  const dmy2 = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2})$/.exec(firstLine);
  if (dmy2) {
    const yy = Number(dmy2[3]);
    const y = yy >= 70 ? 1900 + yy : 2000 + yy;
    const { day, month } = resolveDayMonth(Number(dmy2[1]), Number(dmy2[2]), dateOrder);
    const iso = buildIsoDate(y, month, day);
    if (iso) return { kind: "full", col, iso };
    return null;
  }

  // DD/MM or "26/11 (T4)" or "11月26日"
  const dm = /^(\d{1,2})[-/.](\d{1,2})(?:\s.*)?$/.exec(firstLine);
  if (dm) {
    const { day, month } = resolveDayMonth(Number(dm[1]), Number(dm[2]), dateOrder);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return { kind: "day_month", col, day, month };
    }
  }
  const cnDm = /^(\d{1,2})月(\d{1,2})日?$/.exec(firstLine);
  if (cnDm) {
    const month = Number(cnDm[1]);
    const day = Number(cnDm[2]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return { kind: "day_month", col, day, month };
    }
  }

  // "Ngày 26" or plain "26"
  const dayOnlyM = /^(?:ng[aà]y\s*|day\s*)?(\d{1,2})(?:日)?$/i.exec(firstLine);
  if (dayOnlyM) {
    const day = Number(dayOnlyM[1]);
    if (day >= 1 && day <= 31) {
      return { kind: "day_only", col, day, fromYear1900: false };
    }
  }

  return null;
}

/**
 * Resolves a sequence of date header tokens into `Map<col, "YYYY-MM-DD">`, accurately
 * repairing Excel year-1900 bugs and cross-month wrap sequences (e.g. 26/11..26/12, 20/10..19/11).
 */
function resolveDateHeaderMap(
  tokens: DateHeaderToken[],
  options: FactoryBccOptions,
): { colToDate: Map<number, string>; startDate: string | null; endDate: string | null; repaired1900: boolean } {
  const colToDate = new Map<number, string>();
  if (tokens.length === 0) {
    return { colToDate, startDate: null, endDate: null, repaired1900: false };
  }

  // Determine anchor (year, month)
  let anchor = parseTargetPeriodMonth(
    options.target_period_month,
    options.cycle_end_date,
    options.cycle_start_date,
  );
  if (!anchor) {
    const lastFull = [...tokens].reverse().find((t) => t.kind === "full");
    if (lastFull && lastFull.kind === "full") {
      anchor = { year: Number(lastFull.iso.slice(0, 4)), month: Number(lastFull.iso.slice(5, 7)) };
    } else {
      const now = new Date();
      anchor = { year: now.getUTCFullYear(), month: now.getUTCMonth() + 1 };
    }
  }

  let repaired1900 = false;
  // Detect wrap point for day_only sequences (e.g., 26..30, 1..26 or 20..31, 1..19)
  let wrapIndex = -1;
  for (let i = 1; i < tokens.length; i += 1) {
    const prev = tokens[i - 1];
    const curr = tokens[i];
    if (prev.kind === "day_only" && curr.kind === "day_only" && curr.day < prev.day) {
      wrapIndex = i;
      break;
    }
  }

  const prevMonthAnchor = shiftMonth(anchor.year, anchor.month, -1);

  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (tok.kind === "full") {
      colToDate.set(tok.col, tok.iso);
      continue;
    }
    if (tok.kind === "day_month") {
      let y = anchor.year;
      if (anchor.month === 1 && tok.month === 12) y -= 1;
      else if (anchor.month === 12 && tok.month === 1) y += 1;
      else if (tok.month > anchor.month && tok.month - anchor.month >= 6) y -= 1;
      const iso = buildIsoDate(y, tok.month, tok.day);
      if (iso) colToDate.set(tok.col, iso);
      continue;
    }
    if (tok.fromYear1900) repaired1900 = true;

    const targetYM = wrapIndex !== -1 && i < wrapIndex ? prevMonthAnchor : anchor;
    const maxD = daysInMonth(targetYM.year, targetYM.month);
    if (tok.day <= maxD) {
      const iso = buildIsoDate(targetYM.year, targetYM.month, tok.day);
      if (iso) colToDate.set(tok.col, iso);
    } else if (tok.fromYear1900) {
      // e.g. formula `=prev+1` stepped onto 1900-01-31 when prev month has 30 days
      const nextYM = shiftMonth(targetYM.year, targetYM.month, 1);
      const iso = buildIsoDate(nextYM.year, nextYM.month, 1);
      if (iso && !Array.from(colToDate.values()).includes(iso)) {
        colToDate.set(tok.col, iso);
      }
    }
  }

  const allDates = Array.from(colToDate.values()).sort();
  return {
    colToDate,
    startDate: allDates[0] ?? null,
    endDate: allDates[allDates.length - 1] ?? null,
    repaired1900,
  };
}

// ---------------------------------------------------------------------------
// Zero-PII Name & CCCD Extraction
// ---------------------------------------------------------------------------

function extractIdentityFromCells(
  rawNameText: string,
  rawCccdText: string,
  rawEmpCodeText: string,
): {
  employee_code_raw: string | null;
  worker_name_raw: string;
  worker_name_norm: string;
  extracted_cccd_hash: string | null;
  cccd_masked: string | null;
} {
  const empCode = normalizeEmployeeCode(rawEmpCodeText);

  const nameNfc = stripLeadingApostrophe(rawNameText).normalize("NFC");
  const firstLine = (nameNfc.split(/\r?\n/)[0] ?? "").trim();

  // Extract CCCD/CMND from dedicated CCCD column first (including Jahwa `R02630-0006122`),
  // else embedded inside worker_name (standard 12-digit, Jahwa `R...-....`, or Shinsung `'026186...` 9-12 digits).
  let cccdDigits: string | null = null;
  const rawCccdStripped = stripLeadingApostrophe(rawCccdText).trim();
  const jahwaCol = extractJahwaCccdDigits(rawCccdStripped);
  if (jahwaCol) {
    cccdDigits = jahwaCol;
  } else {
    const cccdClean = rawCccdStripped.replace(/[\s.\-–—]+/g, "");
    if (/^\d{9,12}$/.test(cccdClean)) {
      cccdDigits = cccdClean;
    }
  }

  if (!cccdDigits) {
    const jahwaInName = extractJahwaCccdDigits(nameNfc);
    if (jahwaInName) {
      cccdDigits = jahwaInName;
    } else {
      const aposInName = /['‘’](\d{9,12})(?!\d)/.exec(nameNfc);
      if (aposInName) {
        cccdDigits = aposInName[1];
      } else {
        const embedded12 = CCCD_12_SINGLE_RE.exec(nameNfc);
        if (embedded12) {
          cccdDigits = embedded12[1];
        } else {
          const embedded9 = /(?:^|[\s([{'‘’\-–—])['‘’]?(\d{9})(?!\d)/.exec(nameNfc);
          if (embedded9) {
            cccdDigits = embedded9[1];
          }
        }
      }
    }
  }

  const extracted_cccd_hash = cccdDigits ? sha256Hex(cccdDigits) : null;
  const cccd_masked = cccdDigits ? `***${cccdDigits.slice(-4)}` : null;

  // Strip any CCCD (Jahwa R...-...., optional apostrophe + 9-12 digits, bare 12-digit or 9-digit CMND),
  // Hanzi characters, and stray delimiters from worker_name_raw.
  let cleanName = firstLine
    .replace(/\(\s*(?:R\s*\d{3,8}\s*[-–—.]\s*\d{4,9}|['‘’]?\d{9,12})\s*\)/gi, " ")
    .replace(/\[\s*(?:R\s*\d{3,8}\s*[-–—.]\s*\d{4,9}|['‘’]?\d{9,12})\s*\]/gi, " ")
    .replace(JAHWA_CCCD_GLOBAL_RE, (full, p1: string, p2: string) => {
      const digits = `${p1}${p2}`;
      return digits.length >= 9 && digits.length <= 12 ? " " : full;
    })
    .replace(APOS_CCCD_GLOBAL_RE, " ")
    .replace(CCCD_12_GLOBAL_RE, " ")
    .replace(CMND_9_IN_NAME_GLOBAL_RE, "$1 ")
    .replace(HANZI_RE, " ")
    .replace(/\(\s*\)|\[\s*\]/g, " ")
    .replace(/['‘’]+\s*$/g, "")
    .replace(/[-–—:|/,]\s*$/, "")
    .replace(/^[-–—:|/,]\s*/, "")
    .replace(/\s+/g, " ")
    .trim();

  // Double-safety: guarantee no 12-digit, Jahwa, or apostrophe CCCD token remains
  cleanName = maskCccdInText(cleanName);

  // Shinsung borrowed-ID hyphen name (`Phùng Thị Sang -Loan`):
  // Keep readable raw label while normalizing the clean primary name for matching.
  const primaryName = extractPrimaryWorkerName(cleanName);

  return {
    employee_code_raw: empCode,
    worker_name_raw: cleanName,
    worker_name_norm: normalizePayrollAliasKey(primaryName),
    extracted_cccd_hash,
    cccd_masked,
  };
}

// ---------------------------------------------------------------------------
// Bilingual Shift Label Classifier (VN + CN + EN)
// ---------------------------------------------------------------------------

export function classifyShiftLabel(
  rawLabel: string,
  customMap?: Record<string, ShiftBucketKey>,
): ShiftBucketKey | null {
  const trimmed = stripLeadingApostrophe(rawLabel).normalize("NFC").trim();
  if (!trimmed) return null;
  const norm = normalizePayrollAliasKey(trimmed);

  if (customMap) {
    if (Object.prototype.hasOwnProperty.call(customMap, trimmed)) {
      return customMap[trimmed];
    }
    if (norm && Object.prototype.hasOwnProperty.call(customMap, norm)) {
      return customMap[norm];
    }
  }

  const hasNight =
    /\b(dem|night|ca\s*2|ca\s*dem|ban\s*dem)\b/.test(norm) || /[夜晚]/.test(trimmed);
  const hasHoliday =
    /\b(le|ngay\s*le|cong\s*le|holiday)\b/.test(norm) || /(法定|节假|国假|节日)/.test(trimmed);
  const hasSunday =
    /\b(cn|chu\s*nhat|sunday|cuoi\s*tuan|ngay\s*nghi)\b/.test(norm) ||
    /(周日|周末|休息日|公休)/.test(trimmed);
  const hasOt =
    /\b(tc|tang\s*ca|ot|overtime|lam\s*them)\b/.test(norm) || /(加班|加点)/.test(trimmed);

  // Explicit percentage codes first
  if (/\b390\b/.test(norm) || (hasHoliday && hasNight)) return "holiday_night_390_h";
  if (/\b300\b/.test(norm) || hasHoliday) return "holiday_day_300_h";
  if (/\b270\b/.test(norm) || (hasSunday && hasNight)) return "sunday_night_270_h";
  if (/\b130\b/.test(norm) && !hasOt) return "regular_night_130_h";

  // Night allowance 30%
  if (
    /\b(pc\s*dem|phu\s*cap\s*dem|tro\s*cap\s*dem|night\s*allowance)\b/.test(norm) ||
    (/(?:^|\s)30\b/.test(norm) && (hasNight || /\b(pc|phu\s*cap|tro\s*cap)\b/.test(norm))) ||
    /(夜班补贴|夜补|夜宵)/.test(trimmed)
  ) {
    return "night_allowance_30_h";
  }

  // Sunday day
  if (hasSunday) return "sunday_day_200_h";

  // Night OT (150% vs 200%/210%)
  if (hasOt && hasNight) {
    if (/\b150\b/.test(norm)) return "ot_night_150_h";
    return "ot_night_200_h";
  }
  if (/\b210\b/.test(norm)) return "ot_night_200_h";
  if (/\b200\b/.test(norm)) {
    if (hasNight || hasOt) return "ot_night_200_h";
    return "sunday_day_200_h";
  }

  // Day OT (150%)
  if (hasOt || /\b150\b/.test(norm)) return "ot_day_150_h";

  // Meal count
  if (
    /\b(suat\s*an|an\s*ca|com\s*ca|tien\s*an|so\s*bua|bua\s*an|meal)\b/.test(norm) ||
    /(餐补|餐费|伙食|用餐|饭补)/.test(trimmed)
  ) {
    return "meal_count";
  }

  // Late / Early leave minutes
  if (/\b(di\s*muon|tre|muon|late)\b/.test(norm) || /迟到/.test(trimmed)) {
    return "late_minutes";
  }
  if (/\b(ve\s*som|som|early)\b/.test(norm) || /早退/.test(trimmed)) {
    return "early_leave_minutes";
  }

  // Leave & Absence
  if (/\b(vang\s*mat|khong\s*phep|absent)\b/.test(norm) || /旷工/.test(trimmed)) {
    return "absent_h";
  }
  if (
    /\b(khong\s*luong|nghi\s*kl|unpaid|viec\s*rieng)\b/.test(norm) ||
    /(事假|无薪)/.test(trimmed)
  ) {
    return "unpaid_leave_h";
  }
  if (
    /\b(nghi\s*phep|phep\s*nam|huong\s*luong|paid\s*leave|annual\s*leave)\b/.test(norm) ||
    /(年假|带薪|病假)/.test(trimmed)
  ) {
    return "paid_leave_h";
  }

  // Regular night
  if (hasNight) return "regular_night_130_h";

  // Regular day 100%
  if (
    /\b(ca\s*ngay|gio\s*ngay|cong\s*ngay|hanh\s*chinh|cong\s*hc|hc|100|regular|normal|chinh\s*thuc|gio\s*chinh|ca\s*1)\b/.test(
      norm,
    ) ||
    /(白班|正班|常白|日常|正常)/.test(trimmed)
  ) {
    return "regular_day_100_h";
  }

  // Totals
  if (
    /\b(tong\s*so\s*gio|tong\s*gio|so\s*gio\s*thuc\s*te|total\s*hours)\b/.test(norm) ||
    /(总工时|合计工时)/.test(trimmed)
  ) {
    return "total_hours";
  }
  if (
    /\b(tong\s*cong|so\s*ngay\s*cong|ngay\s*cong|total\s*workdays|workdays)\b/.test(norm) ||
    /(出勤天数|总天数|总工日)/.test(trimmed)
  ) {
    return "total_workdays";
  }

  return null;
}

// ---------------------------------------------------------------------------
// Tiny Bounded ZIP Metadata Reader for .xlsx (fixes ExcelJS WorkbookReader bug)
// ---------------------------------------------------------------------------

type XlsxZipSheetMeta = {
  id: number;
  name: string;
  rId: string;
  state: string;
  sheetNo: number;
};

type XlsxZipRelMeta = {
  Id: string;
  Target: string;
  Type: string;
};

type XlsxZipMeta = {
  date1904: boolean;
  sheets: XlsxZipSheetMeta[];
  rels: XlsxZipRelMeta[];
  sharedStrings: string[] | null;
  stylesXmlBuffer: Buffer | null;
};

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, n: string) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, h: string) => String.fromCharCode(parseInt(h, 16)));
}

function parseSharedStringsXml(xml: string): string[] {
  const strings: string[] = [];
  const siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
  const tRe = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g;
  for (const siMatch of xml.matchAll(siRe)) {
    const inner = siMatch[1];
    let combined = "";
    for (const tMatch of inner.matchAll(tRe)) {
      combined += decodeXmlEntities(tMatch[1]);
    }
    strings.push(combined);
  }
  return strings;
}

function readXlsxZipMetadata(bytes: Uint8Array): XlsxZipMeta {
  const fallback: XlsxZipMeta = {
    date1904: false,
    sheets: [],
    rels: [],
    sharedStrings: null,
    stylesXmlBuffer: null,
  };
  if (bytes.byteLength < 22) return fallback;

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // Locate End of Central Directory (signature 0x06054b50) within last 65KB
  const minOffset = Math.max(0, bytes.byteLength - 65_557);
  let eocdPos = -1;
  for (let p = bytes.byteLength - 22; p >= minOffset; p -= 1) {
    if (view.getUint32(p, true) === 0x06054b50) {
      eocdPos = p;
      break;
    }
  }
  if (eocdPos < 0) return fallback;

  const cdCount = view.getUint16(eocdPos + 10, true);
  const cdSize = view.getUint32(eocdPos + 12, true);
  const cdOffset = view.getUint32(eocdPos + 16, true);
  if (cdOffset + cdSize > bytes.byteLength) return fallback;

  const wantedBuffers = new Map<string, Buffer>();
  const targetLimits = new Map<string, number>([
    ["xl/workbook.xml", 2 * 1024 * 1024],
    ["xl/_rels/workbook.xml.rels", 2 * 1024 * 1024],
    ["xl/styles.xml", 4 * 1024 * 1024],
    ["xl/sharedstrings.xml", 25 * 1024 * 1024],
  ]);
  const textDecoder = new TextDecoder("utf-8");

  let pos = cdOffset;
  for (let i = 0; i < cdCount && pos + 46 <= bytes.byteLength; i += 1) {
    if (view.getUint32(pos, true) !== 0x02014b50) break;
    const method = view.getUint16(pos + 10, true);
    const compSize = view.getUint32(pos + 20, true);
    const uncompSize = view.getUint32(pos + 24, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const localHeaderOff = view.getUint32(pos + 42, true);

    const rawName = textDecoder.decode(bytes.subarray(pos + 46, pos + 46 + nameLen));
    const normName = rawName.replace(/^\/+/, "").toLowerCase();
    pos += 46 + nameLen + extraLen + commentLen;

    const maxAllowed = targetLimits.get(normName);
    if (maxAllowed === undefined || uncompSize > maxAllowed) continue;
    if (localHeaderOff + 30 > bytes.byteLength) continue;
    if (view.getUint32(localHeaderOff, true) !== 0x04034b50) continue;

    const lNameLen = view.getUint16(localHeaderOff + 26, true);
    const lExtraLen = view.getUint16(localHeaderOff + 28, true);
    const dataStart = localHeaderOff + 30 + lNameLen + lExtraLen;
    const dataEnd = dataStart + compSize;
    if (dataEnd > bytes.byteLength) continue;

    const slice = bytes.subarray(dataStart, dataEnd);
    try {
      if (method === 0) {
        if (slice.byteLength <= maxAllowed) {
          wantedBuffers.set(normName, Buffer.from(slice));
        }
      } else if (method === 8) {
        wantedBuffers.set(normName, inflateRawSync(slice, { maxOutputLength: maxAllowed }));
      }
    } catch {
      // Ignore malformed metadata entry and fall back gracefully
    }
  }

  const wbBuf = wantedBuffers.get("xl/workbook.xml");
  const relsBuf = wantedBuffers.get("xl/_rels/workbook.xml.rels");
  const sstBuf = wantedBuffers.get("xl/sharedstrings.xml");
  const stylesXmlBuffer = wantedBuffers.get("xl/styles.xml") ?? null;

  const wbXml = wbBuf ? textDecoder.decode(wbBuf) : "";
  const relsXml = relsBuf ? textDecoder.decode(relsBuf) : "";
  const date1904 = /<workbookPr[^>]*\bdate1904="(?:1|true)"/i.test(wbXml);

  const rels: XlsxZipRelMeta[] = [];
  const relTargetById = new Map<string, string>();
  for (const m of relsXml.matchAll(/<Relationship\b([^>]+)\/?>/g)) {
    const attrs = m[1];
    const idM = /\bId="([^"]+)"/.exec(attrs);
    const targetM = /\bTarget="([^"]+)"/.exec(attrs);
    const typeM = /\bType="([^"]+)"/.exec(attrs);
    if (idM && targetM) {
      const target = targetM[1].replace(/^\/?xl\//i, "");
      relTargetById.set(idM[1], target);
      rels.push({ Id: idM[1], Target: target, Type: typeM ? typeM[1] : "" });
    }
  }

  const sheets: XlsxZipSheetMeta[] = [];
  for (const m of wbXml.matchAll(/<sheet\b([^>]+)\/?>/g)) {
    const attrs = m[1];
    const nameM = /\bname="([^"]+)"/.exec(attrs);
    const sheetIdM = /\bsheetId="(\d+)"/.exec(attrs);
    const rIdM = /\br:id="([^"]+)"/.exec(attrs);
    const stateM = /\bstate="([^"]+)"/.exec(attrs);
    if (!nameM || !rIdM) continue;
    const target = relTargetById.get(rIdM[1]) ?? "";
    const noM = /sheet(\d+)\.xml$/i.exec(target);
    sheets.push({
      id: sheetIdM ? Number(sheetIdM[1]) : sheets.length + 1,
      name: decodeXmlEntities(nameM[1]),
      rId: rIdM[1],
      state: stateM ? stateM[1] : "visible",
      sheetNo: noM ? Number(noM[1]) : sheets.length + 1,
    });
  }

  const sharedStrings = sstBuf ? parseSharedStringsXml(textDecoder.decode(sstBuf)) : null;

  return { date1904, sheets, rels, sharedStrings, stylesXmlBuffer };
}

// ---------------------------------------------------------------------------
// Streaming Row Reader (Unified over ExcelJS.stream.xlsx.WorkbookReader & BIFF8)
// ---------------------------------------------------------------------------

async function loadExcelJs(): Promise<typeof import("exceljs")> {
  const imported = await import("exceljs");
  return (imported as { default?: typeof import("exceljs") }).default ?? imported;
}

function convertExcelJsValue(val: unknown, isDateFmt: boolean): RawCell {
  if (val === null || val === undefined) return EMPTY_CELL;
  if (val instanceof Date) return { kind: "date", value: val };
  if (typeof val === "number") {
    return Number.isFinite(val) ? { kind: "number", value: val, isDateFmt } : { kind: "error", error: "#N/A" };
  }
  if (typeof val === "boolean") return { kind: "boolean", value: val };
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (EXCEL_ERR_RE.test(trimmed)) return { kind: "error", error: trimmed.toUpperCase() };
    return { kind: "string", value: val };
  }
  if (typeof val === "object") {
    const rec = val as Record<string, unknown>;
    if ("error" in rec && rec.error !== undefined) {
      const err = String(rec.error).trim().toUpperCase();
      return { kind: "error", error: err || "#ERROR!" };
    }
    if ("formula" in rec) {
      // Read cached result ONLY (never evaluate external links like +[1]DLNS!...)
      if (!("result" in rec) || rec.result === undefined || rec.result === null) {
        return { kind: "error", error: "#N/A" };
      }
      return convertExcelJsValue(rec.result, isDateFmt);
    }
    if ("richText" in rec && Array.isArray(rec.richText)) {
      const joined = rec.richText
        .map((p) => (p && typeof p === "object" && "text" in p ? String((p as { text?: unknown }).text ?? "") : ""))
        .join("");
      return { kind: "string", value: joined };
    }
    if ("text" in rec && typeof rec.text === "string") {
      return { kind: "string", value: rec.text };
    }
  }
  return { kind: "string", value: String(val) };
}

function convertBiff8Value(cell: Biff8CellValue): RawCell {
  switch (cell.kind) {
    case "string":
      return { kind: "string", value: cell.value };
    case "number":
      return { kind: "number", value: cell.value, isDateFmt: cell.isDateFmt };
    case "boolean":
      return { kind: "boolean", value: cell.value };
    case "error":
      return { kind: "error", error: cell.error };
  }
}

type StreamSheetHandlers = {
  targetSheetName?: string | null;
  maxRowsPerSheet: number;
  onSheetStart?: (info: { index: number; name: string; date1904: boolean; mergedCells?: Biff8MergedRange[] }) => void;
  onRow: (sheetName: string, rowNumber: number, cells: SparseRow) => void;
  onSheetEnd?: (sheetName: string) => void;
};

async function streamWorkbookRows(
  bytes: Uint8Array,
  fileExt: "xlsx" | "xls",
  handlers: StreamSheetHandlers,
): Promise<{ date1904: boolean; sheetNames: string[] }> {
  if (fileExt === "xls") {
    const wb = readBiff8XlsWorkbook(bytes, {
      maxFileBytes: FACTORY_BCC_MAX_FILE_BYTES,
      maxRows: FACTORY_BCC_MAX_SCAN_ROWS,
      maxCols: FACTORY_BCC_MAX_SCAN_COLS,
      previewMaxRows: handlers.maxRowsPerSheet,
      targetSheetName: handlers.targetSheetName ?? null,
    });
    const sheetNames = wb.sheets.map((s) => s.name);
    for (const sheet of wb.sheets) {
      if (handlers.targetSheetName && sheet.name !== handlers.targetSheetName) continue;
      handlers.onSheetStart?.({
        index: sheet.index,
        name: sheet.name,
        date1904: wb.date1904,
        mergedCells: sheet.mergedCells,
      });
      const rowNums = Array.from(sheet.rows.keys()).sort((a, b) => a - b);
      for (const rNum of rowNums) {
        if (rNum > handlers.maxRowsPerSheet) break;
        const biffRow = sheet.rows.get(rNum);
        if (!biffRow) continue;
        const sparse: SparseRow = new Map();
        for (const [col, cell] of biffRow) {
          if (col >= 1 && col <= FACTORY_BCC_MAX_SCAN_COLS) {
            sparse.set(col, convertBiff8Value(cell));
          }
        }
        handlers.onRow(sheet.name, rNum, sparse);
      }
      handlers.onSheetEnd?.(sheet.name);
    }
    return { date1904: wb.date1904, sheetNames };
  }

  // .xlsx via ExcelJS.stream.xlsx.WorkbookReader (strictly streaming, never wb.xlsx.load())
  const meta = readXlsxZipMetadata(bytes);
  const excel = await loadExcelJs();
  const nodeBuf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const readable = Readable.from([nodeBuf]);

  const reader = new excel.stream.xlsx.WorkbookReader(readable, {
    sharedStrings: "cache",
    hyperlinks: "ignore",
    styles: "cache",
    worksheets: "emit",
    entries: "ignore",
  });

  // Pre-seed model, properties, rels, sharedStrings, and styles from ZIP metadata before
  // streaming worksheets. This eliminates ExcelJS 4.4.0's zip-entry ordering bug & tmp-file
  // race condition when xl/worksheets/sheetN.xml precedes xl/sharedStrings.xml / xl/styles.xml / xl/workbook.xml.
  const readerInternal = reader as unknown as {
    model?: { sheets: Array<{ id: number; name: string; rId: string; state: string }> };
    properties?: { model?: { date1904?: boolean } };
    workbookRels?: XlsxZipRelMeta[];
    sharedStrings?: string[];
    _parseStyles?: (entry: Readable) => Promise<void>;
  };
  readerInternal.model = {
    sheets: meta.sheets.map((s) => ({ id: s.id, name: s.name, rId: s.rId, state: s.state })),
  };
  readerInternal.properties = { model: { date1904: meta.date1904 } };
  if (meta.rels.length > 0) {
    readerInternal.workbookRels = meta.rels;
  }
  if (meta.sharedStrings) {
    readerInternal.sharedStrings = meta.sharedStrings;
  }
  if (meta.stylesXmlBuffer && typeof readerInternal._parseStyles === "function") {
    await readerInternal._parseStyles(Readable.from([meta.stylesXmlBuffer]));
  }

  const sheetByNo = new Map<number, XlsxZipSheetMeta>();
  for (const s of meta.sheets) sheetByNo.set(s.sheetNo, s);

  const discoveredNames: string[] = meta.sheets.map((s) => s.name);
  let sheetIdx = 0;

  for await (const wsReader of reader) {
    const wsInternal = wsReader as unknown as { id?: number | string; name?: string };
    const numericId = Number(wsInternal.id);
    const metaMatch = Number.isFinite(numericId) ? sheetByNo.get(numericId) : undefined;
    const sheetName =
      metaMatch?.name ??
      (wsInternal.name && wsInternal.name !== `Sheet${wsInternal.id}`
        ? wsInternal.name
        : wsInternal.name ?? `Sheet${sheetIdx + 1}`);

    if (!discoveredNames.includes(sheetName)) {
      discoveredNames.push(sheetName);
    }

    const skipThisSheet =
      handlers.targetSheetName !== undefined &&
      handlers.targetSheetName !== null &&
      handlers.targetSheetName !== "" &&
      sheetName !== handlers.targetSheetName;

    if (skipThisSheet) {
      // Drain rows without allocating cell maps
      for await (const skippedRow of wsReader) {
        void skippedRow;
      }
      sheetIdx += 1;
      continue;
    }

    handlers.onSheetStart?.({
      index: sheetIdx,
      name: sheetName,
      date1904: meta.date1904,
    });

    for await (const row of wsReader) {
      const rNum = row.number;
      if (rNum > handlers.maxRowsPerSheet) {
        // Continue draining without building SparseRow to keep unzip stream clean
        continue;
      }
      const sparse: SparseRow = new Map();
      row.eachCell({ includeEmpty: false }, (cell: ExcelJS.Cell, colNumber: number) => {
        if (colNumber < 1 || colNumber > FACTORY_BCC_MAX_SCAN_COLS) return;
        const numFmt = typeof cell.numFmt === "string" ? cell.numFmt : "";
        const isDateFmt = numFmt !== "" && /[ymdhs]/i.test(numFmt.replace(/"[^"]*"|\[[^\]]*\]/g, ""));
        const converted = convertExcelJsValue(cell.value, isDateFmt);
        if (converted.kind !== "empty") {
          sparse.set(colNumber, converted);
        }
      });
      if (sparse.size > 0) {
        handlers.onRow(sheetName, rNum, sparse);
      }
    }

    handlers.onSheetEnd?.(sheetName);
    sheetIdx += 1;
  }

  return { date1904: meta.date1904, sheetNames: discoveredNames };
}

// ---------------------------------------------------------------------------
// Auto-Detector & Column Mapper (Inspect Phase)
// ---------------------------------------------------------------------------

type SampledSheet = {
  index: number;
  name: string;
  date1904: boolean;
  mergedCells: Biff8MergedRange[];
  rows: Map<number, SparseRow>;
  maxRow: number;
  maxCol: number;
};

type HeaderMatchKind =
  | "stt"
  | "employee_code"
  | "worker_name"
  | "cccd"
  | "recruiter"
  | "join_date"
  | "leave_date"
  | "department"
  | "company"
  | "shift_label"
  | "work_date"
  | "punch_in"
  | "punch_out"
  | "work_hours"
  | "ot_hours"
  | "shift_type"
  | "leave_code"
  | "prev_month_workdays"
  | "hc_workdays"
  | "cn_workdays"
  | "holiday_workdays"
  | "note";

function matchHeaderKeyword(rawText: string): HeaderMatchKind | null {
  const trimmed = stripLeadingApostrophe(rawText).normalize("NFC").trim();
  if (!trimmed) return null;
  const norm = normalizePayrollAliasKey(trimmed);

  if (norm === "stt" || norm === "no" || norm === "so thu tu" || /^序号/.test(trimmed)) return "stt";
  if (
    /\b(ma\s*nv|ma\s*nhan\s*vien|ma\s*cn|ma\s*cong\s*nhan|ma\s*the|emp\s*code|employee\s*code|employee\s*id|worker\s*code|id\s*nv)\b/.test(
      norm,
    ) ||
    /(工号|员工编号|编号)/.test(trimmed)
  ) {
    return "employee_code";
  }
  if (
    /\b(ho\s*ten|ho\s*va\s*ten|ten\s*cong\s*nhan|ten\s*nv|ten\s*nhan\s*vien|worker\s*name|full\s*name|employee\s*name)\b/.test(
      norm,
    ) ||
    /姓名/.test(trimmed)
  ) {
    return "worker_name";
  }
  if (
    /\b(cccd|cmnd|so\s*cccd|so\s*cmnd|cmt|national\s*id|id\s*card)\b/.test(norm) ||
    /(身份证|주민)/.test(trimmed)
  ) {
    return "cccd";
  }
  if (
    /\b(nguoi\s*tuyen|nv\s*tuyen|nhan\s*vien\s*tuyen|tuyen\s*dung|recruiter|nhan\s*vien|nguon|vendor|nha\s*thau|hr\s*phu\s*trach)\b/.test(
      norm,
    ) ||
    /(招聘|中介|供应商)/.test(trimmed)
  ) {
    return "recruiter";
  }
  if (
    /\b(ngay\s*vao|ngay\s*vao\s*lam|join\s*date|start\s*date|hire\s*date|ngay\s*nhan\s*viec)\b/.test(
      norm,
    ) ||
    /入职/.test(trimmed)
  ) {
    return "join_date";
  }
  if (
    /\b(ngay\s*nghi|ngay\s*nghi\s*viec|leave\s*date|end\s*date|resign\s*date|ngay\s*thoi\s*viec)\b/.test(
      norm,
    ) ||
    /离职/.test(trimmed)
  ) {
    return "leave_date";
  }
  if (
    /\b(bo\s*phan|phong\s*ban|xuong|chuyen|line|department|dept|section|to\s*san\s*xuat)\b/.test(
      norm,
    ) ||
    /(部门|车间|产线)/.test(trimmed)
  ) {
    return "department";
  }
  if (/\b(cong\s*ty|company|nha\s*may|ten\s*cong\s*ty)\b/.test(norm) || /公司/.test(trimmed)) {
    return "company";
  }
  if (
    /\b(loai\s*cong|loai\s*gio|hang\s*muc|noi\s*dung|chi\s*tiet\s*cong|shift\s*label|loai\s*ca)\b/.test(
      norm,
    ) ||
    /(项目|类型|班别)/.test(trimmed)
  ) {
    return "shift_label";
  }
  if (
    /\b(ngay\s*lam\s*viec|ngay\s*cong|ngay\s*cham\s*cong|work\s*date|punch\s*date|attendance\s*date)\b/.test(
      norm,
    ) ||
    norm === "ngay" ||
    norm === "date" ||
    /(日期|刷卡日期|考勤日期)/.test(trimmed)
  ) {
    return "work_date";
  }
  if (
    /\b(gio\s*vao|check\s*in|time\s*in|punch\s*in|clock\s*in|vao\s*ca)\b/.test(norm) ||
    norm === "vao" ||
    norm === "in" ||
    /(上班时间|签到|打卡入)/.test(trimmed)
  ) {
    return "punch_in";
  }
  if (
    /\b(gio\s*ve|gio\s*ra|check\s*out|time\s*out|punch\s*out|clock\s*out|ra\s*ca)\b/.test(norm) ||
    norm === "ra" ||
    norm === "ve" ||
    norm === "out" ||
    /(下班时间|签退|打卡出)/.test(trimmed)
  ) {
    return "punch_out";
  }
  if (
    /\b(gio\s*lam\s*viec|gio\s*lam|so\s*gio\s*lam|work\s*hours|working\s*hours|so\s*gio)\b/.test(
      norm,
    ) ||
    /工作时数/.test(trimmed)
  ) {
    return "work_hours";
  }
  if (
    /\b(gio\s*tang\s*ca|ot\s*hours|tang\s*ca\s*gio)\b/.test(norm) ||
    norm === "tang ca" ||
    norm === "ot"
  ) {
    return "ot_hours";
  }
  if (
    /\b(ca\s*lam\s*viec|ca\s*lam|shift|shift\s*type|shift\s*code)\b/.test(norm) ||
    norm === "ca" ||
    /班次/.test(trimmed)
  ) {
    return "shift_type";
  }
  if (/\b(ma\s*nghi|trang\s*thai|leave\s*code|status)\b/.test(norm)) {
    return "leave_code";
  }
  if (/\b(cong\s*thang\s*truoc|cong\s*t\s*truoc|prev\s*month\s*workdays)\b/.test(norm)) {
    return "prev_month_workdays";
  }
  if (norm === "cong hc" || norm === "cong hanh chinh") return "hc_workdays";
  if (norm === "cong cn" || norm === "cong chu nhat") return "cn_workdays";
  if (norm === "cong le" || norm === "ngay le") return "holiday_workdays";
  if (/\b(ghi\s*chu|he\s*so\s*quy\s*doi|note|remark)\b/.test(norm) || /备注/.test(trimmed)) {
    return "note";
  }
  return null;
}

function getMergedCellText(
  rows: Map<number, SparseRow>,
  mergedCells: Biff8MergedRange[],
  rowNum: number,
  colNum: number,
): RawCell {
  const direct = rows.get(rowNum)?.get(colNum);
  if (direct && direct.kind !== "empty") return direct;
  for (const m of mergedCells) {
    if (rowNum >= m.startRow && rowNum <= m.endRow && colNum >= m.startCol && colNum <= m.endCol) {
      return rows.get(m.startRow)?.get(m.startCol) ?? EMPTY_CELL;
    }
  }
  return EMPTY_CELL;
}

function findLongestContiguousDateRun(
  tokens: DateHeaderToken[],
  expectedStep: number,
): DateHeaderToken[] {
  if (tokens.length === 0) return [];
  const sorted = [...tokens].sort((a, b) => a.col - b.col);
  let best: DateHeaderToken[] = [];
  let curr: DateHeaderToken[] = [sorted[0]];

  for (let i = 1; i < sorted.length; i += 1) {
    const gap = sorted[i].col - sorted[i - 1].col;
    if (gap === expectedStep) {
      curr.push(sorted[i]);
    } else {
      if (curr.length > best.length) best = curr;
      curr = [sorted[i]];
    }
  }
  if (curr.length > best.length) best = curr;
  return best;
}

type SheetAnalysis = {
  archetype: FactoryBccArchetype;
  confidence: number;
  reasons: string[];
  config: BccProfileConfig;
  detectedDateRange: { start_date: string | null; end_date: string | null };
  headerPreview: Array<{ col: number; col_letter: string; label: string }>;
  recruiters: FactoryBccRecruiterSample[];
  warnings: string[];
};

function analyzeSampledSheet(sheet: SampledSheet, options: FactoryBccOptions): SheetAnalysis {
  const dateOrder = options.date_order ?? "DMY";
  const hoursPerWorkday = options.hours_per_workday ?? 8;
  const maxScanHeaderRow = Math.min(sheet.maxRow, 15);
  const maxCol = Math.min(sheet.maxCol, FACTORY_BCC_MAX_SCAN_COLS);

  // 1. Score each candidate row 1..15 as the primary header row (deduplicating repeated keywords
  //    so repeating "Giờ vào | Giờ về | Giờ làm việc" sub-header rows don't outscore the main header row!)
  let bestHeaderRow = 1;
  let bestScore = -1;

  for (let r = 1; r <= maxScanHeaderRow; r += 1) {
    const row = sheet.rows.get(r);
    if (!row || row.size === 0) continue;
    let score = 0;
    let dateCount = 0;
    const uniqueKeywords = new Set<HeaderMatchKind>();

    for (let c = 1; c <= maxCol; c += 1) {
      const cell = row.get(c);
      if (!cell || cell.kind === "empty") continue;
      const txt = cellToPlainString(cell);
      const kw = matchHeaderKeyword(txt);
      if (kw) {
        if (!uniqueKeywords.has(kw)) {
          uniqueKeywords.add(kw);
          score += kw === "worker_name" || kw === "employee_code" ? 10 : 4;
        }
      } else if (classifyShiftLabel(txt)) {
        score += 2;
      } else if (classifyDateHeaderCell(c, cell, sheet.date1904, dateOrder)) {
        dateCount += 1;
      }
    }
    if (dateCount >= 3) score += Math.min(dateCount, 31) * 1.5;
    if (uniqueKeywords.size === 0 && dateCount < 3) score = 0;

    if (score > bestScore) {
      bestScore = score;
      bestHeaderRow = r;
    }
  }

  // 2. Check if row `bestHeaderRow + 1` is a sub-header row (Haesung 2-row header, Partron triple-col, Shinsung weekday row)
  let subHeaderRow: number | null = null;
  const nextRowNum = bestHeaderRow + 1;
  const nextRow = sheet.rows.get(nextRowNum);
  if (nextRow && nextRow.size > 0) {
    let subHeaderSignals = 0;
    let tripleSubSignals = 0;
    let weekdaySignals = 0;
    let looksLikeDataRow = false;

    for (let c = 1; c <= maxCol; c += 1) {
      const cell = nextRow.get(c);
      if (!cell || cell.kind === "empty") continue;
      const txt = cellToPlainString(cell);
      const norm = normalizePayrollAliasKey(txt);
      const kw = matchHeaderKeyword(txt);
      if (kw === "punch_in" || kw === "punch_out" || kw === "work_hours") {
        tripleSubSignals += 1;
        subHeaderSignals += 1;
      } else if (kw || classifyShiftLabel(txt) || /^\d{2,3}%$/.test(txt.trim())) {
        subHeaderSignals += 1;
      } else if (/^(t2|t3|t4|t5|t6|t7|cn|mon|tue|wed|thu|fri|sat|sun|一|二|三|四|五|六|日)$/i.test(norm) || /^[一二三四五六日]$/.test(txt.trim())) {
        weekdaySignals += 1;
      } else if (c <= 4 && cell.kind === "number" && cell.value === 1) {
        looksLikeDataRow = true;
      }
    }

    if (!looksLikeDataRow && (tripleSubSignals >= 6 || subHeaderSignals >= 3 || weekdaySignals >= 5)) {
      subHeaderRow = nextRowNum;
    }
  }

  const dataStartRow = (subHeaderRow ?? bestHeaderRow) + 1;

  // 3. Check date headers in bestHeaderRow (and subHeaderRow if dates live on row 2)
  const extractDateTokensFromRow = (rNum: number): DateHeaderToken[] => {
    const out: DateHeaderToken[] = [];
    for (let c = 1; c <= maxCol; c += 1) {
      const cell = sheet.rows.get(rNum)?.get(c);
      if (!cell || cell.kind === "empty") continue;
      // Avoid misreading STT=1..31 or header keywords as date columns on the left
      const txt = cellToPlainString(cell);
      if (matchHeaderKeyword(txt)) continue;
      const tok = classifyDateHeaderCell(c, cell, sheet.date1904, dateOrder);
      if (tok) out.push(tok);
    }
    return out;
  };

  const mainDateTokens = extractDateTokensFromRow(bestHeaderRow);
  const subDateTokens = subHeaderRow ? extractDateTokensFromRow(subHeaderRow) : [];

  const tripleRunMain = findLongestContiguousDateRun(mainDateTokens, 3);
  const singleRunMain = findLongestContiguousDateRun(mainDateTokens, 1);
  const singleRunSub = findLongestContiguousDateRun(subDateTokens, 1);

  let dateHeaderRow = bestHeaderRow;
  let singleRun = singleRunMain;
  if (singleRunSub.length > singleRunMain.length) {
    singleRun = singleRunSub;
    dateHeaderRow = subHeaderRow ?? bestHeaderRow;
  }

  // Detect repeating 3-col sub-headers ("Giờ vào | Giờ về | Giờ làm việc")
  let triplePatternMatches = 0;
  let tripleHoursOffset = 2;
  if (subHeaderRow && tripleRunMain.length >= 3) {
    for (const dt of tripleRunMain) {
      const k0 = matchHeaderKeyword(cellToPlainString(sheet.rows.get(subHeaderRow)?.get(dt.col) ?? EMPTY_CELL));
      const k1 = matchHeaderKeyword(cellToPlainString(sheet.rows.get(subHeaderRow)?.get(dt.col + 1) ?? EMPTY_CELL));
      const k2 = matchHeaderKeyword(cellToPlainString(sheet.rows.get(subHeaderRow)?.get(dt.col + 2) ?? EMPTY_CELL));
      if (k0 === "punch_in" && k1 === "punch_out") {
        triplePatternMatches += 1;
        if (k2 === "work_hours") tripleHoursOffset = 2;
      } else if (k0 === "work_hours") {
        triplePatternMatches += 1;
        tripleHoursOffset = 0;
      }
    }
  }

  // 4. Map columns using combined parent + sub-header text (for non-date columns)
  const columns: BccColumnMap = {};
  const totalCols: Partial<Record<ShiftBucketKey, number | null>> = {};
  const headerPreview: Array<{ col: number; col_letter: string; label: string }> = [];

  // Build effective header label per column (carrying forward horizontal parent text when sub-header exists)
  let lastParentLabel = "";
  const effectiveHeaders = new Map<number, string>();

  const dateColExclusionStart =
    triplePatternMatches >= 3
      ? tripleRunMain[0].col
      : singleRun.length >= 5
        ? singleRun[0].col
        : -1;
  const dateColExclusionEnd =
    triplePatternMatches >= 3
      ? tripleRunMain[tripleRunMain.length - 1].col + 2
      : singleRun.length >= 5
        ? singleRun[singleRun.length - 1].col
        : -1;

  for (let c = 1; c <= maxCol; c += 1) {
    const topCell = getMergedCellText(sheet.rows, sheet.mergedCells, bestHeaderRow, c);
    const topText = cellToPlainString(topCell).trim();
    const subCell = subHeaderRow ? sheet.rows.get(subHeaderRow)?.get(c) ?? EMPTY_CELL : EMPTY_CELL;
    const subText = cellToPlainString(subCell).trim();

    if (topText) {
      lastParentLabel = topText;
    }

    const inDateRange =
      dateColExclusionStart !== -1 && c >= dateColExclusionStart && c <= dateColExclusionEnd;

    let combined = topText;
    if (subHeaderRow && subText) {
      if (topText && topText !== subText) {
        combined = `${topText} ${subText}`;
      } else if (!topText && !inDateRange && lastParentLabel && !matchHeaderKeyword(subText)) {
        // Carry parent header across horizontally merged top header cells (e.g. Haesung "Tăng ca" -> "150% | 200%")
        combined = `${lastParentLabel} ${subText}`;
      } else {
        combined = subText;
      }
    }

    if (combined) {
      effectiveHeaders.set(c, combined);
      headerPreview.push({
        col: c,
        col_letter: colNumberToLetter(c),
        label: maskCccdInText(combined),
      });
    }

    if (inDateRange) continue;

    // When a 2-row header combines a group title with a percentage/shift sub-header
    // (e.g. Haesung "Giờ làm việc 100%", "Tăng ca 150%", "Chủ nhật 270%"), prefer canonical
    // shift-bucket mapping before generic work_hours / ot_hours punch-log keywords.
    const hasExplicitBucketSubHeader =
      subHeaderRow !== null &&
      subText !== "" &&
      (/\b(100|130|150|200|210|270|300|390)\b/.test(normalizePayrollAliasKey(combined)) ||
        classifyShiftLabel(subText) !== null);
    if (hasExplicitBucketSubHeader) {
      const subBucket = classifyShiftLabel(combined);
      if (subBucket && totalCols[subBucket] === undefined) {
        totalCols[subBucket] = c;
        continue;
      }
    }

    // Ignore right-side auxiliary lookup tables far past date_col_end separated by blank columns
    const kw = matchHeaderKeyword(combined) ?? matchHeaderKeyword(topText) ?? matchHeaderKeyword(subText);
    if (kw) {
      switch (kw) {
        case "stt":
          columns.stt_col ??= c;
          break;
        case "employee_code":
          columns.employee_code_col ??= c;
          break;
        case "worker_name":
          columns.worker_name_col ??= c;
          break;
        case "cccd":
          columns.cccd_col ??= c;
          break;
        case "recruiter":
          columns.recruiter_col ??= c;
          break;
        case "join_date":
          columns.join_date_col ??= c;
          break;
        case "leave_date":
          columns.leave_date_col ??= c;
          break;
        case "department":
          columns.department_col ??= c;
          break;
        case "company":
          columns.company_col ??= c;
          break;
        case "shift_label":
          columns.shift_label_col ??= c;
          break;
        case "work_date":
          columns.work_date_col ??= c;
          break;
        case "punch_in":
          columns.punch_in_col ??= c;
          break;
        case "punch_out":
          columns.punch_out_col ??= c;
          break;
        case "work_hours":
          columns.work_hours_col ??= c;
          break;
        case "ot_hours":
          columns.ot_hours_col ??= c;
          break;
        case "shift_type":
          columns.shift_type_col ??= c;
          break;
        case "leave_code":
          columns.leave_code_col ??= c;
          break;
        case "prev_month_workdays":
          columns.prev_month_workdays_col ??= c;
          break;
        case "hc_workdays":
          columns.hc_workdays_col ??= c;
          break;
        case "cn_workdays":
          columns.cn_workdays_col ??= c;
          break;
        case "holiday_workdays":
          columns.holiday_workdays_col ??= c;
          break;
        case "note":
          columns.note_col ??= c;
          break;
      }
      continue;
    }

    const bucket = classifyShiftLabel(combined);
    if (bucket && totalCols[bucket] === undefined) {
      totalCols[bucket] = c;
    }
  }

  // 5. Inspect sample data rows to detect shift_label column (if unnamed in header) & multi-row pattern
  if (!columns.shift_label_col && singleRun.length >= 5) {
    const searchEndCol = singleRun[0].col - 1;
    let bestShiftCol: number | null = null;
    let bestShiftHits = 0;

    for (let c = 1; c <= searchEndCol; c += 1) {
      if (
        c === columns.stt_col ||
        c === columns.employee_code_col ||
        c === columns.worker_name_col ||
        c === columns.cccd_col ||
        c === columns.recruiter_col ||
        c === columns.join_date_col ||
        c === columns.leave_date_col
      ) {
        continue;
      }
      const distinctBuckets = new Set<ShiftBucketKey>();
      let hits = 0;
      for (let r = dataStartRow; r <= sheet.maxRow; r += 1) {
        const txt = cellToPlainString(sheet.rows.get(r)?.get(c) ?? EMPTY_CELL);
        const b = classifyShiftLabel(txt);
        if (b) {
          hits += 1;
          distinctBuckets.add(b);
        }
      }
      if (distinctBuckets.size >= 2 && hits > bestShiftHits) {
        bestShiftHits = hits;
        bestShiftCol = c;
      }
    }
    if (bestShiftCol !== null) {
      columns.shift_label_col = bestShiftCol;
    }
  }

  // Measure vertical blank forward-fill pattern in worker_name / employee_code for MULTI_ROW_SHIFT_MATRIX
  const idCol = columns.worker_name_col ?? columns.employee_code_col ?? null;
  let idNonBlankRows = 0;
  let idBlankFollowRows = 0;
  let shiftLabelDataHits = 0;
  const shiftLabelDistinct = new Set<ShiftBucketKey>();
  const sampleRowCountsPerWorker: number[] = [];
  let currentBlockLen = 0;

  for (let r = dataStartRow; r <= sheet.maxRow; r += 1) {
    const row = sheet.rows.get(r);
    if (!row || row.size === 0) continue;
    const idTxt = idCol ? cellToPlainString(row.get(idCol) ?? EMPTY_CELL).trim() : "";
    if (isFooterSummaryLabel(idTxt)) break;

    if (columns.shift_label_col) {
      const slTxt = cellToPlainString(row.get(columns.shift_label_col) ?? EMPTY_CELL);
      const b = classifyShiftLabel(slTxt);
      if (b) {
        shiftLabelDataHits += 1;
        shiftLabelDistinct.add(b);
      }
    }

    if (idTxt) {
      if (currentBlockLen > 0) sampleRowCountsPerWorker.push(currentBlockLen);
      idNonBlankRows += 1;
      currentBlockLen = 1;
    } else if (idNonBlankRows > 0) {
      idBlankFollowRows += 1;
      currentBlockLen += 1;
    }
  }
  if (currentBlockLen > 0) sampleRowCountsPerWorker.push(currentBlockLen);

  // 6. Decide Archetype with clear deterministic scoring
  let archetype: FactoryBccArchetype = "FLAT_SUMMARY_ROW";
  let confidence = 65;
  const reasons: string[] = [];
  let resolvedDates: {
    colToDate: Map<number, string>;
    startDate: string | null;
    endDate: string | null;
    repaired1900: boolean;
  } = { colToDate: new Map(), startDate: null, endDate: null, repaired1900: false };

  const warnings: string[] = [];

  if (tripleRunMain.length >= 3 && triplePatternMatches >= 3) {
    archetype = "DAILY_TRIPLE_COL_MATRIX";
    confidence = 95;
    columns.date_col_start = tripleRunMain[0].col;
    columns.date_col_end = tripleRunMain[tripleRunMain.length - 1].col + 2;
    columns.cols_per_date = 3;
    columns.triple_hours_offset = tripleHoursOffset;
    resolvedDates = resolveDateHeaderMap(tripleRunMain, options);
    reasons.push(
      `Phát hiện ${tripleRunMain.length} ngày dạng 3 cột/ngày (Giờ vào | Giờ về | Giờ làm việc).`,
    );
  } else if (
    singleRun.length >= 5 &&
    (columns.shift_label_col || idBlankFollowRows >= 2 || shiftLabelDistinct.size >= 2)
  ) {
    archetype = "MULTI_ROW_SHIFT_MATRIX";
    confidence = columns.shift_label_col && shiftLabelDistinct.size >= 2 ? 96 : 88;
    columns.date_col_start = singleRun[0].col;
    columns.date_col_end = singleRun[singleRun.length - 1].col;
    columns.cols_per_date = 1;
    resolvedDates = resolveDateHeaderMap(singleRun, options);
    reasons.push(
      `Phát hiện ma trận ${singleRun.length} cột ngày + ${shiftLabelDistinct.size || "nhiều"} loại ca theo từng khối công nhân.`,
    );
  } else if (
    singleRun.length < 5 &&
    columns.work_date_col &&
    (columns.punch_in_col ||
      columns.punch_out_col ||
      columns.work_hours_col ||
      columns.shift_type_col)
  ) {
    archetype = "DAILY_PUNCH_LOG";
    confidence = 92;
    reasons.push("Phát hiện cấu trúc nhật ký chấm công 1 dòng = 1 công nhân × 1 ngày.");
    // Infer date range from sample punch rows
    const sampleDates: string[] = [];
    const anchor = parseTargetPeriodMonth(
      options.target_period_month,
      options.cycle_end_date,
      options.cycle_start_date,
    );
    for (let r = dataStartRow; r <= sheet.maxRow; r += 1) {
      const cell = sheet.rows.get(r)?.get(columns.work_date_col) ?? EMPTY_CELL;
      const parsed = parseDateCell(cell, {
        isLeaveDate: false,
        date1904: sheet.date1904,
        dateOrder,
        anchor,
        allowYear1900Repair: true,
      });
      if (parsed.iso) sampleDates.push(parsed.iso);
    }
    sampleDates.sort();
    resolvedDates = {
      colToDate: new Map(),
      startDate: sampleDates[0] ?? null,
      endDate: sampleDates[sampleDates.length - 1] ?? null,
      repaired1900: false,
    };
  } else if (singleRun.length >= 5) {
    // Wide daily matrix with 1 row per worker (still handled cleanly by MULTI_ROW_SHIFT_MATRIX with rows_per_worker=1)
    archetype = "MULTI_ROW_SHIFT_MATRIX";
    confidence = 80;
    columns.date_col_start = singleRun[0].col;
    columns.date_col_end = singleRun[singleRun.length - 1].col;
    columns.cols_per_date = 1;
    resolvedDates = resolveDateHeaderMap(singleRun, options);
    reasons.push(`Phát hiện ma trận ${singleRun.length} cột ngày theo từng công nhân.`);
  } else {
    archetype = "FLAT_SUMMARY_ROW";
    const bucketCount = Object.keys(totalCols).length;
    confidence =
      columns.worker_name_col && (bucketCount >= 1 || columns.hc_workdays_col || totalCols.total_workdays)
        ? 90
        : 65;
    reasons.push("Phát hiện bảng tổng hợp phẳng 1 dòng = 1 công nhân (FLAT_SUMMARY_ROW).");
  }

  if (Object.keys(totalCols).length > 0) {
    columns.total_cols = totalCols;
  }

  if (resolvedDates.repaired1900) {
    warnings.push(
      "Đã tự động sửa lỗi định dạng ngày năm 1900 trong tiêu đề cột ngày theo kỳ lương mục tiêu.",
    );
  }

  // Estimate rows_per_worker for MULTI_ROW_SHIFT_MATRIX
  let rowsPerWorker: number | null = null;
  if (archetype === "MULTI_ROW_SHIFT_MATRIX" && sampleRowCountsPerWorker.length > 0) {
    const modeCounts = new Map<number, number>();
    for (const len of sampleRowCountsPerWorker) {
      if (len >= 2 && len <= 15) {
        modeCounts.set(len, (modeCounts.get(len) ?? 0) + 1);
      }
    }
    let bestLen = 0;
    let bestFreq = 0;
    for (const [len, freq] of modeCounts) {
      if (freq > bestFreq) {
        bestFreq = freq;
        bestLen = len;
      }
    }
    rowsPerWorker = bestLen > 0 ? bestLen : shiftLabelDataHits > 0 ? Math.max(1, shiftLabelDistinct.size) : 1;
  }

  // 7. Extract distinct raw recruiter labels from sample rows (noise-filtered!)
  const recruiterMap = new Map<string, FactoryBccRecruiterSample>();
  if (columns.recruiter_col) {
    for (let r = dataStartRow; r <= sheet.maxRow; r += 1) {
      const raw = cellToPlainString(sheet.rows.get(r)?.get(columns.recruiter_col) ?? EMPTY_CELL);
      const cleaned = cleanRecruiterRaw(raw);
      if (!cleaned) continue;
      const key = normalizePayrollAliasKey(cleaned);
      const existing = recruiterMap.get(key);
      if (existing) {
        existing.sample_count += 1;
      } else {
        recruiterMap.set(key, { raw_label: cleaned, normalized_key: key, sample_count: 1 });
      }
    }
  }

  const config: BccProfileConfig = {
    archetype,
    sheet_name: sheet.name,
    header_row: bestHeaderRow,
    sub_header_row: subHeaderRow,
    data_start_row: dataStartRow,
    rows_per_worker: rowsPerWorker,
    date_header_row: dateHeaderRow,
    date_order: dateOrder,
    hours_per_workday: hoursPerWorkday,
    columns,
  };

  return {
    archetype,
    confidence,
    reasons,
    config,
    detectedDateRange: {
      start_date: resolvedDates.startDate,
      end_date: resolvedDates.endDate,
    },
    headerPreview,
    recruiters: Array.from(recruiterMap.values()).sort((a, b) => b.sample_count - a.sample_count),
    warnings,
  };
}

// ---------------------------------------------------------------------------
// Public Entrypoint 1: inspectFactoryBccWorkbook
// ---------------------------------------------------------------------------

export async function inspectFactoryBccWorkbook(
  bytes: Uint8Array,
  fileName: string,
  options: FactoryBccOptions = {},
): Promise<FactoryBccInspectResult> {
  if (bytes.byteLength === 0) {
    return {
      ok: false,
      file_name: fileName,
      file_ext: "unknown",
      error_code: "FILE_EMPTY",
      error: "Tệp bảng chấm công trống (0 byte).",
    };
  }
  if (bytes.byteLength > FACTORY_BCC_MAX_FILE_BYTES) {
    return {
      ok: false,
      file_name: fileName,
      file_ext: "unknown",
      error_code: "FILE_TOO_LARGE",
      error: "Tệp bảng chấm công vượt quá dung lượng tối đa 15 MB.",
    };
  }

  const fileExt = detectFileFormat(bytes, fileName);
  if (fileExt === "unknown") {
    return {
      ok: false,
      file_name: fileName,
      file_ext: "unknown",
      error_code: "UNSUPPORTED_FORMAT",
      error: "Định dạng tệp không hợp lệ; chỉ hỗ trợ tệp Excel .xlsx hoặc .xls (BIFF8).",
    };
  }

  const sampledSheets = new Map<string, SampledSheet>();
  const sheetOrder: string[] = [];

  try {
    await streamWorkbookRows(bytes, fileExt, {
      maxRowsPerSheet: FACTORY_BCC_INSPECT_SAMPLE_ROWS,
      onSheetStart: ({ index, name, date1904, mergedCells }) => {
        sheetOrder.push(name);
        sampledSheets.set(name, {
          index,
          name,
          date1904,
          mergedCells: mergedCells ?? [],
          rows: new Map(),
          maxRow: 0,
          maxCol: 0,
        });
      },
      onRow: (sheetName, rowNumber, cells) => {
        const s = sampledSheets.get(sheetName);
        if (!s) return;
        s.rows.set(rowNumber, cells);
        if (rowNumber > s.maxRow) s.maxRow = rowNumber;
        for (const col of cells.keys()) {
          if (col > s.maxCol) s.maxCol = col;
        }
      },
    });
  } catch (err) {
    return {
      ok: false,
      file_name: fileName,
      file_ext: fileExt,
      error_code: "CORRUPT_WORKBOOK",
      error: `Không thể đọc tệp Excel (.${fileExt}): ${err instanceof Error ? err.message : "tệp bị hỏng"}.`,
    };
  }

  if (sheetOrder.length === 0) {
    return {
      ok: false,
      file_name: fileName,
      file_ext: fileExt,
      error_code: "NO_WORKSHEETS",
      error: "Tệp Excel không chứa sheet dữ liệu nào.",
    };
  }

  const sheetSummaries: FactoryBccSheetSummary[] = [];
  const analyses = new Map<string, SheetAnalysis>();

  for (const name of sheetOrder) {
    const s = sampledSheets.get(name)!;
    const analysis = analyzeSampledSheet(s, options);
    analyses.set(name, analysis);
    sheetSummaries.push({
      index: s.index,
      name: s.name,
      sample_row_count: s.rows.size,
      detected_col_count: s.maxCol,
      detected_archetype: analysis.archetype,
      confidence: analysis.confidence,
    });
  }

  // Pick selected sheet: explicit option > best non-guide sheet with data
  let selectedName = sheetOrder[0];
  if (options.sheet_name && sampledSheets.has(options.sheet_name)) {
    selectedName = options.sheet_name;
  } else {
    let bestRank = -1;
    for (const summary of sheetSummaries) {
      if (summary.sample_row_count === 0) continue;
      let rank = summary.confidence + Math.min(summary.sample_row_count, 20);
      if (isGuideOrNonDataSheet(summary.name)) rank -= 100;
      if (rank > bestRank) {
        bestRank = rank;
        selectedName = summary.name;
      }
    }
  }

  const selectedSheet = sampledSheets.get(selectedName)!;
  const selectedAnalysis = analyses.get(selectedName)!;

  // Build masked preview rows (strictly redacting any 12-digit CCCD!)
  const previewMaxCols = Math.min(selectedSheet.maxCol, 40);
  const previewRows: FactoryBccPreviewRow[] = [];
  const sortedRowNums = Array.from(selectedSheet.rows.keys())
    .sort((a, b) => a - b)
    .slice(0, 20);

  for (const rNum of sortedRowNums) {
    const row = selectedSheet.rows.get(rNum)!;
    const cells: string[] = [];
    for (let c = 1; c <= previewMaxCols; c += 1) {
      const cell = row.get(c) ?? EMPTY_CELL;
      let cellText = maskCccdInText(cellToPlainString(cell));
      if (c === selectedAnalysis.config.columns.cccd_col) {
        cellText = cellText.replace(CMND_9_GLOBAL_RE, (_full, digits: string) => `***${digits.slice(-4)}`);
      } else if (c === selectedAnalysis.config.columns.worker_name_col) {
        cellText = cellText.replace(
          CMND_9_IN_NAME_GLOBAL_RE,
          (_full, prefix: string, digits: string) => `${prefix}***${digits.slice(-4)}`,
        );
      }
      cells.push(cellText);
    }
    previewRows.push({ row_number: rNum, cells });
  }

  return {
    ok: true,
    file_name: fileName,
    file_ext: fileExt,
    file_bytes: bytes.byteLength,
    selected_sheet_name: selectedName,
    sheets: sheetSummaries,
    detected_archetype: selectedAnalysis.archetype,
    confidence: selectedAnalysis.confidence,
    detection_reasons: selectedAnalysis.reasons,
    proposed_config: selectedAnalysis.config,
    detected_date_range: selectedAnalysis.detectedDateRange,
    header_preview: selectedAnalysis.headerPreview,
    preview_rows: previewRows,
    distinct_recruiters: selectedAnalysis.recruiters,
    warnings: selectedAnalysis.warnings,
  };
}

// ---------------------------------------------------------------------------
// Canonical Worker Accumulator (used by all 4 Archetypes during Full Parse)
// ---------------------------------------------------------------------------

type WorkerAccumulator = {
  source_excel_row: number;
  employee_code_raw: string | null;
  worker_name_raw: string;
  worker_name_norm: string;
  extracted_cccd_hash: string | null;
  cccd_masked: string | null;
  recruiter_raw: string | null;
  recruiter_norm: string | null;
  join_date_iso: string | null;
  leave_date_iso: string | null;
  is_currently_working: boolean;
  department_raw: string | null;
  company_raw: string | null;
  note_raw: string | null;
  buckets: Record<ShiftBucketKey, number>;
  explicitTotalWorkdays: number | null;
  explicitTotalHours: number | null;
  daily: Map<string, DailyBreakdownEntry>;
  warnings: string[];
};

function createEmptyBuckets(): Record<ShiftBucketKey, number> {
  return {
    regular_day_100_h: 0,
    regular_night_130_h: 0,
    ot_day_150_h: 0,
    ot_night_150_h: 0,
    ot_night_200_h: 0,
    sunday_day_200_h: 0,
    sunday_night_270_h: 0,
    holiday_day_300_h: 0,
    holiday_night_390_h: 0,
    night_allowance_30_h: 0,
    paid_leave_h: 0,
    unpaid_leave_h: 0,
    absent_h: 0,
    late_minutes: 0,
    early_leave_minutes: 0,
    meal_count: 0,
    total_workdays: 0,
    total_hours: 0,
  };
}

function getOrCreateDailyEntry(
  daily: Map<string, DailyBreakdownEntry>,
  dateIso: string,
): DailyBreakdownEntry {
  let entry = daily.get(dateIso);
  if (!entry) {
    entry = {
      regular_day: 0,
      regular_night: 0,
      ot_150: 0,
      ot_200: 0,
      sunday: 0,
      holiday: 0,
      leave_code: null,
    };
    daily.set(dateIso, entry);
  }
  return entry;
}

function addBucketToDaily(
  daily: Map<string, DailyBreakdownEntry>,
  dateIso: string,
  bucket: ShiftBucketKey,
  value: number,
): void {
  if (value <= 0) return;
  const entry = getOrCreateDailyEntry(daily, dateIso);
  switch (bucket) {
    case "regular_day_100_h":
      entry.regular_day = round2(entry.regular_day + value);
      break;
    case "regular_night_130_h":
      entry.regular_night = round2(entry.regular_night + value);
      break;
    case "ot_day_150_h":
    case "ot_night_150_h":
      entry.ot_150 = round2(entry.ot_150 + value);
      break;
    case "ot_night_200_h":
      entry.ot_200 = round2(entry.ot_200 + value);
      break;
    case "sunday_day_200_h":
    case "sunday_night_270_h":
      entry.sunday = round2(entry.sunday + value);
      break;
    case "holiday_day_300_h":
    case "holiday_night_390_h":
      entry.holiday = round2(entry.holiday + value);
      break;
    default:
      break;
  }
}

function extractLeaveCodeFromCell(cell: RawCell): string | null {
  if (cell.kind !== "string") return null;
  const raw = stripLeadingApostrophe(cell.value).trim();
  if (!raw || EXCEL_ERR_RE.test(raw)) return null;
  const norm = normalizePayrollAliasKey(raw);
  if (LEAVE_CODE_TOKENS.has(norm)) return raw.toUpperCase();
  if (/^(年假|病假|事假|旷工|休)$/.test(raw)) return raw;
  return null;
}

function finalizeWorkerAccumulator(
  acc: WorkerAccumulator,
  rowIndex: number,
  hoursPerWorkday: number,
): ParsedFactoryBccRow {
  const b = acc.buckets;
  const workedHoursSum = round2(
    b.regular_day_100_h +
      b.regular_night_130_h +
      b.ot_day_150_h +
      b.ot_night_150_h +
      b.ot_night_200_h +
      b.sunday_day_200_h +
      b.sunday_night_270_h +
      b.holiday_day_300_h +
      b.holiday_night_390_h,
  );

  const totalHours =
    acc.explicitTotalHours !== null && acc.explicitTotalHours > 0
      ? round2(acc.explicitTotalHours)
      : workedHoursSum > 0
        ? workedHoursSum
        : round2(b.total_hours);

  let totalWorkdays: number;
  if (acc.explicitTotalWorkdays !== null && acc.explicitTotalWorkdays > 0) {
    totalWorkdays = round2(acc.explicitTotalWorkdays);
  } else if (b.total_workdays > 0) {
    totalWorkdays = round2(b.total_workdays);
  } else if (acc.daily.size > 0) {
    let daySum = 0;
    for (const d of acc.daily.values()) {
      const baseH = d.regular_day + d.regular_night + d.sunday + d.holiday;
      if (baseH > 0) {
        daySum += Math.min(1, baseH / hoursPerWorkday);
      } else if (d.ot_150 + d.ot_200 > 0) {
        daySum += Math.min(1, (d.ot_150 + d.ot_200) / hoursPerWorkday);
      }
    }
    totalWorkdays = round2(daySum);
  } else {
    const baseHours =
      b.regular_day_100_h +
      b.regular_night_130_h +
      b.sunday_day_200_h +
      b.sunday_night_270_h +
      b.holiday_day_300_h +
      b.holiday_night_390_h;
    totalWorkdays = baseHours > 0 ? round2(baseHours / hoursPerWorkday) : 0;
  }

  const dailyObj: Record<string, DailyBreakdownEntry> = {};
  const sortedDates = Array.from(acc.daily.keys()).sort();
  for (const dt of sortedDates) {
    dailyObj[dt] = acc.daily.get(dt)!;
  }

  return {
    row_index: rowIndex,
    source_excel_row: acc.source_excel_row,
    employee_code_raw: acc.employee_code_raw,
    worker_name_raw: acc.worker_name_raw,
    worker_name_norm: acc.worker_name_norm,
    extracted_cccd_hash: acc.extracted_cccd_hash,
    cccd_masked: acc.cccd_masked,
    recruiter_raw: acc.recruiter_raw,
    recruiter_norm: acc.recruiter_norm,
    join_date_iso: acc.join_date_iso,
    leave_date_iso: acc.leave_date_iso,
    is_currently_working: acc.is_currently_working,
    department_raw: acc.department_raw,
    company_raw: acc.company_raw,
    note_raw: acc.note_raw,
    regular_day_100_h: round2(b.regular_day_100_h),
    regular_night_130_h: round2(b.regular_night_130_h),
    ot_day_150_h: round2(b.ot_day_150_h),
    ot_night_150_h: round2(b.ot_night_150_h),
    ot_night_200_h: round2(b.ot_night_200_h),
    sunday_day_200_h: round2(b.sunday_day_200_h),
    sunday_night_270_h: round2(b.sunday_night_270_h),
    holiday_day_300_h: round2(b.holiday_day_300_h),
    holiday_night_390_h: round2(b.holiday_night_390_h),
    night_allowance_30_h: round2(b.night_allowance_30_h),
    paid_leave_h: round2(b.paid_leave_h),
    unpaid_leave_h: round2(b.unpaid_leave_h),
    absent_h: round2(b.absent_h),
    late_minutes: Math.round(b.late_minutes),
    early_leave_minutes: Math.round(b.early_leave_minutes),
    meal_count: round2(b.meal_count),
    total_workdays: totalWorkdays,
    total_hours: totalHours,
    daily_breakdown_json: dailyObj,
    warnings: acc.warnings,
  };
}

function buildWorkerIdentity(
  cells: SparseRow,
  cols: BccColumnMap,
  date1904: boolean,
  dateOrder: "DMY" | "MDY",
  anchor: { year: number; month: number } | null,
): {
  sttRaw: string;
  employee_code_raw: string | null;
  worker_name_raw: string;
  worker_name_norm: string;
  extracted_cccd_hash: string | null;
  cccd_masked: string | null;
  recruiter_raw: string | null;
  recruiter_norm: string | null;
  join_date_iso: string | null;
  leave_date_iso: string | null;
  is_currently_working: boolean;
  department_raw: string | null;
  company_raw: string | null;
  note_raw: string | null;
} {
  const sttRaw = cols.stt_col ? cellToPlainString(cells.get(cols.stt_col) ?? EMPTY_CELL).trim() : "";
  const rawName = cols.worker_name_col
    ? cellToPlainString(cells.get(cols.worker_name_col) ?? EMPTY_CELL)
    : "";
  const rawCccd = cols.cccd_col ? cellToPlainString(cells.get(cols.cccd_col) ?? EMPTY_CELL) : "";
  const rawEmp = cols.employee_code_col
    ? cellToPlainString(cells.get(cols.employee_code_col) ?? EMPTY_CELL)
    : "";

  const id = extractIdentityFromCells(rawName, rawCccd, rawEmp);

  const rawRecruiter = cols.recruiter_col
    ? cellToPlainString(cells.get(cols.recruiter_col) ?? EMPTY_CELL)
    : "";
  const recruiter_raw = cleanRecruiterRaw(rawRecruiter);
  const recruiter_norm = recruiter_raw ? normalizePayrollAliasKey(recruiter_raw) : null;

  const joinParsed = cols.join_date_col
    ? parseDateCell(cells.get(cols.join_date_col) ?? EMPTY_CELL, {
        isLeaveDate: false,
        date1904,
        dateOrder,
        anchor,
        allowYear1900Repair: false,
      })
    : { iso: null, isActive: false };

  const leaveParsed = cols.leave_date_col
    ? parseDateCell(cells.get(cols.leave_date_col) ?? EMPTY_CELL, {
        isLeaveDate: true,
        date1904,
        dateOrder,
        anchor,
        allowYear1900Repair: false,
      })
    : { iso: null, isActive: true };

  const deptRaw = cols.department_col
    ? maskCccdInText(cellToPlainString(cells.get(cols.department_col) ?? EMPTY_CELL).trim()) || null
    : null;
  const companyRaw = cols.company_col
    ? maskCccdInText(cellToPlainString(cells.get(cols.company_col) ?? EMPTY_CELL).trim()) || null
    : null;
  const noteRaw = cols.note_col
    ? maskCccdInText(cellToPlainString(cells.get(cols.note_col) ?? EMPTY_CELL).trim()) || null
    : null;

  return {
    sttRaw,
    employee_code_raw: id.employee_code_raw,
    worker_name_raw: id.worker_name_raw,
    worker_name_norm: id.worker_name_norm,
    extracted_cccd_hash: id.extracted_cccd_hash,
    cccd_masked: id.cccd_masked,
    recruiter_raw,
    recruiter_norm,
    join_date_iso: joinParsed.iso,
    leave_date_iso: leaveParsed.iso,
    is_currently_working: leaveParsed.iso === null,
    department_raw: deptRaw,
    company_raw: companyRaw,
    note_raw: noteRaw,
  };
}

// ---------------------------------------------------------------------------
// Public Entrypoint 2: parseFactoryBccWorkbook
// ---------------------------------------------------------------------------

export async function parseFactoryBccWorkbook(
  bytes: Uint8Array,
  fileName: string,
  config: BccProfileConfig,
  options: FactoryBccOptions = {},
): Promise<ParsedFactoryBccResult> {
  if (bytes.byteLength === 0) {
    return {
      ok: false,
      file_name: fileName,
      file_ext: "unknown",
      error_code: "FILE_EMPTY",
      error: "Tệp bảng chấm công trống (0 byte).",
    };
  }
  if (bytes.byteLength > FACTORY_BCC_MAX_FILE_BYTES) {
    return {
      ok: false,
      file_name: fileName,
      file_ext: "unknown",
      error_code: "FILE_TOO_LARGE",
      error: "Tệp bảng chấm công vượt quá dung lượng tối đa 15 MB.",
    };
  }

  const fileExt = detectFileFormat(bytes, fileName);
  if (fileExt === "unknown") {
    return {
      ok: false,
      file_name: fileName,
      file_ext: "unknown",
      error_code: "UNSUPPORTED_FORMAT",
      error: "Định dạng tệp không hợp lệ; chỉ hỗ trợ tệp Excel .xlsx hoặc .xls (BIFF8).",
    };
  }

  if (!config || !FACTORY_BCC_ARCHETYPES.includes(config.archetype)) {
    return {
      ok: false,
      file_name: fileName,
      file_ext: fileExt,
      error_code: "INVALID_CONFIG",
      error: "Cấu hình ánh xạ BCC (BccProfileConfig) không hợp lệ.",
    };
  }

  const cols = config.columns ?? {};
  const targetSheetName = options.sheet_name ?? config.sheet_name ?? null;
  const dateOrder = options.date_order ?? config.date_order ?? "DMY";
  const hoursPerWorkday = options.hours_per_workday ?? config.hours_per_workday ?? 8;
  const dateHeaderRow = config.date_header_row ?? config.header_row;
  const dataStartRow = Math.max(1, config.data_start_row);
  const anchor = parseTargetPeriodMonth(
    options.target_period_month,
    options.cycle_end_date,
    options.cycle_start_date,
  );

  const warnings: string[] = [];
  let activeSheetName: string | null = null;
  let activeDate1904 = false;
  let totalSourceRowsScanned = 0;

  // Date column map resolved when streaming passes `dateHeaderRow`
  let colToDate = new Map<number, string>();
  let minDateIso: string | null = null;
  let maxDateIso: string | null = null;

  const trackDateRange = (iso: string): void => {
    if (!minDateIso || iso < minDateIso) minDateIso = iso;
    if (!maxDateIso || iso > maxDateIso) maxDateIso = iso;
  };

  // Output collectors
  const finalizedWorkers: WorkerAccumulator[] = [];
  const punchLogAggregators = new Map<string, WorkerAccumulator>();
  let currentMatrixWorker: WorkerAccumulator | null = null;
  let reachedFooter = false;

  const flushMatrixWorker = (): void => {
    if (!currentMatrixWorker) return;
    if (currentMatrixWorker.worker_name_raw || currentMatrixWorker.employee_code_raw) {
      finalizedWorkers.push(currentMatrixWorker);
    }
    currentMatrixWorker = null;
  };

  const resolveHeaderDatesFromRow = (cells: SparseRow): void => {
    const startCol = Math.max(1, cols.date_col_start ?? 1);
    const endCol = Math.min(FACTORY_BCC_MAX_SCAN_COLS, cols.date_col_end ?? FACTORY_BCC_MAX_SCAN_COLS);
    const step = config.archetype === "DAILY_TRIPLE_COL_MATRIX" ? (cols.cols_per_date ?? 3) : 1;
    const tokens: DateHeaderToken[] = [];

    for (let c = startCol; c <= endCol; c += step) {
      const cell = cells.get(c) ?? EMPTY_CELL;
      const tok = classifyDateHeaderCell(c, cell, activeDate1904, dateOrder);
      if (tok) tokens.push(tok);
    }

    const resolved = resolveDateHeaderMap(tokens, options);
    colToDate = resolved.colToDate;
    if (resolved.startDate) trackDateRange(resolved.startDate);
    if (resolved.endDate) trackDateRange(resolved.endDate);
    if (resolved.repaired1900) {
      warnings.push("Đã tự động sửa ngày năm 1900 trong tiêu đề cột ngày theo kỳ lương mục tiêu.");
    }
  };

  const processMultiRowShiftRow = (rowNum: number, cells: SparseRow): void => {
    if (reachedFooter) return;
    const id = buildWorkerIdentity(cells, cols, activeDate1904, dateOrder, anchor);

    // Check footer row (e.g. "Tổng cộng" / "合计")
    if (
      isFooterSummaryLabel(id.worker_name_raw) ||
      isFooterSummaryLabel(id.sttRaw) ||
      (id.employee_code_raw && isFooterSummaryLabel(id.employee_code_raw))
    ) {
      flushMatrixWorker();
      reachedFooter = true;
      return;
    }

    const hasIdentity = Boolean(id.worker_name_raw || id.employee_code_raw);
    const hasConflictingCccd = Boolean(
      currentMatrixWorker &&
        id.extracted_cccd_hash &&
        currentMatrixWorker.extracted_cccd_hash &&
        id.extracted_cccd_hash !== currentMatrixWorker.extracted_cccd_hash,
    );
    const isSameWorkerAsCurrent =
      currentMatrixWorker !== null &&
      hasIdentity &&
      !hasConflictingCccd &&
      ((id.employee_code_raw &&
        currentMatrixWorker.employee_code_raw &&
        id.employee_code_raw === currentMatrixWorker.employee_code_raw) ||
        (!id.employee_code_raw &&
          id.worker_name_norm &&
          id.worker_name_norm === currentMatrixWorker.worker_name_norm &&
          normalizePayrollAliasKey(id.worker_name_raw) ===
            normalizePayrollAliasKey(currentMatrixWorker.worker_name_raw)));

    if (hasIdentity && !isSameWorkerAsCurrent) {
      flushMatrixWorker();
      currentMatrixWorker = {
        source_excel_row: rowNum,
        employee_code_raw: id.employee_code_raw,
        worker_name_raw: id.worker_name_raw,
        worker_name_norm: id.worker_name_norm,
        extracted_cccd_hash: id.extracted_cccd_hash,
        cccd_masked: id.cccd_masked,
        recruiter_raw: id.recruiter_raw,
        recruiter_norm: id.recruiter_norm,
        join_date_iso: id.join_date_iso,
        leave_date_iso: id.leave_date_iso,
        is_currently_working: id.is_currently_working,
        department_raw: id.department_raw,
        company_raw: id.company_raw,
        note_raw: id.note_raw,
        buckets: createEmptyBuckets(),
        explicitTotalWorkdays: null,
        explicitTotalHours: null,
        daily: new Map(),
        warnings: [],
      };
    }

    if (!currentMatrixWorker) return;

    // Backfill identity fields if they appeared on a lower row of the worker block
    if (!currentMatrixWorker.extracted_cccd_hash && id.extracted_cccd_hash) {
      currentMatrixWorker.extracted_cccd_hash = id.extracted_cccd_hash;
      currentMatrixWorker.cccd_masked = id.cccd_masked;
    }
    if (!currentMatrixWorker.recruiter_raw && id.recruiter_raw) {
      currentMatrixWorker.recruiter_raw = id.recruiter_raw;
      currentMatrixWorker.recruiter_norm = id.recruiter_norm;
    }
    if (!currentMatrixWorker.join_date_iso && id.join_date_iso) {
      currentMatrixWorker.join_date_iso = id.join_date_iso;
    }
    if (!currentMatrixWorker.leave_date_iso && id.leave_date_iso) {
      currentMatrixWorker.leave_date_iso = id.leave_date_iso;
      currentMatrixWorker.is_currently_working = false;
    }
    if (!currentMatrixWorker.department_raw && id.department_raw) {
      currentMatrixWorker.department_raw = id.department_raw;
    }

    // Determine shift bucket for this row
    let bucket: ShiftBucketKey = "regular_day_100_h";
    if (cols.shift_label_col) {
      const labelText = cellToPlainString(cells.get(cols.shift_label_col) ?? EMPTY_CELL);
      const classified = classifyShiftLabel(labelText, config.shift_label_map);
      if (!classified) {
        // Unknown or blank auxiliary row inside block (e.g. blank separator row) — skip numeric scan
        if (labelText.trim() !== "") return;
      } else {
        bucket = classified;
      }
    }

    // Scan ONLY mapped daily columns [date_col_start..date_col_end] (ignores right-side lookup tables!)
    const startCol = Math.max(1, cols.date_col_start ?? 1);
    const endCol = Math.min(FACTORY_BCC_MAX_SCAN_COLS, cols.date_col_end ?? 0);
    let rowDailySum = 0;

    for (let c = startCol; c <= endCol; c += 1) {
      const dateIso = colToDate.get(c);
      if (!dateIso) continue;
      const cell = cells.get(c);
      if (!cell || cell.kind === "empty" || cell.kind === "error") continue;

      const num = cellToNumeric(cell);
      if (num !== null && num > 0) {
        rowDailySum += num;
        if (bucket !== "total_workdays" && bucket !== "total_hours") {
          currentMatrixWorker.buckets[bucket] = round2(currentMatrixWorker.buckets[bucket] + num);
          addBucketToDaily(currentMatrixWorker.daily, dateIso, bucket, num);
        }
      } else {
        const leaveCode = extractLeaveCodeFromCell(cell);
        if (leaveCode) {
          const d = getOrCreateDailyEntry(currentMatrixWorker.daily, dateIso);
          if (!d.leave_code) d.leave_code = leaveCode;
        }
      }
    }

    // Fallback: if daily cells were empty for this row, check explicit total_cols on this row
    if (rowDailySum === 0 && cols.total_cols) {
      const totalColForBucket = cols.total_cols[bucket] ?? cols.total_cols.total_hours ?? null;
      if (totalColForBucket) {
        const v = cellToNumeric(cells.get(totalColForBucket) ?? EMPTY_CELL);
        if (v !== null && v > 0) {
          if (bucket === "total_workdays") {
            currentMatrixWorker.explicitTotalWorkdays = v;
          } else if (bucket === "total_hours") {
            currentMatrixWorker.explicitTotalHours = v;
          } else {
            currentMatrixWorker.buckets[bucket] = round2(currentMatrixWorker.buckets[bucket] + v);
          }
        }
      }
    } else if (bucket === "total_workdays" && rowDailySum > 0) {
      currentMatrixWorker.explicitTotalWorkdays = round2(
        (currentMatrixWorker.explicitTotalWorkdays ?? 0) + rowDailySum,
      );
    } else if (bucket === "total_hours" && rowDailySum > 0) {
      currentMatrixWorker.explicitTotalHours = round2(
        (currentMatrixWorker.explicitTotalHours ?? 0) + rowDailySum,
      );
    }
  };

  const processDailyPunchRow = (rowNum: number, cells: SparseRow): void => {
    const id = buildWorkerIdentity(cells, cols, activeDate1904, dateOrder, anchor);
    if (!id.worker_name_raw && !id.employee_code_raw) return;
    if (isFooterSummaryLabel(id.worker_name_raw) || isFooterSummaryLabel(id.sttRaw)) return;

    const workerKey = id.employee_code_raw
      ? `code:${id.employee_code_raw.toLowerCase()}`
      : id.extracted_cccd_hash
        ? `cccd:${id.extracted_cccd_hash}`
        : `name:${id.worker_name_norm}`;

    let acc = punchLogAggregators.get(workerKey);
    if (!acc) {
      acc = {
        source_excel_row: rowNum,
        employee_code_raw: id.employee_code_raw,
        worker_name_raw: id.worker_name_raw,
        worker_name_norm: id.worker_name_norm,
        extracted_cccd_hash: id.extracted_cccd_hash,
        cccd_masked: id.cccd_masked,
        recruiter_raw: id.recruiter_raw,
        recruiter_norm: id.recruiter_norm,
        join_date_iso: id.join_date_iso,
        leave_date_iso: id.leave_date_iso,
        is_currently_working: id.is_currently_working,
        department_raw: id.department_raw,
        company_raw: id.company_raw,
        note_raw: id.note_raw,
        buckets: createEmptyBuckets(),
        explicitTotalWorkdays: null,
        explicitTotalHours: null,
        daily: new Map(),
        warnings: [],
      };
      punchLogAggregators.set(workerKey, acc);
    } else {
      if (!acc.extracted_cccd_hash && id.extracted_cccd_hash) {
        acc.extracted_cccd_hash = id.extracted_cccd_hash;
        acc.cccd_masked = id.cccd_masked;
      }
      if (!acc.recruiter_raw && id.recruiter_raw) {
        acc.recruiter_raw = id.recruiter_raw;
        acc.recruiter_norm = id.recruiter_norm;
      }
      if (!acc.join_date_iso && id.join_date_iso) acc.join_date_iso = id.join_date_iso;
      if (!acc.leave_date_iso && id.leave_date_iso) {
        acc.leave_date_iso = id.leave_date_iso;
        acc.is_currently_working = false;
      }
    }

    const workDateParsed = cols.work_date_col
      ? parseDateCell(cells.get(cols.work_date_col) ?? EMPTY_CELL, {
          isLeaveDate: false,
          date1904: activeDate1904,
          dateOrder,
          anchor,
          allowYear1900Repair: true,
        })
      : { iso: null, isActive: false };

    const dateIso = workDateParsed.iso;
    if (dateIso) trackDateRange(dateIso);

    const punchInMin = cols.punch_in_col
      ? cellToTimeMinutes(cells.get(cols.punch_in_col) ?? EMPTY_CELL)
      : null;
    const punchOutMin = cols.punch_out_col
      ? cellToTimeMinutes(cells.get(cols.punch_out_col) ?? EMPTY_CELL)
      : null;

    const shiftText = cols.shift_type_col
      ? cellToPlainString(cells.get(cols.shift_type_col) ?? EMPTY_CELL)
      : "";
    const shiftNorm = normalizePayrollAliasKey(shiftText);
    const isNight =
      /\b(dem|night|ca\s*2|ca\s*dem|n)\b/.test(shiftNorm) ||
      /[夜晚]/.test(shiftText) ||
      (punchInMin !== null && (punchInMin >= 18 * 60 || punchInMin < 5 * 60));
    const isSunday = dateIso ? isSundayIso(dateIso) : false;

    const leaveCell = cols.leave_code_col ? cells.get(cols.leave_code_col) ?? EMPTY_CELL : EMPTY_CELL;
    const leaveCode = extractLeaveCodeFromCell(leaveCell);
    if (leaveCode && dateIso) {
      getOrCreateDailyEntry(acc.daily, dateIso).leave_code = leaveCode;
    }

    // Read explicit hour columns if present, else derive from work_hours_col / punch_in..punch_out
    let hours = cols.work_hours_col
      ? cellToNumeric(cells.get(cols.work_hours_col) ?? EMPTY_CELL)
      : null;
    const otHours = cols.ot_hours_col
      ? cellToNumeric(cells.get(cols.ot_hours_col) ?? EMPTY_CELL)
      : null;

    if (hours === null && punchInMin !== null && punchOutMin !== null) {
      let diffMin = punchOutMin - punchInMin;
      if (diffMin < 0) diffMin += 24 * 60;
      if (diffMin > 0 && diffMin <= 20 * 60) {
        // Deduct standard 1h break if span >= 9h
        const workedMin = diffMin >= 9 * 60 ? diffMin - 60 : diffMin;
        hours = round2(workedMin / 60);
      }
    }

    if (hours !== null && hours > 0) {
      if (isSunday) {
        const b: ShiftBucketKey = isNight ? "sunday_night_270_h" : "sunday_day_200_h";
        acc.buckets[b] = round2(acc.buckets[b] + hours);
        if (dateIso) addBucketToDaily(acc.daily, dateIso, b, hours);
      } else if (otHours === null && hours > hoursPerWorkday) {
        const regH = hoursPerWorkday;
        const extraOt = round2(hours - hoursPerWorkday);
        const regB: ShiftBucketKey = isNight ? "regular_night_130_h" : "regular_day_100_h";
        const otB: ShiftBucketKey = isNight ? "ot_night_200_h" : "ot_day_150_h";
        acc.buckets[regB] = round2(acc.buckets[regB] + regH);
        acc.buckets[otB] = round2(acc.buckets[otB] + extraOt);
        if (dateIso) {
          addBucketToDaily(acc.daily, dateIso, regB, regH);
          addBucketToDaily(acc.daily, dateIso, otB, extraOt);
        }
      } else {
        const regB: ShiftBucketKey = isNight ? "regular_night_130_h" : "regular_day_100_h";
        acc.buckets[regB] = round2(acc.buckets[regB] + hours);
        if (dateIso) addBucketToDaily(acc.daily, dateIso, regB, hours);
      }
    }

    if (otHours !== null && otHours > 0) {
      const otB: ShiftBucketKey = isSunday
        ? isNight
          ? "sunday_night_270_h"
          : "sunday_day_200_h"
        : isNight
          ? "ot_night_200_h"
          : "ot_day_150_h";
      acc.buckets[otB] = round2(acc.buckets[otB] + otHours);
      if (dateIso) addBucketToDaily(acc.daily, dateIso, otB, otHours);
    }

    // Also add any explicitly mapped extra bucket columns on the punch row (e.g. meal_count, late_minutes)
    if (cols.total_cols) {
      for (const [bKey, colIdx] of Object.entries(cols.total_cols)) {
        if (!colIdx) continue;
        const bucket = bKey as ShiftBucketKey;
        if (bucket === "total_hours" || bucket === "total_workdays") continue;
        const val = cellToNumeric(cells.get(colIdx) ?? EMPTY_CELL);
        if (val !== null && val > 0) {
          acc.buckets[bucket] = round2(acc.buckets[bucket] + val);
          if (dateIso) addBucketToDaily(acc.daily, dateIso, bucket, val);
        }
      }
    }
  };

  const processTripleColMatrixRow = (rowNum: number, cells: SparseRow): void => {
    const id = buildWorkerIdentity(cells, cols, activeDate1904, dateOrder, anchor);
    if (!id.worker_name_raw && !id.employee_code_raw) return;
    if (isFooterSummaryLabel(id.worker_name_raw) || isFooterSummaryLabel(id.sttRaw)) return;

    const acc: WorkerAccumulator = {
      source_excel_row: rowNum,
      employee_code_raw: id.employee_code_raw,
      worker_name_raw: id.worker_name_raw,
      worker_name_norm: id.worker_name_norm,
      extracted_cccd_hash: id.extracted_cccd_hash,
      cccd_masked: id.cccd_masked,
      recruiter_raw: id.recruiter_raw,
      recruiter_norm: id.recruiter_norm,
      join_date_iso: id.join_date_iso,
      leave_date_iso: id.leave_date_iso,
      is_currently_working: id.is_currently_working,
      department_raw: id.department_raw,
      company_raw: id.company_raw,
      note_raw: id.note_raw,
      buckets: createEmptyBuckets(),
      explicitTotalWorkdays: null,
      explicitTotalHours: null,
      daily: new Map(),
      warnings: [],
    };

    const startCol = Math.max(1, cols.date_col_start ?? 1);
    const endCol = Math.min(FACTORY_BCC_MAX_SCAN_COLS, cols.date_col_end ?? 0);
    const step = cols.cols_per_date ?? 3;
    const hoursOffset = cols.triple_hours_offset ?? 2;

    for (let c = startCol; c + step - 1 <= endCol; c += step) {
      const dateIso = colToDate.get(c);
      if (!dateIso) continue;

      const inCell = cells.get(c) ?? EMPTY_CELL;
      const outCell = cells.get(c + 1) ?? EMPTY_CELL;
      const hrsCell = cells.get(c + hoursOffset) ?? EMPTY_CELL;

      const inMin = cellToTimeMinutes(inCell);
      const outMin = cellToTimeMinutes(outCell);
      let hours = cellToNumeric(hrsCell);

      const leaveCode = extractLeaveCodeFromCell(hrsCell) ?? extractLeaveCodeFromCell(inCell);
      if (leaveCode) {
        getOrCreateDailyEntry(acc.daily, dateIso).leave_code = leaveCode;
      }

      if (hours === null && inMin !== null && outMin !== null) {
        let diff = outMin - inMin;
        if (diff < 0) diff += 24 * 60;
        if (diff > 0 && diff <= 20 * 60) {
          const worked = diff >= 9 * 60 ? diff - 60 : diff;
          hours = round2(worked / 60);
        }
      }

      if (hours !== null && hours > 0) {
        const isNight = inMin !== null && (inMin >= 18 * 60 || inMin < 5 * 60);
        const isSun = isSundayIso(dateIso);
        if (isSun) {
          const b: ShiftBucketKey = isNight ? "sunday_night_270_h" : "sunday_day_200_h";
          acc.buckets[b] = round2(acc.buckets[b] + hours);
          addBucketToDaily(acc.daily, dateIso, b, hours);
        } else if (hours > hoursPerWorkday) {
          const regH = hoursPerWorkday;
          const otH = round2(hours - hoursPerWorkday);
          const regB: ShiftBucketKey = isNight ? "regular_night_130_h" : "regular_day_100_h";
          const otB: ShiftBucketKey = isNight ? "ot_night_200_h" : "ot_day_150_h";
          acc.buckets[regB] = round2(acc.buckets[regB] + regH);
          acc.buckets[otB] = round2(acc.buckets[otB] + otH);
          addBucketToDaily(acc.daily, dateIso, regB, regH);
          addBucketToDaily(acc.daily, dateIso, otB, otH);
        } else {
          const regB: ShiftBucketKey = isNight ? "regular_night_130_h" : "regular_day_100_h";
          acc.buckets[regB] = round2(acc.buckets[regB] + hours);
          addBucketToDaily(acc.daily, dateIso, regB, hours);
        }
      }
    }

    if (cols.total_cols) {
      if (cols.total_cols.total_workdays) {
        const tw = cellToNumeric(cells.get(cols.total_cols.total_workdays) ?? EMPTY_CELL);
        if (tw !== null && tw > 0) acc.explicitTotalWorkdays = tw;
      }
      if (cols.total_cols.total_hours) {
        const th = cellToNumeric(cells.get(cols.total_cols.total_hours) ?? EMPTY_CELL);
        if (th !== null && th > 0) acc.explicitTotalHours = th;
      }
      if (cols.total_cols.meal_count) {
        const mc = cellToNumeric(cells.get(cols.total_cols.meal_count) ?? EMPTY_CELL);
        if (mc !== null && mc > 0) acc.buckets.meal_count = mc;
      }
    }

    finalizedWorkers.push(acc);
  };

  const processFlatSummaryRow = (rowNum: number, cells: SparseRow): void => {
    const id = buildWorkerIdentity(cells, cols, activeDate1904, dateOrder, anchor);
    if (!id.worker_name_raw && !id.employee_code_raw) return;
    // Skip untouched schema_v1 template guide row ("HD" + "VD:...")
    if (id.sttRaw.toUpperCase() === "HD" && (id.company_raw ?? "").startsWith("VD:")) return;
    if (isFooterSummaryLabel(id.worker_name_raw) || isFooterSummaryLabel(id.sttRaw)) return;

    const acc: WorkerAccumulator = {
      source_excel_row: rowNum,
      employee_code_raw: id.employee_code_raw,
      worker_name_raw: id.worker_name_raw,
      worker_name_norm: id.worker_name_norm,
      extracted_cccd_hash: id.extracted_cccd_hash,
      cccd_masked: id.cccd_masked,
      recruiter_raw: id.recruiter_raw,
      recruiter_norm: id.recruiter_norm,
      join_date_iso: id.join_date_iso,
      leave_date_iso: id.leave_date_iso,
      is_currently_working: id.is_currently_working,
      department_raw: id.department_raw,
      company_raw: id.company_raw,
      note_raw: id.note_raw,
      buckets: createEmptyBuckets(),
      explicitTotalWorkdays: null,
      explicitTotalHours: null,
      daily: new Map(),
      warnings: [],
    };

    const totalCols = cols.total_cols ?? {};
    for (const [bKey, colIdx] of Object.entries(totalCols)) {
      if (!colIdx) continue;
      const bucket = bKey as ShiftBucketKey;
      const val = cellToNumeric(cells.get(colIdx) ?? EMPTY_CELL);
      if (val === null || val < 0) continue;
      if (bucket === "total_workdays") {
        acc.explicitTotalWorkdays = val;
      } else if (bucket === "total_hours") {
        acc.explicitTotalHours = val;
      } else {
        acc.buckets[bucket] = round2(acc.buckets[bucket] + val);
      }
    }

    // Legacy schema_v1 workday columns (CÔNG HC / CÔNG CN / Công lễ)
    const hcDays = cols.hc_workdays_col
      ? cellToNumeric(cells.get(cols.hc_workdays_col) ?? EMPTY_CELL)
      : null;
    const cnDays = cols.cn_workdays_col
      ? cellToNumeric(cells.get(cols.cn_workdays_col) ?? EMPTY_CELL)
      : null;
    const holDays = cols.holiday_workdays_col
      ? cellToNumeric(cells.get(cols.holiday_workdays_col) ?? EMPTY_CELL)
      : null;

    if (hcDays !== null && hcDays > 0 && acc.buckets.regular_day_100_h === 0) {
      acc.buckets.regular_day_100_h = round2(hcDays * hoursPerWorkday);
    }
    if (cnDays !== null && cnDays > 0 && acc.buckets.sunday_day_200_h === 0) {
      acc.buckets.sunday_day_200_h = round2(cnDays * hoursPerWorkday);
    }
    if (holDays !== null && holDays > 0 && acc.buckets.holiday_day_300_h === 0) {
      acc.buckets.holiday_day_300_h = round2(holDays * hoursPerWorkday);
    }
    if (acc.explicitTotalWorkdays === null && (hcDays || cnDays || holDays)) {
      acc.explicitTotalWorkdays = round2((hcDays ?? 0) + (cnDays ?? 0) + (holDays ?? 0));
    }

    finalizedWorkers.push(acc);
  };

  try {
    let selectedSheetIndex = -1;
    await streamWorkbookRows(bytes, fileExt, {
      targetSheetName,
      maxRowsPerSheet: FACTORY_BCC_MAX_SCAN_ROWS,
      onSheetStart: ({ index, name, date1904 }) => {
        // If no targetSheetName was provided, pick first non-guide sheet
        if (!targetSheetName && selectedSheetIndex !== -1) return;
        if (!targetSheetName && isGuideOrNonDataSheet(name)) return;
        selectedSheetIndex = index;
        activeSheetName = name;
        activeDate1904 = date1904;
      },
      onRow: (sheetName, rowNumber, cells) => {
        if (sheetName !== activeSheetName) return;
        totalSourceRowsScanned += 1;

        if (
          rowNumber === dateHeaderRow &&
          (config.archetype === "MULTI_ROW_SHIFT_MATRIX" ||
            config.archetype === "DAILY_TRIPLE_COL_MATRIX")
        ) {
          resolveHeaderDatesFromRow(cells);
          return;
        }

        if (rowNumber < dataStartRow) return;

        switch (config.archetype) {
          case "MULTI_ROW_SHIFT_MATRIX":
            processMultiRowShiftRow(rowNumber, cells);
            break;
          case "DAILY_PUNCH_LOG":
            processDailyPunchRow(rowNumber, cells);
            break;
          case "DAILY_TRIPLE_COL_MATRIX":
            processTripleColMatrixRow(rowNumber, cells);
            break;
          case "FLAT_SUMMARY_ROW":
            processFlatSummaryRow(rowNumber, cells);
            break;
        }
      },
      onSheetEnd: (sheetName) => {
        if (sheetName === activeSheetName) {
          flushMatrixWorker();
        }
      },
    });
  } catch (err) {
    return {
      ok: false,
      file_name: fileName,
      file_ext: fileExt,
      error_code: "CORRUPT_WORKBOOK",
      error: `Không thể phân tích tệp Excel (.${fileExt}): ${err instanceof Error ? err.message : "lỗi đọc luồng"}.`,
    };
  }

  if (!activeSheetName) {
    return {
      ok: false,
      file_name: fileName,
      file_ext: fileExt,
      error_code: targetSheetName ? "SHEET_NOT_FOUND" : "NO_WORKSHEETS",
      error: targetSheetName
        ? `Không tìm thấy sheet "${targetSheetName}" trong tệp Excel.`
        : "Tệp Excel không có sheet dữ liệu hợp lệ.",
    };
  }

  const allAccumulators =
    config.archetype === "DAILY_PUNCH_LOG"
      ? Array.from(punchLogAggregators.values())
      : finalizedWorkers;

  const rows: ParsedFactoryBccRow[] = [];
  const recruiterBuckets = new Map<string, FactoryBccRecruiterSample>();

  for (let i = 0; i < allAccumulators.length; i += 1) {
    const finalized = finalizeWorkerAccumulator(allAccumulators[i], i + 1, hoursPerWorkday);
    rows.push(finalized);
    if (finalized.recruiter_raw && finalized.recruiter_norm) {
      const existing = recruiterBuckets.get(finalized.recruiter_norm);
      if (existing) {
        existing.sample_count += 1;
      } else {
        recruiterBuckets.set(finalized.recruiter_norm, {
          raw_label: finalized.recruiter_raw,
          normalized_key: finalized.recruiter_norm,
          sample_count: 1,
        });
      }
    }
  }

  return {
    ok: true,
    file_name: fileName,
    file_ext: fileExt,
    sheet_name: activeSheetName,
    archetype: config.archetype,
    config_used: {
      ...config,
      sheet_name: activeSheetName,
      date_order: dateOrder,
      hours_per_workday: hoursPerWorkday,
    },
    detected_date_range: {
      start_date: minDateIso,
      end_date: maxDateIso,
    },
    total_source_rows_scanned: totalSourceRowsScanned,
    total_workers: rows.length,
    distinct_recruiters: Array.from(recruiterBuckets.values()).sort(
      (a, b) => b.sample_count - a.sample_count,
    ),
    rows,
    warnings,
  };
}
