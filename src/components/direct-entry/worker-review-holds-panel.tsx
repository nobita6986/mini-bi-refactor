"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { Dialog } from "radix-ui";

import { StatusBadge } from "@/components/ui/badge";
import { buttonClasses } from "@/components/ui/button";
import { useNotify } from "@/components/ui/notify-provider";
import {
  intakeConfirmationStatusUiLabel,
  reviewHoldReasonUiLabel,
} from "@/lib/direct-entry/display-labels";
import { formatHcmDateTime } from "@/lib/direct-entry/submission-lifecycle";

import styles from "./worker-review-holds-panel.module.css";

const REVIEW_HOLDS_ENDPOINT = "/api/direct-entry/worker-profiles/review-holds";

export type ReviewHoldStatusFilter = "OPEN" | "RESOLVED" | "ALL";
export type ReviewHoldResolution =
  | "RESOLVED"
  | "CONFIRMED_TARGET"
  | "KEPT_PENDING"
  | "MERGED"
  | "DISMISSED";

export type ReviewHoldItem = {
  hold_id: string;
  hold_status: "OPEN" | "RESOLVED";
  hold_reason: string;
  national_id: string | null;
  national_id_masked: string | null;
  cccd_ref: string | null;
  worker_id: string | null;
  worker_code: string | null;
  worker_display_name: string | null;
  target_entry_id: string | null;
  target_employee_code: string | null;
  target_project_id: string | null;
  target_project_name: string | null;
  target_intake_confirmation_status: "PENDING" | "CONFIRMED" | null;
  source_entry_ids: string[];
  source_reconciliation_ids: string[];
  resolved_worker_id: string | null;
  resolved_by_user_id: string | null;
  resolved_by_display_name: string | null;
  resolved_at: string | null;
  resolution_note: string | null;
  created_at: string;
  updated_at: string;
};

export const REVIEW_HOLD_RESOLUTION_LABELS: Readonly<Record<ReviewHoldResolution, string>> =
  Object.freeze({
    CONFIRMED_TARGET: "Xác nhận đợt tiếp nhận mới",
    KEPT_PENDING: "Giữ trạng thái chờ xác nhận",
    RESOLVED: "Đã đối chiếu xong",
    MERGED: "Đã hợp nhất hồ sơ",
    DISMISSED: "Bỏ qua cảnh báo",
  });

