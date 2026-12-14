import "server-only";

import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { normalizeVietnamPhone } from "../portal/jobs-contract.ts";

export const CRM_INBOX_CHANNEL_KINDS = ["ZALO_OA", "FACEBOOK_PAGE"] as const;
export type CrmInboxChannelKind = (typeof CRM_INBOX_CHANNEL_KINDS)[number];

export const CRM_WEBHOOK_SENDER_KINDS = [
  "INBOUND_CUSTOMER",
  "OUTBOUND_BOT",
  "SYSTEM_EVENT",
] as const;
export type CrmWebhookSenderKind = (typeof CRM_WEBHOOK_SENDER_KINDS)[number];

export const CRM_WEBHOOK_CONTENT_TYPES = [
  "TEXT",
  "IMAGE",
  "FILE",
  "STICKER",
  "POSTBACK",
] as const;
export type CrmWebhookContentType = (typeof CRM_WEBHOOK_CONTENT_TYPES)[number];

export type ParsedWebhookEvent = {
  channel_kind: CrmInboxChannelKind;
  external_account_id: string;
  external_user_id: string;
  sender_kind: CrmWebhookSenderKind;
  content_type: CrmWebhookContentType;
  provider_msg_id: string | null;
  body_text: string | null;
  attachment_meta: Record<string, unknown>;
  external_display_name: string | null;
  external_avatar_url: string | null;
  explicit_phone: string | null;
  tracking_ref: string | null;
  echo_app_id: string | null;
  event_at: string;
};

export type VerifyZaloOaWebhookSignatureInput = {
  appId: string;
  rawBody: string;
  timestamp: string;
  signatureHeader: string | null | undefined;
  secretKey: string;
};

export type VerifyMetaWebhookChallengeInput = {
  mode: string | null | undefined;
  verifyToken: string | null | undefined;
  challenge: string | null | undefined;
  expectedVerifyToken: string | null | undefined;
};

export type VerifyMetaWebhookChallengeResult =
  | { ok: true; challenge: string }
  | { ok: false };

export type VerifyMetaWebhookSignatureInput = {
  rawBody: string;
  signatureHeader: string | null | undefined;
  appSecret: string;
};

export type FacebookMessagingWindowDecision =
  | { allowed: true; messaging_type: "RESPONSE" }
  | { allowed: true; messaging_type: "MESSAGE_TAG"; tag: "HUMAN_AGENT" }
  | { allowed: false; error_code: "CHANNEL_WINDOW_EXPIRED" };

export type SendZaloOaCsMessageInput = {
  channel_kind: "ZALO_OA";
  mode?: "CS";
  accessToken: string;
  externalUserId: string;
  text?: string | null;
  attachmentUrl?: string | null;
  lastInboundAt?: string | Date | null;
  idempotencyKey?: string;
  now?: Date;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
};

export type SendZaloOaZnsInviteInput = {
  channel_kind: "ZALO_OA";
  mode: "ZNS";
  accessToken: string;
  phone: string;
  templateId: string;
  templateData: Record<string, string | number | boolean>;
  trackingId?: string | null;
  careCycleId?: string | null;
  contactId?: string | null;
  idempotencyKey?: string;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
};

export type SendFacebookPageMessageInput = {
  channel_kind: "FACEBOOK_PAGE";
  pageId: string;
  accessToken: string;
  externalUserId: string;
  text: string;
  lastInboundAt?: string | Date | null;
  idempotencyKey?: string;
  now?: Date;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
};

export type SendChannelMessageInput =
  | SendZaloOaCsMessageInput
  | SendZaloOaZnsInviteInput
  | SendFacebookPageMessageInput;

export type SendChannelMessageResult =
  | {
      ok: true;
      provider_msg_id: string;
      mocked: boolean;
      messaging_type?: "RESPONSE" | "MESSAGE_TAG";
      tag?: "HUMAN_AGENT";
      tracking_id?: string;
    }
  | {
      ok: false;
      provider_msg_id: null;
      mocked: boolean;
      error_code: string;
      error_message: string;
      provider_status?: number;
      provider_error_code?: string | number;
    };

export type RefreshZaloOaTokenInput = {
  appId: string;
  secretKey: string;
  refreshToken: string;
  fetchImpl?: typeof fetch;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
};

export type RefreshZaloOaTokenResult =
  | {
      ok: true;
      access_token: string;
      refresh_token: string;
      expires_in_seconds: number;
      refresh_expires_in_seconds: number;
      error: null;
      mocked: boolean;
    }
  | {
      ok: false;
      access_token: null;
      refresh_token: null;
      expires_in_seconds: null;
      refresh_expires_in_seconds: null;
      error: string;
      mocked: boolean;
    };

const ZALO_CS_ENDPOINT = "https://openapi.zalo.me/v3.0/oa/message/cs";
const ZALO_ZNS_ENDPOINT = "https://business.openapi.zalo.me/message/template";
const ZALO_OAUTH_TOKEN_ENDPOINT = "https://oauth.zaloapp.com/v4/oa/access_token";
const FACEBOOK_GRAPH_API_BASE = "https://graph.facebook.com/v21.0";

const DEFAULT_HTTP_TIMEOUT_MS = 15_000;
const DEFAULT_ZALO_REFRESH_EXPIRES_IN_SECONDS = 90 * 24 * 60 * 60; // 90 days per Zalo OA OAuth v4
const FACEBOOK_FREE_WINDOW_MS = 24 * 60 * 60 * 1000;
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

export const CRM_TRACKING_REF_DEFAULT_TTL_SECONDS = 7 * 24 * 60 * 60;

