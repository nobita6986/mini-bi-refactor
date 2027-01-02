import { isUuid } from "../http/direct-entry-api-guard.ts";
import {
  WORKER_REFERRAL_CODE_PATTERN,
  normalizeApplicantName,
  normalizeVietnamPhone,
} from "../portal/jobs-contract.ts";

export const WORKER_REFERRAL_SOURCE_MODES = ["DIRECT_FORM", "REFERRAL_LINK"] as const;
export type WorkerReferralSourceMode = (typeof WORKER_REFERRAL_SOURCE_MODES)[number];

export const WORKER_REFERRAL_PROGRESS_STATUSES = [
  "SUBMITTED",
  "CONTACTING",
  "HIRED",
  "NOT_ELIGIBLE",
] as const;
export type WorkerReferralProgressStatus =
  (typeof WORKER_REFERRAL_PROGRESS_STATUSES)[number];

export const WORKER_REFERRAL_JSON_MAX_BYTES = 16 * 1024;
export const WORKER_REFERRAL_IDEMPOTENCY_PATTERN = /^[A-Za-z0-9._:-]{16,128}$/;

const CONTROL_CHARS_SINGLE_LINE_RE = /[\x00-\x1F\x7F]/;
const CONTROL_CHARS_MULTILINE_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/;

export type WorkerReferralErrorCode =
  | "NOT_FOUND"
  | "UNAUTHENTICATED"
  | "ACTOR_DISABLED"
  | "WORKER_FORBIDDEN"
  | "CSRF_REJECTED"
  | "CLIENT_AUTHORITY_FIELD_FORBIDDEN"
  | "WORKER_REFERRAL_FORBIDDEN"
  | "WORKER_REFERRAL_SELF_FORBIDDEN"
  | "WORKER_REFERRAL_DUPLICATE_ACTIVE"
  | "WORKER_REFERRAL_IDEMPOTENCY_INVALID"
  | "WORKER_REFERRAL_IDEMPOTENCY_CONFLICT"
  | "WORKER_REFERRAL_INVALID_INPUT"
  | "WORKER_REFERRAL_BODY_TOO_LARGE"
  | "WORKER_REFERRAL_UNAVAILABLE";

export type WorkerReferralCounts = {
  total: number;
  submitted: number;
  contacting: number;
  hired: number;
  not_eligible: number;
};

export type WorkerReferralItem = {
  referral_id: string;
  source_mode: WorkerReferralSourceMode;
  candidate_name: string;
  candidate_phone_masked: string;
  brief_id: string | null;
  job_title: string | null;
  project_id: string | null;
  project_name: string | null;
  progress_status: WorkerReferralProgressStatus;
  note: string | null;
  created_at: string;
  updated_at: string;
};

export type WorkerReferralActiveJob = {
  brief_id: string;
  public_slug: string;
  job_title: string;
  project_id: string;
  project_name: string;
};

export type WorkerReferralsRpcPayload = {
  worker_account_id: string;
  referral_code: string;
  counts: WorkerReferralCounts;
  total: number;
  limit: number;
  offset: number;
  items: WorkerReferralItem[];
  active_jobs: WorkerReferralActiveJob[];
};

export type WorkerReferralsApiPayload = WorkerReferralsRpcPayload & {
  share_base_url: string;
};

export type WorkerReferralBiItem = {
  referral_id: string;
  crm_contact_id: string | null;
  crm_care_cycle_id: string | null;
  application_id: string | null;
  referred_by_worker_account_id: string;
  referred_by_worker_id: string | null;
  referred_by_worker_name: string;
  referred_by_worker_code: string | null;
  referred_by_account_origin?: string | null;
  referred_by_registration_phone?: string | null;
  referred_by_login_username?: string | null;
  referred_by_cccd_masked?: string | null;
  referred_by_cccd_last4?: string | null;
  referral_code_used: string;
  candidate_name: string;
  candidate_phone_masked: string;
  source_mode: WorkerReferralSourceMode;
  brief_id: string | null;
  project_id: string | null;
  project_name: string | null;
  job_title: string | null;
  progress_status: WorkerReferralProgressStatus;
  note: string | null;
  created_at: string;
  updated_at: string;
};

