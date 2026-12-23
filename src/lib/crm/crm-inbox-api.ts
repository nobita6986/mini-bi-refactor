import "server-only";

import { createHash, timingSafeEqual } from "node:crypto";
import { verifyCronSecret } from "../auth/cron-auth.ts";
import type { DirectEntrySessionResult } from "../auth/direct-entry-session-core.ts";
import { isSameOriginAuthRequest } from "../auth/same-origin-auth-request.ts";
import { failJson, isUuid, noStoreJson } from "../http/direct-entry-api-guard.ts";
import {
  buildZnsTrackingId,
  isMockTransportAllowed,
  parseFacebookWebhookPayload,
  parseZaloOaWebhookPayload,
  refreshZaloOaToken,
  resolveVerifiedWebhookTrackingRef,
  sendChannelMessage,
  verifyMetaWebhookChallenge,
  verifyMetaWebhookSignature,
  verifyZaloOaWebhookSignature,
  type ParsedWebhookEvent,
} from "./crm-channel-adapters.ts";
import { normalizeCrmPhone } from "./crm-contract.ts";
import {
  crmInboxHttpStatusForError,
  parseAssignConversationBody,
  parseAttachPhoneBody,
  parseConversationThreadByIdRequest,
  parseConversationThreadQuery,
  parseListChannelsQuery,
  parseListConversationsQuery,
  parseListQuickRepliesQuery,
  parseSendConversationMessageBody,
  parseUpsertChannelAccountBody,
  parseZnsInviteBody,
  type CrmChannelCredentialInternal,
  type CrmInboxErrorCode,
  type InboxParseOutcome,
} from "./crm-inbox-contract.ts";
import type {
  CrmInboxRepoResult,
  CrmInboxRepository,
} from "./crm-inbox-repository.ts";
import type { CrmActorRef } from "./crm-repository.ts";
import {
  CrmTokenCryptoError,
  decryptChannelToken,
  encryptChannelToken,
  isChannelTokenCryptoConfigured,
} from "./crm-token-crypto.ts";
import type { PushDispatcherFn } from "../push/push-api.ts";
import type { PushRepository } from "../push/push-repository.ts";
import {
  dispatchCrmInboxPush,
  type DispatchCrmInboxPushInput,
} from "../push/push-sender.ts";

export const MAX_CRM_INBOX_JSON_BYTES = 32_768;
export const MAX_CRM_WEBHOOK_BODY_BYTES = 65_536;
export const MAX_CRM_CRON_BODY_BYTES = 4_096;
export const DEFAULT_ZALO_TOKEN_EXPIRING_MINUTES = 240;
export const CRM_WEBHOOK_MAX_AGE_MS = 10 * 60 * 1000;
export const CRM_WEBHOOK_MAX_FUTURE_SKEW_MS = 2 * 60 * 1000;

const DISALLOWED_AUTHORITY_HEADERS = [
  "x-app-user-id",
  "x-actor-id",
  "x-auth-subject",
  "x-user-id",
  "x-capabilities",
  "x-scope",
  "x-authority-source",
  "x-department-id",
  "x-department-key",
  "x-approver-id",
] as const;

export type CrmInboxApiDependencies = {
  resolveSession(): Promise<DirectEntrySessionResult>;
  repository: CrmInboxRepository;
  pushRepository?: PushRepository;
  dispatchPush?: PushDispatcherFn;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  now?: () => Date;
};

export type CrmWebhookApiDependencies = {
  repository: CrmInboxRepository;
  pushRepository?: PushRepository;
  dispatchPush?: PushDispatcherFn;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  now?: () => Date;
};

export type CrmChannelTokensCronDependencies = {
  repository: CrmInboxRepository;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  now?: () => Date;
};

function crmInboxError(code: CrmInboxErrorCode): Response {
  return failJson(code, crmInboxHttpStatusForError(code));
}

function crmInboxOk<T>(data: T, status = 200): Response {
  return noStoreJson({ ok: true, data }, status);
}

async function triggerBestEffortCrmPush(
  event: DispatchCrmInboxPushInput,
  dependencies: {
    pushRepository?: PushRepository;
    dispatchPush?: PushDispatcherFn;
    env?: NodeJS.ProcessEnv;
    fetchImpl?: typeof fetch;
    now?: () => Date;
  },
): Promise<void> {
  try {
    if (dependencies.dispatchPush) {
      await dependencies.dispatchPush(event);
      return;
    }
    if (!dependencies.pushRepository) return;
    await dispatchCrmInboxPush(event, {
      repository: dependencies.pushRepository,
      env: dependencies.env,
      fetchImpl: dependencies.fetchImpl,
      now: dependencies.now ? () => dependencies.now!().getTime() : undefined,
    });
  } catch {
    // Fail-open: push dispatch must never break CRM webhooks or agent replies.
  }
}

