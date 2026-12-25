/**
 * Approval Hub (Phase 1 + Phase 2) — Shared contract, strict parsers,
 * fail-closed response projectors, and sanitized Vietnamese error messages.
 *
 * Pure module (no server-only / node:* imports) so UI components and UI tests
 * can import types and helpers directly.
 */

import {
  COST_CATEGORY_CODES,
  PROCUREMENT_ITEM_KINDS,
  containsForbiddenAssetSecret,
  hasForbiddenSecretInUnknown,
  type CostCategoryCode,
  type ProcurementItemKind,
} from "../assets/asset-contract.ts";
import {
  validateWorkflowNodes,
  type ApprovalWorkflowNode,
} from "./workflow-validator.ts";

export {
  COST_CATEGORY_CODES,
  PROCUREMENT_ITEM_KINDS,
  containsForbiddenAssetSecret,
  hasForbiddenSecretInUnknown,
  type CostCategoryCode,
  type ProcurementItemKind,
};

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
  "PROJECT_SMALL_EXPENSE",
  "PROJECT_LAUNCH_ONBOARDING",
  "HR_REWARD_DISCIPLINE",
  "ASSET_TRANSFER",
  "ASSET_DISPOSAL",
  "BUSINESS_TRIP_REQUEST",
  "BRANCH_RECURRING_PAYMENT",
  "ASSET_ALLOCATION_REQUEST",
  "RECRUITMENT_REQUEST",
  "CONTRACT_SIGNING_REQUEST",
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
  "APPROVAL_VERSION_NOT_DRAFT",
  "APPROVAL_TEMPLATE_SYSTEM_LOCKED",
  "APPROVAL_VERSION_PUBLISHED_CANNOT_DELETE",
  "APPROVAL_VERSION_IN_USE",
  "APPROVAL_CUSTOM_GROUP_NAME_TAKEN",
  "APPROVAL_CUSTOM_GROUP_IN_USE",
  "APPROVAL_DELEGATION_CYCLE",
  "APPROVAL_ATTACHMENT_INVALID",
  "APPROVAL_STORAGE_UNAVAILABLE",
  "APPROVAL_BRANCH_REQUIRED",
  "ASSET_SECRET_FORBIDDEN",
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
    APPROVAL_VERSION_NOT_DRAFT:
      "Phiên bản quy trình đã xuất bản hoặc lưu trữ. Vui lòng lưu thành bản nháp mới trước khi xuất bản.",
    APPROVAL_TEMPLATE_SYSTEM_LOCKED:
      "Đây là mẫu hệ thống đang gắn với phân hệ khác, không thể ẩn.",
    APPROVAL_VERSION_PUBLISHED_CANNOT_DELETE:
      "Không thể xóa phiên bản đang áp dụng. Vui lòng áp dụng phiên bản khác trước.",
    APPROVAL_VERSION_IN_USE:
      "Phiên bản này đã có phiếu đề xuất chạy qua nên không thể xóa để giữ lịch sử kiểm toán.",
    APPROVAL_CUSTOM_GROUP_NAME_TAKEN:
      "Tên nhóm người duyệt này đã tồn tại. Vui lòng chọn tên khác.",
    APPROVAL_CUSTOM_GROUP_IN_USE:
      "Nhóm người duyệt đang được dùng trong một quy trình phê duyệt nên chưa thể xóa.",
    APPROVAL_DELEGATION_CYCLE: "Không thể ủy quyền cho chính mình hoặc tạo vòng lặp ủy quyền.",
    APPROVAL_ATTACHMENT_INVALID:
      "Tệp đính kèm không hợp lệ (chỉ hỗ trợ PDF, JPG, PNG, WebP tối đa 15MB).",
    APPROVAL_STORAGE_UNAVAILABLE: "Kho lưu trữ chứng từ tạm thời gián đoạn. Vui lòng thử lại sau.",
    APPROVAL_BRANCH_REQUIRED:
      "Mẫu đề xuất này bắt buộc phải chọn Đơn vị / Chi nhánh trực thuộc.",
    ASSET_SECRET_FORBIDDEN:
      "Không được phép nhập mật khẩu, Private Key, API key hoặc token bảo mật vào nội dung phiếu.",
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
    case "APPROVAL_VERSION_IN_USE":
    case "APPROVAL_CUSTOM_GROUP_NAME_TAKEN":
    case "APPROVAL_CUSTOM_GROUP_IN_USE":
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
    case "APPROVAL_VERSION_NOT_DRAFT":
    case "APPROVAL_TEMPLATE_SYSTEM_LOCKED":
    case "APPROVAL_VERSION_PUBLISHED_CANNOT_DELETE":
    case "APPROVAL_DELEGATION_CYCLE":
    case "APPROVAL_ATTACHMENT_INVALID":
    case "APPROVAL_BRANCH_REQUIRED":
    case "ASSET_SECRET_FORBIDDEN":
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
  branch_id?: string | null;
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
  supports_branch_scope?: boolean;
  requires_branch_scope?: boolean;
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

export type ApprovalDirectoryDepartment = {
  department_id: string;
  code: string;
  name: string;
};

export type ApprovalDirectoryCustomGroupMember = {
  app_user_id: string;
  display_name: string | null;
  employee_code: string | null;
};

export type ApprovalDirectoryCustomGroup = {
  custom_group_id: string;
  name: string;
  description: string | null;
  member_app_user_ids: string[];
  members: ApprovalDirectoryCustomGroupMember[];
  updated_at: string | null;
};

export type ApprovalAssigneeDirectory = {
  users: ApprovalDirectoryUser[];
  groups: ApprovalDirectoryGroup[];
  module_roles: ApprovalDirectoryModuleRole[];
  departments?: ApprovalDirectoryDepartment[];
  custom_groups?: ApprovalDirectoryCustomGroup[];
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
  branch_id?: string | null;
  branch_code?: string | null;
  branch_name?: string | null;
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
  sla_escalated_at?: string | null;
  decided_at: string | null;
  decision_note: string | null;
  ai_verdict: string | null;
  ai_review_summary: string | null;
  ai_precheck_status?: string | null;
  ai_precheck_result_json?: Record<string, unknown> | null;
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
  tasks?: ApprovalTaskRecord[];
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
  "branch_id",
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

  const rawBranchId = url.searchParams.get("branch_id");
  let branch_id: string | undefined = undefined;
  if (rawBranchId !== null && rawBranchId.trim() !== "" && rawBranchId.trim().toUpperCase() !== "ALL") {
    const trimmed = rawBranchId.trim();
    if (!isApprovalUuid(trimmed)) {
      return { ok: false, code: "APPROVAL_INVALID_QUERY" };
    }
    branch_id = trimmed.toLowerCase();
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
      ...(branch_id !== undefined ? { branch_id } : {}),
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
  branch_id?: string | null;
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
  "branch_id",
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
  "branch_id",
  "amount_vnd",
  "project_id",
  "settlement_mode",
  "form_data",
  "idempotency_key",
]);

function validateProcurementItemsInFormData(
  formData: Record<string, unknown>,
): boolean {
  if (formData.items === undefined || formData.items === null) return true;
  if (!Array.isArray(formData.items)) return false;
  for (const rawItem of formData.items) {
    if (!isRecord(rawItem)) return false;
    if (rawItem.item_kind !== undefined && rawItem.item_kind !== null && rawItem.item_kind !== "") {
      if (
        typeof rawItem.item_kind !== "string" ||
        !(PROCUREMENT_ITEM_KINDS as readonly string[]).includes(rawItem.item_kind.trim().toUpperCase())
      ) {
        return false;
      }
    }
    if (
      rawItem.cost_category_code !== undefined &&
      rawItem.cost_category_code !== null &&
      rawItem.cost_category_code !== ""
    ) {
      if (
        typeof rawItem.cost_category_code !== "string" ||
        !(COST_CATEGORY_CODES as readonly string[]).includes(
          rawItem.cost_category_code.trim().toUpperCase(),
        )
      ) {
        return false;
      }
    }
    if (
      rawItem.warehouse_id !== undefined &&
      rawItem.warehouse_id !== null &&
      rawItem.warehouse_id !== "" &&
      !isApprovalUuid(rawItem.warehouse_id)
    ) {
      return false;
    }
    if (
      rawItem.intended_recipient_person_id !== undefined &&
      rawItem.intended_recipient_person_id !== null &&
      rawItem.intended_recipient_person_id !== "" &&
      !isApprovalUuid(rawItem.intended_recipient_person_id)
    ) {
      return false;
    }
  }
  return true;
}

