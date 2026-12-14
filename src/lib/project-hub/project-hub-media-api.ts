import "server-only";

import { createHash, randomUUID } from "node:crypto";
import { readBoundedMultipartBody } from "../attendance/attendance-api.ts";
import type { DirectEntrySessionResult } from "../auth/direct-entry-session-core.ts";
import { validateClientBusinessPayload } from "../auth/direct-entry-v2.ts";
import { isSameOriginAuthRequest } from "../auth/same-origin-auth-request.ts";
import { readBoundedJson } from "../direct-entry/write-api.ts";
import { isUuid, noStoreJson } from "../http/direct-entry-api-guard.ts";
import { parseProjectIdParam } from "./project-hub-contract.ts";
import type { ProjectHubActorRef } from "./project-hub-repository.ts";
import {
  PROJECT_MEDIA_MAX_FILES_PER_UPLOAD,
  PROJECT_MEDIA_MAX_FILE_BYTES,
  isMediaUuid,
  parseAlbumTitleText,
  parseCreateMediaAlbumBody,
  parseDeleteMediaAlbumBody,
  parseMediaUuidParam,
  parsePhotoCaptionText,
  parseUpdateMediaAlbumBody,
  parseUpdateMediaPhotoBody,
  projectMediaErrorMessage,
  projectMediaHttpStatusForError,
  type ProjectMediaAlbumSummary,
  type ProjectMediaErrorCode,
  type ProjectMediaPhoto,
} from "./project-hub-media-contract.ts";
import type {
  ProjectHubMediaRepository,
  ProjectMediaOutcome,
} from "./project-hub-media-repository.ts";
import {
  ProjectMediaStorageError,
  sanitizeProjectPhoto,
  type ProjectMediaStorage,
} from "./project-hub-media-storage.ts";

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

const ALLOWED_UPLOAD_FIELDS = new Set([
  "file",
  "files",
  "album_id",
  "new_album_title",
  "new_album_is_public",
  "caption",
  "is_cover",
]);

const MULTIPART_OVERHEAD_BYTES = 1024 * 1024;

export type ProjectHubMediaApiDependencies = {
  resolveSession(): Promise<DirectEntrySessionResult>;
  repository: ProjectHubMediaRepository;
  storage?: ProjectMediaStorage;
};

export type PublicProjectPhotoApiDependencies = {
  repository: Pick<ProjectHubMediaRepository, "getPublicPhotoMeta">;
  storage?: ProjectMediaStorage;
};

function projectMediaError(code: ProjectMediaErrorCode): Response {
  return noStoreJson(
    { ok: false, code, message: projectMediaErrorMessage(code) },
    projectMediaHttpStatusForError(code),
  );
}

function projectMediaOk<T>(data: T, status = 200): Response {
  return noStoreJson({ ok: true, data }, status);
}

