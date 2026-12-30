"use client";

import { Fragment, useCallback, useMemo, useState } from "react";
import Link from "next/link";
import {
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  Download,
  Lock,
  RefreshCw,
  ShieldCheck,
  Unlock,
} from "lucide-react";

import type {
  AccountingKpiComputeResult,
  AccountingKpiListResult,
  AccountingKpiLockResult,
  AccountingKpiSnapshot,
  DisbursingAccountantBreakdownItem,
  ProjectAccountantBreakdownItem,
} from "@/lib/accounting-kpi/contract";
import { formatVnDate, formatVnDateTime } from "@/lib/vn-date-format";
import { EmptyState } from "@/components/reporting/empty-state";
import { StatusBadge } from "@/components/ui/badge";
import { Button, buttonClasses } from "@/components/ui/button";
import { DataTableContainer } from "@/components/ui/data-table";
import { FilterToolbar } from "@/components/ui/filter-toolbar";
import { FormDialog } from "@/components/ui/form-dialog";
import { useNotify } from "@/components/ui/notify-provider";
import { PageHeader, PageShell } from "@/components/ui/page-shell";
import { StatusBanner } from "@/components/ui/status-banner";
import {
  accountingKpiGradeLabel,
  accountingKpiMilestoneBadgeMeta,
  accountingKpiRoleLabel,
  accountingKpiScoreTone,
  buildAccountingKpiExportUrl,
  buildAccountingKpiListUrl,
  extractSnapshotMetricRows,
  formatKpiScore,
  isProjectAccountantBreakdown,
  summarizeAccountingKpiSnapshots,
  type AccountingKpiRoleFilter,
} from "./accounting-kpi-ui-model";

