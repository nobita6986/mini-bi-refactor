import "server-only";

import { Buffer } from "node:buffer";
import { randomUUID } from "node:crypto";
import { readBoundedMultipartBody } from "../attendance/attendance-api.ts";
import type { DirectEntrySessionResult } from "../auth/direct-entry-session-core.ts";
import { validateClientBusinessPayload, type DirectEntryActor } from "../auth/direct-entry-v2.ts";
import { isSameOriginAuthRequest } from "../auth/same-origin-auth-request.ts";
import { isUuid } from "../http/direct-entry-api-guard.ts";
import {
  resolveWorkerPortalSession,
  type WorkerPortalSessionActor,
} from "../worker-portal/session-context.ts";
import {
  WORKER_COMPLAINT_JSON_MAX_BYTES,
  WORKER_COMPLAINT_MAX_PHOTOS,
  WORKER_COMPLAINT_MULTIPART_MAX_BYTES,
  WORKER_COMPLAINT_PHOTO_MAX_BYTES,
  parseBiComplaintMessageBody,
  parseBiComplaintsAnalyticsQuery,
  parseBiComplaintsListQuery,
  parseBiUpdateComplaintBody,
  parseWorkerComplaintAppealBody,
  parseWorkerComplaintCreateFields,
  parseWorkerComplaintMessageBody,
  parseWorkerComplaintsListQuery,
  workerComplaintErrorMessage,
  workerComplaintHttpStatus,
  type WorkerComplaintErrorCode,
  type WorkerComplaintPhotoMeta,
} from "./contract.ts";
import type {
  ComplaintPhotoUploadRecord,
  WorkerComplaintsRepository,
} from "./repository.ts";
import { notifyWorkerComplaintReply } from "../worker-notifications/push-bridge.ts";
import {
  sanitizeWorkerComplaintPhoto,
  verifyStoredComplaintPhotoBytes,
  type SanitizedComplaintPhoto,
  type WorkerComplaintPhotoStorage,
} from "./storage.ts";

const JSON_SECURITY_HEADERS = {
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
} as const;

const DISALLOWED_AUTHORITY_HEADERS = [
  "x-worker-account-id",
  "x-auth-subject",
  "x-app-user-id",
  "x-actor-id",
  "x-user-id",
  "x-capabilities",
  "x-scope",
  "x-authority-source",
  "x-routing-tier",
] as const;

const ALLOWED_CREATE_FORM_FIELDS = new Set([
  "category",
  "title",
  "description",
  "entry_id",
  "is_confidential_to_pm",
  "idempotency_key",
  "photos",
]);

export type WorkerComplaintsApiDependencies = {
  resolveSession(): Promise<DirectEntrySessionResult>;
  repository: WorkerComplaintsRepository;
  storage?: WorkerComplaintPhotoStorage;
};

function complaintJson(body: unknown, status: number): Response {
  return Response.json(body, { status, headers: JSON_SECURITY_HEADERS });
}

function complaintError(code: WorkerComplaintErrorCode, statusOverride?: number): Response {
  return complaintJson(
    { code, message: workerComplaintErrorMessage(code) },
    statusOverride ?? workerComplaintHttpStatus(code),
  );
}

function appealError(code: WorkerComplaintErrorCode, statusOverride?: number): Response {
  return complaintJson(
    { ok: false, code, message: workerComplaintErrorMessage(code) },
    statusOverride ?? workerComplaintHttpStatus(code),
  );
}

function hasDisallowedAuthorityHeaders(request: Request): boolean {
  return DISALLOWED_AUTHORITY_HEADERS.some((name) => request.headers.get(name) !== null);
}

function parseUrl(request: Request): URL | null {
  try {
    return new URL(request.url);
  } catch {
    return null;
  }
}