export function parseCreateRequestBody(body: unknown): ApprovalParsed<CreateOrUpdateRequestBody> {
  if (!isRecord(body)) return { ok: false, code: "APPROVAL_INPUT_INVALID" };
  if (Object.keys(body).some((k) => !CREATE_REQUEST_ALLOWED_KEYS.has(k))) {
    return { ok: false, code: "APPROVAL_INPUT_INVALID" };
  }
  if (hasForbiddenSecretInUnknown(body)) {
    return { ok: false, code: "ASSET_SECRET_FORBIDDEN" };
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
  const branch_id =
    body.branch_id === undefined
      ? undefined
      : body.branch_id === null || body.branch_id === ""
        ? null
        : isApprovalUuid(body.branch_id)
          ? body.branch_id.toLowerCase()
          : false;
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
    branch_id === false ||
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
  if (!validateProcurementItemsInFormData(form_data)) {
    return { ok: false, code: "APPROVAL_INPUT_INVALID" };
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
      ...(branch_id !== undefined ? { branch_id } : {}),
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
  if (hasForbiddenSecretInUnknown(body)) {
    return { ok: false, code: "ASSET_SECRET_FORBIDDEN" };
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
  const branch_id =
    body.branch_id === undefined
      ? undefined
      : body.branch_id === null || body.branch_id === ""
        ? null
        : isApprovalUuid(body.branch_id)
          ? body.branch_id.toLowerCase()
          : false;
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
    branch_id === false ||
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
  if (!validateProcurementItemsInFormData(form_data)) {
    return { ok: false, code: "APPROVAL_INPUT_INVALID" };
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
      ...(branch_id !== undefined ? { branch_id } : {}),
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

export function parseSetTemplateActiveBody(
  body: unknown,
): ApprovalParsed<{ is_active: boolean }> {
  if (!isRecord(body)) return { ok: false, code: "APPROVAL_INPUT_INVALID" };
  const keys = Object.keys(body);
  if (keys.length !== 1 || keys[0] !== "is_active" || typeof body.is_active !== "boolean") {
    return { ok: false, code: "APPROVAL_INPUT_INVALID" };
  }
  return { ok: true, value: { is_active: body.is_active } };
}

export type UpsertCustomGroupBody = {
  name: string;
  description: string | null;
  member_app_user_ids: string[];
};

export function parseUpsertCustomGroupBody(
  body: unknown,
): ApprovalParsed<UpsertCustomGroupBody> {
  if (!isRecord(body)) return { ok: false, code: "APPROVAL_INPUT_INVALID" };
  const allowedKeys = new Set(["name", "description", "member_app_user_ids"]);
  for (const k of Object.keys(body)) {
    if (!allowedKeys.has(k)) return { ok: false, code: "APPROVAL_INPUT_INVALID" };
  }
  const rawName = typeof body.name === "string" ? body.name.trim() : "";
  if (rawName.length < 1 || rawName.length > 120 || CONTROL_CHAR_PATTERN.test(rawName)) {
    return { ok: false, code: "APPROVAL_INPUT_INVALID" };
  }
  let description: string | null = null;
  if (body.description !== undefined && body.description !== null) {
    if (typeof body.description !== "string") return { ok: false, code: "APPROVAL_INPUT_INVALID" };
    const trimmed = body.description.trim();
    if (trimmed.length > 400 || MULTILINE_CONTROL_CHAR_PATTERN.test(trimmed)) {
      return { ok: false, code: "APPROVAL_INPUT_INVALID" };
    }
    description = trimmed.length > 0 ? trimmed : null;
  }
  if (!Array.isArray(body.member_app_user_ids) || body.member_app_user_ids.length === 0 || body.member_app_user_ids.length > 100) {
    return { ok: false, code: "APPROVAL_INPUT_INVALID" };
  }
  const deduped: string[] = [];
  const seen = new Set<string>();
  for (const id of body.member_app_user_ids) {
    if (!isApprovalUuid(id)) return { ok: false, code: "APPROVAL_INPUT_INVALID" };
    const norm = id.toLowerCase();
    if (!seen.has(norm)) {
      seen.add(norm);
      deduped.push(norm);
    }
  }
  return {
    ok: true,
    value: { name: rawName, description, member_app_user_ids: deduped },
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

function normalizeFormSchemaRecord(value: unknown): Record<string, unknown> | null {
  if (value === undefined || value === null) return {};
  if (isRecord(value)) return value;
  if (Array.isArray(value)) return { fields: value };
  return null;
}

function normalizeWorkflowNodeFromDb(
  raw: unknown,
  defaultResubmitMode: ApprovalWorkflowNode["resubmit_mode"] = "RESUME_AT_NODE",
): ApprovalWorkflowNode | null {
  if (!isRecord(raw)) return null;
  const node_key = str(raw.node_key);
  const title = str(raw.title);
  const node_type = str(raw.node_type) as ApprovalWorkflowNode["node_type"] | null;
  if (!node_key || !title || !node_type) return null;

  const requires_bod_role = boolOr(raw.requires_bod_role, false) ?? false;
  const consensus_mode = (str(raw.consensus_mode) ??
    "PARALLEL_ANY") as ApprovalWorkflowNode["consensus_mode"];
  const rawResubmit = str(raw.resubmit_mode);
  const resubmit_mode: ApprovalWorkflowNode["resubmit_mode"] =
    rawResubmit === "RESTART_FROM_FIRST" || rawResubmit === "RESUME_AT_NODE"
      ? rawResubmit
      : defaultResubmitMode;
  const sla_hours = nullableNonNegInt(raw.sla_hours) ?? null;
  const forbid_self_approval =
    typeof raw.forbid_self_approval === "boolean"
      ? raw.forbid_self_approval
      : typeof raw.allow_self_approve === "boolean"
        ? !raw.allow_self_approve
        : undefined;
  const skip_if_requester_is_approver =
    typeof raw.skip_if_requester_is_approver === "boolean"
      ? raw.skip_if_requester_is_approver
      : undefined;
  const run_if_json = isRecord(raw.run_if_json) ? raw.run_if_json : null;

  // Already in UI shape (assignee_policy present)
  if ("assignee_policy" in raw) {
    return {
      node_key,
      title,
      node_type,
      requires_bod_role,
      ...(forbid_self_approval !== undefined ? { forbid_self_approval } : {}),
      ...(skip_if_requester_is_approver !== undefined
        ? { skip_if_requester_is_approver }
        : {}),
      consensus_mode,
      resubmit_mode,
      sla_hours,
      assignee_policy: isRecord(raw.assignee_policy)
        ? (raw.assignee_policy as ApprovalWorkflowNode["assignee_policy"])
        : null,
      fallback_assignee_policy: isRecord(raw.fallback_assignee_policy)
        ? (raw.fallback_assignee_policy as ApprovalWorkflowNode["fallback_assignee_policy"])
        : null,
      run_if_json,
      ...(isRecord(raw.config_json) ? { config_json: raw.config_json } : {}),
    };
  }

  // DB blueprint shape (`assignee_spec`)
  const spec = isRecord(raw.assignee_spec) ? raw.assignee_spec : {};
  const specSource = str(spec.source ?? spec.type)?.toUpperCase() ?? "";
  let assignee_policy: ApprovalWorkflowNode["assignee_policy"] = null;
  let fallback_assignee_policy: ApprovalWorkflowNode["fallback_assignee_policy"] = null;
  const configMeta: Record<string, unknown> = isRecord(raw.config_json)
    ? { ...raw.config_json }
    : {};

  if (node_type === "AI_PRECHECK" || specSource === "AI_AGENT") {
    assignee_policy = null;
    if (typeof spec.agent_key === "string" && spec.agent_key.trim()) {
      configMeta.agent_key = spec.agent_key.trim();
    }
  } else if (specSource) {
    const policy: Record<string, unknown> = { source: specSource };
    if (Array.isArray(spec.user_ids)) {
      policy.user_ids = spec.user_ids.filter((id): id is string => typeof id === "string");
    }
    if (typeof spec.group_code === "string" && spec.group_code.trim()) {
      policy.group_code = spec.group_code.trim();
    }
    if (typeof spec.group_id === "string" && spec.group_id.trim()) {
      policy.group_id = spec.group_id.trim();
    }
    if (typeof spec.module_code === "string" && spec.module_code.trim()) {
      policy.module_code = spec.module_code.trim();
    }
    if (typeof spec.role_code === "string" && spec.role_code.trim()) {
      policy.role_code = spec.role_code.trim();
    }
    if (typeof spec.department_code === "string" && spec.department_code.trim()) {
      policy.department_code = spec.department_code.trim().toUpperCase();
    }
    if (typeof spec.department_id === "string" && spec.department_id.trim()) {
      policy.department_id = spec.department_id.trim().toLowerCase();
    }
    if (typeof spec.custom_group_id === "string" && spec.custom_group_id.trim()) {
      policy.custom_group_id = spec.custom_group_id.trim().toLowerCase();
    }
    assignee_policy = policy as ApprovalWorkflowNode["assignee_policy"];
  }

  const fbPolicy = str(spec.fallback_policy ?? spec.fallback_assignee_policy)?.toUpperCase();
  if (fbPolicy === "SPECIFIC_USERS" && Array.isArray(spec.fallback_user_ids)) {
    fallback_assignee_policy = {
      source: "SPECIFIC_USERS",
      user_ids: spec.fallback_user_ids.filter((id): id is string => typeof id === "string"),
    };
  } else if (
    fbPolicy === "CUSTOM_GROUP" &&
    typeof spec.fallback_custom_group_id === "string" &&
    spec.fallback_custom_group_id.trim()
  ) {
    fallback_assignee_policy = {
      source: "CUSTOM_GROUP",
      custom_group_id: spec.fallback_custom_group_id.trim().toLowerCase(),
    };
  } else if (fbPolicy) {
    configMeta.fallback_policy = fbPolicy;
  }
  if (Array.isArray(spec.fallback_chain)) {
    configMeta.fallback_chain = spec.fallback_chain;
  }

  return {
    node_key,
    title,
    node_type,
    requires_bod_role,
    ...(forbid_self_approval !== undefined ? { forbid_self_approval } : {}),
    ...(skip_if_requester_is_approver !== undefined
      ? { skip_if_requester_is_approver }
      : {}),
    consensus_mode,
    resubmit_mode,
    sla_hours,
    assignee_policy,
    fallback_assignee_policy,
    run_if_json,
    ...(Object.keys(configMeta).length > 0 ? { config_json: configMeta } : {}),
  };
}

export function projectApprovalTemplate(value: unknown): ApprovalTemplate | null {
  if (!isRecord(value)) return null;
  const publishedVer = isRecord(value.published_version) ? value.published_version : null;
  const publishedBlueprint =
    publishedVer && isRecord(publishedVer.blueprint_json) ? publishedVer.blueprint_json : null;

  const template_id = isApprovalUuid(value.template_id) ? value.template_id : null;
  const template_code = str(value.template_code) ?? str(value.code);
  const name = str(value.name);
  const description = nullableStr(value.description);
  const is_spending_flow = boolOr(
    value.is_spending_flow !== undefined ? value.is_spending_flow : value.requires_bod_approval,
    false,
  );
  const allow_worker_requester = boolOr(
    value.allow_worker_requester !== undefined
      ? value.allow_worker_requester
      : template_code === "WORKER_DISPUTE",
    false,
  );
  const rawActiveVersionId =
    value.active_version_id !== undefined ? value.active_version_id : publishedVer?.version_id;
  const active_version_id =
    rawActiveVersionId === undefined || rawActiveVersionId === null
      ? null
      : isApprovalUuid(rawActiveVersionId)
        ? rawActiveVersionId
        : undefined;
  const rawActiveVersionNo =
    value.active_version_no !== undefined
      ? value.active_version_no
      : publishedVer?.version_no ?? publishedVer?.version_number;
  const active_version_no = nullableNonNegInt(rawActiveVersionNo);
  const form_schema = normalizeFormSchemaRecord(
    value.form_schema !== undefined ? value.form_schema : publishedBlueprint?.form_schema,
  );
  const is_active = boolOr(
    value.is_active !== undefined ? value.is_active : value.active,
    true,
  );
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
    ...(typeof value.supports_branch_scope === "boolean"
      ? { supports_branch_scope: value.supports_branch_scope }
      : {}),
    ...(typeof value.requires_branch_scope === "boolean"
      ? { requires_branch_scope: value.requires_branch_scope }
      : {}),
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

export function projectApprovalTemplateEnvelope(value: unknown): ApprovalTemplate | null {
  if (!isRecord(value)) return null;
  return projectApprovalTemplate("template" in value ? value.template : value);
}

export function projectApprovalDeleteVersionResult(
  value: unknown,
): { deleted: boolean; version_id: string; version_no: number } | null {
  if (!isRecord(value)) return null;
  const deleted = typeof value.deleted === "boolean" ? value.deleted : null;
  const version_id = isApprovalUuid(value.version_id) ? value.version_id : null;
  const version_no = nonNegInt(
    value.version_no !== undefined ? value.version_no : value.version_number,
  );
  if (deleted !== true || !version_id || version_no === null) return null;
  return { deleted, version_id, version_no };
}

export function projectApprovalCustomGroup(value: unknown): ApprovalDirectoryCustomGroup | null {
  if (!isRecord(value)) return null;
  const custom_group_id = isApprovalUuid(value.custom_group_id) ? value.custom_group_id : null;
  const name = str(value.name);
  const description = nullableStr(value.description);
  const updated_at = nullableStr(value.updated_at);
  if (!custom_group_id || !name || description === undefined || updated_at === undefined) {
    return null;
  }
  const member_app_user_ids: string[] = Array.isArray(value.member_app_user_ids)
    ? value.member_app_user_ids
        .filter((id): id is string => isApprovalUuid(id))
        .map((id) => id.toLowerCase())
    : [];
  const members: ApprovalDirectoryCustomGroupMember[] = [];
  if (Array.isArray(value.members)) {
    for (const rawM of value.members) {
      if (!isRecord(rawM)) return null;
      const app_user_id = isApprovalUuid(rawM.app_user_id) ? rawM.app_user_id : null;
      const display_name = nullableStr(rawM.display_name);
      const employee_code = nullableStr(rawM.employee_code);
      if (!app_user_id || display_name === undefined || employee_code === undefined) return null;
      members.push({ app_user_id, display_name, employee_code });
    }
  }
  return {
    custom_group_id,
    name,
    description,
    member_app_user_ids,
    members,
    updated_at,
  };
}

export function projectApprovalCustomGroupEnvelope(
  value: unknown,
): ApprovalDirectoryCustomGroup | null {
  if (!isRecord(value)) return null;
  return projectApprovalCustomGroup("custom_group" in value ? value.custom_group : value);
}

export function projectApprovalDeleteCustomGroupResult(
  value: unknown,
): { deleted: boolean; custom_group_id: string } | null {
  if (!isRecord(value)) return null;
  const deleted = typeof value.deleted === "boolean" ? value.deleted : null;
  const custom_group_id = isApprovalUuid(value.custom_group_id) ? value.custom_group_id : null;
  if (deleted !== true || !custom_group_id) return null;
  return { deleted, custom_group_id };
}

export function projectApprovalWorkflowVersion(value: unknown): ApprovalWorkflowVersion | null {
  if (!isRecord(value)) return null;
  const version_id = isApprovalUuid(value.version_id) ? value.version_id : null;
  const template_id = isApprovalUuid(value.template_id) ? value.template_id : null;
  const version_no = nonNegInt(
    value.version_no !== undefined ? value.version_no : value.version_number,
  );
  const title = nullableStr(value.title);
  const status = str(value.status);
  const blueprint = isRecord(value.blueprint_json) ? value.blueprint_json : null;
  const blueprintSettings =
    blueprint && isRecord(blueprint.settings) ? blueprint.settings : null;
  const defaultResubmit: ApprovalWorkflowNode["resubmit_mode"] =
    blueprintSettings?.resubmit_mode === "RESTART_FROM_FIRST"
      ? "RESTART_FROM_FIRST"
      : "RESUME_AT_NODE";

  const rawNodes = Array.isArray(value.nodes_json)
    ? value.nodes_json
    : blueprint && Array.isArray(blueprint.nodes)
      ? blueprint.nodes
      : null;

  let nodes_json: ApprovalWorkflowNode[] | null = null;
  if (rawNodes !== null) {
    const normalized: ApprovalWorkflowNode[] = [];
    for (const rawNode of rawNodes) {
      const n = normalizeWorkflowNodeFromDb(rawNode, defaultResubmit);
      if (!n) return null;
      normalized.push(n);
    }
    nodes_json = normalized;
  }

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

  const departments: ApprovalDirectoryDepartment[] = [];
  if (Array.isArray(value.departments)) {
    for (const rawD of value.departments) {
      if (!isRecord(rawD)) return null;
      const department_id = isApprovalUuid(rawD.department_id) ? rawD.department_id : null;
      const code = str(rawD.code);
      const name = str(rawD.name);
      if (!department_id || !code || !name) return null;
      departments.push({ department_id, code, name });
    }
  }

  const custom_groups: ApprovalDirectoryCustomGroup[] = [];
  if (Array.isArray(value.custom_groups)) {
    for (const rawCg of value.custom_groups) {
      const projected = projectApprovalCustomGroup(rawCg);
      if (!projected) return null;
      custom_groups.push(projected);
    }
  }

  return { users, groups, module_roles, departments, custom_groups };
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
        : isRecord(value.blueprint_snapshot) && Array.isArray(value.blueprint_snapshot.nodes)
          ? value.blueprint_snapshot.nodes
          : null;
  const rawFormData =
    value.form_data !== undefined ? value.form_data : value.form_data_json;
  const form_data =
    rawFormData === undefined || rawFormData === null
      ? {}
      : isRecord(rawFormData)
        ? rawFormData
        : null;
  const version = nonNegInt(value.version);
  const submitted_at = nullableStr(value.submitted_at);
  const completed_at = nullableStr(value.completed_at);
  const created_at = str(value.created_at);
  const updated_at = str(value.updated_at);

  const branch_id =
    value.branch_id === undefined
      ? undefined
      : value.branch_id === null
        ? null
        : isApprovalUuid(value.branch_id)
          ? value.branch_id
          : false;
  const branch_code =
    value.branch_code === undefined ? undefined : nullableStr(value.branch_code);
  const branch_name =
    value.branch_name === undefined ? undefined : nullableStr(value.branch_name);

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
    branch_id === false ||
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
    ...(branch_id !== undefined ? { branch_id } : {}),
    ...(branch_code !== undefined ? { branch_code } : {}),
    ...(branch_name !== undefined ? { branch_name } : {}),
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
  const iteration_no = nonNegInt(
    value.iteration_no !== undefined
      ? value.iteration_no
      : value.iteration_number !== undefined
        ? value.iteration_number
        : 1,
  );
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
  const rawDelegatedFrom =
    value.delegated_from_app_user_id !== undefined
      ? value.delegated_from_app_user_id
      : value.original_assignee_app_user_id;
  const delegated_from_app_user_id =
    rawDelegatedFrom === undefined || rawDelegatedFrom === null
      ? null
      : isApprovalUuid(rawDelegatedFrom)
        ? rawDelegatedFrom
        : undefined;
  const resolved_source_kind = nullableStr(value.resolved_source_kind);
  const skip_reason = nullableStr(value.skip_reason);
  const due_at = nullableStr(value.due_at);
  const sla_escalated_at = nullableStr(value.sla_escalated_at);
  const decided_at = nullableStr(value.decided_at);
  const decision_note = nullableStr(
    value.decision_note !== undefined ? value.decision_note : value.decision_comment,
  );
  const ai_verdict = nullableStr(value.ai_verdict);
  const ai_review_summary = nullableStr(value.ai_review_summary);
  const ai_precheck_status = nullableStr(value.ai_precheck_status);
  const ai_precheck_result_json =
    value.ai_precheck_result_json === undefined || value.ai_precheck_result_json === null
      ? null
      : isRecord(value.ai_precheck_result_json)
        ? value.ai_precheck_result_json
        : undefined;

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
    sla_escalated_at === undefined ||
    decided_at === undefined ||
    decision_note === undefined ||
    ai_verdict === undefined ||
    ai_review_summary === undefined ||
    ai_precheck_status === undefined ||
    ai_precheck_result_json === undefined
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
    sla_escalated_at,
    decided_at,
    decision_note,
    ai_verdict,
    ai_review_summary,
    ai_precheck_status,
    ai_precheck_result_json,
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
  const note = nullableStr(value.note !== undefined ? value.note : value.comment_text);
  const rawPayload = value.payload !== undefined ? value.payload : value.payload_json;
  const payload =
    rawPayload === undefined || rawPayload === null
      ? {}
      : isRecord(rawPayload)
        ? rawPayload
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
  const rawSha = nullableStr(target.sha256);
  const sha256 = rawSha === undefined ? null : (rawSha ?? "");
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
    sha256 === null ||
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
  const rawSha = nullableStr(target.sha256);
  const sha256 = rawSha === undefined ? null : (rawSha ?? "");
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
    sha256 === null ||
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
    const iteration_no = nonNegInt(
      rawIt.iteration_no !== undefined ? rawIt.iteration_no : rawIt.iteration_number,
    );
    const status = str(rawIt.status) ?? str(rawIt.trigger_kind) ?? "INITIAL_SUBMIT";
    const submitted_at = nullableStr(
      rawIt.submitted_at !== undefined ? rawIt.submitted_at : rawIt.created_at,
    );
    const completed_at = nullableStr(rawIt.completed_at);
    const summary = nullableStr(
      rawIt.summary !== undefined ? rawIt.summary : rawIt.entry_node_key,
    );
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
    const ctcode = str(rawC.template_code) ?? request.template_code;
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
  if (value.tasks !== undefined && value.tasks !== null) {
    if (!Array.isArray(value.tasks)) return null;
    const tasks: ApprovalTaskRecord[] = [];
    for (const rawTask of value.tasks) {
      const projected = projectApprovalTaskRecord(rawTask);
      if (!projected) return null;
      tasks.push(projected);
    }
    return { request, new_task_assignee_ids, tasks };
  }
  return { request, new_task_assignee_ids };
}

export function projectApprovalDecideTaskResult(value: unknown): ApprovalDecideTaskResult | null {
  if (!isRecord(value)) return null;
  const request = projectApprovalRequestRecord(value.request);
  if (!request) return null;
  let task: ApprovalTaskRecord | null = null;
  if (value.task !== undefined && value.task !== null) {
    task = projectApprovalTaskRecord(value.task);
    if (!task && isRecord(value.task)) {
      const compactTaskId = isApprovalUuid(value.task.task_id) ? value.task.task_id : null;
      const compactStatus = str(value.task.status);
      const compactDecidedAt = nullableStr(value.task.decided_at);
      const compactNote = nullableStr(
        value.task.decision_note !== undefined
          ? value.task.decision_note
          : value.task.decision_comment,
      );
      if (
        compactTaskId &&
        compactStatus &&
        compactDecidedAt !== undefined &&
        compactNote !== undefined
      ) {
        task = {
          task_id: compactTaskId,
          iteration_no: request.current_iteration,
          node_key: str(value.task.node_key) ?? request.current_node_key ?? "decided",
          node_position: nonNegInt(value.task.node_position ?? 0) ?? 0,
          node_title: str(value.task.node_title) ?? request.current_node_title ?? "Bước xử lý",
          node_type: str(value.task.node_type) ?? request.current_node_type ?? "APPROVAL",
          consensus_mode: str(value.task.consensus_mode) ?? "PARALLEL_ANY",
          status: compactStatus,
          assignee_app_user_id: isApprovalUuid(value.task.decided_by_app_user_id)
            ? value.task.decided_by_app_user_id
            : null,
          assignee_name: null,
          assignee_code: null,
          delegated_from_app_user_id: null,
          resolved_source_kind: null,
          skip_reason: null,
          due_at: null,
          sla_escalated_at: null,
          decided_at: compactDecidedAt,
          decision_note: compactNote,
          ai_verdict: null,
          ai_review_summary: null,
          ai_precheck_status: null,
          ai_precheck_result_json: null,
        };
      }
    }
    if (!task) return null;
  }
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
  const rawActive =
    target.is_active !== undefined
      ? target.is_active
      : typeof target.status === "string"
        ? target.status.trim().toUpperCase() === "ACTIVE"
        : true;
  const is_active = boolOr(rawActive, true);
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

// ---------------------------------------------------------------------------
// Phase 4A Workday Reconciliation & Worker Portal Disputes Contracts
// ---------------------------------------------------------------------------

export const APPROVAL_RECON_DECISION_CODES = [
  "PENDING",
  "REJECT",
  "FORWARD_PARTNER",
  "COMPENSATE",
  "NEED_INFO",
] as const;
export type ApprovalReconDecisionCode = (typeof APPROVAL_RECON_DECISION_CODES)[number];

export const APPROVAL_RECON_REVIEW_DECISIONS = [
  "REJECT",
  "FORWARD_PARTNER",
  "COMPENSATE",
  "NEED_INFO",
] as const;
export type ApprovalReconReviewDecision = (typeof APPROVAL_RECON_REVIEW_DECISIONS)[number];

export type SubmitWorkdayReconRowInput = {
  project_id: string;
  worker_id: string;
  entry_id: string | null;
  reason_code: string;
  reason_text: string;
  note: string | null;
};

export type SubmitWorkdayReconBody = {
  period_id: string;
  rows: SubmitWorkdayReconRowInput[];
  idempotency_key: string | null;
};

export type ReviewWorkdayReconItemBody = {
  decision_code: ApprovalReconReviewDecision;
  compensation_amount_vnd: number;
  decision_note: string | null;
};

export type WorkerPortalCreateDisputeBody = {
  entry_id: string;
  period_id: string;
  reason_code: string;
  reason_text: string;
  expected_workdays: number | null;
  note: string | null;
  idempotency_key: string | null;
};

export type WorkdayReconBatchSubmittedItem = {
  item_id: string;
  project_id: string;
  worker_id: string;
  reason_code: string;
  reason_text: string;
};

export type WorkdayReconBatchRequestSummary = {
  request_id: string;
  request_code: string;
  project_id: string;
  project_name: string | null;
  status: string;
  item_count: number;
  compensation_amount_vnd: string;
  new_task_assignee_ids: string[];
  items: WorkdayReconBatchSubmittedItem[];
};

export type WorkdayReconBatchSubmitResult = {
  batch_submission_id: string;
  period_id: string;
  requests: WorkdayReconBatchRequestSummary[];
};

export type WorkdayReconPeriodSummary = {
  period_id: string;
  period_code: string;
  label: string;
  default_start_date: string;
  default_end_date: string;
  status: string;
};

export type WorkdayReconBatchStatusSummary = {
  batch_id: string;
  revision: number;
  status: string;
  is_stale: boolean;
  published_at: string | null;
};

export type WorkdayReconPartnerRow = {
  row_id: string;
  batch_id: string;
  sheet_name: string;
  row_index: number;
  company_raw: string;
  worker_name_raw: string;
  join_date: string | null;
  leave_date: string | null;
  prev_month_workdays: string | null;
  hc_workdays: string | null;
  cn_workdays: string | null;
  holiday_workdays: string | null;
  total_workdays: string | null;
  total_hours: string | null;
  recruiter_raw: string;
  match_tier: string;
  match_score: string | null;
  has_extracted_cccd: boolean;
  parse_issues: unknown[];
  is_stale: boolean;
};

export type WorkdayReconBiEpisode = {
  entry_id: string;
  project_id: string;
  assignment_kind: string;
  join_date: string | null;
  leave_date: string | null;
  status: string;
};

export type WorkdayReconBiContext = {
  worker_id: string;
  worker_code: string | null;
  full_name: string;
  episodes: WorkdayReconBiEpisode[];
  attendance_dates: string[];
};

export type WorkdayReconItemRecord = {
  item_id: string;
  request_id: string;
  period_id: string;
  project_id: string;
  project_name: string | null;
  worker_id: string;
  worker_code: string | null;
  worker_name: string;
  masked_cccd: string | null;
  entry_id: string | null;
  payroll_row_id: string | null;
  policy_id: string | null;
  policy_version: number | null;
  reason_code: string;
  reason_text: string;
  note: string | null;
  engine_result_json: Record<string, unknown>;
  policy_snapshot_json: Record<string, unknown>;
  decision_code: string;
  compensation_amount_vnd: string;
  decision_note: string | null;
  decided_by_app_user_id: string | null;
  decided_by_name: string | null;
  decided_at: string | null;
  is_stale: boolean;
  created_at: string;
  updated_at: string;
  computed_evaluation?: Record<string, unknown>;
};

export type WorkdayReconItemsResult = {
  request: ApprovalRequestRecord;
  period: WorkdayReconPeriodSummary | null;
  batch_status: WorkdayReconBatchStatusSummary | null;
  items: WorkdayReconItemRecord[];
  partner_rows_by_worker: Record<string, WorkdayReconPartnerRow[]>;
  policy_by_item: Record<string, Record<string, unknown>>;
  bi_context_by_worker: Record<string, WorkdayReconBiContext>;
  can_review_items: boolean;
  can_export_partner: boolean;
};

export type WorkdayReconReviewResult = {
  item: {
    item_id: string;
    request_id: string;
    decision_code: string;
    compensation_amount_vnd: string;
    decision_note: string | null;
    decided_by_app_user_id: string | null;
    decided_at: string | null;
    updated_at: string;
  };
  request_compensation_amount_vnd: string;
};

export type WorkdayPartnerExportRow = {
  period_code: string;
  request_code: string;
  project_name: string;
  worker_code: string;
  worker_name: string;
  bi_join_date: string | null;
  bi_leave_date: string | null;
  payroll_workdays: string;
  bi_workdays: string;
  discrepancy_workdays: string;
  scenario_codes: string[];
  decision_code: string;
  decision_label: string;
  note: string | null;
};

export type WorkdayPartnerExportPayload = {
  request: ApprovalRequestRecord;
  period_code: string;
  rows: WorkdayPartnerExportRow[];
};

export type WorkerPortalVerifiedPayrollRow = {
  row_id: string;
  period_id?: string;
  period_code?: string;
  total_workdays: string | null;
  hc_workdays: string | null;
  cn_workdays: string | null;
  holiday_workdays: string | null;
  prev_month_workdays: string | null;
  total_hours: string | null;
  match_tier: string;
};

export type WorkerPortalEpisodeSummary = {
  entry_id: string;
  employee_code: string | null;
  project_id: string;
  project_name: string | null;
  assignment_kind: string;
  first_work_date: string | null;
  verified_payroll_rows: WorkerPortalVerifiedPayrollRow[];
};

export type WorkerPortalDisputeSummary = {
  request_id: string;
  request_code: string;
  period_id: string | null;
  period_code: string | null;
  project_id: string | null;
  project_name: string | null;
  status: string;
  title: string;
  current_node_key: string | null;
  current_node_title: string | null;
  compensation_amount_vnd: string;
  disbursed_amount_vnd: string | null;
  reason_code?: string | null;
  reason_text?: string | null;
  decision_code?: string | null;
  decision_note?: string | null;
  created_at: string;
  updated_at: string;
};

export type WorkerPortalDisputesListResult = {
  worker: {
    worker_account_id: string;
    worker_id: string | null;
    worker_code: string | null;
    display_name: string;
  };
  periods: WorkdayReconPeriodSummary[];
  episodes: WorkerPortalEpisodeSummary[];
  disputes: WorkerPortalDisputeSummary[];
};

export type WorkerPortalDisputeDetailResult = {
  dispute: WorkerPortalDisputeSummary;
  items: Array<{
    item_id: string;
    entry_id: string | null;
    reason_code: string;
    reason_text: string;
    note: string | null;
    decision_code: string;
    compensation_amount_vnd: string;
    decision_note: string | null;
    decided_at: string | null;
    is_stale: boolean;
    created_at: string;
  }>;
  timeline: Array<{
    event_id: string;
    event_type: string;
    node_key: string | null;
    comment_text: string | null;
    created_at: string;
  }>;
  verified_payroll_rows: WorkerPortalVerifiedPayrollRow[];
  attachments: ApprovalAttachmentRecord[];
};

export type WorkerPortalDisputeCreateResult = {
  dispute: {
    request_id: string;
    request_code: string;
    status: string;
    project_id: string | null;
    period_id: string | null;
    new_task_assignee_ids: string[];
    created_at: string;
  };
  item: {
    item_id: string;
    decision_code: string;
  };
};

const SUBMIT_RECON_ALLOWED_KEYS = new Set(["period_id", "rows", "idempotency_key"]);
const SUBMIT_RECON_ROW_ALLOWED_KEYS = new Set([
  "project_id",
  "worker_id",
  "entry_id",
  "reason_code",
  "reason_text",
  "note",
]);
const REASON_CODE_PATTERN = /^[A-Z][A-Z0-9_]{1,47}$/;

export function parseSubmitWorkdayReconBody(
  body: unknown,
): ApprovalParsed<SubmitWorkdayReconBody> {
  if (!isRecord(body)) return { ok: false, code: "APPROVAL_INPUT_INVALID" };
  if (Object.keys(body).some((k) => !SUBMIT_RECON_ALLOWED_KEYS.has(k))) {
    return { ok: false, code: "APPROVAL_INPUT_INVALID" };
  }

  const period_id = isApprovalUuid(body.period_id) ? body.period_id.toLowerCase() : null;
  const idempotency_key =
    body.idempotency_key === undefined || body.idempotency_key === null
      ? null
      : isApprovalUuid(body.idempotency_key)
        ? body.idempotency_key.toLowerCase()
        : undefined;
  if (!period_id || idempotency_key === undefined || !Array.isArray(body.rows)) {
    return { ok: false, code: "APPROVAL_INPUT_INVALID" };
  }
  if (body.rows.length === 0 || body.rows.length > 200) {
    return { ok: false, code: "APPROVAL_INPUT_INVALID" };
  }

  const rows: SubmitWorkdayReconRowInput[] = [];
  for (const rawRow of body.rows) {
    if (!isRecord(rawRow)) return { ok: false, code: "APPROVAL_INPUT_INVALID" };
    if (Object.keys(rawRow).some((k) => !SUBMIT_RECON_ROW_ALLOWED_KEYS.has(k))) {
      return { ok: false, code: "APPROVAL_INPUT_INVALID" };
    }
    const project_id =
      typeof rawRow.project_id === "string" && APPROVAL_PROJECT_ID_PATTERN.test(rawRow.project_id.trim())
        ? rawRow.project_id.trim()
        : null;
    const worker_id = isApprovalUuid(rawRow.worker_id) ? rawRow.worker_id.toLowerCase() : null;
    const entry_id =
      rawRow.entry_id === undefined || rawRow.entry_id === null || rawRow.entry_id === ""
        ? null
        : isApprovalUuid(rawRow.entry_id)
          ? rawRow.entry_id.toLowerCase()
          : undefined;
    const reason_code_raw = normalizeSingleLineText(rawRow.reason_code, 48);
    const reason_code = reason_code_raw ? reason_code_raw.toUpperCase() : "WORKDAY_MISMATCH";
    const reason_text = normalizeMultilineText(rawRow.reason_text, 1000);
    const note = normalizeMultilineText(rawRow.note, APPROVAL_NOTE_MAX_LENGTH);

    if (
      !project_id ||
      !worker_id ||
      entry_id === undefined ||
      !REASON_CODE_PATTERN.test(reason_code) ||
      !reason_text ||
      reason_text.length < 2 ||
      note === undefined
    ) {
      return { ok: false, code: "APPROVAL_INPUT_INVALID" };
    }

    rows.push({
      project_id,
      worker_id,
      entry_id,
      reason_code,
      reason_text,
      note,
    });
  }

  return { ok: true, value: { period_id, rows, idempotency_key } };
}

const REVIEW_RECON_ITEM_ALLOWED_KEYS = new Set([
  "decision_code",
  "compensation_amount_vnd",
  "decision_note",
]);

export function parseReviewWorkdayReconItemBody(
  body: unknown,
): ApprovalParsed<ReviewWorkdayReconItemBody> {
  if (!isRecord(body)) return { ok: false, code: "APPROVAL_INPUT_INVALID" };
  if (Object.keys(body).some((k) => !REVIEW_RECON_ITEM_ALLOWED_KEYS.has(k))) {
    return { ok: false, code: "APPROVAL_INPUT_INVALID" };
  }
  const decision_code = isOneOf(body.decision_code, APPROVAL_RECON_REVIEW_DECISIONS)
    ? body.decision_code
    : null;
  const compensation_amount_vnd =
    body.compensation_amount_vnd === undefined || body.compensation_amount_vnd === null
      ? 0
      : parseNonNegAmountVnd(body.compensation_amount_vnd);
  const decision_note = normalizeMultilineText(body.decision_note, APPROVAL_NOTE_MAX_LENGTH);

  if (!decision_code || compensation_amount_vnd === null || decision_note === undefined) {
    return { ok: false, code: "APPROVAL_INPUT_INVALID" };
  }
  if (decision_code === "COMPENSATE" && compensation_amount_vnd <= 0) {
    return { ok: false, code: "APPROVAL_INPUT_INVALID" };
  }
  if ((decision_code === "REJECT" || decision_code === "NEED_INFO") && !decision_note) {
    return { ok: false, code: "APPROVAL_INPUT_INVALID" };
  }

  return {
    ok: true,
    value: {
      decision_code,
      compensation_amount_vnd: decision_code === "COMPENSATE" ? compensation_amount_vnd : 0,
      decision_note,
    },
  };
}

export function parseWorkerPortalDisputesQuery(
  url: URL,
): ApprovalParsed<{ period_id: string | null }> {
  const seen = new Set<string>();
  for (const key of url.searchParams.keys()) {
    const canonical = key === "period_id" || key === "periodId" ? "period_id" : null;
    if (!canonical || seen.has(canonical)) {
      return { ok: false, code: "APPROVAL_INVALID_QUERY" };
    }
    seen.add(canonical);
  }
  const rawPeriod = url.searchParams.get("period_id") ?? url.searchParams.get("periodId");
  if (rawPeriod === null || rawPeriod.trim() === "") {
    return { ok: true, value: { period_id: null } };
  }
  if (!isApprovalUuid(rawPeriod.trim())) {
    return { ok: false, code: "APPROVAL_INVALID_QUERY" };
  }
  return { ok: true, value: { period_id: rawPeriod.trim().toLowerCase() } };
}

const WORKER_CREATE_DISPUTE_ALLOWED_KEYS = new Set([
  "entry_id",
  "period_id",
  "reason_code",
  "reason_text",
  "expected_workdays",
  "note",
  "idempotency_key",
]);

export function parseWorkerPortalCreateDisputeBody(
  body: unknown,
): ApprovalParsed<WorkerPortalCreateDisputeBody> {
  if (!isRecord(body)) return { ok: false, code: "APPROVAL_INPUT_INVALID" };
  if (Object.keys(body).some((k) => !WORKER_CREATE_DISPUTE_ALLOWED_KEYS.has(k))) {
    return { ok: false, code: "APPROVAL_INPUT_INVALID" };
  }
  const entry_id = isApprovalUuid(body.entry_id) ? body.entry_id.toLowerCase() : null;
  const period_id = isApprovalUuid(body.period_id) ? body.period_id.toLowerCase() : null;
  const reasonCodeRaw = normalizeSingleLineText(body.reason_code, 48);
  const reason_code = reasonCodeRaw ? reasonCodeRaw.toUpperCase() : "WORKDAY_DISPUTE";
  const reason_text = normalizeMultilineText(body.reason_text, 1000);
  const note = normalizeMultilineText(body.note, APPROVAL_NOTE_MAX_LENGTH);
  const idempotency_key =
    body.idempotency_key === undefined || body.idempotency_key === null
      ? null
      : isApprovalUuid(body.idempotency_key)
        ? body.idempotency_key.toLowerCase()
        : undefined;

  let expected_workdays: number | null = null;
  if (body.expected_workdays !== undefined && body.expected_workdays !== null) {
    if (
      typeof body.expected_workdays !== "number" ||
      !Number.isFinite(body.expected_workdays) ||
      body.expected_workdays < 0 ||
      body.expected_workdays > 60
    ) {
      return { ok: false, code: "APPROVAL_INPUT_INVALID" };
    }
    expected_workdays = body.expected_workdays;
  }

  if (
    !entry_id ||
    !period_id ||
    !REASON_CODE_PATTERN.test(reason_code) ||
    !reason_text ||
    reason_text.length < 2 ||
    note === undefined ||
    idempotency_key === undefined
  ) {
    return { ok: false, code: "APPROVAL_INPUT_INVALID" };
  }

  return {
    ok: true,
    value: {
      entry_id,
      period_id,
      reason_code,
      reason_text,
      expected_workdays,
      note,
      idempotency_key,
    },
  };
}

export function projectWorkdayReconBatchSubmitResult(
  value: unknown,
): WorkdayReconBatchSubmitResult | null {
  if (!isRecord(value)) return null;
  const batch_submission_id = isApprovalUuid(value.batch_submission_id)
    ? value.batch_submission_id
    : null;
  const period_id = isApprovalUuid(value.period_id) ? value.period_id : null;
  if (!batch_submission_id || !period_id || !Array.isArray(value.requests)) return null;

  const requests: WorkdayReconBatchRequestSummary[] = [];
  for (const rawReq of value.requests) {
    if (!isRecord(rawReq)) return null;
    const request_id = isApprovalUuid(rawReq.request_id) ? rawReq.request_id : null;
    const request_code = str(rawReq.request_code);
    const project_id = str(rawReq.project_id);
    const project_name = nullableStr(rawReq.project_name);
    const status = str(rawReq.status);
    const item_count = nonNegInt(rawReq.item_count);
    const compensation_amount_vnd = decimalStringOrZero(rawReq.compensation_amount_vnd);
    const rawIds = rawReq.new_task_assignee_ids ?? [];
    if (
      !request_id ||
      !request_code ||
      !project_id ||
      project_name === undefined ||
      !status ||
      item_count === null ||
      compensation_amount_vnd === null ||
      !Array.isArray(rawIds) ||
      !Array.isArray(rawReq.items)
    ) {
      return null;
    }
    const new_task_assignee_ids: string[] = [];
    for (const id of rawIds) {
      if (!isApprovalUuid(id)) return null;
      new_task_assignee_ids.push(id);
    }
    const items: WorkdayReconBatchSubmittedItem[] = [];
    for (const rawIt of rawReq.items) {
      if (!isRecord(rawIt)) return null;
      const item_id = isApprovalUuid(rawIt.item_id) ? rawIt.item_id : null;
      const pid = str(rawIt.project_id);
      const worker_id = isApprovalUuid(rawIt.worker_id) ? rawIt.worker_id : null;
      const reason_code = str(rawIt.reason_code);
      const reason_text = str(rawIt.reason_text);
      if (!item_id || !pid || !worker_id || !reason_code || !reason_text) return null;
      items.push({ item_id, project_id: pid, worker_id, reason_code, reason_text });
    }
    requests.push({
      request_id,
      request_code,
      project_id,
      project_name,
      status,
      item_count,
      compensation_amount_vnd,
      new_task_assignee_ids,
      items,
    });
  }

  return { batch_submission_id, period_id, requests };
}

function projectReconPeriodSummary(value: unknown): WorkdayReconPeriodSummary | null {
  if (!isRecord(value)) return null;
  const period_id = isApprovalUuid(value.period_id) ? value.period_id : null;
  const period_code = str(value.period_code);
  const label = str(value.label);
  const default_start_date = str(value.default_start_date);
  const default_end_date = str(value.default_end_date);
  const status = str(value.status);
  if (!period_id || !period_code || !label || !default_start_date || !default_end_date || !status) {
    return null;
  }
  return { period_id, period_code, label, default_start_date, default_end_date, status };
}

function projectReconPartnerRow(value: unknown): WorkdayReconPartnerRow | null {
  if (!isRecord(value)) return null;
  const row_id = isApprovalUuid(value.row_id) ? value.row_id : null;
  const batch_id = isApprovalUuid(value.batch_id) ? value.batch_id : null;
  const sheet_name = str(value.sheet_name) ?? "";
  const row_index = nonNegInt(value.row_index);
  const company_raw = typeof value.company_raw === "string" ? value.company_raw : "";
  const worker_name_raw = str(value.worker_name_raw);
  const join_date = nullableStr(value.join_date);
  const leave_date = nullableStr(value.leave_date);
  const prev_month_workdays = nullableDecimalString(value.prev_month_workdays);
  const hc_workdays = nullableDecimalString(value.hc_workdays);
  const cn_workdays = nullableDecimalString(value.cn_workdays);
  const holiday_workdays = nullableDecimalString(value.holiday_workdays);
  const total_workdays = nullableDecimalString(value.total_workdays);
  const total_hours = nullableDecimalString(value.total_hours);
  const recruiter_raw = typeof value.recruiter_raw === "string" ? value.recruiter_raw : "";
  const match_tier = str(value.match_tier);
  const match_score = nullableDecimalString(value.match_score);
  const has_extracted_cccd = boolOr(value.has_extracted_cccd, false);
  const parse_issues = Array.isArray(value.parse_issues) ? value.parse_issues : [];
  const is_stale = boolOr(value.is_stale, false);

  if (
    !row_id ||
    !batch_id ||
    row_index === null ||
    !worker_name_raw ||
    join_date === undefined ||
    leave_date === undefined ||
    prev_month_workdays === undefined ||
    hc_workdays === undefined ||
    cn_workdays === undefined ||
    holiday_workdays === undefined ||
    total_workdays === undefined ||
    total_hours === undefined ||
    !match_tier ||
    match_score === undefined ||
    has_extracted_cccd === null ||
    is_stale === null
  ) {
    return null;
  }

  return {
    row_id,
    batch_id,
    sheet_name,
    row_index,
    company_raw,
    worker_name_raw,
    join_date,
    leave_date,
    prev_month_workdays,
    hc_workdays,
    cn_workdays,
    holiday_workdays,
    total_workdays,
    total_hours,
    recruiter_raw,
    match_tier,
    match_score,
    has_extracted_cccd,
    parse_issues,
    is_stale,
  };
}

export function projectWorkdayReconItemsResult(value: unknown): WorkdayReconItemsResult | null {
  if (!isRecord(value)) return null;
  const request = projectApprovalRequestRecord(value.request);
  if (!request) return null;

  const period =
    value.period === undefined || value.period === null
      ? null
      : projectReconPeriodSummary(value.period);
  if (value.period !== undefined && value.period !== null && !period) return null;

  let batch_status: WorkdayReconBatchStatusSummary | null = null;
  if (value.batch_status !== undefined && value.batch_status !== null) {
    if (!isRecord(value.batch_status)) return null;
    const batch_id = isApprovalUuid(value.batch_status.batch_id) ? value.batch_status.batch_id : null;
    const revision = nonNegInt(value.batch_status.revision);
    const status = str(value.batch_status.status);
    const is_stale = boolOr(value.batch_status.is_stale, false);
    const published_at = nullableStr(value.batch_status.published_at);
    if (!batch_id || revision === null || !status || is_stale === null || published_at === undefined) {
      return null;
    }
    batch_status = { batch_id, revision, status, is_stale, published_at };
  }

  if (!Array.isArray(value.items)) return null;
  const items: WorkdayReconItemRecord[] = [];
  for (const rawIt of value.items) {
    if (!isRecord(rawIt)) return null;
    const item_id = isApprovalUuid(rawIt.item_id) ? rawIt.item_id : null;
    const request_id = isApprovalUuid(rawIt.request_id) ? rawIt.request_id : null;
    const period_id = isApprovalUuid(rawIt.period_id) ? rawIt.period_id : null;
    const project_id = str(rawIt.project_id);
    const project_name = nullableStr(rawIt.project_name);
    const worker_id = isApprovalUuid(rawIt.worker_id) ? rawIt.worker_id : null;
    const worker_code = nullableStr(rawIt.worker_code);
    const worker_name = str(rawIt.worker_name);
    const masked_cccd = nullableStr(rawIt.masked_cccd);
    const entry_id =
      rawIt.entry_id === undefined || rawIt.entry_id === null
        ? null
        : isApprovalUuid(rawIt.entry_id)
          ? rawIt.entry_id
          : undefined;
    const payroll_row_id =
      rawIt.payroll_row_id === undefined || rawIt.payroll_row_id === null
        ? null
        : isApprovalUuid(rawIt.payroll_row_id)
          ? rawIt.payroll_row_id
          : undefined;
    const policy_id =
      rawIt.policy_id === undefined || rawIt.policy_id === null
        ? null
        : isApprovalUuid(rawIt.policy_id)
          ? rawIt.policy_id
          : undefined;
    const policy_version = nullableNonNegInt(rawIt.policy_version);
    const reason_code = str(rawIt.reason_code);
    const reason_text = str(rawIt.reason_text);
    const note = nullableStr(rawIt.note);
    const engine_result_json = isRecord(rawIt.engine_result_json) ? rawIt.engine_result_json : {};
    const policy_snapshot_json = isRecord(rawIt.policy_snapshot_json) ? rawIt.policy_snapshot_json : {};
    const decision_code = str(rawIt.decision_code);
    const compensation_amount_vnd = decimalStringOrZero(rawIt.compensation_amount_vnd);
    const decision_note = nullableStr(rawIt.decision_note);
    const decided_by_app_user_id =
      rawIt.decided_by_app_user_id === undefined || rawIt.decided_by_app_user_id === null
        ? null
        : isApprovalUuid(rawIt.decided_by_app_user_id)
          ? rawIt.decided_by_app_user_id
          : undefined;
    const decided_by_name = nullableStr(rawIt.decided_by_name);
    const decided_at = nullableStr(rawIt.decided_at);
    const is_stale = boolOr(rawIt.is_stale, false);
    const created_at = str(rawIt.created_at);
    const updated_at = str(rawIt.updated_at);

    if (
      !item_id ||
      !request_id ||
      !period_id ||
      !project_id ||
      project_name === undefined ||
      !worker_id ||
      worker_code === undefined ||
      !worker_name ||
      masked_cccd === undefined ||
      entry_id === undefined ||
      payroll_row_id === undefined ||
      policy_id === undefined ||
      policy_version === undefined ||
      !reason_code ||
      !reason_text ||
      note === undefined ||
      !decision_code ||
      compensation_amount_vnd === null ||
      decision_note === undefined ||
      decided_by_app_user_id === undefined ||
      decided_by_name === undefined ||
      decided_at === undefined ||
      is_stale === null ||
      !created_at ||
      !updated_at
    ) {
      return null;
    }

    items.push({
      item_id,
      request_id,
      period_id,
      project_id,
      project_name,
      worker_id,
      worker_code,
      worker_name,
      masked_cccd,
      entry_id,
      payroll_row_id,
      policy_id,
      policy_version,
      reason_code,
      reason_text,
      note,
      engine_result_json,
      policy_snapshot_json,
      decision_code,
      compensation_amount_vnd,
      decision_note,
      decided_by_app_user_id,
      decided_by_name,
      decided_at,
      is_stale,
      created_at,
      updated_at,
    });
  }

  const partner_rows_by_worker: Record<string, WorkdayReconPartnerRow[]> = {};
  if (isRecord(value.partner_rows_by_worker)) {
    for (const [wid, rawList] of Object.entries(value.partner_rows_by_worker)) {
      if (!Array.isArray(rawList)) return null;
      const rows: WorkdayReconPartnerRow[] = [];
      for (const rawRow of rawList) {
        const projected = projectReconPartnerRow(rawRow);
        if (!projected) return null;
        rows.push(projected);
      }
      partner_rows_by_worker[wid] = rows;
    }
  }

  const policy_by_item: Record<string, Record<string, unknown>> = {};
  if (isRecord(value.policy_by_item)) {
    for (const [iid, rawPol] of Object.entries(value.policy_by_item)) {
      if (isRecord(rawPol)) policy_by_item[iid] = rawPol;
    }
  }

  const bi_context_by_worker: Record<string, WorkdayReconBiContext> = {};
  if (isRecord(value.bi_context_by_worker)) {
    for (const [wid, rawCtx] of Object.entries(value.bi_context_by_worker)) {
      if (!isRecord(rawCtx)) return null;
      const worker_id = isApprovalUuid(rawCtx.worker_id) ? rawCtx.worker_id : null;
      const worker_code = nullableStr(rawCtx.worker_code);
      const full_name = str(rawCtx.full_name) ?? "";
      if (!worker_id || worker_code === undefined || !Array.isArray(rawCtx.episodes) || !Array.isArray(rawCtx.attendance_dates)) {
        return null;
      }
      const episodes: WorkdayReconBiEpisode[] = [];
      for (const rawEp of rawCtx.episodes) {
        if (!isRecord(rawEp)) return null;
        const entry_id = isApprovalUuid(rawEp.entry_id) ? rawEp.entry_id : null;
        const project_id = str(rawEp.project_id);
        const assignment_kind = str(rawEp.assignment_kind) ?? "PRIMARY";
        const join_date = nullableStr(rawEp.join_date);
        const leave_date = nullableStr(rawEp.leave_date);
        const status = str(rawEp.status) ?? "ON";
        if (!entry_id || !project_id || join_date === undefined || leave_date === undefined) return null;
        episodes.push({ entry_id, project_id, assignment_kind, join_date, leave_date, status });
      }
      const attendance_dates = rawCtx.attendance_dates.filter((d): d is string => typeof d === "string");
      bi_context_by_worker[wid] = {
        worker_id,
        worker_code,
        full_name,
        episodes,
        attendance_dates,
      };
    }
  }

  const can_review_items = boolOr(value.can_review_items, false);
  const can_export_partner = boolOr(value.can_export_partner, false);
  if (can_review_items === null || can_export_partner === null) return null;

  return {
    request,
    period,
    batch_status,
    items,
    partner_rows_by_worker,
    policy_by_item,
    bi_context_by_worker,
    can_review_items,
    can_export_partner,
  };
}

export function projectWorkdayReconReviewResult(value: unknown): WorkdayReconReviewResult | null {
  if (!isRecord(value) || !isRecord(value.item)) return null;
  const it = value.item;
  const item_id = isApprovalUuid(it.item_id) ? it.item_id : null;
  const request_id = isApprovalUuid(it.request_id) ? it.request_id : null;
  const decision_code = str(it.decision_code);
  const compensation_amount_vnd = decimalStringOrZero(it.compensation_amount_vnd);
  const decision_note = nullableStr(it.decision_note);
  const decided_by_app_user_id =
    it.decided_by_app_user_id === undefined || it.decided_by_app_user_id === null
      ? null
      : isApprovalUuid(it.decided_by_app_user_id)
        ? it.decided_by_app_user_id
        : undefined;
  const decided_at = nullableStr(it.decided_at);
  const updated_at = str(it.updated_at);
  const request_compensation_amount_vnd = decimalStringOrZero(value.request_compensation_amount_vnd);

  if (
    !item_id ||
    !request_id ||
    !decision_code ||
    compensation_amount_vnd === null ||
    decision_note === undefined ||
    decided_by_app_user_id === undefined ||
    decided_at === undefined ||
    !updated_at ||
    request_compensation_amount_vnd === null
  ) {
    return null;
  }

  return {
    item: {
      item_id,
      request_id,
      decision_code,
      compensation_amount_vnd,
      decision_note,
      decided_by_app_user_id,
      decided_at,
      updated_at,
    },
    request_compensation_amount_vnd,
  };
}

export function projectWorkdayPartnerExportPayload(
  value: unknown,
): WorkdayPartnerExportPayload | null {
  if (!isRecord(value)) return null;
  const request = projectApprovalRequestRecord(value.request);
  const period_code = typeof value.period_code === "string" ? value.period_code : "";
  if (!request || !Array.isArray(value.rows)) return null;

  const rows: WorkdayPartnerExportRow[] = [];
  for (const rawRow of value.rows) {
    if (!isRecord(rawRow)) return null;
    const worker_code = typeof rawRow.worker_code === "string" ? rawRow.worker_code : "";
    const worker_name = str(rawRow.worker_name);
    const project_name = str(rawRow.project_name) ?? "";
    const request_code = str(rawRow.request_code) ?? request.request_code;
    const row_period_code = typeof rawRow.period_code === "string" ? rawRow.period_code : period_code;
    const bi_join_date = nullableStr(rawRow.bi_join_date);
    const bi_leave_date = nullableStr(rawRow.bi_leave_date);
    const payroll_workdays = decimalStringOrZero(rawRow.payroll_workdays);
    const bi_workdays = decimalStringOrZero(rawRow.bi_workdays);
    const discrepancy_workdays = decimalStringOrZero(rawRow.discrepancy_workdays);
    const scenario_codes = Array.isArray(rawRow.scenario_codes)
      ? rawRow.scenario_codes.filter((c): c is string => typeof c === "string")
      : [];
    const decision_code = str(rawRow.decision_code) ?? "PENDING";
    const decision_label = str(rawRow.decision_label) ?? decision_code;
    const note = nullableStr(rawRow.note);

    if (
      !worker_name ||
      bi_join_date === undefined ||
      bi_leave_date === undefined ||
      payroll_workdays === null ||
      bi_workdays === null ||
      discrepancy_workdays === null ||
      note === undefined
    ) {
      return null;
    }

    rows.push({
      period_code: row_period_code,
      request_code,
      project_name,
      worker_code,
      worker_name,
      bi_join_date,
      bi_leave_date,
      payroll_workdays,
      bi_workdays,
      discrepancy_workdays,
      scenario_codes,
      decision_code,
      decision_label,
      note,
    });
  }

  return { request, period_code, rows };
}

function projectWorkerVerifiedPayrollRow(value: unknown): WorkerPortalVerifiedPayrollRow | null {
  if (!isRecord(value)) return null;
  const row_id = isApprovalUuid(value.row_id) ? value.row_id : null;
  const period_id =
    value.period_id === undefined || value.period_id === null
      ? undefined
      : isApprovalUuid(value.period_id)
        ? value.period_id
        : null;
  const period_code =
    value.period_code === undefined || value.period_code === null
      ? undefined
      : typeof value.period_code === "string"
        ? value.period_code
        : null;
  const total_workdays = nullableDecimalString(value.total_workdays);
  const hc_workdays = nullableDecimalString(value.hc_workdays);
  const cn_workdays = nullableDecimalString(value.cn_workdays);
  const holiday_workdays = nullableDecimalString(value.holiday_workdays);
  const prev_month_workdays = nullableDecimalString(value.prev_month_workdays);
  const total_hours = nullableDecimalString(value.total_hours);
  const match_tier = str(value.match_tier);

  if (
    !row_id ||
    period_id === null ||
    period_code === null ||
    total_workdays === undefined ||
    hc_workdays === undefined ||
    cn_workdays === undefined ||
    holiday_workdays === undefined ||
    prev_month_workdays === undefined ||
    total_hours === undefined ||
    !match_tier
  ) {
    return null;
  }

  // Strict privacy guard: NEVER expose unverified partner payroll rows on Worker Portal.
  if (match_tier !== "CONFIRMED_MANUAL" && match_tier !== "AUTO_DETERMINISTIC") {
    return null;
  }

  return {
    row_id,
    ...(period_id !== undefined ? { period_id } : {}),
    ...(period_code !== undefined ? { period_code } : {}),
    total_workdays,
    hc_workdays,
    cn_workdays,
    holiday_workdays,
    prev_month_workdays,
    total_hours,
    match_tier,
  };
}

function projectWorkerDisputeSummary(value: unknown): WorkerPortalDisputeSummary | null {
  if (!isRecord(value)) return null;
  const request_id = isApprovalUuid(value.request_id) ? value.request_id : null;
  const request_code = str(value.request_code);
  const period_id =
    value.period_id === undefined || value.period_id === null
      ? null
      : isApprovalUuid(value.period_id)
        ? value.period_id
        : undefined;
  const period_code = nullableStr(value.period_code);
  const project_id = nullableStr(value.project_id);
  const project_name = nullableStr(value.project_name);
  const status = str(value.status);
  const title = str(value.title);
  const current_node_key = nullableStr(value.current_node_key);
  const current_node_title = nullableStr(value.current_node_title);
  const compensation_amount_vnd = decimalStringOrZero(value.compensation_amount_vnd);
  const disbursed_amount_vnd = nullableDecimalString(value.disbursed_amount_vnd);
  const reason_code = nullableStr(value.reason_code);
  const reason_text = nullableStr(value.reason_text);
  const decision_code = nullableStr(value.decision_code);
  const decision_note = nullableStr(value.decision_note);
  const created_at = str(value.created_at);
  const updated_at = str(value.updated_at);

  if (
    !request_id ||
    !request_code ||
    period_id === undefined ||
    period_code === undefined ||
    project_id === undefined ||
    project_name === undefined ||
    !status ||
    !title ||
    current_node_key === undefined ||
    current_node_title === undefined ||
    compensation_amount_vnd === null ||
    disbursed_amount_vnd === undefined ||
    reason_code === undefined ||
    reason_text === undefined ||
    decision_code === undefined ||
    decision_note === undefined ||
    !created_at ||
    !updated_at
  ) {
    return null;
  }

  return {
    request_id,
    request_code,
    period_id,
    period_code,
    project_id,
    project_name,
    status,
    title,
    current_node_key,
    current_node_title,
    compensation_amount_vnd,
    disbursed_amount_vnd,
    ...(reason_code !== null ? { reason_code } : {}),
    ...(reason_text !== null ? { reason_text } : {}),
    ...(decision_code !== null ? { decision_code } : {}),
    ...(decision_note !== null ? { decision_note } : {}),
    created_at,
    updated_at,
  };
}

export function projectWorkerPortalDisputesListResult(
  value: unknown,
): WorkerPortalDisputesListResult | null {
  if (!isRecord(value) || !isRecord(value.worker)) return null;
  const worker_account_id = isApprovalUuid(value.worker.worker_account_id)
    ? value.worker.worker_account_id
    : null;
  const worker_id =
    value.worker.worker_id === undefined || value.worker.worker_id === null
      ? null
      : isApprovalUuid(value.worker.worker_id)
        ? value.worker.worker_id
        : undefined;
  const worker_code = nullableStr(value.worker.worker_code);
  const display_name = str(value.worker.display_name);
  if (
    !worker_account_id ||
    worker_id === undefined ||
    worker_code === undefined ||
    !display_name ||
    !Array.isArray(value.periods) ||
    !Array.isArray(value.episodes) ||
    !Array.isArray(value.disputes)
  ) {
    return null;
  }

  const periods: WorkdayReconPeriodSummary[] = [];
  for (const rawP of value.periods) {
    const p = projectReconPeriodSummary(rawP);
    if (!p) return null;
    periods.push(p);
  }

  const episodes: WorkerPortalEpisodeSummary[] = [];
  for (const rawEp of value.episodes) {
    if (!isRecord(rawEp)) return null;
    const entry_id = isApprovalUuid(rawEp.entry_id) ? rawEp.entry_id : null;
    const employee_code = nullableStr(rawEp.employee_code);
    const project_id = str(rawEp.project_id);
    const project_name = nullableStr(rawEp.project_name);
    const assignment_kind = str(rawEp.assignment_kind) ?? "PRIMARY";
    const first_work_date = nullableStr(rawEp.first_work_date);
    if (
      !entry_id ||
      employee_code === undefined ||
      !project_id ||
      project_name === undefined ||
      first_work_date === undefined ||
      !Array.isArray(rawEp.verified_payroll_rows)
    ) {
      return null;
    }
    const verified_payroll_rows: WorkerPortalVerifiedPayrollRow[] = [];
    for (const rawPr of rawEp.verified_payroll_rows) {
      const pr = projectWorkerVerifiedPayrollRow(rawPr);
      if (pr) verified_payroll_rows.push(pr);
    }
    episodes.push({
      entry_id,
      employee_code,
      project_id,
      project_name,
      assignment_kind,
      first_work_date,
      verified_payroll_rows,
    });
  }

  const disputes: WorkerPortalDisputeSummary[] = [];
  for (const rawD of value.disputes) {
    const d = projectWorkerDisputeSummary(rawD);
    if (!d) return null;
    disputes.push(d);
  }

  return {
    worker: { worker_account_id, worker_id, worker_code, display_name },
    periods,
    episodes,
    disputes,
  };
}

export function projectWorkerPortalDisputeDetailResult(
  value: unknown,
): WorkerPortalDisputeDetailResult | null {
  if (!isRecord(value)) return null;
  const dispute = projectWorkerDisputeSummary(value.dispute);
  if (
    !dispute ||
    !Array.isArray(value.items) ||
    !Array.isArray(value.timeline) ||
    !Array.isArray(value.verified_payroll_rows)
  ) {
    return null;
  }

  const items: WorkerPortalDisputeDetailResult["items"] = [];
  for (const rawIt of value.items) {
    if (!isRecord(rawIt)) return null;
    const item_id = isApprovalUuid(rawIt.item_id) ? rawIt.item_id : null;
    const entry_id =
      rawIt.entry_id === undefined || rawIt.entry_id === null
        ? null
        : isApprovalUuid(rawIt.entry_id)
          ? rawIt.entry_id
          : undefined;
    const reason_code = str(rawIt.reason_code);
    const reason_text = str(rawIt.reason_text);
    const note = nullableStr(rawIt.note);
    const decision_code = str(rawIt.decision_code);
    const compensation_amount_vnd = decimalStringOrZero(rawIt.compensation_amount_vnd);
    const decision_note = nullableStr(rawIt.decision_note);
    const decided_at = nullableStr(rawIt.decided_at);
    const is_stale = boolOr(rawIt.is_stale, false);
    const created_at = str(rawIt.created_at);
    if (
      !item_id ||
      entry_id === undefined ||
      !reason_code ||
      !reason_text ||
      note === undefined ||
      !decision_code ||
      compensation_amount_vnd === null ||
      decision_note === undefined ||
      decided_at === undefined ||
      is_stale === null ||
      !created_at
    ) {
      return null;
    }
    items.push({
      item_id,
      entry_id,
      reason_code,
      reason_text,
      note,
      decision_code,
      compensation_amount_vnd,
      decision_note,
      decided_at,
      is_stale,
      created_at,
    });
  }

  const timeline: WorkerPortalDisputeDetailResult["timeline"] = [];
  for (const rawEv of value.timeline) {
    if (!isRecord(rawEv)) return null;
    const event_id = isApprovalUuid(rawEv.event_id) ? rawEv.event_id : null;
    const event_type = str(rawEv.event_type);
    const node_key = nullableStr(rawEv.node_key);
    const comment_text = nullableStr(rawEv.comment_text);
    const created_at = str(rawEv.created_at);
    if (!event_id || !event_type || node_key === undefined || comment_text === undefined || !created_at) {
      return null;
    }
    timeline.push({ event_id, event_type, node_key, comment_text, created_at });
  }

  const verified_payroll_rows: WorkerPortalVerifiedPayrollRow[] = [];
  for (const rawPr of value.verified_payroll_rows) {
    const pr = projectWorkerVerifiedPayrollRow(rawPr);
    if (pr) verified_payroll_rows.push(pr);
  }

  const attachments: ApprovalAttachmentRecord[] = [];
  if (Array.isArray(value.attachments)) {
    for (const rawAtt of value.attachments) {
      const att = projectApprovalAttachmentRecord(rawAtt);
      if (!att) return null;
      attachments.push(att);
    }
  }

  return { dispute, items, timeline, verified_payroll_rows, attachments };
}

export function projectWorkerPortalDisputeCreateResult(
  value: unknown,
): WorkerPortalDisputeCreateResult | null {
  if (!isRecord(value) || !isRecord(value.dispute) || !isRecord(value.item)) return null;
  const d = value.dispute;
  const request_id = isApprovalUuid(d.request_id) ? d.request_id : null;
  const request_code = str(d.request_code);
  const status = str(d.status);
  const project_id = nullableStr(d.project_id);
  const period_id =
    d.period_id === undefined || d.period_id === null
      ? null
      : isApprovalUuid(d.period_id)
        ? d.period_id
        : undefined;
  const rawIds = d.new_task_assignee_ids ?? [];
  const created_at = str(d.created_at);
  const item_id = isApprovalUuid(value.item.item_id) ? value.item.item_id : null;
  const decision_code = str(value.item.decision_code);

  if (
    !request_id ||
    !request_code ||
    !status ||
    project_id === undefined ||
    period_id === undefined ||
    !Array.isArray(rawIds) ||
    !created_at ||
    !item_id ||
    !decision_code
  ) {
    return null;
  }

  const new_task_assignee_ids: string[] = [];
  for (const id of rawIds) {
    if (!isApprovalUuid(id)) return null;
    new_task_assignee_ids.push(id);
  }

  return {
    dispute: {
      request_id,
      request_code,
      status,
      project_id,
      period_id,
      new_task_assignee_ids,
      created_at,
    },
    item: { item_id, decision_code },
  };
}

// ---------------------------------------------------------------------------
// Phase 5 — n8n Outbox, AI Precheck / Match Callbacks, SLA & Payroll KPI
// ---------------------------------------------------------------------------

export const APPROVAL_AI_OUTBOX_KINDS = ["AI_PRECHECK", "AI_MATCH_RESOLVER"] as const;
export type ApprovalAiOutboxKind = (typeof APPROVAL_AI_OUTBOX_KINDS)[number];

export const APPROVAL_AI_OUTBOX_STATUSES = [
  "PENDING",
  "DISPATCHED",
  "COMPLETED",
  "FAILED",
  "TIMED_OUT",
] as const;
export type ApprovalAiOutboxStatus = (typeof APPROVAL_AI_OUTBOX_STATUSES)[number];

export const APPROVAL_AI_PRECHECK_VERDICTS = ["PASS", "WARNING", "HIGH_RISK"] as const;
export type ApprovalAiPrecheckVerdict = (typeof APPROVAL_AI_PRECHECK_VERDICTS)[number];

export const N8N_INTEGRATION_MAX_BODY_BYTES = 65_536;
export const N8N_IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]{8,128}$/;

export type ApprovalAiOutboxRecord = {
  outbox_id: string;
  outbox_kind: ApprovalAiOutboxKind;
  request_id: string | null;
  task_id: string | null;
  row_id: string | null;
  idempotency_key: string;
  status: ApprovalAiOutboxStatus;
  payload_json: Record<string, unknown>;
  response_json: Record<string, unknown> | null;
  attempt_count: number;
  last_error: string | null;
  dispatched_at: string | null;
  completed_at: string | null;
  created_by_app_user_id: string | null;
  created_at: string;
  updated_at: string;
};

export type ApprovalAiOutboxEnqueueResult = {
  outbox: ApprovalAiOutboxRecord;
  replayed: boolean;
};

export type ApprovalAiOutboxListResult = {
  items: ApprovalAiOutboxRecord[];
};

export type ApprovalAiPrecheckCallbackBody = {
  verdict: ApprovalAiPrecheckVerdict;
  summary: string;
  findings: unknown[];
  partner_message_draft: string | null;
  raw_metadata: Record<string, unknown>;
};

export type ApprovalAiPrecheckRecordResult = {
  task: {
    task_id: string;
    request_id: string;
    status: string;
    ai_precheck_status: ApprovalAiPrecheckVerdict | null;
    ai_precheck_result_json: Record<string, unknown> | null;
    decided_at: string | null;
  };
  event_id: string;
  outbox_updated_count: number;
  replayed: boolean;
};

export type WorkdayAiMatchCandidate = {
  worker_id: string;
  worker_code?: string | null;
  display_name?: string | null;
  confidence?: number | null;
  reason?: string | null;
};

export type WorkdayAiMatchCallbackBody = {
  candidates: WorkdayAiMatchCandidate[];
  summary: string | null;
};

export type WorkdayAiMatchRecordResult = {
  row: {
    row_id: string;
    match_tier: string;
    resolved_worker_id: string | null;
    ai_match_candidates: unknown[];
    updated_at: string;
  };
  applied: boolean;
  skipped_reason: string | null;
  outbox_updated_count: number;
  replayed: boolean;
};

export type ApprovalSlaEscalatedTask = {
  task_id: string;
  request_id: string;
  request_code: string;
  title: string;
  source_module: string;
  due_at: string;
  assignee_app_user_ids: string[];
};

export type ApprovalSlaEscalationScanResult = {
  scanned_count: number;
  escalated_count: number;
  tasks: ApprovalSlaEscalatedTask[];
};

export type WorkdayPayrollKpiSnapshotRecord = {
  snapshot_id: string;
  period_id: string;
  project_id: string;
  project_name: string | null;
  recruiter_app_user_id: string | null;
  recruiter_name: string | null;
  recruiter_pool_code: "SYSTEM_POOL" | null;
  department_id: string | null;
  department_name: string | null;
  policy_id: string | null;
  policy_version: number | null;
  total_payroll_rows: number;
  eligible_worker_count: number;
  ineligible_worker_count: number;
  unmatched_row_count: number;
  total_workdays_sum: number;
  eligible_workdays_sum: number;
  total_hours_sum: number;
  is_stale: boolean;
  computed_by_app_user_id: string | null;
  computed_at: string;
};

export type WorkdayPayrollKpiListResult = {
  period_id: string;
  snapshots: WorkdayPayrollKpiSnapshotRecord[];
};

export type WorkdayPayrollKpiComputeResult = {
  period_id: string;
  snapshot_count: number;
  stale_cleared: number;
  snapshots: WorkdayPayrollKpiSnapshotRecord[];
};

const OUTBOX_KIND_SET = new Set<string>(APPROVAL_AI_OUTBOX_KINDS);
const OUTBOX_STATUS_SET = new Set<string>(APPROVAL_AI_OUTBOX_STATUSES);
const AI_VERDICT_SET = new Set<string>(APPROVAL_AI_PRECHECK_VERDICTS);

const PRECHECK_CALLBACK_ALLOWED_KEYS = new Set([
  "verdict",
  "summary",
  "findings",
  "partner_message_draft",
  "raw_metadata",
]);

const MATCH_SUGGESTION_CALLBACK_ALLOWED_KEYS = new Set(["candidates", "summary"]);
const MATCH_CANDIDATE_ALLOWED_KEYS = new Set([
  "worker_id",
  "worker_code",
  "display_name",
  "confidence",
  "reason",
]);

const RETRY_AI_ALLOWED_KEYS = new Set(["task_id", "idempotency_key"]);
const BATCH_AI_MATCH_ALLOWED_KEYS = new Set(["row_ids", "idempotency_key"]);
const RECOMPUTE_KPI_ALLOWED_KEYS = new Set(["period_id", "project_id"]);

function hasOnlyAllowedKeys(obj: Record<string, unknown>, allowed: Set<string>): boolean {
  return !Object.keys(obj).some((k) => !allowed.has(k));
}

function parseOptionalIdempotencyKey(value: unknown): string | null | undefined {
  if (value === undefined || value === null || value === "") return null;
  if (!isApprovalUuid(value)) return undefined;
  return value.toLowerCase();
}

export function parseN8nPrecheckResultBody(
  body: unknown,
):
  | { ok: true; value: ApprovalAiPrecheckCallbackBody }
  | { ok: false; code: ApprovalErrorCode } {
  if (!isRecord(body) || !hasOnlyAllowedKeys(body, PRECHECK_CALLBACK_ALLOWED_KEYS)) {
    return { ok: false, code: "APPROVAL_INPUT_INVALID" };
  }
  const verdict = typeof body.verdict === "string" ? body.verdict.trim().toUpperCase() : "";
  if (!AI_VERDICT_SET.has(verdict)) {
    return { ok: false, code: "APPROVAL_INPUT_INVALID" };
  }
  const summary = normalizeMultilineText(body.summary, 4000);
  if (!summary) {
    return { ok: false, code: "APPROVAL_INPUT_INVALID" };
  }

  let findings: unknown[] = [];
  if (body.findings !== undefined && body.findings !== null) {
    if (!Array.isArray(body.findings) || body.findings.length > 50) {
      return { ok: false, code: "APPROVAL_INPUT_INVALID" };
    }
    findings = body.findings;
  }

  let partner_message_draft: string | null = null;
  if (body.partner_message_draft !== undefined && body.partner_message_draft !== null) {
    const parsedDraft = normalizeMultilineText(body.partner_message_draft, 4000);
    if (parsedDraft === undefined) {
      return { ok: false, code: "APPROVAL_INPUT_INVALID" };
    }
    partner_message_draft = parsedDraft;
  }

  let raw_metadata: Record<string, unknown> = {};
  if (body.raw_metadata !== undefined && body.raw_metadata !== null) {
    if (!isRecord(body.raw_metadata)) {
      return { ok: false, code: "APPROVAL_INPUT_INVALID" };
    }
    raw_metadata = body.raw_metadata;
  }

  return {
    ok: true,
    value: {
      verdict: verdict as ApprovalAiPrecheckVerdict,
      summary,
      findings,
      partner_message_draft,
      raw_metadata,
    },
  };
}

export function parseN8nMatchSuggestionBody(
  body: unknown,
):
  | { ok: true; value: WorkdayAiMatchCallbackBody }
  | { ok: false; code: ApprovalErrorCode } {
  if (!isRecord(body) || !hasOnlyAllowedKeys(body, MATCH_SUGGESTION_CALLBACK_ALLOWED_KEYS)) {
    return { ok: false, code: "APPROVAL_INPUT_INVALID" };
  }
  if (!Array.isArray(body.candidates) || body.candidates.length > 10) {
    return { ok: false, code: "APPROVAL_INPUT_INVALID" };
  }

  const candidates: WorkdayAiMatchCandidate[] = [];
  for (const item of body.candidates) {
    if (!isRecord(item) || !hasOnlyAllowedKeys(item, MATCH_CANDIDATE_ALLOWED_KEYS)) {
      return { ok: false, code: "APPROVAL_INPUT_INVALID" };
    }
    if (!isApprovalUuid(item.worker_id)) {
      return { ok: false, code: "APPROVAL_INPUT_INVALID" };
    }
    const candidate: WorkdayAiMatchCandidate = {
      worker_id: item.worker_id.toLowerCase(),
    };
    if (item.worker_code !== undefined && item.worker_code !== null) {
      const code = normalizeSingleLineText(item.worker_code, 64);
      if (code === undefined) return { ok: false, code: "APPROVAL_INPUT_INVALID" };
      candidate.worker_code = code;
    }
    if (item.display_name !== undefined && item.display_name !== null) {
      const name = normalizeSingleLineText(item.display_name, 160);
      if (name === undefined) return { ok: false, code: "APPROVAL_INPUT_INVALID" };
      candidate.display_name = name;
    }
    if (item.confidence !== undefined && item.confidence !== null) {
      if (
        typeof item.confidence !== "number" ||
        !Number.isFinite(item.confidence) ||
        item.confidence < 0 ||
        item.confidence > 1
      ) {
        return { ok: false, code: "APPROVAL_INPUT_INVALID" };
      }
      candidate.confidence = Math.round(item.confidence * 10_000) / 10_000;
    }
    if (item.reason !== undefined && item.reason !== null) {
      const reason = normalizeSingleLineText(item.reason, 400);
      if (reason === undefined) return { ok: false, code: "APPROVAL_INPUT_INVALID" };
      candidate.reason = reason;
    }
    candidates.push(candidate);
  }

  let summary: string | null = null;
  if (body.summary !== undefined && body.summary !== null) {
    const parsedSummary = normalizeMultilineText(body.summary, 1000);
    if (parsedSummary === undefined) return { ok: false, code: "APPROVAL_INPUT_INVALID" };
    summary = parsedSummary;
  }

  return { ok: true, value: { candidates, summary } };
}

export function parseRetryApprovalAiBody(
  body: unknown,
):
  | { ok: true; value: { task_id: string | null; idempotency_key: string | null } }
  | { ok: false; code: ApprovalErrorCode } {
  if (body === undefined || body === null) {
    return { ok: true, value: { task_id: null, idempotency_key: null } };
  }
  if (!isRecord(body) || !hasOnlyAllowedKeys(body, RETRY_AI_ALLOWED_KEYS)) {
    return { ok: false, code: "APPROVAL_INPUT_INVALID" };
  }
  let task_id: string | null = null;
  if (body.task_id !== undefined && body.task_id !== null && body.task_id !== "") {
    if (!isApprovalUuid(body.task_id)) {
      return { ok: false, code: "APPROVAL_INPUT_INVALID" };
    }
    task_id = body.task_id.toLowerCase();
  }
  const idem = parseOptionalIdempotencyKey(body.idempotency_key);
  if (idem === undefined) {
    return { ok: false, code: "APPROVAL_INPUT_INVALID" };
  }
  return { ok: true, value: { task_id, idempotency_key: idem } };
}

export function parseTriggerBatchAiMatchBody(
  body: unknown,
):
  | { ok: true; value: { row_ids: string[] | null; idempotency_key: string | null } }
  | { ok: false; code: ApprovalErrorCode } {
  if (body === undefined || body === null) {
    return { ok: true, value: { row_ids: null, idempotency_key: null } };
  }
  if (!isRecord(body) || !hasOnlyAllowedKeys(body, BATCH_AI_MATCH_ALLOWED_KEYS)) {
    return { ok: false, code: "APPROVAL_INPUT_INVALID" };
  }
  let row_ids: string[] | null = null;
  if (body.row_ids !== undefined && body.row_ids !== null) {
    if (!Array.isArray(body.row_ids) || body.row_ids.length === 0 || body.row_ids.length > 200) {
      return { ok: false, code: "APPROVAL_INPUT_INVALID" };
    }
    const deduped: string[] = [];
    const seen = new Set<string>();
    for (const rawId of body.row_ids) {
      if (!isApprovalUuid(rawId)) {
        return { ok: false, code: "APPROVAL_INPUT_INVALID" };
      }
      const norm = rawId.toLowerCase();
      if (!seen.has(norm)) {
        seen.add(norm);
        deduped.push(norm);
      }
    }
    row_ids = deduped;
  }
  const idem = parseOptionalIdempotencyKey(body.idempotency_key);
  if (idem === undefined) {
    return { ok: false, code: "APPROVAL_INPUT_INVALID" };
  }
  return { ok: true, value: { row_ids, idempotency_key: idem } };
}

export function parseWorkdayKpiQuery(
  params: URLSearchParams,
):
  | { ok: true; value: { period_id: string; project_id: string | null } }
  | { ok: false; code: ApprovalErrorCode } {
  const allowed = new Set(["period_id", "periodId", "project_id", "projectId"]);
  for (const key of params.keys()) {
    if (!allowed.has(key)) return { ok: false, code: "APPROVAL_INVALID_QUERY" };
  }
  const periodVals = [...params.getAll("period_id"), ...params.getAll("periodId")];
  const projectVals = [...params.getAll("project_id"), ...params.getAll("projectId")];
  if (periodVals.length !== 1 || projectVals.length > 1) {
    return { ok: false, code: "APPROVAL_INVALID_QUERY" };
  }
  const period_id = periodVals[0].trim();
  if (!isApprovalUuid(period_id)) {
    return { ok: false, code: "APPROVAL_INVALID_QUERY" };
  }
  let project_id: string | null = null;
  if (projectVals.length === 1) {
    const trimmedProj = projectVals[0].trim();
    if (trimmedProj !== "") {
      if (!APPROVAL_PROJECT_ID_PATTERN.test(trimmedProj)) {
        return { ok: false, code: "APPROVAL_INVALID_QUERY" };
      }
      project_id = trimmedProj;
    }
  }
  return { ok: true, value: { period_id: period_id.toLowerCase(), project_id } };
}

export function parseRecomputeWorkdayKpiBody(
  body: unknown,
):
  | { ok: true; value: { period_id: string; project_id: string | null } }
  | { ok: false; code: ApprovalErrorCode } {
  if (!isRecord(body) || !hasOnlyAllowedKeys(body, RECOMPUTE_KPI_ALLOWED_KEYS)) {
    return { ok: false, code: "APPROVAL_INPUT_INVALID" };
  }
  if (!isApprovalUuid(body.period_id)) {
    return { ok: false, code: "APPROVAL_INPUT_INVALID" };
  }
  let project_id: string | null = null;
  if (body.project_id !== undefined && body.project_id !== null && body.project_id !== "") {
    if (
      typeof body.project_id !== "string" ||
      !APPROVAL_PROJECT_ID_PATTERN.test(body.project_id.trim())
    ) {
      return { ok: false, code: "APPROVAL_INPUT_INVALID" };
    }
    project_id = body.project_id.trim();
  }
  return {
    ok: true,
    value: {
      period_id: body.period_id.toLowerCase(),
      project_id,
    },
  };
}

export function projectApprovalAiOutboxRecord(value: unknown): ApprovalAiOutboxRecord | null {
  if (!isRecord(value)) return null;
  const outbox_id = isApprovalUuid(value.outbox_id) ? value.outbox_id : null;
  const outbox_kind = str(value.outbox_kind);
  const request_id =
    value.request_id === undefined || value.request_id === null
      ? null
      : isApprovalUuid(value.request_id)
        ? value.request_id
        : undefined;
  const task_id =
    value.task_id === undefined || value.task_id === null
      ? null
      : isApprovalUuid(value.task_id)
        ? value.task_id
        : undefined;
  const row_id =
    value.row_id === undefined || value.row_id === null
      ? null
      : isApprovalUuid(value.row_id)
        ? value.row_id
        : undefined;
  const idempotency_key = str(value.idempotency_key);
  const status = str(value.status);
  const payload_json = isRecord(value.payload_json) ? value.payload_json : null;
  const response_json =
    value.response_json === undefined || value.response_json === null
      ? null
      : isRecord(value.response_json)
        ? value.response_json
        : undefined;
  const attempt_count = nonNegInt(value.attempt_count ?? 0);
  const last_error = nullableStr(value.last_error);
  const dispatched_at = nullableStr(value.dispatched_at);
  const completed_at = nullableStr(value.completed_at);
  const created_by_app_user_id =
    value.created_by_app_user_id === undefined || value.created_by_app_user_id === null
      ? null
      : isApprovalUuid(value.created_by_app_user_id)
        ? value.created_by_app_user_id
        : undefined;
  const created_at = str(value.created_at);
  const updated_at = str(value.updated_at);

  if (
    !outbox_id ||
    !outbox_kind ||
    !OUTBOX_KIND_SET.has(outbox_kind) ||
    request_id === undefined ||
    task_id === undefined ||
    row_id === undefined ||
    !idempotency_key ||
    !status ||
    !OUTBOX_STATUS_SET.has(status) ||
    !payload_json ||
    response_json === undefined ||
    attempt_count === null ||
    last_error === undefined ||
    dispatched_at === undefined ||
    completed_at === undefined ||
    created_by_app_user_id === undefined ||
    !created_at ||
    !updated_at
  ) {
    return null;
  }

  return {
    outbox_id,
    outbox_kind: outbox_kind as ApprovalAiOutboxKind,
    request_id,
    task_id,
    row_id,
    idempotency_key,
    status: status as ApprovalAiOutboxStatus,
    payload_json,
    response_json,
    attempt_count,
    last_error,
    dispatched_at,
    completed_at,
    created_by_app_user_id,
    created_at,
    updated_at,
  };
}

export function projectApprovalAiOutboxEnqueueResult(
  value: unknown,
): ApprovalAiOutboxEnqueueResult | null {
  if (!isRecord(value) || typeof value.replayed !== "boolean") return null;
  const outbox = projectApprovalAiOutboxRecord(value.outbox);
  if (!outbox) return null;
  return { outbox, replayed: value.replayed };
}

export function projectApprovalAiOutboxListResult(
  value: unknown,
): ApprovalAiOutboxListResult | null {
  if (!isRecord(value) || !Array.isArray(value.items)) return null;
  const items: ApprovalAiOutboxRecord[] = [];
  for (const raw of value.items) {
    const item = projectApprovalAiOutboxRecord(raw);
    if (!item) return null;
    items.push(item);
  }
  return { items };
}

export function projectApprovalAiPrecheckResult(
  value: unknown,
): ApprovalAiPrecheckRecordResult | null {
  if (!isRecord(value) || !isRecord(value.task)) return null;
  const t = value.task;
  const task_id = isApprovalUuid(t.task_id) ? t.task_id : null;
  const request_id = isApprovalUuid(t.request_id) ? t.request_id : null;
  const status = str(t.status);
  const ai_precheck_status = nullableStr(t.ai_precheck_status);
  const ai_precheck_result_json =
    t.ai_precheck_result_json === undefined || t.ai_precheck_result_json === null
      ? null
      : isRecord(t.ai_precheck_result_json)
        ? t.ai_precheck_result_json
        : undefined;
  const decided_at = nullableStr(t.decided_at);
  const event_id = isApprovalUuid(value.event_id) ? value.event_id : null;
  const outbox_updated_count = nonNegInt(value.outbox_updated_count ?? 0);
  const replayed = value.replayed;

  if (
    !task_id ||
    !request_id ||
    !status ||
    ai_precheck_status === undefined ||
    (ai_precheck_status !== null && !AI_VERDICT_SET.has(ai_precheck_status)) ||
    ai_precheck_result_json === undefined ||
    decided_at === undefined ||
    !event_id ||
    outbox_updated_count === null ||
    typeof replayed !== "boolean"
  ) {
    return null;
  }

  return {
    task: {
      task_id,
      request_id,
      status,
      ai_precheck_status: ai_precheck_status as ApprovalAiPrecheckVerdict | null,
      ai_precheck_result_json,
      decided_at,
    },
    event_id,
    outbox_updated_count,
    replayed,
  };
}

export function projectWorkdayAiMatchSuggestionResult(
  value: unknown,
): WorkdayAiMatchRecordResult | null {
  if (!isRecord(value) || !isRecord(value.row)) return null;
  const r = value.row;
  const row_id = isApprovalUuid(r.row_id) ? r.row_id : null;
  const match_tier = str(r.match_tier);
  const resolved_worker_id =
    r.resolved_worker_id === undefined || r.resolved_worker_id === null
      ? null
      : isApprovalUuid(r.resolved_worker_id)
        ? r.resolved_worker_id
        : undefined;
  const ai_match_candidates = Array.isArray(r.ai_match_candidates)
    ? r.ai_match_candidates
    : null;
  const updated_at = str(r.updated_at);
  const applied = value.applied;
  const skipped_reason = nullableStr(value.skipped_reason);
  const outbox_updated_count = nonNegInt(value.outbox_updated_count ?? 0);
  const replayed = value.replayed;

  if (
    !row_id ||
    !match_tier ||
    resolved_worker_id === undefined ||
    !ai_match_candidates ||
    !updated_at ||
    typeof applied !== "boolean" ||
    skipped_reason === undefined ||
    outbox_updated_count === null ||
    typeof replayed !== "boolean"
  ) {
    return null;
  }

  return {
    row: {
      row_id,
      match_tier,
      resolved_worker_id,
      ai_match_candidates,
      updated_at,
    },
    applied,
    skipped_reason,
    outbox_updated_count,
    replayed,
  };
}

export function projectApprovalSlaEscalationScanResult(
  value: unknown,
): ApprovalSlaEscalationScanResult | null {
  if (!isRecord(value) || !Array.isArray(value.tasks)) return null;
  const scanned_count = nonNegInt(value.scanned_count);
  const escalated_count = nonNegInt(value.escalated_count);
  if (scanned_count === null || escalated_count === null) return null;

  const tasks: ApprovalSlaEscalatedTask[] = [];
  for (const rawTask of value.tasks) {
    if (!isRecord(rawTask) || !Array.isArray(rawTask.assignee_app_user_ids)) return null;
    const task_id = isApprovalUuid(rawTask.task_id) ? rawTask.task_id : null;
    const request_id = isApprovalUuid(rawTask.request_id) ? rawTask.request_id : null;
    const request_code = str(rawTask.request_code);
    const title = str(rawTask.title);
    const source_module = str(rawTask.source_module);
    const due_at = str(rawTask.due_at);
    if (!task_id || !request_id || !request_code || !title || !source_module || !due_at) {
      return null;
    }
    const assignee_app_user_ids: string[] = [];
    for (const id of rawTask.assignee_app_user_ids) {
      if (!isApprovalUuid(id)) return null;
      assignee_app_user_ids.push(id);
    }
    tasks.push({
      task_id,
      request_id,
      request_code,
      title,
      source_module,
      due_at,
      assignee_app_user_ids,
    });
  }

  return { scanned_count, escalated_count, tasks };
}

function numVal(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && DECIMAL_STRING_PATTERN.test(value.trim())) {
    const parsed = Number(value.trim());
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export function projectWorkdayPayrollKpiSnapshotRecord(
  value: unknown,
): WorkdayPayrollKpiSnapshotRecord | null {
  if (!isRecord(value)) return null;
  const snapshot_id = isApprovalUuid(value.snapshot_id) ? value.snapshot_id : null;
  const period_id = isApprovalUuid(value.period_id) ? value.period_id : null;
  const project_id = str(value.project_id);
  const project_name = nullableStr(value.project_name);
  const recruiter_app_user_id =
    value.recruiter_app_user_id === undefined || value.recruiter_app_user_id === null
      ? null
      : isApprovalUuid(value.recruiter_app_user_id)
        ? value.recruiter_app_user_id
        : undefined;
  const recruiter_name = nullableStr(value.recruiter_name);
  const recruiter_pool_code =
    value.recruiter_pool_code === undefined || value.recruiter_pool_code === null
      ? null
      : value.recruiter_pool_code === "SYSTEM_POOL"
        ? "SYSTEM_POOL"
        : undefined;
  const department_id =
    value.department_id === undefined || value.department_id === null
      ? null
      : isApprovalUuid(value.department_id)
        ? value.department_id
        : undefined;
  const department_name = nullableStr(value.department_name);
  const policy_id =
    value.policy_id === undefined || value.policy_id === null
      ? null
      : isApprovalUuid(value.policy_id)
        ? value.policy_id
        : undefined;
  const policy_version =
    value.policy_version === undefined || value.policy_version === null
      ? null
      : nonNegInt(value.policy_version);
  const total_payroll_rows = nonNegInt(value.total_payroll_rows);
  const eligible_worker_count = nonNegInt(value.eligible_worker_count);
  const ineligible_worker_count = nonNegInt(value.ineligible_worker_count);
  const unmatched_row_count = nonNegInt(value.unmatched_row_count);
  const total_workdays_sum = numVal(value.total_workdays_sum);
  const eligible_workdays_sum = numVal(value.eligible_workdays_sum);
  const total_hours_sum = numVal(value.total_hours_sum);
  const is_stale = value.is_stale;
  const computed_by_app_user_id =
    value.computed_by_app_user_id === undefined || value.computed_by_app_user_id === null
      ? null
      : isApprovalUuid(value.computed_by_app_user_id)
        ? value.computed_by_app_user_id
        : undefined;
  const computed_at = str(value.computed_at);

  if (
    !snapshot_id ||
    !period_id ||
    !project_id ||
    project_name === undefined ||
    recruiter_app_user_id === undefined ||
    recruiter_name === undefined ||
    recruiter_pool_code === undefined ||
    department_id === undefined ||
    department_name === undefined ||
    policy_id === undefined ||
    policy_version === undefined ||
    total_payroll_rows === null ||
    eligible_worker_count === null ||
    ineligible_worker_count === null ||
    unmatched_row_count === null ||
    total_workdays_sum === null ||
    eligible_workdays_sum === null ||
    total_hours_sum === null ||
    typeof is_stale !== "boolean" ||
    computed_by_app_user_id === undefined ||
    !computed_at
  ) {
    return null;
  }

  return {
    snapshot_id,
    period_id,
    project_id,
    project_name,
    recruiter_app_user_id,
    recruiter_name,
    recruiter_pool_code,
    department_id,
    department_name,
    policy_id,
    policy_version,
    total_payroll_rows,
    eligible_worker_count,
    ineligible_worker_count,
    unmatched_row_count,
    total_workdays_sum,
    eligible_workdays_sum,
    total_hours_sum,
    is_stale,
    computed_by_app_user_id,
    computed_at,
  };
}

export function projectWorkdayPayrollKpiListResult(
  value: unknown,
): WorkdayPayrollKpiListResult | null {
  if (!isRecord(value) || !Array.isArray(value.snapshots)) return null;
  const period_id = isApprovalUuid(value.period_id) ? value.period_id : null;
  if (!period_id) return null;
  const snapshots: WorkdayPayrollKpiSnapshotRecord[] = [];
  for (const rawSnap of value.snapshots) {
    const snap = projectWorkdayPayrollKpiSnapshotRecord(rawSnap);
    if (!snap) return null;
    snapshots.push(snap);
  }
  return { period_id, snapshots };
}

export function projectWorkdayPayrollKpiComputeResult(
  value: unknown,
): WorkdayPayrollKpiComputeResult | null {
  if (!isRecord(value) || !Array.isArray(value.snapshots)) return null;
  const period_id = isApprovalUuid(value.period_id) ? value.period_id : null;
  const snapshot_count = nonNegInt(value.snapshot_count);
  const stale_cleared = nonNegInt(value.stale_cleared);
  if (!period_id || snapshot_count === null || stale_cleared === null) return null;
  const snapshots: WorkdayPayrollKpiSnapshotRecord[] = [];
  for (const rawSnap of value.snapshots) {
    const snap = projectWorkdayPayrollKpiSnapshotRecord(rawSnap);
    if (!snap) return null;
    snapshots.push(snap);
  }
  return { period_id, snapshot_count, stale_cleared, snapshots };
}