function fallbackPreviewForWebhookEvent(event: ParsedWebhookEvent): string {
  if (typeof event.body_text === "string" && event.body_text.trim().length > 0) {
    return event.body_text;
  }
  switch (event.content_type) {
    case "IMAGE":
      return "[Hình ảnh]";
    case "FILE":
      return "[Tệp đính kèm]";
    case "STICKER":
      return "[Nhãn dán]";
    case "POSTBACK":
      return "[Tương tác nút bấm]";
    default:
      return "[Tin nhắn]";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function constantTimeStringEqual(provided: string, expected: string): boolean {
  const providedDigest = createHash("sha256").update(provided, "utf8").digest();
  const expectedDigest = createHash("sha256").update(expected, "utf8").digest();
  return timingSafeEqual(providedDigest, expectedDigest);
}

function hasDisallowedAuthorityHeaders(request: Request): boolean {
  for (const headerName of DISALLOWED_AUTHORITY_HEADERS) {
    if (request.headers.get(headerName) !== null) {
      return true;
    }
  }
  return false;
}

function parseRequestUrl(request: Request): URL | null {
  try {
    return new URL(request.url);
  } catch {
    return null;
  }
}

function checkBaseGuards(
  request: Request,
  enabledFlag: string | undefined,
  requireSameOrigin: boolean,
): Response | null {
  if (enabledFlag !== "true") return crmInboxError("NOT_FOUND");
  if (hasDisallowedAuthorityHeaders(request)) {
    return crmInboxError("DISALLOWED_AUTHORITY_HEADER");
  }
  if (requireSameOrigin && !isSameOriginAuthRequest(request)) {
    return crmInboxError("CSRF_ORIGIN_MISMATCH");
  }
  return null;
}

async function resolveCrmActor(
  dependencies: CrmInboxApiDependencies,
): Promise<{ ok: true; actor: CrmActorRef } | { ok: false; response: Response }> {
  let session: DirectEntrySessionResult;
  try {
    session = await dependencies.resolveSession();
  } catch {
    return { ok: false, response: crmInboxError("CRM_UNAVAILABLE") };
  }

  if (!session.actor.ok) {
    return {
      ok: false,
      response:
        session.actor.reason === "UNAUTHENTICATED"
          ? crmInboxError("UNAUTHENTICATED")
          : crmInboxError("ACTOR_NOT_AVAILABLE"),
    };
  }

  const actor = session.actor.actor;
  if (
    !actor ||
    actor.enabled !== true ||
    actor.partner_account !== undefined ||
    actor.worker_account !== undefined ||
    !isUuid(actor.auth_subject) ||
    !isUuid(actor.app_user_id)
  ) {
    return { ok: false, response: crmInboxError("ACTOR_NOT_AVAILABLE") };
  }

  return {
    ok: true,
    actor: {
      auth_subject: actor.auth_subject.toLowerCase(),
      app_user_id: actor.app_user_id.toLowerCase(),
    },
  };
}

async function readBoundedRawText(
  request: Request,
  maxBytes: number,
  options: { allowEmpty?: boolean } = {},
): Promise<{ ok: true; rawText: string } | { ok: false; response: Response }> {
  const contentLength = request.headers.get("content-length");
  if (contentLength !== null) {
    const trimmed = contentLength.trim();
    if (!/^\d+$/.test(trimmed)) {
      return { ok: false, response: crmInboxError("INVALID_JSON") };
    }
    const declared = Number(trimmed);
    if (!Number.isSafeInteger(declared) || declared < 0) {
      return { ok: false, response: crmInboxError("INVALID_JSON") };
    }
    if (declared > maxBytes) {
      return { ok: false, response: crmInboxError("PAYLOAD_TOO_LARGE") };
    }
    if (declared === 0 && options.allowEmpty) {
      return { ok: true, rawText: "" };
    }
  }

  if (!request.body) {
    return options.allowEmpty
      ? { ok: true, rawText: "" }
      : { ok: false, response: crmInboxError("INVALID_JSON") };
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel();
        return { ok: false, response: crmInboxError("PAYLOAD_TOO_LARGE") };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, response: crmInboxError("INVALID_JSON") };
  } finally {
    reader.releaseLock();
  }

  if (totalBytes === 0) {
    return options.allowEmpty
      ? { ok: true, rawText: "" }
      : { ok: false, response: crmInboxError("INVALID_JSON") };
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }

  try {
    const rawText = new TextDecoder("utf-8", { fatal: true }).decode(combined);
    if (rawText.trim().length === 0) {
      return options.allowEmpty
        ? { ok: true, rawText: "" }
        : { ok: false, response: crmInboxError("INVALID_JSON") };
    }
    return { ok: true, rawText };
  } catch {
    return { ok: false, response: crmInboxError("INVALID_JSON") };
  }
}

async function readBoundedJsonBody(
  request: Request,
  maxBytes = MAX_CRM_INBOX_JSON_BYTES,
  options: { allowEmpty?: boolean } = {},
): Promise<{ ok: true; value: unknown } | { ok: false; response: Response }> {
  const raw = await readBoundedRawText(request, maxBytes, options);
  if (!raw.ok) return raw;
  if (raw.rawText.length === 0) {
    return { ok: true, value: undefined };
  }
  try {
    return { ok: true, value: JSON.parse(raw.rawText) as unknown };
  } catch {
    return { ok: false, response: crmInboxError("INVALID_JSON") };
  }
}

async function runInboxGet<Q, R>(
  request: Request,
  enabledFlag: string | undefined,
  dependencies: CrmInboxApiDependencies,
  parseQuery: (url: URL) => InboxParseOutcome<Q>,
  execute: (actor: CrmActorRef, query: Q) => Promise<CrmInboxRepoResult<R>>,
): Promise<Response> {
  const guardError = checkBaseGuards(request, enabledFlag, false);
  if (guardError) return guardError;

  const url = parseRequestUrl(request);
  if (!url) return crmInboxError("INVALID_QUERY");
  const parsed = parseQuery(url);
  if (!parsed.ok) return crmInboxError(parsed.code);

  const resolvedActor = await resolveCrmActor(dependencies);
  if (!resolvedActor.ok) return resolvedActor.response;

  const outcome = await execute(resolvedActor.actor, parsed.data);
  if (!outcome.ok) return crmInboxError(outcome.code);
  return crmInboxOk(outcome.data);
}

function resolveChannelAccessToken(
  account: CrmChannelCredentialInternal,
  env: NodeJS.ProcessEnv,
): { ok: true; accessToken: string } | { ok: false; code: CrmInboxErrorCode } {
  const mockAllowed = isMockTransportAllowed(env);
  if (!account.encrypted_access_token) {
    return mockAllowed
      ? { ok: true, accessToken: "" }
      : { ok: false, code: "CHANNEL_TOKEN_MISSING" };
  }

  if (mockAllowed && !isChannelTokenCryptoConfigured(env.CRM_CHANNEL_TOKEN_ENCRYPTION_KEY)) {
    return { ok: true, accessToken: "" };
  }

  try {
    const accessToken = decryptChannelToken(
      account.encrypted_access_token,
      env.CRM_CHANNEL_TOKEN_ENCRYPTION_KEY,
    );
    return { ok: true, accessToken };
  } catch (err) {
    if (mockAllowed) {
      return { ok: true, accessToken: "" };
    }
    if (err instanceof CrmTokenCryptoError) {
      return { ok: false, code: err.code };
    }
    return { ok: false, code: "CRM_TOKEN_DECRYPT_FAILED" };
  }
}

function buildFailedAttemptIdempotencyKey(baseKey: string, now?: Date): string {
  const stamp = (now?.getTime() ?? Date.now()).toString(36);
  return `${baseKey.slice(0, 108)}:fail:${stamp}`;
}

function canonicalizeTemplateData(
  record: Record<string, string | number | boolean>,
): Array<[string, string | number | boolean]> {
  return Object.keys(record)
    .sort()
    .map((key) => [key, record[key]]);
}

function buildOutboundMessageFingerprint(input: {
  conversation_id: string;
  content_type: string;
  body_text: string;
}): string {
  return createHash("sha256")
    .update(
      JSON.stringify({
        sender_kind: "OUTBOUND_AGENT",
        content_type: input.content_type,
        conversation_id: input.conversation_id,
        body_text: input.body_text,
      }),
      "utf8",
    )
    .digest("hex");
}

function buildZnsInviteFingerprint(input: {
  care_cycle_id: string | null;
  contact_id: string | null;
  channel_account_id: string | null;
  phone: string;
  template_data: Record<string, string | number | boolean>;
}): string {
  return createHash("sha256")
    .update(
      JSON.stringify({
        sender_kind: "OUTBOUND_ZNS",
        content_type: "ZNS_INVITE",
        care_cycle_id: input.care_cycle_id,
        contact_id: input.contact_id,
        channel_account_id: input.channel_account_id,
        phone: input.phone,
        template_data: canonicalizeTemplateData(input.template_data),
      }),
      "utf8",
    )
    .digest("hex");
}

function stripInternalReplayFields<T extends Record<string, unknown>>(
  payload: T,
): Omit<T, "pre_send_fingerprint"> {
  const copy = { ...payload };
  delete copy.pre_send_fingerprint;
  return copy;
}

async function checkOutboundIdempotencyReplay(
  repository: CrmInboxRepository,
  actor: CrmActorRef,
  idempotencyKey: string,
  expectedFingerprint: string,
  matchesLegacyPayload: (
    payload: Record<string, unknown>,
    messageBodyText: string | null,
  ) => boolean,
): Promise<{ ok: true } | { ok: false; response: Response }> {
  const peekRes = await repository.peekIdempotency({
    authSubject: actor.auth_subject,
    appUserId: actor.app_user_id,
    operationName: "RECORD_OUTBOUND_MESSAGE",
    idempotencyKey,
  });
  if (!peekRes.ok) {
    return { ok: false, response: crmInboxError(peekRes.code) };
  }
  if (!peekRes.data.found) {
    return { ok: true };
  }
  const storedPayload = peekRes.data.response_payload;
  if (!isRecord(storedPayload)) {
    return { ok: false, response: crmInboxError("IDEMPOTENCY_CONFLICT") };
  }
  const storedFingerprint =
    typeof storedPayload.pre_send_fingerprint === "string" &&
    storedPayload.pre_send_fingerprint.trim().length > 0
      ? storedPayload.pre_send_fingerprint.trim()
      : null;

  const matched =
    storedFingerprint !== null
      ? storedFingerprint === expectedFingerprint
      : matchesLegacyPayload(storedPayload, peekRes.data.message_body_text ?? null);

  if (!matched) {
    return { ok: false, response: crmInboxError("IDEMPOTENCY_CONFLICT") };
  }
  return {
    ok: false,
    response: crmInboxOk({ ...stripInternalReplayFields(storedPayload), replayed: true }, 200),
  };
}

function mapAdapterFailureCode(errorCode: string): CrmInboxErrorCode {
  switch (errorCode) {
    case "CHANNEL_WINDOW_EXPIRED":
      return "CRM_WINDOW_EXPIRED";
    case "CHANNEL_TOKEN_MISSING":
      return "CHANNEL_TOKEN_MISSING";
    case "ZALO_CS_SEND_FAILED":
      return "ZALO_CS_SEND_FAILED";
    case "ZALO_ZNS_SEND_FAILED":
      return "ZALO_ZNS_SEND_FAILED";
    case "FACEBOOK_SEND_FAILED":
      return "FACEBOOK_SEND_FAILED";
    case "CHANNEL_TRANSPORT_ERROR":
      return "CHANNEL_TRANSPORT_ERROR";
    case "INVALID_PHONE":
    case "INVALID_TEMPLATE_ID":
    case "INVALID_TRACKING_ID":
    case "INVALID_MESSAGE_INPUT":
      return "CRM_VALIDATION_ERROR";
    default:
      return "CHANNEL_SEND_FAILED";
  }
}

// =============================================================================
// 1-2. Channel Accounts (GET / POST /api/crm/channels)
// =============================================================================

export function handleGetCrmChannels(
  request: Request,
  enabledFlag: string | undefined,
  dependencies: CrmInboxApiDependencies,
): Promise<Response> {
  return runInboxGet(
    request,
    enabledFlag,
    dependencies,
    (url) => parseListChannelsQuery(url.searchParams),
    (actor, query) =>
      dependencies.repository.listChannelAccounts({ ...actor, ...query }),
  );
}

export async function handlePostCrmChannels(
  request: Request,
  enabledFlag: string | undefined,
  dependencies: CrmInboxApiDependencies,
): Promise<Response> {
  const guardError = checkBaseGuards(request, enabledFlag, true);
  if (guardError) return guardError;

  const url = parseRequestUrl(request);
  if (!url) return crmInboxError("INVALID_QUERY");
  if (!url.searchParams.keys().next().done) return crmInboxError("INVALID_QUERY");

  const resolvedActor = await resolveCrmActor(dependencies);
  if (!resolvedActor.ok) return resolvedActor.response;

  const bodyResult = await readBoundedJsonBody(request);
  if (!bodyResult.ok) return bodyResult.response;

  const parsed = parseUpsertChannelAccountBody(
    bodyResult.value,
    request.headers.get("idempotency-key"),
  );
  if (!parsed.ok) return crmInboxError(parsed.code);

  // Enforce CRM_ADMIN / Full Admin before attempting token encryption so non-admins cannot probe crypto config.
  const accessOutcome = await dependencies.repository.getActorAccess(resolvedActor.actor);
  if (!accessOutcome.ok) return crmInboxError(accessOutcome.code);
  if (!accessOutcome.data.can_admin_crm) return crmInboxError("CRM_FORBIDDEN");

  const env = dependencies.env ?? process.env;
  let encryptedAccessToken: string | null = null;
  let encryptedRefreshToken: string | null = null;

  try {
    if (parsed.data.access_token !== null) {
      encryptedAccessToken = encryptChannelToken(
        parsed.data.access_token,
        env.CRM_CHANNEL_TOKEN_ENCRYPTION_KEY,
      );
    }
    if (parsed.data.refresh_token !== null) {
      encryptedRefreshToken = encryptChannelToken(
        parsed.data.refresh_token,
        env.CRM_CHANNEL_TOKEN_ENCRYPTION_KEY,
      );
    }
  } catch (err) {
    if (err instanceof CrmTokenCryptoError) {
      return crmInboxError(err.code);
    }
    return crmInboxError("CRM_TOKEN_CRYPTO_NOT_CONFIGURED");
  }

  const outcome = await dependencies.repository.upsertChannelAccount({
    ...resolvedActor.actor,
    channel_account_id: parsed.data.channel_account_id,
    expected_version: parsed.data.expected_version,
    channel_kind: parsed.data.channel_kind,
    external_account_id: parsed.data.external_account_id,
    display_name: parsed.data.display_name,
    app_id: parsed.data.app_id,
    bot_app_id: parsed.data.bot_app_id,
    encrypted_access_token: encryptedAccessToken,
    encrypted_refresh_token: encryptedRefreshToken,
    token_expires_at: parsed.data.token_expires_at,
    refresh_expires_at: parsed.data.refresh_expires_at,
    zns_invite_template_id: parsed.data.zns_invite_template_id,
    oa_public_url: parsed.data.oa_public_url,
    branch_id: parsed.data.branch_id,
    routing_mode: parsed.data.routing_mode,
    custom_pool_user_ids: parsed.data.custom_pool_user_ids,
    route_by_project_branch: parsed.data.route_by_project_branch,
    default_project_id: parsed.data.default_project_id,
    active: parsed.data.active,
    idempotency_key: parsed.data.idempotency_key,
  });

  if (!outcome.ok) return crmInboxError(outcome.code);
  return crmInboxOk(outcome.data, 200);
}

// =============================================================================
// 3-5. Conversations List & Threads
// =============================================================================

export function handleGetCrmInboxConversations(
  request: Request,
  enabledFlag: string | undefined,
  dependencies: CrmInboxApiDependencies,
): Promise<Response> {
  return runInboxGet(
    request,
    enabledFlag,
    dependencies,
    (url) => parseListConversationsQuery(url.searchParams),
    (actor, query) =>
      dependencies.repository.listConversations({ ...actor, ...query }),
  );
}

export function handleGetCrmInboxConversationThread(
  request: Request,
  conversationId: string,
  enabledFlag: string | undefined,
  dependencies: CrmInboxApiDependencies,
): Promise<Response> {
  return runInboxGet(
    request,
    enabledFlag,
    dependencies,
    (url) => parseConversationThreadByIdRequest(conversationId, url.searchParams),
    (actor, parsed) =>
      dependencies.repository.getConversationThread({
        ...actor,
        conversation_id: parsed.conversation_id,
        care_cycle_id: null,
        contact_id: null,
        limit: parsed.limit,
      }),
  );
}

export function handleGetCrmInboxThreadLookup(
  request: Request,
  enabledFlag: string | undefined,
  dependencies: CrmInboxApiDependencies,
): Promise<Response> {
  return runInboxGet(
    request,
    enabledFlag,
    dependencies,
    (url) => parseConversationThreadQuery(url.searchParams),
    (actor, parsed) =>
      dependencies.repository.getConversationThread({
        ...actor,
        conversation_id: null,
        care_cycle_id: parsed.care_cycle_id,
        contact_id: parsed.contact_id,
        limit: parsed.limit,
      }),
  );
}

// =============================================================================
// 6. Outbound Agent Reply (POST /api/crm/inbox/conversations/[id]/messages)
// =============================================================================

export async function handlePostCrmInboxConversationMessage(
  request: Request,
  conversationId: string,
  enabledFlag: string | undefined,
  dependencies: CrmInboxApiDependencies,
): Promise<Response> {
  const guardError = checkBaseGuards(request, enabledFlag, true);
  if (guardError) return guardError;

  const url = parseRequestUrl(request);
  if (!url) return crmInboxError("INVALID_QUERY");
  if (!url.searchParams.keys().next().done) return crmInboxError("INVALID_QUERY");

  const resolvedActor = await resolveCrmActor(dependencies);
  if (!resolvedActor.ok) return resolvedActor.response;

  const bodyResult = await readBoundedJsonBody(request);
  if (!bodyResult.ok) return bodyResult.response;

  const parsed = parseSendConversationMessageBody(
    conversationId,
    bodyResult.value,
    request.headers.get("idempotency-key"),
  );
  if (!parsed.ok) return crmInboxError(parsed.code);

  const threadRes = await dependencies.repository.getConversationThread({
    ...resolvedActor.actor,
    conversation_id: parsed.data.conversation_id,
    care_cycle_id: null,
    contact_id: null,
    limit: 1,
  });
  if (!threadRes.ok) return crmInboxError(threadRes.code);

  const thread = threadRes.data;
  if (!thread.conversation) return crmInboxError("CONVERSATION_NOT_FOUND");
  // SEC-03: Fail-closed before external send: require unmasked ownership AND an active ASSIGNED cycle.
  if (thread.phone_masked || thread.cycle?.queue_state !== "ASSIGNED") {
    return crmInboxError("CRM_FORBIDDEN");
  }

  const expectedFingerprint = buildOutboundMessageFingerprint({
    conversation_id: parsed.data.conversation_id,
    content_type: parsed.data.content_type,
    body_text: parsed.data.body_text,
  });
  const replayCheck = await checkOutboundIdempotencyReplay(
    dependencies.repository,
    resolvedActor.actor,
    parsed.data.idempotency_key,
    expectedFingerprint,
    (payload, messageBodyText) => {
      if (payload.sender_kind !== "OUTBOUND_AGENT") return false;
      if (payload.content_type !== parsed.data.content_type) return false;
      if (payload.conversation_id !== parsed.data.conversation_id) return false;
      if (
        typeof payload.contact_id === "string" &&
        payload.contact_id !== thread.conversation?.contact_id
      ) {
        return false;
      }
      if (
        typeof messageBodyText === "string" &&
        messageBodyText.trim() !== parsed.data.body_text
      ) {
        return false;
      }
      if (
        typeof payload.body_text === "string" &&
        payload.body_text.trim() !== parsed.data.body_text
      ) {
        return false;
      }
      return true;
    },
  );
  if (!replayCheck.ok) return replayCheck.response;

  if (!thread.free_window_open && !thread.api_window_open) {
    return crmInboxError("CRM_WINDOW_EXPIRED");
  }

  const credRes = await dependencies.repository.getChannelCredentialsInternal({
    channel_account_id: thread.conversation.channel_account_id,
  });
  if (!credRes.ok) return crmInboxError(credRes.code);

  const account = credRes.data.items.find(
    (item) => item.channel_account_id === thread.conversation?.channel_account_id,
  );
  if (!account) return crmInboxError("CHANNEL_ACCOUNT_NOT_FOUND");
  if (!account.active) return crmInboxError("CHANNEL_INACTIVE");

  const env = dependencies.env ?? process.env;
  const tokenRes = resolveChannelAccessToken(account, env);
  if (!tokenRes.ok) return crmInboxError(tokenRes.code);

  const now = dependencies.now?.();
  const sendResult =
    account.channel_kind === "FACEBOOK_PAGE"
      ? await sendChannelMessage({
          channel_kind: "FACEBOOK_PAGE",
          pageId: account.external_account_id,
          accessToken: tokenRes.accessToken,
          externalUserId: thread.conversation.external_user_id,
          text: parsed.data.body_text,
          lastInboundAt: thread.conversation.last_customer_message_at,
          idempotencyKey: parsed.data.idempotency_key,
          now,
          env,
          fetchImpl: dependencies.fetchImpl,
        })
      : await sendChannelMessage({
          channel_kind: "ZALO_OA",
          mode: "CS",
          accessToken: tokenRes.accessToken,
          externalUserId: thread.conversation.external_user_id,
          text: parsed.data.body_text,
          lastInboundAt: thread.conversation.last_customer_message_at,
          idempotencyKey: parsed.data.idempotency_key,
          now,
          env,
          fetchImpl: dependencies.fetchImpl,
        });

  if (!sendResult.ok) {
    const mappedCode = mapAdapterFailureCode(sendResult.error_code);
    if (mappedCode === "CRM_WINDOW_EXPIRED") {
      return crmInboxError("CRM_WINDOW_EXPIRED");
    }
    await dependencies.repository.recordOutboundMessage({
      ...resolvedActor.actor,
      conversation_id: parsed.data.conversation_id,
      care_cycle_id: thread.conversation.care_cycle_id,
      contact_id: thread.conversation.contact_id,
      channel_account_id: account.channel_account_id,
      sender_kind: "OUTBOUND_AGENT",
      content_type: parsed.data.content_type,
      body_text: parsed.data.body_text,
      provider_msg_id: null,
      attachment_meta: {},
      delivery_status: "FAILED",
      error_code: mappedCode,
      idempotency_key: buildFailedAttemptIdempotencyKey(parsed.data.idempotency_key, now),
    });
    return crmInboxError(mappedCode);
  }

  const attachmentMeta: Record<string, unknown> = {
    pre_send_fingerprint: expectedFingerprint,
  };
  if (sendResult.mocked) attachmentMeta.mocked = true;
  if (sendResult.messaging_type) attachmentMeta.messaging_type = sendResult.messaging_type;
  if (sendResult.tag) attachmentMeta.tag = sendResult.tag;

  const recordRes = await dependencies.repository.recordOutboundMessage({
    ...resolvedActor.actor,
    conversation_id: parsed.data.conversation_id,
    care_cycle_id: thread.conversation.care_cycle_id,
    contact_id: thread.conversation.contact_id,
    channel_account_id: account.channel_account_id,
    sender_kind: "OUTBOUND_AGENT",
    content_type: parsed.data.content_type,
    body_text: parsed.data.body_text,
    provider_msg_id: sendResult.provider_msg_id,
    attachment_meta: attachmentMeta,
    delivery_status: "SENT",
    error_code: null,
    idempotency_key: parsed.data.idempotency_key,
  });
  if (!recordRes.ok) return crmInboxError(recordRes.code);

  if (recordRes.data.delivery_status !== "FAILED" && recordRes.data.replayed !== true) {
    if (dependencies.pushRepository) {
      try {
        await dependencies.pushRepository.markConversationRead({
          ...resolvedActor.actor,
          conversation_id: parsed.data.conversation_id,
          read_through_at: recordRes.data.created_at ?? null,
        });
      } catch {
        // Fail-open: read watermark sync must not break outbound message response.
      }
    }
    await triggerBestEffortCrmPush(
      {
        event_type: "crm_inbox_sync",
        conversation_id: parsed.data.conversation_id,
        actor_app_user_id: resolvedActor.actor.app_user_id,
        sent_at: recordRes.data.created_at ?? (now ?? new Date()).toISOString(),
      },
      dependencies,
    );
  }

  const status = recordRes.data.replayed === true ? 200 : 201;
  return crmInboxOk(
    {
      ...stripInternalReplayFields(recordRes.data),
      provider_msg_id: sendResult.provider_msg_id,
      mocked: sendResult.mocked,
      ...(sendResult.messaging_type ? { messaging_type: sendResult.messaging_type } : {}),
      ...(sendResult.tag ? { tag: sendResult.tag } : {}),
    },
    status,
  );
}

// =============================================================================
// 7-8. Assign / Claim & Attach Phone
// =============================================================================

export async function handlePostCrmInboxConversationAssign(
  request: Request,
  conversationId: string,
  enabledFlag: string | undefined,
  dependencies: CrmInboxApiDependencies,
): Promise<Response> {
  const guardError = checkBaseGuards(request, enabledFlag, true);
  if (guardError) return guardError;

  const url = parseRequestUrl(request);
  if (!url) return crmInboxError("INVALID_QUERY");
  if (!url.searchParams.keys().next().done) return crmInboxError("INVALID_QUERY");

  const resolvedActor = await resolveCrmActor(dependencies);
  if (!resolvedActor.ok) return resolvedActor.response;

  const bodyResult = await readBoundedJsonBody(request);
  if (!bodyResult.ok) return bodyResult.response;

  const parsed = parseAssignConversationBody(
    conversationId,
    bodyResult.value,
    request.headers.get("idempotency-key"),
  );
  if (!parsed.ok) return crmInboxError(parsed.code);

  const outcome = await dependencies.repository.assignOrClaimConversation({
    ...resolvedActor.actor,
    ...parsed.data,
  });
  if (!outcome.ok) return crmInboxError(outcome.code);

  if (outcome.data.replayed !== true && typeof outcome.data.conversation_id === "string") {
    await triggerBestEffortCrmPush(
      {
        event_type: "crm_inbox_assigned",
        conversation_id: outcome.data.conversation_id,
        actor_app_user_id: resolvedActor.actor.app_user_id,
        sent_at: (dependencies.now?.() ?? new Date()).toISOString(),
      },
      dependencies,
    );
  }

  return crmInboxOk(outcome.data, 200);
}

export async function handlePostCrmInboxConversationAttachPhone(
  request: Request,
  conversationId: string,
  enabledFlag: string | undefined,
  dependencies: CrmInboxApiDependencies,
): Promise<Response> {
  const guardError = checkBaseGuards(request, enabledFlag, true);
  if (guardError) return guardError;

  const url = parseRequestUrl(request);
  if (!url) return crmInboxError("INVALID_QUERY");
  if (!url.searchParams.keys().next().done) return crmInboxError("INVALID_QUERY");

  const resolvedActor = await resolveCrmActor(dependencies);
  if (!resolvedActor.ok) return resolvedActor.response;

  const bodyResult = await readBoundedJsonBody(request);
  if (!bodyResult.ok) return bodyResult.response;

  const parsed = parseAttachPhoneBody(
    conversationId,
    bodyResult.value,
    request.headers.get("idempotency-key"),
  );
  if (!parsed.ok) return crmInboxError(parsed.code);

  const outcome = await dependencies.repository.attachPhoneToSocialContact({
    ...resolvedActor.actor,
    ...parsed.data,
  });
  if (!outcome.ok) return crmInboxError(outcome.code);
  return crmInboxOk(outcome.data, 200);
}

// =============================================================================
// 9. ZNS Invite (POST /api/crm/inbox/zns-invite)
// =============================================================================

export async function handlePostCrmInboxZnsInvite(
  request: Request,
  enabledFlag: string | undefined,
  dependencies: CrmInboxApiDependencies,
): Promise<Response> {
  const guardError = checkBaseGuards(request, enabledFlag, true);
  if (guardError) return guardError;

  const url = parseRequestUrl(request);
  if (!url) return crmInboxError("INVALID_QUERY");
  if (!url.searchParams.keys().next().done) return crmInboxError("INVALID_QUERY");

  const resolvedActor = await resolveCrmActor(dependencies);
  if (!resolvedActor.ok) return resolvedActor.response;

  const bodyResult = await readBoundedJsonBody(request);
  if (!bodyResult.ok) return bodyResult.response;

  const parsed = parseZnsInviteBody(
    bodyResult.value,
    request.headers.get("idempotency-key"),
  );
  if (!parsed.ok) return crmInboxError(parsed.code);

  // Authorized lookup enforces actor RBAC and phone visibility before touching Zalo ZNS.
  const threadRes = await dependencies.repository.getConversationThread({
    ...resolvedActor.actor,
    conversation_id: null,
    care_cycle_id: parsed.data.care_cycle_id,
    contact_id: parsed.data.contact_id,
    limit: 1,
  });
  if (!threadRes.ok) return crmInboxError(threadRes.code);

  const thread = threadRes.data;
  // SEC-03: Require active ASSIGNED cycle and non-DNC contact before calling paid ZNS transport.
  if (
    thread.phone_masked ||
    thread.cycle?.queue_state !== "ASSIGNED" ||
    thread.contact?.do_not_contact === true
  ) {
    return crmInboxError("CRM_FORBIDDEN");
  }

  const authorizedPhones = new Set<string>();
  if (thread.contact.primary_phone) {
    const normalizedPrimary = normalizeCrmPhone(thread.contact.primary_phone);
    if (normalizedPrimary) authorizedPhones.add(normalizedPrimary);
  }
  for (const entry of thread.contact.phones ?? []) {
    if (entry.active === false) continue;
    const normalized = normalizeCrmPhone(entry.phone_normalized);
    if (normalized) authorizedPhones.add(normalized);
  }

  let recipientPhone: string | null;
  if (parsed.data.phone !== null) {
    if (!authorizedPhones.has(parsed.data.phone)) {
      return crmInboxError("CRM_FORBIDDEN");
    }
    recipientPhone = parsed.data.phone;
  } else {
    recipientPhone =
      (thread.contact.primary_phone
        ? normalizeCrmPhone(thread.contact.primary_phone)
        : null) ??
      authorizedPhones.values().next().value ??
      null;
  }
  if (!recipientPhone) return crmInboxError("ZNS_PHONE_NOT_AVAILABLE");

  const resolvedCareCycleId = thread.cycle?.care_cycle_id ?? parsed.data.care_cycle_id;
  const resolvedContactId = thread.contact.contact_id ?? parsed.data.contact_id;
  const expectedFingerprint = buildZnsInviteFingerprint({
    care_cycle_id: resolvedCareCycleId,
    contact_id: resolvedContactId,
    channel_account_id: parsed.data.channel_account_id,
    phone: recipientPhone,
    template_data: parsed.data.template_data,
  });

  const replayCheck = await checkOutboundIdempotencyReplay(
    dependencies.repository,
    resolvedActor.actor,
    parsed.data.idempotency_key,
    expectedFingerprint,
    (payload) => {
      if (payload.sender_kind !== "OUTBOUND_ZNS") return false;
      if (payload.content_type !== "ZNS_INVITE") return false;
      if ((payload.care_cycle_id ?? null) !== (resolvedCareCycleId ?? null)) return false;
      if ((payload.contact_id ?? null) !== (resolvedContactId ?? null)) return false;
      if (
        parsed.data.channel_account_id &&
        typeof payload.channel_account_id === "string" &&
        payload.channel_account_id !== parsed.data.channel_account_id
      ) {
        return false;
      }
      return true;
    },
  );
  if (!replayCheck.ok) return replayCheck.response;

  const credRes = await dependencies.repository.getChannelCredentialsInternal({
    channel_account_id: parsed.data.channel_account_id,
    channel_kind: "ZALO_OA",
  });
  if (!credRes.ok) return crmInboxError(credRes.code);

  let account: CrmChannelCredentialInternal | undefined;
  if (parsed.data.channel_account_id) {
    account = credRes.data.items.find(
      (item) =>
        item.channel_account_id === parsed.data.channel_account_id &&
        item.channel_kind === "ZALO_OA",
    );
    if (!account) return crmInboxError("CHANNEL_ACCOUNT_NOT_FOUND");
    if (!account.active) return crmInboxError("CHANNEL_INACTIVE");
  } else {
    const activeZalo = credRes.data.items.filter(
      (item) => item.active && item.channel_kind === "ZALO_OA",
    );
    account =
      activeZalo.find((item) => Boolean(item.zns_invite_template_id?.trim())) ??
      activeZalo[0];
    if (!account) return crmInboxError("CHANNEL_ACCOUNT_NOT_FOUND");
  }

  const templateId = account.zns_invite_template_id?.trim() ?? "";
  if (!templateId) return crmInboxError("ZNS_TEMPLATE_NOT_CONFIGURED");

  const env = dependencies.env ?? process.env;
  const tokenRes = resolveChannelAccessToken(account, env);
  if (!tokenRes.ok) return crmInboxError(tokenRes.code);

  const trackingId = buildZnsTrackingId({
    careCycleId: resolvedCareCycleId,
    contactId: resolvedContactId,
  });
  if (!trackingId) return crmInboxError("CRM_VALIDATION_ERROR");

  const templateData: Record<string, string | number | boolean> = {
    customer_name: thread.contact.full_name,
    ...(thread.cycle?.target_project_name
      ? { project_name: thread.cycle.target_project_name }
      : {}),
    ...parsed.data.template_data,
  };

  const sendResult = await sendChannelMessage({
    channel_kind: "ZALO_OA",
    mode: "ZNS",
    accessToken: tokenRes.accessToken,
    phone: recipientPhone,
    templateId,
    templateData,
    trackingId,
    careCycleId: resolvedCareCycleId,
    contactId: resolvedContactId,
    idempotencyKey: parsed.data.idempotency_key,
    env,
    fetchImpl: dependencies.fetchImpl,
  });

  if (!sendResult.ok) {
    const mappedCode = mapAdapterFailureCode(sendResult.error_code);
    await dependencies.repository.recordOutboundMessage({
      ...resolvedActor.actor,
      conversation_id: thread.conversation?.conversation_id ?? null,
      care_cycle_id: resolvedCareCycleId,
      contact_id: resolvedContactId,
      channel_account_id: account.channel_account_id,
      sender_kind: "OUTBOUND_ZNS",
      content_type: "ZNS_INVITE",
      body_text: "Đã gửi lời mời kết nối Zalo OA (ZNS)",
      provider_msg_id: null,
      attachment_meta: { template_id: templateId, tracking_id: trackingId },
      delivery_status: "FAILED",
      error_code: mappedCode,
      idempotency_key: buildFailedAttemptIdempotencyKey(
        parsed.data.idempotency_key,
        dependencies.now?.(),
      ),
    });
    return crmInboxError(mappedCode);
  }

  const recordRes = await dependencies.repository.recordOutboundMessage({
    ...resolvedActor.actor,
    conversation_id: thread.conversation?.conversation_id ?? null,
    care_cycle_id: resolvedCareCycleId,
    contact_id: resolvedContactId,
    channel_account_id: account.channel_account_id,
    sender_kind: "OUTBOUND_ZNS",
    content_type: "ZNS_INVITE",
    body_text: "Đã gửi lời mời kết nối Zalo OA (ZNS)",
    provider_msg_id: sendResult.provider_msg_id,
    attachment_meta: {
      template_id: templateId,
      tracking_id: sendResult.tracking_id ?? trackingId,
      pre_send_fingerprint: expectedFingerprint,
      ...(sendResult.mocked ? { mocked: true } : {}),
    },
    delivery_status: "SENT",
    error_code: null,
    idempotency_key: parsed.data.idempotency_key,
  });
  if (!recordRes.ok) return crmInboxError(recordRes.code);

  const status = recordRes.data.replayed === true ? 200 : 201;
  return crmInboxOk(
    {
      ...stripInternalReplayFields(recordRes.data),
      provider_msg_id: sendResult.provider_msg_id,
      tracking_id: sendResult.tracking_id ?? trackingId,
      mocked: sendResult.mocked,
    },
    status,
  );
}

// =============================================================================
// 10. Dynamic Quick Replies (GET /api/crm/inbox/quick-replies)
// =============================================================================

export function handleGetCrmInboxQuickReplies(
  request: Request,
  enabledFlag: string | undefined,
  dependencies: CrmInboxApiDependencies,
): Promise<Response> {
  return runInboxGet(
    request,
    enabledFlag,
    dependencies,
    (url) => parseListQuickRepliesQuery(url.searchParams),
    (actor, query) =>
      dependencies.repository.listQuickReplies({ ...actor, ...query }),
  );
}

// =============================================================================
// 11. Webhooks (Zalo OA POST + Facebook GET/POST; NO user session; <= 64 KB)
// =============================================================================

async function ingestParsedWebhookEvents(
  events: readonly ParsedWebhookEvent[],
  repository: CrmInboxRepository,
  options?: {
    env?: NodeJS.ProcessEnv;
    now?: Date;
    pushRepository?: PushRepository;
    dispatchPush?: PushDispatcherFn;
    fetchImpl?: typeof fetch;
  },
): Promise<{ ok: true; processed: number; deduplicated: number } | { ok: false; code: CrmInboxErrorCode }> {
  let processed = 0;
  let deduplicated = 0;
  const pushEvents: DispatchCrmInboxPushInput[] = [];

  for (const event of events) {
    const verifiedTrackingRef = resolveVerifiedWebhookTrackingRef(event.tracking_ref, options);
    const res = await repository.ingestWebhookEvent({
      channel_kind: event.channel_kind,
      external_account_id: event.external_account_id,
      external_user_id: event.external_user_id,
      sender_kind: event.sender_kind,
      content_type: event.content_type,
      provider_msg_id: event.provider_msg_id,
      body_text: event.body_text,
      attachment_meta: event.attachment_meta,
      external_display_name: event.external_display_name,
      external_avatar_url: event.external_avatar_url,
      explicit_phone: event.explicit_phone,
      tracking_ref: verifiedTrackingRef,
      echo_app_id: event.echo_app_id,
      event_at: event.event_at,
    });

    if (!res.ok) {
      if (res.code === "CHANNEL_ACCOUNT_NOT_FOUND") {
        continue;
      }
      return { ok: false, code: res.code };
    }

    if (res.data.deduplicated) {
      deduplicated += 1;
    } else if (!res.data.ignored) {
      processed += 1;
      if (
        event.sender_kind === "INBOUND_CUSTOMER" &&
        typeof res.data.conversation_id === "string"
      ) {
        pushEvents.push({
          event_type: "crm_inbox_message",
          conversation_id: res.data.conversation_id,
          message_id: res.data.message_id ?? null,
          message_preview: fallbackPreviewForWebhookEvent(event),
          sent_at: event.event_at ?? (options?.now ?? new Date()).toISOString(),
        });
      }
    }
  }

  if (pushEvents.length > 0) {
    const pushDeps = {
      pushRepository: options?.pushRepository,
      dispatchPush: options?.dispatchPush,
      env: options?.env,
      fetchImpl: options?.fetchImpl,
      now: options?.now ? () => options.now! : undefined,
    };
    await Promise.allSettled(
      pushEvents.map((pushEvent) => triggerBestEffortCrmPush(pushEvent, pushDeps)),
    );
  }

  return { ok: true, processed, deduplicated };
}

function readStringOrNumberField(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return "";
}

function parseWebhookEpochMs(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return value < 1e12 ? value * 1000 : value;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (/^\d+$/.test(trimmed)) {
      const numeric = Number(trimmed);
      if (Number.isFinite(numeric) && numeric > 0) {
        return numeric < 1e12 ? numeric * 1000 : numeric;
      }
    }
    if (trimmed.length > 0) {
      const parsed = Date.parse(trimmed);
      if (!Number.isNaN(parsed)) return parsed;
    }
  }
  return null;
}

