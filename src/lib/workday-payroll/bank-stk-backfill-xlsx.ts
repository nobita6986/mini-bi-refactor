/**
 * Bulk Bank STK Backfill Workbook Parser (.xlsx + .xls).
 *
 * Design & safety invariants:
 * - Bounded memory: MAX_FILE_BYTES = 15 MB, MAX_SCAN_COLS = 160, MAX_SCAN_ROWS = 50_000.
 * - `.xlsx`: streams via `ExcelJS.stream.xlsx.WorkbookReader` (NEVER `wb.xlsx.load()`).
 *   Pre-reads tiny ZIP workbook metadata (`xl/workbook.xml`, rels, sharedStrings, styles) to
 *   avoid ExcelJS 4.4.0's zip-entry ordering bug and preserve exact sheet names & date1904 flag.
 * - `.xls`: reads binary OLE2/CFB BIFF8 via `biff8-xls-reader.ts` (zero formula evaluation).
 * - Zero-PII guarantee: any CCCD/CMND (dedicated column, Jahwa `R02630-0006122`, or embedded
 *   inside worker name / holder name) is hashed to SHA-256 hex in RAM and immediately
 *   stripped/masked. Raw CCCD is NEVER returned.
 * - Zero formula-injection guarantee: output cells neutralize leading `=`, `+`, `-`, `@`, `\t`,
 *   `\r` triggers, and formula-like STK values are rejected/skipped.
 * - Supports real-world layouts:
 *   - Value (`File đi lệnh ngân hàng` where col 5 may be `Ghi chú`)
 *   - Jahwa (`Lệnh ngân hàng LCN` / `Jahwa`)
 *   - Shinsung (`Shinsung`, including embedded CCCD & `-Loan` borrowed-ID names)
 *   - Adjacent short bank column (`Ngân hàng TMCP Kỹ thương Việt Nam` | `Techcombank`)
 *   - Wave 3 6-col `Lenh_Chuyen_Khoan` export (`STT`, `Họ và tên`, `Số tài khoản`, `Số tiền`,
 *     `Nội dung chuyển tiền`, `Ngân hàng`).
 */

import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import { inflateRawSync } from "node:zlib";
import type ExcelJS from "exceljs";
import {
  isOle2CfbMagic,
  readBiff8XlsWorkbook,
  type Biff8CellValue,
} from "./biff8-xls-reader.ts";
import { normalizePayrollAliasKey } from "./contract.ts";
import { neutralizeSpreadsheetCell } from "../export/spreadsheet-security.ts";

export const BANK_STK_BACKFILL_MAX_FILE_BYTES = 15 * 1024 * 1024;
export const BANK_STK_BACKFILL_MAX_SCAN_COLS = 160;
export const BANK_STK_BACKFILL_MAX_SCAN_ROWS = 50_000;
const HEADER_SCAN_MAX_ROWS = 25;

export type VietnamBankHint = {
  bank_id: string | null;
  display_name: string | null;
  raw_clean: string;
};

export type BankStkBackfillSheetSummary = {
  index: number;
  name: string;
  sample_row_count: number;
  detected_header_row: number | null;
  has_name_and_account: boolean;
  score: number;
};

export type BankStkBackfillRow = {
  row_number: number;
  worker_name_raw: string;
  worker_name_norm: string;
  bank_account_number: string;
  bank_name_raw: string;
  bank_name_normalized: string | null;
  bank_code_hint: string | null;
  account_holder_name: string | null;
  employee_code_raw: string | null;
  worker_code_raw: string | null;
  extracted_cccd_hash: string | null;
  cccd_masked: string | null;
};

export type BankStkBackfillSkippedRow = {
  row_number: number;
  reason: string;
  worker_name_masked: string | null;
};

export type BankStkBackfillSuccess = {
  ok: true;
  file_name: string;
  file_ext: "xlsx" | "xls";
  selected_sheet_name: string;
  sheets: BankStkBackfillSheetSummary[];
  rows: BankStkBackfillRow[];
  skipped_rows: BankStkBackfillSkippedRow[];
  warnings: string[];
};

export type BankStkBackfillFailure = {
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
    | "HEADER_NOT_FOUND";
  error: string;
};

export type BankStkBackfillResult = BankStkBackfillSuccess | BankStkBackfillFailure;

export type BankStkBackfillOptions = {
  sheet_name?: string | null;
};

// ---------------------------------------------------------------------------
// Internal Types & Regex Constants
// ---------------------------------------------------------------------------

type RawCell =
  | { kind: "empty" }
  | { kind: "string"; value: string }
  | { kind: "number"; value: number; numFmt: string }
  | { kind: "date"; value: Date }
  | { kind: "boolean"; value: boolean }
  | { kind: "error"; error: string };

type SparseRow = Map<number, RawCell>;

const EMPTY_CELL: RawCell = { kind: "empty" };
const EXCEL_ERR_RE = /^#(REF!|VALUE!|N\/A|DIV\/0!|NAME\?|NUM!|NULL!|GETTING_DATA)$/i;
const ZIP_MAGIC_0 = 0x50;
const ZIP_MAGIC_1 = 0x4b;

