/**
 * Approval Hub (Phase 1 + Phase 2) — Shared contract, strict parsers,
 * fail-closed response projectors, and sanitized Vietnamese error messages.
 *
 * Pure module (no server-only / node:* imports) so UI components and UI tests
 * can import types and helpers directly.
 */

import {
  validateWorkflowNodes,
  type ApprovalWorkflowNode,
} from "./workflow-validator.ts";

export const APPROVAL_DEFAULT_LIMIT = 50;
export const APPROVAL_MAX_LIMIT = 100;
export const APPROVAL_MAX_OFFSET = 100_000;
export const APPROVAL_SEARCH_MAX_LENGTH = 200;
export const APPROVAL_TEXT_MAX_LENGTH = 240;
export const APPROVAL_NOTE_MAX_LENGTH = 4000;
export const APPROVAL_MAX_JSON_BYTES = 64 * 1024;
export const APPROVAL_PROJECT_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;
export const APPROVAL_UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const APPROVAL_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

const CONTROL_CHAR_PATTERN = /[\x00-\x1F\x7F]/;
const MULTILINE_CONTROL_CHAR_PATTERN = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/;
const DECIMAL_STRING_PATTERN = /^-?\d+(?:\.\d+)?$/;
const TEMPLATE_CODE_PATTERN = /^[A-Z][A-Z0-9_]{1,63}$/;

export const APPROVAL_SOURCE_KINDS = [
  "SALARY_ADVANCE",
  "LEAVE_REQUEST",
  "ATTENDANCE_EXPLANATION",
  "CRM_DISPUTE",
  "CHANGE_REQUEST",
  "WORK_REPORT",
] as const;
export type ApprovalSourceKind = (typeof APPROVAL_SOURCE_KINDS)[number];

export const APPROVAL_DYNAMIC_TEMPLATE_CODES = [
  "PROCUREMENT_EXPENSE",
  "STAFF_SALARY_ADVANCE",
  "WORKDAY_RECONCILIATION",
  "WORKER_DISPUTE",
] as const;
export type ApprovalDynamicTemplateCode = (typeof APPROVAL_DYNAMIC_TEMPLATE_CODES)[number];

export const APPROVAL_INBOX_FILTER_SOURCE_KINDS = [
  ...APPROVAL_SOURCE_KINDS,
  ...APPROVAL_DYNAMIC_TEMPLATE_CODES,
] as const;
export type ApprovalInboxSourceKind = (typeof APPROVAL_INBOX_FILTER_SOURCE_KINDS)[number];

export const APPROVAL_INBOX_TABS = [
  "ACTION_REQUIRED",
  "MY_SUBMITTED",
  "MONITORING",
] as const;
export type ApprovalInboxTab = (typeof APPROVAL_INBOX_TABS)[number];

export const APPROVAL_REQUEST_STATUSES = [
  "DRAFT",
  "IN_PROGRESS",
  "CHANGES_REQUESTED",
  "COMPLETED",
  "REJECTED",
  "WITHDRAWN",
] as const;
export type ApprovalRequestStatus = (typeof APPROVAL_REQUEST_STATUSES)[number];

export const APPROVAL_SETTLEMENT_MODES = ["NONE", "RECEIPT_SETTLEMENT"] as const;
export type ApprovalSettlementMode = (typeof APPROVAL_SETTLEMENT_MODES)[number];

export const APPROVAL_TASK_ACTIONS = [
  "APPROVE",
  "REQUEST_CHANGES",
  "REJECT",
  "DISBURSE",
  "SUBMIT_EVIDENCE",
] as const;
export type ApprovalTaskAction = (typeof APPROVAL_TASK_ACTIONS)[number];

export const APPROVAL_DELEGATION_ACTIONS = ["UPSERT", "REVOKE"] as const;
export type ApprovalDelegationAction = (typeof APPROVAL_DELEGATION_ACTIONS)[number];

export const APPROVAL_ERROR_CODES = [
  "UNAUTHENTICATED",
  "ACTOR_NOT_AVAILABLE",
  "APPROVAL_FORBIDDEN",
  "APPROVAL_INVALID_QUERY",
  "APPROVAL_UNAVAILABLE",
  "DISALLOWED_AUTHORITY_HEADER",
  "CSRF_REJECTED",
  "CONTENT_TYPE_INVALID",
  "BODY_INVALID",
  "CLIENT_AUTHORITY_FIELD_FORBIDDEN",
  "IDEMPOTENCY_KEY_MISMATCH",
  "IDEMPOTENCY_CONFLICT",
  "VERSION_CONFLICT",
  "APPROVAL_INPUT_INVALID",
  "APPROVAL_NOT_FOUND",
  "APPROVAL_SPENDING_REQUIRES_BOD",
  "APPROVAL_NODE_UNRESOLVED",
  "APPROVAL_INVALID_WORKFLOW",
  "APPROVAL_DELEGATION_CYCLE",
  "APPROVAL_ATTACHMENT_INVALID",
  "APPROVAL_STORAGE_UNAVAILABLE",
] as const;
export type ApprovalErrorCode = (typeof APPROVAL_ERROR_CODES)[number];

export const APPROVAL_ERROR_MESSAGES: Readonly<Record<ApprovalErrorCode, string>> =
  Object.freeze({
    UNAUTHENTICATED: "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.",
    ACTOR_NOT_AVAILABLE: "Tài khoản chưa được kích hoạt hoặc không hợp lệ.",
    APPROVAL_FORBIDDEN: "Tài khoản không có quyền truy cập hoặc thực hiện thao tác phê duyệt này.",
    APPROVAL_INVALID_QUERY: "Tham số lọc danh sách phê duyệt không hợp lệ.",
    APPROVAL_UNAVAILABLE: "Trung tâm Phê duyệt tạm thời gián đoạn. Vui lòng thử lại sau.",
    DISALLOWED_AUTHORITY_HEADER: "Yêu cầu chứa header phân quyền không được phép.",
    CSRF_REJECTED: "Yêu cầu không hợp lệ (sai nguồn gốc truy cập).",
    CONTENT_TYPE_INVALID: "Định dạng dữ liệu yêu cầu phải là JSON.",
    BODY_INVALID: "Dữ liệu gửi lên không đúng định dạng JSON hợp lệ.",
    CLIENT_AUTHORITY_FIELD_FORBIDDEN: "Dữ liệu gửi lên chứa trường phân quyền không được phép.",
    IDEMPOTENCY_KEY_MISMATCH: "Khóa chống gửi trùng (Idempotency-Key) không khớp.",
    IDEMPOTENCY_CONFLICT: "Khóa chống gửi trùng đã được sử dụng cho một thao tác khác.",
    VERSION_CONFLICT: "Phiếu đã được cập nhật bởi người khác. Vui lòng tải lại trước khi thao tác.",
    APPROVAL_INPUT_INVALID: "Dữ liệu đề xuất hoặc thao tác không hợp lệ.",
    APPROVAL_NOT_FOUND: "Không tìm thấy phiếu, phiên bản quy trình hoặc tệp đính kèm yêu cầu.",
    APPROVAL_SPENDING_REQUIRES_BOD:
      "Mẫu chi tiêu bắt buộc có ít nhất 1 bước BoD duyệt đứng trước bước Chi tiền.",
    APPROVAL_NODE_UNRESOLVED:
      "Không tìm thấy người xử lý hợp lệ (kể cả người dự phòng) cho bước tiếp theo.",
    APPROVAL_INVALID_WORKFLOW: "Cấu trúc node quy trình phê duyệt không hợp lệ.",
    APPROVAL_DELEGATION_CYCLE: "Không thể ủy quyền cho chính mình hoặc tạo vòng lặp ủy quyền.",
    APPROVAL_ATTACHMENT_INVALID:
      "Tệp đính kèm không hợp lệ (chỉ hỗ trợ PDF, JPG, PNG, WebP tối đa 15MB).",
    APPROVAL_STORAGE_UNAVAILABLE: "Kho lưu trữ chứng từ tạm thời gián đoạn. Vui lòng thử lại sau.",
  });

export function approvalErrorMessage(code: ApprovalErrorCode): string {
  return APPROVAL_ERROR_MESSAGES[code] ?? APPROVAL_ERROR_MESSAGES.APPROVAL_UNAVAILABLE;
}

export function approvalHttpStatusForError(code: ApprovalErrorCode): number {
  switch (code) {
    case "UNAUTHENTICATED":
      return 401;
    case "ACTOR_NOT_AVAILABLE":
    case "APPROVAL_FORBIDDEN":
    case "DISALLOWED_AUTHORITY_HEADER":
    case "CSRF_REJECTED":
      return 403;
    case "APPROVAL_NOT_FOUND":
      return 404;
    case "VERSION_CONFLICT":
    case "IDEMPOTENCY_CONFLICT":
      return 409;
    case "APPROVAL_INVALID_QUERY":
    case "CONTENT_TYPE_INVALID":
    case "BODY_INVALID":
    case "CLIENT_AUTHORITY_FIELD_FORBIDDEN":
    case "IDEMPOTENCY_KEY_MISMATCH":
    case "APPROVAL_INPUT_INVALID":
    case "APPROVAL_SPENDING_REQUIRES_BOD":
    case "APPROVAL_NODE_UNRESOLVED":
    case "APPROVAL_INVALID_WORKFLOW":
    case "APPROVAL_DELEGATION_CYCLE":
    case "APPROVAL_ATTACHMENT_INVALID":
      return 400;
    case "APPROVAL_STORAGE_UNAVAILABLE":
    case "APPROVAL_UNAVAILABLE":
    default:
      return 503;
  }
}

export function isApprovalUuid(value: unknown): value is string {
  return typeof value === "string" && APPROVAL_UUID_PATTERN.test(value);
}

// ---------------------------------------------------------------------------
// Phase 1 Inbox & Counts Types
// ---------------------------------------------------------------------------