function isWebhookTimestampFresh(epochMs: number | null, nowMs: number): boolean {
  if (epochMs === null) return false;
  return (
    nowMs - epochMs <= CRM_WEBHOOK_MAX_AGE_MS &&
    epochMs - nowMs <= CRM_WEBHOOK_MAX_FUTURE_SKEW_MS
  );
}

function areFacebookPayloadTimestampsFresh(payload: unknown, nowMs: number): boolean {
  if (!isRecord(payload) || !Array.isArray(payload.entry)) return true;
  for (const entry of payload.entry) {
    if (!isRecord(entry)) continue;
    const entryTimeMs = parseWebhookEpochMs(entry.time);
    let checkedEventItem = false;
    if (Array.isArray(entry.messaging)) {
      for (const item of entry.messaging) {
        if (!isRecord(item)) continue;
        if (!isRecord(item.message) && !isRecord(item.postback)) continue;
        checkedEventItem = true;
        const itemTimeMs = parseWebhookEpochMs(item.timestamp) ?? entryTimeMs;
        if (!isWebhookTimestampFresh(itemTimeMs, nowMs)) {
          return false;
        }
      }
    }
    if (!checkedEventItem && entry.time !== undefined && !isWebhookTimestampFresh(entryTimeMs, nowMs)) {
      return false;
    }
  }
  return true;
}

