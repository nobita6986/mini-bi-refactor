"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

import {
  PARTNER_FILTER_CONTROL_CLASS,
  PartnerKpiCard,
  ResponsiveTableRegion,
  extractPartnerApiErrorCode,
  formatPartnerDateVi,
} from "@/components/partner/partner-ui-shared";
import { EmptyState } from "@/components/reporting/empty-state";
import { ErrorState } from "@/components/reporting/error-state";
import { Alert } from "@/components/ui/alert";
import { StatusBadge, type BadgeTone } from "@/components/ui/badge";
import { Button, buttonClasses } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { OffsetPager } from "@/components/ui/offset-pager";
import { PageHeader, PageShell } from "@/components/ui/page-shell";
import { authUiErrorMessage } from "@/lib/auth/auth-ui";
import {
  getCurrentHcmYearMonth,
  projectPartnerFinanceMonthlyReport,
  projectPartnerFinanceOverview,
  projectPartnerFinanceTransactions,
  type PartnerFinanceAvailableProject,
  type PartnerFinanceBalanceDirection,
  type PartnerFinanceContractTypeFilter,
  type PartnerFinanceDueStatusFilter,
  type PartnerFinanceMonthlyReport,
  type PartnerFinanceOverview,
  type PartnerFinancePartnerKind,
  type PartnerFinanceSafePeriod,
  type PartnerFinanceTransactionCategoryFilter,
  type PartnerFinanceTransactionItem,
  type PartnerFinanceTransactionsPage,
} from "@/lib/partner/finance-contract";
import {
  CONTRACT_TYPE_BADGE_TONES,
  CONTRACT_TYPE_LABELS_VI,
  DUE_STATUS_FILTER_LABELS_VI,
  ENTRY_TYPE_LABELS_VI,
  SHARED_ADVANCE_MOVEMENT_TYPE_LABELS_VI,
  VFIN_UI_DUE_STATUS_FILTERS,
  formatAggregatedVndMinor,
  formatDueStatusPresentation,
  formatSignedVndDelta,
  formatTaxTypeLabelVi,
  formatVndMinor,
  validateUiCalendarMonth,
} from "@/lib/vendor-finance/ui-model";
import {
  FinancePeriodFilterControls,
  type FinancePeriodFilterSelection,
} from "@/components/vendor-finance/finance-accounting-periods-controls";

type PortalTab = "overview" | "transactions" | "monthly";

type AsyncState<T> =
  | { kind: "loading" }
  | { kind: "loaded"; data: T }
  | { kind: "forbidden"; message: string }
  | { kind: "error"; message: string };

const TRANSACTION_PAGE_SIZE = 25;

const CONTRACT_FILTER_OPTIONS: ReadonlyArray<{
  value: PartnerFinanceContractTypeFilter;
  label: string;
}> = [
  { value: "all", label: "Tất cả loại hợp đồng" },
  { value: "SEASONAL", label: CONTRACT_TYPE_LABELS_VI.SEASONAL },
  { value: "OFFICIAL", label: CONTRACT_TYPE_LABELS_VI.OFFICIAL },
  { value: "UNCLASSIFIED", label: CONTRACT_TYPE_LABELS_VI.UNCLASSIFIED },
];

const TRANSACTION_CATEGORY_OPTIONS: ReadonlyArray<{
  value: PartnerFinanceTransactionCategoryFilter;
  label: string;
}> = [
  { value: "all", label: "Tất cả loại giao dịch" },
  { value: "PAYMENT", label: "Thanh toán" },
  { value: "ADVANCE", label: "Tạm ứng" },
  { value: "OFFSET", label: "Cấn trừ" },
  { value: "REFUND", label: "Hoàn ứng" },
  { value: "REVERSAL", label: "Phiếu đảo" },
  { value: "OBLIGATION", label: "Phát sinh công nợ" },
  { value: "OPENING", label: "Số dư đầu kỳ" },
  { value: "ADJUSTMENT", label: "Điều chỉnh" },
];

function parseContractFilter(raw: string): PartnerFinanceContractTypeFilter {
  if (raw === "SEASONAL" || raw === "OFFICIAL" || raw === "UNCLASSIFIED") {
    return raw;
  }
  return "all";
}

function parseCategoryFilter(
  raw: string,
): PartnerFinanceTransactionCategoryFilter {
  switch (raw) {
    case "OPENING":
    case "OBLIGATION":
    case "PAYMENT":
    case "ADVANCE":
    case "OFFSET":
    case "REFUND":
    case "ADJUSTMENT":
    case "REVERSAL":
      return raw;
    default:
      return "all";
  }
}

function balanceDirectionMeta(
  direction: PartnerFinanceBalanceDirection,
  partnerLabel = "Vendor",
): {
  label: string;
  tone: BadgeTone;
} {
  switch (direction) {
    case "PAYABLE":
      return { label: "HRP còn phải trả", tone: "warning" };
    case "ADVANCE":
      return { label: `${partnerLabel} đang dư ứng`, tone: "info" };
    case "BALANCED":
      return { label: "Cân bằng", tone: "success" };
  }
}

function describeTransaction(item: PartnerFinanceTransactionItem): {
  label: string;
  detail: string;
  tone: BadgeTone;
} {
  if (item.source_kind === "SHARED_ADVANCE") {
    switch (item.transaction_type) {
      case "ADVANCE_FUNDED":
        return {
          label: "Tạm ứng chung",
          detail: SHARED_ADVANCE_MOVEMENT_TYPE_LABELS_VI.ADVANCE_FUNDED,
          tone: "info",
        };
      case "VENDOR_REFUND_RECORDED":
        return {
          label: "Hoàn ứng",
          detail: SHARED_ADVANCE_MOVEMENT_TYPE_LABELS_VI.VENDOR_REFUND_RECORDED,
          tone: "primary",
        };
      case "REVERSAL":
        return {
          label: "Phiếu đảo (Ứng chung)",
          detail: SHARED_ADVANCE_MOVEMENT_TYPE_LABELS_VI.REVERSAL,
          tone: "warning",
        };
      default:
        return {
          label: item.transaction_type,
          detail: "Quỹ ứng chung",
          tone: "neutral",
        };
    }
  }

  switch (item.transaction_type) {
    case "PAYMENT_RECORDED":
      return {
        label: "Thanh toán",
        detail: ENTRY_TYPE_LABELS_VI.PAYMENT_RECORDED,
        tone: "success",
      };
    case "ADVANCE_RECORDED":
      return {
        label: "Tạm ứng",
        detail: ENTRY_TYPE_LABELS_VI.ADVANCE_RECORDED,
        tone: "info",
      };
    case "ADVANCE_OFFSET_RECORDED":
      return {
        label: "Cấn trừ ứng",
        detail: ENTRY_TYPE_LABELS_VI.ADVANCE_OFFSET_RECORDED,
        tone: "primary",
      };
    case "REVERSAL":
      return {
        label: "Phiếu đảo",
        detail: ENTRY_TYPE_LABELS_VI.REVERSAL,
        tone: "warning",
      };
    case "DEBT_RECORDED":
      return {
        label: "Phát sinh công nợ",
        detail: ENTRY_TYPE_LABELS_VI.DEBT_RECORDED,
        tone: "neutral",
      };
    case "PAYROLL_RECORDED":
      return {
        label: "Lương phải trả",
        detail: ENTRY_TYPE_LABELS_VI.PAYROLL_RECORDED,
        tone: "neutral",
      };
    case "OPENING_PAYABLE":
      return {
        label: "Đầu kỳ phải trả",
        detail: ENTRY_TYPE_LABELS_VI.OPENING_PAYABLE,
        tone: "warning",
      };
    case "OPENING_ADVANCE":
      return {
        label: "Đầu kỳ dư ứng",
        detail: ENTRY_TYPE_LABELS_VI.OPENING_ADVANCE,
        tone: "info",
      };
    case "ADJUSTMENT_INCREASE":
      return {
        label: "Điều chỉnh tăng",
        detail: ENTRY_TYPE_LABELS_VI.ADJUSTMENT_INCREASE,
        tone: "warning",
      };
    case "ADJUSTMENT_DECREASE":
      return {
        label: "Điều chỉnh giảm",
        detail: ENTRY_TYPE_LABELS_VI.ADJUSTMENT_DECREASE,
        tone: "neutral",
      };
    default:
      return {
        label: item.transaction_type,
        detail: item.transaction_category,
        tone: "neutral",
      };
  }
}

