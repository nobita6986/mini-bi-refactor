/**
 * Pure UI model & helpers for Approval Hub Phase 1 (`/approvals`).
 *
 * Zero React / `server-only` / `node:*` imports so both Client Components
 * and `node --test` suites can import directly.
 */

import {
  DEFAULT_BI_SHORT_NAME,
  resolveBrandingIdentity,
  type OrgBrandingIdentity,
} from "../../lib/appearance/contract.ts";
import {
  APPROVAL_DEFAULT_LIMIT,
  APPROVAL_DYNAMIC_TEMPLATE_CODES,
  APPROVAL_INBOX_TABS,
  APPROVAL_SOURCE_KINDS,
  type ApprovalCountsResult,
  type ApprovalInboxItem,
  type ApprovalInboxTab,
  type ApprovalRequestRecord,
  type ApprovalTaskRecord,
  type ApprovalWorkflowVersion,
} from "../../lib/approvals/contract.ts";
import {
  type ApprovalAssigneeSource,
  type ApprovalConsensusMode,
  type ApprovalNodeType,
  type ApprovalResubmitMode,
  type ApprovalWorkflowNode,
} from "../../lib/approvals/workflow-validator.ts";
import {
  COST_CATEGORY_CODES,
  COST_CATEGORY_LABELS,
  resolveCostCategoryLabel,
  toNullableNumber,
  toSafeVndNumber,
  type CostCategoryCode,
} from "../branch-finance/branch-finance-ui-model.ts";

export {
  COST_CATEGORY_CODES as APPROVAL_COST_CATEGORY_CODES,
  COST_CATEGORY_LABELS as APPROVAL_COST_CATEGORY_LABELS,
  resolveCostCategoryLabel as resolveApprovalCostCategoryLabel,
  type CostCategoryCode as ApprovalCostCategoryCode,
};

export type ApprovalStatusBadgeTone =
  | "success"
  | "warning"
  | "danger"
  | "info"
  | "neutral"
  | "primary";

export type QuickActionIntent = "APPROVE" | "REJECT";

export const APPROVAL_SOURCE_LABELS: Readonly<Record<string, string>> = {
  SALARY_ADVANCE: "Ứng lương NLĐ",
  LEAVE_REQUEST: "Nghỉ phép",
  ATTENDANCE_EXPLANATION: "Giải trình chấm công",
  CRM_DISPUTE: "Khiếu nại nguồn tuyển",
  CHANGE_REQUEST: "Chỉnh sửa hồ sơ",
  WORK_REPORT: "Báo cáo công việc",
  PROCUREMENT_EXPENSE: "Mua sắm & Chi tiêu",
  STAFF_SALARY_ADVANCE: `Ứng lương NV ${DEFAULT_BI_SHORT_NAME}`,
  WORKDAY_RECONCILIATION: "Đối soát công & lương",
  WORKER_DISPUTE: "Khiếu nại công/lương NLĐ",
  PROJECT_SMALL_EXPENSE: "Chi vận hành dự án",
  PROJECT_LAUNCH_ONBOARDING: "Mở / Điều chỉnh dự án",
  HR_REWARD_DISCIPLINE: "Thưởng & Ngoại lệ nhân sự",
  ASSET_TRANSFER: "Luân chuyển tài sản chi nhánh",
  ASSET_DISPOSAL: "Thanh lý / Báo hỏng tài sản",
  BUSINESS_TRIP_REQUEST: "Công tác & công tác phí",
  BRANCH_RECURRING_PAYMENT: "Thanh toán định kỳ chi nhánh",
  ASSET_ALLOCATION_REQUEST: "Cấp phát CCDC & thiết bị",
  RECRUITMENT_REQUEST: "Tuyển dụng nhân sự nội bộ",
  CONTRACT_SIGNING_REQUEST: "Trình ký hợp đồng / công văn",
};

export function resolveApprovalSourceLabel(
  sourceKind: string,
  branding: Partial<OrgBrandingIdentity> | null = null,
): string {
  if (sourceKind === "STAFF_SALARY_ADVANCE") {
    return `Ứng lương NV ${resolveBrandingIdentity(branding).shortName}`;
  }
  return APPROVAL_SOURCE_LABELS[sourceKind] ?? sourceKind;
}

export const APPROVAL_SOURCE_FILTER_OPTIONS: ReadonlyArray<{
  value: string;
  label: string;
}> = [
  { value: "", label: "Tất cả loại phiếu" },
  ...APPROVAL_SOURCE_KINDS.map((kind) => ({
    value: kind,
    label: APPROVAL_SOURCE_LABELS[kind],
  })),
  { value: "PROCUREMENT_EXPENSE", label: APPROVAL_SOURCE_LABELS.PROCUREMENT_EXPENSE },
  { value: "ASSET_TRANSFER", label: APPROVAL_SOURCE_LABELS.ASSET_TRANSFER },
  { value: "ASSET_DISPOSAL", label: APPROVAL_SOURCE_LABELS.ASSET_DISPOSAL },
  { value: "STAFF_SALARY_ADVANCE", label: APPROVAL_SOURCE_LABELS.STAFF_SALARY_ADVANCE },
  { value: "WORKDAY_RECONCILIATION", label: APPROVAL_SOURCE_LABELS.WORKDAY_RECONCILIATION },
  { value: "WORKER_DISPUTE", label: APPROVAL_SOURCE_LABELS.WORKER_DISPUTE },
  { value: "BUSINESS_TRIP_REQUEST", label: APPROVAL_SOURCE_LABELS.BUSINESS_TRIP_REQUEST },
  { value: "BRANCH_RECURRING_PAYMENT", label: APPROVAL_SOURCE_LABELS.BRANCH_RECURRING_PAYMENT },
  { value: "ASSET_ALLOCATION_REQUEST", label: APPROVAL_SOURCE_LABELS.ASSET_ALLOCATION_REQUEST },
  { value: "RECRUITMENT_REQUEST", label: APPROVAL_SOURCE_LABELS.RECRUITMENT_REQUEST },
  { value: "CONTRACT_SIGNING_REQUEST", label: APPROVAL_SOURCE_LABELS.CONTRACT_SIGNING_REQUEST },
];

export const APPROVAL_TAB_ITEMS: ReadonlyArray<{
  id: ApprovalInboxTab;
  label: string;
  countKey: keyof Pick<
    ApprovalCountsResult,
    "action_required_total" | "my_submitted_open" | "monitoring_total"
  >;
}> = [
  { id: "ACTION_REQUIRED", label: "Cần tôi duyệt", countKey: "action_required_total" },
  { id: "MY_SUBMITTED", label: "Phiếu tôi gửi", countKey: "my_submitted_open" },
  { id: "MONITORING", label: "Theo dõi", countKey: "monitoring_total" },
];

export function parseApprovalHubTabParam(
  raw: string | string[] | null | undefined,
): ApprovalInboxTab {
  const first = Array.isArray(raw) ? raw[0] : raw;
  if (typeof first !== "string") return "ACTION_REQUIRED";
  const normalized = first.trim().toUpperCase();
  return (APPROVAL_INBOX_TABS as readonly string[]).includes(normalized)
    ? (normalized as ApprovalInboxTab)
    : "ACTION_REQUIRED";
}

export function buildApprovalHubPageHref(params: {
  tab: ApprovalInboxTab;
  source_kind?: string | null;
  project_id?: string | null;
  branch_id?: string | null;
  search?: string | null;
}): string {
  const qs = new URLSearchParams();
  qs.set("tab", params.tab);
  if (params.source_kind) qs.set("source_kind", params.source_kind);
  if (params.project_id && params.project_id.trim()) {
    qs.set("project_id", params.project_id.trim());
  }
  if (params.branch_id && params.branch_id.trim()) {
    qs.set("branch_id", params.branch_id.trim());
  }
  if (params.search && params.search.trim()) {
    qs.set("search", params.search.trim());
  }
  return `/approvals?${qs.toString()}`;
}

export function buildApprovalInboxApiUrl(params: {
  tab: ApprovalInboxTab;
  source_kind?: string | null;
  project_id?: string | null;
  branch_id?: string | null;
  search?: string | null;
  limit?: number;
  offset?: number;
}): string {
  const qs = new URLSearchParams();
  qs.set("tab", params.tab);
  if (params.source_kind) qs.set("source_kind", params.source_kind);
  if (params.project_id && params.project_id.trim()) {
    qs.set("project_id", params.project_id.trim());
  }
  if (params.branch_id && params.branch_id.trim()) {
    qs.set("branch_id", params.branch_id.trim());
  }
  if (params.search && params.search.trim()) {
    qs.set("search", params.search.trim());
  }
  qs.set("limit", String(params.limit ?? APPROVAL_DEFAULT_LIMIT));
  qs.set("offset", String(params.offset ?? 0));
  return `/api/approvals/inbox?${qs.toString()}`;
}

export function resolveApprovalStatusTone(statusCode: string): ApprovalStatusBadgeTone {
  const code = statusCode.trim().toUpperCase();
  if (
    code === "APPROVED" ||
    code === "COMPLETED" ||
    code === "HANDLED" ||
    code === "DISBURSED" ||
    code === "RESOLVED"
  ) {
    return "success";
  }
  if (
    code === "REJECTED" ||
    code === "DECLINED" ||
    code === "CANCELLED" ||
    code === "WITHDRAWN" ||
    code === "OVERDUE"
  ) {
    return "danger";
  }
  if (
    code === "PENDING" ||
    code === "OPEN" ||
    code === "SUBMITTED" ||
    code === "PENDING_REVIEW" ||
    code === "NEEDS_INFO" ||
    code === "CHANGES_REQUESTED" ||
    code === "WAITING_APPROVAL"
  ) {
    return "warning";
  }
  if (code === "IN_PROGRESS" || code === "INFO_PROVIDED") {
    return "info";
  }
  return "neutral";
}

export function formatApprovalAmountVnd(
  amountVnd: string | number | null | undefined,
): string | null {
  if (amountVnd === null || amountVnd === undefined || amountVnd === "") {
    return null;
  }
  const num = typeof amountVnd === "number" ? amountVnd : Number(amountVnd);
  if (!Number.isFinite(num)) return null;
  return `${Math.trunc(num).toLocaleString("vi-VN")}\u00A0₫`;
}

