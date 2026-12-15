"use client";

import { useState } from "react";
import { CheckCircle2, Download } from "lucide-react";

import { formatVnDate } from "@/lib/vn-date-format";
import { StatusBadge } from "@/components/ui/badge";
import { Button, buttonClasses } from "@/components/ui/button";
import { useNotify } from "@/components/ui/notify-provider";
import { StatusBanner } from "@/components/ui/status-banner";
import {
  extractScenarioBadgesFromReconItem,
  formatApprovalAmountVnd,
  formatReconBatchStatusLabel,
  resolveReconItemBiSummary,
  summarizePartnerRowsForWorker,
  WORKDAY_RECON_DECISION_META,
  type WorkdayReconDecisionCode,
  type WorkdayReconDetailPayload,
  type WorkdayReconItemView,
} from "./approval-hub-ui-model";
import styles from "./approval-hub.module.css";

function formatNum(v: unknown): string {
  if (v === null || v === undefined || v === "") return "—";
  const n = Number(v);
  if (!Number.isFinite(n)) return "—";
  return Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/\.?0+$/, "");
}

function ItemReviewForm({
  requestId,
  item,
  onSaved,
}: {
  requestId: string;
  item: WorkdayReconItemView;
  onSaved: () => void;
}) {
  const notify = useNotify();
  const [decision, setDecision] = useState<WorkdayReconDecisionCode>(
    item.decision_code === "PENDING" ? "FORWARD_PARTNER" : item.decision_code,
  );
  const [compAmount, setCompAmount] = useState<string>(
    Number(item.compensation_amount_vnd || 0) > 0
      ? String(Math.round(Number(item.compensation_amount_vnd)))
      : "",
  );
  const [note, setNote] = useState<string>(item.decision_note ?? "");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const handleSave = async () => {
    const compNum = decision === "COMPENSATE" ? Math.round(Number(compAmount || 0)) : 0;
    if (decision === "COMPENSATE" && (!Number.isFinite(compNum) || compNum <= 0)) {
      setErr("Khi chọn Chi bù công (COMPENSATE), số tiền chi bù phải lớn hơn 0.");
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      const res = await fetch(
        `/api/approvals/requests/${encodeURIComponent(requestId)}/recon-items/${encodeURIComponent(item.item_id)}`,
        {
          method: "PATCH",
          credentials: "same-origin",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({
            decision_code: decision,
            compensation_amount_vnd: compNum,
            decision_note: note.trim() || null,
          }),
        },
      );
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        message?: string;
      } | null;
      if (!res.ok || !json?.ok) {
        setErr(json?.message ?? "Không lưu được kết luận đối soát.");
        return;
      }
      notify.success({ title: "Đã lưu kết luận đối soát công" });
      onSaved();
    } catch {
      setErr("Mất kết nối khi lưu kết luận đối soát.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="space-y-2 rounded-xl border border-primary/25 bg-[var(--selected-bg)] p-3"
      data-testid={`recon-review-form-${item.item_id}`}
    >
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <div className={styles.filterField}>
          <label className={styles.filterLabel}>Kết luận Kế toán</label>
          <select
            className={styles.filterControl}
            value={decision}
            disabled={busy}
            onChange={(e) => setDecision(e.target.value as WorkdayReconDecisionCode)}
          >
            <option value="FORWARD_PARTNER">Chuyển đối tác xác minh (0 đ)</option>
            <option value="REJECT">Từ chối / Bảo lưu bảng công (0 đ)</option>
            <option value="COMPENSATE">Chi bù công cho NLĐ (&gt; 0 đ → BoD duyệt)</option>
            <option value="NEED_INFO">Yêu cầu bổ sung chứng từ (0 đ)</option>
          </select>
        </div>

        <div className={styles.filterField}>
          <label className={styles.filterLabel}>Số tiền chi bù (VNĐ)</label>
          <input
            type="number"
            min={0}
            step={1000}
            className={styles.filterControl}
            disabled={busy || decision !== "COMPENSATE"}
            placeholder={decision === "COMPENSATE" ? "VD: 350000" : "0 (không chi bù)"}
            value={decision === "COMPENSATE" ? compAmount : "0"}
            onChange={(e) => setCompAmount(e.target.value)}
          />
        </div>
      </div>

      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <input
          type="text"
          className={styles.filterControl}
          placeholder="Ghi chú kết luận gửi QLDA / BoD..."
          value={note}
          disabled={busy}
          onChange={(e) => setNote(e.target.value)}
        />
        <Button
          type="button"
          variant="primary"
          size="sm"
          loading={busy}
          data-testid={`recon-save-item-${item.item_id}`}
          onClick={() => void handleSave()}
        >
          <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Lưu kết luận</span>
        </Button>
      </div>

      {err ? <p className="text-xs font-medium text-rose-700 dark:text-rose-300">{err}</p> : null}
    </div>
  );
}

export function ApprovalReconComparisonSection({
  requestId,
  requestStatus,
  reconData,
  loading,
  errorMsg,
  onMutated,
}: {
  requestId: string;
  requestStatus: string;
  reconData: WorkdayReconDetailPayload | null;
  loading: boolean;
  errorMsg: string | null;
  onMutated: () => void;
}) {
  if (loading && !reconData) {
    return (
      <section className="rounded-xl border border-border bg-surface-muted p-3 text-xs text-muted">
        Đang tải dữ liệu đối chiếu 2 cột (BI vs Bảng công gốc)...
      </section>
    );
  }
  if (errorMsg) {
    return (
      <StatusBanner tone="error">
        <p className="text-xs">{errorMsg}</p>
      </StatusBanner>
    );
  }
  if (!reconData) return null;

  const canActOnItems =
    reconData.can_review_items &&
    (requestStatus === "IN_PROGRESS" || requestStatus === "CHANGES_REQUESTED");
  const batchStatusLabel = formatReconBatchStatusLabel(reconData.batch_status);

  return (
    <section
      data-testid="approval-recon-comparison-section"
      className="space-y-3 rounded-xl border border-border bg-surface-muted p-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-xs font-bold uppercase tracking-wider text-[var(--navy)]">
            Đối chiếu chứng từ 2 cột · BI vs Bảng công gốc ({reconData.items.length} NLĐ)
          </h3>
          {reconData.period ? (
            <p className="text-[11px] text-muted">
              Kỳ: <strong>{reconData.period.label || reconData.period.period_code}</strong>
              {batchStatusLabel ? ` · Lô bảng công: ${batchStatusLabel}` : ""}
            </p>
          ) : null}
        </div>
        {reconData.can_export_partner ? (
          <a
            href={`/api/approvals/requests/${encodeURIComponent(requestId)}/partner-export`}
            download
            data-testid="recon-partner-export-link"
            className={buttonClasses({ variant: "outline", size: "sm" })}
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Xuất Excel gửi đối tác</span>
          </a>
        ) : null}
      </div>

      {reconData.items.map((item) => {
        const bi = reconData.bi_context_by_worker?.[item.worker_id] ?? null;
        const biSummary = resolveReconItemBiSummary(item, bi);
        const partnerSummary = summarizePartnerRowsForWorker(
          reconData.partner_rows_by_worker?.[item.worker_id],
        );
        const policy =
          reconData.policy_by_item?.[item.item_id] ??
          item.policy_snapshot_json ??
          null;
        const decisionMeta =
          WORKDAY_RECON_DECISION_META[item.decision_code] ??
          WORKDAY_RECON_DECISION_META.PENDING;
        const scenarios = extractScenarioBadgesFromReconItem(item);

        return (
          <div
            key={item.item_id}
            data-testid={`recon-item-card-${item.item_id}`}
            className="space-y-2.5 rounded-xl border border-border bg-surface p-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-bold text-[var(--navy)]">
                  {item.worker_name || bi?.full_name || item.worker_id}
                </span>
                {(item.worker_code || bi?.worker_code) ? (
                  <span className="font-mono text-xs text-muted">
                    ({item.worker_code || bi?.worker_code})
                  </span>
                ) : null}
                {item.is_stale ? (
                  <StatusBadge tone="neutral">Dữ liệu bảng công đã thay thế</StatusBadge>
                ) : null}
              </div>
              <StatusBadge tone={decisionMeta.tone}>{decisionMeta.label}</StatusBadge>
            </div>

            {scenarios.length > 0 ? (
              <div className="flex flex-wrap items-center gap-1.5">
                {scenarios.map((code) => (
                  <StatusBadge key={code} tone="info">
                    {code}
                  </StatusBadge>
                ))}
              </div>
            ) : null}

            {/* 2-Column Evidence Grid */}
            <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
              {/* Column 1: BI Data */}
              <div className="space-y-1.5 rounded-lg border border-border/80 bg-surface-muted p-2.5 text-xs">
                <p className="font-bold text-[var(--navy)]">Cột 1 · Dữ liệu hệ thống BI</p>
                <div className="grid grid-cols-2 gap-1.5">
                  <span className="text-muted">Hình thức đợt làm:</span>
                  <span className="font-medium">{biSummary.assignmentKind ?? "—"}</span>
                  <span className="text-muted">Ngày vào / nghỉ BI:</span>
                  <span className="font-mono">
                    {formatVnDate(biSummary.joinDate, "—")} →{" "}
                    {formatVnDate(biSummary.leaveDate, "Đang làm")}
                  </span>
                  <span className="text-muted">Chấm công BI:</span>
                  <span className="font-semibold">
                    {formatNum(biSummary.attendanceDays)} ngày
                  </span>
                </div>
                <div className="border-t border-border/60 pt-1.5">
                  <span className="text-muted">Lý do đề xuất: </span>
                  <span className="font-medium text-foreground">{item.reason_text}</span>
                  {item.note ? <p className="mt-0.5 text-muted">Ghi chú: {item.note}</p> : null}
                </div>
              </div>

              {/* Column 2: Partner Payroll Rows (ALL detail rows + combined summary) */}
              <div className="space-y-1.5 rounded-lg border border-border/80 bg-surface-muted p-2.5 text-xs">
                <p className="font-bold text-[var(--navy)]">
                  Cột 2 · Bảng công gốc đối tác ({partnerSummary.rowCount} dòng)
                </p>
                {partnerSummary.rowCount === 0 ? (
                  <p className="text-amber-700 dark:text-amber-300">
                    Chưa có dòng khớp trên bảng công đối tác trong kỳ này.
                  </p>
                ) : (
                  <div className="space-y-1.5">
                    {partnerSummary.rows.map((pr, idx) => (
                      <div
                        key={pr.row_id ?? `${idx}`}
                        className="rounded-md border border-border/60 bg-surface p-2"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-1 font-medium">
                          <span>
                            {pr.sheet_name || "Bảng công"} · Dòng #{pr.row_index ?? idx + 1}
                          </span>
                          <span className="text-[11px] text-muted">{pr.match_tier ?? ""}</span>
                        </div>
                        <div className="mt-1 grid grid-cols-3 gap-1 font-mono text-[11px]">
                          <span>Trước: {formatNum(pr.prev_month_workdays)}</span>
                          <span>HC: {formatNum(pr.hc_workdays)}</span>
                          <span>CN: {formatNum(pr.cn_workdays)}</span>
                          <span>Lễ: {formatNum(pr.holiday_workdays)}</span>
                          <span className="font-bold">Tổng: {formatNum(pr.total_workdays)}</span>
                          <span>Giờ: {formatNum(pr.total_hours)}h</span>
                        </div>
                      </div>
                    ))}
                    {partnerSummary.rowCount > 1 ? (
                      <div
                        data-testid={`recon-partner-combined-${item.item_id}`}
                        className="rounded-md border border-primary/30 bg-[var(--selected-bg)] p-2 font-mono text-[11px] font-bold text-[var(--navy)]"
                      >
                        Tổng hợp ({partnerSummary.rowCount} dòng): Trước{" "}
                        {formatNum(partnerSummary.totalPrevMonthWorkdays)} · HC{" "}
                        {formatNum(partnerSummary.totalHcWorkdays)} · CN{" "}
                        {formatNum(partnerSummary.totalCnWorkdays)} · Lễ{" "}
                        {formatNum(partnerSummary.totalHolidayWorkdays)} · Tổng công{" "}
                        {formatNum(partnerSummary.totalWorkdays)} ·{" "}
                        {formatNum(partnerSummary.totalHours)}h
                      </div>
                    ) : null}
                  </div>
                )}
              </div>
            </div>

            {/* Policy Applied */}
            {policy && Object.keys(policy).length > 0 ? (
              <div className="rounded-lg border border-border/70 bg-surface p-2 text-[11px] text-muted">
                <span className="font-semibold text-[var(--navy)]">Chính sách áp dụng: </span>
                {policy.cutoff_start_day !== undefined
                  ? `Chốt từ ngày ${String(policy.cutoff_start_day)}`
                  : ""}
                {policy.carryover_prev_month_days !== undefined
                  ? ` · Gối ${String(policy.carryover_prev_month_days)} ngày`
                  : ""}
                {policy.daily_standard_rate_vnd !== undefined &&
                policy.daily_standard_rate_vnd !== null
                  ? ` · Đơn giá chuẩn ${formatApprovalAmountVnd(Number(policy.daily_standard_rate_vnd)) ?? ""}`
                  : ""}
              </div>
            ) : null}

            {/* Accountant Decision Form vs Read-only Conclusion */}
            {canActOnItems && !item.is_stale ? (
              <ItemReviewForm
                requestId={requestId}
                item={item}
                onSaved={onMutated}
              />
            ) : (
              <div className="text-xs text-muted">
                <span>Kết luận: </span>
                <strong className="text-foreground">{decisionMeta.label}</strong>
                {Number(item.compensation_amount_vnd || 0) > 0 ? (
                  <span className="ml-2 font-semibold text-emerald-700 dark:text-emerald-300">
                    · Chi bù {formatApprovalAmountVnd(item.compensation_amount_vnd)}
                  </span>
                ) : null}
                {item.decision_note ? <span> · {item.decision_note}</span> : null}
              </div>
            )}
          </div>
        );
      })}
    </section>
  );
}
