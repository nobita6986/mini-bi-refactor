"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  Bookmark,
  Check,
  Copy,
  ExternalLink,
  Filter,
  LayoutGrid,
  Lock,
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
  formatCrmAttemptOutcomeLabel,
  type CrmAccess,
  type CrmAssignPoolBucket,
  type CrmCareCycleItem,
  type CrmCatalogs,
  type CrmFilterPreset,
  type CrmMutableStage,
  type CrmPagination,
  type CrmPolicyAndPresets,
  type CrmPoolBucket,
  type CrmQueueState,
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
  formatHcmDateTime,
  getOffboardingOriginBadge,
  newIdempotencyKey,
} from "./crm-client-helpers";
import { CrmDisputeDialog } from "./crm-dispute-dialog";
import { CrmLeadDrawer } from "./crm-lead-drawer";
import { CrmNewLeadDrawer } from "./crm-new-lead-drawer";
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
import { CrmTagBadge, CrmTagPickerPopover } from "./crm-tag-badge";
import styles from "./crm-shared.module.css";

type ViewMode = "table" | "kanban";

type LeadsFilterState = {
  queue_state: CrmQueueState | "";
  pool_bucket: CrmPoolBucket;
  stage: CrmStage | "";
  source_channel: CrmSourceChannel | "";
  assigned_app_user_id: string;
  target_project_id: string;
  campaign_id: string;
  search: string;
  only_overdue: boolean;
  only_new_inbound: boolean;
  only_reapplied_dnc: boolean;
  schedule_filter: CrmScheduleFilter | "";
  tag_ids: string[];
};