export type ApprovalProjectFilterOption = {
  project_id: string;
  project_name: string;
};

export function collectProjectFilterOptions(
  items: readonly ApprovalInboxItem[],
  currentProjectId?: string | null,
): ApprovalProjectFilterOption[] {
  const map = new Map<string, string>();
  for (const item of items) {
    if (!item.project_id) continue;
    if (!map.has(item.project_id)) {
      map.set(item.project_id, item.project_name?.trim() || item.project_id);
    }
  }
  const active = currentProjectId?.trim();
  if (active && !map.has(active)) {
    map.set(active, active);
  }
  return Array.from(map.entries())
    .map(([project_id, project_name]) => ({ project_id, project_name }))
    .sort((a, b) => a.project_name.localeCompare(b.project_name, "vi"));
}

const META_FIELD_LABELS: Readonly<Record<string, string>> = {
  leave_type: "Loại nghỉ phép",
  start_date: "Từ ngày",
  end_date: "Đến ngày",
  total_days: "Số ngày",
  days_count: "Số ngày",
  work_date: "Ngày chấm công",
  shift_name: "Ca làm việc",
  payment_method: "Hình thức chi",
  evidence_review_state: "Trạng thái chứng từ",
  worker_name: "Người lao động",
  worker_code: "Mã NLĐ",
  employee_code: "Mã nhân viên",
  reason: "Lý do",
  note: "Ghi chú",
  period_label: "Kỳ báo cáo",
  due_at: "Hạn xử lý",
  submitted_at: "Ngày nộp",
  request_state: "Trạng thái hồ sơ",
  qlda_response_status: "Phản hồi QLDA",
  claimant_display_name: "Người khiếu nại",
  target_field_count: "Số trường thay đổi",
  branch_code: "Mã chi nhánh",
  branch_name: "Chi nhánh / HO",
};

export type ApprovalMetaRow = {
  key: string;
  label: string;
  value: string;
};

export function extractMetaDisplayRows(
  meta: Record<string, unknown> | null | undefined,
): ApprovalMetaRow[] {
  if (!meta || typeof meta !== "object") return [];
  const rows: ApprovalMetaRow[] = [];
  for (const [key, raw] of Object.entries(meta)) {
    if (raw === null || raw === undefined || raw === "") continue;
    if (typeof raw === "object") continue;
    const label = META_FIELD_LABELS[key] ?? key;
    const value =
      typeof raw === "boolean"
        ? raw
          ? "Có"
          : "Không"
        : String(raw).trim();
    if (!value) continue;
    rows.push({ key, label, value });
  }
  return rows;
}

export type QuickActionCapabilities = {
  canApprove: boolean;
  canReject: boolean;
  rejectRequiresNote: boolean;
  rejectMinLength: number;
  approveLabel: string;
  rejectLabel: string;
  notePlaceholder: string;
};

export function resolveAvailableQuickActions(
  item: ApprovalInboxItem,
): QuickActionCapabilities {
  const actions = new Set(item.quick_actions.map((a) => a.trim().toUpperCase()));
  const needsVersion = item.source_kind !== "CRM_DISPUTE";
  const hasValidVersion =
    !needsVersion || (typeof item.version === "number" && item.version >= 1);

  if (item.source_kind === "CRM_DISPUTE") {
    const canApprove =
      hasValidVersion && (actions.has("APPROVE") || actions.has("HANDLED"));
    const canReject =
      hasValidVersion && (actions.has("REJECT") || actions.has("DECLINED"));
    return {
      canApprove,
      canReject,
      rejectRequiresNote: true,
      rejectMinLength: 3,
      approveLabel: "Đồng ý khiếu nại",
      rejectLabel: "Từ chối khiếu nại",
      notePlaceholder: "Ghi chú phản hồi (bắt buộc tối thiểu 3 ký tự khi từ chối)",
    };
  }

  const canApprove = hasValidVersion && actions.has("APPROVE");
  const canReject = hasValidVersion && actions.has("REJECT");
  const rejectRequiresNote =
    item.source_kind === "WORK_REPORT" || item.source_kind === "SALARY_ADVANCE";

  return {
    canApprove,
    canReject,
    rejectRequiresNote,
    rejectMinLength: rejectRequiresNote ? 1 : 0,
    approveLabel: "Phê duyệt",
    rejectLabel: "Từ chối",
    notePlaceholder: rejectRequiresNote
      ? "Nhập ghi chú (bắt buộc khi từ chối)"
      : "Nhập ghi chú xử lý (tùy chọn)",
  };
}

export type QuickActionRequestSpec =
  | {
      ok: true;
      endpoint: string;
      method: "POST";
      headers: Record<string, string>;
      body: Record<string, unknown>;
    }
  | { ok: false; message: string };

export function buildQuickActionRequest(
  item: ApprovalInboxItem,
  intent: QuickActionIntent,
  rawNote: string,
  idempotencyKey: string,
): QuickActionRequestSpec {
  const capabilities = resolveAvailableQuickActions(item);
  if (intent === "APPROVE" && !capabilities.canApprove) {
    return {
      ok: false,
      message: "Phiếu này cần xử lý trực tiếp trên màn hình chi tiết.",
    };
  }
  if (intent === "REJECT" && !capabilities.canReject) {
    return {
      ok: false,
      message: "Phiếu này cần xử lý trực tiếp trên màn hình chi tiết.",
    };
  }

  const note = rawNote.trim();
  if (intent === "REJECT" && capabilities.rejectRequiresNote) {
    if (note.length < capabilities.rejectMinLength) {
      return {
        ok: false,
        message:
          capabilities.rejectMinLength >= 3
            ? `Vui lòng nhập lý do từ chối tối thiểu ${capabilities.rejectMinLength} ký tự.`
            : "Vui lòng nhập lý do từ chối trước khi xác nhận.",
      };
    }
  }

  const cleanKey = idempotencyKey.trim();
  if (!cleanKey) {
    return { ok: false, message: "Thiếu khóa chống trùng lặp (idempotency key)." };
  }

  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json",
    "Idempotency-Key": cleanKey,
  };
  const id = encodeURIComponent(item.source_id);

  switch (item.source_kind) {
    case "LEAVE_REQUEST":
      return {
        ok: true,
        endpoint: `/api/leave/approvals/${id}/decision`,
        method: "POST",
        headers,
        body: {
          decision: intent === "APPROVE" ? "APPROVE" : "REJECT",
          expected_row_version: item.version,
          reason: note.length > 0 ? note : null,
          idempotency_key: cleanKey,
        },
      };

    case "ATTENDANCE_EXPLANATION":
      return {
        ok: true,
        endpoint: `/api/attendance/explanations/approvals/${id}/decision`,
        method: "POST",
        headers,
        body: {
          decision: intent === "APPROVE" ? "APPROVE" : "REJECT",
          expected_row_version: item.version,
          decision_note: note,
          idempotency_key: cleanKey,
        },
      };

    case "SALARY_ADVANCE":
      return {
        ok: true,
        endpoint: `/api/salary-advance/requests/${id}/actions`,
        method: "POST",
        headers,
        body: {
          action: intent === "APPROVE" ? "APPROVE" : "REJECT",
          expected_version: item.version,
          message_text: note.length > 0 ? note : null,
          idempotency_key: cleanKey,
        },
      };

    case "WORK_REPORT":
      return {
        ok: true,
        endpoint: `/api/work-reports/reviews/${id}/decision`,
        method: "POST",
        headers,
        body: {
          decision: intent === "APPROVE" ? "APPROVE" : "REJECT",
          expected_version: item.version,
          reason: note.length > 0 ? note : null,
          idempotency_key: cleanKey,
        },
      };

    case "CHANGE_REQUEST":
      return {
        ok: true,
        endpoint: `/api/direct-entry/change-requests/${id}/decision`,
        method: "POST",
        headers,
        body: {
          decision: intent === "APPROVE" ? "approve" : "reject",
          expected_version: item.version,
          ...(note.length > 0 ? { reason: note } : {}),
          idempotency_key: cleanKey,
        },
      };

    case "CRM_DISPUTE":
      return {
        ok: true,
        endpoint: `/api/crm/disputes/${id}/qlda-respond`,
        method: "POST",
        headers,
        body: {
          decision: intent === "APPROVE" ? "HANDLED" : "DECLINED",
          ...(note.length > 0 ? { note } : {}),
          idempotency_key: cleanKey,
        },
      };

    default:
      return {
        ok: false,
        message: "Phiếu này xử lý trực tiếp trên luồng phê duyệt động.",
      };
  }
}

// ---------------------------------------------------------------------------
// Phase 2 Dynamic Workflow Engine UI Helpers
// ---------------------------------------------------------------------------

export function isDynamicEngineInboxItem(item: ApprovalInboxItem): boolean {
  if (item.item_uid.startsWith("APPROVAL_REQUEST:")) return true;
  if ((APPROVAL_DYNAMIC_TEMPLATE_CODES as readonly string[]).includes(item.source_kind)) {
    return true;
  }
  return !(APPROVAL_SOURCE_KINDS as readonly string[]).includes(item.source_kind);
}

export const APPROVAL_REQUEST_STATUS_LABELS: Readonly<Record<string, string>> = {
  DRAFT: "Bản nháp",
  IN_PROGRESS: "Đang xử lý",
  CHANGES_REQUESTED: "Cần bổ sung",
  COMPLETED: "Hoàn thành",
  REJECTED: "Từ chối",
  WITHDRAWN: "Đã rút",
};

export const APPROVAL_NODE_TYPE_LABELS: Readonly<Record<ApprovalNodeType, string>> = {
  APPROVAL: "Phê duyệt",
  REVIEW: "Kiểm tra / Đối soát",
  ACTION_DISBURSE: "Kế toán chi tiền",
  ACTION_SUBMIT_EVIDENCE: "Nộp hóa đơn / chứng từ",
  AI_PRECHECK: "AI kiểm tra tự động",
};

