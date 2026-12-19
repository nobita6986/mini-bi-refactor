"use client";

import { useEffect, useId, useMemo, useState, type FormEvent } from "react";
import { CheckCircle2, RefreshCw, RotateCcw } from "lucide-react";

import { Alert } from "@/components/ui/alert";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CatalogFilterCombobox, type CatalogFilterOption } from "@/components/ui/catalog-filter-combobox";
import { FormDialog } from "@/components/ui/form-dialog";
import { useNotify } from "@/components/ui/notify-provider";
import { VnDateField } from "@/components/ui/vn-date-field";
import type {
  VendorFinanceActorContextOptionsResponse,
  VendorFinancePartnerKindFilter,
  VendorFinanceTaxLedgerItem,
  VendorFinanceTaxLedgerItemsResponse,
  VendorFinanceTaxLedgerStatusFilter,
  VendorFinanceTaxType,
} from "@/lib/vendor-finance/vendor-finance-contract";
import {
  buildMonthlyReportPartnerFilterOptions,
  buildReverseTaxSettlementRequest,
  buildReverseTaxSettlementUrl,
  buildSettleTaxEntriesRequest,
  buildTaxSettlementsUrl,
  classifyVendorFinanceError,
  CONTRACT_TYPE_LABELS_VI,
  createClientIdempotencyKey,
  ENTRY_TYPE_LABELS_VI,
  formatAggregatedVndMinor,
  formatPartnerKindLabelVi,
  formatTaxPayeeLabelVi,
  formatTaxRateBpsPercent,
  formatTaxSettlementPresentation,
  formatVietnamDateLabel,
  formatVndMinor,
  parseReverseTaxSettlementEnvelope,
  parseSettleTaxEntriesEnvelope,
  parseTaxLedgerItemsEnvelope,
  TAX_LEDGER_STATUS_FILTER_LABELS_VI,
  VFIN_UI_MAX_REASON_LENGTH,
  VFIN_UI_TAX_LEDGER_STATUS_FILTERS,
} from "@/lib/vendor-finance/ui-model";

const ZERO_BIGINT = BigInt(0);
const EMPTY_ENTRY_IDS: readonly string[] = [];

