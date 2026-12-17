import "server-only";

import { randomUUID } from "node:crypto";
import { readBoundedMultipartBody } from "../attendance/attendance-api.ts";
import type { DirectEntrySessionResult } from "../auth/direct-entry-session-core.ts";
import { validateClientBusinessPayload } from "../auth/direct-entry-v2.ts";
import { isSameOriginAuthRequest } from "../auth/same-origin-auth-request.ts";
import { isUuid, noStoreJson } from "../http/direct-entry-api-guard.ts";
import {
  BRANCH_ATTACHMENT_MAX_BYTES,
  BranchAttachmentStorageError,
  sanitizeBranchAttachment,
  type BranchAttachmentStorage,
} from "./branch-attachment-storage.ts";
import {
  BRANCH_MAX_JSON_BYTES,
  branchErrorMessage,
  branchHttpStatusForError,
  isBranchUuid,
  parseAssignBranchLeaderBody,
  parseAssignBranchStaffBody,
  parseBranchAttachmentCategory,
  parseBranchAttachmentTitle,
  parseBranchListQuery,
  parseCreateBranchBody,
  parseCreateBranchWarehouseBody,
  parseRevokeBranchLeaderBody,
  parseSetBranchProjectBody,
  parseUnassignBranchStaffBody,
  parseUpdateBranchBody,
  parseUpdateBranchLeaseBody,
  parseUpdateBranchNotesBody,
  parseUpdateBranchWarehouseBody,
  resolveBranchIdempotencyKey,
  type BranchErrorCode,
} from "./branch-contract.ts";
import type {
  BranchActorRef,
  BranchOutcome,
  BranchRepository,
} from "./branch-repository.ts";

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

const ATTACHMENT_UPLOAD_ALLOWED_FIELDS = new Set([
  "file",
  "category",
  "title",
  "idempotency_key",
]);

const MULTIPART_OVERHEAD_BYTES = 256 * 1024;

export type BranchApiDependencies = {
  resolveSession(): Promise<DirectEntrySessionResult>;
  repository: BranchRepository;
  storage?: BranchAttachmentStorage;
};

export function branchError(code: BranchErrorCode): Response {
  return noStoreJson(
    {
      ok: false,
      error: {
        code,
        message: branchErrorMessage(code),
      },
    },
    branchHttpStatusForError(code),
  );
}

export function branchOk<T>(data: T, status = 200): Response {
  return noStoreJson({ ok: true, data }, status);
}

