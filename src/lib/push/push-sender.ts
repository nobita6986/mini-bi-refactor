import "server-only";

import { createPrivateKey, createSign, sign as cryptoSign } from "node:crypto";
import http2 from "node:http2";
import {
  scrubPushPreview,
  type ApnsEnvironment,
  type CrmPushEventType,
  type ResolvedPushConversationMeta,
  type ResolvedPushTargetDevice,
} from "./push-contract.ts";
import type { PushRepository } from "./push-repository.ts";

export const DEFAULT_PUSH_TIMEOUT_MS = 3_000;
export const DEFAULT_APNS_BUNDLE_ID = "com.aistudio.minibi.hrpbia";
export const DEFAULT_VIECLAM_APNS_BUNDLE_ID = "vn.hrp.jobs";
const TOKEN_CACHE_TTL_MS = 50 * 60 * 1000; // 50 minutes (both OAuth2 & APNs JWT live 60m)
const FCM_OAUTH_TOKEN_URL = "https://oauth2.googleapis.com/token";
const FCM_MESSAGING_SCOPE = "https://www.googleapis.com/auth/firebase.messaging";

export type FcmConfig = {
  projectId: string;
  clientEmail: string;
  privateKeyPem: string;
};

export type ApnsConfig = {
  teamId: string;
  keyId: string;
  bundleId: string;
  privateKeyPem: string;
};

export type FcmDataMessagePayload = {
  message: {
    token: string;
    android: { priority: "HIGH" };
    data: {
      event_type: CrmPushEventType;
      conversation_id: string;
      care_cycle_id: string;
      channel_kind: string;
      sender_name: string;
      message_preview: string;
      message_id: string;
      sent_at: string;
      unread_count: string;
      conversation_unread_count: string;
      can_quick_reply: "true" | "false";
      server_host: string;
    };
  };
};

export type ApnsRequestPayload = {
  headers: {
    authorization: string;
    "apns-topic": string;
    "apns-push-type": "alert" | "background";
    "apns-priority": "10" | "5";
  };
  body: Record<string, unknown>;
};

export type SinglePushDeliveryOutcome = {
  ok: boolean;
  invalidToken: boolean;
  status?: number;
  reason?: string;
};

export type ApnsTransportSendInput = {
  authority: string;
  path: string;
  headers: Record<string, string>;
  body: string;
  timeoutMs: number;
};

export type ApnsTransportResult = {
  status: number;
  body: string;
};

export type ApnsTransportFn = (
  input: ApnsTransportSendInput,
) => Promise<ApnsTransportResult>;

export type DispatchCrmInboxPushInput = {
  event_type: CrmPushEventType;
  conversation_id: string;
  actor_app_user_id?: string | null;
  message_id?: string | null;
  message_preview?: string | null;
  sent_at?: string | null;
};

export type DispatchCrmInboxPushResult = {
  enabled: boolean;
  attempted: number;
  sent: number;
  failed: number;
  deactivated: number;
};

export type PushSenderDependencies = {
  repository: PushRepository;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  apnsTransport?: ApnsTransportFn;
  now?: () => number;
  timeoutMs?: number;
};

type CachedToken = {
  value: string;
  expiresAtMs: number;
};

const fcmAccessTokenCache = new Map<string, CachedToken>();
const apnsJwtCache = new Map<string, CachedToken>();

export function clearPushSenderCachesForTest(): void {
  fcmAccessTokenCache.clear();
  apnsJwtCache.clear();
}

function base64UrlEncode(input: string | Buffer): string {
  const buf = typeof input === "string" ? Buffer.from(input, "utf8") : input;
  return buf.toString("base64url");
}

function normalizePem(raw: string): string {
  return raw.replace(/\\n/g, "\n").trim();
}

function decodeBase64Utf8(raw: string): string | null {
  try {
    const decoded = Buffer.from(raw.trim(), "base64").toString("utf8").trim();
    return decoded.length > 0 ? decoded : null;
  } catch {
    return null;
  }
}