export type ApprovalInboxItem = {
  item_uid: string;
  source_kind: string;
  source_id: string;
  title: string;
  subtitle: string | null;
  requester_name: string | null;
  requester_code: string | null;
  project_id: string | null;
  project_name: string | null;
  status_code: string;
  status_label: string;
  amount_vnd: string | null;
  action_required: boolean;
  deep_link_path: string;
  quick_actions: string[];
  version: number | null;
  created_at: string;
  updated_at: string;
  meta: Record<string, unknown>;
};

export type ApprovalInboxResult = {
  total_count: number;
  limit: number;
  offset: number;
  has_more: boolean;
  items: ApprovalInboxItem[];
};

export type ApprovalCountsBySource = Record<ApprovalSourceKind, number> &
  Record<string, number>;

export type ApprovalCountsResult = {
  action_required_total: number;
  my_submitted_open: number;
  monitoring_total: number;
  by_source: ApprovalCountsBySource;
};

export type ApprovalInboxQuery = {
  tab: ApprovalInboxTab;
  source_kind: string | null;
  project_id: string | null;
  search: string | null;
  limit: number;
  offset: number;
};

export type ApprovalParsed<T> =
  | { ok: true; value: T }
  | { ok: false; code: ApprovalErrorCode };

// ---------------------------------------------------------------------------
// Phase 2 Dynamic Workflow Engine Types
// ---------------------------------------------------------------------------

export type ApprovalActorAccess = {
  app_user_id: string;
  display_name: string | null;
  employee_code: string | null;
  is_full_admin: boolean;
  is_config_admin: boolean;
  is_finance_reviewer: boolean;
  is_bod_approver: boolean;
  is_auditor: boolean;
  can_config_workflows: boolean;
  can_view_all_monitoring: boolean;
  roles: string[];
};

export type ApprovalTemplate = {
  template_id: string;
  template_code: string;
  name: string;
  description: string | null;
  is_spending_flow: boolean;
  allow_worker_requester: boolean;
  active_version_id: string | null;
  active_version_no: number | null;
  form_schema: Record<string, unknown>;
  is_active: boolean;
  created_at: string | null;
  updated_at: string | null;
};

export type ApprovalWorkflowVersion = {
  version_id: string;
  template_id: string;
  version_no: number;
  title: string | null;
  status: string;
  nodes_json: ApprovalWorkflowNode[];
  created_at: string | null;
  updated_at: string | null;
  published_at: string | null;
};

export type ApprovalTemplateVersionsResult = {
  template: ApprovalTemplate;
  versions: ApprovalWorkflowVersion[];
};

export type ApprovalDryRunAssignee = {
  app_user_id: string;
  display_name: string | null;
  employee_code: string | null;
  delegated_from_app_user_id: string | null;
  resolved_source_kind: string | null;
};

export type ApprovalDryRunStep = {
  node_key: string;
  node_position: number;
  title: string;
  node_type: string;
  requires_bod_role: boolean;
  consensus_mode: string;
  will_run: boolean;
  skip_reason: string | null;
  assignees: ApprovalDryRunAssignee[];
};

export type ApprovalDryRunResult = {
  version_id: string;
  template_code: string;
  steps: ApprovalDryRunStep[];
};

export type ApprovalDirectoryUser = {
  app_user_id: string;
  display_name: string | null;
  employee_code: string | null;
  department_name: string | null;
};

export type ApprovalDirectoryGroup = {
  group_id: string;
  code: string;
  name: string;
};

export type ApprovalDirectoryModuleRole = {
  module_code: string;
  role_code: string;
  label: string;
};

export type ApprovalAssigneeDirectory = {
  users: ApprovalDirectoryUser[];
  groups: ApprovalDirectoryGroup[];
  module_roles: ApprovalDirectoryModuleRole[];
};

export type ApprovalRequestRecord = {
  request_id: string;
  request_code: string;
  template_id: string | null;
  template_code: string;
  template_name: string | null;
  workflow_version_id: string | null;
  status: string;
  title: string;
  summary: string | null;
  requester_app_user_id: string | null;
  requester_name: string | null;
  requester_code: string | null;
  department_id: string | null;
  department_name: string | null;
  project_id: string | null;
  project_name: string | null;
  amount_vnd: string;
  disbursed_amount_vnd: string | null;
  settled_amount_vnd: string | null;
  settlement_delta_vnd: string | null;
  settlement_mode: string | null;
  early_close_on_disburse: boolean;
  parent_request_id: string | null;
  batch_submission_id: string | null;
  period_id: string | null;
  compensation_amount_vnd: string | null;
  current_iteration: number;
  current_node_key: string | null;
  current_node_title: string | null;
  current_node_type: string | null;
  blueprint_snapshot: unknown[];
  form_data: Record<string, unknown>;
  version: number;
  submitted_at: string | null;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
};

export type ApprovalIterationRecord = {
  iteration_id: string;
  iteration_no: number;
  status: string;
  submitted_at: string | null;
  completed_at: string | null;
  summary: string | null;
};

export type ApprovalTaskRecord = {
  task_id: string;
  iteration_no: number;
  node_key: string;
  node_position: number;
  node_title: string;
  node_type: string;
  consensus_mode: string;
  status: string;
  assignee_app_user_id: string | null;
  assignee_name: string | null;
  assignee_code: string | null;
  delegated_from_app_user_id: string | null;
  resolved_source_kind: string | null;
  skip_reason: string | null;
  due_at: string | null;
  decided_at: string | null;
  decision_note: string | null;
  ai_verdict: string | null;
  ai_review_summary: string | null;
};

export type ApprovalEventRecord = {
  event_id: string;
  event_type: string;
  actor_kind: string;
  actor_app_user_id: string | null;
  actor_name: string | null;
  node_key: string | null;
  note: string | null;
  payload: Record<string, unknown>;
  created_at: string;
};

export type ApprovalAttachmentRecord = {
  attachment_id: string;
  request_id: string;
  task_id: string | null;
  attachment_kind: string;
  file_name: string;
  mime_type: string;
  byte_size: number;
  sha256: string;
  uploaded_by_app_user_id: string | null;
  uploaded_by_name: string | null;
  created_at: string;
};

export type ApprovalAttachmentInternalMeta = ApprovalAttachmentRecord & {
  storage_key: string;
};

export type ApprovalChildRequestSummary = {
  request_id: string;
  request_code: string;
  template_code: string;
  title: string;
  status: string;
  amount_vnd: string;
  created_at: string;
};

export type ApprovalRequestDetailResult = {
  request: ApprovalRequestRecord;
  iterations: ApprovalIterationRecord[];
  tasks: ApprovalTaskRecord[];
  events: ApprovalEventRecord[];
  attachments: ApprovalAttachmentRecord[];
  child_requests: ApprovalChildRequestSummary[];
  my_pending_task: ApprovalTaskRecord | null;
  allowed_actions: string[];
};

export type ApprovalSubmitResult = {
  request: ApprovalRequestRecord;
  new_task_assignee_ids: string[];
};

export type ApprovalDecideTaskResult = {
  request: ApprovalRequestRecord;
  task: ApprovalTaskRecord | null;
  child_supplement_request_id: string | null;
  new_task_assignee_ids: string[];
};

export type ApprovalDelegationRecord = {
  delegation_id: string;
  delegator_app_user_id: string;
  delegator_name: string | null;
  delegate_app_user_id: string;
  delegate_name: string | null;
  template_code: string | null;
  valid_from: string;
  valid_to: string;
  reason: string | null;
  is_active: boolean;
  created_at: string | null;
  updated_at: string | null;
};

export type ApprovalNotificationItem = {
  notification_id: string;
  request_id: string | null;
  request_code: string | null;
  notification_type: string;
  title: string;
  body: string | null;
  deep_link_path: string | null;
  is_read: boolean;
  created_at: string;
};

export type ApprovalNotificationsResult = {
  unread_count: number;
  items: ApprovalNotificationItem[];
};

export type ApprovalMarkNotificationsReadResult = {
  unread_count: number;
  marked_count: number;
};

export type ApprovalPushTarget = {
  app_user_id: string;
  platform: "android_fcm" | "ios_apns";
  device_id: string;
  push_token: string;
  apns_environment: "production" | "sandbox";
  app_bundle_id: string | null;
};

// ---------------------------------------------------------------------------
// Query & Body Parsers
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isOneOf<T extends string>(value: unknown, allowed: readonly T[]): value is T {
  return typeof value === "string" && (allowed as readonly string[]).includes(value);
}

const INBOX_QUERY_ALLOWED_KEYS = new Set([
  "tab",
  "source_kind",
  "project_id",
  "search",
  "limit",
  "offset",
]);

function parseIntQueryParam(
  raw: string | null,
  fallback: number,
  min: number,
  max: number,
): number | null {
  if (raw === null || raw === "") return fallback;
  if (!/^\d+$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n >= min && n <= max ? n : null;
}

function parseOptionalBoolParam(raw: string | null, fallback: boolean): boolean | null {
  if (raw === null || raw === "") return fallback;
  if (raw === "true" || raw === "1") return true;
  if (raw === "false" || raw === "0") return false;
  return null;
}

function normalizeSingleLineText(value: unknown, maxLen: number): string | null | undefined {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (trimmed === "") return null;
  if (trimmed.length > maxLen || CONTROL_CHAR_PATTERN.test(trimmed)) return undefined;
  return trimmed;
}

function normalizeMultilineText(value: unknown, maxLen: number): string | null | undefined {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (trimmed === "") return null;
  if (trimmed.length > maxLen || MULTILINE_CONTROL_CHAR_PATTERN.test(trimmed)) return undefined;
  return trimmed;
}

function parseNonNegInt(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function parseNonNegAmountVnd(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) && value >= 0 ? Math.round(value) : null;
  }
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    const n = Number(value.trim());
    return Number.isSafeInteger(n) && n >= 0 ? n : null;
  }
  return null;
}

