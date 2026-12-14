/**
 * Phase 5.2 - Client boundary & Excel/TSV roundtrip adapter for server-preflight
 * worker batch import (`POST /api/direct-entry/worker-profiles/batch-preview` &
 * `POST /api/direct-entry/worker-profiles/batch-commit`).
 *
 * - Never sends client authority fields (`app_user_id`, `auth_subject`, `capabilities`, etc.).
 * - Preserves 12-digit CCCD leading zeros strictly as text (never coerces numeric cells silently).
 * - Parses legacy templates, new Phase 5.2 templates, and exported worker directory `.xlsx` sheets
 *   (recognizing separate `Mã NLĐ` [`worker_code`] and `Mã nhân viên` / `Mã đợt` [`employee_code`]).
 * - Never logs raw CCCD or PII; uses deterministic SHA-256 intent digests for idempotent retries.
 */
import { isRealCalendarDate } from "../analytics/identity/identity-shared.mjs";
import { isCanonicalLaborTypeKey } from "../contracts/direct-entry-v1.ts";
import {
  foldPasteToken,
  isFormulaLikeCell,
  normalizePasteDate,
  normalizePasteHeader,
  splitPasteCells,
  splitPasteLines,
} from "./paste-primitives.ts";
import {
  normalizeWorkerCccd12,
  type WorkerGender,
} from "./worker-identity-contract.ts";
import {
  WORKER_IDENTITY_BATCH_COMMIT_MAX_BODY_BYTES,
  WORKER_IDENTITY_BATCH_MAX_ROWS,
  WORKER_IDENTITY_BATCH_PREVIEW_MAX_BODY_BYTES,
  projectWorkerIdentityBatchCommitResult,
  projectWorkerIdentityBatchPreviewResult,
  type WorkerIdentityBatchCommitItemResult,
  type WorkerIdentityBatchCommitRowInput,
  type WorkerIdentityBatchCommitResult,
  type WorkerIdentityBatchPreviewRowInput,
  type WorkerIdentityBatchPreviewRowResult,
  type WorkerIdentityBatchPreviewResult,
  type WorkerIdentityBatchPreviewStatus,
  type WorkerIdentityBatchSubmissionState,
} from "./worker-identity-batch-contract.ts";
import { WORKER_PROFILE_XLSX_CONTRACT } from "./worker-profile-xlsx.ts";
import type { DraftCatalog } from "./write-repository.ts";

export {
  WORKER_IDENTITY_BATCH_COMMIT_MAX_BODY_BYTES,
  WORKER_IDENTITY_BATCH_MAX_ROWS,
  WORKER_IDENTITY_BATCH_PREVIEW_MAX_BODY_BYTES,
};

export type {
  WorkerIdentityBatchCommitItemResult,
  WorkerIdentityBatchCommitResult,
  WorkerIdentityBatchCommitRowInput,
  WorkerIdentityBatchPreviewResult,
  WorkerIdentityBatchPreviewRowInput,
  WorkerIdentityBatchPreviewRowResult,
  WorkerIdentityBatchPreviewStatus,
  WorkerIdentityBatchSubmissionState,
};

/** Public commit response alias locked with `<WorkerProfileExcelImportDialog onSaved>`. */
export type WorkerBatchCommitResponse = WorkerIdentityBatchCommitResult;

export const WORKER_BATCH_PREVIEW_ENDPOINT = "/api/direct-entry/worker-profiles/batch-preview";
export const WORKER_BATCH_COMMIT_ENDPOINT = "/api/direct-entry/worker-profiles/batch-commit";
export const WORKER_BATCH_TEMPLATE_CONTRACT = "worker-profile-batch-xlsx/2";
export const WORKER_BATCH_TEMPLATE_FILENAME = "mau-nhap-danh-sach-nld.xlsx";
export const WORKER_BATCH_XLSX_MAX_BYTES = 4 * 1024 * 1024;
export const WORKER_BATCH_MAX_ROWS = WORKER_IDENTITY_BATCH_MAX_ROWS;
export const WORKER_BATCH_MAX_SCAN_COLUMNS = 64;
const WORKER_BATCH_MAX_SCANNED_ROWS = 2_000;

const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;
const LEGACY_EMPLOYEE_CODE_PATTERN = /^hrp-[0-9]{4}-[0-9]{6}$/i;
const WORKER_CODE_PATTERN = /^NLD-[0-9]{7,}$/i;

export type WorkerBatchColumnKey =
  | "worker_code"
  | "employee_code"
  | "project_id"
  | "provider_type"
  | "recruiter_id"
  | "collaborator_id"
  | "labor_type"
  | "first_work_date"
  | "display_name"
  | "gender"
  | "date_of_birth"
  | "national_id"
  | "national_id_issued_at"
  | "national_id_issued_place"
  | "address"
  | "phone"
  | "account_number"
  | "bank_name"
  | "account_holder_name"
  | "employment_status"
  | "leave_date"
  | "leave_reason_text"
  | "general_note"
  | "ignored";

type TemplateColumnDef = {
  key: Exclude<WorkerBatchColumnKey, "ignored">;
  header: string;
  text?: boolean;
};

export const WORKER_BATCH_TEMPLATE_COLUMNS: readonly TemplateColumnDef[] = Object.freeze([
  { key: "worker_code", header: "Mã NLĐ", text: true },
  { key: "employee_code", header: "Mã đợt", text: true },
  { key: "project_id", header: "Dự án" },
  { key: "provider_type", header: "HRP/Vendor" },
  { key: "recruiter_id", header: "Người tuyển / Vendor" },
  { key: "collaborator_id", header: "CTV", text: true },
  { key: "labor_type", header: "Loại hình LĐ" },
  { key: "first_work_date", header: "Ngày bắt đầu làm việc", text: true },
  { key: "display_name", header: "Họ và tên" },
  { key: "gender", header: "Giới tính" },
  { key: "date_of_birth", header: "Ngày sinh", text: true },
  { key: "national_id", header: "CMT/CCCD", text: true },
  { key: "national_id_issued_at", header: "Ngày cấp CCCD", text: true },
  { key: "address", header: "Địa chỉ" },
  { key: "phone", header: "Số điện thoại", text: true },
  { key: "account_number", header: "STK", text: true },
  { key: "bank_name", header: "Tên ngân hàng" },
  { key: "account_holder_name", header: "Tên chủ tài khoản" },
  { key: "employment_status", header: "Trạng thái làm việc" },
  { key: "leave_date", header: "Ngày nghỉ", text: true },
  { key: "leave_reason_text", header: "Lý do nghỉ" },
  { key: "general_note", header: "Ghi chú" },
]);

export const WORKER_BATCH_TEMPLATE_HEADERS: readonly string[] = Object.freeze(
  WORKER_BATCH_TEMPLATE_COLUMNS.map((column) => column.header),
);

const HEADER_ALIASES: Readonly<Record<WorkerBatchColumnKey, readonly string[]>> = Object.freeze({
  worker_code: ["Mã NLĐ", "Mã người lao động", "Mã hồ sơ", "worker_code"],
  employee_code: ["Mã đợt", "Mã đợt cũ", "Mã nhân viên", "Mã số ứng viên", "employee_code"],
  project_id: [
    "Dự án",
    "Tên Công ty/Dự án làm việc",
    "Dự án làm việc",
    "Công ty/Dự án",
    "project_id",
  ],
  provider_type: [
    "HRP/Vendor",
    "Nhà cung cấp",
    "Người tuyển dụng (HRP/Vendor)",
    "Nguồn",
    "provider_type",
  ],
  recruiter_id: [
    "Người tuyển / Vendor",
    "Người tuyển",
    "Người tuyển dụng",
    "Tên NV Tuyển dụng",
    "Tên nhân viên tuyển dụng",
    "recruiter_id",
  ],
  collaborator_id: ["CTV", "Cộng tác viên", "Cộng tác viên (CTV)", "collaborator_id"],
  labor_type: [
    "Loại hình LĐ",
    "Loại hình lao động",
    "Loại hình",
    "Chính thức",
    "labor_type",
  ],
  first_work_date: [
    "Ngày bắt đầu làm việc",
    "Ngày bắt đầu",
    "Ngày vào",
    "first_work_date",
  ],
  display_name: ["Họ và tên", "Họ tên NLĐ", "Họ tên", "Tên NLĐ", "display_name"],
  gender: ["Giới tính", "gender"],
  date_of_birth: ["Ngày sinh", "DOB", "date_of_birth"],
  national_id: ["CMT/CCCD", "CCCD", "CMT", "Số CCCD", "national_id"],
  national_id_issued_at: ["Ngày cấp CCCD", "Ngày cấp", "national_id_issued_at"],
  national_id_issued_place: ["Nơi cấp", "Nơi cấp CCCD", "national_id_issued_place"],
  address: ["Địa chỉ", "Địa chỉ hiện tại", "address"],
  phone: ["Số điện thoại", "SĐT", "Điện thoại", "phone"],
  account_number: ["STK", "Số tài khoản", "account_number"],
  bank_name: ["Tên ngân hàng", "Ngân hàng", "bank_name"],
  account_holder_name: ["Tên chủ tài khoản", "Chủ tài khoản", "account_holder_name"],
  employment_status: [
    "Trạng thái làm việc",
    "Tình trạng làm việc hiện tại",
    "Tình trạng làm việc",
    "employment_status",
  ],
  leave_date: ["Ngày nghỉ", "Ngày nghỉ thực tế", "leave_date"],
  leave_reason_text: [
    "Lý do nghỉ",
    "Ghi chú về nghỉ việc",
    "Ghi chú nghỉ việc",
    "leave_reason_text",
  ],
  general_note: ["Ghi chú", "Ghi chú chung", "general_note"],
  ignored: [
    "STT",
    "Tháng",
    "Tuổi",
    "Chi nhánh/Team",
    "Chi nhánh",
    "Team",
    "Tài khoản đăng nhập",
    "Ghi chú thanh toán",
    "Nguồn Ads",
    "Kênh Ads",
  ],
});