export async function handlePostZaloOaWebhook(
  request: Request,
  dependencies: CrmWebhookApiDependencies,
): Promise<Response> {
  const env = dependencies.env ?? process.env;
  const secretKey = (env.ZALO_OA_SECRET_KEY ?? "").trim();
  if (!secretKey) {
    return crmInboxError("WEBHOOK_NOT_CONFIGURED");
  }

  const raw = await readBoundedRawText(request, MAX_CRM_WEBHOOK_BODY_BYTES);
  if (!raw.ok) return raw.response;

  let payload: unknown;
  try {
    payload = JSON.parse(raw.rawText) as unknown;
  } catch {
    return crmInboxError("INVALID_JSON");
  }
  if (!isRecord(payload)) {
    return crmInboxError("INVALID_JSON");
  }

  const appId = readStringOrNumberField(payload.app_id);
  const timestamp = readStringOrNumberField(payload.timestamp);
  const signatureHeader = request.headers.get("x-zevent-signature");

  if (
    !verifyZaloOaWebhookSignature({
      appId,
      rawBody: raw.rawText,
      timestamp,
      signatureHeader,
      secretKey,
    })
  ) {
    return crmInboxError("WEBHOOK_SIGNATURE_INVALID");
  }

  const now = dependencies.now?.() ?? new Date();
  if (!isWebhookTimestampFresh(parseWebhookEpochMs(payload.timestamp), now.getTime())) {
    return crmInboxError("WEBHOOK_TIMESTAMP_STALE");
  }

  const events = parseZaloOaWebhookPayload(payload);
  const summary = await ingestParsedWebhookEvents(events, dependencies.repository, {
    env,
    now,
    pushRepository: dependencies.pushRepository,
    dispatchPush: dependencies.dispatchPush,
    fetchImpl: dependencies.fetchImpl,
  });
  if (!summary.ok) return crmInboxError(summary.code);

  return crmInboxOk(
    { processed: summary.processed, deduplicated: summary.deduplicated },
    200,
  );
}