export function hasDisallowedAuthorityHeaders(request: Request): boolean {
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

function safeDownloadFilename(rawName: string, fallbackExt: string): string {
  const cleaned = rawName
    .replace(/[\x00-\x1F\x7F"\\/;]/g, "_")
    .replace(/\s+/g, " ")
    .trim();
  const base = cleaned || `attachment.${fallbackExt}`;
  return base.slice(0, 120);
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

export async function resolveVerifiedActor(
  dependencies: BranchApiDependencies,
): Promise<{ ok: true; actor: BranchActorRef } | { ok: false; response: Response }> {
  let session: DirectEntrySessionResult;
  try {
    session = await dependencies.resolveSession();
  } catch {
    return { ok: false, response: branchError("BRANCH_UNAVAILABLE") };
  }

  if (!session.actor.ok) {
    return {
      ok: false,
      response:
        session.actor.reason === "UNAUTHENTICATED"
          ? branchError("UNAUTHENTICATED")
          : branchError("ACTOR_NOT_AVAILABLE"),
    };
  }

  const actor = session.actor.actor;
  if (!actor || actor.enabled !== true || !isUuid(actor.auth_subject) || !isUuid(actor.app_user_id)) {
    return { ok: false, response: branchError("ACTOR_NOT_AVAILABLE") };
  }

  if (actor.partner_account != null || actor.worker_account != null) {
    return { ok: false, response: branchError("BRANCH_FORBIDDEN") };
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
  options: { allowTargetAppUserId?: boolean } = {},
): Promise<{ ok: true; body: unknown } | { ok: false; response: Response }> {
  if (!isSameOriginAuthRequest(request)) {
    return { ok: false, response: branchError("CSRF_REJECTED") };
  }

  const contentType = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
  if (contentType !== "application/json") {
    return { ok: false, response: branchError("CONTENT_TYPE_INVALID") };
  }

  const rawBytes = await readBoundedMultipartBody(request, BRANCH_MAX_JSON_BYTES);
  if (!rawBytes.ok) {
    return { ok: false, response: branchError("BODY_INVALID") };
  }

  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder().decode(rawBytes.bytes)) as unknown;
  } catch {
    return { ok: false, response: branchError("BODY_INVALID") };
  }

  const authorityProbe =
    options.allowTargetAppUserId &&
    typeof body === "object" &&
    body !== null &&
    !Array.isArray(body)
      ? Object.fromEntries(Object.entries(body).filter(([key]) => key !== "app_user_id"))
      : body;

  try {
    if (!validateClientBusinessPayload(authorityProbe).ok) {
      return { ok: false, response: branchError("CLIENT_AUTHORITY_FIELD_FORBIDDEN") };
    }
  } catch {
    return { ok: false, response: branchError("BRANCH_INPUT_INVALID") };
  }

  return { ok: true, body };
}

async function executeWithActor<T>(
  dependencies: BranchApiDependencies,
  run: (actor: BranchActorRef) => Promise<BranchOutcome<T>>,
  successStatus: number | ((data: T) => number) = 200,
): Promise<Response> {
  const actor = await resolveVerifiedActor(dependencies);
  if (!actor.ok) return actor.response;

  try {
    const outcome = await run(actor.actor);
    if (!outcome.ok) return branchError(outcome.code);
    const status = typeof successStatus === "function" ? successStatus(outcome.data) : successStatus;
    return branchOk(outcome.data, status);
  } catch {
    return branchError("BRANCH_UNAVAILABLE");
  }
}

// ---------------------------------------------------------------------------
// 1. GET /api/branches & POST /api/branches
// ---------------------------------------------------------------------------

export async function handleListBranches(
  request: Request,
  dependencies: BranchApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return branchError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }
  const url = parseRequestUrl(request);
  if (!url) return branchError("BRANCH_INPUT_INVALID");

  const parsedQuery = parseBranchListQuery(url.searchParams);
  if (!parsedQuery.ok) return branchError(parsedQuery.code);

  return executeWithActor(dependencies, (actor) =>
    dependencies.repository.listBranches({
      ...actor,
      ...parsedQuery.value,
    }),
  );
}

export async function handleCreateBranch(
  request: Request,
  dependencies: BranchApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return branchError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }
  const raw = await parseMutationJson(request);
  if (!raw.ok) return raw.response;

  const parsed = parseCreateBranchBody(raw.body, request.headers.get("idempotency-key"));
  if (!parsed.ok) return branchError(parsed.code);

  return executeWithActor(
    dependencies,
    (actor) =>
      dependencies.repository.upsertBranch({
        ...actor,
        branch_id: null,
        ...parsed.value,
      }),
    (data) => (data.replayed ? 200 : 201),
  );
}

// ---------------------------------------------------------------------------
// 2. GET /api/branches/[branchId] & PATCH /api/branches/[branchId]
// ---------------------------------------------------------------------------

export async function handleGetBranchDetail(
  request: Request,
  branchId: string,
  dependencies: BranchApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return branchError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }
  if (!isBranchUuid(branchId)) {
    return branchError("BRANCH_NOT_FOUND");
  }
  const url = parseRequestUrl(request);
  if (!url || !url.searchParams.keys().next().done) {
    return branchError("BRANCH_INPUT_INVALID");
  }

  return executeWithActor(dependencies, (actor) =>
    dependencies.repository.getBranchDetail({
      ...actor,
      branch_id: branchId.trim().toLowerCase(),
    }),
  );
}

export async function handleUpdateBranch(
  request: Request,
  branchId: string,
  dependencies: BranchApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return branchError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }
  if (!isBranchUuid(branchId)) {
    return branchError("BRANCH_NOT_FOUND");
  }
  const raw = await parseMutationJson(request);
  if (!raw.ok) return raw.response;

  const parsed = parseUpdateBranchBody(raw.body, request.headers.get("idempotency-key"));
  if (!parsed.ok) return branchError(parsed.code);

  return executeWithActor(dependencies, (actor) =>
    dependencies.repository.upsertBranch({
      ...actor,
      branch_id: branchId.trim().toLowerCase(),
      ...parsed.value,
    }),
  );
}

// ---------------------------------------------------------------------------
// 3. PATCH /api/branches/[branchId]/notes
// ---------------------------------------------------------------------------

