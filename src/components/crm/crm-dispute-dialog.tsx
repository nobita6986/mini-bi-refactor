"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  RefreshCw,
  Search,
  Send,
  X,
} from "lucide-react";
import { Dialog } from "radix-ui";

import {
  normalizeCrmDisputeLookupKey,
  type CrmAttributionDisputeItem,
  type CrmAttributionDisputeListResponse,
  type CrmAttributionDisputeStatus,
  type CrmCreateAttributionDisputeResult,
  type CrmDisputeLookupItem,
  type CrmDisputeLookupResponse,
  type CrmRecheckCycleDisputeResult,
} from "@/lib/crm/crm-contract";
import { StatusBadge, type BadgeTone } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useNotify } from "@/components/ui/notify-provider";
import { cn } from "@/lib/utils";
import {
  crmApiFetch,
  crmJsonRequest,
  formatHcmDateOnly,
  formatHcmDateTime,
  newIdempotencyKey,
} from "./crm-client-helpers";
import styles from "./crm-shared.module.css";

export function disputeStatusBadge(status: CrmAttributionDisputeStatus | string): {
  label: string;
  tone: BadgeTone;
} {
  switch (status) {
    case "OPEN":
      return { label: "Đang chờ duyệt", tone: "warning" };
    case "APPROVED_FOR_CLAIMANT":
      return { label: "Đã chấp nhận ghi công", tone: "success" };
    case "REJECTED":
      return { label: "Đã bác khiếu nại", tone: "danger" };
    case "CANCELLED":
      return { label: "Đã hủy", tone: "neutral" };
    default:
      return { label: status, tone: "neutral" };
  }
}

function pickPreferredDisputeEntryId(
  items: readonly CrmDisputeLookupItem[],
  preferredEntryId?: string | null,
): string {
  const eligible = items.filter((item) => !item.has_open_dispute_by_me);
  if (preferredEntryId && eligible.some((item) => item.entry_id === preferredEntryId)) {
    return preferredEntryId;
  }
  return eligible.length === 1 ? eligible[0].entry_id : "";
}