async function readBoundedJson(
  request: Request,
): Promise<{ ok: true; value: unknown } | { ok: false; response: Response }> {
  const contentType =
    request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
  if (contentType !== "application/json") {
    return { ok: false, response: complaintError("WORKER_COMPLAINT_INVALID_INPUT", 400) };
  }
  const bounded = await readBoundedMultipartBody(request, WORKER_COMPLAINT_JSON_MAX_BYTES);
  if (!bounded.ok) {
    return {
      ok: false,
      response: complaintError(
        bounded.kind === "too-large"
          ? "WORKER_COMPLAINT_BODY_TOO_LARGE"
          : "WORKER_COMPLAINT_INVALID_INPUT",
        bounded.kind === "too-large" ? 413 : 400,
      ),
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bounded.bytes));
  } catch {
    return { ok: false, response: complaintError("WORKER_COMPLAINT_INVALID_INPUT", 400) };
  }
  try {
    if (!validateClientBusinessPayload(parsed).ok) {
      return { ok: false, response: complaintError("CLIENT_AUTHORITY_FIELD_FORBIDDEN", 400) };
    }
  } catch {
    return { ok: false, response: complaintError("WORKER_COMPLAINT_INVALID_INPUT", 400) };
  }
  return { ok: true, value: parsed };
}

async function resolveWorker(
  deps: Pick<WorkerComplaintsApiDependencies, "resolveSession">,
  workerPortalEnabled: string | undefined,
): Promise<{ ok: true; worker: WorkerPortalSessionActor } | { ok: false; response: Response }> {
  const resolved = await resolveWorkerPortalSession({
    resolveSession: deps.resolveSession,
    enabledFlag: workerPortalEnabled,
  });
  if (!resolved.ok) {
    return {
      ok: false,
      response: complaintError(resolved.code, resolved.status),
    };
  }
  return { ok: true, worker: resolved.worker };
}

async function resolveInternalStaff(
  deps: Pick<WorkerComplaintsApiDependencies, "resolveSession">,
  directEntryApiEnabled: string | undefined,
): Promise<{ ok: true; actor: DirectEntryActor } | { ok: false; response: Response }> {
  if (directEntryApiEnabled !== "true") {
    return { ok: false, response: complaintError("NOT_FOUND", 404) };
  }
  let session: DirectEntrySessionResult;
  try {
    session = await deps.resolveSession();
  } catch {
    return { ok: false, response: complaintError("WORKER_COMPLAINT_UNAVAILABLE", 503) };
  }
  if (!session.actor.ok) {
    if (session.actor.reason === "UNAUTHENTICATED") {
      return { ok: false, response: complaintError("UNAUTHENTICATED", 401) };
    }
    if (session.actor.reason === "ACTOR_DISABLED") {
      return { ok: false, response: complaintError("ACTOR_DISABLED", 403) };
    }
    return { ok: false, response: complaintError("WORKER_COMPLAINT_FORBIDDEN", 403) };
  }
  const actor = session.actor.actor;
  if (
    !actor ||
    actor.enabled !== true ||
    !isUuid(actor.auth_subject) ||
    !isUuid(actor.app_user_id) ||
    actor.worker_account !== undefined ||
    actor.partner_account !== undefined
  ) {
    return { ok: false, response: complaintError("WORKER_COMPLAINT_FORBIDDEN", 403) };
  }
  return { ok: true, actor };
}

async function streamVerifiedPhoto(
  meta: WorkerComplaintPhotoMeta,
  storage: WorkerComplaintPhotoStorage | undefined,
): Promise<Response> {
  const configuredBucket = storage?.bucket() ?? null;
  if (!storage || !configuredBucket) {
    return complaintError("WORKER_COMPLAINT_STORAGE_UNAVAILABLE", 503);
  }
  if (meta.storage_bucket && meta.storage_bucket !== configuredBucket) {
    return complaintError("WORKER_COMPLAINT_STORAGE_UNAVAILABLE", 503);
  }
  let bytes: Uint8Array | null;
  try {
    bytes = await storage.readPhoto(meta.storage_key);
  } catch {
    return complaintError("WORKER_COMPLAINT_STORAGE_UNAVAILABLE", 503);
  }
  if (!bytes) {
    return complaintError("WORKER_COMPLAINT_PHOTO_NOT_FOUND", 404);
  }
  if (
    !verifyStoredComplaintPhotoBytes({
      bytes,
      mimeType: meta.mime_type,
      expectedSizeBytes: meta.size_bytes,
      expectedSha256: meta.sha256,
    })
  ) {
    return complaintError("WORKER_COMPLAINT_STORAGE_UNAVAILABLE", 503);
  }

  return new Response(Buffer.from(bytes), {
    status: 200,
    headers: {
      "Content-Type": meta.mime_type,
      "Content-Length": String(bytes.byteLength),
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Cache-Control": "private, no-store",
      Vary: "Cookie",
    },
  });
}

