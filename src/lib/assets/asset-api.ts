import "server-only";

import { randomUUID } from "node:crypto";
import { readBoundedMultipartBody } from "../attendance/attendance-api.ts";
import type { DirectEntrySessionResult } from "../auth/direct-entry-session-core.ts";
import { validateClientBusinessPayload } from "../auth/direct-entry-v2.ts";
import { isSameOriginAuthRequest } from "../auth/same-origin-auth-request.ts";
import {
  BRANCH_ATTACHMENT_MAX_BYTES,
  BranchAttachmentStorageError,
  buildAssetAttachmentObjectKey,
  sanitizeBranchAttachment,
  type BranchAttachmentStorage,
} from "../branches/branch-attachment-storage.ts";
import { hasDisallowedAuthorityHeaders } from "../branches/branch-api.ts";
import { isUuid, noStoreJson } from "../http/direct-entry-api-guard.ts";
import {
  ASSET_MAX_JSON_BYTES,
  assetErrorMessage,
  assetHttpStatusForError,
  isAssetUuid,
  isValidAssetRef,
  parseAcknowledgeHoldingBody,
  parseActiveHoldingsQuery,
  parseAssetAttachmentCategory,
  parseAssetAttachmentTitle,
  parseAssetListQuery,
  parseAssetNotificationMarkReadBody,
  parseAssignAssetBody,
  parseBulkStocktakeBody,
  parseIntakeFromApprovalBody,
  parseLifecycleAssetBody,
  parseReturnHoldingBody,
  parseStocktakeAssetBody,
  parseUpsertAssetBody,
  resolveAssetIdempotencyKey,
  type AssetErrorCode,
} from "./asset-contract.ts";
import type { DispatchAssetNotificationPushInput } from "./asset-push-bridge.ts";
import type {
  AssetActorRef,
  AssetOutcome,
  AssetRepository,
} from "./asset-repository.ts";

const ATTACHMENT_UPLOAD_ALLOWED_FIELDS = new Set([
  "file",
  "category",
  "title",
  "idempotency_key",
]);

const MULTIPART_OVERHEAD_BYTES = 256 * 1024;

export type AssetPushDispatcher = (
  input: DispatchAssetNotificationPushInput,
) => Promise<unknown>;

export type AssetApiDependencies = {
  resolveSession(): Promise<DirectEntrySessionResult>;
  repository: AssetRepository;
  storage?: BranchAttachmentStorage;
  dispatchPush?: AssetPushDispatcher;
};

async function fireAssetPushFailOpen(
  dependencies: AssetApiDependencies,
  input: DispatchAssetNotificationPushInput,
): Promise<void> {
  if (!dependencies.dispatchPush) return;
  try {
    await dependencies.dispatchPush(input);
  } catch {
    // Best-effort fail-open push dispatch
  }
}

function extractAssetPushMeta(data: Record<string, unknown>): {
  assetId: string;
  assetCode: string;
  displayName: string;
} {
  const assetObj =
    typeof data.asset === "object" && data.asset !== null && !Array.isArray(data.asset)
      ? (data.asset as Record<string, unknown>)
      : null;
  const assetId =
    (typeof assetObj?.asset_id === "string" && assetObj.asset_id) ||
    (typeof data.asset_id === "string" && data.asset_id) ||
    "";
  const assetCode =
    (typeof assetObj?.asset_code === "string" && assetObj.asset_code) ||
    (typeof data.asset_code === "string" && data.asset_code) ||
    "";
  const displayName =
    (typeof assetObj?.display_name === "string" && assetObj.display_name) ||
    (typeof data.asset_display_name === "string" && data.asset_display_name) ||
    "Tài sản";
  return { assetId, assetCode, displayName };
}

export function assetError(code: AssetErrorCode): Response {
  const message = assetErrorMessage(code);
  return noStoreJson(
    {
      ok: false,
      code,
      message,
      error: {
        code,
        message,
      },
    },
    assetHttpStatusForError(code),
  );
}

