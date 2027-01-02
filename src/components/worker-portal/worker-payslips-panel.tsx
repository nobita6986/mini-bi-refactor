"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  Banknote,
  CheckCircle2,
  ExternalLink,
  Image as ImageIcon,
  MessageSquareWarning,
  RefreshCw,
  Send,
} from "lucide-react";

import type {
  WorkerPortalConfirmPayslipResult,
  WorkerPortalPayslipBatchKindFilter,
  WorkerPortalPayslipConfirmationState,
  WorkerPortalPayslipItem,
  WorkerPortalPayslipList,
  WorkerPortalPayslipPaymentStatus,
  WorkerPortalPayslipVisibleEvidence,
} from "@/lib/worker-portal/client";
import { cn } from "@/lib/utils";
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

export function formatPayslipVnd(raw: string | number | null | undefined): string {
  if (raw === null || raw === undefined || raw === "") return "0\u00A0₫";
  const str = String(raw).trim();
  if (!/^-?\d+(?:\.\d+)?$/.test(str)) return str;
  const neg = str.startsWith("-");
  const unsigned = neg ? str.slice(1) : str;
  const [intPart] = unsigned.split(".");
  const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `${neg ? "-" : ""}${grouped}\u00A0₫`;
}

function formatWorkdayNum(v: number | string | null | undefined): string {
  if (v === null || v === undefined || v === "") return "—";
  const n = Number(v);
  if (!Number.isFinite(n)) return "—";
  return Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/\.?0+$/, "");
}

export function workerPayslipPaymentBadgeMeta(
  status: WorkerPortalPayslipPaymentStatus,
): { label: string; tone: BadgeTone } {
  return status === "PAID"
    ? { label: "Đã thanh toán", tone: "success" }
    : { label: "Chờ thanh toán", tone: "warning" };
}

export function workerPayslipConfirmationBadgeMeta(
  state: WorkerPortalPayslipConfirmationState | null,
): { label: string; tone: BadgeTone } {
  switch (state) {
    case "CONFIRMED_BY_WORKER":
      return { label: "Đã xác nhận phiếu lương", tone: "success" };
    case "DISPUTED":
      return { label: "Đang báo sai lương", tone: "danger" };
    default:
      return { label: "Chờ bạn kiểm tra", tone: "info" };
  }
}

export function buildWorkerSalaryAdvancesHref(periodCode?: string | null): string {
  if (periodCode && /^\d{4}-(0[1-9]|1[0-2])$/.test(periodCode.trim())) {
    return `/worker/salary-advances?month=${encodeURIComponent(periodCode.trim())}`;
  }
  return "/worker/salary-advances";
}

export function buildWorkerPayslipEvidencePreviewUrl(
  payslipRowId: string,
  evidenceId: string,
): string {
  return `/api/worker/payslips/${encodeURIComponent(payslipRowId)}/evidence/${encodeURIComponent(evidenceId)}/preview`;
}

const BATCH_KIND_CHIPS: ReadonlyArray<{
  id: WorkerPortalPayslipBatchKindFilter;
  label: string;
}> = [
  { id: "ALL", label: "Tất cả" },
  { id: "WEEKLY", label: "Lương tuần" },
  { id: "MONTHLY", label: "Lương tháng" },
];