export function parseApprovalInboxQuery(url: URL): ApprovalParsed<ApprovalInboxQuery> {
  const seen = new Set<string>();
  for (const key of url.searchParams.keys()) {
    if (!INBOX_QUERY_ALLOWED_KEYS.has(key) || seen.has(key)) {
      return { ok: false, code: "APPROVAL_INVALID_QUERY" };
    }
    seen.add(key);
  }

  const rawTab = url.searchParams.get("tab");
  const tab =
    rawTab === null || rawTab === ""
      ? "ACTION_REQUIRED"
      : isOneOf(rawTab, APPROVAL_INBOX_TABS)
        ? rawTab
        : null;
  if (tab === null) return { ok: false, code: "APPROVAL_INVALID_QUERY" };

  const rawSourceKind = url.searchParams.get("source_kind");
  const source_kind =
    rawSourceKind === null || rawSourceKind === ""
      ? null
      : isOneOf(rawSourceKind, APPROVAL_INBOX_FILTER_SOURCE_KINDS)
        ? rawSourceKind
        : undefined;
  if (source_kind === undefined) return { ok: false, code: "APPROVAL_INVALID_QUERY" };

  const rawProjectId = url.searchParams.get("project_id");
  let project_id: string | null = null;
  if (rawProjectId !== null && rawProjectId.trim() !== "") {
    const trimmed = rawProjectId.trim();
    if (!APPROVAL_PROJECT_ID_PATTERN.test(trimmed)) {
      return { ok: false, code: "APPROVAL_INVALID_QUERY" };
    }
    project_id = trimmed;
  }

  const search = normalizeSingleLineText(url.searchParams.get("search"), APPROVAL_SEARCH_MAX_LENGTH);
  if (search === undefined) return { ok: false, code: "APPROVAL_INVALID_QUERY" };

  const limit = parseIntQueryParam(
    url.searchParams.get("limit"),
    APPROVAL_DEFAULT_LIMIT,
    1,
    APPROVAL_MAX_LIMIT,
  );
  const offset = parseIntQueryParam(
    url.searchParams.get("offset"),
    0,
    0,
    APPROVAL_MAX_OFFSET,
  );
  if (limit === null || offset === null) {
    return { ok: false, code: "APPROVAL_INVALID_QUERY" };
  }

  return {
    ok: true,
    value: {
      tab,
      source_kind,
      project_id,
      search,
      limit,
      offset,
    },
  };
}

export function parseApprovalCountsQuery(url: URL): ApprovalParsed<Record<string, never>> {
  if (!url.searchParams.keys().next().done) {
    return { ok: false, code: "APPROVAL_INVALID_QUERY" };
  }
  return { ok: true, value: {} };
}

export function parseIncludeInactiveQuery(url: URL): ApprovalParsed<{ include_inactive: boolean }> {
  const seen = new Set<string>();
  for (const key of url.searchParams.keys()) {
    if (key !== "include_inactive" || seen.has(key)) {
      return { ok: false, code: "APPROVAL_INVALID_QUERY" };
    }
    seen.add(key);
  }
  const include_inactive = parseOptionalBoolParam(
    url.searchParams.get("include_inactive"),
    false,
  );
  if (include_inactive === null) return { ok: false, code: "APPROVAL_INVALID_QUERY" };
  return { ok: true, value: { include_inactive } };
}

export function parseApprovalNotificationsQuery(url: URL): ApprovalParsed<{ limit: number }> {
  const seen = new Set<string>();
  for (const key of url.searchParams.keys()) {
    if (key !== "limit" || seen.has(key)) {
      return { ok: false, code: "APPROVAL_INVALID_QUERY" };
    }
    seen.add(key);
  }
  const limit = parseIntQueryParam(url.searchParams.get("limit"), 30, 1, 100);
  if (limit === null) return { ok: false, code: "APPROVAL_INVALID_QUERY" };
  return { ok: true, value: { limit } };
}

export type CreateOrUpdateRequestBody = {
  request_id: string | null;
  expected_version: number | null;
  template_code: string | null;
  title: string | null;
  summary: string | null;
  department_id: string | null;
  amount_vnd: number;
  project_id: string | null;
  form_data: Record<string, unknown>;
  idempotency_key: string | null;
};

const CREATE_REQUEST_ALLOWED_KEYS = new Set([
  "template_code",
  "title",
  "summary",
  "department_id",
  "amount_vnd",
  "project_id",
  "settlement_mode",
  "form_data",
  "idempotency_key",
]);

const UPDATE_REQUEST_ALLOWED_KEYS = new Set([
  "expected_version",
  "title",
  "summary",
  "department_id",
  "amount_vnd",
  "project_id",
  "settlement_mode",
  "form_data",
  "idempotency_key",
]);

export function parseCreateRequestBody(body: unknown): ApprovalParsed<CreateOrUpdateRequestBody> {
  if (!isRecord(body)) return { ok: false, code: "APPROVAL_INPUT_INVALID" };
  if (Object.keys(body).some((k) => !CREATE_REQUEST_ALLOWED_KEYS.has(k))) {
    return { ok: false, code: "APPROVAL_INPUT_INVALID" };
  }
  const template_code =
    typeof body.template_code === "string" && TEMPLATE_CODE_PATTERN.test(body.template_code.trim())
      ? body.template_code.trim()
      : null;
  const title = normalizeSingleLineText(body.title, APPROVAL_TEXT_MAX_LENGTH);
  const summary = normalizeMultilineText(body.summary, APPROVAL_NOTE_MAX_LENGTH);
  const department_id =
    body.department_id === undefined || body.department_id === null || body.department_id === ""
      ? null
      : isApprovalUuid(body.department_id)
        ? body.department_id.toLowerCase()
        : undefined;
  const project_id =
    body.project_id === undefined || body.project_id === null || body.project_id === ""
      ? null
      : typeof body.project_id === "string" && APPROVAL_PROJECT_ID_PATTERN.test(body.project_id.trim())
        ? body.project_id.trim()
        : undefined;
  const amount_vnd =
    body.amount_vnd === undefined ? 0 : parseNonNegAmountVnd(body.amount_vnd);
  const idempotency_key =
    body.idempotency_key === undefined || body.idempotency_key === null
      ? null
      : isApprovalUuid(body.idempotency_key)
        ? body.idempotency_key.toLowerCase()
        : undefined;

  if (
    !template_code ||
    !title ||
    summary === undefined ||
    department_id === undefined ||
    project_id === undefined ||
    amount_vnd === null ||
    idempotency_key === undefined
  ) {
    return { ok: false, code: "APPROVAL_INPUT_INVALID" };
  }

  let form_data: Record<string, unknown> = {};
  if (body.form_data !== undefined && body.form_data !== null) {
    if (!isRecord(body.form_data)) return { ok: false, code: "APPROVAL_INPUT_INVALID" };
    form_data = { ...body.form_data };
  }
  if (body.settlement_mode !== undefined && body.settlement_mode !== null) {
    if (!isOneOf(body.settlement_mode, APPROVAL_SETTLEMENT_MODES)) {
      return { ok: false, code: "APPROVAL_INPUT_INVALID" };
    }
    form_data.settlement_mode = body.settlement_mode;
  }

  return {
    ok: true,
    value: {
      request_id: null,
      expected_version: null,
      template_code,
      title,
      summary,
      department_id,
      amount_vnd,
      project_id,
      form_data,
      idempotency_key,
    },
  };
}

export function parseUpdateRequestBody(
  requestId: string,
  body: unknown,
): ApprovalParsed<CreateOrUpdateRequestBody> {
  if (!isApprovalUuid(requestId) || !isRecord(body)) {
    return { ok: false, code: "APPROVAL_INPUT_INVALID" };
  }
  if (Object.keys(body).some((k) => !UPDATE_REQUEST_ALLOWED_KEYS.has(k))) {
    return { ok: false, code: "APPROVAL_INPUT_INVALID" };
  }
  const expected_version = parseNonNegInt(body.expected_version);
  if (expected_version === null) return { ok: false, code: "APPROVAL_INPUT_INVALID" };

  const title = normalizeSingleLineText(body.title, APPROVAL_TEXT_MAX_LENGTH);
  const summary = normalizeMultilineText(body.summary, APPROVAL_NOTE_MAX_LENGTH);
  const department_id =
    body.department_id === undefined || body.department_id === null || body.department_id === ""
      ? null
      : isApprovalUuid(body.department_id)
        ? body.department_id.toLowerCase()
        : undefined;
  const project_id =
    body.project_id === undefined || body.project_id === null || body.project_id === ""
      ? null
      : typeof body.project_id === "string" && APPROVAL_PROJECT_ID_PATTERN.test(body.project_id.trim())
        ? body.project_id.trim()
        : undefined;
  const amount_vnd =
    body.amount_vnd === undefined ? 0 : parseNonNegAmountVnd(body.amount_vnd);
  const idempotency_key =
    body.idempotency_key === undefined || body.idempotency_key === null
      ? null
      : isApprovalUuid(body.idempotency_key)
        ? body.idempotency_key.toLowerCase()
        : undefined;

  if (
    title === undefined ||
    summary === undefined ||
    department_id === undefined ||
    project_id === undefined ||
    amount_vnd === null ||
    idempotency_key === undefined
  ) {
    return { ok: false, code: "APPROVAL_INPUT_INVALID" };
  }

  let form_data: Record<string, unknown> = {};
  if (body.form_data !== undefined && body.form_data !== null) {
    if (!isRecord(body.form_data)) return { ok: false, code: "APPROVAL_INPUT_INVALID" };
    form_data = { ...body.form_data };
  }
  if (body.settlement_mode !== undefined && body.settlement_mode !== null) {
    if (!isOneOf(body.settlement_mode, APPROVAL_SETTLEMENT_MODES)) {
      return { ok: false, code: "APPROVAL_INPUT_INVALID" };
    }
    form_data.settlement_mode = body.settlement_mode;
  }

  return {
    ok: true,
    value: {
      request_id: requestId.toLowerCase(),
      expected_version,
      template_code: null,
      title,
      summary,
      department_id,
      amount_vnd,
      project_id,
      form_data,
      idempotency_key,
    },
  };
}

