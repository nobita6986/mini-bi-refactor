"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  CalendarClock,
  Check,
  Loader2,
  RefreshCw,
  Save,
  Send,
  Smartphone,
  Sparkles,
  Users,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { FormDialog } from "@/components/ui/form-dialog";
import { useNotify } from "@/components/ui/notify-provider";
import { StatusBanner } from "@/components/ui/status-banner";
import {
  WORKER_NOTIF_CATEGORIES,
  isValidWorkerDeepLinkPath,
  type AudienceEstimateDto,
  type HotJobPickerItemDto,
  type WorkerNotifAudienceSegment,
  type WorkerNotifCategory,
  type WorkerNotifFilterOptionsDto,
  type WorkerNotificationCampaignDto,
} from "@/lib/worker-notifications/contract";

import { HotJobPickerPanel } from "./hot-job-picker-panel";
import { NotificationMobilePreview } from "./notification-mobile-preview";
import {
  AUDIENCE_SEGMENT_OPTIONS,
  CAMPAIGN_CATEGORY_META,
  DEEP_LINK_PRESETS,
  WORKER_NOTIF_BODY_MAX,
  WORKER_NOTIF_CTA_MAX,
  WORKER_NOTIF_TITLE_MAX,
  buildCampaignDraftFromHotJob,
  campaignDtoToFormValues,
  createCampaignIdempotencyKey,
  createEmptyCampaignFormValues,
  formatAudienceEstimateLine,
  formatVnDateTime,
  isScheduledLocalInQuietHours,
  validateCampaignForm,
  vietnamDatetimeLocalToIso,
  workerNotifUiErrorMessage,
  type CampaignFormValues,
  type QuietHoursInfo,
} from "./worker-notifications-ui-model";

const INPUT_CLASS =
  "h-10 w-full min-w-0 rounded-xl border border-border bg-surface px-3 text-sm text-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring/40 disabled:cursor-not-allowed disabled:opacity-60";

const TEXTAREA_CLASS =
  "w-full min-w-0 rounded-xl border border-border bg-surface px-3 py-2.5 text-sm text-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring/40 disabled:cursor-not-allowed disabled:opacity-60";