export type WorkerReferralsBiListPayload = {
  total: number;
  limit: number;
  offset: number;
  counts: WorkerReferralCounts;
  items: WorkerReferralBiItem[];
};

export type ParseResult<T> =
  | { ok: true; value: T }
  | { ok: false; code: WorkerReferralErrorCode };

export function workerReferralHttpStatus(code: WorkerReferralErrorCode): number {
  switch (code) {
    case "UNAUTHENTICATED":
      return 401;
    case "ACTOR_DISABLED":
    case "WORKER_FORBIDDEN":
    case "CSRF_REJECTED":
    case "WORKER_REFERRAL_FORBIDDEN":
      return 403;
    case "NOT_FOUND":
      return 404;
    case "WORKER_REFERRAL_DUPLICATE_ACTIVE":
    case "WORKER_REFERRAL_IDEMPOTENCY_CONFLICT":
      return 409;
    case "WORKER_REFERRAL_BODY_TOO_LARGE":
      return 413;
    case "WORKER_REFERRAL_SELF_FORBIDDEN":
    case "WORKER_REFERRAL_INVALID_INPUT":
      return 422;
    case "WORKER_REFERRAL_UNAVAILABLE":
      return 503;
    default:
      return 400;
  }
}

export function workerReferralErrorMessage(code: WorkerReferralErrorCode): string {
  switch (code) {
    case "NOT_FOUND":
      return "Tính năng hiện đang tắt.";
    case "UNAUTHENTICATED":
      return "Vui lòng đăng nhập để tiếp tục.";
    case "ACTOR_DISABLED":
      return "Tài khoản đã bị khóa hoặc chưa kích hoạt.";
    case "WORKER_FORBIDDEN":
      return "Chỉ tài khoản người lao động mới được truy cập API này.";
    case "CSRF_REJECTED":
      return "Yêu cầu không hợp lệ (Origin không khớp).";
    case "CLIENT_AUTHORITY_FIELD_FORBIDDEN":
      return "Không được gửi trường phân quyền từ phía client.";
    case "WORKER_REFERRAL_FORBIDDEN":
      return "Bạn không có quyền xem danh sách giới thiệu NLĐ.";
    case "WORKER_REFERRAL_SELF_FORBIDDEN":
      return "Không thể tự giới thiệu số điện thoại của chính bạn.";
    case "WORKER_REFERRAL_DUPLICATE_ACTIVE":
      return "Bạn đã giới thiệu số điện thoại này trong vòng 30 ngày gần đây.";
    case "WORKER_REFERRAL_IDEMPOTENCY_INVALID":
      return "Mã Idempotency-Key không hợp lệ (16–128 ký tự).";
    case "WORKER_REFERRAL_IDEMPOTENCY_CONFLICT":
      return "Mã Idempotency-Key đã được sử dụng với nội dung khác.";
    case "WORKER_REFERRAL_BODY_TOO_LARGE":
      return "Dữ liệu gửi lên vượt quá kích thước cho phép.";
    case "WORKER_REFERRAL_UNAVAILABLE":
      return "Hệ thống giới thiệu tạm thời bận. Vui lòng thử lại sau.";
    default:
      return "Thông tin giới thiệu không hợp lệ. Vui lòng kiểm tra Họ tên và Số điện thoại.";
  }
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function isWorkerReferralSourceMode(value: unknown): value is WorkerReferralSourceMode {
  return (
    typeof value === "string" && (WORKER_REFERRAL_SOURCE_MODES as readonly string[]).includes(value)
  );
}

export function isWorkerReferralProgressStatus(
  value: unknown,
): value is WorkerReferralProgressStatus {
  return (
    typeof value === "string" &&
    (WORKER_REFERRAL_PROGRESS_STATUSES as readonly string[]).includes(value)
  );
}

function parseBoundedInt(
  raw: string | null,
  fallback: number,
  min: number,
  max: number,
): number | null {
  if (raw === null || raw.trim() === "") return fallback;
  if (!/^\d+$/.test(raw.trim())) return null;
  const parsed = Number(raw.trim());
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) return null;
  return parsed;
}