export function assetOk<T>(data: T, status = 200): Response {
  return noStoreJson({ ok: true, data }, status);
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
  const base = cleaned || `asset-attachment.${fallbackExt}`;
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

export async function resolveVerifiedAssetActor(
  dependencies: AssetApiDependencies,
): Promise<{ ok: true; actor: AssetActorRef } | { ok: false; response: Response }> {
  let session: DirectEntrySessionResult;
  try {
    session = await dependencies.resolveSession();
  } catch {
    return { ok: false, response: assetError("ASSET_UNAVAILABLE") };
  }

  if (!session.actor.ok) {
    return {
      ok: false,
      response:
        session.actor.reason === "UNAUTHENTICATED"
          ? assetError("UNAUTHENTICATED")
          : assetError("ACTOR_NOT_AVAILABLE"),
    };
  }

  const actor = session.actor.actor;
  if (!actor || actor.enabled !== true || !isUuid(actor.auth_subject) || !isUuid(actor.app_user_id)) {
    return { ok: false, response: assetError("ACTOR_NOT_AVAILABLE") };
  }

  if (actor.partner_account != null || actor.worker_account != null) {
    return { ok: false, response: assetError("ASSET_FORBIDDEN") };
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
  if (hasDisallowedAuthorityHeaders(request)) {
    return { ok: false, response: assetError("CLIENT_AUTHORITY_FIELD_FORBIDDEN") };
  }
  if (!isSameOriginAuthRequest(request)) {
    return { ok: false, response: assetError("CSRF_REJECTED") };
  }

  const contentType =
    request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
  if (contentType !== "application/json") {
    return { ok: false, response: assetError("CONTENT_TYPE_INVALID") };
  }

  const rawBytes = await readBoundedMultipartBody(request, ASSET_MAX_JSON_BYTES);
  if (!rawBytes.ok) {
    return { ok: false, response: assetError("BODY_INVALID") };
  }

  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder().decode(rawBytes.bytes)) as unknown;
  } catch {
    return { ok: false, response: assetError("BODY_INVALID") };
  }

  try {
    if (!validateClientBusinessPayload(body).ok) {
      return { ok: false, response: assetError("CLIENT_AUTHORITY_FIELD_FORBIDDEN") };
    }
  } catch {
    return { ok: false, response: assetError("ASSET_INPUT_INVALID") };
  }

  return { ok: true, body };
}

async function executeWithActor<T>(
  dependencies: AssetApiDependencies,
  run: (actor: AssetActorRef) => Promise<AssetOutcome<T>>,
  successStatus: number | ((data: T) => number) = 200,
): Promise<Response> {
  const actor = await resolveVerifiedAssetActor(dependencies);
  if (!actor.ok) return actor.response;

  try {
    const outcome = await run(actor.actor);
    if (!outcome.ok) return assetError(outcome.code);
    const status = typeof successStatus === "function" ? successStatus(outcome.data) : successStatus;
    return assetOk(outcome.data, status);
  } catch {
    return assetError("ASSET_UNAVAILABLE");
  }
}

async function resolveAssetUuidForMutation(
  dependencies: AssetApiDependencies,
  actor: AssetActorRef,
  assetRef: string,
): Promise<{ ok: true; assetId: string } | { ok: false; response: Response }> {
  const trimmedRef = assetRef.trim();
  if (isAssetUuid(trimmedRef)) {
    return { ok: true, assetId: trimmedRef.toLowerCase() };
  }
  const detail = await dependencies.repository.getAssetDetail({
    ...actor,
    asset_ref: trimmedRef,
  });
  if (!detail.ok) {
    return { ok: false, response: assetError(detail.code) };
  }
  const assetObj =
    typeof detail.data.asset === "object" && detail.data.asset !== null
      ? (detail.data.asset as Record<string, unknown>)
      : null;
  const resolvedId = typeof assetObj?.asset_id === "string" ? assetObj.asset_id : null;
  if (!resolvedId || !isAssetUuid(resolvedId)) {
    return { ok: false, response: assetError("ASSET_NOT_FOUND") };
  }
  return { ok: true, assetId: resolvedId.toLowerCase() };
}

// ---------------------------------------------------------------------------
// 1. GET & POST /api/assets
// ---------------------------------------------------------------------------

export async function handleListAssets(
  request: Request,
  dependencies: AssetApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return assetError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }
  const url = parseRequestUrl(request);
  if (!url) return assetError("ASSET_INPUT_INVALID");

  const parsedQuery = parseAssetListQuery(url.searchParams);
  if (!parsedQuery.ok) return assetError(parsedQuery.code);

  return executeWithActor(dependencies, (actor) =>
    dependencies.repository.listAssets({
      ...actor,
      filter: parsedQuery.value,
    }),
  );
}

