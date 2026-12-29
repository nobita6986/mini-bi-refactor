/**
 * Pure TypeScript contracts, validators, and Vietnamese error helpers for
 * Accounting KPI Quantitative Engine (PR 3).
 *
 * Intentionally free of `server-only` or `node:*` imports so both Server APIs
 * and Client UI components can import types and helpers directly.
 */

export const ACCOUNTING_KPI_ROLE_KINDS = [
  "PROJECT_ACCOUNTANT",
  "DISBURSING_ACCOUNTANT",
] as const;
export type AccountingKpiRoleKind = (typeof ACCOUNTING_KPI_ROLE_KINDS)[number];

export const ACCOUNTING_KPI_PERIOD_PATTERN = /^[0-9]{4}-(0[1-9]|1[0-2])$/;
const CONTROL_CHAR_PATTERN = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/;

export const ACCOUNTING_KPI_ERROR_CODES = [
  "UNAUTHENTICATED",
  "ACTOR_NOT_AVAILABLE",
  "CSRF_REJECTED",
  "CONTENT_TYPE_INVALID",
  "BODY_INVALID",
  "CLIENT_AUTHORITY_FIELD_FORBIDDEN",
  "ACCOUNTING_KPI_FORBIDDEN",
  "ACCOUNTING_KPI_INVALID_PERIOD",
  "ACCOUNTING_KPI_INVALID_ROLE_KIND",
  "ACCOUNTING_KPI_INVALID_QUERY",
  "ACCOUNTING_KPI_INVALID_INPUT",
  "ACCOUNTING_KPI_REASON_REQUIRED",
  "ACCOUNTING_KPI_PERIOD_LOCKED",
  "ACCOUNTING_KPI_NOT_FOUND",
  "ACCOUNTING_KPI_UNAVAILABLE",
] as const;
export type AccountingKpiErrorCode = (typeof ACCOUNTING_KPI_ERROR_CODES)[number];

export const ACCOUNTING_KPI_ERROR_MESSAGES: Readonly<
  Record<AccountingKpiErrorCode, string>
> = Object.freeze({
  UNAUTHENTICATED: "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.",
  ACTOR_NOT_AVAILABLE: "Không xác định được tài khoản nội bộ hợp lệ.",
  CSRF_REJECTED: "Yêu cầu không hợp lệ (sai nguồn gốc truy cập).",
  CONTENT_TYPE_INVALID: "Định dạng dữ liệu yêu cầu phải là JSON.",
  BODY_INVALID: "Dữ liệu gửi lên không đúng định dạng JSON hợp lệ.",
  CLIENT_AUTHORITY_FIELD_FORBIDDEN: "Yêu cầu chứa trường phân quyền không được phép.",
  ACCOUNTING_KPI_FORBIDDEN: "Bạn không có quyền truy cập hoặc thao tác KPI Phòng Kế toán.",
  ACCOUNTING_KPI_INVALID_PERIOD: "Kỳ KPI không hợp lệ (định dạng bắt buộc YYYY-MM).",
  ACCOUNTING_KPI_INVALID_ROLE_KIND: "Loại vai trò kế toán không hợp lệ.",
  ACCOUNTING_KPI_INVALID_QUERY: "Tham số truy vấn KPI Kế toán không hợp lệ.",
  ACCOUNTING_KPI_INVALID_INPUT: "Thông tin đầu vào không hợp lệ.",
  ACCOUNTING_KPI_REASON_REQUIRED: "Vui lòng nhập lý do khóa/mở khóa kỳ KPI (từ 2 đến 500 ký tự).",
  ACCOUNTING_KPI_PERIOD_LOCKED:
    "Kỳ KPI này đã được khóa. Vui lòng mở khóa trước khi tính lại.",
  ACCOUNTING_KPI_NOT_FOUND: "Chưa có dữ liệu bảng điểm KPI cho kỳ này. Hãy bấm Tính lại KPI trước.",
  ACCOUNTING_KPI_UNAVAILABLE: "Hệ thống KPI Phòng Kế toán tạm thời gián đoạn. Vui lòng thử lại sau.",
});

