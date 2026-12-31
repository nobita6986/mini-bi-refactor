import {
  isValidWorkerDeepLinkPath,
  isVietnamQuietHours,
  type AudienceEstimateDto,
  type HotJobPickerItemDto,
  type WorkerNotifAudienceSegment,
  type WorkerNotifCampaignStatus,
  type WorkerNotifCategory,
  type WorkerNotifFilterOptionsDto,
  type WorkerNotifTargetAudience,
  type WorkerNotificationCampaignDto,
  type WorkerNotificationCampaignSummary,
} from "@/lib/worker-notifications/contract";
import type { BadgeTone } from "@/components/ui/badge";

export const WORKER_NOTIF_TITLE_MAX = 120;
export const WORKER_NOTIF_BODY_MAX = 500;
export const WORKER_NOTIF_CTA_MAX = 60;

export const CAMPAIGN_STATUS_META: Readonly<
  Record<WorkerNotifCampaignStatus, { label: string; tone: BadgeTone }>
> = {
  DRAFT: { label: "Nháp", tone: "neutral" },
  SCHEDULED: { label: "Đã hẹn giờ", tone: "info" },
  SENDING: { label: "Đang gửi", tone: "warning" },
  SENT: { label: "Đã gửi", tone: "success" },
  FAILED: { label: "Thất bại", tone: "danger" },
  CANCELLED: { label: "Đã hủy", tone: "neutral" },
};

export const CAMPAIGN_STATUS_FILTER_OPTIONS: ReadonlyArray<{
  value: "" | WorkerNotifCampaignStatus;
  label: string;
}> = [
  { value: "", label: "Tất cả trạng thái" },
  { value: "DRAFT", label: "Nháp" },
  { value: "SCHEDULED", label: "Đã hẹn giờ" },
  { value: "SENDING", label: "Đang gửi" },
  { value: "SENT", label: "Đã gửi" },
  { value: "FAILED", label: "Thất bại" },
  { value: "CANCELLED", label: "Đã hủy" },
];

export const CAMPAIGN_CATEGORY_META: Readonly<
  Record<WorkerNotifCategory, { label: string; tone: BadgeTone }>
> = {
  HOT_JOB: { label: "Việc hot", tone: "danger" },
  BENEFIT_PROMO: { label: "Phúc lợi & Thưởng", tone: "success" },
  EVENT_NEWS: { label: "Tin tức & Sự kiện", tone: "info" },
  REFERRAL_BONUS: { label: "Thưởng giới thiệu", tone: "primary" },
};

export const CAMPAIGN_CATEGORY_FILTER_OPTIONS: ReadonlyArray<{
  value: "" | WorkerNotifCategory;
  label: string;
}> = [
  { value: "", label: "Tất cả phân loại" },
  { value: "HOT_JOB", label: "Việc hot" },
  { value: "BENEFIT_PROMO", label: "Phúc lợi & Thưởng" },
  { value: "EVENT_NEWS", label: "Tin tức & Sự kiện" },
  { value: "REFERRAL_BONUS", label: "Thưởng giới thiệu" },
];

export const AUDIENCE_SEGMENT_OPTIONS: ReadonlyArray<{
  value: WorkerNotifAudienceSegment;
  label: string;
  description: string;
}> = [
  {
    value: "ALL",
    label: "Tất cả người dùng (gồm khách vãng lai)",
    description: "Gửi tới toàn bộ thiết bị đang bật nhận tin quảng bá, kể cả chưa đăng nhập.",
  },
  {
    value: "LOGGED_IN_ONLY",
    label: "Chỉ NLĐ đã đăng nhập",
    description: "Chỉ gửi tới thiết bị đã liên kết tài khoản người lao động.",
  },
  {
    value: "GUEST_ONLY",
    label: "Chỉ khách vãng lai chưa đăng nhập",
    description: "Phù hợp chiến dịch thu hút ứng viên mới tải App chưa tạo hồ sơ.",
  },
  {
    value: "ACTIVE_WORKER",
    label: "NLĐ đang làm việc theo Dự án",
    description: "Lọc người lao động đang làm việc thực tế (kết hợp bộ lọc Dự án/Tỉnh).",
  },
  {
    value: "INACTIVE_WINBACK",
    label: "NLĐ đã nghỉ việc (Win-back)",
    description: "Mời quay lại đi làm hoặc giới thiệu việc hot mới cho NLĐ đã nghỉ.",
  },
];