const HEADER_LOOKUP = new Map<string, WorkerBatchColumnKey>();
for (const [key, aliases] of Object.entries(HEADER_ALIASES) as Array<
  [WorkerBatchColumnKey, readonly string[]]
>) {
  for (const alias of aliases) {
    HEADER_LOOKUP.set(normalizePasteHeader(alias), key);
  }
}

const LABOR_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  temporary: "TEMPORARY",
  thoivu: "TEMPORARY",
  permanent: "PERMANENT",
  chinhthuc: "PERMANENT",
  toanthoigian: "PERMANENT",
});

const GENDER_ALIASES: Readonly<Record<string, WorkerGender>> = Object.freeze({
  male: "MALE",
  m: "MALE",
  nam: "MALE",
  female: "FEMALE",
  f: "FEMALE",
  nu: "FEMALE",
  other: "OTHER",
  khac: "OTHER",
});

const STATUS_ALIASES: Readonly<Record<string, "ON" | "UNCONFIRMED" | "OFF">> = Object.freeze({
  on: "ON",
  danglam: "ON",
  danglamviec: "ON",
  pending: "UNCONFIRMED",
  unconfirmed: "UNCONFIRMED",
  chuaxacnhan: "UNCONFIRMED",
  dangchoviec: "UNCONFIRMED",
  off: "OFF",
  danghi: "OFF",
  nghiviec: "OFF",
  danghiviec: "OFF",
});

const PROVIDER_ALIASES: Readonly<Record<string, "hrp" | "vendor" | "ctv">> = Object.freeze({
  hrp: "hrp",
  vendor: "vendor",
  ctv: "ctv",
  congtacvien: "ctv",
});

const SUPPORTED_META_CONTRACTS = new Set<string>([
  WORKER_PROFILE_XLSX_CONTRACT,
  WORKER_BATCH_TEMPLATE_CONTRACT,
]);

export type WorkerBatchDraftRow = {
  rowIndex: number;
  sourceRow: number;
  sourceWorkerCode: string;
  sourceEmployeeCode: string;
  nationalId: string;
  nationalIdNumericCell: boolean;
  displayName: string;
  projectLabel: string;
  firstWorkDateRaw: string;
  firstWorkDate: string;
  recruiterLabel: string;
  laborTypeRaw: string;
  providerTypeRaw: string;
  collaboratorLabel: string;
  genderRaw: string;
  dateOfBirthRaw: string;
  nationalIdIssuedAtRaw: string;
  nationalIdIssuedPlace: string;
  phone: string;
  address: string;
  employmentStatusRaw: string;
  leaveDateRaw: string;
  leaveReasonText: string;
  accountNumber: string;
  bankName: string;
  accountHolderName: string;
  generalNote: string;
};

export type WorkerBatchParseErrorCode =
  | "PARSE_EMPTY"
  | "PARSE_NO_DATA_ROWS"
  | "PARSE_HEADER_UNRECOGNIZED"
  | "PARSE_ROW_LIMIT_EXCEEDED"
  | "XLSX_INVALID"
  | "XLSX_TOO_LARGE"
  | "XLSX_CELL_UNSUPPORTED";

export type WorkerBatchParseResult =
  | {
      ok: true;
      rows: WorkerBatchDraftRow[];
      unknownHeaders: string[];
      sourceKind: "paste" | "xlsx";
    }
  | {
      ok: false;
      code: WorkerBatchParseErrorCode;
      message: string;
    };

export type WorkerBatchRowIssue = {
  field: string;
  code: string;
  message: string;
};

export type WorkerBatchBadgeKind =
  | "use_existing"
  | "create_new"
  | "reconciliation"
  | "duplicate"
  | "invalid"
  | "pending";

export type WorkerBatchRowBadge = {
  kind: WorkerBatchBadgeKind;
  label: string;
  pendingConfirmation: boolean;
  workerCode: string | null;
  existingEmployeeCode: string | null;
  conflictingProjectName: string | null;
};

export type WorkerBatchEvaluatedRow = {
  draft: WorkerBatchDraftRow;
  resolved: {
    nationalIdNormalized: string | null;
    projectId: string | null;
    projectDisplay: string;
    recruiterId: string | null;
    recruiterDisplay: string;
    providerType: "hrp" | "vendor" | "ctv" | null;
    collaboratorId: string | null;
    laborType: string | null;
    laborTypeDisplay: string;
    gender: WorkerGender | null;
    dateOfBirth: string | null;
    nationalIdIssuedAt: string | null;
    employmentStatus: "ON" | "UNCONFIRMED" | "OFF";
    leaveDate: string | null;
  };
  localErrors: WorkerBatchRowIssue[];
  previewRowInput: WorkerIdentityBatchPreviewRowInput | null;
  serverPreview: WorkerIdentityBatchPreviewRowResult | null;
  serverCommitError: string | null;
  commitRowInput: WorkerIdentityBatchCommitRowInput | null;
  canCommit: boolean;
  badge: WorkerBatchRowBadge;
};

export type WorkerBatchFetch = (url: string, init: RequestInit) => Promise<Response>;

export type WorkerBatchPreviewCallResult =
  | { ok: true; data: WorkerIdentityBatchPreviewResult }
  | {
      ok: false;
      kind: "unauthenticated" | "denied" | "invalid" | "retry" | "aborted";
      code: string;
      rowIndex?: number;
    };

export type WorkerBatchCommitCallResult =
  | { ok: true; data: WorkerBatchCommitResponse }
  | {
      ok: false;
      kind: "unauthenticated" | "denied" | "conflict" | "rejected" | "retry";
      code: string;
      rowIndex?: number;
    };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normMatch(value: string): string {
  return value.normalize("NFC").trim().toLowerCase();
}

function parseErrorMessage(code: WorkerBatchParseErrorCode): string {
  switch (code) {
    case "PARSE_EMPTY":
      return "Chưa có dữ liệu. Hãy tải tệp .xlsx hoặc dán bảng có dòng tiêu đề từ Excel/Google Sheets.";
    case "PARSE_NO_DATA_ROWS":
      return "Chỉ có dòng tiêu đề, chưa có dòng dữ liệu người lao động nào.";
    case "PARSE_HEADER_UNRECOGNIZED":
      return "Không nhận diện được dòng tiêu đề cột hợp lệ. Hãy dùng tệp mẫu mới hoặc tệp xuất danh sách NLĐ.";
    case "PARSE_ROW_LIMIT_EXCEEDED":
      return `Mỗi lần nhập tối đa ${WORKER_BATCH_MAX_ROWS} dòng dữ liệu.`;
    case "XLSX_TOO_LARGE":
      return "Tệp .xlsx vượt quá giới hạn 4 MiB.";
    case "XLSX_CELL_UNSUPPORTED":
      return "Tệp .xlsx chứa ô công thức, siêu liên kết hoặc lỗi không được phép nhập.";
    case "XLSX_INVALID":
    default:
      return "Không đọc được tệp .xlsx. Vui lòng chọn tệp .xlsx hợp lệ.";
  }
}

type ResolvedHeaderMap = {
  byIndex: Array<WorkerBatchColumnKey | null>;
  unknownHeaders: string[];
  hasRecognizedColumn: boolean;
  hasSeparateEmployeeCode: boolean;
};

function resolveHeaders(rawHeaders: readonly string[]): ResolvedHeaderMap {
  const byIndex: Array<WorkerBatchColumnKey | null> = [];
  const unknownHeaders: string[] = [];
  const seen = new Set<WorkerBatchColumnKey>();
  let recognizedCount = 0;

  for (const raw of rawHeaders) {
    const trimmed = raw.trim();
    if (trimmed === "") {
      byIndex.push(null);
      continue;
    }
    const mapped = HEADER_LOOKUP.get(normalizePasteHeader(trimmed));
    if (mapped === undefined) {
      unknownHeaders.push(trimmed);
      byIndex.push(null);
      continue;
    }
    if (mapped === "ignored") {
      byIndex.push("ignored");
      continue;
    }
    // Keep first occurrence if duplicate header appears in pasted text.
    if (seen.has(mapped)) {
      byIndex.push(null);
      continue;
    }
    seen.add(mapped);
    recognizedCount += 1;
    byIndex.push(mapped);
  }

  return {
    byIndex,
    unknownHeaders,
    hasRecognizedColumn:
      recognizedCount > 0 &&
      (seen.has("national_id") || seen.has("display_name") || seen.has("project_id")),
    hasSeparateEmployeeCode: seen.has("employee_code"),
  };
}

