import "server-only";

import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { verifyCronSecret } from "../auth/cron-auth.ts";
import { noStoreJson } from "../http/direct-entry-api-guard.ts";
import { scrubPushPreview } from "../push/push-contract.ts";
import { createPushRepository, type PushRepository } from "../push/push-repository.ts";
import {
  dispatchGenericPushMessages,
  resolvePushServerHost,
  type DispatchGenericPushDependencies,
  type GenericAndroidPushMessage,
  type GenericIosPushMessage,
} from "../push/push-sender.ts";
import {
  N8N_IDEMPOTENCY_KEY_PATTERN,
  N8N_INTEGRATION_MAX_BODY_BYTES,
  approvalErrorMessage,
  approvalHttpStatusForError,
  isApprovalUuid,
  parseN8nMatchSuggestionBody,
  parseN8nPrecheckResultBody,
  type ApprovalAiOutboxKind,
  type ApprovalAiOutboxRecord,
  type ApprovalAiOutboxStatus,
  type ApprovalSlaEscalationScanResult,
} from "./contract.ts";
import type { ApprovalActorRef, ApprovalRepository } from "./repository.ts";

export const N8N_OUTBOUND_TIMEOUT_MS = 60_000;
export const N8N_CALLBACK_MAX_SKEW_SECONDS = 300;

const CCCD_12_DIGIT_PATTERN = /(?<![0-9a-fA-F-])\d{12}(?![0-9a-fA-F-])/g;
const VN_PHONE_PATTERN = /(?<![0-9a-zA-Z])(?:\+?84|0)(?:3|5|7|8|9)\d{8}(?![0-9])/g;
const DATA_IMAGE_URL_PATTERN = /^data:image\/[a-z0-9.+-]+;base64,/i;
const STORAGE_URL_PATTERN =
  /^https?:\/\/[^\s]*(?:\.r2\.cloudflarestorage\.com|supabase\.co\/storage\/v1\/object\/sign)/i;
const FORBIDDEN_PII_KEY_PATTERN =
  /^(?:bank_account(?:_number|_no)?|bank_name|national_id(?:_hash|_last4)?|cccd(?:_number|_hash|_front|_back|_front_key|_back_key)?|extracted_cccd(?:_hash|_last4)?|phone(?:_number)?|mobile(?:_number)?|portrait(?:_url|_key)?|cccd_front(?:_url|_key)?|cccd_back(?:_url|_key)?|storage_key|r2_object_key|signed_url|avatar_url|photo_url|image_base64|file_base64)$/i;

export class ZeroPiiViolationError extends Error {
  readonly code = "ZERO_PII_VIOLATION";
  readonly reason: string;

  constructor(reason: string) {
    super(`Zero-PII policy violation: ${reason}`);
    this.name = "ZeroPiiViolationError";
    this.reason = reason;
  }
}

export type N8nOutboxDependencies = {
  repository: Pick<
    ApprovalRepository,
    | "enqueueAiOutbox"
    | "updateAiOutboxStatus"
    | "recordAiPrecheckResult"
    | "recordWorkdayAiMatchSuggestion"
    | "scanSlaEscalations"
    | "resolvePushTargets"
  >;
  pushRepository?: Pick<PushRepository, "deactivatePushTokens">;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  apnsTransport?: DispatchGenericPushDependencies["apnsTransport"];
  nowMs?: () => number;
  timeoutMs?: number;
};

export type OutboundDispatchResult = {
  dispatched: boolean;
  status: ApprovalAiOutboxStatus | "SKIPPED_UNCONFIGURED" | "PII_BLOCKED";
  outbox_id: string;
  http_status?: number;
  error?: string;
};

function sanitizeStringZeroPii(raw: string): string {
  const trimmed = raw.trim();
  if (DATA_IMAGE_URL_PATTERN.test(trimmed)) {
    return "[REDACTED_IMAGE]";
  }
  if (STORAGE_URL_PATTERN.test(trimmed)) {
    return "[REDACTED_STORAGE_URL]";
  }
  return raw
    .replace(CCCD_12_DIGIT_PATTERN, "[REDACTED_CCCD]")
    .replace(VN_PHONE_PATTERN, "[REDACTED_PHONE]");
}

