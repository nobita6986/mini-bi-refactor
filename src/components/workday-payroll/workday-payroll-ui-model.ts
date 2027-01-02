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
  type BccProfileArchetype,
  type BatchProofProgress,
  type NegativeCarryoverDisposition,
  type PaymentEvidenceRole,
  type PayrollDeductionItemType,
  type PayrollDeductionRoutingTarget,
  type PayrollNetDisposition,
  type PayrollRecruiterAlias,
  type PayslipBatchKind,
  type PmProofStatus,
  type ProjectPayCycleConfig,
  type ProjectPayTrack,
  type WeeklyNominationStatus,
  type WorkdayActorAccess,
  type WorkdayBatchStatus,
  type WorkdayBatchSummary,
  type WorkdayCycleStatus,
  type WorkdayDailyBreakdownEntry,
  type WorkdayImportBatch,
  type WorkdayImportRowRecord,
  type WorkdayLaborType,
  type WorkdayMatchTier,
  type WorkdayMilestoneStatus,
  type WorkdayParseIssue,
  type WorkdayPayslipBatch,
  type WorkdayPayslipBatchStatus,
  type WorkdayPolicyMetricKey,
  type WorkdayPolicyOperator,
  type WorkdayProjectCycleMatrixItem,
  type WorkerPayrollMode,
} from "../../lib/workday-payroll/contract.ts";

export type WorkdayPayrollTabId =
  | "upload"
  | "project-cycles"
  | "weekly-payroll"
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
  requiresWeeklyAccess?: boolean;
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
    id: "weekly-payroll",
    label: "Lương tuần & Chứng từ",
    requiresManage: false,
    requiresWeeklyAccess: true,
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
    accessOrCanManage.can_read_all_projects === true ||
    accessOrCanManage.managed_project_ids.length > 0
  );
}

export function canViewWeeklyPayrollTab(
  accessOrCanManage: boolean | WorkdayActorAccess,
): boolean {
  if (typeof accessOrCanManage === "boolean") return accessOrCanManage;
  return (
    canUploadWorkdayBatch(accessOrCanManage) ||
    accessOrCanManage.managed_project_ids.length > 0 ||
    accessOrCanManage.is_disbursing_accountant === true ||
    accessOrCanManage.can_disburse_payslip === true ||
    accessOrCanManage.can_read_all_projects === true
  );
}