function buildDraftRow(
  rowIndex: number,
  sourceRow: number,
  cells: readonly string[],
  headers: ResolvedHeaderMap,
  numericNationalId: boolean,
): WorkerBatchDraftRow {
  const values: Partial<Record<Exclude<WorkerBatchColumnKey, "ignored">, string>> = {};
  for (let i = 0; i < headers.byIndex.length; i += 1) {
    const key = headers.byIndex[i];
    if (!key || key === "ignored") continue;
    values[key] = (cells[i] ?? "").trim();
  }

  let sourceWorkerCode = values.worker_code ?? "";
  let sourceEmployeeCode = values.employee_code ?? "";
  // Legacy exports put hrp-YYYY-NNNNNN under "Mã NLĐ" without a separate employee_code column.
  if (
    !headers.hasSeparateEmployeeCode &&
    sourceEmployeeCode === "" &&
    LEGACY_EMPLOYEE_CODE_PATTERN.test(sourceWorkerCode)
  ) {
    sourceEmployeeCode = sourceWorkerCode;
    sourceWorkerCode = "";
  } else if (
    sourceWorkerCode === "" &&
    WORKER_CODE_PATTERN.test(sourceEmployeeCode)
  ) {
    sourceWorkerCode = sourceEmployeeCode;
    sourceEmployeeCode = "";
  }

  const firstWorkDateRaw = values.first_work_date ?? "";
  const firstWorkDate = firstWorkDateRaw ? normalizePasteDate(firstWorkDateRaw) ?? "" : "";

  return {
    rowIndex,
    sourceRow,
    sourceWorkerCode,
    sourceEmployeeCode,
    nationalId: values.national_id ?? "",
    nationalIdNumericCell: numericNationalId,
    displayName: values.display_name ?? "",
    projectLabel: values.project_id ?? "",
    firstWorkDateRaw,
    firstWorkDate,
    recruiterLabel: values.recruiter_id ?? "",
    laborTypeRaw: values.labor_type ?? "",
    providerTypeRaw: values.provider_type ?? "",
    collaboratorLabel: values.collaborator_id ?? "",
    genderRaw: values.gender ?? "",
    dateOfBirthRaw: values.date_of_birth ?? "",
    nationalIdIssuedAtRaw: values.national_id_issued_at ?? "",
    nationalIdIssuedPlace: values.national_id_issued_place ?? "",
    phone: values.phone ?? "",
    address: values.address ?? "",
    employmentStatusRaw: values.employment_status ?? "",
    leaveDateRaw: values.leave_date ?? "",
    leaveReasonText: values.leave_reason_text ?? "",
    accountNumber: values.account_number ?? "",
    bankName: values.bank_name ?? "",
    accountHolderName: values.account_holder_name ?? "",
    generalNote: values.general_note ?? "",
  };
}

/**
 * Parses tab-separated clipboard text pasted from Excel / Google Sheets.
 * Supports legacy templates, Phase 5.2 templates, and exported worker lists.
 */
export function parseWorkerBatchPasteText(text: string): WorkerBatchParseResult {
  const lines = splitPasteLines(text);
  const headerLine = lines.findIndex((line) => line.trim() !== "");
  if (headerLine < 0) {
    return { ok: false, code: "PARSE_EMPTY", message: parseErrorMessage("PARSE_EMPTY") };
  }

  const headerCells = splitPasteCells(lines[headerLine] ?? "");
  const headers = resolveHeaders(headerCells);
  if (!headers.hasRecognizedColumn) {
    return {
      ok: false,
      code: "PARSE_HEADER_UNRECOGNIZED",
      message: parseErrorMessage("PARSE_HEADER_UNRECOGNIZED"),
    };
  }

  const rows: WorkerBatchDraftRow[] = [];
  for (let lineIndex = headerLine + 1; lineIndex < lines.length; lineIndex += 1) {
    const line = lines[lineIndex] ?? "";
    if (line.trim() === "") continue;
    if (rows.length >= WORKER_BATCH_MAX_ROWS) {
      return {
        ok: false,
        code: "PARSE_ROW_LIMIT_EXCEEDED",
        message: parseErrorMessage("PARSE_ROW_LIMIT_EXCEEDED"),
      };
    }
    const cells = splitPasteCells(line);
    if (cells.every((cell) => cell === "")) continue;
    rows.push(buildDraftRow(rows.length, lineIndex + 1, cells, headers, false));
  }

  if (rows.length === 0) {
    return {
      ok: false,
      code: "PARSE_NO_DATA_ROWS",
      message: parseErrorMessage("PARSE_NO_DATA_ROWS"),
    };
  }

  return {
    ok: true,
    rows,
    unknownHeaders: headers.unknownHeaders,
    sourceKind: "paste",
  };
}

function readExcelCellText(
  value: unknown,
): { ok: true; text: string; isNumber: boolean } | { ok: false } {
  if (value === null || value === undefined) return { ok: true, text: "", isNumber: false };
  if (typeof value === "string") return { ok: true, text: value.trim(), isNumber: false };
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return { ok: false };
    return { ok: true, text: String(value), isNumber: true };
  }
  if (value instanceof Date) {
    const iso = `${value.getUTCFullYear()}-${String(value.getUTCMonth() + 1).padStart(2, "0")}-${String(
      value.getUTCDate(),
    ).padStart(2, "0")}`;
    return { ok: true, text: iso, isNumber: false };
  }
  if (isRecord(value) && Array.isArray(value.richText)) {
    const joined = value.richText
      .map((part) => (isRecord(part) && typeof part.text === "string" ? part.text : ""))
      .join("");
    return { ok: true, text: joined.trim(), isNumber: false };
  }
  return { ok: false };
}

/**
 * Parses an `.xlsx` buffer (legacy template, Phase 5.2 template, or exported worker directory).
 * Preserves leading-zero CCCD text and flags numeric Excel CCCD cells per row instead of silently truncating.
 */
export async function parseWorkerBatchXlsxBuffer(
  bytes: ArrayBuffer | Uint8Array,
  fileName?: string,
): Promise<WorkerBatchParseResult> {
  if (fileName !== undefined && !fileName.toLowerCase().endsWith(".xlsx")) {
    return { ok: false, code: "XLSX_INVALID", message: parseErrorMessage("XLSX_INVALID") };
  }
  const byteLength = bytes instanceof Uint8Array ? bytes.byteLength : bytes.byteLength;
  if (byteLength > WORKER_BATCH_XLSX_MAX_BYTES) {
    return { ok: false, code: "XLSX_TOO_LARGE", message: parseErrorMessage("XLSX_TOO_LARGE") };
  }
  try {
    const excel = (await import("exceljs")).default;
    const workbook = new excel.Workbook();
    const buffer =
      bytes instanceof Uint8Array
        ? bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
        : bytes;
    await workbook.xlsx.load(buffer as ArrayBuffer);

    const metadata = workbook.getWorksheet("_meta");
    if (metadata && metadata.getCell("A1").value === "contract_version") {
      const version = metadata.getCell("B1").value;
      if (typeof version !== "string" || !SUPPORTED_META_CONTRACTS.has(version)) {
        return { ok: false, code: "XLSX_INVALID", message: parseErrorMessage("XLSX_INVALID") };
      }
    }

    const sheet =
      workbook.getWorksheet("Direct Entry") ??
      workbook.getWorksheet("Người lao động") ??
      workbook.worksheets.find((ws) => ws.name !== "_meta" && ws.name !== "Hướng dẫn") ??
      workbook.worksheets[0];

    if (!sheet || sheet.rowCount < 1) {
      return { ok: false, code: "XLSX_INVALID", message: parseErrorMessage("XLSX_INVALID") };
    }

    const headerRow = sheet.getRow(1);
    const rawHeaders: string[] = [];
    const maxHeaderCols = Math.min(headerRow.cellCount, WORKER_BATCH_MAX_SCAN_COLUMNS);
    for (let col = 1; col <= maxHeaderCols; col += 1) {
      const cell = headerRow.getCell(col);
      if (
        cell.type === excel.ValueType.Formula ||
        cell.type === excel.ValueType.Hyperlink ||
        cell.type === excel.ValueType.Error
      ) {
        return {
          ok: false,
          code: "XLSX_CELL_UNSUPPORTED",
          message: parseErrorMessage("XLSX_CELL_UNSUPPORTED"),
        };
      }
      const parsed = readExcelCellText(cell.value);
      if (!parsed.ok) {
        return {
          ok: false,
          code: "XLSX_CELL_UNSUPPORTED",
          message: parseErrorMessage("XLSX_CELL_UNSUPPORTED"),
        };
      }
      rawHeaders.push(parsed.text);
    }

    const headers = resolveHeaders(rawHeaders);
    if (!headers.hasRecognizedColumn) {
      return {
        ok: false,
        code: "PARSE_HEADER_UNRECOGNIZED",
        message: parseErrorMessage("PARSE_HEADER_UNRECOGNIZED"),
      };
    }

    const rows: WorkerBatchDraftRow[] = [];
    const maxDataCols = Math.min(headers.byIndex.length, WORKER_BATCH_MAX_SCAN_COLUMNS);
    const earlyAbortToken = Symbol("worker-batch-early-abort");
    let abortResult: WorkerBatchParseResult | null = null;
    let scannedDataRows = 0;

    try {
      sheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
        if (rowNumber < 2) return;
        scannedDataRows += 1;
        if (scannedDataRows > WORKER_BATCH_MAX_SCANNED_ROWS) {
          abortResult = {
            ok: false,
            code: "PARSE_ROW_LIMIT_EXCEEDED",
            message: parseErrorMessage("PARSE_ROW_LIMIT_EXCEEDED"),
          };
          throw earlyAbortToken;
        }

        const cells: string[] = [];
        let hasValue = false;
        let numericNationalId = false;

        for (let col = 1; col <= maxDataCols; col += 1) {
          const cell = row.getCell(col);
          if (
            cell.type === excel.ValueType.Formula ||
            cell.type === excel.ValueType.Hyperlink ||
            cell.type === excel.ValueType.Error
          ) {
            abortResult = {
              ok: false,
              code: "XLSX_CELL_UNSUPPORTED",
              message: parseErrorMessage("XLSX_CELL_UNSUPPORTED"),
            };
            throw earlyAbortToken;
          }
          const parsed = readExcelCellText(cell.value);
          if (!parsed.ok) {
            abortResult = {
              ok: false,
              code: "XLSX_CELL_UNSUPPORTED",
              message: parseErrorMessage("XLSX_CELL_UNSUPPORTED"),
            };
            throw earlyAbortToken;
          }
          if (headers.byIndex[col - 1] === "national_id" && parsed.isNumber) {
            numericNationalId = true;
          }
          if (parsed.text !== "") hasValue = true;
          cells.push(parsed.text);
        }

        if (!hasValue) return;
        if (rows.length >= WORKER_BATCH_MAX_ROWS) {
          abortResult = {
            ok: false,
            code: "PARSE_ROW_LIMIT_EXCEEDED",
            message: parseErrorMessage("PARSE_ROW_LIMIT_EXCEEDED"),
          };
          throw earlyAbortToken;
        }
        rows.push(buildDraftRow(rows.length, rowNumber, cells, headers, numericNationalId));
      });
    } catch (error) {
      if (error !== earlyAbortToken) {
        throw error;
      }
    }

    if (abortResult) {
      return abortResult;
    }

    if (rows.length === 0) {
      return {
        ok: false,
        code: "PARSE_NO_DATA_ROWS",
        message: parseErrorMessage("PARSE_NO_DATA_ROWS"),
      };
    }

    return {
      ok: true,
      rows,
      unknownHeaders: headers.unknownHeaders,
      sourceKind: "xlsx",
    };
  } catch {
    return { ok: false, code: "XLSX_INVALID", message: parseErrorMessage("XLSX_INVALID") };
  }
}