export type VerifyCrmTrackingRefResult =
  | { ok: true; ref: string; expiresAt: string }
  | {
      ok: false;
      reason: "EMPTY" | "SECRET_MISSING" | "MALFORMED" | "INVALID_SIGNATURE" | "EXPIRED";
    };

const SAFE_EXTERNAL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const SAFE_TRACKING_ID_RE = /^[A-Za-z0-9._:-]{1,48}$/;
const RAW_TRACKING_REF_RE = /^[A-Za-z0-9_-]{1,80}$/;
const SIGNED_TRACKING_REF_RE = /^([A-Za-z0-9_-]{1,80})\.(\d{10,12})\.([0-9a-f]{24})$/;
const PRIVILEGED_TRACKING_REF_RE =
  /^(?:apply|contact|cycle)_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readNonEmptyString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function readExternalId(value: unknown): string | null {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (typeof value === "number" && Number.isSafeInteger(value)) {
    return String(value);
  }
  return null;
}

function readSafeHttpUrl(value: unknown): string | null {
  const raw = readNonEmptyString(value);
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.href : null;
  } catch {
    return null;
  }
}

function parseEventTimestamp(value: unknown): string {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    const ms = value < 1e12 ? value * 1000 : value;
    const date = new Date(ms);
    if (!Number.isNaN(date.getTime())) return date.toISOString();
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (/^\d+$/.test(trimmed)) {
      const numeric = Number(trimmed);
      if (Number.isFinite(numeric) && numeric > 0) {
        const ms = numeric < 1e12 ? numeric * 1000 : numeric;
        const date = new Date(ms);
        if (!Number.isNaN(date.getTime())) return date.toISOString();
      }
    }
    if (trimmed.length > 0) {
      const date = new Date(trimmed);
      if (!Number.isNaN(date.getTime())) return date.toISOString();
    }
  }
  return new Date().toISOString();
}

function parseDateMs(value: string | Date | null | undefined): number | null {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.getTime();
  }
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? null : parsed;
  }
  return null;
}

// Hash both values to fixed 32-byte SHA-256 digests so timingSafeEqual leaks neither content nor length.
function constantTimeStringEqual(provided: string, expected: string): boolean {
  const providedDigest = createHash("sha256").update(provided, "utf8").digest();
  const expectedDigest = createHash("sha256").update(expected, "utf8").digest();
  return timingSafeEqual(providedDigest, expectedDigest);
}

function deterministicMockId(prefix: string, parts: readonly (string | undefined | null)[]): string {
  const hash = createHash("sha256")
    .update(parts.map((part) => part ?? "").join("|"), "utf8")
    .digest("hex")
    .slice(0, 16);
  return `${prefix}_${hash}`;
}

function buildFallbackProviderMsgId(parts: readonly (string | undefined | null)[]): string {
  const digest = createHash("sha256")
    .update(parts.map((part) => part ?? "").join("\u001f"), "utf8")
    .digest("hex")
    .slice(0, 32);
  return `fallback_${digest}`;
}

export function isPrivilegedCrmTrackingRef(ref: string | null | undefined): boolean {
  if (typeof ref !== "string") return false;
  return PRIVILEGED_TRACKING_REF_RE.test(ref.trim());
}

export function signCrmTrackingRef(input: {
  ref: string;
  secret: string;
  issuedAt?: Date;
  ttlSeconds?: number;
}): string | null {
  const ref = readNonEmptyString(input.ref);
  const secret = readNonEmptyString(input.secret);
  if (!ref || !secret || !RAW_TRACKING_REF_RE.test(ref)) {
    return null;
  }
  const issuedMs = (input.issuedAt ?? new Date()).getTime();
  if (!Number.isFinite(issuedMs)) return null;
  const ttl =
    typeof input.ttlSeconds === "number" && Number.isFinite(input.ttlSeconds) && input.ttlSeconds > 0
      ? Math.floor(input.ttlSeconds)
      : CRM_TRACKING_REF_DEFAULT_TTL_SECONDS;
  const expUnixSec = Math.floor(issuedMs / 1000) + ttl;
  const sig = createHmac("sha256", secret)
    .update(`${ref}.${expUnixSec}`, "utf8")
    .digest("hex")
    .slice(0, 24);
  return `${ref}.${expUnixSec}.${sig}`;
}

export function verifyCrmTrackingRef(input: {
  token: string | null | undefined;
  secret: string | null | undefined;
  now?: Date;
}): VerifyCrmTrackingRefResult {
  const token = readNonEmptyString(input.token);
  if (!token) return { ok: false, reason: "EMPTY" };
  const secret = readNonEmptyString(input.secret);
  if (!secret) return { ok: false, reason: "SECRET_MISSING" };

  const match = SIGNED_TRACKING_REF_RE.exec(token);
  if (!match) return { ok: false, reason: "MALFORMED" };

  const [, ref, expStr, providedSig] = match;
  const expUnixSec = Number(expStr);
  if (!Number.isSafeInteger(expUnixSec) || expUnixSec <= 0) {
    return { ok: false, reason: "MALFORMED" };
  }

  const expectedSig = createHmac("sha256", secret)
    .update(`${ref}.${expStr}`, "utf8")
    .digest("hex")
    .slice(0, 24);
  if (!constantTimeStringEqual(providedSig.toLowerCase(), expectedSig)) {
    return { ok: false, reason: "INVALID_SIGNATURE" };
  }

  const nowUnixSec = Math.floor((input.now ?? new Date()).getTime() / 1000);
  if (nowUnixSec > expUnixSec) {
    return { ok: false, reason: "EXPIRED" };
  }

  return {
    ok: true,
    ref,
    expiresAt: new Date(expUnixSec * 1000).toISOString(),
  };
}

