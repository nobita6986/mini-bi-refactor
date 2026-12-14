import { isRealCalendarDate } from "../analytics/identity/identity-shared.mjs";
import {
  CONTROL_CHAR_PATTERN,
  ISO_UTC_MICROS_PATTERN,
  RECRUITMENT_POST_STATUSES,
  UUID_PATTERN,
  containsForbiddenClientAuthorityKey,
  type RecruitmentPostStatus,
} from "./contract.ts";

export const APPLICATION_READ_STATUSES = ["ALL", "UNREAD", "READ"] as const;
export type ApplicationReadStatus = (typeof APPLICATION_READ_STATUSES)[number];

export const APPLICATION_EXPORT_ROW_LIMIT = 10_000;
export const MAX_APPLICATION_BODY_BYTES = 16 * 1024;
export const DEFAULT_APPLICATION_NOTIFICATION_LIMIT = 10;
export const MAX_APPLICATION_NOTIFICATION_LIMIT = 50;
export const DEFAULT_APPLICATION_PAGE_SIZE = 20;
export const MAX_APPLICATION_PAGE_SIZE = 50;

export const APPLICATION_ERROR_CODES = [
  "NOT_FOUND",
  "UNAUTHENTICATED",
  "ACTOR_NOT_AVAILABLE",
  "CSRF_ORIGIN_DENIED",
  "CLIENT_AUTHORITY_FIELD_FORBIDDEN",
  "INVALID_JSON",
  "REQUEST_BODY_TOO_LARGE",
  "APPLICATION_INPUT_INVALID",
  "APPLICATION_ACCESS_DENIED",
  "APPLICATION_NOT_FOUND",
  "APPLICATION_EXPORT_ROW_LIMIT_EXCEEDED",
  "APPLICATION_UNAVAILABLE",
] as const;

export type ApplicationErrorCode = (typeof APPLICATION_ERROR_CODES)[number];

export function applicationHttpStatusForError(code: ApplicationErrorCode): number {
  switch (code) {
    case "UNAUTHENTICATED":
      return 401;
    case "ACTOR_NOT_AVAILABLE":
    case "CSRF_ORIGIN_DENIED":
    case "APPLICATION_ACCESS_DENIED":
      return 403;
    case "NOT_FOUND":
    case "APPLICATION_NOT_FOUND":
      return 404;
    case "REQUEST_BODY_TOO_LARGE":
      return 413;
    case "APPLICATION_EXPORT_ROW_LIMIT_EXCEEDED":
      return 422;
    case "CLIENT_AUTHORITY_FIELD_FORBIDDEN":
    case "INVALID_JSON":
    case "APPLICATION_INPUT_INVALID":
      return 400;
    case "APPLICATION_UNAVAILABLE":
    default:
      return 503;
  }
}

export type ApplicationParseResult<T> =
  | { ok: true; value: T }
  | { ok: false; code: ApplicationErrorCode };

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype ||
      Object.getPrototypeOf(value) === null)
  );
}

function hasExactKeys(
  record: Record<string, unknown>,
  expectedKeys: readonly string[],
): boolean {
  const keys = Object.keys(record);
  return (
    keys.length === expectedKeys.length &&
    expectedKeys.every((key) =>
      Object.prototype.hasOwnProperty.call(record, key),
    )
  );
}

function readUuid(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return UUID_PATTERN.test(trimmed) ? trimmed.toLowerCase() : null;
}

function readNonEmptyDisplayText(
  value: unknown,
  maxLength = 256,
): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > maxLength ||
    CONTROL_CHAR_PATTERN.test(trimmed)
  ) {
    return null;
  }
  return trimmed;
}

function readIsoTimestamp(value: unknown): string | null {
  if (typeof value !== "string") return null;
  return ISO_UTC_MICROS_PATTERN.test(value) ? value : null;
}

function readPostStatus(value: unknown): RecruitmentPostStatus | null {
  if (typeof value !== "string") return null;
  return (RECRUITMENT_POST_STATUSES as readonly string[]).includes(value)
    ? (value as RecruitmentPostStatus)
    : null;
}

