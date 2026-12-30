"use client";

import {
  resolveBrandingIdentity,
  type OrgBrandingIdentity,
} from "@/lib/appearance/contract";
import type { CrmOffboardingOriginKind } from "@/lib/crm/crm-contract";

export type CrmApiResult<T> =
  | { ok: true; data: T }
  | { ok: false; code: string; status: number; message: string };

const CRM_ERROR_MESSAGES: Readonly<Record<string, string>> = {
  UNAUTHENTICATED: "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.",
  ACTOR_NOT_AVAILABLE: "Tài khoản chưa được kích hoạt quyền sử dụng CRM.",
  CSRF_ORIGIN_MISMATCH: "Yêu cầu bị từ chối do khác nguồn gốc (CSRF).",
  CRM_FORBIDDEN: "Bạn không có quyền thao tác trên hồ sơ này.",
  CRM_SELF_CLAIM_DISABLED: "Chính sách hiện tại đang tắt tự nhận việc từ Kho Lead chung.",
  CRM_SELF_RECLAIM_FORBIDDEN:
    "Bạn vừa trả hoặc bị thu hồi hồ sơ này về Kho chung nên không thể tự nhận lại. Vui lòng để nhân viên khác chăm sóc hoặc nhờ Quản lý phân công.",
  CARE_CYCLE_NOT_FOUND: "Không tìm thấy chu kỳ chăm sóc.",
  CONVERSION_NOT_FOUND: "Không tìm thấy bản ghi chuyển đổi.",
  APPOINTMENT_NOT_FOUND: "Không tìm thấy lịch hẹn.",
  PRESET_NOT_FOUND: "Không tìm thấy bộ lọc đã lưu.",
  CAMPAIGN_NOT_FOUND: "Không tìm thấy chiến dịch.",
  TAG_NOT_FOUND: "Không tìm thấy tag.",
  WORKER_NOT_FOUND: "Không tìm thấy hồ sơ người lao động.",
  ENTRY_NOT_FOUND: "Không tìm thấy hồ sơ QLDA.",
  VERSION_CONFLICT:
    "Hồ sơ vừa được cập nhật bởi người khác. Hệ thống đã tải lại dữ liệu mới.",
  IDEMPOTENCY_CONFLICT: "Thao tác bị trùng khóa gửi. Vui lòng thử lại.",
  CAMPAIGN_CODE_CONFLICT: "Mã chiến dịch đã tồn tại.",
  TAG_CODE_CONFLICT: "Mã Tag đã tồn tại.",
  SYSTEM_TAG_CODE_IMMUTABLE: "Không thể thay đổi mã định danh của Tag mặc định hệ thống.",
  CYCLE_ALREADY_CLOSED: "Chu kỳ chăm sóc này đã đóng.",
  CYCLE_MUST_BE_ASSIGNED: "Vui lòng nhận chăm sóc lead trước khi đặt lịch hẹn.",
  CONVERSION_NOT_PENDING_RECONCILE:
    "Ghi công này không còn ở trạng thái Chờ đối soát.",
  HANDOFF_NOT_PENDING: "Yêu cầu bàn giao này đã được xử lý trước đó.",
  MISMATCH_NOT_PENDING: "Kết quả tiếp nhận này đã được xác nhận hoặc đối soát trước đó.",
  DISPUTE_OPEN_CANNOT_ACKNOWLEDGE:
    "Hồ sơ đang có khiếu nại ghi công chờ duyệt nên chưa thể bấm Đồng ý kết quả.",
  ENTRY_ALREADY_CONFIRMED: "Hồ sơ QLDA này đã được xác nhận ghi công trước đó.",
  ENTRY_NOT_ELIGIBLE: "Hồ sơ QLDA không đủ điều kiện (chưa gửi hoặc đã hủy).",
  DISPUTE_NOT_FOUND: "Không tìm thấy yêu cầu khiếu nại ghi công.",
  DISPUTE_ALREADY_OPEN: "Bạn đã có một khiếu nại đang chờ duyệt cho hồ sơ này.",
  DISPUTE_NOT_OPEN: "Khiếu nại này đã được xử lý trước đó.",
  DISPUTE_REQUIRES_STEP4_HANDOFF:
    "Chỉ được khiếu nại ghi công khi hồ sơ đã lên Bước 4 — Chốt nhận việc / Bàn giao dự án.",
  CRM_TARGET_USER_INVALID:
    "Nhân viên phụ trách được chọn không hợp lệ hoặc đang bị vô hiệu hóa.",
  WORKER_CCCD_12_INVALID: "Số CCCD phải gồm đúng 12 chữ số.",
  WORKER_DISPLAY_NAME_INVALID: "Họ tên công nhân không hợp lệ.",
  TARGET_PROJECT_REQUIRED: "Vui lòng chọn dự án bàn giao vào làm trước khi gửi.",
  CONTACT_ALREADY_LINKED_TO_OTHER_WORKER:
    "Khách hàng này đã gắn với một hồ sơ NLĐ khác.",
  WORKER_ALREADY_LINKED_TO_OTHER_CONTACT:
    "Hồ sơ NLĐ này đã gắn với một khách hàng CRM khác.",
  WORKER_IDENTITY_REVIEW_REQUIRED:
    "Hồ sơ CCCD đang cần rà soát trùng lặp định danh trước khi gắn.",
  WORKER_IDENTITY_DUPLICATE_CCCD:
    "CCCD này đang trùng ở nhiều hồ sơ NLĐ, cần rà soát trước.",
  CRM_VALIDATION_ERROR: "Dữ liệu nhập chưa đúng định dạng.",
  INVALID_QUERY: "Tham số lọc không hợp lệ.",
  CRM_UNAVAILABLE: "Dịch vụ CRM tạm thời gián đoạn. Vui lòng thử lại.",
};

