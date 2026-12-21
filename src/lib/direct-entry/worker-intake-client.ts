/**
 * Phase 5.1 — Client API, stale-lookup guard, idempotency, QR parse helper,
 * and tab-scoped sessionStorage draft persistence for the 2-step Worker Intake flow.
 *
 * Security & privacy invariants:
 * - Never puts raw CCCD in URLs, query strings, or console logs.
 * - Preserves 12-digit CCCD leading zeros strictly as text.
 * - Never fabricates "NOT_FOUND" on network/timeout/5xx/401 errors.
 * - Uses independent Idempotency-Key state for Step 1 create, intake edit, and Step 2 attach.
 */

import {
  parseCccdQrPayload,
  type CccdQrCandidateData,
  type CccdQrErrorCode,
} from "./cccd-qr-contract.ts";
import {
  normalizeWorkerCccd12,
  projectWorkerAttachProjectResult,
  projectWorkerCreateResult,
  projectWorkerIntakeUpdateResult,
  projectWorkerLookupResult,
  projectWorkerProfileDetail,
  projectWorkerProfileSummary,
  projectWorkerSearchResult,
  type WorkerAttachProjectRequest,
  type WorkerAttachProjectResult,
  type WorkerCreateProfileRequest,
  type WorkerCreateResult,
  type WorkerGender,
  type WorkerIntakeUpdateResult,
  type WorkerLookupResult,
  type WorkerProfileDetail,
  type WorkerProfilePatchPayload,
  type WorkerProfileSummary,
  type WorkerSearchResult,
} from "./worker-identity-contract.ts";

export const WORKER_PROFILES_BASE_PATH = "/api/direct-entry/worker-profiles";
export const WORKER_INTAKE_DRAFT_STORAGE_KEY = "hrp_direct_entry_worker_intake_draft_v1";
export const WORKER_INTAKE_DRAFT_SCHEMA_VERSION = 1 as const;
export const QR_UNREADABLE_MESSAGE = "Không đọc được mã. Vui lòng nhập số CCCD.";
export const LOOKUP_UNAVAILABLE_MESSAGE = "Chưa kiểm tra được CCCD. Vui lòng thử lại.";
export const SAVE_INDETERMINATE_MESSAGE =
  "Đang kiểm tra kết quả lưu. Vui lòng bấm Thử lại để xác nhận kết quả (không tạo bản ghi trùng).";
export const DUPLICATE_CCCD_MESSAGE = "CCCD này đã có hồ sơ";

const DEFAULT_TIMEOUT_MS = 20_000;

export type WorkerIntakeErrorKind =
  | "SESSION_EXPIRED"
  | "LOOKUP_UNAVAILABLE"
  | "SAVE_INDETERMINATE"
  | "DUPLICATE_CCCD"
  | "REVIEW_REQUIRED"
  | "VERSION_CONFLICT"
  | "IDEMPOTENCY_CONFLICT"
  | "FORBIDDEN"
  | "VALIDATION"
  | "NOT_FOUND"
  | "ABORTED";

export type WorkerIntakeError = {
  kind: WorkerIntakeErrorKind;
  status: number;
  code: string;
  message: string;
  retryable: boolean;
  requiresReauth: boolean;
};

export type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export type RequestOptions = {
  fetchImpl?: FetchLike;
  signal?: AbortSignal;
  timeoutMs?: number;
};

export type WorkerIntakeStep1Form = {
  display_name: string;
  date_of_birth: string;
  gender: "" | WorkerGender;
  phone: string;
  address: string;
  national_id_issued_at: string;
};

export type WorkerIntakeStep2Form = {
  project_id: string;
  first_work_date: string;
  provider_type: "" | "hrp" | "vendor" | "ctv";
  recruiter_id: string;
  collaborator_id: string;
  labor_type: string;
  employment_status: "ON" | "UNCONFIRMED";
  assignment_kind: "STANDARD" | "TEMPORARY_LOAN";
  loan_home_entry_id: string;
  loan_counts_for_recruitment_kpi?: boolean;
  general_note: string;
  bank_id: string;
  bank_name: string;
  account_number: string;
  account_holder_name: string;
  is_borrowed_id?: boolean;
  borrowed_holder_full_name?: string;
  borrowed_holder_cccd?: string;
};

export type WorkerIntakeDraftState = {
  schemaVersion: typeof WORKER_INTAKE_DRAFT_SCHEMA_VERSION;
  step: 1 | 2;
  cccdInput: string;
  createForm: WorkerIntakeStep1Form;
  step1IdempotencyKey: string | null;
  step1PayloadDigest: string | null;
  step1Indeterminate: boolean;
  step1JustCreated: boolean;
  selectedProfile: WorkerProfileSummary | null;
  step2Form: WorkerIntakeStep2Form;
  step2IdempotencyKey: string | null;
  step2PayloadDigest: string | null;
  step2Indeterminate: boolean;
  step2TargetSubmissionState: "DRAFT" | "SUBMITTED" | null;
  updatedAt: string;
};

export type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