function publicJsonError(code: "NOT_FOUND" | "PUBLIC_JOBS_UNAVAILABLE", status: 404 | 503): Response {
  return Response.json(
    { code },
    {
      status,
      headers: {
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    },
  );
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

function matchesIfNoneMatch(headerValue: string | null, quotedEtag: string): boolean {
  if (!headerValue) return false;
  const rawSha = quotedEtag.slice(1, -1);
  return headerValue
    .split(",")
    .map((part) => part.trim())
    .some((candidate) => {
      if (candidate === "*") return true;
      const normalized = candidate.startsWith("W/") ? candidate.slice(2).trim() : candidate;
      return normalized === quotedEtag || normalized === rawSha;
    });
}

async function resolveProjectHubActor(
  dependencies: Pick<ProjectHubMediaApiDependencies, "resolveSession">,
): Promise<{ ok: true; actor: ProjectHubActorRef } | { ok: false; response: Response }> {
  let session: DirectEntrySessionResult;
  try {
    session = await dependencies.resolveSession();
  } catch {
    return { ok: false, response: projectMediaError("PROJECT_UNAVAILABLE") };
  }

  if (!session.actor.ok) {
    return {
      ok: false,
      response:
        session.actor.reason === "UNAUTHENTICATED"
          ? projectMediaError("UNAUTHENTICATED")
          : projectMediaError("ACTOR_NOT_AVAILABLE"),
    };
  }

  const actor = session.actor.actor;
  if (!actor || actor.enabled !== true || !isUuid(actor.auth_subject) || !isUuid(actor.app_user_id)) {
    return { ok: false, response: projectMediaError("ACTOR_NOT_AVAILABLE") };
  }

  if (actor.partner_account != null || actor.worker_account != null) {
    return { ok: false, response: projectMediaError("PROJECT_HUB_FORBIDDEN") };
  }

  return {
    ok: true,
    actor: {
      auth_subject: actor.auth_subject,
      app_user_id: actor.app_user_id,
    },
  };
}

async function parseMutationJson(
  request: Request,
): Promise<{ ok: true; body: unknown } | { ok: false; response: Response }> {
  if (!isSameOriginAuthRequest(request)) {
    return { ok: false, response: projectMediaError("CSRF_REJECTED") };
  }
  const contentType = request.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  if (contentType !== "application/json") {
    return { ok: false, response: projectMediaError("CONTENT_TYPE_INVALID") };
  }
  const body = await readBoundedJson(request);
  if (body === null) {
    return { ok: false, response: projectMediaError("BODY_INVALID") };
  }
  try {
    if (!validateClientBusinessPayload(body).ok) {
      return { ok: false, response: projectMediaError("CLIENT_AUTHORITY_FIELD_FORBIDDEN") };
    }
  } catch {
    return { ok: false, response: projectMediaError("PROJECT_INPUT_INVALID") };
  }
  return { ok: true, body };
}

async function executeWithActor<T>(
  dependencies: ProjectHubMediaApiDependencies,
  run: (actor: ProjectHubActorRef) => Promise<ProjectMediaOutcome<T>>,
  successStatus = 200,
): Promise<Response> {
  const actor = await resolveProjectHubActor(dependencies);
  if (!actor.ok) return actor.response;

  try {
    const outcome = await run(actor.actor);
    if (!outcome.ok) return projectMediaError(outcome.code);
    return projectMediaOk(outcome.data, successStatus);
  } catch {
    return projectMediaError("PROJECT_UNAVAILABLE");
  }
}

function readSingleStringField(
  formData: FormData,
  fieldName: string,
): { ok: true; value: string | null } | { ok: false } {
  const values = formData.getAll(fieldName);
  if (values.length === 0) return { ok: true, value: null };
  if (values.length !== 1 || typeof values[0] !== "string") return { ok: false };
  return { ok: true, value: values[0] };
}

function parseFormBoolean(
  raw: string | null,
  fallback: boolean,
): boolean | null {
  if (raw === null || raw.trim() === "") return fallback;
  const normalized = raw.trim().toLowerCase();
  if (normalized === "true" || normalized === "1") return true;
  if (normalized === "false" || normalized === "0") return false;
  return null;
}

async function serveStoredPhoto(input: {
  request: Request;
  meta: { storage_key: string; mime_type: string; sha256: string };
  storage: ProjectMediaStorage | undefined;
  cacheControl: string;
  extraHeaders?: Record<string, string>;
  onNotFound: () => Response;
  onUnavailable: () => Response;
}): Promise<Response> {
  const etag = `"${input.meta.sha256}"`;
  const commonHeaders: Record<string, string> = {
    ETag: etag,
    "Cache-Control": input.cacheControl,
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox",
    "Referrer-Policy": "no-referrer",
    ...(input.extraHeaders ?? {}),
  };

  if (matchesIfNoneMatch(input.request.headers.get("if-none-match"), etag)) {
    return new Response(null, { status: 304, headers: commonHeaders });
  }

  if (!input.storage || !input.storage.available()) {
    return input.onUnavailable();
  }

  try {
    const stored = await input.storage.getPhoto(input.meta.storage_key);
    if (!stored) {
      return input.onNotFound();
    }
    const digest = createHash("sha256").update(stored.bytes).digest("hex");
    if (digest !== input.meta.sha256) {
      return input.onUnavailable();
    }
    return new Response(Buffer.from(stored.bytes), {
      status: 200,
      headers: {
        ...commonHeaders,
        "Content-Type": input.meta.mime_type,
        "Content-Length": String(stored.bytes.byteLength),
      },
    });
  } catch {
    return input.onUnavailable();
  }
}

// -----------------------------------------------------------------------------
// 1. GET /api/projects/[projectId]/media
// -----------------------------------------------------------------------------
export async function handleListProjectMedia(
  request: Request,
  projectId: string,
  dependencies: ProjectHubMediaApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return projectMediaError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }
  const id = parseProjectIdParam(projectId);
  if (!id.ok) return projectMediaError("PROJECT_INPUT_INVALID");
  const url = parseRequestUrl(request);
  if (!url || !url.searchParams.keys().next().done) {
    return projectMediaError("PROJECT_INPUT_INVALID");
  }
  return executeWithActor(dependencies, (actor) =>
    dependencies.repository.listMedia({ ...actor, project_id: id.value }),
  );
}

// -----------------------------------------------------------------------------
// 2. POST /api/projects/[projectId]/media/albums
// -----------------------------------------------------------------------------
export async function handleCreateMediaAlbum(
  request: Request,
  projectId: string,
  dependencies: ProjectHubMediaApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return projectMediaError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }
  const id = parseProjectIdParam(projectId);
  if (!id.ok) return projectMediaError("PROJECT_INPUT_INVALID");
  const raw = await parseMutationJson(request);
  if (!raw.ok) return raw.response;
  const parsed = parseCreateMediaAlbumBody(raw.body);
  if (!parsed.ok) return projectMediaError(parsed.code);

  return executeWithActor(
    dependencies,
    (actor) =>
      dependencies.repository.createAlbum({
        ...actor,
        project_id: id.value,
        ...parsed.value,
      }),
    201,
  );
}