export function VendorFinanceTaxSettlementDialog({
  open,
  onOpenChange,
  contextData,
  defaultToday,
  canRecord = false,
  initialTaxType = "VAT",
  initialPartnerKind = "ALL",
  initialPartnerId = "",
  initialProjectId = "",
  initialPeriodId = "",
  initialStatusFilter = "UNPAID",
  initialPreselectedEntryIds = EMPTY_ENTRY_IDS,
  onChanged,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  contextData: VendorFinanceActorContextOptionsResponse | null;
  defaultToday: string;
  canRecord?: boolean;
  initialTaxType?: VendorFinanceTaxType;
  initialPartnerKind?: VendorFinancePartnerKindFilter;
  initialPartnerId?: string;
  initialProjectId?: string;
  initialPeriodId?: string;
  initialStatusFilter?: VendorFinanceTaxLedgerStatusFilter;
  initialPreselectedEntryIds?: readonly string[];
  onChanged: () => void;
}) {
  const notify = useNotify();
  const descriptionId = useId();
  const taxTypeSelectId = useId();
  const statusSelectId = useId();
  const partnerComboId = useId();
  const projectComboId = useId();
  const periodFilterId = useId();
  const paidDateInputId = useId();
  const settlePeriodSelectId = useId();
  const refDocInputId = useId();
  const reasonInputId = useId();
  const reverseDateInputId = useId();
  const reverseReasonInputId = useId();

  const [taxType, setTaxType] = useState<VendorFinanceTaxType>(initialTaxType);
  const [statusFilter, setStatusFilter] =
    useState<VendorFinanceTaxLedgerStatusFilter>(initialStatusFilter);
  const [partnerKindFilter, setPartnerKindFilter] =
    useState<VendorFinancePartnerKindFilter>(initialPartnerKind);
  const [partnerIdFilter, setPartnerIdFilter] = useState<string>(initialPartnerId);
  const [projectIdFilter, setProjectIdFilter] = useState<string>(initialProjectId);
  const [periodIdFilter, setPeriodIdFilter] = useState<string>(initialPeriodId);
  const [reloadNonce, setReloadNonce] = useState(0);

  const [ledgerData, setLedgerData] = useState<VendorFinanceTaxLedgerItemsResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);

  const [selectedEntryIds, setSelectedEntryIds] = useState<ReadonlySet<string>>(() => new Set());
  const [paidDate, setPaidDate] = useState<string>(defaultToday);
  const [settlePeriodId, setSettlePeriodId] = useState<string>("");
  const [referenceDocumentNo, setReferenceDocumentNo] = useState<string>("");
  const [reason, setReason] = useState<string>("");
  const [settleIdemKey, setSettleIdemKey] = useState(() => createClientIdempotencyKey());
  const [submittingSettle, setSubmittingSettle] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const [reversingTarget, setReversingTarget] = useState<{
    settlementId: string;
    settlementDocNo: string;
    taxType: VendorFinanceTaxType;
    paidDate: string;
  } | null>(null);
  const [reverseDate, setReverseDate] = useState<string>(defaultToday);
  const [reverseReason, setReverseReason] = useState<string>("");
  const [reverseIdemKey, setReverseIdemKey] = useState(() => createClientIdempotencyKey());
  const [submittingReverse, setSubmittingReverse] = useState(false);

  const preselectSignature = initialPreselectedEntryIds.join(",");
  const initResetKey = open
    ? [
        initialTaxType,
        initialStatusFilter,
        initialPartnerKind,
        initialPartnerId,
        initialProjectId,
        initialPeriodId,
        defaultToday,
        preselectSignature,
      ].join("|")
    : "";
  const [prevInitResetKey, setPrevInitResetKey] = useState<string>("");
  if (open && initResetKey !== prevInitResetKey) {
    setPrevInitResetKey(initResetKey);
    setTaxType(initialTaxType);
    setStatusFilter(initialStatusFilter);
    setPartnerKindFilter(initialPartnerKind);
    setPartnerIdFilter(initialPartnerId);
    setProjectIdFilter(initialProjectId);
    setPeriodIdFilter(initialPeriodId);
    setSelectedEntryIds(
      new Set(preselectSignature ? preselectSignature.split(",").filter(Boolean) : []),
    );
    setPaidDate(defaultToday);
    setSettlePeriodId("");
    setReferenceDocumentNo("");
    setReason("");
    setSettleIdemKey(createClientIdempotencyKey());
    setActionError(null);
    setReversingTarget(null);
    setReverseDate(defaultToday);
    setReverseReason("");
    setReverseIdemKey(createClientIdempotencyKey());
  } else if (!open && prevInitResetKey !== "") {
    setPrevInitResetKey("");
  }

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const controller = new AbortController();

    async function loadTaxItems() {
      setLoading(true);
      setFetchError(null);
      try {
        const url = buildTaxSettlementsUrl({
          tax_type: taxType,
          settlement_status: statusFilter,
          partner_kind: partnerKindFilter,
          partner_id: partnerIdFilter || null,
          project_id: projectIdFilter || null,
          period_id: periodIdFilter || null,
          limit: 200,
        });
        const res = await fetch(url, {
          method: "GET",
          signal: controller.signal,
          cache: "no-store",
        });
        const json: unknown = await res.json().catch(() => null);
        if (cancelled) return;
        if (!res.ok) {
          const classified = classifyVendorFinanceError(json, res.status);
          setFetchError(classified.message);
          setLoading(false);
          return;
        }
        const parsed = parseTaxLedgerItemsEnvelope(json);
        if (!parsed) {
          setFetchError("Dữ liệu sổ thuế trả về từ máy chủ không đúng chuẩn hợp đồng.");
          setLoading(false);
          return;
        }
        setLedgerData(parsed);
        setSelectedEntryIds((prev) => {
          if (prev.size === 0) return prev;
          const eligibleSet = new Set(
            parsed.items
              .filter((it) => it.can_settle_tax && it.tax_type === taxType)
              .map((it) => it.entry_id),
          );
          const next = new Set<string>();
          for (const id of prev) {
            if (eligibleSet.has(id)) next.add(id);
          }
          return next;
        });
        setLoading(false);
      } catch (err) {
        if (cancelled || (err instanceof DOMException && err.name === "AbortError")) return;
        setFetchError("Không thể tải danh sách chứng từ thuế do lỗi kết nối mạng.");
        setLoading(false);
      }
    }

    void loadTaxItems();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [
    open,
    taxType,
    statusFilter,
    partnerKindFilter,
    partnerIdFilter,
    projectIdFilter,
    periodIdFilter,
    reloadNonce,
  ]);

  const partnerOptions = useMemo<CatalogFilterOption[]>(
    () => buildMonthlyReportPartnerFilterOptions(contextData, partnerKindFilter),
    [contextData, partnerKindFilter],
  );
  const projectOptions = useMemo<CatalogFilterOption[]>(
    () =>
      (contextData?.projects ?? []).map((p) => ({
        id: p.project_id,
        label: `${p.display_name} (${p.project_id})`,
        keywords: `${p.project_id} ${p.display_name}`,
      })),
    [contextData?.projects],
  );
  const allPeriods = useMemo(() => contextData?.periods ?? [], [contextData?.periods]);
  const openPeriods = useMemo(
    () => allPeriods.filter((p) => p.status === "OPEN"),
    [allPeriods],
  );

  const items = useMemo(() => ledgerData?.items ?? [], [ledgerData?.items]);
  const eligibleItems = useMemo(
    () => items.filter((it) => canRecord && it.can_settle_tax && it.tax_type === taxType),
    [items, canRecord, taxType],
  );
  const allEligibleSelected =
    eligibleItems.length > 0 && eligibleItems.every((it) => selectedEntryIds.has(it.entry_id));

  const selectedSummary = useMemo(() => {
    let totalMinor = ZERO_BIGINT;
    let count = 0;
    for (const item of items) {
      if (selectedEntryIds.has(item.entry_id) && item.can_settle_tax && item.tax_type === taxType) {
        totalMinor += BigInt(item.tax_amount_minor);
        count += 1;
      }
    }
    return { count, totalMinor: totalMinor.toString() };
  }, [items, selectedEntryIds, taxType]);

  const toggleSelectAll = (checked: boolean) => {
    if (!checked) {
      setSelectedEntryIds(new Set());
    } else {
      setSelectedEntryIds(new Set(eligibleItems.map((it) => it.entry_id)));
    }
    setSettleIdemKey(createClientIdempotencyKey());
    setActionError(null);
  };

  const toggleSingleItem = (item: VendorFinanceTaxLedgerItem, checked: boolean) => {
    setSelectedEntryIds((prev) => {
      const next = new Set(prev);
      if (checked) {
        next.add(item.entry_id);
      } else {
        next.delete(item.entry_id);
      }
      return next;
    });
    setSettleIdemKey(createClientIdempotencyKey());
    setActionError(null);
  };

  const handleSubmitSettlement = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canRecord || submittingSettle || submittingReverse) return;
    setActionError(null);

    const built = buildSettleTaxEntriesRequest({
      tax_type: taxType,
      entry_ids: Array.from(selectedEntryIds),
      paid_date: paidDate,
      period_id: settlePeriodId || null,
      reference_document_no: referenceDocumentNo,
      reason,
      idempotency_key: settleIdemKey,
    });
    if (!built.ok) {
      setActionError(built.message);
      return;
    }

    setSubmittingSettle(true);
    try {
      const res = await fetch("/api/vendor-finance/tax-settlements", {
        method: "POST",
        headers: built.request.headers,
        body: JSON.stringify(built.request.body),
      });
      const json: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        const classified = classifyVendorFinanceError(json, res.status);
        if (classified.shouldRotateIdempotencyKey) {
          setSettleIdemKey(createClientIdempotencyKey());
        }
        setActionError(classified.message);
        setSubmittingSettle(false);
        return;
      }
      const parsed = parseSettleTaxEntriesEnvelope(json);
      if (!parsed) {
        setActionError("Phản hồi xác nhận thanh toán / nộp thuế từ máy chủ không hợp lệ.");
        setSubmittingSettle(false);
        return;
      }
      setSubmittingSettle(false);
      setSelectedEntryIds(new Set());
      setReferenceDocumentNo("");
      setReason("");
      setSettleIdemKey(createClientIdempotencyKey());
      notify.success({
        title: `Đã lập phiếu thuế ${parsed.settlement.document_no}`,
        description: `${parsed.settlement.tax_type} (${formatTaxPayeeLabelVi(parsed.settlement.tax_type)}) · ${parsed.settlement.entry_count} chứng từ · ${formatVndMinor(parsed.settlement.total_tax_amount_minor)}`,
      });
      onChanged();
      setReloadNonce((n) => n + 1);
    } catch {
      setActionError("Mất kết nối mạng khi gửi xác nhận thanh toán / nộp thuế.");
      setSubmittingSettle(false);
    }
  };

  const handleSubmitReverseSettlement = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canRecord || !reversingTarget || submittingReverse || submittingSettle) return;
    setActionError(null);

    const built = buildReverseTaxSettlementRequest({
      paid_date: reverseDate,
      reason: reverseReason,
      idempotency_key: reverseIdemKey,
    });
    if (!built.ok) {
      setActionError(built.message);
      return;
    }

    setSubmittingReverse(true);
    try {
      const res = await fetch(buildReverseTaxSettlementUrl(reversingTarget.settlementId), {
        method: "POST",
        headers: built.request.headers,
        body: JSON.stringify(built.request.body),
      });
      const json: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        const classified = classifyVendorFinanceError(json, res.status);
        if (classified.shouldRotateIdempotencyKey) {
          setReverseIdemKey(createClientIdempotencyKey());
        }
        setActionError(classified.message);
        setSubmittingReverse(false);
        return;
      }
      const parsed = parseReverseTaxSettlementEnvelope(json);
      if (!parsed) {
        setActionError("Phản hồi hoàn tác phiếu thuế từ máy chủ không hợp lệ.");
        setSubmittingReverse(false);
        return;
      }
      setSubmittingReverse(false);
      setReversingTarget(null);
      setReverseReason("");
      setReverseIdemKey(createClientIdempotencyKey());
      notify.success({
        title: `Đã hoàn tác phiếu thuế ${parsed.reversed_settlement.document_no}`,
        description: `Phiếu hoàn tác: ${parsed.reversal_settlement.document_no} (${parsed.entries.length} chứng từ trở về trạng thái chưa thanh toán)`,
      });
      onChanged();
      setReloadNonce((n) => n + 1);
    } catch {
      setActionError("Mất kết nối mạng khi hoàn tác phiếu tất toán thuế.");
      setSubmittingReverse(false);
    }
  };

  return (
    <FormDialog
      open={open}
      onOpenChange={(next) => {
        if (submittingSettle || submittingReverse) return;
        onOpenChange(next);
      }}
      closeDisabled={submittingSettle || submittingReverse}
      contentClassName="sm:max-w-5xl"
      title="Quản lý Thanh toán Thuế VAT & Nộp Thuế TNCN"
      description="Theo dõi riêng các khoản Thuế VAT trả cho Đối tác và Thuế TNCN nộp cho Nhà nước qua nhiều Kỳ công nợ; hỗ trợ xác nhận thanh toán đơn lẻ hoặc gộp theo lô."
      descriptionId={descriptionId}
      dataTestId="vfin-tax-settlement-dialog"
    >
      <div className="space-y-4">
        <div
          data-testid="vfin-tax-settlement-summary"
          className="grid grid-cols-1 gap-2.5 sm:grid-cols-3"
        >
          <div className="rounded-xl border border-amber-500/35 bg-amber-500/[0.06] px-3.5 py-2.5">
            <p className="text-xs font-medium text-muted">VAT chưa trả Đối tác</p>
            <p
              data-testid="vfin-tax-summary-unpaid-vat"
              className="mt-1 font-mono text-base font-semibold tabular-nums text-amber-800 dark:text-amber-300"
            >
              {formatAggregatedVndMinor(ledgerData?.summary.unpaid_vat_minor ?? "0")}
            </p>
          </div>
          <div className="rounded-xl border border-rose-500/35 bg-rose-500/[0.06] px-3.5 py-2.5">
            <p className="text-xs font-medium text-muted">TNCN chưa nộp Nhà nước</p>
            <p
              data-testid="vfin-tax-summary-unpaid-tncn"
              className="mt-1 font-mono text-base font-semibold tabular-nums text-rose-800 dark:text-rose-300"
            >
              {formatAggregatedVndMinor(ledgerData?.summary.unpaid_tncn_minor ?? "0")}
            </p>
          </div>
          <div className="rounded-xl border border-emerald-500/35 bg-emerald-500/[0.06] px-3.5 py-2.5">
            <p className="text-xs font-medium text-muted">
              Đã thanh toán / nộp ({ledgerData?.summary.paid_count ?? 0} CT)
            </p>
            <p
              data-testid="vfin-tax-summary-paid-total"
              className="mt-1 font-mono text-base font-semibold tabular-nums text-emerald-700 dark:text-emerald-400"
            >
              {formatAggregatedVndMinor(ledgerData?.summary.paid_total_minor ?? "0")}
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-2.5 rounded-xl border border-border bg-surface-muted/40 p-3 sm:grid-cols-2 lg:grid-cols-5 items-end">
          <div className="space-y-1">
            <label htmlFor={taxTypeSelectId} className="block text-xs font-semibold text-foreground">
              Loại thuế
            </label>
            <select
              id={taxTypeSelectId}
              data-testid="vfin-tax-settlement-tax-type"
              value={taxType}
              disabled={submittingSettle || submittingReverse}
              onChange={(e) => {
                setTaxType(e.target.value as VendorFinanceTaxType);
                setSelectedEntryIds(new Set());
                setReversingTarget(null);
                setActionError(null);
              }}
              className="min-h-10 w-full rounded-lg border border-border bg-surface px-2.5 py-1.5 text-sm text-foreground"
            >
              <option value="VAT">VAT (Trả Đối tác)</option>
              <option value="TNCN">TNCN (Nộp Nhà nước)</option>
            </select>
          </div>

          <div className="space-y-1">
            <label htmlFor={statusSelectId} className="block text-xs font-semibold text-foreground">
              Trạng thái thuế
            </label>
            <select
              id={statusSelectId}
              data-testid="vfin-tax-settlement-status-filter"
              value={statusFilter}
              disabled={submittingSettle || submittingReverse}
              onChange={(e) => {
                setStatusFilter(e.target.value as VendorFinanceTaxLedgerStatusFilter);
                setSelectedEntryIds(new Set());
                setReversingTarget(null);
                setActionError(null);
              }}
              className="min-h-10 w-full rounded-lg border border-border bg-surface px-2.5 py-1.5 text-sm text-foreground"
            >
              {VFIN_UI_TAX_LEDGER_STATUS_FILTERS.map((st) => (
                <option key={st} value={st}>
                  {TAX_LEDGER_STATUS_FILTER_LABELS_VI[st]}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1">
            <CatalogFilterCombobox
              id={partnerComboId}
              dataTestId="vfin-tax-settlement-partner-filter"
              label="Đối tác"
              allLabel="Tất cả đối tác"
              placeholder="Tìm Vendor / CTV…"
              allowClear
              options={partnerOptions}
              value={partnerIdFilter}
              disabled={submittingSettle || submittingReverse}
              onChange={(val) => {
                setPartnerIdFilter(val);
                setSelectedEntryIds(new Set());
              }}
            />
          </div>

          <div className="space-y-1">
            <CatalogFilterCombobox
              id={projectComboId}
              dataTestId="vfin-tax-settlement-project-filter"
              label="Dự án"
              allLabel="Tất cả dự án"
              placeholder="Tìm dự án…"
              allowClear
              options={projectOptions}
              value={projectIdFilter}
              disabled={submittingSettle || submittingReverse}
              onChange={(val) => {
                setProjectIdFilter(val);
                setSelectedEntryIds(new Set());
              }}
            />
          </div>

          <div className="space-y-1">
            <label htmlFor={periodFilterId} className="block text-xs font-semibold text-foreground">
              Kỳ công nợ gốc
            </label>
            <div className="flex items-center gap-1.5">
              <select
                id={periodFilterId}
                data-testid="vfin-tax-settlement-period-filter"
                value={periodIdFilter}
                disabled={submittingSettle || submittingReverse}
                onChange={(e) => {
                  setPeriodIdFilter(e.target.value);
                  setSelectedEntryIds(new Set());
                }}
                className="min-h-10 min-w-0 flex-1 rounded-lg border border-border bg-surface px-2.5 py-1.5 text-sm text-foreground"
              >
                <option value="">Tất cả các kỳ</option>
                {allPeriods.map((p) => (
                  <option key={p.period_id} value={p.period_id}>
                    {p.label}
                  </option>
                ))}
              </select>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={loading}
                onClick={() => setReloadNonce((n) => n + 1)}
                aria-label="Làm mới danh sách chứng từ thuế"
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden />
              </Button>
            </div>
          </div>
        </div>

        {fetchError ? (
          <Alert tone="error" role="alert" title="Không thể tải danh sách chứng từ thuế">
            <p>{fetchError}</p>
          </Alert>
        ) : null}

        {actionError ? (
          <Alert tone="error" role="alert" title="Thao tác tất toán thuế chưa hoàn tất">
            <p>{actionError}</p>
          </Alert>
        ) : null}

        {reversingTarget ? (
          <form
            onSubmit={(e) => void handleSubmitReverseSettlement(e)}
            data-testid="vfin-reverse-tax-settlement-panel"
            className="space-y-3 rounded-xl border border-amber-500/45 bg-amber-500/[0.06] p-3.5"
            noValidate
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <strong className="text-sm text-foreground">
                Hoàn tác phiếu tất toán thuế {reversingTarget.settlementDocNo} (
                {reversingTarget.taxType})
              </strong>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={submittingReverse}
                onClick={() => {
                  setReversingTarget(null);
                  setActionError(null);
                }}
              >
                Hủy hoàn tác
              </Button>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="space-y-1">
                <label
                  htmlFor={reverseDateInputId}
                  className="block text-xs font-semibold text-foreground"
                >
                  Ngày thanh toán / nộp thuế hoàn tác *
                </label>
                <VnDateField
                  id={reverseDateInputId}
                  value={reverseDate}
                  min={reversingTarget.paidDate}
                  disabled={submittingReverse}
                  onChange={(iso) => {
                    setReverseDate(iso);
                    setReverseIdemKey(createClientIdempotencyKey());
                    setActionError(null);
                  }}
                  className="min-h-10 w-full rounded-lg border border-border bg-surface px-2.5 py-1.5 font-mono text-sm text-foreground"
                />
              </div>
              <div className="space-y-1 sm:col-span-2">
                <label
                  htmlFor={reverseReasonInputId}
                  className="block text-xs font-semibold text-foreground"
                >
                  Lý do hoàn tác phiếu thuế *
                </label>
                <input
                  id={reverseReasonInputId}
                  type="text"
                  maxLength={VFIN_UI_MAX_REASON_LENGTH}
                  value={reverseReason}
                  disabled={submittingReverse}
                  onChange={(e) => {
                    setReverseReason(e.target.value);
                    setReverseIdemKey(createClientIdempotencyKey());
                    setActionError(null);
                  }}
                  placeholder="Nhập rõ lý do hoàn tác phiếu tất toán thuế…"
                  className="min-h-10 w-full rounded-lg border border-border bg-surface px-3 py-1.5 text-sm text-foreground"
                />
              </div>
            </div>
            <div className="flex justify-end">
              <Button
                type="submit"
                variant="danger"
                size="sm"
                loading={submittingReverse}
                disabled={submittingReverse}
                data-testid="vfin-confirm-reverse-tax-settlement-btn"
              >
                <RotateCcw className="h-3.5 w-3.5" aria-hidden />
                Xác nhận hoàn tác phiếu {reversingTarget.settlementDocNo}
              </Button>
            </div>
          </form>
        ) : null}

        <div className="max-h-72 overflow-auto rounded-xl border border-border">
          <table
            data-testid="vfin-tax-settlement-items-table"
            className="w-full border-collapse text-left text-xs"
          >
            <thead className="sticky top-0 z-10 border-b border-border bg-surface-muted text-[11px] font-semibold text-foreground">
              <tr>
                {canRecord ? (
                  <th scope="col" className="w-9 px-2.5 py-2 text-center">
                    <input
                      type="checkbox"
                      aria-label="Chọn tất cả chứng từ thuế đủ điều kiện"
                      data-testid="vfin-tax-select-all-checkbox"
                      checked={allEligibleSelected}
                      disabled={eligibleItems.length === 0 || submittingSettle || submittingReverse}
                      onChange={(e) => toggleSelectAll(e.target.checked)}
                      className="h-4 w-4 rounded border-border accent-primary"
                    />
                  </th>
                ) : null}
                <th scope="col" className="px-2.5 py-2">
                  Chứng từ &amp; Ngày GD
                </th>
                <th scope="col" className="px-2.5 py-2">
                  Đối tác &amp; Dự án
                </th>
                <th scope="col" className="px-2.5 py-2 text-right">
                  Chi phí gốc
                </th>
                <th scope="col" className="px-2.5 py-2 text-right">
                  Thuế ({taxType})
                </th>
                <th scope="col" className="px-2.5 py-2 text-center">
                  Trạng thái
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/70">
              {loading && items.length === 0 ? (
                <tr>
                  <td colSpan={canRecord ? 6 : 5} className="px-4 py-6 text-center text-muted">
                    Đang tải danh sách chứng từ thuế…
                  </td>
                </tr>
              ) : items.length === 0 ? (
                <tr>
                  <td colSpan={canRecord ? 6 : 5} className="px-4 py-6 text-center text-muted">
                    Không có chứng từ thuế nào khớp bộ lọc hiện tại.
                  </td>
                </tr>
              ) : (
                items.map((item) => {
                  const checked = selectedEntryIds.has(item.entry_id);
                  const canPick = canRecord && item.can_settle_tax && item.tax_type === taxType;
                  const taxPres = formatTaxSettlementPresentation({
                    tax_type: item.tax_type,
                    tax_settlement_status: item.tax_settlement_status,
                    tax_paid_date: item.tax_paid_date,
                  });
                  return (
                    <tr key={item.entry_id} className="hover:bg-surface-hover">
                      {canRecord ? (
                        <td className="px-2.5 py-2 text-center align-middle">
                          {canPick ? (
                            <input
                              type="checkbox"
                              aria-label={`Chọn chứng từ ${item.document_no}`}
                              data-testid="vfin-tax-item-checkbox"
                              checked={checked}
                              disabled={submittingSettle || submittingReverse}
                              onChange={(e) => toggleSingleItem(item, e.target.checked)}
                              className="h-4 w-4 rounded border-border accent-primary"
                            />
                          ) : null}
                        </td>
                      ) : null}
                      <td className="px-2.5 py-2 align-middle">
                        <div className="font-mono font-semibold text-foreground">
                          {item.document_no}
                        </div>
                        <div className="text-[11px] text-muted">
                          {ENTRY_TYPE_LABELS_VI[item.entry_type]} ·{" "}
                          {formatVietnamDateLabel(item.effective_date)}
                          {item.period_label ? ` · ${item.period_label}` : ""}
                        </div>
                      </td>
                      <td className="px-2.5 py-2 align-middle">
                        <div className="font-medium text-foreground">
                          [{formatPartnerKindLabelVi(item.partner_kind)}] {item.partner_display_name}
                        </div>
                        <div className="text-[11px] text-muted">
                          {item.project_display_name ?? item.project_id ?? "Sổ lịch sử"} ·{" "}
                          {CONTRACT_TYPE_LABELS_VI[item.contract_type]}
                        </div>
                      </td>
                      <td className="px-2.5 py-2 text-right font-mono tabular-nums align-middle whitespace-nowrap">
                        {formatVndMinor(item.base_amount_minor)}
                      </td>
                      <td className="px-2.5 py-2 text-right font-mono tabular-nums align-middle whitespace-nowrap">
                        <div className="font-semibold text-[var(--navy)]">
                          {formatVndMinor(item.tax_amount_minor)}
                        </div>
                        <div className="text-[11px] text-muted">
                          {formatTaxRateBpsPercent(item.tax_rate_bps)}
                        </div>
                      </td>
                      <td className="px-2.5 py-2 text-center align-middle">
                        <div className="flex flex-col items-center gap-1">
                          <StatusBadge tone={taxPres.tone} className="whitespace-nowrap">
                            {taxPres.label}
                          </StatusBadge>
                          {item.tax_settlement_document_no ? (
                            <span className="font-mono text-[10px] text-muted">
                              {item.tax_settlement_document_no}
                            </span>
                          ) : null}
                          {canRecord &&
                          item.can_reverse_tax_settlement &&
                          item.tax_settlement_id &&
                          item.tax_settlement_document_no ? (
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              data-testid="vfin-reverse-tax-settlement-btn"
                              className="!h-auto !min-h-6 !px-2 !py-0.5 !text-[11px]"
                              onClick={() => {
                                setReversingTarget({
                                  settlementId: item.tax_settlement_id!,
                                  settlementDocNo: item.tax_settlement_document_no!,
                                  taxType: item.tax_type,
                                  paidDate: item.tax_paid_date ?? defaultToday,
                                });
                                setReverseDate(defaultToday);
                                setReverseReason("");
                                setReverseIdemKey(createClientIdempotencyKey());
                                setActionError(null);
                              }}
                            >
                              Hoàn tác thuế
                            </Button>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {canRecord ? (
          <form
            onSubmit={(e) => void handleSubmitSettlement(e)}
            data-testid="vfin-tax-settlement-form"
            className="space-y-3 rounded-xl border border-primary/30 bg-primary/[0.03] p-3.5"
            noValidate
          >
            <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <span className="font-medium text-foreground">
                Đang chọn{" "}
                <strong className="font-mono text-primary">{selectedSummary.count}</strong> chứng từ{" "}
                <strong>{taxType}</strong> ({formatTaxPayeeLabelVi(taxType)})
              </span>
              <span className="font-mono text-base font-bold tabular-nums text-[var(--navy)]">
                Tổng tiền thuế: {formatAggregatedVndMinor(selectedSummary.totalMinor)}
              </span>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="space-y-1">
                <label
                  htmlFor={paidDateInputId}
                  className="block text-xs font-semibold text-foreground"
                >
                  Ngày thanh toán / nộp thuế *
                </label>
                <VnDateField
                  id={paidDateInputId}
                  data-testid="vfin-tax-settlement-paid-date"
                  value={paidDate}
                  disabled={submittingSettle || selectedSummary.count === 0}
                  onChange={(iso) => {
                    setPaidDate(iso);
                    setSettleIdemKey(createClientIdempotencyKey());
                    setActionError(null);
                  }}
                  className="min-h-10 w-full rounded-lg border border-border bg-surface px-2.5 py-1.5 font-mono text-sm text-foreground"
                />
              </div>

              <div className="space-y-1">
                <label
                  htmlFor={settlePeriodSelectId}
                  className="block text-xs font-semibold text-foreground"
                >
                  Kỳ công nợ (tùy chọn)
                </label>
                <select
                  id={settlePeriodSelectId}
                  data-testid="vfin-tax-settlement-period-select"
                  value={settlePeriodId}
                  disabled={submittingSettle || selectedSummary.count === 0}
                  onChange={(e) => {
                    setSettlePeriodId(e.target.value);
                    setSettleIdemKey(createClientIdempotencyKey());
                    setActionError(null);
                  }}
                  className="min-h-10 w-full rounded-lg border border-border bg-surface px-2.5 py-1.5 text-sm text-foreground"
                >
                  <option value="">— Tự động theo ngày TT/nộp —</option>
                  {openPeriods.map((p) => (
                    <option key={p.period_id} value={p.period_id}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1">
                <label
                  htmlFor={refDocInputId}
                  className="block text-xs font-semibold text-foreground"
                >
                  {taxType === "TNCN"
                    ? "Số chứng từ nộp NSNN (tùy chọn)"
                    : "Số hóa đơn VAT / UNC (tùy chọn)"}
                </label>
                <input
                  id={refDocInputId}
                  data-testid="vfin-tax-settlement-ref-doc"
                  type="text"
                  maxLength={120}
                  value={referenceDocumentNo}
                  disabled={submittingSettle || selectedSummary.count === 0}
                  onChange={(e) => {
                    setReferenceDocumentNo(e.target.value);
                    setSettleIdemKey(createClientIdempotencyKey());
                    setActionError(null);
                  }}
                  placeholder={taxType === "TNCN" ? "VD: GNT-NSNN-Q4/2026" : "VD: HD-VAT-00182"}
                  className="min-h-10 w-full rounded-lg border border-border bg-surface px-3 py-1.5 font-mono text-sm text-foreground"
                />
              </div>
            </div>

            <div className="space-y-1">
              <label
                htmlFor={reasonInputId}
                className="block text-xs font-semibold text-foreground"
              >
                Lý do / Diễn giải phiếu thuế *
              </label>
              <input
                id={reasonInputId}
                data-testid="vfin-tax-settlement-reason"
                type="text"
                maxLength={VFIN_UI_MAX_REASON_LENGTH}
                value={reason}
                disabled={submittingSettle || selectedSummary.count === 0}
                onChange={(e) => {
                  setReason(e.target.value);
                  setSettleIdemKey(createClientIdempotencyKey());
                  setActionError(null);
                }}
                placeholder={
                  taxType === "TNCN"
                    ? "VD: Nộp thuế TNCN CTV tổng hợp Quý 4/2026 vào NSNN"
                    : "VD: Thanh toán tiền thuế GTGT theo hóa đơn xuất kèm"
                }
                className="min-h-10 w-full rounded-lg border border-border bg-surface px-3 py-1.5 text-sm text-foreground"
              />
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
              <Button
                type="button"
                variant="secondary"
                disabled={submittingSettle}
                onClick={() => onOpenChange(false)}
              >
                Đóng
              </Button>
              <Button
                type="submit"
                variant="primary"
                loading={submittingSettle}
                disabled={submittingSettle || selectedSummary.count === 0}
                data-testid="vfin-tax-settlement-submit-btn"
              >
                <CheckCircle2 className="h-4 w-4" aria-hidden />
                {taxType === "TNCN"
                  ? "Xác nhận đã nộp Thuế TNCN"
                  : "Xác nhận đã thanh toán Thuế VAT"}
              </Button>
            </div>
          </form>
        ) : (
          <div className="flex justify-end pt-1">
            <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>
              Đóng
            </Button>
          </div>
        )}
      </div>
    </FormDialog>
  );
}
