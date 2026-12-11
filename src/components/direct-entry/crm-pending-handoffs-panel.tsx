"use client";

/**
 * QLDA panel for tab `Chờ tiếp nhận từ CRM` (`tab === "crm-handoff"`).
 *
 * Lists pending CRM-to-QLDA handoffs (`GET /api/crm/handoffs`, fail-open on 403/404)
 * and provides 3 actions per row:
 *  1. `Xem chi tiết` (reuses the in-place worker detail flow),
 *  2. `Tiếp nhận & Gán dự án` -> `/direct-entry?worker_id=<worker_id>&project_id=<target_project_id>`,
 *  3. `Từ chối tiếp nhận` -> `<FormDialog>` calling `POST /api/crm/handoffs/<conversion_id>/reject`.
 */

import { useCallback, useEffect, useId, useRef, useState } from "react";
import Link from "next/link";

import { RefreshCw, UserCheck } from "lucide-react";
import { StatusBadge } from "@/components/ui/badge";
import { buttonClasses } from "@/components/ui/button";
import { FormDialog } from "@/components/ui/form-dialog";
import { useNotify } from "@/components/ui/notify-provider";
import { formatVnDateTime } from "@/lib/vn-date-format";
import styles from "./worker-operations.module.css";

export const CRM_HANDOFFS_ENDPOINT = "/api/crm/handoffs";
export const CRM_NOTIFICATIONS_CHANGED_EVENT = "bi:crm-notifications-changed";
export const CRM_HANDOFF_REJECT_REASON_MIN = 3;
export const CRM_HANDOFF_REJECT_REASON_MAX = 500;
export const CRM_HANDOFF_REJECT_PLACEHOLDER =
  "VD: Ứng viên không đến nhận việc / Không đạt yêu cầu / Đổi dự án";

export type CrmPendingHandoffItem = {
  conversion_id: string;
  care_cycle_id: string;
  worker_id: string;
  worker_code: string;
  full_name: string;
  national_id: string | null;
  national_id_masked: string | null;
  phone: string | null;
  target_project_id: string;
  target_project_name: string;
  advisor_display_name: string;
  advisor_recruiter_id?: string | null;
  handoff_note: string | null;
  created_at: string;
  protection_expires_at: string | null;
};

export type CrmPendingHandoffsData = {
  total_count: number;
  items: CrmPendingHandoffItem[];
};

const buttonClass = buttonClasses({ variant: "outline", size: "sm" });
const primaryClass = buttonClasses({ variant: "primary", size: "sm" });
const rejectRowButtonClass = buttonClasses({
  variant: "outline",
  size: "sm",
  className:
    "border-rose-500/35 text-rose-700 hover:border-rose-500 hover:bg-rose-500/10 dark:border-rose-400/35 dark:text-rose-300",
});
const dangerClass = buttonClasses({ variant: "danger", size: "md" });
const modalCancelClass = buttonClasses({ variant: "secondary", size: "md" });
const infoClass =
  "rounded-lg border border-sky-500/40 bg-sky-50 p-3 text-sm text-sky-800 " +
  "dark:bg-sky-950/40 dark:text-sky-200";
