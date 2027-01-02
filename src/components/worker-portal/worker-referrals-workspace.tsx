"use client";

import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Check, Copy, Link2, Send, Share2, UserPlus } from "lucide-react";

import { StatusBadge, type BadgeTone } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useNotify } from "@/components/ui/notify-provider";
import { useOrgBranding } from "@/lib/appearance/branding-context";
import { createClientIdempotencyKey } from "@/lib/worker-complaints/ui-model";
import type {
  WorkerReferralItem,
  WorkerReferralProgressStatus,
  WorkerReferralsApiPayload,
} from "@/lib/worker-referrals/contract";
import {
  buildWorkerReferralShareUrl,
  computeReferralFormFingerprint,
  getReferralSourceMeta,
  mapWorkerReferralSubmitError,
  validateWorkerReferralDraft,
} from "@/lib/worker-referrals/ui-model";
import {
  WorkerPortalForbidden,
  WorkerPortalLoading,
  WorkerPortalNetworkError,
  WorkerPortalSessionExpired,
  formatWorkerDateVi,
} from "./worker-portal-shell";

export type WorkerReferralsLoadState =
  | { kind: "loading" }
  | { kind: "loaded"; payload: WorkerReferralsApiPayload }
  | { kind: "session_expired"; message: string }
  | { kind: "forbidden"; message: string }
  | { kind: "network_error"; message: string };

const PAGE_LIMIT = 30;

const WORKER_REFERRAL_PLAIN_PROGRESS_META: Readonly<
  Record<WorkerReferralProgressStatus, { readonly label: string; readonly tone: BadgeTone }>
> = {
  SUBMITTED: { label: "Đã gửi", tone: "info" },
  CONTACTING: { label: "Đã liên hệ", tone: "warning" },
  HIRED: { label: "Đã đi làm", tone: "success" },
  NOT_ELIGIBLE: { label: "Chưa phù hợp", tone: "neutral" },
};

function getWorkerPlainReferralProgressMeta(status: string): {
  readonly label: string;
  readonly tone: BadgeTone;
} {
  return (
    WORKER_REFERRAL_PLAIN_PROGRESS_META[status as WorkerReferralProgressStatus] ?? {
      label: status,
      tone: "neutral",
    }
  );
}

async function copyTextSafe(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below
  }
  try {
    if (typeof document !== "undefined") {
      const el = document.createElement("textarea");
      el.value = text;
      el.setAttribute("readonly", "");
      el.style.position = "fixed";
      el.style.opacity = "0";
      document.body.appendChild(el);
      el.select();
      const copied = document.execCommand("copy");
      document.body.removeChild(el);
      return copied;
    }
  } catch {
    // Ignore
  }
  return false;
}

