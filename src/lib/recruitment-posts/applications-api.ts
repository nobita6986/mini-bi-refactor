import type { DirectEntrySessionResult } from "../auth/direct-entry-session-core.ts";
import { isSameOriginAuthRequest } from "../auth/same-origin-auth-request.ts";
import { failJson, isUuid, noStoreJson } from "../http/direct-entry-api-guard.ts";
import {
  APPLICATION_EXPORT_ROW_LIMIT,
  MAX_APPLICATION_BODY_BYTES,
  applicationHttpStatusForError,
  parseApplicationExportBody,
  parseApplicationListQuery,
  parseApplicationNotificationsQuery,
  parseApplicationUuidParam,
  type ApplicationErrorCode,
  type ApplicationExportRow,
} from "./applications-contract.ts";
import {
  APPLICATION_EXPORT_XLSX_CONTENT_TYPE,
  applicationExportFilename,
  buildApplicationsExportXlsx,
} from "./applications-export-xlsx.ts";
import type { RecruitmentJobApplicationsRepository } from "./applications-repository.ts";
import {
  containsForbiddenClientAuthorityKey,
  parseNoQueryParams,
} from "./contract.ts";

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

export type RecruitmentJobApplicationsApiDependencies = {
  resolveSession(): Promise<DirectEntrySessionResult>;
  repository: RecruitmentJobApplicationsRepository;
  buildXlsx?(rows: readonly ApplicationExportRow[]): Promise<Uint8Array>;
  onApplicationOpened?(applicationId: string): Promise<void>;
};

function applicationError(code: ApplicationErrorCode): Response {
  return failJson(code, applicationHttpStatusForError(code));
}

