import { isUuid } from "../http/direct-entry-api-guard.ts";

export const MAX_PUSH_JSON_BODY_BYTES = 4_096;
export const PUSH_PREVIEW_MAX_LENGTH = 120;

export const PUSH_PLATFORMS = ["android_fcm", "ios_apns"] as const;
export type PushPlatform = (typeof PUSH_PLATFORMS)[number];

export const APNS_ENVIRONMENTS = ["production", "sandbox"] as const;
export type ApnsEnvironment = (typeof APNS_ENVIRONMENTS)[number];

export const CRM_PUSH_EVENT_TYPES = [
  "crm_inbox_message",
  "crm_inbox_assigned",
  "crm_inbox_sync",
] as const;
export type CrmPushEventType = (typeof CRM_PUSH_EVENT_TYPES)[number];

export type PushErrorCode =
  | "NOT_FOUND"
  | "UNAUTHENTICATED"
  | "ACTOR_NOT_AVAILABLE"
  | "FORBIDDEN"
  | "CRM_FORBIDDEN"
  | "DISALLOWED_AUTHORITY_HEADER"
  | "CSRF_ORIGIN_MISMATCH"
  | "INVALID_JSON"
  | "INVALID_QUERY"
  | "PAYLOAD_TOO_LARGE"
  | "PUSH_VALIDATION_ERROR"
  | "CONVERSATION_NOT_FOUND"
  | "PUSH_UNAVAILABLE";

export type PushParseOutcome<T> =
  | { ok: true; data: T }
  | { ok: false; code: PushErrorCode };

export type UpsertPushDeviceInput = {
  platform: PushPlatform;
  device_id: string;
  push_token: string;
  apns_environment: ApnsEnvironment;
  app_bundle_id: string | null;
  app_version: string | null;
};

export type DeletePushDeviceInput = {
  platform: PushPlatform;
  device_id: string;
};

export type MarkConversationReadInput = {
  conversation_id: string;
  read_through_at: string | null;
};

export type PushDeviceUpsertResult = {
  device_registration_id: string;
  platform: PushPlatform;
  device_id: string;
  apns_environment: ApnsEnvironment;
  app_bundle_id: string | null;
  app_version: string | null;
  active: boolean;
  last_seen_at: string;
  updated_at: string;
};

export type PushDeviceDeleteResult = {
  deleted: boolean;
  deleted_count: number;
  platform: PushPlatform;
  device_id: string;
};

export type MarkConversationReadResult = {
  conversation_id: string;
  read_through_at: string;
  unread_count: number;
};

export type ResolvedPushTargetDevice = {
  app_user_id: string;
  platform: PushPlatform;
  device_id: string;
  push_token: string;
  apns_environment: ApnsEnvironment;
  unread_count: number;
  conversation_unread_count: number;
  can_quick_reply: boolean;
};

export type ResolvedPushConversationMeta = {
  conversation_id: string;
  care_cycle_id: string | null;
  channel_kind: "ZALO_OA" | "FACEBOOK_PAGE";
  channel_display_name: string;
  sender_name: string;
  last_message_preview: string | null;
  last_message_at: string;
  queue_state: string | null;
  assigned_app_user_id: string | null;
  needs_human_attention: boolean;
  effective_handover_mode: "BOT_ACTIVE" | "HUMAN_TALKING";
  window_open: boolean;
};

export type ResolvedPushTargetsPayload = {
  found: boolean;
  event_type: CrmPushEventType;
  conversation: ResolvedPushConversationMeta | null;
  targets: ResolvedPushTargetDevice[];
};

const CONTROL_CHAR_RE = /[\x00-\x1F\x7F]/;
const WHITESPACE_OR_CONTROL_RE = /[\s\x00-\x1F\x7F]/;
const ISO_TIMESTAMP_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/;

const UPSERT_ALLOWED_KEYS = new Set([
  "platform",
  "device_id",
  "push_token",
  "apns_environment",
  "app_bundle_id",
  "app_version",
]);

const DELETE_ALLOWED_KEYS = new Set(["platform", "device_id"]);
const READ_ALLOWED_KEYS = new Set(["read_through_at"]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOnlyAllowedKeys(
  record: Record<string, unknown>,
  allowed: ReadonlySet<string>,
): boolean {
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) return false;
  }
  return true;
}