export async function handleUpdateBranchNotes(
  request: Request,
  branchId: string,
  dependencies: BranchApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return branchError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }
  if (!isBranchUuid(branchId)) {
    return branchError("BRANCH_NOT_FOUND");
  }
  const raw = await parseMutationJson(request);
  if (!raw.ok) return raw.response;

  const parsed = parseUpdateBranchNotesBody(raw.body, request.headers.get("idempotency-key"));
  if (!parsed.ok) return branchError(parsed.code);

  return executeWithActor(dependencies, (actor) =>
    dependencies.repository.updateNotes({
      ...actor,
      branch_id: branchId.trim().toLowerCase(),
      ...parsed.value,
    }),
  );
}

// ---------------------------------------------------------------------------
// 4. PATCH /api/branches/[branchId]/lease
// ---------------------------------------------------------------------------

export async function handleUpdateBranchLease(
  request: Request,
  branchId: string,
  dependencies: BranchApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return branchError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }
  if (!isBranchUuid(branchId)) {
    return branchError("BRANCH_NOT_FOUND");
  }
  const raw = await parseMutationJson(request);
  if (!raw.ok) return raw.response;

  const parsed = parseUpdateBranchLeaseBody(raw.body, request.headers.get("idempotency-key"));
  if (!parsed.ok) return branchError(parsed.code);

  return executeWithActor(dependencies, (actor) =>
    dependencies.repository.updateLease({
      ...actor,
      branch_id: branchId.trim().toLowerCase(),
      ...parsed.value,
    }),
  );
}

// ---------------------------------------------------------------------------
// 5. POST /api/branches/[branchId]/leaders
// 6. POST /api/branches/[branchId]/leaders/[assignmentId]/revoke
// ---------------------------------------------------------------------------

export async function handleAssignBranchLeader(
  request: Request,
  branchId: string,
  dependencies: BranchApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return branchError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }
  if (!isBranchUuid(branchId)) {
    return branchError("BRANCH_NOT_FOUND");
  }
  const raw = await parseMutationJson(request, { allowTargetAppUserId: true });
  if (!raw.ok) return raw.response;

  const parsed = parseAssignBranchLeaderBody(raw.body, request.headers.get("idempotency-key"));
  if (!parsed.ok) return branchError(parsed.code);

  return executeWithActor(
    dependencies,
    (actor) =>
      dependencies.repository.assignLeader({
        ...actor,
        branch_id: branchId.trim().toLowerCase(),
        ...parsed.value,
      }),
    (data) => (data.replayed ? 200 : 201),
  );
}

export async function handleRevokeBranchLeader(
  request: Request,
  branchId: string,
  assignmentId: string,
  dependencies: BranchApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return branchError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }
  if (!isBranchUuid(branchId) || !isBranchUuid(assignmentId)) {
    return branchError("BRANCH_ASSIGNMENT_NOT_FOUND");
  }
  const raw = await parseMutationJson(request);
  if (!raw.ok) return raw.response;

  const parsed = parseRevokeBranchLeaderBody(raw.body, request.headers.get("idempotency-key"));
  if (!parsed.ok) return branchError(parsed.code);

  return executeWithActor(dependencies, (actor) =>
    dependencies.repository.revokeLeader({
      ...actor,
      branch_id: branchId.trim().toLowerCase(),
      assignment_id: assignmentId.trim().toLowerCase(),
      ...parsed.value,
    }),
  );
}

// ---------------------------------------------------------------------------
// 7. POST /api/branches/[branchId]/staff
// 8. POST /api/branches/[branchId]/staff/[assignmentId]/unassign
// ---------------------------------------------------------------------------

export async function handleAssignBranchStaff(
  request: Request,
  branchId: string,
  dependencies: BranchApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return branchError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }
  if (!isBranchUuid(branchId)) {
    return branchError("BRANCH_NOT_FOUND");
  }
  const raw = await parseMutationJson(request, { allowTargetAppUserId: true });
  if (!raw.ok) return raw.response;

  const parsed = parseAssignBranchStaffBody(raw.body, request.headers.get("idempotency-key"));
  if (!parsed.ok) return branchError(parsed.code);

  return executeWithActor(
    dependencies,
    (actor) =>
      dependencies.repository.assignStaff({
        ...actor,
        branch_id: branchId.trim().toLowerCase(),
        ...parsed.value,
      }),
    (data) => (data.replayed ? 200 : 201),
  );
}