export function CrmDisputeDialog({
  open,
  onOpenChange,
  initialPhone = "",
  initialCareCycleId = null,
  initialCandidateName = null,
  initialEntryId = null,
  highlightDisputeId = null,
  initialLookupItems,
  initialDisputes,
  onOpenCareCycle,
  onSettled,
  onSubmitted,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialPhone?: string;
  initialCareCycleId?: string | null;
  initialCandidateName?: string | null;
  initialEntryId?: string | null;
  highlightDisputeId?: string | null;
  initialLookupItems?: CrmDisputeLookupItem[];
  initialDisputes?: CrmAttributionDisputeItem[];
  onOpenCareCycle?: (careCycleId: string) => void;
  onSettled?: (careCycleId: string) => void;
  onSubmitted?: () => void;
}) {
  const notify = useNotify();

  const [lookupInput, setLookupInput] = useState(initialPhone);
  const [lookupLoading, setLookupLoading] = useState(false);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [lookupDone, setLookupDone] = useState(initialLookupItems !== undefined);
  const [lookupItems, setLookupItems] = useState<CrmDisputeLookupItem[]>(
    initialLookupItems ?? [],
  );
  const [selectedEntryId, setSelectedEntryId] = useState<string>(() =>
    pickPreferredDisputeEntryId(initialLookupItems ?? [], initialEntryId),
  );

  const [reason, setReason] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const [myDisputes, setMyDisputes] = useState<CrmAttributionDisputeItem[]>(
    initialDisputes ?? [],
  );
  const [myDisputesLoading, setMyDisputesLoading] = useState(false);
  const [myDisputesError, setMyDisputesError] = useState<string | null>(null);
  const [recheckingDisputeId, setRecheckingDisputeId] = useState<string | null>(
    null,
  );

  const loadMyDisputes = useCallback(async () => {
    setMyDisputesLoading(true);
    setMyDisputesError(null);
    const res = await crmApiFetch<CrmAttributionDisputeListResponse>(
      "/api/crm/disputes?status=ALL&page=1&page_size=20",
    );
    setMyDisputesLoading(false);
    if (!res.ok) {
      setMyDisputesError(res.message);
      return;
    }
    setMyDisputes(res.data.items);
  }, []);

  const runLookup = useCallback(
    async (
      rawQuery: string,
      careCycleId: string | null,
      preferredEntryId?: string | null,
    ) => {
      const trimmed = rawQuery.trim();
      let normalizedKey: string | undefined;
      if (trimmed.length > 0) {
        const normalized = normalizeCrmDisputeLookupKey(trimmed);
        if (!normalized) {
          setLookupError(
            "Vui lòng nhập chính xác số điện thoại (10–11 số) hoặc số CCCD (12 số).",
          );
          return;
        }
        normalizedKey = normalized;
      } else if (!careCycleId) {
        setLookupError("Vui lòng nhập số điện thoại hoặc số CCCD 12 số cần tra cứu.");
        return;
      }

      setLookupLoading(true);
      setLookupError(null);
      const res = await crmJsonRequest<CrmDisputeLookupResponse>(
        "/api/crm/disputes/lookup",
        {
          method: "POST",
          body: {
            ...(normalizedKey ? { phone_or_cccd: normalizedKey } : {}),
            ...(careCycleId ? { care_cycle_id: careCycleId } : {}),
          },
        },
      );
      setLookupLoading(false);
      setLookupDone(true);
      if (!res.ok) {
        setLookupError(res.message);
        setLookupItems([]);
        setSelectedEntryId("");
        return;
      }
      setLookupItems(res.data.items);
      setSelectedEntryId(pickPreferredDisputeEntryId(res.data.items, preferredEntryId));
    },
    [],
  );

  useEffect(() => {
    if (!open) return;
    if (initialLookupItems !== undefined || initialDisputes !== undefined) {
      return;
    }
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      setLookupInput(initialPhone);
      setLookupError(null);
      setReason("");
      void loadMyDisputes();
      const canAutoLookup =
        Boolean(initialCareCycleId) ||
        Boolean(normalizeCrmDisputeLookupKey(initialPhone));
      if (canAutoLookup) {
        const autoQuery =
          initialCareCycleId && initialEntryId ? "" : initialPhone;
        void runLookup(autoQuery, initialCareCycleId, initialEntryId);
      } else {
        setLookupItems([]);
        setLookupDone(false);
        setSelectedEntryId("");
      }
    });
    return () => {
      cancelled = true;
    };
  }, [
    open,
    initialPhone,
    initialCareCycleId,
    initialEntryId,
    initialLookupItems,
    initialDisputes,
    loadMyDisputes,
    runLookup,
  ]);

  const handleLookupSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    void runLookup(lookupInput, initialCareCycleId, initialEntryId);
  };

  const handleSubmitDispute = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!selectedEntryId) {
      notify.warning({ title: "Vui lòng chọn hồ sơ đi làm thực tế cần khiếu nại." });
      return;
    }
    const trimmedReason = reason.trim();
    if (trimmedReason.length < 10 || trimmedReason.length > 1500) {
      notify.warning({
        title: "Lý do khiếu nại phải có từ 10 đến 1500 ký tự.",
      });
      return;
    }

    setSubmitting(true);
    const key = newIdempotencyKey("dispute");
    const res = await crmJsonRequest<CrmCreateAttributionDisputeResult>(
      "/api/crm/disputes",
      {
        method: "POST",
        idempotencyKey: key,
        body: {
          entry_id: selectedEntryId,
          reason: trimmedReason,
          care_cycle_id: initialCareCycleId ?? null,
          idempotency_key: key,
        },
      },
    );
    setSubmitting(false);

    if (!res.ok) {
      notify.error({
        title: "Chưa gửi được khiếu nại ghi công",
        description: res.message,
      });
      return;
    }

    notify.success({
      title:
        "Đã gửi khiếu nại tới QLDA nhập liệu và bộ phận giải quyết khiếu nại",
    });
    if (typeof window !== "undefined") {
      window.dispatchEvent(new Event("bi:crm-notifications-changed"));
    }
    setReason("");
    setSelectedEntryId("");
    await Promise.all([
      loadMyDisputes(),
      runLookup(
        initialCareCycleId && initialEntryId ? "" : lookupInput,
        initialCareCycleId,
        initialEntryId,
      ),
    ]);
    onSubmitted?.();
  };

  const handleRecheckDisputeItem = async (item: CrmAttributionDisputeItem) => {
    if (!item.care_cycle_id || recheckingDisputeId === item.dispute_id) return;
    setRecheckingDisputeId(item.dispute_id);
    const key = newIdempotencyKey("dlg_recheck_dispute");
    const res = await crmJsonRequest<CrmRecheckCycleDisputeResult>(
      `/api/crm/leads/${item.care_cycle_id}/recheck-dispute`,
      {
        method: "POST",
        idempotencyKey: key,
        body: { idempotency_key: key },
      },
    );
    setRecheckingDisputeId(null);
    if (!res.ok) {
      notify.error({
        title: "Chưa kiểm tra lại được trạng thái khiếu nại",
        description: res.message,
      });
      return;
    }
    if (res.data.settled) {
      notify.success({
        title:
          res.data.outcome === "CLOSED_NO_CONVERT"
            ? "Khiếu nại đã được giải quyết"
            : "Thông tin khiếu nại đã được sửa đúng!",
        description:
          res.data.outcome === "CLOSED_NO_CONVERT"
            ? "Hồ sơ đã hoàn tất xử lý và được ẩn khỏi cột Chờ dự án tiếp nhận."
            : "Dự án và nguồn tuyển trên hồ sơ NLĐ đã khớp — hệ thống đã ghi công và ẩn thẻ khỏi danh sách chờ.",
      });
      if (typeof window !== "undefined") {
        window.dispatchEvent(new Event("bi:crm-notifications-changed"));
      }
      await loadMyDisputes();
      onSettled?.(item.care_cycle_id);
      onSubmitted?.();
      return;
    }
    notify.info({
      title: "Thông tin tiếp nhận chưa thay đổi khớp",
      description:
        "Dự án hoặc nguồn tuyển trên hồ sơ NLĐ vẫn chưa khớp với thông tin CRM chỉ định.",
    });
    await loadMyDisputes();
  };

  const reasonLen = reason.trim().length;
  const orderedDisputes = useMemo(() => {
    if (!highlightDisputeId) return myDisputes;
    const target = myDisputes.find((d) => d.dispute_id === highlightDisputeId);
    if (!target) return myDisputes;
    return [
      target,
      ...myDisputes.filter((d) => d.dispute_id !== highlightDisputeId),
    ];
  }, [highlightDisputeId, myDisputes]);
  const showHistoryFirst = Boolean(highlightDisputeId);

  const historySection = (
    <section
      data-testid="crm-dispute-my-list"
      className="space-y-2.5 rounded-2xl border border-border bg-surface p-3.5 sm:p-4"
    >
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-[var(--navy)]">
          {showHistoryFirst
            ? `1. Kết quả & Lịch sử khiếu nại của tôi (${myDisputes.length})`
            : `2. Khiếu nại của tôi (${myDisputes.length})`}
        </h3>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={myDisputesLoading}
          onClick={() => void loadMyDisputes()}
        >
          <RefreshCw
            className={cn("h-3.5 w-3.5", myDisputesLoading && "animate-spin")}
            aria-hidden="true"
          />
          <span>Làm mới</span>
        </Button>
      </div>

      {myDisputesError ? (
        <p className="rounded-xl border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-xs text-rose-800 dark:text-rose-200">
          {myDisputesError}
        </p>
      ) : myDisputesLoading && orderedDisputes.length === 0 ? (
        <div className="h-16 animate-pulse rounded-xl bg-surface-muted" />
      ) : orderedDisputes.length === 0 ? (
        <p className="py-3 text-center text-xs text-muted">
          Bạn chưa có yêu cầu khiếu nại ghi công nào.
        </p>
      ) : (
        <div className="space-y-2">
          {orderedDisputes.map((item) => {
            const badge = disputeStatusBadge(item.status);
            const isHighlighted =
              Boolean(highlightDisputeId) && item.dispute_id === highlightDisputeId;
            const workerLookupQuery = item.worker_code || item.employee_code;
            return (
              <article
                key={item.dispute_id}
                data-testid={`crm-my-dispute-${item.dispute_id}`}
                data-highlighted={isHighlighted ? "true" : undefined}
                className={cn(
                  "space-y-1.5 rounded-xl border p-3 text-xs transition-colors",
                  isHighlighted
                    ? "border-primary bg-[var(--selected-bg)] ring-2 ring-primary/30"
                    : "border-border bg-surface-muted",
                )}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {isHighlighted ? (
                      <StatusBadge tone="primary" dot>
                        Thông báo vừa chọn
                      </StatusBadge>
                    ) : null}
                    <span className="font-semibold text-[var(--navy)]">
                      {item.worker_name ?? "Chưa rõ họ tên"}
                    </span>
                    {item.worker_code ? (
                      <StatusBadge tone="success">{item.worker_code}</StatusBadge>
                    ) : null}
                    <span className={cn("font-mono text-muted", styles.tabular)}>
                      {item.employee_code}
                    </span>
                    <StatusBadge tone={badge.tone} dot>
                      {badge.label}
                    </StatusBadge>
                    {item.qlda_response_status === "DECLINED" ? (
                      <StatusBadge tone="danger">
                        QLDA từ chối xử lý
                      </StatusBadge>
                    ) : item.qlda_response_status === "HANDLED" ? (
                      <StatusBadge tone="success">
                        QLDA đã xử lý
                      </StatusBadge>
                    ) : null}
                  </div>
                  <div className="flex items-center gap-1.5">
                    {item.status === "OPEN" && item.care_cycle_id ? (
                      <button
                        type="button"
                        data-testid={`crm-my-dispute-recheck-${item.dispute_id}`}
                        disabled={recheckingDisputeId === item.dispute_id}
                        aria-label="Kiểm tra xem QLDA đã sửa đúng thông tin chưa"
                        title="Kiểm tra xem QLDA đã sửa đúng thông tin chưa"
                        onClick={() => void handleRecheckDisputeItem(item)}
                        className="inline-flex h-7 w-7 items-center justify-center rounded-full border border-border bg-surface text-foreground transition-colors hover:border-primary hover:text-primary disabled:opacity-50"
                      >
                        <RefreshCw
                          className={cn(
                            "h-3.5 w-3.5",
                            recheckingDisputeId === item.dispute_id &&
                              "animate-spin",
                          )}
                          aria-hidden="true"
                        />
                      </button>
                    ) : null}
                    <span className={cn("text-[11px] text-muted", styles.tabular)}>
                      {formatHcmDateTime(item.created_at)}
                    </span>
                  </div>
                </div>
                <p className="text-muted">
                  {item.project_name} · Ngày vào làm:{" "}
                  <span className={styles.tabular}>
                    {formatHcmDateOnly(item.first_work_date)}
                  </span>
                  {item.live_entry_recruiter_name ? (
                    <>
                      {" "}
                      · Người tuyển hiện tại:{" "}
                      <strong className="text-foreground">
                        {item.live_entry_recruiter_name}
                      </strong>
                    </>
                  ) : null}
                </p>
                <p className="whitespace-pre-wrap text-foreground">
                  <span className="font-medium text-muted">Lý do: </span>
                  {item.reason}
                </p>
                {item.qlda_response_status &&
                item.qlda_response_status !== "PENDING" ? (
                  <p className="rounded-lg border border-border bg-surface px-2.5 py-1.5 text-foreground">
                    <strong>
                      {item.qlda_response_status === "DECLINED"
                        ? "Phản hồi từ QLDA (Từ chối xử lý): "
                        : "Phản hồi từ QLDA (Đồng ý): "}
                    </strong>
                    {item.qlda_response_note ?? "—"}
                    {item.qlda_responded_by_display_name
                      ? ` (${item.qlda_responded_by_display_name}${
                          item.qlda_responded_at
                            ? ` · ${formatHcmDateTime(item.qlda_responded_at)}`
                            : ""
                        })`
                      : ""}
                  </p>
                ) : null}
                {item.resolution_note ? (
                  <p className="flex items-start gap-1.5 rounded-lg border border-border bg-surface px-2.5 py-1.5 text-foreground">
                    <CheckCircle2
                      className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary"
                      aria-hidden="true"
                    />
                    <span>
                      <strong>Phản hồi Quản lý:</strong> {item.resolution_note}
                      {item.resolved_by_display_name
                        ? ` (${item.resolved_by_display_name}${item.resolved_at ? ` · ${formatHcmDateTime(item.resolved_at)}` : ""})`
                        : ""}
                    </span>
                  </p>
                ) : null}
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  {item.care_cycle_id && onOpenCareCycle ? (
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      data-testid={`crm-my-dispute-open-cycle-${item.dispute_id}`}
                      onClick={() => {
                        onOpenChange(false);
                        onOpenCareCycle(item.care_cycle_id!);
                      }}
                    >
                      <span>Xem hồ sơ chăm sóc</span>
                    </Button>
                  ) : null}
                  {workerLookupQuery ? (
                    <Link
                      href={`/direct-entry/workers?search=${encodeURIComponent(workerLookupQuery)}`}
                      onClick={() => onOpenChange(false)}
                      className="inline-flex min-h-8 items-center gap-1 rounded-full border border-border bg-surface px-2.5 py-1 text-[11px] font-medium text-foreground hover:border-primary hover:text-primary"
                    >
                      <ExternalLink className="h-3 w-3" aria-hidden="true" />
                      <span>Xem đợt làm việc NLĐ</span>
                    </Link>
                  ) : null}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && submitting) return;
        onOpenChange(nextOpen);
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay
          data-ui-overlay-motion="true"
          className="fixed inset-0 z-[65] bg-[var(--backdrop)] backdrop-blur-[7px]"
        />
        <Dialog.Content
          data-bi-overlay="true"
          data-testid="crm-dispute-dialog"
          data-ui-dialog-motion="true"
          aria-describedby={undefined}
          onEscapeKeyDown={(event) => {
            if (submitting) event.preventDefault();
          }}
          onPointerDownOutside={(event) => {
            if (submitting) event.preventDefault();
          }}
          onInteractOutside={(event) => {
            if (submitting) event.preventDefault();
          }}
          className={cn(
            "fixed inset-x-0 bottom-0 z-[70] max-h-[92dvh] w-full overflow-y-auto rounded-t-[24px] border border-border/80 border-t-2 border-t-primary bg-surface p-4 pb-[max(1.25rem,env(safe-area-inset-bottom))] text-foreground shadow-[var(--shadow-dialog)] focus:outline-none",
            "sm:inset-x-auto sm:bottom-auto sm:left-1/2 sm:top-1/2 sm:max-h-[90dvh] sm:w-[min(46rem,calc(100vw-2rem))] sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-[24px] sm:p-6",
          )}
        >
          <div
            aria-hidden="true"
            className="mx-auto mb-3 h-1.5 w-10 rounded-full bg-border sm:hidden"
          />

          <div className="flex items-start justify-between gap-4 border-b border-border pb-3.5">
            <div className="min-w-0">
              <Dialog.Title className="text-lg font-semibold tracking-tight text-[var(--navy)] sm:text-xl">
                Khiếu nại ghi công
              </Dialog.Title>
              <Dialog.Description className="mt-1 text-xs text-muted sm:text-sm">
                {initialCandidateName
                  ? `Hồ sơ: ${initialCandidateName} · `
                  : ""}
                Tra cứu hồ sơ đi làm thực tế (90 ngày gần nhất) theo SĐT hoặc CCCD 12 số để gửi đồng thời tới QLDA đã nhập (nếu nhập nhầm nguồn tuyển) và bộ phận giải quyết khiếu nại. Chỉ áp dụng cho hồ sơ đã lên Bước 4 (Chốt nhận việc / Bàn giao QLDA).
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <button
                type="button"
                aria-label="Đóng hộp thoại khiếu nại"
                disabled={submitting}
                className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-full border border-border bg-surface-muted text-foreground hover:border-primary hover:text-primary disabled:opacity-50 sm:min-h-9 sm:min-w-9"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </Dialog.Close>
          </div>

          <div className="mt-4 space-y-5">
            {showHistoryFirst ? historySection : null}

            {/* Part A: Lookup & Submit Dispute */}
            <section className="space-y-3 rounded-2xl border border-border bg-surface-muted p-3.5 sm:p-4">
              <h3 className="text-sm font-semibold text-[var(--navy)]">
                {showHistoryFirst
                  ? "2. Tra cứu & gửi khiếu nại mới"
                  : "1. Tra cứu hồ sơ đi làm thực tế"}
              </h3>

              <form
                onSubmit={handleLookupSubmit}
                className="flex flex-col gap-2 sm:flex-row sm:items-center"
              >
                <div className="relative min-w-0 flex-1">
                  <Search
                    className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted"
                    aria-hidden="true"
                  />
                  <input
                    type="text"
                    value={lookupInput}
                    onChange={(e) => setLookupInput(e.target.value)}
                    data-testid="crm-dispute-lookup-input"
                    aria-label="Số điện thoại hoặc số CCCD 12 số chính xác"
                    placeholder="Nhập chính xác SĐT (VD: 0912345678) hoặc CCCD 12 số..."
                    className={cn(
                      "min-h-11 w-full rounded-xl border border-border bg-surface py-2 pl-9 pr-3 text-xs text-foreground sm:min-h-10",
                      styles.tabular,
                    )}
                  />
                </div>
                <Button
                  type="submit"
                  variant="secondary"
                  size="sm"
                  loading={lookupLoading}
                  data-testid="crm-dispute-lookup-btn"
                  className={styles.touchTarget}
                >
                  <Search className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Tra cứu</span>
                </Button>
              </form>

              {lookupError ? (
                <p
                  role="alert"
                  className="flex items-center gap-1.5 rounded-xl border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-xs text-rose-800 dark:text-rose-200"
                >
                  <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{lookupError}</span>
                </p>
              ) : null}

              {lookupDone ? (
                <div data-testid="crm-dispute-lookup-results" className="space-y-2">
                  {lookupItems.length === 0 ? (
                    <p className="rounded-xl border border-dashed border-border bg-surface px-3 py-3 text-center text-xs text-muted">
                      Không tìm thấy hồ sơ đi làm thực tế nào trong 90 ngày gần nhất khớp SĐT / CCCD vừa nhập.
                    </p>
                  ) : (
                    <>
                      <p className="text-xs font-medium text-muted">
                        Chọn hồ sơ đi làm thực tế bạn muốn gửi khiếu nại ({lookupItems.length} kết quả):
                      </p>
                      <div className="space-y-2">
                        {lookupItems.map((item) => {
                          const isSelected = selectedEntryId === item.entry_id;
                          return (
                            <label
                              key={item.entry_id}
                              data-testid={`crm-dispute-entry-${item.entry_id}`}
                              className={cn(
                                "flex cursor-pointer items-start gap-2.5 rounded-xl border bg-surface p-3 text-xs transition-colors",
                                item.has_open_dispute_by_me
                                  ? "cursor-not-allowed border-border opacity-75"
                                  : isSelected
                                    ? "border-primary bg-[var(--selected-bg)]"
                                    : "border-border hover:border-primary/50",
                              )}
                            >
                              <input
                                type="radio"
                                name="crm-dispute-entry"
                                value={item.entry_id}
                                checked={isSelected}
                                disabled={item.has_open_dispute_by_me}
                                onChange={() => setSelectedEntryId(item.entry_id)}
                                className="mt-0.5 h-4 w-4 shrink-0 accent-primary"
                              />
                              <div className="min-w-0 flex-1 space-y-1">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="font-semibold text-[var(--navy)]">
                                    {item.worker_name ?? "Chưa rõ họ tên"}
                                  </span>
                                  {item.worker_code ? (
                                    <StatusBadge tone="success">
                                      {item.worker_code}
                                    </StatusBadge>
                                  ) : null}
                                  <span className={cn("font-mono text-muted", styles.tabular)}>
                                    {item.employee_code}
                                  </span>
                                  {item.has_open_dispute_by_me ? (
                                    <StatusBadge tone="warning">
                                      Bạn đã gửi khiếu nại đang chờ duyệt
                                    </StatusBadge>
                                  ) : null}
                                </div>
                                <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-muted">
                                  <span>
                                    Dự án:{" "}
                                    <strong className="text-foreground">
                                      {item.project_name}
                                    </strong>
                                  </span>
                                  <span className={styles.tabular}>
                                    Ngày vào làm:{" "}
                                    <strong className="text-foreground">
                                      {formatHcmDateOnly(item.first_work_date)}
                                    </strong>
                                  </span>
                                </div>
                                <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-muted">
                                  <span>
                                    Người tuyển QLDA:{" "}
                                    <strong className="text-foreground">
                                      {item.entry_recruiter_name}
                                    </strong>
                                  </span>
                                  <span>
                                    Ghi công CRM hiện tại:{" "}
                                    <strong className="text-foreground">
                                      {item.crm_owner_name ?? "Chưa có"}
                                    </strong>
                                  </span>
                                </div>
                              </div>
                            </label>
                          );
                        })}
                      </div>
                    </>
                  )}
                </div>
              ) : null}

              <form onSubmit={(e) => void handleSubmitDispute(e)} className="space-y-2.5 pt-1">
                <label className="block space-y-1 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-foreground">
                      Lý do &amp; căn cứ khiếu nại (10–1500 ký tự) *
                    </span>
                    <span className={cn("text-[11px] text-muted", styles.tabular)}>
                      {reasonLen} / 1500
                    </span>
                  </div>
                  <textarea
                    rows={3}
                    minLength={10}
                    maxLength={1500}
                    required
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    data-testid="crm-dispute-reason-input"
                    placeholder="Nêu rõ quá trình tư vấn, lịch hẹn phỏng vấn hoặc tin nhắn đã chăm sóc ứng viên..."
                    className="w-full rounded-xl border border-border bg-surface px-3 py-2 text-xs text-foreground"
                  />
                </label>

                <div className="flex flex-wrap items-center justify-end gap-2">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={submitting}
                    onClick={() => onOpenChange(false)}
                  >
                    Đóng
                  </Button>
                  <Button
                    type="submit"
                    variant="primary"
                    size="sm"
                    loading={submitting}
                    disabled={!selectedEntryId || reasonLen < 10}
                    data-testid="crm-dispute-submit-btn"
                  >
                    <Send className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Gửi khiếu nại ghi công</span>
                  </Button>
                </div>
              </form>
            </section>

            {!showHistoryFirst ? historySection : null}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