export const APPROVAL_CONSENSUS_LABELS: Readonly<Record<ApprovalConsensusMode, string>> = {
  PARALLEL_ANY: "Chỉ cần 1 người duyệt",
  PARALLEL_ALL: "Tất cả cùng duyệt",
  MAJORITY: "Đa số đồng ý (> 50%)",
  SEQUENTIAL: "Duyệt lần lượt từng người",
};

export const APPROVAL_RESUBMIT_LABELS: Readonly<Record<ApprovalResubmitMode, string>> = {
  RESUME_AT_NODE: "Tiếp tục từ bước bị trả lại",
  RESTART_FROM_FIRST: "Duyệt lại từ bước đầu tiên",
};

export type UiApprovalAssigneeSource = ApprovalAssigneeSource | "BRANCH_MANAGER";

export const UI_APPROVAL_ASSIGNEE_SOURCES: readonly UiApprovalAssigneeSource[] = [
  "DEPARTMENT_HEAD",
  "DIRECT_TEAM_LEADER",
  "BRANCH_MANAGER",
  "SPECIFIC_USERS",
  "CUSTOM_GROUP",
  "MODULE_ROLE",
  "USER_GROUP",
  "PROJECT_MANAGER",
  "PROJECT_ACCOUNTANT",
  "REQUESTER",
];

export const APPROVAL_ASSIGNEE_SOURCE_LABELS: Readonly<
  Record<UiApprovalAssigneeSource, string>
> = {
  SPECIFIC_USERS: "Chọn nhân sự cụ thể",
  CUSTOM_GROUP: "Nhóm người duyệt tùy chọn",
  PROJECT_MANAGER: "Quản lý dự án (QLDA)",
  PROJECT_ACCOUNTANT: "Kế toán dự án",
  DEPARTMENT_HEAD: "Trưởng phòng ban",
  BRANCH_MANAGER: "Trưởng chi nhánh",
  DIRECT_TEAM_LEADER: "Tổ trưởng trực tiếp",
  REQUESTER: "Người gửi đề xuất",
  USER_GROUP: "Nhóm quyền",
  MODULE_ROLE: "Vai trò phê duyệt",
};

export function foldVietnameseSearch(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "d")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

export function matchesVietnameseSearch(
  query: string,
  fields: ReadonlyArray<string | null | undefined>,
): boolean {
  const foldedQuery = foldVietnameseSearch(query);
  if (!foldedQuery) return true;
  const tokens = foldedQuery.split(" ").filter(Boolean);
  if (tokens.length === 0) return true;
  const haystack = foldVietnameseSearch(fields.filter(Boolean).join(" "));
  return tokens.every((token) => haystack.includes(token));
}

export function formatWorkflowVersionStatusLabel(status: string): string {
  switch (status.trim().toUpperCase()) {
    case "PUBLISHED":
      return "Đang áp dụng";
    case "DRAFT":
      return "Bản nháp";
    case "ARCHIVED":
      return "Đã lưu trữ";
    default:
      return status;
  }
}

export function formatDryRunFallbackNotice(
  resolvedSourceKind: string | null | undefined,
): string | null {
  const kind = (resolvedSourceKind ?? "").trim().toUpperCase();
  if (!kind.startsWith("FALLBACK_")) return null;
  switch (kind) {
    case "FALLBACK_ADMIN":
      return "Đang dùng Admin dự phòng (chưa có người duyệt chính)";
    case "FALLBACK_DEPARTMENT_HEAD":
      return "Tự chuyển lên Trưởng phòng";
    case "FALLBACK_BRANCH_MANAGER":
      return "Tự chuyển lên Trưởng chi nhánh";
    case "FALLBACK_PROJECT_ACCOUNTANT":
      return "Tự chuyển sang Kế toán dự án";
    case "FALLBACK_SPECIFIC_USERS":
      return "Đang dùng người duyệt thay thế";
    case "FALLBACK_CUSTOM_GROUP":
      return "Đang dùng nhóm duyệt thay thế";
    default:
      return "Đang dùng người dự phòng";
  }
}

export function formatDryRunSkipReason(reason: string | null | undefined): string {
  switch ((reason ?? "").trim().toUpperCase()) {
    case "EARLY_CLOSE_ON_DISBURSE":
      return "Đủ chứng từ khi chi";
    case "RUN_IF_FALSE":
      return "Không thỏa điều kiện";
    case "SELF_REQUESTER_IS_APPROVER":
      return "Người đề xuất là cấp duyệt bước này";
    default:
      return "Tự bỏ qua";
  }
}

export function formatApprovalSpendBandLabel(
  band: string | null | undefined,
  ratioPctText?: string | null,
): string {
  const code = (band ?? "").trim().toUpperCase();
  const base =
    code === "RED"
      ? "Vượt hạn mức"
      : code === "AMBER"
        ? "Cận hạn mức"
        : code === "NO_PLAN"
          ? "Chưa đặt hạn mức"
          : "Trong hạn mức";
  const pct = (ratioPctText ?? "").trim();
  if (!pct || pct === "—" || pct === "-") return base;
  return `${base} · ${pct}`;
}

export function formatApprovalTaskStatusLabel(status: string | null | undefined): string {
  switch ((status ?? "").trim().toUpperCase()) {
    case "PENDING":
      return "Chờ xử lý";
    case "QUEUED":
      return "Chờ tới lượt";
    case "APPROVED":
      return "Đã duyệt";
    case "REJECTED":
      return "Đã từ chối";
    case "CHANGES_REQUESTED":
    case "REQUEST_CHANGES":
      return "Yêu cầu bổ sung";
    case "DISBURSED":
      return "Đã giải ngân";
    case "EVIDENCE_SUBMITTED":
      return "Đã nộp chứng từ";
    case "COMPLETED":
      return "Hoàn tất";
    case "SKIPPED":
      return "Bỏ qua";
    case "CANCELLED":
    case "CANCELED":
      return "Đã hủy";
    default:
      return status ?? "—";
  }
}

export function formatApprovalIterationStatusLabel(
  status: string | null | undefined,
): string {
  switch ((status ?? "").trim().toUpperCase()) {
    case "INITIAL_SUBMIT":
      return "Trình duyệt lần đầu";
    case "RESUBMIT":
    case "RESUBMITTED":
      return "Trình lại sau bổ sung";
    case "ACTIVE":
    case "IN_PROGRESS":
      return "Đang xử lý";
    case "COMPLETED":
      return "Hoàn tất";
    case "SUPERSEDED":
      return "Đã thay thế";
    case "RETURNED":
    case "CHANGES_REQUESTED":
      return "Yêu cầu bổ sung";
    case "REJECTED":
      return "Đã từ chối";
    case "WITHDRAWN":
      return "Đã rút";
    default:
      return status ?? "—";
  }
}

export function formatApprovalEventTypeLabel(
  eventType: string | null | undefined,
): string {
  switch ((eventType ?? "").trim().toUpperCase()) {
    case "CREATED":
    case "REQUEST_CREATED":
      return "Tạo phiếu";
    case "UPDATED":
    case "REQUEST_UPDATED":
      return "Cập nhật phiếu";
    case "SUBMITTED":
    case "INITIAL_SUBMIT":
      return "Đã gửi duyệt";
    case "RESUBMITTED":
    case "RESUBMIT":
      return "Gửi duyệt lại";
    case "TASK_CREATED":
      return "Giao bước duyệt";
    case "TASK_SKIPPED":
      return "Bỏ qua bước";
    case "APPROVED":
    case "TASK_APPROVED":
      return "Đã phê duyệt";
    case "REJECTED":
    case "TASK_REJECTED":
      return "Đã từ chối";
    case "REQUEST_CHANGES":
    case "CHANGES_REQUESTED":
      return "Yêu cầu bổ sung";
    case "DISBURSED":
      return "Đã giải ngân";
    case "EVIDENCE_SUBMITTED":
      return "Đã nộp chứng từ";
    case "COMMENT":
    case "COMMENT_ADDED":
      return "Bình luận";
    case "WITHDRAWN":
      return "Đã rút phiếu";
    case "COMPLETED":
      return "Hoàn tất phê duyệt";
    case "AI_PRECHECK_COMPLETED":
      return "AI kiểm tra hoàn tất";
    case "ASSET_INTAKED":
    case "ASSET_APPLIED":
      return "Đã cập nhật tài sản";
    case "SLA_OVERDUE":
    case "SLA_ESCALATED":
      return "Cảnh báo quá hạn";
    default:
      return eventType ?? "—";
  }
}

export function formatApprovalActorKindLabel(
  actorKind: string | null | undefined,
): string {
  switch ((actorKind ?? "").trim().toUpperCase()) {
    case "SYSTEM":
      return "Hệ thống";
    case "AI_AGENT":
      return "Trợ lý AI";
    case "USER":
      return "Người dùng";
    default:
      return actorKind ?? "Hệ thống";
  }
}

export function formatApprovalAttachmentKindLabel(
  kind: string | null | undefined,
): string {
  switch ((kind ?? "").trim().toUpperCase()) {
    case "SUPPORTING_DOCUMENT":
      return "Tài liệu đính kèm";
    case "DISBURSEMENT_RECEIPT":
      return "Chứng từ giải ngân / UNC";
    case "SETTLEMENT_INVOICE":
      return "Hóa đơn quyết toán";
    case "QUOTE":
      return "Báo giá";
    case "PHOTO":
    case "IMAGE":
      return "Ảnh đính kèm";
    case "OTHER":
      return "Chứng từ khác";
    default:
      return kind ?? "Tệp đính kèm";
  }
}

export const PROCUREMENT_ITEM_KINDS = [
  "PHYSICAL_ASSET",
  "INTANGIBLE_ASSET",
  "CONSUMABLE_OR_SERVICE",
] as const;
export type ProcurementItemKind = (typeof PROCUREMENT_ITEM_KINDS)[number];

export const PROCUREMENT_ITEM_KIND_LABELS: Readonly<
  Record<ProcurementItemKind, string>
> = {
  CONSUMABLE_OR_SERVICE: "Tiêu hao / Dịch vụ (không nhập kho)",
  PHYSICAL_ASSET: "Tài sản / Công cụ dụng cụ (nhập kho & thu hồi)",
  INTANGIBLE_ASSET: "Phần mềm / Bản quyền / Tài sản số (theo dõi hạn)",
};