// -----------------------------------------------------------------------------
// 3. PATCH /api/projects/[projectId]/media/albums/[albumId]
// -----------------------------------------------------------------------------
export async function handleUpdateMediaAlbum(
  request: Request,
  projectId: string,
  albumId: string,
  dependencies: ProjectHubMediaApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return projectMediaError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }
  const pid = parseProjectIdParam(projectId);
  const aid = parseMediaUuidParam(albumId);
  if (!pid.ok || !aid.ok) return projectMediaError("PROJECT_INPUT_INVALID");

  const raw = await parseMutationJson(request);
  if (!raw.ok) return raw.response;
  const parsed = parseUpdateMediaAlbumBody(raw.body);
  if (!parsed.ok) return projectMediaError(parsed.code);

  return executeWithActor(dependencies, (actor) =>
    dependencies.repository.updateAlbum({
      ...actor,
      project_id: pid.value,
      album_id: aid.value,
      ...parsed.value,
    }),
  );
}

// -----------------------------------------------------------------------------
// 4. DELETE /api/projects/[projectId]/media/albums/[albumId]
// -----------------------------------------------------------------------------
export async function handleDeleteMediaAlbum(
  request: Request,
  projectId: string,
  albumId: string,
  dependencies: ProjectHubMediaApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return projectMediaError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }
  const pid = parseProjectIdParam(projectId);
  const aid = parseMediaUuidParam(albumId);
  if (!pid.ok || !aid.ok) return projectMediaError("PROJECT_INPUT_INVALID");

  const raw = await parseMutationJson(request);
  if (!raw.ok) return raw.response;
  const parsed = parseDeleteMediaAlbumBody(raw.body);
  if (!parsed.ok) return projectMediaError(parsed.code);
  if (parsed.value.target_album_id === aid.value) {
    return projectMediaError("PROJECT_INPUT_INVALID");
  }

  const actor = await resolveProjectHubActor(dependencies);
  if (!actor.ok) return actor.response;

  try {
    const outcome = await dependencies.repository.deleteAlbum({
      ...actor.actor,
      project_id: pid.value,
      album_id: aid.value,
      ...parsed.value,
    });
    if (!outcome.ok) return projectMediaError(outcome.code);

    if (
      outcome.data.deleted_storage_keys.length > 0 &&
      dependencies.storage &&
      dependencies.storage.available()
    ) {
      await Promise.allSettled(
        outcome.data.deleted_storage_keys.map((key) => dependencies.storage!.deletePhoto(key)),
      );
    }

    return projectMediaOk({
      album_id: outcome.data.album_id,
      deleted: outcome.data.deleted,
      moved_photo_count: outcome.data.moved_photo_count,
      deleted_photo_count: outcome.data.deleted_photo_count,
    });
  } catch {
    return projectMediaError("PROJECT_UNAVAILABLE");
  }
}

