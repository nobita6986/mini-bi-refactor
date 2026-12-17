"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Bookmark,
  CheckSquare,
  Filter,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
  UserPlus,
  Users,
  X,
} from "lucide-react";

import { useOrgBranding } from "@/lib/appearance/branding-context";
import { EmptyState } from "@/components/reporting/empty-state";
import { ErrorState } from "@/components/reporting/error-state";
import { StatusBadge } from "@/components/ui/badge";
import { Button, buttonClasses } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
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
import { StatusBanner } from "@/components/ui/status-banner";
import type {
  CrmAccess,
  CrmCatalogs,
  CrmFilterPreset,
  CrmOffboardingAppliedPolicy,
  CrmOffboardingCandidate,
  CrmOffboardingListResponse,
  CrmPagination,
  CrmPolicyAndPresets,
  CrmPresetScope,
} from "@/lib/crm/crm-contract";
import {
  crmApiFetch,
  crmJsonRequest,
  formatHcmDateOnly,
  getOffboardingOriginBadge,
  newIdempotencyKey,
} from "./crm-client-helpers";
import { CrmProjectFilterCombobox } from "./crm-project-filter-combobox";
import styles from "./crm-management.module.css";

export type CrmPageAccessProp = {
  canAccess: boolean;
  canOperateLeads: boolean;
  canManageCrm: boolean;
  canResolveDisputes?: boolean;
  canViewBodAnalytics: boolean;
};

type EnqueueOffboardingResult = {
  enqueued_count: number;
  skipped_count: number;
  enqueued: Array<Record<string, unknown>>;
  skipped: Array<{ entry_id: string; reason: string }>;
};

type OffboardingOriginFilter = "" | "HRP_DIRECT" | "HRP_CTV" | "VENDOR";

type OffboardingFilterState = {
  min_off_days: string;
  recare_cooldown_days: string;
  excluded_keywords: string[];
  project_id: string;
  industrial_park_id: string;
  origin_kind: OffboardingOriginFilter;
  only_with_phone: boolean;
  search: string;
};

function parseOriginFilter(raw: unknown): OffboardingOriginFilter {
  if (raw === "HRP_DIRECT" || raw === "HRP_CTV" || raw === "VENDOR") {
    return raw;
  }
  return "";
}

const PAGE_SIZE = 20;

const SKIP_REASON_LABELS: Readonly<Record<string, string>> = {
  NOT_FOUND: "Không tìm thấy hồ sơ",
  CURRENTLY_ON: "Đang làm việc ON",
  PENDING_INTAKE: "Đang chờ xác nhận nhận việc",
  NOT_OFFBOARDED: "Chưa có sự kiện nghỉ việc",
  DO_NOT_CONTACT: "Đang bật Ngừng liên hệ",
  OPEN_CYCLE_EXISTS: "Đang có chu kỳ chăm sóc mở",
};

function isOffboardingPreset(preset: CrmFilterPreset): boolean {
  return preset.filter_payload?.kind === "OFFBOARDING_FILTER";
}

function parsePresetKeywords(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item === "string" && item.trim()) {
      out.push(item.trim());
    }
  }
  return out;
}