export function WorkerReferralsWorkspace({
  initialState,
  welcome = false,
}: {
  initialState?: WorkerReferralsLoadState;
  welcome?: boolean;
} = {}) {
  const { brandName } = useOrgBranding();
  const notify = useNotify();
  const [state, setState] = useState<WorkerReferralsLoadState>(
    initialState ?? { kind: "loading" },
  );
  const [offset, setOffset] = useState(0);
  const [listBusy, setListBusy] = useState(false);

  // Copy / share feedback
  const [shareFeedback, setShareFeedback] = useState<string | null>(null);

  // Direct referral form
  const [candidateName, setCandidateName] = useState("");
  const [candidatePhone, setCandidatePhone] = useState("");
  const [briefId, setBriefId] = useState("");
  const [note, setNote] = useState("");
  const [submitBusy, setSubmitBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const idemRef = useRef<{ fingerprint: string; key: string } | null>(null);
  const feedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const nameId = useId();
  const phoneId = useId();
  const jobId = useId();
  const noteId = useId();

  useEffect(() => {
    return () => {
      if (feedbackTimerRef.current) clearTimeout(feedbackTimerRef.current);
    };
  }, []);

  const flashShareFeedback = useCallback((message: string) => {
    setShareFeedback(message);
    if (feedbackTimerRef.current) clearTimeout(feedbackTimerRef.current);
    feedbackTimerRef.current = setTimeout(() => {
      setShareFeedback(null);
    }, 3000);
  }, []);

  const fetchReferralsPage = useCallback(
    async (nextOffset: number): Promise<WorkerReferralsLoadState> => {
      try {
        const sp = new URLSearchParams({
          limit: String(PAGE_LIMIT),
          offset: String(nextOffset),
        });
        const res = await fetch(`/api/worker/referrals?${sp.toString()}`, {
          method: "GET",
          credentials: "same-origin",
          cache: "no-store",
        });
        if (res.status === 401) {
          return {
            kind: "session_expired",
            message: "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.",
          };
        }
        if (res.status === 403) {
          return {
            kind: "forbidden",
            message: "Chỉ tài khoản Người lao động đang hoạt động mới dùng được mục này.",
          };
        }
        const json = (await res.json().catch(() => null)) as
          | (WorkerReferralsApiPayload & { message?: string })
          | null;
        if (!res.ok || !json || typeof json.referral_code !== "string") {
          return {
            kind: "network_error",
            message: json?.message ?? "Chưa tải được dữ liệu giới thiệu. Bạn thử tải lại nhé.",
          };
        }
        return { kind: "loaded", payload: json };
      } catch {
        return {
          kind: "network_error",
          message: "Không có kết nối mạng. Bạn kiểm tra lại mạng rồi thử lại nhé.",
        };
      }
    },
    [],
  );

  const loadReferrals = useCallback(
    async (nextOffset: number) => {
      setListBusy(true);
      const nextState = await fetchReferralsPage(nextOffset);
      setState(nextState);
      setListBusy(false);
    },
    [fetchReferralsPage],
  );

  useEffect(() => {
    if (initialState) return;
    let active = true;
    void (async () => {
      const nextState = await fetchReferralsPage(offset);
      if (!active) return;
      setState(nextState);
      setListBusy(false);
    })();
    return () => {
      active = false;
    };
  }, [initialState, fetchReferralsPage, offset]);

  async function handleCopy(text: string, successLabel: string) {
    const ok = await copyTextSafe(text);
    flashShareFeedback(
      ok ? successLabel : "Không sao chép tự động được, bạn hãy bôi đen để sao chép nhé.",
    );
  }

  async function handleShare(url: string, code: string) {
    if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
      try {
        await navigator.share({
          title: `Việc làm ${brandName}`,
          text: `Vào xem việc làm qua mã giới thiệu ${code} của mình nhé:`,
          url,
        });
        flashShareFeedback("Đã mở chia sẻ link cho bạn.");
        return;
      } catch (err) {
        if (err instanceof Error && err.name === "AbortError") {
          return;
        }
      }
    }
    await handleCopy(url, "Đã sao chép link giới thiệu. Bạn gửi cho bạn bè qua Zalo/SMS nhé!");
  }

  async function handleSubmitReferral(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitBusy) return;

    const draftErr = validateWorkerReferralDraft({
      candidateName,
      candidatePhone,
      note,
    });
    if (draftErr) {
      setFormError(draftErr);
      return;
    }

    const fingerprint = computeReferralFormFingerprint({
      candidateName,
      candidatePhone,
      briefId,
      note,
    });
    if (!idemRef.current || idemRef.current.fingerprint !== fingerprint) {
      idemRef.current = {
        fingerprint,
        key: createClientIdempotencyKey("wr"),
      };
    }
    const idemKey = idemRef.current.key;

    setSubmitBusy(true);
    setFormError(null);
    try {
      const res = await fetch("/api/worker/referrals", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": idemKey,
        },
        body: JSON.stringify({
          candidate_name: candidateName.trim(),
          candidate_phone: candidatePhone.trim(),
          brief_id: briefId.trim() || null,
          note: note.trim() || null,
        }),
      });
      if (res.status === 401) {
        setState({
          kind: "session_expired",
          message: "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.",
        });
        return;
      }
      const json = (await res.json().catch(() => null)) as
        | { referral?: WorkerReferralItem; code?: string; message?: string }
        | null;

      if (!res.ok || !json?.referral) {
        if (json?.code === "WORKER_REFERRAL_IDEMPOTENCY_CONFLICT") {
          idemRef.current = null;
        }
        setFormError(mapWorkerReferralSubmitError(res.status, json?.code, json?.message));
        return;
      }

      setCandidateName("");
      setCandidatePhone("");
      setBriefId("");
      setNote("");
      idemRef.current = null;
      notify.success({
        title: `Đã gửi thông tin bạn ${json.referral.candidate_name} (${json.referral.candidate_phone_masked})`,
        description: "Công ty sẽ sớm liên hệ tư vấn việc làm!",
      });
      setOffset(0);
      await loadReferrals(0);
    } catch {
      setFormError("Mất kết nối mạng. Bạn hãy thử bấm gửi lại nhé.");
    } finally {
      setSubmitBusy(false);
    }
  }

  if (state.kind === "loading") {
    return (
      <div className="flex flex-col gap-4">
        <header className="space-y-1">
          <h1 className="text-2xl font-bold tracking-tight text-[var(--navy)] sm:text-3xl">
            Giới thiệu bạn bè
          </h1>
          <p className="text-sm text-muted sm:text-base">
            Giới thiệu người quen đi làm cùng bạn và theo dõi kết quả ngay tại đây.
          </p>
        </header>
        <WorkerPortalLoading label="Đang tải mã giới thiệu…" />
      </div>
    );
  }
  if (state.kind === "session_expired") {
    return <WorkerPortalSessionExpired nextPath="/worker/referrals" message={state.message} />;
  }
  if (state.kind === "forbidden") {
    return <WorkerPortalForbidden message={state.message} />;
  }
  if (state.kind === "network_error") {
    return (
      <WorkerPortalNetworkError
        message={state.message}
        onRetry={() => void loadReferrals(offset)}
      />
    );
  }

  const { payload } = state;
  const generalShareUrl = buildWorkerReferralShareUrl(
    payload.share_base_url,
    payload.referral_code,
  );
  const selectedActiveJob = payload.active_jobs.find((j) => j.brief_id === briefId) ?? null;
  const selectedJobShareUrl = selectedActiveJob
    ? buildWorkerReferralShareUrl(
        payload.share_base_url,
        payload.referral_code,
        selectedActiveJob.public_slug,
      )
    : null;
  const totalPages = Math.max(1, Math.ceil(payload.total / PAGE_LIMIT));
  const currentPage = Math.floor(offset / PAGE_LIMIT) + 1;

  return (
    <div className="flex flex-col gap-4 sm:gap-5" data-testid="worker-referrals-workspace">
      {welcome ? (
        <div
          role="status"
          data-testid="worker-referral-welcome-banner"
          className="flex flex-col gap-2.5 rounded-2xl border border-emerald-500/35 bg-emerald-50/80 px-4 py-3.5 text-sm text-emerald-950 dark:bg-emerald-950/35 dark:text-emerald-100 sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="space-y-0.5">
            <p className="font-semibold">
              Chào mừng! Tài khoản của bạn đã sẵn sàng.
            </p>
            <p className="text-xs sm:text-sm">
              Mã giới thiệu của bạn:{" "}
              <span className="font-mono font-bold tracking-wider">
                {payload.referral_code}
              </span>
            </p>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() =>
                void handleCopy(payload.referral_code, `Đã sao chép mã ${payload.referral_code}.`)
              }
            >
              <Copy className="h-3.5 w-3.5" aria-hidden />
              <span>Sao chép mã</span>
            </Button>
            <Button
              type="button"
              variant="primary"
              size="sm"
              onClick={() => void handleShare(generalShareUrl, payload.referral_code)}
            >
              <Share2 className="h-3.5 w-3.5" aria-hidden />
              <span>Chia sẻ</span>
            </Button>
          </div>
        </div>
      ) : null}

      {/* Single clean header + giant Referral Code card */}
      <Card className="p-4 sm:p-6">
        <div className="space-y-1">
          <h1 className="text-2xl font-bold tracking-tight text-[var(--navy)] sm:text-3xl">
            Giới thiệu bạn bè
          </h1>
          <p className="text-sm text-muted sm:text-base">
            Giới thiệu người quen đi làm cùng bạn và theo dõi kết quả ngay tại đây.
          </p>
        </div>

        <div className="mt-4 flex flex-col gap-4 rounded-2xl border border-primary/25 bg-[var(--selected-bg)] p-4 sm:p-5 lg:flex-row lg:items-center lg:justify-between">
          <div className="min-w-0 space-y-1">
            <p className="text-sm font-medium text-muted">Mã giới thiệu của bạn</p>
            <p
              data-testid="worker-referral-code"
              className="font-mono text-3xl font-extrabold tracking-widest text-primary sm:text-4xl"
            >
              {payload.referral_code}
            </p>
            <p
              data-testid="worker-referral-share-url"
              className="break-all font-mono text-xs text-muted"
            >
              {generalShareUrl}
            </p>
          </div>

          <div className="grid shrink-0 grid-cols-1 gap-2.5 sm:grid-cols-2">
            <Button
              type="button"
              variant="secondary"
              data-testid="worker-referral-copy-code-btn"
              onClick={() =>
                void handleCopy(payload.referral_code, `Đã sao chép mã ${payload.referral_code}.`)
              }
              className="min-h-12 px-5 text-base font-semibold"
            >
              <Copy className="h-4 w-4" aria-hidden />
              <span>Sao chép mã</span>
            </Button>
            <Button
              type="button"
              variant="primary"
              data-testid="worker-referral-share-btn"
              onClick={() => void handleShare(generalShareUrl, payload.referral_code)}
              className="min-h-12 px-5 text-base font-semibold"
            >
              <Share2 className="h-4 w-4" aria-hidden />
              <span>Chia sẻ link cho bạn</span>
            </Button>
          </div>
        </div>

        {shareFeedback ? (
          <p
            role="status"
            aria-live="polite"
            className="mt-3 inline-flex items-center gap-1.5 text-sm font-medium text-emerald-700 dark:text-emerald-300"
          >
            <Check className="h-4 w-4 shrink-0" aria-hidden />
            <span>{shareFeedback}</span>
          </p>
        ) : null}

        {/* Plain progress counters */}
        <div
          className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-5"
          data-testid="worker-referral-counts"
        >
          {[
            { label: "Tổng cộng", value: payload.counts.total, tone: "text-[var(--navy)]" },
            { label: "Đã gửi", value: payload.counts.submitted, tone: "text-sky-700 dark:text-sky-300" },
            { label: "Đã liên hệ", value: payload.counts.contacting, tone: "text-amber-700 dark:text-amber-300" },
            { label: "Đã đi làm", value: payload.counts.hired, tone: "text-emerald-700 dark:text-emerald-300" },
            { label: "Chưa phù hợp", value: payload.counts.not_eligible, tone: "text-muted" },
          ].map((tile) => (
            <div
              key={tile.label}
              className="rounded-xl border border-border/80 bg-surface-muted/40 px-3.5 py-2.5"
            >
              <p className="text-xs font-medium text-muted">{tile.label}</p>
              <p className={`mt-1 font-mono text-2xl font-bold tabular-nums ${tile.tone}`}>
                {tile.value}
              </p>
            </div>
          ))}
        </div>
      </Card>

      {/* Simple Direct Referral Form */}
      <Card className="p-4 sm:p-6">
        <div className="mb-4 space-y-1">
          <h2 className="text-lg font-bold text-[var(--navy)] sm:text-xl">
            Gửi thông tin bạn bè
          </h2>
          <p className="text-sm text-muted">
            Điền tên và số điện thoại bên dưới, công ty sẽ gọi tư vấn việc làm cho bạn của bạn.
          </p>
        </div>

        <form
          onSubmit={(e) => void handleSubmitReferral(e)}
          className="grid grid-cols-1 gap-4 sm:grid-cols-2"
          noValidate
          data-testid="worker-referral-form"
        >
          <div className="flex flex-col gap-1.5">
            <label htmlFor={nameId} className="text-base font-semibold text-foreground">
              Họ tên bạn bè <span className="text-rose-600" aria-hidden="true">*</span>
            </label>
            <input
              id={nameId}
              name="candidate_name"
              type="text"
              autoComplete="off"
              maxLength={120}
              required
              disabled={submitBusy}
              value={candidateName}
              onChange={(e) => {
                setCandidateName(e.target.value);
                if (formError) setFormError(null);
              }}
              placeholder="Ví dụ: Trần Văn Bình"
              className="min-h-12 rounded-xl border border-border bg-surface px-3.5 py-2.5 text-base text-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring/30"
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor={phoneId} className="text-base font-semibold text-foreground">
              Số điện thoại bạn bè <span className="text-rose-600" aria-hidden="true">*</span>
            </label>
            <input
              id={phoneId}
              name="candidate_phone"
              type="tel"
              inputMode="tel"
              autoComplete="off"
              maxLength={20}
              required
              disabled={submitBusy}
              value={candidatePhone}
              onChange={(e) => {
                setCandidatePhone(e.target.value);
                if (formError) setFormError(null);
              }}
              placeholder="Ví dụ: 0912345678"
              className="min-h-12 rounded-xl border border-border bg-surface px-3.5 py-2.5 text-base text-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring/30"
            />
          </div>

          <div className="flex flex-col gap-1.5 sm:col-span-2">
            <label htmlFor={jobId} className="text-base font-semibold text-foreground">
              Việc làm muốn giới thiệu (không bắt buộc)
            </label>
            <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center">
              <select
                id={jobId}
                name="brief_id"
                value={briefId}
                disabled={submitBusy}
                onChange={(e) => setBriefId(e.target.value)}
                className="min-h-12 flex-1 rounded-xl border border-border bg-surface px-3.5 py-2.5 text-base text-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring/30"
              >
                <option value="">Để công ty tư vấn việc phù hợp</option>
                {payload.active_jobs.map((job) => (
                  <option key={job.brief_id} value={job.brief_id}>
                    {job.job_title} — {job.project_name}
                  </option>
                ))}
              </select>
              {selectedJobShareUrl ? (
                <Button
                  type="button"
                  variant="soft"
                  className="min-h-12 shrink-0 px-4 text-sm font-semibold"
                  onClick={() =>
                    void handleCopy(
                      selectedJobShareUrl,
                      "Đã sao chép link việc làm gắn mã giới thiệu của bạn.",
                    )
                  }
                >
                  <Link2 className="h-4 w-4" aria-hidden />
                  <span>Sao chép link việc này</span>
                </Button>
              ) : null}
            </div>
          </div>

          <div className="flex flex-col gap-1.5 sm:col-span-2">
            <label htmlFor={noteId} className="text-base font-semibold text-foreground">
              Ghi chú thêm (không bắt buộc)
            </label>
            <textarea
              id={noteId}
              name="note"
              rows={2}
              maxLength={1000}
              disabled={submitBusy}
              value={note}
              onChange={(e) => {
                setNote(e.target.value);
                if (formError) setFormError(null);
              }}
              placeholder="Ví dụ: Bạn có thể đi làm từ tuần sau…"
              className="rounded-xl border border-border bg-surface px-3.5 py-2.5 text-base text-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring/30"
            />
          </div>

          {formError ? (
            <div
              role="alert"
              data-testid="worker-referral-error"
              className="sm:col-span-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm font-medium text-rose-800 dark:text-rose-200"
            >
              {formError}
            </div>
          ) : null}

          <div className="sm:col-span-2 flex justify-end">
            <Button
              type="submit"
              variant="primary"
              loading={submitBusy}
              data-testid="worker-referral-submit-btn"
              className="min-h-12 w-full px-6 text-base font-semibold sm:w-auto"
            >
              <Send className="h-4 w-4" aria-hidden />
              <span>{submitBusy ? "Đang gửi…" : "Gửi giới thiệu"}</span>
            </Button>
          </div>
        </form>
      </Card>

      {/* Referred Friends List */}
      <Card className="p-4 sm:p-6">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div className="space-y-0.5">
            <h2 className="text-lg font-bold text-[var(--navy)] sm:text-xl">
              Bạn bè đã giới thiệu
            </h2>
            <p className="text-sm text-muted">
              Số điện thoại được che một phần để giữ riêng tư.
            </p>
          </div>
          <StatusBadge tone="neutral">
            <UserPlus className="h-3.5 w-3.5" aria-hidden />
            <span>{payload.total} người</span>
          </StatusBadge>
        </div>

        {payload.items.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-border bg-surface-muted/30 px-4 py-8 text-center">
            <p className="text-base font-semibold text-[var(--navy)]">
              Bạn chưa giới thiệu ai
            </p>
            <p className="mt-1 text-sm text-muted">
              Bấm &ldquo;Chia sẻ link cho bạn&rdquo; hoặc điền tên và số điện thoại ở trên để bắt đầu.
            </p>
          </div>
        ) : (
          <>
            {/* Mobile cards */}
            <div className="flex flex-col gap-3 md:hidden" data-testid="worker-referrals-mobile-list">
              {payload.items.map((item) => {
                const progress = getWorkerPlainReferralProgressMeta(item.progress_status);
                const source = getReferralSourceMeta(item.source_mode);
                return (
                  <article
                    key={item.referral_id}
                    className="rounded-2xl border border-border/80 bg-surface-muted/30 p-4"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <p className="text-base font-semibold text-[var(--navy)]">
                          {item.candidate_name}
                        </p>
                        <p className="font-mono text-sm text-muted">
                          {item.candidate_phone_masked}
                        </p>
                      </div>
                      <StatusBadge tone={progress.tone} dot>
                        {progress.label}
                      </StatusBadge>
                    </div>
                    <div className="mt-2.5 flex flex-wrap items-center gap-2 text-xs text-muted">
                      <StatusBadge tone={source.tone}>{source.label}</StatusBadge>
                      <span>{formatWorkerDateVi(item.created_at)}</span>
                    </div>
                    {item.job_title || item.project_name ? (
                      <p className="mt-2 text-sm text-foreground">
                        {item.job_title ?? "Tư vấn việc phù hợp"}
                        {item.project_name ? ` · ${item.project_name}` : ""}
                      </p>
                    ) : null}
                  </article>
                );
              })}
            </div>

            {/* Desktop accessible table */}
            <div
              tabIndex={0}
              role="region"
              aria-label="Danh sách bạn bè đã giới thiệu"
              className="hidden overflow-x-auto rounded-xl border border-border/80 md:block"
              aria-busy={listBusy || undefined}
            >
              <table className="w-full border-collapse text-left text-[15px]">
                <thead className="bg-surface-muted/70 text-xs font-semibold text-muted">
                  <tr>
                    <th scope="col" className="px-4 py-3">Bạn bè</th>
                    <th scope="col" className="px-4 py-3">Cách gửi</th>
                    <th scope="col" className="px-4 py-3">Việc làm</th>
                    <th scope="col" className="px-4 py-3">Kết quả</th>
                    <th scope="col" className="px-4 py-3">Ngày gửi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/70">
                  {payload.items.map((item) => {
                    const progress = getWorkerPlainReferralProgressMeta(item.progress_status);
                    const source = getReferralSourceMeta(item.source_mode);
                    return (
                      <tr key={item.referral_id} className="hover:bg-surface-muted/35">
                        <td className="px-4 py-3">
                          <div className="font-semibold text-foreground">{item.candidate_name}</div>
                          <div className="font-mono text-xs text-muted">
                            {item.candidate_phone_masked}
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <StatusBadge tone={source.tone}>{source.label}</StatusBadge>
                        </td>
                        <td className="px-4 py-3 text-sm">
                          <div className="font-medium text-foreground">
                            {item.job_title ?? "Tư vấn việc phù hợp"}
                          </div>
                          {item.project_name ? (
                            <div className="text-xs text-muted">{item.project_name}</div>
                          ) : null}
                        </td>
                        <td className="px-4 py-3">
                          <StatusBadge tone={progress.tone} dot>
                            {progress.label}
                          </StatusBadge>
                        </td>
                        <td className="px-4 py-3 text-sm text-muted">
                          {formatWorkerDateVi(item.created_at)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {totalPages > 1 ? (
              <div className="mt-4 flex items-center justify-between gap-3 text-sm text-muted">
                <span>
                  Trang {currentPage} / {totalPages}
                </span>
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    className="min-h-10 px-3.5"
                    disabled={offset <= 0 || listBusy}
                    onClick={() => setOffset((prev) => Math.max(0, prev - PAGE_LIMIT))}
                  >
                    Trang trước
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    className="min-h-10 px-3.5"
                    disabled={offset + PAGE_LIMIT >= payload.total || listBusy}
                    onClick={() => setOffset((prev) => prev + PAGE_LIMIT)}
                  >
                    Trang sau
                  </Button>
                </div>
              </div>
            ) : null}
          </>
        )}
      </Card>
    </div>
  );
}