function sanitizeValueZeroPii(value: unknown, depth: number): unknown {
  if (depth > 16) return null;
  if (value === null || value === undefined) return value;
  if (typeof value === "string") {
    return sanitizeStringZeroPii(value);
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeValueZeroPii(item, depth + 1));
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, entryVal] of Object.entries(value as Record<string, unknown>)) {
      if (FORBIDDEN_PII_KEY_PATTERN.test(key)) {
        continue;
      }
      out[key] = sanitizeValueZeroPii(entryVal, depth + 1);
    }
    return out;
  }
  return null;
}

export function sanitizeOutboxPayloadZeroPii<T extends Record<string, unknown>>(
  payload: T,
): Record<string, unknown> {
  const sanitized = sanitizeValueZeroPii(payload, 0);
  if (!sanitized || typeof sanitized !== "object" || Array.isArray(sanitized)) {
    return {};
  }
  return sanitized as Record<string, unknown>;
}

function scanValueForPiiViolation(value: unknown, path: string, depth: number): void {
  if (depth > 16) {
    throw new ZeroPiiViolationError(`nesting limit exceeded at ${path}`);
  }
  if (value === null || value === undefined) return;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (DATA_IMAGE_URL_PATTERN.test(trimmed)) {
      throw new ZeroPiiViolationError(`image base64 payload detected at ${path}`);
    }
    if (STORAGE_URL_PATTERN.test(trimmed)) {
      throw new ZeroPiiViolationError(`storage URL detected at ${path}`);
    }
    CCCD_12_DIGIT_PATTERN.lastIndex = 0;
    if (CCCD_12_DIGIT_PATTERN.test(value)) {
      throw new ZeroPiiViolationError(`12-digit CCCD pattern detected at ${path}`);
    }
    VN_PHONE_PATTERN.lastIndex = 0;
    if (VN_PHONE_PATTERN.test(value)) {
      throw new ZeroPiiViolationError(`VN phone pattern detected at ${path}`);
    }
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      scanValueForPiiViolation(value[i], `${path}[${i}]`, depth + 1);
    }
    return;
  }
  if (typeof value === "object") {
    for (const [key, entryVal] of Object.entries(value as Record<string, unknown>)) {
      const nextPath = `${path}.${key}`;
      if (FORBIDDEN_PII_KEY_PATTERN.test(key) && entryVal !== null && entryVal !== undefined) {
        throw new ZeroPiiViolationError(`forbidden PII key "${key}" at ${nextPath}`);
      }
      scanValueForPiiViolation(entryVal, nextPath, depth + 1);
    }
  }
}

export function assertNoPiiInOutboxPayload(payload: Record<string, unknown>): void {
  scanValueForPiiViolation(payload, "payload", 0);
}

function computeHmacSha256Hex(secret: string, timestamp: string, rawBody: string): string {
  return createHmac("sha256", secret).update(`${timestamp}.${rawBody}`, "utf8").digest("hex");
}

function constantTimeStringEqual(a: string, b: string): boolean {
  const digestA = createHash("sha256").update(a, "utf8").digest();
  const digestB = createHash("sha256").update(b, "utf8").digest();
  return timingSafeEqual(digestA, digestB);
}

