"use client";

import {
  AlertTriangle,
  Building2,
  MapPin,
  Phone,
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
import { PageHeader, PageShell } from "@/components/ui/page-shell";
import { StatusBanner } from "@/components/ui/status-banner";
import { VnDateField } from "@/components/ui/vn-date-field";
import { useOrgBranding } from "@/lib/appearance/branding-context";
import {
  BRANCH_LIFECYCLE_STATUSES,
  type BranchKind,
  type BranchLifecycleGroup,
  type BranchLifecycleStatus,
  type BranchListResult,
} from "@/lib/branches/branch-contract";
import { cn } from "@/lib/utils";
import { formatVnDate } from "@/lib/vn-date-format";

import styles from "./branch-360.module.css";
import {
  branchKindBadgeMeta,
  branchLifecycleBadgeMeta,
  buildBranchListUrl,
  buildCreateBranchPayload,
  classifyBranchApiFailure,
  createBranchIdempotencyKey,
  EMPTY_BRANCH_LIST_FILTERS,
  evaluateLeaseExpiryWarning,
  extractBranchEnvelopeData,
  formatBranchVnd,
  hasActiveBranchListFilters,
  INITIAL_CREATE_BRANCH_DRAFT,
  type BranchKindFilter,
  type BranchListFilterState,
  type CreateBranchFormDraft,
} from "./branch-ui-model";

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

export type BranchListInitialTestState = {
  readonly listData?: BranchListResult | null;
  readonly filters?: BranchListFilterState;
  readonly loading?: boolean;
  readonly error?: string | null;
  readonly accessLoss?: "unauthenticated" | "forbidden" | "account_unavailable" | null;
  readonly createDialogOpen?: boolean;
  readonly todayIsoForTest?: string;
};

export function BranchListWorkspace({
  initialTestState,
}: {
  initialTestState?: BranchListInitialTestState;
} = {}) {
  const notify = useNotify();
  const router = useOptionalAppRouter();
  const { brandName } = useOrgBranding();

  const [listData, setListData] = useState<BranchListResult | null>(
    initialTestState?.listData ?? null,
  );
  const [filters, setFilters] = useState<BranchListFilterState>(
    initialTestState?.filters ?? EMPTY_BRANCH_LIST_FILTERS,
  );
  const [searchInput, setSearchInput] = useState(
    initialTestState?.filters?.q ?? "",
  );
  const [loading, setLoading] = useState(
    initialTestState?.loading ?? (initialTestState?.listData ? false : true),
  );
  const [error, setError] = useState<string | null>(initialTestState?.error ?? null);
  const [accessLoss, setAccessLoss] = useState<
    "unauthenticated" | "forbidden" | "account_unavailable" | null
  >(initialTestState?.accessLoss ?? null);
  const [reloadTick, setReloadTick] = useState(0);

  // Create Branch dialog state
  const [createOpen, setCreateOpen] = useState(initialTestState?.createDialogOpen ?? false);
  const [createDraft, setCreateDraft] = useState<CreateBranchFormDraft>(
    INITIAL_CREATE_BRANCH_DRAFT,
  );
  const [createBusy, setCreateBusy] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [createIdempotencyKey, setCreateIdempotencyKey] = useState(() =>
    createBranchIdempotencyKey(),
  );

  const reqSeqRef = useRef(0);

  // Debounce search input -> filters.q
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setFilters((prev) => (prev.q === searchInput ? prev : { ...prev, q: searchInput }));
    }, 260);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  // Fetch branch list whenever filters or reloadTick changes
  useEffect(() => {
    if (initialTestState?.listData !== undefined && reloadTick === 0) return;
    const reqSeq = ++reqSeqRef.current;
    const controller = new AbortController();

    void (async () => {
      setLoading(true);
      setError(null);
      try {
        const res = await fetch(buildBranchListUrl(filters), {
          method: "GET",
          cache: "no-store",
          signal: controller.signal,
          headers: { Accept: "application/json" },
        });
        const payload: unknown = await res.json().catch(() => null);
        if (controller.signal.aborted || reqSeq !== reqSeqRef.current) return;

        if (!res.ok) {
          const failure = classifyBranchApiFailure(res.status, payload);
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

        const parsed = extractBranchEnvelopeData<BranchListResult>(payload);
        if (!parsed || !Array.isArray(parsed.items)) {
          setError("Dữ liệu danh sách chi nhánh trả về không đúng định dạng quy định.");
          setLoading(false);
          return;
        }
        setListData(parsed);
        setLoading(false);
      } catch {
        if (controller.signal.aborted || reqSeq !== reqSeqRef.current) return;
        setError("Không thể kết nối máy chủ để tải danh sách chi nhánh.");
        setLoading(false);
      }
    })();

    return () => controller.abort();
  }, [filters, initialTestState?.listData, reloadTick]);

  const viewer = listData?.viewer ?? null;
  const kpis = listData?.kpis ?? null;
  const canCreateBranch = viewer?.can_create_branch === true;
  const canViewLease = viewer?.can_view_lease === true;
  const items = listData?.items ?? [];
  const filtersActive = hasActiveBranchListFilters(filters);

  const provinceOptions = useMemo<CatalogFilterOption[]>(
    () =>
      (listData?.provinces ?? []).map((p) => ({
        id: p.province_id,
        label: p.name,
        keywords: p.code,
      })),
    [listData?.provinces],
  );

  const resetAllFilters = useCallback(() => {
    setSearchInput("");
    setFilters(EMPTY_BRANCH_LIST_FILTERS);
  }, []);

  const openCreateDialog = useCallback(() => {
    setCreateDraft(INITIAL_CREATE_BRANCH_DRAFT);
    setCreateError(null);
    setCreateIdempotencyKey(createBranchIdempotencyKey());
    setCreateOpen(true);
  }, []);

  const handleCreateSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (createBusy) return;
    setCreateError(null);

    const built = buildCreateBranchPayload(createDraft);
    if (!built.ok) {
      setCreateError(built.message);
      return;
    }

    setCreateBusy(true);
    try {
      const res = await fetch("/api/branches", {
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
        const failure = classifyBranchApiFailure(res.status, payload);
        if (failure.rotateIdempotencyKey) {
          setCreateIdempotencyKey(createBranchIdempotencyKey());
        }
        setCreateError(failure.message);
        setCreateBusy(false);
        return;
      }

      const created = extractBranchEnvelopeData<{
        branch_id?: string;
        display_name?: string;
        branch_code?: string;
        profile?: { branch_id?: string; display_name?: string; branch_code?: string };
      }>(payload);

      const createdBranchId = created?.branch_id ?? created?.profile?.branch_id ?? null;
      const createdName =
        created?.display_name ?? created?.profile?.display_name ?? built.body.display_name;

      setCreateBusy(false);
      setCreateOpen(false);
      notify.success({
        title: `Đã tạo đơn vị ${createdName}`,
        description: `Mã: ${built.body.branch_code}`,
      });
      if (createdBranchId && router) {
        router.push(`/branches/${encodeURIComponent(createdBranchId)}`);
      } else {
        setReloadTick((t) => t + 1);
      }
    } catch {
      setCreateBusy(false);
      setCreateError("Mất kết nối mạng khi tạo chi nhánh. Bạn có thể bấm Lưu lại an toàn.");
    }
  };

  if (accessLoss === "unauthenticated") {
    return (
      <PageShell>
        <StatusBanner tone="warning" title="Phiên đăng nhập đã hết hạn">
          Vui lòng{" "}
          <Link href="/login?next=%2Fbranches" className="font-semibold underline">
            đăng nhập lại
          </Link>{" "}
          để tiếp tục sử dụng Trung tâm Chi nhánh &amp; HO 360°.
        </StatusBanner>
      </PageShell>
    );
  }
  if (accessLoss === "account_unavailable") return <AccountUnavailable />;
  if (accessLoss === "forbidden") return <AccessDenied />;

  return (
    <PageShell dataTestId="branch-360-list-page">
      <PageHeader
        eyebrow={`Quản trị tổ chức · Hệ thống vận hành ${brandName}`}
        title="Trung tâm Chi nhánh & HO 360°"
        badge={
          kpis ? (
            <StatusBadge tone="primary" dataTestId="branch-total-badge">
              {kpis.total_branches} đơn vị
            </StatusBadge>
          ) : null
        }
        description="Quản lý hồ sơ 360° Trụ sở chính (HO), hệ thống chi nhánh, Trưởng chi nhánh, nhân sự chấm công, dự án và kho mặc định."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="secondary"
              onClick={() => setReloadTick((t) => t + 1)}
              disabled={loading}
              data-testid="branch-list-refresh-btn"
            >
              <RefreshCw className={cn("h-4 w-4", loading && "animate-spin")} aria-hidden="true" />
              Làm mới
            </Button>
            {canCreateBranch ? (
              <Button
                type="button"
                variant="primary"
                onClick={openCreateDialog}
                data-testid="branch-list-create-btn"
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                + Tạo chi nhánh
              </Button>
            ) : null}
          </div>
        }
      />

      {/* 5 KPI Cards */}
      <section
        aria-label="Chỉ số tổng quan hệ thống Chi nhánh & HO"
        className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5"
        data-testid="branch-kpi-grid"
      >
        <div
          data-bi-kpi="true"
          data-testid="branch-kpi-total"
          className={styles.kpiCard}
        >
          <span data-bi-kpi-label="true" className={styles.kpiLabel}>
            Tổng đơn vị (HO + Chi nhánh)
          </span>
          <span data-bi-kpi-value="true" className={styles.kpiValue}>
            {kpis ? kpis.total_branches : "—"}
          </span>
        </div>

        <div
          data-bi-kpi="true"
          data-testid="branch-kpi-active"
          className={styles.kpiCard}
        >
          <span data-bi-kpi-label="true" className={styles.kpiLabel}>
            Đang hoạt động
          </span>
          <span data-bi-kpi-value="true" className={styles.kpiValue}>
            {kpis ? kpis.active_branches : "—"}
          </span>
        </div>

        <div
          data-bi-kpi="true"
          data-testid="branch-kpi-staff"
          className={styles.kpiCard}
        >
          <span data-bi-kpi-label="true" className={styles.kpiLabel}>
            Nhân sự đang gán
          </span>
          <span data-bi-kpi-value="true" className={styles.kpiValue}>
            {kpis ? kpis.total_assigned_staff : "—"}
          </span>
        </div>

        <div
          data-bi-kpi="true"
          data-testid="branch-kpi-projects"
          className={styles.kpiCard}
        >
          <span data-bi-kpi-label="true" className={styles.kpiLabel}>
            Dự án trực thuộc
          </span>
          <span data-bi-kpi-value="true" className={styles.kpiValue}>
            {kpis ? kpis.total_linked_projects : "—"}
          </span>
        </div>

        <div
          data-bi-kpi="true"
          data-testid="branch-kpi-warehouses"
          className={cn(styles.kpiCard, "col-span-2 sm:col-span-1")}
        >
          <span data-bi-kpi-label="true" className={styles.kpiLabel}>
            Kho trực thuộc
          </span>
          <span data-bi-kpi-value="true" className={styles.kpiValue}>
            {kpis ? kpis.total_warehouses : "—"}
          </span>
        </div>
      </section>

      {/* Filter Toolbar */}
      <FilterToolbar
        dataTestId="branch-filter-toolbar"
        summary={
          <span>
            {listData
              ? `Hiển thị ${items.length} đơn vị phù hợp (tổng hệ thống: ${kpis?.total_branches ?? items.length})`
              : "Đang tải danh sách chi nhánh…"}
          </span>
        }
        actions={
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={!filtersActive}
            onClick={resetAllFilters}
            data-testid="branch-reset-filters-btn"
          >
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
            Đặt lại bộ lọc
          </Button>
        }
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="flex min-w-0 flex-col gap-1 text-sm">
            <label htmlFor="branch-search-input" className="font-medium text-muted">
              Tìm kiếm nhanh
            </label>
            <div className="relative">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted"
                aria-hidden="true"
              />
              <input
                id="branch-search-input"
                type="search"
                value={searchInput}
                maxLength={160}
                data-testid="branch-search-input"
                placeholder="Mã, tên, địa chỉ, Trưởng chi nhánh…"
                onChange={(e) => setSearchInput(e.target.value)}
                className={cn(INPUT_CLASS, "pl-9")}
              />
            </div>
          </div>

          <div className="flex min-w-0 flex-col gap-1 text-sm">
            <label htmlFor="branch-filter-kind" className="font-medium text-muted">
              Loại đơn vị
            </label>
            <select
              id="branch-filter-kind"
              data-testid="branch-filter-kind"
              className={INPUT_CLASS}
              value={filters.branchKind}
              onChange={(e) =>
                setFilters((prev) => ({
                  ...prev,
                  branchKind: e.target.value as BranchKindFilter,
                }))
              }
            >
              <option value="ALL">Tất cả</option>
              <option value="HO">Trụ sở chính (HO)</option>
              <option value="BRANCH">Chi nhánh</option>
            </select>
          </div>

          <div className="flex min-w-0 flex-col gap-1 text-sm">
            <label htmlFor="branch-filter-lifecycle" className="font-medium text-muted">
              Trạng thái hoạt động
            </label>
            <select
              id="branch-filter-lifecycle"
              data-testid="branch-filter-lifecycle"
              className={INPUT_CLASS}
              value={filters.lifecycleGroup}
              onChange={(e) =>
                setFilters((prev) => ({
                  ...prev,
                  lifecycleGroup: e.target.value as BranchLifecycleGroup,
                }))
              }
            >
              <option value="ALL">Tất cả</option>
              <option value="ACTIVE">Đang hoạt động</option>
              <option value="PREPARING">Đang chuẩn bị</option>
              <option value="PAUSED">Tạm dừng</option>
              <option value="CLOSED">Đã đóng</option>
            </select>
          </div>
        </div>
      </FilterToolbar>

      {/* Error / Loading / Empty / Table */}
      {error ? (
        <div className="space-y-3">
          <ErrorState title="Không tải được danh sách chi nhánh" detail={error} />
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
        <div
          className={cn(styles.surfacePanel, "p-8 text-center text-sm text-muted")}
          role="status"
        >
          Đang tải danh sách chi nhánh &amp; HO…
        </div>
      ) : null}

      {!error && listData && items.length === 0 ? (
        <EmptyState
          title={
            filtersActive
              ? "Không có đơn vị phù hợp với bộ lọc"
              : "Chưa có dữ liệu chi nhánh"
          }
          description={
            filtersActive
              ? "Thử đặt lại bộ lọc hoặc thay đổi từ khóa tìm kiếm."
              : "Khởi tạo chi nhánh mới để bắt đầu quản lý hồ sơ 360°."
          }
        />
      ) : null}

      {!error && listData && items.length > 0 ? (
        <DataTableContainer dataTestId="branch-list-table-container">
          <table className={DATA_TABLE_CLASS} data-testid="branch-list-table">
            <caption className="sr-only">Danh sách Trụ sở chính (HO) và Chi nhánh 360°</caption>
            <thead className={DATA_TABLE_HEAD_CLASS}>
              <tr>
                <th scope="col" className={DATA_TABLE_TH_CLASS}>
                  Đơn vị &amp; Liên hệ
                </th>
                <th scope="col" className={DATA_TABLE_TH_CLASS}>
                  Trạng thái
                </th>
                <th scope="col" className={DATA_TABLE_TH_CLASS}>
                  Địa bàn &amp; Địa chỉ
                </th>
                <th scope="col" className={DATA_TABLE_TH_CLASS}>
                  Trưởng chi nhánh
                </th>
                <th scope="col" className={DATA_TABLE_TH_CLASS}>
                  Quy mô trực thuộc
                </th>
                {canViewLease ? (
                  <th
                    scope="col"
                    className={DATA_TABLE_TH_CLASS}
                    data-testid="branch-table-lease-header"
                  >
                    Giá thuê &amp; Hạn HĐ
                  </th>
                ) : null}
                <th scope="col" className={cn(DATA_TABLE_TH_CLASS, "text-right")}>
                  Thao tác
                </th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => {
                const kindMeta = branchKindBadgeMeta(item.branch_kind);
                const statusMeta = branchLifecycleBadgeMeta(item.lifecycle_status);
                const detailHref = `/branches/${encodeURIComponent(item.branch_id)}`;
                const hasGps = item.latitude !== null && item.longitude !== null;
                const leaseWarning = canViewLease
                  ? evaluateLeaseExpiryWarning(
                      item.lease_summary?.lease_end_date,
                      initialTestState?.todayIsoForTest,
                    )
                  : null;

                return (
                  <tr
                    key={item.branch_id}
                    className={DATA_TABLE_ROW_CLASS}
                    data-testid={`branch-row-${item.branch_code}`}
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
                          {item.branch_kind === "HO" ? (
                            <StatusBadge
                              tone="primary"
                              dataTestId={`branch-ho-badge-${item.branch_code}`}
                            >
                              {kindMeta.label}
                            </StatusBadge>
                          ) : null}
                        </div>
                        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-muted">
                          <span className="font-mono font-medium text-foreground/85">
                            {item.branch_code}
                          </span>
                          {item.phone ? (
                            <a
                              href={`tel:${item.phone}`}
                              className="inline-flex items-center gap-1 hover:text-primary"
                            >
                              <Phone className="h-3 w-3" aria-hidden="true" />
                              {item.phone}
                            </a>
                          ) : null}
                        </div>
                      </div>
                    </td>

                    <td data-label="Trạng thái" className={DATA_TABLE_TD_CLASS}>
                      <StatusBadge tone={statusMeta.tone} dot>
                        {statusMeta.label}
                      </StatusBadge>
                    </td>

                    <td data-label="Địa bàn & Địa chỉ" className={DATA_TABLE_TD_CLASS}>
                      <div className="max-w-xs space-y-1 text-xs">
                        <div className="font-medium text-foreground">
                          {item.province_name || "Chưa gán tỉnh/thành"}
                        </div>
                        {item.address ? (
                          <div className="line-clamp-2 text-muted" title={item.address}>
                            {item.address}
                          </div>
                        ) : null}
                        <div className="inline-flex items-center gap-1">
                          <MapPin
                            className={cn(
                              "h-3.5 w-3.5 shrink-0",
                              hasGps
                                ? "text-emerald-600 dark:text-emerald-400"
                                : "text-amber-600 dark:text-amber-400",
                            )}
                            aria-hidden="true"
                          />
                          {hasGps ? (
                            <span className="text-emerald-700 dark:text-emerald-300">
                              Đã ghim · {item.geofence_radius_meters}m
                            </span>
                          ) : (
                            <span className="text-amber-700 dark:text-amber-300">
                              Chưa ghim GPS
                            </span>
                          )}
                        </div>
                      </div>
                    </td>

                    <td data-label="Trưởng chi nhánh" className={DATA_TABLE_TD_CLASS}>
                      {item.current_manager ? (
                        <div className="space-y-0.5 text-xs">
                          <div className="flex items-center gap-1.5 font-medium text-foreground md:justify-start justify-end">
                            <UsersRound className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />
                            <span>{item.current_manager.display_name}</span>
                          </div>
                          <div className="flex flex-wrap items-center gap-x-2 text-muted md:justify-start justify-end">
                            {item.current_manager.personnel_code ? (
                              <span className="font-mono">{item.current_manager.personnel_code}</span>
                            ) : null}
                            {item.current_manager.phone ? (
                              <a
                                href={`tel:${item.current_manager.phone}`}
                                className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
                                aria-label={`Gọi Trưởng chi nhánh ${item.current_manager.display_name}`}
                              >
                                <Phone className="h-3 w-3" aria-hidden="true" />
                                {item.current_manager.phone}
                              </a>
                            ) : null}
                          </div>
                        </div>
                      ) : (
                        <span className="text-xs text-muted">Chưa bổ nhiệm</span>
                      )}
                    </td>

                    <td data-label="Quy mô trực thuộc" className={DATA_TABLE_TD_CLASS}>
                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 font-mono text-xs tabular-nums text-foreground md:justify-start justify-end">
                        <span>{item.assigned_staff_count} nhân sự</span>
                        <span className="text-muted">·</span>
                        <span>{item.linked_project_count} dự án</span>
                        <span className="text-muted">·</span>
                        <span>{item.warehouse_count} kho</span>
                      </div>
                    </td>

                    {canViewLease ? (
                      <td
                        data-label="Giá thuê & Hạn HĐ"
                        className={DATA_TABLE_TD_CLASS}
                        data-testid={`branch-lease-cell-${item.branch_code}`}
                      >
                        {item.lease_summary &&
                        (item.lease_summary.monthly_rent_vnd !== null ||
                          item.lease_summary.lease_end_date !== null) ? (
                          <div className="space-y-1 text-xs">
                            <div className="font-mono font-semibold tabular-nums text-foreground">
                              {item.lease_summary.monthly_rent_vnd !== null
                                ? `${formatBranchVnd(item.lease_summary.monthly_rent_vnd)}/tháng`
                                : "Chưa khai báo giá thuê"}
                            </div>
                            {item.lease_summary.lease_end_date ? (
                              <div className="flex flex-wrap items-center gap-1.5 md:justify-start justify-end">
                                <span className="text-muted">
                                  Hạn: {formatVnDate(item.lease_summary.lease_end_date)}
                                </span>
                                {leaseWarning?.isWarning && leaseWarning.warningLabel ? (
                                  <StatusBadge
                                    tone="warning"
                                    dataTestId={`branch-lease-warning-${item.branch_code}`}
                                  >
                                    <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                                    {leaseWarning.warningLabel}
                                  </StatusBadge>
                                ) : null}
                              </div>
                            ) : null}
                          </div>
                        ) : (
                          <span className="text-xs text-muted">Chưa cập nhật HĐ thuê</span>
                        )}
                      </td>
                    ) : null}

                    <td data-card-actions="true" className={cn(DATA_TABLE_TD_CLASS, "text-right")}>
                      <RowActionCluster>
                        <Link
                          href={detailHref}
                          className={buttonClasses({ variant: "soft", size: "sm" })}
                          data-testid={`branch-open-${item.branch_code}`}
                        >
                          <Building2 className="h-3.5 w-3.5" aria-hidden="true" />
                          Hồ sơ 360°
                        </Link>
                      </RowActionCluster>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </DataTableContainer>
      ) : null}

      {/* Create Branch Dialog */}
      {canCreateBranch ? (
        <FormDialog
          open={createOpen}
          onOpenChange={(nextOpen) => {
            if (!createBusy) setCreateOpen(nextOpen);
          }}
          closeDisabled={createBusy}
          dataTestId="branch-create-dialog"
          title="Tạo chi nhánh mới"
          description="Khởi tạo hồ sơ 360° cho chi nhánh hoặc đơn vị trực thuộc. Kho mặc định của chi nhánh sẽ được thiết lập tự động."
          contentClassName="sm:w-[min(44rem,calc(100vw-2rem))]"
        >
          <form onSubmit={handleCreateSubmit} className="space-y-4">
            {createError ? (
              <StatusBanner
                tone="error"
                title="Không thể tạo chi nhánh"
                dataTestId="branch-create-error"
              >
                {createError}
              </StatusBanner>
            ) : null}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1">
                <label htmlFor="create-branch-code" className="text-sm font-medium text-foreground">
                  Mã chi nhánh <span className="text-rose-600">*</span>
                </label>
                <input
                  id="create-branch-code"
                  data-testid="create-branch-code-input"
                  className={cn(INPUT_CLASS, "font-mono uppercase")}
                  required
                  maxLength={64}
                  placeholder="VD: CN-BACNINH"
                  value={createDraft.branchKind === "HO" ? "HO" : createDraft.branchCode}
                  disabled={createBusy || createDraft.branchKind === "HO"}
                  onChange={(e) =>
                    setCreateDraft((prev) => ({
                      ...prev,
                      branchCode: e.target.value.toUpperCase(),
                    }))
                  }
                />
                <span className="text-[11px] text-muted">
                  Chữ in hoa, số và ký tự . _ : - (tối đa 64 ký tự).
                </span>
              </div>

              <div className="flex flex-col gap-1">
                <label htmlFor="create-branch-name" className="text-sm font-medium text-foreground">
                  Tên chi nhánh / Đơn vị <span className="text-rose-600">*</span>
                </label>
                <input
                  id="create-branch-name"
                  data-testid="create-branch-name-input"
                  className={INPUT_CLASS}
                  required
                  maxLength={256}
                  placeholder="VD: Chi nhánh Bắc Ninh"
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
                <label htmlFor="create-branch-kind" className="text-sm font-medium text-foreground">
                  Loại đơn vị
                </label>
                <select
                  id="create-branch-kind"
                  className={INPUT_CLASS}
                  value={createDraft.branchKind}
                  disabled={createBusy}
                  onChange={(e) => {
                    const nextKind = e.target.value as BranchKind;
                    setCreateDraft((prev) => ({
                      ...prev,
                      branchKind: nextKind,
                      branchCode:
                        nextKind === "HO"
                          ? "HO"
                          : prev.branchCode === "HO"
                            ? ""
                            : prev.branchCode,
                      lifecycleStatus: nextKind === "HO" ? "ACTIVE" : prev.lifecycleStatus,
                    }));
                  }}
                >
                  <option value="BRANCH">Chi nhánh</option>
                  <option value="HO">Trụ sở chính (HO)</option>
                </select>
              </div>

              <div className="flex flex-col gap-1">
                <label
                  htmlFor="create-branch-status"
                  className="text-sm font-medium text-foreground"
                >
                  Trạng thái hoạt động
                </label>
                <select
                  id="create-branch-status"
                  className={INPUT_CLASS}
                  value={
                    createDraft.branchKind === "HO" ? "ACTIVE" : createDraft.lifecycleStatus
                  }
                  disabled={createBusy || createDraft.branchKind === "HO"}
                  onChange={(e) =>
                    setCreateDraft((prev) => ({
                      ...prev,
                      lifecycleStatus: e.target.value as BranchLifecycleStatus,
                    }))
                  }
                >
                  {BRANCH_LIFECYCLE_STATUSES.map((st) => (
                    <option key={st} value={st}>
                      {branchLifecycleBadgeMeta(st).label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <CatalogFilterCombobox
                id="create-branch-province"
                dataTestId="create-branch-province-combobox"
                label="Tỉnh / Thành phố"
                allLabel="— Chưa chọn tỉnh/thành —"
                placeholder="Gõ tìm tỉnh/thành…"
                allowClear
                options={provinceOptions}
                value={createDraft.provinceId}
                disabled={createBusy}
                onChange={(nextProvinceId) =>
                  setCreateDraft((prev) => ({ ...prev, provinceId: nextProvinceId }))
                }
              />

              <div className="flex flex-col gap-1">
                <label
                  htmlFor="create-branch-opened-on"
                  className="text-sm font-medium text-foreground"
                >
                  Ngày khai trương / Mở cửa
                </label>
                <VnDateField
                  id="create-branch-opened-on"
                  value={createDraft.openedOn}
                  disabled={createBusy}
                  showCalendarButton
                  onChange={(iso) =>
                    setCreateDraft((prev) => ({ ...prev, openedOn: iso }))
                  }
                  className={INPUT_CLASS}
                />
              </div>
            </div>

            <div className="flex flex-col gap-1">
              <label htmlFor="create-branch-address" className="text-sm font-medium text-foreground">
                Địa chỉ chi tiết
              </label>
              <input
                id="create-branch-address"
                className={INPUT_CLASS}
                maxLength={500}
                placeholder="Số nhà, đường, phường/xã, quận/huyện…"
                value={createDraft.address}
                disabled={createBusy}
                onChange={(e) =>
                  setCreateDraft((prev) => ({ ...prev, address: e.target.value }))
                }
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1">
                <label htmlFor="create-branch-phone" className="text-sm font-medium text-foreground">
                  Số điện thoại liên hệ
                </label>
                <input
                  id="create-branch-phone"
                  type="tel"
                  className={INPUT_CLASS}
                  maxLength={32}
                  placeholder="VD: 0222 3888 999"
                  value={createDraft.phone}
                  disabled={createBusy}
                  onChange={(e) =>
                    setCreateDraft((prev) => ({ ...prev, phone: e.target.value }))
                  }
                />
              </div>

              <div className="flex flex-col gap-1">
                <label htmlFor="create-branch-email" className="text-sm font-medium text-foreground">
                  Email liên hệ
                </label>
                <input
                  id="create-branch-email"
                  type="email"
                  className={INPUT_CLASS}
                  maxLength={160}
                  placeholder="VD: cn.bacninh@hrpartner.vn"
                  value={createDraft.email}
                  disabled={createBusy}
                  onChange={(e) =>
                    setCreateDraft((prev) => ({ ...prev, email: e.target.value }))
                  }
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="flex flex-col gap-1">
                <label htmlFor="create-branch-lat" className="text-sm font-medium text-foreground">
                  Vĩ độ GPS (Latitude)
                </label>
                <input
                  id="create-branch-lat"
                  type="text"
                  inputMode="decimal"
                  className={cn(INPUT_CLASS, "font-mono")}
                  placeholder="VD: 21.18608"
                  value={createDraft.latitude}
                  disabled={createBusy}
                  onChange={(e) =>
                    setCreateDraft((prev) => ({ ...prev, latitude: e.target.value }))
                  }
                />
              </div>

              <div className="flex flex-col gap-1">
                <label htmlFor="create-branch-lng" className="text-sm font-medium text-foreground">
                  Kinh độ GPS (Longitude)
                </label>
                <input
                  id="create-branch-lng"
                  type="text"
                  inputMode="decimal"
                  className={cn(INPUT_CLASS, "font-mono")}
                  placeholder="VD: 106.07631"
                  value={createDraft.longitude}
                  disabled={createBusy}
                  onChange={(e) =>
                    setCreateDraft((prev) => ({ ...prev, longitude: e.target.value }))
                  }
                />
              </div>

              <div className="flex flex-col gap-1">
                <label
                  htmlFor="create-branch-radius"
                  className="text-sm font-medium text-foreground"
                >
                  Bán kính chấm công (m)
                </label>
                <input
                  id="create-branch-radius"
                  type="number"
                  min={50}
                  max={2000}
                  step={10}
                  className={cn(INPUT_CLASS, "font-mono")}
                  value={createDraft.geofenceRadiusMeters}
                  disabled={createBusy}
                  onChange={(e) =>
                    setCreateDraft((prev) => ({
                      ...prev,
                      geofenceRadiusMeters: e.target.value,
                    }))
                  }
                />
              </div>
            </div>

            <div className="flex flex-col gap-1">
              <label htmlFor="create-branch-notes" className="text-sm font-medium text-foreground">
                Ghi chú vận hành
              </label>
              <textarea
                id="create-branch-notes"
                rows={2}
                maxLength={4000}
                className="w-full rounded-lg border border-border bg-surface p-3 text-sm text-foreground placeholder:text-muted focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring/30"
                placeholder="Ghi chú giờ mở cửa, hướng dẫn gửi xe, đầu mối tòa nhà…"
                value={createDraft.operationalNotes}
                disabled={createBusy}
                onChange={(e) =>
                  setCreateDraft((prev) => ({ ...prev, operationalNotes: e.target.value }))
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
                data-testid="create-branch-submit-btn"
              >
                {createBusy ? "Đang tạo…" : "Tạo chi nhánh"}
              </Button>
            </div>
          </form>
        </FormDialog>
      ) : null}
    </PageShell>
  );
}