export function resolveFcmConfig(env: NodeJS.ProcessEnv): FcmConfig | null {
  const saB64 = env.FCM_SERVICE_ACCOUNT_JSON_BASE64?.trim();
  if (saB64) {
    const decoded = decodeBase64Utf8(saB64);
    if (decoded) {
      try {
        const parsed = JSON.parse(decoded) as Record<string, unknown>;
        const projectId = typeof parsed.project_id === "string" ? parsed.project_id.trim() : "";
        const clientEmail =
          typeof parsed.client_email === "string" ? parsed.client_email.trim() : "";
        const privateKey =
          typeof parsed.private_key === "string" ? normalizePem(parsed.private_key) : "";
        if (projectId && clientEmail && privateKey) {
          return { projectId, clientEmail, privateKeyPem: privateKey };
        }
      } catch {
        // Fall through to individual env vars
      }
    }
  }

  const projectId = (env.FCM_PROJECT_ID ?? "").trim();
  const clientEmail = (env.FCM_CLIENT_EMAIL ?? "").trim();
  const rawKey = (env.FCM_PRIVATE_KEY ?? "").trim();
  const b64Key = (env.FCM_PRIVATE_KEY_BASE64 ?? "").trim();
  const privateKeyPem = rawKey
    ? normalizePem(rawKey)
    : b64Key
      ? normalizePem(decodeBase64Utf8(b64Key) ?? "")
      : "";

  if (!projectId || !clientEmail || !privateKeyPem) {
    return null;
  }
  return { projectId, clientEmail, privateKeyPem };
}

export function resolveApnsConfig(env: NodeJS.ProcessEnv): ApnsConfig | null {
  const teamId = (env.APNS_TEAM_ID ?? "").trim();
  const keyId = (env.APNS_KEY_ID ?? "").trim();
  const bundleId = (env.APNS_BUNDLE_ID ?? "").trim() || DEFAULT_APNS_BUNDLE_ID;
  const rawKey = (env.APNS_PRIVATE_KEY ?? "").trim();
  const b64Key = (env.APNS_PRIVATE_KEY_BASE64 ?? "").trim();
  const privateKeyPem = rawKey
    ? normalizePem(rawKey)
    : b64Key
      ? normalizePem(decodeBase64Utf8(b64Key) ?? "")
      : "";

  if (!teamId || !keyId || !privateKeyPem) {
    return null;
  }
  return { teamId, keyId, bundleId, privateKeyPem };
}

export function resolveVieclamApnsTopic(env: NodeJS.ProcessEnv = process.env): string {
  return (env.APNS_VIECLAM_BUNDLE_ID ?? "").trim() || DEFAULT_VIECLAM_APNS_BUNDLE_ID;
}

export function resolvePushServerHost(env: NodeJS.ProcessEnv): string {
  const explicit = (env.PUSH_SERVER_HOST ?? "").trim();
  if (explicit) return explicit;
  const biHosts = (env.BI_INTERNAL_HOSTS ?? "")
    .split(",")
    .map((h) => h.trim())
    .filter(Boolean);
  return biHosts[0] ?? "bi.hrpartner.vn";
}

export function signFcmServiceAccountJwt(
  config: FcmConfig,
  nowMs: number,
): string {
  const iat = Math.floor(nowMs / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = base64UrlEncode(
    JSON.stringify({
      iss: config.clientEmail,
      scope: FCM_MESSAGING_SCOPE,
      aud: FCM_OAUTH_TOKEN_URL,
      iat,
      exp: iat + 3600,
    }),
  );
  const signingInput = `${header}.${claims}`;
  const signer = createSign("RSA-SHA256");
  signer.update(signingInput, "utf8");
  signer.end();
  const signature = signer.sign(createPrivateKey(config.privateKeyPem));
  return `${signingInput}.${base64UrlEncode(signature)}`;
}

export function signApnsJwt(config: ApnsConfig, nowMs: number): string {
  const iat = Math.floor(nowMs / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: "ES256", kid: config.keyId }));
  const claims = base64UrlEncode(JSON.stringify({ iss: config.teamId, iat }));
  const signingInput = `${header}.${claims}`;
  const signature = cryptoSign("sha256", Buffer.from(signingInput, "utf8"), {
    key: createPrivateKey(config.privateKeyPem),
    dsaEncoding: "ieee-p1363",
  });
  return `${signingInput}.${base64UrlEncode(signature)}`;
}