export function extractCrmApiErrorCode(json: unknown): string {
  if (json && typeof json === "object") {
    const obj = json as { code?: unknown; error?: unknown };
    if (typeof obj.code === "string" && obj.code.trim().length > 0) {
      return obj.code.trim();
    }
    if (typeof obj.error === "string" && obj.error.trim().length > 0) {
      return obj.error.trim();
    }
    if (obj.error && typeof obj.error === "object") {
      const errCode = (obj.error as { code?: unknown }).code;
      if (typeof errCode === "string" && errCode.trim().length > 0) {
        return errCode.trim();
      }
    }
  }
  return "CRM_UNAVAILABLE";
}

export function crmUiErrorMessage(code: string): string {
  if (!code) return "Có lỗi xảy ra. Vui lòng thử lại.";
  return CRM_ERROR_MESSAGES[code] ?? `Thao tác không thành công (${code}).`;
}

export function newIdempotencyKey(prefix = "crm"): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}_${crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

export function formatHcmDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat("vi-VN", {
    timeZone: "Asia/Ho_Chi_Minh",
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);
}

export function formatHcmDateTimeFull(iso: string | null | undefined): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat("vi-VN", {
    timeZone: "Asia/Ho_Chi_Minh",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);
}

const HCM_ISO_DATE_FORMATTER = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Ho_Chi_Minh",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

function getHcmTodayIso(now: Date = new Date()): string {
  const parts = HCM_ISO_DATE_FORMATTER.formatToParts(now);
  const map: Record<string, string> = {};
  for (const part of parts) map[part.type] = part.value;
  return `${map.year}-${map.month}-${map.day}`;
}

function parseIsoDateUtcMs(iso: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() + 1 !== month ||
    dt.getUTCDate() !== day
  ) {
    return null;
  }
  return dt.getTime();
}