const EMPTY_FILTER: LeadsFilterState = {
  queue_state: "",
  pool_bucket: "GENERAL",
  stage: "",
  source_channel: "",
  assigned_app_user_id: "",
  target_project_id: "",
  campaign_id: "",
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
  if (upper === "VENDOR_OFFBOARDING") {
    return canManageCrm ? "VENDOR_OFFBOARDING" : "GENERAL";
  }
  if (upper === "ALL") return "ALL";
  return "GENERAL";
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
    queue_state: qs === "QUEUED" || qs === "ASSIGNED" || qs === "CLOSED" ? qs : "",
    pool_bucket: parseLeadsPoolBucketParam(params.get("pool_bucket"), canManageCrm),
    stage: (CRM_STAGES as readonly string[]).includes(st ?? "") ? (st as CrmStage) : "",
    source_channel: (CRM_SOURCE_CHANNELS as readonly string[]).includes(sc ?? "")
      ? (sc as CrmSourceChannel)
      : "",
    assigned_app_user_id: params.get("assigned_app_user_id") ?? "",
    target_project_id: params.get("target_project_id") ?? "",
    campaign_id: params.get("campaign_id") ?? "",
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
  const effectivePoolBucket: CrmPoolBucket =
    !options.canManageCrm && filters.pool_bucket === "VENDOR_OFFBOARDING"
      ? "GENERAL"
      : filters.pool_bucket;
  if (filters.queue_state) params.set("queue_state", filters.queue_state);
  params.set("pool_bucket", effectivePoolBucket);
  if (filters.stage) params.set("stage", filters.stage);
  if (filters.source_channel) params.set("source_channel", filters.source_channel);
  if (filters.assigned_app_user_id) {
    params.set("assigned_app_user_id", filters.assigned_app_user_id);
  }
  if (filters.target_project_id) {
    params.set("target_project_id", filters.target_project_id);
  }
  if (filters.campaign_id) params.set("campaign_id", filters.campaign_id);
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

export function CrmLeadsWorkspace({
  access,
  initialItems,
  initialPoolCounts,
}: {
  access: CrmServerAccess;
  initialItems?: CrmCareCycleItem[];
  initialPoolCounts?: {
    general_queued: number;
    vendor_offboarding_queued: number;
  } | null;
}) {
  const searchParams = useSearchParams();
  const notify = useNotify();

  const [viewMode, setViewMode] = useState<ViewMode>("table");
  const [filters, setFilters] = useState<LeadsFilterState>(() =>
    readInitialLeadsFilters(
      new URLSearchParams(searchParams.toString()),
      access.canManageCrm,
    ),
  );
  const [searchInput, setSearchInput] = useState(filters.search);
  const [page, setPage] = useState(1);
  const [showAdvancedFilters, setShowAdvancedFilters] = useState(false);

  const [items, setItems] = useState<CrmCareCycleItem[]>(initialItems ?? []);
  const [pagination, setPagination] = useState<CrmPagination>({
    page: 1,
    page_size: 20,
    total_count: initialItems?.length ?? 0,
    total_pages: 1,
  });
  const [loading, setLoading] = useState(initialItems === undefined);
  const [error, setError] = useState<string | null>(null);

  const [crmAccess, setCrmAccess] = useState<CrmAccess | null>(null);
  const [catalogs, setCatalogs] = useState<CrmCatalogs | null>(null);
  const [presets, setPresets] = useState<CrmFilterPreset[]>([]);
  const [queuedCount, setQueuedCount] = useState<number | null>(null);
  const [poolCounts, setPoolCounts] = useState<{
    general_queued: number;
    vendor_offboarding_queued: number;
  } | null>(initialPoolCounts ?? null);

  // Selection & bulk actions (UX-2 / UX-8)
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [bulkTagIds, setBulkTagIds] = useState<string[]>([]);
  const [bulkAssigneeId, setBulkAssigneeId] = useState<string>("");
  const [bulkBusy, setBulkBusy] = useState(false);

  // Drawers
  const [drawerCycleId, setDrawerCycleId] = useState<string | null>(
    searchParams.get("open_cycle_id"),
  );
  const [drawerFocusConvert, setDrawerFocusConvert] = useState<"convert" | null>(null);
  const [newLeadOpen, setNewLeadOpen] = useState(false);
  const [disputeOpen, setDisputeOpen] = useState(false);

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
      setQueuedCount(todayRes.data.counts.queued_available);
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
    const effectivePoolBucket: CrmPoolBucket =
      !canManageCrm && filters.pool_bucket === "VENDOR_OFFBOARDING"
        ? "GENERAL"
        : filters.pool_bucket;
    syncParam("queue_state", filters.queue_state || null);
    syncParam(
      "pool_bucket",
      effectivePoolBucket !== "GENERAL" ? effectivePoolBucket : null,
    );
    syncParam("stage", filters.stage || null);
    syncParam("source_channel", filters.source_channel || null);
    syncParam("assigned_app_user_id", filters.assigned_app_user_id || null);
    syncParam("target_project_id", filters.target_project_id || null);
    syncParam("campaign_id", filters.campaign_id || null);
    syncParam("search", filters.search.trim() || null);
    syncParam("only_overdue", filters.only_overdue ? "true" : null);
    syncParam("only_new_inbound", filters.only_new_inbound ? "true" : null);
    syncParam("only_reapplied_dnc", filters.only_reapplied_dnc ? "true" : null);
    syncParam("schedule_filter", filters.schedule_filter || null);
    syncParam(
      "tag_ids",
      filters.tag_ids.length > 0 ? filters.tag_ids.join(",") : null,
    );
    const qs = params.toString();
    const nextUrl = qs ? `${window.location.pathname}?${qs}` : window.location.pathname;
    if (nextUrl !== `${window.location.pathname}${window.location.search}`) {
      window.history.replaceState(window.history.state ?? null, "", nextUrl);
    }
  }, [canManageCrm, filters]);

  const loadLeads = useCallback(async () => {
    setLoading(true);
    setError(null);
    const qs = buildLeadsQueryString();
    const res = await crmApiFetch<{
      items: CrmCareCycleItem[];
      pagination: CrmPagination;
      pool_counts?: {
        general_queued: number;
        vendor_offboarding_queued: number;
      };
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

  const handleClaimSingle = async (item: CrmCareCycleItem) => {
    const key = newIdempotencyKey("claim1");
    const poolBucket: CrmAssignPoolBucket =
      canManageCrm &&
      (item.offboarding_origin_kind === "VENDOR" ||
        filters.pool_bucket === "VENDOR_OFFBOARDING")
        ? "VENDOR_OFFBOARDING"
        : "GENERAL";
    const res = await crmJsonRequest<{ affected_count: number }>("/api/crm/leads/assign", {
      method: "POST",
      body: {
        action: "CLAIM",
        care_cycle_ids: [item.care_cycle_id],
        pool_bucket: poolBucket,
        idempotency_key: key,
      },
      idempotencyKey: key,
    });
    if (!res.ok) {
      notify.error({ title: "Chưa nhận được lead", description: res.message });
      return;
    }
    if (res.data.affected_count === 0) {
      notify.warning({ title: "Lead này vừa được nhân sự khác nhận" });
    } else {
      notify.success({ title: "Đã nhận chăm sóc · Đã mở số điện thoại" });
    }
    refreshAll();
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

    if (targetStage === "CONVERTED") {
      setDrawerFocusConvert("convert");
      setDrawerCycleId(item.care_cycle_id);
      notify.info({
        title: "Chốt chuyển đổi để đưa vào Đã chuyển đổi",
        description: "Nhập CCCD 12 số để chốt nhận việc.",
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
      notify.error({ title: "Chưa lưu được preset", description: res.message });
      return;
    }
    notify.success({ title: `Đã lưu preset "${name}"` });
    setPresetName("");
    setSavingPresetOpen(false);
    void loadMetadata();
  };

  const handleApplyPreset = (preset: CrmFilterPreset) => {
    const p = preset.filter_payload as Partial<LeadsFilterState>;
    const next: LeadsFilterState = {
      queue_state: (p.queue_state as LeadsFilterState["queue_state"]) ?? "",
      pool_bucket: parseLeadsPoolBucketParam(
        typeof p.pool_bucket === "string" ? p.pool_bucket : undefined,
        canManageCrm,
      ),
      stage: (p.stage as LeadsFilterState["stage"]) ?? "",
      source_channel: (p.source_channel as LeadsFilterState["source_channel"]) ?? "",
      assigned_app_user_id: typeof p.assigned_app_user_id === "string" ? p.assigned_app_user_id : "",
      target_project_id: typeof p.target_project_id === "string" ? p.target_project_id : "",
      campaign_id: typeof p.campaign_id === "string" ? p.campaign_id : "",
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
      notify.error({ title: "Chưa xóa được preset", description: res.message });
      return;
    }
    notify.success({ title: `Đã xóa preset "${preset.name}"` });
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
          description="Lọc nhanh, ghi cuộc gọi / Zalo tại chỗ, gắn tag màu và chốt nhận việc cho NLĐ."
          actions={
            <>
              <div
                role="group"
                aria-label="Chế độ hiển thị"
                className="inline-flex rounded-full border border-border bg-surface p-0.5"
              >
                <button
                  type="button"
                  onClick={() => {
                    setViewMode("table");
                    setPage(1);
                  }}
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
                  onClick={() => {
                    setViewMode("kanban");
                    setPage(1);
                  }}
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
                  onClick={() => setDisputeOpen(true)}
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
              <span>Lưu preset</span>
            </Button>

            <Button type="button" variant="ghost" size="sm" onClick={resetFilters}>
              <span>Xóa lọc</span>
            </Button>
          </div>

          {/* 1-tap Filter Chips */}
          <div className={styles.chipBar}>
            <button
              type="button"
              data-active={filters.queue_state === "ASSIGNED"}
              onClick={() => {
                setFilters((prev) => ({
                  ...prev,
                  queue_state: prev.queue_state === "ASSIGNED" ? "" : "ASSIGNED",
                  pool_bucket: "GENERAL",
                }));
                setPage(1);
              }}
              className={styles.filterChip}
            >
              <span>Của tôi</span>
            </button>

            {(() => {
              const isGeneralPoolActive =
                filters.queue_state === "QUEUED" &&
                (!canManageCrm || filters.pool_bucket !== "VENDOR_OFFBOARDING");
              const generalCount = poolCounts?.general_queued ?? queuedCount;
              return (
                <button
                  type="button"
                  data-testid="crm-chip-general-pool"
                  data-active={isGeneralPoolActive}
                  onClick={() => {
                    setFilters((prev) => ({
                      ...prev,
                      queue_state: isGeneralPoolActive ? "" : "QUEUED",
                      pool_bucket: "GENERAL",
                    }));
                    setPage(1);
                  }}
                  className={styles.filterChip}
                >
                  <span>Kho chờ</span>
                  {generalCount !== null ? (
                    <span className={cn("opacity-85 font-semibold", styles.tabular)}>
                      ({generalCount})
                    </span>
                  ) : null}
                </button>
              );
            })()}

            {canManageCrm ? (
              (() => {
                const isVendorPoolActive =
                  filters.queue_state === "QUEUED" &&
                  filters.pool_bucket === "VENDOR_OFFBOARDING";
                const vendorCount = poolCounts?.vendor_offboarding_queued ?? 0;
                return (
                  <button
                    type="button"
                    data-testid="crm-chip-vendor-pool"
                    data-active={isVendorPoolActive}
                    onClick={() => {
                      setFilters((prev) => ({
                        ...prev,
                        queue_state: isVendorPoolActive ? "" : "QUEUED",
                        pool_bucket: isVendorPoolActive
                          ? "GENERAL"
                          : "VENDOR_OFFBOARDING",
                      }));
                      setPage(1);
                    }}
                    className={styles.filterChip}
                  >
                    <span>Kho NLĐ Vendor nghỉ</span>
                    <span className={cn("opacity-85 font-semibold", styles.tabular)}>
                      ({vendorCount})
                    </span>
                  </button>
                );
              })()
            ) : null}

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

          {/* Saved Presets Strip */}
          {presets.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1.5 border-t border-border pt-2.5 text-xs">
              <span className="text-[11px] font-medium text-muted mr-1">Preset lọc:</span>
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
                    aria-label={`Xóa preset ${preset.name}`}
                    onClick={() => void handleDeletePreset(preset)}
                    className="rounded-full p-1 text-muted hover:bg-surface hover:text-rose-600"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
              ))}
            </div>
          ) : null}

          {/* Save Preset Inline Bar */}
          {savingPresetOpen ? (
            <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-surface-muted p-2.5 text-xs">
              <input
                type="text"
                value={presetName}
                onChange={(e) => setPresetName(e.target.value)}
                placeholder="Tên preset (VD: Chờ gọi lại Bắc Ninh)..."
                className="min-w-[220px] flex-1 border px-3 py-1.5 text-xs"
              />
              {crmAccess?.can_manage_crm ? (
                <select
                  value={presetScope}
                  onChange={(e) => setPresetScope(e.target.value as "PERSONAL" | "SHARED")}
                  className="border px-2.5 py-1.5 text-xs"
                >
                  <option value="PERSONAL">Cá nhân</option>
                  <option value="SHARED">Dùng chung team</option>
                </select>
              ) : null}
              <Button
                type="button"
                variant="primary"
                size="sm"
                loading={presetBusy}
                onClick={handleSavePreset}
              >
                Lưu preset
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
            <div className="grid grid-cols-1 gap-2.5 border-t border-border pt-3 sm:grid-cols-2 lg:grid-cols-5 text-xs">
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

              <label className="space-y-1">
                <span className="font-medium text-muted">Dự án mục tiêu</span>
                <select
                  value={filters.target_project_id}
                  onChange={(e) => updateFilter("target_project_id", e.target.value)}
                  className="w-full border px-2.5 py-2 text-xs"
                >
                  <option value="">Tất cả dự án</option>
                  {(catalogs?.projects ?? []).map((p) => (
                    <option key={p.project_id} value={p.project_id}>
                      {p.display_name}
                    </option>
                  ))}
                </select>
              </label>

              <label className="space-y-1">
                <span className="font-medium text-muted">Chiến dịch</span>
                <select
                  value={filters.campaign_id}
                  onChange={(e) => updateFilter("campaign_id", e.target.value)}
                  className="w-full border px-2.5 py-2 text-xs"
                >
                  <option value="">Tất cả chiến dịch</option>
                  {(catalogs?.active_campaigns ?? []).map((cm) => (
                    <option key={cm.campaign_id} value={cm.campaign_id}>
                      {cm.name}
                    </option>
                  ))}
                </select>
              </label>

              {crmAccess?.can_manage_crm || access.canManageCrm ? (
                <label className="space-y-1">
                  <span className="font-medium text-muted">Nhân sự phụ trách</span>
                  <select
                    value={filters.assigned_app_user_id}
                    onChange={(e) => updateFilter("assigned_app_user_id", e.target.value)}
                    className="w-full border px-2.5 py-2 text-xs"
                  >
                    <option value="">Tất cả nhân sự</option>
                    {(catalogs?.crm_assignees ?? []).map((u) => (
                      <option key={u.app_user_id} value={u.app_user_id}>
                        {u.display_name}
                      </option>
                    ))}
                  </select>
                </label>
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
                  <select
                    value={bulkAssigneeId}
                    onChange={(e) => setBulkAssigneeId(e.target.value)}
                    className="border px-2.5 py-1.5 text-xs"
                    aria-label="Chọn nhân sự chuyển giao"
                  >
                    <option value="">— Chia / Chuyển cho —</option>
                    {(catalogs?.crm_assignees ?? []).map((u) => (
                      <option key={u.app_user_id} value={u.app_user_id}>
                        {u.display_name}
                      </option>
                    ))}
                  </select>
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
              description="Thử xóa bớt bộ lọc, kiểm tra Kho chờ hoặc thêm lead mới."
            />
          </div>
        ) : viewMode === "kanban" ? (
          <div className={styles.kanbanScroller}>
            <div className={styles.kanbanBoard}>
              {CRM_KANBAN_STAGES.map((stage) => {
                const colItems = kanbanGroups.get(stage) ?? [];
                const overdueInCol = colItems.filter((c) =>
                  isOverdueIso(c.next_action_due_at),
                ).length;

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
                          <StatusBadge tone="danger" className={styles.tabular}>
                            {overdueInCol} trễ
                          </StatusBadge>
                        ) : null}
                        <StatusBadge tone="neutral" className={styles.tabular}>
                          {colItems.length}
                        </StatusBadge>
                      </div>
                    </div>

                    <div className="flex flex-col gap-2">
                      {colItems.map((item) => {
                        const overdue = isOverdueIso(item.next_action_due_at);
                        const canMutateTags = canActorMutateCycleTags({
                          canManageCrm,
                          queueState: item.queue_state,
                          phoneMasked: item.phone_masked,
                        });
                        const canQuickMoveStage = canActorQuickMoveCycleStage({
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
                            </div>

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

                            {item.target_project_name || item.target_industrial_park_name ? (
                              <p className="text-[11px] text-muted truncate">
                                {[item.target_project_name, item.target_industrial_park_name]
                                  .filter(Boolean)
                                  .join(" · ")}
                              </p>
                            ) : null}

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

                            {item.next_action_due_at ? (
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
                            ) : null}

                            <div className={styles.kanbanCardFooter}>
                              <span className="truncate min-w-0">
                                {item.assigned_display_name ?? "Kho chờ"}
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
                                {CRM_KANBAN_STAGES.map((st) => (
                                  <option key={st} value={st}>
                                    {CRM_STAGE_LABELS[st]}
                                  </option>
                                ))}
                              </select>
                            </div>

                            <div className={styles.kanbanCardActions}>
                              {item.phone_masked ? (
                                <Button
                                  type="button"
                                  variant="primary"
                                  size="sm"
                                  onClick={() => void handleClaimSingle(item)}
                                  className="w-full"
                                >
                                  <Lock className="h-3 w-3" />
                                  <span>Nhận chăm sóc</span>
                                </Button>
                              ) : (
                                <>
                                  {telHref ? (
                                    <a
                                      href={telHref}
                                      className={buttonClasses({ variant: "primary", size: "sm" })}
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
                                      className={buttonClasses({ variant: "outline", size: "sm" })}
                                    >
                                      <ExternalLink className="h-3 w-3" />
                                      <span>Zalo</span>
                                    </a>
                                  ) : null}
                                  <CrmQuickLogPopover
                                    careCycleId={item.care_cycle_id}
                                    version={item.version}
                                    currentStage={item.stage}
                                    availableTags={activeTags}
                                    selectedTagIds={item.tags.map((t) => t.tag_id)}
                                    onSaved={refreshAll}
                                  />
                                </>
                              )}
                            </div>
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
                    const overdue = isOverdueIso(item.next_action_due_at);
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
                                  <span>Copy</span>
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
                              {originBadge ? (
                                <StatusBadge tone={originBadge.tone}>
                                  {originBadge.label}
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
                            <p className="text-xs text-foreground">
                              {item.target_project_name ??
                                item.target_industrial_park_name ??
                                "Chưa chọn dự án"}
                            </p>
                          </div>
                        </td>

                        <td data-label="Giai đoạn & Kết quả" className="px-3 py-3 align-top">
                          <div className="space-y-1">
                            <StatusBadge
                              tone={
                                item.stage === "CONVERTED"
                                  ? "success"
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
                            <p className="font-medium text-foreground">
                              {item.assigned_display_name ?? "Kho chờ"}
                            </p>
                            {item.next_action_due_at ? (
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
                            ) : (
                              <p className="text-[11px] text-muted">Chưa đặt lịch</p>
                            )}
                          </div>
                        </td>

                        <td data-card-actions="true" className="px-3 py-3 align-top text-right">
                          <div className="flex flex-wrap items-center justify-end gap-1.5">
                            {item.phone_masked ? (
                              <Button
                                type="button"
                                variant="primary"
                                size="sm"
                                onClick={() => void handleClaimSingle(item)}
                              >
                                <Lock className="h-3.5 w-3.5" />
                                <span>Nhận chăm sóc</span>
                              </Button>
                            ) : (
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
                                  availableTags={activeTags}
                                  selectedTagIds={item.tags.map((t) => t.tag_id)}
                                  onSaved={refreshAll}
                                />
                              </>
                            )}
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
        onOpenChange={setDisputeOpen}
      />
    </PageShell>
  );
}