export async function parseWorkerBatchXlsxFile(file: File): Promise<WorkerBatchParseResult> {
  if (!file.name.toLowerCase().endsWith(".xlsx")) {
    return { ok: false, code: "XLSX_INVALID", message: parseErrorMessage("XLSX_INVALID") };
  }
  if (file.size > WORKER_BATCH_XLSX_MAX_BYTES) {
    return { ok: false, code: "XLSX_TOO_LARGE", message: parseErrorMessage("XLSX_TOO_LARGE") };
  }
  return parseWorkerBatchXlsxBuffer(await file.arrayBuffer(), file.name);
}

/**
 * Generates an `.xlsx` import template with strict Text (`@`) CCCD formatting
 * and separate `Mã NLĐ` / `Mã đợt` columns (compatible with legacy templates too).
 */
export async function createWorkerBatchImportTemplate(): Promise<Uint8Array> {
  const excel = (await import("exceljs")).default;
  const workbook = new excel.Workbook();
  workbook.creator = "Direct Entry";
  const sheet = workbook.addWorksheet("Direct Entry");

  sheet.addRow(WORKER_BATCH_TEMPLATE_COLUMNS.map((column) => column.header));
  sheet.views = [{ state: "frozen", ySplit: 1 }];

  WORKER_BATCH_TEMPLATE_COLUMNS.forEach((column, index) => {
    const colNumber = index + 1;
    const sheetColumn = sheet.getColumn(colNumber);
    sheetColumn.width = 22;
    if (column.text) {
      sheetColumn.numFmt = "@";
    }
    sheet.getRow(1).getCell(colNumber).font = { bold: true };
  });

  const providerCol = WORKER_BATCH_TEMPLATE_COLUMNS.findIndex((c) => c.key === "provider_type") + 1;
  const genderCol = WORKER_BATCH_TEMPLATE_COLUMNS.findIndex((c) => c.key === "gender") + 1;
  const statusCol = WORKER_BATCH_TEMPLATE_COLUMNS.findIndex((c) => c.key === "employment_status") + 1;

  if (providerCol > 0) {
    sheet.getCell(2, providerCol).dataValidation = {
      type: "list",
      allowBlank: true,
      formulae: ['"HRP,Vendor,CTV"'],
    };
  }
  if (genderCol > 0) {
    sheet.getCell(2, genderCol).dataValidation = {
      type: "list",
      allowBlank: true,
      formulae: ['"Nam,Nữ,Khác"'],
    };
  }
  if (statusCol > 0) {
    sheet.getCell(2, statusCol).dataValidation = {
      type: "list",
      allowBlank: true,
      formulae: ['"Đang làm,Đang chờ việc,Đã nghỉ"'],
    };
  }

  const guide = workbook.addWorksheet("Hướng dẫn");
  guide.addRow(["Cột", "Quy tắc nhập liệu"]);
  guide.addRow(["CMT/CCCD", "Bắt buộc 12 chữ số dạng Văn bản (Text, định dạng @) để giữ số 0 đầu (VD: 001234567890)."]);
  guide.addRow(["Mã NLĐ / Mã đợt", "Tùy chọn tham chiếu (khi tái nhập từ file xuất); hệ thống luôn đối chiếu hồ sơ NLĐ theo số CCCD."]);
  guide.addRow(["Dự án", "Bắt buộc; khớp mã hoặc tên dự án đang hoạt động."]);
  guide.addRow(["Người tuyển / Vendor", "Bắt buộc; khớp mã, tên hiển thị hoặc nhãn danh mục người tuyển."]);
  guide.addRow(["CTV", "Bắt buộc khi cột HRP/Vendor là CTV (người tuyển phải thuộc HRP)."]);
  guide.addRow(["Loại hình LĐ", "Bắt buộc; ví dụ Thời vụ (TEMPORARY) hoặc Chính thức (PERMANENT)."]);
  guide.addRow(["Ngày bắt đầu làm việc / Ngày sinh / Ngày cấp CCCD", "Định dạng YYYY-MM-DD hoặc DD/MM/YYYY."]);
  guide.addRow(["Trạng thái làm việc", "Mặc định Đang làm (ON); nếu Đã nghỉ (OFF) cần nhập Ngày nghỉ và Lý do nghỉ."]);

  const metadata = workbook.addWorksheet("_meta");
  metadata.state = "veryHidden";
  metadata.addRow(["contract_version", WORKER_BATCH_TEMPLATE_CONTRACT]);

  const buffer = await workbook.xlsx.writeBuffer({ useSharedStrings: true });
  return new Uint8Array(buffer);
}

/* ----------------------------------------------------- catalog & evaluation */

function matchProject(
  input: string,
  catalog: DraftCatalog,
): { ok: true; id: string; label: string } | { ok: false; reason: "EMPTY" | "MISSING" | "AMBIGUOUS" } {
  const needle = normMatch(input);
  if (needle === "") return { ok: false, reason: "EMPTY" };
  const byId = catalog.projects.filter((p) => normMatch(p.project_id) === needle);
  if (byId.length === 1) return { ok: true, id: byId[0]!.project_id, label: byId[0]!.display_name };
  const byName = catalog.projects.filter((p) => normMatch(p.display_name) === needle);
  if (byName.length === 1) return { ok: true, id: byName[0]!.project_id, label: byName[0]!.display_name };
  return { ok: false, reason: byName.length > 1 ? "AMBIGUOUS" : "MISSING" };
}

function matchRecruiter(
  input: string,
  catalog: DraftCatalog,
):
  | { ok: true; id: string; label: string; providerType: "hrp" | "vendor" }
  | { ok: false; reason: "EMPTY" | "MISSING" | "AMBIGUOUS" } {
  const needle = normMatch(input);
  if (needle === "") return { ok: false, reason: "EMPTY" };

  const byId = catalog.recruiters.filter((r) => normMatch(r.recruiter_id) === needle);
  if (byId.length === 1) {
    return {
      ok: true,
      id: byId[0]!.recruiter_id,
      label: byId[0]!.label,
      providerType: byId[0]!.provider_type,
    };
  }
  const byLabel = catalog.recruiters.filter((r) => normMatch(r.label) === needle);
  if (byLabel.length === 1) {
    return {
      ok: true,
      id: byLabel[0]!.recruiter_id,
      label: byLabel[0]!.label,
      providerType: byLabel[0]!.provider_type,
    };
  }
  const byDisplay = catalog.recruiters.filter((r) => normMatch(r.display_name) === needle);
  if (byDisplay.length === 1) {
    return {
      ok: true,
      id: byDisplay[0]!.recruiter_id,
      label: byDisplay[0]!.label,
      providerType: byDisplay[0]!.provider_type,
    };
  }
  const byCode = catalog.recruiters.filter(
    (r) => r.personnel_code !== null && normMatch(r.personnel_code) === needle,
  );
  if (byCode.length === 1) {
    return {
      ok: true,
      id: byCode[0]!.recruiter_id,
      label: byCode[0]!.label,
      providerType: byCode[0]!.provider_type,
    };
  }
  if (byLabel.length > 1 || byDisplay.length > 1 || byCode.length > 1) {
    return { ok: false, reason: "AMBIGUOUS" };
  }
  return { ok: false, reason: "MISSING" };
}