export function CrmReEngagementWorkspace({
  access,
  initialPolicyData,
  initialCatalogs,
  initialCandidates,
  initialAppliedPolicy,
}: {
  access: CrmPageAccessProp;
  initialPolicyData?: CrmPolicyAndPresets | null;
  initialCatalogs?: CrmCatalogs | null;
  initialCandidates?: CrmOffboardingCandidate[];
  initialAppliedPolicy?: CrmOffboardingAppliedPolicy | null;
}) {
  const notify = useNotify();
  const branding = useOrgBranding();
  const hasInitialBoot =
    initialPolicyData !== undefined && initialCatalogs !== undefined;
  const skipInitialBootRef = useRef(hasInitialBoot);

  const [fullAccess, setFullAccess] = useState<CrmAccess | null>(null);
  const [policyData, setPolicyData] = useState<CrmPolicyAndPresets | null>(
    initialPolicyData ?? null,
  );
  const [catalogs, setCatalogs] = useState<CrmCatalogs | null>(
    initialCatalogs ?? null,
  );
  const [bootError, setBootError] = useState<string | null>(null);
  const [bootLoading, setBootLoading] = useState(!hasInitialBoot);

  const [filters, setFilters] = useState<OffboardingFilterState>(() => ({
    min_off_days: initialPolicyData
      ? String(initialPolicyData.policy.default_offboarding_cooldown_days)
      : "",
    recare_cooldown_days: initialPolicyData
      ? String(initialPolicyData.policy.recare_cooldown_after_closed_cycle_days)
      : "",
    excluded_keywords: initialPolicyData
      ? [...initialPolicyData.policy.excluded_leave_reason_keywords]
      : [],
    project_id: "",
    industrial_park_id: "",
    origin_kind: "",
    only_with_phone: true,
    search: "",
  }));
  const [appliedFilters, setAppliedFilters] = useState<OffboardingFilterState | null>(null);
  const [newKeywordInput, setNewKeywordInput] = useState("");
  const [activePresetId, setActivePresetId] = useState<string | null>(null);

  const [page, setPage] = useState(1);
  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [candidates, setCandidates] = useState<CrmOffboardingCandidate[]>(
    initialCandidates ?? [],
  );
  const [pagination, setPagination] = useState<CrmPagination>({
    page: 1,
    page_size: PAGE_SIZE,
    total_count: initialCandidates?.length ?? 0,
    total_pages: 1,
  });
  const [appliedPolicy, setAppliedPolicy] = useState<CrmOffboardingAppliedPolicy | null>(
    initialAppliedPolicy ?? null,
  );

  const [selectedEntryIds, setSelectedEntryIds] = useState<string[]>([]);
  const [targetCampaignId, setTargetCampaignId] = useState("");
  const [enqueueBusy, setEnqueueBusy] = useState(false);
  const [lastEnqueueSummary, setLastEnqueueSummary] = useState<EnqueueOffboardingResult | null>(null);

  // Save preset dialog
  const [savePresetOpen, setSavePresetOpen] = useState(false);
  const [presetName, setPresetName] = useState("");
  const [presetScope, setPresetScope] = useState<CrmPresetScope>("PERSONAL");
  const [presetBusy, setPresetBusy] = useState(false);

  const canManage = fullAccess?.can_manage_crm ?? access.canManageCrm;
  const canSelfClaim =
    (fullAccess?.can_self_claim_queue ?? false) || canManage;

  const offboardingPresets = useMemo(
    () => (policyData?.presets ?? []).filter(isOffboardingPreset),
    [policyData],
  );

  const policyKeywords = useMemo(
    () => policyData?.policy.excluded_leave_reason_keywords ?? [],
    [policyData],
  );

  // Combine policy keywords and user-added temporary keywords so toggled-off policy chips remain clickable.
  const allChipKeywords = useMemo(() => {
    const merged: string[] = [];
    const seen = new Set<string>();
    for (const kw of [...policyKeywords, ...filters.excluded_keywords]) {
      const key = kw.toLocaleLowerCase("vi");
      if (!seen.has(key)) {
        seen.add(key);
        merged.push(kw);
      }
    }
    return merged;
  }, [policyKeywords, filters.excluded_keywords]);

  const loadCandidates = useCallback(
    async (nextFilters: OffboardingFilterState, targetPage: number) => {
      setListLoading(true);
      setListError(null);

      const params = new URLSearchParams();
      if (nextFilters.min_off_days.trim() !== "") {
        params.set("min_off_days", nextFilters.min_off_days.trim());
      }
      if (nextFilters.recare_cooldown_days.trim() !== "") {
        params.set("recare_cooldown_days", nextFilters.recare_cooldown_days.trim());
      }
      if (nextFilters.excluded_keywords.length > 0) {
        params.set("excluded_keywords", nextFilters.excluded_keywords.join(","));
      }
      if (nextFilters.project_id) {
        params.set("project_id", nextFilters.project_id);
      }
      if (nextFilters.industrial_park_id) {
        params.set("industrial_park_id", nextFilters.industrial_park_id);
      }
      if (nextFilters.origin_kind) {
        params.set("origin_kind", nextFilters.origin_kind);
      }
      params.set("only_with_phone", nextFilters.only_with_phone ? "true" : "false");
      if (nextFilters.search.trim() !== "") {
        params.set("search", nextFilters.search.trim());
      }
      params.set("page", String(targetPage));
      params.set("page_size", String(PAGE_SIZE));

      const res = await crmApiFetch<CrmOffboardingListResponse>(
        `/api/crm/offboarding?${params.toString()}`,
      );
      setListLoading(false);
      if (!res.ok) {
        setListError(res.message);
        return;
      }
      setCandidates(res.data.items);
      setPagination(res.data.pagination);
      setAppliedPolicy(res.data.applied_policy);
      setSelectedEntryIds([]);
    },
    [],
  );

  const reloadPolicyAndPresets = useCallback(async () => {
    const res = await crmApiFetch<CrmPolicyAndPresets>("/api/crm/policy");
    if (res.ok) {
      setPolicyData(res.data);
    }
    return res;
  }, []);

  useEffect(() => {
    if (skipInitialBootRef.current) {
      skipInitialBootRef.current = false;
      return;
    }
    let cancelled = false;
    async function bootstrap() {
      setBootLoading(true);
      setBootError(null);
      const [accessRes, policyRes, catalogRes] = await Promise.all([
        crmApiFetch<CrmAccess>("/api/crm/access"),
        crmApiFetch<CrmPolicyAndPresets>("/api/crm/policy"),
        crmApiFetch<CrmCatalogs>("/api/crm/catalogs"),
      ]);
      if (cancelled) return;

      if (accessRes.ok) {
        setFullAccess(accessRes.data);
      }
      if (!policyRes.ok) {
        setBootError(policyRes.message);
        setBootLoading(false);
        return;
      }
      if (!catalogRes.ok) {
        setBootError(catalogRes.message);
        setBootLoading(false);
        return;
      }

      setPolicyData(policyRes.data);
      setCatalogs(catalogRes.data);

      const initialFilter: OffboardingFilterState = {
        min_off_days: String(policyRes.data.policy.default_offboarding_cooldown_days),
        recare_cooldown_days: String(
          policyRes.data.policy.recare_cooldown_after_closed_cycle_days,
        ),
        excluded_keywords: [...policyRes.data.policy.excluded_leave_reason_keywords],
        project_id: "",
        industrial_park_id: "",
        origin_kind: "",
        only_with_phone: true,
        search: "",
      };
      setFilters(initialFilter);
      setAppliedFilters(initialFilter);
      setBootLoading(false);
      await loadCandidates(initialFilter, 1);
    }
    void bootstrap();
    return () => {
      cancelled = true;
    };
  }, [loadCandidates]);

  const handleApplyFilters = (event?: React.FormEvent) => {
    event?.preventDefault();
    setActivePresetId(null);
    setPage(1);
    setAppliedFilters(filters);
    void loadCandidates(filters, 1);
  };

  const handleResetToPolicyDefaults = () => {
    if (!policyData) return;
    const resetState: OffboardingFilterState = {
      min_off_days: String(policyData.policy.default_offboarding_cooldown_days),
      recare_cooldown_days: String(
        policyData.policy.recare_cooldown_after_closed_cycle_days,
      ),
      excluded_keywords: [...policyData.policy.excluded_leave_reason_keywords],
      project_id: "",
      industrial_park_id: "",
      origin_kind: "",
      only_with_phone: true,
      search: "",
    };
    setActivePresetId(null);
    setFilters(resetState);
    setAppliedFilters(resetState);
    setPage(1);
    void loadCandidates(resetState, 1);
  };

  const handleToggleKeyword = (kw: string) => {
    setActivePresetId(null);
    setFilters((prev) => {
      const exists = prev.excluded_keywords.some(
        (item) => item.toLocaleLowerCase("vi") === kw.toLocaleLowerCase("vi"),
      );
      return {
        ...prev,
        excluded_keywords: exists
          ? prev.excluded_keywords.filter(
              (item) => item.toLocaleLowerCase("vi") !== kw.toLocaleLowerCase("vi"),
            )
          : [...prev.excluded_keywords, kw],
      };
    });
  };

  const handleAddTempKeyword = () => {
    const trimmed = newKeywordInput.trim();
    if (!trimmed) return;
    setActivePresetId(null);
    setFilters((prev) => {
      const exists = prev.excluded_keywords.some(
        (item) => item.toLocaleLowerCase("vi") === trimmed.toLocaleLowerCase("vi"),
      );
      if (exists) return prev;
      return {
        ...prev,
        excluded_keywords: [...prev.excluded_keywords, trimmed],
      };
    });
    setNewKeywordInput("");
  };

  const handleClearKeywords = () => {
    setActivePresetId(null);
    setFilters((prev) => ({ ...prev, excluded_keywords: [] }));
  };

  const handleApplyPreset = (preset: CrmFilterPreset) => {
    const p = preset.filter_payload ?? {};
    const nextState: OffboardingFilterState = {
      min_off_days:
        typeof p.min_off_days === "number" || typeof p.min_off_days === "string"
          ? String(p.min_off_days)
          : filters.min_off_days,
      recare_cooldown_days:
        typeof p.recare_cooldown_days === "number" ||
        typeof p.recare_cooldown_days === "string"
          ? String(p.recare_cooldown_days)
          : filters.recare_cooldown_days,
      excluded_keywords: parsePresetKeywords(p.excluded_keywords),
      project_id: typeof p.project_id === "string" ? p.project_id : "",
      industrial_park_id:
        typeof p.industrial_park_id === "string" ? p.industrial_park_id : "",
      origin_kind: parseOriginFilter(p.origin_kind),
      only_with_phone:
        typeof p.only_with_phone === "boolean" ? p.only_with_phone : true,
      search: typeof p.search === "string" ? p.search : "",
    };
    setActivePresetId(preset.preset_id);
    setFilters(nextState);
    setAppliedFilters(nextState);
    setPage(1);
    void loadCandidates(nextState, 1);
  };

  const handleSavePreset = async (event: React.FormEvent) => {
    event.preventDefault();
    const trimmedName = presetName.trim();
    if (!trimmedName) {
      notify.error({ title: "Vui lòng nhập tên bộ lọc cần lưu." });
      return;
    }
    setPresetBusy(true);
    const res = await crmJsonRequest<CrmFilterPreset>("/api/crm/presets", {
      method: "POST",
      idempotencyKey: newIdempotencyKey("preset"),
      body: {
        name: trimmedName,
        scope_kind: canManage ? presetScope : "PERSONAL",
        filter_payload: {
          kind: "OFFBOARDING_FILTER",
          min_off_days: filters.min_off_days ? Number(filters.min_off_days) : null,
          recare_cooldown_days: filters.recare_cooldown_days
            ? Number(filters.recare_cooldown_days)
            : null,
          excluded_keywords: filters.excluded_keywords,
          project_id: filters.project_id || null,
          industrial_park_id: filters.industrial_park_id || null,
          origin_kind: filters.origin_kind || null,
          only_with_phone: filters.only_with_phone,
          search: filters.search.trim() || null,
        },
      },
    });
    setPresetBusy(false);
    if (!res.ok) {
      notify.error({ title: res.message });
      return;
    }
    notify.success({ title: `Đã lưu bộ lọc "${res.data.name}"` });
    setSavePresetOpen(false);
    setPresetName("");
    setActivePresetId(res.data.preset_id);
    await reloadPolicyAndPresets();
  };

  const handleDeletePreset = async (preset: CrmFilterPreset) => {
    const res = await crmJsonRequest<{ deleted: boolean }>(
      `/api/crm/presets/${preset.preset_id}`,
      {
        method: "DELETE",
        idempotencyKey: newIdempotencyKey("delpreset"),
        body: { expected_version: preset.version },
      },
    );
    if (!res.ok) {
      notify.error({ title: res.message });
      if (res.code === "VERSION_CONFLICT" || res.code === "PRESET_NOT_FOUND") {
        await reloadPolicyAndPresets();
      }
      return;
    }
    if (activePresetId === preset.preset_id) {
      setActivePresetId(null);
    }
    notify.info({ title: `Đã xóa bộ lọc "${preset.name}"` });
    await reloadPolicyAndPresets();
  };

  const allOnPageSelected =
    candidates.length > 0 &&
    candidates.every((c) => selectedEntryIds.includes(c.entry_id));

  const toggleSelectAllOnPage = () => {
    if (allOnPageSelected) {
      const pageIds = new Set(candidates.map((c) => c.entry_id));
      setSelectedEntryIds((prev) => prev.filter((id) => !pageIds.has(id)));
    } else {
      const merged = new Set(selectedEntryIds);
      for (const c of candidates) merged.add(c.entry_id);
      setSelectedEntryIds(Array.from(merged));
    }
  };

  const toggleCandidate = (entryId: string) => {
    setSelectedEntryIds((prev) =>
      prev.includes(entryId)
        ? prev.filter((id) => id !== entryId)
        : [...prev, entryId],
    );
  };

  const handleEnqueue = async (entryIds: string[], assignToSelf: boolean) => {
    if (entryIds.length === 0) return;
    if (entryIds.length > 50) {
      notify.warning({ title: "Mỗi lượt chỉ đưa tối đa 50 NLĐ vào kho." });
      return;
    }
    setEnqueueBusy(true);
    setLastEnqueueSummary(null);
    const res = await crmJsonRequest<EnqueueOffboardingResult>(
      "/api/crm/offboarding/enqueue",
      {
        method: "POST",
        idempotencyKey: newIdempotencyKey("enq"),
        body: {
          entry_ids: entryIds,
          assign_to_self: assignToSelf,
          target_project_id: null,
          target_industrial_park_id: null,
          campaign_id: targetCampaignId || null,
        },
      },
    );
    setEnqueueBusy(false);
    if (!res.ok) {
      notify.error({ title: res.message });
      return;
    }

    setLastEnqueueSummary(res.data);
    if (res.data.enqueued_count > 0) {
      const assignedCount = res.data.enqueued.filter(
        (item) => item.queue_state === "ASSIGNED",
      ).length;
      const queuedCount = res.data.enqueued.length - assignedCount;
      const notes: string[] = [];
      let title = `Đã đưa ${res.data.enqueued_count} NLĐ cũ vào Kho chờ`;
      if (assignToSelf) {
        if (assignedCount === 0 && queuedCount > 0) {
          title = `Đã đưa ${queuedCount} hồ sơ Vendor vào Kho NLĐ Vendor nghỉ`;
        } else if (assignedCount > 0 && queuedCount > 0) {
          title = `Đã nhận chăm sóc ngay ${assignedCount} NLĐ cũ`;
          notes.push(`${queuedCount} hồ sơ Vendor được đưa vào Kho NLĐ Vendor nghỉ.`);
        } else {
          title = `Đã nhận chăm sóc ngay ${res.data.enqueued_count} NLĐ cũ`;
        }
      }
      if (res.data.skipped_count > 0) {
        notes.push(`${res.data.skipped_count} hồ sơ được bỏ qua do điều kiện hiện tại.`);
      }
      notify.success({
        title,
        description: notes.length > 0 ? notes.join(" ") : undefined,
      });
    } else {
      notify.warning({
        title: "Không có hồ sơ nào được đưa vào kho",
        description: `${res.data.skipped_count} hồ sơ không đủ điều kiện tại thời điểm xử lý.`,
      });
    }

    const activeFilter = appliedFilters ?? filters;
    await loadCandidates(activeFilter, page);
  };

  if (bootLoading) {
    return (
      <PageShell>
        <PageHeader
          title="Tái chăm sóc NLĐ nghỉ"
          description="Đang tải cấu hình chính sách lọc và danh mục dự án..."
        />
        <Card>
          <div className="h-32 animate-pulse rounded-xl bg-surface-muted" />
        </Card>
      </PageShell>
    );
  }

  if (bootError) {
    return (
      <PageShell>
        <PageHeader title="Tái chăm sóc NLĐ nghỉ" />
        <ErrorState detail={bootError} />
      </PageShell>
    );
  }

  return (
    <PageShell>
      <PageHeader
        title="Tái chăm sóc NLĐ nghỉ"
        badge={
          <StatusBadge tone="primary" dot>
            {pagination.total_count} NLĐ đủ điều kiện
          </StatusBadge>
        }
        description="Lọc động người lao động đã nghỉ việc theo số ngày nghỉ, thời gian nghỉ giữa chu kỳ tái chăm sóc và từ khóa lý do nghỉ để đưa vào Kho chờ hoặc nhận chăm sóc ngay."
        actions={
          <>
            <Link
              href="/crm/leads?source_channel=OFFBOARDING"
              className={buttonClasses({ variant: "secondary", size: "md" })}
            >
              <Users className="h-4 w-4" aria-hidden="true" />
              Mở Kho Lead
            </Link>
            <Button
              variant="outline"
              size="md"
              onClick={() => void loadCandidates(appliedFilters ?? filters, page)}
              disabled={listLoading}
            >
              <RefreshCw
                className={listLoading ? "h-4 w-4 animate-spin" : "h-4 w-4"}
                aria-hidden="true"
              />
              Làm mới
            </Button>
          </>
        }
      />

      <div className={styles.workspace}>
        {/* Saved Preset Bar */}
        <section aria-label="Bộ lọc đã lưu" className={styles.presetBar}>
          <div className={styles.presetList}>
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-muted">
              <Bookmark className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
              Bộ lọc đã lưu:
            </span>
            {offboardingPresets.length === 0 ? (
              <span className="text-xs text-muted">
                Chưa có bộ lọc mẫu nào cho danh sách NLĐ nghỉ.
              </span>
            ) : (
              offboardingPresets.map((preset) => {
                const isActive = activePresetId === preset.preset_id;
                const canDelete =
                  preset.scope_kind === "PERSONAL" || canManage;
                return (
                  <div
                    key={preset.preset_id}
                    className={`${styles.presetItem} ${isActive ? styles.presetItemActive : ""}`}
                  >
                    <button
                      type="button"
                      className={styles.presetSelectBtn}
                      onClick={() => handleApplyPreset(preset)}
                    >
                      <span>{preset.name}</span>
                      <StatusBadge
                        tone={preset.scope_kind === "SHARED" ? "info" : "neutral"}
                      >
                        {preset.scope_kind === "SHARED" ? "Dùng chung" : "Cá nhân"}
                      </StatusBadge>
                    </button>
                    {canDelete ? (
                      <button
                        type="button"
                        aria-label={`Xóa bộ lọc ${preset.name}`}
                        title="Xóa bộ lọc"
                        className={styles.presetDeleteBtn}
                        onClick={() => void handleDeletePreset(preset)}
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    ) : null}
                  </div>
                );
              })
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="soft"
              size="sm"
              onClick={() => setSavePresetOpen(true)}
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              Lưu bộ lọc hiện tại
            </Button>
          </div>
        </section>

        {/* Dynamic Filter Form */}
        <form onSubmit={handleApplyFilters}>
          <FilterToolbar
            summary={
              <div className="flex flex-wrap items-center justify-between gap-2 w-full">
                <span>
                  {appliedPolicy ? (
                    <>
                      Đang áp dụng: nghỉ tối thiểu{" "}
                      <strong className={styles.tabNums}>
                        {appliedPolicy.min_off_days}
                      </strong>{" "}
                      ngày · chờ gọi lại{" "}
                      <strong className={styles.tabNums}>
                        {appliedPolicy.recare_cooldown_days}
                      </strong>{" "}
                      ngày · loại trừ{" "}
                      <strong className={styles.tabNums}>
                        {appliedPolicy.excluded_keywords.length}
                      </strong>{" "}
                      từ khóa
                      {appliedPolicy.only_with_phone ? " · chỉ hồ sơ có SĐT" : ""}
                    </>
                  ) : (
                    "Chưa có thông tin bộ lọc áp dụng."
                  )}
                </span>
                {filters.excluded_keywords.length === 0 &&
                policyKeywords.length > 0 ? (
                  <span className="text-amber-700 dark:text-amber-300">
                    Khi bỏ trống toàn bộ từ khóa, hệ thống áp dụng mặc định của Chính sách.
                  </span>
                ) : null}
              </div>
            }
            actions={
              <>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={handleResetToPolicyDefaults}
                >
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                  Mặc định chính sách
                </Button>
                <Button type="submit" variant="primary" size="md" loading={listLoading}>
                  <Filter className="h-4 w-4" aria-hidden="true" />
                  Áp dụng lọc
                </Button>
              </>
            }
          >
            <div className="space-y-3">
              <div className={styles.filterGrid}>
                <div className={styles.fieldGroup}>
                  <label htmlFor="re-min-off" className={styles.fieldLabel}>
                    Nghỉ tối thiểu (ngày)
                  </label>
                  <input
                    id="re-min-off"
                    type="number"
                    min={0}
                    max={365}
                    className={`${styles.inputControl} ${styles.tabNums}`}
                    value={filters.min_off_days}
                    onChange={(e) => {
                      setActivePresetId(null);
                      setFilters((prev) => ({ ...prev, min_off_days: e.target.value }));
                    }}
                  />
                </div>
                <div className={styles.fieldGroup}>
                  <label
                    htmlFor="re-cooldown"
                    className={styles.fieldLabel}
                    title="Số ngày tạm ẩn NLĐ sau khi vừa kết thúc một đợt chăm sóc để tránh gọi lặp lại"
                  >
                    Thời gian chờ gọi lại (ngày)
                  </label>
                  <input
                    id="re-cooldown"
                    type="number"
                    min={0}
                    max={365}
                    title="Số ngày tạm ẩn NLĐ sau khi vừa kết thúc một đợt chăm sóc để tránh gọi lặp lại"
                    className={`${styles.inputControl} ${styles.tabNums}`}
                    value={filters.recare_cooldown_days}
                    onChange={(e) => {
                      setActivePresetId(null);
                      setFilters((prev) => ({
                        ...prev,
                        recare_cooldown_days: e.target.value,
                      }));
                    }}
                  />
                </div>
                <div className={styles.fieldGroup}>
                  <label htmlFor="re-project" className={styles.fieldLabel}>
                    Dự án từng làm
                  </label>
                  <CrmProjectFilterCombobox
                    id="re-project"
                    dataTestId="crm-re-project-filter"
                    ariaLabel="Dự án từng làm"
                    allLabel="Tất cả dự án"
                    projects={catalogs?.projects ?? []}
                    value={filters.project_id}
                    onChange={(next) => {
                      setActivePresetId(null);
                      setFilters((prev) => ({ ...prev, project_id: next }));
                    }}
                  />
                </div>
                <div className={styles.fieldGroup}>
                  <label htmlFor="re-kcn" className={styles.fieldLabel}>
                    Khu công nghiệp (dự án cũ)
                  </label>
                  <select
                    id="re-kcn"
                    className={styles.inputControl}
                    value={filters.industrial_park_id}
                    onChange={(e) => {
                      setActivePresetId(null);
                      setFilters((prev) => ({
                        ...prev,
                        industrial_park_id: e.target.value,
                      }));
                    }}
                  >
                    <option value="">Tất cả KCN</option>
                    {(catalogs?.industrial_parks ?? []).map((ip) => (
                      <option key={ip.industrial_park_id} value={ip.industrial_park_id}>
                        {ip.display_name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 md:grid-cols-[minmax(11rem,14rem)_minmax(0,1fr)_auto] md:items-end">
                <div className={styles.fieldGroup}>
                  <label htmlFor="reengage-origin-filter" className={styles.fieldLabel}>
                    Nguồn đợt cũ
                  </label>
                  <select
                    id="reengage-origin-filter"
                    data-testid="crm-reengage-origin-filter"
                    className={styles.inputControl}
                    value={filters.origin_kind}
                    onChange={(e) => {
                      setActivePresetId(null);
                      setFilters((prev) => ({
                        ...prev,
                        origin_kind: parseOriginFilter(e.target.value),
                      }));
                    }}
                  >
                    <option value="">Tất cả</option>
                    <option value="HRP_DIRECT">{branding.shortName} trực tiếp</option>
                    <option value="HRP_CTV">CTV</option>
                    <option value="VENDOR">Vendor</option>
                  </select>
                </div>

                <div className={styles.fieldGroup}>
                  <label htmlFor="re-search" className={styles.fieldLabel}>
                    Tìm nhanh theo họ tên, mã NLD- / mã NV, hoặc số điện thoại
                  </label>
                  <div className="relative">
                    <Search
                      className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted"
                      aria-hidden="true"
                    />
                    <input
                      id="re-search"
                      type="text"
                      className={`${styles.inputControl} pl-9`}
                      placeholder="Ví dụ: Nguyễn Văn A, NLD-00123, 0909..."
                      value={filters.search}
                      onChange={(e) => {
                        setActivePresetId(null);
                        setFilters((prev) => ({ ...prev, search: e.target.value }));
                      }}
                    />
                  </div>
                </div>

                <label
                  htmlFor="re-only-with-phone"
                  className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-border bg-surface px-3 py-2 text-xs font-medium text-foreground cursor-pointer md:min-h-[2.375rem]"
                >
                  <input
                    id="re-only-with-phone"
                    type="checkbox"
                    data-testid="crm-reengagement-only-with-phone"
                    className={styles.checkboxTouch}
                    checked={filters.only_with_phone}
                    onChange={(e) => {
                      setActivePresetId(null);
                      setFilters((prev) => ({
                        ...prev,
                        only_with_phone: e.target.checked,
                      }));
                    }}
                  />
                  <span>Có số điện thoại</span>
                </label>
              </div>

              {/* Excluded leave reason keyword chips */}
              <div className={styles.chipSection}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className={styles.fieldLabel}>
                    Loại trừ lý do nghỉ (bấm để bật/tắt chip):
                  </span>
                  {filters.excluded_keywords.length > 0 ? (
                    <button
                      type="button"
                      onClick={handleClearKeywords}
                      className="text-xs font-medium text-primary hover:underline"
                    >
                      Xóa lựa chọn tạm thời
                    </button>
                  ) : null}
                </div>
                <div className={styles.chipRow}>
                  {allChipKeywords.map((kw) => {
                    const active = filters.excluded_keywords.some(
                      (item) =>
                        item.toLocaleLowerCase("vi") === kw.toLocaleLowerCase("vi"),
                    );
                    return (
                      <button
                        key={kw}
                        type="button"
                        aria-pressed={active}
                        onClick={() => handleToggleKeyword(kw)}
                        className={`${styles.keywordChip} ${
                          active
                            ? styles.keywordChipExcluded
                            : styles.keywordChipInactive
                        }`}
                      >
                        <span>{kw}</span>
                        {active ? (
                          <X className="h-3.5 w-3.5" aria-hidden="true" />
                        ) : null}
                      </button>
                    );
                  })}
                  <div className="inline-flex items-center gap-1.5">
                    <input
                      type="text"
                      aria-label="Thêm từ khóa loại trừ tạm thời"
                      placeholder="+ Từ khóa tạm..."
                      className={`${styles.inputControl} !w-40`}
                      value={newKeywordInput}
                      onChange={(e) => setNewKeywordInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          handleAddTempKeyword();
                        }
                      }}
                    />
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={handleAddTempKeyword}
                    >
                      Thêm
                    </Button>
                  </div>
                </div>
              </div>
            </div>
          </FilterToolbar>
        </form>

        {lastEnqueueSummary ? (
          <StatusBanner
            tone={lastEnqueueSummary.enqueued_count > 0 ? "success" : "warning"}
            title={`Kết quả xử lý: đã đưa ${lastEnqueueSummary.enqueued_count} hồ sơ · bỏ qua ${lastEnqueueSummary.skipped_count} hồ sơ`}
            onDismiss={() => setLastEnqueueSummary(null)}
          >
            {lastEnqueueSummary.skipped.length > 0 ? (
              <ul className="mt-1 list-disc space-y-0.5 pl-4 text-xs">
                {lastEnqueueSummary.skipped.slice(0, 5).map((item) => (
                  <li key={item.entry_id}>
                    {SKIP_REASON_LABELS[item.reason] ?? item.reason}
                  </li>
                ))}
              </ul>
            ) : null}
          </StatusBanner>
        ) : null}

        {listError ? <ErrorState detail={listError} /> : null}

        {/* Candidates Table / Mobile Cards */}
        {!listError && candidates.length === 0 && !listLoading ? (
          <EmptyState
            title="Không có NLĐ nghỉ nào phù hợp bộ lọc hiện tại"
            description="Thử giảm số ngày nghỉ tối thiểu hoặc điều chỉnh lại các chip từ khóa lý do nghỉ."
          />
        ) : (
          <DataTableContainer
            footer={
              <OffsetPager
                page={pagination.page}
                pageCount={Math.max(1, pagination.total_pages)}
                total={pagination.total_count}
                disabled={listLoading}
                onPageChange={(nextPage) => {
                  setPage(nextPage);
                  void loadCandidates(appliedFilters ?? filters, nextPage);
                }}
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
                        aria-label="Chọn tất cả NLĐ trên trang này"
                        checked={allOnPageSelected}
                        onChange={toggleSelectAllOnPage}
                      />
                    </label>
                  </th>
                  <th className={DATA_TABLE_TH_CLASS}>NLĐ & Mã hồ sơ</th>
                  <th className={DATA_TABLE_TH_CLASS}>Số điện thoại</th>
                  <th className={DATA_TABLE_TH_CLASS}>Dự án từng làm</th>
                  <th className={DATA_TABLE_TH_CLASS}>Ngày nghỉ</th>
                  <th className={DATA_TABLE_TH_CLASS}>Lý do nghỉ</th>
                  <th className={`${DATA_TABLE_TH_CLASS} text-right`}>Thao tác</th>
                </tr>
              </thead>
              <tbody>
                {candidates.map((row) => {
                  const isChecked = selectedEntryIds.includes(row.entry_id);
                  return (
                    <tr key={row.entry_id} className={DATA_TABLE_ROW_CLASS}>
                      <td data-label="Chọn" className={DATA_TABLE_TD_CLASS}>
                        <label className={styles.checkboxTouchWrap}>
                          <input
                            type="checkbox"
                            className={styles.checkboxTouch}
                            aria-label={`Chọn ${row.full_name}`}
                            checked={isChecked}
                            onChange={() => toggleCandidate(row.entry_id)}
                          />
                        </label>
                      </td>
                      <td data-card-header="true" className={DATA_TABLE_TD_CLASS}>
                        <div className="flex flex-col gap-0.5">
                          <span className="font-semibold text-[var(--navy)]">
                            {row.full_name}
                          </span>
                          <span className={`text-xs text-muted font-mono ${styles.tabNums}`}>
                            {row.worker_code ?? "Chưa có mã NLD"} · {row.employee_code}
                          </span>
                        </div>
                      </td>
                      <td data-label="SĐT" className={`${DATA_TABLE_TD_CLASS} font-mono ${styles.tabNums}`}>
                        {row.phone_normalized ?? (
                          <span className="text-muted">Chưa có SĐT</span>
                        )}
                      </td>
                      <td data-label="Dự án cũ" className={DATA_TABLE_TD_CLASS}>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span>{row.last_project_name}</span>
                          {(() => {
                            const partnerName =
                              row.offboarding_origin_kind === "VENDOR"
                                ? row.vendor_name
                                : row.offboarding_origin_kind === "HRP_CTV"
                                  ? row.collaborator_name
                                  : null;
                            const badge = getOffboardingOriginBadge(
                              row.offboarding_origin_kind,
                              partnerName,
                              { includeDirect: true, branding },
                            );
                            return badge ? (
                              <StatusBadge tone={badge.tone}>
                                {badge.label}
                                {badge.detail ? ` · ${badge.detail}` : ""}
                              </StatusBadge>
                            ) : null;
                          })()}
                        </div>
                      </td>
                      <td data-label="Ngày nghỉ" className={`${DATA_TABLE_TD_CLASS} ${styles.tabNums}`}>
                        <div className="flex flex-col">
                          <span>{formatHcmDateOnly(row.last_off_date)}</span>
                          <span className="text-xs text-muted">
                            {row.days_since_off} ngày trước
                          </span>
                        </div>
                      </td>
                      <td data-label="Lý do nghỉ" className={DATA_TABLE_TD_CLASS}>
                        <span className="line-clamp-2 max-w-xs text-xs text-muted">
                          {row.leave_reason_text ?? "Không ghi nhận"}
                        </span>
                      </td>
                      <td data-card-actions="true" className={DATA_TABLE_TD_CLASS}>
                        <RowActionCluster>
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={enqueueBusy}
                            onClick={() => void handleEnqueue([row.entry_id], false)}
                          >
                            Đưa vào Kho chờ
                          </Button>
                          {canSelfClaim ? (
                            <Button
                              variant="soft"
                              size="sm"
                              disabled={enqueueBusy}
                              onClick={() => void handleEnqueue([row.entry_id], true)}
                            >
                              Nhận ngay
                            </Button>
                          ) : null}
                        </RowActionCluster>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </DataTableContainer>
        )}

        {/* Action Bar: Campaign + Enqueue / Claim */}
        <section
          aria-label="Hành động đưa vào kho tái chăm sóc"
          className={styles.bulkActionBar}
        >
          <div className="space-y-1">
            <p className="inline-flex items-center gap-1.5 text-sm font-semibold text-[var(--navy)]">
              <CheckSquare className="h-4 w-4 text-primary" aria-hidden="true" />
              Đã chọn{" "}
              <span className={`text-primary ${styles.tabNums}`}>
                {selectedEntryIds.length}
              </span>{" "}
              NLĐ cũ (tối đa 50/lượt)
            </p>
            <p className="text-xs text-muted">
              Chọn chiến dịch (nếu có) trước khi đưa vào Kho chờ hoặc nhận chăm sóc trực tiếp.
            </p>
          </div>

          <div className={styles.bulkControls}>
            <div className={styles.fieldGroup}>
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="enq-campaign" className={styles.fieldLabel}>
                  Chiến dịch tái chăm sóc
                </label>
                {canManage ? (
                  <Link
                    href="/crm/management?tab=campaigns"
                    data-testid="crm-reengage-manage-campaigns-link"
                    className="text-xs font-medium text-primary hover:underline"
                  >
                    Quản lý chiến dịch →
                  </Link>
                ) : null}
              </div>
              <select
                id="enq-campaign"
                className={styles.inputControl}
                value={targetCampaignId}
                onChange={(e) => setTargetCampaignId(e.target.value)}
              >
                <option value="">Không gắn chiến dịch</option>
                {(catalogs?.active_campaigns ?? []).map((cm) => (
                  <option key={cm.campaign_id} value={cm.campaign_id}>
                    {cm.code} — {cm.name}
                  </option>
                ))}
              </select>
            </div>

            <Button
              variant="secondary"
              size="md"
              disabled={selectedEntryIds.length === 0 || enqueueBusy}
              loading={enqueueBusy}
              onClick={() => void handleEnqueue(selectedEntryIds, false)}
            >
              Đưa vào Kho chờ
            </Button>

            {canSelfClaim ? (
              <Button
                variant="primary"
                size="md"
                disabled={selectedEntryIds.length === 0 || enqueueBusy}
                loading={enqueueBusy}
                onClick={() => void handleEnqueue(selectedEntryIds, true)}
              >
                <UserPlus className="h-4 w-4" aria-hidden="true" />
                Nhận chăm sóc ngay cho tôi
              </Button>
            ) : null}
          </div>
        </section>
      </div>

      {/* Save Preset Dialog */}
      <FormDialog
        open={savePresetOpen}
        onOpenChange={setSavePresetOpen}
        title="Lưu bộ lọc NLĐ nghỉ"
        description="Lưu lại số ngày nghỉ, thời gian chờ gọi lại, điều kiện có SĐT và danh sách từ khóa loại trừ để dùng nhanh sau này."
        closeDisabled={presetBusy}
      >
        <form onSubmit={(e) => void handleSavePreset(e)} className="space-y-4">
          <div className={styles.fieldGroup}>
            <label htmlFor="preset-name-input" className={styles.fieldLabel}>
              Tên bộ lọc *
            </label>
            <input
              id="preset-name-input"
              type="text"
              maxLength={120}
              required
              className={styles.inputControl}
              placeholder="Ví dụ: NLĐ nghỉ > 90 ngày khu vực Bắc Ninh"
              value={presetName}
              onChange={(e) => setPresetName(e.target.value)}
            />
          </div>

          {canManage ? (
            <div className={styles.fieldGroup}>
              <label htmlFor="preset-scope-select" className={styles.fieldLabel}>
                Phạm vi sử dụng
              </label>
              <select
                id="preset-scope-select"
                className={styles.inputControl}
                value={presetScope}
                onChange={(e) => setPresetScope(e.target.value as CrmPresetScope)}
              >
                <option value="PERSONAL">Cá nhân (chỉ mình tôi)</option>
                <option value="SHARED">Dùng chung toàn đội CRM</option>
              </select>
            </div>
          ) : null}

          <div className="flex flex-wrap justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="ghost"
              disabled={presetBusy}
              onClick={() => setSavePresetOpen(false)}
            >
              Hủy
            </Button>
            <Button type="submit" variant="primary" loading={presetBusy}>
              Lưu bộ lọc
            </Button>
          </div>
        </form>
      </FormDialog>
    </PageShell>
  );
}
