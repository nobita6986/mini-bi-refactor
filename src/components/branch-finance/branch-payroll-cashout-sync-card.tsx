"use client";

import { useCallback, useEffect, useState } from "react";
import { ArrowDownToLine, CheckCircle2, RefreshCw, Wallet } from "lucide-react";

import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { StatusBanner } from "@/components/ui/status-banner";
import { useOrgBranding } from "@/lib/appearance/branding-context";
import { cn } from "@/lib/utils";
import styles from "./branch-finance.module.css";
import { formatFinanceVnd, formatPeriodMonthLabel } from "./branch-finance-ui-model";

export type BranchPayrollSyncablePeriod = {
  project_pay_period_id: string;
  project_id: string;
  project_name: string | null;
  branch_id: string | null;
  branch_code: string | null;
  branch_name: string | null;
  labor_track: string;
  period_month: string;
  payslip_batch_id: string | null;
  payslip_revision: number | null;
  payslip_status: string | null;
  latest_hrp_accrued_vnd: string | number;
  hrp_row_count: number;
  vendor_excluded_count: number;
  synced_entry_id: string | null;
  synced_amount_vnd: string | number | null;
  synced_at: string | null;
  sync_status: "NO_FINALIZED_PAYSLIP" | "NOT_SYNCED" | "SYNCED" | "OUT_OF_DATE";
};

export type BranchPayrollCashoutSummaryData = {
  period_month: string;
  branch_id: string | null;
  is_pnl_included: boolean;
  totals: {
    advances_disbursed_vnd: string | number;
    weekly_payroll_paid_vnd: string | number;
    total_cashout_vnd: string | number;
    pnl_synced_hrp_vnd: string | number;
    syncable_hrp_accrued_vnd: string | number;
  };
  syncable_periods: BranchPayrollSyncablePeriod[];
};

export function syncStatusBadgeMeta(status: BranchPayrollSyncablePeriod["sync_status"]): {
  label: string;
  tone: "success" | "warning" | "info" | "neutral";
} {
  switch (status) {
    case "SYNCED":
      return { label: "Đã đồng bộ AUTO_SYNC", tone: "success" };
    case "OUT_OF_DATE":
      return { label: "Có bản lương mới · Cần đồng bộ lại", tone: "warning" };
    case "NOT_SYNCED":
      return { label: "Sẵn sàng đồng bộ P&L", tone: "info" };
    case "NO_FINALIZED_PAYSLIP":
    default:
      return { label: "Chưa chốt bảng lương kỳ", tone: "neutral" };
  }
}