export const PROCUREMENT_SCOPE_KINDS = [
  "BRANCH_HO",
  "PROJECT",
  "PERSONAL",
] as const;
export type ProcurementScopeKind = (typeof PROCUREMENT_SCOPE_KINDS)[number];

export const PROCUREMENT_SCOPE_META: Readonly<
  Record<ProcurementScopeKind, { label: string; hint: string }>
> = {
  BRANCH_HO: {
    label: "Chi nhánh / HO",
    hint: "Mua dùng chung cho văn phòng chi nhánh hoặc trụ sở chính (HO).",
  },
  PROJECT: {
    label: "Dự án",
    hint: "Mua phục vụ trực tiếp một dự án (VD: áo phòng sạch dự phòng cho NLĐ tại Compal).",
  },
  PERSONAL: {
    label: "Cá nhân nhân viên",
    hint: "Mua để cấp cho một nhân sự cụ thể (tự điền người nhận nếu có tài sản nhập kho).",
  },
};

export type ApprovalProjectOption = {
  project_id: string;
  display_name: string;
  branch_id: string | null;
  lifecycle_status?: string | null;
};

export function defaultItemKindForCostCategory(
  code: CostCategoryCode | string | null | undefined,
): ProcurementItemKind {
  switch ((code ?? "").trim().toUpperCase()) {
    case "IT_HARDWARE":
    case "OFFICE_EQUIPMENT":
    case "FURNITURE":
    case "TELECOM_SIM":
    case "KITCHEN_APPLIANCE":
    case "COOLING_ELECTRICAL":
      return "PHYSICAL_ASSET";
    case "SOFTWARE_LICENSE":
    case "DOMAIN_HOSTING":
    case "DIGITAL_CERT":
      return "INTANGIBLE_ASSET";
    default:
      return "CONSUMABLE_OR_SERVICE";
  }
}

export type ProcurementStandardItemPreset = {
  id: string;
  label: string;
  defaultTitle: string;
  cost_category_code: CostCategoryCode;
  item_kind: ProcurementItemKind;
  keywords?: string;
};

export const PROCUREMENT_STANDARD_ITEM_PRESETS: readonly ProcurementStandardItemPreset[] = [
  {
    id: "pc_desktop",
    label: "Máy tính để bàn (PC)",
    defaultTitle: "Máy tính để bàn (PC)",
    cost_category_code: "IT_HARDWARE",
    item_kind: "PHYSICAL_ASSET",
    keywords: "pc may tinh cay desktop bo may tinh",
  },
  {
    id: "laptop",
    label: "Laptop",
    defaultTitle: "Laptop",
    cost_category_code: "IT_HARDWARE",
    item_kind: "PHYSICAL_ASSET",
    keywords: "laptop may tinh xach tay macbook thinkpad",
  },
  {
    id: "monitor",
    label: "Màn hình máy tính",
    defaultTitle: "Màn hình máy tính",
    cost_category_code: "IT_HARDWARE",
    item_kind: "PHYSICAL_ASSET",
    keywords: "man hinh monitor lcd",
  },
  {
    id: "it_accessory",
    label: "Chuột / Bàn phím / Phụ kiện IT",
    defaultTitle: "Chuột / Bàn phím",
    cost_category_code: "IT_HARDWARE",
    item_kind: "CONSUMABLE_OR_SERVICE",
    keywords: "chuot ban phim tai nghe day cap hub",
  },
  {
    id: "work_phone",
    label: "Điện thoại công vụ",
    defaultTitle: "Điện thoại công vụ",
    cost_category_code: "TELECOM_SIM",
    item_kind: "PHYSICAL_ASSET",
    keywords: "dien thoai smartphone phone cong vu",
  },
  {
    id: "work_sim",
    label: "SIM công vụ",
    defaultTitle: "SIM công vụ",
    cost_category_code: "TELECOM_SIM",
    item_kind: "PHYSICAL_ASSET",
    keywords: "sim so dien thoai mang viettel vinaphone mobifone",
  },
  {
    id: "printer",
    label: "Máy in văn phòng",
    defaultTitle: "Máy in văn phòng",
    cost_category_code: "OFFICE_EQUIPMENT",
    item_kind: "PHYSICAL_ASSET",
    keywords: "may in canon hp brother photocopy",
  },
  {
    id: "tv_display",
    label: "TV / Màn hình phòng họp",
    defaultTitle: "TV văn phòng",
    cost_category_code: "OFFICE_EQUIPMENT",
    item_kind: "PHYSICAL_ASSET",
    keywords: "tivi tv man hinh trinh chieu",
  },
  {
    id: "attendance_machine",
    label: "Máy chấm công",
    defaultTitle: "Máy chấm công",
    cost_category_code: "OFFICE_EQUIPMENT",
    item_kind: "PHYSICAL_ASSET",
    keywords: "may cham cong van tay khuon mat",
  },
  {
    id: "desk_chair",
    label: "Bàn / Ghế làm việc",
    defaultTitle: "Bàn / Ghế làm việc",
    cost_category_code: "FURNITURE",
    item_kind: "PHYSICAL_ASSET",
    keywords: "ban ghe tu ho so noi that",
  },
  {
    id: "cooling_appliance",
    label: "Điều hòa / Quạt / Điện gia dụng",
    defaultTitle: "Quạt / Điều hòa",
    cost_category_code: "COOLING_ELECTRICAL",
    item_kind: "PHYSICAL_ASSET",
    keywords: "dieu hoa quat nong lanh tu lanh",
  },
  {
    id: "cleanroom_coat",
    label: "Áo phòng sạch (NLĐ dự án)",
    defaultTitle: "Áo phòng sạch dự phòng NLĐ",
    cost_category_code: "PROJECT_WORKER_SUPPORT",
    item_kind: "CONSUMABLE_OR_SERVICE",
    keywords: "ao phong sach bao ho nld du an compal",
  },
  {
    id: "uniform_ppe",
    label: "Đồng phục / Bảo hộ lao động",
    defaultTitle: "Đồng phục / Bảo hộ lao động",
    cost_category_code: "UNIFORM_PPE",
    item_kind: "CONSUMABLE_OR_SERVICE",
    keywords: "dong phuc ao phong giay bao ho mu",
  },
  {
    id: "birthday_welfare",
    label: "Bánh kẹo sinh nhật / Liên hoan",
    defaultTitle: "Bánh kẹo sinh nhật / Liên hoan",
    cost_category_code: "WELFARE_EVENT",
    item_kind: "CONSUMABLE_OR_SERVICE",
    keywords: "banh keo sinh nhat hoa qua lien hoan tiep khach phuc loi",
  },
  {
    id: "office_water_pantry",
    label: "Nước uống / Trà cà phê văn phòng",
    defaultTitle: "Nước uống văn phòng",
    cost_category_code: "UTILITIES",
    item_kind: "CONSUMABLE_OR_SERVICE",
    keywords: "nuoc uong lavie binh nuoc tra ca phe",
  },
  {
    id: "stationery",
    label: "Văn phòng phẩm (giấy in, bút, kẹp…)",
    defaultTitle: "Văn phòng phẩm",
    cost_category_code: "STATIONERY",
    item_kind: "CONSUMABLE_OR_SERVICE",
    keywords: "giay a4 but muc in so bia kep van phong pham",
  },
  {
    id: "recruitment_banner",
    label: "Băng rôn / Tờ rơi / Vật tư tuyển dụng",
    defaultTitle: "Băng rôn / Tờ rơi tuyển dụng",
    cost_category_code: "PROJECT_WORKER_SUPPORT",
    item_kind: "CONSUMABLE_OR_SERVICE",
    keywords: "bang ron to roi standee tuyen dung du an",
  },
  {
    id: "software_saas",
    label: "Bản quyền phần mềm / Thuê bao SaaS",
    defaultTitle: "Bản quyền phần mềm",
    cost_category_code: "SOFTWARE_LICENSE",
    item_kind: "INTANGIBLE_ASSET",
    keywords: "phan mem ban quyen saas canva google workspace microsoft 365",
  },
  {
    id: "domain_hosting",
    label: "Tên miền / Máy chủ / Cloud",
    defaultTitle: "Gia hạn tên miền / Máy chủ",
    cost_category_code: "DOMAIN_HOSTING",
    item_kind: "INTANGIBLE_ASSET",
    keywords: "domain ten mien vps server hosting cloud",
  },
];

export function resolveProcurementScopeSummary(
  request: {
    project_id?: string | null;
    project_name?: string | null;
    branch_name?: string | null;
    form_data?: Record<string, unknown> | null;
  },
  fallbackBranchName?: string | null,
): {
  scope: ProcurementScopeKind;
  scopeLabel: string;
  targetLabel: string | null;
  beneficiaryPersonId: string | null;
  beneficiaryName: string | null;
} {
  const fd =
    request.form_data && typeof request.form_data === "object"
      ? request.form_data
      : {};
  const rawScope =
    typeof fd.procurement_scope === "string"
      ? fd.procurement_scope.trim().toUpperCase()
      : "";
  const beneficiaryPersonId =
    typeof fd.beneficiary_person_id === "string" && fd.beneficiary_person_id.trim()
      ? fd.beneficiary_person_id.trim()
      : null;
  const beneficiaryName =
    typeof fd.beneficiary_name === "string" && fd.beneficiary_name.trim()
      ? fd.beneficiary_name.trim()
      : null;
  const projectLabel =
    (typeof request.project_name === "string" && request.project_name.trim()) ||
    (typeof fd.project_name === "string" && fd.project_name.trim()) ||
    (typeof request.project_id === "string" && request.project_id.trim()) ||
    null;
  const branchLabel =
    (typeof request.branch_name === "string" && request.branch_name.trim()) ||
    (typeof fallbackBranchName === "string" && fallbackBranchName.trim()) ||
    null;

  let scope: ProcurementScopeKind;
  if (rawScope === "PROJECT" || rawScope === "PERSONAL" || rawScope === "BRANCH_HO") {
    scope = rawScope;
  } else if (request.project_id && request.project_id.trim()) {
    scope = "PROJECT";
  } else if (beneficiaryPersonId) {
    scope = "PERSONAL";
  } else {
    scope = "BRANCH_HO";
  }

  if (scope === "PROJECT") {
    return {
      scope,
      scopeLabel: "Dự án",
      targetLabel: projectLabel,
      beneficiaryPersonId,
      beneficiaryName,
    };
  }
  if (scope === "PERSONAL") {
    return {
      scope,
      scopeLabel: "Cá nhân nhân viên",
      targetLabel: beneficiaryName,
      beneficiaryPersonId,
      beneficiaryName,
    };
  }
  return {
    scope,
    scopeLabel: "Chi nhánh / HO",
    targetLabel: branchLabel,
    beneficiaryPersonId,
    beneficiaryName,
  };
}