export function accountingKpiErrorMessage(code: AccountingKpiErrorCode): string {
  return ACCOUNTING_KPI_ERROR_MESSAGES[code] ?? ACCOUNTING_KPI_ERROR_MESSAGES.ACCOUNTING_KPI_UNAVAILABLE;
}

export function accountingKpiHttpStatusForError(code: AccountingKpiErrorCode): number {
  switch (code) {
    case "UNAUTHENTICATED":
      return 401;
    case "ACTOR_NOT_AVAILABLE":
    case "CSRF_REJECTED":
    case "CLIENT_AUTHORITY_FIELD_FORBIDDEN":
    case "ACCOUNTING_KPI_FORBIDDEN":
      return 403;
    case "ACCOUNTING_KPI_NOT_FOUND":
      return 404;
    case "ACCOUNTING_KPI_PERIOD_LOCKED":
      return 409;
    case "CONTENT_TYPE_INVALID":
      return 415;
    case "ACCOUNTING_KPI_UNAVAILABLE":
      return 503;
    default:
      return 400;
  }
}

export type AccountingKpiAccess = {
  app_user_id: string;
  display_name: string | null;
  can_compute: boolean;
  can_lock: boolean;
  can_view_all: boolean;
  view_scope: "ALL" | "SELF";
  is_project_accountant: boolean;
  is_disbursing_accountant: boolean;
};

export type AccountingKpiProjectAccountantMetrics = {
  workday_publish_timeliness: {
    label: string;
    weight: number;
    score: number;
    on_time_count: number;
    late_count: number;
    missing_count: number;
    total_count: number;
    no_data: boolean;
  };
  workday_check_and_dispute_sla: {
    label: string;
    weight: number;
    score: number;
    check_on_time_count: number;
    check_late_count: number;
    check_missing_count: number;
    dispute_on_time_count: number;
    dispute_total_count: number;
    on_time_count: number;
    total_count: number;
    no_data: boolean;
  };
  payslip_publish_timeliness: {
    label: string;
    weight: number;
    score: number;
    on_time_count: number;
    late_count: number;
    missing_count: number;
    total_count: number;
    no_data: boolean;
  };
  payroll_and_advance_accuracy: {
    label: string;
    weight: number;
    score: number;
    total_rows: number;
    error_rows: number;
    advance_mismatch_rows: number;
    unmatched_rows: number;
    disputed_payslip_rows: number;
    compensated_recon_rows: number;
    no_data: boolean;
  };
  advance_approval_and_vendor_reconcile: {
    label: string;
    weight: number;
    score: number;
    sla_hours: number;
    advance_on_time_count: number;
    advance_total_count: number;
    vendor_reconcile_done_count: number;
    vendor_reconcile_total_count: number;
    no_data: boolean;
  };
};

export type AccountingKpiDisbursingAccountantMetrics = {
  payroll_payout_timeliness: {
    label: string;
    weight: number;
    score: number;
    on_time_count: number;
    late_count: number;
    unpaid_count: number;
    total_count: number;
    payment_evidence_count: number;
    no_data: boolean;
  };
  salary_advance_disbursement_sla: {
    label: string;
    weight: number;
    score: number;
    sla_hours: number;
    on_time_count: number;
    late_count: number;
    unpaid_count: number;
    total_count: number;
    bill_uploaded_count: number;
    optional_bill_penalty_applied: boolean;
    no_data: boolean;
  };
  vendor_ap_tax_and_disburse_tasks: {
    label: string;
    weight: number;
    score: number;
    vendor_ap_on_time_count: number;
    vendor_ap_total_count: number;
    tax_settled_count: number;
    tax_total_count: number;
    disburse_task_on_time_count: number;
    disburse_task_total_count: number;
    no_data: boolean;
  };
};

