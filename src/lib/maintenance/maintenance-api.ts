import "server-only";

import { hasPairedFullAdminAuthority } from "../admin/effective-access-page-guard.ts";
import {
  containsForbiddenAuthorityKey,
  isAppearanceUuid,
  isPlainRecord,
} from "../appearance/contract.ts";
import type { DirectEntrySessionResult } from "../auth/direct-entry-session-core.ts";
import { isSameOriginAuthRequest } from "../auth/same-origin-auth-request.ts";
import { noStoreJson } from "../http/direct-entry-api-guard.ts";
import {
  MAINTENANCE_JSON_MAX_BODY_BYTES,
  MaintenanceValidationError,
  maintenanceHttpStatusForError,
  maintenanceMessageForError,
  validateUpdateMaintenanceBody,
  type MaintenanceErrorCode,
} from "./contract.ts";
import type { MaintenanceRepository } from "./repository.ts";
import { invalidateMaintenanceModeCache } from "./server-maintenance.ts";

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

export type MaintenanceApiDependencies = {
  resolveSession: () => Promise<DirectEntrySessionResult>;
  repository: MaintenanceRepository;
  invalidateCache?: () => void;
  revalidateLayout?: () => Promise<void> | void;
};

type TrustedFullAdminActor = {
  auth_subject: string;
  app_user_id: string;
};

function maintenanceError(
  code: MaintenanceErrorCode,
  currentVersion?: number,
): Response {
  const status = maintenanceHttpStatusForError(code);
  const message = maintenanceMessageForError(code, currentVersion);
  if (currentVersion !== undefined) {
    return noStoreJson(
      { ok: false, code, current_version: currentVersion, message },
      status,
    );
  }
  return noStoreJson({ ok: false, code, message }, status);
}

function maintenanceOk<T>(data: T, status = 200): Response {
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

async function defaultRevalidateLayout(): Promise<void> {
  try {
    const { revalidatePath } = await import("next/cache");
    revalidatePath("/", "layout");
  } catch {
    // Safe no-op in standalone Node test runners where Next static store is absent
  }
}

async function notifyMaintenanceChanged(
  dependencies: MaintenanceApiDependencies,
): Promise<void> {
  const invalidate =
    dependencies.invalidateCache ?? invalidateMaintenanceModeCache;
  invalidate();
  const revalidate = dependencies.revalidateLayout ?? defaultRevalidateLayout;
  try {
    await revalidate();
  } catch {
    // Cache invalidation already completed; layout revalidation must never break mutation response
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
      response: maintenanceError("ORG_MAINTENANCE_UNAVAILABLE"),
    };
  }

  if (!session.actor.ok) {
    if (session.actor.reason === "UNAUTHENTICATED") {
      return { ok: false, response: maintenanceError("UNAUTHENTICATED") };
    }
    if (
      session.actor.reason === "ACTOR_MAPPING_MISSING" ||
      session.actor.reason === "ACTOR_DISABLED"
    ) {
      return { ok: false, response: maintenanceError("ACTOR_NOT_AVAILABLE") };
    }
    return {
      ok: false,
      response: maintenanceError("ORG_MAINTENANCE_UNAVAILABLE"),
    };
  }

  const actor = session.actor.actor;
  if (
    !actor ||
    !isAppearanceUuid(actor.auth_subject) ||
    !isAppearanceUuid(actor.app_user_id)
  ) {
    return { ok: false, response: maintenanceError("ACTOR_NOT_AVAILABLE") };
  }

  if (!hasPairedFullAdminAuthority(actor)) {
    return { ok: false, response: maintenanceError("FORBIDDEN") };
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
  maxBytes = MAINTENANCE_JSON_MAX_BODY_BYTES,
): Promise<{ ok: true; value: unknown } | { ok: false; response: Response }> {
  const contentType =
    request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ??
    "";
  if (contentType !== "application/json") {
    return { ok: false, response: maintenanceError("CONTENT_TYPE_INVALID") };
  }

  const contentLength = request.headers.get("content-length");
  if (
    contentLength !== null &&
    (!/^\d+$/.test(contentLength.trim()) ||
      Number(contentLength.trim()) > maxBytes)
  ) {
    return { ok: false, response: maintenanceError("BODY_TOO_LARGE") };
  }

  if (!request.body) {
    return { ok: false, response: maintenanceError("INVALID_JSON") };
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
        return { ok: false, response: maintenanceError("BODY_TOO_LARGE") };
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
    if (isPlainRecord(parsed) && containsForbiddenAuthorityKey(parsed)) {
      return {
        ok: false,
        response: maintenanceError("CLIENT_AUTHORITY_FIELD_FORBIDDEN"),
      };
    }
    return { ok: true, value: parsed };
  } catch {
    return { ok: false, response: maintenanceError("INVALID_JSON") };
  }
}

function errorResponseFromCaught(error: unknown): Response {
  if (error instanceof MaintenanceValidationError) {
    return maintenanceError(error.code);
  }
  return maintenanceError("ORG_MAINTENANCE_UNAVAILABLE");
}

export async function handleGetAdminMaintenance(
  request: Request,
  dependencies: MaintenanceApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return maintenanceError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }

  const adminOutcome = await resolveVerifiedFullAdminActor(
    dependencies.resolveSession,
  );
  if (!adminOutcome.ok) return adminOutcome.response;

  const result = await dependencies.repository.getAdminSettings(
    adminOutcome.actor.app_user_id,
  );
  if (!result.ok) {
    return maintenanceError(result.code, result.current_version);
  }
  return maintenanceOk(result.data, 200);
}

export async function handleUpdateAdminMaintenance(
  request: Request,
  dependencies: MaintenanceApiDependencies,
): Promise<Response> {
  if (!isSameOriginAuthRequest(request)) {
    return maintenanceError("CSRF_REJECTED");
  }
  if (hasDisallowedAuthorityHeaders(request)) {
    return maintenanceError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }

  const adminOutcome = await resolveVerifiedFullAdminActor(
    dependencies.resolveSession,
  );
  if (!adminOutcome.ok) return adminOutcome.response;

  const bodyOutcome = await readBoundedJsonBody(request);
  if (!bodyOutcome.ok) return bodyOutcome.response;

  try {
    const parsed = validateUpdateMaintenanceBody(bodyOutcome.value);
    const result = await dependencies.repository.updateSettings({
      actorUserId: adminOutcome.actor.app_user_id,
      expectedVersion: parsed.expected_version,
      biEnabled: parsed.bi_enabled,
      biMessage: parsed.bi_message,
      portalEnabled: parsed.portal_enabled,
      portalMessage: parsed.portal_message,
    });

    if (!result.ok) {
      return maintenanceError(result.code, result.current_version);
    }

    await notifyMaintenanceChanged(dependencies);
    return maintenanceOk(result.data, 200);
  } catch (error) {
    return errorResponseFromCaught(error);
  }
}
