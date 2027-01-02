"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  Clock,
  RefreshCw,
  Search,
  ShieldCheck,
} from "lucide-react";

import type {
  WorkdayFinalizeBatchResult,
  WorkdayMilestoneStatus,
  WorkdayProjectCycleMatrixItem,
  WorkdayProjectCyclesResult,
  WorkdayReconPeriod,
} from "@/lib/workday-payroll/contract";
import { formatVnDate, formatVnDateTime } from "@/lib/vn-date-format";
import { EmptyState } from "@/components/reporting/empty-state";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DataTableContainer } from "@/components/ui/data-table";
import { FilterToolbar } from "@/components/ui/filter-toolbar";
import { FormDialog } from "@/components/ui/form-dialog";
import { useNotify } from "@/components/ui/notify-provider";
import { StatusBanner } from "@/components/ui/status-banner";
import {
  cycleStatusBadgeMeta,
  hasDueSoonMilestone,
  hasOverdueMilestone,
  milestoneStatusBadgeMeta,
  summarizeProjectCyclesMatrix,
  type WorkdayProjectOption,
} from "./workday-payroll-ui-model";
import { WorkdayPayrollProjectCyclesConfig } from "./workday-payroll-project-cycles-config";
import styles from "./workday-payroll.module.css";

function MilestoneCell({
  status,
  dueText,
  actualText,
  testId,
}: {
  status: WorkdayMilestoneStatus;
  dueText: string | null;
  actualText: string | null;
  testId?: string;
}) {
  const meta = milestoneStatusBadgeMeta(status);
  return (
    <div className="space-y-1" data-testid={testId}>
      <StatusBadge tone={meta.tone} dot>
        {meta.label}
      </StatusBadge>
      {dueText ? (
        <div className="font-mono text-[11px] text-muted">Hạn: {dueText}</div>
      ) : null}
      {actualText ? (
        <div className="font-mono text-[11px] text-foreground">Thực tế: {actualText}</div>
      ) : null}
    </div>
  );
}