function resolveWebhookUrl(
  kind: ApprovalAiOutboxKind,
  env: NodeJS.ProcessEnv,
): string | null {
  const raw =
    kind === "AI_PRECHECK"
      ? env.HRP_N8N_APPROVAL_PRECHECK_WEBHOOK_URL
      : env.HRP_N8N_WORKDAY_MATCH_WEBHOOK_URL;
  const trimmed = raw?.trim() ?? "";
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

function normalizeOutboundEnvelope(outbox: ApprovalAiOutboxRecord): Record<string, unknown> {
  const sanitizedContext = sanitizeOutboxPayloadZeroPii(outbox.payload_json);
  const envelope: Record<string, unknown> = {
    outbox_id: outbox.outbox_id,
    outbox_kind: outbox.outbox_kind,
    request_id: outbox.request_id,
    task_id: outbox.task_id,
    row_id: outbox.row_id,
    idempotency_key: outbox.idempotency_key,
    payload: sanitizedContext,
  };
  assertNoPiiInOutboxPayload(envelope);
  return envelope;
}

async function safeUpdateOutbox(
  deps: Pick<N8nOutboxDependencies, "repository">,
  input: {
    outbox_id: string;
    status: ApprovalAiOutboxStatus;
    response_json?: Record<string, unknown> | null;
    last_error?: string | null;
  },
): Promise<ApprovalAiOutboxRecord | null> {
  try {
    const res = await deps.repository.updateAiOutboxStatus(input);
    return res.ok ? res.data : null;
  } catch {
    return null;
  }
}

export async function dispatchOutboxItem(
  outbox: ApprovalAiOutboxRecord,
  dependencies: N8nOutboxDependencies,
): Promise<OutboundDispatchResult> {
  const env = dependencies.env ?? process.env;
  const webhookUrl = resolveWebhookUrl(outbox.outbox_kind, env);
  const hmacSecret = env.HRP_N8N_WEBHOOK_HMAC_SECRET?.trim() ?? "";
  if (!webhookUrl || !hmacSecret) {
    return {
      dispatched: false,
      status: "SKIPPED_UNCONFIGURED",
      outbox_id: outbox.outbox_id,
    };
  }

  let bodyText: string;
  try {
    const envelope = normalizeOutboundEnvelope(outbox);
    bodyText = JSON.stringify(envelope);
    assertNoPiiInOutboxPayload(JSON.parse(bodyText) as Record<string, unknown>);
  } catch (err) {
    const reason = err instanceof Error ? err.message : "ZERO_PII_VIOLATION";
    await safeUpdateOutbox(dependencies, {
      outbox_id: outbox.outbox_id,
      status: "FAILED",
      last_error: `PII_BLOCKED:${reason}`.slice(0, 500),
    });
    return {
      dispatched: false,
      status: "PII_BLOCKED",
      outbox_id: outbox.outbox_id,
      error: reason,
    };
  }

  const nowMs = dependencies.nowMs ?? (() => Date.now());
  const timestamp = String(Math.floor(nowMs() / 1000));
  const signature = `sha256=${computeHmacSha256Hex(hmacSecret, timestamp, bodyText)}`;
  const timeoutMs =
    typeof dependencies.timeoutMs === "number" && dependencies.timeoutMs > 0
      ? dependencies.timeoutMs
      : N8N_OUTBOUND_TIMEOUT_MS;
  const fetchImpl = dependencies.fetchImpl ?? fetch;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetchImpl(webhookUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-hrp-timestamp": timestamp,
        "x-hrp-signature": signature,
        "x-idempotency-key": outbox.idempotency_key,
      },
      body: bodyText,
      signal: controller.signal,
    });

    if (response.ok) {
      await safeUpdateOutbox(dependencies, {
        outbox_id: outbox.outbox_id,
        status: "DISPATCHED",
        response_json: { http_status: response.status },
      });
      return {
        dispatched: true,
        status: "DISPATCHED",
        outbox_id: outbox.outbox_id,
        http_status: response.status,
      };
    }

    const errMsg = `HTTP_${response.status}`;
    await safeUpdateOutbox(dependencies, {
      outbox_id: outbox.outbox_id,
      status: "FAILED",
      response_json: { http_status: response.status },
      last_error: errMsg,
    });
    return {
      dispatched: false,
      status: "FAILED",
      outbox_id: outbox.outbox_id,
      http_status: response.status,
      error: errMsg,
    };
  } catch (err) {
    const timedOut =
      err instanceof Error &&
      (err.name === "AbortError" || err.message.toLowerCase().includes("abort"));
    const status: ApprovalAiOutboxStatus = timedOut ? "TIMED_OUT" : "FAILED";
    const errText = timedOut
      ? `OUTBOUND_TIMEOUT_${timeoutMs}MS`
      : err instanceof Error
        ? err.message.slice(0, 300)
        : "OUTBOUND_NETWORK_ERROR";
    await safeUpdateOutbox(dependencies, {
      outbox_id: outbox.outbox_id,
      status,
      last_error: errText,
    });
    return {
      dispatched: false,
      status,
      outbox_id: outbox.outbox_id,
      error: errText,
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function triggerApprovalPrecheckOutbox(
  input: ApprovalActorRef & {
    request_id: string;
    task_id?: string | null;
    idempotency_key?: string | null;
  },
  dependencies: N8nOutboxDependencies,
): Promise<
  | {
      ok: true;
      data: {
        outbox: ApprovalAiOutboxRecord;
        replayed: boolean;
        dispatch: OutboundDispatchResult;
      };
    }
  | { ok: false; code: "APPROVAL_FORBIDDEN" | "APPROVAL_NOT_FOUND" | "APPROVAL_INPUT_INVALID" | "IDEMPOTENCY_CONFLICT" | "APPROVAL_UNAVAILABLE" }
> {
  const enq = await dependencies.repository.enqueueAiOutbox({
    auth_subject: input.auth_subject,
    app_user_id: input.app_user_id,
    outbox_kind: "AI_PRECHECK",
    request_id: input.request_id,
    task_id: input.task_id ?? null,
    idempotency_key: input.idempotency_key ?? null,
  });
  if (!enq.ok) {
    const code =
      enq.code === "APPROVAL_FORBIDDEN" ||
      enq.code === "APPROVAL_NOT_FOUND" ||
      enq.code === "APPROVAL_INPUT_INVALID" ||
      enq.code === "IDEMPOTENCY_CONFLICT"
        ? enq.code
        : "APPROVAL_UNAVAILABLE";
    return { ok: false, code };
  }

  const dispatch = await dispatchOutboxItem(enq.data.outbox, dependencies);
  return {
    ok: true,
    data: {
      outbox: enq.data.outbox,
      replayed: enq.data.replayed,
      dispatch,
    },
  };
}

export async function triggerWorkdayAiMatchOutbox(
  input: ApprovalActorRef & {
    row_id: string;
    idempotency_key?: string | null;
  },
  dependencies: N8nOutboxDependencies,
): Promise<
  | {
      ok: true;
      data: {
        outbox: ApprovalAiOutboxRecord;
        replayed: boolean;
        dispatch: OutboundDispatchResult;
      };
    }
  | { ok: false; code: "APPROVAL_FORBIDDEN" | "APPROVAL_NOT_FOUND" | "APPROVAL_INPUT_INVALID" | "IDEMPOTENCY_CONFLICT" | "APPROVAL_UNAVAILABLE" }
> {
  const enq = await dependencies.repository.enqueueAiOutbox({
    auth_subject: input.auth_subject,
    app_user_id: input.app_user_id,
    outbox_kind: "AI_MATCH_RESOLVER",
    row_id: input.row_id,
    idempotency_key: input.idempotency_key ?? null,
  });
  if (!enq.ok) {
    const code =
      enq.code === "APPROVAL_FORBIDDEN" ||
      enq.code === "APPROVAL_NOT_FOUND" ||
      enq.code === "APPROVAL_INPUT_INVALID" ||
      enq.code === "IDEMPOTENCY_CONFLICT"
        ? enq.code
        : "APPROVAL_UNAVAILABLE";
    return { ok: false, code };
  }

  const dispatch = await dispatchOutboxItem(enq.data.outbox, dependencies);
  return {
    ok: true,
    data: {
      outbox: enq.data.outbox,
      replayed: enq.data.replayed,
      dispatch,
    },
  };
}

// ---------------------------------------------------------------------------
// Inbound hrp-n8n Callback Guards & Handlers
// ---------------------------------------------------------------------------

function integrationError(code: string, message: string, status: number): Response {
  return noStoreJson({ ok: false, code, message }, status);
}

function extractBearerToken(request: Pick<Request, "headers">): string | null {
  const authHeader = request.headers.get("authorization");
  if (!authHeader) return null;
  const match = /^Bearer\s+([\x21-\x7E]+)$/i.exec(authHeader.trim());
  return match ? match[1] : null;
}

async function readBoundedRawJsonBody(
  request: Request,
): Promise<{ ok: true; rawText: string; parsed: unknown } | { ok: false; response: Response }> {
  const contentType = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
  if (contentType !== "application/json") {
    return {
      ok: false,
      response: integrationError("CONTENT_TYPE_INVALID", "Content-Type phải là application/json.", 415),
    };
  }

  const declaredLength = request.headers.get("content-length");
  if (declaredLength !== null) {
    const trimmed = declaredLength.trim();
    if (!/^\d+$/.test(trimmed)) {
      return {
        ok: false,
        response: integrationError("INVALID_JSON", "Content-Length không hợp lệ.", 400),
      };
    }
    const parsedLength = Number(trimmed);
    if (!Number.isSafeInteger(parsedLength) || parsedLength < 0) {
      return {
        ok: false,
        response: integrationError("INVALID_JSON", "Content-Length không hợp lệ.", 400),
      };
    }
    if (parsedLength > N8N_INTEGRATION_MAX_BODY_BYTES) {
      return {
        ok: false,
        response: integrationError("BODY_TOO_LARGE", "Kích thước payload vượt quá 64KB.", 413),
      };
    }
  }

  if (!request.body) {
    return {
      ok: false,
      response: integrationError("INVALID_JSON", "Thiếu nội dung JSON.", 400),
    };
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > N8N_INTEGRATION_MAX_BODY_BYTES) {
        await reader.cancel();
        return {
          ok: false,
          response: integrationError("BODY_TOO_LARGE", "Kích thước payload vượt quá 64KB.", 413),
        };
      }
      chunks.push(value);
    }
  } catch {
    return {
      ok: false,
      response: integrationError("INVALID_JSON", "Không đọc được nội dung JSON.", 400),
    };
  } finally {
    reader.releaseLock();
  }

  if (totalBytes === 0) {
    return {
      ok: false,
      response: integrationError("INVALID_JSON", "Payload JSON trống.", 400),
    };
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }

  let rawText: string;
  try {
    rawText = new TextDecoder("utf-8", { fatal: true }).decode(combined);
  } catch {
    return {
      ok: false,
      response: integrationError("INVALID_JSON", "Mã hóa UTF-8 không hợp lệ.", 400),
    };
  }

  try {
    const parsed = JSON.parse(rawText) as unknown;
    return { ok: true, rawText, parsed };
  } catch {
    return {
      ok: false,
      response: integrationError("INVALID_JSON", "Nội dung không phải JSON hợp lệ.", 400),
    };
  }
}