export const DEEP_LINK_PRESETS: ReadonlyArray<{
  value: string;
  label: string;
}> = [
  { value: "/viec-lam", label: "Danh sách Việc làm (/viec-lam)" },
  { value: "/worker/referrals", label: "Giới thiệu bạn bè (/worker/referrals)" },
  { value: "/worker/payroll?tab=check", label: "Check công (/worker/payroll?tab=check)" },
  { value: "/worker/payroll?tab=payslips", label: "Phiếu lương (/worker/payroll?tab=payslips)" },
  { value: "/worker/salary-advances", label: "Lịch sử ứng lương (/worker/salary-advances)" },
  { value: "/worker/complaints", label: "Kiến nghị - Khiếu nại (/worker/complaints)" },
  { value: "/worker/notifications", label: "Hộp thư thông báo (/worker/notifications)" },
];

export type CampaignSendMode = "NOW" | "SCHEDULED";

export type CampaignFormValues = {
  title: string;
  body: string;
  category: WorkerNotifCategory;
  image_url: string;
  cta_label: string;
  deep_link_path: string;
  linked_post_id: string | null;
  linked_post_label: string | null;
  target_audience: WorkerNotifTargetAudience;
  send_mode: CampaignSendMode;
  scheduled_at_local: string;
  expires_at_local: string;
  bypass_quiet_hours: boolean;
};

export type QuietHoursInfo = {
  is_active: boolean;
  window_label: string;
  next_allowed_at: string;
};

export type CampaignListFilters = {
  q: string;
  status: "" | WorkerNotifCampaignStatus;
  category: "" | WorkerNotifCategory;
  page: number;
  pageSize: number;
};

export const EMPTY_CAMPAIGN_LIST_FILTERS: CampaignListFilters = {
  q: "",
  status: "",
  category: "",
  page: 1,
  pageSize: 20,
};

export const EMPTY_CAMPAIGN_SUMMARY: WorkerNotificationCampaignSummary = {
  total_campaigns: 0,
  sent_campaigns: 0,
  scheduled_campaigns: 0,
  draft_campaigns: 0,
  total_sent_deliveries: 0,
  total_opens: 0,
  total_applies: 0,
};

export function createEmptyCampaignFormValues(): CampaignFormValues {
  return {
    title: "",
    body: "",
    category: "HOT_JOB",
    image_url: "",
    cta_label: "Xem chi tiết",
    deep_link_path: "/viec-lam",
    linked_post_id: null,
    linked_post_label: null,
    target_audience: { segment: "ALL" },
    send_mode: "NOW",
    scheduled_at_local: "",
    expires_at_local: "",
    bypass_quiet_hours: false,
  };
}

/**
 * Formats an ISO UTC timestamp to Vietnam GMT+7 `YYYY-MM-DDTHH:mm` for `<input type="datetime-local">`.
 */