export function BranchPayrollCashoutSyncCard({
  periodMonth,
  branchId = null,
  initialDataForTest,
  onSynced,
}: {
  periodMonth: string;
  branchId?: string | null;
  initialDataForTest?: BranchPayrollCashoutSummaryData | null;
  onSynced?: () => Promise<void> | void;
}) {
  const { shortName } = useOrgBranding();
  const [data, setData] = useState<BranchPayrollCashoutSummaryData | null>(
    initialDataForTest ?? null,
  );
  const [loading, setLoading] = useState<boolean>(initialDataForTest === undefined);
  const [syncingPeriodId, setSyncingPeriodId] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string } | null>(
    null,
  );

  const loadSummary = useCallback(async () => {
    setLoading(true);
    try {
      const sp = new URLSearchParams();
      sp.set("period_month", periodMonth);
      if (branchId) sp.set("branch_id", branchId);
      const res = await fetch(`/api/branch-finance/payroll-cashout?${sp.toString()}`, {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
        headers: { Accept: "application/json" },
      });
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        data?: BranchPayrollCashoutSummaryData;
      } | null;
      if (res.ok && json?.ok && json.data) {
        setData(json.data);
      }
    } finally {
      setLoading(false);
    }
  }, [periodMonth, branchId]);

  useEffect(() => {
    if (initialDataForTest !== undefined) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) void loadSummary();
    });
    return () => {
      cancelled = true;
    };
  }, [initialDataForTest, loadSummary]);

  const handleSyncPeriod = async (item: BranchPayrollSyncablePeriod) => {
    setSyncingPeriodId(item.project_pay_period_id);
    setMessage(null);
    try {
      const res = await fetch("/api/branch-finance/payroll-sync", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({
          project_pay_period_id: item.project_pay_period_id,
        }),
      });
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        data?: { action?: string; hrp_accrued_vnd?: string | number };
        message?: string;
      } | null;
      if (!res.ok || !json?.ok) {
        setMessage({
          tone: "error",
          text: json?.message ?? "Không thể đồng bộ P&L từ Bảng lương kỳ.",
        });
        return;
      }
      const actionLabel =
        json.data?.action === "NOOP_UNCHANGED"
          ? "Số liệu đã đồng bộ trùng khớp (không tạo trùng)"
          : json.data?.action === "REPLACED"
            ? "Đã hủy bút toán cũ và cập nhật bút toán AUTO_SYNC mới"
            : "Đã đồng bộ bút toán AUTO_SYNC vào P&L chi nhánh";
      setMessage({
        tone: "success",
        text: `${item.project_name || item.project_id}: ${actionLabel} (${formatFinanceVnd(json.data?.hrp_accrued_vnd ?? 0)}).`,
      });
      await loadSummary();
      if (onSynced) await onSynced();
    } catch {
      setMessage({
        tone: "error",
        text: "Mất kết nối máy chủ khi đồng bộ P&L từ Bảng lương kỳ.",
      });
    } finally {
      setSyncingPeriodId(null);
    }
  };

  const actionablePeriods = (data?.syncable_periods ?? []).filter(
    (p) => p.sync_status !== "NO_FINALIZED_PAYSLIP",
  );

  return (
    <section
      className={cn(styles.surfacePanel, "p-4 sm:p-5 space-y-3")}
      data-testid="branch-payroll-cashout-sync-card"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Wallet className="h-4 w-4 text-primary" aria-hidden="true" />
          <h2 className="text-sm font-bold text-[var(--navy)] sm:text-base">
            Tạm chi lương trong kỳ (Cash Out) &amp; Đồng bộ P&amp;L ({formatPeriodMonthLabel(periodMonth)})
          </h2>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={loading}
          onClick={() => void loadSummary()}
        >
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Cập nhật</span>
        </Button>
      </div>

      {message ? (
        <StatusBanner tone={message.tone === "success" ? "success" : "error"}>
          <p className="text-xs">{message.text}</p>
        </StatusBanner>
      ) : null}

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        {/* Left: Non-P&L Cash Out Tracking */}
        <div
          className="rounded-xl border border-amber-500/35 bg-amber-500/5 p-3.5 space-y-2"
          data-testid="branch-cashout-non-pnl-box"
        >
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <span className="text-xs font-bold text-amber-900 dark:text-amber-200">
              Tạm chi lương trong kỳ (Cash Out — không cộng P&amp;L)
            </span>
            <StatusBadge tone="warning">Theo dõi dòng tiền · Không tính P&amp;L</StatusBadge>
          </div>
          <div className="grid grid-cols-3 gap-2 text-xs">
            <div className="rounded-lg border border-border/60 bg-surface p-2">
              <div className="text-muted">Ứng lương đã chi</div>
              <div className="font-mono font-bold text-foreground">
                {formatFinanceVnd(data?.totals.advances_disbursed_vnd ?? 0)}
              </div>
            </div>
            <div className="rounded-lg border border-border/60 bg-surface p-2">
              <div className="text-muted">Lương tuần đã chi</div>
              <div className="font-mono font-bold text-foreground">
                {formatFinanceVnd(data?.totals.weekly_payroll_paid_vnd ?? 0)}
              </div>
            </div>
            <div className="rounded-lg border border-amber-500/30 bg-surface p-2">
              <div className="text-amber-800 dark:text-amber-300">Tổng tạm chi</div>
              <div className="font-mono font-bold text-amber-900 dark:text-amber-200">
                {formatFinanceVnd(data?.totals.total_cashout_vnd ?? 0)}
              </div>
            </div>
          </div>
        </div>

        {/* Right: Accrued P&L AUTO_SYNC */}
        <div
          className="rounded-xl border border-primary/25 bg-[var(--selected-bg)]/45 p-3.5 space-y-2"
          data-testid="branch-pnl-autosync-box"
        >
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <span className="text-xs font-bold text-[var(--navy)]">
              {`Chi phí lương P&L đã đồng bộ (AUTO_SYNC · Chỉ NLĐ ${shortName})`}
            </span>
            <StatusBadge tone="primary">AUTO_SYNC · Chống trùng 100%</StatusBadge>
          </div>
          <div className="grid grid-cols-2 gap-2 text-xs">
            <div className="rounded-lg border border-border/60 bg-surface p-2">
              <div className="text-muted">Đã đồng bộ vào P&amp;L</div>
              <div className="font-mono font-bold text-emerald-700">
                {formatFinanceVnd(data?.totals.pnl_synced_hrp_vnd ?? 0)}
              </div>
            </div>
            <div className="rounded-lg border border-border/60 bg-surface p-2">
              <div className="text-muted">Quỹ lương cuối kỳ sẵn sàng</div>
              <div className="font-mono font-bold text-[var(--navy)]">
                {formatFinanceVnd(data?.totals.syncable_hrp_accrued_vnd ?? 0)}
              </div>
            </div>
          </div>
        </div>
      </div>

      {actionablePeriods.length > 0 ? (
        <div className="space-y-1.5 pt-1" data-testid="branch-pnl-syncable-list">
          {actionablePeriods.map((item) => {
            const meta = syncStatusBadgeMeta(item.sync_status);
            const busy = syncingPeriodId === item.project_pay_period_id;
            return (
              <div
                key={item.project_pay_period_id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 bg-surface px-3 py-2 text-xs"
              >
                <div className="space-y-0.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <strong className="text-[var(--navy)]">
                      {item.project_name || item.project_id}
                    </strong>
                    {item.branch_name ? (
                      <span className="text-muted">· {item.branch_name}</span>
                    ) : null}
                    <StatusBadge tone={meta.tone}>{meta.label}</StatusBadge>
                  </div>
                  <div className="text-[11px] text-muted">
                    Quỹ lương nội bộ: <strong>{formatFinanceVnd(item.latest_hrp_accrued_vnd)}</strong> ({item.hrp_row_count} NLĐ
                    {item.vendor_excluded_count > 0
                      ? ` · đã tách ${item.vendor_excluded_count} NLĐ Vendor`
                      : ""}
                    )
                  </div>
                </div>

                <Button
                  type="button"
                  variant={item.sync_status === "SYNCED" ? "outline" : "primary"}
                  size="sm"
                  loading={busy}
                  disabled={syncingPeriodId !== null && !busy}
                  data-testid={`branch-pnl-sync-btn-${item.project_pay_period_id}`}
                  onClick={() => void handleSyncPeriod(item)}
                >
                  {item.sync_status === "SYNCED" ? (
                    <>
                      <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Kiểm tra đồng bộ P&amp;L</span>
                    </>
                  ) : (
                    <>
                      <ArrowDownToLine className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Đồng bộ P&amp;L từ Bảng lương kỳ</span>
                    </>
                  )}
                </Button>
              </div>
            );
          })}
        </div>
      ) : null}
    </section>
  );
}