export function CampaignComposerDialog({
  open,
  onOpenChange,
  editingCampaign,
  duplicateFrom,
  filterOptions,
  quietHours,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  editingCampaign: WorkerNotificationCampaignDto | null;
  duplicateFrom?: WorkerNotificationCampaignDto | null;
  filterOptions: WorkerNotifFilterOptionsDto;
  quietHours: QuietHoursInfo | null;
  onSaved: () => void;
}) {
  const notify = useNotify();

  const [values, setValues] = useState<CampaignFormValues>(() =>
    editingCampaign
      ? campaignDtoToFormValues(editingCampaign)
      : duplicateFrom
        ? campaignDtoToFormValues(duplicateFrom, { duplicate: true })
        : createEmptyCampaignFormValues(),
  );
  const [persistedCampaign, setPersistedCampaign] =
    useState<WorkerNotificationCampaignDto | null>(() => editingCampaign ?? null);
  const [idempotencyKey] = useState<string>(() =>
    createCampaignIdempotencyKey(),
  );

  const [showHotJobPicker, setShowHotJobPicker] = useState(false);
  const [provinceSearch, setProvinceSearch] = useState("");
  const [projectSearch, setProjectSearch] = useState("");

  const [estimate, setEstimate] = useState<AudienceEstimateDto | null>(null);
  const [estimating, setEstimating] = useState(false);
  const [estimateError, setEstimateError] = useState<string | null>(null);

  const [testDeviceId, setTestDeviceId] = useState("");
  const [testSending, setTestSending] = useState(false);
  const [testSendFeedback, setTestSendFeedback] = useState<string | null>(null);

  const [submitting, setSubmitting] = useState<"DRAFT" | "PUBLISH" | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const estimateAbortRef = useRef<AbortController | null>(null);

  const audienceSignature = useMemo(
    () => JSON.stringify(values.target_audience),
    [values.target_audience],
  );

  const refreshEstimate = useCallback(async (audiencePayload: CampaignFormValues["target_audience"]) => {
    estimateAbortRef.current?.abort();
    const controller = new AbortController();
    estimateAbortRef.current = controller;

    setEstimating(true);
    setEstimateError(null);

    try {
      const response = await fetch("/api/admin/worker-notifications/estimate", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ target_audience: audiencePayload }),
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;

      const payload = (await response.json().catch(() => null)) as
        | { ok?: boolean; estimate?: AudienceEstimateDto; code?: string }
        | null;
      if (controller.signal.aborted) return;

      if (!response.ok || !payload?.ok || !payload.estimate) {
        setEstimating(false);
        setEstimateError(workerNotifUiErrorMessage(payload?.code));
        return;
      }

      setEstimate(payload.estimate);
      setEstimating(false);
    } catch (err) {
      if ((err as { name?: string })?.name === "AbortError" || controller.signal.aborted) {
        return;
      }
      setEstimating(false);
      setEstimateError(workerNotifUiErrorMessage("WORKER_NOTIF_UNAVAILABLE"));
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => {
      void refreshEstimate(values.target_audience);
    }, 220);
    return () => {
      window.clearTimeout(timer);
    };
  }, [open, audienceSignature, values.target_audience, refreshEstimate]);

  useEffect(() => {
    return () => {
      estimateAbortRef.current?.abort();
    };
  }, []);

  const filteredProvinces = useMemo(() => {
    const q = provinceSearch.trim().toLowerCase();
    if (!q) return filterOptions.provinces;
    return filterOptions.provinces.filter(
      (p) =>
        p.display_name.toLowerCase().includes(q) || p.code.toLowerCase().includes(q),
    );
  }, [filterOptions.provinces, provinceSearch]);

  const filteredProjects = useMemo(() => {
    const q = projectSearch.trim().toLowerCase();
    if (!q) return filterOptions.projects;
    return filterOptions.projects.filter(
      (p) =>
        p.display_name.toLowerCase().includes(q) ||
        p.project_id.toLowerCase().includes(q),
    );
  }, [filterOptions.projects, projectSearch]);

  const toggleProvince = (provinceId: string) => {
    setValues((prev) => {
      const current = prev.target_audience.province_ids ?? [];
      const next = current.includes(provinceId)
        ? current.filter((id) => id !== provinceId)
        : [...current, provinceId];
      return {
        ...prev,
        target_audience: {
          ...prev.target_audience,
          ...(next.length > 0 ? { province_ids: next } : { province_ids: undefined }),
        },
      };
    });
  };

  const toggleProject = (projectId: string) => {
    setValues((prev) => {
      const current = prev.target_audience.project_ids ?? [];
      const next = current.includes(projectId)
        ? current.filter((id) => id !== projectId)
        : [...current, projectId];
      return {
        ...prev,
        target_audience: {
          ...prev.target_audience,
          ...(next.length > 0 ? { project_ids: next } : { project_ids: undefined }),
        },
      };
    });
  };

  const handleSelectHotJob = (
    job: HotJobPickerItemDto,
    applyProvinceFilter: boolean,
  ) => {
    const draft = buildCampaignDraftFromHotJob(job);
    setValues((prev) => ({
      ...prev,
      ...draft,
      target_audience:
        applyProvinceFilter && job.province_id
          ? {
              ...prev.target_audience,
              province_ids: [job.province_id],
            }
          : prev.target_audience,
    }));
    setShowHotJobPicker(false);
    setFormError(null);
    notify.success({ title: `Đã điền nội dung từ tin tuyển dụng ${job.customer_name}.` });
  };

  const saveDraftOrUpdate = async (): Promise<WorkerNotificationCampaignDto | null> => {
    const validation = validateCampaignForm(values, { requireScheduleTime: false });
    if (!validation.ok) {
      setFormError(validation.message);
      return null;
    }

    const scheduledIso =
      values.send_mode === "SCHEDULED"
        ? vietnamDatetimeLocalToIso(values.scheduled_at_local)
        : null;
    const expiresIso = vietnamDatetimeLocalToIso(values.expires_at_local);

    const commonFields = {
      title: values.title.trim(),
      body: values.body.trim(),
      category: values.category,
      image_url: values.image_url.trim() || null,
      cta_label: values.cta_label.trim() || null,
      deep_link_path: values.deep_link_path.trim(),
      linked_post_id: values.linked_post_id,
      target_audience: values.target_audience,
      scheduled_at: scheduledIso,
      expires_at: expiresIso,
    };

    if (persistedCampaign) {
      const res = await fetch(
        `/api/admin/worker-notifications/${encodeURIComponent(persistedCampaign.campaign_id)}`,
        {
          method: "PATCH",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            expected_version: persistedCampaign.version,
            ...commonFields,
          }),
        },
      );
      const payload = (await res.json().catch(() => null)) as
        | { ok?: boolean; campaign?: WorkerNotificationCampaignDto; code?: string }
        | null;
      if (!res.ok || !payload?.ok || !payload.campaign) {
        setFormError(workerNotifUiErrorMessage(payload?.code));
        return null;
      }
      setPersistedCampaign(payload.campaign);
      return payload.campaign;
    }

    const res = await fetch("/api/admin/worker-notifications", {
      method: "POST",
      credentials: "same-origin",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": idempotencyKey,
      },
      body: JSON.stringify({
        ...commonFields,
        idempotency_key: idempotencyKey,
      }),
    });
    const payload = (await res.json().catch(() => null)) as
      | { ok?: boolean; campaign?: WorkerNotificationCampaignDto; code?: string }
      | null;
    if (!res.ok || !payload?.ok || !payload.campaign) {
      setFormError(workerNotifUiErrorMessage(payload?.code));
      return null;
    }
    setPersistedCampaign(payload.campaign);
    return payload.campaign;
  };

  const handleSaveDraft = async () => {
    setFormError(null);
    setSubmitting("DRAFT");
    try {
      const saved = await saveDraftOrUpdate();
      if (!saved) return;
      notify.success({ title: "Đã lưu chiến dịch ở trạng thái Nháp." });
      onSaved();
      onOpenChange(false);
    } catch {
      setFormError(workerNotifUiErrorMessage("WORKER_NOTIF_UNAVAILABLE"));
    } finally {
      setSubmitting(null);
    }
  };

  const handleTestSend = async () => {
    setFormError(null);
    setTestSendFeedback(null);
    setTestSending(true);
    try {
      const saved = await saveDraftOrUpdate();
      if (!saved) return;

      const trimmedDeviceId = testDeviceId.trim();
      const res = await fetch(
        `/api/admin/worker-notifications/${encodeURIComponent(saved.campaign_id)}/test-send`,
        {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(
            trimmedDeviceId ? { device_id: trimmedDeviceId } : {},
          ),
        },
      );
      const payload = (await res.json().catch(() => null)) as
        | {
            ok?: boolean;
            target_device_count?: number;
            delivery?: { sent?: number; failed?: number };
            code?: string;
          }
        | null;

      if (!res.ok || !payload?.ok) {
        setFormError(workerNotifUiErrorMessage(payload?.code));
        return;
      }

      const sent = payload.delivery?.sent ?? 0;
      const target = payload.target_device_count ?? sent;
      const msg = `Đã gửi thử tới ${sent}/${target} thiết bị thử nghiệm.`;
      setTestSendFeedback(msg);
      notify.success({ title: msg });
    } catch {
      setFormError(workerNotifUiErrorMessage("WORKER_NOTIF_UNAVAILABLE"));
    } finally {
      setTestSending(false);
    }
  };

  const handlePublish = async () => {
    setFormError(null);
    const validation = validateCampaignForm(values, { requireScheduleTime: true });
    if (!validation.ok) {
      setFormError(validation.message);
      return;
    }

    setSubmitting("PUBLISH");
    try {
      const saved = await saveDraftOrUpdate();
      if (!saved) return;

      const scheduledIso =
        values.send_mode === "SCHEDULED"
          ? vietnamDatetimeLocalToIso(values.scheduled_at_local)
          : null;

      const res = await fetch(
        `/api/admin/worker-notifications/${encodeURIComponent(saved.campaign_id)}/publish`,
        {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            expected_version: saved.version,
            scheduled_at: scheduledIso,
            bypass_quiet_hours:
              values.send_mode === "NOW" ? values.bypass_quiet_hours : false,
          }),
        },
      );
      const payload = (await res.json().catch(() => null)) as
        | {
            ok?: boolean;
            mode?: "SENDING" | "SCHEDULED" | "SENT_ZERO_TARGETS";
            quiet_hours_deferred?: boolean;
            enqueued_count?: number;
            skipped_cap_count?: number;
            campaign?: WorkerNotificationCampaignDto;
            code?: string;
          }
        | null;

      if (!res.ok || !payload?.ok) {
        setFormError(workerNotifUiErrorMessage(payload?.code));
        return;
      }

      if (payload.quiet_hours_deferred) {
        notify.success({
          title: "Đã tự động hẹn giờ ngoài khung yên tĩnh",
          description: `Chiến dịch sẽ được gửi vào ${formatVnDateTime(payload.campaign?.scheduled_at)}.`,
        });
      } else if (payload.mode === "SCHEDULED") {
        notify.success({
          title: "Đã lên lịch gửi thông báo",
          description: `Thời gian gửi: ${formatVnDateTime(payload.campaign?.scheduled_at)}.`,
        });
      } else if (payload.mode === "SENT_ZERO_TARGETS") {
        notify.info({
          title: "Chiến dịch đã hoàn tất",
          description: "0 thiết bị đủ điều kiện nhận trong nhóm đã chọn.",
        });
      } else {
        const count = payload.enqueued_count ?? 0;
        notify.success({
          title: `Đang đẩy thông báo tới ${count.toLocaleString("vi-VN")} thiết bị.`,
        });
      }

      onSaved();
      onOpenChange(false);
    } catch {
      setFormError(workerNotifUiErrorMessage("WORKER_NOTIF_UNAVAILABLE"));
    } finally {
      setSubmitting(null);
    }
  };

  const busy = submitting !== null || testSending;
  const deepLinkValid = isValidWorkerDeepLinkPath(values.deep_link_path.trim());
  const scheduledInQuietHours =
    values.send_mode === "SCHEDULED" &&
    isScheduledLocalInQuietHours(values.scheduled_at_local);
  const nowInQuietHours = values.send_mode === "NOW" && Boolean(quietHours?.is_active);
  const selectedProvinces = values.target_audience.province_ids ?? [];
  const selectedProjects = values.target_audience.project_ids ?? [];
  const isPresetDeepLink = DEEP_LINK_PRESETS.some(
    (p) => p.value === values.deep_link_path,
  );

  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      closeDisabled={busy}
      closeAriaLabel="Đóng hộp thoại soạn thông báo"
      dataTestId="worker-notif-composer-dialog"
      contentClassName="sm:w-[min(72rem,calc(100vw-2rem))]"
      title={
        editingCampaign
          ? "Chỉnh sửa chiến dịch thông báo"
          : "Soạn thông báo App Việc làm"
      }
      description="Chiến dịch chỉ gửi tới App Việc làm (tách biệt hoàn toàn với Bản tin nội bộ). Giới hạn tối đa 2 tin quảng bá/ngày/thiết bị."
    >
      <div className="space-y-4">
        {formError ? (
          <StatusBanner
            tone="error"
            dataTestId="worker-notif-composer-error"
            onDismiss={() => setFormError(null)}
          >
            {formError}
          </StatusBanner>
        ) : null}

        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
          {/* Left column: Form controls */}
          <div className="space-y-4 lg:col-span-7">
            {/* Hot-Job Quick Picker bar */}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-primary/25 bg-primary/[0.04] px-3.5 py-2.5">
              <div className="min-w-0">
                <p className="text-xs font-semibold text-[var(--navy)]">
                  Điền nhanh nội dung từ Job Hot đang tuyển
                </p>
                <p className="text-[11px] text-muted">
                  Tự động điền tiêu đề, mức thu nhập, quyền lợi, ảnh banner &amp; link{" "}
                  <code className="font-mono">/viec-lam/&#123;slug&#125;</code>.
                </p>
              </div>
              <Button
                variant="soft"
                size="sm"
                data-testid="worker-notif-open-hot-job-picker"
                onClick={() => setShowHotJobPicker((prev) => !prev)}
                disabled={busy}
              >
                <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Chọn nhanh từ Job Hot</span>
              </Button>
            </div>

            {showHotJobPicker ? (
              <HotJobPickerPanel
                provinces={filterOptions.provinces}
                onSelectJob={handleSelectHotJob}
                onClose={() => setShowHotJobPicker(false)}
              />
            ) : null}

            {/* Category & Title */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
              <div className="sm:col-span-4 space-y-1">
                <label
                  htmlFor="worker-notif-category"
                  className="block text-xs font-medium text-foreground"
                >
                  Phân loại thông báo
                </label>
                <select
                  id="worker-notif-category"
                  data-testid="worker-notif-category"
                  value={values.category}
                  disabled={busy}
                  onChange={(e) =>
                    setValues((prev) => ({
                      ...prev,
                      category: e.target.value as WorkerNotifCategory,
                    }))
                  }
                  className={INPUT_CLASS}
                >
                  {WORKER_NOTIF_CATEGORIES.map((cat) => (
                    <option key={cat} value={cat}>
                      {CAMPAIGN_CATEGORY_META[cat].label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="sm:col-span-8 space-y-1">
                <div className="flex items-center justify-between">
                  <label
                    htmlFor="worker-notif-title"
                    className="block text-xs font-medium text-foreground"
                  >
                    Tiêu đề thông báo <span className="text-rose-600">*</span>
                  </label>
                  <span className="font-mono text-[11px] tabular-nums text-muted">
                    {values.title.length}/{WORKER_NOTIF_TITLE_MAX}
                  </span>
                </div>
                <input
                  id="worker-notif-title"
                  data-testid="worker-notif-title"
                  type="text"
                  maxLength={WORKER_NOTIF_TITLE_MAX}
                  disabled={busy}
                  value={values.title}
                  onChange={(e) =>
                    setValues((prev) => ({ ...prev, title: e.target.value }))
                  }
                  placeholder="VD: Tuyển gấp 100 CN Điện tử Bắc Ninh - Thu nhập 11-14 triệu"
                  className={INPUT_CLASS}
                />
              </div>
            </div>

            {/* Body */}
            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <label
                  htmlFor="worker-notif-body"
                  className="block text-xs font-medium text-foreground"
                >
                  Nội dung thông báo <span className="text-rose-600">*</span>
                </label>
                <span className="font-mono text-[11px] tabular-nums text-muted">
                  {values.body.length}/{WORKER_NOTIF_BODY_MAX}
                </span>
              </div>
              <textarea
                id="worker-notif-body"
                data-testid="worker-notif-body"
                rows={3}
                maxLength={WORKER_NOTIF_BODY_MAX}
                disabled={busy}
                value={values.body}
                onChange={(e) =>
                  setValues((prev) => ({ ...prev, body: e.target.value }))
                }
                placeholder="Mô tả ngắn gọn quyền lợi, phụ cấp, địa điểm làm việc để thu hút người lao động chạm mở…"
                className={TEXTAREA_CLASS}
              />
            </div>

            {/* Image URL & CTA Label */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
              <div className="sm:col-span-7 space-y-1">
                <label
                  htmlFor="worker-notif-image-url"
                  className="block text-xs font-medium text-foreground"
                >
                  URL ảnh banner (Android BigPicture / Thẻ hộp thư)
                </label>
                <input
                  id="worker-notif-image-url"
                  data-testid="worker-notif-image-url"
                  type="url"
                  disabled={busy}
                  value={values.image_url}
                  onChange={(e) =>
                    setValues((prev) => ({ ...prev, image_url: e.target.value }))
                  }
                  placeholder="https://... hoặc /api/..."
                  className={INPUT_CLASS}
                />
              </div>
              <div className="sm:col-span-5 space-y-1">
                <label
                  htmlFor="worker-notif-cta-label"
                  className="block text-xs font-medium text-foreground"
                >
                  Nhãn nút CTA (tối đa {WORKER_NOTIF_CTA_MAX} ký tự)
                </label>
                <input
                  id="worker-notif-cta-label"
                  data-testid="worker-notif-cta-label"
                  type="text"
                  maxLength={WORKER_NOTIF_CTA_MAX}
                  disabled={busy}
                  value={values.cta_label}
                  onChange={(e) =>
                    setValues((prev) => ({ ...prev, cta_label: e.target.value }))
                  }
                  placeholder="Xem việc & Ứng tuyển"
                  className={INPUT_CLASS}
                />
              </div>
            </div>

            {/* Deep Link Path */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
              <div className="sm:col-span-5 space-y-1">
                <label
                  htmlFor="worker-notif-deep-link-preset"
                  className="block text-xs font-medium text-foreground"
                >
                  Đích điều hướng nhanh
                </label>
                <select
                  id="worker-notif-deep-link-preset"
                  disabled={busy}
                  value={isPresetDeepLink ? values.deep_link_path : "__custom__"}
                  onChange={(e) => {
                    if (e.target.value !== "__custom__") {
                      setValues((prev) => ({
                        ...prev,
                        deep_link_path: e.target.value,
                        linked_post_id: null,
                        linked_post_label: null,
                      }));
                    }
                  }}
                  className={INPUT_CLASS}
                >
                  {DEEP_LINK_PRESETS.map((preset) => (
                    <option key={preset.value} value={preset.value}>
                      {preset.label}
                    </option>
                  ))}
                  {!isPresetDeepLink ? (
                    <option value="__custom__">Đường dẫn Job Hot / Tùy chỉnh</option>
                  ) : null}
                </select>
              </div>
              <div className="sm:col-span-7 space-y-1">
                <label
                  htmlFor="worker-notif-deep-link"
                  className="block text-xs font-medium text-foreground"
                >
                  Deep link chuẩn <span className="text-rose-600">*</span>
                </label>
                <input
                  id="worker-notif-deep-link"
                  data-testid="worker-notif-deep-link"
                  type="text"
                  disabled={busy}
                  value={values.deep_link_path}
                  onChange={(e) =>
                    setValues((prev) => ({
                      ...prev,
                      deep_link_path: e.target.value,
                    }))
                  }
                  placeholder="/viec-lam/ten-cong-ty-bac-ninh"
                  className={`${INPUT_CLASS} font-mono text-xs`}
                />
                {!deepLinkValid ? (
                  <p className="text-[11px] text-rose-600 dark:text-rose-300">
                    Chỉ chấp nhận tuyến đường hợp lệ (/viec-lam/&#123;slug&#125;, /worker/...).
                  </p>
                ) : values.linked_post_label ? (
                  <p className="text-[11px] text-muted">
                    Đang gắn tin: <span className="font-medium text-foreground">{values.linked_post_label}</span>
                  </p>
                ) : null}
              </div>
            </div>

            {/* Audience Targeting */}
            <section
              aria-label="Đối tượng nhận thông báo"
              className="space-y-3 rounded-2xl border border-border/80 bg-surface-muted/30 p-3.5"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Users className="h-4 w-4 text-primary" aria-hidden="true" />
                  <h3 className="text-sm font-semibold text-[var(--navy)]">
                    Bộ lọc đối tượng nhận thông báo
                  </h3>
                </div>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={estimating}
                  onClick={() => void refreshEstimate(values.target_audience)}
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${estimating ? "animate-spin" : ""}`}
                    aria-hidden="true"
                  />
                  <span>Cập nhật ước tính</span>
                </Button>
              </div>

              <div className="space-y-1">
                <label
                  htmlFor="worker-notif-audience-segment"
                  className="block text-xs font-medium text-foreground"
                >
                  Nhóm đối tượng chính
                </label>
                <select
                  id="worker-notif-audience-segment"
                  data-testid="worker-notif-audience-segment"
                  disabled={busy}
                  value={values.target_audience.segment}
                  onChange={(e) =>
                    setValues((prev) => ({
                      ...prev,
                      target_audience: {
                        ...prev.target_audience,
                        segment: e.target.value as WorkerNotifAudienceSegment,
                      },
                    }))
                  }
                  className={INPUT_CLASS}
                >
                  {AUDIENCE_SEGMENT_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
                <p className="text-[11px] text-muted">
                  {
                    AUDIENCE_SEGMENT_OPTIONS.find(
                      (o) => o.value === values.target_audience.segment,
                    )?.description
                  }
                </p>
              </div>

              {/* Province & Project Multi-Select Filters */}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {/* Provinces */}
                <div className="space-y-1.5 rounded-xl border border-border/70 bg-surface p-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor="worker-notif-province-search"
                      className="text-xs font-medium text-foreground"
                    >
                      Tỉnh/Khu vực ({selectedProvinces.length} đã chọn)
                    </label>
                    {selectedProvinces.length > 0 ? (
                      <button
                        type="button"
                        onClick={() =>
                          setValues((prev) => ({
                            ...prev,
                            target_audience: {
                              ...prev.target_audience,
                              province_ids: undefined,
                            },
                          }))
                        }
                        className="text-[11px] font-medium text-primary hover:underline"
                      >
                        Bỏ lọc tỉnh
                      </button>
                    ) : null}
                  </div>
                  <input
                    id="worker-notif-province-search"
                    type="search"
                    value={provinceSearch}
                    onChange={(e) => setProvinceSearch(e.target.value)}
                    placeholder="Lọc tên tỉnh…"
                    className="h-8 w-full rounded-lg border border-border bg-surface-muted/40 px-2.5 text-xs text-foreground focus:border-primary focus:outline-none"
                  />
                  <div className="max-h-28 space-y-1 overflow-y-auto pr-1">
                    {filteredProvinces.length === 0 ? (
                      <p className="py-1 text-[11px] text-muted">Không có tỉnh khớp.</p>
                    ) : (
                      filteredProvinces.map((prov) => {
                        const checked = selectedProvinces.includes(prov.province_id);
                        return (
                          <button
                            key={prov.province_id}
                            type="button"
                            disabled={busy}
                            onClick={() => toggleProvince(prov.province_id)}
                            className={`flex w-full items-center justify-between rounded-lg px-2 py-1 text-left text-xs transition-colors ${
                              checked
                                ? "bg-primary/12 font-semibold text-primary"
                                : "text-foreground hover:bg-surface-muted"
                            }`}
                          >
                            <span className="truncate">{prov.display_name}</span>
                            {checked ? (
                              <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                            ) : null}
                          </button>
                        );
                      })
                    )}
                  </div>
                </div>

                {/* Projects */}
                <div className="space-y-1.5 rounded-xl border border-border/70 bg-surface p-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor="worker-notif-project-search"
                      className="text-xs font-medium text-foreground"
                    >
                      Dự án ({selectedProjects.length} đã chọn)
                    </label>
                    {selectedProjects.length > 0 ? (
                      <button
                        type="button"
                        onClick={() =>
                          setValues((prev) => ({
                            ...prev,
                            target_audience: {
                              ...prev.target_audience,
                              project_ids: undefined,
                            },
                          }))
                        }
                        className="text-[11px] font-medium text-primary hover:underline"
                      >
                        Bỏ lọc dự án
                      </button>
                    ) : null}
                  </div>
                  <input
                    id="worker-notif-project-search"
                    type="search"
                    value={projectSearch}
                    onChange={(e) => setProjectSearch(e.target.value)}
                    placeholder="Lọc theo dự án…"
                    className="h-8 w-full rounded-lg border border-border bg-surface-muted/40 px-2.5 text-xs text-foreground focus:border-primary focus:outline-none"
                  />
                  <div className="max-h-28 space-y-1 overflow-y-auto pr-1">
                    {filteredProjects.length === 0 ? (
                      <p className="py-1 text-[11px] text-muted">Không có dự án khớp.</p>
                    ) : (
                      filteredProjects.map((proj) => {
                        const checked = selectedProjects.includes(proj.project_id);
                        return (
                          <button
                            key={proj.project_id}
                            type="button"
                            disabled={busy}
                            onClick={() => toggleProject(proj.project_id)}
                            className={`flex w-full items-center justify-between rounded-lg px-2 py-1 text-left text-xs transition-colors ${
                              checked
                                ? "bg-primary/12 font-semibold text-primary"
                                : "text-foreground hover:bg-surface-muted"
                            }`}
                          >
                            <span className="truncate">{proj.display_name}</span>
                            {checked ? (
                              <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                            ) : null}
                          </button>
                        );
                      })
                    )}
                  </div>
                </div>
              </div>

              {/* Real-time Audience Estimate box */}
              <div
                data-testid="worker-notif-audience-estimate"
                aria-live="polite"
                className="rounded-xl border border-primary/25 bg-surface px-3.5 py-2.5"
              >
                {estimateError ? (
                  <p className="text-xs text-rose-600 dark:text-rose-300">
                    {estimateError}
                  </p>
                ) : (
                  <div className="space-y-1">
                    <p className="flex items-center gap-2 text-xs font-semibold text-[var(--navy)]">
                      {estimating ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" aria-hidden="true" />
                      ) : null}
                      <span>{formatAudienceEstimateLine(estimate)}</span>
                    </p>
                    {estimate && estimate.capped_today_count > 0 ? (
                      <p className="text-[11px] text-amber-700 dark:text-amber-300">
                        Đã loại trừ{" "}
                        {estimate.capped_today_count.toLocaleString("vi-VN")}/
                        {estimate.total_devices.toLocaleString("vi-VN")} thiết bị đã đạt
                        giới hạn 2 tin quảng bá hôm nay.
                      </p>
                    ) : null}
                  </div>
                )}
              </div>
            </section>

            {/* Schedule & Quiet Hours */}
            <section
              aria-label="Lịch gửi thông báo"
              className="space-y-3 rounded-2xl border border-border/80 bg-surface-muted/30 p-3.5"
            >
              <div className="flex items-center gap-2">
                <CalendarClock className="h-4 w-4 text-primary" aria-hidden="true" />
                <h3 className="text-sm font-semibold text-[var(--navy)]">
                  Thời điểm gửi
                </h3>
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <label
                  className={`flex cursor-pointer items-start gap-2.5 rounded-xl border p-3 text-xs transition-colors ${
                    values.send_mode === "NOW"
                      ? "border-primary bg-primary/[0.06] text-foreground"
                      : "border-border bg-surface text-muted"
                  }`}
                >
                  <input
                    type="radio"
                    name="worker-notif-send-mode"
                    data-testid="worker-notif-send-mode-now"
                    checked={values.send_mode === "NOW"}
                    disabled={busy}
                    onChange={() =>
                      setValues((prev) => ({ ...prev, send_mode: "NOW" }))
                    }
                    className="mt-0.5 accent-primary"
                  />
                  <span>
                    <strong className="block text-foreground">Gửi ngay</strong>
                    Phát ngay theo lô 500 thiết bị sau khi bấm gửi.
                  </span>
                </label>

                <label
                  className={`flex cursor-pointer items-start gap-2.5 rounded-xl border p-3 text-xs transition-colors ${
                    values.send_mode === "SCHEDULED"
                      ? "border-primary bg-primary/[0.06] text-foreground"
                      : "border-border bg-surface text-muted"
                  }`}
                >
                  <input
                    type="radio"
                    name="worker-notif-send-mode"
                    data-testid="worker-notif-send-mode-scheduled"
                    checked={values.send_mode === "SCHEDULED"}
                    disabled={busy}
                    onChange={() =>
                      setValues((prev) => ({ ...prev, send_mode: "SCHEDULED" }))
                    }
                    className="mt-0.5 accent-primary"
                  />
                  <span>
                    <strong className="block text-foreground">Lên lịch gửi</strong>
                    Hẹn giờ gửi tự động (khung giờ vàng 11:45 / 18:30).
                  </span>
                </label>
              </div>

              {values.send_mode === "SCHEDULED" ? (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="space-y-1">
                    <label
                      htmlFor="worker-notif-scheduled-at"
                      className="block text-xs font-medium text-foreground"
                    >
                      Thời gian hẹn giờ (GMT+7) <span className="text-rose-600">*</span>
                    </label>
                    <input
                      id="worker-notif-scheduled-at"
                      data-testid="worker-notif-scheduled-at"
                      type="datetime-local"
                      disabled={busy}
                      value={values.scheduled_at_local}
                      onChange={(e) =>
                        setValues((prev) => ({
                          ...prev,
                          scheduled_at_local: e.target.value,
                        }))
                      }
                      className={`${INPUT_CLASS} font-mono tabular-nums`}
                    />
                  </div>
                  <div className="space-y-1">
                    <label
                      htmlFor="worker-notif-expires-at"
                      className="block text-xs font-medium text-foreground"
                    >
                      Hết hạn hiển thị hộp thư (tùy chọn)
                    </label>
                    <input
                      id="worker-notif-expires-at"
                      data-testid="worker-notif-expires-at"
                      type="datetime-local"
                      disabled={busy}
                      value={values.expires_at_local}
                      onChange={(e) =>
                        setValues((prev) => ({
                          ...prev,
                          expires_at_local: e.target.value,
                        }))
                      }
                      className={`${INPUT_CLASS} font-mono tabular-nums`}
                    />
                  </div>
                </div>
              ) : null}

              {nowInQuietHours ? (
                <div
                  data-testid="worker-notif-quiet-hours-warning"
                  role="status"
                  className="space-y-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/60 dark:text-amber-100"
                >
                  <div className="flex items-start gap-2">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                    <div>
                      <p className="font-semibold">
                        Đang trong khung giờ yên tĩnh (21:30 - 07:30 GMT+7)
                      </p>
                      <p className="mt-0.5">
                        Mặc định hệ thống sẽ tự động dời lịch gửi tới{" "}
                        <strong>{formatVnDateTime(quietHours?.next_allowed_at)}</strong> để
                        tránh làm phiền người lao động nghỉ ngơi.
                      </p>
                    </div>
                  </div>
                  <label className="flex items-center gap-2 font-medium">
                    <input
                      type="checkbox"
                      data-testid="worker-notif-bypass-quiet-hours"
                      checked={values.bypass_quiet_hours}
                      disabled={busy}
                      onChange={(e) =>
                        setValues((prev) => ({
                          ...prev,
                          bypass_quiet_hours: e.target.checked,
                        }))
                      }
                      className="h-4 w-4 accent-amber-600"
                    />
                    <span>Vẫn đẩy ngay lập tức (bỏ qua khung giờ yên tĩnh)</span>
                  </label>
                </div>
              ) : null}

              {scheduledInQuietHours ? (
                <div
                  data-testid="worker-notif-scheduled-quiet-warning"
                  role="status"
                  className="flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/60 dark:text-amber-100"
                >
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>
                    Giờ hẹn đang nằm trong <strong>khung giờ yên tĩnh 21:30 - 07:30 (GMT+7)</strong>.
                    Nên chọn khung giờ ban ngày (ví dụ 11:45 hoặc 18:30) để tăng tỷ lệ mở tin.
                  </span>
                </div>
              ) : null}
            </section>
          </div>

          {/* Right column: Sticky Live Preview + Test Send */}
          <div className="space-y-4 lg:col-span-5">
            <div className="space-y-4 lg:sticky lg:top-2">
              <NotificationMobilePreview
                title={values.title}
                body={values.body}
                category={values.category}
                imageUrl={values.image_url}
                ctaLabel={values.cta_label}
                deepLinkPath={values.deep_link_path}
              />

              {/* Test Send card */}
              <div
                data-testid="worker-notif-test-send-card"
                className="space-y-2.5 rounded-2xl border border-border/80 bg-surface p-3.5"
              >
                <div className="flex items-center gap-2">
                  <Smartphone className="h-4 w-4 text-primary" aria-hidden="true" />
                  <h3 className="text-sm font-semibold text-[var(--navy)]">
                    Gửi thử về máy tôi
                  </h3>
                </div>
                <p className="text-xs text-muted">
                  Kiểm tra hiển thị thực tế và đường dẫn Deep Link trên điện thoại trước
                  khi phát diện rộng. (Hệ thống tự lưu nháp trước khi bắn thử.)
                </p>
                <div className="space-y-1">
                  <label
                    htmlFor="worker-notif-test-device-id"
                    className="block text-xs font-medium text-foreground"
                  >
                    Device ID thử nghiệm (để trống để gửi tới thiết bị gần nhất)
                  </label>
                  <input
                    id="worker-notif-test-device-id"
                    data-testid="worker-notif-test-device-id"
                    type="text"
                    disabled={busy}
                    value={testDeviceId}
                    onChange={(e) => setTestDeviceId(e.target.value)}
                    placeholder="Tùy chọn: nhập device_id thiết bị thử"
                    className={`${INPUT_CLASS} font-mono text-xs`}
                  />
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  className="w-full"
                  data-testid="worker-notif-test-send-button"
                  loading={testSending}
                  disabled={busy}
                  onClick={() => void handleTestSend()}
                >
                  <Smartphone className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Gửi thử về máy tôi</span>
                </Button>
                {testSendFeedback ? (
                  <p className="text-xs font-medium text-emerald-700 dark:text-emerald-300">
                    {testSendFeedback}
                  </p>
                ) : null}
              </div>
            </div>
          </div>
        </div>

        {/* Footer actions */}
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-4">
          <Button
            variant="ghost"
            data-testid="worker-notif-composer-cancel"
            disabled={busy}
            onClick={() => onOpenChange(false)}
          >
            Đóng
          </Button>
          <Button
            variant="secondary"
            data-testid="worker-notif-save-draft"
            loading={submitting === "DRAFT"}
            disabled={busy}
            onClick={() => void handleSaveDraft()}
          >
            <Save className="h-4 w-4" aria-hidden="true" />
            <span>Lưu nháp</span>
          </Button>
          <Button
            variant="primary"
            data-testid="worker-notif-publish-button"
            loading={submitting === "PUBLISH"}
            disabled={busy}
            onClick={() => void handlePublish()}
          >
            {values.send_mode === "SCHEDULED" ? (
              <>
                <CalendarClock className="h-4 w-4" aria-hidden="true" />
                <span>Lên lịch gửi</span>
              </>
            ) : (
              <>
                <Send className="h-4 w-4" aria-hidden="true" />
                <span>Gửi ngay</span>
              </>
            )}
          </Button>
        </div>
      </div>
    </FormDialog>
  );
}
