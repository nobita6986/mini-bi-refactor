import "server-only";

import { hasPairedFullAdminAuthority } from "../admin/effective-access-page-guard.ts";
import { isAppearanceUuid, readBrandingHistoryCursor } from "../appearance/contract.ts";
import type { DirectEntrySessionResult } from "../auth/direct-entry-session-core.ts";
import { isSameOriginAuthRequest } from "../auth/same-origin-auth-request.ts";
import { noStoreJson } from "../http/direct-entry-api-guard.ts";
import {
  PORTAL_BRANDING_JSON_MAX_BODY_BYTES,
  PortalBrandingValidationError,
  portalBrandingHttpStatusForError,
  portalBrandingMessageForError,
  validatePortalBrandingMutationBody,
  type PortalBrandingErrorCode,
} from "./portal-branding-contract.ts";
import type { PortalBrandingRepository } from "./portal-branding-repository.ts";
import { invalidatePortalBrandingCache } from "./server-portal-branding.ts";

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
] as const;

export type PortalBrandingApiDependencies = {
  resolveSession: () => Promise<DirectEntrySessionResult>;
  repository: PortalBrandingRepository;
  invalidateCache?: () => void;
  revalidatePaths?: () => Promise<void> | void;
};

type TrustedFullAdminActor = {
  auth_subject: string;
  app_user_id: string;
};

function portalBrandingError(
  code: PortalBrandingErrorCode,
  currentVersion?: number,
): Response {
  const status = portalBrandingHttpStatusForError(code);
  const message = portalBrandingMessageForError(code, currentVersion);
  if (currentVersion !== undefined) {
    return noStoreJson(
      { ok: false, code, current_version: currentVersion, message },
      status,
    );
  }
  return noStoreJson({ ok: false, code, message }, status);
}

function portalBrandingOk<T>(data: T, status = 200): Response {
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

async function defaultRevalidatePaths(): Promise<void> {
  try {
    const { revalidatePath } = await import("next/cache");
    revalidatePath("/", "layout");
    revalidatePath("/portal", "layout");
    revalidatePath("/login");
  } catch {
    // Safe no-op in standalone Node test runners where Next static store is absent
  }
}

async function notifyPortalBrandingChanged(
  dependencies: PortalBrandingApiDependencies,
): Promise<void> {
  const invalidate =
    dependencies.invalidateCache ?? invalidatePortalBrandingCache;
  invalidate();
  const revalidate = dependencies.revalidatePaths ?? defaultRevalidatePaths;
  try {
    await revalidate();
  } catch {
    // Cache invalidation already completed; path revalidation must never break mutation response
  }
}

async function resolveVerifiedFullAdminActor(
  resolveSession: () => Promise<DirectEntrySessionResult>,
): Promise<
  | { ok: true; actor: TrustedFullAdminActor }
  | { ok: false; response: Response }
> {
  let session: DirectEntrySessionResult;
  try {
    session = await resolveSession();
  } catch {
    return {
      ok: false,
      response: portalBrandingError("PORTAL_BRANDING_UNAVAILABLE"),
    };
  }

  if (!session.actor.ok) {
    if (session.actor.reason === "UNAUTHENTICATED") {
      return { ok: false, response: portalBrandingError("UNAUTHENTICATED") };
    }
    if (
      session.actor.reason === "ACTOR_MAPPING_MISSING" ||
      session.actor.reason === "ACTOR_DISABLED"
    ) {
      return {
        ok: false,
        response: portalBrandingError("ACTOR_NOT_AVAILABLE"),
      };
    }
    return {
      ok: false,
      response: portalBrandingError("PORTAL_BRANDING_UNAVAILABLE"),
    };
  }

  const actor = session.actor.actor;
  if (
    !actor ||
    !isAppearanceUuid(actor.auth_subject) ||
    !isAppearanceUuid(actor.app_user_id)
  ) {
    return { ok: false, response: portalBrandingError("ACTOR_NOT_AVAILABLE") };
  }

  if (!hasPairedFullAdminAuthority(actor)) {
    return { ok: false, response: portalBrandingError("FORBIDDEN") };
  }

  return {
    ok: true,
    actor: {
      auth_subject: actor.auth_subject.trim().toLowerCase(),
      app_user_id: actor.app_user_id.trim().toLowerCase(),
    },
  };
}

async function readBoundedJsonBody(
  request: Request,
  maxBytes = PORTAL_BRANDING_JSON_MAX_BODY_BYTES,
): Promise<{ ok: true; value: unknown } | { ok: false; response: Response }> {
  const contentType =
    request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ??
    "";
  if (contentType !== "application/json") {
    return { ok: false, response: portalBrandingError("CONTENT_TYPE_INVALID") };
  }

  const contentLength = request.headers.get("content-length");
  if (
    contentLength !== null &&
    (!/^\d+$/.test(contentLength.trim()) ||
      Number(contentLength.trim()) > maxBytes)
  ) {
    return { ok: false, response: portalBrandingError("BODY_TOO_LARGE") };
  }

  if (!request.body) {
    return { ok: false, response: portalBrandingError("INVALID_JSON") };
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalSize = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalSize += value.byteLength;
      if (totalSize > maxBytes) {
        await reader.cancel();
        return { ok: false, response: portalBrandingError("BODY_TOO_LARGE") };
      }
      chunks.push(value);
    }

    const combined = new Uint8Array(totalSize);
    let offset = 0;
    for (const chunk of chunks) {
      combined.set(chunk, offset);
      offset += chunk.byteLength;
    }

    const decoded = new TextDecoder("utf-8", { fatal: true }).decode(combined);
    const parsed: unknown = JSON.parse(decoded);
    return { ok: true, value: parsed };
  } catch {
    return { ok: false, response: portalBrandingError("INVALID_JSON") };
  }
}