export function parseApplicationUuidParam(
  raw: unknown,
): ApplicationParseResult<string> {
  const uuid = readUuid(raw);
  return uuid
    ? { ok: true, value: uuid }
    : { ok: false, code: "APPLICATION_INPUT_INVALID" };
}

export function parseApplicationNotificationsQuery(
  url: URL,
): ApplicationParseResult<{ limit: number }> {
  const seen = new Set<string>();
  for (const [key] of url.searchParams.entries()) {
    if (containsForbiddenClientAuthorityKey({ [key]: true })) {
      return { ok: false, code: "CLIENT_AUTHORITY_FIELD_FORBIDDEN" };
    }
    if (key !== "limit" || seen.has(key)) {
      return { ok: false, code: "APPLICATION_INPUT_INVALID" };
    }
    seen.add(key);
  }

  const rawLimit = url.searchParams.get("limit");
  if (rawLimit === null || rawLimit.trim() === "") {
    return { ok: true, value: { limit: DEFAULT_APPLICATION_NOTIFICATION_LIMIT } };
  }
  const trimmed = rawLimit.trim();
  if (!/^\d{1,2}$/.test(trimmed)) {
    return { ok: false, code: "APPLICATION_INPUT_INVALID" };
  }
  const parsed = Number(trimmed);
  if (
    !Number.isSafeInteger(parsed) ||
    parsed < 1 ||
    parsed > MAX_APPLICATION_NOTIFICATION_LIMIT
  ) {
    return { ok: false, code: "APPLICATION_INPUT_INVALID" };
  }
  return { ok: true, value: { limit: parsed } };
}

export type ApplicationFilterQuery = {
  brief_id: string | null;
  date_from: string | null;
  date_to: string | null;
  read_status: ApplicationReadStatus;
};

export type ApplicationListQuery = ApplicationFilterQuery & {
  page: number;
  page_size: number;
};

const ALLOWED_LIST_QUERY_KEYS = new Set([
  "brief_id",
  "date_from",
  "date_to",
  "read_status",
  "page",
  "page_size",
]);

export function parseApplicationListQuery(
  url: URL,
): ApplicationParseResult<ApplicationListQuery> {
  const seen = new Set<string>();
  for (const [key] of url.searchParams.entries()) {
    if (containsForbiddenClientAuthorityKey({ [key]: true })) {
      return { ok: false, code: "CLIENT_AUTHORITY_FIELD_FORBIDDEN" };
    }
    if (!ALLOWED_LIST_QUERY_KEYS.has(key) || seen.has(key)) {
      return { ok: false, code: "APPLICATION_INPUT_INVALID" };
    }
    seen.add(key);
  }

  let brief_id: string | null = null;
  const rawBriefId = url.searchParams.get("brief_id");
  if (rawBriefId !== null && rawBriefId.trim() !== "") {
    brief_id = readUuid(rawBriefId);
    if (!brief_id) {
      return { ok: false, code: "APPLICATION_INPUT_INVALID" };
    }
  }

  let date_from: string | null = null;
  const rawDateFrom = url.searchParams.get("date_from");
  if (rawDateFrom !== null && rawDateFrom.trim() !== "") {
    const trimmed = rawDateFrom.trim();
    if (!isRealCalendarDate(trimmed)) {
      return { ok: false, code: "APPLICATION_INPUT_INVALID" };
    }
    date_from = trimmed;
  }

  let date_to: string | null = null;
  const rawDateTo = url.searchParams.get("date_to");
  if (rawDateTo !== null && rawDateTo.trim() !== "") {
    const trimmed = rawDateTo.trim();
    if (!isRealCalendarDate(trimmed)) {
      return { ok: false, code: "APPLICATION_INPUT_INVALID" };
    }
    date_to = trimmed;
  }

  if (date_from !== null && date_to !== null && date_from > date_to) {
    return { ok: false, code: "APPLICATION_INPUT_INVALID" };
  }

  let read_status: ApplicationReadStatus = "ALL";
  const rawReadStatus = url.searchParams.get("read_status");
  if (rawReadStatus !== null && rawReadStatus.trim() !== "") {
    const upper = rawReadStatus.trim().toUpperCase();
    if (!(APPLICATION_READ_STATUSES as readonly string[]).includes(upper)) {
      return { ok: false, code: "APPLICATION_INPUT_INVALID" };
    }
    read_status = upper as ApplicationReadStatus;
  }

  let page = 1;
  const rawPage = url.searchParams.get("page");
  if (rawPage !== null && rawPage.trim() !== "") {
    const trimmed = rawPage.trim();
    if (!/^\d{1,6}$/.test(trimmed)) {
      return { ok: false, code: "APPLICATION_INPUT_INVALID" };
    }
    const parsed = Number(trimmed);
    if (!Number.isSafeInteger(parsed) || parsed < 1) {
      return { ok: false, code: "APPLICATION_INPUT_INVALID" };
    }
    page = parsed;
  }

  let page_size = DEFAULT_APPLICATION_PAGE_SIZE;
  const rawPageSize = url.searchParams.get("page_size");
  if (rawPageSize !== null && rawPageSize.trim() !== "") {
    const trimmed = rawPageSize.trim();
    if (!/^\d{1,2}$/.test(trimmed)) {
      return { ok: false, code: "APPLICATION_INPUT_INVALID" };
    }
    const parsed = Number(trimmed);
    if (
      !Number.isSafeInteger(parsed) ||
      parsed < 1 ||
      parsed > MAX_APPLICATION_PAGE_SIZE
    ) {
      return { ok: false, code: "APPLICATION_INPUT_INVALID" };
    }
    page_size = parsed;
  }

  return {
    ok: true,
    value: {
      brief_id,
      date_from,
      date_to,
      read_status,
      page,
      page_size,
    },
  };
}

