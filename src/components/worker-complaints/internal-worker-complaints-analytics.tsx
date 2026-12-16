"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  BarChart3,
  Clock,
  Phone,
  RefreshCw,
  ShieldAlert,
  Users,
} from "lucide-react";

import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { formatWorkerDateVi } from "@/components/worker-portal/worker-portal-shell";
import type {
  WorkerComplaintAnalyticsPayload,
  WorkerComplaintAnalyticsPmRow,
  WorkerComplaintAnalyticsProjectRow,
  WorkerComplaintAnalyticsWorkerRow,
} from "@/lib/worker-complaints/contract";
import {
  formatPhoneTelHref,
  formatResolutionHoursVi,
} from "@/lib/worker-complaints/ui-model";

type DatePreset = "7d" | "30d" | "this_month" | "all";
type SortDir = "asc" | "desc";

type ProjectSortKey =
  | "project_name"
  | "total"
  | "attendance"
  | "payroll_advance"
  | "workplace_environment"
  | "project_manager"
  | "appealed"
  | "verdict_valid"
  | "verdict_partially_valid"
  | "verdict_unfounded"
  | "verdict_spam_duplicate"
  | "valid_rate_pct";

type PmSortKey =
  | "pm_display_name"
  | "direct_pm_complaints"
  | "total_project_complaints"
  | "appealed_complaints"
  | "verdict_valid"
  | "handled_count"
  | "avg_resolution_hours";

type WorkerSortKey =
  | "worker_display_name"
  | "total"
  | "appealed"
  | "verdict_valid"
  | "verdict_partially_valid"
  | "verdict_unfounded"
  | "verdict_spam_duplicate"
  | "valid_rate_pct";

function toVnIsoDate(date: Date): string {
  const vnMs = date.getTime() + 7 * 60 * 60 * 1000;
  const shifted = new Date(vnMs);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, "0");
  const d = String(shifted.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function computePresetRange(preset: DatePreset): { from: string; to: string } {
  if (preset === "all") return { from: "", to: "" };
  const now = new Date();
  const todayStr = toVnIsoDate(now);
  if (preset === "this_month") {
    return { from: `${todayStr.slice(0, 7)}-01`, to: todayStr };
  }
  const days = preset === "7d" ? 6 : 29;
  const fromDate = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
  return { from: toVnIsoDate(fromDate), to: todayStr };
}

function compareNullableNumbers(a: number | null, b: number | null, dir: SortDir): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return dir === "asc" ? a - b : b - a;
}

function compareStrings(a: string, b: string, dir: SortDir): number {
  const cmp = a.localeCompare(b, "vi");
  return dir === "asc" ? cmp : -cmp;
}

function formatPct(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "—";
  return `${value.toFixed(1).replace(".", ",")}%`;
}

function SortIcon({ active, dir }: { active: boolean; dir: SortDir }) {
  if (!active) return <ArrowUpDown className="h-3 w-3 opacity-50" aria-hidden />;
  return dir === "asc" ? (
    <ArrowUp className="h-3 w-3 text-primary" aria-hidden />
  ) : (
    <ArrowDown className="h-3 w-3 text-primary" aria-hidden />
  );
}

