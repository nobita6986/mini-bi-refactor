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
import type {
  ApprovalAssigneeSource,
  ApprovalConsensusMode,
  ApprovalNodeType,
  ApprovalResubmitMode,
  ApprovalWorkflowNode,
} from "../../lib/approvals/workflow-validator.ts";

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
  { value: "STAFF_SALARY_ADVANCE", label: APPROVAL_SOURCE_LABELS.STAFF_SALARY_ADVANCE },
  { value: "WORKDAY_RECONCILIATION", label: APPROVAL_SOURCE_LABELS.WORKDAY_RECONCILIATION },
  { value: "WORKER_DISPUTE", label: APPROVAL_SOURCE_LABELS.WORKER_DISPUTE },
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
  search?: string | null;
}): string {
  const qs = new URLSearchParams();
  qs.set("tab", params.tab);
  if (params.source_kind) qs.set("source_kind", params.source_kind);
  if (params.project_id && params.project_id.trim()) {
    qs.set("project_id", params.project_id.trim());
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
  APPROVAL: "Phê duyệt (APPROVAL)",
  REVIEW: "Thẩm định / Rà soát (REVIEW)",
  ACTION_DISBURSE: "Chi tiền & UNC (DISBURSE)",
  ACTION_SUBMIT_EVIDENCE: "Hoàn hóa đơn / Chứng từ",
  AI_PRECHECK: "AI Sơ duyệt (n8n)",
};

export const APPROVAL_CONSENSUS_LABELS: Readonly<Record<ApprovalConsensusMode, string>> = {
  PARALLEL_ANY: "Song song · 1 người duyệt (PARALLEL_ANY)",
  PARALLEL_ALL: "Đồng thuận tất cả (PARALLEL_ALL)",
  MAJORITY: "Đa số > 50% (MAJORITY)",
  SEQUENTIAL: "Tuần tự theo thứ tự (SEQUENTIAL)",
};

export const APPROVAL_RESUBMIT_LABELS: Readonly<Record<ApprovalResubmitMode, string>> = {
  RESUME_AT_NODE: "Tiếp tục tại bước yêu cầu sửa",
  RESTART_FROM_FIRST: "Chạy lại từ bước đầu tiên",
};

export const APPROVAL_ASSIGNEE_SOURCE_LABELS: Readonly<Record<ApprovalAssigneeSource, string>> = {
  SPECIFIC_USERS: "Chỉ định đích danh nhân sự",
  PROJECT_MANAGER: "Quản lý dự án (QLDA)",
  PROJECT_ACCOUNTANT: "Kế toán dự án",
  DEPARTMENT_HEAD: "Trưởng phòng ban",
  DIRECT_TEAM_LEADER: "Tổ trưởng trực tiếp",
  REQUESTER: "Người đề xuất (Requester)",
  USER_GROUP: "Nhóm quyền (User Group)",
  MODULE_ROLE: "Vai trò phân hệ (Module Role)",
};

export type ProcurementLineItem = {
  title: string;
  qty: number;
  unit_price_vnd: number;
};

export function computeProcurementItemsTotal(
  items: readonly ProcurementLineItem[],
): number {
  let total = 0;
  for (const item of items) {
    const qty = Number.isFinite(item.qty) && item.qty > 0 ? item.qty : 0;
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