export const ASSET_DISPOSAL_KINDS = [
  "LIQUIDATE",
  "SCRAP_DAMAGED",
  "LOST_WRITE_OFF",
] as const;
export type AssetDisposalKind = (typeof ASSET_DISPOSAL_KINDS)[number];

export const ASSET_DISPOSAL_KIND_LABELS: Readonly<
  Record<AssetDisposalKind, string>
> = {
  LIQUIDATE: "Thanh lý / Nhượng bán tài sản",
  SCRAP_DAMAGED: "Hủy bỏ do hư hỏng không thể khắc phục",
  LOST_WRITE_OFF: "Báo mất / Ghi giảm tài sản",
};

export type ProcurementLineItem = {
  title: string;
  name?: string;
  qty: number;
  quantity?: number;
  unit_price_vnd: number;
  item_kind?: ProcurementItemKind;
  cost_category_code?: CostCategoryCode;
  warehouse_id?: string | null;
  intended_recipient_person_id?: string | null;
  intended_recipient_name?: string | null;
};

export function computeProcurementItemsTotal(
  items: readonly ProcurementLineItem[],
): number {
  let total = 0;
  for (const item of items) {
    const rawQty = item.quantity ?? item.qty;
    const qty = Number.isFinite(rawQty) && rawQty > 0 ? rawQty : 0;
    const price =
      Number.isFinite(item.unit_price_vnd) && item.unit_price_vnd > 0
        ? item.unit_price_vnd
        : 0;
    total += Math.round(qty * price);
  }
  return total;
}

export function computeSettlementDelta(
  disbursedAmountVnd: string | number | null | undefined,
  settledAmountVnd: string | number | null | undefined,
): { deltaVnd: number; kind: "REFUND" | "SUPPLEMENT" | "BALANCED" } {
  const disbursed = Number(disbursedAmountVnd ?? 0);
  const settled = Number(settledAmountVnd ?? 0);
  if (!Number.isFinite(disbursed) || !Number.isFinite(settled)) {
    return { deltaVnd: 0, kind: "BALANCED" };
  }
  const deltaVnd = Math.round(settled - disbursed);
  if (deltaVnd > 0) return { deltaVnd, kind: "SUPPLEMENT" };
  if (deltaVnd < 0) return { deltaVnd, kind: "REFUND" };
  return { deltaVnd: 0, kind: "BALANCED" };
}

export type DynamicStepperNode = {
  node_key: string;
  node_position: number;
  title: string;
  node_type: string;
  requires_bod_role: boolean;
  consensus_mode: string;
  isCurrent: boolean;
  tasks: ApprovalTaskRecord[];
};

export function extractDynamicBlueprintSteps(
  request: ApprovalRequestRecord,
  tasks: readonly ApprovalTaskRecord[],
): DynamicStepperNode[] {
  const currentIterTasks = tasks.filter(
    (t) => t.iteration_no === request.current_iteration,
  );
  const tasksByKey = new Map<string, ApprovalTaskRecord[]>();
  for (const t of currentIterTasks) {
    const list = tasksByKey.get(t.node_key) ?? [];
    list.push(t);
    tasksByKey.set(t.node_key, list);
  }

  const blueprint = Array.isArray(request.blueprint_snapshot)
    ? request.blueprint_snapshot
    : [];

  if (blueprint.length > 0) {
    return blueprint.map((raw, index) => {
      const rec =
        raw && typeof raw === "object" && !Array.isArray(raw)
          ? (raw as Record<string, unknown>)
          : {};
      const nodeKey =
        typeof rec.node_key === "string" && rec.node_key.trim()
          ? rec.node_key.trim()
          : `node_${index + 1}`;
      const title =
        typeof rec.title === "string" && rec.title.trim()
          ? rec.title.trim()
          : nodeKey;
      const nodeType =
        typeof rec.node_type === "string" && rec.node_type.trim()
          ? rec.node_type.trim()
          : "APPROVAL";
      const consensusMode =
        typeof rec.consensus_mode === "string" && rec.consensus_mode.trim()
          ? rec.consensus_mode.trim()
          : "PARALLEL_ANY";
      return {
        node_key: nodeKey,
        node_position: index + 1,
        title,
        node_type: nodeType,
        requires_bod_role: Boolean(rec.requires_bod_role),
        consensus_mode: consensusMode,
        isCurrent: request.current_node_key === nodeKey,
        tasks: tasksByKey.get(nodeKey) ?? [],
      };
    });
  }

  // Fallback when blueprint_snapshot is empty: group tasks by node_position
  const orderedKeys: string[] = [];
  for (const t of [...currentIterTasks].sort((a, b) => a.node_position - b.node_position)) {
    if (!orderedKeys.includes(t.node_key)) orderedKeys.push(t.node_key);
  }
  return orderedKeys.map((key, idx) => {
    const nodeTasks = tasksByKey.get(key) ?? [];
    const first = nodeTasks[0];
    return {
      node_key: key,
      node_position: first?.node_position ?? idx + 1,
      title: first?.node_title ?? key,
      node_type: first?.node_type ?? "APPROVAL",
      requires_bod_role: false,
      consensus_mode: first?.consensus_mode ?? "PARALLEL_ANY",
      isCurrent: request.current_node_key === key,
      tasks: nodeTasks,
    };
  });
}

export const RUN_IF_FIELD_OPTIONS: ReadonlyArray<{
  field: string;
  label: string;
  valueType: "number" | "string";
}> = [
  { field: "amount_vnd", label: "Số tiền đề xuất (VNĐ)", valueType: "number" },
  { field: "compensation_amount_vnd", label: "Số tiền chi bù (VNĐ)", valueType: "number" },
  { field: "settled_amount_vnd", label: "Số tiền quyết toán (VNĐ)", valueType: "number" },
  { field: "settlement_mode", label: "Chế độ hoàn ứng", valueType: "string" },
  { field: "early_close_on_disburse", label: "Đủ chứng từ gốc (true/false)", valueType: "string" },
  { field: "branch_kind", label: "Loại đơn vị (HO / BRANCH)", valueType: "string" },
  { field: "has_physical_asset", label: "Có tài sản vật lý (true/false)", valueType: "string" },
  { field: "has_intangible_asset", label: "Có tài sản số (true/false)", valueType: "string" },
];

export const RUN_IF_OP_OPTIONS: ReadonlyArray<{
  op: "==" | "!=" | ">" | ">=" | "<" | "<=";
  label: string;
}> = [
  { op: ">", label: "Lớn hơn (>)" },
  { op: ">=", label: "Lớn hơn hoặc bằng (>=)" },
  { op: "==", label: "Bằng (==)" },
  { op: "!=", label: "Khác (!=)" },
  { op: "<", label: "Nhỏ hơn (<)" },
  { op: "<=", label: "Nhỏ hơn hoặc bằng (<=)" },
];

export function buildRunIfExpression(
  field: string,
  op: "==" | "!=" | ">" | ">=" | "<" | "<=",
  rawValue: string,
): Record<string, unknown> | null {
  const cleanField = field.trim();
  const cleanVal = rawValue.trim();
  if (!cleanField || !cleanVal) return null;
  let parsedValue: string | number | boolean = cleanVal;
  if (cleanVal === "true") parsedValue = true;
  else if (cleanVal === "false") parsedValue = false;
  else if (/^-?\d+(\.\d+)?$/.test(cleanVal)) parsedValue = Number(cleanVal);
  return { [op]: [{ var: cleanField }, parsedValue] };
}

export function parseSimpleRunIfExpression(
  rule: Record<string, unknown> | null | undefined,
): { field: string; op: "==" | "!=" | ">" | ">=" | "<" | "<="; value: string } | null {
  if (!rule || typeof rule !== "object" || Array.isArray(rule)) return null;
  const keys = Object.keys(rule);
  if (keys.length !== 1) return null;
  const op = keys[0];
  if (op !== "==" && op !== "!=" && op !== ">" && op !== ">=" && op !== "<" && op !== "<=") {
    return null;
  }
  const operand = rule[op];
  if (!Array.isArray(operand) || operand.length !== 2) return null;
  const left = operand[0];
  if (!left || typeof left !== "object" || Array.isArray(left)) return null;
  const field = (left as Record<string, unknown>).var;
  if (typeof field !== "string" || !field) return null;
  const right = operand[1];
  if (right === null || right === undefined || typeof right === "object") return null;
  return { field, op, value: String(right) };
}

export function createEmptyWorkflowNode(index: number): ApprovalWorkflowNode {
  return {
    node_key: `step_${index}_${Math.random().toString(36).slice(2, 6)}`,
    title: `Bước phê duyệt #${index}`,
    node_type: "APPROVAL",
    requires_bod_role: false,
    forbid_self_approval: true,
    consensus_mode: "PARALLEL_ANY",
    resubmit_mode: "RESUME_AT_NODE",
    sla_hours: 24,
    assignee_policy: { source: "MODULE_ROLE", module_code: "approvals", role_code: "APPROVAL_FINANCE_REVIEWER" },
    fallback_assignee_policy: { source: "MODULE_ROLE", module_code: "approvals", role_code: "APPROVAL_CONFIG_ADMIN" },
    run_if_json: null,
  };
}

// ---------------------------------------------------------------------------
// Phase 4A Workday Reconciliation & Worker Dispute UI Helpers
// ---------------------------------------------------------------------------

export type WorkdayReconDecisionCode =
  | "PENDING"
  | "REJECT"
  | "FORWARD_PARTNER"
  | "COMPENSATE"
  | "NEED_INFO";

