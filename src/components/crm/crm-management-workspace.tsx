"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  ExternalLink,
  Megaphone,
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
  X,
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
  formatCrmAttemptOutcomeLabel,
  type CrmAccess,
  type CrmAnalyticsSummary,
  type CrmAssignPoolBucket,
  type CrmAttributionDisputeDecision,
  type CrmAttributionDisputeFilterStatus,
  type CrmAttributionDisputeItem,
  type CrmAttributionDisputeListResponse,
  type CrmCampaignItem,
  type CrmCareCycleItem,
  type CrmCatalogs,
  type CrmPagination,
  type CrmPolicyAndPresets,
  type CrmPolicySettings,
  type CrmPoolBucket,
  type CrmReconcileItem,
  type CrmReconcileStatus,
  type CrmResolveAttributionDisputeResult,
  type CrmSourceChannel,
  type CrmStage,
  type CrmTag,
  type CrmTagColorKey,
} from "@/lib/crm/crm-contract";
import {
  crmApiFetch,
  crmJsonRequest,
  formatHcmDateOnly,
  formatHcmDateTime,
  getOffboardingOriginBadge,
  newIdempotencyKey,
} from "./crm-client-helpers";
import { disputeStatusBadge } from "./crm-dispute-dialog";
import styles from "./crm-management.module.css";
import {
  crmInboxErrorMessage,
  formatDurationVi,
  type CrmChannelAccountItem,
  type CrmChannelKind,
  type CrmOmnichannelAnalytics,
} from "./crm-inbox-workspace";
import {
  toLocalDatetimeInputValue,
  vnLocalDatetimeToIso,
} from "./crm-quick-log-popover";
import type { CrmPageAccessProp } from "./crm-re-engagement-workspace";
import { CRM_TAG_COLOR_OPTIONS, CrmTagBadge } from "./crm-tag-badge";

export type CrmManagementTab =
  | "queue"
  | "campaigns"
  | "reconcile"
  | "weights"
  | "settings"
  | "analytics";

export type CrmPhase4PolicyFields = {
  auto_assign_offboarding_to_recruiter: boolean;
  recruiter_offboarding_priority_days: number;
  auto_assign_web_lead_to_pm: boolean;
  web_lead_pm_priority_days: number;
  auto_weighted_dispatch_enabled: boolean;
};

export type CrmDispatchWeightItem = {
  app_user_id: string;
  employee_code: string | null;
  display_name: string;
  department_name: string | null;
  allocation_weight: number;
  auto_dispatch_enabled: boolean;
  max_open_assigned: number | null;
  weight_source: string;
  note: string | null;
  version: number;
  open_assigned_count: number;
  overdue_open_count: number;
  assigned_last_7d_count: number;
  converted_last_7d_count: number;
};

export type CrmDispatchWeightsPayload = {
  items: CrmDispatchWeightItem[];
  can_edit_weights: boolean;
  auto_weighted_dispatch_enabled: boolean;
};

type WeightRowDraft = {
  allocation_weight: string;
  auto_dispatch_enabled: boolean;
  max_open_assigned: string;
};