async function fetchWithTimeout(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function getFcmAccessToken(
  config: FcmConfig,
  fetchImpl: typeof fetch,
  nowMs: number,
  timeoutMs: number,
): Promise<string | null> {
  const cacheKey = `${config.projectId}:${config.clientEmail}`;
  const cached = fcmAccessTokenCache.get(cacheKey);
  if (cached && cached.expiresAtMs > nowMs + 60_000) {
    return cached.value;
  }

  const assertion = signFcmServiceAccountJwt(config, nowMs);
  const body = new URLSearchParams({
    grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
    assertion,
  }).toString();

  const res = await fetchWithTimeout(
    fetchImpl,
    FCM_OAUTH_TOKEN_URL,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
    },
    timeoutMs,
  );
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    return null;
  }

  const json = (await res.json()) as Record<string, unknown>;
  const accessToken = typeof json.access_token === "string" ? json.access_token.trim() : "";
  if (!accessToken) return null;

  const expiresInSec =
    typeof json.expires_in === "number" && Number.isFinite(json.expires_in)
      ? json.expires_in
      : 3600;
  const ttlMs = Math.min(TOKEN_CACHE_TTL_MS, Math.max(60_000, (expiresInSec - 300) * 1000));
  fcmAccessTokenCache.set(cacheKey, { value: accessToken, expiresAtMs: nowMs + ttlMs });
  return accessToken;
}

function getCachedApnsJwt(config: ApnsConfig, nowMs: number): string {
  const cacheKey = `${config.teamId}:${config.keyId}`;
  const cached = apnsJwtCache.get(cacheKey);
  if (cached && cached.expiresAtMs > nowMs + 60_000) {
    return cached.value;
  }
  const jwt = signApnsJwt(config, nowMs);
  apnsJwtCache.set(cacheKey, { value: jwt, expiresAtMs: nowMs + TOKEN_CACHE_TTL_MS });
  return jwt;
}

export function buildFcmDataPayload(params: {
  target: ResolvedPushTargetDevice;
  conversation: ResolvedPushConversationMeta;
  eventType: CrmPushEventType;
  messageId: string | null;
  messagePreview: string;
  sentAt: string;
  serverHost: string;
}): FcmDataMessagePayload {
  const senderName = scrubPushPreview(params.conversation.sender_name, 80) || "Khách hàng";
  const messagePreview = scrubPushPreview(params.messagePreview, 120);

  return {
    message: {
      token: params.target.push_token,
      android: { priority: "HIGH" },
      data: {
        event_type: params.eventType,
        conversation_id: params.conversation.conversation_id,
        care_cycle_id: params.conversation.care_cycle_id ?? "",
        channel_kind: params.conversation.channel_kind,
        sender_name: senderName,
        message_preview: messagePreview,
        message_id: params.messageId ?? "",
        sent_at: params.sentAt,
        unread_count: String(Math.max(0, Math.trunc(params.target.unread_count))),
        conversation_unread_count: String(
          Math.max(0, Math.trunc(params.target.conversation_unread_count)),
        ),
        can_quick_reply: params.target.can_quick_reply ? "true" : "false",
        server_host: params.serverHost,
      },
    },
  };
}

export function buildApnsRequestPayload(params: {
  target: ResolvedPushTargetDevice;
  conversation: ResolvedPushConversationMeta;
  eventType: CrmPushEventType;
  messagePreview: string;
  sentAt: string;
  serverHost: string;
  bundleId: string;
  jwt: string;
}): ApnsRequestPayload {
  const badge = Math.max(0, Math.trunc(params.target.unread_count));

  if (params.eventType === "crm_inbox_sync") {
    return {
      headers: {
        authorization: `bearer ${params.jwt}`,
        "apns-topic": params.bundleId,
        "apns-push-type": "background",
        "apns-priority": "5",
      },
      body: {
        aps: {
          badge,
          "content-available": 1,
        },
        event_type: "crm_inbox_sync",
        conversation_id: params.conversation.conversation_id,
        unread_count: badge,
      },
    };
  }

  const senderName = scrubPushPreview(params.conversation.sender_name, 80) || "Khách hàng";
  const preview = scrubPushPreview(params.messagePreview, 120);
  const channelLabel =
    params.conversation.channel_kind === "ZALO_OA" ? "Zalo OA" : "Facebook";

  const alert =
    params.eventType === "crm_inbox_assigned"
      ? {
          title: "Hội thoại mới được phân công",
          subtitle: `${senderName} · ${channelLabel}`,
          body: preview || "Mở hộp thư CRM để phản hồi ngay",
        }
      : {
          title: senderName,
          subtitle: channelLabel,
          body: preview || "Bạn có tin nhắn mới",
        };

  return {
    headers: {
      authorization: `bearer ${params.jwt}`,
      "apns-topic": params.bundleId,
      "apns-push-type": "alert",
      "apns-priority": "10",
    },
    body: {
      aps: {
        alert,
        badge,
        sound: "default",
        "thread-id": params.conversation.conversation_id,
        category: params.target.can_quick_reply ? "CRM_INBOX_REPLY" : "CRM_INBOX_VIEW",
      },
      event_type: params.eventType,
      conversation_id: params.conversation.conversation_id,
      care_cycle_id: params.conversation.care_cycle_id,
      channel_kind: params.conversation.channel_kind,
      sender_name: senderName,
      sent_at: params.sentAt,
      unread_count: badge,
      can_quick_reply: params.target.can_quick_reply,
      server_host: params.serverHost,
    },
  };
}