export function WorkdayPayrollCyclesTab({
  periods,
  selectedPeriodId,
  onSelectPeriodId,
  initialCycles = null,
  onBatchFinalized,
  projects = [],
  canManageCycles = false,
  initialProjectId = "",
}: {
  periods: readonly WorkdayReconPeriod[];
  selectedPeriodId: string;
  onSelectPeriodId: (periodId: string) => void;
  initialCycles?: WorkdayProjectCycleMatrixItem[] | null;
  onBatchFinalized?: () => Promise<void>;
  projects?: readonly WorkdayProjectOption[];
  canManageCycles?: boolean;
  initialProjectId?: string;
}) {
  const notify = useNotify();
  const [subView, setSubView] = useState<"matrix" | "config">("matrix");
  const [cycles, setCycles] = useState<WorkdayProjectCycleMatrixItem[]>(
    initialCycles ?? [],
  );
  const [loading, setLoading] = useState(
    initialCycles === null && Boolean(selectedPeriodId),
  );
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [searchText, setSearchText] = useState("");
  const [alertFilter, setAlertFilter] = useState<
    "ALL" | "OVERDUE" | "DUE_SOON" | "CHECKING" | "FINALIZED"
  >("ALL");

  const [busyBatchId, setBusyBatchId] = useState<string | null>(null);
  const [forceConfirmTarget, setForceConfirmTarget] =
    useState<WorkdayProjectCycleMatrixItem | null>(null);

  const loadCycles = useCallback(async (periodId: string) => {
    if (!periodId) {
      setCycles([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await fetch(
        `/api/workday-payroll/cycles?period_id=${encodeURIComponent(periodId)}`,
        { method: "GET", credentials: "same-origin", cache: "no-store" },
      );
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        data?: WorkdayProjectCyclesResult;
        message?: string;
      } | null;
      if (!res.ok || !json?.ok || !json.data) {
        setErrorMsg(
          json?.message ?? "Không tải được ma trận tiến độ Công–Lương theo Dự án.",
        );
        return;
      }
      setCycles(Array.isArray(json.data.cycles) ? json.data.cycles : []);
    } catch {
      setErrorMsg("Mất kết nối máy chủ khi tải tiến độ Công–Lương theo Dự án.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (initialCycles !== null) return;
    if (!selectedPeriodId) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) {
        void loadCycles(selectedPeriodId);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [initialCycles, selectedPeriodId, loadCycles]);

  const filteredCycles = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return cycles.filter((c) => {
      if (q) {
        const matchesQuery =
          c.project_name.toLowerCase().includes(q) ||
          c.project_id.toLowerCase().includes(q) ||
          (c.assigned_accountant_name?.toLowerCase().includes(q) ?? false);
        if (!matchesQuery) return false;
      }
      if (alertFilter === "OVERDUE") return hasOverdueMilestone(c);
      if (alertFilter === "DUE_SOON") return hasDueSoonMilestone(c);
      if (alertFilter === "CHECKING") return c.cycle_status === "WORKDAY_CHECKING";
      if (alertFilter === "FINALIZED") {
        return (
          c.cycle_status === "WORKDAY_FINALIZED" ||
          c.cycle_status === "PAYSLIP_PUBLISHED" ||
          c.cycle_status === "PAID"
        );
      }
      return true;
    });
  }, [cycles, searchText, alertFilter]);

  const summary = useMemo(() => summarizeProjectCyclesMatrix(cycles), [cycles]);

  const executeFinalize = async (
    item: WorkdayProjectCycleMatrixItem,
    forceBeforeDeadline: boolean,
  ) => {
    const batchId = item.latest_workday_batch_id;
    if (!batchId || busyBatchId) return;
    setBusyBatchId(batchId);
    setErrorMsg(null);
    try {
      const res = await fetch(
        `/api/workday-payroll/batches/${encodeURIComponent(batchId)}/finalize`,
        {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "content-type": "application/json",
            accept: "application/json",
          },
          body: JSON.stringify(
            forceBeforeDeadline ? { force_before_deadline: true } : {},
          ),
        },
      );
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        code?: string;
        data?: WorkdayFinalizeBatchResult;
        message?: string;
      } | null;

      if (
        !res.ok &&
        json?.code === "WORKDAY_CHECK_WINDOW_ACTIVE" &&
        !forceBeforeDeadline
      ) {
        setForceConfirmTarget(item);
        return;
      }

      if (!res.ok || !json?.ok) {
        setErrorMsg(json?.message ?? "Không thể chốt công sang làm lương.");
        return;
      }

      const autoConfirmed = Number(json.data?.auto_confirmed_now_count ?? 0);
      setForceConfirmTarget(null);
      notify.success({
        title: `Đã chốt công sang làm lương — ${item.project_name}`,
        description:
          autoConfirmed > 0
            ? `Đã tự động xác nhận ${autoConfirmed} dòng NLĐ quá hạn chưa bấm.`
            : undefined,
      });
      await loadCycles(selectedPeriodId);
      if (onBatchFinalized) {
        await onBatchFinalized();
      }
    } catch {
      setErrorMsg("Mất kết nối máy chủ khi chốt công sang làm lương.");
    } finally {
      setBusyBatchId(null);
    }
  };

  return (
    <div className="space-y-4" data-testid="workday-project-cycles-tab">
      {projects.length > 0 ? (
        <div
          className="flex flex-wrap items-center gap-2"
          data-testid="wp-cycles-subview-toggle"
        >
          <button
            type="button"
            data-testid="wp-cycles-subview-matrix"
            aria-pressed={subView === "matrix"}
            onClick={() => setSubView("matrix")}
            className={`h-8 rounded-lg border px-3 text-xs font-medium ${
              subView === "matrix"
                ? "border-primary bg-primary text-white"
                : "border-border bg-surface text-foreground"
            }`}
          >
            Ma trận Tiến độ 4 mốc
          </button>
          <button
            type="button"
            data-testid="wp-cycles-subview-config"
            aria-pressed={subView === "config"}
            onClick={() => setSubView("config")}
            className={`h-8 rounded-lg border px-3 text-xs font-medium ${
              subView === "config"
                ? "border-primary bg-primary text-white"
                : "border-border bg-surface text-foreground"
            }`}
          >
            Cấu hình Chu kỳ &amp; Tuần con 1..5
          </button>
        </div>
      ) : null}

      {subView === "config" && projects.length > 0 ? (
        <WorkdayPayrollProjectCyclesConfig
          projects={projects}
          initialProjectId={initialProjectId}
          canManage={canManageCycles}
        />
      ) : (
        <>
          <FilterToolbar>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4 lg:items-end">
          <div className={styles.field}>
            <label htmlFor="wp-cycles-period" className={styles.fieldLabel}>
              Kỳ đối soát công
            </label>
            <select
              id="wp-cycles-period"
              data-testid="wp-cycles-period-select"
              className={styles.control}
              value={selectedPeriodId}
              onChange={(e) => {
                onSelectPeriodId(e.target.value);
                void loadCycles(e.target.value);
              }}
            >
              {periods.length === 0 ? (
                <option value="">Chưa có kỳ công</option>
              ) : (
                periods.map((p) => (
                  <option key={p.period_id} value={p.period_id}>
                    {p.label} ({p.period_code}) · {p.status}
                  </option>
                ))
              )}
            </select>
          </div>

          <div className={styles.field}>
            <label htmlFor="wp-cycles-filter" className={styles.fieldLabel}>
              Lọc trạng thái tiến độ
            </label>
            <select
              id="wp-cycles-filter"
              className={styles.control}
              value={alertFilter}
              onChange={(e) =>
                setAlertFilter(
                  e.target.value as
                    | "ALL"
                    | "OVERDUE"
                    | "DUE_SOON"
                    | "CHECKING"
                    | "FINALIZED",
                )
              }
            >
              <option value="ALL">Tất cả dự án ({cycles.length})</option>
              <option value="OVERDUE">Có mốc trễ hạn ({summary.overdueCount})</option>
              <option value="DUE_SOON">Sắp đến hạn ({summary.dueSoonCount})</option>
              <option value="CHECKING">Đang mở check công NLĐ</option>
              <option value="FINALIZED">Đã chốt công / làm lương</option>
            </select>
          </div>

          <div className={styles.field}>
            <label htmlFor="wp-cycles-search" className={styles.fieldLabel}>
              Tìm dự án / Kế toán
            </label>
            <div className="relative flex items-center">
              <Search
                className="pointer-events-none absolute left-3 h-3.5 w-3.5 text-muted"
                aria-hidden="true"
              />
              <input
                id="wp-cycles-search"
                type="search"
                className={`${styles.control} pl-8`}
                placeholder="Tên dự án, mã dự án, kế toán..."
                value={searchText}
                onChange={(e) => setSearchText(e.target.value)}
              />
            </div>
          </div>

          <div className="flex justify-end">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              loading={loading}
              data-testid="wp-cycles-refresh-btn"
              onClick={() => void loadCycles(selectedPeriodId)}
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Cập nhật tiến độ</span>
            </Button>
          </div>
        </div>
      </FilterToolbar>

      {/* Summary KPIs */}
      <div className={styles.kpiGrid} data-testid="wp-cycles-kpi-grid">
        <div className={styles.kpiCard}>
          <div className={styles.kpiLabel}>Dự án trong kỳ</div>
          <div className={styles.kpiValue}>{summary.totalProjects}</div>
        </div>
        <div className={styles.kpiCard}>
          <div className={styles.kpiLabel}>Đã chốt công / làm lương</div>
          <div className={styles.kpiValue}>{summary.finalizedOrLaterCount}</div>
        </div>
        <div className={styles.kpiCard}>
          <div className={styles.kpiLabel}>Sắp đến hạn (Vàng)</div>
          <div className={styles.kpiValue}>{summary.dueSoonCount}</div>
        </div>
        <div className={styles.kpiCard}>
          <div className={styles.kpiLabel}>Trễ hạn (Đỏ) · Khiếu nại</div>
          <div className={styles.kpiValue}>
            {summary.overdueCount} · {summary.totalDisputedRows} KN
          </div>
        </div>
      </div>

      {/* Legend */}
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
        <CalendarClock className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
        <span>Chú giải mốc deadline:</span>
        <StatusBadge tone="success" dot>
          Đúng hạn / Hoàn tất
        </StatusBadge>
        <StatusBadge tone="warning" dot>
          Sắp đến hạn
        </StatusBadge>
        <StatusBadge tone="danger" dot>
          Trễ hạn
        </StatusBadge>
      </div>

      {errorMsg ? (
        <StatusBanner tone="error" role="alert">
          <p className="text-xs">{errorMsg}</p>
        </StatusBanner>
      ) : null}

      <section className={styles.panelCard}>
        {loading ? (
          <p className="py-6 text-center text-sm text-muted">
            Đang tải ma trận tiến độ Công–Lương theo Dự án...
          </p>
        ) : filteredCycles.length === 0 ? (
          <EmptyState
            title="Chưa có dữ liệu tiến độ dự án"
            description="Chọn kỳ đối soát công hoặc điều chỉnh bộ lọc để xem tiến độ 4 mốc công–lương."
          />
        ) : (
          <DataTableContainer>
            <table className="w-full min-w-[1080px] text-left text-xs">
              <thead>
                <tr className="border-b border-border text-[11px] uppercase tracking-wider text-muted">
                  <th className="px-3 py-2.5">Dự án &amp; Kế toán</th>
                  <th className="px-3 py-2.5">1. Chốt công</th>
                  <th className="px-3 py-2.5">2. Check công NLĐ</th>
                  <th className="px-3 py-2.5">3. Có bảng lương</th>
                  <th className="px-3 py-2.5">4. Thanh toán lương</th>
                  <th className="px-3 py-2.5">Xác nhận NLĐ</th>
                  <th className="px-3 py-2.5 text-right">Thao tác</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/70">
                {filteredCycles.map((item) => {
                  const cycleMeta = cycleStatusBadgeMeta(item.cycle_status);
                  const stats = item.confirmation_stats;
                  const confirmedTotal =
                    stats.confirmed_by_worker_count + stats.auto_confirmed_count;
                  const isFinalizing =
                    busyBatchId !== null && busyBatchId === item.latest_workday_batch_id;

                  return (
                    <tr
                      key={item.project_id}
                      data-testid={`wp-cycle-row-${item.project_id}`}
                    >
                      <td className="px-3 py-3 align-top">
                        <div className="font-semibold text-[var(--navy)]">
                          {item.project_name}
                        </div>
                        <div className="mt-0.5 font-mono text-[11px] text-muted">
                          {item.project_id}
                          {item.latest_workday_batch_revision !== null
                            ? ` · Lô #${item.latest_workday_batch_revision}`
                            : ""}
                        </div>
                        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                          <StatusBadge tone={cycleMeta.tone}>{cycleMeta.label}</StatusBadge>
                          {item.assigned_accountant_name ? (
                            <span className="text-[11px] text-muted">
                              KT: {item.assigned_accountant_name}
                            </span>
                          ) : null}
                        </div>
                      </td>

                      <td className="px-3 py-3 align-top">
                        <MilestoneCell
                          status={item.milestone_statuses.cutoff}
                          dueText={
                            item.cutoff_due_date ? formatVnDate(item.cutoff_due_date) : null
                          }
                          actualText={
                            item.workday_published_at
                              ? formatVnDate(item.workday_published_at)
                              : null
                          }
                          testId={`wp-cycle-cutoff-${item.project_id}`}
                        />
                      </td>

                      <td className="px-3 py-3 align-top">
                        <MilestoneCell
                          status={item.milestone_statuses.check}
                          dueText={
                            item.check_deadline_at
                              ? formatVnDateTime(item.check_deadline_at)
                              : null
                          }
                          actualText={
                            item.workday_finalized_at
                              ? formatVnDateTime(item.workday_finalized_at)
                              : null
                          }
                          testId={`wp-cycle-check-${item.project_id}`}
                        />
                      </td>

                      <td className="px-3 py-3 align-top">
                        <MilestoneCell
                          status={item.milestone_statuses.payslip}
                          dueText={
                            item.payslip_due_date ? formatVnDate(item.payslip_due_date) : null
                          }
                          actualText={
                            item.payslip_published_at
                              ? formatVnDate(item.payslip_published_at)
                              : null
                          }
                          testId={`wp-cycle-payslip-${item.project_id}`}
                        />
                      </td>

                      <td className="px-3 py-3 align-top">
                        <MilestoneCell
                          status={item.milestone_statuses.payout}
                          dueText={
                            item.payout_due_date ? formatVnDate(item.payout_due_date) : null
                          }
                          actualText={
                            item.payroll_paid_at ? formatVnDate(item.payroll_paid_at) : null
                          }
                          testId={`wp-cycle-payout-${item.project_id}`}
                        />
                      </td>

                      <td
                        className="px-3 py-3 align-top"
                        data-testid={`wp-cycle-confirm-stats-${item.project_id}`}
                      >
                        {stats.total_verified_rows === 0 ? (
                          <span className="text-muted">Chưa có dòng xác minh</span>
                        ) : (
                          <div className="space-y-1 text-[11px]">
                            <div className="flex items-center gap-1 font-medium text-emerald-700 dark:text-emerald-300">
                              <CheckCircle2 className="h-3 w-3 shrink-0" aria-hidden="true" />
                              <span>
                                Đã xác nhận: {confirmedTotal}/{stats.total_verified_rows}
                                {stats.auto_confirmed_count > 0
                                  ? ` (TĐ: ${stats.auto_confirmed_count})`
                                  : ""}
                              </span>
                            </div>
                            <div
                              className={
                                stats.disputed_count > 0
                                  ? "flex items-center gap-1 font-semibold text-rose-700 dark:text-rose-300"
                                  : "flex items-center gap-1 text-muted"
                              }
                            >
                              <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden="true" />
                              <span>Đang khiếu nại: {stats.disputed_count}</span>
                            </div>
                            <div className="flex items-center gap-1 text-muted">
                              <Clock className="h-3 w-3 shrink-0" aria-hidden="true" />
                              <span>Chưa bấm: {stats.pending_count}</span>
                            </div>
                          </div>
                        )}
                      </td>

                      <td className="px-3 py-3 text-right align-top">
                        {item.workday_finalized_at ? (
                          <StatusBadge
                            tone="success"
                            dataTestId={`wp-cycle-finalized-badge-${item.project_id}`}
                          >
                            Đã chốt công
                          </StatusBadge>
                        ) : item.can_finalize_workday && item.latest_workday_batch_id ? (
                          <Button
                            type="button"
                            variant="primary"
                            size="sm"
                            loading={isFinalizing}
                            disabled={busyBatchId !== null && !isFinalizing}
                            data-testid={`wp-finalize-cycle-${item.project_id}`}
                            onClick={() => void executeFinalize(item, false)}
                          >
                            <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Chốt công sang làm lương</span>
                          </Button>
                        ) : (
                          <span className="text-[11px] text-muted">
                            {item.latest_workday_batch_id
                              ? "Chờ phát hành / quyền chốt"
                              : "Chưa phát hành bảng công"}
                          </span>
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

      {/* Early Finalize Confirmation Dialog (when check window is still open) */}
      <FormDialog
        open={forceConfirmTarget !== null}
        onOpenChange={(next) => {
          if (!next && busyBatchId === null) setForceConfirmTarget(null);
        }}
        closeDisabled={busyBatchId !== null}
        dataTestId="wp-force-finalize-dialog"
        title="Cửa sổ check công NLĐ vẫn đang mở"
        description={
          forceConfirmTarget
            ? `Dự án ${forceConfirmTarget.project_name} vẫn còn ${forceConfirmTarget.confirmation_stats.pending_count} dòng NLĐ chưa bấm xác nhận trước hạn ${forceConfirmTarget.check_deadline_at ? formatVnDateTime(forceConfirmTarget.check_deadline_at) : ""}.`
            : undefined
        }
      >
        {forceConfirmTarget ? (
          <div className="space-y-4">
            <StatusBanner tone="warning" title="Lưu ý khi chốt công sớm">
              <p className="text-xs">
                Nếu chốt công trước thời điểm hết hạn check công, các dòng NLĐ chưa bấm sẽ
                không tự động chuyển sang trạng thái ngầm định đồng ý (AUTO_CONFIRMED). Bạn
                vẫn muốn chốt công sang làm lương ngay bây giờ?
              </p>
            </StatusBanner>
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busyBatchId !== null}
                onClick={() => setForceConfirmTarget(null)}
              >
                Chờ hết hạn check
              </Button>
              <Button
                type="button"
                variant="primary"
                size="sm"
                loading={busyBatchId !== null}
                data-testid="wp-force-finalize-confirm-btn"
                onClick={() => void executeFinalize(forceConfirmTarget, true)}
              >
                Chốt công sớm
              </Button>
            </div>
          </div>
        ) : null}
      </FormDialog>
        </>
      )}
    </div>
  );
}