// =============================================================================
// 1. Worker Portal Handlers (/api/worker/complaints*)
// =============================================================================

export async function handleWorkerListComplaints(
  request: Request,
  workerPortalEnabled: string | undefined,
  deps: Pick<WorkerComplaintsApiDependencies, "resolveSession" | "repository">,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return complaintError("CLIENT_AUTHORITY_FIELD_FORBIDDEN", 400);
  }
  const workerRes = await resolveWorker(deps, workerPortalEnabled);
  if (!workerRes.ok) return workerRes.response;

  const url = parseUrl(request);
  if (!url) return complaintError("WORKER_COMPLAINT_INVALID_INPUT", 400);
  const query = parseWorkerComplaintsListQuery(url);
  if (!query.ok) return complaintError(query.code);

  const outcome = await deps.repository.listWorkerComplaints({
    auth_subject: workerRes.worker.auth_subject,
    app_user_id: workerRes.worker.app_user_id,
    status: query.value.status,
    limit: query.value.limit,
    offset: query.value.offset,
  });
  if (!outcome.ok) return complaintError(outcome.code);
  return complaintJson(outcome.data, 200);
}

export async function handleWorkerCreateComplaint(
  request: Request,
  workerPortalEnabled: string | undefined,
  deps: WorkerComplaintsApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return complaintError("CLIENT_AUTHORITY_FIELD_FORBIDDEN", 400);
  }
  if (workerPortalEnabled !== "true") {
    return complaintError("NOT_FOUND", 404);
  }
  if (!isSameOriginAuthRequest(request)) {
    return complaintError("CSRF_REJECTED", 403);
  }
  const workerRes = await resolveWorker(deps, workerPortalEnabled);
  if (!workerRes.ok) return workerRes.response;

  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().startsWith("multipart/form-data;")) {
    return complaintError("WORKER_COMPLAINT_INVALID_INPUT", 400);
  }

  const bounded = await readBoundedMultipartBody(request, WORKER_COMPLAINT_MULTIPART_MAX_BYTES);
  if (!bounded.ok) {
    return complaintError(
      bounded.kind === "too-large"
        ? "WORKER_COMPLAINT_BODY_TOO_LARGE"
        : "WORKER_COMPLAINT_INVALID_INPUT",
      bounded.kind === "too-large" ? 413 : 400,
    );
  }

  let form: FormData;
  try {
    form = await new Request(request.url, {
      method: "POST",
      headers: { "content-type": contentType },
      body: Buffer.from(bounded.bytes),
    }).formData();
  } catch {
    return complaintError("WORKER_COMPLAINT_INVALID_INPUT", 400);
  }

  for (const key of form.keys()) {
    if (!ALLOWED_CREATE_FORM_FIELDS.has(key)) {
      return complaintError("WORKER_COMPLAINT_INVALID_INPUT", 400);
    }
  }

  const fields = parseWorkerComplaintCreateFields({
    category: form.get("category"),
    title: form.get("title"),
    description: form.get("description"),
    entry_id: form.get("entry_id"),
    is_confidential_to_pm: form.get("is_confidential_to_pm"),
    idempotency_key: form.get("idempotency_key"),
    headerIdempotencyKey: request.headers.get("idempotency-key"),
  });
  if (!fields.ok) return complaintError(fields.code);

  const rawPhotos = form.getAll("photos").filter((entry) => {
    if (entry instanceof File) return entry.size > 0 || entry.name !== "";
    return true;
  });
  if (rawPhotos.length > WORKER_COMPLAINT_MAX_PHOTOS) {
    return complaintError("WORKER_COMPLAINT_TOO_MANY_PHOTOS", 400);
  }

  const sanitizedPhotos: SanitizedComplaintPhoto[] = [];
  for (const item of rawPhotos) {
    if (!(item instanceof File)) {
      return complaintError("WORKER_COMPLAINT_PHOTO_INVALID", 400);
    }
    if (item.size < 1 || item.size > WORKER_COMPLAINT_PHOTO_MAX_BYTES) {
      return complaintError("WORKER_COMPLAINT_PHOTO_INVALID", 400);
    }
    const rawBytes = new Uint8Array(await item.arrayBuffer());
    const sanitized = await sanitizeWorkerComplaintPhoto({
      bytes: rawBytes,
      declaredMimeType: item.type,
    });
    if (!sanitized.ok) {
      return complaintError("WORKER_COMPLAINT_PHOTO_INVALID", 400);
    }
    sanitizedPhotos.push(sanitized.photo);
  }

  const complaintId = randomUUID();
  const uploadedKeys: string[] = [];
  const photoRecords: ComplaintPhotoUploadRecord[] = [];

  if (sanitizedPhotos.length > 0) {
    const storage = deps.storage;
    const bucket = storage?.bucket() ?? null;
    if (!storage || !bucket) {
      return complaintError("WORKER_COMPLAINT_STORAGE_UNAVAILABLE", 503);
    }

    try {
      for (let i = 0; i < sanitizedPhotos.length; i += 1) {
        const photo = sanitizedPhotos[i];
        const photoId = randomUUID();
        const key = storage.buildObjectKey({
          workerAccountId: workerRes.worker.worker_account_id,
          complaintId,
          photoId,
          mimeType: photo.mimeType,
        });
        await storage.putPhoto({
          key,
          bytes: photo.bytes,
          mimeType: photo.mimeType,
        });
        uploadedKeys.push(key);
        photoRecords.push({
          photo_id: photoId,
          sort_order: i + 1,
          storage_bucket: bucket,
          storage_key: key,
          mime_type: photo.mimeType,
          size_bytes: photo.sizeBytes,
          sha256: photo.sha256,
        });
      }
    } catch {
      await Promise.allSettled(uploadedKeys.map((key) => storage.deletePhoto(key)));
      return complaintError("WORKER_COMPLAINT_STORAGE_UNAVAILABLE", 503);
    }
  }

  const outcome = await deps.repository.createWorkerComplaint({
    auth_subject: workerRes.worker.auth_subject,
    app_user_id: workerRes.worker.app_user_id,
    category: fields.value.category,
    title: fields.value.title,
    description: fields.value.description,
    entry_id: fields.value.entry_id,
    is_confidential_to_pm: fields.value.is_confidential_to_pm,
    photos: photoRecords,
    idempotency_key: fields.value.idempotency_key,
    complaint_id: complaintId,
  });

  if (!outcome.ok) {
    if (uploadedKeys.length > 0 && deps.storage) {
      await Promise.allSettled(uploadedKeys.map((key) => deps.storage!.deletePhoto(key)));
    }
    return complaintError(outcome.code);
  }

  if (outcome.data.idempotent_replay && uploadedKeys.length > 0 && deps.storage) {
    await Promise.allSettled(uploadedKeys.map((key) => deps.storage!.deletePhoto(key)));
  }

  return complaintJson(outcome.data, outcome.data.idempotent_replay ? 200 : 201);
}