function transactionScopeLabel(item: PartnerFinanceTransactionItem): string {
  if (item.ledger_scope === "SHARED_ADVANCE") {
    return "Dư ứng chung";
  }
  if (item.ledger_scope === "LEGACY_UNALLOCATED") {
    return "Sổ tổng chưa phân bổ";
  }
  return item.project_display_name ?? item.project_id ?? "Sổ dự án";
}

function formatMonthLabelVi(month: string): string {
  const parts = /^(\d{4})-(\d{2})$/.exec(month);
  if (!parts) return month;
  return `${parts[2]}/${parts[1]}`;
}

export function VendorFinancePortalView({
  initialPartnerKind = "VENDOR",
}: {
  initialPartnerKind?: PartnerFinancePartnerKind;
} = {}) {
  const router = useRouter();
  const [activeTab, setActiveTab] = useState<PortalTab>("overview");
  const [availableProjects, setAvailableProjects] = useState<
    PartnerFinanceAvailableProject[]
  >([]);
  const [availablePeriods, setAvailablePeriods] = useState<
    PartnerFinanceSafePeriod[]
  >([]);

  // Tab 1: Overview state
  const [overviewProjectId, setOverviewProjectId] = useState("");
  const [overviewContractType, setOverviewContractType] =
    useState<PartnerFinanceContractTypeFilter>("all");
  const [overviewReload, setOverviewReload] = useState(0);
  const [overviewState, setOverviewState] = useState<
    AsyncState<PartnerFinanceOverview>
  >({ kind: "loading" });

  // Tab 2: Transactions state
  const [txProjectId, setTxProjectId] = useState("");
  const [txContractType, setTxContractType] =
    useState<PartnerFinanceContractTypeFilter>("all");
  const [txPeriodFilter, setTxPeriodFilter] = useState<FinancePeriodFilterSelection>({
    mode: "all",
  });
  const [txDueStatus, setTxDueStatus] =
    useState<PartnerFinanceDueStatusFilter>("all");
  const [txCategory, setTxCategory] =
    useState<PartnerFinanceTransactionCategoryFilter>("all");
  const [txPage, setTxPage] = useState(1);
  const [txReload, setTxReload] = useState(0);
  const [txFilterError, setTxFilterError] = useState<string | null>(null);
  const [txState, setTxState] = useState<
    AsyncState<PartnerFinanceTransactionsPage>
  >({ kind: "loading" });

  // Tab 3: Monthly / Period report state
  const [monthlyPeriodFilter, setMonthlyPeriodFilter] =
    useState<FinancePeriodFilterSelection>(() => ({
      mode: "month",
      month: getCurrentHcmYearMonth(),
    }));
  const [monthlyProjectId, setMonthlyProjectId] = useState("");
  const [monthlyContractType, setMonthlyContractType] =
    useState<PartnerFinanceContractTypeFilter>("all");
  const [monthlyReload, setMonthlyReload] = useState(0);
  const [monthlyFilterError, setMonthlyFilterError] = useState<string | null>(
    null,
  );
  const [monthlyState, setMonthlyState] = useState<
    AsyncState<PartnerFinanceMonthlyReport>
  >({ kind: "loading" });

  const resolvedPartnerKind: PartnerFinancePartnerKind =
    overviewState.kind === "loaded"
      ? (overviewState.data.partner?.partner_kind ?? initialPartnerKind)
      : monthlyState.kind === "loaded"
        ? (monthlyState.data.partner?.partner_kind ?? initialPartnerKind)
        : initialPartnerKind;
  const partnerLabel = resolvedPartnerKind === "COLLABORATOR" ? "CTV" : "Vendor";
  const resolvedTaxType =
    overviewState.kind === "loaded"
      ? (overviewState.data.partner?.tax_type ?? null)
      : monthlyState.kind === "loaded"
        ? (monthlyState.data.partner?.tax_type ?? null)
        : null;
  const authoritativeToday =
    overviewState.kind === "loaded"
      ? overviewState.data.authorization_date
      : monthlyState.kind === "loaded"
        ? monthlyState.data.authorization_date
        : "";

  // Fetch overview (always loaded initially so KPI + project options are ready)
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      await Promise.resolve();
      if (controller.signal.aborted) return;
      setOverviewState({ kind: "loading" });

      const params = new URLSearchParams();
      if (overviewProjectId) params.set("project_id", overviewProjectId);
      if (overviewContractType !== "all") {
        params.set("contract_type", overviewContractType);
      }
      const query = params.toString();
      const url = query ? `/api/partner/finance?${query}` : "/api/partner/finance";

      try {
        const response = await fetch(url, {
          method: "GET",
          cache: "no-store",
          credentials: "same-origin",
          signal: controller.signal,
          headers: { Accept: "application/json" },
        });
        if (controller.signal.aborted) return;
        const payload: unknown = await response.json().catch(() => null);
        const code = extractPartnerApiErrorCode(payload);
        if (response.status === 401) {
          router.replace("/login?next=/partner/finance");
          return;
        }
        if (response.status === 403) {
          setOverviewState({
            kind: "forbidden",
            message: authUiErrorMessage(code ?? "PARTNER_FORBIDDEN"),
          });
          return;
        }
        if (
          response.status === 200 &&
          payload &&
          typeof payload === "object" &&
          "ok" in payload &&
          (payload as { ok: unknown }).ok === true &&
          "overview" in payload
        ) {
          const overview = projectPartnerFinanceOverview(
            (payload as { overview: unknown }).overview,
          );
          if (overview) {
            setAvailableProjects(overview.available_projects);
            if (overview.periods) {
              setAvailablePeriods(overview.periods);
            }
            setOverviewState({ kind: "loaded", data: overview });
            return;
          }
        }
        setOverviewState({
          kind: "error",
          message: "Không thể tải tổng quan công nợ và tạm ứng.",
        });
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") return;
        setOverviewState({
          kind: "error",
          message: "Không thể kết nối máy chủ để tải dữ liệu tài chính.",
        });
      }
    })();
    return () => controller.abort();
  }, [overviewProjectId, overviewContractType, overviewReload, router]);

  // Fetch transactions when tab is active
  useEffect(() => {
    if (activeTab !== "transactions") return;
    if (txPeriodFilter.mode === "month" && txPeriodFilter.month) {
      const check = validateUiCalendarMonth(txPeriodFilter.month);
      if (!check.ok) return;
    }
    if (
      txPeriodFilter.mode === "custom" &&
      (!txPeriodFilter.from_date ||
        !txPeriodFilter.to_date ||
        txPeriodFilter.from_date > txPeriodFilter.to_date)
    ) {
      return;
    }
    const controller = new AbortController();
    void (async () => {
      await Promise.resolve();
      if (controller.signal.aborted) return;
      setTxState({ kind: "loading" });

      const params = new URLSearchParams({
        page: String(txPage),
        page_size: String(TRANSACTION_PAGE_SIZE),
      });
      if (txProjectId) params.set("project_id", txProjectId);
      if (txContractType !== "all") params.set("contract_type", txContractType);
      if (txPeriodFilter.mode === "period") {
        params.set("period_id", txPeriodFilter.period_id);
      } else if (txPeriodFilter.mode === "custom") {
        params.set("from_date", txPeriodFilter.from_date);
        params.set("to_date", txPeriodFilter.to_date);
      } else if (txPeriodFilter.mode === "month" && txPeriodFilter.month) {
        params.set("month", txPeriodFilter.month);
      }
      if (txCategory !== "all") params.set("category", txCategory);
      if (txDueStatus !== "all") params.set("due_status", txDueStatus);

      try {
        const response = await fetch(
          `/api/partner/finance/transactions?${params.toString()}`,
          {
            method: "GET",
            cache: "no-store",
            credentials: "same-origin",
            signal: controller.signal,
            headers: { Accept: "application/json" },
          },
        );
        if (controller.signal.aborted) return;
        const payload: unknown = await response.json().catch(() => null);
        const code = extractPartnerApiErrorCode(payload);
        if (response.status === 401) {
          router.replace("/login?next=/partner/finance");
          return;
        }
        if (response.status === 403) {
          setTxState({
            kind: "forbidden",
            message: authUiErrorMessage(code ?? "PARTNER_FORBIDDEN"),
          });
          return;
        }
        if (
          response.status === 200 &&
          payload &&
          typeof payload === "object" &&
          "ok" in payload &&
          (payload as { ok: unknown }).ok === true &&
          "transactions" in payload
        ) {
          const transactions = projectPartnerFinanceTransactions(
            (payload as { transactions: unknown }).transactions,
          );
          if (transactions) {
            setTxState({ kind: "loaded", data: transactions });
            return;
          }
        }
        setTxState({
          kind: "error",
          message: "Không thể tải lịch sử giao dịch tài chính.",
        });
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") return;
        setTxState({
          kind: "error",
          message: "Không thể kết nối máy chủ để tải lịch sử giao dịch.",
        });
      }
    })();
    return () => controller.abort();
  }, [
    activeTab,
    txProjectId,
    txContractType,
    txPeriodFilter,
    txDueStatus,
    txCategory,
    txPage,
    txReload,
    router,
  ]);

  // Fetch monthly / period report when tab is active
  useEffect(() => {
    if (activeTab !== "monthly") return;
    if (monthlyPeriodFilter.mode === "month") {
      const monthCheck = validateUiCalendarMonth(monthlyPeriodFilter.month);
      if (!monthCheck.ok) return;
    }
    if (
      monthlyPeriodFilter.mode === "custom" &&
      (!monthlyPeriodFilter.from_date ||
        !monthlyPeriodFilter.to_date ||
        monthlyPeriodFilter.from_date > monthlyPeriodFilter.to_date)
    ) {
      return;
    }

    const controller = new AbortController();
    void (async () => {
      await Promise.resolve();
      if (controller.signal.aborted) return;
      setMonthlyState({ kind: "loading" });

      const params = new URLSearchParams();
      if (monthlyPeriodFilter.mode === "period") {
        params.set("period_id", monthlyPeriodFilter.period_id);
      } else if (monthlyPeriodFilter.mode === "custom") {
        params.set("from_date", monthlyPeriodFilter.from_date);
        params.set("to_date", monthlyPeriodFilter.to_date);
      } else if (monthlyPeriodFilter.mode === "month" && monthlyPeriodFilter.month) {
        params.set("month", monthlyPeriodFilter.month);
      }
      if (monthlyProjectId) params.set("project_id", monthlyProjectId);
      if (monthlyContractType !== "all") {
        params.set("contract_type", monthlyContractType);
      }

      try {
        const response = await fetch(
          `/api/partner/finance/monthly?${params.toString()}`,
          {
            method: "GET",
            cache: "no-store",
            credentials: "same-origin",
            signal: controller.signal,
            headers: { Accept: "application/json" },
          },
        );
        if (controller.signal.aborted) return;
        const payload: unknown = await response.json().catch(() => null);
        const code = extractPartnerApiErrorCode(payload);
        if (response.status === 401) {
          router.replace("/login?next=/partner/finance");
          return;
        }
        if (response.status === 403) {
          setMonthlyState({
            kind: "forbidden",
            message: authUiErrorMessage(code ?? "PARTNER_FORBIDDEN"),
          });
          return;
        }
        if (
          response.status === 200 &&
          payload &&
          typeof payload === "object" &&
          "ok" in payload &&
          (payload as { ok: unknown }).ok === true &&
          "report" in payload
        ) {
          const report = projectPartnerFinanceMonthlyReport(
            (payload as { report: unknown }).report,
          );
          if (report) {
            setMonthlyState({ kind: "loaded", data: report });
            return;
          }
        }
        setMonthlyState({
          kind: "error",
          message: "Không thể tải báo cáo tài chính theo kỳ.",
        });
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") return;
        setMonthlyState({
          kind: "error",
          message: "Không thể kết nối máy chủ để tải báo cáo kỳ.",
        });
      }
    })();
    return () => controller.abort();
  }, [
    activeTab,
    monthlyPeriodFilter,
    monthlyProjectId,
    monthlyContractType,
    monthlyReload,
    router,
  ]);

  function switchTab(nextTab: PortalTab) {
    setActiveTab(nextTab);
  }

  function openBookTransactions(
    projectId: string | null,
    contractType: PartnerFinanceContractTypeFilter,
  ) {
    setTxFilterError(null);
    setTxProjectId(projectId ?? "");
    setTxContractType(contractType);
    setTxPeriodFilter({ mode: "all" });
    setTxDueStatus("all");
    setTxCategory("all");
    setTxPage(1);
    setActiveTab("transactions");
  }

  const headerDisplayName =
    overviewState.kind === "loaded"
      ? (overviewState.data.partner?.display_name ?? overviewState.data.vendor.display_name)
      : monthlyState.kind === "loaded"
        ? (monthlyState.data.partner?.display_name ?? monthlyState.data.vendor.display_name)
        : null;
  const headerMeta =
    overviewState.kind === "loaded"
      ? `${headerDisplayName} · Loại thuế: ${formatTaxTypeLabelVi(resolvedTaxType)} · Ngày nghiệp vụ: ${formatPartnerDateVi(overviewState.data.authorization_date)}`
      : monthlyState.kind === "loaded"
        ? `${headerDisplayName} · Loại thuế: ${formatTaxTypeLabelVi(resolvedTaxType)} · Ngày nghiệp vụ: ${formatPartnerDateVi(monthlyState.data.authorization_date)}`
        : null;

  const monthlyTotals =
    monthlyState.kind === "loaded" ? monthlyState.data.totals : null;
  const hasInMonthOpening =
    monthlyTotals !== null &&
    (monthlyTotals.opening_payable_in_month_minor !== "0" ||
      monthlyTotals.opening_advance_in_month_minor !== "0");
  const monthlyPeriodSummaryLabel =
    monthlyState.kind === "loaded"
      ? monthlyState.data.period?.label
        ? `${monthlyState.data.period.label} (${formatPartnerDateVi(monthlyState.data.period.start_date)} – ${formatPartnerDateVi(monthlyState.data.period.end_date)})`
        : monthlyState.data.filters.month
          ? `tháng ${formatMonthLabelVi(monthlyState.data.filters.month)}`
          : monthlyState.data.filters.from_date && monthlyState.data.filters.to_date
            ? `${formatPartnerDateVi(monthlyState.data.filters.from_date)} – ${formatPartnerDateVi(monthlyState.data.filters.to_date)}`
            : "kỳ đã chọn"
      : "";

  return (
    <PageShell dataTestId="partner-finance-portal-page">
      <PageHeader
        eyebrow={`Cổng đối tác · ${partnerLabel}`}
        title="Sổ công nợ"
        description={
          headerMeta ??
          "Theo dõi công nợ phải trả, hạn thanh toán, số dư tạm ứng theo từng sổ dự án, lịch sử giao dịch và báo cáo tài chính theo kỳ."
        }
        badge={
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge
              tone={resolvedPartnerKind === "COLLABORATOR" ? "info" : "primary"}
              dataTestId="partner-finance-kind-badge"
            >
              {partnerLabel}
            </StatusBadge>
            <StatusBadge
              tone={resolvedTaxType ? "neutral" : "warning"}
              dataTestId="partner-finance-tax-badge"
            >
              {formatTaxTypeLabelVi(resolvedTaxType)}
            </StatusBadge>
          </div>
        }
        actions={
          resolvedPartnerKind !== "COLLABORATOR" ? (
            <Link
              href="/partner/recruitment"
              className={buttonClasses({ variant: "secondary", size: "sm" })}
            >
              Tuyển dụng của tôi
            </Link>
          ) : null
        }
      />

      <div
        role="tablist"
        aria-label={`Phân hệ tài chính ${partnerLabel}`}
        className="flex flex-wrap items-center gap-2 rounded-2xl border border-border/80 bg-surface p-1.5 shadow-2xs"
      >
        {(
          [
            { id: "overview", label: "Công nợ hiện tại" },
            { id: "transactions", label: "Lịch sử giao dịch" },
            { id: "monthly", label: "Báo cáo kỳ" },
          ] as const
        ).map((tab) => {
          const isSelected = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={isSelected}
              onClick={() => switchTab(tab.id)}
              className={buttonClasses({
                variant: isSelected ? "primary" : "ghost",
                size: "sm",
              })}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* ---------- Tab 1: Overview ---------- */}
      {activeTab === "overview" ? (
        <div role="tabpanel" aria-label="Công nợ hiện tại" className="space-y-4">
          <Card>
            <CardHeader
              title="Bộ lọc công nợ hiện tại"
              description="Công nợ và dư ứng được quản lý tách biệt theo từng dự án và loại hợp đồng, không bù trừ chéo giữa các sổ."
              action={
                overviewProjectId || overviewContractType !== "all" ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      setOverviewProjectId("");
                      setOverviewContractType("all");
                    }}
                  >
                    Đặt lại
                  </Button>
                ) : null
              }
            />
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="flex min-w-0 flex-col gap-1">
                <label
                  htmlFor="pf-overview-project"
                  className="text-xs font-medium text-muted"
                >
                  Dự án
                </label>
                <select
                  id="pf-overview-project"
                  value={overviewProjectId}
                  onChange={(event) => {
                    setOverviewProjectId(event.target.value);
                  }}
                  className={PARTNER_FILTER_CONTROL_CLASS}
                >
                  <option value="">Tất cả dự án</option>
                  {availableProjects.map((project) => (
                    <option key={project.project_id} value={project.project_id}>
                      {project.display_name}
                      {project.active ? "" : " (Ngừng hoạt động)"}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex min-w-0 flex-col gap-1">
                <label
                  htmlFor="pf-overview-contract"
                  className="text-xs font-medium text-muted"
                >
                  Loại hợp đồng
                </label>
                <select
                  id="pf-overview-contract"
                  value={overviewContractType}
                  onChange={(event) => {
                    setOverviewContractType(
                      parseContractFilter(event.target.value),
                    );
                  }}
                  className={PARTNER_FILTER_CONTROL_CLASS}
                >
                  {CONTRACT_FILTER_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </Card>

          {overviewState.kind === "loading" ? (
            <Card>
              <p role="status" className="py-10 text-center text-sm text-muted">
                Đang tải tổng quan công nợ…
              </p>
            </Card>
          ) : null}

          {overviewState.kind === "forbidden" ? (
            <Card>
              <ErrorState
                title="Không có quyền xem thông tin tài chính"
                detail={overviewState.message}
              />
            </Card>
          ) : null}

          {overviewState.kind === "error" ? (
            <Card>
              <div className="space-y-3">
                <ErrorState
                  title="Không tải được tổng quan công nợ"
                  detail={overviewState.message}
                />
                <Button
                  type="button"
                  onClick={() => {
                    setOverviewReload((v) => v + 1);
                  }}
                >
                  Thử tải lại
                </Button>
              </div>
            </Card>
          ) : null}

          {overviewState.kind === "loaded" ? (
            <>
              {(BigInt(overviewState.data.summary.overdue_payable_minor ?? "0") > BigInt(0) ||
                (overviewState.data.summary.overdue_entry_count ?? 0) > 0) ? (
                <Alert
                  tone="error"
                  title={`Công nợ quá hạn thanh toán (${overviewState.data.summary.overdue_entry_count ?? 0} khoản)`}
                >
                  <p data-testid="partner-finance-overview-overdue-banner">
                    Hiện có{" "}
                    <strong className="font-mono tabular-nums">
                      {formatAggregatedVndMinor(
                        overviewState.data.summary.overdue_payable_minor ?? "0",
                      )}
                    </strong>{" "}
                    công nợ đã quá hạn thanh toán trên sổ của bạn.{" "}
                    <button
                      type="button"
                      onClick={() => {
                        setTxDueStatus("OVERDUE");
                        setTxPage(1);
                        setActiveTab("transactions");
                      }}
                      className="font-semibold underline"
                    >
                      Xem các khoản quá hạn →
                    </button>
                  </p>
                </Alert>
              ) : null}

              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <PartnerKpiCard
                  label="HRP còn phải trả"
                  value={formatAggregatedVndMinor(
                    overviewState.data.summary.payable_minor,
                  )}
                  hint={`Tổng công nợ phải trả trên ${overviewState.data.summary.sub_ledger_count} sổ`}
                />
                <PartnerKpiCard
                  label="Quá hạn thanh toán"
                  value={formatAggregatedVndMinor(
                    overviewState.data.summary.overdue_payable_minor ?? "0",
                  )}
                  hint={`${overviewState.data.summary.overdue_entry_count ?? 0} khoản đã quá hạn chưa tất toán`}
                />
                <PartnerKpiCard
                  label="Dư ứng theo sổ"
                  value={formatAggregatedVndMinor(
                    overviewState.data.summary.sub_ledger_advance_minor,
                  )}
                  hint="Tổng dư ứng riêng tại các sổ dự án (tách biệt với công nợ)"
                />
                <PartnerKpiCard
                  label="Dư ứng chung chưa phân bổ"
                  value={formatAggregatedVndMinor(
                    overviewState.data.summary.shared_advance_balance_minor,
                  )}
                  hint={`${overviewState.data.summary.shared_advance_movement_count} giao dịch quỹ ứng chung`}
                />
              </div>

              <Card>
                <CardHeader
                  title="Chi tiết theo sổ dự án"
                  description="Số dư phải trả và dư ứng được hiển thị riêng cho từng sổ."
                />
                {!overviewState.data.summary.has_any_ledger ? (
                  <EmptyState
                    title="Chưa có sổ tài chính nào"
                    description={`${partnerLabel} hiện chưa có dữ liệu công nợ hoặc tạm ứng trên hệ thống.`}
                  />
                ) : overviewState.data.sub_ledgers.length === 0 ? (
                  <EmptyState
                    title="Không có sổ phù hợp bộ lọc"
                    description="Thử thay đổi dự án hoặc loại hợp đồng để xem lại các sổ hiện có."
                  />
                ) : (
                  <ResponsiveTableRegion
                    captionId="partner-finance-subledgers-caption"
                    caption="Bảng chi tiết công nợ và tạm ứng theo từng sổ dự án"
                  >
                    <thead className="sticky top-0 z-10 border-b border-border bg-surface-muted text-xs uppercase text-muted">
                      <tr>
                        <th scope="col" className="px-3 py-3">
                          Sổ dự án
                        </th>
                        <th scope="col" className="px-3 py-3">
                          Loại hợp đồng
                        </th>
                        <th scope="col" className="px-3 py-3">
                          Trạng thái số dư
                        </th>
                        <th scope="col" className="px-3 py-3 text-right">
                          HRP phải trả
                        </th>
                        <th scope="col" className="px-3 py-3 text-right">
                          {partnerLabel} dư ứng
                        </th>
                        <th scope="col" className="px-3 py-3 text-right">
                          Bút toán
                        </th>
                        <th scope="col" className="px-3 py-3">
                          Ngày gần nhất
                        </th>
                        <th scope="col" className="px-3 py-3 text-right">
                          Giao dịch
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {overviewState.data.sub_ledgers.map((book) => {
                        const dirMeta = balanceDirectionMeta(
                          book.balance_direction,
                          partnerLabel,
                        );
                        const bookName =
                          book.ledger_scope === "LEGACY_UNALLOCATED"
                            ? "Sổ tổng chưa phân bổ (lịch sử)"
                            : book.project_display_name ??
                              book.project_id ??
                              "Sổ dự án";
                        const hasBookOverdue =
                          BigInt(book.overdue_payable_minor ?? "0") > BigInt(0) ||
                          (book.overdue_entry_count ?? 0) > 0;
                        return (
                          <tr
                            key={book.book_key}
                            className="border-b border-border/70 last:border-0 hover:bg-surface-hover"
                          >
                            <td
                              data-card-header="true"
                              className="px-3 py-3 font-medium"
                            >
                              <div className="flex flex-wrap items-center gap-2">
                                <span>{bookName}</span>
                                {book.ledger_scope === "PROJECT_ACCOUNTANT" &&
                                !book.project_active ? (
                                  <StatusBadge tone="neutral">
                                    Ngừng HĐ
                                  </StatusBadge>
                                ) : null}
                                {hasBookOverdue ? (
                                  <StatusBadge tone="danger">
                                    Quá hạn {formatVndMinor(book.overdue_payable_minor ?? "0")} ({book.overdue_entry_count ?? 0})
                                  </StatusBadge>
                                ) : null}
                              </div>
                            </td>
                            <td data-label="Loại hợp đồng" className="px-3 py-3">
                              <StatusBadge
                                tone={
                                  CONTRACT_TYPE_BADGE_TONES[book.contract_type]
                                }
                              >
                                {CONTRACT_TYPE_LABELS_VI[book.contract_type]}
                              </StatusBadge>
                            </td>
                            <td
                              data-label="Trạng thái số dư"
                              className="px-3 py-3"
                            >
                              <StatusBadge tone={dirMeta.tone} dot>
                                {dirMeta.label}
                              </StatusBadge>
                            </td>
                            <td
                              data-label="HRP phải trả"
                              className="px-3 py-3 text-right font-mono tabular-nums"
                            >
                              {formatVndMinor(book.payable_minor)}
                            </td>
                            <td
                              data-label={`${partnerLabel} dư ứng`}
                              className="px-3 py-3 text-right font-mono tabular-nums"
                            >
                              {formatVndMinor(book.advance_minor)}
                            </td>
                            <td
                              data-label="Bút toán"
                              className="px-3 py-3 text-right font-mono tabular-nums"
                            >
                              {book.entry_count}
                              <span className="block text-[11px] text-muted">
                                {book.has_opening_entry
                                  ? "Đã có đầu kỳ"
                                  : "Chưa có đầu kỳ"}
                              </span>
                            </td>
                            <td
                              data-label="Ngày gần nhất"
                              className="px-3 py-3 font-mono text-xs"
                            >
                              {formatPartnerDateVi(book.latest_effective_date)}
                            </td>
                            <td
                              data-card-actions="true"
                              className="px-3 py-3 text-right"
                            >
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() =>
                                  openBookTransactions(
                                    book.project_id,
                                    book.contract_type,
                                  )
                                }
                              >
                                Xem giao dịch
                              </Button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </ResponsiveTableRegion>
                )}
              </Card>
            </>
          ) : null}
        </div>
      ) : null}

      {/* ---------- Tab 2: Transactions ---------- */}
      {activeTab === "transactions" ? (
        <div role="tabpanel" aria-label="Lịch sử giao dịch" className="space-y-4">
          <Card>
            <CardHeader
              title="Bộ lọc lịch sử giao dịch"
              description={
                txState.kind === "loaded"
                  ? `${txState.data.pagination.total_count} giao dịch phù hợp`
                  : "Tra cứu thanh toán, tạm ứng, cấn trừ, hoàn ứng, phiếu đảo và phát sinh công nợ."
              }
              action={
                txProjectId ||
                txContractType !== "all" ||
                txPeriodFilter.mode !== "all" ||
                txDueStatus !== "all" ||
                txCategory !== "all" ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      setTxFilterError(null);
                      setTxProjectId("");
                      setTxContractType("all");
                      setTxPeriodFilter({ mode: "all" });
                      setTxDueStatus("all");
                      setTxCategory("all");
                      setTxPage(1);
                    }}
                  >
                    Đặt lại
                  </Button>
                ) : null
              }
            />
            <div className="space-y-3">
              <FinancePeriodFilterControls
                periods={availablePeriods}
                selection={txPeriodFilter}
                todayIso={authoritativeToday}
                allowAllOption
                allowMonthOption
                compact
                onChange={(next) => {
                  setTxPeriodFilter(next);
                  setTxPage(1);
                  if (next.mode === "month" && next.month) {
                    const check = validateUiCalendarMonth(next.month);
                    setTxFilterError(check.ok ? null : check.message);
                  } else if (
                    next.mode === "custom" &&
                    next.from_date &&
                    next.to_date &&
                    next.from_date > next.to_date
                  ) {
                    setTxFilterError("Từ ngày phải nhỏ hơn hoặc bằng Đến ngày.");
                  } else {
                    setTxFilterError(null);
                  }
                }}
              />

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <div className="flex min-w-0 flex-col gap-1">
                  <label
                    htmlFor="pf-tx-project"
                    className="text-xs font-medium text-muted"
                  >
                    Dự án
                  </label>
                  <select
                    id="pf-tx-project"
                    value={txProjectId}
                    onChange={(event) => {
                      setTxProjectId(event.target.value);
                      setTxPage(1);
                    }}
                    className={PARTNER_FILTER_CONTROL_CLASS}
                  >
                    <option value="">Tất cả dự án</option>
                    {availableProjects.map((project) => (
                      <option key={project.project_id} value={project.project_id}>
                        {project.display_name}
                        {project.active ? "" : " (Ngừng hoạt động)"}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="flex min-w-0 flex-col gap-1">
                  <label
                    htmlFor="pf-tx-contract"
                    className="text-xs font-medium text-muted"
                  >
                    Loại hợp đồng
                  </label>
                  <select
                    id="pf-tx-contract"
                    value={txContractType}
                    onChange={(event) => {
                      setTxContractType(parseContractFilter(event.target.value));
                      setTxPage(1);
                    }}
                    className={PARTNER_FILTER_CONTROL_CLASS}
                  >
                    {CONTRACT_FILTER_OPTIONS.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="flex min-w-0 flex-col gap-1">
                  <label
                    htmlFor="pf-tx-due-status"
                    className="text-xs font-medium text-muted"
                  >
                    Trạng thái hạn thanh toán
                  </label>
                  <select
                    id="pf-tx-due-status"
                    data-testid="partner-finance-tx-due-status-filter"
                    value={txDueStatus}
                    onChange={(event) => {
                      setTxDueStatus(event.target.value as PartnerFinanceDueStatusFilter);
                      setTxPage(1);
                    }}
                    className={PARTNER_FILTER_CONTROL_CLASS}
                  >
                    {VFIN_UI_DUE_STATUS_FILTERS.map((status) => (
                      <option key={status} value={status}>
                        {DUE_STATUS_FILTER_LABELS_VI[status]}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="flex min-w-0 flex-col gap-1">
                  <label
                    htmlFor="pf-tx-category"
                    className="text-xs font-medium text-muted"
                  >
                    Loại giao dịch
                  </label>
                  <select
                    id="pf-tx-category"
                    value={txCategory}
                    onChange={(event) => {
                      setTxCategory(parseCategoryFilter(event.target.value));
                      setTxPage(1);
                    }}
                    className={PARTNER_FILTER_CONTROL_CLASS}
                  >
                    {TRANSACTION_CATEGORY_OPTIONS.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </div>
            {txFilterError ? (
              <p role="alert" className="mt-3 text-sm text-status-danger-text">
                {txFilterError}
              </p>
            ) : null}
          </Card>

          <Card>
            {txState.kind === "loading" ? (
              <p role="status" className="py-10 text-center text-sm text-muted">
                Đang tải lịch sử giao dịch…
              </p>
            ) : null}

            {txState.kind === "forbidden" ? (
              <ErrorState
                title="Không có quyền xem lịch sử giao dịch"
                detail={txState.message}
              />
            ) : null}

            {txState.kind === "error" ? (
              <div className="space-y-3">
                <ErrorState
                  title="Không tải được lịch sử giao dịch"
                  detail={txState.message}
                />
                <Button
                  type="button"
                  onClick={() => {
                    setTxReload((v) => v + 1);
                  }}
                >
                  Thử tải lại
                </Button>
              </div>
            ) : null}

            {txState.kind === "loaded" ? (
              txState.data.items.length === 0 ? (
                <EmptyState
                  title="Chưa có giao dịch phù hợp"
                  description="Thử thay đổi bộ lọc dự án, tháng hoặc loại giao dịch."
                />
              ) : (
                <>
                  <ResponsiveTableRegion
                    captionId="partner-finance-transactions-caption"
                    caption={`Lịch sử giao dịch tài chính của ${partnerLabel}`}
                  >
                    <thead className="sticky top-0 z-10 border-b border-border bg-surface-muted text-xs uppercase text-muted">
                      <tr>
                        <th scope="col" className="px-3 py-3">
                          Ngày thực hiện giao dịch
                        </th>
                        <th scope="col" className="px-3 py-3">
                          Số phiếu
                        </th>
                        <th scope="col" className="px-3 py-3">
                          Dự án / Phạm vi
                        </th>
                        <th scope="col" className="px-3 py-3">
                          Loại giao dịch
                        </th>
                        <th scope="col" className="px-3 py-3">
                          Hạn phải trả / Còn nợ
                        </th>
                        <th scope="col" className="px-3 py-3 text-right">
                          Số tiền
                        </th>
                        <th scope="col" className="px-3 py-3 text-right">
                          Biến động
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {txState.data.items.map((item) => {
                        const txMeta = describeTransaction(item);
                        const duePresentation =
                          item.due_status || item.due_date
                            ? formatDueStatusPresentation({
                                due_status:
                                  item.due_status ?? (item.due_date ? "NO_DUE_DATE" : null),
                                overdue_days: item.overdue_days,
                                due_date: item.due_date,
                              })
                            : null;
                        return (
                          <tr
                            key={`${item.source_kind}-${item.transaction_id}`}
                            className="border-b border-border/70 last:border-0 hover:bg-surface-hover"
                          >
                            <td
                              data-label="Ngày thực hiện giao dịch"
                              className="px-3 py-3 font-mono text-xs"
                            >
                              {formatPartnerDateVi(item.effective_date)}
                            </td>
                            <td
                              data-card-header="true"
                              className="px-3 py-3 font-mono text-xs font-medium"
                            >
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span>{item.document_no}</span>
                                {item.is_reversed ? (
                                  <StatusBadge tone="neutral">
                                    Đã bị đảo
                                  </StatusBadge>
                                ) : null}
                              </div>
                              {item.reference_document_no ? (
                                <p className="mt-0.5 text-[11px] text-muted">
                                  Tham chiếu: {item.reference_document_no}
                                </p>
                              ) : null}
                              {item.reversed_document_no ? (
                                <p className="mt-0.5 text-[11px] text-muted">
                                  Đảo phiếu {item.reversed_document_no}
                                </p>
                              ) : null}
                            </td>
                            <td
                              data-label="Dự án / Phạm vi"
                              className="px-3 py-3"
                            >
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span>{transactionScopeLabel(item)}</span>
                                {item.contract_type ? (
                                  <StatusBadge
                                    tone={
                                      CONTRACT_TYPE_BADGE_TONES[
                                        item.contract_type
                                      ]
                                    }
                                  >
                                    {
                                      CONTRACT_TYPE_LABELS_VI[
                                        item.contract_type
                                      ]
                                    }
                                  </StatusBadge>
                                ) : null}
                              </div>
                            </td>
                            <td
                              data-label="Loại giao dịch"
                              className="px-3 py-3"
                            >
                              <div className="space-y-0.5">
                                <StatusBadge tone={txMeta.tone}>
                                  {txMeta.label}
                                </StatusBadge>
                                <p className="text-[11px] text-muted">
                                  {txMeta.detail}
                                </p>
                              </div>
                            </td>
                            <td
                              data-label="Hạn phải trả / Còn nợ"
                              className="px-3 py-3 text-xs"
                            >
                              <div className="space-y-1">
                                {item.due_date ? (
                                  <p className="font-mono text-foreground">
                                    Hạn: {formatPartnerDateVi(item.due_date)}
                                  </p>
                                ) : null}
                                {duePresentation ? (
                                  <div>
                                    <StatusBadge tone={duePresentation.tone}>
                                      {duePresentation.label}
                                    </StatusBadge>
                                  </div>
                                ) : null}
                                {item.remaining_payable_minor !== null &&
                                item.remaining_payable_minor !== undefined ? (
                                  <p className="font-mono text-[11px] text-muted tabular-nums">
                                    Còn phải trả:{" "}
                                    <strong className="text-foreground">
                                      {formatVndMinor(item.remaining_payable_minor)}
                                    </strong>
                                  </p>
                                ) : null}
                                {!item.due_date &&
                                !duePresentation &&
                                (item.remaining_payable_minor === null ||
                                  item.remaining_payable_minor === undefined) ? (
                                  <span className="text-muted">—</span>
                                ) : null}
                              </div>
                            </td>
                            <td
                              data-label="Số tiền"
                              className="px-3 py-3 text-right font-mono tabular-nums"
                            >
                              {formatVndMinor(item.amount_minor)}
                            </td>
                            <td
                              data-label="Biến động"
                              className="px-3 py-3 text-right font-mono tabular-nums"
                            >
                              <span>
                                {formatSignedVndDelta(item.balance_delta_minor)}
                              </span>
                              <span className="block text-[11px] text-muted">
                                Sau GD:{" "}
                                {formatVndMinor(item.balance_after_minor)}
                              </span>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </ResponsiveTableRegion>

                  <OffsetPager
                    page={txState.data.pagination.page}
                    pageCount={Math.max(
                      1,
                      txState.data.pagination.total_pages,
                    )}
                    total={txState.data.pagination.total_count}
                    ariaLabel={`Phân trang lịch sử giao dịch ${partnerLabel}`}
                    previousLabel="Trang trước"
                    nextLabel="Trang sau"
                    onPageChange={(nextPage) => {
                      setTxPage(nextPage);
                    }}
                  />
                </>
              )
            ) : null}
          </Card>
        </div>
      ) : null}

      {/* ---------- Tab 3: Monthly / Period Report ---------- */}
      {activeTab === "monthly" ? (
        <div role="tabpanel" aria-label="Báo cáo kỳ" className="space-y-4">
          <Card>
            <CardHeader
              title="Bộ lọc báo cáo theo kỳ"
              description={
                monthlyState.kind === "loaded"
                  ? `Kỳ ${monthlyPeriodSummaryLabel} · ${monthlyState.data.totals.sub_ledger_count} sổ dự án`
                  : "Tổng hợp đầu kỳ, phát sinh, thanh toán, tạm ứng, cấn trừ và cuối kỳ theo từng sổ dự án."
              }
              action={
                monthlyProjectId || monthlyContractType !== "all" ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      setMonthlyProjectId("");
                      setMonthlyContractType("all");
                    }}
                  >
                    Xóa lọc phụ
                  </Button>
                ) : null
              }
            />
            <div className="space-y-3">
              <FinancePeriodFilterControls
                periods={availablePeriods}
                selection={monthlyPeriodFilter}
                todayIso={authoritativeToday}
                allowAllOption={false}
                allowMonthOption
                compact
                onChange={(next) => {
                  setMonthlyPeriodFilter(next);
                  if (next.mode === "month") {
                    const check = validateUiCalendarMonth(next.month);
                    setMonthlyFilterError(check.ok ? null : check.message);
                  } else if (
                    next.mode === "custom" &&
                    (!next.from_date ||
                      !next.to_date ||
                      next.from_date > next.to_date)
                  ) {
                    setMonthlyFilterError("Từ ngày phải nhỏ hơn hoặc bằng Đến ngày.");
                  } else {
                    setMonthlyFilterError(null);
                  }
                }}
              />

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="flex min-w-0 flex-col gap-1">
                  <label
                    htmlFor="pf-monthly-project"
                    className="text-xs font-medium text-muted"
                  >
                    Dự án
                  </label>
                  <select
                    id="pf-monthly-project"
                    value={monthlyProjectId}
                    onChange={(event) => {
                      setMonthlyProjectId(event.target.value);
                    }}
                    className={PARTNER_FILTER_CONTROL_CLASS}
                  >
                    <option value="">Tất cả dự án</option>
                    {availableProjects.map((project) => (
                      <option key={project.project_id} value={project.project_id}>
                        {project.display_name}
                        {project.active ? "" : " (Ngừng hoạt động)"}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="flex min-w-0 flex-col gap-1">
                  <label
                    htmlFor="pf-monthly-contract"
                    className="text-xs font-medium text-muted"
                  >
                    Loại hợp đồng
                  </label>
                  <select
                    id="pf-monthly-contract"
                    value={monthlyContractType}
                    onChange={(event) => {
                      setMonthlyContractType(
                        parseContractFilter(event.target.value),
                      );
                    }}
                    className={PARTNER_FILTER_CONTROL_CLASS}
                  >
                    {CONTRACT_FILTER_OPTIONS.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </div>
            {monthlyFilterError ? (
              <p role="alert" className="mt-3 text-sm text-status-danger-text">
                {monthlyFilterError}
              </p>
            ) : null}
          </Card>

          {monthlyState.kind === "loading" ? (
            <Card>
              <p role="status" className="py-10 text-center text-sm text-muted">
                Đang tổng hợp báo cáo tháng…
              </p>
            </Card>
          ) : null}

          {monthlyState.kind === "forbidden" ? (
            <Card>
              <ErrorState
                title="Không có quyền xem báo cáo tháng"
                detail={monthlyState.message}
              />
            </Card>
          ) : null}

          {monthlyState.kind === "error" ? (
            <Card>
              <div className="space-y-3">
                <ErrorState
                  title="Không tải được báo cáo tháng"
                  detail={monthlyState.message}
                />
                <Button
                  type="button"
                  onClick={() => {
                    setMonthlyReload((v) => v + 1);
                  }}
                >
                  Thử tải lại
                </Button>
              </div>
            </Card>
          ) : null}

          {monthlyState.kind === "loaded" && monthlyTotals ? (
            <>
              {(BigInt(monthlyTotals.overdue_payable_minor ?? "0") > BigInt(0) ||
                (monthlyTotals.overdue_entry_count ?? 0) > 0) ? (
                <Alert
                  tone="error"
                  title={`Công nợ quá hạn trong kỳ (${monthlyTotals.overdue_entry_count ?? 0} khoản)`}
                >
                  <p data-testid="partner-finance-monthly-overdue-banner">
                    Tổng số dư công nợ quá hạn:{" "}
                    <strong className="font-mono tabular-nums">
                      {formatAggregatedVndMinor(
                        monthlyTotals.overdue_payable_minor ?? "0",
                      )}
                    </strong>
                    .
                  </p>
                </Alert>
              ) : null}

              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
                <PartnerKpiCard
                  label="Đầu kỳ phải trả"
                  value={formatAggregatedVndMinor(
                    monthlyTotals.opening_payable_minor,
                  )}
                  hint={
                    hasInMonthOpening
                      ? `Đầu kỳ dư ứng: ${formatAggregatedVndMinor(monthlyTotals.opening_advance_minor)} · Mở trong kỳ: +nợ ${formatAggregatedVndMinor(monthlyTotals.opening_payable_in_month_minor)} / +ứng ${formatAggregatedVndMinor(monthlyTotals.opening_advance_in_month_minor)}`
                      : `Đầu kỳ dư ứng: ${formatAggregatedVndMinor(monthlyTotals.opening_advance_minor)}`
                  }
                />
                <PartnerKpiCard
                  label="Phát sinh trong kỳ"
                  value={formatAggregatedVndMinor(
                    monthlyTotals.obligations_in_month_minor,
                  )}
                  hint="Công nợ, lương & điều chỉnh tăng"
                />
                <PartnerKpiCard
                  label="Thanh toán & Tạm ứng"
                  value={formatAggregatedVndMinor(
                    monthlyTotals.paid_and_advanced_in_month_minor,
                  )}
                  hint={`TT: ${formatAggregatedVndMinor(monthlyTotals.paid_in_month_minor)} · Ứng: ${formatAggregatedVndMinor(monthlyTotals.advanced_in_month_minor)}`}
                />
                <PartnerKpiCard
                  label="Cấn trừ ứng"
                  value={formatAggregatedVndMinor(
                    monthlyTotals.advance_offset_in_month_minor,
                  )}
                  hint="Khấu trừ từ số dư tạm ứng"
                />
                <PartnerKpiCard
                  label="Cuối kỳ phải trả"
                  value={formatAggregatedVndMinor(
                    monthlyTotals.closing_payable_minor,
                  )}
                  hint={`Cuối kỳ dư ứng: ${formatAggregatedVndMinor(monthlyTotals.closing_advance_minor)}${
                    BigInt(monthlyTotals.overdue_payable_minor ?? "0") > BigInt(0)
                      ? ` · Quá hạn: ${formatAggregatedVndMinor(monthlyTotals.overdue_payable_minor ?? "0")}`
                      : ""
                  }`}
                />
              </div>

              <Card>
                <CardHeader
                  title="Chi tiết theo từng sổ dự án"
                  description="Tổng hợp theo tháng tách riêng từng sổ dự án và loại hợp đồng."
                />
                {monthlyState.data.rows.length === 0 ? (
                  <EmptyState
                    title="Chưa có dữ liệu sổ dự án trong tháng"
                    description="Không có sổ nào khớp bộ lọc tháng, dự án hoặc loại hợp đồng."
                  />
                ) : (
                  <ResponsiveTableRegion
                    captionId="partner-finance-monthly-rows-caption"
                    caption="Bảng báo cáo tài chính theo tháng của từng sổ dự án"
                  >
                    <thead className="sticky top-0 z-10 border-b border-border bg-surface-muted text-xs uppercase text-muted">
                      <tr>
                        <th scope="col" className="px-3 py-3">
                          Sổ dự án
                        </th>
                        <th scope="col" className="px-3 py-3">
                          Loại HĐ
                        </th>
                        <th scope="col" className="px-3 py-3 text-right">
                          Đầu kỳ
                        </th>
                        <th scope="col" className="px-3 py-3 text-right">
                          Mở sổ trong tháng
                        </th>
                        <th scope="col" className="px-3 py-3 text-right">
                          Phát sinh
                        </th>
                        <th scope="col" className="px-3 py-3 text-right">
                          Thanh toán
                        </th>
                        <th scope="col" className="px-3 py-3 text-right">
                          Tạm ứng
                        </th>
                        <th scope="col" className="px-3 py-3 text-right">
                          Cấn trừ
                        </th>
                        <th scope="col" className="px-3 py-3 text-right">
                          Cuối kỳ
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {monthlyState.data.rows.map((row) => {
                        const closingMeta = balanceDirectionMeta(
                          row.closing_direction,
                          partnerLabel,
                        );
                        const hasInMonthOpening =
                          row.opening_payable_in_month_minor !== "0" ||
                          row.opening_advance_in_month_minor !== "0";
                        const hasRowOverdue =
                          BigInt(row.overdue_payable_minor ?? "0") > BigInt(0) ||
                          (row.overdue_entry_count ?? 0) > 0;
                        return (
                          <tr
                            key={row.book_key}
                            className="border-b border-border/70 last:border-0 hover:bg-surface-hover"
                          >
                            <td
                              data-card-header="true"
                              className="px-3 py-3 font-medium"
                            >
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span>{row.project_display_name}</span>
                                {!row.project_active ? (
                                  <StatusBadge tone="neutral">
                                    Ngừng HĐ
                                  </StatusBadge>
                                ) : null}
                                {hasRowOverdue ? (
                                  <StatusBadge tone="danger">
                                    Quá hạn {formatVndMinor(row.overdue_payable_minor ?? "0")} ({row.overdue_entry_count ?? 0})
                                  </StatusBadge>
                                ) : null}
                              </div>
                            </td>
                            <td data-label="Loại HĐ" className="px-3 py-3">
                              <StatusBadge
                                tone={
                                  CONTRACT_TYPE_BADGE_TONES[row.contract_type]
                                }
                              >
                                {CONTRACT_TYPE_LABELS_VI[row.contract_type]}
                              </StatusBadge>
                            </td>
                            <td
                              data-label="Đầu kỳ"
                              className="px-3 py-3 text-right font-mono tabular-nums"
                            >
                              {formatVndMinor(row.balance_before_month_minor)}
                            </td>
                            <td
                              data-label="Mở sổ trong tháng"
                              className="px-3 py-3 text-right font-mono text-xs tabular-nums"
                            >
                              {hasInMonthOpening ? (
                                <div className="space-y-0.5">
                                  {row.opening_payable_in_month_minor !== "0" ? (
                                    <p>
                                      +Nợ{" "}
                                      {formatVndMinor(
                                        row.opening_payable_in_month_minor,
                                      )}
                                    </p>
                                  ) : null}
                                  {row.opening_advance_in_month_minor !== "0" ? (
                                    <p>
                                      +Ứng{" "}
                                      {formatVndMinor(
                                        row.opening_advance_in_month_minor,
                                      )}
                                    </p>
                                  ) : null}
                                </div>
                              ) : (
                                "—"
                              )}
                            </td>
                            <td
                              data-label="Phát sinh"
                              className="px-3 py-3 text-right font-mono tabular-nums"
                            >
                              {formatVndMinor(row.obligations_in_month_minor)}
                            </td>
                            <td
                              data-label="Thanh toán"
                              className="px-3 py-3 text-right font-mono tabular-nums"
                            >
                              {formatVndMinor(row.paid_in_month_minor)}
                            </td>
                            <td
                              data-label="Tạm ứng"
                              className="px-3 py-3 text-right font-mono tabular-nums"
                            >
                              {formatVndMinor(row.advanced_in_month_minor)}
                            </td>
                            <td
                              data-label="Cấn trừ"
                              className="px-3 py-3 text-right font-mono tabular-nums"
                            >
                              {formatVndMinor(
                                row.advance_offset_in_month_minor,
                              )}
                            </td>
                            <td
                              data-label="Cuối kỳ"
                              className="px-3 py-3 text-right font-mono tabular-nums"
                            >
                              <div className="flex flex-col items-end gap-1">
                                <span>
                                  {formatVndMinor(row.closing_balance_minor)}
                                </span>
                                <StatusBadge tone={closingMeta.tone}>
                                  {closingMeta.label}
                                </StatusBadge>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </ResponsiveTableRegion>
                )}
              </Card>

              {monthlyState.data.legacy_rows.length > 0 ? (
                <Card>
                  <CardHeader
                    title="Sổ tổng chưa phân bổ (dữ liệu lịch sử)"
                    description="Dữ liệu ghi nhận trước khi tách sổ theo dự án, hiển thị tách biệt và không gộp vào tổng các sổ dự án."
                  />
                  <ResponsiveTableRegion
                    captionId="partner-finance-monthly-legacy-caption"
                    caption="Báo cáo tháng cho sổ tổng chưa phân bổ"
                  >
                    <thead className="sticky top-0 z-10 border-b border-border bg-surface-muted text-xs uppercase text-muted">
                      <tr>
                        <th scope="col" className="px-3 py-3 text-right">
                          Đầu kỳ
                        </th>
                        <th scope="col" className="px-3 py-3 text-right">
                          Phát sinh
                        </th>
                        <th scope="col" className="px-3 py-3 text-right">
                          Thanh toán & Tạm ứng
                        </th>
                        <th scope="col" className="px-3 py-3 text-right">
                          Cuối kỳ
                        </th>
                        <th scope="col" className="px-3 py-3 text-right">
                          Số GD trong tháng
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {monthlyState.data.legacy_rows.map((lrow, idx) => {
                        const closingMeta = balanceDirectionMeta(
                          lrow.closing_direction,
                          partnerLabel,
                        );
                        return (
                          <tr
                            key={idx}
                            className="border-b border-border/70 last:border-0 hover:bg-surface-hover"
                          >
                            <td
                              data-label="Đầu kỳ"
                              className="px-3 py-3 text-right font-mono tabular-nums"
                            >
                              {formatVndMinor(lrow.balance_before_month_minor)}
                            </td>
                            <td
                              data-label="Phát sinh"
                              className="px-3 py-3 text-right font-mono tabular-nums"
                            >
                              {formatVndMinor(lrow.obligations_in_month_minor)}
                            </td>
                            <td
                              data-label="Thanh toán & Tạm ứng"
                              className="px-3 py-3 text-right font-mono tabular-nums"
                            >
                              {formatVndMinor(
                                lrow.paid_and_advanced_in_month_minor,
                              )}
                            </td>
                            <td
                              data-label="Cuối kỳ"
                              className="px-3 py-3 text-right font-mono tabular-nums"
                            >
                              <div className="flex flex-col items-end gap-1">
                                <span>
                                  {formatVndMinor(lrow.closing_balance_minor)}
                                </span>
                                <StatusBadge tone={closingMeta.tone}>
                                  {closingMeta.label}
                                </StatusBadge>
                              </div>
                            </td>
                            <td
                              data-label="Số GD trong tháng"
                              className="px-3 py-3 text-right font-mono tabular-nums"
                            >
                              {lrow.in_month_entry_count}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </ResponsiveTableRegion>
                </Card>
              ) : null}
            </>
          ) : null}
        </div>
      ) : null}
    </PageShell>
  );
}