const errorClass =
  "rounded-lg border border-red-500/40 bg-red-50 p-3 text-sm text-red-700 " +
  "dark:bg-red-950/40 dark:text-red-300";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nullableString(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

function makeRejectIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `crm-handoff-reject-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

const HANDOFF_UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function sanitizeOptionalUuid(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return HANDOFF_UUID_RE.test(trimmed) ? trimmed.toLowerCase() : null;
}

export function buildCrmHandoffAcceptHref(
  workerId: string,
  targetProjectId: string,
  advisorRecruiterId?: string | null,
): string {
  const cleanRecruiterId = sanitizeOptionalUuid(advisorRecruiterId);
  return (
    `/direct-entry?worker_id=${encodeURIComponent(workerId)}` +
    `&project_id=${encodeURIComponent(targetProjectId)}` +
    (cleanRecruiterId
      ? `&recruiter_id=${encodeURIComponent(cleanRecruiterId)}`
      : "")
  );
}

export function validateCrmHandoffRejectReason(
  raw: string,
): { ok: true; reason: string } | { ok: false; message: string } {
  const trimmed = raw.trim();
  if (
    trimmed.length < CRM_HANDOFF_REJECT_REASON_MIN ||
    trimmed.length > CRM_HANDOFF_REJECT_REASON_MAX
  ) {
    return {
      ok: false,
      message: `Vui lòng nhập lý do từ chối từ ${CRM_HANDOFF_REJECT_REASON_MIN} đến ${CRM_HANDOFF_REJECT_REASON_MAX} ký tự.`,
    };
  }
  return { ok: true, reason: trimmed };
}

export function parseCrmPendingHandoffsResponse(payload: unknown): CrmPendingHandoffsData {
  if (!isRecord(payload) || payload.ok !== true || !isRecord(payload.data)) {
    return { total_count: 0, items: [] };
  }
  const data = payload.data;
  const rawItems = Array.isArray(data.items) ? data.items : [];
  const items: CrmPendingHandoffItem[] = [];
  for (const raw of rawItems) {
    if (!isRecord(raw)) continue;
    if (
      typeof raw.conversion_id !== "string" ||
      typeof raw.care_cycle_id !== "string" ||
      typeof raw.worker_id !== "string" ||
      typeof raw.worker_code !== "string" ||
      typeof raw.full_name !== "string" ||
      typeof raw.target_project_id !== "string" ||
      typeof raw.target_project_name !== "string" ||
      typeof raw.created_at !== "string"
    ) {
      continue;
    }
    items.push({
      conversion_id: raw.conversion_id,
      care_cycle_id: raw.care_cycle_id,
      worker_id: raw.worker_id,
      worker_code: raw.worker_code,
      full_name: raw.full_name,
      national_id: nullableString(raw.national_id),
      national_id_masked: nullableString(raw.national_id_masked),
      phone: nullableString(raw.phone),
      target_project_id: raw.target_project_id,
      target_project_name: raw.target_project_name,
      advisor_display_name:
        typeof raw.advisor_display_name === "string" && raw.advisor_display_name.trim() !== ""
          ? raw.advisor_display_name.trim()
          : "Chuyên viên CRM",
      advisor_recruiter_id: sanitizeOptionalUuid(raw.advisor_recruiter_id),
      handoff_note: nullableString(raw.handoff_note),
      created_at: raw.created_at,
      protection_expires_at: nullableString(raw.protection_expires_at),
    });
  }
  const totalCount =
    typeof data.total_count === "number" &&
    Number.isSafeInteger(data.total_count) &&
    data.total_count >= 0
      ? data.total_count
      : items.length;
  return { total_count: totalCount, items };
}

function rejectErrorMessage(status: number, code: string | null): string {
  if (code === "HANDOFF_NOT_PENDING") {
    return "Hồ sơ bàn giao này đã được xử lý trước đó. Vui lòng tải lại danh sách.";
  }
  if (code === "CRM_VALIDATION_ERROR") {
    return `Vui lòng nhập lý do từ chối từ ${CRM_HANDOFF_REJECT_REASON_MIN} đến ${CRM_HANDOFF_REJECT_REASON_MAX} ký tự.`;
  }
  if (status === 401) {
    return "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.";
  }
  if (status === 403) {
    return "Bạn không có quyền từ chối bàn giao cho dự án này.";
  }
  if (status === 404) {
    return "Không tìm thấy hồ sơ bàn giao cần từ chối.";
  }
  return "Không thể từ chối tiếp nhận lúc này. Vui lòng thử lại.";
}

export type CrmPendingHandoffsPanelProps = {
  openingDetailWorkerId?: string | null;
  onViewWorkerDetail: (item: CrmPendingHandoffItem, opener: HTMLElement | null) => void;
  onPendingCountChange?: (nextCount: number) => void;
  onAccessDenied?: () => void;
};

export function CrmPendingHandoffsPanel({
  openingDetailWorkerId = null,
  onViewWorkerDetail,
  onPendingCountChange,
  onAccessDenied,
}: CrmPendingHandoffsPanelProps) {
  const notify = useNotify();
  const reasonId = useId();
  const rejectDescId = useId();

  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [errorText, setErrorText] = useState("");
  const [items, setItems] = useState<CrmPendingHandoffItem[]>([]);
  const [totalCount, setTotalCount] = useState(0);

  const [rejectTarget, setRejectTarget] = useState<CrmPendingHandoffItem | null>(null);
  const [rejectReason, setRejectReason] = useState("");
  const [rejectBusy, setRejectBusy] = useState(false);
  const [rejectError, setRejectError] = useState<string | null>(null);
  const rejectOpenerRef = useRef<HTMLElement | null>(null);
  const rejectKeyRef = useRef<{ fingerprint: string; key: string } | null>(null);
  const controllerRef = useRef<AbortController | null>(null);
  const callbacksRef = useRef({ onPendingCountChange, onAccessDenied });

  useEffect(() => {
    callbacksRef.current = { onPendingCountChange, onAccessDenied };
  }, [onPendingCountChange, onAccessDenied]);

  const loadHandoffs = useCallback(async () => {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    setState("loading");
    setErrorText("");
    try {
      const response = await fetch(CRM_HANDOFFS_ENDPOINT, {
        cache: "no-store",
        credentials: "same-origin",
        signal: controller.signal,
        headers: { accept: "application/json" },
      });
      if (controller.signal.aborted) return;
      if (response.status === 401 || response.status === 403 || response.status === 404) {
        setItems([]);
        setTotalCount(0);
        setState("ready");
        callbacksRef.current.onPendingCountChange?.(0);
        if (response.status === 401 || response.status === 403) {
          callbacksRef.current.onAccessDenied?.();
        }
        return;
      }
      const body = (await response.json().catch(() => null)) as unknown;
      if (controller.signal.aborted) return;
      if (response.status !== 200) {
        setState("error");
        setErrorText("Không tải được danh sách chờ tiếp nhận từ CRM. Vui lòng thử lại.");
        return;
      }
      const parsed = parseCrmPendingHandoffsResponse(body);
      setItems(parsed.items);
      setTotalCount(parsed.total_count);
      setState("ready");
      callbacksRef.current.onPendingCountChange?.(parsed.total_count);
    } catch {
      if (controller.signal.aborted) return;
      setState("error");
      setErrorText("Mất kết nối khi tải danh sách chờ tiếp nhận từ CRM.");
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void Promise.resolve().then(() => {
      if (!cancelled) {
        void loadHandoffs();
      }
    });
    return () => {
      cancelled = true;
      controllerRef.current?.abort();
    };
  }, [loadHandoffs]);

  function openRejectDialog(item: CrmPendingHandoffItem, opener: HTMLElement | null): void {
    rejectOpenerRef.current = opener;
    rejectKeyRef.current = null;
    setRejectTarget(item);
    setRejectReason("");
    setRejectError(null);
  }

  async function handleRejectSubmit(event: React.FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!rejectTarget || rejectBusy) return;
    const validated = validateCrmHandoffRejectReason(rejectReason);
    if (!validated.ok) {
      setRejectError(validated.message);
      return;
    }

    const fingerprint = `${rejectTarget.conversion_id}:${validated.reason}`;
    if (rejectKeyRef.current?.fingerprint !== fingerprint) {
      rejectKeyRef.current = { fingerprint, key: makeRejectIdempotencyKey() };
    }

    setRejectBusy(true);
    setRejectError(null);
    try {
      const response = await fetch(
        `${CRM_HANDOFFS_ENDPOINT}/${encodeURIComponent(rejectTarget.conversion_id)}/reject`,
        {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "content-type": "application/json",
            accept: "application/json",
            "Idempotency-Key": rejectKeyRef.current.key,
          },
          body: JSON.stringify({ reason: validated.reason }),
        },
      );
      const body = (await response.json().catch(() => null)) as {
        ok?: unknown;
        code?: unknown;
      } | null;
      setRejectBusy(false);

      if (response.status !== 200 || body?.ok !== true) {
        const code = typeof body?.code === "string" ? body.code : null;
        setRejectError(rejectErrorMessage(response.status, code));
        return;
      }

      const rejectedId = rejectTarget.conversion_id;
      const rejectedName = rejectTarget.full_name;
      const nextCount = Math.max(0, totalCount - 1);
      setItems((curr) => curr.filter((row) => row.conversion_id !== rejectedId));
      setTotalCount(nextCount);
      callbacksRef.current.onPendingCountChange?.(nextCount);
      rejectKeyRef.current = null;
      setRejectTarget(null);
      setRejectReason("");
      setRejectError(null);
      if (typeof window !== "undefined") {
        window.dispatchEvent(new Event(CRM_NOTIFICATIONS_CHANGED_EVENT));
      }
      notify.success({
        title: `Đã từ chối tiếp nhận ${rejectedName} và gửi thông báo về chuyên viên CRM.`,
      });
    } catch {
      setRejectBusy(false);
      setRejectError("Mất kết nối khi gửi từ chối tiếp nhận. Bạn có thể thử lại an toàn.");
    }
  }

  return (
    <section
      aria-labelledby="crm-pending-handoffs-heading"
      data-testid="crm-pending-handoffs-panel"
      className={styles.rootSearchCard + " !gap-4 !rounded-2xl !p-4 sm:!p-5"}
    >
      <div className={styles.rootSearchHeader + " border-b border-border pb-3"}>
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 id="crm-pending-handoffs-heading" className="text-base font-semibold text-navy">
              Chờ tiếp nhận từ CRM
            </h2>
            <StatusBadge tone={totalCount > 0 ? "primary" : "neutral"}>
              {totalCount.toLocaleString("vi-VN")} hồ sơ
            </StatusBadge>
          </div>
          <p className="max-w-3xl text-xs leading-relaxed text-muted">
            Ứng viên đã được chuyên viên CRM chốt nhận việc và bàn giao vào dự án bạn quản lý. Bấm{" "}
            <strong className="text-foreground">Tiếp nhận &amp; Gán dự án</strong> để mở sẵn hồ sơ cùng người tuyển CRM, hoặc{" "}
            <strong className="text-foreground">Từ chối tiếp nhận</strong> để trả lại chuyên viên chăm sóc.
          </p>
        </div>
        <button
          type="button"
          data-testid="crm-handoffs-refresh-btn"
          className={buttonClass + " shrink-0"}
          disabled={state === "loading"}
          onClick={() => void loadHandoffs()}
        >
          <RefreshCw className={"h-3.5 w-3.5" + (state === "loading" ? " animate-spin" : "")} aria-hidden="true" />
          <span>{state === "loading" ? "Đang tải…" : "Tải lại"}</span>
        </button>
      </div>

      {state === "loading" && items.length === 0 ? (
        <p role="status" className={infoClass}>
          Đang tải danh sách chờ tiếp nhận từ CRM…
        </p>
      ) : null}

      {state === "error" ? (
        <div role="alert" className={"flex flex-col gap-2 " + errorClass}>
          <span>{errorText}</span>
          <div>
            <button
              type="button"
              className={buttonClass}
              onClick={() => void loadHandoffs()}
            >
              Thử lại
            </button>
          </div>
        </div>
      ) : null}

      {state === "ready" && items.length === 0 ? (
        <p role="status" data-testid="crm-handoffs-empty" className={infoClass}>
          Hiện không có ứng viên nào từ CRM đang chờ tiếp nhận vào dự án của bạn.
        </p>
      ) : null}

      {items.length > 0 ? (
        <ul className="grid gap-3 m-0 p-0 list-none" data-testid="crm-handoffs-list">
          {items.map((item) => {
            const isOpeningDetail = openingDetailWorkerId === item.worker_id;
            return (
              <li
                key={item.conversion_id}
                data-testid={`crm-handoff-row-${item.conversion_id}`}
                className="flex flex-col gap-3 rounded-xl border border-border bg-surface-muted/45 p-3.5 transition-colors hover:border-primary/35 sm:p-4 lg:flex-row lg:items-center lg:justify-between"
              >
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <strong className="text-sm font-semibold text-navy sm:text-base">
                      {item.full_name}
                    </strong>
                    <span className="inline-flex items-center rounded-md border border-border bg-surface px-2 py-0.5 font-mono text-xs font-semibold text-navy">
                      {item.worker_code}
                    </span>
                    <StatusBadge tone="info" dot>
                      {item.target_project_name}
                    </StatusBadge>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted">
                    <span>
                      SĐT:{" "}
                      <strong className="font-mono text-foreground">
                        {item.phone ?? "—"}
                      </strong>
                    </span>
                    <span>
                      Chuyên viên CRM:{" "}
                      <strong className="text-foreground">
                        {item.advisor_display_name}
                      </strong>
                    </span>
                    <span>Bàn giao lúc: {formatVnDateTime(item.created_at)}</span>
                  </div>
                  {item.handoff_note ? (
                    <p
                      data-testid={`crm-handoff-note-${item.conversion_id}`}
                      className="rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-1.5 text-xs text-foreground"
                    >
                      Ghi chú bàn giao: {item.handoff_note}
                    </p>
                  ) : null}
                </div>

                <div className="flex flex-wrap items-center gap-2 lg:shrink-0 lg:justify-end">
                  <button
                    type="button"
                    data-testid={`crm-handoff-detail-${item.conversion_id}`}
                    className={buttonClass}
                    disabled={isOpeningDetail}
                    aria-busy={isOpeningDetail || undefined}
                    onClick={(event) => onViewWorkerDetail(item, event.currentTarget)}
                  >
                    {isOpeningDetail ? "Đang mở…" : "Xem chi tiết"}
                  </button>
                  <button
                    type="button"
                    data-testid={`crm-handoff-reject-${item.conversion_id}`}
                    className={rejectRowButtonClass}
                    onClick={(event) => openRejectDialog(item, event.currentTarget)}
                  >
                    Từ chối tiếp nhận
                  </button>
                  <Link
                    href={buildCrmHandoffAcceptHref(
                      item.worker_id,
                      item.target_project_id,
                      item.advisor_recruiter_id,
                    )}
                    data-testid={`crm-handoff-accept-${item.conversion_id}`}
                    className={primaryClass}
                  >
                    <UserCheck className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Tiếp nhận &amp; Gán dự án</span>
                  </Link>
                </div>
              </li>
            );
          })}
        </ul>
      ) : null}

      <FormDialog
        open={rejectTarget !== null}
        onOpenChange={(open) => {
          if (!open && !rejectBusy) {
            setRejectTarget(null);
            setRejectError(null);
          }
        }}
        title="Từ chối tiếp nhận ứng viên"
        description={
          rejectTarget ? (
            <>
              Ứng viên <strong>{rejectTarget.full_name}</strong> (
              <span className="font-mono">{rejectTarget.worker_code}</span>) — dự án{" "}
              <strong>{rejectTarget.target_project_name}</strong>.
            </>
          ) : undefined
        }
        descriptionId={rejectDescId}
        closeDisabled={rejectBusy}
        dataTestId="crm-handoff-reject-dialog"
        onCloseAutoFocus={(event) => {
          if (rejectOpenerRef.current && rejectOpenerRef.current.isConnected) {
            event.preventDefault();
            rejectOpenerRef.current.focus();
          }
        }}
      >
        <form className="space-y-4" onSubmit={(event) => void handleRejectSubmit(event)}>
          <div className="flex flex-col gap-1.5">
            <label htmlFor={reasonId} className="text-sm font-medium text-foreground">
              Lý do từ chối tiếp nhận <span className="text-red-600">*</span>
            </label>
            <textarea
              id={reasonId}
              data-testid="crm-handoff-reject-reason"
              required
              aria-required="true"
              minLength={CRM_HANDOFF_REJECT_REASON_MIN}
              maxLength={CRM_HANDOFF_REJECT_REASON_MAX}
              disabled={rejectBusy}
              placeholder={CRM_HANDOFF_REJECT_PLACEHOLDER}
              className="min-h-24 w-full rounded-lg border border-border bg-surface p-3 text-sm text-foreground outline-none focus:border-primary focus-visible:ring-2 focus-visible:ring-ring/40 disabled:opacity-60"
              value={rejectReason}
              onChange={(event) => {
                setRejectReason(event.target.value);
                setRejectError(null);
              }}
            />
            <span className="text-xs text-muted">
              Nhập từ {CRM_HANDOFF_REJECT_REASON_MIN} đến {CRM_HANDOFF_REJECT_REASON_MAX} ký tự ({rejectReason.trim().length}/{CRM_HANDOFF_REJECT_REASON_MAX}).
            </span>
          </div>

          {rejectError ? (
            <p role="alert" data-testid="crm-handoff-reject-error" className={errorClass}>
              {rejectError}
            </p>
          ) : null}

          <div className="flex flex-wrap justify-end gap-2 pt-2">
            <button
              type="button"
              className={modalCancelClass}
              disabled={rejectBusy}
              onClick={() => setRejectTarget(null)}
            >
              Hủy
            </button>
            <button
              type="submit"
              data-testid="crm-handoff-reject-submit"
              className={dangerClass}
              disabled={rejectBusy}
              aria-busy={rejectBusy || undefined}
            >
              {rejectBusy ? "Đang gửi…" : "Xác nhận từ chối"}
            </button>
          </div>
        </form>
      </FormDialog>
    </section>
  );
}
