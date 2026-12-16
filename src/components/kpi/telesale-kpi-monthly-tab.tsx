"use client";

import { useState } from "react";
import {
  AlertTriangle,
  CalendarCheck,
  CheckCircle2,
  Clock,
  Lock,
  ShieldCheck,
  Sparkles,
  Unlock,
  Users,
  Wallet,
} from "lucide-react";

import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { FormDialog } from "@/components/ui/form-dialog";
import { useNotify } from "@/components/ui/notify-provider";
import {
  computeNextTierProgress,
  formatKpiPercent,
  formatKpiScore,
  formatKpiVnd,
  getLaborSourceMeta,
  getMilestoneMeta,
  getSnapshotStatusMeta,
  getWorkKpiGradeMeta,
  getWorkerHealthMeta,
  resolveTelesaleKpiErrorMessage,
  toNumber,
  type TelesaleKpiAccess,
  type TelesaleKpiDailyDetailPayload,
  type TelesaleKpiDailySnapshot,
  type TelesaleKpiMonthlySnapshot,
  type TelesaleKpiPolicy,
} from "@/lib/kpi/telesale-kpi-types";
import { formatVnDate } from "@/lib/vn-date-format";
import { cn } from "@/lib/utils";

type ApiEnvelope<T> = {
  ok?: boolean;
  data?: T;
  code?: string;
  error?: string;
};

