import { isUuid } from "../http/direct-entry-api-guard.ts";

export const WORKER_NOTIF_MAX_BODY_BYTES = 16_384;
export const WORKER_NOTIF_CHUNK_SIZE = 500;
export const WORKER_NOTIF_MAX_PROMO_PER_DAY = 2;

export const WORKER_NOTIF_PLATFORMS = ["android_fcm", "ios_apns"] as const;
export type WorkerNotifPlatform = (typeof WORKER_NOTIF_PLATFORMS)[number];

export const WORKER_NOTIF_APNS_ENVS = ["production", "sandbox"] as const;
export type WorkerNotifApnsEnv = (typeof WORKER_NOTIF_APNS_ENVS)[number];

export const WORKER_NOTIF_CATEGORIES = [
  "HOT_JOB",
  "BENEFIT_PROMO",
  "EVENT_NEWS",
  "REFERRAL_BONUS",
] as const;
export type WorkerNotifCategory = (typeof WORKER_NOTIF_CATEGORIES)[number];

export const WORKER_NOTIF_CAMPAIGN_STATUSES = [
  "DRAFT",
  "SCHEDULED",
  "SENDING",
  "SENT",
  "FAILED",
  "CANCELLED",
] as const;
export type WorkerNotifCampaignStatus =
  (typeof WORKER_NOTIF_CAMPAIGN_STATUSES)[number];

export const WORKER_NOTIF_AUDIENCE_SEGMENTS = [
  "ALL",
  "LOGGED_IN_ONLY",
  "GUEST_ONLY",
  "ACTIVE_WORKER",
  "INACTIVE_WINBACK",
] as const;
export type WorkerNotifAudienceSegment =
  (typeof WORKER_NOTIF_AUDIENCE_SEGMENTS)[number];

export const WORKER_PERSONAL_EVENT_TYPES = [
  "WORKDAY_CHECK_OPENED",
  "PAYSLIP_PUBLISHED",
  "PAYSLIP_PAID",
  "SALARY_ADVANCE_APPROVED",
  "SALARY_ADVANCE_DISBURSED",
  "COMPLAINT_REPLY",
  "WORKDAY_DISPUTE_REPLY",
  "REFERRAL_MILESTONE",
  "JOB_APPLICATION_UPDATE",
  "SYSTEM_PERSONAL",
] as const;
export type WorkerPersonalEventType =
  (typeof WORKER_PERSONAL_EVENT_TYPES)[number];

export const WORKER_NOTIF_CHANNELS = {
  PROMO: "vlmb_promo",
  PERSONAL: "vlmb_personal",
} as const;

export type WorkerNotifErrorCode =
  | "NOT_FOUND"
  | "UNAUTHENTICATED"
  | "ACTOR_DISABLED"
  | "ACTOR_NOT_AVAILABLE"
  | "WORKER_FORBIDDEN"
  | "WORKER_NOTIF_FORBIDDEN"
  | "CSRF_REJECTED"
  | "CLIENT_AUTHORITY_FIELD_FORBIDDEN"
  | "INVALID_JSON"
  | "PAYLOAD_TOO_LARGE"
  | "RATE_LIMITED"
  | "WORKER_NOTIF_INVALID_INPUT"
  | "WORKER_NOTIF_INVALID_DEEP_LINK"
  | "WORKER_NOTIF_INVALID_IDEMPOTENCY"
  | "WORKER_NOTIF_NOT_FOUND"
  | "WORKER_NOTIF_VERSION_CONFLICT"
  | "WORKER_NOTIF_STATE_CONFLICT"
  | "WORKER_NOTIF_NO_TEST_DEVICE"
  | "WORKER_NOTIF_UNAVAILABLE";

export type WorkerNotifTargetAudience = {
  segment: WorkerNotifAudienceSegment;
  province_ids?: string[];
  project_ids?: string[];
};

export type WorkerAppPushDeviceDto = {
  device_registration_id: string;
  platform: WorkerNotifPlatform;
  device_id: string;
  apns_environment: WorkerNotifApnsEnv;
  app_bundle_id: string | null;
  app_version: string | null;
  is_logged_in: boolean;
  preferred_province_id: string | null;
  last_project_id: string | null;
  opt_in_promo: boolean;
  opt_in_personal: boolean;
  active: boolean;
  last_seen_at: string;
  updated_at: string;
};