export type SubmitRequestBody = {
  expected_version: number;
  idempotency_key: string | null;
};

export function parseSubmitRequestBody(body: unknown): ApprovalParsed<SubmitRequestBody> {
  if (!isRecord(body)) return { ok: false, code: "APPROVAL_INPUT_INVALID" };
  for (const key of Object.keys(body)) {
    if (key !== "expected_version" && key !== "idempotency_key") {
      return { ok: false, code: "APPROVAL_INPUT_INVALID" };
    }
  }
  const expected_version = parseNonNegInt(body.expected_version);
  const idempotency_key =
    body.idempotency_key === undefined || body.idempotency_key === null
      ? null
      : isApprovalUuid(body.idempotency_key)
        ? body.idempotency_key.toLowerCase()
        : undefined;
  if (expected_version === null || idempotency_key === undefined) {
    return { ok: false, code: "APPROVAL_INPUT_INVALID" };
  }
  return { ok: true, value: { expected_version, idempotency_key } };
}

export type WithdrawRequestBody = {
  expected_version: number;
  note: string | null;
};

export function parseWithdrawRequestBody(body: unknown): ApprovalParsed<WithdrawRequestBody> {
  if (!isRecord(body)) return { ok: false, code: "APPROVAL_INPUT_INVALID" };
  for (const key of Object.keys(body)) {
    if (key !== "expected_version" && key !== "note") {
      return { ok: false, code: "APPROVAL_INPUT_INVALID" };
    }
  }
  const expected_version = parseNonNegInt(body.expected_version);
  const note = normalizeMultilineText(body.note, APPROVAL_NOTE_MAX_LENGTH);
  if (expected_version === null || note === undefined) {
    return { ok: false, code: "APPROVAL_INPUT_INVALID" };
  }
  return { ok: true, value: { expected_version, note } };
}

export type DecideTaskBody = {
  expected_version: number;
  action: ApprovalTaskAction;
  note: string | null;
  idempotency_key: string | null;
  payload: Record<string, unknown>;
};

const DECIDE_ALLOWED_KEYS = new Set([
  "expected_version",
  "action",
  "note",
  "idempotency_key",
  "payload",
]);

const DECIDE_PAYLOAD_ALLOWED_KEYS = new Set([
  "disbursed_amount_vnd",
  "disbursement_method",
  "disbursement_reference",
  "early_close_on_disburse",
  "settled_amount_vnd",
]);

export function parseDecideTaskBody(body: unknown): ApprovalParsed<DecideTaskBody> {
  if (!isRecord(body)) return { ok: false, code: "APPROVAL_INPUT_INVALID" };
  if (Object.keys(body).some((k) => !DECIDE_ALLOWED_KEYS.has(k))) {
    return { ok: false, code: "APPROVAL_INPUT_INVALID" };
  }
  const expected_version = parseNonNegInt(body.expected_version);
  const action = isOneOf(body.action, APPROVAL_TASK_ACTIONS) ? body.action : null;
  const note = normalizeMultilineText(body.note, APPROVAL_NOTE_MAX_LENGTH);
  const idempotency_key =
    body.idempotency_key === undefined || body.idempotency_key === null
      ? null
      : isApprovalUuid(body.idempotency_key)
        ? body.idempotency_key.toLowerCase()
        : undefined;

  if (expected_version === null || !action || note === undefined || idempotency_key === undefined) {
    return { ok: false, code: "APPROVAL_INPUT_INVALID" };
  }

  if ((action === "REJECT" || action === "REQUEST_CHANGES") && !note) {
    return { ok: false, code: "APPROVAL_INPUT_INVALID" };
  }

  const payload: Record<string, unknown> = {};
  if (body.payload !== undefined && body.payload !== null) {
    if (!isRecord(body.payload)) return { ok: false, code: "APPROVAL_INPUT_INVALID" };
    for (const [k, v] of Object.entries(body.payload)) {
      if (!DECIDE_PAYLOAD_ALLOWED_KEYS.has(k)) {
        return { ok: false, code: "APPROVAL_INPUT_INVALID" };
      }
      if (k === "disbursed_amount_vnd" || k === "settled_amount_vnd") {
        if (v !== undefined && v !== null) {
          const parsedAmt = parseNonNegAmountVnd(v);
          if (parsedAmt === null) return { ok: false, code: "APPROVAL_INPUT_INVALID" };
          payload[k] = parsedAmt;
        }
      } else if (k === "early_close_on_disburse") {
        if (typeof v !== "boolean") return { ok: false, code: "APPROVAL_INPUT_INVALID" };
        payload[k] = v;
      } else if (k === "disbursement_method" || k === "disbursement_reference") {
        const clean = normalizeSingleLineText(v, APPROVAL_TEXT_MAX_LENGTH);
        if (clean === undefined) return { ok: false, code: "APPROVAL_INPUT_INVALID" };
        if (clean !== null) payload[k] = clean;
      }
    }
  }

  return {
    ok: true,
    value: {
      expected_version,
      action,
      note,
      idempotency_key,
      payload,
    },
  };
}

export function parseCommentBody(body: unknown): ApprovalParsed<{ note: string }> {
  if (!isRecord(body)) return { ok: false, code: "APPROVAL_INPUT_INVALID" };
  for (const key of Object.keys(body)) {
    if (key !== "note") return { ok: false, code: "APPROVAL_INPUT_INVALID" };
  }
  const note = normalizeMultilineText(body.note, APPROVAL_NOTE_MAX_LENGTH);
  if (!note) return { ok: false, code: "APPROVAL_INPUT_INVALID" };
  return { ok: true, value: { note } };
}

export type UpsertDelegationBody = {
  delegate_app_user_id: string;
  template_code: string | null;
  valid_from: string;
  valid_to: string;
  reason: string | null;
  action: ApprovalDelegationAction;
};

const DELEGATION_ALLOWED_KEYS = new Set([
  "delegate_app_user_id",
  "template_code",
  "valid_from",
  "valid_to",
  "reason",
  "action",
]);

export function parseUpsertDelegationBody(body: unknown): ApprovalParsed<UpsertDelegationBody> {
  if (!isRecord(body)) return { ok: false, code: "APPROVAL_INPUT_INVALID" };
  if (Object.keys(body).some((k) => !DELEGATION_ALLOWED_KEYS.has(k))) {
    return { ok: false, code: "APPROVAL_INPUT_INVALID" };
  }
  const delegate_app_user_id = isApprovalUuid(body.delegate_app_user_id)
    ? body.delegate_app_user_id.toLowerCase()
    : null;
  const template_code =
    body.template_code === undefined || body.template_code === null || body.template_code === ""
      ? null
      : typeof body.template_code === "string" && TEMPLATE_CODE_PATTERN.test(body.template_code.trim())
        ? body.template_code.trim()
        : undefined;
  const valid_from =
    typeof body.valid_from === "string" && APPROVAL_DATE_PATTERN.test(body.valid_from.trim())
      ? body.valid_from.trim()
      : null;
  const valid_to =
    typeof body.valid_to === "string" && APPROVAL_DATE_PATTERN.test(body.valid_to.trim())
      ? body.valid_to.trim()
      : null;
  const reason = normalizeMultilineText(body.reason, APPROVAL_NOTE_MAX_LENGTH);
  const action =
    body.action === undefined || body.action === null
      ? "UPSERT"
      : isOneOf(body.action, APPROVAL_DELEGATION_ACTIONS)
        ? body.action
        : null;

  if (
    !delegate_app_user_id ||
    template_code === undefined ||
    !valid_from ||
    !valid_to ||
    valid_to < valid_from ||
    reason === undefined ||
    !action
  ) {
    return { ok: false, code: "APPROVAL_INPUT_INVALID" };
  }

  return {
    ok: true,
    value: {
      delegate_app_user_id,
      template_code,
      valid_from,
      valid_to,
      reason,
      action,
    },
  };
}

export type MarkNotificationsReadBody = {
  notification_id: string | null;
  mark_all: boolean;
};

export function parseMarkNotificationsReadBody(
  body: unknown,
): ApprovalParsed<MarkNotificationsReadBody> {
  if (!isRecord(body)) return { ok: false, code: "APPROVAL_INPUT_INVALID" };
  for (const key of Object.keys(body)) {
    if (key !== "notification_id" && key !== "mark_all") {
      return { ok: false, code: "APPROVAL_INPUT_INVALID" };
    }
  }
  const notification_id =
    body.notification_id === undefined || body.notification_id === null
      ? null
      : isApprovalUuid(body.notification_id)
        ? body.notification_id.toLowerCase()
        : undefined;
  const mark_all =
    body.mark_all === undefined ? false : typeof body.mark_all === "boolean" ? body.mark_all : null;

  if (notification_id === undefined || mark_all === null) {
    return { ok: false, code: "APPROVAL_INPUT_INVALID" };
  }
  if (!mark_all && !notification_id) {
    return { ok: false, code: "APPROVAL_INPUT_INVALID" };
  }

  return { ok: true, value: { notification_id, mark_all } };
}

export type UpsertWorkflowVersionBody = {
  version_id: string | null;
  title: string | null;
  nodes_json: ApprovalWorkflowNode[];
};

export function parseUpsertWorkflowVersionBody(
  body: unknown,
  options: { versionId?: string | null; isSpendingFlow?: boolean } = {},
): ApprovalParsed<UpsertWorkflowVersionBody> {
  if (!isRecord(body)) return { ok: false, code: "APPROVAL_INVALID_WORKFLOW" };
  for (const key of Object.keys(body)) {
    if (key !== "version_id" && key !== "title" && key !== "nodes_json") {
      return { ok: false, code: "APPROVAL_INVALID_WORKFLOW" };
    }
  }
  const version_id =
    options.versionId !== undefined
      ? options.versionId
      : body.version_id === undefined || body.version_id === null
        ? null
        : isApprovalUuid(body.version_id)
          ? body.version_id.toLowerCase()
          : undefined;
  if (version_id === undefined) {
    return { ok: false, code: "APPROVAL_INVALID_WORKFLOW" };
  }

  const title = normalizeSingleLineText(body.title, APPROVAL_TEXT_MAX_LENGTH);
  if (title === undefined) return { ok: false, code: "APPROVAL_INVALID_WORKFLOW" };

  const validation = validateWorkflowNodes(body.nodes_json, {
    isSpendingFlow: options.isSpendingFlow ?? false,
  });
  if (!validation.ok) {
    return { ok: false, code: validation.code };
  }

  return {
    ok: true,
    value: {
      version_id,
      title,
      nodes_json: validation.nodes,
    },
  };
}