function CriterionBar({
  index,
  title,
  score,
  maxScore,
  detail,
}: {
  index: number;
  title: string;
  score: number;
  maxScore: number;
  detail: string;
}) {
  const safeMax = Math.max(1, maxScore);
  const pct = Math.min(100, Math.max(0, Math.round((score / safeMax) * 100)));
  return (
    <div className="space-y-1.5 rounded-xl border border-border/70 bg-surface-muted/30 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <span className="text-xs font-semibold text-[var(--navy)]">
            {index}. {title}
          </span>
          <p className="text-[11px] text-muted">{detail}</p>
        </div>
        <span className="shrink-0 text-sm font-bold tabular-nums text-[var(--navy)]">
          {formatKpiScore(score)}{" "}
          <span className="text-xs font-normal text-muted">/ {formatKpiScore(maxScore)}đ</span>
        </span>
      </div>
      <div
        role="progressbar"
        aria-label={title}
        aria-valuemin={0}
        aria-valuemax={safeMax}
        aria-valuenow={Math.round(score * 100) / 100}
        className="h-2 w-full overflow-hidden rounded-full bg-border/60"
      >
        <div
          className={cn(
            "h-full rounded-full transition-[width] duration-300",
            pct >= 85
              ? "bg-emerald-500"
              : pct >= 60
                ? "bg-sky-500"
                : pct >= 40
                  ? "bg-amber-500"
                  : "bg-rose-500",
          )}
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
}

export function TelesaleKpiMonthlyTab({
  access,
  policy,
  snapshots,
  dailySnapshots,
  selectedUserId,
  onSelectUserId,
  onReload,
}: {
  access: TelesaleKpiAccess;
  policy: TelesaleKpiPolicy;
  snapshots: TelesaleKpiMonthlySnapshot[];
  dailySnapshots: TelesaleKpiDailySnapshot[];
  selectedUserId: string;
  onSelectUserId: (userId: string) => void;
  onReload: () => Promise<void>;
}) {
  const notify = useNotify();
  const [statusBusy, setStatusBusy] = useState<string | null>(null);
  const [dailyModalOpen, setDailyModalOpen] = useState(false);
  const [dailyLoading, setDailyLoading] = useState(false);
  const [dailyDetail, setDailyDetail] = useState<TelesaleKpiDailyDetailPayload | null>(null);

  const selectedSnapshot =
    snapshots.find((s) => s.app_user_id === selectedUserId) ?? snapshots[0] ?? null;

  const selectedDailyRows = selectedSnapshot
    ? dailySnapshots.filter((d) => d.app_user_id === selectedSnapshot.app_user_id)
    : [];

  const handleTransitionStatus = async (
    snap: TelesaleKpiMonthlySnapshot,
    nextStatus: "OPEN" | "LOCKED" | "APPROVED",
  ) => {
    setStatusBusy(nextStatus);
    try {
      const response = await fetch("/api/kpi/telesale/status", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify({
          target_app_user_id: snap.app_user_id,
          period_month: snap.period_month,
          next_status: nextStatus,
        }),
      });
      const json = (await response.json().catch(() => null)) as ApiEnvelope<unknown> | null;
      if (!response.ok || !json?.ok) {
        notify.error({
          title: "Chưa cập nhật được trạng thái kỳ KPI",
          description: resolveTelesaleKpiErrorMessage(json?.code ?? json?.error),
        });
        return;
      }
      const actionLabel =
        nextStatus === "LOCKED"
          ? "Đã chốt kỳ KPI tháng"
          : nextStatus === "APPROVED"
            ? "Đã phê duyệt chính thức kỳ KPI"
            : "Đã mở khóa kỳ KPI để tính lại";
      notify.success({ title: actionLabel });
      await onReload();
    } catch {
      notify.error({ title: "Lỗi kết nối máy chủ" });
    } finally {
      setStatusBusy(null);
    }
  };

  const handleOpenDailyDrilldown = async (day: TelesaleKpiDailySnapshot) => {
    setDailyModalOpen(true);
    setDailyLoading(true);
    setDailyDetail(null);
    try {
      const qs = new URLSearchParams({
        business_date: day.business_date,
        target_app_user_id: day.app_user_id,
      });
      const res = await fetch(`/api/kpi/telesale/daily?${qs.toString()}`, {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
      });
      const json = (await res.json().catch(() => null)) as ApiEnvelope<TelesaleKpiDailyDetailPayload> | null;
      if (res.ok && json?.ok && json.data) {
        setDailyDetail(json.data);
      } else {
        notify.error({
          title: "Không tải được chi tiết ngày",
          description: resolveTelesaleKpiErrorMessage(json?.code ?? json?.error),
        });
      }
    } catch {
      notify.error({ title: "Lỗi kết nối máy chủ" });
    } finally {
      setDailyLoading(false);
    }
  };

  if (snapshots.length === 0) {
    return (
      <section
        data-testid="kpi-monthly-empty"
        className="rounded-2xl border border-border bg-surface p-8 text-center space-y-2"
      >
        <p className="text-sm font-semibold text-[var(--navy)]">
          Chưa có bảng điểm KPI Telesale nào cho tháng này
        </p>
        <p className="text-xs text-muted">
          Hãy kiểm tra danh sách nhân sự được bật cờ Telesale trong CRM hoặc bấm &quot;Tính lại KPI&quot;.
        </p>
      </section>
    );
  }

  const gradeMeta = selectedSnapshot
    ? getWorkKpiGradeMeta(selectedSnapshot.work_kpi_grade, selectedSnapshot.work_kpi_grade_label)
    : null;
  const statusMeta = selectedSnapshot ? getSnapshotStatusMeta(selectedSnapshot.status) : null;
  const sourceMeta = selectedSnapshot
    ? getLaborSourceMeta(selectedSnapshot.labor_kpi_source)
    : null;
  const nextTier = selectedSnapshot ? computeNextTierProgress(selectedSnapshot) : null;
  const weights = policy.weights_json;

  return (
    <div className="space-y-5">
      {/* Manager Team Comparison Table */}
      {access.can_view_all && snapshots.length > 0 ? (
        <section className="rounded-2xl border border-border bg-surface overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3">
            <div>
              <h2 className="text-sm font-semibold text-[var(--navy)]">
                So sánh đội ngũ Telesale trong tháng ({snapshots.length} nhân sự)
              </h2>
              <p className="text-xs text-muted">
                Nhấn chọn từng dòng để xem chi tiết 6 tiêu chí, bảng công ngày và thu nhập dự tính.
              </p>
            </div>
          </div>
          <div
            tabIndex={0}
            role="region"
            aria-label="Bảng so sánh KPI đội ngũ Telesale"
            className="overflow-x-auto"
          >
            <table className="w-full border-collapse text-left text-xs">
              <thead className="sticky top-0 bg-surface-muted/80 text-[11px] font-semibold uppercase tracking-wide text-muted">
                <tr className="border-b border-border">
                  <th scope="col" className="px-3.5 py-2.5">Nhân sự</th>
                  <th scope="col" className="px-3 py-2.5 text-right">Điểm KPI CV</th>
                  <th scope="col" className="px-3 py-2.5">Xếp loại</th>
                  <th scope="col" className="px-3 py-2.5 text-right">Lead XL / Gán</th>
                  <th scope="col" className="px-3 py-2.5 text-right">Tỷ lệ CĐ</th>
                  <th scope="col" className="px-3 py-2.5 text-right">LĐ đạt KPI</th>
                  <th scope="col" className="px-3 py-2.5 text-right">Hoa hồng LĐ</th>
                  <th scope="col" className="px-3 py-2.5 text-right">Tổng thu nhập</th>
                  <th scope="col" className="px-3 py-2.5">Trạng thái</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/70">
                {snapshots.map((snap) => {
                  const isSelected = selectedSnapshot?.app_user_id === snap.app_user_id;
                  const g = getWorkKpiGradeMeta(snap.work_kpi_grade, snap.work_kpi_grade_label);
                  const st = getSnapshotStatusMeta(snap.status);
                  return (
                    <tr
                      key={snap.snapshot_id}
                      onClick={() => onSelectUserId(snap.app_user_id)}
                      className={cn(
                        "cursor-pointer transition-colors hover:bg-surface-muted/60",
                        isSelected && "bg-primary/5",
                      )}
                    >
                      <th scope="row" className="px-3.5 py-2.5 font-semibold text-[var(--navy)]">
                        <div className="flex items-center gap-2">
                          <span>{snap.display_name || snap.app_user_id}</span>
                          {snap.employee_code ? (
                            <span className="rounded bg-surface-muted px-1.5 py-0.5 text-[10px] font-normal text-muted">
                              {snap.employee_code}
                            </span>
                          ) : null}
                        </div>
                      </th>
                      <td className="px-3 py-2.5 text-right font-bold tabular-nums text-[var(--navy)]">
                        {formatKpiScore(snap.final_work_kpi_score)}đ
                      </td>
                      <td className="px-3 py-2.5">
                        <StatusBadge tone={g.tone}>{g.label}</StatusBadge>
                      </td>
                      <td className="px-3 py-2.5 text-right tabular-nums">
                        {snap.month_handled_leads}/{snap.month_assigned_leads}
                      </td>
                      <td className="px-3 py-2.5 text-right tabular-nums">
                        {formatKpiPercent(snap.month_conversion_rate)}
                      </td>
                      <td className="px-3 py-2.5 text-right font-semibold tabular-nums">
                        {snap.effective_eligible_workers} LĐ
                      </td>
                      <td className="px-3 py-2.5 text-right tabular-nums">
                        {formatKpiVnd(snap.labor_commission_bonus_vnd)}
                      </td>
                      <td className="px-3 py-2.5 text-right font-bold tabular-nums text-[var(--navy)]">
                        {formatKpiVnd(snap.total_estimated_income_vnd)}
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="flex flex-wrap items-center gap-1">
                          <StatusBadge tone={st.tone}>{st.label}</StatusBadge>
                          {snap.bonus_forfeited ? (
                            <StatusBadge tone="danger">Cắt thưởng</StatusBadge>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      {selectedSnapshot && gradeMeta && statusMeta && sourceMeta && nextTier ? (
        <>
          {/* Selected Employee Header & Status Actions */}
          <section className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border bg-surface p-4">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-base font-bold text-[var(--navy)]">
                  {selectedSnapshot.display_name || "Nhân sự Telesale"}
                </h2>
                {selectedSnapshot.employee_code ? (
                  <StatusBadge tone="neutral">{selectedSnapshot.employee_code}</StatusBadge>
                ) : null}
                <StatusBadge tone={statusMeta.tone}>{statusMeta.label}</StatusBadge>
                <StatusBadge tone={sourceMeta.tone}>{sourceMeta.shortLabel}</StatusBadge>
              </div>
              <p className="text-xs text-muted">
                Bậc LCB hiện tại: <strong>Bậc {selectedSnapshot.salary_level}</strong> (
                {formatKpiVnd(selectedSnapshot.base_salary_full_vnd)}/tháng) · Ngày công:{" "}
                <strong>{selectedSnapshot.actual_workdays}</strong> ngày +{" "}
                <strong>{selectedSnapshot.paid_leave_days}</strong> ngày phép hưởng lương
              </p>
            </div>

            {access.can_manage_kpi ? (
              <div className="flex flex-wrap items-center gap-2">
                {selectedSnapshot.status === "OPEN" ? (
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    loading={statusBusy === "LOCKED"}
                    disabled={statusBusy !== null}
                    onClick={() => void handleTransitionStatus(selectedSnapshot, "LOCKED")}
                  >
                    <Lock className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Chốt kỳ tháng</span>
                  </Button>
                ) : null}
                {selectedSnapshot.status === "LOCKED" && access.can_admin_policy ? (
                  <>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      loading={statusBusy === "OPEN"}
                      disabled={statusBusy !== null}
                      onClick={() => void handleTransitionStatus(selectedSnapshot, "OPEN")}
                    >
                      <Unlock className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Mở lại kỳ</span>
                    </Button>
                    <Button
                      type="button"
                      variant="primary"
                      size="sm"
                      loading={statusBusy === "APPROVED"}
                      disabled={statusBusy !== null}
                      onClick={() => void handleTransitionStatus(selectedSnapshot, "APPROVED")}
                    >
                      <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Phê duyệt chính thức</span>
                    </Button>
                  </>
                ) : null}
              </div>
            ) : null}
          </section>

          {selectedSnapshot.bonus_forfeited ? (
            <div
              role="alert"
              className="flex items-start gap-2.5 rounded-2xl border border-rose-500/40 bg-rose-500/10 p-4 text-xs text-rose-900 dark:text-rose-200"
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <div className="space-y-0.5">
                <p className="font-semibold">
                  Kỳ này đang áp dụng quyết định cắt thưởng vi phạm nghiêm trọng (Điều khoản a/b/c/d)
                </p>
                <p>
                  Toàn bộ thưởng KPI công việc, hoa hồng KPI LĐ và thưởng nóng ngày trong kỳ được đặt về 0 ₫. Xem chi tiết biên bản tại tab &quot;Điều chỉnh &amp; Kỷ luật&quot;.
                </p>
              </div>
            </div>
          ) : null}

          {/* 4 Hero Summary Cards */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <article className="rounded-2xl border border-border bg-surface p-4 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-muted">Điểm KPI Công việc</span>
                <Sparkles className="h-4 w-4 text-primary" aria-hidden="true" />
              </div>
              <div className="flex items-baseline gap-2">
                <span className="text-2xl font-bold tabular-nums text-[var(--navy)]">
                  {formatKpiScore(selectedSnapshot.final_work_kpi_score)}
                </span>
                <span className="text-xs text-muted">/ 100đ</span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <StatusBadge tone={gradeMeta.tone}>{gradeMeta.label}</StatusBadge>
                <StatusBadge tone={selectedSnapshot.can_raise_salary ? "success" : "warning"}>
                  {selectedSnapshot.can_raise_salary ? "Đủ ĐK tăng LCB" : "Chưa đủ 85đ tăng LCB"}
                </StatusBadge>
              </div>
            </article>

            <article className="rounded-2xl border border-border bg-surface p-4 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-muted">LĐ đạt công KPI (≥{policy.default_min_workdays_for_kpi} công)</span>
                <Users className="h-4 w-4 text-sky-600" aria-hidden="true" />
              </div>
              <div className="flex items-baseline gap-2">
                <span className="text-2xl font-bold tabular-nums text-[var(--navy)]">
                  {selectedSnapshot.effective_eligible_workers}
                </span>
                <span className="text-xs text-muted">
                  LĐ · Mốc {selectedSnapshot.labor_commission_tier} (
                  {formatKpiVnd(selectedSnapshot.labor_commission_rate_vnd)}/LĐ)
                </span>
              </div>
              <div className="space-y-1">
                <div
                  role="progressbar"
                  aria-label="Tiến độ lên mốc hoa hồng tiếp theo"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={nextTier.progressPercent}
                  className="h-1.5 w-full overflow-hidden rounded-full bg-border/60"
                >
                  <div
                    className="h-full rounded-full bg-primary transition-[width] duration-300"
                    style={{ width: `${nextTier.progressPercent}%` }}
                  />
                </div>
                <p className="text-[11px] text-muted">{nextTier.message}</p>
              </div>
            </article>

            <article className="rounded-2xl border border-border bg-surface p-4 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-muted">Tổng thưởng tháng</span>
                <CheckCircle2 className="h-4 w-4 text-emerald-600" aria-hidden="true" />
              </div>
              <div className="text-2xl font-bold tabular-nums text-[var(--navy)]">
                {formatKpiVnd(selectedSnapshot.total_bonus_vnd)}
              </div>
              <p className="text-[11px] text-muted tabular-nums">
                HH LĐ: {formatKpiVnd(selectedSnapshot.labor_commission_bonus_vnd)} · KPI CV:{" "}
                {formatKpiVnd(selectedSnapshot.work_kpi_monthly_bonus_vnd)} · Nóng ngày:{" "}
                {formatKpiVnd(selectedSnapshot.daily_bonus_vnd_sum)}
              </p>
            </article>

            <article className="rounded-2xl border border-primary/30 bg-primary/5 p-4 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-primary">Tổng thu nhập dự tính</span>
                <Wallet className="h-4 w-4 text-primary" aria-hidden="true" />
              </div>
              <div className="text-2xl font-bold tabular-nums text-[var(--navy)]">
                {formatKpiVnd(selectedSnapshot.total_estimated_income_vnd)}
              </div>
              <p className="text-[11px] text-muted tabular-nums">
                LCB thực hưởng {formatKpiVnd(selectedSnapshot.base_salary_prorated_vnd)} + Phụ cấp &amp; Thưởng
              </p>
            </article>
          </div>

          {/* 6 Criteria Breakdown + Income Breakdown side-by-side */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
            <section className="lg:col-span-7 rounded-2xl border border-border bg-surface p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold text-[var(--navy)]">
                    Chi tiết 6 tiêu chí chấm điểm KPI Công việc
                  </h3>
                  <p className="text-xs text-muted">
                    Tổng trọng số 100 điểm + điểm thưởng ngày &amp; điều chỉnh minh bạch.
                  </p>
                </div>
                <StatusBadge tone="neutral">
                  Chế độ Lead: {policy.lead_handling_mode === "PROPORTIONAL" ? "Tỷ lệ" : "All-or-Nothing"}
                </StatusBadge>
              </div>

              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <CriterionBar
                  index={1}
                  title="Xử lý Lead được giao"
                  score={toNumber(selectedSnapshot.score_lead_handling)}
                  maxScore={toNumber(weights.lead_handling, 30)}
                  detail={`Đã xử lý ${selectedSnapshot.month_handled_leads}/${selectedSnapshot.month_assigned_leads} Lead trong tháng`}
                />
                <CriterionBar
                  index={2}
                  title="Tỷ lệ chuyển đổi đi làm"
                  score={toNumber(selectedSnapshot.score_conversion_rate)}
                  maxScore={toNumber(weights.conversion_rate, 30)}
                  detail={`${selectedSnapshot.month_hired_count} NLĐ tuyển mới · Tỷ lệ ${formatKpiPercent(selectedSnapshot.month_conversion_rate)}`}
                />
                <CriterionBar
                  index={3}
                  title={`Xác nhận lịch PV trước ${policy.interview_confirm_deadline_vn.slice(0, 5)}`}
                  score={toNumber(selectedSnapshot.score_interview_confirm)}
                  maxScore={toNumber(weights.interview_confirm, 5)}
                  detail={`Đúng hạn ${selectedSnapshot.breakdown_json?.interview_confirmed_days ?? 0}/${selectedSnapshot.working_days_elapsed} ngày làm việc`}
                />
                <CriterionBar
                  index={4}
                  title="Chăm sóc sau nhận việc D+1"
                  score={toNumber(selectedSnapshot.score_post_hire_d1)}
                  maxScore={toNumber(weights.post_hire_d1, 10)}
                  detail={`Hoàn tất đúng hạn ${selectedSnapshot.breakdown_json?.d1_tasks_completed_on_time ?? 0}/${selectedSnapshot.breakdown_json?.d1_tasks_due ?? 0} mốc D+1`}
                />
                <CriterionBar
                  index={5}
                  title="Chăm sóc giữ chân 10 ngày (D+3/7/10)"
                  score={toNumber(selectedSnapshot.score_post_hire_10d)}
                  maxScore={toNumber(weights.post_hire_10d, 15)}
                  detail={`Hoàn tất đúng hạn ${selectedSnapshot.breakdown_json?.d10_tasks_completed_on_time ?? 0}/${selectedSnapshot.breakdown_json?.d10_tasks_due ?? 0} mốc D+3/D+7/D+10`}
                />
                <CriterionBar
                  index={6}
                  title="Kỷ luật, chấm công & báo cáo"
                  score={toNumber(selectedSnapshot.score_discipline)}
                  maxScore={toNumber(weights.discipline, 10)}
                  detail={`Giờ vào ≤${policy.attendance_checkin_deadline_vn.slice(0, 5)} · Ra ≥${policy.attendance_checkout_min_vn.slice(0, 5)} · Phạt -${policy.discipline_penalty_per_incident}đ/lỗi`}
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-dashed border-border bg-surface-muted/30 px-3.5 py-2.5 text-xs">
                <div className="flex flex-wrap items-center gap-3 tabular-nums">
                  <span>
                    Điểm thưởng nóng ngày:{" "}
                    <strong className="text-emerald-700 dark:text-emerald-300">
                      +{formatKpiScore(selectedSnapshot.daily_bonus_points_sum)}đ
                    </strong>
                  </span>
                  <span>
                    Điều chỉnh minh bạch:{" "}
                    <strong className="text-[var(--navy)]">
                      {toNumber(selectedSnapshot.manual_score_delta_sum) >= 0 ? "+" : ""}
                      {formatKpiScore(selectedSnapshot.manual_score_delta_sum)}đ
                    </strong>
                  </span>
                </div>
                <span className="font-bold text-[var(--navy)] tabular-nums">
                  Tổng chung cuộc: {formatKpiScore(selectedSnapshot.final_work_kpi_score)}đ
                </span>
              </div>
            </section>

            {/* Detailed Income Breakdown */}
            <section className="lg:col-span-5 rounded-2xl border border-border bg-surface p-4 space-y-3">
              <div>
                <h3 className="text-sm font-semibold text-[var(--navy)]">
                  Chi tiết Lương, Phụ cấp &amp; Hoa hồng dự tính
                </h3>
                <p className="text-xs text-muted">
                  Công chuẩn {policy.standard_monthly_workdays} ngày/tháng · Tự động tổng hợp từ chấm công &amp; bảng KPI.
                </p>
              </div>
              <dl className="divide-y divide-border/70 text-xs">
                {[
                  {
                    label: `Lương cơ bản thực hưởng (Bậc ${selectedSnapshot.salary_level})`,
                    sub: `${selectedSnapshot.actual_workdays} công + ${selectedSnapshot.paid_leave_days} phép / ${policy.standard_monthly_workdays} chuẩn`,
                    val: selectedSnapshot.base_salary_prorated_vnd,
                  },
                  {
                    label: "Thưởng chuyên cần",
                    sub: selectedSnapshot.full_attendance_eligible
                      ? "Đủ ngày công chuyên cần"
                      : "Chưa đủ ngày công chuyên cần",
                    val: selectedSnapshot.attendance_bonus_vnd,
                  },
                  {
                    label: "Phụ cấp xăng xe",
                    sub: "Tính tỷ lệ theo ngày công đi làm",
                    val: selectedSnapshot.transport_allowance_vnd,
                  },
                  {
                    label: "Phụ cấp nhà ở",
                    sub: "Tính tỷ lệ theo ngày công đi làm",
                    val: selectedSnapshot.housing_allowance_vnd,
                  },
                  {
                    label: "Phụ cấp ăn ca",
                    sub: `${selectedSnapshot.actual_workdays} ngày đi làm thực tế`,
                    val: selectedSnapshot.meal_allowance_vnd,
                  },
                  {
                    label: "Phụ cấp thâm niên",
                    sub:
                      selectedSnapshot.seniority_years >= 1
                        ? `${selectedSnapshot.seniority_years} năm làm việc (>1 năm)`
                        : "Áp dụng từ đủ 1 năm làm việc",
                    val: selectedSnapshot.seniority_allowance_vnd,
                  },
                  {
                    label: `Hoa hồng KPI LĐ (Mốc ${selectedSnapshot.labor_commission_tier})`,
                    sub: `${selectedSnapshot.effective_eligible_workers} LĐ × ${formatKpiVnd(selectedSnapshot.labor_commission_rate_vnd)} (${sourceMeta.shortLabel})`,
                    val: selectedSnapshot.labor_commission_bonus_vnd,
                  },
                  {
                    label: "Thưởng KPI Công việc tháng",
                    sub: `Xếp loại ${gradeMeta.label}`,
                    val: selectedSnapshot.work_kpi_monthly_bonus_vnd,
                  },
                  {
                    label: "Thưởng nóng tuyển mới trong ngày",
                    sub: "Cộng dồn các ngày vượt mốc >10 / >20 / >30 LĐ",
                    val: selectedSnapshot.daily_bonus_vnd_sum,
                  },
                ].map((row) => (
                  <div key={row.label} className="flex items-start justify-between gap-3 py-2">
                    <dt className="min-w-0">
                      <span className="font-medium text-foreground">{row.label}</span>
                      <span className="block text-[11px] text-muted">{row.sub}</span>
                    </dt>
                    <dd className="shrink-0 font-semibold tabular-nums text-[var(--navy)]">
                      {formatKpiVnd(row.val)}
                    </dd>
                  </div>
                ))}
                <div className="flex items-center justify-between gap-3 pt-3 text-sm font-bold text-[var(--navy)]">
                  <dt>Tổng thu nhập dự tính</dt>
                  <dd className="tabular-nums">
                    {formatKpiVnd(selectedSnapshot.total_estimated_income_vnd)}
                  </dd>
                </div>
              </dl>
            </section>
          </div>

          {/* Daily Breakdown Table */}
          <section className="rounded-2xl border border-border bg-surface overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3">
              <div>
                <h3 className="text-sm font-semibold text-[var(--navy)]">
                  Nhật ký điểm KPI từng ngày ({selectedDailyRows.length} ngày)
                </h3>
                <p className="text-xs text-muted">
                  Bấm vào bất kỳ ngày nào để soi chi tiết giờ chấm công, danh sách Lead chưa xử lý và mốc CS đến hạn.
                </p>
              </div>
            </div>
            <div
              tabIndex={0}
              role="region"
              aria-label="Bảng điểm KPI theo từng ngày"
              className="max-h-[440px] overflow-auto"
            >
              <table className="w-full border-collapse text-left text-xs">
                <thead className="sticky top-0 z-10 bg-surface-muted/95 text-[11px] font-semibold uppercase tracking-wide text-muted backdrop-blur">
                  <tr className="border-b border-border">
                    <th scope="col" className="px-3.5 py-2.5">Ngày</th>
                    <th scope="col" className="px-2.5 py-2.5 text-right">Lead XL</th>
                    <th scope="col" className="px-2.5 py-2.5 text-right">Điểm Lead</th>
                    <th scope="col" className="px-2.5 py-2.5 text-right">Điểm CĐ</th>
                    <th scope="col" className="px-2.5 py-2.5 text-center">XN PV 21h</th>
                    <th scope="col" className="px-2.5 py-2.5 text-center">CS D+1</th>
                    <th scope="col" className="px-2.5 py-2.5 text-center">CS 10N</th>
                    <th scope="col" className="px-2.5 py-2.5">Chấm công / BC</th>
                    <th scope="col" className="px-2.5 py-2.5 text-right">Kỷ luật</th>
                    <th scope="col" className="px-2.5 py-2.5 text-right">Tuyển/Ngày</th>
                    <th scope="col" className="px-3.5 py-2.5 text-right">Tổng điểm</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/70">
                  {selectedDailyRows.map((day) => (
                    <tr
                      key={day.snapshot_id}
                      onClick={() => void handleOpenDailyDrilldown(day)}
                      className="cursor-pointer transition-colors hover:bg-surface-muted/50"
                    >
                      <th scope="row" className="px-3.5 py-2 font-semibold text-[var(--navy)] whitespace-nowrap">
                        {formatVnDate(day.business_date)}
                        {!day.is_working_day ? (
                          <span className="ml-1.5 text-[10px] font-normal text-muted">(Nghỉ)</span>
                        ) : null}
                      </th>
                      <td className="px-2.5 py-2 text-right tabular-nums">
                        {day.handled_leads_count}/{day.assigned_leads_count}
                      </td>
                      <td className="px-2.5 py-2 text-right tabular-nums">
                        {formatKpiScore(day.score_lead_handling)}
                      </td>
                      <td className="px-2.5 py-2 text-right tabular-nums">
                        {formatKpiScore(day.score_conversion_rate)}
                      </td>
                      <td className="px-2.5 py-2 text-center">
                        <StatusBadge tone={day.interview_confirmed_on_time ? "success" : "warning"}>
                          {day.interview_confirmed_on_time ? "Đúng" : "Thiếu"}
                        </StatusBadge>
                      </td>
                      <td className="px-2.5 py-2 text-center tabular-nums">
                        {day.d1_tasks_completed_on_time}/{day.d1_tasks_due}
                      </td>
                      <td className="px-2.5 py-2 text-center tabular-nums">
                        {day.d10_tasks_completed_on_time}/{day.d10_tasks_due}
                      </td>
                      <td className="px-2.5 py-2 whitespace-nowrap">
                        <div className="flex flex-wrap items-center gap-1">
                          <span className="text-[11px] tabular-nums text-muted">
                            {day.breakdown_json?.first_punch_vn ?? "—"}–
                            {day.breakdown_json?.last_punch_vn ?? "—"}
                          </span>
                          {day.late_arrival_flag ? (
                            <StatusBadge tone="danger">Muộn</StatusBadge>
                          ) : null}
                          {day.early_leave_flag ? (
                            <StatusBadge tone="danger">Về sớm</StatusBadge>
                          ) : null}
                          {day.report_missed_or_late_flag ? (
                            <StatusBadge tone="warning">Thiếu BC</StatusBadge>
                          ) : null}
                        </div>
                      </td>
                      <td className="px-2.5 py-2 text-right tabular-nums">
                        {formatKpiScore(day.score_discipline)}
                      </td>
                      <td className="px-2.5 py-2 text-right tabular-nums">
                        {day.daily_hires_count > 0 ? (
                          <span className="font-semibold text-emerald-700 dark:text-emerald-300">
                            {day.daily_hires_count}
                            {day.daily_bonus_points > 0 ? ` (+${day.daily_bonus_points}đ)` : ""}
                          </span>
                        ) : (
                          "0"
                        )}
                      </td>
                      <td className="px-3.5 py-2 text-right font-bold tabular-nums text-[var(--navy)]">
                        {formatKpiScore(day.total_score)}đ
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      ) : null}

      {/* Daily Drill-down Modal */}
      <FormDialog
        open={dailyModalOpen}
        onOpenChange={setDailyModalOpen}
        title={
          dailyDetail
            ? `Chi tiết KPI ngày ${formatVnDate(dailyDetail.business_date)}`
            : "Chi tiết KPI theo ngày"
        }
        dataTestId="kpi-daily-detail-dialog"
      >
        {dailyLoading ? (
          <p className="py-6 text-center text-xs text-muted">Đang tải chi tiết ngày...</p>
        ) : dailyDetail?.snapshot ? (
          <div className="space-y-4 text-xs">
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
              <div className="rounded-xl border border-border p-2.5">
                <span className="text-[11px] text-muted">Tổng điểm ngày</span>
                <p className="text-base font-bold tabular-nums text-[var(--navy)]">
                  {formatKpiScore(dailyDetail.snapshot.total_score)}đ
                </p>
              </div>
              <div className="rounded-xl border border-border p-2.5">
                <span className="text-[11px] text-muted">Chấm công (Vào – Ra)</span>
                <p className="text-sm font-semibold tabular-nums text-[var(--navy)] flex items-center gap-1">
                  <Clock className="h-3.5 w-3.5 text-muted" aria-hidden="true" />
                  <span>
                    {dailyDetail.snapshot.breakdown_json?.first_punch_vn ?? "—"} –{" "}
                    {dailyDetail.snapshot.breakdown_json?.last_punch_vn ?? "—"}
                  </span>
                </p>
              </div>
              <div className="rounded-xl border border-border p-2.5">
                <span className="text-[11px] text-muted">Xác nhận lịch PV 21h</span>
                <p className="mt-0.5">
                  <StatusBadge
                    tone={dailyDetail.snapshot.interview_confirmed_on_time ? "success" : "warning"}
                  >
                    <CalendarCheck className="h-3 w-3" aria-hidden="true" />
                    <span>
                      {dailyDetail.snapshot.interview_confirmed_on_time ? "Đúng hạn" : "Chưa / Muộn"}
                    </span>
                  </StatusBadge>
                </p>
              </div>
            </div>

            <div className="rounded-xl border border-border p-3 space-y-1.5">
              <p className="font-semibold text-[var(--navy)]">Cờ kỷ luật &amp; Giải trình</p>
              <div className="flex flex-wrap gap-1.5">
                <StatusBadge tone={dailyDetail.snapshot.late_arrival_flag ? "danger" : "success"}>
                  {dailyDetail.snapshot.late_arrival_flag ? "Đi muộn (-5đ)" : "Đi làm đúng giờ"}
                </StatusBadge>
                <StatusBadge tone={dailyDetail.snapshot.early_leave_flag ? "danger" : "success"}>
                  {dailyDetail.snapshot.early_leave_flag ? "Về sớm (-5đ)" : "Về đúng giờ"}
                </StatusBadge>
                <StatusBadge
                  tone={dailyDetail.snapshot.report_missed_or_late_flag ? "warning" : "success"}
                >
                  {dailyDetail.snapshot.report_missed_or_late_flag
                    ? "Thiếu/Muộn báo cáo (-5đ)"
                    : "Báo cáo đầy đủ"}
                </StatusBadge>
                {dailyDetail.snapshot.breakdown_json?.has_full_leave ? (
                  <StatusBadge tone="info">Có đơn nghỉ phép duyệt</StatusBadge>
                ) : null}
              </div>
            </div>

            {(dailyDetail.snapshot.breakdown_json?.unhandled_cycle_ids?.length ?? 0) > 0 ? (
              <div className="rounded-xl border border-amber-500/40 bg-amber-500/5 p-3">
                <p className="font-semibold text-amber-900 dark:text-amber-200">
                  Có {dailyDetail.snapshot.breakdown_json?.unhandled_cycle_ids?.length} Lead được giao trong ngày chưa ghi nhận tương tác.
                </p>
              </div>
            ) : null}

            <div className="space-y-1.5">
              <p className="font-semibold text-[var(--navy)]">
                Mốc chăm sóc sau nhận việc đến hạn ngày này ({dailyDetail.post_hire_tasks_due.length})
              </p>
              {dailyDetail.post_hire_tasks_due.length === 0 ? (
                <p className="text-muted">Không có mốc chăm sóc nào đến hạn vào ngày này.</p>
              ) : (
                <div className="divide-y divide-border/70 rounded-xl border border-border">
                  {dailyDetail.post_hire_tasks_due.map((task) => {
                    const mMeta = getMilestoneMeta(task.milestone_code);
                    const hMeta = getWorkerHealthMeta(task.worker_health);
                    return (
                      <div key={task.task_id} className="flex flex-wrap items-center justify-between gap-2 p-2.5">
                        <div className="space-y-0.5">
                          <div className="flex items-center gap-1.5">
                            <StatusBadge tone={mMeta.tone}>{mMeta.badge}</StatusBadge>
                            <span className="font-semibold text-[var(--navy)]">
                              {task.status}
                            </span>
                          </div>
                          {task.checkin_note ? (
                            <p className="text-[11px] text-muted">{task.checkin_note}</p>
                          ) : null}
                        </div>
                        <StatusBadge tone={hMeta.tone}>{hMeta.label}</StatusBadge>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        ) : (
          <p className="py-6 text-center text-xs text-muted">
            Chưa có snapshot chi tiết cho ngày này.
          </p>
        )}
      </FormDialog>
    </div>
  );
}
