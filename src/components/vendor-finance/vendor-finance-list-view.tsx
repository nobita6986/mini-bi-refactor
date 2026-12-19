"use client";

import { useEffect, useId, useMemo, useState, type FormEvent, type KeyboardEvent } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  AlertTriangle,
  ArrowRight,
  BarChart3,
  Building2,
  CalendarClock,
  ChevronDown,
  ChevronUp,
  Download,
  Layers,
  Receipt,
  RefreshCw,
  Scale,
  Search,
  Settings2,
  Upload,
  Wallet,
  X,
} from "lucide-react";

import { Alert } from "@/components/ui/alert";
import { StatusBadge } from "@/components/ui/badge";
import { Button, buttonClasses } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { CatalogFilterCombobox, type CatalogFilterOption } from "@/components/ui/catalog-filter-combobox";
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
import {
  FinanceAccountingPeriodManagerDialog,
  FinancePeriodFilterControls,
  resolveCurrentMonthRangeFromIso,
  type FinancePeriodFilterSelection,
} from "@/components/vendor-finance/finance-accounting-periods-controls";
import { VendorFinanceBulkImportDialog } from "@/components/vendor-finance/vendor-finance-bulk-import-dialog";
import { VendorFinanceTaxSettlementDialog } from "@/components/vendor-finance/vendor-finance-tax-settlement-dialog";
import { filterCatalogSearchOptions } from "@/lib/direct-entry/catalog-search";
import { moveTypeaheadIndex, typeaheadKeyAction } from "@/lib/direct-entry/typeahead";
import type {
  VendorFinanceActiveFilter,
  VendorFinanceActorContextOptionsResponse,
  VendorFinanceBalanceFilter,
  VendorFinanceContractTypeFilter,
  VendorFinanceGroupBy,
  VendorFinanceLedgerScopeFilter,
  VendorFinanceListSubLedgerItem,
  VendorFinancePartnerKind,
  VendorFinancePartnerKindFilter,
  VendorFinanceProjectSubLedgerItem,
  VendorFinanceTaxType,
  VendorFinanceTaxTypeFilter,
  VendorFinanceVendorListResponse,
} from "@/lib/vendor-finance/vendor-finance-contract";
import {
  ACTIVE_FILTER_LABELS_VI,
  BALANCE_FILTER_LABELS_VI,
  buildUpdatePartnerTaxTypeRequest,
  buildUpdatePartnerTaxTypeUrl,
  buildVendorExportUrl,
  buildVendorFinanceContextUrl,
  buildVendorListUrl,
  classifyVendorFinanceError,
  computeTotalCostMinor,
  CONTRACT_TYPE_BADGE_TONES,
  CONTRACT_TYPE_FILTER_LABELS_VI,
  CONTRACT_TYPE_LABELS_VI,
  createClientIdempotencyKey,
  formatAggregatedVndMinor,
  formatPartnerKindLabelVi,
  formatSignedVndDelta,
  formatTaxPayeeLabelVi,
  formatTaxRateBpsInputString,
  formatTaxRateBpsPercent,
  formatTaxTypeLabelVi,
  formatVendorBalancePresentation,
  formatVietnamDateLabel,
  formatVndMinor,
  GROUP_BY_LABELS_VI,
  isUsableVendorFinanceExportBlob,
  LEDGER_SCOPE_FILTER_LABELS_VI,
  parsePeriodSelectionFromSearch,
  parseTaxRatePercentToBps,
  parseUpdatePartnerTaxTypeEnvelope,
  parseVendorFinanceContextEnvelope,
  parseVendorListEnvelope,
  PARTNER_KIND_FILTER_LABELS_VI,
  resolveVendorFinanceExportFilename,
  TAX_TYPE_FILTER_LABELS_VI,
  validateUiCalendarDate,
  validateUiSearchInput,
  VFIN_UI_ACTIVE_FILTERS,
  VFIN_UI_BALANCE_FILTERS,
  VFIN_UI_CONTRACT_TYPE_FILTERS,
  VFIN_UI_GROUP_BY_OPTIONS,
  VFIN_UI_LEDGER_SCOPE_FILTERS,
  VFIN_UI_MAX_SEARCH_LENGTH,
  VFIN_UI_PARTNER_KIND_FILTERS,
  VFIN_UI_REFERENCE_TOTAL_LABEL_VI,
  VFIN_UI_TAX_TYPE_FILTERS,
} from "@/lib/vendor-finance/ui-model";

const PAGE_SIZE = 25;
const ZERO_BIGINT = BigInt(0);

export type VendorListPeriodRequest = { mode: "current" } | FinancePeriodFilterSelection;

type PartnerSearchOption = {
  id: string;
  displayName: string;
  kindLabel: "" | "Vendor" | "CTV";
  label: string;
  keywords?: string;
};

export function parseInitialVendorListPeriodFromSearch(search: string): VendorListPeriodRequest {
  if (!search) return { mode: "current" };
  return parsePeriodSelectionFromSearch(search) ?? { mode: "current" };
}

export function validateCustomPeriodRequest(req: VendorListPeriodRequest): string | null {
  if (
    req.mode === "custom" &&
    (!validateUiCalendarDate(req.from_date).ok ||
      !validateUiCalendarDate(req.to_date).ok ||
      req.from_date > req.to_date)
  ) {
    return "Khoảng Từ ngày – Đến ngày không hợp lệ. Vui lòng chọn Từ ngày ≤ Đến ngày.";
  }
  return null;
}

export function toPeriodUrlApiParams(req: VendorListPeriodRequest): {
  period_mode: "all" | "current" | "period" | "month" | "custom";
  period_id?: string | null;
  month?: string | null;
  from_date?: string | null;
  to_date?: string | null;
} {
  if (req.mode === "current") {
    return { period_mode: "current" };
  }
  if (req.mode === "all") {
    return { period_mode: "all" };
  }
  if (req.mode === "period") {
    return { period_mode: "period", period_id: req.period_id };
  }
  if (req.mode === "month") {
    return { period_mode: "month", month: req.month };
  }
  return { period_mode: "custom", from_date: req.from_date, to_date: req.to_date };
}

export function isDormantSettledSubLedger(sub: {
  opening_balance_minor?: string;
  period_payable_minor?: string;
  period_paid_minor?: string;
  period_tax_minor?: string;
  unpaid_tax_minor?: string;
  current_balance_minor: string;
  overdue_payable_minor?: string;
  overdue_entry_count?: number;
}): boolean {
  return (
    BigInt(sub.opening_balance_minor ?? "0") === ZERO_BIGINT &&
    BigInt(sub.period_payable_minor ?? "0") === ZERO_BIGINT &&
    BigInt(sub.period_paid_minor ?? "0") === ZERO_BIGINT &&
    BigInt(sub.period_tax_minor ?? "0") === ZERO_BIGINT &&
    BigInt(sub.unpaid_tax_minor ?? "0") === ZERO_BIGINT &&
    BigInt(sub.current_balance_minor) === ZERO_BIGINT &&
    BigInt(sub.overdue_payable_minor ?? "0") === ZERO_BIGINT &&
    (sub.overdue_entry_count ?? 0) === 0
  );
}

export function partitionSubLedgersByActivity<
  T extends {
    opening_balance_minor?: string;
    period_payable_minor?: string;
    period_paid_minor?: string;
    period_tax_minor?: string;
    unpaid_tax_minor?: string;
    current_balance_minor: string;
    overdue_payable_minor?: string;
    overdue_entry_count?: number;
  },
>(items: readonly T[]): {
  visibleByDefault: readonly T[];
  collapsibleSettled: readonly T[];
} {
  const active: T[] = [];
  const settled: T[] = [];
  for (const item of items) {
    if (isDormantSettledSubLedger(item)) {
      settled.push(item);
    } else {
      active.push(item);
    }
  }
  // Never hide a sole sub-ledger behind a 1-item toggle button.
  if (settled.length === 0 || (active.length === 0 && settled.length === 1)) {
    return { visibleByDefault: items, collapsibleSettled: [] };
  }
  return { visibleByDefault: active, collapsibleSettled: settled };
}

function appendActivePeriodDeepLinkParams(
  sp: URLSearchParams,
  selection: FinancePeriodFilterSelection,
): void {
  if (selection.mode === "period") {
    sp.set("periodId", selection.period_id);
  } else if (selection.mode === "month") {
    sp.set("month", selection.month);
  } else if (selection.mode === "custom") {
    sp.set("fromDate", selection.from_date);
    sp.set("toDate", selection.to_date);
  }
}

function buildPartnerBaseHref(
  partnerId: string,
  partnerKind: VendorFinancePartnerKind | null | undefined,
  selection: FinancePeriodFilterSelection,
): string {
  const sp = new URLSearchParams();
  if (partnerKind === "COLLABORATOR") {
    sp.set("partner_kind", "COLLABORATOR");
  }
  appendActivePeriodDeepLinkParams(sp, selection);
  const qs = sp.toString();
  const base = `/finance/vendors/${encodeURIComponent(partnerId)}`;
  return qs ? `${base}?${qs}` : base;
}

function buildSubLedgerHref(
  vendorId: string,
  sub: Pick<
    VendorFinanceListSubLedgerItem,
    "ledger_scope" | "project_id" | "accountant_ref" | "contract_type"
  >,
  partnerKind: VendorFinancePartnerKind | null | undefined,
  selection: FinancePeriodFilterSelection,
): string {
  const sp = new URLSearchParams();
  if (partnerKind === "COLLABORATOR") {
    sp.set("partner_kind", "COLLABORATOR");
  }
  sp.set("ledgerScope", sub.ledger_scope);
  if (sub.project_id) {
    sp.set("projectId", sub.project_id);
  }
  if (sub.accountant_ref) {
    sp.set("accountantRef", sub.accountant_ref);
  }
  sp.set("contractType", sub.contract_type);
  appendActivePeriodDeepLinkParams(sp, selection);
  return `/finance/vendors/${encodeURIComponent(vendorId)}?${sp.toString()}`;
}

function buildPaidSettlementTitle(sub: {
  period_payment_minor?: string;
  period_advance_offset_minor?: string;
}): string | undefined {
  const cashBig = BigInt(sub.period_payment_minor ?? "0");
  const offsetBig = BigInt(sub.period_advance_offset_minor ?? "0");
  if (offsetBig === ZERO_BIGINT) return undefined;
  return `Chi trả tiền: ${formatVndMinor(cashBig.toString())} · Khấu trừ ứng: ${formatVndMinor(offsetBig.toString())}`;
}

const LIST_TH_CLASS = `${DATA_TABLE_TH_CLASS} !px-2 !py-2.5 text-[11px] leading-tight !text-center align-middle`;
const LIST_TD_CLASS = `${DATA_TABLE_TD_CLASS} !px-2 !py-2.5 align-middle`;