export async function verifyN8nCallbackRequest(
  request: Request,
  dependencies: { env?: NodeJS.ProcessEnv; nowMs?: () => number } = {},
): Promise<
  | { ok: true; idempotencyKey: string; parsedBody: unknown; rawText: string }
  | { ok: false; response: Response }
> {
  const env = dependencies.env ?? process.env;
  const expectedBearer = env.HRP_N8N_CALLBACK_BEARER_TOKEN?.trim() ?? "";
  const hmacSecret = env.HRP_N8N_WEBHOOK_HMAC_SECRET?.trim() ?? "";

  if (!expectedBearer || !hmacSecret) {
    return {
      ok: false,
      response: integrationError(
        "SERVICE_UNAVAILABLE",
        "Tích hợp n8n callback chưa được cấu hình.",
        503,
      ),
    };
  }

  const providedBearer = extractBearerToken(request);
  if (!providedBearer || !constantTimeStringEqual(providedBearer, expectedBearer)) {
    return {
      ok: false,
      response: integrationError("UNAUTHORIZED", "Bearer token không hợp lệ.", 401),
    };
  }

  const rawIdem =
    request.headers.get("idempotency-key")?.trim() ||
    request.headers.get("x-idempotency-key")?.trim() ||
    "";
  if (!rawIdem || !N8N_IDEMPOTENCY_KEY_PATTERN.test(rawIdem)) {
    return {
      ok: false,
      response: integrationError("IDEMPOTENCY_KEY_INVALID", "Thiếu hoặc sai định dạng Idempotency-Key.", 400),
    };
  }

  const rawTimestamp = request.headers.get("x-hrp-timestamp")?.trim() ?? "";
  if (!/^\d{10,13}$/.test(rawTimestamp)) {
    return {
      ok: false,
      response: integrationError("SIGNATURE_INVALID", "Header x-hrp-timestamp không hợp lệ.", 403),
    };
  }
  const numericTs = Number(rawTimestamp);
  const tsSeconds = rawTimestamp.length >= 13 ? Math.floor(numericTs / 1000) : numericTs;
  const nowSeconds = Math.floor((dependencies.nowMs ? dependencies.nowMs() : Date.now()) / 1000);
  if (!Number.isFinite(tsSeconds) || Math.abs(nowSeconds - tsSeconds) > N8N_CALLBACK_MAX_SKEW_SECONDS) {
    return {
      ok: false,
      response: integrationError("TIMESTAMP_EXPIRED", "Timestamp vượt quá ngưỡng ±300 giây.", 403),
    };
  }

  const rawSigHeader = request.headers.get("x-hrp-signature")?.trim() ?? "";
  const sigMatch = /^(?:sha256=)?([0-9a-f]{64})$/i.exec(rawSigHeader);
  if (!sigMatch) {
    return {
      ok: false,
      response: integrationError("SIGNATURE_INVALID", "Header x-hrp-signature thiếu hoặc sai định dạng.", 403),
    };
  }

  const bodyRes = await readBoundedRawJsonBody(request);
  if (!bodyRes.ok) {
    return bodyRes;
  }

  const expectedHex = computeHmacSha256Hex(hmacSecret, rawTimestamp, bodyRes.rawText);
  if (!constantTimeStringEqual(sigMatch[1].toLowerCase(), expectedHex.toLowerCase())) {
    return {
      ok: false,
      response: integrationError("SIGNATURE_INVALID", "Chữ ký HMAC-SHA256 không khớp.", 403),
    };
  }

  return {
    ok: true,
    idempotencyKey: rawIdem,
    parsedBody: bodyRes.parsed,
    rawText: bodyRes.rawText,
  };
}

