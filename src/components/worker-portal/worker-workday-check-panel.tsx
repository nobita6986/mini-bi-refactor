"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  MessageSquareWarning,
  RefreshCw,
  Send,
} from "lucide-react";

import type {
  WorkerPortalConfirmWorkdayResult,
  WorkerPortalWorkdayCheckItem,
  WorkerPortalWorkdayCheckList,
  WorkerPortalWorkdayCheckWindowStatus,
  WorkerPortalWorkdayConfirmationState,
} from "@/lib/worker-portal/client";
import { formatVnDateTime } from "@/lib/vn-date-format";
import { StatusBadge, type BadgeTone } from "@/components/ui/badge";
import { Button, buttonClasses } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { FormDialog } from "@/components/ui/form-dialog";
import { useNotify } from "@/components/ui/notify-provider";
import { StatusBanner } from "@/components/ui/status-banner";
import { buildPayrollComplaintHref } from "./worker-disputes-panel";
import {
  WorkerPortalForbidden,
  WorkerPortalLoading,
  WorkerPortalNetworkError,
  WorkerPortalSessionExpired,
} from "./worker-portal-shell";

const WORKER_DISPUTE_REASON_OPTIONS = [
  { code: "MISSING_WORKDAYS", label: "Thiếu ngày công so với thực tế đi làm" },
  { code: "WRONG_HOURS", label: "Sai số giờ thực tế / tăng ca" },
  { code: "MISSING_OVERTIME", label: "Thiếu công Chủ nhật / ngày lễ" },
  { code: "OTHER", label: "Khiếu nại công / lương khác" },
] as const;

function newUuidKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  const hex = () =>
    Math.floor(Math.random() * 0xffffffff)
      .toString(16)
      .padStart(8, "0");
  return `${hex().slice(0, 8)}-${hex().slice(4, 8)}-4${hex().slice(5, 8)}-a${hex().slice(5, 8)}-${hex()}${hex().slice(0, 4)}`;
}

function formatWorkdayNum(v: number | string | null | undefined): string {
  if (v === null || v === undefined || v === "") return "—";
  const n = Number(v);
  if (!Number.isFinite(n)) return "—";
  return Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/\.?0+$/, "");
}

export function workdayCheckWindowBadgeMeta(
  status: WorkerPortalWorkdayCheckWindowStatus,
): { label: string; tone: BadgeTone } {
  switch (status) {
    case "OPEN":
      return { label: "Đang mở check công", tone: "warning" };
    case "FINALIZED":
      return { label: "Đã chốt công", tone: "success" };
    case "EXPIRED":
    default:
      return { label: "Hết hạn check công", tone: "neutral" };
  }
}

export function workdayConfirmationBadgeMeta(
  state: WorkerPortalWorkdayConfirmationState | null,
): { label: string; tone: BadgeTone } {
  switch (state) {
    case "CONFIRMED_BY_WORKER":
      return { label: "Đã xác nhận công đúng", tone: "success" };
    case "AUTO_CONFIRMED":
      return { label: "Tự động xác nhận", tone: "info" };
    case "DISPUTED":
      return { label: "Đang khiếu nại công", tone: "danger" };
    default:
      return { label: "Chờ bạn xác nhận", tone: "warning" };
  }
}

export function formatWorkdayCheckCountdown(
  deadlineIso: string | null | undefined,
  nowMs: number = Date.now(),
): { expired: boolean; label: string } {
  if (!deadlineIso) {
    return { expired: false, label: "Chưa có hạn check công" };
  }
  const targetMs = Date.parse(deadlineIso);
  if (!Number.isFinite(targetMs)) {
    return { expired: false, label: "—" };
  }
  const diffMs = targetMs - nowMs;
  if (diffMs <= 0) {
    return { expired: true, label: "Đã hết thời gian check công" };
  }
  const totalMinutes = Math.floor(diffMs / 60_000);
  const days = Math.floor(totalMinutes / (60 * 24));
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
  const minutes = totalMinutes % 60;
  if (days >= 1) {
    return {
      expired: false,
      label: `Còn ${days} ngày ${hours} giờ`,
    };
  }
  if (hours >= 1) {
    return {
      expired: false,
      label: `Còn ${hours} giờ ${minutes} phút`,
    };
  }
  return {
    expired: false,
    label: `Còn ${Math.max(1, minutes)} phút`,
  };
}