export type ProjectAccountantBreakdownItem = {
  project_id: string;
  project_name: string;
  cycle_status: string;
  cutoff_due_date: string | null;
  workday_published_at: string | null;
  workday_status: "ON_TIME" | "LATE" | "MISSING";
  check_deadline_at: string | null;
  workday_finalized_at: string | null;
  check_status: "ON_TIME" | "LATE" | "MISSING";
  payslip_due_date: string | null;
  payslip_published_at: string | null;
  payslip_status: "ON_TIME" | "LATE" | "MISSING";
  payslip_total_rows: number;
  payslip_error_rows: number;
  advance_mismatch_rows: number;
  dispute_total_count: number;
  dispute_on_time_count: number;
  advance_total_count: number;
  advance_on_time_count: number;
  vendor_reconcile_total: number;
  vendor_reconcile_done: number;
};

export type DisbursingAccountantBreakdownItem = {
  project_id: string;
  project_name: string;
  cycle_status: string;
  payslip_published_at: string | null;
  payout_due_date: string | null;
  payroll_paid_at: string | null;
  payout_status: "ON_TIME" | "LATE" | "UNPAID";
  has_payment_evidence: boolean;
};

export type AccountingKpiSnapshot = {
  snapshot_id: string;
  period_code: string;
  period_id: string | null;
  accountant_app_user_id: string;
  accountant_name: string | null;
  employee_code: string | null;
  role_kind: AccountingKpiRoleKind;
  total_score: number;
  metric_scores_json:
    | AccountingKpiProjectAccountantMetrics
    | AccountingKpiDisbursingAccountantMetrics
    | Record<string, unknown>;
  project_breakdown_json: Array<
    ProjectAccountantBreakdownItem | DisbursingAccountantBreakdownItem
  >;
  is_stale: boolean;
  is_locked: boolean;
  locked_at: string | null;
  locked_by_app_user_id: string | null;
  locked_by_name: string | null;
  lock_reason: string | null;
  computed_at: string;
  computed_by_app_user_id: string | null;
  computed_by_name: string | null;
  source_fingerprint: string;
};

export type AccountingKpiListResult = {
  period_code: string;
  period_id: string | null;
  start_date: string;
  end_date: string;
  access: AccountingKpiAccess;
  is_locked: boolean;
  has_stale_snapshots: boolean;
  snapshots: AccountingKpiSnapshot[];
};

export type AccountingKpiComputeResult = {
  period_code: string;
  period_id: string | null;
  start_date: string;
  end_date: string;
  snapshot_count: number;
  is_locked: boolean;
  computed_at: string;
  snapshots: AccountingKpiSnapshot[];
};

export type AccountingKpiLockResult = {
  period_code: string;
  is_locked: boolean;
  updated_count: number;
  lock_reason: string;
  locked_at: string | null;
  snapshots: AccountingKpiSnapshot[];
};

export type AccountingKpiParsed<T> =
  | { ok: true; value: T }
  | { ok: false; code: AccountingKpiErrorCode };

export function resolveDefaultAccountingKpiPeriodCode(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Ho_Chi_Minh",
    year: "numeric",
    month: "2-digit",
  }).formatToParts(now);
  const year = parts.find((p) => p.type === "year")?.value ?? String(now.getUTCFullYear());
  const month =
    parts.find((p) => p.type === "month")?.value ??
    String(now.getUTCMonth() + 1).padStart(2, "0");
  return `${year}-${month}`;
}

export function isValidAccountingKpiPeriodCode(raw: unknown): raw is string {
  return typeof raw === "string" && ACCOUNTING_KPI_PERIOD_PATTERN.test(raw.trim());
}

export type AccountingKpiListQuery = {
  period_code: string;
  role_kind: AccountingKpiRoleKind | null;
};

