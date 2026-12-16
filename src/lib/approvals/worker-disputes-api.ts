import "server-only";

import { randomUUID } from "node:crypto";
import { readBoundedMultipartBody } from "../attendance/attendance-api.ts";
import type { DirectEntrySessionResult } from "../auth/direct-entry-session-core.ts";
import { validateClientBusinessPayload } from "../auth/direct-entry-v2.ts";
import { isSameOriginAuthRequest } from "../auth/same-origin-auth-request.ts";
import {
  resolveWorkerPortalSession,
  type WorkerPortalSessionActor,
} from "../worker-portal/session-context.ts";
import {
  APPROVAL_ATTACHMENT_MAX_BYTES,
  ApprovalAttachmentStorageError,
  sanitizeApprovalAttachment,
  type ApprovalAttachmentStorage,
} from "./attachment-storage.ts";
import {
  APPROVAL_MAX_JSON_BYTES,
  approvalErrorMessage,
  approvalHttpStatusForError,
  isApprovalUuid,
  parseWorkerPortalCreateDisputeBody,
  parseWorkerPortalDisputesQuery,
  stripAttachmentStorageKey,
  type ApprovalErrorCode,
} from "./contract.ts";
import {
  dispatchApprovalTaskPush,
  type DispatchApprovalTaskPushInput,
} from "./push-bridge.ts";
import type { ApprovalRepository, WorkerDisputesRepository } from "./repository.ts";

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

const ATTACHMENT_UPLOAD_ALLOWED_FIELDS = new Set(["file", "attachment_kind"]);
const ATTACHMENT_KIND_PATTERN = /^(?:REQUEST_DOC|OTHER|SUPPORTING_DOC|EVIDENCE_PHOTO)$/;
const MULTIPART_OVERHEAD_BYTES = 256 * 1024;

const WORKER_SECURITY_HEADERS = {
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
} as const;

export type WorkerDisputesApiDependencies = {
  resolveSession(): Promise<DirectEntrySessionResult>;
  repository: WorkerDisputesRepository;
  approvalRepository?: Pick<ApprovalRepository, "resolvePushTargets">;
  storage?: ApprovalAttachmentStorage;
  dispatchPush?: (input: DispatchApprovalTaskPushInput) => Promise<unknown>;
  env?: NodeJS.ProcessEnv;
};

function workerDisputeJson(body: unknown, status: number): Response {
  return Response.json(body, { status, headers: WORKER_SECURITY_HEADERS });
}

function workerDisputeError(code: string, status: number, message?: string): Response {
  return workerDisputeJson(
    {
      ok: false,
      code,
      message:
        message ??
        (code in (APPROVAL_ERROR_MESSAGES_FALLBACK)
          ? APPROVAL_ERROR_MESSAGES_FALLBACK[code]
          : approvalErrorMessage(code as ApprovalErrorCode)),
    },
    status,
  );
}

const APPROVAL_ERROR_MESSAGES_FALLBACK: Record<string, string> = {
  NOT_FOUND: "Tính năng Cổng NLĐ hiện đang tắt.",
  ACTOR_DISABLED: "Tài khoản người lao động đã bị khóa hoặc chưa kích hoạt.",
  WORKER_FORBIDDEN: "Chỉ tài khoản người lao động mới được truy cập API này.",
};

function mapApprovalOutcomeError(code: ApprovalErrorCode): Response {
  return workerDisputeJson(
    { ok: false, code, message: approvalErrorMessage(code) },
    approvalHttpStatusForError(code),
  );
}

function hasDisallowedAuthorityHeaders(request: Request): boolean {
  return DISALLOWED_AUTHORITY_HEADERS.some((h) => request.headers.get(h) !== null);
}

function parseUrl(request: Request): URL | null {
  try {
    return new URL(request.url);
  } catch {
    return null;
  }
}

async function resolveWorker(
  dependencies: WorkerDisputesApiDependencies,
  enabledFlag: string | undefined,
): Promise<{ ok: true; worker: WorkerPortalSessionActor } | { ok: false; response: Response }> {
  const resolved = await resolveWorkerPortalSession({
    resolveSession: dependencies.resolveSession,
    enabledFlag,
  });
  if (!resolved.ok) {
    return {
      ok: false,
      response: workerDisputeError(resolved.code, resolved.status),
    };
  }
  return { ok: true, worker: resolved.worker };
}

