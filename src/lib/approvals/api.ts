import "server-only";

import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import type { OrgBrandingIdentity } from "../appearance/contract.ts";
import { readBoundedMultipartBody } from "../attendance/attendance-api.ts";
import { verifyCronSecret } from "../auth/cron-auth.ts";
import type { DirectEntrySessionResult } from "../auth/direct-entry-session-core.ts";
import { validateClientBusinessPayload } from "../auth/direct-entry-v2.ts";
import { isSameOriginAuthRequest } from "../auth/same-origin-auth-request.ts";
import { isUuid, noStoreJson } from "../http/direct-entry-api-guard.ts";
import { notifyWorkdayDisputeReply } from "../worker-notifications/push-bridge.ts";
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
  parseApprovalCountsQuery,
  parseApprovalInboxQuery,
  parseApprovalNotificationsQuery,
  parseCommentBody,
  parseCreateRequestBody,
  parseDecideTaskBody,
  parseDryRunBody,
  parseIncludeInactiveQuery,
  parseMarkNotificationsReadBody,
  parseReviewWorkdayReconItemBody,
  parseSetTemplateActiveBody,
  parseSubmitRequestBody,
  parseSubmitWorkdayReconBody,
  parseUpdateRequestBody,
  parseUpsertCustomGroupBody,
  parseUpsertDelegationBody,
  parseUpsertWorkflowVersionBody,
  parseWithdrawRequestBody,
  stripAttachmentStorageKey,
  type ApprovalErrorCode,
  type WorkdayReconItemsResult,
  type WorkdayReconItemRecord,
} from "./contract.ts";
import {
  dispatchApprovalTaskPush,
  type DispatchApprovalTaskPushInput,
} from "./push-bridge.ts";
import {
  sanitizeOutboxPayloadZeroPii,
  triggerApprovalPrecheckOutbox,
} from "./n8n-outbox.ts";
import type { ApprovalActorRef, ApprovalRepository } from "./repository.ts";
import type { WorkdayParseIssue, WorkdayReconPolicy } from "../workday-payroll/contract.ts";
import {
  buildItemReconEvaluation,
  buildPartnerExportWorkbook,
} from "../workday-payroll/recon-service.ts";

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
  "task_id",
  "attachment_kind",
]);

const ATTACHMENT_KIND_PATTERN = /^[A-Z][A-Z0-9_]{1,47}$/;
const MULTIPART_OVERHEAD_BYTES = 256 * 1024;

export type ApprovalPushDispatcher = (input: DispatchApprovalTaskPushInput) => Promise<unknown>;

export type ApprovalApiDependencies = {
  resolveSession(): Promise<DirectEntrySessionResult>;
  repository: ApprovalRepository;
  storage?: ApprovalAttachmentStorage;
  dispatchPush?: ApprovalPushDispatcher;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  nowMs?: () => number;
  precheckTimeoutMs?: number;
  waitUntil?: (promise: Promise<unknown>) => void;
  resolveBranding?(): Promise<Partial<OrgBrandingIdentity> | null>;
};

export function approvalError(code: ApprovalErrorCode): Response {
  return noStoreJson(
    { ok: false, code, message: approvalErrorMessage(code) },
    approvalHttpStatusForError(code),
  );
}