export function resolveVerifiedWebhookTrackingRef(
  rawRef: string | null | undefined,
  options?: { env?: NodeJS.ProcessEnv; now?: Date },
): string | null {
  const trimmed = readNonEmptyString(rawRef);
  if (!trimmed) return null;

  const env = options?.env ?? process.env;
  const secret =
    readNonEmptyString(env.CRM_TRACKING_REF_SECRET) ??
    readNonEmptyString(env.CRM_CHANNEL_TOKEN_ENCRYPTION_KEY);

  if (SIGNED_TRACKING_REF_RE.test(trimmed)) {
    const verified = verifyCrmTrackingRef({
      token: trimmed,
      secret,
      now: options?.now,
    });
    return verified.ok ? verified.ref : null;
  }

  // SEC-12: Never trust unsigned entity-binding refs (apply_/contact_/cycle_<uuid>) from webhooks.
  if (isPrivilegedCrmTrackingRef(trimmed)) {
    return null;
  }

  return trimmed;
}

function extractAttachmentsMeta(rawAttachments: unknown): Record<string, unknown> {
  if (!Array.isArray(rawAttachments) || rawAttachments.length === 0) {
    return {};
  }
  const normalized: Record<string, unknown>[] = [];
  for (const item of rawAttachments) {
    if (!isRecord(item)) continue;
    const payload = isRecord(item.payload) ? item.payload : null;
    const entry: Record<string, unknown> = {};
    const type = readNonEmptyString(item.type);
    if (type) entry.type = type;
    if (payload) {
      const url = readSafeHttpUrl(payload.url);
      const thumbnail = readSafeHttpUrl(payload.thumbnail);
      const name = readNonEmptyString(payload.name);
      const size =
        typeof payload.size === "number" || typeof payload.size === "string" ? payload.size : null;
      const stickerId = readExternalId(payload.sticker_id ?? payload.id);
      if (url) entry.url = url;
      if (thumbnail) entry.thumbnail = thumbnail;
      if (name) entry.name = name;
      if (size !== null) entry.size = size;
      if (stickerId) entry.sticker_id = stickerId;
    }
    if (Object.keys(entry).length > 0) {
      normalized.push(entry);
    }
  }
  if (normalized.length === 0) return {};
  const first = normalized[0];
  return {
    ...first,
    attachments: normalized,
  };
}

export function verifyZaloOaWebhookSignature(input: VerifyZaloOaWebhookSignatureInput): boolean {
  if (
    typeof input.rawBody !== "string" ||
    typeof input.appId !== "string" ||
    typeof input.timestamp !== "string" ||
    typeof input.secretKey !== "string" ||
    typeof input.signatureHeader !== "string"
  ) {
    return false;
  }

  const appId = input.appId.trim();
  const timestamp = input.timestamp.trim();
  const secretKey = input.secretKey;
  const rawHeader = input.signatureHeader.trim();
  if (!appId || !timestamp || !secretKey || !rawHeader) {
    return false;
  }

  const normalizedSignature = rawHeader.replace(/^mac=/i, "").trim().toLowerCase();
  const expectedHex = createHash("sha256")
    .update(`${appId}${input.rawBody}${timestamp}${secretKey}`, "utf8")
    .digest("hex");

  return constantTimeStringEqual(normalizedSignature, expectedHex);
}

const ZALO_USER_MESSAGE_TYPES: Record<string, CrmWebhookContentType> = {
  user_send_text: "TEXT",
  user_send_image: "IMAGE",
  user_send_file: "FILE",
  user_send_sticker: "STICKER",
};

const ZALO_OA_MESSAGE_TYPES: Record<string, CrmWebhookContentType> = {
  oa_send_text: "TEXT",
  oa_send_image: "IMAGE",
};