export async function handleUnassignBranchStaff(
  request: Request,
  branchId: string,
  assignmentId: string,
  dependencies: BranchApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return branchError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }
  if (!isBranchUuid(branchId) || !isBranchUuid(assignmentId)) {
    return branchError("BRANCH_ASSIGNMENT_NOT_FOUND");
  }
  const raw = await parseMutationJson(request);
  if (!raw.ok) return raw.response;

  const parsed = parseUnassignBranchStaffBody(raw.body, request.headers.get("idempotency-key"));
  if (!parsed.ok) return branchError(parsed.code);

  return executeWithActor(dependencies, (actor) =>
    dependencies.repository.unassignStaff({
      ...actor,
      branch_id: branchId.trim().toLowerCase(),
      assignment_id: assignmentId.trim().toLowerCase(),
      ...parsed.value,
    }),
  );
}

// ---------------------------------------------------------------------------
// 9. POST /api/branches/[branchId]/warehouses
//    PATCH /api/branches/[branchId]/warehouses/[warehouseId]
// ---------------------------------------------------------------------------

export async function handleCreateBranchWarehouse(
  request: Request,
  branchId: string,
  dependencies: BranchApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return branchError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }
  if (!isBranchUuid(branchId)) {
    return branchError("BRANCH_NOT_FOUND");
  }
  const raw = await parseMutationJson(request);
  if (!raw.ok) return raw.response;

  const parsed = parseCreateBranchWarehouseBody(raw.body, request.headers.get("idempotency-key"));
  if (!parsed.ok) return branchError(parsed.code);

  return executeWithActor(
    dependencies,
    (actor) =>
      dependencies.repository.createWarehouse({
        ...actor,
        branch_id: branchId.trim().toLowerCase(),
        ...parsed.value,
      }),
    (data) => (data.replayed ? 200 : 201),
  );
}

export async function handleUpdateBranchWarehouse(
  request: Request,
  branchId: string,
  warehouseId: string,
  dependencies: BranchApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return branchError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }
  if (!isBranchUuid(branchId)) {
    return branchError("BRANCH_NOT_FOUND");
  }
  if (!isBranchUuid(warehouseId)) {
    return branchError("BRANCH_WAREHOUSE_NOT_FOUND");
  }
  const raw = await parseMutationJson(request);
  if (!raw.ok) return raw.response;

  const parsed = parseUpdateBranchWarehouseBody(raw.body, request.headers.get("idempotency-key"));
  if (!parsed.ok) return branchError(parsed.code);

  return executeWithActor(dependencies, (actor) =>
    dependencies.repository.updateWarehouse({
      ...actor,
      branch_id: branchId.trim().toLowerCase(),
      warehouse_id: warehouseId.trim().toLowerCase(),
      ...parsed.value,
    }),
  );
}

// ---------------------------------------------------------------------------
// 10. POST /api/branches/[branchId]/projects
// ---------------------------------------------------------------------------

export async function handleSetBranchProject(
  request: Request,
  branchId: string,
  dependencies: BranchApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return branchError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }
  if (!isBranchUuid(branchId)) {
    return branchError("BRANCH_NOT_FOUND");
  }
  const raw = await parseMutationJson(request);
  if (!raw.ok) return raw.response;

  const parsed = parseSetBranchProjectBody(raw.body, request.headers.get("idempotency-key"));
  if (!parsed.ok) return branchError(parsed.code);

  return executeWithActor(dependencies, (actor) =>
    dependencies.repository.setProjectAssignment({
      ...actor,
      branch_id: branchId.trim().toLowerCase(),
      ...parsed.value,
    }),
  );
}

// ---------------------------------------------------------------------------
// 11. POST /api/branches/[branchId]/attachments
//     GET  /api/branches/[branchId]/attachments/[attachmentId]
//     DELETE /api/branches/[branchId]/attachments/[attachmentId]
// ---------------------------------------------------------------------------