export async function handleWorkerGetComplaint(
  request: Request,
  complaintId: string,
  workerPortalEnabled: string | undefined,
  deps: Pick<WorkerComplaintsApiDependencies, "resolveSession" | "repository">,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return complaintError("CLIENT_AUTHORITY_FIELD_FORBIDDEN", 400);
  }
  const workerRes = await resolveWorker(deps, workerPortalEnabled);
  if (!workerRes.ok) return workerRes.response;

  if (!isUuid(complaintId)) {
    return complaintError("WORKER_COMPLAINT_NOT_FOUND", 404);
  }

  const outcome = await deps.repository.getWorkerComplaint({
    auth_subject: workerRes.worker.auth_subject,
    app_user_id: workerRes.worker.app_user_id,
    complaint_id: complaintId.toLowerCase(),
  });
  if (!outcome.ok) return complaintError(outcome.code);
  return complaintJson(outcome.data, 200);
}

export async function handleWorkerAddComplaintMessage(
  request: Request,
  complaintId: string,
  workerPortalEnabled: string | undefined,
  deps: Pick<WorkerComplaintsApiDependencies, "resolveSession" | "repository">,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return complaintError("CLIENT_AUTHORITY_FIELD_FORBIDDEN", 400);
  }
  if (workerPortalEnabled !== "true") {
    return complaintError("NOT_FOUND", 404);
  }
  if (!isSameOriginAuthRequest(request)) {
    return complaintError("CSRF_REJECTED", 403);
  }
  const workerRes = await resolveWorker(deps, workerPortalEnabled);
  if (!workerRes.ok) return workerRes.response;

  if (!isUuid(complaintId)) {
    return complaintError("WORKER_COMPLAINT_NOT_FOUND", 404);
  }

  const bodyRes = await readBoundedJson(request);
  if (!bodyRes.ok) return bodyRes.response;

  const parsed = parseWorkerComplaintMessageBody(
    bodyRes.value,
    request.headers.get("idempotency-key"),
  );
  if (!parsed.ok) return complaintError(parsed.code);

  const outcome = await deps.repository.addWorkerComplaintMessage({
    auth_subject: workerRes.worker.auth_subject,
    app_user_id: workerRes.worker.app_user_id,
    complaint_id: complaintId.toLowerCase(),
    body: parsed.value.body,
    idempotency_key: parsed.value.idempotency_key,
  });
  if (!outcome.ok) return complaintError(outcome.code);
  return complaintJson(outcome.data, outcome.data.idempotent_replay ? 200 : 201);
}