export function parseZaloOaWebhookPayload(payload: unknown): ParsedWebhookEvent[] {
  if (!isRecord(payload)) return [];

  const eventName = readNonEmptyString(payload.event_name);
  if (!eventName) return [];

  const sender = isRecord(payload.sender) ? payload.sender : null;
  const recipient = isRecord(payload.recipient) ? payload.recipient : null;
  const follower = isRecord(payload.follower) ? payload.follower : null;
  const message = isRecord(payload.message) ? payload.message : null;
  const info = isRecord(payload.info) ? payload.info : null;

  const appId = readExternalId(payload.app_id);
  const oaIdField = readExternalId(payload.oa_id);
  const eventAt = parseEventTimestamp(payload.timestamp);
  const trackingRef =
    readNonEmptyString(payload.tracking_id) ??
    readNonEmptyString(payload.ref) ??
    readNonEmptyString(message?.tracking_id);

  if (eventName in ZALO_USER_MESSAGE_TYPES) {
    const externalUserId = readExternalId(sender?.id);
    const externalAccountId = readExternalId(recipient?.id) ?? oaIdField;
    if (!externalUserId || !externalAccountId) return [];

    const bodyText = readNonEmptyString(message?.text);
    const attachmentMeta = extractAttachmentsMeta(message?.attachments);
    return [
      {
        channel_kind: "ZALO_OA",
        external_account_id: externalAccountId,
        external_user_id: externalUserId,
        sender_kind: "INBOUND_CUSTOMER",
        content_type: ZALO_USER_MESSAGE_TYPES[eventName],
        provider_msg_id:
          readNonEmptyString(message?.msg_id) ??
          buildFallbackProviderMsgId([
            "zalo",
            eventName,
            externalAccountId,
            externalUserId,
            eventAt,
            bodyText,
            JSON.stringify(attachmentMeta),
          ]),
        body_text: bodyText,
        attachment_meta: attachmentMeta,
        external_display_name:
          readNonEmptyString(payload.user_display_name) ?? readNonEmptyString(sender?.name),
        external_avatar_url:
          readSafeHttpUrl(payload.user_avatar) ?? readSafeHttpUrl(sender?.avatar),
        explicit_phone: null,
        tracking_ref: trackingRef,
        echo_app_id: null,
        event_at: eventAt,
      },
    ];
  }

  if (eventName in ZALO_OA_MESSAGE_TYPES) {
    const externalAccountId = readExternalId(sender?.id) ?? oaIdField;
    const externalUserId = readExternalId(recipient?.id);
    if (!externalUserId || !externalAccountId) return [];

    const bodyText = readNonEmptyString(message?.text);
    const attachmentMeta = extractAttachmentsMeta(message?.attachments);
    return [
      {
        channel_kind: "ZALO_OA",
        external_account_id: externalAccountId,
        external_user_id: externalUserId,
        sender_kind: "OUTBOUND_BOT",
        content_type: ZALO_OA_MESSAGE_TYPES[eventName],
        provider_msg_id:
          readNonEmptyString(message?.msg_id) ??
          buildFallbackProviderMsgId([
            "zalo",
            eventName,
            externalAccountId,
            externalUserId,
            eventAt,
            appId,
            bodyText,
            JSON.stringify(attachmentMeta),
          ]),
        body_text: bodyText,
        attachment_meta: attachmentMeta,
        external_display_name: null,
        external_avatar_url: null,
        explicit_phone: null,
        tracking_ref: trackingRef,
        echo_app_id: appId,
        event_at: eventAt,
      },
    ];
  }

  if (eventName === "user_submit_info") {
    const externalUserId = readExternalId(sender?.id);
    const externalAccountId = readExternalId(recipient?.id) ?? oaIdField;
    if (!externalUserId || !externalAccountId) return [];

    const rawPhone =
      typeof info?.phone === "string" || typeof info?.phone === "number"
        ? String(info.phone)
        : null;
    const explicitPhone = rawPhone ? normalizeVietnamPhone(rawPhone) : null;
    const displayName =
      readNonEmptyString(info?.name) ??
      readNonEmptyString(payload.user_display_name) ??
      readNonEmptyString(sender?.name);

    const attachmentMeta: Record<string, unknown> = { event_name: "user_submit_info" };
    if (info) {
      const safeInfo: Record<string, unknown> = {};
      for (const field of ["name", "address", "city", "district", "ward"] as const) {
        const val = readNonEmptyString(info[field]);
        if (val) safeInfo[field] = val;
      }
      if (explicitPhone) safeInfo.phone = explicitPhone;
      if (Object.keys(safeInfo).length > 0) attachmentMeta.info = safeInfo;
    }

    return [
      {
        channel_kind: "ZALO_OA",
        external_account_id: externalAccountId,
        external_user_id: externalUserId,
        sender_kind: "INBOUND_CUSTOMER",
        content_type: "POSTBACK",
        provider_msg_id:
          readNonEmptyString(message?.msg_id) ??
          readNonEmptyString(payload.event_id) ??
          buildFallbackProviderMsgId([
            "zalo",
            "user_submit_info",
            externalAccountId,
            externalUserId,
            eventAt,
            explicitPhone,
            displayName,
            JSON.stringify(attachmentMeta),
          ]),
        body_text: null,
        attachment_meta: attachmentMeta,
        external_display_name: displayName,
        external_avatar_url:
          readSafeHttpUrl(payload.user_avatar) ?? readSafeHttpUrl(sender?.avatar),
        explicit_phone: explicitPhone,
        tracking_ref: trackingRef,
        echo_app_id: null,
        event_at: eventAt,
      },
    ];
  }

  if (eventName === "follow") {
    const externalUserId = readExternalId(follower?.id) ?? readExternalId(sender?.id);
    const externalAccountId = oaIdField ?? readExternalId(recipient?.id);
    if (!externalUserId || !externalAccountId) return [];

    const source = readNonEmptyString(payload.source);
    const attachmentMeta: Record<string, unknown> = { event_name: "follow" };
    if (source) attachmentMeta.source = source;

    return [
      {
        channel_kind: "ZALO_OA",
        external_account_id: externalAccountId,
        external_user_id: externalUserId,
        sender_kind: "SYSTEM_EVENT",
        content_type: "POSTBACK",
        provider_msg_id:
          readNonEmptyString(payload.event_id) ??
          buildFallbackProviderMsgId([
            "zalo",
            "follow",
            externalAccountId,
            externalUserId,
            eventAt,
            source,
            trackingRef,
          ]),
        body_text: null,
        attachment_meta: attachmentMeta,
        external_display_name:
          readNonEmptyString(payload.user_display_name) ?? readNonEmptyString(follower?.name),
        external_avatar_url:
          readSafeHttpUrl(payload.user_avatar) ?? readSafeHttpUrl(follower?.avatar),
        explicit_phone: null,
        tracking_ref: trackingRef,
        echo_app_id: null,
        event_at: eventAt,
      },
    ];
  }

  return [];
}

export function verifyMetaWebhookChallenge(
  input: VerifyMetaWebhookChallengeInput,
): VerifyMetaWebhookChallengeResult {
  if (
    input.mode !== "subscribe" ||
    typeof input.expectedVerifyToken !== "string" ||
    input.expectedVerifyToken.length === 0 ||
    typeof input.verifyToken !== "string" ||
    input.verifyToken.length === 0 ||
    typeof input.challenge !== "string" ||
    input.challenge.length === 0
  ) {
    return { ok: false };
  }

  if (!constantTimeStringEqual(input.verifyToken, input.expectedVerifyToken)) {
    return { ok: false };
  }

  return { ok: true, challenge: input.challenge };
}