export function VendorFinanceListView({
  initialCanRecord = false,
  initialCanReconcile = false,
  initialCanManageProjectAssignments = false,
}: {
  initialCanRecord?: boolean;
  initialCanReconcile?: boolean;
  initialCanManageProjectAssignments?: boolean;
}) {
  const notify = useNotify();
  const searchParams = useSearchParams();
  const initialSearchString = searchParams.toString();
  const searchInputId = useId();
  const partnerKindSelectId = useId();
  const taxTypeSelectId = useId();
  const projectSelectId = useId();
  const accountantSelectId = useId();
  const contractTypeSelectId = useId();
  const scopeSelectId = useId();
  const activeSelectId = useId();
  const balanceSelectId = useId();
  const taxDialogDescId = useId();
  const taxDialogSelectId = useId();
  const taxDialogRateId = useId();
  const taxDialogReasonId = useId();

  const [searchInput, setSearchInput] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [partnerDropdownOpen, setPartnerDropdownOpen] = useState(false);
  const [partnerDropdownDirty, setPartnerDropdownDirty] = useState(false);
  const [partnerActiveIndex, setPartnerActiveIndex] = useState(-1);
  const partnerListboxId = searchInputId + "-listbox";
  const [partnerKindFilter, setPartnerKindFilter] =
    useState<VendorFinancePartnerKindFilter>("ALL");
  const [taxTypeFilter, setTaxTypeFilter] = useState<VendorFinanceTaxTypeFilter>("all");
  const [groupBy, setGroupBy] = useState<VendorFinanceGroupBy>(() => {
    const sp = new URLSearchParams(initialSearchString);
    const raw = sp.get("groupBy") ?? sp.get("group_by");
    return raw === "project" ? "project" : "partner";
  });
  const [includeTax, setIncludeTax] = useState<boolean>(() => {
    const sp = new URLSearchParams(initialSearchString);
    const raw = sp.get("includeTax") ?? sp.get("include_tax");
    return raw !== "0" && raw !== "false";
  });
  const [periodRequest, setPeriodRequest] = useState<VendorListPeriodRequest>(() =>
    parseInitialVendorListPeriodFromSearch(initialSearchString),
  );
  const [expandedSettledKeys, setExpandedSettledKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [overdueOnly, setOverdueOnly] = useState(false);
  const [projectFilter, setProjectFilter] = useState("");
  const [accountantFilter, setAccountantFilter] = useState("");
  const [contractTypeFilter, setContractTypeFilter] =
    useState<VendorFinanceContractTypeFilter>("all");
  const [ledgerScopeFilter, setLedgerScopeFilter] =
    useState<VendorFinanceLedgerScopeFilter>("all");
  const [activeFilter, setActiveFilter] = useState<VendorFinanceActiveFilter>("all");
  const [balanceFilter, setBalanceFilter] = useState<VendorFinanceBalanceFilter>("all");
  const [page, setPage] = useState(1);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [periodManagerOpen, setPeriodManagerOpen] = useState(false);
  const [bulkImportOpen, setBulkImportOpen] = useState(false);
  const [taxSettlementOpen, setTaxSettlementOpen] = useState(false);
  const [taxSettlementPreset, setTaxSettlementPreset] = useState<{
    taxType: VendorFinanceTaxType;
    partnerKind: VendorFinancePartnerKindFilter;
    partnerId: string;
  }>({
    taxType: "VAT",
    partnerKind: "ALL",
    partnerId: "",
  });

  const [editingTaxTarget, setEditingTaxTarget] = useState<{
    partnerId: string;
    partnerKind: VendorFinancePartnerKind;
    displayName: string;
  } | null>(null);
  const [taxTypeDraft, setTaxTypeDraft] = useState<"UNCLASSIFIED" | VendorFinanceTaxType>(
    "UNCLASSIFIED",
  );
  const [taxRateInputDraft, setTaxRateInputDraft] = useState("0");
  const [taxReasonDraft, setTaxReasonDraft] = useState("");
  const [taxIdempotencyKey, setTaxIdempotencyKey] = useState(() =>
    createClientIdempotencyKey(),
  );
  const [taxSubmitting, setTaxSubmitting] = useState(false);
  const [taxError, setTaxError] = useState<string | null>(null);

  const [contextData, setContextData] =
    useState<VendorFinanceActorContextOptionsResponse | null>(null);
  const [data, setData] = useState<VendorFinanceVendorListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportBanner, setExportBanner] = useState<{
    tone: "success" | "error";
    message: string;
  } | null>(null);

  const todayIso =
    data?.authorization_date ??
    contextData?.authorization_date ??
    new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Ho_Chi_Minh" }).format(new Date());

  const periodsForFilter = useMemo(() => {
    const base = contextData?.periods ?? [];
    const pw = data?.period_window;
    if (
      pw?.mode === "period" &&
      pw.period_id &&
      pw.period_code &&
      pw.label &&
      pw.start_date &&
      pw.end_date &&
      pw.status &&
      !base.some((p) => p.period_id === pw.period_id)
    ) {
      return [
        {
          period_id: pw.period_id,
          period_code: pw.period_code,
          label: pw.label,
          start_date: pw.start_date,
          end_date: pw.end_date,
          status: pw.status,
        },
        ...base,
      ];
    }
    return base;
  }, [contextData?.periods, data?.period_window]);

  const effectivePeriodSelection = useMemo<FinancePeriodFilterSelection>(() => {
    if (periodRequest.mode !== "current") {
      return periodRequest;
    }
    const pw = data?.period_window;
    if (pw) {
      if (pw.mode === "period" && pw.period_id) {
        return { mode: "period", period_id: pw.period_id };
      }
      if (pw.mode === "month" && pw.month) {
        return { mode: "month", month: pw.month };
      }
      if (pw.mode === "custom" && pw.start_date && pw.end_date) {
        return { mode: "custom", from_date: pw.start_date, to_date: pw.end_date };
      }
      if (pw.mode === "all") {
        return { mode: "all" };
      }
    }
    const periods = contextData?.periods ?? [];
    const coveringOpen = periods.find(
      (p) => p.status === "OPEN" && p.start_date <= todayIso && p.end_date >= todayIso,
    );
    if (coveringOpen) {
      return { mode: "period", period_id: coveringOpen.period_id };
    }
    const anyOpen = periods.find((p) => p.status === "OPEN");
    if (anyOpen) {
      return { mode: "period", period_id: anyOpen.period_id };
    }
    return { mode: "month", month: resolveCurrentMonthRangeFromIso(todayIso).month };
  }, [periodRequest, data?.period_window, contextData?.periods, todayIso]);

  const isAllTimePeriod =
    data?.period_window?.mode === "all" ||
    (!data?.period_window && effectivePeriodSelection.mode === "all");
  const payableMetricLabel = isAllTimePeriod ? "Tổng nợ PS" : "Nợ trong kỳ";

  useEffect(() => {
    if (typeof window === "undefined") return;
    const sp = new URLSearchParams(window.location.search);
    sp.delete("periodMode");
    sp.delete("period_mode");
    sp.delete("periodId");
    sp.delete("period_id");
    sp.delete("month");
    sp.delete("fromDate");
    sp.delete("from_date");
    sp.delete("toDate");
    sp.delete("to_date");
    sp.delete("groupBy");
    sp.delete("group_by");
    sp.delete("includeTax");
    sp.delete("include_tax");
    if (groupBy !== "partner") {
      sp.set("groupBy", groupBy);
    }
    if (!includeTax) {
      sp.set("includeTax", "0");
    }
    if (periodRequest.mode === "all") {
      sp.set("periodMode", "all");
    } else if (periodRequest.mode === "period") {
      sp.set("periodId", periodRequest.period_id);
    } else if (periodRequest.mode === "month") {
      sp.set("month", periodRequest.month);
    } else if (periodRequest.mode === "custom") {
      sp.set("fromDate", periodRequest.from_date);
      sp.set("toDate", periodRequest.to_date);
    }
    const qs = sp.toString();
    const nextUrl = qs ? `${window.location.pathname}?${qs}` : window.location.pathname;
    const curUrl = `${window.location.pathname}${window.location.search}`;
    if (nextUrl !== curUrl) {
      window.history.replaceState(null, "", nextUrl);
    }
  }, [periodRequest, groupBy, includeTax]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(searchInput);
      setPage(1);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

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
        if (!res.ok || cancelled) return;
        const json: unknown = await res.json().catch(() => null);
        if (cancelled) return;
        const parsed = parseVendorFinanceContextEnvelope(json);
        if (parsed) {
          setContextData(parsed);
        }
      } catch {
        // Context filter options are supplementary; primary list fetch handles errors.
      }
    }

    void loadContext();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [reloadNonce]);

  useEffect(() => {
    const searchCheck = validateUiSearchInput(debouncedSearch);
    let cancelled = false;
    const controller = new AbortController();

    async function fetchList() {
      await Promise.resolve();
      if (cancelled) return;

      if (!searchCheck.ok) {
        setErrorMsg(searchCheck.message);
        setLoading(false);
        return;
      }

      const customPeriodErr = validateCustomPeriodRequest(periodRequest);
      if (customPeriodErr) {
        setErrorMsg(customPeriodErr);
        setLoading(false);
        return;
      }

      setLoading(true);
      setErrorMsg(null);

      try {
        const url = buildVendorListUrl({
          search: searchCheck.search,
          partner_kind: partnerKindFilter,
          tax_type: taxTypeFilter,
          group_by: groupBy,
          overdue_only: overdueOnly,
          project_id: projectFilter || null,
          accountant_ref: accountantFilter || null,
          ledger_scope: ledgerScopeFilter,
          contract_type: contractTypeFilter,
          active: activeFilter,
          balance_filter: balanceFilter,
          ...toPeriodUrlApiParams(periodRequest),
          page,
          page_size: PAGE_SIZE,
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

        const parsed = parseVendorListEnvelope(json);
        if (!parsed) {
          setErrorMsg("Dữ liệu danh sách tài chính Vendor từ máy chủ không đúng chuẩn hợp đồng.");
          setLoading(false);
          return;
        }

        setData(parsed);
        setLoading(false);
      } catch (err) {
        if (cancelled || (err instanceof DOMException && err.name === "AbortError")) {
          return;
        }
        setErrorMsg("Không thể tải danh sách tài chính Vendor do lỗi kết nối mạng.");
        setLoading(false);
      }
    }

    void fetchList();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [
    debouncedSearch,
    partnerKindFilter,
    taxTypeFilter,
    groupBy,
    overdueOnly,
    projectFilter,
    accountantFilter,
    contractTypeFilter,
    ledgerScopeFilter,
    activeFilter,
    balanceFilter,
    periodRequest,
    page,
    reloadNonce,
  ]);

  const canRecord = data ? data.allowed_actions.can_record : initialCanRecord;
  const canReconcile = data ? data.allowed_actions.can_reconcile : initialCanReconcile;
  const canManageProjectAssignments = data
    ? data.allowed_actions.can_manage_project_assignments
    : initialCanManageProjectAssignments;
  const canManagePeriods =
    data?.allowed_actions.can_manage_periods === true || canManageProjectAssignments;
  const canManagePartnerTaxType =
    (data?.allowed_actions.can_manage_partner_tax_type ??
      contextData?.allowed_actions.can_manage_partner_tax_type) === true;
  const canViewSharedAdvance = data?.allowed_actions.can_view_shared_advance === true;
  const visibilityScope = data?.allowed_actions.visibility_scope ?? "PROJECT_SCOPED";
  const activeAssignedProjectCount = data?.allowed_actions.active_assigned_project_count ?? 0;

  const summary = data?.summary ?? null;
  const projectFilterOptions = useMemo<CatalogFilterOption[]>(
    () =>
      (contextData?.projects ?? []).map((proj) => ({
        id: proj.project_id,
        label: proj.display_name,
        keywords: proj.project_id,
      })),
    [contextData?.projects],
  );
  const partnerSearchOptions = useMemo<PartnerSearchOption[]>(() => {
    const seenIds = new Set<string>();
    const items: PartnerSearchOption[] = [];

    if (partnerKindFilter === "ALL" || partnerKindFilter === "VENDOR") {
      for (const vendor of contextData?.vendors ?? []) {
        if (seenIds.has(vendor.vendor_id)) continue;
        seenIds.add(vendor.vendor_id);
        items.push({
          id: vendor.vendor_id,
          displayName: vendor.display_name,
          kindLabel: "Vendor",
          label: `[Vendor] ${vendor.display_name}`,
          keywords: `${vendor.vendor_id} ${vendor.display_name}`,
        });
      }
    }

    if (partnerKindFilter === "ALL" || partnerKindFilter === "COLLABORATOR") {
      for (const collaborator of contextData?.collaborators ?? []) {
        if (seenIds.has(collaborator.collaborator_id)) continue;
        seenIds.add(collaborator.collaborator_id);
        items.push({
          id: collaborator.collaborator_id,
          displayName: collaborator.display_name,
          kindLabel: "CTV",
          label: `[CTV] ${collaborator.display_name}`,
          keywords: `${collaborator.collaborator_id} ${collaborator.display_name}`,
        });
      }
    }

    items.sort((a, b) => a.displayName.localeCompare(b.displayName, "vi"));
    return [
      { id: "", displayName: "", kindLabel: "", label: "Tất cả Vendor / CTV" },
      ...items,
    ];
  }, [contextData?.vendors, contextData?.collaborators, partnerKindFilter]);
  const visiblePartnerOptions = useMemo(
    () =>
      partnerDropdownDirty
        ? filterCatalogSearchOptions(partnerSearchOptions, searchInput)
        : partnerSearchOptions,
    [partnerDropdownDirty, partnerSearchOptions, searchInput],
  );
  const activePartnerOption =
    partnerActiveIndex >= 0 && partnerActiveIndex < visiblePartnerOptions.length
      ? visiblePartnerOptions[partnerActiveIndex]
      : undefined;

  const choosePartnerOption = (opt: PartnerSearchOption) => {
    const nextValue =
      opt.id === "" ? "" : opt.displayName.slice(0, VFIN_UI_MAX_SEARCH_LENGTH);
    setSearchInput(nextValue);
    setDebouncedSearch(nextValue);
    setPage(1);
    setPartnerDropdownOpen(false);
    setPartnerDropdownDirty(false);
    setPartnerActiveIndex(-1);
  };

  const handlePartnerSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    const action = typeaheadKeyAction(event.key, event.nativeEvent.isComposing);
    if (action === null || action === "ignore") return;
    if (action === "up" || action === "down") {
      event.preventDefault();
      setPartnerDropdownOpen(true);
      setPartnerActiveIndex((index) =>
        moveTypeaheadIndex(index, visiblePartnerOptions.length, action),
      );
    } else if (action === "commit") {
      if (partnerDropdownOpen && activePartnerOption) {
        event.preventDefault();
        choosePartnerOption(activePartnerOption);
      }
    } else if (action === "close" || action === "tab") {
      setPartnerDropdownOpen(false);
      setPartnerActiveIndex(-1);
    }
  };
  const pageCount = data ? Math.max(1, Math.ceil(data.total / data.page_size)) : 1;
  const hasActiveFilters =
    searchInput.trim().length > 0 ||
    partnerKindFilter !== "ALL" ||
    taxTypeFilter !== "all" ||
    overdueOnly ||
    projectFilter !== "" ||
    accountantFilter !== "" ||
    contractTypeFilter !== "all" ||
    ledgerScopeFilter !== "all" ||
    activeFilter !== "all" ||
    balanceFilter !== "all" ||
    periodRequest.mode !== "current";

  const handleResetFilters = () => {
    setSearchInput("");
    setDebouncedSearch("");
    setPartnerKindFilter("ALL");
    setTaxTypeFilter("all");
    setOverdueOnly(false);
    setProjectFilter("");
    setAccountantFilter("");
    setContractTypeFilter("all");
    setLedgerScopeFilter("all");
    setActiveFilter("all");
    setBalanceFilter("all");
    setPeriodRequest({ mode: "current" });
    setExpandedSettledKeys(new Set());
    setPage(1);
  };

  const toggleSettledGroup = (groupKey: string) => {
    setExpandedSettledKeys((prev) => {
      const next = new Set(prev);
      if (next.has(groupKey)) {
        next.delete(groupKey);
      } else {
        next.add(groupKey);
      }
      return next;
    });
  };

  const openEditTaxTypeDialog = (vendor: {
    partner_id?: string;
    vendor_id: string;
    partner_kind?: VendorFinancePartnerKind;
    display_name: string;
    tax_type?: VendorFinanceTaxType | null;
    default_tax_rate_bps?: number;
  }) => {
    const partnerId = vendor.partner_id ?? vendor.vendor_id;
    const partnerKind = vendor.partner_kind ?? "VENDOR";
    setEditingTaxTarget({
      partnerId,
      partnerKind,
      displayName: vendor.display_name,
    });
    setTaxTypeDraft(vendor.tax_type ?? "UNCLASSIFIED");
    setTaxRateInputDraft(formatTaxRateBpsInputString(vendor.default_tax_rate_bps ?? 0));
    setTaxReasonDraft("");
    setTaxIdempotencyKey(createClientIdempotencyKey());
    setTaxError(null);
  };

  const openTaxSettlementDialogFor = (preset?: {
    taxType?: VendorFinanceTaxType;
    partnerKind?: VendorFinancePartnerKindFilter;
    partnerId?: string;
  }) => {
    setTaxSettlementPreset({
      taxType: preset?.taxType ?? (taxTypeFilter === "TNCN" ? "TNCN" : "VAT"),
      partnerKind: preset?.partnerKind ?? partnerKindFilter,
      partnerId: preset?.partnerId ?? "",
    });
    setTaxSettlementOpen(true);
  };

  const handleSubmitTaxType = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!editingTaxTarget || taxSubmitting) return;
    setTaxError(null);

    const nextTaxType: VendorFinanceTaxType | null =
      taxTypeDraft === "UNCLASSIFIED" ? null : taxTypeDraft;
    let parsedRateBps = 0;
    if (nextTaxType !== null) {
      const rateRes = parseTaxRatePercentToBps(taxRateInputDraft);
      if (!rateRes.ok) {
        setTaxError(rateRes.message);
        return;
      }
      parsedRateBps = rateRes.bps;
    }
    const built = buildUpdatePartnerTaxTypeRequest({
      partner_kind: editingTaxTarget.partnerKind,
      tax_type: nextTaxType,
      default_tax_rate_bps: parsedRateBps,
      reason: taxReasonDraft,
      idempotency_key: taxIdempotencyKey,
    });
    if (!built.ok) {
      setTaxError(built.message);
      return;
    }

    setTaxSubmitting(true);
    try {
      const res = await fetch(buildUpdatePartnerTaxTypeUrl(editingTaxTarget.partnerId), {
        method: "POST",
        headers: built.request.headers,
        body: JSON.stringify(built.request.body),
      });
      const json: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        const classified = classifyVendorFinanceError(json, res.status);
        if (classified.shouldRotateIdempotencyKey) {
          setTaxIdempotencyKey(createClientIdempotencyKey());
        }
        setTaxError(classified.message);
        setTaxSubmitting(false);
        return;
      }
      const parsed = parseUpdatePartnerTaxTypeEnvelope(json);
      if (!parsed) {
        setTaxError("Phản hồi cập nhật loại thuế không hợp lệ.");
        setTaxSubmitting(false);
        return;
      }
      setTaxSubmitting(false);
      setEditingTaxTarget(null);
      notify.success({
        title: `Đã cập nhật loại thuế: ${formatTaxTypeLabelVi(parsed.tax_type)}${
          parsed.tax_type && (parsed.default_tax_rate_bps ?? 0) > 0
            ? ` (${formatTaxRateBpsPercent(parsed.default_tax_rate_bps)})`
            : ""
        }`,
        description: `${parsed.display_name} (${parsed.partner_id})`,
      });
      setReloadNonce((n) => n + 1);
    } catch {
      setTaxError("Mất kết nối mạng khi cập nhật loại thuế đối tác.");
      setTaxSubmitting(false);
    }
  };

  const handleExportExcel = async () => {
    if (exporting) return;
    const searchCheck = validateUiSearchInput(searchInput);
    if (!searchCheck.ok) {
      setExportBanner({ tone: "error", message: searchCheck.message });
      return;
    }
    const customPeriodErr = validateCustomPeriodRequest(periodRequest);
    if (customPeriodErr) {
      setExportBanner({ tone: "error", message: customPeriodErr });
      return;
    }

    setExporting(true);
    setExportBanner(null);

    try {
      const exportUrl = buildVendorExportUrl({
        search: searchCheck.search,
        partner_kind: partnerKindFilter,
        tax_type: taxTypeFilter,
        group_by: groupBy,
        overdue_only: overdueOnly,
        project_id: projectFilter || null,
        accountant_ref: accountantFilter || null,
        ledger_scope: ledgerScopeFilter,
        contract_type: contractTypeFilter,
        active: activeFilter,
        balance_filter: balanceFilter,
        include_tax: includeTax,
        ...toPeriodUrlApiParams(periodRequest),
      });

      const res = await fetch(exportUrl, {
        method: "GET",
        cache: "no-store",
      });

      if (!res.ok) {
        const json: unknown = await res.json().catch(() => null);
        const classified = classifyVendorFinanceError(json, res.status);
        setExportBanner({ tone: "error", message: classified.message });
        setExporting(false);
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
        setExporting(false);
        return;
      }

      const filename = resolveVendorFinanceExportFilename(
        res.headers.get("content-disposition"),
        data?.authorization_date,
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
        message: `Đã xuất tệp Excel "${filename}" theo toàn bộ điều kiện lọc hiện hành.`,
      });
    } catch {
      setExportBanner({
        tone: "error",
        message: "Không thể xuất danh sách Excel do lỗi kết nối mạng. Vui lòng thử lại.",
      });
    } finally {
      setExporting(false);
    }
  };

  const renderPartnerSubLedgerCard = (
    partnerId: string,
    partnerKind: VendorFinancePartnerKind,
    sub: VendorFinanceListSubLedgerItem,
    idx: number,
  ) => {
    const subBal = formatVendorBalancePresentation({
      current_balance_minor: sub.current_balance_minor,
      balance_direction: sub.balance_direction,
      entry_count: sub.entry_count,
      has_opening_entry: sub.has_opening_entry,
    });
    const subKey = `${sub.ledger_scope}:${sub.project_id ?? "legacy"}:${sub.accountant_ref ?? idx}:${sub.contract_type}`;
    const openingMinor = sub.opening_balance_minor ?? "0";
    const openingBig = BigInt(openingMinor);
    const payableMinor = sub.period_payable_minor ?? "0";
    const payableBig = BigInt(payableMinor);
    const paidMinor = sub.period_paid_minor ?? "0";
    const paidBig = BigInt(paidMinor);
    const closingLabel = sub.balance_direction === "ADVANCE" ? "Dư ứng sổ" : "Còn nợ";
    const paidTooltip = buildPaidSettlementTitle(sub);

    return (
      <Link
        key={subKey}
        data-testid="vfin-subledger-card"
        href={buildSubLedgerHref(
          partnerId,
          sub,
          partnerKind,
          effectivePeriodSelection,
        )}
        className="block rounded-lg border border-border bg-surface-muted/40 px-2.5 py-2 text-left text-xs transition-all duration-150 hover:border-primary/50 hover:bg-surface hover:shadow-2xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
      >
        <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
          <span className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5 leading-snug">
            <StatusBadge
              tone={CONTRACT_TYPE_BADGE_TONES[sub.contract_type]}
              className="shrink-0 whitespace-nowrap"
            >
              {CONTRACT_TYPE_LABELS_VI[sub.contract_type]}
            </StatusBadge>
            {BigInt(sub.overdue_payable_minor ?? "0") > ZERO_BIGINT ? (
              <StatusBadge tone="danger" className="shrink-0 whitespace-nowrap">
                Quá hạn ({sub.overdue_entry_count ?? 0})
              </StatusBadge>
            ) : null}
            {sub.ledger_scope === "LEGACY_UNALLOCATED" ? (
              <strong className="text-foreground break-words">
                Sổ lịch sử VFIN-01 (chưa gắn dự án)
              </strong>
            ) : (
              <span className="min-w-0 whitespace-normal break-words">
                <strong className="text-foreground">
                  {sub.project_display_name ?? sub.project_id}
                </strong>
                <span className="text-muted"> · KT: </span>
                <span className="font-medium text-foreground">
                  {sub.responsible_accountant_display_name ?? "—"}
                </span>
              </span>
            )}
          </span>
          {!isAllTimePeriod && openingBig !== ZERO_BIGINT ? (
            <span
              data-testid="vfin-subledger-opening"
              className="shrink-0 whitespace-nowrap font-mono text-[11px] tabular-nums text-muted"
            >
              Đầu kỳ: {formatSignedVndDelta(openingMinor)}
            </span>
          ) : null}
        </div>

        <div className="mt-1.5 grid grid-cols-1 gap-1 border-t border-border/60 pt-1.5 font-mono tabular-nums sm:grid-cols-3 sm:gap-2">
          <div className="flex min-w-0 items-baseline justify-between gap-2 sm:block sm:text-right">
            <span className="font-sans text-[10px] font-medium leading-tight text-muted sm:block">
              {payableMetricLabel}
            </span>
            <span
              data-testid="vfin-subledger-period-payable"
              className={`whitespace-nowrap text-xs leading-snug sm:block ${
                payableBig !== ZERO_BIGINT ? "font-medium text-[var(--navy)]" : "text-muted"
              }`}
            >
              {formatVndMinor(payableMinor)}
            </span>
          </div>
          <div
            className="flex min-w-0 items-baseline justify-between gap-2 sm:block sm:text-right"
            title={paidTooltip}
          >
            <span className="font-sans text-[10px] font-medium leading-tight text-muted sm:block">
              Đã thanh toán
            </span>
            <span
              data-testid="vfin-subledger-period-paid"
              className={`whitespace-nowrap text-xs leading-snug sm:block ${
                paidBig > ZERO_BIGINT
                  ? "font-medium text-emerald-700 dark:text-emerald-400"
                  : paidBig < ZERO_BIGINT
                    ? "font-medium text-amber-700 dark:text-amber-300"
                    : "text-muted"
              }`}
            >
              {formatVndMinor(paidMinor)}
            </span>
          </div>
          <div className="flex min-w-0 items-baseline justify-between gap-2 sm:block sm:text-right">
            <span className="font-sans text-[10px] font-medium leading-tight text-muted sm:block">
              {closingLabel}
            </span>
            <span
              data-testid="vfin-subledger-closing"
              className={`whitespace-nowrap text-xs leading-snug font-semibold sm:block ${
                sub.balance_direction === "PAYABLE"
                  ? "text-amber-800 dark:text-amber-300"
                  : sub.balance_direction === "ADVANCE"
                    ? "text-sky-700 dark:text-sky-300"
                    : "text-muted"
              }`}
            >
              {subBal.signedText}
            </span>
          </div>
        </div>
      </Link>
    );
  };

  const renderProjectSubLedgerRow = (
    projectId: string,
    sub: VendorFinanceProjectSubLedgerItem,
    idx: number,
  ) => {
    const subBal = formatVendorBalancePresentation({
      current_balance_minor: sub.current_balance_minor,
      balance_direction: sub.balance_direction,
      entry_count: sub.entry_count,
      has_opening_entry: sub.entry_count > 0,
    });
    const subHref = buildSubLedgerHref(
      sub.partner_id,
      {
        ledger_scope: sub.ledger_scope,
        project_id: projectId,
        accountant_ref: sub.accountant_ref,
        contract_type: sub.contract_type,
      },
      sub.partner_kind,
      effectivePeriodSelection,
    );
    const openingMinor = sub.opening_balance_minor ?? "0";
    const openingBig = BigInt(openingMinor);
    const payableMinor = sub.period_payable_minor ?? "0";
    const payableBig = BigInt(payableMinor);
    const paidMinor = sub.period_paid_minor ?? "0";
    const paidBig = BigInt(paidMinor);
    const closingLabel = sub.balance_direction === "ADVANCE" ? "Dư ứng sổ" : "Còn nợ";
    const paidTooltip = buildPaidSettlementTitle(sub);

    return (
      <div
        key={`${sub.partner_kind}:${sub.partner_id}:${sub.accountant_ref ?? idx}:${sub.contract_type}`}
        data-testid="vfin-project-subledger-row"
        className="flex flex-col gap-2 px-4 py-2.5 text-xs hover:bg-surface-hover lg:flex-row lg:items-center lg:justify-between"
      >
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <StatusBadge tone={sub.partner_kind === "COLLABORATOR" ? "primary" : "neutral"}>
              {formatPartnerKindLabelVi(sub.partner_kind)}
            </StatusBadge>
            <StatusBadge tone="info">{formatTaxTypeLabelVi(sub.tax_type)}</StatusBadge>
            <StatusBadge tone={CONTRACT_TYPE_BADGE_TONES[sub.contract_type]}>
              {CONTRACT_TYPE_LABELS_VI[sub.contract_type]}
            </StatusBadge>
            <Link
              href={subHref}
              className="font-semibold text-foreground hover:text-primary hover:underline"
            >
              {sub.partner_display_name} ({sub.partner_id})
            </Link>
            <span className="text-muted">
              · KT: {sub.responsible_accountant_display_name ?? "—"}
            </span>
            {BigInt(sub.overdue_payable_minor) > ZERO_BIGINT ? (
              <StatusBadge tone="danger">
                Quá hạn {formatVndMinor(sub.overdue_payable_minor)} ({sub.overdue_entry_count})
              </StatusBadge>
            ) : null}
          </div>
          {!isAllTimePeriod && openingBig !== ZERO_BIGINT ? (
            <p
              data-testid="vfin-subledger-opening"
              className="font-mono text-[11px] tabular-nums text-muted"
            >
              Đầu kỳ: {formatSignedVndDelta(openingMinor)}
            </p>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 sm:justify-end">
          <div className="grid w-full grid-cols-1 gap-1 font-mono tabular-nums sm:w-auto sm:min-w-[22.5rem] sm:grid-cols-3 sm:gap-3 lg:min-w-[24rem]">
            <div className="flex items-baseline justify-between gap-2 sm:block sm:text-right">
              <span className="font-sans text-[10px] font-medium leading-tight text-muted sm:block">
                {payableMetricLabel}
              </span>
              <span
                data-testid="vfin-subledger-period-payable"
                className={`whitespace-nowrap text-xs sm:block ${
                  payableBig !== ZERO_BIGINT ? "font-medium text-[var(--navy)]" : "text-muted"
                }`}
              >
                {formatVndMinor(payableMinor)}
              </span>
            </div>
            <div
              className="flex items-baseline justify-between gap-2 sm:block sm:text-right"
              title={paidTooltip}
            >
              <span className="font-sans text-[10px] font-medium leading-tight text-muted sm:block">
                Đã thanh toán
              </span>
              <span
                data-testid="vfin-subledger-period-paid"
                className={`whitespace-nowrap text-xs sm:block ${
                  paidBig > ZERO_BIGINT
                    ? "font-medium text-emerald-700 dark:text-emerald-400"
                    : paidBig < ZERO_BIGINT
                      ? "font-medium text-amber-700 dark:text-amber-300"
                      : "text-muted"
                }`}
              >
                {formatVndMinor(paidMinor)}
              </span>
            </div>
            <div className="flex items-baseline justify-between gap-2 sm:block sm:text-right">
              <span className="font-sans text-[10px] font-medium leading-tight text-muted sm:block">
                {closingLabel}
              </span>
              <span
                data-testid="vfin-subledger-closing"
                className={`whitespace-nowrap text-xs font-semibold sm:block ${
                  sub.balance_direction === "PAYABLE"
                    ? "text-amber-800 dark:text-amber-300"
                    : sub.balance_direction === "ADVANCE"
                      ? "text-sky-700 dark:text-sky-300"
                      : "text-muted"
                }`}
              >
                {subBal.signedText}
              </span>
            </div>
          </div>

          <Link
            href={subHref}
            className={`${buttonClasses({ variant: "secondary", size: "sm" })} shrink-0`}
          >
            Mở sổ
            <ArrowRight className="h-3.5 w-3.5" aria-hidden />
          </Link>
        </div>
      </div>
    );
  };

  return (
    <PageShell dataTestId="vfin-vendor-list-page">
      <PageHeader
        title="Công nợ & Tạm ứng Vendor / CTV"
        actions={
          <>
            <Button
              variant="secondary"
              disabled={loading}
              onClick={() => setReloadNonce((n) => n + 1)}
            >
              <RefreshCw className="h-4 w-4" aria-hidden />
              Làm mới
            </Button>
            {canManagePeriods ? (
              <Button
                variant="secondary"
                data-testid="vfin-open-period-manager-btn"
                onClick={() => setPeriodManagerOpen(true)}
              >
                <CalendarClock className="h-4 w-4" aria-hidden />
                Quản lý kỳ công nợ
              </Button>
            ) : null}
            <Button
              variant="secondary"
              data-testid="vfin-open-tax-settlement-btn"
              disabled={loading}
              onClick={() => openTaxSettlementDialogFor()}
            >
              <Receipt className="h-4 w-4" aria-hidden />
              Quản lý nộp / TT Thuế
            </Button>
            {canRecord ? (
              <Button
                variant="secondary"
                data-testid="vfin-bulk-import-open-btn"
                disabled={loading}
                onClick={() => setBulkImportOpen(true)}
              >
                <Upload className="h-4 w-4" aria-hidden />
                Nhập Excel hàng loạt
              </Button>
            ) : null}
            <Button
              variant="secondary"
              data-testid="vfin-export-excel-btn"
              disabled={loading || exporting}
              loading={exporting}
              onClick={() => void handleExportExcel()}
            >
              <Download className="h-4 w-4" aria-hidden />
              {exporting ? "Đang xuất Excel…" : "Xuất Excel"}
            </Button>
            <Link
              href="/finance/reports"
              data-testid="vfin-monthly-report-cta"
              className={buttonClasses({ variant: "secondary", size: "md" })}
            >
              <BarChart3 className="h-4 w-4" aria-hidden />
              Báo cáo công nợ kỳ
            </Link>
            {canManageProjectAssignments ? (
              <Link
                href="/finance/project-assignments"
                data-testid="vfin-governance-cta"
                className={buttonClasses({ variant: "secondary", size: "md" })}
              >
                <Settings2 className="h-4 w-4" aria-hidden />
                Phân công & vai trò
              </Link>
            ) : null}
          </>
        }
      />

      {summary && BigInt(summary.total_overdue_payable_minor ?? "0") > ZERO_BIGINT ? (
        <Alert
          tone="warning"
          data-testid="vfin-overdue-warning"
          title={`Cảnh báo công nợ quá hạn: ${formatVndMinor(summary.total_overdue_payable_minor ?? "0")}`}
        >
          <p className="flex flex-wrap items-center gap-2 text-xs sm:text-sm">
            <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600" aria-hidden />
            <span>
              Có <strong>{summary.overdue_entry_count ?? 0}</strong> khoản phải trả đã quá hạn thanh toán
              trên <strong>{summary.partners_with_overdue_count ?? 0}</strong> đối tác trong phạm vi đang xem.
            </span>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => {
                setOverdueOnly((prev) => !prev);
                setPage(1);
              }}
            >
              {overdueOnly ? "Hiển thị tất cả" : "Lọc đối tác đang quá hạn"}
            </Button>
          </p>
        </Alert>
      ) : null}

      {data && visibilityScope === "PROJECT_SCOPED" && activeAssignedProjectCount === 0 ? (
        <Alert tone="info" title="Bạn chưa được phân công dự án đang hiệu lực">
          <p>
            Kế toán phụ trách dự án chỉ nhìn thấy và ghi nhận trên các dự án được giao (cùng các sổ
            lịch sử của chính bạn nếu từng bàn giao dự án). Vui lòng liên hệ Quản trị viên (Full
            Admin) để phân công kế toán dự án và khai báo liên kết Dự án – Vendor.
          </p>
        </Alert>
      ) : null}

      {/* Non-Netted Sub-Ledger KPI Summary */}
      {exportBanner ? (
        <Alert
          tone={exportBanner.tone === "error" ? "error" : "info"}
          role={exportBanner.tone === "error" ? "alert" : "status"}
          data-testid="vfin-export-feedback-banner"
          title={
            exportBanner.tone === "error"
              ? "Không thể xuất danh sách Excel"
              : "Xuất danh sách Excel thành công"
          }
        >
          <p>{exportBanner.message}</p>
        </Alert>
      ) : null}

      <section
        aria-label="Chỉ số tổng hợp công nợ Vendor (tách riêng phải trả, dư ứng từng sổ và số dư ứng dùng chung)"
        className={`grid grid-cols-1 gap-3 sm:grid-cols-2 ${canViewSharedAdvance ? "xl:grid-cols-5" : "xl:grid-cols-4"}`}
        data-testid="vfin-company-kpis"
      >
        <Card className="relative overflow-hidden p-4 border-border/80 transition-transform duration-150 hover:-translate-y-[1px]">
          <div className="absolute inset-x-0 top-0 h-[2px] bg-amber-500/85" aria-hidden />
          <div className="flex items-start justify-between gap-2">
            <p className="text-xs font-medium text-muted">
              {isAllTimePeriod ? "Tổng phải trả Vendor" : "Còn nợ phải trả cuối kỳ"}
            </p>
            <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-lg bg-amber-500/12 text-amber-700 dark:text-amber-300" aria-hidden>
              <Receipt className="h-3.5 w-3.5" />
            </span>
          </div>
          <p
            data-testid="vfin-kpi-payable"
            className="mt-1.5 whitespace-nowrap font-mono text-xl font-semibold tabular-nums text-[var(--navy)]"
          >
            {summary ? formatVndMinor(summary.total_payable_minor) : "—"}
          </p>
          {summary && summary.total_vendor_count > 0 ? (
            <div className="mt-2 h-1 w-full overflow-hidden rounded-full bg-amber-500/15" aria-hidden>
              <div
                className="h-full rounded-full bg-amber-500/80"
                style={{
                  width: `${Math.min(100, Math.round((summary.vendors_with_payable_count / summary.total_vendor_count) * 100))}%`,
                }}
              />
            </div>
          ) : null}
          <p className="mt-1.5 text-xs text-muted">
            {summary
              ? `${summary.vendors_with_payable_count} đối tác có sổ phải trả${
                  summary.total_period_payable_minor !== undefined
                    ? ` · ${payableMetricLabel}: ${formatVndMinor(summary.total_period_payable_minor)}`
                    : ""
                }`
              : "Đang tải dữ liệu…"}
          </p>
        </Card>

        {canViewSharedAdvance ? (
          <Card className="relative overflow-hidden p-4 border-primary/25 bg-primary/[0.03] transition-transform duration-150 hover:-translate-y-[1px]">
            <div className="absolute inset-x-0 top-0 h-[2px] bg-primary" aria-hidden />
            <div className="flex items-start justify-between gap-2">
              <p className="text-xs font-medium text-muted">Số dư ứng dùng chung</p>
              <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-lg bg-primary/12 text-primary" aria-hidden>
                <Wallet className="h-3.5 w-3.5" />
              </span>
            </div>
            <p
              data-testid="vfin-kpi-shared-advance"
              className="mt-1.5 whitespace-nowrap font-mono text-xl font-semibold tabular-nums text-primary"
            >
              {summary ? formatVndMinor(summary.total_shared_advance_minor ?? "0") : "—"}
            </p>
            <p className="mt-1.5 text-xs text-muted">
              Quỹ tạm ứng cấp Vendor (khấu trừ khi thanh toán)
            </p>
          </Card>
        ) : null}

        <Card className="relative overflow-hidden p-4 border-border/80 transition-transform duration-150 hover:-translate-y-[1px]">
          <div className="absolute inset-x-0 top-0 h-[2px] bg-sky-500/85" aria-hidden />
          <div className="flex items-start justify-between gap-2">
            <p className="text-xs font-medium text-muted">Tổng dư ứng theo sổ</p>
            <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-lg bg-sky-500/12 text-sky-700 dark:text-sky-300" aria-hidden>
              <Layers className="h-3.5 w-3.5" />
            </span>
          </div>
          <p
            data-testid="vfin-kpi-advance"
            className="mt-1.5 whitespace-nowrap font-mono text-xl font-semibold tabular-nums text-[var(--navy)]"
          >
            {summary ? formatVndMinor(summary.total_advance_minor) : "—"}
          </p>
          <p className="mt-1.5 text-xs text-muted">
            {summary
              ? `${summary.vendors_with_advance_count} đối tác có sổ dư ứng${
                  summary.total_period_paid_minor !== undefined
                    ? ` · Đã TT: ${formatVndMinor(summary.total_period_paid_minor)}`
                    : ""
                }`
              : "Đang tải dữ liệu…"}
          </p>
        </Card>

        <Card className="relative overflow-hidden p-4 border-border/80 transition-transform duration-150 hover:-translate-y-[1px]">
          <div className="absolute inset-x-0 top-0 h-[2px] bg-emerald-500/85" aria-hidden />
          <div className="flex items-start justify-between gap-2">
            <p className="text-xs font-medium text-muted">Vendor & Sổ dự án</p>
            <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-lg bg-emerald-500/12 text-emerald-700 dark:text-emerald-300" aria-hidden>
              <Building2 className="h-3.5 w-3.5" />
            </span>
          </div>
          <p
            data-testid="vfin-kpi-nonzero-count"
            className="mt-1.5 whitespace-nowrap font-mono text-xl font-semibold tabular-nums text-[var(--navy)]"
          >
            {summary
              ? `${summary.vendors_with_nonzero_balance_count} / ${summary.total_vendor_count}`
              : "—"}
          </p>
          {summary && summary.total_vendor_count > 0 ? (
            <div className="mt-2 h-1 w-full overflow-hidden rounded-full bg-emerald-500/15" aria-hidden>
              <div
                className="h-full rounded-full bg-emerald-500/80"
                style={{
                  width: `${Math.min(100, Math.round((summary.vendors_with_nonzero_balance_count / summary.total_vendor_count) * 100))}%`,
                }}
              />
            </div>
          ) : null}
          <p className="mt-1.5 text-xs text-muted">
            {summary
              ? `${summary.sub_ledger_count} sổ chi tiết · ${summary.uninitialized_vendor_count} chưa mở đầu kỳ`
              : "Đang tải dữ liệu…"}
          </p>
        </Card>

        <Card className="relative overflow-hidden p-4 border-border/80 transition-transform duration-150 hover:-translate-y-[1px]">
          <div className="absolute inset-x-0 top-0 h-[2px] bg-violet-500/85" aria-hidden />
          <div className="flex items-start justify-between gap-2">
            <p className="text-xs font-medium text-muted">Tổng tham khảo phạm vi lọc</p>
            <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-lg bg-violet-500/12 text-violet-700 dark:text-violet-300" aria-hidden>
              <Scale className="h-3.5 w-3.5" />
            </span>
          </div>
          <p
            data-testid="vfin-kpi-net"
            className="mt-1.5 whitespace-nowrap font-mono text-xl font-semibold tabular-nums text-[var(--navy)]"
          >
            {summary ? formatSignedVndDelta(summary.net_balance_minor) : "—"}
          </p>
          <p className="mt-1.5 text-xs text-muted">
            Tổng tham khảo các sổ trong phạm vi đang lọc
          </p>
        </Card>
      </section>

      {/* Search & Multi-Dimension Filter Toolbar */}
      <FilterToolbar
        dataTestId="vfin-vendor-filter-toolbar"
        summary={
          <div className="w-full flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span aria-live="polite" className="font-mono tabular-nums">
                {loading
                  ? "Đang tra cứu danh sách đối tác & sổ dự án…"
                  : data
                    ? groupBy === "project"
                      ? `Hiển thị ${(data.projects ?? []).length} / ${data.total} dự án phù hợp`
                      : `Hiển thị ${data.vendors.length} / ${data.total} đối tác phù hợp`
                    : "Chưa có dữ liệu"}
              </span>
              {data ? (
                <span>· Ngày nghiệp vụ: {formatVietnamDateLabel(data.authorization_date)}</span>
              ) : null}
              {data?.period_window?.label ? (
                <StatusBadge
                  tone="neutral"
                  dataTestId="vfin-active-period-badge"
                >
                  Kỳ xem: {data.period_window.label}
                  {data.period_window.start_date && data.period_window.end_date
                    ? ` (${formatVietnamDateLabel(data.period_window.start_date)} – ${formatVietnamDateLabel(data.period_window.end_date)})`
                    : ""}
                </StatusBadge>
              ) : null}
              {visibilityScope === "PROJECT_SCOPED" ? (
                <StatusBadge tone="primary" dataTestId="vfin-project-scoped-badge">
                  Sổ dự án phụ trách ({activeAssignedProjectCount}) · Không bù trừ chéo sổ
                </StatusBadge>
              ) : (
                <StatusBadge tone="info" dataTestId="vfin-global-scope-badge">
                  Không bù trừ chéo sổ
                </StatusBadge>
              )}
              {!canRecord ? (
                <StatusBadge tone="info" dataTestId="vfin-view-only-badge">
                  {canReconcile ? "Xem & Đối soát" : "Chỉ xem"}
                </StatusBadge>
              ) : null}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div
                role="group"
                aria-label="Chế độ gom nhóm danh sách công nợ"
                data-testid="vfin-group-by-toggle"
                className="inline-flex rounded-lg border border-border bg-surface-muted/70 p-0.5"
              >
                {VFIN_UI_GROUP_BY_OPTIONS.map((opt) => {
                  const active = groupBy === opt;
                  return (
                    <button
                      key={opt}
                      type="button"
                      aria-pressed={active}
                      data-testid={`vfin-group-by-${opt}`}
                      onClick={() => {
                        setGroupBy(opt);
                        setPage(1);
                      }}
                      className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 ${
                        active
                          ? "bg-primary text-on-primary shadow-2xs"
                          : "text-muted hover:text-foreground"
                      }`}
                    >
                      {GROUP_BY_LABELS_VI[opt]}
                    </button>
                  );
                })}
              </div>
              {hasActiveFilters ? (
                <Button variant="ghost" size="sm" onClick={handleResetFilters}>
                  <X className="h-3.5 w-3.5" aria-hidden />
                  Xóa bộ lọc
                </Button>
              ) : null}
            </div>
          </div>
        }
      >
        <div className="space-y-3">
          <div
            data-testid="vfin-list-period-bar"
            className="flex flex-wrap items-end justify-between gap-3 border-b border-border/70 pb-3"
          >
            <FinancePeriodFilterControls
              periods={periodsForFilter}
              selection={effectivePeriodSelection}
              todayIso={todayIso}
              allowAllOption
              allowMonthOption
              onChange={(next) => {
                setPeriodRequest(next);
                setPage(1);
              }}
            />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-12 items-end">
            <div className="relative space-y-1 lg:col-span-4">
              <label
                htmlFor={searchInputId}
                className="block text-xs sm:text-sm font-semibold text-foreground"
              >
                Tìm Vendor / CTV
              </label>
              <div className="relative">
                <Search
                  className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted"
                  aria-hidden
                />
                <input
                  id={searchInputId}
                  type="text"
                  role="combobox"
                  aria-autocomplete="list"
                  aria-controls={partnerListboxId}
                  aria-expanded={partnerDropdownOpen}
                  aria-activedescendant={
                    partnerDropdownOpen && activePartnerOption
                      ? partnerListboxId + "-" + encodeURIComponent(activePartnerOption.id)
                      : undefined
                  }
                  data-testid="vfin-partner-search-input"
                  maxLength={VFIN_UI_MAX_SEARCH_LENGTH}
                  placeholder="Nhập tên hoặc mã đối tác…"
                  value={searchInput}
                  onFocus={() => {
                    setPartnerDropdownOpen(true);
                    setPartnerDropdownDirty(false);
                    setPartnerActiveIndex(-1);
                  }}
                  onClick={() => {
                    setPartnerDropdownOpen(true);
                  }}
                  onChange={(e) => {
                    setSearchInput(e.target.value);
                    setPartnerDropdownDirty(true);
                    setPartnerActiveIndex(-1);
                    setPartnerDropdownOpen(true);
                  }}
                  onKeyDown={handlePartnerSearchKeyDown}
                  onBlur={() => {
                    setPartnerDropdownOpen(false);
                    setPartnerActiveIndex(-1);
                  }}
                  className="min-h-10 w-full rounded-lg border border-border bg-surface pl-9 pr-3 py-1.5 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                />
              </div>
              {partnerDropdownOpen ? (
                <ul
                  id={partnerListboxId}
                  role="listbox"
                  data-testid="vfin-partner-search-listbox"
                  aria-label="Tìm Vendor / CTV — gợi ý"
                  className="absolute top-full z-30 mt-1 max-h-64 w-full overflow-y-auto rounded-lg border border-border bg-surface py-1 shadow-lg"
                >
                  {visiblePartnerOptions.length === 0 ? (
                    <li role="presentation" className="px-3 py-2 text-sm text-muted">
                      Không có kết quả phù hợp
                    </li>
                  ) : (
                    visiblePartnerOptions.map((opt) => (
                      <li
                        key={opt.id === "" ? "__all__" : opt.id}
                        id={partnerListboxId + "-" + encodeURIComponent(opt.id)}
                        role="option"
                        aria-selected={activePartnerOption?.id === opt.id}
                        className="cursor-pointer px-3 py-2 text-sm hover:bg-surface-hover aria-selected:bg-surface-hover"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => choosePartnerOption(opt)}
                      >
                        {opt.id === "" ? (
                          <span>Tất cả Vendor / CTV</span>
                        ) : (
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate font-medium text-foreground">
                              {opt.displayName}
                            </span>
                            <span className="shrink-0 text-xs text-muted">
                              [{opt.kindLabel}] ({opt.id})
                            </span>
                          </div>
                        )}
                      </li>
                    ))
                  )}
                </ul>
              ) : null}
            </div>

            <CatalogFilterCombobox
              id={projectSelectId}
              label="Dự án"
              allLabel="Tất cả dự án"
              placeholder="Gõ tên hoặc mã dự án"
              options={projectFilterOptions}
              value={projectFilter}
              containerClassName="relative space-y-1 lg:col-span-4"
              labelClassName="block text-xs sm:text-sm font-semibold text-foreground"
              inputClassName="min-h-10 w-full rounded-lg border border-border bg-surface px-3 py-1.5 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
              onChange={(nextValue) => {
                setProjectFilter(nextValue);
                setPage(1);
              }}
            />

            <div className="space-y-1 lg:col-span-2">
              <label
                htmlFor={partnerKindSelectId}
                className="block text-xs sm:text-sm font-semibold text-foreground"
              >
                Loại đối tác
              </label>
              <select
                id={partnerKindSelectId}
                data-testid="vfin-partner-kind-filter"
                value={partnerKindFilter}
                onChange={(e) => {
                  setPartnerKindFilter(e.target.value as VendorFinancePartnerKindFilter);
                  setPage(1);
                }}
                className="min-h-10 w-full rounded-lg border border-border bg-surface px-3 py-1.5 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
              >
                {VFIN_UI_PARTNER_KIND_FILTERS.map((opt) => (
                  <option key={opt} value={opt}>
                    {PARTNER_KIND_FILTER_LABELS_VI[opt]}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1 lg:col-span-2">
              <label
                htmlFor={taxTypeSelectId}
                className="block text-xs sm:text-sm font-semibold text-foreground"
              >
                Loại thuế
              </label>
              <select
                id={taxTypeSelectId}
                data-testid="vfin-tax-type-filter"
                value={taxTypeFilter}
                onChange={(e) => {
                  setTaxTypeFilter(e.target.value as VendorFinanceTaxTypeFilter);
                  setPage(1);
                }}
                className="min-h-10 w-full rounded-lg border border-border bg-surface px-3 py-1.5 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
              >
                {VFIN_UI_TAX_TYPE_FILTERS.map((opt) => (
                  <option key={opt} value={opt}>
                    {TAX_TYPE_FILTER_LABELS_VI[opt]}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1 lg:col-span-3">
              <label
                htmlFor={accountantSelectId}
                className="block text-xs sm:text-sm font-semibold text-foreground"
              >
                Kế toán phụ trách sổ
              </label>
              <select
                id={accountantSelectId}
                value={accountantFilter}
                onChange={(e) => {
                  setAccountantFilter(e.target.value);
                  setPage(1);
                }}
                className="min-h-10 w-full rounded-lg border border-border bg-surface px-3 py-1.5 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
              >
                <option value="">Tất cả kế toán trong phạm vi</option>
                {(contextData?.accountants ?? []).map((acc) => (
                  <option key={acc.accountant_ref} value={acc.accountant_ref}>
                    {acc.display_name}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1 lg:col-span-3">
              <label
                htmlFor={contractTypeSelectId}
                className="block text-xs sm:text-sm font-semibold text-foreground"
              >
                Loại hợp đồng
              </label>
              <select
                id={contractTypeSelectId}
                data-testid="vfin-contract-type-filter"
                value={contractTypeFilter}
                onChange={(e) => {
                  setContractTypeFilter(e.target.value as VendorFinanceContractTypeFilter);
                  setPage(1);
                }}
                className="min-h-10 w-full rounded-lg border border-border bg-surface px-3 py-1.5 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
              >
                {VFIN_UI_CONTRACT_TYPE_FILTERS.map((opt) => (
                  <option key={opt} value={opt}>
                    {CONTRACT_TYPE_FILTER_LABELS_VI[opt]}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1 lg:col-span-3">
              <label
                htmlFor={balanceSelectId}
                className="block text-xs sm:text-sm font-semibold text-foreground"
              >
                Nhóm số dư sổ
              </label>
              <select
                id={balanceSelectId}
                value={balanceFilter}
                onChange={(e) => {
                  setBalanceFilter(e.target.value as VendorFinanceBalanceFilter);
                  setPage(1);
                }}
                className="min-h-10 w-full rounded-lg border border-border bg-surface px-3 py-1.5 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
              >
                {VFIN_UI_BALANCE_FILTERS.map((opt) => (
                  <option key={opt} value={opt}>
                    {BALANCE_FILTER_LABELS_VI[opt]}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1 lg:col-span-3">
              <label
                htmlFor={activeSelectId}
                className="block text-xs sm:text-sm font-semibold text-foreground"
              >
                Trạng thái đối tác
              </label>
              <select
                id={activeSelectId}
                value={activeFilter}
                onChange={(e) => {
                  setActiveFilter(e.target.value as VendorFinanceActiveFilter);
                  setPage(1);
                }}
                className="min-h-10 w-full rounded-lg border border-border bg-surface px-3 py-1.5 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
              >
                {VFIN_UI_ACTIVE_FILTERS.map((opt) => (
                  <option key={opt} value={opt}>
                    {ACTIVE_FILTER_LABELS_VI[opt]}
                  </option>
                ))}
              </select>
            </div>

            {contextData?.has_legacy_unallocated || ledgerScopeFilter !== "all" ? (
              <div className="space-y-1 lg:col-span-3">
                <label
                  htmlFor={scopeSelectId}
                  className="block text-xs sm:text-sm font-semibold text-foreground"
                >
                  Phạm vi sổ kế toán
                </label>
                <select
                  id={scopeSelectId}
                  value={ledgerScopeFilter}
                  onChange={(e) => {
                    setLedgerScopeFilter(e.target.value as VendorFinanceLedgerScopeFilter);
                    setPage(1);
                  }}
                  className="min-h-10 w-full rounded-lg border border-border bg-surface px-3 py-1.5 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                >
                  {VFIN_UI_LEDGER_SCOPE_FILTERS.map((scope) => (
                    <option key={scope} value={scope}>
                      {LEDGER_SCOPE_FILTER_LABELS_VI[scope]}
                    </option>
                  ))}
                </select>
              </div>
            ) : null}
          </div>
        </div>
      </FilterToolbar>

      {/* Error / Loading / Empty / Table States */}
      {errorMsg ? (
        <div className="space-y-3">
          <Alert tone="error" role="alert" title="Không thể tải danh sách tài chính Vendor">
            <p>{errorMsg}</p>
          </Alert>
          <div>
            <Button variant="primary" onClick={() => setReloadNonce((n) => n + 1)}>
              <RefreshCw className="h-4 w-4" aria-hidden />
              Thử lại
            </Button>
          </div>
        </div>
      ) : loading && !data ? (
        <Card className="p-8 text-center">
          <p role="status" aria-live="polite" className="text-sm text-muted">
            Đang tải bảng tổng hợp công nợ Vendor…
          </p>
        </Card>
      ) : data && groupBy === "project" ? (
        <div className="space-y-4" data-testid="vfin-project-grouped-view">
          {(data.projects ?? []).length === 0 ? (
            <Card className="p-8 text-center space-y-3">
              <p className="text-sm font-medium text-foreground">
                Chưa có sổ dự án nào khớp điều kiện lọc hiện tại.
              </p>
              <p className="text-xs text-muted">
                Kiểm tra lại khối Tạm ứng dùng chung / Sổ lịch sử chưa phân bổ bên dưới hoặc nới lỏng bộ lọc.
              </p>
            </Card>
          ) : (
            <div className="space-y-3">
              {(data.projects ?? []).map((proj) => {
                const projGroupKey = `project:${proj.project_id}`;
                const { visibleByDefault, collapsibleSettled } = partitionSubLedgersByActivity(
                  proj.sub_ledgers,
                );
                const settledExpanded = expandedSettledKeys.has(projGroupKey);
                const projOpeningBig = BigInt(proj.opening_balance_total_minor ?? "0");
                const projAdvanceBig = BigInt(proj.advance_total_minor);
                const projBaseCostMinor = proj.period_payable_total_minor ?? proj.payable_total_minor;
                const projPeriodTaxMinor = proj.period_tax_total_minor ?? "0";
                const projTotalCostMinor = computeTotalCostMinor(
                  projBaseCostMinor,
                  projPeriodTaxMinor,
                  includeTax,
                );
                const projUnpaidTaxMinor = proj.unpaid_tax_minor ?? "0";

                return (
                  <Card key={proj.project_id} className="overflow-hidden border-border/80">
                    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border bg-surface-muted/60 px-4 py-3">
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="text-sm font-semibold text-foreground">
                            {proj.project_display_name}
                          </h3>
                          <StatusBadge tone={proj.project_active ? "success" : "neutral"}>
                            {proj.project_active ? "Dự án đang chạy" : "Ngừng HĐ"}
                          </StatusBadge>
                          {BigInt(proj.overdue_payable_minor) > ZERO_BIGINT ? (
                            <StatusBadge tone="danger">
                              Quá hạn: {formatVndMinor(proj.overdue_payable_minor)} ({proj.overdue_entry_count})
                            </StatusBadge>
                          ) : null}
                          {BigInt(projUnpaidTaxMinor) > ZERO_BIGINT ? (
                            <StatusBadge tone="warning">
                              Thuế tồn: {formatAggregatedVndMinor(projUnpaidTaxMinor)}
                            </StatusBadge>
                          ) : null}
                        </div>
                        <p className="font-mono text-xs text-muted">
                          {proj.project_id} · {proj.partner_count} đối tác · {proj.sub_ledger_count} sổ
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs font-mono tabular-nums">
                        {!isAllTimePeriod && projOpeningBig !== ZERO_BIGINT ? (
                          <div className="text-right">
                            <span className="block font-sans text-[10px] font-medium text-muted">
                              Đầu kỳ DA
                            </span>
                            <strong className="text-foreground">
                              {formatSignedVndDelta(proj.opening_balance_total_minor ?? "0")}
                            </strong>
                          </div>
                        ) : null}
                        <div className="text-right">
                          <span className="block font-sans text-[10px] font-medium text-muted">
                            {payableMetricLabel} DA
                          </span>
                          <strong className="text-[var(--navy)]">
                            {formatVndMinor(proj.period_payable_total_minor ?? "0")}
                          </strong>
                        </div>
                        <div className="text-right">
                          <span className="block font-sans text-[10px] font-medium text-muted">
                            Tổng chi phí DA ({includeTax ? "Có thuế" : "Chưa thuế"})
                          </span>
                          <strong className="text-primary">
                            {formatAggregatedVndMinor(projTotalCostMinor)}
                          </strong>
                        </div>
                        <div className="text-right">
                          <span className="block font-sans text-[10px] font-medium text-muted">
                            Đã thanh toán DA
                          </span>
                          <strong className="text-emerald-700 dark:text-emerald-400">
                            {formatVndMinor(proj.period_paid_total_minor ?? "0")}
                          </strong>
                        </div>
                        <div className="text-right">
                          <span className="block font-sans text-[10px] font-medium text-muted">
                            Còn nợ DA
                          </span>
                          <strong className="text-amber-800 dark:text-amber-300">
                            {formatVndMinor(proj.payable_total_minor)}
                          </strong>
                        </div>
                        {projAdvanceBig > ZERO_BIGINT ? (
                          <div className="text-right">
                            <span className="block font-sans text-[10px] font-medium text-muted">
                              Dư ứng DA
                            </span>
                            <strong className="text-sky-700 dark:text-sky-300">
                              {formatVndMinor(proj.advance_total_minor)}
                            </strong>
                          </div>
                        ) : null}
                      </div>
                    </div>

                    <div className="divide-y divide-border/70">
                      {visibleByDefault.map((sub, idx) =>
                        renderProjectSubLedgerRow(proj.project_id, sub, idx),
                      )}
                      {settledExpanded
                        ? collapsibleSettled.map((sub, idx) =>
                            renderProjectSubLedgerRow(
                              proj.project_id,
                              sub,
                              visibleByDefault.length + idx,
                            ),
                          )
                        : null}
                    </div>

                    {collapsibleSettled.length > 0 ? (
                      <div className="border-t border-border/60 bg-surface-muted/30 px-4 py-1.5">
                        <button
                          type="button"
                          aria-expanded={settledExpanded}
                          data-testid="vfin-toggle-settled-subledgers"
                          onClick={() => toggleSettledGroup(projGroupKey)}
                          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs font-medium text-muted transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                        >
                          {settledExpanded ? (
                            <>
                              <ChevronUp className="h-3.5 w-3.5" aria-hidden />
                              Thu gọn {collapsibleSettled.length} sổ đã tất toán
                            </>
                          ) : (
                            <>
                              <ChevronDown className="h-3.5 w-3.5" aria-hidden />+{" "}
                              {collapsibleSettled.length} sổ đã tất toán (0 ₫)
                            </>
                          )}
                        </button>
                      </div>
                    ) : null}
                  </Card>
                );
              })}

              {data.total > data.page_size ? (
                <OffsetPager
                  page={data.page}
                  pageCount={pageCount}
                  total={data.total}
                  ariaLabel="Phân trang danh sách Dự án công nợ"
                  disabled={loading}
                  nextDisabled={loading || (!data.has_more && data.page >= pageCount)}
                  onPageChange={(nextPage) => setPage(nextPage)}
                />
              ) : null}
            </div>
          )}

          {data.non_project_summary ? (
            <Card
              className="border-primary/25 bg-primary/[0.03] p-4 space-y-2"
              data-testid="vfin-non-project-summary"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-foreground">
                  Tạm ứng dùng chung / Chưa phân bổ (Ngoài sổ dự án)
                </h3>
                <span className="text-xs text-muted">
                  Khớp tổng toàn bộ phạm vi lọc với chế độ Theo Vendor/CTV
                </span>
              </div>
              <div className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-2 lg:grid-cols-4">
                <div>
                  <span className="text-muted">Quỹ tạm ứng dùng chung: </span>
                  <strong className="font-mono text-primary">
                    {formatVndMinor(data.non_project_summary.shared_advance_total_minor)}
                  </strong>{" "}
                  <span className="text-muted">
                    ({data.non_project_summary.shared_advance_partner_count} đối tác)
                  </span>
                </div>
                <div>
                  <span className="text-muted">Sổ lịch sử phải trả: </span>
                  <strong className="font-mono text-foreground">
                    {formatVndMinor(data.non_project_summary.legacy_payable_minor)}
                  </strong>
                </div>
                <div>
                  <span className="text-muted">Sổ lịch sử dư ứng: </span>
                  <strong className="font-mono text-foreground">
                    {formatVndMinor(data.non_project_summary.legacy_advance_minor)}
                  </strong>
                </div>
                <div>
                  <span className="text-muted">Quá hạn sổ lịch sử: </span>
                  <strong className="font-mono text-foreground">
                    {formatVndMinor(data.non_project_summary.legacy_overdue_payable_minor)}
                  </strong>{" "}
                  <span className="text-muted">({data.non_project_summary.legacy_entry_count} BT)</span>
                </div>
              </div>
              {summary ? (
                <div className="border-t border-border/70 pt-2 text-xs text-muted flex flex-wrap gap-4">
                  <span>
                    Tổng đối chiếu phải trả:{" "}
                    <strong className="font-mono text-foreground">
                      {formatVndMinor(summary.total_payable_minor)}
                    </strong>
                  </span>
                  <span>
                    Tổng đối chiếu dư ứng theo sổ:{" "}
                    <strong className="font-mono text-foreground">
                      {formatVndMinor(summary.total_advance_minor)}
                    </strong>
                  </span>
                  <span>
                    Tổng đối chiếu quỹ tạm ứng dùng chung:{" "}
                    <strong className="font-mono text-primary">
                      {formatVndMinor(summary.total_shared_advance_minor)}
                    </strong>
                  </span>
                </div>
              ) : null}
            </Card>
          ) : null}
        </div>
      ) : data && data.vendors.length === 0 ? (
        <Card className="p-8 text-center space-y-3">
          <p className="text-sm font-medium text-foreground">
            Không tìm thấy Vendor / CTV hoặc sổ dự án nào khớp với điều kiện lọc hiện tại.
          </p>
          <p className="text-xs text-muted">
            Thử điều chỉnh từ khóa tìm kiếm, chọn lại Dự án / Kế toán / Loại đối tác hoặc đặt bộ lọc về mặc định.
          </p>
          {hasActiveFilters ? (
            <div className="flex justify-center pt-1">
              <Button variant="secondary" onClick={handleResetFilters}>
                Đặt lại bộ lọc
              </Button>
            </div>
          ) : null}
        </Card>
      ) : data ? (
        <DataTableContainer
          dataTestId="vfin-vendor-table"
          footer={
            <OffsetPager
              page={data.page}
              pageCount={pageCount}
              total={data.total}
              ariaLabel="Phân trang danh sách Vendor / CTV"
              disabled={loading}
              nextDisabled={loading || (!data.has_more && data.page >= pageCount)}
              onPageChange={(nextPage) => setPage(nextPage)}
              className="mt-0 border-t-0 pt-0"
            />
          }
        >
          <table className={DATA_TABLE_CLASS}>
            <thead className={DATA_TABLE_HEAD_CLASS}>
              <tr>
                <th scope="col" className={`${LIST_TH_CLASS} md:w-[10rem] md:max-w-[10.5rem] !whitespace-normal`}>
                  Vendor / CTV
                </th>
                <th scope="col" className={`${LIST_TH_CLASS} whitespace-nowrap`}>
                  Loại thuế
                </th>
                <th scope="col" className={`${LIST_TH_CLASS} md:min-w-[22rem] lg:min-w-[23.25rem] !whitespace-normal`}>
                  Sổ theo DA x KT x HĐ
                </th>
                <th
                  scope="col"
                  className={`${LIST_TH_CLASS} md:min-w-[9.25rem] whitespace-nowrap`}
                >
                  Số dư theo sổ
                </th>
                <th
                  scope="col"
                  data-testid="vfin-th-total-cost"
                  className={`${LIST_TH_CLASS} md:min-w-[9.5rem] whitespace-nowrap`}
                >
                  <div className="flex flex-col items-center gap-0.5">
                    <span>Tổng chi phí</span>
                    <label className="inline-flex cursor-pointer items-center gap-1 font-normal text-[10px] text-muted select-none">
                      <input
                        type="checkbox"
                        data-testid="vfin-include-tax-checkbox"
                        checked={includeTax}
                        onChange={(e) => setIncludeTax(e.target.checked)}
                        className="h-3.5 w-3.5 rounded border-border accent-primary"
                      />
                      <span>Tính thuế</span>
                    </label>
                  </div>
                </th>
                {canViewSharedAdvance ? (
                  <th
                    scope="col"
                    data-testid="vfin-th-shared-advance"
                    className={`${LIST_TH_CLASS} whitespace-nowrap`}
                  >
                    Dư ứng
                  </th>
                ) : null}
                <th scope="col" className={`${LIST_TH_CLASS} md:max-w-[8.5rem] !whitespace-normal`}>
                  Công nợ
                </th>
                <th scope="col" className={`${LIST_TH_CLASS} whitespace-nowrap`}>
                  Thao tác
                </th>
              </tr>
            </thead>
            <tbody>
              {data.vendors.map((vendor) => {
                const partnerKind = vendor.partner_kind ?? "VENDOR";
                const partnerId = vendor.partner_id ?? vendor.vendor_id;
                const partnerGroupKey = `${partnerKind}:${partnerId}`;
                const balanceInfo = formatVendorBalancePresentation({
                  current_balance_minor: vendor.current_balance_minor,
                  balance_direction: vendor.balance_direction,
                  entry_count: vendor.entry_count,
                  has_opening_entry: vendor.has_opening_entry,
                  sub_ledger_count: vendor.sub_ledger_count,
                });
                const defaultSub = vendor.sub_ledgers.length === 1 ? vendor.sub_ledgers[0]! : null;
                const detailHref = defaultSub
                  ? buildSubLedgerHref(
                      partnerId,
                      defaultSub,
                      partnerKind,
                      effectivePeriodSelection,
                    )
                  : buildPartnerBaseHref(
                      partnerId,
                      partnerKind,
                      effectivePeriodSelection,
                    );
                const overdueMinor = vendor.overdue_payable_minor ?? "0";
                const overdueCount = vendor.overdue_entry_count ?? 0;
                const { visibleByDefault, collapsibleSettled } = partitionSubLedgersByActivity(
                  vendor.sub_ledgers,
                );
                const settledExpanded = expandedSettledKeys.has(partnerGroupKey);
                const vendorOpeningBig = BigInt(vendor.opening_balance_total_minor ?? "0");
                const hasVendorPeriodMetrics =
                  vendor.period_payable_total_minor !== undefined ||
                  vendor.period_paid_total_minor !== undefined;

                return (
                  <tr key={partnerGroupKey} className={DATA_TABLE_ROW_CLASS}>
                    <td
                      data-card-header="true"
                      className={`${LIST_TD_CLASS} md:w-[10rem] md:max-w-[10.5rem] md:text-center whitespace-normal break-words`}
                    >
                      <div className="space-y-1 md:flex md:flex-col md:items-center md:text-center">
                        <div className="flex flex-wrap items-center md:justify-center gap-1">
                          <StatusBadge
                            tone={partnerKind === "COLLABORATOR" ? "primary" : "neutral"}
                            className="shrink-0 whitespace-nowrap"
                          >
                            {formatPartnerKindLabelVi(partnerKind)}
                          </StatusBadge>
                          <Link
                            href={detailHref}
                            className="font-semibold text-foreground hover:text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 rounded break-words"
                          >
                            {vendor.display_name}
                          </Link>
                          <StatusBadge
                            tone={vendor.active ? "success" : "neutral"}
                            className="shrink-0 whitespace-nowrap"
                          >
                            {vendor.active ? "Đang hoạt động" : "Ngừng HĐ"}
                          </StatusBadge>
                        </div>
                        <p className="font-mono text-xs text-muted break-all">{partnerId}</p>
                        {BigInt(overdueMinor) > ZERO_BIGINT ? (
                          <StatusBadge tone="danger" className="whitespace-nowrap">
                            Quá hạn {formatVndMinor(overdueMinor)} ({overdueCount})
                          </StatusBadge>
                        ) : null}
                      </div>
                    </td>

                    <td data-label="Loại thuế" className={`${LIST_TD_CLASS} md:text-center`}>
                      <div className="flex flex-wrap items-center gap-1.5 md:flex-col md:items-center">
                        <StatusBadge
                          tone={vendor.tax_type ? "info" : "neutral"}
                          className="shrink-0 whitespace-nowrap"
                          dataTestId="vfin-vendor-tax-type-badge"
                        >
                          {vendor.tax_type
                            ? `${formatTaxTypeLabelVi(vendor.tax_type)}${
                                (vendor.default_tax_rate_bps ?? 0) > 0
                                  ? ` ${formatTaxRateBpsPercent(vendor.default_tax_rate_bps)}`
                                  : ""
                              }`
                            : formatTaxTypeLabelVi(null)}
                        </StatusBadge>
                        {vendor.tax_type ? (
                          <span className="text-[10px] text-muted whitespace-nowrap">
                            {formatTaxPayeeLabelVi(vendor.tax_type)}
                          </span>
                        ) : null}
                        {BigInt(vendor.unpaid_tax_minor ?? "0") > ZERO_BIGINT ? (
                          <button
                            type="button"
                            data-testid="vfin-vendor-unpaid-tax-badge"
                            onClick={() =>
                              openTaxSettlementDialogFor({
                                taxType: vendor.tax_type ?? "VAT",
                                partnerKind,
                                partnerId,
                              })
                            }
                            className="inline-flex items-center rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 font-mono text-[10px] font-semibold text-amber-800 dark:text-amber-300 whitespace-nowrap hover:bg-amber-500/20"
                          >
                            Thuế tồn: {formatAggregatedVndMinor(vendor.unpaid_tax_minor ?? "0")}
                          </button>
                        ) : null}
                        {canManagePartnerTaxType ? (
                          <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            data-testid="vfin-edit-tax-type-btn"
                            className="md:!h-auto md:!min-h-7 md:!px-2 md:!py-1 md:!text-[11px] whitespace-nowrap"
                            onClick={() => openEditTaxTypeDialog(vendor)}
                          >
                            Chỉnh loại thuế
                          </Button>
                        ) : null}
                      </div>
                    </td>

                    <td
                      data-label="Sổ theo DA x KT x HĐ"
                      className={`${LIST_TD_CLASS} max-md:flex-col max-md:items-stretch max-md:!text-left md:min-w-[22rem] lg:min-w-[23.25rem] text-left whitespace-normal break-words`}
                    >
                      {vendor.sub_ledgers.length === 0 ? (
                        <span className="text-xs text-muted">Chưa liên kết sổ dự án</span>
                      ) : (
                        <div className="w-full space-y-1.5 text-left" data-testid="vfin-vendor-subledger-list">
                          {visibleByDefault.map((sub, idx) =>
                            renderPartnerSubLedgerCard(partnerId, partnerKind, sub, idx),
                          )}
                          {settledExpanded
                            ? collapsibleSettled.map((sub, idx) =>
                                renderPartnerSubLedgerCard(
                                  partnerId,
                                  partnerKind,
                                  sub,
                                  visibleByDefault.length + idx,
                                ),
                              )
                            : null}
                          {collapsibleSettled.length > 0 ? (
                            <button
                              type="button"
                              aria-expanded={settledExpanded}
                              data-testid="vfin-toggle-settled-subledgers"
                              onClick={() => toggleSettledGroup(partnerGroupKey)}
                              className="inline-flex items-center gap-1 rounded-md border border-dashed border-border px-2.5 py-1 text-xs font-medium text-muted transition-colors hover:border-primary/40 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                            >
                              {settledExpanded ? (
                                <>
                                  <ChevronUp className="h-3.5 w-3.5" aria-hidden />
                                  Thu gọn {collapsibleSettled.length} sổ đã tất toán
                                </>
                              ) : (
                                <>
                                  <ChevronDown className="h-3.5 w-3.5" aria-hidden />+{" "}
                                  {collapsibleSettled.length} sổ đã tất toán (0 ₫)
                                </>
                              )}
                            </button>
                          ) : null}
                        </div>
                      )}
                    </td>

                    <td
                      data-label="Số dư theo sổ"
                      className={`${LIST_TD_CLASS} md:min-w-[9.25rem] md:text-right font-mono tabular-nums`}
                    >
                      <div className="space-y-0.5 text-xs md:text-right">
                        {vendor.balance_direction === "MULTI_LEDGER" ? (
                          <>
                            <p className="font-sans text-[11px] font-medium leading-tight text-amber-700 dark:text-amber-300 whitespace-normal">
                              {VFIN_UI_REFERENCE_TOTAL_LABEL_VI}
                            </p>
                            <p className="whitespace-nowrap font-semibold text-amber-800 dark:text-amber-300">
                              Còn nợ: {formatVndMinor(vendor.payable_total_minor)}
                            </p>
                            <p className="whitespace-nowrap text-sky-700 dark:text-sky-300">
                              Dư ứng: {formatVndMinor(vendor.advance_total_minor)}
                            </p>
                          </>
                        ) : (
                          <p className="whitespace-nowrap font-semibold text-foreground">
                            {balanceInfo.signedText}
                          </p>
                        )}
                        {hasVendorPeriodMetrics && vendor.sub_ledger_count > 0 ? (
                          <div className="border-t border-border/60 pt-1 text-[11px] leading-snug text-muted space-y-0.5">
                            {!isAllTimePeriod && vendorOpeningBig !== ZERO_BIGINT ? (
                              <p className="whitespace-nowrap">
                                Đầu kỳ: {formatSignedVndDelta(vendor.opening_balance_total_minor ?? "0")}
                              </p>
                            ) : null}
                            <p className="whitespace-nowrap">
                              {isAllTimePeriod ? "Nợ PS" : "Nợ kỳ"}:{" "}
                              <span className="text-[var(--navy)]">
                                {formatVndMinor(vendor.period_payable_total_minor ?? "0")}
                              </span>
                            </p>
                            <p className="whitespace-nowrap">
                              Đã TT:{" "}
                              <span className="text-emerald-700 dark:text-emerald-400">
                                {formatVndMinor(vendor.period_paid_total_minor ?? "0")}
                              </span>
                            </p>
                          </div>
                        ) : null}
                      </div>
                    </td>

                    <td
                      data-label="Tổng chi phí"
                      data-testid="vfin-vendor-total-cost"
                      className={`${LIST_TD_CLASS} md:min-w-[9.5rem] md:text-right font-mono tabular-nums`}
                    >
                      {(() => {
                        const baseCostMinor =
                          vendor.period_payable_total_minor ?? vendor.payable_total_minor;
                        const periodTaxMinor = vendor.period_tax_total_minor ?? "0";
                        const totalCostMinor = computeTotalCostMinor(
                          baseCostMinor,
                          periodTaxMinor,
                          includeTax,
                        );
                        const hasTaxInPeriod = BigInt(periodTaxMinor) !== ZERO_BIGINT;
                        return (
                          <div className="space-y-0.5 text-xs md:text-right">
                            <p className="whitespace-nowrap font-semibold text-[var(--navy)]">
                              {formatAggregatedVndMinor(totalCostMinor)}
                            </p>
                            {hasTaxInPeriod ? (
                              <div className="text-[11px] leading-snug text-muted space-y-0.5">
                                <p className="whitespace-nowrap">
                                  Gốc: {formatAggregatedVndMinor(baseCostMinor)}
                                </p>
                                <p className="whitespace-nowrap">
                                  Thuế: {formatAggregatedVndMinor(periodTaxMinor)}
                                  {!includeTax ? " (bỏ tính)" : ""}
                                </p>
                              </div>
                            ) : (
                              <p className="font-sans text-[10px] text-muted whitespace-nowrap">
                                {includeTax ? "Gồm thuế kỳ" : "Chưa gồm thuế"}
                              </p>
                            )}
                          </div>
                        );
                      })()}
                    </td>

                    {canViewSharedAdvance ? (
                      <td
                        data-label="Dư ứng"
                        data-testid="vfin-vendor-shared-advance"
                        className={`${LIST_TD_CLASS} md:text-center font-mono tabular-nums whitespace-nowrap`}
                      >
                        <span
                          className={`whitespace-nowrap ${
                            BigInt(vendor.shared_advance_balance_minor ?? "0") > ZERO_BIGINT
                              ? "font-semibold text-primary"
                              : "text-muted"
                          }`}
                        >
                          {formatVndMinor(vendor.shared_advance_balance_minor ?? "0")}
                        </span>
                      </td>
                    ) : null}

                    <td data-label="Công nợ" className={`${LIST_TD_CLASS} md:max-w-[8.5rem] md:text-center`}>
                      <StatusBadge
                        tone={balanceInfo.tone}
                        className="!whitespace-normal justify-center text-center leading-tight"
                      >
                        {balanceInfo.statusLabel}
                      </StatusBadge>
                    </td>

                    <td data-card-actions="true" className={`${LIST_TD_CLASS} md:text-center`}>
                      <RowActionCluster className="md:justify-center">
                        <Link
                          href={detailHref}
                          aria-label={`Xem sổ cái của ${vendor.display_name}`}
                          className={`${buttonClasses({ variant: "secondary", size: "sm" })} md:!h-auto md:!min-h-8 md:!px-2.5 md:!py-1.5 md:!text-xs !whitespace-normal text-center leading-tight`}
                        >
                          <span className="inline-block text-center leading-tight">
                            Sổ cái
                            <br />
                            &amp; Đối soát
                          </span>
                          <ArrowRight className="h-3.5 w-3.5 shrink-0" aria-hidden />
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

      <FinanceAccountingPeriodManagerDialog
        open={periodManagerOpen}
        onOpenChange={setPeriodManagerOpen}
        defaultToday={data?.authorization_date ?? contextData?.authorization_date ?? "2026-12-01"}
        onPeriodsChanged={() => setReloadNonce((n) => n + 1)}
      />

      <VendorFinanceBulkImportDialog
        open={bulkImportOpen}
        onOpenChange={setBulkImportOpen}
        contextData={contextData}
        onImported={() => setReloadNonce((n) => n + 1)}
      />

      <VendorFinanceTaxSettlementDialog
        open={taxSettlementOpen}
        onOpenChange={setTaxSettlementOpen}
        contextData={contextData}
        defaultToday={todayIso}
        canRecord={canRecord}
        initialTaxType={taxSettlementPreset.taxType}
        initialPartnerKind={taxSettlementPreset.partnerKind}
        initialPartnerId={taxSettlementPreset.partnerId}
        initialProjectId={projectFilter}
        onChanged={() => setReloadNonce((n) => n + 1)}
      />

      <FormDialog
        open={editingTaxTarget !== null}
        onOpenChange={(next) => {
          if (taxSubmitting) return;
          if (!next) {
            setEditingTaxTarget(null);
            setTaxError(null);
          }
        }}
        closeDisabled={taxSubmitting}
        title="Chỉnh loại thuế đối tác"
        description={
          editingTaxTarget
            ? `${formatPartnerKindLabelVi(editingTaxTarget.partnerKind)}: ${editingTaxTarget.displayName} (${editingTaxTarget.partnerId})`
            : undefined
        }
        descriptionId={taxDialogDescId}
        dataTestId="vfin-edit-tax-type-dialog"
      >
        <form onSubmit={(e) => void handleSubmitTaxType(e)} className="space-y-4" noValidate>
          <Alert tone="info" title="Lưu ý bảo toàn lịch sử chứng từ">
            <p>
              Thay đổi chỉ áp dụng cho hồ sơ đối tác và chứng từ mới; các chứng từ đã ghi nhận
              trước đó vẫn giữ nguyên loại thuế (<code>tax_type</code>) đã lưu.
            </p>
          </Alert>

          {taxError ? (
            <Alert tone="error" role="alert" title="Không thể cập nhật loại thuế">
              <p>{taxError}</p>
            </Alert>
          ) : null}

          <div className="space-y-1.5">
            <label
              htmlFor={taxDialogSelectId}
              className="block text-xs sm:text-sm font-semibold text-foreground"
            >
              Loại thuế áp dụng *
            </label>
            <select
              id={taxDialogSelectId}
              data-testid="vfin-edit-tax-type-select"
              value={taxTypeDraft}
              disabled={taxSubmitting}
              onChange={(e) => {
                const next = e.target.value as "UNCLASSIFIED" | VendorFinanceTaxType;
                setTaxTypeDraft(next);
                if (next === "UNCLASSIFIED") {
                  setTaxRateInputDraft("0");
                } else if (taxRateInputDraft.trim() === "" || taxRateInputDraft.trim() === "0") {
                  setTaxRateInputDraft(next === "TNCN" ? "10" : "8");
                }
                setTaxError(null);
                setTaxIdempotencyKey(createClientIdempotencyKey());
              }}
              className="min-h-10 w-full rounded-lg border border-border bg-surface px-3 py-1.5 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
            >
              <option value="UNCLASSIFIED">Chưa phân loại</option>
              <option value="VAT">VAT (Trả cho Đối tác)</option>
              <option value="TNCN">TNCN (Nộp Nhà nước)</option>
            </select>
          </div>

          {taxTypeDraft !== "UNCLASSIFIED" ? (
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label
                  htmlFor={taxDialogRateId}
                  className="block text-xs sm:text-sm font-semibold text-foreground"
                >
                  % thuế mặc định ({formatTaxPayeeLabelVi(taxTypeDraft)})
                </label>
                <div className="flex items-center gap-1">
                  {(taxTypeDraft === "VAT" ? ["8", "10", "0"] : ["10", "0"]).map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      disabled={taxSubmitting}
                      onClick={() => {
                        setTaxRateInputDraft(preset);
                        setTaxError(null);
                        setTaxIdempotencyKey(createClientIdempotencyKey());
                      }}
                      className="rounded-md border border-border bg-surface-muted px-2 py-0.5 font-mono text-xs font-medium text-foreground hover:border-primary/50"
                    >
                      {preset}%
                    </button>
                  ))}
                </div>
              </div>
              <input
                id={taxDialogRateId}
                data-testid="vfin-edit-tax-rate-input"
                type="text"
                inputMode="decimal"
                maxLength={6}
                disabled={taxSubmitting}
                value={taxRateInputDraft}
                onChange={(e) => {
                  setTaxRateInputDraft(e.target.value);
                  setTaxError(null);
                  setTaxIdempotencyKey(createClientIdempotencyKey());
                }}
                placeholder="Ví dụ: 8 hoặc 10"
                className="min-h-10 w-full rounded-lg border border-border bg-surface px-3 py-1.5 font-mono text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
              />
              <p className="text-xs text-muted">
                Tự động gợi ý khi kế toán lập chứng từ mới cho đối tác này (vẫn có thể chỉnh hoặc bỏ chọn trên từng chứng từ).
              </p>
            </div>
          ) : null}

          <div className="space-y-1.5">
            <label
              htmlFor={taxDialogReasonId}
              className="block text-xs sm:text-sm font-semibold text-foreground"
            >
              Lý do cập nhật (không bắt buộc)
            </label>
            <textarea
              id={taxDialogReasonId}
              data-testid="vfin-edit-tax-type-reason-input"
              rows={2}
              maxLength={500}
              disabled={taxSubmitting}
              value={taxReasonDraft}
              onChange={(e) => {
                setTaxReasonDraft(e.target.value);
                setTaxError(null);
                setTaxIdempotencyKey(createClientIdempotencyKey());
              }}
              placeholder="Ví dụ: Đối tác đã bổ sung hóa đơn VAT hợp lệ…"
              className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
            />
          </div>

          <div className="flex justify-end gap-2 pt-1">
            <Button
              type="button"
              variant="secondary"
              disabled={taxSubmitting}
              onClick={() => {
                setEditingTaxTarget(null);
                setTaxError(null);
              }}
            >
              Hủy
            </Button>
            <Button
              type="submit"
              variant="primary"
              loading={taxSubmitting}
              disabled={taxSubmitting}
              data-testid="vfin-edit-tax-type-submit-btn"
            >
              Lưu loại thuế
            </Button>
          </div>
        </form>
      </FormDialog>
    </PageShell>
  );
}
