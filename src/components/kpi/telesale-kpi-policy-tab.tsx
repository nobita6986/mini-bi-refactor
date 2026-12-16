"use client";

import { useState, type FormEvent } from "react";
import { AlertTriangle, CheckCircle2, Settings } from "lucide-react";

import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useNotify } from "@/components/ui/notify-provider";
import {
  formatKpiVnd,
  getRolloutStageMeta,
  resolveTelesaleKpiErrorMessage,
  type DailyHireBonusTier,
  type LaborCommissionTier,
  type TelesaleKpiAccess,
  type TelesaleKpiLaborCalcMode,
  type TelesaleKpiLeadHandlingMode,
  type TelesaleKpiPolicy,
  type TelesaleKpiRolloutStage,
} from "@/lib/kpi/telesale-kpi-types";
import { cn } from "@/lib/utils";

type ApiEnvelope<T> = {
  ok?: boolean;
  data?: T;
  code?: string;
  error?: string;
};

const ROLLOUT_STAGES: readonly TelesaleKpiRolloutStage[] = [
  "SHADOW_TRIAL",
  "PARALLEL_PAYROLL",
  "SEMI_AUTO_LOCK",
  "FULL_AUTO_PAYROLL",
];

function hhmm(raw: string): string {
  return raw ? raw.slice(0, 5) : "00:00";
}