// -----------------------------------------------------------------------------
// 5. POST /api/projects/[projectId]/media/photos
// -----------------------------------------------------------------------------
export async function handleUploadMediaPhotos(
  request: Request,
  projectId: string,
  dependencies: ProjectHubMediaApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return projectMediaError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }
  if (!isSameOriginAuthRequest(request)) {
    return projectMediaError("CSRF_REJECTED");
  }
  const pid = parseProjectIdParam(projectId);
  if (!pid.ok) return projectMediaError("PROJECT_INPUT_INVALID");

  const actor = await resolveProjectHubActor(dependencies);
  if (!actor.ok) return actor.response;

  // SEC-15: Verify media management authority BEFORE reading request body, sharp decoding, or R2 writes.
  let authzOutcome;
  try {
    authzOutcome = await dependencies.repository.assertManageMedia({
      ...actor.actor,
      project_id: pid.value,
    });
  } catch {
    return projectMediaError("PROJECT_UNAVAILABLE");
  }
  if (!authzOutcome.ok) {
    return projectMediaError(authzOutcome.code);
  }

  if (!dependencies.storage || !dependencies.storage.available()) {
    return projectMediaError("PROJECT_MEDIA_STORAGE_UNAVAILABLE");
  }

  const rawContentType = request.headers.get("content-type") ?? "";
  const contentType = rawContentType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (contentType !== "multipart/form-data") {
    return projectMediaError("CONTENT_TYPE_INVALID");
  }

  const maxBodyBytes =
    PROJECT_MEDIA_MAX_FILE_BYTES * PROJECT_MEDIA_MAX_FILES_PER_UPLOAD +
    MULTIPART_OVERHEAD_BYTES;
  const boundedBody = await readBoundedMultipartBody(request, maxBodyBytes);
  if (!boundedBody.ok) {
    return projectMediaError("PROJECT_MEDIA_FILE_INVALID");
  }

  let formData: FormData;
  try {
    const multipartRequest = new Request(request.url, {
      method: "POST",
      headers: { "content-type": rawContentType },
      body: Buffer.from(boundedBody.bytes),
    });
    formData = await multipartRequest.formData();
  } catch {
    return projectMediaError("PROJECT_MEDIA_FILE_INVALID");
  }

  const keyProbe: Record<string, true> = {};
  for (const key of formData.keys()) {
    keyProbe[key] = true;
  }
  try {
    if (!validateClientBusinessPayload(keyProbe).ok) {
      return projectMediaError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
    }
  } catch {
    return projectMediaError("PROJECT_INPUT_INVALID");
  }
  for (const key of Object.keys(keyProbe)) {
    if (!ALLOWED_UPLOAD_FIELDS.has(key)) {
      return projectMediaError("PROJECT_INPUT_INVALID");
    }
  }

  const albumIdField = readSingleStringField(formData, "album_id");
  const newAlbumTitleField = readSingleStringField(formData, "new_album_title");
  const newAlbumPublicField = readSingleStringField(formData, "new_album_is_public");
  const captionField = readSingleStringField(formData, "caption");
  const isCoverField = readSingleStringField(formData, "is_cover");
  if (
    !albumIdField.ok ||
    !newAlbumTitleField.ok ||
    !newAlbumPublicField.ok ||
    !captionField.ok ||
    !isCoverField.ok
  ) {
    return projectMediaError("PROJECT_INPUT_INVALID");
  }

  let albumId: string | null = null;
  if (albumIdField.value !== null && albumIdField.value.trim() !== "") {
    if (!isMediaUuid(albumIdField.value.trim())) {
      return projectMediaError("PROJECT_INPUT_INVALID");
    }
    albumId = albumIdField.value.trim().toLowerCase();
  }

  let newAlbumTitle: string | null = null;
  if (newAlbumTitleField.value !== null && newAlbumTitleField.value.trim() !== "") {
    newAlbumTitle = parseAlbumTitleText(newAlbumTitleField.value);
    if (!newAlbumTitle) return projectMediaError("PROJECT_INPUT_INVALID");
  }

  if ((albumId === null) === (newAlbumTitle === null)) {
    return projectMediaError("PROJECT_INPUT_INVALID");
  }

  let newAlbumIsPublic: boolean | null = null;
  if (newAlbumTitle !== null) {
    newAlbumIsPublic = parseFormBoolean(newAlbumPublicField.value, false);
    if (newAlbumIsPublic === null) return projectMediaError("PROJECT_INPUT_INVALID");
  } else if (
    newAlbumPublicField.value !== null &&
    newAlbumPublicField.value.trim() !== ""
  ) {
    return projectMediaError("PROJECT_INPUT_INVALID");
  }

  const caption = parsePhotoCaptionText(captionField.value);
  if (caption === undefined) {
    return projectMediaError("PROJECT_INPUT_INVALID");
  }

  const isCover = parseFormBoolean(isCoverField.value, false);
  if (isCover === null) {
    return projectMediaError("PROJECT_INPUT_INVALID");
  }

  const rawFiles = [...formData.getAll("file"), ...formData.getAll("files")];
  if (rawFiles.length === 0) {
    return projectMediaError("PROJECT_MEDIA_FILE_INVALID");
  }
  if (rawFiles.length > PROJECT_MEDIA_MAX_FILES_PER_UPLOAD) {
    return projectMediaError("PROJECT_INPUT_INVALID");
  }

  const files: File[] = [];
  for (const entry of rawFiles) {
    if (typeof entry === "string" || typeof (entry as Blob).arrayBuffer !== "function") {
      return projectMediaError("PROJECT_MEDIA_FILE_INVALID");
    }
    const file = entry as File;
    if (
      typeof file.size === "number" &&
      (file.size < 1 || file.size > PROJECT_MEDIA_MAX_FILE_BYTES)
    ) {
      return projectMediaError("PROJECT_MEDIA_FILE_INVALID");
    }
    files.push(file);
  }

  const sanitizedList = [];
  try {
    for (const file of files) {
      const rawBytes = Buffer.from(await file.arrayBuffer());
      const sanitized = await sanitizeProjectPhoto({
        bytes: rawBytes,
        declaredMimeType: typeof file.type === "string" ? file.type : null,
      });
      sanitizedList.push(sanitized);
    }
  } catch (error) {
    if (error instanceof ProjectMediaStorageError) {
      return projectMediaError(error.code);
    }
    return projectMediaError("PROJECT_MEDIA_FILE_INVALID");
  }

  let activeAlbumId = albumId;
  let latestAlbum: ProjectMediaAlbumSummary | null = null;
  const uploadedPhotos: ProjectMediaPhoto[] = [];

  for (let i = 0; i < sanitizedList.length; i += 1) {
    const sanitized = sanitizedList[i];
    const photoId = randomUUID();
    let objectKey: string;
    try {
      objectKey = dependencies.storage.buildObjectKey(pid.value, photoId);
      await dependencies.storage.putPhoto({
        objectKey,
        bytes: sanitized.bytes,
        mimeType: sanitized.mimeType,
      });
    } catch (error) {
      if (error instanceof ProjectMediaStorageError) {
        return projectMediaError(error.code);
      }
      return projectMediaError("PROJECT_MEDIA_STORAGE_UNAVAILABLE");
    }

    let registered;
    try {
      registered = await dependencies.repository.registerPhoto({
        ...actor.actor,
        project_id: pid.value,
        photo_id: photoId,
        album_id: activeAlbumId,
        new_album_title: activeAlbumId ? null : newAlbumTitle,
        new_album_is_public: activeAlbumId ? null : newAlbumIsPublic,
        storage_key: objectKey,
        mime_type: sanitized.mimeType,
        byte_size: sanitized.byteSize,
        width: sanitized.width,
        height: sanitized.height,
        sha256: sanitized.sha256,
        caption,
        is_cover: i === 0 ? isCover : false,
      });
    } catch {
      await dependencies.storage.deletePhoto(objectKey).catch(() => undefined);
      return projectMediaError("PROJECT_UNAVAILABLE");
    }

    if (!registered.ok) {
      await dependencies.storage.deletePhoto(objectKey).catch(() => undefined);
      return projectMediaError(registered.code);
    }

    activeAlbumId = registered.data.album.album_id;
    latestAlbum = registered.data.album;
    uploadedPhotos.push(registered.data.photo);
  }

  return projectMediaOk({ album: latestAlbum!, photos: uploadedPhotos }, 201);
}