export async function handleGetFacebookWebhook(
  request: Request,
  dependencies: Pick<CrmWebhookApiDependencies, "env"> = {},
): Promise<Response> {
  const env = dependencies.env ?? process.env;
  const expectedVerifyToken = (env.META_WEBHOOK_VERIFY_TOKEN ?? "").trim();
  if (!expectedVerifyToken) {
    return crmInboxError("WEBHOOK_NOT_CONFIGURED");
  }

  const url = parseRequestUrl(request);
  if (!url) return crmInboxError("WEBHOOK_VERIFY_FAILED");

  const result = verifyMetaWebhookChallenge({
    mode: url.searchParams.get("hub.mode"),
    verifyToken: url.searchParams.get("hub.verify_token"),
    challenge: url.searchParams.get("hub.challenge"),
    expectedVerifyToken,
  });
  if (!result.ok) {
    return crmInboxError("WEBHOOK_VERIFY_FAILED");
  }

  return new Response(result.challenge, {
    status: 200,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "private, no-store",
    },
  });
}

export async function handlePostFacebookWebhook(
  request: Request,
  dependencies: CrmWebhookApiDependencies,
): Promise<Response> {
  const env = dependencies.env ?? process.env;
  const appSecret = (env.META_APP_SECRET ?? "").trim();
  if (!appSecret) {
    return crmInboxError("WEBHOOK_NOT_CONFIGURED");
  }

  const raw = await readBoundedRawText(request, MAX_CRM_WEBHOOK_BODY_BYTES);
  if (!raw.ok) return raw.response;

  if (
    !verifyMetaWebhookSignature({
      rawBody: raw.rawText,
      signatureHeader: request.headers.get("x-hub-signature-256"),
      appSecret,
    })
  ) {
    return crmInboxError("WEBHOOK_SIGNATURE_INVALID");
  }

  let payload: unknown;
  try {
    payload = JSON.parse(raw.rawText) as unknown;
  } catch {
    return crmInboxError("INVALID_JSON");
  }

  const now = dependencies.now?.() ?? new Date();
  if (!areFacebookPayloadTimestampsFresh(payload, now.getTime())) {
    return crmInboxError("WEBHOOK_TIMESTAMP_STALE");
  }

  const events = parseFacebookWebhookPayload(payload);
  const summary = await ingestParsedWebhookEvents(events, dependencies.repository, {
    env,
    now,
    pushRepository: dependencies.pushRepository,
    dispatchPush: dependencies.dispatchPush,
    fetchImpl: dependencies.fetchImpl,
  });
  if (!summary.ok) return crmInboxError(summary.code);

  return crmInboxOk(
    { processed: summary.processed, deduplicated: summary.deduplicated },
    200,
  );
}