function applicationOk<T>(data: T, status = 200): Response {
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

async function resolveActor(
  dependencies: RecruitmentJobApplicationsApiDependencies,
): Promise<
  | { ok: true; auth_subject: string; app_user_id: string }
  | { ok: false; response: Response }
> {
  let session: DirectEntrySessionResult;
  try {
    session = await dependencies.resolveSession();
  } catch {
    console.error("[recruitment-posts-applications] session resolution failed");
    return {
      ok: false,
      response: applicationError("APPLICATION_UNAVAILABLE"),
    };
  }

  if (!session.actor.ok) {
    return {
      ok: false,
      response:
        session.actor.reason === "UNAUTHENTICATED"
          ? applicationError("UNAUTHENTICATED")
          : applicationError("ACTOR_NOT_AVAILABLE"),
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
    return {
      ok: false,
      response: applicationError("ACTOR_NOT_AVAILABLE"),
    };
  }

  return {
    ok: true,
    auth_subject: actor.auth_subject.toLowerCase(),
    app_user_id: actor.app_user_id.toLowerCase(),
  };
}

async function readBoundedJsonBody(
  request: Request,
  limitBytes: number,
): Promise<
  | { ok: true; value: unknown }
  | { ok: false; code: "INVALID_JSON" | "REQUEST_BODY_TOO_LARGE" }
> {
  const contentType = request.headers
    .get("content-type")
    ?.split(";")[0]
    ?.trim()
    .toLowerCase();
  if (contentType !== "application/json") {
    return { ok: false, code: "INVALID_JSON" };
  }

  const declaredLength = request.headers.get("content-length");
  if (declaredLength !== null) {
    const trimmed = declaredLength.trim();
    if (!/^\d+$/.test(trimmed)) {
      return { ok: false, code: "INVALID_JSON" };
    }
    const parsedLength = Number(trimmed);
    if (!Number.isSafeInteger(parsedLength) || parsedLength < 0) {
      return { ok: false, code: "INVALID_JSON" };
    }
    if (parsedLength > limitBytes) {
      return { ok: false, code: "REQUEST_BODY_TOO_LARGE" };
    }
  }

  if (!request.body) {
    return { ok: false, code: "INVALID_JSON" };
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
        return { ok: false, code: "REQUEST_BODY_TOO_LARGE" };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, code: "INVALID_JSON" };
  } finally {
    reader.releaseLock();
  }

  if (totalBytes === 0) {
    return { ok: false, code: "INVALID_JSON" };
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
    return { ok: false, code: "INVALID_JSON" };
  }
}

// -----------------------------------------------------------------------------
// 1. GET /api/recruitment-posts/applications/notifications
// -----------------------------------------------------------------------------
export async function handleRecruitmentJobApplicationNotifications(
  request: Request,
  enabledFlag: string | undefined,
  dependencies: RecruitmentJobApplicationsApiDependencies,
): Promise<Response> {
  if (enabledFlag !== "true") {
    return applicationError("NOT_FOUND");
  }
  if (hasDisallowedAuthorityHeaders(request)) {
    return applicationError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }

  const url = parseRequestUrl(request);
  if (!url) {
    return applicationError("APPLICATION_INPUT_INVALID");
  }

  const parsedQuery = parseApplicationNotificationsQuery(url);
  if (!parsedQuery.ok) {
    return applicationError(parsedQuery.code);
  }

  const actor = await resolveActor(dependencies);
  if (!actor.ok) return actor.response;

  try {
    const result = await dependencies.repository.getNotifications({
      auth_subject: actor.auth_subject,
      app_user_id: actor.app_user_id,
      limit: parsedQuery.value.limit,
    });
    if (!result.ok) return applicationError(result.code);
    return applicationOk(result.data, 200);
  } catch {
    console.error("[recruitment-posts-applications] notifications failed");
    return applicationError("APPLICATION_UNAVAILABLE");
  }
}

// -----------------------------------------------------------------------------
// 2. GET /api/recruitment-posts/applications
// -----------------------------------------------------------------------------
export async function handleRecruitmentJobApplicationList(
  request: Request,
  enabledFlag: string | undefined,
  dependencies: RecruitmentJobApplicationsApiDependencies,
): Promise<Response> {
  if (enabledFlag !== "true") {
    return applicationError("NOT_FOUND");
  }
  if (hasDisallowedAuthorityHeaders(request)) {
    return applicationError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }

  const url = parseRequestUrl(request);
  if (!url) {
    return applicationError("APPLICATION_INPUT_INVALID");
  }

  const parsedQuery = parseApplicationListQuery(url);
  if (!parsedQuery.ok) {
    return applicationError(parsedQuery.code);
  }

  const actor = await resolveActor(dependencies);
  if (!actor.ok) return actor.response;

  try {
    const result = await dependencies.repository.list({
      auth_subject: actor.auth_subject,
      app_user_id: actor.app_user_id,
      ...parsedQuery.value,
    });
    if (!result.ok) return applicationError(result.code);
    return applicationOk(result.data, 200);
  } catch {
    console.error("[recruitment-posts-applications] list failed");
    return applicationError("APPLICATION_UNAVAILABLE");
  }
}

// -----------------------------------------------------------------------------
// 3. POST /api/recruitment-posts/applications/[applicationId]/open
// -----------------------------------------------------------------------------
export async function handleRecruitmentJobApplicationOpen(
  request: Request,
  applicationId: string,
  enabledFlag: string | undefined,
  dependencies: RecruitmentJobApplicationsApiDependencies,
): Promise<Response> {
  if (enabledFlag !== "true") {
    return applicationError("NOT_FOUND");
  }
  if (!isSameOriginAuthRequest(request)) {
    return applicationError("CSRF_ORIGIN_DENIED");
  }
  if (hasDisallowedAuthorityHeaders(request)) {
    return applicationError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }

  const url = parseRequestUrl(request);
  if (!url || !parseNoQueryParams(url).ok) {
    return applicationError("APPLICATION_INPUT_INVALID");
  }

  const parsedApplicationId = parseApplicationUuidParam(applicationId);
  if (!parsedApplicationId.ok) {
    return applicationError(parsedApplicationId.code);
  }

  const hasContentType = request.headers.get("content-type") !== null;
  if (hasContentType || request.body !== null) {
    const declaredLength = request.headers.get("content-length");
    if (hasContentType || (declaredLength !== null && declaredLength.trim() !== "0")) {
      const bounded = await readBoundedJsonBody(request, MAX_APPLICATION_BODY_BYTES);
      if (!bounded.ok) {
        return applicationError(bounded.code);
      }
      if (containsForbiddenClientAuthorityKey(bounded.value)) {
        return applicationError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
      }
      if (
        typeof bounded.value !== "object" ||
        bounded.value === null ||
        Array.isArray(bounded.value) ||
        Object.keys(bounded.value).length > 0
      ) {
        return applicationError("APPLICATION_INPUT_INVALID");
      }
    }
  }

  const actor = await resolveActor(dependencies);
  if (!actor.ok) return actor.response;

  try {
    const result = await dependencies.repository.open({
      auth_subject: actor.auth_subject,
      app_user_id: actor.app_user_id,
      application_id: parsedApplicationId.value,
    });
    if (!result.ok) return applicationError(result.code);
    if (dependencies.onApplicationOpened) {
      void dependencies.onApplicationOpened(parsedApplicationId.value).catch(() => undefined);
    }
    return applicationOk(result.data, 200);
  } catch {
    console.error("[recruitment-posts-applications] open failed");
    return applicationError("APPLICATION_UNAVAILABLE");
  }
}

// -----------------------------------------------------------------------------
// 4. POST /api/recruitment-posts/applications/export
// -----------------------------------------------------------------------------
export async function handleRecruitmentJobApplicationExport(
  request: Request,
  enabledFlag: string | undefined,
  dependencies: RecruitmentJobApplicationsApiDependencies,
): Promise<Response> {
  if (enabledFlag !== "true") {
    return applicationError("NOT_FOUND");
  }
  if (!isSameOriginAuthRequest(request)) {
    return applicationError("CSRF_ORIGIN_DENIED");
  }
  if (hasDisallowedAuthorityHeaders(request)) {
    return applicationError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }

  const url = parseRequestUrl(request);
  if (!url || !parseNoQueryParams(url).ok) {
    return applicationError("APPLICATION_INPUT_INVALID");
  }

  const bounded = await readBoundedJsonBody(request, MAX_APPLICATION_BODY_BYTES);
  if (!bounded.ok) {
    return applicationError(bounded.code);
  }

  const parsedBody = parseApplicationExportBody(bounded.value);
  if (!parsedBody.ok) {
    return applicationError(parsedBody.code);
  }

  const actor = await resolveActor(dependencies);
  if (!actor.ok) return actor.response;

  let result: Awaited<
    ReturnType<RecruitmentJobApplicationsRepository["exportApplications"]>
  >;
  try {
    result = await dependencies.repository.exportApplications({
      auth_subject: actor.auth_subject,
      app_user_id: actor.app_user_id,
      ...parsedBody.value,
    });
  } catch {
    console.error("[recruitment-posts-applications] export failed");
    return applicationError("APPLICATION_UNAVAILABLE");
  }

  if (!result.ok) {
    return applicationError(result.code);
  }

  if (result.data.status === "too_many_rows") {
    return new Response(
      JSON.stringify({
        ok: false,
        code: "APPLICATION_EXPORT_ROW_LIMIT_EXCEEDED",
        limit: APPLICATION_EXPORT_ROW_LIMIT,
      }),
      {
        status: 422,
        headers: {
          "content-type": "application/json; charset=utf-8",
          "cache-control": "private, no-store",
          "x-content-type-options": "nosniff",
          "referrer-policy": "no-referrer",
        },
      },
    );
  }

  const buildXlsx = dependencies.buildXlsx ?? buildApplicationsExportXlsx;
  let bytes: Uint8Array;
  try {
    bytes = await buildXlsx(result.data.rows);
  } catch {
    console.error("[recruitment-posts-applications] xlsx build failed");
    return applicationError("APPLICATION_UNAVAILABLE");
  }

  const xlsxBody = bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  );
  return new Response(xlsxBody as ArrayBuffer, {
    status: 200,
    headers: {
      "content-type": APPLICATION_EXPORT_XLSX_CONTENT_TYPE,
      "content-disposition": `attachment; filename="${applicationExportFilename(new Date().toISOString().slice(0, 10))}"`,
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
    },
  });
}