function isFcmInvalidTokenResponse(status: number, rawBody: string): boolean {
  if (status === 410) return true;
  try {
    const parsed = JSON.parse(rawBody) as {
      error?: {
        status?: string;
        details?: Array<{ errorCode?: string }>;
      };
    };
    const errorCodes = (parsed.error?.details ?? [])
      .map((d) => d.errorCode)
      .filter((c): c is string => typeof c === "string");
    if (errorCodes.includes("UNREGISTERED")) return true;
    if (status === 404 && parsed.error?.status === "NOT_FOUND") return true;
  } catch {
    if (status === 404 && rawBody.includes("UNREGISTERED")) return true;
  }
  return false;
}

function isApnsInvalidTokenResponse(status: number, rawBody: string): {
  invalid: boolean;
  reason?: string;
} {
  let reason: string | undefined;
  try {
    const parsed = JSON.parse(rawBody) as { reason?: unknown };
    if (typeof parsed.reason === "string") reason = parsed.reason;
  } catch {
    // non-JSON response body
  }
  if (
    status === 410 ||
    reason === "BadDeviceToken" ||
    reason === "Unregistered"
  ) {
    return { invalid: true, reason };
  }
  return { invalid: false, reason };
}

export function defaultApnsHttp2Transport(
  input: ApnsTransportSendInput,
): Promise<ApnsTransportResult> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const session = http2.connect(input.authority);
    let req: http2.ClientHttp2Stream | null = null;

    const finish = (fn: () => void, forceDestroy = false) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (forceDestroy) {
        try {
          req?.destroy();
        } catch {
          // ignore destroy errors
        }
        try {
          session.destroy();
        } catch {
          // ignore destroy errors
        }
      } else {
        try {
          session.close();
        } catch {
          // ignore close errors
        }
      }
      fn();
    };

    const timer = setTimeout(() => {
      finish(() => reject(new Error("APNS_TIMEOUT")), true);
    }, input.timeoutMs);

    session.on("error", (err) => {
      finish(() => reject(err), true);
    });
    session.once("close", () => {
      finish(() => reject(new Error("APNS_SESSION_CLOSED")), true);
    });

    req = session.request({
      ":method": "POST",
      ":path": input.path,
      ...input.headers,
      "content-type": "application/json",
    });

    let status = 0;
    const chunks: Buffer[] = [];

    req.setTimeout(input.timeoutMs, () => {
      finish(() => reject(new Error("APNS_TIMEOUT")), true);
    });

    req.once("response", (responseHeaders) => {
      const rawStatus = responseHeaders[":status"];
      status = typeof rawStatus === "number" ? rawStatus : Number(rawStatus ?? 0);
    });
    req.on("data", (chunk: Buffer | string) => {
      chunks.push(typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk);
    });
    req.once("end", () => {
      finish(() => resolve({ status, body: Buffer.concat(chunks).toString("utf8") }), false);
    });
    req.on("error", (err) => {
      finish(() => reject(err), true);
    });
    req.once("close", () => {
      if (status > 0) {
        finish(() => resolve({ status, body: Buffer.concat(chunks).toString("utf8") }), false);
      } else {
        finish(() => reject(new Error("APNS_STREAM_CLOSED")), true);
      }
    });

    req.end(input.body, "utf8");
  });
}