export async function handleCreateAsset(
  request: Request,
  dependencies: AssetApiDependencies,
): Promise<Response> {
  const json = await parseMutationJson(request);
  if (!json.ok) return json.response;

  const rawRec = json.body as Record<string, unknown> | null;
  const idem = resolveAssetIdempotencyKey(
    request.headers.get("idempotency-key"),
    rawRec?.idempotency_key,
  );
  if (!idem.ok) return assetError(idem.code);

  const parsed = parseUpsertAssetBody(json.body, { isUpdate: false });
  if (!parsed.ok) return assetError(parsed.code);

  return executeWithActor(
    dependencies,
    (actor) =>
      dependencies.repository.upsertAsset({
        ...actor,
        payload: parsed.value,
        idempotency_key: idem.key,
      }),
    (data) => (data.replayed === true ? 200 : 201),
  );
}

// ---------------------------------------------------------------------------
// 2. GET /api/assets/pending-intakes & POST /api/assets/intake-from-approval
// ---------------------------------------------------------------------------

export async function handleListPendingAssetIntakes(
  request: Request,
  dependencies: AssetApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return assetError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }
  const url = parseRequestUrl(request);
  if (!url) return assetError("ASSET_INPUT_INVALID");

  const rawBranch = url.searchParams.get("branch_id")?.trim() ?? "";
  let branchId: string | null = null;
  if (rawBranch && rawBranch.toUpperCase() !== "ALL") {
    if (!isAssetUuid(rawBranch)) return assetError("ASSET_INPUT_INVALID");
    branchId = rawBranch.toLowerCase();
  }

  return executeWithActor(dependencies, (actor) =>
    dependencies.repository.listPendingIntakes({
      ...actor,
      branch_id: branchId,
    }),
  );
}

export async function handleIntakeAssetFromApproval(
  request: Request,
  dependencies: AssetApiDependencies,
): Promise<Response> {
  const json = await parseMutationJson(request);
  if (!json.ok) return json.response;

  const rawRec = json.body as Record<string, unknown> | null;
  const idem = resolveAssetIdempotencyKey(
    request.headers.get("idempotency-key"),
    rawRec?.idempotency_key,
  );
  if (!idem.ok) return assetError(idem.code);

  const parsed = parseIntakeFromApprovalBody(json.body);
  if (!parsed.ok) return assetError(parsed.code);

  return executeWithActor(
    dependencies,
    async (actor) => {
      const outcome = await dependencies.repository.intakeFromApproval({
        ...actor,
        payload: parsed.value,
        idempotency_key: idem.key,
      });
      if (
        outcome.ok &&
        outcome.data.replayed !== true &&
        typeof outcome.data.recipient_app_user_id === "string" &&
        outcome.data.recipient_app_user_id.trim() !== ""
      ) {
        const meta = extractAssetPushMeta(outcome.data);
        await fireAssetPushFailOpen(dependencies, {
          event_type: "asset_handover_pending",
          recipient_app_user_id: outcome.data.recipient_app_user_id,
          asset_id: meta.assetId,
          holding_id:
            typeof outcome.data.holding_id === "string" ? outcome.data.holding_id : null,
          asset_code: meta.assetCode,
          title: `Bàn giao tài sản cần xác nhận${meta.assetCode ? `: ${meta.assetCode}` : ""}`,
          body: `${meta.displayName} — Vui lòng kiểm tra và bấm xác nhận bàn giao.`,
          deep_link_path: "/assets?tab=my-holdings",
        });
      }
      return outcome;
    },
    (data) => (data.replayed === true ? 200 : 201),
  );
}

// ---------------------------------------------------------------------------
// 3. GET /api/assets/person-holdings (?person_id=...)
// ---------------------------------------------------------------------------

export async function handleListPersonAssetHoldings(
  request: Request,
  dependencies: AssetApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return assetError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }
  const url = parseRequestUrl(request);
  if (!url) return assetError("ASSET_INPUT_INVALID");

  const rawPersonId = url.searchParams.get("person_id")?.trim() ?? "";
  let personId: string | null = null;
  if (rawPersonId) {
    if (!isAssetUuid(rawPersonId)) return assetError("ASSET_INPUT_INVALID");
    personId = rawPersonId.toLowerCase();
  }

  return executeWithActor(dependencies, (actor) =>
    dependencies.repository.listPersonHoldings({
      ...actor,
      person_id: personId,
    }),
  );
}

