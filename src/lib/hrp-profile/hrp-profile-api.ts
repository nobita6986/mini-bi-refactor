import "server-only";

import type { DirectEntrySessionResult } from "../auth/direct-entry-session-core.ts";
import { isSameOriginAuthRequest } from "../auth/same-origin-auth-request.ts";
import { failJson, isUuid, noStoreJson } from "../http/direct-entry-api-guard.ts";
import {
  adminAuthorityNavPredicate,
  type NavActorProjection,
} from "../navigation/registry-capability.ts";
import {
  hrpProfileErrorStatus,
  parseHrpProfileQuery,
  parsePatchHrpProfileBody,
  type HrpProfileErrorCode,
} from "./hrp-profile-contract.ts";
import type { HrpProfileRepository } from "./hrp-profile-repository.ts";

const MAX_PATCH_JSON_BYTES = 8_192;

const DISALLOWED_AUTHORITY_HEADERS = [
  "x-app-user-id",
  "x-actor-id",
  "x-auth-subject",
  "x-user-id",
  "x-capabilities",
  "x-scope",
  "x-role",
  "x-roles",
] as const;

export type HrpProfileApiDependencies = {
  resolveSession(): Promise<DirectEntrySessionResult>;
  repository: HrpProfileRepository;
};

type VerifiedInternalActor = {
  auth_subject: string;
  app_user_id: string;
  nav_actor: NavActorProjection;
};

function profileError(code: HrpProfileErrorCode): Response {
  return failJson(code, hrpProfileErrorStatus(code));
}

function directEntryFeatureGate(enabledFlag: string | undefined): Response | null {
  return enabledFlag === "true" ? null : profileError("NOT_FOUND");
}

function hasDisallowedAuthorityHeaders(request: Request): boolean {
  for (const headerName of DISALLOWED_AUTHORITY_HEADERS) {
    if (request.headers.get(headerName) !== null) {
      return true;
    }
  }
  return false;
}

async function resolveVerifiedInternalActor(
  resolveSession: () => Promise<DirectEntrySessionResult>,
): Promise<{ ok: true; actor: VerifiedInternalActor } | { ok: false; response: Response }> {
  let session: DirectEntrySessionResult;
  try {
    session = await resolveSession();
  } catch {
    console.error("[hrp-profile] session resolution failed");
    return { ok: false, response: profileError("HRP_PROFILE_UNAVAILABLE") };
  }

  if (!session.actor.ok) {
    return {
      ok: false,
      response:
        session.actor.reason === "UNAUTHENTICATED"
          ? profileError("UNAUTHENTICATED")
          : profileError("ACTOR_NOT_AVAILABLE"),
    };
  }

  const actor = session.actor.actor;
  if (!actor) {
    return { ok: false, response: profileError("ACTOR_NOT_AVAILABLE") };
  }

  if (actor.partner_account != null || actor.worker_account != null) {
    return { ok: false, response: profileError("EXTERNAL_ACCOUNT_FORBIDDEN") };
  }

  if (
    actor.enabled !== true ||
    !isUuid(actor.auth_subject) ||
    !isUuid(actor.app_user_id)
  ) {
    return { ok: false, response: profileError("ACTOR_NOT_AVAILABLE") };
  }

  const navActor: NavActorProjection = {
    capabilities: actor.capabilities,
    scopes: actor.scopes.map((scope) => ({ kind: scope.kind })),
    ...(actor.effective_grants !== undefined ? { effective_grants: actor.effective_grants } : {}),
  };

  return {
    ok: true,
    actor: {
      auth_subject: actor.auth_subject.toLowerCase(),
      app_user_id: actor.app_user_id.toLowerCase(),
      nav_actor: navActor,
    },
  };
}

async function readBoundedJsonBody(
  request: Request,
  limitBytes: number,
): Promise<{ ok: true; value: unknown } | { ok: false; kind: "invalid" | "too-large" }> {
  const declaredLength = request.headers.get("content-length");
  if (declaredLength !== null) {
    const trimmed = declaredLength.trim();
    if (!/^\d+$/.test(trimmed)) {
      return { ok: false, kind: "invalid" };
    }
    const parsedLength = Number(trimmed);
    if (!Number.isSafeInteger(parsedLength) || parsedLength < 0) {
      return { ok: false, kind: "invalid" };
    }
    if (parsedLength > limitBytes) {
      return { ok: false, kind: "too-large" };
    }
  }

  if (!request.body) {
    return { ok: false, kind: "invalid" };
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > limitBytes) {
        await reader.cancel();
        return { ok: false, kind: "too-large" };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, kind: "invalid" };
  } finally {
    reader.releaseLock();
  }

  if (totalBytes === 0) {
    return { ok: false, kind: "invalid" };
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }

  try {
    const rawText = new TextDecoder("utf-8", { fatal: true }).decode(combined);
    return { ok: true, value: JSON.parse(rawText) as unknown };
  } catch {
    return { ok: false, kind: "invalid" };
  }
}