export async function handleWorkerAppealComplaint(
  request: Request,
  complaintId: string,
  workerPortalEnabled: string | undefined,
  deps: Pick<WorkerComplaintsApiDependencies, "resolveSession" | "repository">,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return appealError("CLIENT_AUTHORITY_FIELD_FORBIDDEN", 400);
  }
  if (workerPortalEnabled !== "true") {
    return appealError("NOT_FOUND", 404);
  }
  if (!isSameOriginAuthRequest(request)) {
    return appealError("CSRF_REJECTED", 403);
  }
  const workerRes = await resolveWorker(deps, workerPortalEnabled);
  if (!workerRes.ok) {
    const raw = (await workerRes.response.json().catch(() => null)) as
      | { code?: WorkerComplaintErrorCode; message?: string }
      | null;
    return complaintJson(
      {
        ok: false,
        code: raw?.code ?? "UNAUTHENTICATED",
        message: raw?.message ?? workerComplaintErrorMessage("UNAUTHENTICATED"),
      },
      workerRes.response.status,
    );
  }

  if (!isUuid(complaintId)) {
    return appealError("WORKER_COMPLAINT_NOT_FOUND", 404);
  }

  const bodyRes = await readBoundedJson(request);
  if (!bodyRes.ok) {
    const raw = (await bodyRes.response.json().catch(() => null)) as
      | { code?: WorkerComplaintErrorCode; message?: string }
      | null;
    return complaintJson(
      {
        ok: false,
        code: raw?.code ?? "WORKER_COMPLAINT_INVALID_INPUT",
        message: raw?.message ?? workerComplaintErrorMessage("WORKER_COMPLAINT_INVALID_INPUT"),
      },
      bodyRes.response.status,
    );
  }

  const parsed = parseWorkerComplaintAppealBody(
    bodyRes.value,
    request.headers.get("idempotency-key"),
  );
  if (!parsed.ok) return appealError(parsed.code);

  const outcome = await deps.repository.appealWorkerComplaint({
    auth_subject: workerRes.worker.auth_subject,
    app_user_id: workerRes.worker.app_user_id,
    complaint_id: complaintId.toLowerCase(),
    reason: parsed.value.reason,
    idempotency_key: parsed.value.idempotency_key,
  });
  if (!outcome.ok) return appealError(outcome.code);
  return complaintJson(
    {
      ok: true,
      data: outcome.data,
      idempotent_replay: outcome.data.idempotent_replay,
      complaint: outcome.data.complaint,
    },
    outcome.data.idempotent_replay ? 200 : 201,
  );
}

export async function handleWorkerGetComplaintPhoto(
  request: Request,
  complaintId: string,
  photoId: string,
  workerPortalEnabled: string | undefined,
  deps: WorkerComplaintsApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return complaintError("CLIENT_AUTHORITY_FIELD_FORBIDDEN", 400);
  }
  const workerRes = await resolveWorker(deps, workerPortalEnabled);
  if (!workerRes.ok) return workerRes.response;

  if (!isUuid(complaintId) || !isUuid(photoId)) {
    return complaintError("WORKER_COMPLAINT_PHOTO_NOT_FOUND", 404);
  }

  const metaOutcome = await deps.repository.getWorkerComplaintPhotoMeta({
    auth_subject: workerRes.worker.auth_subject,
    app_user_id: workerRes.worker.app_user_id,
    complaint_id: complaintId.toLowerCase(),
    photo_id: photoId.toLowerCase(),
  });
  if (!metaOutcome.ok) return complaintError(metaOutcome.code);
  return streamVerifiedPhoto(metaOutcome.data, deps.storage);
}