// ---------------------------------------------------------------------------
// 4. GET & PATCH /api/assets/[assetId] (supports UUID or asset_code)
// ---------------------------------------------------------------------------

export async function handleGetAssetDetail(
  request: Request,
  assetRef: string,
  dependencies: AssetApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return assetError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }
  if (!isValidAssetRef(assetRef)) {
    return assetError("ASSET_NOT_FOUND");
  }

  return executeWithActor(dependencies, (actor) =>
    dependencies.repository.getAssetDetail({
      ...actor,
      asset_ref: assetRef.trim(),
    }),
  );
}

export async function handleUpdateAsset(
  request: Request,
  assetRef: string,
  dependencies: AssetApiDependencies,
): Promise<Response> {
  if (!isValidAssetRef(assetRef)) {
    return assetError("ASSET_NOT_FOUND");
  }
  const json = await parseMutationJson(request);
  if (!json.ok) return json.response;

  const rawRec = json.body as Record<string, unknown> | null;
  const idem = resolveAssetIdempotencyKey(
    request.headers.get("idempotency-key"),
    rawRec?.idempotency_key,
  );
  if (!idem.ok) return assetError(idem.code);

  const parsed = parseUpsertAssetBody(json.body, { isUpdate: true, assetRef });
  if (!parsed.ok) return assetError(parsed.code);

  return executeWithActor(dependencies, (actor) =>
    dependencies.repository.upsertAsset({
      ...actor,
      payload: parsed.value,
      idempotency_key: idem.key,
    }),
  );
}

// ---------------------------------------------------------------------------
// 5. Custody & Lifecycle Mutations on /api/assets/[assetId]/*
// ---------------------------------------------------------------------------

export async function handleAssignAsset(
  request: Request,
  assetRef: string,
  dependencies: AssetApiDependencies,
): Promise<Response> {
  if (!isValidAssetRef(assetRef)) {
    return assetError("ASSET_NOT_FOUND");
  }
  const json = await parseMutationJson(request);
  if (!json.ok) return json.response;

  const rawRec = json.body as Record<string, unknown> | null;
  const idem = resolveAssetIdempotencyKey(
    request.headers.get("idempotency-key"),
    rawRec?.idempotency_key,
  );
  if (!idem.ok) return assetError(idem.code);

  const parsed = parseAssignAssetBody(json.body, assetRef);
  if (!parsed.ok) return assetError(parsed.code);

  return executeWithActor(
    dependencies,
    async (actor) => {
      const outcome = await dependencies.repository.assignToPerson({
        ...actor,
        payload: parsed.value,
        idempotency_key: idem.key,
      });
      if (
        outcome.ok &&
        outcome.data.replayed !== true &&
        typeof outcome.data.recipient_app_user_id === "string" &&
        outcome.data.recipient_app_user_id.trim() !== ""
      ) {
        const meta = extractAssetPushMeta(outcome.data);
        await fireAssetPushFailOpen(dependencies, {
          event_type: "asset_handover_pending",
          recipient_app_user_id: outcome.data.recipient_app_user_id,
          asset_id: meta.assetId,
          holding_id:
            typeof outcome.data.holding_id === "string" ? outcome.data.holding_id : null,
          asset_code: meta.assetCode,
          title: `Bàn giao tài sản cần xác nhận${meta.assetCode ? `: ${meta.assetCode}` : ""}`,
          body: `${meta.displayName} — Vui lòng kiểm tra và bấm xác nhận bàn giao.`,
          deep_link_path: "/assets?tab=my-holdings",
        });
      }
      return outcome;
    },
    (data) => (data.replayed === true ? 200 : 201),
  );
}