export type PublicNotificationFeedItem = {
  campaign_id: string;
  title: string;
  body: string;
  category: WorkerNotifCategory;
  image_url: string | null;
  cta_label: string | null;
  deep_link_path: string;
  linked_post_id: string | null;
  sent_at: string;
  expires_at: string | null;
};

export type PublicNotificationFeedResponse = {
  items: PublicNotificationFeedItem[];
  total: number;
  limit: number;
  offset: number;
};

export type WorkerPersonalNotificationItem = {
  notification_id: string;
  event_type: WorkerPersonalEventType;
  title: string;
  body: string;
  deep_link_path: string;
  metadata: Record<string, unknown>;
  read_at: string | null;
  is_read: boolean;
  created_at: string;
};

export type WorkerInboxResponse = {
  items: WorkerPersonalNotificationItem[];
  unread_count: number;
  total: number;
  limit: number;
  offset: number;
};

export type WorkerNotificationCampaignDto = {
  campaign_id: string;
  title: string;
  body: string;
  category: WorkerNotifCategory;
  image_url: string | null;
  cta_label: string | null;
  deep_link_path: string;
  linked_post_id: string | null;
  linked_post_customer_name: string | null;
  linked_post_slug: string | null;
  target_audience: WorkerNotifTargetAudience;
  status: WorkerNotifCampaignStatus;
  scheduled_at: string | null;
  sent_at: string | null;
  expires_at: string | null;
  target_count: number;
  sent_count: number;
  failed_count: number;
  open_count: number;
  apply_count: number;
  ctr_percent: number;
  idempotency_key: string;
  created_by_app_user_id: string;
  created_by_display_name: string | null;
  last_error: string | null;
  version: number;
  created_at: string;
  updated_at: string;
};

export type WorkerNotificationCampaignSummary = {
  total_campaigns: number;
  sent_campaigns: number;
  scheduled_campaigns: number;
  draft_campaigns: number;
  total_sent_deliveries: number;
  total_opens: number;
  total_applies: number;
};

export type AudienceEstimateDto = {
  total_devices: number;
  android_count: number;
  ios_count: number;
  capped_today_count: number;
  eligible_count: number;
  eligible_android_count: number;
  eligible_ios_count: number;
};

export type HotJobPickerItemDto = {
  brief_id: string;
  project_id: string;
  customer_name: string;
  manufacturing_industry: string | null;
  job_description: string;
  province_id: string;
  province_code: string;
  province_name: string;
  industrial_park_name: string;
  public_slug: string;
  deep_link_path: string;
  cover_image_url: string | null;
  average_income_min_vnd: number | null;
  average_income_max_vnd: number | null;
  base_salary_vnd: number | null;
  attendance_bonus_vnd: number | null;
  other_benefits: string | null;
  expected_headcount: number | null;
};

export type WorkerNotifFilterOptionsDto = {
  provinces: Array<{
    province_id: string;
    code: string;
    display_name: string;
  }>;
  projects: Array<{
    project_id: string;
    display_name: string;
  }>;
};

export type UpsertWorkerPushDeviceInput = {
  platform: WorkerNotifPlatform;
  device_id: string;
  push_token: string;
  apns_environment: WorkerNotifApnsEnv;
  app_bundle_id: string | null;
  app_version: string | null;
  preferred_province_id: string | null;
  preferred_province_code: string | null;
  opt_in_promo?: boolean;
  opt_in_personal?: boolean;
};

export type DeleteWorkerPushDeviceInput = {
  platform: WorkerNotifPlatform;
  device_id: string;
  keep_guest: boolean;
};

export type CreateCampaignInput = {
  title: string;
  body: string;
  category: WorkerNotifCategory;
  image_url: string | null;
  cta_label: string | null;
  deep_link_path: string;
  linked_post_id: string | null;
  target_audience: WorkerNotifTargetAudience;
  scheduled_at: string | null;
  expires_at: string | null;
  idempotency_key: string;
};

export type UpdateCampaignInput = {
  expected_version: number;
  title?: string;
  body?: string;
  category?: WorkerNotifCategory;
  image_url?: string | null;
  cta_label?: string | null;
  deep_link_path?: string;
  linked_post_id?: string | null;
  target_audience?: WorkerNotifTargetAudience;
  scheduled_at?: string | null;
  expires_at?: string | null;
};

