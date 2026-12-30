"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  Clock,
  ExternalLink,
  Headset,
  MessageSquare,
  Plug,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Sparkles,
  Tag as TagIcon,
  UserCheck,
  XCircle,
} from "lucide-react";

import { EmptyState } from "@/components/reporting/empty-state";
import { ErrorState } from "@/components/reporting/error-state";
import { StatusBadge, type BadgeTone } from "@/components/ui/badge";
import { Button, buttonClasses } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import {
  DATA_TABLE_CLASS,
  DATA_TABLE_HEAD_CLASS,
  DATA_TABLE_ROW_CLASS,
  DATA_TABLE_TD_CLASS,
  DATA_TABLE_TH_CLASS,
  DataTableContainer,
  RowActionCluster,
} from "@/components/ui/data-table";
import { FilterToolbar } from "@/components/ui/filter-toolbar";
import { FormDialog } from "@/components/ui/form-dialog";
import { useNotify } from "@/components/ui/notify-provider";
import { OffsetPager } from "@/components/ui/offset-pager";
import { PageHeader, PageShell } from "@/components/ui/page-shell";
import {
  REPORT_TABLE_CLASS,
  REPORT_TABLE_HEAD_CLASS,
  REPORT_TABLE_ROW_CLASS,
  REPORT_TABLE_TD_CLASS,
  REPORT_TABLE_TH_CLASS,
  ReportTableContainer,
} from "@/components/ui/report-table";
import { StatusBanner } from "@/components/ui/status-banner";
import { VnDateField } from "@/components/ui/vn-date-field";
import {
  CRM_SOURCE_CHANNELS,
  CRM_STAGES,
  CRM_STOP_CARE_REASON_CODES,
  CRM_STOP_CARE_REASON_LABELS,
  formatCrmAssignmentOriginLabel,
  formatCrmAttemptOutcomeLabel,
  type CrmAccess,
  type CrmAnalyticsSummary,
  type CrmBotChannelAccountRow,
  type CrmBotFbCampaignRow,
  type CrmBotPerformanceSummary,
  type CrmAttributionDisputeDecision,
  type CrmAttributionDisputeFilterStatus,
  type CrmAttributionDisputeItem,
  type CrmAttributionDisputeListResponse,
  type CrmAuditReturnedToWorkResult,
  type CrmBranchLeaderItem,
  type CrmBranchLeaderScopesResponse,
  type CrmCareCycleItem,
  type CrmCatalogs,
  type CrmCleanupStandardPoolResult,
  type CrmOffboardingOriginKind,
  type CrmPagination,
  type CrmPolicyAndPresets,
  type CrmPolicySettings,
  type CrmPoolCounts,
  type CrmReconcileItem,
  type CrmReconcileStatus,
  type CrmResolveAttributionDisputeResult,
  type CrmSourceChannel,
  type CrmStage,
  type CrmStopCareReasonCode,
  type CrmTag,
  type CrmTagColorKey,
  type ManageStopCareResult,
} from "@/lib/crm/crm-contract";
import { useOrgBranding } from "@/lib/appearance/branding-context";
import {
  CRM_ANALYTICS_DATE_PRESETS,
  computeCrmAnalyticsDatePreset,
  crmApiFetch,
  crmJsonRequest,
  formatCrmChatSenderVi,
  formatCrmIntakeStatusVi,
  formatCrmMatchNoteVi,
  formatHcmDateOnly,
  formatHcmDateTime,
  formatHcmDateTimeFull,
  formatHcmRelativeAge,
  getOffboardingOriginBadge,
  matchCrmAnalyticsDatePreset,
  newIdempotencyKey,
  type CrmAnalyticsDatePresetKey,
  type CrmLeadFreshnessTier,
} from "./crm-client-helpers";
import { disputeStatusBadge } from "./crm-dispute-dialog";
import styles from "./crm-management.module.css";
import {
  crmInboxErrorMessage,
  formatDurationVi,
  formatReclaimReasonLabel,
  type CrmChannelAccountItem,
  type CrmChannelKind,
  type CrmChannelRoutingMode,
  type CrmOmnichannelAnalytics,
} from "./crm-inbox-workspace";
import {
  isOverdueIso,
  toLocalDatetimeInputValue,
  vnLocalDatetimeToIso,
} from "./crm-quick-log-popover";
import type { CrmPageAccessProp } from "./crm-re-engagement-workspace";
import { CrmProjectFilterCombobox } from "./crm-project-filter-combobox";
import {
  CrmStaffFilterCombobox,
  sortCrmAssigneesVi,
} from "./crm-staff-filter-combobox";
import { CRM_TAG_COLOR_OPTIONS, CrmTagBadge } from "./crm-tag-badge";

// Inline Lucide SlidersHorizontal SVG so crm-inbox-workspace.test.mjs mock:lucide-react stays untouched.
function SlidersHorizontalIcon({ className }: { className?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      data-icon="SlidersHorizontal"
      className={className}
    >
      <path d="M10 5H3" />
      <path d="M12 19H3" />
      <path d="M14 3v4" />
      <path d="M16 17v4" />
      <path d="M21 12h-9" />
      <path d="M21 19h-5" />
      <path d="M21 5h-7" />
      <path d="M8 10v4" />
      <path d="M8 12H3" />
    </svg>
  );
}

export type CrmAnalyticsStaffRow = CrmAnalyticsSummary["by_mkt_staff"][number];

export type CrmAnalyticsMatrixScope = "TELESALE" | "ALL";

export function filterAnalyticsStaffMatrix(
  rows: readonly CrmAnalyticsStaffRow[],
  options: {
    scope: CrmAnalyticsMatrixScope;
    telesaleUserIds: ReadonlySet<string>;
  },
): {
  visibleRows: CrmAnalyticsStaffRow[];
  telesaleCount: number;
  allCount: number;
} {
  const allCount = rows.length;
  const telesaleRows = rows.filter(
    (row) => row.is_telesale === true || options.telesaleUserIds.has(row.app_user_id),
  );
  return {
    visibleRows:
      options.scope === "TELESALE" ? telesaleRows : [...rows],
    telesaleCount: telesaleRows.length,
    allCount,
  };
}

export function buildAgentQuickReportMetrics(
  row: CrmAnalyticsStaffRow,
  totalTeamAssigned: number,
): {
  assignedCount: number;
  firstContactedCount: number;
  uncontactedCount: number;
  firstContactRatePct: number;
  meaningfulTouchedCount: number;
  meaningfulRatePct: number;
  totalAttemptsCount: number;
  avgAttemptsPerContacted: number;
  scheduledAppointmentsCount: number;
  overdueOpenCount: number;
  convertedNewCount: number;
  convertedRecareCount: number;
  convertedTotalCount: number;
  conversionRatePct: number;
  shareOfAssignedPct: number;
} {
  const assignedCount = Math.max(0, row.assigned_cycle_count ?? 0);
  const firstContactedCount = Math.max(0, row.first_contacted_count ?? 0);
  const uncontactedCount = Math.max(0, assignedCount - firstContactedCount);
  const meaningfulTouchedCount = Math.max(0, row.meaningful_touched_count ?? 0);
  const totalAttemptsCount = Math.max(0, row.total_attempts_count ?? 0);
  const scheduledAppointmentsCount = Math.max(0, row.scheduled_appointments_count ?? 0);
  const overdueOpenCount = Math.max(0, row.overdue_open_count ?? 0);
  const convertedNewCount = Math.max(0, row.converted_new_lead_count ?? 0);
  const convertedRecareCount = Math.max(0, row.converted_recare_off_count ?? 0);
  const convertedTotalCount = Math.max(0, row.converted_count ?? 0);

  const pct = (num: number, den: number) =>
    den <= 0 ? 0 : Math.round((num / den) * 1000) / 10;

  return {
    assignedCount,
    firstContactedCount,
    uncontactedCount,
    firstContactRatePct: pct(firstContactedCount, assignedCount),
    meaningfulTouchedCount,
    meaningfulRatePct: pct(meaningfulTouchedCount, assignedCount),
    totalAttemptsCount,
    avgAttemptsPerContacted:
      firstContactedCount <= 0
        ? 0
        : Math.round((totalAttemptsCount / firstContactedCount) * 10) / 10,
    scheduledAppointmentsCount,
    overdueOpenCount,
    convertedNewCount,
    convertedRecareCount,
    convertedTotalCount,
    conversionRatePct:
      typeof row.conversion_rate_pct === "number" && Number.isFinite(row.conversion_rate_pct)
        ? row.conversion_rate_pct
        : pct(convertedTotalCount, assignedCount),
    shareOfAssignedPct: pct(assignedCount, Math.max(0, totalTeamAssigned)),
  };
}

function freshnessBadgeTone(tier: CrmLeadFreshnessTier): BadgeTone {
  switch (tier) {
    case "fresh":
      return "success";
    case "warm":
      return "info";
    case "aging":
      return "neutral";
    case "stale":
      return "warning";
  }
}

export type CrmManagementTab =
  | "queue"
  | "reconcile"
  | "analytics"
  | "settings"
  | "weights";

export type ManagementPoolView =
  | "COMMON_POOL"
  | "VENDOR_POOL"
  | "ASSIGNED"
  | "STOP_CARE";

export type CommonPoolFilterState = {
  source_channel: CrmSourceChannel | "";
  offboarding_origin_kind: CrmOffboardingOriginKind | "";
  project_id: string;
  industrial_park_id: string;
  min_off_days: string;
  only_with_phone: boolean;
  search: string;
};

export function isOffboardingSubfilterDisabled(
  sourceChannel: CrmSourceChannel | "",
): boolean {
  return sourceChannel !== "" && sourceChannel !== "OFFBOARDING";
}

export function hasActiveQueueFilters(
  poolView: ManagementPoolView,
  filters: {
    source_channel: CrmSourceChannel | "";
    offboarding_origin_kind: CrmOffboardingOriginKind | "";
    project_id: string;
    industrial_park_id: string;
    min_off_days: string;
    only_with_phone: boolean;
    assignee_id: string;
    only_stop_care_proposed: boolean;
    stop_care_reason: CrmStopCareReasonCode | "";
    stop_care_only_with_phone?: boolean;
    search: string;
    applied_search: string;
  },
): boolean {
  if (filters.search.trim() !== "" || filters.applied_search.trim() !== "") {
    return true;
  }
  if (poolView === "COMMON_POOL") {
    return (
      filters.source_channel !== "" ||
      filters.offboarding_origin_kind !== "" ||
      filters.project_id !== "" ||
      filters.industrial_park_id !== "" ||
      filters.min_off_days.trim() !== "" ||
      !filters.only_with_phone
    );
  }
  if (poolView === "VENDOR_POOL") {
    return (
      filters.project_id !== "" ||
      filters.industrial_park_id !== "" ||
      filters.min_off_days.trim() !== "" ||
      !filters.only_with_phone
    );
  }
  if (poolView === "ASSIGNED") {
    return filters.assignee_id !== "" || filters.only_stop_care_proposed;
  }
  return filters.stop_care_reason !== "" || Boolean(filters.stop_care_only_with_phone);
}

export function parseMinOffDaysInput(raw: string): number | null | "invalid" {
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 365) return "invalid";
  return parsed;
}

type CommonPoolBatchDispatchOptions = {
  filters: CommonPoolFilterState;
  claimCount: number;
  selectedCycleIds: readonly string[];
  idempotencyKey: string;
};

function buildCommonPoolBatchDispatchBody(
  options: CommonPoolBatchDispatchOptions & {
    action: "AUTO_DISPATCH_WEIGHTED" | "ASSIGN_TO_LAST_PROJECT_PM";
  },
): Record<string, unknown> {
  const disableOffboarding = isOffboardingSubfilterDisabled(
    options.filters.source_channel,
  );
  const minOffParsed = disableOffboarding
    ? null
    : parseMinOffDaysInput(options.filters.min_off_days);
  return {
    action: options.action,
    care_cycle_ids:
      options.selectedCycleIds.length > 0 ? [...options.selectedCycleIds] : null,
    claim_count: options.claimCount,
    pool_bucket: "GENERAL",
    source_channel: options.filters.source_channel || null,
    offboarding_origin_kind: disableOffboarding
      ? null
      : options.filters.offboarding_origin_kind || null,
    project_id: options.filters.project_id || null,
    industrial_park_id: options.filters.industrial_park_id || null,
    min_off_days: typeof minOffParsed === "number" ? minOffParsed : null,
    only_with_phone: options.filters.only_with_phone,
    search: options.filters.search.trim() || null,
    idempotency_key: options.idempotencyKey,
  };
}

export function buildVendorPoolBatchAssignBody(options: {
  targetAppUserId: string;
  claimCount: number;
  selectedCycleIds: readonly string[];
  projectId: string;
  industrialParkId: string;
  minOffDays: string;
  onlyWithPhone: boolean;
  search: string;
  idempotencyKey: string;
}): Record<string, unknown> {
  const minOffParsed = parseMinOffDaysInput(options.minOffDays);
  const hasSelected = options.selectedCycleIds.length > 0;
  return {
    action: "ASSIGN",
    care_cycle_ids: hasSelected ? [...options.selectedCycleIds] : null,
    target_app_user_id: options.targetAppUserId,
    claim_count: hasSelected ? null : options.claimCount,
    pool_bucket: "VENDOR_OFFBOARDING",
    source_channel: null,
    offboarding_origin_kind: "VENDOR",
    project_id: options.projectId || null,
    industrial_park_id: options.industrialParkId || null,
    min_off_days: typeof minOffParsed === "number" ? minOffParsed : null,
    only_with_phone: options.onlyWithPhone,
    search: options.search.trim() || null,
    idempotency_key: options.idempotencyKey,
  };
}

export function buildCommonPoolAutoDispatchBody(
  options: CommonPoolBatchDispatchOptions,
): Record<string, unknown> {
  return buildCommonPoolBatchDispatchBody({
    action: "AUTO_DISPATCH_WEIGHTED",
    ...options,
  });
}

export function buildCommonPoolAssignLastProjectPmBody(
  options: CommonPoolBatchDispatchOptions,
): Record<string, unknown> {
  return buildCommonPoolBatchDispatchBody({
    action: "ASSIGN_TO_LAST_PROJECT_PM",
    ...options,
  });
}

export function buildCleanupStandardPoolBody(options: {
  filters: Omit<CommonPoolFilterState, "only_with_phone">;
  dryRun: boolean;
  dispatchResidualToTelesale: boolean;
  archiveNoPhone: boolean;
  batchLimit?: number;
  idempotencyKey?: string | null;
}): Record<string, unknown> {
  const disableOffboarding = isOffboardingSubfilterDisabled(
    options.filters.source_channel,
  );
  const minOffParsed = disableOffboarding
    ? null
    : parseMinOffDaysInput(options.filters.min_off_days);
  return {
    dry_run: options.dryRun,
    dispatch_residual_to_telesale: options.dispatchResidualToTelesale,
    archive_no_phone: options.archiveNoPhone,
    batch_limit: options.batchLimit ?? 500,
    idempotency_key: options.idempotencyKey ?? null,
    pool_bucket: "GENERAL",
    source_channel: options.filters.source_channel || null,
    offboarding_origin_kind: disableOffboarding
      ? null
      : options.filters.offboarding_origin_kind || null,
    project_id: options.filters.project_id || null,
    industrial_park_id: options.filters.industrial_park_id || null,
    min_off_days: typeof minOffParsed === "number" ? minOffParsed : null,
    search: options.filters.search.trim() || null,
  };
}

export function buildMoveToStopCareBody(options: {
  careCycleIds: readonly string[];
  reasonCode: CrmStopCareReasonCode | "" | null;
  note: string | null | undefined;
  idempotencyKey: string;
}): Record<string, unknown> {
  const trimmedNote = options.note?.trim() ?? "";
  return {
    action: "MOVE_TO_STOP_CARE",
    care_cycle_ids: [...options.careCycleIds],
    reason_code: options.reasonCode || null,
    note: trimmedNote.length > 0 ? trimmedNote : null,
    idempotency_key: options.idempotencyKey,
  };
}

export function buildManagerRecallToPoolBody(options: {
  mode: "SELECTED" | "ASSIGNEE";
  careCycleIds?: readonly string[];
  assigneeUserId?: string | null;
  reason: string;
  idempotencyKey: string;
}): Record<string, unknown> {
  const trimmedReason = options.reason.trim();
  if (options.mode === "ASSIGNEE") {
    return {
      action: "RECALL_TO_POOL",
      care_cycle_ids: [],
      target_app_user_id: options.assigneeUserId ?? null,
      reason: trimmedReason,
      idempotency_key: options.idempotencyKey,
    };
  }
  return {
    action: "RECALL_TO_POOL",
    care_cycle_ids: [...(options.careCycleIds ?? [])],
    target_app_user_id: null,
    reason: trimmedReason,
    idempotency_key: options.idempotencyKey,
  };
}

export type CrmPhase4PolicyFields = {
  auto_assign_offboarding_to_recruiter: boolean;
  recruiter_offboarding_priority_days: number;
  auto_assign_web_lead_to_pm: boolean;
  web_lead_pm_priority_days: number;
  auto_weighted_dispatch_enabled: boolean;
  auto_assign_vendor_offboarding_to_pm: boolean;
  vendor_offboarding_pm_priority_days: number;
  vendor_offboarding_pm_daily_cap: number;
  auto_assign_ads_lead_to_telesale: boolean;
};

export type CrmDispatchWeightItem = {
  app_user_id: string;
  employee_code: string | null;
  display_name: string;
  department_name: string | null;
  branch_ids?: string[];
  branch_names?: string[];
  allocation_weight: number;
  auto_dispatch_enabled: boolean;
  is_telesale?: boolean;
  has_base_crm_role?: boolean;
  max_open_assigned: number | null;
  weight_source: string;
  note: string | null;
  version: number;
  open_assigned_count: number;
  overdue_open_count: number;
  assigned_last_7d_count: number;
  converted_last_7d_count: number;
};

export function formatBranchLeaderScopeBadge(
  branches: ReadonlyArray<{ branch_code?: string; display_name: string }>,
): string {
  if (!branches || branches.length === 0) return "CRM Leader (theo chi nhánh)";
  if (branches.length <= 2) {
    return `CRM Leader · ${branches.map((b) => b.display_name).join(", ")}`;
  }
  return `CRM Leader · ${branches.length} chi nhánh`;
}

export type CrmDispatchWeightsPayload = {
  items: CrmDispatchWeightItem[];
  can_edit_weights: boolean;
  can_manage_telesale?: boolean;
  auto_weighted_dispatch_enabled: boolean;
  auto_assign_ads_lead_to_telesale?: boolean;
  active_telesale_count?: number;
};

export type WeightRowDraft = {
  allocation_weight: string;
  auto_dispatch_enabled: boolean;
  is_telesale?: boolean;
  max_open_assigned: string;
};

const WEIGHTS_TELESALE_ONLY_STORAGE_KEY = "hrp_crm_weights_telesale_only_v1";
const WEIGHTS_TELESALE_ONLY_EVENT = "hrp:crm-weights-telesale-only-change";

function readWeightsTelesaleOnly(): boolean {
  try {
    if (typeof window === "undefined" || !window.localStorage) return false;
    return window.localStorage.getItem(WEIGHTS_TELESALE_ONLY_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function writeWeightsTelesaleOnly(enabled: boolean): void {
  try {
    if (typeof window === "undefined" || !window.localStorage) return;
    if (enabled) {
      window.localStorage.setItem(WEIGHTS_TELESALE_ONLY_STORAGE_KEY, "1");
    } else {
      window.localStorage.removeItem(WEIGHTS_TELESALE_ONLY_STORAGE_KEY);
    }
    window.dispatchEvent(new Event(WEIGHTS_TELESALE_ONLY_EVENT));
  } catch {
    // Ignore storage access errors
  }
}

function subscribeWeightsTelesaleOnly(onStoreChange: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const handleSync = () => onStoreChange();
  const handleStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === WEIGHTS_TELESALE_ONLY_STORAGE_KEY) {
      onStoreChange();
    }
  };
  window.addEventListener(WEIGHTS_TELESALE_ONLY_EVENT, handleSync);
  window.addEventListener("storage", handleStorage);
  return () => {
    window.removeEventListener(WEIGHTS_TELESALE_ONLY_EVENT, handleSync);
    window.removeEventListener("storage", handleStorage);
  };
}

function getServerWeightsTelesaleOnly(): boolean {
  return false;
}

export const WEIGHTS_PAGE_SIZE = 10;
export const WEIGHTS_UNASSIGNED_DEPT_VALUE = "__UNASSIGNED__";

function buildWeightDraftMap(
  items: readonly CrmDispatchWeightItem[],
): Record<string, WeightRowDraft> {
  const next: Record<string, WeightRowDraft> = {};
  for (const item of items) {
    next[item.app_user_id] = {
      allocation_weight: String(item.allocation_weight),
      auto_dispatch_enabled: item.auto_dispatch_enabled,
      is_telesale: Boolean(item.is_telesale),
      max_open_assigned:
        item.max_open_assigned === null ? "" : String(item.max_open_assigned),
    };
  }
  return next;
}

export function parseAllocationWeightInput(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 10) return null;
  return Math.round(parsed * 100) / 100;
}

export function isWeightDraftDirty(
  item: Pick<
    CrmDispatchWeightItem,
    "allocation_weight" | "auto_dispatch_enabled" | "max_open_assigned" | "is_telesale"
  >,
  draft: WeightRowDraft | undefined,
): boolean {
  if (!draft) return false;
  if (draft.auto_dispatch_enabled !== item.auto_dispatch_enabled) return true;
  if (
    draft.is_telesale !== undefined &&
    draft.is_telesale !== Boolean(item.is_telesale)
  ) {
    return true;
  }
  const parsedWeight = parseAllocationWeightInput(draft.allocation_weight);
  if (parsedWeight === null || parsedWeight !== item.allocation_weight) {
    return true;
  }
  const savedCapStr =
    item.max_open_assigned === null ? "" : String(item.max_open_assigned);
  const draftCapTrimmed = draft.max_open_assigned.trim();
  if (draftCapTrimmed !== savedCapStr) {
    const parsedCap = Number(draftCapTrimmed);
    if (
      draftCapTrimmed === "" ||
      !Number.isInteger(parsedCap) ||
      parsedCap !== item.max_open_assigned
    ) {
      return true;
    }
  }
  return false;
}

export function extractWeightDepartmentOptions(
  items: readonly CrmDispatchWeightItem[],
): { departments: string[]; hasUnassigned: boolean } {
  const deptSet = new Set<string>();
  let hasUnassigned = false;
  for (const item of items) {
    const dept = item.department_name?.trim() ?? "";
    if (dept) {
      deptSet.add(dept);
    } else {
      hasUnassigned = true;
    }
  }
  return {
    departments: Array.from(deptSet).sort((a, b) => a.localeCompare(b, "vi")),
    hasUnassigned,
  };
}

function normalizeViSearchText(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "d")
    .toLowerCase();
}

export function filterAndPaginateWeights(
  items: readonly CrmDispatchWeightItem[],
  options: {
    search: string;
    department: string;
    onlyEnabled: boolean;
    onlyTelesale?: boolean;
    page: number;
    pageSize?: number;
  },
): {
  filteredItems: CrmDispatchWeightItem[];
  pageItems: CrmDispatchWeightItem[];
  page: number;
  pageCount: number;
  total: number;
} {
  const q = options.search.trim().toLocaleLowerCase("vi");
  const qAscii = normalizeViSearchText(options.search.trim());
  const deptFilter = options.department;
  const pageSize = Math.max(1, options.pageSize ?? WEIGHTS_PAGE_SIZE);

  const filteredItems = sortCrmAssigneesVi(
    items.filter((item) => {
      if (options.onlyTelesale && !item.is_telesale) {
        return false;
      }
      if (options.onlyEnabled && !item.auto_dispatch_enabled) {
        return false;
      }
      const itemDept = item.department_name?.trim() ?? "";
      if (deptFilter === WEIGHTS_UNASSIGNED_DEPT_VALUE) {
        if (itemDept !== "") return false;
      } else if (deptFilter !== "") {
        if (itemDept !== deptFilter) return false;
      }
      if (!q) return true;
      const code = item.employee_code ?? "";
      return (
        item.display_name.toLocaleLowerCase("vi").includes(q) ||
        code.toLocaleLowerCase("vi").includes(q) ||
        itemDept.toLocaleLowerCase("vi").includes(q) ||
        normalizeViSearchText(item.display_name).includes(qAscii) ||
        normalizeViSearchText(code).includes(qAscii) ||
        normalizeViSearchText(itemDept).includes(qAscii)
      );
    }),
  );

  const total = filteredItems.length;
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.min(Math.max(1, Math.trunc(options.page) || 1), pageCount);
  const start = (safePage - 1) * pageSize;
  return {
    filteredItems,
    pageItems: filteredItems.slice(start, start + pageSize),
    page: safePage,
    pageCount,
    total,
  };
}

export function resolveManagementVisibleTabs(
  access: Pick<
    CrmPageAccessProp,
    "canManageCrm" | "canViewBodAnalytics" | "canResolveDisputes"
  >,
): ReadonlyArray<{ key: CrmManagementTab; label: string }> {
  const canResolveDisputes = Boolean(
    access.canManageCrm || access.canResolveDisputes,
  );
  if (!access.canManageCrm) {
    if (canResolveDisputes) {
      const delegatedTabs: Array<{ key: CrmManagementTab; label: string }> = [
        { key: "reconcile", label: "Đối soát & Khiếu nại" },
      ];
      if (access.canViewBodAnalytics) {
        delegatedTabs.push(
          { key: "weights", label: "Trọng số chia Lead" },
          { key: "analytics", label: "Báo cáo hiệu suất" },
        );
      }
      return delegatedTabs;
    }
    return [
      { key: "weights", label: "Trọng số chia Lead" },
      { key: "analytics", label: "Báo cáo hiệu suất" },
    ];
  }
  const list: Array<{ key: CrmManagementTab; label: string }> = [
    { key: "queue", label: "Điều phối Kho Lead" },
    { key: "reconcile", label: "Đối soát & Khiếu nại" },
  ];
  if (access.canViewBodAnalytics) {
    list.push({ key: "analytics", label: "Báo cáo hiệu suất" });
  }
  list.push({ key: "settings", label: "Cấu hình & Đội Telesale" });
  return list;
}

type LeadsListPayload = {
  items: CrmCareCycleItem[];
  pagination: CrmPagination;
  pool_counts?: Partial<CrmPoolCounts>;
};

type ReconcileListPayload = {
  items: CrmReconcileItem[];
  pagination: CrmPagination;
};

type AssignMutationPayload = {
  action: string;
  affected_count: number;
  affected_cycle_ids: string[];
  skipped_cycle_ids: string[];
  dispatched_count?: number;
  skipped_count?: number;
  skipped_no_pm_count?: number;
};

const SOURCE_CHANNEL_LABELS: Readonly<Record<CrmSourceChannel, string>> = {
  MANUAL: "Nhập tay",
  WEB_PORTAL: "Web việc làm",
  ZALO_OA: "Zalo OA",
  FACEBOOK: "Fanpage",
  OFFBOARDING: "NLĐ cũ nghỉ",
  OTHER: "Nguồn khác",
};

const POOL_SOURCE_FILTER_OPTIONS: ReadonlyArray<{
  value: CrmSourceChannel | "";
  label: string;
}> = [
  { value: "", label: "Tất cả nguồn kênh" },
  { value: "WEB_PORTAL", label: "Web việc làm" },
  { value: "ZALO_OA", label: "Zalo OA" },
  { value: "FACEBOOK", label: "Fanpage" },
  { value: "OFFBOARDING", label: "NLĐ cũ nghỉ" },
  { value: "MANUAL", label: "Nhập tay" },
];

const POOL_ORIGIN_FILTER_OPTIONS: ReadonlyArray<{
  value: CrmOffboardingOriginKind | "";
  label: string;
}> = [
  { value: "", label: "Tất cả nguồn nội bộ" },
  { value: "HRP_DIRECT", label: "trực tiếp" },
  { value: "HRP_CTV", label: "Cộng tác viên (CTV)" },
];

const STAGE_LABELS: Readonly<Record<CrmStage, string>> = {
  NEW: "Mới tiếp nhận",
  CONTACTING: "Đang chăm sóc",
  INTERVIEW_SCHEDULED: "Hẹn phỏng vấn",
  PENDING_INTAKE: "Chờ dự án tiếp nhận",
  CONVERTED: "Đã chuyển đổi",
  CLOSED_NO_CONVERT: "Đóng không chuyển đổi",
};

const DISPUTE_STATUS_OPTIONS: ReadonlyArray<{
  value: CrmAttributionDisputeFilterStatus;
  label: string;
}> = [
  { value: "OPEN", label: "Đang chờ duyệt" },
  { value: "ALL", label: "Tất cả" },
  { value: "APPROVED_FOR_CLAIMANT", label: "Đã chấp nhận" },
  { value: "REJECTED", label: "Đã bác" },
];

const DISPUTE_PAGE_SIZE = 20;

const RECONCILE_STATUS_OPTIONS: ReadonlyArray<{
  value: CrmReconcileStatus;
  label: string;
}> = [
  { value: "PENDING_RECONCILE", label: "Chờ đối soát" },
  { value: "CONFIRMED", label: "Đã duyệt ghi công" },
  { value: "REJECTED", label: "Đã từ chối" },
  { value: "ALL", label: "Tất cả" },
];

export const QUEUE_PAGE_SIZE_OPTIONS = [20, 50, 100] as const;
export type QueuePageSize = (typeof QUEUE_PAGE_SIZE_OPTIONS)[number];
const QUEUE_PAGE_SIZE: QueuePageSize = 20;
export const CRM_LEGACY_COMMON_POOL_ACTIONS_ENABLED = false;

export function normalizeQueuePageSize(
  raw: number | string | null | undefined,
): QueuePageSize {
  const parsed = typeof raw === "string" ? Number.parseInt(raw, 10) : raw;
  if (parsed === 50) return 50;
  if (parsed === 100) return 100;
  return 20;
}

const RECONCILE_PAGE_SIZE = 20;

function reconcileStatusBadge(status: string): { label: string; tone: BadgeTone } {
  switch (status) {
    case "PENDING_RECONCILE":
      return { label: "Chờ đối soát", tone: "warning" };
    case "CONFIRMED":
      return { label: "Đã xác nhận", tone: "success" };
    case "WAITING_ENTRY":
      return { label: "Chờ QLDA xác nhận", tone: "info" };
    case "REJECTED":
      return { label: "Từ chối", tone: "danger" };
    default:
      return { label: status, tone: "neutral" };
  }
}

export function resolveChannelTokenHealth(
  ch: Pick<
    CrmChannelAccountItem,
    "has_access_token" | "token_expires_at" | "last_refresh_error"
  >,
  nowMs = Date.now(),
): { tone: BadgeTone; label: string; detail: string | null } {
  if (ch.last_refresh_error) {
    return {
      tone: "danger",
      label: "Lỗi gia hạn kết nối",
      detail: ch.last_refresh_error,
    };
  }
  if (ch.has_access_token !== true) {
    return {
      tone: "warning",
      label: "Chưa cấu hình khóa kết nối",
      detail: null,
    };
  }
  if (ch.token_expires_at) {
    const expMs = Date.parse(ch.token_expires_at);
    if (Number.isFinite(expMs)) {
      const diffMs = expMs - nowMs;
      if (diffMs <= 0) {
        return {
          tone: "danger",
          label: "Khóa kết nối đã hết hạn",
          detail: `Hết hạn lúc ${formatHcmDateTime(ch.token_expires_at)}`,
        };
      }
      if (diffMs <= 4 * 3_600_000) {
        const minsLeft = Math.max(1, Math.ceil(diffMs / 60_000));
        return {
          tone: "warning",
          label: `Sắp hết hạn (còn ${minsLeft}p)`,
          detail: `Hạn: ${formatHcmDateTime(ch.token_expires_at)}`,
        };
      }
      const hoursLeft = Math.floor(diffMs / 3_600_000);
      return {
        tone: "success",
        label: `Kết nối tốt (còn ~${hoursLeft}h)`,
        detail: `Hạn: ${formatHcmDateTime(ch.token_expires_at)}`,
      };
    }
  }
  return {
    tone: "success",
    label: "Đã lưu khóa mã hóa",
    detail: null,
  };
}

export function CrmBotPerformanceSection({
  botPerformance,
  botByChannelAccount,
  botByFbCampaign,
}: {
  botPerformance: CrmBotPerformanceSummary | null | undefined;
  botByChannelAccount: CrmBotChannelAccountRow[] | null | undefined;
  botByFbCampaign: CrmBotFbCampaignRow[] | null | undefined;
}) {
  const channels = botByChannelAccount ?? [];
  const campaigns = botByFbCampaign ?? [];
  if (!botPerformance && channels.length === 0 && campaigns.length === 0) {
    return null;
  }

  const perf = botPerformance;
  const formAndComment =
    (perf?.lead_form_count ?? 0) + (perf?.comment_count ?? 0);

  return (
    <section
      aria-label="Hiệu suất Bot và Nguồn Tự động"
      data-testid="crm-bot-performance-section"
      className="space-y-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="inline-flex items-center gap-2 text-sm font-bold text-[var(--navy)]">
          <Sparkles className="h-4 w-4 text-primary" aria-hidden="true" />
          <span>Hiệu suất Bot &amp; Nguồn Tự động (FB / Zalo OA)</span>
        </h3>
        <span className="text-xs text-muted">
          {perf?.latest_captured_at
            ? `Lead gần nhất: ${formatHcmDateTime(perf.latest_captured_at)}`
            : "Chưa có số đổ về trong kỳ"}
        </span>
      </div>

      {perf ? (
        <div className={styles.kpiGrid}>
          <div className={styles.kpiCard} data-testid="bot-kpi-total">
            <span className={styles.kpiLabel}>Tổng lượt Bot đổ về</span>
            <span className={styles.kpiValue}>{perf.total_captures}</span>
            <span className={styles.kpiSub}>
              {perf.new_cycles_count} chu kỳ mới · {perf.reengaged_cycles_count} tái tương tác
            </span>
          </div>

          <div className={styles.kpiCard} data-testid="bot-kpi-sources">
            <span className={styles.kpiLabel}>Phân loại nguồn Bot</span>
            <span className={styles.kpiValue}>
              FB: {perf.facebook_captures} · Zalo: {perf.zalo_oa_captures}
            </span>
            <span className={styles.kpiSub}>
              QC Messenger: {perf.click_to_messenger_count} · Inbox tự nhiên:{" "}
              {perf.organic_inbox_count} · Form/BL: {formAndComment}
            </span>
          </div>

          <div className={styles.kpiCard} data-testid="bot-kpi-funnel">
            <span className={styles.kpiLabel}>Đã gọi / Lịch hẹn (từ Bot)</span>
            <span className={styles.kpiValue}>
              {perf.first_contacted_count} / {perf.unique_cycles_count}
            </span>
            <span className={styles.kpiSub}>
              {perf.scheduled_appointments_count} lịch hẹn · Ads FULL:{" "}
              {perf.full_ads_metadata_count}
            </span>
          </div>

          <div
            className={`${styles.kpiCard} ${styles.kpiCardHighlight}`}
            data-testid="bot-kpi-converted"
          >
            <span className={styles.kpiLabel}>Chốt nhận việc từ Bot</span>
            <span className={styles.kpiValue}>
              {perf.converted_count} ({perf.conversion_rate_pct}%)
            </span>
            <span className={styles.kpiSub}>
              Trên {perf.unique_cycles_count} hồ sơ Lead Bot trong kỳ
            </span>
          </div>
        </div>
      ) : null}

      {channels.length > 0 ? (
        <div data-testid="crm-bot-channel-health-table">
          <Card>
            <CardHeader
              title="Sức khỏe từng Fanpage & Zalo OA"
              description="Bao gồm cả các Page/OA đang bật nhưng chưa có Lead trong kỳ để dễ phát hiện kênh im ắng."
            />
          <ReportTableContainer>
            <table className={REPORT_TABLE_CLASS}>
              <thead className={REPORT_TABLE_HEAD_CLASS}>
                <tr>
                  <th className={REPORT_TABLE_TH_CLASS}>Fanpage / Zalo OA</th>
                  <th className={REPORT_TABLE_TH_CLASS}>Trạng thái đổ số</th>
                  <th className={`${REPORT_TABLE_TH_CLASS} text-right`}>
                    Lượt đổ / Mới
                  </th>
                  <th className={`${REPORT_TABLE_TH_CLASS} text-right`}>
                    QC / Tự nhiên
                  </th>
                  <th className={`${REPORT_TABLE_TH_CLASS} text-right`}>
                    Ads FULL
                  </th>
                  <th className={`${REPORT_TABLE_TH_CLASS} text-right`}>
                    Đã gọi / Chốt (%)
                  </th>
                  <th className={`${REPORT_TABLE_TH_CLASS} text-right`}>
                    Lead gần nhất
                  </th>
                </tr>
              </thead>
              <tbody>
                {channels.map((ch) => {
                  const statusInfo: { label: string; tone: BadgeTone } =
                    ch.capture_count > 0
                      ? { label: "Đang đổ số", tone: "success" }
                      : ch.latest_captured_at
                        ? { label: "Im ắng", tone: "warning" }
                        : { label: "Chưa có số", tone: "neutral" };
                  const adsTotal =
                    ch.click_to_messenger_count + ch.lead_form_count;
                  return (
                    <tr
                      key={ch.channel_account_id}
                      className={REPORT_TABLE_ROW_CLASS}
                    >
                      <td className={REPORT_TABLE_TD_CLASS}>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <StatusBadge
                            tone={ch.channel_kind === "ZALO_OA" ? "info" : "primary"}
                          >
                            {ch.channel_kind === "ZALO_OA" ? "Zalo OA" : "FB"}
                          </StatusBadge>
                          <span className="font-medium text-[var(--navy)]">
                            {ch.channel_name}
                          </span>
                          {ch.branch_code || ch.branch_name ? (
                            <span className="text-xs text-muted">
                              ({ch.branch_code ?? ch.branch_name})
                            </span>
                          ) : null}
                        </div>
                      </td>
                      <td className={REPORT_TABLE_TD_CLASS}>
                        <StatusBadge tone={statusInfo.tone} dot>
                          {statusInfo.label}
                        </StatusBadge>
                      </td>
                      <td
                        className={`${REPORT_TABLE_TD_CLASS} text-right ${styles.tabNums}`}
                      >
                        <strong className="text-foreground">
                          {ch.capture_count}
                        </strong>{" "}
                        / {ch.new_cycles_count}
                      </td>
                      <td
                        className={`${REPORT_TABLE_TD_CLASS} text-right ${styles.tabNums}`}
                      >
                        {adsTotal} / {ch.organic_inbox_count}
                      </td>
                      <td
                        className={`${REPORT_TABLE_TD_CLASS} text-right ${styles.tabNums}`}
                      >
                        {ch.full_ads_metadata_count}
                      </td>
                      <td
                        className={`${REPORT_TABLE_TD_CLASS} text-right ${styles.tabNums}`}
                      >
                        {ch.first_contacted_count} / {ch.converted_count} (
                        {ch.conversion_rate_pct}%)
                      </td>
                      <td
                        className={`${REPORT_TABLE_TD_CLASS} text-right text-xs text-muted ${styles.tabNums}`}
                      >
                        {ch.latest_captured_at
                          ? formatHcmDateTime(ch.latest_captured_at)
                          : "—"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </ReportTableContainer>
          </Card>
        </div>
      ) : null}

      <div data-testid="crm-bot-fb-campaigns-table">
        <Card>
          <CardHeader
            title="Hiệu quả theo Quảng cáo Facebook (FB Ads)"
            description="Số liệu Lead quảng cáo Click-to-Messenger & Lead Form theo nhóm/mẫu quảng cáo."
          />
        {campaigns.length === 0 ? (
          <p className="px-4 pb-4 text-sm text-muted">
            Chưa có dữ liệu Quảng cáo Facebook trong kỳ.
          </p>
        ) : (
          <ReportTableContainer>
            <table className={REPORT_TABLE_CLASS}>
              <thead className={REPORT_TABLE_HEAD_CLASS}>
                <tr>
                  <th className={REPORT_TABLE_TH_CLASS}>
                    Nhóm / Mẫu Quảng cáo
                  </th>
                  <th className={`${REPORT_TABLE_TH_CLASS} text-right`}>
                    Lượt đổ / Hồ sơ
                  </th>
                  <th className={`${REPORT_TABLE_TH_CLASS} text-right`}>
                    Đã gọi
                  </th>
                  <th className={`${REPORT_TABLE_TH_CLASS} text-right`}>
                    Lịch hẹn
                  </th>
                  <th className={`${REPORT_TABLE_TH_CLASS} text-right`}>
                    Chốt (%)
                  </th>
                  <th className={`${REPORT_TABLE_TH_CLASS} text-right`}>
                    Lead gần nhất
                  </th>
                </tr>
              </thead>
              <tbody>
                {campaigns.map((camp) => (
                  <tr
                    key={camp.campaign_label}
                    className={REPORT_TABLE_ROW_CLASS}
                  >
                    <td className={REPORT_TABLE_TD_CLASS}>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-medium text-[var(--navy)]">
                          {camp.campaign_label}
                        </span>
                        <StatusBadge
                          tone={
                            camp.metadata_confidence === "FULL"
                              ? "success"
                              : camp.metadata_confidence === "ID_ONLY"
                                ? "warning"
                                : "neutral"
                          }
                        >
                          {camp.metadata_confidence === "FULL"
                            ? "FULL"
                            : camp.metadata_confidence === "ID_ONLY"
                              ? "Chỉ có ID"
                              : "Khác"}
                        </StatusBadge>
                      </div>
                      {camp.adset_name || camp.ad_name ? (
                        <div className="text-xs text-muted">
                          {[camp.adset_name, camp.ad_name]
                            .filter(Boolean)
                            .join(" · ")}
                        </div>
                      ) : null}
                    </td>
                    <td
                      className={`${REPORT_TABLE_TD_CLASS} text-right ${styles.tabNums}`}
                    >
                      <strong className="text-foreground">
                        {camp.capture_count}
                      </strong>{" "}
                      / {camp.unique_cycles_count}
                    </td>
                    <td
                      className={`${REPORT_TABLE_TD_CLASS} text-right ${styles.tabNums}`}
                    >
                      {camp.first_contacted_count}
                    </td>
                    <td
                      className={`${REPORT_TABLE_TD_CLASS} text-right ${styles.tabNums}`}
                    >
                      {camp.scheduled_appointments_count}
                    </td>
                    <td
                      className={`${REPORT_TABLE_TD_CLASS} text-right ${styles.tabNums}`}
                    >
                      {camp.converted_count} ({camp.conversion_rate_pct}%)
                    </td>
                    <td
                      className={`${REPORT_TABLE_TD_CLASS} text-right text-xs text-muted ${styles.tabNums}`}
                    >
                      {camp.latest_captured_at
                        ? formatHcmDateTime(camp.latest_captured_at)
                        : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ReportTableContainer>
        )}
        </Card>
      </div>
    </section>
  );
}

export function CrmOmnichannelAnalyticsStrip({
  omnichannel,
}: {
  omnichannel: CrmOmnichannelAnalytics | null | undefined;
}) {
  if (!omnichannel) return null;
  const captureRatePct =
    omnichannel.total_conversations > 0
      ? Math.round(
          (omnichannel.phone_captured_count / omnichannel.total_conversations) *
            1000,
        ) / 10
      : 0;

  return (
    <section
      aria-label="Hiệu suất Hộp thư Đa kênh"
      data-testid="crm-omnichannel-analytics-strip"
      className="space-y-2.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="inline-flex items-center gap-2 text-sm font-bold text-[var(--navy)]">
          <MessageSquare className="h-4 w-4 text-primary" aria-hidden="true" />
          <span>Hiệu suất Hộp thư Đa kênh</span>
        </h3>
        <span className="text-xs text-muted">
          Zalo OA &amp; Facebook Fanpage · Số liệu tổng hợp
        </span>
      </div>

      <div className={styles.kpiGrid}>
        <div className={styles.kpiCard} data-testid="omni-kpi-total">
          <span className={styles.kpiLabel}>Tổng hội thoại OA/FB</span>
          <span className={styles.kpiValue}>{omnichannel.total_conversations}</span>
          <span className={styles.kpiSub}>
            Zalo OA: {omnichannel.zalo_conversations} · Facebook:{" "}
            {omnichannel.facebook_conversations}
          </span>
        </div>

        <div className={styles.kpiCard} data-testid="omni-kpi-captured">
          <span className={styles.kpiLabel}>Đã thu SĐT qua chat</span>
          <span className={styles.kpiValue}>{omnichannel.phone_captured_count}</span>
          <span className={styles.kpiSub}>
            Tỷ lệ thu SĐT: {captureRatePct}%
          </span>
        </div>

        <div
          className={styles.kpiCard}
          data-testid="omni-kpi-sla"
          style={
            omnichannel.sla_breached_open_count > 0
              ? {
                  borderColor: "color-mix(in srgb, #e11d48 40%, var(--border))",
                  backgroundColor: "color-mix(in srgb, #e11d48 6%, var(--surface))",
                }
              : undefined
          }
        >
          <span className={styles.kpiLabel}>Quá hạn phản hồi &gt; 10 phút</span>
          <span
            className={styles.kpiValue}
            style={
              omnichannel.sla_breached_open_count > 0
                ? { color: "#be123c" }
                : undefined
            }
          >
            {omnichannel.sla_breached_open_count}
          </span>
          <span className={styles.kpiSub}>Hội thoại đang mở quá hạn phản hồi</span>
        </div>

        <div
          className={`${styles.kpiCard} ${styles.kpiCardHighlight}`}
          data-testid="omni-kpi-frt"
        >
          <span className={styles.kpiLabel}>Phản hồi lần đầu TB</span>
          <span className={styles.kpiValue}>
            {formatDurationVi(omnichannel.avg_first_response_seconds)}
          </span>
          <span className={styles.kpiSub}>Tính từ lúc tạo hội thoại</span>
        </div>
      </div>
    </section>
  );
}

export function CrmManagementWorkspace({
  access,
  initialTab,
  focusWeights = false,
  initialPoolView = "COMMON_POOL",
  initialPoolSourceChannel = "",
  initialPoolCounts,
  initialWeightsData,
  initialPolicyData,
  initialFullAccess,
  initialBranchLeaderData,
  initialQueueItems,
  initialSelectedCycleIds,
  initialQueueAssigneeFilter = "",
  initialRecallDialogMode = null,
  initialStopCareDialogMode = null,
  initialCleanupDialogOpen = false,
  initialCleanupPreview = null,
  initialReconcileItems,
  initialDisputes,
  initialCatalogs,
  initialTags,
}: {
  access: CrmPageAccessProp;
  initialTab: CrmManagementTab | string;
  focusWeights?: boolean;
  initialPoolView?: ManagementPoolView;
  initialPoolSourceChannel?: CrmSourceChannel | "";
  initialPoolCounts?: Partial<CrmPoolCounts> | null;
  initialWeightsData?: CrmDispatchWeightsPayload | null;
  initialPolicyData?: (CrmPolicySettings & Partial<CrmPhase4PolicyFields>) | null;
  initialFullAccess?: CrmAccess | null;
  initialBranchLeaderData?: CrmBranchLeaderScopesResponse | null;
  initialQueueItems?: CrmCareCycleItem[];
  initialSelectedCycleIds?: string[];
  initialQueueAssigneeFilter?: string;
  initialRecallDialogMode?: "SELECTED" | "ASSIGNEE" | null;
  initialStopCareDialogMode?: "COMMON_POOL" | "ASSIGNED" | null;
  initialCleanupDialogOpen?: boolean;
  initialCleanupPreview?: CrmCleanupStandardPoolResult | null;
  initialReconcileItems?: CrmReconcileItem[];
  initialDisputes?: CrmAttributionDisputeItem[];
  initialCatalogs?: CrmCatalogs | null;
  initialTags?: CrmTag[];
}) {
  const notify = useNotify();
  const branding = useOrgBranding();
  const { brandName, shortName } = branding;
  const router = useRouter();
  const pathname = usePathname();

  const canManageCrm = access.canManageCrm;
  const canResolveDisputes = Boolean(
    access.canManageCrm || access.canResolveDisputes,
  );
  const isBodOnly = !canManageCrm && !canResolveDisputes;
  const isDelegatedResolverOnly = !canManageCrm && canResolveDisputes;
  const shouldFocusWeightsInitial =
    canManageCrm && (focusWeights || initialTab === "weights");

  const visibleTabs = useMemo(
    () => resolveManagementVisibleTabs(access),
    [access],
  );

  const [activeTab, setActiveTab] = useState<CrmManagementTab>(() => {
    if (isBodOnly) {
      return initialTab === "weights" ? "weights" : "analytics";
    }
    if (isDelegatedResolverOnly) {
      if (
        (initialTab === "weights" || initialTab === "analytics") &&
        access.canViewBodAnalytics
      ) {
        return initialTab;
      }
      return "reconcile";
    }
    if (initialTab === "weights" || initialTab === "settings") {
      return "settings";
    }
    if (initialTab === "reconcile") return "reconcile";
    if (initialTab === "analytics" && access.canViewBodAnalytics) {
      return "analytics";
    }
    return "queue";
  });
  const [catalogs, setCatalogs] = useState<CrmCatalogs | null>(
    initialCatalogs ?? null,
  );
  const sortedAssignees = useMemo(
    () => sortCrmAssigneesVi(catalogs?.crm_assignees ?? []),
    [catalogs?.crm_assignees],
  );
  const [fullAccess, setFullAccess] = useState<CrmAccess | null>(
    initialFullAccess ?? null,
  );
  const isBranchScopedManager = Boolean(
    access.isBranchScopedManager || fullAccess?.is_branch_scoped_manager,
  );
  const managedBranches =
    (fullAccess?.managed_branches?.length ?? 0) > 0
      ? fullAccess!.managed_branches!
      : (access.managedBranches ?? []);
  const canAdminCrm = Boolean(
    !isBranchScopedManager && (access.canAdminCrm || fullAccess?.can_admin_crm),
  );

  const weightsSectionRef = useRef<HTMLDivElement | null>(null);
  const focusWeightsPendingRef = useRef(shouldFocusWeightsInitial);
  const skipInitialWeightsFetchRef = useRef(initialWeightsData !== undefined);
  const hasLoadedWeightsRef = useRef(initialWeightsData !== undefined);
  const skipInitialPolicyFetchRef = useRef(initialPolicyData !== undefined);
  const skipInitialQueueFetchRef = useRef(initialQueueItems !== undefined);
  const skipInitialDisputesFetchRef = useRef(initialDisputes !== undefined);

  // Load 0-PII catalogs always; ONLY load /api/crm/access when access.canManageCrm is true.
  const refreshCatalogs = useCallback(async () => {
    const res = await crmApiFetch<CrmCatalogs>("/api/crm/catalogs");
    if (res.ok) setCatalogs(res.data);
  }, []);

  useEffect(() => {
    if (initialCatalogs !== undefined && (isBodOnly || initialFullAccess !== undefined)) {
      return;
    }
    let cancelled = false;
    async function bootShared() {
      if (isBodOnly) {
        // Strict BOD Isolation: ONLY fetch 0-PII endpoints (/api/crm/catalogs, /api/crm/analytics, /api/crm/dispatch-weights).
        const catRes = await crmApiFetch<CrmCatalogs>("/api/crm/catalogs");
        if (!cancelled && catRes.ok) {
          setCatalogs(catRes.data);
        }
        return;
      }

      const shouldFetchCatalogs =
        initialCatalogs === undefined &&
        (canManageCrm || access.canViewBodAnalytics);

      const [catRes, accRes] = await Promise.all([
        shouldFetchCatalogs
          ? crmApiFetch<CrmCatalogs>("/api/crm/catalogs")
          : Promise.resolve(null),
        initialFullAccess !== undefined
          ? Promise.resolve(null)
          : crmApiFetch<CrmAccess>("/api/crm/access"),
      ]);
      if (cancelled) return;
      if (catRes && catRes.ok) setCatalogs(catRes.data);
      if (accRes && accRes.ok) setFullAccess(accRes.data);
    }
    void bootShared();
    return () => {
      cancelled = true;
    };
  }, [
    access.canViewBodAnalytics,
    canManageCrm,
    initialCatalogs,
    initialFullAccess,
    isBodOnly,
  ]);

  const handleSelectTab = (nextTab: CrmManagementTab) => {
    if (isBodOnly && nextTab !== "analytics" && nextTab !== "weights") return;
    if (
      isDelegatedResolverOnly &&
      nextTab !== "reconcile" &&
      !(
        access.canViewBodAnalytics &&
        (nextTab === "analytics" || nextTab === "weights")
      )
    ) {
      return;
    }
    if (canManageCrm && nextTab === "weights") {
      setActiveTab("settings");
      router.replace(`${pathname}?tab=weights`, { scroll: false });
      return;
    }
    setActiveTab(nextTab);
    router.replace(`${pathname}?tab=${nextTab}`, { scroll: false });
  };

  // =========================================================================
  // TAB 1: Điều phối Kho Lead (3 sub-views: COMMON_POOL / ASSIGNED / STOP_CARE)
  // =========================================================================
  const [poolView, setPoolView] = useState<ManagementPoolView>(initialPoolView);
  const [poolCounts, setPoolCounts] = useState<Partial<CrmPoolCounts> | null>(
    initialPoolCounts ?? null,
  );
  // COMMON_POOL filters
  const [poolSourceChannel, setPoolSourceChannel] = useState<CrmSourceChannel | "">(
    initialPoolSourceChannel,
  );
  const [poolOriginKind, setPoolOriginKind] = useState<CrmOffboardingOriginKind | "">("");
  const [poolProjectId, setPoolProjectId] = useState("");
  const [poolParkId, setPoolParkId] = useState("");
  const [poolMinOffDays, setPoolMinOffDays] = useState("");
  const [poolOnlyWithPhone, setPoolOnlyWithPhone] = useState(true);
  // ASSIGNED filters
  const [queueAssigneeFilter, setQueueAssigneeFilter] = useState(
    initialQueueAssigneeFilter,
  );
  const [onlyStopCareProposed, setOnlyStopCareProposed] = useState(false);
  // STOP_CARE filters
  const [stopCareReasonFilter, setStopCareReasonFilter] = useState<
    CrmStopCareReasonCode | ""
  >("");
  const [stopCareOnlyWithPhone, setStopCareOnlyWithPhone] = useState(false);
  // Shared search + pagination
  const [queueSearch, setQueueSearch] = useState("");
  const [queueAppliedSearch, setQueueAppliedSearch] = useState("");
  const [queuePage, setQueuePage] = useState(1);
  const [queuePageSize, setQueuePageSize] =
    useState<QueuePageSize>(QUEUE_PAGE_SIZE);
  const [queueItems, setQueueItems] = useState<CrmCareCycleItem[]>(
    initialQueueItems ?? [],
  );
  const [queuePagination, setQueuePagination] = useState<CrmPagination>({
    page: 1,
    page_size: QUEUE_PAGE_SIZE,
    total_count: initialQueueItems?.length ?? 0,
    total_pages: 1,
  });
  const [queueLoading, setQueueLoading] = useState(false);
  const [queueError, setQueueError] = useState<string | null>(null);
  const [selectedCycleIds, setSelectedCycleIds] = useState<string[]>(
    initialSelectedCycleIds ?? [],
  );
  const [assignTargetUserId, setAssignTargetUserId] = useState("");
  const [vendorBatchTargetUserId, setVendorBatchTargetUserId] = useState("");
  const [vendorBatchCount, setVendorBatchCount] = useState("20");
  const [autoDispatchCount, setAutoDispatchCount] = useState("20");
  const [stopCareReasonCode, setStopCareReasonCode] = useState<CrmStopCareReasonCode>(
    CRM_STOP_CARE_REASON_CODES[0],
  );
  const [assignedStopCareReasonCode, setAssignedStopCareReasonCode] = useState<
    CrmStopCareReasonCode | ""
  >("");
  const [stopCareNote, setStopCareNote] = useState("");
  const [stopCareDialogMode, setStopCareDialogMode] = useState<
    "COMMON_POOL" | "ASSIGNED" | null
  >(initialStopCareDialogMode);
  const [recallDialogMode, setRecallDialogMode] = useState<
    "SELECTED" | "ASSIGNEE" | null
  >(initialRecallDialogMode);
  const [recallReason, setRecallReason] = useState("");
  const [recallPauseAutoDispatch, setRecallPauseAutoDispatch] = useState(true);
  const [recallBusy, setRecallBusy] = useState(false);
  const recallInFlightRef = useRef(false);
  const [assignBusy, setAssignBusy] = useState(false);
  const [stopCareBusy, setStopCareBusy] = useState(false);
  const stopCareInFlightRef = useRef(false);
  const [cleanupDialogOpen, setCleanupDialogOpen] = useState(
    initialCleanupDialogOpen,
  );
  const [cleanupDispatchResidual, setCleanupDispatchResidual] = useState(true);
  const [cleanupArchiveNoPhone, setCleanupArchiveNoPhone] = useState(true);
  const [cleanupPreview, setCleanupPreview] =
    useState<CrmCleanupStandardPoolResult | null>(initialCleanupPreview);
  const [cleanupPreviewLoading, setCleanupPreviewLoading] = useState(false);
  const [cleanupPreviewError, setCleanupPreviewError] = useState<string | null>(
    null,
  );
  const [cleanupBusy, setCleanupBusy] = useState(false);
  const [cleanupProgress, setCleanupProgress] = useState<{
    batchesDone: number;
    processedSoFar: number;
    totalTarget: number;
  } | null>(null);
  const cleanupPreviewReqRef = useRef(0);

  const [rtwDialogOpen, setRtwDialogOpen] = useState(false);
  const [rtwIncludeCommonPool, setRtwIncludeCommonPool] = useState(true);
  const [rtwIncludeVendorPool, setRtwIncludeVendorPool] = useState(true);
  const [rtwIncludeAssignedUnworked, setRtwIncludeAssignedUnworked] =
    useState(true);
  const [rtwIncludeAssignedWorked, setRtwIncludeAssignedWorked] =
    useState(false);
  const [rtwIncludePhoneMatch, setRtwIncludePhoneMatch] = useState(false);
  const [rtwPreview, setRtwPreview] =
    useState<CrmAuditReturnedToWorkResult | null>(null);
  const [rtwPreviewLoading, setRtwPreviewLoading] = useState(false);
  const [rtwPreviewError, setRtwPreviewError] = useState<string | null>(null);
  const [rtwBusy, setRtwBusy] = useState(false);
  const rtwPreviewReqRef = useRef(0);

  const resetStopCareModalState = () => {
    setStopCareDialogMode(null);
    setStopCareReasonCode(CRM_STOP_CARE_REASON_CODES[0]);
    setAssignedStopCareReasonCode("");
    setStopCareNote("");
  };

  const offboardingSubfilterDisabled =
    isOffboardingSubfilterDisabled(poolSourceChannel);

  const queueHasActiveFilters = hasActiveQueueFilters(poolView, {
    source_channel: poolSourceChannel,
    offboarding_origin_kind: poolOriginKind,
    project_id: poolProjectId,
    industrial_park_id: poolParkId,
    min_off_days: poolMinOffDays,
    only_with_phone: poolOnlyWithPhone,
    assignee_id: queueAssigneeFilter,
    only_stop_care_proposed: onlyStopCareProposed,
    stop_care_reason: stopCareReasonFilter,
    stop_care_only_with_phone: stopCareOnlyWithPhone,
    search: queueSearch,
    applied_search: queueAppliedSearch,
  });

  const selectedProposedCount = useMemo(
    () =>
      queueItems.filter(
        (item) =>
          selectedCycleIds.includes(item.care_cycle_id) &&
          Boolean(item.stop_care_proposed_at),
      ).length,
    [queueItems, selectedCycleIds],
  );

  const handleResetQueueFilters = () => {
    if (poolView === "COMMON_POOL") {
      setPoolSourceChannel("");
      setPoolOriginKind("");
      setPoolProjectId("");
      setPoolParkId("");
      setPoolMinOffDays("");
      setPoolOnlyWithPhone(true);
    } else if (poolView === "VENDOR_POOL") {
      setPoolProjectId("");
      setPoolParkId("");
      setPoolMinOffDays("");
      setPoolOnlyWithPhone(true);
    } else if (poolView === "ASSIGNED") {
      setQueueAssigneeFilter("");
      setOnlyStopCareProposed(false);
    } else {
      setStopCareReasonFilter("");
      setStopCareOnlyWithPhone(false);
    }
    setQueueSearch("");
    setQueueAppliedSearch("");
    setQueuePage(1);
  };

  const handleQueuePageSizeChange = (nextSize: number | string) => {
    const normalized = normalizeQueuePageSize(nextSize);
    if (normalized === queuePageSize) return;
    setQueuePageSize(normalized);
    setQueuePage(1);
    setSelectedCycleIds([]);
  };

  const switchPoolView = (nextView: ManagementPoolView) => {
    setPoolView(nextView);
    setSelectedCycleIds([]);
    resetStopCareModalState();
    setQueuePage(1);
  };

  const loadQueue = useCallback(async () => {
    if (!canManageCrm) return;
    setQueueLoading(true);
    setQueueError(null);
    const params = new URLSearchParams();
    params.set(
      "pool_view",
      poolView === "VENDOR_POOL" ? "COMMON_POOL" : poolView,
    );
    params.set(
      "pool_bucket",
      poolView === "VENDOR_POOL"
        ? "VENDOR_OFFBOARDING"
        : poolView === "COMMON_POOL"
          ? "GENERAL"
          : "ALL",
    );

    if (poolView === "COMMON_POOL") {
      if (poolSourceChannel) params.set("source_channel", poolSourceChannel);
      const disableOffboarding = isOffboardingSubfilterDisabled(poolSourceChannel);
      if (!disableOffboarding && poolOriginKind) {
        params.set("offboarding_origin_kind", poolOriginKind);
      }
      if (poolProjectId) params.set("target_project_id", poolProjectId);
      if (poolParkId) params.set("target_industrial_park_id", poolParkId);
      if (!disableOffboarding) {
        const parsedMinOff = parseMinOffDaysInput(poolMinOffDays);
        if (typeof parsedMinOff === "number") {
          params.set("min_off_days", String(parsedMinOff));
        }
      }
      params.set("only_with_phone", poolOnlyWithPhone ? "true" : "false");
    } else if (poolView === "VENDOR_POOL") {
      if (poolProjectId) params.set("target_project_id", poolProjectId);
      if (poolParkId) params.set("target_industrial_park_id", poolParkId);
      const parsedMinOff = parseMinOffDaysInput(poolMinOffDays);
      if (typeof parsedMinOff === "number") {
        params.set("min_off_days", String(parsedMinOff));
      }
      params.set("only_with_phone", poolOnlyWithPhone ? "true" : "false");
    } else if (poolView === "ASSIGNED") {
      if (queueAssigneeFilter) {
        params.set("assigned_app_user_id", queueAssigneeFilter);
      }
      if (onlyStopCareProposed) {
        params.set("only_stop_care_proposed", "true");
      }
    } else if (poolView === "STOP_CARE") {
      if (stopCareReasonFilter) {
        params.set("stop_care_reason_code", stopCareReasonFilter);
      }
      if (stopCareOnlyWithPhone) {
        params.set("only_with_phone", "true");
      }
    }

    if (queueAppliedSearch.trim()) {
      params.set("search", queueAppliedSearch.trim());
    }
    params.set("page", String(queuePage));
    params.set("page_size", String(queuePageSize));

    const res = await crmApiFetch<LeadsListPayload>(
      `/api/crm/leads?${params.toString()}`,
    );
    setQueueLoading(false);
    if (!res.ok) {
      setQueueError(res.message);
      return;
    }
    setQueueItems(res.data.items);
    setQueuePagination(res.data.pagination);
    if (res.data.pool_counts) {
      setPoolCounts(res.data.pool_counts);
    }
    setSelectedCycleIds([]);
  }, [
    canManageCrm,
    onlyStopCareProposed,
    poolMinOffDays,
    poolOnlyWithPhone,
    poolOriginKind,
    poolParkId,
    poolProjectId,
    poolSourceChannel,
    poolView,
    queueAppliedSearch,
    queueAssigneeFilter,
    queuePage,
    queuePageSize,
    stopCareOnlyWithPhone,
    stopCareReasonFilter,
  ]);

  useEffect(() => {
    if (!canManageCrm || activeTab !== "queue") return;
    if (skipInitialQueueFetchRef.current) {
      skipInitialQueueFetchRef.current = false;
      return;
    }
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      void loadQueue();
    });
    return () => {
      cancelled = true;
    };
  }, [activeTab, canManageCrm, loadQueue]);

  const allQueueSelected =
    queueItems.length > 0 &&
    queueItems.every((item) => selectedCycleIds.includes(item.care_cycle_id));

  const toggleAllQueue = () => {
    if (allQueueSelected) {
      const pageSet = new Set(queueItems.map((i) => i.care_cycle_id));
      setSelectedCycleIds((prev) => prev.filter((id) => !pageSet.has(id)));
    } else {
      const merged = new Set(selectedCycleIds);
      for (const item of queueItems) merged.add(item.care_cycle_id);
      setSelectedCycleIds(Array.from(merged));
    }
  };

  const handleAssignOrReassign = async () => {
    if (selectedCycleIds.length === 0) {
      notify.warning({ title: "Vui lòng chọn ít nhất 1 hồ sơ Lead." });
      return;
    }
    if (!assignTargetUserId) {
      notify.warning({ title: "Vui lòng chọn Nhân viên phụ trách." });
      return;
    }
    const action = poolView === "ASSIGNED" ? "REASSIGN" : "ASSIGN";
    const poolBucket =
      poolView === "VENDOR_POOL"
        ? "VENDOR_OFFBOARDING"
        : poolView === "COMMON_POOL"
          ? "GENERAL"
          : "ALL";
    setAssignBusy(true);
    const key = newIdempotencyKey("assign");
    const res = await crmJsonRequest<AssignMutationPayload>("/api/crm/leads/assign", {
      method: "POST",
      idempotencyKey: key,
      body: {
        action,
        care_cycle_ids: selectedCycleIds,
        target_app_user_id: assignTargetUserId,
        pool_bucket: poolBucket,
        idempotency_key: key,
      },
    });
    setAssignBusy(false);
    if (!res.ok) {
      notify.error({ title: res.message });
      return;
    }
    notify.success({
      title:
        action === "ASSIGN"
          ? `Đã giao ${res.data.affected_count} hồ sơ${poolView === "VENDOR_POOL" ? " Kho Vendor" : ""} cho Nhân viên phụ trách`
          : `Đã chuyển người phụ trách ${res.data.affected_count} Lead`,
      description:
        res.data.skipped_cycle_ids.length > 0
          ? `${res.data.skipped_cycle_ids.length} Lead bỏ qua do trạng thái không còn phù hợp.`
          : undefined,
    });
    await loadQueue();
  };

  const handleVendorBatchAssign = async () => {
    if (poolView !== "VENDOR_POOL") return;
    if (!vendorBatchTargetUserId) {
      notify.warning({
        title: "Vui lòng chọn Nhân viên nhận hồ sơ Kho Vendor.",
      });
      return;
    }
    const parsedCount = Number(vendorBatchCount.trim());
    if (!Number.isInteger(parsedCount) || parsedCount < 1 || parsedCount > 100) {
      notify.warning({
        title: "Số lượng cấp phát chủ động phải là số nguyên từ 1 đến 100.",
      });
      return;
    }
    const parsedMinOff = parseMinOffDaysInput(poolMinOffDays);
    if (parsedMinOff === "invalid") {
      notify.warning({
        title: "Số ngày nghỉ tối thiểu phải là số nguyên từ 0 đến 365.",
      });
      return;
    }
    setAssignBusy(true);
    const key = newIdempotencyKey("vendor_batch_assign");
    const body = buildVendorPoolBatchAssignBody({
      targetAppUserId: vendorBatchTargetUserId,
      claimCount: parsedCount,
      selectedCycleIds: [],
      projectId: poolProjectId,
      industrialParkId: poolParkId,
      minOffDays: poolMinOffDays,
      onlyWithPhone: poolOnlyWithPhone,
      search: queueAppliedSearch,
      idempotencyKey: key,
    });
    const res = await crmJsonRequest<AssignMutationPayload>(
      "/api/crm/leads/assign",
      {
        method: "POST",
        idempotencyKey: key,
        body,
      },
    );
    setAssignBusy(false);
    if (!res.ok) {
      notify.error({ title: res.message });
      return;
    }
    if (res.data.affected_count > 0) {
      const targetName =
        sortedAssignees.find((a) => a.app_user_id === vendorBatchTargetUserId)
          ?.display_name ?? "Nhân viên đã chọn";
      notify.success({
        title: `Đã cấp phát chủ động ${res.data.affected_count} hồ sơ Kho Vendor cho ${targetName}`,
      });
      await loadQueue();
    } else {
      notify.info({
        title: "Kho Vendor hiện không có hồ sơ phù hợp bộ lọc để cấp phát.",
      });
    }
  };

  const handleReclaimExpired = async () => {
    setAssignBusy(true);
    const key = newIdempotencyKey("reclaim");
    const res = await crmJsonRequest<AssignMutationPayload>("/api/crm/leads/assign", {
      method: "POST",
      idempotencyKey: key,
      body: {
        action: "RECLAIM_EXPIRED",
        idempotency_key: key,
      },
    });
    setAssignBusy(false);
    if (!res.ok) {
      notify.error({ title: res.message });
      return;
    }
    if (res.data.affected_count > 0) {
      notify.success({
        title: `Đã thu hồi ${res.data.affected_count} đầu việc quá hạn về Kho Lead chung`,
      });
      await loadQueue();
    } else {
      notify.info({
        title: "Không có đầu việc nào quá hạn cần thu hồi lúc này.",
      });
    }
  };

  const handleAutoDispatchWeighted = async () => {
    if (poolView !== "COMMON_POOL") return;
    if (activeTelesaleCount === 0) {
      notify.warning({
        title: "Chưa có nhân sự Telesale hoạt động",
        description:
          "Vào tab Cấu hình & Đội Telesale để bật ít nhất 1 nhân sự Telesale (trọng số > 0 và bật Nhận tự động).",
      });
      return;
    }
    const parsedCount = Number(autoDispatchCount.trim());
    if (!Number.isInteger(parsedCount) || parsedCount < 1 || parsedCount > 200) {
      notify.warning({
        title: "Số lượng chia tự động phải là số nguyên từ 1 đến 200.",
      });
      return;
    }
    const parsedMinOff = parseMinOffDaysInput(poolMinOffDays);
    if (parsedMinOff === "invalid") {
      notify.warning({
        title: "Số ngày nghỉ tối thiểu phải là số nguyên từ 0 đến 365.",
      });
      return;
    }
    setAssignBusy(true);
    const key = newIdempotencyKey("autodispatch");
    const body = buildCommonPoolAutoDispatchBody({
      filters: {
        source_channel: poolSourceChannel,
        offboarding_origin_kind: poolOriginKind,
        project_id: poolProjectId,
        industrial_park_id: poolParkId,
        min_off_days: poolMinOffDays,
        only_with_phone: poolOnlyWithPhone,
        search: queueAppliedSearch,
      },
      claimCount: parsedCount,
      selectedCycleIds,
      idempotencyKey: key,
    });
    const res = await crmJsonRequest<AssignMutationPayload>("/api/crm/leads/assign", {
      method: "POST",
      idempotencyKey: key,
      body,
    });
    setAssignBusy(false);
    if (!res.ok) {
      notify.error({ title: res.message });
      return;
    }
    const dispatchedCount = res.data.dispatched_count ?? res.data.affected_count;
    const skippedCount = res.data.skipped_count ?? res.data.skipped_cycle_ids.length;
    if (dispatchedCount > 0) {
      notify.success({
        title: `Đã chia tự động ${dispatchedCount} Lead cho đội Telesale`,
        description:
          skippedCount > 0
            ? `${skippedCount} Lead bỏ qua (chạm giới hạn đang mở hoặc không có Telesale khả dụng).`
            : undefined,
      });
      await loadQueue();
    } else {
      notify.info({
        title: "Chưa chia thêm được Lead nào cho đội Telesale",
        description:
          skippedCount > 0
            ? `${skippedCount} Lead bỏ qua do đội Telesale đã đủ hạn mức, chưa bật Telesale hoặc là người vừa trả Lead.`
            : "Kho Lead chung hiện không có Lead phù hợp bộ lọc để chia cho đội Telesale.",
      });
    }
  };

  const runCleanupStandardPreview = useCallback(
    async (dispatchResidual: boolean, archiveNoPhone: boolean) => {
      const parsedMinOff = parseMinOffDaysInput(poolMinOffDays);
      if (parsedMinOff === "invalid") {
        setCleanupPreviewError(
          "Số ngày nghỉ tối thiểu phải là số nguyên từ 0 đến 365.",
        );
        setCleanupPreview(null);
        return;
      }
      const reqId = ++cleanupPreviewReqRef.current;
      setCleanupPreviewLoading(true);
      setCleanupPreviewError(null);
      const body = buildCleanupStandardPoolBody({
        filters: {
          source_channel: poolSourceChannel,
          offboarding_origin_kind: poolOriginKind,
          project_id: poolProjectId,
          industrial_park_id: poolParkId,
          min_off_days: poolMinOffDays,
          search: queueAppliedSearch,
        },
        dryRun: true,
        dispatchResidualToTelesale: dispatchResidual,
        archiveNoPhone,
        batchLimit: 500,
      });
      const res = await crmJsonRequest<CrmCleanupStandardPoolResult>(
        "/api/crm/leads/cleanup-standard",
        {
          method: "POST",
          body,
        },
      );
      if (reqId !== cleanupPreviewReqRef.current) return;
      setCleanupPreviewLoading(false);
      if (!res.ok) {
        setCleanupPreviewError(res.message);
        setCleanupPreview(null);
        return;
      }
      setCleanupPreview(res.data);
    },
    [
      poolMinOffDays,
      poolOriginKind,
      poolParkId,
      poolProjectId,
      poolSourceChannel,
      queueAppliedSearch,
    ],
  );

  const openCleanupStandardDialog = () => {
    if (poolView !== "COMMON_POOL") return;
    setCleanupDispatchResidual(true);
    setCleanupArchiveNoPhone(true);
    setCleanupPreview(null);
    setCleanupPreviewError(null);
    setCleanupProgress(null);
    setCleanupDialogOpen(true);
    void runCleanupStandardPreview(true, true);
  };

  const handleConfirmCleanupStandard = async () => {
    if (cleanupBusy || cleanupPreviewLoading) return;
    const parsedMinOff = parseMinOffDaysInput(poolMinOffDays);
    if (parsedMinOff === "invalid") {
      notify.warning({
        title: "Số ngày nghỉ tối thiểu phải là số nguyên từ 0 đến 365.",
      });
      return;
    }

    const expectedActionable = cleanupPreview
      ? cleanupPreview.to_original_recruiter_count +
        cleanupPreview.to_vendor_pm_count +
        cleanupPreview.to_web_pm_count +
        cleanupPreview.to_telesale_count +
        cleanupPreview.archive_no_phone_count
      : 0;

    setCleanupBusy(true);
    setCleanupProgress({
      batchesDone: 0,
      processedSoFar: 0,
      totalTarget: expectedActionable,
    });

    let totalProcessed = 0;
    let totalRecruiter = 0;
    let totalVendorPm = 0;
    let totalWebPm = 0;
    let totalTelesale = 0;
    let totalArchivedNoPhone = 0;
    let batchesDone = 0;
    let lastHasMore = false;
    const maxBatches = 100;

    try {
      while (batchesDone < maxBatches) {
        const key = newIdempotencyKey("cleanup_std");
        const body = buildCleanupStandardPoolBody({
          filters: {
            source_channel: poolSourceChannel,
            offboarding_origin_kind: poolOriginKind,
            project_id: poolProjectId,
            industrial_park_id: poolParkId,
            min_off_days: poolMinOffDays,
            search: queueAppliedSearch,
          },
          dryRun: false,
          dispatchResidualToTelesale: cleanupDispatchResidual,
          archiveNoPhone: cleanupArchiveNoPhone,
          batchLimit: 500,
          idempotencyKey: key,
        });
        const res = await crmJsonRequest<CrmCleanupStandardPoolResult>(
          "/api/crm/leads/cleanup-standard",
          {
            method: "POST",
            idempotencyKey: key,
            body,
          },
        );
        if (!res.ok) {
          notify.error({
            title: "Lỗi khi làm sạch & phân phối Kho Lead",
            description:
              totalProcessed > 0
                ? `${res.message} (Đã hoàn tất ${totalProcessed} hồ sơ ở các lô trước).`
                : res.message,
          });
          if (totalProcessed > 0) {
            await loadQueue();
          }
          return;
        }
        batchesDone += 1;
        totalProcessed += res.data.processed_count;
        totalRecruiter += res.data.to_original_recruiter_count;
        totalVendorPm += res.data.to_vendor_pm_count;
        totalWebPm += res.data.to_web_pm_count;
        totalTelesale += res.data.to_telesale_count;
        totalArchivedNoPhone += res.data.archive_no_phone_count;

        const dynamicTarget = Math.max(
          expectedActionable,
          totalProcessed + (res.data.remaining_actionable_count ?? 0),
        );
        setCleanupProgress({
          batchesDone,
          processedSoFar: totalProcessed,
          totalTarget: dynamicTarget,
        });

        lastHasMore = Boolean(res.data.has_more);
        if (!lastHasMore || res.data.processed_count === 0) {
          break;
        }
      }

      setCleanupDialogOpen(false);
      const parts: string[] = [];
      if (totalRecruiter > 0) parts.push(`NVTD gốc: ${totalRecruiter}`);
      if (totalVendorPm > 0) parts.push(`QLDA Vendor: ${totalVendorPm}`);
      if (totalWebPm > 0) parts.push(`QLDA Web: ${totalWebPm}`);
      if (totalTelesale > 0) parts.push(`Telesale: ${totalTelesale}`);
      if (totalArchivedNoPhone > 0) {
        parts.push(`Dọn thiếu SĐT: ${totalArchivedNoPhone}`);
      }
      if (lastHasMore && batchesDone >= maxBatches) {
        notify.warning({
          title: `Đã xử lý ${totalProcessed} hồ sơ (đạt giới hạn ${maxBatches} lô/lượt)`,
          description:
            parts.length > 0
              ? `Vẫn còn hồ sơ phù hợp cần xử lý tiếp — vui lòng bấm chạy thêm lượt nữa. (${parts.join(" · ")})`
              : "Vẫn còn hồ sơ phù hợp cần xử lý tiếp — vui lòng bấm chạy thêm lượt nữa.",
        });
      } else if (totalProcessed > 0) {
        notify.success({
          title: `Đã làm sạch & phân phối ${totalProcessed} hồ sơ theo quy tắc`,
          description: parts.length > 0 ? parts.join(" · ") : undefined,
        });
      } else {
        notify.info({
          title: "Không có hồ sơ nào cần xử lý thêm theo bộ lọc hiện tại",
        });
      }
      await Promise.all([loadQueue(), loadWeights()]);
    } finally {
      setCleanupBusy(false);
      setCleanupProgress(null);
    }
  };

  const runRtwAuditPreview = useCallback(
    async (opts: {
      includeCommonPool: boolean;
      includeVendorPool: boolean;
      includeAssignedUnworked: boolean;
      includeAssignedWorked: boolean;
      includePhoneMatch: boolean;
    }) => {
      const reqId = ++rtwPreviewReqRef.current;
      setRtwPreviewLoading(true);
      setRtwPreviewError(null);
      const res = await crmJsonRequest<CrmAuditReturnedToWorkResult>(
        "/api/crm/leads/audit-returned-to-work",
        {
          method: "POST",
          body: {
            dry_run: true,
            include_common_pool: opts.includeCommonPool,
            include_vendor_pool: opts.includeVendorPool,
            include_assigned_unworked: opts.includeAssignedUnworked,
            include_assigned_worked: opts.includeAssignedWorked,
            include_phone_match: opts.includePhoneMatch,
            batch_limit: 500,
          },
        },
      );
      if (reqId !== rtwPreviewReqRef.current) return;
      setRtwPreviewLoading(false);
      if (!res.ok) {
        setRtwPreviewError(res.message);
        setRtwPreview(null);
        return;
      }
      setRtwPreview(res.data);
    },
    [],
  );

  const openRtwAuditDialog = () => {
    const defaults = {
      includeCommonPool: true,
      includeVendorPool: true,
      includeAssignedUnworked: true,
      includeAssignedWorked: false,
      includePhoneMatch: false,
    };
    setRtwIncludeCommonPool(defaults.includeCommonPool);
    setRtwIncludeVendorPool(defaults.includeVendorPool);
    setRtwIncludeAssignedUnworked(defaults.includeAssignedUnworked);
    setRtwIncludeAssignedWorked(defaults.includeAssignedWorked);
    setRtwIncludePhoneMatch(defaults.includePhoneMatch);
    setRtwPreview(null);
    setRtwPreviewError(null);
    setRtwDialogOpen(true);
    void runRtwAuditPreview(defaults);
  };

  const handleConfirmRtwAudit = async () => {
    if (rtwBusy || rtwPreviewLoading) return;
    setRtwBusy(true);
    let totalClosed = 0;
    let totalCommon = 0;
    let totalVendor = 0;
    let totalUnworked = 0;
    let totalWorked = 0;
    let batchesDone = 0;
    let lastHasMore = false;
    const maxBatches = 20;

    try {
      while (batchesDone < maxBatches) {
        const key = newIdempotencyKey("audit_rtw");
        const res = await crmJsonRequest<CrmAuditReturnedToWorkResult>(
          "/api/crm/leads/audit-returned-to-work",
          {
            method: "POST",
            idempotencyKey: key,
            body: {
              dry_run: false,
              include_common_pool: rtwIncludeCommonPool,
              include_vendor_pool: rtwIncludeVendorPool,
              include_assigned_unworked: rtwIncludeAssignedUnworked,
              include_assigned_worked: rtwIncludeAssignedWorked,
              include_phone_match: rtwIncludePhoneMatch,
              batch_limit: 500,
              idempotency_key: key,
            },
          },
        );
        if (!res.ok) {
          notify.error({
            title: "Lỗi khi rà soát & đóng hồ sơ NLĐ đã đi làm lại",
            description:
              totalClosed > 0
                ? `${res.message} (Đã đóng ${totalClosed} hồ sơ ở các lô trước).`
                : res.message,
          });
          if (totalClosed > 0) {
            await loadQueue();
          }
          return;
        }
        batchesDone += 1;
        totalClosed += res.data.closed_count;
        totalCommon += res.data.closed_common_pool_count;
        totalVendor += res.data.closed_vendor_pool_count;
        totalUnworked += res.data.closed_assigned_unworked_count;
        totalWorked += res.data.closed_assigned_worked_count;
        lastHasMore = Boolean(res.data.has_more);
        if (!lastHasMore || res.data.closed_count === 0) {
          break;
        }
      }

      setRtwDialogOpen(false);
      const parts: string[] = [];
      if (totalCommon > 0) parts.push(`Kho chung: ${totalCommon}`);
      if (totalVendor > 0) parts.push(`Kho Vendor: ${totalVendor}`);
      if (totalUnworked > 0) parts.push(`NVTD chưa gọi: ${totalUnworked}`);
      if (totalWorked > 0) parts.push(`NVTD đang CS: ${totalWorked}`);
      if (totalClosed > 0) {
        notify.success({
          title: `Đã rà soát & đóng ${totalClosed} hồ sơ NLĐ đã đi làm lại`,
          description: parts.length > 0 ? parts.join(" · ") : undefined,
        });
      } else {
        notify.info({
          title: "Không còn hồ sơ nào khớp NLĐ đang đi làm lại cần đóng",
        });
      }
      await loadQueue();
    } finally {
      setRtwBusy(false);
    }
  };

  const handleAssignToLastProjectPm = async () => {
    if (poolView !== "COMMON_POOL") return;
    const parsedCount = Number(autoDispatchCount.trim());
    if (
      selectedCycleIds.length === 0 &&
      (!Number.isInteger(parsedCount) || parsedCount < 1 || parsedCount > 200)
    ) {
      notify.warning({
        title: "Số lượng giao theo lô phải là số nguyên từ 1 đến 200.",
      });
      return;
    }
    const parsedMinOff = parseMinOffDaysInput(poolMinOffDays);
    if (selectedCycleIds.length === 0 && parsedMinOff === "invalid") {
      notify.warning({
        title: "Số ngày nghỉ tối thiểu phải là số nguyên từ 0 đến 365.",
      });
      return;
    }
    setAssignBusy(true);
    const key = newIdempotencyKey("assign_last_pm");
    const body = buildCommonPoolAssignLastProjectPmBody({
      filters: {
        source_channel: poolSourceChannel,
        offboarding_origin_kind: poolOriginKind,
        project_id: poolProjectId,
        industrial_park_id: poolParkId,
        min_off_days: poolMinOffDays,
        only_with_phone: poolOnlyWithPhone,
        search: queueAppliedSearch,
      },
      claimCount: Number.isInteger(parsedCount) && parsedCount >= 1 && parsedCount <= 200 ? parsedCount : 20,
      selectedCycleIds,
      idempotencyKey: key,
    });
    const res = await crmJsonRequest<AssignMutationPayload>("/api/crm/leads/assign", {
      method: "POST",
      idempotencyKey: key,
      body,
    });
    setAssignBusy(false);
    if (!res.ok) {
      notify.error({ title: res.message });
      return;
    }
    const dispatchedCount = res.data.dispatched_count ?? res.data.affected_count;
    const skippedNoPmCount = res.data.skipped_no_pm_count ?? 0;
    const skippedCount = res.data.skipped_count ?? res.data.skipped_cycle_ids.length;
    const otherSkipped = Math.max(0, skippedCount - skippedNoPmCount);
    const skipParts: string[] = [];
    if (skippedNoPmCount > 0) {
      skipParts.push(`${skippedNoPmCount} hồ sơ bỏ qua do dự án chưa có QLDA hợp lệ`);
    }
    if (otherSkipped > 0) {
      skipParts.push(`${otherSkipped} hồ sơ bỏ qua do trạng thái không còn phù hợp`);
    }
    if (dispatchedCount > 0) {
      notify.success({
        title: `Đã giao ${dispatchedCount} Lead về QLDA dự án gần nhất`,
        description: skipParts.length > 0 ? `${skipParts.join("; ")}.` : undefined,
      });
      await loadQueue();
    } else {
      notify.info({
        title: "Chưa giao được hồ sơ nào về QLDA dự án gần nhất",
        description:
          skipParts.length > 0
            ? `${skipParts.join("; ")}.`
            : "Kho Lead chung hiện không có hồ sơ phù hợp bộ lọc để giao.",
      });
    }
  };

  const handleMoveToStopCare = async (
    targetIds: readonly string[],
    options?: {
      reasonCode?: CrmStopCareReasonCode | "" | null;
      note?: string | null;
    },
  ): Promise<boolean> => {
    if (stopCareInFlightRef.current) return false;
    if (targetIds.length === 0) {
      notify.warning({ title: "Vui lòng chọn ít nhất 1 hồ sơ Lead." });
      return false;
    }
    stopCareInFlightRef.current = true;
    setStopCareBusy(true);
    try {
      const key = newIdempotencyKey("move_stop_care");
      const body = buildMoveToStopCareBody({
        careCycleIds: targetIds,
        reasonCode:
          options?.reasonCode !== undefined ? options.reasonCode : stopCareReasonCode,
        note: options?.note !== undefined ? options.note : stopCareNote,
        idempotencyKey: key,
      });
      const res = await crmJsonRequest<ManageStopCareResult>("/api/crm/leads/stop-care", {
        method: "POST",
        idempotencyKey: key,
        body,
      });
      if (!res.ok) {
        notify.error({
          title: "Chưa chuyển được vào Kho Ngừng chăm sóc",
          description: res.message,
        });
        return false;
      }
      notify.success({
        title: `Đã chuyển ${res.data.processed_count} hồ sơ vào Kho Ngừng chăm sóc`,
        description:
          res.data.skipped_count > 0
            ? `${res.data.skipped_count} hồ sơ bỏ qua do trạng thái không phù hợp.`
            : undefined,
      });
      resetStopCareModalState();
      await loadQueue();
      return true;
    } finally {
      stopCareInFlightRef.current = false;
      setStopCareBusy(false);
    }
  };

  const handleSubmitStopCareDialog = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!stopCareDialogMode || stopCareBusy || stopCareInFlightRef.current) return;
    if (stopCareDialogMode === "ASSIGNED") {
      await handleMoveToStopCare(selectedCycleIds, {
        reasonCode: assignedStopCareReasonCode || null,
        note: stopCareNote.trim() ? stopCareNote : null,
      });
      return;
    }
    await handleMoveToStopCare(selectedCycleIds, {
      reasonCode: stopCareReasonCode,
      note: stopCareNote,
    });
  };

  const handleRejectStopCareProposal = async (targetIds: readonly string[]) => {
    if (targetIds.length === 0) {
      notify.warning({ title: "Vui lòng chọn ít nhất 1 hồ sơ có đề xuất." });
      return;
    }
    setStopCareBusy(true);
    const key = newIdempotencyKey("reject_stop_care");
    const res = await crmJsonRequest<ManageStopCareResult>("/api/crm/leads/stop-care", {
      method: "POST",
      idempotencyKey: key,
      body: {
        action: "REJECT_STOP_CARE_PROPOSAL",
        care_cycle_ids: [...targetIds],
        idempotency_key: key,
      },
    });
    setStopCareBusy(false);
    if (!res.ok) {
      notify.error({
        title: "Chưa bác được đề xuất ngừng chăm sóc",
        description: res.message,
      });
      return;
    }
    notify.success({
      title: `Đã bác đề xuất ngừng chăm sóc cho ${res.data.processed_count} hồ sơ`,
      description:
        res.data.skipped_count > 0
          ? `${res.data.skipped_count} hồ sơ bỏ qua (không có đề xuất đang chờ).`
          : undefined,
    });
    await loadQueue();
  };

  const handleRestoreFromStopCare = async (targetIds: readonly string[]) => {
    if (targetIds.length === 0) {
      notify.warning({ title: "Vui lòng chọn ít nhất 1 hồ sơ cần khôi phục." });
      return;
    }
    setStopCareBusy(true);
    const key = newIdempotencyKey("restore_stop_care");
    const res = await crmJsonRequest<ManageStopCareResult>("/api/crm/leads/stop-care", {
      method: "POST",
      idempotencyKey: key,
      body: {
        action: "RESTORE_TO_POOL",
        care_cycle_ids: [...targetIds],
        idempotency_key: key,
      },
    });
    setStopCareBusy(false);
    if (!res.ok) {
      notify.error({
        title: "Chưa khôi phục được về Kho Lead chung",
        description: res.message,
      });
      return;
    }
    if (res.data.processed_count > 0) {
      notify.success({
        title: `Đã khôi phục ${res.data.processed_count} hồ sơ về Kho Lead chung`,
        description:
          res.data.skipped_count > 0
            ? `${res.data.skipped_count} hồ sơ bỏ qua do khách hàng đã có chu kỳ chăm sóc đang mở.`
            : undefined,
      });
    } else {
      notify.info({
        title: "Không có hồ sơ nào được khôi phục",
        description:
          res.data.skipped_count > 0
            ? `${res.data.skipped_count} hồ sơ bỏ qua do khách hàng đã có chu kỳ chăm sóc đang mở.`
            : undefined,
      });
    }
    await loadQueue();
  };

  // =========================================================================
  // Trọng số chia Lead (0-PII — BoD/Admin chỉnh sửa, Manager chỉ xem)
  // =========================================================================
  const [weightsData, setWeightsData] = useState<CrmDispatchWeightsPayload | null>(
    initialWeightsData ?? null,
  );
  const [weightsLoading, setWeightsLoading] = useState(false);
  const [weightsError, setWeightsError] = useState<string | null>(null);
  const [weightDrafts, setWeightDrafts] = useState<Record<string, WeightRowDraft>>(() =>
    initialWeightsData ? buildWeightDraftMap(initialWeightsData.items) : {},
  );
  const [savingWeightUserId, setSavingWeightUserId] = useState<string | null>(null);
  const [weightsSearch, setWeightsSearch] = useState("");
  const [weightsDeptFilter, setWeightsDeptFilter] = useState("");
  const [weightsOnlyEnabled, setWeightsOnlyEnabled] = useState(false);
  const weightsOnlyTelesale = useSyncExternalStore(
    subscribeWeightsTelesaleOnly,
    readWeightsTelesaleOnly,
    getServerWeightsTelesaleOnly,
  );
  const [weightsPage, setWeightsPage] = useState(1);

  const [branchLeaderData, setBranchLeaderData] =
    useState<CrmBranchLeaderScopesResponse | null>(
      initialBranchLeaderData ?? null,
    );
  const [branchLeaderLoading, setBranchLeaderLoading] = useState(false);
  const [branchLeaderError, setBranchLeaderError] = useState<string | null>(
    null,
  );
  const [branchLeaderTargetUserId, setBranchLeaderTargetUserId] = useState("");
  const [branchLeaderSelectedIds, setBranchLeaderSelectedIds] = useState<
    string[]
  >([]);
  const [branchLeaderSaving, setBranchLeaderSaving] = useState(false);

  const loadBranchLeaders = useCallback(async () => {
    if (!canAdminCrm) return;
    setBranchLeaderLoading(true);
    setBranchLeaderError(null);
    const res = await crmApiFetch<CrmBranchLeaderScopesResponse>(
      "/api/crm/branch-leaders",
    );
    setBranchLeaderLoading(false);
    if (!res.ok) {
      setBranchLeaderError(res.message);
      return;
    }
    setBranchLeaderData(res.data);
  }, [canAdminCrm]);

  useEffect(() => {
    if (activeTab !== "settings" || !canAdminCrm) return;
    if (initialBranchLeaderData !== undefined) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) void loadBranchLeaders();
    });
    return () => {
      cancelled = true;
    };
  }, [activeTab, canAdminCrm, initialBranchLeaderData, loadBranchLeaders]);

  const handleSaveBranchLeader = async (
    targetUserId: string,
    branchIds: string[],
  ) => {
    if (!targetUserId) {
      notify.warning({ title: "Vui lòng chọn nhân sự trước khi lưu." });
      return;
    }
    setBranchLeaderSaving(true);
    const res = await crmJsonRequest<Record<string, unknown>>(
      "/api/crm/branch-leaders",
      {
        method: "PUT",
        idempotencyKey: newIdempotencyKey("crm-branch-leader"),
        body: {
          target_app_user_id: targetUserId,
          branch_ids: branchIds,
        },
      },
    );
    setBranchLeaderSaving(false);
    if (!res.ok) {
      notify.error({ title: res.message });
      return;
    }
    notify.success({
      title:
        branchIds.length > 0
          ? "Đã lưu phân quyền CRM Branch Leader theo chi nhánh."
          : "Đã gỡ phân quyền CRM Branch Leader.",
    });
    if (targetUserId === branchLeaderTargetUserId) {
      setBranchLeaderTargetUserId("");
      setBranchLeaderSelectedIds([]);
    }
    await loadBranchLeaders();
  };

  const handleEditBranchLeaderRow = (leader: CrmBranchLeaderItem) => {
    setBranchLeaderTargetUserId(leader.app_user_id);
    setBranchLeaderSelectedIds([...leader.branch_ids]);
  };

  // =========================================================================
  // Admin/BoD manual transfer of QUEUED leads to a target branch pool
  // =========================================================================
  const [transferBranchDialogOpen, setTransferBranchDialogOpen] = useState(false);
  const [transferBranchTargetId, setTransferBranchTargetId] = useState("");
  const [transferBranchReason, setTransferBranchReason] = useState("");
  const [transferBranchBusy, setTransferBranchBusy] = useState(false);

  const resetTransferBranchModal = () => {
    setTransferBranchDialogOpen(false);
    setTransferBranchTargetId("");
    setTransferBranchReason("");
  };

  const handleSubmitTransferBranch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canAdminCrm || isBranchScopedManager || transferBranchBusy) return;
    if (selectedCycleIds.length === 0) {
      notify.warning({ title: "Vui lòng chọn ít nhất 1 hồ sơ Lead." });
      return;
    }
    if (!transferBranchTargetId) {
      notify.warning({ title: "Vui lòng chọn chi nhánh đích." });
      return;
    }
    setTransferBranchBusy(true);
    const key = newIdempotencyKey("transfer_branch");
    const res = await crmJsonRequest<{
      affected_count: number;
      skipped_cycle_ids: string[];
      target_branch_name: string;
    }>("/api/crm/leads/transfer-branch", {
      method: "POST",
      idempotencyKey: key,
      body: {
        care_cycle_ids: selectedCycleIds,
        target_branch_id: transferBranchTargetId,
        reason: transferBranchReason.trim() || null,
        idempotency_key: key,
      },
    });
    setTransferBranchBusy(false);
    if (!res.ok) {
      notify.error({ title: res.message });
      return;
    }
    resetTransferBranchModal();
    setSelectedCycleIds([]);
    if (res.data.affected_count > 0) {
      notify.success({
        title: `Đã chuyển ${res.data.affected_count} hồ sơ về kho ${res.data.target_branch_name}`,
        description:
          res.data.skipped_cycle_ids.length > 0
            ? `${res.data.skipped_cycle_ids.length} hồ sơ bỏ qua do đã thuộc chi nhánh này hoặc không còn ở kho chờ.`
            : undefined,
      });
    } else {
      notify.info({
        title: "Không có hồ sơ nào được chuyển (đã thuộc chi nhánh đích hoặc không còn ở kho chờ).",
      });
    }
    await loadQueue();
  };

  const branchLeaderAssigneeOptions = useMemo(
    () =>
      sortCrmAssigneesVi(
        (branchLeaderData?.eligible_staff ?? []).map((s) => ({
          app_user_id: s.app_user_id,
          display_name: s.employee_code
            ? `${s.display_name} (${s.employee_code})`
            : s.display_name,
          roles: [],
          is_telesale: s.is_telesale,
        })),
      ),
    [branchLeaderData?.eligible_staff],
  );

  const loadWeights = useCallback(async () => {
    setWeightsLoading(true);
    setWeightsError(null);
    const res = await crmApiFetch<CrmDispatchWeightsPayload>(
      "/api/crm/dispatch-weights",
    );
    setWeightsLoading(false);
    if (!res.ok) {
      setWeightsError(res.message);
      return;
    }
    hasLoadedWeightsRef.current = true;
    setWeightsData(res.data);
    setWeightDrafts(buildWeightDraftMap(res.data.items));
  }, []);

  useEffect(() => {
    const needsWeights =
      activeTab === "weights" ||
      (activeTab === "analytics" && !hasLoadedWeightsRef.current) ||
      (canManageCrm && (activeTab === "settings" || activeTab === "queue"));
    if (!needsWeights) return;
    if (skipInitialWeightsFetchRef.current) {
      skipInitialWeightsFetchRef.current = false;
      return;
    }
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) void loadWeights();
    });
    return () => {
      cancelled = true;
    };
  }, [activeTab, canManageCrm, loadWeights]);

  useEffect(() => {
    if (activeTab !== "settings" || !focusWeightsPendingRef.current) return;
    focusWeightsPendingRef.current = false;
    const timer = setTimeout(() => {
      weightsSectionRef.current?.scrollIntoView({
        behavior: "smooth",
        block: "start",
      });
    }, 60);
    return () => clearTimeout(timer);
  }, [activeTab]);

  const canEditWeights = weightsData?.can_edit_weights === true;
  const canManageTelesale = weightsData?.can_manage_telesale === true;

  const telesaleUserIds = useMemo(() => {
    const ids = new Set<string>();
    for (const a of catalogs?.crm_assignees ?? []) {
      if (a.is_telesale) ids.add(a.app_user_id);
    }
    for (const w of weightsData?.items ?? []) {
      if (w.is_telesale) ids.add(w.app_user_id);
    }
    return ids;
  }, [catalogs?.crm_assignees, weightsData?.items]);

  const filteredAssigneeWeightItem = useMemo(
    () =>
      queueAssigneeFilter
        ? (weightsData?.items.find(
            (i) => i.app_user_id === queueAssigneeFilter,
          ) ?? null)
        : null,
    [queueAssigneeFilter, weightsData],
  );

  const filteredAssigneeName = useMemo(() => {
    if (!queueAssigneeFilter) return "";
    const fromAssignees = sortedAssignees.find(
      (a) => a.app_user_id === queueAssigneeFilter,
    )?.display_name;
    if (fromAssignees) return fromAssignees;
    if (filteredAssigneeWeightItem?.display_name) {
      return filteredAssigneeWeightItem.display_name;
    }
    return "nhân sự đã chọn";
  }, [queueAssigneeFilter, sortedAssignees, filteredAssigneeWeightItem]);

  const canOfferPauseAutoDispatch =
    recallDialogMode === "ASSIGNEE" &&
    canEditWeights &&
    Boolean(filteredAssigneeWeightItem?.auto_dispatch_enabled);

  const resetRecallModalState = () => {
    setRecallDialogMode(null);
    setRecallReason("");
    setRecallPauseAutoDispatch(true);
  };

  const openRecallDialog = (mode: "SELECTED" | "ASSIGNEE") => {
    if (mode === "SELECTED" && selectedCycleIds.length === 0) {
      notify.warning({ title: "Vui lòng chọn ít nhất 1 hồ sơ Lead." });
      return;
    }
    if (mode === "ASSIGNEE" && !queueAssigneeFilter) {
      notify.warning({ title: "Vui lòng lọc theo 1 Nhân viên phụ trách trước." });
      return;
    }
    setRecallReason("");
    setRecallPauseAutoDispatch(
      mode === "ASSIGNEE" &&
        canEditWeights &&
        Boolean(filteredAssigneeWeightItem?.auto_dispatch_enabled),
    );
    setRecallDialogMode(mode);
  };

  const handleSubmitRecallDialog = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!recallDialogMode || recallBusy || recallInFlightRef.current) return;
    const trimmedReason = recallReason.trim();
    if (trimmedReason.length < 3) {
      notify.warning({
        title: "Vui lòng nhập lý do rút về Kho chung (tối thiểu 3 ký tự).",
      });
      return;
    }
    if (recallDialogMode === "SELECTED" && selectedCycleIds.length === 0) {
      notify.warning({ title: "Vui lòng chọn ít nhất 1 hồ sơ Lead." });
      return;
    }
    if (recallDialogMode === "ASSIGNEE" && !queueAssigneeFilter) {
      notify.warning({ title: "Chưa chọn Nhân viên phụ trách cần rút Lead." });
      return;
    }

    recallInFlightRef.current = true;
    setRecallBusy(true);
    try {
      let pausedAutoDispatch = false;
      if (
        recallDialogMode === "ASSIGNEE" &&
        canOfferPauseAutoDispatch &&
        recallPauseAutoDispatch &&
        filteredAssigneeWeightItem
      ) {
        const weightKey = newIdempotencyKey("recall_pause_weight");
        const weightRes = await crmJsonRequest<{
          weight: Record<string, unknown>;
        }>("/api/crm/dispatch-weights", {
          method: "POST",
          idempotencyKey: weightKey,
          body: {
            target_app_user_id: filteredAssigneeWeightItem.app_user_id,
            allocation_weight: filteredAssigneeWeightItem.allocation_weight,
            auto_dispatch_enabled: false,
            ...(canManageTelesale
              ? { is_telesale: Boolean(filteredAssigneeWeightItem.is_telesale) }
              : {}),
            max_open_assigned: filteredAssigneeWeightItem.max_open_assigned,
            note: `Tạm tắt nhận tự động khi rút Lead: ${trimmedReason}`.slice(
              0,
              500,
            ),
            expected_version: filteredAssigneeWeightItem.version,
            idempotency_key: weightKey,
          },
        });
        if (!weightRes.ok) {
          notify.error({
            title: `Không thể tạm tắt nhận tự động cho ${filteredAssigneeName}`,
            description: weightRes.message,
          });
          if (weightRes.code === "VERSION_CONFLICT") {
            await loadWeights();
          }
          return;
        }
        pausedAutoDispatch = true;
      }

      const key = newIdempotencyKey("recall_to_pool");
      const body = buildManagerRecallToPoolBody({
        mode: recallDialogMode,
        careCycleIds: selectedCycleIds,
        assigneeUserId: queueAssigneeFilter || null,
        reason: trimmedReason,
        idempotencyKey: key,
      });
      const res = await crmJsonRequest<AssignMutationPayload>(
        "/api/crm/leads/assign",
        {
          method: "POST",
          idempotencyKey: key,
          body,
        },
      );
      if (!res.ok) {
        notify.error({ title: res.message });
        return;
      }

      const modeSnapshot = recallDialogMode;
      const assigneeNameSnapshot = filteredAssigneeName;
      resetRecallModalState();
      setSelectedCycleIds([]);

      if (res.data.affected_count > 0) {
        notify.success({
          title:
            modeSnapshot === "ASSIGNEE"
              ? `Đã rút ${res.data.affected_count} hồ sơ của ${assigneeNameSnapshot} về Kho chung`
              : `Đã rút ${res.data.affected_count} hồ sơ đã chọn về Kho chung`,
          description: pausedAutoDispatch
            ? `Đã đồng thời tạm tắt Nhận Lead tự động (Telesale) của ${assigneeNameSnapshot}.`
            : res.data.skipped_cycle_ids.length > 0
              ? `${res.data.skipped_cycle_ids.length} hồ sơ bỏ qua do trạng thái không còn phù hợp.`
              : undefined,
        });
      } else {
        notify.info({
          title:
            modeSnapshot === "ASSIGNEE"
              ? `${assigneeNameSnapshot} hiện không còn hồ sơ đang mở để rút về Kho chung.`
              : "Không có hồ sơ nào phù hợp để rút về Kho chung.",
          description: pausedAutoDispatch
            ? `Đã tạm tắt Nhận Lead tự động (Telesale) của ${assigneeNameSnapshot}.`
            : undefined,
        });
      }

      await loadQueue();
      if (pausedAutoDispatch || modeSnapshot === "ASSIGNEE") {
        await loadWeights();
      }
    } finally {
      recallInFlightRef.current = false;
      setRecallBusy(false);
    }
  };
  const activeTelesaleCount =
    typeof weightsData?.active_telesale_count === "number"
      ? weightsData.active_telesale_count
      : weightsData
        ? weightsData.items.filter(
            (i) =>
              i.is_telesale === true &&
              i.auto_dispatch_enabled &&
              i.allocation_weight > 0,
          ).length
        : null;

  const weightDepartmentOptions = useMemo(
    () => extractWeightDepartmentOptions(weightsData?.items ?? []),
    [weightsData],
  );

  const weightsPageResult = useMemo(
    () =>
      filterAndPaginateWeights(weightsData?.items ?? [], {
        search: weightsSearch,
        department: weightsDeptFilter,
        onlyEnabled: weightsOnlyEnabled,
        onlyTelesale: weightsOnlyTelesale,
        page: weightsPage,
        pageSize: WEIGHTS_PAGE_SIZE,
      }),
    [
      weightsData,
      weightsDeptFilter,
      weightsOnlyEnabled,
      weightsOnlyTelesale,
      weightsPage,
      weightsSearch,
    ],
  );

  const handleSaveWeight = async (item: CrmDispatchWeightItem) => {
    if (!canEditWeights) return;
    const draft = weightDrafts[item.app_user_id];
    if (!draft) return;

    const normalizedWeight = parseAllocationWeightInput(draft.allocation_weight);
    if (normalizedWeight === null) {
      notify.warning({
        title: "Trọng số không được để trống và phải nằm trong khoảng 0 đến 10.",
      });
      return;
    }

    let maxOpenAssigned: number | null = null;
    const capTrimmed = draft.max_open_assigned.trim();
    if (capTrimmed !== "") {
      const parsedCap = Number(capTrimmed);
      if (
        !Number.isInteger(parsedCap) ||
        parsedCap < 1 ||
        parsedCap > 5000
      ) {
        notify.warning({
          title: "Giới hạn đang mở phải là số nguyên từ 1 đến 5000 (hoặc để trống).",
        });
        return;
      }
      maxOpenAssigned = parsedCap;
    }

    setSavingWeightUserId(item.app_user_id);
    const key = newIdempotencyKey("weight");
    const res = await crmJsonRequest<{ weight: Record<string, unknown> }>(
      "/api/crm/dispatch-weights",
      {
        method: "POST",
        idempotencyKey: key,
        body: {
          target_app_user_id: item.app_user_id,
          allocation_weight: normalizedWeight,
          auto_dispatch_enabled: draft.auto_dispatch_enabled,
          ...(canManageTelesale
            ? { is_telesale: Boolean(draft.is_telesale) }
            : {}),
          max_open_assigned: maxOpenAssigned,
          note: item.note ?? null,
          expected_version: item.version,
          idempotency_key: key,
        },
      },
    );
    setSavingWeightUserId(null);
    if (!res.ok) {
      notify.error({ title: res.message });
      if (res.code === "VERSION_CONFLICT") {
        await loadWeights();
      }
      return;
    }
    notify.success({
      title: `Đã lưu cấu hình Telesale & trọng số cho ${item.display_name}`,
    });
    await loadWeights();
  };

  // =========================================================================
  // TAB 2: Đối soát Ghi công MKT–QLDA (Manager/Admin only)
  // =========================================================================
  const [reconcileStatus, setReconcileStatus] =
    useState<CrmReconcileStatus>("PENDING_RECONCILE");
  const [reconcilePage, setReconcilePage] = useState(1);
  const [reconcileItems, setReconcileItems] = useState<CrmReconcileItem[]>(
    initialReconcileItems ?? [],
  );
  const [reconcilePagination, setReconcilePagination] = useState<CrmPagination>({
    page: 1,
    page_size: RECONCILE_PAGE_SIZE,
    total_count: initialReconcileItems?.length ?? 0,
    total_pages: 1,
  });
  const skipInitialReconcileFetchRef = useRef(initialReconcileItems !== undefined);
  const [reconcileLoading, setReconcileLoading] = useState(false);
  const [reconcileError, setReconcileError] = useState<string | null>(null);

  const [resolveDialog, setResolveDialog] = useState<{
    item: CrmReconcileItem;
    decision: "APPROVE" | "REJECT";
  } | null>(null);
  const [resolveReason, setResolveReason] = useState("");
  const [resolveBusy, setResolveBusy] = useState(false);

  const loadReconcile = useCallback(
    async (status: CrmReconcileStatus, targetPage: number) => {
      if (!canResolveDisputes) return;
      setReconcileLoading(true);
      setReconcileError(null);
      const params = new URLSearchParams({
        status,
        page: String(targetPage),
        page_size: String(RECONCILE_PAGE_SIZE),
      });
      const res = await crmApiFetch<ReconcileListPayload>(
        `/api/crm/reconcile?${params.toString()}`,
      );
      setReconcileLoading(false);
      if (!res.ok) {
        setReconcileError(res.message);
        return;
      }
      setReconcileItems(res.data.items);
      setReconcilePagination(res.data.pagination);
    },
    [canResolveDisputes],
  );

  useEffect(() => {
    if (!canResolveDisputes || activeTab !== "reconcile") return;
    if (skipInitialReconcileFetchRef.current) {
      skipInitialReconcileFetchRef.current = false;
      return;
    }
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      void loadReconcile(reconcileStatus, reconcilePage);
    });
    return () => {
      cancelled = true;
    };
  }, [activeTab, canResolveDisputes, loadReconcile, reconcilePage, reconcileStatus]);

  const handleSubmitResolve = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!resolveDialog) return;
    const trimmedReason = resolveReason.trim();
    if (trimmedReason.length < 3) {
      notify.warning({ title: "Lý do đối soát phải có tối thiểu 3 ký tự." });
      return;
    }
    setResolveBusy(true);
    const res = await crmJsonRequest<Record<string, unknown>>(
      `/api/crm/reconcile/${resolveDialog.item.conversion_id}/resolve`,
      {
        method: "POST",
        idempotencyKey: newIdempotencyKey("rec"),
        body: {
          expected_version: resolveDialog.item.version,
          decision: resolveDialog.decision,
          reason: trimmedReason,
          entry_id: resolveDialog.item.candidate_entry_id ?? null,
        },
      },
    );
    setResolveBusy(false);
    if (!res.ok) {
      notify.error({ title: res.message });
      if (
        res.code === "VERSION_CONFLICT" ||
        res.code === "CONVERSION_NOT_PENDING_RECONCILE"
      ) {
        setResolveDialog(null);
        await loadReconcile(reconcileStatus, reconcilePage);
      }
      return;
    }
    const recSynced = Boolean(res.data?.entry_recruiter_updated);
    notify.success({
      title:
        resolveDialog.decision === "APPROVE"
          ? recSynced
            ? "Đã duyệt ghi công và chuyển nguồn tuyển cho nhân sự phụ trách"
            : "Đã duyệt đối soát ghi công"
          : "Đã từ chối ghi công",
    });
    setResolveDialog(null);
    setResolveReason("");
    await loadReconcile(reconcileStatus, reconcilePage);
  };

  // Manager Attribution Disputes state (tab=reconcile, non-BOD only)
  const [disputeStatus, setDisputeStatus] =
    useState<CrmAttributionDisputeFilterStatus>("OPEN");
  const [disputePage, setDisputePage] = useState(1);
  const [disputeItems, setDisputeItems] = useState<CrmAttributionDisputeItem[]>(
    initialDisputes ?? [],
  );
  const [disputeTotal, setDisputeTotal] = useState<number>(
    initialDisputes?.length ?? 0,
  );
  const [disputeLoading, setDisputeLoading] = useState(false);
  const [disputeError, setDisputeError] = useState<string | null>(null);
  const [disputeNotes, setDisputeNotes] = useState<Record<string, string>>({});
  const [resolvingDisputeId, setResolvingDisputeId] = useState<string | null>(null);

  const loadDisputes = useCallback(
    async (status: CrmAttributionDisputeFilterStatus, targetPage: number) => {
      if (!canResolveDisputes) return;
      setDisputeLoading(true);
      setDisputeError(null);
      const params = new URLSearchParams({
        status,
        page: String(targetPage),
        page_size: String(DISPUTE_PAGE_SIZE),
      });
      const res = await crmApiFetch<CrmAttributionDisputeListResponse>(
        `/api/crm/disputes?${params.toString()}`,
      );
      setDisputeLoading(false);
      if (!res.ok) {
        setDisputeError(res.message);
        return;
      }
      setDisputeItems(res.data.items);
      setDisputeTotal(res.data.total);
    },
    [canResolveDisputes],
  );

  useEffect(() => {
    if (!canResolveDisputes || activeTab !== "reconcile") return;
    if (skipInitialDisputesFetchRef.current) {
      skipInitialDisputesFetchRef.current = false;
      return;
    }
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      void loadDisputes(disputeStatus, disputePage);
    });
    return () => {
      cancelled = true;
    };
  }, [activeTab, canResolveDisputes, disputePage, disputeStatus, loadDisputes]);

  const handleResolveDispute = async (
    dispute: CrmAttributionDisputeItem,
    decision: CrmAttributionDisputeDecision,
  ) => {
    const note = (disputeNotes[dispute.dispute_id] ?? "").trim();
    if (note.length < 3) {
      notify.warning({
        title: "Vui lòng nhập ghi chú xét duyệt tối thiểu 3 ký tự.",
      });
      return;
    }
    setResolvingDisputeId(dispute.dispute_id);
    const key = newIdempotencyKey("dispute_res");
    const res = await crmJsonRequest<CrmResolveAttributionDisputeResult>(
      `/api/crm/disputes/${dispute.dispute_id}/resolve`,
      {
        method: "POST",
        idempotencyKey: key,
        body: {
          expected_version: dispute.version,
          decision,
          resolution_note: note,
          idempotency_key: key,
        },
      },
    );
    setResolvingDisputeId(null);
    if (!res.ok) {
      notify.error({
        title: "Chưa xử lý được khiếu nại ghi công",
        description: res.message,
      });
      if (res.code === "VERSION_CONFLICT" || res.code === "DISPUTE_NOT_OPEN") {
        await loadDisputes(disputeStatus, disputePage);
      }
      return;
    }
    const recSynced = Boolean(res.data?.entry_recruiter_updated);
    notify.success({
      title:
        decision === "APPROVE_CLAIMANT"
          ? recSynced
            ? "Đã duyệt khiếu nại và tự động chuyển nguồn tuyển NLĐ cho người khiếu nại"
            : "Đã chấp nhận chuyển ghi công cho người khiếu nại"
          : "Đã bác khiếu nại ghi công",
    });
    if (typeof window !== "undefined") {
      window.dispatchEvent(new Event("bi:crm-notifications-changed"));
    }
    setDisputeNotes((prev) => {
      const next = { ...prev };
      delete next[dispute.dispute_id];
      return next;
    });
    await Promise.all([
      loadDisputes(disputeStatus, disputePage),
      loadReconcile(reconcileStatus, reconcilePage),
    ]);
  };

  // =========================================================================
  // TAB 3: Cấu hình Tag Màu & Chính sách Động (Manager/Admin only)
  // =========================================================================
  const [tagsList, setTagsList] = useState<CrmTag[]>(initialTags ?? []);
  const [tagsLoading, setTagsLoading] = useState(false);
  const [editingTag, setEditingTag] = useState<CrmTag | null>(null);
  const [tagCode, setTagCode] = useState("");
  const [tagLabel, setTagLabel] = useState("");
  const [tagColorKey, setTagColorKey] = useState<CrmTagColorKey>("blue");
  const [tagStageHint, setTagStageHint] = useState<CrmStage | "">("");
  const [tagSortOrder, setTagSortOrder] = useState("100");
  const [tagActive, setTagActive] = useState(true);
  const [tagBusy, setTagBusy] = useState(false);

  const [policySettings, setPolicySettings] = useState<CrmPolicySettings | null>(
    initialPolicyData ?? null,
  );
  const [policyLoading, setPolicyLoading] = useState(false);
  const [policyError, setPolicyError] = useState<string | null>(null);
  const [policyForm, setPolicyForm] = useState(() => {
    const p4 = (initialPolicyData ?? null) as
      | (CrmPolicySettings & Partial<CrmPhase4PolicyFields>)
      | null;
    return {
      lead_protection_window_days: String(p4?.lead_protection_window_days ?? 14),
      appointment_protection_grace_days: String(
        p4?.appointment_protection_grace_days ?? 3,
      ),
      handoff_auto_match_days: String(p4?.handoff_auto_match_days ?? 7),
      unworked_reclaim_hours: String(p4?.unworked_reclaim_hours ?? 24),
      default_offboarding_cooldown_days: String(
        p4?.default_offboarding_cooldown_days ?? 30,
      ),
      recare_cooldown_after_closed_cycle_days: String(
        p4?.recare_cooldown_after_closed_cycle_days ?? 30,
      ),
      excluded_leave_reason_keywords: [
        ...(p4?.excluded_leave_reason_keywords ?? []),
      ] as string[],
      auto_assign_offboarding_to_recruiter:
        p4?.auto_assign_offboarding_to_recruiter ?? true,
      recruiter_offboarding_priority_days: String(
        p4?.recruiter_offboarding_priority_days ?? 3,
      ),
      auto_assign_web_lead_to_pm: p4?.auto_assign_web_lead_to_pm ?? true,
      web_lead_pm_priority_days: String(p4?.web_lead_pm_priority_days ?? 3),
      auto_weighted_dispatch_enabled: p4?.auto_weighted_dispatch_enabled ?? false,
      auto_assign_vendor_offboarding_to_pm:
        p4?.auto_assign_vendor_offboarding_to_pm ?? false,
      vendor_offboarding_pm_priority_days: String(
        p4?.vendor_offboarding_pm_priority_days ?? 7,
      ),
      vendor_offboarding_pm_daily_cap: String(
        p4?.vendor_offboarding_pm_daily_cap ?? 15,
      ),
      auto_assign_ads_lead_to_telesale:
        p4?.auto_assign_ads_lead_to_telesale ?? true,
      reason: "",
    };
  });
  const [policyBusy, setPolicyBusy] = useState(false);

  // Channel Accounts (Full Admin / CRM_ADMIN only)
  const [channelsList, setChannelsList] = useState<CrmChannelAccountItem[]>([]);
  const [channelsLoading, setChannelsLoading] = useState(false);
  const [channelsError, setChannelsError] = useState<string | null>(null);
  const [channelDialogOpen, setChannelDialogOpen] = useState(false);
  const [editingChannel, setEditingChannel] = useState<CrmChannelAccountItem | null>(
    null,
  );
  const [chKind, setChKind] = useState<CrmChannelKind>("ZALO_OA");
  const [chExternalId, setChExternalId] = useState("");
  const [chDisplayName, setChDisplayName] = useState("");
  const [chAppId, setChAppId] = useState("");
  const [chBotAppId, setChBotAppId] = useState("");
  const [chAccessToken, setChAccessToken] = useState("");
  const [chRefreshToken, setChRefreshToken] = useState("");
  const [chTokenExpiresInput, setChTokenExpiresInput] = useState("");
  const [chZnsTemplateId, setChZnsTemplateId] = useState("");
  const [chOaPublicUrl, setChOaPublicUrl] = useState("");
  const [chBranchId, setChBranchId] = useState("");
  const [chRoutingMode, setChRoutingMode] =
    useState<CrmChannelRoutingMode>("BRANCH_WEIGHTED_POOL");
  const [chCustomPoolUserIds, setChCustomPoolUserIds] = useState<string[]>([]);
  const [chRouteByProjectBranch, setChRouteByProjectBranch] = useState(false);
  const [chDefaultProjectId, setChDefaultProjectId] = useState("");
  const [chActive, setChActive] = useState(true);
  const [chBusy, setChBusy] = useState(false);

  const canAdminPolicy = fullAccess?.can_admin_crm === true;

  const syncPolicyForm = useCallback((p: CrmPolicySettings) => {
    const p4 = p as CrmPolicySettings & Partial<CrmPhase4PolicyFields>;
    setPolicySettings(p);
    setPolicyForm({
      lead_protection_window_days: String(p.lead_protection_window_days),
      appointment_protection_grace_days: String(p.appointment_protection_grace_days),
      handoff_auto_match_days: String(p.handoff_auto_match_days),
      unworked_reclaim_hours: String(p.unworked_reclaim_hours),
      default_offboarding_cooldown_days: String(p.default_offboarding_cooldown_days),
      recare_cooldown_after_closed_cycle_days: String(
        p.recare_cooldown_after_closed_cycle_days,
      ),
      excluded_leave_reason_keywords: [...p.excluded_leave_reason_keywords],
      auto_assign_offboarding_to_recruiter:
        p4.auto_assign_offboarding_to_recruiter ?? true,
      recruiter_offboarding_priority_days: String(
        p4.recruiter_offboarding_priority_days ?? 3,
      ),
      auto_assign_web_lead_to_pm: p4.auto_assign_web_lead_to_pm ?? true,
      web_lead_pm_priority_days: String(p4.web_lead_pm_priority_days ?? 3),
      auto_weighted_dispatch_enabled: p4.auto_weighted_dispatch_enabled ?? false,
      auto_assign_vendor_offboarding_to_pm:
        p4.auto_assign_vendor_offboarding_to_pm ?? false,
      vendor_offboarding_pm_priority_days: String(
        p4.vendor_offboarding_pm_priority_days ?? 7,
      ),
      vendor_offboarding_pm_daily_cap: String(
        p4.vendor_offboarding_pm_daily_cap ?? 15,
      ),
      auto_assign_ads_lead_to_telesale:
        p4.auto_assign_ads_lead_to_telesale ?? true,
      reason: "",
    });
  }, []);

  const loadSettingsData = useCallback(async () => {
    if (!canManageCrm) return;
    setTagsLoading(true);
    setPolicyLoading(true);
    setPolicyError(null);

    const [tagsRes, policyRes] = await Promise.all([
      crmApiFetch<{ items: CrmTag[] }>("/api/crm/tags?include_inactive=true"),
      crmApiFetch<CrmPolicyAndPresets>("/api/crm/policy"),
    ]);

    setTagsLoading(false);
    setPolicyLoading(false);

    if (tagsRes.ok) {
      setTagsList(tagsRes.data.items);
    }
    if (policyRes.ok) {
      syncPolicyForm(policyRes.data.policy);
    } else {
      setPolicyError(policyRes.message);
    }
  }, [canManageCrm, syncPolicyForm]);

  const loadChannels = useCallback(async () => {
    if (!canManageCrm || !canAdminPolicy) return;
    setChannelsLoading(true);
    setChannelsError(null);
    const res = await crmApiFetch<{
      items: CrmChannelAccountItem[];
      is_admin_view: boolean;
    }>("/api/crm/channels?include_inactive=true");
    setChannelsLoading(false);
    if (!res.ok) {
      setChannelsError(crmInboxErrorMessage(res.code, res.message));
      return;
    }
    setChannelsList(res.data.items);
  }, [canAdminPolicy, canManageCrm]);

  useEffect(() => {
    if (!canManageCrm || activeTab !== "settings" || !canAdminPolicy) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      void loadChannels();
    });
    return () => {
      cancelled = true;
    };
  }, [activeTab, canAdminPolicy, canManageCrm, loadChannels]);

  const openChannelModal = (ch: CrmChannelAccountItem | null) => {
    setEditingChannel(ch);
    setChKind(ch?.channel_kind ?? "ZALO_OA");
    setChExternalId(ch?.external_account_id ?? "");
    setChDisplayName(ch?.display_name ?? "");
    setChAppId(ch?.app_id ?? "");
    setChBotAppId(ch?.bot_app_id ?? "");
    setChAccessToken("");
    setChRefreshToken("");
    setChTokenExpiresInput(
      ch?.token_expires_at
        ? toLocalDatetimeInputValue(new Date(ch.token_expires_at))
        : "",
    );
    setChZnsTemplateId(ch?.zns_invite_template_id ?? "");
    setChOaPublicUrl(ch?.oa_public_url ?? "");
    setChBranchId(ch?.branch_id ?? "");
    setChRoutingMode(ch?.routing_mode ?? "BRANCH_WEIGHTED_POOL");
    setChCustomPoolUserIds(ch?.custom_pool_user_ids ?? []);
    setChRouteByProjectBranch(Boolean(ch?.route_by_project_branch));
    setChDefaultProjectId(ch?.default_project_id ?? "");
    setChActive(ch ? ch.active : true);
    setChannelDialogOpen(true);
  };

  const handleSaveChannel = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!canAdminPolicy) return;
    const tokenExpiresIso = chTokenExpiresInput.trim()
      ? vnLocalDatetimeToIso(chTokenExpiresInput)
      : null;

    setChBusy(true);
    const key = newIdempotencyKey("channel");
    const res = await crmJsonRequest<{ channel_account: CrmChannelAccountItem }>(
      "/api/crm/channels",
      {
        method: "POST",
        idempotencyKey: key,
        body: {
          channel_account_id: editingChannel?.channel_account_id ?? null,
          expected_version: editingChannel ? editingChannel.version : null,
          channel_kind: chKind,
          external_account_id: chExternalId.trim(),
          display_name: chDisplayName.trim(),
          app_id: chAppId.trim() || null,
          bot_app_id: chBotAppId.trim() || null,
          access_token: chAccessToken.trim() || null,
          refresh_token: chRefreshToken.trim() || null,
          token_expires_at: tokenExpiresIso,
          zns_invite_template_id: chZnsTemplateId.trim() || null,
          oa_public_url: chOaPublicUrl.trim() || null,
          branch_id: chBranchId || null,
          routing_mode: chRoutingMode,
          custom_pool_user_ids:
            chRoutingMode === "CUSTOM_AGENT_POOL" ? chCustomPoolUserIds : [],
          route_by_project_branch: chRouteByProjectBranch,
          default_project_id: chDefaultProjectId || null,
          active: chActive,
          idempotency_key: key,
        },
      },
    );
    setChBusy(false);
    if (!res.ok) {
      notify.error({
        title: "Không lưu được cấu hình kênh",
        description: crmInboxErrorMessage(res.code, res.message),
      });
      if (res.code === "VERSION_CONFLICT") {
        await loadChannels();
      }
      return;
    }
    notify.success({
      title: editingChannel
        ? `Đã cập nhật kênh "${res.data.channel_account.display_name}"`
        : `Đã kết nối kênh "${res.data.channel_account.display_name}"`,
    });
    setChannelDialogOpen(false);
    setChAccessToken("");
    setChRefreshToken("");
    await loadChannels();
  };

  useEffect(() => {
    if (!canManageCrm || activeTab !== "settings") return;
    if (skipInitialPolicyFetchRef.current) {
      skipInitialPolicyFetchRef.current = false;
      return;
    }
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      void loadSettingsData();
    });
    return () => {
      cancelled = true;
    };
  }, [activeTab, canManageCrm, loadSettingsData]);

  const resetTagForm = () => {
    setEditingTag(null);
    setTagCode("");
    setTagLabel("");
    setTagColorKey("blue");
    setTagStageHint("");
    setTagSortOrder("100");
    setTagActive(true);
  };

  const selectTagForEdit = (tag: CrmTag) => {
    setEditingTag(tag);
    setTagCode(tag.code);
    setTagLabel(tag.label);
    setTagColorKey(tag.color_key);
    setTagStageHint(tag.stage_hint ?? "");
    setTagSortOrder(String(tag.sort_order));
    setTagActive(tag.active);
  };

  const handleSaveTag = async (event: React.FormEvent) => {
    event.preventDefault();
    const cleanCode = (editingTag?.is_system_seed ? editingTag.code : tagCode)
      .trim()
      .toUpperCase();
    const cleanLabel = tagLabel.trim();
    if (!cleanCode || !cleanLabel) {
      notify.warning({ title: "Vui lòng nhập đầy đủ Mã Tag và Nhãn hiển thị." });
      return;
    }
    setTagBusy(true);
    const res = await crmJsonRequest<{ tag: CrmTag }>("/api/crm/tags", {
      method: "POST",
      idempotencyKey: newIdempotencyKey("tag"),
      body: {
        tag_id: editingTag?.tag_id ?? null,
        expected_version: editingTag ? editingTag.version : null,
        code: cleanCode,
        label: cleanLabel,
        color_key: tagColorKey,
        stage_hint: tagStageHint || null,
        sort_order: Number(tagSortOrder || 100),
        active: tagActive,
      },
    });
    setTagBusy(false);
    if (!res.ok) {
      notify.error({ title: res.message });
      if (res.code === "VERSION_CONFLICT") {
        await loadSettingsData();
      }
      return;
    }
    notify.success({
      title: editingTag
        ? `Đã cập nhật Tag "${res.data.tag.label}"`
        : `Đã tạo Tag "${res.data.tag.label}"`,
    });
    resetTagForm();
    await Promise.all([loadSettingsData(), refreshCatalogs()]);
  };

  const handleSavePolicy = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!policySettings || !canAdminPolicy) return;
    const x1Days = Number(policyForm.recruiter_offboarding_priority_days);
    const x2Days = Number(policyForm.web_lead_pm_priority_days);
    const x3Days = Number(policyForm.vendor_offboarding_pm_priority_days) || 7;
    const x3DailyCap = Number(policyForm.vendor_offboarding_pm_daily_cap) || 15;
    if (!Number.isInteger(x1Days) || x1Days < 1 || x1Days > 90) {
      notify.warning({
        title: "Số ngày ưu tiên Người tuyển gốc phải là số nguyên từ 1 đến 90.",
      });
      return;
    }
    if (!Number.isInteger(x2Days) || x2Days < 1 || x2Days > 90) {
      notify.warning({
        title: "Số ngày ưu tiên QLDA dự án (đơn Web) phải là số nguyên từ 1 đến 90.",
      });
      return;
    }
    setPolicyBusy(true);
    const res = await crmJsonRequest<{ policy: CrmPolicySettings }>("/api/crm/policy", {
      method: "PATCH",
      idempotencyKey: newIdempotencyKey("policy"),
      body: {
        expected_version: policySettings.version,
        lead_protection_window_days: Number(policyForm.lead_protection_window_days),
        appointment_protection_grace_days: Number(
          policyForm.appointment_protection_grace_days,
        ),
        handoff_auto_match_days: Number(policyForm.handoff_auto_match_days),
        unworked_reclaim_hours: Number(policyForm.unworked_reclaim_hours),
        default_offboarding_cooldown_days: Number(
          policyForm.default_offboarding_cooldown_days,
        ),
        recare_cooldown_after_closed_cycle_days: Number(
          policyForm.recare_cooldown_after_closed_cycle_days,
        ),
        excluded_leave_reason_keywords: [],
        allow_agent_self_claim_queue: false,
        auto_assign_offboarding_to_recruiter:
          policyForm.auto_assign_offboarding_to_recruiter,
        recruiter_offboarding_priority_days: x1Days,
        auto_assign_web_lead_to_pm: policyForm.auto_assign_web_lead_to_pm,
        web_lead_pm_priority_days: x2Days,
        auto_weighted_dispatch_enabled: policyForm.auto_weighted_dispatch_enabled,
        auto_assign_vendor_offboarding_to_pm: false,
        vendor_offboarding_pm_priority_days: x3Days,
        vendor_offboarding_pm_daily_cap: x3DailyCap,
        auto_assign_ads_lead_to_telesale:
          policyForm.auto_assign_ads_lead_to_telesale,
        reason: policyForm.reason.trim() || null,
      },
    });
    setPolicyBusy(false);
    if (!res.ok) {
      notify.error({ title: res.message });
      if (res.code === "VERSION_CONFLICT") {
        await loadSettingsData();
      }
      return;
    }
    syncPolicyForm(res.data.policy);
    notify.success({ title: "Đã lưu Chính sách bảo hộ & điều phối Lead động." });
  };

  // =========================================================================
  // TAB 3: Báo cáo hiệu suất (Manager / Admin / BOD — 0-PII)
  // =========================================================================
  const [analyticsFilters, setAnalyticsFilters] = useState({
    date_from: "",
    date_to: "",
    source_channel: "" as CrmSourceChannel | "",
    project_id: "",
  });
  const [analyticsData, setAnalyticsData] = useState<CrmAnalyticsSummary | null>(
    null,
  );
  const [analyticsLoading, setAnalyticsLoading] = useState(false);
  const [analyticsError, setAnalyticsError] = useState<string | null>(null);
  const [analyticsMatrixScope, setAnalyticsMatrixScope] =
    useState<CrmAnalyticsMatrixScope>("TELESALE");
  const [selectedAnalyticsStaffId, setSelectedAnalyticsStaffId] = useState<
    string | null
  >(null);

  const loadAnalytics = useCallback(
    async (f: typeof analyticsFilters) => {
      if (!access.canViewBodAnalytics && !canManageCrm) return;
      setAnalyticsLoading(true);
      setAnalyticsError(null);
      const params = new URLSearchParams();
      if (f.date_from) params.set("date_from", f.date_from);
      if (f.date_to) params.set("date_to", f.date_to);
      if (f.source_channel) params.set("source_channel", f.source_channel);
      if (f.project_id) params.set("project_id", f.project_id);

      const query = params.toString();
      const res = await crmApiFetch<CrmAnalyticsSummary>(
        query ? `/api/crm/analytics?${query}` : "/api/crm/analytics",
      );
      setAnalyticsLoading(false);
      if (!res.ok) {
        setAnalyticsError(res.message);
        return;
      }
      setAnalyticsData(res.data);
    },
    [access.canViewBodAnalytics, canManageCrm],
  );

  const handleApplyAnalyticsPreset = (preset: CrmAnalyticsDatePresetKey) => {
    const range = computeCrmAnalyticsDatePreset(preset);
    const nextFilters = {
      ...analyticsFilters,
      date_from: range.date_from,
      date_to: range.date_to,
    };
    setAnalyticsFilters(nextFilters);
    void loadAnalytics(nextFilters);
  };

  const activeAnalyticsPreset = useMemo(
    () =>
      matchCrmAnalyticsDatePreset(
        analyticsFilters.date_from || analyticsData?.date_from || "",
        analyticsFilters.date_to || analyticsData?.date_to || "",
      ),
    [
      analyticsData?.date_from,
      analyticsData?.date_to,
      analyticsFilters.date_from,
      analyticsFilters.date_to,
    ],
  );

  const analyticsStaffMatrixResult = useMemo(
    () =>
      filterAnalyticsStaffMatrix(analyticsData?.by_mkt_staff ?? [], {
        scope: analyticsMatrixScope,
        telesaleUserIds,
      }),
    [analyticsData?.by_mkt_staff, analyticsMatrixScope, telesaleUserIds],
  );

  const totalTeamMatrixAssigned = useMemo(
    () =>
      (analyticsData?.by_mkt_staff ?? []).reduce(
        (sum, row) => sum + (row.assigned_cycle_count ?? 0),
        0,
      ),
    [analyticsData?.by_mkt_staff],
  );

  const selectedAnalyticsStaffRow = useMemo(() => {
    if (!selectedAnalyticsStaffId || !analyticsData) return null;
    return (
      analyticsData.by_mkt_staff.find(
        (row) => row.app_user_id === selectedAnalyticsStaffId,
      ) ?? null
    );
  }, [analyticsData, selectedAnalyticsStaffId]);

  const selectedAnalyticsStaffWeight = useMemo(() => {
    if (!selectedAnalyticsStaffId || !weightsData) return null;
    return (
      weightsData.items.find(
        (item) => item.app_user_id === selectedAnalyticsStaffId,
      ) ?? null
    );
  }, [selectedAnalyticsStaffId, weightsData]);

  const selectedAnalyticsStaffMetrics = useMemo(() => {
    if (!selectedAnalyticsStaffRow) return null;
    return buildAgentQuickReportMetrics(
      selectedAnalyticsStaffRow,
      totalTeamMatrixAssigned,
    );
  }, [selectedAnalyticsStaffRow, totalTeamMatrixAssigned]);

  const selectedAnalyticsStaffIsTelesale = useMemo(() => {
    if (!selectedAnalyticsStaffRow) return false;
    return (
      selectedAnalyticsStaffRow.is_telesale === true ||
      telesaleUserIds.has(selectedAnalyticsStaffRow.app_user_id)
    );
  }, [selectedAnalyticsStaffRow, telesaleUserIds]);

  useEffect(() => {
    if (activeTab !== "analytics") return;
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      void loadAnalytics(analyticsFilters);
    });
    return () => {
      cancelled = true;
    };
    // Load when entering analytics tab; filter form submits explicitly.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab]);

  const maxChannelCycles = useMemo(
    () =>
      Math.max(
        1,
        ...(analyticsData?.by_source_channel ?? []).map((r) => r.cycle_count),
      ),
    [analyticsData],
  );
  const maxProjectCycles = useMemo(
    () =>
      Math.max(
        1,
        ...(analyticsData?.by_project ?? []).map((r) => r.cycle_count),
      ),
    [analyticsData],
  );
  const maxTagCycles = useMemo(
    () =>
      Math.max(1, ...(analyticsData?.by_tag ?? []).map((r) => r.cycle_count)),
    [analyticsData],
  );

  const commonPoolCount =
    poolCounts?.general_queued ?? poolCounts?.common_pool_queued ?? null;
  const vendorPoolCount = poolCounts?.vendor_offboarding_queued ?? null;
  const assignedActiveCount = poolCounts?.assigned_active ?? null;
  const stopCareProposedCount = poolCounts?.stop_care_proposed_count ?? 0;
  const stopCareArchivedCount = poolCounts?.stop_care_archived ?? null;
  const activePoolLabel =
    poolView === "COMMON_POOL"
      ? "Kho Lead chung"
      : poolView === "VENDOR_POOL"
        ? "Kho Vendor"
        : poolView === "ASSIGNED"
          ? "Đã giao nhân viên"
          : "Kho Ngừng chăm sóc";

  const renderWeightsSection = () => {
    const totalWeightsStaff = weightsData?.items.length ?? 0;
    return (
      <div
        ref={weightsSectionRef}
        id="crm-settings-weights-section"
        data-testid="crm-weights-panel"
      >
        <Card className="space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border/75 pb-3.5">
            <div className="min-w-0 flex-1 space-y-1">
              <h2 className="text-base font-semibold tracking-tight text-[var(--navy)]">
                {isBranchScopedManager
                  ? "Đội Telesale & Trọng số chia Lead (theo chi nhánh phụ trách)"
                  : "Đội Telesale & Trọng số chia Lead"}
              </h2>
              {isBranchScopedManager ? (
                <p className="text-xs text-muted">
                  Bạn có thể tự bật/tắt Nhận Lead tự động và điều chỉnh trọng số cho các Telesale thuộc chi nhánh mình phụ trách.
                </p>
              ) : null}
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
                <span>
                  Hiển thị{" "}
                  <strong className={`text-foreground ${styles.tabNums}`}>
                    {weightsPageResult.total}
                  </strong>
                  {weightsData && weightsPageResult.total !== totalWeightsStaff ? (
                    <>
                      {" "}
                      /{" "}
                      <strong className={styles.tabNums}>{totalWeightsStaff}</strong>
                    </>
                  ) : null}{" "}
                  nhân viên
                </span>
                {activeTelesaleCount !== null ? (
                  <StatusBadge
                    tone={activeTelesaleCount > 0 ? "success" : "warning"}
                    dot
                  >
                    Đội Telesale hoạt động: {activeTelesaleCount} người
                  </StatusBadge>
                ) : null}
                {weightsData ? (
                  <StatusBadge
                    tone={
                      weightsData.auto_weighted_dispatch_enabled ? "success" : "neutral"
                    }
                    dot
                  >
                    {weightsData.auto_weighted_dispatch_enabled
                      ? "Tự động đẩy Telesale sau thu hồi: ĐANG BẬT"
                      : "Tự động đẩy Telesale sau thu hồi: ĐANG TẮT"}
                  </StatusBadge>
                ) : null}
              </div>
            </div>
            <div className="shrink-0">
              <Button
                type="button"
                variant="outline"
                size="md"
                disabled={weightsLoading}
                onClick={() => void loadWeights()}
              >
                <RefreshCw
                  className={weightsLoading ? "h-4 w-4 animate-spin" : "h-4 w-4"}
                  aria-hidden="true"
                />
                Làm mới
              </Button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div className="relative flex-1 min-w-[240px]">
              <label htmlFor="weights-search" className="sr-only">
                Tìm theo mã NV, họ tên hoặc phòng ban
              </label>
              <Search
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted"
                aria-hidden="true"
              />
              <input
                id="weights-search"
                type="text"
                className={`${styles.inputControl} ${styles.inputControlWithIcon} w-full`}
                placeholder="Tìm nhân sự nội bộ theo mã NV (HRP...), họ tên hoặc phòng ban..."
                value={weightsSearch}
                onChange={(e) => {
                  setWeightsSearch(e.target.value);
                  setWeightsPage(1);
                }}
              />
            </div>

            <div className="w-full sm:w-56 shrink-0">
              <label htmlFor="weights-dept-filter" className="sr-only">
                Phòng ban
              </label>
              <select
                id="weights-dept-filter"
                aria-label="Phòng ban"
                data-testid="crm-weights-dept-filter"
                className={styles.inputControl}
                value={weightsDeptFilter}
                onChange={(e) => {
                  setWeightsDeptFilter(e.target.value);
                  setWeightsPage(1);
                }}
              >
                <option value="">Tất cả phòng ban</option>
                {weightDepartmentOptions.departments.map((dept) => (
                  <option key={dept} value={dept}>
                    {dept}
                  </option>
                ))}
                {weightDepartmentOptions.hasUnassigned ? (
                  <option value={WEIGHTS_UNASSIGNED_DEPT_VALUE}>
                    Chưa gắn phòng ban
                  </option>
                ) : null}
              </select>
            </div>

            <label className="inline-flex min-h-11 md:min-h-9 shrink-0 items-center gap-2 text-xs font-medium text-foreground cursor-pointer">
              <input
                type="checkbox"
                data-testid="crm-weights-only-telesale-filter"
                className={styles.checkboxTouch}
                checked={weightsOnlyTelesale}
                onChange={(e) => {
                  writeWeightsTelesaleOnly(e.target.checked);
                  setWeightsPage(1);
                }}
              />
              <span>Chỉ hiện Đội Telesale</span>
            </label>

            <label className="inline-flex min-h-11 md:min-h-9 shrink-0 items-center gap-2 text-xs font-medium text-foreground cursor-pointer">
              <input
                type="checkbox"
                data-testid="crm-weights-only-enabled-filter"
                className={styles.checkboxTouch}
                checked={weightsOnlyEnabled}
                onChange={(e) => {
                  setWeightsOnlyEnabled(e.target.checked);
                  setWeightsPage(1);
                }}
              />
              <span>Chỉ hiện đang bật Nhận tự động</span>
            </label>
          </div>

          {weightsData && !canEditWeights ? (
            <StatusBanner
              tone="info"
              title="Chế độ chỉ xem trọng số"
              dataTestId="crm-weights-readonly-banner"
            >
              Chỉ Quản trị CRM (Full Admin / CRM_ADMIN), Quản lý CRM (CRM_MANAGER) hoặc Ban Giám đốc (CRM_BOD_VIEWER) mới có quyền điều chỉnh trọng số chia Lead.
            </StatusBanner>
          ) : null}

          {weightsError ? <ErrorState detail={weightsError} /> : null}

          {weightsLoading && !weightsData ? (
            <div className="h-40 animate-pulse rounded-xl bg-surface-muted" />
          ) : !weightsError && weightsPageResult.total === 0 ? (
            <EmptyState
              title="Chưa có nhân viên nội bộ phù hợp"
              description="Danh sách hiển thị toàn bộ nhân sự nội bộ đang hoạt động để bật vai trò Telesale và chỉnh trọng số."
            />
          ) : (
            <div>
              <div className="overflow-x-auto rounded-2xl border border-border/80">
                <table className={`${DATA_TABLE_CLASS} ${styles.weightsTable}`}>
                  <thead className={DATA_TABLE_HEAD_CLASS}>
                    <tr>
                      <th className={DATA_TABLE_TH_CLASS}>
                        Nhân viên · Mã NV · Phòng ban
                      </th>
                      <th className={`${DATA_TABLE_TH_CLASS} text-center`}>
                        Telesale
                      </th>
                      <th className={DATA_TABLE_TH_CLASS}>Trọng số (0–10)</th>
                      <th className={`${DATA_TABLE_TH_CLASS} text-center`}>
                        Nhận tự động
                      </th>
                      <th className={DATA_TABLE_TH_CLASS}>Giới hạn mở</th>
                      <th className={`${DATA_TABLE_TH_CLASS} text-right`}>
                        Đang giữ / Quá hạn
                      </th>
                      <th className={`${DATA_TABLE_TH_CLASS} text-right`}>
                        7 ngày (Chia / Chốt)
                      </th>
                      <th className={`${DATA_TABLE_TH_CLASS} text-right`}>Lưu</th>
                    </tr>
                  </thead>
                  <tbody>
                    {weightsPageResult.pageItems.map((item) => {
                      const draft = weightDrafts[item.app_user_id] ?? {
                        allocation_weight: String(item.allocation_weight),
                        auto_dispatch_enabled: item.auto_dispatch_enabled,
                        is_telesale: Boolean(item.is_telesale),
                        max_open_assigned:
                          item.max_open_assigned === null
                            ? ""
                            : String(item.max_open_assigned),
                      };
                      const isSaving = savingWeightUserId === item.app_user_id;
                      const isDirty = isWeightDraftDirty(item, draft);
                      return (
                        <tr
                          key={item.app_user_id}
                          className={DATA_TABLE_ROW_CLASS}
                          data-testid={`crm-weight-row-${item.app_user_id}`}
                        >
                          <td
                            data-card-header="true"
                            className={`${DATA_TABLE_TD_CLASS} min-w-0`}
                          >
                            <div className="flex flex-col gap-0.5 min-w-0">
                              <span className="inline-flex flex-wrap items-center gap-1.5 font-semibold text-[var(--navy)]">
                                <span>{item.display_name}</span>
                                {item.is_telesale ? (
                                  <StatusBadge tone="primary">Telesale</StatusBadge>
                                ) : null}
                              </span>
                              <span className={`text-xs text-muted ${styles.tabNums}`}>
                                <span className="font-mono">
                                  {item.employee_code || "—"}
                                </span>{" "}
                                · {item.department_name || "Chưa gắn phòng ban"}
                              </span>
                              {(item.branch_names?.length ?? 0) > 0 ? (
                                <div className="flex flex-wrap gap-1 pt-0.5">
                                  {item.branch_names!.map((bName) => (
                                    <StatusBadge
                                      key={bName}
                                      tone="info"
                                      dataTestId="crm-weight-branch-badge"
                                    >
                                      {bName}
                                    </StatusBadge>
                                  ))}
                                </div>
                              ) : null}
                            </div>
                          </td>
                          <td
                            data-label="Telesale"
                            className={`${DATA_TABLE_TD_CLASS} text-center`}
                          >
                            <label
                              className={styles.checkboxTouchWrap}
                              title={
                                !canManageTelesale
                                  ? "Chỉ Admin hoặc Quản lý CRM mới có quyền bật/tắt vai trò Telesale"
                                  : undefined
                              }
                            >
                              <input
                                type="checkbox"
                                disabled={!canManageTelesale || isSaving}
                                data-testid={`crm-weight-telesale-${item.app_user_id}`}
                                aria-label={`Bật vai trò Telesale cho ${item.display_name}`}
                                className={styles.checkboxTouch}
                                checked={Boolean(draft.is_telesale)}
                                onChange={(e) =>
                                  setWeightDrafts((prev) => ({
                                    ...prev,
                                    [item.app_user_id]: {
                                      ...draft,
                                      is_telesale: e.target.checked,
                                    },
                                  }))
                                }
                              />
                            </label>
                          </td>
                          <td data-label="Trọng số (0–10)" className={DATA_TABLE_TD_CLASS}>
                            <input
                              type="number"
                              min={0}
                              max={10}
                              step="0.25"
                              disabled={!canEditWeights || isSaving}
                              data-testid={`crm-weight-input-${item.app_user_id}`}
                              aria-label={`Trọng số chia Lead của ${item.display_name}`}
                              className={`${styles.inputControl} ${styles.weightNumberInput} ${styles.tabNums}`}
                              value={draft.allocation_weight}
                              onChange={(e) =>
                                setWeightDrafts((prev) => ({
                                  ...prev,
                                  [item.app_user_id]: {
                                    ...draft,
                                    allocation_weight: e.target.value,
                                  },
                                }))
                              }
                            />
                          </td>
                          <td
                            data-label="Nhận tự động"
                            className={`${DATA_TABLE_TD_CLASS} text-center`}
                          >
                            <label className={styles.checkboxTouchWrap}>
                              <input
                                type="checkbox"
                                disabled={!canEditWeights || isSaving}
                                data-testid={`crm-weight-enabled-${item.app_user_id}`}
                                aria-label={`Bật nhận tự động cho ${item.display_name}`}
                                className={styles.checkboxTouch}
                                checked={draft.auto_dispatch_enabled}
                                onChange={(e) =>
                                  setWeightDrafts((prev) => ({
                                    ...prev,
                                    [item.app_user_id]: {
                                      ...draft,
                                      auto_dispatch_enabled: e.target.checked,
                                    },
                                  }))
                                }
                              />
                            </label>
                          </td>
                          <td data-label="Giới hạn mở" className={DATA_TABLE_TD_CLASS}>
                            <input
                              type="number"
                              min={1}
                              max={5000}
                              step={1}
                              placeholder="Không GH"
                              disabled={!canEditWeights || isSaving}
                              data-testid={`crm-weight-cap-${item.app_user_id}`}
                              aria-label={`Giới hạn đang mở của ${item.display_name}`}
                              className={`${styles.inputControl} ${styles.weightCapInput} ${styles.tabNums}`}
                              value={draft.max_open_assigned}
                              onChange={(e) =>
                                setWeightDrafts((prev) => ({
                                  ...prev,
                                  [item.app_user_id]: {
                                    ...draft,
                                    max_open_assigned: e.target.value,
                                  },
                                }))
                              }
                            />
                          </td>
                          <td
                            data-label="Đang giữ / Quá hạn"
                            className={`${DATA_TABLE_TD_CLASS} whitespace-nowrap text-right ${styles.tabNums}`}
                          >
                            <span className="inline-flex items-center justify-end gap-1.5">
                              <strong>{item.open_assigned_count}</strong>
                              <span className="text-muted">/</span>
                              {item.overdue_open_count > 0 ? (
                                <StatusBadge tone="danger">
                                  {item.overdue_open_count}
                                </StatusBadge>
                              ) : (
                                <span className="text-muted">0</span>
                              )}
                            </span>
                          </td>
                          <td
                            data-label="7 ngày (Chia / Chốt)"
                            className={`${DATA_TABLE_TD_CLASS} whitespace-nowrap text-right ${styles.tabNums}`}
                          >
                            <span>
                              {item.assigned_last_7d_count} /{" "}
                              <strong className="text-primary">
                                {item.converted_last_7d_count}
                              </strong>
                            </span>
                          </td>
                          <td
                            data-card-actions="true"
                            className={`${DATA_TABLE_TD_CLASS} whitespace-nowrap text-right`}
                          >
                            {canEditWeights ? (
                              <RowActionCluster>
                                <Button
                                  type="button"
                                  variant={isDirty ? "primary" : "outline"}
                                  size="sm"
                                  className="whitespace-nowrap"
                                  loading={isSaving}
                                  disabled={isSaving}
                                  data-dirty={isDirty ? "true" : "false"}
                                  data-testid={`crm-weight-save-${item.app_user_id}`}
                                  onClick={() => void handleSaveWeight(item)}
                                >
                                  <Save className="h-3.5 w-3.5" aria-hidden="true" />
                                  Lưu
                                </Button>
                              </RowActionCluster>
                            ) : (
                              <StatusBadge tone="neutral">Chỉ xem</StatusBadge>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <OffsetPager
                page={weightsPageResult.page}
                pageCount={weightsPageResult.pageCount}
                total={weightsPageResult.total}
                ariaLabel="Phân trang trọng số chia Lead"
                disabled={weightsLoading}
                onPageChange={(next) => setWeightsPage(next)}
              />
            </div>
          )}
        </Card>
      </div>
    );
  };

  return (
    <PageShell>
      <PageHeader
        title="Quản lý CRM"
        badge={
          isBodOnly ? (
            <StatusBadge tone="info" dot>
              Chế độ BOD
            </StatusBadge>
          ) : isDelegatedResolverOnly ? (
            <StatusBadge tone="primary" dot>
              Ủy quyền giải quyết khiếu nại
            </StatusBadge>
          ) : isBranchScopedManager ? (
            <StatusBadge
              tone="info"
              dot
              dataTestId="crm-branch-leader-scope-badge"
            >
              {formatBranchLeaderScopeBadge(managedBranches)}
            </StatusBadge>
          ) : null
        }
      />

      <div className={styles.workspace}>
        {/* Tab Strip */}
        <div className={styles.tabBarWrap}>
          <div role="tablist" aria-label="Phân hệ quản lý CRM" className={styles.tabTrack}>
            {visibleTabs.map((tab) => {
              const selected = activeTab === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  data-testid={`crm-tab-${tab.key}`}
                  className={styles.tabButton}
                  onClick={() => handleSelectTab(tab.key)}
                >
                  <span>{tab.label}</span>
                  {tab.key === "reconcile" &&
                  ((reconcileStatus === "PENDING_RECONCILE"
                    ? reconcilePagination.total_count
                    : 0) +
                    (disputeStatus === "OPEN" ? disputeTotal : 0)) > 0 ? (
                    <span className={styles.tabCountPill}>
                      {(reconcileStatus === "PENDING_RECONCILE"
                        ? reconcilePagination.total_count
                        : 0) + (disputeStatus === "OPEN" ? disputeTotal : 0)}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
        </div>

        {/* ================================================================= */}
        {/* TAB 1: ĐIỀU PHỐI KHO LEAD (3 SUB-VIEWS)                           */}
        {/* ================================================================= */}
        {canManageCrm && activeTab === "queue" ? (
          <div role="tabpanel" className={styles.workspace}>
            {/* 4 Interactive Pool Overview KPI Cards (outside Filter Card) */}
            <div
              role="group"
              aria-label="Phân kho điều phối"
              className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4"
            >
              <button
                type="button"
                data-testid="crm-pool-view-common"
                aria-pressed={poolView === "COMMON_POOL"}
                onClick={() => switchPoolView("COMMON_POOL")}
                className={`${styles.poolOverviewCard} rounded-2xl border bg-surface`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-[var(--navy)]">
                    Kho Lead chung
                  </span>
                </div>
                <span className={styles.poolOverviewCount}>
                  {commonPoolCount !== null ? commonPoolCount : "—"}
                </span>
                <span className="text-xs text-muted">
                  Chưa giao · sẵn sàng điều phối
                </span>
              </button>

              <button
                type="button"
                data-testid="crm-pool-view-vendor"
                aria-pressed={poolView === "VENDOR_POOL"}
                onClick={() => switchPoolView("VENDOR_POOL")}
                className={`${styles.poolOverviewCard} rounded-2xl border bg-surface`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-[var(--navy)]">
                    Kho Vendor
                  </span>
                  <StatusBadge tone="warning">Cấp phát chủ động</StatusBadge>
                </div>
                <span className={styles.poolOverviewCount}>
                  {vendorPoolCount !== null ? vendorPoolCount : "—"}
                </span>
                <span className="text-xs text-muted">
                  NLĐ Vendor nghỉ việc · không tự động chia
                </span>
              </button>

              <button
                type="button"
                data-testid="crm-pool-view-assigned"
                aria-pressed={poolView === "ASSIGNED"}
                onClick={() => switchPoolView("ASSIGNED")}
                className={`${styles.poolOverviewCard} rounded-2xl border bg-surface`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-[var(--navy)]">
                    Đã giao nhân viên
                  </span>
                  {stopCareProposedCount > 0 ? (
                    <span
                      data-testid="crm-pool-card-stop-care-proposed-badge"
                      className={styles.poolProposedBadge}
                    >
                      <span>{stopCareProposedCount}</span> đề xuất ngừng CS
                    </span>
                  ) : null}
                </div>
                <span className={styles.poolOverviewCount}>
                  {assignedActiveCount !== null ? assignedActiveCount : "—"}
                </span>
                <span className="text-xs text-muted">Đội ngũ đang tư vấn</span>
              </button>

              <button
                type="button"
                data-testid="crm-pool-view-stop-care"
                aria-pressed={poolView === "STOP_CARE"}
                onClick={() => switchPoolView("STOP_CARE")}
                className={`${styles.poolOverviewCard} rounded-2xl border bg-surface`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-[var(--navy)]">
                    Kho Ngừng chăm sóc
                  </span>
                </div>
                <span className={styles.poolOverviewCount}>
                  {stopCareArchivedCount !== null ? stopCareArchivedCount : "—"}
                </span>
                <span className="text-xs text-muted">
                  Lưu trữ không liên lạc / loại trừ
                </span>
              </button>
            </div>

            {/* Full-Width Bộ lọc danh sách Card (100% width — no right column squeezing controls) */}
            <Card className="space-y-4">
              <div
                data-testid="crm-queue-filter-card"
                className="flex flex-wrap items-center justify-between gap-3 border-b border-border/75 pb-3.5"
              >
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 min-w-0">
                  <h2 className="inline-flex items-center gap-2 text-base font-semibold tracking-tight text-[var(--navy)]">
                    <SlidersHorizontalIcon className="h-4 w-4 shrink-0 text-primary" />
                    <span>Bộ lọc danh sách</span>
                  </h2>
                  <span className="text-xs text-muted">
                    Đang hiển thị{" "}
                    <strong className={`text-foreground ${styles.tabNums}`}>
                      {queuePagination.total_count}
                    </strong>{" "}
                    hồ sơ trong{" "}
                    <strong className="text-foreground">{activePoolLabel}</strong>
                  </span>
                  <label className="inline-flex items-center gap-1.5 text-xs text-muted">
                    <span>Hiển thị</span>
                    <select
                      aria-label="Số hồ sơ mỗi trang"
                      data-testid="crm-queue-page-size-select"
                      disabled={queueLoading}
                      className="h-8 rounded-lg border border-border bg-surface px-2 text-xs font-medium text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 disabled:cursor-not-allowed disabled:opacity-50"
                      value={queuePageSize}
                      onChange={(e) => handleQueuePageSizeChange(e.target.value)}
                    >
                      {QUEUE_PAGE_SIZE_OPTIONS.map((size) => (
                        <option key={size} value={size}>
                          {size} hồ sơ / trang
                        </option>
                      ))}
                    </select>
                  </label>
                  {queueHasActiveFilters ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      data-testid="crm-queue-reset-filters-btn"
                      onClick={handleResetQueueFilters}
                    >
                      Đặt lại bộ lọc
                    </Button>
                  ) : null}
                </div>

                <div className="flex flex-wrap items-center gap-2 min-w-0 max-w-full">
                  {poolView === "COMMON_POOL" ? (
                    <div className="flex flex-wrap items-center gap-2 min-w-0 max-w-full">
                      <label className="inline-flex items-center gap-1.5 text-xs font-medium text-muted">
                        <span>Số lượng chia</span>
                        <input
                          type="number"
                          min={1}
                          max={200}
                          step={1}
                          aria-label="Số lượng chia cho đội Telesale"
                          data-testid="crm-auto-dispatch-count-input"
                          className={`${styles.inputControl} ${styles.dispatchCountInput} ${styles.tabNums}`}
                          value={autoDispatchCount}
                          onChange={(e) => setAutoDispatchCount(e.target.value)}
                        />
                      </label>
                      <Button
                        type="button"
                        variant="primary"
                        size="md"
                        loading={assignBusy}
                        disabled={assignBusy || activeTelesaleCount === 0}
                        title={
                          activeTelesaleCount === 0
                            ? "Chưa bật nhân sự Telesale hoạt động. Vào tab Cấu hình & Đội Telesale để thiết lập."
                            : undefined
                        }
                        data-testid="crm-auto-dispatch-weighted-btn"
                        onClick={() => void handleAutoDispatchWeighted()}
                      >
                        <Sparkles className="h-4 w-4" aria-hidden="true" />
                        Chia cho đội Telesale
                      </Button>
                      {CRM_LEGACY_COMMON_POOL_ACTIONS_ENABLED &&
                      selectedCycleIds.length === 0 ? (
                        <>
                          <Button
                            type="button"
                            variant="outline"
                            size="md"
                            loading={cleanupBusy}
                            disabled={
                              assignBusy ||
                              cleanupBusy ||
                              (commonPoolCount !== null
                                ? commonPoolCount === 0
                                : queuePagination.total_count === 0)
                            }
                            data-testid="crm-cleanup-standard-btn"
                            onClick={openCleanupStandardDialog}
                          >
                            <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                            Làm sạch &amp; Phân phối theo quy tắc
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            size="md"
                            loading={assignBusy}
                            disabled={assignBusy || queuePagination.total_count === 0}
                            data-testid="crm-assign-last-project-pm-btn"
                            onClick={() => void handleAssignToLastProjectPm()}
                          >
                            <UserCheck className="h-4 w-4" aria-hidden="true" />
                            Giao về QLDA dự án gần nhất
                          </Button>
                        </>
                      ) : null}
                    </div>
                  ) : null}
                  {poolView === "VENDOR_POOL" && selectedCycleIds.length === 0 ? (
                    <div className="flex flex-wrap items-center gap-2 min-w-0 max-w-full">
                      <CrmStaffFilterCombobox
                        id="vendor-batch-target-user"
                        dataTestId="crm-vendor-batch-assign-target"
                        ariaLabel="Chọn nhân viên nhận hồ sơ Kho Vendor"
                        placeholder="Chọn nhân viên nhận chủ động..."
                        includeEmptyOption={false}
                        allowClear
                        className="w-full sm:w-60"
                        triggerClassName="min-h-11 md:min-h-[2.375rem]"
                        assignees={sortedAssignees}
                        value={vendorBatchTargetUserId}
                        onChange={setVendorBatchTargetUserId}
                      />
                      <label className="inline-flex items-center gap-1.5 text-xs font-medium text-muted">
                        <span>SL</span>
                        <input
                          type="number"
                          min={1}
                          max={100}
                          step={1}
                          aria-label="Số lượng hồ sơ Kho Vendor cấp phát chủ động"
                          data-testid="crm-vendor-assign-count-input"
                          className={`${styles.inputControl} ${styles.dispatchCountInput} ${styles.tabNums}`}
                          value={vendorBatchCount}
                          onChange={(e) => setVendorBatchCount(e.target.value)}
                        />
                      </label>
                      <Button
                        type="button"
                        variant="primary"
                        size="md"
                        loading={assignBusy}
                        disabled={
                          assignBusy ||
                          !vendorBatchTargetUserId ||
                          queuePagination.total_count === 0
                        }
                        data-testid="crm-vendor-batch-assign-btn"
                        onClick={() => void handleVendorBatchAssign()}
                      >
                        <UserCheck className="h-4 w-4" aria-hidden="true" />
                        Giao chủ động
                      </Button>
                    </div>
                  ) : null}
                  {poolView === "ASSIGNED" && queueAssigneeFilter ? (
                    <Button
                      type="button"
                      variant="danger-outline"
                      size="md"
                      loading={recallBusy}
                      disabled={assignBusy || recallBusy}
                      data-testid="crm-assigned-recall-assignee-btn"
                      onClick={() => openRecallDialog("ASSIGNEE")}
                    >
                      <RotateCcw className="h-4 w-4" aria-hidden="true" />
                      Rút toàn bộ của {filteredAssigneeName} về Kho chung…
                    </Button>
                  ) : null}
                  {poolView === "ASSIGNED" ? (
                    <Button
                      type="button"
                      variant="danger-outline"
                      size="md"
                      loading={assignBusy}
                      data-testid="crm-reclaim-expired-btn"
                      onClick={() => void handleReclaimExpired()}
                    >
                      <RotateCcw className="h-4 w-4" aria-hidden="true" />
                      Thu hồi đầu việc quá hạn
                    </Button>
                  ) : null}
                  {poolView !== "STOP_CARE" && selectedCycleIds.length === 0 ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="md"
                      loading={rtwBusy}
                      disabled={assignBusy || cleanupBusy || rtwBusy}
                      data-testid="crm-audit-returned-to-work-btn"
                      onClick={openRtwAuditDialog}
                    >
                      <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                      Rà soát NLĐ đã đi làm lại
                    </Button>
                  ) : null}
                  <Button
                    type="button"
                    variant="outline"
                    size="md"
                    disabled={queueLoading}
                    onClick={() => void loadQueue()}
                  >
                    <RefreshCw
                      className={queueLoading ? "h-4 w-4 animate-spin" : "h-4 w-4"}
                      aria-hidden="true"
                    />
                    Làm mới
                  </Button>
                </div>
              </div>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  setQueuePage(1);
                  setQueueAppliedSearch(queueSearch);
                }}
                className="w-full space-y-3"
              >
                {/* COMMON_POOL Full-Width 5-Col Form Grid + Search Row */}
                {poolView === "COMMON_POOL" ? (
                  <>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
                      <div className={styles.fieldGroup}>
                        <label
                          htmlFor="pool-source-channel"
                          className={styles.fieldLabel}
                        >
                          Nguồn kênh
                        </label>
                        <select
                          id="pool-source-channel"
                          data-testid="crm-pool-source-filter"
                          className={styles.inputControl}
                          value={poolSourceChannel}
                          onChange={(e) => {
                            const nextSource = e.target.value as CrmSourceChannel | "";
                            setPoolSourceChannel(nextSource);
                            if (isOffboardingSubfilterDisabled(nextSource)) {
                              setPoolOriginKind("");
                              setPoolMinOffDays("");
                            }
                            setQueuePage(1);
                          }}
                        >
                          {POOL_SOURCE_FILTER_OPTIONS.map((opt) => (
                            <option key={opt.value || "ALL"} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className={styles.fieldGroup}>
                        <label
                          htmlFor="pool-origin-kind"
                          className={styles.fieldLabel}
                        >
                          Nguồn tuyển đợt cũ
                        </label>
                        <select
                          id="pool-origin-kind"
                          data-testid="crm-pool-origin-filter"
                          disabled={offboardingSubfilterDisabled}
                          title={
                            offboardingSubfilterDisabled
                              ? "Chỉ áp dụng khi lọc nguồn NLĐ cũ nghỉ"
                              : undefined
                          }
                          className={styles.inputControl}
                          value={poolOriginKind}
                          onChange={(e) => {
                            setPoolOriginKind(
                              e.target.value as CrmOffboardingOriginKind | "",
                            );
                            setQueuePage(1);
                          }}
                        >
                          {POOL_ORIGIN_FILTER_OPTIONS.map((opt) => (
                            <option key={opt.value || "ALL"} value={opt.value}>
                              {opt.value === "HRP_DIRECT" ? `${shortName} ${opt.label}` : opt.label}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className={styles.fieldGroup}>
                        <label htmlFor="pool-project" className={styles.fieldLabel}>
                          Dự án
                        </label>
                        <CrmProjectFilterCombobox
                          id="pool-project"
                          dataTestId="crm-pool-project-filter"
                          ariaLabel="Lọc theo dự án"
                          allLabel="Tất cả dự án"
                          projects={catalogs?.projects ?? []}
                          value={poolProjectId}
                          onChange={(next) => {
                            setPoolProjectId(next);
                            setQueuePage(1);
                          }}
                        />
                      </div>

                      <div className={styles.fieldGroup}>
                        <label htmlFor="pool-kcn" className={styles.fieldLabel}>
                          Khu công nghiệp
                        </label>
                        <select
                          id="pool-kcn"
                          data-testid="crm-pool-kcn-filter"
                          className={styles.inputControl}
                          value={poolParkId}
                          onChange={(e) => {
                            setPoolParkId(e.target.value);
                            setQueuePage(1);
                          }}
                        >
                          <option value="">Tất cả KCN</option>
                          {(catalogs?.industrial_parks ?? []).map((ip) => (
                            <option
                              key={ip.industrial_park_id}
                              value={ip.industrial_park_id}
                            >
                              {ip.display_name}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className={styles.fieldGroup}>
                        <label htmlFor="pool-min-off-days" className={styles.fieldLabel}>
                          Nghỉ tối thiểu (ngày)
                        </label>
                        <input
                          id="pool-min-off-days"
                          type="number"
                          min={0}
                          max={365}
                          step={1}
                          data-testid="crm-pool-min-off-days"
                          disabled={offboardingSubfilterDisabled}
                          title={
                            offboardingSubfilterDisabled
                              ? "Chỉ áp dụng khi lọc nguồn NLĐ cũ nghỉ"
                              : undefined
                          }
                          placeholder="VD: 14 ngày"
                          className={`${styles.inputControl} ${styles.tabNums}`}
                          value={poolMinOffDays}
                          onChange={(e) => {
                            setPoolMinOffDays(e.target.value);
                            setQueuePage(1);
                          }}
                        />
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-3">
                      <div className="relative flex-1 min-w-[240px]">
                        <label htmlFor="q-search" className="sr-only">
                          Tìm kiếm nhanh
                        </label>
                        <Search
                          className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted"
                          aria-hidden="true"
                        />
                        <input
                          id="q-search"
                          type="text"
                          data-testid="crm-pool-search"
                          className={`${styles.inputControl} ${styles.inputControlWithIcon} w-full`}
                          placeholder="Tìm theo họ tên, SĐT, mã NLD-, tên Vendor/CTV, lý do nghỉ..."
                          value={queueSearch}
                          onChange={(e) => setQueueSearch(e.target.value)}
                        />
                      </div>
                      <Button type="submit" variant="primary" size="md">
                        Tìm
                      </Button>
                      <label className="inline-flex min-h-11 md:min-h-9 shrink-0 items-center gap-2 text-xs font-medium text-foreground cursor-pointer">
                        <input
                          type="checkbox"
                          data-testid="crm-pool-only-with-phone"
                          className={styles.checkboxTouch}
                          checked={poolOnlyWithPhone}
                          onChange={(e) => {
                            setPoolOnlyWithPhone(e.target.checked);
                            setQueuePage(1);
                          }}
                        />
                        <span>Có số điện thoại</span>
                      </label>
                    </div>
                  </>
                ) : null}

                {/* VENDOR_POOL Dedicated Filters */}
                {poolView === "VENDOR_POOL" ? (
                  <>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                      <div className={styles.fieldGroup}>
                        <label htmlFor="vendor-pool-project" className={styles.fieldLabel}>
                          Dự án cũ
                        </label>
                        <CrmProjectFilterCombobox
                          id="vendor-pool-project"
                          dataTestId="crm-vendor-pool-project-filter"
                          ariaLabel="Lọc Kho Vendor theo dự án cũ"
                          allLabel="Tất cả dự án"
                          projects={catalogs?.projects ?? []}
                          value={poolProjectId}
                          onChange={(next) => {
                            setPoolProjectId(next);
                            setQueuePage(1);
                          }}
                        />
                      </div>

                      <div className={styles.fieldGroup}>
                        <label htmlFor="vendor-pool-kcn" className={styles.fieldLabel}>
                          Khu công nghiệp
                        </label>
                        <select
                          id="vendor-pool-kcn"
                          data-testid="crm-vendor-pool-kcn-filter"
                          className={styles.inputControl}
                          value={poolParkId}
                          onChange={(e) => {
                            setPoolParkId(e.target.value);
                            setQueuePage(1);
                          }}
                        >
                          <option value="">Tất cả KCN</option>
                          {(catalogs?.industrial_parks ?? []).map((ip) => (
                            <option
                              key={ip.industrial_park_id}
                              value={ip.industrial_park_id}
                            >
                              {ip.display_name}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className={styles.fieldGroup}>
                        <label htmlFor="vendor-pool-min-off-days" className={styles.fieldLabel}>
                          Nghỉ tối thiểu (ngày)
                        </label>
                        <input
                          id="vendor-pool-min-off-days"
                          type="number"
                          min={0}
                          max={365}
                          step={1}
                          data-testid="crm-vendor-pool-min-off-days"
                          placeholder="VD: 14 ngày"
                          className={`${styles.inputControl} ${styles.tabNums}`}
                          value={poolMinOffDays}
                          onChange={(e) => {
                            setPoolMinOffDays(e.target.value);
                            setQueuePage(1);
                          }}
                        />
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-3">
                      <div className="relative flex-1 min-w-[240px]">
                        <label htmlFor="q-search-vendor" className="sr-only">
                          Tìm kiếm Kho Vendor
                        </label>
                        <Search
                          className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted"
                          aria-hidden="true"
                        />
                        <input
                          id="q-search-vendor"
                          type="text"
                          data-testid="crm-vendor-pool-search"
                          className={`${styles.inputControl} ${styles.inputControlWithIcon} w-full`}
                          placeholder="Tìm theo tên Vendor, họ tên NLĐ, SĐT, mã NLD-, lý do nghỉ..."
                          value={queueSearch}
                          onChange={(e) => setQueueSearch(e.target.value)}
                        />
                      </div>
                      <Button type="submit" variant="primary" size="md">
                        Tìm
                      </Button>
                      <label className="inline-flex min-h-11 md:min-h-9 shrink-0 items-center gap-2 text-xs font-medium text-foreground cursor-pointer">
                        <input
                          type="checkbox"
                          data-testid="crm-vendor-pool-only-with-phone"
                          className={styles.checkboxTouch}
                          checked={poolOnlyWithPhone}
                          onChange={(e) => {
                            setPoolOnlyWithPhone(e.target.checked);
                            setQueuePage(1);
                          }}
                        />
                        <span>Có số điện thoại</span>
                      </label>
                    </div>
                  </>
                ) : null}

                {/* ASSIGNED Filters */}
                {poolView === "ASSIGNED" ? (
                  <div className="flex flex-wrap items-end gap-3">
                    <div className={`${styles.fieldGroup} w-full sm:w-56 shrink-0`}>
                      <label htmlFor="q-assignee-filter" className={styles.fieldLabel}>
                        Nhân viên phụ trách
                      </label>
                      <CrmStaffFilterCombobox
                        id="q-assignee-filter"
                        dataTestId="crm-assigned-assignee-filter"
                        ariaLabel="Nhân viên phụ trách"
                        allLabel="Tất cả nhân viên"
                        triggerClassName="min-h-11 md:min-h-[2.375rem]"
                        assignees={sortedAssignees}
                        value={queueAssigneeFilter}
                        onChange={(next) => {
                          setQueueAssigneeFilter(next);
                          setQueuePage(1);
                        }}
                      />
                    </div>

                    <label className="inline-flex min-h-11 md:min-h-[2.375rem] shrink-0 items-center gap-2 text-xs font-medium text-foreground cursor-pointer">
                      <input
                        type="checkbox"
                        data-testid="crm-assigned-stop-care-proposed-chip"
                        className={styles.checkboxTouch}
                        checked={onlyStopCareProposed}
                        onChange={(e) => {
                          setOnlyStopCareProposed(e.target.checked);
                          setQueuePage(1);
                        }}
                      />
                      <span>
                        Chỉ hiện có đề xuất ngừng chăm sóc (
                        <span className={styles.tabNums}>{stopCareProposedCount}</span>)
                      </span>
                    </label>

                    <div className={`${styles.fieldGroup} flex-1 min-w-[240px]`}>
                      <label htmlFor="q-search-assigned" className={styles.fieldLabel}>
                        Tìm kiếm nhanh
                      </label>
                      <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
                        <div className="relative flex-1 min-w-[240px]">
                          <Search
                            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted"
                            aria-hidden="true"
                          />
                          <input
                            id="q-search-assigned"
                            type="text"
                            className={`${styles.inputControl} ${styles.inputControlWithIcon} w-full`}
                            placeholder="Tìm theo họ tên, SĐT, mã NLD-..."
                            value={queueSearch}
                            onChange={(e) => setQueueSearch(e.target.value)}
                          />
                        </div>
                        <Button type="submit" variant="primary" size="md">
                          Tìm
                        </Button>
                      </div>
                    </div>
                  </div>
                ) : null}

                {/* STOP_CARE Filters */}
                {poolView === "STOP_CARE" ? (
                  <div className="flex flex-wrap items-end gap-3">
                    <div className={`${styles.fieldGroup} w-full sm:w-64 shrink-0`}>
                      <label
                        htmlFor="stop-care-reason-filter"
                        className={styles.fieldLabel}
                      >
                        Lý do ngừng chăm sóc
                      </label>
                      <select
                        id="stop-care-reason-filter"
                        data-testid="crm-stop-care-reason-filter"
                        className={styles.inputControl}
                        value={stopCareReasonFilter}
                        onChange={(e) => {
                          setStopCareReasonFilter(
                            e.target.value as CrmStopCareReasonCode | "",
                          );
                          setQueuePage(1);
                        }}
                      >
                        <option value="">Tất cả lý do</option>
                        {CRM_STOP_CARE_REASON_CODES.map((code) => (
                          <option key={code} value={code}>
                            {CRM_STOP_CARE_REASON_LABELS[code]}
                          </option>
                        ))}
                      </select>
                    </div>

                    <label className="flex min-h-11 items-center gap-2 rounded-xl border border-border bg-surface px-3 text-sm font-medium cursor-pointer shrink-0">
                      <input
                        type="checkbox"
                        data-testid="crm-stop-care-only-with-phone"
                        className={styles.checkboxTouch}
                        checked={stopCareOnlyWithPhone}
                        onChange={(e) => {
                          setStopCareOnlyWithPhone(e.target.checked);
                          setQueuePage(1);
                        }}
                      />
                      Chỉ hiện có SĐT (Tái chăm sóc)
                    </label>

                    <div className={`${styles.fieldGroup} flex-1 min-w-[240px]`}>
                      <label htmlFor="q-search-stop" className={styles.fieldLabel}>
                        Tìm kiếm nhanh
                      </label>
                      <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
                        <div className="relative flex-1 min-w-[240px]">
                          <Search
                            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted"
                            aria-hidden="true"
                          />
                          <input
                            id="q-search-stop"
                            type="text"
                            className={`${styles.inputControl} ${styles.inputControlWithIcon} w-full`}
                            placeholder="Tìm theo họ tên, SĐT, mã NLD-, lý do nghỉ..."
                            value={queueSearch}
                            onChange={(e) => setQueueSearch(e.target.value)}
                          />
                        </div>
                        <Button type="submit" variant="primary" size="md">
                          Tìm
                        </Button>
                      </div>
                    </div>
                  </div>
                ) : null}
              </form>
            </Card>

            {queueError ? <ErrorState detail={queueError} /> : null}

            {!queueError && queueItems.length === 0 && !queueLoading ? (
              <EmptyState
                title={
                  poolView === "COMMON_POOL"
                    ? "Kho Lead chung hiện chưa có hồ sơ khớp bộ lọc"
                    : poolView === "VENDOR_POOL"
                      ? "Kho Vendor hiện chưa có hồ sơ NLĐ nghỉ việc khớp bộ lọc"
                      : poolView === "ASSIGNED"
                        ? "Không có hồ sơ Đã giao nhân viên khớp bộ lọc"
                        : "Kho Ngừng chăm sóc hiện đang trống"
                }
              />
            ) : (
              <DataTableContainer
                footer={
                  <OffsetPager
                    page={queuePagination.page}
                    pageCount={Math.max(1, queuePagination.total_pages)}
                    total={queuePagination.total_count}
                    disabled={queueLoading}
                    pageSize={queuePageSize}
                    pageSizeOptions={QUEUE_PAGE_SIZE_OPTIONS}
                    pageSizeUnitLabel="hồ sơ / trang"
                    pageSizeAriaLabel="Số hồ sơ mỗi trang"
                    pageSizeTestId="crm-queue-pager-page-size-select"
                    onPageSizeChange={handleQueuePageSizeChange}
                    onPageChange={(next) => setQueuePage(next)}
                  />
                }
              >
                <table className={DATA_TABLE_CLASS}>
                  <thead className={DATA_TABLE_HEAD_CLASS}>
                    <tr>
                      <th className={DATA_TABLE_TH_CLASS}>
                        <label className={styles.checkboxTouchWrap}>
                          <input
                            type="checkbox"
                            className={styles.checkboxTouch}
                            aria-label="Chọn tất cả Lead trên trang"
                            checked={allQueueSelected}
                            onChange={toggleAllQueue}
                          />
                        </label>
                      </th>
                      <th className={DATA_TABLE_TH_CLASS}>Họ tên / Mã NLĐ</th>
                      <th className={DATA_TABLE_TH_CLASS}>Số điện thoại</th>
                      <th className={DATA_TABLE_TH_CLASS}>
                        Nguồn / Dự án cũ / Lý do nghỉ
                      </th>
                      {poolView === "STOP_CARE" ? (
                        <>
                          <th className={DATA_TABLE_TH_CLASS}>
                            Lý do ngừng chăm sóc &amp; Ngày đưa vào
                          </th>
                          <th className={`${DATA_TABLE_TH_CLASS} text-right`}>
                            Thao tác
                          </th>
                        </>
                      ) : (
                        <>
                          <th className={DATA_TABLE_TH_CLASS}>Giai đoạn &amp; Tag</th>
                          <th className={DATA_TABLE_TH_CLASS}>
                            {poolView === "ASSIGNED"
                              ? "Nhân viên phụ trách & Đề xuất"
                              : "Trạng thái điều phối"}
                          </th>
                        </>
                      )}
                    </tr>
                  </thead>
                  <tbody>
                    {queueItems.map((item) => {
                      const checked = selectedCycleIds.includes(item.care_cycle_id);
                      const originBadge = getOffboardingOriginBadge(
                        item.offboarding_origin_kind,
                        item.offboarding_partner_name,
                        { includeDirect: true, branding },
                      );
                      const sourceIso = item.latest_source_at ?? item.created_at;
                      const sourceAge = formatHcmRelativeAge(sourceIso);
                      const assignedAge = formatHcmRelativeAge(item.assigned_at);
                      const latestTouchIso =
                        item.last_attempt_at ?? item.last_meaningful_touch_at;
                      const touchAge = formatHcmRelativeAge(latestTouchIso);
                      const isDueOverdue = Boolean(
                        item.next_action_due_at &&
                          item.queue_state === "ASSIGNED" &&
                          item.stage !== "PENDING_INTAKE" &&
                          isOverdueIso(item.next_action_due_at),
                      );
                      return (
                        <tr key={item.care_cycle_id} className={DATA_TABLE_ROW_CLASS}>
                          <td data-label="Chọn" className={DATA_TABLE_TD_CLASS}>
                            <label className={styles.checkboxTouchWrap}>
                              <input
                                type="checkbox"
                                className={styles.checkboxTouch}
                                aria-label={`Chọn ${item.full_name}`}
                                checked={checked}
                                onChange={() =>
                                  setSelectedCycleIds((prev) =>
                                    prev.includes(item.care_cycle_id)
                                      ? prev.filter((id) => id !== item.care_cycle_id)
                                      : [...prev, item.care_cycle_id],
                                  )
                                }
                              />
                            </label>
                          </td>
                          <td data-card-header="true" className={DATA_TABLE_TD_CLASS}>
                            <div className="flex flex-col gap-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="font-semibold text-[var(--navy)]">
                                  {item.full_name}
                                </span>
                                {sourceAge ? (
                                  <StatusBadge
                                    tone={freshnessBadgeTone(sourceAge.tier)}
                                    dataTestId="crm-queue-lead-freshness"
                                  >
                                    {sourceAge.shortLabel}
                                  </StatusBadge>
                                ) : null}
                                {item.stop_care_proposed_at && poolView !== "STOP_CARE" ? (
                                  <StatusBadge
                                    tone="warning"
                                    dot
                                    dataTestId="crm-queue-stop-care-proposed-badge"
                                    className="border-orange-500/40 bg-orange-500/15 text-orange-800 dark:text-orange-200"
                                  >
                                    Đề xuất ngừng chăm sóc
                                  </StatusBadge>
                                ) : null}
                                {item.reapplied_after_dnc ? (
                                  <StatusBadge tone="warning" dot>
                                    Khách chủ động ứng tuyển lại
                                  </StatusBadge>
                                ) : null}
                                {item.has_new_inbound_touch ? (
                                  <StatusBadge tone="info">Mới tương tác</StatusBadge>
                                ) : null}
                              </div>
                              {item.worker_code ? (
                                <span className="text-xs text-muted font-mono">
                                  {item.worker_code}
                                </span>
                              ) : null}
                            </div>
                          </td>
                          <td
                            data-label="Số điện thoại"
                            className={`${DATA_TABLE_TD_CLASS} font-mono ${styles.tabNums}`}
                          >
                            {item.primary_phone ?? "Chưa có SĐT"}
                          </td>
                          <td
                            data-label="Nguồn / Dự án cũ / Lý do nghỉ"
                            className={DATA_TABLE_TD_CLASS}
                          >
                            <div className="flex flex-col gap-0.5 text-xs">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="font-medium">
                                  {item.latest_source_channel
                                    ? SOURCE_CHANNEL_LABELS[item.latest_source_channel]
                                    : "—"}
                                </span>
                                {originBadge ? (
                                  <StatusBadge tone={originBadge.tone}>
                                    {originBadge.label}
                                  </StatusBadge>
                                ) : null}
                              </div>
                              {originBadge?.detail ? (
                                <span className="text-xs font-medium text-foreground">
                                  {originBadge.detail}
                                </span>
                              ) : null}
                              {item.offboarding_last_project_name ||
                              item.offboarding_last_off_date ? (
                                <span className={`text-muted ${styles.tabNums}`}>
                                  {item.offboarding_last_project_name
                                    ? `Dự án cũ: ${item.offboarding_last_project_name}`
                                    : "NLĐ nghỉ việc"}
                                  {item.offboarding_last_off_date
                                    ? ` · Nghỉ ${formatHcmDateOnly(item.offboarding_last_off_date)}`
                                    : ""}
                                  {item.days_since_off !== null &&
                                  item.days_since_off !== undefined
                                    ? ` (${item.days_since_off} ngày)`
                                    : ""}
                                </span>
                              ) : null}
                              {item.offboarding_leave_reason ? (
                                <span className="text-muted">
                                  Lý do nghỉ: {item.offboarding_leave_reason}
                                </span>
                              ) : null}
                              {item.target_project_name ||
                              item.target_industrial_park_name ? (
                                <span className="text-muted">
                                  Mục tiêu:{" "}
                                  {[
                                    item.target_project_name,
                                    item.target_industrial_park_name,
                                  ]
                                    .filter(Boolean)
                                    .join(" · ")}
                                </span>
                              ) : null}
                              {sourceIso ? (
                                <span
                                  data-testid="crm-queue-lead-source-time"
                                  title={
                                    item.latest_source_at &&
                                    item.latest_source_at !== item.created_at
                                      ? `Nguồn về: ${formatHcmDateTimeFull(item.latest_source_at)} · Tạo hồ sơ: ${formatHcmDateTimeFull(item.created_at)}`
                                      : `Vào kho: ${formatHcmDateTimeFull(sourceIso)}`
                                  }
                                  className={`mt-0.5 inline-flex items-center gap-1 text-[11px] text-muted ${styles.tabNums}`}
                                >
                                  <Clock className="h-3 w-3 shrink-0" aria-hidden="true" />
                                  <span>
                                    Vào kho: {formatHcmDateTime(sourceIso)}
                                    {sourceAge ? ` (${sourceAge.label})` : ""}
                                  </span>
                                </span>
                              ) : null}
                            </div>
                          </td>

                          {poolView === "STOP_CARE" ? (
                            <>
                              <td
                                data-label="Lý do ngừng chăm sóc"
                                className={DATA_TABLE_TD_CLASS}
                              >
                                <div className="flex flex-col gap-1 text-xs">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    {item.stop_care_reason_code ? (
                                      <StatusBadge
                                        tone={
                                          item.stop_care_reason_code ===
                                          "DISCIPLINARY_OR_INELIGIBLE"
                                            ? "danger"
                                            : "warning"
                                        }
                                      >
                                        {
                                          CRM_STOP_CARE_REASON_LABELS[
                                            item.stop_care_reason_code
                                          ]
                                        }
                                      </StatusBadge>
                                    ) : (
                                      <StatusBadge tone="neutral">Chưa rõ lý do</StatusBadge>
                                    )}
                                    {item.do_not_contact ? (
                                      <StatusBadge
                                        tone="danger"
                                        dataTestId="crm-stop-care-dnc-badge"
                                      >
                                        Chặn liên hệ vĩnh viễn
                                      </StatusBadge>
                                    ) : item.primary_phone ? (
                                      <StatusBadge
                                        tone="success"
                                        dataTestId="crm-stop-care-recare-eligible-badge"
                                      >
                                        Có SĐT · Tái chăm sóc được
                                      </StatusBadge>
                                    ) : (
                                      <StatusBadge tone="neutral">Chưa có SĐT</StatusBadge>
                                    )}
                                  </div>
                                  {item.stop_care_note ? (
                                    <span className="text-foreground whitespace-pre-wrap">
                                      {item.stop_care_note}
                                    </span>
                                  ) : null}
                                  {item.stop_care_at ? (
                                    <span className={`text-[11px] text-muted ${styles.tabNums}`}>
                                      Đưa vào: {formatHcmDateTime(item.stop_care_at)}
                                      {item.stop_care_by_display_name
                                        ? ` · ${item.stop_care_by_display_name}`
                                        : ""}
                                    </span>
                                  ) : null}
                                </div>
                              </td>
                              <td
                                data-card-actions="true"
                                className={`${DATA_TABLE_TD_CLASS} text-right`}
                              >
                                <RowActionCluster>
                                  <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    loading={stopCareBusy}
                                    disabled={stopCareBusy}
                                    data-testid={`crm-stop-care-restore-${item.care_cycle_id}`}
                                    onClick={() =>
                                      void handleRestoreFromStopCare([item.care_cycle_id])
                                    }
                                  >
                                    <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                                    Khôi phục về Kho Lead chung
                                  </Button>
                                </RowActionCluster>
                              </td>
                            </>
                          ) : (
                            <>
                              <td
                                data-label="Giai đoạn & Tag"
                                className={DATA_TABLE_TD_CLASS}
                              >
                                <div className="flex flex-col gap-1">
                                  <StatusBadge tone="neutral">
                                    {STAGE_LABELS[item.stage] ?? item.stage}
                                  </StatusBadge>
                                  {item.tags.length > 0 ? (
                                    <div className="flex flex-wrap gap-1">
                                      {item.tags.map((t) => (
                                        <CrmTagBadge key={t.tag_id} tag={t} compact />
                                      ))}
                                    </div>
                                  ) : null}
                                </div>
                              </td>
                              <td
                                data-label="Nhân viên phụ trách"
                                className={DATA_TABLE_TD_CLASS}
                              >
                                <div className="flex flex-col gap-1 text-xs">
                                  {item.assigned_display_name ? (
                                    <>
                                      <span
                                        className="inline-flex items-center gap-1 font-medium"
                                        title={
                                          item.assigned_app_user_id &&
                                          telesaleUserIds.has(
                                            item.assigned_app_user_id,
                                          )
                                            ? "Telesale"
                                            : undefined
                                        }
                                      >
                                        {item.assigned_app_user_id &&
                                        telesaleUserIds.has(
                                          item.assigned_app_user_id,
                                        ) ? (
                                          <Headset
                                            className="h-3.5 w-3.5 shrink-0 text-primary"
                                            aria-hidden="true"
                                          />
                                        ) : null}
                                        <span>{item.assigned_display_name}</span>
                                      </span>
                                      {item.assignment_origin ===
                                      "PRIORITY_OFFBOARDING_VENDOR_PM" ? (
                                        <div>
                                          <StatusBadge
                                            tone="info"
                                            dataTestId="crm-queue-vendor-pm-origin-badge"
                                          >
                                            {formatCrmAssignmentOriginLabel(
                                              item.assignment_origin,
                                            )}
                                          </StatusBadge>
                                        </div>
                                      ) : null}
                                    </>
                                  ) : (
                                    <StatusBadge tone="warning">
                                      {poolView === "VENDOR_POOL"
                                        ? "Kho Vendor"
                                        : "Kho Lead chung"}
                                    </StatusBadge>
                                  )}
                                  {item.last_reclaim_reason ||
                                  item.reclaimed_to_pool_count > 0 ? (
                                    <p
                                      data-testid="crm-queue-reclaim-context"
                                      className="rounded-md border border-amber-500/30 bg-amber-500/10 px-2 py-1 text-[11px] leading-snug text-amber-900 dark:text-amber-200"
                                    >
                                      {item.previous_assigned_display_name
                                        ? `Trước đó: ${item.previous_assigned_display_name} · `
                                        : ""}
                                      {formatReclaimReasonLabel(item.last_reclaim_reason) ??
                                        `Từng thu hồi về Kho chung (${item.reclaimed_to_pool_count} lần)`}
                                    </p>
                                  ) : null}
                                  {poolView === "ASSIGNED" && item.stop_care_proposed_at ? (
                                    <div className="space-y-1 pt-0.5">
                                      {item.stop_care_proposed_reason_code ? (
                                        <p className="text-[11px] font-medium text-orange-800 dark:text-orange-200">
                                          Lý do:{" "}
                                          {
                                            CRM_STOP_CARE_REASON_LABELS[
                                              item.stop_care_proposed_reason_code
                                            ]
                                          }
                                        </p>
                                      ) : null}
                                      {item.stop_care_proposed_note ? (
                                        <p className="text-[11px] text-muted">
                                          {item.stop_care_proposed_note}
                                        </p>
                                      ) : null}
                                      <div className="flex flex-wrap items-center gap-1 pt-0.5">
                                        <Button
                                          type="button"
                                          variant="danger-outline"
                                          size="sm"
                                          disabled={stopCareBusy}
                                          onClick={() =>
                                            void handleMoveToStopCare(
                                              [item.care_cycle_id],
                                              {
                                                reasonCode:
                                                  item.stop_care_proposed_reason_code ??
                                                  null,
                                                note:
                                                  item.stop_care_proposed_note ?? null,
                                              },
                                            )
                                          }
                                        >
                                          Duyệt ngừng chăm sóc
                                        </Button>
                                        <Button
                                          type="button"
                                          variant="ghost"
                                          size="sm"
                                          disabled={stopCareBusy}
                                          onClick={() =>
                                            void handleRejectStopCareProposal([
                                              item.care_cycle_id,
                                            ])
                                          }
                                        >
                                          Bác đề xuất
                                        </Button>
                                      </div>
                                    </div>
                                  ) : null}
                                  <div
                                    data-testid="crm-queue-lead-activity-times"
                                    className={`mt-0.5 space-y-0.5 text-[11px] text-muted ${styles.tabNums}`}
                                  >
                                    {item.assigned_at ? (
                                      <p title={`Giao lúc: ${formatHcmDateTimeFull(item.assigned_at)}`}>
                                        Giao lúc: {formatHcmDateTime(item.assigned_at)}
                                        {assignedAge ? ` (${assignedAge.label})` : ""}
                                      </p>
                                    ) : null}
                                    {latestTouchIso ? (
                                      <p title={`Tương tác gần nhất: ${formatHcmDateTimeFull(latestTouchIso)}`}>
                                        Chạm gần nhất: {formatHcmDateTime(latestTouchIso)}
                                        {touchAge ? ` (${touchAge.label})` : ""}
                                        {item.last_outcome_code
                                          ? ` · ${formatCrmAttemptOutcomeLabel(item.last_outcome_code)}`
                                          : ""}
                                      </p>
                                    ) : poolView === "ASSIGNED" ? (
                                      <p className="font-medium text-amber-700 dark:text-amber-300">
                                        Chưa liên hệ lần nào
                                      </p>
                                    ) : null}
                                    {item.next_action_due_at ? (
                                      <p
                                        className={
                                          isDueOverdue
                                            ? "font-medium text-rose-700 dark:text-rose-300"
                                            : "text-foreground"
                                        }
                                        title={`Hẹn xử lý: ${formatHcmDateTimeFull(item.next_action_due_at)}`}
                                      >
                                        {isDueOverdue ? "Quá hạn: " : "Hẹn: "}
                                        {formatHcmDateTime(item.next_action_due_at)}
                                      </p>
                                    ) : null}
                                  </div>
                                </div>
                              </td>
                            </>
                          )}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </DataTableContainer>
            )}

            {/* Sub-view Bulk Action Bar (hidden when 0 selected) */}
            {selectedCycleIds.length > 0 ? (
              poolView === "COMMON_POOL" || poolView === "VENDOR_POOL" ? (
                <section
                  aria-label={
                    poolView === "VENDOR_POOL"
                      ? "Cấp phát chủ động Kho Vendor"
                      : "Điều phối Kho Lead chung"
                  }
                  data-testid="crm-queue-bulk-bar"
                  className={`${styles.bulkActionBar} lg:items-center`}
                >
                  <div className="flex flex-wrap items-center gap-2.5">
                    <p className="inline-flex items-center gap-1.5 text-sm font-semibold text-[var(--navy)]">
                      <UserCheck className="h-4 w-4 text-primary" aria-hidden="true" />
                      Đã chọn{" "}
                      <span className={`text-primary ${styles.tabNums}`}>
                        {selectedCycleIds.length}
                      </span>{" "}
                      hồ sơ
                    </p>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      data-testid="crm-bulk-clear-selection-btn"
                      onClick={() => setSelectedCycleIds([])}
                    >
                      Bỏ chọn
                    </Button>
                  </div>
                  <div className={`${styles.bulkControls} items-center`}>
                    <div className="flex flex-wrap items-center gap-2">
                      <label htmlFor="assign-target-user" className="sr-only">
                        Chọn Nhân viên phụ trách
                      </label>
                      <CrmStaffFilterCombobox
                        id="assign-target-user"
                        dataTestId="crm-pool-assign-target"
                        ariaLabel="Chọn Nhân viên phụ trách"
                        placeholder="Chọn Nhân viên phụ trách"
                        includeEmptyOption={false}
                        allowClear
                        side="top"
                        align="start"
                        className="w-full sm:w-64"
                        triggerClassName="min-h-11 md:min-h-[2.375rem]"
                        assignees={sortedAssignees}
                        value={assignTargetUserId}
                        onChange={setAssignTargetUserId}
                      />
                      <Button
                        type="button"
                        variant="primary"
                        size="md"
                        data-testid="crm-pool-assign-btn"
                        disabled={!assignTargetUserId || assignBusy}
                        loading={assignBusy}
                        onClick={() => void handleAssignOrReassign()}
                      >
                        Giao nhân viên
                      </Button>
                      {CRM_LEGACY_COMMON_POOL_ACTIONS_ENABLED &&
                      poolView === "COMMON_POOL" ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="md"
                          data-testid="crm-pool-bulk-assign-last-project-pm-btn"
                          disabled={assignBusy}
                          loading={assignBusy}
                          onClick={() => void handleAssignToLastProjectPm()}
                        >
                          <UserCheck className="h-4 w-4" aria-hidden="true" />
                          Giao về QLDA dự án gần nhất
                        </Button>
                      ) : null}
                    </div>

                    <div className="flex flex-wrap items-center gap-2 min-w-0 max-w-full border-l border-border pl-3">
                      {canAdminCrm && !isBranchScopedManager ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="md"
                          data-testid="crm-pool-transfer-branch-btn"
                          disabled={transferBranchBusy}
                          onClick={() => {
                            setTransferBranchTargetId("");
                            setTransferBranchReason("");
                            setTransferBranchDialogOpen(true);
                          }}
                        >
                          Chuyển về kho Chi nhánh…
                        </Button>
                      ) : null}
                      <Button
                        type="button"
                        variant="danger-outline"
                        size="md"
                        data-testid="crm-pool-move-stop-care-btn"
                        disabled={stopCareBusy}
                        onClick={() => {
                          setStopCareReasonCode(CRM_STOP_CARE_REASON_CODES[0]);
                          setStopCareNote("");
                          setStopCareDialogMode("COMMON_POOL");
                        }}
                      >
                        Đưa vào Kho ngừng chăm sóc…
                      </Button>
                    </div>
                  </div>
                </section>
              ) : poolView === "ASSIGNED" ? (
                <section
                  aria-label="Điều phối Lead Đã giao nhân viên"
                  data-testid="crm-queue-bulk-bar"
                  className={`${styles.bulkActionBar} lg:items-center`}
                >
                  <div className="flex flex-wrap items-center gap-2.5">
                    <p className="inline-flex items-center gap-1.5 text-sm font-semibold text-[var(--navy)]">
                      <UserCheck className="h-4 w-4 text-primary" aria-hidden="true" />
                      Đã chọn{" "}
                      <span className={`text-primary ${styles.tabNums}`}>
                        {selectedCycleIds.length}
                      </span>{" "}
                      hồ sơ
                    </p>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      data-testid="crm-bulk-clear-selection-btn"
                      onClick={() => setSelectedCycleIds([])}
                    >
                      Bỏ chọn
                    </Button>
                  </div>
                  <div className={`${styles.bulkControls} items-center`}>
                    <div className="flex flex-wrap items-center gap-2">
                      <label htmlFor="assign-target-user" className="sr-only">
                        Chọn Nhân viên mới
                      </label>
                      <CrmStaffFilterCombobox
                        id="assign-target-user"
                        dataTestId="crm-assigned-reassign-target"
                        ariaLabel="Chọn Nhân viên mới"
                        placeholder="Chọn Nhân viên mới"
                        includeEmptyOption={false}
                        allowClear
                        side="top"
                        align="start"
                        className="w-full sm:w-64"
                        triggerClassName="min-h-11 md:min-h-[2.375rem]"
                        assignees={sortedAssignees}
                        value={assignTargetUserId}
                        onChange={setAssignTargetUserId}
                      />
                      <Button
                        type="button"
                        variant="primary"
                        size="md"
                        data-testid="crm-assigned-reassign-btn"
                        disabled={!assignTargetUserId || assignBusy}
                        loading={assignBusy}
                        onClick={() => void handleAssignOrReassign()}
                      >
                        Chuyển người phụ trách
                      </Button>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 min-w-0 max-w-full border-l border-border pl-3">
                      <Button
                        type="button"
                        variant="outline"
                        size="md"
                        data-testid="crm-assigned-release-to-queue-btn"
                        disabled={
                          assignBusy ||
                          recallBusy ||
                          selectedCycleIds.length === 0
                        }
                        onClick={() => openRecallDialog("SELECTED")}
                      >
                        <RotateCcw className="h-4 w-4" aria-hidden="true" />
                        Rút về Kho chung…
                      </Button>
                      <Button
                        type="button"
                        variant="danger-outline"
                        size="md"
                        data-testid="crm-assigned-approve-stop-care-btn"
                        disabled={stopCareBusy}
                        onClick={() => {
                          setAssignedStopCareReasonCode("");
                          setStopCareNote("");
                          setStopCareDialogMode("ASSIGNED");
                        }}
                      >
                        Đưa vào Kho ngừng chăm sóc…
                      </Button>
                      {selectedProposedCount > 0 ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="md"
                          data-testid="crm-assigned-reject-stop-care-btn"
                          disabled={stopCareBusy}
                          loading={stopCareBusy}
                          onClick={() =>
                            void handleRejectStopCareProposal(selectedCycleIds)
                          }
                        >
                          Bác đề xuất
                        </Button>
                      ) : null}
                    </div>
                  </div>
                </section>
              ) : (
                <section
                  aria-label="Khôi phục từ Kho Ngừng chăm sóc"
                  data-testid="crm-queue-bulk-bar"
                  className={`${styles.bulkActionBar} lg:items-center`}
                >
                  <div className="flex flex-wrap items-center gap-2.5">
                    <p className="inline-flex items-center gap-1.5 text-sm font-semibold text-[var(--navy)]">
                      <RotateCcw className="h-4 w-4 text-primary" aria-hidden="true" />
                      Đã chọn{" "}
                      <span className={`text-primary ${styles.tabNums}`}>
                        {selectedCycleIds.length}
                      </span>{" "}
                      hồ sơ
                    </p>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      data-testid="crm-bulk-clear-selection-btn"
                      onClick={() => setSelectedCycleIds([])}
                    >
                      Bỏ chọn
                    </Button>
                  </div>
                  <div className={`${styles.bulkControls} items-center`}>
                    <Button
                      type="button"
                      variant="primary"
                      size="md"
                      data-testid="crm-stop-care-bulk-restore-btn"
                      disabled={stopCareBusy}
                      loading={stopCareBusy}
                      onClick={() => void handleRestoreFromStopCare(selectedCycleIds)}
                    >
                      <RotateCcw className="h-4 w-4" aria-hidden="true" />
                      Khôi phục về Kho Lead chung
                    </Button>
                  </div>
                </section>
              )
            ) : null}
          </div>
        ) : null}

        {/* ================================================================= */}
        {/* TAB 2: ĐỐI SOÁT GHI CÔNG MKT–QLDA                                 */}
        {/* ================================================================= */}
        {canResolveDisputes && activeTab === "reconcile" ? (
          <div role="tabpanel" className={styles.workspace}>
            <div className="space-y-1">
              <h2 className="text-base font-bold text-[var(--navy)]">
                Đối soát tiếp nhận tự động
              </h2>
              <p className="text-xs text-muted">
                Các hồ sơ hệ thống tự phát hiện lệch dự án bàn giao, lệch người tuyển hoặc trùng số điện thoại khi dự án xác nhận NLĐ vào làm. Khi duyệt ghi công, hệ thống tự động đồng bộ luôn Người tuyển trên đợt làm việc cho nhân sự tuyển dụng phụ trách.
              </p>
            </div>

            <FilterToolbar
              summary={
                <span>
                  Tổng cộng{" "}
                  <strong className={styles.tabNums}>
                    {reconcilePagination.total_count}
                  </strong>{" "}
                  bản ghi đối soát
                </span>
              }
              actions={
                <Button
                  variant="outline"
                  size="md"
                  disabled={reconcileLoading}
                  onClick={() => void loadReconcile(reconcileStatus, reconcilePage)}
                >
                  <RefreshCw
                    className={
                      reconcileLoading ? "h-4 w-4 animate-spin" : "h-4 w-4"
                    }
                    aria-hidden="true"
                  />
                  Làm mới
                </Button>
              }
            >
              <div className="flex flex-wrap items-center gap-2">
                {RECONCILE_STATUS_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => {
                      setReconcileStatus(opt.value);
                      setReconcilePage(1);
                    }}
                    className={`min-h-10 rounded-full border px-3.5 text-xs font-semibold transition ${
                      reconcileStatus === opt.value
                        ? "border-primary bg-primary text-on-primary"
                        : "border-border bg-surface text-muted hover:text-foreground"
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </FilterToolbar>

            {reconcileError ? <ErrorState detail={reconcileError} /> : null}

            {!reconcileError && reconcileItems.length === 0 && !reconcileLoading ? (
              <EmptyState
                title="Không có hồ sơ cần đối soát"
                description="Các trường hợp lệch dự án, lệch nguồn tuyển hoặc trùng số điện thoại khi dự án tiếp nhận NLĐ sẽ hiển thị tại đây."
              />
            ) : (
              <div className={styles.reconcileList}>
                {reconcileItems.map((item) => {
                  const badge = reconcileStatusBadge(item.status);
                  const isPending = item.status === "PENDING_RECONCILE";
                  const resolvedWorkerCode =
                    item.worker_code ?? item.candidate_worker_code ?? null;
                  const workerLookupCode =
                    resolvedWorkerCode ?? item.candidate_employee_code ?? null;
                  const matchNoteVi = formatCrmMatchNoteVi(
                    item.match_confidence_note,
                  );
                  const reconcileReasonVi = formatCrmMatchNoteVi(
                    item.reconcile_reason,
                  );
                  return (
                    <article
                      key={item.conversion_id}
                      data-testid={`crm-reconcile-card-${item.conversion_id}`}
                      className={styles.reconcileCard}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <StatusBadge tone={badge.tone} dot>
                            {badge.label}
                          </StatusBadge>
                          {resolvedWorkerCode ? (
                            <StatusBadge tone="success">
                              <UserCheck className="h-3 w-3" aria-hidden="true" />
                              <span>{resolvedWorkerCode}</span>
                            </StatusBadge>
                          ) : null}
                          <span className="text-xs text-muted">
                            Hạn bảo hộ: {formatHcmDateTime(item.protection_expires_at)}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          {workerLookupCode ? (
                            <Link
                              href={`/direct-entry/workers?search=${encodeURIComponent(workerLookupCode)}`}
                              className={buttonClasses({ variant: "outline", size: "sm" })}
                            >
                              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>Mở hồ sơ NLĐ</span>
                            </Link>
                          ) : null}
                          {isPending ? (
                            <>
                              <Button
                                variant="danger-outline"
                                size="sm"
                                onClick={() => {
                                  setResolveReason("");
                                  setResolveDialog({ item, decision: "REJECT" });
                                }}
                              >
                                <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
                                Từ chối
                              </Button>
                              <Button
                                variant="primary"
                                size="sm"
                                onClick={() => {
                                  setResolveReason("");
                                  setResolveDialog({ item, decision: "APPROVE" });
                                }}
                              >
                                <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                                Duyệt ghi công
                              </Button>
                            </>
                          ) : null}
                        </div>
                      </div>

                      <div className={styles.reconcileGrid}>
                        {/* Left: Lead CRM & owner */}
                        <div className={styles.reconcileSide}>
                          <h3 className={styles.reconcileSideTitle}>
                            Hồ sơ chăm sóc &amp; Nhân viên phụ trách
                          </h3>
                          <div className={styles.reconcileMetaGrid}>
                            <div className={styles.reconcileMetaItem}>
                              <span className={styles.reconcileMetaLabel}>Họ tên ứng viên</span>
                              <span className={styles.reconcileMetaVal}>
                                {item.contact_full_name}
                              </span>
                            </div>
                            <div className={styles.reconcileMetaItem}>
                              <span className={styles.reconcileMetaLabel}>Số điện thoại</span>
                              <span
                                className={`${styles.reconcileMetaVal} font-mono ${styles.tabNums}`}
                              >
                                {item.contact_primary_phone ?? "—"}
                              </span>
                            </div>
                            <div className={styles.reconcileMetaItem}>
                              <span className={styles.reconcileMetaLabel}>
                                Nhân viên chăm sóc
                              </span>
                              <span className={styles.reconcileMetaVal}>
                                {item.marketing_owner_display_name}
                              </span>
                            </div>
                            <div className={styles.reconcileMetaItem}>
                              <span className={styles.reconcileMetaLabel}>
                                Dự án bàn giao · Thời điểm ghi nhận
                              </span>
                              <span
                                className={`${styles.reconcileMetaVal} ${styles.tabNums}`}
                              >
                                {item.target_project_name
                                  ? `${item.target_project_name} · ${formatHcmDateTime(item.created_at)}`
                                  : formatHcmDateTime(item.created_at)}
                              </span>
                            </div>
                          </div>
                        </div>

                        {/* Right: Candidate episode at project */}
                        <div className={styles.reconcileSide}>
                          <h3 className={styles.reconcileSideTitle}>
                            Đợt làm việc thực tế tại dự án
                          </h3>
                          <div className={styles.reconcileMetaGrid}>
                            <div className={styles.reconcileMetaItem}>
                              <span className={styles.reconcileMetaLabel}>Người lao động</span>
                              <span className={styles.reconcileMetaVal}>
                                {item.candidate_worker_name ?? "—"}
                              </span>
                            </div>
                            <div className={styles.reconcileMetaItem}>
                              <span className={styles.reconcileMetaLabel}>Mã NLĐ · Mã đợt</span>
                              <span
                                className={`${styles.reconcileMetaVal} font-mono ${styles.tabNums}`}
                              >
                                {[resolvedWorkerCode, item.candidate_employee_code]
                                  .filter(Boolean)
                                  .join(" · ") || "—"}
                              </span>
                            </div>
                            <div className={styles.reconcileMetaItem}>
                              <span className={styles.reconcileMetaLabel}>
                                Dự án nhận việc
                              </span>
                              <span className={styles.reconcileMetaVal}>
                                {item.candidate_project_name ?? "—"}
                              </span>
                            </div>
                            <div className={styles.reconcileMetaItem}>
                              <span className={styles.reconcileMetaLabel}>
                                Người tuyển đang ghi nhận
                              </span>
                              <span className={styles.reconcileMetaVal}>
                                {item.candidate_recruiter_name ?? "—"}
                              </span>
                            </div>
                            <div className={styles.reconcileMetaItem}>
                              <span className={styles.reconcileMetaLabel}>
                                Ngày đi làm &amp; Trạng thái tiếp nhận
                              </span>
                              <span
                                className={`${styles.reconcileMetaVal} ${styles.tabNums}`}
                              >
                                {formatHcmDateOnly(item.candidate_first_work_date)} ·{" "}
                                {formatCrmIntakeStatusVi(item.candidate_intake_status)}
                              </span>
                            </div>
                          </div>
                          {matchNoteVi ? (
                            <p className="mt-1 text-xs text-muted">
                              Ghi chú đối chiếu: {matchNoteVi}
                            </p>
                          ) : null}
                        </div>
                      </div>

                      {reconcileReasonVi ? (
                        <p className="text-xs text-muted">
                          Kết quả đối soát: <strong>{reconcileReasonVi}</strong> (
                          {formatHcmDateTime(item.reconciled_at)})
                        </p>
                      ) : null}
                    </article>
                  );
                })}
              </div>
            )}

            {reconcileItems.length > 0 ? (
              <OffsetPager
                page={reconcilePagination.page}
                pageCount={Math.max(1, reconcilePagination.total_pages)}
                total={reconcilePagination.total_count}
                disabled={reconcileLoading}
                onPageChange={(next) => setReconcilePage(next)}
              />
            ) : null}

            {/* Section B: Manager Attribution Disputes */}
            <section
              data-testid="crm-disputes-manager-section"
              aria-label="Khiếu nại ghi công từ nhân sự"
              className="space-y-4 border-t border-border pt-5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-base font-bold text-[var(--navy)]">
                    Khiếu nại ghi công từ nhân sự
                  </h2>
                  <p className="text-xs text-muted">
                    Đối chiếu bằng chứng chăm sóc với đợt làm việc thực tế tại dự án. Khi chấp nhận khiếu nại, hệ thống chuyển ghi công và tự động cập nhật luôn Người tuyển trên hồ sơ NLĐ sang người khiếu nại (nếu thuộc nhân sự tuyển dụng {shortName}).
                  </p>
                </div>
                <StatusBadge
                  tone={disputeStatus === "OPEN" && disputeTotal > 0 ? "warning" : "neutral"}
                  dot
                  className={styles.tabNums}
                >
                  {disputeTotal} khiếu nại
                </StatusBadge>
              </div>

              <FilterToolbar
                summary={
                  <span>
                    Đang hiển thị{" "}
                    <strong className={styles.tabNums}>{disputeItems.length}</strong> /{" "}
                    <strong className={styles.tabNums}>{disputeTotal}</strong> khiếu nại
                  </span>
                }
                actions={
                  <Button
                    type="button"
                    variant="outline"
                    size="md"
                    disabled={disputeLoading}
                    onClick={() => void loadDisputes(disputeStatus, disputePage)}
                  >
                    <RefreshCw
                      className={
                        disputeLoading ? "h-4 w-4 animate-spin" : "h-4 w-4"
                      }
                      aria-hidden="true"
                    />
                    Làm mới
                  </Button>
                }
              >
                <div className="flex flex-wrap items-center gap-2">
                  {DISPUTE_STATUS_OPTIONS.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      data-testid={`crm-disputes-filter-${opt.value}`}
                      onClick={() => {
                        setDisputeStatus(opt.value);
                        setDisputePage(1);
                      }}
                      className={`min-h-10 rounded-full border px-3.5 text-xs font-semibold transition ${
                        disputeStatus === opt.value
                          ? "border-primary bg-primary text-on-primary"
                          : "border-border bg-surface text-muted hover:text-foreground"
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </FilterToolbar>

              {disputeError ? <ErrorState detail={disputeError} /> : null}

              {!disputeError && disputeItems.length === 0 && !disputeLoading ? (
                <EmptyState
                  title="Chưa có khiếu nại ghi công nào"
                  description="Khi nhân sự gửi khiếu nại ghi công cho hồ sơ đi làm thực tế, yêu cầu sẽ hiển thị tại đây để Quản lý đối chiếu bằng chứng."
                />
              ) : (
                <div className={styles.reconcileList}>
                  {disputeItems.map((dispute) => {
                    const badge = disputeStatusBadge(dispute.status);
                    const isOpen = dispute.status === "OPEN";
                    const isBusy = resolvingDisputeId === dispute.dispute_id;
                    const draftNote = disputeNotes[dispute.dispute_id] ?? "";
                    const ev = dispute.evidence_snapshot ?? {};
                    const workerSearch =
                      dispute.worker_code || dispute.employee_code;
                    const workerProfileHref = `/direct-entry/workers?search=${encodeURIComponent(workerSearch)}`;

                    return (
                      <article
                        key={dispute.dispute_id}
                        data-testid={`crm-dispute-card-${dispute.dispute_id}`}
                        className={styles.reconcileCard}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <StatusBadge tone={badge.tone} dot>
                              {badge.label}
                            </StatusBadge>
                            {dispute.qlda_response_status === "DECLINED" ? (
                              <StatusBadge tone="danger">
                                QLDA từ chối xử lý
                              </StatusBadge>
                            ) : dispute.qlda_response_status === "HANDLED" ? (
                              <StatusBadge tone="success">
                                QLDA đã xử lý
                              </StatusBadge>
                            ) : isOpen ? (
                              <StatusBadge tone="neutral">
                                Đã báo QLDA nhập liệu
                              </StatusBadge>
                            ) : null}
                            {dispute.worker_code ? (
                              <StatusBadge tone="success">
                                <UserCheck className="h-3 w-3" aria-hidden="true" />
                                <span>{dispute.worker_code}</span>
                              </StatusBadge>
                            ) : null}
                            <span className="text-xs font-semibold text-[var(--navy)]">
                              Người khiếu nại: {dispute.claimant_display_name}
                            </span>
                            <span className={`text-xs text-muted ${styles.tabNums}`}>
                              · Gửi lúc {formatHcmDateTime(dispute.created_at)}
                            </span>
                          </div>
                          <Link
                            href={workerProfileHref}
                            data-testid={`crm-dispute-open-worker-${dispute.dispute_id}`}
                            className={buttonClasses({ variant: "outline", size: "sm" })}
                          >
                            <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Mở hồ sơ NLĐ</span>
                          </Link>
                        </div>

                        <div className={styles.reconcileGrid}>
                          {/* Left: CRM Care Timeline Evidence & Claimant Reason */}
                          <div className={styles.reconcileSide}>
                            <h3 className={styles.reconcileSideTitle}>
                              Bằng chứng chăm sóc CRM &amp; Lý do khiếu nại
                            </h3>
                            <p className="whitespace-pre-wrap rounded-lg border border-border bg-surface px-2.5 py-2 text-xs text-foreground">
                              <strong className="text-muted">Lý do khiếu nại: </strong>
                              {dispute.reason}
                            </p>
                            <div className={styles.reconcileMetaGrid}>
                              <div className={styles.reconcileMetaItem}>
                                <span className={styles.reconcileMetaLabel}>
                                  Ghi công CRM hiện tại
                                </span>
                                <span className={styles.reconcileMetaVal}>
                                  {dispute.current_crm_owner_display_name ?? "Chưa có"}
                                </span>
                              </div>
                              <div className={styles.reconcileMetaItem}>
                                <span className={styles.reconcileMetaLabel}>
                                  Tổng hợp bằng chứng CRM
                                </span>
                                <span className={`${styles.reconcileMetaVal} ${styles.tabNums}`}>
                                  {ev.contact_attempts_count ?? 0} tương tác ·{" "}
                                  {ev.appointments_count ?? 0} lịch hẹn ·{" "}
                                  {ev.chat_messages_count ?? 0} tin OA/FB
                                </span>
                              </div>
                            </div>

                            {ev.recent_attempts && ev.recent_attempts.length > 0 ? (
                              <div className="space-y-1 pt-1 text-xs">
                                <span className={styles.reconcileMetaLabel}>
                                  Tương tác gần đây:
                                </span>
                                <ul className="space-y-1">
                                  {ev.recent_attempts.slice(0, 4).map((att) => (
                                    <li
                                      key={att.attempt_id}
                                      className="rounded-lg border border-border bg-surface px-2.5 py-1.5"
                                    >
                                      <span className="font-semibold text-foreground">
                                        {att.actor_display_name}
                                      </span>{" "}
                                      · {formatCrmAttemptOutcomeLabel(att.outcome_code)}{" "}
                                      <span className={`text-muted ${styles.tabNums}`}>
                                        ({formatHcmDateTime(att.created_at)})
                                      </span>
                                      {att.summary_note ? (
                                        <p className="mt-0.5 text-muted">
                                          {att.summary_note}
                                        </p>
                                      ) : null}
                                    </li>
                                  ))}
                                </ul>
                              </div>
                            ) : null}

                            {ev.appointments && ev.appointments.length > 0 ? (
                              <div className="space-y-1 pt-1 text-xs">
                                <span className={styles.reconcileMetaLabel}>
                                  Lịch hẹn liên quan:
                                </span>
                                <ul className="space-y-1">
                                  {ev.appointments.slice(0, 3).map((ap) => (
                                    <li
                                      key={ap.appointment_id}
                                      className="rounded-lg border border-border bg-surface px-2.5 py-1.5"
                                    >
                                      <span className="font-semibold text-foreground">
                                        {ap.appointment_kind === "INTERVIEW"
                                          ? "Hẹn phỏng vấn"
                                          : "Hẹn gọi lại"}
                                      </span>{" "}
                                      ·{" "}
                                      <span className={styles.tabNums}>
                                        {formatHcmDateTime(ap.scheduled_at)}
                                      </span>
                                      {ap.note ? (
                                        <span className="text-muted"> — {ap.note}</span>
                                      ) : null}
                                    </li>
                                  ))}
                                </ul>
                              </div>
                            ) : null}

                            {ev.recent_chat_messages &&
                            ev.recent_chat_messages.length > 0 ? (
                              <div className="space-y-1 pt-1 text-xs">
                                <span className={styles.reconcileMetaLabel}>
                                  Tin nhắn OA/FB gần đây:
                                </span>
                                <ul className="space-y-1">
                                  {ev.recent_chat_messages.slice(0, 3).map((msg) => (
                                    <li
                                      key={msg.message_id}
                                      className="rounded-lg border border-border bg-surface px-2.5 py-1.5"
                                    >
                                      <span className="font-semibold text-foreground">
                                        {msg.sender_display_name ??
                                          formatCrmChatSenderVi(msg.sender_kind)}
                                      </span>
                                      {": "}
                                      <span>{msg.body_text ?? "—"}</span>{" "}
                                      <span className={`text-muted ${styles.tabNums}`}>
                                        ({formatHcmDateTime(msg.created_at)})
                                      </span>
                                    </li>
                                  ))}
                                </ul>
                              </div>
                            ) : null}
                          </div>

                          {/* Right: Actual episode at project */}
                          <div className={styles.reconcileSide}>
                            <h3 className={styles.reconcileSideTitle}>
                              Đợt làm việc thực tế tại dự án
                            </h3>
                            <div className={styles.reconcileMetaGrid}>
                              <div className={styles.reconcileMetaItem}>
                                <span className={styles.reconcileMetaLabel}>
                                  Người lao động
                                </span>
                                <span className={styles.reconcileMetaVal}>
                                  {dispute.worker_name ??
                                    ev.entry_summary?.worker_name ??
                                    "—"}
                                </span>
                              </div>
                              <div className={styles.reconcileMetaItem}>
                                <span className={styles.reconcileMetaLabel}>
                                  Mã NLĐ · Mã đợt
                                </span>
                                <span
                                  className={`${styles.reconcileMetaVal} font-mono ${styles.tabNums}`}
                                >
                                  {[dispute.worker_code, dispute.employee_code]
                                    .filter(Boolean)
                                    .join(" · ")}
                                </span>
                              </div>
                              <div className={styles.reconcileMetaItem}>
                                <span className={styles.reconcileMetaLabel}>
                                  Dự án nhận việc
                                </span>
                                <span className={styles.reconcileMetaVal}>
                                  {dispute.project_name}
                                </span>
                              </div>
                              <div className={styles.reconcileMetaItem}>
                                <span className={styles.reconcileMetaLabel}>
                                  Ngày vào làm thực tế
                                </span>
                                <span
                                  className={`${styles.reconcileMetaVal} ${styles.tabNums}`}
                                >
                                  {formatHcmDateOnly(dispute.first_work_date)}
                                </span>
                              </div>
                              <div className={styles.reconcileMetaItem}>
                                <span className={styles.reconcileMetaLabel}>
                                  Người tuyển trên hồ sơ NLĐ
                                </span>
                                <span className={styles.reconcileMetaVal}>
                                  {dispute.live_entry_recruiter_name ??
                                    dispute.current_entry_recruiter_name ??
                                    ev.entry_summary?.recruiter_name ??
                                    "—"}
                                  {dispute.live_entry_recruiter_name &&
                                  dispute.current_entry_recruiter_name &&
                                  dispute.live_entry_recruiter_name !==
                                    dispute.current_entry_recruiter_name ? (
                                    <span className="text-xs font-normal text-muted">
                                      {" "}
                                      (trước khi duyệt: {dispute.current_entry_recruiter_name})
                                    </span>
                                  ) : null}
                                </span>
                              </div>
                              {dispute.entry_created_by_display_name ? (
                                <div className={styles.reconcileMetaItem}>
                                  <span className={styles.reconcileMetaLabel}>
                                    QLDA nhập đợt làm việc
                                  </span>
                                  <span className={styles.reconcileMetaVal}>
                                    {dispute.entry_created_by_display_name}
                                  </span>
                                </div>
                              ) : null}
                            </div>
                            {dispute.qlda_response_status &&
                            dispute.qlda_response_status !== "PENDING" ? (
                              <p className="mt-2 rounded-lg border border-border bg-surface px-2.5 py-1.5 text-xs text-foreground">
                                <strong>
                                  {dispute.qlda_response_status === "DECLINED"
                                    ? "Phản hồi từ QLDA (Từ chối xử lý): "
                                    : "Phản hồi từ QLDA (Đồng ý): "}
                                </strong>
                                {dispute.qlda_response_note ?? "—"}
                                {dispute.qlda_responded_by_display_name
                                  ? ` (${dispute.qlda_responded_by_display_name}${
                                      dispute.qlda_responded_at
                                        ? ` · ${formatHcmDateTime(dispute.qlda_responded_at)}`
                                        : ""
                                    })`
                                  : ""}
                              </p>
                            ) : null}
                          </div>
                        </div>

                        {isOpen ? (
                          <div className="space-y-2.5 border-t border-border pt-3">
                            <div className={styles.fieldGroup}>
                              <label
                                htmlFor={`dispute-note-${dispute.dispute_id}`}
                                className={styles.fieldLabel}
                              >
                                Ghi chú xét duyệt / căn cứ quyết định (tối thiểu 3 ký tự) *
                              </label>
                              <textarea
                                id={`dispute-note-${dispute.dispute_id}`}
                                rows={2}
                                minLength={3}
                                maxLength={1500}
                                disabled={isBusy}
                                data-testid={`crm-dispute-note-${dispute.dispute_id}`}
                                className={styles.inputControl}
                                placeholder="Nhập căn cứ duyệt chuyển ghi công CRM hoặc lý do bác khiếu nại..."
                                value={draftNote}
                                onChange={(e) =>
                                  setDisputeNotes((prev) => ({
                                    ...prev,
                                    [dispute.dispute_id]: e.target.value,
                                  }))
                                }
                              />
                            </div>
                            <div className="flex flex-wrap items-center justify-end gap-2">
                              <Button
                                type="button"
                                variant="danger-outline"
                                size="sm"
                                loading={isBusy}
                                disabled={isBusy}
                                data-testid={`crm-dispute-reject-${dispute.dispute_id}`}
                                onClick={() =>
                                  void handleResolveDispute(dispute, "REJECT")
                                }
                              >
                                <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>Bác khiếu nại</span>
                              </Button>
                              <Button
                                type="button"
                                variant="primary"
                                size="sm"
                                loading={isBusy}
                                disabled={isBusy}
                                data-testid={`crm-dispute-approve-${dispute.dispute_id}`}
                                onClick={() =>
                                  void handleResolveDispute(
                                    dispute,
                                    "APPROVE_CLAIMANT",
                                  )
                                }
                              >
                                <CheckCircle2
                                  className="h-3.5 w-3.5"
                                  aria-hidden="true"
                                />
                                <span>Đồng ý &amp; Tự động cập nhật</span>
                              </Button>
                            </div>
                          </div>
                        ) : dispute.resolution_note ? (
                          <p className="text-xs text-muted">
                            Kết quả xét duyệt:{" "}
                            <strong className="text-foreground">
                              {dispute.resolution_note}
                            </strong>{" "}
                            ({dispute.resolved_by_display_name ?? "Quản lý"}
                            {dispute.resolved_at
                              ? ` · ${formatHcmDateTime(dispute.resolved_at)}`
                              : ""}
                            )
                          </p>
                        ) : null}
                      </article>
                    );
                  })}
                </div>
              )}

              {disputeTotal > DISPUTE_PAGE_SIZE ? (
                <OffsetPager
                  page={disputePage}
                  pageCount={Math.max(1, Math.ceil(disputeTotal / DISPUTE_PAGE_SIZE))}
                  total={disputeTotal}
                  disabled={disputeLoading}
                  onPageChange={(next) => setDisputePage(next)}
                />
              ) : null}
            </section>
          </div>
        ) : null}

        {/* ================================================================= */}
        {/* BOD-ONLY TAB: TRỌNG SỐ CHIA LEAD (0-PII)                          */}
        {/* ================================================================= */}
        {!canManageCrm && activeTab === "weights" ? (
          <div role="tabpanel" className={styles.workspace}>
            {renderWeightsSection()}
          </div>
        ) : null}

        {/* ================================================================= */}
        {/* TAB 4: CẤU HÌNH & TRỌNG SỐ (Manager/Admin consolidated)           */}
        {/* ================================================================= */}
        {canManageCrm && activeTab === "settings" ? (
          <div role="tabpanel" className={styles.workspace}>
            {/* Section 1: Trọng số chia Lead (Branch Leader sees ONLY scoped Telesales) */}
            {renderWeightsSection()}

            {/* Admin-only Section: Phân quyền CRM Leader khóa cứng theo Chi nhánh */}
            {canAdminCrm ? (
              <div data-testid="crm-branch-leader-admin-card">
              <Card className="space-y-4">
                <CardHeader
                  title="Phân quyền CRM Leader theo Chi nhánh"
                  description="Gán 1 hoặc nhiều chi nhánh cho nhân sự để khóa cứng phạm vi xem/thao tác lead, hội thoại, báo cáo và trọng số Telesale đúng trong các chi nhánh được chọn."
                  action={
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={branchLeaderLoading}
                      onClick={() => void loadBranchLeaders()}
                    >
                      <RefreshCw
                        className={branchLeaderLoading ? "h-4 w-4 animate-spin" : "h-4 w-4"}
                        aria-hidden="true"
                      />
                      Làm mới
                    </Button>
                  }
                />

                {branchLeaderError ? (
                  <ErrorState detail={branchLeaderError} />
                ) : null}

                <div className="space-y-3 rounded-xl border border-border/80 bg-surface-muted/40 p-3.5">
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                    <div className={styles.fieldGroup}>
                      <label
                        htmlFor="crm-branch-leader-user"
                        className={styles.fieldLabel}
                      >
                        Chọn nhân sự nội bộ
                      </label>
                      <CrmStaffFilterCombobox
                        id="crm-branch-leader-user"
                        dataTestId="crm-branch-leader-user-select"
                        ariaLabel="Chọn nhân sự nội bộ làm CRM Branch Leader"
                        placeholder="Tìm nhân sự..."
                        includeEmptyOption={false}
                        allowClear
                        assignees={branchLeaderAssigneeOptions}
                        value={branchLeaderTargetUserId}
                        onChange={(next) => {
                          setBranchLeaderTargetUserId(next);
                          const existing = branchLeaderData?.leaders.find(
                            (l) => l.app_user_id === next,
                          );
                          setBranchLeaderSelectedIds(
                            existing ? [...existing.branch_ids] : [],
                          );
                        }}
                      />
                    </div>
                    <div className={styles.fieldGroup}>
                      <span className={styles.fieldLabel}>
                        Chi nhánh phụ trách (chọn 1 hoặc nhiều)
                      </span>
                      <div className="flex flex-wrap gap-2 pt-1">
                        {(branchLeaderData?.branches ?? []).map((br) => {
                          const checked = branchLeaderSelectedIds.includes(
                            br.branch_id,
                          );
                          return (
                            <label
                              key={br.branch_id}
                              className="inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-full border border-border bg-surface px-3 text-xs font-medium text-foreground"
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                data-testid={`crm-branch-leader-branch-cb-${br.branch_code}`}
                                onChange={(e) => {
                                  const next = e.target.checked
                                    ? [...branchLeaderSelectedIds, br.branch_id]
                                    : branchLeaderSelectedIds.filter(
                                        (id) => id !== br.branch_id,
                                      );
                                  setBranchLeaderSelectedIds(next);
                                }}
                              />
                              <span>
                                {br.display_name}{" "}
                                <span className="font-mono text-[11px] text-muted">
                                  ({br.branch_code})
                                </span>
                              </span>
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center justify-end gap-2">
                    {branchLeaderTargetUserId ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={branchLeaderSaving}
                        onClick={() => {
                          setBranchLeaderTargetUserId("");
                          setBranchLeaderSelectedIds([]);
                        }}
                      >
                        Hủy chọn
                      </Button>
                    ) : null}
                    <Button
                      type="button"
                      variant="primary"
                      size="sm"
                      loading={branchLeaderSaving}
                      disabled={
                        !branchLeaderTargetUserId || branchLeaderSaving
                      }
                      data-testid="crm-branch-leader-save-btn"
                      onClick={() =>
                        void handleSaveBranchLeader(
                          branchLeaderTargetUserId,
                          branchLeaderSelectedIds,
                        )
                      }
                    >
                      <Save className="h-3.5 w-3.5" aria-hidden="true" />
                      Lưu phân quyền chi nhánh
                    </Button>
                  </div>
                </div>

                {(branchLeaderData?.leaders.length ?? 0) === 0 ? (
                  <EmptyState
                    title="Chưa cấu hình CRM Branch Leader nào"
                    description="Tất cả Quản lý CRM hiện tại đang có phạm vi toàn công ty. Gán chi nhánh ở trên để khóa cứng CRM Leader theo chi nhánh."
                  />
                ) : (
                  <DataTableContainer>
                    <table className={DATA_TABLE_CLASS}>
                      <thead className={DATA_TABLE_HEAD_CLASS}>
                        <tr>
                          <th className={DATA_TABLE_TH_CLASS}>Nhân sự</th>
                          <th className={DATA_TABLE_TH_CLASS}>
                            Chi nhánh được gán
                          </th>
                          <th className={`${DATA_TABLE_TH_CLASS} text-right`}>
                            Thao tác
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {branchLeaderData!.leaders.map((leader) => (
                          <tr
                            key={leader.app_user_id}
                            className={DATA_TABLE_ROW_CLASS}
                            data-testid={`crm-branch-leader-row-${leader.app_user_id}`}
                          >
                            <td className={DATA_TABLE_TD_CLASS}>
                              <div className="flex flex-col gap-0.5">
                                <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--navy)]">
                                  <UserCheck
                                    className="h-3.5 w-3.5 text-primary"
                                    aria-hidden="true"
                                  />
                                  {leader.display_name}
                                </span>
                                <span className="text-xs text-muted">
                                  <span className="font-mono">
                                    {leader.employee_code || "—"}
                                  </span>{" "}
                                  · {leader.department_name || "Chưa gắn phòng ban"}
                                </span>
                              </div>
                            </td>
                            <td className={DATA_TABLE_TD_CLASS}>
                              <div className="flex flex-wrap gap-1.5">
                                {leader.branches.map((br) => (
                                  <StatusBadge key={br.branch_id} tone="info">
                                    {br.display_name} ({br.branch_code})
                                  </StatusBadge>
                                ))}
                              </div>
                            </td>
                            <td
                              className={`${DATA_TABLE_TD_CLASS} text-right`}
                            >
                              <RowActionCluster>
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  disabled={branchLeaderSaving}
                                  onClick={() =>
                                    handleEditBranchLeaderRow(leader)
                                  }
                                >
                                  Chỉnh sửa
                                </Button>
                                <Button
                                  type="button"
                                  variant="danger-outline"
                                  size="sm"
                                  disabled={branchLeaderSaving}
                                  data-testid={`crm-branch-leader-remove-${leader.app_user_id}`}
                                  onClick={() =>
                                    void handleSaveBranchLeader(
                                      leader.app_user_id,
                                      [],
                                    )
                                  }
                                >
                                  <XCircle
                                    className="h-3.5 w-3.5"
                                    aria-hidden="true"
                                  />
                                  Gỡ khóa chi nhánh
                                </Button>
                              </RowActionCluster>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </DataTableContainer>
                )}
              </Card>
              </div>
            ) : null}

            {/* Section 2 & 3: Tag màu + Chính sách Bảo hộ (hidden for branch-scoped leaders) */}
            {!isBranchScopedManager ? (
            <div className={styles.settingsGrid}>
            {/* Section A: Danh mục Tag Chăm sóc Phân màu */}
            <Card>
              <CardHeader
                title="Danh mục Tag Chăm sóc Phân màu"
                description="Tạo mới hoặc chỉnh sửa Tag gắn cho Lead. Tag mặc định hệ thống không đổi được mã định danh."
                action={
                  editingTag ? (
                    <Button variant="ghost" size="sm" onClick={resetTagForm}>
                      + Tạo Tag mới
                    </Button>
                  ) : null
                }
              />

              <form onSubmit={(e) => void handleSaveTag(e)} className="space-y-4">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className={styles.fieldGroup}>
                    <label htmlFor="tag-code-input" className={styles.fieldLabel}>
                      Mã Tag (IN HOA, A-Z, 0-9, _) *
                    </label>
                    <input
                      id="tag-code-input"
                      type="text"
                      required
                      disabled={Boolean(editingTag?.is_system_seed)}
                      className={`${styles.inputControl} font-mono uppercase`}
                      placeholder="VD: UU_TIEN_GAP"
                      value={tagCode}
                      onChange={(e) => setTagCode(e.target.value.toUpperCase())}
                    />
                  </div>
                  <div className={styles.fieldGroup}>
                    <label htmlFor="tag-label-input" className={styles.fieldLabel}>
                      Nhãn hiển thị *
                    </label>
                    <input
                      id="tag-label-input"
                      type="text"
                      required
                      maxLength={80}
                      className={styles.inputControl}
                      placeholder="Ví dụ: Ưu tiên gọi gấp"
                      value={tagLabel}
                      onChange={(e) => setTagLabel(e.target.value)}
                    />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <span className={styles.fieldLabel}>Màu sắc Tag & Xem trước</span>
                  <div className={styles.swatchGrid}>
                    {CRM_TAG_COLOR_OPTIONS.map((opt) => {
                      const active = tagColorKey === opt.key;
                      return (
                        <button
                          key={opt.key}
                          type="button"
                          aria-pressed={active}
                          onClick={() => setTagColorKey(opt.key)}
                          className={`${styles.swatchBtn} ${
                            active ? styles.swatchBtnActive : ""
                          }`}
                        >
                          <span
                            className={styles.swatchDot}
                            style={{ backgroundColor: opt.dotHex }}
                            aria-hidden="true"
                          />
                          <span className="truncate">{opt.label}</span>
                        </button>
                      );
                    })}
                  </div>
                  <div className="flex items-center gap-2 pt-1 text-xs text-muted">
                    <span>Xem trước:</span>
                    <CrmTagBadge
                      tag={{
                        tag_id: editingTag?.tag_id ?? "preview",
                        label: tagLabel.trim() || "Nhãn Tag mẫu",
                        color_key: tagColorKey,
                      }}
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <div className={styles.fieldGroup}>
                    <label htmlFor="tag-stage-hint" className={styles.fieldLabel}>
                      Gợi ý theo giai đoạn
                    </label>
                    <select
                      id="tag-stage-hint"
                      className={styles.inputControl}
                      value={tagStageHint}
                      onChange={(e) =>
                        setTagStageHint(e.target.value as CrmStage | "")
                      }
                    >
                      <option value="">Mọi giai đoạn</option>
                      {CRM_STAGES.map((st) => (
                        <option key={st} value={st}>
                          {STAGE_LABELS[st]}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className={styles.fieldGroup}>
                    <label htmlFor="tag-sort-order" className={styles.fieldLabel}>
                      Thứ tự sắp xếp
                    </label>
                    <input
                      id="tag-sort-order"
                      type="number"
                      min={-10000}
                      max={10000}
                      className={`${styles.inputControl} ${styles.tabNums}`}
                      value={tagSortOrder}
                      onChange={(e) => setTagSortOrder(e.target.value)}
                    />
                  </div>
                  <div className="flex items-end pb-1">
                    <label className="inline-flex min-h-11 items-center gap-2 text-sm font-medium cursor-pointer">
                      <input
                        type="checkbox"
                        className={styles.checkboxTouch}
                        checked={tagActive}
                        onChange={(e) => setTagActive(e.target.checked)}
                      />
                      Đang kích hoạt
                    </label>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-end gap-2">
                  {editingTag ? (
                    <Button type="button" variant="ghost" onClick={resetTagForm}>
                      Hủy sửa
                    </Button>
                  ) : null}
                  <Button type="submit" variant="primary" loading={tagBusy}>
                    <TagIcon className="h-4 w-4" aria-hidden="true" />
                    {editingTag ? "Lưu cập nhật Tag" : "Tạo Tag mới"}
                  </Button>
                </div>
              </form>

              <div className="mt-5 border-t border-border pt-4">
                <h3 className="mb-2.5 text-sm font-semibold text-[var(--navy)]">
                  Danh sách Tag hiện có ({tagsList.length})
                </h3>
                {tagsLoading && tagsList.length === 0 ? (
                  <div className="h-24 animate-pulse rounded-xl bg-surface-muted" />
                ) : (
                  <div
                    data-testid="crm-tags-list-scroll"
                    className="max-h-72 space-y-2 overflow-y-auto pr-1"
                  >
                    {tagsList.map((tag) => (
                      <div
                        key={tag.tag_id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-surface-muted px-3 py-2"
                      >
                        <div className="flex flex-wrap items-center gap-2 min-w-0">
                          <CrmTagBadge tag={tag} />
                          <span className="text-xs text-muted font-mono">
                            {tag.code}
                          </span>
                          {tag.is_system_seed ? (
                            <StatusBadge tone="info">Mặc định</StatusBadge>
                          ) : null}
                          {!tag.active ? (
                            <StatusBadge tone="neutral">Đã ẩn</StatusBadge>
                          ) : null}
                          {tag.stage_hint ? (
                            <span className="text-xs text-muted">
                              · {STAGE_LABELS[tag.stage_hint]}
                            </span>
                          ) : null}
                        </div>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => selectTagForEdit(tag)}
                        >
                          Sửa
                        </Button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </Card>

            {/* Section B: Chính sách Bảo hộ & Phân phối Lead */}
            <Card>
              <CardHeader
                title="Chính sách Bảo hộ & Phân phối Lead"
                description="Thiết lập quy tắc chia Lead tự động theo nguồn, thời gian bảo hộ nhân viên và thu hồi chống ôm Lead."
              />

              {!canAdminPolicy ? (
                <StatusBanner
                  tone="info"
                  title="Chế độ chỉ xem"
                  className="mb-4"
                >
                  Chỉ Quản trị CRM (CRM_ADMIN hoặc Full Admin) mới có quyền lưu thay đổi chính sách hệ thống.
                </StatusBanner>
              ) : null}

              {policyError ? (
                <ErrorState detail={policyError} />
              ) : policyLoading && !policySettings ? (
                <div className="h-40 animate-pulse rounded-xl bg-surface-muted" />
              ) : (
                <form onSubmit={(e) => void handleSavePolicy(e)} className="space-y-4">
                  {/* Khối 1: Quy tắc chia Lead tự động */}
                  <div
                    className={styles.policyPrioritySection}
                    data-testid="crm-policy-priority-section"
                  >
                    <span className="text-xs font-bold uppercase tracking-wide text-[var(--navy)]">
                      1. Quy tắc chia Lead tự động
                    </span>

                    <div className={styles.policyPriorityRow}>
                      <label className="flex min-h-11 flex-col justify-center gap-0.5 rounded-xl border border-border bg-surface px-3 py-2 text-sm font-medium cursor-pointer">
                        <span className="flex items-center gap-2.5">
                          <input
                            id="pol-auto-offboarding"
                            type="checkbox"
                            disabled={!canAdminPolicy}
                            data-testid="crm-policy-auto-offboarding"
                            className={styles.checkboxTouch}
                            checked={policyForm.auto_assign_offboarding_to_recruiter}
                            onChange={(e) =>
                              setPolicyForm((prev) => ({
                                ...prev,
                                auto_assign_offboarding_to_recruiter: e.target.checked,
                              }))
                            }
                          />
                          <span>
                            Tự giao NLĐ {branding.shortName} / CTV nghỉ việc cho Người tuyển gốc
                          </span>
                        </span>
                        <span className="pl-7 text-[11px] font-normal text-muted">
                          {(() => {
                            const xDays = Number(
                              policyForm.recruiter_offboarding_priority_days,
                            );
                            if (Number.isInteger(xDays) && xDays >= 1 && xDays <= 90) {
                              return `Ngày 0–${xDays} ưu tiên Người tuyển gốc; sang ngày thứ ${xDays + 1} tự chuyển về Kho chung kèm tên người phụ trách trước đó.`;
                            }
                            return "Trong thời hạn ưu tiên sẽ giao Người tuyển gốc; quá hạn tự chuyển về Kho chung kèm tên người phụ trách trước đó.";
                          })()}
                        </span>
                      </label>
                      <div className={styles.fieldGroup}>
                        <label htmlFor="pol-x1-days" className={styles.fieldLabel}>
                          Số ngày ưu tiên (1–90 ngày)
                        </label>
                        <input
                          id="pol-x1-days"
                          type="number"
                          min={1}
                          max={90}
                          disabled={!canAdminPolicy}
                          data-testid="crm-policy-x1-days"
                          className={`${styles.inputControl} ${styles.tabNums}`}
                          value={policyForm.recruiter_offboarding_priority_days}
                          onChange={(e) =>
                            setPolicyForm((prev) => ({
                              ...prev,
                              recruiter_offboarding_priority_days: e.target.value,
                            }))
                          }
                        />
                      </div>
                    </div>

                    <div className={styles.policyPriorityRow}>
                      <label className="flex min-h-11 flex-col justify-center gap-0.5 rounded-xl border border-border bg-surface px-3 py-2 text-sm font-medium cursor-pointer">
                        <span className="flex items-center gap-2.5">
                          <input
                            id="pol-auto-web-pm"
                            type="checkbox"
                            disabled={!canAdminPolicy}
                            data-testid="crm-policy-auto-web-pm"
                            className={styles.checkboxTouch}
                            checked={policyForm.auto_assign_web_lead_to_pm}
                            onChange={(e) =>
                              setPolicyForm((prev) => ({
                                ...prev,
                                auto_assign_web_lead_to_pm: e.target.checked,
                              }))
                            }
                          />
                          <span>Tự giao đơn ứng tuyển Web cho QLDA dự án</span>
                        </span>
                        <span className="pl-7 text-[11px] font-normal text-muted">
                          Ứng viên nộp đơn trên cổng việc làm của dự án nào thì ưu tiên cho QLDA dự án đó; quá hạn sẽ chuyển về Kho chung.
                        </span>
                      </label>
                      <div className={styles.fieldGroup}>
                        <label htmlFor="pol-x2-days" className={styles.fieldLabel}>
                          Số ngày ưu tiên (1–90 ngày)
                        </label>
                        <input
                          id="pol-x2-days"
                          type="number"
                          min={1}
                          max={90}
                          disabled={!canAdminPolicy}
                          data-testid="crm-policy-x2-days"
                          className={`${styles.inputControl} ${styles.tabNums}`}
                          value={policyForm.web_lead_pm_priority_days}
                          onChange={(e) =>
                            setPolicyForm((prev) => ({
                              ...prev,
                              web_lead_pm_priority_days: e.target.value,
                            }))
                          }
                        />
                      </div>
                    </div>

                    <label className="flex min-h-11 flex-col justify-center gap-0.5 rounded-xl border border-border bg-surface px-3 py-2 text-sm font-medium cursor-pointer">
                      <span className="flex items-center gap-2.5">
                        <input
                          id="pol-auto-ads-telesale"
                          type="checkbox"
                          disabled={!canAdminPolicy}
                          data-testid="crm-policy-auto-ads-telesale"
                          className={styles.checkboxTouch}
                          checked={policyForm.auto_assign_ads_lead_to_telesale}
                          onChange={(e) =>
                            setPolicyForm((prev) => ({
                              ...prev,
                              auto_assign_ads_lead_to_telesale: e.target.checked,
                            }))
                          }
                        />
                        <span>Tự động giao Lead Quảng cáo (Zalo OA / Fanpage) cho đội Telesale</span>
                      </span>
                      <span className="pl-7 text-[11px] font-normal text-muted">
                        Khách nhắn tin từ quảng cáo được chia ngay cho nhân sự bật cờ Telesale theo trọng số.
                      </span>
                    </label>

                    <label className="flex min-h-11 flex-col justify-center gap-0.5 rounded-xl border border-border bg-surface px-3 py-2 text-sm font-medium cursor-pointer">
                      <span className="flex items-center gap-2.5">
                        <input
                          id="pol-auto-weighted"
                          type="checkbox"
                          disabled={!canAdminPolicy}
                          data-testid="crm-policy-auto-weighted"
                          className={styles.checkboxTouch}
                          checked={policyForm.auto_weighted_dispatch_enabled}
                          onChange={(e) =>
                            setPolicyForm((prev) => ({
                              ...prev,
                              auto_weighted_dispatch_enabled: e.target.checked,
                            }))
                          }
                        />
                        <span>Tự động chia tiếp Lead rơi về Kho chung cho đội Telesale theo Trọng số</span>
                      </span>
                      <span className="pl-7 text-[11px] font-normal text-muted">
                        Mặc định tắt để Lead hết hạn nằm yên trong Kho chung cho Quản lý chủ động lọc và giao.
                      </span>
                    </label>

                    <p
                      data-testid="crm-policy-vendor-pool-note"
                      className="rounded-xl border border-border/70 bg-surface-muted/60 px-3 py-2 text-xs text-muted"
                    >
                      <strong className="font-semibold text-foreground">Kho Vendor:</strong>{" "}
                      NLĐ do Vendor tuyển khi nghỉ việc luôn tự động về tab <strong>Kho Vendor</strong> để Quản lý cấp phát thủ công (không tự động chia cho QLDA hay đội Telesale).
                    </p>
                  </div>

                  {/* Khối 2: Bảo hộ nguồn & Chống ôm Lead */}
                  <div className="space-y-3 rounded-2xl border border-border/80 bg-surface-muted/30 p-3.5">
                    <span className="text-xs font-bold uppercase tracking-wide text-[var(--navy)]">
                      2. Bảo hộ nguồn &amp; Chống ôm Lead
                    </span>
                    <div className={styles.policyFieldGrid}>
                      <div className={styles.fieldGroup}>
                        <label htmlFor="pol-protect" className={styles.fieldLabel}>
                          Bảo hộ Lead cho nhân viên đang chăm sóc (ngày, 1..365)
                        </label>
                        <input
                          id="pol-protect"
                          type="number"
                          min={1}
                          max={365}
                          disabled={!canAdminPolicy}
                          className={`${styles.inputControl} ${styles.tabNums}`}
                          value={policyForm.lead_protection_window_days}
                          onChange={(e) =>
                            setPolicyForm((prev) => ({
                              ...prev,
                              lead_protection_window_days: e.target.value,
                            }))
                          }
                        />
                        <span className="text-[11px] text-muted">
                          Giữ quyền chăm sóc của NV trong thời gian này, không để người khác tranh hoặc gọi trùng.
                        </span>
                      </div>
                      <div className={styles.fieldGroup}>
                        <label htmlFor="pol-reclaim" className={styles.fieldLabel}>
                          Thu hồi về Kho chung nếu chưa tương tác lần đầu (giờ, 1..720)
                        </label>
                        <input
                          id="pol-reclaim"
                          type="number"
                          min={1}
                          max={720}
                          disabled={!canAdminPolicy}
                          className={`${styles.inputControl} ${styles.tabNums}`}
                          value={policyForm.unworked_reclaim_hours}
                          onChange={(e) =>
                            setPolicyForm((prev) => ({
                              ...prev,
                              unworked_reclaim_hours: e.target.value,
                            }))
                          }
                        />
                        <span className="text-[11px] text-muted">
                          NV nhận Lead nhưng quá số giờ này chưa gọi/nhắn lần nào sẽ đủ điều kiện thu hồi về Kho chung.
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Cài đặt nâng cao (đóng gọn mặc định) */}
                  <details
                    data-testid="crm-policy-advanced-section"
                    className="rounded-2xl border border-border/80 bg-surface px-3.5 py-2.5"
                  >
                    <summary className="cursor-pointer select-none text-xs font-semibold text-[var(--navy)]">
                      Cài đặt nâng cao (ít thay đổi)
                    </summary>
                    <div className={`${styles.policyFieldGrid} mt-3 pt-2 border-t border-border/60`}>
                      <div className={styles.fieldGroup}>
                        <label htmlFor="pol-grace" className={styles.fieldLabel}>
                          Gia hạn bảo hộ khi đã có lịch hẹn (ngày, 0..90)
                        </label>
                        <input
                          id="pol-grace"
                          type="number"
                          min={0}
                          max={90}
                          disabled={!canAdminPolicy}
                          className={`${styles.inputControl} ${styles.tabNums}`}
                          value={policyForm.appointment_protection_grace_days}
                          onChange={(e) =>
                            setPolicyForm((prev) => ({
                              ...prev,
                              appointment_protection_grace_days: e.target.value,
                            }))
                          }
                        />
                        <span className="text-[11px] text-muted">
                          Nới thêm ngày bảo hộ tính từ ngày hẹn phỏng vấn/gọi lại để tránh bị thu hồi giữa chừng.
                        </span>
                      </div>
                      <div className={styles.fieldGroup}>
                        <label htmlFor="pol-handoff" className={styles.fieldLabel}>
                          Thời hạn tự khớp SĐT khi bàn giao đi làm (ngày, 1..60)
                        </label>
                        <input
                          id="pol-handoff"
                          type="number"
                          min={1}
                          max={60}
                          disabled={!canAdminPolicy}
                          className={`${styles.inputControl} ${styles.tabNums}`}
                          value={policyForm.handoff_auto_match_days}
                          onChange={(e) =>
                            setPolicyForm((prev) => ({
                              ...prev,
                              handoff_auto_match_days: e.target.value,
                            }))
                          }
                        />
                        <span className="text-[11px] text-muted">
                          Khi QLDA nhập NLĐ có đúng SĐT đã hẹn trong số ngày này, hệ thống tự động ghi công cho NV CRM.
                        </span>
                      </div>
                      <div className={`${styles.fieldGroup} sm:col-span-2`}>
                        <label htmlFor="pol-recare" className={styles.fieldLabel}>
                          Thời gian chờ mở lại đợt chăm sóc mới sau khi đóng (ngày, 0..365)
                        </label>
                        <input
                          id="pol-recare"
                          type="number"
                          min={0}
                          max={365}
                          disabled={!canAdminPolicy}
                          className={`${styles.inputControl} ${styles.tabNums}`}
                          value={policyForm.recare_cooldown_after_closed_cycle_days}
                          onChange={(e) =>
                            setPolicyForm((prev) => ({
                              ...prev,
                              recare_cooldown_after_closed_cycle_days: e.target.value,
                            }))
                          }
                        />
                        <span className="text-[11px] text-muted">
                          Sau khi 1 đợt chăm sóc kết thúc chưa đi làm, chờ đủ số ngày này mới mở đợt mới để tránh gọi làm phiền liên tục.
                        </span>
                      </div>
                    </div>
                  </details>

                  <div className={styles.fieldGroup}>
                    <label htmlFor="pol-reason" className={styles.fieldLabel}>
                      Ghi chú / Lý do điều chỉnh chính sách
                    </label>
                    <input
                      id="pol-reason"
                      type="text"
                      maxLength={500}
                      disabled={!canAdminPolicy}
                      className={styles.inputControl}
                      placeholder="Ví dụ: Mở rộng thời gian bảo hộ dịp cao điểm..."
                      value={policyForm.reason}
                      onChange={(e) =>
                        setPolicyForm((prev) => ({ ...prev, reason: e.target.value }))
                      }
                    />
                  </div>

                  {canAdminPolicy ? (
                    <div className="flex items-center justify-between gap-2 pt-1">
                      <span className="text-xs text-muted">
                        Phiên bản hiện tại: v{policySettings?.version ?? 1}
                      </span>
                      <Button type="submit" variant="primary" loading={policyBusy}>
                        <Save className="h-4 w-4" aria-hidden="true" />
                        Lưu chính sách
                      </Button>
                    </div>
                  ) : null}
                </form>
              )}
            </Card>

            {/* Section C: Kết nối Kênh Zalo OA & Fanpage (Full Admin / CRM_ADMIN only) */}
            {canAdminPolicy ? (
              <div className="col-span-full" data-testid="crm-channels-card">
                <Card>
                <CardHeader
                  title="Kết nối Kênh Zalo OA & Fanpage"
                  description="Quản lý tài khoản Zalo OA và Facebook Fanpage kết nối Hộp thư đa kênh. Token truy cập luôn được mã hóa và không bao giờ hiển thị lại."
                  action={
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={channelsLoading}
                        onClick={() => void loadChannels()}
                      >
                        <RefreshCw
                          className={
                            channelsLoading ? "h-3.5 w-3.5 animate-spin" : "h-3.5 w-3.5"
                          }
                          aria-hidden="true"
                        />
                        Làm mới
                      </Button>
                      <Button
                        type="button"
                        variant="primary"
                        size="sm"
                        data-testid="crm-channels-add-btn"
                        onClick={() => openChannelModal(null)}
                      >
                        <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                        Thêm kênh kết nối
                      </Button>
                    </div>
                  }
                />

                {channelsError ? <ErrorState detail={channelsError} /> : null}

                {channelsLoading && channelsList.length === 0 ? (
                  <div className="h-24 animate-pulse rounded-xl bg-surface-muted" />
                ) : channelsList.length === 0 ? (
                  <EmptyState
                    title="Chưa kết nối kênh Zalo OA hoặc Fanpage nào"
                    description="Bấm Thêm kênh kết nối để cấu hình OA ID / Page ID, App ID và token mã hóa."
                  />
                ) : (
                  <DataTableContainer>
                    <table className={DATA_TABLE_CLASS}>
                      <thead className={DATA_TABLE_HEAD_CLASS}>
                        <tr>
                          <th className={DATA_TABLE_TH_CLASS}>Tên kênh &amp; Loại</th>
                          <th className={DATA_TABLE_TH_CLASS}>Chi nhánh &amp; Phân phát Lead</th>
                          <th className={DATA_TABLE_TH_CLASS}>Mã kênh &amp; Mã ứng dụng</th>
                          <th className={DATA_TABLE_TH_CLASS}>Trạng thái kết nối</th>
                          <th className={DATA_TABLE_TH_CLASS}>Mẫu ZNS / Trạng thái</th>
                          <th className={`${DATA_TABLE_TH_CLASS} text-right`}>
                            Thao tác
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {channelsList.map((ch) => {
                          const health = resolveChannelTokenHealth(ch);
                          const routingLabel =
                            ch.routing_mode === "CUSTOM_AGENT_POOL"
                              ? `Nhóm chỉ định (${ch.custom_pool_user_ids?.length ?? 0} người)`
                              : ch.routing_mode === "BRANCH_QUEUE_ONLY"
                                ? "Giữ ở Kho Lead chi nhánh"
                                : ch.branch_id
                                  ? "Chia theo trọng số chi nhánh"
                                  : "Chia chung toàn công ty";
                          return (
                            <tr
                              key={ch.channel_account_id}
                              className={DATA_TABLE_ROW_CLASS}
                              data-testid={`crm-channel-row-${ch.channel_account_id}`}
                            >
                              <td data-card-header="true" className={DATA_TABLE_TD_CLASS}>
                                <div className="flex flex-col gap-1">
                                  <span className="font-semibold text-[var(--navy)]">
                                    {ch.display_name}
                                  </span>
                                  <div>
                                    <StatusBadge
                                      tone={
                                        ch.channel_kind === "ZALO_OA" ? "info" : "primary"
                                      }
                                    >
                                      {ch.channel_kind === "ZALO_OA"
                                        ? "Zalo OA"
                                        : "Facebook Fanpage"}
                                    </StatusBadge>
                                  </div>
                                </div>
                              </td>
                              <td data-label="Chi nhánh & Phân phát" className={DATA_TABLE_TD_CLASS}>
                                <div className="flex flex-col gap-1 text-xs">
                                  <div>
                                    <StatusBadge tone={ch.branch_name ? "info" : "neutral"}>
                                      {ch.branch_name
                                        ? `${ch.branch_name}${ch.branch_code ? ` (${ch.branch_code})` : ""}`
                                        : "Toàn công ty (chưa gắn CN)"}
                                    </StatusBadge>
                                  </div>
                                  <span className="text-muted">{routingLabel}</span>
                                  {ch.default_project_name ? (
                                    <span className="text-[11px] text-muted">
                                      Dự án mặc định: {ch.default_project_name}
                                    </span>
                                  ) : null}
                                </div>
                              </td>
                              <td data-label="OA / Page ID" className={DATA_TABLE_TD_CLASS}>
                                <div className="flex flex-col gap-0.5 text-xs font-mono">
                                  <span>ID: {ch.external_account_id}</span>
                                  <span className="text-muted">
                                    App: {ch.app_id ?? "—"}
                                  </span>
                                  {ch.bot_app_id ? (
                                    <span className="text-muted">
                                      Bot App: {ch.bot_app_id}
                                    </span>
                                  ) : null}
                                </div>
                              </td>
                              <td data-label="Trạng thái kết nối" className={DATA_TABLE_TD_CLASS}>
                                <div className="flex flex-col gap-1">
                                  <div>
                                    <StatusBadge tone={health.tone} dot>
                                      {health.label}
                                    </StatusBadge>
                                  </div>
                                  {health.detail ? (
                                    <span className="text-xs text-muted">
                                      {health.detail}
                                    </span>
                                  ) : null}
                                  {ch.has_refresh_token ? (
                                    <span className="text-[11px] text-muted">
                                      Khóa gia hạn tự động: Đã lưu mã hóa
                                    </span>
                                  ) : null}
                                </div>
                              </td>
                              <td data-label="ZNS & Trạng thái" className={DATA_TABLE_TD_CLASS}>
                                <div className="flex flex-col gap-1">
                                  <StatusBadge tone={ch.active ? "success" : "neutral"}>
                                    {ch.active ? "Đang hoạt động" : "Tạm dừng"}
                                  </StatusBadge>
                                  {ch.channel_kind === "ZALO_OA" ? (
                                    <span className="text-xs text-muted font-mono">
                                      ZNS:{" "}
                                      {ch.zns_invite_template_id ?? "Chưa cấu hình"}
                                    </span>
                                  ) : null}
                                </div>
                              </td>
                              <td data-card-actions="true" className={DATA_TABLE_TD_CLASS}>
                                <RowActionCluster>
                                  <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    onClick={() => openChannelModal(ch)}
                                  >
                                    Sửa
                                  </Button>
                                </RowActionCluster>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </DataTableContainer>
                )}
                </Card>
              </div>
            ) : null}
            </div>
            ) : null}
          </div>
        ) : null}

        {/* ================================================================= */}
        {/* TAB 3: BÁO CÁO HIỆU SUẤT (Manager / Admin / BOD)                  */}
        {/* ================================================================= */}
        {activeTab === "analytics" ? (
          <div role="tabpanel" className={styles.workspace}>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void loadAnalytics(analyticsFilters);
              }}
            >
              <FilterToolbar
                summary={
                  analyticsData ? (
                    <span className={styles.tabNums}>
                      Kỳ báo cáo: {formatHcmDateOnly(analyticsData.date_from)} →{" "}
                      {formatHcmDateOnly(analyticsData.date_to)}
                    </span>
                  ) : (
                    "Chọn khoảng ngày và bộ lọc để xem báo cáo hiệu suất tổng hợp."
                  )
                }
                actions={
                  <Button
                    type="submit"
                    variant="primary"
                    size="md"
                    loading={analyticsLoading}
                  >
                    <BarChart3 className="h-4 w-4" aria-hidden="true" />
                    Xem báo cáo
                  </Button>
                }
              >
                <div className="space-y-3">
                  <div
                    role="group"
                    aria-label="Chọn nhanh khoảng thời gian báo cáo"
                    data-testid="crm-analytics-date-presets"
                    className="flex flex-wrap items-center gap-1.5"
                  >
                    {CRM_ANALYTICS_DATE_PRESETS.map((preset) => {
                      const isActive = activeAnalyticsPreset === preset.key;
                      return (
                        <button
                          key={preset.key}
                          type="button"
                          aria-pressed={isActive}
                          data-testid={`crm-analytics-preset-${preset.key}`}
                          disabled={analyticsLoading}
                          onClick={() => handleApplyAnalyticsPreset(preset.key)}
                          className={
                            isActive
                              ? "inline-flex min-h-8 items-center rounded-full border border-primary bg-primary px-3 text-xs font-semibold text-primary-foreground transition-colors"
                              : "inline-flex min-h-8 items-center rounded-full border border-border bg-surface px-3 text-xs font-medium text-foreground transition-colors hover:border-primary hover:text-primary"
                          }
                        >
                          {preset.label}
                        </button>
                      );
                    })}
                  </div>
                  <div className={styles.filterGrid}>
                    <div className={styles.fieldGroup}>
                      <label htmlFor="an-from" className={styles.fieldLabel}>
                        Từ ngày
                      </label>
                      <VnDateField
                        id="an-from"
                        showCalendarButton
                        value={analyticsFilters.date_from}
                        onChange={(iso) =>
                          setAnalyticsFilters((prev) => ({ ...prev, date_from: iso }))
                        }
                      />
                    </div>
                    <div className={styles.fieldGroup}>
                      <label htmlFor="an-to" className={styles.fieldLabel}>
                        Đến ngày
                      </label>
                      <VnDateField
                        id="an-to"
                        showCalendarButton
                        value={analyticsFilters.date_to}
                        onChange={(iso) =>
                          setAnalyticsFilters((prev) => ({ ...prev, date_to: iso }))
                        }
                      />
                    </div>
                    <div className={styles.fieldGroup}>
                      <label htmlFor="an-channel" className={styles.fieldLabel}>
                        Kênh nguồn
                      </label>
                      <select
                        id="an-channel"
                        className={styles.inputControl}
                        value={analyticsFilters.source_channel}
                        onChange={(e) =>
                          setAnalyticsFilters((prev) => ({
                            ...prev,
                            source_channel: e.target.value as CrmSourceChannel | "",
                          }))
                        }
                      >
                        <option value="">Tất cả kênh nguồn</option>
                        {CRM_SOURCE_CHANNELS.map((ch) => (
                          <option key={ch} value={ch}>
                            {SOURCE_CHANNEL_LABELS[ch]}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className={styles.fieldGroup}>
                      <label htmlFor="an-project" className={styles.fieldLabel}>
                        Dự án mục tiêu
                      </label>
                      <CrmProjectFilterCombobox
                        id="an-project"
                        dataTestId="crm-analytics-project-filter"
                        ariaLabel="Dự án mục tiêu"
                        allLabel="Tất cả dự án"
                        projects={catalogs?.projects ?? []}
                        value={analyticsFilters.project_id}
                        onChange={(next) =>
                          setAnalyticsFilters((prev) => ({
                            ...prev,
                            project_id: next,
                          }))
                        }
                      />
                    </div>
                  </div>
                </div>
              </FilterToolbar>
            </form>

            {analyticsError ? <ErrorState detail={analyticsError} /> : null}

            {analyticsData ? (
              <>
                {/* Funnel KPI Strip */}
                <section aria-label="Chỉ số phễu chuyển đổi" className={styles.kpiGrid}>
                  <div className={styles.kpiCard}>
                    <span className={styles.kpiLabel}>Tổng Lead / Chu kỳ</span>
                    <span className={styles.kpiValue}>
                      {analyticsData.funnel.total_cycles}
                    </span>
                  </div>
                  <div className={styles.kpiCard}>
                    <span className={styles.kpiLabel}>Kho Lead chung</span>
                    <span className={styles.kpiValue}>
                      {analyticsData.funnel.queued_count}
                    </span>
                  </div>
                  <div className={styles.kpiCard}>
                    <span className={styles.kpiLabel}>Đã giao nhân viên</span>
                    <span className={styles.kpiValue}>
                      {analyticsData.funnel.assigned_count}
                    </span>
                    <span className={styles.kpiSub}>
                      Đang liên hệ: {analyticsData.funnel.contacting_count}
                    </span>
                  </div>
                  <div className={styles.kpiCard}>
                    <span className={styles.kpiLabel}>Đã liên hệ lần đầu</span>
                    <span className={styles.kpiValue}>
                      {analyticsData.funnel.first_contacted_count ?? 0}
                    </span>
                    <span className={styles.kpiSub}>
                      Tổng lượt chạm: {analyticsData.funnel.total_attempts_count ?? 0}
                    </span>
                  </div>
                  <div className={styles.kpiCard}>
                    <span className={styles.kpiLabel}>Hẹn phỏng vấn</span>
                    <span className={styles.kpiValue}>
                      {analyticsData.funnel.interview_scheduled_count}
                    </span>
                    <span className={styles.kpiSub}>
                      Lịch hẹn: {analyticsData.funnel.scheduled_appointments_count ?? 0}
                    </span>
                  </div>
                  <div className={styles.kpiCard}>
                    <span className={styles.kpiLabel}>Chờ đối soát</span>
                    <span className={styles.kpiValue}>
                      {analyticsData.funnel.pending_reconcile_count}
                    </span>
                    <span className={styles.kpiSub}>
                      Đang quá hạn: {analyticsData.funnel.overdue_open_count ?? 0}
                    </span>
                  </div>
                  <div className={`${styles.kpiCard} ${styles.kpiCardHighlight}`}>
                    <span className={styles.kpiLabel}>Tổng chốt nhận việc</span>
                    <span className={styles.kpiValue}>
                      {analyticsData.funnel.converted_count}
                    </span>
                    <span className={styles.kpiSub}>
                      Mới: {analyticsData.funnel.converted_new_lead_count ?? 0} · NLĐ cũ:{" "}
                      {analyticsData.funnel.converted_recare_off_count ?? 0}
                    </span>
                  </div>
                  <div className={`${styles.kpiCard} ${styles.kpiCardHighlight}`}>
                    <span className={styles.kpiLabel}>Tỷ lệ chốt (%)</span>
                    <span className={styles.kpiValue}>
                      {analyticsData.funnel.conversion_rate_pct}%
                    </span>
                  </div>
                </section>

                {/* Bot & Omnichannel Lead Performance Section (0-PII, from BI lead sources) */}
                <CrmBotPerformanceSection
                  botPerformance={analyticsData.bot_performance}
                  botByChannelAccount={analyticsData.bot_by_channel_account}
                  botByFbCampaign={analyticsData.bot_by_fb_campaign}
                />

                {/* Omnichannel 0-PII Performance Strip */}
                <CrmOmnichannelAnalyticsStrip
                  omnichannel={
                    (
                      analyticsData as CrmAnalyticsSummary & {
                        omnichannel?: CrmOmnichannelAnalytics;
                      }
                    ).omnichannel
                  }
                />

                {/* UX-7 Matrix: Nỗ lực Chăm sóc × Kết quả Convert theo Nhân viên phụ trách */}
                <Card>
                  <CardHeader
                    title="Ma trận Nỗ lực Chăm sóc × Kết quả Chốt việc theo Nhân viên phụ trách"
                    description="Mặc định hiển thị đội Telesale; chuyển sang Toàn bộ để xem cả nhân sự khác. Bấm vào tên nhân viên để xem báo cáo nhanh."
                    action={
                      <div
                        role="group"
                        aria-label="Phạm vi nhân sự trong ma trận"
                        data-testid="crm-analytics-matrix-scope-toggle"
                        className="inline-flex rounded-full border border-border bg-surface-muted p-0.5 text-xs"
                      >
                        <button
                          type="button"
                          aria-pressed={analyticsMatrixScope === "TELESALE"}
                          data-testid="crm-analytics-matrix-scope-telesale"
                          onClick={() => setAnalyticsMatrixScope("TELESALE")}
                          className={
                            analyticsMatrixScope === "TELESALE"
                              ? "inline-flex min-h-8 items-center gap-1 rounded-full bg-primary px-3 font-semibold text-primary-foreground transition-colors"
                              : "inline-flex min-h-8 items-center gap-1 rounded-full px-3 font-medium text-muted transition-colors hover:text-foreground"
                          }
                        >
                          <Headset className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>
                            Đội Telesale ({analyticsStaffMatrixResult.telesaleCount})
                          </span>
                        </button>
                        <button
                          type="button"
                          aria-pressed={analyticsMatrixScope === "ALL"}
                          data-testid="crm-analytics-matrix-scope-all"
                          onClick={() => setAnalyticsMatrixScope("ALL")}
                          className={
                            analyticsMatrixScope === "ALL"
                              ? "inline-flex min-h-8 items-center rounded-full bg-primary px-3 font-semibold text-primary-foreground transition-colors"
                              : "inline-flex min-h-8 items-center rounded-full px-3 font-medium text-muted transition-colors hover:text-foreground"
                          }
                        >
                          <span>
                            Toàn bộ ({analyticsStaffMatrixResult.allCount})
                          </span>
                        </button>
                      </div>
                    }
                  />
                  {analyticsData.by_mkt_staff.length === 0 ? (
                    <EmptyState title="Chưa có dữ liệu Nhân viên phụ trách trong kỳ báo cáo" />
                  ) : analyticsStaffMatrixResult.visibleRows.length === 0 ? (
                    <div className="space-y-3 pb-2">
                      <EmptyState
                        title="Chưa có nhân sự đội Telesale phát sinh số liệu trong kỳ"
                        description={`Hiện có ${analyticsStaffMatrixResult.allCount} nhân sự khác có số liệu trong kỳ báo cáo này.`}
                      />
                      <div className="flex justify-center">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => setAnalyticsMatrixScope("ALL")}
                        >
                          Xem toàn bộ nhân sự ({analyticsStaffMatrixResult.allCount})
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <ReportTableContainer>
                      <table className={REPORT_TABLE_CLASS}>
                        <thead className={REPORT_TABLE_HEAD_CLASS}>
                          <tr>
                            <th className={REPORT_TABLE_TH_CLASS}>Nhân viên phụ trách</th>
                            <th className={`${REPORT_TABLE_TH_CLASS} text-right`}>
                              Được giao
                            </th>
                            <th className={`${REPORT_TABLE_TH_CLASS} text-right`}>
                              Đã gọi lần đầu
                            </th>
                            <th className={`${REPORT_TABLE_TH_CLASS} text-right`}>
                              Tương tác 2 chiều
                            </th>
                            <th className={`${REPORT_TABLE_TH_CLASS} text-right`}>
                              Tổng lượt Gọi/Zalo
                            </th>
                            <th className={`${REPORT_TABLE_TH_CLASS} text-right`}>
                              Lịch hẹn
                            </th>
                            <th className={`${REPORT_TABLE_TH_CLASS} text-right`}>
                              Đang quá hạn
                            </th>
                            <th className={`${REPORT_TABLE_TH_CLASS} text-right`}>
                              Chốt tuyển mới
                            </th>
                            <th className={`${REPORT_TABLE_TH_CLASS} text-right`}>
                              Chốt NLĐ cũ nghỉ
                            </th>
                            <th className={`${REPORT_TABLE_TH_CLASS} text-right`}>
                              Tổng chốt nhận việc
                            </th>
                            <th className={`${REPORT_TABLE_TH_CLASS} text-right`}>
                              Tỷ lệ chốt (%)
                            </th>
                          </tr>
                        </thead>
                        <tbody>
                          {analyticsStaffMatrixResult.visibleRows.map((row) => {
                            const isTelesaleRow =
                              row.is_telesale === true ||
                              telesaleUserIds.has(row.app_user_id);
                            return (
                            <tr key={row.app_user_id} className={REPORT_TABLE_ROW_CLASS}>
                              <td
                                className={`${REPORT_TABLE_TD_CLASS} font-semibold text-[var(--navy)]`}
                              >
                                <button
                                  type="button"
                                  data-testid={`crm-analytics-staff-btn-${row.app_user_id}`}
                                  onClick={() =>
                                    setSelectedAnalyticsStaffId(row.app_user_id)
                                  }
                                  className="inline-flex cursor-pointer items-center gap-1.5 text-left font-semibold text-[var(--navy)] transition-colors hover:text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                                >
                                  {isTelesaleRow ? (
                                    <Headset
                                      className="h-3.5 w-3.5 shrink-0 text-primary"
                                      aria-hidden="true"
                                    />
                                  ) : null}
                                  <span>{row.display_name}</span>
                                  {analyticsMatrixScope === "ALL" && isTelesaleRow ? (
                                    <StatusBadge tone="primary">Telesale</StatusBadge>
                                  ) : null}
                                </button>
                              </td>
                              <td
                                className={`${REPORT_TABLE_TD_CLASS} text-right ${styles.tabNums}`}
                              >
                                {row.assigned_cycle_count}
                              </td>
                              <td
                                className={`${REPORT_TABLE_TD_CLASS} text-right ${styles.tabNums}`}
                              >
                                {row.first_contacted_count ?? 0}
                              </td>
                              <td
                                className={`${REPORT_TABLE_TD_CLASS} text-right ${styles.tabNums}`}
                              >
                                {row.meaningful_touched_count}
                              </td>
                              <td
                                className={`${REPORT_TABLE_TD_CLASS} text-right ${styles.tabNums}`}
                              >
                                {row.total_attempts_count ?? 0}
                              </td>
                              <td
                                className={`${REPORT_TABLE_TD_CLASS} text-right ${styles.tabNums}`}
                              >
                                {row.scheduled_appointments_count ?? 0}
                              </td>
                              <td
                                className={`${REPORT_TABLE_TD_CLASS} text-right ${styles.tabNums}`}
                              >
                                {(row.overdue_open_count ?? 0) > 0 ? (
                                  <StatusBadge tone="danger">
                                    {row.overdue_open_count}
                                  </StatusBadge>
                                ) : (
                                  0
                                )}
                              </td>
                              <td
                                className={`${REPORT_TABLE_TD_CLASS} text-right font-semibold text-emerald-700 dark:text-emerald-300 ${styles.tabNums}`}
                              >
                                {row.converted_new_lead_count ?? 0}
                              </td>
                              <td
                                className={`${REPORT_TABLE_TD_CLASS} text-right font-semibold text-sky-700 dark:text-sky-300 ${styles.tabNums}`}
                              >
                                {row.converted_recare_off_count ?? 0}
                              </td>
                              <td
                                className={`${REPORT_TABLE_TD_CLASS} text-right font-bold ${styles.tabNums}`}
                              >
                                {row.converted_count}
                              </td>
                              <td
                                className={`${REPORT_TABLE_TD_CLASS} text-right font-bold text-primary ${styles.tabNums}`}
                              >
                                {row.conversion_rate_pct}%
                              </td>
                            </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </ReportTableContainer>
                  )}
                </Card>

                {/* Breakdown Tables & Bars: Kênh nguồn, Dự án, Tag màu */}
                <div className={styles.breakdownGrid}>
                  <Card>
                    <CardHeader title="Phân tích theo Kênh nguồn" />
                    {analyticsData.by_source_channel.length === 0 ? (
                      <EmptyState title="Chưa có dữ liệu kênh nguồn" />
                    ) : (
                      <div className="space-y-3">
                        {analyticsData.by_source_channel.map((row) => (
                          <div key={row.source_channel} className="space-y-1">
                            <div className="flex items-center justify-between gap-2 text-sm">
                              <span className="font-medium text-[var(--navy)]">
                                {SOURCE_CHANNEL_LABELS[row.source_channel] ??
                                  row.source_channel}
                              </span>
                              <span className={`text-xs text-muted ${styles.tabNums}`}>
                                {row.cycle_count} chu kỳ ·{" "}
                                <strong className="text-foreground">
                                  {row.converted_count} chốt ({row.conversion_rate_pct}
                                  %)
                                </strong>
                              </span>
                            </div>
                            <div className={styles.barTrack}>
                              <div
                                className={styles.barFill}
                                style={{
                                  width: `${Math.round(
                                    (row.cycle_count / maxChannelCycles) * 100,
                                  )}%`,
                                }}
                              />
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </Card>

                  <Card>
                    <CardHeader title="Phân tích theo Dự án mục tiêu" />
                    {analyticsData.by_project.length === 0 ? (
                      <EmptyState title="Chưa có dữ liệu dự án" />
                    ) : (
                      <div className="space-y-3">
                        {analyticsData.by_project.map((row) => (
                          <div key={row.project_id} className="space-y-1">
                            <div className="flex items-center justify-between gap-2 text-sm">
                              <span className="truncate font-medium text-[var(--navy)]">
                                {row.project_name}
                              </span>
                              <span
                                className={`shrink-0 text-xs text-muted ${styles.tabNums}`}
                              >
                                {row.cycle_count} chu kỳ ·{" "}
                                <strong className="text-foreground">
                                  {row.converted_count} chốt ({row.conversion_rate_pct}
                                  %)
                                </strong>
                              </span>
                            </div>
                            <div className={styles.barTrack}>
                              <div
                                className={styles.barFill}
                                style={{
                                  width: `${Math.round(
                                    (row.cycle_count / maxProjectCycles) * 100,
                                  )}%`,
                                }}
                              />
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </Card>

                  {(analyticsData.by_channel_account?.length ?? 0) > 0 ? (
                    <Card data-testid="crm-analytics-by-channel-account">
                      <CardHeader title="Phân tích theo Fanpage / Kênh chi tiết" />
                      <div className="space-y-3">
                        {analyticsData.by_channel_account!.map((row) => {
                          const maxFanpage = Math.max(
                            1,
                            ...analyticsData.by_channel_account!.map((r) => r.cycle_count),
                          );
                          const key =
                            row.channel_account_id ??
                            row.external_account_id ??
                            row.channel_name;
                          return (
                            <div key={key} className="space-y-1">
                              <div className="flex items-center justify-between gap-2 text-sm">
                                <span className="truncate font-medium text-[var(--navy)]">
                                  {row.channel_name}
                                  {row.branch_name ? (
                                    <span className="ml-1.5 text-xs font-normal text-muted">
                                      ({row.branch_name})
                                    </span>
                                  ) : null}
                                </span>
                                <span
                                  className={`shrink-0 text-xs text-muted ${styles.tabNums}`}
                                >
                                  {row.cycle_count} chu kỳ ·{" "}
                                  <strong className="text-foreground">
                                    {row.converted_count} chốt ({row.conversion_rate_pct}
                                    %)
                                  </strong>
                                </span>
                              </div>
                              <div className={styles.barTrack}>
                                <div
                                  className={styles.barFill}
                                  style={{
                                    width: `${Math.round(
                                      (row.cycle_count / maxFanpage) * 100,
                                    )}%`,
                                  }}
                                />
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </Card>
                  ) : null}

                  {(analyticsData.by_branch?.length ?? 0) > 0 ? (
                    <Card data-testid="crm-analytics-by-branch">
                      <CardHeader title="Phân tích theo Chi nhánh nguồn" />
                      <div className="space-y-3">
                        {analyticsData.by_branch!.map((row) => {
                          const maxBr = Math.max(
                            1,
                            ...analyticsData.by_branch!.map((r) => r.cycle_count),
                          );
                          return (
                            <div
                              key={row.branch_id ?? row.branch_name}
                              className="space-y-1"
                            >
                              <div className="flex items-center justify-between gap-2 text-sm">
                                <span className="truncate font-medium text-[var(--navy)]">
                                  {row.branch_name}
                                  {row.branch_code ? ` (${row.branch_code})` : ""}
                                </span>
                                <span
                                  className={`shrink-0 text-xs text-muted ${styles.tabNums}`}
                                >
                                  {row.cycle_count} chu kỳ ·{" "}
                                  <strong className="text-foreground">
                                    {row.converted_count} chốt ({row.conversion_rate_pct}
                                    %)
                                  </strong>
                                </span>
                              </div>
                              <div className={styles.barTrack}>
                                <div
                                  className={styles.barFill}
                                  style={{
                                    width: `${Math.round(
                                      (row.cycle_count / maxBr) * 100,
                                    )}%`,
                                  }}
                                />
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </Card>
                  ) : null}

                  <Card>
                    <CardHeader title="Phân tích theo Tag màu chăm sóc" />
                    {(analyticsData.by_tag ?? []).length === 0 ? (
                      <EmptyState title="Chưa có dữ liệu Tag trong kỳ báo cáo" />
                    ) : (
                      <div className="space-y-3">
                        {(analyticsData.by_tag ?? []).map((row) => (
                          <div key={row.tag_id} className="space-y-1">
                            <div className="flex items-center justify-between gap-2 text-sm">
                              <CrmTagBadge
                                tag={{
                                  tag_id: row.tag_id,
                                  label: row.label,
                                  color_key: row.color_key,
                                }}
                                compact
                              />
                              <span
                                className={`shrink-0 text-xs text-muted ${styles.tabNums}`}
                              >
                                {row.cycle_count} chu kỳ ·{" "}
                                <strong className="text-foreground">
                                  {row.converted_count} chốt ({row.conversion_rate_pct}
                                  %)
                                </strong>
                              </span>
                            </div>
                            <div className={styles.barTrack}>
                              <div
                                className={styles.barFill}
                                style={{
                                  width: `${Math.round(
                                    (row.cycle_count / maxTagCycles) * 100,
                                  )}%`,
                                }}
                              />
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </Card>
                </div>
              </>
            ) : analyticsLoading ? (
              <Card>
                <div className="h-44 animate-pulse rounded-xl bg-surface-muted" />
              </Card>
            ) : null}
          </div>
        ) : null}
      </div>

      {/* Per-Agent Quick Analytics Report Popup */}
      <FormDialog
        open={selectedAnalyticsStaffRow !== null}
        onOpenChange={(open) => {
          if (!open) setSelectedAnalyticsStaffId(null);
        }}
        title={
          <span className="inline-flex flex-wrap items-center gap-2">
            <span>{selectedAnalyticsStaffRow?.display_name ?? "Báo cáo nhân viên"}</span>
            {selectedAnalyticsStaffIsTelesale ? (
              <StatusBadge tone="primary">Telesale</StatusBadge>
            ) : null}
          </span>
        }
        description={
          analyticsData
            ? `Kỳ báo cáo: ${formatHcmDateOnly(analyticsData.date_from)} → ${formatHcmDateOnly(analyticsData.date_to)}${
                analyticsFilters.source_channel
                  ? ` · Kênh: ${SOURCE_CHANNEL_LABELS[analyticsFilters.source_channel]}`
                  : ""
              }${
                analyticsFilters.project_id
                  ? ` · Dự án: ${
                      catalogs?.projects.find((p) => p.project_id === analyticsFilters.project_id)
                        ?.display_name ?? analyticsFilters.project_id
                    }`
                  : ""
              }`
            : undefined
        }
        dataTestId="crm-analytics-staff-popup"
        contentClassName="sm:w-[min(46rem,calc(100vw-2rem))]"
      >
        {selectedAnalyticsStaffRow && selectedAnalyticsStaffMetrics ? (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
              <div className="rounded-xl border border-border bg-surface-muted/50 p-3">
                <p className="text-[11px] font-medium text-muted">Được giao</p>
                <p className={`mt-1 text-xl font-bold text-[var(--navy)] ${styles.tabNums}`}>
                  {selectedAnalyticsStaffMetrics.assignedCount}
                </p>
                <p className={`text-[11px] text-muted ${styles.tabNums}`}>
                  {selectedAnalyticsStaffMetrics.shareOfAssignedPct}% tỷ trọng đội
                </p>
              </div>
              <div className="rounded-xl border border-border bg-surface-muted/50 p-3">
                <p className="text-[11px] font-medium text-muted">Đã gọi lần đầu</p>
                <p className={`mt-1 text-xl font-bold text-[var(--navy)] ${styles.tabNums}`}>
                  {selectedAnalyticsStaffMetrics.firstContactedCount}
                </p>
                <p className={`text-[11px] text-muted ${styles.tabNums}`}>
                  {selectedAnalyticsStaffMetrics.firstContactRatePct}% số được giao
                </p>
              </div>
              <div className="rounded-xl border border-border bg-surface-muted/50 p-3">
                <p className="text-[11px] font-medium text-muted">Chưa liên hệ</p>
                <p className={`mt-1 text-xl font-bold text-amber-700 dark:text-amber-300 ${styles.tabNums}`}>
                  {selectedAnalyticsStaffMetrics.uncontactedCount}
                </p>
                <p className="text-[11px] text-muted">Chưa có lượt gọi đầu</p>
              </div>
              <div className="rounded-xl border border-border bg-surface-muted/50 p-3">
                <p className="text-[11px] font-medium text-muted">Tương tác 2 chiều</p>
                <p className={`mt-1 text-xl font-bold text-[var(--navy)] ${styles.tabNums}`}>
                  {selectedAnalyticsStaffMetrics.meaningfulTouchedCount}
                </p>
                <p className={`text-[11px] text-muted ${styles.tabNums}`}>
                  {selectedAnalyticsStaffMetrics.meaningfulRatePct}% số được giao
                </p>
              </div>
              <div className="rounded-xl border border-border bg-surface-muted/50 p-3">
                <p className="text-[11px] font-medium text-muted">Tổng lượt Gọi/Zalo</p>
                <p className={`mt-1 text-xl font-bold text-[var(--navy)] ${styles.tabNums}`}>
                  {selectedAnalyticsStaffMetrics.totalAttemptsCount}
                </p>
                <p className={`text-[11px] text-muted ${styles.tabNums}`}>
                  TB {selectedAnalyticsStaffMetrics.avgAttemptsPerContacted} lượt/lead
                </p>
              </div>
              <div className="rounded-xl border border-border bg-surface-muted/50 p-3">
                <p className="text-[11px] font-medium text-muted">Lịch hẹn</p>
                <p className={`mt-1 text-xl font-bold text-[var(--navy)] ${styles.tabNums}`}>
                  {selectedAnalyticsStaffMetrics.scheduledAppointmentsCount}
                </p>
                <p className="text-[11px] text-muted">Đang lên lịch</p>
              </div>
              <div className="rounded-xl border border-border bg-surface-muted/50 p-3">
                <p className="text-[11px] font-medium text-muted">Đang quá hạn</p>
                <p
                  className={`mt-1 text-xl font-bold ${styles.tabNums} ${
                    selectedAnalyticsStaffMetrics.overdueOpenCount > 0
                      ? "text-rose-700 dark:text-rose-300"
                      : "text-[var(--navy)]"
                  }`}
                >
                  {selectedAnalyticsStaffMetrics.overdueOpenCount}
                </p>
                <p className="text-[11px] text-muted">Hồ sơ cần xử lý gấp</p>
              </div>
              <div className="rounded-xl border border-primary/30 bg-primary/8 p-3">
                <p className="text-[11px] font-medium text-muted">Tổng chốt / Tỷ lệ</p>
                <p className={`mt-1 text-xl font-bold text-primary ${styles.tabNums}`}>
                  {selectedAnalyticsStaffMetrics.convertedTotalCount}{" "}
                  <span className="text-sm font-semibold">
                    ({selectedAnalyticsStaffMetrics.conversionRatePct}%)
                  </span>
                </p>
                <p className={`text-[11px] text-muted ${styles.tabNums}`}>
                  Mới: {selectedAnalyticsStaffMetrics.convertedNewCount} · NLĐ cũ:{" "}
                  {selectedAnalyticsStaffMetrics.convertedRecareCount}
                </p>
              </div>
            </div>

            <div className="space-y-2.5 rounded-xl border border-border p-3.5">
              <p className="text-xs font-semibold text-[var(--navy)]">
                Phễu chăm sóc cá nhân trong kỳ
              </p>
              {[
                {
                  label: "Được giao",
                  value: selectedAnalyticsStaffMetrics.assignedCount,
                  pct: selectedAnalyticsStaffMetrics.assignedCount > 0 ? 100 : 0,
                },
                {
                  label: "Đã gọi lần đầu",
                  value: selectedAnalyticsStaffMetrics.firstContactedCount,
                  pct: selectedAnalyticsStaffMetrics.firstContactRatePct,
                },
                {
                  label: "Tương tác 2 chiều",
                  value: selectedAnalyticsStaffMetrics.meaningfulTouchedCount,
                  pct: selectedAnalyticsStaffMetrics.meaningfulRatePct,
                },
                {
                  label: "Chốt nhận việc",
                  value: selectedAnalyticsStaffMetrics.convertedTotalCount,
                  pct: selectedAnalyticsStaffMetrics.conversionRatePct,
                },
              ].map((step) => (
                <div key={step.label} className="space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-muted">{step.label}</span>
                    <span className={`font-semibold text-foreground ${styles.tabNums}`}>
                      {step.value} ({step.pct}%)
                    </span>
                  </div>
                  <div className={styles.barTrack}>
                    <div
                      className={styles.barFill}
                      style={{ width: `${Math.min(100, Math.max(0, Math.round(step.pct)))}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>

            {selectedAnalyticsStaffWeight ? (
              <div className="rounded-xl border border-border bg-surface-muted/40 p-3.5">
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs font-semibold text-[var(--navy)]">
                    Trạng thái hiện tại (trực tiếp)
                  </p>
                  <StatusBadge
                    tone={
                      selectedAnalyticsStaffWeight.auto_dispatch_enabled
                        ? "success"
                        : "neutral"
                    }
                    dot
                  >
                    {selectedAnalyticsStaffWeight.auto_dispatch_enabled
                      ? `Nhận Lead tự động: BẬT (trọng số ${selectedAnalyticsStaffWeight.allocation_weight})`
                      : "Nhận Lead tự động: TẮT"}
                  </StatusBadge>
                </div>
                <div className={`grid grid-cols-2 gap-2 text-xs sm:grid-cols-4 ${styles.tabNums}`}>
                  <div>
                    <span className="text-muted">Đang giữ: </span>
                    <strong className="text-foreground">
                      {selectedAnalyticsStaffWeight.open_assigned_count}
                    </strong>
                  </div>
                  <div>
                    <span className="text-muted">Quá hạn: </span>
                    <strong
                      className={
                        selectedAnalyticsStaffWeight.overdue_open_count > 0
                          ? "text-rose-700 dark:text-rose-300"
                          : "text-foreground"
                      }
                    >
                      {selectedAnalyticsStaffWeight.overdue_open_count}
                    </strong>
                  </div>
                  <div>
                    <span className="text-muted">7 ngày chia: </span>
                    <strong className="text-foreground">
                      {selectedAnalyticsStaffWeight.assigned_last_7d_count}
                    </strong>
                  </div>
                  <div>
                    <span className="text-muted">7 ngày chốt: </span>
                    <strong className="text-primary">
                      {selectedAnalyticsStaffWeight.converted_last_7d_count}
                    </strong>
                  </div>
                </div>
              </div>
            ) : null}

            <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
              <Button
                type="button"
                variant="ghost"
                onClick={() => setSelectedAnalyticsStaffId(null)}
              >
                Đóng
              </Button>
              {canManageCrm ? (
                <Button
                  type="button"
                  variant="primary"
                  data-testid="crm-analytics-staff-popup-view-leads"
                  onClick={() => {
                    const targetId = selectedAnalyticsStaffRow.app_user_id;
                    setSelectedAnalyticsStaffId(null);
                    setActiveTab("queue");
                    setPoolView("ASSIGNED");
                    setQueueAssigneeFilter(targetId);
                    setQueuePage(1);
                    setSelectedCycleIds([]);
                  }}
                >
                  <ExternalLink className="h-4 w-4" aria-hidden="true" />
                  Xem danh sách Lead đang phụ trách
                </Button>
              ) : null}
            </div>
          </div>
        ) : null}
      </FormDialog>

      {/* Manager Bulk / Full-Assignee Recall to Kho chung Dialog */}
      <FormDialog
        open={recallDialogMode !== null}
        onOpenChange={(open) => {
          if (!open && !recallBusy) {
            resetRecallModalState();
          }
        }}
        title={
          recallDialogMode === "ASSIGNEE"
            ? `Rút toàn bộ Lead của ${filteredAssigneeName} về Kho chung`
            : "Rút hồ sơ đã chọn về Kho chung"
        }
        description={
          recallDialogMode === "ASSIGNEE"
            ? `Thu hồi toàn bộ hồ sơ đang mở của ${filteredAssigneeName} về Kho chung để Quản lý điều phối lại.`
            : `Thu hồi ${selectedCycleIds.length} hồ sơ đã chọn về Kho chung để Quản lý điều phối lại.`
        }
        closeDisabled={recallBusy}
        dataTestId="crm-recall-to-pool-dialog"
      >
        <form
          onSubmit={(e) => void handleSubmitRecallDialog(e)}
          className="space-y-4"
        >
          <StatusBanner tone="warning">
            <span className="inline-flex items-start gap-1.5">
              <AlertTriangle
                className="mt-0.5 h-4 w-4 shrink-0"
                aria-hidden="true"
              />
              <span>
                {recallDialogMode === "ASSIGNEE" ? (
                  <>
                    Toàn bộ hồ sơ đang mở của{" "}
                    <strong>{filteredAssigneeName}</strong>
                    {typeof filteredAssigneeWeightItem?.open_assigned_count ===
                    "number" ? (
                      <>
                        {" "}
                        (hiện có{" "}
                        <strong className={styles.tabNums}>
                          {filteredAssigneeWeightItem.open_assigned_count}
                        </strong>{" "}
                        hồ sơ)
                      </>
                    ) : null}{" "}
                    sẽ được rút về <strong>Kho Lead chung</strong> (hồ sơ NLĐ
                    Vendor nghỉ việc về <strong>Kho Vendor</strong>) và{" "}
                    <strong>giữ nguyên tại kho</strong> (không tự bắn lại sang
                    Telesale).
                  </>
                ) : (
                  <>
                    <strong className={styles.tabNums}>
                      {selectedCycleIds.length}
                    </strong>{" "}
                    hồ sơ đã chọn sẽ được rút về{" "}
                    <strong>Kho Lead chung</strong> (hồ sơ NLĐ Vendor nghỉ việc
                    về <strong>Kho Vendor</strong>) và{" "}
                    <strong>giữ nguyên tại kho</strong> (không tự bắn lại sang
                    Telesale).
                  </>
                )}{" "}
                Hệ thống sẽ lưu rõ người phụ trách trước đó và lý do thu hồi để
                người nhận sau nắm được ngữ cảnh.
              </span>
            </span>
          </StatusBanner>

          <div className={styles.fieldGroup}>
            <label htmlFor="crm-recall-reason" className={styles.fieldLabel}>
              Lý do rút về Kho chung <span className="text-red-600">*</span>
            </label>
            <textarea
              id="crm-recall-reason"
              rows={3}
              minLength={3}
              maxLength={500}
              required
              disabled={recallBusy}
              data-testid="crm-recall-to-pool-reason"
              placeholder="VD: Nhân sự nghỉ việc riêng / nghỉ phép nhiều ngày, thu hồi về Kho chung để chia lại..."
              className={styles.inputControl}
              value={recallReason}
              onChange={(e) => setRecallReason(e.target.value)}
            />
          </div>

          {canOfferPauseAutoDispatch ? (
            <label className="flex min-h-11 items-start gap-2.5 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2.5 text-sm cursor-pointer">
              <input
                type="checkbox"
                disabled={recallBusy}
                data-testid="crm-recall-pause-auto-dispatch"
                className={`${styles.checkboxTouch} mt-0.5`}
                checked={recallPauseAutoDispatch}
                onChange={(e) => setRecallPauseAutoDispatch(e.target.checked)}
              />
              <span className="space-y-0.5">
                <span className="block font-medium text-foreground">
                  Đồng thời tạm tắt Nhận Lead tự động (Telesale) của{" "}
                  {filteredAssigneeName}
                </span>
                <span className="block text-xs text-muted">
                  Tránh hệ thống tự chia lại Lead Ads mới cho nhân sự trong thời
                  gian nghỉ. Khi đi làm lại, có thể bật lại ở tab Cấu hình &amp;
                  Đội Telesale.
                </span>
              </span>
            </label>
          ) : null}

          <div className="flex justify-end gap-2 pt-1">
            <Button
              type="button"
              variant="ghost"
              disabled={recallBusy}
              onClick={resetRecallModalState}
            >
              Hủy
            </Button>
            <Button
              type="submit"
              variant="danger"
              loading={recallBusy}
              disabled={
                recallBusy ||
                recallReason.trim().length < 3 ||
                (recallDialogMode === "SELECTED" &&
                  selectedCycleIds.length === 0) ||
                (recallDialogMode === "ASSIGNEE" && !queueAssigneeFilter)
              }
              data-testid="crm-recall-to-pool-confirm-btn"
            >
              Xác nhận rút về Kho chung
            </Button>
          </div>
        </form>
      </FormDialog>

      {/* Admin/BoD Transfer QUEUED Leads to Branch Pool Modal */}
      <FormDialog
        open={transferBranchDialogOpen}
        onOpenChange={(open) => {
          if (!open && !transferBranchBusy) {
            resetTransferBranchModal();
          }
        }}
        title="Chuyển về kho Chi nhánh"
        description={`Chuyển ${selectedCycleIds.length} hồ sơ đang chọn ở kho chờ về kho chung của chi nhánh đích.`}
      >
        <form
          onSubmit={(e) => void handleSubmitTransferBranch(e)}
          className="space-y-4"
          data-testid="crm-transfer-branch-dialog"
        >
          <div className="flex flex-col gap-1">
            <label
              htmlFor="crm-transfer-branch-select"
              className="text-xs font-semibold text-[var(--navy)]"
            >
              Chi nhánh đích *
            </label>
            <select
              id="crm-transfer-branch-select"
              data-testid="crm-transfer-branch-select"
              className={styles.inputControl}
              value={transferBranchTargetId}
              disabled={transferBranchBusy}
              onChange={(e) => setTransferBranchTargetId(e.target.value)}
            >
              <option value="">Chọn chi nhánh...</option>
              {(catalogs?.branches ?? []).map((b) => (
                <option key={b.branch_id} value={b.branch_id}>
                  {b.display_name} ({b.branch_code})
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-col gap-1">
            <label
              htmlFor="crm-transfer-branch-reason"
              className="text-xs font-semibold text-[var(--navy)]"
            >
              Ghi chú / lý do (không bắt buộc)
            </label>
            <input
              id="crm-transfer-branch-reason"
              type="text"
              maxLength={300}
              className={styles.inputControl}
              placeholder="VD: Dự án thuộc khu vực Bắc Ninh còn sót ở kho HO"
              value={transferBranchReason}
              disabled={transferBranchBusy}
              onChange={(e) => setTransferBranchReason(e.target.value)}
            />
          </div>

          <div className="flex justify-end gap-2 pt-1">
            <Button
              type="button"
              variant="ghost"
              disabled={transferBranchBusy}
              onClick={resetTransferBranchModal}
            >
              Hủy
            </Button>
            <Button
              type="submit"
              variant="primary"
              loading={transferBranchBusy}
              disabled={
                transferBranchBusy ||
                !transferBranchTargetId ||
                selectedCycleIds.length === 0
              }
              data-testid="crm-transfer-branch-confirm-btn"
            >
              Xác nhận chuyển kho
            </Button>
          </div>
        </form>
      </FormDialog>

      {/* Stop-Care Confirmation Modal (COMMON_POOL & ASSIGNED bulk action) */}
      <FormDialog
        open={stopCareDialogMode !== null}
        onOpenChange={(open) => {
          if (!open && !stopCareBusy) {
            resetStopCareModalState();
          }
        }}
        title="Đưa hồ sơ vào Kho Ngừng chăm sóc"
        description={`Bạn đang chuyển ${selectedCycleIds.length} hồ sơ đã chọn sang Kho Ngừng chăm sóc.`}
        closeDisabled={stopCareBusy}
        dataTestId="crm-stop-care-dialog"
      >
        <form
          onSubmit={(e) => void handleSubmitStopCareDialog(e)}
          className="space-y-4"
        >
          <StatusBanner tone="warning">
            <span className="inline-flex items-center gap-1.5">
              <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>
                <strong className={styles.tabNums}>{selectedCycleIds.length}</strong>{" "}
                hồ sơ đã chọn sẽ được đưa vào Kho Ngừng chăm sóc và không còn nằm trong
                danh sách điều phối hiện tại. Hồ sơ có SĐT với lý do tạm thời vẫn được giữ
                khả năng <strong>tái chăm sóc</strong> sau này; chỉ{" "}
                <strong>&ldquo;Lý do nghỉ không tuyển lại&rdquo;</strong> mới bật chặn
                liên hệ vĩnh viễn.
              </span>
            </span>
          </StatusBanner>

          {stopCareDialogMode === "ASSIGNED" ? (
            <>
              <div className={styles.fieldGroup}>
                <label htmlFor="assigned-stop-reason" className={styles.fieldLabel}>
                  Lý do ngừng chăm sóc
                </label>
                <select
                  id="assigned-stop-reason"
                  data-testid="crm-assigned-stop-care-reason"
                  disabled={stopCareBusy}
                  className={styles.inputControl}
                  value={assignedStopCareReasonCode}
                  onChange={(e) =>
                    setAssignedStopCareReasonCode(
                      e.target.value as CrmStopCareReasonCode | "",
                    )
                  }
                >
                  <option value="">Giữ theo lý do đề xuất (hoặc Khác)</option>
                  {CRM_STOP_CARE_REASON_CODES.map((code) => (
                    <option key={code} value={code}>
                      {CRM_STOP_CARE_REASON_LABELS[code]}
                    </option>
                  ))}
                </select>
              </div>
              <div className={styles.fieldGroup}>
                <label htmlFor="assigned-stop-note" className={styles.fieldLabel}>
                  Ghi chú tùy chọn
                </label>
                <textarea
                  id="assigned-stop-note"
                  rows={3}
                  maxLength={500}
                  disabled={stopCareBusy}
                  data-testid="crm-assigned-stop-care-note"
                  placeholder="Để trống để giữ nguyên ghi chú đề xuất của nhân viên..."
                  className={styles.inputControl}
                  value={stopCareNote}
                  onChange={(e) => setStopCareNote(e.target.value)}
                />
              </div>
            </>
          ) : (
            <>
              <div className={styles.fieldGroup}>
                <label htmlFor="pool-stop-reason" className={styles.fieldLabel}>
                  Lý do ngừng chăm sóc
                </label>
                <select
                  id="pool-stop-reason"
                  data-testid="crm-pool-stop-care-reason"
                  disabled={stopCareBusy}
                  className={styles.inputControl}
                  value={stopCareReasonCode}
                  onChange={(e) =>
                    setStopCareReasonCode(e.target.value as CrmStopCareReasonCode)
                  }
                >
                  {CRM_STOP_CARE_REASON_CODES.map((code) => (
                    <option key={code} value={code}>
                      {CRM_STOP_CARE_REASON_LABELS[code]}
                    </option>
                  ))}
                </select>
              </div>
              <div className={styles.fieldGroup}>
                <label htmlFor="pool-stop-note" className={styles.fieldLabel}>
                  Ghi chú tùy chọn
                </label>
                <textarea
                  id="pool-stop-note"
                  rows={3}
                  maxLength={500}
                  disabled={stopCareBusy}
                  data-testid="crm-pool-stop-care-note"
                  placeholder="Nhập ghi chú bổ sung nếu cần..."
                  className={styles.inputControl}
                  value={stopCareNote}
                  onChange={(e) => setStopCareNote(e.target.value)}
                />
              </div>
            </>
          )}

          <div className="flex justify-end gap-2 pt-1">
            <Button
              type="button"
              variant="ghost"
              disabled={stopCareBusy}
              onClick={resetStopCareModalState}
            >
              Hủy
            </Button>
            <Button
              type="submit"
              variant="danger"
              loading={stopCareBusy}
              disabled={stopCareBusy || selectedCycleIds.length === 0}
              data-testid="crm-stop-care-confirm-btn"
            >
              Xác nhận đưa vào Kho ngừng chăm sóc
            </Button>
          </div>
        </form>
      </FormDialog>

      {/* One-Click Standard Pool Cleanup & Rule-Based Dispatch Dialog */}
      <FormDialog
        open={cleanupDialogOpen}
        onOpenChange={(open) => {
          if (!open && !cleanupBusy) setCleanupDialogOpen(false);
        }}
        title="Làm sạch & Phân phối Kho Lead theo quy tắc"
        description="Hệ thống phân tuyến từng hồ sơ về đúng NVTD gốc / QLDA theo quy tắc chuẩn (KHÔNG chia bừa theo trọng số). Xem trước kết quả trước khi chạy."
        closeDisabled={cleanupBusy}
      >
        <div
          className="space-y-4"
          data-testid="crm-cleanup-standard-dialog"
        >
          <div className="space-y-2">
            <label className="flex min-h-11 items-start gap-2.5 rounded-xl border border-border bg-surface px-3 py-2 text-sm font-medium cursor-pointer">
              <input
                type="checkbox"
                disabled={cleanupBusy}
                data-testid="crm-cleanup-opt-telesale"
                className={`${styles.checkboxTouch} mt-0.5`}
                checked={cleanupDispatchResidual}
                onChange={(e) => {
                  const next = e.target.checked;
                  setCleanupDispatchResidual(next);
                  void runCleanupStandardPreview(next, cleanupArchiveNoPhone);
                }}
              />
              <span>
                Chuyển phần còn lại (Ads / mất NVTD gốc / quá hạn thu hồi) cho đội Telesale
              </span>
            </label>

            <label className="flex min-h-11 items-start gap-2.5 rounded-xl border border-border bg-surface px-3 py-2 text-sm font-medium cursor-pointer">
              <input
                type="checkbox"
                disabled={cleanupBusy}
                data-testid="crm-cleanup-opt-no-phone"
                className={`${styles.checkboxTouch} mt-0.5`}
                checked={cleanupArchiveNoPhone}
                onChange={(e) => {
                  const next = e.target.checked;
                  setCleanupArchiveNoPhone(next);
                  void runCleanupStandardPreview(cleanupDispatchResidual, next);
                }}
              />
              <span>
                Dọn hồ sơ thiếu SĐT sang Dừng chăm sóc (không chặn mở lại khi có SĐT mới)
              </span>
            </label>
          </div>

          {cleanupPreviewError ? <ErrorState detail={cleanupPreviewError} /> : null}

          {cleanupPreviewLoading && !cleanupPreview ? (
            <div className="h-32 animate-pulse rounded-xl bg-surface-muted" />
          ) : cleanupPreview ? (
            <div
              className="space-y-3"
              data-testid="crm-cleanup-preview-summary"
            >
              {cleanupDispatchResidual &&
              cleanupPreview.active_telesale_count === 0 ? (
                <StatusBanner
                  tone="warning"
                  title="Chưa có nhân sự Telesale hoạt động"
                  dataTestId="crm-cleanup-no-telesale-warning"
                >
                  Chưa bật nhân sự Telesale nào (trọng số &gt; 0 &amp; Nhận tự động). Phần hồ sơ Ads / thu hồi / mất NVTD gốc sẽ giữ nguyên ở Kho Lead chung.
                </StatusBanner>
              ) : null}

              <div className="rounded-xl border border-border/80 bg-surface-muted/40 p-3 space-y-2 text-sm">
                <div className="flex items-center justify-between border-b border-border/60 pb-2">
                  <span className="font-semibold text-[var(--navy)]">
                    Tổng hồ sơ khớp bộ lọc Kho Lead chung
                  </span>
                  <strong className={`text-base text-[var(--navy)] ${styles.tabNums}`}>
                    {cleanupPreview.total_matching}
                  </strong>
                </div>
                <div className="grid grid-cols-1 gap-1.5 text-xs sm:grid-cols-2">
                  <div className="flex items-center justify-between rounded-lg bg-surface px-2.5 py-1.5 border border-border/60">
                    <span className="text-muted">Giao NVTD gốc ({shortName}/CTV)</span>
                    <strong className={`text-foreground ${styles.tabNums}`}>
                      {cleanupPreview.to_original_recruiter_count}
                    </strong>
                  </div>
                  <div className="flex items-center justify-between rounded-lg bg-surface px-2.5 py-1.5 border border-border/60">
                    <span className="text-muted">Giao QLDA dự án gần nhất (Vendor)</span>
                    <strong className={`text-foreground ${styles.tabNums}`}>
                      {cleanupPreview.to_vendor_pm_count}
                    </strong>
                  </div>
                  <div className="flex items-center justify-between rounded-lg bg-surface px-2.5 py-1.5 border border-border/60">
                    <span className="text-muted">Giao QLDA đơn Web</span>
                    <strong className={`text-foreground ${styles.tabNums}`}>
                      {cleanupPreview.to_web_pm_count}
                    </strong>
                  </div>
                  <div className="flex items-center justify-between rounded-lg bg-surface px-2.5 py-1.5 border border-border/60">
                    <span className="text-muted">
                      Giao Đội Telesale ({cleanupPreview.active_telesale_count} NV)
                    </span>
                    <strong className={`text-primary ${styles.tabNums}`}>
                      {cleanupPreview.to_telesale_count}
                    </strong>
                  </div>
                  <div className="flex items-center justify-between rounded-lg bg-surface px-2.5 py-1.5 border border-border/60">
                    <span className="text-muted">Dọn thiếu SĐT → Dừng CS</span>
                    <strong className={`text-foreground ${styles.tabNums}`}>
                      {cleanupPreview.archive_no_phone_count}
                    </strong>
                  </div>
                  <div className="flex items-center justify-between rounded-lg bg-surface px-2.5 py-1.5 border border-border/60">
                    <span className="text-muted">Giữ nguyên ở Kho Lead chung</span>
                    <strong className={`text-muted ${styles.tabNums}`}>
                      {cleanupPreview.remaining_queued_count}
                    </strong>
                  </div>
                </div>
              </div>
            </div>
          ) : null}

          {cleanupBusy && cleanupProgress ? (
            <div
              className="space-y-1.5 rounded-xl border border-primary/25 bg-primary/5 p-3"
              data-testid="crm-cleanup-progress"
            >
              <div className="flex items-center justify-between text-xs font-medium text-[var(--navy)]">
                <span>Đang xử lý từng lô 500 hồ sơ (lô #{cleanupProgress.batchesDone + 1})...</span>
                <span className={styles.tabNums}>
                  {cleanupProgress.processedSoFar} /{" "}
                  {Math.max(cleanupProgress.totalTarget, cleanupProgress.processedSoFar)}
                </span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-surface-muted">
                <div
                  className="h-full rounded-full bg-primary transition-all duration-200"
                  style={{
                    width: `${
                      cleanupProgress.totalTarget > 0
                        ? Math.min(
                            100,
                            Math.round(
                              (cleanupProgress.processedSoFar /
                                cleanupProgress.totalTarget) *
                                100,
                            ),
                          )
                        : 100
                    }%`,
                  }}
                />
              </div>
            </div>
          ) : null}

          <div className="flex justify-end gap-2 pt-1">
            <Button
              type="button"
              variant="ghost"
              disabled={cleanupBusy}
              onClick={() => setCleanupDialogOpen(false)}
            >
              Hủy
            </Button>
            <Button
              type="button"
              variant="primary"
              loading={cleanupBusy}
              disabled={
                cleanupBusy ||
                cleanupPreviewLoading ||
                !cleanupPreview ||
                cleanupPreview.to_original_recruiter_count +
                  cleanupPreview.to_vendor_pm_count +
                  cleanupPreview.to_web_pm_count +
                  cleanupPreview.to_telesale_count +
                  cleanupPreview.archive_no_phone_count ===
                  0
              }
              data-testid="crm-cleanup-confirm-btn"
              onClick={() => void handleConfirmCleanupStandard()}
            >
              Xác nhận chạy 1 lần
            </Button>
          </div>
        </div>
      </FormDialog>

      {/* Manual Audit & Bulk Close Returned-to-Work Leads Dialog */}
      <FormDialog
        open={rtwDialogOpen}
        onOpenChange={(open) => {
          if (!open && !rtwBusy) setRtwDialogOpen(false);
        }}
        title="Rà soát NLĐ đã đi làm lại"
        description="Đối chiếu các Lead CRM đang mở với danh sách NLĐ thực tế đang làm việc (ON, đã xác nhận đầu vào). Luôn giữ nguyên hồ sơ Bước 4 đang chờ đối soát ghi công và không chặn tái chăm sóc nếu sau này NLĐ nghỉ lại."
        closeDisabled={rtwBusy}
      >
        <div
          className="space-y-4"
          data-testid="crm-audit-returned-to-work-dialog"
        >
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <label className="flex min-h-11 items-start justify-between gap-2.5 rounded-xl border border-border bg-surface px-3 py-2 text-sm cursor-pointer">
              <span className="flex items-start gap-2.5">
                <input
                  type="checkbox"
                  disabled={rtwBusy}
                  data-testid="crm-rtw-opt-common-pool"
                  className={`${styles.checkboxTouch} mt-0.5`}
                  checked={rtwIncludeCommonPool}
                  onChange={(e) => {
                    const next = e.target.checked;
                    setRtwIncludeCommonPool(next);
                    void runRtwAuditPreview({
                      includeCommonPool: next,
                      includeVendorPool: rtwIncludeVendorPool,
                      includeAssignedUnworked: rtwIncludeAssignedUnworked,
                      includeAssignedWorked: rtwIncludeAssignedWorked,
                      includePhoneMatch: rtwIncludePhoneMatch,
                    });
                  }}
                />
                <span className="font-medium">Kho Lead chung</span>
              </span>
              <strong className={`text-xs text-[var(--navy)] ${styles.tabNums}`}>
                {rtwPreview ? rtwPreview.common_pool_count : "—"}
              </strong>
            </label>

            <label className="flex min-h-11 items-start justify-between gap-2.5 rounded-xl border border-border bg-surface px-3 py-2 text-sm cursor-pointer">
              <span className="flex items-start gap-2.5">
                <input
                  type="checkbox"
                  disabled={rtwBusy}
                  data-testid="crm-rtw-opt-vendor-pool"
                  className={`${styles.checkboxTouch} mt-0.5`}
                  checked={rtwIncludeVendorPool}
                  onChange={(e) => {
                    const next = e.target.checked;
                    setRtwIncludeVendorPool(next);
                    void runRtwAuditPreview({
                      includeCommonPool: rtwIncludeCommonPool,
                      includeVendorPool: next,
                      includeAssignedUnworked: rtwIncludeAssignedUnworked,
                      includeAssignedWorked: rtwIncludeAssignedWorked,
                      includePhoneMatch: rtwIncludePhoneMatch,
                    });
                  }}
                />
                <span className="font-medium">Kho Vendor</span>
              </span>
              <strong className={`text-xs text-[var(--navy)] ${styles.tabNums}`}>
                {rtwPreview ? rtwPreview.vendor_pool_count : "—"}
              </strong>
            </label>

            <label className="flex min-h-11 items-start justify-between gap-2.5 rounded-xl border border-border bg-surface px-3 py-2 text-sm cursor-pointer">
              <span className="flex items-start gap-2.5">
                <input
                  type="checkbox"
                  disabled={rtwBusy}
                  data-testid="crm-rtw-opt-assigned-unworked"
                  className={`${styles.checkboxTouch} mt-0.5`}
                  checked={rtwIncludeAssignedUnworked}
                  onChange={(e) => {
                    const next = e.target.checked;
                    setRtwIncludeAssignedUnworked(next);
                    void runRtwAuditPreview({
                      includeCommonPool: rtwIncludeCommonPool,
                      includeVendorPool: rtwIncludeVendorPool,
                      includeAssignedUnworked: next,
                      includeAssignedWorked: rtwIncludeAssignedWorked,
                      includePhoneMatch: rtwIncludePhoneMatch,
                    });
                  }}
                />
                <span className="font-medium">
                  Đang giao NVTD — Chưa gọi (Mới)
                </span>
              </span>
              <strong className={`text-xs text-[var(--navy)] ${styles.tabNums}`}>
                {rtwPreview ? rtwPreview.assigned_unworked_count : "—"}
              </strong>
            </label>

            <label className="flex min-h-11 items-start justify-between gap-2.5 rounded-xl border border-border bg-surface px-3 py-2 text-sm cursor-pointer">
              <span className="flex items-start gap-2.5">
                <input
                  type="checkbox"
                  disabled={rtwBusy}
                  data-testid="crm-rtw-opt-assigned-worked"
                  className={`${styles.checkboxTouch} mt-0.5`}
                  checked={rtwIncludeAssignedWorked}
                  onChange={(e) => {
                    const next = e.target.checked;
                    setRtwIncludeAssignedWorked(next);
                    void runRtwAuditPreview({
                      includeCommonPool: rtwIncludeCommonPool,
                      includeVendorPool: rtwIncludeVendorPool,
                      includeAssignedUnworked: rtwIncludeAssignedUnworked,
                      includeAssignedWorked: next,
                      includePhoneMatch: rtwIncludePhoneMatch,
                    });
                  }}
                />
                <span>
                  <span className="block font-medium">
                    Đang giao NVTD — Đang CS / Hẹn PV
                  </span>
                  <span className="block text-[11px] text-muted">
                    Chỉ tích nếu xác nhận không cần giữ để chốt ghi công
                  </span>
                </span>
              </span>
              <strong className={`text-xs text-[var(--navy)] ${styles.tabNums}`}>
                {rtwPreview ? rtwPreview.assigned_worked_count : "—"}
              </strong>
            </label>
          </div>

          <label className="flex min-h-10 items-start gap-2.5 rounded-xl border border-dashed border-border bg-surface-muted/40 px-3 py-2 text-xs cursor-pointer">
            <input
              type="checkbox"
              disabled={rtwBusy}
              data-testid="crm-rtw-opt-phone-match"
              className={`${styles.checkboxTouch} mt-0.5`}
              checked={rtwIncludePhoneMatch}
              onChange={(e) => {
                const next = e.target.checked;
                setRtwIncludePhoneMatch(next);
                void runRtwAuditPreview({
                  includeCommonPool: rtwIncludeCommonPool,
                  includeVendorPool: rtwIncludeVendorPool,
                  includeAssignedUnworked: rtwIncludeAssignedUnworked,
                  includeAssignedWorked: rtwIncludeAssignedWorked,
                  includePhoneMatch: next,
                });
              }}
            />
            <span>
              <strong className="text-foreground">
                Quét mở rộng theo SĐT
              </strong>{" "}
              <span className="text-muted">
                (đối chiếu thêm các Lead chưa gắn mã NLĐ nhưng trùng SĐT duy nhất với NLĐ đang ON)
              </span>
            </span>
          </label>

          {rtwPreviewError ? <ErrorState detail={rtwPreviewError} /> : null}

          {rtwPreviewLoading && !rtwPreview ? (
            <div className="h-32 animate-pulse rounded-xl bg-surface-muted" />
          ) : rtwPreview ? (
            <div
              className="space-y-3"
              data-testid="crm-rtw-preview-summary"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/80 bg-surface-muted/40 px-3 py-2.5 text-sm">
                <span className="text-muted">
                  Tổng phát hiện:{" "}
                  <strong className={`text-[var(--navy)] ${styles.tabNums}`}>
                    {rtwPreview.total_detected_count}
                  </strong>
                  {rtwIncludePhoneMatch ? (
                    <span className="ml-2 text-xs">
                      (Mã NLĐ: {rtwPreview.worker_id_match_count} · SĐT:{" "}
                      {rtwPreview.phone_match_count})
                    </span>
                  ) : null}
                </span>
                <span className="font-semibold text-primary">
                  Sẽ đóng:{" "}
                  <strong className={`text-base ${styles.tabNums}`}>
                    {rtwPreview.total_selected_count}
                  </strong>{" "}
                  hồ sơ
                </span>
              </div>

              {rtwPreview.preview_items.length > 0 ? (
                <div className="max-h-60 overflow-y-auto rounded-xl border border-border/80 bg-surface">
                  <table className="w-full text-left text-xs">
                    <thead className="sticky top-0 bg-surface-muted/95 text-[11px] uppercase text-muted border-b border-border/70">
                      <tr>
                        <th className="px-3 py-2 font-semibold">NLĐ</th>
                        <th className="px-3 py-2 font-semibold">Vị trí CRM</th>
                        <th className="px-3 py-2 font-semibold">Dự án đang ON</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border/50">
                      {rtwPreview.preview_items.map((item) => {
                        const bucketLabel =
                          item.bucket === "COMMON_POOL"
                            ? "Kho chung"
                            : item.bucket === "VENDOR_POOL"
                              ? "Kho Vendor"
                              : item.assigned_display_name ?? "Đang giao NVTD";
                        return (
                          <tr key={item.care_cycle_id} className="align-top">
                            <td className="px-3 py-2">
                              <div className="font-medium text-foreground">
                                {item.full_name}
                              </div>
                              <div className="text-[11px] text-muted">
                                {item.worker_code ?? "Chưa gắn mã"}
                                {item.match_kind === "PHONE" ? " · Khớp SĐT" : ""}
                              </div>
                            </td>
                            <td className="px-3 py-2">
                              <div className="font-medium text-foreground">
                                {bucketLabel}
                              </div>
                              <div className="text-[11px] text-muted">
                                {STAGE_LABELS[item.stage] ?? item.stage}
                              </div>
                            </td>
                            <td className="px-3 py-2">
                              <div className="font-medium text-foreground">
                                {item.on_project_name}
                              </div>
                              <div className="text-[11px] text-muted">
                                {item.on_employee_code}
                                {item.on_first_work_date
                                  ? ` · Vào làm ${formatHcmDateOnly(item.on_first_work_date)}`
                                  : ""}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="rounded-xl border border-border/70 bg-surface-muted/30 px-4 py-5 text-center text-xs text-muted">
                  Không có hồ sơ nào trong phạm vi đang chọn khớp với NLĐ đang làm việc (ON).
                </div>
              )}

              {rtwPreview.total_selected_count > rtwPreview.preview_items.length ? (
                <p className="text-[11px] text-muted">
                  Đang hiển thị {rtwPreview.preview_items.length} /{" "}
                  {rtwPreview.total_selected_count} hồ sơ mới nhất. Khi xác nhận, hệ thống sẽ đóng toàn bộ{" "}
                  {rtwPreview.total_selected_count} hồ sơ đã chọn.
                </p>
              ) : null}
            </div>
          ) : null}

          <div className="flex justify-end gap-2 pt-1">
            <Button
              type="button"
              variant="ghost"
              disabled={rtwBusy}
              onClick={() => setRtwDialogOpen(false)}
            >
              Đóng
            </Button>
            <Button
              type="button"
              variant="primary"
              loading={rtwBusy}
              disabled={
                rtwBusy ||
                rtwPreviewLoading ||
                !rtwPreview ||
                rtwPreview.total_selected_count === 0
              }
              data-testid="crm-rtw-confirm-btn"
              onClick={() => void handleConfirmRtwAudit()}
            >
              Xác nhận đóng{" "}
              {rtwPreview && rtwPreview.total_selected_count > 0
                ? `${rtwPreview.total_selected_count} hồ sơ`
                : ""}
            </Button>
          </div>
        </div>
      </FormDialog>

      {/* Reconcile Resolve Modal */}
      <FormDialog
        open={Boolean(resolveDialog)}
        onOpenChange={(open) => {
          if (!open && !resolveBusy) setResolveDialog(null);
        }}
        title={
          resolveDialog?.decision === "APPROVE"
            ? "Duyệt ghi công"
            : "Từ chối ghi công"
        }
        description={
          resolveDialog
            ? `Ứng viên: ${resolveDialog.item.contact_full_name} · Nhân viên phụ trách: ${resolveDialog.item.marketing_owner_display_name}`
            : undefined
        }
        closeDisabled={resolveBusy}
      >
        <form onSubmit={(e) => void handleSubmitResolve(e)} className="space-y-4">
          {resolveDialog?.decision === "APPROVE" ? (
            <StatusBanner tone="success">
              Xác nhận ghi công cho Nhân viên phụ trách{" "}
              <strong>{resolveDialog.item.marketing_owner_display_name}</strong> đối chiếu với đợt làm việc{" "}
              <strong>
                {[
                  resolveDialog.item.worker_code ??
                    resolveDialog.item.candidate_worker_code,
                  resolveDialog.item.candidate_employee_code,
                ]
                  .filter(Boolean)
                  .join(" · ") || "đã chọn"}
              </strong>
              . Hệ thống sẽ đồng thời cập nhật Người tuyển trên đợt làm việc này sang nhân sự phụ trách (nếu thuộc nhân sự tuyển dụng {shortName}).
            </StatusBanner>
          ) : (
            <StatusBanner tone="warning">
              <span className="inline-flex items-center gap-1.5">
                <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
                Yêu cầu đối soát ghi công này sẽ bị đánh dấu Từ chối và không tính kết quả chốt việc cho hồ sơ này.
              </span>
            </StatusBanner>
          )}

          <div className={styles.fieldGroup}>
            <label htmlFor="resolve-reason-input" className={styles.fieldLabel}>
              Lý do đối soát (bắt buộc tối thiểu 3 ký tự) *
            </label>
            <textarea
              id="resolve-reason-input"
              rows={3}
              required
              minLength={3}
              maxLength={1000}
              className={styles.inputControl}
              placeholder="Nhập căn cứ xác nhận hoặc lý do từ chối..."
              value={resolveReason}
              onChange={(e) => setResolveReason(e.target.value)}
            />
          </div>

          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              disabled={resolveBusy}
              onClick={() => setResolveDialog(null)}
            >
              Hủy
            </Button>
            <Button
              type="submit"
              variant={resolveDialog?.decision === "REJECT" ? "danger" : "primary"}
              loading={resolveBusy}
            >
              {resolveDialog?.decision === "APPROVE"
                ? "Xác nhận Duyệt"
                : "Xác nhận Từ chối"}
            </Button>
          </div>
        </form>
      </FormDialog>

      {/* Channel Account Upsert Modal (Admin only) */}
      <FormDialog
        open={channelDialogOpen}
        onOpenChange={(open) => {
          if (!open && !chBusy) setChannelDialogOpen(false);
        }}
        title={
          editingChannel
            ? `Cập nhật Kênh: ${editingChannel.display_name}`
            : "Thêm Kênh Zalo OA / Fanpage"
        }
        description="Access Token và Refresh Token được mã hóa AES-256-GCM trên máy chủ và không bao giờ hiển thị lại."
        closeDisabled={chBusy}
      >
        <form onSubmit={(e) => void handleSaveChannel(e)} className="space-y-3.5">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className={styles.fieldGroup}>
              <label htmlFor="ch-kind" className={styles.fieldLabel}>
                Loại kênh *
              </label>
              <select
                id="ch-kind"
                className={styles.inputControl}
                value={chKind}
                onChange={(e) => setChKind(e.target.value as CrmChannelKind)}
              >
                <option value="ZALO_OA">Zalo OA</option>
                <option value="FACEBOOK_PAGE">Facebook Fanpage</option>
              </select>
            </div>
            <div className={styles.fieldGroup}>
              <label htmlFor="ch-name" className={styles.fieldLabel}>
                Tên hiển thị *
              </label>
              <input
                id="ch-name"
                type="text"
                required
                maxLength={160}
                className={styles.inputControl}
                placeholder={`VD: ${brandName} Tuyển dụng Miền Bắc`}
                value={chDisplayName}
                onChange={(e) => setChDisplayName(e.target.value)}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className={styles.fieldGroup}>
              <label htmlFor="ch-ext-id" className={styles.fieldLabel}>
                {chKind === "ZALO_OA" ? "Zalo OA ID *" : "Facebook Page ID *"}
              </label>
              <input
                id="ch-ext-id"
                type="text"
                required
                maxLength={128}
                className={`${styles.inputControl} font-mono`}
                placeholder={chKind === "ZALO_OA" ? "VD: 312456789012345" : "VD: 109876543210987"}
                value={chExternalId}
                onChange={(e) => setChExternalId(e.target.value)}
              />
            </div>
            <div className={styles.fieldGroup}>
              <label htmlFor="ch-app-id" className={styles.fieldLabel}>
                {chKind === "ZALO_OA" ? "App ID (Zalo) *" : "Meta App ID (tùy chọn)"}
              </label>
              <input
                id="ch-app-id"
                type="text"
                required={chKind === "ZALO_OA"}
                maxLength={128}
                className={`${styles.inputControl} font-mono`}
                placeholder={
                  chKind === "ZALO_OA"
                    ? "App ID dùng để gọi API gửi tin"
                    : "Để trống mặc định dùng App n8n (1306132111728002)"
                }
                value={chAppId}
                onChange={(e) => setChAppId(e.target.value)}
              />
            </div>
          </div>

          {/* Phân nhánh & Định tuyến Lead cho Fanpage / Kênh */}
          <div className="space-y-3 rounded-xl border border-border bg-surface-muted p-3">
            <p className="text-xs font-semibold text-[var(--navy)]">
              Phân biệt Chi nhánh &amp; Phân phát Lead tự động
            </p>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className={styles.fieldGroup}>
                <label htmlFor="ch-branch-id" className={styles.fieldLabel}>
                  Chi nhánh / HO sở hữu kênh
                </label>
                <select
                  id="ch-branch-id"
                  data-testid="crm-channel-branch-select"
                  className={styles.inputControl}
                  value={chBranchId}
                  onChange={(e) => setChBranchId(e.target.value)}
                >
                  <option value="">— Không gắn chi nhánh (chia chung toàn công ty) —</option>
                  {(catalogs?.branches ?? []).map((br) => (
                    <option key={br.branch_id} value={br.branch_id}>
                      {br.display_name} ({br.branch_code})
                    </option>
                  ))}
                </select>
              </div>
              <div className={styles.fieldGroup}>
                <label htmlFor="ch-routing-mode" className={styles.fieldLabel}>
                  Chế độ chia Lead từ kênh này
                </label>
                <select
                  id="ch-routing-mode"
                  data-testid="crm-channel-routing-mode-select"
                  className={styles.inputControl}
                  value={chRoutingMode}
                  onChange={(e) =>
                    setChRoutingMode(e.target.value as CrmChannelRoutingMode)
                  }
                >
                  <option value="BRANCH_WEIGHTED_POOL">
                    Tự chia theo trọng số nhân sự Chi nhánh
                  </option>
                  <option value="CUSTOM_AGENT_POOL">
                    Chia cho nhóm nhân sự chỉ định riêng
                  </option>
                  <option value="BRANCH_QUEUE_ONLY">
                    Chỉ lưu vào Kho Lead chi nhánh (không tự chia)
                  </option>
                </select>
              </div>
            </div>

            {chRoutingMode === "CUSTOM_AGENT_POOL" ? (
              <div className={styles.fieldGroup}>
                <span className={styles.fieldLabel}>
                  Chọn nhóm nhân sự CRM nhận Lead ({chCustomPoolUserIds.length} người đã chọn)
                </span>
                <div className="max-h-36 space-y-1 overflow-y-auto rounded-lg border border-border bg-surface p-2">
                  {sortedAssignees.map((staff) => {
                    const checked = chCustomPoolUserIds.includes(staff.app_user_id);
                    return (
                      <label
                        key={staff.app_user_id}
                        className="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-xs hover:bg-surface-muted"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            setChCustomPoolUserIds((prev) =>
                              checked
                                ? prev.filter((id) => id !== staff.app_user_id)
                                : [...prev, staff.app_user_id],
                            )
                          }
                        />
                        <span>{staff.display_name}</span>
                      </label>
                    );
                  })}
                </div>
              </div>
            ) : null}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className={styles.fieldGroup}>
                <label htmlFor="ch-default-project" className={styles.fieldLabel}>
                  Dự án mặc định (nếu Fanpage chạy riêng 1 dự án)
                </label>
                <CrmProjectFilterCombobox
                  id="ch-default-project"
                  dataTestId="crm-channel-default-project-filter"
                  ariaLabel="Dự án mặc định"
                  allLabel="— Không gắn dự án mặc định —"
                  projects={catalogs?.projects ?? []}
                  value={chDefaultProjectId}
                  onChange={(next) => setChDefaultProjectId(next)}
                />
              </div>
              <label className="inline-flex min-h-11 items-center gap-2 self-end text-xs font-medium cursor-pointer">
                <input
                  type="checkbox"
                  className={styles.checkboxTouch}
                  checked={chRouteByProjectBranch}
                  onChange={(e) => setChRouteByProjectBranch(e.target.checked)}
                />
                Ưu tiên chia về Chi nhánh của Dự án nếu khách chọn rõ Dự án
              </label>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className={styles.fieldGroup}>
              <label htmlFor="ch-bot-app-id" className={styles.fieldLabel}>
                Bot App ID (n8n · tùy chọn)
              </label>
              <input
                id="ch-bot-app-id"
                type="text"
                maxLength={128}
                className={`${styles.inputControl} font-mono`}
                placeholder="Phân biệt tin Bot trả lời"
                value={chBotAppId}
                onChange={(e) => setChBotAppId(e.target.value)}
              />
            </div>
            <div className={styles.fieldGroup}>
              <label htmlFor="ch-expires" className={styles.fieldLabel}>
                Thời điểm hết hạn Access Token
              </label>
              <input
                id="ch-expires"
                type="datetime-local"
                className={styles.inputControl}
                value={chTokenExpiresInput}
                onChange={(e) => setChTokenExpiresInput(e.target.value)}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className={styles.fieldGroup}>
              <label htmlFor="ch-access-token" className={styles.fieldLabel}>
                Access Token {editingChannel ? "(để trống để giữ nguyên)" : ""}
              </label>
              <input
                id="ch-access-token"
                type="password"
                autoComplete="new-password"
                className={`${styles.inputControl} font-mono`}
                placeholder={
                  editingChannel?.has_access_token
                    ? "•••••••• (đã lưu mã hóa)"
                    : "Nhập Access Token..."
                }
                value={chAccessToken}
                onChange={(e) => setChAccessToken(e.target.value)}
              />
            </div>
            <div className={styles.fieldGroup}>
              <label htmlFor="ch-refresh-token" className={styles.fieldLabel}>
                Refresh Token (Zalo 25h · tùy chọn)
              </label>
              <input
                id="ch-refresh-token"
                type="password"
                autoComplete="new-password"
                className={`${styles.inputControl} font-mono`}
                placeholder={
                  editingChannel?.has_refresh_token
                    ? "•••••••• (đã lưu mã hóa)"
                    : "Nhập Refresh Token Zalo..."
                }
                value={chRefreshToken}
                onChange={(e) => setChRefreshToken(e.target.value)}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className={styles.fieldGroup}>
              <label htmlFor="ch-zns-tpl" className={styles.fieldLabel}>
                Mã mẫu ZNS mời tư vấn (tùy chọn)
              </label>
              <input
                id="ch-zns-tpl"
                type="text"
                maxLength={128}
                className={`${styles.inputControl} font-mono`}
                placeholder="VD: 345678"
                value={chZnsTemplateId}
                onChange={(e) => setChZnsTemplateId(e.target.value)}
              />
            </div>
            <div className={styles.fieldGroup}>
              <label htmlFor="ch-oa-url" className={styles.fieldLabel}>
                Link OA công khai (https://)
              </label>
              <input
                id="ch-oa-url"
                type="url"
                maxLength={500}
                className={styles.inputControl}
                placeholder="https://zalo.me/..."
                value={chOaPublicUrl}
                onChange={(e) => setChOaPublicUrl(e.target.value)}
              />
            </div>
          </div>

          <label className="inline-flex min-h-11 items-center gap-2 text-sm font-medium cursor-pointer">
            <input
              type="checkbox"
              className={styles.checkboxTouch}
              checked={chActive}
              onChange={(e) => setChActive(e.target.checked)}
            />
            Kênh đang hoạt động
          </label>

          <div className="flex justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="ghost"
              disabled={chBusy}
              onClick={() => setChannelDialogOpen(false)}
            >
              Hủy
            </Button>
            <Button type="submit" variant="primary" loading={chBusy}>
              <Plug className="h-4 w-4" aria-hidden="true" />
              {editingChannel ? "Lưu cập nhật kênh" : "Kết nối kênh"}
            </Button>
          </div>
        </form>
      </FormDialog>
    </PageShell>
  );
}
