"use client";

import { Dialog } from "radix-ui";
import { useEffect, useId, useRef, useState } from "react";

import { WORKER_TRANSFER_NOTIFICATIONS_CHANGED_EVENT } from "@/components/app-shell/transfer-notifications-control";
import { StatusBadge, submissionStateBadgeProps } from "@/components/ui/badge";
import { buttonClasses } from "@/components/ui/button";
import {
  DATA_TABLE_CLASS,
  DATA_TABLE_HEAD_CLASS,
  DATA_TABLE_ROW_CLASS,
  DATA_TABLE_TD_CLASS,
  DATA_TABLE_TH_CLASS,
  DataTableContainer,
  RowActionCluster,
} from "@/components/ui/data-table";
import { useNotify } from "@/components/ui/notify-provider";
import {
  intakeConfirmationStatusUiLabel,
  workerEpisodeWorkStatusLabel,
} from "@/lib/direct-entry/display-labels";
import {
  projectCancelPendingIntakeResult,
  projectIntakeBatchDetail,
  type CancelPendingIntakeResult,
  type IntakeBatchDetail,
  type IntakeBatchEntryItem,
} from "@/lib/direct-entry/intake-batches-contract";
import { shortRef } from "@/lib/direct-entry/submission-lifecycle";
import { workerStatusLabel } from "@/lib/direct-entry/worker-operations-model";
import { formatVnDate, formatVnDateTime } from "@/lib/vn-date-format";

import styles from "./worker-operations.module.css";

const API = "/api/direct-entry";

export type CancelPendingIntakeTarget = {
  submissionId: string;
  entryId: string | null;
  workerName?: string | null;
  employeeCode?: string | null;
  projectDisplay?: string | null;
  pendingCountInBatch: number;
  siblingPendingCount: number;
  defaultMode: "single" | "batch";
};

function makeIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return "cancel_pending_" + crypto.randomUUID();
  }
  return "cancel_pending_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 10);
}

function cancelConflictMessage(code: string | null): string {
  switch (code) {
    case "INTAKE_NOT_PENDING_CONFIRMATION":
      return "Hồ sơ này đã được xác nhận tiếp nhận ở dự án nên không thể hủy đợt chờ.";
    case "INTAKE_NO_PENDING_ENTRIES":
      return "Đợt nhập này không còn hồ sơ nào ở trạng thái Chờ xác nhận để hủy.";
    case "INTAKE_ALREADY_VOIDED":
      return "Hồ sơ này đã được hủy trước đó.";
    case "INTAKE_HAS_APPROVED_SALARY_ADVANCE":
      return "Không thể hủy vì có đề nghị ứng lương đã được duyệt trên đợt làm việc này.";
    case "INTAKE_BATCH_NOT_SUBMITTED":
      return "Chỉ hủy được đợt nhập đã gửi chính thức đang có hồ sơ Chờ xác nhận.";
    default:
      return "Trạng thái hồ sơ đã thay đổi ở nơi khác. Vui lòng tải lại danh sách rồi thử lại.";
  }
}

export function CancelPendingIntakeDialog({
  target,
  openerRef,
  onClose,
  onCancelled,
}: {
  target: CancelPendingIntakeTarget | null;
  openerRef?: React.RefObject<HTMLElement | null>;
  onClose: () => void;
  onCancelled: (result: CancelPendingIntakeResult) => void;
}) {
  const targetKey = target ? `${target.submissionId}:${target.entryId ?? "all"}:${target.defaultMode}` : "closed";
  return (
    <CancelPendingIntakeDialogBody
      key={targetKey}
      target={target}
      openerRef={openerRef}
      onClose={onClose}
      onCancelled={onCancelled}
    />
  );
}