const ERROR_MESSAGES: Readonly<Record<string, string>> = Object.freeze({
  UNAUTHENTICATED: "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.",
  CSRF_REJECTED: "Phiên làm việc đã thay đổi. Vui lòng tải lại trang rồi thử lại.",
  ACTOR_NOT_AVAILABLE: "Tài khoản hiện không thể thực hiện thao tác này.",
  WORKER_IDENTITY_ACCESS_DENIED: "Bạn không có quyền truy cập hồ sơ người lao động.",
  WORKER_IDENTITY_INTAKE_DENIED: "Bạn không có quyền tạo hoặc chỉnh sửa hồ sơ người lao động.",
  WORKER_PROFILE_ACCESS_DENIED:
    "Hồ sơ gốc này thuộc dự án khác nên bạn chưa thể xem chi tiết hoặc chỉnh sửa thông tin cá nhân tại bước này. Hãy gắn người lao động vào dự án trước rồi cập nhật sau nếu cần.",
  WORKER_CCCD_IMMUTABLE_IN_INTAKE:
    "Không thể sửa số CCCD trong luồng tiếp nhận. Hãy dùng chức năng Sửa thông tin NLĐ có phân quyền.",
  PROJECT_SCOPE_DENIED: "Bạn không có quyền thêm người lao động vào dự án đã chọn.",
  WORKER_PROFILE_NOT_FOUND: "Không tìm thấy hồ sơ người lao động.",
  WORKER_NATIONAL_ID_INVALID: "Số CCCD phải gồm đúng 12 chữ số hợp lệ (giữ nguyên số 0 ở đầu).",
  WORKER_DISPLAY_NAME_INVALID: "Họ và tên không hợp lệ.",
  WORKER_DATE_OF_BIRTH_INVALID: "Ngày sinh chưa đúng định dạng (DD/MM/YYYY).",
  WORKER_GENDER_INVALID: "Giới tính không hợp lệ.",
  WORKER_PHONE_INVALID: "Số điện thoại không hợp lệ.",
  WORKER_ADDRESS_INVALID: "Địa chỉ không hợp lệ.",
  WORKER_ISSUED_AT_INVALID: "Ngày cấp CCCD chưa đúng định dạng (DD/MM/YYYY).",
  WORKER_ISSUED_PLACE_INVALID: "Nơi cấp CCCD không hợp lệ.",
  WORKER_SEARCH_QUERY_INVALID: "Từ khóa tìm kiếm không hợp lệ.",
  PROJECT_NOT_ACTIVE: "Dự án không hợp lệ hoặc đã ngừng hoạt động.",
  PROFILE_DATE_INVALID: "Ngày bắt đầu làm việc không hợp lệ.",
  RECRUITER_NOT_ACTIVE: "Người tuyển / Vendor không hợp lệ hoặc đã ngừng hoạt động.",
  RECRUITER_MEMBERSHIP_INVALID: "Thông tin nguồn tuyển / team của người tuyển không khớp.",
  PROVIDER_TYPE_INVALID: "Nguồn tuyển không hợp lệ.",
  COLLABORATOR_REQUIRED: "Vui lòng chọn Cộng tác viên (CTV) khi nguồn tuyển là CTV.",
  LABOR_TYPE_INVALID: "Loại hình lao động không hợp lệ hoặc đã ngừng hoạt động.",
  SUBMISSION_STATE_INVALID: "Trạng thái lưu không hợp lệ.",
  EMPLOYMENT_STATUS_INVALID: "Trạng thái làm việc ban đầu không hợp lệ.",
  OFF_REQUIRES_DATE_AND_REASON: "Trạng thái nghỉ việc yêu cầu ngày nghỉ và lý do.",
  GENERAL_NOTE_TOO_LONG: "Ghi chú vượt quá độ dài cho phép.",
  PAYMENT_DETAILS_INVALID: "Thông tin tài khoản ngân hàng chưa hợp lệ.",
  BANK_NOT_ACTIVE: "Ngân hàng đã chọn không còn hoạt động.",
  VERSION_CONFLICT: "Hồ sơ vừa được cập nhật ở nơi khác. Vui lòng tải lại để đối chiếu.",
  IDEMPOTENCY_CONFLICT:
    "Dữ liệu gửi đi đã khác với yêu cầu trước. Vui lòng kiểm tra lại và gửi yêu cầu mới.",
  WORKER_IDENTITY_REVIEW_REQUIRED: "Cần đối chiếu hồ sơ trước khi tiếp tục.",
  WORKER_IDENTITY_DUPLICATE_CCCD: DUPLICATE_CCCD_MESSAGE,
  WORKER_DUPLICATE_EPISODE: "Người lao động đã có đợt làm việc tại dự án và ngày này.",
  WORKER_CLOSED_EPISODE_OVERLAP:
    "Khoảng thời gian làm việc bị chồng lấn với đợt khác của người lao động (ngày nghỉ không được vượt quá ngày vào làm ở dự án mới, và ngày vào mới không được trùng đợt đã nghỉ).",
  ATTACH_PAYLOAD_INVALID: "Thông tin gắn dự án chưa đầy đủ hoặc không hợp lệ.",
  WORKER_PROFILE_PAYLOAD_INVALID: "Dữ liệu hồ sơ chưa hợp lệ.",
  ASSIGNMENT_KIND_INVALID:
    "Hình thức điều động không hợp lệ hoặc tính năng điều động tăng cường đang tạm ẩn.",
  LOAN_HOME_ENTRY_INVALID: "Đợt làm việc dự án chính không hợp lệ.",
  LOAN_INTERNAL_HRP_ONLY:
    "Điều động tăng cường tạm thời chỉ áp dụng cho nguồn tuyển HRP trực tiếp (không áp dụng Vendor/CTV).",
  LOAN_REQUIRES_ACTIVE_STATUS:
    "Điều động tăng cường tạm thời yêu cầu trạng thái làm việc ban đầu là Đang làm (ON).",
  LOAN_HOME_ENTRY_REQUIRED:
    "Người lao động chưa có đợt làm việc chính đang hoạt động ở dự án khác để điều động tăng cường.",
  LOAN_HOME_ENTRY_NOT_ACTIVE:
    "Đợt làm việc tại dự án chính không còn đang hoạt động hoặc trùng dự án đích.",
  LOAN_HOME_ENTRY_AMBIGUOUS:
    "Người lao động đang có nhiều dự án chính hoạt động. Vui lòng chọn rõ dự án chính.",
  LOAN_ALREADY_ACTIVE_AT_PROJECT:
    "Người lao động đang có đợt làm việc hoạt động tại dự án đích này.",
  LOAN_ZERO_KPI_RECRUITER_LOCKED:
    "Đợt điều động tăng cường không tính công tuyển dụng (0 công) bắt buộc giữ nguyên người tuyển gốc từ dự án chính.",
  INTAKE_PENDING_CANNOT_OFFBOARD:
    "Đợt làm việc đang chờ xác nhận — không thể cho nghỉ việc. Nếu NLĐ không vào làm, vui lòng dùng Hủy đợt chờ.",
  BORROWED_HOLDER_NAME_REQUIRED:
    "Vui lòng nhập họ tên người cho mượn CCCD.",
  BORROWED_HOLDER_CCCD_INVALID:
    "Số CCCD người cho mượn phải gồm đúng 12 chữ số hợp lệ (giữ nguyên số 0 ở đầu).",
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function getBoundFetch(fetchImpl?: FetchLike): FetchLike {
  if (fetchImpl) return fetchImpl;
  return (input, init) => globalThis.fetch(input, init);
}

export function extractCccdDigits(raw: string): string {
  return raw.replace(/\D+/g, "").slice(0, 12);
}

export function normalizeCccd12(raw: string): string | null {
  return normalizeWorkerCccd12(raw);
}

export type Step1SearchAction =
  | { kind: "empty" }
  | { kind: "cccd_lookup"; nationalId: string }
  | { kind: "invalid_cccd"; rawText: string; message: string }
  | { kind: "profile_search"; rawText: string };

const ALL_ZERO_CCCD_RE = /^0{12}$/;

/**
 * Unified Step-1 search router:
 * - Exact valid 12-digit CCCD (preserving leading zeros, tolerating spaces/dots/dashes) -> `cccd_lookup` (`POST /lookup`).
 * - All-zero 12-digit placeholder `000000000000` -> `invalid_cccd`.
 * - Anything else (Vietnamese name with/without accents, NLD-/hrp- code, 9-digit CMND, partial digits) -> `profile_search` (`POST /search`).
 */
export function resolveStep1SearchAction(rawInput: string): Step1SearchAction {
  const trimmed = rawInput.trim();
  if (trimmed === "") return { kind: "empty" };
  const normalized = normalizeWorkerCccd12(trimmed);
  if (normalized !== null) {
    return { kind: "cccd_lookup", nationalId: normalized };
  }
  const stripped = trimmed.replace(/[\s.-]+/g, "");
  if (ALL_ZERO_CCCD_RE.test(stripped)) {
    return {
      kind: "invalid_cccd",
      rawText: stripped,
      message: "Số CCCD không hợp lệ (không được gồm toàn số 0).",
    };
  }
  return { kind: "profile_search", rawText: trimmed };
}

export function expectedMaskedCccd12(cccd12: string): string {
  return `${cccd12.slice(0, 3)}******${cccd12.slice(-3)}`;
}

export function lookupResultMatchesRequestedCccd(
  result: WorkerLookupResult,
  requestedCccd12: string,
): boolean {
  if (result.national_id !== null && result.national_id !== requestedCccd12) {
    return false;
  }
  if (
    result.profile?.national_id !== null &&
    result.profile?.national_id !== undefined &&
    result.profile.national_id !== requestedCccd12
  ) {
    return false;
  }
  if (result.national_id_masked !== expectedMaskedCccd12(requestedCccd12)) {
    return false;
  }
  return true;
}

export function decodeCccdQrText(
  rawPayload: unknown,
  options: { referenceDateIso?: string } = {},
):
  | { ok: true; data: CccdQrCandidateData }
  | { ok: false; errorCode: CccdQrErrorCode; message: string } {
  const parsed = parseCccdQrPayload(rawPayload, options);
  if (!parsed.ok) {
    return {
      ok: false,
      errorCode: parsed.error_code,
      message: QR_UNREADABLE_MESSAGE,
    };
  }
  return { ok: true, data: parsed.data };
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, entryValue]) => entryValue !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

export function stablePayloadDigest(payload: unknown): string {
  return canonicalJson(payload);
}

export function resolveStepIdempotencyKey(params: {
  prefix: "step1" | "step2" | "intake-edit";
  currentKey: string | null;
  currentDigest: string | null;
  nextPayload: unknown;
  uuidFactory?: () => string;
}): { key: string; digest: string; reused: boolean } {
  const digest = stablePayloadDigest(params.nextPayload);
  if (params.currentKey && params.currentDigest === digest) {
    return { key: params.currentKey, digest, reused: true };
  }
  const id = (params.uuidFactory ?? (() => crypto.randomUUID()))();
  return {
    key: `${params.prefix}-${id}`.slice(0, 128),
    digest,
    reused: false,
  };
}

export function buildWorkerEpisodeLink(params: {
  projectId?: string | null;
  entryId?: string | null;
  workerId?: string | null;
  scope?: "managed" | "recruited" | "team" | "all";
}): string {
  const qs = new URLSearchParams();
  if (params.scope) qs.set("scope", params.scope);
  if (params.projectId) qs.set("project_id", params.projectId);
  if (params.entryId) qs.set("entry_id", params.entryId);
  if (!params.entryId && params.workerId) qs.set("worker_id", params.workerId);
  const query = qs.toString();
  return query ? `/direct-entry/workers?${query}` : "/direct-entry/workers";
}

function classifyHttpError(
  status: number,
  body: unknown,
  mode: "read" | "mutation",
): WorkerIntakeError {
  const rawCode = isRecord(body) && typeof body.code === "string" ? body.code : "";
  if (status === 401) {
    return {
      kind: "SESSION_EXPIRED",
      status,
      code: rawCode || "UNAUTHENTICATED",
      message:
        mode === "read"
          ? "Chưa kiểm tra được CCCD — phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại."
          : ERROR_MESSAGES.UNAUTHENTICATED,
      retryable: false,
      requiresReauth: true,
    };
  }
  if (status === 403) {
    const code = rawCode || "FORBIDDEN";
    return {
      kind: "FORBIDDEN",
      status,
      code,
      message: ERROR_MESSAGES[code] ?? "Bạn không có quyền thực hiện thao tác này.",
      retryable: false,
      requiresReauth: false,
    };
  }
  if (status === 404) {
    const code = rawCode || "NOT_FOUND";
    return {
      kind: "NOT_FOUND",
      status,
      code,
      message: ERROR_MESSAGES[code] ?? "Không tìm thấy dữ liệu yêu cầu.",
      retryable: false,
      requiresReauth: false,
    };
  }
  if (status === 409) {
    const code = rawCode || "VERSION_CONFLICT";
    if (code === "WORKER_IDENTITY_DUPLICATE_CCCD") {
      return {
        kind: "DUPLICATE_CCCD",
        status,
        code,
        message: DUPLICATE_CCCD_MESSAGE,
        retryable: false,
        requiresReauth: false,
      };
    }
    if (code === "WORKER_IDENTITY_REVIEW_REQUIRED") {
      return {
        kind: "REVIEW_REQUIRED",
        status,
        code,
        message: ERROR_MESSAGES.WORKER_IDENTITY_REVIEW_REQUIRED,
        retryable: false,
        requiresReauth: false,
      };
    }
    if (code === "IDEMPOTENCY_CONFLICT") {
      return {
        kind: "IDEMPOTENCY_CONFLICT",
        status,
        code,
        message: ERROR_MESSAGES.IDEMPOTENCY_CONFLICT,
        retryable: false,
        requiresReauth: false,
      };
    }
    return {
      kind: "VERSION_CONFLICT",
      status,
      code,
      message: ERROR_MESSAGES[code] ?? ERROR_MESSAGES.VERSION_CONFLICT,
      retryable: false,
      requiresReauth: false,
    };
  }
  if (status === 400 || status === 422) {
    const code = rawCode || "WORKER_PROFILE_PAYLOAD_INVALID";
    return {
      kind: "VALIDATION",
      status,
      code,
      message: ERROR_MESSAGES[code] ?? "Thông tin nhập chưa hợp lệ. Vui lòng kiểm tra lại.",
      retryable: false,
      requiresReauth: false,
    };
  }
  if (mode === "read") {
    return {
      kind: "LOOKUP_UNAVAILABLE",
      status,
      code: rawCode || "LOOKUP_UNAVAILABLE",
      message: LOOKUP_UNAVAILABLE_MESSAGE,
      retryable: true,
      requiresReauth: false,
    };
  }
  return {
    kind: "SAVE_INDETERMINATE",
    status,
    code: rawCode || "SAVE_INDETERMINATE",
    message: SAVE_INDETERMINATE_MESSAGE,
    retryable: true,
    requiresReauth: false,
  };
}

async function fetchJsonWithTimeout(
  url: string,
  init: RequestInit,
  mode: "read" | "mutation",
  options: RequestOptions = {},
): Promise<{ ok: true; status: number; body: unknown } | { ok: false; error: WorkerIntakeError }> {
  const fetchFn = getBoundFetch(options.fetchImpl);
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const controller = new AbortController();
  let timedOut = false;

  const onExternalAbort = () => controller.abort();
  if (options.signal) {
    if (options.signal.aborted) {
      return {
        ok: false,
        error: {
          kind: "ABORTED",
          status: 0,
          code: "ABORTED",
          message: "",
          retryable: false,
          requiresReauth: false,
        },
      };
    }
    options.signal.addEventListener("abort", onExternalAbort, { once: true });
  }

  const timer =
    timeoutMs > 0
      ? globalThis.setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, timeoutMs)
      : null;

  try {
    const response = await fetchFn(url, {
      cache: "no-store",
      credentials: "same-origin",
      ...init,
      signal: controller.signal,
    });
    let body: unknown = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    if (!response.ok) {
      return { ok: false, error: classifyHttpError(response.status, body, mode) };
    }
    return { ok: true, status: response.status, body };
  } catch (cause) {
    const isAbort =
      !timedOut &&
      ((options.signal?.aborted ?? false) ||
        (cause instanceof Error && cause.name === "AbortError"));
    if (isAbort) {
      return {
        ok: false,
        error: {
          kind: "ABORTED",
          status: 0,
          code: "ABORTED",
          message: "",
          retryable: false,
          requiresReauth: false,
        },
      };
    }
    if (mode === "read") {
      return {
        ok: false,
        error: {
          kind: "LOOKUP_UNAVAILABLE",
          status: 0,
          code: timedOut ? "LOOKUP_TIMEOUT" : "NETWORK_ERROR",
          message: LOOKUP_UNAVAILABLE_MESSAGE,
          retryable: true,
          requiresReauth: false,
        },
      };
    }
    return {
      ok: false,
      error: {
        kind: "SAVE_INDETERMINATE",
        status: 0,
        code: timedOut ? "SAVE_TIMEOUT" : "NETWORK_ERROR",
        message: SAVE_INDETERMINATE_MESSAGE,
        retryable: true,
        requiresReauth: false,
      },
    };
  } finally {
    if (timer !== null) globalThis.clearTimeout(timer);
    if (options.signal) options.signal.removeEventListener("abort", onExternalAbort);
  }
}