export type ParseResult<T> =
  | { ok: true; value: T }
  | { ok: false; code: WorkerNotifErrorCode };

const CONTROL_CHAR_RE = /[\x00-\x1F\x7F]/;
const BODY_CONTROL_CHAR_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/;
const WHITESPACE_OR_CONTROL_RE = /[\s\x00-\x1F\x7F]/;
const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9._:-]{8,128}$/;
const PROVINCE_CODE_RE = /^[A-Z0-9_-]{1,32}$/;
const PROJECT_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;

const STATIC_DEEP_LINK_ALLOWLIST = new Set([
  "/viec-lam",
  "/worker/payroll",
  "/worker/payroll?tab=check",
  "/worker/payroll?tab=payslips",
  "/worker/salary-advances",
  "/worker/complaints",
  "/worker/referrals",
  "/worker/notifications",
]);

const JOB_SLUG_DEEP_LINK_RE = /^\/viec-lam\/[a-z0-9][a-z0-9-]{0,119}$/;
const COMPLAINT_DETAIL_DEEP_LINK_RE =
  /^\/worker\/complaints\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Strict server-side allowlist matching V2 Plan Section A3.
 */
export function isValidWorkerDeepLinkPath(raw: unknown): raw is string {
  if (typeof raw !== "string") return false;
  const trimmed = raw.trim();
  if (trimmed !== raw || trimmed.length === 0 || trimmed.length > 240) return false;
  if (WHITESPACE_OR_CONTROL_RE.test(trimmed)) return false;
  if (STATIC_DEEP_LINK_ALLOWLIST.has(trimmed)) return true;
  if (JOB_SLUG_DEEP_LINK_RE.test(trimmed)) return true;
  if (COMPLAINT_DETAIL_DEEP_LINK_RE.test(trimmed)) return true;
  return false;
}

/**
 * Checks whether a timestamp falls inside Vietnam quiet hours (21:30 - 07:30 GMT+7).
 * Applies ONLY to promotional campaigns; personal auto-push is NEVER delayed.
 */
export function isVietnamQuietHours(nowMs: number = Date.now()): boolean {
  const vnOffsetMs = 7 * 60 * 60 * 1000;
  const vnDate = new Date(nowMs + vnOffsetMs);
  const minutesOfDay = vnDate.getUTCHours() * 60 + vnDate.getUTCMinutes();
  // Quiet window: [21:30, 24:00) OR [00:00, 07:30)
  return minutesOfDay >= 21 * 60 + 30 || minutesOfDay < 7 * 60 + 30;
}

/**
 * Computes the next 07:30 GMT+7 ISO timestamp if inside quiet hours, else returns nowMs ISO.
 */
