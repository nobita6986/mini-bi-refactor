"use client";

import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Ban,
  BarChart3,
  Copy,
  ExternalLink,
  Landmark,
  Pencil,
  Plus,
  RefreshCw,
} from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";

import { EmptyState } from "@/components/reporting/empty-state";
import { StatusBadge } from "@/components/ui/badge";
import { Button, buttonClasses } from "@/components/ui/button";
import {
  DATA_TABLE_CLASS,
  DATA_TABLE_HEAD_CLASS,
  DATA_TABLE_ROW_CLASS,
  DATA_TABLE_TD_CLASS,
  DATA_TABLE_TH_CLASS,
  DataTableContainer,
} from "@/components/ui/data-table";
import { FormDialog } from "@/components/ui/form-dialog";
import { useNotify } from "@/components/ui/notify-provider";
import { StatusBanner } from "@/components/ui/status-banner";
import { hcmTodayIso, VnDateField } from "@/components/ui/vn-date-field";
import { useOrgBranding } from "@/lib/appearance/branding-context";
import { cn } from "@/lib/utils";
import { formatVnDate } from "@/lib/vn-date-format";

import styles from "./branch-finance.module.css";
import {
  BRANCH_FINANCE_LINE_KINDS,
  COST_CATEGORY_CODES,
  COST_CATEGORY_LABELS,
  buildCreateFinanceEntryPayload,
  buildUpsertPeriodPlanPayload,
  buildVoidFinanceEntryPayload,
  classifyFinanceApiFailure,
  createFinanceIdempotencyKey,
  defaultCostCategoryForLineKind,
  evaluateBudgetBand,
  formatFinancePct,
  formatFinanceVnd,
  formatPeriodMonthLabel,
  formatSignedFinanceVnd,
  formatVndInputPreview,
  hcmCurrentPeriodMonth,
  isCostCategoryPrimaryForLineKind,
  normalizeBranchFinanceDetail,
  resolveCostCategoryLabel,
  resolveFinanceLineKindLabel,
  shiftPeriodMonth,
  toSafeVndNumber,
  type BranchFinanceDetailView,
  type BranchFinanceLineKind,
  type BranchFinanceManualEntryView,
  type CostCategoryCode,
} from "./branch-finance-ui-model";

const INPUT_CLASS =
  "h-11 w-full rounded-lg border border-border bg-surface px-3 text-sm text-foreground " +
  "placeholder:text-muted focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring/30 " +
  "disabled:cursor-not-allowed disabled:opacity-60";

export type BranchFinanceTabPanelProps = {
  branchId: string;
  branchKind: "HO" | "BRANCH";
  branchName: string;
  leaseMonthlyRentVnd: string | number | null;
  canManage: boolean;
  initialPeriodMonth?: string;
  initialDataForTest?: BranchFinanceDetailView | null;
  initialDialogForTest?: "plan" | "entry" | "copy" | null;
};