export function approvalOk<T>(data: T, status = 200): Response {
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

export function parseRequestUrl(request: Request): URL | null {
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

function safeDownloadFilename(rawName: string, fallbackExt: string): string {
  const cleaned = rawName
    .replace(/[\x00-\x1F\x7F"\\/;]/g, "_")
    .replace(/\s+/g, " ")
    .trim();
  const base = cleaned || `attachment.${fallbackExt}`;
  return base.slice(0, 120);
}

export async function resolveApprovalActor(
  dependencies: ApprovalApiDependencies,
): Promise<{ ok: true; actor: ApprovalActorRef } | { ok: false; response: Response }> {
  let session: DirectEntrySessionResult;
  try {
    session = await dependencies.resolveSession();
  } catch {
    return { ok: false, response: approvalError("APPROVAL_UNAVAILABLE") };
  }

  if (!session.actor.ok) {
    return {
      ok: false,
      response:
        session.actor.reason === "UNAUTHENTICATED"
          ? approvalError("UNAUTHENTICATED")
          : approvalError("ACTOR_NOT_AVAILABLE"),
    };
  }

  const actor = session.actor.actor;
  if (!actor || actor.enabled !== true || !isUuid(actor.auth_subject) || !isUuid(actor.app_user_id)) {
    return { ok: false, response: approvalError("ACTOR_NOT_AVAILABLE") };
  }

  if (actor.partner_account != null || actor.worker_account != null) {
    return { ok: false, response: approvalError("APPROVAL_FORBIDDEN") };
  }

  return {
    ok: true,
    actor: {
      auth_subject: actor.auth_subject,
      app_user_id: actor.app_user_id,
    },
  };
}

export async function parseMutationJson(
  request: Request,
  options: { optionalEmpty?: boolean } = {},
): Promise<{ ok: true; body: unknown } | { ok: false; response: Response }> {
  if (!isSameOriginAuthRequest(request)) {
    return { ok: false, response: approvalError("CSRF_REJECTED") };
  }

  const contentType = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
  if (contentType !== "application/json") {
    if (options.optionalEmpty && contentType === "") {
      if (!request.body) {
        return { ok: true, body: null };
      }
      const emptyCheck = await readBoundedMultipartBody(request, APPROVAL_MAX_JSON_BYTES);
      if (emptyCheck.ok && new TextDecoder().decode(emptyCheck.bytes).trim() === "") {
        return { ok: true, body: null };
      }
    }
    return { ok: false, response: approvalError("CONTENT_TYPE_INVALID") };
  }

  const rawBytes = await readBoundedMultipartBody(request, APPROVAL_MAX_JSON_BYTES);
  if (!rawBytes.ok) {
    return { ok: false, response: approvalError("BODY_INVALID") };
  }

  let body: unknown;
  try {
    const text = new TextDecoder().decode(rawBytes.bytes);
    if (options.optionalEmpty && text.trim() === "") {
      return { ok: true, body: null };
    }
    body = JSON.parse(text) as unknown;
  } catch {
    return { ok: false, response: approvalError("BODY_INVALID") };
  }

  try {
    if (!validateClientBusinessPayload(body).ok) {
      return { ok: false, response: approvalError("CLIENT_AUTHORITY_FIELD_FORBIDDEN") };
    }
  } catch {
    return { ok: false, response: approvalError("APPROVAL_INPUT_INVALID") };
  }

  return { ok: true, body };
}

export function resolveIdempotencyKey(
  request: Request,
  bodyKey: string | null,
): { ok: true; key: string | null } | { ok: false; response: Response } {
  const rawHeader = request.headers.get("idempotency-key");
  if (rawHeader === null || rawHeader.trim() === "") {
    return { ok: true, key: bodyKey };
  }
  const headerKey = rawHeader.trim().toLowerCase();
  if (!isApprovalUuid(headerKey)) {
    return { ok: false, response: approvalError("IDEMPOTENCY_KEY_MISMATCH") };
  }
  if (bodyKey !== null && bodyKey !== headerKey) {
    return { ok: false, response: approvalError("IDEMPOTENCY_KEY_MISMATCH") };
  }
  return { ok: true, key: headerKey };
}

export async function executeWithActor<T>(
  dependencies: ApprovalApiDependencies,
  run: (actor: ApprovalActorRef) => Promise<{ ok: true; data: T } | { ok: false; code: ApprovalErrorCode }>,
  successStatus = 200,
): Promise<Response> {
  const actor = await resolveApprovalActor(dependencies);
  if (!actor.ok) return actor.response;

  try {
    const outcome = await run(actor.actor);
    if (!outcome.ok) return approvalError(outcome.code);
    return approvalOk(outcome.data, successStatus);
  } catch {
    return approvalError("APPROVAL_UNAVAILABLE");
  }
}

const DEFAULT_SUBMIT_PRECHECK_TIMEOUT_MS = 5_000;

async function triggerPushFailOpen(
  dependencies: ApprovalApiDependencies,
  input: DispatchApprovalTaskPushInput,
): Promise<void> {
  if (input.assignee_app_user_ids.length === 0) return;
  try {
    if (dependencies.dispatchPush) {
      await dependencies.dispatchPush(input);
      return;
    }
    await dispatchApprovalTaskPush(input, {
      approvalRepository: dependencies.repository,
      env: dependencies.env,
    });
  } catch {
    // fail-open
  }
}

function hasBlueprintAiPrecheckNode(blueprintSnapshot: readonly unknown[]): boolean {
  for (const rawNode of blueprintSnapshot) {
    if (
      rawNode &&
      typeof rawNode === "object" &&
      !Array.isArray(rawNode) &&
      (rawNode as Record<string, unknown>).node_type === "AI_PRECHECK"
    ) {
      return true;
    }
  }
  return false;
}

async function triggerPrecheckOutboxFailOpen(
  dependencies: ApprovalApiDependencies,
  actor: ApprovalActorRef,
  input: {
    request_id: string;
    task_id?: string | null;
    idempotency_key?: string | null;
  },
): Promise<void> {
  if (typeof dependencies.repository.enqueueAiOutbox !== "function") {
    return;
  }
  try {
    await triggerApprovalPrecheckOutbox(
      {
        auth_subject: actor.auth_subject,
        app_user_id: actor.app_user_id,
        request_id: input.request_id,
        task_id: input.task_id ?? null,
        idempotency_key: input.idempotency_key ?? null,
      },
      {
        repository: dependencies.repository,
        env: dependencies.env,
        fetchImpl: dependencies.fetchImpl,
        nowMs: dependencies.nowMs,
        timeoutMs: dependencies.precheckTimeoutMs ?? DEFAULT_SUBMIT_PRECHECK_TIMEOUT_MS,
      },
    );
  } catch {
    // fail-open
  }
}

async function schedulePrecheckFailOpen(
  dependencies: ApprovalApiDependencies,
  work: () => Promise<void>,
): Promise<void> {
  const promise = work().catch(() => undefined);
  if (dependencies.waitUntil) {
    dependencies.waitUntil(promise);
    return;
  }
  await promise;
}

// ---------------------------------------------------------------------------
// Phase 1 Endpoints
// ---------------------------------------------------------------------------

export async function handleGetApprovalInbox(
  request: Request,
  dependencies: ApprovalApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return approvalError("DISALLOWED_AUTHORITY_HEADER");
  }
  const url = parseRequestUrl(request);
  if (!url) return approvalError("APPROVAL_INVALID_QUERY");
  const query = parseApprovalInboxQuery(url);
  if (!query.ok) return approvalError(query.code);

  return executeWithActor(dependencies, (actor) =>
    dependencies.repository.listInbox({ ...actor, ...query.value }),
  );
}

export async function handleGetApprovalCounts(
  request: Request,
  dependencies: ApprovalApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return approvalError("DISALLOWED_AUTHORITY_HEADER");
  }
  const url = parseRequestUrl(request);
  if (!url) return approvalError("APPROVAL_INVALID_QUERY");
  const query = parseApprovalCountsQuery(url);
  if (!query.ok) return approvalError(query.code);

  return executeWithActor(dependencies, (actor) =>
    dependencies.repository.getCounts(actor),
  );
}

// ---------------------------------------------------------------------------
// Phase 2 Templates & Requests
// ---------------------------------------------------------------------------

export async function handleListApprovalTemplates(
  request: Request,
  dependencies: ApprovalApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return approvalError("DISALLOWED_AUTHORITY_HEADER");
  }
  const url = parseRequestUrl(request);
  if (!url) return approvalError("APPROVAL_INVALID_QUERY");
  const query = parseIncludeInactiveQuery(url);
  if (!query.ok) return approvalError(query.code);

  return executeWithActor(dependencies, async (actor) => {
    const res = await dependencies.repository.listTemplates({ ...actor, ...query.value });
    if (!res.ok) return res;
    return { ok: true, data: { templates: res.data } };
  });
}

export async function handleCreateApprovalRequest(
  request: Request,
  dependencies: ApprovalApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return approvalError("DISALLOWED_AUTHORITY_HEADER");
  }
  const raw = await parseMutationJson(request);
  if (!raw.ok) return raw.response;
  const parsed = parseCreateRequestBody(raw.body);
  if (!parsed.ok) return approvalError(parsed.code);
  const idem = resolveIdempotencyKey(request, parsed.value.idempotency_key);
  if (!idem.ok) return idem.response;

  return executeWithActor(
    dependencies,
    async (actor) => {
      const res = await dependencies.repository.createOrUpdateRequest({
        ...actor,
        ...parsed.value,
        idempotency_key: idem.key,
      });
      if (!res.ok) return res;
      return { ok: true, data: { request: res.data } };
    },
    201,
  );
}

export async function handleGetApprovalRequestDetail(
  request: Request,
  requestId: string,
  dependencies: ApprovalApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return approvalError("DISALLOWED_AUTHORITY_HEADER");
  }
  if (!isApprovalUuid(requestId)) {
    return approvalError("APPROVAL_INPUT_INVALID");
  }
  const url = parseRequestUrl(request);
  if (!url || !url.searchParams.keys().next().done) {
    return approvalError("APPROVAL_INVALID_QUERY");
  }

  return executeWithActor(dependencies, (actor) =>
    dependencies.repository.getRequestDetail({
      ...actor,
      request_id: requestId.toLowerCase(),
    }),
  );
}

export async function handleUpdateApprovalRequest(
  request: Request,
  requestId: string,
  dependencies: ApprovalApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return approvalError("DISALLOWED_AUTHORITY_HEADER");
  }
  if (!isApprovalUuid(requestId)) {
    return approvalError("APPROVAL_INPUT_INVALID");
  }
  const raw = await parseMutationJson(request);
  if (!raw.ok) return raw.response;
  const parsed = parseUpdateRequestBody(requestId, raw.body);
  if (!parsed.ok) return approvalError(parsed.code);
  const idem = resolveIdempotencyKey(request, parsed.value.idempotency_key);
  if (!idem.ok) return idem.response;

  return executeWithActor(dependencies, async (actor) => {
    const res = await dependencies.repository.createOrUpdateRequest({
      ...actor,
      ...parsed.value,
      idempotency_key: idem.key,
    });
    if (!res.ok) return res;
    return { ok: true, data: { request: res.data } };
  });
}