export function parseDryRunBody(body: unknown): ApprovalParsed<{ context: Record<string, unknown> }> {
  if (body === undefined || body === null) {
    return { ok: true, value: { context: {} } };
  }
  if (!isRecord(body)) return { ok: false, code: "APPROVAL_INPUT_INVALID" };
  const rawCtx = "context" in body ? body.context : body;
  if (!isRecord(rawCtx)) return { ok: false, code: "APPROVAL_INPUT_INVALID" };
  return { ok: true, value: { context: rawCtx } };
}

// ---------------------------------------------------------------------------
// Strict Response Projectors
// ---------------------------------------------------------------------------

function str(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

function nullableStr(value: unknown): string | null | undefined {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") return undefined;
  return value.trim() === "" ? null : value;
}

function nonNegInt(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function nullableNonNegInt(value: unknown): number | null | undefined {
  if (value === undefined || value === null) return null;
  return nonNegInt(value) ?? undefined;
}

function nullableDecimalString(value: unknown): string | null | undefined {
  if (value === undefined || value === null) return null;
  if (typeof value === "string" && DECIMAL_STRING_PATTERN.test(value)) return value;
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(Object.is(value, -0) ? 0 : value);
  }
  return undefined;
}

function decimalStringOrZero(value: unknown): string | null {
  const projected = nullableDecimalString(value);
  if (projected === undefined) return null;
  return projected ?? "0";
}

function boolOr(value: unknown, fallback: boolean): boolean | null {
  if (value === undefined || value === null) return fallback;
  return typeof value === "boolean" ? value : null;
}

function projectStringArray(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const out: string[] = [];
  for (const item of value) {
    const clean = str(item);
    if (!clean) return null;
    out.push(clean);
  }
  return out;
}

export function projectApprovalInboxItem(value: unknown): ApprovalInboxItem | null {
  if (!isRecord(value)) return null;

  const item_uid = str(value.item_uid);
  const rawSourceKind = str(value.source_kind);
  const source_kind =
    rawSourceKind &&
    (isOneOf(rawSourceKind, APPROVAL_INBOX_FILTER_SOURCE_KINDS) ||
      TEMPLATE_CODE_PATTERN.test(rawSourceKind))
      ? rawSourceKind
      : null;
  const source_id = str(value.source_id);
  const title = str(value.title);
  const subtitle = nullableStr(value.subtitle);
  const requester_name = nullableStr(value.requester_name);
  const requester_code = nullableStr(value.requester_code);
  const project_id = nullableStr(value.project_id);
  const project_name = nullableStr(value.project_name);
  const status_code = str(value.status_code);
  const status_label = str(value.status_label);
  const amount_vnd = nullableDecimalString(value.amount_vnd);
  const action_required = typeof value.action_required === "boolean" ? value.action_required : null;
  const deep_link_path =
    typeof value.deep_link_path === "string" && value.deep_link_path.startsWith("/")
      ? value.deep_link_path
      : null;
  const version = nullableNonNegInt(value.version);
  const created_at = str(value.created_at);
  const updated_at = str(value.updated_at);
  const quick_actions = projectStringArray(value.quick_actions);

  let meta: Record<string, unknown> | null = null;
  if (value.meta === undefined || value.meta === null) {
    meta = {};
  } else if (isRecord(value.meta)) {
    meta = value.meta;
  }

  if (
    !item_uid ||
    !source_kind ||
    !source_id ||
    !title ||
    subtitle === undefined ||
    requester_name === undefined ||
    requester_code === undefined ||
    project_id === undefined ||
    project_name === undefined ||
    !status_code ||
    !status_label ||
    amount_vnd === undefined ||
    action_required === null ||
    !deep_link_path ||
    quick_actions === null ||
    version === undefined ||
    !created_at ||
    !updated_at ||
    meta === null
  ) {
    return null;
  }

  return {
    item_uid,
    source_kind,
    source_id,
    title,
    subtitle,
    requester_name,
    requester_code,
    project_id,
    project_name,
    status_code,
    status_label,
    amount_vnd,
    action_required,
    deep_link_path,
    quick_actions,
    version,
    created_at,
    updated_at,
    meta,
  };
}

export function projectApprovalInboxResult(value: unknown): ApprovalInboxResult | null {
  if (!isRecord(value)) return null;

  const total_count = nonNegInt(value.total_count);
  const limit = nonNegInt(value.limit);
  const offset = nonNegInt(value.offset);
  const has_more = typeof value.has_more === "boolean" ? value.has_more : null;
  if (
    total_count === null ||
    limit === null ||
    limit < 1 ||
    offset === null ||
    has_more === null ||
    !Array.isArray(value.items)
  ) {
    return null;
  }

  const items: ApprovalInboxItem[] = [];
  for (const rawItem of value.items) {
    const projected = projectApprovalInboxItem(rawItem);
    if (!projected) return null;
    items.push(projected);
  }

  return {
    total_count,
    limit,
    offset,
    has_more,
    items,
  };
}

export function projectApprovalCountsResult(value: unknown): ApprovalCountsResult | null {
  if (!isRecord(value)) return null;

  const action_required_total = nonNegInt(value.action_required_total);
  const my_submitted_open = nonNegInt(value.my_submitted_open);
  const monitoring_total = nonNegInt(value.monitoring_total);

  if (
    action_required_total === null ||
    my_submitted_open === null ||
    monitoring_total === null ||
    !isRecord(value.by_source)
  ) {
    return null;
  }

  const bySource: Record<string, number> = {};
  for (const kind of APPROVAL_SOURCE_KINDS) {
    const count = nonNegInt(value.by_source[kind]);
    if (count === null) return null;
    bySource[kind] = count;
  }
  for (const [k, v] of Object.entries(value.by_source)) {
    if (k in bySource) continue;
    const count = nonNegInt(v);
    if (count === null) return null;
    bySource[k] = count;
  }

  return {
    action_required_total,
    my_submitted_open,
    monitoring_total,
    by_source: bySource as ApprovalCountsBySource,
  };
}

export function projectApprovalActorAccess(value: unknown): ApprovalActorAccess | null {
  if (!isRecord(value)) return null;
  const app_user_id = isApprovalUuid(value.app_user_id) ? value.app_user_id : null;
  const display_name = nullableStr(value.display_name);
  const employee_code = nullableStr(value.employee_code);
  const is_full_admin = boolOr(value.is_full_admin, false);
  const is_config_admin = boolOr(value.is_config_admin, false);
  const is_finance_reviewer = boolOr(value.is_finance_reviewer, false);
  const is_bod_approver = boolOr(value.is_bod_approver, false);
  const is_auditor = boolOr(value.is_auditor, false);
  const can_config_workflows = boolOr(value.can_config_workflows, false);
  const can_view_all_monitoring = boolOr(value.can_view_all_monitoring, false);
  const roles = value.roles === undefined || value.roles === null ? [] : projectStringArray(value.roles);

  if (
    !app_user_id ||
    display_name === undefined ||
    employee_code === undefined ||
    is_full_admin === null ||
    is_config_admin === null ||
    is_finance_reviewer === null ||
    is_bod_approver === null ||
    is_auditor === null ||
    can_config_workflows === null ||
    can_view_all_monitoring === null ||
    roles === null
  ) {
    return null;
  }

  return {
    app_user_id,
    display_name,
    employee_code,
    is_full_admin,
    is_config_admin,
    is_finance_reviewer,
    is_bod_approver,
    is_auditor,
    can_config_workflows,
    can_view_all_monitoring,
    roles,
  };
}

export function projectApprovalTemplate(value: unknown): ApprovalTemplate | null {
  if (!isRecord(value)) return null;
  const template_id = isApprovalUuid(value.template_id) ? value.template_id : null;
  const template_code = str(value.template_code);
  const name = str(value.name);
  const description = nullableStr(value.description);
  const is_spending_flow = boolOr(value.is_spending_flow, false);
  const allow_worker_requester = boolOr(value.allow_worker_requester, false);
  const active_version_id =
    value.active_version_id === undefined || value.active_version_id === null
      ? null
      : isApprovalUuid(value.active_version_id)
        ? value.active_version_id
        : undefined;
  const active_version_no = nullableNonNegInt(value.active_version_no);
  const form_schema =
    value.form_schema === undefined || value.form_schema === null
      ? {}
      : isRecord(value.form_schema)
        ? value.form_schema
        : null;
  const is_active = boolOr(value.is_active, true);
  const created_at = nullableStr(value.created_at);
  const updated_at = nullableStr(value.updated_at);

  if (
    !template_id ||
    !template_code ||
    !name ||
    description === undefined ||
    is_spending_flow === null ||
    allow_worker_requester === null ||
    active_version_id === undefined ||
    active_version_no === undefined ||
    form_schema === null ||
    is_active === null ||
    created_at === undefined ||
    updated_at === undefined
  ) {
    return null;
  }

  return {
    template_id,
    template_code,
    name,
    description,
    is_spending_flow,
    allow_worker_requester,
    active_version_id,
    active_version_no,
    form_schema,
    is_active,
    created_at,
    updated_at,
  };
}

export function projectApprovalTemplatesResult(value: unknown): ApprovalTemplate[] | null {
  if (!isRecord(value) || !Array.isArray(value.templates)) return null;
  const out: ApprovalTemplate[] = [];
  for (const item of value.templates) {
    const projected = projectApprovalTemplate(item);
    if (!projected) return null;
    out.push(projected);
  }
  return out;
}

export function projectApprovalWorkflowVersion(value: unknown): ApprovalWorkflowVersion | null {
  if (!isRecord(value)) return null;
  const version_id = isApprovalUuid(value.version_id) ? value.version_id : null;
  const template_id = isApprovalUuid(value.template_id) ? value.template_id : null;
  const version_no = nonNegInt(value.version_no);
  const title = nullableStr(value.title);
  const status = str(value.status);
  const nodes_json = Array.isArray(value.nodes_json)
    ? (value.nodes_json as ApprovalWorkflowNode[])
    : null;
  const created_at = nullableStr(value.created_at);
  const updated_at = nullableStr(value.updated_at);
  const published_at = nullableStr(value.published_at);

  if (
    !version_id ||
    !template_id ||
    version_no === null ||
    title === undefined ||
    !status ||
    !nodes_json ||
    created_at === undefined ||
    updated_at === undefined ||
    published_at === undefined
  ) {
    return null;
  }

  return {
    version_id,
    template_id,
    version_no,
    title,
    status,
    nodes_json,
    created_at,
    updated_at,
    published_at,
  };
}

export function projectApprovalTemplateVersionsResult(
  value: unknown,
): ApprovalTemplateVersionsResult | null {
  if (!isRecord(value)) return null;
  const template = projectApprovalTemplate(value.template);
  if (!template || !Array.isArray(value.versions)) return null;
  const versions: ApprovalWorkflowVersion[] = [];
  for (const v of value.versions) {
    const projected = projectApprovalWorkflowVersion(v);
    if (!projected) return null;
    versions.push(projected);
  }
  return { template, versions };
}

export function projectApprovalVersionEnvelope(value: unknown): ApprovalWorkflowVersion | null {
  if (!isRecord(value)) return null;
  return projectApprovalWorkflowVersion("version" in value ? value.version : value);
}

export function projectApprovalDryRunResult(value: unknown): ApprovalDryRunResult | null {
  if (!isRecord(value)) return null;
  const version_id = isApprovalUuid(value.version_id) ? value.version_id : null;
  const template_code = str(value.template_code);
  if (!version_id || !template_code || !Array.isArray(value.steps)) return null;

  const steps: ApprovalDryRunStep[] = [];
  for (const rawStep of value.steps) {
    if (!isRecord(rawStep)) return null;
    const node_key = str(rawStep.node_key);
    const node_position = nonNegInt(rawStep.node_position);
    const title = str(rawStep.title);
    const node_type = str(rawStep.node_type);
    const requires_bod_role = boolOr(rawStep.requires_bod_role, false);
    const consensus_mode = str(rawStep.consensus_mode) ?? "PARALLEL_ANY";
    const will_run = typeof rawStep.will_run === "boolean" ? rawStep.will_run : null;
    const skip_reason = nullableStr(rawStep.skip_reason);

    if (
      !node_key ||
      node_position === null ||
      !title ||
      !node_type ||
      requires_bod_role === null ||
      will_run === null ||
      skip_reason === undefined ||
      !Array.isArray(rawStep.assignees)
    ) {
      return null;
    }

    const assignees: ApprovalDryRunAssignee[] = [];
    for (const rawA of rawStep.assignees) {
      if (!isRecord(rawA)) return null;
      const app_user_id = isApprovalUuid(rawA.app_user_id) ? rawA.app_user_id : null;
      const display_name = nullableStr(rawA.display_name);
      const employee_code = nullableStr(rawA.employee_code);
      const delegated_from_app_user_id =
        rawA.delegated_from_app_user_id === undefined || rawA.delegated_from_app_user_id === null
          ? null
          : isApprovalUuid(rawA.delegated_from_app_user_id)
            ? rawA.delegated_from_app_user_id
            : undefined;
      const resolved_source_kind = nullableStr(rawA.resolved_source_kind);
      if (
        !app_user_id ||
        display_name === undefined ||
        employee_code === undefined ||
        delegated_from_app_user_id === undefined ||
        resolved_source_kind === undefined
      ) {
        return null;
      }
      assignees.push({
        app_user_id,
        display_name,
        employee_code,
        delegated_from_app_user_id,
        resolved_source_kind,
      });
    }

    steps.push({
      node_key,
      node_position,
      title,
      node_type,
      requires_bod_role,
      consensus_mode,
      will_run,
      skip_reason,
      assignees,
    });
  }

  return { version_id, template_code, steps };
}

export function projectApprovalAssigneeDirectory(value: unknown): ApprovalAssigneeDirectory | null {
  if (!isRecord(value)) return null;
  if (!Array.isArray(value.users) || !Array.isArray(value.groups) || !Array.isArray(value.module_roles)) {
    return null;
  }

  const users: ApprovalDirectoryUser[] = [];
  for (const rawU of value.users) {
    if (!isRecord(rawU)) return null;
    const app_user_id = isApprovalUuid(rawU.app_user_id) ? rawU.app_user_id : null;
    const display_name = nullableStr(rawU.display_name);
    const employee_code = nullableStr(rawU.employee_code);
    const department_name = nullableStr(rawU.department_name);
    if (!app_user_id || display_name === undefined || employee_code === undefined || department_name === undefined) {
      return null;
    }
    users.push({ app_user_id, display_name, employee_code, department_name });
  }

  const groups: ApprovalDirectoryGroup[] = [];
  for (const rawG of value.groups) {
    if (!isRecord(rawG)) return null;
    const group_id = isApprovalUuid(rawG.group_id) ? rawG.group_id : null;
    const code = str(rawG.code);
    const name = str(rawG.name);
    if (!group_id || !code || !name) return null;
    groups.push({ group_id, code, name });
  }

  const module_roles: ApprovalDirectoryModuleRole[] = [];
  for (const rawR of value.module_roles) {
    if (!isRecord(rawR)) return null;
    const module_code = str(rawR.module_code);
    const role_code = str(rawR.role_code);
    const label = str(rawR.label) ?? role_code;
    if (!module_code || !role_code || !label) return null;
    module_roles.push({ module_code, role_code, label });
  }

  return { users, groups, module_roles };
}

export function projectApprovalRequestRecord(value: unknown): ApprovalRequestRecord | null {
  if (!isRecord(value)) return null;

  const request_id = isApprovalUuid(value.request_id) ? value.request_id : null;
  const request_code = str(value.request_code);
  const template_id =
    value.template_id === undefined || value.template_id === null
      ? null
      : isApprovalUuid(value.template_id)
        ? value.template_id
        : undefined;
  const template_code = str(value.template_code);
  const template_name = nullableStr(value.template_name);
  const workflow_version_id =
    value.workflow_version_id === undefined || value.workflow_version_id === null
      ? null
      : isApprovalUuid(value.workflow_version_id)
        ? value.workflow_version_id
        : undefined;
  const status = str(value.status);
  const title = str(value.title);
  const summary = nullableStr(value.summary);
  const requester_app_user_id =
    value.requester_app_user_id === undefined || value.requester_app_user_id === null
      ? null
      : isApprovalUuid(value.requester_app_user_id)
        ? value.requester_app_user_id
        : undefined;
  const requester_name = nullableStr(value.requester_name);
  const requester_code = nullableStr(value.requester_code);
  const department_id =
    value.department_id === undefined || value.department_id === null
      ? null
      : isApprovalUuid(value.department_id)
        ? value.department_id
        : undefined;
  const department_name = nullableStr(value.department_name);
  const project_id = nullableStr(value.project_id);
  const project_name = nullableStr(value.project_name);
  const amount_vnd = decimalStringOrZero(value.amount_vnd);
  const disbursed_amount_vnd = nullableDecimalString(value.disbursed_amount_vnd);
  const settled_amount_vnd = nullableDecimalString(value.settled_amount_vnd);
  const settlement_delta_vnd = nullableDecimalString(value.settlement_delta_vnd);
  const settlement_mode = nullableStr(value.settlement_mode);
  const early_close_on_disburse = boolOr(value.early_close_on_disburse, false);
  const parent_request_id =
    value.parent_request_id === undefined || value.parent_request_id === null
      ? null
      : isApprovalUuid(value.parent_request_id)
        ? value.parent_request_id
        : undefined;
  const batch_submission_id =
    value.batch_submission_id === undefined || value.batch_submission_id === null
      ? null
      : isApprovalUuid(value.batch_submission_id)
        ? value.batch_submission_id
        : undefined;
  const period_id =
    value.period_id === undefined || value.period_id === null
      ? null
      : isApprovalUuid(value.period_id)
        ? value.period_id
        : undefined;
  const compensation_amount_vnd = nullableDecimalString(value.compensation_amount_vnd);
  const current_iteration = nonNegInt(value.current_iteration ?? 1);
  const current_node_key = nullableStr(value.current_node_key);
  const current_node_title = nullableStr(value.current_node_title);
  const current_node_type = nullableStr(value.current_node_type);
  const blueprint_snapshot =
    value.blueprint_snapshot === undefined || value.blueprint_snapshot === null
      ? []
      : Array.isArray(value.blueprint_snapshot)
        ? value.blueprint_snapshot
        : null;
  const form_data =
    value.form_data === undefined || value.form_data === null
      ? {}
      : isRecord(value.form_data)
        ? value.form_data
        : null;
  const version = nonNegInt(value.version);
  const submitted_at = nullableStr(value.submitted_at);
  const completed_at = nullableStr(value.completed_at);
  const created_at = str(value.created_at);
  const updated_at = str(value.updated_at);

  if (
    !request_id ||
    !request_code ||
    template_id === undefined ||
    !template_code ||
    template_name === undefined ||
    workflow_version_id === undefined ||
    !status ||
    !title ||
    summary === undefined ||
    requester_app_user_id === undefined ||
    requester_name === undefined ||
    requester_code === undefined ||
    department_id === undefined ||
    department_name === undefined ||
    project_id === undefined ||
    project_name === undefined ||
    amount_vnd === null ||
    disbursed_amount_vnd === undefined ||
    settled_amount_vnd === undefined ||
    settlement_delta_vnd === undefined ||
    settlement_mode === undefined ||
    early_close_on_disburse === null ||
    parent_request_id === undefined ||
    batch_submission_id === undefined ||
    period_id === undefined ||
    compensation_amount_vnd === undefined ||
    current_iteration === null ||
    current_node_key === undefined ||
    current_node_title === undefined ||
    current_node_type === undefined ||
    blueprint_snapshot === null ||
    form_data === null ||
    version === null ||
    submitted_at === undefined ||
    completed_at === undefined ||
    !created_at ||
    !updated_at
  ) {
    return null;
  }

  return {
    request_id,
    request_code,
    template_id,
    template_code,
    template_name,
    workflow_version_id,
    status,
    title,
    summary,
    requester_app_user_id,
    requester_name,
    requester_code,
    department_id,
    department_name,
    project_id,
    project_name,
    amount_vnd,
    disbursed_amount_vnd,
    settled_amount_vnd,
    settlement_delta_vnd,
    settlement_mode,
    early_close_on_disburse,
    parent_request_id,
    batch_submission_id,
    period_id,
    compensation_amount_vnd,
    current_iteration,
    current_node_key,
    current_node_title,
    current_node_type,
    blueprint_snapshot,
    form_data,
    version,
    submitted_at,
    completed_at,
    created_at,
    updated_at,
  };
}

export function projectApprovalRequestEnvelope(value: unknown): ApprovalRequestRecord | null {
  if (!isRecord(value)) return null;
  return projectApprovalRequestRecord("request" in value ? value.request : value);
}

export function projectApprovalTaskRecord(value: unknown): ApprovalTaskRecord | null {
  if (!isRecord(value)) return null;
  const task_id = isApprovalUuid(value.task_id) ? value.task_id : null;
  const iteration_no = nonNegInt(value.iteration_no ?? 1);
  const node_key = str(value.node_key);
  const node_position = nonNegInt(value.node_position ?? 0);
  const node_title = str(value.node_title);
  const node_type = str(value.node_type);
  const consensus_mode = str(value.consensus_mode) ?? "PARALLEL_ANY";
  const status = str(value.status);
  const assignee_app_user_id =
    value.assignee_app_user_id === undefined || value.assignee_app_user_id === null
      ? null
      : isApprovalUuid(value.assignee_app_user_id)
        ? value.assignee_app_user_id
        : undefined;
  const assignee_name = nullableStr(value.assignee_name);
  const assignee_code = nullableStr(value.assignee_code);
  const delegated_from_app_user_id =
    value.delegated_from_app_user_id === undefined || value.delegated_from_app_user_id === null
      ? null
      : isApprovalUuid(value.delegated_from_app_user_id)
        ? value.delegated_from_app_user_id
        : undefined;
  const resolved_source_kind = nullableStr(value.resolved_source_kind);
  const skip_reason = nullableStr(value.skip_reason);
  const due_at = nullableStr(value.due_at);
  const decided_at = nullableStr(value.decided_at);
  const decision_note = nullableStr(value.decision_note);
  const ai_verdict = nullableStr(value.ai_verdict);
  const ai_review_summary = nullableStr(value.ai_review_summary);

  if (
    !task_id ||
    iteration_no === null ||
    !node_key ||
    node_position === null ||
    !node_title ||
    !node_type ||
    !status ||
    assignee_app_user_id === undefined ||
    assignee_name === undefined ||
    assignee_code === undefined ||
    delegated_from_app_user_id === undefined ||
    resolved_source_kind === undefined ||
    skip_reason === undefined ||
    due_at === undefined ||
    decided_at === undefined ||
    decision_note === undefined ||
    ai_verdict === undefined ||
    ai_review_summary === undefined
  ) {
    return null;
  }

  return {
    task_id,
    iteration_no,
    node_key,
    node_position,
    node_title,
    node_type,
    consensus_mode,
    status,
    assignee_app_user_id,
    assignee_name,
    assignee_code,
    delegated_from_app_user_id,
    resolved_source_kind,
    skip_reason,
    due_at,
    decided_at,
    decision_note,
    ai_verdict,
    ai_review_summary,
  };
}

export function projectApprovalEventRecord(value: unknown): ApprovalEventRecord | null {
  if (!isRecord(value)) return null;
  const event_id = isApprovalUuid(value.event_id) ? value.event_id : null;
  const event_type = str(value.event_type);
  const actor_kind = str(value.actor_kind) ?? "HUMAN";
  const actor_app_user_id =
    value.actor_app_user_id === undefined || value.actor_app_user_id === null
      ? null
      : isApprovalUuid(value.actor_app_user_id)
        ? value.actor_app_user_id
        : undefined;
  const actor_name = nullableStr(value.actor_name);
  const node_key = nullableStr(value.node_key);
  const note = nullableStr(value.note);
  const payload =
    value.payload === undefined || value.payload === null
      ? {}
      : isRecord(value.payload)
        ? value.payload
        : null;
  const created_at = str(value.created_at);

  if (
    !event_id ||
    !event_type ||
    actor_app_user_id === undefined ||
    actor_name === undefined ||
    node_key === undefined ||
    note === undefined ||
    payload === null ||
    !created_at
  ) {
    return null;
  }

  return {
    event_id,
    event_type,
    actor_kind,
    actor_app_user_id,
    actor_name,
    node_key,
    note,
    payload,
    created_at,
  };
}

export function projectApprovalEventEnvelope(value: unknown): ApprovalEventRecord | null {
  if (!isRecord(value)) return null;
  return projectApprovalEventRecord("event" in value ? value.event : value);
}

export function projectApprovalAttachmentInternalMeta(
  value: unknown,
): ApprovalAttachmentInternalMeta | null {
  if (!isRecord(value)) return null;
  const target = "attachment" in value && isRecord(value.attachment) ? value.attachment : value;
  const attachment_id = isApprovalUuid(target.attachment_id) ? target.attachment_id : null;
  const request_id = isApprovalUuid(target.request_id) ? target.request_id : null;
  const task_id =
    target.task_id === undefined || target.task_id === null
      ? null
      : isApprovalUuid(target.task_id)
        ? target.task_id
        : undefined;
  const attachment_kind = str(target.attachment_kind) ?? "SUPPORTING_DOC";
  const file_name = str(target.file_name);
  const mime_type = str(target.mime_type);
  const storage_key = str(target.storage_key);
  const byte_size = nonNegInt(target.byte_size);
  const sha256 = str(target.sha256);
  const uploaded_by_app_user_id =
    target.uploaded_by_app_user_id === undefined || target.uploaded_by_app_user_id === null
      ? null
      : isApprovalUuid(target.uploaded_by_app_user_id)
        ? target.uploaded_by_app_user_id
        : undefined;
  const uploaded_by_name = nullableStr(target.uploaded_by_name);
  const created_at = str(target.created_at);

  if (
    !attachment_id ||
    !request_id ||
    task_id === undefined ||
    !file_name ||
    !mime_type ||
    !storage_key ||
    byte_size === null ||
    !sha256 ||
    uploaded_by_app_user_id === undefined ||
    uploaded_by_name === undefined ||
    !created_at
  ) {
    return null;
  }

  return {
    attachment_id,
    request_id,
    task_id,
    attachment_kind,
    file_name,
    mime_type,
    storage_key,
    byte_size,
    sha256,
    uploaded_by_app_user_id,
    uploaded_by_name,
    created_at,
  };
}

export function stripAttachmentStorageKey(
  attachment: ApprovalAttachmentInternalMeta,
): ApprovalAttachmentRecord {
  const { storage_key: _omitted, ...publicRecord } = attachment;
  void _omitted;
  return publicRecord;
}

export function projectApprovalAttachmentRecord(value: unknown): ApprovalAttachmentRecord | null {
  if (!isRecord(value)) return null;
  const target = "attachment" in value && isRecord(value.attachment) ? value.attachment : value;
  const attachment_id = isApprovalUuid(target.attachment_id) ? target.attachment_id : null;
  const request_id = isApprovalUuid(target.request_id) ? target.request_id : null;
  const task_id =
    target.task_id === undefined || target.task_id === null
      ? null
      : isApprovalUuid(target.task_id)
        ? target.task_id
        : undefined;
  const attachment_kind = str(target.attachment_kind) ?? "SUPPORTING_DOC";
  const file_name = str(target.file_name);
  const mime_type = str(target.mime_type);
  const byte_size = nonNegInt(target.byte_size);
  const sha256 = str(target.sha256);
  const uploaded_by_app_user_id =
    target.uploaded_by_app_user_id === undefined || target.uploaded_by_app_user_id === null
      ? null
      : isApprovalUuid(target.uploaded_by_app_user_id)
        ? target.uploaded_by_app_user_id
        : undefined;
  const uploaded_by_name = nullableStr(target.uploaded_by_name);
  const created_at = str(target.created_at);

  if (
    !attachment_id ||
    !request_id ||
    task_id === undefined ||
    !file_name ||
    !mime_type ||
    byte_size === null ||
    !sha256 ||
    uploaded_by_app_user_id === undefined ||
    uploaded_by_name === undefined ||
    !created_at
  ) {
    return null;
  }

  return {
    attachment_id,
    request_id,
    task_id,
    attachment_kind,
    file_name,
    mime_type,
    byte_size,
    sha256,
    uploaded_by_app_user_id,
    uploaded_by_name,
    created_at,
  };
}

export function projectApprovalRequestDetailResult(
  value: unknown,
): ApprovalRequestDetailResult | null {
  if (!isRecord(value)) return null;
  const request = projectApprovalRequestRecord(value.request);
  if (!request) return null;

  if (
    !Array.isArray(value.iterations) ||
    !Array.isArray(value.tasks) ||
    !Array.isArray(value.events) ||
    !Array.isArray(value.attachments) ||
    !Array.isArray(value.child_requests)
  ) {
    return null;
  }

  const iterations: ApprovalIterationRecord[] = [];
  for (const rawIt of value.iterations) {
    if (!isRecord(rawIt)) return null;
    const iteration_id = isApprovalUuid(rawIt.iteration_id) ? rawIt.iteration_id : null;
    const iteration_no = nonNegInt(rawIt.iteration_no);
    const status = str(rawIt.status);
    const submitted_at = nullableStr(rawIt.submitted_at);
    const completed_at = nullableStr(rawIt.completed_at);
    const summary = nullableStr(rawIt.summary);
    if (
      !iteration_id ||
      iteration_no === null ||
      !status ||
      submitted_at === undefined ||
      completed_at === undefined ||
      summary === undefined
    ) {
      return null;
    }
    iterations.push({ iteration_id, iteration_no, status, submitted_at, completed_at, summary });
  }

  const tasks: ApprovalTaskRecord[] = [];
  for (const rawT of value.tasks) {
    const t = projectApprovalTaskRecord(rawT);
    if (!t) return null;
    tasks.push(t);
  }

  const events: ApprovalEventRecord[] = [];
  for (const rawE of value.events) {
    const e = projectApprovalEventRecord(rawE);
    if (!e) return null;
    events.push(e);
  }

  const attachments: ApprovalAttachmentRecord[] = [];
  for (const rawA of value.attachments) {
    const a = projectApprovalAttachmentRecord(rawA);
    if (!a) return null;
    attachments.push(a);
  }

  const child_requests: ApprovalChildRequestSummary[] = [];
  for (const rawC of value.child_requests) {
    if (!isRecord(rawC)) return null;
    const cid = isApprovalUuid(rawC.request_id) ? rawC.request_id : null;
    const ccode = str(rawC.request_code);
    const ctcode = str(rawC.template_code);
    const ctitle = str(rawC.title);
    const cstatus = str(rawC.status);
    const camt = decimalStringOrZero(rawC.amount_vnd);
    const ccreated = str(rawC.created_at);
    if (!cid || !ccode || !ctcode || !ctitle || !cstatus || camt === null || !ccreated) {
      return null;
    }
    child_requests.push({
      request_id: cid,
      request_code: ccode,
      template_code: ctcode,
      title: ctitle,
      status: cstatus,
      amount_vnd: camt,
      created_at: ccreated,
    });
  }

  const my_pending_task =
    value.my_pending_task === undefined || value.my_pending_task === null
      ? null
      : projectApprovalTaskRecord(value.my_pending_task);
  if (value.my_pending_task !== undefined && value.my_pending_task !== null && !my_pending_task) {
    return null;
  }

  const allowed_actions =
    value.allowed_actions === undefined || value.allowed_actions === null
      ? []
      : projectStringArray(value.allowed_actions);
  if (allowed_actions === null) return null;

  return {
    request,
    iterations,
    tasks,
    events,
    attachments,
    child_requests,
    my_pending_task,
    allowed_actions,
  };
}

export function projectApprovalSubmitResult(value: unknown): ApprovalSubmitResult | null {
  if (!isRecord(value)) return null;
  const request = projectApprovalRequestRecord(value.request);
  if (!request) return null;
  const rawIds = value.new_task_assignee_ids ?? [];
  if (!Array.isArray(rawIds)) return null;
  const new_task_assignee_ids: string[] = [];
  for (const id of rawIds) {
    if (!isApprovalUuid(id)) return null;
    new_task_assignee_ids.push(id);
  }
  return { request, new_task_assignee_ids };
}

export function projectApprovalDecideTaskResult(value: unknown): ApprovalDecideTaskResult | null {
  if (!isRecord(value)) return null;
  const request = projectApprovalRequestRecord(value.request);
  if (!request) return null;
  const task =
    value.task === undefined || value.task === null
      ? null
      : projectApprovalTaskRecord(value.task);
  if (value.task !== undefined && value.task !== null && !task) return null;
  const child_supplement_request_id =
    value.child_supplement_request_id === undefined || value.child_supplement_request_id === null
      ? null
      : isApprovalUuid(value.child_supplement_request_id)
        ? value.child_supplement_request_id
        : undefined;
  if (child_supplement_request_id === undefined) return null;
  const rawIds = value.new_task_assignee_ids ?? [];
  if (!Array.isArray(rawIds)) return null;
  const new_task_assignee_ids: string[] = [];
  for (const id of rawIds) {
    if (!isApprovalUuid(id)) return null;
    new_task_assignee_ids.push(id);
  }
  return { request, task, child_supplement_request_id, new_task_assignee_ids };
}

export function projectApprovalDeleteAttachmentResult(
  value: unknown,
): { deleted: boolean; attachment_id: string; storage_key: string | null } | null {
  if (!isRecord(value)) return null;
  const deleted = typeof value.deleted === "boolean" ? value.deleted : null;
  const attachment_id = isApprovalUuid(value.attachment_id) ? value.attachment_id : null;
  const storage_key = nullableStr(value.storage_key);
  if (deleted === null || !attachment_id || storage_key === undefined) return null;
  return { deleted, attachment_id, storage_key };
}

export function projectApprovalDelegationRecord(value: unknown): ApprovalDelegationRecord | null {
  if (!isRecord(value)) return null;
  const target = "delegation" in value && isRecord(value.delegation) ? value.delegation : value;
  const delegation_id = isApprovalUuid(target.delegation_id) ? target.delegation_id : null;
  const delegator_app_user_id = isApprovalUuid(target.delegator_app_user_id)
    ? target.delegator_app_user_id
    : null;
  const delegator_name = nullableStr(target.delegator_name);
  const delegate_app_user_id = isApprovalUuid(target.delegate_app_user_id)
    ? target.delegate_app_user_id
    : null;
  const delegate_name = nullableStr(target.delegate_name);
  const template_code = nullableStr(target.template_code);
  const valid_from = str(target.valid_from);
  const valid_to = str(target.valid_to);
  const reason = nullableStr(target.reason);
  const is_active = boolOr(target.is_active, true);
  const created_at = nullableStr(target.created_at);
  const updated_at = nullableStr(target.updated_at);

  if (
    !delegation_id ||
    !delegator_app_user_id ||
    delegator_name === undefined ||
    !delegate_app_user_id ||
    delegate_name === undefined ||
    template_code === undefined ||
    !valid_from ||
    !valid_to ||
    reason === undefined ||
    is_active === null ||
    created_at === undefined ||
    updated_at === undefined
  ) {
    return null;
  }

  return {
    delegation_id,
    delegator_app_user_id,
    delegator_name,
    delegate_app_user_id,
    delegate_name,
    template_code,
    valid_from,
    valid_to,
    reason,
    is_active,
    created_at,
    updated_at,
  };
}

export function projectApprovalDelegationsListResult(
  value: unknown,
): ApprovalDelegationRecord[] | null {
  if (!isRecord(value) || !Array.isArray(value.delegations)) return null;
  const out: ApprovalDelegationRecord[] = [];
  for (const d of value.delegations) {
    const projected = projectApprovalDelegationRecord(d);
    if (!projected) return null;
    out.push(projected);
  }
  return out;
}

export function projectApprovalNotificationsResult(
  value: unknown,
): ApprovalNotificationsResult | null {
  if (!isRecord(value)) return null;
  const unread_count = nonNegInt(value.unread_count);
  if (unread_count === null || !Array.isArray(value.items)) return null;
  const items: ApprovalNotificationItem[] = [];
  for (const raw of value.items) {
    if (!isRecord(raw)) return null;
    const notification_id = isApprovalUuid(raw.notification_id) ? raw.notification_id : null;
    const request_id =
      raw.request_id === undefined || raw.request_id === null
        ? null
        : isApprovalUuid(raw.request_id)
          ? raw.request_id
          : undefined;
    const request_code = nullableStr(raw.request_code);
    const notification_type = str(raw.notification_type);
    const title = str(raw.title);
    const body = nullableStr(raw.body);
    const deep_link_path = nullableStr(raw.deep_link_path);
    const is_read = typeof raw.is_read === "boolean" ? raw.is_read : null;
    const created_at = str(raw.created_at);
    if (
      !notification_id ||
      request_id === undefined ||
      request_code === undefined ||
      !notification_type ||
      !title ||
      body === undefined ||
      deep_link_path === undefined ||
      is_read === null ||
      !created_at
    ) {
      return null;
    }
    items.push({
      notification_id,
      request_id,
      request_code,
      notification_type,
      title,
      body,
      deep_link_path,
      is_read,
      created_at,
    });
  }
  return { unread_count, items };
}

export function projectApprovalMarkNotificationsReadResult(
  value: unknown,
): ApprovalMarkNotificationsReadResult | null {
  if (!isRecord(value)) return null;
  const unread_count = nonNegInt(value.unread_count);
  const marked_count = nonNegInt(value.marked_count);
  if (unread_count === null || marked_count === null) return null;
  return { unread_count, marked_count };
}

export function projectApprovalPushTargetsResult(value: unknown): ApprovalPushTarget[] | null {
  if (!isRecord(value) || !Array.isArray(value.targets)) return null;
  const out: ApprovalPushTarget[] = [];
  for (const raw of value.targets) {
    if (!isRecord(raw)) return null;
    const app_user_id = isApprovalUuid(raw.app_user_id) ? raw.app_user_id : null;
    const platform =
      raw.platform === "android_fcm" || raw.platform === "ios_apns" ? raw.platform : null;
    const device_id = str(raw.device_id);
    const push_token = str(raw.push_token);
    const apns_environment =
      raw.apns_environment === "production" || raw.apns_environment === "sandbox"
        ? raw.apns_environment
        : "production";
    const app_bundle_id = nullableStr(raw.app_bundle_id);
    if (!app_user_id || !platform || !device_id || !push_token || app_bundle_id === undefined) {
      return null;
    }
    out.push({
      app_user_id,
      platform,
      device_id,
      push_token,
      apns_environment,
      app_bundle_id,
    });
  }
  return out;
}