export function WorkerWorkdayCheckPanel({
  initialData = null,
  initialNowMs,
}: {
  initialData?: WorkerPortalWorkdayCheckList | null;
  initialNowMs?: number;
}) {
  const notify = useNotify();
  const [data, setData] = useState<WorkerPortalWorkdayCheckList | null>(initialData);
  const [loadState, setLoadState] = useState<
    "loading" | "loaded" | "session_expired" | "forbidden" | "network_error"
  >(initialData ? "loaded" : "loading");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [selectedPeriodId, setSelectedPeriodId] = useState<string>(
    initialData?.periods[0]?.period_id ?? "",
  );
  const [nowMs, setNowMs] = useState<number>(() => initialNowMs ?? Date.now());

  const [confirmingRowId, setConfirmingRowId] = useState<string | null>(null);
  const [expandedDetailRowIds, setExpandedDetailRowIds] = useState<
    Record<string, boolean>
  >({});
  const [actionError, setActionError] = useState<string | null>(null);

  // Inline WORKER_DISPUTE dialog state
  const [disputeTarget, setDisputeTarget] =
    useState<WorkerPortalWorkdayCheckItem | null>(null);
  const [reasonCode, setReasonCode] = useState<string>("MISSING_WORKDAYS");
  const [reasonText, setReasonText] = useState<string>("");
  const [expectedWorkdays, setExpectedWorkdays] = useState<string>("");
  const [disputeBusy, setDisputeBusy] = useState<boolean>(false);
  const [disputeError, setDisputeError] = useState<string | null>(null);
  const [disputeIdemKey, setDisputeIdemKey] = useState<string>(() => newUuidKey());

  useEffect(() => {
    if (initialNowMs !== undefined) return;
    const timer = setInterval(() => {
      setNowMs(Date.now());
    }, 60_000);
    return () => clearInterval(timer);
  }, [initialNowMs]);

  const loadChecks = useCallback(async (periodId?: string) => {
    setLoadState((prev) => (prev === "loaded" ? "loaded" : "loading"));
    setActionError(null);
    try {
      const sp = new URLSearchParams();
      if (periodId) sp.set("period_id", periodId);
      const url = `/api/worker/workday-check${sp.toString() ? `?${sp.toString()}` : ""}`;
      const res = await fetch(url, {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
      });
      if (res.status === 401) {
        setLoadState("session_expired");
        return;
      }
      if (res.status === 403) {
        setLoadState("forbidden");
        return;
      }
      const json = (await res.json().catch(() => null)) as
        | ({ ok?: boolean; message?: string } & Partial<WorkerPortalWorkdayCheckList>)
        | null;
      if (!res.ok || !json?.ok || !json.worker || !Array.isArray(json.items)) {
        setErrorMsg(json?.message ?? "Không tải được dữ liệu check công & bảng lương.");
        setLoadState("network_error");
        return;
      }
      const payload: WorkerPortalWorkdayCheckList = {
        worker: json.worker,
        periods: Array.isArray(json.periods) ? json.periods : [],
        items: json.items,
      };
      setData(payload);
      setLoadState("loaded");
      if (!periodId && payload.periods.length > 0) {
        setSelectedPeriodId((prev) => prev || payload.periods[0].period_id);
      }
    } catch {
      setErrorMsg("Mất kết nối máy chủ khi tải dữ liệu bảng công.");
      setLoadState("network_error");
    }
  }, []);

  useEffect(() => {
    if (initialData) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) void loadChecks();
    });
    return () => {
      cancelled = true;
    };
  }, [initialData, loadChecks]);

  const handleConfirmWorkday = async (item: WorkerPortalWorkdayCheckItem) => {
    if (confirmingRowId) return;
    setConfirmingRowId(item.row_id);
    setActionError(null);
    try {
      const res = await fetch("/api/worker/workday-check/confirm", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify({ row_id: item.row_id }),
      });
      if (res.status === 401) {
        setLoadState("session_expired");
        return;
      }
      const json = (await res.json().catch(() => null)) as
        | ({ ok?: boolean; message?: string } & Partial<WorkerPortalConfirmWorkdayResult>)
        | null;
      if (!res.ok || !json?.ok || !json.confirmation) {
        setActionError(
          json?.message ?? "Không thể xác nhận công đúng lúc này. Vui lòng thử lại.",
        );
        return;
      }
      notify.success({
        title: json.already_confirmed
          ? "Bạn đã xác nhận công đúng trước đó"
          : "Đã xác nhận công đúng",
        description: `${item.project_name} · ${item.period_label}`,
      });
      await loadChecks(selectedPeriodId || undefined);
    } catch {
      setActionError("Mất kết nối máy chủ khi gửi xác nhận công.");
    } finally {
      setConfirmingRowId(null);
    }
  };

  const openDisputeDialog = (item: WorkerPortalWorkdayCheckItem) => {
    setDisputeTarget(item);
    setReasonCode("MISSING_WORKDAYS");
    setReasonText("");
    setExpectedWorkdays("");
    setDisputeError(null);
    setDisputeIdemKey(newUuidKey());
  };

  const handleSubmitDispute = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!disputeTarget || disputeBusy) return;
    if (reasonText.trim().length < 5) {
      setDisputeError("Vui lòng mô tả cụ thể sai lệch ngày công (tối thiểu 5 ký tự).");
      return;
    }
    setDisputeBusy(true);
    setDisputeError(null);
    try {
      const expNum = expectedWorkdays.trim() ? Number(expectedWorkdays.trim()) : null;
      const res = await fetch("/api/worker/disputes", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
          "idempotency-key": disputeIdemKey,
        },
        body: JSON.stringify({
          entry_id: disputeTarget.entry_id,
          period_id: disputeTarget.period_id,
          reason_code: reasonCode,
          reason_text: reasonText.trim(),
          expected_workdays:
            expNum !== null && Number.isFinite(expNum) && expNum >= 0 ? expNum : null,
          note: null,
          idempotency_key: disputeIdemKey,
        }),
      });
      if (res.status === 401) {
        setLoadState("session_expired");
        return;
      }
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        data?: { dispute?: { request_code?: string } };
        message?: string;
      } | null;
      if (!res.ok || !json?.ok) {
        setDisputeError(json?.message ?? "Không gửi được yêu cầu báo sai công.");
        return;
      }
      const code = json.data?.dispute?.request_code ?? "";
      setDisputeTarget(null);
      setDisputeIdemKey(newUuidKey());
      notify.success({
        title: code ? `Đã gửi báo sai công (${code})` : "Đã gửi báo sai công",
        description: "Quản lý dự án và Kế toán dự án sẽ kiểm tra đối chiếu lại.",
      });
      await loadChecks(selectedPeriodId || undefined);
    } catch {
      setDisputeError("Mất kết nối máy chủ khi gửi báo sai công.");
    } finally {
      setDisputeBusy(false);
    }
  };

  if (loadState === "loading") {
    return (
      <div className="space-y-4">
        <header className="space-y-1">
          <h1 className="text-2xl font-bold tracking-tight text-[var(--navy)] sm:text-3xl">
            Bảng lương của tôi
          </h1>
          <p className="text-sm text-muted sm:text-base">
            Kiểm tra số ngày công đã chốt và xác nhận trước khi làm bảng lương.
          </p>
        </header>
        <WorkerPortalLoading label="Đang tải bảng công & lương…" />
      </div>
    );
  }
  if (loadState === "session_expired") {
    return <WorkerPortalSessionExpired nextPath="/worker/payroll" />;
  }
  if (loadState === "forbidden") {
    return <WorkerPortalForbidden />;
  }
  if (loadState === "network_error" || !data) {
    return (
      <WorkerPortalNetworkError
        message={errorMsg ?? undefined}
        onRetry={() => void loadChecks(selectedPeriodId || undefined)}
      />
    );
  }

  const verifiedItems = data.items.filter(
    (item) =>
      item.match_tier === "AUTO_DETERMINISTIC" || item.match_tier === "CONFIRMED_MANUAL",
  );
  const uniqueEntryIds = Array.from(new Set(verifiedItems.map((i) => i.entry_id)));
  const primaryComplaintHref = buildPayrollComplaintHref(
    uniqueEntryIds.length === 1 ? uniqueEntryIds[0] : null,
  );

  return (
    <div className="space-y-4 sm:space-y-5" data-testid="worker-workday-check-panel">
      <Card className="p-4 sm:p-6">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div className="space-y-1">
            <h1 className="text-2xl font-bold tracking-tight text-[var(--navy)] sm:text-3xl">
              Bảng lương của tôi
            </h1>
            <p className="text-sm text-muted sm:text-base">
              Kiểm tra số ngày công từng tháng, bấm xác nhận công đúng hoặc báo sai công
              ngay trong thời gian mở check công.
            </p>
          </div>

          {data.periods.length > 0 ? (
            <div className="flex items-center gap-2">
              <label htmlFor="worker-check-period" className="sr-only">
                Chọn kỳ công
              </label>
              <select
                id="worker-check-period"
                data-testid="worker-workday-check-period-select"
                className="h-10 rounded-xl border border-border bg-surface px-3 text-sm font-medium text-foreground"
                value={selectedPeriodId}
                onChange={(e) => {
                  const next = e.target.value;
                  setSelectedPeriodId(next);
                  void loadChecks(next || undefined);
                }}
              >
                <option value="">Tất cả các kỳ gần đây</option>
                {data.periods.map((p) => (
                  <option key={p.period_id} value={p.period_id}>
                    {p.label} ({p.period_code})
                  </option>
                ))}
              </select>
              <Button
                type="button"
                variant="outline"
                size="sm"
                aria-label="Làm mới bảng công"
                onClick={() => void loadChecks(selectedPeriodId || undefined)}
              >
                <RefreshCw className="h-4 w-4" aria-hidden="true" />
              </Button>
            </div>
          ) : null}
        </div>

        {actionError ? (
          <div className="mt-4">
            <StatusBanner tone="error" role="alert">
              <p className="text-xs sm:text-sm">{actionError}</p>
            </StatusBanner>
          </div>
        ) : null}

        {verifiedItems.length === 0 ? (
          <div
            data-testid="worker-workday-check-empty"
            className="mt-5 rounded-2xl border border-dashed border-border bg-surface-muted/35 px-4 py-8 text-center"
          >
            <p className="text-base font-semibold text-[var(--navy)]">
              Chưa có bảng công nào được phát hành
            </p>
            <p className="mt-1.5 text-sm text-muted sm:text-base">
              Khi kế toán dự án phát hành bảng công hàng tháng, số ngày công và nút xác
              nhận sẽ xuất hiện tại đây.
            </p>
          </div>
        ) : (
          <div className="mt-5 space-y-4">
            {verifiedItems.map((item) => {
              const windowMeta = workdayCheckWindowBadgeMeta(item.check_window_status);
              const confirmMeta = workdayConfirmationBadgeMeta(item.confirmation_state);
              const countdown = formatWorkdayCheckCountdown(item.check_deadline_at, nowMs);
              const isConfirming = confirmingRowId === item.row_id;

              return (
                <article
                  key={item.row_id}
                  data-testid={`worker-workday-check-item-${item.row_id}`}
                  className="rounded-2xl border border-border/80 bg-surface-muted/35 p-4 text-sm sm:p-5 space-y-3.5"
                >
                  {/* Top Header */}
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <h2 className="text-base font-bold text-[var(--navy)] sm:text-lg">
                        {item.project_name}
                      </h2>
                      <p className="text-xs text-muted sm:text-sm">
                        Mã nhân viên:{" "}
                        <span className="font-mono font-semibold text-foreground">
                          {item.employee_code}
                        </span>
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <StatusBadge tone="primary">
                        {item.period_label || item.period_code}
                      </StatusBadge>
                      <StatusBadge
                        tone={windowMeta.tone}
                        dot
                        dataTestId={`worker-check-window-badge-${item.row_id}`}
                      >
                        {windowMeta.label}
                      </StatusBadge>
                      <StatusBadge
                        tone={confirmMeta.tone}
                        dataTestId={`worker-confirm-state-badge-${item.row_id}`}
                      >
                        {confirmMeta.label}
                      </StatusBadge>
                    </div>
                  </div>

                  {/* Check Window Countdown Banner */}
                  <div
                    data-testid={`worker-check-countdown-${item.row_id}`}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/70 bg-surface px-3.5 py-2.5 text-xs sm:text-sm"
                  >
                    <div className="flex items-center gap-2 text-foreground">
                      <Clock
                        className="h-4 w-4 shrink-0 text-primary"
                        aria-hidden="true"
                      />
                      {item.check_window_status === "OPEN" ? (
                        <span>
                          <strong className="text-[var(--navy)]">{countdown.label}</strong>
                          {item.check_deadline_at
                            ? ` · Hạn check công: ${formatVnDateTime(item.check_deadline_at)}`
                            : ""}
                        </span>
                      ) : item.check_window_status === "FINALIZED" ? (
                        <span>
                          Kế toán đã chốt công sang làm lương
                          {item.workday_finalized_at
                            ? ` lúc ${formatVnDateTime(item.workday_finalized_at)}`
                            : ""}
                        </span>
                      ) : (
                        <span>
                          Đã hết thời gian check công
                          {item.check_deadline_at
                            ? ` (${formatVnDateTime(item.check_deadline_at)})`
                            : ""}
                          · Chờ kế toán chốt công sang làm lương
                        </span>
                      )}
                    </div>

                    {item.confirmed_at ? (
                      <span className="text-xs text-muted">
                        Xác nhận lúc {formatVnDateTime(item.confirmed_at)}
                      </span>
                    ) : null}
                  </div>

                  {item.dispute_request_code ? (
                    <div className="rounded-xl border border-rose-500/30 bg-rose-500/5 px-3.5 py-2 text-xs text-rose-800 dark:text-rose-200">
                      Phiếu báo sai công đang theo dõi:{" "}
                      <strong className="font-mono">{item.dispute_request_code}</strong>
                      {item.dispute_status ? ` (${item.dispute_status})` : ""}
                    </div>
                  ) : null}

                  {/* Workdays Breakdown */}
                  <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-5">
                    <div className="rounded-xl border border-border/70 bg-surface px-3 py-2.5">
                      <span className="block text-xs text-muted">Công HC</span>
                      <strong className="mt-0.5 block font-mono text-lg font-bold tabular-nums text-foreground">
                        {formatWorkdayNum(item.hc_workdays)}
                      </strong>
                    </div>
                    <div className="rounded-xl border border-border/70 bg-surface px-3 py-2.5">
                      <span className="block text-xs text-muted">Công CN</span>
                      <strong className="mt-0.5 block font-mono text-lg font-bold tabular-nums text-foreground">
                        {formatWorkdayNum(item.cn_workdays)}
                      </strong>
                    </div>
                    <div className="rounded-xl border border-border/70 bg-surface px-3 py-2.5">
                      <span className="block text-xs text-muted">Công lễ</span>
                      <strong className="mt-0.5 block font-mono text-lg font-bold tabular-nums text-foreground">
                        {formatWorkdayNum(item.holiday_workdays)}
                      </strong>
                    </div>
                    <div className="rounded-xl border border-primary/25 bg-[var(--selected-bg)] px-3 py-2.5">
                      <span className="block text-xs font-medium text-primary">Tổng công</span>
                      <strong className="mt-0.5 block font-mono text-lg font-bold tabular-nums text-[var(--navy)]">
                        {formatWorkdayNum(item.total_workdays)}
                      </strong>
                    </div>
                    <div className="rounded-xl border border-border/70 bg-surface px-3 py-2.5">
                      <span className="block text-xs text-muted">Tổng giờ</span>
                      <strong className="mt-0.5 block font-mono text-lg font-bold tabular-nums text-foreground">
                        {formatWorkdayNum(item.total_hours)}h
                      </strong>
                    </div>
                  </div>

                  {/* Expandable Shift Hours & Daily Breakdown (Wave 3) */}
                  {(() => {
                    const shiftObj = item.shift_hours_json ?? null;
                    const dailyEntries =
                      item.daily_breakdown_json &&
                      typeof item.daily_breakdown_json === "object"
                        ? Object.entries(item.daily_breakdown_json).sort(([a], [b]) =>
                            a.localeCompare(b),
                          )
                        : [];
                    const shiftBadges: Array<{ label: string; value: string }> = [];
                    if (shiftObj) {
                      const addShift = (key: string, label: string, suffix = "h") => {
                        const val = shiftObj[key];
                        if (typeof val === "number" && Number.isFinite(val) && val > 0) {
                          shiftBadges.push({
                            label,
                            value: `${formatWorkdayNum(val)}${suffix}`,
                          });
                        }
                      };
                      addShift("regular_day_100_h", "Ca ngày 100%");
                      addShift("regular_night_130_h", "Ca đêm 130%");
                      addShift("ot_day_150_h", "TC ngày 150%");
                      addShift("ot_night_150_h", "TC đêm 150%");
                      addShift("ot_night_200_h", "TC đêm 200%");
                      addShift("sunday_day_200_h", "CN ngày 200%");
                      addShift("sunday_night_270_h", "CN đêm 270%");
                      addShift("holiday_day_300_h", "Lễ ngày 300%");
                      addShift("holiday_night_390_h", "Lễ đêm 390%");
                      addShift("night_allowance_30_h", "PC đêm 30%");
                      addShift("paid_leave_h", "Phép năm");
                      addShift("meal_count", "Suất ăn", "");
                      addShift("late_minutes", "Đi muộn", "p");
                      addShift("early_leave_minutes", "Về sớm", "p");
                    }
                    const hasDetail = shiftBadges.length > 0 || dailyEntries.length > 0;
                    if (!hasDetail) return null;
                    const isExpanded = Boolean(expandedDetailRowIds[item.row_id]);
                    return (
                      <div
                        className="rounded-xl border border-border/70 bg-surface p-3 space-y-2.5"
                        data-testid={`worker-workday-breakdown-${item.row_id}`}
                      >
                        <button
                          type="button"
                          aria-expanded={isExpanded}
                          data-testid={`worker-workday-breakdown-toggle-${item.row_id}`}
                          className="flex w-full items-center justify-between text-xs font-semibold text-primary"
                          onClick={() =>
                            setExpandedDetailRowIds((prev) => ({
                              ...prev,
                              [item.row_id]: !prev[item.row_id],
                            }))
                          }
                        >
                          <span>
                            Chi tiết giờ theo loại ca &amp; từng ngày (
                            {dailyEntries.length > 0
                              ? `${dailyEntries.length} ngày`
                              : `${shiftBadges.length} mục ca`}
                            )
                          </span>
                          {isExpanded ? (
                            <ChevronUp className="h-4 w-4" aria-hidden="true" />
                          ) : (
                            <ChevronDown className="h-4 w-4" aria-hidden="true" />
                          )}
                        </button>

                        {isExpanded ? (
                          <div className="space-y-2.5 pt-1">
                            {shiftBadges.length > 0 ? (
                              <div className="flex flex-wrap gap-1.5">
                                {shiftBadges.map((b) => (
                                  <span
                                    key={b.label}
                                    className="inline-flex items-center gap-1 rounded-lg border border-border bg-surface-muted/50 px-2 py-1 text-[11px]"
                                  >
                                    <span className="text-muted">{b.label}:</span>
                                    <strong className="font-mono text-foreground">
                                      {b.value}
                                    </strong>
                                  </span>
                                ))}
                              </div>
                            ) : null}

                            {dailyEntries.length > 0 ? (
                              <div className="max-h-56 overflow-y-auto rounded-lg border border-border/60">
                                <table className="w-full text-left text-[11px]">
                                  <thead>
                                    <tr className="border-b border-border bg-surface-muted/50 text-muted">
                                      <th className="px-2.5 py-1.5">Ngày</th>
                                      <th className="px-2.5 py-1.5 text-right">Ca ngày</th>
                                      <th className="px-2.5 py-1.5 text-right">Ca đêm</th>
                                      <th className="px-2.5 py-1.5 text-right">Tăng ca</th>
                                      <th className="px-2.5 py-1.5 text-right">CN / Lễ</th>
                                      <th className="px-2.5 py-1.5">Ghi chú</th>
                                    </tr>
                                  </thead>
                                  <tbody className="divide-y divide-border/50">
                                    {dailyEntries.map(([dayKey, entry]) => {
                                      const regDay = Number(entry.regular_day ?? 0);
                                      const regNight = Number(entry.regular_night ?? 0);
                                      const ot =
                                        Number(entry.ot_150 ?? 0) +
                                        Number(entry.ot_200 ?? 0);
                                      const sunHol =
                                        Number(entry.sunday ?? 0) +
                                        Number(entry.holiday ?? 0);
                                      const leaveCode =
                                        typeof entry.leave_code === "string"
                                          ? entry.leave_code
                                          : null;
                                      return (
                                        <tr key={dayKey}>
                                          <td className="px-2.5 py-1 font-mono">{dayKey}</td>
                                          <td className="px-2.5 py-1 text-right font-mono">
                                            {regDay > 0 ? `${formatWorkdayNum(regDay)}h` : "—"}
                                          </td>
                                          <td className="px-2.5 py-1 text-right font-mono">
                                            {regNight > 0 ? `${formatWorkdayNum(regNight)}h` : "—"}
                                          </td>
                                          <td className="px-2.5 py-1 text-right font-mono">
                                            {ot > 0 ? `${formatWorkdayNum(ot)}h` : "—"}
                                          </td>
                                          <td className="px-2.5 py-1 text-right font-mono">
                                            {sunHol > 0 ? `${formatWorkdayNum(sunHol)}h` : "—"}
                                          </td>
                                          <td className="px-2.5 py-1 text-muted">
                                            {leaveCode ?? "—"}
                                          </td>
                                        </tr>
                                      );
                                    })}
                                  </tbody>
                                </table>
                              </div>
                            ) : null}
                          </div>
                        ) : null}
                      </div>
                    );
                  })()}

                  {/* Worker Check Actions */}
                  <div className="flex flex-col gap-2 pt-1 sm:flex-row sm:items-center sm:justify-end">
                    {item.can_confirm ? (
                      <Button
                        type="button"
                        variant="primary"
                        loading={isConfirming}
                        disabled={confirmingRowId !== null && !isConfirming}
                        data-testid={`worker-workday-confirm-btn-${item.row_id}`}
                        className="min-h-11 w-full sm:w-auto"
                        onClick={() => void handleConfirmWorkday(item)}
                      >
                        <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                        <span>Xác nhận công đúng</span>
                      </Button>
                    ) : null}

                    {item.can_dispute ? (
                      <Button
                        type="button"
                        variant="outline"
                        disabled={confirmingRowId !== null}
                        data-testid={`worker-workday-dispute-btn-${item.row_id}`}
                        className="min-h-11 w-full sm:w-auto"
                        onClick={() => openDisputeDialog(item)}
                      >
                        <MessageSquareWarning className="h-4 w-4" aria-hidden="true" />
                        <span>Báo sai công</span>
                      </Button>
                    ) : null}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </Card>

      {/* Unified Complaints Callout */}
      <Card
        className="border-primary/25 bg-[var(--selected-bg)]/55 p-4 sm:p-6"
        data-testid="worker-payroll-complaint-callout"
      >
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-3">
            <span
              className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-primary/12 text-primary"
              aria-hidden="true"
            >
              <MessageSquareWarning className="h-5 w-5" />
            </span>
            <div className="space-y-1">
              <h2 className="text-base font-bold text-[var(--navy)] sm:text-lg">
                Cần phản ánh thêm về công hoặc lương?
              </h2>
              <p className="text-sm leading-relaxed text-foreground/90 sm:text-[15px]">
                Bạn có thể gửi phản ánh kèm ảnh chứng từ trực tiếp cho bộ phận Kế toán và
                Quản lý dự án kiểm tra.
              </p>
            </div>
          </div>

          <Link
            href={primaryComplaintHref}
            data-testid="worker-payroll-report-issue-link"
            className={buttonClasses({
              variant: "secondary",
              className: "min-h-11 w-full shrink-0 px-5 text-base font-semibold sm:w-auto",
            })}
          >
            <MessageSquareWarning className="h-4 w-4" aria-hidden="true" />
            <span>Gửi phản ánh công / lương</span>
          </Link>
        </div>
      </Card>

      {/* Inline WORKER_DISPUTE Dialog */}
      <FormDialog
        open={disputeTarget !== null}
        onOpenChange={(next) => {
          if (!next && !disputeBusy) setDisputeTarget(null);
        }}
        closeDisabled={disputeBusy}
        dataTestId="worker-workday-dispute-dialog"
        title={
          disputeTarget
            ? `Báo sai công — ${disputeTarget.project_name}`
            : "Báo sai công"
        }
        description={
          disputeTarget
            ? `${disputeTarget.period_label} · Mã NV: ${disputeTarget.employee_code}`
            : undefined
        }
      >
        {disputeTarget ? (
          <form onSubmit={handleSubmitDispute} className="space-y-3.5">
            {disputeError ? (
              <StatusBanner tone="error" role="alert">
                <p className="text-xs">{disputeError}</p>
              </StatusBanner>
            ) : null}

            <label className="flex flex-col gap-1 text-xs sm:text-sm">
              <span className="font-semibold text-[var(--navy)]">Loại sai lệch *</span>
              <select
                className="h-11 rounded-xl border border-border bg-surface px-3 text-sm"
                value={reasonCode}
                disabled={disputeBusy}
                onChange={(e) => setReasonCode(e.target.value)}
              >
                {WORKER_DISPUTE_REASON_OPTIONS.map((opt) => (
                  <option key={opt.code} value={opt.code}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>

            <label className="flex flex-col gap-1 text-xs sm:text-sm">
              <span className="font-semibold text-[var(--navy)]">
                Số ngày công thực tế (tùy chọn)
              </span>
              <input
                type="number"
                step="0.5"
                min={0}
                max={45}
                className="h-11 rounded-xl border border-border bg-surface px-3 text-sm"
                placeholder="VD: 26"
                value={expectedWorkdays}
                disabled={disputeBusy}
                onChange={(e) => setExpectedWorkdays(e.target.value)}
              />
            </label>

            <label className="flex flex-col gap-1 text-xs sm:text-sm">
              <span className="font-semibold text-[var(--navy)]">
                Mô tả chi tiết sai lệch *
              </span>
              <textarea
                rows={3}
                required
                className="w-full rounded-xl border border-border bg-surface p-3 text-sm"
                placeholder="VD: Em đi làm đủ 26 ngày nhưng bảng công chỉ ghi nhận 24 ngày..."
                value={reasonText}
                disabled={disputeBusy}
                onChange={(e) => setReasonText(e.target.value)}
              />
            </label>

            <div className="flex justify-end gap-2 border-t border-border pt-3">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={disputeBusy}
                onClick={() => setDisputeTarget(null)}
              >
                Hủy
              </Button>
              <Button
                type="submit"
                variant="primary"
                size="sm"
                loading={disputeBusy}
                data-testid="worker-workday-dispute-submit-btn"
              >
                <Send className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Gửi báo sai công</span>
              </Button>
            </div>
          </form>
        ) : null}
      </FormDialog>
    </div>
  );
}
