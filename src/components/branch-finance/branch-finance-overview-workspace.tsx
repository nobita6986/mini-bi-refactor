"use client";

import {
  ArrowLeft,
  ArrowRight,
  Building2,
  ExternalLink,
  Landmark,
  RefreshCw,
} from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";

import { AccessDenied, AccountUnavailable } from "@/components/auth/access-denied";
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
import { PageHeader, PageShell } from "@/components/ui/page-shell";
import { StatusBanner } from "@/components/ui/status-banner";
import { useOrgBranding } from "@/lib/appearance/branding-context";
import { cn } from "@/lib/utils";

import styles from "./branch-finance.module.css";
import {
  BranchPayrollCashoutSyncCard,
  type BranchPayrollCashoutSummaryData,
} from "./branch-payroll-cashout-sync-card";
import {
  classifyFinanceApiFailure,
  computeCostPerActiveWorker,
  evaluateBudgetBand,
  formatFinancePct,
  formatFinanceVnd,
  formatPeriodMonthLabel,
  formatSignedFinanceVnd,
  hcmCurrentPeriodMonth,
  isValidPeriodMonth,
  normalizeBranchFinanceOverview,
  shiftPeriodMonth,
  type BranchFinanceOverviewData,
} from "./branch-finance-ui-model";

function useOptionalRouter() {
  try {
    return useRouter();
  } catch {
    return null;
  }
}

function useOptionalSearchParams() {
  try {
    return useSearchParams();
  } catch {
    return null;
  }
}