function matchLaborType(
  input: string,
  catalog: DraftCatalog,
): { ok: true; key: string; label: string } | { ok: false } {
  const trimmed = input.trim();
  if (trimmed === "") return { ok: false };
  const options = catalog.labor_types ?? [];
  const alias = LABOR_ALIASES[trimmed.toLowerCase()] ?? LABOR_ALIASES[foldPasteToken(trimmed)];
  const upper = trimmed.toUpperCase();
  const candidateKey = alias ?? (isCanonicalLaborTypeKey(upper) ? upper : null);

  if (candidateKey !== null) {
    const byKey = options.find((opt) => opt.labor_type_key === candidateKey);
    if (byKey) return { ok: true, key: byKey.labor_type_key, label: byKey.display_name };
  }
  const needle = normMatch(trimmed);
  const byLabel = options.filter((opt) => normMatch(opt.display_name) === needle);
  if (byLabel.length === 1) {
    return { ok: true, key: byLabel[0]!.labor_type_key, label: byLabel[0]!.display_name };
  }
  return { ok: false };
}

function matchCollaborator(
  input: string,
  catalog: DraftCatalog,
): { ok: true; id: string } | { ok: false; reason: "EMPTY" | "INACTIVE" | "MISSING" | "AMBIGUOUS" } {
  const needle = normMatch(input);
  if (needle === "") return { ok: false, reason: "EMPTY" };
  const list = catalog.collaborators ?? [];
  const matches = list.filter(
    (c) =>
      normMatch(c.collaborator_id) === needle ||
      normMatch(c.display_name) === needle ||
      normMatch(`${c.display_name} (${c.collaborator_id})`) === needle,
  );
  if (matches.length === 0) return { ok: false, reason: "MISSING" };
  if (matches.length > 1) return { ok: false, reason: "AMBIGUOUS" };
  if (!matches[0]!.active) return { ok: false, reason: "INACTIVE" };
  return { ok: true, id: matches[0]!.collaborator_id };
}

function resolveBadge(
  localErrors: readonly WorkerBatchRowIssue[],
  serverPreview: WorkerIdentityBatchPreviewRowResult | null,
): WorkerBatchRowBadge {
  if (serverPreview !== null) {
    if (serverPreview.status === "NEEDS_RECONCILIATION") {
      return {
        kind: "reconciliation",
        label: "Cần đối chiếu",
        pendingConfirmation: false,
        workerCode: serverPreview.worker_code,
        existingEmployeeCode: serverPreview.existing_employee_code,
        conflictingProjectName: serverPreview.conflicting_project_name,
      };
    }
    if (serverPreview.status === "DUPLICATE_EPISODE" || serverPreview.in_batch_duplicate) {
      return {
        kind: "duplicate",
        label: "Đã có đợt này",
        pendingConfirmation: false,
        workerCode: serverPreview.worker_code,
        existingEmployeeCode: serverPreview.existing_visible
          ? serverPreview.existing_employee_code
          : null,
        conflictingProjectName: serverPreview.conflicting_project_name,
      };
    }
    if (serverPreview.status === "INVALID_CCCD") {
      return {
        kind: "invalid",
        label: "CCCD không hợp lệ",
        pendingConfirmation: false,
        workerCode: null,
        existingEmployeeCode: null,
        conflictingProjectName: null,
      };
    }
    if (localErrors.length > 0) {
      return {
        kind: "invalid",
        label: "Cần sửa dữ liệu",
        pendingConfirmation: serverPreview.will_pend_confirmation,
        workerCode: serverPreview.worker_code,
        existingEmployeeCode: null,
        conflictingProjectName: serverPreview.conflicting_project_name,
      };
    }
    if (serverPreview.status === "USE_EXISTING") {
      return {
        kind: "use_existing",
        label: "Dùng hồ sơ đã có",
        pendingConfirmation: serverPreview.will_pend_confirmation,
        workerCode: serverPreview.worker_code,
        existingEmployeeCode: null,
        conflictingProjectName: serverPreview.conflicting_project_name,
      };
    }
    return {
      kind: "create_new",
      label: "Tạo hồ sơ mới",
      pendingConfirmation: serverPreview.will_pend_confirmation,
      workerCode: serverPreview.worker_code,
      existingEmployeeCode: null,
      conflictingProjectName: serverPreview.conflicting_project_name,
    };
  }

  if (localErrors.length > 0) {
    const cccdOnly = localErrors.some((err) => err.field === "national_id");
    return {
      kind: "invalid",
      label: cccdOnly ? "CCCD không hợp lệ" : "Cần sửa dữ liệu",
      pendingConfirmation: false,
      workerCode: null,
      existingEmployeeCode: null,
      conflictingProjectName: null,
    };
  }

  return {
    kind: "pending",
    label: "Chờ kiểm tra máy chủ",
    pendingConfirmation: false,
    workerCode: null,
    existingEmployeeCode: null,
    conflictingProjectName: null,
  };
}