export function canSwitchWorkerPayrollMode(
  accessOrCanManage: boolean | WorkdayActorAccess,
): boolean {
  if (typeof accessOrCanManage === "boolean") return accessOrCanManage;
  return canUploadWorkdayBatch(accessOrCanManage);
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
  const canSeeWeekly = canViewWeeklyPayrollTab(accessOrCanManage);
  const canSeePayslips = canViewWorkdayPayslipsTab(accessOrCanManage);
  const canSeeKpi = canViewWorkdayKpiTab(accessOrCanManage);
  return WORKDAY_PAYROLL_TABS.filter((tab) => {
    if (tab.allowsScopedUpload) return canUpload;
    if (tab.requiresWeeklyAccess && !canSeeWeekly) return false;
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

// ---------------------------------------------------------------------------
// Wave 1: Project Pay Cycles, Smart BCC Importer & Recruiter Aliases Helpers
// ---------------------------------------------------------------------------

export const BCC_ARCHETYPE_LABELS: Readonly<Record<BccProfileArchetype, string>> = {
  MULTI_ROW_SHIFT_MATRIX: "Ma trận nhiều dòng/ca (Jahwa / Value / Shinsung)",
  DAILY_PUNCH_LOG: "Nhật ký bấm thẻ theo ngày (DKT / Sheet2)",
  DAILY_TRIPLE_COL_MATRIX: "Ma trận 3 cột/ngày (Partron)",
  FLAT_SUMMARY_ROW: "Bảng tổng hợp 1 dòng/người (Haesung / Chuẩn)",
};

export function formatBccConfidencePercent(confidence: number | null | undefined): string {
  if (confidence === null || confidence === undefined || !Number.isFinite(confidence)) {
    return "0%";
  }
  const normalized = confidence > 0 && confidence <= 1 ? confidence * 100 : confidence;
  const clamped = Math.max(0, Math.min(100, Math.round(normalized)));
  return `${clamped}%`;
}

export const ISO_WEEKDAY_OPTIONS: ReadonlyArray<{ value: number; short: string; label: string }> = [
  { value: 1, short: "T2", label: "Thứ 2" },
  { value: 2, short: "T3", label: "Thứ 3" },
  { value: 3, short: "T4", label: "Thứ 4" },
  { value: 4, short: "T5", label: "Thứ 5" },
  { value: 5, short: "T6", label: "Thứ 6" },
  { value: 6, short: "T7", label: "Thứ 7" },
  { value: 7, short: "CN", label: "Chủ nhật" },
];

export function toggleWeekdaySelection(
  current: readonly number[] | null | undefined,
  day: number,
): number[] | null {
  if (!Number.isInteger(day) || day < 1 || day > 7) {
    return current ? [...current] : null;
  }
  const set = new Set<number>(current ?? []);
  if (set.has(day)) {
    set.delete(day);
  } else {
    set.add(day);
  }
  if (set.size === 0) return null;
  return Array.from(set).sort((a, b) => a - b);
}

export function formatWeekdaysSummary(days: readonly number[] | null | undefined): string {
  if (!days || days.length === 0) return "Mọi ngày";
  const byValue = new Map(ISO_WEEKDAY_OPTIONS.map((opt) => [opt.value, opt.short]));
  return [...days]
    .sort((a, b) => a - b)
    .map((d) => byValue.get(d) ?? `T${d + 1}`)
    .join(", ");
}

export function formatProjectCycleTrackSummary(
  config: ProjectPayCycleConfig | null | undefined,
  track: ProjectPayTrack,
): string {
  if (!config) return "Chưa cấu hình";
  const cycleType =
    track === "TEMPORARY" ? config.temp_cycle_type : config.perm_cycle_type;
  const anchor =
    track === "TEMPORARY" ? config.temp_cycle_anchor_day : config.perm_cycle_anchor_day;
  if (cycleType === "CALENDAR_MONTH") {
    return "Tháng dương lịch (01 → cuối tháng)";
  }
  return `Chốt ngày ${anchor} (ngày ${anchor} tháng trước → ${anchor - 1 || 28} tháng này)`;
}

export function summarizeShiftBuckets(
  row: Pick<
    WorkdayImportRowRecord,
    | "regular_day_100_h"
    | "regular_night_130_h"
    | "ot_day_150_h"
    | "ot_night_150_h"
    | "ot_night_200_h"
    | "sunday_day_200_h"
    | "sunday_night_270_h"
    | "holiday_day_300_h"
    | "holiday_night_390_h"
    | "night_allowance_30_h"
    | "paid_leave_h"
    | "unpaid_leave_h"
    | "absent_h"
    | "late_minutes"
    | "early_leave_minutes"
    | "meal_count"
  >,
): Array<{ key: string; label: string; value: string }> {
  const specs: Array<{ key: string; label: string; val: number | null | undefined; unit: string }> = [
    { key: "regular_day_100_h", label: "HC ngày 100%", val: row.regular_day_100_h, unit: "h" },
    { key: "regular_night_130_h", label: "Ca đêm 130%", val: row.regular_night_130_h, unit: "h" },
    { key: "ot_day_150_h", label: "TC ngày 150%", val: row.ot_day_150_h, unit: "h" },
    { key: "ot_night_150_h", label: "TC đêm 150%", val: row.ot_night_150_h, unit: "h" },
    { key: "ot_night_200_h", label: "TC đêm 200%", val: row.ot_night_200_h, unit: "h" },
    { key: "sunday_day_200_h", label: "CN ngày 200%", val: row.sunday_day_200_h, unit: "h" },
    { key: "sunday_night_270_h", label: "CN đêm 270%", val: row.sunday_night_270_h, unit: "h" },
    { key: "holiday_day_300_h", label: "Lễ ngày 300%", val: row.holiday_day_300_h, unit: "h" },
    { key: "holiday_night_390_h", label: "Lễ đêm 390%", val: row.holiday_night_390_h, unit: "h" },
    { key: "night_allowance_30_h", label: "PC đêm 30%", val: row.night_allowance_30_h, unit: "h" },
    { key: "paid_leave_h", label: "Phép năm", val: row.paid_leave_h, unit: "h" },
    { key: "unpaid_leave_h", label: "Nghỉ KP", val: row.unpaid_leave_h, unit: "h" },
    { key: "absent_h", label: "Vắng", val: row.absent_h, unit: "h" },
    { key: "late_minutes", label: "Đi muộn", val: row.late_minutes, unit: "p" },
    { key: "early_leave_minutes", label: "Về sớm", val: row.early_leave_minutes, unit: "p" },
    { key: "meal_count", label: "Suất ăn", val: row.meal_count, unit: "suất" },
  ];
  const out: Array<{ key: string; label: string; value: string }> = [];
  for (const s of specs) {
    const n = s.val === null || s.val === undefined ? 0 : Number(s.val);
    if (Number.isFinite(n) && n > 0) {
      out.push({ key: s.key, label: s.label, value: formatWorkdayNumeric(n, s.unit) });
    }
  }
  return out;
}

export function extractDailyBreakdownEntries(
  daily: Record<string, WorkdayDailyBreakdownEntry> | null | undefined,
): Array<{ date: string; summary: string; leaveCode: string | null }> {
  if (!daily || typeof daily !== "object") return [];
  return Object.entries(daily)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, entry]) => {
      const parts: string[] = [];
      if (entry.regular_day > 0) parts.push(`N:${formatWorkdayNumeric(entry.regular_day)}h`);
      if (entry.regular_night > 0) parts.push(`Đ:${formatWorkdayNumeric(entry.regular_night)}h`);
      if (entry.ot_150 > 0) parts.push(`TC1.5:${formatWorkdayNumeric(entry.ot_150)}h`);
      if (entry.ot_200 > 0) parts.push(`TC2.0:${formatWorkdayNumeric(entry.ot_200)}h`);
      if (entry.sunday > 0) parts.push(`CN:${formatWorkdayNumeric(entry.sunday)}h`);
      if (entry.holiday > 0) parts.push(`L:${formatWorkdayNumeric(entry.holiday)}h`);
      if (entry.leave_code) parts.push(entry.leave_code);
      return {
        date,
        summary: parts.length > 0 ? parts.join(" · ") : "0h",
        leaveCode: entry.leave_code ?? null,
      };
    });
}

