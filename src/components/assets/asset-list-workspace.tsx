"use client";

import {
  Boxes,
  ExternalLink,
  PackagePlus,
  Phone,
  Plus,
  QrCode,
  RefreshCw,
  RotateCcw,
  Search,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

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
import { OffsetPager } from "@/components/ui/offset-pager";
import { PageHeader, PageShell } from "@/components/ui/page-shell";
import { StatusBanner } from "@/components/ui/status-banner";
import { useOrgBranding } from "@/lib/appearance/branding-context";
import { cn } from "@/lib/utils";
import { formatVnDate } from "@/lib/vn-date-format";

import { ApprovalAssetIntakeDialog } from "./approval-asset-intake-dialog";
import { AssetAssignedHoldingsPanel } from "./asset-assigned-holdings-panel";
import { AssetQrStickerDialog } from "./asset-qr-sticker-dialog";
import { AssetQuickStocktakePanel } from "./asset-quick-stocktake-panel";
import { AssetReturnDialog, type AssetReturnTarget } from "./asset-return-dialog";
import { AssetUpsertFormDialog } from "./asset-upsert-form-dialog";
import styles from "./assets.module.css";
import {
  ASSET_COST_CATEGORY_CODES,
  ASSET_STATUSES,
  ASSET_WORKSPACE_TABS,
  assetStatusBadgeMeta,
  assetTrackingModeBadgeMeta,
  buildAssetListUrl,
  classifyAssetApiFailure,
  costCategoryLabel,
  detectForbiddenSecretPattern,
  evaluateAssetExpiryWarning,
  formatAssetVnd,
  formatBranchOptionLabel,
  normalizeAssetListResponse,
  normalizePendingIntakesResponse,
  resolveAssetWorkspaceTab,
  SECRET_FORBIDDEN_WARNING_MESSAGE,
  type AssetActiveHoldingsResponseData,
  type AssetBranchOption,
  type AssetCostCategoryCode,
  type AssetHoldingItem,
  type AssetListItem,
  type AssetListResponseData,
  type AssetPersonHoldingsResult,
  type AssetStatus,
  type AssetViewerPermissions,
  type AssetWorkspaceTabId,
  type PendingAssetIntakeItem,
} from "./assets-ui-model";
import { PersonAssetHoldingsCard } from "./person-asset-holdings-card";

const INPUT_CLASS =
  "h-11 w-full rounded-lg border border-border bg-surface px-3 text-sm text-foreground " +
  "placeholder:text-muted focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring/30";

const PAGE_LIMIT = 50;

function useOptionalAppRouter() {
  try {
    return useRouter();
  } catch {
    return null;
  }
}

export type AssetListInitialTestState = {
  readonly activeTab?: AssetWorkspaceTabId;
  readonly listData?: AssetListResponseData | null;
  readonly pendingIntakes?: PendingAssetIntakeItem[] | null;
  readonly myHoldingsData?: AssetPersonHoldingsResult | null;
  readonly assignedHoldingsData?: AssetActiveHoldingsResponseData | null;
  readonly stocktakeData?: AssetListResponseData | null;
  readonly createDialogOpen?: boolean;
  readonly todayIsoForTest?: string;
};

export function AssetListWorkspace({
  initialTab,
  initialBranchId,
  initialQuery,
  initialViewerAccess,
  initialTestState,
}: {
  initialTab?: string | null;
  initialBranchId?: string | null;
  initialQuery?: string | null;
  initialViewerAccess?: AssetViewerPermissions | null;
  initialTestState?: AssetListInitialTestState;
} = {}) {
  const router = useOptionalAppRouter();
  const { brandName } = useOrgBranding();

  const [activeTab, setActiveTab] = useState<AssetWorkspaceTabId>(
    initialTestState?.activeTab ??
      (initialViewerAccess && !initialViewerAccess.can_view_company_assets
        ? "my-holdings"
        : initialBranchId && !initialTab
          ? "physical"
          : resolveAssetWorkspaceTab(initialTab)),
  );
  const [branchId, setBranchId] = useState(initialBranchId ?? "");
  const [warehouseId, setWarehouseId] = useState("");
  const [statusFilter, setStatusFilter] = useState<"ALL" | AssetStatus>("ALL");
  const [categoryFilter, setCategoryFilter] = useState<"ALL" | AssetCostCategoryCode>("ALL");
  const [searchInput, setSearchInput] = useState(initialQuery ?? "");
  const [debouncedQuery, setDebouncedQuery] = useState(initialQuery ?? "");
  const [page, setPage] = useState(1);
  const [reloadTick, setReloadTick] = useState(0);

  const [listData, setListData] = useState<AssetListResponseData | null>(
    initialTestState?.listData ?? null,
  );
  const [pendingIntakes, setPendingIntakes] = useState<PendingAssetIntakeItem[]>(
    initialTestState?.pendingIntakes ?? [],
  );
  const [myActiveHoldingsCount, setMyActiveHoldingsCount] = useState<number>(
    initialTestState?.myHoldingsData?.summary.active_count ?? 0,
  );
  const [fallbackBranches, setFallbackBranches] = useState<AssetBranchOption[]>([]);
  const [companyScopeForbidden, setCompanyScopeForbidden] = useState(false);

  const [loading, setLoading] = useState(
    initialTestState?.listData !== undefined ||
      initialTestState?.pendingIntakes !== undefined ||
      initialTestState?.myHoldingsData !== undefined
      ? false
      : false,
  );
  const [error, setError] = useState<string | null>(null);
  const [accessLoss, setAccessLoss] = useState<
    "unauthenticated" | "forbidden" | "account_unavailable" | null
  >(null);

  const [createOpen, setCreateOpen] = useState(initialTestState?.createDialogOpen ?? false);
  const [intakeTarget, setIntakeTarget] = useState<PendingAssetIntakeItem | null>(null);
  const [qrAsset, setQrAsset] = useState<AssetListItem | null>(null);
  const [quickReturnTarget, setQuickReturnTarget] = useState<AssetReturnTarget | null>(null);
  const [assignedFilterAssetId, setAssignedFilterAssetId] = useState<string>("");

  const reqSeqRef = useRef(0);

  // Debounce search query
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(searchInput);
      setPage(1);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  const viewer = listData?.viewer ?? initialViewerAccess ?? null;
  const canViewCompanyAssets =
    Boolean(viewer?.can_view_company_assets) && !companyScopeForbidden;
  const canAssignAssets =
    Boolean(viewer?.can_assign_assets || viewer?.can_manage_assets) && !companyScopeForbidden;
  const canVerifyStocktake =
    Boolean(viewer?.can_verify_stocktake || viewer?.can_manage_assets) && !companyScopeForbidden;
  const canCreateManualAsset =
    Boolean(viewer?.can_create_manual_asset) && !companyScopeForbidden;

  // Load branch options once for branch filter combobox
  useEffect(() => {
    if (
      !canViewCompanyAssets ||
      initialTestState?.listData !== undefined ||
      (listData?.branches && listData.branches.length > 0) ||
      fallbackBranches.length > 0
    ) {
      return;
    }
    const controller = new AbortController();
    void (async () => {
      try {
        const res = await fetch("/api/branches?q=&lifecycle_group=ALL&branch_kind=ALL", {
          method: "GET",
          cache: "no-store",
          signal: controller.signal,
          headers: { Accept: "application/json" },
        });
        const payload = (await res.json().catch(() => null)) as {
          ok?: boolean;
          data?: {
            items?: Array<{
              branch_id: string;
              branch_code: string;
              display_name: string;
              branch_kind?: string;
            }>;
          };
        } | null;
        if (res.ok && payload?.data?.items) {
          setFallbackBranches(payload.data.items);
        }
      } catch {
        // Ignore fallback lookup errors
      }
    })();
    return () => controller.abort();
  }, [canViewCompanyAssets, fallbackBranches.length, initialTestState?.listData, listData?.branches]);

  // Load Company Assets or Pending Intakes based on activeTab
  useEffect(() => {
    if (
      (initialTestState?.listData !== undefined ||
        initialTestState?.pendingIntakes !== undefined ||
        initialTestState?.myHoldingsData !== undefined) &&
      reloadTick === 0
    ) {
      return;
    }

    if (
      activeTab === "my-holdings" ||
      activeTab === "assigned" ||
      activeTab === "stocktake" ||
      (!canViewCompanyAssets && initialViewerAccess != null)
    ) {
      return;
    }

    const reqSeq = ++reqSeqRef.current;
    const controller = new AbortController();

    void (async () => {
      setLoading(true);
      setError(null);
      setCompanyScopeForbidden(false);
      try {
        if (activeTab === "pending-intakes") {
          const qs = branchId ? `?branch_id=${encodeURIComponent(branchId)}` : "";
          const res = await fetch(`/api/assets/pending-intakes${qs}`, {
            method: "GET",
            cache: "no-store",
            signal: controller.signal,
            headers: { Accept: "application/json" },
          });
          const payload: unknown = await res.json().catch(() => null);
          if (controller.signal.aborted || reqSeq !== reqSeqRef.current) return;
          if (!res.ok) {
            const failure = classifyAssetApiFailure(res.status, payload);
            if (failure.kind === "unauthenticated") {
              setAccessLoss("unauthenticated");
            } else if (failure.kind === "forbidden") {
              if (failure.code === "ACTOR_NOT_AVAILABLE") {
                setAccessLoss("account_unavailable");
              } else {
                setCompanyScopeForbidden(true);
              }
            } else {
              setError(failure.message);
            }
            setLoading(false);
            return;
          }
          setPendingIntakes(normalizePendingIntakesResponse(payload) ?? []);
          setLoading(false);
          return;
        }

        const assetClass = activeTab === "intangible" ? "INTANGIBLE" : "PHYSICAL";
        const url = buildAssetListUrl({
          scope: "COMPANY",
          branchId,
          warehouseId,
          assetClass,
          status: statusFilter,
          costCategoryCode: categoryFilter,
          q: debouncedQuery,
          limit: PAGE_LIMIT,
          offset: (page - 1) * PAGE_LIMIT,
        });

        const res = await fetch(url, {
          method: "GET",
          cache: "no-store",
          signal: controller.signal,
          headers: { Accept: "application/json" },
        });
        const payload: unknown = await res.json().catch(() => null);
        if (controller.signal.aborted || reqSeq !== reqSeqRef.current) return;

        if (!res.ok) {
          const failure = classifyAssetApiFailure(res.status, payload);
          if (failure.kind === "unauthenticated") {
            setAccessLoss("unauthenticated");
          } else if (failure.kind === "forbidden") {
            if (failure.code === "ACTOR_NOT_AVAILABLE") {
              setAccessLoss("account_unavailable");
            } else {
              setCompanyScopeForbidden(true);
            }
          } else {
            setError(failure.message);
          }
          setLoading(false);
          return;
        }

        const parsed = normalizeAssetListResponse(payload);
        if (!parsed) {
          setError("Dữ liệu danh sách Kho & Tài sản trả về không đúng định dạng quy định.");
          setLoading(false);
          return;
        }
        setListData(parsed);
        setLoading(false);
      } catch {
        if (controller.signal.aborted || reqSeq !== reqSeqRef.current) return;
        setError("Không thể kết nối máy chủ để tải dữ liệu Kho & Tài sản.");
        setLoading(false);
      }
    })();

    return () => controller.abort();
  }, [
    activeTab,
    branchId,
    categoryFilter,
    debouncedQuery,
    initialTestState?.listData,
    initialTestState?.myHoldingsData,
    initialTestState?.pendingIntakes,
    page,
    reloadTick,
    statusFilter,
    warehouseId,
  ]);

  const handleMyHoldingsLoaded = useCallback((holdings: AssetHoldingItem[]) => {
    setMyActiveHoldingsCount(holdings.length);
  }, []);

  const searchSecretCheck = useMemo(
    () => detectForbiddenSecretPattern(searchInput),
    [searchInput],
  );

  const effectiveBranches = useMemo(
    () =>
      listData?.branches && listData.branches.length > 0
        ? listData.branches
        : fallbackBranches,
    [fallbackBranches, listData],
  );

  const branchComboboxOptions = useMemo<CatalogFilterOption[]>(
    () =>
      effectiveBranches.map((b) => ({
        id: b.branch_id,
        label: formatBranchOptionLabel(b.display_name, b.branch_code),
        keywords: b.branch_code,
      })),
    [effectiveBranches],
  );

  const warehouseComboboxOptions = useMemo<CatalogFilterOption[]>(
    () =>
      (listData?.warehouses ?? [])
        .filter((w) => !branchId || !w.branch_id || w.branch_id === branchId)
        .map((w) => ({
          id: w.warehouse_id,
          label: `${w.display_name} (${w.warehouse_code})`,
          keywords: w.warehouse_code,
        })),
    [branchId, listData],
  );

  const hasFilters =
    branchId !== "" ||
    warehouseId !== "" ||
    statusFilter !== "ALL" ||
    categoryFilter !== "ALL" ||
    searchInput.trim() !== "";

  const resetFilters = () => {
    setBranchId("");
    setWarehouseId("");
    setStatusFilter("ALL");
    setCategoryFilter("ALL");
    setSearchInput("");
    setDebouncedQuery("");
    setPage(1);
  };

  const visibleTabs = useMemo(
    () =>
      ASSET_WORKSPACE_TABS.filter((tab) => {
        if (tab.id === "stocktake") return canVerifyStocktake;
        return true;
      }),
    [canVerifyStocktake],
  );

  const kpis = listData?.kpis ?? null;
  const items = listData?.items ?? [];
  const total = listData?.total ?? items.length;
  const pageCount = Math.max(1, Math.ceil(total / PAGE_LIMIT));

  if (accessLoss === "unauthenticated") {
    return (
      <PageShell>
        <StatusBanner tone="warning" title="Phiên đăng nhập đã hết hạn">
          Vui lòng{" "}
          <Link href="/login?next=%2Fassets" className="font-semibold underline">
            đăng nhập lại
          </Link>{" "}
          để tiếp tục truy cập Kho, Tài sản &amp; CCDC.
        </StatusBanner>
      </PageShell>
    );
  }
  if (accessLoss === "account_unavailable") return <AccountUnavailable />;
  if (accessLoss === "forbidden") return <AccessDenied />;

  return (
    <PageShell dataTestId="assets-workspace-page">
      <PageHeader
        eyebrow={
          canViewCompanyAssets
            ? `Quản trị nguồn lực · Hệ thống vận hành ${brandName}`
            : `Không gian cá nhân · Hệ thống vận hành ${brandName}`
        }
        title={
          canViewCompanyAssets
            ? "Trung tâm Kho, Tài sản, CCDC & SIM"
            : "Tài sản & CCDC cá nhân của tôi"
        }
        badge={
          canViewCompanyAssets && kpis ? (
            <StatusBadge tone="primary" dataTestId="assets-total-badge">
              {kpis.total_assets} thẻ tài sản
            </StatusBadge>
          ) : null
        }
        description={
          canViewCompanyAssets
            ? "Quản lý xuyên suốt từ Kho Chi nhánh / HO tới từng cá nhân cầm máy tính, điện thoại, SIM công vụ, đồng phục / lô CCDC và bản quyền số — tích hợp nhập kho 1 bước, danh sách tài sản đã cấp & kiểm kê nhanh tem QR."
            : "Tra cứu và xác nhận bàn giao máy tính, điện thoại, SIM công vụ, đồng phục / CCDC và tài khoản phần mềm công ty đang giao cho bạn."
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="secondary"
              disabled={loading}
              onClick={() => setReloadTick((t) => t + 1)}
              data-testid="assets-refresh-btn"
            >
              <RefreshCw className={cn("h-4 w-4", loading && "animate-spin")} aria-hidden="true" />
              Làm mới
            </Button>
            {!canViewCompanyAssets ? (
              <Link
                href="/approvals"
                className={buttonClasses({ variant: "primary" })}
                data-testid="assets-create-proposal-link"
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                Gửi đề xuất mua sắm / cấp phát
              </Link>
            ) : canCreateManualAsset ? (
              <Button
                type="button"
                variant="primary"
                onClick={() => setCreateOpen(true)}
                data-testid="assets-create-btn"
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                Nhập tồn đầu kỳ / có sẵn
              </Button>
            ) : null}
          </div>
        }
      />

      {/* KPI Summary Cards */}
      <section
        aria-label="Chỉ số tổng quan Kho & Tài sản"
        className={cn(
          "grid gap-3",
          canViewCompanyAssets
            ? "grid-cols-2 sm:grid-cols-3 lg:grid-cols-5"
            : "grid-cols-1 sm:max-w-xs",
        )}
        data-testid="assets-kpi-grid"
      >
        <button
          type="button"
          onClick={() => setActiveTab("my-holdings")}
          data-active={activeTab === "my-holdings" ? "true" : "false"}
          data-bi-kpi="true"
          data-testid="assets-kpi-my-holdings"
          className={styles.kpiCard}
        >
          <span data-bi-kpi-label="true" className={styles.kpiLabel}>
            CCDC &amp; Tài sản của tôi
          </span>
          <span data-bi-kpi-value="true" className={styles.kpiValue}>
            {myActiveHoldingsCount}
          </span>
        </button>

        {canViewCompanyAssets ? (
          <>
            <button
              type="button"
              onClick={() => setActiveTab("physical")}
              data-active={activeTab === "physical" ? "true" : "false"}
              data-bi-kpi="true"
              data-testid="assets-kpi-total"
              className={styles.kpiCard}
            >
              <span data-bi-kpi-label="true" className={styles.kpiLabel}>
                Tổng thẻ tài sản kho
              </span>
              <span data-bi-kpi-value="true" className={styles.kpiValue}>
                {kpis ? kpis.total_assets : "—"}
              </span>
            </button>

            <div
              data-bi-kpi="true"
              data-testid="assets-kpi-in-stock"
              className={styles.kpiCard}
            >
              <span data-bi-kpi-label="true" className={styles.kpiLabel}>
                Trong kho sẵn sàng
              </span>
              <span data-bi-kpi-value="true" className={styles.kpiValue}>
                {kpis ? kpis.in_stock_count : "—"}
              </span>
            </div>

            <button
              type="button"
              onClick={() => {
                setAssignedFilterAssetId("");
                setActiveTab("assigned");
              }}
              data-active={activeTab === "assigned" ? "true" : "false"}
              data-bi-kpi="true"
              data-testid="assets-kpi-in-use"
              className={styles.kpiCard}
            >
              <span data-bi-kpi-label="true" className={styles.kpiLabel}>
                Đang cấp phát / sử dụng
              </span>
              <span data-bi-kpi-value="true" className={styles.kpiValue}>
                {kpis ? kpis.in_use_count : "—"}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab("pending-intakes")}
              data-active={activeTab === "pending-intakes" ? "true" : "false"}
              data-bi-kpi="true"
              data-testid="assets-kpi-pending-intakes"
              className={cn(styles.kpiCard, "col-span-2 sm:col-span-1")}
            >
              <span data-bi-kpi-label="true" className={styles.kpiLabel}>
                Chờ nhập kho từ Đề xuất
              </span>
              <span data-bi-kpi-value="true" className={styles.kpiValue}>
                {activeTab === "pending-intakes"
                  ? pendingIntakes.length
                  : kpis
                    ? kpis.pending_intakes_count
                    : "—"}
              </span>
            </button>
          </>
        ) : null}
      </section>

      {/* Workspace Tabs (only shown when viewer can access Company Warehouses) */}
      {canViewCompanyAssets ? (
        <div
          role="tablist"
          aria-label="Phân mục Kho & Tài sản"
          className={styles.tabBar}
          data-testid="assets-tab-bar"
        >
          {visibleTabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={activeTab === tab.id}
              className={styles.tabButton}
              onClick={() => {
                if (tab.id !== "assigned") {
                  setAssignedFilterAssetId("");
                }
                setActiveTab(tab.id);
                setError(null);
                setPage(1);
              }}
              data-testid={`assets-tab-${tab.id}`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      ) : null}

      {searchSecretCheck.blocked ? (
        <StatusBanner
          tone="error"
          title="Chặn dán khóa bí mật / token vào ô tìm kiếm"
          dataTestId="assets-search-secret-warning"
        >
          {SECRET_FORBIDDEN_WARNING_MESSAGE}
        </StatusBanner>
      ) : null}

      {/* TAB 1: My Individual CCDC & Assets */}
      {activeTab === "my-holdings" ? (
        <PersonAssetHoldingsCard
          mode="self"
          hideOpenAssetsLink
          reloadToken={reloadTick}
          onHoldingsLoaded={handleMyHoldingsLoaded}
          initialTestState={
            initialTestState?.myHoldingsData !== undefined
              ? { data: initialTestState.myHoldingsData }
              : undefined
          }
        />
      ) : null}

      {/* TAB: Assigned Active Holdings Directory (with direct Return button) */}
      {activeTab === "assigned" && canViewCompanyAssets ? (
        <AssetAssignedHoldingsPanel
          branchId={branchId}
          onBranchIdChange={setBranchId}
          filterAssetId={assignedFilterAssetId}
          onClearFilterAssetId={() => setAssignedFilterAssetId("")}
          fallbackBranches={effectiveBranches}
          fallbackWarehouses={listData?.warehouses ?? []}
          fallbackPersons={listData?.person_options ?? []}
          reloadToken={reloadTick}
          onMutated={() => setReloadTick((t) => t + 1)}
          initialTestData={initialTestState?.assignedHoldingsData}
        />
      ) : null}

      {/* TAB: Admin Quick Stocktake (QR scan + 1-click & bulk verification) */}
      {activeTab === "stocktake" && canVerifyStocktake ? (
        <AssetQuickStocktakePanel
          branchId={branchId}
          onBranchIdChange={setBranchId}
          fallbackBranches={effectiveBranches}
          reloadToken={reloadTick}
          onMutated={() => setReloadTick((t) => t + 1)}
          initialTestData={initialTestState?.stocktakeData}
        />
      ) : null}

      {/* TAB 4: Pending Warehouse Intakes from Approved Procurement */}
      {activeTab === "pending-intakes" ? (
        <div className="space-y-4" data-testid="assets-panel-pending-intakes">
          <FilterToolbar
            summary={
              <span>
                {loading
                  ? "Đang kiểm tra các phiếu mua sắm đã duyệt giải ngân…"
                  : `${pendingIntakes.length} hạng mục tài sản / CCDC chờ ghi nhận vào kho`}
              </span>
            }
            actions={
              branchId ? (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => setBranchId("")}
                >
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                  Tất cả đơn vị
                </Button>
              ) : null
            }
          >
            <div className="max-w-sm">
              <CatalogFilterCombobox
                id="pending-intakes-branch-filter"
                label="Lọc theo Chi nhánh / HO"
                allLabel="Tất cả đơn vị"
                placeholder="Gõ tìm mã hoặc tên chi nhánh…"
                includeAllOption
                allowClear
                options={branchComboboxOptions}
                value={branchId}
                onChange={setBranchId}
              />
            </div>
          </FilterToolbar>

          {companyScopeForbidden ? (
            <StatusBanner tone="info" title="Chế độ xem tài sản cá nhân">
              Tài khoản của bạn chỉ tra cứu và ký nhận tài sản đang được cấp tại mục{" "}
              <strong>CCDC &amp; Tài sản của tôi</strong>. Chức năng nhập kho mua sắm dành cho Trưởng
              chi nhánh, Thủ kho, Hành chính nhân sự và Ban Giám đốc.
            </StatusBanner>
          ) : error ? (
            <ErrorState title="Không tải được danh sách chờ nhập kho" detail={error} />
          ) : loading && pendingIntakes.length === 0 ? (
            <div
              className={cn(styles.surfacePanel, "p-8 text-center text-sm text-muted")}
              role="status"
            >
              Đang tải danh sách hạng mục chờ nhập kho…
            </div>
          ) : pendingIntakes.length === 0 ? (
            <EmptyState
              title="Không có hạng mục nào đang chờ nhập kho"
              description="Các dòng Tài sản vật lý hoặc Tài sản số trên phiếu Đề xuất Mua sắm sau khi duyệt/giải ngân sẽ tự động hiển thị tại đây."
            />
          ) : (
            <DataTableContainer dataTestId="assets-pending-intakes-table">
              <table className={DATA_TABLE_CLASS}>
                <thead className={DATA_TABLE_HEAD_CLASS}>
                  <tr>
                    <th scope="col" className={DATA_TABLE_TH_CLASS}>
                      Phiếu mua sắm &amp; Hạng mục
                    </th>
                    <th scope="col" className={DATA_TABLE_TH_CLASS}>
                      Đơn vị &amp; Kho nhận
                    </th>
                    <th scope="col" className={DATA_TABLE_TH_CLASS}>
                      Danh mục &amp; Giá trị
                    </th>
                    <th scope="col" className={DATA_TABLE_TH_CLASS}>
                      Dự kiến giao cá nhân
                    </th>
                    <th scope="col" className={`${DATA_TABLE_TH_CLASS} text-right`}>
                      Thao tác
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {pendingIntakes.map((item) => (
                    <tr
                      key={`${item.request_id}:${item.line_index}`}
                      className={DATA_TABLE_ROW_CLASS}
                      data-testid={`pending-intake-row-${item.request_code}-${item.line_index}`}
                    >
                      <td data-card-header="true" className={DATA_TABLE_TD_CLASS}>
                        <div className="space-y-0.5">
                          <div className="font-semibold text-[var(--navy)]">{item.item_name}</div>
                          <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
                            <span className="font-mono font-medium text-foreground">
                              {item.request_code}
                            </span>
                            <span>· Dòng #{item.line_index + 1}</span>
                            <StatusBadge
                              tone={item.item_kind === "INTANGIBLE_ASSET" ? "primary" : "info"}
                            >
                              {item.item_kind === "INTANGIBLE_ASSET"
                                ? "Tài sản số"
                                : "Tài sản vật lý"}
                            </StatusBadge>
                          </div>
                        </div>
                      </td>

                      <td data-label="Đơn vị & Kho nhận" className={DATA_TABLE_TD_CLASS}>
                        <div className="text-xs">
                          <div className="font-semibold text-foreground">
                            {item.branch_name || item.branch_code || "—"}
                          </div>
                          {item.warehouse_name || item.warehouse_code ? (
                            <div className="text-muted">
                              {item.warehouse_name || item.warehouse_code}
                            </div>
                          ) : null}
                        </div>
                      </td>

                      <td data-label="Danh mục & Giá trị" className={DATA_TABLE_TD_CLASS}>
                        <div className="space-y-0.5 text-xs">
                          <div>{costCategoryLabel(item.cost_category_code)}</div>
                          <div className="font-mono font-semibold text-foreground">
                            SL: {item.quantity}
                            {item.unit_price_vnd !== null
                              ? ` · ${formatAssetVnd(item.unit_price_vnd)}`
                              : ""}
                          </div>
                        </div>
                      </td>

                      <td data-label="Dự kiến giao cá nhân" className={DATA_TABLE_TD_CLASS}>
                        {item.intended_recipient_name ? (
                          <StatusBadge tone="primary">{item.intended_recipient_name}</StatusBadge>
                        ) : (
                          <span className="text-xs text-muted">Lưu tồn kho chi nhánh</span>
                        )}
                      </td>

                      <td data-card-actions="true" className={`${DATA_TABLE_TD_CLASS} text-right`}>
                        <Button
                          type="button"
                          variant="primary"
                          size="sm"
                          onClick={() => setIntakeTarget(item)}
                          data-testid={`open-intake-dialog-btn-${item.request_code}-${item.line_index}`}
                        >
                          <PackagePlus className="h-3.5 w-3.5" aria-hidden="true" />
                          Ghi nhận vào Kho / Giao cá nhân
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </DataTableContainer>
          )}
        </div>
      ) : null}

      {/* TABS 2 & 3: Physical & SIM Assets / Intangible & Licenses */}
      {activeTab === "physical" || activeTab === "intangible" ? (
        <div className="space-y-4" data-testid={`assets-panel-${activeTab}`}>
          <FilterToolbar
            dataTestId="assets-filter-toolbar"
            summary={
              <span>
                {listData
                  ? `Hiển thị ${items.length} / ${total} thẻ tài sản (${
                      activeTab === "intangible"
                        ? "Tài sản số & Bản quyền"
                        : "Tài sản vật lý & SIM"
                    })`
                  : "Đang tải danh sách tài sản…"}
              </span>
            }
            actions={
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={!hasFilters}
                onClick={resetFilters}
                data-testid="assets-reset-filters-btn"
              >
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                Đặt lại bộ lọc
              </Button>
            }
          >
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
              <div className="flex min-w-0 flex-col gap-1 text-sm lg:col-span-2">
                <label htmlFor="assets-search-input" className="font-medium text-muted">
                  Tìm nhanh (Mã TS, tên, Serial/IMEI, SĐT SIM, người đang giữ)
                </label>
                <div className="relative">
                  <Search
                    className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted"
                    aria-hidden="true"
                  />
                  <input
                    id="assets-search-input"
                    data-testid="assets-search-input"
                    type="search"
                    maxLength={160}
                    value={searchInput}
                    onChange={(e) => setSearchInput(e.target.value)}
                    placeholder="VD: TS-2026, 0988..., IMEI, Nguyễn Văn A…"
                    className={cn(INPUT_CLASS, "pl-9")}
                  />
                </div>
              </div>

              <CatalogFilterCombobox
                id="assets-branch-filter"
                dataTestId="assets-branch-filter-combobox"
                label="Đơn vị (Chi nhánh / HO)"
                allLabel="Tất cả đơn vị"
                placeholder="Tìm chi nhánh…"
                includeAllOption
                allowClear
                options={branchComboboxOptions}
                value={branchId}
                onChange={(nextBranch) => {
                  setBranchId(nextBranch);
                  setWarehouseId("");
                  setPage(1);
                }}
              />

              {warehouseComboboxOptions.length > 0 ? (
                <CatalogFilterCombobox
                  id="assets-warehouse-filter"
                  label="Kho trực thuộc"
                  allLabel="Tất cả kho"
                  placeholder="Tìm kho…"
                  includeAllOption
                  allowClear
                  options={warehouseComboboxOptions}
                  value={warehouseId}
                  onChange={(nextWh) => {
                    setWarehouseId(nextWh);
                    setPage(1);
                  }}
                />
              ) : (
                <div className="flex min-w-0 flex-col gap-1 text-sm">
                  <label htmlFor="assets-category-filter" className="font-medium text-muted">
                    Danh mục CCDC
                  </label>
                  <select
                    id="assets-category-filter"
                    className={INPUT_CLASS}
                    value={categoryFilter}
                    onChange={(e) => {
                      setCategoryFilter(e.target.value as "ALL" | AssetCostCategoryCode);
                      setPage(1);
                    }}
                  >
                    <option value="ALL">Tất cả danh mục</option>
                    {ASSET_COST_CATEGORY_CODES.map((code) => (
                      <option key={code} value={code}>
                        {costCategoryLabel(code)}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="flex min-w-0 flex-col gap-1 text-sm">
                <label htmlFor="assets-status-filter" className="font-medium text-muted">
                  Trạng thái
                </label>
                <select
                  id="assets-status-filter"
                  data-testid="assets-status-filter"
                  className={INPUT_CLASS}
                  value={statusFilter}
                  onChange={(e) => {
                    setStatusFilter(e.target.value as "ALL" | AssetStatus);
                    setPage(1);
                  }}
                >
                  <option value="ALL">Tất cả trạng thái</option>
                  {ASSET_STATUSES.map((st) => (
                    <option key={st} value={st}>
                      {assetStatusBadgeMeta(st).label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </FilterToolbar>

          {companyScopeForbidden ? (
            <StatusBanner tone="info" title="Chế độ tra cứu tài sản cá nhân">
              Tài khoản của bạn được phân quyền xem và xác nhận bàn giao đối với các thiết bị /
              CCDC gắn trực tiếp cho bạn tại mục <strong>CCDC &amp; Tài sản của tôi</strong>.
            </StatusBanner>
          ) : error ? (
            <ErrorState title="Không tải được danh sách tài sản" detail={error} />
          ) : loading && !listData ? (
            <div
              className={cn(styles.surfacePanel, "p-8 text-center text-sm text-muted")}
              role="status"
            >
              Đang tải danh sách tài sản…
            </div>
          ) : items.length === 0 ? (
            <EmptyState
              title={
                hasFilters
                  ? "Không tìm thấy tài sản phù hợp với bộ lọc"
                  : "Chưa có thẻ tài sản nào trong phân mục này"
              }
              description={
                hasFilters
                  ? "Thử đặt lại bộ lọc hoặc tìm theo mã tài sản, số Serial/IMEI, số điện thoại SIM công vụ."
                  : "Khởi tạo tài sản mới hoặc nhập kho 1 bước từ phiếu Đề xuất Mua sắm đã duyệt."
              }
            />
          ) : (
            <>
              <DataTableContainer dataTestId="assets-list-table-container">
                <table className={DATA_TABLE_CLASS} data-testid="assets-list-table">
                  <thead className={DATA_TABLE_HEAD_CLASS}>
                    <tr>
                      <th scope="col" className={DATA_TABLE_TH_CLASS}>
                        Mã &amp; Tên tài sản / CCDC
                      </th>
                      <th scope="col" className={DATA_TABLE_TH_CLASS}>
                        Đơn vị &amp; Kho lưu trữ
                      </th>
                      <th scope="col" className={DATA_TABLE_TH_CLASS}>
                        {activeTab === "intangible"
                          ? "Tài khoản / Chu kỳ / Hạn dùng"
                          : "Serial · SĐT SIM · Bảo hành"}
                      </th>
                      <th scope="col" className={DATA_TABLE_TH_CLASS}>
                        Số lượng &amp; Người đang giữ
                      </th>
                      <th scope="col" className={DATA_TABLE_TH_CLASS}>
                        Trạng thái
                      </th>
                      <th scope="col" className={`${DATA_TABLE_TH_CLASS} text-right`}>
                        Thao tác
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((item) => {
                      const statusMeta = assetStatusBadgeMeta(item.status);
                      const modeMeta = assetTrackingModeBadgeMeta(item.tracking_mode);
                      const expDate =
                        item.asset_class === "INTANGIBLE"
                          ? item.expires_on
                          : item.warranty_expires_on;
                      const expWarn = evaluateAssetExpiryWarning(
                        expDate,
                        initialTestState?.todayIsoForTest,
                      );
                      const detailHref = `/assets/${encodeURIComponent(item.asset_id)}`;

                      return (
                        <tr
                          key={item.asset_id}
                          className={DATA_TABLE_ROW_CLASS}
                          data-testid={`asset-row-${item.asset_code}`}
                        >
                          <td data-card-header="true" className={DATA_TABLE_TD_CLASS}>
                            <div className="space-y-1">
                              <Link
                                href={detailHref}
                                className="font-semibold text-[var(--navy)] hover:text-primary hover:underline"
                              >
                                {item.display_name}
                              </Link>
                              <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted">
                                <span className="font-mono font-semibold text-foreground/90">
                                  {item.asset_code}
                                </span>
                                <span>· {costCategoryLabel(item.cost_category_code)}</span>
                                {item.purchase_cost_vnd !== null ? (
                                  <span className="font-mono">
                                    · {formatAssetVnd(item.purchase_cost_vnd)}
                                  </span>
                                ) : null}
                              </div>
                            </div>
                          </td>

                          <td data-label="Đơn vị & Kho" className={DATA_TABLE_TD_CLASS}>
                            <div className="space-y-0.5 text-xs">
                              {item.branch_id ? (
                                <Link
                                  href={`/branches/${encodeURIComponent(item.branch_id)}?tab=warehouses`}
                                  className="font-semibold text-foreground hover:text-primary hover:underline"
                                >
                                  {item.branch_name || item.branch_code || "Đơn vị"}
                                </Link>
                              ) : (
                                <span className="font-semibold text-foreground">
                                  {item.branch_name || "—"}
                                </span>
                              )}
                              <div className="text-muted">
                                {item.warehouse_name || item.warehouse_code || "—"}
                              </div>
                            </div>
                          </td>

                          <td data-label="Định danh & Hạn" className={DATA_TABLE_TD_CLASS}>
                            <div className="space-y-1 text-xs">
                              {item.sim_phone_number ? (
                                <a
                                  href={`tel:${item.sim_phone_number}`}
                                  className="inline-flex items-center gap-1 font-mono font-semibold text-primary hover:underline"
                                >
                                  <Phone className="h-3 w-3" aria-hidden="true" />
                                  {item.sim_phone_number}
                                  {item.sim_carrier ? ` (${item.sim_carrier})` : ""}
                                </a>
                              ) : null}
                              {item.serial_or_imei ? (
                                <div className="font-mono text-foreground">
                                  S/N: {item.serial_or_imei}
                                </div>
                              ) : null}
                              {item.brand_model ? (
                                <div className="text-muted">{item.brand_model}</div>
                              ) : null}
                              {item.account_identifier ? (
                                <div className="font-mono text-foreground">
                                  TK: {item.account_identifier}
                                </div>
                              ) : null}
                              {item.credential_vault_ref ? (
                                <div className="text-muted">
                                  Vault: {item.credential_vault_ref}
                                </div>
                              ) : null}
                              {expDate ? (
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="text-muted">
                                    Hạn: {formatVnDate(expDate)}
                                  </span>
                                  {expWarn.isWarning && expWarn.label ? (
                                    <StatusBadge tone={expWarn.tone}>{expWarn.label}</StatusBadge>
                                  ) : null}
                                </div>
                              ) : null}
                            </div>
                          </td>

                          <td data-label="Số lượng & Người giữ" className={DATA_TABLE_TD_CLASS}>
                            <div className="space-y-1 text-xs">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="font-mono font-semibold tabular-nums text-foreground">
                                  Kho trống: {item.available_quantity}/{item.total_quantity}
                                </span>
                                <StatusBadge tone={modeMeta.tone}>{modeMeta.label}</StatusBadge>
                              </div>
                              {item.active_holder_summary ? (
                                <div className="font-medium text-[var(--navy)]">
                                  Đang giữ: {item.active_holder_summary}
                                </div>
                              ) : item.total_quantity - item.available_quantity > 0 ? (
                                <div className="text-muted">
                                  Đang cấp phát: {item.total_quantity - item.available_quantity}
                                </div>
                              ) : (
                                <div className="text-muted">Chưa bàn giao cá nhân</div>
                              )}
                            </div>
                          </td>

                          <td data-label="Trạng thái" className={DATA_TABLE_TD_CLASS}>
                            <StatusBadge tone={statusMeta.tone} dot>
                              {statusMeta.label}
                            </StatusBadge>
                          </td>

                          <td
                            data-card-actions="true"
                            className={`${DATA_TABLE_TD_CLASS} text-right`}
                          >
                            <RowActionCluster>
                              {canAssignAssets &&
                              item.active_holders &&
                              item.active_holders.length === 1 ? (
                                <Button
                                  type="button"
                                  variant="secondary"
                                  size="sm"
                                  onClick={() => {
                                    const h = item.active_holders![0];
                                    setQuickReturnTarget({
                                      holding_id: h.holding_id,
                                      asset_id: item.asset_id,
                                      asset_code: item.asset_code,
                                      display_name: item.display_name,
                                      holder_display_name: h.holder_display_name,
                                      holder_employee_code: h.holder_employee_code,
                                      assigned_quantity: h.assigned_quantity,
                                      branch_id: item.branch_id || null,
                                      warehouse_id: item.warehouse_id || null,
                                      warehouse_name: item.warehouse_name,
                                      version: h.version,
                                    });
                                  }}
                                  data-testid={`asset-quick-return-${item.asset_code}`}
                                >
                                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                                  Thu hồi
                                </Button>
                              ) : canAssignAssets &&
                                item.active_holders &&
                                item.active_holders.length > 1 ? (
                                <Button
                                  type="button"
                                  variant="secondary"
                                  size="sm"
                                  onClick={() => {
                                    setAssignedFilterAssetId(item.asset_id);
                                    setActiveTab("assigned");
                                  }}
                                  data-testid={`asset-view-assigned-${item.asset_code}`}
                                >
                                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                                  Thu hồi ({item.active_holders.length})
                                </Button>
                              ) : null}
                              <Button
                                type="button"
                                variant="secondary"
                                size="sm"
                                onClick={() => setQrAsset(item)}
                                data-testid={`asset-open-qr-${item.asset_code}`}
                              >
                                <QrCode className="h-3.5 w-3.5" aria-hidden="true" />
                                Tem QR
                              </Button>
                              <Link
                                href={detailHref}
                                className={buttonClasses({ variant: "soft", size: "sm" })}
                                data-testid={`asset-open-detail-${item.asset_code}`}
                              >
                                <Boxes className="h-3.5 w-3.5" aria-hidden="true" />
                                Hồ sơ &amp; Cấp phát
                                <ExternalLink className="h-3 w-3" aria-hidden="true" />
                              </Link>
                            </RowActionCluster>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </DataTableContainer>

              <OffsetPager
                page={page}
                pageCount={pageCount}
                total={total}
                disabled={loading}
                onPageChange={setPage}
              />
            </>
          )}
        </div>
      ) : null}

      {/* Create Opening-Balance Asset Dialog (Admin / BoD only) */}
      {canCreateManualAsset ? (
        <AssetUpsertFormDialog
          open={createOpen}
          onOpenChange={setCreateOpen}
          mode="create"
          defaultBranchId={branchId}
          defaultAssetClass={activeTab === "intangible" ? "INTANGIBLE" : "PHYSICAL"}
          branches={effectiveBranches}
          warehouses={listData?.warehouses ?? []}
          onSaved={(createdId) => {
            if (createdId && router) {
              router.push(`/assets/${encodeURIComponent(createdId)}`);
            } else {
              setReloadTick((t) => t + 1);
            }
          }}
        />
      ) : null}

      {/* 1-Step Approval Intake + Immediate Handover Dialog */}
      <ApprovalAssetIntakeDialog
        open={intakeTarget !== null}
        onClose={() => setIntakeTarget(null)}
        onCompleted={() => setReloadTick((t) => t + 1)}
        item={intakeTarget}
        warehouses={listData?.warehouses}
        personOptions={listData?.person_options}
      />

      {/* Direct Return Holding Dialog from List Rows */}
      <AssetReturnDialog
        target={quickReturnTarget}
        warehouses={listData?.warehouses ?? []}
        onClose={() => setQuickReturnTarget(null)}
        onCompleted={() => setReloadTick((t) => t + 1)}
      />

      {/* Printable QR Sticker Dialog */}
      {qrAsset ? (
        <AssetQrStickerDialog
          open={qrAsset !== null}
          onOpenChange={(next) => {
            if (!next) setQrAsset(null);
          }}
          asset={qrAsset}
        />
      ) : null}
    </PageShell>
  );
}