export const WORKDAY_RECON_DECISION_META: Readonly<
  Record<
    WorkdayReconDecisionCode,
    { label: string; tone: ApprovalStatusBadgeTone }
  >
> = {
  PENDING: { label: "Chờ Kế toán rà soát", tone: "warning" },
  REJECT: { label: "Từ chối / Bảo lưu bảng công", tone: "danger" },
  FORWARD_PARTNER: { label: "Chuyển đối tác xác minh", tone: "info" },
  COMPENSATE: { label: "Duyệt chi bù công", tone: "success" },
  NEED_INFO: { label: "Yêu cầu bổ sung chứng từ", tone: "warning" },
};

export const WORKDAY_RECON_REASON_OPTIONS: ReadonlyArray<{
  code: string;
  label: string;
}> = [
  { code: "WORKDAY_MISMATCH", label: "Sai lệch số công thực tế với bảng công đối tác" },
  { code: "MISSING_WORKDAYS", label: "Thiếu ngày công / thiếu tên trên bảng công đối tác" },
  { code: "OVERTIME_MISMATCH", label: "Sai lệch công CN / ngày lễ / giờ tăng ca" },
  { code: "TEMPORARY_LOAN_MISSING", label: "Công nhân tăng cường chưa được tách đúng dự án" },
  { code: "OTHER", label: "Chênh lệch đối soát khác" },
];

export type WorkdayWorkerSearchOption = {
  worker_id: string;
  worker_code: string;
  full_name: string;
  entry_id: string;
  assignment_kind: string;
  join_date: string | null;
  leave_date: string | null;
};

export type WorkdayReconBatchRowDraft = {
  project_id: string;
  worker_id: string;
  worker_label: string;
  entry_id: string | null;
  reason_code: string;
  reason_text: string;
  note: string;
};

export function buildWorkdayReconBatchPayload(input: {
  periodId: string;
  rows: readonly WorkdayReconBatchRowDraft[];
  idempotencyKey: string;
}):
  | {
      ok: true;
      body: {
        period_id: string;
        rows: Array<{
          project_id: string;
          worker_id: string;
          entry_id: string | null;
          reason_code: string;
          reason_text: string;
          note: string | null;
        }>;
        idempotency_key: string;
      };
    }
  | { ok: false; message: string } {
  const periodId = input.periodId.trim();
  if (!periodId) {
    return { ok: false, message: "Vui lòng chọn kỳ đối soát công." };
  }
  if (!Array.isArray(input.rows) || input.rows.length === 0) {
    return { ok: false, message: "Vui lòng thêm ít nhất 1 công nhân cần đối soát." };
  }
  const normalizedRows: Array<{
    project_id: string;
    worker_id: string;
    entry_id: string | null;
    reason_code: string;
    reason_text: string;
    note: string | null;
  }> = [];
  for (let i = 0; i < input.rows.length; i += 1) {
    const row = input.rows[i];
    if (!row.project_id.trim()) {
      return { ok: false, message: `Dòng #${i + 1}: Vui lòng chọn dự án.` };
    }
    if (!row.worker_id.trim()) {
      return { ok: false, message: `Dòng #${i + 1}: Vui lòng chọn công nhân.` };
    }
    const reasonText = row.reason_text.trim();
    if (reasonText.length < 3) {
      return {
        ok: false,
        message: `Dòng #${i + 1}: Vui lòng nhập lý do đối soát tối thiểu 3 ký tự.`,
      };
    }
    normalizedRows.push({
      project_id: row.project_id.trim(),
      worker_id: row.worker_id.trim(),
      entry_id: row.entry_id ? row.entry_id.trim() : null,
      reason_code: row.reason_code.trim() || "WORKDAY_MISMATCH",
      reason_text: reasonText,
      note: row.note.trim() ? row.note.trim() : null,
    });
  }
  return {
    ok: true,
    body: {
      period_id: periodId,
      rows: normalizedRows,
      idempotency_key: input.idempotencyKey.trim(),
    },
  };
}

export type WorkdayReconPartnerRow = {
  row_id?: string;
  sheet_name?: string | null;
  row_index?: number | null;
  company_raw?: string | null;
  join_date?: string | null;
  leave_date?: string | null;
  prev_month_workdays?: number | string | null;
  hc_workdays?: number | string | null;
  cn_workdays?: number | string | null;
  holiday_workdays?: number | string | null;
  total_workdays?: number | string | null;
  total_hours?: number | string | null;
  match_tier?: string | null;
};

export type WorkdayReconBiEpisodeView = {
  entry_id?: string | null;
  project_id?: string | null;
  assignment_kind?: string | null;
  join_date?: string | null;
  leave_date?: string | null;
  status?: string | null;
};

export type WorkdayReconBiContext = {
  worker_id?: string;
  worker_code?: string | null;
  full_name?: string | null;
  episodes?: readonly WorkdayReconBiEpisodeView[] | null;
  attendance_dates?: readonly string[] | null;
  entry_id?: string | null;
  assignment_kind?: string | null;
  bi_join_date?: string | null;
  bi_leave_date?: string | null;
  bi_attendance_days?: number | null;
  bi_workdays?: number | null;
};

export type WorkdayReconItemView = {
  item_id: string;
  request_id: string;
  period_id: string;
  project_id: string;
  worker_id: string;
  worker_code?: string | null;
  worker_name?: string | null;
  entry_id?: string | null;
  payroll_row_id?: string | null;
  policy_id?: string | null;
  policy_version?: number | null;
  reason_code: string;
  reason_text: string;
  note?: string | null;
  engine_result_json?: Record<string, unknown> | null;
  policy_snapshot_json?: Record<string, unknown> | null;
  computed_evaluation?: Record<string, unknown> | null;
  decision_code: WorkdayReconDecisionCode;
  compensation_amount_vnd: string | number;
  decision_note?: string | null;
  decided_at?: string | null;
  is_stale?: boolean;
};

export type WorkdayReconBatchStatusView = {
  batch_id?: string | null;
  revision?: number | null;
  status: string;
  is_stale?: boolean;
  published_at?: string | null;
};

export type WorkdayReconDetailPayload = {
  period?: {
    period_id?: string;
    period_code?: string;
    label?: string;
    default_start_date?: string;
    default_end_date?: string;
    status?: string;
  } | null;
  batch_status?: string | WorkdayReconBatchStatusView | null;
  items: WorkdayReconItemView[];
  partner_rows_by_worker: Record<string, WorkdayReconPartnerRow[]>;
  policy_by_item?: Record<string, Record<string, unknown>>;
  bi_context_by_worker?: Record<string, WorkdayReconBiContext>;
  can_review_items: boolean;
  can_export_partner: boolean;
};

export function formatReconBatchStatusLabel(
  batchStatus: WorkdayReconDetailPayload["batch_status"],
): string | null {
  if (!batchStatus) return null;
  if (typeof batchStatus === "string") {
    const trimmed = batchStatus.trim();
    return trimmed || null;
  }
  if (typeof batchStatus !== "object") return null;
  const status = typeof batchStatus.status === "string" ? batchStatus.status.trim() : "";
  if (!status) return null;
  const parts = [status];
  if (typeof batchStatus.revision === "number" && Number.isFinite(batchStatus.revision)) {
    parts.push(`v${batchStatus.revision}`);
  }
  if (batchStatus.is_stale) {
    parts.push("Đã thay thế (stale)");
  }
  return parts.join(" · ");
}

export function resolveReconItemBiSummary(
  item: Pick<
    WorkdayReconItemView,
    "entry_id" | "project_id" | "engine_result_json" | "computed_evaluation"
  >,
  bi: WorkdayReconBiContext | null | undefined,
): {
  assignmentKind: string | null;
  joinDate: string | null;
  leaveDate: string | null;
  attendanceDays: number | null;
} {
  const episodes = Array.isArray(bi?.episodes) ? bi.episodes : [];
  const matchedEpisode =
    (item.entry_id ? episodes.find((ep) => ep.entry_id === item.entry_id) : undefined) ??
    episodes.find((ep) => ep.project_id === item.project_id) ??
    episodes[0] ??
    null;

  const engine =
    (item.computed_evaluation && typeof item.computed_evaluation === "object"
      ? item.computed_evaluation
      : null) ??
    (item.engine_result_json && typeof item.engine_result_json === "object"
      ? item.engine_result_json
      : null);
  const engineBiSummary =
    engine?.bi_summary && typeof engine.bi_summary === "object"
      ? (engine.bi_summary as Record<string, unknown>)
      : null;

  const toFiniteNum = (v: unknown): number | null =>
    typeof v === "number" && Number.isFinite(v) ? v : null;

  const assignmentKind = bi?.assignment_kind ?? matchedEpisode?.assignment_kind ?? null;
  const joinDate = bi?.bi_join_date ?? matchedEpisode?.join_date ?? null;
  const leaveDate =
    bi?.bi_leave_date !== undefined ? bi.bi_leave_date : (matchedEpisode?.leave_date ?? null);
  const attendanceDays =
    toFiniteNum(bi?.bi_attendance_days) ??
    toFiniteNum(bi?.bi_workdays) ??
    toFiniteNum(engineBiSummary?.bi_effective_workdays) ??
    toFiniteNum(engineBiSummary?.attendance_dates_count) ??
    toFiniteNum(engine?.bi_workdays) ??
    (Array.isArray(bi?.attendance_dates) ? bi.attendance_dates.length : null);

  return {
    assignmentKind,
    joinDate,
    leaveDate,
    attendanceDays,
  };
}

export function unwrapSavedWorkflowVersion(
  data:
    | ApprovalWorkflowVersion
    | { version?: ApprovalWorkflowVersion | null }
    | null
    | undefined,
): ApprovalWorkflowVersion | null {
  if (!data || typeof data !== "object") return null;
  if ("version" in data && data.version && typeof data.version === "object") {
    return data.version;
  }
  if ("version_id" in data && typeof data.version_id === "string") {
    return data as ApprovalWorkflowVersion;
  }
  return null;
}

export function isWorkdayReconTemplate(
  templateCode: string | null | undefined,
): boolean {
  return (
    templateCode === "WORKDAY_RECONCILIATION" || templateCode === "WORKER_DISPUTE"
  );
}