const ALLOWED_EXPORT_BODY_KEYS = new Set([
  "brief_id",
  "date_from",
  "date_to",
  "read_status",
]);

export function parseApplicationExportBody(
  raw: unknown,
): ApplicationParseResult<ApplicationFilterQuery> {
  if (!isPlainRecord(raw)) {
    return { ok: false, code: "APPLICATION_INPUT_INVALID" };
  }
  if (containsForbiddenClientAuthorityKey(raw)) {
    return { ok: false, code: "CLIENT_AUTHORITY_FIELD_FORBIDDEN" };
  }
  for (const key of Object.keys(raw)) {
    if (!ALLOWED_EXPORT_BODY_KEYS.has(key)) {
      return { ok: false, code: "APPLICATION_INPUT_INVALID" };
    }
  }

  let brief_id: string | null = null;
  if (raw.brief_id !== undefined && raw.brief_id !== null && raw.brief_id !== "") {
    brief_id = readUuid(raw.brief_id);
    if (!brief_id) {
      return { ok: false, code: "APPLICATION_INPUT_INVALID" };
    }
  }

  let date_from: string | null = null;
  if (raw.date_from !== undefined && raw.date_from !== null && raw.date_from !== "") {
    if (typeof raw.date_from !== "string" || !isRealCalendarDate(raw.date_from.trim())) {
      return { ok: false, code: "APPLICATION_INPUT_INVALID" };
    }
    date_from = raw.date_from.trim();
  }

  let date_to: string | null = null;
  if (raw.date_to !== undefined && raw.date_to !== null && raw.date_to !== "") {
    if (typeof raw.date_to !== "string" || !isRealCalendarDate(raw.date_to.trim())) {
      return { ok: false, code: "APPLICATION_INPUT_INVALID" };
    }
    date_to = raw.date_to.trim();
  }

  if (date_from !== null && date_to !== null && date_from > date_to) {
    return { ok: false, code: "APPLICATION_INPUT_INVALID" };
  }

  let read_status: ApplicationReadStatus = "ALL";
  if (
    raw.read_status !== undefined &&
    raw.read_status !== null &&
    raw.read_status !== ""
  ) {
    if (typeof raw.read_status !== "string") {
      return { ok: false, code: "APPLICATION_INPUT_INVALID" };
    }
    const upper = raw.read_status.trim().toUpperCase();
    if (!(APPLICATION_READ_STATUSES as readonly string[]).includes(upper)) {
      return { ok: false, code: "APPLICATION_INPUT_INVALID" };
    }
    read_status = upper as ApplicationReadStatus;
  }

  return {
    ok: true,
    value: {
      brief_id,
      date_from,
      date_to,
      read_status,
    },
  };
}