export function parseWorkerReferralsListQuery(url: URL): ParseResult<{
  limit: number;
  offset: number;
}> {
  const allowed = new Set(["limit", "offset"]);
  for (const key of url.searchParams.keys()) {
    if (!allowed.has(key) || url.searchParams.getAll(key).length !== 1) {
      return { ok: false, code: "WORKER_REFERRAL_INVALID_INPUT" };
    }
  }
  const limit = parseBoundedInt(url.searchParams.get("limit"), 30, 1, 100);
  const offset = parseBoundedInt(url.searchParams.get("offset"), 0, 0, 100_000);
  if (limit === null || offset === null) {
    return { ok: false, code: "WORKER_REFERRAL_INVALID_INPUT" };
  }
  return { ok: true, value: { limit, offset } };
}

export function parseWorkerCreateReferralBody(
  raw: unknown,
  headerIdempotencyKey: string | null,
): ParseResult<{
  candidate_name: string;
  candidate_phone: string;
  brief_id: string | null;
  note: string | null;
  idempotency_key: string;
}> {
  if (!isPlainObject(raw)) {
    return { ok: false, code: "WORKER_REFERRAL_INVALID_INPUT" };
  }
  const allowed = new Set([
    "candidate_name",
    "candidate_phone",
    "brief_id",
    "note",
    "idempotency_key",
  ]);
  for (const key of Object.keys(raw)) {
    if (!allowed.has(key)) {
      return { ok: false, code: "WORKER_REFERRAL_INVALID_INPUT" };
    }
  }

  if (raw.idempotency_key !== undefined && raw.idempotency_key !== null && typeof raw.idempotency_key !== "string") {
    return { ok: false, code: "WORKER_REFERRAL_IDEMPOTENCY_INVALID" };
  }
  const h = typeof headerIdempotencyKey === "string" ? headerIdempotencyKey.trim() : "";
  const b = typeof raw.idempotency_key === "string" ? raw.idempotency_key.trim() : "";
  if (h && b && h !== b) {
    return { ok: false, code: "WORKER_REFERRAL_IDEMPOTENCY_INVALID" };
  }
  const idempotencyKey = h || b;
  if (!WORKER_REFERRAL_IDEMPOTENCY_PATTERN.test(idempotencyKey)) {
    return { ok: false, code: "WORKER_REFERRAL_IDEMPOTENCY_INVALID" };
  }

  if (typeof raw.candidate_name !== "string" || typeof raw.candidate_phone !== "string") {
    return { ok: false, code: "WORKER_REFERRAL_INVALID_INPUT" };
  }
  const candidateName = normalizeApplicantName(raw.candidate_name);
  const candidatePhone = normalizeVietnamPhone(raw.candidate_phone);
  if (!candidateName || !candidatePhone) {
    return { ok: false, code: "WORKER_REFERRAL_INVALID_INPUT" };
  }

  let briefId: string | null = null;
  if (raw.brief_id !== undefined && raw.brief_id !== null) {
    if (typeof raw.brief_id !== "string") {
      return { ok: false, code: "WORKER_REFERRAL_INVALID_INPUT" };
    }
    const trimmed = raw.brief_id.trim();
    if (trimmed !== "") {
      if (!isUuid(trimmed)) {
        return { ok: false, code: "WORKER_REFERRAL_INVALID_INPUT" };
      }
      briefId = trimmed.toLowerCase();
    }
  }

  let note: string | null = null;
  if (raw.note !== undefined && raw.note !== null) {
    if (typeof raw.note !== "string") {
      return { ok: false, code: "WORKER_REFERRAL_INVALID_INPUT" };
    }
    const normalized = raw.note.replace(/\r\n?/g, "\n").trim();
    if (normalized.length > 1000 || CONTROL_CHARS_MULTILINE_RE.test(normalized)) {
      return { ok: false, code: "WORKER_REFERRAL_INVALID_INPUT" };
    }
    note = normalized === "" ? null : normalized;
  }

  return {
    ok: true,
    value: {
      candidate_name: candidateName,
      candidate_phone: candidatePhone,
      brief_id: briefId,
      note,
      idempotency_key: idempotencyKey,
    },
  };
}