export function BranchFinanceTabPanel({
  branchId,
  branchKind,
  branchName,
  leaseMonthlyRentVnd,
  canManage,
  initialPeriodMonth,
  initialDataForTest,
  initialDialogForTest = null,
}: BranchFinanceTabPanelProps) {
  const branding = useOrgBranding();
  const { shortName } = branding;
  const notify = useNotify();

  const [periodMonth, setPeriodMonth] = useState<string>(
    () => initialPeriodMonth ?? initialDataForTest?.period_month ?? hcmCurrentPeriodMonth(),
  );
  const [data, setData] = useState<BranchFinanceDetailView | null>(
    initialDataForTest ?? null,
  );
  const [loading, setLoading] = useState<boolean>(initialDataForTest === undefined);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const seqRef = useRef(0);

  // Plan Dialog state
  const [planOpen, setPlanOpen] = useState<boolean>(initialDialogForTest === "plan");
  const [planRevExpected, setPlanRevExpected] = useState<string>(() =>
    String(initialDataForTest?.plan.revenue_expected_vnd ?? 0),
  );
  const [planOpexBudget, setPlanOpexBudget] = useState<string>(() =>
    String(initialDataForTest?.plan.opex_budget_vnd ?? 0),
  );
  const [planStatus, setPlanStatus] = useState<"OPEN" | "LOCKED">(
    initialDataForTest?.plan.status ?? "OPEN",
  );
  const [planNotes, setPlanNotes] = useState<string>(
    initialDataForTest?.plan.notes ?? "",
  );
  const [planBusy, setPlanBusy] = useState<boolean>(false);
  const [planError, setPlanError] = useState<string | null>(null);
  const [planIdemKey, setPlanIdemKey] = useState<string>(() =>
    createFinanceIdempotencyKey(),
  );

  // Add Manual Entry Dialog state
  const [entryOpen, setEntryOpen] = useState<boolean>(initialDialogForTest === "entry");
  const [entryLineKind, setEntryLineKind] =
    useState<BranchFinanceLineKind>("OPEX_RECURRING");
  const [entryCategory, setEntryCategory] = useState<CostCategoryCode>("RENT_FACILITY");
  const [entryAmount, setEntryAmount] = useState<string>("");
  const [entryDescription, setEntryDescription] = useState<string>("");
  const [entryOccurredOn, setEntryOccurredOn] = useState<string>(() => hcmTodayIso());
  const [entryProjectId, setEntryProjectId] = useState<string>("");
  const [entryBusy, setEntryBusy] = useState<boolean>(false);
  const [entryError, setEntryError] = useState<string | null>(null);
  const [entryIdemKey, setEntryIdemKey] = useState<string>(() =>
    createFinanceIdempotencyKey(),
  );

  // Void Entry Dialog state
  const [voidTarget, setVoidTarget] = useState<BranchFinanceManualEntryView | null>(null);
  const [voidReason, setVoidReason] = useState<string>("");
  const [voidBusy, setVoidBusy] = useState<boolean>(false);
  const [voidError, setVoidError] = useState<string | null>(null);
  const [voidIdemKey, setVoidIdemKey] = useState<string>(() =>
    createFinanceIdempotencyKey(),
  );

  // Copy Recurring Dialog state
  const [copyOpen, setCopyOpen] = useState<boolean>(initialDialogForTest === "copy");
  const [includeLeaseRent, setIncludeLeaseRent] = useState<boolean>(true);
  const [copyBusy, setCopyBusy] = useState<boolean>(false);
  const [copyError, setCopyError] = useState<string | null>(null);
  const [copyIdemKey, setCopyIdemKey] = useState<string>(() =>
    createFinanceIdempotencyKey(),
  );

  const fetchBranchFinance = useCallback(
    async (targetPeriod: string) => {
      const seq = ++seqRef.current;
      setLoading(true);
      setErrorMsg(null);
      try {
        const res = await fetch(
          `/api/branch-finance/branches/${encodeURIComponent(branchId)}?period_month=${encodeURIComponent(targetPeriod)}`,
          {
            method: "GET",
            credentials: "same-origin",
            cache: "no-store",
            headers: { Accept: "application/json" },
          },
        );
        if (seq !== seqRef.current) return;
        const payload: unknown = await res.json().catch(() => null);
        if (!res.ok) {
          const failure = classifyFinanceApiFailure(res.status, payload);
          setErrorMsg(failure.message);
          setLoading(false);
          return;
        }
        const normalized = normalizeBranchFinanceDetail(payload, {
          branchId,
          branchName,
          branchKind,
          periodMonth: targetPeriod,
        });
        if (!normalized) {
          setErrorMsg("Dữ liệu báo cáo tài chính chi nhánh trả về không đúng định dạng.");
          setLoading(false);
          return;
        }
        setData(normalized);
      } catch {
        if (seq === seqRef.current) {
          setErrorMsg("Mất kết nối máy chủ khi tải dữ liệu P&L chi nhánh.");
        }
      } finally {
        if (seq === seqRef.current) {
          setLoading(false);
        }
      }
    },
    [branchId, branchKind, branchName],
  );

  useEffect(() => {
    if (initialDataForTest !== undefined) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) void fetchBranchFinance(periodMonth);
    });
    return () => {
      cancelled = true;
    };
  }, [fetchBranchFinance, initialDataForTest, periodMonth]);

  const changePeriod = (nextPeriod: string) => {
    setPeriodMonth(nextPeriod);
    if (initialDataForTest !== undefined) {
      void fetchBranchFinance(nextPeriod);
    }
  };

  const openPlanDialog = () => {
    setPlanRevExpected(String(data?.plan.revenue_expected_vnd ?? 0));
    setPlanOpexBudget(String(data?.plan.opex_budget_vnd ?? 0));
    setPlanStatus(data?.plan.status ?? "OPEN");
    setPlanNotes(data?.plan.notes ?? "");
    setPlanError(null);
    setPlanIdemKey(createFinanceIdempotencyKey());
    setPlanOpen(true);
  };

  const openEntryDialog = () => {
    setEntryLineKind("OPEX_RECURRING");
    setEntryCategory(defaultCostCategoryForLineKind("OPEX_RECURRING"));
    setEntryAmount("");
    setEntryDescription("");
    setEntryOccurredOn(
      periodMonth === hcmCurrentPeriodMonth() ? hcmTodayIso() : `${periodMonth}-01`,
    );
    setEntryProjectId("");
    setEntryError(null);
    setEntryIdemKey(createFinanceIdempotencyKey());
    setEntryOpen(true);
  };

  const openCopyRecurringDialog = () => {
    setIncludeLeaseRent(true);
    setCopyError(null);
    setCopyIdemKey(createFinanceIdempotencyKey());
    setCopyOpen(true);
  };

  const handlePlanSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (planBusy) return;
    const built = buildUpsertPeriodPlanPayload({
      branchId,
      periodMonth,
      revenueExpectedRaw: planRevExpected,
      opexBudgetRaw: planOpexBudget,
      status: planStatus,
      notes: planNotes,
      expectedVersion: data?.plan.version,
    });
    if (!built.ok) {
      setPlanError(built.message);
      return;
    }

    setPlanBusy(true);
    setPlanError(null);
    try {
      const res = await fetch("/api/branch-finance/plans", {
        method: "PUT",
        credentials: "same-origin",
        cache: "no-store",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          "Idempotency-Key": planIdemKey,
        },
        body: JSON.stringify(built.body),
      });
      const payload: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        const failure = classifyFinanceApiFailure(res.status, payload);
        if (failure.rotateIdempotencyKey) setPlanIdemKey(createFinanceIdempotencyKey());
        setPlanError(failure.message);
        setPlanBusy(false);
        return;
      }
      setPlanBusy(false);
      setPlanOpen(false);
      notify.success({
        title: `Đã lưu kế hoạch tài chính ${formatPeriodMonthLabel(periodMonth)}`,
      });
      await fetchBranchFinance(periodMonth);
    } catch {
      setPlanBusy(false);
      setPlanError("Mất kết nối mạng khi lưu kế hoạch kỳ.");
    }
  };

  const handleCreateEntrySubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (entryBusy) return;
    const built = buildCreateFinanceEntryPayload({
      branchId,
      periodMonth,
      projectId: entryProjectId,
      lineKind: entryLineKind,
      costCategoryCode: entryCategory,
      amountRaw: entryAmount,
      description: entryDescription,
      occurredOn: entryOccurredOn,
    });
    if (!built.ok) {
      setEntryError(built.message);
      return;
    }

    setEntryBusy(true);
    setEntryError(null);
    try {
      const res = await fetch("/api/branch-finance/entries", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          "Idempotency-Key": entryIdemKey,
        },
        body: JSON.stringify(built.body),
      });
      const payload: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        const failure = classifyFinanceApiFailure(res.status, payload);
        if (failure.rotateIdempotencyKey) setEntryIdemKey(createFinanceIdempotencyKey());
        setEntryError(failure.message);
        setEntryBusy(false);
        return;
      }
      setEntryBusy(false);
      setEntryOpen(false);
      notify.success({ title: "Đã ghi nhận bút toán tài chính chi nhánh" });
      await fetchBranchFinance(periodMonth);
    } catch {
      setEntryBusy(false);
      setEntryError("Mất kết nối mạng khi ghi nhận bút toán.");
    }
  };

  const handleVoidSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!voidTarget || voidBusy) return;
    const built = buildVoidFinanceEntryPayload(voidReason);
    if (!built.ok) {
      setVoidError(built.message);
      return;
    }

    setVoidBusy(true);
    setVoidError(null);
    try {
      const res = await fetch(
        `/api/branch-finance/entries/${encodeURIComponent(voidTarget.entry_id)}/void`,
        {
          method: "POST",
          credentials: "same-origin",
          cache: "no-store",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/json",
            "Idempotency-Key": voidIdemKey,
          },
          body: JSON.stringify(built.body),
        },
      );
      const payload: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        const failure = classifyFinanceApiFailure(res.status, payload);
        if (failure.rotateIdempotencyKey) setVoidIdemKey(createFinanceIdempotencyKey());
        setVoidError(failure.message);
        setVoidBusy(false);
        return;
      }
      setVoidBusy(false);
      setVoidTarget(null);
      notify.success({ title: "Đã hủy bút toán và giữ vết kiểm toán" });
      await fetchBranchFinance(periodMonth);
    } catch {
      setVoidBusy(false);
      setVoidError("Mất kết nối mạng khi hủy bút toán.");
    }
  };

  const handleCopyRecurringSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (copyBusy) return;
    setCopyBusy(true);
    setCopyError(null);
    try {
      const res = await fetch("/api/branch-finance/copy-recurring", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          "Idempotency-Key": copyIdemKey,
        },
        body: JSON.stringify({
          branch_id: branchId,
          period_month: periodMonth,
          include_lease_rent: includeLeaseRent,
        }),
      });
      const payload: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        const failure = classifyFinanceApiFailure(res.status, payload);
        if (failure.rotateIdempotencyKey) setCopyIdemKey(createFinanceIdempotencyKey());
        setCopyError(failure.message);
        setCopyBusy(false);
        return;
      }
      setCopyBusy(false);
      setCopyOpen(false);
      const copyData =
        payload &&
        typeof payload === "object" &&
        "data" in payload &&
        payload.data &&
        typeof payload.data === "object"
          ? (payload.data as { copied_count?: unknown; lease_added?: unknown })
          : null;
      const copiedCount =
        typeof copyData?.copied_count === "number" ? copyData.copied_count : null;
      const leaseAdded =
        typeof copyData?.lease_added === "number" ? copyData.lease_added : 0;
      const totalAdded = (copiedCount ?? 0) + leaseAdded;
      if (copiedCount !== null && totalAdded === 0) {
        notify.info({
          title: `Không có chi phí cố định mới để sao chép sang ${formatPeriodMonthLabel(periodMonth)}`,
          description:
            "Các khoản cố định tháng trước đã được sao chép trước đó hoặc tháng trước chưa có khoản cố định nào.",
        });
      } else {
        notify.success({
          title:
            copiedCount !== null
              ? `Đã sao chép ${totalAdded} khoản chi phí cố định sang ${formatPeriodMonthLabel(periodMonth)}`
              : `Đã sao chép chi phí cố định sang ${formatPeriodMonthLabel(periodMonth)}`,
        });
      }
      await fetchBranchFinance(periodMonth);
    } catch {
      setCopyBusy(false);
      setCopyError("Mất kết nối mạng khi sao chép chi phí cố định tháng trước.");
    }
  };

  const leaseRentNum = toSafeVndNumber(leaseMonthlyRentVnd);
  const accessTier = data?.access_tier ?? (canManage ? "FULL_FINANCE" : "BRANCH_OPS");
  const isFullFinance = accessTier === "FULL_FINANCE";
  const effectiveCanManage = canManage && isFullFinance;
  const isPlanLocked = data?.plan.status === "LOCKED";
  const effectiveKind = data?.branch_kind ?? branchKind;
  const isHo = effectiveKind === "HO";

  const trendMaxVal = useMemo(() => {
    const pts = data?.six_month_trend ?? [];
    let max = 1;
    for (const p of pts) {
      if (isFullFinance && p.revenue_vnd > max) max = p.revenue_vnd;
      if (p.opex_vnd > max) max = p.opex_vnd;
      if (p.capex_vnd > max) max = p.capex_vnd;
      if (p.total_cost_vnd > max) max = p.total_cost_vnd;
    }
    return max;
  }, [data?.six_month_trend, isFullFinance]);

  const hoBudgetEval = useMemo(() => {
    if (!data) return null;
    return evaluateBudgetBand(data.summary.total_cost_vnd, data.plan.opex_budget_vnd);
  }, [data]);

  return (
    <div className="space-y-4" data-testid="branch-panel-finance">
      {/* Toolbar: Period Selector & Actions */}
      <section className={cn(styles.surfacePanel, "p-4 sm:p-5 space-y-3")} data-bi-panel="card">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Landmark className="h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-base font-semibold text-[var(--navy)]">
                  {isFullFinance
                    ? `Tài chính & P&L theo Kỳ — ${branchName}`
                    : `Chi phí Vận hành & Mua sắm — ${branchName}`}
                </h2>
                {data ? (
                  <StatusBadge tone={data.plan.status === "LOCKED" ? "warning" : "success"}>
                    {data.plan.status === "LOCKED" ? "Đã khóa sổ kỳ" : "Kỳ đang mở"}
                  </StatusBadge>
                ) : null}
              </div>
              <p className="text-xs text-muted">
                {isFullFinance
                  ? "Tổng hợp live Phiếu phê duyệt, Công nợ NLĐ đối tác và bút toán bổ sung theo kỳ (không tính trùng)."
                  : "Theo dõi chi phí OPEX, CAPEX và danh sách phiếu đề xuất của đơn vị trong kỳ."}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center gap-1 rounded-lg border border-border bg-surface-muted p-1">
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="Kỳ tháng trước"
                disabled={loading}
                onClick={() => changePeriod(shiftPeriodMonth(periodMonth, -1))}
                data-testid="branch-finance-prev-period-btn"
              >
                <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              </Button>
              <input
                type="month"
                aria-label="Chọn kỳ kế toán (YYYY-MM)"
                data-testid="branch-finance-period-input"
                className="h-8 rounded-md border border-transparent bg-surface px-2 font-mono text-xs font-semibold text-[var(--navy)] focus:border-primary focus:outline-none"
                value={periodMonth}
                onChange={(e) => {
                  if (e.target.value) changePeriod(e.target.value);
                }}
              />
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="Kỳ tháng sau"
                disabled={loading}
                onClick={() => changePeriod(shiftPeriodMonth(periodMonth, 1))}
                data-testid="branch-finance-next-period-btn"
              >
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Button>
            </div>

            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={loading}
              onClick={() => void fetchBranchFinance(periodMonth)}
              data-testid="branch-finance-refresh-btn"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              Làm mới
            </Button>

            {isFullFinance ? (
              <Link
                href={`/finance/branches?period_month=${encodeURIComponent(periodMonth)}`}
                className={buttonClasses({ variant: "outline", size: "sm" })}
                data-testid="branch-finance-company-overview-link"
              >
                <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                So sánh toàn công ty
              </Link>
            ) : null}
          </div>
        </div>

        {effectiveCanManage ? (
          <div className="flex flex-wrap items-center gap-2 border-t border-border/70 pt-3">
            <Button
              type="button"
              variant="soft"
              size="sm"
              onClick={openPlanDialog}
              data-testid="branch-finance-edit-plan-btn"
            >
              <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
              {isHo ? "Đặt hạn mức OPEX HO" : "Kế hoạch Thu & Hạn mức OPEX"}
            </Button>
            <Button
              type="button"
              variant="primary"
              size="sm"
              disabled={isPlanLocked}
              onClick={openEntryDialog}
              data-testid="branch-finance-add-entry-btn"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              + Nhập bút toán ngoài đề xuất
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={isPlanLocked}
              onClick={openCopyRecurringDialog}
              data-testid="branch-finance-copy-recurring-btn"
            >
              <Copy className="h-3.5 w-3.5" aria-hidden="true" />
              Sao chép chi phí cố định tháng trước
            </Button>
          </div>
        ) : null}
      </section>

      {errorMsg ? (
        <StatusBanner tone="error" title="Không tải được dữ liệu tài chính chi nhánh">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span>{errorMsg}</span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void fetchBranchFinance(periodMonth)}
            >
              Thử lại
            </Button>
          </div>
        </StatusBanner>
      ) : null}

      {loading && !data ? (
        <div
          className={cn(styles.surfacePanel, "p-8 text-center text-sm text-muted")}
          role="status"
        >
          Đang tổng hợp dữ liệu tài chính {formatPeriodMonthLabel(periodMonth)}…
        </div>
      ) : null}

      {data ? (
        <>
          {/* HO Special Cost-Center Callout (NEVER false red 100% loss) */}
          {isFullFinance && isHo && hoBudgetEval ? (
            <section
              className={styles.hoCostCenterBanner}
              data-testid="branch-finance-ho-cost-center-card"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-sm font-semibold text-[var(--navy)]">
                      Trung tâm Chi phí Trụ sở chính (HO) — Không chấm lỗ doanh thu trực tiếp
                    </h3>
                    <StatusBadge
                      tone={
                        hoBudgetEval.band === "RED"
                          ? "danger"
                          : hoBudgetEval.band === "AMBER"
                            ? "warning"
                            : hoBudgetEval.band === "GREEN"
                              ? "success"
                              : "neutral"
                      }
                    >
                      {hoBudgetEval.label}
                    </StatusBadge>
                  </div>
                  <p className="text-xs text-muted">
                    Tổng chi HO / Hạn mức OPEX HO:{" "}
                    <strong className="font-mono text-foreground">
                      {formatFinanceVnd(data.summary.total_cost_vnd)} /{" "}
                      {formatFinanceVnd(data.plan.opex_budget_vnd)}
                    </strong>
                    {data.summary.ho_cost_share_of_company_revenue_pct !== null ? (
                      <>
                        {" "}
                        · Tỷ trọng Chi phí HO / Tổng doanh thu công ty:{" "}
                        <strong className="font-mono text-[var(--navy)]">
                          {formatFinancePct(
                            data.summary.ho_cost_share_of_company_revenue_pct,
                          )}
                        </strong>
                      </>
                    ) : null}
                  </p>
                </div>
              </div>

              {data.plan.opex_budget_vnd > 0 ? (
                <div className="mt-2.5">
                  <div className={styles.progressTrack} aria-hidden="true">
                    <div
                      className={
                        hoBudgetEval.band === "RED"
                          ? styles.progressFillRed
                          : hoBudgetEval.band === "AMBER"
                            ? styles.progressFillAmber
                            : styles.progressFillGreen
                      }
                      style={{ width: `${hoBudgetEval.clampedWidthPct}%` }}
                    />
                  </div>
                </div>
              ) : null}
            </section>
          ) : null}

          {/* KPI Strip */}
          {isFullFinance ? (
            <section className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {isHo ? (
                <>
                  <div className={styles.kpiCard} data-testid="branch-finance-kpi-ho-spend">
                    <span className={styles.kpiLabel}>Tổng chi phí HO trong kỳ</span>
                    <span className={styles.kpiValue}>
                      {formatFinanceVnd(data.summary.total_cost_vnd)}
                    </span>
                    <span className={styles.kpiSubtext}>
                      Hạn mức OPEX HO: {formatFinanceVnd(data.plan.opex_budget_vnd)}
                    </span>
                  </div>
                  <div className={styles.kpiCard} data-testid="branch-finance-kpi-ho-share">
                    <span className={styles.kpiLabel}>
                      % Chi phí HO / Tổng doanh thu công ty
                    </span>
                    <span className={styles.kpiValue}>
                      {formatFinancePct(data.summary.ho_cost_share_of_company_revenue_pct)}
                    </span>
                    <span className={styles.kpiSubtext}>
                      Đánh giá theo tỷ trọng trung tâm chi phí
                    </span>
                  </div>
                  <div className={styles.kpiCard}>
                    <span className={styles.kpiLabel}>OPEX &amp; CAPEX tại HO</span>
                    <span className={styles.kpiValue}>
                      {formatFinanceVnd(
                        data.summary.opex_total_vnd + data.summary.capex_total_vnd,
                      )}
                    </span>
                    <span className={styles.kpiSubtext}>
                      OPEX {formatFinanceVnd(data.summary.opex_total_vnd)} · CAPEX{" "}
                      {formatFinanceVnd(data.summary.capex_total_vnd)}
                    </span>
                  </div>
                  <div className={styles.kpiCard}>
                    <span className={styles.kpiLabel}>Đề xuất đang chờ duyệt</span>
                    <span className={styles.kpiValue}>
                      {formatFinanceVnd(data.summary.pending_approvals_vnd)}
                    </span>
                    <span className={styles.kpiSubtext}>
                      Phiếu đang xử lý trong {formatPeriodMonthLabel(data.period_month)}
                    </span>
                  </div>
                </>
              ) : (
                <>
                  <div className={styles.kpiCard} data-testid="branch-finance-kpi-revenue">
                    <span className={styles.kpiLabel}>Doanh thu thực tế kỳ</span>
                    <span className={styles.kpiValue}>
                      {formatFinanceVnd(data.summary.revenue_actual_vnd)}
                    </span>
                    <span className={styles.kpiSubtext}>
                      Kỳ vọng: {formatFinanceVnd(data.plan.revenue_expected_vnd)}
                    </span>
                  </div>
                  <div className={styles.kpiCard} data-testid="branch-finance-kpi-cost">
                    <span className={styles.kpiLabel}>Tổng chi phí (1+2+3+4)</span>
                    <span className={styles.kpiValue}>
                      {formatFinanceVnd(data.summary.total_cost_vnd)}
                    </span>
                    <span className={styles.kpiSubtext}>
                      Chờ duyệt thêm: {formatFinanceVnd(data.summary.pending_approvals_vnd)}
                    </span>
                  </div>
                  <div className={styles.kpiCard} data-testid="branch-finance-kpi-gross">
                    <span className={styles.kpiLabel}>Lợi nhuận gộp vận hành</span>
                    <span className={styles.kpiValue}>
                      {formatSignedFinanceVnd(data.summary.gross_margin_vnd)}
                    </span>
                    <span className={styles.kpiSubtext}>
                      Doanh thu − Lương NLĐ ({shortName} + Vendor)
                    </span>
                  </div>
                  <div className={styles.kpiCard} data-testid="branch-finance-kpi-net">
                    <span className={styles.kpiLabel}>Chênh lệch sau tổng chi</span>
                    <span
                      className={cn(
                        styles.kpiValue,
                        data.summary.net_after_capex_vnd < 0 && "text-rose-600",
                      )}
                    >
                      {formatSignedFinanceVnd(data.summary.net_after_capex_vnd)}
                    </span>
                    <span className={styles.kpiSubtext}>
                      Trước CAPEX: {formatSignedFinanceVnd(data.summary.net_operating_vnd)}
                    </span>
                  </div>
                </>
              )}
            </section>
          ) : (
            /* BRANCH_OPS Tier: STRICTLY ONLY OPEX + CAPEX + Pending Approvals (ZERO Revenue/Payroll/Lease/P&L) */
            <section
              className="grid grid-cols-1 gap-3 sm:grid-cols-3"
              data-testid="branch-finance-ops-only-kpis"
            >
              <div className={styles.kpiCard}>
                <span className={styles.kpiLabel}>Chi phí vận hành (OPEX) trong kỳ</span>
                <span className={styles.kpiValue}>
                  {formatFinanceVnd(data.summary.opex_total_vnd)}
                </span>
                <span className={styles.kpiSubtext}>
                  Phiếu chi tiêu &amp; vận hành chi nhánh
                </span>
              </div>
              <div className={styles.kpiCard}>
                <span className={styles.kpiLabel}>Mua sắm tài sản (CAPEX) trong kỳ</span>
                <span className={styles.kpiValue}>
                  {formatFinanceVnd(data.summary.capex_total_vnd)}
                </span>
                <span className={styles.kpiSubtext}>
                  Thiết bị vật lý &amp; tài sản số gắn chi nhánh
                </span>
              </div>
              <div className={styles.kpiCard}>
                <span className={styles.kpiLabel}>Đề xuất đang chờ duyệt</span>
                <span className={styles.kpiValue}>
                  {formatFinanceVnd(data.summary.pending_approvals_vnd)}
                </span>
                <span className={styles.kpiSubtext}>
                  Đang trình duyệt trong {formatPeriodMonthLabel(data.period_month)}
                </span>
              </div>
            </section>
          )}

          {/* Main 2-Column Grid: 1-Page P&L Table (FULL_FINANCE only) + 6-Month Mini Bar Chart */}
          <div
            className={cn(
              "grid grid-cols-1 gap-4",
              isFullFinance && "lg:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)]",
            )}
          >
            {isFullFinance ? (
              <section
                className={cn(styles.surfacePanel, "p-4 sm:p-5 space-y-3")}
                data-bi-panel="card"
                data-testid="branch-finance-pnl-table"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-[var(--navy)]">
                    Bảng P&amp;L 1 trang — {formatPeriodMonthLabel(data.period_month)}
                  </h3>
                  {data.plan.notes ? (
                    <span className="text-xs text-muted">
                      Ghi chú kỳ: {data.plan.notes}
                    </span>
                  ) : null}
                </div>

                <DataTableContainer>
                  <table className={DATA_TABLE_CLASS}>
                    <thead className={DATA_TABLE_HEAD_CLASS}>
                      <tr>
                        <th scope="col" className={DATA_TABLE_TH_CLASS}>
                          Khoản mục P&amp;L
                        </th>
                        <th scope="col" className={DATA_TABLE_TH_CLASS}>
                          Nguồn ghi nhận
                        </th>
                        <th scope="col" className={cn(DATA_TABLE_TH_CLASS, "text-right")}>
                          Số tiền (VNĐ)
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {/* THU */}
                      <tr className={styles.pnlGroupHeader}>
                        <td colSpan={3} className="px-3.5 py-2">
                          THU — Doanh thu đơn vị
                        </td>
                      </tr>
                      <tr className={DATA_TABLE_ROW_CLASS}>
                        <td className={DATA_TABLE_TD_CLASS}>Doanh thu kỳ vọng</td>
                        <td className={cn(DATA_TABLE_TD_CLASS, "text-xs text-muted")}>
                          Kế hoạch kỳ
                        </td>
                        <td
                          className={cn(
                            DATA_TABLE_TD_CLASS,
                            "text-right font-mono tabular-nums text-muted",
                          )}
                        >
                          {formatFinanceVnd(data.plan.revenue_expected_vnd)}
                        </td>
                      </tr>
                      <tr className={DATA_TABLE_ROW_CLASS}>
                        <td className={cn(DATA_TABLE_TD_CLASS, "font-semibold")}>
                          Doanh thu thực tế
                        </td>
                        <td className={cn(DATA_TABLE_TD_CLASS, "text-xs text-muted")}>
                          Bút toán doanh thu
                        </td>
                        <td
                          className={cn(
                            DATA_TABLE_TD_CLASS,
                            "text-right font-mono font-semibold tabular-nums text-[var(--navy)]",
                          )}
                        >
                          {formatFinanceVnd(data.summary.revenue_actual_vnd)}
                        </td>
                      </tr>

                      {/* CHI (1) */}
                      <tr className={styles.pnlGroupHeader}>
                        <td colSpan={3} className="px-3.5 py-2">
                          {`CHI (1) — Lương NLĐ ${shortName} & Vendor`}
                        </td>
                      </tr>
                      <tr className={DATA_TABLE_ROW_CLASS}>
                        <td className={DATA_TABLE_TD_CLASS}>
                          {`Lương NLĐ — ${shortName} tự tuyển`}
                        </td>
                        <td className={cn(DATA_TABLE_TD_CLASS, "text-xs text-muted")}>
                          Bút toán lương NLĐ
                        </td>
                        <td
                          className={cn(
                            DATA_TABLE_TD_CLASS,
                            "text-right font-mono tabular-nums",
                          )}
                        >
                          {formatFinanceVnd(data.summary.worker_payroll_hrp_vnd)}
                        </td>
                      </tr>
                      <tr className={DATA_TABLE_ROW_CLASS}>
                        <td className={DATA_TABLE_TD_CLASS}>Lương NLĐ — Vendor / CTV</td>
                        <td className={cn(DATA_TABLE_TD_CLASS, "text-xs text-muted")}>
                          Tự động từ Sổ công nợ Vendor (+ điều chỉnh)
                        </td>
                        <td
                          className={cn(
                            DATA_TABLE_TD_CLASS,
                            "text-right font-mono tabular-nums",
                          )}
                        >
                          {formatFinanceVnd(data.summary.worker_payroll_vendor_vnd)}
                        </td>
                      </tr>

                      {/* CHI (2) */}
                      <tr className={styles.pnlGroupHeader}>
                        <td colSpan={3} className="px-3.5 py-2">
                          CHI (2) — Lương NV nội bộ
                        </td>
                      </tr>
                      <tr className={DATA_TABLE_ROW_CLASS}>
                        <td className={DATA_TABLE_TD_CLASS}>
                          Lương nhân viên nội bộ chi nhánh
                        </td>
                        <td className={cn(DATA_TABLE_TD_CLASS, "text-xs text-muted")}>
                          Tổng hợp lương nội bộ
                        </td>
                        <td
                          className={cn(
                            DATA_TABLE_TD_CLASS,
                            "text-right font-mono tabular-nums",
                          )}
                        >
                          {formatFinanceVnd(data.summary.staff_payroll_vnd)}
                        </td>
                      </tr>

                      {/* CHI (3) OPEX */}
                      <tr className={styles.pnlGroupHeader}>
                        <td colSpan={3} className="px-3.5 py-2">
                          CHI (3) — Chi phí hoạt động (OPEX)
                        </td>
                      </tr>
                      <tr className={DATA_TABLE_ROW_CLASS}>
                        <td className={DATA_TABLE_TD_CLASS}>
                          Tổng OPEX (thường xuyên + đột xuất)
                        </td>
                        <td className={cn(DATA_TABLE_TD_CLASS, "text-xs text-muted")}>
                          Tự động từ Phiếu phê duyệt + bút toán ngoài luồng (Hạn mức:{" "}
                          {formatFinanceVnd(data.plan.opex_budget_vnd)})
                        </td>
                        <td
                          className={cn(
                            DATA_TABLE_TD_CLASS,
                            "text-right font-mono font-medium tabular-nums",
                          )}
                        >
                          {formatFinanceVnd(data.summary.opex_total_vnd)}
                        </td>
                      </tr>

                      {/* CHI (4) CAPEX */}
                      <tr className={styles.pnlGroupHeader}>
                        <td colSpan={3} className="px-3.5 py-2">
                          CHI (4) — Chi phí mua sắm tài sản (CAPEX)
                        </td>
                      </tr>
                      <tr className={DATA_TABLE_ROW_CLASS}>
                        <td className={DATA_TABLE_TD_CLASS}>
                          Tổng CAPEX (tài sản vật lý &amp; tài sản số)
                        </td>
                        <td className={cn(DATA_TABLE_TD_CLASS, "text-xs text-muted")}>
                          Tự động từ Phiếu mua sắm tài sản + bút toán CAPEX
                        </td>
                        <td
                          className={cn(
                            DATA_TABLE_TD_CLASS,
                            "text-right font-mono font-medium tabular-nums",
                          )}
                        >
                          {formatFinanceVnd(data.summary.capex_total_vnd)}
                        </td>
                      </tr>

                      {/* KẾT QUẢ */}
                      <tr className={styles.pnlGroupHeader}>
                        <td colSpan={3} className="px-3.5 py-2">
                          KẾT QUẢ
                        </td>
                      </tr>
                      {isHo ? (
                        <>
                          <tr className={styles.pnlResultRow}>
                            <td className={DATA_TABLE_TD_CLASS}>
                              Tổng chi HO / Hạn mức OPEX HO
                            </td>
                            <td className={cn(DATA_TABLE_TD_CLASS, "text-xs text-muted")}>
                              Trung tâm chi phí Trụ sở chính
                            </td>
                            <td
                              className={cn(
                                DATA_TABLE_TD_CLASS,
                                "text-right font-mono tabular-nums text-[var(--navy)]",
                              )}
                            >
                              {formatFinanceVnd(data.summary.total_cost_vnd)} /{" "}
                              {formatFinanceVnd(data.plan.opex_budget_vnd)}
                            </td>
                          </tr>
                          <tr className={styles.pnlResultRow}>
                            <td className={DATA_TABLE_TD_CLASS}>
                              Tỷ trọng Chi phí HO / Tổng doanh thu công ty
                            </td>
                            <td className={cn(DATA_TABLE_TD_CLASS, "text-xs text-muted")}>
                              So với tổng doanh thu toàn hệ thống
                            </td>
                            <td
                              className={cn(
                                DATA_TABLE_TD_CLASS,
                                "text-right font-mono tabular-nums text-[var(--navy)]",
                              )}
                            >
                              {formatFinancePct(
                                data.summary.ho_cost_share_of_company_revenue_pct,
                              )}
                            </td>
                          </tr>
                        </>
                      ) : (
                        <>
                          <tr className={styles.pnlResultRow}>
                            <td className={DATA_TABLE_TD_CLASS}>Lợi nhuận gộp vận hành</td>
                            <td className={cn(DATA_TABLE_TD_CLASS, "text-xs text-muted")}>
                              {`Doanh thu − Lương NLĐ (${shortName} + Vendor)`}
                            </td>
                            <td
                              className={cn(
                                DATA_TABLE_TD_CLASS,
                                "text-right font-mono tabular-nums",
                              )}
                            >
                              {formatSignedFinanceVnd(data.summary.gross_margin_vnd)}
                            </td>
                          </tr>
                          <tr className={styles.pnlResultRow}>
                            <td className={DATA_TABLE_TD_CLASS}>
                              Chênh lệch thuần (không tính CAPEX)
                            </td>
                            <td className={cn(DATA_TABLE_TD_CLASS, "text-xs text-muted")}>
                              Lợi nhuận gộp − Lương NV − OPEX
                            </td>
                            <td
                              className={cn(
                                DATA_TABLE_TD_CLASS,
                                "text-right font-mono tabular-nums",
                                data.summary.net_operating_vnd < 0 && "text-rose-600",
                              )}
                            >
                              {formatSignedFinanceVnd(data.summary.net_operating_vnd)}
                            </td>
                          </tr>
                          <tr className={styles.pnlResultRow}>
                            <td className={cn(DATA_TABLE_TD_CLASS, "font-bold")}>
                              Chênh lệch sau tổng chi (có CAPEX)
                            </td>
                            <td className={cn(DATA_TABLE_TD_CLASS, "text-xs text-muted")}>
                              Doanh thu − Tổng chi (1+2+3+4)
                            </td>
                            <td
                              className={cn(
                                DATA_TABLE_TD_CLASS,
                                "text-right font-mono font-bold tabular-nums",
                                data.summary.net_after_capex_vnd < 0
                                  ? "text-rose-600"
                                  : "text-emerald-700",
                              )}
                            >
                              {formatSignedFinanceVnd(data.summary.net_after_capex_vnd)}
                            </td>
                          </tr>
                        </>
                      )}
                    </tbody>
                  </table>
                </DataTableContainer>
              </section>
            ) : null}

            {/* 6-Month Mini Bar Chart */}
            <section
              className={cn(styles.surfacePanel, "p-4 sm:p-5 space-y-3")}
              data-bi-panel="card"
              data-testid="branch-finance-six-month-chart"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <BarChart3 className="h-4 w-4 text-primary" aria-hidden="true" />
                  <h3 className="text-sm font-semibold text-[var(--navy)]">
                    Xu hướng 6 tháng gần nhất
                  </h3>
                </div>
                <div className="flex flex-wrap items-center gap-3 text-[11px] text-muted">
                  {isFullFinance && !isHo ? (
                    <span className="inline-flex items-center gap-1">
                      <span className="inline-block h-2.5 w-2.5 rounded-sm bg-emerald-600" />
                      Thu
                    </span>
                  ) : null}
                  <span className="inline-flex items-center gap-1">
                    <span className="inline-block h-2.5 w-2.5 rounded-sm bg-primary" />
                    OPEX
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span className="inline-block h-2.5 w-2.5 rounded-sm bg-amber-600" />
                    CAPEX
                  </span>
                </div>
              </div>

              {data.six_month_trend.length === 0 ? (
                <p className="py-6 text-center text-xs text-muted">
                  Chưa có chuỗi dữ liệu lịch sử 6 tháng.
                </p>
              ) : (
                <div className={styles.trendGrid}>
                  {data.six_month_trend.map((pt) => {
                    const revH = Math.max(
                      4,
                      Math.round((pt.revenue_vnd / trendMaxVal) * 84),
                    );
                    const opexH = Math.max(
                      4,
                      Math.round((pt.opex_vnd / trendMaxVal) * 84),
                    );
                    const capexH = Math.max(
                      4,
                      Math.round((pt.capex_vnd / trendMaxVal) * 84),
                    );
                    return (
                      <div key={pt.period_month} className={styles.trendCol}>
                        <div className={styles.trendBarsWrap}>
                          {isFullFinance && !isHo ? (
                            <div
                              className={styles.barRevenue}
                              style={{ height: `${pt.revenue_vnd > 0 ? revH : 2}px` }}
                              title={`Thu ${pt.period_month}: ${formatFinanceVnd(pt.revenue_vnd)}`}
                            />
                          ) : null}
                          <div
                            className={styles.barOpex}
                            style={{ height: `${pt.opex_vnd > 0 ? opexH : 2}px` }}
                            title={`OPEX ${pt.period_month}: ${formatFinanceVnd(pt.opex_vnd)}`}
                          />
                          <div
                            className={styles.barCapex}
                            style={{ height: `${pt.capex_vnd > 0 ? capexH : 2}px` }}
                            title={`CAPEX ${pt.period_month}: ${formatFinanceVnd(pt.capex_vnd)}`}
                          />
                        </div>
                        <span className="font-mono text-[11px] font-medium text-muted">
                          {pt.period_month}
                        </span>
                        <span className="font-mono text-[10px] text-foreground tabular-nums">
                          {formatFinanceVnd(
                            isFullFinance ? pt.total_cost_vnd : pt.opex_vnd + pt.capex_vnd,
                          )}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </div>

          {/* Manual Entries Ledger (FULL_FINANCE only) */}
          {isFullFinance ? (
            <section
              className={cn(styles.surfacePanel, "p-4 sm:p-5 space-y-3")}
              data-bi-panel="card"
              data-testid="branch-finance-manual-entries-section"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold text-[var(--navy)]">
                    Sổ bút toán ngoài luồng Phê duyệt ({data.manual_entries.length})
                  </h3>
                  <p className="text-xs text-muted">
                    Các khoản doanh thu, lương tổng hợp hoặc chi phí cố định chưa đi qua Phiếu phê duyệt.
                  </p>
                </div>
              </div>

              {data.manual_entries.length === 0 ? (
                <EmptyState
                  title="Chưa có bút toán thủ công trong kỳ"
                  description="Bấm '+ Nhập bút toán ngoài đề xuất' hoặc 'Sao chép chi phí cố định tháng trước' để ghi nhận."
                />
              ) : (
                <DataTableContainer>
                  <table className={DATA_TABLE_CLASS}>
                    <thead className={DATA_TABLE_HEAD_CLASS}>
                      <tr>
                        <th scope="col" className={DATA_TABLE_TH_CLASS}>
                          Ngày phát sinh
                        </th>
                        <th scope="col" className={DATA_TABLE_TH_CLASS}>
                          Loại bút toán &amp; Danh mục
                        </th>
                        <th scope="col" className={DATA_TABLE_TH_CLASS}>
                          Diễn giải
                        </th>
                        <th scope="col" className={cn(DATA_TABLE_TH_CLASS, "text-right")}>
                          Số tiền
                        </th>
                        <th scope="col" className={DATA_TABLE_TH_CLASS}>
                          Trạng thái
                        </th>
                        {effectiveCanManage ? (
                          <th scope="col" className={cn(DATA_TABLE_TH_CLASS, "text-right")}>
                            Thao tác
                          </th>
                        ) : null}
                      </tr>
                    </thead>
                    <tbody>
                      {data.manual_entries.map((entry) => {
                        const isVoided = Boolean(entry.voided_at);
                        return (
                          <tr
                            key={entry.entry_id}
                            className={cn(DATA_TABLE_ROW_CLASS, isVoided && "opacity-60")}
                          >
                            <td className={cn(DATA_TABLE_TD_CLASS, "font-mono text-xs")}>
                              {formatVnDate(entry.occurred_on)}
                            </td>
                            <td className={DATA_TABLE_TD_CLASS}>
                              <div className="font-medium text-foreground">
                                {resolveFinanceLineKindLabel(entry.line_kind, branding)}
                              </div>
                              <div className="text-xs text-muted">
                                {resolveCostCategoryLabel(entry.cost_category_code)}
                                {entry.project_id ? ` · Dự án ${entry.project_id}` : ""}
                              </div>
                            </td>
                            <td className={DATA_TABLE_TD_CLASS}>
                              <div className="text-sm text-foreground">{entry.description}</div>
                              {isVoided && entry.void_reason ? (
                                <div className="text-xs text-rose-600">
                                  Lý do hủy: {entry.void_reason}
                                </div>
                              ) : null}
                            </td>
                            <td
                              className={cn(
                                DATA_TABLE_TD_CLASS,
                                "text-right font-mono font-semibold tabular-nums",
                                isVoided && "line-through",
                              )}
                            >
                              {formatFinanceVnd(entry.amount_vnd)}
                            </td>
                            <td className={DATA_TABLE_TD_CLASS}>
                              {isVoided ? (
                                <StatusBadge tone="danger">Đã hủy (Void)</StatusBadge>
                              ) : (
                                <StatusBadge tone="success">Hiệu lực</StatusBadge>
                              )}
                            </td>
                            {effectiveCanManage ? (
                              <td className={cn(DATA_TABLE_TD_CLASS, "text-right")}>
                                {!isVoided && !isPlanLocked ? (
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    onClick={() => {
                                      setVoidTarget(entry);
                                      setVoidReason("");
                                      setVoidError(null);
                                      setVoidIdemKey(createFinanceIdempotencyKey());
                                    }}
                                    data-testid={`branch-finance-void-btn-${entry.entry_id}`}
                                  >
                                    <Ban className="h-3.5 w-3.5 text-rose-600" aria-hidden="true" />
                                    Hủy
                                  </Button>
                                ) : null}
                              </td>
                            ) : null}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </DataTableContainer>
              )}
            </section>
          ) : null}

          {/* Live Approval Spend Items in Period */}
          <section
            className={cn(styles.surfacePanel, "p-4 sm:p-5 space-y-3")}
            data-bi-panel="card"
            data-testid="branch-finance-approvals-section"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-[var(--navy)]">
                  Phiếu phê duyệt chi tiêu gắn đơn vị trong kỳ ({data.approval_items.length})
                </h3>
                <p className="text-xs text-muted">
                  Tự động đồng bộ live từ Trung tâm Phê duyệt — phân tách OPEX / CAPEX theo từng dòng hạng mục.
                </p>
              </div>
              <Link
                href={`/approvals?branch_id=${encodeURIComponent(branchId)}`}
                className={buttonClasses({ variant: "outline", size: "sm" })}
              >
                Mở trong Trung tâm Phê duyệt
              </Link>
            </div>

            {data.approval_items.length === 0 ? (
              <p className="py-4 text-center text-xs text-muted">
                Không có phiếu chi tiêu gắn đơn vị trong {formatPeriodMonthLabel(data.period_month)}.
              </p>
            ) : (
              <DataTableContainer>
                <table className={DATA_TABLE_CLASS}>
                  <thead className={DATA_TABLE_HEAD_CLASS}>
                    <tr>
                      <th scope="col" className={DATA_TABLE_TH_CLASS}>
                        Mã phiếu &amp; Tiêu đề
                      </th>
                      <th scope="col" className={DATA_TABLE_TH_CLASS}>
                        Trạng thái
                      </th>
                      <th scope="col" className={cn(DATA_TABLE_TH_CLASS, "text-right")}>
                        OPEX
                      </th>
                      <th scope="col" className={cn(DATA_TABLE_TH_CLASS, "text-right")}>
                        CAPEX
                      </th>
                      <th scope="col" className={cn(DATA_TABLE_TH_CLASS, "text-right")}>
                        Tổng phiếu
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.approval_items.map((item) => (
                      <tr key={item.request_id} className={DATA_TABLE_ROW_CLASS}>
                        <td className={DATA_TABLE_TD_CLASS}>
                          <Link
                            href={`/approvals?requestId=${encodeURIComponent(item.request_id)}`}
                            className="font-semibold text-primary hover:underline"
                          >
                            {item.request_code}
                          </Link>{" "}
                          <span className="text-foreground">· {item.title}</span>
                        </td>
                        <td className={DATA_TABLE_TD_CLASS}>
                          <StatusBadge
                            tone={
                              item.status === "COMPLETED"
                                ? "success"
                                : item.status === "IN_PROGRESS"
                                  ? "info"
                                  : "warning"
                            }
                          >
                            {item.status}
                          </StatusBadge>
                        </td>
                        <td
                          className={cn(
                            DATA_TABLE_TD_CLASS,
                            "text-right font-mono tabular-nums",
                          )}
                        >
                          {formatFinanceVnd(item.opex_vnd)}
                        </td>
                        <td
                          className={cn(
                            DATA_TABLE_TD_CLASS,
                            "text-right font-mono tabular-nums",
                          )}
                        >
                          {formatFinanceVnd(item.capex_vnd)}
                        </td>
                        <td
                          className={cn(
                            DATA_TABLE_TD_CLASS,
                            "text-right font-mono font-semibold tabular-nums",
                          )}
                        >
                          {formatFinanceVnd(item.effective_spend_vnd)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </DataTableContainer>
            )}
          </section>

          {/* Vendor Project Costs Reference (FULL_FINANCE only) */}
          {isFullFinance && data.vendor_project_costs.length > 0 ? (
            <section
              className={cn(styles.surfacePanel, "p-4 sm:p-5 space-y-3")}
              data-bi-panel="card"
            >
              <h3 className="text-sm font-semibold text-[var(--navy)]">
                Chi tiết công nợ NLĐ Vendor theo dự án gắn đơn vị ({data.vendor_project_costs.length})
              </h3>
              <DataTableContainer>
                <table className={DATA_TABLE_CLASS}>
                  <thead className={DATA_TABLE_HEAD_CLASS}>
                    <tr>
                      <th scope="col" className={DATA_TABLE_TH_CLASS}>
                        Dự án
                      </th>
                      <th scope="col" className={cn(DATA_TABLE_TH_CLASS, "text-right")}>
                        Phát sinh tính vào P&amp;L kỳ
                      </th>
                      <th scope="col" className={cn(DATA_TABLE_TH_CLASS, "text-right")}>
                        Đã thanh toán trong kỳ (tham khảo)
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.vendor_project_costs.map((vp) => (
                      <tr key={vp.project_id} className={DATA_TABLE_ROW_CLASS}>
                        <td className={DATA_TABLE_TD_CLASS}>
                          <Link
                            href={`/projects/${encodeURIComponent(vp.project_id)}`}
                            className="font-medium text-primary hover:underline"
                          >
                            {vp.project_name}
                          </Link>
                        </td>
                        <td
                          className={cn(
                            DATA_TABLE_TD_CLASS,
                            "text-right font-mono font-semibold tabular-nums",
                          )}
                        >
                          {formatFinanceVnd(vp.incurred_vnd)}
                        </td>
                        <td
                          className={cn(
                            DATA_TABLE_TD_CLASS,
                            "text-right font-mono text-muted tabular-nums",
                          )}
                        >
                          {formatFinanceVnd(vp.paid_reference_vnd)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </DataTableContainer>
            </section>
          ) : null}
        </>
      ) : null}

      {/* Edit Period Plan Dialog */}
      {effectiveCanManage ? (
        <FormDialog
          open={planOpen}
          onOpenChange={(next) => {
            if (!planBusy) setPlanOpen(next);
          }}
          closeDisabled={planBusy}
          title={`Kế hoạch tài chính ${formatPeriodMonthLabel(periodMonth)} — ${branchName}`}
          description="Thiết lập doanh thu kỳ vọng, hạn mức chi hoạt động (OPEX) và trạng thái khóa sổ kỳ."
          dataTestId="branch-finance-plan-dialog"
        >
          <form onSubmit={handlePlanSubmit} className="space-y-4">
            {planError ? (
              <StatusBanner tone="error" title="Không thể lưu kế hoạch kỳ">
                {planError}
              </StatusBanner>
            ) : null}

            <div className={cn("grid grid-cols-1 gap-3", !isHo && "sm:grid-cols-2")}>
              {!isHo ? (
                <div className="flex flex-col gap-1">
                  <label
                    htmlFor="plan-revenue-expected"
                    className="text-sm font-medium text-foreground"
                  >
                    Doanh thu kỳ vọng (VNĐ)
                  </label>
                  <input
                    id="plan-revenue-expected"
                    type="text"
                    inputMode="numeric"
                    className={INPUT_CLASS}
                    placeholder="VD: 1.800.000.000"
                    value={planRevExpected}
                    disabled={planBusy}
                    onChange={(e) => setPlanRevExpected(e.target.value)}
                  />
                  {formatVndInputPreview(planRevExpected, { allowZero: true }) ? (
                    <span className="font-mono text-xs text-muted">
                      = {formatVndInputPreview(planRevExpected, { allowZero: true })}
                    </span>
                  ) : null}
                </div>
              ) : null}

              <div className="flex flex-col gap-1">
                <label
                  htmlFor="plan-opex-budget"
                  className="text-sm font-medium text-foreground"
                >
                  Hạn mức chi hoạt động OPEX (VNĐ)
                </label>
                <input
                  id="plan-opex-budget"
                  type="text"
                  inputMode="numeric"
                  className={INPUT_CLASS}
                  placeholder="VD: 150.000.000"
                  value={planOpexBudget}
                  disabled={planBusy}
                  onChange={(e) => setPlanOpexBudget(e.target.value)}
                />
                {formatVndInputPreview(planOpexBudget, { allowZero: true }) ? (
                  <span className="font-mono text-xs text-muted">
                    = {formatVndInputPreview(planOpexBudget, { allowZero: true })}
                  </span>
                ) : null}
              </div>
            </div>

            <div className="flex flex-col gap-1">
              <label htmlFor="plan-status-select" className="text-sm font-medium text-foreground">
                Trạng thái kỳ kế toán đơn vị
              </label>
              <select
                id="plan-status-select"
                className={INPUT_CLASS}
                value={planStatus}
                disabled={planBusy}
                onChange={(e) =>
                  setPlanStatus(e.target.value === "LOCKED" ? "LOCKED" : "OPEN")
                }
              >
                <option value="OPEN">OPEN — Cho phép ghi nhận &amp; điều chỉnh</option>
                <option value="LOCKED">LOCKED — Khóa sổ kỳ (chặn thêm/hủy bút toán)</option>
              </select>
            </div>

            <div className="flex flex-col gap-1">
              <label htmlFor="plan-notes-input" className="text-sm font-medium text-foreground">
                Ghi chú kế hoạch kỳ
              </label>
              <textarea
                id="plan-notes-input"
                rows={2}
                maxLength={1000}
                className="w-full rounded-lg border border-border bg-surface p-3 text-sm text-foreground"
                placeholder="Ghi chú chỉ tiêu hoặc lưu ý ngân sách tháng…"
                value={planNotes}
                disabled={planBusy}
                onChange={(e) => setPlanNotes(e.target.value)}
              />
            </div>

            <div className="flex justify-end gap-2 border-t border-border pt-3">
              <Button
                type="button"
                variant="secondary"
                disabled={planBusy}
                onClick={() => setPlanOpen(false)}
              >
                Hủy
              </Button>
              <Button type="submit" variant="primary" loading={planBusy}>
                Lưu kế hoạch kỳ
              </Button>
            </div>
          </form>
        </FormDialog>
      ) : null}

      {/* Add Manual Entry Dialog (with mandatory anti-double-counting banner) */}
      {effectiveCanManage ? (
        <FormDialog
          open={entryOpen}
          onOpenChange={(next) => {
            if (!entryBusy) setEntryOpen(next);
          }}
          closeDisabled={entryBusy}
          title={`Nhập bút toán tài chính — ${formatPeriodMonthLabel(periodMonth)}`}
          description="Ghi nhận doanh thu, lương tổng hợp hoặc chi phí cố định chưa đi qua luồng phê duyệt."
          dataTestId="branch-finance-entry-dialog"
        >
          <form onSubmit={handleCreateEntrySubmit} className="space-y-4">
            <StatusBanner
              tone="warning"
              title="Nguyên tắc chống tính trùng P&L"
              dataTestId="branch-finance-no-double-count-banner"
            >
              <span className="text-xs font-medium">
                Chỉ nhập các khoản KHÔNG đi qua Phiếu phê duyệt để tránh tính trùng.
              </span>
            </StatusBanner>

            {entryError ? (
              <StatusBanner tone="error" title="Không thể lưu bút toán">
                {entryError}
              </StatusBanner>
            ) : null}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1">
                <label htmlFor="entry-line-kind" className="text-sm font-medium text-foreground">
                  Loại bút toán *
                </label>
                <select
                  id="entry-line-kind"
                  className={INPUT_CLASS}
                  value={entryLineKind}
                  disabled={entryBusy}
                  onChange={(e) => {
                    const nextKind = e.target.value as BranchFinanceLineKind;
                    setEntryLineKind(nextKind);
                    setEntryCategory(defaultCostCategoryForLineKind(nextKind));
                  }}
                >
                  {BRANCH_FINANCE_LINE_KINDS.map((k) => (
                    <option key={k} value={k}>
                      {resolveFinanceLineKindLabel(k, branding)}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex flex-col gap-1">
                <label htmlFor="entry-category" className="text-sm font-medium text-foreground">
                  {isCostCategoryPrimaryForLineKind(entryLineKind)
                    ? "Danh mục chức năng *"
                    : "Danh mục chức năng (mặc định)"}
                </label>
                <select
                  id="entry-category"
                  className={INPUT_CLASS}
                  value={entryCategory}
                  disabled={entryBusy}
                  onChange={(e) => setEntryCategory(e.target.value as CostCategoryCode)}
                >
                  {COST_CATEGORY_CODES.map((c) => (
                    <option key={c} value={c}>
                      {COST_CATEGORY_LABELS[c]}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1">
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor="entry-amount" className="text-sm font-medium text-foreground">
                    Số tiền (VNĐ) *
                  </label>
                  {leaseRentNum > 0 &&
                  entryLineKind === "OPEX_RECURRING" &&
                  entryCategory === "RENT_FACILITY" ? (
                    <button
                      type="button"
                      className="text-xs font-semibold text-primary hover:underline"
                      onClick={() => {
                        setEntryAmount(String(leaseRentNum));
                        if (!entryDescription.trim()) {
                          setEntryDescription(
                            `Tiền thuê mặt bằng ${formatPeriodMonthLabel(periodMonth)}`,
                          );
                        }
                      }}
                    >
                      Điền giá thuê HĐ ({formatFinanceVnd(leaseRentNum)})
                    </button>
                  ) : null}
                </div>
                <input
                  id="entry-amount"
                  type="text"
                  inputMode={
                    entryLineKind === "WORKER_PAYROLL_VENDOR_ADJ" ? "text" : "numeric"
                  }
                  required
                  className={INPUT_CLASS}
                  placeholder={
                    entryLineKind === "WORKER_PAYROLL_VENDOR_ADJ"
                      ? "VD: 500.000 hoặc -500.000"
                      : "VD: 1.520.000 hoặc 1520000"
                  }
                  value={entryAmount}
                  disabled={entryBusy}
                  onChange={(e) => setEntryAmount(e.target.value)}
                />
                {formatVndInputPreview(entryAmount, {
                  allowNegative: entryLineKind === "WORKER_PAYROLL_VENDOR_ADJ",
                }) ? (
                  <span className="font-mono text-xs text-muted">
                    ={" "}
                    {formatVndInputPreview(entryAmount, {
                      allowNegative: entryLineKind === "WORKER_PAYROLL_VENDOR_ADJ",
                    })}
                  </span>
                ) : entryLineKind === "WORKER_PAYROLL_VENDOR_ADJ" ? (
                  <span className="text-[11px] text-muted">
                    Có thể nhập số âm (VD: -500000) để điều chỉnh giảm chi phí Vendor.
                  </span>
                ) : null}
              </div>

              <div className="flex flex-col gap-1">
                <label
                  htmlFor="entry-occurred-on"
                  className="text-sm font-medium text-foreground"
                >
                  Ngày phát sinh <span className="text-rose-600">*</span>
                </label>
                <VnDateField
                  id="entry-occurred-on"
                  value={entryOccurredOn}
                  required
                  disabled={entryBusy}
                  showCalendarButton
                  onChange={setEntryOccurredOn}
                  className={INPUT_CLASS}
                />
                {entryOccurredOn && !entryOccurredOn.startsWith(periodMonth) ? (
                  <span className="text-[11px] text-amber-700 dark:text-amber-300">
                    Lưu ý: ngày phát sinh khác {formatPeriodMonthLabel(periodMonth)}, bút toán vẫn ghi nhận vào kỳ đang chọn.
                  </span>
                ) : null}
              </div>
            </div>

            <div className="flex flex-col gap-1">
              <label htmlFor="entry-project-id" className="text-sm font-medium text-foreground">
                Mã dự án liên quan (tùy chọn)
              </label>
              <input
                id="entry-project-id"
                type="text"
                list="branch-finance-project-options"
                className={INPUT_CLASS}
                placeholder="Để trống nếu tính chung toàn đơn vị"
                value={entryProjectId}
                disabled={entryBusy}
                onChange={(e) => setEntryProjectId(e.target.value)}
              />
              {data?.vendor_project_costs.length ? (
                <datalist id="branch-finance-project-options">
                  {data.vendor_project_costs.map((vp) => (
                    <option key={vp.project_id} value={vp.project_id}>
                      {vp.project_name}
                    </option>
                  ))}
                </datalist>
              ) : null}
            </div>

            <div className="flex flex-col gap-1">
              <label htmlFor="entry-description" className="text-sm font-medium text-foreground">
                Diễn giải chi tiết *
              </label>
              <input
                id="entry-description"
                type="text"
                required
                minLength={3}
                maxLength={500}
                className={INPUT_CLASS}
                placeholder="VD: Tiền điện nước văn phòng tháng 12"
                value={entryDescription}
                disabled={entryBusy}
                onChange={(e) => setEntryDescription(e.target.value)}
              />
            </div>

            <div className="flex justify-end gap-2 border-t border-border pt-3">
              <Button
                type="button"
                variant="secondary"
                disabled={entryBusy}
                onClick={() => setEntryOpen(false)}
              >
                Hủy
              </Button>
              <Button type="submit" variant="primary" loading={entryBusy}>
                Ghi nhận bút toán
              </Button>
            </div>
          </form>
        </FormDialog>
      ) : null}

      {/* Void Manual Entry Dialog */}
      {effectiveCanManage ? (
        <FormDialog
          open={voidTarget !== null}
          onOpenChange={(next) => {
            if (!next && !voidBusy) setVoidTarget(null);
          }}
          closeDisabled={voidBusy}
          title="Hủy bút toán tài chính (Soft-Void)"
          description="Bút toán hủy không bị xóa vật lý nhằm bảo toàn nhật ký kiểm toán."
          dataTestId="branch-finance-void-dialog"
        >
          <form onSubmit={handleVoidSubmit} className="space-y-4">
            {voidError ? (
              <StatusBanner tone="error" title="Không thể hủy bút toán">
                {voidError}
              </StatusBanner>
            ) : null}

            {voidTarget ? (
              <div className={cn(styles.mutedPanel, "p-3 text-xs space-y-1")}>
                <div className="font-semibold text-foreground">{voidTarget.description}</div>
                <div className="text-muted">
                  {resolveFinanceLineKindLabel(voidTarget.line_kind, branding)} ·{" "}
                  <strong className="font-mono text-foreground">
                    {formatFinanceVnd(voidTarget.amount_vnd)}
                  </strong>
                </div>
              </div>
            ) : null}

            <div className="flex flex-col gap-1">
              <label htmlFor="void-reason-input" className="text-sm font-medium text-foreground">
                Lý do hủy bút toán *
              </label>
              <input
                id="void-reason-input"
                type="text"
                required
                minLength={3}
                maxLength={400}
                className={INPUT_CLASS}
                placeholder="VD: Khoản này đã tạo trên Phiếu phê duyệt DX-2026-019"
                value={voidReason}
                disabled={voidBusy}
                onChange={(e) => setVoidReason(e.target.value)}
              />
            </div>

            <div className="flex justify-end gap-2 border-t border-border pt-3">
              <Button
                type="button"
                variant="secondary"
                disabled={voidBusy}
                onClick={() => setVoidTarget(null)}
              >
                Đóng
              </Button>
              <Button type="submit" variant="primary" loading={voidBusy}>
                <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                Xác nhận hủy bút toán
              </Button>
            </div>
          </form>
        </FormDialog>
      ) : null}

      {/* Copy Recurring Dialog */}
      {effectiveCanManage ? (
        <FormDialog
          open={copyOpen}
          onOpenChange={(next) => {
            if (!copyBusy) setCopyOpen(next);
          }}
          closeDisabled={copyBusy}
          title={`Sao chép chi phí cố định sang ${formatPeriodMonthLabel(periodMonth)}`}
          description={`Sao chép các bút toán OPEX thường xuyên hiệu lực từ ${formatPeriodMonthLabel(shiftPeriodMonth(periodMonth, -1))} sang kỳ hiện tại (chống chèn trùng tự động).`}
          dataTestId="branch-finance-copy-dialog"
        >
          <form onSubmit={handleCopyRecurringSubmit} className="space-y-4">
            {copyError ? (
              <StatusBanner tone="error" title="Không thể sao chép chi phí cố định">
                {copyError}
              </StatusBanner>
            ) : null}

            <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-border bg-surface-muted p-3 text-sm">
              <input
                type="checkbox"
                className="mt-0.5 size-4 accent-primary"
                checked={includeLeaseRent}
                disabled={copyBusy}
                onChange={(e) => setIncludeLeaseRent(e.target.checked)}
              />
              <div>
                <div className="font-medium text-foreground">
                  Đồng bộ tiền thuê mặt bằng từ Hợp đồng thuê hiện hành
                </div>
                <p className="text-xs text-muted">
                  {leaseRentNum > 0
                    ? `Tự động điền giá thuê ${formatFinanceVnd(leaseRentNum)}/tháng nếu kỳ này chưa có khoản thuê mặt bằng.`
                    : "Nếu đơn vị có cấu hình giá thuê mặt bằng hàng tháng, hệ thống sẽ tự điền nếu chưa ghi nhận."}
                </p>
              </div>
            </label>

            <div className="flex justify-end gap-2 border-t border-border pt-3">
              <Button
                type="button"
                variant="secondary"
                disabled={copyBusy}
                onClick={() => setCopyOpen(false)}
              >
                Hủy
              </Button>
              <Button type="submit" variant="primary" loading={copyBusy}>
                <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                Sao chép ngay
              </Button>
            </div>
          </form>
        </FormDialog>
      ) : null}
    </div>
  );
}
