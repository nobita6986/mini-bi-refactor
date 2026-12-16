"use client";

import { useState, type FormEvent } from "react";
import { AlertTriangle, Plus, ShieldAlert } from "lucide-react";

import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useNotify } from "@/components/ui/notify-provider";
import {
  formatKpiScore,
  getAdjustmentKindMeta,
  getViolationClauseLabel,
  resolveTelesaleKpiErrorMessage,
  type TelesaleAdjustmentKind,
  type TelesaleKpiAccess,
  type TelesaleKpiAdjustment,
  type TelesaleKpiMonthlySnapshot,
  type TelesaleViolationClause,
} from "@/lib/kpi/telesale-kpi-types";
import { formatVnDate, formatVnDateTime } from "@/lib/vn-date-format";

type ApiEnvelope<T> = {
  ok?: boolean;
  data?: T;
  code?: string;
  error?: string;
};

const VIOLATION_CLAUSES: readonly TelesaleViolationClause[] = [
  "CLAUSE_A_ETHICS_HARM",
  "CLAUSE_B_CONFLICT_INTEREST",
  "CLAUSE_C_NDA_NONCOMPETE",
  "CLAUSE_D_ABUSE_AUTHORITY",
];

export function TelesaleKpiAdjustmentsTab({
  access,
  periodMonth,
  snapshots,
  adjustments,
  defaultTargetUserId,
  onReload,
}: {
  access: TelesaleKpiAccess;
  periodMonth: string;
  snapshots: TelesaleKpiMonthlySnapshot[];
  adjustments: TelesaleKpiAdjustment[];
  defaultTargetUserId: string;
  onReload: () => Promise<void>;
}) {
  const notify = useNotify();
  const [targetUserId, setTargetUserId] = useState(
    defaultTargetUserId || snapshots[0]?.app_user_id || "",
  );
  const [kind, setKind] = useState<TelesaleAdjustmentKind>("DISCIPLINE_PENALTY");
  const [businessDate, setBusinessDate] = useState("");
  const [pointsDelta, setPointsDelta] = useState("-5");
  const [violationClause, setViolationClause] =
    useState<TelesaleViolationClause>("CLAUSE_A_ETHICS_HARM");
  const [reason, setReason] = useState("");
  const [referenceCode, setReferenceCode] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const effectiveTarget = targetUserId || snapshots[0]?.app_user_id || "";
  const isForfeit = kind === "BONUS_FORFEITED_VIOLATION";
  const isForfeitAction =
    kind === "BONUS_FORFEITED_VIOLATION" || kind === "BONUS_FORFEIT_REVERSAL";

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!effectiveTarget) {
      setFormError("Vui lòng chọn nhân sự Telesale.");
      return;
    }
    if (reason.trim().length < 3) {
      setFormError("Vui lòng nhập lý do minh bạch (tối thiểu 3 ký tự).");
      return;
    }
    const numericDelta = isForfeitAction ? 0 : Number(pointsDelta);
    if (!Number.isFinite(numericDelta) || numericDelta < -100 || numericDelta > 100) {
      setFormError("Điểm điều chỉnh phải nằm trong khoảng -100 đến +100.");
      return;
    }

    setSubmitting(true);
    setFormError(null);
    try {
      const response = await fetch("/api/kpi/telesale/adjustments", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify({
          target_app_user_id: effectiveTarget,
          period_month: periodMonth,
          business_date: businessDate.trim() || null,
          adjustment_kind: kind,
          points_delta: numericDelta,
          violation_clause: isForfeit ? violationClause : null,
          reason: reason.trim(),
          reference_code: referenceCode.trim() || null,
        }),
      });
      const json = (await response.json().catch(() => null)) as ApiEnvelope<unknown> | null;
      if (!response.ok || !json?.ok) {
        const msg = resolveTelesaleKpiErrorMessage(json?.code ?? json?.error);
        setFormError(msg);
        notify.error({ title: "Chưa ghi nhận được điều chỉnh", description: msg });
        return;
      }
      notify.success({
        title: "Đã ghi nhận điều chỉnh minh bạch",
        description: "Điểm KPI và thưởng tháng đã được tự động cập nhật theo bản ghi mới.",
      });
      setReason("");
      setReferenceCode("");
      setBusinessDate("");
      await onReload();
    } catch {
      const msg = "Không kết nối được máy chủ.";
      setFormError(msg);
      notify.error({ title: "Lỗi kết nối", description: msg });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-5">
      {access.can_manage_kpi && snapshots.length > 0 ? (
        <section className="rounded-2xl border border-border bg-surface p-4 space-y-4">
          <div className="flex items-center gap-2">
            <ShieldAlert className="h-4 w-4 text-primary" aria-hidden="true" />
            <div>
              <h2 className="text-sm font-semibold text-[var(--navy)]">
                Ghi nhận điều chỉnh minh bạch / Kỷ luật tác phong
              </h2>
              <p className="text-xs text-muted">
                Mọi thao tác cộng/trừ điểm hoặc cắt thưởng đều lưu nhật ký bất biến, nhân sự Telesale nhìn thấy lý do và người ký duyệt.
              </p>
            </div>
          </div>

          <form onSubmit={(e) => void handleSubmit(e)} className="space-y-3.5">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div className="space-y-1">
                <label htmlFor="adj-target" className="block text-xs font-semibold text-[var(--navy)]">
                  Nhân sự Telesale
                </label>
                <select
                  id="adj-target"
                  name="target_app_user_id"
                  value={effectiveTarget}
                  onChange={(e) => setTargetUserId(e.target.value)}
                  className="h-10 w-full rounded-xl border border-border bg-surface px-3 text-xs text-foreground"
                >
                  {snapshots.map((s) => (
                    <option key={s.app_user_id} value={s.app_user_id}>
                      {s.display_name || s.app_user_id}
                      {s.employee_code ? ` (${s.employee_code})` : ""}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1">
                <label htmlFor="adj-kind" className="block text-xs font-semibold text-[var(--navy)]">
                  Loại ghi nhận
                </label>
                <select
                  id="adj-kind"
                  name="adjustment_kind"
                  value={kind}
                  onChange={(e) => {
                    const next = e.target.value as TelesaleAdjustmentKind;
                    setKind(next);
                    if (next === "DISCIPLINE_PENALTY") setPointsDelta("-5");
                    else if (next === "MANUAL_SCORE_DELTA") setPointsDelta("5");
                    else setPointsDelta("0");
                    setFormError(null);
                  }}
                  className="h-10 w-full rounded-xl border border-border bg-surface px-3 text-xs text-foreground"
                >
                  <option value="DISCIPLINE_PENALTY">Trừ điểm kỷ luật / tác phong (-5đ/lần)</option>
                  <option value="MANUAL_SCORE_DELTA">Cộng/trừ điểm điều chỉnh minh bạch</option>
                  {access.can_admin_policy ? (
                    <>
                      <option value="BONUS_FORFEITED_VIOLATION">
                        Cắt toàn bộ thưởng (Vi phạm nghiêm trọng a/b/c/d)
                      </option>
                      <option value="BONUS_FORFEIT_REVERSAL">
                        Gỡ quyết định cắt thưởng
                      </option>
                    </>
                  ) : null}
                </select>
              </div>

              {!isForfeitAction ? (
                <div className="space-y-1">
                  <label htmlFor="adj-points" className="block text-xs font-semibold text-[var(--navy)]">
                    Số điểm cộng/trừ
                  </label>
                  <input
                    id="adj-points"
                    name="points_delta"
                    type="number"
                    step="0.5"
                    min={-100}
                    max={100}
                    required
                    value={pointsDelta}
                    onChange={(e) => setPointsDelta(e.target.value)}
                    className="h-10 w-full rounded-xl border border-border bg-surface px-3 text-xs tabular-nums text-foreground"
                  />
                </div>
              ) : null}

              <div className="space-y-1">
                <label htmlFor="adj-date" className="block text-xs font-semibold text-[var(--navy)]">
                  Ngày phát sinh <span className="font-normal text-muted">(trống = cả tháng)</span>
                </label>
                <input
                  id="adj-date"
                  name="business_date"
                  type="date"
                  value={businessDate}
                  onChange={(e) => setBusinessDate(e.target.value)}
                  className="h-10 w-full rounded-xl border border-border bg-surface px-3 text-xs text-foreground"
                />
              </div>
            </div>

            {isForfeit ? (
              <div className="space-y-2 rounded-xl border border-rose-500/40 bg-rose-500/5 p-3">
                <div className="flex items-start gap-2 text-xs text-rose-900 dark:text-rose-200">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>
                    Quyết định này sẽ đặt <strong>toàn bộ thưởng KPI công việc, hoa hồng LĐ và thưởng nóng ngày của kỳ {periodMonth.slice(0, 7)} về 0 ₫</strong>.
                  </span>
                </div>
                <div className="space-y-1">
                  <label htmlFor="adj-clause" className="block text-xs font-semibold text-[var(--navy)]">
                    Điều khoản vi phạm (Quy chế KPI Sale 2026)
                  </label>
                  <select
                    id="adj-clause"
                    name="violation_clause"
                    value={violationClause}
                    onChange={(e) => setViolationClause(e.target.value as TelesaleViolationClause)}
                    className="h-10 w-full rounded-xl border border-border bg-surface px-3 text-xs text-foreground"
                  >
                    {VIOLATION_CLAUSES.map((clause) => (
                      <option key={clause} value={clause}>
                        {getViolationClauseLabel(clause)}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            ) : null}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="sm:col-span-2 space-y-1">
                <label htmlFor="adj-reason" className="block text-xs font-semibold text-[var(--navy)]">
                  Lý do / Biên bản minh bạch <span className="text-rose-600">*</span>
                </label>
                <input
                  id="adj-reason"
                  name="reason"
                  type="text"
                  required
                  minLength={3}
                  maxLength={1000}
                  value={reason}
                  onChange={(e) => {
                    setReason(e.target.value);
                    setFormError(null);
                  }}
                  placeholder="VD: Miễn trừ phạt đi muộn do đi công tác dự án có xác nhận QLDA..."
                  className="h-10 w-full rounded-xl border border-border bg-surface px-3 text-xs text-foreground"
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="adj-ref" className="block text-xs font-semibold text-[var(--navy)]">
                  Mã biên bản / Văn bản <span className="font-normal text-muted">(tùy chọn)</span>
                </label>
                <input
                  id="adj-ref"
                  name="reference_code"
                  type="text"
                  maxLength={120}
                  value={referenceCode}
                  onChange={(e) => setReferenceCode(e.target.value)}
                  placeholder="VD: BB-2026-12-01"
                  className="h-10 w-full rounded-xl border border-border bg-surface px-3 text-xs text-foreground"
                />
              </div>
            </div>

            {formError ? (
              <p role="alert" className="text-xs font-medium text-rose-600 dark:text-rose-300">
                {formError}
              </p>
            ) : null}

            <div className="flex justify-end">
              <Button type="submit" variant={isForfeit ? "danger" : "primary"} size="sm" loading={submitting}>
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Ghi nhận &amp; Tính lại KPI</span>
              </Button>
            </div>
          </form>
        </section>
      ) : null}

      {/* Audit Ledger Table */}
      <section className="rounded-2xl border border-border bg-surface overflow-hidden">
        <div className="border-b border-border px-4 py-3">
          <h3 className="text-sm font-semibold text-[var(--navy)]">
            Nhật ký điều chỉnh &amp; kỷ luật kỳ {periodMonth.slice(0, 7)} ({adjustments.length})
          </h3>
        </div>
        {adjustments.length === 0 ? (
          <p className="p-6 text-center text-xs text-muted">
            Chưa có bản ghi điều chỉnh hay kỷ luật nào trong kỳ này.
          </p>
        ) : (
          <div
            tabIndex={0}
            role="region"
            aria-label="Bảng nhật ký điều chỉnh KPI"
            className="overflow-x-auto"
          >
            <table className="w-full border-collapse text-left text-xs">
              <thead className="bg-surface-muted/80 text-[11px] font-semibold uppercase tracking-wide text-muted">
                <tr className="border-b border-border">
                  <th scope="col" className="px-3.5 py-2.5">Nhân sự</th>
                  <th scope="col" className="px-3 py-2.5">Ngày</th>
                  <th scope="col" className="px-3 py-2.5">Loại ghi nhận</th>
                  <th scope="col" className="px-3 py-2.5 text-right">Điểm</th>
                  <th scope="col" className="px-3 py-2.5">Lý do &amp; Điều khoản</th>
                  <th scope="col" className="px-3.5 py-2.5">Người ghi nhận</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/70">
                {adjustments.map((adj) => {
                  const meta = getAdjustmentKindMeta(adj.adjustment_kind);
                  return (
                    <tr key={adj.adjustment_id}>
                      <th scope="row" className="px-3.5 py-2.5 font-semibold text-[var(--navy)] whitespace-nowrap">
                        {adj.target_name || adj.app_user_id}
                      </th>
                      <td className="px-3 py-2.5 whitespace-nowrap text-muted">
                        {adj.business_date ? formatVnDate(adj.business_date) : "Cả tháng"}
                      </td>
                      <td className="px-3 py-2.5">
                        <StatusBadge tone={meta.tone}>{meta.label}</StatusBadge>
                      </td>
                      <td className="px-3 py-2.5 text-right font-bold tabular-nums">
                        {Number(adj.points_delta) > 0 ? "+" : ""}
                        {formatKpiScore(adj.points_delta)}đ
                      </td>
                      <td className="px-3 py-2.5">
                        <p className="text-foreground">{adj.reason}</p>
                        {adj.violation_clause ? (
                          <p className="mt-0.5 text-[11px] text-rose-700 dark:text-rose-300">
                            {getViolationClauseLabel(adj.violation_clause)}
                          </p>
                        ) : null}
                        {adj.reference_code ? (
                          <p className="text-[11px] text-muted">Mã BB: {adj.reference_code}</p>
                        ) : null}
                      </td>
                      <td className="px-3.5 py-2.5 whitespace-nowrap text-muted">
                        <span className="block font-medium text-foreground">
                          {adj.created_by_name || "Quản trị"}
                        </span>
                        <span className="text-[11px]">{formatVnDateTime(adj.created_at)}</span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