// -----------------------------------------------------------------------------
// 6. GET /api/projects/[projectId]/media/photos/[photoId]
// -----------------------------------------------------------------------------
export async function handleGetInternalMediaPhoto(
  request: Request,
  projectId: string,
  photoId: string,
  dependencies: ProjectHubMediaApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return projectMediaError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }
  const pid = parseProjectIdParam(projectId);
  const phid = parseMediaUuidParam(photoId);
  if (!pid.ok || !phid.ok) return projectMediaError("PROJECT_INPUT_INVALID");

  const actor = await resolveProjectHubActor(dependencies);
  if (!actor.ok) return actor.response;

  let metaOutcome;
  try {
    metaOutcome = await dependencies.repository.getPhotoMeta({
      ...actor.actor,
      project_id: pid.value,
      photo_id: phid.value,
    });
  } catch {
    return projectMediaError("PROJECT_UNAVAILABLE");
  }

  if (!metaOutcome.ok) return projectMediaError(metaOutcome.code);
  if (!metaOutcome.data) return projectMediaError("PROJECT_MEDIA_PHOTO_NOT_FOUND");

  return serveStoredPhoto({
    request,
    meta: metaOutcome.data,
    storage: dependencies.storage,
    cacheControl: "private, no-cache, must-revalidate",
    extraHeaders: {
      Vary: "Cookie",
      "Referrer-Policy": "no-referrer",
    },
    onNotFound: () => projectMediaError("PROJECT_MEDIA_PHOTO_NOT_FOUND"),
    onUnavailable: () => projectMediaError("PROJECT_MEDIA_STORAGE_UNAVAILABLE"),
  });
}

