import { isUuid } from "../http/direct-entry-api-guard.ts";

export const WORKER_COMPLAINT_CREATE_CATEGORIES = [
  "ATTENDANCE",
  "PAYROLL_ADVANCE",
  "PROJECT_MANAGER",
  "WORKPLACE_ENVIRONMENT",
] as const;
export type WorkerComplaintCreateCategory =
  (typeof WORKER_COMPLAINT_CREATE_CATEGORIES)[number];

export const WORKER_COMPLAINT_CATEGORIES = [
  ...WORKER_COMPLAINT_CREATE_CATEGORIES,
  "OTHER",
] as const;
export type WorkerComplaintCategory = (typeof WORKER_COMPLAINT_CATEGORIES)[number];

export const WORKER_COMPLAINT_ROUTING_TIERS = [
  "PROJECT_AND_HR",
  "HR_BOD_ONLY",
] as const;
export type WorkerComplaintRoutingTier = (typeof WORKER_COMPLAINT_ROUTING_TIERS)[number];

export const WORKER_COMPLAINT_STATUSES = [
  "OPEN",
  "IN_PROGRESS",
  "RESOLVED",
  "REJECTED",
] as const;
export type WorkerComplaintStatus = (typeof WORKER_COMPLAINT_STATUSES)[number];

export const WORKER_COMPLAINT_MESSAGE_SENDER_KINDS = ["WORKER", "STAFF"] as const;
export type WorkerComplaintMessageSenderKind =
  (typeof WORKER_COMPLAINT_MESSAGE_SENDER_KINDS)[number];

export const WORKER_COMPLAINT_MESSAGE_VISIBILITIES = [
  "PUBLIC",
  "INTERNAL_ONLY",
] as const;
export type WorkerComplaintMessageVisibility =
  (typeof WORKER_COMPLAINT_MESSAGE_VISIBILITIES)[number];

export const WORKER_COMPLAINT_QUALITY_VERDICTS = [
  "VALID",
  "PARTIALLY_VALID",
  "UNFOUNDED",
  "SPAM_DUPLICATE",
] as const;
export type WorkerComplaintQualityVerdict =
  (typeof WORKER_COMPLAINT_QUALITY_VERDICTS)[number];

export const WORKER_COMPLAINT_QUALITY_VERDICT_FILTERS = [
  ...WORKER_COMPLAINT_QUALITY_VERDICTS,
  "UNRATED",
] as const;
export type WorkerComplaintQualityVerdictFilter =
  (typeof WORKER_COMPLAINT_QUALITY_VERDICT_FILTERS)[number];

export const WORKER_COMPLAINT_CLOSED_BY_ROLE_KINDS = ["PM", "HR_BOD"] as const;
export type WorkerComplaintClosedByRoleKind =
  (typeof WORKER_COMPLAINT_CLOSED_BY_ROLE_KINDS)[number];

export const WORKER_COMPLAINT_CLEAR_UUID_SENTINEL =
  "00000000-0000-0000-0000-000000000000";

export const WORKER_COMPLAINT_MULTIPART_MAX_BYTES = 32 * 1024 * 1024;
export const WORKER_COMPLAINT_MAX_PHOTOS = 10;
export const WORKER_COMPLAINT_PHOTO_MAX_BYTES = 10 * 1024 * 1024;
export const WORKER_COMPLAINT_JSON_MAX_BYTES = 32 * 1024;
export const WORKER_COMPLAINT_IDEMPOTENCY_PATTERN = /^[A-Za-z0-9._:-]{16,128}$/;

const CONTROL_CHARS_SINGLE_LINE_RE = /[\x00-\x1F\x7F]/;
const CONTROL_CHARS_MULTILINE_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/;

export type WorkerComplaintErrorCode =
  | "NOT_FOUND"
  | "UNAUTHENTICATED"
  | "ACTOR_DISABLED"
  | "WORKER_FORBIDDEN"
  | "CSRF_REJECTED"
  | "CLIENT_AUTHORITY_FIELD_FORBIDDEN"
  | "WORKER_COMPLAINT_FORBIDDEN"
  | "WORKER_COMPLAINT_NOT_FOUND"
  | "WORKER_COMPLAINT_PHOTO_NOT_FOUND"
  | "WORKER_COMPLAINT_CLOSED"
  | "WORKER_COMPLAINT_APPEAL_NOT_ALLOWED"
  | "WORKER_COMPLAINT_ENTRY_INVALID"
  | "WORKER_COMPLAINT_TOO_MANY_PHOTOS"
  | "WORKER_COMPLAINT_PHOTO_INVALID"
  | "WORKER_COMPLAINT_IDEMPOTENCY_INVALID"
  | "WORKER_COMPLAINT_IDEMPOTENCY_CONFLICT"
  | "WORKER_COMPLAINT_VERSION_CONFLICT"
  | "WORKER_COMPLAINT_INVALID_INPUT"
  | "WORKER_COMPLAINT_BODY_TOO_LARGE"
  | "WORKER_COMPLAINT_STORAGE_UNAVAILABLE"
  | "WORKER_COMPLAINT_UNAVAILABLE";

export type WorkerComplaintCounts = {
  total: number;
  open: number;
  in_progress: number;
  resolved: number;
  rejected: number;
  appealed?: number;
  unassigned?: number;
};

export type WorkerComplaintContact = {
  display_name: string;
  role_label: string;
  phone: string | null;
  app_user_id?: string | null;
};

export type WorkerComplaintBiStaffOption = {
  app_user_id: string;
  display_name: string;
  role_label: string;
  is_hr_bod: boolean;
  managed_project_ids: string[];
};

export type WorkerComplaintEpisodeOption = {
  entry_id: string;
  employee_code: string;
  project_id: string;
  project_name: string;
  first_work_date: string;
  employment_status: string;
};

export type WorkerComplaintListItem = {
  complaint_id: string;
  complaint_code: string;
  category: WorkerComplaintCategory;
  is_confidential_to_pm: boolean;
  routing_tier: WorkerComplaintRoutingTier;
  title: string;
  status: WorkerComplaintStatus;
  entry_id: string | null;
  project_id: string | null;
  project_name: string | null;
  photo_count: number;
  message_count: number;
  resolution_summary: string | null;
  assigned_handler_name?: string | null;
  appealed_at?: string | null;
  appeal_count?: number;
  can_appeal?: boolean;
  version: number;
  created_at: string;
  updated_at: string;
  resolved_at: string | null;
};

export type WorkerComplaintPhoto = {
  photo_id: string;
  sort_order: number;
  mime_type: "image/jpeg" | "image/png" | "image/webp";
  size_bytes: number;
  url: string;
  created_at: string;
};

export type WorkerComplaintMessage = {
  message_id: string;
  sender_kind: WorkerComplaintMessageSenderKind;
  sender_display_label: string;
  sender_role_label?: string | null;
  sender_phone?: string | null;
  visibility: WorkerComplaintMessageVisibility;
  body: string;
  created_at: string;
};

export type WorkerComplaintDetail = {
  complaint_id: string;
  complaint_code: string;
  category: WorkerComplaintCategory;
  is_confidential_to_pm: boolean;
  routing_tier: WorkerComplaintRoutingTier;
  title: string;
  description: string;
  status: WorkerComplaintStatus;
  entry_id: string | null;
  project_id: string | null;
  project_name: string | null;
  resolution_summary: string | null;
  hotline_phone?: string;
  hotline_tel?: string;
  recipients_summary?: string;
  project_managers?: WorkerComplaintContact[];
  assigned_handler?: WorkerComplaintContact | null;
  resolved_by_handler?: WorkerComplaintContact | null;
  can_appeal?: boolean;
  appeal_count?: number;
  appealed_at?: string | null;
  appeal_reason?: string | null;
  version: number;
  created_at: string;
  updated_at: string;
  resolved_at: string | null;
  photos: WorkerComplaintPhoto[];
  messages: WorkerComplaintMessage[];
};

export type WorkerComplaintsListPayload = {
  worker_account_id: string;
  total: number;
  limit: number;
  offset: number;
  counts: WorkerComplaintCounts;
  items: WorkerComplaintListItem[];
  episodes: WorkerComplaintEpisodeOption[];
};

export type WorkerComplaintBiAccess = {
  can_view: boolean;
  can_manage: boolean;
  can_view_hr_bod_only: boolean;
  can_escalate_to_hr_bod: boolean;
  can_view_referrals?: boolean;
  managed_project_ids: string[];
};

export type WorkerComplaintBiListItem = WorkerComplaintListItem & {
  worker_account_id: string;
  worker_id: string | null;
  worker_display_name: string;
  worker_code: string | null;
  cccd_masked: string | null;
  internal_message_count: number;
  assigned_app_user_id: string | null;
  resolved_by_name?: string | null;
  closed_by_role_kind?: WorkerComplaintClosedByRoleKind | null;
  project_manager_names?: string[];
  quality_verdict?: WorkerComplaintQualityVerdict | null;
  quality_verdict_note?: string | null;
  target_pm_app_user_id?: string | null;
  target_pm_display_name?: string | null;
};

export type WorkerComplaintBiMessage = WorkerComplaintMessage & {
  sender_app_user_id: string | null;
};

export type WorkerComplaintBiDetail = Omit<WorkerComplaintDetail, "messages"> & {
  worker_account_id: string;
  worker_id: string | null;
  worker_display_name: string;
  worker_code: string | null;
  cccd_masked: string | null;
  assigned_app_user_id: string | null;
  resolved_by_app_user_id: string | null;
  closed_by_role_kind?: WorkerComplaintClosedByRoleKind | null;
  escalated_at: string | null;
  quality_verdict?: WorkerComplaintQualityVerdict | null;
  quality_verdict_note?: string | null;
  quality_verdict_by_app_user_id?: string | null;
  quality_verdict_by_name?: string | null;
  quality_verdict_at?: string | null;
  target_pm_app_user_id?: string | null;
  target_pm_display_name?: string | null;
  can_escalate_to_hr_bod: boolean;
  can_update_status: boolean;
  can_claim?: boolean;
  can_reassign?: boolean;
  can_set_quality_verdict?: boolean;
  messages: WorkerComplaintBiMessage[];
};