export function evaluateWorkerBatchRows(input: {
  rows: readonly WorkerBatchDraftRow[];
  catalogFor: (date: string) => DraftCatalog | null | undefined;
  defaultProjectId?: string;
  serverPreviewByRowIndex?: ReadonlyMap<number, WorkerIdentityBatchPreviewRowResult>;
  serverCommitErrorByRowIndex?: ReadonlyMap<number, string>;
}): WorkerBatchEvaluatedRow[] {
  const seenKeys = new Set<string>();

  return input.rows.map((draft) => {
    const localErrors: WorkerBatchRowIssue[] = [];
    const addError = (field: string, code: string, message: string) => {
      localErrors.push({ field, code, message });
    };

    // 1. CCCD (strict 12-digit string, never numeric Excel cell)
    let nationalIdNormalized: string | null = null;
    if (draft.nationalIdNumericCell) {
      addError(
        "national_id",
        "CCCD_NUMERIC_CELL",
        "Ô CCCD đang là dạng số trong Excel (có nguy cơ mất số 0 đầu). Hãy sửa lại đủ 12 chữ số.",
      );
    } else if (draft.nationalId.trim() === "") {
      addError("national_id", "WORKER_NATIONAL_ID_INVALID", "Thiếu số CCCD (bắt buộc 12 chữ số).");
    } else if (isFormulaLikeCell(draft.nationalId)) {
      addError("national_id", "FORMULA_CELL", "Ô CCCD không được chứa công thức Excel.");
    } else {
      nationalIdNormalized = normalizeWorkerCccd12(draft.nationalId);
      if (nationalIdNormalized === null) {
        addError(
          "national_id",
          "WORKER_NATIONAL_ID_INVALID",
          "CCCD phải gồm đúng 12 chữ số (giữ số 0 đầu, không chấp nhận 000000000000).",
        );
      }
    }

    // 2. Display name
    const displayName = draft.displayName.normalize("NFC").trim().replace(/\s+/g, " ");
    if (displayName.length === 0 || displayName.length > 256 || CONTROL_CHAR_PATTERN.test(displayName)) {
      addError("display_name", "WORKER_DISPLAY_NAME_INVALID", "Họ và tên là bắt buộc (1–256 ký tự).");
    }

    // 3. First work date
    const firstWorkDate = draft.firstWorkDate || (draft.firstWorkDateRaw
      ? normalizePasteDate(draft.firstWorkDateRaw) ?? ""
      : "");
    if (draft.firstWorkDateRaw.trim() === "" && firstWorkDate === "") {
      addError("first_work_date", "PROFILE_DATE_INVALID", "Thiếu ngày bắt đầu làm việc.");
    } else if (isFormulaLikeCell(draft.firstWorkDateRaw)) {
      addError("first_work_date", "FORMULA_CELL", "Ngày bắt đầu làm việc không được chứa công thức.");
    } else if (!firstWorkDate || !isRealCalendarDate(firstWorkDate)) {
      addError(
        "first_work_date",
        "PROFILE_DATE_INVALID",
        "Ngày bắt đầu làm việc không hợp lệ (dùng YYYY-MM-DD hoặc DD/MM/YYYY).",
      );
    }

    // 4. Catalog lookup
    const catalog = firstWorkDate ? input.catalogFor(firstWorkDate) ?? null : null;
    let projectId: string | null = null;
    let projectDisplay = draft.projectLabel;
    let recruiterId: string | null = null;
    let recruiterDisplay = draft.recruiterLabel;
    let recruiterProvider: "hrp" | "vendor" | null = null;
    let laborType: string | null = null;
    let laborTypeDisplay = draft.laborTypeRaw;
    let collaboratorId: string | null = null;

    if (!firstWorkDate) {
      // Date error already recorded
    } else if (!catalog) {
      addError("catalog", "CATALOG_UNAVAILABLE", `Đang tải danh mục cho ngày ${firstWorkDate}…`);
    } else {
      const effectiveProjectInput = draft.projectLabel.trim() || input.defaultProjectId || "";
      if (isFormulaLikeCell(effectiveProjectInput)) {
        addError("project_id", "FORMULA_CELL", "Dự án không được chứa công thức.");
      } else {
        const matchedProject = matchProject(effectiveProjectInput, catalog);
        if (matchedProject.ok) {
          projectId = matchedProject.id;
          projectDisplay = matchedProject.label;
        } else if (matchedProject.reason === "EMPTY") {
          addError("project_id", "PROJECT_REQUIRED", "Thiếu dự án.");
        } else if (matchedProject.reason === "AMBIGUOUS") {
          addError("project_id", "PROJECT_AMBIGUOUS", "Tên dự án khớp nhiều mục; hãy chọn trực tiếp.");
        } else {
          addError("project_id", "PROJECT_NOT_ACTIVE", "Dự án không có trong danh mục đang hoạt động.");
        }
      }

      if (isFormulaLikeCell(draft.recruiterLabel)) {
        addError("recruiter_id", "FORMULA_CELL", "Người tuyển không được chứa công thức.");
      } else {
        const matchedRecruiter = matchRecruiter(draft.recruiterLabel, catalog);
        if (matchedRecruiter.ok) {
          recruiterId = matchedRecruiter.id;
          recruiterDisplay = matchedRecruiter.label;
          recruiterProvider = matchedRecruiter.providerType;
        } else if (matchedRecruiter.reason === "EMPTY") {
          addError("recruiter_id", "RECRUITER_REQUIRED", "Thiếu người tuyển / Vendor.");
        } else if (matchedRecruiter.reason === "AMBIGUOUS") {
          addError("recruiter_id", "RECRUITER_AMBIGUOUS", "Người tuyển khớp nhiều mục; hãy chọn trực tiếp.");
        } else {
          addError("recruiter_id", "RECRUITER_NOT_ACTIVE", "Người tuyển không có trong danh mục đang hoạt động.");
        }
      }

      if (isFormulaLikeCell(draft.laborTypeRaw)) {
        addError("labor_type", "FORMULA_CELL", "Loại hình LĐ không được chứa công thức.");
      } else {
        const matchedLabor = matchLaborType(draft.laborTypeRaw, catalog);
        if (matchedLabor.ok) {
          laborType = matchedLabor.key;
          laborTypeDisplay = matchedLabor.label;
        } else if (draft.laborTypeRaw.trim() === "") {
          addError("labor_type", "LABOR_TYPE_REQUIRED", "Thiếu loại hình lao động.");
        } else {
          addError("labor_type", "LABOR_TYPE_INVALID", "Loại hình lao động không có trong danh mục đang hoạt động.");
        }
      }
    }

    // 5. Provider type & CTV collaborator
    let requestedProvider: "hrp" | "vendor" | "ctv" | null = null;
    if (draft.providerTypeRaw.trim() !== "") {
      const normalizedProvider =
        PROVIDER_ALIASES[draft.providerTypeRaw.trim().toLowerCase()] ??
        PROVIDER_ALIASES[foldPasteToken(draft.providerTypeRaw)];
      if (!normalizedProvider) {
        addError("provider_type", "PROVIDER_TYPE_INVALID", "Nguồn chỉ nhận HRP, Vendor hoặc CTV.");
      } else {
        requestedProvider = normalizedProvider;
      }
    }

    if (catalog && draft.collaboratorLabel.trim() !== "") {
      const matchedCollab = matchCollaborator(draft.collaboratorLabel, catalog);
      if (matchedCollab.ok) {
        collaboratorId = matchedCollab.id;
      } else if (matchedCollab.reason === "INACTIVE") {
        addError("collaborator_id", "COLLABORATOR_INACTIVE", "CTV đã ngừng hoạt động.");
      } else if (matchedCollab.reason === "AMBIGUOUS") {
        addError("collaborator_id", "COLLABORATOR_AMBIGUOUS", "CTV khớp nhiều mục; hãy chọn theo mã.");
      } else {
        addError("collaborator_id", "COLLABORATOR_MISSING", "Không tìm thấy CTV trong danh mục.");
      }
    }

    const effectiveProvider: "hrp" | "vendor" | "ctv" | null =
      requestedProvider ?? (collaboratorId ? "ctv" : recruiterProvider);

    if (effectiveProvider === "ctv") {
      if (!collaboratorId) {
        addError("collaborator_id", "COLLABORATOR_REQUIRED", "Nguồn CTV bắt buộc phải chọn Cộng tác viên.");
      }
      if (recruiterProvider === "vendor") {
        addError(
          "recruiter_id",
          "RECRUITER_MEMBERSHIP_INVALID",
          "Nguồn CTV phải đi với người tuyển thuộc HRP (không phải Vendor).",
        );
      }
    } else if (requestedProvider === "vendor" && recruiterProvider === "hrp") {
      addError(
        "provider_type",
        "RECRUITER_MEMBERSHIP_INVALID",
        "Nguồn Vendor không khớp với người tuyển thuộc HRP.",
      );
    } else if (requestedProvider === "hrp" && recruiterProvider === "vendor") {
      addError(
        "provider_type",
        "RECRUITER_MEMBERSHIP_INVALID",
        "Nguồn HRP không khớp với người tuyển thuộc Vendor.",
      );
    }

    // 6. Optional personal dates & gender
    let gender: WorkerGender | null = null;
    if (draft.genderRaw.trim() !== "") {
      const g =
        GENDER_ALIASES[draft.genderRaw.trim().toLowerCase()] ??
        GENDER_ALIASES[foldPasteToken(draft.genderRaw)];
      if (!g) {
        addError("gender", "WORKER_GENDER_INVALID", "Giới tính chỉ nhận Nam, Nữ hoặc Khác.");
      } else {
        gender = g;
      }
    }

    let dateOfBirth: string | null = null;
    if (draft.dateOfBirthRaw.trim() !== "") {
      if (isFormulaLikeCell(draft.dateOfBirthRaw)) {
        addError("date_of_birth", "FORMULA_CELL", "Ngày sinh không được chứa công thức.");
      } else {
        const parsedDob = normalizePasteDate(draft.dateOfBirthRaw);
        if (!parsedDob) {
          addError(
            "date_of_birth",
            "WORKER_DATE_OF_BIRTH_INVALID",
            "Ngày sinh phải đúng định dạng YYYY-MM-DD hoặc DD/MM/YYYY.",
          );
        } else {
          dateOfBirth = parsedDob;
        }
      }
    }

    let nationalIdIssuedAt: string | null = null;
    if (draft.nationalIdIssuedAtRaw.trim() !== "") {
      if (isFormulaLikeCell(draft.nationalIdIssuedAtRaw)) {
        addError("national_id_issued_at", "FORMULA_CELL", "Ngày cấp CCCD không được chứa công thức.");
      } else {
        const parsedIssued = normalizePasteDate(draft.nationalIdIssuedAtRaw);
        if (!parsedIssued) {
          addError(
            "national_id_issued_at",
            "WORKER_ISSUED_AT_INVALID",
            "Ngày cấp CCCD phải đúng định dạng YYYY-MM-DD hoặc DD/MM/YYYY.",
          );
        } else {
          nationalIdIssuedAt = parsedIssued;
        }
      }
    }

    const phone = draft.phone.trim() || null;
    if (phone && (phone.length > 64 || CONTROL_CHAR_PATTERN.test(phone))) {
      addError("phone", "WORKER_PHONE_INVALID", "Số điện thoại không hợp lệ (tối đa 64 ký tự).");
    }
    const address = draft.address.trim() || null;
    if (address && (address.length > 1024 || CONTROL_CHAR_PATTERN.test(address))) {
      addError("address", "WORKER_ADDRESS_INVALID", "Địa chỉ vượt quá 1024 ký tự hoặc có ký tự không hợp lệ.");
    }
    const issuedPlace = draft.nationalIdIssuedPlace.trim() || null;
    if (issuedPlace && (issuedPlace.length > 256 || CONTROL_CHAR_PATTERN.test(issuedPlace))) {
      addError("national_id_issued_place", "WORKER_ISSUED_PLACE_INVALID", "Nơi cấp tối đa 256 ký tự.");
    }

    // 7. Employment status + OFF leave rules
    let employmentStatus: "ON" | "UNCONFIRMED" | "OFF" = "ON";
    if (draft.employmentStatusRaw.trim() !== "") {
      const parsedStatus =
        STATUS_ALIASES[draft.employmentStatusRaw.trim().toLowerCase()] ??
        STATUS_ALIASES[foldPasteToken(draft.employmentStatusRaw)];
      if (!parsedStatus) {
        addError(
          "employment_status",
          "EMPLOYMENT_STATUS_INVALID",
          "Trạng thái làm việc chỉ nhận Đang làm, Đang chờ việc hoặc Đã nghỉ.",
        );
      } else {
        employmentStatus = parsedStatus;
      }
    }

    let leaveDate: string | null = null;
    const leaveReasonText = draft.leaveReasonText.trim() || null;
    if (draft.leaveDateRaw.trim() !== "") {
      const parsedLeave = normalizePasteDate(draft.leaveDateRaw);
      if (!parsedLeave) {
        addError("leave_date", "OFF_REQUIRES_DATE_AND_REASON", "Ngày nghỉ không hợp lệ.");
      } else {
        leaveDate = parsedLeave;
      }
    }
    if (employmentStatus === "OFF") {
      if (!leaveDate) {
        addError("leave_date", "OFF_REQUIRES_DATE_AND_REASON", "Trạng thái Đã nghỉ bắt buộc có Ngày nghỉ.");
      } else if (firstWorkDate && leaveDate < firstWorkDate) {
        addError(
          "leave_date",
          "OFF_REQUIRES_DATE_AND_REASON",
          "Ngày nghỉ không được trước ngày bắt đầu làm việc.",
        );
      }
      if (!leaveReasonText || leaveReasonText.length > 4000) {
        addError(
          "leave_reason_text",
          "OFF_REQUIRES_DATE_AND_REASON",
          "Trạng thái Đã nghỉ bắt buộc có Lý do nghỉ.",
        );
      }
    } else if (leaveDate !== null || leaveReasonText !== null) {
      addError(
        "leave_date",
        "OFF_REQUIRES_DATE_AND_REASON",
        "Chỉ nhập Ngày nghỉ / Lý do nghỉ khi trạng thái là Đã nghỉ.",
      );
    }

    // 8. Optional bank / payment metadata & general note
    const accountNumber = draft.accountNumber.trim() || null;
    const bankName = draft.bankName.trim() || null;
    const accountHolderName = draft.accountHolderName.trim() || null;
    if (accountNumber && (accountNumber.length > 64 || CONTROL_CHAR_PATTERN.test(accountNumber))) {
      addError("account_number", "PAYMENT_DETAILS_INVALID", "STK tối đa 64 ký tự và không có ký tự điều khiển.");
    }
    if (bankName && (bankName.length > 256 || CONTROL_CHAR_PATTERN.test(bankName))) {
      addError("bank_name", "PAYMENT_DETAILS_INVALID", "Tên ngân hàng tối đa 256 ký tự.");
    }
    if (accountHolderName && (accountHolderName.length > 256 || CONTROL_CHAR_PATTERN.test(accountHolderName))) {
      addError("account_holder_name", "PAYMENT_DETAILS_INVALID", "Tên chủ tài khoản tối đa 256 ký tự.");
    }
    const generalNote = draft.generalNote.trim() || null;
    if (generalNote && generalNote.length > 4000) {
      addError("general_note", "GENERAL_NOTE_TOO_LONG", "Ghi chú tối đa 4000 ký tự.");
    }

    // 9. In-batch duplicate episode check on (CCCD, project_id, first_work_date)
    if (nationalIdNormalized && projectId && firstWorkDate) {
      const dedupeKey = `${nationalIdNormalized}|${projectId}|${firstWorkDate}`;
      if (seenKeys.has(dedupeKey)) {
        addError(
          "national_id",
          "IN_BATCH_DUPLICATE",
          "Trùng (CCCD, Dự án, Ngày bắt đầu) với một dòng phía trên trong cùng danh sách.",
        );
      } else {
        seenKeys.add(dedupeKey);
      }
    }

    const previewRowInput: WorkerIdentityBatchPreviewRowInput | null =
      projectId &&
      firstWorkDate &&
      !draft.nationalIdNumericCell &&
      draft.nationalId.trim().length <= 64 &&
      !CONTROL_CHAR_PATTERN.test(draft.nationalId)
        ? {
            row_index: draft.rowIndex,
            national_id: nationalIdNormalized ?? draft.nationalId.trim(),
            project_id: projectId,
            first_work_date: firstWorkDate,
          }
        : null;

    const serverPreview = input.serverPreviewByRowIndex?.get(draft.rowIndex) ?? null;
    const serverCommitError = input.serverCommitErrorByRowIndex?.get(draft.rowIndex) ?? null;

    const hasPayment = Boolean(accountNumber || bankName || accountHolderName);
    const commitRowInput: WorkerIdentityBatchCommitRowInput | null =
      localErrors.length === 0 &&
      nationalIdNormalized !== null &&
      projectId !== null &&
      recruiterId !== null &&
      laborType !== null &&
      firstWorkDate !== ""
        ? {
            row_index: draft.rowIndex,
            national_id: nationalIdNormalized,
            display_name: displayName,
            date_of_birth: dateOfBirth,
            gender,
            phone,
            address,
            national_id_issued_at: nationalIdIssuedAt,
            national_id_issued_place: issuedPlace,
            project_id: projectId,
            first_work_date: firstWorkDate,
            recruiter_id: recruiterId,
            labor_type: laborType,
            ...(effectiveProvider !== null ? { provider_type: effectiveProvider } : {}),
            ...(collaboratorId !== null ? { collaborator_id: collaboratorId } : {}),
            employment_status: employmentStatus,
            ...(employmentStatus === "OFF"
              ? { leave_date: leaveDate, leave_reason_text: leaveReasonText }
              : {}),
            ...(generalNote !== null ? { general_note: generalNote } : {}),
            ...(hasPayment
              ? {
                  payment: {
                    state: "provided",
                    account_number: accountNumber,
                    bank_name: bankName,
                    account_holder_name: accountHolderName,
                  },
                }
              : {}),
          }
        : null;

    const canCommit =
      commitRowInput !== null &&
      serverPreview !== null &&
      !serverPreview.in_batch_duplicate &&
      (serverPreview.status === "CREATE_NEW" || serverPreview.status === "USE_EXISTING");

    return {
      draft,
      resolved: {
        nationalIdNormalized,
        projectId,
        projectDisplay,
        recruiterId,
        recruiterDisplay,
        providerType: effectiveProvider,
        collaboratorId,
        laborType,
        laborTypeDisplay,
        gender,
        dateOfBirth,
        nationalIdIssuedAt,
        employmentStatus,
        leaveDate,
      },
      localErrors,
      previewRowInput,
      serverPreview,
      serverCommitError,
      commitRowInput,
      canCommit,
      badge: resolveBadge(localErrors, serverPreview),
    };
  });
}

