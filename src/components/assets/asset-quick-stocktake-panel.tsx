"use client";

import {
  AlertTriangle,
  Camera,
  CheckCheck,
  CheckCircle2,
  ExternalLink,
  RotateCcw,
  ScanLine,
} from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";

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
import { StatusBanner } from "@/components/ui/status-banner";
import { cn } from "@/lib/utils";
import { formatVnDateTime } from "@/lib/vn-date-format";

import { AssetQrCameraScannerDialog } from "./asset-qr-camera-scanner";
import styles from "./assets.module.css";
import {
  assetStatusBadgeMeta,
  buildAssetListUrl,
  classifyAssetApiFailure,
  costCategoryLabel,
  createAssetIdempotencyKey,
  detectForbiddenSecretPattern,
  extractAssetCodeFromQrText,
  formatBranchOptionLabel,
  normalizeAssetListResponse,
  SECRET_FORBIDDEN_WARNING_MESSAGE,
  type AssetBranchOption,
  type AssetListItem,
  type AssetListResponseData,
  type AssetStatus,
  type AssetStocktakeFilter,
  type AssetWarehouseOption,
} from "./assets-ui-model";

const INPUT_CLASS =
  "h-11 w-full rounded-lg border border-border bg-surface px-3 text-sm text-foreground " +
  "placeholder:text-muted focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring/30";

const PAGE_LIMIT = 50;

