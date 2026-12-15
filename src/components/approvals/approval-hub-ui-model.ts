/**
 * Pure UI model & helpers for Approval Hub Phase 1 (`/approvals`).
 *
 * Zero React / `server-only` / `node:*` imports so both Client Components
 * and `node --test` suites can import directly.
 */

import {
  APPROVAL_DEFAULT_LIMIT,
  APPROVAL_INBOX_TABS,
  APPROVAL_SOURCE_KINDS,
  type ApprovalCountsResult,
  type ApprovalInboxItem,
  type ApprovalInboxTab,
  type ApprovalSourceKind,
} from "../../lib/approvals/contract.ts";

export type ApprovalStatusBadgeTone =
  | "success"
  | "warning"
  | "danger"
  | "info"
  | "neutral"
  | "primary";

export type QuickActionIntent = "APPROVE" | "REJECT";

export const APPROVAL_SOURCE_LABELS: Readonly<Record<ApprovalSourceKind, string>> = {
  SALARY_ADVANCE: "Ứng lương NLĐ",
  LEAVE_REQUEST: "Nghỉ phép",
  ATTENDANCE_EXPLANATION: "Giải trình chấm công",
  CRM_DISPUTE: "Khiếu nại nguồn tuyển",
  CHANGE_REQUEST: "Chỉnh sửa hồ sơ",
  WORK_REPORT: "Báo cáo công việc",
};

export const APPROVAL_SOURCE_FILTER_OPTIONS: ReadonlyArray<{
  value: ApprovalSourceKind | "";
  label: string;
}> = [
  { value: "", label: "Tất cả loại phiếu" },
  ...APPROVAL_SOURCE_KINDS.map((kind) => ({
    value: kind,
    label: APPROVAL_SOURCE_LABELS[kind],
  })),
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
  source_kind?: ApprovalSourceKind | null;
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
  source_kind?: ApprovalSourceKind | null;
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
  }
}
