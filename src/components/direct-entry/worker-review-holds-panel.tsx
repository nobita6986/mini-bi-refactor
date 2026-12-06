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
  workStatusUiLabel,
} from "@/lib/direct-entry/display-labels";
import { formatHcmDateTime } from "@/lib/direct-entry/submission-lifecycle";

import styles from "./worker-review-holds-panel.module.css";

const REVIEW_HOLDS_ENDPOINT = "/api/direct-entry/worker-profiles/review-holds";

export type ReviewHoldStatusFilter = "OPEN" | "RESOLVED" | "ALL";
export type ReviewHoldResolution =
  | "ASSIGN_SOURCE"
  | "RESOLVED"
  | "CONFIRMED_TARGET"
  | "KEPT_PENDING"
  | "MERGED"
  | "DISMISSED";

export type ReviewHoldSourceEntry = {
  entry_id: string;
  employee_code: string | null;
  project_id: string | null;
  project_name: string | null;
  first_work_date: string | null;
  latest_status: string | null;
  voided: boolean;
  would_create_cycle?: boolean;
};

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
  source_entries: ReviewHoldSourceEntry[];
  active_cross_project_on_count: number;
  can_confirm_target_now: boolean;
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
    ASSIGN_SOURCE: "Gắn đợt nguồn",
    CONFIRMED_TARGET: "Xác nhận tiếp nhận",
    KEPT_PENDING: "Giữ chờ xác nhận",
    RESOLVED: "Đã đối chiếu xong",
    MERGED: "Đã hợp nhất hồ sơ",
    DISMISSED: "Bỏ qua cảnh báo",
  });

const TRANSFER_HOLD_REASONS = new Set([
  "AMBIGUOUS_MULTI_SOURCE_TRANSFER",
  "SOURCE_ENTRY_VOIDED",
]);

const TRANSFER_RESOLUTION_ORDER: readonly ReviewHoldResolution[] = [
  "ASSIGN_SOURCE",
  "CONFIRMED_TARGET",
  "KEPT_PENDING",
];

const GENERAL_RESOLUTION_ORDER: readonly ReviewHoldResolution[] = [
  "RESOLVED",
  "MERGED",
  "KEPT_PENDING",
  "DISMISSED",
  "CONFIRMED_TARGET",
];

export function isTransferReviewHoldReason(reason: string): boolean {
  return TRANSFER_HOLD_REASONS.has(reason);
}