function parsePlatform(raw: unknown): PushPlatform | null {
  if (typeof raw !== "string") return null;
  const normalized = raw.trim().toLowerCase();
  if (normalized === "android_fcm" || normalized === "ios_apns") {
    return normalized;
  }
  return null;
}

function parseDeviceId(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (trimmed.length < 8 || trimmed.length > 128) return null;
  if (CONTROL_CHAR_RE.test(trimmed)) return null;
  return trimmed;
}

function parsePushToken(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (trimmed.length < 32 || trimmed.length > 512) return null;
  if (WHITESPACE_OR_CONTROL_RE.test(trimmed)) return null;
  return trimmed;
}

function parseApnsEnvironment(raw: unknown): ApnsEnvironment | null {
  if (raw === undefined || raw === null || raw === "") return "production";
  if (typeof raw !== "string") return null;
  const normalized = raw.trim().toLowerCase();
  if (normalized === "production" || normalized === "sandbox") {
    return normalized;
  }
  return null;
}

function parseOptionalBoundedString(
  raw: unknown,
  maxLength: number,
): { ok: true; value: string | null } | { ok: false } {
  if (raw === undefined || raw === null) return { ok: true, value: null };
  if (typeof raw !== "string") return { ok: false };
  const trimmed = raw.trim();
  if (trimmed.length === 0) return { ok: true, value: null };
  if (trimmed.length > maxLength || CONTROL_CHAR_RE.test(trimmed)) {
    return { ok: false };
  }
  return { ok: true, value: trimmed };
}

export function parseUpsertPushDeviceBody(
  body: unknown,
): PushParseOutcome<UpsertPushDeviceInput> {
  if (!isPlainObject(body) || !hasOnlyAllowedKeys(body, UPSERT_ALLOWED_KEYS)) {
    return { ok: false, code: "PUSH_VALIDATION_ERROR" };
  }

  const platform = parsePlatform(body.platform);
  const deviceId = parseDeviceId(body.device_id);
  const pushToken = parsePushToken(body.push_token);
  const apnsEnv = parseApnsEnvironment(body.apns_environment);
  const bundleId = parseOptionalBoundedString(body.app_bundle_id, 200);
  const appVersion = parseOptionalBoundedString(body.app_version, 64);

  if (
    !platform ||
    !deviceId ||
    !pushToken ||
    !apnsEnv ||
    !bundleId.ok ||
    !appVersion.ok
  ) {
    return { ok: false, code: "PUSH_VALIDATION_ERROR" };
  }

  return {
    ok: true,
    data: {
      platform,
      device_id: deviceId,
      push_token: pushToken,
      apns_environment: apnsEnv,
      app_bundle_id: bundleId.value,
      app_version: appVersion.value,
    },
  };
}

export function parseDeletePushDeviceRequest(
  body: unknown,
  searchParams: URLSearchParams,
): PushParseOutcome<DeletePushDeviceInput> {
  const queryKeys = Array.from(searchParams.keys());
  for (const key of queryKeys) {
    if (!DELETE_ALLOWED_KEYS.has(key)) {
      return { ok: false, code: "INVALID_QUERY" };
    }
  }

  let rawPlatform: unknown;
  let rawDeviceId: unknown;

  if (body !== undefined) {
    if (queryKeys.length > 0) {
      return { ok: false, code: "INVALID_QUERY" };
    }
    if (!isPlainObject(body) || !hasOnlyAllowedKeys(body, DELETE_ALLOWED_KEYS)) {
      return { ok: false, code: "PUSH_VALIDATION_ERROR" };
    }
    rawPlatform = body.platform;
    rawDeviceId = body.device_id;
  } else {
    rawPlatform = searchParams.get("platform");
    rawDeviceId = searchParams.get("device_id");
  }

  const platform = parsePlatform(rawPlatform);
  const deviceId = parseDeviceId(rawDeviceId);
  if (!platform || !deviceId) {
    return { ok: false, code: "PUSH_VALIDATION_ERROR" };
  }

  return {
    ok: true,
    data: {
      platform,
      device_id: deviceId,
    },
  };
}