// =============================================================================
// 12. Cron: Zalo OA 25h Token Auto-Refresh (POST /api/cron/crm-channel-tokens)
// =============================================================================

function verifyChannelTokensCronAuth(
  request: Pick<Request, "headers">,
  env: NodeJS.ProcessEnv,
): { ok: true } | { ok: false; code: "CRON_NOT_CONFIGURED" | "UNAUTHORIZED" } {
  const secret = env.CRON_SECRET;
  if (!secret || secret.trim().length === 0) {
    return { ok: false, code: "CRON_NOT_CONFIGURED" };
  }

  const hasCronHeader = request.headers.get("x-cron-secret") !== null;
  const authHeader = request.headers.get("authorization");
  const hasAuthHeader = authHeader !== null;

  if (!hasCronHeader && !hasAuthHeader) {
    return { ok: false, code: "UNAUTHORIZED" };
  }

  if (hasCronHeader) {
    const cronCheck = verifyCronSecret(request, env);
    if (!cronCheck.ok) {
      return { ok: false, code: cronCheck.code };
    }
  }

  if (hasAuthHeader) {
    const match = /^Bearer ([\x21-\x7E]+)$/i.exec(authHeader.trim());
    if (!match || !constantTimeStringEqual(match[1], secret)) {
      return { ok: false, code: "UNAUTHORIZED" };
    }
  }

  return { ok: true };
}

