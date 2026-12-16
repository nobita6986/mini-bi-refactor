"use client";

import { useState, type FormEvent } from "react";
import { AlertTriangle, CalendarDays, CheckCircle2, Sparkles, Wallet } from "lucide-react";

import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { FormDialog } from "@/components/ui/form-dialog";
import { useNotify } from "@/components/ui/notify-provider";
import {
  formatKpiScore,
  formatKpiVnd,
  getWorkKpiGradeMeta,
  resolveTelesaleKpiErrorMessage,
  type TelesaleKpiAccess,
  type TelesaleKpiPolicy,
  type TelesaleKpiQuarterlyAnnualItem,
  type TelesaleKpiQuarterlyAnnualPayload,
} from "@/lib/kpi/telesale-kpi-types";
import { formatVnDate } from "@/lib/vn-date-format";

type ApiEnvelope<T> = {
  ok?: boolean;
  data?: T;
  code?: string;
  error?: string;
};

export function TelesaleKpiQuarterlyTab({
  access,
  policy,
  data,
  year,
  quarter,
  loading,
  onChangePeriod,
  onReload,
}: {
  access: TelesaleKpiAccess;
  policy: TelesaleKpiPolicy;
  data: TelesaleKpiQuarterlyAnnualPayload | null;
  year: number;
  quarter: number;
  loading: boolean;
  onChangePeriod: (nextYear: number, nextQuarter: number) => void;
  onReload: () => Promise<void>;
}) {
  const notify = useNotify();
  const [compTarget, setCompTarget] = useState<TelesaleKpiQuarterlyAnnualItem | null>(null);
  const [salaryLevel, setSalaryLevel] = useState<number>(1);
  const [baseSalaryVnd, setBaseSalaryVnd] = useState<number>(6000000);
  const [effectiveFrom, setEffectiveFrom] = useState<string>(() =>
    new Date().toISOString().slice(0, 10),
  );
  const [note, setNote] = useState<string>("");
  const [savingComp, setSavingComp] = useState(false);

  const openApplyLcbDialog = (item: TelesaleKpiQuarterlyAnnualItem) => {
    setCompTarget(item);
    setSalaryLevel(item.quarterly.lcb_recommended_level);
    setBaseSalaryVnd(item.quarterly.lcb_recommended_salary_vnd);
    const nextMonthStart = `${year}-${String(Math.min(12, quarter * 3 + 1)).padStart(2, "0")}-01`;
    setEffectiveFrom(nextMonthStart);
    setNote(
      `Xét nâng/điều chỉnh bậc LCB sau Q${quarter}/${year} (TB ${formatKpiScore(item.quarterly.avg_eligible_workers)} LĐ, KPI ${formatKpiScore(item.quarterly.avg_work_kpi_score)}đ)`,
    );
  };

  const handleSelectLevel = (nextLevel: number) => {
    setSalaryLevel(nextLevel);
    const matched = policy.base_salary_tiers_json.find((t) => Number(t.level) === nextLevel);
    if (matched) {
      setBaseSalaryVnd(Number(matched.base_salary_vnd));
    }
  };

  const handleSaveCompensation = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!compTarget || savingComp) return;
    setSavingComp(true);
    try {
      const response = await fetch("/api/kpi/telesale/compensation", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify({
          target_app_user_id: compTarget.app_user_id,
          salary_level: salaryLevel,
          base_salary_vnd: baseSalaryVnd,
          effective_from: effectiveFrom,
          note: note.trim() || undefined,
        }),
      });
      const json = (await response.json().catch(() => null)) as ApiEnvelope<unknown> | null;
      if (!response.ok || !json?.ok) {
        notify.error({
          title: "Chưa cập nhật được bậc LCB",
          description: resolveTelesaleKpiErrorMessage(json?.code ?? json?.error),
        });
        return;
      }
      notify.success({
        title: `Đã cập nhật Bậc ${salaryLevel} (${formatKpiVnd(baseSalaryVnd)})`,
        description: `Áp dụng cho ${compTarget.display_name} từ ngày ${formatVnDate(effectiveFrom)}.`,
      });
      setCompTarget(null);
      await onReload();
    } catch {
      notify.error({ title: "Không kết nối được máy chủ" });
    } finally {
      setSavingComp(false);
    }
  };

  const years = [year - 1, year, year + 1];

  return (
    <div className="space-y-4">
      <section className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border bg-surface p-4">
        <div>
          <h2 className="text-sm font-semibold text-[var(--navy)]">
            Xét thưởng Quý, nâng bậc LCB 3 tháng &amp; Dự tính Lương Tháng 13
          </h2>
          <p className="text-xs text-muted">
            Áp dụng đúng công thức Quy chế KPI Sale 2026: Lương T13 = <code>LCB × K × N</code>, tự động giảm 1 bậc nếu điểm KPI công việc bình quân &lt; 85 điểm.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor="kpi-qa-quarter" className="text-xs font-medium text-muted">
            Quý
          </label>
          <select
            id="kpi-qa-quarter"
            value={quarter}
            onChange={(e) => onChangePeriod(year, Number(e.target.value))}
            className="h-9 rounded-xl border border-border bg-surface px-3 text-xs font-medium text-foreground"
          >
            {[1, 2, 3, 4].map((q) => (
              <option key={q} value={q}>
                Quý {q}
              </option>
            ))}
          </select>
          <label htmlFor="kpi-qa-year" className="text-xs font-medium text-muted">
            Năm
          </label>
          <select
            id="kpi-qa-year"
            value={year}
            onChange={(e) => onChangePeriod(Number(e.target.value), quarter)}
            className="h-9 rounded-xl border border-border bg-surface px-3 text-xs font-medium text-foreground"
          >
            {years.map((y) => (
              <option key={y} value={y}>
                {y}
              </option>
            ))}
          </select>
        </div>
      </section>

      {loading ? (
        <div className="rounded-2xl border border-border bg-surface p-8 text-center text-xs text-muted">
          Đang tổng hợp dữ liệu Quý {quarter}/{year} và Lương Tháng 13...
        </div>
      ) : !data || data.items.length === 0 ? (
        <div className="rounded-2xl border border-border bg-surface p-8 text-center text-xs text-muted">
          Chưa có dữ liệu KPI trong Quý {quarter}/{year}.
        </div>
      ) : (
        <div className="space-y-4">
          {data.items.map((item) => {
            const qGrade = getWorkKpiGradeMeta(item.quarterly.grade, item.quarterly.grade_label);
            const yGrade = getWorkKpiGradeMeta(item.annual.grade, item.annual.grade_label);
            const lcbChanged = item.quarterly.lcb_recommended_level !== item.current_salary_level;

            return (
              <article
                key={item.app_user_id}
                data-testid={`qa-card-${item.app_user_id}`}
                className="rounded-2xl border border-border bg-surface p-4 space-y-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 pb-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-base font-bold text-[var(--navy)]">
                        {item.display_name}
                      </h3>
                      {item.employee_code ? (
                        <StatusBadge tone="neutral">{item.employee_code}</StatusBadge>
                      ) : null}
                      <StatusBadge tone="info">
                        LCB hiện tại: Bậc {item.current_salary_level} (
                        {formatKpiVnd(item.current_base_salary_vnd)})
                      </StatusBadge>
                    </div>
                    <p className="mt-0.5 text-xs text-muted">
                      Ngày vào làm:{" "}
                      <strong>{item.joined_on ? formatVnDate(item.joined_on) : "Chưa khai báo"}</strong>
                    </p>
                  </div>

                  {access.can_admin_policy ? (
                    <Button
                      type="button"
                      variant={lcbChanged ? "primary" : "outline"}
                      size="sm"
                      onClick={() => openApplyLcbDialog(item)}
                    >
                      <Wallet className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Cập nhật bậc LCB</span>
                    </Button>
                  ) : null}
                </div>

                <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                  {/* Quarterly & 3-Month LCB Progression */}
                  <div className="rounded-xl border border-border/80 bg-surface-muted/30 p-3.5 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <CalendarDays className="h-4 w-4 text-primary" aria-hidden="true" />
                        <h4 className="text-xs font-bold uppercase tracking-wide text-[var(--navy)]">
                          Quý {item.quarterly.quarter}/{item.quarterly.year} &amp; Xét LCB 3 tháng
                        </h4>
                      </div>
                      <StatusBadge tone={qGrade.tone}>{qGrade.label}</StatusBadge>
                    </div>

                    <dl className="grid grid-cols-2 gap-2.5 text-xs">
                      <div className="rounded-lg border border-border/70 bg-surface p-2.5">
                        <dt className="text-[11px] text-muted">KPI Công việc TB ({item.quarterly.months_evaluated}T)</dt>
                        <dd className="text-base font-bold tabular-nums text-[var(--navy)]">
                          {formatKpiScore(item.quarterly.avg_work_kpi_score)}đ
                        </dd>
                      </div>
                      <div className="rounded-lg border border-border/70 bg-surface p-2.5">
                        <dt className="text-[11px] text-muted">LĐ đạt công TB Quý</dt>
                        <dd className="text-base font-bold tabular-nums text-[var(--navy)]">
                          {formatKpiScore(item.quarterly.avg_eligible_workers)} LĐ
                        </dd>
                      </div>
                      <div className="rounded-lg border border-border/70 bg-surface p-2.5">
                        <dt className="text-[11px] text-muted">Thưởng KPI Quý</dt>
                        <dd className="text-sm font-bold tabular-nums text-emerald-700 dark:text-emerald-300">
                          {formatKpiVnd(item.quarterly.quarterly_work_kpi_bonus_vnd)}
                        </dd>
                      </div>
                      <div className="rounded-lg border border-primary/30 bg-primary/5 p-2.5">
                        <dt className="text-[11px] text-primary font-medium">Bậc LCB đề xuất</dt>
                        <dd className="text-sm font-bold tabular-nums text-[var(--navy)]">
                          Bậc {item.quarterly.lcb_recommended_level} ·{" "}
                          {formatKpiVnd(item.quarterly.lcb_recommended_salary_vnd)}
                        </dd>
                      </div>
                    </dl>

                    {item.quarterly.lcb_stepped_down_due_to_low_kpi ? (
                      <div className="flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-2.5 text-[11px] text-amber-900 dark:text-amber-200">
                        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        <span>
                          Đạt số LĐ bậc {item.quarterly.lcb_raw_level} nhưng điểm KPI công việc TB Quý &lt; 85đ → <strong>áp dụng quy tắc giảm 1 bậc xuống Bậc {item.quarterly.lcb_recommended_level}</strong>.
                        </span>
                      </div>
                    ) : null}
                  </div>

                  {/* Annual & 13th-Month Salary */}
                  <div className="rounded-xl border border-border/80 bg-surface-muted/30 p-3.5 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <Sparkles className="h-4 w-4 text-primary" aria-hidden="true" />
                        <h4 className="text-xs font-bold uppercase tracking-wide text-[var(--navy)]">
                          Tổng kết Năm {item.annual.year} &amp; Lương Tháng 13
                        </h4>
                      </div>
                      <StatusBadge tone={yGrade.tone}>{yGrade.label}</StatusBadge>
                    </div>

                    <dl className="grid grid-cols-2 gap-2.5 text-xs">
                      <div className="rounded-lg border border-border/70 bg-surface p-2.5">
                        <dt className="text-[11px] text-muted">KPI CV / LĐ TB Năm ({item.annual.months_evaluated}T)</dt>
                        <dd className="text-sm font-bold tabular-nums text-[var(--navy)]">
                          {formatKpiScore(item.annual.avg_work_kpi_score)}đ ·{" "}
                          {formatKpiScore(item.annual.avg_eligible_workers)} LĐ
                        </dd>
                      </div>
                      <div className="rounded-lg border border-border/70 bg-surface p-2.5">
                        <dt className="text-[11px] text-muted">Thưởng KPI Năm</dt>
                        <dd className="text-sm font-bold tabular-nums text-emerald-700 dark:text-emerald-300">
                          {formatKpiVnd(item.annual.annual_work_kpi_bonus_vnd)}
                        </dd>
                      </div>
                      <div className="rounded-lg border border-border/70 bg-surface p-2.5">
                        <dt className="text-[11px] text-muted">Hệ số K × N (T13)</dt>
                        <dd className="text-xs font-semibold tabular-nums text-[var(--navy)]">
                          K = {Math.round(Number(item.annual.t13_k_multiplier) * 100)}% (
                          {item.annual.t13_level_label}) · N = {item.annual.months_worked_in_year}/12
                        </dd>
                      </div>
                      <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-2.5">
                        <dt className="text-[11px] font-medium text-emerald-800 dark:text-emerald-200">
                          Lương Tháng 13 dự tính
                        </dt>
                        <dd className="text-base font-bold tabular-nums text-[var(--navy)]">
                          {formatKpiVnd(item.annual.thirteenth_month_bonus_vnd)}
                        </dd>
                      </div>
                    </dl>

                    {item.annual.t13_stepped_down_due_to_low_kpi ? (
                      <div className="flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-2.5 text-[11px] text-amber-900 dark:text-amber-200">
                        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        <span>
                          Điểm KPI công việc TB năm &lt; 85đ → <strong>hạ 1 bậc thưởng Tháng 13</strong> (từ mức {item.annual.t13_raw_level} xuống mức {item.annual.t13_effective_level}).
                        </span>
                      </div>
                    ) : (
                      <div className="flex items-center gap-1.5 text-[11px] text-muted">
                        <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0" aria-hidden="true" />
                        <span>
                          Công thức: {formatKpiVnd(item.current_base_salary_vnd)} ×{" "}
                          {Math.round(Number(item.annual.t13_k_multiplier) * 100)}% ×{" "}
                          {item.annual.months_worked_in_year}/12
                        </span>
                      </div>
                    )}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Admin Compensation Profile Dialog */}
      <FormDialog
        open={compTarget !== null}
        onOpenChange={(open) => {
          if (!open) setCompTarget(null);
        }}
        title={compTarget ? `Cập nhật bậc LCB — ${compTarget.display_name}` : "Cập nhật bậc LCB"}
        description="Hồ sơ bậc lương mới được lưu lịch sử có ngày hiệu lực, dùng cho các kỳ KPI từ ngày hiệu lực trở đi."
        closeDisabled={savingComp}
        dataTestId="kpi-compensation-dialog"
      >
        <form onSubmit={(e) => void handleSaveCompensation(e)} className="space-y-3.5">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <label htmlFor="comp-salary-level" className="block text-xs font-semibold text-[var(--navy)]">
                Bậc lương cơ bản (1–8)
              </label>
              <select
                id="comp-salary-level"
                name="salary_level"
                value={salaryLevel}
                onChange={(e) => handleSelectLevel(Number(e.target.value))}
                className="h-10 w-full rounded-xl border border-border bg-surface px-3 text-xs text-foreground"
              >
                {policy.base_salary_tiers_json.map((tier) => (
                  <option key={tier.level} value={tier.level}>
                    Bậc {tier.level} — {formatKpiVnd(tier.base_salary_vnd)} (≥{tier.min_workers} LĐ)
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <label htmlFor="comp-base-salary" className="block text-xs font-semibold text-[var(--navy)]">
                Mức LCB áp dụng (VND)
              </label>
              <input
                id="comp-base-salary"
                name="base_salary_vnd"
                type="number"
                min={0}
                step={100000}
                required
                value={baseSalaryVnd}
                onChange={(e) => setBaseSalaryVnd(Number(e.target.value))}
                className="h-10 w-full rounded-xl border border-border bg-surface px-3 text-xs tabular-nums text-foreground"
              />
            </div>
          </div>

          <div className="space-y-1">
            <label htmlFor="comp-effective-from" className="block text-xs font-semibold text-[var(--navy)]">
              Ngày bắt đầu hiệu lực
            </label>
            <input
              id="comp-effective-from"
              name="effective_from"
              type="date"
              required
              value={effectiveFrom}
              onChange={(e) => setEffectiveFrom(e.target.value)}
              className="h-10 w-full rounded-xl border border-border bg-surface px-3 text-xs text-foreground"
            />
          </div>

          <div className="space-y-1">
            <label htmlFor="comp-note" className="block text-xs font-semibold text-[var(--navy)]">
              Ghi chú quyết định
            </label>
            <textarea
              id="comp-note"
              name="note"
              rows={2}
              maxLength={1000}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              className="w-full rounded-xl border border-border bg-surface p-2.5 text-xs text-foreground"
            />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={savingComp}
              onClick={() => setCompTarget(null)}
            >
              Hủy
            </Button>
            <Button type="submit" variant="primary" size="sm" loading={savingComp}>
              Lưu bậc LCB mới
            </Button>
          </div>
        </form>
      </FormDialog>
    </div>
  );
}
