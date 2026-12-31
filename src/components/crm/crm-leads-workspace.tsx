"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  AlertTriangle,
  Bookmark,
  Check,
  Clock,
  Copy,
  ExternalLink,
  Filter,
  Headset,
  LayoutGrid,
  Phone,
  RefreshCw,
  Search,
  ShieldAlert,
  Table2,
  Tag,
  Trash2,
  UserCheck,
  UserPlus,
  Users,
  X,
} from "lucide-react";

import {
  canActorMutateCycleTags,
  canActorQuickMoveCycleStage,
  CRM_MUTABLE_STAGES,
  CRM_SOURCE_CHANNELS,
  CRM_STAGES,
  formatCrmAssignmentOriginLabel,
  formatCrmAttemptOutcomeLabel,
  type AcknowledgeIntakeMismatchResult,
  type CrmAccess,
  type CrmCareCycleItem,
  type CrmCatalogs,
  type CrmCycleIntakeStatus,
  type CrmFilterPreset,
  type CrmMutableStage,
  type CrmPagination,
  type CrmPolicyAndPresets,
  type CrmPoolBucket,
  type CrmPoolCounts,
  type CrmQueueState,
  type CrmRecheckCycleDisputeResult,
  type CrmScheduleFilter,
  type CrmSourceChannel,
  type CrmStage,
  type CrmTodayWorkspace,
} from "@/lib/crm/crm-contract";
import { EmptyState } from "@/components/reporting/empty-state";
import { ErrorState } from "@/components/reporting/error-state";
import { StatusBadge } from "@/components/ui/badge";
import { Button, buttonClasses } from "@/components/ui/button";
import { OffsetPager } from "@/components/ui/offset-pager";
import { useNotify } from "@/components/ui/notify-provider";
import { PageHeader, PageShell } from "@/components/ui/page-shell";
import { cn } from "@/lib/utils";
import {
  crmApiFetch,
  crmJsonRequest,
  formatCrmAdsSummary,
  formatCrmMatchNoteVi,
  formatHcmDateOnly,
  formatHcmDateTime,
  formatHcmDateTimeFull,
  formatHcmRelativeAge,
  formatLatestAppointmentBadge,
  getOffboardingOriginBadge,
  newIdempotencyKey,
} from "./crm-client-helpers";
import { CrmDisputeDialog } from "./crm-dispute-dialog";
import { formatReclaimReasonLabel } from "./crm-inbox-workspace";
import { CrmLeadDrawer } from "./crm-lead-drawer";
import { CrmNewLeadDrawer } from "./crm-new-lead-drawer";
import { CrmProjectFilterCombobox } from "./crm-project-filter-combobox";
import {
  CRM_KANBAN_STAGES,
  CRM_SOURCE_LABELS,
  CRM_STAGE_LABELS,
  CrmQuickLogPopover,
  type CrmServerAccess,
  isOverdueIso,
  toTelHref,
  toZaloHref,
} from "./crm-quick-log-popover";
import {
  CrmStaffFilterCombobox,
  sortCrmAssigneesVi,
} from "./crm-staff-filter-combobox";
import { CrmTagBadge, CrmTagPickerPopover } from "./crm-tag-badge";
import styles from "./crm-shared.module.css";

type ViewMode = "table" | "kanban";

export const CRM_LEADS_VIEW_STORAGE_KEY = "bi.crm.leads.view_mode";

export function readInitialLeadsViewMode(
  params: Pick<URLSearchParams, "get">,
): ViewMode {
  const raw = params.get("view")?.trim().toLowerCase();
  return raw === "table" ? "table" : "kanban";
}

type LeadsFilterState = {
  queue_state: CrmQueueState | "";
  pool_bucket: CrmPoolBucket;
  stage: CrmStage | "";
  source_channel: CrmSourceChannel | "";
  source_branch_id: string;
  source_channel_account_id: string;
  assigned_app_user_id: string;
  target_project_id: string;
  search: string;
  only_overdue: boolean;
  only_new_inbound: boolean;
  only_reapplied_dnc: boolean;
  schedule_filter: CrmScheduleFilter | "";
  tag_ids: string[];
};

const EMPTY_FILTER: LeadsFilterState = {
  queue_state: "",
  pool_bucket: "ALL",
  stage: "",
  source_channel: "",
  source_branch_id: "",
  source_channel_account_id: "",
  assigned_app_user_id: "",
  target_project_id: "",
  search: "",
  only_overdue: false,
  only_new_inbound: false,
  only_reapplied_dnc: false,
  schedule_filter: "",
  tag_ids: [],
};

export function parseLeadsPoolBucketParam(
  raw: string | null | undefined,
  canManageCrm: boolean,
): CrmPoolBucket {
  const upper = raw?.toUpperCase();
  if (!canManageCrm) return "ALL";
  if (upper === "GENERAL" || upper === "VENDOR_OFFBOARDING") return upper;
  return "ALL";
}

export function readInitialLeadsFilters(
  params: URLSearchParams,
  canManageCrm: boolean,
): LeadsFilterState {
  const qs = params.get("queue_state")?.toUpperCase();
  const st = params.get("stage")?.toUpperCase();
  const sc = params.get("source_channel")?.toUpperCase();
  const sf = params.get("schedule_filter")?.toUpperCase();
  return {
    queue_state:
      canManageCrm && (qs === "QUEUED" || qs === "ASSIGNED" || qs === "CLOSED")
        ? qs
        : "",
    pool_bucket: parseLeadsPoolBucketParam(params.get("pool_bucket"), canManageCrm),
    stage: (CRM_STAGES as readonly string[]).includes(st ?? "") ? (st as CrmStage) : "",
    source_channel: (CRM_SOURCE_CHANNELS as readonly string[]).includes(sc ?? "")
      ? (sc as CrmSourceChannel)
      : "",
    source_branch_id: params.get("source_branch_id") ?? "",
    source_channel_account_id: params.get("source_channel_account_id") ?? "",
    assigned_app_user_id: canManageCrm ? (params.get("assigned_app_user_id") ?? "") : "",
    target_project_id: params.get("target_project_id") ?? "",
    search: params.get("search") ?? "",
    only_overdue: params.get("only_overdue") === "true",
    only_new_inbound: params.get("only_new_inbound") === "true",
    only_reapplied_dnc: params.get("only_reapplied_dnc") === "true",
    schedule_filter:
      sf === "OVERDUE" ||
      sf === "TODAY" ||
      sf === "TOMORROW" ||
      sf === "NEXT_7_DAYS" ||
      sf === "SCHEDULED" ||
      sf === "UNSCHEDULED" ||
      sf === "UNWORKED"
        ? (sf as CrmScheduleFilter)
        : "",
    tag_ids: params
      .getAll("tag_ids")
      .flatMap((v) => v.split(","))
      .map((s) => s.trim())
      .filter(Boolean),
  };
}

export function buildLeadsListQueryString(
  filters: LeadsFilterState,
  options: { canManageCrm: boolean; page: number; viewMode: ViewMode },
): string {
  const params = new URLSearchParams();
  const isClosedStageFilter =
    filters.stage === "CONVERTED" || filters.stage === "CLOSED_NO_CONVERT";
  if (!options.canManageCrm) {
    params.set("pool_view", "MINE");
    if (!isClosedStageFilter) {
      params.set("queue_state", "OPEN");
    }
  } else if (filters.queue_state === "QUEUED") {
    params.set("pool_view", "COMMON_POOL");
    params.set("queue_state", "QUEUED");
    params.set(
      "pool_bucket",
      filters.pool_bucket === "VENDOR_OFFBOARDING"
        ? "VENDOR_OFFBOARDING"
        : filters.pool_bucket === "GENERAL"
          ? "GENERAL"
          : "ALL",
    );
  } else {
    if (filters.queue_state) {
      params.set("queue_state", filters.queue_state);
    } else if (!isClosedStageFilter) {
      params.set("queue_state", "OPEN");
    }
    params.set("pool_bucket", "ALL");
  }
  if (filters.stage) params.set("stage", filters.stage);
  if (filters.source_channel) params.set("source_channel", filters.source_channel);
  if (filters.source_branch_id) params.set("source_branch_id", filters.source_branch_id);
  if (filters.source_channel_account_id) {
    params.set("source_channel_account_id", filters.source_channel_account_id);
  }
  if (options.canManageCrm && filters.assigned_app_user_id) {
    params.set("assigned_app_user_id", filters.assigned_app_user_id);
  }
  if (filters.target_project_id) {
    params.set("target_project_id", filters.target_project_id);
  }
  if (filters.search.trim()) params.set("search", filters.search.trim());
  if (filters.only_overdue) params.set("only_overdue", "true");
  if (filters.only_new_inbound) params.set("only_new_inbound", "true");
  if (filters.only_reapplied_dnc) params.set("only_reapplied_dnc", "true");
  if (filters.schedule_filter) params.set("schedule_filter", filters.schedule_filter);
  if (filters.tag_ids.length > 0) params.set("tag_ids", filters.tag_ids.join(","));

  const pageSize = options.viewMode === "kanban" ? 100 : 20;
  params.set("page", String(options.viewMode === "kanban" ? 1 : options.page));
  params.set("page_size", String(pageSize));
  return params.toString();
}