export function verifyMetaWebhookSignature(input: VerifyMetaWebhookSignatureInput): boolean {
  if (
    typeof input.rawBody !== "string" ||
    typeof input.appSecret !== "string" ||
    typeof input.signatureHeader !== "string"
  ) {
    return false;
  }

  const appSecret = input.appSecret;
  const provided = input.signatureHeader.trim().toLowerCase();
  if (!appSecret || !provided.startsWith("sha256=")) {
    return false;
  }

  const expected = `sha256=${createHmac("sha256", appSecret).update(input.rawBody, "utf8").digest("hex")}`;
  return constantTimeStringEqual(provided, expected);
}

function classifyFacebookMessageContentType(
  message: Record<string, unknown>,
  rawAttachments: unknown,
): CrmWebhookContentType {
  if (readExternalId(message.sticker_id)) return "STICKER";

  if (Array.isArray(rawAttachments) && rawAttachments.length > 0) {
    const first = rawAttachments.find(isRecord);
    if (first) {
      const payload = isRecord(first.payload) ? first.payload : null;
      const type = readNonEmptyString(first.type)?.toLowerCase();
      if (type === "sticker" || readExternalId(payload?.sticker_id)) return "STICKER";
      if (type === "image") return "IMAGE";
      if (type === "file" || type === "audio" || type === "video") return "FILE";
    }
  }

  return "TEXT";
}

export function parseFacebookWebhookPayload(payload: unknown): ParsedWebhookEvent[] {
  if (!isRecord(payload)) return [];
  if (payload.object !== undefined && payload.object !== "page") return [];
  if (!Array.isArray(payload.entry)) return [];

  const events: ParsedWebhookEvent[] = [];

  for (const entry of payload.entry) {
    if (!isRecord(entry)) continue;
    const pageId = readExternalId(entry.id);
    if (!pageId || !SAFE_EXTERNAL_ID_RE.test(pageId) || !Array.isArray(entry.messaging)) continue;

    for (const item of entry.messaging) {
      if (!isRecord(item)) continue;
      const sender = isRecord(item.sender) ? item.sender : null;
      const recipient = isRecord(item.recipient) ? item.recipient : null;
      const itemReferral = isRecord(item.referral) ? item.referral : null;
      const eventAt = parseEventTimestamp(item.timestamp ?? entry.time);

      if (isRecord(item.message)) {
        const msg = item.message;
        const isEcho = msg.is_echo === true;
        const externalUserId = isEcho
          ? readExternalId(recipient?.id)
          : readExternalId(sender?.id);
        if (!externalUserId) continue;

        const bodyText = readNonEmptyString(msg.text);
        const attachmentMeta = extractAttachmentsMeta(msg.attachments);
        const stickerId = readExternalId(msg.sticker_id);
        if (stickerId && attachmentMeta.sticker_id === undefined) {
          attachmentMeta.sticker_id = stickerId;
        }
        const hasAttachments = Object.keys(attachmentMeta).length > 0;
        if (!bodyText && !hasAttachments) continue;

        const msgReferral = isRecord(msg.referral) ? msg.referral : null;
        const trackingRef =
          readNonEmptyString(itemReferral?.ref) ?? readNonEmptyString(msgReferral?.ref);

        events.push({
          channel_kind: "FACEBOOK_PAGE",
          external_account_id: pageId,
          external_user_id: externalUserId,
          sender_kind: isEcho ? "OUTBOUND_BOT" : "INBOUND_CUSTOMER",
          content_type: classifyFacebookMessageContentType(msg, msg.attachments),
          provider_msg_id:
            readNonEmptyString(msg.mid) ??
            buildFallbackProviderMsgId([
              "fb",
              isEcho ? "echo" : "msg",
              pageId,
              externalUserId,
              eventAt,
              bodyText,
              JSON.stringify(attachmentMeta),
            ]),
          body_text: bodyText,
          attachment_meta: attachmentMeta,
          external_display_name: null,
          external_avatar_url: null,
          explicit_phone: null,
          tracking_ref: trackingRef,
          echo_app_id: isEcho ? readExternalId(msg.app_id) : null,
          event_at: eventAt,
        });
        continue;
      }

      if (isRecord(item.postback)) {
        const postback = item.postback;
        const externalUserId = readExternalId(sender?.id);
        if (!externalUserId) continue;

        const postbackReferral = isRecord(postback.referral) ? postback.referral : null;
        const referralRef =
          readNonEmptyString(postbackReferral?.ref) ?? readNonEmptyString(itemReferral?.ref);
        const postbackPayload = readNonEmptyString(postback.payload);
        const postbackTitle = readNonEmptyString(postback.title);

        const attachmentMeta: Record<string, unknown> = {};
        if (postbackPayload) attachmentMeta.payload = postbackPayload;
        if (postbackTitle) attachmentMeta.title = postbackTitle;
        if (referralRef) attachmentMeta.referral_ref = referralRef;
        const referralSource =
          readNonEmptyString(postbackReferral?.source) ?? readNonEmptyString(itemReferral?.source);
        if (referralSource) attachmentMeta.referral_source = referralSource;

        events.push({
          channel_kind: "FACEBOOK_PAGE",
          external_account_id: pageId,
          external_user_id: externalUserId,
          sender_kind: "INBOUND_CUSTOMER",
          content_type: "POSTBACK",
          provider_msg_id:
            readNonEmptyString(postback.mid) ??
            buildFallbackProviderMsgId([
              "fb",
              "postback",
              pageId,
              externalUserId,
              eventAt,
              postbackTitle,
              postbackPayload,
              referralRef,
            ]),
          body_text: postbackTitle ?? postbackPayload,
          attachment_meta: attachmentMeta,
          external_display_name: null,
          external_avatar_url: null,
          explicit_phone: null,
          tracking_ref: referralRef ?? postbackPayload,
          echo_app_id: null,
          event_at: eventAt,
        });
      }
    }
  }

  return events;
}