async function sendToFcmDevice(params: {
  config: FcmConfig;
  accessToken: string;
  payload: FcmDataMessagePayload;
  fetchImpl: typeof fetch;
  timeoutMs: number;
}): Promise<SinglePushDeliveryOutcome> {
  try {
    const url = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(params.config.projectId)}/messages:send`;
    const res = await fetchWithTimeout(
      params.fetchImpl,
      url,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${params.accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(params.payload),
      },
      params.timeoutMs,
    );
    if (res.ok) {
      await res.body?.cancel().catch(() => {});
      return { ok: true, invalidToken: false, status: res.status };
    }
    const rawBody = await res.text().catch(() => "");
    return {
      ok: false,
      invalidToken: isFcmInvalidTokenResponse(res.status, rawBody),
      status: res.status,
      reason: rawBody.slice(0, 160),
    };
  } catch (err) {
    return {
      ok: false,
      invalidToken: false,
      reason: err instanceof Error ? err.message : "FCM_ERROR",
    };
  }
}

function apnsAuthorityForEnv(env: ApnsEnvironment): string {
  return env === "sandbox"
    ? "https://api.sandbox.push.apple.com"
    : "https://api.push.apple.com";
}

async function sendToApnsDevice(params: {
  token: string;
  apnsEnvironment: ApnsEnvironment;
  requestPayload: ApnsRequestPayload;
  transport: ApnsTransportFn;
  timeoutMs: number;
}): Promise<SinglePushDeliveryOutcome> {
  try {
    const result = await params.transport({
      authority: apnsAuthorityForEnv(params.apnsEnvironment),
      path: `/3/device/${encodeURIComponent(params.token)}`,
      headers: params.requestPayload.headers,
      body: JSON.stringify(params.requestPayload.body),
      timeoutMs: params.timeoutMs,
    });
    if (result.status >= 200 && result.status < 300) {
      return { ok: true, invalidToken: false, status: result.status };
    }
    const check = isApnsInvalidTokenResponse(result.status, result.body);
    return {
      ok: false,
      invalidToken: check.invalid,
      status: result.status,
      reason: check.reason,
    };
  } catch (err) {
    return {
      ok: false,
      invalidToken: false,
      reason: err instanceof Error ? err.message : "APNS_ERROR",
    };
  }
}

/**
 * Best-effort, fail-open push dispatcher for CRM Inbox events.
 * NEVER throws; no-ops cleanly when disabled or missing platform keys.
 */
export async function dispatchCrmInboxPush(
  input: DispatchCrmInboxPushInput,
  dependencies: PushSenderDependencies,
): Promise<DispatchCrmInboxPushResult> {
  const empty: DispatchCrmInboxPushResult = {
    enabled: false,
    attempted: 0,
    sent: 0,
    failed: 0,
    deactivated: 0,
  };

  try {
    const env = dependencies.env ?? process.env;
    if ((env.PUSH_NOTIFICATIONS_ENABLED ?? "").trim() !== "true") {
      return empty;
    }

    const fcmConfig = resolveFcmConfig(env);
    const apnsConfig = resolveApnsConfig(env);
    if (!fcmConfig && !apnsConfig) {
      return { ...empty, enabled: true };
    }

    const resolved = await dependencies.repository.resolveCrmInboxPushTargets({
      conversation_id: input.conversation_id,
      event_type: input.event_type,
      actor_app_user_id: input.actor_app_user_id ?? null,
    });
    if (!resolved.ok || !resolved.data.found || !resolved.data.conversation) {
      return { ...empty, enabled: true };
    }

    const { conversation, targets } = resolved.data;
    if (!Array.isArray(targets) || targets.length === 0) {
      return { ...empty, enabled: true };
    }

    const nowMs = dependencies.now?.() ?? Date.now();
    const timeoutMs = Math.min(
      DEFAULT_PUSH_TIMEOUT_MS,
      Math.max(50, dependencies.timeoutMs ?? DEFAULT_PUSH_TIMEOUT_MS),
    );
    const fetchImpl = dependencies.fetchImpl ?? fetch;
    const apnsTransport = dependencies.apnsTransport ?? defaultApnsHttp2Transport;
    const serverHost = resolvePushServerHost(env);
    const sentAt = input.sent_at ?? conversation.last_message_at ?? new Date(nowMs).toISOString();
    const rawPreview = input.message_preview ?? conversation.last_message_preview ?? "";

    const androidTargets = fcmConfig
      ? targets.filter((t) => t.platform === "android_fcm")
      : [];
    const iosTargets = apnsConfig
      ? targets.filter((t) => t.platform === "ios_apns")
      : [];

    let fcmAccessToken: string | null = null;
    if (fcmConfig && androidTargets.length > 0) {
      try {
        fcmAccessToken = await getFcmAccessToken(fcmConfig, fetchImpl, nowMs, timeoutMs);
      } catch {
        fcmAccessToken = null;
      }
    }

    let apnsJwt: string | null = null;
    if (apnsConfig && iosTargets.length > 0) {
      try {
        apnsJwt = getCachedApnsJwt(apnsConfig, nowMs);
      } catch {
        apnsJwt = null;
      }
    }

    const tasks: Array<Promise<{ token: string; outcome: SinglePushDeliveryOutcome }>> = [];

    if (fcmConfig && fcmAccessToken) {
      for (const target of androidTargets) {
        const payload = buildFcmDataPayload({
          target,
          conversation,
          eventType: input.event_type,
          messageId: input.message_id ?? null,
          messagePreview: rawPreview,
          sentAt,
          serverHost,
        });
        tasks.push(
          sendToFcmDevice({
            config: fcmConfig,
            accessToken: fcmAccessToken,
            payload,
            fetchImpl,
            timeoutMs,
          }).then((outcome) => ({ token: target.push_token, outcome })),
        );
      }
    }

    if (apnsConfig && apnsJwt) {
      for (const target of iosTargets) {
        const requestPayload = buildApnsRequestPayload({
          target,
          conversation,
          eventType: input.event_type,
          messagePreview: rawPreview,
          sentAt,
          serverHost,
          bundleId: apnsConfig.bundleId,
          jwt: apnsJwt,
        });
        tasks.push(
          sendToApnsDevice({
            token: target.push_token,
            apnsEnvironment: target.apns_environment,
            requestPayload,
            transport: apnsTransport,
            timeoutMs,
          }).then((outcome) => ({ token: target.push_token, outcome })),
        );
      }
    }

    const settled = await Promise.allSettled(tasks);
    let sent = 0;
    let failed = 0;
    const deadTokens: string[] = [];

    for (const item of settled) {
      if (item.status === "fulfilled" && item.value.outcome.ok) {
        sent += 1;
      } else {
        failed += 1;
        if (item.status === "fulfilled" && item.value.outcome.invalidToken) {
          deadTokens.push(item.value.token);
        }
      }
    }

    let deactivated = 0;
    if (deadTokens.length > 0) {
      try {
        const deactRes = await dependencies.repository.deactivatePushTokens(deadTokens);
        if (deactRes.ok) {
          deactivated = deactRes.data;
        }
      } catch {
        // fail-open
      }
    }

    return {
      enabled: true,
      attempted: tasks.length,
      sent,
      failed,
      deactivated,
    };
  } catch {
    return empty;
  }
}

export type GenericAndroidPushMessage = {
  token: string;
  data: Record<string, string>;
};

export type GenericIosPushMessage = {
  token: string;
  apnsEnvironment: ApnsEnvironment;
  body: Record<string, unknown>;
  apnsTopic?: string;
  pushType?: "alert" | "background";
  priority?: "10" | "5";
};

export type GenericPushDeliveryCallbackEntry = {
  token: string;
  platform: "android_fcm" | "ios_apns";
  outcome: SinglePushDeliveryOutcome;
};

export type DispatchGenericPushDependencies = {
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  apnsTransport?: ApnsTransportFn;
  now?: () => number;
  timeoutMs?: number;
  deactivateTokens?: (tokens: string[]) => Promise<unknown>;
  onDeliveryOutcome?: (entry: GenericPushDeliveryCallbackEntry) => void;
};

/**
 * Best-effort, fail-open generic push sender for non-CRM modules (e.g. Approval Hub).
 * Reuses FCM OAuth2 + APNs HTTP/2 JWT transport and dead-token cleanup.
 */
export async function dispatchGenericPushMessages(
  input: {
    androidMessages: GenericAndroidPushMessage[];
    iosMessages: GenericIosPushMessage[];
  },
  dependencies: DispatchGenericPushDependencies = {},
): Promise<DispatchCrmInboxPushResult> {
  const empty: DispatchCrmInboxPushResult = {
    enabled: false,
    attempted: 0,
    sent: 0,
    failed: 0,
    deactivated: 0,
  };

  try {
    const env = dependencies.env ?? process.env;
    if ((env.PUSH_NOTIFICATIONS_ENABLED ?? "").trim() !== "true") {
      return empty;
    }

    const fcmConfig = resolveFcmConfig(env);
    const apnsConfig = resolveApnsConfig(env);
    if (!fcmConfig && !apnsConfig) {
      return { ...empty, enabled: true };
    }

    const nowMs = dependencies.now?.() ?? Date.now();
    const timeoutMs = Math.min(
      DEFAULT_PUSH_TIMEOUT_MS,
      Math.max(50, dependencies.timeoutMs ?? DEFAULT_PUSH_TIMEOUT_MS),
    );
    const fetchImpl = dependencies.fetchImpl ?? fetch;
    const apnsTransport = dependencies.apnsTransport ?? defaultApnsHttp2Transport;

    let fcmAccessToken: string | null = null;
    if (fcmConfig && input.androidMessages.length > 0) {
      try {
        fcmAccessToken = await getFcmAccessToken(fcmConfig, fetchImpl, nowMs, timeoutMs);
      } catch {
        fcmAccessToken = null;
      }
    }

    let apnsJwt: string | null = null;
    if (apnsConfig && input.iosMessages.length > 0) {
      try {
        apnsJwt = getCachedApnsJwt(apnsConfig, nowMs);
      } catch {
        apnsJwt = null;
      }
    }

    const tasks: Array<
      Promise<{ token: string; platform: "android_fcm" | "ios_apns"; outcome: SinglePushDeliveryOutcome }>
    > = [];

    if (fcmConfig && fcmAccessToken) {
      for (const msg of input.androidMessages) {
        tasks.push(
          sendToFcmDevice({
            config: fcmConfig,
            accessToken: fcmAccessToken,
            payload: {
              message: {
                token: msg.token,
                android: { priority: "HIGH" },
                data: msg.data as FcmDataMessagePayload["message"]["data"],
              },
            },
            fetchImpl,
            timeoutMs,
          }).then((outcome) => ({ token: msg.token, platform: "android_fcm" as const, outcome })),
        );
      }
    }

    if (apnsConfig && apnsJwt) {
      for (const msg of input.iosMessages) {
        const resolvedTopic = msg.apnsTopic?.trim() || apnsConfig.bundleId;
        const requestPayload: ApnsRequestPayload = {
          headers: {
            authorization: `bearer ${apnsJwt}`,
            "apns-topic": resolvedTopic,
            "apns-push-type": msg.pushType ?? "alert",
            "apns-priority": msg.priority ?? "10",
          },
          body: msg.body,
        };
        tasks.push(
          sendToApnsDevice({
            token: msg.token,
            apnsEnvironment: msg.apnsEnvironment,
            requestPayload,
            transport: apnsTransport,
            timeoutMs,
          }).then((outcome) => ({ token: msg.token, platform: "ios_apns" as const, outcome })),
        );
      }
    }

    if (tasks.length === 0) {
      return { ...empty, enabled: true };
    }

    const settled = await Promise.allSettled(tasks);
    let sent = 0;
    let failed = 0;
    const deadTokens: string[] = [];

    for (const item of settled) {
      if (item.status === "fulfilled") {
        try {
          dependencies.onDeliveryOutcome?.(item.value);
        } catch {
          // fail-open
        }
      }
      if (item.status === "fulfilled" && item.value.outcome.ok) {
        sent += 1;
      } else {
        failed += 1;
        if (item.status === "fulfilled" && item.value.outcome.invalidToken) {
          deadTokens.push(item.value.token);
        }
      }
    }

    let deactivated = 0;
    if (deadTokens.length > 0 && dependencies.deactivateTokens) {
      try {
        await dependencies.deactivateTokens(deadTokens);
        deactivated = deadTokens.length;
      } catch {
        // fail-open
      }
    }

    return {
      enabled: true,
      attempted: tasks.length,
      sent,
      failed,
      deactivated,
    };
  } catch {
    return empty;
  }
}