// =============================================================================
// 2. Internal BI Handlers (/api/worker-complaints*)
// =============================================================================

export async function handleBiGetComplaintsAccess(
  request: Request,
  directEntryApiEnabled: string | undefined,
  deps: Pick<WorkerComplaintsApiDependencies, "resolveSession" | "repository">,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return complaintError("CLIENT_AUTHORITY_FIELD_FORBIDDEN", 400);
  }
  const staffRes = await resolveInternalStaff(deps, directEntryApiEnabled);
  if (!staffRes.ok) return staffRes.response;

  const outcome = await deps.repository.getBiAccess({
    auth_subject: staffRes.actor.auth_subject,
    app_user_id: staffRes.actor.app_user_id,
  });
  if (!outcome.ok) return complaintError(outcome.code);
  return complaintJson(outcome.data, 200);
}

export async function handleBiListComplaints(
  request: Request,
  directEntryApiEnabled: string | undefined,
  deps: Pick<WorkerComplaintsApiDependencies, "resolveSession" | "repository">,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return complaintError("CLIENT_AUTHORITY_FIELD_FORBIDDEN", 400);
  }
  const staffRes = await resolveInternalStaff(deps, directEntryApiEnabled);
  if (!staffRes.ok) return staffRes.response;

  const url = parseUrl(request);
  if (!url) return complaintError("WORKER_COMPLAINT_INVALID_INPUT", 400);
  const query = parseBiComplaintsListQuery(url);
  if (!query.ok) return complaintError(query.code);

  const outcome = await deps.repository.listBiComplaints({
    auth_subject: staffRes.actor.auth_subject,
    app_user_id: staffRes.actor.app_user_id,
    ...query.value,
  });
  if (!outcome.ok) return complaintError(outcome.code);
  return complaintJson(outcome.data, 200);
}

export async function handleBiGetComplaint(
  request: Request,
  complaintId: string,
  directEntryApiEnabled: string | undefined,
  deps: Pick<WorkerComplaintsApiDependencies, "resolveSession" | "repository">,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return complaintError("CLIENT_AUTHORITY_FIELD_FORBIDDEN", 400);
  }
  const staffRes = await resolveInternalStaff(deps, directEntryApiEnabled);
  if (!staffRes.ok) return staffRes.response;

  if (!isUuid(complaintId)) {
    return complaintError("WORKER_COMPLAINT_NOT_FOUND", 404);
  }

  const outcome = await deps.repository.getBiComplaint({
    auth_subject: staffRes.actor.auth_subject,
    app_user_id: staffRes.actor.app_user_id,
    complaint_id: complaintId.toLowerCase(),
  });
  if (!outcome.ok) return complaintError(outcome.code);
  return complaintJson(outcome.data, 200);
}

export async function handleBiUpdateComplaint(
  request: Request,
  complaintId: string,
  directEntryApiEnabled: string | undefined,
  deps: Pick<WorkerComplaintsApiDependencies, "resolveSession" | "repository">,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return complaintError("CLIENT_AUTHORITY_FIELD_FORBIDDEN", 400);
  }
  if (directEntryApiEnabled !== "true") {
    return complaintError("NOT_FOUND", 404);
  }
  if (!isSameOriginAuthRequest(request)) {
    return complaintError("CSRF_REJECTED", 403);
  }
  const staffRes = await resolveInternalStaff(deps, directEntryApiEnabled);
  if (!staffRes.ok) return staffRes.response;

  if (!isUuid(complaintId)) {
    return complaintError("WORKER_COMPLAINT_NOT_FOUND", 404);
  }

  const bodyRes = await readBoundedJson(request);
  if (!bodyRes.ok) return bodyRes.response;

  const parsed = parseBiUpdateComplaintBody(
    bodyRes.value,
    request.headers.get("idempotency-key"),
  );
  if (!parsed.ok) return complaintError(parsed.code);

  const outcome = await deps.repository.updateBiComplaint({
    auth_subject: staffRes.actor.auth_subject,
    app_user_id: staffRes.actor.app_user_id,
    complaint_id: complaintId.toLowerCase(),
    ...parsed.value,
  });
  if (!outcome.ok) return complaintError(outcome.code);

  // Trigger #5a (fail-open): complaint status/resolution updated
  void notifyWorkerComplaintReply({
    complaint_id: complaintId.toLowerCase(),
    kind: "STATUS_UPDATED",
    status: outcome.data.complaint?.status,
    dedupe_suffix: `status:${outcome.data.complaint?.version ?? parsed.value.idempotency_key}`,
  }).catch(() => undefined);

  return complaintJson(outcome.data, 200);
}

