/**
 * Pure UI model & helpers for `/finance/workday-payroll` (Phase 3 Data Plane).
 *
 * Intentionally free of React / `server-only` / `node:*` imports so both Client
 * Components and `node --test` suites can import directly.
 */

import {
  WORKDAY_LABOR_TYPES,
  WORKDAY_MATCH_TIERS,
  WORKDAY_POLICY_OPERATORS,
  type WorkdayActorAccess,
  type WorkdayBatchStatus,
  type WorkdayBatchSummary,
  type WorkdayCycleStatus,
  type WorkdayImportBatch,
  type WorkdayImportRowRecord,
  type WorkdayLaborType,
  type WorkdayMatchTier,
  type WorkdayMilestoneStatus,
  type WorkdayParseIssue,
  type WorkdayPayslipBatchStatus,
  type WorkdayPolicyMetricKey,
  type WorkdayPolicyOperator,
  type WorkdayProjectCycleMatrixItem,
} from "../../lib/workday-payroll/contract.ts";

export type WorkdayPayrollTabId =
  | "upload"
  | "project-cycles"
  | "payslips"
  | "rows"
  | "kpi-snapshots"
  | "periods"
  | "company-aliases"
  | "recruiter-aliases"
  | "policies";

export type WorkdayPayrollTabDef = {
  id: WorkdayPayrollTabId;
  label: string;
  requiresManage: boolean;
  allowsScopedUpload?: boolean;
  requiresPayslipAccess?: boolean;
  requiresKpiAccess?: boolean;
};

export const WORKDAY_PAYROLL_TABS: readonly WorkdayPayrollTabDef[] = [
  {
    id: "upload",
    label: "Upload & Preview Bảng công",
    requiresManage: true,
    allowsScopedUpload: true,
  },
  {
    id: "project-cycles",
    label: "Tiến độ Công–Lương theo Dự án",
    requiresManage: false,
  },
  {
    id: "payslips",
    label: "Bảng lương Dự án",
    requiresManage: false,
    requiresPayslipAccess: true,
  },
  { id: "rows", label: "Tra cứu Bảng công gốc", requiresManage: false },
  {
    id: "kpi-snapshots",
    label: "KPI Đạt công",
    requiresManage: false,
    requiresKpiAccess: true,
  },
  { id: "periods", label: "Quản trị Kỳ công", requiresManage: true },
  { id: "company-aliases", label: "Ánh xạ Công ty", requiresManage: true },
  { id: "recruiter-aliases", label: "Ánh xạ Nhân viên", requiresManage: true },
  { id: "policies", label: "Chính sách Dự án", requiresManage: true },
];

export function canUploadWorkdayBatch(
  accessOrCanManage: boolean | WorkdayActorAccess,
): boolean {
  if (typeof accessOrCanManage === "boolean") return accessOrCanManage;
  return (
    accessOrCanManage.can_manage_payroll === true ||
    accessOrCanManage.can_manage_scoped_payroll === true ||
    (accessOrCanManage.manageable_project_ids?.length ?? 0) > 0 ||
    accessOrCanManage.accountant_project_ids.length > 0
  );
}

export function canViewWorkdayPayslipsTab(
  accessOrCanManage: boolean | WorkdayActorAccess,
): boolean {
  if (typeof accessOrCanManage === "boolean") return accessOrCanManage;
  return (
    canUploadWorkdayBatch(accessOrCanManage) ||
    accessOrCanManage.is_disbursing_accountant === true ||
    accessOrCanManage.can_disburse_payslip === true ||
    accessOrCanManage.can_read_all_projects === true
  );
}

export function canViewWorkdayKpiTab(
  accessOrCanManage: boolean | WorkdayActorAccess,
): boolean {
  if (typeof accessOrCanManage === "boolean") return accessOrCanManage;
  return (
    accessOrCanManage.can_manage_payroll === true ||
    accessOrCanManage.managed_project_ids.length > 0
  );
}