export function WorkerPayslipsPanel({
  initialData = null,
}: {
  initialData?: WorkerPortalPayslipList | null;
}) {
  const notify = useNotify();
  const [data, setData] = useState<WorkerPortalPayslipList | null>(initialData);
  const [loadState, setLoadState] = useState<
    "loading" | "loaded" | "session_expired" | "forbidden" | "network_error"
  >(initialData ? "loaded" : "loading");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [selectedPeriodId, setSelectedPeriodId] = useState<string>(
    initialData?.periods[0]?.period_id ?? "",
  );
  const [batchKindFilter, setBatchKindFilter] =
    useState<WorkerPortalPayslipBatchKindFilter>("ALL");
  const [periodMonthFilter, setPeriodMonthFilter] = useState<string>("");

  const [confirmingRowId, setConfirmingRowId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  // Worker-visible individual receipt evidence lightbox
  const [evidenceLightbox, setEvidenceLightbox] = useState<{
    payslipRowId: string;
    projectName: string;
    evidences: WorkerPortalPayslipVisibleEvidence[];
    activeIndex: number;
  } | null>(null);

  // Inline "Báo sai lương" dialog (PAYROLL_AMOUNT_MISMATCH via /api/worker/payslips/[rowId]/confirm)
  const [disputeTarget, setDisputeTarget] = useState<WorkerPortalPayslipItem | null>(
    null,
  );
  const [reasonText, setReasonText] = useState("");
  const [disputeBusy, setDisputeBusy] = useState(false);
  const [disputeError, setDisputeError] = useState<string | null>(null);
  const [disputeIdemKey, setDisputeIdemKey] = useState(() => newUuidKey());

  const loadPayslips = useCallback(
    async (
      periodId?: string,
      batchKind: WorkerPortalPayslipBatchKindFilter = "ALL",
      periodMonth?: string,
    ) => {
      setLoadState((prev) => (prev === "loaded" ? "loaded" : "loading"));
      setActionError(null);
      try {
        const sp = new URLSearchParams();
        if (periodId) sp.set("period_id", periodId);
        if (batchKind && batchKind !== "ALL") sp.set("batch_kind", batchKind);
        if (periodMonth && /^\d{4}-(0[1-9]|1[0-2])$/.test(periodMonth)) {
          sp.set("period_month", periodMonth);
        }
        const url = `/api/worker/payslips${sp.toString() ? `?${sp.toString()}` : ""}`;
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
          | ({ ok?: boolean; message?: string } & Partial<WorkerPortalPayslipList>)
          | null;
        if (!res.ok || !json?.ok || !json.worker || !Array.isArray(json.items)) {
          setErrorMsg(json?.message ?? "Không tải được phiếu lương của bạn.");
          setLoadState("network_error");
          return;
        }
        const payload: WorkerPortalPayslipList = {
          worker: json.worker,
          periods: Array.isArray(json.periods) ? json.periods : [],
          items: json.items,
        };
        setData(payload);
        setLoadState("loaded");
        if (!periodId && !periodMonth && payload.periods.length > 0) {
          setSelectedPeriodId((prev) => prev || payload.periods[0].period_id);
        }
      } catch {
        setErrorMsg("Mất kết nối máy chủ khi tải phiếu lương.");
        setLoadState("network_error");
      }
    },
    [],
  );

  useEffect(() => {
    if (initialData) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) void loadPayslips();
    });
    return () => {
      cancelled = true;
    };
  }, [initialData, loadPayslips]);

  const handleConfirmPayslip = async (item: WorkerPortalPayslipItem) => {
    if (confirmingRowId) return;
    setConfirmingRowId(item.payslip_row_id);
    setActionError(null);
    try {
      const res = await fetch(
        `/api/worker/payslips/${encodeURIComponent(item.payslip_row_id)}/confirm`,
        {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "content-type": "application/json",
            accept: "application/json",
          },
          body: JSON.stringify({ action: "CONFIRM" }),
        },
      );
      if (res.status === 401) {
        setLoadState("session_expired");
        return;
      }
      const json = (await res.json().catch(() => null)) as
        | ({ ok?: boolean; message?: string } & Partial<WorkerPortalConfirmPayslipResult>)
        | null;
      if (!res.ok || !json?.ok || !json.confirmation) {
        setActionError(
          json?.message ?? "Không thể xác nhận phiếu lương lúc này. Vui lòng thử lại.",
        );
        return;
      }
      notify.success({
        title: json.already_confirmed
          ? "Bạn đã xác nhận phiếu lương trước đó"
          : "Đã xác nhận phiếu lương đúng",
        description: `${item.project_name} · ${item.period_label}`,
      });
      await loadPayslips(
        selectedPeriodId || undefined,
        batchKindFilter,
        periodMonthFilter || undefined,
      );
    } catch {
      setActionError("Mất kết nối máy chủ khi xác nhận phiếu lương.");
    } finally {
      setConfirmingRowId(null);
    }
  };

  const handleSubmitDispute = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!disputeTarget || disputeBusy) return;
    if (reasonText.trim().length < 5) {
      setDisputeError("Vui lòng mô tả cụ thể khoản lương / khấu trừ chưa đúng (tối thiểu 5 ký tự).");
      return;
    }
    setDisputeBusy(true);
    setDisputeError(null);
    try {
      const res = await fetch(
        `/api/worker/payslips/${encodeURIComponent(disputeTarget.payslip_row_id)}/confirm`,
        {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "content-type": "application/json",
            accept: "application/json",
          },
          body: JSON.stringify({
            action: "DISPUTE",
            reason_text: reasonText.trim(),
            idempotency_key: disputeIdemKey,
          }),
        },
      );
      if (res.status === 401) {
        setLoadState("session_expired");
        return;
      }
      const json = (await res.json().catch(() => null)) as
        | ({ ok?: boolean; message?: string } & Partial<WorkerPortalConfirmPayslipResult>)
        | null;
      if (!res.ok || !json?.ok) {
        setDisputeError(json?.message ?? "Không gửi được yêu cầu báo sai lương.");
        return;
      }
      const code = json.dispute?.request_code ?? "";
      setDisputeTarget(null);
      setReasonText("");
      setDisputeIdemKey(newUuidKey());
      notify.success({
        title: code ? `Đã gửi báo sai lương (${code})` : "Đã gửi báo sai lương",
        description: "Kế toán dự án sẽ kiểm tra lại phiếu lương và phản hồi cho bạn.",
      });
      await loadPayslips(
        selectedPeriodId || undefined,
        batchKindFilter,
        periodMonthFilter || undefined,
      );
    } catch {
      setDisputeError("Mất kết nối máy chủ khi gửi báo sai lương.");
    } finally {
      setDisputeBusy(false);
    }
  };

  if (loadState === "loading") {
    return <WorkerPortalLoading label="Đang tải phiếu lương…" />;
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
        onRetry={() => void loadPayslips(selectedPeriodId || undefined)}
      />
    );
  }

  const uniqueEntryIds = Array.from(
    new Set(data.items.map((i) => i.entry_id).filter(Boolean)),
  );
  const primaryComplaintHref = buildPayrollComplaintHref(
    uniqueEntryIds.length === 1 ? uniqueEntryIds[0] : null,
  );

  return (
    <div className="space-y-4 sm:space-y-5" data-testid="worker-payslips-panel">
      <Card className="p-4 sm:p-6">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div className="space-y-1">
            <h2 className="text-lg font-bold tracking-tight text-[var(--navy)] sm:text-xl">
              Phiếu lương của tôi
            </h2>
            <p className="text-sm text-muted">
              Xem rõ lương tuần, lương tháng, khoản trừ ứng lương, thực lĩnh và ảnh xác nhận nhận lương.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor="worker-payslip-month" className="sr-only">
              Lọc theo tháng
            </label>
            <input
              id="worker-payslip-month"
              type="month"
              data-testid="worker-payslips-month-input"
              className="h-10 rounded-xl border border-border bg-surface px-2.5 font-mono text-xs font-medium text-foreground"
              value={periodMonthFilter}
              onChange={(e) => {
                const nextMonth = e.target.value;
                setPeriodMonthFilter(nextMonth);
                if (nextMonth) setSelectedPeriodId("");
                void loadPayslips(
                  nextMonth ? undefined : selectedPeriodId || undefined,
                  batchKindFilter,
                  nextMonth || undefined,
                );
              }}
            />

            {data.periods.length > 0 ? (
              <>
                <label htmlFor="worker-payslip-period" className="sr-only">
                  Chọn kỳ lương
                </label>
                <select
                  id="worker-payslip-period"
                  data-testid="worker-payslips-period-select"
                  className="h-10 rounded-xl border border-border bg-surface px-3 text-sm font-medium text-foreground"
                  value={selectedPeriodId}
                  onChange={(e) => {
                    const next = e.target.value;
                    setSelectedPeriodId(next);
                    setPeriodMonthFilter("");
                    void loadPayslips(next || undefined, batchKindFilter, undefined);
                  }}
                >
                  <option value="">Tất cả các kỳ gần đây</option>
                  {data.periods.map((p) => (
                    <option key={p.period_id} value={p.period_id}>
                      {p.label} ({p.period_code})
                    </option>
                  ))}
                </select>
              </>
            ) : null}

            <Button
              type="button"
              variant="outline"
              size="sm"
              aria-label="Làm mới phiếu lương"
              onClick={() =>
                void loadPayslips(
                  selectedPeriodId || undefined,
                  batchKindFilter,
                  periodMonthFilter || undefined,
                )
              }
            >
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
            </Button>
          </div>
        </div>

        {/* Batch Kind Filter Chips: Tất cả | Lương tuần | Lương tháng */}
        <div
          className="mt-3 flex flex-wrap items-center gap-1.5"
          role="group"
          aria-label="Lọc loại phiếu lương"
          data-testid="worker-payslips-kind-chips"
        >
          {BATCH_KIND_CHIPS.map((chip) => {
            const active = batchKindFilter === chip.id;
            return (
              <button
                key={chip.id}
                type="button"
                aria-pressed={active}
                data-testid={`worker-payslips-chip-${chip.id.toLowerCase()}`}
                className={cn(
                  "rounded-full border px-3.5 py-1.5 text-xs font-semibold transition-colors",
                  active
                    ? "border-primary bg-primary text-white shadow-sm"
                    : "border-border bg-surface text-foreground hover:bg-surface-muted",
                )}
                onClick={() => {
                  setBatchKindFilter(chip.id);
                  void loadPayslips(
                    selectedPeriodId || undefined,
                    chip.id,
                    periodMonthFilter || undefined,
                  );
                }}
              >
                {chip.label}
              </button>
            );
          })}
        </div>

        {actionError ? (
          <div className="mt-4">
            <StatusBanner tone="error" role="alert">
              <p className="text-xs sm:text-sm">{actionError}</p>
            </StatusBanner>
          </div>
        ) : null}

        {data.items.length === 0 ? (
          <div
            data-testid="worker-payslips-empty"
            className="mt-5 rounded-2xl border border-dashed border-border bg-surface-muted/35 px-4 py-8 text-center"
          >
            <p className="text-base font-semibold text-[var(--navy)]">
              Chưa có phiếu lương nào được phát hành
            </p>
            <p className="mt-1.5 text-sm text-muted">
              Sau khi kế toán chốt công và phát hành bảng lương dự án, phiếu lương chi tiết
              của bạn sẽ xuất hiện tại đây.
            </p>
          </div>
        ) : (
          <div className="mt-5 space-y-4">
            {data.items.map((item) => {
              const payMeta = workerPayslipPaymentBadgeMeta(item.payment_status);
              const confirmMeta = workerPayslipConfirmationBadgeMeta(
                item.confirmation_state,
              );
              const isConfirming = confirmingRowId === item.payslip_row_id;
              const advancesHref = buildWorkerSalaryAdvancesHref(item.period_code);

              return (
                <article
                  key={item.payslip_row_id}
                  data-testid={`worker-payslip-card-${item.payslip_row_id}`}
                  className="rounded-2xl border border-border/80 bg-surface-muted/35 p-4 text-sm sm:p-5 space-y-4"
                >
                  {/* Header */}
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <h3 className="text-base font-bold text-[var(--navy)] sm:text-lg">
                        {item.project_name}
                      </h3>
                      <p className="text-xs text-muted sm:text-sm">
                        Mã nhân viên:{" "}
                        <span className="font-mono font-semibold text-foreground">
                          {item.employee_code}
                        </span>{" "}
                        · Tổng công:{" "}
                        <span className="font-mono font-semibold text-foreground">
                          {formatWorkdayNum(item.total_workdays)}
                        </span>
                        {item.total_work_hours !== undefined &&
                        item.total_work_hours !== null ? (
                          <>
                            {" "}
                            · Tổng giờ:{" "}
                            <span
                              data-testid={`worker-payslip-hours-${item.payslip_row_id}`}
                              className="font-mono font-semibold text-foreground"
                            >
                              {formatWorkdayNum(item.total_work_hours)}h
                            </span>
                          </>
                        ) : null}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <StatusBadge
                        tone={item.batch_kind === "WEEKLY" ? "warning" : "primary"}
                        dataTestId={`worker-payslip-kind-badge-${item.payslip_row_id}`}
                      >
                        {item.batch_kind === "WEEKLY"
                          ? item.subperiod_label || "Lương tuần"
                          : "Lương tháng"}
                      </StatusBadge>
                      <StatusBadge tone="primary">
                        {item.period_label || item.period_code}
                      </StatusBadge>
                      <StatusBadge
                        tone={payMeta.tone}
                        dot
                        dataTestId={`worker-payslip-payment-badge-${item.payslip_row_id}`}
                      >
                        {payMeta.label}
                      </StatusBadge>
                      <StatusBadge
                        tone={confirmMeta.tone}
                        dataTestId={`worker-payslip-confirm-badge-${item.payslip_row_id}`}
                      >
                        {confirmMeta.label}
                      </StatusBadge>
                    </div>
                  </div>

                  {/* Highlighted Net Pay Banner */}
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-primary/25 bg-[var(--selected-bg)] px-4 py-3">
                    <div className="flex items-center gap-2.5">
                      <Banknote
                        className="h-5 w-5 shrink-0 text-primary"
                        aria-hidden="true"
                      />
                      <div>
                        <span className="block text-xs font-medium text-primary">
                          Thực lĩnh
                        </span>
                        <strong
                          data-testid={`worker-payslip-net-pay-${item.payslip_row_id}`}
                          className="font-mono text-xl font-bold tabular-nums text-[var(--navy)] sm:text-2xl"
                        >
                          {formatPayslipVnd(item.net_pay_vnd)}
                        </strong>
                      </div>
                    </div>
                    {item.paid_at ? (
                      <span className="text-xs text-muted">
                        Thanh toán lúc {formatVnDateTime(item.paid_at)}
                      </span>
                    ) : item.published_at ? (
                      <span className="text-xs text-muted">
                        Phát hành lúc {formatVnDateTime(item.published_at)}
                      </span>
                    ) : null}
                  </div>

                  {/* Itemized Breakdown */}
                  <dl className="grid grid-cols-1 gap-2 rounded-xl border border-border/70 bg-surface p-3.5 text-xs sm:grid-cols-2 sm:text-sm">
                    <div className="flex items-center justify-between gap-2 border-b border-border/50 pb-1.5">
                      <dt className="text-muted">Lương cơ bản</dt>
                      <dd className="font-mono font-semibold tabular-nums text-foreground">
                        {formatPayslipVnd(item.base_salary_vnd)}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between gap-2 border-b border-border/50 pb-1.5">
                      <dt className="text-muted">Lương tăng ca</dt>
                      <dd className="font-mono font-semibold tabular-nums text-foreground">
                        {formatPayslipVnd(item.overtime_salary_vnd)}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between gap-2 border-b border-border/50 pb-1.5">
                      <dt className="text-muted">Phụ cấp / Thưởng</dt>
                      <dd className="font-mono font-semibold tabular-nums text-foreground">
                        {formatPayslipVnd(item.allowance_bonus_vnd)}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between gap-2 border-b border-border/50 pb-1.5">
                      <dt className="font-semibold text-[var(--navy)]">Tổng thu nhập</dt>
                      <dd className="font-mono font-bold tabular-nums text-[var(--navy)]">
                        {formatPayslipVnd(item.gross_income_vnd)}
                      </dd>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/50 pb-1.5">
                      <dt className="text-muted">Trừ Lương tuần (W1..W5)</dt>
                      <dd
                        data-testid={`worker-payslip-weekly-deduct-${item.payslip_row_id}`}
                        className="font-mono font-semibold tabular-nums text-rose-700 dark:text-rose-300"
                      >
                        -{formatPayslipVnd(item.system_weekly_paid_total_vnd ?? "0")}
                      </dd>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/50 pb-1.5">
                      <dt className="flex flex-wrap items-center gap-1.5 text-muted">
                        <span>Trừ Ứng lương</span>
                        <Link
                          href={advancesHref}
                          data-testid={`worker-payslip-advances-link-${item.payslip_row_id}`}
                          className="inline-flex items-center gap-0.5 text-xs font-semibold text-primary underline-offset-2 hover:underline"
                        >
                          <span>Đối chiếu Ứng lương</span>
                          <ExternalLink className="h-3 w-3" aria-hidden="true" />
                        </Link>
                      </dt>
                      <dd className="font-mono font-semibold tabular-nums text-rose-700 dark:text-rose-300">
                        -{formatPayslipVnd(item.advance_deduction_vnd)}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between gap-2 border-b border-border/50 pb-1.5">
                      <dt className="text-muted">Trừ đồ/Khác</dt>
                      <dd
                        data-testid={`worker-payslip-gear-other-deduct-${item.payslip_row_id}`}
                        className="font-mono font-semibold tabular-nums text-foreground"
                      >
                        -
                        {formatPayslipVnd(
                          Number(item.uniform_gear_deduction_vnd ?? 0) +
                            Number(item.late_penalty_deduction_vnd ?? 0) +
                            Number(item.other_deduction_vnd ?? 0),
                        )}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between gap-2 border-b border-border/50 pb-1.5">
                      <dt className="text-muted">Gối âm kỳ trước</dt>
                      <dd
                        data-testid={`worker-payslip-prev-negative-${item.payslip_row_id}`}
                        className="font-mono font-semibold tabular-nums text-amber-700 dark:text-amber-300"
                      >
                        -{formatPayslipVnd(item.prev_negative_carryover_vnd ?? "0")}
                      </dd>
                    </div>
                  </dl>

                  {item.dispute_request_code ? (
                    <div className="rounded-xl border border-rose-500/30 bg-rose-500/5 px-3.5 py-2 text-xs text-rose-800 dark:text-rose-200">
                      Phiếu báo sai lương đang theo dõi:{" "}
                      <strong className="font-mono">{item.dispute_request_code}</strong>
                      {item.dispute_status ? ` (${item.dispute_status})` : ""}
                    </div>
                  ) : null}

                  {/* Actions */}
                  <div className="flex flex-col gap-2 pt-1 sm:flex-row sm:items-center sm:justify-end">
                    {Array.isArray(item.worker_visible_evidences) &&
                    item.worker_visible_evidences.length > 0 ? (
                      <Button
                        type="button"
                        variant="outline"
                        data-testid={`worker-payslip-evidence-btn-${item.payslip_row_id}`}
                        className="min-h-11 w-full sm:w-auto"
                        onClick={() =>
                          setEvidenceLightbox({
                            payslipRowId: item.payslip_row_id,
                            projectName: item.project_name,
                            evidences: item.worker_visible_evidences!,
                            activeIndex: 0,
                          })
                        }
                      >
                        <ImageIcon className="h-4 w-4" aria-hidden="true" />
                        <span>
                          Xem ảnh nhận lương ({item.worker_visible_evidences.length})
                        </span>
                      </Button>
                    ) : null}

                    {item.can_confirm ? (
                      <Button
                        type="button"
                        variant="primary"
                        loading={isConfirming}
                        disabled={confirmingRowId !== null && !isConfirming}
                        data-testid={`worker-payslip-confirm-btn-${item.payslip_row_id}`}
                        className="min-h-11 w-full sm:w-auto"
                        onClick={() => void handleConfirmPayslip(item)}
                      >
                        <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                        <span>Xác nhận phiếu lương</span>
                      </Button>
                    ) : null}

                    {item.can_dispute ? (
                      <Button
                        type="button"
                        variant="outline"
                        disabled={confirmingRowId !== null}
                        data-testid={`worker-payslip-dispute-btn-${item.payslip_row_id}`}
                        className="min-h-11 w-full sm:w-auto"
                        onClick={() => {
                          setDisputeTarget(item);
                          setReasonText("");
                          setDisputeError(null);
                          setDisputeIdemKey(newUuidKey());
                        }}
                      >
                        <MessageSquareWarning className="h-4 w-4" aria-hidden="true" />
                        <span>Báo sai lương</span>
                      </Button>
                    ) : null}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </Card>

      <Card className="border-primary/25 bg-[var(--selected-bg)]/55 p-4 sm:p-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-sm text-foreground/90">
            Cần gửi thêm ảnh chứng từ hoặc phản ánh khác về lương &amp; ứng lương?
          </p>
          <Link
            href={primaryComplaintHref}
            className={buttonClasses({ variant: "secondary", size: "sm" })}
          >
            <MessageSquareWarning className="h-4 w-4" aria-hidden="true" />
            <span>Mở mục Khiếu nại</span>
          </Link>
        </div>
      </Card>

      {/* Inline Báo sai lương Dialog */}
      <FormDialog
        open={disputeTarget !== null}
        onOpenChange={(next) => {
          if (!next && !disputeBusy) setDisputeTarget(null);
        }}
        closeDisabled={disputeBusy}
        dataTestId="worker-payslip-dispute-dialog"
        title={
          disputeTarget
            ? `Báo sai lương — ${disputeTarget.project_name}`
            : "Báo sai lương"
        }
        description={
          disputeTarget
            ? `${disputeTarget.period_label} · Thực lĩnh hiển thị: ${formatPayslipVnd(disputeTarget.net_pay_vnd)}`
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
              <span className="font-semibold text-[var(--navy)]">
                Nội dung sai lệch trên phiếu lương *
              </span>
              <textarea
                rows={3}
                required
                className="w-full rounded-xl border border-border bg-surface p-3 text-sm"
                placeholder="VD: Khoản phụ cấp chuyên cần hoặc khấu trừ ứng lương chưa đúng với thực tế..."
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
                data-testid="worker-payslip-dispute-submit-btn"
              >
                <Send className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Gửi báo sai lương</span>
              </Button>
            </div>
          </form>
        ) : null}
      </FormDialog>

      {/* Worker-Visible Individual Receipt Evidence Lightbox */}
      <FormDialog
        open={evidenceLightbox !== null}
        onOpenChange={(next) => {
          if (!next) setEvidenceLightbox(null);
        }}
        dataTestId="worker-payslip-evidence-lightbox"
        title={
          evidenceLightbox
            ? `Ảnh nhận lương — ${evidenceLightbox.projectName}`
            : "Ảnh nhận lương"
        }
      >
        {evidenceLightbox && evidenceLightbox.evidences[evidenceLightbox.activeIndex] ? (
          <div className="space-y-3">
            {(() => {
              const activeEv =
                evidenceLightbox.evidences[evidenceLightbox.activeIndex];
              const previewUrl = buildWorkerPayslipEvidencePreviewUrl(
                evidenceLightbox.payslipRowId,
                activeEv.evidence_id,
              );
              return (
                <>
                  <div className="overflow-hidden rounded-xl border border-border bg-surface-muted/40">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={previewUrl}
                      alt={activeEv.file_name}
                      className="max-h-[65vh] w-full object-contain"
                    />
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
                    <span>{activeEv.file_name}</span>
                    {evidenceLightbox.evidences.length > 1 ? (
                      <div className="flex items-center gap-1.5">
                        {evidenceLightbox.evidences.map((ev, idx) => (
                          <button
                            key={ev.evidence_id}
                            type="button"
                            className={cn(
                              "rounded-lg border px-2 py-1 text-xs font-semibold",
                              idx === evidenceLightbox.activeIndex
                                ? "border-primary bg-primary text-white"
                                : "border-border bg-surface text-foreground",
                            )}
                            onClick={() =>
                              setEvidenceLightbox((prev) =>
                                prev ? { ...prev, activeIndex: idx } : null,
                              )
                            }
                          >
                            Ảnh {idx + 1}
                          </button>
                        ))}
                      </div>
                    ) : null}
                  </div>
                </>
              );
            })()}
          </div>
        ) : null}
      </FormDialog>
    </div>
  );
}
