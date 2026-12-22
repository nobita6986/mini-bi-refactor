"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { AlertCircle, CheckCircle2, FileText, MessageSquareWarning, Paperclip, Send } from "lucide-react";

import { StatusBadge } from "@/components/ui/badge";
import { Button, buttonClasses } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { useNotify } from "@/components/ui/notify-provider";
import { StatusBanner } from "@/components/ui/status-banner";
import {
  formatWorkerDateVi,
  WorkerPortalEmpty,
  WorkerPortalForbidden,
  WorkerPortalLoading,
  WorkerPortalNetworkError,
  WorkerPortalSessionExpired,
} from "./worker-portal-shell";

export type WorkerVerifiedPayrollRow = {
  row_id?: string;
  period_id?: string;
  period_code?: string | null;
  period_label?: string | null;
  company_raw?: string | null;
  hc_workdays?: number | string | null;
  cn_workdays?: number | string | null;
  holiday_workdays?: number | string | null;
  prev_month_workdays?: number | string | null;
  total_workdays?: number | string | null;
  total_hours?: number | string | null;
  match_tier: "AUTO_DETERMINISTIC" | "CONFIRMED_MANUAL";
};

export type WorkerDisputeEpisode = {
  entry_id: string;
  employee_code: string;
  project_id: string;
  project_name: string;
  assignment_kind: string;
  first_work_date: string | null;
  verified_payroll_rows: readonly WorkerVerifiedPayrollRow[];
};

export type WorkerDisputePeriod = {
  period_id: string;
  period_code: string;
  label: string;
  status?: string;
};

export type WorkerDisputeSummary = {
  request_id: string;
  request_code: string;
  status: string;
  project_id: string;
  project_name?: string | null;
  period_id?: string | null;
  reason_code?: string | null;
  reason_text?: string | null;
  decision_code?: string | null;
  compensation_amount_vnd?: string | number | null;
  created_at: string;
};

export type WorkerDisputesPayload = {
  worker: {
    worker_account_id: string;
    worker_id: string;
    worker_code: string;
    display_name: string;
  };
  periods: readonly WorkerDisputePeriod[];
  episodes: readonly WorkerDisputeEpisode[];
  disputes: readonly WorkerDisputeSummary[];
};

export type WorkerDisputeDetailPayload = {
  dispute: WorkerDisputeSummary & { note?: string | null };
  items: ReadonlyArray<{
    item_id: string;
    reason_code: string;
    reason_text: string;
    decision_code: string;
    compensation_amount_vnd: string | number;
    decision_note?: string | null;
  }>;
  timeline: ReadonlyArray<{
    event_id: string;
    event_type: string;
    actor_name?: string | null;
    note?: string | null;
    created_at: string;
  }>;
  attachments?: ReadonlyArray<{
    attachment_id: string;
    file_name: string;
    byte_size?: number;
    created_at: string;
  }>;
  verified_payroll_rows: readonly WorkerVerifiedPayrollRow[];
};

const WORKER_DISPUTE_STATUS_META: Readonly<
  Record<string, { label: string; tone: "success" | "warning" | "danger" | "info" | "neutral" | "primary" }>
> = {
  IN_PROGRESS: { label: "Đang xử lý", tone: "warning" },
  COMPLETED: { label: "Đã hoàn tất", tone: "success" },
  REJECTED: { label: "Từ chối", tone: "danger" },
  CHANGES_REQUESTED: { label: "Cần bổ sung", tone: "info" },
  WITHDRAWN: { label: "Đã rút", tone: "neutral" },
};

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
  const hex = () => Math.floor(Math.random() * 0xffffffff).toString(16).padStart(8, "0");
  return `${hex().slice(0, 8)}-${hex().slice(4, 8)}-4${hex().slice(5, 8)}-a${hex().slice(5, 8)}-${hex()}${hex().slice(0, 4)}`;
}

function formatNum(v: unknown): string {
  if (v === null || v === undefined || v === "") return "—";
  const n = Number(v);
  if (!Number.isFinite(n)) return "—";
  return Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/\.?0+$/, "");
}

function formatVnd(v: unknown): string {
  const n = Number(v ?? 0);
  if (!Number.isFinite(n) || n <= 0) return "0\u00A0₫";
  return `${Math.round(n).toLocaleString("vi-VN")}\u00A0₫`;
}