export function isMockTransportAllowed(env: NodeJS.ProcessEnv = process.env): boolean {
  return (
    env.CRM_CHANNEL_MOCK_TRANSPORT === "true" &&
    env.NODE_ENV !== "production" &&
    env.VERCEL_ENV !== "production"
  );
}

export function resolveFacebookMessagingWindow(
  lastInboundAt: string | Date | null | undefined,
  now: Date = new Date(),
): FacebookMessagingWindowDecision {
  if (lastInboundAt === undefined) {
    return { allowed: true, messaging_type: "RESPONSE" };
  }
  if (lastInboundAt === null) {
    return { allowed: false, error_code: "CHANNEL_WINDOW_EXPIRED" };
  }

  const inboundMs = parseDateMs(lastInboundAt);
  if (inboundMs === null) {
    return { allowed: false, error_code: "CHANNEL_WINDOW_EXPIRED" };
  }

  const elapsedMs = now.getTime() - inboundMs;
  if (elapsedMs <= FACEBOOK_FREE_WINDOW_MS) {
    return { allowed: true, messaging_type: "RESPONSE" };
  }
  if (elapsedMs <= SEVEN_DAYS_MS) {
    return { allowed: true, messaging_type: "MESSAGE_TAG", tag: "HUMAN_AGENT" };
  }
  return { allowed: false, error_code: "CHANNEL_WINDOW_EXPIRED" };
}

export function buildZnsTrackingId(input: {
  trackingId?: string | null;
  careCycleId?: string | null;
  contactId?: string | null;
}): string | null {
  const direct = readNonEmptyString(input.trackingId);
  const candidate =
    direct ??
    (readNonEmptyString(input.careCycleId) ? `cycle_${input.careCycleId!.trim()}` : null) ??
    (readNonEmptyString(input.contactId) ? `contact_${input.contactId!.trim()}` : null);
  if (!candidate || !SAFE_TRACKING_ID_RE.test(candidate)) {
    return null;
  }
  return candidate;
}

async function readJsonSafe(response: Response): Promise<Record<string, unknown> | null> {
  try {
    const parsed: unknown = await response.json();
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function buildAbortSignal(timeoutMs: number | undefined): AbortSignal {
  const resolved =
    typeof timeoutMs === "number" && Number.isFinite(timeoutMs) && timeoutMs > 0
      ? timeoutMs
      : DEFAULT_HTTP_TIMEOUT_MS;
  return AbortSignal.timeout(resolved);
}

async function sendZaloOaCsMessage(
  input: SendZaloOaCsMessageInput,
): Promise<SendChannelMessageResult> {
  const externalUserId = readNonEmptyString(input.externalUserId);
  const text = readNonEmptyString(input.text);
  const attachmentUrl = readSafeHttpUrl(input.attachmentUrl);
  if (!externalUserId || (!text && !attachmentUrl)) {
    return {
      ok: false,
      provider_msg_id: null,
      mocked: false,
      error_code: "INVALID_MESSAGE_INPUT",
      error_message: "Zalo CS message requires externalUserId and text or attachmentUrl.",
    };
  }

  if (input.lastInboundAt !== undefined) {
    const inboundMs = parseDateMs(input.lastInboundAt);
    const nowMs = (input.now ?? new Date()).getTime();
    if (inboundMs === null || nowMs - inboundMs > SEVEN_DAYS_MS) {
      return {
        ok: false,
        provider_msg_id: null,
        mocked: false,
        error_code: "CHANNEL_WINDOW_EXPIRED",
        error_message: "Zalo OA CS messaging window (7 days) has expired.",
      };
    }
  }

  if (isMockTransportAllowed(input.env)) {
    return {
      ok: true,
      provider_msg_id: deterministicMockId("mock_zalo_cs", [
        externalUserId,
        text,
        attachmentUrl,
        input.idempotencyKey,
      ]),
      mocked: true,
    };
  }

  const accessToken = readNonEmptyString(input.accessToken);
  if (!accessToken) {
    return {
      ok: false,
      provider_msg_id: null,
      mocked: false,
      error_code: "CHANNEL_TOKEN_MISSING",
      error_message: "Zalo OA access token is missing.",
    };
  }

  const messagePayload: Record<string, unknown> = {};
  if (text) messagePayload.text = text;
  if (attachmentUrl) {
    messagePayload.attachment = {
      type: "template",
      payload: {
        template_type: "media",
        elements: [{ media_type: "image", url: attachmentUrl }],
      },
    };
  }

  const fetchFn = input.fetchImpl ?? fetch;
  try {
    const response = await fetchFn(ZALO_CS_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        access_token: accessToken,
      },
      body: JSON.stringify({
        recipient: { user_id: externalUserId },
        message: messagePayload,
      }),
      signal: buildAbortSignal(input.timeoutMs),
    });

    const json = await readJsonSafe(response);
    const data = isRecord(json?.data) ? json.data : null;
    const providerMsgId = readNonEmptyString(data?.message_id) ?? readNonEmptyString(data?.msg_id);
    if (response.ok && json?.error === 0 && providerMsgId) {
      return {
        ok: true,
        provider_msg_id: providerMsgId,
        mocked: false,
      };
    }

    const providerErrorCode =
      typeof json?.error === "number" || typeof json?.error === "string" ? json.error : undefined;
    return {
      ok: false,
      provider_msg_id: null,
      mocked: false,
      error_code: "ZALO_CS_SEND_FAILED",
      error_message: readNonEmptyString(json?.message) ?? `Zalo CS request failed (${response.status}).`,
      provider_status: response.status,
      ...(providerErrorCode !== undefined ? { provider_error_code: providerErrorCode } : {}),
    };
  } catch {
    return {
      ok: false,
      provider_msg_id: null,
      mocked: false,
      error_code: "CHANNEL_TRANSPORT_ERROR",
      error_message: "Failed to reach Zalo OA CS API.",
    };
  }
}