export type ApplicationNotificationItem = {
  application_id: string;
  brief_id: string;
  customer_name: string;
  industrial_park_name: string;
  province_name: string;
  post_status: RecruitmentPostStatus;
  submitted_at: string;
  read_at: string | null;
};

export type ApplicationNotificationsResponse = {
  unread_count: number;
  items: ApplicationNotificationItem[];
};

const NOTIFICATION_ITEM_KEYS = [
  "application_id",
  "brief_id",
  "customer_name",
  "industrial_park_name",
  "province_name",
  "post_status",
  "submitted_at",
  "read_at",
] as const;

export function projectApplicationNotifications(
  raw: unknown,
): ApplicationNotificationsResponse | null {
  if (!isPlainRecord(raw) || !hasExactKeys(raw, ["unread_count", "items"])) {
    return null;
  }
  if (
    typeof raw.unread_count !== "number" ||
    !Number.isSafeInteger(raw.unread_count) ||
    raw.unread_count < 0 ||
    !Array.isArray(raw.items)
  ) {
    return null;
  }

  const items: ApplicationNotificationItem[] = [];
  for (const entry of raw.items) {
    if (!isPlainRecord(entry) || !hasExactKeys(entry, NOTIFICATION_ITEM_KEYS)) {
      return null;
    }
    const application_id = readUuid(entry.application_id);
    const brief_id = readUuid(entry.brief_id);
    const customer_name = readNonEmptyDisplayText(entry.customer_name, 256);
    const industrial_park_name = readNonEmptyDisplayText(
      entry.industrial_park_name,
      256,
    );
    const province_name = readNonEmptyDisplayText(entry.province_name, 256);
    const post_status = readPostStatus(entry.post_status);
    const submitted_at = readIsoTimestamp(entry.submitted_at);
    const read_at =
      entry.read_at === null ? null : readIsoTimestamp(entry.read_at);
    if (
      !application_id ||
      !brief_id ||
      !customer_name ||
      !industrial_park_name ||
      !province_name ||
      !post_status ||
      !submitted_at ||
      (entry.read_at !== null && !read_at)
    ) {
      return null;
    }
    items.push({
      application_id,
      brief_id,
      customer_name,
      industrial_park_name,
      province_name,
      post_status,
      submitted_at,
      read_at,
    });
  }

  return {
    unread_count: raw.unread_count,
    items,
  };
}

export type ApplicationListItem = {
  application_id: string;
  brief_id: string;
  customer_name: string;
  industrial_park_name: string;
  province_name: string;
  post_status: RecruitmentPostStatus;
  applicant_name: string | null;
  applicant_phone: string | null;
  submitted_at: string;
  read_at: string | null;
};

export type ApplicationPostOption = {
  brief_id: string;
  customer_name: string;
  industrial_park_name: string;
  province_name: string;
  status: RecruitmentPostStatus;
  application_count: number;
};

export type ApplicationListResponse = {
  items: ApplicationListItem[];
  pagination: {
    page: number;
    page_size: number;
    total_count: number;
    total_pages: number;
  };
  unread_count: number;
  post_options: ApplicationPostOption[];
};

const LIST_ITEM_KEYS = [
  "application_id",
  "brief_id",
  "customer_name",
  "industrial_park_name",
  "province_name",
  "post_status",
  "applicant_name",
  "applicant_phone",
  "submitted_at",
  "read_at",
] as const;

const POST_OPTION_KEYS = [
  "brief_id",
  "customer_name",
  "industrial_park_name",
  "province_name",
  "status",
  "application_count",
] as const;