function safeDownloadFilename(rawName: string, fallbackExt: string): string {
  const cleaned = rawName
    .replace(/[\x00-\x1F\x7F"\\/;]/g, "_")
    .replace(/\s+/g, " ")
    .trim();
  const base = cleaned || `dispute-evidence.${fallbackExt}`;
  return base.slice(0, 120);
}

export async function handleWorkerPortalListDisputes(
  request: Request,
  enabledFlag: string | undefined,
  dependencies: WorkerDisputesApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return mapApprovalOutcomeError("DISALLOWED_AUTHORITY_HEADER");
  }
  const url = parseUrl(request);
  if (!url) return mapApprovalOutcomeError("APPROVAL_INVALID_QUERY");
  const query = parseWorkerPortalDisputesQuery(url);
  if (!query.ok) return mapApprovalOutcomeError(query.code);

  const workerRes = await resolveWorker(dependencies, enabledFlag);
  if (!workerRes.ok) return workerRes.response;

  try {
    const outcome = await dependencies.repository.listWorkerPortalDisputes({
      auth_subject: workerRes.worker.auth_subject,
      period_id: query.value.period_id,
    });
    if (!outcome.ok) return mapApprovalOutcomeError(outcome.code);
    return workerDisputeJson({ ok: true, data: outcome.data }, 200);
  } catch {
    return mapApprovalOutcomeError("APPROVAL_UNAVAILABLE");
  }
}

export async function handleWorkerPortalGetDispute(
  request: Request,
  requestId: string,
  enabledFlag: string | undefined,
  dependencies: WorkerDisputesApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return mapApprovalOutcomeError("DISALLOWED_AUTHORITY_HEADER");
  }
  if (!isApprovalUuid(requestId)) {
    return mapApprovalOutcomeError("APPROVAL_INPUT_INVALID");
  }
  const url = parseUrl(request);
  if (!url || !url.searchParams.keys().next().done) {
    return mapApprovalOutcomeError("APPROVAL_INVALID_QUERY");
  }

  const workerRes = await resolveWorker(dependencies, enabledFlag);
  if (!workerRes.ok) return workerRes.response;

  try {
    const outcome = await dependencies.repository.getWorkerPortalDispute({
      auth_subject: workerRes.worker.auth_subject,
      request_id: requestId.toLowerCase(),
    });
    if (!outcome.ok) return mapApprovalOutcomeError(outcome.code);
    return workerDisputeJson({ ok: true, data: outcome.data }, 200);
  } catch {
    return mapApprovalOutcomeError("APPROVAL_UNAVAILABLE");
  }
}