export async function getMyHrpProfile(
  request: Request,
  enabledFlag: string | undefined,
  dependencies: HrpProfileApiDependencies,
): Promise<Response> {
  const gate = directEntryFeatureGate(enabledFlag);
  if (gate) return gate;

  if (hasDisallowedAuthorityHeaders(request)) {
    return profileError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(request.url);
  } catch {
    return profileError("HRP_PROFILE_VALIDATION_ERROR");
  }

  const actorResult = await resolveVerifiedInternalActor(dependencies.resolveSession);
  if (!actorResult.ok) return actorResult.response;

  const parsedQuery = parseHrpProfileQuery(parsedUrl);
  if (!parsedQuery.ok) return profileError(parsedQuery.code);

  const result = await dependencies.repository.getMyProfile({
    auth_subject: actorResult.actor.auth_subject,
    app_user_id: actorResult.actor.app_user_id,
    from_date: parsedQuery.value.from_date,
    to_date: parsedQuery.value.to_date,
    as_of_date: parsedQuery.value.as_of_date,
  });
  if (!result.ok) return profileError(result.code);

  return noStoreJson({ ok: true, profile: result.data }, 200);
}

export async function getHrpProfileDetail(
  request: Request,
  personId: string,
  enabledFlag: string | undefined,
  dependencies: HrpProfileApiDependencies,
): Promise<Response> {
  const gate = directEntryFeatureGate(enabledFlag);
  if (gate) return gate;

  if (hasDisallowedAuthorityHeaders(request)) {
    return profileError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }

  if (!isUuid(personId)) {
    return profileError("HRP_PROFILE_VALIDATION_ERROR");
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(request.url);
  } catch {
    return profileError("HRP_PROFILE_VALIDATION_ERROR");
  }

  const actorResult = await resolveVerifiedInternalActor(dependencies.resolveSession);
  if (!actorResult.ok) return actorResult.response;

  const parsedQuery = parseHrpProfileQuery(parsedUrl);
  if (!parsedQuery.ok) return profileError(parsedQuery.code);

  const result = await dependencies.repository.getProfileDetail({
    auth_subject: actorResult.actor.auth_subject,
    app_user_id: actorResult.actor.app_user_id,
    person_id: personId.toLowerCase(),
    from_date: parsedQuery.value.from_date,
    to_date: parsedQuery.value.to_date,
    as_of_date: parsedQuery.value.as_of_date,
  });
  if (!result.ok) return profileError(result.code);

  return noStoreJson({ ok: true, profile: result.data }, 200);
}

export async function patchHrpProfileFields(
  request: Request,
  personId: string,
  enabledFlag: string | undefined,
  dependencies: HrpProfileApiDependencies,
): Promise<Response> {
  const gate = directEntryFeatureGate(enabledFlag);
  if (gate) return gate;

  if (!isSameOriginAuthRequest(request)) {
    return profileError("CSRF_REJECTED");
  }

  if (hasDisallowedAuthorityHeaders(request)) {
    return profileError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }

  if (!isUuid(personId)) {
    return profileError("HRP_PROFILE_VALIDATION_ERROR");
  }

  try {
    const parsedUrl = new URL(request.url);
    if (parsedUrl.search.length > 0) {
      return profileError("HRP_PROFILE_VALIDATION_ERROR");
    }
  } catch {
    return profileError("HRP_PROFILE_VALIDATION_ERROR");
  }

  const contentType = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  if (contentType !== "application/json") {
    return profileError("CONTENT_TYPE_INVALID");
  }

  const actorResult = await resolveVerifiedInternalActor(dependencies.resolveSession);
  if (!actorResult.ok) return actorResult.response;

  const isAdmin = adminAuthorityNavPredicate(actorResult.actor.nav_actor);

  const bounded = await readBoundedJsonBody(request, MAX_PATCH_JSON_BYTES);
  if (!bounded.ok) {
    return profileError(
      bounded.kind === "too-large" ? "BODY_TOO_LARGE" : "HRP_PROFILE_VALIDATION_ERROR",
    );
  }

  const parsedBody = parsePatchHrpProfileBody(
    bounded.value,
    request.headers.get("idempotency-key"),
    { allowEmptyReason: !isAdmin },
  );
  if (!parsedBody.ok) return profileError(parsedBody.code);

  const result = await dependencies.repository.updateProfileFields({
    auth_subject: actorResult.actor.auth_subject,
    app_user_id: actorResult.actor.app_user_id,
    person_id: personId.toLowerCase(),
    expected_version: parsedBody.value.expected_version,
    phone: parsedBody.value.phone,
    contact_email: parsedBody.value.contact_email,
    address: parsedBody.value.address,
    job_title: parsedBody.value.job_title,
    reason: parsedBody.value.reason,
    idempotency_key: parsedBody.value.idempotency_key,
  });
  if (!result.ok) return profileError(result.code);

  return noStoreJson({ ok: true, ...result.data }, 200);
}