export async function handlePostCrmChannelTokensCron(
  request: Request,
  dependencies: CrmChannelTokensCronDependencies,
): Promise<Response> {
  const env = dependencies.env ?? process.env;
  const auth = verifyChannelTokensCronAuth(request, env);
  if (!auth.ok) {
    return crmInboxError(auth.code);
  }

  const contentType = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  if (contentType !== undefined && contentType !== "" && contentType !== "application/json") {
    return crmInboxError("CONTENT_TYPE_INVALID");
  }

  const body = await readBoundedJsonBody(request, MAX_CRM_CRON_BODY_BYTES, {
    allowEmpty: true,
  });
  if (!body.ok) return body.response;

  let expiringWithinMinutes = DEFAULT_ZALO_TOKEN_EXPIRING_MINUTES;
  if (body.value !== undefined) {
    if (!isRecord(body.value)) {
      return crmInboxError("INVALID_CRON_PAYLOAD");
    }
    for (const key of Object.keys(body.value)) {
      if (key !== "expiring_within_minutes") {
        return crmInboxError("INVALID_CRON_PAYLOAD");
      }
    }
    const rawMins = body.value.expiring_within_minutes;
    if (rawMins !== undefined && rawMins !== null) {
      if (
        typeof rawMins !== "number" ||
        !Number.isSafeInteger(rawMins) ||
        rawMins < 0 ||
        rawMins > 43_200
      ) {
        return crmInboxError("INVALID_CRON_PAYLOAD");
      }
      expiringWithinMinutes = rawMins;
    }
  }

  const credRes = await dependencies.repository.getChannelCredentialsInternal({
    channel_kind: "ZALO_OA",
    expiring_within_minutes: expiringWithinMinutes,
  });
  if (!credRes.ok) {
    return crmInboxError("CRM_CHANNEL_TOKEN_REFRESH_FAILED");
  }

  const zaloSecretKey = (env.ZALO_OA_SECRET_KEY ?? "").trim();
  const encryptionKey = env.CRM_CHANNEL_TOKEN_ENCRYPTION_KEY;
  let checked = 0;
  let refreshed = 0;
  let failed = 0;

  for (const account of credRes.data.items) {
    if (!account.active || account.channel_kind !== "ZALO_OA") {
      continue;
    }
    checked += 1;

    const persistError = async (errorCode: string) => {
      try {
        await dependencies.repository.updateChannelTokenRefresh({
          channel_account_id: account.channel_account_id,
          error: errorCode,
        });
      } catch {
        // Ignore secondary failure while recording token refresh error so other channels still run.
      }
      failed += 1;
    };

    try {
      if (!account.encrypted_refresh_token) {
        await persistError("CHANNEL_REFRESH_TOKEN_MISSING");
        continue;
      }

      let refreshToken: string;
      try {
        refreshToken = decryptChannelToken(account.encrypted_refresh_token, encryptionKey);
      } catch (err) {
        const code =
          err instanceof CrmTokenCryptoError ? err.code : "CRM_TOKEN_DECRYPT_FAILED";
        await persistError(code);
        continue;
      }

      if (!zaloSecretKey) {
        await persistError("ZALO_OA_SECRET_KEY_NOT_CONFIGURED");
        continue;
      }

      const refreshRes = await refreshZaloOaToken({
        appId: account.app_id,
        secretKey: zaloSecretKey,
        refreshToken,
        env,
        fetchImpl: dependencies.fetchImpl,
      });

      if (!refreshRes.ok) {
        await persistError(refreshRes.error);
        continue;
      }

      let nextEncryptedAccess: string;
      let nextEncryptedRefresh: string;
      try {
        nextEncryptedAccess = encryptChannelToken(refreshRes.access_token, encryptionKey);
        nextEncryptedRefresh = encryptChannelToken(refreshRes.refresh_token, encryptionKey);
      } catch (err) {
        const code =
          err instanceof CrmTokenCryptoError ? err.code : "CRM_TOKEN_CRYPTO_NOT_CONFIGURED";
        await persistError(code);
        continue;
      }

      const nowMs = (dependencies.now?.() ?? new Date()).getTime();
      const updateRes = await dependencies.repository.updateChannelTokenRefresh({
        channel_account_id: account.channel_account_id,
        encrypted_access_token: nextEncryptedAccess,
        encrypted_refresh_token: nextEncryptedRefresh,
        token_expires_at: new Date(nowMs + refreshRes.expires_in_seconds * 1000).toISOString(),
        refresh_expires_at: new Date(
          nowMs + refreshRes.refresh_expires_in_seconds * 1000,
        ).toISOString(),
        error: null,
      });

      if (updateRes.ok) {
        refreshed += 1;
      } else {
        failed += 1;
      }
    } catch {
      await persistError("TOKEN_REFRESH_INTERNAL_ERROR");
    }
  }

  return crmInboxOk({ checked, refreshed, failed }, 200);
}