export function parseBiReferralsListQuery(url: URL): ParseResult<{
  status: WorkerReferralProgressStatus | null;
  source_mode: WorkerReferralSourceMode | null;
  project_id: string | null;
  search: string | null;
  limit: number;
  offset: number;
}> {
  const allowed = new Set(["status", "source_mode", "project_id", "search", "limit", "offset"]);
  for (const key of url.searchParams.keys()) {
    if (!allowed.has(key) || url.searchParams.getAll(key).length !== 1) {
      return { ok: false, code: "WORKER_REFERRAL_INVALID_INPUT" };
    }
  }

  const rawStatus = url.searchParams.get("status")?.trim().toUpperCase() ?? "";
  let status: WorkerReferralProgressStatus | null = null;
  if (rawStatus !== "") {
    if (!isWorkerReferralProgressStatus(rawStatus)) {
      return { ok: false, code: "WORKER_REFERRAL_INVALID_INPUT" };
    }
    status = rawStatus;
  }

  const rawSourceMode = url.searchParams.get("source_mode")?.trim().toUpperCase() ?? "";
  let sourceMode: WorkerReferralSourceMode | null = null;
  if (rawSourceMode !== "") {
    if (!isWorkerReferralSourceMode(rawSourceMode)) {
      return { ok: false, code: "WORKER_REFERRAL_INVALID_INPUT" };
    }
    sourceMode = rawSourceMode;
  }

  const rawProjectId = url.searchParams.get("project_id");
  let projectId: string | null = null;
  if (rawProjectId !== null && rawProjectId.trim() !== "") {
    if (CONTROL_CHARS_SINGLE_LINE_RE.test(rawProjectId) || rawProjectId.trim().length > 120) {
      return { ok: false, code: "WORKER_REFERRAL_INVALID_INPUT" };
    }
    projectId = rawProjectId.trim();
  }

  const rawSearch = url.searchParams.get("search");
  let search: string | null = null;
  if (rawSearch !== null && rawSearch.trim() !== "") {
    if (CONTROL_CHARS_SINGLE_LINE_RE.test(rawSearch) || rawSearch.trim().length > 120) {
      return { ok: false, code: "WORKER_REFERRAL_INVALID_INPUT" };
    }
    search = rawSearch.trim();
  }

  const limit = parseBoundedInt(url.searchParams.get("limit"), 30, 1, 100);
  const offset = parseBoundedInt(url.searchParams.get("offset"), 0, 0, 100_000);
  if (limit === null || offset === null) {
    return { ok: false, code: "WORKER_REFERRAL_INVALID_INPUT" };
  }

  return {
    ok: true,
    value: {
      status,
      source_mode: sourceMode,
      project_id: projectId,
      search,
      limit,
      offset,
    },
  };
}

// Strict projectors verifying SQL RPC output shape 1:1