// -----------------------------------------------------------------------------
// 7. PATCH /api/projects/[projectId]/media/photos/[photoId]
// -----------------------------------------------------------------------------
export async function handleUpdateMediaPhoto(
  request: Request,
  projectId: string,
  photoId: string,
  dependencies: ProjectHubMediaApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return projectMediaError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }
  const pid = parseProjectIdParam(projectId);
  const phid = parseMediaUuidParam(photoId);
  if (!pid.ok || !phid.ok) return projectMediaError("PROJECT_INPUT_INVALID");

  const raw = await parseMutationJson(request);
  if (!raw.ok) return raw.response;
  const parsed = parseUpdateMediaPhotoBody(raw.body);
  if (!parsed.ok) return projectMediaError(parsed.code);

  return executeWithActor(dependencies, (actor) =>
    dependencies.repository.updatePhoto({
      ...actor,
      project_id: pid.value,
      photo_id: phid.value,
      patch: parsed.value,
    }),
  );
}

// -----------------------------------------------------------------------------
// 8. DELETE /api/projects/[projectId]/media/photos/[photoId]
// -----------------------------------------------------------------------------
export async function handleDeleteMediaPhoto(
  request: Request,
  projectId: string,
  photoId: string,
  dependencies: ProjectHubMediaApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return projectMediaError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }
  if (!isSameOriginAuthRequest(request)) {
    return projectMediaError("CSRF_REJECTED");
  }
  const pid = parseProjectIdParam(projectId);
  const phid = parseMediaUuidParam(photoId);
  if (!pid.ok || !phid.ok) return projectMediaError("PROJECT_INPUT_INVALID");

  const actor = await resolveProjectHubActor(dependencies);
  if (!actor.ok) return actor.response;

  try {
    const outcome = await dependencies.repository.deletePhoto({
      ...actor.actor,
      project_id: pid.value,
      photo_id: phid.value,
    });
    if (!outcome.ok) return projectMediaError(outcome.code);

    if (
      outcome.data.storage_key &&
      dependencies.storage &&
      dependencies.storage.available()
    ) {
      await dependencies.storage.deletePhoto(outcome.data.storage_key).catch(() => undefined);
    }

    return projectMediaOk({
      photo_id: outcome.data.photo_id,
      album_id: outcome.data.album_id,
      deleted: outcome.data.deleted,
    });
  } catch {
    return projectMediaError("PROJECT_UNAVAILABLE");
  }
}

// -----------------------------------------------------------------------------
// 9. GET /api/public/project-photos/[photoId]
// -----------------------------------------------------------------------------
export async function handleGetPublicProjectPhoto(
  request: Request,
  photoId: string,
  dependencies: PublicProjectPhotoApiDependencies,
): Promise<Response> {
  if (!isMediaUuid(photoId)) {
    return publicJsonError("NOT_FOUND", 404);
  }

  let metaOutcome;
  try {
    metaOutcome = await dependencies.repository.getPublicPhotoMeta(
      photoId.trim().toLowerCase(),
    );
  } catch {
    return publicJsonError("PUBLIC_JOBS_UNAVAILABLE", 503);
  }

  if (!metaOutcome.ok) {
    return publicJsonError("PUBLIC_JOBS_UNAVAILABLE", 503);
  }
  if (!metaOutcome.data) {
    return publicJsonError("NOT_FOUND", 404);
  }

  return serveStoredPhoto({
    request,
    meta: metaOutcome.data,
    storage: dependencies.storage,
    cacheControl: "public, max-age=0, s-maxage=0, must-revalidate",
    onNotFound: () => publicJsonError("NOT_FOUND", 404),
    onUnavailable: () => publicJsonError("PUBLIC_JOBS_UNAVAILABLE", 503),
  });
}