export function TelesaleKpiPolicyTab({
  access,
  policy,
  onReload,
}: {
  access: TelesaleKpiAccess;
  policy: TelesaleKpiPolicy;
  onReload: () => Promise<void>;
}) {
  const notify = useNotify();
  const readOnly = !access.can_admin_policy;

  const [rolloutStage, setRolloutStage] = useState<TelesaleKpiRolloutStage>(policy.rollout_stage);
  const [leadMode, setLeadMode] = useState<TelesaleKpiLeadHandlingMode>(policy.lead_handling_mode);
  const [laborMode, setLaborMode] = useState<TelesaleKpiLaborCalcMode>(policy.labor_tier_calc_mode);
  const [interviewDeadline, setInterviewDeadline] = useState(
    hhmm(policy.interview_confirm_deadline_vn),
  );
  const [checkinDeadline, setCheckinDeadline] = useState(
    hhmm(policy.attendance_checkin_deadline_vn),
  );
  const [checkoutMin, setCheckoutMin] = useState(hhmm(policy.attendance_checkout_min_vn));
  const [minWorkdays, setMinWorkdays] = useState(policy.default_min_workdays_for_kpi);
  const [stdWorkdays, setStdWorkdays] = useState(policy.standard_monthly_workdays);
  const [discPenalty, setDiscPenalty] = useState(Number(policy.discipline_penalty_per_incident));
  const [weights, setWeights] = useState({
    lead_handling: Number(policy.weights_json.lead_handling ?? 30),
    conversion_rate: Number(policy.weights_json.conversion_rate ?? 30),
    interview_confirm: Number(policy.weights_json.interview_confirm ?? 5),
    post_hire_d1: Number(policy.weights_json.post_hire_d1 ?? 10),
    post_hire_10d: Number(policy.weights_json.post_hire_10d ?? 15),
    discipline: Number(policy.weights_json.discipline ?? 10),
  });
  const [dailyTiers, setDailyTiers] = useState<DailyHireBonusTier[]>(
    policy.daily_hire_bonus_tiers_json.map((t) => ({
      min_hires_exclusive: Number(t.min_hires_exclusive),
      bonus_vnd: Number(t.bonus_vnd),
      bonus_points: Number(t.bonus_points),
    })),
  );
  const [laborTiers, setLaborTiers] = useState<LaborCommissionTier[]>(
    policy.labor_commission_tiers_json.map((t) => ({
      tier: Number(t.tier),
      min_workers: Number(t.min_workers),
      max_workers: t.max_workers === null ? null : Number(t.max_workers),
      rate_vnd: Number(t.rate_vnd),
    })),
  );
  const [changeNote, setChangeNote] = useState("");
  const [saving, setSaving] = useState(false);

  const weightsTotal =
    weights.lead_handling +
    weights.conversion_rate +
    weights.interview_confirm +
    weights.post_hire_d1 +
    weights.post_hire_10d +
    weights.discipline;

  const handleSave = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (readOnly || saving) return;
    setSaving(true);
    try {
      const response = await fetch("/api/kpi/telesale/policy", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify({
          policy: {
            rollout_stage: rolloutStage,
            lead_handling_mode: leadMode,
            labor_tier_calc_mode: laborMode,
            interview_confirm_deadline_vn: interviewDeadline,
            attendance_checkin_deadline_vn: checkinDeadline,
            attendance_checkout_min_vn: checkoutMin,
            default_min_workdays_for_kpi: minWorkdays,
            standard_monthly_workdays: stdWorkdays,
            discipline_penalty_per_incident: discPenalty,
            weights_json: weights,
            daily_hire_bonus_tiers_json: dailyTiers,
            labor_commission_tiers_json: laborTiers,
          },
          change_note: changeNote.trim() || undefined,
        }),
      });
      const json = (await response.json().catch(() => null)) as ApiEnvelope<{
        policy?: { version?: number };
      }> | null;
      if (!response.ok || !json?.ok) {
        notify.error({
          title: "Chưa lưu được phiên bản Quy chế mới",
          description: resolveTelesaleKpiErrorMessage(json?.code ?? json?.error),
        });
        return;
      }
      notify.success({
        title: `Đã phát hành Quy chế KPI v${json.data?.policy?.version ?? policy.version + 1}`,
        description: "Các kỳ đang mở sẽ áp dụng ngay cấu hình mới khi tính lại KPI.",
      });
      setChangeNote("");
      await onReload();
    } catch {
      notify.error({ title: "Không kết nối được máy chủ" });
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={(e) => void handleSave(e)} className="space-y-5">
      <section className="rounded-2xl border border-border bg-surface p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Settings className="h-4 w-4 text-primary" aria-hidden="true" />
            <div>
              <h2 className="text-sm font-semibold text-[var(--navy)]">
                Lộ trình 4 bước &amp; Quy chế chấm điểm KPI Telesale (v{policy.version})
              </h2>
              <p className="text-xs text-muted">
                Mọi thay đổi tạo phiên bản Quy chế mới bất biến — không làm lệch các kỳ tháng đã chốt trước đó.
              </p>
            </div>
          </div>
          {readOnly ? <StatusBadge tone="neutral">Chỉ đọc</StatusBadge> : null}
        </div>

        {/* 4-Step Rollout Switcher */}
        <fieldset disabled={readOnly} className="space-y-2">
          <legend className="text-xs font-semibold uppercase tracking-wide text-[var(--navy)]">
            Giai đoạn triển khai (Master Plan §3.2)
          </legend>
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
            {ROLLOUT_STAGES.map((stage) => {
              const meta = getRolloutStageMeta(stage);
              const selected = rolloutStage === stage;
              return (
                <label
                  key={stage}
                  className={cn(
                    "flex cursor-pointer flex-col gap-1.5 rounded-xl border p-3 transition-colors",
                    selected
                      ? "border-primary bg-primary/5"
                      : "border-border hover:bg-surface-muted/50",
                    readOnly && "cursor-default",
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <input
                        type="radio"
                        name="rollout_stage"
                        value={stage}
                        checked={selected}
                        onChange={() => setRolloutStage(stage)}
                        className="h-4 w-4 accent-[var(--primary)]"
                      />
                      <span className="text-xs font-bold text-[var(--navy)]">{meta.stepBadge}</span>
                    </div>
                    {selected ? (
                      <CheckCircle2 className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
                    ) : null}
                  </div>
                  <span className="text-xs font-semibold text-foreground">{meta.label}</span>
                  <span className="text-[11px] leading-relaxed text-muted">{meta.description}</span>
                </label>
              );
            })}
          </div>
        </fieldset>

        {/* Core Parameters */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <div className="space-y-1">
            <label htmlFor="pol-lead-mode" className="block text-xs font-semibold text-[var(--navy)]">
              Cách chấm Tiêu chí 1 (Xử lý Lead)
            </label>
            <select
              id="pol-lead-mode"
              disabled={readOnly}
              value={leadMode}
              onChange={(e) => setLeadMode(e.target.value as TelesaleKpiLeadHandlingMode)}
              className="h-10 w-full rounded-xl border border-border bg-surface px-3 text-xs text-foreground"
            >
              <option value="PROPORTIONAL">Theo tỷ lệ (30 × đã xử lý / tổng gán)</option>
              <option value="ALL_OR_NOTHING">Đạt 100% hoặc 0 điểm (All-or-Nothing)</option>
            </select>
          </div>

          <div className="space-y-1">
            <label htmlFor="pol-labor-mode" className="block text-xs font-semibold text-[var(--navy)]">
              Cách tính Hoa hồng KPI LĐ
            </label>
            <select
              id="pol-labor-mode"
              disabled={readOnly}
              value={laborMode}
              onChange={(e) => setLaborMode(e.target.value as TelesaleKpiLaborCalcMode)}
              className="h-10 w-full rounded-xl border border-border bg-surface px-3 text-xs text-foreground"
            >
              <option value="FLAT_ALL">Trọn bậc đạt được (Tổng LĐ × Đơn giá bậc)</option>
              <option value="PROGRESSIVE">Lũy tiến từng bậc (Từng khung LĐ)</option>
            </select>
          </div>

          <div className="space-y-1">
            <label htmlFor="pol-min-workdays" className="block text-xs font-semibold text-[var(--navy)]">
              Số công tối thiểu để NLĐ đạt KPI
            </label>
            <input
              id="pol-min-workdays"
              type="number"
              min={1}
              max={31}
              disabled={readOnly}
              value={minWorkdays}
              onChange={(e) => setMinWorkdays(Number(e.target.value))}
              className="h-10 w-full rounded-xl border border-border bg-surface px-3 text-xs tabular-nums text-foreground"
            />
          </div>

          <div className="space-y-1">
            <label htmlFor="pol-intv-deadline" className="block text-xs font-semibold text-[var(--navy)]">
              Hạn xác nhận lịch PV (giờ VN)
            </label>
            <input
              id="pol-intv-deadline"
              type="time"
              disabled={readOnly}
              value={interviewDeadline}
              onChange={(e) => setInterviewDeadline(e.target.value)}
              className="h-10 w-full rounded-xl border border-border bg-surface px-3 text-xs tabular-nums text-foreground"
            />
          </div>

          <div className="space-y-1">
            <label htmlFor="pol-checkin-deadline" className="block text-xs font-semibold text-[var(--navy)]">
              Ngưỡng chấm công sáng (đi muộn sau)
            </label>
            <input
              id="pol-checkin-deadline"
              type="time"
              disabled={readOnly}
              value={checkinDeadline}
              onChange={(e) => setCheckinDeadline(e.target.value)}
              className="h-10 w-full rounded-xl border border-border bg-surface px-3 text-xs tabular-nums text-foreground"
            />
          </div>

          <div className="space-y-1">
            <label htmlFor="pol-checkout-min" className="block text-xs font-semibold text-[var(--navy)]">
              Ngưỡng chấm công chiều (về sớm trước)
            </label>
            <input
              id="pol-checkout-min"
              type="time"
              disabled={readOnly}
              value={checkoutMin}
              onChange={(e) => setCheckoutMin(e.target.value)}
              className="h-10 w-full rounded-xl border border-border bg-surface px-3 text-xs tabular-nums text-foreground"
            />
          </div>

          <div className="space-y-1">
            <label htmlFor="pol-std-workdays" className="block text-xs font-semibold text-[var(--navy)]">
              Ngày công chuẩn tháng
            </label>
            <input
              id="pol-std-workdays"
              type="number"
              min={20}
              max={31}
              disabled={readOnly}
              value={stdWorkdays}
              onChange={(e) => setStdWorkdays(Number(e.target.value))}
              className="h-10 w-full rounded-xl border border-border bg-surface px-3 text-xs tabular-nums text-foreground"
            />
          </div>

          <div className="space-y-1">
            <label htmlFor="pol-disc-pen" className="block text-xs font-semibold text-[var(--navy)]">
              Trừ điểm mỗi lỗi kỷ luật / báo cáo
            </label>
            <input
              id="pol-disc-pen"
              type="number"
              step="0.5"
              min={0}
              max={100}
              disabled={readOnly}
              value={discPenalty}
              onChange={(e) => setDiscPenalty(Number(e.target.value))}
              className="h-10 w-full rounded-xl border border-border bg-surface px-3 text-xs tabular-nums text-foreground"
            />
          </div>
        </div>
      </section>

      {/* Weights & Tiers */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <section className="rounded-2xl border border-border bg-surface p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-[var(--navy)]">Trọng số 6 tiêu chí</h3>
            <StatusBadge tone={weightsTotal === 100 ? "success" : "warning"}>
              Tổng: {weightsTotal}đ
            </StatusBadge>
          </div>
          {weightsTotal !== 100 ? (
            <p className="flex items-center gap-1.5 text-[11px] text-amber-800 dark:text-amber-200">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>Khuyến nghị giữ tổng trọng số đúng bằng 100 điểm.</span>
            </p>
          ) : null}
          <div className="grid grid-cols-2 gap-2.5">
            {(
              [
                ["lead_handling", "1. Xử lý Lead"],
                ["conversion_rate", "2. Tỷ lệ CĐ"],
                ["interview_confirm", "3. XN lịch PV 21h"],
                ["post_hire_d1", "4. CS D+1"],
                ["post_hire_10d", "5. CS 10 ngày"],
                ["discipline", "6. Kỷ luật & BC"],
              ] as const
            ).map(([key, label]) => (
              <div key={key} className="space-y-1">
                <label htmlFor={`weight-${key}`} className="block text-xs text-muted">
                  {label}
                </label>
                <input
                  id={`weight-${key}`}
                  type="number"
                  min={0}
                  max={100}
                  disabled={readOnly}
                  value={weights[key]}
                  onChange={(e) =>
                    setWeights((prev) => ({ ...prev, [key]: Number(e.target.value) }))
                  }
                  className="h-9 w-full rounded-xl border border-border bg-surface px-3 text-xs tabular-nums text-foreground"
                />
              </div>
            ))}
          </div>
        </section>

        <section className="rounded-2xl border border-border bg-surface p-4 space-y-3">
          <h3 className="text-sm font-semibold text-[var(--navy)]">
            Mốc Thưởng nóng tuyển mới trong ngày
          </h3>
          <div className="space-y-2">
            {dailyTiers.map((tier, idx) => (
              <div
                key={idx}
                className="grid grid-cols-3 gap-2 rounded-xl border border-border/70 p-2.5 text-xs"
              >
                <div>
                  <label htmlFor={`dt-min-${idx}`} className="block text-[10px] text-muted">
                    Trên (&gt; LĐ/ngày)
                  </label>
                  <input
                    id={`dt-min-${idx}`}
                    type="number"
                    min={0}
                    disabled={readOnly}
                    value={tier.min_hires_exclusive}
                    onChange={(e) => {
                      const next = [...dailyTiers];
                      next[idx] = { ...next[idx], min_hires_exclusive: Number(e.target.value) };
                      setDailyTiers(next);
                    }}
                    className="mt-0.5 h-8 w-full rounded-lg border border-border bg-surface px-2 tabular-nums"
                  />
                </div>
                <div>
                  <label htmlFor={`dt-vnd-${idx}`} className="block text-[10px] text-muted">
                    Thưởng tiền (VND)
                  </label>
                  <input
                    id={`dt-vnd-${idx}`}
                    type="number"
                    min={0}
                    step={50000}
                    disabled={readOnly}
                    value={tier.bonus_vnd}
                    onChange={(e) => {
                      const next = [...dailyTiers];
                      next[idx] = { ...next[idx], bonus_vnd: Number(e.target.value) };
                      setDailyTiers(next);
                    }}
                    className="mt-0.5 h-8 w-full rounded-lg border border-border bg-surface px-2 tabular-nums"
                  />
                </div>
                <div>
                  <label htmlFor={`dt-pts-${idx}`} className="block text-[10px] text-muted">
                    Cộng điểm KPI
                  </label>
                  <input
                    id={`dt-pts-${idx}`}
                    type="number"
                    min={0}
                    max={100}
                    disabled={readOnly}
                    value={tier.bonus_points}
                    onChange={(e) => {
                      const next = [...dailyTiers];
                      next[idx] = { ...next[idx], bonus_points: Number(e.target.value) };
                      setDailyTiers(next);
                    }}
                    className="mt-0.5 h-8 w-full rounded-lg border border-border bg-surface px-2 tabular-nums"
                  />
                </div>
              </div>
            ))}
          </div>
        </section>
      </div>

      {/* Labor Commission Tiers */}
      <section className="rounded-2xl border border-border bg-surface p-4 space-y-3">
        <h3 className="text-sm font-semibold text-[var(--navy)]">
          Bảng 5 Mốc Hoa hồng KPI Lao động (đồng / LĐ đạt công)
        </h3>
        <div
          tabIndex={0}
          role="region"
          aria-label="Bảng cấu hình 5 mốc hoa hồng KPI LĐ"
          className="overflow-x-auto"
        >
          <table className="w-full border-collapse text-left text-xs">
            <thead className="bg-surface-muted/80 text-[11px] font-semibold uppercase tracking-wide text-muted">
              <tr className="border-b border-border">
                <th scope="col" className="px-3 py-2">Mốc</th>
                <th scope="col" className="px-3 py-2">Từ (LĐ)</th>
                <th scope="col" className="px-3 py-2">Đến (LĐ, trống = không giới hạn)</th>
                <th scope="col" className="px-3 py-2">Đơn giá hoa hồng (VND/LĐ)</th>
                <th scope="col" className="px-3 py-2 text-right">Hiển thị</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/70">
              {laborTiers.map((tier, idx) => (
                <tr key={tier.tier}>
                  <th scope="row" className="px-3 py-2 font-semibold text-[var(--navy)]">
                    Mốc {tier.tier}
                  </th>
                  <td className="px-3 py-2">
                    <input
                      aria-label={`Mốc ${tier.tier} từ số LĐ`}
                      type="number"
                      min={0}
                      disabled={readOnly}
                      value={tier.min_workers}
                      onChange={(e) => {
                        const next = [...laborTiers];
                        next[idx] = { ...next[idx], min_workers: Number(e.target.value) };
                        setLaborTiers(next);
                      }}
                      className="h-8 w-24 rounded-lg border border-border bg-surface px-2 tabular-nums"
                    />
                  </td>
                  <td className="px-3 py-2">
                    <input
                      aria-label={`Mốc ${tier.tier} đến số LĐ`}
                      type="number"
                      min={0}
                      disabled={readOnly}
                      value={tier.max_workers ?? ""}
                      placeholder="∞"
                      onChange={(e) => {
                        const next = [...laborTiers];
                        const raw = e.target.value.trim();
                        next[idx] = {
                          ...next[idx],
                          max_workers: raw === "" ? null : Number(raw),
                        };
                        setLaborTiers(next);
                      }}
                      className="h-8 w-24 rounded-lg border border-border bg-surface px-2 tabular-nums"
                    />
                  </td>
                  <td className="px-3 py-2">
                    <input
                      aria-label={`Mốc ${tier.tier} đơn giá hoa hồng`}
                      type="number"
                      min={0}
                      step={10000}
                      disabled={readOnly}
                      value={tier.rate_vnd}
                      onChange={(e) => {
                        const next = [...laborTiers];
                        next[idx] = { ...next[idx], rate_vnd: Number(e.target.value) };
                        setLaborTiers(next);
                      }}
                      className="h-8 w-36 rounded-lg border border-border bg-surface px-2 tabular-nums"
                    />
                  </td>
                  <td className="px-3 py-2 text-right font-semibold tabular-nums text-[var(--navy)]">
                    {formatKpiVnd(tier.rate_vnd)}/LĐ
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {!readOnly ? (
        <section className="flex flex-col gap-3 rounded-2xl border border-border bg-surface p-4 sm:flex-row sm:items-end sm:justify-between">
          <div className="min-w-0 flex-1 space-y-1">
            <label htmlFor="pol-change-note" className="block text-xs font-semibold text-[var(--navy)]">
              Ghi chú phiên bản Quy chế mới
            </label>
            <input
              id="pol-change-note"
              type="text"
              maxLength={1000}
              value={changeNote}
              onChange={(e) => setChangeNote(e.target.value)}
              placeholder="VD: Chuyển sang Bước 2 (Song song bảng công nhà máy) từ tháng 01/2027..."
              className="h-10 w-full rounded-xl border border-border bg-surface px-3 text-xs text-foreground"
            />
          </div>
          <Button type="submit" variant="primary" size="sm" loading={saving}>
            Lưu phiên bản Quy chế v{policy.version + 1}
          </Button>
        </section>
      ) : null}
    </form>
  );
}