function formatUtcMsToIsoDate(ms: number): string {
  const d = new Date(ms);
  const y = String(d.getUTCFullYear()).padStart(4, "0");
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function shiftIsoDate(iso: string, deltaDays: number): string {
  const ms = parseIsoDateUtcMs(iso);
  if (ms === null) return iso;
  return formatUtcMsToIsoDate(ms + deltaDays * 86_400_000);
}

export type CrmLeadFreshnessTier = "fresh" | "warm" | "aging" | "stale";

export function formatHcmRelativeAge(
  iso: string | null | undefined,
  nowMs: number = Date.now(),
): {
  label: string;
  shortLabel: string;
  tier: CrmLeadFreshnessTier;
  days: number;
} | null {
  if (!iso) return null;
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return null;
  const diffMs = Math.max(0, nowMs - dt.getTime());
  const diffMinutes = Math.floor(diffMs / 60_000);
  const diffHours = Math.floor(diffMs / 3_600_000);

  const isoDay = getHcmTodayIso(dt);
  const todayDay = getHcmTodayIso(new Date(nowMs));
  const isoDayMs = parseIsoDateUtcMs(isoDay);
  const todayDayMs = parseIsoDateUtcMs(todayDay);
  const calendarDays =
    isoDayMs !== null && todayDayMs !== null
      ? Math.max(0, Math.round((todayDayMs - isoDayMs) / 86_400_000))
      : Math.floor(diffMs / 86_400_000);

  if (diffMinutes < 1) {
    return { label: "Vừa xong", shortLabel: "Mới", tier: "fresh", days: 0 };
  }
  if (diffMinutes < 60) {
    return {
      label: `${diffMinutes} phút trước`,
      shortLabel: "Mới",
      tier: "fresh",
      days: 0,
    };
  }
  if (calendarDays === 0 || diffHours < 24) {
    const label = diffHours < 24 ? `${diffHours} giờ trước` : "Hôm nay";
    return {
      label,
      shortLabel: calendarDays === 0 ? "Mới hôm nay" : `${calendarDays} ngày`,
      tier: calendarDays === 0 ? "fresh" : "warm",
      days: calendarDays,
    };
  }
  if (calendarDays <= 3) {
    return {
      label: `${calendarDays} ngày trước`,
      shortLabel: `${calendarDays} ngày`,
      tier: "warm",
      days: calendarDays,
    };
  }
  if (calendarDays <= 14) {
    return {
      label: `${calendarDays} ngày trước`,
      shortLabel: `${calendarDays} ngày`,
      tier: "aging",
      days: calendarDays,
    };
  }
  if (calendarDays >= 60) {
    const months = Math.floor(calendarDays / 30);
    return {
      label: `${months} tháng trước`,
      shortLabel: `Cũ ${calendarDays} ngày`,
      tier: "stale",
      days: calendarDays,
    };
  }
  return {
    label: `${calendarDays} ngày trước`,
    shortLabel: `Cũ ${calendarDays} ngày`,
    tier: "stale",
    days: calendarDays,
  };
}

export const CRM_ANALYTICS_DATE_PRESETS = [
  { key: "TODAY", label: "Hôm nay" },
  { key: "YESTERDAY", label: "Hôm qua" },
  { key: "THIS_WEEK", label: "Tuần này" },
  { key: "LAST_7_DAYS", label: "7 ngày qua" },
  { key: "THIS_MONTH", label: "Tháng này" },
  { key: "LAST_MONTH", label: "Tháng trước" },
  { key: "LAST_30_DAYS", label: "30 ngày qua" },
] as const;

export type CrmAnalyticsDatePresetKey =
  (typeof CRM_ANALYTICS_DATE_PRESETS)[number]["key"];

export function computeCrmAnalyticsDatePreset(
  preset: CrmAnalyticsDatePresetKey,
  todayIso: string = getHcmTodayIso(),
): { date_from: string; date_to: string } {
  const todayMs = parseIsoDateUtcMs(todayIso);
  if (todayMs === null) {
    const fallback = getHcmTodayIso();
    return { date_from: fallback, date_to: fallback };
  }
  const todayDt = new Date(todayMs);
  const year = todayDt.getUTCFullYear();
  const month = todayDt.getUTCMonth(); // 0-based
  const monOffset = (todayDt.getUTCDay() + 6) % 7; // Monday = 0, Sunday = 6

  switch (preset) {
    case "TODAY":
      return { date_from: todayIso, date_to: todayIso };
    case "YESTERDAY": {
      const y = shiftIsoDate(todayIso, -1);
      return { date_from: y, date_to: y };
    }
    case "THIS_WEEK":
      return { date_from: shiftIsoDate(todayIso, -monOffset), date_to: todayIso };
    case "LAST_7_DAYS":
      return { date_from: shiftIsoDate(todayIso, -6), date_to: todayIso };
    case "THIS_MONTH":
      return {
        date_from: formatUtcMsToIsoDate(Date.UTC(year, month, 1)),
        date_to: todayIso,
      };
    case "LAST_MONTH":
      return {
        date_from: formatUtcMsToIsoDate(Date.UTC(year, month - 1, 1)),
        date_to: formatUtcMsToIsoDate(Date.UTC(year, month, 0)),
      };
    case "LAST_30_DAYS":
      return { date_from: shiftIsoDate(todayIso, -29), date_to: todayIso };
  }
}

export function matchCrmAnalyticsDatePreset(
  dateFrom: string,
  dateTo: string,
  todayIso: string = getHcmTodayIso(),
): CrmAnalyticsDatePresetKey | null {
  const from = dateFrom.trim();
  const to = dateTo.trim();
  if (!from || !to) return null;
  for (const preset of CRM_ANALYTICS_DATE_PRESETS) {
    const range = computeCrmAnalyticsDatePreset(preset.key, todayIso);
    if (range.date_from === from && range.date_to === to) {
      return preset.key;
    }
  }
  return null;
}

export function formatHcmDateOnly(iso: string | null | undefined): string {
  if (!iso) return "—";
  const trimmed = iso.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const [y, m, d] = trimmed.split("-");
    return `${d}/${m}/${y}`;
  }
  const date = new Date(trimmed);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat("vi-VN", {
    timeZone: "Asia/Ho_Chi_Minh",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(date);
}

export async function crmApiFetch<T>(
  url: string,
  init?: RequestInit,
): Promise<CrmApiResult<T>> {
  try {
    const response = await fetch(url, {
      credentials: "same-origin",
      cache: "no-store",
      ...init,
    });
    const json = (await response.json().catch(() => null)) as
      | { ok?: boolean; data?: T; code?: unknown; error?: unknown }
      | null;
    if (!response.ok || !json || json.ok !== true || json.data === undefined) {
      const code = extractCrmApiErrorCode(json);
      return {
        ok: false,
        code,
        status: response.status,
        message: crmUiErrorMessage(code),
      };
    }
    return { ok: true, data: json.data };
  } catch {
    return {
      ok: false,
      code: "CRM_UNAVAILABLE",
      status: 0,
      message: crmUiErrorMessage("CRM_UNAVAILABLE"),
    };
  }
}

export function getOffboardingOriginBadge(
  originKind: CrmOffboardingOriginKind | null | undefined,
  partnerName?: string | null,
  opts?: { includeDirect?: boolean; branding?: Partial<OrgBrandingIdentity> | null },
): { label: string; detail: string | null; tone: "warning" | "info" | "neutral" } | null {
  const detail = partnerName?.trim() || null;
  if (originKind === "VENDOR") {
    return { label: "Nguồn Vendor", detail, tone: "warning" };
  }
  if (originKind === "HRP_CTV") {
    return { label: "NLĐ nghỉ · CTV", detail, tone: "info" };
  }
  if (originKind === "HRP_DIRECT" && opts?.includeDirect) {
    return { label: `${resolveBrandingIdentity(opts.branding).shortName} trực tiếp`, detail: null, tone: "neutral" };
  }
  return null;
}

export function formatCrmIntakeStatusVi(
  status: string | null | undefined,
): string {
  const code = status?.trim().toUpperCase();
  switch (code) {
    case "CONFIRMED":
      return "Đã xác nhận tiếp nhận";
    case "PENDING":
      return "Chờ xác nhận đầu vào";
    case "REJECTED":
      return "Từ chối tiếp nhận";
    default:
      return "Chưa xác nhận";
  }
}

export function formatCrmMatchNoteVi(
  note: string | null | undefined,
): string | null {
  const trimmed = note?.trim();
  if (!trimmed) return null;
  switch (trimmed) {
    case "Opened via INTERVIEW appointment":
    case "Opened via JOINING appointment":
      return "Mở bảo hộ theo lịch hẹn phỏng vấn";
    case "Approved via attribution dispute":
      return "Đã duyệt theo khiếu nại ghi công";
    case "Linked directly via Tier 1 worker_id":
      return "Bàn giao trực tiếp theo hồ sơ NLĐ (CCCD 12 số)";
    case "Tier 1 auto-matched by worker_id":
      return "Tự động khớp theo hồ sơ NLĐ và nguồn tuyển";
    case "Tier 2 auto-matched by unique handoff phone":
      return "Tự động khớp theo số điện thoại lịch hẹn phỏng vấn";
    case "Tier 1 matched PENDING intake entry":
      return "Đã khớp đợt làm việc chờ xác nhận đầu vào";
    case "Tier 2 matched PENDING intake entry by unique handoff phone":
      return "Đã khớp số điện thoại với đợt làm việc chờ xác nhận đầu vào";
    case "Shared phone detected; requires manager reconciliation":
      return "Số điện thoại dùng chung nhiều hồ sơ — cần Quản lý đối soát";
    case "Multiple active contacts matched phone; requires manager reconciliation":
      return "Trùng số điện thoại trên nhiều hồ sơ đang mở — cần Quản lý đối soát";
    case "Name + project + appointment matched (different phone); requires manager reconciliation":
      return "Trùng họ tên, dự án và lịch hẹn nhưng khác số điện thoại — cần Quản lý đối soát";
    case "SUPERSEDED_BY_DISPUTE_APPROVAL":
      return "Đã khép lại theo quyết định duyệt khiếu nại ghi công";
    case "AUTO_CLEARED_ENTRY_VOIDED":
      return "Tự động đóng do đợt làm việc đã rút hoặc hủy";
    default:
      if (trimmed.startsWith("Reattributed to claimant via dispute:")) {
        return `Đã chuyển ghi công theo khiếu nại được duyệt:${trimmed.slice("Reattributed to claimant via dispute:".length)}`;
      }
      return trimmed;
  }
}

export type LatestAppointmentBadgeInfo = {
  tone: "completed" | "no_show" | "cancelled";
  prefix: string;
  atIso: string | null;
};

export function formatLatestAppointmentBadge(item: {
  latest_appointment_status?: string | null;
  latest_appointment_at?: string | null;
}): LatestAppointmentBadgeInfo | null {
  const status = item.latest_appointment_status?.trim().toUpperCase();
  const atIso = item.latest_appointment_at?.trim() || null;
  switch (status) {
    case "COMPLETED":
      return { tone: "completed", prefix: "Đã hoàn thành", atIso };
    case "NO_SHOW":
      return { tone: "no_show", prefix: "Không đến hẹn", atIso };
    case "CANCELLED":
      return { tone: "cancelled", prefix: "Đã hủy lịch hẹn", atIso };
    default:
      return null;
  }
}

export function formatCrmEntryTypeLabel(
  entryType: string | null | undefined,
): string | null {
  switch (entryType?.trim().toUpperCase()) {
    case "LEAD_FORM":
      return "Lead Form";
    case "CLICK_TO_MESSENGER":
      return "Click-to-Messenger";
    case "COMMENT":
      return "Bình luận Ads";
    case "ORGANIC_INBOX":
      return "Nhắn tin tự nhiên";
    default:
      return null;
  }
}

export type CrmAdsAttributionSummary = {
  entryTypeLabel: string | null;
  campaignName: string | null;
  adName: string | null;
  pageName: string | null;
  headline: string | null;
};

function readTrimmedString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function formatCrmAdsSummary(input: {
  entryType?: string | null;
  fbCampaignName?: string | null;
  adName?: string | null;
  adId?: string | null;
  pageName?: string | null;
  rawContext?: Record<string, unknown> | null;
}): CrmAdsAttributionSummary | null {
  const raw = input.rawContext ?? null;
  const entryTypeLabel = formatCrmEntryTypeLabel(
    input.entryType ?? readTrimmedString(raw?.entry_type),
  );
  const campaignName =
    readTrimmedString(input.fbCampaignName) ??
    readTrimmedString(raw?.fb_campaign_name);
  const adName =
    readTrimmedString(input.adName) ??
    readTrimmedString(raw?.ad_name) ??
    readTrimmedString(raw?.quang_cao);
  const adId =
    readTrimmedString(input.adId) ??
    readTrimmedString(raw?.ad_id) ??
    readTrimmedString(raw?.quang_cao_id);
  const pageName =
    readTrimmedString(input.pageName) ??
    readTrimmedString(raw?.facebook_page_name) ??
    readTrimmedString(raw?.page_ten);

  const parts: string[] = [];
  if (campaignName) parts.push(campaignName);
  if (
    adName &&
    (!campaignName ||
      !adName.toLowerCase().includes(campaignName.toLowerCase()))
  ) {
    parts.push(adName);
  }
  const headline =
    parts.length > 0
      ? parts.join(" · ")
      : adId
        ? `Quảng cáo #${adId}`
        : null;

  if (!entryTypeLabel && !headline && !pageName) {
    return null;
  }
  return {
    entryTypeLabel,
    campaignName,
    adName,
    pageName,
    headline,
  };
}

export function formatCrmChatSenderVi(
  senderKind: string | null | undefined,
): string {
  switch (senderKind?.trim().toUpperCase()) {
    case "INBOUND_CUSTOMER":
      return "Ứng viên";
    case "OUTBOUND_AGENT":
      return "Chuyên viên tư vấn";
    case "OUTBOUND_BOT":
      return "Trợ lý tự động";
    case "OUTBOUND_ZNS":
      return "Tin nhắn ZNS";
    default:
      return senderKind?.trim() || "Hệ thống";
  }
}

export function crmJsonRequest<T>(
  url: string,
  options: {
    method?: "POST" | "PUT" | "PATCH" | "DELETE";
    body: Record<string, unknown>;
    idempotencyKey?: string;
  },
): Promise<CrmApiResult<T>> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
  };
  if (options.idempotencyKey) {
    headers["idempotency-key"] = options.idempotencyKey;
  }
  return crmApiFetch<T>(url, {
    method: options.method ?? "POST",
    headers,
    body: JSON.stringify(options.body),
  });
}