export function applyServerBatchOverlay(
  rows: readonly WorkerBatchEvaluatedRow[],
  serverPreviewByRowIndex: ReadonlyMap<number, WorkerIdentityBatchPreviewRowResult>,
  serverCommitErrorByRowIndex: ReadonlyMap<number, string>,
): WorkerBatchEvaluatedRow[] {
  return rows.map((item) => {
    const serverPreview = serverPreviewByRowIndex.get(item.draft.rowIndex) ?? null;
    const serverCommitError = serverCommitErrorByRowIndex.get(item.draft.rowIndex) ?? null;
    const canCommit =
      item.commitRowInput !== null &&
      serverPreview !== null &&
      !serverPreview.in_batch_duplicate &&
      (serverPreview.status === "CREATE_NEW" || serverPreview.status === "USE_EXISTING");
    return {
      ...item,
      serverPreview,
      serverCommitError,
      canCommit,
      badge: resolveBadge(item.localErrors, serverPreview),
    };
  });
}

export function batchPreviewInputKey(
  rows: readonly WorkerIdentityBatchPreviewRowInput[],
): string {
  return rows
    .map((row) => `${row.row_index}:${row.national_id}:${row.project_id}:${row.first_work_date}`)
    .join("|");
}

export function shouldAutoRunBatchPreview(input: {
  open: boolean;
  hasCommitResult: boolean;
  previewKey: string;
}): boolean {
  return input.open && !input.hasCommitResult && input.previewKey !== "";
}

/* ----------------------------------------------------- capabilities & keys */

export function canCommitWorkerBatch(capabilities: readonly string[]): boolean {
  return (
    capabilities.includes("entry_create") ||
    capabilities.includes("submission_create") ||
    capabilities.includes("entry_admin") ||
    capabilities.includes("entry_privileged_edit")
  );
}

/**
 * Deterministic digest for `(submission_state, rows)` so retrying after a dropped
 * response reuses the exact same `Idempotency-Key`, while any row/state change gets a new one.
 * Contains no readable PII.
 */
export async function workerBatchIntentDigest(input: {
  submissionState: WorkerIdentityBatchSubmissionState;
  rows: readonly WorkerIdentityBatchCommitRowInput[];
}): Promise<string> {
  const serialized = JSON.stringify({
    submission_state: input.submissionState,
    rows: input.rows,
  });
  try {
    if (typeof crypto !== "undefined" && crypto.subtle) {
      const bytes = new TextEncoder().encode(serialized);
      const digest = await crypto.subtle.digest("SHA-256", bytes);
      return [...new Uint8Array(digest)]
        .map((byte) => byte.toString(16).padStart(2, "0"))
        .join("");
    }
  } catch {
    // Fall through to deterministic FNV-1a fallback when WebCrypto subtle is unavailable.
  }
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5;
  for (let i = 0; i < serialized.length; i += 1) {
    const ch = serialized.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch ^ (i & 0xff);
    h2 = Math.imul(h2, 0x01000193);
  }
  return `fnv:${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}:${serialized.length}`;
}

/* -------------------------------------------------------------- HTTP client */

function extractErrorFields(payload: unknown, fallbackCode: string): {
  code: string;
  rowIndex?: number;
} {
  if (!isRecord(payload)) return { code: fallbackCode };
  const code =
    typeof payload.code === "string" && payload.code.trim().length > 0
      ? payload.code.trim()
      : fallbackCode;
  const rowIndex =
    typeof payload.row_index === "number" &&
    Number.isSafeInteger(payload.row_index) &&
    payload.row_index >= 0
      ? payload.row_index
      : undefined;
  return rowIndex !== undefined ? { code, rowIndex } : { code };
}