function buildWeightDraftMap(
  items: readonly CrmDispatchWeightItem[],
): Record<string, WeightRowDraft> {
  const next: Record<string, WeightRowDraft> = {};
  for (const item of items) {
    next[item.app_user_id] = {
      allocation_weight: String(item.allocation_weight),
      auto_dispatch_enabled: item.auto_dispatch_enabled,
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

export function resolveManagementVisibleTabs(
  access: Pick<CrmPageAccessProp, "canManageCrm" | "canViewBodAnalytics">,
): ReadonlyArray<{ key: CrmManagementTab; label: string }> {
  if (!access.canManageCrm) {
    return [
      { key: "analytics", label: "Báo cáo Phễu & Hiệu suất 0-PII" },
      { key: "weights", label: "Trọng số chia Lead" },
    ];
  }
  const list: Array<{ key: CrmManagementTab; label: string }> = [
    { key: "queue", label: "Kho chờ & Điều phối" },
    { key: "campaigns", label: "Chiến dịch" },
    { key: "reconcile", label: "Đối soát & Khiếu nại" },
    { key: "weights", label: "Trọng số chia Lead" },
    { key: "settings", label: "Tag màu & Chính sách" },
  ];
  if (access.canViewBodAnalytics) {
    list.push({ key: "analytics", label: "Báo cáo Phễu & Hiệu suất 0-PII" });
  }
  return list;
}

export type ManagementQueueMode = "QUEUED_GENERAL" | "QUEUED_VENDOR" | "ASSIGNED";

type PoolCounts = {
  general_queued: number;
  vendor_offboarding_queued: number;
};

type LeadsListPayload = {
  items: CrmCareCycleItem[];
  pagination: CrmPagination;
  pool_counts?: PoolCounts;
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
};

const SOURCE_CHANNEL_LABELS: Readonly<Record<CrmSourceChannel, string>> = {
  MANUAL: "Nhập tay",
  WEB_PORTAL: "Web hrpartner.vn",
  ZALO_OA: "Zalo OA",
  FACEBOOK: "Facebook",
  OFFBOARDING: "NLĐ cũ OFF",
  OTHER: "Nguồn khác",
};

const STAGE_LABELS: Readonly<Record<CrmStage, string>> = {
  NEW: "Mới tiếp nhận",
  CONTACTING: "Đang chăm sóc",
  INTERVIEW_SCHEDULED: "Hẹn phỏng vấn",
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

const QUEUE_PAGE_SIZE = 20;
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
      label: "Lỗi gia hạn token",
      detail: ch.last_refresh_error,
    };
  }
  if (ch.has_access_token !== true) {
    return {
      tone: "warning",
      label: "Chưa cấu hình token",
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
          label: "Token đã hết hạn",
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
        label: `Token tốt (còn ~${hoursLeft}h)`,
        detail: `Hạn: ${formatHcmDateTime(ch.token_expires_at)}`,
      };
    }
  }
  return {
    tone: "success",
    label: "Đã lưu token mã hóa",
    detail: null,
  };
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
      aria-label="Hiệu suất Đa kênh (0-PII)"
      data-testid="crm-omnichannel-analytics-strip"
      className="space-y-2.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="inline-flex items-center gap-2 text-sm font-bold text-[var(--navy)]">
          <MessageSquare className="h-4 w-4 text-primary" aria-hidden="true" />
          <span>Hiệu suất Đa kênh (0-PII)</span>
        </h3>
        <span className="text-xs text-muted">
          Zalo OA &amp; Facebook Fanpage · Tổng hợp không chứa PII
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
          <span className={styles.kpiLabel}>Trễ SLA &gt; 10 phút</span>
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
  initialQueueMode = "QUEUED_GENERAL",
  initialPoolCounts,
  initialWeightsData,
  initialPolicyData,
  initialFullAccess,
  initialQueueItems,
  initialCampaigns,
  initialDisputes,
}: {
  access: CrmPageAccessProp;
  initialTab: CrmManagementTab;
  initialQueueMode?: ManagementQueueMode;
  initialPoolCounts?: PoolCounts | null;
  initialWeightsData?: CrmDispatchWeightsPayload | null;
  initialPolicyData?: (CrmPolicySettings & Partial<CrmPhase4PolicyFields>) | null;
  initialFullAccess?: CrmAccess | null;
  initialQueueItems?: CrmCareCycleItem[];
  initialCampaigns?: CrmCampaignItem[];
  initialDisputes?: CrmAttributionDisputeItem[];
}) {
  const notify = useNotify();
  const router = useRouter();
  const pathname = usePathname();

  const isBodOnly = !access.canManageCrm;

  const visibleTabs = useMemo(
    () => resolveManagementVisibleTabs(access),
    [access],
  );

  const [activeTab, setActiveTab] = useState<CrmManagementTab>(
    isBodOnly
      ? initialTab === "weights"
        ? "weights"
        : "analytics"
      : initialTab,
  );
  const [catalogs, setCatalogs] = useState<CrmCatalogs | null>(null);
  const [fullAccess, setFullAccess] = useState<CrmAccess | null>(
    initialFullAccess ?? null,
  );

  const skipInitialWeightsFetchRef = useRef(initialWeightsData !== undefined);
  const skipInitialPolicyFetchRef = useRef(initialPolicyData !== undefined);
  const skipInitialQueueFetchRef = useRef(initialQueueItems !== undefined);
  const skipInitialCampaignsFetchRef = useRef(initialCampaigns !== undefined);
  const skipInitialDisputesFetchRef = useRef(initialDisputes !== undefined);

  // Load 0-PII catalogs always; ONLY load /api/crm/access when access.canManageCrm is true.
  const refreshCatalogs = useCallback(async () => {
    const res = await crmApiFetch<CrmCatalogs>("/api/crm/catalogs");
    if (res.ok) setCatalogs(res.data);
  }, []);

  useEffect(() => {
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

      const [catRes, accRes] = await Promise.all([
        crmApiFetch<CrmCatalogs>("/api/crm/catalogs"),
        initialFullAccess !== undefined
          ? Promise.resolve(null)
          : crmApiFetch<CrmAccess>("/api/crm/access"),
      ]);
      if (cancelled) return;
      if (catRes.ok) setCatalogs(catRes.data);
      if (accRes && accRes.ok) setFullAccess(accRes.data);
    }
    void bootShared();
    return () => {
      cancelled = true;
    };
  }, [initialFullAccess, isBodOnly]);

  const handleSelectTab = (nextTab: CrmManagementTab) => {
    if (isBodOnly && nextTab !== "analytics" && nextTab !== "weights") return;
    setActiveTab(nextTab);
    router.replace(`${pathname}?tab=${nextTab}`, { scroll: false });
  };

  // =========================================================================
  // TAB 1: Kho chờ & Điều phối (Manager/Admin only)
  // =========================================================================
  const [queueMode, setQueueMode] = useState<ManagementQueueMode>(initialQueueMode);
  const [poolCounts, setPoolCounts] = useState<PoolCounts | null>(
    initialPoolCounts ?? null,
  );
  const [queueAssigneeFilter, setQueueAssigneeFilter] = useState("");
  const [queueSearch, setQueueSearch] = useState("");
  const [queueAppliedSearch, setQueueAppliedSearch] = useState("");
  const [queuePage, setQueuePage] = useState(1);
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
  const [selectedCycleIds, setSelectedCycleIds] = useState<string[]>([]);
  const [assignTargetUserId, setAssignTargetUserId] = useState("");
  const [assignBusy, setAssignBusy] = useState(false);

  // Campaigns
  const [campaigns, setCampaigns] = useState<CrmCampaignItem[]>(
    initialCampaigns ?? [],
  );
  const [campaignsLoaded, setCampaignsLoaded] = useState(
    initialCampaigns !== undefined,
  );
  const [campaignsLoading, setCampaignsLoading] = useState(false);
  const [campaignsError, setCampaignsError] = useState<string | null>(null);
  const [campaignSearch, setCampaignSearch] = useState("");
  const [campaignDialogOpen, setCampaignDialogOpen] = useState(false);
  const [editingCampaign, setEditingCampaign] = useState<CrmCampaignItem | null>(null);
  const [campCode, setCampCode] = useState("");
  const [campName, setCampName] = useState("");
  const [campChannelHint, setCampChannelHint] = useState<CrmSourceChannel | "">("");
  const [campProjectId, setCampProjectId] = useState("");
  const [campParkId, setCampParkId] = useState("");
  const [campManagerId, setCampManagerId] = useState("");
  const [campActive, setCampActive] = useState(true);
  const [campBusy, setCampBusy] = useState(false);

  const loadQueue = useCallback(
    async (
      mode: ManagementQueueMode,
      assigneeId: string,
      searchText: string,
      targetPage: number,
    ) => {
      if (isBodOnly) return;
      setQueueLoading(true);
      setQueueError(null);
      const params = new URLSearchParams();
      params.set("queue_state", mode === "ASSIGNED" ? "ASSIGNED" : "QUEUED");
      const poolBucket: CrmPoolBucket =
        mode === "QUEUED_GENERAL"
          ? "GENERAL"
          : mode === "QUEUED_VENDOR"
            ? "VENDOR_OFFBOARDING"
            : "ALL";
      params.set("pool_bucket", poolBucket);
      if (mode === "ASSIGNED" && assigneeId) {
        params.set("assigned_app_user_id", assigneeId);
      }
      if (searchText.trim()) {
        params.set("search", searchText.trim());
      }
      params.set("page", String(targetPage));
      params.set("page_size", String(QUEUE_PAGE_SIZE));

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
    },
    [isBodOnly],
  );

  const loadCampaigns = useCallback(async () => {
    if (isBodOnly) return;
    setCampaignsLoading(true);
    setCampaignsError(null);
    const res = await crmApiFetch<{ items: CrmCampaignItem[] }>(
      "/api/crm/campaigns?include_inactive=true",
    );
    setCampaignsLoading(false);
    if (!res.ok) {
      setCampaignsError(res.message);
      return;
    }
    setCampaigns(res.data.items);
    setCampaignsLoaded(true);
  }, [isBodOnly]);

  useEffect(() => {
    if (isBodOnly || initialCampaigns !== undefined || initialTab === "campaigns") {
      return;
    }
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) void loadCampaigns();
    });
    return () => {
      cancelled = true;
    };
  }, [initialCampaigns, initialTab, isBodOnly, loadCampaigns]);

  useEffect(() => {
    if (isBodOnly || activeTab !== "campaigns") return;
    if (skipInitialCampaignsFetchRef.current) {
      skipInitialCampaignsFetchRef.current = false;
      return;
    }
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) void loadCampaigns();
    });
    return () => {
      cancelled = true;
    };
  }, [activeTab, isBodOnly, loadCampaigns]);

  useEffect(() => {
    if (isBodOnly || activeTab !== "queue") return;
    if (skipInitialQueueFetchRef.current) {
      skipInitialQueueFetchRef.current = false;
      return;
    }
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      void loadQueue(queueMode, queueAssigneeFilter, queueAppliedSearch, queuePage);
    });
    return () => {
      cancelled = true;
    };
  }, [
    activeTab,
    isBodOnly,
    loadQueue,
    queueAppliedSearch,
    queueAssigneeFilter,
    queueMode,
    queuePage,
  ]);

  const activeCampaignCount = campaignsLoaded
    ? campaigns.filter((c) => c.active).length
    : (catalogs?.active_campaigns?.length ?? 0);

  const filteredCampaigns = useMemo(() => {
    const q = campaignSearch.trim().toLocaleLowerCase("vi");
    if (!q) return campaigns;
    return campaigns.filter(
      (camp) =>
        camp.code.toLocaleLowerCase("vi").includes(q) ||
        camp.name.toLocaleLowerCase("vi").includes(q) ||
        (camp.target_project_name ?? "").toLocaleLowerCase("vi").includes(q) ||
        (camp.target_industrial_park_name ?? "").toLocaleLowerCase("vi").includes(q),
    );
  }, [campaignSearch, campaigns]);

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
      notify.warning({ title: "Vui lòng chọn nhân sự MKT phụ trách." });
      return;
    }
    const action = queueMode === "ASSIGNED" ? "REASSIGN" : "ASSIGN";
    const poolBucket: CrmAssignPoolBucket =
      queueMode === "QUEUED_VENDOR" ? "VENDOR_OFFBOARDING" : "GENERAL";
    setAssignBusy(true);
    const res = await crmJsonRequest<AssignMutationPayload>("/api/crm/leads/assign", {
      method: "POST",
      idempotencyKey: newIdempotencyKey("assign"),
      body: {
        action,
        care_cycle_ids: selectedCycleIds,
        target_app_user_id: assignTargetUserId,
        ...(action === "ASSIGN" ? { pool_bucket: poolBucket } : {}),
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
          ? `Đã giao ${res.data.affected_count} Lead cho nhân sự phụ trách`
          : `Đã chuyển phụ trách ${res.data.affected_count} Lead`,
      description:
        res.data.skipped_cycle_ids.length > 0
          ? `${res.data.skipped_cycle_ids.length} Lead bỏ qua do trạng thái không còn phù hợp.`
          : undefined,
    });
    await loadQueue(queueMode, queueAssigneeFilter, queueAppliedSearch, queuePage);
  };

  const handleReclaimExpired = async () => {
    setAssignBusy(true);
    const res = await crmJsonRequest<AssignMutationPayload>("/api/crm/leads/assign", {
      method: "POST",
      idempotencyKey: newIdempotencyKey("reclaim"),
      body: {
        action: "RECLAIM_EXPIRED",
      },
    });
    setAssignBusy(false);
    if (!res.ok) {
      notify.error({ title: res.message });
      return;
    }
    if (res.data.affected_count > 0) {
      notify.success({
        title: `Đã thu hồi ${res.data.affected_count} đầu việc quá hạn về Kho chờ`,
      });
      await loadQueue(queueMode, queueAssigneeFilter, queueAppliedSearch, queuePage);
    } else {
      notify.info({
        title: "Không có đầu việc nào quá hạn cần thu hồi lúc này.",
      });
    }
  };

  const handleAutoDispatchWeighted = async () => {
    if (queueMode === "QUEUED_VENDOR") return;
    setAssignBusy(true);
    const key = newIdempotencyKey("autodispatch");
    const targetIds =
      queueMode === "QUEUED_GENERAL" && selectedCycleIds.length > 0
        ? selectedCycleIds
        : undefined;
    const res = await crmJsonRequest<AssignMutationPayload>("/api/crm/leads/assign", {
      method: "POST",
      idempotencyKey: key,
      body: {
        action: "AUTO_DISPATCH_WEIGHTED",
        care_cycle_ids: targetIds,
        claim_count: 50,
        idempotency_key: key,
      },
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
        title: `Đã chia tự động ${dispatchedCount} Lead theo Trọng số`,
        description:
          skippedCount > 0
            ? `${skippedCount} Lead bỏ qua (chạm giới hạn đang mở hoặc không có nhân sự khả dụng).`
            : undefined,
      });
      await loadQueue(queueMode, queueAssigneeFilter, queueAppliedSearch, queuePage);
    } else {
      notify.info({
        title: "Chưa chia thêm được Lead nào theo Trọng số",
        description:
          skippedCount > 0
            ? `${skippedCount} Lead bỏ qua do nhân sự đã đủ hạn mức, tắt nhận tự động hoặc là người vừa trả Lead.`
            : "Kho chờ hiện không có Lead phù hợp để chia tự động.",
      });
    }
  };

  // =========================================================================
  // TAB 2.5: Trọng số chia Lead (0-PII — BoD/Admin chỉnh sửa, Manager chỉ xem)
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
    setWeightsData(res.data);
    setWeightDrafts(buildWeightDraftMap(res.data.items));
  }, []);

  useEffect(() => {
    if (activeTab !== "weights") return;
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
  }, [activeTab, loadWeights]);

  const canEditWeights = weightsData?.can_edit_weights === true;

  const filteredWeightItems = useMemo(() => {
    const list = weightsData?.items ?? [];
    const q = weightsSearch.trim().toLocaleLowerCase("vi");
    if (!q) return list;
    return list.filter(
      (item) =>
        item.display_name.toLocaleLowerCase("vi").includes(q) ||
        (item.employee_code ?? "").toLocaleLowerCase("vi").includes(q) ||
        (item.department_name ?? "").toLocaleLowerCase("vi").includes(q),
    );
  }, [weightsData, weightsSearch]);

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
      title: `Đã lưu trọng số chia Lead cho ${item.display_name}`,
    });
    await loadWeights();
  };

  const openCampaignModal = (camp: CrmCampaignItem | null) => {
    setEditingCampaign(camp);
    setCampCode(camp?.code ?? "");
    setCampName(camp?.name ?? "");
    setCampChannelHint(camp?.channel_hint ?? "");
    setCampProjectId(camp?.target_project_id ?? "");
    setCampParkId(camp?.target_industrial_park_id ?? "");
    setCampManagerId(camp?.manager_app_user_id ?? "");
    setCampActive(camp ? camp.active : true);
    setCampaignDialogOpen(true);
  };

  const handleSaveCampaign = async (event: React.FormEvent) => {
    event.preventDefault();
    setCampBusy(true);
    const res = await crmJsonRequest<CrmCampaignItem>("/api/crm/campaigns", {
      method: "POST",
      idempotencyKey: newIdempotencyKey("camp"),
      body: {
        campaign_id: editingCampaign?.campaign_id ?? null,
        expected_version: editingCampaign ? editingCampaign.version : null,
        code: campCode.trim(),
        name: campName.trim(),
        channel_hint: campChannelHint || null,
        target_project_id: campProjectId || null,
        target_industrial_park_id: campParkId || null,
        manager_app_user_id: campManagerId || null,
        active: campActive,
      },
    });
    setCampBusy(false);
    if (!res.ok) {
      notify.error({ title: res.message });
      if (res.code === "VERSION_CONFLICT") {
        await loadCampaigns();
      }
      return;
    }
    notify.success({
      title: editingCampaign
        ? `Đã cập nhật chiến dịch "${res.data.name}"`
        : `Đã tạo chiến dịch "${res.data.name}"`,
    });
    setCampaignDialogOpen(false);
    await Promise.all([loadCampaigns(), refreshCatalogs()]);
  };

  const handleToggleCampaignActive = async (camp: CrmCampaignItem) => {
    const res = await crmJsonRequest<CrmCampaignItem>("/api/crm/campaigns", {
      method: "POST",
      idempotencyKey: newIdempotencyKey("camptog"),
      body: {
        campaign_id: camp.campaign_id,
        expected_version: camp.version,
        code: camp.code,
        name: camp.name,
        channel_hint: camp.channel_hint,
        target_project_id: camp.target_project_id,
        target_industrial_park_id: camp.target_industrial_park_id,
        manager_app_user_id: camp.manager_app_user_id,
        active: !camp.active,
      },
    });
    if (!res.ok) {
      notify.error({ title: res.message });
      if (res.code === "VERSION_CONFLICT") await loadCampaigns();
      return;
    }
    notify.info({
      title: res.data.active
        ? `Đã kích hoạt chiến dịch "${res.data.name}"`
        : `Đã tạm dừng chiến dịch "${res.data.name}"`,
    });
    await Promise.all([loadCampaigns(), refreshCatalogs()]);
  };

  // =========================================================================
  // TAB 2: Đối soát Ghi công MKT–QLDA (Manager/Admin only)
  // =========================================================================
  const [reconcileStatus, setReconcileStatus] =
    useState<CrmReconcileStatus>("PENDING_RECONCILE");
  const [reconcilePage, setReconcilePage] = useState(1);
  const [reconcileItems, setReconcileItems] = useState<CrmReconcileItem[]>([]);
  const [reconcilePagination, setReconcilePagination] = useState<CrmPagination>({
    page: 1,
    page_size: RECONCILE_PAGE_SIZE,
    total_count: 0,
    total_pages: 1,
  });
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
      if (isBodOnly) return;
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
    [isBodOnly],
  );

  useEffect(() => {
    if (isBodOnly || activeTab !== "reconcile") return;
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      void loadReconcile(reconcileStatus, reconcilePage);
    });
    return () => {
      cancelled = true;
    };
  }, [activeTab, isBodOnly, loadReconcile, reconcilePage, reconcileStatus]);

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
    notify.success({
      title:
        resolveDialog.decision === "APPROVE"
          ? "Đã duyệt ghi công"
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
      if (isBodOnly) return;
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
    [isBodOnly],
  );

  useEffect(() => {
    if (isBodOnly || activeTab !== "reconcile") return;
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
  }, [activeTab, disputePage, disputeStatus, isBodOnly, loadDisputes]);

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
    notify.success({
      title:
        decision === "APPROVE_CLAIMANT"
          ? "Đã chấp nhận chuyển ghi công CRM cho người khiếu nại"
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
  const [tagsList, setTagsList] = useState<CrmTag[]>([]);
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
      allow_agent_self_claim_queue: p4?.allow_agent_self_claim_queue ?? true,
      auto_assign_offboarding_to_recruiter:
        p4?.auto_assign_offboarding_to_recruiter ?? true,
      recruiter_offboarding_priority_days: String(
        p4?.recruiter_offboarding_priority_days ?? 7,
      ),
      auto_assign_web_lead_to_pm: p4?.auto_assign_web_lead_to_pm ?? true,
      web_lead_pm_priority_days: String(p4?.web_lead_pm_priority_days ?? 3),
      auto_weighted_dispatch_enabled: p4?.auto_weighted_dispatch_enabled ?? false,
      reason: "",
    };
  });
  const [newPolicyKeyword, setNewPolicyKeyword] = useState("");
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
      allow_agent_self_claim_queue: p.allow_agent_self_claim_queue,
      auto_assign_offboarding_to_recruiter:
        p4.auto_assign_offboarding_to_recruiter ?? true,
      recruiter_offboarding_priority_days: String(
        p4.recruiter_offboarding_priority_days ?? 7,
      ),
      auto_assign_web_lead_to_pm: p4.auto_assign_web_lead_to_pm ?? true,
      web_lead_pm_priority_days: String(p4.web_lead_pm_priority_days ?? 3),
      auto_weighted_dispatch_enabled: p4.auto_weighted_dispatch_enabled ?? false,
      reason: "",
    });
  }, []);

  const loadSettingsData = useCallback(async () => {
    if (isBodOnly) return;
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
  }, [isBodOnly, syncPolicyForm]);

  const loadChannels = useCallback(async () => {
    if (isBodOnly || !canAdminPolicy) return;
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
  }, [canAdminPolicy, isBodOnly]);

  useEffect(() => {
    if (isBodOnly || activeTab !== "settings" || !canAdminPolicy) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      void loadChannels();
    });
    return () => {
      cancelled = true;
    };
  }, [activeTab, canAdminPolicy, isBodOnly, loadChannels]);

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
          app_id: chAppId.trim(),
          bot_app_id: chBotAppId.trim() || null,
          access_token: chAccessToken.trim() || null,
          refresh_token: chRefreshToken.trim() || null,
          token_expires_at: tokenExpiresIso,
          zns_invite_template_id: chZnsTemplateId.trim() || null,
          oa_public_url: chOaPublicUrl.trim() || null,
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
    if (isBodOnly || activeTab !== "settings") return;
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
  }, [activeTab, isBodOnly, loadSettingsData]);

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

  const handleAddPolicyKeyword = () => {
    const trimmed = newPolicyKeyword.trim();
    if (!trimmed) return;
    setPolicyForm((prev) => {
      if (
        prev.excluded_leave_reason_keywords.some(
          (kw) => kw.toLocaleLowerCase("vi") === trimmed.toLocaleLowerCase("vi"),
        )
      ) {
        return prev;
      }
      return {
        ...prev,
        excluded_leave_reason_keywords: [
          ...prev.excluded_leave_reason_keywords,
          trimmed,
        ],
      };
    });
    setNewPolicyKeyword("");
  };

  const handleRemovePolicyKeyword = (kw: string) => {
    setPolicyForm((prev) => ({
      ...prev,
      excluded_leave_reason_keywords: prev.excluded_leave_reason_keywords.filter(
        (item) => item !== kw,
      ),
    }));
  };

  const handleSavePolicy = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!policySettings || !canAdminPolicy) return;
    const x1Days = Number(policyForm.recruiter_offboarding_priority_days);
    const x2Days = Number(policyForm.web_lead_pm_priority_days);
    if (!Number.isInteger(x1Days) || x1Days < 1 || x1Days > 90) {
      notify.warning({
        title: "Số ngày ưu tiên Người tuyển gốc (X1) phải là số nguyên từ 1 đến 90.",
      });
      return;
    }
    if (!Number.isInteger(x2Days) || x2Days < 1 || x2Days > 90) {
      notify.warning({
        title: "Số ngày ưu tiên QLDA dự án (X2) phải là số nguyên từ 1 đến 90.",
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
        excluded_leave_reason_keywords: policyForm.excluded_leave_reason_keywords,
        allow_agent_self_claim_queue: policyForm.allow_agent_self_claim_queue,
        auto_assign_offboarding_to_recruiter:
          policyForm.auto_assign_offboarding_to_recruiter,
        recruiter_offboarding_priority_days: x1Days,
        auto_assign_web_lead_to_pm: policyForm.auto_assign_web_lead_to_pm,
        web_lead_pm_priority_days: x2Days,
        auto_weighted_dispatch_enabled: policyForm.auto_weighted_dispatch_enabled,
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
  // TAB 4: Báo cáo Phễu & Ma trận Hiệu suất Convert 0-PII (Manager / Admin / BOD)
  // =========================================================================
  const [analyticsFilters, setAnalyticsFilters] = useState({
    date_from: "",
    date_to: "",
    source_channel: "" as CrmSourceChannel | "",
    campaign_id: "",
    project_id: "",
  });
  const [analyticsData, setAnalyticsData] = useState<CrmAnalyticsSummary | null>(
    null,
  );
  const [analyticsLoading, setAnalyticsLoading] = useState(false);
  const [analyticsError, setAnalyticsError] = useState<string | null>(null);

  const loadAnalytics = useCallback(
    async (f: typeof analyticsFilters) => {
      if (!access.canViewBodAnalytics && isBodOnly) return;
      setAnalyticsLoading(true);
      setAnalyticsError(null);
      const params = new URLSearchParams();
      if (f.date_from) params.set("date_from", f.date_from);
      if (f.date_to) params.set("date_to", f.date_to);
      if (f.source_channel) params.set("source_channel", f.source_channel);
      if (f.campaign_id) params.set("campaign_id", f.campaign_id);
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
    [access.canViewBodAnalytics, isBodOnly],
  );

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
  const maxCampaignCycles = useMemo(
    () =>
      Math.max(
        1,
        ...(analyticsData?.by_campaign ?? []).map((r) => r.cycle_count),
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

  return (
    <PageShell>
      <PageHeader
        title="Đối soát & Quản lý CRM"
        badge={
          isBodOnly ? (
            <StatusBadge tone="info" dot>
              Chế độ BOD · 0-PII
            </StatusBadge>
          ) : null
        }
        description={
          isBodOnly
            ? "Theo dõi phễu chuyển đổi 0-PII và điều chỉnh trọng số chia Lead theo nhân sự nội bộ (không hiển thị PII ứng viên)."
            : "Điều phối Kho chờ, quản lý Chiến dịch, đối soát ghi công với QLDA, trọng số chia Lead, Tag màu, chính sách động và báo cáo hiệu suất."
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
                  {tab.key === "campaigns" && activeCampaignCount > 0 ? (
                    <span className={styles.tabCountPill}>
                      {activeCampaignCount}
                    </span>
                  ) : null}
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
        {/* TAB 1: KHO CHỜ & ĐIỀU PHỐI                                        */}
        {/* ================================================================= */}
        {!isBodOnly && activeTab === "queue" ? (
          <div role="tabpanel" className={styles.workspace}>
            <FilterToolbar
              summary={
                <span>
                  Đang hiển thị{" "}
                  <strong className={styles.tabNums}>
                    {queuePagination.total_count}
                  </strong>{" "}
                  Lead ở trạng thái{" "}
                  <strong>
                    {queueMode === "QUEUED_GENERAL"
                      ? "Kho chờ"
                      : queueMode === "QUEUED_VENDOR"
                        ? "Kho NLĐ Vendor nghỉ"
                        : "Đang phụ trách"}
                  </strong>
                </span>
              }
              actions={
                <>
                  {queueMode !== "QUEUED_VENDOR" ? (
                    <Button
                      type="button"
                      variant="primary"
                      size="md"
                      loading={assignBusy}
                      disabled={assignBusy}
                      data-testid="crm-auto-dispatch-weighted-btn"
                      onClick={() => void handleAutoDispatchWeighted()}
                    >
                      <Sparkles className="h-4 w-4" aria-hidden="true" />
                      Chia tự động theo Trọng số
                    </Button>
                  ) : null}
                  <Button
                    variant="danger-outline"
                    size="md"
                    loading={assignBusy}
                    onClick={() => void handleReclaimExpired()}
                  >
                    <RotateCcw className="h-4 w-4" aria-hidden="true" />
                    Thu hồi đầu việc quá hạn
                  </Button>
                  <Button
                    variant="outline"
                    size="md"
                    disabled={queueLoading}
                    onClick={() =>
                      void loadQueue(
                        queueMode,
                        queueAssigneeFilter,
                        queueAppliedSearch,
                        queuePage,
                      )
                    }
                  >
                    <RefreshCw
                      className={queueLoading ? "h-4 w-4 animate-spin" : "h-4 w-4"}
                      aria-hidden="true"
                    />
                    Làm mới
                  </Button>
                </>
              }
            >
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  setQueuePage(1);
                  setQueueAppliedSearch(queueSearch);
                }}
                className="flex flex-wrap items-end gap-3"
              >
                <div className={styles.fieldGroup}>
                  <span className={styles.fieldLabel}>Chế độ danh sách</span>
                  <div className="inline-flex flex-wrap rounded-full border border-border bg-surface-muted p-1">
                    <button
                      type="button"
                      data-testid="crm-queue-mode-general"
                      onClick={() => {
                        setQueueMode("QUEUED_GENERAL");
                        setQueueAssigneeFilter("");
                        setQueuePage(1);
                      }}
                      className={`inline-flex min-h-9 items-center gap-1.5 rounded-full px-3.5 text-xs font-semibold transition ${
                        queueMode === "QUEUED_GENERAL"
                          ? "bg-primary text-on-primary"
                          : "text-muted hover:text-foreground"
                      }`}
                    >
                      <span>Kho chờ</span>
                      {poolCounts !== null ? (
                        <span className={styles.tabCountPill}>
                          {poolCounts.general_queued}
                        </span>
                      ) : null}
                    </button>
                    <button
                      type="button"
                      data-testid="crm-queue-mode-vendor"
                      onClick={() => {
                        setQueueMode("QUEUED_VENDOR");
                        setQueueAssigneeFilter("");
                        setQueuePage(1);
                      }}
                      className={`inline-flex min-h-9 items-center gap-1.5 rounded-full px-3.5 text-xs font-semibold transition ${
                        queueMode === "QUEUED_VENDOR"
                          ? "bg-primary text-on-primary"
                          : "text-muted hover:text-foreground"
                      }`}
                    >
                      <span>Kho NLĐ Vendor nghỉ</span>
                      {poolCounts !== null ? (
                        <span className={styles.tabCountPill}>
                          {poolCounts.vendor_offboarding_queued}
                        </span>
                      ) : null}
                    </button>
                    <button
                      type="button"
                      data-testid="crm-queue-mode-assigned"
                      onClick={() => {
                        setQueueMode("ASSIGNED");
                        setQueuePage(1);
                      }}
                      className={`inline-flex min-h-9 items-center gap-1.5 rounded-full px-3.5 text-xs font-semibold transition ${
                        queueMode === "ASSIGNED"
                          ? "bg-primary text-on-primary"
                          : "text-muted hover:text-foreground"
                      }`}
                    >
                      <span>Đang phụ trách</span>
                    </button>
                  </div>
                </div>

                {queueMode === "ASSIGNED" ? (
                  <div className={styles.fieldGroup}>
                    <label htmlFor="q-assignee-filter" className={styles.fieldLabel}>
                      Lọc theo nhân sự MKT
                    </label>
                    <select
                      id="q-assignee-filter"
                      className={styles.inputControl}
                      value={queueAssigneeFilter}
                      onChange={(e) => {
                        setQueueAssigneeFilter(e.target.value);
                        setQueuePage(1);
                      }}
                    >
                      <option value="">Tất cả nhân sự</option>
                      {(catalogs?.crm_assignees ?? []).map((u) => (
                        <option key={u.app_user_id} value={u.app_user_id}>
                          {u.display_name}
                        </option>
                      ))}
                    </select>
                  </div>
                ) : null}

                <div className={styles.fieldGroup}>
                  <label htmlFor="q-search" className={styles.fieldLabel}>
                    Tìm tên / SĐT / mã NLD
                  </label>
                  <div className="flex items-center gap-2">
                    <div className="relative">
                      <Search
                        className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted"
                        aria-hidden="true"
                      />
                      <input
                        id="q-search"
                        type="text"
                        className={`${styles.inputControl} ${styles.inputControlWithIcon}`}
                        placeholder="Tìm kiếm..."
                        value={queueSearch}
                        onChange={(e) => setQueueSearch(e.target.value)}
                      />
                    </div>
                    <Button type="submit" variant="primary" size="md">
                      Tìm
                    </Button>
                  </div>
                </div>
              </form>
            </FilterToolbar>

            {queueMode === "QUEUED_VENDOR" ? (
              <StatusBanner
                tone="info"
                dataTestId="crm-queue-vendor-banner"
                title="Kho riêng NLĐ Vendor nghỉ việc"
              >
                Lead từ nguồn Vendor nghỉ việc được giữ riêng ở kho này để Quản lý
                giao việc thủ công, không hiển thị ở kho tự nhận của nhân sự và không
                đưa vào chia tự động theo Trọng số.
              </StatusBanner>
            ) : null}

            {queueError ? <ErrorState detail={queueError} /> : null}

            {!queueError && queueItems.length === 0 && !queueLoading ? (
              <EmptyState
                title={
                  queueMode === "QUEUED_GENERAL"
                    ? "Kho chờ hiện đang trống"
                    : queueMode === "QUEUED_VENDOR"
                      ? "Kho NLĐ Vendor nghỉ hiện đang trống"
                      : "Không có Lead đang phụ trách khớp bộ lọc"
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
                      <th className={DATA_TABLE_TH_CLASS}>Ứng viên / Lead</th>
                      <th className={DATA_TABLE_TH_CLASS}>Số điện thoại</th>
                      <th className={DATA_TABLE_TH_CLASS}>Nguồn & Dự án</th>
                      <th className={DATA_TABLE_TH_CLASS}>Giai đoạn & Tag</th>
                      <th className={DATA_TABLE_TH_CLASS}>Phụ trách hiện tại</th>
                    </tr>
                  </thead>
                  <tbody>
                    {queueItems.map((item) => {
                      const checked = selectedCycleIds.includes(item.care_cycle_id);
                      const originBadge = getOffboardingOriginBadge(
                        item.offboarding_origin_kind,
                        item.offboarding_partner_name,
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
                            {item.primary_phone ?? "—"}
                          </td>
                          <td data-label="Nguồn & Dự án" className={DATA_TABLE_TD_CLASS}>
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
                                <span className="text-xs text-muted">
                                  {originBadge.detail}
                                </span>
                              ) : null}
                              <span className="text-muted">
                                {item.target_project_name ??
                                  item.target_industrial_park_name ??
                                  "Chưa gắn dự án"}
                              </span>
                            </div>
                          </td>
                          <td data-label="Giai đoạn & Tag" className={DATA_TABLE_TD_CLASS}>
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
                          <td data-label="Phụ trách" className={DATA_TABLE_TD_CLASS}>
                            {item.assigned_display_name ? (
                              <span className="font-medium">
                                {item.assigned_display_name}
                              </span>
                            ) : (
                              <StatusBadge tone="warning">Chưa giao</StatusBadge>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </DataTableContainer>
            )}

            {/* Assign / Reassign Bar */}
            <section
              aria-label="Giao việc hoặc chuyển người phụ trách"
              className={styles.bulkActionBar}
            >
              <div className="space-y-0.5">
                <p className="inline-flex items-center gap-1.5 text-sm font-semibold text-[var(--navy)]">
                  <UserCheck className="h-4 w-4 text-primary" aria-hidden="true" />
                  Đã chọn{" "}
                  <span className={`text-primary ${styles.tabNums}`}>
                    {selectedCycleIds.length}
                  </span>{" "}
                  Lead để điều phối
                </p>
                <p className="text-xs text-muted">
                  Chọn nhân sự MKT từ danh sách nội bộ được cấp quyền CRM.
                </p>
              </div>
              <div className={styles.bulkControls}>
                <div className={styles.fieldGroup}>
                  <label htmlFor="assign-target-user" className={styles.fieldLabel}>
                    Nhân sự MKT nhận việc
                  </label>
                  <select
                    id="assign-target-user"
                    className={styles.inputControl}
                    value={assignTargetUserId}
                    onChange={(e) => setAssignTargetUserId(e.target.value)}
                  >
                    <option value="">-- Chọn nhân sự MKT --</option>
                    {(catalogs?.crm_assignees ?? []).map((u) => (
                      <option key={u.app_user_id} value={u.app_user_id}>
                        {u.display_name}
                      </option>
                    ))}
                  </select>
                </div>
                <Button
                  variant="primary"
                  size="md"
                  disabled={
                    selectedCycleIds.length === 0 ||
                    !assignTargetUserId ||
                    assignBusy
                  }
                  loading={assignBusy}
                  onClick={() => void handleAssignOrReassign()}
                >
                  {queueMode === "ASSIGNED"
                    ? "Chuyển người phụ trách"
                    : "Giao việc"}
                </Button>
              </div>
            </section>
          </div>
        ) : null}

        {/* ================================================================= */}
        {/* TAB 1.5: CHIẾN DỊCH TUYỂN DỤNG & TÁI CHĂM SÓC                     */}
        {/* ================================================================= */}
        {!isBodOnly && activeTab === "campaigns" ? (
          <div
            role="tabpanel"
            data-testid="crm-campaigns-panel"
            className={styles.workspace}
          >
            <FilterToolbar
              summary={
                <span>
                  Đang hiển thị{" "}
                  <strong className={styles.tabNums}>
                    {filteredCampaigns.length}
                  </strong>
                  {filteredCampaigns.length !== campaigns.length ? (
                    <>
                      {" "}
                      /{" "}
                      <strong className={styles.tabNums}>
                        {campaigns.length}
                      </strong>
                    </>
                  ) : null}{" "}
                  chiến dịch ({activeCampaignCount} đang hoạt động)
                </span>
              }
              actions={
                <Button
                  type="button"
                  variant="outline"
                  size="md"
                  disabled={campaignsLoading}
                  onClick={() => void loadCampaigns()}
                >
                  <RefreshCw
                    className={
                      campaignsLoading ? "h-4 w-4 animate-spin" : "h-4 w-4"
                    }
                    aria-hidden="true"
                  />
                  Làm mới
                </Button>
              }
            >
              <div className="flex flex-wrap items-end gap-3">
                <div className={styles.fieldGroup}>
                  <label htmlFor="campaigns-search" className={styles.fieldLabel}>
                    Tìm kiếm chiến dịch
                  </label>
                  <div className="relative">
                    <Search
                      className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted"
                      aria-hidden="true"
                    />
                    <input
                      id="campaigns-search"
                      data-testid="crm-campaigns-search"
                      type="text"
                      className={`${styles.inputControl} ${styles.inputControlWithIcon}`}
                      placeholder="Tìm nhanh mã hoặc tên chiến dịch..."
                      value={campaignSearch}
                      onChange={(e) => setCampaignSearch(e.target.value)}
                    />
                  </div>
                </div>
              </div>
            </FilterToolbar>

            {campaignsError ? <ErrorState detail={campaignsError} /> : null}

            {!campaignsError ? (
              <Card>
              <CardHeader
                title="Quản lý Chiến dịch tuyển dụng & Tái chăm sóc"
                description="Tạo mới, chỉnh sửa hoặc tạm dừng chiến dịch để gắn nguồn khi nhập Lead hoặc lọc NLĐ nghỉ."
                action={
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={() => openCampaignModal(null)}
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                    Tạo chiến dịch
                  </Button>
                }
              />
              {campaignsLoading && campaigns.length === 0 ? (
                <div className="h-20 animate-pulse rounded-xl bg-surface-muted" />
              ) : campaigns.length === 0 ? (
                <EmptyState title="Chưa có chiến dịch CRM nào" />
              ) : filteredCampaigns.length === 0 ? (
                <EmptyState title="Không tìm thấy chiến dịch phù hợp" />
              ) : (
                <DataTableContainer>
                  <table className={DATA_TABLE_CLASS}>
                    <thead className={DATA_TABLE_HEAD_CLASS}>
                      <tr>
                        <th className={DATA_TABLE_TH_CLASS}>Mã & Tên chiến dịch</th>
                        <th className={DATA_TABLE_TH_CLASS}>Kênh gợi ý</th>
                        <th className={DATA_TABLE_TH_CLASS}>Dự án / KCN</th>
                        <th className={DATA_TABLE_TH_CLASS}>Trạng thái</th>
                        <th className={`${DATA_TABLE_TH_CLASS} text-right`}>
                          Thao tác
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredCampaigns.map((camp) => (
                        <tr key={camp.campaign_id} className={DATA_TABLE_ROW_CLASS}>
                          <td data-card-header="true" className={DATA_TABLE_TD_CLASS}>
                            <div className="flex flex-col">
                              <span className="font-semibold text-[var(--navy)]">
                                {camp.name}
                              </span>
                              <span className="text-xs text-muted font-mono">
                                {camp.code}
                              </span>
                            </div>
                          </td>
                          <td data-label="Kênh" className={DATA_TABLE_TD_CLASS}>
                            {camp.channel_hint
                              ? SOURCE_CHANNEL_LABELS[camp.channel_hint]
                              : "Tự do"}
                          </td>
                          <td data-label="Dự án / KCN" className={DATA_TABLE_TD_CLASS}>
                            {camp.target_project_name ??
                              camp.target_industrial_park_name ??
                              "—"}
                          </td>
                          <td data-label="Trạng thái" className={DATA_TABLE_TD_CLASS}>
                            <StatusBadge tone={camp.active ? "success" : "neutral"}>
                              {camp.active ? "Đang hoạt động" : "Tạm dừng"}
                            </StatusBadge>
                          </td>
                          <td data-card-actions="true" className={DATA_TABLE_TD_CLASS}>
                            <RowActionCluster>
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={() => openCampaignModal(camp)}
                              >
                                Sửa
                              </Button>
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => void handleToggleCampaignActive(camp)}
                              >
                                {camp.active ? "Tạm dừng" : "Kích hoạt"}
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
            ) : null}
          </div>
        ) : null}

        {/* ================================================================= */}
        {/* TAB 2: ĐỐI SOÁT GHI CÔNG MKT–QLDA                                 */}
        {/* ================================================================= */}
        {!isBodOnly && activeTab === "reconcile" ? (
          <div role="tabpanel" className={styles.workspace}>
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
                description="Các trường hợp trùng tên/đầu mối chờ duyệt giữa MKT và QLDA sẽ hiển thị tại đây."
              />
            ) : (
              <div className={styles.reconcileList}>
                {reconcileItems.map((item) => {
                  const badge = reconcileStatusBadge(item.status);
                  const isPending = item.status === "PENDING_RECONCILE";
                  return (
                    <article key={item.conversion_id} className={styles.reconcileCard}>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <StatusBadge tone={badge.tone} dot>
                            {badge.label}
                          </StatusBadge>
                          <span className="text-xs text-muted">
                            Hạn bảo hộ: {formatHcmDateTime(item.protection_expires_at)}
                          </span>
                        </div>
                        {isPending ? (
                          <div className="flex flex-wrap items-center gap-2">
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
                          </div>
                        ) : null}
                      </div>

                      <div className={styles.reconcileGrid}>
                        {/* Left: Lead CRM & MKT owner */}
                        <div className={styles.reconcileSide}>
                          <h3 className={styles.reconcileSideTitle}>
                            Hồ sơ Lead CRM & Nhân viên MKT phụ trách
                          </h3>
                          <div className={styles.reconcileMetaGrid}>
                            <div className={styles.reconcileMetaItem}>
                              <span className={styles.reconcileMetaLabel}>Ứng viên CRM</span>
                              <span className={styles.reconcileMetaVal}>
                                {item.contact_full_name}
                              </span>
                            </div>
                            <div className={styles.reconcileMetaItem}>
                              <span className={styles.reconcileMetaLabel}>SĐT CRM</span>
                              <span
                                className={`${styles.reconcileMetaVal} font-mono ${styles.tabNums}`}
                              >
                                {item.contact_primary_phone ?? "—"}
                              </span>
                            </div>
                            <div className={styles.reconcileMetaItem}>
                              <span className={styles.reconcileMetaLabel}>
                                Nhân viên MKT
                              </span>
                              <span className={styles.reconcileMetaVal}>
                                {item.marketing_owner_display_name}
                              </span>
                            </div>
                            <div className={styles.reconcileMetaItem}>
                              <span className={styles.reconcileMetaLabel}>
                                Tạo ghi nhận
                              </span>
                              <span
                                className={`${styles.reconcileMetaVal} ${styles.tabNums}`}
                              >
                                {formatHcmDateTime(item.created_at)}
                              </span>
                            </div>
                          </div>
                        </div>

                        {/* Right: Candidate direct_entry from QLDA */}
                        <div className={styles.reconcileSide}>
                          <h3 className={styles.reconcileSideTitle}>
                            Hồ sơ direct_entries do QLDA nhập
                          </h3>
                          <div className={styles.reconcileMetaGrid}>
                            <div className={styles.reconcileMetaItem}>
                              <span className={styles.reconcileMetaLabel}>Họ tên QLDA</span>
                              <span className={styles.reconcileMetaVal}>
                                {item.candidate_worker_name ?? "—"}
                              </span>
                            </div>
                            <div className={styles.reconcileMetaItem}>
                              <span className={styles.reconcileMetaLabel}>Mã NV QLDA</span>
                              <span
                                className={`${styles.reconcileMetaVal} font-mono ${styles.tabNums}`}
                              >
                                {item.candidate_employee_code ?? "—"}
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
                                Ngày đi làm & Trạng thái
                              </span>
                              <span
                                className={`${styles.reconcileMetaVal} ${styles.tabNums}`}
                              >
                                {formatHcmDateOnly(item.candidate_first_work_date)} ·{" "}
                                {item.candidate_intake_status ?? "—"}
                              </span>
                            </div>
                          </div>
                          {item.match_confidence_note ? (
                            <p className="mt-1 text-xs text-muted">
                              Ghi chú khớp: {item.match_confidence_note}
                            </p>
                          ) : null}
                        </div>
                      </div>

                      {item.reconcile_reason ? (
                        <p className="text-xs text-muted">
                          Lý do đối soát: <strong>{item.reconcile_reason}</strong> (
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
                    Đối chiếu bằng chứng chăm sóc CRM với hồ sơ đi làm thực tế (direct_entries). Duyệt khiếu nại chỉ chuyển ghi công CRM, không tự động thay đổi Người tuyển trên hồ sơ QLDA.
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
                            <span>Mở hồ sơ NLĐ (điều chỉnh Người tuyển)</span>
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
                                        {msg.sender_display_name ?? msg.sender_kind}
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

                          {/* Right: Actual direct_entries Row */}
                          <div className={styles.reconcileSide}>
                            <h3 className={styles.reconcileSideTitle}>
                              Hồ sơ đi làm thực tế (direct_entries)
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
                                  Mã NLD / Mã NV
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
                                  Người tuyển trên QLDA
                                </span>
                                <span className={styles.reconcileMetaVal}>
                                  {dispute.current_entry_recruiter_name ??
                                    ev.entry_summary?.recruiter_name ??
                                    "—"}
                                </span>
                              </div>
                            </div>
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
                                <span>Chấp nhận chuyển ghi công CRM</span>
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
        {/* TAB 2.5: TRỌNG SỐ CHIA LEAD (0-PII — BoD/Admin sửa, Manager xem)  */}
        {/* ================================================================= */}
        {activeTab === "weights" ? (
          <div
            role="tabpanel"
            data-testid="crm-weights-panel"
            className={styles.workspace}
          >
            <FilterToolbar
              summary={
                <span className="inline-flex flex-wrap items-center gap-2">
                  <span>
                    Danh sách nhân sự nội bộ (0-PII):{" "}
                    <strong className={styles.tabNums}>
                      {filteredWeightItems.length}
                    </strong>{" "}
                    nhân sự
                  </span>
                  {weightsData ? (
                    <StatusBadge
                      tone={
                        weightsData.auto_weighted_dispatch_enabled
                          ? "success"
                          : "neutral"
                      }
                      dot
                    >
                      {weightsData.auto_weighted_dispatch_enabled
                        ? "Tự động chia sau thu hồi: ĐANG BẬT"
                        : "Tự động chia sau thu hồi: ĐANG TẮT"}
                    </StatusBadge>
                  ) : null}
                </span>
              }
              actions={
                <Button
                  type="button"
                  variant="outline"
                  size="md"
                  disabled={weightsLoading}
                  onClick={() => void loadWeights()}
                >
                  <RefreshCw
                    className={
                      weightsLoading ? "h-4 w-4 animate-spin" : "h-4 w-4"
                    }
                    aria-hidden="true"
                  />
                  Làm mới
                </Button>
              }
            >
              <div className="flex flex-wrap items-end gap-3">
                <div className={styles.fieldGroup}>
                  <label htmlFor="weights-search" className={styles.fieldLabel}>
                    Tìm mã NV / nhân sự / phòng ban
                  </label>
                  <div className="relative">
                    <Search
                      className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted"
                      aria-hidden="true"
                    />
                    <input
                      id="weights-search"
                      type="text"
                      className={`${styles.inputControl} ${styles.inputControlWithIcon}`}
                      placeholder="Nhập mã NV, họ tên hoặc phòng ban..."
                      value={weightsSearch}
                      onChange={(e) => setWeightsSearch(e.target.value)}
                    />
                  </div>
                </div>
              </div>
            </FilterToolbar>

            {weightsData && !canEditWeights ? (
              <StatusBanner
                tone="info"
                title="Chế độ chỉ xem trọng số (0-PII)"
                dataTestId="crm-weights-readonly-banner"
              >
                Chỉ Ban Giám đốc (CRM_BOD_VIEWER) hoặc Quản trị CRM (CRM_ADMIN / Full Admin) mới có quyền điều chỉnh trọng số chia Lead.
              </StatusBanner>
            ) : null}

            {weightsError ? <ErrorState detail={weightsError} /> : null}

            {weightsLoading && !weightsData ? (
              <Card>
                <div className="h-40 animate-pulse rounded-xl bg-surface-muted" />
              </Card>
            ) : !weightsError && filteredWeightItems.length === 0 ? (
              <EmptyState
                title="Chưa có nhân sự nội bộ phù hợp"
                description="Danh sách chỉ hiển thị nhân sự nội bộ được cấp quyền chăm sóc CRM (0-PII ứng viên)."
              />
            ) : (
              <DataTableContainer>
                <table className={DATA_TABLE_CLASS}>
                  <thead className={DATA_TABLE_HEAD_CLASS}>
                    <tr>
                      <th className={DATA_TABLE_TH_CLASS}>Mã NV</th>
                      <th className={DATA_TABLE_TH_CLASS}>Nhân sự</th>
                      <th className={DATA_TABLE_TH_CLASS}>Phòng ban</th>
                      <th className={DATA_TABLE_TH_CLASS}>Trọng số (0–10)</th>
                      <th className={DATA_TABLE_TH_CLASS}>Nhận tự động</th>
                      <th className={DATA_TABLE_TH_CLASS}>Giới hạn đang mở</th>
                      <th className={`${DATA_TABLE_TH_CLASS} text-right`}>
                        Đang giữ / Quá hạn
                      </th>
                      <th className={`${DATA_TABLE_TH_CLASS} text-right`}>
                        Đã chia / Convert 7 ngày
                      </th>
                      <th className={`${DATA_TABLE_TH_CLASS} text-right`}>Lưu</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredWeightItems.map((item) => {
                      const draft = weightDrafts[item.app_user_id] ?? {
                        allocation_weight: String(item.allocation_weight),
                        auto_dispatch_enabled: item.auto_dispatch_enabled,
                        max_open_assigned:
                          item.max_open_assigned === null
                            ? ""
                            : String(item.max_open_assigned),
                      };
                      const isSaving = savingWeightUserId === item.app_user_id;
                      return (
                        <tr
                          key={item.app_user_id}
                          className={DATA_TABLE_ROW_CLASS}
                          data-testid={`crm-weight-row-${item.app_user_id}`}
                        >
                          <td
                            data-label="Mã NV"
                            className={`${DATA_TABLE_TD_CLASS} font-mono text-xs ${styles.tabNums}`}
                          >
                            {item.employee_code ?? "—"}
                          </td>
                          <td
                            data-card-header="true"
                            className={DATA_TABLE_TD_CLASS}
                          >
                            <span className="font-semibold text-[var(--navy)]">
                              {item.display_name}
                            </span>
                          </td>
                          <td
                            data-label="Phòng ban"
                            className={`${DATA_TABLE_TD_CLASS} text-xs text-muted`}
                          >
                            {item.department_name ?? "—"}
                          </td>
                          <td
                            data-label="Trọng số (0–10)"
                            className={DATA_TABLE_TD_CLASS}
                          >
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
                            className={DATA_TABLE_TD_CLASS}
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
                          <td
                            data-label="Giới hạn đang mở"
                            className={DATA_TABLE_TD_CLASS}
                          >
                            <input
                              type="number"
                              min={1}
                              max={5000}
                              step={1}
                              placeholder="Không giới hạn"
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
                            className={`${DATA_TABLE_TD_CLASS} text-right ${styles.tabNums}`}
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
                            data-label="Đã chia / Convert 7 ngày"
                            className={`${DATA_TABLE_TD_CLASS} text-right ${styles.tabNums}`}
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
                            className={`${DATA_TABLE_TD_CLASS} text-right`}
                          >
                            {canEditWeights ? (
                              <RowActionCluster>
                                <Button
                                  type="button"
                                  variant="primary"
                                  size="sm"
                                  loading={isSaving}
                                  disabled={isSaving}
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
              </DataTableContainer>
            )}
          </div>
        ) : null}

        {/* ================================================================= */}
        {/* TAB 3: CẤU HÌNH TAG MÀU & CHÍNH SÁCH ĐỘNG                         */}
        {/* ================================================================= */}
        {!isBodOnly && activeTab === "settings" ? (
          <div role="tabpanel" className={styles.settingsGrid}>
            {/* Section A: Danh mục Tag Chăm sóc Phân màu */}
            <Card>
              <CardHeader
                title="Danh mục Tag Chăm sóc Phân màu"
                description="Tạo mới hoặc chỉnh sửa Tag gắn cho Lead. Tag mặc định hệ thống (seed) không đổi được mã code."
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
                  <div className="space-y-2">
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

            {/* Section B: Chính sách Bảo hộ & Lọc Nghỉ việc Động */}
            <Card>
              <CardHeader
                title="Chính sách Bảo hộ & Lọc Nghỉ việc Động"
                description="Điều chỉnh thời gian bảo hộ Lead, tự động thu hồi đầu việc và từ khóa loại trừ mặc định."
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
                  <div className={styles.policyFieldGrid}>
                    <div className={styles.fieldGroup}>
                      <label htmlFor="pol-protect" className={styles.fieldLabel}>
                        Bảo hộ Lead mặc định (ngày, 1..365)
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
                    </div>
                    <div className={styles.fieldGroup}>
                      <label htmlFor="pol-grace" className={styles.fieldLabel}>
                        Gia hạn bảo hộ theo lịch hẹn (ngày, 0..90)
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
                    </div>
                    <div className={styles.fieldGroup}>
                      <label htmlFor="pol-handoff" className={styles.fieldLabel}>
                        Thời hạn khớp SĐT lịch hẹn phỏng vấn (ngày, 1..60)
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
                    </div>
                    <div className={styles.fieldGroup}>
                      <label htmlFor="pol-reclaim" className={styles.fieldLabel}>
                        Thu hồi nếu chưa gọi lần đầu (giờ, 1..720)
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
                    </div>
                    <div className={styles.fieldGroup}>
                      <label htmlFor="pol-off-days" className={styles.fieldLabel}>
                        Thời gian chờ gọi lại sau nghỉ việc (ngày, 0..365)
                      </label>
                      <input
                        id="pol-off-days"
                        type="number"
                        min={0}
                        max={365}
                        disabled={!canAdminPolicy}
                        className={`${styles.inputControl} ${styles.tabNums}`}
                        value={policyForm.default_offboarding_cooldown_days}
                        onChange={(e) =>
                          setPolicyForm((prev) => ({
                            ...prev,
                            default_offboarding_cooldown_days: e.target.value,
                          }))
                        }
                      />
                    </div>
                    <div className={styles.fieldGroup}>
                      <label htmlFor="pol-recare" className={styles.fieldLabel}>
                        Thời gian chờ gọi lại sau khi kết thúc đợt chăm sóc (ngày, 0..365)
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
                    </div>
                  </div>

                  {/* Excluded Keywords */}
                  <div className="space-y-2">
                    <span className={styles.fieldLabel}>
                      Từ khóa loại trừ lý do nghỉ việc mặc định (tối đa 50)
                    </span>
                    <div className={styles.chipRow}>
                      {policyForm.excluded_leave_reason_keywords.map((kw) => (
                        <span
                          key={kw}
                          className={`${styles.keywordChip} ${styles.keywordChipExcluded}`}
                        >
                          <span>{kw}</span>
                          {canAdminPolicy ? (
                            <button
                              type="button"
                              aria-label={`Bỏ từ khóa ${kw}`}
                              onClick={() => handleRemovePolicyKeyword(kw)}
                              className="inline-flex h-5 w-5 items-center justify-center rounded-full hover:bg-black/10"
                            >
                              <X className="h-3 w-3" aria-hidden="true" />
                            </button>
                          ) : null}
                        </span>
                      ))}
                    </div>
                    {canAdminPolicy ? (
                      <div className="flex flex-wrap items-center gap-2">
                        <input
                          type="text"
                          aria-label="Thêm từ khóa loại trừ mặc định"
                          placeholder="Nhập từ khóa loại trừ..."
                          className={`${styles.inputControl} !max-w-xs`}
                          value={newPolicyKeyword}
                          onChange={(e) => setNewPolicyKeyword(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              handleAddPolicyKeyword();
                            }
                          }}
                        />
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={handleAddPolicyKeyword}
                        >
                          Thêm từ khóa
                        </Button>
                      </div>
                    ) : null}
                  </div>

                  <label className="flex min-h-11 items-center gap-2.5 rounded-xl border border-border bg-surface-muted px-3 py-2 text-sm font-medium cursor-pointer">
                    <input
                      type="checkbox"
                      disabled={!canAdminPolicy}
                      className={styles.checkboxTouch}
                      checked={policyForm.allow_agent_self_claim_queue}
                      onChange={(e) =>
                        setPolicyForm((prev) => ({
                          ...prev,
                          allow_agent_self_claim_queue: e.target.checked,
                        }))
                      }
                    />
                    Cho phép nhân sự MKT tự nhận việc từ Kho chờ
                  </label>

                  {/* Priority Assignment & Weighted Auto-Dispatch Policy */}
                  <div
                    className={styles.policyPrioritySection}
                    data-testid="crm-policy-priority-section"
                  >
                    <span className="text-xs font-bold uppercase tracking-wide text-[var(--navy)]">
                      Ưu tiên giao Lead &amp; Chia tự động theo Trọng số
                    </span>

                    <div className={styles.policyPriorityRow}>
                      <label className="flex min-h-11 items-center gap-2.5 rounded-xl border border-border bg-surface px-3 py-2 text-sm font-medium cursor-pointer">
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
                        Tự giao NLĐ nghỉ việc cho Người tuyển gốc
                      </label>
                      <div className={styles.fieldGroup}>
                        <label htmlFor="pol-x1-days" className={styles.fieldLabel}>
                          Số ngày ưu tiên X1 (1–90 ngày)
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
                      <label className="flex min-h-11 items-center gap-2.5 rounded-xl border border-border bg-surface px-3 py-2 text-sm font-medium cursor-pointer">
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
                        Tự giao đơn Web cho QLDA dự án
                      </label>
                      <div className={styles.fieldGroup}>
                        <label htmlFor="pol-x2-days" className={styles.fieldLabel}>
                          Số ngày ưu tiên X2 (1–90 ngày)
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

                    <label className="flex min-h-11 items-center gap-2.5 rounded-xl border border-border bg-surface px-3 py-2 text-sm font-medium cursor-pointer">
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
                      Tự động chia Lead rơi về Kho chung theo Trọng số
                    </label>
                  </div>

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
                          <th className={DATA_TABLE_TH_CLASS}>OA / Page ID &amp; App ID</th>
                          <th className={DATA_TABLE_TH_CLASS}>Sức khỏe Token (Zalo 25h)</th>
                          <th className={DATA_TABLE_TH_CLASS}>Mẫu ZNS / Trạng thái</th>
                          <th className={`${DATA_TABLE_TH_CLASS} text-right`}>
                            Thao tác
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {channelsList.map((ch) => {
                          const health = resolveChannelTokenHealth(ch);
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
                              <td data-label="Sức khỏe Token" className={DATA_TABLE_TD_CLASS}>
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
                                      Refresh token: Đã lưu mã hóa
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

        {/* ================================================================= */}
        {/* TAB 4: BÁO CÁO PHỄU & MA TRẬN HIỆU SUẤT CONVERT 0-PII            */}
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
                      {formatHcmDateOnly(analyticsData.date_to)} · Dữ liệu tổng hợp 0-PII
                    </span>
                  ) : (
                    "Chọn khoảng ngày và bộ lọc để xem số liệu tổng hợp 0-PII."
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
                <div className={styles.filterGrid}>
                  <div className={styles.fieldGroup}>
                    <label htmlFor="an-from" className={styles.fieldLabel}>
                      Từ ngày
                    </label>
                    <VnDateField
                      id="an-from"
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
                    <label htmlFor="an-campaign" className={styles.fieldLabel}>
                      Chiến dịch
                    </label>
                    <select
                      id="an-campaign"
                      className={styles.inputControl}
                      value={analyticsFilters.campaign_id}
                      onChange={(e) =>
                        setAnalyticsFilters((prev) => ({
                          ...prev,
                          campaign_id: e.target.value,
                        }))
                      }
                    >
                      <option value="">Tất cả chiến dịch</option>
                      {(catalogs?.active_campaigns ?? []).map((cm) => (
                        <option key={cm.campaign_id} value={cm.campaign_id}>
                          {cm.code} — {cm.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className={styles.fieldGroup}>
                    <label htmlFor="an-project" className={styles.fieldLabel}>
                      Dự án mục tiêu
                    </label>
                    <select
                      id="an-project"
                      className={styles.inputControl}
                      value={analyticsFilters.project_id}
                      onChange={(e) =>
                        setAnalyticsFilters((prev) => ({
                          ...prev,
                          project_id: e.target.value,
                        }))
                      }
                    >
                      <option value="">Tất cả dự án</option>
                      {(catalogs?.projects ?? []).map((prj) => (
                        <option key={prj.project_id} value={prj.project_id}>
                          {prj.display_name}
                        </option>
                      ))}
                    </select>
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
                    <span className={styles.kpiLabel}>Kho chờ</span>
                    <span className={styles.kpiValue}>
                      {analyticsData.funnel.queued_count}
                    </span>
                  </div>
                  <div className={styles.kpiCard}>
                    <span className={styles.kpiLabel}>Đang xử lý</span>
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
                    <span className={styles.kpiLabel}>Tổng Convert</span>
                    <span className={styles.kpiValue}>
                      {analyticsData.funnel.converted_count}
                    </span>
                    <span className={styles.kpiSub}>
                      Mới: {analyticsData.funnel.converted_new_lead_count ?? 0} · NLĐ cũ:{" "}
                      {analyticsData.funnel.converted_recare_off_count ?? 0}
                    </span>
                  </div>
                  <div className={`${styles.kpiCard} ${styles.kpiCardHighlight}`}>
                    <span className={styles.kpiLabel}>% Tỷ lệ Convert</span>
                    <span className={styles.kpiValue}>
                      {analyticsData.funnel.conversion_rate_pct}%
                    </span>
                  </div>
                </section>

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

                {/* UX-7 Matrix: Nỗ lực Chăm sóc × Kết quả Convert theo nhân sự MKT */}
                <Card>
                  <CardHeader
                    title="Ma trận Nỗ lực Chăm sóc × Kết quả Convert theo nhân sự MKT"
                    description="So sánh khối lượng tiếp cận (gọi lần đầu, tương tác 2 chiều, lịch hẹn) với kết quả tuyển mới và tái chăm sóc NLĐ cũ."
                  />
                  {analyticsData.by_mkt_staff.length === 0 ? (
                    <EmptyState title="Chưa có dữ liệu nhân sự MKT trong kỳ báo cáo" />
                  ) : (
                    <ReportTableContainer>
                      <table className={REPORT_TABLE_CLASS}>
                        <thead className={REPORT_TABLE_HEAD_CLASS}>
                          <tr>
                            <th className={REPORT_TABLE_TH_CLASS}>Nhân sự MKT</th>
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
                              Convert Tuyển mới
                            </th>
                            <th className={`${REPORT_TABLE_TH_CLASS} text-right`}>
                              Convert NLĐ cũ OFF
                            </th>
                            <th className={`${REPORT_TABLE_TH_CLASS} text-right`}>
                              Tổng Convert
                            </th>
                            <th className={`${REPORT_TABLE_TH_CLASS} text-right`}>
                              % Tỷ lệ Convert
                            </th>
                          </tr>
                        </thead>
                        <tbody>
                          {analyticsData.by_mkt_staff.map((row) => (
                            <tr key={row.app_user_id} className={REPORT_TABLE_ROW_CLASS}>
                              <td
                                className={`${REPORT_TABLE_TD_CLASS} font-semibold text-[var(--navy)]`}
                              >
                                {row.display_name}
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
                          ))}
                        </tbody>
                      </table>
                    </ReportTableContainer>
                  )}
                </Card>

                {/* Breakdown Tables & Bars: Kênh nguồn, Chiến dịch, Dự án, Tag màu */}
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
                                  {row.converted_count} convert ({row.conversion_rate_pct}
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
                    <CardHeader title="Phân tích theo Chiến dịch" />
                    {analyticsData.by_campaign.length === 0 ? (
                      <EmptyState title="Chưa có dữ liệu chiến dịch" />
                    ) : (
                      <div className="space-y-3">
                        {analyticsData.by_campaign.map((row) => (
                          <div key={row.campaign_id} className="space-y-1">
                            <div className="flex items-center justify-between gap-2 text-sm">
                              <span className="truncate font-medium text-[var(--navy)]">
                                {row.campaign_name}{" "}
                                <span className="text-xs text-muted font-mono">
                                  ({row.campaign_code})
                                </span>
                              </span>
                              <span
                                className={`shrink-0 text-xs text-muted ${styles.tabNums}`}
                              >
                                {row.cycle_count} chu kỳ ·{" "}
                                <strong className="text-foreground">
                                  {row.converted_count} convert ({row.conversion_rate_pct}
                                  %)
                                </strong>
                              </span>
                            </div>
                            <div className={styles.barTrack}>
                              <div
                                className={styles.barFill}
                                style={{
                                  width: `${Math.round(
                                    (row.cycle_count / maxCampaignCycles) * 100,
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
                                  {row.converted_count} convert ({row.conversion_rate_pct}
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
                                  {row.converted_count} convert ({row.conversion_rate_pct}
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

      {/* Campaign Upsert Modal */}
      <FormDialog
        open={campaignDialogOpen}
        onOpenChange={setCampaignDialogOpen}
        title={editingCampaign ? "Cập nhật Chiến dịch CRM" : "Tạo Chiến dịch CRM mới"}
        closeDisabled={campBusy}
      >
        <form onSubmit={(e) => void handleSaveCampaign(e)} className="space-y-3.5">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className={styles.fieldGroup}>
              <label htmlFor="camp-code" className={styles.fieldLabel}>
                Mã chiến dịch *
              </label>
              <input
                id="camp-code"
                type="text"
                required
                className={`${styles.inputControl} font-mono`}
                placeholder="VD: RECARE-2026-Q4"
                value={campCode}
                onChange={(e) => setCampCode(e.target.value)}
              />
            </div>
            <div className={styles.fieldGroup}>
              <label htmlFor="camp-name" className={styles.fieldLabel}>
                Tên chiến dịch *
              </label>
              <input
                id="camp-name"
                type="text"
                required
                maxLength={160}
                className={styles.inputControl}
                placeholder="VD: Tái chăm sóc miền Bắc Q4"
                value={campName}
                onChange={(e) => setCampName(e.target.value)}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className={styles.fieldGroup}>
              <label htmlFor="camp-channel" className={styles.fieldLabel}>
                Kênh gợi ý
              </label>
              <select
                id="camp-channel"
                className={styles.inputControl}
                value={campChannelHint}
                onChange={(e) =>
                  setCampChannelHint(e.target.value as CrmSourceChannel | "")
                }
              >
                <option value="">Tất cả kênh</option>
                {CRM_SOURCE_CHANNELS.map((ch) => (
                  <option key={ch} value={ch}>
                    {SOURCE_CHANNEL_LABELS[ch]}
                  </option>
                ))}
              </select>
            </div>
            <div className={styles.fieldGroup}>
              <label htmlFor="camp-manager" className={styles.fieldLabel}>
                Phụ trách chiến dịch
              </label>
              <select
                id="camp-manager"
                className={styles.inputControl}
                value={campManagerId}
                onChange={(e) => setCampManagerId(e.target.value)}
              >
                <option value="">Không chỉ định</option>
                {(catalogs?.crm_assignees ?? []).map((u) => (
                  <option key={u.app_user_id} value={u.app_user_id}>
                    {u.display_name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className={styles.fieldGroup}>
              <label htmlFor="camp-project" className={styles.fieldLabel}>
                Dự án mục tiêu
              </label>
              <select
                id="camp-project"
                className={styles.inputControl}
                value={campProjectId}
                onChange={(e) => setCampProjectId(e.target.value)}
              >
                <option value="">Không cố định dự án</option>
                {(catalogs?.projects ?? []).map((prj) => (
                  <option key={prj.project_id} value={prj.project_id}>
                    {prj.display_name}
                  </option>
                ))}
              </select>
            </div>
            <div className={styles.fieldGroup}>
              <label htmlFor="camp-park" className={styles.fieldLabel}>
                Khu công nghiệp mục tiêu
              </label>
              <select
                id="camp-park"
                className={styles.inputControl}
                value={campParkId}
                onChange={(e) => setCampParkId(e.target.value)}
              >
                <option value="">Không cố định KCN</option>
                {(catalogs?.industrial_parks ?? []).map((ip) => (
                  <option key={ip.industrial_park_id} value={ip.industrial_park_id}>
                    {ip.display_name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <label className="inline-flex min-h-11 items-center gap-2 text-sm font-medium cursor-pointer">
            <input
              type="checkbox"
              className={styles.checkboxTouch}
              checked={campActive}
              onChange={(e) => setCampActive(e.target.checked)}
            />
            Chiến dịch đang hoạt động
          </label>

          <div className="flex justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="ghost"
              disabled={campBusy}
              onClick={() => setCampaignDialogOpen(false)}
            >
              Hủy
            </Button>
            <Button type="submit" variant="primary" loading={campBusy}>
              <Megaphone className="h-4 w-4" aria-hidden="true" />
              {editingCampaign ? "Lưu cập nhật" : "Tạo chiến dịch"}
            </Button>
          </div>
        </form>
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
            ? `Ứng viên: ${resolveDialog.item.contact_full_name} · NV MKT: ${resolveDialog.item.marketing_owner_display_name}`
            : undefined
        }
        closeDisabled={resolveBusy}
      >
        <form onSubmit={(e) => void handleSubmitResolve(e)} className="space-y-4">
          {resolveDialog?.decision === "APPROVE" ? (
            <StatusBanner tone="success">
              Xác nhận ghi công cho nhân viên MKT{" "}
              <strong>{resolveDialog.item.marketing_owner_display_name}</strong> đối chiếu với hồ sơ QLDA{" "}
              <strong>{resolveDialog.item.candidate_employee_code ?? "đã chọn"}</strong>.
            </StatusBanner>
          ) : (
            <StatusBanner tone="warning">
              <span className="inline-flex items-center gap-1.5">
                <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
                Yêu cầu đối soát ghi công này sẽ bị đánh dấu Từ chối và không tính convert cho ca này.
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
                placeholder="VD: HRPartner Tuyển dụng Miền Bắc"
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
                App ID (BI CRM) *
              </label>
              <input
                id="ch-app-id"
                type="text"
                required
                maxLength={128}
                className={`${styles.inputControl} font-mono`}
                placeholder="App ID dùng để gọi API gửi tin"
                value={chAppId}
                onChange={(e) => setChAppId(e.target.value)}
              />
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
