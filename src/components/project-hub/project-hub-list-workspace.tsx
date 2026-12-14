"use client";

import {
  Briefcase,
  Building2,
  MapPin,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  UsersRound,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";

import { AccessDenied, AccountUnavailable } from "@/components/auth/access-denied";
import { EmptyState } from "@/components/reporting/empty-state";
import { ErrorState } from "@/components/reporting/error-state";
import { StatusBadge } from "@/components/ui/badge";
import { Button, buttonClasses } from "@/components/ui/button";
import {
  CatalogFilterCombobox,
  type CatalogFilterOption,
} from "@/components/ui/catalog-filter-combobox";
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
import {
  PROJECT_HUB_LIFECYCLE_STATUSES,
  PROJECT_HUB_NOTES_MAX_LENGTH,
  PROJECT_HUB_PRIORITY_LEVELS,
  PROJECT_HUB_REASON_MAX_LENGTH,
  PROJECT_HUB_REHIRE_POLICIES,
  PROJECT_HUB_TEXT_MAX_LENGTH,
  projectProjectHubCreateResult,
  projectProjectHubFilterCatalogs,
  projectProjectHubListResult,
  type ProjectHubFilterCatalogs,
  type ProjectHubLifecycleGroup,
  type ProjectHubLifecycleStatus,
  type ProjectHubListItem,
  type ProjectHubListResult,
  type ProjectHubPriorityLevel,
  type ProjectHubRehirePolicy,
} from "@/lib/project-hub/project-hub-contract";
import { cn } from "@/lib/utils";

import styles from "./project-hub.module.css";
import {
  buildCreateProjectPayload,
  buildProjectHubListUrl,
  classifyProjectHubApiFailure,
  createClientIdempotencyKey,
  EMPTY_PROJECT_HUB_FILTERS,
  extractProjectHubEnvelopeData,
  filterIndustrialParksByProvince,
  hasActiveProjectHubFilters,
  INITIAL_CREATE_PROJECT_DRAFT,
  lifecycleStatusBadgeMeta,
  priorityLevelBadgeMeta,
  PROJECT_HUB_PAGE_SIZE,
  rehirePolicyBadgeMeta,
  type CreateProjectFormDraft,
  type ProjectHubListFilterState,
} from "./project-hub-ui-model";

const INPUT_CLASS =
  "h-11 w-full rounded-lg border border-border bg-surface px-3 text-sm text-foreground " +
  "placeholder:text-muted focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring/30 " +
  "disabled:cursor-not-allowed disabled:opacity-60";

function useOptionalAppRouter() {
  try {
    return useRouter();
  } catch {
    return null;
  }
}

export type ProjectHubListInitialTestState = {
  readonly catalogs?: ProjectHubFilterCatalogs | null;
  readonly listData?: ProjectHubListResult | null;
  readonly filters?: ProjectHubListFilterState;
  readonly loading?: boolean;
  readonly error?: string | null;
  readonly accessLoss?: "unauthenticated" | "forbidden" | "account_unavailable" | null;
  readonly createDialogOpen?: boolean;
};

function renderManagersSummary(item: ProjectHubListItem): string {
  if (item.active_managers.length === 0) return "Chưa gán QLDA";
  if (item.active_managers.length <= 2) {
    return item.active_managers.map((m) => m.display_name).join(", ");
  }
  return `${item.active_managers[0].display_name} +${item.active_managers.length - 1}`;
}

export function ProjectHubListWorkspace({
  initialTestState,
}: {
  initialTestState?: ProjectHubListInitialTestState;
} = {}) {
  const notify = useNotify();
  const router = useOptionalAppRouter();

  const [catalogs, setCatalogs] = useState<ProjectHubFilterCatalogs | null>(
    initialTestState?.catalogs ?? null,
  );
  const [listData, setListData] = useState<ProjectHubListResult | null>(
    initialTestState?.listData ?? null,
  );
  const [filters, setFilters] = useState<ProjectHubListFilterState>(
    initialTestState?.filters ?? EMPTY_PROJECT_HUB_FILTERS,
  );
  const [searchInput, setSearchInput] = useState(
    initialTestState?.filters?.search ?? "",
  );
  const [loading, setLoading] = useState(
    initialTestState?.loading ?? (initialTestState?.listData ? false : true),
  );
  const [error, setError] = useState<string | null>(initialTestState?.error ?? null);
  const [accessLoss, setAccessLoss] = useState<
    "unauthenticated" | "forbidden" | "account_unavailable" | null
  >(initialTestState?.accessLoss ?? null);
  const [reloadTick, setReloadTick] = useState(0);

  // Create dialog state
  const [createOpen, setCreateOpen] = useState(initialTestState?.createDialogOpen ?? false);
  const [createDraft, setCreateDraft] = useState<CreateProjectFormDraft>(
    INITIAL_CREATE_PROJECT_DRAFT,
  );
  const [createBusy, setCreateBusy] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [createIdempotencyKey, setCreateIdempotencyKey] = useState(() =>
    createClientIdempotencyKey(),
  );
  const listReqSeqRef = useRef(0);

  // Debounce search input -> filters.search
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setFilters((prev) =>
        prev.search === searchInput ? prev : { ...prev, search: searchInput, page: 1 },
      );
    }, 280);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  // Fetch filter catalogs once on mount
  useEffect(() => {
    if (initialTestState?.catalogs !== undefined) return;
    const controller = new AbortController();
    void (async () => {
      try {
        const res = await fetch("/api/projects/catalogs", {
          method: "GET",
          cache: "no-store",
          signal: controller.signal,
          headers: { Accept: "application/json" },
        });
        const payload: unknown = await res.json().catch(() => null);
        if (controller.signal.aborted) return;
        if (!res.ok) {
          const failure = classifyProjectHubApiFailure(res.status, payload);
          if (failure.kind === "unauthenticated") setAccessLoss("unauthenticated");
          else if (failure.kind === "forbidden") {
            setAccessLoss(
              failure.code === "ACTOR_NOT_AVAILABLE" ? "account_unavailable" : "forbidden",
            );
          }
          return;
        }
        const parsed = extractProjectHubEnvelopeData(payload, projectProjectHubFilterCatalogs);
        if (parsed) setCatalogs(parsed);
      } catch {
        // Ignore abort / let list request surface network error
      }
    })();
    return () => controller.abort();
  }, [initialTestState?.catalogs, reloadTick]);

  // Fetch paginated project list whenever filters change
  useEffect(() => {
    if (initialTestState?.listData !== undefined && reloadTick === 0) return;
    const reqSeq = ++listReqSeqRef.current;
    const controller = new AbortController();

    void (async () => {
      setLoading(true);
      setError(null);
      try {
        const url = buildProjectHubListUrl(filters, PROJECT_HUB_PAGE_SIZE);
        const res = await fetch(url, {
          method: "GET",
          cache: "no-store",
          signal: controller.signal,
          headers: { Accept: "application/json" },
        });
        const payload: unknown = await res.json().catch(() => null);
        if (controller.signal.aborted || reqSeq !== listReqSeqRef.current) return;

        if (!res.ok) {
          const failure = classifyProjectHubApiFailure(res.status, payload);
          if (failure.kind === "unauthenticated") {
            setAccessLoss("unauthenticated");
          } else if (failure.kind === "forbidden") {
            setAccessLoss(
              failure.code === "ACTOR_NOT_AVAILABLE" ? "account_unavailable" : "forbidden",
            );
          } else {
            setError(failure.message);
          }
          setLoading(false);
          return;
        }

        const parsed = extractProjectHubEnvelopeData(payload, projectProjectHubListResult);
        if (!parsed) {
          setError("Dữ liệu danh sách dự án trả về không đúng định dạng quy định.");
          setLoading(false);
          return;
        }
        setListData(parsed);
        setLoading(false);
      } catch {
        if (controller.signal.aborted || reqSeq !== listReqSeqRef.current) return;
        setError("Không thể kết nối máy chủ để tải danh sách dự án.");
        setLoading(false);
      }
    })();

    return () => controller.abort();
  }, [filters, initialTestState?.listData, reloadTick]);

  const permissions = listData?.permissions ?? catalogs?.permissions ?? null;
  const canCreateProject = permissions?.can_create_project === true;
  const facets = listData?.facets ?? null;
  const items = listData?.items ?? [];

  const provinceOptions = useMemo<CatalogFilterOption[]>(
    () =>
      (catalogs?.provinces ?? [])
        .filter((p) => p.active || p.province_id === filters.provinceId)
        .map((p) => ({
          id: p.province_id,
          label: p.display_name,
          keywords: p.province_code,
        })),
    [catalogs?.provinces, filters.provinceId],
  );

  const filterParkOptions = useMemo<CatalogFilterOption[]>(
    () =>
      filterIndustrialParksByProvince(catalogs?.industrial_parks ?? [], filters.provinceId)
        .filter((k) => k.active || k.industrial_park_id === filters.industrialParkId)
        .map((k) => ({
          id: k.industrial_park_id,
          label: k.display_name,
          keywords: k.industrial_park_code,
        })),
    [catalogs?.industrial_parks, filters.provinceId, filters.industrialParkId],
  );

  const managerOptions = useMemo<CatalogFilterOption[]>(
    () =>
      (catalogs?.manager_candidates ?? []).map((m) => ({
        id: m.recruiter_id,
        label: m.personnel_code ? `${m.display_name} · ${m.personnel_code}` : m.display_name,
        keywords: m.personnel_position ?? undefined,
      })),
    [catalogs?.manager_candidates],
  );

  const createProvinceOptions = useMemo<CatalogFilterOption[]>(
    () =>
      (catalogs?.provinces ?? [])
        .filter((p) => p.active)
        .map((p) => ({
          id: p.province_id,
          label: p.display_name,
          keywords: p.province_code,
        })),
    [catalogs?.provinces],
  );

  const createParkOptions = useMemo<CatalogFilterOption[]>(
    () =>
      filterIndustrialParksByProvince(
        catalogs?.industrial_parks ?? [],
        createDraft.defaultProvinceId,
        { activeOnly: true },
      ).map((k) => ({
        id: k.industrial_park_id,
        label: k.display_name,
        keywords: k.industrial_park_code,
      })),
    [catalogs?.industrial_parks, createDraft.defaultProvinceId],
  );

  const toggleLifecycleGroup = useCallback((group: Exclude<ProjectHubLifecycleGroup, "ALL">) => {
    setFilters((prev) => ({
      ...prev,
      lifecycleGroup: prev.lifecycleGroup === group ? "ALL" : group,
      page: 1,
    }));
  }, []);

  const resetAllFilters = useCallback(() => {
    setSearchInput("");
    setFilters(EMPTY_PROJECT_HUB_FILTERS);
  }, []);

  const openCreateDialog = useCallback(() => {
    setCreateDraft(INITIAL_CREATE_PROJECT_DRAFT);
    setCreateError(null);
    setCreateIdempotencyKey(createClientIdempotencyKey());
    setCreateOpen(true);
  }, []);

  const handleCreateSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (createBusy) return;
    setCreateError(null);

    const built = buildCreateProjectPayload(createDraft, createIdempotencyKey);
    if (!built.ok) {
      setCreateError(built.message);
      return;
    }

    setCreateBusy(true);
    try {
      const res = await fetch("/api/projects", {
        method: "POST",
        cache: "no-store",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          "Idempotency-Key": createIdempotencyKey,
        },
        body: JSON.stringify(built.body),
      });
      const payload: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        const failure = classifyProjectHubApiFailure(res.status, payload);
        if (failure.rotateIdempotencyKey) {
          setCreateIdempotencyKey(createClientIdempotencyKey());
        }
        setCreateError(failure.message);
        setCreateBusy(false);
        return;
      }

      const created = extractProjectHubEnvelopeData(payload, projectProjectHubCreateResult);
      if (!created) {
        setCreateError("Phản hồi tạo dự án không đúng định dạng quy định.");
        setCreateBusy(false);
        return;
      }

      setCreateBusy(false);
      setCreateOpen(false);
      notify.success({
        title: `Đã tạo dự án ${created.display_name}`,
        description: `Mã dự án: ${created.project_id}`,
      });
      if (router) {
        router.push(`/projects/${encodeURIComponent(created.project_id)}`);
      } else {
        setReloadTick((t) => t + 1);
      }
    } catch {
      setCreateBusy(false);
      setCreateError("Mất kết nối mạng khi tạo dự án. Bạn có thể bấm lưu lại an toàn.");
    }
  };

  if (accessLoss === "unauthenticated") {
    return (
      <PageShell>
        <StatusBanner tone="warning" title="Phiên đăng nhập đã hết hạn">
          Vui lòng{" "}
          <Link href="/login?next=%2Fprojects" className="font-semibold underline">
            đăng nhập lại
          </Link>{" "}
          để tiếp tục sử dụng Trung tâm Dự án.
        </StatusBanner>
      </PageShell>
    );
  }
  if (accessLoss === "account_unavailable") {
    return <AccountUnavailable />;
  }
  if (accessLoss === "forbidden") {
    return <AccessDenied />;
  }

  const totalFiltered = facets?.filtered_count ?? 0;
  const pageCount = Math.max(1, Math.ceil(totalFiltered / PROJECT_HUB_PAGE_SIZE));
  const filtersActive = hasActiveProjectHubFilters(filters);

  return (
    <PageShell dataTestId="project-hub-list-page">
      <PageHeader
        eyebrow="Quản trị vận hành · Trung tâm Dự án 360"
        title="Danh sách dự án"
        badge={
          facets ? (
            <StatusBadge tone="primary" dataTestId="project-hub-total-badge">
              {facets.total_count} dự án
            </StatusBadge>
          ) : null
        }
        description="Theo dõi trạng thái vận hành, tọa độ GPS chấm công, đội ngũ phụ trách và đi thẳng vào hồ sơ 360° từng dự án."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="secondary"
              onClick={() => setReloadTick((t) => t + 1)}
              disabled={loading}
              data-testid="project-hub-refresh-btn"
            >
              <RefreshCw className={cn("h-4 w-4", loading && "animate-spin")} aria-hidden="true" />
              Làm mới
            </Button>
            {canCreateProject ? (
              <Button
                type="button"
                variant="primary"
                onClick={openCreateDialog}
                data-testid="project-hub-create-btn"
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                Tạo dự án mới
              </Button>
            ) : null}
          </div>
        }
      />

      {/* 4 Interactive KPI Cards */}
      <section
        aria-label="Tổng quan trạng thái dự án"
        className="grid grid-cols-2 gap-3 lg:grid-cols-4"
        data-testid="project-hub-kpi-grid"
      >
        <button
          type="button"
          data-bi-kpi="true"
          data-active={filters.lifecycleGroup === "ACTIVE"}
          data-testid="project-hub-kpi-active"
          className={styles.kpiCard}
          onClick={() => toggleLifecycleGroup("ACTIVE")}
        >
          <span data-bi-kpi-label="true" className={styles.kpiLabel}>
            Đang hoạt động
          </span>
          <span data-bi-kpi-value="true" className={styles.kpiValue}>
            {facets ? facets.active_count : "—"}
          </span>
          <span className="text-[11px] text-muted">
            {filters.lifecycleGroup === "ACTIVE" ? "Đang lọc nhóm này" : "Nhấn để lọc"}
          </span>
        </button>

        <button
          type="button"
          data-bi-kpi="true"
          data-active={filters.lifecycleGroup === "PREPARING"}
          data-testid="project-hub-kpi-preparing"
          className={styles.kpiCard}
          onClick={() => toggleLifecycleGroup("PREPARING")}
        >
          <span data-bi-kpi-label="true" className={styles.kpiLabel}>
            Sắp triển khai
          </span>
          <span data-bi-kpi-value="true" className={styles.kpiValue}>
            {facets ? facets.preparing_count : "—"}
          </span>
          <span className="text-[11px] text-muted">
            {filters.lifecycleGroup === "PREPARING" ? "Đang lọc nhóm này" : "Nhấn để lọc"}
          </span>
        </button>

        <button
          type="button"
          data-bi-kpi="true"
          data-active={filters.lifecycleGroup === "INACTIVE_OR_CLOSED"}
          data-testid="project-hub-kpi-inactive"
          className={styles.kpiCard}
          onClick={() => toggleLifecycleGroup("INACTIVE_OR_CLOSED")}
        >
          <span data-bi-kpi-label="true" className={styles.kpiLabel}>
            Tạm ngưng / Đã đóng
          </span>
          <span data-bi-kpi-value="true" className={styles.kpiValue}>
            {facets ? facets.inactive_or_closed_count : "—"}
          </span>
          <span className="text-[11px] text-muted">
            {filters.lifecycleGroup === "INACTIVE_OR_CLOSED"
              ? "Đang lọc nhóm này"
              : "Nhấn để lọc"}
          </span>
        </button>

        <button
          type="button"
          data-bi-kpi="true"
          data-active={filters.onlyMyProjects}
          data-testid="project-hub-kpi-mine"
          className={styles.kpiCard}
          onClick={() =>
            setFilters((prev) => ({
              ...prev,
              onlyMyProjects: !prev.onlyMyProjects,
              page: 1,
            }))
          }
        >
          <span data-bi-kpi-label="true" className={styles.kpiLabel}>
            Dự án của tôi
          </span>
          <span data-bi-kpi-value="true" className={styles.kpiValue}>
            {facets ? facets.my_projects_count : "—"}
          </span>
          <span className="text-[11px] text-muted">
            {filters.onlyMyProjects ? "Đang lọc dự án phụ trách" : "Nhấn để lọc"}
          </span>
        </button>
      </section>

      {/* Compact Filter Card */}
      <FilterToolbar
        dataTestId="project-hub-filter-card"
        summary={
          <>
            <span>
              {facets
                ? `Hiển thị ${items.length} / ${facets.filtered_count} dự án phù hợp (tổng ${facets.total_count})`
                : "Đang tải bộ lọc dự án…"}
            </span>
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-foreground">
              <input
                type="checkbox"
                className="size-4 accent-primary"
                checked={filters.missingGpsOnly}
                data-testid="project-hub-filter-missing-gps"
                onChange={(e) =>
                  setFilters((prev) => ({
                    ...prev,
                    missingGpsOnly: e.target.checked,
                    page: 1,
                  }))
                }
              />
              <span>
                Chỉ hiện chưa ghim GPS
                {facets ? ` (${facets.missing_gps_count})` : ""}
              </span>
            </label>
          </>
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={!filtersActive}
              onClick={resetAllFilters}
              data-testid="project-hub-reset-filters-btn"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              Đặt lại bộ lọc
            </Button>
            {canCreateProject ? (
              <Button
                type="button"
                variant="soft"
                size="sm"
                onClick={openCreateDialog}
                data-testid="project-hub-filter-create-btn"
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                Tạo dự án mới
              </Button>
            ) : null}
          </div>
        }
      >
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-5">
          <div className="flex min-w-0 flex-col gap-1 text-sm lg:col-span-1">
            <label htmlFor="project-hub-search" className="font-medium text-muted">
              Tìm kiếm
            </label>
            <div className="relative">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted"
                aria-hidden="true"
              />
              <input
                id="project-hub-search"
                type="search"
                value={searchInput}
                maxLength={200}
                data-testid="project-hub-search-input"
                placeholder="Mã, tên, khách hàng…"
                onChange={(e) => setSearchInput(e.target.value)}
                className={cn(INPUT_CLASS, "pl-9")}
              />
            </div>
          </div>

          <CatalogFilterCombobox
            id="project-hub-filter-province"
            dataTestId="project-hub-filter-province"
            label="Tỉnh / Thành phố"
            allLabel="Tất cả tỉnh/thành"
            placeholder="Tất cả tỉnh/thành"
            allowClear
            options={provinceOptions}
            value={filters.provinceId}
            onChange={(nextProvinceId) =>
              setFilters((prev) => {
                const keepPark =
                  prev.industrialParkId !== "" &&
                  filterIndustrialParksByProvince(
                    catalogs?.industrial_parks ?? [],
                    nextProvinceId,
                  ).some((k) => k.industrial_park_id === prev.industrialParkId);
                return {
                  ...prev,
                  provinceId: nextProvinceId,
                  industrialParkId: keepPark ? prev.industrialParkId : "",
                  page: 1,
                };
              })
            }
          />

          <CatalogFilterCombobox
            id="project-hub-filter-park"
            dataTestId="project-hub-filter-park"
            label="Khu công nghiệp"
            allLabel="Tất cả KCN"
            placeholder={filters.provinceId ? "Chọn KCN thuộc tỉnh…" : "Tất cả KCN"}
            allowClear
            options={filterParkOptions}
            value={filters.industrialParkId}
            onChange={(nextParkId) =>
              setFilters((prev) => ({
                ...prev,
                industrialParkId: nextParkId,
                page: 1,
              }))
            }
          />

          <CatalogFilterCombobox
            id="project-hub-filter-manager"
            dataTestId="project-hub-filter-manager"
            label="QLDA phụ trách"
            allLabel="Tất cả QLDA"
            placeholder="Tất cả QLDA"
            allowClear
            options={managerOptions}
            value={filters.managerRecruiterId}
            onChange={(nextManagerId) =>
              setFilters((prev) => ({
                ...prev,
                managerRecruiterId: nextManagerId,
                page: 1,
              }))
            }
          />

          <div className="flex min-w-0 flex-col gap-1 text-sm">
            <label htmlFor="project-hub-filter-priority" className="font-medium text-muted">
              Độ ưu tiên
            </label>
            <select
              id="project-hub-filter-priority"
              data-testid="project-hub-filter-priority"
              className={INPUT_CLASS}
              value={filters.priorityLevel}
              onChange={(e) =>
                setFilters((prev) => ({
                  ...prev,
                  priorityLevel: e.target.value as "" | ProjectHubPriorityLevel,
                  page: 1,
                }))
              }
            >
              <option value="">Tất cả mức ưu tiên</option>
              {PROJECT_HUB_PRIORITY_LEVELS.map((lvl) => (
                <option key={lvl} value={lvl}>
                  {priorityLevelBadgeMeta(lvl).label}
                </option>
              ))}
            </select>
          </div>
        </div>
      </FilterToolbar>

      {/* Error / Loading / Table */}
      {error ? (
        <div className="space-y-3">
          <ErrorState title="Không tải được danh sách dự án" detail={error} />
          <div>
            <Button
              type="button"
              variant="secondary"
              onClick={() => setReloadTick((t) => t + 1)}
            >
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
              Thử lại
            </Button>
          </div>
        </div>
      ) : null}

      {!error && loading && !listData ? (
        <div className={cn(styles.surfacePanel, "p-8 text-center text-sm text-muted")} role="status">
          Đang tải danh sách dự án…
        </div>
      ) : null}

      {!error && listData && items.length === 0 ? (
        <div className="space-y-3">
          <EmptyState
            title={filtersActive ? "Không có dự án phù hợp với bộ lọc" : "Chưa có dự án nào"}
            description={
              filtersActive
                ? "Thử đặt lại bộ lọc hoặc thay đổi từ khóa tìm kiếm."
                : "Tạo dự án mới để bắt đầu quản lý hồ sơ 360°."
            }
          />
          {filtersActive ? (
            <div className="flex justify-center">
              <Button type="button" variant="secondary" onClick={resetAllFilters}>
                Đặt lại bộ lọc
              </Button>
            </div>
          ) : canCreateProject ? (
            <div className="flex justify-center">
              <Button type="button" variant="primary" onClick={openCreateDialog}>
                <Plus className="h-4 w-4" aria-hidden="true" />
                Tạo dự án mới
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}

      {!error && listData && items.length > 0 ? (
        <DataTableContainer
          dataTestId="project-hub-table-container"
          footer={
            <OffsetPager
              className="mt-0 border-t-0 pt-0"
              page={filters.page}
              pageCount={pageCount}
              total={totalFiltered}
              disabled={loading}
              ariaLabel="Phân trang danh sách dự án"
              onPageChange={(nextPage) =>
                setFilters((prev) => ({ ...prev, page: nextPage }))
              }
            />
          }
        >
          <table className={DATA_TABLE_CLASS} data-testid="project-hub-table">
            <caption className="sr-only">Danh sách dự án Trung tâm 360</caption>
            <thead className={DATA_TABLE_HEAD_CLASS}>
              <tr>
                <th scope="col" className={DATA_TABLE_TH_CLASS}>
                  Dự án
                </th>
                <th scope="col" className={DATA_TABLE_TH_CLASS}>
                  Trạng thái &amp; Ưu tiên
                </th>
                <th scope="col" className={DATA_TABLE_TH_CLASS}>
                  Địa bàn &amp; GPS
                </th>
                <th scope="col" className={DATA_TABLE_TH_CLASS}>
                  Nhân sự &amp; Quy mô
                </th>
                <th scope="col" className={cn(DATA_TABLE_TH_CLASS, "text-right")}>
                  Thao tác
                </th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => {
                const lifecycleMeta = lifecycleStatusBadgeMeta(item.lifecycle_status);
                const priorityMeta = priorityLevelBadgeMeta(item.priority_level);
                const rehireMeta = rehirePolicyBadgeMeta(
                  item.rehire_policy,
                  item.rehire_cooldown_days,
                );
                const detailHref = `/projects/${encodeURIComponent(item.project_id)}`;
                const locationText = [
                  item.default_province_name,
                  item.default_industrial_park_name,
                ]
                  .filter(Boolean)
                  .join(" · ");

                return (
                  <tr
                    key={item.project_id}
                    className={DATA_TABLE_ROW_CLASS}
                    data-testid={`project-hub-row-${item.project_id}`}
                  >
                    <td data-card-header="true" className={DATA_TABLE_TD_CLASS}>
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <Link
                            href={detailHref}
                            className="font-semibold text-[var(--navy)] hover:text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 rounded"
                          >
                            {item.display_name}
                          </Link>
                          {item.is_my_project ? (
                            <StatusBadge tone="primary">Của tôi</StatusBadge>
                          ) : null}
                        </div>
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted">
                          <span className="font-mono">{item.project_id}</span>
                          {item.customer_name ? <span>· {item.customer_name}</span> : null}
                          {item.manufacturing_industry ? (
                            <span>· {item.manufacturing_industry}</span>
                          ) : null}
                        </div>
                      </div>
                    </td>

                    <td data-label="Trạng thái & Ưu tiên" className={DATA_TABLE_TD_CLASS}>
                      <div className="flex flex-wrap items-center gap-1.5 md:justify-start justify-end">
                        <StatusBadge tone={lifecycleMeta.tone} dot>
                          {lifecycleMeta.label}
                        </StatusBadge>
                        {item.priority_level !== "NORMAL" ? (
                          <StatusBadge tone={priorityMeta.tone}>
                            {priorityMeta.label}
                          </StatusBadge>
                        ) : (
                          <span className="text-xs text-muted">{priorityMeta.label}</span>
                        )}
                      </div>
                      {item.rehire_policy !== "ALLOWED" ? (
                        <div className="mt-1 text-[11px] text-muted">
                          Tuyển lại: {rehireMeta.label}
                        </div>
                      ) : null}
                    </td>

                    <td data-label="Địa bàn & GPS" className={DATA_TABLE_TD_CLASS}>
                      <div className="space-y-1 text-xs">
                        <div className="font-medium text-foreground">
                          {locationText || "Chưa gán Tỉnh / KCN"}
                        </div>
                        <div className="inline-flex items-center gap-1">
                          <MapPin
                            className={cn(
                              "h-3.5 w-3.5 shrink-0",
                              item.has_gps ? "text-emerald-600 dark:text-emerald-400" : "text-amber-600 dark:text-amber-400",
                            )}
                            aria-hidden="true"
                          />
                          {item.has_gps ? (
                            <span className="text-emerald-700 dark:text-emerald-300">
                              Đã ghim · {item.location_radius_meters ?? 200}m
                            </span>
                          ) : (
                            <span className="text-amber-700 dark:text-amber-300">
                              Chưa ghim GPS
                            </span>
                          )}
                        </div>
                      </div>
                    </td>

                    <td data-label="Nhân sự & Quy mô" className={DATA_TABLE_TD_CLASS}>
                      <div className="space-y-1 text-xs">
                        <div className="flex items-center gap-1.5 text-foreground md:justify-start justify-end">
                          <UsersRound className="h-3.5 w-3.5 shrink-0 text-muted" aria-hidden="true" />
                          <span className="truncate max-w-[14rem]" title={renderManagersSummary(item)}>
                            {renderManagersSummary(item)}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-muted md:justify-start justify-end font-mono tabular-nums">
                          <span>{item.active_team_count} tổ đội</span>
                          {item.active_on_worker_count !== null ? (
                            <span>· {item.active_on_worker_count} NLĐ ON</span>
                          ) : null}
                          {item.published_brief_count > 0 ? (
                            <span>· {item.published_brief_count} tin</span>
                          ) : null}
                        </div>
                      </div>
                    </td>

                    <td data-card-actions="true" className={cn(DATA_TABLE_TD_CLASS, "text-right")}>
                      <RowActionCluster>
                        <Link
                          href={detailHref}
                          className={buttonClasses({ variant: "soft", size: "sm" })}
                          data-testid={`project-hub-open-${item.project_id}`}
                        >
                          <Building2 className="h-3.5 w-3.5" aria-hidden="true" />
                          Hồ sơ 360°
                        </Link>
                        {permissions?.can_create_recruitment_brief && item.active ? (
                          <Link
                            href={`/recruitment-posts/new?project_id=${encodeURIComponent(item.project_id)}`}
                            className={buttonClasses({ variant: "secondary", size: "sm" })}
                            title="Đăng tin tuyển dụng cho dự án này"
                          >
                            <Briefcase className="h-3.5 w-3.5" aria-hidden="true" />
                            Đăng tin
                          </Link>
                        ) : null}
                      </RowActionCluster>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </DataTableContainer>
      ) : null}

      {/* Create Project Dialog */}
      <FormDialog
        open={createOpen}
        onOpenChange={(nextOpen) => {
          if (!createBusy) setCreateOpen(nextOpen);
        }}
        closeDisabled={createBusy}
        dataTestId="project-hub-create-dialog"
        title="Tạo dự án mới"
        description="Khởi tạo hồ sơ dự án trung tâm 360° với địa bàn, chính sách tuyển lại và ghi chú vận hành."
        contentClassName="sm:w-[min(44rem,calc(100vw-2rem))]"
      >
        <form onSubmit={handleCreateSubmit} className="space-y-4">
          {createError ? (
            <StatusBanner tone="error" title="Không thể tạo dự án" dataTestId="project-hub-create-error">
              {createError}
            </StatusBanner>
          ) : null}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1">
              <label htmlFor="create-project-id" className="text-sm font-medium text-foreground">
                Mã dự án <span className="text-rose-600">*</span>
              </label>
              <input
                id="create-project-id"
                data-testid="create-project-id-input"
                className={cn(INPUT_CLASS, "font-mono")}
                required
                maxLength={128}
                placeholder="VD: PRJ_SAMSUNG_BN"
                value={createDraft.projectId}
                disabled={createBusy}
                onChange={(e) =>
                  setCreateDraft((prev) => ({ ...prev, projectId: e.target.value }))
                }
              />
              <span className="text-[11px] text-muted">
                Chữ, số và . _ : - (không thể sửa sau khi tạo).
              </span>
            </div>

            <div className="flex flex-col gap-1">
              <label htmlFor="create-display-name" className="text-sm font-medium text-foreground">
                Tên dự án <span className="text-rose-600">*</span>
              </label>
              <input
                id="create-display-name"
                data-testid="create-display-name-input"
                className={INPUT_CLASS}
                required
                maxLength={PROJECT_HUB_TEXT_MAX_LENGTH}
                placeholder="VD: Samsung Electronics Bắc Ninh"
                value={createDraft.displayName}
                disabled={createBusy}
                onChange={(e) =>
                  setCreateDraft((prev) => ({ ...prev, displayName: e.target.value }))
                }
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1">
              <label htmlFor="create-lifecycle-status" className="text-sm font-medium text-foreground">
                Trạng thái vòng đời
              </label>
              <select
                id="create-lifecycle-status"
                className={INPUT_CLASS}
                value={createDraft.lifecycleStatus}
                disabled={createBusy}
                onChange={(e) =>
                  setCreateDraft((prev) => ({
                    ...prev,
                    lifecycleStatus: e.target.value as ProjectHubLifecycleStatus,
                  }))
                }
              >
                {PROJECT_HUB_LIFECYCLE_STATUSES.map((st) => (
                  <option key={st} value={st}>
                    {lifecycleStatusBadgeMeta(st).label}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex flex-col gap-1">
              <label htmlFor="create-priority-level" className="text-sm font-medium text-foreground">
                Độ ưu tiên
              </label>
              <select
                id="create-priority-level"
                className={INPUT_CLASS}
                value={createDraft.priorityLevel}
                disabled={createBusy}
                onChange={(e) =>
                  setCreateDraft((prev) => ({
                    ...prev,
                    priorityLevel: e.target.value as ProjectHubPriorityLevel,
                  }))
                }
              >
                {PROJECT_HUB_PRIORITY_LEVELS.map((lvl) => (
                  <option key={lvl} value={lvl}>
                    {priorityLevelBadgeMeta(lvl).label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1">
              <label htmlFor="create-customer-name" className="text-sm font-medium text-foreground">
                Tên khách hàng / Nhà máy
              </label>
              <input
                id="create-customer-name"
                className={INPUT_CLASS}
                maxLength={PROJECT_HUB_TEXT_MAX_LENGTH}
                placeholder="VD: Công ty TNHH XYZ"
                value={createDraft.customerName}
                disabled={createBusy}
                onChange={(e) =>
                  setCreateDraft((prev) => ({ ...prev, customerName: e.target.value }))
                }
              />
            </div>

            <div className="flex flex-col gap-1">
              <label htmlFor="create-industry" className="text-sm font-medium text-foreground">
                Ngành sản xuất
              </label>
              <input
                id="create-industry"
                className={INPUT_CLASS}
                maxLength={PROJECT_HUB_TEXT_MAX_LENGTH}
                placeholder="VD: Linh kiện điện tử"
                value={createDraft.manufacturingIndustry}
                disabled={createBusy}
                onChange={(e) =>
                  setCreateDraft((prev) => ({ ...prev, manufacturingIndustry: e.target.value }))
                }
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <CatalogFilterCombobox
              id="create-province-id"
              dataTestId="create-province-combobox"
              label="Tỉnh / Thành mặc định"
              allLabel="— Chưa chọn tỉnh/thành —"
              placeholder="Chọn tỉnh/thành…"
              allowClear
              options={createProvinceOptions}
              value={createDraft.defaultProvinceId}
              disabled={createBusy}
              onChange={(nextProvinceId) =>
                setCreateDraft((prev) => ({
                  ...prev,
                  defaultProvinceId: nextProvinceId,
                  defaultIndustrialParkId: "",
                }))
              }
            />

            <CatalogFilterCombobox
              id="create-park-id"
              dataTestId="create-park-combobox"
              label="Khu công nghiệp mặc định"
              allLabel="— Chưa chọn KCN —"
              placeholder={
                createDraft.defaultProvinceId
                  ? "Chọn KCN thuộc tỉnh…"
                  : "Chọn tỉnh trước hoặc tìm KCN…"
              }
              allowClear
              options={createParkOptions}
              value={createDraft.defaultIndustrialParkId}
              disabled={createBusy}
              onChange={(nextParkId) => {
                const park = catalogs?.industrial_parks.find(
                  (p) => p.industrial_park_id === nextParkId,
                );
                setCreateDraft((prev) => ({
                  ...prev,
                  defaultIndustrialParkId: nextParkId,
                  defaultProvinceId: park ? park.province_id : prev.defaultProvinceId,
                }));
              }}
            />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1">
              <label htmlFor="create-rehire-policy" className="text-sm font-medium text-foreground">
                Chính sách tuyển lại
              </label>
              <select
                id="create-rehire-policy"
                className={INPUT_CLASS}
                value={createDraft.rehirePolicy}
                disabled={createBusy}
                onChange={(e) => {
                  const nextPolicy = e.target.value as ProjectHubRehirePolicy;
                  setCreateDraft((prev) => ({
                    ...prev,
                    rehirePolicy: nextPolicy,
                    rehireCooldownDays:
                      nextPolicy === "AFTER_COOLDOWN" ? prev.rehireCooldownDays || "30" : "",
                  }));
                }}
              >
                {PROJECT_HUB_REHIRE_POLICIES.map((pol) => (
                  <option key={pol} value={pol}>
                    {rehirePolicyBadgeMeta(pol, null).label}
                  </option>
                ))}
              </select>
            </div>

            {createDraft.rehirePolicy === "AFTER_COOLDOWN" ? (
              <div className="flex flex-col gap-1">
                <label htmlFor="create-rehire-days" className="text-sm font-medium text-foreground">
                  Số ngày chờ tuyển lại <span className="text-rose-600">*</span>
                </label>
                <input
                  id="create-rehire-days"
                  type="number"
                  min={1}
                  max={3650}
                  step={1}
                  className={INPUT_CLASS}
                  required
                  value={createDraft.rehireCooldownDays}
                  disabled={createBusy}
                  onChange={(e) =>
                    setCreateDraft((prev) => ({ ...prev, rehireCooldownDays: e.target.value }))
                  }
                />
              </div>
            ) : null}
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor="create-operational-notes" className="text-sm font-medium text-foreground">
              Ghi chú vận hành (lưu ý đặc thù nhà máy)
            </label>
            <textarea
              id="create-operational-notes"
              rows={2}
              maxLength={PROJECT_HUB_NOTES_MAX_LENGTH}
              className="w-full rounded-lg border border-border bg-surface p-3 text-sm text-foreground placeholder:text-muted focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring/30"
              placeholder="VD: Yêu cầu khám sức khỏe trước nhận việc, đồng phục bảo hộ..."
              value={createDraft.operationalNotes}
              disabled={createBusy}
              onChange={(e) =>
                setCreateDraft((prev) => ({ ...prev, operationalNotes: e.target.value }))
              }
            />
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor="create-reason" className="text-sm font-medium text-foreground">
              Lý do khởi tạo dự án <span className="text-rose-600">*</span>
            </label>
            <textarea
              id="create-reason"
              data-testid="create-reason-input"
              required
              rows={2}
              maxLength={PROJECT_HUB_REASON_MAX_LENGTH}
              className="w-full rounded-lg border border-border bg-surface p-3 text-sm text-foreground placeholder:text-muted focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring/30"
              placeholder="Nhập căn cứ hoặc quyết định mở dự án mới..."
              value={createDraft.reason}
              disabled={createBusy}
              onChange={(e) =>
                setCreateDraft((prev) => ({ ...prev, reason: e.target.value }))
              }
            />
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-3">
            <Button
              type="button"
              variant="secondary"
              disabled={createBusy}
              onClick={() => setCreateOpen(false)}
            >
              Hủy
            </Button>
            <Button
              type="submit"
              variant="primary"
              loading={createBusy}
              data-testid="create-project-submit-btn"
            >
              {createBusy ? "Đang tạo…" : "Tạo dự án"}
            </Button>
          </div>
        </form>
      </FormDialog>
    </PageShell>
  );
}