export function isoToVietnamDatetimeLocal(iso: string | null | undefined): string {
  if (!iso) return "";
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return "";
  const vn = new Date(ms + 7 * 60 * 60 * 1000);
  const yyyy = vn.getUTCFullYear();
  const mm = String(vn.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(vn.getUTCDate()).padStart(2, "0");
  const hh = String(vn.getUTCHours()).padStart(2, "0");
  const min = String(vn.getUTCMinutes()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}T${hh}:${min}`;
}

/**
 * Parses a Vietnam GMT+7 `YYYY-MM-DDTHH:mm` input string back into ISO UTC string.
 */
export function vietnamDatetimeLocalToIso(localValue: string | null | undefined): string | null {
  if (!localValue || !localValue.trim()) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(localValue.trim());
  if (!match) return null;
  const [, y, mo, d, h, mi] = match;
  const utcMs =
    Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), 0, 0) -
    7 * 60 * 60 * 1000;
  return new Date(utcMs).toISOString();
}

export function isScheduledLocalInQuietHours(localValue: string | null | undefined): boolean {
  const iso = vietnamDatetimeLocalToIso(localValue);
  if (!iso) return false;
  const ms = Date.parse(iso);
  return !Number.isNaN(ms) && isVietnamQuietHours(ms);
}

export function formatVnDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return "—";
  const vn = new Date(ms + 7 * 60 * 60 * 1000);
  const dd = String(vn.getUTCDate()).padStart(2, "0");
  const mm = String(vn.getUTCMonth() + 1).padStart(2, "0");
  const yyyy = vn.getUTCFullYear();
  const hh = String(vn.getUTCHours()).padStart(2, "0");
  const min = String(vn.getUTCMinutes()).padStart(2, "0");
  return `${hh}:${min} ${dd}/${mm}/${yyyy}`;
}

export function formatMillionVnd(amount: number | null | undefined): string | null {
  if (typeof amount !== "number" || !Number.isFinite(amount) || amount <= 0) {
    return null;
  }
  if (amount >= 1_000_000) {
    const millions = amount / 1_000_000;
    const formatted = Number.isInteger(millions)
      ? String(millions)
      : millions.toFixed(1).replace(/\.0$/, "");
    return `${formatted} triệu`;
  }
  return `${Math.round(amount / 1000).toLocaleString("vi-VN")}k`;
}

export function formatHotJobIncomeSummary(job: HotJobPickerItemDto): string {
  const min = formatMillionVnd(job.average_income_min_vnd);
  const max = formatMillionVnd(job.average_income_max_vnd);
  if (min && max && min !== max) return `Thu nhập ${min} – ${max}/tháng`;
  if (max) return `Thu nhập tới ${max}/tháng`;
  if (min) return `Thu nhập từ ${min}/tháng`;
  const base = formatMillionVnd(job.base_salary_vnd);
  if (base) return `Lương cơ bản ${base}/tháng`;
  return "Thu nhập hấp dẫn";
}

function truncateText(value: string, maxLen: number): string {
  const clean = value.replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, Math.max(0, maxLen - 1)).trimEnd()}…`;
}

/**
 * Builds composer fields from a Hot Job picker record (title, salary/benefit copy, image_url, deep_link_path).
 */
export function buildCampaignDraftFromHotJob(
  job: HotJobPickerItemDto,
): Pick<
  CampaignFormValues,
  | "title"
  | "body"
  | "category"
  | "image_url"
  | "cta_label"
  | "deep_link_path"
  | "linked_post_id"
  | "linked_post_label"
> {
  const locationSuffix = job.province_name ? ` - ${job.province_name}` : "";
  const title = truncateText(`Tuyển gấp ${job.customer_name}${locationSuffix}`, WORKER_NOTIF_TITLE_MAX);

  const parts: string[] = [];
  parts.push(formatHotJobIncomeSummary(job));
  if (job.industrial_park_name) {
    parts.push(`Làm việc tại ${job.industrial_park_name}`);
  }
  const bonus = formatMillionVnd(job.attendance_bonus_vnd);
  if (bonus) {
    parts.push(`Chuyên cần ${bonus}`);
  }
  if (job.other_benefits && job.other_benefits.trim()) {
    parts.push(truncateText(job.other_benefits, 180));
  } else if (job.job_description && job.job_description.trim()) {
    parts.push(truncateText(job.job_description, 160));
  }
  if (typeof job.expected_headcount === "number" && job.expected_headcount > 0) {
    parts.push(`Cần tuyển ${job.expected_headcount} NLĐ, đi làm ngay.`);
  }

  const body = truncateText(parts.join(" · "), WORKER_NOTIF_BODY_MAX);

  return {
    title,
    body,
    category: "HOT_JOB",
    image_url: job.cover_image_url ?? "",
    cta_label: "Xem việc & Ứng tuyển",
    deep_link_path: job.deep_link_path || `/viec-lam/${job.public_slug}`,
    linked_post_id: job.brief_id,
    linked_post_label: `${job.customer_name}${job.province_name ? ` (${job.province_name})` : ""}`,
  };
}

export function campaignDtoToFormValues(
  campaign: WorkerNotificationCampaignDto,
  options: { duplicate?: boolean } = {},
): CampaignFormValues {
  const isScheduled = !options.duplicate && campaign.status === "SCHEDULED" && Boolean(campaign.scheduled_at);
  return {
    title: options.duplicate
      ? truncateText(`${campaign.title} (Bản sao)`, WORKER_NOTIF_TITLE_MAX)
      : campaign.title,
    body: campaign.body,
    category: campaign.category,
    image_url: campaign.image_url ?? "",
    cta_label: campaign.cta_label ?? "Xem chi tiết",
    deep_link_path: campaign.deep_link_path,
    linked_post_id: campaign.linked_post_id,
    linked_post_label: campaign.linked_post_customer_name ?? campaign.linked_post_slug,
    target_audience: {
      segment: campaign.target_audience.segment ?? "ALL",
      ...(campaign.target_audience.province_ids?.length
        ? { province_ids: [...campaign.target_audience.province_ids] }
        : {}),
      ...(campaign.target_audience.project_ids?.length
        ? { project_ids: [...campaign.target_audience.project_ids] }
        : {}),
    },
    send_mode: isScheduled ? "SCHEDULED" : "NOW",
    scheduled_at_local: isScheduled ? isoToVietnamDatetimeLocal(campaign.scheduled_at) : "",
    expires_at_local: options.duplicate ? "" : isoToVietnamDatetimeLocal(campaign.expires_at),
    bypass_quiet_hours: false,
  };
}

export function formatAudienceEstimateLine(estimate: AudienceEstimateDto | null): string {
  if (!estimate) {
    return "Đang ước tính số thiết bị đủ điều kiện…";
  }
  const total = estimate.eligible_count.toLocaleString("vi-VN");
  const android = estimate.eligible_android_count.toLocaleString("vi-VN");
  const ios = estimate.eligible_ios_count.toLocaleString("vi-VN");
  return `Ước tính gửi tới ${total} thiết bị (${android} Android · ${ios} iOS)`;
}

export function formatAudienceSummary(
  audience: WorkerNotifTargetAudience,
  filterOptions?: WorkerNotifFilterOptionsDto | null,
): string {
  const segmentLabel =
    AUDIENCE_SEGMENT_OPTIONS.find((item) => item.value === audience.segment)?.label ??
    audience.segment;
  const extras: string[] = [];

  if (audience.province_ids && audience.province_ids.length > 0) {
    const names = audience.province_ids
      .map(
        (id) =>
          filterOptions?.provinces.find((p) => p.province_id === id)?.display_name ?? null,
      )
      .filter((v): v is string => Boolean(v));
    extras.push(
      names.length > 0
        ? `Tỉnh: ${names.slice(0, 2).join(", ")}${names.length > 2 ? ` +${names.length - 2}` : ""}`
        : `${audience.province_ids.length} tỉnh/thành`,
    );
  }

  if (audience.project_ids && audience.project_ids.length > 0) {
    const names = audience.project_ids
      .map(
        (id) =>
          filterOptions?.projects.find((p) => p.project_id === id)?.display_name ?? null,
      )
      .filter((v): v is string => Boolean(v));
    extras.push(
      names.length > 0
        ? `Dự án: ${names.slice(0, 2).join(", ")}${names.length > 2 ? ` +${names.length - 2}` : ""}`
        : `${audience.project_ids.length} dự án`,
    );
  }

  return extras.length > 0 ? `${segmentLabel} · ${extras.join(" · ")}` : segmentLabel;
}

export function formatCtrPercent(openCount: number, sentCount: number): string {
  if (!Number.isFinite(sentCount) || sentCount <= 0) return "0.0%";
  const pct = (Math.max(0, openCount) / sentCount) * 100;
  return `${pct.toFixed(1)}%`;
}

export function validateCampaignForm(
  values: CampaignFormValues,
  options: { requireScheduleTime?: boolean } = {},
): { ok: true } | { ok: false; message: string } {
  const title = values.title.trim();
  const body = values.body.trim();
  const deepLink = values.deep_link_path.trim();
  const imageUrl = values.image_url.trim();
  const ctaLabel = values.cta_label.trim();

  if (title.length < 2 || title.length > WORKER_NOTIF_TITLE_MAX) {
    return {
      ok: false,
      message: `Tiêu đề phải từ 2 đến ${WORKER_NOTIF_TITLE_MAX} ký tự.`,
    };
  }
  if (body.length < 2 || body.length > WORKER_NOTIF_BODY_MAX) {
    return {
      ok: false,
      message: `Nội dung thông báo phải từ 2 đến ${WORKER_NOTIF_BODY_MAX} ký tự.`,
    };
  }
  if (!isValidWorkerDeepLinkPath(deepLink)) {
    return {
      ok: false,
      message:
        "Đường dẫn điều hướng (Deep link) không nằm trong danh sách cho phép (ví dụ /viec-lam/{slug}, /worker/referrals, /worker/payroll?tab=check).",
    };
  }
  if (imageUrl && !/^(?:https?:\/\/|\/)/.test(imageUrl)) {
    return {
      ok: false,
      message: "URL ảnh banner phải bắt đầu bằng https://, http:// hoặc /.",
    };
  }
  if (ctaLabel.length > WORKER_NOTIF_CTA_MAX) {
    return {
      ok: false,
      message: `Nhãn nút kêu gọi (CTA) tối đa ${WORKER_NOTIF_CTA_MAX} ký tự.`,
    };
  }
  if (options.requireScheduleTime && values.send_mode === "SCHEDULED") {
    const iso = vietnamDatetimeLocalToIso(values.scheduled_at_local);
    if (!iso) {
      return {
        ok: false,
        message: "Vui lòng chọn thời gian hẹn giờ gửi hợp lệ.",
      };
    }
    if (Date.parse(iso) <= Date.now()) {
      return {
        ok: false,
        message: "Thời gian hẹn giờ phải nằm trong tương lai.",
      };
    }
  }
  return { ok: true };
}

export function buildAdminCampaignListUrl(
  filters: CampaignListFilters,
  options: { includeMeta?: boolean } = {},
): string {
  const params = new URLSearchParams();
  if (filters.q.trim()) params.set("q", filters.q.trim());
  if (filters.status) params.set("status", filters.status);
  if (filters.category) params.set("category", filters.category);
  const offset = Math.max(0, (filters.page - 1) * filters.pageSize);
  params.set("limit", String(filters.pageSize));
  params.set("offset", String(offset));
  if (options.includeMeta) params.set("include_meta", "true");
  return `/api/admin/worker-notifications?${params.toString()}`;
}

export function buildHotJobsPickerUrl(input: {
  q?: string;
  provinceId?: string;
  limit?: number;
}): string {
  const params = new URLSearchParams();
  params.set("mode", "hot-jobs");
  if (input.q && input.q.trim()) params.set("q", input.q.trim());
  if (input.provinceId && input.provinceId.trim()) {
    params.set("province_id", input.provinceId.trim());
  }
  params.set("limit", String(input.limit ?? 20));
  return `/api/admin/worker-notifications?${params.toString()}`;
}

export function workerNotifUiErrorMessage(code: string | null | undefined): string {
  switch (code) {
    case "UNAUTHENTICATED":
      return "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.";
    case "WORKER_NOTIF_FORBIDDEN":
    case "ACTOR_DISABLED":
    case "ACTOR_NOT_AVAILABLE":
      return "Bạn không có quyền quản trị Thông báo App Việc làm.";
    case "WORKER_NOTIF_INVALID_DEEP_LINK":
      return "Đường dẫn điều hướng không hợp lệ. Vui lòng chọn tuyến đường chuẩn trong App Việc làm.";
    case "WORKER_NOTIF_INVALID_INPUT":
      return "Dữ liệu chiến dịch chưa hợp lệ. Vui lòng kiểm tra lại các trường bắt buộc.";
    case "WORKER_NOTIF_INVALID_IDEMPOTENCY":
      return "Khóa chống gửi trùng (Idempotency-Key) không hợp lệ. Vui lòng thử lại.";
    case "WORKER_NOTIF_NOT_FOUND":
      return "Không tìm thấy chiến dịch thông báo.";
    case "WORKER_NOTIF_VERSION_CONFLICT":
      return "Chiến dịch vừa được người khác cập nhật. Vui lòng tải lại trước khi lưu.";
    case "WORKER_NOTIF_STATE_CONFLICT":
      return "Trạng thái hiện tại của chiến dịch không cho phép thao tác này.";
    case "WORKER_NOTIF_NO_TEST_DEVICE":
      return "Không tìm thấy thiết bị thử nghiệm phù hợp. Hãy nhập Device ID của máy thử hoặc mở App Việc làm để đăng ký thiết bị trước.";
    case "CSRF_REJECTED":
      return "Yêu cầu bị từ chối do sai nguồn gốc truy cập (CSRF). Vui lòng tải lại trang.";
    case "RATE_LIMITED":
      return "Bạn thao tác quá nhanh. Vui lòng chờ vài giây rồi thử lại.";
    default:
      return "Hệ thống thông báo App Việc làm đang tạm gián đoạn. Vui lòng thử lại sau.";
  }
}

export function createCampaignIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `wn-${crypto.randomUUID()}`;
  }
  return `wn-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}