export async function handleSubmitApprovalRequest(
  request: Request,
  requestId: string,
  dependencies: ApprovalApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return approvalError("DISALLOWED_AUTHORITY_HEADER");
  }
  if (!isApprovalUuid(requestId)) {
    return approvalError("APPROVAL_INPUT_INVALID");
  }
  const raw = await parseMutationJson(request);
  if (!raw.ok) return raw.response;
  const parsed = parseSubmitRequestBody(raw.body);
  if (!parsed.ok) return approvalError(parsed.code);
  const idem = resolveIdempotencyKey(request, parsed.value.idempotency_key);
  if (!idem.ok) return idem.response;

  const actor = await resolveApprovalActor(dependencies);
  if (!actor.ok) return actor.response;

  let outcome;
  try {
    outcome = await dependencies.repository.submitRequest({
      ...actor.actor,
      request_id: requestId.toLowerCase(),
      expected_version: parsed.value.expected_version,
      idempotency_key: idem.key,
    });
  } catch {
    return approvalError("APPROVAL_UNAVAILABLE");
  }

  if (!outcome.ok) return approvalError(outcome.code);

  await triggerPushFailOpen(dependencies, {
    request_id: outcome.data.request.request_id,
    request_code: outcome.data.request.request_code,
    title: outcome.data.request.title,
    current_node_title: outcome.data.request.current_node_title,
    assignee_app_user_ids: outcome.data.new_task_assignee_ids,
  });

  if (outcome.data.request.current_iteration === 1) {
    const aiPrecheckTask = outcome.data.tasks?.find(
      (t) => t.node_type === "AI_PRECHECK" && t.status !== "SKIPPED",
    );
    const shouldTriggerPrecheck =
      Boolean(aiPrecheckTask) ||
      hasBlueprintAiPrecheckNode(outcome.data.request.blueprint_snapshot);
    if (shouldTriggerPrecheck) {
      await schedulePrecheckFailOpen(dependencies, () =>
        triggerPrecheckOutboxFailOpen(dependencies, actor.actor, {
          request_id: outcome.data.request.request_id,
          task_id: aiPrecheckTask?.task_id ?? null,
          idempotency_key: `AI_PRECHECK:submit:${outcome.data.request.request_id}`,
        }),
      );
    }
  }

  return approvalOk(outcome.data, 200);
}

export async function handleWithdrawApprovalRequest(
  request: Request,
  requestId: string,
  dependencies: ApprovalApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return approvalError("DISALLOWED_AUTHORITY_HEADER");
  }
  if (!isApprovalUuid(requestId)) {
    return approvalError("APPROVAL_INPUT_INVALID");
  }
  const raw = await parseMutationJson(request);
  if (!raw.ok) return raw.response;
  const parsed = parseWithdrawRequestBody(raw.body);
  if (!parsed.ok) return approvalError(parsed.code);

  return executeWithActor(dependencies, async (actor) => {
    const res = await dependencies.repository.withdrawRequest({
      ...actor,
      request_id: requestId.toLowerCase(),
      ...parsed.value,
    });
    if (!res.ok) return res;
    return { ok: true, data: { request: res.data } };
  });
}

export async function handleAddApprovalComment(
  request: Request,
  requestId: string,
  dependencies: ApprovalApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return approvalError("DISALLOWED_AUTHORITY_HEADER");
  }
  if (!isApprovalUuid(requestId)) {
    return approvalError("APPROVAL_INPUT_INVALID");
  }
  const raw = await parseMutationJson(request);
  if (!raw.ok) return raw.response;
  const parsed = parseCommentBody(raw.body);
  if (!parsed.ok) return approvalError(parsed.code);

  return executeWithActor(
    dependencies,
    async (actor) => {
      const res = await dependencies.repository.addComment({
        ...actor,
        request_id: requestId.toLowerCase(),
        note: parsed.value.note,
      });
      if (!res.ok) return res;

      // Trigger #5b (fail-open): workday dispute comment reply (no-op for non-WORKER_DISPUTE approvals)
      void notifyWorkdayDisputeReply({
        request_id: requestId.toLowerCase(),
        kind: "COMMENT",
      }).catch(() => undefined);

      return { ok: true, data: { event: res.data } };
    },
    201,
  );
}

export async function handleDecideApprovalTask(
  request: Request,
  requestId: string,
  taskId: string,
  dependencies: ApprovalApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return approvalError("DISALLOWED_AUTHORITY_HEADER");
  }
  if (!isApprovalUuid(requestId) || !isApprovalUuid(taskId)) {
    return approvalError("APPROVAL_INPUT_INVALID");
  }
  const raw = await parseMutationJson(request);
  if (!raw.ok) return raw.response;
  const parsed = parseDecideTaskBody(raw.body);
  if (!parsed.ok) return approvalError(parsed.code);
  const idem = resolveIdempotencyKey(request, parsed.value.idempotency_key);
  if (!idem.ok) return idem.response;

  const actor = await resolveApprovalActor(dependencies);
  if (!actor.ok) return actor.response;

  let outcome;
  try {
    outcome = await dependencies.repository.decideTask({
      ...actor.actor,
      request_id: requestId.toLowerCase(),
      task_id: taskId.toLowerCase(),
      ...parsed.value,
      idempotency_key: idem.key,
    });
  } catch {
    return approvalError("APPROVAL_UNAVAILABLE");
  }

  if (!outcome.ok) return approvalError(outcome.code);

  await triggerPushFailOpen(dependencies, {
    request_id: outcome.data.request.request_id,
    request_code: outcome.data.request.request_code,
    title: outcome.data.request.title,
    current_node_title: outcome.data.request.current_node_title,
    assignee_app_user_ids: outcome.data.new_task_assignee_ids,
  });

  // Trigger #5b (fail-open): workday dispute decision reply (no-op for non-WORKER_DISPUTE approvals)
  void notifyWorkdayDisputeReply({
    request_id: outcome.data.request.request_id,
    kind: "DECISION",
    dedupe_suffix: `decision:${taskId.toLowerCase()}`,
  }).catch(() => undefined);

  return approvalOk(outcome.data, 200);
}

// ---------------------------------------------------------------------------
// Phase 2 Attachments
// ---------------------------------------------------------------------------