function CancelPendingIntakeDialogBody({
  target,
  openerRef,
  onClose,
  onCancelled,
}: {
  target: CancelPendingIntakeTarget | null;
  openerRef?: React.RefObject<HTMLElement | null>;
  onClose: () => void;
  onCancelled: (result: CancelPendingIntakeResult) => void;
}) {
  const notify = useNotify();
  const reasonId = useId();
  const [mode, setMode] = useState<"single" | "batch">(() =>
    target?.entryId ? target.defaultMode : "batch",
  );
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const inFlightRef = useRef(false);
  const idempotencyKeyRef = useRef<string>(makeIdempotencyKey());

  const open = target !== null;
  const canChooseScope = Boolean(target && target.entryId !== null && target.siblingPendingCount > 0);
  const effectiveEntryId = target
    ? mode === "single" && target.entryId !== null
      ? target.entryId
      : null
    : null;
  const totalPendingInBatch = target
    ? target.entryId !== null
      ? target.siblingPendingCount + 1
      : Math.max(1, target.pendingCountInBatch)
    : 0;

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!target || busy || inFlightRef.current) return;

    const trimmed = reason.trim();
    if (trimmed.length < 3) {
      setErrorMsg("Vui lòng nhập lý do hủy tối thiểu 3 ký tự.");
      return;
    }
    if (trimmed.length > 2000) {
      setErrorMsg("Lý do hủy không được vượt quá 2000 ký tự.");
      return;
    }

    inFlightRef.current = true;
    setBusy(true);
    setErrorMsg(null);

    const idemKey = idempotencyKeyRef.current || makeIdempotencyKey();
    idempotencyKeyRef.current = idemKey;

    try {
      const response = await fetch(
        `${API}/intake-batches/${encodeURIComponent(target.submissionId)}/cancel-pending`,
        {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "content-type": "application/json",
            accept: "application/json",
            "idempotency-key": idemKey,
          },
          body: JSON.stringify({
            entry_id: effectiveEntryId,
            reason: trimmed,
            idempotency_key: idemKey,
          }),
        },
      );

      let payload: Record<string, unknown> | null = null;
      try {
        const parsed = await response.json();
        if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
          payload = parsed as Record<string, unknown>;
        }
      } catch {
        payload = null;
      }

      const projected =
        response.status === 200
          ? projectCancelPendingIntakeResult(payload, { submission_id: target.submissionId })
          : null;
      if (projected) {
        notify.success({
          title:
            projected.cancelled_count > 1
              ? `Đã hủy ${projected.cancelled_count} hồ sơ Chờ xác nhận trong đợt #${shortRef(target.submissionId)}.`
              : `Đã hủy hồ sơ Chờ xác nhận${target.workerName ? ` của ${target.workerName}` : ""}.`,
          dedupeKey: `cancel-pending-ok-${target.submissionId}`,
        });
        if (typeof window !== "undefined") {
          window.dispatchEvent(new CustomEvent(WORKER_TRANSFER_NOTIFICATIONS_CHANGED_EVENT));
          window.dispatchEvent(new CustomEvent("bi:crm-notifications-changed"));
        }
        onCancelled(projected);
        return;
      }

      const code = payload && typeof payload.code === "string" ? payload.code : null;
      idempotencyKeyRef.current = makeIdempotencyKey();
      if (response.status === 403) {
        setErrorMsg("Chỉ người đã nhập đợt này hoặc BoD/Admin mới có quyền hủy hồ sơ Chờ xác nhận.");
      } else if (response.status === 404) {
        setErrorMsg("Không tìm thấy đợt nhập hoặc hồ sơ cần hủy.");
      } else if (response.status === 409) {
        setErrorMsg(cancelConflictMessage(code));
      } else if (response.status === 400) {
        setErrorMsg("Thông tin lý do hủy không hợp lệ. Vui lòng kiểm tra lại.");
      } else {
        setErrorMsg("Không thể hủy đợt nhập chờ xác nhận lúc này. Vui lòng thử lại.");
      }
    } catch {
      idempotencyKeyRef.current = makeIdempotencyKey();
      setErrorMsg("Không kết nối được máy chủ. Vui lòng thử lại.");
    } finally {
      inFlightRef.current = false;
      setBusy(false);
    }
  }

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !busy) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-[var(--backdrop)] backdrop-blur-[2px]" />
        <Dialog.Content
          data-bi-overlay="true"
          data-testid="cancel-pending-intake-dialog"
          onCloseAutoFocus={(event) => {
            if (openerRef?.current?.isConnected) {
              event.preventDefault();
              openerRef.current.focus();
            }
          }}
          className="fixed left-1/2 top-1/2 z-50 flex max-h-[calc(100dvh-2rem)] w-[calc(100vw-1.5rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-border bg-surface text-foreground shadow-[var(--shadow-modal)] outline-none"
        >
          <header className="flex shrink-0 items-start justify-between gap-3 border-b border-border bg-surface px-4 py-3.5 sm:px-5">
            <div className="min-w-0">
              <Dialog.Title className="text-base font-semibold text-navy">
                {effectiveEntryId !== null
                  ? "Hủy hồ sơ đang Chờ xác nhận"
                  : `Hủy đợt nhập Chờ xác nhận #${target ? shortRef(target.submissionId) : ""}`}
              </Dialog.Title>
              <Dialog.Description className="mt-1 text-xs leading-relaxed text-muted">
                Hệ thống sẽ tự động trừ lượt tuyển dụng của đợt chờ này, gỡ thông báo điều chuyển / tăng cường liên quan và trả trạng thái NLĐ về trước khi nhập.
              </Dialog.Description>
            </div>
            <button
              type="button"
              aria-label="Đóng hộp thoại hủy đợt chờ"
              disabled={busy}
              onClick={onClose}
              className="inline-flex size-9 shrink-0 items-center justify-center rounded-full border border-border bg-surface text-lg text-muted hover:bg-muted/10 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 disabled:opacity-50"
            >
              ×
            </button>
          </header>

          <form onSubmit={(e) => void handleSubmit(e)} className="flex min-h-0 flex-1 flex-col">
            <div className="min-h-0 flex-1 space-y-3.5 overflow-y-auto bg-surface-muted px-4 py-4 sm:px-5">
              {target?.workerName ? (
                <div className="rounded-xl border border-border bg-surface p-3 text-sm">
                  <div className="font-semibold text-navy">{target.workerName}</div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted">
                    {target.employeeCode ? (
                      <span className="font-mono">Mã đợt: {target.employeeCode}</span>
                    ) : null}
                    {target.projectDisplay ? <span>· {target.projectDisplay}</span> : null}
                    <span className="font-mono">· Đợt nhập #{shortRef(target.submissionId)}</span>
                  </div>
                </div>
              ) : null}

              {canChooseScope && target ? (
                <fieldset
                  className="space-y-2 rounded-xl border border-border bg-surface p-3"
                  disabled={busy}
                >
                  <legend className="px-1 text-xs font-semibold text-navy">
                    Phạm vi hủy trong đợt #{shortRef(target.submissionId)}
                  </legend>
                  <label className="flex cursor-pointer items-start gap-2.5 text-sm">
                    <input
                      type="radio"
                      name="cancel-pending-scope"
                      data-testid="cancel-pending-scope-single"
                      className="mt-0.5 size-4 accent-primary"
                      checked={mode === "single"}
                      onChange={() => setMode("single")}
                    />
                    <span>
                      Chỉ hủy hồ sơ chờ xác nhận của <strong>{target.workerName}</strong>
                    </span>
                  </label>
                  <label className="flex cursor-pointer items-start gap-2.5 text-sm">
                    <input
                      type="radio"
                      name="cancel-pending-scope"
                      data-testid="cancel-pending-scope-batch"
                      className="mt-0.5 size-4 accent-primary"
                      checked={mode === "batch"}
                      onChange={() => setMode("batch")}
                    />
                    <span>
                      Hủy toàn bộ <strong>{totalPendingInBatch} hồ sơ</strong> đang Chờ xác nhận trong cùng đợt nhập #{shortRef(target.submissionId)}
                    </span>
                  </label>
                </fieldset>
              ) : null}

              <div className="flex flex-col gap-1.5 rounded-xl border border-border bg-surface p-3.5">
                <label htmlFor={reasonId} className="text-sm font-medium text-navy">
                  Lý do hủy đợt chờ <span className="text-red-600">*</span>
                </label>
                <textarea
                  id={reasonId}
                  data-testid="cancel-pending-reason-input"
                  required
                  aria-required="true"
                  minLength={3}
                  maxLength={2000}
                  disabled={busy}
                  placeholder="VD: Nhập nhầm dự án / NLĐ báo không sang dự án nữa..."
                  value={reason}
                  onChange={(event) => {
                    setReason(event.target.value);
                    if (errorMsg) setErrorMsg(null);
                  }}
                  className="min-h-24 w-full rounded-lg border border-border bg-surface p-3 text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/40 disabled:opacity-60"
                />
              </div>

              {errorMsg ? (
                <div
                  role="alert"
                  data-testid="cancel-pending-error"
                  className="rounded-lg border border-red-500/40 bg-red-50 p-3 text-sm text-red-700 dark:bg-red-950/40 dark:text-red-200"
                >
                  {errorMsg}
                </div>
              ) : null}
            </div>

            <footer className={styles.dialogFooterSticky}>
              <button
                type="button"
                disabled={busy}
                onClick={onClose}
                className={buttonClasses({ variant: "secondary", size: "md" })}
              >
                Đóng
              </button>
              <button
                type="submit"
                data-testid="cancel-pending-confirm-btn"
                disabled={busy || reason.trim().length < 3}
                className="inline-flex min-h-10 items-center justify-center rounded-lg border border-red-600 bg-red-600 px-4 py-2 text-sm font-semibold text-white transition-colors hover:enabled:bg-red-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {busy
                  ? "Đang hủy…"
                  : effectiveEntryId !== null
                    ? "Xác nhận hủy hồ sơ chờ"
                    : `Hủy ${totalPendingInBatch} hồ sơ chờ xác nhận`}
              </button>
            </footer>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function IntakeBatchDetailDialog({
  submissionId,
  refreshSeq,
  openerRef,
  onClose,
  onRequestCancelPending,
  onOpenEntryInDirectory,
}: {
  submissionId: string | null;
  refreshSeq: number;
  openerRef?: React.RefObject<HTMLElement | null>;
  onClose: () => void;
  onRequestCancelPending: (target: CancelPendingIntakeTarget, opener: HTMLElement | null) => void;
  onOpenEntryInDirectory?: (entryId: string) => void;
}) {
  const [state, setState] = useState<
    | { kind: "idle" }
    | { kind: "loading"; submissionId: string }
    | { kind: "ready"; detail: IntakeBatchDetail }
    | { kind: "error"; message: string }
  >({ kind: "idle" });

  useEffect(() => {
    if (!submissionId) return;
    const controller = new AbortController();
    queueMicrotask(() => {
      if (!controller.signal.aborted) {
        setState({ kind: "loading", submissionId });
      }
    });

    fetch(`${API}/intake-batches/${encodeURIComponent(submissionId)}`, {
      cache: "no-store",
      credentials: "same-origin",
      signal: controller.signal,
      headers: { accept: "application/json" },
    })
      .then(async (response) => {
        if (controller.signal.aborted) return;
        let payload: unknown = null;
        try {
          payload = await response.json();
        } catch {
          payload = null;
        }
        if (controller.signal.aborted) return;
        if (response.status === 403) {
          setState({ kind: "error", message: "Bạn không có quyền xem chi tiết đợt nhập này." });
          return;
        }
        if (response.status === 404) {
          setState({ kind: "error", message: "Không tìm thấy đợt nhập này." });
          return;
        }
        if (
          response.status !== 200 ||
          typeof payload !== "object" ||
          payload === null ||
          (payload as Record<string, unknown>).ok !== true
        ) {
          setState({ kind: "error", message: "Không tải được danh sách hồ sơ trong đợt nhập." });
          return;
        }
        const rest: Record<string, unknown> = { ...(payload as Record<string, unknown>) };
        delete rest.ok;
        const projected = projectIntakeBatchDetail(rest, { submission_id: submissionId });
        if (!projected) {
          setState({ kind: "error", message: "Dữ liệu chi tiết đợt nhập không hợp lệ." });
          return;
        }
        setState({ kind: "ready", detail: projected });
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setState({ kind: "error", message: "Không kết nối được máy chủ để tải chi tiết đợt nhập." });
      });

    return () => {
      controller.abort();
    };
  }, [submissionId, refreshSeq]);

  const open = submissionId !== null;
  const detail = state.kind === "ready" ? state.detail : null;
  const stateBadge = detail ? submissionStateBadgeProps(detail.state) : null;
  const compactSecondaryBtn =
    buttonClasses({ variant: "secondary", size: "sm" }) +
    " md:!h-7 md:!min-h-7 md:!px-2.5 md:!py-0.5 md:!text-[11px] justify-center";
  const compactDangerBtn =
    "inline-flex min-h-9 items-center justify-center rounded-lg border border-red-500/40 bg-red-50 px-3 py-1.5 text-sm font-medium text-red-700 transition-colors hover:enabled:bg-red-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 disabled:cursor-not-allowed disabled:opacity-60 dark:bg-red-950/40 dark:text-red-300 md:!h-7 md:!min-h-7 md:!px-2.5 md:!py-0.5 md:!text-[11px]";

  function renderEntryStatus(entry: IntakeBatchEntryItem) {
    if (entry.voided_at !== null) {
      return (
        <div className={styles.statusBadgeGroup}>
          <StatusBadge tone="neutral">Đã hủy đợt chờ</StatusBadge>
          <span className="text-[11px] leading-snug text-muted">
            {formatVnDateTime(entry.voided_at)}
            {entry.voided_by_display_name ? ` · ${entry.voided_by_display_name}` : ""}
          </span>
          {entry.void_reason_text ? (
            <span className="max-w-[220px] break-words text-[11px] leading-snug text-muted">
              Lý do: {entry.void_reason_text}
            </span>
          ) : null}
        </div>
      );
    }

    const isActivePending =
      entry.employment_status === "ON" && entry.intake_confirmation_status === "PENDING";
    const statusTone =
      entry.employment_status === "ON"
        ? "success"
        : entry.employment_status === "UNCONFIRMED"
          ? "warning"
          : "neutral";

    return (
      <div className={styles.statusBadgeGroup}>
        {isActivePending ? (
          <StatusBadge tone="warning" dot className="!h-auto !whitespace-normal text-left leading-snug">
            {workerEpisodeWorkStatusLabel(entry.employment_status, entry.intake_confirmation_status)}
          </StatusBadge>
        ) : (
          <>
            <StatusBadge tone={statusTone} dot>
              {workerStatusLabel(entry.employment_status)}
            </StatusBadge>
            {entry.intake_confirmation_status === "CONFIRMED" ? (
              <StatusBadge tone="info">{intakeConfirmationStatusUiLabel("CONFIRMED")}</StatusBadge>
            ) : entry.intake_confirmation_status === "PENDING" ? (
              <StatusBadge tone="warning">{intakeConfirmationStatusUiLabel("PENDING")}</StatusBadge>
            ) : null}
          </>
        )}
        {entry.assignment_kind === "TEMPORARY_LOAN" ? (
          <StatusBadge tone="info">Tăng cường</StatusBadge>
        ) : null}
      </div>
    );
  }

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-[var(--backdrop)] backdrop-blur-[2px]" />
        <Dialog.Content
          data-bi-overlay="true"
          data-testid="intake-batch-detail-dialog"
          onCloseAutoFocus={(event) => {
            if (openerRef?.current?.isConnected) {
              event.preventDefault();
              openerRef.current.focus();
            }
          }}
          className="fixed left-1/2 top-1/2 z-50 flex max-h-[calc(100dvh-2rem)] w-[calc(100vw-1.5rem)] max-w-5xl -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-border bg-surface text-foreground shadow-[var(--shadow-modal)] outline-none"
        >
          <header className="flex shrink-0 flex-wrap items-start justify-between gap-3 border-b border-border bg-surface px-4 py-3.5 sm:px-5">
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <Dialog.Title className="text-base font-semibold text-navy">
                  Chi tiết đợt nhập {submissionId ? `#${shortRef(submissionId)}` : ""}
                </Dialog.Title>
                {stateBadge ? (
                  <StatusBadge tone={stateBadge.tone} dot>
                    {stateBadge.label}
                  </StatusBadge>
                ) : null}
                {detail?.project_scoped ? (
                  <StatusBadge tone="info">Phạm vi dự án quản lý</StatusBadge>
                ) : null}
              </div>
              <Dialog.Description className="text-xs text-muted">
                {detail ? (
                  <>
                    Người nhập: <strong className="text-foreground">{detail.creator_display_name}</strong> · Cập nhật:{" "}
                    <span className="font-mono">
                      {formatVnDateTime(detail.submitted_at ?? detail.updated_at)}
                    </span>{" "}
                    · Tổng: <strong className="text-foreground">{detail.total_entry_count}</strong> hồ sơ
                    {detail.pending_confirmation_count > 0
                      ? ` (${detail.pending_confirmation_count} chờ xác nhận)`
                      : ""}
                    {detail.voided_entry_count > 0
                      ? ` · ${detail.voided_entry_count} đã hủy`
                      : ""}
                  </>
                ) : (
                  "Danh sách các hồ sơ người lao động đã nhập trong đợt này."
                )}
              </Dialog.Description>
            </div>

            <div className="flex items-center gap-2">
              {detail && detail.can_cancel_pending && detail.pending_confirmation_count > 0 ? (
                <button
                  type="button"
                  data-testid="batch-detail-cancel-all-pending-btn"
                  className={compactDangerBtn}
                  onClick={(event) =>
                    onRequestCancelPending(
                      {
                        submissionId: detail.submission_id,
                        entryId: null,
                        pendingCountInBatch: detail.pending_confirmation_count,
                        siblingPendingCount: Math.max(0, detail.pending_confirmation_count - 1),
                        defaultMode: "batch",
                      },
                      event.currentTarget,
                    )
                  }
                >
                  Hủy toàn bộ ({detail.pending_confirmation_count}) chờ xác nhận
                </button>
              ) : null}
              <button
                type="button"
                aria-label="Đóng chi tiết đợt nhập"
                onClick={onClose}
                className="inline-flex size-9 shrink-0 items-center justify-center rounded-full border border-border bg-surface text-lg text-muted hover:bg-muted/10 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
              >
                ×
              </button>
            </div>
          </header>

          <div className="min-h-0 flex-1 overflow-y-auto bg-surface-muted px-4 py-4 sm:px-5">
            {state.kind === "loading" || state.kind === "idle" ? (
              <p
                role="status"
                className="rounded-xl border border-sky-500/30 bg-sky-500/10 p-4 text-sm text-sky-800 dark:text-sky-200"
              >
                Đang tải danh sách hồ sơ trong đợt nhập…
              </p>
            ) : state.kind === "error" ? (
              <p
                role="alert"
                className="rounded-xl border border-red-500/40 bg-red-50 p-4 text-sm text-red-700 dark:bg-red-950/40 dark:text-red-200"
              >
                {state.message}
              </p>
            ) : detail && detail.entries.length === 0 ? (
              <p
                role="status"
                className="rounded-xl border border-sky-500/30 bg-sky-500/10 p-4 text-sm text-sky-800 dark:text-sky-200"
              >
                Đợt nhập này chưa có dòng hồ sơ người lao động nào.
              </p>
            ) : detail ? (
              <DataTableContainer scrollClassName="overflow-x-auto">
                <table className={DATA_TABLE_CLASS + " w-full min-w-[720px]"}>
                  <caption className="sr-only">
                    Các hồ sơ người lao động trong đợt nhập #{shortRef(detail.submission_id)}
                  </caption>
                  <thead className={DATA_TABLE_HEAD_CLASS}>
                    <tr>
                      <th scope="col" className={DATA_TABLE_TH_CLASS}>Người lao động</th>
                      <th scope="col" className={DATA_TABLE_TH_CLASS}>Dự án & Ngày vào</th>
                      <th scope="col" className={DATA_TABLE_TH_CLASS}>Người tuyển</th>
                      <th scope="col" className={DATA_TABLE_TH_CLASS}>Trạng thái</th>
                      <th scope="col" className={DATA_TABLE_TH_CLASS + " text-right"}>Thao tác</th>
                    </tr>
                  </thead>
                  <tbody>
                    {detail.entries.map((entry) => (
                      <tr
                        key={entry.entry_id}
                        data-testid={`batch-entry-row-${entry.employee_code}`}
                        className={
                          DATA_TABLE_ROW_CLASS +
                          (entry.voided_at !== null ? " opacity-75" : "")
                        }
                      >
                        <td className={DATA_TABLE_TD_CLASS + " align-top font-semibold text-navy"} data-card-header="true">
                          <div className="flex flex-col gap-1">
                            <span>{entry.display_name}</span>
                            <div className={styles.codeStack}>
                              {entry.worker_code ? (
                                <span className="inline-flex items-center rounded-md border border-border/80 bg-surface-muted/75 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-navy">
                                  {entry.worker_code}
                                  {entry.worker_profile_voided ? " (đã ẩn hồ sơ mới)" : ""}
                                </span>
                              ) : null}
                              <span className={styles.legacyCodeHint}>
                                Mã đợt: {entry.employee_code}
                              </span>
                              {entry.cccd_masked ? (
                                <span className={styles.legacyCodeHint}>
                                  CCCD: {entry.cccd_masked}
                                </span>
                              ) : null}
                            </div>
                          </div>
                        </td>
                        <td className={DATA_TABLE_TD_CLASS + " align-top"} data-label="Dự án & Ngày vào">
                          <div>
                            <div className="font-medium text-foreground">{entry.project_display}</div>
                            <div className="mt-0.5 text-xs text-muted">
                              {entry.first_work_date ? (
                                <span className="font-mono">{formatVnDate(entry.first_work_date)}</span>
                              ) : (
                                "—"
                              )}{" "}
                              · {entry.labor_type_display}
                            </div>
                            {entry.assignment_kind === "TEMPORARY_LOAN" && entry.loan_home_project_name ? (
                              <div className="mt-0.5 text-xs text-muted">
                                Biên chế gốc: {entry.loan_home_project_name}
                              </div>
                            ) : null}
                          </div>
                        </td>
                        <td className={DATA_TABLE_TD_CLASS + " align-top"} data-label="Người tuyển">
                          <div>
                            <div className="font-medium text-foreground">{entry.recruiter_display}</div>
                            {entry.collaborator_display_name ? (
                              <div className="mt-0.5 text-xs text-muted">
                                CTV: {entry.collaborator_display_name}
                              </div>
                            ) : entry.provider_type === "vendor" && entry.vendor_display_name ? (
                              <div className="mt-0.5 text-xs text-muted">
                                Vendor: {entry.vendor_display_name}
                              </div>
                            ) : null}
                          </div>
                        </td>
                        <td className={DATA_TABLE_TD_CLASS + " align-top"} data-label="Trạng thái">
                          {renderEntryStatus(entry)}
                        </td>
                        <td className={DATA_TABLE_TD_CLASS + " align-top text-right"} data-card-actions="true">
                          <RowActionCluster className="justify-end">
                            {entry.voided_at === null &&
                            detail.state === "SUBMITTED" &&
                            onOpenEntryInDirectory ? (
                              <button
                                type="button"
                                data-testid="batch-entry-open-directory-btn"
                                className={compactSecondaryBtn}
                                onClick={() => {
                                  onClose();
                                  onOpenEntryInDirectory(entry.entry_id);
                                }}
                              >
                                Mở đợt làm việc
                              </button>
                            ) : null}
                            {entry.can_cancel_pending_entry ? (
                              <button
                                type="button"
                                data-testid="batch-entry-cancel-pending-btn"
                                className={compactDangerBtn}
                                onClick={(event) =>
                                  onRequestCancelPending(
                                    {
                                      submissionId: detail.submission_id,
                                      entryId: entry.entry_id,
                                      workerName: entry.display_name,
                                      employeeCode: entry.employee_code,
                                      projectDisplay: entry.project_display,
                                      pendingCountInBatch: detail.pending_confirmation_count,
                                      siblingPendingCount: Math.max(
                                        0,
                                        detail.pending_confirmation_count - 1,
                                      ),
                                      defaultMode: "single",
                                    },
                                    event.currentTarget,
                                  )
                                }
                              >
                                Hủy đợt chờ
                              </button>
                            ) : null}
                          </RowActionCluster>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </DataTableContainer>
            ) : null}
          </div>

          <footer className={styles.dialogFooterSticky}>
            <button
              type="button"
              onClick={onClose}
              className={buttonClasses({ variant: "secondary", size: "md" })}
            >
              Đóng
            </button>
          </footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
