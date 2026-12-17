"use client";

import Link from "next/link";
import { useRouter as readNextAppRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { ProjectMediaGalleryViewer } from "@/components/project-hub/project-media-gallery-viewer";
import {
  formatPublicJobContactLabel,
  toSafeTelHref,
} from "@/lib/portal/contact-phone";
import type { PublicJob, SafeWorkerApplicant } from "@/lib/portal/jobs-contract";
import {
  captureReferralCodeFromSearch,
  persistReferralCode,
} from "@/lib/portal/referral-session";
import type { WorkerReferralShareContext } from "@/lib/portal/worker-nav";
import { buildWorkerReferralShareUrl } from "@/lib/worker-referrals/ui-model";
import {
  projectPublicJobProjectMedia,
  type PublicJobProjectMedia,
} from "@/lib/project-hub/project-hub-media-contract";
import {
  DOCUMENT_CHECKLIST_FIELDS,
  ENVIRONMENT_TYPE_LABELS,
  SHIFT_PATTERN_LABELS,
  SHIFT_RATE_FIELDS,
  WORK_POSTURE_LABELS,
} from "@/lib/portal/spatial/spatial-adapter";
import {
  EDUCATION_REQUIREMENT_LABELS,
  formatRecruitmentPostAgeRange,
  formatRecruitmentPostIncomeRange,
  formatRecruitmentPostVnd,
} from "@/lib/recruitment-posts/recruitment-post-ui-model";
import { useTheme } from "@/lib/theme/theme-provider";
import { QuickApplyModal } from "./quick-apply-modal";

export type JobDetailModalMode = "quick" | "full";

function getOptionalAppRouter() {
  try {
    return readNextAppRouter();
  } catch {
    return null;
  }
}

function formatFdiOrigin(origin: string | null | undefined): string {
  if (!origin || !origin.trim()) return "Doanh nghiệp FDI / Nội địa";
  const trimmed = origin.trim();
  if (trimmed.toLowerCase().startsWith("fdi")) return trimmed;
  return `FDI ${trimmed}`;
}

function renderVndOrFallback(value: string | null | undefined, fallback = "Chưa cung cấp"): string {
  return formatRecruitmentPostVnd(value) || fallback;
}

export async function loadPublicJobProjectMedia(input: {
  readonly slug: string;
  readonly signal?: AbortSignal;
  readonly fetchImpl?: typeof fetch;
}): Promise<PublicJobProjectMedia | null> {
  const normalizedSlug = input.slug.trim();
  if (!normalizedSlug) return null;
  const doFetch = input.fetchImpl ?? fetch;
  try {
    const response = await doFetch(
      `/api/public/jobs/${encodeURIComponent(normalizedSlug)}/media`,
      {
        method: "GET",
        cache: "no-store",
        signal: input.signal,
      },
    );
    if (input.signal?.aborted || !response.ok) return null;
    const payload: unknown = await response.json().catch(() => null);
    if (input.signal?.aborted || !payload || typeof payload !== "object") return null;
    return projectPublicJobProjectMedia((payload as Record<string, unknown>).data);
  } catch {
    return null;
  }
}

export function JobDetailModal({
  job,
  mode,
  relatedItems = [],
  onShowFull,
  onClose,
  closeHref,
  onApply,
  disableEscape = false,
  initialMedia,
  workerReferralContext = null,
}: {
  job: PublicJob;
  mode: JobDetailModalMode;
  relatedItems?: PublicJob[];
  onShowFull?: () => void;
  onClose?: () => void;
  closeHref?: string;
  onApply: (job: PublicJob) => void;
  disableEscape?: boolean;
  initialMedia?: PublicJobProjectMedia | null;
  workerReferralContext?: WorkerReferralShareContext | null;
}) {
  const router = getOptionalAppRouter();
  const bodyRef = useRef<HTMLDivElement>(null);
  const [initialSlug] = useState(job.public_slug);
  const [lightboxSlugOpen, setLightboxSlugOpen] = useState<string | null>(null);
  const [shareStatusText, setShareStatusText] = useState<string | null>(null);
  const shareStatusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [fetchedMediaState, setFetchedMediaState] = useState<{
    slug: string;
    media: PublicJobProjectMedia | null;
  } | null>(null);

  useEffect(() => {
    return () => {
      if (shareStatusTimerRef.current) clearTimeout(shareStatusTimerRef.current);
    };
  }, []);

  async function handleShareReferralJob() {
    if (!workerReferralContext) return;
    const shareUrl = buildWorkerReferralShareUrl(
      workerReferralContext.shareBaseUrl,
      workerReferralContext.referralCode,
      job.public_slug,
    );
    const notify = (msg: string) => {
      setShareStatusText(msg);
      if (shareStatusTimerRef.current) clearTimeout(shareStatusTimerRef.current);
      shareStatusTimerRef.current = setTimeout(() => setShareStatusText(null), 2600);
    };
    if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
      try {
        await navigator.share({
          title: `Việc làm tại ${job.general.customer_name}`,
          text: `Ứng tuyển tại ${job.general.customer_name} qua mã giới thiệu ${workerReferralContext.referralCode}:`,
          url: shareUrl,
        });
        notify("Đã mở chia sẻ link giới thiệu");
        return;
      } catch (err) {
        if (err instanceof Error && err.name === "AbortError") return;
      }
    }
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(shareUrl);
        notify(`Đã sao chép link giới thiệu (${workerReferralContext.referralCode})`);
        return;
      }
    } catch {
      // Fallback below
    }
    try {
      if (typeof document !== "undefined") {
        const textarea = document.createElement("textarea");
        textarea.value = shareUrl;
        textarea.setAttribute("readonly", "");
        textarea.style.position = "fixed";
        textarea.style.opacity = "0";
        document.body.appendChild(textarea);
        textarea.select();
        document.execCommand("copy");
        document.body.removeChild(textarea);
        notify(`Đã sao chép link giới thiệu (${workerReferralContext.referralCode})`);
        return;
      }
    } catch {
      // Ignore
    }
    notify(shareUrl);
  }

  const lightboxOpen = lightboxSlugOpen === job.public_slug;
  const useSsrMedia =
    initialMedia !== undefined &&
    (initialMedia !== null
      ? initialMedia.canonical_slug === job.public_slug
      : initialSlug === job.public_slug);

  useEffect(() => {
    if (bodyRef.current) {
      bodyRef.current.scrollTop = 0;
    }
  }, [job.public_slug, mode]);

  useEffect(() => {
    if (useSsrMedia) return;
    const slug = job.public_slug;
    const controller = new AbortController();

    void loadPublicJobProjectMedia({
      slug,
      signal: controller.signal,
    }).then((result) => {
      if (controller.signal.aborted) return;
      setFetchedMediaState({ slug, media: result });
    });

    return () => {
      controller.abort();
    };
  }, [job.public_slug, useSsrMedia]);

  const media = useSsrMedia
    ? initialMedia
    : fetchedMediaState?.slug === job.public_slug
      ? fetchedMediaState.media
      : null;

  useEffect(() => {
    if (disableEscape || lightboxOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (onClose) {
        onClose();
      } else if (closeHref) {
        router?.push(closeHref);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [closeHref, disableEscape, lightboxOpen, onClose, router]);

  const g = job.general;
  const c = job.candidate;
  const pay = job.compensation;
  const docs = job.documents;

  const shiftLabel = SHIFT_PATTERN_LABELS[g.shift_pattern] || g.shift_pattern;
  const envLabel =
    g.environment_types.map((e) => ENVIRONMENT_TYPE_LABELS[e] || e).join(", ") ||
    "Chưa cung cấp";
  const postureLabel =
    g.work_postures.map((p) => WORK_POSTURE_LABELS[p] || p).join(", ") ||
    "Chưa cung cấp";
  const laborLabel =
    g.labor_types.map((l) => l.display_name).filter(Boolean).join(", ") ||
    "Chưa cung cấp";
  const eduLabel =
    EDUCATION_REQUIREMENT_LABELS[c.education_requirement] ||
    c.education_requirement;
  const ageLabel = formatRecruitmentPostAgeRange(c.age_min, c.age_max);
  const incomeRangeLabel = formatRecruitmentPostIncomeRange(
    pay.average_income_min_vnd,
    pay.average_income_max_vnd,
  );
  const contactPhone = job.contact_phone?.trim() ?? "";
  const contactTelHref = toSafeTelHref(contactPhone);
  const contactLabel = formatPublicJobContactLabel(
    job.contact_name,
    job.contact_role,
  );

  const shiftRateEntries = SHIFT_RATE_FIELDS.map((field) => {
    const raw = pay[field.key as keyof typeof pay] as string | null | undefined;
    return {
      key: field.key,
      label: field.label,
      formatted: formatRecruitmentPostVnd(raw),
    };
  }).filter((entry) => Boolean(entry.formatted));

  const documentItems = DOCUMENT_CHECKLIST_FIELDS.filter(
    (field) => field.key !== "require_other_documents" || docs.require_other_documents,
  ).map((field) => ({
    key: field.key,
    label:
      field.key === "require_other_documents" && docs.other_documents_text
        ? `${field.label}: ${docs.other_documents_text}`
        : field.label,
    required: Boolean(docs[field.key as keyof typeof docs]),
  }));

  const handleBackdropClick = () => {
    if (onClose) {
      onClose();
    } else if (closeHref) {
      router?.push(closeHref);
    }
  };

  return (
    <div
      id="job-detail-modal"
      className={`job-detail-modal ${mode === "full" ? "is-full-detail" : "is-quick-preview"}`}
      data-detail-mode={mode}
      role="dialog"
      aria-modal="true"
      aria-labelledby="modal-job-title"
    >
      <div className="modal-backdrop" onClick={handleBackdropClick} />
      <article className="modal-glass-card">
        <header className="modal-header">
          <div className="modal-header-main">
            <div className="modal-breadcrumb-badges">
              <span className="tag-pill tag-province">
                {job.location.province_name}
              </span>
              <span className="tag-pill tag-plot">
                {job.location.industrial_park_name}
              </span>
              <span className="tag-pill">
                {formatFdiOrigin(g.investment_origin)}
              </span>
            </div>
            <h2 id="modal-job-title" className="modal-job-title">
              {g.customer_name}
            </h2>
            <p id="modal-job-subtitle" className="modal-job-subtitle">
              {g.manufacturing_industry || "Sản xuất công nghiệp"}
            </p>
          </div>
          <div className="modal-header-actions">
            {closeHref && !onClose ? (
              <Link
                href={closeHref}
                prefetch={false}
                id="modal-close-btn"
                className="modal-close-btn"
                aria-label="Đóng và về danh sách việc làm"
              >
                ✕
              </Link>
            ) : (
              <button
                type="button"
                id="modal-close-btn"
                className="modal-close-btn"
                aria-label="Đóng chi tiết tin tuyển dụng"
                onClick={onClose}
              >
                ✕
              </button>
            )}
          </div>
        </header>

        <div ref={bodyRef} id="modal-body-content" className="modal-body-content">
          {mode === "quick" ? (
            <>
              <section className="bi-detail-section">
                <div className="bi-section-header">
                  <h3 className="bi-section-title">
                    <span className="bi-section-num">01</span>
                    <span>Thông tin chung</span>
                  </h3>
                  <span className="tag-pill tag-plot">
                    {g.expected_headcount != null
                      ? `Chỉ tiêu: ${g.expected_headcount.toLocaleString("vi-VN")} người`
                      : "Tuyển liên tục"}
                  </span>
                </div>
                <div className="bi-info-grid">
                  <div className="bi-info-item">
                    <div className="bi-info-label">Ca làm việc</div>
                    <div className="bi-info-value">{shiftLabel}</div>
                  </div>
                  <div className="bi-info-item">
                    <div className="bi-info-label">Môi trường &amp; Tư thế</div>
                    <div className="bi-info-value">
                      {envLabel} · {postureLabel}
                    </div>
                  </div>
                  <div className="bi-info-item">
                    <div className="bi-info-label">Ứng viên</div>
                    <div className="bi-info-value">
                      {c.gender_label} ({ageLabel}) · {eduLabel}
                    </div>
                  </div>
                  {contactPhone && (
                    <div className="bi-info-item" data-testid="modal-job-contact">
                      <div className="bi-info-label">Liên hệ tuyển dụng</div>
                      <div className="bi-info-value is-mono">
                        {contactTelHref ? (
                          <a href={contactTelHref} className="modal-contact-link">
                            📞 {contactPhone}
                          </a>
                        ) : (
                          <span className="modal-contact-link">📞 {contactPhone}</span>
                        )}
                      </div>
                      <div className="bi-info-cond">{contactLabel}</div>
                    </div>
                  )}
                </div>
                <div className="bi-description-box">
                  <div className="bi-info-label">Mô tả công việc:</div>
                  <div className="bi-description-text">{g.job_description}</div>
                </div>
              </section>

              <section className="bi-detail-section">
                <div className="bi-section-header">
                  <h3 className="bi-section-title">
                    <span className="bi-section-num">02</span>
                    <span>Thu nhập &amp; Quyền lợi</span>
                  </h3>
                  <span className="tag-pill tag-live">
                    Thu nhập TB: {incomeRangeLabel}
                  </span>
                </div>
                <div className="bi-info-grid">
                  <div className="bi-info-item">
                    <div className="bi-info-label">Lương cơ bản</div>
                    <div className="bi-info-value is-mono">
                      {renderVndOrFallback(pay.base_salary_vnd)}
                    </div>
                  </div>
                  <div className="bi-info-item">
                    <div className="bi-info-label">Chuyên cần &amp; Phụ cấp</div>
                    <div className="bi-info-value is-mono">
                      {renderVndOrFallback(pay.attendance_bonus_vnd, "—")} ·{" "}
                      {renderVndOrFallback(pay.living_allowance_vnd, "—")}
                    </div>
                  </div>
                  <div className="bi-info-item">
                    <div className="bi-info-label">Ứng lương</div>
                    <div className="bi-info-value">
                      {pay.salary_advance_available
                        ? `Có (${renderVndOrFallback(pay.salary_advance_amount_vnd, "Theo quy định")})`
                        : "Không áp dụng"}
                    </div>
                  </div>
                </div>
              </section>
            </>
          ) : (
            <>
              <section className="bi-detail-section">
                <div className="bi-section-header">
                  <h3 className="bi-section-title">
                    <span className="bi-section-num">01</span>
                    <span>Công việc</span>
                  </h3>
                  <span className="tag-pill tag-plot">
                    {g.expected_headcount != null
                      ? `Nhu cầu: ${g.expected_headcount.toLocaleString("vi-VN")} người`
                      : "Tuyển liên tục"}
                  </span>
                </div>
                <div className="bi-description-box" style={{ marginTop: 0, marginBottom: 12 }}>
                  <div className="bi-info-label">Mô tả công việc</div>
                  <div className="bi-description-text">{g.job_description}</div>
                </div>
                <div className="bi-info-grid">
                  <div className="bi-info-item">
                    <div className="bi-info-label">Ca làm việc</div>
                    <div className="bi-info-value">{shiftLabel}</div>
                    {g.shift_details && (
                      <div className="bi-info-cond">{g.shift_details}</div>
                    )}
                  </div>
                  <div className="bi-info-item">
                    <div className="bi-info-label">Loại lao động</div>
                    <div className="bi-info-value">{laborLabel}</div>
                  </div>
                  <div className="bi-info-item">
                    <div className="bi-info-label">Môi trường &amp; Tư thế</div>
                    <div className="bi-info-value">
                      {envLabel} · {postureLabel}
                    </div>
                  </div>
                  {g.manufacturing_industry && (
                    <div className="bi-info-item">
                      <div className="bi-info-label">Ngành sản xuất</div>
                      <div className="bi-info-value">{g.manufacturing_industry}</div>
                    </div>
                  )}
                  {g.supply_schedule_text && (
                    <div className="bi-info-item">
                      <div className="bi-info-label">Lịch tiếp nhận</div>
                      <div className="bi-info-value">{g.supply_schedule_text}</div>
                    </div>
                  )}
                  {contactPhone && (
                    <div className="bi-info-item" data-testid="modal-job-contact">
                      <div className="bi-info-label">Liên hệ tuyển dụng</div>
                      <div className="bi-info-value is-mono">
                        {contactTelHref ? (
                          <a href={contactTelHref} className="modal-contact-link">
                            📞 {contactPhone}
                          </a>
                        ) : (
                          <span className="modal-contact-link">📞 {contactPhone}</span>
                        )}
                      </div>
                      <div className="bi-info-cond">{contactLabel}</div>
                    </div>
                  )}
                </div>
              </section>

              <section className="bi-detail-section">
                <div className="bi-section-header">
                  <h3 className="bi-section-title">
                    <span className="bi-section-num">02</span>
                    <span>Yêu cầu ứng viên</span>
                  </h3>
                </div>
                <div className="bi-info-grid">
                  <div className="bi-info-item">
                    <div className="bi-info-label">Độ tuổi</div>
                    <div className="bi-info-value">{ageLabel}</div>
                  </div>
                  <div className="bi-info-item">
                    <div className="bi-info-label">Giới tính</div>
                    <div className="bi-info-value">{c.gender_label}</div>
                  </div>
                  <div className="bi-info-item">
                    <div className="bi-info-label">Học vấn</div>
                    <div className="bi-info-value">{eduLabel}</div>
                  </div>
                  <div className="bi-info-item">
                    <div className="bi-info-label">Kinh nghiệm</div>
                    <div className="bi-info-value">
                      {c.experience_required ? "Có yêu cầu" : "Không yêu cầu"}
                    </div>
                    {c.experience_details && (
                      <div className="bi-info-cond">{c.experience_details}</div>
                    )}
                  </div>
                  <div className="bi-info-item">
                    <div className="bi-info-label">Từng làm việc tại nhà máy</div>
                    <div className="bi-info-value">
                      {c.accept_former_customer_workers
                        ? "Có tiếp nhận"
                        : "Không tiếp nhận"}
                    </div>
                  </div>
                  {c.entry_assessment_text && (
                    <div className="bi-info-item">
                      <div className="bi-info-label">Đánh giá đầu vào</div>
                      <div className="bi-info-value">{c.entry_assessment_text}</div>
                    </div>
                  )}
                  {c.other_requirements_text && (
                    <div className="bi-info-item">
                      <div className="bi-info-label">Yêu cầu khác</div>
                      <div className="bi-info-value">{c.other_requirements_text}</div>
                    </div>
                  )}
                </div>
              </section>

              <section className="bi-detail-section">
                <div className="bi-section-header">
                  <h3 className="bi-section-title">
                    <span className="bi-section-num">03</span>
                    <span>Lương và phụ cấp</span>
                  </h3>
                  <span className="tag-pill tag-live">
                    Thu nhập TB: {incomeRangeLabel}
                  </span>
                </div>
                <div className="bi-info-grid">
                  <div className="bi-info-item">
                    <div className="bi-info-label">Lương cơ bản</div>
                    <div className="bi-info-value is-mono">
                      {renderVndOrFallback(pay.base_salary_vnd)}
                    </div>
                    {pay.base_salary_conditions && (
                      <div className="bi-info-cond">{pay.base_salary_conditions}</div>
                    )}
                  </div>
                  {pay.attendance_bonus_vnd && (
                    <div className="bi-info-item">
                      <div className="bi-info-label">Thưởng chuyên cần</div>
                      <div className="bi-info-value is-mono">
                        {formatRecruitmentPostVnd(pay.attendance_bonus_vnd)}
                      </div>
                      {pay.attendance_bonus_conditions && (
                        <div className="bi-info-cond">{pay.attendance_bonus_conditions}</div>
                      )}
                    </div>
                  )}
                  {pay.living_allowance_vnd && (
                    <div className="bi-info-item">
                      <div className="bi-info-label">Phụ cấp sinh hoạt</div>
                      <div className="bi-info-value is-mono">
                        {formatRecruitmentPostVnd(pay.living_allowance_vnd)}
                      </div>
                      {pay.living_allowance_conditions && (
                        <div className="bi-info-cond">{pay.living_allowance_conditions}</div>
                      )}
                    </div>
                  )}
                  {pay.seniority_allowance_vnd && (
                    <div className="bi-info-item">
                      <div className="bi-info-label">Phụ cấp thâm niên</div>
                      <div className="bi-info-value is-mono">
                        {formatRecruitmentPostVnd(pay.seniority_allowance_vnd)}
                      </div>
                      {pay.seniority_allowance_conditions && (
                        <div className="bi-info-cond">{pay.seniority_allowance_conditions}</div>
                      )}
                    </div>
                  )}
                  {pay.eyesight_allowance_vnd && (
                    <div className="bi-info-item">
                      <div className="bi-info-label">Phụ cấp thị lực</div>
                      <div className="bi-info-value is-mono">
                        {formatRecruitmentPostVnd(pay.eyesight_allowance_vnd)}
                      </div>
                      {pay.eyesight_allowance_conditions && (
                        <div className="bi-info-cond">{pay.eyesight_allowance_conditions}</div>
                      )}
                    </div>
                  )}
                  {pay.other_allowance_text && (
                    <div className="bi-info-item">
                      <div className="bi-info-label">Phụ cấp khác</div>
                      <div className="bi-info-value">{pay.other_allowance_text}</div>
                    </div>
                  )}
                  {pay.salary_payment_schedule && (
                    <div className="bi-info-item">
                      <div className="bi-info-label">Lịch trả lương</div>
                      <div className="bi-info-value">{pay.salary_payment_schedule}</div>
                    </div>
                  )}
                  <div className="bi-info-item">
                    <div className="bi-info-label">Ứng lương</div>
                    <div className="bi-info-value">
                      {pay.salary_advance_available
                        ? `Có (${renderVndOrFallback(pay.salary_advance_amount_vnd, "Theo quy định")})`
                        : "Không áp dụng"}
                    </div>
                    {pay.salary_advance_schedule && (
                      <div className="bi-info-cond">{pay.salary_advance_schedule}</div>
                    )}
                  </div>
                  {pay.weekly_salary_available && (
                    <div className="bi-info-item">
                      <div className="bi-info-label">Lương tuần</div>
                      <div className="bi-info-value">Có hỗ trợ</div>
                      {pay.weekly_salary_payment_schedule && (
                        <div className="bi-info-cond">{pay.weekly_salary_payment_schedule}</div>
                      )}
                    </div>
                  )}
                  <div className="bi-info-item">
                    <div className="bi-info-label">Bảo hộ lao động (PPE)</div>
                    <div className="bi-info-value">
                      {pay.ppe_provided ? "Được cấp phát" : "Tự trang bị"}
                    </div>
                    {pay.ppe_details && (
                      <div className="bi-info-cond">{pay.ppe_details}</div>
                    )}
                  </div>
                  {pay.other_benefits && (
                    <div className="bi-info-item">
                      <div className="bi-info-label">Quyền lợi khác</div>
                      <div className="bi-info-value">{pay.other_benefits}</div>
                    </div>
                  )}
                </div>

                {shiftRateEntries.length > 0 && (
                  <div className="shift-rates-grid">
                    {shiftRateEntries.map((entry) => (
                      <div key={entry.key} className="shift-rate-cell">
                        <div className="shift-rate-name">{entry.label}</div>
                        <div className="shift-rate-vnd">{entry.formatted}</div>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              <section className="bi-detail-section">
                <div className="bi-section-header">
                  <h3 className="bi-section-title">
                    <span className="bi-section-num">04</span>
                    <span>Hồ sơ</span>
                  </h3>
                </div>
                <div className="docs-checklist-grid">
                  {documentItems.map((doc) => (
                    <div
                      key={doc.key}
                      className={`doc-check-item ${doc.required ? "is-required" : "is-optional"}`}
                    >
                      <span className="doc-check-icon" aria-hidden="true">
                        {doc.required ? "✓" : "–"}
                      </span>
                      <span>{doc.label}</span>
                    </div>
                  ))}
                </div>
              </section>

              {relatedItems.length > 0 && (
                <section className="bi-detail-section">
                  <div className="bi-section-header">
                    <h3 className="bi-section-title">
                      <span className="bi-section-num">05</span>
                      <span>Việc cùng khu công nghiệp</span>
                    </h3>
                  </div>
                  <ul className="modal-related-list">
                    {relatedItems.map((rel) => (
                      <li key={rel.public_slug}>
                        <Link
                          href={`/viec-lam/${rel.public_slug}`}
                          prefetch={false}
                          className="modal-related-link"
                        >
                          <strong>{rel.general.customer_name}</strong>
                          <span> · {rel.general.job_description}</span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
            </>
          )}

          {media && media.total_photo_count > 0 && (
            <section
              className="bi-detail-section"
              data-testid="job-detail-media-section"
            >
              <div className="bi-section-header">
                <h3 className="bi-section-title">
                  <span className="bi-section-num" aria-hidden="true">
                    Ảnh
                  </span>
                  <span>Hình ảnh thực tế nhà máy / dự án</span>
                </h3>
                <span className="tag-pill tag-plot">
                  {media.total_photo_count} ảnh
                </span>
              </div>
              <ProjectMediaGalleryViewer
                key={job.public_slug}
                albums={media.albums}
                variant="portal"
                showPrivacyBadge={false}
                onLightboxOpenChange={(nextOpen) =>
                  setLightboxSlugOpen(nextOpen ? job.public_slug : null)
                }
                dataTestIdPrefix="job-detail-media"
              />
            </section>
          )}
        </div>

        <footer className="modal-footer">
          <div className="modal-footer-ctas">
            <button
              type="button"
              data-testid="modal-quick-apply-btn"
              className="cta-btn cta-apply"
              onClick={() => onApply(job)}
            >
              Ứng tuyển
            </button>
            {contactPhone && contactTelHref && (
              <a
                href={contactTelHref}
                data-testid="modal-call-contact-btn"
                className="cta-btn cta-detail"
              >
                📞 Gọi {contactPhone}
              </a>
            )}
            {workerReferralContext ? (
              <button
                type="button"
                data-testid="modal-share-referral-btn"
                data-referral-url={buildWorkerReferralShareUrl(
                  workerReferralContext.shareBaseUrl,
                  workerReferralContext.referralCode,
                  job.public_slug,
                )}
                className="cta-btn cta-detail"
                onClick={() => void handleShareReferralJob()}
              >
                Giới thiệu bạn bè
              </button>
            ) : null}
            {mode === "quick" && onShowFull && (
              <button
                type="button"
                data-testid="modal-full-detail-btn"
                className="cta-btn cta-detail"
                onClick={onShowFull}
              >
                Xem trang chi tiết ›
              </button>
            )}
          </div>
          {shareStatusText ? (
            <p
              role="status"
              aria-live="polite"
              data-testid="modal-share-referral-status"
              className="text-xs font-medium text-emerald-700 dark:text-emerald-300"
            >
              {shareStatusText}
            </p>
          ) : null}
        </footer>
      </article>
    </div>
  );
}

export function JobDetailStandalonePopup({
  job,
  relatedItems,
  workerApplicant = null,
  workerReferralContext = null,
  initialRefCode = null,
  initialMedia,
}: {
  job: PublicJob;
  relatedItems: PublicJob[];
  workerApplicant?: SafeWorkerApplicant | null;
  workerReferralContext?: WorkerReferralShareContext | null;
  initialRefCode?: string | null;
  initialMedia?: PublicJobProjectMedia | null;
}) {
  const { themeId } = useTheme();
  const [applyJob, setApplyJob] = useState<PublicJob | null>(null);

  useEffect(() => {
    if (initialRefCode) {
      persistReferralCode(initialRefCode);
      return;
    }
    if (typeof window !== "undefined") {
      captureReferralCodeFromSearch(window.location.search);
    }
  }, [initialRefCode]);

  return (
    <div
      className="spatial-shell spatial-detail-standalone"
      data-view-mode="2d"
      data-skin={themeId}
    >
      <JobDetailModal
        job={job}
        mode="full"
        relatedItems={relatedItems}
        closeHref="/viec-lam"
        onApply={setApplyJob}
        disableEscape={Boolean(applyJob)}
        initialMedia={initialMedia}
        workerReferralContext={workerReferralContext}
      />
      <QuickApplyModal
        job={applyJob}
        onClose={() => setApplyJob(null)}
        workerApplicant={workerApplicant}
        refCode={initialRefCode}
      />
    </div>
  );
}