export function getVisibleWorkdayTabs(
  accessOrCanManage: boolean | WorkdayActorAccess,
): WorkdayPayrollTabDef[] {
  const canManagePayroll =
    typeof accessOrCanManage === "boolean"
      ? accessOrCanManage
      : accessOrCanManage.can_manage_payroll === true;
  const canUpload = canUploadWorkdayBatch(accessOrCanManage);
  const canSeePayslips = canViewWorkdayPayslipsTab(accessOrCanManage);
  const canSeeKpi = canViewWorkdayKpiTab(accessOrCanManage);
  return WORKDAY_PAYROLL_TABS.filter((tab) => {
    if (tab.allowsScopedUpload) return canUpload;
    if (tab.requiresPayslipAccess && !canSeePayslips) return false;
    if (tab.requiresManage && !canManagePayroll) return false;
    if (tab.requiresKpiAccess && !canSeeKpi) return false;
    return true;
  });
}

export function parseWorkdayTabParam(
  raw: string | string[] | null | undefined,
  accessOrCanManage: boolean | WorkdayActorAccess,
): WorkdayPayrollTabId {
  const val = Array.isArray(raw) ? raw[0] : raw;
  const trimmed = typeof val === "string" ? val.trim() : "";
  const visible = getVisibleWorkdayTabs(accessOrCanManage);
  const found = visible.find((t) => t.id === trimmed);
  if (found) return found.id;
  if (canUploadWorkdayBatch(accessOrCanManage)) return "upload";
  if (
    typeof accessOrCanManage === "object" &&
    (accessOrCanManage.is_disbursing_accountant === true ||
      accessOrCanManage.can_disburse_payslip === true)
  ) {
    return "payslips";
  }
  return "rows";
}

export type WorkdayProjectOption = {
  project_id: string;
  project_name: string;
};

export type WorkdayUserOption = {
  app_user_id: string;
  display_name: string;
  employee_code: string | null;
};

export const WORKDAY_LABOR_TYPE_LABELS: Readonly<Record<WorkdayLaborType, string>> = {
  TEMPORARY: "Thời vụ",
  PERMANENT: "Chính thức",
  ALL: "Tất cả hình thức",
};

export const WORKDAY_POLICY_METRIC_LABELS: Readonly<Record<WorkdayPolicyMetricKey, string>> = {
  total_workdays: "Tổng công",
  hc_workdays: "Công HC",
  cn_workdays: "Công CN",
  holiday_workdays: "Công lễ",
  prev_month_workdays: "Công tháng trước",
  total_hours: "Tổng số giờ",
};

export function batchStatusBadgeMeta(
  status: WorkdayBatchStatus,
  isStale: boolean,
): {
  label: string;
  tone: "success" | "warning" | "danger" | "info" | "neutral" | "primary";
} {
  if (isStale) {
    return { label: "Đã thay thế (Stale)", tone: "neutral" };
  }
  switch (status) {
    case "PUBLISHED":
      return { label: "Đã phát hành", tone: "success" };
    case "NEEDS_REVIEW":
      return { label: "Cần rà soát", tone: "warning" };
    case "VALIDATED":
      return { label: "Đã kiểm tra", tone: "info" };
    case "REJECTED":
      return { label: "Đã từ chối", tone: "danger" };
    case "RECEIVED":
    default:
      return { label: "Mới tiếp nhận", tone: "primary" };
  }
}

export function matchTierBadgeMeta(tier: WorkdayMatchTier): {
  label: string;
  tone: "success" | "warning" | "danger" | "info" | "neutral" | "primary";
} {
  switch (tier) {
    case "AUTO_DETERMINISTIC":
      return { label: "Khớp tự động", tone: "success" };
    case "CONFIRMED_MANUAL":
      return { label: "Đã chốt thủ công", tone: "primary" };
    case "AI_SUGGESTED":
      return { label: "AI gợi ý", tone: "info" };
    case "AMBIGUOUS":
      return { label: "Trùng / Mơ hồ", tone: "warning" };
    case "UNMATCHED":
    default:
      return { label: "Chưa khớp", tone: "danger" };
  }
}

export type BatchAuditHighlights = {
  totalRows: number;
  autoMatchedCount: number;
  manualConfirmedCount: number;
  ambiguousCount: number;
  unmatchedCount: number;
  hoursOver450Count: number;
  hoursMultiplierCount: number;
  dateIssueCount: number;
  formulaErrorCount: number;
  duplicateNameCount: number;
  unmappedCompanies: NonNullable<WorkdayBatchSummary["unmapped_companies"]>;
  unmappedRecruiters: NonNullable<WorkdayBatchSummary["unmapped_recruiters"]>;
};

