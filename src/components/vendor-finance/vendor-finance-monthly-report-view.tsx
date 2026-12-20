"use client";

import { Fragment, useEffect, useId, useMemo, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  AlertTriangle,
  ArrowLeft,
  CalendarRange,
  ChevronDown,
  ChevronUp,
  Download,
  ExternalLink,
  Printer,
  Receipt,
  RefreshCw,
  Settings2,
  X,
} from "lucide-react";

import { Alert } from "@/components/ui/alert";
import { StatusBadge } from "@/components/ui/badge";
import { Button, buttonClasses } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { CatalogFilterCombobox, type CatalogFilterOption } from "@/components/ui/catalog-filter-combobox";
import { CursorLoadMore } from "@/components/ui/cursor-load-more";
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
import { PageHeader, PageShell } from "@/components/ui/page-shell";
import type {
  VendorFinanceActorContextOptionsResponse,
  VendorFinanceContractTypeFilter,
  VendorFinanceEntryProjection,
  VendorFinanceGroupBy,
  VendorFinanceMonthlyReportResponse,
  VendorFinanceMonthlyReportRow,
  VendorFinanceMonthlyTaxStatusFilter,
  VendorFinancePartnerKindFilter,
  VendorFinanceTaxTypeFilter,
} from "@/lib/vendor-finance/vendor-finance-contract";
import {
  buildMonthlyReportExportUrl,
  buildMonthlyReportPageUrlSearch,
  buildMonthlyReportPartnerFilterOptions,
  buildMonthlyReportUrl,
  buildVendorEntriesUrl,
  buildVendorFinanceContextUrl,
  classifyVendorFinanceError,
  computeTotalCostMinor,
  CONTRACT_TYPE_BADGE_TONES,
  CONTRACT_TYPE_FILTER_LABELS_VI,
  CONTRACT_TYPE_LABELS_VI,
  ENTRY_TYPE_LABELS_VI,
  formatAggregatedVndMinor,
  formatPartnerKindLabelVi,
  formatSignedVndDelta,
  formatTaxTypeLabelVi,
  formatVendorBalancePresentation,
  formatVietnamDateLabel,
  formatVndMinor,
  GROUP_BY_LABELS_VI,
  isCanonicalUiProjectId,
  isCanonicalUiVendorId,
  isUsableVendorFinanceExportBlob,
  isUuidString,
  MONTHLY_TAX_STATUS_FILTER_LABELS_VI,
  parseMonthlyReportEnvelope,
  parseVendorEntriesPageEnvelope,
  parseVendorFinanceContextEnvelope,
  PARTNER_KIND_FILTER_LABELS_VI,
  resolveVendorFinanceMonthlyReportExportFilename,
  shouldKeepMonthlyPartnerForKind,
  summarizeMonthlyReportOpeningTotals,
  TAX_TYPE_FILTER_LABELS_VI,
  validateUiCalendarMonth,
  VFIN_UI_CONTRACT_TYPE_FILTERS,
  VFIN_UI_GROUP_BY_OPTIONS,
  VFIN_UI_MONTHLY_TAX_STATUS_FILTERS,
  VFIN_UI_PARTNER_KIND_FILTERS,
  VFIN_UI_REFERENCE_TOTAL_LABEL_VI,
  VFIN_UI_TAX_TYPE_FILTERS,
} from "@/lib/vendor-finance/ui-model";

import {
  FinanceAccountingPeriodManagerDialog,
  FinancePeriodFilterControls,
  type FinancePeriodFilterSelection,
} from "./finance-accounting-periods-controls";
import { VendorFinanceTaxSettlementDialog } from "./vendor-finance-tax-settlement-dialog";

type DrilldownState = {
  loading: boolean;
  loadingMore: boolean;
  error: string | null;
  entries: VendorFinanceEntryProjection[];
  nextCursor: string | null;
  hasMore: boolean;
};

function currentFallbackYearMonth(): string {
  const now = new Date();
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, "0");
  return `${y}-${m}`;
}

function rowDrillKey(row: VendorFinanceMonthlyReportRow): string {
  return `${row.project_id}:${row.accountant_ref}:${row.vendor_id}:${row.contract_type}`;
}

const REPORT_TH_CLASS = `${DATA_TABLE_TH_CLASS} !px-2 !py-2.5 text-[11px] leading-tight align-middle`;
const REPORT_TD_CLASS = `${DATA_TABLE_TD_CLASS} !px-2 !py-2.5 align-middle`;