/* ---------- 1. Lookup by CCCD (+ stale-response guard controller) ---------- */

export type WorkerLookupApiResult =
  | { ok: true; data: WorkerLookupResult; normalizedCccd: string }
  | { ok: false; error: WorkerIntakeError };

export async function lookupWorkerProfileByCccd(
  params: { nationalId: string } & RequestOptions,
): Promise<WorkerLookupApiResult> {
  const normalized = normalizeWorkerCccd12(params.nationalId);
  if (normalized === null) {
    return {
      ok: false,
      error: {
        kind: "VALIDATION",
        status: 400,
        code: "WORKER_NATIONAL_ID_INVALID",
        message: ERROR_MESSAGES.WORKER_NATIONAL_ID_INVALID,
        retryable: false,
        requiresReauth: false,
      },
    };
  }

  const res = await fetchJsonWithTimeout(
    `${WORKER_PROFILES_BASE_PATH}/lookup`,
    {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ national_id: normalized }),
    },
    "read",
    params,
  );
  if (!res.ok) return res;

  const projected =
    isRecord(res.body) && res.body.ok === true ? projectWorkerLookupResult(res.body) : null;
  if (!projected) {
    return {
      ok: false,
      error: {
        kind: "LOOKUP_UNAVAILABLE",
        status: res.status,
        code: "INVALID_LOOKUP_RESPONSE",
        message: LOOKUP_UNAVAILABLE_MESSAGE,
        retryable: true,
        requiresReauth: false,
      },
    };
  }
  return { ok: true, data: projected, normalizedCccd: normalized };
}

