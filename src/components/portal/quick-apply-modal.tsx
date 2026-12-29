"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useOptionalOrgBranding } from "@/lib/appearance/branding-context";
import { DEFAULT_BI_BRAND_NAME } from "@/lib/appearance/contract";
import {
  normalizeApplicantName,
  normalizeVietnamPhone,
  quickApplyResultSchema,
  type PublicJob,
  type SafeWorkerApplicant,
} from "@/lib/portal/jobs-contract";
import { readStoredReferralCode } from "@/lib/portal/referral-session";
import { PORTAL_PRIVACY_PATH } from "@/lib/portal/legal-policy";
import { normalizeReferralCodeParam } from "@/lib/worker-referrals/ui-model";

function createClientIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `qa_${crypto.randomUUID()}`;
  }
  const ts = Date.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 12);
  return `qa_${ts}_${rand}_retry`.slice(0, 64);
}

function mapQuickApplyErrorMessage(
  status: number,
  payload: { code?: unknown; field?: unknown; retry_after_seconds?: unknown } | null,
): { message: string; clearKey: boolean; sessionExpired?: boolean } {
  const code = typeof payload?.code === "string" ? payload.code : null;
  const field = typeof payload?.field === "string" ? payload.field : null;

  if (status === 401 || code === "UNAUTHENTICATED") {
    return {
      message: "Phiên đăng nhập NLĐ đã hết hạn. Bạn có thể đăng nhập lại hoặc chuyển sang nhập họ tên và số điện thoại thủ công.",
      clearKey: true,
      sessionExpired: true,
    };
  }
  if (status === 403 || code === "CSRF_REJECTED") {
    return {
      message: "Yêu cầu chưa hợp lệ theo tên miền truy cập. Vui lòng tải lại trang và thử lại.",
      clearKey: false,
    };
  }
  if (status === 429 || code === "RATE_LIMITED") {
    const retry =
      typeof payload?.retry_after_seconds === "number" &&
      Number.isFinite(payload.retry_after_seconds) &&
      payload.retry_after_seconds > 0
        ? ` Vui lòng thử lại sau khoảng ${Math.ceil(payload.retry_after_seconds)} giây.`
        : " Vui lòng đợi ít phút rồi thử lại.";
    return {
      message: `Bạn thao tác quá nhanh.${retry}`,
      clearKey: false,
    };
  }
  if (status === 404 || code === "APPLICATION_JOB_UNAVAILABLE") {
    return {
      message: "Tin tuyển dụng này đã đóng hoặc không còn tiếp nhận đơn ứng tuyển.",
      clearKey: false,
    };
  }
  if (status === 409 || code === "APPLICATION_IDEMPOTENCY_CONFLICT") {
    return {
      message: "Dữ liệu gửi trước đó bị xung đột. Vui lòng kiểm tra lại thông tin và bấm gửi lại.",
      clearKey: true,
    };
  }
  if (status === 422 || code === "APPLICATION_VALIDATION_FAILED") {
    if (field === "applicant_name") {
      return {
        message: "Vui lòng nhập họ và tên hợp lệ (từ 2 đến 120 ký tự).",
        clearKey: false,
      };
    }
    if (field === "applicant_phone") {
      return {
        message: "Số điện thoại chưa đúng định dạng Việt Nam (10–11 số, bắt đầu bằng 0 hoặc +84).",
        clearKey: false,
      };
    }
    return {
      message: "Họ và tên hoặc số điện thoại chưa hợp lệ. Vui lòng kiểm tra lại.",
      clearKey: false,
    };
  }
  if (status === 400 || status === 413) {
    return {
      message: "Thông tin gửi lên chưa hợp lệ. Vui lòng kiểm tra lại họ tên và số điện thoại.",
      clearKey: false,
    };
  }
  return {
    message: "Chưa thể gửi đơn ứng tuyển lúc này. Thông tin đã nhập vẫn được giữ nguyên để bạn gửi lại.",
    clearKey: false,
  };
}

const ZALO_OA_ID_PATTERN = /^[A-Za-z0-9._-]+$/;

export function resolveQuickApplyZaloCtaUrl(
  rawOaId: string | undefined = process.env.NEXT_PUBLIC_ZALO_OA_ID,
): string | null {
  const oaId = typeof rawOaId === "string" ? rawOaId.trim() : "";
  if (!oaId || !ZALO_OA_ID_PATTERN.test(oaId)) {
    return null;
  }
  return `https://zalo.me/${oaId}`;
}