export async function handleUploadApprovalAttachment(
  request: Request,
  requestId: string,
  dependencies: ApprovalApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return approvalError("DISALLOWED_AUTHORITY_HEADER");
  }
  if (!isSameOriginAuthRequest(request)) {
    return approvalError("CSRF_REJECTED");
  }
  if (!isApprovalUuid(requestId)) {
    return approvalError("APPROVAL_INPUT_INVALID");
  }

  const actor = await resolveApprovalActor(dependencies);
  if (!actor.ok) return actor.response;

  let detailCheck;
  try {
    detailCheck = await dependencies.repository.getRequestDetail({
      ...actor.actor,
      request_id: requestId.toLowerCase(),
    });
  } catch {
    return approvalError("APPROVAL_UNAVAILABLE");
  }
  if (!detailCheck.ok) {
    return approvalError(detailCheck.code);
  }

  if (!dependencies.storage || !dependencies.storage.available()) {
    return approvalError("APPROVAL_STORAGE_UNAVAILABLE");
  }

  const rawContentType = request.headers.get("content-type") ?? "";
  const contentType = rawContentType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (contentType !== "multipart/form-data") {
    return approvalError("CONTENT_TYPE_INVALID");
  }

  const bounded = await readBoundedMultipartBody(
    request,
    APPROVAL_ATTACHMENT_MAX_BYTES + MULTIPART_OVERHEAD_BYTES,
  );
  if (!bounded.ok) {
    return approvalError("APPROVAL_ATTACHMENT_INVALID");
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
    return approvalError("APPROVAL_ATTACHMENT_INVALID");
  }

  const keyProbe: Record<string, true> = {};
  for (const key of formData.keys()) {
    if (!ATTACHMENT_UPLOAD_ALLOWED_FIELDS.has(key)) {
      return approvalError("APPROVAL_INPUT_INVALID");
    }
    keyProbe[key] = true;
  }
  try {
    if (!validateClientBusinessPayload(keyProbe).ok) {
      return approvalError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
    }
  } catch {
    return approvalError("APPROVAL_INPUT_INVALID");
  }

  const rawTaskId = formData.get("task_id");
  if (rawTaskId !== null && typeof rawTaskId !== "string") {
    return approvalError("APPROVAL_INPUT_INVALID");
  }
  let taskId: string | null = null;
  if (typeof rawTaskId === "string" && rawTaskId.trim() !== "") {
    if (!isApprovalUuid(rawTaskId.trim())) {
      return approvalError("APPROVAL_INPUT_INVALID");
    }
    taskId = rawTaskId.trim().toLowerCase();
  }

  const rawKind = formData.get("attachment_kind");
  if (rawKind !== null && typeof rawKind !== "string") {
    return approvalError("APPROVAL_INPUT_INVALID");
  }
  const attachmentKind =
    typeof rawKind === "string" && rawKind.trim() !== "" ? rawKind.trim() : "SUPPORTING_DOC";
  if (!ATTACHMENT_KIND_PATTERN.test(attachmentKind)) {
    return approvalError("APPROVAL_INPUT_INVALID");
  }

  const rawFiles = formData.getAll("file");
  if (rawFiles.length !== 1) {
    return approvalError("APPROVAL_ATTACHMENT_INVALID");
  }
  const entry = rawFiles[0];
  if (typeof entry === "string" || typeof (entry as Blob).arrayBuffer !== "function") {
    return approvalError("APPROVAL_ATTACHMENT_INVALID");
  }
  const file = entry as File;
  if (
    typeof file.size === "number" &&
    (file.size < 1 || file.size > APPROVAL_ATTACHMENT_MAX_BYTES)
  ) {
    return approvalError("APPROVAL_ATTACHMENT_INVALID");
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
      return approvalError(error.code);
    }
    return approvalError("APPROVAL_ATTACHMENT_INVALID");
  }

  const attachmentId = randomUUID();
  const normalizedReqId = requestId.toLowerCase();
  const fileName = safeDownloadFilename(
    typeof file.name === "string" && file.name.trim() !== ""
      ? file.name
      : `attachment.${sanitized.ext}`,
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
      return approvalError(error.code);
    }
    return approvalError("APPROVAL_STORAGE_UNAVAILABLE");
  }

  let registered;
  try {
    registered = await dependencies.repository.registerAttachment({
      ...actor.actor,
      request_id: normalizedReqId,
      task_id: taskId,
      attachment_kind: attachmentKind,
      file_name: fileName,
      mime_type: sanitized.mimeType,
      storage_key: objectKey,
      byte_size: sanitized.byteSize,
      sha256: sanitized.sha256,
    });
  } catch {
    await dependencies.storage.deleteAttachment(objectKey).catch(() => undefined);
    return approvalError("APPROVAL_UNAVAILABLE");
  }

  if (!registered.ok) {
    await dependencies.storage.deleteAttachment(objectKey).catch(() => undefined);
    return approvalError(registered.code);
  }

  return approvalOk({ attachment: stripAttachmentStorageKey(registered.data) }, 201);
}

export async function handleDownloadApprovalAttachment(
  request: Request,
  requestId: string,
  attachmentId: string,
  dependencies: ApprovalApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return approvalError("DISALLOWED_AUTHORITY_HEADER");
  }
  if (!isApprovalUuid(requestId) || !isApprovalUuid(attachmentId)) {
    return approvalError("APPROVAL_INPUT_INVALID");
  }

  const actor = await resolveApprovalActor(dependencies);
  if (!actor.ok) return actor.response;

  let metaRes;
  try {
    metaRes = await dependencies.repository.getAttachmentMeta({
      ...actor.actor,
      attachment_id: attachmentId.toLowerCase(),
    });
  } catch {
    return approvalError("APPROVAL_UNAVAILABLE");
  }
  if (!metaRes.ok) return approvalError(metaRes.code);
  if (metaRes.data.request_id.toLowerCase() !== requestId.toLowerCase()) {
    return approvalError("APPROVAL_NOT_FOUND");
  }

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
    return approvalError("APPROVAL_STORAGE_UNAVAILABLE");
  }

  let stored;
  try {
    stored = await dependencies.storage.getAttachment(metaRes.data.storage_key);
  } catch (error) {
    if (error instanceof ApprovalAttachmentStorageError) {
      return approvalError(error.code);
    }
    return approvalError("APPROVAL_STORAGE_UNAVAILABLE");
  }
  if (!stored) {
    return approvalError("APPROVAL_NOT_FOUND");
  }

  const fallbackExt = metaRes.data.mime_type === "application/pdf" ? "pdf" : "webp";
  const safeName = safeDownloadFilename(metaRes.data.file_name, fallbackExt);
  return new Response(Buffer.from(stored.bytes), {
    status: 200,
    headers: {
      "Content-Type": metaRes.data.mime_type,
      "Content-Length": String(stored.contentLength),
      ETag: quotedEtag,
      "Content-Disposition": `attachment; filename="${safeName}"`,
      "Cache-Control": "private, no-cache, must-revalidate",
      Vary: "Cookie",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
    },
  });
}