export async function postWorkerBatchPreview(input: {
  rows: readonly WorkerIdentityBatchPreviewRowInput[];
  fetchImpl?: WorkerBatchFetch;
  signal?: AbortSignal;
}): Promise<WorkerBatchPreviewCallResult> {
  if (input.rows.length < 1 || input.rows.length > WORKER_BATCH_MAX_ROWS) {
    return { ok: false, kind: "invalid", code: "BATCH_SIZE_INVALID" };
  }
  const body = JSON.stringify({ rows: input.rows });
  if (new TextEncoder().encode(body).byteLength > WORKER_IDENTITY_BATCH_PREVIEW_MAX_BODY_BYTES) {
    return { ok: false, kind: "invalid", code: "PAYLOAD_TOO_LARGE" };
  }

  const callFetch = input.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await callFetch(WORKER_BATCH_PREVIEW_ENDPOINT, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body,
      signal: input.signal,
    });
  } catch (cause) {
    if (
      input.signal?.aborted ||
      (cause instanceof Error && cause.name === "AbortError")
    ) {
      return { ok: false, kind: "aborted", code: "ABORTED" };
    }
    return { ok: false, kind: "retry", code: "NETWORK_ERROR" };
  }

  let payload: unknown = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }

  if (response.status === 401) {
    return { ok: false, kind: "unauthenticated", ...extractErrorFields(payload, "UNAUTHENTICATED") };
  }
  if (response.status === 403) {
    return { ok: false, kind: "denied", ...extractErrorFields(payload, "WORKER_IDENTITY_INTAKE_DENIED") };
  }
  if (response.status >= 500) {
    return { ok: false, kind: "retry", ...extractErrorFields(payload, "WORKER_IDENTITY_SERVICE_UNAVAILABLE") };
  }
  if (response.ok) {
    const projected = projectWorkerIdentityBatchPreviewResult(payload, input.rows.length);
    if (!projected) {
      return { ok: false, kind: "retry", code: "PREVIEW_PROJECTION_INVALID" };
    }
    return { ok: true, data: projected };
  }
  return { ok: false, kind: "invalid", ...extractErrorFields(payload, "BATCH_PREVIEW_PAYLOAD_INVALID") };
}

export async function postWorkerBatchCommit(input: {
  submissionState: WorkerIdentityBatchSubmissionState;
  rows: readonly WorkerIdentityBatchCommitRowInput[];
  idempotencyKey: string;
  fetchImpl?: WorkerBatchFetch;
}): Promise<WorkerBatchCommitCallResult> {
  if (input.rows.length < 1 || input.rows.length > WORKER_BATCH_MAX_ROWS) {
    return { ok: false, kind: "rejected", code: "BATCH_SIZE_INVALID" };
  }
  const key = input.idempotencyKey.trim();
  if (key.length < 1 || key.length > 128 || CONTROL_CHAR_PATTERN.test(key)) {
    return { ok: false, kind: "rejected", code: "IDEMPOTENCY_KEY_INVALID" };
  }
  const body = JSON.stringify({
    submission_state: input.submissionState,
    rows: input.rows,
  });
  if (new TextEncoder().encode(body).byteLength > WORKER_IDENTITY_BATCH_COMMIT_MAX_BODY_BYTES) {
    return { ok: false, kind: "rejected", code: "PAYLOAD_TOO_LARGE" };
  }

  const callFetch = input.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await callFetch(WORKER_BATCH_COMMIT_ENDPOINT, {
      method: "POST",
      credentials: "same-origin",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": key,
      },
      body,
    });
  } catch {
    return { ok: false, kind: "retry", code: "NETWORK_ERROR" };
  }

  let payload: unknown = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }

  if (response.status === 401) {
    return { ok: false, kind: "unauthenticated", ...extractErrorFields(payload, "UNAUTHENTICATED") };
  }
  if (response.status === 403) {
    return { ok: false, kind: "denied", ...extractErrorFields(payload, "WORKER_IDENTITY_INTAKE_DENIED") };
  }
  if (response.status === 409) {
    return { ok: false, kind: "conflict", ...extractErrorFields(payload, "IDEMPOTENCY_CONFLICT") };
  }
  if (response.status >= 500) {
    return { ok: false, kind: "retry", ...extractErrorFields(payload, "WORKER_IDENTITY_SERVICE_UNAVAILABLE") };
  }
  if (response.ok) {
    const projected = projectWorkerIdentityBatchCommitResult(payload, input.rows.length);
    if (!projected) {
      return { ok: false, kind: "retry", code: "COMMIT_PROJECTION_INVALID" };
    }
    return { ok: true, data: projected };
  }
  return { ok: false, kind: "rejected", ...extractErrorFields(payload, "BATCH_COMMIT_PAYLOAD_INVALID") };
}

const ERROR_MESSAGES: Readonly<Record<string, string>> = Object.freeze({
  NETWORK_ERROR:
    "Không nhận được phản hồi từ máy chủ. Đang giữ nguyên khóa chống trùng — hãy bấm Thử lại để đối chiếu kết quả lưu mà không tạo trùng hồ sơ.",
  WORKER_IDENTITY_SERVICE_UNAVAILABLE:
    "Máy chủ tạm thời chưa xác nhận xong. Hãy bấm Thử lại với cùng yêu cầu (không tạo hồ sơ trùng).",
  PREVIEW_PROJECTION_INVALID:
    "Không đọc được kết quả kiểm tra từ máy chủ. Vui lòng thử kiểm tra lại.",
  COMMIT_PROJECTION_INVALID:
    "Không đọc được xác nhận lưu từ máy chủ. Hãy bấm Thử lại với cùng khóa chống trùng để kiểm tra kết quả.",
  UNAUTHENTICATED:
    "Phiên đăng nhập đã hết hạn. Dữ liệu đã nhập vẫn được giữ trên màn hình — vui lòng đăng nhập lại.",
  ACTOR_NOT_AVAILABLE: "Tài khoản hiện tại không đủ điều kiện nhập liệu.",
  WORKER_IDENTITY_INTAKE_DENIED: "Bạn không có quyền nhập danh sách người lao động.",
  PROJECT_SCOPE_DENIED: "Bạn không có quyền nhập người lao động cho dự án này.",
  CSRF_REJECTED: "Yêu cầu không hợp lệ do hết phiên nguồn gốc. Vui lòng tải lại trang.",
  IDEMPOTENCY_KEY_INVALID: "Khóa chống gửi trùng không hợp lệ. Vui lòng thử lại.",
  IDEMPOTENCY_CONFLICT:
    "Khóa chống gửi trùng đã dùng cho nội dung khác hoặc dữ liệu đã thay đổi. Vui lòng kiểm tra lại trên máy chủ rồi gửi lại.",
  WORKER_IDENTITY_REVIEW_REQUIRED:
    "CCCD đang cần đối chiếu hồ sơ nên chưa thể lưu. Hãy bỏ chọn hoặc xử lý đối chiếu trước.",
  WORKER_DUPLICATE_EPISODE:
    "Người lao động đã có đợt làm việc trùng dự án và ngày bắt đầu.",
  WORKER_NATIONAL_ID_INVALID: "Số CCCD phải gồm đúng 12 chữ số.",
  WORKER_DISPLAY_NAME_INVALID: "Họ và tên không hợp lệ.",
  WORKER_DATE_OF_BIRTH_INVALID: "Ngày sinh không hợp lệ (dùng YYYY-MM-DD).",
  WORKER_ISSUED_AT_INVALID: "Ngày cấp CCCD không hợp lệ (dùng YYYY-MM-DD).",
  WORKER_GENDER_INVALID: "Giới tính không hợp lệ.",
  PROJECT_NOT_ACTIVE: "Dự án không còn hoạt động trong danh mục.",
  PROFILE_DATE_INVALID: "Ngày bắt đầu làm việc không hợp lệ.",
  RECRUITER_NOT_ACTIVE: "Người tuyển không còn hoạt động trong danh mục.",
  RECRUITER_MEMBERSHIP_INVALID: "Người tuyển không khớp nguồn (HRP/Vendor/CTV) hoặc nhóm.",
  PROVIDER_TYPE_INVALID: "Nguồn tuyển dụng không hợp lệ.",
  COLLABORATOR_REQUIRED: "Nguồn CTV bắt buộc phải chọn Cộng tác viên.",
  LABOR_TYPE_INVALID: "Loại hình lao động không hợp lệ.",
  OFF_REQUIRES_DATE_AND_REASON: "Trạng thái Đã nghỉ bắt buộc có Ngày nghỉ hợp lệ và Lý do nghỉ.",
  PAYMENT_DETAILS_INVALID: "Thông tin tài khoản ngân hàng không hợp lệ.",
  GENERAL_NOTE_TOO_LONG: "Ghi chú vượt quá 4000 ký tự.",
  BATCH_SIZE_INVALID: `Mỗi lần gửi phải có từ 1 đến ${WORKER_BATCH_MAX_ROWS} dòng.`,
  BATCH_ROW_LIMIT_EXCEEDED: `Mỗi lần nhập tối đa ${WORKER_BATCH_MAX_ROWS} dòng.`,
  PAYLOAD_TOO_LARGE: "Dung lượng danh sách vượt quá giới hạn cho phép.",
  NOT_FOUND: "Tính năng nhập danh sách chưa được bật trên môi trường này.",
});

export function workerBatchErrorMessage(code: string, rowIndex?: number): string {
  const base = ERROR_MESSAGES[code] ?? "Không thể hoàn tất thao tác. Vui lòng kiểm tra dữ liệu và thử lại.";
  return rowIndex !== undefined ? `Dòng #${rowIndex + 1}: ${base}` : base;
}