export async function handleN8nPrecheckCallback(
  request: Request,
  taskId: string,
  dependencies: N8nOutboxDependencies,
): Promise<Response> {
  if (!isApprovalUuid(taskId)) {
    return integrationError(
      "APPROVAL_INPUT_INVALID",
      approvalErrorMessage("APPROVAL_INPUT_INVALID"),
      400,
    );
  }

  const verified = await verifyN8nCallbackRequest(request, dependencies);
  if (!verified.ok) return verified.response;

  const parsed = parseN8nPrecheckResultBody(verified.parsedBody);
  if (!parsed.ok) {
    return integrationError(
      parsed.code,
      approvalErrorMessage(parsed.code),
      approvalHttpStatusForError(parsed.code),
    );
  }

  const outcome = await dependencies.repository.recordAiPrecheckResult({
    task_id: taskId.toLowerCase(),
    idempotency_key: verified.idempotencyKey,
    ...parsed.value,
  });
  if (!outcome.ok) {
    return integrationError(
      outcome.code,
      approvalErrorMessage(outcome.code),
      approvalHttpStatusForError(outcome.code),
    );
  }

  return noStoreJson({ ok: true, data: outcome.data }, 200);
}

export async function handleN8nWorkdayMatchSuggestionCallback(
  request: Request,
  rowId: string,
  dependencies: N8nOutboxDependencies,
): Promise<Response> {
  if (!isApprovalUuid(rowId)) {
    return integrationError(
      "APPROVAL_INPUT_INVALID",
      approvalErrorMessage("APPROVAL_INPUT_INVALID"),
      400,
    );
  }

  const verified = await verifyN8nCallbackRequest(request, dependencies);
  if (!verified.ok) return verified.response;

  const parsed = parseN8nMatchSuggestionBody(verified.parsedBody);
  if (!parsed.ok) {
    return integrationError(
      parsed.code,
      approvalErrorMessage(parsed.code),
      approvalHttpStatusForError(parsed.code),
    );
  }

  const outcome = await dependencies.repository.recordWorkdayAiMatchSuggestion({
    row_id: rowId.toLowerCase(),
    idempotency_key: verified.idempotencyKey,
    ...parsed.value,
  });
  if (!outcome.ok) {
    return integrationError(
      outcome.code,
      approvalErrorMessage(outcome.code),
      approvalHttpStatusForError(outcome.code),
    );
  }

  return noStoreJson({ ok: true, data: outcome.data }, 200);
}