export function summarizePartnerRowsForWorker(
  rows: readonly WorkdayReconPartnerRow[] | null | undefined,
): {
  rowCount: number;
  totalPrevMonthWorkdays: number;
  totalHcWorkdays: number;
  totalCnWorkdays: number;
  totalHolidayWorkdays: number;
  totalWorkdays: number;
  totalHours: number;
  rows: readonly WorkdayReconPartnerRow[];
} {
  const safeRows = Array.isArray(rows) ? rows : [];
  let totalPrevMonthWorkdays = 0;
  let totalHcWorkdays = 0;
  let totalCnWorkdays = 0;
  let totalHolidayWorkdays = 0;
  let totalWorkdays = 0;
  let totalHours = 0;
  const toNum = (v: unknown) => {
    const n = Number(v ?? 0);
    return Number.isFinite(n) ? n : 0;
  };
  for (const r of safeRows) {
    totalPrevMonthWorkdays += toNum(r.prev_month_workdays);
    totalHcWorkdays += toNum(r.hc_workdays);
    totalCnWorkdays += toNum(r.cn_workdays);
    totalHolidayWorkdays += toNum(r.holiday_workdays);
    totalWorkdays += toNum(r.total_workdays);
    totalHours += toNum(r.total_hours);
  }
  const round2 = (n: number) => Math.round(n * 100) / 100;
  return {
    rowCount: safeRows.length,
    totalPrevMonthWorkdays: round2(totalPrevMonthWorkdays),
    totalHcWorkdays: round2(totalHcWorkdays),
    totalCnWorkdays: round2(totalCnWorkdays),
    totalHolidayWorkdays: round2(totalHolidayWorkdays),
    totalWorkdays: round2(totalWorkdays),
    totalHours: round2(totalHours),
    rows: safeRows,
  };
}

export function extractScenarioBadgesFromReconItem(
  item: WorkdayReconItemView,
): string[] {
  const engine = item.engine_result_json;
  if (!engine || typeof engine !== "object") return [];
  const raw =
    (Array.isArray(engine.scenario_codes) ? engine.scenario_codes : null) ??
    (Array.isArray(engine.scenarios) ? engine.scenarios : null);
  if (!raw) return [];
  return raw.filter((v): v is string => typeof v === "string" && v.trim().length > 0);
}

// ---------------------------------------------------------------------------
// Phase 5 AI Precheck & Partner Message Draft UI Helpers
// ---------------------------------------------------------------------------

export type AiPrecheckVerdict = "PASS" | "WARNING" | "HIGH_RISK" | "PENDING";

export const AI_PRECHECK_VERDICT_META: Readonly<
  Record<AiPrecheckVerdict, { label: string; tone: ApprovalStatusBadgeTone }>
> = {
  PASS: { label: "AI Sơ duyệt: Đạt chuẩn (PASS)", tone: "success" },
  WARNING: { label: "AI Sơ duyệt: Cần lưu ý (WARNING)", tone: "warning" },
  HIGH_RISK: { label: "AI Sơ duyệt: Rủi ro cao (HIGH_RISK)", tone: "danger" },
  PENDING: { label: "AI Sơ duyệt: Chưa có kết quả", tone: "neutral" },
};

export type AiPrecheckTaskView = {
  task_id: string;
  verdict: AiPrecheckVerdict;
  summary: string | null;
  findings: string[];
  partner_message_draft: string | null;
  analyzed_at: string | null;
};

type TaskWithOptionalAiFields = ApprovalTaskRecord & {
  ai_precheck_status?: string | null;
  ai_precheck_result_json?: Record<string, unknown> | null;
};

export function buildPartnerMessageDraftFallback(
  requestCode: string,
  reconData: WorkdayReconDetailPayload | null | undefined,
  branding: Partial<OrgBrandingIdentity> | null = null,
): string | null {
  if (!reconData || !Array.isArray(reconData.items)) return null;
  const forwardItems = reconData.items.filter(
    (it) => it.decision_code === "FORWARD_PARTNER",
  );
  if (forwardItems.length === 0) return null;
  const { brandName } = resolveBrandingIdentity(branding);
  const periodLabel =
    reconData.period?.label || reconData.period?.period_code || "kỳ đối soát hiện tại";
  const lines = forwardItems.map((it, idx) => {
    const name = it.worker_name || it.worker_code || it.worker_id;
    return `${idx + 1}. ${name}${it.worker_code ? ` (${it.worker_code})` : ""}: ${it.reason_text}`;
  });
  return [
    `Kính gửi Quý Đối tác,`,
    `Trong ${periodLabel} (Phiếu ${requestCode}), ${brandName} đề nghị Quý Đối tác kiểm tra lại số công của các nhân sự sau:`,
    ...lines,
    `Trân trọng.`,
  ].join("\n");
}

export function extractAiPrecheckCardData(
  detail: {
    request: { request_code: string; template_code: string };
    tasks: readonly ApprovalTaskRecord[];
  },
  reconData?: WorkdayReconDetailPayload | null,
  branding: Partial<OrgBrandingIdentity> | null = null,
): AiPrecheckTaskView | null {
  const candidate = (detail.tasks as readonly TaskWithOptionalAiFields[]).find(
    (t) =>
      t.node_type === "AI_PRECHECK" ||
      Boolean(t.ai_precheck_status) ||
      Boolean(t.ai_verdict) ||
      Boolean(t.ai_review_summary) ||
      Boolean(t.ai_precheck_result_json),
  );
  if (!candidate) {
    const fallbackDraft = buildPartnerMessageDraftFallback(
      detail.request.request_code,
      reconData,
      branding,
    );
    if (!fallbackDraft) return null;
    return {
      task_id: "fallback",
      verdict: "PENDING",
      summary: null,
      findings: [],
      partner_message_draft: fallbackDraft,
      analyzed_at: null,
    };
  }

  const rawResult =
    candidate.ai_precheck_result_json &&
    typeof candidate.ai_precheck_result_json === "object" &&
    !Array.isArray(candidate.ai_precheck_result_json)
      ? candidate.ai_precheck_result_json
      : null;

  const rawVerdict = (
    candidate.ai_precheck_status ??
    candidate.ai_verdict ??
    (typeof rawResult?.verdict === "string" ? rawResult.verdict : null) ??
    "PENDING"
  ).toUpperCase();
  const verdict: AiPrecheckVerdict =
    rawVerdict === "PASS" || rawVerdict === "WARNING" || rawVerdict === "HIGH_RISK"
      ? rawVerdict
      : "PENDING";

  const summary =
    (typeof rawResult?.summary === "string" && rawResult.summary.trim()
      ? rawResult.summary.trim()
      : null) ??
    (candidate.ai_review_summary?.trim() || null);

  const findings: string[] = [];
  if (Array.isArray(rawResult?.findings)) {
    for (const item of rawResult.findings) {
      if (typeof item === "string" && item.trim()) {
        findings.push(item.trim());
      } else if (item && typeof item === "object") {
        const rec = item as Record<string, unknown>;
        const txt =
          (typeof rec.message === "string" && rec.message.trim()) ||
          (typeof rec.title === "string" && rec.title.trim()) ||
          (typeof rec.detail === "string" && rec.detail.trim());
        if (txt) findings.push(txt);
      }
    }
  }

  const partnerDraft =
    (typeof rawResult?.partner_message_draft === "string" &&
    rawResult.partner_message_draft.trim()
      ? rawResult.partner_message_draft.trim()
      : null) ??
    buildPartnerMessageDraftFallback(detail.request.request_code, reconData, branding);

  const analyzedAt =
    (typeof rawResult?.analyzed_at === "string" && rawResult.analyzed_at.trim()
      ? rawResult.analyzed_at.trim()
      : null) ?? candidate.decided_at;

  return {
    task_id: candidate.task_id,
    verdict,
    summary,
    findings,
    partner_message_draft: partnerDraft,
    analyzed_at: analyzedAt,
  };
}

// ---------------------------------------------------------------------------
// Phase 2 & Phase 4 Branch Scope, Spend Context & Asset Intake UI Models
// ---------------------------------------------------------------------------

export type ApprovalBranchWarehouseOption = {
  warehouse_id: string;
  warehouse_code: string;
  display_name: string;
  warehouse_kind: string;
  is_default?: boolean;
  active?: boolean;
};

export type ApprovalBranchPersonOption = {
  person_id: string;
  app_user_id?: string | null;
  display_name: string;
  personnel_code?: string | null;
  phone?: string | null;
};

export type ApprovalBranchCatalogItem = {
  branch_id: string;
  branch_code: string;
  display_name: string;
  branch_kind: "HO" | "BRANCH";
  active?: boolean;
  warehouses?: ApprovalBranchWarehouseOption[];
};

export type ApprovalTemplateBranchFlags = {
  template_code: string;
  supports_branch_scope?: boolean;
  requires_branch_scope?: boolean;
};

export function resolveTemplateBranchScopeRule(
  templateCode: string,
  template?: ApprovalTemplateBranchFlags | null,
): { supportsBranch: boolean; requiresBranch: boolean } {
  const code = templateCode.trim().toUpperCase();
  const requiresBranch =
    Boolean(template?.requires_branch_scope) ||
    code === "PROCUREMENT_EXPENSE" ||
    code === "ASSET_TRANSFER" ||
    code === "ASSET_DISPOSAL" ||
    code === "BRANCH_RECURRING_PAYMENT" ||
    code === "ASSET_ALLOCATION_REQUEST";
  const supportsBranch =
    requiresBranch ||
    Boolean(template?.supports_branch_scope) ||
    code === "PROJECT_SMALL_EXPENSE" ||
    code === "PROJECT_LAUNCH_ONBOARDING" ||
    code === "BUSINESS_TRIP_REQUEST" ||
    code === "RECRUITMENT_REQUEST" ||
    code === "CONTRACT_SIGNING_REQUEST";
  return { supportsBranch, requiresBranch };
}

export type ApprovalSpendContextBand = "GREEN" | "AMBER" | "RED";

export type ApprovalSpendContextWhatIf = {
  baseline_ceiling_vnd: number;
  baseline_label: string;
  spent_in_period_vnd: number;
  other_pending_vnd: number;
  current_request_vnd: number;
  projected_total_vnd: number;
  ratio_pct: number | null;
  band: ApprovalSpendContextBand;
};

