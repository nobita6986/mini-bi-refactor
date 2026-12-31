"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, ArrowLeftRight, CheckCircle2, History } from "lucide-react";

import type {
  WorkerPayrollMode,
  WorkerPayrollModeSnapshotResult,
  WorkerPayrollModeSwitchSnapshot,
  WorkerPayrollModeTransitionRecord,
} from "@/lib/workday-payroll/contract";
import { formatVnDate, formatVnDateTime } from "@/lib/vn-date-format";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { FormDialog } from "@/components/ui/form-dialog";
import { useNotify } from "@/components/ui/notify-provider";
import { StatusBanner } from "@/components/ui/status-banner";
import {
  formatVndDecimalText,
  payrollModeBadgeMeta,
} from "./workday-payroll-ui-model";
import styles from "./workday-payroll.module.css";

export function WorkerPayrollModeSwitchDialog({
  open,
  onOpenChange,
  workerEntryId,
  workerDisplayName,
  initialSnapshot = null,
  initialTransitions = null,
  onSwitched,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workerEntryId: string | null;
  workerDisplayName?: string | null;
  initialSnapshot?: WorkerPayrollModeSwitchSnapshot | null;
  initialTransitions?: WorkerPayrollModeTransitionRecord[] | null;
  onSwitched?: (result: {
    worker_entry_id: string;
    to_mode: "MONTHLY_ADVANCE" | "WEEKLY_PAYROLL";
    effective_from_date: string;
  }) => void | Promise<void>;
}) {
  const notify = useNotify();
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [snapshot, setSnapshot] =
    useState<WorkerPayrollModeSwitchSnapshot | null>(initialSnapshot);
  const [transitions, setTransitions] = useState<
    WorkerPayrollModeTransitionRecord[]
  >(initialTransitions ?? []);

  const [targetMode, setTargetMode] = useState<
    "MONTHLY_ADVANCE" | "WEEKLY_PAYROLL"
  >(initialSnapshot?.suggested_target_mode ?? "MONTHLY_ADVANCE");
  const [effectiveDate, setEffectiveDate] = useState<string>(
    initialSnapshot?.suggested_effective_from_date ?? "",
  );
  const [reasonNote, setReasonNote] = useState<string>("");
  const [confirmed, setConfirmed] = useState<boolean>(false);

  const loadSnapshot = useCallback(async (entryId: string) => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await fetch(
        `/api/workday-payroll/worker-payroll-mode/snapshot?worker_entry_id=${encodeURIComponent(entryId)}`,
        { method: "GET", credentials: "same-origin", cache: "no-store" },
      );
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        data?: WorkerPayrollModeSnapshotResult;
        message?: string;
      } | null;
      if (!res.ok || !json?.ok || !json.data?.snapshot) {
        setErrorMsg(
          json?.message ??
            "Không tải được ảnh chụp tình trạng trước khi chuyển chế độ lương.",
        );
        return;
      }
      const snap = json.data.snapshot;
      setSnapshot(snap);
      setTransitions(
        Array.isArray(json.data.recent_transitions)
          ? json.data.recent_transitions
          : [],
      );
      setTargetMode(snap.suggested_target_mode);
      setEffectiveDate(snap.suggested_effective_from_date);
      setReasonNote("");
      setConfirmed(false);
    } catch {
      setErrorMsg("Mất kết nối máy chủ khi tải dữ liệu chuyển chế độ lương.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open || !workerEntryId) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      if (initialSnapshot && initialSnapshot.worker_entry_id === workerEntryId) {
        setSnapshot(initialSnapshot);
        setTransitions(initialTransitions ?? []);
        setTargetMode(initialSnapshot.suggested_target_mode);
        setEffectiveDate(initialSnapshot.suggested_effective_from_date);
        return;
      }
      void loadSnapshot(workerEntryId);
    });
    return () => {
      cancelled = true;
    };
  }, [open, workerEntryId, initialSnapshot, initialTransitions, loadSnapshot]);

  const handleSubmit = async () => {
    if (!snapshot || !workerEntryId) return;
    if (!snapshot.can_switch) {
      setErrorMsg(
        "Còn hồ sơ đang mở cản trở việc chuyển chế độ. Vui lòng xử lý dứt điểm trước.",
      );
      return;
    }
    if (reasonNote.trim().length < 3) {
      setErrorMsg("Vui lòng nhập lý do chuyển chế độ tối thiểu 3 ký tự.");
      return;
    }
    if (!effectiveDate) {
      setErrorMsg("Vui lòng chọn ngày hiệu lực.");
      return;
    }
    if (!confirmed) {
      setErrorMsg("Vui lòng tích xác nhận đã rà soát tình trạng trước khi chuyển.");
      return;
    }

    setSubmitting(true);
    setErrorMsg(null);
    try {
      const res = await fetch(
        "/api/workday-payroll/worker-payroll-mode/switch",
        {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "content-type": "application/json",
            accept: "application/json",
          },
          body: JSON.stringify({
            worker_entry_id: workerEntryId,
            to_mode: targetMode,
            effective_from_date: effectiveDate,
            reason_note: reasonNote.trim(),
          }),
        },
      );
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        message?: string;
      } | null;
      if (!res.ok || !json?.ok) {
        setErrorMsg(json?.message ?? "Không thể chuyển chế độ lương cho NLĐ.");
        return;
      }
      notify.success({
        title: `Đã chuyển sang ${payrollModeBadgeMeta(targetMode).label}`,
        description: `Hiệu lực từ ${formatVnDate(effectiveDate)}.`,
      });
      if (onSwitched) {
        await onSwitched({
          worker_entry_id: workerEntryId,
          to_mode: targetMode,
          effective_from_date: effectiveDate,
        });
      }
      onOpenChange(false);
    } catch {
      setErrorMsg("Mất kết nối máy chủ khi lưu chuyển chế độ lương.");
    } finally {
      setSubmitting(false);
    }
  };

  const currentModeMeta = payrollModeBadgeMeta(
    (snapshot?.current_mode ?? "AUTO") as WorkerPayrollMode,
  );

  return (
    <FormDialog
      open={open}
      onOpenChange={(next) => {
        if (!submitting) onOpenChange(next);
      }}
      closeDisabled={submitting}
      dataTestId="worker-payroll-mode-switch-dialog"
      title="Chuyển chế độ lương (Tuần ↔ Tháng)"
      description={
        snapshot
          ? `${snapshot.display_name} (${snapshot.employee_code || snapshot.worker_code || "—"}) · ${snapshot.project_name || snapshot.project_id}`
          : workerDisplayName || undefined
      }
    >
      <div className="space-y-4">
        {errorMsg ? (
          <StatusBanner tone="error" role="alert">
            <p className="text-xs">{errorMsg}</p>
          </StatusBanner>
        ) : null}

        {loading && !snapshot ? (
          <p className="py-6 text-center text-sm text-muted">
            Đang tải ảnh chụp tình trạng lương &amp; ứng lương...
          </p>
        ) : snapshot ? (
          <>
            {/* Current Mode & Pre-Switch Snapshot Cards */}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-surface-muted/50 px-3 py-2.5 text-xs">
              <div className="flex items-center gap-2">
                <span className="font-semibold text-[var(--navy)]">
                  Chế độ hiện hành:
                </span>
                <StatusBadge
                  tone={currentModeMeta.tone}
                  dataTestId="mode-switch-current-mode-badge"
                >
                  {currentModeMeta.label}
                </StatusBadge>
              </div>
              {snapshot.payroll_mode_effective_from ? (
                <span className="text-muted">
                  Hiệu lực từ {formatVnDate(snapshot.payroll_mode_effective_from)}
                </span>
              ) : null}
            </div>

            <div
              className="grid grid-cols-1 gap-2.5 sm:grid-cols-2"
              data-testid="mode-switch-snapshot-grid"
            >
              <div className="rounded-xl border border-border bg-surface p-3 text-xs">
                <div className="text-muted">Đơn ứng lương đang mở</div>
                <div className="mt-1 text-base font-bold text-[var(--navy)]">
                  {snapshot.open_salary_advances_count} đơn
                </div>
                <div className="mt-0.5 text-[11px] text-muted">
                  Đã duyệt chưa chi:{" "}
                  <strong className="text-foreground">
                    {formatVndDecimalText(
                      String(snapshot.approved_unpaid_advances_vnd ?? 0),
                    )}
                  </strong>{" "}
                  ({snapshot.approved_unpaid_advances_count} đơn)
                </div>
              </div>

              <div className="rounded-xl border border-border bg-surface p-3 text-xs">
                <div className="text-muted">Lương tuần gần nhất</div>
                <div className="mt-1 font-bold text-[var(--navy)]">
                  {snapshot.latest_weekly_paid_period_label || "Chưa có đợt chi tuần"}
                </div>
                <div className="mt-0.5 text-[11px] text-muted">
                  {snapshot.latest_weekly_paid_subperiod_end_date
                    ? `Đã trả hết ngày ${formatVnDate(snapshot.latest_weekly_paid_subperiod_end_date)}`
                    : "Chưa phát sinh kỳ chi tuần"}{" "}
                  · Tổng:{" "}
                  <strong className="text-foreground">
                    {formatVndDecimalText(
                      String(snapshot.weekly_paid_total_vnd ?? 0),
                    )}
                  </strong>
                </div>
              </div>
            </div>

            {/* Blockers */}
            {!snapshot.can_switch && snapshot.blockers.length > 0 ? (
              <StatusBanner
                tone="error"
                title="Chưa thể chuyển chế độ lúc này"
                dataTestId="mode-switch-blockers-banner"
              >
                <ul className="list-disc pl-4 text-xs space-y-1">
                  {snapshot.blockers.map((b) => (
                    <li key={b.code}>{b.message}</li>
                  ))}
                </ul>
              </StatusBanner>
            ) : null}

            {/* Switch Controls */}
            <div className="space-y-3 rounded-xl border border-border p-3">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className={styles.field}>
                  <label htmlFor="mode-switch-target" className={styles.fieldLabel}>
                    Chế độ mục tiêu *
                  </label>
                  <select
                    id="mode-switch-target"
                    data-testid="mode-switch-target-select"
                    className={styles.control}
                    value={targetMode}
                    disabled={submitting || !snapshot.can_switch}
                    onChange={(e) =>
                      setTargetMode(
                        e.target.value as "MONTHLY_ADVANCE" | "WEEKLY_PAYROLL",
                      )
                    }
                  >
                    <option value="MONTHLY_ADVANCE">
                      Lương tháng (được Ứng lương)
                    </option>
                    <option value="WEEKLY_PAYROLL">
                      Lương tuần (không Ứng lương)
                    </option>
                  </select>
                </div>

                <div className={styles.field}>
                  <label htmlFor="mode-switch-date" className={styles.fieldLabel}>
                    Ngày hiệu lực (gợi ý tự động) *
                  </label>
                  <input
                    id="mode-switch-date"
                    data-testid="mode-switch-effective-date"
                    type="date"
                    className={styles.control}
                    value={effectiveDate}
                    disabled={submitting || !snapshot.can_switch}
                    onChange={(e) => setEffectiveDate(e.target.value)}
                  />
                </div>
              </div>

              <div className={styles.field}>
                <label htmlFor="mode-switch-reason" className={styles.fieldLabel}>
                  Lý do chuyển chế độ *
                </label>
                <textarea
                  id="mode-switch-reason"
                  data-testid="mode-switch-reason-input"
                  rows={2}
                  className="w-full rounded-xl border border-border bg-surface p-2.5 text-sm"
                  placeholder="VD: NLĐ xin chuyển từ Lương tuần sang Lương tháng theo đề xuất QLDA..."
                  value={reasonNote}
                  disabled={submitting || !snapshot.can_switch}
                  onChange={(e) => setReasonNote(e.target.value)}
                />
              </div>

              <label className="flex items-start gap-2 text-xs text-foreground cursor-pointer">
                <input
                  type="checkbox"
                  data-testid="mode-switch-confirm-checkbox"
                  checked={confirmed}
                  disabled={submitting || !snapshot.can_switch}
                  onChange={(e) => setConfirmed(e.target.checked)}
                  className="mt-0.5"
                />
                <span>
                  Tôi xác nhận đã đối chiếu số dư ứng lương / mốc công tuần ở trên;
                  lịch sử chuyển đổi sẽ được lưu bất biến.
                </span>
              </label>

              <div className="flex justify-end gap-2 pt-1">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={submitting}
                  onClick={() => onOpenChange(false)}
                >
                  Đóng
                </Button>
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  loading={submitting}
                  disabled={!snapshot.can_switch || !confirmed || reasonNote.trim().length < 3}
                  data-testid="mode-switch-submit-btn"
                  onClick={() => void handleSubmit()}
                >
                  <ArrowLeftRight className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Xác nhận chuyển chế độ</span>
                </Button>
              </div>
            </div>

            {/* Transition History Log */}
            <div className="space-y-2" data-testid="mode-switch-history-section">
              <div className="flex items-center gap-1.5 text-xs font-bold text-[var(--navy)]">
                <History className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Lịch sử chuyển chế độ ({transitions.length})</span>
              </div>
              {transitions.length === 0 ? (
                <p className="text-xs text-muted">
                  Chưa có lần chuyển đổi chế độ lương nào cho NLĐ này.
                </p>
              ) : (
                <ul className="space-y-1.5 max-h-44 overflow-y-auto pr-1">
                  {transitions.map((t) => (
                    <li
                      key={t.transition_id}
                      className="rounded-lg border border-border/80 bg-surface-muted/40 px-3 py-2 text-xs"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-1">
                        <span className="font-semibold text-[var(--navy)]">
                          {payrollModeBadgeMeta(t.from_mode as WorkerPayrollMode).label}{" "}
                          → {payrollModeBadgeMeta(t.to_mode).label}
                        </span>
                        <span className="text-[11px] text-muted">
                          Hiệu lực {formatVnDate(t.effective_from_date)}
                        </span>
                      </div>
                      <p className="mt-0.5 text-foreground">{t.reason_note}</p>
                      <div className="mt-0.5 text-[11px] text-muted">
                        {t.changed_by_name || "Kế toán"} · {formatVnDateTime(t.created_at)}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </>
        ) : (
          <div className="flex items-center gap-2 py-4 text-xs text-muted">
            <AlertTriangle className="h-4 w-4 text-amber-600" aria-hidden="true" />
            <span>Chọn một người lao động để xem tình trạng chuyển chế độ.</span>
          </div>
        )}
      </div>
    </FormDialog>
  );
}

export function WorkerPayrollModeBadge({
  mode,
}: {
  mode: WorkerPayrollMode | string | null | undefined;
}) {
  const meta = payrollModeBadgeMeta((mode ?? "AUTO") as WorkerPayrollMode);
  return (
    <StatusBadge tone={meta.tone}>
      {mode === "WEEKLY_PAYROLL" ? (
        <CheckCircle2 className="mr-1 h-3 w-3" aria-hidden="true" />
      ) : null}
      {meta.label}
    </StatusBadge>
  );
}
