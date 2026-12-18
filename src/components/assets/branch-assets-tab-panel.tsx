"use client";

import {
  Boxes,
  ExternalLink,
  PackagePlus,
  Phone,
  Plus,
  QrCode,
  RefreshCw,
  Search,
} from "lucide-react";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";

import { EmptyState } from "@/components/reporting/empty-state";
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
import { OffsetPager } from "@/components/ui/offset-pager";
import { StatusBanner } from "@/components/ui/status-banner";
import { cn } from "@/lib/utils";
import { formatVnDate } from "@/lib/vn-date-format";

import { ApprovalAssetIntakeDialog } from "./approval-asset-intake-dialog";
import { AssetQrStickerDialog } from "./asset-qr-sticker-dialog";
import { AssetUpsertFormDialog } from "./asset-upsert-form-dialog";
import styles from "./assets.module.css";
import {
  ASSET_STATUSES,
  assetStatusBadgeMeta,
  assetTrackingModeBadgeMeta,
  buildAssetListUrl,
  classifyAssetApiFailure,
  costCategoryLabel,
  evaluateAssetExpiryWarning,
  formatAssetVnd,
  normalizeAssetListResponse,
  normalizePendingIntakesResponse,
  type AssetClass,
  type AssetListItem,
  type AssetListResponseData,
  type AssetStatus,
  type PendingAssetIntakeItem,
} from "./assets-ui-model";

const INPUT_CLASS =
  "h-10 w-full rounded-lg border border-border bg-surface px-3 text-sm text-foreground " +
  "placeholder:text-muted focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring/30";

export type BranchAssetsTabWarehouseInput = {
  warehouse_id: string;
  warehouse_code: string;
  display_name: string;
  warehouse_kind: string;
  active: boolean;
};

export type BranchAssetsTabPanelTestState = {
  readonly activeSubTab?: "physical" | "intangible" | "pending-intakes";
  readonly listData?: AssetListResponseData | null;
  readonly pendingIntakes?: PendingAssetIntakeItem[] | null;
  readonly todayIsoForTest?: string;
};

export type BranchAssetsTabPanelProps = {
  branchId: string;
  branchName: string;
  warehouses: ReadonlyArray<BranchAssetsTabWarehouseInput>;
  canManage: boolean;
  initialTestState?: BranchAssetsTabPanelTestState;
};

const PAGE_LIMIT = 50;