export function QuickApplySuccessPanel({
  jobSummaryLine,
  onClose,
  zaloOaId = process.env.NEXT_PUBLIC_ZALO_OA_ID,
}: {
  jobSummaryLine: string;
  onClose: () => void;
  zaloOaId?: string;
}) {
  const zaloCtaUrl = resolveQuickApplyZaloCtaUrl(zaloOaId);
  const branding = useOptionalOrgBranding();
  const zaloBrandName = branding?.brandName?.trim() || DEFAULT_BI_BRAND_NAME;

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="quick-apply-success"
      className="quick-apply-success"
    >
      <div className="quick-apply-success-icon" aria-hidden="true">
        ✓
      </div>
      <h3 className="quick-apply-success-title">Đã gửi đơn ứng tuyển</h3>
      <p className="quick-apply-success-desc">
        Thông tin ứng tuyển cho vị trí tại{" "}
        <strong>{jobSummaryLine}</strong> đã được chuyển tới phụ trách tuyển dụng.
      </p>
      {zaloCtaUrl && (
        <a
          href={zaloCtaUrl}
          target="_blank"
          rel="noopener noreferrer"
          data-testid="quick-apply-zalo-cta"
          className="cta-zalo inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-[10px] px-4 py-2.5 text-sm font-bold no-underline shadow-sm transition-opacity hover:opacity-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-500"
        >
          Nhận lịch phỏng vấn qua Zalo {zaloBrandName}
        </a>
      )}
      <button
        type="button"
        className="quick-apply-submit-btn"
        onClick={onClose}
      >
        Đóng
      </button>
    </div>
  );
}

export function QuickApplyModal({
  job,
  onClose,
  workerApplicant = null,
  refCode = null,
}: {
  job: PublicJob | null;
  onClose: () => void;
  workerApplicant?: SafeWorkerApplicant | null;
  refCode?: string | null;
}) {
  if (!job) return null;
  return (
    <QuickApplyModalInner
      key={job.public_slug}
      job={job}
      onClose={onClose}
      workerApplicant={workerApplicant}
      refCode={refCode}
    />
  );
}