export async function handleDeleteApprovalAttachment(
  request: Request,
  requestId: string,
  attachmentId: string,
  dependencies: ApprovalApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return approvalError("DISALLOWED_AUTHORITY_HEADER");
  }
  if (!isSameOriginAuthRequest(request)) {
    return approvalError("CSRF_REJECTED");
  }
  if (!isApprovalUuid(requestId) || !isApprovalUuid(attachmentId)) {
    return approvalError("APPROVAL_INPUT_INVALID");
  }

  const actor = await resolveApprovalActor(dependencies);
  if (!actor.ok) return actor.response;

  let metaRes;
  try {
    metaRes = await dependencies.repository.getAttachmentMeta({
      ...actor.actor,
      attachment_id: attachmentId.toLowerCase(),
    });
  } catch {
    return approvalError("APPROVAL_UNAVAILABLE");
  }
  if (!metaRes.ok) return approvalError(metaRes.code);
  if (metaRes.data.request_id.toLowerCase() !== requestId.toLowerCase()) {
    return approvalError("APPROVAL_NOT_FOUND");
  }

  let deleteRes;
  try {
    deleteRes = await dependencies.repository.deleteAttachment({
      ...actor.actor,
      attachment_id: attachmentId.toLowerCase(),
    });
  } catch {
    return approvalError("APPROVAL_UNAVAILABLE");
  }
  if (!deleteRes.ok) return approvalError(deleteRes.code);

  if (deleteRes.data.storage_key && dependencies.storage && dependencies.storage.available()) {
    await dependencies.storage.deleteAttachment(deleteRes.data.storage_key).catch(() => undefined);
  }

  return approvalOk({
    deleted: deleteRes.data.deleted,
    attachment_id: deleteRes.data.attachment_id,
  });
}

// ---------------------------------------------------------------------------
// Phase 2 Delegations & Notifications
// ---------------------------------------------------------------------------

export async function handleListApprovalDelegations(
  request: Request,
  dependencies: ApprovalApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return approvalError("DISALLOWED_AUTHORITY_HEADER");
  }
  const url = parseRequestUrl(request);
  if (!url) return approvalError("APPROVAL_INVALID_QUERY");
  const query = parseIncludeInactiveQuery(url);
  if (!query.ok) return approvalError(query.code);

  return executeWithActor(dependencies, async (actor) => {
    const res = await dependencies.repository.listDelegations({ ...actor, ...query.value });
    if (!res.ok) return res;
    return { ok: true, data: { delegations: res.data } };
  });
}

export async function handleUpsertApprovalDelegation(
  request: Request,
  dependencies: ApprovalApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return approvalError("DISALLOWED_AUTHORITY_HEADER");
  }
  const raw = await parseMutationJson(request);
  if (!raw.ok) return raw.response;
  const parsed = parseUpsertDelegationBody(raw.body);
  if (!parsed.ok) return approvalError(parsed.code);

  return executeWithActor(dependencies, async (actor) => {
    const res = await dependencies.repository.upsertDelegation({ ...actor, ...parsed.value });
    if (!res.ok) return res;
    return { ok: true, data: { delegation: res.data } };
  });
}

export async function handleListApprovalNotifications(
  request: Request,
  dependencies: ApprovalApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return approvalError("DISALLOWED_AUTHORITY_HEADER");
  }
  const url = parseRequestUrl(request);
  if (!url) return approvalError("APPROVAL_INVALID_QUERY");
  const query = parseApprovalNotificationsQuery(url);
  if (!query.ok) return approvalError(query.code);

  return executeWithActor(dependencies, (actor) =>
    dependencies.repository.listNotifications({ ...actor, ...query.value }),
  );
}

export async function handleMarkApprovalNotificationsRead(
  request: Request,
  dependencies: ApprovalApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return approvalError("DISALLOWED_AUTHORITY_HEADER");
  }
  const raw = await parseMutationJson(request);
  if (!raw.ok) return raw.response;
  const parsed = parseMarkNotificationsReadBody(raw.body);
  if (!parsed.ok) return approvalError(parsed.code);

  return executeWithActor(dependencies, (actor) =>
    dependencies.repository.markNotificationsRead({ ...actor, ...parsed.value }),
  );
}

// ---------------------------------------------------------------------------
// Phase 2 Admin Workflow Builder Endpoints
// ---------------------------------------------------------------------------

export async function handleListAdminApprovalVersions(
  request: Request,
  templateId: string,
  dependencies: ApprovalApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return approvalError("DISALLOWED_AUTHORITY_HEADER");
  }
  if (!isApprovalUuid(templateId)) {
    return approvalError("APPROVAL_INPUT_INVALID");
  }
  const url = parseRequestUrl(request);
  if (!url || !url.searchParams.keys().next().done) {
    return approvalError("APPROVAL_INVALID_QUERY");
  }

  return executeWithActor(dependencies, (actor) =>
    dependencies.repository.listTemplateVersions({
      ...actor,
      template_id: templateId.toLowerCase(),
    }),
  );
}

export async function handleUpsertAdminApprovalVersion(
  request: Request,
  templateId: string,
  dependencies: ApprovalApiDependencies,
  versionId?: string,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return approvalError("DISALLOWED_AUTHORITY_HEADER");
  }
  if (!isApprovalUuid(templateId)) {
    return approvalError("APPROVAL_INPUT_INVALID");
  }
  if (versionId !== undefined && !isApprovalUuid(versionId)) {
    return approvalError("APPROVAL_INPUT_INVALID");
  }
  const raw = await parseMutationJson(request);
  if (!raw.ok) return raw.response;
  const parsed = parseUpsertWorkflowVersionBody(raw.body, {
    versionId: versionId !== undefined ? versionId.toLowerCase() : undefined,
  });
  if (!parsed.ok) return approvalError(parsed.code);

  const statusCode = versionId === undefined && parsed.value.version_id === null ? 201 : 200;
  return executeWithActor(
    dependencies,
    async (actor) => {
      const res = await dependencies.repository.upsertDraftVersion({
        ...actor,
        template_id: templateId.toLowerCase(),
        ...parsed.value,
      });
      if (!res.ok) return res;
      return { ok: true, data: { version: res.data } };
    },
    statusCode,
  );
}

export async function handlePublishAdminApprovalVersion(
  request: Request,
  templateId: string,
  versionId: string,
  dependencies: ApprovalApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return approvalError("DISALLOWED_AUTHORITY_HEADER");
  }
  if (!isSameOriginAuthRequest(request)) {
    return approvalError("CSRF_REJECTED");
  }
  if (!isApprovalUuid(templateId) || !isApprovalUuid(versionId)) {
    return approvalError("APPROVAL_INPUT_INVALID");
  }

  return executeWithActor(dependencies, async (actor) => {
    const res = await dependencies.repository.publishVersion({
      ...actor,
      version_id: versionId.toLowerCase(),
    });
    if (!res.ok) return res;
    return { ok: true, data: { version: res.data } };
  });
}

export async function handleSetAdminApprovalTemplateActive(
  request: Request,
  templateId: string,
  dependencies: ApprovalApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return approvalError("DISALLOWED_AUTHORITY_HEADER");
  }
  if (!isApprovalUuid(templateId)) {
    return approvalError("APPROVAL_INPUT_INVALID");
  }
  const raw = await parseMutationJson(request);
  if (!raw.ok) return raw.response;
  const parsed = parseSetTemplateActiveBody(raw.body);
  if (!parsed.ok) return approvalError(parsed.code);

  return executeWithActor(dependencies, async (actor) => {
    if (typeof dependencies.repository.setTemplateActive !== "function") {
      return { ok: false, code: "APPROVAL_UNAVAILABLE" as const };
    }
    const res = await dependencies.repository.setTemplateActive({
      ...actor,
      template_id: templateId.toLowerCase(),
      is_active: parsed.value.is_active,
    });
    if (!res.ok) return res;
    return { ok: true, data: { template: res.data } };
  });
}