// ---------------------------------------------------------------------------
// Phase 5 SLA Escalation Cron (Push Mobile + 0-PII Telegram Fail-Open)
// ---------------------------------------------------------------------------

async function dispatchSlaPushFailOpen(
  scan: ApprovalSlaEscalationScanResult,
  dependencies: N8nOutboxDependencies,
): Promise<{ attempted: number; sent: number; failed: number; deactivated: number }> {
  const empty = { attempted: 0, sent: 0, failed: 0, deactivated: 0 };
  if (scan.tasks.length === 0) return empty;
  const env = dependencies.env ?? process.env;
  if ((env.PUSH_NOTIFICATIONS_ENABLED ?? "").trim() !== "true") {
    return empty;
  }

  try {
    const assigneeIds = Array.from(
      new Set(scan.tasks.flatMap((t) => t.assignee_app_user_ids).filter(Boolean)),
    );
    if (assigneeIds.length === 0) return empty;

    const targetsRes = await dependencies.repository.resolvePushTargets(assigneeIds);
    if (!targetsRes.ok || targetsRes.data.length === 0) {
      return empty;
    }

    const targetsByUser = new Map<string, typeof targetsRes.data>();
    for (const target of targetsRes.data) {
      const list = targetsByUser.get(target.app_user_id) ?? [];
      list.push(target);
      targetsByUser.set(target.app_user_id, list);
    }

    const serverHost = resolvePushServerHost(env);
    const androidMessages: GenericAndroidPushMessage[] = [];
    const iosMessages: GenericIosPushMessage[] = [];

    for (const task of scan.tasks) {
      const safeTitle = scrubPushPreview(task.title, 100) || "Phiếu quá hạn xử lý SLA";
      for (const uid of task.assignee_app_user_ids) {
        const userTargets = targetsByUser.get(uid) ?? [];
        for (const target of userTargets) {
          if (target.platform === "android_fcm") {
            androidMessages.push({
              token: target.push_token,
              data: {
                event_type: "approval_sla_escalated",
                request_id: task.request_id,
                request_code: task.request_code,
                title: safeTitle,
                due_at: task.due_at,
                deep_link_path: "/approvals?tab=ACTION_REQUIRED",
                server_host: serverHost,
              },
            });
          } else {
            iosMessages.push({
              token: target.push_token,
              apnsEnvironment: target.apns_environment,
              body: {
                aps: {
                  alert: {
                    title: `Quá hạn SLA ${task.request_code}`,
                    body: safeTitle,
                  },
                  sound: "default",
                  "thread-id": task.request_id,
                },
                event_type: "approval_sla_escalated",
                request_id: task.request_id,
                request_code: task.request_code,
                deep_link_path: "/approvals?tab=ACTION_REQUIRED",
                server_host: serverHost,
              },
            });
          }
        }
      }
    }

    if (androidMessages.length === 0 && iosMessages.length === 0) return empty;

    const pushRepo = dependencies.pushRepository ?? createPushRepository();
    const res = await dispatchGenericPushMessages(
      { androidMessages, iosMessages },
      {
        env,
        fetchImpl: dependencies.fetchImpl,
        apnsTransport: dependencies.apnsTransport,
        now: dependencies.nowMs,
        deactivateTokens: (tokens) => pushRepo.deactivatePushTokens(tokens),
      },
    );
    return {
      attempted: res.attempted,
      sent: res.sent,
      failed: res.failed,
      deactivated: res.deactivated,
    };
  } catch {
    return empty;
  }
}