function QuickApplyModalInner({
  job,
  onClose,
  workerApplicant = null,
  refCode = null,
}: {
  job: PublicJob;
  onClose: () => void;
  workerApplicant?: SafeWorkerApplicant | null;
  refCode?: string | null;
}) {
  const titleId = useId();
  const nameInputId = useId();
  const phoneInputId = useId();
  const branding = useOptionalOrgBranding();
  const consentBrandName = branding?.brandName?.trim() || DEFAULT_BI_BRAND_NAME;
  const [applicantName, setApplicantName] = useState("");
  const [applicantPhone, setApplicantPhone] = useState("");
  const [useGuestFallback, setUseGuestFallback] = useState(false);
  const [sessionExpiredPrompt, setSessionExpiredPrompt] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [submittedAt, setSubmittedAt] = useState<string | null>(null);

  // Retain one idempotency key per logical submission attempt across error retries & double clicks.
  const idempotencyKeyRef = useRef<string | null>(null);
  const submitLockRef = useRef(false);

  const activeWorkerApplicant = useGuestFallback ? null : workerApplicant;
  const isSignedInWorker = activeWorkerApplicant !== null;
  const needsSupplementalPhone = isSignedInWorker && !activeWorkerApplicant.hasValidPhone;
  const effectiveRefCode = normalizeReferralCodeParam(refCode) ?? readStoredReferralCode();

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !submitLockRef.current) {
        event.preventDefault();
        event.stopImmediatePropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [onClose]);

  const jobSummaryLine = `${job.general.customer_name} · ${job.location.industrial_park_name} · ${job.location.province_name}`;

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!job || submitLockRef.current || submitting) return;

    let payloadBody: Record<string, unknown>;
    if (isSignedInWorker) {
      if (needsSupplementalPhone) {
        const normalizedPhone = normalizeVietnamPhone(applicantPhone);
        if (!normalizedPhone) {
          setErrorMessage("Số điện thoại chưa đúng định dạng Việt Nam (ví dụ: 0912345678).");
          return;
        }
        payloadBody = {
          use_worker_profile: true,
          applicant_phone: applicantPhone,
        };
      } else {
        payloadBody = {
          use_worker_profile: true,
        };
      }
    } else {
      const normalizedName = normalizeApplicantName(applicantName);
      if (!normalizedName) {
        setErrorMessage("Vui lòng nhập họ và tên hợp lệ (từ 2 đến 120 ký tự).");
        return;
      }

      const normalizedPhone = normalizeVietnamPhone(applicantPhone);
      if (!normalizedPhone) {
        setErrorMessage("Số điện thoại chưa đúng định dạng Việt Nam (ví dụ: 0912345678).");
        return;
      }
      payloadBody = {
        applicant_name: applicantName,
        applicant_phone: applicantPhone,
      };
    }

    if (!idempotencyKeyRef.current) {
      idempotencyKeyRef.current = createClientIdempotencyKey();
    }
    const idempotencyKey = idempotencyKeyRef.current;

    submitLockRef.current = true;
    setSubmitting(true);
    setErrorMessage(null);
    setSessionExpiredPrompt(false);

    try {
      const response = await fetch(
        `/api/public/jobs/${encodeURIComponent(job.public_slug)}/apply`,
        {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
            "Idempotency-Key": idempotencyKey,
          },
          body: JSON.stringify({
            ...payloadBody,
            idempotency_key: idempotencyKey,
            ...(effectiveRefCode ? { ref_code: effectiveRefCode } : {}),
          }),
        },
      );

      const rawPayload = (await response.json().catch(() => null)) as {
        data?: unknown;
        code?: unknown;
        field?: unknown;
        retry_after_seconds?: unknown;
      } | null;

      if (response.status === 200 || response.status === 201) {
        const parsed = quickApplyResultSchema.safeParse(rawPayload?.data);
        if (parsed.success) {
          idempotencyKeyRef.current = null;
          setSubmittedAt(parsed.data.submitted_at);
          return;
        }
      }

      const mapped = mapQuickApplyErrorMessage(response.status, rawPayload);
      if (mapped.clearKey) {
        idempotencyKeyRef.current = null;
      }
      setSessionExpiredPrompt(Boolean(mapped.sessionExpired));
      setErrorMessage(mapped.message);
    } catch {
      setErrorMessage(
        "Mất kết nối mạng khi gửi đơn. Thông tin đã nhập vẫn được giữ nguyên để bạn gửi lại.",
      );
    } finally {
      submitLockRef.current = false;
      setSubmitting(false);
    }
  }

  return (
    <div
      id="quick-apply-modal"
      data-testid="quick-apply-modal"
      className="quick-apply-modal"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
    >
      <div
        className="modal-backdrop"
        onClick={() => {
          if (!submitLockRef.current) onClose();
        }}
      />
      <article className="quick-apply-card">
        <header className="quick-apply-header">
          <div className="quick-apply-header-text">
            <span className="quick-apply-eyebrow">Ứng tuyển nhanh</span>
            <h2 id={titleId} className="quick-apply-title">
              {job.general.customer_name}
            </h2>
            <p className="quick-apply-job-summary" data-testid="quick-apply-job-summary">
              {jobSummaryLine}
            </p>
          </div>
          <button
            type="button"
            className="modal-close-btn"
            aria-label="Đóng biểu mẫu ứng tuyển"
            disabled={submitting}
            onClick={onClose}
          >
            ✕
          </button>
        </header>

        <div className="quick-apply-body">
          {submittedAt ? (
            <QuickApplySuccessPanel
              jobSummaryLine={jobSummaryLine}
              onClose={onClose}
              zaloOaId={process.env.NEXT_PUBLIC_ZALO_OA_ID}
            />
          ) : (
            <form
              className="quick-apply-form"
              onSubmit={(e) => void handleSubmit(e)}
              noValidate
            >
              {effectiveRefCode ? (
                <div
                  data-testid="quick-apply-ref-badge"
                  className="rounded-xl border border-primary/25 bg-[var(--selected-bg)] px-3 py-2 text-xs font-medium text-primary"
                >
                  Đang ứng tuyển qua mã giới thiệu{" "}
                  <strong className="font-mono font-semibold">{effectiveRefCode}</strong>
                </div>
              ) : null}
              {isSignedInWorker ? (
                <>
                  <p className="quick-apply-hint">
                    {needsSupplementalPhone
                      ? "Hồ sơ của bạn hiện chưa có số điện thoại hợp lệ. Vui lòng bổ sung số điện thoại cho đơn ứng tuyển này."
                      : "Ứng tuyển bằng thông tin hồ sơ người lao động đang đăng nhập. Chỉ cần xác nhận gửi đơn."}
                  </p>

                  <dl
                    className="quick-apply-profile-summary"
                    data-testid="quick-apply-worker-summary"
                  >
                    <div>
                      <dt>Họ và tên</dt>
                      <dd>{activeWorkerApplicant.displayName}</dd>
                    </div>
                    {!needsSupplementalPhone && (
                      <div>
                        <dt>Số điện thoại</dt>
                        <dd>{activeWorkerApplicant.phoneMasked ?? "Đã lưu trong hồ sơ"}</dd>
                      </div>
                    )}
                  </dl>

                  {needsSupplementalPhone && (
                    <div className="quick-apply-field">
                      <label htmlFor={phoneInputId} className="quick-apply-label">
                        Số điện thoại <span aria-hidden="true">*</span>
                      </label>
                      <input
                        id={phoneInputId}
                        name="applicant_phone"
                        type="tel"
                        inputMode="tel"
                        autoComplete="tel"
                        maxLength={20}
                        required
                        disabled={submitting}
                        placeholder="Ví dụ: 0912345678"
                        value={applicantPhone}
                        onChange={(e) => {
                          setApplicantPhone(e.target.value);
                          idempotencyKeyRef.current = null;
                          if (errorMessage) setErrorMessage(null);
                        }}
                        className="quick-apply-input"
                      />
                    </div>
                  )}
                </>
              ) : (
                <>
                  <p className="quick-apply-hint">
                    Chỉ cần để lại họ tên và số điện thoại, phụ trách tuyển dụng sẽ liên hệ trực tiếp với bạn.
                  </p>

                  <div className="quick-apply-field">
                    <label htmlFor={nameInputId} className="quick-apply-label">
                      Họ và tên <span aria-hidden="true">*</span>
                    </label>
                    <input
                      id={nameInputId}
                      name="applicant_name"
                      type="text"
                      autoComplete="name"
                      maxLength={120}
                      required
                      disabled={submitting}
                      placeholder="Ví dụ: Nguyễn Văn An"
                      value={applicantName}
                      onChange={(e) => {
                        setApplicantName(e.target.value);
                        idempotencyKeyRef.current = null;
                        if (errorMessage) setErrorMessage(null);
                      }}
                      className="quick-apply-input"
                    />
                  </div>

                  <div className="quick-apply-field">
                    <label htmlFor={phoneInputId} className="quick-apply-label">
                      Số điện thoại <span aria-hidden="true">*</span>
                    </label>
                    <input
                      id={phoneInputId}
                      name="applicant_phone"
                      type="tel"
                      inputMode="tel"
                      autoComplete="tel"
                      maxLength={20}
                      required
                      disabled={submitting}
                      placeholder="Ví dụ: 0912345678"
                      value={applicantPhone}
                      onChange={(e) => {
                        setApplicantPhone(e.target.value);
                        idempotencyKeyRef.current = null;
                        if (errorMessage) setErrorMessage(null);
                      }}
                      className="quick-apply-input"
                    />
                  </div>
                </>
              )}

              {errorMessage && (
                <div
                  role="alert"
                  data-testid="quick-apply-error"
                  className="quick-apply-error"
                >
                  <p>{errorMessage}</p>
                  {sessionExpiredPrompt && (
                    <div className="mt-2 flex flex-wrap gap-2">
                      <a href="/login" className="underline">
                        Đăng nhập lại
                      </a>
                      <button
                        type="button"
                        className="underline"
                        onClick={() => {
                          setUseGuestFallback(true);
                          setSessionExpiredPrompt(false);
                          setErrorMessage(null);
                        }}
                      >
                        Nhập thông tin thủ công
                      </button>
                    </div>
                  )}
                </div>
              )}

              <p
                data-testid="quick-apply-privacy-notice"
                className="quick-apply-consent-notice"
              >
                Bằng việc bấm{" "}
                <strong>
                  {isSignedInWorker ? "Xác nhận gửi đơn" : "Gửi đơn ứng tuyển"}
                </strong>
                , bạn đồng ý cho {consentBrandName} thu thập và sử dụng thông tin
                trên để liên hệ tư vấn việc làm theo{" "}
                <a
                  href={PORTAL_PRIVACY_PATH}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Chính sách bảo mật
                </a>
                .
              </p>

              <div className="quick-apply-actions">
                <button
                  type="button"
                  className="quick-apply-cancel-btn"
                  disabled={submitting}
                  onClick={onClose}
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  data-testid="quick-apply-submit-btn"
                  className="quick-apply-submit-btn"
                  disabled={submitting}
                  aria-busy={submitting}
                >
                  {submitting
                    ? "Đang gửi..."
                    : isSignedInWorker
                      ? "Xác nhận gửi đơn"
                      : "Gửi đơn ứng tuyển"}
                </button>
              </div>
            </form>
          )}
        </div>
      </article>
    </div>
  );
}

export function QuickApplyDetailButton({
  job,
  workerApplicant = null,
}: {
  job: PublicJob;
  workerApplicant?: SafeWorkerApplicant | null;
}) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <div className="detail-apply-bar">
        <button
          type="button"
          data-testid="detail-quick-apply-btn"
          className="detail-apply-btn"
          onClick={() => setOpen(true)}
        >
          Ứng tuyển
        </button>
      </div>
      <QuickApplyModal
        job={open ? job : null}
        onClose={() => setOpen(false)}
        workerApplicant={workerApplicant}
      />
    </>
  );
}