export async function handleBiAddComplaintMessage(
  request: Request,
  complaintId: string,
  directEntryApiEnabled: string | undefined,
  deps: Pick<WorkerComplaintsApiDependencies, "resolveSession" | "repository">,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return complaintError("CLIENT_AUTHORITY_FIELD_FORBIDDEN", 400);
  }
  if (directEntryApiEnabled !== "true") {
    return complaintError("NOT_FOUND", 404);
  }
  if (!isSameOriginAuthRequest(request)) {
    return complaintError("CSRF_REJECTED", 403);
  }
  const staffRes = await resolveInternalStaff(deps, directEntryApiEnabled);
  if (!staffRes.ok) return staffRes.response;

  if (!isUuid(complaintId)) {
    return complaintError("WORKER_COMPLAINT_NOT_FOUND", 404);
  }

  const bodyRes = await readBoundedJson(request);
  if (!bodyRes.ok) return bodyRes.response;

  const parsed = parseBiComplaintMessageBody(
    bodyRes.value,
    request.headers.get("idempotency-key"),
  );
  if (!parsed.ok) return complaintError(parsed.code);

  const outcome = await deps.repository.addBiComplaintMessage({
    auth_subject: staffRes.actor.auth_subject,
    app_user_id: staffRes.actor.app_user_id,
    complaint_id: complaintId.toLowerCase(),
    ...parsed.value,
  });
  if (!outcome.ok) return complaintError(outcome.code);

  // Trigger #5a (fail-open): staff replied to worker complaint
  if (!outcome.data.idempotent_replay) {
    void notifyWorkerComplaintReply({
      complaint_id: complaintId.toLowerCase(),
      kind: "MESSAGE",
      dedupe_suffix: `msg:${parsed.value.idempotency_key}`,
    }).catch(() => undefined);
  }

  return complaintJson(outcome.data, outcome.data.idempotent_replay ? 200 : 201);
}

export async function handleBiGetComplaintPhoto(
  request: Request,
  complaintId: string,
  photoId: string,
  directEntryApiEnabled: string | undefined,
  deps: WorkerComplaintsApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return complaintError("CLIENT_AUTHORITY_FIELD_FORBIDDEN", 400);
  }
  const staffRes = await resolveInternalStaff(deps, directEntryApiEnabled);
  if (!staffRes.ok) return staffRes.response;

  if (!isUuid(complaintId) || !isUuid(photoId)) {
    return complaintError("WORKER_COMPLAINT_PHOTO_NOT_FOUND", 404);
  }

  const metaOutcome = await deps.repository.getBiComplaintPhotoMeta({
    auth_subject: staffRes.actor.auth_subject,
    app_user_id: staffRes.actor.app_user_id,
    complaint_id: complaintId.toLowerCase(),
    photo_id: photoId.toLowerCase(),
  });
  if (!metaOutcome.ok) return complaintError(metaOutcome.code);
  return streamVerifiedPhoto(metaOutcome.data, deps.storage);
}

export async function handleBiGetComplaintsAnalytics(
  request: Request,
  directEntryApiEnabled: string | undefined,
  deps: Pick<WorkerComplaintsApiDependencies, "resolveSession" | "repository">,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return complaintError("CLIENT_AUTHORITY_FIELD_FORBIDDEN", 400);
  }
  const staffRes = await resolveInternalStaff(deps, directEntryApiEnabled);
  if (!staffRes.ok) return staffRes.response;

  const url = parseUrl(request);
  if (!url) return complaintError("WORKER_COMPLAINT_INVALID_INPUT", 400);
  const query = parseBiComplaintsAnalyticsQuery(url);
  if (!query.ok) return complaintError(query.code);

  const outcome = await deps.repository.getBiComplaintsAnalytics({
    auth_subject: staffRes.actor.auth_subject,
    app_user_id: staffRes.actor.app_user_id,
    from_date: query.value.from_date,
    to_date: query.value.to_date,
  });
  if (!outcome.ok) return complaintError(outcome.code);
  return complaintJson(outcome.data, 200);
}