export type CccdLookupOutcome =
  | { kind: "matched"; data: WorkerLookupResult; normalizedCccd: string; seq: number }
  | { kind: "stale"; seq: number }
  | { kind: "invalid"; message: string }
  | { kind: "error"; error: WorkerIntakeError; seq: number };

export type CccdLookupController = {
  lookup(rawNationalId: string): Promise<CccdLookupOutcome>;
  cancel(): void;
  currentSeq(): number;
};

/**
 * Prevents out-of-order slow network responses from overwriting a newer CCCD query (AT-06):
 * aborts previous request, tracks monotonic querySeq, and validates echoed CCCD against
 * the latest requested normalized 12-digit CCCD.
 */
export function createCccdLookupController(
  options: { fetchImpl?: FetchLike; timeoutMs?: number } = {},
): CccdLookupController {
  let seq = 0;
  let activeController: AbortController | null = null;
  let latestRequestedCccd: string | null = null;

  function cancel(): void {
    seq += 1;
    latestRequestedCccd = null;
    if (activeController) {
      activeController.abort();
      activeController = null;
    }
  }

  async function lookup(rawNationalId: string): Promise<CccdLookupOutcome> {
    const normalized = normalizeWorkerCccd12(rawNationalId);
    if (normalized === null) {
      return { kind: "invalid", message: ERROR_MESSAGES.WORKER_NATIONAL_ID_INVALID };
    }
    if (activeController) {
      activeController.abort();
    }
    const controller = new AbortController();
    activeController = controller;
    seq += 1;
    const mySeq = seq;
    latestRequestedCccd = normalized;

    const result = await lookupWorkerProfileByCccd({
      nationalId: normalized,
      signal: controller.signal,
      fetchImpl: options.fetchImpl,
      timeoutMs: options.timeoutMs,
    });

    if (mySeq !== seq || controller.signal.aborted || latestRequestedCccd !== normalized) {
      return { kind: "stale", seq: mySeq };
    }
    if (!result.ok) {
      if (result.error.kind === "ABORTED") {
        return { kind: "stale", seq: mySeq };
      }
      return { kind: "error", error: result.error, seq: mySeq };
    }
    if (!lookupResultMatchesRequestedCccd(result.data, normalized)) {
      return { kind: "stale", seq: mySeq };
    }
    return {
      kind: "matched",
      data: result.data,
      normalizedCccd: normalized,
      seq: mySeq,
    };
  }

  return {
    lookup,
    cancel,
    currentSeq: () => seq,
  };
}

