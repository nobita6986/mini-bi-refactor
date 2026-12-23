import "server-only";

import { createHash, timingSafeEqual } from "node:crypto";
import { failJson, noStoreJson } from "../http/direct-entry-api-guard.ts";
import { createServiceSupabaseClient } from "../supabase/server.ts";
import {
  N8N_CRM_INGEST_MAX_BODY_BYTES,
  isValidN8nCrmIngestApiKey,
  parseN8nCrmIdempotencyKey,
  parseN8nCrmLeadPayload,
  projectN8nCrmLeadIngestResult,
} from "./n8n-ingest-contract.ts";

export type N8nCrmIngestRpcError = {
  code?: string | null;
  message?: string | null;
};

export type N8nCrmIngestRpc = (
  functionName: string,
  params: Record<string, unknown>,
) => Promise<{
  data: unknown;
  error: N8nCrmIngestRpcError | null;
}>;

export type N8nCrmIngestDependencies = {
  env?: NodeJS.ProcessEnv;
  rpc?: N8nCrmIngestRpc;
};

function defaultServiceRoleRpc(): N8nCrmIngestRpc {
  return async (functionName, params) => {
    const client = createServiceSupabaseClient();
    const { data, error } = await client.rpc(functionName, params);
    return {
      data,
      error: error ? { code: error.code, message: error.message } : null,
    };
  };
}

// Hash both values to fixed 32-byte digests so timingSafeEqual leaks neither key content nor length.
function constantTimeTokenEqual(provided: string, expected: string): boolean {
  const providedDigest = createHash("sha256").update(provided, "utf8").digest();
  const expectedDigest = createHash("sha256").update(expected, "utf8").digest();
  return timingSafeEqual(providedDigest, expectedDigest);
}

function extractBearerToken(request: Pick<Request, "headers">): string | null {
  const authHeader = request.headers.get("authorization");
  if (!authHeader) return null;
  const match = /^Bearer ([\x21-\x7E]+)$/i.exec(authHeader.trim());
  return match ? match[1] : null;
}

async function readBoundedJsonBody(
  request: Request,
): Promise<{ ok: true; value: unknown } | { ok: false; response: Response }> {
  const contentType = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
  if (contentType !== "application/json") {
    return { ok: false, response: failJson("CONTENT_TYPE_INVALID", 415) };
  }

  const declaredLength = request.headers.get("content-length");
  if (declaredLength !== null) {
    const trimmed = declaredLength.trim();
    if (!/^\d+$/.test(trimmed)) {
      return { ok: false, response: failJson("INVALID_JSON", 400) };
    }
    const parsedLength = Number(trimmed);
    if (!Number.isSafeInteger(parsedLength) || parsedLength < 0) {
      return { ok: false, response: failJson("INVALID_JSON", 400) };
    }
    if (parsedLength > N8N_CRM_INGEST_MAX_BODY_BYTES) {
      return { ok: false, response: failJson("BODY_TOO_LARGE", 413) };
    }
  }

  if (!request.body) {
    return { ok: false, response: failJson("INVALID_JSON", 400) };
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > N8N_CRM_INGEST_MAX_BODY_BYTES) {
        await reader.cancel();
        return { ok: false, response: failJson("BODY_TOO_LARGE", 413) };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, response: failJson("INVALID_JSON", 400) };
  } finally {
    reader.releaseLock();
  }

  if (totalBytes === 0) {
    return { ok: false, response: failJson("INVALID_JSON", 400) };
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
    return { ok: false, response: failJson("INVALID_JSON", 400) };
  }
}

function classifyRpcError(error: N8nCrmIngestRpcError): { status: number; code: string } {
  const sqlstate = typeof error.code === "string" ? error.code.trim() : "";
  const message = typeof error.message === "string" ? error.message.trim() : "";

  if (sqlstate === "PT409" || message.includes("IDEMPOTENCY_CONFLICT")) {
    return { status: 409, code: "IDEMPOTENCY_CONFLICT" };
  }
  if (sqlstate === "PT400") {
    return {
      status: 400,
      code: message === "IDEMPOTENCY_KEY_INVALID" ? "IDEMPOTENCY_KEY_INVALID" : "CRM_VALIDATION_ERROR",
    };
  }
  return { status: 500, code: "CRM_INGEST_UNAVAILABLE" };
}