export function summarizeBatchHighlights(
  batch: WorkdayImportBatch | null,
): BatchAuditHighlights {
  const s = batch?.summary_json ?? {};
  const counts = (s.issue_counts ?? {}) as Partial<Record<string, number>>;
  return {
    totalRows: Number(s.total_rows ?? 0),
    autoMatchedCount: Number(s.auto_deterministic_count ?? 0),
    manualConfirmedCount: Number(s.confirmed_manual_count ?? 0),
    ambiguousCount: Number(s.ambiguous_count ?? 0),
    unmatchedCount: Number(s.unmatched_count ?? 0),
    hoursOver450Count: Number(counts.HOURS_ANOMALY_OVER_450 ?? 0),
    hoursMultiplierCount: Number(counts.HOURS_FORMULA_MULTIPLIER ?? 0),
    dateIssueCount:
      Number(counts.DATE_FORMAT_AMBIGUOUS ?? 0) + Number(counts.DATE_INVALID ?? 0),
    formulaErrorCount: Number(counts.FORMULA_ERROR_CELL ?? 0),
    duplicateNameCount: Number(counts.DUPLICATE_NAME_IN_PROJECT_BATCH ?? 0),
    unmappedCompanies: Array.isArray(s.unmapped_companies) ? s.unmapped_companies : [],
    unmappedRecruiters: Array.isArray(s.unmapped_recruiters)
      ? s.unmapped_recruiters
      : [],
  };
}

export function hasHoursAnomalyWarning(issues: readonly WorkdayParseIssue[]): boolean {
  return issues.some(
    (issue) =>
      issue.code === "HOURS_ANOMALY_OVER_450" ||
      issue.code === "HOURS_FORMULA_MULTIPLIER",
  );
}

export function buildWorkdayRowsApiUrl(params: {
  batchId: string;
  projectId?: string | null;
  matchTier?: string | null;
  search?: string | null;
  limit?: number;
  offset?: number;
}): string {
  const sp = new URLSearchParams();
  sp.set("batch_id", params.batchId);
  if (params.projectId) sp.set("project_id", params.projectId);
  if (params.matchTier && (WORKDAY_MATCH_TIERS as readonly string[]).includes(params.matchTier)) {
    sp.set("match_tier", params.matchTier);
  }
  if (params.search && params.search.trim()) sp.set("search", params.search.trim());
  sp.set("limit", String(params.limit ?? 50));
  sp.set("offset", String(params.offset ?? 0));
  return `/api/workday-payroll/rows?${sp.toString()}`;
}

export function filterProjectOptionsForActor(
  projects: readonly WorkdayProjectOption[],
  access: WorkdayActorAccess,
): WorkdayProjectOption[] {
  if (access.can_manage_payroll || access.can_read_all_projects) {
    return [...projects];
  }
  const allowed = new Set(access.allowed_project_ids);
  const filtered = projects.filter((p) => allowed.has(p.project_id));
  for (const id of access.allowed_project_ids) {
    if (!filtered.some((p) => p.project_id === id)) {
      filtered.push({ project_id: id, project_name: id });
    }
  }
  return filtered;
}

export function getManageableProjectOptionsForActor(
  projects: readonly WorkdayProjectOption[],
  access: WorkdayActorAccess,
): WorkdayProjectOption[] {
  if (access.can_manage_payroll) {
    return [...projects];
  }
  const manageableIds =
    access.manageable_project_ids && access.manageable_project_ids.length > 0
      ? access.manageable_project_ids
      : access.accountant_project_ids;
  const allowed = new Set(manageableIds);
  const filtered = projects.filter((p) => allowed.has(p.project_id));
  for (const id of manageableIds) {
    if (!filtered.some((p) => p.project_id === id)) {
      filtered.push({ project_id: id, project_name: id });
    }
  }
  return filtered;
}

export function cycleStatusBadgeMeta(status: WorkdayCycleStatus): {
  label: string;
  tone: "success" | "warning" | "danger" | "info" | "neutral" | "primary";
} {
  switch (status) {
    case "WORKDAY_CHECKING":
      return { label: "Đang check công", tone: "warning" };
    case "WORKDAY_FINALIZED":
      return { label: "Đã chốt công", tone: "info" };
    case "PAYSLIP_PUBLISHED":
      return { label: "Đã có bảng lương", tone: "primary" };
    case "PAID":
      return { label: "Đã thanh toán", tone: "success" };
    case "NOT_STARTED":
    default:
      return { label: "Chưa bắt đầu", tone: "neutral" };
  }
}