export type ApprovalSpendContextPeriodRequest = {
  request_id: string;
  request_code: string;
  title: string;
  status: string;
  amount_vnd: number;
  submitted_at: string | null;
};

export type ApprovalSpendContextSixMonthPoint = {
  period_month: string;
  opex_vnd: number;
  capex_vnd: number;
};

export type ApprovalSpendContextStockMatch = {
  asset_code: string;
  display_name: string;
  cost_category_code: string;
  branch_in_stock_qty: number;
  branch_in_use_qty: number;
  ho_in_stock_qty: number;
};

export type ApprovalSpendContextDuplicateAlert = {
  severity: "HIGH_MATCH" | "SAME_CATEGORY";
  prior_request_id: string;
  prior_request_code: string;
  prior_title: string;
  prior_item_name: string;
  cost_category_code: string;
  amount_vnd: number;
  submitted_at: string | null;
};

export type ApprovalBranchSpendContextView = {
  access_tier: "FULL_FINANCE" | "BRANCH_OPS";
  branch_id: string;
  branch_code: string;
  branch_name: string;
  branch_kind: "HO" | "BRANCH";
  period_month: string;
  what_if: ApprovalSpendContextWhatIf;
  period_requests: ApprovalSpendContextPeriodRequest[];
  six_month_spend: ApprovalSpendContextSixMonthPoint[];
  stock_matches: ApprovalSpendContextStockMatch[];
  duplicate_alerts: ApprovalSpendContextDuplicateAlert[];
};

function isObj(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function normalizeApprovalBranchSpendContext(
  rawPayload: unknown,
): ApprovalBranchSpendContextView | null {
  if (!isObj(rawPayload)) return null;
  const data =
    "ok" in rawPayload
      ? rawPayload.ok === true && isObj(rawPayload.data)
        ? rawPayload.data
        : null
      : rawPayload;
  if (!data || !isObj(data)) return null;
  if (typeof data.branch_id !== "string" || !data.branch_id.trim()) return null;

  const accessTier = data.access_tier === "BRANCH_OPS" ? "BRANCH_OPS" : "FULL_FINANCE";
  const rawWhatIf = isObj(data.what_if) ? data.what_if : {};
  const rawBand = String(rawWhatIf.band ?? "GREEN").toUpperCase();
  const band: ApprovalSpendContextBand =
    rawBand === "RED" ? "RED" : rawBand === "AMBER" ? "AMBER" : "GREEN";

  const spent = toSafeVndNumber(rawWhatIf.spent_in_period_vnd);
  const otherPending = toSafeVndNumber(rawWhatIf.other_pending_vnd);
  const currentReq = toSafeVndNumber(rawWhatIf.current_request_vnd);
  const projected =
    rawWhatIf.projected_total_vnd !== undefined
      ? toSafeVndNumber(rawWhatIf.projected_total_vnd)
      : spent + otherPending + currentReq;
  const ceiling = toSafeVndNumber(rawWhatIf.baseline_ceiling_vnd);
  const ratioPct =
    toNullableNumber(rawWhatIf.ratio_pct) ??
    (ceiling > 0 ? Math.round((projected / ceiling) * 1000) / 10 : null);

  const periodRequests: ApprovalSpendContextPeriodRequest[] = (
    Array.isArray(data.period_requests) ? data.period_requests : []
  )
    .filter(isObj)
    .map((r) => ({
      request_id: String(r.request_id ?? ""),
      request_code: String(r.request_code ?? ""),
      title: String(r.title ?? ""),
      status: String(r.status ?? "IN_PROGRESS"),
      amount_vnd: toSafeVndNumber(r.amount_vnd),
      submitted_at:
        typeof r.submitted_at === "string" && r.submitted_at.trim()
          ? r.submitted_at.trim()
          : null,
    }))
    .filter((r) => r.request_id.length > 0);

  const sixMonthSpend: ApprovalSpendContextSixMonthPoint[] = (
    Array.isArray(data.six_month_spend) ? data.six_month_spend : []
  )
    .filter(isObj)
    .map((pt) => ({
      period_month: String(pt.period_month ?? ""),
      opex_vnd: toSafeVndNumber(pt.opex_vnd),
      capex_vnd: toSafeVndNumber(pt.capex_vnd),
    }));

  const stockMatches: ApprovalSpendContextStockMatch[] = (
    Array.isArray(data.stock_matches) ? data.stock_matches : []
  )
    .filter(isObj)
    .map((s) => ({
      asset_code: String(s.asset_code ?? ""),
      display_name: String(s.display_name ?? ""),
      cost_category_code: String(s.cost_category_code ?? "OTHER"),
      branch_in_stock_qty: Math.max(0, toSafeVndNumber(s.branch_in_stock_qty)),
      branch_in_use_qty: Math.max(0, toSafeVndNumber(s.branch_in_use_qty)),
      ho_in_stock_qty: Math.max(0, toSafeVndNumber(s.ho_in_stock_qty)),
    }))
    .filter((s) => s.asset_code.length > 0 || s.display_name.length > 0);

  const duplicateAlerts: ApprovalSpendContextDuplicateAlert[] = (
    Array.isArray(data.duplicate_alerts) ? data.duplicate_alerts : []
  )
    .filter(isObj)
    .map((d) => ({
      severity:
        String(d.severity ?? "SAME_CATEGORY").toUpperCase() === "HIGH_MATCH"
          ? ("HIGH_MATCH" as const)
          : ("SAME_CATEGORY" as const),
      prior_request_id: String(d.prior_request_id ?? ""),
      prior_request_code: String(d.prior_request_code ?? ""),
      prior_title: String(d.prior_title ?? ""),
      prior_item_name: String(d.prior_item_name ?? d.prior_title ?? ""),
      cost_category_code: String(d.cost_category_code ?? "OTHER"),
      amount_vnd: toSafeVndNumber(d.amount_vnd),
      submitted_at:
        typeof d.submitted_at === "string" && d.submitted_at.trim()
          ? d.submitted_at.trim()
          : null,
    }))
    .filter((d) => d.prior_request_code.length > 0 || d.prior_request_id.length > 0);

  return {
    access_tier: accessTier,
    branch_id: data.branch_id.trim(),
    branch_code: String(data.branch_code ?? ""),
    branch_name: String(data.branch_name ?? ""),
    branch_kind: data.branch_kind === "HO" ? "HO" : "BRANCH",
    period_month: String(data.period_month ?? ""),
    what_if: {
      baseline_ceiling_vnd: ceiling,
      baseline_label:
        typeof rawWhatIf.baseline_label === "string" && rawWhatIf.baseline_label.trim()
          ? rawWhatIf.baseline_label.trim()
          : data.branch_kind === "HO"
            ? "Hạn mức OPEX HO"
            : "Doanh thu kỳ",
      spent_in_period_vnd: spent,
      other_pending_vnd: otherPending,
      current_request_vnd: currentReq,
      projected_total_vnd: projected,
      ratio_pct: ratioPct,
      band,
    },
    period_requests: periodRequests,
    six_month_spend: sixMonthSpend,
    stock_matches: stockMatches,
    duplicate_alerts: duplicateAlerts,
  };
}

export type ApprovalPendingAssetIntakeLine = {
  request_id: string;
  request_code: string;
  line_index: number;
  item_name: string;
  item_kind: "PHYSICAL_ASSET" | "INTANGIBLE_ASSET";
  cost_category_code: string;
  quantity: number;
  unit_price_vnd: number;
  branch_id: string | null;
  branch_name: string | null;
  warehouse_id: string | null;
  intended_recipient_person_id: string | null;
  intended_recipient_name: string | null;
};

export function extractPendingAssetIntakeLines(
  request: ApprovalRequestRecord & {
    branch_id?: string | null;
    branch_name?: string | null;
  },
): ApprovalPendingAssetIntakeLine[] {
  if (request.template_code !== "PROCUREMENT_EXPENSE") return [];
  const disbursed = toSafeVndNumber(request.disbursed_amount_vnd);
  const isReadyForIntake = request.status === "COMPLETED" || disbursed > 0;
  if (!isReadyForIntake) return [];

  const rawItems = Array.isArray(request.form_data?.items)
    ? request.form_data.items
    : [];
  const branchId =
    request.branch_id ??
    (typeof request.form_data?.branch_id === "string" && request.form_data.branch_id.trim()
      ? request.form_data.branch_id.trim()
      : null);
  const branchName =
    request.branch_name ??
    (typeof request.form_data?.branch_name === "string" &&
    request.form_data.branch_name.trim()
      ? request.form_data.branch_name.trim()
      : null);

  const out: ApprovalPendingAssetIntakeLine[] = [];
  rawItems.forEach((raw, index) => {
    if (!isObj(raw)) return;
    const kind = String(raw.item_kind ?? "").toUpperCase();
    if (kind !== "PHYSICAL_ASSET" && kind !== "INTANGIBLE_ASSET") return;
    const itemName = String(raw.name ?? raw.title ?? "").trim();
    if (!itemName) return;
    const qty = Math.max(1, toSafeVndNumber(raw.quantity ?? raw.qty ?? 1));
    const unitPrice = Math.max(0, toSafeVndNumber(raw.unit_price_vnd));
    out.push({
      request_id: request.request_id,
      request_code: request.request_code,
      line_index: index,
      item_name: itemName,
      item_kind: kind,
      cost_category_code: String(raw.cost_category_code ?? "OTHER"),
      quantity: qty,
      unit_price_vnd: unitPrice,
      branch_id: branchId,
      branch_name: branchName,
      warehouse_id:
        typeof raw.warehouse_id === "string" && raw.warehouse_id.trim()
          ? raw.warehouse_id.trim()
          : null,
      intended_recipient_person_id:
        typeof raw.intended_recipient_person_id === "string" &&
        raw.intended_recipient_person_id.trim()
          ? raw.intended_recipient_person_id.trim()
          : null,
      intended_recipient_name:
        typeof raw.intended_recipient_name === "string" &&
        raw.intended_recipient_name.trim()
          ? raw.intended_recipient_name.trim()
          : null,
    });
  });

  return out;
}