export async function handleAcknowledgeAssetHolding(
  request: Request,
  assetRef: string,
  dependencies: AssetApiDependencies,
): Promise<Response> {
  if (!isValidAssetRef(assetRef)) {
    return assetError("ASSET_NOT_FOUND");
  }
  const json = await parseMutationJson(request);
  if (!json.ok) return json.response;

  const rawRec = json.body as Record<string, unknown> | null;
  const idem = resolveAssetIdempotencyKey(
    request.headers.get("idempotency-key"),
    rawRec?.idempotency_key,
  );
  if (!idem.ok) return assetError(idem.code);

  const parsed = parseAcknowledgeHoldingBody(json.body);
  if (!parsed.ok) return assetError(parsed.code);

  return executeWithActor(dependencies, async (actor) => {
    const outcome = await dependencies.repository.acknowledgeHolding({
      ...actor,
      holding_id: parsed.value.holding_id,
      expected_version: parsed.value.expected_version,
      idempotency_key: idem.key,
    });
    if (
      outcome.ok &&
      outcome.data.replayed !== true &&
      typeof outcome.data.assigned_by_user_id === "string" &&
      outcome.data.assigned_by_user_id.trim() !== ""
    ) {
      const meta = extractAssetPushMeta(outcome.data);
      const holderName =
        typeof outcome.data.holder_display_name === "string" &&
        outcome.data.holder_display_name.trim() !== ""
          ? outcome.data.holder_display_name.trim()
          : "Nhân sự";
      await fireAssetPushFailOpen(dependencies, {
        event_type: "asset_handover_acknowledged",
        recipient_app_user_id: outcome.data.assigned_by_user_id,
        asset_id: meta.assetId,
        holding_id: parsed.value.holding_id,
        asset_code: meta.assetCode,
        title: `Nhân sự đã ký nhận tài sản${meta.assetCode ? `: ${meta.assetCode}` : ""}`,
        body: `${holderName} đã xác nhận nhận bàn giao ${meta.displayName}.`,
        deep_link_path: meta.assetId ? `/assets/${encodeURIComponent(meta.assetId)}` : "/assets?tab=assigned",
      });
    }
    return outcome;
  });
}

export async function handleReturnAssetHolding(
  request: Request,
  assetRef: string,
  dependencies: AssetApiDependencies,
): Promise<Response> {
  if (!isValidAssetRef(assetRef)) {
    return assetError("ASSET_NOT_FOUND");
  }
  const json = await parseMutationJson(request);
  if (!json.ok) return json.response;

  const rawRec = json.body as Record<string, unknown> | null;
  const idem = resolveAssetIdempotencyKey(
    request.headers.get("idempotency-key"),
    rawRec?.idempotency_key,
  );
  if (!idem.ok) return assetError(idem.code);

  const parsed = parseReturnHoldingBody(json.body, assetRef);
  if (!parsed.ok) return assetError(parsed.code);

  return executeWithActor(dependencies, (actor) =>
    dependencies.repository.returnHolding({
      ...actor,
      payload: parsed.value,
      idempotency_key: idem.key,
    }),
  );
}

export async function handleMutateAssetLifecycle(
  request: Request,
  assetRef: string,
  dependencies: AssetApiDependencies,
): Promise<Response> {
  if (!isValidAssetRef(assetRef)) {
    return assetError("ASSET_NOT_FOUND");
  }
  const json = await parseMutationJson(request);
  if (!json.ok) return json.response;

  const rawRec = json.body as Record<string, unknown> | null;
  const idem = resolveAssetIdempotencyKey(
    request.headers.get("idempotency-key"),
    rawRec?.idempotency_key,
  );
  if (!idem.ok) return assetError(idem.code);

  const parsed = parseLifecycleAssetBody(json.body, assetRef);
  if (!parsed.ok) return assetError(parsed.code);

  return executeWithActor(dependencies, (actor) =>
    dependencies.repository.mutateLifecycle({
      ...actor,
      payload: parsed.value,
      idempotency_key: idem.key,
    }),
  );
}

export async function handleVerifyAssetStocktake(
  request: Request,
  assetRef: string,
  dependencies: AssetApiDependencies,
): Promise<Response> {
  if (!isValidAssetRef(assetRef)) {
    return assetError("ASSET_NOT_FOUND");
  }
  const json = await parseMutationJson(request);
  if (!json.ok) return json.response;

  const rawRec = json.body as Record<string, unknown> | null;
  const idem = resolveAssetIdempotencyKey(
    request.headers.get("idempotency-key"),
    rawRec?.idempotency_key,
  );
  if (!idem.ok) return assetError(idem.code);

  const parsed = parseStocktakeAssetBody(json.body);
  if (!parsed.ok) return assetError(parsed.code);

  const actor = await resolveVerifiedAssetActor(dependencies);
  if (!actor.ok) return actor.response;

  try {
    const resolved = await resolveAssetUuidForMutation(dependencies, actor.actor, assetRef);
    if (!resolved.ok) return resolved.response;

    const outcome = await dependencies.repository.verifyStocktake({
      ...actor.actor,
      asset_id: resolved.assetId,
      note: parsed.value.note,
      idempotency_key: idem.key,
    });
    if (!outcome.ok) return assetError(outcome.code);
    return assetOk(outcome.data, 200);
  } catch {
    return assetError("ASSET_UNAVAILABLE");
  }
}