async function sendZaloOaZnsInvite(
  input: SendZaloOaZnsInviteInput,
): Promise<SendChannelMessageResult> {
  const normalizedPhone = normalizeVietnamPhone(input.phone);
  if (!normalizedPhone) {
    return {
      ok: false,
      provider_msg_id: null,
      mocked: false,
      error_code: "INVALID_PHONE",
      error_message: "Invalid Vietnam phone number for Zalo ZNS.",
    };
  }
  const znsPhone = `84${normalizedPhone.slice(1)}`;

  const templateId = readNonEmptyString(input.templateId);
  if (!templateId) {
    return {
      ok: false,
      provider_msg_id: null,
      mocked: false,
      error_code: "INVALID_TEMPLATE_ID",
      error_message: "Zalo ZNS templateId is required.",
    };
  }

  const trackingId = buildZnsTrackingId({
    trackingId: input.trackingId,
    careCycleId: input.careCycleId,
    contactId: input.contactId,
  });
  if (!trackingId) {
    return {
      ok: false,
      provider_msg_id: null,
      mocked: false,
      error_code: "INVALID_TRACKING_ID",
      error_message: "Zalo ZNS requires a valid trackingId (cycle_<id> or contact_<id>).",
    };
  }

  if (isMockTransportAllowed(input.env)) {
    return {
      ok: true,
      provider_msg_id: deterministicMockId("mock_zalo_zns", [
        znsPhone,
        templateId,
        trackingId,
        input.idempotencyKey,
      ]),
      mocked: true,
      tracking_id: trackingId,
    };
  }

  const accessToken = readNonEmptyString(input.accessToken);
  if (!accessToken) {
    return {
      ok: false,
      provider_msg_id: null,
      mocked: false,
      error_code: "CHANNEL_TOKEN_MISSING",
      error_message: "Zalo OA access token is missing.",
    };
  }

  const fetchFn = input.fetchImpl ?? fetch;
  try {
    const response = await fetchFn(ZALO_ZNS_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        access_token: accessToken,
      },
      body: JSON.stringify({
        phone: znsPhone,
        template_id: templateId,
        template_data: input.templateData,
        tracking_id: trackingId,
      }),
      signal: buildAbortSignal(input.timeoutMs),
    });

    const json = await readJsonSafe(response);
    const data = isRecord(json?.data) ? json.data : null;
    const providerMsgId = readNonEmptyString(data?.msg_id) ?? readNonEmptyString(data?.message_id);
    if (response.ok && json?.error === 0 && providerMsgId) {
      return {
        ok: true,
        provider_msg_id: providerMsgId,
        mocked: false,
        tracking_id: trackingId,
      };
    }

    const providerErrorCode =
      typeof json?.error === "number" || typeof json?.error === "string" ? json.error : undefined;
    return {
      ok: false,
      provider_msg_id: null,
      mocked: false,
      error_code: "ZALO_ZNS_SEND_FAILED",
      error_message: readNonEmptyString(json?.message) ?? `Zalo ZNS request failed (${response.status}).`,
      provider_status: response.status,
      ...(providerErrorCode !== undefined ? { provider_error_code: providerErrorCode } : {}),
    };
  } catch {
    return {
      ok: false,
      provider_msg_id: null,
      mocked: false,
      error_code: "CHANNEL_TRANSPORT_ERROR",
      error_message: "Failed to reach Zalo ZNS API.",
    };
  }
}