export function milestoneStatusBadgeMeta(status: WorkdayMilestoneStatus): {
  label: string;
  tone: "success" | "warning" | "danger" | "info" | "neutral" | "primary";
} {
  switch (status) {
    case "DONE_ON_TIME":
      return { label: "Đúng hạn", tone: "success" };
    case "DONE":
      return { label: "Hoàn tất", tone: "success" };
    case "DUE_SOON":
      return { label: "Sắp đến hạn", tone: "warning" };
    case "OVERDUE":
      return { label: "Trễ hạn", tone: "danger" };
    case "DONE_LATE":
      return { label: "Trễ hạn (đã xong)", tone: "danger" };
    case "UPCOMING":
      return { label: "Chưa đến hạn", tone: "neutral" };
    case "UNCONFIGURED":
    default:
      return { label: "Chưa cấu hình", tone: "neutral" };
  }
}

export function hasOverdueMilestone(item: WorkdayProjectCycleMatrixItem): boolean {
  const vals = Object.values(item.milestone_statuses);
  return vals.some((s) => s === "OVERDUE" || s === "DONE_LATE");
}

export function hasDueSoonMilestone(item: WorkdayProjectCycleMatrixItem): boolean {
  const vals = Object.values(item.milestone_statuses);
  return vals.some((s) => s === "DUE_SOON");
}

export function summarizeProjectCyclesMatrix(
  cycles: readonly WorkdayProjectCycleMatrixItem[],
): {
  totalProjects: number;
  overdueCount: number;
  dueSoonCount: number;
  finalizedOrLaterCount: number;
  totalDisputedRows: number;
} {
  let overdueCount = 0;
  let dueSoonCount = 0;
  let finalizedOrLaterCount = 0;
  let totalDisputedRows = 0;
  for (const c of cycles) {
    if (hasOverdueMilestone(c)) overdueCount += 1;
    else if (hasDueSoonMilestone(c)) dueSoonCount += 1;
    if (
      c.cycle_status === "WORKDAY_FINALIZED" ||
      c.cycle_status === "PAYSLIP_PUBLISHED" ||
      c.cycle_status === "PAID"
    ) {
      finalizedOrLaterCount += 1;
    }
    totalDisputedRows += Number(c.confirmation_stats?.disputed_count ?? 0);
  }
  return {
    totalProjects: cycles.length,
    overdueCount,
    dueSoonCount,
    finalizedOrLaterCount,
    totalDisputedRows,
  };
}

export function formatWorkdayNumeric(
  value: number | string | null | undefined,
  suffix = "",
): string {
  if (value === null || value === undefined || value === "") return "—";
  const num = Number(value);
  if (!Number.isFinite(num)) return "—";
  const rounded = Number.isInteger(num) ? String(num) : num.toFixed(2).replace(/\.?0+$/, "");
  return suffix ? `${rounded} ${suffix}` : rounded;
}

export function formatVndCompact(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  return `${Math.round(value).toLocaleString("vi-VN")}\u00A0₫`;
}

export function formatVndDecimalText(raw: string | number | null | undefined): string {
  if (raw === null || raw === undefined || raw === "") return "0\u00A0₫";
  const str = String(raw).trim();
  if (!/^-?\d+(?:\.\d+)?$/.test(str)) return str;
  const neg = str.startsWith("-");
  const unsigned = neg ? str.slice(1) : str;
  const [intPart] = unsigned.split(".");
  const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `${neg ? "-" : ""}${grouped}\u00A0₫`;
}

export function isAdvanceReconcileMismatch(
  diffRaw: string | number | null | undefined,
): boolean {
  if (diffRaw === null || diffRaw === undefined || diffRaw === "") return false;
  const num = Number(diffRaw);
  return Number.isFinite(num) && num !== 0;
}