/* ---------- 2. Search Worker Profiles (Person Picker) ---------- */

export function buildWorkerSearchPayload(input: {
  rawText?: string;
  query?: string;
  nationalId?: string;
  code?: string;
  pageSize?: number;
  offset?: number;
}): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    page_size: input.pageSize ?? 20,
    offset: input.offset ?? 0,
  };
  if (input.nationalId) {
    payload.national_id = input.nationalId;
    return payload;
  }
  if (input.code) {
    payload.code = input.code;
    return payload;
  }
  if (input.query !== undefined) {
    payload.query = input.query;
    return payload;
  }
  const trimmed = (input.rawText ?? "").trim();
  if (trimmed === "") return payload;

  const cccd = normalizeWorkerCccd12(trimmed);
  if (cccd !== null) {
    payload.national_id = cccd;
    return payload;
  }
  if (/^(?:nld-|hrp-)/i.test(trimmed)) {
    payload.code = trimmed;
    return payload;
  }
  payload.query = trimmed;
  return payload;
}

export type WorkerSearchApiResult =
  | { ok: true; data: WorkerSearchResult }
  | { ok: false; error: WorkerIntakeError };

export async function searchWorkerProfiles(
  params: {
    rawText?: string;
    query?: string;
    nationalId?: string;
    code?: string;
    pageSize?: number;
    offset?: number;
  } & RequestOptions,
): Promise<WorkerSearchApiResult> {
  const body = buildWorkerSearchPayload(params);
  const res = await fetchJsonWithTimeout(
    `${WORKER_PROFILES_BASE_PATH}/search`,
    {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    },
    "read",
    params,
  );
  if (!res.ok) return res;
  const projected =
    isRecord(res.body) && res.body.ok === true ? projectWorkerSearchResult(res.body) : null;
  if (!projected) {
    return {
      ok: false,
      error: {
        kind: "LOOKUP_UNAVAILABLE",
        status: res.status,
        code: "INVALID_SEARCH_RESPONSE",
        message: "Không tải được danh sách người lao động. Vui lòng thử lại.",
        retryable: true,
        requiresReauth: false,
      },
    };
  }
  return { ok: true, data: projected };
}

