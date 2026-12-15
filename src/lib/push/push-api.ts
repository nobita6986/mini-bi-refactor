import "server-only";

import type { DirectEntrySessionResult } from "../auth/direct-entry-session-core.ts";
import { isSameOriginAuthRequest } from "../auth/same-origin-auth-request.ts";
import { failJson, isUuid, noStoreJson } from "../http/direct-entry-api-guard.ts";
import {
  MAX_PUSH_JSON_BODY_BYTES,
  parseDeletePushDeviceRequest,
  parseMarkConversationReadRequest,
  parseUpsertPushDeviceBody,
  pushHttpStatusForError,
  type PushErrorCode,
} from "./push-contract.ts";
import type { PushActorRef, PushRepository } from "./push-repository.ts";
import {
  dispatchCrmInboxPush,
  type ApnsTransportFn,
  type DispatchCrmInboxPushInput,
  type DispatchCrmInboxPushResult,
} from "./push-sender.ts";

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

export type PushDispatcherFn = (
  input: DispatchCrmInboxPushInput,
) => Promise<DispatchCrmInboxPushResult>;

export type PushApiDependencies = {
  resolveSession(): Promise<DirectEntrySessionResult>;
  repository: PushRepository;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  apnsTransport?: ApnsTransportFn;
  now?: () => number;
  dispatchPush?: PushDispatcherFn;
};

function pushError(code: PushErrorCode): Response {
  return failJson(code, pushHttpStatusForError(code));
}