function CrmCycleIntakeStatusBlock({
  intakeStatus,
  canRespond,
  acknowledging,
  rechecking = false,
  compact = false,
  onAcknowledge,
  onDispute,
  onRecheck,
}: {
  intakeStatus: CrmCycleIntakeStatus | null | undefined;
  canRespond: boolean;
  acknowledging: boolean;
  rechecking?: boolean;
  compact?: boolean;
  onAcknowledge: () => void;
  onDispute: () => void;
  onRecheck?: () => void;
}) {
  if (!intakeStatus) return null;

  if (intakeStatus.conversion_status === "WAITING_ENTRY") {
    const waitingProject =
      intakeStatus.actual_project_name ??
      intakeStatus.target_project_name ??
      "dự án bàn giao";
    return (
      <div
        data-testid="crm-intake-waiting-banner"
        className="flex flex-col gap-1 rounded-xl border border-sky-500/30 bg-sky-500/10 px-2.5 py-2 text-[11px] text-sky-900 dark:text-sky-100"
      >
        <div className="flex items-center gap-1.5 font-semibold">
          <Clock className="h-3.5 w-3.5 shrink-0 text-sky-600 dark:text-sky-300" aria-hidden="true" />
          <span>
            {intakeStatus.candidate_entry_id
              ? "QLDA đã tạo đợt · Chờ xác nhận đầu vào"
              : "Đang chờ QLDA tiếp nhận"}
          </span>
        </div>
        <p className="text-[11px] opacity-90">
          Dự án chỉ định: <strong>{waitingProject}</strong>
        </p>
      </div>
    );
  }

  if (intakeStatus.conversion_status !== "PENDING_RECONCILE") {
    return null;
  }

  return (
    <div
      role="status"
      data-testid="crm-intake-mismatch-alert"
      className={cn(
        "flex flex-col gap-1.5 rounded-xl border border-amber-500/45 bg-amber-500/12 text-amber-950 dark:text-amber-100",
        compact ? "p-2.5 text-[11px]" : "p-3 text-xs",
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-start gap-1.5 font-semibold text-rose-800 dark:text-amber-200">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>
            {intakeStatus.has_mismatch
              ? "Lệch thông tin tiếp nhận tại dự án"
              : "Chờ đối soát kết quả tiếp nhận"}
          </span>
        </div>
        {canRespond && onRecheck ? (
          <button
            type="button"
            data-testid="crm-recheck-dispute-btn"
            disabled={rechecking || acknowledging}
            aria-label="Kiểm tra lại thông tin khiếu nại và tiếp nhận"
            title="Kiểm tra xem QLDA đã sửa đúng thông tin tiếp nhận chưa"
            onClick={(event) => {
              event.stopPropagation();
              onRecheck();
            }}
            className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-amber-500/45 bg-surface/85 text-amber-900 transition-colors hover:border-primary hover:text-primary disabled:opacity-50 dark:text-amber-100"
          >
            <RefreshCw
              className={cn("h-3 w-3", rechecking && "animate-spin")}
              aria-hidden="true"
            />
          </button>
        ) : null}
      </div>

      <div className="space-y-0.5 text-[11px] leading-snug">
        {intakeStatus.project_mismatch ? (
          <p>
            Dự án tiếp nhận:{" "}
            <strong className="text-foreground">
              {intakeStatus.actual_project_name ?? "—"}
            </strong>{" "}
            <span className="opacity-85">
              (chỉ định: {intakeStatus.target_project_name ?? "—"})
            </span>
          </p>
        ) : intakeStatus.actual_project_name ? (
          <p>
            Dự án tiếp nhận:{" "}
            <strong className="text-foreground">
              {intakeStatus.actual_project_name}
            </strong>
          </p>
        ) : null}

        {intakeStatus.source_mismatch ? (
          <p>
            Nguồn tuyển ghi nhận:{" "}
            <strong className="text-foreground">
              {intakeStatus.actual_recruiter_name ?? "—"}
            </strong>{" "}
            <span className="opacity-85">
              (chuyên viên CRM: {intakeStatus.advisor_display_name ?? "—"})
            </span>
          </p>
        ) : null}

        {!intakeStatus.project_mismatch &&
        !intakeStatus.source_mismatch &&
        intakeStatus.match_confidence_note ? (
          <p className="opacity-90">
            {formatCrmMatchNoteVi(intakeStatus.match_confidence_note)}
          </p>
        ) : null}
      </div>

      {intakeStatus.open_dispute_id ? (
        <div className="space-y-1 pt-0.5">
          {intakeStatus.open_dispute_qlda_status === "DECLINED" ? (
            <StatusBadge
              tone="danger"
              dot
              dataTestId="crm-intake-dispute-qlda-declined-badge"
            >
              QLDA từ chối xử lý · Chờ xét duyệt
            </StatusBadge>
          ) : (
            <StatusBadge
              tone="warning"
              dot
              dataTestId="crm-intake-dispute-open-badge"
            >
              Đang chờ giải quyết khiếu nại
            </StatusBadge>
          )}
          {intakeStatus.open_dispute_qlda_note ? (
            <p className="rounded-lg border border-amber-500/30 bg-surface/80 px-2 py-1 text-[11px] text-foreground">
              <strong>Phản hồi QLDA:</strong> {intakeStatus.open_dispute_qlda_note}
            </p>
          ) : null}
        </div>
      ) : intakeStatus.can_acknowledge_or_dispute && canRespond ? (
        <div className="flex flex-wrap items-center gap-1.5 pt-1">
          <Button
            type="button"
            variant="primary"
            size="sm"
            loading={acknowledging}
            disabled={acknowledging}
            data-testid="crm-acknowledge-mismatch-btn"
            onClick={onAcknowledge}
          >
            <Check className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Đồng ý kết quả</span>
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={acknowledging}
            data-testid="crm-mismatch-dispute-btn"
            onClick={onDispute}
          >
            <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Khiếu nại ghi công</span>
          </Button>
        </div>
      ) : null}
    </div>
  );
}

export function CrmLeadsWorkspace({
  access,
  initialItems,
  initialPoolCounts,
}: {
  access: CrmServerAccess;
  initialItems?: CrmCareCycleItem[];
  initialPoolCounts?: Partial<CrmPoolCounts> | null;
}) {
  const searchParams = useSearchParams();
  const notify = useNotify();

  const [viewMode, setViewMode] = useState<ViewMode>(() =>
    readInitialLeadsViewMode(new URLSearchParams(searchParams.toString())),
  );
  const [filters, setFilters] = useState<LeadsFilterState>(() =>
    readInitialLeadsFilters(
      new URLSearchParams(searchParams.toString()),
      access.canManageCrm,
    ),
  );
  const [searchInput, setSearchInput] = useState(filters.search);
  const [page, setPage] = useState(1);
  const [showAdvancedFilters, setShowAdvancedFilters] = useState(false);

  const selectViewMode = useCallback((nextMode: ViewMode) => {
    setViewMode(nextMode);
    setPage(1);
    if (typeof window !== "undefined") {
      try {
        window.localStorage.setItem(CRM_LEADS_VIEW_STORAGE_KEY, nextMode);
      } catch {
        // Ignore storage quota / private browsing errors
      }
    }
  }, []);

  // Restore user's saved viewMode (table vs kanban) on client mount when URL has no ?view= override
  useEffect(() => {
    if (typeof window === "undefined") return;
    const urlView = new URLSearchParams(window.location.search)
      .get("view")
      ?.trim()
      .toLowerCase();
    if (urlView === "kanban" || urlView === "table") {
      try {
        window.localStorage.setItem(CRM_LEADS_VIEW_STORAGE_KEY, urlView);
      } catch {
        // Ignore
      }
      return;
    }
    let saved: string | null = null;
    try {
      saved = window.localStorage.getItem(CRM_LEADS_VIEW_STORAGE_KEY);
    } catch {
      // Ignore
    }
    if (saved !== "table") return;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) {
        setViewMode("table");
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const [items, setItems] = useState<CrmCareCycleItem[]>(initialItems ?? []);
  const [pagination, setPagination] = useState<CrmPagination>(() => ({
    page: 1,
    page_size: viewMode === "kanban" ? 100 : 20,
    total_count: initialItems?.length ?? 0,
    total_pages: 1,
  }));
  const [loading, setLoading] = useState(initialItems === undefined);
  const [error, setError] = useState<string | null>(null);

  const [crmAccess, setCrmAccess] = useState<CrmAccess | null>(null);
  const [catalogs, setCatalogs] = useState<CrmCatalogs | null>(null);
  const sortedAssignees = useMemo(
    () => sortCrmAssigneesVi(catalogs?.crm_assignees ?? []),
    [catalogs?.crm_assignees],
  );
  const telesaleUserIds = useMemo(() => {
    const ids = new Set<string>();
    for (const a of catalogs?.crm_assignees ?? []) {
      if (a.is_telesale) ids.add(a.app_user_id);
    }
    return ids;
  }, [catalogs?.crm_assignees]);
  const [presets, setPresets] = useState<CrmFilterPreset[]>([]);
  const [queuedCount, setQueuedCount] = useState<number | null>(null);
  const [poolCounts, setPoolCounts] = useState<Partial<CrmPoolCounts> | null>(
    initialPoolCounts ?? null,
  );

  // Selection & bulk actions (UX-2 / UX-8)
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [bulkTagIds, setBulkTagIds] = useState<string[]>([]);
  const [bulkAssigneeId, setBulkAssigneeId] = useState<string>("");
  const [bulkBusy, setBulkBusy] = useState(false);

  // Drawers & Notification Deep-Link Context
  const [drawerCycleId, setDrawerCycleId] = useState<string | null>(() =>
    searchParams.get("open_cycle_id"),
  );
  const [drawerFocusConvert, setDrawerFocusConvert] = useState<"convert" | null>(null);
  const [newLeadOpen, setNewLeadOpen] = useState(false);
  const [disputeOpen, setDisputeOpen] = useState<boolean>(
    () =>
      searchParams.get("open_dispute") === "1" ||
      Boolean(searchParams.get("dispute_id")),
  );
  const [highlightedDisputeId, setHighlightedDisputeId] = useState<string | null>(
    () => searchParams.get("dispute_id"),
  );
  const [disputeContext, setDisputeContext] = useState<{
    phone: string;
    careCycleId: string | null;
    candidateName: string | null;
    entryId: string | null;
  }>({
    phone: "",
    careCycleId: null,
    candidateName: null,
    entryId: null,
  });
  const [acknowledgingCycleId, setAcknowledgingCycleId] = useState<string | null>(
    null,
  );
  const [recheckingCycleId, setRecheckingCycleId] = useState<string | null>(
    null,
  );
  const [kanbanOverdueOnlyStages, setKanbanOverdueOnlyStages] = useState<
    Record<string, boolean>
  >({});

  const clearTransientDeepLinkParams = useCallback((keys: readonly string[]) => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    let mutated = false;
    for (const k of keys) {
      if (params.has(k)) {
        params.delete(k);
        mutated = true;
      }
    }
    if (!mutated) return;
    const qs = params.toString();
    const nextUrl = qs
      ? `${window.location.pathname}?${qs}`
      : window.location.pathname;
    window.history.replaceState(window.history.state ?? null, "", nextUrl);
  }, []);

  const urlOpenCycleId = searchParams.get("open_cycle_id");
  const urlOpenDispute = searchParams.get("open_dispute");
  const urlDisputeId = searchParams.get("dispute_id");

  useEffect(() => {
    if (!urlOpenCycleId) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      setDrawerFocusConvert(null);
      setDrawerCycleId(urlOpenCycleId);
    });
    return () => {
      cancelled = true;
    };
  }, [urlOpenCycleId]);

  useEffect(() => {
    if (urlOpenDispute !== "1" && !urlDisputeId) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      setHighlightedDisputeId(urlDisputeId);
      setDisputeContext({
        phone: "",
        careCycleId: null,
        candidateName: null,
        entryId: null,
      });
      setDisputeOpen(true);
    });
    return () => {
      cancelled = true;
    };
  }, [urlDisputeId, urlOpenDispute]);

  // Drag & Drop state (UX-1)
  const [draggingCycleId, setDraggingCycleId] = useState<string | null>(null);
  const [dragOverStage, setDragOverStage] = useState<CrmStage | null>(null);

  // Preset save dialog inline state (UX-6)
  const [savingPresetOpen, setSavingPresetOpen] = useState(false);
  const [presetName, setPresetName] = useState("");
  const [presetScope, setPresetScope] = useState<"PERSONAL" | "SHARED">("PERSONAL");
  const [presetBusy, setPresetBusy] = useState(false);

  // Debounce search text into filters.search
  useEffect(() => {
    const t = setTimeout(() => {
      setFilters((prev) =>
        prev.search === searchInput ? prev : { ...prev, search: searchInput },
      );
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [searchInput]);

  const loadMetadata = useCallback(async () => {
    const [accessRes, catalogsRes, policyRes, todayRes] = await Promise.all([
      crmApiFetch<CrmAccess>("/api/crm/access"),
      crmApiFetch<CrmCatalogs>("/api/crm/catalogs"),
      crmApiFetch<CrmPolicyAndPresets>("/api/crm/policy"),
      crmApiFetch<CrmTodayWorkspace>("/api/crm/today"),
    ]);
    if (accessRes.ok) setCrmAccess(accessRes.data);
    if (catalogsRes.ok) setCatalogs(catalogsRes.data);
    if (policyRes.ok) {
      setPresets(
        policyRes.data.presets.filter(
          (p) => p.filter_payload?.kind !== "OFFBOARDING_FILTER",
        ),
      );
    }
    if (todayRes.ok) {
      setQueuedCount(
        todayRes.data.counts.common_pool_queued ?? todayRes.data.counts.queued_available,
      );
    }
  }, []);

  useEffect(() => {
    let active = true;
    void (async () => {
      await Promise.resolve();
      if (active) await loadMetadata();
    })();
    return () => {
      active = false;
    };
  }, [loadMetadata]);

  const canManageCrm = Boolean(crmAccess?.can_manage_crm || access.canManageCrm);

  const buildLeadsQueryString = useCallback(
    () =>
      buildLeadsListQueryString(filters, {
        canManageCrm,
        page,
        viewMode,
      }),
    [canManageCrm, filters, page, viewMode],
  );

  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const syncParam = (key: string, value: string | null) => {
      if (value) params.set(key, value);
      else params.delete(key);
    };
    syncParam("queue_state", canManageCrm ? filters.queue_state || null : null);
    syncParam("pool_bucket", null);
    syncParam("stage", filters.stage || null);
    syncParam("source_channel", filters.source_channel || null);
    syncParam("source_branch_id", filters.source_branch_id || null);
    syncParam("source_channel_account_id", filters.source_channel_account_id || null);
    syncParam(
      "assigned_app_user_id",
      canManageCrm ? filters.assigned_app_user_id || null : null,
    );
    syncParam("target_project_id", filters.target_project_id || null);
    syncParam("campaign_id", null);
    syncParam("search", filters.search.trim() || null);
    syncParam("only_overdue", filters.only_overdue ? "true" : null);
    syncParam("only_new_inbound", filters.only_new_inbound ? "true" : null);
    syncParam("only_reapplied_dnc", filters.only_reapplied_dnc ? "true" : null);
    syncParam("schedule_filter", filters.schedule_filter || null);
    syncParam(
      "tag_ids",
      filters.tag_ids.length > 0 ? filters.tag_ids.join(",") : null,
    );
    syncParam("view", viewMode === "table" ? "table" : null);
    const qs = params.toString();
    const nextUrl = qs ? `${window.location.pathname}?${qs}` : window.location.pathname;
    if (nextUrl !== `${window.location.pathname}${window.location.search}`) {
      window.history.replaceState(window.history.state ?? null, "", nextUrl);
    }
  }, [canManageCrm, filters, viewMode]);

  const loadLeads = useCallback(async () => {
    setLoading(true);
    setError(null);
    const qs = buildLeadsQueryString();
    const res = await crmApiFetch<{
      items: CrmCareCycleItem[];
      pagination: CrmPagination;
      pool_counts?: Partial<CrmPoolCounts>;
    }>(`/api/crm/leads?${qs}`);
    setLoading(false);
    if (!res.ok) {
      setError(res.message);
      return;
    }
    setItems(res.data.items);
    setPagination(res.data.pagination);
    if (res.data.pool_counts) {
      setPoolCounts(res.data.pool_counts);
    }
    setSelectedIds((prev) =>
      prev.filter((id) => res.data.items.some((item) => item.care_cycle_id === id)),
    );
  }, [buildLeadsQueryString]);

  useEffect(() => {
    let active = true;
    void (async () => {
      await Promise.resolve();
      if (active) await loadLeads();
    })();
    return () => {
      active = false;
    };
  }, [loadLeads]);

  const refreshAll = useCallback(() => {
    void loadLeads();
    void loadMetadata();
  }, [loadLeads, loadMetadata]);

  const orderedIds = useMemo(() => items.map((i) => i.care_cycle_id), [items]);
  const activeTags = useMemo(
    () => (catalogs?.tags ?? []).filter((t) => t.active !== false),
    [catalogs],
  );

  const updateFilter = <K extends keyof LeadsFilterState>(
    key: K,
    value: LeadsFilterState[K],
  ) => {
    setFilters((prev) => ({ ...prev, [key]: value }));
    setPage(1);
  };

  const resetFilters = () => {
    setSearchInput("");
    setFilters(EMPTY_FILTER);
    setPage(1);
  };

  const handleCopyPhone = async (phone: string) => {
    try {
      await navigator.clipboard.writeText(phone);
      notify.success({ title: "Đã sao chép số điện thoại" });
    } catch {
      notify.error({ title: "Không sao chép được số điện thoại" });
    }
  };

  const handleToggleRowTag = async (
    item: CrmCareCycleItem,
    tagId: string,
    nextSelected: boolean,
  ) => {
    const existing = item.tags.map((t) => t.tag_id);
    const nextIds = nextSelected
      ? Array.from(new Set([...existing, tagId]))
      : existing.filter((id) => id !== tagId);

    const key = newIdempotencyKey("tag");
    const res = await crmJsonRequest<{ updated_count: number }>("/api/crm/leads/tags", {
      method: "POST",
      body: {
        care_cycle_ids: [item.care_cycle_id],
        tag_ids: nextIds,
        mode: "SET",
        idempotency_key: key,
      },
      idempotencyKey: key,
    });
    if (!res.ok) {
      notify.error({ title: "Không cập nhật được tag", description: res.message });
      return;
    }
    void loadLeads();
  };

  // UX-1: Optimistic Kanban Stage Move + Rollback on error
  const handleStageMove = async (item: CrmCareCycleItem, targetStage: CrmStage) => {
    if (item.stage === targetStage) return;

    if (targetStage === "PENDING_INTAKE" || targetStage === "CONVERTED") {
      setDrawerFocusConvert("convert");
      setDrawerCycleId(item.care_cycle_id);
      notify.info({
        title: "Chốt nhận việc & bàn giao QLDA để đưa vào Chờ dự án tiếp nhận",
        description: "Chọn dự án bàn giao và xác nhận CCCD 12 số.",
      });
      return;
    }

    if (!(CRM_MUTABLE_STAGES as readonly string[]).includes(targetStage)) {
      return;
    }

    const previousItems = items;
    setItems((prev) =>
      prev.map((c) =>
        c.care_cycle_id === item.care_cycle_id ? { ...c, stage: targetStage } : c,
      ),
    );

    const key = newIdempotencyKey("kmove");
    const res = await crmJsonRequest<Record<string, unknown>>(
      `/api/crm/leads/${item.care_cycle_id}/attempts`,
      {
        method: "POST",
        body: {
          expected_version: item.version,
          channel: "OTHER",
          direction: "OUTBOUND",
          outcome_code: "OTHER",
          is_meaningful_two_way: false,
          new_stage: targetStage as CrmMutableStage,
          summary_note: `Chuyển giai đoạn sang ${CRM_STAGE_LABELS[targetStage]}`,
          mark_do_not_contact: false,
          idempotency_key: key,
        },
        idempotencyKey: key,
      },
    );

    if (!res.ok) {
      setItems(previousItems);
      notify.error({
        title: "Không thể chuyển giai đoạn",
        description: res.message,
      });
      return;
    }

    notify.success({ title: `Đã chuyển sang ${CRM_STAGE_LABELS[targetStage]}` });
    void loadLeads();
  };

  const handleAcknowledgeMismatch = async (item: CrmCareCycleItem) => {
    if (acknowledgingCycleId) return;
    setAcknowledgingCycleId(item.care_cycle_id);
    const key = newIdempotencyKey("ack_mismatch");
    const res = await crmJsonRequest<AcknowledgeIntakeMismatchResult>(
      `/api/crm/leads/${item.care_cycle_id}/acknowledge-mismatch`,
      {
        method: "POST",
        idempotencyKey: key,
        body: { idempotency_key: key },
      },
    );
    setAcknowledgingCycleId(null);
    if (!res.ok) {
      notify.error({
        title: "Chưa xác nhận được kết quả tiếp nhận",
        description: res.message,
      });
      return;
    }
    notify.success({
      title: "Đã đồng ý kết quả tiếp nhận — hoàn tất hồ sơ",
    });
    if (typeof window !== "undefined") {
      window.dispatchEvent(new Event("bi:crm-notifications-changed"));
    }
    refreshAll();
  };

  const handleRecheckCycleDispute = async (item: CrmCareCycleItem) => {
    if (recheckingCycleId === item.care_cycle_id) return;
    setRecheckingCycleId(item.care_cycle_id);
    const key = newIdempotencyKey("recheck_dispute");
    const res = await crmJsonRequest<CrmRecheckCycleDisputeResult>(
      `/api/crm/leads/${item.care_cycle_id}/recheck-dispute`,
      {
        method: "POST",
        idempotencyKey: key,
        body: { idempotency_key: key },
      },
    );
    setRecheckingCycleId(null);
    if (!res.ok) {
      notify.error({
        title: "Chưa kiểm tra lại được trạng thái khiếu nại",
        description: res.message,
      });
      return;
    }
    if (res.data.settled) {
      notify.success({
        title:
          res.data.outcome === "CLOSED_NO_CONVERT"
            ? "Khiếu nại đã được giải quyết"
            : "Thông tin khiếu nại đã được sửa đúng!",
        description:
          res.data.outcome === "CLOSED_NO_CONVERT"
            ? "Hồ sơ đã hoàn tất xử lý và được ẩn khỏi cột Chờ dự án tiếp nhận."
            : "Dự án và nguồn tuyển trên hồ sơ NLĐ đã khớp — hệ thống đã ghi công và ẩn thẻ khỏi danh sách chờ.",
      });
      setItems((prev) =>
        prev.filter((row) => row.care_cycle_id !== item.care_cycle_id),
      );
      if (drawerCycleId === item.care_cycle_id) {
        setDrawerCycleId(null);
      }
      if (typeof window !== "undefined") {
        window.dispatchEvent(new Event("bi:crm-notifications-changed"));
      }
      refreshAll();
      return;
    }
    notify.info({
      title: "Thông tin tiếp nhận chưa thay đổi khớp",
      description:
        "Dự án hoặc nguồn tuyển trên hồ sơ NLĐ vẫn chưa khớp với thông tin CRM chỉ định.",
    });
    void loadLeads();
  };

  const handleOpenMismatchDispute = (item: CrmCareCycleItem) => {
    setHighlightedDisputeId(null);
    setDisputeContext({
      phone: !item.phone_masked ? (item.primary_phone ?? "") : "",
      careCycleId: item.care_cycle_id,
      candidateName: item.full_name,
      entryId: item.intake_status?.candidate_entry_id ?? null,
    });
    setDisputeOpen(true);
  };

  // Bulk Tag & Bulk Assign/Reassign (UX-2 & UX-8)
  const handleBulkApplyTags = async (mode: "ADD" | "REMOVE") => {
    if (selectedIds.length === 0 || bulkTagIds.length === 0) return;
    setBulkBusy(true);
    const key = newIdempotencyKey("btag");
    const res = await crmJsonRequest<{ updated_count: number }>("/api/crm/leads/tags", {
      method: "POST",
      body: {
        care_cycle_ids: selectedIds,
        tag_ids: bulkTagIds,
        mode,
        idempotency_key: key,
      },
      idempotencyKey: key,
    });
    setBulkBusy(false);
    if (!res.ok) {
      notify.error({ title: "Gắn tag hàng loạt thất bại", description: res.message });
      return;
    }
    notify.success({
      title: `Đã ${mode === "ADD" ? "gắn" : "gỡ"} tag cho ${res.data.updated_count} hồ sơ`,
    });
    setBulkTagIds([]);
    void loadLeads();
  };

  const handleBulkAssign = async () => {
    if (selectedIds.length === 0 || !bulkAssigneeId) return;
    setBulkBusy(true);
    const key = newIdempotencyKey("bassign");
    const res = await crmJsonRequest<{ affected_count: number }>("/api/crm/leads/assign", {
      method: "POST",
      body: {
        action: "REASSIGN",
        care_cycle_ids: selectedIds,
        target_app_user_id: bulkAssigneeId,
        idempotency_key: key,
      },
      idempotencyKey: key,
    });
    setBulkBusy(false);
    if (!res.ok) {
      notify.error({ title: "Chuyển phụ trách thất bại", description: res.message });
      return;
    }
    notify.success({ title: `Đã giao / chuyển ${res.data.affected_count} hồ sơ` });
    setSelectedIds([]);
    setBulkAssigneeId("");
    refreshAll();
  };

  // UX-6: Presets Save / Apply / Delete
  const handleSavePreset = async () => {
    const name = presetName.trim();
    if (!name) {
      notify.error({ title: "Nhập tên bộ lọc để lưu" });
      return;
    }
    setPresetBusy(true);
    const key = newIdempotencyKey("preset");
    const res = await crmJsonRequest<Record<string, unknown>>("/api/crm/presets", {
      method: "POST",
      body: {
        name,
        scope_kind: crmAccess?.can_manage_crm ? presetScope : "PERSONAL",
        filter_payload: {
          kind: "LEADS_FILTER",
          ...filters,
        },
        idempotency_key: key,
      },
      idempotencyKey: key,
    });
    setPresetBusy(false);
    if (!res.ok) {
      notify.error({ title: "Chưa lưu được bộ lọc", description: res.message });
      return;
    }
    notify.success({ title: `Đã lưu bộ lọc "${name}"` });
    setPresetName("");
    setSavingPresetOpen(false);
    void loadMetadata();
  };

  const handleApplyPreset = (preset: CrmFilterPreset) => {
    const p = preset.filter_payload as Partial<LeadsFilterState>;
    const next: LeadsFilterState = {
      queue_state: canManageCrm
        ? ((p.queue_state as LeadsFilterState["queue_state"]) ?? "")
        : "",
      pool_bucket: parseLeadsPoolBucketParam(
        typeof p.pool_bucket === "string" ? p.pool_bucket : undefined,
        canManageCrm,
      ),
      stage: (p.stage as LeadsFilterState["stage"]) ?? "",
      source_channel: (p.source_channel as LeadsFilterState["source_channel"]) ?? "",
      source_branch_id: (p.source_branch_id as string) ?? "",
      source_channel_account_id: (p.source_channel_account_id as string) ?? "",
      assigned_app_user_id:
        canManageCrm && typeof p.assigned_app_user_id === "string"
          ? p.assigned_app_user_id
          : "",
      target_project_id: typeof p.target_project_id === "string" ? p.target_project_id : "",
      search: typeof p.search === "string" ? p.search : "",
      only_overdue: Boolean(p.only_overdue),
      only_new_inbound: Boolean(p.only_new_inbound),
      only_reapplied_dnc: Boolean(p.only_reapplied_dnc),
      schedule_filter: (p.schedule_filter as LeadsFilterState["schedule_filter"]) ?? "",
      tag_ids: Array.isArray(p.tag_ids) ? (p.tag_ids as string[]) : [],
    };
    setSearchInput(next.search);
    setFilters(next);
    setPage(1);
    notify.info({ title: `Đang áp dụng bộ lọc "${preset.name}"` });
  };

  const handleDeletePreset = async (preset: CrmFilterPreset) => {
    const key = newIdempotencyKey("delpreset");
    const res = await crmJsonRequest<Record<string, unknown>>(
      `/api/crm/presets/${preset.preset_id}`,
      {
        method: "DELETE",
        body: {
          expected_version: preset.version,
          idempotency_key: key,
        },
        idempotencyKey: key,
      },
    );
    if (!res.ok) {
      notify.error({ title: "Chưa xóa được bộ lọc đã lưu", description: res.message });
      return;
    }
    notify.success({ title: `Đã xóa bộ lọc "${preset.name}"` });
    void loadMetadata();
  };

  const kanbanGroups = useMemo(() => {
    const map = new Map<CrmStage, CrmCareCycleItem[]>();
    for (const st of CRM_KANBAN_STAGES) {
      map.set(st, []);
    }
    for (const item of items) {
      const bucket = map.get(item.stage);
      if (bucket) {
        bucket.push(item);
      }
    }
    return map;
  }, [items]);

  const allSelected =
    items.length > 0 && items.every((item) => selectedIds.includes(item.care_cycle_id));

  const toggleSelectAll = () => {
    if (allSelected) {
      setSelectedIds([]);
    } else {
      setSelectedIds(items.map((i) => i.care_cycle_id));
    }
  };

  const toggleSelectRow = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  const toggleFilterTag = (tagId: string) => {
    setFilters((prev) => ({
      ...prev,
      tag_ids: prev.tag_ids.includes(tagId)
        ? prev.tag_ids.filter((x) => x !== tagId)
        : [...prev.tag_ids, tagId],
    }));
    setPage(1);
  };

  return (
    <PageShell>
      <div className={styles.crmShell}>
        <PageHeader
          title="Hồ sơ & Chăm sóc Lead"
          badge={
            <StatusBadge tone="primary" className={styles.tabular}>
              {pagination.total_count} hồ sơ
            </StatusBadge>
          }
          actions={
            <>
              <div
                role="group"
                aria-label="Chế độ hiển thị"
                className="inline-flex rounded-full border border-border bg-surface p-0.5"
              >
                <button
                  type="button"
                  data-testid="crm-leads-view-table"
                  onClick={() => selectViewMode("table")}
                  className={cn(
                    "inline-flex min-h-9 items-center gap-1.5 rounded-full px-3 text-xs font-medium transition-colors",
                    viewMode === "table"
                      ? "bg-primary text-on-primary"
                      : "text-muted hover:text-foreground",
                  )}
                >
                  <Table2 className="h-3.5 w-3.5" />
                  <span>Bảng</span>
                </button>
                <button
                  type="button"
                  data-testid="crm-leads-view-kanban"
                  onClick={() => selectViewMode("kanban")}
                  className={cn(
                    "inline-flex min-h-9 items-center gap-1.5 rounded-full px-3 text-xs font-medium transition-colors",
                    viewMode === "kanban"
                      ? "bg-primary text-on-primary"
                      : "text-muted hover:text-foreground",
                  )}
                >
                  <LayoutGrid className="h-3.5 w-3.5" />
                  <span>Kanban 4 cột</span>
                </button>
              </div>

              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={refreshAll}
                loading={loading}
              >
                <RefreshCw className="h-3.5 w-3.5" />
                <span>Làm mới</span>
              </Button>

              {access.canOperateLeads ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  data-testid="crm-leads-open-dispute-btn"
                  onClick={() => {
                    setHighlightedDisputeId(null);
                    setDisputeContext({
                      phone: "",
                      careCycleId: null,
                      candidateName: null,
                      entryId: null,
                    });
                    setDisputeOpen(true);
                  }}
                >
                  <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Khiếu nại ghi công</span>
                </Button>
              ) : null}

              <Button
                type="button"
                variant="primary"
                size="sm"
                onClick={() => setNewLeadOpen(true)}
              >
                <UserPlus className="h-3.5 w-3.5" />
                <span>+ Thêm lead</span>
              </Button>

              <Link
                href="/crm"
                className={buttonClasses({ variant: "ghost", size: "sm" })}
              >
                <span>Hôm nay</span>
              </Link>
            </>
          }
        />

        {/* UX-6: Search, 1-Tap Chips, Tag Dots & Presets */}
        <section className={cn(styles.crmPanel, "p-3.5 sm:p-4 space-y-3")}>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-[210px] flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
              <input
                type="search"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Tìm theo tên hoặc số điện thoại..."
                className="w-full border py-2 pl-9 pr-3 text-sm"
              />
            </div>

            <Button
              type="button"
              variant={showAdvancedFilters ? "soft" : "outline"}
              size="sm"
              onClick={() => setShowAdvancedFilters((v) => !v)}
            >
              <Filter className="h-3.5 w-3.5" />
              <span>Bộ lọc chi tiết</span>
            </Button>

            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setSavingPresetOpen((v) => !v)}
            >
              <Bookmark className="h-3.5 w-3.5" />
              <span>Lưu bộ lọc</span>
            </Button>

            <Button type="button" variant="ghost" size="sm" onClick={resetFilters}>
              <span>Xóa lọc</span>
            </Button>
          </div>

          {/* 1-tap Filter Chips */}
          <div className={styles.chipBar}>
            <button
              type="button"
              data-testid="crm-chip-mine"
              data-active={!canManageCrm || filters.queue_state === "ASSIGNED"}
              onClick={() => {
                if (!canManageCrm) return;
                setFilters((prev) => ({
                  ...prev,
                  queue_state: prev.queue_state === "ASSIGNED" ? "" : "ASSIGNED",
                  pool_bucket: "ALL",
                }));
                setPage(1);
              }}
              className={styles.filterChip}
            >
              <span>Của tôi</span>
            </button>

            {canManageCrm
              ? (() => {
                  const isCommonPoolActive =
                    filters.queue_state === "QUEUED" &&
                    filters.pool_bucket !== "VENDOR_OFFBOARDING";
                  const isVendorPoolActive =
                    filters.queue_state === "QUEUED" &&
                    filters.pool_bucket === "VENDOR_OFFBOARDING";
                  const commonPoolCount =
                    poolCounts?.general_queued ??
                    poolCounts?.common_pool_queued ??
                    queuedCount;
                  const vendorPoolCount =
                    poolCounts?.vendor_offboarding_queued ?? null;
                  return (
                    <>
                      <button
                        type="button"
                        data-testid="crm-chip-common-pool"
                        data-active={isCommonPoolActive}
                        onClick={() => {
                          setFilters((prev) => ({
                            ...prev,
                            queue_state: isCommonPoolActive ? "" : "QUEUED",
                            pool_bucket: isCommonPoolActive ? "ALL" : "GENERAL",
                          }));
                          setPage(1);
                        }}
                        className={styles.filterChip}
                      >
                        <span>Kho Lead chung</span>
                        {commonPoolCount !== null ? (
                          <span className={cn("opacity-85 font-semibold", styles.tabular)}>
                            ({commonPoolCount})
                          </span>
                        ) : null}
                      </button>
                      <button
                        type="button"
                        data-testid="crm-chip-vendor-pool"
                        data-active={isVendorPoolActive}
                        onClick={() => {
                          setFilters((prev) => ({
                            ...prev,
                            queue_state: isVendorPoolActive ? "" : "QUEUED",
                            pool_bucket: isVendorPoolActive
                              ? "ALL"
                              : "VENDOR_OFFBOARDING",
                          }));
                          setPage(1);
                        }}
                        className={styles.filterChip}
                      >
                        <span>Kho Vendor</span>
                        {vendorPoolCount !== null ? (
                          <span className={cn("opacity-85 font-semibold", styles.tabular)}>
                            ({vendorPoolCount})
                          </span>
                        ) : null}
                      </button>
                    </>
                  );
                })()
              : null}

            <button
              type="button"
              data-active={filters.only_overdue}
              onClick={() => updateFilter("only_overdue", !filters.only_overdue)}
              className={styles.filterChip}
            >
              <span>Quá hạn</span>
            </button>

            <button
              type="button"
              data-active={filters.schedule_filter === "TODAY"}
              onClick={() =>
                updateFilter(
                  "schedule_filter",
                  filters.schedule_filter === "TODAY" ? "" : "TODAY",
                )
              }
              className={styles.filterChip}
            >
              <span>Hẹn hôm nay</span>
            </button>

            <button
              type="button"
              data-active={filters.schedule_filter === "UNWORKED"}
              onClick={() =>
                updateFilter(
                  "schedule_filter",
                  filters.schedule_filter === "UNWORKED" ? "" : "UNWORKED",
                )
              }
              className={styles.filterChip}
            >
              <span>Mới giao chưa gọi</span>
            </button>

            <button
              type="button"
              data-active={filters.schedule_filter === "UNSCHEDULED"}
              onClick={() =>
                updateFilter(
                  "schedule_filter",
                  filters.schedule_filter === "UNSCHEDULED" ? "" : "UNSCHEDULED",
                )
              }
              className={styles.filterChip}
            >
              <span>Chưa đặt lịch</span>
            </button>

            <button
              type="button"
              data-active={filters.only_new_inbound}
              onClick={() => updateFilter("only_new_inbound", !filters.only_new_inbound)}
              className={styles.filterChip}
            >
              <span>Web/OA mới tương tác</span>
            </button>

            {activeTags.map((tag) => {
              const active = filters.tag_ids.includes(tag.tag_id);
              return (
                <button
                  key={tag.tag_id}
                  type="button"
                  data-active={active}
                  onClick={() => toggleFilterTag(tag.tag_id)}
                  className={styles.filterChip}
                >
                  <span
                    aria-hidden="true"
                    data-color={tag.color_key}
                    className={cn(styles.tagDot, styles.tagDotSwatch)}
                  />
                  <span>{tag.label}</span>
                </button>
              );
            })}
          </div>

          {/* Saved Filter Presets Strip */}
          {presets.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1.5 border-t border-border pt-2.5 text-xs">
              <span className="text-[11px] font-medium text-muted mr-1">Bộ lọc đã lưu:</span>
              {presets.map((preset) => (
                <div
                  key={preset.preset_id}
                  className="inline-flex items-center rounded-full border border-border bg-surface-muted pl-2.5 pr-1 py-0.5 text-xs"
                >
                  <button
                    type="button"
                    onClick={() => handleApplyPreset(preset)}
                    className="font-medium text-foreground hover:text-primary mr-1"
                  >
                    {preset.name}
                  </button>
                  <button
                    type="button"
                    aria-label={`Xóa bộ lọc ${preset.name}`}
                    onClick={() => void handleDeletePreset(preset)}
                    className="rounded-full p-1 text-muted hover:bg-surface hover:text-rose-600"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
              ))}
            </div>
          ) : null}

          {/* Save Filter Preset Inline Bar */}
          {savingPresetOpen ? (
            <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-surface-muted p-2.5 text-xs">
              <input
                type="text"
                value={presetName}
                onChange={(e) => setPresetName(e.target.value)}
                placeholder="Tên bộ lọc (VD: Chờ gọi lại Bắc Ninh)..."
                className="min-w-[220px] flex-1 border px-3 py-1.5 text-xs"
              />
              {crmAccess?.can_manage_crm ? (
                <select
                  value={presetScope}
                  onChange={(e) => setPresetScope(e.target.value as "PERSONAL" | "SHARED")}
                  className="border px-2.5 py-1.5 text-xs"
                >
                  <option value="PERSONAL">Cá nhân</option>
                  <option value="SHARED">Dùng chung cả nhóm</option>
                </select>
              ) : null}
              <Button
                type="button"
                variant="primary"
                size="sm"
                loading={presetBusy}
                onClick={handleSavePreset}
              >
                Lưu bộ lọc
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setSavingPresetOpen(false)}
              >
                Đóng
              </Button>
            </div>
          ) : null}

          {/* Advanced Dropdown Filters */}
          {showAdvancedFilters ? (
            <div className="grid grid-cols-1 gap-2.5 border-t border-border pt-3 sm:grid-cols-2 lg:grid-cols-4 text-xs">
              <label className="space-y-1">
                <span className="font-medium text-muted">Giai đoạn</span>
                <select
                  value={filters.stage}
                  onChange={(e) =>
                    updateFilter("stage", e.target.value as LeadsFilterState["stage"])
                  }
                  className="w-full border px-2.5 py-2 text-xs"
                >
                  <option value="">Tất cả giai đoạn</option>
                  {CRM_STAGES.map((st) => (
                    <option key={st} value={st}>
                      {CRM_STAGE_LABELS[st]}
                    </option>
                  ))}
                </select>
              </label>

              <label className="space-y-1">
                <span className="font-medium text-muted">Nguồn tiếp nhận</span>
                <select
                  value={filters.source_channel}
                  onChange={(e) =>
                    updateFilter(
                      "source_channel",
                      e.target.value as LeadsFilterState["source_channel"],
                    )
                  }
                  className="w-full border px-2.5 py-2 text-xs"
                >
                  <option value="">Tất cả nguồn</option>
                  {CRM_SOURCE_CHANNELS.map((ch) => (
                    <option key={ch} value={ch}>
                      {CRM_SOURCE_LABELS[ch]}
                    </option>
                  ))}
                </select>
              </label>

              {(catalogs?.branches?.length ?? 0) > 0 ? (
                <label className="space-y-1">
                  <span className="font-medium text-muted">Chi nhánh nguồn</span>
                  <select
                    data-testid="crm-leads-source-branch-filter"
                    value={filters.source_branch_id}
                    onChange={(e) => updateFilter("source_branch_id", e.target.value)}
                    className="w-full border px-2.5 py-2 text-xs"
                  >
                    <option value="">Tất cả chi nhánh</option>
                    {catalogs!.branches!.map((br) => (
                      <option key={br.branch_id} value={br.branch_id}>
                        {br.display_name} ({br.branch_code})
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}

              {(catalogs?.channels?.length ?? 0) > 0 ? (
                <label className="space-y-1">
                  <span className="font-medium text-muted">Fanpage / Kênh cụ thể</span>
                  <select
                    data-testid="crm-leads-source-channel-account-filter"
                    value={filters.source_channel_account_id}
                    onChange={(e) =>
                      updateFilter("source_channel_account_id", e.target.value)
                    }
                    className="w-full border px-2.5 py-2 text-xs"
                  >
                    <option value="">Tất cả Fanpage / Kênh</option>
                    {catalogs!.channels!.map((ch) => (
                      <option key={ch.channel_account_id} value={ch.channel_account_id}>
                        {ch.display_name}
                        {ch.branch_code ? ` · ${ch.branch_code}` : ""}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}

              <div className="space-y-1">
                <label
                  htmlFor="crm-leads-project-filter"
                  className="block font-medium text-muted"
                >
                  Dự án mục tiêu
                </label>
                <CrmProjectFilterCombobox
                  id="crm-leads-project-filter"
                  dataTestId="crm-leads-project-filter"
                  ariaLabel="Dự án mục tiêu"
                  allLabel="Tất cả dự án"
                  projects={catalogs?.projects ?? []}
                  value={filters.target_project_id}
                  onChange={(next) => updateFilter("target_project_id", next)}
                />
              </div>

              {crmAccess?.can_manage_crm || access.canManageCrm ? (
                <div className="space-y-1">
                  <label
                    htmlFor="crm-leads-assignee-filter"
                    className="block font-medium text-muted"
                  >
                    Nhân viên phụ trách
                  </label>
                  <CrmStaffFilterCombobox
                    id="crm-leads-assignee-filter"
                    dataTestId="crm-leads-assignee-filter"
                    ariaLabel="Nhân viên phụ trách"
                    allLabel="Tất cả nhân viên"
                    assignees={sortedAssignees}
                    value={filters.assigned_app_user_id}
                    onChange={(next) => updateFilter("assigned_app_user_id", next)}
                  />
                </div>
              ) : null}
            </div>
          ) : null}
        </section>

        {/* UX-2 & UX-8: Bulk Actions Bar */}
        {selectedIds.length > 0 ? (
          <section className={cn(styles.crmPanelMuted, "flex flex-wrap items-center justify-between gap-3 p-3 text-xs")}>
            <div className="flex items-center gap-2 font-semibold text-[var(--navy)]">
              <Check className="h-4 w-4 text-primary" />
              <span>Đã chọn {selectedIds.length} hồ sơ</span>
              <button
                type="button"
                onClick={() => setSelectedIds([])}
                className="text-muted hover:text-foreground"
                aria-label="Bỏ chọn tất cả"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <Tag className="h-3.5 w-3.5 text-muted" />
                <select
                  multiple={false}
                  value={bulkTagIds[0] ?? ""}
                  onChange={(e) => setBulkTagIds(e.target.value ? [e.target.value] : [])}
                  className="border px-2.5 py-1.5 text-xs"
                  aria-label="Chọn tag gắn hàng loạt"
                >
                  <option value="">— Chọn tag —</option>
                  {activeTags.map((t) => (
                    <option key={t.tag_id} value={t.tag_id}>
                      {t.label}
                    </option>
                  ))}
                </select>
                <Button
                  type="button"
                  variant="soft"
                  size="sm"
                  disabled={bulkTagIds.length === 0 || bulkBusy}
                  onClick={() => void handleBulkApplyTags("ADD")}
                >
                  Gắn tag
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={bulkTagIds.length === 0 || bulkBusy}
                  onClick={() => void handleBulkApplyTags("REMOVE")}
                >
                  Gỡ tag
                </Button>
              </div>

              {(crmAccess?.can_manage_crm || access.canManageCrm) ? (
                <div className="flex flex-wrap items-center gap-1.5 border-l border-border pl-2">
                  <Users className="h-3.5 w-3.5 text-muted" />
                  <CrmStaffFilterCombobox
                    dataTestId="crm-leads-bulk-assignee"
                    ariaLabel="Chọn nhân sự chuyển giao"
                    placeholder="— Chia / Chuyển cho —"
                    includeEmptyOption={false}
                    allowClear
                    className="w-52 sm:w-56"
                    assignees={sortedAssignees}
                    value={bulkAssigneeId}
                    onChange={setBulkAssigneeId}
                  />
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    disabled={!bulkAssigneeId || bulkBusy}
                    onClick={() => void handleBulkAssign()}
                  >
                    Giao / Chuyển
                  </Button>
                </div>
              ) : null}
            </div>
          </section>
        ) : null}

        {error ? <ErrorState title="Không tải được danh sách lead" detail={error} /> : null}

        {/* Content: Table or 4-Column Kanban */}
        {!error && items.length === 0 && !loading ? (
          <div className={cn(styles.crmPanel, "p-4")}>
            <EmptyState
              title="Chưa có hồ sơ nào khớp bộ lọc"
              description="Thử xóa bớt bộ lọc hoặc thêm lead mới."
            />
          </div>
        ) : viewMode === "kanban" ? (
          <div className={styles.kanbanScroller}>
            <div className={styles.kanbanBoard}>
              {CRM_KANBAN_STAGES.map((stage) => {
                const colItems = kanbanGroups.get(stage) ?? [];
                const overdueColItems = colItems.filter(
                  (c) =>
                    c.queue_state === "ASSIGNED" &&
                    c.stage !== "PENDING_INTAKE" &&
                    isOverdueIso(c.next_action_due_at),
                );
                const overdueInCol = overdueColItems.length;
                const overdueFilterActive =
                  Boolean(kanbanOverdueOnlyStages[stage]) && overdueInCol > 0;
                const visibleColItems = overdueFilterActive
                  ? overdueColItems
                  : colItems;

                return (
                  <div
                    key={stage}
                    data-drag-over={dragOverStage === stage ? "true" : undefined}
                    onDragOver={(e) => {
                      e.preventDefault();
                      if (dragOverStage !== stage) setDragOverStage(stage);
                    }}
                    onDragLeave={() => {
                      if (dragOverStage === stage) setDragOverStage(null);
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      setDragOverStage(null);
                      const id =
                        draggingCycleId || e.dataTransfer.getData("text/plain");
                      setDraggingCycleId(null);
                      const dragged = items.find((i) => i.care_cycle_id === id);
                      if (dragged) void handleStageMove(dragged, stage);
                    }}
                    className={styles.kanbanColumn}
                  >
                    <div className={styles.kanbanColumnHeader}>
                      <span className="text-xs font-semibold text-[var(--navy)]">
                        {CRM_STAGE_LABELS[stage]}
                      </span>
                      <div className="flex items-center gap-1">
                        {overdueInCol > 0 ? (
                          <button
                            type="button"
                            data-testid={`crm-kanban-overdue-toggle-${stage}`}
                            aria-pressed={overdueFilterActive}
                            title={
                              overdueFilterActive
                                ? "Đang chỉ hiện lead trễ — bấm để hiện tất cả"
                                : "Bấm để chỉ hiển thị các lead đang bị trễ"
                            }
                            onClick={() =>
                              setKanbanOverdueOnlyStages((prev) => ({
                                ...prev,
                                [stage]: !prev[stage],
                              }))
                            }
                            className={cn(
                              "inline-flex cursor-pointer items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-semibold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-red-500/50",
                              styles.tabular,
                              overdueFilterActive
                                ? "bg-red-600 text-white shadow-sm ring-1 ring-red-700/40"
                                : "bg-red-500/12 text-red-700 hover:bg-red-500/20 dark:text-red-300",
                            )}
                          >
                            <span>{overdueInCol} trễ</span>
                          </button>
                        ) : null}
                        {overdueFilterActive ? (
                          <button
                            type="button"
                            title="Hiện tất cả lead trong cột"
                            onClick={() =>
                              setKanbanOverdueOnlyStages((prev) => ({
                                ...prev,
                                [stage]: false,
                              }))
                            }
                            className={cn(
                              "inline-flex cursor-pointer items-center rounded-full bg-surface-muted px-2.5 py-0.5 text-xs font-semibold text-muted transition-colors hover:bg-border/60 hover:text-foreground",
                              styles.tabular,
                            )}
                          >
                            {colItems.length}
                          </button>
                        ) : (
                          <StatusBadge tone="neutral" className={styles.tabular}>
                            {colItems.length}
                          </StatusBadge>
                        )}
                      </div>
                    </div>

                    <div
                      data-testid={`crm-kanban-column-body-${stage}`}
                      className={styles.kanbanColumnBody}
                    >
                      {visibleColItems.length === 0 ? (
                        <div className={styles.kanbanColumnEmpty}>
                          Chưa có hồ sơ ở giai đoạn này
                        </div>
                      ) : null}
                      {visibleColItems.map((item) => {
                        const overdue =
                          item.queue_state === "ASSIGNED" &&
                          item.stage !== "PENDING_INTAKE" &&
                          isOverdueIso(item.next_action_due_at);
                        const canMutateTags = canActorMutateCycleTags({
                          canManageCrm,
                          queueState: item.queue_state,
                          phoneMasked: item.phone_masked,
                        });
                        const canQuickMoveStage = canActorQuickMoveCycleStage({
                          canManageCrm,
                          queueState: item.queue_state,
                          phoneMasked: item.phone_masked,
                          stage: item.stage,
                        });
                        const telHref = !item.phone_masked
                          ? toTelHref(item.primary_phone)
                          : null;
                        const zaloHref = !item.phone_masked
                          ? toZaloHref(item.primary_phone)
                          : null;
                        const originBadge = getOffboardingOriginBadge(
                          item.offboarding_origin_kind,
                          item.offboarding_partner_name,
                        );
                        const adsSummary = formatCrmAdsSummary({
                          entryType: item.latest_entry_type,
                          fbCampaignName: item.latest_fb_campaign_name,
                          adName: item.latest_ad_name,
                          adId: item.latest_ad_id,
                        });
                        const latestApptBadge =
                          !item.next_action_due_at && item.stage !== "PENDING_INTAKE"
                            ? formatLatestAppointmentBadge(item)
                            : null;

                        return (
                          <article
                            key={item.care_cycle_id}
                            draggable={canQuickMoveStage}
                            data-dragging={
                              draggingCycleId === item.care_cycle_id ? "true" : undefined
                            }
                            onDragStart={(e) => {
                              setDraggingCycleId(item.care_cycle_id);
                              e.dataTransfer.setData("text/plain", item.care_cycle_id);
                            }}
                            onDragEnd={() => {
                              setDraggingCycleId(null);
                              setDragOverStage(null);
                            }}
                            className={styles.kanbanCard}
                          >
                            <div className={styles.kanbanCardHeader}>
                              <button
                                type="button"
                                onClick={() => {
                                  setDrawerFocusConvert(null);
                                  setDrawerCycleId(item.care_cycle_id);
                                }}
                                className="min-w-0 break-words text-sm font-semibold text-[var(--navy)] hover:text-primary hover:underline text-left leading-snug"
                              >
                                {item.full_name}
                              </button>
                              {item.latest_source_channel ? (
                                <StatusBadge tone="neutral" className="text-[10px]">
                                  {CRM_SOURCE_LABELS[item.latest_source_channel]}
                                </StatusBadge>
                              ) : null}
                              {item.source_channel_name || item.source_branch_name ? (
                                <StatusBadge tone="info" className="text-[10px]">
                                  {[item.source_channel_name, item.source_branch_name]
                                    .filter(Boolean)
                                    .join(" · ")}
                                </StatusBadge>
                              ) : null}
                              {item.unconfigured_facebook_page ? (
                                <StatusBadge tone="warning" className="text-[10px]">
                                  Page chưa gắn CN
                                </StatusBadge>
                              ) : null}
                            </div>

                            {item.stop_care_proposed_at ? (
                              <div>
                                <StatusBadge
                                  tone="warning"
                                  dot
                                  dataTestId="crm-leads-stop-care-proposed-badge"
                                  className="border-orange-500/40 bg-orange-500/15 text-[10px] text-orange-800 dark:text-orange-200"
                                >
                                  Đề xuất ngừng chăm sóc
                                </StatusBadge>
                              </div>
                            ) : null}

                            {originBadge ? (
                              <div className="flex flex-wrap items-center gap-1">
                                <StatusBadge tone={originBadge.tone} className="text-[10px]">
                                  {originBadge.label}
                                </StatusBadge>
                                {originBadge.detail ? (
                                  <span
                                    title={originBadge.detail}
                                    className="text-[11px] text-muted truncate max-w-[10rem]"
                                  >
                                    {originBadge.detail}
                                  </span>
                                ) : null}
                              </div>
                            ) : null}

                            {item.assignment_origin === "PRIORITY_OFFBOARDING_VENDOR_PM" ? (
                              <div>
                                <StatusBadge
                                  tone="info"
                                  className="text-[10px]"
                                  dataTestId="crm-leads-vendor-pm-origin-badge"
                                >
                                  {formatCrmAssignmentOriginLabel(item.assignment_origin)}
                                </StatusBadge>
                              </div>
                            ) : null}

                            {item.last_reclaim_reason ||
                            item.reclaimed_to_pool_count > 0 ? (
                              <p
                                data-testid="crm-leads-kanban-reclaim-context"
                                className="rounded-md border border-amber-500/30 bg-amber-500/10 px-2 py-1 text-[10px] leading-snug text-amber-900 dark:text-amber-200"
                              >
                                {item.previous_assigned_display_name
                                  ? `Chuyển từ ${item.previous_assigned_display_name}: `
                                  : "Thu hồi về Kho chung: "}
                                {formatReclaimReasonLabel(item.last_reclaim_reason) ??
                                  `Đã thu hồi ${item.reclaimed_to_pool_count} lần`}
                              </p>
                            ) : null}

                            <div className="flex flex-wrap items-center justify-between gap-1.5 text-xs">
                              <span
                                className={cn(
                                  "font-semibold text-foreground",
                                  styles.tabular,
                                )}
                              >
                                {item.primary_phone ?? "Chưa có SĐT"}
                              </span>
                              {item.worker_code ? (
                                <StatusBadge tone="success">{item.worker_code}</StatusBadge>
                              ) : null}
                            </div>

                            {adsSummary?.headline ? (
                              <p
                                title={`Quảng cáo: ${adsSummary.headline}`}
                                data-testid="crm-leads-kanban-ads-headline"
                                className="text-[11px] font-medium text-primary truncate"
                              >
                                Quảng cáo: {adsSummary.headline}
                              </p>
                            ) : null}

                            {item.offboarding_last_project_name ||
                            item.offboarding_last_off_date ? (
                              (() => {
                                const offLabel = [
                                  item.offboarding_last_project_name
                                    ? `Dự án gần nhất: ${item.offboarding_last_project_name}`
                                    : "NLĐ nghỉ việc",
                                  item.offboarding_last_off_date
                                    ? `Nghỉ ${formatHcmDateOnly(item.offboarding_last_off_date)}${
                                        item.days_since_off !== null &&
                                        item.days_since_off !== undefined
                                          ? ` (${item.days_since_off} ngày)`
                                          : ""
                                      }`
                                    : null,
                                ]
                                  .filter(Boolean)
                                  .join(" · ");
                                return (
                                  <p
                                    title={offLabel}
                                    data-testid="crm-leads-kanban-offboarding-project"
                                    className={cn(
                                      "text-[11px] font-medium text-foreground/85 truncate",
                                      styles.tabular,
                                    )}
                                  >
                                    {offLabel}
                                  </p>
                                );
                              })()
                            ) : null}

                            {item.target_project_name || item.target_industrial_park_name ? (
                              <p className="text-[11px] text-muted truncate">
                                {item.offboarding_last_project_name ||
                                item.offboarding_last_off_date
                                  ? "Mục tiêu: "
                                  : ""}
                                {[item.target_project_name, item.target_industrial_park_name]
                                  .filter(Boolean)
                                  .join(" · ")}
                              </p>
                            ) : null}

                            {(() => {
                              const sourceIso = item.latest_source_at ?? item.created_at;
                              const sourceAge = formatHcmRelativeAge(sourceIso);
                              const touchIso =
                                item.last_attempt_at ?? item.last_meaningful_touch_at;
                              return (
                                <p
                                  data-testid="crm-kanban-lead-times"
                                  className={cn(
                                    "flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] text-muted",
                                    styles.tabular,
                                  )}
                                  title={`Vào kho: ${formatHcmDateTimeFull(sourceIso)}${
                                    item.assigned_at
                                      ? ` · Giao: ${formatHcmDateTimeFull(item.assigned_at)}`
                                      : ""
                                  }${
                                    touchIso
                                      ? ` · Chạm: ${formatHcmDateTimeFull(touchIso)}`
                                      : ""
                                  }`}
                                >
                                  <span className="inline-flex items-center gap-0.5">
                                    <Clock className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                                    Vào: {formatHcmDateTime(sourceIso)}
                                    {sourceAge ? ` (${sourceAge.shortLabel})` : ""}
                                  </span>
                                  {touchIso ? (
                                    <span>Chạm: {formatHcmDateTime(touchIso)}</span>
                                  ) : item.queue_state === "ASSIGNED" ? (
                                    <span className="font-medium text-amber-700 dark:text-amber-300">
                                      Chưa liên hệ
                                    </span>
                                  ) : null}
                                </p>
                              );
                            })()}

                            {item.last_outcome_code ? (
                              <div>
                                <StatusBadge tone="info" className="text-[10px]">
                                  {formatCrmAttemptOutcomeLabel(item.last_outcome_code)}
                                </StatusBadge>
                              </div>
                            ) : null}

                            <div className="flex flex-wrap items-center gap-1">
                              {item.tags.map((tag) => (
                                <CrmTagBadge
                                  key={tag.tag_id}
                                  tag={tag}
                                  compact
                                  onRemove={
                                    canMutateTags
                                      ? () => void handleToggleRowTag(item, tag.tag_id, false)
                                      : undefined
                                  }
                                />
                              ))}
                              {canMutateTags ? (
                                <CrmTagPickerPopover
                                  tags={activeTags}
                                  selectedTagIds={item.tags.map((t) => t.tag_id)}
                                  currentStage={item.stage}
                                  onToggleTag={(tagId, nextSel) =>
                                    void handleToggleRowTag(item, tagId, nextSel)
                                  }
                                />
                              ) : null}
                            </div>

                            {item.next_action_due_at && item.stage !== "PENDING_INTAKE" ? (
                              <div
                                className={cn(
                                  "rounded-lg px-2 py-1 text-[11px] font-medium",
                                  styles.tabular,
                                  overdue
                                    ? "bg-rose-500/12 text-rose-700 dark:text-rose-200"
                                    : "bg-amber-500/12 text-amber-800 dark:text-amber-200",
                                )}
                              >
                                {overdue ? "Quá hạn: " : "Hẹn: "}
                                {formatHcmDateTime(item.next_action_due_at)}
                              </div>
                            ) : latestApptBadge ? (
                              <div
                                data-testid="crm-kanban-latest-appointment-status"
                                className={cn(
                                  "rounded-lg px-2 py-1 text-[11px] font-medium",
                                  styles.tabular,
                                  latestApptBadge.tone === "completed"
                                    ? "bg-emerald-500/12 text-emerald-800 dark:text-emerald-200"
                                    : latestApptBadge.tone === "no_show"
                                      ? "bg-amber-500/12 text-amber-800 dark:text-amber-200"
                                      : "bg-surface-muted text-muted",
                                )}
                              >
                                {latestApptBadge.prefix}
                                {latestApptBadge.atIso && latestApptBadge.tone !== "cancelled"
                                  ? `: ${formatHcmDateTime(latestApptBadge.atIso)}`
                                  : ""}
                              </div>
                            ) : null}

                            <CrmCycleIntakeStatusBlock
                              intakeStatus={item.intake_status}
                              canRespond={!item.phone_masked || canManageCrm}
                              acknowledging={acknowledgingCycleId === item.care_cycle_id}
                              rechecking={recheckingCycleId === item.care_cycle_id}
                              compact
                              onAcknowledge={() => void handleAcknowledgeMismatch(item)}
                              onDispute={() => handleOpenMismatchDispute(item)}
                              onRecheck={() => void handleRecheckCycleDispute(item)}
                            />

                            <div className={styles.kanbanCardFooter}>
                              <span
                                className="inline-flex min-w-0 items-center gap-1"
                                title={
                                  item.assigned_app_user_id &&
                                  telesaleUserIds.has(item.assigned_app_user_id)
                                    ? "Telesale"
                                    : undefined
                                }
                              >
                                {item.assigned_app_user_id &&
                                telesaleUserIds.has(item.assigned_app_user_id) ? (
                                  <Headset
                                    className="h-3 w-3 shrink-0 text-primary"
                                    aria-hidden="true"
                                  />
                                ) : null}
                                <span className="truncate">
                                  {item.assigned_display_name ?? "Kho Lead chung"}
                                </span>
                              </span>
                              <select
                                aria-label={`Đổi giai đoạn cho ${item.full_name}`}
                                value={item.stage}
                                disabled={!canQuickMoveStage}
                                onChange={(e) =>
                                  void handleStageMove(item, e.target.value as CrmStage)
                                }
                                className={cn(
                                  styles.kanbanStageSelect,
                                  "border px-1.5 py-1 text-[11px] disabled:cursor-not-allowed disabled:opacity-55",
                                )}
                              >
                                {!(CRM_KANBAN_STAGES as readonly string[]).includes(item.stage) ? (
                                  <option value={item.stage}>
                                    {CRM_STAGE_LABELS[item.stage]}
                                  </option>
                                ) : null}
                                {CRM_KANBAN_STAGES.map((st) => (
                                  <option key={st} value={st}>
                                    {CRM_STAGE_LABELS[st]}
                                  </option>
                                ))}
                              </select>
                            </div>

                            {!item.phone_masked ? (
                              <div
                                data-testid="crm-kanban-card-actions"
                                className={styles.kanbanCardActions}
                              >
                                {telHref ? (
                                  <a
                                    href={telHref}
                                    className={buttonClasses({
                                      variant: "primary",
                                      size: "sm",
                                      className: styles.kanbanActionBtn,
                                    })}
                                  >
                                    <Phone className="h-3 w-3" />
                                    <span>Gọi</span>
                                  </a>
                                ) : null}
                                {zaloHref ? (
                                  <a
                                    href={zaloHref}
                                    target="_blank"
                                    rel="noreferrer"
                                    className={buttonClasses({
                                      variant: "outline",
                                      size: "sm",
                                      className: styles.kanbanActionBtn,
                                    })}
                                  >
                                    <ExternalLink className="h-3 w-3" />
                                    <span>Zalo</span>
                                  </a>
                                ) : null}
                                <CrmQuickLogPopover
                                  careCycleId={item.care_cycle_id}
                                  version={item.version}
                                  currentStage={item.stage}
                                  canManageCrm={canManageCrm}
                                  availableTags={activeTags}
                                  selectedTagIds={item.tags.map((t) => t.tag_id)}
                                  triggerClassName={styles.kanbanActionBtn}
                                  onSaved={refreshAll}
                                />
                              </div>
                            ) : null}
                          </article>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        ) : (
          /* Table View (Desktop table + R2.2 mobile card table) */
          <section className={cn(styles.crmPanel, "overflow-hidden")}>
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs r22-card-table">
                <thead>
                  <tr className="border-b border-border">
                    <th className="w-10 px-3 py-3 text-center">
                      <input
                        type="checkbox"
                        checked={allSelected}
                        onChange={toggleSelectAll}
                        aria-label="Chọn tất cả hồ sơ trên trang"
                        className="h-4 w-4 rounded border-border accent-primary"
                      />
                    </th>
                    <th className="px-3 py-3">Ứng viên / SĐT</th>
                    <th className="px-3 py-3">Nguồn & Dự án</th>
                    <th className="px-3 py-3">Giai đoạn & Kết quả</th>
                    <th className="px-3 py-3">Tag chăm sóc</th>
                    <th className="px-3 py-3">Lịch hẹn & Phụ trách</th>
                    <th className="px-3 py-3 text-right">Tác vụ nhanh</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((item) => {
                    const checked = selectedIds.includes(item.care_cycle_id);
                    const overdue =
                      item.queue_state === "ASSIGNED" &&
                      item.stage !== "PENDING_INTAKE" &&
                      isOverdueIso(item.next_action_due_at);
                    const canMutateTags = canActorMutateCycleTags({
                      canManageCrm,
                      queueState: item.queue_state,
                      phoneMasked: item.phone_masked,
                    });
                    const telHref = !item.phone_masked
                      ? toTelHref(item.primary_phone)
                      : null;
                    const zaloHref = !item.phone_masked
                      ? toZaloHref(item.primary_phone)
                      : null;
                    const originBadge = getOffboardingOriginBadge(
                      item.offboarding_origin_kind,
                      item.offboarding_partner_name,
                    );
                    const adsSummary = formatCrmAdsSummary({
                      entryType: item.latest_entry_type,
                      fbCampaignName: item.latest_fb_campaign_name,
                      adName: item.latest_ad_name,
                      adId: item.latest_ad_id,
                    });
                    const latestApptBadge =
                      !item.next_action_due_at && item.stage !== "PENDING_INTAKE"
                        ? formatLatestAppointmentBadge(item)
                        : null;

                    return (
                      <tr
                        key={item.care_cycle_id}
                        className="border-b border-border last:border-b-0"
                      >
                        <td className="px-3 py-3 text-center">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleSelectRow(item.care_cycle_id)}
                            aria-label={`Chọn ${item.full_name}`}
                            className="h-4 w-4 rounded border-border accent-primary"
                          />
                        </td>

                        <td data-card-header="true" className="px-3 py-3 align-top">
                          <div className="space-y-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => {
                                  setDrawerFocusConvert(null);
                                  setDrawerCycleId(item.care_cycle_id);
                                }}
                                className="text-sm font-semibold text-[var(--navy)] hover:text-primary hover:underline text-left"
                              >
                                {item.full_name}
                              </button>
                              {item.worker_code ? (
                                <StatusBadge tone="success">
                                  <UserCheck className="h-3 w-3" />
                                  <span>{item.worker_code}</span>
                                </StatusBadge>
                              ) : null}
                              {item.stop_care_proposed_at ? (
                                <StatusBadge
                                  tone="warning"
                                  dot
                                  dataTestId="crm-leads-stop-care-proposed-badge"
                                  className="border-orange-500/40 bg-orange-500/15 text-orange-800 dark:text-orange-200"
                                >
                                  Đề xuất ngừng chăm sóc
                                </StatusBadge>
                              ) : null}
                              {item.reapplied_after_dnc ? (
                                <StatusBadge tone="danger">Khách chủ động ứng tuyển lại</StatusBadge>
                              ) : null}
                              {item.has_new_inbound_touch ? (
                                <StatusBadge tone="primary">Mới tương tác</StatusBadge>
                              ) : null}
                            </div>

                            <div className="flex flex-wrap items-center gap-2">
                              <span
                                className={cn(
                                  "font-semibold text-foreground",
                                  styles.tabular,
                                )}
                              >
                                {item.primary_phone ?? "Chưa có SĐT"}
                              </span>
                              {!item.phone_masked && item.primary_phone ? (
                                <button
                                  type="button"
                                  onClick={() => void handleCopyPhone(item.primary_phone!)}
                                  className="inline-flex items-center gap-1 rounded-full border border-border bg-surface px-2 py-0.5 text-[11px] text-muted hover:border-primary hover:text-primary"
                                  aria-label={`Sao chép số ${item.full_name}`}
                                >
                                  <Copy className="h-3 w-3" />
                                  <span>Sao chép</span>
                                </button>
                              ) : null}
                            </div>
                          </div>
                        </td>

                        <td data-label="Nguồn & Dự án" className="px-3 py-3 align-top">
                          <div className="space-y-1">
                            <div className="flex flex-wrap items-center gap-1">
                              {item.latest_source_channel ? (
                                <StatusBadge tone="neutral">
                                  {CRM_SOURCE_LABELS[item.latest_source_channel]}
                                </StatusBadge>
                              ) : (
                                <span className="text-muted">—</span>
                              )}
                              {item.source_channel_name || item.source_branch_name ? (
                                <StatusBadge
                                  tone="info"
                                  dataTestId="crm-leads-source-fanpage-badge"
                                >
                                  {[item.source_channel_name, item.source_branch_name]
                                    .filter(Boolean)
                                    .join(" · ")}
                                </StatusBadge>
                              ) : null}
                              {item.unconfigured_facebook_page ? (
                                <StatusBadge tone="warning">
                                  Page chưa gắn CN ({item.source_external_account_id})
                                </StatusBadge>
                              ) : null}
                              {adsSummary?.entryTypeLabel &&
                              item.latest_entry_type !== "ORGANIC_INBOX" ? (
                                <StatusBadge
                                  tone="primary"
                                  dataTestId="crm-leads-entry-type-badge"
                                >
                                  {adsSummary.entryTypeLabel}
                                </StatusBadge>
                              ) : null}
                              {originBadge ? (
                                <StatusBadge tone={originBadge.tone}>
                                  {originBadge.label}
                                </StatusBadge>
                              ) : null}
                              {item.assignment_origin === "PRIORITY_OFFBOARDING_VENDOR_PM" ? (
                                <StatusBadge
                                  tone="info"
                                  dataTestId="crm-leads-vendor-pm-origin-badge"
                                >
                                  {formatCrmAssignmentOriginLabel(item.assignment_origin)}
                                </StatusBadge>
                              ) : null}
                            </div>
                            {originBadge?.detail ? (
                              <p
                                title={originBadge.detail}
                                className="text-[11px] text-muted truncate max-w-[14rem]"
                              >
                                {originBadge.detail}
                              </p>
                            ) : null}
                            {adsSummary?.headline ? (
                              <p
                                title={`Quảng cáo: ${adsSummary.headline}`}
                                data-testid="crm-leads-ads-headline"
                                className="text-[11px] font-medium text-primary truncate max-w-[15rem]"
                              >
                                Quảng cáo: {adsSummary.headline}
                              </p>
                            ) : null}
                            {item.offboarding_last_project_name ||
                            item.offboarding_last_off_date ? (
                              (() => {
                                const offLabel = [
                                  item.offboarding_last_project_name
                                    ? `Dự án gần nhất: ${item.offboarding_last_project_name}`
                                    : "NLĐ nghỉ việc",
                                  item.offboarding_last_off_date
                                    ? `Nghỉ ${formatHcmDateOnly(item.offboarding_last_off_date)}${
                                        item.days_since_off !== null &&
                                        item.days_since_off !== undefined
                                          ? ` (${item.days_since_off} ngày)`
                                          : ""
                                      }`
                                    : null,
                                ]
                                  .filter(Boolean)
                                  .join(" · ");
                                return (
                                  <p
                                    title={offLabel}
                                    data-testid="crm-leads-table-offboarding-project"
                                    className={cn(
                                      "text-xs font-medium text-foreground",
                                      styles.tabular,
                                    )}
                                  >
                                    {offLabel}
                                  </p>
                                );
                              })()
                            ) : null}
                            {item.target_project_name ||
                            item.target_industrial_park_name ? (
                              <p
                                className={cn(
                                  "text-xs",
                                  item.offboarding_last_project_name ||
                                    item.offboarding_last_off_date
                                    ? "text-muted"
                                    : "text-foreground",
                                )}
                              >
                                {item.offboarding_last_project_name ||
                                item.offboarding_last_off_date
                                  ? "Mục tiêu: "
                                  : ""}
                                {item.target_project_name ??
                                  item.target_industrial_park_name}
                              </p>
                            ) : !item.offboarding_last_project_name &&
                              !item.offboarding_last_off_date ? (
                              <p className="text-xs text-foreground">
                                Chưa chọn dự án
                              </p>
                            ) : null}
                            {(() => {
                              const sourceIso = item.latest_source_at ?? item.created_at;
                              const sourceAge = formatHcmRelativeAge(sourceIso);
                              return sourceIso ? (
                                <p
                                  data-testid="crm-leads-source-time"
                                  title={`Vào kho: ${formatHcmDateTimeFull(sourceIso)}`}
                                  className={cn(
                                    "inline-flex items-center gap-1 text-[11px] text-muted",
                                    styles.tabular,
                                  )}
                                >
                                  <Clock className="h-3 w-3 shrink-0" aria-hidden="true" />
                                  <span>
                                    Vào kho: {formatHcmDateTime(sourceIso)}
                                    {sourceAge ? ` (${sourceAge.label})` : ""}
                                  </span>
                                </p>
                              ) : null;
                            })()}
                            {item.last_reclaim_reason ||
                            item.reclaimed_to_pool_count > 0 ? (
                              <p
                                data-testid="crm-leads-reclaim-context"
                                className="rounded-md border border-amber-500/30 bg-amber-500/10 px-2 py-1 text-[11px] leading-snug text-amber-900 dark:text-amber-200"
                              >
                                {item.previous_assigned_display_name
                                  ? `Chuyển từ ${item.previous_assigned_display_name}: `
                                  : "Thu hồi về Kho chung: "}
                                {formatReclaimReasonLabel(item.last_reclaim_reason) ??
                                  `Đã thu hồi ${item.reclaimed_to_pool_count} lần`}
                              </p>
                            ) : null}
                          </div>
                        </td>

                        <td data-label="Giai đoạn & Kết quả" className="px-3 py-3 align-top">
                          <div className="space-y-1.5">
                            <StatusBadge
                              tone={
                                item.stage === "CONVERTED"
                                  ? "success"
                                  : item.stage === "PENDING_INTAKE"
                                    ? "warning"
                                    : item.stage === "CLOSED_NO_CONVERT"
                                      ? "danger"
                                      : item.stage === "INTERVIEW_SCHEDULED"
                                        ? "primary"
                                        : "info"
                              }
                            >
                              {CRM_STAGE_LABELS[item.stage]}
                            </StatusBadge>
                            {item.last_outcome_code ? (
                              <p className="text-[11px] text-muted">
                                {formatCrmAttemptOutcomeLabel(item.last_outcome_code)}
                              </p>
                            ) : null}
                            {item.stage === "PENDING_INTAKE" ||
                            item.intake_status?.conversion_status === "PENDING_RECONCILE" ? (
                              <div className="max-w-[20rem]">
                                <CrmCycleIntakeStatusBlock
                                  intakeStatus={item.intake_status}
                                  canRespond={!item.phone_masked || canManageCrm}
                                  acknowledging={acknowledgingCycleId === item.care_cycle_id}
                                  rechecking={recheckingCycleId === item.care_cycle_id}
                                  compact
                                  onAcknowledge={() => void handleAcknowledgeMismatch(item)}
                                  onDispute={() => handleOpenMismatchDispute(item)}
                                  onRecheck={() => void handleRecheckCycleDispute(item)}
                                />
                              </div>
                            ) : null}
                          </div>
                        </td>

                        <td data-label="Tag chăm sóc" className="px-3 py-3 align-top">
                          <div className="flex flex-wrap items-center gap-1 max-w-[16rem]">
                            {item.tags.map((tag) => (
                              <CrmTagBadge
                                key={tag.tag_id}
                                tag={tag}
                                compact
                                onRemove={
                                  canMutateTags
                                    ? () => void handleToggleRowTag(item, tag.tag_id, false)
                                    : undefined
                                }
                              />
                            ))}
                            {canMutateTags ? (
                              <CrmTagPickerPopover
                                tags={activeTags}
                                selectedTagIds={item.tags.map((t) => t.tag_id)}
                                currentStage={item.stage}
                                onToggleTag={(tagId, nextSel) =>
                                  void handleToggleRowTag(item, tagId, nextSel)
                                }
                              />
                            ) : item.tags.length === 0 ? (
                              <span className="text-[11px] text-muted">—</span>
                            ) : null}
                          </div>
                        </td>

                        <td data-label="Lịch hẹn & Phụ trách" className="px-3 py-3 align-top">
                          <div className="space-y-1">
                            <p
                              className="inline-flex items-center gap-1 font-medium text-foreground"
                              title={
                                item.assigned_app_user_id &&
                                telesaleUserIds.has(item.assigned_app_user_id)
                                  ? "Telesale"
                                  : undefined
                              }
                            >
                              {item.assigned_app_user_id &&
                              telesaleUserIds.has(item.assigned_app_user_id) ? (
                                <Headset
                                  className="h-3.5 w-3.5 shrink-0 text-primary"
                                  aria-hidden="true"
                                />
                              ) : null}
                              <span>
                                {item.assigned_display_name ?? "Kho Lead chung"}
                              </span>
                            </p>
                            {item.next_action_due_at && item.stage !== "PENDING_INTAKE" ? (
                              <p
                                className={cn(
                                  "text-[11px] font-medium",
                                  styles.tabular,
                                  overdue
                                    ? "text-rose-600 dark:text-rose-300"
                                    : "text-amber-700 dark:text-amber-300",
                                )}
                              >
                                {overdue ? "Quá hạn: " : "Hẹn: "}
                                {formatHcmDateTime(item.next_action_due_at)}
                              </p>
                            ) : item.stage === "PENDING_INTAKE" ? (
                              <p className="text-[11px] text-muted">Chờ dự án tiếp nhận</p>
                            ) : latestApptBadge ? (
                              <p
                                data-testid="crm-table-latest-appointment-status"
                                className={cn(
                                  "text-[11px] font-medium",
                                  styles.tabular,
                                  latestApptBadge.tone === "completed"
                                    ? "text-emerald-700 dark:text-emerald-300"
                                    : latestApptBadge.tone === "no_show"
                                      ? "text-amber-700 dark:text-amber-300"
                                      : "text-muted",
                                )}
                              >
                                {latestApptBadge.prefix}
                                {latestApptBadge.atIso && latestApptBadge.tone !== "cancelled"
                                  ? `: ${formatHcmDateTime(latestApptBadge.atIso)}`
                                  : ""}
                              </p>
                            ) : (
                              <p className="text-[11px] text-muted">Chưa đặt lịch</p>
                            )}
                            {(() => {
                              const touchIso =
                                item.last_attempt_at ?? item.last_meaningful_touch_at;
                              return (
                                <div
                                  data-testid="crm-leads-activity-times"
                                  className={cn(
                                    "space-y-0.5 text-[11px] text-muted",
                                    styles.tabular,
                                  )}
                                >
                                  {item.assigned_at ? (
                                    <p title={`Giao lúc: ${formatHcmDateTimeFull(item.assigned_at)}`}>
                                      Giao: {formatHcmDateTime(item.assigned_at)}
                                    </p>
                                  ) : null}
                                  {touchIso ? (
                                    <p title={`Tương tác gần nhất: ${formatHcmDateTimeFull(touchIso)}`}>
                                      Chạm: {formatHcmDateTime(touchIso)}
                                    </p>
                                  ) : item.queue_state === "ASSIGNED" ? (
                                    <p className="font-medium text-amber-700 dark:text-amber-300">
                                      Chưa liên hệ
                                    </p>
                                  ) : null}
                                </div>
                              );
                            })()}
                          </div>
                        </td>

                        <td data-card-actions="true" className="px-3 py-3 align-top text-right">
                          <div className="flex flex-wrap items-center justify-end gap-1.5">
                            {!item.phone_masked ? (
                              <>
                                {telHref ? (
                                  <a
                                    href={telHref}
                                    className={buttonClasses({ variant: "primary", size: "sm" })}
                                  >
                                    <Phone className="h-3.5 w-3.5" />
                                    <span>Gọi</span>
                                  </a>
                                ) : null}
                                {zaloHref ? (
                                  <a
                                    href={zaloHref}
                                    target="_blank"
                                    rel="noreferrer"
                                    className={buttonClasses({ variant: "outline", size: "sm" })}
                                  >
                                    <ExternalLink className="h-3.5 w-3.5" />
                                    <span>Mở Zalo</span>
                                  </a>
                                ) : null}
                                <CrmQuickLogPopover
                                  careCycleId={item.care_cycle_id}
                                  version={item.version}
                                  currentStage={item.stage}
                                  canManageCrm={canManageCrm}
                                  availableTags={activeTags}
                                  selectedTagIds={item.tags.map((t) => t.tag_id)}
                                  onSaved={refreshAll}
                                />
                              </>
                            ) : null}
                            <Button
                              type="button"
                              variant="secondary"
                              size="sm"
                              onClick={() => {
                                setDrawerFocusConvert(null);
                                setDrawerCycleId(item.care_cycle_id);
                              }}
                            >
                              <span>360°</span>
                            </Button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {pagination.total_pages > 1 ? (
              <div className="px-4 pb-3">
                <OffsetPager
                  page={pagination.page}
                  pageCount={pagination.total_pages}
                  total={pagination.total_count}
                  disabled={loading}
                  onPageChange={(nextPage) => setPage(nextPage)}
                />
              </div>
            ) : null}
          </section>
        )}
      </div>

      <CrmLeadDrawer
        careCycleId={drawerCycleId}
        orderedIds={orderedIds}
        catalogs={catalogs}
        access={crmAccess}
        initialFocusSection={drawerFocusConvert}
        onClose={() => {
          setDrawerCycleId(null);
          setDrawerFocusConvert(null);
          clearTransientDeepLinkParams(["open_cycle_id"]);
        }}
        onSelectCycleId={(nextId) => {
          setDrawerFocusConvert(null);
          setDrawerCycleId(nextId);
        }}
        onMutated={refreshAll}
      />

      <CrmNewLeadDrawer
        open={newLeadOpen}
        catalogs={catalogs}
        onClose={() => setNewLeadOpen(false)}
        onCreated={(newCycleId) => {
          refreshAll();
          if (newCycleId) {
            setDrawerFocusConvert(null);
            setDrawerCycleId(newCycleId);
          }
        }}
      />

      <CrmDisputeDialog
        open={disputeOpen}
        onOpenChange={(nextOpen) => {
          setDisputeOpen(nextOpen);
          if (!nextOpen) {
            setHighlightedDisputeId(null);
            clearTransientDeepLinkParams(["open_dispute", "dispute_id"]);
          }
        }}
        initialPhone={disputeContext.phone}
        initialCareCycleId={disputeContext.careCycleId}
        initialCandidateName={disputeContext.candidateName}
        initialEntryId={disputeContext.entryId}
        highlightDisputeId={highlightedDisputeId}
        onOpenCareCycle={(targetCycleId) => {
          setDrawerFocusConvert(null);
          setDrawerCycleId(targetCycleId);
        }}
        onSettled={(settledCycleId) => {
          setItems((prev) =>
            prev.filter((row) => row.care_cycle_id !== settledCycleId),
          );
          if (drawerCycleId === settledCycleId) {
            setDrawerCycleId(null);
          }
        }}
        onSubmitted={refreshAll}
      />
    </PageShell>
  );
}