const CCCD_12_GLOBAL_RE = /(?<!\d)(\d{12})(?!\d)/g;
const CCCD_12_SINGLE_RE = /(?<!\d)(\d{12})(?!\d)/;
const JAHWA_CCCD_GLOBAL_RE = /(?<![A-Za-z0-9])R\s*(\d{3,8})\s*[-–—.]\s*(\d{4,9})(?![A-Za-z0-9])/gi;
const JAHWA_CCCD_SINGLE_RE = /(?<![A-Za-z0-9])R\s*(\d{3,8})\s*[-–—.]\s*(\d{4,9})(?![A-Za-z0-9])/i;
const APOS_CCCD_GLOBAL_RE = /['‘’](\d{9,12})(?!\d)/g;
const CMND_9_IN_NAME_GLOBAL_RE = /(^|[\s([{'‘’\-–—])['‘’]?(\d{9})(?!\d)/g;
const BORROWED_ID_HYPHEN_RE =
  /^([A-Za-zÀ-ỹ]+(?:\s+[A-Za-zÀ-ỹ]+)+)\s+[-–—]\s*([A-Za-zÀ-ỹ]+(?:\s+[A-Za-zÀ-ỹ]+){0,2})$/;
const NOISE_CODE_RE = /^(?:0+(?:\.0+)?|[-–—_./\\*+=]+|n\/?a|null|none)$/i;
const SCIENTIFIC_NUM_RE = /^\d+(?:[.,]\d+)?e[+-]?\d+$/i;
const FORMULA_TRIGGER_RE = /^\s*[=+\-@\t\r]/;
const HANZI_RE = /[\u4E00-\u9FFF\u3400-\u4DBF\uF900-\uFAFF\u3000-\u303F]+/g;

const PREFERRED_SHEET_NAME_RE =
  /(lenh.*ngan\s*hang|lenh.*chuyen\s*khoan|di\s*lenh|\blcn\b|\bbank\b|chuyen\s*khoan|jahwa|shinsung|thanh\s*toan|\bvalue\b)/i;
const SKIP_SHEET_NAME_RE =
  /^(canh\s*bao\s*thieu\s*stk|huong\s*dan|guide|readme|instructions|lookup|ref|summary|tong\s*hop\s*loi)$/i;

// ---------------------------------------------------------------------------
// Vietnam Bank Catalog Normalization (aligned with VietQR bank IDs)
// ---------------------------------------------------------------------------

type BankCatalogEntry = {
  bank_id: string;
  display_name: string;
  aliases: readonly string[];
};

// Ordered from most-specific to shortest aliases to eliminate substring collisions.
const VIETNAM_BANK_CATALOG: readonly BankCatalogEntry[] = Object.freeze([
  {
    bank_id: "ICB",
    display_name: "VietinBank",
    aliases: [
      "cong thuong viet nam",
      "vietinbank",
      "vietin bank",
      "vietin",
      "icb",
      "ctg",
    ],
  },
  {
    bank_id: "VCB",
    display_name: "Vietcombank",
    aliases: [
      "ngoai thuong viet nam",
      "vietcombank",
      "vietcom bank",
      "vietcom",
      "vcb",
    ],
  },
  {
    bank_id: "TCB",
    display_name: "Techcombank",
    aliases: [
      "ky thuong viet nam",
      "techcombank",
      "techcom bank",
      "techcom",
      "tcb",
    ],
  },
  {
    bank_id: "BIDV",
    display_name: "BIDV",
    aliases: [
      "dau tu va phat trien viet nam",
      "dau tu va phat trien",
      "bidv",
    ],
  },
  {
    bank_id: "VBA",
    display_name: "Agribank",
    aliases: [
      "nong nghiep va phat trien nong thon viet nam",
      "nong nghiep va phat trien nong thon",
      "nong nghiep",
      "agribank",
      "agri bank",
      "vba",
    ],
  },
  {
    bank_id: "MB",
    display_name: "MBBank",
    aliases: [
      "tmcp quan doi",
      "ngan hang quan doi",
      "mbbank",
      "mb bank",
      "military bank",
      "mb",
    ],
  },
  {
    bank_id: "ACB",
    display_name: "ACB",
    aliases: ["tmcp a chau", "ngan hang a chau", "asia commercial", "acb"],
  },
  {
    bank_id: "VPB",
    display_name: "VPBank",
    aliases: ["viet nam thinh vuong", "vpbank", "vp bank", "vpb"],
  },
  {
    bank_id: "TPB",
    display_name: "TPBank",
    aliases: ["tien phong", "tpbank", "tp bank", "tpb"],
  },
  {
    bank_id: "STB",
    display_name: "Sacombank",
    aliases: ["sai gon thuong tin", "sacombank", "sacom bank", "sacom", "stb"],
  },
  {
    bank_id: "SGICB",
    display_name: "SaigonBank",
    aliases: ["sai gon cong thuong", "saigonbank", "saigon bank", "sgicb"],
  },
  {
    bank_id: "SHB",
    display_name: "SHB",
    aliases: ["sai gon ha noi", "shbank", "shb"],
  },
  {
    bank_id: "SHBVN",
    display_name: "ShinhanBank",
    aliases: ["shinhan viet nam", "shinhanbank", "shinhan bank", "shinhan", "shbvn"],
  },
  {
    bank_id: "HDB",
    display_name: "HDBank",
    aliases: [
      "phat trien tp ho chi minh",
      "phat trien thanh pho ho chi minh",
      "phat trien tphcm",
      "hdbank",
      "hd bank",
      "hdb",
    ],
  },
  {
    bank_id: "VIB",
    display_name: "VIB",
    aliases: ["quoc te viet nam", "quoc te", "vib"],
  },
  {
    bank_id: "EIB",
    display_name: "Eximbank",
    aliases: ["xuat nhap khau viet nam", "xuat nhap khau", "eximbank", "exim bank", "eib"],
  },
  {
    bank_id: "MSB",
    display_name: "MSB",
    aliases: ["hang hai viet nam", "hang hai", "maritime bank", "msb"],
  },
  {
    bank_id: "OCB",
    display_name: "OCB",
    aliases: ["phuong dong", "orient commercial", "ocb"],
  },
  {
    bank_id: "LPB",
    display_name: "LPBank",
    aliases: [
      "buu dien lien viet",
      "loc phat viet nam",
      "lienvietpostbank",
      "lien viet post bank",
      "lpbank",
      "lp bank",
      "lpb",
    ],
  },
  {
    bank_id: "SEAB",
    display_name: "SeABank",
    aliases: ["dong nam a", "seabank", "sea bank", "seab"],
  },
  {
    bank_id: "NCB",
    display_name: "NCB",
    aliases: ["quoc dan", "national citizen", "ncb"],
  },
  {
    bank_id: "NAB",
    display_name: "NamABank",
    aliases: ["tmcp nam a", "ngan hang nam a", "namabank", "nam a bank", "nab"],
  },
  {
    bank_id: "BAB",
    display_name: "BacABank",
    aliases: ["tmcp bac a", "ngan hang bac a", "bacabank", "bac a bank", "bab"],
  },
  {
    bank_id: "KLB",
    display_name: "KienLongBank",
    aliases: ["kien long", "kienlongbank", "kienlong bank", "klb"],
  },
  {
    bank_id: "PVCB",
    display_name: "PVcomBank",
    aliases: ["dai chung viet nam", "pvcombank", "pvcom bank", "pvcb"],
  },
  {
    bank_id: "VAB",
    display_name: "VietABank",
    aliases: ["tmcp viet a", "ngan hang viet a", "vietabank", "viet a bank", "vab"],
  },
  {
    bank_id: "VIETBANK",
    display_name: "VietBank",
    aliases: ["viet nam thuong tin", "vietbank", "viet bank"],
  },
  {
    bank_id: "VCCB",
    display_name: "VietCapitalBank",
    aliases: ["ban viet", "vietcapitalbank", "viet capital bank", "bvbank", "vccb"],
  },
  {
    bank_id: "BVB",
    display_name: "BaoVietBank",
    aliases: ["bao viet", "baovietbank", "bao viet bank", "bvb"],
  },
  {
    bank_id: "ABB",
    display_name: "ABBANK",
    aliases: ["an binh", "abbank", "ab bank", "abb"],
  },
  {
    bank_id: "PGB",
    display_name: "PGBank",
    aliases: ["xang dau petrolimex", "pgbank", "pg bank", "pgb"],
  },
  {
    bank_id: "WVN",
    display_name: "Woori",
    aliases: ["woori viet nam", "wooribank", "woori bank", "woori", "wvn"],
  },
  {
    bank_id: "HSBC",
    display_name: "HSBC",
    aliases: ["hsbc viet nam", "hsbc"],
  },
  {
    bank_id: "PBVN",
    display_name: "PublicBank",
    aliases: ["public viet nam", "publicbank", "public bank", "pbvn"],
  },
  {
    bank_id: "CIMB",
    display_name: "CIMB",
    aliases: ["cimb viet nam", "cimb"],
  },
  {
    bank_id: "UOB",
    display_name: "UnitedOverseas",
    aliases: ["united overseas", "uob viet nam", "uob"],
  },
  {
    bank_id: "SCVN",
    display_name: "StandardChartered",
    aliases: ["standard chartered", "scvn"],
  },
  {
    bank_id: "HLBVN",
    display_name: "HongLeong",
    aliases: ["hong leong", "hongleong", "hlbvn"],
  },
  {
    bank_id: "IVB",
    display_name: "IndovinaBank",
    aliases: ["indovina", "ivb"],
  },
  {
    bank_id: "VRB",
    display_name: "VRB",
    aliases: ["lien doanh viet nga", "viet nga", "vrb"],
  },
  {
    bank_id: "COOPBANK",
    display_name: "COOPBANK",
    aliases: ["hop tac xa viet nam", "co opbank", "coopbank", "coop bank"],
  },
  {
    bank_id: "VIKKI",
    display_name: "Vikki",
    aliases: ["tmcp dong a", "dongabank", "dong a bank", "vikki"],
  },
  {
    bank_id: "VBSP",
    display_name: "VBSP",
    aliases: ["chinh sach xa hoi", "vbsp"],
  },
  {
    bank_id: "GPB",
    display_name: "GPBank",
    aliases: ["dau khi toan cau", "gpbank", "gp bank", "gpb"],
  },
  {
    bank_id: "CBB",
    display_name: "CBBank",
    aliases: ["xay dung viet nam", "cbbank", "cb bank", "cbb"],
  },
  {
    bank_id: "MBV",
    display_name: "MBV",
    aliases: ["dai duong", "oceanbank", "ocean bank", "mbv"],
  },
  {
    bank_id: "SCB",
    display_name: "SCB",
    aliases: ["tmcp sai gon", "ngan hang sai gon", "scb"],
  },
  {
    bank_id: "CAKE",
    display_name: "CAKE",
    aliases: ["cake by vpbank", "cake"],
  },
  {
    bank_id: "UBANK",
    display_name: "Ubank",
    aliases: ["ubank"],
  },
  {
    bank_id: "TIMO",
    display_name: "Timo",
    aliases: ["timo"],
  },
  {
    bank_id: "KBANK",
    display_name: "KBank",
    aliases: ["kasikornbank", "kbank"],
  },
  {
    bank_id: "LIOBANK",
    display_name: "Liobank",
    aliases: ["liobank", "lio bank"],
  },
  {
    bank_id: "VIETTEL_PAY",
    display_name: "ViettelMoney",
    aliases: ["viettelmoney", "viettel money", "viettelpay", "viettel pay"],
  },
  {
    bank_id: "VNPTMONEY",
    display_name: "VNPTMoney",
    aliases: ["vnptmoney", "vnpt money", "vnptpay"],
  },
  {
    bank_id: "MOMO",
    display_name: "MoMo",
    aliases: ["momo"],
  },
  {
    bank_id: "ZALOPAY",
    display_name: "ZaloPay",
    aliases: ["zalopay", "zalo pay"],
  },
]);

type CompiledBankAlias = {
  bank_id: string;
  display_name: string;
  alias: string;
  re: RegExp;
};

const COMPILED_BANK_ALIASES: readonly CompiledBankAlias[] = VIETNAM_BANK_CATALOG.flatMap((entry) =>
  entry.aliases.map((alias) => ({
    bank_id: entry.bank_id,
    display_name: entry.display_name,
    alias,
    re: new RegExp(`(?:^| )${alias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:$| )`),
  })),
).sort((a, b) => b.alias.length - a.alias.length);

export function normalizeVietnamBankHint(rawBank: string | null | undefined): VietnamBankHint {
  const rawClean = stripLeadingApostrophe(typeof rawBank === "string" ? rawBank : "")
    .normalize("NFC")
    .replace(/\s+/g, " ")
    .trim();
  if (!rawClean || EXCEL_ERR_RE.test(rawClean) || NOISE_CODE_RE.test(rawClean)) {
    return { bank_id: null, display_name: null, raw_clean: "" };
  }

  const norm = normalizePayrollAliasKey(rawClean);
  if (!norm) {
    return { bank_id: null, display_name: null, raw_clean: rawClean };
  }

  // Exact normalized alias match first (highest precision)
  for (const item of COMPILED_BANK_ALIASES) {
    if (norm === item.alias) {
      return { bank_id: item.bank_id, display_name: item.display_name, raw_clean: rawClean };
    }
  }

  // Bounded phrase match (longest alias wins)
  for (const item of COMPILED_BANK_ALIASES) {
    if (item.alias.length >= 3 && item.re.test(norm)) {
      return { bank_id: item.bank_id, display_name: item.display_name, raw_clean: rawClean };
    }
  }

  // Check 2-letter short bank codes only when exact standalone token (e.g. "MB - Ha Noi")
  if (/(?:^| )mb(?:$| )/.test(norm) && !/\bmbv\b/.test(norm)) {
    return { bank_id: "MB", display_name: "MBBank", raw_clean: rawClean };
  }

  return { bank_id: null, display_name: null, raw_clean: rawClean };
}

// ---------------------------------------------------------------------------
// Zero-PII & Formula-Safety Helpers
// ---------------------------------------------------------------------------

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function stripLeadingApostrophe(value: string): string {
  const trimmed = value.trim();
  return /^['‘’]/.test(trimmed) ? trimmed.slice(1).trim() : trimmed;
}

function safeTextForOutput(value: string): string {
  const masked = maskCccdInText(value).trim();
  if (!masked) return "";
  return neutralizeSpreadsheetCell(masked);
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

function extractJahwaCccdDigits(raw: string): string | null {
  const m = JAHWA_CCCD_SINGLE_RE.exec(raw);
  if (!m) return null;
  const digits = `${m[1]}${m[2]}`;
  return digits.length >= 9 && digits.length <= 12 ? digits : null;
}

function extractCccdDigits(raw: string, dedicatedColumn: boolean): string | null {
  const stripped = stripLeadingApostrophe(raw).trim();
  if (!stripped) return null;
  const jahwa = extractJahwaCccdDigits(stripped);
  if (jahwa) return jahwa;
  if (dedicatedColumn) {
    const clean = stripped.replace(/[\s.\-–—]+/g, "");
    if (/^\d{9,12}$/.test(clean)) return clean;
    return null;
  }
  const apos = /['‘’](\d{9,12})(?!\d)/.exec(stripped);
  if (apos) return apos[1];
  const m12 = CCCD_12_SINGLE_RE.exec(stripped);
  if (m12) return m12[1];
  const m9 = /(?:^|[\s([{'‘’\-–—])['‘’]?(\d{9})(?!\d)/.exec(stripped);
  if (m9) return m9[1];
  return null;
}

function stripCccdAndHanziFromName(raw: string): string {
  const firstLine = (stripLeadingApostrophe(raw).normalize("NFC").split(/\r?\n/)[0] ?? "").trim();
  const cleaned = firstLine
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
  return maskCccdInText(cleaned);
}

function extractPrimaryWorkerName(cleanName: string): string {
  const borrowed = BORROWED_ID_HYPHEN_RE.exec(cleanName);
  if (borrowed && borrowed[1].trim().length >= 4) {
    return borrowed[1].trim();
  }
  return cleanName;
}

function normalizeOptionalCode(raw: string): string | null {
  const trimmed = stripLeadingApostrophe(raw).replace(/\s+/g, " ").trim();
  if (!trimmed || EXCEL_ERR_RE.test(trimmed) || NOISE_CODE_RE.test(trimmed)) return null;
  const safe = safeTextForOutput(trimmed);
  return safe || null;
}

function maskWorkerNameForSkipLog(rawName: string): string | null {
  const cleaned = stripCccdAndHanziFromName(rawName);
  if (!cleaned) return null;
  return neutralizeSpreadsheetCell(cleaned).slice(0, 64);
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

function detectFileFormat(bytes: Uint8Array): "xlsx" | "xls" | "unknown" {
  if (isOle2CfbMagic(bytes)) return "xls";
  if (isZipMagic(bytes)) return "xlsx";
  return "unknown";
}

function cellToPlainString(cell: RawCell): string {
  switch (cell.kind) {
    case "empty":
      return "";
    case "string":
      return cell.value;
    case "number": {
      if (!Number.isFinite(cell.value)) return "";
      if (Number.isInteger(cell.value) && Math.abs(cell.value) <= Number.MAX_SAFE_INTEGER) {
        const s = BigInt(Math.trunc(cell.value)).toString();
        const fmt = cell.numFmt.trim();
        if (cell.value >= 0 && /^0+$/.test(fmt) && fmt.length > s.length && fmt.length <= 24) {
          return s.padStart(fmt.length, "0");
        }
        return s;
      }
      return String(cell.value);
    }
    case "date":
      return cell.value.toISOString().slice(0, 10);
    case "boolean":
      return cell.value ? "TRUE" : "FALSE";
    case "error":
      return cell.error;
  }
}

function normalizeBankAccountCell(
  cell: RawCell,
): { stk: string | null; reason: string | null; embeddedCccd: string | null } {
  if (cell.kind === "empty" || cell.kind === "boolean" || cell.kind === "date") {
    return { stk: null, reason: "EMPTY_STK", embeddedCccd: null };
  }
  if (cell.kind === "error") {
    return { stk: null, reason: `EXCEL_ERROR:${cell.error}`, embeddedCccd: null };
  }

  if (cell.kind === "number") {
    if (!Number.isFinite(cell.value) || cell.value <= 0 || !Number.isInteger(cell.value)) {
      return { stk: null, reason: "INVALID_NUMERIC_STK", embeddedCccd: null };
    }
    if (cell.value > Number.MAX_SAFE_INTEGER) {
      return { stk: null, reason: "STK_PRECISION_LOSS", embeddedCccd: null };
    }
    const rawStr = BigInt(Math.trunc(cell.value)).toString();
    const fmt = cell.numFmt.trim();
    const padded =
      /^0+$/.test(fmt) && fmt.length > rawStr.length && fmt.length <= 24
        ? rawStr.padStart(fmt.length, "0")
        : rawStr;
    if (padded.length < 4 || padded.length > 28) {
      return { stk: null, reason: "INVALID_STK_LENGTH", embeddedCccd: null };
    }
    return { stk: padded, reason: null, embeddedCccd: null };
  }

  // String cell
  const raw = cell.value;
  if (raw.trim() === "") {
    return { stk: null, reason: "EMPTY_STK", embeddedCccd: null };
  }
  // Reject Excel formula triggers (after allowing single leading apostrophe used for text formatting)
  const hadTextApostrophe = /^['‘’]/.test(raw.trim());
  const unquoted = hadTextApostrophe ? raw.trim().slice(1) : raw;
  if (FORMULA_TRIGGER_RE.test(unquoted)) {
    return { stk: null, reason: "FORMULA_TRIGGER_REJECTED", embeddedCccd: null };
  }

  const trimmed = unquoted.trim();
  if (EXCEL_ERR_RE.test(trimmed) || NOISE_CODE_RE.test(trimmed)) {
    return { stk: null, reason: "EMPTY_OR_NOISE_STK", embeddedCccd: null };
  }
  if (SCIENTIFIC_NUM_RE.test(trimmed.replace(/\s+/g, ""))) {
    return { stk: null, reason: "SCIENTIFIC_NOTATION_STK", embeddedCccd: null };
  }

  const jahwaCccd = extractJahwaCccdDigits(trimmed);
  if (jahwaCccd) {
    return { stk: null, reason: "CCCD_IN_STK_COLUMN", embeddedCccd: jahwaCccd };
  }

  // Trim spaces, hyphens, dashes, dots, underscores while strictly preserving leading zeros.
  const cleaned = trimmed.replace(/[\s\-–—._]+/g, "").toUpperCase();
  if (!cleaned || !/^[A-Z0-9]+$/.test(cleaned)) {
    return { stk: null, reason: "INVALID_STK_CHARS", embeddedCccd: null };
  }
  if (!/\d{4,}/.test(cleaned) || cleaned.length < 4 || cleaned.length > 28) {
    return { stk: null, reason: "INVALID_STK_LENGTH", embeddedCccd: null };
  }
  return { stk: cleaned, reason: null, embeddedCccd: null };
}

function isFooterSummaryLabel(text: string): boolean {
  const norm = normalizePayrollAliasKey(text);
  if (
    norm === "tong" ||
    norm === "tong cong" ||
    norm === "tong tien" ||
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

// ---------------------------------------------------------------------------
// Bounded ZIP Metadata Reader for .xlsx (fixes ExcelJS 4.4.0 ordering bug)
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
    let combined = "";
    for (const tMatch of siMatch[1].matchAll(tRe)) {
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
// Unified Streaming Reader (.xlsx via WorkbookReader, .xls via BIFF8)
// ---------------------------------------------------------------------------

async function loadExcelJs(): Promise<typeof import("exceljs")> {
  const imported = await import("exceljs");
  return (imported as { default?: typeof import("exceljs") }).default ?? imported;
}

function convertExcelJsValue(val: unknown, numFmt: string): RawCell {
  if (val === null || val === undefined) return EMPTY_CELL;
  if (val instanceof Date) return { kind: "date", value: val };
  if (typeof val === "number") {
    return Number.isFinite(val) ? { kind: "number", value: val, numFmt } : { kind: "error", error: "#N/A" };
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
      // Read cached result ONLY — never evaluate untrusted formulas.
      if (!("result" in rec) || rec.result === undefined || rec.result === null) {
        return { kind: "error", error: "#N/A" };
      }
      return convertExcelJsValue(rec.result, numFmt);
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
      return { kind: "number", value: cell.value, numFmt: "" };
    case "boolean":
      return { kind: "boolean", value: cell.value };
    case "error":
      return { kind: "error", error: cell.error };
  }
}

type StreamSheetHandlers = {
  targetSheetName?: string | null;
  maxRowsPerSheet: number;
  onSheetStart?: (info: { index: number; name: string }) => void;
  onRow: (sheetName: string, rowNumber: number, cells: SparseRow) => void;
};

async function streamWorkbookRows(
  bytes: Uint8Array,
  fileExt: "xlsx" | "xls",
  handlers: StreamSheetHandlers,
): Promise<{ sheetNames: string[] }> {
  if (fileExt === "xls") {
    const wb = readBiff8XlsWorkbook(bytes, {
      maxFileBytes: BANK_STK_BACKFILL_MAX_FILE_BYTES,
      maxRows: BANK_STK_BACKFILL_MAX_SCAN_ROWS,
      maxCols: BANK_STK_BACKFILL_MAX_SCAN_COLS,
      previewMaxRows: handlers.maxRowsPerSheet,
      targetSheetName: handlers.targetSheetName ?? null,
    });
    const sheetNames = wb.sheets.map((s) => s.name);
    for (const sheet of wb.sheets) {
      if (handlers.targetSheetName && sheet.name !== handlers.targetSheetName) continue;
      handlers.onSheetStart?.({ index: sheet.index, name: sheet.name });
      const rowNums = Array.from(sheet.rows.keys()).sort((a, b) => a - b);
      for (const rNum of rowNums) {
        if (rNum > handlers.maxRowsPerSheet) break;
        const biffRow = sheet.rows.get(rNum);
        if (!biffRow) continue;
        const sparse: SparseRow = new Map();
        for (const [col, cell] of biffRow) {
          if (col >= 1 && col <= BANK_STK_BACKFILL_MAX_SCAN_COLS) {
            sparse.set(col, convertBiff8Value(cell));
          }
        }
        if (sparse.size > 0) handlers.onRow(sheet.name, rNum, sparse);
      }
    }
    return { sheetNames };
  }

  const meta = readXlsxZipMetadata(bytes);
  const excel = await loadExcelJs();
  const nodeBuf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const reader = new excel.stream.xlsx.WorkbookReader(Readable.from([nodeBuf]), {
    sharedStrings: "cache",
    hyperlinks: "ignore",
    styles: "cache",
    worksheets: "emit",
    entries: "ignore",
  });

  // Pre-seed internal metadata to eliminate ExcelJS 4.4.0 zip entry ordering bug.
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
  if (meta.rels.length > 0) readerInternal.workbookRels = meta.rels;
  if (meta.sharedStrings) readerInternal.sharedStrings = meta.sharedStrings;
  if (meta.stylesXmlBuffer && typeof readerInternal._parseStyles === "function") {
    await readerInternal._parseStyles(Readable.from([meta.stylesXmlBuffer]));
  }

  const sheetByNo = new Map<number, XlsxZipSheetMeta>();
  for (const s of meta.sheets) sheetByNo.set(s.sheetNo, s);

  const discoveredNames = meta.sheets.map((s) => s.name);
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

    if (!discoveredNames.includes(sheetName)) discoveredNames.push(sheetName);

    const skipThisSheet =
      Boolean(handlers.targetSheetName) && sheetName !== handlers.targetSheetName;

    if (skipThisSheet) {
      for await (const skippedRow of wsReader) {
        void skippedRow;
      }
      sheetIdx += 1;
      continue;
    }

    handlers.onSheetStart?.({ index: sheetIdx, name: sheetName });

    for await (const row of wsReader) {
      const rNum = row.number;
      if (rNum > handlers.maxRowsPerSheet) continue;
      const sparse: SparseRow = new Map();
      row.eachCell({ includeEmpty: false }, (cell: ExcelJS.Cell, colNumber: number) => {
        if (colNumber < 1 || colNumber > BANK_STK_BACKFILL_MAX_SCAN_COLS) return;
        const numFmt = typeof cell.numFmt === "string" ? cell.numFmt : "";
        const converted = convertExcelJsValue(cell.value, numFmt);
        if (converted.kind !== "empty") sparse.set(colNumber, converted);
      });
      if (sparse.size > 0) handlers.onRow(sheetName, rNum, sparse);
    }

    sheetIdx += 1;
  }

  return { sheetNames: discoveredNames };
}

// ---------------------------------------------------------------------------
// Header Detection & Column Auto-Mapping
// ---------------------------------------------------------------------------

type BackfillColumnMap = {
  stt_col: number | null;
  worker_name_col: number | null;
  bank_account_col: number | null;
  bank_col: number | null;
  bank_short_col: number | null;
  account_holder_col: number | null;
  employee_code_col: number | null;
  worker_code_col: number | null;
  cccd_col: number | null;
  amount_col: number | null;
  note_col: number | null;
};

type HeaderKind =
  | "stt"
  | "worker_name"
  | "bank_account"
  | "bank"
  | "bank_short"
  | "account_holder"
  | "employee_code"
  | "worker_code"
  | "cccd"
  | "amount"
  | "note";

function classifyHeaderCell(raw: string): HeaderKind | null {
  const trimmed = stripLeadingApostrophe(raw).normalize("NFC").replace(/\s+/g, " ").trim();
  if (!trimmed) return null;
  const norm = normalizePayrollAliasKey(trimmed);
  if (!norm) return null;

  if (norm === "stt" || norm === "no" || norm === "so thu tu" || /^序号/.test(trimmed)) {
    return "stt";
  }
  if (
    /\b(so\s*tk|so\s*tai\s*khoan|tai\s*khoan\s*ngan\s*hang|account\s*no|account\s*number|bank\s*account|stk|so\s*tk\s*nh)\b/.test(
      norm,
    ) ||
    /(账号|银行账号)/.test(trimmed)
  ) {
    return "bank_account";
  }
  if (
    /\b(chu\s*tk|chu\s*tai\s*khoan|ten\s*chu\s*tai\s*khoan|ten\s*tai\s*khoan|account\s*holder|beneficiary\s*name|nguoi\s*thu\s*huong|ten\s*nguoi\s*nhan|tai\s*khoan\s*ten)\b/.test(
      norm,
    )
  ) {
    return "account_holder";
  }
  if (
    /\b(ma\s*nld|ma\s*nguoi\s*lao\s*dong|worker\s*code|bi\s*code)\b/.test(norm)
  ) {
    return "worker_code";
  }
  if (
    /\b(ma\s*nv|ma\s*nhan\s*vien|ma\s*cn|ma\s*cong\s*nhan|emp\s*code|employee\s*code|employee\s*id|id\s*nv)\b/.test(
      norm,
    ) ||
    /(工号|员工编号)/.test(trimmed)
  ) {
    return "employee_code";
  }
  if (
    /\b(cccd|cmnd|so\s*cccd|so\s*cmnd|cmt|national\s*id|id\s*card)\b/.test(norm) ||
    /(身份证|주민)/.test(trimmed)
  ) {
    return "cccd";
  }
  if (
    /\b(ghi\s*chu|note|notes|remark|noi\s*dung|noi\s*dung\s*chuyen\s*tien|noi\s*dung\s*ck|dien\s*giai|transfer\s*content|memo)\b/.test(
      norm,
    )
  ) {
    return "note";
  }
  if (
    /\b(ten\s*viet\s*tat|viet\s*tat|ma\s*ngan\s*hang|ma\s*nh|bank\s*code|short\s*bank|bank\s*short)\b/.test(
      norm,
    )
  ) {
    return "bank_short";
  }
  if (
    /\b(chi\s*nhanh|branch|bank\s*branch)\b/.test(norm)
  ) {
    return null;
  }
  if (
    /\b(ngan\s*hang|ten\s*ngan\s*hang|bank\s*name|bank|nh\s*nhan|ten\s*nh|ben\s*ngan\s*hang)\b/.test(
      norm,
    ) ||
    /(银行|开户行)/.test(trimmed)
  ) {
    return "bank";
  }
  if (
    /\b(so\s*tien|thanh\s*tien|luong\s*thuc\s*linh|thuc\s*linh|amount|net\s*pay|tien\s*luong)\b/.test(
      norm,
    )
  ) {
    return "amount";
  }
  if (
    /\b(ho\s*va\s*ten|ho\s*ten|ten\s*cong\s*nhan|ten\s*nv|ten\s*nhan\s*vien|worker\s*name|full\s*name|employee\s*name|ten\s*nguoi\s*lao\s*dong|ten)\b/.test(
      norm,
    ) ||
    /姓名/.test(trimmed)
  ) {
    return "worker_name";
  }
  return null;
}

type DetectedHeader = {
  headerRow: number;
  score: number;
  columns: BackfillColumnMap;
};

function detectHeaderInSampleRows(
  rows: Map<number, SparseRow>,
): DetectedHeader | null {
  const rowNums = Array.from(rows.keys()).sort((a, b) => a - b);
  let best: DetectedHeader | null = null;

  for (const rNum of rowNums) {
    const row = rows.get(rNum);
    if (!row) continue;

    const cols: BackfillColumnMap = {
      stt_col: null,
      worker_name_col: null,
      bank_account_col: null,
      bank_col: null,
      bank_short_col: null,
      account_holder_col: null,
      employee_code_col: null,
      worker_code_col: null,
      cccd_col: null,
      amount_col: null,
      note_col: null,
    };
    let score = 0;

    const sortedCols = Array.from(row.keys()).sort((a, b) => a - b);
    for (const c of sortedCols) {
      const text = cellToPlainString(row.get(c) ?? EMPTY_CELL);
      const kind = classifyHeaderCell(text);
      if (!kind) continue;

      switch (kind) {
        case "stt":
          if (cols.stt_col === null) {
            cols.stt_col = c;
            score += 3;
          }
          break;
        case "worker_name":
          if (cols.worker_name_col === null) {
            cols.worker_name_col = c;
            score += 20;
          }
          break;
        case "bank_account":
          if (cols.bank_account_col === null) {
            cols.bank_account_col = c;
            score += 25;
          }
          break;
        case "bank":
          if (cols.bank_col === null) {
            cols.bank_col = c;
            score += 12;
          } else if (cols.bank_short_col === null && c === cols.bank_col + 1) {
            cols.bank_short_col = c;
            score += 4;
          }
          break;
        case "bank_short":
          if (cols.bank_short_col === null) {
            cols.bank_short_col = c;
            score += 8;
          }
          break;
        case "account_holder":
          if (cols.account_holder_col === null) {
            cols.account_holder_col = c;
            score += 8;
          }
          break;
        case "employee_code":
          if (cols.employee_code_col === null) {
            cols.employee_code_col = c;
            score += 6;
          }
          break;
        case "worker_code":
          if (cols.worker_code_col === null) {
            cols.worker_code_col = c;
            score += 6;
          }
          break;
        case "cccd":
          if (cols.cccd_col === null) {
            cols.cccd_col = c;
            score += 5;
          }
          break;
        case "amount":
          if (cols.amount_col === null) {
            cols.amount_col = c;
            score += 4;
          }
          break;
        case "note":
          if (cols.note_col === null) {
            cols.note_col = c;
            score += 3;
          }
          break;
      }
    }

    // Fallback: if no `Họ và tên` column exists, allow `Chủ tài khoản` as worker name
    if (cols.worker_name_col === null && cols.account_holder_col !== null) {
      cols.worker_name_col = cols.account_holder_col;
      score += 10;
    }

    const hasNameAndAccount = cols.worker_name_col !== null && cols.bank_account_col !== null;
    if (!hasNameAndAccount) continue;

    // Detect unlabeled or adjacent short bank column (e.g., col 5 full legal Vietnamese name,
    // col 6 short name `Techcombank` in real `Lệnh đi lương ngân hàng` sheets).
    if (cols.bank_col !== null && cols.bank_short_col === null) {
      const candidateCol = cols.bank_col + 1;
      let resolvedHits = 0;
      let seenValues = 0;
      for (const dataR of rowNums) {
        if (dataR <= rNum) continue;
        const val = cellToPlainString(rows.get(dataR)?.get(candidateCol) ?? EMPTY_CELL).trim();
        if (!val) continue;
        seenValues += 1;
        if (normalizeVietnamBankHint(val).bank_id !== null) resolvedHits += 1;
      }
      if (seenValues > 0 && resolvedHits > 0 && resolvedHits / seenValues >= 0.5) {
        cols.bank_short_col = candidateCol;
        score += 4;
      }
    }

    // Also handle `Value` / `Lệnh đi lương` sheets where col 5 is `Ghi chú` and col 6 holds short bank names
    // without an explicit `Ngân hàng` header.
    if (cols.bank_col === null && cols.bank_short_col === null) {
      const probeCols = [cols.bank_account_col! + 1, cols.bank_account_col! + 2, cols.bank_account_col! + 3];
      for (const probeCol of probeCols) {
        if (
          probeCol === cols.worker_name_col ||
          probeCol === cols.account_holder_col ||
          probeCol === cols.amount_col ||
          probeCol === cols.cccd_col
        ) {
          continue;
        }
        let resolvedHits = 0;
        let seenValues = 0;
        for (const dataR of rowNums) {
          if (dataR <= rNum) continue;
          const val = cellToPlainString(rows.get(dataR)?.get(probeCol) ?? EMPTY_CELL).trim();
          if (!val) continue;
          seenValues += 1;
          if (normalizeVietnamBankHint(val).bank_id !== null) resolvedHits += 1;
        }
        if (seenValues >= 1 && resolvedHits / seenValues >= 0.6) {
          cols.bank_col = probeCol;
          score += 6;
          break;
        }
      }
    }

    if (!best || score > best.score) {
      best = { headerRow: rNum, score, columns: cols };
    }
  }

  return best;
}

function scoreSheetCandidate(
  sheetName: string,
  detected: DetectedHeader | null,
  sampleRowCount: number,
): number {
  if (sampleRowCount === 0) return -1000;
  let score = detected ? detected.score : 0;
  if (detected) score += 40;
  if (PREFERRED_SHEET_NAME_RE.test(normalizePayrollAliasKey(sheetName))) score += 25;
  if (SKIP_SHEET_NAME_RE.test(normalizePayrollAliasKey(sheetName))) score -= 80;
  score += Math.min(sampleRowCount, 15);
  return score;
}

// ---------------------------------------------------------------------------
// Main Parser Export
// ---------------------------------------------------------------------------

export async function parseBankStkBackfillWorkbook(
  input: Buffer | Uint8Array | ArrayBuffer,
  fileName: string,
  options: BankStkBackfillOptions = {},
): Promise<BankStkBackfillResult> {
  const bytes =
    input instanceof Uint8Array
      ? input
      : input instanceof ArrayBuffer
        ? new Uint8Array(input)
        : new Uint8Array(input as ArrayBufferLike);

  if (bytes.byteLength === 0) {
    return {
      ok: false,
      file_name: fileName,
      file_ext: "unknown",
      error_code: "FILE_EMPTY",
      error: "File rỗng, vui lòng tải lên file Excel (.xlsx hoặc .xls) hợp lệ.",
    };
  }
  if (bytes.byteLength > BANK_STK_BACKFILL_MAX_FILE_BYTES) {
    return {
      ok: false,
      file_name: fileName,
      file_ext: "unknown",
      error_code: "FILE_TOO_LARGE",
      error: `Dung lượng file vượt giới hạn ${Math.round(BANK_STK_BACKFILL_MAX_FILE_BYTES / (1024 * 1024))} MB.`,
    };
  }

  const fileExt = detectFileFormat(bytes);
  if (fileExt === "unknown") {
    return {
      ok: false,
      file_name: fileName,
      file_ext: "unknown",
      error_code: "UNSUPPORTED_FORMAT",
      error: "Định dạng không được hỗ trợ. Chỉ chấp nhận file Excel .xlsx hoặc .xls.",
    };
  }

  // Pass 1: sample first HEADER_SCAN_MAX_ROWS of every sheet to auto-detect bank sheet & columns.
  type SampledSheet = {
    index: number;
    name: string;
    rows: Map<number, SparseRow>;
  };
  const sampled = new Map<string, SampledSheet>();
  let sheetOrder: string[] = [];

  try {
    const res = await streamWorkbookRows(bytes, fileExt, {
      maxRowsPerSheet: HEADER_SCAN_MAX_ROWS,
      onSheetStart: ({ index, name }) => {
        sampled.set(name, { index, name, rows: new Map() });
      },
      onRow: (sheetName, rowNumber, cells) => {
        const entry = sampled.get(sheetName);
        if (entry) entry.rows.set(rowNumber, cells);
      },
    });
    sheetOrder = res.sheetNames.filter((n) => sampled.has(n));
  } catch {
    return {
      ok: false,
      file_name: fileName,
      file_ext: fileExt,
      error_code: "CORRUPT_WORKBOOK",
      error: "Không thể đọc file Excel. Vui lòng kiểm tra file không bị hỏng hoặc đặt mật khẩu.",
    };
  }

  if (sheetOrder.length === 0) {
    return {
      ok: false,
      file_name: fileName,
      file_ext: fileExt,
      error_code: "NO_WORKSHEETS",
      error: "File Excel không chứa sheet dữ liệu nào.",
    };
  }

  const detectedBySheet = new Map<string, DetectedHeader | null>();
  const summaries: BankStkBackfillSheetSummary[] = [];

  for (const name of sheetOrder) {
    const entry = sampled.get(name)!;
    const detected = detectHeaderInSampleRows(entry.rows);
    detectedBySheet.set(name, detected);
    const score = scoreSheetCandidate(name, detected, entry.rows.size);
    summaries.push({
      index: entry.index,
      name,
      sample_row_count: entry.rows.size,
      detected_header_row: detected?.headerRow ?? null,
      has_name_and_account: Boolean(detected),
      score,
    });
  }

  let selectedSheetName: string | null = null;
  if (options.sheet_name) {
    if (!sampled.has(options.sheet_name)) {
      return {
        ok: false,
        file_name: fileName,
        file_ext: fileExt,
        error_code: "SHEET_NOT_FOUND",
        error: `Không tìm thấy sheet "${options.sheet_name}" trong file.`,
      };
    }
    selectedSheetName = options.sheet_name;
  } else {
    let bestScore = -Infinity;
    for (const s of summaries) {
      if (s.score > bestScore) {
        bestScore = s.score;
        selectedSheetName = s.name;
      }
    }
  }

  const headerInfo = selectedSheetName ? detectedBySheet.get(selectedSheetName) ?? null : null;
  if (!selectedSheetName || !headerInfo) {
    return {
      ok: false,
      file_name: fileName,
      file_ext: fileExt,
      error_code: "HEADER_NOT_FOUND",
      error:
        "Không tìm thấy dòng tiêu đề chứa cả cột 'Họ và tên' và 'Số tài khoản' trong sheet đã chọn.",
    };
  }

  const cols = headerInfo.columns;
  const rows: BankStkBackfillRow[] = [];
  const skippedRows: BankStkBackfillSkippedRow[] = [];
  const warnings: string[] = [];
  let rowLimitWarned = false;
  let reachedFooter = false;

  // Check if adjacent column after bank_col carries short bank aliases even past header sample rows,
  // ensuring we never collide with any other mapped column.
  const mappedCols = new Set(
    [
      cols.stt_col,
      cols.worker_name_col,
      cols.bank_account_col,
      cols.bank_col,
      cols.bank_short_col,
      cols.account_holder_col,
      cols.employee_code_col,
      cols.worker_code_col,
      cols.cccd_col,
      cols.amount_col,
      cols.note_col,
    ].filter((c): c is number => c !== null),
  );
  const adjacentBankProbeCol =
    cols.bank_col !== null &&
    cols.bank_short_col === null &&
    !mappedCols.has(cols.bank_col + 1)
      ? cols.bank_col + 1
      : null;

  try {
    await streamWorkbookRows(bytes, fileExt, {
      targetSheetName: selectedSheetName,
      maxRowsPerSheet: BANK_STK_BACKFILL_MAX_SCAN_ROWS + headerInfo.headerRow + 1,
      onRow: (_sheetName, rowNumber, cells) => {
        if (rowNumber <= headerInfo.headerRow || reachedFooter) return;
        if (rowNumber - headerInfo.headerRow > BANK_STK_BACKFILL_MAX_SCAN_ROWS) {
          if (!rowLimitWarned) {
            rowLimitWarned = true;
            warnings.push(
              `Đã dừng đọc sau ${BANK_STK_BACKFILL_MAX_SCAN_ROWS.toLocaleString("vi-VN")} dòng để đảm bảo an toàn bộ nhớ.`,
            );
          }
          return;
        }

        const rawName = cellToPlainString(cells.get(cols.worker_name_col!) ?? EMPTY_CELL);
        const rawHolder =
          cols.account_holder_col !== null && cols.account_holder_col !== cols.worker_name_col
            ? cellToPlainString(cells.get(cols.account_holder_col) ?? EMPTY_CELL)
            : "";
        const rawStt =
          cols.stt_col !== null ? cellToPlainString(cells.get(cols.stt_col) ?? EMPTY_CELL) : "";
        const rawCccdCol =
          cols.cccd_col !== null ? cellToPlainString(cells.get(cols.cccd_col) ?? EMPTY_CELL) : "";
        const rawEmpCode =
          cols.employee_code_col !== null
            ? cellToPlainString(cells.get(cols.employee_code_col) ?? EMPTY_CELL)
            : "";
        const rawWorkerCode =
          cols.worker_code_col !== null
            ? cellToPlainString(cells.get(cols.worker_code_col) ?? EMPTY_CELL)
            : "";
        const stkCell = cells.get(cols.bank_account_col!) ?? EMPTY_CELL;
        const rawBankPrimary =
          cols.bank_col !== null ? cellToPlainString(cells.get(cols.bank_col) ?? EMPTY_CELL) : "";
        const rawBankShort =
          cols.bank_short_col !== null
            ? cellToPlainString(cells.get(cols.bank_short_col) ?? EMPTY_CELL)
            : "";
        const rawBankAdjacent =
          adjacentBankProbeCol !== null
            ? cellToPlainString(cells.get(adjacentBankProbeCol) ?? EMPTY_CELL)
            : "";

        // Stop on footer summary rows (`Tổng cộng`, `Total`, `合计`).
        if (
          isFooterSummaryLabel(rawName) ||
          isFooterSummaryLabel(rawStt) ||
          isFooterSummaryLabel(rawHolder)
        ) {
          reachedFooter = true;
          return;
        }

        const cleanNameRaw = stripCccdAndHanziFromName(rawName);
        const cleanHolderRaw = rawHolder ? stripCccdAndHanziFromName(rawHolder) : "";
        const stkParsed = normalizeBankAccountCell(stkCell);

        // Skip completely blank spacer rows silently.
        if (
          !cleanNameRaw &&
          !cleanHolderRaw &&
          !stkParsed.stk &&
          stkCell.kind === "empty" &&
          !rawEmpCode.trim() &&
          !rawWorkerCode.trim()
        ) {
          return;
        }

        // Zero-PII CCCD extraction (dedicated column > worker name > account holder > STK cell).
        const cccdDigits =
          extractCccdDigits(rawCccdCol, true) ??
          extractCccdDigits(rawName, false) ??
          extractCccdDigits(rawHolder, false) ??
          stkParsed.embeddedCccd;
        const extractedCccdHash = cccdDigits ? sha256Hex(cccdDigits) : null;
        const cccdMasked = cccdDigits ? `***${cccdDigits.slice(-4)}` : null;

        if (!cleanNameRaw) {
          skippedRows.push({
            row_number: rowNumber,
            reason: "MISSING_WORKER_NAME",
            worker_name_masked: null,
          });
          return;
        }

        if (!stkParsed.stk) {
          skippedRows.push({
            row_number: rowNumber,
            reason: stkParsed.reason ?? "INVALID_STK",
            worker_name_masked: maskWorkerNameForSkipLog(rawName),
          });
          return;
        }

        // Resolve bank name — prefer adjacent short bank column when it matches the catalog
        // (e.g. col 5 = `Ngân hàng TMCP Kỹ thương Việt Nam`, col 6 = `Techcombank`).
        const shortHint = rawBankShort ? normalizeVietnamBankHint(rawBankShort) : null;
        const primaryHint = rawBankPrimary ? normalizeVietnamBankHint(rawBankPrimary) : null;
        const adjacentHint =
          !shortHint && rawBankAdjacent ? normalizeVietnamBankHint(rawBankAdjacent) : null;

        let chosenBankRaw = "";
        let chosenHint: VietnamBankHint = { bank_id: null, display_name: null, raw_clean: "" };

        if (shortHint?.bank_id) {
          chosenBankRaw = shortHint.raw_clean;
          chosenHint = shortHint;
        } else if (adjacentHint?.bank_id) {
          chosenBankRaw = adjacentHint.raw_clean;
          chosenHint = adjacentHint;
        } else if (primaryHint?.bank_id) {
          chosenBankRaw = primaryHint.raw_clean;
          chosenHint = primaryHint;
        } else {
          chosenBankRaw = shortHint?.raw_clean || primaryHint?.raw_clean || "";
          chosenHint = {
            bank_id: null,
            display_name: null,
            raw_clean: chosenBankRaw,
          };
        }

        const primaryName = extractPrimaryWorkerName(cleanNameRaw);
        const safeBankRaw = chosenBankRaw ? safeTextForOutput(chosenBankRaw) : "";

        rows.push({
          row_number: rowNumber,
          worker_name_raw: safeTextForOutput(cleanNameRaw),
          worker_name_norm: normalizePayrollAliasKey(primaryName),
          bank_account_number: stkParsed.stk,
          bank_name_raw: safeBankRaw,
          bank_name_normalized: chosenHint.display_name,
          bank_code_hint: chosenHint.bank_id,
          account_holder_name: cleanHolderRaw ? safeTextForOutput(cleanHolderRaw) : null,
          employee_code_raw: normalizeOptionalCode(rawEmpCode),
          worker_code_raw: normalizeOptionalCode(rawWorkerCode),
          extracted_cccd_hash: extractedCccdHash,
          cccd_masked: cccdMasked,
        });
      },
    });
  } catch {
    return {
      ok: false,
      file_name: fileName,
      file_ext: fileExt,
      error_code: "CORRUPT_WORKBOOK",
      error: "Không thể đọc dữ liệu sheet trong file Excel.",
    };
  }

  return {
    ok: true,
    file_name: fileName,
    file_ext: fileExt,
    selected_sheet_name: selectedSheetName,
    sheets: summaries,
    rows,
    skipped_rows: skippedRows,
    warnings,
  };
}