function errorResponseFromCaught(error: unknown): Response {
  if (error instanceof PortalBrandingValidationError) {
    return portalBrandingError(error.code);
  }
  return portalBrandingError("PORTAL_BRANDING_UNAVAILABLE");
}

// -----------------------------------------------------------------------------
// 1. GET /api/admin/settings/portal-branding
// -----------------------------------------------------------------------------
export async function handleGetAdminPortalBranding(
  request: Request,
  dependencies: PortalBrandingApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return portalBrandingError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }

  const adminOutcome = await resolveVerifiedFullAdminActor(
    dependencies.resolveSession,
  );
  if (!adminOutcome.ok) return adminOutcome.response;

  let beforeRevisionNumber: number | undefined;
  try {
    beforeRevisionNumber = readBrandingHistoryCursor(request);
  } catch {
    return portalBrandingError("PORTAL_BRANDING_VALIDATION_ERROR");
  }
  const result = await dependencies.repository.getAdminSettings(
    adminOutcome.actor.app_user_id,
    beforeRevisionNumber,
  );
  if (!result.ok) {
    return portalBrandingError(result.code, result.current_version);
  }
  return portalBrandingOk(result.data, 200);
}

// -----------------------------------------------------------------------------
// 2. POST /api/admin/settings/portal-branding
// -----------------------------------------------------------------------------
export async function handleMutateAdminPortalBranding(
  request: Request,
  dependencies: PortalBrandingApiDependencies,
): Promise<Response> {
  if (!isSameOriginAuthRequest(request)) {
    return portalBrandingError("CSRF_REJECTED");
  }
  if (hasDisallowedAuthorityHeaders(request)) {
    return portalBrandingError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }

  const adminOutcome = await resolveVerifiedFullAdminActor(
    dependencies.resolveSession,
  );
  if (!adminOutcome.ok) return adminOutcome.response;

  const bodyOutcome = await readBoundedJsonBody(request);
  if (!bodyOutcome.ok) return bodyOutcome.response;

  try {
    const parsed = validatePortalBrandingMutationBody(bodyOutcome.value);
    const result =
      parsed.action === "apply"
        ? await dependencies.repository.saveRevision({
            actorUserId: adminOutcome.actor.app_user_id,
            expectedVersion: parsed.expected_version,
            brandName: parsed.brand_name,
            appTitle: parsed.app_title,
            slogan: parsed.slogan,
            supportHotline: parsed.support_hotline,
            logoAssetId: parsed.logo_asset_id,
          })
        : await dependencies.repository[
            parsed.action === "restore" ? "restoreRevision" : "deleteRevision"
          ]({
            actorUserId: adminOutcome.actor.app_user_id,
            expectedVersion: parsed.expected_version,
            targetRevisionId: parsed.target_revision_id,
          });

    if (!result.ok) {
      return portalBrandingError(result.code, result.current_version);
    }

    await notifyPortalBrandingChanged(dependencies);
    return portalBrandingOk(result.data, 200);
  } catch (error) {
    return errorResponseFromCaught(error);
  }
}