async function sendFacebookPageMessage(
  input: SendFacebookPageMessageInput,
): Promise<SendChannelMessageResult> {
  const pageId = readNonEmptyString(input.pageId);
  const externalUserId = readNonEmptyString(input.externalUserId);
  const text = readNonEmptyString(input.text);
  if (!pageId || !SAFE_EXTERNAL_ID_RE.test(pageId) || !externalUserId || !text) {
    return {
      ok: false,
      provider_msg_id: null,
      mocked: false,
      error_code: "INVALID_MESSAGE_INPUT",
      error_message: "Facebook Send API requires valid pageId, externalUserId, and text.",
    };
  }

  const windowDecision = resolveFacebookMessagingWindow(input.lastInboundAt, input.now);
  if (!windowDecision.allowed) {
    return {
      ok: false,
      provider_msg_id: null,
      mocked: false,
      error_code: windowDecision.error_code,
      error_message: "Facebook 7-day HUMAN_AGENT messaging window has expired.",
    };
  }

  const tag = windowDecision.messaging_type === "MESSAGE_TAG" ? windowDecision.tag : undefined;

  if (isMockTransportAllowed(input.env)) {
    return {
      ok: true,
      provider_msg_id: deterministicMockId("mock_fb", [
        pageId,
        externalUserId,
        windowDecision.messaging_type,
        tag,
        text,
        input.idempotencyKey,
      ]),
      mocked: true,
      messaging_type: windowDecision.messaging_type,
      ...(tag ? { tag } : {}),
    };
  }

  const accessToken = readNonEmptyString(input.accessToken);
  if (!accessToken) {
    return {
      ok: false,
      provider_msg_id: null,
      mocked: false,
      error_code: "CHANNEL_TOKEN_MISSING",
      error_message: "Facebook Page access token is missing.",
    };
  }

  const body: Record<string, unknown> = {
    recipient: { id: externalUserId },
    messaging_type: windowDecision.messaging_type,
    message: { text },
  };
  if (tag) {
    body.tag = tag;
  }

  const fetchFn = input.fetchImpl ?? fetch;
  try {
    const response = await fetchFn(
      `${FACEBOOK_GRAPH_API_BASE}/${encodeURIComponent(pageId)}/messages`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify(body),
        signal: buildAbortSignal(input.timeoutMs),
      },
    );

    const json = await readJsonSafe(response);
    const providerMsgId = readNonEmptyString(json?.message_id);
    if (response.ok && providerMsgId && !json?.error) {
      return {
        ok: true,
        provider_msg_id: providerMsgId,
        mocked: false,
        messaging_type: windowDecision.messaging_type,
        ...(tag ? { tag } : {}),
      };
    }

    const fbError = isRecord(json?.error) ? json.error : null;
    const providerErrorCode =
      typeof fbError?.code === "number" || typeof fbError?.code === "string"
        ? fbError.code
        : undefined;
    return {
      ok: false,
      provider_msg_id: null,
      mocked: false,
      error_code: "FACEBOOK_SEND_FAILED",
      error_message:
        readNonEmptyString(fbError?.message) ?? `Facebook Send API failed (${response.status}).`,
      provider_status: response.status,
      ...(providerErrorCode !== undefined ? { provider_error_code: providerErrorCode } : {}),
    };
  } catch {
    return {
      ok: false,
      provider_msg_id: null,
      mocked: false,
      error_code: "CHANNEL_TRANSPORT_ERROR",
      error_message: "Failed to reach Facebook Graph API.",
    };
  }
}

export function sendChannelMessage(
  params: SendChannelMessageInput,
): Promise<SendChannelMessageResult> {
  if (params.channel_kind === "FACEBOOK_PAGE") {
    return sendFacebookPageMessage(params);
  }
  if (params.mode === "ZNS") {
    return sendZaloOaZnsInvite(params);
  }
  return sendZaloOaCsMessage(params);
}

function parsePositiveSeconds(value: unknown, fallback: number | null = null): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return Math.floor(value);
  }
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    const parsed = Number(value.trim());
    if (Number.isSafeInteger(parsed) && parsed > 0) return parsed;
  }
  return fallback;
}

export async function refreshZaloOaToken(
  input: RefreshZaloOaTokenInput,
): Promise<RefreshZaloOaTokenResult> {
  const appId = readNonEmptyString(input.appId);
  const secretKey = readNonEmptyString(input.secretKey);
  const refreshToken = readNonEmptyString(input.refreshToken);

  if (!appId || !secretKey || !refreshToken) {
    return {
      ok: false,
      access_token: null,
      refresh_token: null,
      expires_in_seconds: null,
      refresh_expires_in_seconds: null,
      error: "ZALO_OAUTH_CONFIG_INVALID",
      mocked: false,
    };
  }

  if (isMockTransportAllowed(input.env)) {
    const tokenSuffix = deterministicMockId("mock_zalo", [appId, refreshToken]);
    return {
      ok: true,
      access_token: `${tokenSuffix}_at`,
      refresh_token: `${tokenSuffix}_rt`,
      expires_in_seconds: 90_000,
      refresh_expires_in_seconds: DEFAULT_ZALO_REFRESH_EXPIRES_IN_SECONDS,
      error: null,
      mocked: true,
    };
  }

  const formBody = new URLSearchParams({
    refresh_token: refreshToken,
    app_id: appId,
    grant_type: "refresh_token",
  });

  const fetchFn = input.fetchImpl ?? fetch;
  try {
    const response = await fetchFn(ZALO_OAUTH_TOKEN_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        secret_key: secretKey,
      },
      body: formBody.toString(),
      signal: buildAbortSignal(input.timeoutMs),
    });

    const json = await readJsonSafe(response);
    const accessToken = readNonEmptyString(json?.access_token);
    const nextRefreshToken = readNonEmptyString(json?.refresh_token);
    const expiresInSeconds = parsePositiveSeconds(json?.expires_in);
    const refreshExpiresInSeconds =
      parsePositiveSeconds(
        json?.refresh_token_expires_in ?? json?.refresh_expires_in,
        DEFAULT_ZALO_REFRESH_EXPIRES_IN_SECONDS,
      ) ?? DEFAULT_ZALO_REFRESH_EXPIRES_IN_SECONDS;

    if (response.ok && accessToken && nextRefreshToken && expiresInSeconds !== null && !json?.error) {
      return {
        ok: true,
        access_token: accessToken,
        refresh_token: nextRefreshToken,
        expires_in_seconds: expiresInSeconds,
        refresh_expires_in_seconds: refreshExpiresInSeconds,
        error: null,
        mocked: false,
      };
    }

    const providerError =
      readNonEmptyString(json?.error_name) ??
      readNonEmptyString(json?.error_description) ??
      (json?.error !== undefined ? `ZALO_OAUTH_ERROR_${String(json.error)}` : null) ??
      `ZALO_OAUTH_HTTP_${response.status}`;

    return {
      ok: false,
      access_token: null,
      refresh_token: null,
      expires_in_seconds: null,
      refresh_expires_in_seconds: null,
      error: providerError,
      mocked: false,
    };
  } catch {
    return {
      ok: false,
      access_token: null,
      refresh_token: null,
      expires_in_seconds: null,
      refresh_expires_in_seconds: null,
      error: "ZALO_OAUTH_TRANSPORT_ERROR",
      mocked: false,
    };
  }
}
