"use client";

import {
  ExternalLink,
  Phone,
  RotateCcw,
  Search,
  UserCheck,
} from "lucide-react";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";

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
import { cn } from "@/lib/utils";
import { formatVnDate, formatVnDateTime } from "@/lib/vn-date-format";

import { AssetReturnDialog, type AssetReturnTarget } from "./asset-return-dialog";
import {
  PersonAssetHoldingsDialog,
  type PersonAssetHoldingsDialogTarget,
} from "./person-asset-holdings-dialog";
import styles from "./assets.module.css";
import {
  assetClassBadgeMeta,
  buildActiveHoldingsUrl,
  classifyAssetApiFailure,
  costCategoryLabel,
  formatAssetVnd,
  formatBranchOptionLabel,
  normalizeActiveHoldingsResponse,
  type AssetActiveHoldingsListItem,
  type AssetActiveHoldingsResponseData,
  type AssetBranchOption,
  type AssetHoldingAckState,
  type AssetPersonOption,
  type AssetWarehouseOption,
} from "./assets-ui-model";

const INPUT_CLASS =
  "h-11 w-full rounded-lg border border-border bg-surface px-3 text-sm text-foreground " +
  "placeholder:text-muted focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring/30";

const PAGE_LIMIT = 50;

export function AssetAssignedHoldingsPanel({
  branchId,
  onBranchIdChange,
  filterAssetId,
  onClearFilterAssetId,
  fallbackBranches,
  fallbackWarehouses,
  fallbackPersons,
  reloadToken,
  onMutated,
  initialTestData,
}: {
  branchId: string;
  onBranchIdChange: (nextBranchId: string) => void;
  filterAssetId?: string;
  onClearFilterAssetId?: () => void;
  fallbackBranches: AssetBranchOption[];
  fallbackWarehouses: AssetWarehouseOption[];
  fallbackPersons: AssetPersonOption[];
  reloadToken: number;
  onMutated: () => void;
  initialTestData?: AssetActiveHoldingsResponseData | null;
}) {
  const [holderPersonId, setHolderPersonId] = useState("");
  const [ackState, setAckState] = useState<AssetHoldingAckState>("ALL");
  const [searchInput, setSearchInput] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [page, setPage] = useState(1);
  const [localTick, setLocalTick] = useState(0);

  const [data, setData] = useState<AssetActiveHoldingsResponseData | null>(
    initialTestData ?? null,
  );
  const [loading, setLoading] = useState(initialTestData !== undefined ? false : true);
  const [error, setError] = useState<string | null>(null);
  const [returnTarget, setReturnTarget] = useState<AssetReturnTarget | null>(null);
  const [holderPopupTarget, setHolderPopupTarget] =
    useState<PersonAssetHoldingsDialogTarget | null>(null);

  const reqSeqRef = useRef(0);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(searchInput);
      setPage(1);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    if (initialTestData !== undefined && localTick === 0 && reloadToken === 0) {
      return;
    }
    const reqSeq = ++reqSeqRef.current;
    const controller = new AbortController();

    void (async () => {
      setLoading(true);
      setError(null);
      try {
        const url = buildActiveHoldingsUrl({
          branchId: branchId || undefined,
          holderPersonId: holderPersonId || undefined,
          assetId: filterAssetId || undefined,
          ackState,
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
        const parsed = normalizeActiveHoldingsResponse(payload);
        if (!parsed) {
          setError("Dữ liệu danh sách tài sản đã cấp trả về không đúng định dạng.");
          setLoading(false);
          return;
        }
        setData(parsed);
        setLoading(false);
      } catch {
        if (controller.signal.aborted || reqSeq !== reqSeqRef.current) return;
        setError("Không thể kết nối máy chủ để tải danh sách tài sản đã cấp.");
        setLoading(false);
      }
    })();

    return () => controller.abort();
  }, [
    ackState,
    branchId,
    debouncedQuery,
    filterAssetId,
    holderPersonId,
    initialTestData,
    localTick,
    page,
    reloadToken,
  ]);

  const effectiveBranches = useMemo(
    () => (data?.branches && data.branches.length > 0 ? data.branches : fallbackBranches),
    [data, fallbackBranches],
  );
  const effectiveWarehouses = useMemo(
    () => (data?.warehouses && data.warehouses.length > 0 ? data.warehouses : fallbackWarehouses),
    [data, fallbackWarehouses],
  );
  const effectivePersons = useMemo(
    () =>
      data?.person_options && data.person_options.length > 0
        ? data.person_options
        : fallbackPersons,
    [data, fallbackPersons],
  );

  const branchOptions = useMemo<CatalogFilterOption[]>(
    () =>
      effectiveBranches.map((b) => ({
        id: b.branch_id,
        label: formatBranchOptionLabel(b.display_name, b.branch_code),
        keywords: b.branch_code,
      })),
    [effectiveBranches],
  );

  const personOptions = useMemo<CatalogFilterOption[]>(
    () =>
      effectivePersons.map((p) => ({
        id: p.person_id,
        label: p.employee_code ? `${p.display_name} · ${p.employee_code}` : p.display_name,
        keywords: [p.employee_code, p.phone].filter(Boolean).join(" "),
      })),
    [effectivePersons],
  );

  const canAssign = Boolean(data?.viewer?.can_assign_assets || data?.viewer?.can_manage_assets);
  const canManage = Boolean(data?.viewer?.can_manage_assets);
  const items = data?.items ?? [];
  const total = data?.total ?? items.length;
  const pageCount = Math.max(1, Math.ceil(total / PAGE_LIMIT));
  const summary = data?.summary;

  const hasFilters =
    branchId !== "" ||
    holderPersonId !== "" ||
    ackState !== "ALL" ||
    searchInput.trim() !== "" ||
    Boolean(filterAssetId);

  const openReturn = (row: AssetActiveHoldingsListItem) => {
    setReturnTarget({
      holding_id: row.holding_id,
      asset_id: row.asset_id,
      asset_code: row.asset_code,
      display_name: row.display_name,
      holder_display_name: row.holder_display_name,
      holder_employee_code: row.holder_employee_code,
      assigned_quantity: row.assigned_quantity,
      branch_id: row.branch_id,
      warehouse_id: row.warehouse_id,
      warehouse_name: row.warehouse_name,
      version: row.version,
    });
  };

  return (
    <div className="space-y-4" data-testid="assets-panel-assigned">
      {summary ? (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4" data-testid="assigned-summary-grid">
          <div className={styles.kpiCard} data-bi-kpi="true">
            <span className={styles.kpiLabel}>Lượt đang cấp phát</span>
            <span className={styles.kpiValue}>{summary.active_holdings_count}</span>
          </div>
          <div className={styles.kpiCard} data-bi-kpi="true">
            <span className={styles.kpiLabel}>Chờ nhân viên ký nhận</span>
            <span className={cn(styles.kpiValue, summary.unacknowledged_count > 0 && "text-amber-600")}>
              {summary.unacknowledged_count}
            </span>
          </div>
          <div className={styles.kpiCard} data-bi-kpi="true">
            <span className={styles.kpiLabel}>Nhân sự đang giữ TS</span>
            <span className={styles.kpiValue}>{summary.distinct_holders_count}</span>
          </div>
          <div className={styles.kpiCard} data-bi-kpi="true">
            <span className={styles.kpiLabel}>Tổng giá trị đang cấp</span>
            <span className={cn(styles.kpiValue, "text-base sm:text-lg")}>
              {formatAssetVnd(summary.total_estimated_value_vnd)}
            </span>
          </div>
        </div>
      ) : null}

      <FilterToolbar
        dataTestId="assigned-holdings-filter-toolbar"
        summary={
          <div className="flex flex-wrap items-center gap-2">
            <span>
              {data
                ? `Hiển thị ${items.length} / ${total} bản ghi tài sản đang cấp cho nhân sự`
                : "Đang tải danh sách tài sản đã cấp…"}
            </span>
            {filterAssetId ? (
              <StatusBadge tone="info">Đang lọc theo 1 mã tài sản</StatusBadge>
            ) : null}
          </div>
        }
        actions={
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={!hasFilters}
            onClick={() => {
              onBranchIdChange("");
              setHolderPersonId("");
              setAckState("ALL");
              setSearchInput("");
              setDebouncedQuery("");
              onClearFilterAssetId?.();
              setPage(1);
            }}
          >
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
            Đặt lại bộ lọc
          </Button>
        }
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="flex min-w-0 flex-col gap-1 text-sm">
            <label htmlFor="assigned-search-input" className="font-medium text-muted">
              Tìm theo tài sản hoặc người giữ
            </label>
            <div className="relative">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted"
                aria-hidden="true"
              />
              <input
                id="assigned-search-input"
                data-testid="assigned-search-input"
                type="search"
                maxLength={160}
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Mã TS, Serial, SĐT SIM, tên/mã NV…"
                className={cn(INPUT_CLASS, "pl-9")}
              />
            </div>
          </div>

          <CatalogFilterCombobox
            id="assigned-branch-filter"
            label="Đơn vị / Chi nhánh"
            allLabel="Tất cả đơn vị"
            placeholder="Tìm chi nhánh…"
            includeAllOption
            allowClear
            options={branchOptions}
            value={branchId}
            onChange={(next) => {
              onBranchIdChange(next);
              setPage(1);
            }}
          />

          <CatalogFilterCombobox
            id="assigned-holder-filter"
            label="Người đang giữ"
            allLabel="Tất cả nhân sự"
            placeholder="Tìm tên hoặc mã NV…"
            includeAllOption
            allowClear
            options={personOptions}
            value={holderPersonId}
            onChange={(next) => {
              setHolderPersonId(next);
              setPage(1);
            }}
          />

          <div className="flex min-w-0 flex-col gap-1 text-sm">
            <label htmlFor="assigned-ack-filter" className="font-medium text-muted">
              Trạng thái ký nhận
            </label>
            <select
              id="assigned-ack-filter"
              data-testid="assigned-ack-filter"
              className={INPUT_CLASS}
              value={ackState}
              onChange={(e) => {
                setAckState(e.target.value as AssetHoldingAckState);
                setPage(1);
              }}
            >
              <option value="ALL">Tất cả trạng thái ký nhận</option>
              <option value="PENDING">Chờ nhân viên xác nhận</option>
              <option value="ACKNOWLEDGED">Đã ký nhận điện tử</option>
            </select>
          </div>
        </div>
      </FilterToolbar>

      {error ? (
        <ErrorState title="Không tải được danh sách tài sản đã cấp" detail={error} />
      ) : loading && !data ? (
        <div
          className={cn(styles.surfacePanel, "p-8 text-center text-sm text-muted")}
          role="status"
        >
          Đang tải danh sách tài sản đã cấp phát…
        </div>
      ) : items.length === 0 ? (
        <EmptyState
          title={
            hasFilters
              ? "Không có tài sản đã cấp nào khớp bộ lọc"
              : "Hiện chưa có tài sản nào đang cấp phát cho nhân sự"
          }
          description="Khi quản trị bàn giao tài sản từ kho hoặc nhập kho giao trực tiếp cho nhân sự, danh sách chi tiết cùng nút Thu hồi sẽ hiện tại đây."
        />
      ) : (
        <>
          <DataTableContainer dataTestId="assigned-holdings-table-container">
            <table className={DATA_TABLE_CLASS} data-testid="assigned-holdings-table">
              <thead className={DATA_TABLE_HEAD_CLASS}>
                <tr>
                  <th scope="col" className={DATA_TABLE_TH_CLASS}>
                    Thông tin tài sản / CCDC
                  </th>
                  <th scope="col" className={DATA_TABLE_TH_CLASS}>
                    Định danh &amp; Kho gốc
                  </th>
                  <th scope="col" className={DATA_TABLE_TH_CLASS}>
                    Người đang giữ tài sản
                  </th>
                  <th scope="col" className={DATA_TABLE_TH_CLASS}>
                    Bàn giao &amp; Xác nhận
                  </th>
                  <th scope="col" className={`${DATA_TABLE_TH_CLASS} text-right`}>
                    Thao tác
                  </th>
                </tr>
              </thead>
              <tbody>
                {items.map((row) => {
                  const classMeta = assetClassBadgeMeta(row.asset_class);
                  const detailHref = `/assets/${encodeURIComponent(row.asset_id)}`;
                  return (
                    <tr
                      key={row.holding_id}
                      className={DATA_TABLE_ROW_CLASS}
                      data-testid={`assigned-holding-row-${row.holding_id}`}
                    >
                      <td data-card-header="true" className={DATA_TABLE_TD_CLASS}>
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Link
                              href={detailHref}
                              className="font-semibold text-[var(--navy)] hover:text-primary hover:underline"
                            >
                              {row.display_name}
                            </Link>
                            <StatusBadge tone={classMeta.tone}>{classMeta.label}</StatusBadge>
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted">
                            <span className="font-mono font-semibold text-foreground/90">
                              {row.asset_code}
                            </span>
                            <span>· {costCategoryLabel(row.cost_category_code)}</span>
                            <span className="font-mono font-semibold text-foreground">
                              · SL giao: {row.assigned_quantity}
                            </span>
                            {row.estimated_value_vnd !== null && row.estimated_value_vnd > 0 ? (
                              <span className="font-mono">
                                · {formatAssetVnd(row.estimated_value_vnd)}
                              </span>
                            ) : null}
                          </div>
                        </div>
                      </td>

                      <td data-label="Định danh & Kho gốc" className={DATA_TABLE_TD_CLASS}>
                        <div className="space-y-0.5 text-xs">
                          <div className="font-semibold text-foreground">
                            {row.branch_name || row.branch_code || "—"}
                          </div>
                          {row.warehouse_name ? (
                            <div className="text-muted">{row.warehouse_name}</div>
                          ) : null}
                          {row.sim_phone_number ? (
                            <div className="inline-flex items-center gap-1 font-mono text-primary">
                              <Phone className="h-3 w-3" aria-hidden="true" />
                              {row.sim_phone_number}
                              {row.sim_carrier ? ` (${row.sim_carrier})` : ""}
                            </div>
                          ) : null}
                          {row.serial_or_imei ? (
                            <div className="font-mono text-muted">S/N: {row.serial_or_imei}</div>
                          ) : null}
                          {row.seat_or_sub_identifier || row.account_identifier ? (
                            <div className="font-mono text-muted">
                              Seat/TK: {row.seat_or_sub_identifier || row.account_identifier}
                            </div>
                          ) : null}
                        </div>
                      </td>

                      <td data-label="Người đang giữ" className={DATA_TABLE_TD_CLASS}>
                        <div className="space-y-0.5 text-xs">
                          <div className="flex items-center gap-1.5">
                            <UserCheck className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />
                            {canManage && row.holder_person_id ? (
                              <button
                                type="button"
                                data-testid={`assigned-holder-quick-view-${row.holding_id}`}
                                onClick={() =>
                                  setHolderPopupTarget({
                                    personId: row.holder_person_id,
                                    displayName: row.holder_display_name || "Nhân sự",
                                    employeeCode: row.holder_employee_code,
                                    phone: row.holder_phone,
                                  })
                                }
                                className="text-left font-semibold text-[var(--navy)] hover:text-primary hover:underline cursor-pointer"
                                title="Bấm để xem nhanh toàn bộ tài sản nhân sự này đang giữ"
                              >
                                {row.holder_display_name || "Nhân sự"}
                              </button>
                            ) : (
                              <span className="font-semibold text-[var(--navy)]">
                                {row.holder_display_name || "Nhân sự"}
                              </span>
                            )}
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5 text-muted">
                            {row.holder_employee_code ? (
                              <span className="font-mono">{row.holder_employee_code}</span>
                            ) : null}
                            {row.holder_phone ? (
                              <a
                                href={`tel:${row.holder_phone}`}
                                className="font-mono text-primary hover:underline"
                              >
                                · {row.holder_phone}
                              </a>
                            ) : null}
                          </div>
                          {row.holder_job_title ? (
                            <div className="text-muted">{row.holder_job_title}</div>
                          ) : null}
                        </div>
                      </td>

                      <td data-label="Bàn giao & Xác nhận" className={DATA_TABLE_TD_CLASS}>
                        <div className="space-y-1 text-xs">
                          <div className="font-mono text-foreground">
                            {formatVnDateTime(row.assigned_at)}
                          </div>
                          {row.assigned_by_display_name ? (
                            <div className="text-muted">
                              Người giao: {row.assigned_by_display_name}
                            </div>
                          ) : null}
                          {row.acknowledged_at ? (
                            <StatusBadge tone="success" dot>
                              Đã ký nhận · {formatVnDate(row.acknowledged_at)}
                            </StatusBadge>
                          ) : (
                            <StatusBadge tone="warning" dot>
                              Chờ nhân viên xác nhận
                            </StatusBadge>
                          )}
                          {row.handover_note ? (
                            <div className="max-w-xs truncate text-muted" title={row.handover_note}>
                              Ghi chú: {row.handover_note}
                            </div>
                          ) : null}
                        </div>
                      </td>

                      <td
                        data-card-actions="true"
                        className={`${DATA_TABLE_TD_CLASS} text-right`}
                      >
                        <RowActionCluster>
                          {canAssign ? (
                            <Button
                              type="button"
                              variant="primary"
                              size="sm"
                              onClick={() => openReturn(row)}
                              data-testid={`assigned-return-btn-${row.holding_id}`}
                            >
                              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                              Thu hồi
                            </Button>
                          ) : null}
                          <Link
                            href={detailHref}
                            className={buttonClasses({ variant: "soft", size: "sm" })}
                          >
                            Hồ sơ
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

      <AssetReturnDialog
        target={returnTarget}
        warehouses={effectiveWarehouses}
        onClose={() => setReturnTarget(null)}
        onCompleted={() => {
          setLocalTick((t) => t + 1);
          onMutated();
        }}
      />

      <PersonAssetHoldingsDialog
        target={holderPopupTarget}
        canManage={canManage}
        onClose={() => setHolderPopupTarget(null)}
        onMutated={() => {
          setLocalTick((t) => t + 1);
          onMutated();
        }}
      />
    </div>
  );
}