export function InternalWorkerComplaintsAnalytics({
  initialAnalytics = null,
  onSelectProject,
}: {
  initialAnalytics?: WorkerComplaintAnalyticsPayload | null;
  onSelectProject: (projectId: string) => void;
}) {
  const [preset, setPreset] = useState<DatePreset>(
    initialAnalytics?.range.from_date || initialAnalytics?.range.to_date ? "30d" : "all",
  );
  const [fromDate, setFromDate] = useState<string>(initialAnalytics?.range.from_date ?? "");
  const [toDate, setToDate] = useState<string>(initialAnalytics?.range.to_date ?? "");
  const [data, setData] = useState<WorkerComplaintAnalyticsPayload | null>(initialAnalytics);
  const [loading, setLoading] = useState<boolean>(initialAnalytics === null);
  const [error, setError] = useState<string | null>(null);

  const [projectSort, setProjectSort] = useState<{ key: ProjectSortKey; dir: SortDir }>({
    key: "total",
    dir: "desc",
  });
  const [pmSort, setPmSort] = useState<{ key: PmSortKey; dir: SortDir }>({
    key: "direct_pm_complaints",
    dir: "desc",
  });
  const [workerSort, setWorkerSort] = useState<{ key: WorkerSortKey; dir: SortDir }>({
    key: "total",
    dir: "desc",
  });

  const fromId = useId();
  const toId = useId();
  const seqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const skippedInitialFetchRef = useRef(initialAnalytics !== null);

  const fetchAnalytics = useCallback(async (from: string, to: string) => {
    if (from && to && from > to) {
      setError("Ngày bắt đầu không được lớn hơn ngày kết thúc.");
      return;
    }
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++seqRef.current;

    setLoading(true);
    setError(null);
    try {
      const sp = new URLSearchParams();
      if (from) sp.set("from_date", from);
      if (to) sp.set("to_date", to);
      const qs = sp.toString();
      const res = await fetch(`/api/worker-complaints/analytics${qs ? `?${qs}` : ""}`, {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
        signal: controller.signal,
      });
      if (seq !== seqRef.current || controller.signal.aborted) return;
      const json = (await res.json().catch(() => null)) as
        | (WorkerComplaintAnalyticsPayload & { message?: string })
        | null;
      if (!res.ok || !json || !json.summary) {
        setError(json?.message ?? "Không tải được báo cáo thống kê khiếu nại.");
        return;
      }
      setData(json);
    } catch {
      if (seq !== seqRef.current || controller.signal.aborted) return;
      setError("Mất kết nối máy chủ khi tải thống kê khiếu nại.");
    } finally {
      if (seq === seqRef.current && !controller.signal.aborted) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    if (skippedInitialFetchRef.current) {
      skippedInitialFetchRef.current = false;
      return;
    }
    void fetchAnalytics(fromDate, toDate);
    return () => {
      abortRef.current?.abort();
    };
  }, [fetchAnalytics, fromDate, toDate]);

  function applyPreset(nextPreset: DatePreset) {
    setPreset(nextPreset);
    const range = computePresetRange(nextPreset);
    setFromDate(range.from);
    setToDate(range.to);
  }

  function toggleProjectSort(key: ProjectSortKey) {
    setProjectSort((prev) =>
      prev.key === key
        ? { key, dir: prev.dir === "desc" ? "asc" : "desc" }
        : { key, dir: key === "project_name" ? "asc" : "desc" },
    );
  }

  function togglePmSort(key: PmSortKey) {
    setPmSort((prev) =>
      prev.key === key
        ? { key, dir: prev.dir === "desc" ? "asc" : "desc" }
        : { key, dir: key === "pm_display_name" ? "asc" : "desc" },
    );
  }

  function toggleWorkerSort(key: WorkerSortKey) {
    setWorkerSort((prev) =>
      prev.key === key
        ? { key, dir: prev.dir === "desc" ? "asc" : "desc" }
        : { key, dir: key === "worker_display_name" ? "asc" : "desc" },
    );
  }

  const sortedProjects = useMemo(() => {
    const rows = [...(data?.project_matrix ?? [])];
    rows.sort((a: WorkerComplaintAnalyticsProjectRow, b: WorkerComplaintAnalyticsProjectRow) => {
      if (projectSort.key === "project_name") {
        return compareStrings(a.project_name, b.project_name, projectSort.dir);
      }
      if (projectSort.key === "valid_rate_pct") {
        return compareNullableNumbers(a.valid_rate_pct, b.valid_rate_pct, projectSort.dir);
      }
      return compareNullableNumbers(a[projectSort.key], b[projectSort.key], projectSort.dir);
    });
    return rows;
  }, [data, projectSort]);

  const sortedPms = useMemo(() => {
    const rows = [...(data?.pm_scorecard ?? [])];
    rows.sort((a: WorkerComplaintAnalyticsPmRow, b: WorkerComplaintAnalyticsPmRow) => {
      if (pmSort.key === "pm_display_name") {
        return compareStrings(a.pm_display_name, b.pm_display_name, pmSort.dir);
      }
      if (pmSort.key === "avg_resolution_hours") {
        return compareNullableNumbers(a.avg_resolution_hours, b.avg_resolution_hours, pmSort.dir);
      }
      return compareNullableNumbers(a[pmSort.key], b[pmSort.key], pmSort.dir);
    });
    return rows;
  }, [data, pmSort]);

  const sortedWorkers = useMemo(() => {
    const rows = [...(data?.worker_quality ?? [])];
    rows.sort((a: WorkerComplaintAnalyticsWorkerRow, b: WorkerComplaintAnalyticsWorkerRow) => {
      if (workerSort.key === "worker_display_name") {
        return compareStrings(a.worker_display_name, b.worker_display_name, workerSort.dir);
      }
      if (workerSort.key === "valid_rate_pct") {
        return compareNullableNumbers(a.valid_rate_pct, b.valid_rate_pct, workerSort.dir);
      }
      return compareNullableNumbers(a[workerSort.key], b[workerSort.key], workerSort.dir);
    });
    return rows;
  }, [data, workerSort]);

  const summary = data?.summary ?? null;

  return (
    <div className="flex flex-col gap-5" data-testid="bi-complaints-analytics-panel">
      {/* Date range toolbar */}
      <Card>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            {(
              [
                { id: "7d", label: "7 ngày" },
                { id: "30d", label: "30 ngày" },
                { id: "this_month", label: "Tháng này" },
                { id: "all", label: "Toàn bộ" },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                data-testid={`bi-analytics-preset-${opt.id}`}
                onClick={() => applyPreset(opt.id)}
                className={
                  preset === opt.id
                    ? "inline-flex min-h-9 items-center rounded-full bg-primary px-3.5 py-1 text-xs font-semibold text-on-primary"
                    : "inline-flex min-h-9 items-center rounded-full border border-border bg-surface-muted px-3.5 py-1 text-xs font-medium text-foreground hover:border-primary/40"
                }
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-end gap-2.5">
            <div className="flex flex-col gap-1">
              <label htmlFor={fromId} className="text-xs font-medium text-muted">
                Từ ngày
              </label>
              <input
                id={fromId}
                type="date"
                value={fromDate}
                onChange={(e) => {
                  setPreset("all");
                  setFromDate(e.target.value);
                }}
                className="min-h-9 rounded-xl border border-border bg-surface px-3 text-xs text-foreground"
              />
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor={toId} className="text-xs font-medium text-muted">
                Đến ngày
              </label>
              <input
                id={toId}
                type="date"
                value={toDate}
                onChange={(e) => {
                  setPreset("all");
                  setToDate(e.target.value);
                }}
                className="min-h-9 rounded-xl border border-border bg-surface px-3 text-xs text-foreground"
              />
            </div>
            <Button
              variant="secondary"
              size="sm"
              disabled={loading}
              onClick={() => void fetchAnalytics(fromDate, toDate)}
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden />
              <span>Cập nhật</span>
            </Button>
          </div>
        </div>
      </Card>

      {error ? (
        <div
          role="alert"
          className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-sm text-rose-800 dark:text-rose-200"
        >
          {error}
        </div>
      ) : null}

      {loading && !summary ? (
        <Card>
          <p role="status" className="py-10 text-center text-sm text-muted">
            Đang tổng hợp thống kê &amp; ma trận khiếu nại…
          </p>
        </Card>
      ) : summary ? (
        <>
          {/* Executive KPI cards */}
          <div
            className="grid grid-cols-2 gap-3 lg:grid-cols-6"
            data-testid="bi-analytics-kpi-grid"
          >
            <Card className="p-4">
              <div className="text-xs font-medium text-muted">Tổng khiếu nại</div>
              <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-[var(--navy)]">
                {summary.total}
              </div>
              <div className="mt-1 text-[11px] text-muted">
                Đã đóng: {summary.resolved + summary.rejected}
              </div>
            </Card>
            <Card className="p-4">
              <div className="text-xs font-medium text-muted">Đang mở</div>
              <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-amber-700 dark:text-amber-300">
                {summary.open + summary.in_progress}
              </div>
              <div className="mt-1 text-[11px] text-muted">
                Chưa ai nhận: {summary.unassigned}
              </div>
            </Card>
            <Card className="p-4">
              <div className="text-xs font-medium text-muted">Kháng cáo BĐH</div>
              <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-rose-700 dark:text-rose-300">
                {summary.appealed}
              </div>
              <div className="mt-1 text-[11px] text-muted">
                Bảo mật HR/BoD: {summary.hr_bod_only}
              </div>
            </Card>
            <Card className="p-4">
              <div className="text-xs font-medium text-muted">% Phản ánh đúng</div>
              <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-emerald-700 dark:text-emerald-300">
                {formatPct(summary.valid_rate_pct)}
              </div>
              <div className="mt-1 text-[11px] text-muted">
                Đúng: {summary.verdict_valid} · 1 phần: {summary.verdict_partially_valid}
              </div>
            </Card>
            <Card className="p-4">
              <div className="text-xs font-medium text-muted">% Sai / Spam</div>
              <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-rose-700 dark:text-rose-300">
                {formatPct(summary.unfounded_or_spam_rate_pct)}
              </div>
              <div className="mt-1 text-[11px] text-muted">
                Sai: {summary.verdict_unfounded} · Spam: {summary.verdict_spam_duplicate}
              </div>
            </Card>
            <Card className="p-4">
              <div className="flex items-center gap-1 text-xs font-medium text-muted">
                <Clock className="h-3.5 w-3.5" aria-hidden />
                <span>TG xử lý TB</span>
              </div>
              <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-[var(--navy)]">
                {formatResolutionHoursVi(summary.avg_resolution_hours)}
              </div>
              <div className="mt-1 text-[11px] text-muted">
                Chưa đánh giá: {summary.verdict_unrated}
              </div>
            </Card>
          </div>

          {/* Table 1: Ma trận Dự án x Vấn đề */}
          <Card>
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <BarChart3 className="h-4 w-4 text-primary" aria-hidden />
                <h2 className="text-base font-semibold text-[var(--navy)]">
                  Ma trận Dự án × Vấn đề ({sortedProjects.length})
                </h2>
              </div>
              <span className="text-xs text-muted">
                Bấm vào tên dự án để lọc ngay danh sách phiếu ở Tab 1
              </span>
            </div>

            {sortedProjects.length === 0 ? (
              <p className="py-6 text-center text-sm text-muted">
                Chưa có dữ liệu khiếu nại trong khoảng thời gian đã chọn.
              </p>
            ) : (
              <div
                tabIndex={0}
                role="region"
                aria-label="Ma trận Dự án và Vấn đề"
                className="overflow-x-auto rounded-xl border border-border/80"
                data-testid="bi-analytics-project-matrix"
              >
                <table className="w-full min-w-[980px] border-collapse text-left text-xs">
                  <thead className="bg-surface-muted/70 font-semibold text-muted">
                    <tr>
                      {(
                        [
                          { key: "project_name", label: "Dự án", align: "left" },
                          { key: "total", label: "Tổng", align: "right" },
                          { key: "attendance", label: "Chấm công", align: "right" },
                          { key: "payroll_advance", label: "Lương & Ứng", align: "right" },
                          { key: "workplace_environment", label: "Môi trường", align: "right" },
                          { key: "project_manager", label: "QLDA", align: "right" },
                          { key: "appealed", label: "Kháng cáo BĐH", align: "right" },
                          { key: "verdict_valid", label: "Đúng", align: "right" },
                          { key: "verdict_partially_valid", label: "Đúng 1 phần", align: "right" },
                          { key: "verdict_unfounded", label: "Sai", align: "right" },
                          { key: "verdict_spam_duplicate", label: "Spam", align: "right" },
                          { key: "valid_rate_pct", label: "% Đúng", align: "right" },
                        ] as const
                      ).map((col) => (
                        <th
                          key={col.key}
                          scope="col"
                          className={`px-3 py-2.5 ${col.align === "right" ? "text-right" : "text-left"}`}
                        >
                          <button
                            type="button"
                            onClick={() => toggleProjectSort(col.key)}
                            className={`inline-flex items-center gap-1 hover:text-foreground ${
                              col.align === "right" ? "justify-end" : ""
                            }`}
                          >
                            <span>{col.label}</span>
                            <SortIcon active={projectSort.key === col.key} dir={projectSort.dir} />
                          </button>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/70">
                    {sortedProjects.map((row) => (
                      <tr
                        key={row.project_id ?? "__unassigned_project__"}
                        className="hover:bg-surface-muted/40"
                      >
                        <td className="px-3 py-2.5 font-medium text-foreground">
                          {row.project_id ? (
                            <button
                              type="button"
                              data-testid={`bi-analytics-project-jump-${row.project_id}`}
                              onClick={() => onSelectProject(row.project_id!)}
                              className="text-left font-semibold text-primary hover:underline"
                            >
                              {row.project_name}
                            </button>
                          ) : (
                            <span className="text-muted">{row.project_name}</span>
                          )}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono font-bold tabular-nums text-[var(--navy)]">
                          {row.total}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                          {row.attendance}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                          {row.payroll_advance}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                          {row.workplace_environment}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                          {row.project_manager > 0 ? (
                            <span className="font-semibold text-primary">{row.project_manager}</span>
                          ) : (
                            0
                          )}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                          {row.appealed > 0 ? (
                            <span className="font-semibold text-rose-700 dark:text-rose-300">
                              {row.appealed}
                            </span>
                          ) : (
                            0
                          )}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums text-emerald-700 dark:text-emerald-300">
                          {row.verdict_valid}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums text-amber-700 dark:text-amber-300">
                          {row.verdict_partially_valid}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums text-rose-700 dark:text-rose-300">
                          {row.verdict_unfounded}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums text-rose-700 dark:text-rose-300">
                          {row.verdict_spam_duplicate}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono font-semibold tabular-nums">
                          {formatPct(row.valid_rate_pct)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          {/* Table 2: Bảng Xếp hạng QLDA */}
          <Card>
            <div className="mb-3 flex items-center gap-2">
              <ShieldAlert className="h-4 w-4 text-primary" aria-hidden />
              <h2 className="text-base font-semibold text-[var(--navy)]">
                Bảng Xếp hạng Quản lý dự án ({sortedPms.length})
              </h2>
            </div>

            {sortedPms.length === 0 ? (
              <p className="py-6 text-center text-sm text-muted">
                Chưa có dữ liệu QLDA trong khoảng thời gian đã chọn.
              </p>
            ) : (
              <div
                tabIndex={0}
                role="region"
                aria-label="Bảng Xếp hạng Quản lý dự án"
                className="overflow-x-auto rounded-xl border border-border/80"
                data-testid="bi-analytics-pm-scorecard"
              >
                <table className="w-full min-w-[860px] border-collapse text-left text-xs">
                  <thead className="bg-surface-muted/70 font-semibold text-muted">
                    <tr>
                      <th scope="col" className="px-3 py-2.5">
                        <button
                          type="button"
                          onClick={() => togglePmSort("pm_display_name")}
                          className="inline-flex items-center gap-1 hover:text-foreground"
                        >
                          <span>Quản lý dự án</span>
                          <SortIcon active={pmSort.key === "pm_display_name"} dir={pmSort.dir} />
                        </button>
                      </th>
                      <th scope="col" className="px-3 py-2.5">Dự án phụ trách</th>
                      {(
                        [
                          { key: "direct_pm_complaints", label: "KN trực tiếp về QLDA" },
                          { key: "total_project_complaints", label: "Tổng KN tại dự án" },
                          { key: "appealed_complaints", label: "Bị kháng cáo BĐH" },
                          { key: "verdict_valid", label: "Phản ánh đúng" },
                          { key: "handled_count", label: "Đã xử lý" },
                          { key: "avg_resolution_hours", label: "TG xử lý TB" },
                        ] as const
                      ).map((col) => (
                        <th key={col.key} scope="col" className="px-3 py-2.5 text-right">
                          <button
                            type="button"
                            onClick={() => togglePmSort(col.key)}
                            className="inline-flex items-center justify-end gap-1 hover:text-foreground"
                          >
                            <span>{col.label}</span>
                            <SortIcon active={pmSort.key === col.key} dir={pmSort.dir} />
                          </button>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/70">
                    {sortedPms.map((pm) => {
                      const telHref = formatPhoneTelHref(pm.pm_phone);
                      return (
                        <tr key={pm.pm_app_user_id} className="hover:bg-surface-muted/40">
                          <td className="px-3 py-2.5">
                            <div className="font-semibold text-foreground">{pm.pm_display_name}</div>
                            {telHref && pm.pm_phone ? (
                              <a
                                href={telHref}
                                className="mt-0.5 inline-flex items-center gap-1 font-mono text-[11px] text-primary hover:underline"
                              >
                                <Phone className="h-3 w-3" aria-hidden />
                                {pm.pm_phone}
                              </a>
                            ) : null}
                          </td>
                          <td className="px-3 py-2.5 text-muted">
                            {pm.managed_project_names.length > 0
                              ? pm.managed_project_names.join(", ")
                              : "—"}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono font-bold tabular-nums">
                            {pm.direct_pm_complaints > 0 ? (
                              <span className="text-rose-700 dark:text-rose-300">
                                {pm.direct_pm_complaints}
                              </span>
                            ) : (
                              0
                            )}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                            {pm.total_project_complaints}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                            {pm.appealed_complaints > 0 ? (
                              <span className="font-semibold text-rose-700 dark:text-rose-300">
                                {pm.appealed_complaints}
                              </span>
                            ) : (
                              0
                            )}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono tabular-nums text-emerald-700 dark:text-emerald-300">
                            {pm.verdict_valid}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                            {pm.handled_count}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                            {formatResolutionHoursVi(pm.avg_resolution_hours)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          {/* Table 3: Tần suất & Chất lượng NLĐ */}
          <Card>
            <div className="mb-3 flex items-center gap-2">
              <Users className="h-4 w-4 text-primary" aria-hidden />
              <h2 className="text-base font-semibold text-[var(--navy)]">
                Tần suất &amp; Chất lượng phản ánh của NLĐ ({sortedWorkers.length})
              </h2>
            </div>

            {sortedWorkers.length === 0 ? (
              <p className="py-6 text-center text-sm text-muted">
                Chưa có NLĐ gửi khiếu nại trong khoảng thời gian đã chọn.
              </p>
            ) : (
              <div
                tabIndex={0}
                role="region"
                aria-label="Bảng Tần suất và Chất lượng NLĐ"
                className="overflow-x-auto rounded-xl border border-border/80"
                data-testid="bi-analytics-worker-quality"
              >
                <table className="w-full min-w-[880px] border-collapse text-left text-xs">
                  <thead className="bg-surface-muted/70 font-semibold text-muted">
                    <tr>
                      <th scope="col" className="px-3 py-2.5">
                        <button
                          type="button"
                          onClick={() => toggleWorkerSort("worker_display_name")}
                          className="inline-flex items-center gap-1 hover:text-foreground"
                        >
                          <span>Người lao động</span>
                          <SortIcon
                            active={workerSort.key === "worker_display_name"}
                            dir={workerSort.dir}
                          />
                        </button>
                      </th>
                      {(
                        [
                          { key: "total", label: "Tổng lượt gửi" },
                          { key: "appealed", label: "Kháng cáo" },
                          { key: "verdict_valid", label: "Phản ánh đúng" },
                          { key: "verdict_partially_valid", label: "Đúng 1 phần" },
                          { key: "verdict_unfounded", label: "Sai" },
                          { key: "verdict_spam_duplicate", label: "Spam" },
                          { key: "valid_rate_pct", label: "% Đúng" },
                        ] as const
                      ).map((col) => (
                        <th key={col.key} scope="col" className="px-3 py-2.5 text-right">
                          <button
                            type="button"
                            onClick={() => toggleWorkerSort(col.key)}
                            className="inline-flex items-center justify-end gap-1 hover:text-foreground"
                          >
                            <span>{col.label}</span>
                            <SortIcon active={workerSort.key === col.key} dir={workerSort.dir} />
                          </button>
                        </th>
                      ))}
                      <th scope="col" className="px-3 py-2.5">Cảnh báo / Gửi gần nhất</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/70">
                    {sortedWorkers.map((w) => {
                      const highSpamWarning =
                        (w.unfounded_or_spam_rate_pct !== null &&
                          w.unfounded_or_spam_rate_pct >= 50) ||
                        w.verdict_spam_duplicate >= 2;
                      return (
                        <tr key={w.worker_account_id} className="hover:bg-surface-muted/40">
                          <td className="px-3 py-2.5">
                            <div className="font-semibold text-foreground">
                              {w.worker_display_name}
                            </div>
                            <div className="font-mono text-[11px] text-muted">
                              {w.worker_code ?? "—"}
                              {w.cccd_masked ? ` · ${w.cccd_masked}` : ""}
                            </div>
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono font-bold tabular-nums">
                            {w.total}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                            {w.appealed}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono tabular-nums text-emerald-700 dark:text-emerald-300">
                            {w.verdict_valid}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono tabular-nums text-amber-700 dark:text-amber-300">
                            {w.verdict_partially_valid}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono tabular-nums text-rose-700 dark:text-rose-300">
                            {w.verdict_unfounded}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono tabular-nums text-rose-700 dark:text-rose-300">
                            {w.verdict_spam_duplicate}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono font-semibold tabular-nums">
                            {formatPct(w.valid_rate_pct)}
                          </td>
                          <td className="px-3 py-2.5">
                            <div className="flex flex-wrap items-center gap-1.5">
                              {highSpamWarning ? (
                                <StatusBadge tone="danger">
                                  <AlertTriangle className="h-3 w-3" aria-hidden />
                                  <span>Cảnh báo Sai/Spam</span>
                                </StatusBadge>
                              ) : null}
                              <span className="text-[11px] text-muted">
                                {formatWorkerDateVi(w.last_complaint_at)}
                              </span>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </>
      ) : null}
    </div>
  );
}
