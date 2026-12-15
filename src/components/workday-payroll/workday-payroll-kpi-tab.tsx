"use client";

import { useCallback, useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";

import type { WorkdayReconPeriod } from "@/lib/workday-payroll/contract";
import { EmptyState } from "@/components/reporting/empty-state";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DataTableContainer } from "@/components/ui/data-table";
import { useNotify } from "@/components/ui/notify-provider";
import { StatusBanner } from "@/components/ui/status-banner";
import {
  formatKpiRecruiterLabel,
  formatWorkdayNumeric,
  unwrapWorkdayApiData,
  type WorkdayKpiSnapshotRecord,
  type WorkdayProjectOption,
} from "./workday-payroll-ui-model";
import styles from "./workday-payroll.module.css";

export function WorkdayPayrollKpiTab({
  periods,
  selectedPeriodId,
  onSelectPeriodId,
  projects,
  canManage,
  initialSnapshots = null,
}: {
  periods: readonly WorkdayReconPeriod[];
  selectedPeriodId: string;
  onSelectPeriodId: (periodId: string) => void;
  projects: readonly WorkdayProjectOption[];
  canManage: boolean;
  initialSnapshots?: WorkdayKpiSnapshotRecord[] | null;
}) {
  const notify = useNotify();
  const [projectFilter, setProjectFilter] = useState<string>("");
  const [snapshots, setSnapshots] = useState<WorkdayKpiSnapshotRecord[]>(
    initialSnapshots ?? [],
  );
  const [loading, setLoading] = useState<boolean>(initialSnapshots === null);
  const [recomputing, setRecomputing] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadSnapshots = useCallback(async () => {
    if (!selectedPeriodId) {
      setSnapshots([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    setErrorMsg(null);
    try {
      const sp = new URLSearchParams();
      sp.set("period_id", selectedPeriodId);
      if (projectFilter) sp.set("project_id", projectFilter);
      const res = await fetch(
        `/api/workday-payroll/kpi-snapshots?${sp.toString()}`,
        { method: "GET", credentials: "same-origin", cache: "no-store" },
      );
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        message?: string;
      } | null;
      if (!res.ok || !json?.ok) {
        setErrorMsg(json?.message ?? "Không tải được bảng KPI Đạt công.");
        return;
      }
      const list = unwrapWorkdayApiData<WorkdayKpiSnapshotRecord[]>(json, "snapshots") ?? [];
      setSnapshots(list);
    } catch {
      setErrorMsg("Mất kết nối khi tải dữ liệu KPI Đạt công.");
    } finally {
      setLoading(false);
    }
  }, [selectedPeriodId, projectFilter]);

  useEffect(() => {
    if (initialSnapshots !== null) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) void loadSnapshots();
    });
    return () => {
      cancelled = true;
    };
  }, [initialSnapshots, loadSnapshots]);

  const handleRecompute = async () => {
    if (!selectedPeriodId || recomputing) return;
    setRecomputing(true);
    setErrorMsg(null);
    try {
      const res = await fetch("/api/workday-payroll/kpi-snapshots/recompute", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({
          period_id: selectedPeriodId,
          project_id: projectFilter || null,
        }),
      });
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        message?: string;
      } | null;
      if (!res.ok || !json?.ok) {
        setErrorMsg(json?.message ?? "Không chốt lại được KPI Đạt công.");
        return;
      }
      const list = unwrapWorkdayApiData<WorkdayKpiSnapshotRecord[]>(json, "snapshots");
      if (Array.isArray(list)) {
        setSnapshots(list);
      } else {
        await loadSnapshots();
      }
      notify.success({ title: "Đã chốt lại KPI Đạt công từ bảng công đã phát hành" });
    } catch {
      setErrorMsg("Mất kết nối khi chốt lại KPI Đạt công.");
    } finally {
      setRecomputing(false);
    }
  };

  const hasStaleSnapshots = snapshots.some((s) => s.is_stale);

  return (
    <div className="space-y-4" data-testid="workday-kpi-tab">
      <StatusBanner
        tone="info"
        title="Phân tách KPI Đạt công thanh toán vs KPI Lượt tuyển mới"
        dataTestId="wp-kpi-separation-banner"
      >
        <p className="text-xs">
          KPI Đạt công thanh toán tính từ Bảng công đã phát hành &amp; Chính sách Dự án —
          tách biệt hoàn toàn với KPI Lượt tuyển mới trên Dashboard BI.
        </p>
      </StatusBanner>

      {hasStaleSnapshots ? (
        <StatusBanner
          tone="warning"
          title="Dữ liệu KPI đã cũ (Stale)"
          dataTestId="wp-kpi-stale-banner"
        >
          <p className="text-xs">
            Có phiên bản bảng công mới được phát hành sau lần chốt KPI gần nhất.
            {canManage
              ? " Vui lòng bấm \"Chốt lại KPI\" để đồng bộ số liệu mới nhất."
              : " Bộ phận Kế toán cần chốt lại KPI cho kỳ này."}
          </p>
        </StatusBanner>
      ) : null}

      <section className={styles.panelCard}>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-[minmax(0,15rem)_minmax(0,16rem)_auto] md:items-end">
          <div className={styles.field}>
            <label htmlFor="wp-kpi-period" className={styles.fieldLabel}>
              Kỳ công
            </label>
            <select
              id="wp-kpi-period"
              className={styles.control}
              value={selectedPeriodId}
              onChange={(e) => onSelectPeriodId(e.target.value)}
            >
              {periods.map((p) => (
                <option key={p.period_id} value={p.period_id}>
                  {p.label} ({p.period_code})
                </option>
              ))}
            </select>
          </div>

          <div className={styles.field}>
            <label htmlFor="wp-kpi-project" className={styles.fieldLabel}>
              Lọc theo dự án
            </label>
            <select
              id="wp-kpi-project"
              className={styles.control}
              value={projectFilter}
              onChange={(e) => setProjectFilter(e.target.value)}
            >
              <option value="">Tất cả dự án được phép</option>
              {projects.map((p) => (
                <option key={p.project_id} value={p.project_id}>
                  {p.project_name} ({p.project_id})
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              loading={loading}
              onClick={() => void loadSnapshots()}
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Tải lại</span>
            </Button>
            {canManage ? (
              <Button
                type="button"
                variant="primary"
                size="sm"
                loading={recomputing}
                data-testid="wp-kpi-recompute-btn"
                onClick={() => void handleRecompute()}
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Chốt lại KPI</span>
              </Button>
            ) : null}
          </div>
        </div>

        {errorMsg ? (
          <div className="mt-3">
            <StatusBanner tone="error" role="alert">
              <p className="text-xs">{errorMsg}</p>
            </StatusBanner>
          </div>
        ) : null}
      </section>

      <section className={styles.panelCard}>
        {loading ? (
          <p className="py-6 text-center text-sm text-muted">
            Đang tải tổng hợp KPI Đạt công...
          </p>
        ) : snapshots.length === 0 ? (
          <EmptyState
            title="Chưa có dữ liệu KPI Đạt công cho kỳ này"
            description="Hãy phát hành bảng công cho kỳ và nhấn Chốt lại KPI để tổng hợp."
          />
        ) : (
          <DataTableContainer>
            <table className="w-full min-w-[940px] text-left text-xs">
              <thead>
                <tr className="border-b border-border text-[11px] uppercase tracking-wider text-muted">
                  <th className="px-3 py-2">Nhân viên / Nguồn</th>
                  <th className="px-3 py-2">Phòng ban (chốt cuối kỳ)</th>
                  <th className="px-3 py-2">Dự án / Chính sách</th>
                  <th className="px-3 py-2 text-right">Đạt chuẩn</th>
                  <th className="px-3 py-2 text-right">Chưa đạt</th>
                  <th className="px-3 py-2 text-right">Chưa khớp</th>
                  <th className="px-3 py-2 text-right">Công đạt chuẩn</th>
                  <th className="px-3 py-2 text-right">Tổng công</th>
                  <th className="px-3 py-2">Trạng thái</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/70">
                {snapshots.map((snap) => (
                  <tr key={snap.snapshot_id} data-testid={`wp-kpi-row-${snap.snapshot_id}`}>
                    <td className="px-3 py-2 font-semibold text-[var(--navy)]">
                      {snap.recruiter_pool_code === "SYSTEM_POOL" ? (
                        <StatusBadge tone="neutral">
                          {formatKpiRecruiterLabel(snap)}
                        </StatusBadge>
                      ) : (
                        formatKpiRecruiterLabel(snap)
                      )}
                    </td>
                    <td className="px-3 py-2 text-muted">
                      {snap.department_name || "Chưa gán phòng ban"}
                    </td>
                    <td className="px-3 py-2">
                      <div className="font-medium text-foreground">
                        {snap.project_name || snap.project_id}
                      </div>
                      {snap.policy_version ? (
                        <div className="text-[11px] text-muted">
                          Chính sách v{snap.policy_version}
                        </div>
                      ) : null}
                    </td>
                    <td className={`${styles.tableCellNumeric} px-3 py-2 font-semibold text-emerald-700 dark:text-emerald-300`}>
                      {snap.eligible_worker_count}
                    </td>
                    <td className={`${styles.tableCellNumeric} px-3 py-2`}>
                      {snap.ineligible_worker_count}
                    </td>
                    <td className={`${styles.tableCellNumeric} px-3 py-2 text-amber-700 dark:text-amber-300`}>
                      {snap.unmatched_row_count}
                    </td>
                    <td className={`${styles.tableCellNumeric} px-3 py-2 font-semibold`}>
                      {formatWorkdayNumeric(snap.eligible_workdays_sum)}
                    </td>
                    <td className={`${styles.tableCellNumeric} px-3 py-2`}>
                      {formatWorkdayNumeric(snap.total_workdays_sum)}
                    </td>
                    <td className="px-3 py-2">
                      <StatusBadge tone={snap.is_stale ? "warning" : "success"}>
                        {snap.is_stale ? "Stale" : "Mới nhất"}
                      </StatusBadge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </DataTableContainer>
        )}
      </section>
    </div>
  );
}