function ProjectAccountantDrilldown({
  items,
}: {
  items: readonly ProjectAccountantBreakdownItem[];
}) {
  if (items.length === 0) {
    return (
      <p className="text-xs text-muted">
        Không có dự án phát sinh trong chu kỳ đối soát này.
      </p>
    );
  }
  return (
    <DataTableContainer>
      <table className="w-full min-w-[920px] text-left text-xs">
        <thead>
          <tr className="border-b border-border text-[11px] uppercase tracking-wider text-muted">
            <th className="px-2.5 py-2">Dự án</th>
            <th className="px-2.5 py-2">Chốt công</th>
            <th className="px-2.5 py-2">Check công</th>
            <th className="px-2.5 py-2">Bảng lương</th>
            <th className="px-2.5 py-2 text-right">Sai sót / Lệch ứng</th>
            <th className="px-2.5 py-2 text-right">Khiếu nại SLA</th>
            <th className="px-2.5 py-2 text-right">Ứng lương / Vendor</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border/60">
          {items.map((p) => {
            const wdMeta = accountingKpiMilestoneBadgeMeta(p.workday_status);
            const ckMeta = accountingKpiMilestoneBadgeMeta(p.check_status);
            const psMeta = accountingKpiMilestoneBadgeMeta(p.payslip_status);
            return (
              <tr key={p.project_id}>
                <td className="px-2.5 py-2">
                  <div className="font-semibold text-[var(--navy)]">{p.project_name}</div>
                  <div className="font-mono text-[11px] text-muted">{p.project_id}</div>
                </td>
                <td className="px-2.5 py-2">
                  <StatusBadge tone={wdMeta.tone} dot>
                    {wdMeta.label}
                  </StatusBadge>
                  {p.cutoff_due_date ? (
                    <div className="mt-0.5 font-mono text-[11px] text-muted">
                      Hạn: {formatVnDate(p.cutoff_due_date)}
                    </div>
                  ) : null}
                </td>
                <td className="px-2.5 py-2">
                  <StatusBadge tone={ckMeta.tone} dot>
                    {ckMeta.label}
                  </StatusBadge>
                </td>
                <td className="px-2.5 py-2">
                  <StatusBadge tone={psMeta.tone} dot>
                    {psMeta.label}
                  </StatusBadge>
                  {p.payslip_due_date ? (
                    <div className="mt-0.5 font-mono text-[11px] text-muted">
                      Hạn: {formatVnDate(p.payslip_due_date)}
                    </div>
                  ) : null}
                </td>
                <td className="px-2.5 py-2 text-right font-mono tabular-nums">
                  <div>
                    Lỗi: {p.payslip_error_rows}/{p.payslip_total_rows}
                  </div>
                  {p.advance_mismatch_rows > 0 ? (
                    <div className="font-semibold text-rose-700 dark:text-rose-300">
                      Lệch ứng: {p.advance_mismatch_rows}
                    </div>
                  ) : null}
                </td>
                <td className="px-2.5 py-2 text-right font-mono tabular-nums">
                  {p.dispute_on_time_count}/{p.dispute_total_count}
                </td>
                <td className="px-2.5 py-2 text-right font-mono tabular-nums">
                  <div>
                    Ứng: {p.advance_on_time_count}/{p.advance_total_count}
                  </div>
                  <div className="text-[11px] text-muted">
                    Vendor: {p.vendor_reconcile_done}/{p.vendor_reconcile_total}
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </DataTableContainer>
  );
}

function DisbursingAccountantDrilldown({
  items,
}: {
  items: readonly DisbursingAccountantBreakdownItem[];
}) {
  if (items.length === 0) {
    return (
      <p className="text-xs text-muted">
        Không có dự án phát sinh đợt chi lương trong kỳ này.
      </p>
    );
  }
  return (
    <DataTableContainer>
      <table className="w-full min-w-[720px] text-left text-xs">
        <thead>
          <tr className="border-b border-border text-[11px] uppercase tracking-wider text-muted">
            <th className="px-2.5 py-2">Dự án</th>
            <th className="px-2.5 py-2">Hạn thanh toán</th>
            <th className="px-2.5 py-2">Thực tế chi lương</th>
            <th className="px-2.5 py-2">Trạng thái</th>
            <th className="px-2.5 py-2">UNC chi lương (tham khảo)</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border/60">
          {items.map((p) => {
            const payMeta = accountingKpiMilestoneBadgeMeta(p.payout_status);
            return (
              <tr key={p.project_id}>
                <td className="px-2.5 py-2">
                  <div className="font-semibold text-[var(--navy)]">{p.project_name}</div>
                  <div className="font-mono text-[11px] text-muted">{p.project_id}</div>
                </td>
                <td className="px-2.5 py-2 font-mono text-muted">
                  {p.payout_due_date ? formatVnDate(p.payout_due_date) : "—"}
                </td>
                <td className="px-2.5 py-2 font-mono">
                  {p.payroll_paid_at ? formatVnDateTime(p.payroll_paid_at) : "—"}
                </td>
                <td className="px-2.5 py-2">
                  <StatusBadge tone={payMeta.tone} dot>
                    {payMeta.label}
                  </StatusBadge>
                </td>
                <td className="px-2.5 py-2">
                  <StatusBadge tone={p.has_payment_evidence ? "success" : "neutral"}>
                    {p.has_payment_evidence ? "Đã đính kèm UNC" : "Chưa đính kèm"}
                  </StatusBadge>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </DataTableContainer>
  );
}

export function AccountingKpiWorkspace({
  initialResult,
  initialRoleFilter = "ALL",
  initialExpandedSnapshotId = null,
}: {
  initialResult: AccountingKpiListResult;
  initialRoleFilter?: AccountingKpiRoleFilter;
  initialExpandedSnapshotId?: string | null;
}) {
  const notify = useNotify();
  const [result, setResult] = useState<AccountingKpiListResult>(initialResult);
  const [periodCode, setPeriodCode] = useState<string>(initialResult.period_code);
  const [roleFilter, setRoleFilter] =
    useState<AccountingKpiRoleFilter>(initialRoleFilter);
  const [loading, setLoading] = useState<boolean>(false);
  const [recomputing, setRecomputing] = useState<boolean>(false);
  const [lockBusy, setLockBusy] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(
    initialExpandedSnapshotId,
  );

  // Lock/Unlock dialog
  const [lockDialogOpen, setLockDialogOpen] = useState<boolean>(false);
  const [lockReason, setLockReason] = useState<string>("");

  const { access } = result;
  const summary = useMemo(
    () => summarizeAccountingKpiSnapshots(result.snapshots),
    [result.snapshots],
  );
  const exportUrl = useMemo(
    () => buildAccountingKpiExportUrl(periodCode, roleFilter),
    [periodCode, roleFilter],
  );

  const loadSnapshots = useCallback(
    async (nextPeriod: string, nextRole: AccountingKpiRoleFilter) => {
      if (!nextPeriod) return;
      setLoading(true);
      setErrorMsg(null);
      try {
        const res = await fetch(buildAccountingKpiListUrl(nextPeriod, nextRole), {
          method: "GET",
          credentials: "same-origin",
          cache: "no-store",
        });
        const json = (await res.json().catch(() => null)) as {
          ok?: boolean;
          data?: AccountingKpiListResult;
          message?: string;
        } | null;
        if (!res.ok || !json?.ok || !json.data) {
          setErrorMsg(json?.message ?? "Không tải được bảng điểm KPI Phòng Kế toán.");
          return;
        }
        setResult(json.data);
      } catch {
        setErrorMsg("Mất kết nối máy chủ khi tải dữ liệu KPI Phòng Kế toán.");
      } finally {
        setLoading(false);
      }
    },
    [],
  );

  const handleRecompute = async () => {
    if (!access.can_compute || recomputing) return;
    setRecomputing(true);
    setErrorMsg(null);
    try {
      const res = await fetch("/api/finance/accounting-kpi/recompute", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify({ period_code: periodCode, force_recompute: true }),
      });
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        data?: AccountingKpiComputeResult;
        message?: string;
      } | null;
      if (!res.ok || !json?.ok) {
        setErrorMsg(json?.message ?? "Không tính lại được KPI Phòng Kế toán.");
        return;
      }
      notify.success({
        title: `Đã tính lại KPI Phòng Kế toán kỳ ${periodCode}`,
        description: `Cập nhật ${json.data?.snapshot_count ?? 0} bản ghi bảng điểm.`,
      });
      await loadSnapshots(periodCode, roleFilter);
    } catch {
      setErrorMsg("Mất kết nối máy chủ khi tính lại KPI.");
    } finally {
      setRecomputing(false);
    }
  };

  const handleLockSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!access.can_lock || lockBusy) return;
    const trimmed = lockReason.trim();
    if (trimmed.length < 2) {
      setErrorMsg("Vui lòng nhập lý do khóa/mở khóa kỳ KPI (tối thiểu 2 ký tự).");
      return;
    }
    const targetLocked = !result.is_locked;
    setLockBusy(true);
    setErrorMsg(null);
    try {
      const res = await fetch("/api/finance/accounting-kpi/lock", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify({
          period_code: periodCode,
          locked: targetLocked,
          reason: trimmed,
        }),
      });
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        data?: AccountingKpiLockResult;
        message?: string;
      } | null;
      if (!res.ok || !json?.ok) {
        setErrorMsg(json?.message ?? "Không cập nhật được trạng thái khóa kỳ KPI.");
        return;
      }
      setLockDialogOpen(false);
      setLockReason("");
      notify.success({
        title: targetLocked
          ? `Đã khóa bảng điểm KPI kỳ ${periodCode}`
          : `Đã mở khóa bảng điểm KPI kỳ ${periodCode}`,
      });
      await loadSnapshots(periodCode, roleFilter);
    } catch {
      setErrorMsg("Mất kết nối máy chủ khi cập nhật khóa kỳ KPI.");
    } finally {
      setLockBusy(false);
    }
  };

  const lockSample = result.snapshots.find((s) => s.is_locked) ?? null;

  return (
    <PageShell dataTestId="accounting-kpi-workspace">
      <PageHeader
        title="KPI Phòng Kế toán (Định lượng BI)"
        badge={
          <div className="flex flex-wrap items-center gap-1.5">
            <StatusBadge
              tone={access.view_scope === "ALL" ? "primary" : "info"}
              dataTestId="akpi-scope-badge"
            >
              {access.view_scope === "ALL" ? "Toàn phòng Kế toán" : "KPI cá nhân"}
            </StatusBadge>
            {result.is_locked ? (
              <StatusBadge tone="success" dot dataTestId="akpi-locked-badge">
                Đã khóa kỳ
              </StatusBadge>
            ) : result.has_stale_snapshots ? (
              <StatusBadge tone="warning" dot dataTestId="akpi-stale-badge">
                Cần tính lại (Stale)
              </StatusBadge>
            ) : null}
          </div>
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Link
              href="/finance/workday-payroll"
              className={buttonClasses({ variant: "outline", size: "sm" })}
            >
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Bảng công &amp; Lương</span>
            </Link>

            <a
              href={exportUrl}
              download
              data-testid="akpi-export-btn"
              className={buttonClasses({ variant: "outline", size: "sm" })}
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Xuất Excel KPI tháng</span>
            </a>

            {access.can_compute ? (
              <Button
                type="button"
                variant="primary"
                size="sm"
                loading={recomputing}
                disabled={result.is_locked}
                data-testid="akpi-recompute-btn"
                onClick={() => void handleRecompute()}
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Tính lại KPI</span>
              </Button>
            ) : null}

            {access.can_lock ? (
              <Button
                type="button"
                variant={result.is_locked ? "secondary" : "soft"}
                size="sm"
                disabled={result.snapshots.length === 0}
                data-testid="akpi-lock-btn"
                onClick={() => {
                  setLockReason("");
                  setErrorMsg(null);
                  setLockDialogOpen(true);
                }}
              >
                {result.is_locked ? (
                  <>
                    <Unlock className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Mở khóa kỳ</span>
                  </>
                ) : (
                  <>
                    <Lock className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Khóa kỳ KPI</span>
                  </>
                )}
              </Button>
            ) : null}
          </div>
        }
      />

      {/* Filter Bar */}
      <FilterToolbar>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-[14rem_18rem_auto] lg:items-end">
          <div className="flex flex-col gap-1">
            <label htmlFor="akpi-period" className="text-xs font-semibold text-muted">
              Tháng đánh giá (YYYY-MM)
            </label>
            <input
              id="akpi-period"
              data-testid="akpi-period-input"
              type="month"
              className="h-10 rounded-xl border border-border bg-surface px-3 text-sm font-medium text-foreground"
              value={periodCode}
              onChange={(e) => {
                const next = e.target.value;
                setPeriodCode(next);
                setExpandedId(null);
                if (/^\d{4}-(0[1-9]|1[0-2])$/.test(next)) {
                  void loadSnapshots(next, roleFilter);
                }
              }}
            />
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor="akpi-role" className="text-xs font-semibold text-muted">
              Vai trò Kế toán
            </label>
            <select
              id="akpi-role"
              data-testid="akpi-role-select"
              className="h-10 rounded-xl border border-border bg-surface px-3 text-sm font-medium text-foreground"
              value={roleFilter}
              onChange={(e) => {
                const next = e.target.value as AccountingKpiRoleFilter;
                setRoleFilter(next);
                setExpandedId(null);
                void loadSnapshots(periodCode, next);
              }}
            >
              <option value="ALL">Tất cả vai trò</option>
              <option value="PROJECT_ACCOUNTANT">Kế toán dự án (Công–Lương)</option>
              <option value="DISBURSING_ACCOUNTANT">Kế toán chi tiền / Tổng hợp</option>
            </select>
          </div>

          <div className="flex items-center justify-end">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              loading={loading}
              onClick={() => void loadSnapshots(periodCode, roleFilter)}
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Làm mới</span>
            </Button>
          </div>
        </div>
      </FilterToolbar>

      {/* Banners */}
      {result.has_stale_snapshots && !result.is_locked ? (
        <StatusBanner
          tone="warning"
          title="Dữ liệu KPI đã cũ (Stale)"
          dataTestId="akpi-stale-banner"
        >
          <p className="text-xs">
            Có cập nhật mới về bảng công, phiếu lương, ứng lương hoặc công nợ kể từ lần tính
            gần nhất.
            {access.can_compute
              ? " Nhấn “Tính lại KPI” để đồng bộ bảng điểm mới nhất."
              : " Vui lòng chờ BGĐ / Kế toán trưởng tính lại kỳ này."}
          </p>
        </StatusBanner>
      ) : null}

      {result.is_locked ? (
        <StatusBanner
          tone="success"
          title={`Kỳ KPI ${result.period_code} đã được khóa chốt điểm`}
          dataTestId="akpi-locked-banner"
        >
          <p className="text-xs">
            {lockSample?.locked_by_name ? `Người khóa: ${lockSample.locked_by_name}` : "Đã khóa"}
            {lockSample?.locked_at ? ` · Lúc ${formatVnDateTime(lockSample.locked_at)}` : ""}
            {lockSample?.lock_reason ? ` · Lý do: ${lockSample.lock_reason}` : ""}
          </p>
        </StatusBanner>
      ) : null}

      <StatusBanner
        tone="info"
        title="Quy tắc chấm điểm định lượng tự động từ BI (Thang 100 điểm)"
        dataTestId="akpi-scoring-policy-banner"
      >
        <p className="text-xs">
          Kế toán dự án: 5 chỉ tiêu (Chốt công 25đ · Check công/Khiếu nại 20đ · Phát hành lương
          25đ · Chính xác &amp; Đối khớp ứng 15đ · Duyệt ứng &amp; Vendor 15đ). Kế toán chi tiền:
          3 chỉ tiêu (Chi lương dự án 40đ · Giải ngân ứng lương đúng hạn SLA ≤ 24h 35đ —{" "}
          <strong>không trừ điểm ảnh bill ứng lương tùy chọn</strong> · Công nợ Vendor/Thuế &amp;
          phiếu chi 25đ).
        </p>
      </StatusBanner>

      {errorMsg ? (
        <StatusBanner tone="error" role="alert">
          <p className="text-xs">{errorMsg}</p>
        </StatusBanner>
      ) : null}

      {/* Summary KPI Cards */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-2xl border border-border bg-surface p-4">
          <div className="text-xs font-medium text-muted">Nhân sự được chấm</div>
          <div className="mt-1 font-mono text-2xl font-bold text-[var(--navy)] tabular-nums">
            {summary.totalCount}
          </div>
          <div className="mt-0.5 text-[11px] text-muted">
            KT Dự án: {summary.projectAccountantCount} · KT Chi tiền:{" "}
            {summary.disbursingAccountantCount}
          </div>
        </div>
        <div className="rounded-2xl border border-border bg-surface p-4">
          <div className="text-xs font-medium text-muted">Điểm trung bình kỳ</div>
          <div className="mt-1 font-mono text-2xl font-bold text-[var(--navy)] tabular-nums">
            {formatKpiScore(summary.avgScore)} / 100
          </div>
          <div className="mt-0.5 text-[11px] text-muted">
            Khoảng ngày: {formatVnDate(result.start_date)} → {formatVnDate(result.end_date)}
          </div>
        </div>
        <div className="rounded-2xl border border-border bg-surface p-4">
          <div className="text-xs font-medium text-muted">Trạng thái đồng bộ</div>
          <div className="mt-1 font-mono text-2xl font-bold text-[var(--navy)] tabular-nums">
            {summary.staleCount === 0 ? "Mới nhất" : `${summary.staleCount} Stale`}
          </div>
          <div className="mt-0.5 text-[11px] text-muted">
            Tự đối chiếu nguồn dữ liệu thực tế BI
          </div>
        </div>
        <div className="rounded-2xl border border-border bg-surface p-4">
          <div className="text-xs font-medium text-muted">Chốt khóa kỳ</div>
          <div className="mt-1 text-2xl font-bold text-[var(--navy)]">
            {result.is_locked ? "Đã khóa" : "Đang mở"}
          </div>
          <div className="mt-0.5 text-[11px] text-muted">
            {result.is_locked
              ? "Không thay đổi điểm khi dữ liệu mới phát sinh"
              : "Có thể tính lại trước khi chốt thưởng"}
          </div>
        </div>
      </div>

      {/* Main Scoreboard Table */}
      <section className="rounded-2xl border border-border bg-surface p-4 sm:p-5">
        {loading ? (
          <p className="py-6 text-center text-sm text-muted">
            Đang tải bảng điểm KPI Phòng Kế toán...
          </p>
        ) : result.snapshots.length === 0 ? (
          <EmptyState
            title={`Chưa có bảng điểm KPI cho kỳ ${periodCode}`}
            description={
              access.can_compute
                ? "Nhấn nút “Tính lại KPI” ở góc trên để tổng hợp điểm định lượng từ dữ liệu BI."
                : "Bảng điểm kỳ này chưa được BGĐ / Kế toán trưởng tổng hợp."
            }
          />
        ) : (
          <DataTableContainer>
            <table
              className="w-full min-w-[960px] text-left text-xs"
              data-testid="akpi-scoreboard-table"
            >
              <thead>
                <tr className="border-b border-border text-[11px] uppercase tracking-wider text-muted">
                  <th className="px-3 py-2.5">Kế toán</th>
                  <th className="px-3 py-2.5">Vai trò</th>
                  <th className="px-3 py-2.5 text-right">Điểm tổng</th>
                  <th className="px-3 py-2.5">Xếp loại</th>
                  <th className="px-3 py-2.5">Trạng thái</th>
                  <th className="px-3 py-2.5">Tính gần nhất</th>
                  <th className="px-3 py-2.5 text-right">Đối chiếu dự án</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/70">
                {result.snapshots.map((snap: AccountingKpiSnapshot) => {
                  const isExpanded = expandedId === snap.snapshot_id;
                  const scoreTone = accountingKpiScoreTone(snap.total_score);
                  const metrics = extractSnapshotMetricRows(snap);
                  return (
                    <Fragment key={snap.snapshot_id}>
                      <tr data-testid={`akpi-row-${snap.snapshot_id}`}>
                        <td className="px-3 py-3">
                          <div className="font-semibold text-[var(--navy)]">
                            {snap.accountant_name || snap.accountant_app_user_id}
                          </div>
                          {snap.employee_code ? (
                            <div className="font-mono text-[11px] text-muted">
                              {snap.employee_code}
                            </div>
                          ) : null}
                        </td>
                        <td className="px-3 py-3">
                          <StatusBadge
                            tone={
                              snap.role_kind === "PROJECT_ACCOUNTANT" ? "info" : "primary"
                            }
                          >
                            {accountingKpiRoleLabel(snap.role_kind)}
                          </StatusBadge>
                        </td>
                        <td className="px-3 py-3 text-right font-mono text-sm font-bold tabular-nums text-[var(--navy)]">
                          {formatKpiScore(snap.total_score)} / 100
                        </td>
                        <td className="px-3 py-3">
                          <StatusBadge tone={scoreTone}>
                            {accountingKpiGradeLabel(snap.total_score)}
                          </StatusBadge>
                        </td>
                        <td className="px-3 py-3">
                          {snap.is_locked ? (
                            <StatusBadge tone="success" dot>
                              Đã khóa
                            </StatusBadge>
                          ) : snap.is_stale ? (
                            <StatusBadge tone="warning" dot>
                              Stale (cần tính lại)
                            </StatusBadge>
                          ) : (
                            <StatusBadge tone="success" dot>
                              Mới nhất
                            </StatusBadge>
                          )}
                        </td>
                        <td className="px-3 py-3 font-mono text-[11px] text-muted">
                          {formatVnDateTime(snap.computed_at)}
                        </td>
                        <td className="px-3 py-3 text-right">
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            aria-expanded={isExpanded}
                            data-testid={`akpi-drilldown-btn-${snap.snapshot_id}`}
                            onClick={() =>
                              setExpandedId(isExpanded ? null : snap.snapshot_id)
                            }
                          >
                            {isExpanded ? (
                              <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                            ) : (
                              <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                            )}
                            <span>
                              Chi tiết ({snap.project_breakdown_json.length} dự án)
                            </span>
                          </Button>
                        </td>
                      </tr>

                      {isExpanded ? (
                        <tr
                          key={`${snap.snapshot_id}-detail`}
                          data-testid={`akpi-drilldown-panel-${snap.snapshot_id}`}
                          className="bg-surface-muted/40"
                        >
                          <td colSpan={7} className="px-4 py-4 space-y-4">
                            <div className="space-y-2">
                              <h3 className="text-xs font-bold uppercase tracking-wide text-[var(--navy)]">
                                Chi tiết các nhóm chỉ tiêu (Tổng{" "}
                                {formatKpiScore(snap.total_score)}/100 điểm)
                              </h3>
                              <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2 lg:grid-cols-3">
                                {metrics.map((m) => (
                                  <div
                                    key={m.key}
                                    data-testid={`akpi-metric-${snap.snapshot_id}-${m.key}`}
                                    className="rounded-xl border border-border bg-surface p-3 space-y-1"
                                  >
                                    <div className="flex items-start justify-between gap-2">
                                      <span className="font-semibold text-[var(--navy)]">
                                        {m.label}
                                      </span>
                                      <span className="shrink-0 font-mono font-bold text-primary tabular-nums">
                                        {formatKpiScore(m.score)}/{m.weight}
                                      </span>
                                    </div>
                                    <p className="text-[11px] text-foreground">{m.summary}</p>
                                    {m.note ? (
                                      <p className="text-[11px] text-muted">{m.note}</p>
                                    ) : null}
                                  </div>
                                ))}
                              </div>
                            </div>

                            <div className="space-y-2">
                              <h3 className="text-xs font-bold uppercase tracking-wide text-[var(--navy)]">
                                Đối chiếu từng Dự án Đạt / Trễ hạn
                              </h3>
                              {isProjectAccountantBreakdown(
                                snap.role_kind,
                                snap.project_breakdown_json,
                              ) ? (
                                <ProjectAccountantDrilldown
                                  items={snap.project_breakdown_json}
                                />
                              ) : (
                                <DisbursingAccountantDrilldown
                                  items={
                                    snap.project_breakdown_json as readonly DisbursingAccountantBreakdownItem[]
                                  }
                                />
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

      {/* Lock / Unlock Dialog */}
      <FormDialog
        open={lockDialogOpen}
        onOpenChange={(next) => {
          if (!lockBusy) setLockDialogOpen(next);
        }}
        closeDisabled={lockBusy}
        dataTestId="akpi-lock-dialog"
        title={
          result.is_locked
            ? `Mở khóa kỳ KPI ${periodCode}`
            : `Khóa chốt điểm KPI kỳ ${periodCode}`
        }
        description={
          result.is_locked
            ? "Mở khóa cho phép tính lại bảng điểm KPI nếu có điều chỉnh số liệu bổ sung."
            : "Sau khi khóa, bảng điểm KPI của kỳ này sẽ được cố định phục vụ báo cáo BGĐ & tính thưởng."
        }
      >
        <form onSubmit={handleLockSubmit} className="space-y-3.5">
          <label className="flex flex-col gap-1 text-xs sm:text-sm">
            <span className="font-semibold text-[var(--navy)]">
              Lý do {result.is_locked ? "mở khóa" : "khóa kỳ"} *
            </span>
            <textarea
              rows={3}
              required
              minLength={2}
              maxLength={500}
              className="w-full rounded-xl border border-border bg-surface p-3 text-sm"
              placeholder={
                result.is_locked
                  ? "VD: Điều chỉnh bổ sung chứng từ đối soát dự án Alpha..."
                  : "VD: BGĐ đã duyệt chốt bảng điểm KPI Phòng Kế toán tháng này..."
              }
              value={lockReason}
              disabled={lockBusy}
              onChange={(e) => setLockReason(e.target.value)}
            />
          </label>
          <div className="flex justify-end gap-2 border-t border-border pt-3">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={lockBusy}
              onClick={() => setLockDialogOpen(false)}
            >
              Hủy
            </Button>
            <Button
              type="submit"
              variant="primary"
              size="sm"
              loading={lockBusy}
              data-testid="akpi-lock-submit-btn"
            >
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{result.is_locked ? "Xác nhận mở khóa" : "Xác nhận khóa kỳ"}</span>
            </Button>
          </div>
        </form>
      </FormDialog>
    </PageShell>
  );
}