export function reviewHoldSourceBadge(entry: Pick<ReviewHoldSourceEntry, "latest_status" | "voided">): {
  label: string;
  tone: "danger" | "warning" | "success" | "neutral";
} {
  if (entry.voided) {
    return { label: "Đã hủy", tone: "danger" };
  }
  const normalized = entry.latest_status?.trim().toUpperCase();
  if (normalized === "ON") {
    return { label: "Đang làm", tone: "warning" };
  }
  if (normalized === "OFF") {
    return { label: "Đã nghỉ", tone: "success" };
  }
  return { label: workStatusUiLabel(entry.latest_status), tone: "neutral" };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function projectReviewHoldSourceEntries(raw: unknown): ReviewHoldSourceEntry[] | null {
  if (!Array.isArray(raw)) return null;
  const out: ReviewHoldSourceEntry[] = [];
  for (const item of raw) {
    if (
      !isRecord(item) ||
      typeof item.entry_id !== "string" ||
      typeof item.voided !== "boolean" ||
      (item.would_create_cycle !== undefined && typeof item.would_create_cycle !== "boolean")
    ) {
      return null;
    }
    out.push({
      entry_id: item.entry_id,
      employee_code: typeof item.employee_code === "string" ? item.employee_code : null,
      project_id: typeof item.project_id === "string" ? item.project_id : null,
      project_name: typeof item.project_name === "string" ? item.project_name : null,
      first_work_date: typeof item.first_work_date === "string" ? item.first_work_date : null,
      latest_status: typeof item.latest_status === "string" ? item.latest_status : null,
      voided: item.voided,
      ...(item.would_create_cycle !== undefined
        ? { would_create_cycle: item.would_create_cycle }
        : {}),
    });
  }
  return out;
}

export function isReviewHoldResolutionPairValid(
  resolution: ReviewHoldResolution,
  confirmTargetEntry: boolean,
): boolean {
  if (resolution === "ASSIGN_SOURCE") return confirmTargetEntry === false;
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
  if (resolution === "ASSIGN_SOURCE") {
    return { resolution, confirm_target_entry: false };
  }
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
  item: Pick<
    ReviewHoldItem,
    "hold_reason" | "target_entry_id" | "can_confirm_target_now" | "source_entries"
  >,
): { resolution: ReviewHoldResolution; confirmTargetEntry: boolean; sourceEntryId: string } {
  if (isTransferReviewHoldReason(item.hold_reason) && item.target_entry_id !== null) {
    const firstAssignable = item.source_entries.find(
      (entry) => !entry.voided && !entry.would_create_cycle,
    );
    if (item.can_confirm_target_now) {
      return {
        resolution: "CONFIRMED_TARGET",
        confirmTargetEntry: true,
        sourceEntryId: firstAssignable?.entry_id ?? "",
      };
    }
    if (firstAssignable) {
      return {
        resolution: "ASSIGN_SOURCE",
        confirmTargetEntry: false,
        sourceEntryId: firstAssignable.entry_id,
      };
    }
    return {
      resolution: "KEPT_PENDING",
      confirmTargetEntry: false,
      sourceEntryId: "",
    };
  }
  return { resolution: "RESOLVED", confirmTargetEntry: false, sourceEntryId: "" };
}

export function projectReviewHoldsListResponse(payload: unknown): ReviewHoldItem[] | null {
  if (!isRecord(payload) || payload.ok !== true || !Array.isArray(payload.items)) {
    return null;
  }
  const items: ReviewHoldItem[] = [];
  for (const raw of payload.items) {
    if (!isRecord(raw)) return null;
    const sourceEntries = projectReviewHoldSourceEntries(raw.source_entries);
    if (
      typeof raw.hold_id !== "string" ||
      (raw.hold_status !== "OPEN" && raw.hold_status !== "RESOLVED") ||
      typeof raw.hold_reason !== "string" ||
      !isStringArray(raw.source_entry_ids) ||
      sourceEntries === null ||
      typeof raw.active_cross_project_on_count !== "number" ||
      !Number.isSafeInteger(raw.active_cross_project_on_count) ||
      raw.active_cross_project_on_count < 0 ||
      typeof raw.can_confirm_target_now !== "boolean" ||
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
      source_entries: sourceEntries,
      active_cross_project_on_count: raw.active_cross_project_on_count,
      can_confirm_target_now: raw.can_confirm_target_now,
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
  if (code === "REVIEW_HOLD_SOURCE_CYCLE") {
    return "Không thể gắn đợt nguồn này vì sẽ tạo vòng phụ thuộc giữa các đợt chuyển dự án.";
  }
  if (code === "REVIEW_HOLD_SOURCE_STILL_ACTIVE") {
    return "Còn đợt nguồn đang ON — hãy chọn đợt nguồn để gửi PM cho nghỉ trước.";
  }
  if (code === "REVIEW_HOLD_TRANSFER_UNRESOLVED") {
    return "Đợt tiếp nhận mới vẫn đang chờ xác nhận và chưa có đợt nguồn — hãy gắn đợt nguồn hoặc giữ chờ xác nhận.";
  }
  if (code === "WORKER_REVIEW_HOLD_SOURCE_INVALID" || code === "REVIEW_HOLD_SOURCE_INVALID") {
    return "Đợt nguồn đã chọn không hợp lệ hoặc đã bị hủy. Vui lòng chọn đợt nguồn khác.";
  }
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
  const sourceSelectId = useId();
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
  const [selectedSourceEntryId, setSelectedSourceEntryId] = useState("");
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
    setSelectedSourceEntryId(defaults.sourceEntryId);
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
    if (normalized.resolution === "ASSIGN_SOURCE" && selectedSourceEntryId === "" && activeHold) {
      const firstAssignable = activeHold.source_entries.find(
        (entry) => !entry.voided && !entry.would_create_cycle,
      );
      setSelectedSourceEntryId(firstAssignable?.entry_id ?? "");
    }
    setSubmitError(null);
  }

  async function submitResolve(event: React.FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!activeHold || submitting) return;
    const isTransferHold = isTransferReviewHoldReason(activeHold.hold_reason);
    const normalized = normalizeReviewHoldResolutionPair(
      resolution,
      confirmTargetEntry,
      activeHold.target_entry_id !== null,
    );
    if (normalized.resolution === "CONFIRMED_TARGET" && isTransferHold && !activeHold.can_confirm_target_now) {
      setSubmitError("Còn đợt nguồn đang ON — hãy chọn đợt nguồn để gửi PM cho nghỉ trước.");
      return;
    }
    if (normalized.resolution === "ASSIGN_SOURCE") {
      const chosenSource = activeHold.source_entries.find(
        (entry) => !entry.voided && entry.entry_id === selectedSourceEntryId.trim(),
      );
      if (!chosenSource) {
        setSubmitError("Vui lòng chọn đợt nguồn cần gắn trước khi xác nhận.");
        return;
      }
      if (chosenSource.would_create_cycle === true) {
        setSubmitError(reviewHoldResolveErrorMessage(409, "REVIEW_HOLD_SOURCE_CYCLE"));
        return;
      }
    }
    if (!isReviewHoldResolutionPairValid(normalized.resolution, normalized.confirm_target_entry)) {
      setSubmitError("Cặp lựa chọn xử lý và xác nhận đợt tiếp nhận không hợp lệ.");
      return;
    }
    const trimmedNote = note.trim();
    if (trimmedNote.length > 1000) {
      setSubmitError("Ghi chú xử lý không được vượt quá 1.000 ký tự.");
      return;
    }

    const requestBody =
      normalized.resolution === "ASSIGN_SOURCE"
        ? {
            resolution: "ASSIGN_SOURCE",
            source_entry_id: selectedSourceEntryId.trim(),
            ...(trimmedNote ? { note: trimmedNote } : {}),
          }
        : {
            resolution: normalized.resolution,
            confirm_target_entry: normalized.confirm_target_entry,
            ...(trimmedNote ? { note: trimmedNote } : {}),
          };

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
          body: JSON.stringify(requestBody),
        },
      );
      const payload = (await response.json().catch(() => null)) as {
        ok?: unknown;
        code?: unknown;
        message?: unknown;
        hold_status?: unknown;
        resolution?: unknown;
        target_entry_confirmed?: unknown;
        source_current_status?: unknown;
      } | null;
      if (response.status !== 200 || payload?.ok !== true) {
        const code = typeof payload?.code === "string" ? payload.code : null;
        const serverMessage =
          code === "REVIEW_HOLD_SOURCE_CYCLE" &&
          typeof payload?.message === "string" &&
          payload.message.trim().length > 0
            ? payload.message.trim()
            : null;
        const message = serverMessage ?? reviewHoldResolveErrorMessage(response.status, code);
        setSubmitError(message);
        if (response.status === 409 || response.status === 404) {
          void loadHolds(statusFilter);
        }
        return;
      }
      setActiveHold(null);
      let successTitle = "Đã xử lý hồ sơ đối chiếu.";
      if (normalized.resolution === "ASSIGN_SOURCE") {
        successTitle =
          payload.target_entry_confirmed === true
            ? "Đã gắn đợt nguồn (đã nghỉ) và xác nhận tiếp nhận ngay cho đợt mới."
            : "Đã gắn đợt nguồn và gửi thông báo cho QLDA đợt nguồn cho nghỉ. Đợt mới tiếp tục ở trạng thái Chờ xác nhận.";
      } else if (normalized.resolution === "KEPT_PENDING" || payload.hold_status === "OPEN") {
        successTitle = "Đã lưu ghi chú và giữ hồ sơ ở trạng thái Chờ xác nhận.";
      } else if (payload.target_entry_confirmed === true) {
        successTitle = "Đã xử lý đối chiếu và xác nhận đợt tiếp nhận.";
      }
      notify.success({
        title: successTitle,
        dedupeKey: "worker-review-hold-resolved",
      });
      await loadHolds(statusFilter);
      if (payload.hold_status !== "OPEN") {
        onResolved?.();
      }
    } catch {
      setSubmitError("Mất kết nối khi lưu kết quả đối chiếu. Vui lòng thử lại.");
    } finally {
      setSubmitting(false);
    }
  }

  const activeIsTransferHold = activeHold !== null && isTransferReviewHoldReason(activeHold.hold_reason);
  const assignableSources = activeHold
    ? activeHold.source_entries.filter((entry) => !entry.voided)
    : [];
  const selectedSourceEntry =
    assignableSources.find(
      (entry) => entry.entry_id === selectedSourceEntryId && !entry.would_create_cycle,
    ) ?? null;
  const availableResolutions: readonly ReviewHoldResolution[] = activeHold
    ? activeIsTransferHold
      ? [
          ...TRANSFER_RESOLUTION_ORDER,
          ...(activeHold.target_entry_id === null ||
          activeHold.target_intake_confirmation_status !== "PENDING"
            ? (["DISMISSED"] as const)
            : []),
        ]
      : GENERAL_RESOLUTION_ORDER.filter(
          (option) =>
            option !== "CONFIRMED_TARGET" ||
            (activeHold.target_entry_id !== null && activeHold.can_confirm_target_now),
        )
    : [];

  const confirmCheckboxDisabled =
    submitting ||
    activeHold?.target_entry_id === null ||
    resolution === "ASSIGN_SOURCE" ||
    resolution === "CONFIRMED_TARGET" ||
    resolution === "KEPT_PENDING" ||
    resolution === "DISMISSED";

  const submitBlocked =
    submitting ||
    (resolution === "ASSIGN_SOURCE" && selectedSourceEntry === null) ||
    (activeIsTransferHold && resolution === "CONFIRMED_TARGET" && !activeHold?.can_confirm_target_now);

  const submitButtonLabel = submitting
    ? "Đang lưu…"
    : resolution === "ASSIGN_SOURCE"
      ? "Gắn đợt nguồn"
      : resolution === "CONFIRMED_TARGET"
        ? "Xác nhận tiếp nhận"
        : resolution === "KEPT_PENDING"
          ? "Giữ chờ xác nhận"
          : "Xác nhận xử lý";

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
                          {item.source_entries.length > 0
                            ? `${item.source_entries.length} đợt liên quan (${item.active_cross_project_on_count} đang ON)`
                            : item.source_entry_ids.length > 0
                              ? `${item.source_entry_ids.length} đợt liên quan`
                              : "Không có đợt nguồn"}
                        </dd>
                      </div>
                      <div>
                        <dt>Thời điểm ghi nhận</dt>
                        <dd className="font-mono text-xs">{formatHcmDateTime(item.created_at)}</dd>
                      </div>
                    </dl>

                    {item.source_entries.length > 0 ? (
                      <ul
                        className={styles.sourceList}
                        data-testid={`worker-review-hold-sources-${item.hold_id}`}
                      >
                        {item.source_entries.map((source) => {
                          const badge = reviewHoldSourceBadge(source);
                          return (
                            <li key={source.entry_id} className={styles.sourceRow}>
                              <div className={styles.sourceMeta}>
                                <strong className="text-foreground">
                                  {source.project_name ?? source.project_id ?? "Không rõ dự án"}
                                </strong>
                                {source.employee_code ? (
                                  <span className="font-mono text-xs text-muted">
                                    {source.employee_code}
                                  </span>
                                ) : null}
                                {source.first_work_date ? (
                                  <span className="font-mono text-xs text-muted">
                                    Vào làm: {source.first_work_date}
                                  </span>
                                ) : null}
                              </div>
                              <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge>
                            </li>
                          );
                        })}
                      </ul>
                    ) : null}

                    {item.hold_status === "OPEN" && item.resolution_note ? (
                      <p
                        data-testid={`worker-review-hold-open-note-${item.hold_id}`}
                        className="text-xs text-muted"
                      >
                        Ghi chú giữ chờ: {item.resolution_note}
                      </p>
                    ) : null}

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
                  {activeHold.source_entries.length > 0 ? (
                    <div className="flex flex-col gap-1.5">
                      <span className="text-xs font-medium text-muted">
                        Danh sách đợt nguồn ({activeHold.source_entries.length})
                      </span>
                      <ul className={styles.sourceList} data-testid="worker-review-hold-dialog-sources">
                        {activeHold.source_entries.map((source) => {
                          const badge = reviewHoldSourceBadge(source);
                          return (
                            <li key={source.entry_id} className={styles.sourceRow}>
                              <div className={styles.sourceMeta}>
                                <strong className="text-foreground">
                                  {source.project_name ?? source.project_id ?? "Không rõ dự án"}
                                </strong>
                                {source.employee_code ? (
                                  <span className="font-mono text-xs text-muted">
                                    {source.employee_code}
                                  </span>
                                ) : null}
                                {source.first_work_date ? (
                                  <span className="font-mono text-xs text-muted">
                                    {source.first_work_date}
                                  </span>
                                ) : null}
                              </div>
                              <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge>
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  ) : null}

                  <div className="flex flex-col gap-1.5">
                    <label htmlFor={resolutionSelectId} className="text-sm font-medium text-navy">
                      Hành động xử lý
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
                      {availableResolutions.map((option) => {
                        const optionDisabled =
                          (option === "CONFIRMED_TARGET" &&
                            activeIsTransferHold &&
                            !activeHold.can_confirm_target_now) ||
                          (option === "ASSIGN_SOURCE" && assignableSources.length === 0);
                        return (
                          <option key={option} value={option} disabled={optionDisabled}>
                            {REVIEW_HOLD_RESOLUTION_LABELS[option]}
                          </option>
                        );
                      })}
                    </select>
                    {activeIsTransferHold && !activeHold.can_confirm_target_now ? (
                      <p
                        role="status"
                        data-testid="worker-review-hold-confirm-disabled-hint"
                        className="rounded-lg border border-amber-500/40 bg-amber-50 p-2.5 text-xs text-amber-800 dark:bg-amber-950/40 dark:text-amber-200"
                      >
                        Còn đợt nguồn đang ON — hãy chọn đợt nguồn để gửi PM cho nghỉ trước.
                      </p>
                    ) : null}
                  </div>

                  {resolution === "ASSIGN_SOURCE" ? (
                    <div className="flex flex-col gap-1.5">
                      <label htmlFor={sourceSelectId} className="text-sm font-medium text-navy">
                        Chọn đợt nguồn
                      </label>
                      {assignableSources.length > 0 ? (
                        <>
                          <select
                            id={sourceSelectId}
                            data-testid="worker-review-hold-source-select"
                            className={inputClass}
                            value={selectedSourceEntryId}
                            disabled={submitting}
                            onChange={(event) => {
                              setSelectedSourceEntryId(event.target.value);
                              setSubmitError(null);
                            }}
                          >
                            {assignableSources.map((source) => {
                              const badge = reviewHoldSourceBadge(source);
                              const labelParts = [
                                source.project_name ?? source.project_id ?? "Không rõ dự án",
                                source.employee_code ?? source.entry_id.slice(0, 8),
                                source.first_work_date ?? "—",
                                badge.label,
                              ];
                              const wouldCreateCycle = source.would_create_cycle === true;
                              return (
                                <option
                                  key={source.entry_id}
                                  value={source.entry_id}
                                  disabled={wouldCreateCycle}
                                >
                                  {`${labelParts.join(" · ")}${wouldCreateCycle ? " (tạo vòng phụ thuộc)" : ""}`}
                                </option>
                              );
                            })}
                          </select>
                          {selectedSourceEntry ? (
                            <p className="text-xs text-muted">
                              {selectedSourceEntry.latest_status?.toUpperCase() === "OFF"
                                ? "Đợt nguồn đã nghỉ: hệ thống sẽ gắn đợt nguồn và xác nhận tiếp nhận ngay cho đợt mới."
                                : "Đợt nguồn đang làm: hệ thống sẽ gắn đợt nguồn, gửi thông báo cho QLDA đợt nguồn cho nghỉ và giữ đợt mới ở trạng thái Chờ xác nhận."}
                            </p>
                          ) : assignableSources.length > 0 ? (
                            <p className="text-xs text-muted">
                              Các đợt nguồn hiện có đều tạo vòng phụ thuộc nên không thể gắn.
                            </p>
                          ) : null}
                        </>
                      ) : (
                        <p className="text-xs text-muted">
                          Không có đợt nguồn hợp lệ (chưa hủy) để gắn.
                        </p>
                      )}
                    </div>
                  ) : activeHold.target_entry_id !== null ? (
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
                          Xác nhận tiếp nhận tại {activeHold.target_project_name ?? "dự án mới"}
                        </span>
                        <span className="mt-0.5 block text-xs text-muted">
                          {resolution === "CONFIRMED_TARGET"
                            ? "Chỉ khả dụng khi không còn đợt nguồn khác đang làm (ON)."
                            : resolution === "KEPT_PENDING"
                              ? "Giữ hồ sơ hiển thị trong hàng đợi Chờ xử lý và lưu ghi chú theo dõi."
                              : resolution === "DISMISSED"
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
                    disabled={submitBlocked}
                    aria-busy={submitting}
                  >
                    {submitButtonLabel}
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