export type WorkerComplaintBiListPayload = {
  total: number;
  limit: number;
  offset: number;
  counts: WorkerComplaintCounts;
  items: WorkerComplaintBiListItem[];
  assignable_staff?: WorkerComplaintBiStaffOption[];
  access: WorkerComplaintBiAccess;
};

export type WorkerComplaintAnalyticsSummary = {
  total: number;
  open: number;
  in_progress: number;
  resolved: number;
  rejected: number;
  hr_bod_only: number;
  appealed: number;
  unassigned: number;
  verdict_valid: number;
  verdict_partially_valid: number;
  verdict_unfounded: number;
  verdict_spam_duplicate: number;
  verdict_unrated: number;
  valid_rate_pct: number | null;
  unfounded_or_spam_rate_pct: number | null;
  avg_resolution_hours: number | null;
};

export type WorkerComplaintAnalyticsProjectRow = {
  project_id: string | null;
  project_name: string;
  total: number;
  open: number;
  in_progress: number;
  resolved: number;
  rejected: number;
  attendance: number;
  payroll_advance: number;
  workplace_environment: number;
  project_manager: number;
  other: number;
  appealed: number;
  verdict_valid: number;
  verdict_partially_valid: number;
  verdict_unfounded: number;
  verdict_spam_duplicate: number;
  verdict_unrated: number;
  valid_rate_pct: number | null;
};

export type WorkerComplaintAnalyticsPmRow = {
  pm_app_user_id: string;
  pm_display_name: string;
  pm_phone: string | null;
  managed_project_ids: string[];
  managed_project_names: string[];
  direct_pm_complaints: number;
  total_project_complaints: number;
  appealed_complaints: number;
  verdict_valid: number;
  verdict_partially_valid: number;
  verdict_unfounded: number;
  verdict_spam_duplicate: number;
  handled_count: number;
  avg_resolution_hours: number | null;
};

export type WorkerComplaintAnalyticsWorkerRow = {
  worker_account_id: string;
  worker_id: string | null;
  worker_display_name: string;
  worker_code: string | null;
  cccd_masked: string | null;
  total: number;
  appealed: number;
  verdict_valid: number;
  verdict_partially_valid: number;
  verdict_unfounded: number;
  verdict_spam_duplicate: number;
  verdict_unrated: number;
  valid_rate_pct: number | null;
  unfounded_or_spam_rate_pct: number | null;
  last_complaint_at: string;
};

export type WorkerComplaintAnalyticsPayload = {
  range: {
    from_date: string | null;
    to_date: string | null;
  };
  summary: WorkerComplaintAnalyticsSummary;
  project_matrix: WorkerComplaintAnalyticsProjectRow[];
  pm_scorecard: WorkerComplaintAnalyticsPmRow[];
  worker_quality: WorkerComplaintAnalyticsWorkerRow[];
  assignable_staff: WorkerComplaintBiStaffOption[];
};

export type WorkerComplaintPhotoMeta = {
  photo_id: string;
  complaint_id: string;
  storage_bucket: string;
  storage_key: string;
  mime_type: "image/jpeg" | "image/png" | "image/webp";
  size_bytes: number;
  sha256: string;
};

export type ParseResult<T> =
  | { ok: true; value: T }
  | { ok: false; code: WorkerComplaintErrorCode };

export function workerComplaintHttpStatus(code: WorkerComplaintErrorCode): number {
  switch (code) {
    case "UNAUTHENTICATED":
      return 401;
    case "ACTOR_DISABLED":
    case "WORKER_FORBIDDEN":
    case "CSRF_REJECTED":
    case "WORKER_COMPLAINT_FORBIDDEN":
      return 403;
    case "NOT_FOUND":
    case "WORKER_COMPLAINT_NOT_FOUND":
    case "WORKER_COMPLAINT_PHOTO_NOT_FOUND":
      return 404;
    case "WORKER_COMPLAINT_CLOSED":
    case "WORKER_COMPLAINT_APPEAL_NOT_ALLOWED":
    case "WORKER_COMPLAINT_IDEMPOTENCY_CONFLICT":
    case "WORKER_COMPLAINT_VERSION_CONFLICT":
      return 409;
    case "WORKER_COMPLAINT_BODY_TOO_LARGE":
      return 413;
    case "WORKER_COMPLAINT_ENTRY_INVALID":
      return 422;
    case "WORKER_COMPLAINT_STORAGE_UNAVAILABLE":
    case "WORKER_COMPLAINT_UNAVAILABLE":
      return 503;
    default:
      return 400;
  }
}

export function workerComplaintErrorMessage(code: WorkerComplaintErrorCode): string {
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
    case "WORKER_COMPLAINT_FORBIDDEN":
      return "Bạn không có quyền truy cập khiếu nại này.";
    case "WORKER_COMPLAINT_NOT_FOUND":
      return "Không tìm thấy khiếu nại.";
    case "WORKER_COMPLAINT_PHOTO_NOT_FOUND":
      return "Không tìm thấy ảnh bằng chứng.";
    case "WORKER_COMPLAINT_CLOSED":
      return "Khiếu nại đã đóng, không thể gửi thêm phản hồi.";
    case "WORKER_COMPLAINT_APPEAL_NOT_ALLOWED":
      return "Khiếu nại này hiện không thể gửi kháng cáo lên Ban Giám đốc.";
    case "WORKER_COMPLAINT_ENTRY_INVALID":
      return "Đợt làm việc đã chọn không hợp lệ hoặc chưa được xác minh.";
    case "WORKER_COMPLAINT_TOO_MANY_PHOTOS":
      return "Chỉ được đính kèm tối đa 10 ảnh bằng chứng.";
    case "WORKER_COMPLAINT_PHOTO_INVALID":
      return "Ảnh đính kèm không hợp lệ (chỉ hỗ trợ JPG, PNG, WebP tối đa 10 MB).";
    case "WORKER_COMPLAINT_IDEMPOTENCY_INVALID":
      return "Mã Idempotency-Key không hợp lệ (16–128 ký tự).";
    case "WORKER_COMPLAINT_IDEMPOTENCY_CONFLICT":
      return "Mã Idempotency-Key đã được sử dụng với nội dung khác.";
    case "WORKER_COMPLAINT_VERSION_CONFLICT":
      return "Khiếu nại vừa được cập nhật bởi người khác. Vui lòng tải lại.";
    case "WORKER_COMPLAINT_BODY_TOO_LARGE":
      return "Tổng dung lượng tải lên vượt quá giới hạn 32 MB.";
    case "WORKER_COMPLAINT_STORAGE_UNAVAILABLE":
      return "Dịch vụ lưu trữ ảnh hiện tạm ngưng. Vui lòng thử lại sau.";
    case "WORKER_COMPLAINT_UNAVAILABLE":
      return "Hệ thống khiếu nại tạm thời bận. Vui lòng thử lại sau.";
    default:
      return "Dữ liệu khiếu nại không hợp lệ.";
  }
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function isWorkerComplaintCreateCategory(
  value: unknown,
): value is WorkerComplaintCreateCategory {
  return (
    typeof value === "string" &&
    (WORKER_COMPLAINT_CREATE_CATEGORIES as readonly string[]).includes(value)
  );
}

export function isWorkerComplaintCategory(value: unknown): value is WorkerComplaintCategory {
  return typeof value === "string" && (WORKER_COMPLAINT_CATEGORIES as readonly string[]).includes(value);
}

export function isWorkerComplaintRoutingTier(value: unknown): value is WorkerComplaintRoutingTier {
  return (
    typeof value === "string" && (WORKER_COMPLAINT_ROUTING_TIERS as readonly string[]).includes(value)
  );
}

export function isWorkerComplaintStatus(value: unknown): value is WorkerComplaintStatus {
  return typeof value === "string" && (WORKER_COMPLAINT_STATUSES as readonly string[]).includes(value);
}

export function isWorkerComplaintVisibility(
  value: unknown,
): value is WorkerComplaintMessageVisibility {
  return (
    typeof value === "string" &&
    (WORKER_COMPLAINT_MESSAGE_VISIBILITIES as readonly string[]).includes(value)
  );
}

export function isWorkerComplaintQualityVerdict(
  value: unknown,
): value is WorkerComplaintQualityVerdict {
  return (
    typeof value === "string" &&
    (WORKER_COMPLAINT_QUALITY_VERDICTS as readonly string[]).includes(value)
  );
}

export function isWorkerComplaintQualityVerdictFilter(
  value: unknown,
): value is WorkerComplaintQualityVerdictFilter {
  return (
    typeof value === "string" &&
    (WORKER_COMPLAINT_QUALITY_VERDICT_FILTERS as readonly string[]).includes(value)
  );
}

export function isWorkerComplaintClosedByRoleKind(
  value: unknown,
): value is WorkerComplaintClosedByRoleKind {
  return (
    typeof value === "string" &&
    (WORKER_COMPLAINT_CLOSED_BY_ROLE_KINDS as readonly string[]).includes(value)
  );
}