export function BranchFinanceOverviewWorkspace({
  initialPeriodMonth,
  initialDataForTest,
  initialCashoutDataForTest,
}: {
  initialPeriodMonth?: string | null;
  initialDataForTest?: BranchFinanceOverviewData | null;
  initialCashoutDataForTest?: BranchPayrollCashoutSummaryData | null;
}) {
  const { shortName } = useOrgBranding();
  const router = useOptionalRouter();
  const searchParams = useOptionalSearchParams();

  const urlPeriod = searchParams?.get("period_month");
  const resolvedInitialPeriod = isValidPeriodMonth(urlPeriod)
    ? urlPeriod.trim()
    : isValidPeriodMonth(initialPeriodMonth)
      ? initialPeriodMonth.trim()
      : (initialDataForTest?.period_month ?? hcmCurrentPeriodMonth());

  const [periodMonth, setPeriodMonth] = useState<string>(resolvedInitialPeriod);
  const [overview, setOverview] = useState<BranchFinanceOverviewData | null>(
    initialDataForTest ?? null,
  );
  const [loading, setLoading] = useState<boolean>(initialDataForTest === undefined);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [accessLoss, setAccessLoss] = useState<
    "unauthenticated" | "forbidden" | "account_unavailable" | null
  >(null);
  const seqRef = useRef(0);

  const fetchOverview = useCallback(async (targetPeriod: string) => {
    const seq = ++seqRef.current;
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await fetch(
        `/api/branch-finance/overview?period_month=${encodeURIComponent(targetPeriod)}`,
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
        if (failure.kind === "unauthenticated") {
          setAccessLoss("unauthenticated");
        } else if (failure.kind === "forbidden") {
          setAccessLoss(
            failure.code === "ACTOR_NOT_AVAILABLE" ? "account_unavailable" : "forbidden",
          );
        } else {
          setErrorMsg(failure.message);
        }
        setLoading(false);
        return;
      }
      const normalized = normalizeBranchFinanceOverview(payload, targetPeriod);
      if (!normalized) {
        setErrorMsg("Dữ liệu tổng quan tài chính chi nhánh không đúng định dạng.");
        setLoading(false);
        return;
      }
      setOverview(normalized);
      setAccessLoss(null);
    } catch {
      if (seq === seqRef.current) {
        setErrorMsg("Mất kết nối máy chủ khi tải bảng so sánh tài chính chi nhánh.");
      }
    } finally {
      if (seq === seqRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    if (initialDataForTest !== undefined) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) void fetchOverview(periodMonth);
    });
    return () => {
      cancelled = true;
    };
  }, [fetchOverview, initialDataForTest, periodMonth]);

  const handlePeriodChange = (nextPeriod: string) => {
    if (!isValidPeriodMonth(nextPeriod)) return;
    setPeriodMonth(nextPeriod);
    if (router) {
      router.replace(`/finance/branches?period_month=${encodeURIComponent(nextPeriod)}`, {
        scroll: false,
      });
    }
    if (initialDataForTest !== undefined) {
      void fetchOverview(nextPeriod);
    }
  };

  if (accessLoss === "unauthenticated") {
    return (
      <PageShell>
        <StatusBanner tone="warning" title="Phiên đăng nhập đã hết hạn">
          Vui lòng{" "}
          <Link
            href={`/login?next=${encodeURIComponent(`/finance/branches?period_month=${periodMonth}`)}`}
            className="font-semibold underline"
          >
            đăng nhập lại
          </Link>{" "}
          để xem báo cáo tài chính chi nhánh.
        </StatusBanner>
      </PageShell>
    );
  }
  if (accessLoss === "account_unavailable") return <AccountUnavailable />;
  if (accessLoss === "forbidden") return <AccessDenied />;

  const totals = overview?.company_totals ?? null;
  const hoCompanyEval = totals
    ? evaluateBudgetBand(totals.ho_total_spend_vnd, totals.ho_opex_budget_vnd)
    : null;

  return (
    <PageShell dataTestId="branch-finance-overview-page">
      <PageHeader
        eyebrow="Quản trị Tài chính & Hiệu quả Vận hành"
        title="Tài chính Chi nhánh & Trụ sở chính (HO)"
        badge={
          <StatusBadge tone="primary" dataTestId="branch-finance-period-badge">
            {formatPeriodMonthLabel(periodMonth)}
          </StatusBadge>
        }
        description="So sánh P&L theo kỳ, hạn mức trung tâm chi phí HO, đối soát dự án chưa gán chi nhánh và hiệu quả quy mô vận hành (Số dự án · NLĐ đang ON · Tuyển mới vs Tổng chi phí)."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center gap-1 rounded-lg border border-border bg-surface p-1 shadow-[var(--shadow-card)]">
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="Tháng trước"
                disabled={loading}
                onClick={() => handlePeriodChange(shiftPeriodMonth(periodMonth, -1))}
                data-testid="overview-prev-period-btn"
              >
                <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              </Button>
              <input
                type="month"
                aria-label="Chọn kỳ kế toán"
                data-testid="overview-period-input"
                className="h-8 rounded-md border border-transparent bg-surface-muted px-2 font-mono text-xs font-semibold text-[var(--navy)] focus:border-primary focus:outline-none"
                value={periodMonth}
                onChange={(e) => handlePeriodChange(e.target.value)}
              />
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="Tháng sau"
                disabled={loading}
                onClick={() => handlePeriodChange(shiftPeriodMonth(periodMonth, 1))}
                data-testid="overview-next-period-btn"
              >
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Button>
            </div>

            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={loading}
              onClick={() => void fetchOverview(periodMonth)}
              data-testid="overview-refresh-btn"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              Làm mới
            </Button>

            <Link
              href="/branches"
              className={buttonClasses({ variant: "outline", size: "sm" })}
            >
              <Building2 className="h-3.5 w-3.5" aria-hidden="true" />
              Hồ sơ Chi nhánh 360°
            </Link>
          </div>
        }
      />

      {errorMsg ? (
        <StatusBanner tone="error" title="Không tải được dữ liệu so sánh tài chính">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span>{errorMsg}</span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void fetchOverview(periodMonth)}
            >
              Thử lại
            </Button>
          </div>
        </StatusBanner>
      ) : null}

      {/* Summary KPI Cards */}
      {totals ? (
        <section
          aria-label="Chỉ số tổng hợp toàn công ty"
          className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5"
          data-testid="branch-finance-overview-kpis"
        >
          <div className={styles.kpiCard} data-testid="overview-kpi-revenue">
            <span className={styles.kpiLabel}>Tổng doanh thu toàn công ty</span>
            <span className={styles.kpiValue}>
              {formatFinanceVnd(totals.revenue_actual_vnd)}
            </span>
            <span className={styles.kpiSubtext}>
              Kỳ vọng: {formatFinanceVnd(totals.revenue_expected_vnd)}
            </span>
          </div>

          <div className={styles.kpiCard} data-testid="overview-kpi-total-cost">
            <span className={styles.kpiLabel}>Tổng chi phí toàn hệ thống</span>
            <span className={styles.kpiValue}>
              {formatFinanceVnd(totals.total_cost_vnd)}
            </span>
            <span className={styles.kpiSubtext}>
              Chờ duyệt thêm: {formatFinanceVnd(totals.pending_approvals_vnd)}
            </span>
          </div>

          <div className={styles.kpiCard} data-testid="overview-kpi-net">
            <span className={styles.kpiLabel}>Chênh lệch thuần toàn công ty</span>
            <span
              className={cn(
                styles.kpiValue,
                totals.net_after_capex_vnd < 0 && "text-rose-600",
              )}
            >
              {formatSignedFinanceVnd(totals.net_after_capex_vnd)}
            </span>
            <span className={styles.kpiSubtext}>
              Trước CAPEX: {formatSignedFinanceVnd(totals.net_operating_vnd)}
            </span>
          </div>

          <div className={styles.kpiCard} data-testid="overview-kpi-ho-center">
            <span className={styles.kpiLabel}>Trung tâm chi phí HO</span>
            <span className={styles.kpiValue}>
              {formatFinanceVnd(totals.ho_total_spend_vnd)}
            </span>
            <span className={styles.kpiSubtext}>
              Hạn mức {formatFinanceVnd(totals.ho_opex_budget_vnd)} ·{" "}
              {formatFinancePct(totals.ho_cost_share_of_company_revenue_pct)} tổng thu
              {hoCompanyEval && hoCompanyEval.band !== "UNSET"
                ? ` (${hoCompanyEval.band})`
                : ""}
            </span>
          </div>

          <div className={styles.kpiCard} data-testid="overview-kpi-efficiency-scale">
            <span className={styles.kpiLabel}>Quy mô &amp; Tuyển mới trong kỳ</span>
            <span className={styles.kpiValue}>
              {totals.active_workers_on.toLocaleString("vi-VN")} NLĐ ON
            </span>
            <span className={styles.kpiSubtext}>
              {totals.project_count.toLocaleString("vi-VN")} dự án · +
              {totals.period_new_hires.toLocaleString("vi-VN")} tuyển mới
            </span>
          </div>
        </section>
      ) : null}

      {/* Wave 3: Non-P&L Payroll Cash Out Tracking + 1-click AUTO_SYNC to Branch P&L */}
      <BranchPayrollCashoutSyncCard
        periodMonth={periodMonth}
        initialDataForTest={
          initialCashoutDataForTest !== undefined
            ? initialCashoutDataForTest
            : initialDataForTest !== undefined
              ? null
              : undefined
        }
        onSynced={() => fetchOverview(periodMonth)}
      />

      {/* Company-Wide Comparison + Phase 5 Mini Branch Efficiency Table */}
      <section
        className={cn(styles.surfacePanel, "p-4 sm:p-5 space-y-3")}
        data-bi-panel="card"
        data-testid="branch-finance-comparison-table"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-[var(--navy)]">
              Bảng so sánh P&amp;L &amp; Hiệu quả Quy mô theo Đơn vị
            </h2>
            <p className="text-xs text-muted">
              Bao gồm dòng đối soát <strong>(Dự án chưa gán chi nhánh)</strong> để tổng chi phí NLĐ Vendor luôn khớp 100% sổ công nợ toàn công ty.
            </p>
          </div>
          <StatusBadge tone="info">
            <Landmark className="h-3.5 w-3.5" aria-hidden="true" />
            P&amp;L + Hiệu quả Quy mô
          </StatusBadge>
        </div>

        {loading && !overview ? (
          <p className="py-8 text-center text-sm text-muted">
            Đang tải bảng so sánh toàn công ty…
          </p>
        ) : !overview || overview.rows.length === 0 ? (
          <EmptyState
            title="Chưa có dữ liệu tài chính trong kỳ"
            description="Chưa có đơn vị hoặc bút toán phát sinh trong kỳ đã chọn."
          />
        ) : (
          <DataTableContainer>
            <table className={DATA_TABLE_CLASS}>
              <thead className={DATA_TABLE_HEAD_CLASS}>
                <tr>
                  <th scope="col" className={DATA_TABLE_TH_CLASS}>
                    Đơn vị / Chi nhánh
                  </th>
                  <th scope="col" className={DATA_TABLE_TH_CLASS}>
                    Quy mô (Dự án · NLĐ ON · Tuyển mới)
                  </th>
                  <th scope="col" className={cn(DATA_TABLE_TH_CLASS, "text-right")}>
                    Doanh thu (Thực tế / Kỳ vọng)
                  </th>
                  <th scope="col" className={cn(DATA_TABLE_TH_CLASS, "text-right")}>
                    {`Lương NLĐ (${shortName} + Vendor)`}
                  </th>
                  <th scope="col" className={cn(DATA_TABLE_TH_CLASS, "text-right")}>
                    Lương NV &amp; OPEX / CAPEX
                  </th>
                  <th scope="col" className={cn(DATA_TABLE_TH_CLASS, "text-right")}>
                    Tổng chi phí &amp; Chi/NLĐ
                  </th>
                  <th scope="col" className={cn(DATA_TABLE_TH_CLASS, "text-right")}>
                    Kết quả P&amp;L / Định mức HO
                  </th>
                </tr>
              </thead>
              <tbody>
                {overview.rows.map((row) => {
                  const isHo = row.branch_kind === "HO";
                  const isUnassigned = row.branch_kind === "UNASSIGNED_PROJECTS";
                  const hoEval = isHo
                    ? evaluateBudgetBand(row.total_cost_vnd, row.opex_budget_vnd)
                    : null;
                  const costPerWorker = computeCostPerActiveWorker(
                    row.total_cost_vnd,
                    row.active_workers_on,
                  );
                  const workerPayrollSum =
                    row.worker_payroll_hrp_vnd + row.worker_payroll_vendor_vnd;

                  return (
                    <tr
                      key={row.branch_id ?? row.branch_code}
                      className={cn(
                        DATA_TABLE_ROW_CLASS,
                        isUnassigned && "bg-surface-muted/60",
                      )}
                      data-testid={`overview-row-${row.branch_code}`}
                    >
                      <td data-card-header="true" className={DATA_TABLE_TD_CLASS}>
                        <div className="flex flex-wrap items-center gap-1.5">
                          {row.branch_id ? (
                            <Link
                              href={`/branches/${encodeURIComponent(row.branch_id)}?tab=finance`}
                              className="font-semibold text-primary hover:underline"
                            >
                              {row.display_name}
                            </Link>
                          ) : (
                            <span className="font-semibold text-foreground">
                              {row.display_name}
                            </span>
                          )}
                          {isHo ? (
                            <StatusBadge tone="primary">HO · Trung tâm chi phí</StatusBadge>
                          ) : isUnassigned ? (
                            <StatusBadge tone="warning">Đối soát dự án chưa gán</StatusBadge>
                          ) : (
                            <StatusBadge tone="neutral">{row.branch_code}</StatusBadge>
                          )}
                        </div>
                        {row.pending_approvals_vnd > 0 ? (
                          <div className="mt-0.5 text-[11px] text-amber-700 dark:text-amber-300">
                            Chờ duyệt: {formatFinanceVnd(row.pending_approvals_vnd)}
                          </div>
                        ) : null}
                      </td>

                      {/* Phase 5 Mini Branch Efficiency column */}
                      <td
                        data-label="Quy mô"
                        className={DATA_TABLE_TD_CLASS}
                        data-testid={`overview-efficiency-${row.branch_code}`}
                      >
                        <div className="space-y-0.5 font-mono text-xs tabular-nums">
                          <div className="font-semibold text-foreground">
                            {row.project_count.toLocaleString("vi-VN")} dự án ·{" "}
                            {row.active_workers_on.toLocaleString("vi-VN")} NLĐ ON
                          </div>
                          <div className="text-muted">
                            Tuyển mới trong kỳ: +
                            {row.period_new_hires.toLocaleString("vi-VN")}
                          </div>
                        </div>
                      </td>

                      <td
                        data-label="Doanh thu"
                        className={cn(DATA_TABLE_TD_CLASS, "text-right")}
                      >
                        {isHo ? (
                          <div className="text-xs text-muted">
                            Trung tâm chi phí chung
                            {row.revenue_actual_vnd > 0 ? (
                              <div className="font-mono text-foreground">
                                {formatFinanceVnd(row.revenue_actual_vnd)}
                              </div>
                            ) : null}
                          </div>
                        ) : (
                          <div className="font-mono tabular-nums">
                            <div className="font-semibold text-foreground">
                              {formatFinanceVnd(row.revenue_actual_vnd)}
                            </div>
                            <div className="text-[11px] text-muted">
                              KH: {formatFinanceVnd(row.revenue_expected_vnd)}
                            </div>
                          </div>
                        )}
                      </td>

                      <td
                        data-label={`Lương NLĐ (${shortName} + Vendor)`}
                        className={cn(DATA_TABLE_TD_CLASS, "text-right font-mono tabular-nums")}
                      >
                        <div className="font-medium text-foreground">
                          {formatFinanceVnd(workerPayrollSum)}
                        </div>
                        <div className="text-[11px] text-muted">
                          {shortName}: {formatFinanceVnd(row.worker_payroll_hrp_vnd)} · VD:{" "}
                          {formatFinanceVnd(row.worker_payroll_vendor_vnd)}
                        </div>
                      </td>

                      <td
                        data-label="Lương NV & OPEX/CAPEX"
                        className={cn(DATA_TABLE_TD_CLASS, "text-right font-mono tabular-nums")}
                      >
                        <div className="text-xs text-foreground">
                          OPEX: <strong>{formatFinanceVnd(row.opex_total_vnd)}</strong>
                        </div>
                        <div className="text-[11px] text-muted">
                          CAPEX: {formatFinanceVnd(row.capex_total_vnd)} · Lương NV:{" "}
                          {formatFinanceVnd(row.staff_payroll_vnd)}
                        </div>
                      </td>

                      <td
                        data-label="Tổng chi phí & Chi/NLĐ"
                        className={cn(DATA_TABLE_TD_CLASS, "text-right font-mono tabular-nums")}
                      >
                        <div className="font-semibold text-[var(--navy)]">
                          {formatFinanceVnd(row.total_cost_vnd)}
                        </div>
                        <div className="text-[11px] text-muted">
                          {costPerWorker !== null
                            ? `${formatFinanceVnd(costPerWorker)} / NLĐ ON`
                            : "—"}
                        </div>
                      </td>

                      {/* Special HO Cost-Center cell vs Standard Branch P&L cell */}
                      <td
                        data-label="Kết quả P&L / Định mức HO"
                        className={cn(DATA_TABLE_TD_CLASS, "text-right")}
                        data-testid={`overview-result-${row.branch_code}`}
                      >
                        {isHo && hoEval ? (
                          <div className="space-y-1">
                            <div>
                              <StatusBadge
                                tone={
                                  hoEval.band === "RED"
                                    ? "danger"
                                    : hoEval.band === "AMBER"
                                      ? "warning"
                                      : hoEval.band === "GREEN"
                                        ? "success"
                                        : "info"
                                }
                              >
                                {hoEval.band === "UNSET"
                                  ? "Chưa đặt hạn mức OPEX HO"
                                  : `Tổng chi / Hạn mức: ${formatFinancePct(hoEval.ratioPct)}`}
                              </StatusBadge>
                            </div>
                            <div className="font-mono text-[11px] text-muted tabular-nums">
                              {formatFinancePct(row.ho_cost_share_of_company_revenue_pct)}{" "}
                              tổng doanh thu công ty
                            </div>
                          </div>
                        ) : (
                          <div className="font-mono tabular-nums">
                            <div
                              className={cn(
                                "font-bold",
                                row.net_after_capex_vnd < 0
                                  ? "text-rose-600"
                                  : "text-emerald-700",
                              )}
                            >
                              {formatSignedFinanceVnd(row.net_after_capex_vnd)}
                            </div>
                            <div className="text-[11px] text-muted">
                              Trước CAPEX: {formatSignedFinanceVnd(row.net_operating_vnd)}
                            </div>
                            {row.branch_id ? (
                              <Link
                                href={`/branches/${encodeURIComponent(row.branch_id)}?tab=finance`}
                                className="mt-0.5 inline-flex items-center gap-1 font-sans text-[11px] font-medium text-primary hover:underline"
                              >
                                <ExternalLink className="h-3 w-3" aria-hidden="true" />
                                P&amp;L chi tiết
                              </Link>
                            ) : null}
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              {totals ? (
                <tfoot>
                  <tr
                    className={styles.pnlResultRow}
                    data-testid="overview-company-totals-row"
                  >
                    <td className={cn(DATA_TABLE_TD_CLASS, "font-bold text-[var(--navy)]")}>
                      Tổng cộng toàn công ty (khớp 100%)
                    </td>
                    <td className={cn(DATA_TABLE_TD_CLASS, "font-mono text-xs tabular-nums")}>
                      {totals.project_count.toLocaleString("vi-VN")} dự án ·{" "}
                      {totals.active_workers_on.toLocaleString("vi-VN")} NLĐ ON · +
                      {totals.period_new_hires.toLocaleString("vi-VN")} mới
                    </td>
                    <td
                      className={cn(
                        DATA_TABLE_TD_CLASS,
                        "text-right font-mono font-bold tabular-nums",
                      )}
                    >
                      {formatFinanceVnd(totals.revenue_actual_vnd)}
                    </td>
                    <td
                      className={cn(
                        DATA_TABLE_TD_CLASS,
                        "text-right font-mono font-bold tabular-nums",
                      )}
                    >
                      {formatFinanceVnd(
                        totals.worker_payroll_hrp_vnd + totals.worker_payroll_vendor_vnd,
                      )}
                    </td>
                    <td
                      className={cn(
                        DATA_TABLE_TD_CLASS,
                        "text-right font-mono font-bold tabular-nums",
                      )}
                    >
                      {formatFinanceVnd(
                        totals.staff_payroll_vnd +
                          totals.opex_total_vnd +
                          totals.capex_total_vnd,
                      )}
                    </td>
                    <td
                      className={cn(
                        DATA_TABLE_TD_CLASS,
                        "text-right font-mono font-bold tabular-nums text-[var(--navy)]",
                      )}
                    >
                      {formatFinanceVnd(totals.total_cost_vnd)}
                    </td>
                    <td
                      className={cn(
                        DATA_TABLE_TD_CLASS,
                        "text-right font-mono font-bold tabular-nums",
                        totals.net_after_capex_vnd < 0
                          ? "text-rose-600"
                          : "text-emerald-700",
                      )}
                    >
                      {formatSignedFinanceVnd(totals.net_after_capex_vnd)}
                    </td>
                  </tr>
                </tfoot>
              ) : null}
            </table>
          </DataTableContainer>
        )}
      </section>
    </PageShell>
  );
}