/* ---------- 3. Get Root Worker Profile Detail ---------- */

export type WorkerProfileDetailApiResult =
  | { ok: true; profile: WorkerProfileDetail }
  | { ok: false; error: WorkerIntakeError };

export async function getWorkerProfileById(
  params: { workerId: string; includeRevisions?: boolean } & RequestOptions,
): Promise<WorkerProfileDetailApiResult> {
  const qs = params.includeRevisions ? "?include_revisions=true" : "";
  const res = await fetchJsonWithTimeout(
    `${WORKER_PROFILES_BASE_PATH}/${encodeURIComponent(params.workerId)}${qs}`,
    {
      method: "GET",
      headers: { Accept: "application/json" },
    },
    "read",
    params,
  );
  if (!res.ok) return res;
  const projected =
    isRecord(res.body) && res.body.ok === true
      ? projectWorkerProfileDetail(res.body.profile)
      : null;
  if (!projected) {
    return {
      ok: false,
      error: {
        kind: "LOOKUP_UNAVAILABLE",
        status: res.status,
        code: "INVALID_PROFILE_RESPONSE",
        message: "Không tải được hồ sơ người lao động. Vui lòng thử lại.",
        retryable: true,
        requiresReauth: false,
      },
    };
  }
  return { ok: true, profile: projected };
}

export function profileSummaryFromDetail(detail: WorkerProfileDetail): WorkerProfileSummary {
  const activeEpisodes = detail.episodes.filter(
    (episode) => episode.employment_status !== "OFF" && episode.submission_state !== "VOIDED",
  );
  return {
    worker_id: detail.worker_id,
    worker_code: detail.worker_code,
    identity_status: detail.identity_status,
    display_name: detail.display_name,
    date_of_birth: detail.date_of_birth,
    gender: detail.gender,
    phone: detail.phone,
    ...(typeof detail.phone_masked === "boolean" ? { phone_masked: detail.phone_masked } : {}),
    ...(typeof detail.pii_redacted === "boolean" ? { pii_redacted: detail.pii_redacted } : {}),
    address: detail.address,
    national_id_kind: detail.national_id_kind,
    national_id: detail.national_id,
    national_id_masked: detail.national_id_masked,
    cccd_ref: detail.cccd_ref,
    national_id_issued_at: detail.national_id_issued_at,
    national_id_issued_place: detail.national_id_issued_place,
    version: detail.version,
    cccd_locked: detail.cccd_locked,
    created_at: detail.created_at,
    updated_at: detail.updated_at,
    allowed_actions: detail.allowed_actions,
    episode_count: detail.episode_count,
    active_episodes: activeEpisodes,
    ...(detail.loan_home_candidates !== undefined
      ? { loan_home_candidates: detail.loan_home_candidates }
      : {}),
    ...(detail.active_other_projects !== undefined
      ? { active_other_projects: detail.active_other_projects }
      : {}),
  };
}

/* ---------- 4. Step 1 Create Root Worker Profile ---------- */

export type WorkerCreateApiResult =
  | { ok: true; kind: "created"; data: WorkerCreateResult }
  | { ok: true; kind: "existing_profile"; data: WorkerCreateResult }
  | { ok: false; error: WorkerIntakeError };

export async function createWorkerProfile(
  params: {
    payload: WorkerCreateProfileRequest;
    idempotencyKey: string;
  } & RequestOptions,
): Promise<WorkerCreateApiResult> {
  const res = await fetchJsonWithTimeout(
    WORKER_PROFILES_BASE_PATH,
    {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        "Idempotency-Key": params.idempotencyKey,
      },
      body: JSON.stringify(params.payload),
    },
    "mutation",
    params,
  );
  if (!res.ok) return res;
  const projected =
    isRecord(res.body) && res.body.ok === true ? projectWorkerCreateResult(res.body) : null;
  if (!projected) {
    return {
      ok: false,
      error: {
        kind: "SAVE_INDETERMINATE",
        status: res.status,
        code: "INVALID_CREATE_RESPONSE",
        message: SAVE_INDETERMINATE_MESSAGE,
        retryable: true,
        requiresReauth: false,
      },
    };
  }
  if (projected.outcome === "EXISTING_PROFILE") {
    return { ok: true, kind: "existing_profile", data: projected };
  }
  return { ok: true, kind: "created", data: projected };
}

/* ---------- 5. Step 1 Inline Intake Edit (CCCD Immutable, OCC) ---------- */

export type WorkerIntakeUpdateApiResult =
  | { ok: true; data: WorkerIntakeUpdateResult }
  | { ok: false; error: WorkerIntakeError };