async function dispatchSlaTelegramWebhookFailOpen(
  scan: ApprovalSlaEscalationScanResult,
  dependencies: N8nOutboxDependencies,
): Promise<boolean> {
  if (scan.tasks.length === 0) return false;
  const env = dependencies.env ?? process.env;
  const rawUrl = env.HRP_N8N_SLA_TELEGRAM_WEBHOOK_URL?.trim() ?? "";
  if (!rawUrl) return false;

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(rawUrl);
    if (parsedUrl.protocol !== "https:" && parsedUrl.protocol !== "http:") {
      return false;
    }
  } catch {
    return false;
  }

  const sanitizedTasks = scan.tasks.map((task) => ({
    task_id: task.task_id,
    request_id: task.request_id,
    request_code: task.request_code,
    title: scrubPushPreview(sanitizeStringZeroPii(task.title), 100),
    source_module: task.source_module,
    due_at: task.due_at,
  }));
  const payload = sanitizeOutboxPayloadZeroPii({
    event_type: "APPROVAL_SLA_ESCALATED",
    escalated_count: scan.escalated_count,
    tasks: sanitizedTasks,
  });

  try {
    assertNoPiiInOutboxPayload(payload);
    const bodyText = JSON.stringify(payload);
    const nowMs = dependencies.nowMs ? dependencies.nowMs() : Date.now();
    const timestamp = String(Math.floor(nowMs / 1000));
    const hmacSecret = env.HRP_N8N_WEBHOOK_HMAC_SECRET?.trim() ?? "";
    const headers: Record<string, string> = {
      "content-type": "application/json",
      "x-hrp-timestamp": timestamp,
    };
    if (hmacSecret) {
      headers["x-hrp-signature"] = `sha256=${computeHmacSha256Hex(hmacSecret, timestamp, bodyText)}`;
    }
    const fetchImpl = dependencies.fetchImpl ?? fetch;
    const controller = new AbortController();
    const timeoutMs =
      typeof dependencies.timeoutMs === "number" && dependencies.timeoutMs > 0
        ? dependencies.timeoutMs
        : N8N_OUTBOUND_TIMEOUT_MS;
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const resp = await fetchImpl(parsedUrl.toString(), {
        method: "POST",
        headers,
        body: bodyText,
        signal: controller.signal,
      });
      return resp.ok;
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return false;
  }
}