export function VendorFinanceMonthlyReportView({
  initialCanRecord = false,
  initialCanManageProjectAssignments = false,
}: {
  initialCanRecord?: boolean;
  initialCanReconcile?: boolean;
  initialCanManageProjectAssignments?: boolean;
}) {
  const searchParams = useSearchParams();
  const projectSelectId = useId();
  const accountantSelectId = useId();
  const vendorSelectId = useId();
  const contractTypeSelectId = useId();
  const partnerKindSelectId = useId();
  const taxTypeSelectId = useId();
  const taxStatusSelectId = useId();

  const initialPeriodModeParam =
    searchParams.get("period_mode") ?? searchParams.get("periodMode") ?? "";
  const initialMonthParam = searchParams.get("month") ?? "";
  const initialPeriodIdParam = searchParams.get("period_id") ?? searchParams.get("periodId") ?? "";
  const initialFromDateParam = searchParams.get("from_date") ?? searchParams.get("fromDate") ?? "";
  const initialToDateParam = searchParams.get("to_date") ?? searchParams.get("toDate") ?? "";
  const initialProjectParam = searchParams.get("projectId") ?? searchParams.get("project_id") ?? "";
  const initialAccountantParam =
    searchParams.get("accountantRef") ?? searchParams.get("accountant_ref") ?? "";
  const initialVendorParam =
    searchParams.get("partnerId") ??
    searchParams.get("partner_id") ??
    searchParams.get("vendorId") ??
    searchParams.get("vendor_id") ??
    "";
  const initialContractTypeParam =
    searchParams.get("contractType") ?? searchParams.get("contract_type") ?? "";
  const initialPartnerKindParam =
    searchParams.get("partnerKind") ?? searchParams.get("partner_kind") ?? "";
  const initialTaxTypeParam = searchParams.get("taxType") ?? searchParams.get("tax_type") ?? "";
  const initialTaxStatusParam =
    searchParams.get("taxStatus") ?? searchParams.get("tax_status") ?? "";
  const initialGroupByParam = searchParams.get("groupBy") ?? searchParams.get("group_by") ?? "";
  const initialIncludeTaxParam =
    searchParams.get("includeTax") ?? searchParams.get("include_tax") ?? "";

  const [periodFilter, setPeriodFilter] = useState<FinancePeriodFilterSelection>(() => {
    if (initialPeriodModeParam === "all") {
      return { mode: "all" };
    }
    if (isUuidString(initialPeriodIdParam)) {
      return { mode: "period", period_id: initialPeriodIdParam.toLowerCase() };
    }
    if (
      /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(initialFromDateParam) &&
      /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(initialToDateParam)
    ) {
      return { mode: "custom", from_date: initialFromDateParam, to_date: initialToDateParam };
    }
    const check = validateUiCalendarMonth(initialMonthParam);
    return { mode: "month", month: check.ok ? check.month : "" };
  });
  const [projectFilter, setProjectFilter] = useState<string>(() =>
    isCanonicalUiProjectId(initialProjectParam) ? initialProjectParam : "",
  );
  const [accountantFilter, setAccountantFilter] = useState<string>(() =>
    isUuidString(initialAccountantParam) ? initialAccountantParam.toLowerCase() : "",
  );
  const [vendorFilter, setVendorFilter] = useState<string>(() =>
    isCanonicalUiVendorId(initialVendorParam) ? initialVendorParam : "",
  );
  const [partnerKindFilter, setPartnerKindFilter] = useState<VendorFinancePartnerKindFilter>(
    () =>
      (VFIN_UI_PARTNER_KIND_FILTERS as readonly string[]).includes(initialPartnerKindParam)
        ? (initialPartnerKindParam as VendorFinancePartnerKindFilter)
        : "ALL",
  );
  const [taxTypeFilter, setTaxTypeFilter] = useState<VendorFinanceTaxTypeFilter>(() =>
    (VFIN_UI_TAX_TYPE_FILTERS as readonly string[]).includes(initialTaxTypeParam)
      ? (initialTaxTypeParam as VendorFinanceTaxTypeFilter)
      : "all",
  );
  const [taxStatusFilter, setTaxStatusFilter] = useState<VendorFinanceMonthlyTaxStatusFilter>(() =>
    (VFIN_UI_MONTHLY_TAX_STATUS_FILTERS as readonly string[]).includes(initialTaxStatusParam)
      ? (initialTaxStatusParam as VendorFinanceMonthlyTaxStatusFilter)
      : "all",
  );
  const [includeTax, setIncludeTax] = useState<boolean>(
    () => initialIncludeTaxParam !== "0" && initialIncludeTaxParam !== "false",
  );
  const [taxSettlementOpen, setTaxSettlementOpen] = useState(false);
  const [contractTypeFilter, setContractTypeFilter] = useState<VendorFinanceContractTypeFilter>(
    () =>
      (VFIN_UI_CONTRACT_TYPE_FILTERS as readonly string[]).includes(initialContractTypeParam)
        ? (initialContractTypeParam as VendorFinanceContractTypeFilter)
        : "all",
  );
  const [groupBy, setGroupBy] = useState<VendorFinanceGroupBy>(() =>
    (VFIN_UI_GROUP_BY_OPTIONS as readonly string[]).includes(initialGroupByParam)
      ? (initialGroupByParam as VendorFinanceGroupBy)
      : "project",
  );
  const [reloadNonce, setReloadNonce] = useState(0);
  const [periodManagerOpen, setPeriodManagerOpen] = useState(false);

  const [contextData, setContextData] =
    useState<VendorFinanceActorContextOptionsResponse | null>(null);
  const [reportData, setReportData] = useState<VendorFinanceMonthlyReportResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportBanner, setExportBanner] = useState<{
    tone: "success" | "error";
    message: string;
  } | null>(null);

  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const [drilldowns, setDrilldowns] = useState<Record<string, DrilldownState>>({});

  // 1. Load context options & resolve authoritative default month
  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();

    async function loadContext() {
      await Promise.resolve();
      if (cancelled) return;
      try {
        const res = await fetch(buildVendorFinanceContextUrl(), {
          method: "GET",
          signal: controller.signal,
          cache: "no-store",
        });
        const json: unknown = await res.json().catch(() => null);
        if (cancelled) return;
        const parsed = parseVendorFinanceContextEnvelope(json);
        if (parsed) {
          setContextData(parsed);
          setPeriodFilter((prev) =>
            prev.mode === "month" && !prev.month
              ? { mode: "month", month: parsed.authorization_date.slice(0, 7) }
              : prev,
          );
          return;
        }
      } catch {
        if (cancelled) return;
      }
      setPeriodFilter((prev) =>
        prev.mode === "month" && !prev.month
          ? { mode: "month", month: currentFallbackYearMonth() }
          : prev,
      );
    }

    void loadContext();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [reloadNonce]);

  // 1b. Keep /finance/reports URL query synchronized for clean reload persistence
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (periodFilter.mode === "month" && !periodFilter.month) return;
    const nextSearch = buildMonthlyReportPageUrlSearch({
      periodMode: periodFilter.mode,
      month: periodFilter.mode === "month" ? periodFilter.month : undefined,
      period_id: periodFilter.mode === "period" ? periodFilter.period_id : undefined,
      from_date: periodFilter.mode === "custom" ? periodFilter.from_date : undefined,
      to_date: periodFilter.mode === "custom" ? periodFilter.to_date : undefined,
      project_id: projectFilter,
      accountant_ref: accountantFilter,
      partner_id: vendorFilter,
      partner_kind: partnerKindFilter,
      tax_type: taxTypeFilter,
      tax_status: taxStatusFilter,
      contract_type: contractTypeFilter,
      group_by: groupBy,
      include_tax: includeTax,
    });
    const nextRelativeUrl = window.location.pathname + (nextSearch ? `?${nextSearch}` : "");
    const currentRelativeUrl = window.location.pathname + window.location.search;
    if (nextRelativeUrl !== currentRelativeUrl) {
      window.history.replaceState(window.history.state ?? null, "", nextRelativeUrl);
    }
  }, [
    periodFilter,
    projectFilter,
    accountantFilter,
    vendorFilter,
    partnerKindFilter,
    taxTypeFilter,
    taxStatusFilter,
    contractTypeFilter,
    groupBy,
    includeTax,
  ]);

  // 2. Load Monthly / Period Debt Report
  useEffect(() => {
    if (periodFilter.mode === "month" && !periodFilter.month) return;
    const monthCheck =
      periodFilter.mode === "month"
        ? validateUiCalendarMonth(periodFilter.month)
        : ({ ok: true, month: "" } as const);
    let cancelled = false;
    const controller = new AbortController();

    async function fetchReport() {
      await Promise.resolve();
      if (cancelled) return;

      if (!monthCheck.ok) {
        setErrorMsg(monthCheck.message);
        setLoading(false);
        return;
      }
      if (
        periodFilter.mode === "custom" &&
        (!periodFilter.from_date ||
          !periodFilter.to_date ||
          periodFilter.from_date > periodFilter.to_date)
      ) {
        setErrorMsg("Khoảng ngày tùy chỉnh không hợp lệ (Từ ngày phải nhỏ hơn hoặc bằng Đến ngày).");
        setLoading(false);
        return;
      }

      setLoading(true);
      setErrorMsg(null);
      setExpandedKey(null);
      setDrilldowns({});

      try {
        const url = buildMonthlyReportUrl({
          period_mode: periodFilter.mode === "all" ? "all" : null,
          month: periodFilter.mode === "month" ? monthCheck.month : null,
          period_id: periodFilter.mode === "period" ? periodFilter.period_id : null,
          from_date: periodFilter.mode === "custom" ? periodFilter.from_date : null,
          to_date: periodFilter.mode === "custom" ? periodFilter.to_date : null,
          project_id: projectFilter || null,
          accountant_ref: accountantFilter || null,
          partner_id: vendorFilter || null,
          partner_kind: partnerKindFilter,
          tax_type: taxTypeFilter,
          tax_status: taxStatusFilter,
          contract_type: contractTypeFilter,
          group_by: groupBy,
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
          setErrorMsg(classified.message);
          setLoading(false);
          return;
        }

        const parsed = parseMonthlyReportEnvelope(json);
        if (!parsed) {
          setErrorMsg("Dữ liệu báo cáo công nợ tháng từ máy chủ không đúng chuẩn hợp đồng.");
          setLoading(false);
          return;
        }

        setReportData(parsed);
        setLoading(false);
      } catch (err) {
        if (cancelled || (err instanceof DOMException && err.name === "AbortError")) {
          return;
        }
        setErrorMsg("Không thể tải báo cáo công nợ tháng do lỗi kết nối mạng.");
        setLoading(false);
      }
    }

    void fetchReport();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [
    periodFilter,
    projectFilter,
    accountantFilter,
    vendorFilter,
    partnerKindFilter,
    taxTypeFilter,
    taxStatusFilter,
    contractTypeFilter,
    groupBy,
    reloadNonce,
  ]);

  const toggleRowDrilldown = async (row: VendorFinanceMonthlyReportRow) => {
    if (!reportData) return;
    const key = rowDrillKey(row);
    if (expandedKey === key) {
      setExpandedKey(null);
      return;
    }
    setExpandedKey(key);
    if (drilldowns[key] && !drilldowns[key]!.error) {
      return;
    }

    setDrilldowns((prev) => ({
      ...prev,
      [key]: {
        loading: true,
        loadingMore: false,
        error: null,
        entries: [],
        nextCursor: null,
        hasMore: false,
      },
    }));

    try {
      const targetPartnerId = row.partner_id ?? row.vendor_id;
      const targetPartnerKind = row.partner_kind ?? "VENDOR";
      const url = buildVendorEntriesUrl(targetPartnerId, {
        partner_kind: targetPartnerKind,
        ledger_scope: "PROJECT_ACCOUNTANT",
        project_id: row.project_id,
        accountant_ref: row.accountant_ref,
        contract_type: row.contract_type,
        month: reportData.filters.month,
        period_id: reportData.filters.period_id ?? null,
        from_date: reportData.filters.from_date ?? null,
        to_date: reportData.filters.to_date ?? null,
        page_size: 20,
      });
      const res = await fetch(url, { method: "GET", cache: "no-store" });
      const json: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        const classified = classifyVendorFinanceError(json, res.status);
        setDrilldowns((prev) => ({
          ...prev,
          [key]: {
            loading: false,
            loadingMore: false,
            error: classified.message,
            entries: [],
            nextCursor: null,
            hasMore: false,
          },
        }));
        return;
      }

      const parsed = parseVendorEntriesPageEnvelope(json);
      if (!parsed) {
        setDrilldowns((prev) => ({
          ...prev,
          [key]: {
            loading: false,
            loadingMore: false,
            error: "Dữ liệu chi tiết giao dịch trong tháng không hợp lệ.",
            entries: [],
            nextCursor: null,
            hasMore: false,
          },
        }));
        return;
      }

      setDrilldowns((prev) => ({
        ...prev,
        [key]: {
          loading: false,
          loadingMore: false,
          error: null,
          entries: [...parsed.entries],
          nextCursor: parsed.next_cursor,
          hasMore: parsed.has_more,
        },
      }));
    } catch {
      setDrilldowns((prev) => ({
        ...prev,
        [key]: {
          loading: false,
          loadingMore: false,
          error: "Không thể tải lịch sử giao dịch trong tháng do lỗi kết nối mạng.",
          entries: [],
          nextCursor: null,
          hasMore: false,
        },
      }));
    }
  };

  const loadMoreDrilldown = async (row: VendorFinanceMonthlyReportRow) => {
    if (!reportData) return;
    const key = rowDrillKey(row);
    const current = drilldowns[key];
    if (!current || !current.nextCursor || current.loadingMore) return;

    setDrilldowns((prev) => ({
      ...prev,
      [key]: { ...current, loadingMore: true, error: null },
    }));

    try {
      const targetPartnerId = row.partner_id ?? row.vendor_id;
      const targetPartnerKind = row.partner_kind ?? "VENDOR";
      const url = buildVendorEntriesUrl(targetPartnerId, {
        partner_kind: targetPartnerKind,
        cursor: current.nextCursor,
        ledger_scope: "PROJECT_ACCOUNTANT",
        project_id: row.project_id,
        accountant_ref: row.accountant_ref,
        contract_type: row.contract_type,
        month: reportData.filters.month,
        period_id: reportData.filters.period_id ?? null,
        from_date: reportData.filters.from_date ?? null,
        to_date: reportData.filters.to_date ?? null,
        page_size: 20,
      });
      const res = await fetch(url, { method: "GET", cache: "no-store" });
      const json: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        const classified = classifyVendorFinanceError(json, res.status);
        setDrilldowns((prev) => ({
          ...prev,
          [key]: { ...current, loadingMore: false, error: classified.message },
        }));
        return;
      }
      const parsed = parseVendorEntriesPageEnvelope(json);
      if (!parsed) {
        setDrilldowns((prev) => ({
          ...prev,
          [key]: {
            ...current,
            loadingMore: false,
            error: "Phản hồi tải thêm giao dịch trong tháng không hợp lệ.",
          },
        }));
        return;
      }
      setDrilldowns((prev) => {
        const seen = new Set(current.entries.map((e) => e.entry_id));
        const merged = [...current.entries];
        for (const e of parsed.entries) {
          if (!seen.has(e.entry_id)) merged.push(e);
        }
        return {
          ...prev,
          [key]: {
            loading: false,
            loadingMore: false,
            error: null,
            entries: merged,
            nextCursor: parsed.next_cursor,
            hasMore: parsed.has_more,
          },
        };
      });
    } catch {
      setDrilldowns((prev) => ({
        ...prev,
        [key]: {
          ...current,
          loadingMore: false,
          error: "Mất kết nối mạng khi tải thêm giao dịch.",
        },
      }));
    }
  };

  // Partner options (Vendor + CTV) come from visible authority scope.
  const partnerOptions = useMemo(
    () => buildMonthlyReportPartnerFilterOptions(contextData, partnerKindFilter),
    [contextData, partnerKindFilter],
  );

  const canRecord = Boolean(
    reportData?.allowed_actions.can_record ??
      contextData?.allowed_actions.can_record ??
      initialCanRecord,
  );
  const canManage = reportData
    ? reportData.allowed_actions.can_manage_project_assignments
    : initialCanManageProjectAssignments;
  const canManagePeriods = Boolean(
    reportData?.allowed_actions.can_manage_periods ??
      contextData?.allowed_actions.can_manage_periods ??
      canManage,
  );
  const totals = reportData?.totals ?? null;
  const openingTotals = reportData
    ? summarizeMonthlyReportOpeningTotals(reportData.rows)
    : null;
  const periodDisplayLabel = reportData
    ? reportData.filters.period_mode === "all"
      ? "Tất cả các kỳ (Lũy kế)"
      : reportData.period?.label
        ? `${reportData.period.label} (${formatVietnamDateLabel(reportData.period.start_date)} – ${formatVietnamDateLabel(reportData.period.end_date)})`
        : reportData.filters.month
          ? `tháng ${reportData.filters.month}`
          : reportData.filters.from_date && reportData.filters.to_date
            ? `${formatVietnamDateLabel(reportData.filters.from_date)} – ${formatVietnamDateLabel(reportData.filters.to_date)}`
            : "kỳ đã chọn"
    : "kỳ đã chọn";
  const projectFilterOptions = useMemo<CatalogFilterOption[]>(
    () =>
      (contextData?.projects ?? []).map((proj) => ({
        id: proj.project_id,
        label: proj.display_name,
        keywords: proj.project_id,
      })),
    [contextData?.projects],
  );

  const hasSecondaryFilters =
    projectFilter !== "" ||
    accountantFilter !== "" ||
    vendorFilter !== "" ||
    partnerKindFilter !== "ALL" ||
    taxTypeFilter !== "all" ||
    taxStatusFilter !== "all" ||
    contractTypeFilter !== "all";

  const handleExportExcel = async () => {
    if (exporting || !reportData) return;
    setExporting(true);
    setExportBanner(null);

    try {
      const exportUrl = buildMonthlyReportExportUrl({
        period_mode: reportData.filters.period_mode ?? (periodFilter.mode === "all" ? "all" : null),
        month: reportData.filters.month,
        period_id: reportData.filters.period_id ?? null,
        from_date: reportData.filters.from_date ?? null,
        to_date: reportData.filters.to_date ?? null,
        project_id: reportData.filters.project_id,
        accountant_ref: reportData.filters.accountant_ref,
        partner_id: reportData.filters.partner_id ?? reportData.filters.vendor_id,
        vendor_id: reportData.filters.vendor_id,
        partner_kind: reportData.filters.partner_kind ?? partnerKindFilter,
        tax_type: reportData.filters.tax_type ?? taxTypeFilter,
        tax_status: reportData.filters.tax_status ?? taxStatusFilter,
        contract_type: reportData.filters.contract_type,
        group_by: reportData.filters.group_by ?? groupBy,
        include_tax: includeTax,
      });

      const res = await fetch(exportUrl, {
        method: "GET",
        cache: "no-store",
      });

      if (!res.ok) {
        const json: unknown = await res.json().catch(() => null);
        const classified = classifyVendorFinanceError(json, res.status);
        setExportBanner({ tone: "error", message: classified.message });
        return;
      }

      const contentType = res.headers.get("content-type");
      const blob = await res.blob();
      const usable = await isUsableVendorFinanceExportBlob(blob, contentType);
      if (!usable) {
        setExportBanner({
          tone: "error",
          message:
            "Tệp Excel trả về không hợp lệ hoặc bị hỏng. Không có tệp nào được tải xuống; vui lòng thử lại.",
        });
        return;
      }

      const filename = resolveVendorFinanceMonthlyReportExportFilename(
        res.headers.get("content-disposition"),
        reportData.filters.month,
      );
      const objectUrl = URL.createObjectURL(blob);
      try {
        const link = document.createElement("a");
        link.href = objectUrl;
        link.download = filename;
        link.rel = "noopener";
        document.body.appendChild(link);
        link.click();
        link.remove();
      } finally {
        URL.revokeObjectURL(objectUrl);
      }

      setExportBanner({
        tone: "success",
        message: `Đã xuất tệp Excel "${filename}" theo báo cáo công nợ ${periodDisplayLabel}.`,
      });
    } catch {
      setExportBanner({
        tone: "error",
        message: "Không thể xuất báo cáo công nợ tháng Excel do lỗi kết nối mạng. Vui lòng thử lại.",
      });
    } finally {
      setExporting(false);
    }
  };

  return (
    <PageShell dataTestId="vfin-monthly-report-page">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Link
          href="/finance/vendors"
          className="inline-flex min-h-11 sm:min-h-8 items-center gap-1.5 text-xs font-medium text-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 rounded"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden />
          Quay về danh sách Công nợ & Tạm ứng Vendor / CTV
        </Link>
        {canManage ? (
          <Link
            href="/finance/project-assignments"
            className={buttonClasses({ variant: "ghost", size: "sm" })}
          >
            <Settings2 className="h-3.5 w-3.5" aria-hidden />
            Phân công kế toán dự án & vai trò
          </Link>
        ) : null}
      </div>

      <PageHeader
        title="Báo cáo công nợ Vendor / CTV theo Kỳ & Dự án"
        actions={
          <>
            <Button
              variant="secondary"
              data-testid="vfin-report-open-tax-settlement-btn"
              onClick={() => setTaxSettlementOpen(true)}
            >
              <Receipt className="h-4 w-4" aria-hidden />
              {canRecord ? "Quản lý nộp / TT Thuế" : "Sổ đối chiếu Thuế"}
            </Button>
            {canManagePeriods ? (
              <Button
                variant="secondary"
                data-testid="vfin-report-manage-periods-btn"
                onClick={() => setPeriodManagerOpen(true)}
              >
                <CalendarRange className="h-4 w-4" aria-hidden />
                Quản lý kỳ công nợ
              </Button>
            ) : null}
            <Button
              variant="secondary"
              disabled={loading}
              onClick={() => setReloadNonce((n) => n + 1)}
            >
              <RefreshCw className="h-4 w-4" aria-hidden />
              Làm mới báo cáo
            </Button>
            <Button
              variant="secondary"
              data-testid="vfin-monthly-export-excel-btn"
              disabled={loading || exporting || !reportData}
              loading={exporting}
              onClick={() => void handleExportExcel()}
            >
              <Download className="h-4 w-4" aria-hidden />
              {exporting ? "Đang xuất Excel…" : "Xuất Excel"}
            </Button>
          </>
        }
      />

      {exportBanner ? (
        <div data-testid="vfin-monthly-export-feedback-banner">
          <Alert
            tone={exportBanner.tone === "error" ? "error" : "info"}
            role={exportBanner.tone === "error" ? "alert" : "status"}
            title={
              exportBanner.tone === "error"
                ? "Không thể xuất báo cáo công nợ tháng Excel"
                : "Xuất báo cáo công nợ tháng Excel thành công"
            }
          >
            <p>{exportBanner.message}</p>
          </Alert>
        </div>
      ) : null}

      {/* Non-Netted Monthly KPI Summary */}
      <section
        aria-label="Chỉ số tổng tham khảo công nợ tháng theo phạm vi lọc (không thay thế số dư riêng từng sổ)"
        className="grid grid-cols-1 items-stretch gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 xl:grid-rows-[auto_auto_1fr]"
        data-testid="vfin-monthly-kpis"
      >
        <Card className="grid h-full min-w-0 grid-rows-[auto_auto_1fr] gap-y-1.5 p-3.5 xl:row-span-3 xl:grid-rows-subgrid">
          <p className="text-xs font-medium leading-snug text-muted">
            Phải trả đầu kỳ
          </p>
          <p
            data-testid="vfin-monthly-kpi-opening-payable"
            className="break-words font-mono text-lg font-semibold leading-tight tracking-tight tabular-nums text-foreground"
          >
            {openingTotals ? formatAggregatedVndMinor(openingTotals.opening_payable_minor) : "—"}
          </p>
          <div className="space-y-1 text-xs leading-snug text-muted">
            <p>Đã tính mở sổ trong tháng</p>
            <p
              data-testid="vfin-monthly-kpi-opening-advance"
              className="break-words font-mono tabular-nums"
            >
              Dư ứng:{" "}
              {openingTotals ? formatAggregatedVndMinor(openingTotals.opening_advance_minor) : "—"}
            </p>
            {openingTotals?.has_in_month_opening ? (
              <div
                data-testid="vfin-monthly-kpi-opening-in-month"
                className="space-y-0.5 border-t border-border/60 pt-1 text-[11px] leading-snug text-muted"
              >
                <p className="font-medium text-muted">Trong đó mở sổ trong tháng:</p>
                <p className="break-words font-mono tabular-nums">
                  Mở nợ: {formatAggregatedVndMinor(openingTotals.opening_payable_in_month_minor)}
                </p>
                <p className="break-words font-mono tabular-nums">
                  Mở ứng: {formatAggregatedVndMinor(openingTotals.opening_advance_in_month_minor)}
                </p>
              </div>
            ) : null}
          </div>
        </Card>

        <Card className="grid h-full min-w-0 grid-rows-[auto_auto_1fr] gap-y-1.5 p-3.5 xl:row-span-3 xl:grid-rows-subgrid">
          <p className="text-xs font-medium leading-snug text-muted">
            Tổng phải trả phát sinh trong tháng
          </p>
          <p
            data-testid="vfin-monthly-kpi-obligations"
            className="break-words font-mono text-lg font-semibold leading-tight tracking-tight tabular-nums text-foreground"
          >
            {totals ? formatVndMinor(totals.obligations_in_month_minor) : "—"}
          </p>
          <p className="text-xs leading-snug text-muted">Công nợ, lương & điều chỉnh tăng (+)</p>
        </Card>

        <Card className="grid h-full min-w-0 grid-rows-[auto_auto_1fr] gap-y-1.5 p-3.5 xl:row-span-3 xl:grid-rows-subgrid">
          <p className="text-xs font-medium leading-snug text-muted">
            Đã thanh toán & tạm ứng trong tháng
          </p>
          <p
            data-testid="vfin-monthly-kpi-paid-advanced"
            className="break-words font-mono text-lg font-semibold leading-tight tracking-tight tabular-nums text-foreground"
          >
            {totals ? formatVndMinor(totals.paid_and_advanced_in_month_minor) : "—"}
          </p>
          <div className="space-y-0.5 text-xs leading-snug text-muted">
            {totals ? (
              <>
                <p className="break-words font-mono tabular-nums">
                  TT: {formatVndMinor(totals.paid_in_month_minor)}
                </p>
                <p className="break-words font-mono tabular-nums">
                  Ứng: {formatVndMinor(totals.advanced_in_month_minor)}
                </p>
              </>
            ) : (
              <p>Đang tải…</p>
            )}
          </div>
        </Card>

        <Card className="grid h-full min-w-0 grid-rows-[auto_auto_1fr] gap-y-1.5 p-3.5 xl:row-span-3 xl:grid-rows-subgrid">
          <p className="text-xs font-medium leading-snug text-muted">
            Khấu trừ ứng trong tháng
          </p>
          <p
            data-testid="vfin-monthly-kpi-advance-offset"
            className="break-words font-mono text-lg font-semibold leading-tight tracking-tight tabular-nums text-foreground"
          >
            {totals ? formatVndMinor(totals.advance_offset_in_month_minor) : "—"}
          </p>
          <p className="text-xs leading-snug text-muted">Khấu trừ từ số dư ứng (-)</p>
        </Card>

        <Card className="grid h-full min-w-0 grid-rows-[auto_auto_1fr] gap-y-1.5 p-3.5 xl:row-span-3 xl:grid-rows-subgrid">
          <p className="text-xs font-medium leading-snug text-muted">Còn nợ cuối kỳ</p>
          <p
            data-testid="vfin-monthly-kpi-closing-payable"
            className="break-words font-mono text-lg font-semibold leading-tight tracking-tight tabular-nums text-foreground"
          >
            {totals ? formatVndMinor(totals.closing_payable_minor) : "—"}
          </p>
          <div className="space-y-0.5 text-xs leading-snug text-muted">
            <p>Số dư cuối tháng</p>
            <p
              data-testid="vfin-monthly-kpi-closing-advance"
              className="break-words font-mono tabular-nums"
            >
              Dư ứng DA: {totals ? formatVndMinor(totals.closing_advance_minor) : "—"}
            </p>
            {totals?.shared_advance_closing_minor !== undefined ? (
              <p
                data-testid="vfin-monthly-kpi-shared-advance"
                className="break-words font-mono tabular-nums"
              >
                Ứng dùng chung: {formatVndMinor(totals.shared_advance_closing_minor)}
              </p>
            ) : null}
            {totals &&
            (BigInt(totals.overdue_payable_minor ?? "0") > BigInt(0) ||
              (totals.overdue_entry_count ?? 0) > 0) ? (
              <p
                data-testid="vfin-monthly-kpi-overdue"
                className="break-words font-mono font-semibold text-danger tabular-nums"
              >
                Quá hạn: {formatVndMinor(totals.overdue_payable_minor ?? "0")} (
                {totals.overdue_entry_count ?? 0} khoản)
              </p>
            ) : null}
          </div>
        </Card>
      </section>

      {/* BoD Total Cost & Tax Backlog KPI Strip (Separate section preserving vfin-monthly-kpis guard) */}
      <section
        aria-label="Tổng chi phí và tồn đọng thuế VAT / TNCN theo phạm vi báo cáo"
        className="grid grid-cols-1 items-stretch gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5"
        data-testid="vfin-monthly-tax-kpis"
      >
        <Card className="space-y-1.5 border-primary/25 bg-surface p-3.5">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-medium leading-snug text-muted">
              Tổng chi phí kỳ ({includeTax ? "Có thuế" : "Chưa thuế"})
            </p>
            <label className="inline-flex cursor-pointer select-none items-center gap-1 rounded border border-border bg-surface-muted px-1.5 py-0.5 text-[11px] font-medium text-foreground">
              <input
                type="checkbox"
                data-testid="vfin-report-include-tax-checkbox"
                checked={includeTax}
                onChange={(e) => setIncludeTax(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-border text-primary focus-visible:ring-2 focus-visible:ring-ring/40"
              />
              <span>Tính thuế</span>
            </label>
          </div>
          <p
            data-testid="vfin-monthly-kpi-total-cost"
            className="break-words font-mono text-lg font-semibold leading-tight tracking-tight tabular-nums text-foreground"
          >
            {totals
              ? formatAggregatedVndMinor(
                  computeTotalCostMinor(
                    totals.obligations_in_month_minor,
                    totals.tax_in_month_minor,
                    includeTax,
                  ),
                )
              : "—"}
          </p>
          <p className="text-xs leading-snug text-muted">
            {includeTax ? "Chi phí gốc phát sinh + Tiền thuế kỳ" : "Chỉ tính chi phí gốc đối tác"}
          </p>
        </Card>

        <Card className="space-y-1.5 p-3.5">
          <p className="text-xs font-medium leading-snug text-muted">Thuế phát sinh trong kỳ</p>
          <p
            data-testid="vfin-monthly-kpi-tax-in-month"
            className="break-words font-mono text-lg font-semibold leading-tight tracking-tight tabular-nums text-foreground"
          >
            {totals ? formatVndMinor(totals.tax_in_month_minor ?? "0") : "—"}
          </p>
          <div className="space-y-0.5 text-xs leading-snug text-muted font-mono tabular-nums">
            <p>VAT: {totals ? formatVndMinor(totals.vat_tax_in_month_minor ?? "0") : "—"}</p>
            <p>TNCN: {totals ? formatVndMinor(totals.tncn_tax_in_month_minor ?? "0") : "—"}</p>
          </div>
        </Card>

        <Card className="space-y-1.5 p-3.5">
          <p className="text-xs font-medium leading-snug text-muted">Thuế đã TT / nộp trong kỳ</p>
          <p
            data-testid="vfin-monthly-kpi-tax-paid"
            className="break-words font-mono text-lg font-semibold leading-tight tracking-tight tabular-nums text-emerald-700 dark:text-emerald-300"
          >
            {totals ? formatVndMinor(totals.tax_paid_in_month_minor ?? "0") : "—"}
          </p>
          <div className="space-y-0.5 text-xs leading-snug text-muted font-mono tabular-nums">
            <p>VAT trả ĐT: {totals ? formatVndMinor(totals.vat_tax_paid_in_month_minor ?? "0") : "—"}</p>
            <p>TNCN nộp NN: {totals ? formatVndMinor(totals.tncn_tax_paid_in_month_minor ?? "0") : "—"}</p>
          </div>
        </Card>

        <Card className="space-y-1.5 p-3.5">
          <p className="text-xs font-medium leading-snug text-muted">VAT chưa trả Đối tác cuối kỳ</p>
          <p
            data-testid="vfin-monthly-kpi-unpaid-vat"
            className="break-words font-mono text-lg font-semibold leading-tight tracking-tight tabular-nums text-amber-700 dark:text-amber-300"
          >
            {totals ? formatVndMinor(totals.closing_unpaid_vat_minor ?? "0") : "—"}
          </p>
          <p className="text-xs leading-snug text-muted">Thuế VAT xuất HĐ trả cho Vendor / CTV</p>
        </Card>

        <Card className="space-y-1.5 p-3.5">
          <p className="text-xs font-medium leading-snug text-muted">TNCN chưa nộp Nhà nước cuối kỳ</p>
          <p
            data-testid="vfin-monthly-kpi-unpaid-tncn"
            className="break-words font-mono text-lg font-semibold leading-tight tracking-tight tabular-nums text-amber-700 dark:text-amber-300"
          >
            {totals ? formatVndMinor(totals.closing_unpaid_tncn_minor ?? "0") : "—"}
          </p>
          <p
            data-testid="vfin-monthly-kpi-unpaid-tax-total"
            className="text-xs leading-snug text-muted font-mono tabular-nums"
          >
            Tổng thuế tồn:{" "}
            <strong className="text-foreground">
              {totals ? formatVndMinor(totals.closing_unpaid_tax_minor ?? "0") : "—"}
            </strong>{" "}
            ({totals?.unpaid_tax_entry_count ?? 0} CT)
          </p>
        </Card>
      </section>

      {totals &&
      (BigInt(totals.overdue_payable_minor ?? "0") > BigInt(0) ||
        (totals.overdue_entry_count ?? 0) > 0) ? (
        <Alert
          tone="error"
          title={`Cảnh báo công nợ quá hạn (${totals.overdue_entry_count ?? 0} khoản)`}
        >
          <p data-testid="vfin-monthly-overdue-banner" className="flex flex-wrap items-center gap-1.5">
            <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden />
            <span>
              Tổng công nợ đến/quá hạn chưa tất toán trong phạm vi báo cáo:{" "}
              <strong className="font-mono tabular-nums">
                {formatVndMinor(totals.overdue_payable_minor ?? "0")}
              </strong>
              .
            </span>
          </p>
        </Alert>
      ) : null}

      {/* Filter Toolbar */}
      <FilterToolbar
        dataTestId="vfin-monthly-filter-toolbar"
        summary={
          <div className="flex flex-wrap items-center gap-2">
            <span aria-live="polite" className="font-mono tabular-nums">
              {loading
                ? "Đang tổng hợp báo cáo công nợ…"
                : reportData
                  ? `Kỳ ${periodDisplayLabel}: ${reportData.project_accountant_summaries.length} sổ dự án · ${reportData.rows.length} dòng chi tiết`
                  : "Chưa có dữ liệu"}
            </span>
            {reportData ? (
              <span>
                · Ngày nghiệp vụ: {formatVietnamDateLabel(reportData.authorization_date)}
              </span>
            ) : null}
            <StatusBadge tone="info">{VFIN_UI_REFERENCE_TOTAL_LABEL_VI}</StatusBadge>
          </div>
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <div
              role="group"
              aria-label="Chế độ nhóm báo cáo"
              data-testid="vfin-report-group-by-toggle"
              className="inline-flex rounded-lg border border-border bg-surface-muted p-0.5"
            >
              {VFIN_UI_GROUP_BY_OPTIONS.map((option) => {
                const isSelected = groupBy === option;
                return (
                  <button
                    key={option}
                    type="button"
                    aria-pressed={isSelected}
                    data-testid={`vfin-report-group-by-${option}`}
                    onClick={() => setGroupBy(option)}
                    className={`min-h-9 rounded-md px-3 py-1.5 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 ${
                      isSelected
                        ? "bg-primary text-on-primary shadow-sm"
                        : "text-muted hover:text-foreground"
                    }`}
                  >
                    {GROUP_BY_LABELS_VI[option]}
                  </button>
                );
              })}
            </div>

            {hasSecondaryFilters ? (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setProjectFilter("");
                  setAccountantFilter("");
                  setVendorFilter("");
                  setPartnerKindFilter("ALL");
                  setTaxTypeFilter("all");
                  setTaxStatusFilter("all");
                  setContractTypeFilter("all");
                }}
              >
                <X className="h-3.5 w-3.5" aria-hidden />
                Xóa lọc phụ
              </Button>
            ) : null}
          </div>
        }
      >
        <div className="space-y-3">
          <FinancePeriodFilterControls
            periods={contextData?.periods ?? []}
            selection={periodFilter}
            todayIso={contextData?.authorization_date ?? reportData?.authorization_date ?? ""}
            allowAllOption
            allowMonthOption
            onChange={setPeriodFilter}
          />

          <div className="grid grid-cols-1 items-stretch gap-3 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-7">
            <div className="flex min-w-0 flex-col justify-between gap-1.5">
              <label
                htmlFor={partnerKindSelectId}
                className="block text-xs sm:text-sm font-semibold leading-snug text-foreground"
              >
                Loại đối tác
              </label>
              <select
                id={partnerKindSelectId}
                data-testid="vfin-monthly-partner-kind-filter"
                value={partnerKindFilter}
                onChange={(e) => {
                  const nextKind = e.target.value as VendorFinancePartnerKindFilter;
                  setPartnerKindFilter(nextKind);
                  if (!shouldKeepMonthlyPartnerForKind(contextData, vendorFilter, nextKind)) {
                    setVendorFilter("");
                  }
                }}
                className="h-11 sm:h-10 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
              >
                {VFIN_UI_PARTNER_KIND_FILTERS.map((opt) => (
                  <option key={opt} value={opt}>
                    {PARTNER_KIND_FILTER_LABELS_VI[opt]}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex min-w-0 flex-col justify-between gap-1.5">
              <label
                htmlFor={taxTypeSelectId}
                className="block text-xs sm:text-sm font-semibold leading-snug text-foreground"
              >
                Loại thuế
              </label>
              <select
                id={taxTypeSelectId}
                data-testid="vfin-monthly-tax-type-filter"
                value={taxTypeFilter}
                onChange={(e) => setTaxTypeFilter(e.target.value as VendorFinanceTaxTypeFilter)}
                className="h-11 sm:h-10 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
              >
                {VFIN_UI_TAX_TYPE_FILTERS.map((opt) => (
                  <option key={opt} value={opt}>
                    {TAX_TYPE_FILTER_LABELS_VI[opt]}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex min-w-0 flex-col justify-between gap-1.5">
              <label
                htmlFor={taxStatusSelectId}
                className="block text-xs sm:text-sm font-semibold leading-snug text-foreground"
              >
                Trạng thái thuế
              </label>
              <select
                id={taxStatusSelectId}
                data-testid="vfin-monthly-tax-status-filter"
                value={taxStatusFilter}
                onChange={(e) =>
                  setTaxStatusFilter(e.target.value as VendorFinanceMonthlyTaxStatusFilter)
                }
                className="h-11 sm:h-10 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
              >
                {VFIN_UI_MONTHLY_TAX_STATUS_FILTERS.map((opt) => (
                  <option key={opt} value={opt}>
                    {MONTHLY_TAX_STATUS_FILTER_LABELS_VI[opt]}
                  </option>
                ))}
              </select>
            </div>

            <CatalogFilterCombobox
              id={projectSelectId}
              label="Lọc theo Dự án"
              allLabel="Tất cả dự án"
              placeholder="Gõ tên hoặc mã dự án"
              options={projectFilterOptions}
              value={projectFilter}
              containerClassName="relative flex min-w-0 flex-col justify-between gap-1.5"
              labelClassName="block text-xs sm:text-sm font-semibold leading-snug text-foreground"
              inputClassName="h-11 sm:h-10 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
              onChange={(nextValue) => setProjectFilter(nextValue)}
            />

            <div className="flex min-w-0 flex-col justify-between gap-1.5">
              <label
                htmlFor={accountantSelectId}
                className="block text-xs sm:text-sm font-semibold leading-snug text-foreground"
              >
                Kế toán phụ trách sổ
              </label>
              <select
                id={accountantSelectId}
                value={accountantFilter}
                onChange={(e) => setAccountantFilter(e.target.value)}
                className="h-11 sm:h-10 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
              >
                <option value="">Tất cả kế toán phụ trách</option>
                {(contextData?.accountants ?? []).map((acc) => (
                  <option key={acc.accountant_ref} value={acc.accountant_ref}>
                    {acc.display_name}
                  </option>
                ))}
              </select>
            </div>

            <CatalogFilterCombobox
              id={vendorSelectId}
              dataTestId="vfin-monthly-partner-combobox"
              label="Đối tác (Vendor / CTV)"
              allLabel="Tất cả Vendor / CTV"
              placeholder="Gõ tên, mã hoặc login đối tác"
              allowClear
              clearLabel="Xóa bộ lọc đối tác"
              options={partnerOptions}
              value={vendorFilter}
              containerClassName="relative flex min-w-0 flex-col justify-between gap-1.5"
              labelClassName="block text-xs sm:text-sm font-semibold leading-snug text-foreground"
              inputClassName="h-11 sm:h-10 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
              onChange={(nextValue) => setVendorFilter(nextValue)}
            />

            <div className="flex min-w-0 flex-col justify-between gap-1.5">
              <label
                htmlFor={contractTypeSelectId}
                className="block text-xs sm:text-sm font-semibold leading-snug text-foreground"
              >
                Loại hợp đồng
              </label>
              <select
                id={contractTypeSelectId}
                data-testid="vfin-monthly-contract-type-filter"
                value={contractTypeFilter}
                onChange={(e) =>
                  setContractTypeFilter(e.target.value as VendorFinanceContractTypeFilter)
                }
                className="h-11 sm:h-10 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
              >
                {VFIN_UI_CONTRACT_TYPE_FILTERS.map((opt) => (
                  <option key={opt} value={opt}>
                    {CONTRACT_TYPE_FILTER_LABELS_VI[opt]}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>
      </FilterToolbar>

      {/* Main Content */}
      {errorMsg ? (
        <div className="space-y-3">
          <Alert tone="error" role="alert" title="Không thể tải báo cáo công nợ tháng">
            <p>{errorMsg}</p>
          </Alert>
          <Button variant="primary" onClick={() => setReloadNonce((n) => n + 1)}>
            <RefreshCw className="h-4 w-4" aria-hidden />
            Thử lại
          </Button>
        </div>
      ) : loading && !reportData ? (
        <Card className="p-8 text-center">
          <p role="status" aria-live="polite" className="text-sm text-muted">
            Đang tổng hợp số liệu sổ dự án trong tháng…
          </p>
        </Card>
      ) : reportData ? (
        <div className="space-y-6">
          {reportData.period_tax_summaries && reportData.period_tax_summaries.length > 0 ? (
            <section
              className="space-y-2.5"
              aria-label="Tồn đọng Công nợ và Thuế qua các Kỳ"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-base font-semibold text-foreground">
                  Tồn đọng Công nợ & Thuế qua các Kỳ (VAT trả Đối tác · TNCN nộp Nhà nước)
                </h2>
                <span className="text-xs text-muted">
                  Theo dõi số thuế phát sinh, đã tất toán và còn tồn đọng theo từng kỳ công nợ gốc
                </span>
              </div>
              <DataTableContainer dataTestId="vfin-monthly-period-tax-table">
                <table className={DATA_TABLE_CLASS}>
                  <thead className={DATA_TABLE_HEAD_CLASS}>
                    <tr>
                      <th scope="col" className={REPORT_TH_CLASS}>
                        Kỳ công nợ
                      </th>
                      <th scope="col" className={`${REPORT_TH_CLASS} text-right whitespace-nowrap`}>
                        Phát sinh gốc
                      </th>
                      <th scope="col" className={`${REPORT_TH_CLASS} text-right whitespace-nowrap`}>
                        Thuế phát sinh
                      </th>
                      <th scope="col" className={`${REPORT_TH_CLASS} text-right whitespace-nowrap`}>
                        Tổng chi phí ({includeTax ? "Có thuế" : "Chưa thuế"})
                      </th>
                      <th scope="col" className={`${REPORT_TH_CLASS} text-right whitespace-nowrap`}>
                        Thuế đã TT / nộp
                      </th>
                      <th scope="col" className={`${REPORT_TH_CLASS} text-right whitespace-nowrap`}>
                        Công nợ gốc còn nợ
                      </th>
                      <th scope="col" className={`${REPORT_TH_CLASS} text-right whitespace-nowrap`}>
                        VAT chưa trả ĐT
                      </th>
                      <th scope="col" className={`${REPORT_TH_CLASS} text-right whitespace-nowrap`}>
                        TNCN chưa nộp NN
                      </th>
                      <th scope="col" className={`${REPORT_TH_CLASS} text-right whitespace-nowrap`}>
                        Tổng thuế tồn
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {reportData.period_tax_summaries.map((ps) => (
                      <tr key={ps.period_key} className={DATA_TABLE_ROW_CLASS}>
                        <td className={`${REPORT_TD_CLASS} whitespace-normal break-words`}>
                          <p className="font-semibold text-foreground">{ps.period_label}</p>
                          <p className="font-mono text-xs text-muted">
                            {ps.start_date && ps.end_date
                              ? `${formatVietnamDateLabel(ps.start_date)} – ${formatVietnamDateLabel(ps.end_date)}`
                              : ps.period_code ?? "Chứng từ trước khi gắn kỳ"}
                          </p>
                        </td>
                        <td className={`${REPORT_TD_CLASS} text-right font-mono tabular-nums whitespace-nowrap`}>
                          {formatVndMinor(ps.base_obligations_minor)}
                        </td>
                        <td className={`${REPORT_TD_CLASS} text-right font-mono tabular-nums whitespace-nowrap`}>
                          {formatVndMinor(ps.tax_incurred_minor)}
                        </td>
                        <td className={`${REPORT_TD_CLASS} text-right font-mono font-semibold tabular-nums whitespace-nowrap`}>
                          {formatAggregatedVndMinor(
                            computeTotalCostMinor(
                              ps.base_obligations_minor,
                              ps.tax_incurred_minor,
                              includeTax,
                            ),
                          )}
                        </td>
                        <td className={`${REPORT_TD_CLASS} text-right font-mono tabular-nums whitespace-nowrap text-emerald-700 dark:text-emerald-300`}>
                          {formatVndMinor(ps.tax_paid_minor)}
                        </td>
                        <td className={`${REPORT_TD_CLASS} text-right font-mono font-semibold tabular-nums whitespace-nowrap`}>
                          {formatVndMinor(ps.remaining_payable_minor)}
                        </td>
                        <td className={`${REPORT_TD_CLASS} text-right font-mono tabular-nums whitespace-nowrap text-amber-700 dark:text-amber-300`}>
                          {formatVndMinor(ps.unpaid_vat_minor)}
                        </td>
                        <td className={`${REPORT_TD_CLASS} text-right font-mono tabular-nums whitespace-nowrap text-amber-700 dark:text-amber-300`}>
                          {formatVndMinor(ps.unpaid_tncn_minor)}
                        </td>
                        <td className={`${REPORT_TD_CLASS} text-right font-mono font-semibold tabular-nums whitespace-nowrap`}>
                          {BigInt(ps.unpaid_tax_minor) > BigInt(0) ? (
                            <StatusBadge tone="warning">
                              {formatVndMinor(ps.unpaid_tax_minor)} ({ps.unpaid_tax_entry_count} CT)
                            </StatusBadge>
                          ) : (
                            <span className="text-xs text-muted">0 ₫</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </DataTableContainer>
            </section>
          ) : null}

          {groupBy === "partner" ? (
            <section className="space-y-2.5" aria-label="Tổng hợp công nợ theo Vendor / CTV">
              <h2 className="text-base font-semibold text-foreground">
                Tổng hợp công nợ theo Vendor / CTV ({periodDisplayLabel})
              </h2>

              {!reportData.partner_summaries || reportData.partner_summaries.length === 0 ? (
                <Card className="p-6 text-center text-sm text-muted">
                  Chưa có Vendor hoặc CTV nào phát sinh công nợ khớp bộ lọc hiện tại.
                </Card>
              ) : (
                <DataTableContainer dataTestId="vfin-monthly-partner-summary-table">
                  <table className={DATA_TABLE_CLASS}>
                    <thead className={DATA_TABLE_HEAD_CLASS}>
                      <tr>
                        <th scope="col" className={REPORT_TH_CLASS}>
                          Vendor / CTV & Thuế
                        </th>
                        <th scope="col" className={`${REPORT_TH_CLASS} text-right whitespace-nowrap`}>
                          Số sổ DA
                        </th>
                        <th scope="col" className={`${REPORT_TH_CLASS} text-right whitespace-nowrap`}>
                          Phát sinh kỳ
                        </th>
                        <th scope="col" className={`${REPORT_TH_CLASS} text-right whitespace-nowrap`}>
                          Thuế kỳ
                        </th>
                        <th scope="col" className={`${REPORT_TH_CLASS} text-right whitespace-nowrap`}>
                          Tổng chi phí
                        </th>
                        <th scope="col" className={`${REPORT_TH_CLASS} text-right whitespace-nowrap`}>
                          Đã TT & tạm ứng
                        </th>
                        <th scope="col" className={`${REPORT_TH_CLASS} text-right whitespace-nowrap`}>
                          Khấu trừ ứng
                        </th>
                        <th scope="col" className={`${REPORT_TH_CLASS} text-right whitespace-nowrap`}>
                          Phải trả cuối kỳ
                        </th>
                        <th scope="col" className={`${REPORT_TH_CLASS} text-right whitespace-nowrap`}>
                          Thuế tồn (VAT / TNCN)
                        </th>
                        <th scope="col" className={`${REPORT_TH_CLASS} text-right whitespace-nowrap`}>
                          Dư ứng DA / Dùng chung
                        </th>
                        <th scope="col" className={`${REPORT_TH_CLASS} text-right whitespace-nowrap`}>
                          Quá hạn
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {reportData.partner_summaries.map((item) => {
                        const detailHref =
                          item.partner_kind === "COLLABORATOR"
                            ? `/finance/vendors/${encodeURIComponent(item.partner_id)}?partner_kind=COLLABORATOR`
                            : `/finance/vendors/${encodeURIComponent(item.partner_id)}`;
                        const hasOverdue =
                          BigInt(item.overdue_payable_minor) > BigInt(0) ||
                          item.overdue_entry_count > 0;
                        return (
                          <tr
                            key={`${item.partner_kind}:${item.partner_id}`}
                            className={DATA_TABLE_ROW_CLASS}
                          >
                            <td
                              data-card-header="true"
                              className={`${REPORT_TD_CLASS} whitespace-normal break-words`}
                            >
                              <div className="space-y-1">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <StatusBadge
                                    tone={item.partner_kind === "COLLABORATOR" ? "info" : "primary"}
                                  >
                                    {formatPartnerKindLabelVi(item.partner_kind)}
                                  </StatusBadge>
                                  <Link
                                    href={detailHref}
                                    className="font-semibold text-primary hover:underline break-words"
                                  >
                                    {item.display_name}
                                  </Link>
                                  <StatusBadge tone={item.tax_type ? "neutral" : "warning"}>
                                    {formatTaxTypeLabelVi(item.tax_type)}
                                  </StatusBadge>
                                </div>
                                <p className="font-mono text-xs text-muted break-all">
                                  {item.partner_id} · {item.in_month_entry_count} bút toán trong kỳ
                                </p>
                              </div>
                            </td>
                            <td className={`${REPORT_TD_CLASS} text-right font-mono tabular-nums`}>
                              {item.sub_ledger_count}
                            </td>
                            <td className={`${REPORT_TD_CLASS} text-right font-mono tabular-nums whitespace-nowrap`}>
                              {formatVndMinor(item.obligations_in_month_minor)}
                            </td>
                            <td className={`${REPORT_TD_CLASS} text-right font-mono tabular-nums whitespace-nowrap`}>
                              {formatVndMinor(item.tax_in_month_minor ?? "0")}
                            </td>
                            <td className={`${REPORT_TD_CLASS} text-right font-mono font-semibold tabular-nums whitespace-nowrap`}>
                              {formatAggregatedVndMinor(
                                computeTotalCostMinor(
                                  item.obligations_in_month_minor,
                                  item.tax_in_month_minor,
                                  includeTax,
                                ),
                              )}
                            </td>
                            <td className={`${REPORT_TD_CLASS} text-right font-mono tabular-nums whitespace-nowrap`}>
                              {formatVndMinor(item.paid_and_advanced_in_month_minor)}
                            </td>
                            <td className={`${REPORT_TD_CLASS} text-right font-mono tabular-nums whitespace-nowrap`}>
                              {formatVndMinor(item.advance_offset_in_month_minor)}
                            </td>
                            <td className={`${REPORT_TD_CLASS} text-right font-mono font-semibold tabular-nums whitespace-nowrap`}>
                              {formatVndMinor(item.closing_payable_minor)}
                            </td>
                            <td className={`${REPORT_TD_CLASS} text-right font-mono tabular-nums whitespace-nowrap`}>
                              {BigInt(item.closing_unpaid_tax_minor ?? "0") > BigInt(0) ? (
                                <div className="space-y-0.5">
                                  <p className="font-semibold text-amber-700 dark:text-amber-300">
                                    {formatVndMinor(item.closing_unpaid_tax_minor ?? "0")}
                                  </p>
                                  <p className="text-[11px] text-muted">
                                    VAT: {formatVndMinor(item.closing_unpaid_vat_minor ?? "0")} · TNCN:{" "}
                                    {formatVndMinor(item.closing_unpaid_tncn_minor ?? "0")}
                                  </p>
                                </div>
                              ) : (
                                <span className="text-xs text-muted">0 ₫</span>
                              )}
                            </td>
                            <td className={`${REPORT_TD_CLASS} text-right font-mono tabular-nums`}>
                              <div className="space-y-0.5">
                                <p className="whitespace-nowrap">
                                  DA: {formatVndMinor(item.closing_advance_minor)}
                                </p>
                                <p className="whitespace-nowrap text-[11px] text-muted">
                                  Chung: {formatVndMinor(item.shared_advance_closing_minor)}
                                </p>
                              </div>
                            </td>
                            <td className={`${REPORT_TD_CLASS} text-right font-mono tabular-nums`}>
                              {hasOverdue ? (
                                <StatusBadge tone="danger">
                                  {formatVndMinor(item.overdue_payable_minor)} ({item.overdue_entry_count})
                                </StatusBadge>
                              ) : (
                                <span className="text-xs text-muted">0 ₫</span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </DataTableContainer>
              )}
            </section>
          ) : (
            <>
              {reportData.project_summaries && reportData.project_summaries.length > 0 ? (
                <section className="space-y-2.5" aria-label="Tổng hợp theo Dự án">
                  <h2 className="text-base font-semibold text-foreground">
                    Tổng hợp nhanh theo Dự án
                  </h2>
                  <DataTableContainer dataTestId="vfin-monthly-project-summary-table">
                    <table className={DATA_TABLE_CLASS}>
                      <thead className={DATA_TABLE_HEAD_CLASS}>
                        <tr>
                          <th scope="col" className={REPORT_TH_CLASS}>
                            Dự án
                          </th>
                          <th scope="col" className={`${REPORT_TH_CLASS} text-right whitespace-nowrap`}>
                            Phát sinh kỳ
                          </th>
                          <th scope="col" className={`${REPORT_TH_CLASS} text-right whitespace-nowrap`}>
                            Thuế kỳ
                          </th>
                          <th scope="col" className={`${REPORT_TH_CLASS} text-right whitespace-nowrap`}>
                            Tổng chi phí
                          </th>
                          <th scope="col" className={`${REPORT_TH_CLASS} text-right whitespace-nowrap`}>
                            Đã TT & tạm ứng
                          </th>
                          <th scope="col" className={`${REPORT_TH_CLASS} text-right whitespace-nowrap`}>
                            Khấu trừ ứng
                          </th>
                          <th scope="col" className={`${REPORT_TH_CLASS} text-right whitespace-nowrap`}>
                            Phải trả cuối kỳ
                          </th>
                          <th scope="col" className={`${REPORT_TH_CLASS} text-right whitespace-nowrap`}>
                            Thuế tồn (VAT / TNCN)
                          </th>
                          <th scope="col" className={`${REPORT_TH_CLASS} text-right whitespace-nowrap`}>
                            Dư ứng cuối kỳ
                          </th>
                          <th scope="col" className={`${REPORT_TH_CLASS} text-right whitespace-nowrap`}>
                            Quá hạn
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {reportData.project_summaries.map((proj) => (
                          <tr key={proj.project_id} className={DATA_TABLE_ROW_CLASS}>
                            <td className={`${REPORT_TD_CLASS} whitespace-normal break-words`}>
                              <p className="font-semibold text-foreground break-words">
                                {proj.project_display_name}
                              </p>
                              <p className="font-mono text-xs text-muted">
                                {proj.project_id} · {proj.partner_count} đối tác · {proj.sub_ledger_count} sổ
                              </p>
                            </td>
                            <td className={`${REPORT_TD_CLASS} text-right font-mono tabular-nums whitespace-nowrap`}>
                              {formatVndMinor(proj.obligations_in_month_minor)}
                            </td>
                            <td className={`${REPORT_TD_CLASS} text-right font-mono tabular-nums whitespace-nowrap`}>
                              {formatVndMinor(proj.tax_in_month_minor ?? "0")}
                            </td>
                            <td className={`${REPORT_TD_CLASS} text-right font-mono font-semibold tabular-nums whitespace-nowrap`}>
                              {formatAggregatedVndMinor(
                                computeTotalCostMinor(
                                  proj.obligations_in_month_minor,
                                  proj.tax_in_month_minor,
                                  includeTax,
                                ),
                              )}
                            </td>
                            <td className={`${REPORT_TD_CLASS} text-right font-mono tabular-nums whitespace-nowrap`}>
                              {formatVndMinor(proj.paid_and_advanced_in_month_minor)}
                            </td>
                            <td className={`${REPORT_TD_CLASS} text-right font-mono tabular-nums whitespace-nowrap`}>
                              {formatVndMinor(proj.advance_offset_in_month_minor)}
                            </td>
                            <td className={`${REPORT_TD_CLASS} text-right font-mono font-semibold tabular-nums whitespace-nowrap`}>
                              {formatVndMinor(proj.closing_payable_minor)}
                            </td>
                            <td className={`${REPORT_TD_CLASS} text-right font-mono tabular-nums whitespace-nowrap`}>
                              {BigInt(proj.closing_unpaid_tax_minor ?? "0") > BigInt(0) ? (
                                <div className="space-y-0.5">
                                  <p className="font-semibold text-amber-700 dark:text-amber-300">
                                    {formatVndMinor(proj.closing_unpaid_tax_minor ?? "0")}
                                  </p>
                                  <p className="text-[11px] text-muted">
                                    VAT: {formatVndMinor(proj.closing_unpaid_vat_minor ?? "0")} · TNCN:{" "}
                                    {formatVndMinor(proj.closing_unpaid_tncn_minor ?? "0")}
                                  </p>
                                </div>
                              ) : (
                                <span className="text-xs text-muted">0 ₫</span>
                              )}
                            </td>
                            <td className={`${REPORT_TD_CLASS} text-right font-mono tabular-nums whitespace-nowrap`}>
                              {formatVndMinor(proj.closing_advance_minor)}
                            </td>
                            <td className={`${REPORT_TD_CLASS} text-right font-mono tabular-nums whitespace-nowrap`}>
                              {BigInt(proj.overdue_payable_minor) > BigInt(0) ||
                              proj.overdue_entry_count > 0 ? (
                                <StatusBadge tone="danger">
                                  {formatVndMinor(proj.overdue_payable_minor)} ({proj.overdue_entry_count})
                                </StatusBadge>
                              ) : (
                                <span className="text-xs text-muted">0 ₫</span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </DataTableContainer>
                </section>
              ) : null}

              {/* =================================================================
                  SECTION 1: SUMMARY BY (ACCOUNTANT x PROJECT) BOOK
                 ================================================================= */}
              <section className="space-y-2.5" aria-label="Tổng hợp theo sổ Kế toán phụ trách × Dự án">
                <h2 className="text-base font-semibold text-foreground">
                  1. Tổng hợp theo Kế toán phụ trách × Dự án
                </h2>

                {reportData.project_accountant_summaries.length === 0 ? (
                  <Card className="p-6 text-center text-sm text-muted">
                    Chưa có sổ dự án nào phát sinh hoặc liên kết khớp với bộ lọc hiện tại.
                  </Card>
                ) : (
                  <DataTableContainer dataTestId="vfin-monthly-book-summary-table">
                    <table className={DATA_TABLE_CLASS}>
                      <thead className={DATA_TABLE_HEAD_CLASS}>
                        <tr>
                          <th scope="col" className={REPORT_TH_CLASS}>
                            Dự án
                          </th>
                          <th scope="col" className={REPORT_TH_CLASS}>
                            Kế toán phụ trách
                          </th>
                          <th scope="col" className={`${REPORT_TH_CLASS} text-right whitespace-nowrap`}>
                            Phát sinh kỳ
                          </th>
                          <th scope="col" className={`${REPORT_TH_CLASS} text-right whitespace-nowrap`}>
                            Thuế kỳ
                          </th>
                          <th scope="col" className={`${REPORT_TH_CLASS} text-right whitespace-nowrap`}>
                            Tổng chi phí
                          </th>
                          <th scope="col" className={`${REPORT_TH_CLASS} text-right whitespace-nowrap`}>
                            Đã TT & tạm ứng
                          </th>
                          <th scope="col" className={`${REPORT_TH_CLASS} text-right whitespace-nowrap`}>
                            Khấu trừ ứng
                          </th>
                          <th scope="col" className={`${REPORT_TH_CLASS} text-right whitespace-nowrap`}>
                            Phải trả cuối kỳ
                          </th>
                          <th scope="col" className={`${REPORT_TH_CLASS} text-right whitespace-nowrap`}>
                            Thuế tồn
                          </th>
                          <th scope="col" className={`${REPORT_TH_CLASS} text-right whitespace-nowrap`}>
                            Dư ứng cuối kỳ
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {reportData.project_accountant_summaries.map((sum) => (
                          <tr
                            key={`${sum.project_id}:${sum.accountant_ref}:${sum.contract_type}`}
                            className={DATA_TABLE_ROW_CLASS}
                          >
                            <td
                              data-card-header="true"
                              className={`${REPORT_TD_CLASS} whitespace-normal break-words`}
                            >
                              <div className="space-y-1">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <p className="font-semibold text-foreground break-words">
                                    {sum.project_display_name}
                                  </p>
                                  <StatusBadge
                                    tone={CONTRACT_TYPE_BADGE_TONES[sum.contract_type]}
                                    className="shrink-0 whitespace-nowrap"
                                  >
                                    {CONTRACT_TYPE_LABELS_VI[sum.contract_type]}
                                  </StatusBadge>
                                </div>
                                <p className="font-mono text-xs text-muted break-words">
                                  {sum.project_id} · {sum.partner_count ?? sum.vendor_count} đối tác
                                </p>
                              </div>
                            </td>
                            <td
                              data-label="Kế toán phụ trách"
                              className={`${REPORT_TD_CLASS} whitespace-normal break-words`}
                            >
                              <div className="space-y-0.5">
                                <p className="font-medium text-foreground break-words">
                                  {sum.responsible_accountant_display_name}
                                </p>
                                <StatusBadge
                                  tone={sum.is_currently_assigned ? "success" : "neutral"}
                                  className="whitespace-nowrap"
                                >
                                  {sum.is_currently_assigned ? "Đang phụ trách" : "Sổ kỳ trước"}
                                </StatusBadge>
                              </div>
                            </td>
                            <td
                              data-label="Phát sinh kỳ"
                              className={`${REPORT_TD_CLASS} text-right font-mono tabular-nums whitespace-nowrap`}
                            >
                              <span className="whitespace-nowrap">
                                {formatVndMinor(sum.obligations_in_month_minor)}
                              </span>
                            </td>
                            <td
                              data-label="Thuế kỳ"
                              className={`${REPORT_TD_CLASS} text-right font-mono tabular-nums whitespace-nowrap`}
                            >
                              <span className="whitespace-nowrap">
                                {formatVndMinor(sum.tax_in_month_minor ?? "0")}
                              </span>
                            </td>
                            <td
                              data-label="Tổng chi phí"
                              className={`${REPORT_TD_CLASS} text-right font-mono font-semibold tabular-nums whitespace-nowrap`}
                            >
                              <span className="whitespace-nowrap">
                                {formatAggregatedVndMinor(
                                  computeTotalCostMinor(
                                    sum.obligations_in_month_minor,
                                    sum.tax_in_month_minor,
                                    includeTax,
                                  ),
                                )}
                              </span>
                            </td>
                            <td
                              data-label="Đã TT & tạm ứng"
                              className={`${REPORT_TD_CLASS} text-right font-mono tabular-nums whitespace-nowrap`}
                            >
                              <span className="whitespace-nowrap">
                                {formatVndMinor(sum.paid_and_advanced_in_month_minor)}
                              </span>
                            </td>
                            <td
                              data-label="Khấu trừ ứng"
                              data-testid="vfin-monthly-summary-advance-offset"
                              className={`${REPORT_TD_CLASS} text-right font-mono tabular-nums whitespace-nowrap`}
                            >
                              <span className="whitespace-nowrap">
                                {formatVndMinor(sum.advance_offset_in_month_minor)}
                              </span>
                            </td>
                            <td
                              data-label="Phải trả cuối kỳ"
                              className={`${REPORT_TD_CLASS} text-right font-mono font-semibold tabular-nums whitespace-nowrap`}
                            >
                              <span className="whitespace-nowrap">
                                {formatVndMinor(sum.closing_payable_minor)}
                              </span>
                            </td>
                            <td
                              data-label="Thuế tồn"
                              className={`${REPORT_TD_CLASS} text-right font-mono tabular-nums whitespace-nowrap`}
                            >
                              {BigInt(sum.closing_unpaid_tax_minor ?? "0") > BigInt(0) ? (
                                <span className="whitespace-nowrap font-semibold text-amber-700 dark:text-amber-300">
                                  {formatVndMinor(sum.closing_unpaid_tax_minor ?? "0")}
                                </span>
                              ) : (
                                <span className="text-xs text-muted">0 ₫</span>
                              )}
                            </td>
                            <td
                              data-label="Dư ứng cuối kỳ"
                              className={`${REPORT_TD_CLASS} text-right font-mono tabular-nums whitespace-nowrap`}
                            >
                              <span className="whitespace-nowrap">
                                {formatVndMinor(sum.closing_advance_minor)}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </DataTableContainer>
                )}
              </section>

              {/* =================================================================
                  SECTION 2: DETAIL BY (PROJECT x ACCOUNTANT x PARTNER x CONTRACT TYPE) WITH DRILL-DOWN
                 ================================================================= */}
              <section
                className="space-y-2.5"
                aria-label="Chi tiết theo từng sổ Vendor / CTV × Loại hợp đồng trong từng dự án và kế toán phụ trách"
              >
                <h2 className="text-base font-semibold text-foreground">
                  2. Chi tiết công nợ theo Dự án × Kế toán phụ trách × Vendor / CTV × Loại hợp đồng
                </h2>

                {reportData.rows.length === 0 ? (
                  <Card className="p-6 text-center text-sm text-muted">
                    Chưa có dòng sổ chi tiết Vendor / CTV nào trong kỳ đang xem.
                  </Card>
                ) : (
                  <DataTableContainer dataTestId="vfin-monthly-vendor-breakdown-table">
                    <table className={DATA_TABLE_CLASS}>
                      <thead className={DATA_TABLE_HEAD_CLASS}>
                        <tr>
                          <th scope="col" className={REPORT_TH_CLASS}>
                            Dự án & Kế toán
                          </th>
                          <th scope="col" className={REPORT_TH_CLASS}>
                            Vendor / CTV & Loại HĐ
                          </th>
                          <th scope="col" className={`${REPORT_TH_CLASS} text-right whitespace-nowrap`}>
                            Đầu kỳ
                          </th>
                          <th scope="col" className={`${REPORT_TH_CLASS} text-right whitespace-nowrap`}>
                            Phát sinh (+)
                          </th>
                          <th scope="col" className={`${REPORT_TH_CLASS} text-right whitespace-nowrap`}>
                            Thuế kỳ
                          </th>
                          <th scope="col" className={`${REPORT_TH_CLASS} text-right whitespace-nowrap`}>
                            Tổng chi phí
                          </th>
                          <th scope="col" className={`${REPORT_TH_CLASS} text-right whitespace-nowrap`}>
                            TT & Tạm ứng (-)
                          </th>
                          <th scope="col" className={`${REPORT_TH_CLASS} text-right whitespace-nowrap`}>
                            Khấu trừ ứng (-)
                          </th>
                          <th scope="col" className={`${REPORT_TH_CLASS} text-right whitespace-nowrap`}>
                            Cuối kỳ
                          </th>
                          <th scope="col" className={`${REPORT_TH_CLASS} text-right whitespace-nowrap`}>
                            Thuế tồn
                          </th>
                          <th scope="col" className={`${REPORT_TH_CLASS} text-right whitespace-nowrap`}>
                            Lịch sử GD
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {reportData.rows.map((row) => {
                          const rowPartnerId = row.partner_id ?? row.vendor_id;
                          const rowPartnerKind = row.partner_kind ?? "VENDOR";
                          const rowPartnerName = row.partner_display_name ?? row.vendor_display_name;
                          const dKey = rowDrillKey(row);
                          const isExpanded = expandedKey === dKey;
                          const drill = drilldowns[dKey];
                          const closingInfo = formatVendorBalancePresentation({
                            current_balance_minor: row.closing_balance_minor,
                            balance_direction: row.closing_direction,
                            entry_count: row.total_entry_count,
                            has_opening_entry:
                              row.opening_payable_in_month_minor !== "0" ||
                              row.opening_advance_in_month_minor !== "0",
                          });
                          const subLedgerDetailHref = `/finance/vendors/${encodeURIComponent(rowPartnerId)}?partner_kind=${encodeURIComponent(rowPartnerKind)}&ledgerScope=PROJECT_ACCOUNTANT&projectId=${encodeURIComponent(row.project_id)}&accountantRef=${encodeURIComponent(row.accountant_ref)}&contractType=${encodeURIComponent(row.contract_type)}`;

                          return (
                            <Fragment key={dKey}>
                              <tr className={DATA_TABLE_ROW_CLASS}>
                                <td
                                  data-card-header="true"
                                  className={`${REPORT_TD_CLASS} whitespace-normal break-words`}
                                >
                                  <div className="space-y-0.5">
                                    <p className="font-semibold text-foreground break-words">
                                      {row.project_display_name}
                                    </p>
                                    <p className="text-xs text-muted break-words">
                                      KT:{" "}
                                      <strong className="text-foreground">
                                        {row.responsible_accountant_display_name}
                                      </strong>
                                    </p>
                                  </div>
                                </td>

                                <td
                                  data-label="Vendor / CTV & Loại HĐ"
                                  className={`${REPORT_TD_CLASS} whitespace-normal break-words`}
                                >
                                  <div className="space-y-1">
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      <StatusBadge
                                        tone={rowPartnerKind === "COLLABORATOR" ? "info" : "primary"}
                                        className="shrink-0 whitespace-nowrap"
                                      >
                                        {formatPartnerKindLabelVi(rowPartnerKind)}
                                      </StatusBadge>
                                      <Link
                                        href={subLedgerDetailHref}
                                        className="font-semibold text-primary hover:underline break-words"
                                      >
                                        {rowPartnerName}
                                      </Link>
                                      <StatusBadge
                                        tone={CONTRACT_TYPE_BADGE_TONES[row.contract_type]}
                                        className="shrink-0 whitespace-nowrap"
                                      >
                                        {CONTRACT_TYPE_LABELS_VI[row.contract_type]}
                                      </StatusBadge>
                                      <StatusBadge
                                        tone={row.tax_type ? "neutral" : "warning"}
                                        className="shrink-0 whitespace-nowrap"
                                      >
                                        {formatTaxTypeLabelVi(row.tax_type ?? null)}
                                      </StatusBadge>
                                    </div>
                                    <p className="font-mono text-xs text-muted break-all">
                                      {rowPartnerId}
                                      {BigInt(row.overdue_payable_minor ?? "0") > BigInt(0) ||
                                      (row.overdue_entry_count ?? 0) > 0
                                        ? ` · Quá hạn: ${formatVndMinor(row.overdue_payable_minor ?? "0")} (${row.overdue_entry_count ?? 0})`
                                        : ""}
                                    </p>
                                  </div>
                                </td>

                                <td
                                  data-label="Đầu kỳ"
                                  className={`${REPORT_TD_CLASS} text-right font-mono tabular-nums`}
                                >
                                  <div className="space-y-0.5">
                                    <p className="whitespace-nowrap">
                                      {formatSignedVndDelta(row.balance_before_month_minor)}
                                    </p>
                                    {row.opening_payable_in_month_minor !== "0" ||
                                    row.opening_advance_in_month_minor !== "0" ? (
                                      <p
                                        data-testid="vfin-monthly-row-opening-in-month"
                                        className="mt-0.5 text-[11px] text-muted whitespace-normal"
                                      >
                                        {[
                                          row.opening_payable_in_month_minor !== "0"
                                            ? `Mở nợ: +${formatVndMinor(row.opening_payable_in_month_minor)}`
                                            : null,
                                          row.opening_advance_in_month_minor !== "0"
                                            ? `Mở ứng: -${formatVndMinor(row.opening_advance_in_month_minor)}`
                                            : null,
                                        ]
                                          .filter(Boolean)
                                          .join(" · ")}
                                      </p>
                                    ) : null}
                                  </div>
                                </td>

                                <td
                                  data-label="Phát sinh (+)"
                                  className={`${REPORT_TD_CLASS} text-right font-mono tabular-nums whitespace-nowrap`}
                                >
                                  <span className="whitespace-nowrap">
                                    {formatVndMinor(row.obligations_in_month_minor)}
                                  </span>
                                </td>

                                <td
                                  data-label="Thuế kỳ"
                                  className={`${REPORT_TD_CLASS} text-right font-mono tabular-nums whitespace-nowrap`}
                                >
                                  <span className="whitespace-nowrap">
                                    {formatVndMinor(row.tax_in_month_minor ?? "0")}
                                  </span>
                                </td>

                                <td
                                  data-label="Tổng chi phí"
                                  className={`${REPORT_TD_CLASS} text-right font-mono font-semibold tabular-nums whitespace-nowrap`}
                                >
                                  <span className="whitespace-nowrap">
                                    {formatAggregatedVndMinor(
                                      computeTotalCostMinor(
                                        row.obligations_in_month_minor,
                                        row.tax_in_month_minor,
                                        includeTax,
                                      ),
                                    )}
                                  </span>
                                </td>

                                <td
                                  data-label="TT & Tạm ứng (-)"
                                  className={`${REPORT_TD_CLASS} text-right font-mono tabular-nums`}
                                >
                                  <div className="space-y-0.5">
                                    <p className="whitespace-nowrap">
                                      {formatVndMinor(row.paid_and_advanced_in_month_minor)}
                                    </p>
                                    <p className="text-[11px] text-muted">
                                      <span className="whitespace-nowrap">
                                        TT: {formatVndMinor(row.paid_in_month_minor)}
                                      </span>{" "}
                                      ·{" "}
                                      <span className="whitespace-nowrap">
                                        Ứng: {formatVndMinor(row.advanced_in_month_minor)}
                                      </span>
                                    </p>
                                  </div>
                                </td>

                                <td
                                  data-label="Khấu trừ ứng (-)"
                                  data-testid="vfin-monthly-row-advance-offset"
                                  className={`${REPORT_TD_CLASS} text-right font-mono tabular-nums whitespace-nowrap`}
                                >
                                  <span className="whitespace-nowrap">
                                    {formatVndMinor(row.advance_offset_in_month_minor)}
                                  </span>
                                </td>

                                <td
                                  data-label="Cuối kỳ"
                                  className={`${REPORT_TD_CLASS} text-right font-mono tabular-nums`}
                                >
                                  <div className="inline-flex flex-col items-end gap-1">
                                    <span className="whitespace-nowrap font-semibold text-foreground">
                                      {closingInfo.signedText}
                                    </span>
                                    <StatusBadge tone={closingInfo.tone} className="whitespace-nowrap">
                                      {row.closing_direction === "PAYABLE"
                                        ? "Còn phải trả"
                                        : row.closing_direction === "ADVANCE"
                                          ? "Đang dư ứng"
                                          : "Cân bằng (0 ₫)"}
                                    </StatusBadge>
                                  </div>
                                </td>

                                <td
                                  data-label="Thuế tồn"
                                  className={`${REPORT_TD_CLASS} text-right font-mono tabular-nums whitespace-nowrap`}
                                >
                                  {BigInt(row.closing_unpaid_tax_minor ?? "0") > BigInt(0) ? (
                                    <span className="whitespace-nowrap font-semibold text-amber-700 dark:text-amber-300">
                                      {formatVndMinor(row.closing_unpaid_tax_minor ?? "0")}
                                    </span>
                                  ) : (
                                    <span className="text-xs text-muted">0 ₫</span>
                                  )}
                                </td>

                                <td
                                  data-card-actions="true"
                                  className={`${REPORT_TD_CLASS} text-right`}
                                >
                                  <RowActionCluster>
                                    <Button
                                      variant="secondary"
                                      size="sm"
                                      aria-expanded={isExpanded}
                                      data-testid="vfin-monthly-drilldown-btn"
                                      onClick={() => void toggleRowDrilldown(row)}
                                    >
                                      {isExpanded ? (
                                        <ChevronUp className="h-3.5 w-3.5" aria-hidden />
                                      ) : (
                                        <ChevronDown className="h-3.5 w-3.5" aria-hidden />
                                      )}
                                      GD kỳ ({row.in_month_entry_count})
                                    </Button>
                                    <Link
                                      href={subLedgerDetailHref}
                                      className={buttonClasses({ variant: "ghost", size: "sm" })}
                                    >
                                      <ExternalLink className="h-3.5 w-3.5" aria-hidden />
                                      Mở sổ
                                    </Link>
                                  </RowActionCluster>
                                </td>
                              </tr>

                              {isExpanded ? (
                                <tr className="bg-surface-muted/40">
                                  <td colSpan={11} className="px-4 py-4">
                                    <div
                                      className="rounded-xl border border-border bg-surface p-4 space-y-3"
                                      data-testid="vfin-monthly-drilldown-panel"
                                    >
                                      <div className="flex flex-wrap items-center justify-between gap-2">
                                        <p className="text-xs font-semibold text-foreground">
                                          Lịch sử bút toán {periodDisplayLabel} —{" "}
                                          {row.project_display_name} · KT:{" "}
                                          {row.responsible_accountant_display_name} ·{" "}
                                          {rowPartnerName} (
                                          {CONTRACT_TYPE_LABELS_VI[row.contract_type]})
                                        </p>
                                        <Link
                                          href={subLedgerDetailHref}
                                          className="text-xs font-medium text-primary hover:underline"
                                        >
                                          Xem toàn bộ sổ cái & đối soát →
                                        </Link>
                                      </div>

                                      {drill?.loading ? (
                                        <p className="text-xs text-muted">
                                          Đang tải lịch sử giao dịch trong kỳ…
                                        </p>
                                      ) : drill?.error ? (
                                        <Alert tone="error" title="Không thể tải giao dịch chi tiết">
                                          <p>{drill.error}</p>
                                        </Alert>
                                      ) : !drill || drill.entries.length === 0 ? (
                                        <p className="text-xs text-muted">
                                          Không phát sinh bút toán nào trong {periodDisplayLabel} trên sổ chi tiết này.
                                        </p>
                                      ) : (
                                        <div className="space-y-2">
                                          <div className="overflow-x-auto">
                                            <table className="w-full text-xs border-collapse">
                                              <thead>
                                                <tr className="border-b border-border text-left text-muted">
                                                  <th className="py-2 pr-3">Chứng từ</th>
                                                  <th className="py-2 pr-3">Ngày giao dịch</th>
                                                  <th className="py-2 pr-3">Kỳ công nợ</th>
                                                  <th className="py-2 pr-3">Loại bút toán</th>
                                                  <th className="py-2 pr-3">Diễn giải & Người nhập</th>
                                                  <th className="py-2 pr-3 text-right whitespace-nowrap">
                                                    Biến động
                                                  </th>
                                                  <th className="py-2 pr-3 text-right whitespace-nowrap">
                                                    Số dư sau GD
                                                  </th>
                                                  <th className="py-2 text-right">In</th>
                                                </tr>
                                              </thead>
                                              <tbody>
                                                {drill.entries.map((entry) => {
                                                  const entryDocHref =
                                                    rowPartnerKind === "COLLABORATOR"
                                                      ? `/finance/documents/${encodeURIComponent(entry.entry_id)}?partner_kind=COLLABORATOR`
                                                      : `/finance/documents/${encodeURIComponent(entry.entry_id)}`;
                                                  return (
                                                    <tr
                                                      key={entry.entry_id}
                                                      className="border-b border-border/60 last:border-b-0 align-middle"
                                                    >
                                                      <td className="py-2 pr-3 font-mono font-semibold whitespace-nowrap">
                                                        <Link
                                                          href={entryDocHref}
                                                          className="text-primary hover:underline"
                                                        >
                                                          {entry.document_no}
                                                        </Link>
                                                      </td>
                                                      <td className="py-2 pr-3 font-mono whitespace-nowrap">
                                                        {formatVietnamDateLabel(entry.effective_date)}
                                                      </td>
                                                      <td className="py-2 pr-3 whitespace-nowrap text-muted">
                                                        {entry.period_label ?? entry.period_code ?? "—"}
                                                      </td>
                                                      <td className="py-2 pr-3">
                                                        {ENTRY_TYPE_LABELS_VI[entry.entry_type]}
                                                      </td>
                                                      <td className="py-2 pr-3 max-w-xs">
                                                        <p className="truncate text-foreground">
                                                          {entry.reason}
                                                        </p>
                                                        <p className="text-[11px] text-muted">
                                                          Người nhập: {entry.created_by_display_name}
                                                        </p>
                                                      </td>
                                                      <td className="py-2 pr-3 text-right font-mono font-semibold whitespace-nowrap">
                                                        {formatSignedVndDelta(entry.balance_delta_minor)}
                                                      </td>
                                                      <td className="py-2 pr-3 text-right font-mono whitespace-nowrap">
                                                        {formatVndMinor(entry.balance_after_minor)}
                                                      </td>
                                                      <td className="py-2 text-right whitespace-nowrap">
                                                        <Link
                                                          href={entryDocHref}
                                                          className="inline-flex items-center gap-1 text-primary hover:underline"
                                                        >
                                                          <Printer className="h-3 w-3" aria-hidden />
                                                          Phiếu
                                                        </Link>
                                                      </td>
                                                    </tr>
                                                  );
                                                })}
                                              </tbody>
                                            </table>
                                          </div>

                                          {drill.hasMore ? (
                                            <div className="flex justify-center pt-1">
                                              <CursorLoadMore
                                                hasMore={drill.hasMore}
                                                loading={drill.loadingMore}
                                                onLoadMore={() => void loadMoreDrilldown(row)}
                                                label="Tải thêm giao dịch trong kỳ"
                                              />
                                            </div>
                                          ) : null}
                                        </div>
                                      )}
                                    </div>
                                  </td>
                                </tr>
                              ) : null}
                            </Fragment>
                          );
                        })}
                      </tbody>
                    </table>
                  </DataTableContainer>
                )}
              </section>
            </>
          )}

          {/* =================================================================
              SHARED ADVANCE & LEGACY UNALLOCATED BLOCK + RECONCILED GRAND TOTALS
             ================================================================= */}
          <Card
            className="space-y-4 border-border/80 bg-surface-muted/30 p-4"
            data-testid="vfin-report-non-project-summary"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-semibold text-foreground">
                  Tạm ứng dùng chung / Chưa phân bổ dự án & Đối chiếu tổng báo cáo
                </h2>
                <p className="text-xs text-muted">
                  Tách biệt khỏi từng sổ dự án để tránh bù trừ chéo, đồng thời đối khớp 100% tổng
                  số toàn hệ thống giữa hai chế độ Theo dự án và Theo Vendor/CTV.
                </p>
              </div>
              {totals ? (
                <div className="flex flex-wrap items-center gap-3 text-xs font-mono tabular-nums">
                  <span>
                    Tổng phải trả cuối kỳ:{" "}
                    <strong className="text-foreground">
                      {formatVndMinor(totals.closing_payable_minor)}
                    </strong>
                  </span>
                  <span>
                    Dư ứng DA:{" "}
                    <strong className="text-foreground">
                      {formatVndMinor(totals.closing_advance_minor)}
                    </strong>
                  </span>
                  <span>
                    Ứng dùng chung cuối kỳ:{" "}
                    <strong className="text-foreground">
                      {formatVndMinor(totals.shared_advance_closing_minor ?? "0")}
                    </strong>
                  </span>
                </div>
              ) : null}
            </div>

            {reportData.shared_advance_rows && reportData.shared_advance_rows.length > 0 ? (
              <div className="space-y-2">
                <h3 className="text-sm font-semibold text-foreground">
                  Số dư & biến động Tạm ứng dùng chung cấp Vendor / CTV
                </h3>
                <DataTableContainer dataTestId="vfin-monthly-shared-advance-table">
                  <table className={DATA_TABLE_CLASS}>
                    <thead className={DATA_TABLE_HEAD_CLASS}>
                      <tr>
                        <th scope="col" className={REPORT_TH_CLASS}>
                          Vendor / CTV & Thuế
                        </th>
                        <th scope="col" className={`${REPORT_TH_CLASS} text-right whitespace-nowrap`}>
                          Đầu kỳ
                        </th>
                        <th scope="col" className={`${REPORT_TH_CLASS} text-right whitespace-nowrap`}>
                          Chi ứng mới (+)
                        </th>
                        <th scope="col" className={`${REPORT_TH_CLASS} text-right whitespace-nowrap`}>
                          Hoàn ứng (-)
                        </th>
                        <th scope="col" className={`${REPORT_TH_CLASS} text-right whitespace-nowrap`}>
                          Khấu trừ vào DA (-)
                        </th>
                        <th scope="col" className={`${REPORT_TH_CLASS} text-right whitespace-nowrap`}>
                          Cuối kỳ
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {reportData.shared_advance_rows.map((adv) => (
                        <tr key={`${adv.partner_kind}:${adv.partner_id}`} className={DATA_TABLE_ROW_CLASS}>
                          <td className={`${REPORT_TD_CLASS} whitespace-normal break-words`}>
                            <div className="flex flex-wrap items-center gap-1.5">
                              <StatusBadge tone={adv.partner_kind === "COLLABORATOR" ? "info" : "primary"}>
                                {formatPartnerKindLabelVi(adv.partner_kind)}
                              </StatusBadge>
                              <Link
                                href={
                                  adv.partner_kind === "COLLABORATOR"
                                    ? `/finance/vendors/${encodeURIComponent(adv.partner_id)}?partner_kind=COLLABORATOR`
                                    : `/finance/vendors/${encodeURIComponent(adv.partner_id)}`
                                }
                                className="font-semibold text-primary hover:underline"
                              >
                                {adv.display_name}
                              </Link>
                              <StatusBadge tone={adv.tax_type ? "neutral" : "warning"}>
                                {formatTaxTypeLabelVi(adv.tax_type)}
                              </StatusBadge>
                            </div>
                          </td>
                          <td className={`${REPORT_TD_CLASS} text-right font-mono tabular-nums whitespace-nowrap`}>
                            {formatVndMinor(adv.opening_balance_minor)}
                          </td>
                          <td className={`${REPORT_TD_CLASS} text-right font-mono tabular-nums whitespace-nowrap`}>
                            {formatVndMinor(adv.funded_in_period_minor)}
                          </td>
                          <td className={`${REPORT_TD_CLASS} text-right font-mono tabular-nums whitespace-nowrap`}>
                            {formatVndMinor(adv.refunded_in_period_minor)}
                          </td>
                          <td className={`${REPORT_TD_CLASS} text-right font-mono tabular-nums whitespace-nowrap`}>
                            {formatVndMinor(adv.offset_in_period_minor)}
                          </td>
                          <td className={`${REPORT_TD_CLASS} text-right font-mono font-semibold tabular-nums whitespace-nowrap`}>
                            {formatVndMinor(adv.closing_balance_minor)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </DataTableContainer>
              </div>
            ) : null}

            {reportData.legacy_unallocated_rows.length > 0 ? (
              <section
                className="space-y-2.5"
                aria-label="Sổ lịch sử VFIN-01 chưa gắn dự án"
                data-testid="vfin-monthly-legacy-section"
              >
                <h3 className="text-sm font-semibold text-foreground">
                  Sổ lịch sử VFIN-01 chưa phân bổ dự án
                </h3>
                <DataTableContainer>
                  <table className={DATA_TABLE_CLASS}>
                    <thead className={DATA_TABLE_HEAD_CLASS}>
                      <tr>
                        <th scope="col" className={REPORT_TH_CLASS}>
                          Vendor / CTV
                        </th>
                        <th scope="col" className={`${REPORT_TH_CLASS} text-right whitespace-nowrap`}>
                          Đầu kỳ
                        </th>
                        <th scope="col" className={`${REPORT_TH_CLASS} text-right whitespace-nowrap`}>
                          Phát sinh kỳ
                        </th>
                        <th scope="col" className={`${REPORT_TH_CLASS} text-right whitespace-nowrap`}>
                          TT & Tạm ứng kỳ
                        </th>
                        <th scope="col" className={`${REPORT_TH_CLASS} text-right whitespace-nowrap`}>
                          Số dư cuối kỳ
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {reportData.legacy_unallocated_rows.map((leg) => {
                        const legPartnerId = leg.partner_id ?? leg.vendor_id;
                        const legPartnerKind = leg.partner_kind ?? "VENDOR";
                        const legPartnerName = leg.partner_display_name ?? leg.vendor_display_name;
                        const legHref =
                          legPartnerKind === "COLLABORATOR"
                            ? `/finance/vendors/${encodeURIComponent(legPartnerId)}?partner_kind=COLLABORATOR&ledgerScope=LEGACY_UNALLOCATED`
                            : `/finance/vendors/${encodeURIComponent(legPartnerId)}?ledgerScope=LEGACY_UNALLOCATED`;
                        return (
                          <tr key={`${legPartnerKind}:${legPartnerId}`} className={DATA_TABLE_ROW_CLASS}>
                            <td
                              data-card-header="true"
                              className={`${REPORT_TD_CLASS} whitespace-normal break-words`}
                            >
                              <div className="flex flex-wrap items-center gap-1.5">
                                <StatusBadge tone={legPartnerKind === "COLLABORATOR" ? "info" : "primary"}>
                                  {formatPartnerKindLabelVi(legPartnerKind)}
                                </StatusBadge>
                                <Link
                                  href={legHref}
                                  className="font-semibold text-primary hover:underline break-words"
                                >
                                  {legPartnerName}
                                </Link>
                              </div>
                            </td>
                            <td
                              data-label="Đầu kỳ"
                              className={`${REPORT_TD_CLASS} text-right font-mono tabular-nums whitespace-nowrap`}
                            >
                              <span className="whitespace-nowrap">
                                {formatSignedVndDelta(leg.balance_before_month_minor)}
                              </span>
                            </td>
                            <td
                              data-label="Phát sinh kỳ"
                              className={`${REPORT_TD_CLASS} text-right font-mono tabular-nums whitespace-nowrap`}
                            >
                              <span className="whitespace-nowrap">
                                {formatVndMinor(leg.obligations_in_month_minor)}
                              </span>
                            </td>
                            <td
                              data-label="TT & Tạm ứng"
                              className={`${REPORT_TD_CLASS} text-right font-mono tabular-nums whitespace-nowrap`}
                            >
                              <span className="whitespace-nowrap">
                                {formatVndMinor(leg.paid_and_advanced_in_month_minor)}
                              </span>
                            </td>
                            <td
                              data-label="Cuối kỳ"
                              className={`${REPORT_TD_CLASS} text-right font-mono font-semibold tabular-nums whitespace-nowrap`}
                            >
                              <span className="whitespace-nowrap">
                                {formatSignedVndDelta(leg.closing_balance_minor)}
                              </span>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </DataTableContainer>
              </section>
            ) : null}
          </Card>
        </div>
      ) : null}

      {canManagePeriods ? (
        <FinanceAccountingPeriodManagerDialog
          open={periodManagerOpen}
          onOpenChange={setPeriodManagerOpen}
          defaultToday={contextData?.authorization_date ?? reportData?.authorization_date ?? ""}
          onPeriodsChanged={() => setReloadNonce((n) => n + 1)}
        />
      ) : null}

      {taxSettlementOpen ? (
        <VendorFinanceTaxSettlementDialog
          open={taxSettlementOpen}
          onOpenChange={setTaxSettlementOpen}
          contextData={contextData}
          defaultToday={contextData?.authorization_date ?? reportData?.authorization_date ?? ""}
          canRecord={canRecord}
          initialTaxType={taxTypeFilter === "TNCN" ? "TNCN" : "VAT"}
          initialProjectId={projectFilter || ""}
          initialPartnerKind={
            partnerKindFilter === "VENDOR" || partnerKindFilter === "COLLABORATOR"
              ? partnerKindFilter
              : "ALL"
          }
          initialPartnerId={vendorFilter || ""}
          initialPeriodId={periodFilter.mode === "period" ? periodFilter.period_id : ""}
          initialStatusFilter={taxStatusFilter === "settled" ? "PAID" : "UNPAID"}
          onChanged={() => setReloadNonce((n) => n + 1)}
        />
      ) : null}
    </PageShell>
  );
}