const ISO_DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function isValidIsoDateOnly(value: string): boolean {
  const match = ISO_DATE_ONLY_RE.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

export function normalizeMultilineText(raw: string): string {
  return raw.replace(/\r\n?/g, "\n").trim();
}

export function parseBoundedInt(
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

export function resolveIdempotencyKey(
  headerValue: string | null,
  bodyValue: unknown,
  required: boolean,
): ParseResult<string | null> {
  if (bodyValue !== undefined && bodyValue !== null && typeof bodyValue !== "string") {
    return { ok: false, code: "WORKER_COMPLAINT_IDEMPOTENCY_INVALID" };
  }
  const h = typeof headerValue === "string" ? headerValue.trim() : "";
  const b = typeof bodyValue === "string" ? bodyValue.trim() : "";
  if (h && b && h !== b) {
    return { ok: false, code: "WORKER_COMPLAINT_IDEMPOTENCY_INVALID" };
  }
  const chosen = h || b;
  if (!chosen) {
    return required
      ? { ok: false, code: "WORKER_COMPLAINT_IDEMPOTENCY_INVALID" }
      : { ok: true, value: null };
  }
  if (!WORKER_COMPLAINT_IDEMPOTENCY_PATTERN.test(chosen)) {
    return { ok: false, code: "WORKER_COMPLAINT_IDEMPOTENCY_INVALID" };
  }
  return { ok: true, value: chosen };
}

export function parseWorkerComplaintsListQuery(url: URL): ParseResult<{
  status: WorkerComplaintStatus | null;
  limit: number;
  offset: number;
}> {
  const allowed = new Set(["status", "limit", "offset"]);
  for (const key of url.searchParams.keys()) {
    if (!allowed.has(key) || url.searchParams.getAll(key).length !== 1) {
      return { ok: false, code: "WORKER_COMPLAINT_INVALID_INPUT" };
    }
  }
  const rawStatus = url.searchParams.get("status")?.trim().toUpperCase() ?? "";
  let status: WorkerComplaintStatus | null = null;
  if (rawStatus !== "") {
    if (!isWorkerComplaintStatus(rawStatus)) {
      return { ok: false, code: "WORKER_COMPLAINT_INVALID_INPUT" };
    }
    status = rawStatus;
  }
  const limit = parseBoundedInt(url.searchParams.get("limit"), 20, 1, 100);
  const offset = parseBoundedInt(url.searchParams.get("offset"), 0, 0, 100_000);
  if (limit === null || offset === null) {
    return { ok: false, code: "WORKER_COMPLAINT_INVALID_INPUT" };
  }
  return { ok: true, value: { status, limit, offset } };
}

export function parseWorkerComplaintCreateFields(input: {
  category: unknown;
  title?: unknown;
  description: unknown;
  entry_id: unknown;
  is_confidential_to_pm?: unknown;
  idempotency_key: unknown;
  headerIdempotencyKey: string | null;
}): ParseResult<{
  category: WorkerComplaintCreateCategory;
  title: string | null;
  description: string;
  entry_id: string | null;
  is_confidential_to_pm: boolean;
  idempotency_key: string;
}> {
  const idem = resolveIdempotencyKey(input.headerIdempotencyKey, input.idempotency_key, true);
  if (!idem.ok || !idem.value) {
    return { ok: false, code: "WORKER_COMPLAINT_IDEMPOTENCY_INVALID" };
  }

  const rawCategory =
    typeof input.category === "string" ? input.category.trim().toUpperCase() : "";
  if (!isWorkerComplaintCreateCategory(rawCategory)) {
    return { ok: false, code: "WORKER_COMPLAINT_INVALID_INPUT" };
  }

  // `title` is optional for backward compatibility; server always auto-generates canonical title.
  if (input.title !== undefined && input.title !== null && typeof input.title !== "string") {
    return { ok: false, code: "WORKER_COMPLAINT_INVALID_INPUT" };
  }

  if (typeof input.description !== "string") {
    return { ok: false, code: "WORKER_COMPLAINT_INVALID_INPUT" };
  }
  const description = normalizeMultilineText(input.description);
  if (
    description.length < 10 ||
    description.length > 4000 ||
    CONTROL_CHARS_MULTILINE_RE.test(description)
  ) {
    return { ok: false, code: "WORKER_COMPLAINT_INVALID_INPUT" };
  }

  let entryId: string | null = null;
  if (input.entry_id !== undefined && input.entry_id !== null) {
    if (typeof input.entry_id !== "string") {
      return { ok: false, code: "WORKER_COMPLAINT_ENTRY_INVALID" };
    }
    const trimmed = input.entry_id.trim();
    if (trimmed !== "") {
      if (!isUuid(trimmed)) {
        return { ok: false, code: "WORKER_COMPLAINT_ENTRY_INVALID" };
      }
      entryId = trimmed.toLowerCase();
    }
  }

  // Accept optional legacy `is_confidential_to_pm`, but ALWAYS override deterministically by category.
  if (
    input.is_confidential_to_pm !== undefined &&
    input.is_confidential_to_pm !== null &&
    input.is_confidential_to_pm !== ""
  ) {
    if (typeof input.is_confidential_to_pm === "string") {
      const lowered = input.is_confidential_to_pm.trim().toLowerCase();
      if (lowered !== "true" && lowered !== "false") {
        return { ok: false, code: "WORKER_COMPLAINT_INVALID_INPUT" };
      }
    } else if (typeof input.is_confidential_to_pm !== "boolean") {
      return { ok: false, code: "WORKER_COMPLAINT_INVALID_INPUT" };
    }
  }
  const confidential = rawCategory === "PROJECT_MANAGER";

  return {
    ok: true,
    value: {
      category: rawCategory,
      title: null,
      description,
      entry_id: entryId,
      is_confidential_to_pm: confidential,
      idempotency_key: idem.value,
    },
  };
}

export function parseWorkerComplaintMessageBody(
  raw: unknown,
  headerIdempotencyKey: string | null,
): ParseResult<{ body: string; idempotency_key: string }> {
  if (!isPlainObject(raw)) {
    return { ok: false, code: "WORKER_COMPLAINT_INVALID_INPUT" };
  }
  const allowed = new Set(["body", "idempotency_key"]);
  for (const key of Object.keys(raw)) {
    if (!allowed.has(key)) {
      return { ok: false, code: "WORKER_COMPLAINT_INVALID_INPUT" };
    }
  }
  const idem = resolveIdempotencyKey(headerIdempotencyKey, raw.idempotency_key, true);
  if (!idem.ok || !idem.value) {
    return { ok: false, code: "WORKER_COMPLAINT_IDEMPOTENCY_INVALID" };
  }
  if (typeof raw.body !== "string") {
    return { ok: false, code: "WORKER_COMPLAINT_INVALID_INPUT" };
  }
  const body = normalizeMultilineText(raw.body);
  if (body.length < 1 || body.length > 4000 || CONTROL_CHARS_MULTILINE_RE.test(body)) {
    return { ok: false, code: "WORKER_COMPLAINT_INVALID_INPUT" };
  }
  return { ok: true, value: { body, idempotency_key: idem.value } };
}

export function parseWorkerComplaintAppealBody(
  raw: unknown,
  headerIdempotencyKey: string | null,
): ParseResult<{ reason: string; idempotency_key: string }> {
  if (!isPlainObject(raw)) {
    return { ok: false, code: "WORKER_COMPLAINT_INVALID_INPUT" };
  }
  const allowed = new Set(["reason", "idempotency_key"]);
  for (const key of Object.keys(raw)) {
    if (!allowed.has(key)) {
      return { ok: false, code: "WORKER_COMPLAINT_INVALID_INPUT" };
    }
  }
  const idem = resolveIdempotencyKey(headerIdempotencyKey, raw.idempotency_key, true);
  if (!idem.ok || !idem.value) {
    return { ok: false, code: "WORKER_COMPLAINT_IDEMPOTENCY_INVALID" };
  }
  if (typeof raw.reason !== "string") {
    return { ok: false, code: "WORKER_COMPLAINT_INVALID_INPUT" };
  }
  const reason = normalizeMultilineText(raw.reason);
  if (reason.length < 10 || reason.length > 2000 || CONTROL_CHARS_MULTILINE_RE.test(reason)) {
    return { ok: false, code: "WORKER_COMPLAINT_INVALID_INPUT" };
  }
  return { ok: true, value: { reason, idempotency_key: idem.value } };
}

export function parseBiComplaintsListQuery(url: URL): ParseResult<{
  status: WorkerComplaintStatus | null;
  category: WorkerComplaintCategory | null;
  project_id: string | null;
  routing_tier: WorkerComplaintRoutingTier | null;
  search: string | null;
  assignee: string | null;
  appealed_only: boolean;
  quality_verdict: WorkerComplaintQualityVerdictFilter | null;
  limit: number;
  offset: number;
}> {
  const allowed = new Set([
    "status",
    "category",
    "project_id",
    "routing_tier",
    "search",
    "assignee",
    "appealed_only",
    "quality_verdict",
    "limit",
    "offset",
  ]);
  for (const key of url.searchParams.keys()) {
    if (!allowed.has(key) || url.searchParams.getAll(key).length !== 1) {
      return { ok: false, code: "WORKER_COMPLAINT_INVALID_INPUT" };
    }
  }

  const rawStatus = url.searchParams.get("status")?.trim().toUpperCase() ?? "";
  let status: WorkerComplaintStatus | null = null;
  if (rawStatus !== "") {
    if (!isWorkerComplaintStatus(rawStatus)) {
      return { ok: false, code: "WORKER_COMPLAINT_INVALID_INPUT" };
    }
    status = rawStatus;
  }

  const rawCategory = url.searchParams.get("category")?.trim().toUpperCase() ?? "";
  let category: WorkerComplaintCategory | null = null;
  if (rawCategory !== "") {
    if (!isWorkerComplaintCategory(rawCategory)) {
      return { ok: false, code: "WORKER_COMPLAINT_INVALID_INPUT" };
    }
    category = rawCategory;
  }

  const rawRouting = url.searchParams.get("routing_tier")?.trim().toUpperCase() ?? "";
  let routingTier: WorkerComplaintRoutingTier | null = null;
  if (rawRouting !== "") {
    if (!isWorkerComplaintRoutingTier(rawRouting)) {
      return { ok: false, code: "WORKER_COMPLAINT_INVALID_INPUT" };
    }
    routingTier = rawRouting;
  }

  const rawProjectId = url.searchParams.get("project_id");
  let projectId: string | null = null;
  if (rawProjectId !== null && rawProjectId.trim() !== "") {
    if (CONTROL_CHARS_SINGLE_LINE_RE.test(rawProjectId) || rawProjectId.trim().length > 120) {
      return { ok: false, code: "WORKER_COMPLAINT_INVALID_INPUT" };
    }
    projectId = rawProjectId.trim();
  }

  const rawSearch = url.searchParams.get("search");
  let search: string | null = null;
  if (rawSearch !== null && rawSearch.trim() !== "") {
    if (CONTROL_CHARS_SINGLE_LINE_RE.test(rawSearch) || rawSearch.trim().length > 120) {
      return { ok: false, code: "WORKER_COMPLAINT_INVALID_INPUT" };
    }
    search = rawSearch.trim();
  }

  const rawAssignee = url.searchParams.get("assignee")?.trim() ?? "";
  let assignee: string | null = null;
  if (rawAssignee !== "") {
    const lowered = rawAssignee.toLowerCase();
    if (lowered === "unassigned" || lowered === "mine") {
      assignee = lowered;
    } else if (isUuid(rawAssignee)) {
      assignee = rawAssignee.toLowerCase();
    } else {
      return { ok: false, code: "WORKER_COMPLAINT_INVALID_INPUT" };
    }
  }

  const rawAppealed = url.searchParams.get("appealed_only")?.trim().toLowerCase() ?? "";
  let appealedOnly = false;
  if (rawAppealed !== "") {
    if (rawAppealed === "true" || rawAppealed === "1") {
      appealedOnly = true;
    } else if (rawAppealed === "false" || rawAppealed === "0") {
      appealedOnly = false;
    } else {
      return { ok: false, code: "WORKER_COMPLAINT_INVALID_INPUT" };
    }
  }

  const rawVerdict = url.searchParams.get("quality_verdict")?.trim().toUpperCase() ?? "";
  let qualityVerdict: WorkerComplaintQualityVerdictFilter | null = null;
  if (rawVerdict !== "") {
    if (!isWorkerComplaintQualityVerdictFilter(rawVerdict)) {
      return { ok: false, code: "WORKER_COMPLAINT_INVALID_INPUT" };
    }
    qualityVerdict = rawVerdict;
  }

  const limit = parseBoundedInt(url.searchParams.get("limit"), 20, 1, 100);
  const offset = parseBoundedInt(url.searchParams.get("offset"), 0, 0, 100_000);
  if (limit === null || offset === null) {
    return { ok: false, code: "WORKER_COMPLAINT_INVALID_INPUT" };
  }

  return {
    ok: true,
    value: {
      status,
      category,
      project_id: projectId,
      routing_tier: routingTier,
      search,
      assignee,
      appealed_only: appealedOnly,
      quality_verdict: qualityVerdict,
      limit,
      offset,
    },
  };
}

export function parseBiComplaintsAnalyticsQuery(url: URL): ParseResult<{
  from_date: string | null;
  to_date: string | null;
}> {
  const allowed = new Set(["from_date", "to_date"]);
  for (const key of url.searchParams.keys()) {
    if (!allowed.has(key) || url.searchParams.getAll(key).length !== 1) {
      return { ok: false, code: "WORKER_COMPLAINT_INVALID_INPUT" };
    }
  }
  const rawFrom = url.searchParams.get("from_date")?.trim() ?? "";
  const rawTo = url.searchParams.get("to_date")?.trim() ?? "";
  let fromDate: string | null = null;
  let toDate: string | null = null;
  if (rawFrom !== "") {
    if (!isValidIsoDateOnly(rawFrom)) {
      return { ok: false, code: "WORKER_COMPLAINT_INVALID_INPUT" };
    }
    fromDate = rawFrom;
  }
  if (rawTo !== "") {
    if (!isValidIsoDateOnly(rawTo)) {
      return { ok: false, code: "WORKER_COMPLAINT_INVALID_INPUT" };
    }
    toDate = rawTo;
  }
  if (fromDate !== null && toDate !== null && fromDate > toDate) {
    return { ok: false, code: "WORKER_COMPLAINT_INVALID_INPUT" };
  }
  return { ok: true, value: { from_date: fromDate, to_date: toDate } };
}

export function parseBiUpdateComplaintBody(
  raw: unknown,
  headerIdempotencyKey: string | null,
): ParseResult<{
  expected_version: number;
  status: WorkerComplaintStatus | null;
  resolution_summary: string | null;
  has_resolution_summary: boolean;
  escalate_to_hr_bod: boolean;
  claim_self: boolean;
  has_assigned_app_user_id: boolean;
  assigned_app_user_id: string | null;
  has_quality_verdict: boolean;
  quality_verdict: WorkerComplaintQualityVerdict | null;
  has_quality_verdict_note: boolean;
  quality_verdict_note: string | null;
  has_target_pm_app_user_id: boolean;
  target_pm_app_user_id: string | null;
  idempotency_key: string | null;
}> {
  if (!isPlainObject(raw)) {
    return { ok: false, code: "WORKER_COMPLAINT_INVALID_INPUT" };
  }
  const allowed = new Set([
    "expected_version",
    "status",
    "resolution_summary",
    "escalate_to_hr_bod",
    "claim_self",
    "assigned_app_user_id",
    "quality_verdict",
    "quality_verdict_note",
    "target_pm_app_user_id",
    "idempotency_key",
  ]);
  for (const key of Object.keys(raw)) {
    if (!allowed.has(key)) {
      return { ok: false, code: "WORKER_COMPLAINT_INVALID_INPUT" };
    }
  }

  if (
    typeof raw.expected_version !== "number" ||
    !Number.isSafeInteger(raw.expected_version) ||
    raw.expected_version < 1
  ) {
    return { ok: false, code: "WORKER_COMPLAINT_INVALID_INPUT" };
  }

  const idem = resolveIdempotencyKey(headerIdempotencyKey, raw.idempotency_key, false);
  if (!idem.ok) return idem;

  let status: WorkerComplaintStatus | null = null;
  if (raw.status !== undefined && raw.status !== null) {
    if (typeof raw.status !== "string" || !isWorkerComplaintStatus(raw.status.trim().toUpperCase())) {
      return { ok: false, code: "WORKER_COMPLAINT_INVALID_INPUT" };
    }
    status = raw.status.trim().toUpperCase() as WorkerComplaintStatus;
  }

  let hasSummary = false;
  let resolutionSummary: string | null = null;
  if (raw.resolution_summary !== undefined) {
    hasSummary = true;
    if (raw.resolution_summary !== null) {
      if (typeof raw.resolution_summary !== "string") {
        return { ok: false, code: "WORKER_COMPLAINT_INVALID_INPUT" };
      }
      const normalized = normalizeMultilineText(raw.resolution_summary);
      if (normalized.length > 2000 || CONTROL_CHARS_MULTILINE_RE.test(normalized)) {
        return { ok: false, code: "WORKER_COMPLAINT_INVALID_INPUT" };
      }
      resolutionSummary = normalized === "" ? null : normalized;
    }
  }

  let escalate = false;
  if (raw.escalate_to_hr_bod !== undefined) {
    if (typeof raw.escalate_to_hr_bod !== "boolean") {
      return { ok: false, code: "WORKER_COMPLAINT_INVALID_INPUT" };
    }
    escalate = raw.escalate_to_hr_bod;
  }

  let claimSelf = false;
  if (raw.claim_self !== undefined) {
    if (typeof raw.claim_self !== "boolean") {
      return { ok: false, code: "WORKER_COMPLAINT_INVALID_INPUT" };
    }
    claimSelf = raw.claim_self;
  }

  let hasAssigned = false;
  let assignedAppUserId: string | null = null;
  if (raw.assigned_app_user_id !== undefined) {
    hasAssigned = true;
    if (raw.assigned_app_user_id !== null) {
      if (typeof raw.assigned_app_user_id !== "string") {
        return { ok: false, code: "WORKER_COMPLAINT_INVALID_INPUT" };
      }
      const trimmed = raw.assigned_app_user_id.trim();
      if (trimmed !== "") {
        if (!isUuid(trimmed) || trimmed.toLowerCase() === WORKER_COMPLAINT_CLEAR_UUID_SENTINEL) {
          return { ok: false, code: "WORKER_COMPLAINT_INVALID_INPUT" };
        }
        assignedAppUserId = trimmed.toLowerCase();
      }
    }
  }

  let hasVerdict = false;
  let qualityVerdict: WorkerComplaintQualityVerdict | null = null;
  if (raw.quality_verdict !== undefined) {
    hasVerdict = true;
    if (raw.quality_verdict !== null) {
      if (typeof raw.quality_verdict !== "string") {
        return { ok: false, code: "WORKER_COMPLAINT_INVALID_INPUT" };
      }
      const normalized = raw.quality_verdict.trim().toUpperCase();
      if (normalized !== "") {
        if (!isWorkerComplaintQualityVerdict(normalized)) {
          return { ok: false, code: "WORKER_COMPLAINT_INVALID_INPUT" };
        }
        qualityVerdict = normalized;
      }
    }
  }

  let hasVerdictNote = false;
  let qualityVerdictNote: string | null = null;
  if (raw.quality_verdict_note !== undefined) {
    hasVerdictNote = true;
    if (raw.quality_verdict_note !== null) {
      if (typeof raw.quality_verdict_note !== "string") {
        return { ok: false, code: "WORKER_COMPLAINT_INVALID_INPUT" };
      }
      const normalized = normalizeMultilineText(raw.quality_verdict_note);
      if (normalized.length > 2000 || CONTROL_CHARS_MULTILINE_RE.test(normalized)) {
        return { ok: false, code: "WORKER_COMPLAINT_INVALID_INPUT" };
      }
      qualityVerdictNote = normalized === "" ? null : normalized;
    }
  }

  let hasTargetPm = false;
  let targetPmAppUserId: string | null = null;
  if (raw.target_pm_app_user_id !== undefined) {
    hasTargetPm = true;
    if (raw.target_pm_app_user_id !== null) {
      if (typeof raw.target_pm_app_user_id !== "string") {
        return { ok: false, code: "WORKER_COMPLAINT_INVALID_INPUT" };
      }
      const trimmed = raw.target_pm_app_user_id.trim();
      if (trimmed !== "") {
        if (!isUuid(trimmed) || trimmed.toLowerCase() === WORKER_COMPLAINT_CLEAR_UUID_SENTINEL) {
          return { ok: false, code: "WORKER_COMPLAINT_INVALID_INPUT" };
        }
        targetPmAppUserId = trimmed.toLowerCase();
      }
    }
  }

  if (
    status === null &&
    !hasSummary &&
    !escalate &&
    !claimSelf &&
    !hasAssigned &&
    !hasVerdict &&
    !hasVerdictNote &&
    !hasTargetPm
  ) {
    return { ok: false, code: "WORKER_COMPLAINT_INVALID_INPUT" };
  }

  return {
    ok: true,
    value: {
      expected_version: raw.expected_version,
      status,
      resolution_summary: resolutionSummary,
      has_resolution_summary: hasSummary,
      escalate_to_hr_bod: escalate,
      claim_self: claimSelf,
      has_assigned_app_user_id: hasAssigned,
      assigned_app_user_id: assignedAppUserId,
      has_quality_verdict: hasVerdict,
      quality_verdict: qualityVerdict,
      has_quality_verdict_note: hasVerdictNote,
      quality_verdict_note: qualityVerdictNote,
      has_target_pm_app_user_id: hasTargetPm,
      target_pm_app_user_id: targetPmAppUserId,
      idempotency_key: idem.value,
    },
  };
}

export function parseBiComplaintMessageBody(
  raw: unknown,
  headerIdempotencyKey: string | null,
): ParseResult<{
  body: string;
  visibility: WorkerComplaintMessageVisibility;
  idempotency_key: string | null;
}> {
  if (!isPlainObject(raw)) {
    return { ok: false, code: "WORKER_COMPLAINT_INVALID_INPUT" };
  }
  const allowed = new Set(["body", "visibility", "idempotency_key"]);
  for (const key of Object.keys(raw)) {
    if (!allowed.has(key)) {
      return { ok: false, code: "WORKER_COMPLAINT_INVALID_INPUT" };
    }
  }

  const idem = resolveIdempotencyKey(headerIdempotencyKey, raw.idempotency_key, false);
  if (!idem.ok) return idem;

  if (typeof raw.body !== "string") {
    return { ok: false, code: "WORKER_COMPLAINT_INVALID_INPUT" };
  }
  const body = normalizeMultilineText(raw.body);
  if (body.length < 1 || body.length > 4000 || CONTROL_CHARS_MULTILINE_RE.test(body)) {
    return { ok: false, code: "WORKER_COMPLAINT_INVALID_INPUT" };
  }

  const rawVisibility =
    raw.visibility === undefined ? "PUBLIC" : typeof raw.visibility === "string" ? raw.visibility.trim().toUpperCase() : "";
  if (!isWorkerComplaintVisibility(rawVisibility)) {
    return { ok: false, code: "WORKER_COMPLAINT_INVALID_INPUT" };
  }

  return {
    ok: true,
    value: {
      body,
      visibility: rawVisibility,
      idempotency_key: idem.value,
    },
  };
}

// Strict projectors matching SQL RPC outputs 1:1 (zero SQL-to-TS drift)

function readInt(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function readString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function readNullableString(value: unknown): string | null | undefined {
  if (value === null) return null;
  return typeof value === "string" ? value : undefined;
}

function readNullableNumber(value: unknown): number | null | undefined {
  if (value === null) return null;
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export function projectWorkerComplaintContact(raw: unknown): WorkerComplaintContact | null {
  if (!isPlainObject(raw)) return null;
  const phone = readNullableString(raw.phone);
  if (
    typeof raw.display_name !== "string" ||
    typeof raw.role_label !== "string" ||
    phone === undefined
  ) {
    return null;
  }
  const result: WorkerComplaintContact = {
    display_name: raw.display_name,
    role_label: raw.role_label,
    phone,
  };
  if (raw.app_user_id !== undefined) {
    const appUserId = readNullableString(raw.app_user_id);
    if (appUserId === undefined) return null;
    result.app_user_id = appUserId;
  }
  return result;
}

export function projectWorkerComplaintBiStaffOption(
  raw: unknown,
): WorkerComplaintBiStaffOption | null {
  if (!isPlainObject(raw)) return null;
  if (
    !isUuid(raw.app_user_id) ||
    typeof raw.display_name !== "string" ||
    typeof raw.role_label !== "string" ||
    typeof raw.is_hr_bod !== "boolean" ||
    !Array.isArray(raw.managed_project_ids) ||
    !raw.managed_project_ids.every((p) => typeof p === "string")
  ) {
    return null;
  }
  return {
    app_user_id: raw.app_user_id,
    display_name: raw.display_name,
    role_label: raw.role_label,
    is_hr_bod: raw.is_hr_bod,
    managed_project_ids: [...raw.managed_project_ids],
  };
}

export function projectWorkerComplaintCounts(raw: unknown): WorkerComplaintCounts | null {
  if (!isPlainObject(raw)) return null;
  const total = readInt(raw.total);
  const open = readInt(raw.open);
  const in_progress = readInt(raw.in_progress);
  const resolved = readInt(raw.resolved);
  const rejected = readInt(raw.rejected);
  if (
    total === null ||
    open === null ||
    in_progress === null ||
    resolved === null ||
    rejected === null
  ) {
    return null;
  }
  const counts: WorkerComplaintCounts = { total, open, in_progress, resolved, rejected };
  if (raw.appealed !== undefined) {
    const appealed = readInt(raw.appealed);
    if (appealed === null) return null;
    counts.appealed = appealed;
  }
  if (raw.unassigned !== undefined) {
    const unassigned = readInt(raw.unassigned);
    if (unassigned === null) return null;
    counts.unassigned = unassigned;
  }
  return counts;
}

export function projectWorkerComplaintPhoto(raw: unknown): WorkerComplaintPhoto | null {
  if (!isPlainObject(raw)) return null;
  if (
    !isUuid(raw.photo_id) ||
    typeof raw.sort_order !== "number" ||
    !Number.isSafeInteger(raw.sort_order) ||
    raw.sort_order < 1 ||
    raw.sort_order > WORKER_COMPLAINT_MAX_PHOTOS ||
    (raw.mime_type !== "image/jpeg" &&
      raw.mime_type !== "image/png" &&
      raw.mime_type !== "image/webp") ||
    typeof raw.size_bytes !== "number" ||
    !Number.isSafeInteger(raw.size_bytes) ||
    raw.size_bytes < 1 ||
    typeof raw.url !== "string" ||
    typeof raw.created_at !== "string"
  ) {
    return null;
  }
  return {
    photo_id: raw.photo_id,
    sort_order: raw.sort_order,
    mime_type: raw.mime_type,
    size_bytes: raw.size_bytes,
    url: raw.url,
    created_at: raw.created_at,
  };
}

export function projectWorkerComplaintMessage(raw: unknown): WorkerComplaintMessage | null {
  if (!isPlainObject(raw)) return null;
  if (
    !isUuid(raw.message_id) ||
    (raw.sender_kind !== "WORKER" && raw.sender_kind !== "STAFF") ||
    typeof raw.sender_display_label !== "string" ||
    raw.visibility !== "PUBLIC" ||
    typeof raw.body !== "string" ||
    typeof raw.created_at !== "string"
  ) {
    return null;
  }
  const msg: WorkerComplaintMessage = {
    message_id: raw.message_id,
    sender_kind: raw.sender_kind,
    sender_display_label: raw.sender_display_label,
    visibility: "PUBLIC",
    body: raw.body,
    created_at: raw.created_at,
  };
  if (raw.sender_role_label !== undefined) {
    const roleLabel = readNullableString(raw.sender_role_label);
    if (roleLabel === undefined) return null;
    msg.sender_role_label = roleLabel;
  }
  if (raw.sender_phone !== undefined) {
    const phone = readNullableString(raw.sender_phone);
    if (phone === undefined) return null;
    msg.sender_phone = phone;
  }
  return msg;
}

export function projectWorkerComplaintBiMessage(raw: unknown): WorkerComplaintBiMessage | null {
  if (!isPlainObject(raw)) return null;
  const senderAppUserId = readNullableString(raw.sender_app_user_id);
  if (
    !isUuid(raw.message_id) ||
    (raw.sender_kind !== "WORKER" && raw.sender_kind !== "STAFF") ||
    senderAppUserId === undefined ||
    typeof raw.sender_display_label !== "string" ||
    !isWorkerComplaintVisibility(raw.visibility) ||
    typeof raw.body !== "string" ||
    typeof raw.created_at !== "string"
  ) {
    return null;
  }
  const msg: WorkerComplaintBiMessage = {
    message_id: raw.message_id,
    sender_kind: raw.sender_kind,
    sender_app_user_id: senderAppUserId,
    sender_display_label: raw.sender_display_label,
    visibility: raw.visibility,
    body: raw.body,
    created_at: raw.created_at,
  };
  if (raw.sender_role_label !== undefined) {
    const roleLabel = readNullableString(raw.sender_role_label);
    if (roleLabel === undefined) return null;
    msg.sender_role_label = roleLabel;
  }
  if (raw.sender_phone !== undefined) {
    const phone = readNullableString(raw.sender_phone);
    if (phone === undefined) return null;
    msg.sender_phone = phone;
  }
  return msg;
}

export function projectWorkerComplaintListItem(raw: unknown): WorkerComplaintListItem | null {
  if (!isPlainObject(raw)) return null;
  const entry_id = readNullableString(raw.entry_id);
  const project_id = readNullableString(raw.project_id);
  const project_name = readNullableString(raw.project_name);
  const resolution_summary = readNullableString(raw.resolution_summary);
  const resolved_at = readNullableString(raw.resolved_at);
  const photo_count = readInt(raw.photo_count);
  const message_count = readInt(raw.message_count);
  const version = readInt(raw.version);
  if (
    !isUuid(raw.complaint_id) ||
    typeof raw.complaint_code !== "string" ||
    !isWorkerComplaintCategory(raw.category) ||
    typeof raw.is_confidential_to_pm !== "boolean" ||
    !isWorkerComplaintRoutingTier(raw.routing_tier) ||
    typeof raw.title !== "string" ||
    !isWorkerComplaintStatus(raw.status) ||
    entry_id === undefined ||
    project_id === undefined ||
    project_name === undefined ||
    photo_count === null ||
    message_count === null ||
    resolution_summary === undefined ||
    version === null ||
    version < 1 ||
    typeof raw.created_at !== "string" ||
    typeof raw.updated_at !== "string" ||
    resolved_at === undefined
  ) {
    return null;
  }
  const item: WorkerComplaintListItem = {
    complaint_id: raw.complaint_id,
    complaint_code: raw.complaint_code,
    category: raw.category,
    is_confidential_to_pm: raw.is_confidential_to_pm,
    routing_tier: raw.routing_tier,
    title: raw.title,
    status: raw.status,
    entry_id,
    project_id,
    project_name,
    photo_count,
    message_count,
    resolution_summary,
    version,
    created_at: raw.created_at,
    updated_at: raw.updated_at,
    resolved_at,
  };
  if (raw.assigned_handler_name !== undefined) {
    const val = readNullableString(raw.assigned_handler_name);
    if (val === undefined) return null;
    item.assigned_handler_name = val;
  }
  if (raw.appealed_at !== undefined) {
    const val = readNullableString(raw.appealed_at);
    if (val === undefined) return null;
    item.appealed_at = val;
  }
  if (raw.appeal_count !== undefined) {
    const val = readInt(raw.appeal_count);
    if (val === null) return null;
    item.appeal_count = val;
  }
  if (raw.can_appeal !== undefined) {
    if (typeof raw.can_appeal !== "boolean") return null;
    item.can_appeal = raw.can_appeal;
  }
  return item;
}

function projectOptionalRoutingAndAppealFields(
  raw: Record<string, unknown>,
  target: Partial<WorkerComplaintDetail>,
): boolean {
  if (raw.hotline_phone !== undefined) {
    if (typeof raw.hotline_phone !== "string") return false;
    target.hotline_phone = raw.hotline_phone;
  }
  if (raw.hotline_tel !== undefined) {
    if (typeof raw.hotline_tel !== "string") return false;
    target.hotline_tel = raw.hotline_tel;
  }
  if (raw.recipients_summary !== undefined) {
    if (typeof raw.recipients_summary !== "string") return false;
    target.recipients_summary = raw.recipients_summary;
  }
  if (raw.project_managers !== undefined) {
    if (!Array.isArray(raw.project_managers)) return false;
    const pms: WorkerComplaintContact[] = [];
    for (const pm of raw.project_managers) {
      const projected = projectWorkerComplaintContact(pm);
      if (!projected) return false;
      pms.push(projected);
    }
    target.project_managers = pms;
  }
  if (raw.assigned_handler !== undefined) {
    if (raw.assigned_handler === null) {
      target.assigned_handler = null;
    } else {
      const projected = projectWorkerComplaintContact(raw.assigned_handler);
      if (!projected) return false;
      target.assigned_handler = projected;
    }
  }
  if (raw.resolved_by_handler !== undefined) {
    if (raw.resolved_by_handler === null) {
      target.resolved_by_handler = null;
    } else {
      const projected = projectWorkerComplaintContact(raw.resolved_by_handler);
      if (!projected) return false;
      target.resolved_by_handler = projected;
    }
  }
  if (raw.can_appeal !== undefined) {
    if (typeof raw.can_appeal !== "boolean") return false;
    target.can_appeal = raw.can_appeal;
  }
  if (raw.appeal_count !== undefined) {
    const val = readInt(raw.appeal_count);
    if (val === null) return false;
    target.appeal_count = val;
  }
  if (raw.appealed_at !== undefined) {
    const val = readNullableString(raw.appealed_at);
    if (val === undefined) return false;
    target.appealed_at = val;
  }
  if (raw.appeal_reason !== undefined) {
    const val = readNullableString(raw.appeal_reason);
    if (val === undefined) return false;
    target.appeal_reason = val;
  }
  return true;
}

export function projectWorkerComplaintDetail(raw: unknown): WorkerComplaintDetail | null {
  if (!isPlainObject(raw)) return null;
  const entry_id = readNullableString(raw.entry_id);
  const project_id = readNullableString(raw.project_id);
  const project_name = readNullableString(raw.project_name);
  const resolution_summary = readNullableString(raw.resolution_summary);
  const resolved_at = readNullableString(raw.resolved_at);
  const version = readInt(raw.version);
  if (
    !isUuid(raw.complaint_id) ||
    typeof raw.complaint_code !== "string" ||
    !isWorkerComplaintCategory(raw.category) ||
    typeof raw.is_confidential_to_pm !== "boolean" ||
    !isWorkerComplaintRoutingTier(raw.routing_tier) ||
    typeof raw.title !== "string" ||
    typeof raw.description !== "string" ||
    !isWorkerComplaintStatus(raw.status) ||
    entry_id === undefined ||
    project_id === undefined ||
    project_name === undefined ||
    resolution_summary === undefined ||
    version === null ||
    version < 1 ||
    typeof raw.created_at !== "string" ||
    typeof raw.updated_at !== "string" ||
    resolved_at === undefined ||
    !Array.isArray(raw.photos) ||
    !Array.isArray(raw.messages)
  ) {
    return null;
  }
  const photos: WorkerComplaintPhoto[] = [];
  for (const ph of raw.photos) {
    const projected = projectWorkerComplaintPhoto(ph);
    if (!projected) return null;
    photos.push(projected);
  }
  const messages: WorkerComplaintMessage[] = [];
  for (const m of raw.messages) {
    const projected = projectWorkerComplaintMessage(m);
    if (!projected) return null;
    messages.push(projected);
  }
  const detail: WorkerComplaintDetail = {
    complaint_id: raw.complaint_id,
    complaint_code: raw.complaint_code,
    category: raw.category,
    is_confidential_to_pm: raw.is_confidential_to_pm,
    routing_tier: raw.routing_tier,
    title: raw.title,
    description: raw.description,
    status: raw.status,
    entry_id,
    project_id,
    project_name,
    resolution_summary,
    version,
    created_at: raw.created_at,
    updated_at: raw.updated_at,
    resolved_at,
    photos,
    messages,
  };
  if (!projectOptionalRoutingAndAppealFields(raw, detail)) {
    return null;
  }
  return detail;
}

export function projectWorkerComplaintsListPayload(
  raw: unknown,
): WorkerComplaintsListPayload | null {
  if (!isPlainObject(raw)) return null;
  const counts = projectWorkerComplaintCounts(raw.counts);
  const total = readInt(raw.total);
  const limit = readInt(raw.limit);
  const offset = readInt(raw.offset);
  if (
    !isUuid(raw.worker_account_id) ||
    total === null ||
    limit === null ||
    offset === null ||
    !counts ||
    !Array.isArray(raw.items) ||
    !Array.isArray(raw.episodes)
  ) {
    return null;
  }
  const items: WorkerComplaintListItem[] = [];
  for (const item of raw.items) {
    const projected = projectWorkerComplaintListItem(item);
    if (!projected) return null;
    items.push(projected);
  }
  const episodes: WorkerComplaintEpisodeOption[] = [];
  for (const ep of raw.episodes) {
    if (
      !isPlainObject(ep) ||
      !isUuid(ep.entry_id) ||
      typeof ep.employee_code !== "string" ||
      typeof ep.project_id !== "string" ||
      typeof ep.project_name !== "string" ||
      typeof ep.first_work_date !== "string" ||
      typeof ep.employment_status !== "string"
    ) {
      return null;
    }
    episodes.push({
      entry_id: ep.entry_id,
      employee_code: ep.employee_code,
      project_id: ep.project_id,
      project_name: ep.project_name,
      first_work_date: ep.first_work_date,
      employment_status: ep.employment_status,
    });
  }
  return {
    worker_account_id: raw.worker_account_id,
    total,
    limit,
    offset,
    counts,
    items,
    episodes,
  };
}

export function projectWorkerComplaintBiAccess(raw: unknown): WorkerComplaintBiAccess | null {
  if (!isPlainObject(raw)) return null;
  if (
    typeof raw.can_view !== "boolean" ||
    typeof raw.can_manage !== "boolean" ||
    typeof raw.can_view_hr_bod_only !== "boolean" ||
    typeof raw.can_escalate_to_hr_bod !== "boolean" ||
    (raw.can_view_referrals !== undefined && typeof raw.can_view_referrals !== "boolean") ||
    !Array.isArray(raw.managed_project_ids) ||
    !raw.managed_project_ids.every((p) => typeof p === "string")
  ) {
    return null;
  }
  return {
    can_view: raw.can_view,
    can_manage: raw.can_manage,
    can_view_hr_bod_only: raw.can_view_hr_bod_only,
    can_escalate_to_hr_bod: raw.can_escalate_to_hr_bod,
    ...(typeof raw.can_view_referrals === "boolean"
      ? { can_view_referrals: raw.can_view_referrals }
      : {}),
    managed_project_ids: [...raw.managed_project_ids],
  };
}

export function projectWorkerComplaintBiListItem(raw: unknown): WorkerComplaintBiListItem | null {
  const base = projectWorkerComplaintListItem(raw);
  if (!base || !isPlainObject(raw)) return null;
  const worker_id = readNullableString(raw.worker_id);
  const worker_display_name = readString(raw.worker_display_name);
  const worker_code = readNullableString(raw.worker_code);
  const cccd_masked = readNullableString(raw.cccd_masked);
  const internal_message_count = readInt(raw.internal_message_count);
  const assigned_app_user_id = readNullableString(raw.assigned_app_user_id);
  if (
    !isUuid(raw.worker_account_id) ||
    worker_id === undefined ||
    worker_display_name === null ||
    worker_code === undefined ||
    cccd_masked === undefined ||
    internal_message_count === null ||
    assigned_app_user_id === undefined
  ) {
    return null;
  }
  const item: WorkerComplaintBiListItem = {
    ...base,
    worker_account_id: raw.worker_account_id,
    worker_id,
    worker_display_name,
    worker_code,
    cccd_masked,
    internal_message_count,
    assigned_app_user_id,
  };
  if (raw.resolved_by_name !== undefined) {
    const val = readNullableString(raw.resolved_by_name);
    if (val === undefined) return null;
    item.resolved_by_name = val;
  }
  if (raw.closed_by_role_kind !== undefined) {
    if (raw.closed_by_role_kind !== null && !isWorkerComplaintClosedByRoleKind(raw.closed_by_role_kind)) {
      return null;
    }
    item.closed_by_role_kind = raw.closed_by_role_kind;
  }
  if (raw.project_manager_names !== undefined) {
    if (
      !Array.isArray(raw.project_manager_names) ||
      !raw.project_manager_names.every((n) => typeof n === "string")
    ) {
      return null;
    }
    item.project_manager_names = [...raw.project_manager_names];
  }
  if (raw.quality_verdict !== undefined) {
    if (raw.quality_verdict !== null && !isWorkerComplaintQualityVerdict(raw.quality_verdict)) {
      return null;
    }
    item.quality_verdict = raw.quality_verdict;
  }
  if (raw.quality_verdict_note !== undefined) {
    const val = readNullableString(raw.quality_verdict_note);
    if (val === undefined) return null;
    item.quality_verdict_note = val;
  }
  if (raw.target_pm_app_user_id !== undefined) {
    const val = readNullableString(raw.target_pm_app_user_id);
    if (val === undefined) return null;
    item.target_pm_app_user_id = val;
  }
  if (raw.target_pm_display_name !== undefined) {
    const val = readNullableString(raw.target_pm_display_name);
    if (val === undefined) return null;
    item.target_pm_display_name = val;
  }
  return item;
}

export function projectWorkerComplaintBiDetail(raw: unknown): WorkerComplaintBiDetail | null {
  if (!isPlainObject(raw)) return null;
  const entry_id = readNullableString(raw.entry_id);
  const project_id = readNullableString(raw.project_id);
  const project_name = readNullableString(raw.project_name);
  const resolution_summary = readNullableString(raw.resolution_summary);
  const resolved_at = readNullableString(raw.resolved_at);
  const worker_id = readNullableString(raw.worker_id);
  const worker_display_name = readString(raw.worker_display_name);
  const worker_code = readNullableString(raw.worker_code);
  const cccd_masked = readNullableString(raw.cccd_masked);
  const assigned_app_user_id = readNullableString(raw.assigned_app_user_id);
  const resolved_by_app_user_id = readNullableString(raw.resolved_by_app_user_id);
  const escalated_at = readNullableString(raw.escalated_at);
  const version = readInt(raw.version);
  if (
    !isUuid(raw.complaint_id) ||
    typeof raw.complaint_code !== "string" ||
    !isUuid(raw.worker_account_id) ||
    worker_id === undefined ||
    worker_display_name === null ||
    worker_code === undefined ||
    cccd_masked === undefined ||
    !isWorkerComplaintCategory(raw.category) ||
    typeof raw.is_confidential_to_pm !== "boolean" ||
    !isWorkerComplaintRoutingTier(raw.routing_tier) ||
    typeof raw.title !== "string" ||
    typeof raw.description !== "string" ||
    !isWorkerComplaintStatus(raw.status) ||
    entry_id === undefined ||
    project_id === undefined ||
    project_name === undefined ||
    resolution_summary === undefined ||
    assigned_app_user_id === undefined ||
    resolved_by_app_user_id === undefined ||
    escalated_at === undefined ||
    typeof raw.can_escalate_to_hr_bod !== "boolean" ||
    typeof raw.can_update_status !== "boolean" ||
    version === null ||
    version < 1 ||
    typeof raw.created_at !== "string" ||
    typeof raw.updated_at !== "string" ||
    resolved_at === undefined ||
    !Array.isArray(raw.photos) ||
    !Array.isArray(raw.messages)
  ) {
    return null;
  }
  const photos: WorkerComplaintPhoto[] = [];
  for (const ph of raw.photos) {
    const projected = projectWorkerComplaintPhoto(ph);
    if (!projected) return null;
    photos.push(projected);
  }
  const messages: WorkerComplaintBiMessage[] = [];
  for (const m of raw.messages) {
    const projected = projectWorkerComplaintBiMessage(m);
    if (!projected) return null;
    messages.push(projected);
  }
  const detail: WorkerComplaintBiDetail = {
    complaint_id: raw.complaint_id,
    complaint_code: raw.complaint_code,
    worker_account_id: raw.worker_account_id,
    worker_id,
    worker_display_name,
    worker_code,
    cccd_masked,
    category: raw.category,
    is_confidential_to_pm: raw.is_confidential_to_pm,
    routing_tier: raw.routing_tier,
    title: raw.title,
    description: raw.description,
    status: raw.status,
    entry_id,
    project_id,
    project_name,
    resolution_summary,
    assigned_app_user_id,
    resolved_by_app_user_id,
    escalated_at,
    can_escalate_to_hr_bod: raw.can_escalate_to_hr_bod,
    can_update_status: raw.can_update_status,
    version,
    created_at: raw.created_at,
    updated_at: raw.updated_at,
    resolved_at,
    photos,
    messages,
  };
  if (!projectOptionalRoutingAndAppealFields(raw, detail)) {
    return null;
  }
  if (raw.closed_by_role_kind !== undefined) {
    if (raw.closed_by_role_kind !== null && !isWorkerComplaintClosedByRoleKind(raw.closed_by_role_kind)) {
      return null;
    }
    detail.closed_by_role_kind = raw.closed_by_role_kind;
  }
  if (raw.quality_verdict !== undefined) {
    if (raw.quality_verdict !== null && !isWorkerComplaintQualityVerdict(raw.quality_verdict)) {
      return null;
    }
    detail.quality_verdict = raw.quality_verdict;
  }
  if (raw.quality_verdict_note !== undefined) {
    const val = readNullableString(raw.quality_verdict_note);
    if (val === undefined) return null;
    detail.quality_verdict_note = val;
  }
  if (raw.quality_verdict_by_app_user_id !== undefined) {
    const val = readNullableString(raw.quality_verdict_by_app_user_id);
    if (val === undefined) return null;
    detail.quality_verdict_by_app_user_id = val;
  }
  if (raw.quality_verdict_by_name !== undefined) {
    const val = readNullableString(raw.quality_verdict_by_name);
    if (val === undefined) return null;
    detail.quality_verdict_by_name = val;
  }
  if (raw.quality_verdict_at !== undefined) {
    const val = readNullableString(raw.quality_verdict_at);
    if (val === undefined) return null;
    detail.quality_verdict_at = val;
  }
  if (raw.target_pm_app_user_id !== undefined) {
    const val = readNullableString(raw.target_pm_app_user_id);
    if (val === undefined) return null;
    detail.target_pm_app_user_id = val;
  }
  if (raw.target_pm_display_name !== undefined) {
    const val = readNullableString(raw.target_pm_display_name);
    if (val === undefined) return null;
    detail.target_pm_display_name = val;
  }
  if (raw.can_claim !== undefined) {
    if (typeof raw.can_claim !== "boolean") return null;
    detail.can_claim = raw.can_claim;
  }
  if (raw.can_reassign !== undefined) {
    if (typeof raw.can_reassign !== "boolean") return null;
    detail.can_reassign = raw.can_reassign;
  }
  if (raw.can_set_quality_verdict !== undefined) {
    if (typeof raw.can_set_quality_verdict !== "boolean") return null;
    detail.can_set_quality_verdict = raw.can_set_quality_verdict;
  }
  return detail;
}

export function projectWorkerComplaintBiListPayload(
  raw: unknown,
): WorkerComplaintBiListPayload | null {
  if (!isPlainObject(raw)) return null;
  const counts = projectWorkerComplaintCounts(raw.counts);
  const access = projectWorkerComplaintBiAccess(raw.access);
  const total = readInt(raw.total);
  const limit = readInt(raw.limit);
  const offset = readInt(raw.offset);
  if (
    total === null ||
    limit === null ||
    offset === null ||
    !counts ||
    !access ||
    !Array.isArray(raw.items)
  ) {
    return null;
  }
  const items: WorkerComplaintBiListItem[] = [];
  for (const item of raw.items) {
    const projected = projectWorkerComplaintBiListItem(item);
    if (!projected) return null;
    items.push(projected);
  }
  const payload: WorkerComplaintBiListPayload = { total, limit, offset, counts, items, access };
  if (raw.assignable_staff !== undefined) {
    if (!Array.isArray(raw.assignable_staff)) return null;
    const staff: WorkerComplaintBiStaffOption[] = [];
    for (const entry of raw.assignable_staff) {
      const projected = projectWorkerComplaintBiStaffOption(entry);
      if (!projected) return null;
      staff.push(projected);
    }
    payload.assignable_staff = staff;
  }
  return payload;
}

export function projectWorkerComplaintAnalyticsPayload(
  raw: unknown,
): WorkerComplaintAnalyticsPayload | null {
  if (!isPlainObject(raw) || !isPlainObject(raw.range) || !isPlainObject(raw.summary)) {
    return null;
  }
  const from_date = readNullableString(raw.range.from_date);
  const to_date = readNullableString(raw.range.to_date);
  if (from_date === undefined || to_date === undefined) return null;

  const s = raw.summary;
  const sTotal = readInt(s.total);
  const sOpen = readInt(s.open);
  const sInProgress = readInt(s.in_progress);
  const sResolved = readInt(s.resolved);
  const sRejected = readInt(s.rejected);
  const sHrBodOnly = readInt(s.hr_bod_only);
  const sAppealed = readInt(s.appealed);
  const sUnassigned = readInt(s.unassigned);
  const sValid = readInt(s.verdict_valid);
  const sPartial = readInt(s.verdict_partially_valid);
  const sUnfounded = readInt(s.verdict_unfounded);
  const sSpam = readInt(s.verdict_spam_duplicate);
  const sUnrated = readInt(s.verdict_unrated);
  const sValidRate = readNullableNumber(s.valid_rate_pct);
  const sSpamRate = readNullableNumber(s.unfounded_or_spam_rate_pct);
  const sAvgHours = readNullableNumber(s.avg_resolution_hours);

  if (
    sTotal === null ||
    sOpen === null ||
    sInProgress === null ||
    sResolved === null ||
    sRejected === null ||
    sHrBodOnly === null ||
    sAppealed === null ||
    sUnassigned === null ||
    sValid === null ||
    sPartial === null ||
    sUnfounded === null ||
    sSpam === null ||
    sUnrated === null ||
    sValidRate === undefined ||
    sSpamRate === undefined ||
    sAvgHours === undefined ||
    !Array.isArray(raw.project_matrix) ||
    !Array.isArray(raw.pm_scorecard) ||
    !Array.isArray(raw.worker_quality) ||
    !Array.isArray(raw.assignable_staff)
  ) {
    return null;
  }

  const project_matrix: WorkerComplaintAnalyticsProjectRow[] = [];
  for (const row of raw.project_matrix) {
    if (!isPlainObject(row)) return null;
    const project_id = readNullableString(row.project_id);
    const project_name = readString(row.project_name);
    const total = readInt(row.total);
    const open = readInt(row.open);
    const in_progress = readInt(row.in_progress);
    const resolved = readInt(row.resolved);
    const rejected = readInt(row.rejected);
    const attendance = readInt(row.attendance);
    const payroll_advance = readInt(row.payroll_advance);
    const workplace_environment = readInt(row.workplace_environment);
    const project_manager = readInt(row.project_manager);
    const other = readInt(row.other);
    const appealed = readInt(row.appealed);
    const verdict_valid = readInt(row.verdict_valid);
    const verdict_partially_valid = readInt(row.verdict_partially_valid);
    const verdict_unfounded = readInt(row.verdict_unfounded);
    const verdict_spam_duplicate = readInt(row.verdict_spam_duplicate);
    const verdict_unrated = readInt(row.verdict_unrated);
    const valid_rate_pct = readNullableNumber(row.valid_rate_pct);
    if (
      project_id === undefined ||
      project_name === null ||
      total === null ||
      open === null ||
      in_progress === null ||
      resolved === null ||
      rejected === null ||
      attendance === null ||
      payroll_advance === null ||
      workplace_environment === null ||
      project_manager === null ||
      other === null ||
      appealed === null ||
      verdict_valid === null ||
      verdict_partially_valid === null ||
      verdict_unfounded === null ||
      verdict_spam_duplicate === null ||
      verdict_unrated === null ||
      valid_rate_pct === undefined
    ) {
      return null;
    }
    project_matrix.push({
      project_id,
      project_name,
      total,
      open,
      in_progress,
      resolved,
      rejected,
      attendance,
      payroll_advance,
      workplace_environment,
      project_manager,
      other,
      appealed,
      verdict_valid,
      verdict_partially_valid,
      verdict_unfounded,
      verdict_spam_duplicate,
      verdict_unrated,
      valid_rate_pct,
    });
  }

  const pm_scorecard: WorkerComplaintAnalyticsPmRow[] = [];
  for (const row of raw.pm_scorecard) {
    if (!isPlainObject(row)) return null;
    const pm_display_name = readString(row.pm_display_name);
    const pm_phone = readNullableString(row.pm_phone);
    const direct_pm_complaints = readInt(row.direct_pm_complaints);
    const total_project_complaints = readInt(row.total_project_complaints);
    const appealed_complaints = readInt(row.appealed_complaints);
    const verdict_valid = readInt(row.verdict_valid);
    const verdict_partially_valid = readInt(row.verdict_partially_valid);
    const verdict_unfounded = readInt(row.verdict_unfounded);
    const verdict_spam_duplicate = readInt(row.verdict_spam_duplicate);
    const handled_count = readInt(row.handled_count);
    const avg_resolution_hours = readNullableNumber(row.avg_resolution_hours);
    if (
      !isUuid(row.pm_app_user_id) ||
      pm_display_name === null ||
      pm_phone === undefined ||
      !Array.isArray(row.managed_project_ids) ||
      !row.managed_project_ids.every((p) => typeof p === "string") ||
      !Array.isArray(row.managed_project_names) ||
      !row.managed_project_names.every((p) => typeof p === "string") ||
      direct_pm_complaints === null ||
      total_project_complaints === null ||
      appealed_complaints === null ||
      verdict_valid === null ||
      verdict_partially_valid === null ||
      verdict_unfounded === null ||
      verdict_spam_duplicate === null ||
      handled_count === null ||
      avg_resolution_hours === undefined
    ) {
      return null;
    }
    pm_scorecard.push({
      pm_app_user_id: row.pm_app_user_id,
      pm_display_name,
      pm_phone,
      managed_project_ids: [...row.managed_project_ids],
      managed_project_names: [...row.managed_project_names],
      direct_pm_complaints,
      total_project_complaints,
      appealed_complaints,
      verdict_valid,
      verdict_partially_valid,
      verdict_unfounded,
      verdict_spam_duplicate,
      handled_count,
      avg_resolution_hours,
    });
  }

  const worker_quality: WorkerComplaintAnalyticsWorkerRow[] = [];
  for (const row of raw.worker_quality) {
    if (!isPlainObject(row)) return null;
    const worker_id = readNullableString(row.worker_id);
    const worker_display_name = readString(row.worker_display_name);
    const worker_code = readNullableString(row.worker_code);
    const cccd_masked = readNullableString(row.cccd_masked);
    const total = readInt(row.total);
    const appealed = readInt(row.appealed);
    const verdict_valid = readInt(row.verdict_valid);
    const verdict_partially_valid = readInt(row.verdict_partially_valid);
    const verdict_unfounded = readInt(row.verdict_unfounded);
    const verdict_spam_duplicate = readInt(row.verdict_spam_duplicate);
    const verdict_unrated = readInt(row.verdict_unrated);
    const valid_rate_pct = readNullableNumber(row.valid_rate_pct);
    const unfounded_or_spam_rate_pct = readNullableNumber(row.unfounded_or_spam_rate_pct);
    const last_complaint_at = readString(row.last_complaint_at);
    if (
      !isUuid(row.worker_account_id) ||
      worker_id === undefined ||
      worker_display_name === null ||
      worker_code === undefined ||
      cccd_masked === undefined ||
      total === null ||
      appealed === null ||
      verdict_valid === null ||
      verdict_partially_valid === null ||
      verdict_unfounded === null ||
      verdict_spam_duplicate === null ||
      verdict_unrated === null ||
      valid_rate_pct === undefined ||
      unfounded_or_spam_rate_pct === undefined ||
      last_complaint_at === null
    ) {
      return null;
    }
    worker_quality.push({
      worker_account_id: row.worker_account_id,
      worker_id,
      worker_display_name,
      worker_code,
      cccd_masked,
      total,
      appealed,
      verdict_valid,
      verdict_partially_valid,
      verdict_unfounded,
      verdict_spam_duplicate,
      verdict_unrated,
      valid_rate_pct,
      unfounded_or_spam_rate_pct,
      last_complaint_at,
    });
  }

  const assignable_staff: WorkerComplaintBiStaffOption[] = [];
  for (const entry of raw.assignable_staff) {
    const projected = projectWorkerComplaintBiStaffOption(entry);
    if (!projected) return null;
    assignable_staff.push(projected);
  }

  return {
    range: { from_date, to_date },
    summary: {
      total: sTotal,
      open: sOpen,
      in_progress: sInProgress,
      resolved: sResolved,
      rejected: sRejected,
      hr_bod_only: sHrBodOnly,
      appealed: sAppealed,
      unassigned: sUnassigned,
      verdict_valid: sValid,
      verdict_partially_valid: sPartial,
      verdict_unfounded: sUnfounded,
      verdict_spam_duplicate: sSpam,
      verdict_unrated: sUnrated,
      valid_rate_pct: sValidRate,
      unfounded_or_spam_rate_pct: sSpamRate,
      avg_resolution_hours: sAvgHours,
    },
    project_matrix,
    pm_scorecard,
    worker_quality,
    assignable_staff,
  };
}

export function projectWorkerComplaintPhotoMeta(raw: unknown): WorkerComplaintPhotoMeta | null {
  if (!isPlainObject(raw)) return null;
  if (
    !isUuid(raw.photo_id) ||
    !isUuid(raw.complaint_id) ||
    typeof raw.storage_bucket !== "string" ||
    typeof raw.storage_key !== "string" ||
    (raw.mime_type !== "image/jpeg" &&
      raw.mime_type !== "image/png" &&
      raw.mime_type !== "image/webp") ||
    typeof raw.size_bytes !== "number" ||
    !Number.isSafeInteger(raw.size_bytes) ||
    raw.size_bytes < 1 ||
    typeof raw.sha256 !== "string" ||
    !/^[0-9a-f]{64}$/.test(raw.sha256)
  ) {
    return null;
  }
  return {
    photo_id: raw.photo_id,
    complaint_id: raw.complaint_id,
    storage_bucket: raw.storage_bucket,
    storage_key: raw.storage_key,
    mime_type: raw.mime_type,
    size_bytes: raw.size_bytes,
    sha256: raw.sha256,
  };
}