export function AssetQuickStocktakePanel({
  branchId,
  onBranchIdChange,
  fallbackBranches,
  reloadToken,
  onMutated,
  initialTestData,
}: {
  branchId: string;
  onBranchIdChange: (nextBranchId: string) => void;
  fallbackBranches: AssetBranchOption[];
  reloadToken: number;
  onMutated: () => void;
  initialTestData?: AssetListResponseData | null;
}) {
  const notify = useNotify();

  const [warehouseId, setWarehouseId] = useState("");
  const [stocktakeFilter, setStocktakeFilter] =
    useState<AssetStocktakeFilter>("PENDING_30D");
  const [scanInput, setScanInput] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [autoVerifyOnScan, setAutoVerifyOnScan] = useState(false);
  const [page, setPage] = useState(1);
  const [localTick, setLocalTick] = useState(0);

  const [data, setData] = useState<AssetListResponseData | null>(
    initialTestData ?? null,
  );
  const [loading, setLoading] = useState(initialTestData !== undefined ? false : true);
  const [error, setError] = useState<string | null>(null);

  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [verifyingAssetId, setVerifyingAssetId] = useState<string | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [batchNote, setBatchNote] = useState("");
  const [cameraOpen, setCameraOpen] = useState(false);

  // Anomaly reporting modal
  const [anomalyAsset, setAnomalyAsset] = useState<AssetListItem | null>(null);
  const [anomalyNote, setAnomalyNote] = useState("");
  const [anomalyStatus, setAnomalyStatus] = useState<"KEEP" | "MAINTENANCE" | "LOST">("KEEP");
  const [anomalyBusy, setAnomalyBusy] = useState(false);
  const [anomalyError, setAnomalyError] = useState<string | null>(null);

  const reqSeqRef = useRef(0);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(scanInput.trim());
      setPage(1);
    }, 200);
    return () => window.clearTimeout(timer);
  }, [scanInput]);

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
        const url = buildAssetListUrl({
          scope: "COMPANY",
          branchId,
          warehouseId,
          assetClass: "ALL",
          status: "ALL",
          costCategoryCode: "ALL",
          stocktakeFilter,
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
          setError("Dữ liệu kiểm kê nhanh trả về không đúng định dạng.");
          setLoading(false);
          return;
        }
        setData(parsed);
        setSelectedIds(new Set());
        setLoading(false);
      } catch {
        if (controller.signal.aborted || reqSeq !== reqSeqRef.current) return;
        setError("Không thể kết nối máy chủ để tải danh sách kiểm kê nhanh.");
        setLoading(false);
      }
    })();

    return () => controller.abort();
  }, [
    branchId,
    debouncedQuery,
    initialTestData,
    localTick,
    page,
    reloadToken,
    stocktakeFilter,
    warehouseId,
  ]);

  const effectiveBranches = useMemo(
    () => (data?.branches && data.branches.length > 0 ? data.branches : fallbackBranches),
    [data?.branches, fallbackBranches],
  );
  const effectiveWarehouses = useMemo<AssetWarehouseOption[]>(
    () => (data?.warehouses ?? []).filter((w) => !branchId || !w.branch_id || w.branch_id === branchId),
    [branchId, data?.warehouses],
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
  const warehouseOptions = useMemo<CatalogFilterOption[]>(
    () =>
      effectiveWarehouses.map((w) => ({
        id: w.warehouse_id,
        label: `${w.display_name} (${w.warehouse_code})`,
        keywords: w.warehouse_code,
      })),
    [effectiveWarehouses],
  );

  const verifySingleAsset = useCallback(
    async (assetRef: string, assetLabel?: string, customNote?: string) => {
      if (verifyingAssetId) return false;
      const noteText =
        customNote?.trim() || batchNote.trim() || "Kiểm kê nhanh thực tế còn đủ";
      if (detectForbiddenSecretPattern(noteText).blocked) {
        notify.error({
          title: "Nội dung ghi chú không hợp lệ",
          description: SECRET_FORBIDDEN_WARNING_MESSAGE,
        });
        return false;
      }
      setVerifyingAssetId(assetRef);
      try {
        const res = await fetch(
          `/api/assets/${encodeURIComponent(assetRef)}/stocktake`,
          {
            method: "POST",
            cache: "no-store",
            headers: {
              Accept: "application/json",
              "Content-Type": "application/json",
              "Idempotency-Key": createAssetIdempotencyKey(),
            },
            body: JSON.stringify({ note: noteText }),
          },
        );
        const payload: unknown = await res.json().catch(() => null);
        if (!res.ok) {
          notify.error({
            title: "Không thể xác nhận kiểm kê",
            description: classifyAssetApiFailure(res.status, payload).message,
          });
          setVerifyingAssetId(null);
          return false;
        }
        setVerifyingAssetId(null);
        notify.success({
          title: `Đã kiểm kê đủ: ${assetLabel || assetRef}`,
        });
        setLocalTick((t) => t + 1);
        onMutated();
        return true;
      } catch {
        setVerifyingAssetId(null);
        notify.error({
          title: "Mất kết nối khi xác nhận kiểm kê",
        });
        return false;
      }
    },
    [batchNote, notify, onMutated, verifyingAssetId],
  );

  const handleBulkVerify = async () => {
    if (bulkBusy || selectedIds.size === 0) return;
    const noteText = batchNote.trim() || "Xác nhận kiểm kê nhanh hàng loạt còn đủ";
    if (detectForbiddenSecretPattern(noteText).blocked) {
      notify.error({
        title: "Nội dung ghi chú không hợp lệ",
        description: SECRET_FORBIDDEN_WARNING_MESSAGE,
      });
      return;
    }

    setBulkBusy(true);
    try {
      const ids = Array.from(selectedIds);
      const res = await fetch("/api/assets/stocktake/bulk", {
        method: "POST",
        cache: "no-store",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          "Idempotency-Key": createAssetIdempotencyKey(),
        },
        body: JSON.stringify({
          asset_ids: ids,
          note: noteText,
        }),
      });
      const payload: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        notify.error({
          title: "Không thể xác nhận kiểm kê hàng loạt",
          description: classifyAssetApiFailure(res.status, payload).message,
        });
        setBulkBusy(false);
        return;
      }
      setBulkBusy(false);
      setSelectedIds(new Set());
      notify.success({
        title: `Đã kiểm kê xong ${ids.length} tài sản`,
      });
      setLocalTick((t) => t + 1);
      onMutated();
    } catch {
      setBulkBusy(false);
      notify.error({
        title: "Mất kết nối khi kiểm kê hàng loạt",
      });
    }
  };

  const handleScanCodeResolved = useCallback(
    async (rawCode: string) => {
      const code = extractAssetCodeFromQrText(rawCode);
      if (!code) return;
      setScanInput(code);
      setDebouncedQuery(code);
      if (autoVerifyOnScan) {
        await verifySingleAsset(code, code, "Xác nhận kiểm kê nhanh bằng quét mã QR");
        setScanInput("");
        setDebouncedQuery("");
      }
    },
    [autoVerifyOnScan, verifySingleAsset],
  );

  const handleScanFormSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const cleaned = extractAssetCodeFromQrText(scanInput);
    if (!cleaned) return;
    if (autoVerifyOnScan) {
      await handleScanCodeResolved(cleaned);
    } else {
      setScanInput(cleaned);
      setDebouncedQuery(cleaned);
    }
  };

  const handleAnomalySubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!anomalyAsset || anomalyBusy) return;
    const trimmed = anomalyNote.trim();
    if (!trimmed) {
      setAnomalyError("Vui lòng mô tả tình trạng bất thường (hư hỏng, mất, sai vị trí…).");
      return;
    }
    if (detectForbiddenSecretPattern(trimmed).blocked) {
      setAnomalyError(SECRET_FORBIDDEN_WARNING_MESSAGE);
      return;
    }

    setAnomalyBusy(true);
    setAnomalyError(null);
    try {
      const stRes = await fetch(
        `/api/assets/${encodeURIComponent(anomalyAsset.asset_id)}/stocktake`,
        {
          method: "POST",
          cache: "no-store",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/json",
            "Idempotency-Key": createAssetIdempotencyKey(),
          },
          body: JSON.stringify({ note: `[BẤT THƯỜNG] ${trimmed}` }),
        },
      );
      if (!stRes.ok) {
        const errPayload: unknown = await stRes.json().catch(() => null);
        setAnomalyError(classifyAssetApiFailure(stRes.status, errPayload).message);
        setAnomalyBusy(false);
        return;
      }

      if (anomalyStatus !== "KEEP") {
        const lcRes = await fetch(
          `/api/assets/${encodeURIComponent(anomalyAsset.asset_id)}/lifecycle`,
          {
            method: "POST",
            cache: "no-store",
            headers: {
              Accept: "application/json",
              "Content-Type": "application/json",
              "Idempotency-Key": createAssetIdempotencyKey(),
            },
            body: JSON.stringify({
              action: "CHANGE_STATUS",
              status: anomalyStatus as AssetStatus,
              expected_version: anomalyAsset.version,
              note: `[Kiểm kê bất thường] ${trimmed}`,
            }),
          },
        );
        if (!lcRes.ok) {
          const errPayload: unknown = await lcRes.json().catch(() => null);
          notify.warning({
            title: "Đã ghi nhận ghi chú kiểm kê nhưng chưa đổi trạng thái tài sản",
            description: classifyAssetApiFailure(lcRes.status, errPayload).message,
          });
        }
      }

      setAnomalyBusy(false);
      setAnomalyAsset(null);
      setAnomalyNote("");
      setAnomalyStatus("KEEP");
      notify.success({
        title: `Đã ghi nhận bất thường kiểm kê cho ${anomalyAsset.asset_code}`,
      });
      setLocalTick((t) => t + 1);
      onMutated();
    } catch {
      setAnomalyBusy(false);
      setAnomalyError("Mất kết nối mạng khi lưu báo cáo bất thường.");
    }
  };

  const items = data?.items ?? [];
  const total = data?.total ?? items.length;
  const pageCount = Math.max(1, Math.ceil(total / PAGE_LIMIT));
  const verified30d = data?.kpis.stocktake_verified_30d_count ?? 0;
  const pending30d = data?.kpis.stocktake_pending_30d_count ?? 0;
  const eligibleTotal = verified30d + pending30d;
  const progressPct =
    eligibleTotal > 0 ? Math.round((verified30d / eligibleTotal) * 100) : 0;

  const allOnPageSelected =
    items.length > 0 && items.every((item) => selectedIds.has(item.asset_id));

  const toggleSelectAllOnPage = () => {
    if (allOnPageSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(items.map((i) => i.asset_id)));
    }
  };

  const toggleRowSelection = (assetId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(assetId)) next.delete(assetId);
      else next.add(assetId);
      return next;
    });
  };

  return (
    <div className="space-y-4" data-testid="assets-panel-stocktake">
      {/* Progress & Rapid Scan Bar */}
      <section
        className={cn(styles.surfacePanel, "p-4 space-y-3")}
        data-bi-panel="card"
        data-testid="stocktake-progress-card"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-[var(--navy)]">
              Tiến độ kiểm kê nhanh (30 ngày gần nhất)
            </h2>
            <p className="text-xs text-muted">
              Đã kiểm kê{" "}
              <strong className="font-mono text-foreground">{verified30d}</strong> /{" "}
              <strong className="font-mono text-foreground">{eligibleTotal}</strong> tài sản đang hoạt động (
              <strong className="font-mono text-primary">{progressPct}%</strong>) · Còn{" "}
              <strong className="font-mono text-amber-600">{pending30d}</strong> chưa kiểm kê.
            </p>
          </div>
          <Button
            type="button"
            variant="primary"
            size="sm"
            onClick={() => setCameraOpen(true)}
            data-testid="stocktake-open-camera-btn"
          >
            <Camera className="h-4 w-4" aria-hidden="true" />
            Quét QR bằng Camera
          </Button>
        </div>

        <div
          className="h-2.5 w-full overflow-hidden rounded-full bg-surface-muted"
          role="progressbar"
          aria-valuenow={progressPct}
          aria-valuemin={0}
          aria-valuemax={100}
        >
          <div
            className="h-full rounded-full bg-primary transition-all duration-300"
            style={{ width: `${progressPct}%` }}
          />
        </div>

        <form
          onSubmit={handleScanFormSubmit}
          className="grid grid-cols-1 gap-3 sm:grid-cols-12 items-end pt-1"
        >
          <div className="sm:col-span-6 flex flex-col gap-1 text-sm">
            <label htmlFor="stocktake-scan-input" className="font-medium text-muted">
              Quét mã vạch / Gõ nhanh mã tài sản, Serial/IMEI, SĐT SIM
            </label>
            <div className="relative">
              <ScanLine
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-primary"
                aria-hidden="true"
              />
              <input
                id="stocktake-scan-input"
                data-testid="stocktake-scan-input"
                type="search"
                maxLength={160}
                value={scanInput}
                onChange={(e) => setScanInput(e.target.value)}
                placeholder="Quét tem QR hoặc nhập TS-2026-… rồi bấm Enter"
                className={cn(INPUT_CLASS, "pl-9")}
              />
            </div>
          </div>

          <div className="sm:col-span-4 flex flex-col gap-1 text-sm">
            <label htmlFor="stocktake-batch-note" className="font-medium text-muted">
              Ghi chú kiểm kê mặc định (tùy chọn)
            </label>
            <input
              id="stocktake-batch-note"
              type="text"
              maxLength={200}
              value={batchNote}
              onChange={(e) => setBatchNote(e.target.value)}
              placeholder="VD: Kiểm kê định kỳ cuối tháng"
              className={INPUT_CLASS}
            />
          </div>

          <div className="sm:col-span-2 flex items-center gap-2 pb-2">
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-foreground select-none">
              <input
                type="checkbox"
                checked={autoVerifyOnScan}
                onChange={(e) => setAutoVerifyOnScan(e.target.checked)}
                data-testid="stocktake-auto-verify-toggle"
                className="h-4 w-4 rounded border-border accent-primary"
              />
              Quét là xác nhận ngay
            </label>
          </div>
        </form>
      </section>

      {/* Filters & Bulk Action Toolbar */}
      <FilterToolbar
        dataTestId="stocktake-filter-toolbar"
        summary={
          <span>
            {data
              ? `Hiển thị ${items.length} / ${total} tài sản theo bộ lọc kiểm kê`
              : "Đang tải danh sách kiểm kê…"}
          </span>
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {selectedIds.size > 0 ? (
              <Button
                type="button"
                variant="primary"
                size="sm"
                loading={bulkBusy}
                onClick={() => void handleBulkVerify()}
                data-testid="stocktake-bulk-verify-btn"
              >
                <CheckCheck className="h-4 w-4" aria-hidden="true" />
                Xác nhận kiểm kê ({selectedIds.size})
              </Button>
            ) : null}
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => {
                onBranchIdChange("");
                setWarehouseId("");
                setStocktakeFilter("PENDING_30D");
                setScanInput("");
                setDebouncedQuery("");
                setPage(1);
              }}
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              Đặt lại
            </Button>
          </div>
        }
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <CatalogFilterCombobox
            id="stocktake-branch-filter"
            label="Đơn vị (Chi nhánh / HO)"
            allLabel="Tất cả đơn vị"
            placeholder="Tìm chi nhánh…"
            includeAllOption
            allowClear
            options={branchOptions}
            value={branchId}
            onChange={(next) => {
              onBranchIdChange(next);
              setWarehouseId("");
              setPage(1);
            }}
          />

          <CatalogFilterCombobox
            id="stocktake-warehouse-filter"
            label="Kho trực thuộc"
            allLabel="Tất cả kho"
            placeholder="Tìm kho…"
            includeAllOption
            allowClear
            options={warehouseOptions}
            value={warehouseId}
            onChange={(next) => {
              setWarehouseId(next);
              setPage(1);
            }}
          />

          <div className="flex min-w-0 flex-col gap-1 text-sm">
            <label htmlFor="stocktake-period-filter" className="font-medium text-muted">
              Mốc kiểm kê
            </label>
            <select
              id="stocktake-period-filter"
              data-testid="stocktake-period-filter"
              className={INPUT_CLASS}
              value={stocktakeFilter}
              onChange={(e) => {
                setStocktakeFilter(e.target.value as AssetStocktakeFilter);
                setPage(1);
              }}
            >
              <option value="PENDING_30D">Chưa kiểm kê trong 30 ngày qua</option>
              <option value="NEVER">Chưa từng kiểm kê lần nào</option>
              <option value="OVERDUE_30D">Quá hạn 30 ngày kể từ lần trước</option>
              <option value="VERIFIED_THIS_MONTH">Đã kiểm kê trong tháng này</option>
              <option value="VERIFIED_30D">Đã kiểm kê trong 30 ngày qua</option>
              <option value="ALL">Tất cả tài sản</option>
            </select>
          </div>
        </div>
      </FilterToolbar>

      {error ? (
        <ErrorState title="Không tải được danh sách kiểm kê nhanh" detail={error} />
      ) : loading && !data ? (
        <div
          className={cn(styles.surfacePanel, "p-8 text-center text-sm text-muted")}
          role="status"
        >
          Đang tải danh sách kiểm kê…
        </div>
      ) : items.length === 0 ? (
        <EmptyState
          title="Không còn tài sản nào cần kiểm kê theo bộ lọc này"
          description="Tuyệt vời! Bạn có thể chuyển sang mốc 'Tất cả tài sản' hoặc chọn chi nhánh/kho khác để tiếp tục."
        />
      ) : (
        <>
          <DataTableContainer dataTestId="stocktake-table-container">
            <table className={DATA_TABLE_CLASS} data-testid="stocktake-table">
              <thead className={DATA_TABLE_HEAD_CLASS}>
                <tr>
                  <th scope="col" className={`${DATA_TABLE_TH_CLASS} w-10`}>
                    <input
                      type="checkbox"
                      aria-label="Chọn tất cả tài sản trên trang này"
                      checked={allOnPageSelected}
                      onChange={toggleSelectAllOnPage}
                      data-testid="stocktake-select-all"
                      className="h-4 w-4 rounded border-border accent-primary"
                    />
                  </th>
                  <th scope="col" className={DATA_TABLE_TH_CLASS}>
                    Mã &amp; Tên tài sản
                  </th>
                  <th scope="col" className={DATA_TABLE_TH_CLASS}>
                    Vị trí kho &amp; Người đang giữ
                  </th>
                  <th scope="col" className={DATA_TABLE_TH_CLASS}>
                    Lần kiểm kê gần nhất
                  </th>
                  <th scope="col" className={`${DATA_TABLE_TH_CLASS} text-right`}>
                    Kiểm kê 1 chạm
                  </th>
                </tr>
              </thead>
              <tbody>
                {items.map((item) => {
                  const statusMeta = assetStatusBadgeMeta(item.status);
                  const isBusy = verifyingAssetId === item.asset_id;
                  const isSelected = selectedIds.has(item.asset_id);
                  return (
                    <tr
                      key={item.asset_id}
                      className={DATA_TABLE_ROW_CLASS}
                      data-testid={`stocktake-row-${item.asset_code}`}
                    >
                      <td className={DATA_TABLE_TD_CLASS}>
                        <input
                          type="checkbox"
                          aria-label={`Chọn kiểm kê ${item.asset_code}`}
                          checked={isSelected}
                          onChange={() => toggleRowSelection(item.asset_id)}
                          data-testid={`stocktake-checkbox-${item.asset_code}`}
                          className="h-4 w-4 rounded border-border accent-primary"
                        />
                      </td>
                      <td data-card-header="true" className={DATA_TABLE_TD_CLASS}>
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Link
                              href={`/assets/${encodeURIComponent(item.asset_id)}`}
                              className="font-semibold text-[var(--navy)] hover:text-primary hover:underline"
                            >
                              {item.display_name}
                            </Link>
                            <StatusBadge tone={statusMeta.tone} dot>
                              {statusMeta.label}
                            </StatusBadge>
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted">
                            <span className="font-mono font-semibold text-foreground/90">
                              {item.asset_code}
                            </span>
                            <span>· {costCategoryLabel(item.cost_category_code)}</span>
                            {item.serial_or_imei ? (
                              <span className="font-mono">· S/N: {item.serial_or_imei}</span>
                            ) : null}
                            {item.sim_phone_number ? (
                              <span className="font-mono text-primary">
                                · SIM: {item.sim_phone_number}
                              </span>
                            ) : null}
                          </div>
                        </div>
                      </td>

                      <td data-label="Vị trí & Người giữ" className={DATA_TABLE_TD_CLASS}>
                        <div className="space-y-0.5 text-xs">
                          <div className="font-semibold text-foreground">
                            {item.branch_name || item.branch_code || "—"}
                            {item.warehouse_name ? ` · ${item.warehouse_name}` : ""}
                          </div>
                          <div className="font-mono text-muted">
                            SL kho: {item.available_quantity}/{item.total_quantity}
                          </div>
                          {item.active_holder_summary ? (
                            <div className="font-medium text-[var(--navy)]">
                              Đang giữ: {item.active_holder_summary}
                            </div>
                          ) : (
                            <div className="text-muted">Đang lưu tại kho</div>
                          )}
                        </div>
                      </td>

                      <td data-label="Lần kiểm kê gần nhất" className={DATA_TABLE_TD_CLASS}>
                        {item.last_stocktake_at ? (
                          <div className="space-y-0.5 text-xs">
                            <StatusBadge tone="success" dot>
                              {formatVnDateTime(item.last_stocktake_at)}
                            </StatusBadge>
                            {item.last_stocktake_by_display_name ? (
                              <div className="text-muted">
                                Bởi: {item.last_stocktake_by_display_name}
                              </div>
                            ) : null}
                          </div>
                        ) : (
                          <StatusBadge tone="warning" dot>
                            Chưa từng kiểm kê
                          </StatusBadge>
                        )}
                      </td>

                      <td
                        data-card-actions="true"
                        className={`${DATA_TABLE_TD_CLASS} text-right`}
                      >
                        <RowActionCluster>
                          <Button
                            type="button"
                            variant="primary"
                            size="sm"
                            loading={isBusy}
                            disabled={verifyingAssetId !== null || bulkBusy}
                            onClick={() =>
                              void verifySingleAsset(item.asset_id, item.asset_code)
                            }
                            data-testid={`stocktake-verify-btn-${item.asset_code}`}
                          >
                            <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                            Đủ / Khớp
                          </Button>
                          <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            disabled={verifyingAssetId !== null || bulkBusy}
                            onClick={() => {
                              setAnomalyAsset(item);
                              setAnomalyNote("");
                              setAnomalyStatus("KEEP");
                              setAnomalyError(null);
                            }}
                            data-testid={`stocktake-anomaly-btn-${item.asset_code}`}
                          >
                            <AlertTriangle className="h-3.5 w-3.5 text-amber-600" aria-hidden="true" />
                            Bất thường
                          </Button>
                          <Link
                            href={`/assets/${encodeURIComponent(item.asset_id)}`}
                            className={buttonClasses({ variant: "soft", size: "sm" })}
                          >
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

      {/* Camera QR Scanner */}
      <AssetQrCameraScannerDialog
        open={cameraOpen}
        onOpenChange={setCameraOpen}
        onScanned={(code) => void handleScanCodeResolved(code)}
      />

      {/* Anomaly Report Modal */}
      <FormDialog
        open={anomalyAsset !== null}
        onOpenChange={(next) => {
          if (!next && !anomalyBusy) setAnomalyAsset(null);
        }}
        title="Ghi nhận bất thường kiểm kê"
        description={
          anomalyAsset ? `${anomalyAsset.asset_code} — ${anomalyAsset.display_name}` : ""
        }
        dataTestId="stocktake-anomaly-dialog"
      >
        <form onSubmit={handleAnomalySubmit} className="space-y-4">
          {anomalyError ? (
            <StatusBanner tone="error" title="Không thể lưu ghi nhận">
              {anomalyError}
            </StatusBanner>
          ) : null}

          <div className="flex flex-col gap-1 text-sm">
            <label htmlFor="anomaly-status" className="font-medium text-foreground">
              Cập nhật trạng thái tài sản (tùy chọn)
            </label>
            <select
              id="anomaly-status"
              className={INPUT_CLASS}
              value={anomalyStatus}
              onChange={(e) =>
                setAnomalyStatus(e.target.value as "KEEP" | "MAINTENANCE" | "LOST")
              }
            >
              <option value="KEEP">Giữ nguyên trạng thái hiện tại (chỉ ghi nhật ký kiểm kê)</option>
              <option value="MAINTENANCE">Chuyển sang Đang bảo trì / hư hỏng</option>
              <option value="LOST">Chuyển sang Báo mất / thất lạc</option>
            </select>
          </div>

          <div className="flex flex-col gap-1 text-sm">
            <label htmlFor="anomaly-note" className="font-medium text-foreground">
              Mô tả chi tiết sai lệch / hư hỏng <span className="text-danger">*</span>
            </label>
            <textarea
              id="anomaly-note"
              rows={3}
              maxLength={400}
              required
              value={anomalyNote}
              onChange={(e) => setAnomalyNote(e.target.value)}
              placeholder="VD: Màn hình bị nứt góc trái / Không tìm thấy tại tủ kho tầng 2…"
              className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground placeholder:text-muted focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring/30"
            />
          </div>

          <div className="flex justify-end gap-2 border-t border-border pt-3">
            <Button
              type="button"
              variant="secondary"
              disabled={anomalyBusy}
              onClick={() => setAnomalyAsset(null)}
            >
              Hủy
            </Button>
            <Button type="submit" variant="primary" loading={anomalyBusy}>
              Lưu ghi nhận bất thường
            </Button>
          </div>
        </form>
      </FormDialog>
    </div>
  );
}