function readInt(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function readNullableString(value: unknown): string | null | undefined {
  if (value === null) return null;
  return typeof value === "string" ? value : undefined;
}

export function projectWorkerReferralCounts(raw: unknown): WorkerReferralCounts | null {
  if (!isPlainObject(raw)) return null;
  const total = readInt(raw.total);
  const submitted = readInt(raw.submitted);
  const contacting = readInt(raw.contacting);
  const hired = readInt(raw.hired);
  const not_eligible = readInt(raw.not_eligible);
  if (
    total === null ||
    submitted === null ||
    contacting === null ||
    hired === null ||
    not_eligible === null
  ) {
    return null;
  }
  return { total, submitted, contacting, hired, not_eligible };
}

export function projectWorkerReferralItem(raw: unknown): WorkerReferralItem | null {
  if (!isPlainObject(raw)) return null;
  const brief_id = readNullableString(raw.brief_id);
  const job_title = readNullableString(raw.job_title);
  const project_id = readNullableString(raw.project_id);
  const project_name = readNullableString(raw.project_name);
  const note = readNullableString(raw.note);
  if (
    !isUuid(raw.referral_id) ||
    !isWorkerReferralSourceMode(raw.source_mode) ||
    typeof raw.candidate_name !== "string" ||
    typeof raw.candidate_phone_masked !== "string" ||
    brief_id === undefined ||
    job_title === undefined ||
    project_id === undefined ||
    project_name === undefined ||
    !isWorkerReferralProgressStatus(raw.progress_status) ||
    note === undefined ||
    typeof raw.created_at !== "string" ||
    typeof raw.updated_at !== "string"
  ) {
    return null;
  }
  return {
    referral_id: raw.referral_id,
    source_mode: raw.source_mode,
    candidate_name: raw.candidate_name,
    candidate_phone_masked: raw.candidate_phone_masked,
    brief_id,
    job_title,
    project_id,
    project_name,
    progress_status: raw.progress_status,
    note,
    created_at: raw.created_at,
    updated_at: raw.updated_at,
  };
}

export function projectWorkerReferralsRpcPayload(raw: unknown): WorkerReferralsRpcPayload | null {
  if (!isPlainObject(raw)) return null;
  const counts = projectWorkerReferralCounts(raw.counts);
  const total = readInt(raw.total);
  const limit = readInt(raw.limit);
  const offset = readInt(raw.offset);
  if (
    !isUuid(raw.worker_account_id) ||
    typeof raw.referral_code !== "string" ||
    !WORKER_REFERRAL_CODE_PATTERN.test(raw.referral_code) ||
    !counts ||
    total === null ||
    limit === null ||
    offset === null ||
    !Array.isArray(raw.items) ||
    !Array.isArray(raw.active_jobs)
  ) {
    return null;
  }

  const items: WorkerReferralItem[] = [];
  for (const item of raw.items) {
    const projected = projectWorkerReferralItem(item);
    if (!projected) return null;
    items.push(projected);
  }

  const active_jobs: WorkerReferralActiveJob[] = [];
  for (const job of raw.active_jobs) {
    if (
      !isPlainObject(job) ||
      !isUuid(job.brief_id) ||
      typeof job.public_slug !== "string" ||
      typeof job.job_title !== "string" ||
      typeof job.project_id !== "string" ||
      typeof job.project_name !== "string"
    ) {
      return null;
    }
    active_jobs.push({
      brief_id: job.brief_id,
      public_slug: job.public_slug,
      job_title: job.job_title,
      project_id: job.project_id,
      project_name: job.project_name,
    });
  }

  return {
    worker_account_id: raw.worker_account_id,
    referral_code: raw.referral_code,
    counts,
    total,
    limit,
    offset,
    items,
    active_jobs,
  };
}

export function projectWorkerReferralBiItem(raw: unknown): WorkerReferralBiItem | null {
  if (!isPlainObject(raw)) return null;
  const crm_contact_id = readNullableString(raw.crm_contact_id);
  const crm_care_cycle_id = readNullableString(raw.crm_care_cycle_id);
  const application_id = readNullableString(raw.application_id);
  const referred_by_worker_id = readNullableString(raw.referred_by_worker_id);
  const referred_by_worker_code = readNullableString(raw.referred_by_worker_code);
  const referred_by_account_origin =
    raw.referred_by_account_origin !== undefined
      ? readNullableString(raw.referred_by_account_origin)
      : undefined;
  const referred_by_registration_phone =
    raw.referred_by_registration_phone !== undefined
      ? readNullableString(raw.referred_by_registration_phone)
      : undefined;
  const referred_by_login_username =
    raw.referred_by_login_username !== undefined
      ? readNullableString(raw.referred_by_login_username)
      : undefined;
  const referred_by_cccd_masked =
    raw.referred_by_cccd_masked !== undefined
      ? readNullableString(raw.referred_by_cccd_masked)
      : undefined;
  const referred_by_cccd_last4 =
    raw.referred_by_cccd_last4 !== undefined
      ? readNullableString(raw.referred_by_cccd_last4)
      : undefined;
  const brief_id = readNullableString(raw.brief_id);
  const project_id = readNullableString(raw.project_id);
  const project_name = readNullableString(raw.project_name);
  const job_title = readNullableString(raw.job_title);
  const note = readNullableString(raw.note);
  if (
    !isUuid(raw.referral_id) ||
    crm_contact_id === undefined ||
    crm_care_cycle_id === undefined ||
    application_id === undefined ||
    !isUuid(raw.referred_by_worker_account_id) ||
    referred_by_worker_id === undefined ||
    typeof raw.referred_by_worker_name !== "string" ||
    referred_by_worker_code === undefined ||
    (raw.referred_by_account_origin !== undefined && referred_by_account_origin === undefined) ||
    (raw.referred_by_registration_phone !== undefined &&
      referred_by_registration_phone === undefined) ||
    (raw.referred_by_login_username !== undefined && referred_by_login_username === undefined) ||
    (raw.referred_by_cccd_masked !== undefined && referred_by_cccd_masked === undefined) ||
    (raw.referred_by_cccd_last4 !== undefined && referred_by_cccd_last4 === undefined) ||
    typeof raw.referral_code_used !== "string" ||
    typeof raw.candidate_name !== "string" ||
    typeof raw.candidate_phone_masked !== "string" ||
    !isWorkerReferralSourceMode(raw.source_mode) ||
    brief_id === undefined ||
    project_id === undefined ||
    project_name === undefined ||
    job_title === undefined ||
    !isWorkerReferralProgressStatus(raw.progress_status) ||
    note === undefined ||
    typeof raw.created_at !== "string" ||
    typeof raw.updated_at !== "string"
  ) {
    return null;
  }
  return {
    referral_id: raw.referral_id,
    crm_contact_id,
    crm_care_cycle_id,
    application_id,
    referred_by_worker_account_id: raw.referred_by_worker_account_id,
    referred_by_worker_id,
    referred_by_worker_name: raw.referred_by_worker_name,
    referred_by_worker_code,
    ...(raw.referred_by_account_origin !== undefined
      ? { referred_by_account_origin: referred_by_account_origin as string | null }
      : {}),
    ...(raw.referred_by_registration_phone !== undefined
      ? { referred_by_registration_phone: referred_by_registration_phone as string | null }
      : {}),
    ...(raw.referred_by_login_username !== undefined
      ? { referred_by_login_username: referred_by_login_username as string | null }
      : {}),
    ...(raw.referred_by_cccd_masked !== undefined
      ? { referred_by_cccd_masked: referred_by_cccd_masked as string | null }
      : {}),
    ...(raw.referred_by_cccd_last4 !== undefined
      ? { referred_by_cccd_last4: referred_by_cccd_last4 as string | null }
      : {}),
    referral_code_used: raw.referral_code_used,
    candidate_name: raw.candidate_name,
    candidate_phone_masked: raw.candidate_phone_masked,
    source_mode: raw.source_mode,
    brief_id,
    project_id,
    project_name,
    job_title,
    progress_status: raw.progress_status,
    note,
    created_at: raw.created_at,
    updated_at: raw.updated_at,
  };
}

export function projectWorkerReferralsBiListPayload(
  raw: unknown,
): WorkerReferralsBiListPayload | null {
  if (!isPlainObject(raw)) return null;
  const counts = projectWorkerReferralCounts(raw.counts);
  const total = readInt(raw.total);
  const limit = readInt(raw.limit);
  const offset = readInt(raw.offset);
  if (total === null || limit === null || offset === null || !counts || !Array.isArray(raw.items)) {
    return null;
  }
  const items: WorkerReferralBiItem[] = [];
  for (const item of raw.items) {
    const projected = projectWorkerReferralBiItem(item);
    if (!projected) return null;
    items.push(projected);
  }
  return { total, limit, offset, counts, items };
}