export function formatRecruiterAliasTargetLabel(alias: PayrollRecruiterAlias): string {
  if (alias.pool_code === "SYSTEM_POOL") return "SYSTEM_POOL";
  const baseName =
    alias.recruiter_display_name || alias.display_name || alias.vendor_display_name || "—";
  if (alias.provider_type === "vendor") {
    return `[Vendor] ${baseName}`;
  }
  if (alias.personnel_code) {
    return `[Nội bộ] ${baseName} (${alias.personnel_code})`;
  }
  return baseName;
}

export function filterRecruiterAliasesList(
  aliases: readonly PayrollRecruiterAlias[],
  options: {
    search?: string;
    providerFilter?: "ALL" | "INTERNAL" | "VENDOR" | "SYSTEM_POOL";
  },
): PayrollRecruiterAlias[] {
  const q = (options.search ?? "").trim().toLowerCase();
  const provider = options.providerFilter ?? "ALL";
  return aliases.filter((a) => {
    if (provider === "SYSTEM_POOL" && a.pool_code !== "SYSTEM_POOL") return false;
    if (provider === "VENDOR" && a.provider_type !== "vendor") return false;
    if (
      provider === "INTERNAL" &&
      (a.pool_code === "SYSTEM_POOL" || a.provider_type === "vendor")
    ) {
      return false;
    }
    if (!q) return true;
    const hay = [
      a.raw_alias,
      a.normalized_alias,
      a.display_name ?? "",
      a.recruiter_display_name ?? "",
      a.vendor_display_name ?? "",
      a.personnel_code ?? "",
    ]
      .join(" ")
      .toLowerCase();
    return hay.includes(q);
  });
}

// ---------------------------------------------------------------------------
// Wave 2: Weekly Payroll, Mode Switch & Two-Tier Evidence UI Model Helpers
// ---------------------------------------------------------------------------