// ---------------------------------------------------------------------------
// 6. Asset Attachments (/api/assets/[assetId]/attachments[/[attachmentId]])
// ---------------------------------------------------------------------------

export async function handleListAssetAttachments(
  request: Request,
  assetRef: string,
  dependencies: AssetApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return assetError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }
  if (!isValidAssetRef(assetRef)) {
    return assetError("ASSET_NOT_FOUND");
  }

  return executeWithActor(dependencies, (actor) =>
    dependencies.repository.listAttachments({
      ...actor,
      asset_ref: assetRef.trim(),
    }),
  );
}

export async function handleUploadAssetAttachment(
  request: Request,
  assetRef: string,
  dependencies: AssetApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return assetError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }
  if (!isSameOriginAuthRequest(request)) {
    return assetError("CSRF_REJECTED");
  }
  if (!isValidAssetRef(assetRef)) {
    return assetError("ASSET_NOT_FOUND");
  }

  const contentType = request.headers.get("content-type")?.toLowerCase() ?? "";
  if (!contentType.includes("multipart/form-data")) {
    return assetError("CONTENT_TYPE_INVALID");
  }

  const bounded = await readBoundedMultipartBody(
    request,
    BRANCH_ATTACHMENT_MAX_BYTES + MULTIPART_OVERHEAD_BYTES,
  );
  if (!bounded.ok) {
    return assetError(
      bounded.kind === "too-large"
        ? "ASSET_ATTACHMENT_TOO_LARGE"
        : "ASSET_ATTACHMENT_INVALID",
    );
  }

  const actor = await resolveVerifiedAssetActor(dependencies);
  if (!actor.ok) return actor.response;

  let formData: FormData;
  try {
    const synthetic = new Request(request.url, {
      method: request.method,
      headers: request.headers,
      body: Buffer.from(bounded.bytes),
    });
    formData = await synthetic.formData();
  } catch {
    return assetError("ASSET_ATTACHMENT_INVALID");
  }

  for (const key of formData.keys()) {
    if (!ATTACHMENT_UPLOAD_ALLOWED_FIELDS.has(key)) {
      return assetError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
    }
  }

  const idem = resolveAssetIdempotencyKey(
    request.headers.get("idempotency-key"),
    formData.get("idempotency_key"),
  );
  if (!idem.ok) return assetError(idem.code);

  const catEntry = formData.get("category");
  if (catEntry !== null && typeof catEntry !== "string") {
    return assetError("ASSET_ATTACHMENT_INVALID");
  }
  const catRes = parseAssetAttachmentCategory(catEntry);
  if (!catRes.ok) return assetError(catRes.code);

  const titleEntry = formData.get("title");
  if (titleEntry !== null && typeof titleEntry !== "string") {
    return assetError("ASSET_ATTACHMENT_INVALID");
  }
  const titleRes = parseAssetAttachmentTitle(titleEntry);
  if (!titleRes.ok) return assetError(titleRes.code);

  const fileEntry = formData.get("file");
  if (!(fileEntry instanceof Blob)) {
    return assetError("ASSET_ATTACHMENT_INVALID");
  }
  if (fileEntry.size <= 0) {
    return assetError("ASSET_ATTACHMENT_INVALID");
  }
  if (fileEntry.size > BRANCH_ATTACHMENT_MAX_BYTES) {
    return assetError("ASSET_ATTACHMENT_TOO_LARGE");
  }

  if (!dependencies.storage || !dependencies.storage.available()) {
    return assetError("ASSET_STORAGE_UNAVAILABLE");
  }
  const envName = dependencies.storage.environment();
  if (!envName) {
    return assetError("ASSET_STORAGE_UNAVAILABLE");
  }

  let resolvedAssetId: string;
  try {
    const resolved = await resolveAssetUuidForMutation(dependencies, actor.actor, assetRef);
    if (!resolved.ok) return resolved.response;
    resolvedAssetId = resolved.assetId;
  } catch {
    return assetError("ASSET_UNAVAILABLE");
  }

  let sanitized;
  try {
    const fileBytes = new Uint8Array(await fileEntry.arrayBuffer());
    sanitized = await sanitizeBranchAttachment({
      bytes: fileBytes,
      declaredMimeType: fileEntry.type || null,
    });
  } catch (error) {
    if (error instanceof BranchAttachmentStorageError) {
      return assetError(
        error.code === "BRANCH_STORAGE_UNAVAILABLE"
          ? "ASSET_STORAGE_UNAVAILABLE"
          : "ASSET_ATTACHMENT_INVALID",
      );
    }
    return assetError("ASSET_ATTACHMENT_INVALID");
  }

  const rawFileName =
    typeof (fileEntry as File).name === "string" && (fileEntry as File).name.trim() !== ""
      ? (fileEntry as File).name.trim()
      : `asset-attachment.${sanitized.ext}`;
  const fileName = safeDownloadFilename(rawFileName, sanitized.ext);
  const title = titleRes.value || fileName;
  const attachmentId = randomUUID();

  let objectKey: string;
  try {
    objectKey = buildAssetAttachmentObjectKey(
      envName,
      resolvedAssetId,
      attachmentId,
      sanitized.ext,
    );
    await dependencies.storage.putAttachment({
      objectKey,
      bytes: sanitized.bytes,
      mimeType: sanitized.mimeType,
    });
  } catch {
    return assetError("ASSET_STORAGE_UNAVAILABLE");
  }

  let registered;
  try {
    registered = await dependencies.repository.createAttachment({
      ...actor.actor,
      asset_id: resolvedAssetId,
      attachment_id: attachmentId,
      category: catRes.value,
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
    return assetError("ASSET_UNAVAILABLE");
  }

  if (!registered.ok) {
    await dependencies.storage.deleteAttachment(objectKey).catch(() => undefined);
    return assetError(registered.code);
  }

  if (registered.data.replayed) {
    await dependencies.storage.deleteAttachment(objectKey).catch(() => undefined);
  }

  return assetOk(registered.data, registered.data.replayed ? 200 : 201);
}

export async function handleDownloadAssetAttachment(
  request: Request,
  assetRef: string,
  attachmentId: string,
  dependencies: AssetApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return assetError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }
  if (!isValidAssetRef(assetRef) || !isAssetUuid(attachmentId)) {
    return assetError("ASSET_ATTACHMENT_NOT_FOUND");
  }

  const actor = await resolveVerifiedAssetActor(dependencies);
  if (!actor.ok) return actor.response;

  let metaRes;
  try {
    metaRes = await dependencies.repository.getAttachmentAccess({
      ...actor.actor,
      asset_ref: assetRef.trim(),
      attachment_id: attachmentId.trim().toLowerCase(),
    });
  } catch {
    return assetError("ASSET_UNAVAILABLE");
  }
  if (!metaRes.ok) return assetError(metaRes.code);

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
    return assetError("ASSET_STORAGE_UNAVAILABLE");
  }

  let stored;
  try {
    stored = await dependencies.storage.getAttachment(metaRes.data.storage_key);
  } catch {
    return assetError("ASSET_STORAGE_UNAVAILABLE");
  }
  if (!stored) {
    return assetError("ASSET_ATTACHMENT_NOT_FOUND");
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

export async function handleDeleteAssetAttachment(
  request: Request,
  assetRef: string,
  attachmentId: string,
  dependencies: AssetApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return assetError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }
  if (!isSameOriginAuthRequest(request)) {
    return assetError("CSRF_REJECTED");
  }
  if (!isValidAssetRef(assetRef) || !isAssetUuid(attachmentId)) {
    return assetError("ASSET_ATTACHMENT_NOT_FOUND");
  }

  const idem = resolveAssetIdempotencyKey(request.headers.get("idempotency-key"));
  if (!idem.ok) return assetError(idem.code);

  const actor = await resolveVerifiedAssetActor(dependencies);
  if (!actor.ok) return actor.response;

  let deleted;
  try {
    deleted = await dependencies.repository.deleteAttachment({
      ...actor.actor,
      asset_ref: assetRef.trim(),
      attachment_id: attachmentId.trim().toLowerCase(),
      idempotency_key: idem.key,
    });
  } catch {
    return assetError("ASSET_UNAVAILABLE");
  }
  if (!deleted.ok) return assetError(deleted.code);

  if (
    !deleted.data.replayed &&
    deleted.data.storage_key &&
    dependencies.storage &&
    dependencies.storage.available()
  ) {
    await dependencies.storage.deleteAttachment(deleted.data.storage_key).catch(() => undefined);
  }

  return assetOk({ replayed: deleted.data.replayed });
}