function projectApplicationListItem(
  entry: unknown,
  requireReadPii: boolean,
): ApplicationListItem | null {
  if (!isPlainRecord(entry) || !hasExactKeys(entry, LIST_ITEM_KEYS)) {
    return null;
  }
  const application_id = readUuid(entry.application_id);
  const brief_id = readUuid(entry.brief_id);
  const customer_name = readNonEmptyDisplayText(entry.customer_name, 256);
  const industrial_park_name = readNonEmptyDisplayText(
    entry.industrial_park_name,
    256,
  );
  const province_name = readNonEmptyDisplayText(entry.province_name, 256);
  const post_status = readPostStatus(entry.post_status);
  const submitted_at = readIsoTimestamp(entry.submitted_at);
  const read_at =
    entry.read_at === null ? null : readIsoTimestamp(entry.read_at);

  if (
    !application_id ||
    !brief_id ||
    !customer_name ||
    !industrial_park_name ||
    !province_name ||
    !post_status ||
    !submitted_at ||
    (entry.read_at !== null && !read_at)
  ) {
    return null;
  }

  let applicant_name: string | null = null;
  let applicant_phone: string | null = null;
  if (read_at === null) {
    // Privacy invariant: unread applications MUST NOT carry applicant PII.
    if (requireReadPii || entry.applicant_name !== null || entry.applicant_phone !== null) {
      return null;
    }
  } else {
    applicant_name = readNonEmptyDisplayText(entry.applicant_name, 120);
    applicant_phone =
      typeof entry.applicant_phone === "string" &&
      /^0[0-9]{9,10}$/.test(entry.applicant_phone)
        ? entry.applicant_phone
        : null;
    if (!applicant_name || !applicant_phone) {
      return null;
    }
  }

  return {
    application_id,
    brief_id,
    customer_name,
    industrial_park_name,
    province_name,
    post_status,
    applicant_name,
    applicant_phone,
    submitted_at,
    read_at,
  };
}

export function projectApplicationList(
  raw: unknown,
): ApplicationListResponse | null {
  if (
    !isPlainRecord(raw) ||
    !hasExactKeys(raw, ["items", "pagination", "unread_count", "post_options"])
  ) {
    return null;
  }

  if (
    !Array.isArray(raw.items) ||
    !Array.isArray(raw.post_options) ||
    typeof raw.unread_count !== "number" ||
    !Number.isSafeInteger(raw.unread_count) ||
    raw.unread_count < 0
  ) {
    return null;
  }

  if (
    !isPlainRecord(raw.pagination) ||
    !hasExactKeys(raw.pagination, ["page", "page_size", "total_count", "total_pages"])
  ) {
    return null;
  }
  const { page, page_size, total_count, total_pages } = raw.pagination;
  if (
    typeof page !== "number" ||
    !Number.isSafeInteger(page) ||
    page < 1 ||
    typeof page_size !== "number" ||
    !Number.isSafeInteger(page_size) ||
    page_size < 1 ||
    page_size > MAX_APPLICATION_PAGE_SIZE ||
    typeof total_count !== "number" ||
    !Number.isSafeInteger(total_count) ||
    total_count < 0 ||
    typeof total_pages !== "number" ||
    !Number.isSafeInteger(total_pages) ||
    total_pages < 0
  ) {
    return null;
  }

  const items: ApplicationListItem[] = [];
  for (const entry of raw.items) {
    const projected = projectApplicationListItem(entry, false);
    if (!projected) return null;
    items.push(projected);
  }

  const post_options: ApplicationPostOption[] = [];
  for (const entry of raw.post_options) {
    if (!isPlainRecord(entry) || !hasExactKeys(entry, POST_OPTION_KEYS)) {
      return null;
    }
    const brief_id = readUuid(entry.brief_id);
    const customer_name = readNonEmptyDisplayText(entry.customer_name, 256);
    const industrial_park_name = readNonEmptyDisplayText(
      entry.industrial_park_name,
      256,
    );
    const province_name = readNonEmptyDisplayText(entry.province_name, 256);
    const status = readPostStatus(entry.status);
    if (
      !brief_id ||
      !customer_name ||
      !industrial_park_name ||
      !province_name ||
      !status ||
      typeof entry.application_count !== "number" ||
      !Number.isSafeInteger(entry.application_count) ||
      entry.application_count < 1
    ) {
      return null;
    }
    post_options.push({
      brief_id,
      customer_name,
      industrial_park_name,
      province_name,
      status,
      application_count: entry.application_count,
    });
  }

  return {
    items,
    pagination: { page, page_size, total_count, total_pages },
    unread_count: raw.unread_count,
    post_options,
  };
}