export function parseAccountingKpiListQuery(
  url: URL,
  now?: Date,
): AccountingKpiParsed<AccountingKpiListQuery> {
  const allowed = new Set(["period_code", "role_kind"]);
  const seen = new Set<string>();
  for (const key of url.searchParams.keys()) {
    if (!allowed.has(key) || seen.has(key)) {
      return { ok: false, code: "ACCOUNTING_KPI_INVALID_QUERY" };
    }
    seen.add(key);
  }

  const rawPeriod = url.searchParams.get("period_code");
  const period_code =
    rawPeriod === null || rawPeriod.trim() === ""
      ? resolveDefaultAccountingKpiPeriodCode(now)
      : rawPeriod.trim();
  if (!ACCOUNTING_KPI_PERIOD_PATTERN.test(period_code)) {
    return { ok: false, code: "ACCOUNTING_KPI_INVALID_PERIOD" };
  }

  const rawRole = url.searchParams.get("role_kind");
  let role_kind: AccountingKpiRoleKind | null = null;
  if (rawRole !== null && rawRole.trim() !== "") {
    const upper = rawRole.trim().toUpperCase();
    if (upper === "ALL") {
      role_kind = null;
    } else if (
      upper === "PROJECT_ACCOUNTANT" ||
      upper === "DISBURSING_ACCOUNTANT"
    ) {
      role_kind = upper;
    } else {
      return { ok: false, code: "ACCOUNTING_KPI_INVALID_ROLE_KIND" };
    }
  }

  return { ok: true, value: { period_code, role_kind } };
}

export type AccountingKpiComputeBody = {
  period_code: string;
  force_recompute: boolean;
};

export function parseAccountingKpiComputeBody(
  body: unknown,
): AccountingKpiParsed<AccountingKpiComputeBody> {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, code: "ACCOUNTING_KPI_INVALID_INPUT" };
  }
  const rec = body as Record<string, unknown>;
  const allowed = new Set(["period_code", "force_recompute"]);
  if (Object.keys(rec).some((k) => !allowed.has(k))) {
    return { ok: false, code: "ACCOUNTING_KPI_INVALID_INPUT" };
  }

  const period_code = typeof rec.period_code === "string" ? rec.period_code.trim() : "";
  if (!ACCOUNTING_KPI_PERIOD_PATTERN.test(period_code)) {
    return { ok: false, code: "ACCOUNTING_KPI_INVALID_PERIOD" };
  }

  let force_recompute = false;
  if ("force_recompute" in rec && rec.force_recompute !== undefined) {
    if (typeof rec.force_recompute !== "boolean") {
      return { ok: false, code: "ACCOUNTING_KPI_INVALID_INPUT" };
    }
    force_recompute = rec.force_recompute;
  }

  return { ok: true, value: { period_code, force_recompute } };
}

export type AccountingKpiLockBody = {
  period_code: string;
  locked: boolean;
  reason: string;
};

export function parseAccountingKpiLockBody(
  body: unknown,
): AccountingKpiParsed<AccountingKpiLockBody> {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, code: "ACCOUNTING_KPI_INVALID_INPUT" };
  }
  const rec = body as Record<string, unknown>;
  const allowed = new Set(["period_code", "locked", "reason"]);
  if (Object.keys(rec).some((k) => !allowed.has(k))) {
    return { ok: false, code: "ACCOUNTING_KPI_INVALID_INPUT" };
  }

  const period_code = typeof rec.period_code === "string" ? rec.period_code.trim() : "";
  if (!ACCOUNTING_KPI_PERIOD_PATTERN.test(period_code)) {
    return { ok: false, code: "ACCOUNTING_KPI_INVALID_PERIOD" };
  }

  if (typeof rec.locked !== "boolean") {
    return { ok: false, code: "ACCOUNTING_KPI_INVALID_INPUT" };
  }

  const rawReason = typeof rec.reason === "string" ? rec.reason.trim() : "";
  if (
    rawReason.length < 2 ||
    rawReason.length > 500 ||
    CONTROL_CHAR_PATTERN.test(rawReason)
  ) {
    return { ok: false, code: "ACCOUNTING_KPI_REASON_REQUIRED" };
  }

  return {
    ok: true,
    value: {
      period_code,
      locked: rec.locked,
      reason: rawReason,
    },
  };
}

export function accountingKpiGradeLabel(score: number): string {
  if (score >= 95) return "Xuất sắc (A+)";
  if (score >= 85) return "Tốt (A)";
  if (score >= 75) return "Khá (B)";
  if (score >= 60) return "Đạt (C)";
  return "Cần cải thiện (D)";
}

export function accountingKpiRoleLabel(roleKind: AccountingKpiRoleKind): string {
  return roleKind === "PROJECT_ACCOUNTANT"
    ? "Kế toán dự án (Công–Lương)"
    : "Kế toán chi tiền / Tổng hợp";
}