export function payslipBatchStatusBadgeMeta(
  status: WorkdayPayslipBatchStatus,
  isStale: boolean,
): {
  label: string;
  tone: "success" | "warning" | "danger" | "info" | "neutral" | "primary";
} {
  if (isStale) {
    return { label: "Đã thay thế (Stale)", tone: "neutral" };
  }
  switch (status) {
    case "PAID":
      return { label: "Đã thanh toán (PAID)", tone: "success" };
    case "PUBLISHED":
      return { label: "Đã phát hành", tone: "primary" };
    case "VALIDATED":
      return { label: "Khớp ứng lương", tone: "info" };
    case "REJECTED":
      return { label: "Đã từ chối", tone: "danger" };
    case "DRAFT":
    default:
      return { label: "Bản nháp (cần rà soát)", tone: "warning" };
  }
}

export function buildPayslipTemplateDownloadUrl(
  periodId: string,
  projectId: string,
): string {
  const sp = new URLSearchParams();
  sp.set("period_id", periodId);
  sp.set("project_id", projectId);
  return `/api/workday-payroll/payslips/template?${sp.toString()}`;
}

export type WorkdayRowBorrowedIdInfo = {
  isBorrowedId: boolean;
  holderFullName: string | null;
  holderCccdMasked: string | null;
  badgeLabel: string | null;
};

export function formatWorkdayBorrowedIdBadge(
  holderFullName: string | null | undefined,
  holderCccdMasked?: string | null | undefined,
): string | null {
  const cleanName = typeof holderFullName === "string" ? holderFullName.trim() : "";
  if (!cleanName) return null;
  const cleanMasked = typeof holderCccdMasked === "string" ? holderCccdMasked.trim() : "";
  return cleanMasked
    ? `Mượn CCCD: ${cleanName} (${cleanMasked})`
    : `Mượn CCCD: ${cleanName}`;
}

export function extractRowBorrowedIdInfo(
  row: Pick<
    WorkdayImportRowRecord,
    | "resolved_worker_id"
    | "is_borrowed_id"
    | "borrowed_holder_full_name"
    | "borrowed_holder_cccd_masked"
    | "match_candidates_json"
  >,
): WorkdayRowBorrowedIdInfo {
  if (row.is_borrowed_id) {
    const holderFullName = row.borrowed_holder_full_name?.trim() || null;
    const holderCccdMasked = row.borrowed_holder_cccd_masked?.trim() || null;
    return {
      isBorrowedId: true,
      holderFullName,
      holderCccdMasked,
      badgeLabel:
        formatWorkdayBorrowedIdBadge(holderFullName, holderCccdMasked) ?? "Mượn CCCD",
    };
  }

  const candidates = Array.isArray(row.match_candidates_json)
    ? row.match_candidates_json
    : [];
  const matchedCandidate = row.resolved_worker_id
    ? candidates.find((c) => c.worker_id === row.resolved_worker_id) ?? null
    : null;
  if (
    matchedCandidate &&
    (matchedCandidate.is_borrowed_id ||
      matchedCandidate.signals?.includes("BORROWED_ID_MATCH"))
  ) {
    const holderFullName = matchedCandidate.borrowed_holder_full_name?.trim() || null;
    const holderCccdMasked = matchedCandidate.borrowed_holder_cccd_masked?.trim() || null;
    return {
      isBorrowedId: true,
      holderFullName,
      holderCccdMasked,
      badgeLabel:
        formatWorkdayBorrowedIdBadge(holderFullName, holderCccdMasked) ?? "Mượn CCCD",
    };
  }

  return {
    isBorrowedId: false,
    holderFullName: null,
    holderCccdMasked: null,
    badgeLabel: null,
  };
}

export function sanitizeRowForDisplay(row: WorkdayImportRowRecord): {
  workerDisplayName: string;
  recruiterLabel: string;
  hasHoursWarning: boolean;
  isBorrowedId: boolean;
  borrowedIdBadgeLabel: string | null;
  borrowedHolderFullName: string | null;
  borrowedHolderCccdMasked: string | null;
} {
  const recruiterLabel =
    row.recruiter_pool_code === "SYSTEM_POOL"
      ? `${row.recruiter_raw || "SYSTEM"} (Nguồn hệ thống)`
      : row.resolved_recruiter_name
        ? row.resolved_recruiter_name
        : row.recruiter_raw || "—";
  const borrowed = extractRowBorrowedIdInfo(row);
  // Keep worker B's real name primary when matched via a borrowed CCCD episode
  const workerDisplayName =
    borrowed.isBorrowedId && row.resolved_worker_name
      ? row.resolved_worker_name
      : row.worker_name_raw;
  return {
    workerDisplayName,
    recruiterLabel,
    hasHoursWarning: hasHoursAnomalyWarning(row.parse_issues),
    isBorrowedId: borrowed.isBorrowedId,
    borrowedIdBadgeLabel: borrowed.badgeLabel,
    borrowedHolderFullName: borrowed.holderFullName,
    borrowedHolderCccdMasked: borrowed.holderCccdMasked,
  };
}