export function buildPayrollComplaintHref(entryId?: string | null): string {
  const params = new URLSearchParams({
    compose: "1",
    category: "PAYROLL_ADVANCE",
  });
  const trimmed = entryId?.trim() ?? "";
  if (trimmed !== "") {
    params.set("entry_id", trimmed);
  }
  return `/worker/complaints?${params.toString()}`;
}

export function WorkerDisputesPanel({
  mode = "payroll",
  initialData = null,
}: {
  mode?: "attendance" | "payroll";
  initialData?: WorkerDisputesPayload | null;
}) {
  const notify = useNotify();
  const [data, setData] = useState<WorkerDisputesPayload | null>(initialData);
  const [loadState, setLoadState] = useState<
    "loading" | "loaded" | "session_expired" | "forbidden" | "network_error"
  >(initialData ? "loaded" : "loading");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [selectedPeriodId, setSelectedPeriodId] = useState<string>(
    initialData?.periods[0]?.period_id ?? "",
  );
  const [entryId, setEntryId] = useState<string>(
    initialData?.episodes[0]?.entry_id ?? "",
  );
  const [reasonCode, setReasonCode] = useState<string>("MISSING_WORKDAYS");
  const [reasonText, setReasonText] = useState<string>("");
  const [expectedWorkdays, setExpectedWorkdays] = useState<string>("");
  const [note, setNote] = useState<string>("");
  const [submitBusy, setSubmitBusy] = useState(false);
  const [submitFeedback, setSubmitFeedback] = useState<{
    tone: "success" | "error";
    text: string;
  } | null>(null);
  const [idemKey, setIdemKey] = useState<string>(() => newUuidKey());

  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [detailById, setDetailById] = useState<Record<string, WorkerDisputeDetailPayload>>({});
  const [uploadingId, setUploadingId] = useState<string | null>(null);

  const loadDisputes = useCallback(async (periodFilter?: string) => {
    setLoadState((prev) => (prev === "loaded" ? "loaded" : "loading"));
    try {
      const sp = new URLSearchParams();
      if (periodFilter) sp.set("period_id", periodFilter);
      const url = `/api/worker/disputes${sp.toString() ? `?${sp.toString()}` : ""}`;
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
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        data?: WorkerDisputesPayload;
        message?: string;
      } | null;
      if (!res.ok || !json?.ok || !json.data) {
        setErrorMsg(json?.message ?? "Không tải được dữ liệu công & khiếu nại.");
        setLoadState("network_error");
        return;
      }
      const payload = json.data;
      setData(payload);
      setLoadState("loaded");
      if (!selectedPeriodId && payload.periods.length > 0) {
        setSelectedPeriodId(payload.periods[0].period_id);
      }
      if (!entryId && payload.episodes.length > 0) {
        setEntryId(payload.episodes[0].entry_id);
      }
    } catch {
      setErrorMsg("Mất kết nối khi tải dữ liệu công & khiếu nại.");
      setLoadState("network_error");
    }
  }, [selectedPeriodId, entryId]);

  useEffect(() => {
    if (initialData) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) void loadDisputes();
    });
    return () => {
      cancelled = true;
    };
  }, [initialData, loadDisputes]);

  const handleLoadDetail = async (requestId: string) => {
    if (expandedId === requestId) {
      setExpandedId(null);
      return;
    }
    setExpandedId(requestId);
    if (detailById[requestId]) return;
    try {
      const res = await fetch(`/api/worker/disputes/${encodeURIComponent(requestId)}`, {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
      });
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        data?: WorkerDisputeDetailPayload;
      } | null;
      if (res.ok && json?.ok && json.data) {
        setDetailById((prev) => ({ ...prev, [requestId]: json.data! }));
      }
    } catch {
      // Keep collapsed info visible fail-open
    }
  };

  const handleCreateDispute = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (submitBusy) return;
    if (!entryId || !selectedPeriodId) {
      setSubmitFeedback({
        tone: "error",
        text: "Vui lòng chọn đợt làm việc và kỳ công.",
      });
      return;
    }
    if (reasonText.trim().length < 5) {
      setSubmitFeedback({
        tone: "error",
        text: "Vui lòng mô tả cụ thể sai lệch ngày công (tối thiểu 5 ký tự).",
      });
      return;
    }
    setSubmitBusy(true);
    setSubmitFeedback(null);
    try {
      const expNum = expectedWorkdays.trim() ? Number(expectedWorkdays.trim()) : null;
      const res = await fetch("/api/worker/disputes", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
          "idempotency-key": idemKey,
        },
        body: JSON.stringify({
          entry_id: entryId,
          period_id: selectedPeriodId,
          reason_code: reasonCode,
          reason_text: reasonText.trim(),
          expected_workdays:
            expNum !== null && Number.isFinite(expNum) && expNum >= 0 ? expNum : null,
          note: note.trim() || null,
          idempotency_key: idemKey,
        }),
      });
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        data?: { dispute?: { request_code?: string } };
        message?: string;
      } | null;
      if (!res.ok || !json?.ok) {
        setSubmitFeedback({
          tone: "error",
          text: json?.message ?? "Không gửi được khiếu nại công/lương.",
        });
        return;
      }
      const code = json.data?.dispute?.request_code ?? "";
      setReasonText("");
      setExpectedWorkdays("");
      setNote("");
      setIdemKey(newUuidKey());
      notify.success({
        title: `Đã gửi khiếu nại ${code}`,
        description: "QLDA và Kế toán dự án sẽ kiểm tra đối chiếu.",
      });
      await loadDisputes(selectedPeriodId);
    } catch {
      setSubmitFeedback({
        tone: "error",
        text: "Mất kết nối máy chủ khi gửi khiếu nại.",
      });
    } finally {
      setSubmitBusy(false);
    }
  };

  const handleUploadAttachment = async (requestId: string, file: File) => {
    setUploadingId(requestId);
    try {
      const fd = new FormData();
      fd.append("file", file);
      fd.append("attachment_kind", "REQUEST_DOC");
      const res = await fetch(
        `/api/worker/disputes/${encodeURIComponent(requestId)}/attachments`,
        { method: "POST", credentials: "same-origin", body: fd },
      );
      if (res.ok) {
        notify.success({
          title: `Đã đính kèm chứng từ ${file.name}.`,
        });
        setDetailById((prev) => {
          const next = { ...prev };
          delete next[requestId];
          return next;
        });
        await handleLoadDetail(requestId);
      } else {
        const json = (await res.json().catch(() => null)) as { message?: string } | null;
        setSubmitFeedback({
          tone: "error",
          text: json?.message ?? "Không tải lên được tệp chứng từ.",
        });
      }
    } finally {
      setUploadingId(null);
    }
  };

  if (loadState === "loading") {
    if (mode === "payroll") {
      return (
        <div className="space-y-4">
          <header className="space-y-1">
            <h1 className="text-2xl font-bold tracking-tight text-[var(--navy)] sm:text-3xl">
              Bảng lương của tôi
            </h1>
            <p className="text-sm text-muted sm:text-base">
              Xem số ngày công và bảng lương theo từng tháng.
            </p>
          </header>
          <WorkerPortalLoading label="Đang tải bảng lương…" />
        </div>
      );
    }
    return <WorkerPortalLoading label="Đang tải công đã xác minh & khiếu nại..." />;
  }
  if (loadState === "session_expired") {
    return (
      <WorkerPortalSessionExpired
        nextPath={mode === "payroll" ? "/worker/payroll" : "/worker/attendance"}
      />
    );
  }
  if (loadState === "forbidden") {
    return <WorkerPortalForbidden />;
  }
  if (loadState === "network_error" || !data) {
    return (
      <WorkerPortalNetworkError
        message={errorMsg ?? undefined}
        onRetry={() => void loadDisputes(selectedPeriodId)}
      />
    );
  }

  // Strictly only verified rows (CONFIRMED_MANUAL / AUTO_DETERMINISTIC) returned per episode
  const verifiedRows = data.episodes.flatMap((ep) =>
    (ep.verified_payroll_rows ?? [])
      .filter(
        (r) =>
          r.match_tier === "AUTO_DETERMINISTIC" || r.match_tier === "CONFIRMED_MANUAL",
      )
      .map((r) => ({
        episode: ep,
        row: r,
      })),
  );

  if (mode === "payroll") {
    const primaryComplaintHref = buildPayrollComplaintHref(
      data.episodes.length === 1 ? data.episodes[0].entry_id : null,
    );
    return (
      <div className="space-y-4 sm:space-y-5" data-testid="worker-disputes-panel-payroll">
        {/* Single clean header + verified workdays/payroll lookup */}
        <Card className="p-4 sm:p-6">
          <div className="space-y-1">
            <h1 className="text-2xl font-bold tracking-tight text-[var(--navy)] sm:text-3xl">
              Bảng lương của tôi
            </h1>
            <p className="text-sm text-muted sm:text-base">
              Xem số ngày công và bảng lương theo từng tháng.
            </p>
          </div>

          {verifiedRows.length === 0 ? (
            <div
              data-testid="worker-payroll-empty"
              className="mt-5 rounded-2xl border border-dashed border-border bg-surface-muted/35 px-4 py-8 text-center"
            >
              <p className="text-base font-semibold text-[var(--navy)]">
                Chưa có bảng lương nào
              </p>
              <p className="mt-1.5 text-sm text-muted sm:text-base">
                Khi công ty chốt số ngày công và bảng lương hàng tháng, thông tin của bạn sẽ hiện ở đây.
              </p>
            </div>
          ) : (
            <div className="mt-5 space-y-3">
              {verifiedRows.map(({ episode, row }, idx) => (
                <article
                  key={row.row_id ?? `${episode.entry_id}-${idx}`}
                  data-testid={`worker-verified-row-${idx}`}
                  className="rounded-2xl border border-border/80 bg-surface-muted/35 p-4 text-sm sm:p-5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h2 className="text-base font-bold text-[var(--navy)] sm:text-lg">
                        {episode.project_name}
                      </h2>
                      <p className="text-xs text-muted sm:text-sm">
                        Mã nhân viên: <span className="font-mono font-semibold text-foreground">{episode.employee_code}</span>
                      </p>
                    </div>
                    <StatusBadge tone="primary">
                      {row.period_label || row.period_code || "Tháng đã chốt"}
                    </StatusBadge>
                  </div>

                  <div className="mt-3.5 grid grid-cols-2 gap-2.5 sm:grid-cols-5">
                    <div className="rounded-xl border border-border/70 bg-surface px-3 py-2.5">
                      <span className="block text-xs text-muted">Công HC</span>
                      <strong className="mt-0.5 block font-mono text-lg font-bold tabular-nums text-foreground">
                        {formatNum(row.hc_workdays)}
                      </strong>
                    </div>
                    <div className="rounded-xl border border-border/70 bg-surface px-3 py-2.5">
                      <span className="block text-xs text-muted">Công CN</span>
                      <strong className="mt-0.5 block font-mono text-lg font-bold tabular-nums text-foreground">
                        {formatNum(row.cn_workdays)}
                      </strong>
                    </div>
                    <div className="rounded-xl border border-border/70 bg-surface px-3 py-2.5">
                      <span className="block text-xs text-muted">Công lễ</span>
                      <strong className="mt-0.5 block font-mono text-lg font-bold tabular-nums text-foreground">
                        {formatNum(row.holiday_workdays)}
                      </strong>
                    </div>
                    <div className="rounded-xl border border-primary/25 bg-[var(--selected-bg)] px-3 py-2.5">
                      <span className="block text-xs font-medium text-primary">Tổng công</span>
                      <strong className="mt-0.5 block font-mono text-lg font-bold tabular-nums text-[var(--navy)]">
                        {formatNum(row.total_workdays)}
                      </strong>
                    </div>
                    <div className="rounded-xl border border-border/70 bg-surface px-3 py-2.5">
                      <span className="block text-xs text-muted">Tổng giờ</span>
                      <strong className="mt-0.5 block font-mono text-lg font-bold tabular-nums text-foreground">
                        {formatNum(row.total_hours)}h
                      </strong>
                    </div>
                  </div>

                  {data.episodes.length > 1 ? (
                    <div className="mt-3 flex justify-end">
                      <Link
                        href={buildPayrollComplaintHref(episode.entry_id)}
                        data-testid={`worker-payroll-row-report-${episode.entry_id}`}
                        className="inline-flex min-h-10 items-center gap-1.5 rounded-xl px-3 py-1.5 text-sm font-semibold text-primary hover:bg-[var(--selected-bg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                      >
                        <MessageSquareWarning className="h-4 w-4" aria-hidden="true" />
                        <span>Báo sai công / lương đợt này</span>
                      </Link>
                    </div>
                  ) : null}
                </article>
              ))}
            </div>
          )}
        </Card>

        {/* Single unified complaint CTA linking to /worker/complaints */}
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
                  Cần kiểm tra lại công hoặc lương?
                </h2>
                <p className="text-sm leading-relaxed text-foreground/90 sm:text-[15px]">
                  Thấy thiếu ngày công hoặc sai lương? Bấm nút bên dưới để gửi khiếu nại ngay cho công ty kiểm tra.
                </p>
              </div>
            </div>

            <Link
              href={primaryComplaintHref}
              data-testid="worker-payroll-report-issue-link"
              className={buttonClasses({
                variant: "primary",
                className: "min-h-11 w-full shrink-0 px-5 text-base font-semibold sm:w-auto",
              })}
            >
              <MessageSquareWarning className="h-4 w-4" aria-hidden="true" />
              <span>Báo sai công / lương</span>
            </Link>
          </div>

          {data.episodes.length > 1 ? (
            <div className="mt-4 border-t border-border/60 pt-3.5">
              <p className="text-xs font-medium text-muted sm:text-sm">
                Hoặc chọn nhanh nơi làm việc bạn muốn báo sai lệch:
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                {data.episodes.map((ep) => (
                  <Link
                    key={ep.entry_id}
                    href={buildPayrollComplaintHref(ep.entry_id)}
                    data-testid={`worker-payroll-episode-report-${ep.entry_id}`}
                    className="inline-flex min-h-10 items-center gap-1.5 rounded-full border border-border bg-surface px-3.5 py-1.5 text-sm font-medium text-foreground transition-colors hover:border-primary/50 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                  >
                    <span>{ep.project_name}</span>
                    <span className="font-mono text-xs text-muted">({ep.employee_code})</span>
                  </Link>
                ))}
              </div>
            </div>
          ) : null}
        </Card>
      </div>
    );
  }

  return (
    <div className="space-y-4" data-testid={`worker-disputes-panel-${mode}`}>
      {/* Verified Payroll Summary (Never exposes unverified rows) */}
      <Card>
        <CardHeader
          title="Công đối chiếu đã xác minh"
          description="Chỉ hiển thị dữ liệu công đã được khớp và xác minh cho hồ sơ của bạn."
          action={<StatusBadge tone="success">Đã xác minh</StatusBadge>}
        />
        {verifiedRows.length === 0 ? (
          <WorkerPortalEmpty
            title="Chưa có bảng công đã xác minh"
            description="Khi kế toán phát hành và xác minh công cho kỳ hiện tại, số công chuẩn của bạn sẽ hiển thị tại đây."
          />
        ) : (
          <div className="space-y-2.5">
            {verifiedRows.map(({ episode, row }, idx) => (
              <div
                key={row.row_id ?? `${episode.entry_id}-${idx}`}
                data-testid={`worker-verified-row-${idx}`}
                className="rounded-xl border border-border bg-surface-muted p-3 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-bold text-[var(--navy)]">
                    {episode.project_name} ({episode.employee_code})
                  </span>
                  <StatusBadge tone="primary">
                    {row.period_label || row.period_code || "Kỳ đã phát hành"}
                  </StatusBadge>
                </div>
                <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-5">
                  <div>
                    <span className="text-muted">Công HC: </span>
                    <strong className="tabular-nums">{formatNum(row.hc_workdays)}</strong>
                  </div>
                  <div>
                    <span className="text-muted">Công CN: </span>
                    <strong className="tabular-nums">{formatNum(row.cn_workdays)}</strong>
                  </div>
                  <div>
                    <span className="text-muted">Công lễ: </span>
                    <strong className="tabular-nums">{formatNum(row.holiday_workdays)}</strong>
                  </div>
                  <div>
                    <span className="text-muted">Tổng công: </span>
                    <strong className="text-[var(--navy)] tabular-nums">
                      {formatNum(row.total_workdays)}
                    </strong>
                  </div>
                  <div>
                    <span className="text-muted">Tổng giờ: </span>
                    <strong className="tabular-nums">{formatNum(row.total_hours)}h</strong>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>

      {/* Create Dispute Form */}
      <Card>
        <CardHeader
          title="Khiếu nại công / lương"
          description="Nếu số ngày công thực tế hoặc tăng ca chưa khớp, hãy gửi khiếu nại trực tiếp tới QLDA và Kế toán dự án."
          action={<AlertCircle className="h-4 w-4 text-primary" aria-hidden="true" />}
        />

        {data.episodes.length === 0 || data.periods.length === 0 ? (
          <p className="text-xs text-muted">
            Chưa có đợt làm việc hoặc kỳ công đang mở để gửi khiếu nại.
          </p>
        ) : (
          <form onSubmit={handleCreateDispute} className="space-y-3">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="flex flex-col gap-1 text-xs">
                <span className="font-semibold text-[var(--navy)]">Đợt làm việc *</span>
                <select
                  className="h-10 rounded-xl border border-border bg-surface px-3 text-sm"
                  value={entryId}
                  disabled={submitBusy}
                  onChange={(e) => setEntryId(e.target.value)}
                >
                  {data.episodes.map((ep) => (
                    <option key={ep.entry_id} value={ep.entry_id}>
                      {ep.project_name} · {ep.employee_code}
                    </option>
                  ))}
                </select>
              </label>

              <label className="flex flex-col gap-1 text-xs">
                <span className="font-semibold text-[var(--navy)]">Kỳ công *</span>
                <select
                  className="h-10 rounded-xl border border-border bg-surface px-3 text-sm"
                  value={selectedPeriodId}
                  disabled={submitBusy}
                  onChange={(e) => setSelectedPeriodId(e.target.value)}
                >
                  {data.periods.map((p) => (
                    <option key={p.period_id} value={p.period_id}>
                      {p.label} ({p.period_code})
                    </option>
                  ))}
                </select>
              </label>

              <label className="flex flex-col gap-1 text-xs">
                <span className="font-semibold text-[var(--navy)]">Loại sai lệch *</span>
                <select
                  className="h-10 rounded-xl border border-border bg-surface px-3 text-sm"
                  value={reasonCode}
                  disabled={submitBusy}
                  onChange={(e) => setReasonCode(e.target.value)}
                >
                  {WORKER_DISPUTE_REASON_OPTIONS.map((opt) => (
                    <option key={opt.code} value={opt.code}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>

              <label className="flex flex-col gap-1 text-xs">
                <span className="font-semibold text-[var(--navy)]">
                  Số ngày công thực tế (tùy chọn)
                </span>
                <input
                  type="number"
                  step="0.5"
                  min={0}
                  max={45}
                  className="h-10 rounded-xl border border-border bg-surface px-3 text-sm"
                  placeholder="VD: 26"
                  value={expectedWorkdays}
                  disabled={submitBusy}
                  onChange={(e) => setExpectedWorkdays(e.target.value)}
                />
              </label>
            </div>

            <label className="flex flex-col gap-1 text-xs">
              <span className="font-semibold text-[var(--navy)]">Nội dung chi tiết *</span>
              <textarea
                rows={2}
                className="w-full rounded-xl border border-border bg-surface p-3 text-sm"
                placeholder="VD: Em đi làm đủ 26 ngày nhưng bảng công chỉ ghi nhận 24 ngày..."
                value={reasonText}
                disabled={submitBusy}
                onChange={(e) => setReasonText(e.target.value)}
              />
            </label>

            <input
              type="text"
              className="h-10 w-full rounded-xl border border-border bg-surface px-3 text-sm"
              placeholder="Ghi chú thêm (ca làm việc, ngày tăng ca...)"
              value={note}
              disabled={submitBusy}
              onChange={(e) => setNote(e.target.value)}
            />

            {submitFeedback ? (
              <StatusBanner tone="error">
                <p className="text-xs">{submitFeedback.text}</p>
              </StatusBanner>
            ) : null}

            <div className="flex justify-end">
              <Button
                type="submit"
                variant="primary"
                size="sm"
                loading={submitBusy}
                data-testid="worker-dispute-submit-btn"
              >
                <Send className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Gửi khiếu nại</span>
              </Button>
            </div>
          </form>
        )}
      </Card>

      {/* Disputes List */}
      <Card>
        <CardHeader
          title={`Lịch sử khiếu nại (${data.disputes.length})`}
          description="Nhấn vào từng phiếu để xem tiến trình xử lý và tải ảnh chứng từ bổ sung."
          action={<FileText className="h-4 w-4 text-primary" aria-hidden="true" />}
        />

        {data.disputes.length === 0 ? (
          <WorkerPortalEmpty
            title="Chưa có khiếu nại nào"
            description="Bạn chưa gửi yêu cầu khiếu nại công / lương nào."
          />
        ) : (
          <div className="space-y-2.5">
            {data.disputes.map((d) => {
              const statusMeta = WORKER_DISPUTE_STATUS_META[d.status] ?? {
                label: d.status,
                tone: "neutral" as const,
              };
              const isOpen = expandedId === d.request_id;
              const detail = detailById[d.request_id];
              return (
                <div
                  key={d.request_id}
                  data-testid={`worker-dispute-card-${d.request_code}`}
                  className="rounded-xl border border-border bg-surface-muted p-3 text-xs"
                >
                  <button
                    type="button"
                    className="flex w-full flex-wrap items-center justify-between gap-2 text-left"
                    onClick={() => void handleLoadDetail(d.request_id)}
                  >
                    <div>
                      <span className="font-mono font-bold text-[var(--navy)]">
                        {d.request_code}
                      </span>
                      <span className="ml-2 font-medium text-foreground">
                        {d.project_name || d.project_id}
                      </span>
                      {d.reason_text ? (
                        <p className="mt-0.5 text-muted">{d.reason_text}</p>
                      ) : null}
                    </div>
                    <div className="flex flex-col items-end gap-1">
                      <StatusBadge tone={statusMeta.tone}>{statusMeta.label}</StatusBadge>
                      <span className="text-[11px] text-muted">
                        {formatWorkerDateVi(d.created_at)}
                      </span>
                    </div>
                  </button>

                  {Number(d.compensation_amount_vnd || 0) > 0 ? (
                    <div className="mt-2 inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2.5 py-0.5 font-semibold text-emerald-700 dark:text-emerald-300">
                      <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Chi bù: {formatVnd(d.compensation_amount_vnd)}</span>
                    </div>
                  ) : null}

                  {isOpen ? (
                    <div className="mt-3 space-y-2 border-t border-border/70 pt-2">
                      {detail ? (
                        <>
                          {detail.items.map((it) => (
                            <div key={it.item_id} className="rounded-lg bg-surface p-2">
                              <div className="font-semibold text-[var(--navy)]">
                                Kết luận: {it.decision_code}
                              </div>
                              {it.decision_note ? (
                                <p className="text-muted">Ghi chú: {it.decision_note}</p>
                              ) : null}
                            </div>
                          ))}
                          {detail.attachments && detail.attachments.length > 0 ? (
                            <div className="space-y-1">
                              <p className="font-semibold text-[var(--navy)]">
                                Chứng từ đã đính kèm ({detail.attachments.length})
                              </p>
                              <ul className="space-y-0.5 pl-2">
                                {detail.attachments.map((att) => (
                                  <li key={att.attachment_id} className="text-[11px] text-muted">
                                    {att.file_name}
                                  </li>
                                ))}
                              </ul>
                            </div>
                          ) : null}
                          {detail.timeline.length > 0 ? (
                            <ul className="space-y-1 pl-2">
                              {detail.timeline.map((ev) => (
                                <li key={ev.event_id} className="text-[11px] text-muted">
                                  <strong>{ev.event_type}</strong> · {ev.actor_name || "Hệ thống"} (
                                  {formatWorkerDateVi(ev.created_at)})
                                  {ev.note ? `: ${ev.note}` : ""}
                                </li>
                              ))}
                            </ul>
                          ) : null}
                        </>
                      ) : (
                        <p className="text-muted">Đang tải chi tiết...</p>
                      )}

                      {d.status === "IN_PROGRESS" || d.status === "CHANGES_REQUESTED" ? (
                        <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-border bg-surface px-2.5 py-1.5 font-semibold text-primary">
                          <Paperclip className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>
                            {uploadingId === d.request_id
                              ? "Đang tải tệp..."
                              : "Đính kèm ảnh / chứng từ"}
                          </span>
                          <input
                            type="file"
                            className="sr-only"
                            accept="image/jpeg,image/png,image/webp,application/pdf"
                            disabled={uploadingId === d.request_id}
                            onChange={(e) => {
                              const file = e.target.files?.[0];
                              if (file) void handleUploadAttachment(d.request_id, file);
                              e.target.value = "";
                            }}
                          />
                        </label>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </Card>
    </div>
  );
}