export async function postN8nCrmLeadIngest(
  request: Request,
  dependencies: N8nCrmIngestDependencies = {},
): Promise<Response> {
  const env = dependencies.env ?? process.env;
  if (env.N8N_CRM_INGEST_ENABLED !== "true") {
    return failJson("NOT_FOUND", 404);
  }

  const expectedKey = env.N8N_CRM_INGEST_API_KEY;
  if (!isValidN8nCrmIngestApiKey(expectedKey)) {
    return failJson("SERVICE_UNAVAILABLE", 503);
  }

  const providedToken = extractBearerToken(request);
  if (!providedToken || !constantTimeTokenEqual(providedToken, expectedKey)) {
    return failJson("UNAUTHORIZED", 401);
  }

  const idempotencyKey = parseN8nCrmIdempotencyKey(request.headers.get("idempotency-key"));
  if (!idempotencyKey) {
    return failJson("IDEMPOTENCY_KEY_INVALID", 400);
  }

  const rawBody = await readBoundedJsonBody(request);
  if (!rawBody.ok) {
    return rawBody.response;
  }

  const parsedPayload = parseN8nCrmLeadPayload(rawBody.value);
  if (!parsedPayload.ok) {
    return failJson(parsedPayload.code, 400);
  }

  const rpc = dependencies.rpc ?? defaultServiceRoleRpc();
  try {
    const ingestMeta: Record<string, unknown> = {};
    const metaFields: ReadonlyArray<
      readonly [keyof typeof parsedPayload.value, string]
    > = [
      ["desired_brief_id", "desired_brief_id"],
      ["facebook_page_id", "facebook_page_id"],
      ["facebook_page_name", "facebook_page_name"],
      ["entry_type", "entry_type"],
      ["psid", "psid"],
      ["form_id", "form_id"],
      ["ad_id", "ad_id"],
      ["ad_name", "ad_name"],
      ["adset_id", "adset_id"],
      ["adset_name", "adset_name"],
      ["fb_campaign_id", "fb_campaign_id"],
      ["fb_campaign_name", "fb_campaign_name"],
      ["metadata_confidence", "metadata_confidence"],
      ["occurred_at", "occurred_at"],
    ];
    for (const [srcKey, dstKey] of metaFields) {
      const val = parsedPayload.value[srcKey];
      if (val !== null && val !== undefined) {
        ingestMeta[dstKey] = val;
      }
    }
    const effectiveRawContext =
      Object.keys(ingestMeta).length > 0
        ? { ...parsedPayload.value.raw_context, _bi_ingest_meta: ingestMeta }
        : parsedPayload.value.raw_context;

    const rpcResult = await rpc("crm_ingest_external_lead_v1", {
      p_idempotency_key: idempotencyKey,
      p_source_channel: parsedPayload.value.source_channel,
      p_full_name: parsedPayload.value.full_name,
      p_phone: parsedPayload.value.phone,
      p_campaign_code: parsedPayload.value.campaign_code,
      p_desired_project_id: parsedPayload.value.desired_project_id,
      p_desired_industrial_park_id: parsedPayload.value.desired_industrial_park_id,
      p_desired_province_id: parsedPayload.value.desired_province_id,
      p_area_text: parsedPayload.value.area_text,
      p_demand_note: parsedPayload.value.demand_note,
      p_birth_year: parsedPayload.value.birth_year,
      p_gender: parsedPayload.value.gender,
      p_external_ref: parsedPayload.value.external_ref,
      p_raw_context: effectiveRawContext,
    });

    if (rpcResult.error) {
      const classified = classifyRpcError(rpcResult.error);
      if (classified.status === 500) {
        const sqlstate =
          typeof rpcResult.error.code === "string" && rpcResult.error.code.trim().length > 0
            ? rpcResult.error.code.trim()
            : "UNKNOWN";
        console.error("[crm][n8n-ingest] RPC failed", { sqlstate });
      }
      return failJson(classified.code, classified.status);
    }

    const projected = projectN8nCrmLeadIngestResult(rpcResult.data);
    if (!projected) {
      console.error("[crm][n8n-ingest] invalid RPC response shape");
      return failJson("CRM_INGEST_UNAVAILABLE", 500);
    }

    return noStoreJson({ ok: true, data: projected }, 200);
  } catch {
    console.error("[crm][n8n-ingest] RPC unavailable");
    return failJson("CRM_INGEST_UNAVAILABLE", 500);
  }
}
