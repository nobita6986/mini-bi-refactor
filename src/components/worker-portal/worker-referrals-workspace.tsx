"use client";

import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Check, Copy, Link2, Send, Share2, UserPlus } from "lucide-react";

import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { StatusBanner } from "@/components/ui/status-banner";
import { createClientIdempotencyKey } from "@/lib/worker-complaints/ui-model";
import type {
  WorkerReferralItem,
  WorkerReferralsApiPayload,
} from "@/lib/worker-referrals/contract";
import {
  buildWorkerReferralShareUrl,
  computeReferralFormFingerprint,
  getReferralProgressMeta,
  getReferralSourceMeta,
  mapWorkerReferralSubmitError,
  validateWorkerReferralDraft,
} from "@/lib/worker-referrals/ui-model";
import {
  WorkerPortalEmpty,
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
}: {
  initialState?: WorkerReferralsLoadState;
} = {}) {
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
  const [formSuccess, setFormSuccess] = useState<string | null>(null);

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
            message:
              "Chỉ tài khoản Người lao động đang hoạt động mới được sử dụng tính năng giới thiệu bạn bè.",
          };
        }
        const json = (await res.json().catch(() => null)) as
          | (WorkerReferralsApiPayload & { message?: string })
          | null;
        if (!res.ok || !json || typeof json.referral_code !== "string") {
          return {
            kind: "network_error",
            message: json?.message ?? "Không tải được dữ liệu giới thiệu lúc này.",
          };
        }
        return { kind: "loaded", payload: json };
      } catch {
        return {
          kind: "network_error",
          message: "Mất kết nối máy chủ khi tải dữ liệu giới thiệu.",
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
    flashShareFeedback(ok ? successLabel : "Không sao chép tự động được, vui lòng chọn và sao chép thủ công.");
  }

  async function handleShare(url: string, code: string) {
    if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
      try {
        await navigator.share({
          title: "Việc làm HRPartner",
          text: `Ứng tuyển việc làm qua mã giới thiệu ${code} của mình nhé:`,
          url,
        });
        flashShareFeedback("Đã mở chia sẻ link giới thiệu.");
        return;
      } catch (err) {
        if (err instanceof Error && err.name === "AbortError") {
          return;
        }
      }
    }
    await handleCopy(url, "Đã sao chép link giới thiệu vào bộ nhớ tạm.");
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
    setFormSuccess(null);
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
      setFormSuccess(
        `Đã gửi giới thiệu ứng viên ${json.referral.candidate_name} (${json.referral.candidate_phone_masked}). Bộ phận tuyển dụng sẽ sớm liên hệ.`,
      );
      setOffset(0);
      await loadReferrals(0);
    } catch {
      setFormError("Mất kết nối mạng khi gửi giới thiệu. Vui lòng thử lại.");
    } finally {
      setSubmitBusy(false);
    }
  }

  if (state.kind === "loading") {
    return <WorkerPortalLoading label="Đang tải mã giới thiệu & danh sách bạn bè…" />;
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
    <div className="flex flex-col gap-4" data-testid="worker-referrals-workspace">
      {/* Personal Referral Code Card */}
      <Card>
        <CardHeader
          title="Mã giới thiệu cá nhân của bạn"
          description="Chia sẻ link tuyển dụng gắn mã cá nhân hoặc điền nhanh thông tin bạn bè bên dưới. Mọi lượt giới thiệu đều được ghi nhận đầy đủ để theo dõi tiến độ đi làm."
        />

        <div className="flex flex-col gap-3 rounded-2xl border border-primary/25 bg-[var(--selected-bg)] p-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0 space-y-1">
            <p className="text-xs font-medium uppercase tracking-wide text-muted">
              Mã giới thiệu
            </p>
            <p
              data-testid="worker-referral-code"
              className="font-mono text-2xl font-bold tracking-wider text-primary"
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

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <Button
              variant="secondary"
              size="sm"
              data-testid="worker-referral-copy-code-btn"
              onClick={() =>
                void handleCopy(payload.referral_code, `Đã sao chép mã ${payload.referral_code}.`)
              }
            >
              <Copy className="h-3.5 w-3.5" aria-hidden />
              <span>Sao chép mã</span>
            </Button>
            <Button
              variant="secondary"
              size="sm"
              data-testid="worker-referral-copy-link-btn"
              onClick={() =>
                void handleCopy(generalShareUrl, "Đã sao chép link giới thiệu.")
              }
            >
              <Link2 className="h-3.5 w-3.5" aria-hidden />
              <span>Sao chép link</span>
            </Button>
            <Button
              variant="primary"
              size="sm"
              data-testid="worker-referral-share-btn"
              onClick={() => void handleShare(generalShareUrl, payload.referral_code)}
            >
              <Share2 className="h-3.5 w-3.5" aria-hidden />
              <span>Chia sẻ</span>
            </Button>
          </div>
        </div>

        {shareFeedback ? (
          <p
            role="status"
            aria-live="polite"
            className="mt-2.5 inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-300"
          >
            <Check className="h-3.5 w-3.5" aria-hidden />
            <span>{shareFeedback}</span>
          </p>
        ) : null}

        {/* Progress Counters */}
        <div
          className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-5"
          data-testid="worker-referral-counts"
        >
          {[
            { label: "Tổng giới thiệu", value: payload.counts.total, tone: "text-[var(--navy)]" },
            { label: "Đã tiếp nhận", value: payload.counts.submitted, tone: "text-sky-700 dark:text-sky-300" },
            { label: "Đang liên hệ", value: payload.counts.contacting, tone: "text-amber-700 dark:text-amber-300" },
            { label: "Đã đi làm", value: payload.counts.hired, tone: "text-emerald-700 dark:text-emerald-300" },
            { label: "Chưa phù hợp", value: payload.counts.not_eligible, tone: "text-muted" },
          ].map((tile) => (
            <div
              key={tile.label}
              className="rounded-xl border border-border/80 bg-surface-muted/40 px-3.5 py-2.5"
            >
              <p className="text-[11px] font-medium text-muted">{tile.label}</p>
              <p className={`mt-1 font-mono text-xl font-bold tabular-nums ${tile.tone}`}>
                {tile.value}
              </p>
            </div>
          ))}
        </div>
      </Card>

      {/* Direct Referral Form */}
      <Card>
        <CardHeader
          title="Giới thiệu bạn bè trực tiếp"
          description="Điền họ tên và số điện thoại bạn bè cần tìm việc — thông tin sẽ được chuyển thẳng tới đội tuyển dụng."
        />

        {formSuccess ? (
          <div className="mb-3">
            <StatusBanner tone="success" onDismiss={() => setFormSuccess(null)}>
              {formSuccess}
            </StatusBanner>
          </div>
        ) : null}

        <form
          onSubmit={(e) => void handleSubmitReferral(e)}
          className="grid grid-cols-1 gap-3.5 sm:grid-cols-2"
          noValidate
          data-testid="worker-referral-form"
        >
          <div className="flex flex-col gap-1.5">
            <label htmlFor={nameId} className="text-sm font-medium text-foreground">
              Họ và tên bạn bè <span className="text-rose-600">*</span>
            </label>
            <input
              id={nameId}
              name="candidate_name"
              type="text"
              maxLength={120}
              required
              disabled={submitBusy}
              value={candidateName}
              onChange={(e) => {
                setCandidateName(e.target.value);
                if (formError) setFormError(null);
              }}
              placeholder="Ví dụ: Trần Văn Bình"
              className="min-h-11 rounded-xl border border-border bg-surface px-3 py-2 text-sm text-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring/30"
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor={phoneId} className="text-sm font-medium text-foreground">
              Số điện thoại bạn bè <span className="text-rose-600">*</span>
            </label>
            <input
              id={phoneId}
              name="candidate_phone"
              type="tel"
              inputMode="tel"
              maxLength={20}
              required
              disabled={submitBusy}
              value={candidatePhone}
              onChange={(e) => {
                setCandidatePhone(e.target.value);
                if (formError) setFormError(null);
              }}
              placeholder="Ví dụ: 0912345678"
              className="min-h-11 rounded-xl border border-border bg-surface px-3 py-2 text-sm text-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring/30"
            />
          </div>

          <div className="flex flex-col gap-1.5 sm:col-span-2">
            <label htmlFor={jobId} className="text-sm font-medium text-foreground">
              Tin tuyển dụng muốn giới thiệu (tùy chọn)
            </label>
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <select
                id={jobId}
                name="brief_id"
                value={briefId}
                disabled={submitBusy}
                onChange={(e) => setBriefId(e.target.value)}
                className="min-h-11 flex-1 rounded-xl border border-border bg-surface px-3 py-2 text-sm text-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring/30"
              >
                <option value="">Không chọn tin cụ thể (để nhân sự tư vấn phù hợp)</option>
                {payload.active_jobs.map((job) => (
                  <option key={job.brief_id} value={job.brief_id}>
                    {job.job_title} — {job.project_name}
                  </option>
                ))}
              </select>
              {selectedJobShareUrl ? (
                <Button
                  variant="soft"
                  size="sm"
                  onClick={() =>
                    void handleCopy(
                      selectedJobShareUrl,
                      "Đã sao chép link tuyển dụng gắn mã giới thiệu của bạn.",
                    )
                  }
                >
                  <Link2 className="h-3.5 w-3.5" aria-hidden />
                  <span>Copy link tin này</span>
                </Button>
              ) : null}
            </div>
          </div>

          <div className="flex flex-col gap-1.5 sm:col-span-2">
            <label htmlFor={noteId} className="text-sm font-medium text-foreground">
              Ghi chú cho nhân sự tuyển dụng (tùy chọn)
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
              placeholder="Ví dụ: Bạn có thể đi làm ngay từ đầu tuần sau, ở gần KCN…"
              className="rounded-xl border border-border bg-surface px-3 py-2 text-sm text-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring/30"
            />
          </div>

          {formError ? (
            <div
              role="alert"
              data-testid="worker-referral-error"
              className="sm:col-span-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs font-medium text-rose-800 dark:text-rose-200"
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
            >
              <Send className="h-4 w-4" aria-hidden />
              <span>{submitBusy ? "Đang gửi…" : "Gửi giới thiệu"}</span>
            </Button>
          </div>
        </form>
      </Card>

      {/* Referred Friends List */}
      <Card>
        <CardHeader
          title="Danh sách bạn bè đã giới thiệu"
          description="Số điện thoại ứng viên được che bảo mật. Tiến độ tự động cập nhật từ hệ thống tuyển dụng."
          action={
            <StatusBadge tone="neutral">
              <UserPlus className="h-3 w-3" aria-hidden />
              <span>{payload.total} lượt</span>
            </StatusBadge>
          }
        />

        {payload.items.length === 0 ? (
          <WorkerPortalEmpty
            title="Chưa có lượt giới thiệu nào"
            description="Chia sẻ mã cá nhân hoặc gửi thông tin bạn bè ở biểu mẫu trên để bắt đầu theo dõi tiến độ."
          />
        ) : (
          <>
            {/* Mobile cards */}
            <div className="flex flex-col gap-2.5 md:hidden" data-testid="worker-referrals-mobile-list">
              {payload.items.map((item) => {
                const progress = getReferralProgressMeta(item.progress_status);
                const source = getReferralSourceMeta(item.source_mode);
                return (
                  <article
                    key={item.referral_id}
                    className="rounded-xl border border-border/80 bg-surface-muted/30 p-3.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <p className="text-sm font-semibold text-[var(--navy)]">
                          {item.candidate_name}
                        </p>
                        <p className="font-mono text-xs text-muted">
                          {item.candidate_phone_masked}
                        </p>
                      </div>
                      <StatusBadge tone={progress.tone} dot>
                        {progress.label}
                      </StatusBadge>
                    </div>
                    <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted">
                      <StatusBadge tone={source.tone}>{source.label}</StatusBadge>
                      <span>{formatWorkerDateVi(item.created_at)}</span>
                    </div>
                    {item.job_title || item.project_name ? (
                      <p className="mt-2 text-xs text-foreground">
                        {item.job_title ?? "Tư vấn chung"}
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
              <table className="w-full border-collapse text-left text-sm">
                <thead className="bg-surface-muted/70 text-xs font-semibold text-muted">
                  <tr>
                    <th scope="col" className="px-3.5 py-2.5">Ứng viên</th>
                    <th scope="col" className="px-3.5 py-2.5">Kênh</th>
                    <th scope="col" className="px-3.5 py-2.5">Tin tuyển dụng / Dự án</th>
                    <th scope="col" className="px-3.5 py-2.5">Tiến độ</th>
                    <th scope="col" className="px-3.5 py-2.5">Ngày gửi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/70">
                  {payload.items.map((item) => {
                    const progress = getReferralProgressMeta(item.progress_status);
                    const source = getReferralSourceMeta(item.source_mode);
                    return (
                      <tr key={item.referral_id} className="hover:bg-surface-muted/35">
                        <td className="px-3.5 py-2.5">
                          <div className="font-medium text-foreground">{item.candidate_name}</div>
                          <div className="font-mono text-xs text-muted">
                            {item.candidate_phone_masked}
                          </div>
                        </td>
                        <td className="px-3.5 py-2.5">
                          <StatusBadge tone={source.tone}>{source.label}</StatusBadge>
                        </td>
                        <td className="px-3.5 py-2.5 text-xs">
                          <div className="font-medium text-foreground">
                            {item.job_title ?? "Tư vấn chung"}
                          </div>
                          {item.project_name ? (
                            <div className="text-muted">{item.project_name}</div>
                          ) : null}
                        </td>
                        <td className="px-3.5 py-2.5">
                          <StatusBadge tone={progress.tone} dot>
                            {progress.label}
                          </StatusBadge>
                        </td>
                        <td className="px-3.5 py-2.5 text-xs text-muted">
                          {formatWorkerDateVi(item.created_at)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {totalPages > 1 ? (
              <div className="mt-3 flex items-center justify-between gap-3 text-xs text-muted">
                <span>
                  Trang {currentPage} / {totalPages}
                </span>
                <div className="flex items-center gap-2">
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={offset <= 0 || listBusy}
                    onClick={() => setOffset((prev) => Math.max(0, prev - PAGE_LIMIT))}
                  >
                    Trang trước
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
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