export async function updateWorkerProfileIntake(
  params: {
    workerId: string;
    expectedVersion: number;
    patch: Omit<WorkerProfilePatchPayload, "national_id"> & { national_id?: string | null };
    idempotencyKey: string;
  } & RequestOptions,
): Promise<WorkerIntakeUpdateApiResult> {
  const res = await fetchJsonWithTimeout(
    `${WORKER_PROFILES_BASE_PATH}/${encodeURIComponent(params.workerId)}`,
    {
      method: "PATCH",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        "Idempotency-Key": params.idempotencyKey,
      },
      body: JSON.stringify({
        expected_version: params.expectedVersion,
        patch: params.patch,
      }),
    },
    "mutation",
    params,
  );
  if (!res.ok) return res;
  const projected =
    isRecord(res.body) && res.body.ok === true ? projectWorkerIntakeUpdateResult(res.body) : null;
  if (!projected) {
    return {
      ok: false,
      error: {
        kind: "SAVE_INDETERMINATE",
        status: res.status,
        code: "INVALID_UPDATE_RESPONSE",
        message: SAVE_INDETERMINATE_MESSAGE,
        retryable: true,
        requiresReauth: false,
      },
    };
  }
  return { ok: true, data: projected };
}

/* ---------- 6. Step 2 Attach Worker to Project ---------- */

export type WorkerAttachProjectApiResult =
  | { ok: true; kind: "attached"; data: WorkerAttachProjectResult }
  | { ok: true; kind: "existing_episode"; data: WorkerAttachProjectResult }
  | { ok: false; error: WorkerIntakeError };

export async function attachWorkerToProject(
  params: {
    workerId: string;
    payload: WorkerAttachProjectRequest;
    idempotencyKey: string;
  } & RequestOptions,
): Promise<WorkerAttachProjectApiResult> {
  const res = await fetchJsonWithTimeout(
    `${WORKER_PROFILES_BASE_PATH}/${encodeURIComponent(params.workerId)}/projects`,
    {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        "Idempotency-Key": params.idempotencyKey,
      },
      body: JSON.stringify(params.payload),
    },
    "mutation",
    params,
  );
  if (!res.ok) return res;
  const projected =
    isRecord(res.body) && res.body.ok === true
      ? projectWorkerAttachProjectResult(res.body)
      : null;
  if (!projected) {
    return {
      ok: false,
      error: {
        kind: "SAVE_INDETERMINATE",
        status: res.status,
        code: "INVALID_ATTACH_RESPONSE",
        message: SAVE_INDETERMINATE_MESSAGE,
        retryable: true,
        requiresReauth: false,
      },
    };
  }
  if (projected.outcome === "EXISTING_EPISODE") {
    return { ok: true, kind: "existing_episode", data: projected };
  }
  return { ok: true, kind: "attached", data: projected };
}

/* ---------- 7. Tab-Scoped sessionStorage Draft Persistence ---------- */

export function createEmptyStep1Form(): WorkerIntakeStep1Form {
  return {
    display_name: "",
    date_of_birth: "",
    gender: "",
    phone: "",
    address: "",
    national_id_issued_at: "",
  };
}

export function createEmptyStep2Form(
  todayIso: string,
  options: { projectId?: string; laborType?: string } = {},
): WorkerIntakeStep2Form {
  return {
    project_id: options.projectId ?? "",
    first_work_date: todayIso,
    provider_type: "",
    recruiter_id: "",
    collaborator_id: "",
    labor_type: options.laborType ?? "",
    employment_status: "ON",
    assignment_kind: "STANDARD",
    loan_home_entry_id: "",
    loan_counts_for_recruitment_kpi: true,
    general_note: "",
    bank_id: "",
    bank_name: "",
    account_number: "",
    account_holder_name: "",
    is_borrowed_id: false,
    borrowed_holder_full_name: "",
    borrowed_holder_cccd: "",
  };
}

export function createEmptyWorkerIntakeDraft(
  todayIso: string,
  options: { projectId?: string; laborType?: string } = {},
): WorkerIntakeDraftState {
  return {
    schemaVersion: WORKER_INTAKE_DRAFT_SCHEMA_VERSION,
    step: 1,
    cccdInput: "",
    createForm: createEmptyStep1Form(),
    step1IdempotencyKey: null,
    step1PayloadDigest: null,
    step1Indeterminate: false,
    step1JustCreated: false,
    selectedProfile: null,
    step2Form: createEmptyStep2Form(todayIso, options),
    step2IdempotencyKey: null,
    step2PayloadDigest: null,
    step2Indeterminate: false,
    step2TargetSubmissionState: null,
    updatedAt: new Date().toISOString(),
  };
}

function defaultSessionStorage(): StorageLike | null {
  try {
    return typeof window !== "undefined" && window.sessionStorage ? window.sessionStorage : null;
  } catch {
    return null;
  }
}

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function asNullableString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