export async function handlePostApprovalsSlaCron(
  request: Request,
  dependencies: N8nOutboxDependencies,
): Promise<Response> {
  const env = dependencies.env ?? process.env;
  const auth = verifyCronSecret(request, env);
  if (!auth.ok) {
    return noStoreJson(
      {
        ok: false,
        code: auth.code,
        message:
          auth.code === "CRON_NOT_CONFIGURED"
            ? "Cron secret chưa được cấu hình."
            : "Xác thực cron thất bại.",
      },
      auth.status,
    );
  }

  let scan;
  try {
    scan = await dependencies.repository.scanSlaEscalations(100);
  } catch {
    return noStoreJson(
      { ok: false, code: "APPROVAL_UNAVAILABLE", message: approvalErrorMessage("APPROVAL_UNAVAILABLE") },
      503,
    );
  }

  if (!scan.ok) {
    return noStoreJson(
      {
        ok: false,
        code: scan.code,
        message: approvalErrorMessage(scan.code),
      },
      approvalHttpStatusForError(scan.code),
    );
  }

  const [pushSummary, telegramNotified] = await Promise.all([
    dispatchSlaPushFailOpen(scan.data, dependencies),
    dispatchSlaTelegramWebhookFailOpen(scan.data, dependencies),
  ]);

  return noStoreJson(
    {
      ok: true,
      data: {
        ...scan.data,
        push_summary: pushSummary,
        telegram_notified: telegramNotified,
      },
    },
    200,
  );
}
