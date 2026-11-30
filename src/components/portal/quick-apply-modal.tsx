"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import {
  normalizeApplicantName,
  normalizeVietnamPhone,
  quickApplyResultSchema,
  type PublicJob,
} from "@/lib/portal/jobs-contract";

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
): { message: string; clearKey: boolean } {
  const code = typeof payload?.code === "string" ? payload.code : null;
  const field = typeof payload?.field === "string" ? payload.field : null;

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

export function QuickApplyModal({
  job,
  onClose,
}: {
  job: PublicJob | null;
  onClose: () => void;
}) {
  if (!job) return null;
  return <QuickApplyModalInner key={job.public_slug} job={job} onClose={onClose} />;
}

function QuickApplyModalInner({
  job,
  onClose,
}: {
  job: PublicJob;
  onClose: () => void;
}) {
  const titleId = useId();
  const nameInputId = useId();
  const phoneInputId = useId();
  const [applicantName, setApplicantName] = useState("");
  const [applicantPhone, setApplicantPhone] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [submittedAt, setSubmittedAt] = useState<string | null>(null);

  // Retain one idempotency key per logical submission attempt across error retries & double clicks.
  const idempotencyKeyRef = useRef<string | null>(null);
  const submitLockRef = useRef(false);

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

    if (!idempotencyKeyRef.current) {
      idempotencyKeyRef.current = createClientIdempotencyKey();
    }
    const idempotencyKey = idempotencyKeyRef.current;

    submitLockRef.current = true;
    setSubmitting(true);
    setErrorMessage(null);

    try {
      const response = await fetch(
        `/api/public/jobs/${encodeURIComponent(job.public_slug)}/apply`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
            "Idempotency-Key": idempotencyKey,
          },
          body: JSON.stringify({
            applicant_name: applicantName,
            applicant_phone: applicantPhone,
            idempotency_key: idempotencyKey,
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
              <button
                type="button"
                className="quick-apply-submit-btn"
                onClick={onClose}
              >
                Đóng
              </button>
            </div>
          ) : (
            <form
              className="quick-apply-form"
              onSubmit={(e) => void handleSubmit(e)}
              noValidate
            >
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

              {errorMessage && (
                <div
                  role="alert"
                  data-testid="quick-apply-error"
                  className="quick-apply-error"
                >
                  {errorMessage}
                </div>
              )}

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
                  {submitting ? "Đang gửi..." : "Gửi đơn ứng tuyển"}
                </button>
              </div>
            </form>
          )}
        </div>
      </article>
    </div>
  );
}

export function QuickApplyDetailButton({ job }: { job: PublicJob }) {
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
      <QuickApplyModal job={open ? job : null} onClose={() => setOpen(false)} />
    </>
  );
}