export function loadWorkerIntakeDraft(
  todayIso: string,
  storage: StorageLike | null = defaultSessionStorage(),
): WorkerIntakeDraftState | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(WORKER_INTAKE_DRAFT_STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || parsed.schemaVersion !== WORKER_INTAKE_DRAFT_SCHEMA_VERSION) {
      return null;
    }
    const step = parsed.step === 2 ? 2 : 1;
    const rawCreate = isRecord(parsed.createForm) ? parsed.createForm : {};
    const rawGender = rawCreate.gender;
    const gender: "" | WorkerGender =
      rawGender === "MALE" || rawGender === "FEMALE" || rawGender === "OTHER" ? rawGender : "";

    const rawStep2 = isRecord(parsed.step2Form) ? parsed.step2Form : {};
    const rawProvider = rawStep2.provider_type;
    const providerType: "" | "hrp" | "vendor" | "ctv" =
      rawProvider === "hrp" || rawProvider === "vendor" || rawProvider === "ctv"
        ? rawProvider
        : "";
    const employmentStatus: "ON" | "UNCONFIRMED" =
      rawStep2.employment_status === "UNCONFIRMED" ? "UNCONFIRMED" : "ON";
    const assignmentKind: "STANDARD" | "TEMPORARY_LOAN" =
      rawStep2.assignment_kind === "TEMPORARY_LOAN" && providerType === "hrp"
        ? "TEMPORARY_LOAN"
        : "STANDARD";

    const selectedProfile =
      parsed.selectedProfile !== null && parsed.selectedProfile !== undefined
        ? projectWorkerProfileSummary(parsed.selectedProfile)
        : null;

    const rawSubState = parsed.step2TargetSubmissionState;
    const step2TargetSubmissionState: "DRAFT" | "SUBMITTED" | null =
      rawSubState === "DRAFT" || rawSubState === "SUBMITTED" ? rawSubState : null;

    return {
      schemaVersion: WORKER_INTAKE_DRAFT_SCHEMA_VERSION,
      step: step === 2 && selectedProfile === null ? 1 : step,
      cccdInput: extractCccdDigits(asString(parsed.cccdInput)),
      createForm: {
        display_name: asString(rawCreate.display_name),
        date_of_birth: asString(rawCreate.date_of_birth),
        gender,
        phone: asString(rawCreate.phone),
        address: asString(rawCreate.address),
        national_id_issued_at: asString(rawCreate.national_id_issued_at),
      },
      step1IdempotencyKey: asNullableString(parsed.step1IdempotencyKey),
      step1PayloadDigest: asNullableString(parsed.step1PayloadDigest),
      step1Indeterminate: parsed.step1Indeterminate === true,
      step1JustCreated: parsed.step1JustCreated === true && selectedProfile !== null,
      selectedProfile,
      step2Form: {
        project_id: asString(rawStep2.project_id),
        first_work_date: asString(rawStep2.first_work_date, todayIso) || todayIso,
        provider_type: providerType,
        recruiter_id: asString(rawStep2.recruiter_id),
        collaborator_id: asString(rawStep2.collaborator_id),
        labor_type: asString(rawStep2.labor_type),
        employment_status: employmentStatus,
        assignment_kind: assignmentKind,
        loan_home_entry_id: assignmentKind === "TEMPORARY_LOAN" ? asString(rawStep2.loan_home_entry_id) : "",
        loan_counts_for_recruitment_kpi:
          assignmentKind === "TEMPORARY_LOAN" && rawStep2.loan_counts_for_recruitment_kpi === false
            ? false
            : true,
        general_note: asString(rawStep2.general_note),
        bank_id: asString(rawStep2.bank_id),
        bank_name: asString(rawStep2.bank_name),
        account_number: asString(rawStep2.account_number),
        account_holder_name: asString(rawStep2.account_holder_name),
        is_borrowed_id: rawStep2.is_borrowed_id === true,
        borrowed_holder_full_name:
          rawStep2.is_borrowed_id === true ? asString(rawStep2.borrowed_holder_full_name) : "",
        borrowed_holder_cccd:
          rawStep2.is_borrowed_id === true
            ? extractCccdDigits(asString(rawStep2.borrowed_holder_cccd))
            : "",
      },
      step2IdempotencyKey: asNullableString(parsed.step2IdempotencyKey),
      step2PayloadDigest: asNullableString(parsed.step2PayloadDigest),
      step2Indeterminate: parsed.step2Indeterminate === true,
      step2TargetSubmissionState,
      updatedAt: asString(parsed.updatedAt, new Date().toISOString()),
    };
  } catch {
    return null;
  }
}

export function saveWorkerIntakeDraft(
  draft: WorkerIntakeDraftState,
  storage: StorageLike | null = defaultSessionStorage(),
): boolean {
  if (!storage) return false;
  try {
    storage.setItem(WORKER_INTAKE_DRAFT_STORAGE_KEY, JSON.stringify(draft));
    return true;
  } catch {
    return false;
  }
}

export function clearWorkerIntakeDraft(
  storage: StorageLike | null = defaultSessionStorage(),
): void {
  if (!storage) return;
  try {
    storage.removeItem(WORKER_INTAKE_DRAFT_STORAGE_KEY);
  } catch {
    // Ignore storage unavailability (e.g. restricted private mode).
  }
}

export function hasUnsavedWorkerIntakeDraft(draft: WorkerIntakeDraftState): boolean {
  if (draft.step1Indeterminate || draft.step2Indeterminate) return true;
  if (draft.cccdInput.trim().length > 0) return true;
  const f1 = draft.createForm;
  if (
    f1.display_name.trim() !== "" ||
    f1.date_of_birth.trim() !== "" ||
    f1.gender !== "" ||
    f1.phone.trim() !== "" ||
    f1.address.trim() !== "" ||
    f1.national_id_issued_at.trim() !== ""
  ) {
    return true;
  }
  if (draft.step === 2 && draft.selectedProfile !== null) {
    const f2 = draft.step2Form;
    if (
      f2.project_id !== "" ||
      f2.recruiter_id !== "" ||
      f2.collaborator_id !== "" ||
      f2.general_note.trim() !== "" ||
      f2.account_number.trim() !== "" ||
      f2.is_borrowed_id === true
    ) {
      return true;
    }
  }
  return false;
}