export async function handleDeleteAdminApprovalVersion(
  request: Request,
  templateId: string,
  versionId: string,
  dependencies: ApprovalApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return approvalError("DISALLOWED_AUTHORITY_HEADER");
  }
  if (!isSameOriginAuthRequest(request)) {
    return approvalError("CSRF_REJECTED");
  }
  if (!isApprovalUuid(templateId) || !isApprovalUuid(versionId)) {
    return approvalError("APPROVAL_INPUT_INVALID");
  }

  return executeWithActor(dependencies, async (actor) => {
    if (typeof dependencies.repository.deleteVersion !== "function") {
      return { ok: false, code: "APPROVAL_UNAVAILABLE" as const };
    }
    return dependencies.repository.deleteVersion({
      ...actor,
      template_id: templateId.toLowerCase(),
      version_id: versionId.toLowerCase(),
    });
  });
}

export async function handleUpsertAdminApprovalCustomGroup(
  request: Request,
  customGroupId: string | null,
  dependencies: ApprovalApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return approvalError("DISALLOWED_AUTHORITY_HEADER");
  }
  if (customGroupId !== null && !isApprovalUuid(customGroupId)) {
    return approvalError("APPROVAL_INPUT_INVALID");
  }
  const raw = await parseMutationJson(request);
  if (!raw.ok) return raw.response;
  const parsed = parseUpsertCustomGroupBody(raw.body);
  if (!parsed.ok) return approvalError(parsed.code);

  return executeWithActor(
    dependencies,
    async (actor) => {
      if (typeof dependencies.repository.upsertCustomGroup !== "function") {
        return { ok: false, code: "APPROVAL_UNAVAILABLE" as const };
      }
      const res = await dependencies.repository.upsertCustomGroup({
        ...actor,
        custom_group_id: customGroupId ? customGroupId.toLowerCase() : null,
        ...parsed.value,
      });
      if (!res.ok) return res;
      return { ok: true, data: { custom_group: res.data } };
    },
    customGroupId ? 200 : 201,
  );
}

export async function handleDeleteAdminApprovalCustomGroup(
  request: Request,
  customGroupId: string,
  dependencies: ApprovalApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return approvalError("DISALLOWED_AUTHORITY_HEADER");
  }
  if (!isSameOriginAuthRequest(request)) {
    return approvalError("CSRF_REJECTED");
  }
  if (!isApprovalUuid(customGroupId)) {
    return approvalError("APPROVAL_INPUT_INVALID");
  }

  return executeWithActor(dependencies, async (actor) => {
    if (typeof dependencies.repository.deleteCustomGroup !== "function") {
      return { ok: false, code: "APPROVAL_UNAVAILABLE" as const };
    }
    return dependencies.repository.deleteCustomGroup({
      ...actor,
      custom_group_id: customGroupId.toLowerCase(),
    });
  });
}

export async function handleDryRunAdminApprovalVersion(
  request: Request,
  templateId: string,
  versionId: string,
  dependencies: ApprovalApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return approvalError("DISALLOWED_AUTHORITY_HEADER");
  }
  if (!isApprovalUuid(templateId) || !isApprovalUuid(versionId)) {
    return approvalError("APPROVAL_INPUT_INVALID");
  }
  const raw = await parseMutationJson(request, { optionalEmpty: true });
  if (!raw.ok) return raw.response;
  const parsed = parseDryRunBody(raw.body);
  if (!parsed.ok) return approvalError(parsed.code);

  return executeWithActor(dependencies, (actor) =>
    dependencies.repository.dryRunVersion({
      ...actor,
      version_id: versionId.toLowerCase(),
      context: parsed.value.context,
    }),
  );
}

export async function handleGetAdminApprovalAssigneeDirectory(
  request: Request,
  dependencies: ApprovalApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return approvalError("DISALLOWED_AUTHORITY_HEADER");
  }
  const url = parseRequestUrl(request);
  if (!url || !url.searchParams.keys().next().done) {
    return approvalError("APPROVAL_INVALID_QUERY");
  }

  return executeWithActor(dependencies, (actor) =>
    dependencies.repository.listAssigneeDirectory(actor),
  );
}

// ---------------------------------------------------------------------------
// Phase 4A Workday Reconciliation & Partner Export Endpoints
// ---------------------------------------------------------------------------

function extractPolicyForItem(
  rawPolicy: Record<string, unknown> | undefined,
  item: WorkdayReconItemRecord,
): WorkdayReconPolicy | null {
  if (!rawPolicy || typeof rawPolicy.policy_id !== "string" || !rawPolicy.policy_id) {
    return null;
  }
  const cutoff =
    typeof rawPolicy.cutoff_start_day === "number" && Number.isSafeInteger(rawPolicy.cutoff_start_day)
      ? rawPolicy.cutoff_start_day
      : 1;
  const carryover =
    typeof rawPolicy.carryover_prev_month_days === "number" &&
    Number.isSafeInteger(rawPolicy.carryover_prev_month_days)
      ? rawPolicy.carryover_prev_month_days
      : 0;
  return {
    policy_id: rawPolicy.policy_id,
    project_id: typeof rawPolicy.project_id === "string" ? rawPolicy.project_id : item.project_id,
    labor_type:
      typeof rawPolicy.labor_type === "string" && rawPolicy.labor_type ? rawPolicy.labor_type : "CHINH_THUC",
    version:
      typeof rawPolicy.version === "number" && Number.isSafeInteger(rawPolicy.version)
        ? rawPolicy.version
        : item.policy_version ?? 1,
    effective_from:
      typeof rawPolicy.effective_from === "string" ? rawPolicy.effective_from : "2026-01-01",
    effective_to: typeof rawPolicy.effective_to === "string" ? rawPolicy.effective_to : null,
    cutoff_start_day: cutoff,
    carryover_prev_month_days: carryover,
    daily_standard_rate_vnd: (() => {
      if (rawPolicy.daily_standard_rate_vnd === undefined || rawPolicy.daily_standard_rate_vnd === null) {
        return null;
      }
      const parsedRate = Number(rawPolicy.daily_standard_rate_vnd);
      return Number.isFinite(parsedRate) ? parsedRate : null;
    })(),
    rules: Array.isArray(rawPolicy.rules)
      ? (rawPolicy.rules as WorkdayReconPolicy["rules"])
      : [],
  };
}