export async function handleUploadBranchAttachment(
  request: Request,
  branchId: string,
  dependencies: BranchApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return branchError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }
  if (!isSameOriginAuthRequest(request)) {
    return branchError("CSRF_REJECTED");
  }
  if (!isBranchUuid(branchId)) {
    return branchError("BRANCH_NOT_FOUND");
  }

  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().startsWith("multipart/form-data")) {
    return branchError("CONTENT_TYPE_INVALID");
  }

  const actor = await resolveVerifiedActor(dependencies);
  if (!actor.ok) return actor.response;

  if (!dependencies.storage || !dependencies.storage.available()) {
    return branchError("BRANCH_STORAGE_UNAVAILABLE");
  }

  const bounded = await readBoundedMultipartBody(
    request,
    BRANCH_ATTACHMENT_MAX_BYTES + MULTIPART_OVERHEAD_BYTES,
  );
  if (!bounded.ok) {
    return branchError("BRANCH_ATTACHMENT_INVALID");
  }

  let formData: FormData;
  try {
    const multipartReq = new Request("http://localhost/upload", {
      method: "POST",
      headers: { "content-type": contentType },
      body: Buffer.from(bounded.bytes),
    });
    formData = await multipartReq.formData();
  } catch {
    return branchError("BRANCH_ATTACHMENT_INVALID");
  }

  const keyProbe: Record<string, true> = {};
  for (const key of formData.keys()) {
    if (!ATTACHMENT_UPLOAD_ALLOWED_FIELDS.has(key)) {
      return branchError("BRANCH_INPUT_INVALID");
    }
    keyProbe[key] = true;
  }
  try {
    if (!validateClientBusinessPayload(keyProbe).ok) {
      return branchError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
    }
  } catch {
    return branchError("BRANCH_INPUT_INVALID");
  }

  const rawFormIdem = formData.get("idempotency_key");
  if (rawFormIdem !== null && typeof rawFormIdem !== "string") {
    return branchError("IDEMPOTENCY_KEY_INVALID");
  }
  const idem = resolveBranchIdempotencyKey(
    request.headers.get("idempotency-key"),
    rawFormIdem,
  );
  if (!idem.ok) return branchError(idem.code);

  const category = parseBranchAttachmentCategory(formData.get("category"));
  if (!category) {
    return branchError("BRANCH_INPUT_INVALID");
  }

  const rawTitle = formData.get("title");
  if (rawTitle !== null && typeof rawTitle !== "string") {
    return branchError("BRANCH_INPUT_INVALID");
  }
  const title = parseBranchAttachmentTitle(rawTitle);
  if (title === null) {
    return branchError("BRANCH_INPUT_INVALID");
  }

  const rawFiles = formData.getAll("file");
  if (rawFiles.length !== 1) {
    return branchError("BRANCH_ATTACHMENT_INVALID");
  }
  const entry = rawFiles[0];
  if (typeof entry === "string" || typeof (entry as Blob).arrayBuffer !== "function") {
    return branchError("BRANCH_ATTACHMENT_INVALID");
  }
  const file = entry as File;
  if (
    typeof file.size === "number" &&
    (file.size < 1 || file.size > BRANCH_ATTACHMENT_MAX_BYTES)
  ) {
    return branchError("BRANCH_ATTACHMENT_INVALID");
  }

  let sanitized;
  try {
    const rawBytes = Buffer.from(await file.arrayBuffer());
    sanitized = await sanitizeBranchAttachment({
      bytes: rawBytes,
      declaredMimeType: typeof file.type === "string" ? file.type : null,
    });
  } catch (error) {
    if (error instanceof BranchAttachmentStorageError) {
      return branchError(error.code);
    }
    return branchError("BRANCH_ATTACHMENT_INVALID");
  }

  const normalizedBranchId = branchId.trim().toLowerCase();
  const attachmentId = randomUUID();
  const fileName = safeDownloadFilename(
    typeof file.name === "string" && file.name.trim() !== ""
      ? file.name
      : `attachment.${sanitized.ext}`,
    sanitized.ext,
  );

  let objectKey: string;
  try {
    objectKey = dependencies.storage.buildObjectKey(
      normalizedBranchId,
      attachmentId,
      sanitized.ext,
    );
    await dependencies.storage.putAttachment({
      objectKey,
      bytes: sanitized.bytes,
      mimeType: sanitized.mimeType,
    });
  } catch (error) {
    if (error instanceof BranchAttachmentStorageError) {
      return branchError(error.code);
    }
    return branchError("BRANCH_STORAGE_UNAVAILABLE");
  }

  let registered;
  try {
    registered = await dependencies.repository.createAttachment({
      ...actor.actor,
      branch_id: normalizedBranchId,
      attachment_id: attachmentId,
      category,
      title,
      file_name: fileName,
      storage_key: objectKey,
      mime_type: sanitized.mimeType,
      byte_size: sanitized.byteSize,
      sha256: sanitized.sha256,
      idempotency_key: idem.key,
    });
  } catch {
    await dependencies.storage.deleteAttachment(objectKey).catch(() => undefined);
    return branchError("BRANCH_UNAVAILABLE");
  }

  if (!registered.ok) {
    await dependencies.storage.deleteAttachment(objectKey).catch(() => undefined);
    return branchError(registered.code);
  }

  if (registered.data.replayed) {
    await dependencies.storage.deleteAttachment(objectKey).catch(() => undefined);
  }

  return branchOk(registered.data, registered.data.replayed ? 200 : 201);
}