// ---------------------------------------------------------------------------
// 7. Active Assigned Holdings Directory (`GET /api/assets/holdings`)
// ---------------------------------------------------------------------------

export async function handleListActiveHoldings(
  request: Request,
  dependencies: AssetApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return assetError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }
  const url = parseRequestUrl(request);
  if (!url) return assetError("ASSET_INPUT_INVALID");

  const parsedQuery = parseActiveHoldingsQuery(url.searchParams);
  if (!parsedQuery.ok) return assetError(parsedQuery.code);

  return executeWithActor(dependencies, (actor) => {
    if (!dependencies.repository.listActiveHoldings) {
      return Promise.resolve({ ok: false, code: "ASSET_UNAVAILABLE" } as const);
    }
    return dependencies.repository.listActiveHoldings({
      ...actor,
      filter: parsedQuery.value,
    });
  });
}

// ---------------------------------------------------------------------------
// 8. Bulk Quick Stocktake (`POST /api/assets/stocktake/bulk`)
// ---------------------------------------------------------------------------

export async function handleBulkVerifyStocktake(
  request: Request,
  dependencies: AssetApiDependencies,
): Promise<Response> {
  const json = await parseMutationJson(request);
  if (!json.ok) return json.response;

  const rawRec = json.body as Record<string, unknown> | null;
  const idem = resolveAssetIdempotencyKey(
    request.headers.get("idempotency-key"),
    rawRec?.idempotency_key,
  );
  if (!idem.ok) return assetError(idem.code);

  const parsed = parseBulkStocktakeBody(json.body);
  if (!parsed.ok) return assetError(parsed.code);

  return executeWithActor(dependencies, (actor) => {
    if (!dependencies.repository.bulkVerifyStocktake) {
      return Promise.resolve({ ok: false, code: "ASSET_UNAVAILABLE" } as const);
    }
    return dependencies.repository.bulkVerifyStocktake({
      ...actor,
      asset_ids: parsed.value.asset_ids,
      note: parsed.value.note,
      idempotency_key: idem.key,
    });
  });
}