function evaluateReconItemWithContext(
  data: WorkdayReconItemsResult,
  item: WorkdayReconItemRecord,
  compensationAmountOverride?: number,
) {
  if (!data.period) return null;
  const rawPolicy = data.policy_by_item[item.item_id] ?? item.policy_snapshot_json;
  const policy = extractPolicyForItem(rawPolicy, item);
  const partnerRows = (data.partner_rows_by_worker[item.worker_id] ?? []).map((row) => ({
    ...row,
    parse_issues: row.parse_issues as WorkdayParseIssue[],
  }));
  const biCtx = data.bi_context_by_worker[item.worker_id];
  return buildItemReconEvaluation({
    requesterChannel: data.request.template_code === "WORKER_DISPUTE" ? "WORKER" : "STAFF",
    period: data.period,
    policy,
    batchStatus: data.batch_status,
    partnerRows,
    biWorker: biCtx
      ? {
          worker_id: biCtx.worker_id,
          worker_code: biCtx.worker_code,
          full_name: biCtx.full_name,
          project_id: item.project_id,
          episodes: biCtx.episodes,
          attendance_dates: biCtx.attendance_dates,
        }
      : {
          worker_id: item.worker_id,
          worker_code: item.worker_code,
          full_name: item.worker_name,
          project_id: item.project_id,
          episodes: [],
          attendance_dates: [],
        },
    compensationAmountVnd: compensationAmountOverride ?? Number(item.compensation_amount_vnd),
  });
}

export async function handleSubmitWorkdayReconciliation(
  request: Request,
  dependencies: ApprovalApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return approvalError("DISALLOWED_AUTHORITY_HEADER");
  }
  const raw = await parseMutationJson(request);
  if (!raw.ok) return raw.response;
  const parsed = parseSubmitWorkdayReconBody(raw.body);
  if (!parsed.ok) return approvalError(parsed.code);
  const idem = resolveIdempotencyKey(request, parsed.value.idempotency_key);
  if (!idem.ok) return idem.response;

  const actor = await resolveApprovalActor(dependencies);
  if (!actor.ok) return actor.response;

  let outcome;
  try {
    outcome = await dependencies.repository.submitWorkdayReconciliationBatch({
      ...actor.actor,
      ...parsed.value,
      idempotency_key: idem.key,
    });
  } catch {
    return approvalError("APPROVAL_UNAVAILABLE");
  }
  if (!outcome.ok) return approvalError(outcome.code);

  for (const createdReq of outcome.data.requests) {
    if (createdReq.new_task_assignee_ids.length > 0) {
      await triggerPushFailOpen(dependencies, {
        request_id: createdReq.request_id,
        request_code: createdReq.request_code,
        title: `Đối soát công ${createdReq.project_name ?? createdReq.project_id}`,
        current_node_title: "Kế toán dự án đối soát",
        assignee_app_user_ids: createdReq.new_task_assignee_ids,
      });
    }
  }

  if (outcome.data.requests.length > 0) {
    await schedulePrecheckFailOpen(dependencies, async () => {
      await Promise.allSettled(
        outcome.data.requests.map((createdReq) =>
          triggerPrecheckOutboxFailOpen(dependencies, actor.actor, {
            request_id: createdReq.request_id,
            idempotency_key: `AI_PRECHECK:submit:${createdReq.request_id}`,
          }),
        ),
      );
    });
  }

  return approvalOk(outcome.data, 201);
}

export async function handleListWorkdayReconItems(
  request: Request,
  requestId: string,
  dependencies: ApprovalApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return approvalError("DISALLOWED_AUTHORITY_HEADER");
  }
  if (!isApprovalUuid(requestId)) {
    return approvalError("APPROVAL_INPUT_INVALID");
  }
  const url = parseRequestUrl(request);
  if (!url || !url.searchParams.keys().next().done) {
    return approvalError("APPROVAL_INVALID_QUERY");
  }

  return executeWithActor(dependencies, async (actor) => {
    const res = await dependencies.repository.listWorkdayReconItems({
      ...actor,
      request_id: requestId.toLowerCase(),
    });
    if (!res.ok) return res;

    const enrichedItems = res.data.items.map((item) => {
      const built = evaluateReconItemWithContext(res.data, item);
      if (!built) return item;
      return {
        ...item,
        engine_result_json:
          Object.keys(item.engine_result_json).length > 0
            ? item.engine_result_json
            : built.engine_result_json,
        policy_snapshot_json:
          Object.keys(item.policy_snapshot_json).length > 0
            ? item.policy_snapshot_json
            : built.policy_snapshot_json,
        computed_evaluation: built.engine_result_json,
      };
    });

    return {
      ok: true,
      data: {
        ...res.data,
        items: enrichedItems,
      },
    };
  });
}

export async function handleReviewWorkdayReconItem(
  request: Request,
  requestId: string,
  itemId: string,
  dependencies: ApprovalApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return approvalError("DISALLOWED_AUTHORITY_HEADER");
  }
  if (!isApprovalUuid(requestId) || !isApprovalUuid(itemId)) {
    return approvalError("APPROVAL_INPUT_INVALID");
  }
  const raw = await parseMutationJson(request);
  if (!raw.ok) return raw.response;
  const parsed = parseReviewWorkdayReconItemBody(raw.body);
  if (!parsed.ok) return approvalError(parsed.code);

  const actor = await resolveApprovalActor(dependencies);
  if (!actor.ok) return actor.response;

  const normalizedReqId = requestId.toLowerCase();
  const normalizedItemId = itemId.toLowerCase();

  let listRes;
  try {
    listRes = await dependencies.repository.listWorkdayReconItems({
      ...actor.actor,
      request_id: normalizedReqId,
    });
  } catch {
    return approvalError("APPROVAL_UNAVAILABLE");
  }
  if (!listRes.ok) return approvalError(listRes.code);

  const targetItem = listRes.data.items.find(
    (it) => it.item_id.toLowerCase() === normalizedItemId,
  );
  if (!targetItem) {
    return approvalError("APPROVAL_NOT_FOUND");
  }

  const built = evaluateReconItemWithContext(
    listRes.data,
    targetItem,
    parsed.value.compensation_amount_vnd,
  );

  const rawPol = listRes.data.policy_by_item[targetItem.item_id] ?? targetItem.policy_snapshot_json;
  const policyId =
    rawPol && typeof rawPol.policy_id === "string" && isApprovalUuid(rawPol.policy_id)
      ? rawPol.policy_id
      : targetItem.policy_id;
  const policyVersion =
    rawPol && typeof rawPol.version === "number" && Number.isSafeInteger(rawPol.version)
      ? rawPol.version
      : targetItem.policy_version;

  let reviewRes;
  try {
    reviewRes = await dependencies.repository.reviewWorkdayReconItem({
      ...actor.actor,
      item_id: normalizedItemId,
      ...parsed.value,
      engine_result_json: built?.engine_result_json ?? targetItem.engine_result_json,
      policy_snapshot_json: built?.policy_snapshot_json ?? targetItem.policy_snapshot_json,
      policy_id: policyId ?? null,
      policy_version: policyVersion ?? null,
    });
  } catch {
    return approvalError("APPROVAL_UNAVAILABLE");
  }
  if (!reviewRes.ok) return approvalError(reviewRes.code);

  return approvalOk(reviewRes.data, 200);
}