export type ApplicationOpenResponse = {
  application: ApplicationListItem & {
    applicant_name: string;
    applicant_phone: string;
    read_at: string;
  };
  unread_count: number;
};

export function projectApplicationOpen(
  raw: unknown,
): ApplicationOpenResponse | null {
  if (!isPlainRecord(raw) || !hasExactKeys(raw, ["application", "unread_count"])) {
    return null;
  }
  if (
    typeof raw.unread_count !== "number" ||
    !Number.isSafeInteger(raw.unread_count) ||
    raw.unread_count < 0
  ) {
    return null;
  }
  const application = projectApplicationListItem(raw.application, true);
  if (
    !application ||
    application.applicant_name === null ||
    application.applicant_phone === null ||
    application.read_at === null
  ) {
    return null;
  }
  return {
    application: {
      ...application,
      applicant_name: application.applicant_name,
      applicant_phone: application.applicant_phone,
      read_at: application.read_at,
    },
    unread_count: raw.unread_count,
  };
}

export type ApplicationExportRow = {
  customer_name: string;
  industrial_park_name: string;
  province_name: string;
  post_status: RecruitmentPostStatus;
  applicant_name: string | null;
  applicant_phone: string | null;
  submitted_at: string;
  read_at: string | null;
};

export type ApplicationExportEnvelope =
  | { status: "ok"; rows: ApplicationExportRow[] }
  | { status: "too_many_rows"; limit: number };

const EXPORT_ROW_KEYS = [
  "customer_name",
  "industrial_park_name",
  "province_name",
  "post_status",
  "applicant_name",
  "applicant_phone",
  "submitted_at",
  "read_at",
] as const;

export function projectApplicationExportEnvelope(
  raw: unknown,
): ApplicationExportEnvelope | null {
  if (!isPlainRecord(raw)) return null;
  if (raw.status === "too_many_rows") {
    if (
      !hasExactKeys(raw, ["status", "limit"]) ||
      raw.limit !== APPLICATION_EXPORT_ROW_LIMIT
    ) {
      return null;
    }
    return { status: "too_many_rows", limit: APPLICATION_EXPORT_ROW_LIMIT };
  }
  if (
    raw.status !== "ok" ||
    !hasExactKeys(raw, ["status", "rows"]) ||
    !Array.isArray(raw.rows) ||
    raw.rows.length > APPLICATION_EXPORT_ROW_LIMIT
  ) {
    return null;
  }

  const rows: ApplicationExportRow[] = [];
  for (const entry of raw.rows) {
    if (!isPlainRecord(entry) || !hasExactKeys(entry, EXPORT_ROW_KEYS)) {
      return null;
    }
    const customer_name = readNonEmptyDisplayText(entry.customer_name, 256);
    const industrial_park_name = readNonEmptyDisplayText(
      entry.industrial_park_name,
      256,
    );
    const province_name = readNonEmptyDisplayText(entry.province_name, 256);
    const post_status = readPostStatus(entry.post_status);
    const submitted_at = readIsoTimestamp(entry.submitted_at);
    const read_at =
      entry.read_at === null ? null : readIsoTimestamp(entry.read_at);

    if (
      !customer_name ||
      !industrial_park_name ||
      !province_name ||
      !post_status ||
      !submitted_at ||
      (entry.read_at !== null && !read_at)
    ) {
      return null;
    }

    let applicant_name: string | null = null;
    let applicant_phone: string | null = null;
    if (read_at === null) {
      // SEC-22 privacy invariant (matching list_v1): unread export rows MUST mask applicant PII.
      if (entry.applicant_name !== null || entry.applicant_phone !== null) {
        return null;
      }
    } else {
      applicant_name = readNonEmptyDisplayText(entry.applicant_name, 120);
      applicant_phone =
        typeof entry.applicant_phone === "string" &&
        /^0[0-9]{9,10}$/.test(entry.applicant_phone)
          ? entry.applicant_phone
          : null;
      if (!applicant_name || !applicant_phone) {
        return null;
      }
    }

    rows.push({
      customer_name,
      industrial_park_name,
      province_name,
      post_status,
      applicant_name,
      applicant_phone,
      submitted_at,
      read_at,
    });
  }

  return { status: "ok", rows };
}
