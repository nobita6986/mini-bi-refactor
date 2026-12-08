import "server-only";

import { checkSameOriginRequest } from "../ai/gateway/http-guards.mjs";
import type { DirectEntrySessionResult } from "../auth/direct-entry-session-core.ts";
import { failJson, isUuid, noStoreJson } from "../http/direct-entry-api-guard.ts";
import { parseIdempotencyKeyHeader } from "./worker-identity-contract.ts";
import {
  WORKER_IDENTITY_BATCH_COMMIT_MAX_BODY_BYTES,
  WORKER_IDENTITY_BATCH_PREVIEW_MAX_BODY_BYTES,
  classifyWorkerIdentityBatchRpcError,
  parseWorkerIdentityBatchCommitRequest,
  parseWorkerIdentityBatchPreviewRequest,
  projectWorkerIdentityBatchCommitResult,
  projectWorkerIdentityBatchPreviewResult,
} from "./worker-identity-batch-contract.ts";

export type WorkerIdentityBatchRpc = (
  name: string,
  args: Record<string, unknown>,
) => Promise<{
  data: unknown;
  error: { code?: string; message?: string; details?: string | null } | null;
}>;

export type WorkerIdentityBatchApiDependencies = {
  resolveSession(): Promise<DirectEntrySessionResult>;
  rpc?: WorkerIdentityBatchRpc;
};

function createServiceRoleRpc(): WorkerIdentityBatchRpc {
  const clientPromise = import("../supabase/server").then(({ createServiceSupabaseClient }) =>
    createServiceSupabaseClient(),
  );
  return async (name, args) => (await clientPromise).rpc(name as never, args as never);
}

function resolveRpc(rpc?: WorkerIdentityBatchRpc): WorkerIdentityBatchRpc {
  return rpc ?? createServiceRoleRpc();
}

function failBatchJson(code: string, status: number, rowIndex?: number): Response {
  return noStoreJson(
    rowIndex !== undefined ? { ok: false, code, row_index: rowIndex } : { ok: false, code },
    status,
  );
}

function checkSameOrigin(request: Request): Response | null {
  const origin = checkSameOriginRequest({
    origin: request.headers.get("origin"),
    host: request.headers.get("host"),
    secFetchSite: request.headers.get("sec-fetch-site"),
  });
  return origin.ok ? null : failJson("CSRF_REJECTED", 403);
}

function checkJsonContentType(request: Request): Response | null {
  const mediaType = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  return mediaType === "application/json" ? null : failJson("CONTENT_TYPE_INVALID", 400);
}

async function readBoundedJson(
  request: Request,
  maxBytes: number,
): Promise<{ ok: true; value: unknown } | { ok: false; response: Response }> {
  const declaredLength = request.headers.get("content-length");
  if (declaredLength !== null) {
    const trimmed = declaredLength.trim();
    if (!/^\d+$/.test(trimmed)) {
      return { ok: false, response: failJson("INVALID_JSON", 400) };
    }
    if (Number(trimmed) > maxBytes) {
      return { ok: false, response: failJson("PAYLOAD_TOO_LARGE", 400) };
    }
  }
  if (!request.body) {
    return { ok: false, response: failJson("INVALID_JSON", 400) };
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        return { ok: false, response: failJson("PAYLOAD_TOO_LARGE", 400) };
      }
      chunks.push(value);
    }
    if (size === 0) {
      return { ok: false, response: failJson("INVALID_JSON", 400) };
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false, response: failJson("INVALID_JSON", 400) };
  } finally {
    reader.releaseLock();
  }
}

async function resolveStaffActor(
  action: string,
  resolveSession: () => Promise<DirectEntrySessionResult>,
): Promise<{ ok: true; app_user_id: string } | { ok: false; response: Response }> {
  let session: DirectEntrySessionResult;
  try {
    session = await resolveSession();
  } catch {
    console.error(`[direct-entry][worker-identity-batch] ${action} session unavailable`);
    return { ok: false, response: failJson("WORKER_IDENTITY_SERVICE_UNAVAILABLE", 503) };
  }
  if (!session.actor.ok) {
    return {
      ok: false,
      response:
        session.actor.reason === "UNAUTHENTICATED"
          ? failJson("UNAUTHENTICATED", 401)
          : failJson("ACTOR_NOT_AVAILABLE", 403),
    };
  }
  const actor = session.actor.actor;
  if (
    !actor ||
    actor.enabled === false ||
    actor.partner_account !== undefined ||
    actor.worker_account !== undefined ||
    !isUuid(actor.auth_subject) ||
    !isUuid(actor.app_user_id)
  ) {
    return { ok: false, response: failJson("ACTOR_NOT_AVAILABLE", 403) };
  }
  return { ok: true, app_user_id: actor.app_user_id };
}