export function payrollModeBadgeMeta(mode: WorkerPayrollMode | string | null | undefined): {
  label: string;
  tone: "success" | "warning" | "danger" | "info" | "neutral" | "primary";
} {
  switch (mode) {
    case "WEEKLY_PAYROLL":
      return { label: "Lương tuần", tone: "warning" };
    case "MONTHLY_ADVANCE":
      return { label: "Lương tháng · Ứng lương", tone: "primary" };
    case "AUTO":
    default:
      return { label: "Chưa khóa (Tự động)", tone: "neutral" };
  }
}

export function weeklyNominationStatusBadgeMeta(
  status: WeeklyNominationStatus | string,
): {
  label: string;
  tone: "success" | "warning" | "danger" | "info" | "neutral" | "primary";
} {
  switch (status) {
    case "SUBMITTED_TO_ACCOUNTANT":
      return { label: "Chờ Kế toán lập lương", tone: "warning" };
    case "RETURNED_TO_PM":
      return { label: "Trả lại QLDA", tone: "danger" };
    case "CONVERTED_TO_PAYSLIP":
      return { label: "Đã tạo bảng lương tuần", tone: "success" };
    case "CANCELLED":
    default:
      return { label: "Đã hủy", tone: "neutral" };
  }
}

export function pmProofStatusBadgeMeta(status: PmProofStatus | string): {
  label: string;
  tone: "success" | "warning" | "danger" | "info" | "neutral" | "primary";
} {
  switch (status) {
    case "REVIEWED":
      return { label: "Đã đối chiếu", tone: "success" };
    case "PENDING_REVIEW":
      return { label: "Chờ Kế toán duyệt", tone: "info" };
    case "NEEDS_REUPLOAD":
      return { label: "Yêu cầu gửi lại ảnh", tone: "danger" };
    case "NOT_REQUIRED":
      return { label: "CTY chuyển thẳng", tone: "neutral" };
    case "PENDING_PROOF":
    default:
      return { label: "Chờ QLDA tải ảnh", tone: "warning" };
  }
}

export function paymentEvidenceRoleMeta(role: PaymentEvidenceRole | string): {
  label: string;
  tone: "success" | "warning" | "danger" | "info" | "neutral" | "primary";
} {
  switch (role) {
    case "DISBURSEMENT_BILL":
      return { label: "UNC chi tổng", tone: "primary" };
    case "PM_GROUP_SHEET":
      return { label: "Giấy ký nhận chung", tone: "warning" };
    case "PM_INDIVIDUAL_PROOF":
    default:
      return { label: "Bill phát lẻ (1-1)", tone: "success" };
  }
}

export function buildPayslipSignSheetUrl(payslipBatchId: string): string {
  return `/api/workday-payroll/payslips/${encodeURIComponent(payslipBatchId)}/sign-sheet`;
}

export function buildPayslipPrintUrl(payslipBatchId: string): string {
  return `/finance/workday-payroll/payslips/${encodeURIComponent(payslipBatchId)}/print`;
}

export function buildPaymentEvidencePreviewUrl(
  payslipBatchId: string,
  evidenceId: string,
): string {
  return `/api/workday-payroll/payslips/${encodeURIComponent(payslipBatchId)}/evidences/${encodeURIComponent(evidenceId)}/preview`;
}

export function formatProofProgressLabel(
  progress: BatchProofProgress | null | undefined,
): string {
  if (!progress) return "Đã có ảnh 0/0 · Đã đối chiếu 0/0";
  const denom = progress.total_pm_handover_rows;
  return `Đã có ảnh ${progress.uploaded_count}/${denom} · Đã đối chiếu ${progress.reviewed_count}/${denom}`;
}

export function isBatchNeedsAttention(batch: WorkdayPayslipBatch): boolean {
  if (batch.is_stale || batch.status === "REJECTED") return false;
  if (
    batch.status === "DRAFT" ||
    batch.status === "VALIDATED" ||
    batch.status === "PUBLISHED"
  ) {
    return true;
  }
  const p = batch.proof_progress;
  if (!p) return false;
  return (
    p.pending_proof_count > 0 ||
    p.pending_review_count > 0 ||
    p.needs_reupload_count > 0
  );
}