export async function handleExportWorkdayPartnerXlsx(
  request: Request,
  requestId: string,
  dependencies: ApprovalApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return approvalError("DISALLOWED_AUTHORITY_HEADER");
  }
  if (!isApprovalUuid(requestId)) {
    return approvalError("APPROVAL_INPUT_INVALID");
  }
  const url = parseRequestUrl(request);
  if (!url || !url.searchParams.keys().next().done) {
    return approvalError("APPROVAL_INVALID_QUERY");
  }

  const actor = await resolveApprovalActor(dependencies);
  if (!actor.ok) return actor.response;

  let exportRes;
  try {
    exportRes = await dependencies.repository.getWorkdayPartnerExport({
      ...actor.actor,
      request_id: requestId.toLowerCase(),
    });
  } catch {
    return approvalError("APPROVAL_UNAVAILABLE");
  }
  if (!exportRes.ok) return approvalError(exportRes.code);

  try {
    const branding = dependencies.resolveBranding
      ? await dependencies.resolveBranding().catch(() => null)
      : null;
    const workbook = await buildPartnerExportWorkbook(
      {
        period_code: exportRes.data.period_code,
        request: exportRes.data.request,
        rows: exportRes.data.rows,
      },
      branding,
    );
    return new Response(Buffer.from(workbook.bytes), {
      status: 200,
      headers: {
        ...workbook.headers,
        "Cache-Control": "private, no-store",
      },
    });
  } catch {
    return approvalError("APPROVAL_UNAVAILABLE");
  }
}

export async function handleGetApprovalBranchSpendContext(
  request: Request,
  requestId: string,
  dependencies: ApprovalApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return approvalError("DISALLOWED_AUTHORITY_HEADER");
  }
  if (!isApprovalUuid(requestId)) {
    return approvalError("APPROVAL_INPUT_INVALID");
  }
  const url = parseRequestUrl(request);
  if (!url) {
    return approvalError("APPROVAL_INVALID_QUERY");
  }

  let periodMonth: string | null = null;
  for (const key of url.searchParams.keys()) {
    if (key !== "period_month") {
      return approvalError("APPROVAL_INVALID_QUERY");
    }
  }
  const rawPeriod = url.searchParams.get("period_month")?.trim() ?? "";
  if (rawPeriod) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(rawPeriod)) {
      return approvalError("APPROVAL_INVALID_QUERY");
    }
    periodMonth = rawPeriod;
  }

  if (!dependencies.repository.getBranchSpendContext) {
    return approvalError("APPROVAL_UNAVAILABLE");
  }

  return executeWithActor(dependencies, (actor) =>
    dependencies.repository.getBranchSpendContext!({
      ...actor,
      request_id: requestId.toLowerCase(),
      period_month: periodMonth,
    }),
  );
}

export async function handlePostApprovalsExpirationsScan(
  request: Request,
  dependencies: ApprovalApiDependencies,
): Promise<Response> {
  if (!dependencies.repository.scanBranchAndAssetExpirations) {
    return approvalError("APPROVAL_UNAVAILABLE");
  }

  const env = dependencies.env ?? process.env;
  const authHeader = request.headers.get("authorization");
  const cronHeader = request.headers.get("x-cron-secret");

  if (cronHeader !== null) {
    const cronAuth = verifyCronSecret(request, env);
    if (!cronAuth.ok) {
      return noStoreJson(
        {
          ok: false,
          code: cronAuth.code,
          message:
            cronAuth.code === "CRON_NOT_CONFIGURED"
              ? "Cron secret chưa được cấu hình."
              : "Xác thực cron thất bại.",
        },
        cronAuth.status,
      );
    }
  } else if (authHeader !== null) {
    const expectedTokens = [
      env.HRP_N8N_CALLBACK_BEARER_TOKEN?.trim() ?? "",
      env.CRON_SECRET?.trim() ?? "",
    ].filter((v) => v.length > 0);
    if (expectedTokens.length === 0) {
      return noStoreJson(
        {
          ok: false,
          code: "CRON_NOT_CONFIGURED",
          message: "Bearer secret cho n8n/cron chưa được cấu hình.",
        },
        503,
      );
    }
    const bearerMatch = /^Bearer\s+(\S+)$/i.exec(authHeader.trim());
    const provided = bearerMatch?.[1] ?? "";
    const matched =
      provided.length > 0 &&
      expectedTokens.some((expected) => {
        const da = createHash("sha256").update(provided, "utf8").digest();
        const db = createHash("sha256").update(expected, "utf8").digest();
        return timingSafeEqual(da, db);
      });
    if (!matched) {
      return noStoreJson(
        {
          ok: false,
          code: "UNAUTHORIZED",
          message: "Bearer token không hợp lệ.",
        },
        401,
      );
    }
  } else {
    if (hasDisallowedAuthorityHeaders(request)) {
      return approvalError("DISALLOWED_AUTHORITY_HEADER");
    }
    if (!isSameOriginAuthRequest(request)) {
      return approvalError("CSRF_REJECTED");
    }
    const actor = await resolveApprovalActor(dependencies);
    if (!actor.ok) return actor.response;

    const access = await dependencies.repository.getActorAccess(actor.actor);
    if (!access.ok) return approvalError(access.code);
    if (
      !access.data.is_full_admin &&
      !access.data.is_bod_approver &&
      !access.data.is_finance_reviewer
    ) {
      return approvalError("APPROVAL_FORBIDDEN");
    }
  }

  let daysAhead: number[] | undefined;
  let limit: number | undefined;
  const contentType =
    request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
  if (contentType === "application/json") {
    const rawBytes = await readBoundedMultipartBody(request, APPROVAL_MAX_JSON_BYTES);
    if (!rawBytes.ok) return approvalError("BODY_INVALID");
    const rawText = new TextDecoder().decode(rawBytes.bytes).trim();
    if (rawText !== "") {
      let body: unknown;
      try {
        body = JSON.parse(rawText) as unknown;
      } catch {
        return approvalError("BODY_INVALID");
      }
      if (typeof body !== "object" || body === null || Array.isArray(body)) {
        return approvalError("APPROVAL_INPUT_INVALID");
      }
      const rec = body as Record<string, unknown>;
      for (const k of Object.keys(rec)) {
        if (k !== "days_ahead" && k !== "limit") {
          return approvalError("APPROVAL_INPUT_INVALID");
        }
      }
      if (rec.days_ahead !== undefined) {
        if (
          !Array.isArray(rec.days_ahead) ||
          rec.days_ahead.length === 0 ||
          rec.days_ahead.length > 20 ||
          rec.days_ahead.some(
            (d) => typeof d !== "number" || !Number.isInteger(d) || d < -30 || d > 365,
          )
        ) {
          return approvalError("APPROVAL_INPUT_INVALID");
        }
        daysAhead = rec.days_ahead as number[];
      }
      if (rec.limit !== undefined) {
        if (
          typeof rec.limit !== "number" ||
          !Number.isInteger(rec.limit) ||
          rec.limit < 1 ||
          rec.limit > 500
        ) {
          return approvalError("APPROVAL_INPUT_INVALID");
        }
        limit = rec.limit;
      }
    }
  }

  try {
    const scanRes = await dependencies.repository.scanBranchAndAssetExpirations({
      days_ahead: daysAhead,
      limit,
    });
    if (!scanRes.ok) return approvalError(scanRes.code);
    const sanitized = sanitizeOutboxPayloadZeroPii(scanRes.data);
    return approvalOk(sanitized, 200);
  } catch {
    return approvalError("APPROVAL_UNAVAILABLE");
  }
}