export async function handleDownloadBranchAttachment(
  request: Request,
  branchId: string,
  attachmentId: string,
  dependencies: BranchApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return branchError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }
  if (!isBranchUuid(branchId) || !isBranchUuid(attachmentId)) {
    return branchError("BRANCH_ATTACHMENT_NOT_FOUND");
  }

  const actor = await resolveVerifiedActor(dependencies);
  if (!actor.ok) return actor.response;

  let metaRes;
  try {
    metaRes = await dependencies.repository.getAttachmentAccess({
      ...actor.actor,
      branch_id: branchId.trim().toLowerCase(),
      attachment_id: attachmentId.trim().toLowerCase(),
    });
  } catch {
    return branchError("BRANCH_UNAVAILABLE");
  }
  if (!metaRes.ok) return branchError(metaRes.code);

  const quotedEtag = `"${metaRes.data.sha256}"`;
  if (matchesIfNoneMatch(request.headers.get("if-none-match"), quotedEtag)) {
    return new Response(null, {
      status: 304,
      headers: {
        ETag: quotedEtag,
        "Cache-Control": "private, no-cache, must-revalidate",
        Vary: "Cookie",
        "X-Content-Type-Options": "nosniff",
      },
    });
  }

  if (!dependencies.storage || !dependencies.storage.available()) {
    return branchError("BRANCH_STORAGE_UNAVAILABLE");
  }

  let stored;
  try {
    stored = await dependencies.storage.getAttachment(metaRes.data.storage_key);
  } catch (error) {
    if (error instanceof BranchAttachmentStorageError) {
      return branchError(error.code);
    }
    return branchError("BRANCH_STORAGE_UNAVAILABLE");
  }
  if (!stored) {
    return branchError("BRANCH_ATTACHMENT_NOT_FOUND");
  }

  const fallbackExt = metaRes.data.mime_type === "application/pdf" ? "pdf" : "webp";
  const safeName = safeDownloadFilename(metaRes.data.file_name, fallbackExt);
  return new Response(Buffer.from(stored.bytes), {
    status: 200,
    headers: {
      "Content-Type": metaRes.data.mime_type,
      "Content-Length": String(stored.contentLength),
      ETag: quotedEtag,
      "Content-Disposition": `inline; filename="${safeName}"`,
      "Cache-Control": "private, no-cache, must-revalidate",
      Vary: "Cookie",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
    },
  });
}

export async function handleDeleteBranchAttachment(
  request: Request,
  branchId: string,
  attachmentId: string,
  dependencies: BranchApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return branchError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }
  if (!isSameOriginAuthRequest(request)) {
    return branchError("CSRF_REJECTED");
  }
  if (!isBranchUuid(branchId) || !isBranchUuid(attachmentId)) {
    return branchError("BRANCH_ATTACHMENT_NOT_FOUND");
  }

  const idem = resolveBranchIdempotencyKey(request.headers.get("idempotency-key"));
  if (!idem.ok) return branchError(idem.code);

  const actor = await resolveVerifiedActor(dependencies);
  if (!actor.ok) return actor.response;

  let deleted;
  try {
    deleted = await dependencies.repository.deleteAttachment({
      ...actor.actor,
      branch_id: branchId.trim().toLowerCase(),
      attachment_id: attachmentId.trim().toLowerCase(),
      idempotency_key: idem.key,
    });
  } catch {
    return branchError("BRANCH_UNAVAILABLE");
  }
  if (!deleted.ok) return branchError(deleted.code);

  if (
    !deleted.data.replayed &&
    deleted.data.storage_key &&
    dependencies.storage &&
    dependencies.storage.available()
  ) {
    await dependencies.storage.deleteAttachment(deleted.data.storage_key).catch(() => undefined);
  }

  return branchOk({ replayed: deleted.data.replayed });
}