export function isValidPolicyOperator(op: string): op is WorkdayPolicyOperator {
  return (WORKDAY_POLICY_OPERATORS as readonly string[]).includes(op);
}

export function isValidLaborType(val: string): val is WorkdayLaborType {
  return (WORKDAY_LABOR_TYPES as readonly string[]).includes(val);
}

export function unwrapWorkdayApiData<T>(payload: unknown, nestedKey?: string): T | null {
  if (!payload || typeof payload !== "object") return null;
  const root = payload as Record<string, unknown>;
  const inner = "data" in root ? root.data : root;
  if (!inner || typeof inner !== "object") return (inner as T) ?? null;
  if (nestedKey && nestedKey in (inner as Record<string, unknown>)) {
    return (inner as Record<string, unknown>)[nestedKey] as T;
  }
  return inner as T;
}

// ---------------------------------------------------------------------------
// Phase 5 AI Match Tầng 2 & Payroll KPI Snapshots
// ---------------------------------------------------------------------------

export type WorkdayAiMatchSuggestion = {
  worker_id: string;
  worker_code: string | null;
  full_name: string | null;
  score: number | null;
  reason: string | null;
};

export function extractAiMatchSuggestions(
  row: Pick<WorkdayImportRowRecord, "ai_match_candidates">,
): WorkdayAiMatchSuggestion[] {
  if (!Array.isArray(row.ai_match_candidates)) return [];
  const out: WorkdayAiMatchSuggestion[] = [];
  for (const raw of row.ai_match_candidates) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const rec = raw as Record<string, unknown>;
    const workerId =
      typeof rec.worker_id === "string" && rec.worker_id.trim()
        ? rec.worker_id.trim()
        : null;
    if (!workerId) continue;
    const score =
      typeof rec.score === "number" && Number.isFinite(rec.score)
        ? rec.score
        : typeof rec.confidence === "number" && Number.isFinite(rec.confidence)
          ? rec.confidence
          : null;
    out.push({
      worker_id: workerId,
      worker_code:
        typeof rec.worker_code === "string" && rec.worker_code.trim()
          ? rec.worker_code.trim()
          : null,
      full_name:
        typeof rec.display_name === "string" && rec.display_name.trim()
          ? rec.display_name.trim()
          : typeof rec.full_name === "string" && rec.full_name.trim()
            ? rec.full_name.trim()
            : typeof rec.masked_summary === "string" && rec.masked_summary.trim()
              ? rec.masked_summary.trim()
              : null,
      score,
      reason:
        typeof rec.reason === "string" && rec.reason.trim()
          ? rec.reason.trim()
          : null,
    });
  }
  return out;
}

export type WorkdayKpiSnapshotRecord = {
  snapshot_id: string;
  period_id: string;
  project_id: string;
  project_name?: string | null;
  recruiter_app_user_id: string | null;
  recruiter_name?: string | null;
  recruiter_pool_code: "SYSTEM_POOL" | null;
  department_id: string | null;
  department_name?: string | null;
  policy_id: string | null;
  policy_version: number | null;
  total_payroll_rows: number;
  eligible_worker_count: number;
  ineligible_worker_count: number;
  unmatched_row_count: number;
  total_workdays_sum: number | string;
  eligible_workdays_sum: number | string;
  total_hours_sum: number | string;
  is_stale: boolean;
  computed_at: string | null;
};

export function formatKpiRecruiterLabel(snap: WorkdayKpiSnapshotRecord): string {
  if (snap.recruiter_pool_code === "SYSTEM_POOL") {
    return "Pool hệ thống (HR/MKT/CTV/Vendor)";
  }
  return snap.recruiter_name || snap.recruiter_app_user_id || "—";
}