export async function handleWorkerPortalCreateDispute(
  request: Request,
  enabledFlag: string | undefined,
  dependencies: WorkerDisputesApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return mapApprovalOutcomeError("DISALLOWED_AUTHORITY_HEADER");
  }
  if (!isSameOriginAuthRequest(request)) {
    return mapApprovalOutcomeError("CSRF_REJECTED");
  }

  const workerRes = await resolveWorker(dependencies, enabledFlag);
  if (!workerRes.ok) return workerRes.response;

  const contentType = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
  if (contentType !== "application/json") {
    return mapApprovalOutcomeError("CONTENT_TYPE_INVALID");
  }
  const bounded = await readBoundedMultipartBody(request, APPROVAL_MAX_JSON_BYTES);
  if (!bounded.ok) {
    return mapApprovalOutcomeError("BODY_INVALID");
  }

  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder().decode(bounded.bytes)) as unknown;
  } catch {
    return mapApprovalOutcomeError("BODY_INVALID");
  }

  try {
    if (!validateClientBusinessPayload(body).ok) {
      return mapApprovalOutcomeError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
    }
  } catch {
    return mapApprovalOutcomeError("APPROVAL_INPUT_INVALID");
  }

  const parsed = parseWorkerPortalCreateDisputeBody(body);
  if (!parsed.ok) return mapApprovalOutcomeError(parsed.code);

  const rawHeaderIdem = request.headers.get("idempotency-key");
  let idempotencyKey = parsed.value.idempotency_key;
  if (rawHeaderIdem !== null && rawHeaderIdem.trim() !== "") {
    const normalized = rawHeaderIdem.trim().toLowerCase();
    if (!isApprovalUuid(normalized) || (idempotencyKey && idempotencyKey !== normalized)) {
      return mapApprovalOutcomeError("IDEMPOTENCY_KEY_MISMATCH");
    }
    idempotencyKey = normalized;
  }

  let outcome;
  try {
    outcome = await dependencies.repository.createWorkerPortalDispute({
      auth_subject: workerRes.worker.auth_subject,
      ...parsed.value,
      idempotency_key: idempotencyKey,
    });
  } catch {
    return mapApprovalOutcomeError("APPROVAL_UNAVAILABLE");
  }
  if (!outcome.ok) return mapApprovalOutcomeError(outcome.code);

  if (outcome.data.dispute.new_task_assignee_ids.length > 0) {
    try {
      const pushInput: DispatchApprovalTaskPushInput = {
        request_id: outcome.data.dispute.request_id,
        request_code: outcome.data.dispute.request_code,
        title: "Khiếu nại công/lương từ NLĐ",
        current_node_title: "QLDA xác nhận thực tế",
        assignee_app_user_ids: outcome.data.dispute.new_task_assignee_ids,
      };
      if (dependencies.dispatchPush) {
        await dependencies.dispatchPush(pushInput);
      } else if (dependencies.approvalRepository) {
        await dispatchApprovalTaskPush(pushInput, {
          approvalRepository: dependencies.approvalRepository,
          env: dependencies.env,
        });
      }
    } catch {
      // fail-open
    }
  }

  return workerDisputeJson({ ok: true, data: outcome.data }, 201);
}