// ---------------------------------------------------------------------------
// 9. Asset Handover Notifications (`GET & POST /api/assets/notifications`)
// ---------------------------------------------------------------------------

export async function handleListAssetNotifications(
  request: Request,
  dependencies: AssetApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return assetError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }
  const url = parseRequestUrl(request);
  if (!url) return assetError("ASSET_INPUT_INVALID");

  const rawLimit = url.searchParams.get("limit")?.trim() ?? "";
  let limit = 30;
  if (rawLimit) {
    const n = Number(rawLimit);
    if (!Number.isInteger(n) || n < 1 || n > 100) {
      return assetError("ASSET_INPUT_INVALID");
    }
    limit = n;
  }

  return executeWithActor(dependencies, (actor) => {
    if (!dependencies.repository.listNotifications) {
      return Promise.resolve({ ok: false, code: "ASSET_UNAVAILABLE" } as const);
    }
    return dependencies.repository.listNotifications({
      ...actor,
      limit,
    });
  });
}

export async function handleMarkAssetNotificationsRead(
  request: Request,
  dependencies: AssetApiDependencies,
): Promise<Response> {
  const json = await parseMutationJson(request);
  if (!json.ok) return json.response;

  const parsed = parseAssetNotificationMarkReadBody(json.body);
  if (!parsed.ok) return assetError(parsed.code);

  return executeWithActor(dependencies, (actor) => {
    if (!dependencies.repository.markNotificationsRead) {
      return Promise.resolve({ ok: false, code: "ASSET_UNAVAILABLE" } as const);
    }
    return dependencies.repository.markNotificationsRead({
      ...actor,
      notification_id: parsed.value.notification_id,
      mark_all: parsed.value.mark_all,
    });
  });
}