export function BranchAssetsTabPanel({
  branchId,
  branchName,
  warehouses,
  canManage,
  initialTestState,
}: BranchAssetsTabPanelProps) {
  const [subTab, setSubTab] = useState<"physical" | "intangible" | "pending-intakes">(
    initialTestState?.activeSubTab ?? "physical",
  );
  const [warehouseId, setWarehouseId] = useState("");
  const [statusFilter, setStatusFilter] = useState<"ALL" | AssetStatus>("ALL");
  const [searchInput, setSearchInput] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [page, setPage] = useState(1);
  const [reloadTick, setReloadTick] = useState(0);

  const [listData, setListData] = useState<AssetListResponseData | null>(
    initialTestState?.listData ?? null,
  );
  const [pendingIntakes, setPendingIntakes] = useState<PendingAssetIntakeItem[]>(
    initialTestState?.pendingIntakes ?? [],
  );
  const [loading, setLoading] = useState(
    initialTestState?.listData !== undefined || initialTestState?.pendingIntakes !== undefined
      ? false
      : true,
  );
  const [error, setError] = useState<string | null>(null);

  const [createOpen, setCreateOpen] = useState(false);
  const [intakeTarget, setIntakeTarget] = useState<PendingAssetIntakeItem | null>(null);
  const [qrAsset, setQrAsset] = useState<AssetListItem | null>(null);

  const reqSeqRef = useRef(0);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(searchInput);
      setPage(1);
    }, 240);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    if (
      (initialTestState?.listData !== undefined ||
        initialTestState?.pendingIntakes !== undefined) &&
      reloadTick === 0
    ) {
      return;
    }

    const reqSeq = ++reqSeqRef.current;
    const controller = new AbortController();

    void (async () => {
      setLoading(true);
      setError(null);
      try {
        if (subTab === "pending-intakes") {
          const res = await fetch(
            `/api/assets/pending-intakes?branch_id=${encodeURIComponent(branchId)}`,
            {
              method: "GET",
              cache: "no-store",
              signal: controller.signal,
              headers: { Accept: "application/json" },
            },
          );
          const payload: unknown = await res.json().catch(() => null);
          if (controller.signal.aborted || reqSeq !== reqSeqRef.current) return;
          if (!res.ok) {
            setError(classifyAssetApiFailure(res.status, payload).message);
            setLoading(false);
            return;
          }
          setPendingIntakes(normalizePendingIntakesResponse(payload) ?? []);
          setLoading(false);
          return;
        }

        const assetClass: AssetClass = subTab === "intangible" ? "INTANGIBLE" : "PHYSICAL";
        const url = buildAssetListUrl({
          scope: "COMPANY",
          branchId,
          warehouseId,
          assetClass,
          status: statusFilter,
          costCategoryCode: "ALL",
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
          setError(classifyAssetApiFailure(res.status, payload).message);
          setLoading(false);
          return;
        }
        const parsed = normalizeAssetListResponse(payload);
        if (!parsed) {
          setError("Phản hồi danh sách tài sản tại kho đơn vị không hợp lệ.");
          setLoading(false);
          return;
        }
        setListData(parsed);
        setLoading(false);
      } catch {
        if (controller.signal.aborted || reqSeq !== reqSeqRef.current) return;
        setError("Không thể kết nối máy chủ để tải danh sách tài sản của chi nhánh.");
        setLoading(false);
      }
    })();

    return () => controller.abort();
  }, [
    branchId,
    debouncedQuery,
    initialTestState?.listData,
    initialTestState?.pendingIntakes,
    page,
    reloadTick,
    statusFilter,
    subTab,
    warehouseId,
  ]);

  const warehouseOptions = useMemo<CatalogFilterOption[]>(
    () =>
      warehouses.map((w) => ({
        id: w.warehouse_id,
        label: `${w.display_name} (${w.warehouse_code})`,
        keywords: w.warehouse_code,
      })),
    [warehouses],
  );

  const mappedWarehouses = useMemo(
    () =>
      warehouses.map((w) => ({
        ...w,
        branch_id: branchId,
      })),
    [branchId, warehouses],
  );

  const canCreateManual =
    canManage && listData?.viewer?.can_create_manual_asset === true;
  const items = listData?.items ?? [];
  const total = listData?.total ?? items.length;
  const pageCount = Math.max(1, Math.ceil(total / PAGE_LIMIT));

  return (
    <section
      className={cn(styles.surfacePanel, "p-4 sm:p-5 space-y-4")}
      data-bi-panel="card"
      data-testid="branch-assets-tab-panel"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-base font-semibold text-[var(--navy)]">
            Tài sản, CCDC, SIM &amp; Bản quyền tại {branchName}
          </h3>
          <p className="text-xs text-muted">
            Quản lý tập trung thiết bị vật lý, lô CCDC, SIM công vụ, tài sản số và các hạng mục mua
            sắm chờ nhập kho tại đơn vị.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={loading}
            onClick={() => setReloadTick((t) => t + 1)}
          >
            <RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} aria-hidden="true" />
            Làm mới
          </Button>
          <Link
            href={`/assets?tab=physical&branch_id=${encodeURIComponent(branchId)}`}
            className={buttonClasses({ variant: "soft", size: "sm" })}
          >
            <Boxes className="h-3.5 w-3.5" aria-hidden="true" />
            Trung tâm Kho &amp; Tài sản
          </Link>
          {canCreateManual ? (
            <Button
              type="button"
              variant="primary"
              size="sm"
              onClick={() => setCreateOpen(true)}
              data-testid="branch-assets-create-btn"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              Nhập tồn đầu kỳ / có sẵn
            </Button>
          ) : null}
        </div>
      </div>

      {/* Sub-tab bar */}
      <div
        role="tablist"
        aria-label="Phân nhóm tài sản tại chi nhánh"
        className={styles.tabBar}
      >
        {(
          [
            ["physical", "Tài sản vật lý & SIM"],
            ["intangible", "Tài sản số & Bản quyền"],
            ["pending-intakes", "Chờ nhập kho từ Đề xuất"],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={subTab === id}
            className={styles.tabButton}
            onClick={() => {
              setSubTab(id);
              setPage(1);
            }}
            data-testid={`branch-assets-subtab-${id}`}
          >
            {label}
          </button>
        ))}
      </div>

      {subTab !== "pending-intakes" ? (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="relative">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted"
              aria-hidden="true"
            />
            <input
              type="search"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Mã TS, tên, Serial/IMEI, SĐT SIM, người giữ…"
              className={cn(INPUT_CLASS, "pl-9")}
              data-testid="branch-assets-search-input"
            />
          </div>

          <CatalogFilterCombobox
            id="branch-assets-warehouse-filter"
            label=""
            allLabel="Tất cả kho của đơn vị"
            placeholder="Lọc theo kho…"
            includeAllOption
            allowClear
            options={warehouseOptions}
            value={warehouseId}
            onChange={(nextWh) => {
              setWarehouseId(nextWh);
              setPage(1);
            }}
          />

          <select
            className={INPUT_CLASS}
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value as "ALL" | AssetStatus);
              setPage(1);
            }}
            aria-label="Lọc trạng thái tài sản"
          >
            <option value="ALL">Tất cả trạng thái</option>
            {ASSET_STATUSES.map((st) => (
              <option key={st} value={st}>
                {assetStatusBadgeMeta(st).label}
              </option>
            ))}
          </select>
        </div>
      ) : null}

      {error ? (
        <StatusBanner tone="error" title="Không tải được dữ liệu Kho & Tài sản">
          {error}
        </StatusBanner>
      ) : null}

      {subTab === "pending-intakes" ? (
        loading && pendingIntakes.length === 0 ? (
          <p role="status" className="py-8 text-center text-sm text-muted">
            Đang kiểm tra các phiếu mua sắm đã duyệt chờ nhập kho…
          </p>
        ) : pendingIntakes.length === 0 ? (
          <EmptyState
            title="Không có hạng mục chờ nhập kho tại đơn vị này"
            description="Khi phiếu đề xuất mua sắm gắn chi nhánh được duyệt giải ngân, các dòng thiết bị vật lý & tài sản số sẽ xuất hiện tại đây."
          />
        ) : (
          <DataTableContainer dataTestId="branch-pending-intakes-table">
            <table className={DATA_TABLE_CLASS}>
              <thead className={DATA_TABLE_HEAD_CLASS}>
                <tr>
                  <th scope="col" className={DATA_TABLE_TH_CLASS}>
                    Phiếu đề xuất &amp; Hạng mục
                  </th>
                  <th scope="col" className={DATA_TABLE_TH_CLASS}>
                    Danh mục &amp; Số lượng
                  </th>
                  <th scope="col" className={DATA_TABLE_TH_CLASS}>
                    Dự kiến cấp cá nhân
                  </th>
                  <th scope="col" className={`${DATA_TABLE_TH_CLASS} text-right`}>
                    Thao tác
                  </th>
                </tr>
              </thead>
              <tbody>
                {pendingIntakes.map((pItem) => (
                  <tr
                    key={`${pItem.request_id}:${pItem.line_index}`}
                    className={DATA_TABLE_ROW_CLASS}
                  >
                    <td data-card-header="true" className={DATA_TABLE_TD_CLASS}>
                      <div className="font-semibold text-[var(--navy)]">{pItem.item_name}</div>
                      <div className="font-mono text-xs text-muted">
                        Phiếu {pItem.request_code} · Dòng #{pItem.line_index + 1}
                      </div>
                    </td>
                    <td data-label="Danh mục & Số lượng" className={DATA_TABLE_TD_CLASS}>
                      <div className="text-xs">
                        <div>{costCategoryLabel(pItem.cost_category_code)}</div>
                        <div className="font-mono font-semibold text-foreground">
                          SL: {pItem.quantity}
                          {pItem.unit_price_vnd !== null
                            ? ` · ${formatAssetVnd(pItem.unit_price_vnd)}`
                            : ""}
                        </div>
                      </div>
                    </td>
                    <td data-label="Dự kiến cấp cá nhân" className={DATA_TABLE_TD_CLASS}>
                      <span className="text-xs text-foreground">
                        {pItem.intended_recipient_name || "Lưu tồn kho đơn vị"}
                      </span>
                    </td>
                    <td data-card-actions="true" className={`${DATA_TABLE_TD_CLASS} text-right`}>
                      {canManage ? (
                        <Button
                          type="button"
                          variant="primary"
                          size="sm"
                          onClick={() => setIntakeTarget(pItem)}
                          data-testid={`branch-intake-btn-${pItem.request_code}-${pItem.line_index}`}
                        >
                          <PackagePlus className="h-3.5 w-3.5" aria-hidden="true" />
                          Nhập kho / Giao cá nhân
                        </Button>
                      ) : (
                        <span className="text-xs text-muted">Chờ Thủ kho / Trưởng CN</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </DataTableContainer>
        )
      ) : loading && items.length === 0 ? (
        <p role="status" className="py-8 text-center text-sm text-muted">
          Đang tải danh sách tài sản tại kho {branchName}…
        </p>
      ) : items.length === 0 ? (
        <EmptyState
          title="Chưa có tài sản phù hợp trong kho đơn vị"
          description="Thêm mới tài sản hoặc chuyển sang mục Chờ nhập kho từ Đề xuất để ghi nhận từ phiếu mua sắm đã duyệt."
        />
      ) : (
        <>
          <DataTableContainer dataTestId="branch-assets-table">
            <table className={DATA_TABLE_CLASS}>
              <thead className={DATA_TABLE_HEAD_CLASS}>
                <tr>
                  <th scope="col" className={DATA_TABLE_TH_CLASS}>
                    Mã &amp; Tên tài sản
                  </th>
                  <th scope="col" className={DATA_TABLE_TH_CLASS}>
                    Kho &amp; Tồn khả dụng
                  </th>
                  <th scope="col" className={DATA_TABLE_TH_CLASS}>
                    Định danh / Hạn dùng
                  </th>
                  <th scope="col" className={DATA_TABLE_TH_CLASS}>
                    Trạng thái &amp; Người giữ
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
                      data-testid={`branch-asset-row-${item.asset_code}`}
                    >
                      <td data-card-header="true" className={DATA_TABLE_TD_CLASS}>
                        <div className="space-y-0.5">
                          <Link
                            href={detailHref}
                            className="font-semibold text-[var(--navy)] hover:text-primary hover:underline"
                          >
                            {item.display_name}
                          </Link>
                          <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted">
                            <span className="font-mono font-semibold text-foreground/85">
                              {item.asset_code}
                            </span>
                            <span>· {costCategoryLabel(item.cost_category_code)}</span>
                          </div>
                        </div>
                      </td>

                      <td data-label="Kho & Tồn khả dụng" className={DATA_TABLE_TD_CLASS}>
                        <div className="space-y-1 text-xs">
                          <div className="font-medium text-foreground">
                            {item.warehouse_name || item.warehouse_code || "—"}
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-mono font-semibold tabular-nums text-foreground">
                              Trống {item.available_quantity}/{item.total_quantity}
                            </span>
                            <StatusBadge tone={modeMeta.tone}>{modeMeta.label}</StatusBadge>
                          </div>
                        </div>
                      </td>

                      <td data-label="Định danh / Hạn dùng" className={DATA_TABLE_TD_CLASS}>
                        <div className="space-y-0.5 text-xs">
                          {item.sim_phone_number ? (
                            <div className="inline-flex items-center gap-1 font-mono font-medium text-primary">
                              <Phone className="h-3 w-3" aria-hidden="true" />
                              {item.sim_phone_number}
                              {item.sim_carrier ? ` (${item.sim_carrier})` : ""}
                            </div>
                          ) : null}
                          {item.serial_or_imei ? (
                            <div className="font-mono text-muted">S/N: {item.serial_or_imei}</div>
                          ) : null}
                          {item.account_identifier ? (
                            <div className="font-mono text-muted">TK: {item.account_identifier}</div>
                          ) : null}
                          {expDate ? (
                            <div className="flex flex-wrap items-center gap-1">
                              <span className="text-muted">Hạn: {formatVnDate(expDate)}</span>
                              {expWarn.isWarning && expWarn.label ? (
                                <StatusBadge tone={expWarn.tone}>{expWarn.label}</StatusBadge>
                              ) : null}
                            </div>
                          ) : null}
                        </div>
                      </td>

                      <td data-label="Trạng thái & Người giữ" className={DATA_TABLE_TD_CLASS}>
                        <div className="space-y-1 text-xs">
                          <StatusBadge tone={statusMeta.tone} dot>
                            {statusMeta.label}
                          </StatusBadge>
                          {item.active_holder_summary ? (
                            <div className="font-medium text-foreground">
                              {item.active_holder_summary}
                            </div>
                          ) : null}
                        </div>
                      </td>

                      <td data-card-actions="true" className={`${DATA_TABLE_TD_CLASS} text-right`}>
                        <RowActionCluster>
                          <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            onClick={() => setQrAsset(item)}
                          >
                            <QrCode className="h-3.5 w-3.5" aria-hidden="true" />
                            Tem QR
                          </Button>
                          <Link
                            href={detailHref}
                            className={buttonClasses({ variant: "soft", size: "sm" })}
                          >
                            <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                            Chi tiết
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

      {canCreateManual ? (
        <AssetUpsertFormDialog
          open={createOpen}
          onOpenChange={setCreateOpen}
          mode="create"
          defaultBranchId={branchId}
          defaultWarehouseId={warehouses.find((w) => w.active)?.warehouse_id ?? ""}
          defaultAssetClass={subTab === "intangible" ? "INTANGIBLE" : "PHYSICAL"}
          branches={[
            {
              branch_id: branchId,
              branch_code: branchName,
              display_name: branchName,
            },
          ]}
          warehouses={mappedWarehouses}
          onSaved={() => setReloadTick((t) => t + 1)}
        />
      ) : null}

      <ApprovalAssetIntakeDialog
        open={intakeTarget !== null}
        onClose={() => setIntakeTarget(null)}
        onCompleted={() => setReloadTick((t) => t + 1)}
        item={intakeTarget}
        branchId={branchId}
        warehouses={mappedWarehouses}
        personOptions={listData?.person_options}
      />

      {qrAsset ? (
        <AssetQrStickerDialog
          open={qrAsset !== null}
          onOpenChange={(next) => {
            if (!next) setQrAsset(null);
          }}
          asset={qrAsset}
        />
      ) : null}
    </section>
  );
}