export function parseMarkConversationReadRequest(
  conversationId: string,
  body: unknown,
): PushParseOutcome<MarkConversationReadInput> {
  if (!isUuid(conversationId)) {
    return { ok: false, code: "PUSH_VALIDATION_ERROR" };
  }

  if (body === undefined) {
    return {
      ok: true,
      data: {
        conversation_id: conversationId.toLowerCase(),
        read_through_at: null,
      },
    };
  }

  if (!isPlainObject(body) || !hasOnlyAllowedKeys(body, READ_ALLOWED_KEYS)) {
    return { ok: false, code: "PUSH_VALIDATION_ERROR" };
  }

  const rawReadThrough = body.read_through_at;
  if (rawReadThrough === undefined || rawReadThrough === null || rawReadThrough === "") {
    return {
      ok: true,
      data: {
        conversation_id: conversationId.toLowerCase(),
        read_through_at: null,
      },
    };
  }

  if (typeof rawReadThrough !== "string") {
    return { ok: false, code: "PUSH_VALIDATION_ERROR" };
  }
  const trimmed = rawReadThrough.trim();
  if (!ISO_TIMESTAMP_RE.test(trimmed) || Number.isNaN(Date.parse(trimmed))) {
    return { ok: false, code: "PUSH_VALIDATION_ERROR" };
  }

  return {
    ok: true,
    data: {
      conversation_id: conversationId.toLowerCase(),
      read_through_at: new Date(trimmed).toISOString(),
    },
  };
}

/**
 * Scrub phone numbers / CCCD-like 9–12+ digit sequences from push text without mangling
 * salary amounts (e.g. 10.000.000) or timestamps (e.g. 2026-12-15 08:30), bounded <= 120 chars.
 */
export function scrubPushPreview(
  text: string | null | undefined,
  maxLength = PUSH_PREVIEW_MAX_LENGTH,
): string {
  if (typeof text !== "string") return "";
  const limit = Number.isInteger(maxLength) && maxLength > 0 ? maxLength : PUSH_PREVIEW_MAX_LENGTH;
  const cleaned = text
    .replace(/[\x00-\x1F\x7F]+/g, " ")
    // 1. Any contiguous 9+ digit sequence (phones, CCCD-12, CMND-9, bank accounts)
    .replace(/(?<![0-9])[0-9]{9,}(?![0-9])/g, "***")
    // 2. Formatted Vietnamese phone numbers (+84/84/0 + mobile [35789] or landline 2, bounded separators)
    .replace(
      /(?<![0-9])(?:\(\s*\+?84\s*\)|\+?84|\(\s*0\s*\)|0)(?:[\s.\-()]{0,2}[35789](?:[\s.\-()]{0,2}[0-9]){8}|[\s.\-()]{0,2}2(?:[\s.\-()]{0,2}[0-9]){9})(?![0-9])/g,
      "***",
    )
    // 3. Formatted 12-digit CCCD starting with 0 (e.g. 038 123 456 789)
    .replace(/(?<![0-9])0(?:[\s.\-]?[0-9]){11}(?![0-9])/g, "***")
    .replace(/\s+/g, " ")
    .trim();

  if (cleaned.length <= limit) return cleaned;
  if (limit <= 1) return cleaned.slice(0, limit);
  return `${cleaned.slice(0, limit - 1).trimEnd()}…`;
}

export function pushHttpStatusForError(code: PushErrorCode): number {
  switch (code) {
    case "NOT_FOUND":
    case "CONVERSATION_NOT_FOUND":
      return 404;
    case "UNAUTHENTICATED":
      return 401;
    case "ACTOR_NOT_AVAILABLE":
    case "FORBIDDEN":
    case "CRM_FORBIDDEN":
    case "DISALLOWED_AUTHORITY_HEADER":
    case "CSRF_ORIGIN_MISMATCH":
      return 403;
    case "PAYLOAD_TOO_LARGE":
      return 413;
    case "INVALID_JSON":
    case "INVALID_QUERY":
    case "PUSH_VALIDATION_ERROR":
      return 400;
    case "PUSH_UNAVAILABLE":
    default:
      return 503;
  }
}