export async function handleWorkerPortalUploadDisputeAttachment(
  request: Request,
  requestId: string,
  enabledFlag: string | undefined,
  dependencies: WorkerDisputesApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return mapApprovalOutcomeError("DISALLOWED_AUTHORITY_HEADER");
  }
  if (!isSameOriginAuthRequest(request)) {
    return mapApprovalOutcomeError("CSRF_REJECTED");
  }
  if (!isApprovalUuid(requestId)) {
    return mapApprovalOutcomeError("APPROVAL_INPUT_INVALID");
  }

  const workerRes = await resolveWorker(dependencies, enabledFlag);
  if (!workerRes.ok) return workerRes.response;

  const normalizedReqId = requestId.toLowerCase();

  // Verify caller owns dispute BEFORE parsing multipart body, sharp decoding, or R2 writes.
  let detailCheck;
  try {
    detailCheck = await dependencies.repository.getWorkerPortalDispute({
      auth_subject: workerRes.worker.auth_subject,
      request_id: normalizedReqId,
    });
  } catch {
    return mapApprovalOutcomeError("APPROVAL_UNAVAILABLE");
  }
  if (!detailCheck.ok) {
    return mapApprovalOutcomeError(detailCheck.code);
  }

  if (!dependencies.storage || !dependencies.storage.available()) {
    return mapApprovalOutcomeError("APPROVAL_STORAGE_UNAVAILABLE");
  }

  const rawContentType = request.headers.get("content-type") ?? "";
  const contentType = rawContentType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (contentType !== "multipart/form-data") {
    return mapApprovalOutcomeError("CONTENT_TYPE_INVALID");
  }

  const bounded = await readBoundedMultipartBody(
    request,
    APPROVAL_ATTACHMENT_MAX_BYTES + MULTIPART_OVERHEAD_BYTES,
  );
  if (!bounded.ok) {
    return mapApprovalOutcomeError("APPROVAL_ATTACHMENT_INVALID");
  }

  let formData: FormData;
  try {
    const multipartReq = new Request(request.url, {
      method: "POST",
      headers: { "content-type": rawContentType },
      body: Buffer.from(bounded.bytes),
    });
    formData = await multipartReq.formData();
  } catch {
    return mapApprovalOutcomeError("APPROVAL_ATTACHMENT_INVALID");
  }

  const keyProbe: Record<string, true> = {};
  for (const key of formData.keys()) {
    if (!ATTACHMENT_UPLOAD_ALLOWED_FIELDS.has(key)) {
      return mapApprovalOutcomeError("APPROVAL_INPUT_INVALID");
    }
    keyProbe[key] = true;
  }
  try {
    if (!validateClientBusinessPayload(keyProbe).ok) {
      return mapApprovalOutcomeError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
    }
  } catch {
    return mapApprovalOutcomeError("APPROVAL_INPUT_INVALID");
  }

  const rawKind = formData.get("attachment_kind");
  if (rawKind !== null && typeof rawKind !== "string") {
    return mapApprovalOutcomeError("APPROVAL_INPUT_INVALID");
  }
  const requestedKind =
    typeof rawKind === "string" && rawKind.trim() !== "" ? rawKind.trim().toUpperCase() : "REQUEST_DOC";
  if (!ATTACHMENT_KIND_PATTERN.test(requestedKind)) {
    return mapApprovalOutcomeError("APPROVAL_INPUT_INVALID");
  }
  const dbKind = requestedKind === "OTHER" ? "OTHER" : "REQUEST_DOC";

  const rawFiles = formData.getAll("file");
  if (rawFiles.length !== 1) {
    return mapApprovalOutcomeError("APPROVAL_ATTACHMENT_INVALID");
  }
  const entry = rawFiles[0];
  if (typeof entry === "string" || typeof (entry as Blob).arrayBuffer !== "function") {
    return mapApprovalOutcomeError("APPROVAL_ATTACHMENT_INVALID");
  }
  const file = entry as File;
  if (
    typeof file.size === "number" &&
    (file.size < 1 || file.size > APPROVAL_ATTACHMENT_MAX_BYTES)
  ) {
    return mapApprovalOutcomeError("APPROVAL_ATTACHMENT_INVALID");
  }

  let sanitized;
  try {
    const rawBytes = Buffer.from(await file.arrayBuffer());
    sanitized = await sanitizeApprovalAttachment({
      bytes: rawBytes,
      declaredMimeType: typeof file.type === "string" ? file.type : null,
    });
  } catch (error) {
    if (error instanceof ApprovalAttachmentStorageError) {
      return mapApprovalOutcomeError(error.code);
    }
    return mapApprovalOutcomeError("APPROVAL_ATTACHMENT_INVALID");
  }

  const attachmentId = randomUUID();
  const fileName = safeDownloadFilename(
    typeof file.name === "string" && file.name.trim() !== ""
      ? file.name
      : `dispute-evidence.${sanitized.ext}`,
    sanitized.ext,
  );

  let objectKey: string;
  try {
    objectKey = dependencies.storage.buildObjectKey(normalizedReqId, attachmentId, sanitized.ext);
    await dependencies.storage.putAttachment({
      objectKey,
      bytes: sanitized.bytes,
      mimeType: sanitized.mimeType,
    });
  } catch (error) {
    if (error instanceof ApprovalAttachmentStorageError) {
      return mapApprovalOutcomeError(error.code);
    }
    return mapApprovalOutcomeError("APPROVAL_STORAGE_UNAVAILABLE");
  }

  let registered;
  try {
    registered = await dependencies.repository.registerWorkerDisputeAttachment({
      auth_subject: workerRes.worker.auth_subject,
      request_id: normalizedReqId,
      attachment_kind: dbKind,
      file_name: fileName,
      mime_type: sanitized.mimeType,
      storage_key: objectKey,
      byte_size: sanitized.byteSize,
      sha256: sanitized.sha256,
    });
  } catch {
    await dependencies.storage.deleteAttachment(objectKey).catch(() => undefined);
    return mapApprovalOutcomeError("APPROVAL_UNAVAILABLE");
  }

  if (!registered.ok) {
    await dependencies.storage.deleteAttachment(objectKey).catch(() => undefined);
    return mapApprovalOutcomeError(registered.code);
  }

  return workerDisputeJson({ ok: true, data: { attachment: stripAttachmentStorageKey(registered.data) } }, 201);
}