function pushOk<T>(data: T, status = 200): Response {
  return noStoreJson({ ok: true, data }, status);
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

function checkMutationGuards(
  request: Request,
  enabledFlag: string | undefined,
): Response | null {
  if (enabledFlag !== "true") return pushError("NOT_FOUND");
  if (hasDisallowedAuthorityHeaders(request)) {
    return pushError("DISALLOWED_AUTHORITY_HEADER");
  }
  if (!isSameOriginAuthRequest(request)) {
    return pushError("CSRF_ORIGIN_MISMATCH");
  }
  return null;
}

async function resolveVerifiedHrpActor(
  dependencies: PushApiDependencies,
): Promise<{ ok: true; actor: PushActorRef } | { ok: false; response: Response }> {
  let session: DirectEntrySessionResult;
  try {
    session = await dependencies.resolveSession();
  } catch {
    return { ok: false, response: pushError("PUSH_UNAVAILABLE") };
  }

  if (!session.actor.ok) {
    return {
      ok: false,
      response:
        session.actor.reason === "UNAUTHENTICATED"
          ? pushError("UNAUTHENTICATED")
          : pushError("ACTOR_NOT_AVAILABLE"),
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
    return { ok: false, response: pushError("FORBIDDEN") };
  }

  return {
    ok: true,
    actor: {
      auth_subject: actor.auth_subject.toLowerCase(),
      app_user_id: actor.app_user_id.toLowerCase(),
    },
  };
}

async function readBoundedJsonBody(
  request: Request,
  options: { allowEmpty?: boolean; maxBytes?: number } = {},
): Promise<{ ok: true; value: unknown } | { ok: false; response: Response }> {
  const maxBytes = options.maxBytes ?? MAX_PUSH_JSON_BODY_BYTES;
  const contentLength = request.headers.get("content-length");
  if (contentLength !== null) {
    const trimmed = contentLength.trim();
    if (!/^\d+$/.test(trimmed)) {
      return { ok: false, response: pushError("INVALID_JSON") };
    }
    const declared = Number(trimmed);
    if (!Number.isSafeInteger(declared) || declared < 0) {
      return { ok: false, response: pushError("INVALID_JSON") };
    }
    if (declared > maxBytes) {
      return { ok: false, response: pushError("PAYLOAD_TOO_LARGE") };
    }
    if (declared === 0 && options.allowEmpty) {
      return { ok: true, value: undefined };
    }
  }

  if (!request.body) {
    return options.allowEmpty
      ? { ok: true, value: undefined }
      : { ok: false, response: pushError("INVALID_JSON") };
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
        return { ok: false, response: pushError("PAYLOAD_TOO_LARGE") };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, response: pushError("INVALID_JSON") };
  } finally {
    reader.releaseLock();
  }

  if (totalBytes === 0) {
    return options.allowEmpty
      ? { ok: true, value: undefined }
      : { ok: false, response: pushError("INVALID_JSON") };
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }

  let rawText: string;
  try {
    rawText = new TextDecoder("utf-8", { fatal: true }).decode(combined);
  } catch {
    return { ok: false, response: pushError("INVALID_JSON") };
  }

  if (rawText.trim().length === 0) {
    return options.allowEmpty
      ? { ok: true, value: undefined }
      : { ok: false, response: pushError("INVALID_JSON") };
  }

  try {
    return { ok: true, value: JSON.parse(rawText) as unknown };
  } catch {
    return { ok: false, response: pushError("INVALID_JSON") };
  }
}

export async function handlePostPushDevice(
  request: Request,
  enabledFlag: string | undefined,
  dependencies: PushApiDependencies,
): Promise<Response> {
  const guardError = checkMutationGuards(request, enabledFlag);
  if (guardError) return guardError;

  const url = parseRequestUrl(request);
  if (!url || !url.searchParams.keys().next().done) {
    return pushError("INVALID_QUERY");
  }

  const resolvedActor = await resolveVerifiedHrpActor(dependencies);
  if (!resolvedActor.ok) return resolvedActor.response;

  const bodyResult = await readBoundedJsonBody(request, { allowEmpty: false });
  if (!bodyResult.ok) return bodyResult.response;

  const parsed = parseUpsertPushDeviceBody(bodyResult.value);
  if (!parsed.ok) return pushError(parsed.code);

  const outcome = await dependencies.repository.upsertPushDevice({
    ...resolvedActor.actor,
    ...parsed.data,
  });
  if (!outcome.ok) return pushError(outcome.code);

  return pushOk(outcome.data, 200);
}

export async function handleDeletePushDevice(
  request: Request,
  enabledFlag: string | undefined,
  dependencies: PushApiDependencies,
): Promise<Response> {
  const guardError = checkMutationGuards(request, enabledFlag);
  if (guardError) return guardError;

  const url = parseRequestUrl(request);
  if (!url) return pushError("INVALID_QUERY");

  const resolvedActor = await resolveVerifiedHrpActor(dependencies);
  if (!resolvedActor.ok) return resolvedActor.response;

  const bodyResult = await readBoundedJsonBody(request, { allowEmpty: true });
  if (!bodyResult.ok) return bodyResult.response;

  const parsed = parseDeletePushDeviceRequest(bodyResult.value, url.searchParams);
  if (!parsed.ok) return pushError(parsed.code);

  const outcome = await dependencies.repository.deletePushDevice({
    ...resolvedActor.actor,
    ...parsed.data,
  });
  if (!outcome.ok) return pushError(outcome.code);

  return pushOk(outcome.data, 200);
}

export async function handlePostCrmInboxConversationRead(
  request: Request,
  conversationId: string,
  enabledFlag: string | undefined,
  dependencies: PushApiDependencies,
): Promise<Response> {
  const guardError = checkMutationGuards(request, enabledFlag);
  if (guardError) return guardError;

  const url = parseRequestUrl(request);
  if (!url || !url.searchParams.keys().next().done) {
    return pushError("INVALID_QUERY");
  }

  const resolvedActor = await resolveVerifiedHrpActor(dependencies);
  if (!resolvedActor.ok) return resolvedActor.response;

  const bodyResult = await readBoundedJsonBody(request, { allowEmpty: true });
  if (!bodyResult.ok) return bodyResult.response;

  const parsed = parseMarkConversationReadRequest(conversationId, bodyResult.value);
  if (!parsed.ok) return pushError(parsed.code);

  const outcome = await dependencies.repository.markConversationRead({
    ...resolvedActor.actor,
    ...parsed.data,
  });
  if (!outcome.ok) return pushError(outcome.code);

  // Best-effort silent badge sync to the actor's other active mobile devices.
  const syncEvent: DispatchCrmInboxPushInput = {
    event_type: "crm_inbox_sync",
    conversation_id: outcome.data.conversation_id,
    actor_app_user_id: resolvedActor.actor.app_user_id,
    sent_at: outcome.data.read_through_at,
  };
  try {
    if (dependencies.dispatchPush) {
      await dependencies.dispatchPush(syncEvent);
    } else {
      await dispatchCrmInboxPush(syncEvent, {
        repository: dependencies.repository,
        env: dependencies.env,
        fetchImpl: dependencies.fetchImpl,
        apnsTransport: dependencies.apnsTransport,
        now: dependencies.now,
      });
    }
  } catch {
    // Fail-open: push sync must never fail read watermark response.
  }

  return pushOk(outcome.data, 200);
}