export async function postWorkerProfileBatchPreview(
  request: Request,
  flag: string | undefined,
  deps: WorkerIdentityBatchApiDependencies,
): Promise<Response> {
  if (flag !== "true") return failJson("NOT_FOUND", 404);
  const csrf = checkSameOrigin(request);
  if (csrf) return csrf;
  const ct = checkJsonContentType(request);
  if (ct) return ct;

  const body = await readBoundedJson(request, WORKER_IDENTITY_BATCH_PREVIEW_MAX_BODY_BYTES);
  if (!body.ok) return body.response;

  const parsed = parseWorkerIdentityBatchPreviewRequest(body.value);
  if (!parsed.ok) return failBatchJson(parsed.code, 400, parsed.row_index);

  const actor = await resolveStaffActor("batch_preview", deps.resolveSession);
  if (!actor.ok) return actor.response;

  try {
    const rpc = resolveRpc(deps.rpc);
    const { data, error } = await rpc("worker_identity_batch_preview", {
      p_actor_app_user_id: actor.app_user_id,
      p_rows: parsed.value.rows,
    });
    if (error) {
      const classified = classifyWorkerIdentityBatchRpcError(error);
      if (classified.status >= 500) {
        console.error("[direct-entry][worker-identity-batch] preview RPC error", {
          code: classified.code,
          sqlstate: error.code ?? "UNKNOWN",
        });
      }
      return failBatchJson(classified.code, classified.status, classified.row_index);
    }
    const projected = projectWorkerIdentityBatchPreviewResult(data, parsed.value.rows.length);
    if (!projected) {
      console.error("[direct-entry][worker-identity-batch] preview RPC malformed projection");
      return failJson("WORKER_IDENTITY_SERVICE_UNAVAILABLE", 503);
    }
    return noStoreJson({ ok: true, rows: projected.rows }, 200);
  } catch {
    console.error("[direct-entry][worker-identity-batch] preview RPC threw");
    return failJson("WORKER_IDENTITY_SERVICE_UNAVAILABLE", 503);
  }
}

export async function postWorkerProfileBatchCommit(
  request: Request,
  flag: string | undefined,
  deps: WorkerIdentityBatchApiDependencies,
): Promise<Response> {
  if (flag !== "true") return failJson("NOT_FOUND", 404);
  const csrf = checkSameOrigin(request);
  if (csrf) return csrf;
  const ct = checkJsonContentType(request);
  if (ct) return ct;

  const idempotencyKey = parseIdempotencyKeyHeader(request.headers.get("idempotency-key"));
  if (!idempotencyKey) return failJson("IDEMPOTENCY_KEY_INVALID", 400);

  const body = await readBoundedJson(request, WORKER_IDENTITY_BATCH_COMMIT_MAX_BODY_BYTES);
  if (!body.ok) return body.response;

  const parsed = parseWorkerIdentityBatchCommitRequest(body.value);
  if (!parsed.ok) return failBatchJson(parsed.code, 400, parsed.row_index);

  const actor = await resolveStaffActor("batch_commit", deps.resolveSession);
  if (!actor.ok) return actor.response;

  try {
    const rpc = resolveRpc(deps.rpc);
    const { data, error } = await rpc("worker_identity_batch_commit", {
      p_actor_app_user_id: actor.app_user_id,
      p_idempotency_key: idempotencyKey,
      p_submission_state: parsed.value.submission_state,
      p_rows: parsed.value.rows,
    });
    if (error) {
      const classified = classifyWorkerIdentityBatchRpcError(error);
      if (classified.status >= 500) {
        console.error("[direct-entry][worker-identity-batch] commit RPC error", {
          code: classified.code,
          sqlstate: error.code ?? "UNKNOWN",
        });
      }
      return failBatchJson(classified.code, classified.status, classified.row_index);
    }
    const projected = projectWorkerIdentityBatchCommitResult(data, parsed.value.rows.length);
    if (!projected) {
      console.error("[direct-entry][worker-identity-batch] commit RPC malformed projection");
      return failJson("WORKER_IDENTITY_SERVICE_UNAVAILABLE", 503);
    }
    const status = projected.replayed ? 200 : 201;
    return noStoreJson({ ok: true, ...projected }, status);
  } catch {
    console.error("[direct-entry][worker-identity-batch] commit RPC threw");
    return failJson("WORKER_IDENTITY_SERVICE_UNAVAILABLE", 503);
  }
}