export function nextVietnamPromoSendTimeIso(nowMs: number = Date.now()): string {
  if (!isVietnamQuietHours(nowMs)) {
    return new Date(nowMs).toISOString();
  }
  const vnOffsetMs = 7 * 60 * 60 * 1000;
  const vnDate = new Date(nowMs + vnOffsetMs);
  const minutesOfDay = vnDate.getUTCHours() * 60 + vnDate.getUTCMinutes();
  const targetVnDay = new Date(
    Date.UTC(
      vnDate.getUTCFullYear(),
      vnDate.getUTCMonth(),
      vnDate.getUTCDate() + (minutesOfDay >= 21 * 60 + 30 ? 1 : 0),
      7,
      30,
      0,
      0,
    ),
  );
  return new Date(targetVnDay.getTime() - vnOffsetMs).toISOString();
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function parsePlatform(raw: unknown): WorkerNotifPlatform | null {
  if (typeof raw !== "string") return null;
  const norm = raw.trim().toLowerCase();
  return norm === "android_fcm" || norm === "ios_apns" ? norm : null;
}

function parseDeviceId(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (trimmed.length < 8 || trimmed.length > 128 || CONTROL_CHAR_RE.test(trimmed)) {
    return null;
  }
  return trimmed;
}

function parsePushToken(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (
    trimmed.length < 32 ||
    trimmed.length > 512 ||
    WHITESPACE_OR_CONTROL_RE.test(trimmed)
  ) {
    return null;
  }
  return trimmed;
}

function parseApnsEnv(raw: unknown): WorkerNotifApnsEnv | null {
  if (raw === undefined || raw === null || raw === "") return "production";
  if (typeof raw !== "string") return null;
  const norm = raw.trim().toLowerCase();
  return norm === "production" || norm === "sandbox" ? norm : null;
}

function parseOptionalBoundedText(
  raw: unknown,
  maxLen: number,
): { ok: true; value: string | null } | { ok: false } {
  if (raw === undefined || raw === null) return { ok: true, value: null };
  if (typeof raw !== "string") return { ok: false };
  const trimmed = raw.trim();
  if (trimmed === "") return { ok: true, value: null };
  if (trimmed.length > maxLen || CONTROL_CHAR_RE.test(trimmed)) return { ok: false };
  return { ok: true, value: trimmed };
}

function parseOptionalImageUrl(
  raw: unknown,
): { ok: true; value: string | null } | { ok: false } {
  if (raw === undefined || raw === null) return { ok: true, value: null };
  if (typeof raw !== "string") return { ok: false };
  const trimmed = raw.trim();
  if (trimmed === "") return { ok: true, value: null };
  if (
    trimmed.length > 1000 ||
    WHITESPACE_OR_CONTROL_RE.test(trimmed) ||
    !/^(?:https?:\/\/|\/)/.test(trimmed)
  ) {
    return { ok: false };
  }
  return { ok: true, value: trimmed };
}

function parseOptionalIsoDate(
  raw: unknown,
): { ok: true; value: string | null } | { ok: false } {
  if (raw === undefined || raw === null || raw === "") return { ok: true, value: null };
  if (typeof raw !== "string") return { ok: false };
  const trimmed = raw.trim();
  const parsed = Date.parse(trimmed);
  if (Number.isNaN(parsed)) return { ok: false };
  return { ok: true, value: new Date(parsed).toISOString() };
}

export function parseTargetAudience(
  raw: unknown,
): ParseResult<WorkerNotifTargetAudience> {
  if (raw === undefined || raw === null) {
    return { ok: true, value: { segment: "ALL" } };
  }
  if (!isPlainObject(raw)) {
    return { ok: false, code: "WORKER_NOTIF_INVALID_INPUT" };
  }
  const segRaw =
    typeof raw.segment === "string" ? raw.segment.trim().toUpperCase() : "ALL";
  if (
    !WORKER_NOTIF_AUDIENCE_SEGMENTS.includes(segRaw as WorkerNotifAudienceSegment)
  ) {
    return { ok: false, code: "WORKER_NOTIF_INVALID_INPUT" };
  }

  let provinceIds: string[] | undefined;
  if (raw.province_ids !== undefined && raw.province_ids !== null) {
    if (!Array.isArray(raw.province_ids) || raw.province_ids.length > 100) {
      return { ok: false, code: "WORKER_NOTIF_INVALID_INPUT" };
    }
    provinceIds = [];
    for (const item of raw.province_ids) {
      if (typeof item !== "string" || !isUuid(item.trim())) {
        return { ok: false, code: "WORKER_NOTIF_INVALID_INPUT" };
      }
      provinceIds.push(item.trim().toLowerCase());
    }
  }

  let projectIds: string[] | undefined;
  if (raw.project_ids !== undefined && raw.project_ids !== null) {
    if (!Array.isArray(raw.project_ids) || raw.project_ids.length > 100) {
      return { ok: false, code: "WORKER_NOTIF_INVALID_INPUT" };
    }
    projectIds = [];
    for (const item of raw.project_ids) {
      if (typeof item !== "string" || !PROJECT_ID_RE.test(item.trim())) {
        return { ok: false, code: "WORKER_NOTIF_INVALID_INPUT" };
      }
      projectIds.push(item.trim());
    }
  }

  return {
    ok: true,
    value: {
      segment: segRaw as WorkerNotifAudienceSegment,
      ...(provinceIds && provinceIds.length > 0 ? { province_ids: provinceIds } : {}),
      ...(projectIds && projectIds.length > 0 ? { project_ids: projectIds } : {}),
    },
  };
}

const UPSERT_DEVICE_KEYS = new Set([
  "platform",
  "device_id",
  "push_token",
  "apns_environment",
  "app_bundle_id",
  "app_version",
  "preferred_province_id",
  "preferred_province_code",
  "opt_in_promo",
  "opt_in_personal",
]);

export function parseUpsertWorkerPushDeviceBody(
  body: unknown,
): ParseResult<UpsertWorkerPushDeviceInput> {
  if (!isPlainObject(body)) {
    return { ok: false, code: "WORKER_NOTIF_INVALID_INPUT" };
  }
  for (const key of Object.keys(body)) {
    if (!UPSERT_DEVICE_KEYS.has(key)) {
      return { ok: false, code: "WORKER_NOTIF_INVALID_INPUT" };
    }
  }

  const platform = parsePlatform(body.platform);
  const deviceId = parseDeviceId(body.device_id);
  const pushToken = parsePushToken(body.push_token);
  const apnsEnv = parseApnsEnv(body.apns_environment);
  const bundleId = parseOptionalBoundedText(body.app_bundle_id, 200);
  const appVersion = parseOptionalBoundedText(body.app_version, 64);

  if (!platform || !deviceId || !pushToken || !apnsEnv || !bundleId.ok || !appVersion.ok) {
    return { ok: false, code: "WORKER_NOTIF_INVALID_INPUT" };
  }

  let preferredProvinceId: string | null = null;
  if (body.preferred_province_id !== undefined && body.preferred_province_id !== null && body.preferred_province_id !== "") {
    if (typeof body.preferred_province_id !== "string" || !isUuid(body.preferred_province_id.trim())) {
      return { ok: false, code: "WORKER_NOTIF_INVALID_INPUT" };
    }
    preferredProvinceId = body.preferred_province_id.trim().toLowerCase();
  }

  let preferredProvinceCode: string | null = null;
  if (body.preferred_province_code !== undefined && body.preferred_province_code !== null && body.preferred_province_code !== "") {
    if (typeof body.preferred_province_code !== "string") {
      return { ok: false, code: "WORKER_NOTIF_INVALID_INPUT" };
    }
    const normCode = body.preferred_province_code.trim().toUpperCase();
    if (!PROVINCE_CODE_RE.test(normCode)) {
      return { ok: false, code: "WORKER_NOTIF_INVALID_INPUT" };
    }
    preferredProvinceCode = normCode;
  }

  if (body.opt_in_promo !== undefined && typeof body.opt_in_promo !== "boolean") {
    return { ok: false, code: "WORKER_NOTIF_INVALID_INPUT" };
  }
  if (body.opt_in_personal !== undefined && typeof body.opt_in_personal !== "boolean") {
    return { ok: false, code: "WORKER_NOTIF_INVALID_INPUT" };
  }

  return {
    ok: true,
    value: {
      platform,
      device_id: deviceId,
      push_token: pushToken,
      apns_environment: apnsEnv,
      app_bundle_id: bundleId.value,
      app_version: appVersion.value,
      preferred_province_id: preferredProvinceId,
      preferred_province_code: preferredProvinceCode,
      ...(typeof body.opt_in_promo === "boolean" ? { opt_in_promo: body.opt_in_promo } : {}),
      ...(typeof body.opt_in_personal === "boolean" ? { opt_in_personal: body.opt_in_personal } : {}),
    },
  };
}

export function parseDeleteWorkerPushDeviceRequest(
  body: unknown,
  searchParams: URLSearchParams,
): ParseResult<DeleteWorkerPushDeviceInput> {
  let rawPlatform: unknown;
  let rawDeviceId: unknown;
  let rawKeepGuest: unknown;

  if (body !== undefined) {
    if (!isPlainObject(body)) {
      return { ok: false, code: "WORKER_NOTIF_INVALID_INPUT" };
    }
    rawPlatform = body.platform;
    rawDeviceId = body.device_id;
    rawKeepGuest = body.keep_guest;
  } else {
    rawPlatform = searchParams.get("platform");
    rawDeviceId = searchParams.get("device_id");
    rawKeepGuest = searchParams.get("keep_guest");
  }

  const platform = parsePlatform(rawPlatform);
  const deviceId = parseDeviceId(rawDeviceId);
  if (!platform || !deviceId) {
    return { ok: false, code: "WORKER_NOTIF_INVALID_INPUT" };
  }

  let keepGuest = true;
  if (typeof rawKeepGuest === "boolean") {
    keepGuest = rawKeepGuest;
  } else if (typeof rawKeepGuest === "string") {
    keepGuest = rawKeepGuest.trim().toLowerCase() !== "false";
  }

  return {
    ok: true,
    value: { platform, device_id: deviceId, keep_guest: keepGuest },
  };
}

export function parseTrackOpenBody(body: unknown): ParseResult<{ device_id: string }> {
  if (!isPlainObject(body)) {
    return { ok: false, code: "WORKER_NOTIF_INVALID_INPUT" };
  }
  const deviceId = parseDeviceId(body.device_id);
  if (!deviceId) {
    return { ok: false, code: "WORKER_NOTIF_INVALID_INPUT" };
  }
  return { ok: true, value: { device_id: deviceId } };
}

export function parseCreateCampaignBody(
  body: unknown,
  headerIdempotencyKey?: string | null,
): ParseResult<CreateCampaignInput> {
  if (!isPlainObject(body)) {
    return { ok: false, code: "WORKER_NOTIF_INVALID_INPUT" };
  }

  const title = typeof body.title === "string" ? body.title.trim() : "";
  const bodyText = typeof body.body === "string" ? body.body.trim() : "";
  const categoryRaw =
    typeof body.category === "string" ? body.category.trim().toUpperCase() : "HOT_JOB";
  const deepLink =
    typeof body.deep_link_path === "string" ? body.deep_link_path.trim() : "/viec-lam";

  if (
    title.length < 2 ||
    title.length > 120 ||
    CONTROL_CHAR_RE.test(title) ||
    bodyText.length < 2 ||
    bodyText.length > 500 ||
    BODY_CONTROL_CHAR_RE.test(bodyText)
  ) {
    return { ok: false, code: "WORKER_NOTIF_INVALID_INPUT" };
  }

  if (!WORKER_NOTIF_CATEGORIES.includes(categoryRaw as WorkerNotifCategory)) {
    return { ok: false, code: "WORKER_NOTIF_INVALID_INPUT" };
  }

  if (!isValidWorkerDeepLinkPath(deepLink)) {
    return { ok: false, code: "WORKER_NOTIF_INVALID_DEEP_LINK" };
  }

  const imageUrl = parseOptionalImageUrl(body.image_url);
  const ctaLabel = parseOptionalBoundedText(body.cta_label, 60);
  const scheduledAt = parseOptionalIsoDate(body.scheduled_at);
  const expiresAt = parseOptionalIsoDate(body.expires_at);
  const audience = parseTargetAudience(body.target_audience);

  if (!imageUrl.ok || !ctaLabel.ok || !scheduledAt.ok || !expiresAt.ok || !audience.ok) {
    return { ok: false, code: "WORKER_NOTIF_INVALID_INPUT" };
  }

  let linkedPostId: string | null = null;
  if (body.linked_post_id !== undefined && body.linked_post_id !== null && body.linked_post_id !== "") {
    if (typeof body.linked_post_id !== "string" || !isUuid(body.linked_post_id.trim())) {
      return { ok: false, code: "WORKER_NOTIF_INVALID_INPUT" };
    }
    linkedPostId = body.linked_post_id.trim().toLowerCase();
  }

  const rawBodyIdem = typeof body.idempotency_key === "string" ? body.idempotency_key.trim() : "";
  const rawHdrIdem = typeof headerIdempotencyKey === "string" ? headerIdempotencyKey.trim() : "";
  if (rawHdrIdem && rawBodyIdem && rawHdrIdem !== rawBodyIdem) {
    return { ok: false, code: "WORKER_NOTIF_INVALID_IDEMPOTENCY" };
  }
  const idempotencyKey = rawHdrIdem || rawBodyIdem;
  if (!IDEMPOTENCY_KEY_RE.test(idempotencyKey)) {
    return { ok: false, code: "WORKER_NOTIF_INVALID_IDEMPOTENCY" };
  }

  return {
    ok: true,
    value: {
      title,
      body: bodyText,
      category: categoryRaw as WorkerNotifCategory,
      image_url: imageUrl.value,
      cta_label: ctaLabel.value,
      deep_link_path: deepLink,
      linked_post_id: linkedPostId,
      target_audience: audience.value,
      scheduled_at: scheduledAt.value,
      expires_at: expiresAt.value,
      idempotency_key: idempotencyKey,
    },
  };
}

export function parseUpdateCampaignBody(
  body: unknown,
): ParseResult<UpdateCampaignInput> {
  if (!isPlainObject(body)) {
    return { ok: false, code: "WORKER_NOTIF_INVALID_INPUT" };
  }
  const expectedVersion = body.expected_version;
  if (
    typeof expectedVersion !== "number" ||
    !Number.isInteger(expectedVersion) ||
    expectedVersion < 1
  ) {
    return { ok: false, code: "WORKER_NOTIF_INVALID_INPUT" };
  }

  const result: UpdateCampaignInput = { expected_version: expectedVersion };

  if (body.title !== undefined) {
    if (
      typeof body.title !== "string" ||
      body.title.trim().length < 2 ||
      body.title.trim().length > 120 ||
      CONTROL_CHAR_RE.test(body.title.trim())
    ) {
      return { ok: false, code: "WORKER_NOTIF_INVALID_INPUT" };
    }
    result.title = body.title.trim();
  }

  if (body.body !== undefined) {
    if (
      typeof body.body !== "string" ||
      body.body.trim().length < 2 ||
      body.body.trim().length > 500 ||
      BODY_CONTROL_CHAR_RE.test(body.body.trim())
    ) {
      return { ok: false, code: "WORKER_NOTIF_INVALID_INPUT" };
    }
    result.body = body.body.trim();
  }

  if (body.category !== undefined) {
    const cat = typeof body.category === "string" ? body.category.trim().toUpperCase() : "";
    if (!WORKER_NOTIF_CATEGORIES.includes(cat as WorkerNotifCategory)) {
      return { ok: false, code: "WORKER_NOTIF_INVALID_INPUT" };
    }
    result.category = cat as WorkerNotifCategory;
  }

  if (body.deep_link_path !== undefined) {
    const dl = typeof body.deep_link_path === "string" ? body.deep_link_path.trim() : "";
    if (!isValidWorkerDeepLinkPath(dl)) {
      return { ok: false, code: "WORKER_NOTIF_INVALID_DEEP_LINK" };
    }
    result.deep_link_path = dl;
  }

  if (body.image_url !== undefined) {
    const img = parseOptionalImageUrl(body.image_url);
    if (!img.ok) return { ok: false, code: "WORKER_NOTIF_INVALID_INPUT" };
    result.image_url = img.value;
  }

  if (body.cta_label !== undefined) {
    const cta = parseOptionalBoundedText(body.cta_label, 60);
    if (!cta.ok) return { ok: false, code: "WORKER_NOTIF_INVALID_INPUT" };
    result.cta_label = cta.value;
  }

  if (body.linked_post_id !== undefined) {
    if (body.linked_post_id === null || body.linked_post_id === "") {
      result.linked_post_id = null;
    } else if (typeof body.linked_post_id === "string" && isUuid(body.linked_post_id.trim())) {
      result.linked_post_id = body.linked_post_id.trim().toLowerCase();
    } else {
      return { ok: false, code: "WORKER_NOTIF_INVALID_INPUT" };
    }
  }

  if (body.target_audience !== undefined) {
    const aud = parseTargetAudience(body.target_audience);
    if (!aud.ok) return { ok: false, code: aud.code };
    result.target_audience = aud.value;
  }

  if (body.scheduled_at !== undefined) {
    const sched = parseOptionalIsoDate(body.scheduled_at);
    if (!sched.ok) return { ok: false, code: "WORKER_NOTIF_INVALID_INPUT" };
    result.scheduled_at = sched.value;
  }

  if (body.expires_at !== undefined) {
    const exp = parseOptionalIsoDate(body.expires_at);
    if (!exp.ok) return { ok: false, code: "WORKER_NOTIF_INVALID_INPUT" };
    result.expires_at = exp.value;
  }

  return { ok: true, value: result };
}

export function parsePublishCampaignBody(
  body: unknown,
): ParseResult<{ expected_version: number; scheduled_at: string | null; bypass_quiet_hours: boolean }> {
  if (!isPlainObject(body)) {
    return { ok: false, code: "WORKER_NOTIF_INVALID_INPUT" };
  }
  const expectedVersion = body.expected_version;
  if (
    typeof expectedVersion !== "number" ||
    !Number.isInteger(expectedVersion) ||
    expectedVersion < 1
  ) {
    return { ok: false, code: "WORKER_NOTIF_INVALID_INPUT" };
  }
  const sched = parseOptionalIsoDate(body.scheduled_at);
  if (!sched.ok) {
    return { ok: false, code: "WORKER_NOTIF_INVALID_INPUT" };
  }
  const bypassQuietHours = body.bypass_quiet_hours === true;
  return {
    ok: true,
    value: {
      expected_version: expectedVersion,
      scheduled_at: sched.value,
      bypass_quiet_hours: bypassQuietHours,
    },
  };
}

export function parseCancelCampaignBody(
  body: unknown,
): ParseResult<{ expected_version: number }> {
  if (!isPlainObject(body)) {
    return { ok: false, code: "WORKER_NOTIF_INVALID_INPUT" };
  }
  const expectedVersion = body.expected_version;
  if (
    typeof expectedVersion !== "number" ||
    !Number.isInteger(expectedVersion) ||
    expectedVersion < 1
  ) {
    return { ok: false, code: "WORKER_NOTIF_INVALID_INPUT" };
  }
  return { ok: true, value: { expected_version: expectedVersion } };
}

export function parseTestSendBody(
  body: unknown,
): ParseResult<{ device_id: string | null; push_token: string | null; platform: WorkerNotifPlatform | null; apns_environment: WorkerNotifApnsEnv }> {
  if (body === undefined || body === null) {
    return {
      ok: true,
      value: { device_id: null, push_token: null, platform: null, apns_environment: "production" },
    };
  }
  if (!isPlainObject(body)) {
    return { ok: false, code: "WORKER_NOTIF_INVALID_INPUT" };
  }
  const deviceId =
    body.device_id !== undefined && body.device_id !== null && body.device_id !== ""
      ? parseDeviceId(body.device_id)
      : null;
  if (body.device_id !== undefined && body.device_id !== null && body.device_id !== "" && !deviceId) {
    return { ok: false, code: "WORKER_NOTIF_INVALID_INPUT" };
  }
  const pushToken =
    body.push_token !== undefined && body.push_token !== null && body.push_token !== ""
      ? parsePushToken(body.push_token)
      : null;
  if (body.push_token !== undefined && body.push_token !== null && body.push_token !== "" && !pushToken) {
    return { ok: false, code: "WORKER_NOTIF_INVALID_INPUT" };
  }
  const platform =
    body.platform !== undefined && body.platform !== null && body.platform !== ""
      ? parsePlatform(body.platform)
      : null;
  if (body.platform !== undefined && body.platform !== null && body.platform !== "" && !platform) {
    return { ok: false, code: "WORKER_NOTIF_INVALID_INPUT" };
  }
  const apnsEnv = parseApnsEnv(body.apns_environment);
  if (!apnsEnv) {
    return { ok: false, code: "WORKER_NOTIF_INVALID_INPUT" };
  }
  return {
    ok: true,
    value: {
      device_id: deviceId,
      push_token: pushToken,
      platform,
      apns_environment: apnsEnv,
    },
  };
}

export function workerNotifHttpStatusForError(code: WorkerNotifErrorCode): number {
  switch (code) {
    case "NOT_FOUND":
    case "WORKER_NOTIF_NOT_FOUND":
      return 404;
    case "UNAUTHENTICATED":
      return 401;
    case "ACTOR_DISABLED":
    case "ACTOR_NOT_AVAILABLE":
    case "WORKER_FORBIDDEN":
    case "WORKER_NOTIF_FORBIDDEN":
    case "CSRF_REJECTED":
      return 403;
    case "PAYLOAD_TOO_LARGE":
      return 413;
    case "RATE_LIMITED":
      return 429;
    case "WORKER_NOTIF_VERSION_CONFLICT":
    case "WORKER_NOTIF_STATE_CONFLICT":
      return 409;
    case "CLIENT_AUTHORITY_FIELD_FORBIDDEN":
    case "INVALID_JSON":
    case "WORKER_NOTIF_INVALID_INPUT":
    case "WORKER_NOTIF_INVALID_DEEP_LINK":
    case "WORKER_NOTIF_INVALID_IDEMPOTENCY":
    case "WORKER_NOTIF_NO_TEST_DEVICE":
      return 400;
    case "WORKER_NOTIF_UNAVAILABLE":
    default:
      return 503;
  }
}