export type PayslipQueueFilterState = {
  onlyNeedsAction: boolean;
  batchKind: "ALL" | PayslipBatchKind;
  projectId: string;
  status: "" | WorkdayPayslipBatchStatus;
};

export function filterPayslipBatchesForQueue(
  batches: readonly WorkdayPayslipBatch[],
  filters: PayslipQueueFilterState,
): WorkdayPayslipBatch[] {
  return batches.filter((b) => {
    if (filters.onlyNeedsAction && !isBatchNeedsAttention(b)) return false;
    const kind: PayslipBatchKind = b.batch_kind === "WEEKLY" ? "WEEKLY" : "MONTHLY";
    if (filters.batchKind !== "ALL" && kind !== filters.batchKind) return false;
    if (filters.projectId && b.project_id !== filters.projectId) return false;
    if (filters.status && b.status !== filters.status) return false;
    return true;
  });
}

export function rotateLightboxDegrees(currentDeg: number): number {
  return ((Math.round(currentDeg / 90) * 90 + 90) % 360 + 360) % 360;
}

export function clampLightboxZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return 1;
  return Math.min(3, Math.max(0.5, Math.round(zoom * 100) / 100));
}

// ---------------------------------------------------------------------------
// Wave 3: Unified Ledger, Template 2.0, Deductions, Bank Order & Vendor UI
// ---------------------------------------------------------------------------

export const PAYROLL_DEDUCTION_TYPE_LABELS: Readonly<
  Record<PayrollDeductionItemType, string>
> = {
  UNIFORM: "Đồng phục",
  IC_CARD: "Thẻ IC / Thẻ ra vào",
  LOCKER_KEY: "Chìa khóa tủ",
  UNDER_3_DAYS_PENALTY: "Phạt dưới 3 công",
  LATE_EARLY: "Đi muộn / Về sớm",
  OTHER: "Khấu trừ khác",
};

export function deductionRoutingBadgeMeta(
  routingTarget: PayrollDeductionRoutingTarget | string,
): { label: string; tone: "primary" | "warning" } {
  if (routingTarget === "VENDOR_SETTLEMENT_DEDUCTION") {
    return { label: "Vendor (trừ bảng kê Vendor)", tone: "warning" };
  }
  return { label: "Nội bộ (trừ LCN)", tone: "primary" };
}

export function netDispositionBadgeMeta(
  disposition: PayrollNetDisposition | NegativeCarryoverDisposition | string | null | undefined,
): {
  label: string;
  tone: "success" | "warning" | "danger" | "info" | "neutral" | "primary";
} {
  switch (disposition) {
    case "NEGATIVE_CARRYOVER_NEXT":
    case "CARRYOVER_NEXT_PERIOD":
      return { label: "Gối kỳ sau", tone: "warning" };
    case "PM_RECOVERY":
      return { label: "Trừ QLDA", tone: "danger" };
    case "ZERO_SETTLED":
    case "SETTLED":
      return { label: "Đã tất toán", tone: "neutral" };
    case "PAYABLE":
    default:
      return { label: "Chi lương", tone: "success" };
  }
}

export function buildCanonicalTemplateV2Url(projectPayPeriodId: string): string {
  return `/api/workday-payroll/unified-ledger/template-v2?project_pay_period_id=${encodeURIComponent(projectPayPeriodId)}`;
}

export function buildBankPayoutOrderUrl(
  payslipBatchId: string,
  format: "xlsx" | "json" = "xlsx",
  includeVendor = false,
): string {
  const sp = new URLSearchParams();
  sp.set("format", format);
  if (includeVendor) sp.set("include_vendor", "true");
  return `/api/workday-payroll/payslips/${encodeURIComponent(payslipBatchId)}/bank-payout-order?${sp.toString()}`;
}

export function buildVendorSettlementUrl(
  projectPayPeriodId: string,
  format: "json" | "xlsx" = "json",
  payslipBatchId?: string | null,
): string {
  const sp = new URLSearchParams();
  sp.set("project_pay_period_id", projectPayPeriodId);
  sp.set("format", format);
  if (payslipBatchId) sp.set("payslip_batch_id", payslipBatchId);
  return `/api/workday-payroll/vendor-settlement?${sp.toString()}`;
}