const RESOLUTION_ORDER: readonly ReviewHoldResolution[] = [
  "CONFIRMED_TARGET",
  "KEPT_PENDING",
  "RESOLVED",
  "MERGED",
  "DISMISSED",
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

export function isReviewHoldResolutionPairValid(
  resolution: ReviewHoldResolution,
  confirmTargetEntry: boolean,
): boolean {
  if (resolution === "CONFIRMED_TARGET") return confirmTargetEntry === true;
  if (resolution === "KEPT_PENDING" || resolution === "DISMISSED") {
    return confirmTargetEntry === false;
  }
  return typeof confirmTargetEntry === "boolean";
}

export function normalizeReviewHoldResolutionPair(
  resolution: ReviewHoldResolution,
  confirmTargetEntry: boolean,
  hasTargetEntry: boolean,
): { resolution: ReviewHoldResolution; confirm_target_entry: boolean } {
  if (resolution === "CONFIRMED_TARGET") {
    return { resolution, confirm_target_entry: true };
  }
  if (resolution === "KEPT_PENDING" || resolution === "DISMISSED") {
    return { resolution, confirm_target_entry: false };
  }
  return {
    resolution,
    confirm_target_entry: hasTargetEntry ? Boolean(confirmTargetEntry) : false,
  };
}

export function defaultReviewHoldResolution(
  item: Pick<ReviewHoldItem, "hold_reason" | "target_entry_id">,
): { resolution: ReviewHoldResolution; confirmTargetEntry: boolean } {
  if (item.target_entry_id !== null && item.hold_reason === "AMBIGUOUS_MULTI_SOURCE_TRANSFER") {
    return { resolution: "CONFIRMED_TARGET", confirmTargetEntry: true };
  }
  return { resolution: "RESOLVED", confirmTargetEntry: false };
}

export function projectReviewHoldsListResponse(payload: unknown): ReviewHoldItem[] | null {
  if (!isRecord(payload) || payload.ok !== true || !Array.isArray(payload.items)) {
    return null;
  }
  const items: ReviewHoldItem[] = [];
  for (const raw of payload.items) {
    if (!isRecord(raw)) return null;
    if (
      typeof raw.hold_id !== "string" ||
      (raw.hold_status !== "OPEN" && raw.hold_status !== "RESOLVED") ||
      typeof raw.hold_reason !== "string" ||
      !isStringArray(raw.source_entry_ids) ||
      !isStringArray(raw.source_reconciliation_ids) ||
      typeof raw.created_at !== "string" ||
      typeof raw.updated_at !== "string"
    ) {
      return null;
    }
    const targetStatus =
      raw.target_intake_confirmation_status === "PENDING" ||
      raw.target_intake_confirmation_status === "CONFIRMED"
        ? raw.target_intake_confirmation_status
        : null;
    items.push({
      hold_id: raw.hold_id,
      hold_status: raw.hold_status,
      hold_reason: raw.hold_reason,
      national_id: typeof raw.national_id === "string" ? raw.national_id : null,
      national_id_masked: typeof raw.national_id_masked === "string" ? raw.national_id_masked : null,
      cccd_ref: typeof raw.cccd_ref === "string" ? raw.cccd_ref : null,
      worker_id: typeof raw.worker_id === "string" ? raw.worker_id : null,
      worker_code: typeof raw.worker_code === "string" ? raw.worker_code : null,
      worker_display_name: typeof raw.worker_display_name === "string" ? raw.worker_display_name : null,
      target_entry_id: typeof raw.target_entry_id === "string" ? raw.target_entry_id : null,
      target_employee_code: typeof raw.target_employee_code === "string" ? raw.target_employee_code : null,
      target_project_id: typeof raw.target_project_id === "string" ? raw.target_project_id : null,
      target_project_name: typeof raw.target_project_name === "string" ? raw.target_project_name : null,
      target_intake_confirmation_status: targetStatus,
      source_entry_ids: [...raw.source_entry_ids],
      source_reconciliation_ids: [...raw.source_reconciliation_ids],
      resolved_worker_id: typeof raw.resolved_worker_id === "string" ? raw.resolved_worker_id : null,
      resolved_by_user_id: typeof raw.resolved_by_user_id === "string" ? raw.resolved_by_user_id : null,
      resolved_by_display_name:
        typeof raw.resolved_by_display_name === "string" ? raw.resolved_by_display_name : null,
      resolved_at: typeof raw.resolved_at === "string" ? raw.resolved_at : null,
      resolution_note: typeof raw.resolution_note === "string" ? raw.resolution_note : null,
      created_at: raw.created_at,
      updated_at: raw.updated_at,
    });
  }
  return items;
}

export function reviewHoldResolveErrorMessage(status: number, code?: string | null): string {
  if (code === "REVIEW_HOLD_ALREADY_RESOLVED" || code === "WORKER_REVIEW_HOLD_ALREADY_RESOLVED" || status === 409) {
    return "Hồ sơ đối chiếu này đã được xử lý trước đó. Đang tải lại danh sách.";
  }
  if (code === "WORKER_REVIEW_HOLD_ACCESS_DENIED" || status === 403) {
    return "Bạn không có quyền xử lý hồ sơ đối chiếu này.";
  }
  if (code === "WORKER_REVIEW_HOLD_NOT_FOUND" || status === 404) {
    return "Không tìm thấy hồ sơ đối chiếu cần xử lý.";
  }
  if (code === "WORKER_REVIEW_HOLD_PAYLOAD_INVALID" || status === 400) {
    return "Lựa chọn xử lý hoặc ghi chú không hợp lệ. Vui lòng kiểm tra lại.";
  }
  if (status === 401) {
    return "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.";
  }
  return "Không thể xử lý hồ sơ đối chiếu lúc này. Vui lòng thử lại.";
}

const inputClass =
  "min-h-10 w-full rounded-lg border border-border bg-surface px-3 text-sm text-foreground " +
  "outline-none focus:border-primary focus-visible:ring-2 focus-visible:ring-ring/40 disabled:opacity-60";

export type WorkerReviewHoldsPanelProps = {
  defaultExpanded?: boolean;
  onResolved?: () => void;
};

export function WorkerReviewHoldsPanel({
  defaultExpanded = false,
  onResolved,
}: WorkerReviewHoldsPanelProps) {
  const notify = useNotify();
  const statusFilterId = useId();
  const resolutionSelectId = useId();
  const noteId = useId();
  const openerRef = useRef<HTMLElement | null>(null);

  const [accessState, setAccessState] = useState<"checking" | "allowed" | "hidden">("checking");
  const [userExpanded, setUserExpanded] = useState<boolean | null>(null);
  const expanded = userExpanded ?? defaultExpanded;
  const [statusFilter, setStatusFilter] = useState<ReviewHoldStatusFilter>("OPEN");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [items, setItems] = useState<ReviewHoldItem[]>([]);

  const [activeHold, setActiveHold] = useState<ReviewHoldItem | null>(null);
  const [resolution, setResolution] = useState<ReviewHoldResolution>("RESOLVED");
  const [confirmTargetEntry, setConfirmTargetEntry] = useState(false);
  const [note, setNote] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const loadHolds = useCallback(async (filter: ReviewHoldStatusFilter) => {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch(
        `${REVIEW_HOLDS_ENDPOINT}?status=${encodeURIComponent(filter)}&limit=50`,
        {
          cache: "no-store",
          credentials: "same-origin",
          headers: { accept: "application/json" },
        },
      );
      if (response.status === 401 || response.status === 403 || response.status === 404) {
        setAccessState("hidden");
        setItems([]);
        return;
      }
      const payload = (await response.json().catch(() => null)) as unknown;
      if (response.status !== 200) {
        setAccessState("allowed");
        setError("Không tải được danh sách hồ sơ cần đối chiếu.");
        return;
      }
      const projected = projectReviewHoldsListResponse(payload);
      if (!projected) {
        setAccessState("allowed");
        setError("Dữ liệu đối chiếu trả về không đúng định dạng.");
        return;
      }
      setAccessState("allowed");
      setItems(projected);
    } catch {
      setAccessState((current) => (current === "hidden" ? "hidden" : "allowed"));
      setError("Mất kết nối khi tải danh sách hồ sơ cần đối chiếu.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) {
        void loadHolds(statusFilter);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [loadHolds, statusFilter]);

  if (accessState === "hidden") {
    return null;
  }

  const openCount = items.filter((item) => item.hold_status === "OPEN").length;
  const secondaryBtn = buttonClasses({ variant: "secondary", size: "sm" });
  const primaryBtn = buttonClasses({ variant: "primary", size: "sm" });

  function openResolveDialog(item: ReviewHoldItem, trigger: HTMLElement | null): void {
    openerRef.current = trigger;
    const defaults = defaultReviewHoldResolution(item);
    setActiveHold(item);
    setResolution(defaults.resolution);
    setConfirmTargetEntry(defaults.confirmTargetEntry);
    setNote("");
    setSubmitError(null);
  }

  function handleResolutionChange(nextResolution: ReviewHoldResolution): void {
    const normalized = normalizeReviewHoldResolutionPair(
      nextResolution,
      confirmTargetEntry,
      activeHold?.target_entry_id !== null,
    );
    setResolution(normalized.resolution);
    setConfirmTargetEntry(normalized.confirm_target_entry);
    setSubmitError(null);
  }

  async function submitResolve(event: React.FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!activeHold || submitting) return;
    const normalized = normalizeReviewHoldResolutionPair(
      resolution,
      confirmTargetEntry,
      activeHold.target_entry_id !== null,
    );
    if (!isReviewHoldResolutionPairValid(normalized.resolution, normalized.confirm_target_entry)) {
      setSubmitError("Cặp lựa chọn xử lý và xác nhận đợt tiếp nhận không hợp lệ.");
      return;
    }
    const trimmedNote = note.trim();
    if (trimmedNote.length > 1000) {
      setSubmitError("Ghi chú xử lý không được vượt quá 1.000 ký tự.");
      return;
    }

    setSubmitting(true);
    setSubmitError(null);
    try {
      const response = await fetch(
        `${REVIEW_HOLDS_ENDPOINT}/${encodeURIComponent(activeHold.hold_id)}/resolve`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json",
          },
          credentials: "same-origin",
          body: JSON.stringify({
            resolution: normalized.resolution,
            confirm_target_entry: normalized.confirm_target_entry,
            ...(trimmedNote ? { note: trimmedNote } : {}),
          }),
        },
      );
      const payload = (await response.json().catch(() => null)) as {
        ok?: unknown;
        code?: unknown;
        target_entry_confirmed?: unknown;
      } | null;
      if (response.status !== 200 || payload?.ok !== true) {
        const code = typeof payload?.code === "string" ? payload.code : null;
        const message = reviewHoldResolveErrorMessage(response.status, code);
        setSubmitError(message);
        if (response.status === 409 || response.status === 404) {
          void loadHolds(statusFilter);
        }
        return;
      }
      setActiveHold(null);
      notify.success({
        title:
          payload.target_entry_confirmed === true
            ? "Đã xử lý đối chiếu và xác nhận đợt tiếp nhận."
            : "Đã xử lý hồ sơ đối chiếu.",
        dedupeKey: "worker-review-hold-resolved",
      });
      await loadHolds(statusFilter);
      onResolved?.();
    } catch {
      setSubmitError("Mất kết nối khi lưu kết quả đối chiếu. Vui lòng thử lại.");
    } finally {
      setSubmitting(false);
    }
  }

  const confirmCheckboxDisabled =
    submitting ||
    activeHold?.target_entry_id === null ||
    resolution === "CONFIRMED_TARGET" ||
    resolution === "KEPT_PENDING" ||
    resolution === "DISMISSED";

  return (
    <section
      aria-labelledby="worker-review-holds-heading"
      data-testid="worker-review-holds-panel"
      className={styles.panel}
    >
      <div className={styles.header}>
        <button
          type="button"
          id="worker-review-holds-heading"
          data-testid="worker-review-holds-toggle"
          aria-expanded={expanded}
          className={styles.toggleButton}
          onClick={() => setUserExpanded(!expanded)}
        >
          <span>Hàng đợi đối chiếu hồ sơ & chuyển dự án</span>
          {accessState === "allowed" ? (
            <StatusBadge tone={openCount > 0 ? "warning" : "neutral"}>
              {statusFilter === "OPEN" ? `${openCount} chờ xử lý` : `${items.length} mục`}
            </StatusBadge>
          ) : null}
          <span className="text-xs font-normal text-muted">
            {expanded ? "Thu gọn" : "Mở rộng"}
          </span>
        </button>
      </div>

      {expanded ? (
        <div className={styles.body}>
          <div className={styles.toolbar}>
            <div className="flex flex-wrap items-center gap-2">
              <label htmlFor={statusFilterId} className="text-xs font-medium text-muted">
                Trạng thái hàng đợi
              </label>
              <select
                id={statusFilterId}
                data-testid="worker-review-holds-status-filter"
                className="min-h-9 rounded-lg border border-border bg-surface px-2.5 text-sm text-foreground"
                value={statusFilter}
                disabled={loading}
                onChange={(event) => setStatusFilter(event.target.value as ReviewHoldStatusFilter)}
              >
                <option value="OPEN">Chờ xử lý</option>
                <option value="RESOLVED">Đã xử lý</option>
                <option value="ALL">Tất cả</option>
              </select>
            </div>
            <button
              type="button"
              className={secondaryBtn}
              disabled={loading}
              onClick={() => void loadHolds(statusFilter)}
            >
              Tải lại
            </button>
          </div>

          {loading ? (
            <p role="status" className="text-sm text-muted">
              Đang tải danh sách hồ sơ cần đối chiếu…
            </p>
          ) : error ? (
            <p role="alert" className="rounded-lg border border-red-500/40 bg-red-50 p-3 text-sm text-red-700 dark:bg-red-950/40 dark:text-red-300">
              {error}
            </p>
          ) : items.length === 0 ? (
            <p role="status" className="text-sm text-muted">
              Không có hồ sơ chờ đối chiếu trong trạng thái đã chọn.
            </p>
          ) : (
            <ul className={styles.holdList}>
              {items.map((item) => {
                const cccdDisplay = item.national_id ?? item.national_id_masked ?? "—";
                const targetStatusLabel = intakeConfirmationStatusUiLabel(
                  item.target_intake_confirmation_status,
                );
                return (
                  <li
                    key={item.hold_id}
                    data-testid={`worker-review-hold-item-${item.hold_id}`}
                    className={styles.holdCard}
                  >
                    <div className={styles.holdTop}>
                      <div className={styles.badgeRow}>
                        <StatusBadge tone={item.hold_status === "OPEN" ? "warning" : "neutral"}>
                          {reviewHoldReasonUiLabel(item.hold_reason)}
                        </StatusBadge>
                        {item.worker_code ? (
                          <span className="inline-flex items-center rounded-md border border-border/80 bg-surface px-2 py-0.5 font-mono text-xs font-medium text-[var(--navy)]">
                            {item.worker_code}
                          </span>
                        ) : null}
                        {item.worker_display_name ? (
                          <strong className="text-sm text-foreground">{item.worker_display_name}</strong>
                        ) : null}
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        {item.target_entry_id ? (
                          <Link
                            href={`/direct-entry/workers?scope=all&entry_id=${encodeURIComponent(item.target_entry_id)}`}
                            className={secondaryBtn}
                          >
                            Xem đợt mới
                          </Link>
                        ) : null}
                        {item.hold_status === "OPEN" ? (
                          <button
                            type="button"
                            data-testid={`worker-review-hold-resolve-btn-${item.hold_id}`}
                            className={primaryBtn}
                            onClick={(event) => openResolveDialog(item, event.currentTarget)}
                          >
                            Xử lý đối chiếu
                          </button>
                        ) : (
                          <StatusBadge tone="success">Đã xử lý</StatusBadge>
                        )}
                      </div>
                    </div>

                    <dl className={styles.metaGrid}>
                      <div>
                        <dt>CCCD</dt>
                        <dd className="font-mono">{cccdDisplay}</dd>
                      </div>
                      <div>
                        <dt>Dự án tiếp nhận</dt>
                        <dd>
                          {item.target_project_name ?? "—"}
                          {item.target_employee_code ? ` · ${item.target_employee_code}` : ""}
                          {targetStatusLabel ? ` (${targetStatusLabel})` : ""}
                        </dd>
                      </div>
                      <div>
                        <dt>Đợt nguồn liên quan</dt>
                        <dd>
                          {item.source_entry_ids.length > 0
                            ? `${item.source_entry_ids.length} đợt đang mở`
                            : "Không có đợt nguồn"}
                        </dd>
                      </div>
                      <div>
                        <dt>Thời điểm ghi nhận</dt>
                        <dd className="font-mono text-xs">{formatHcmDateTime(item.created_at)}</dd>
                      </div>
                    </dl>

                    {item.hold_status === "RESOLVED" ? (
                      <p className="text-xs text-muted">
                        Người xử lý: {item.resolved_by_display_name ?? "Không xác định"}
                        {item.resolved_at ? ` · ${formatHcmDateTime(item.resolved_at)}` : ""}
                        {item.resolution_note ? ` · Ghi chú: ${item.resolution_note}` : ""}
                      </p>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      ) : null}

      <Dialog.Root
        open={activeHold !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !submitting) {
            setActiveHold(null);
            setSubmitError(null);
          }
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay
            className="fixed inset-0 z-40 bg-[var(--backdrop)] backdrop-blur-[7px]"
            data-ui-overlay-motion="true"
          />
          <Dialog.Content
            data-testid="worker-review-hold-resolve-dialog"
            data-ui-dialog-motion="true"
            onCloseAutoFocus={(event) => {
              const opener = openerRef.current;
              if (opener && opener.isConnected) {
                event.preventDefault();
                opener.focus();
              }
            }}
            className="fixed left-1/2 top-1/2 z-50 flex max-h-[calc(100dvh-2rem)] w-[calc(100vw-2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-2xl border border-border border-t-2 border-t-primary bg-surface text-foreground shadow-[var(--shadow-dialog)] outline-none"
          >
            {activeHold ? (
              <form className="flex min-h-0 w-full flex-col" onSubmit={(event) => void submitResolve(event)}>
                <header className="flex shrink-0 items-start justify-between gap-4 border-b border-border bg-surface px-4 py-4">
                  <div>
                    <Dialog.Title className="text-lg font-semibold text-navy">
                      Xử lý đối chiếu hồ sơ
                    </Dialog.Title>
                    <Dialog.Description className="mt-1 text-xs text-muted">
                      {reviewHoldReasonUiLabel(activeHold.hold_reason)}
                      {activeHold.worker_code ? ` · ${activeHold.worker_code}` : ""}
                      {activeHold.worker_display_name ? ` · ${activeHold.worker_display_name}` : ""}
                    </Dialog.Description>
                  </div>
                  <button
                    type="button"
                    aria-label="Đóng hộp thoại xử lý đối chiếu"
                    disabled={submitting}
                    className="inline-flex size-9 shrink-0 items-center justify-center rounded-full border border-border bg-surface text-lg text-muted hover:bg-muted/10"
                    onClick={() => setActiveHold(null)}
                  >
                    ×
                  </button>
                </header>

                <div className="min-h-0 flex-1 space-y-4 overflow-y-auto bg-surface-muted px-4 py-4">
                  <div className="flex flex-col gap-1.5">
                    <label htmlFor={resolutionSelectId} className="text-sm font-medium text-navy">
                      Kết quả xử lý
                    </label>
                    <select
                      id={resolutionSelectId}
                      data-testid="worker-review-hold-resolution-select"
                      className={inputClass}
                      value={resolution}
                      disabled={submitting}
                      onChange={(event) =>
                        handleResolutionChange(event.target.value as ReviewHoldResolution)
                      }
                    >
                      {RESOLUTION_ORDER.filter(
                        (option) =>
                          option !== "CONFIRMED_TARGET" || activeHold.target_entry_id !== null,
                      ).map((option) => (
                        <option key={option} value={option}>
                          {REVIEW_HOLD_RESOLUTION_LABELS[option]}
                        </option>
                      ))}
                    </select>
                  </div>

                  {activeHold.target_entry_id !== null ? (
                    <label className="flex items-start gap-2 rounded-lg border border-border bg-surface p-3 text-sm">
                      <input
                        type="checkbox"
                        data-testid="worker-review-hold-confirm-target-checkbox"
                        className="mt-0.5 size-4 shrink-0 accent-primary"
                        checked={confirmTargetEntry}
                        disabled={confirmCheckboxDisabled}
                        onChange={(event) => setConfirmTargetEntry(event.target.checked)}
                      />
                      <span>
                        <span className="font-medium text-foreground">
                          Xác nhận đợt tiếp nhận tại {activeHold.target_project_name ?? "dự án mới"}
                        </span>
                        <span className="mt-0.5 block text-xs text-muted">
                          {resolution === "CONFIRMED_TARGET"
                            ? "Bắt buộc bật khi chọn Xác nhận đợt tiếp nhận mới."
                            : resolution === "KEPT_PENDING" || resolution === "DISMISSED"
                              ? "Tự động tắt để giữ nguyên trạng thái chờ xác nhận."
                              : "Tùy chọn xác nhận đợt tiếp nhận sau khi đối chiếu xong."}
                        </span>
                      </span>
                    </label>
                  ) : null}

                  <div className="flex flex-col gap-1.5">
                    <label htmlFor={noteId} className="text-sm font-medium text-navy">
                      Ghi chú xử lý (không bắt buộc)
                    </label>
                    <textarea
                      id={noteId}
                      data-testid="worker-review-hold-note"
                      maxLength={1000}
                      disabled={submitting}
                      placeholder="Nhập lý do hoặc kết quả kiểm tra đối chiếu…"
                      className="min-h-24 w-full rounded-lg border border-border bg-surface p-3 text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/40 disabled:opacity-60"
                      value={note}
                      onChange={(event) => setNote(event.target.value)}
                    />
                  </div>

                  {submitError ? (
                    <p
                      role="alert"
                      data-testid="worker-review-hold-error"
                      className="rounded-lg border border-red-500/40 bg-red-50 p-3 text-sm text-red-700 dark:bg-red-950/40 dark:text-red-300"
                    >
                      {submitError}
                    </p>
                  ) : null}
                </div>

                <footer className={styles.dialogFooter}>
                  <button
                    type="button"
                    className={secondaryBtn}
                    disabled={submitting}
                    onClick={() => setActiveHold(null)}
                  >
                    Hủy
                  </button>
                  <button
                    type="submit"
                    data-testid="worker-review-hold-submit"
                    className={primaryBtn}
                    disabled={submitting}
                    aria-busy={submitting}
                  >
                    {submitting ? "Đang lưu…" : "Xác nhận xử lý"}
                  </button>
                </footer>
              </form>
            ) : null}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </section>
  );
}
