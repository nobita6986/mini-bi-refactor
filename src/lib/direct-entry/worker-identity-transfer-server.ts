import "server-only";

import { checkSameOriginRequest } from "../ai/gateway/http-guards.mjs";
import { isRealCalendarDate } from "../analytics/identity/identity-shared.mjs";
import { verifyCronSecret } from "../auth/cron-auth.ts";
import type { DirectEntrySessionResult } from "../auth/direct-entry-session-core.ts";
import { validateClientBusinessPayload } from "../auth/direct-entry-v2.ts";
import { failJson, isUuid, noStoreJson } from "../http/direct-entry-api-guard.ts";

export type WorkerIdentityTransferRpc = (
  name: string,
  args: Record<string, unknown>,
) => Promise<{
  data: unknown;
  error: { code?: string; message?: string } | null;
}>;

export type TransferNotificationDeliveryItem = {
  notification_id: string;
  event_key: string;
  recipient_app_user_id: string;
  recipient_recruiter_id: string | null;
  worker_id: string;
  worker_display_name: string;
  source_entry_id: string;
  source_project_id: string;
  source_project_name: string;
  target_entry_id: string;
  target_project_id: string;
  action_summary: string;
  deep_link_path: string;
};

export type TransferNotificationKind = "PERMANENT_TRANSFER" | "TEMPORARY_LOAN";

export type ActorTransferNotification = {
  notification_id: string;
  event_key: string;
  notification_kind?: TransferNotificationKind;
  worker_id: string;
  worker_display_name: string;
  source_entry_id: string;
  source_project_id: string;
  source_project_name: string;
  target_entry_id: string;
  target_project_id: string;
  target_project_name?: string | null;
  target_first_work_date?: string | null;
  action_summary: string;
  deep_link_path: string;
  channel_state: string;
  read_at: string | null;
  resolved_at: string | null;
  resolution_reason: string | null;
  created_at: string;
};

export type TemporaryLoanDecisionResult = {
  decision: "APPROVE" | "REJECT";
  changed: boolean;
  replayed: boolean;
  already_confirmed?: boolean;
  already_rejected?: boolean;
  target_entry_id: string;
  home_entry_id: string;
  home_project_name: string;
  target_project_name: string;
  intake_confirmation_status: "CONFIRMED" | "PENDING";
  counts_for_recruitment_kpi: boolean;
  duplicate_kpi_suppressed: boolean;
  notifications_resolved_count: number;
};

export type ActorTransferNotificationList = {
  unread_count: number;
  items: ActorTransferNotification[];
};

export type WorkerIdentityTransferCronOptions = {
  asOfDate?: string;
  limit?: number;
  fetchImpl?: typeof fetch;
  env?: NodeJS.ProcessEnv;
  rpc?: WorkerIdentityTransferRpc;
};

export type WorkerIdentityTransferCronResult = {
  ok: true;
  activation: Record<string, unknown>;
  delivery: {
    outbound_channel: "in_app_only" | "webhook";
    claimed: number;
    delivered: number;
    failed: number;
    in_app_only: number;
  };
};

export type TransferNotificationApiDependencies = {
  resolveSession(): Promise<DirectEntrySessionResult>;
  rpc?: WorkerIdentityTransferRpc;
};

export type TransferCronApiDependencies = {
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  rpc?: WorkerIdentityTransferRpc;
};

const MAX_JSON_BODY_BYTES = 4096;
const DEFAULT_CRON_LIMIT = 25;
const DEFAULT_LIST_LIMIT = 30;
const MAX_LIMIT = 100;
const WEBHOOK_TIMEOUT_MS = 10_000;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const LIMIT_TEXT_RE = /^[1-9][0-9]{0,2}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonNegativeSafeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function createServiceRoleRpc(): WorkerIdentityTransferRpc {
  const clientPromise = import("../supabase/server").then(({ createServiceSupabaseClient }) =>
    createServiceSupabaseClient(),
  );
  return async (name, args) => (await clientPromise).rpc(name as never, args as never);
}

function resolveRpc(rpc?: WorkerIdentityTransferRpc): WorkerIdentityTransferRpc {
  return rpc ?? createServiceRoleRpc();
}

function parseWebhookUrl(
  raw: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
): { configured: false } | { configured: true; url: string } {
  const trimmed = (raw ?? "").trim();
  if (trimmed.length === 0) return { configured: false };
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("WEBHOOK_URL_INVALID");
  }
  if (parsed.username !== "" || parsed.password !== "") {
    throw new Error("WEBHOOK_URL_INVALID");
  }
  const isProduction = (env.NODE_ENV ?? process.env.NODE_ENV) === "production";
  if (isProduction) {
    if (parsed.protocol !== "https:") {
      throw new Error("WEBHOOK_URL_INVALID");
    }
  } else if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error("WEBHOOK_URL_INVALID");
  }
  return { configured: true, url: parsed.toString() };
}

function projectDeliveryItem(raw: unknown): TransferNotificationDeliveryItem | null {
  if (!isRecord(raw)) return null;
  if (
    !isUuid(raw.notification_id) ||
    typeof raw.event_key !== "string" ||
    raw.event_key.length === 0 ||
    !isUuid(raw.recipient_app_user_id) ||
    (raw.recipient_recruiter_id !== null &&
      raw.recipient_recruiter_id !== undefined &&
      !isUuid(raw.recipient_recruiter_id)) ||
    !isUuid(raw.worker_id) ||
    typeof raw.worker_display_name !== "string" ||
    !isUuid(raw.source_entry_id) ||
    typeof raw.source_project_id !== "string" ||
    raw.source_project_id.length === 0 ||
    typeof raw.source_project_name !== "string" ||
    !isUuid(raw.target_entry_id) ||
    typeof raw.target_project_id !== "string" ||
    raw.target_project_id.length === 0 ||
    typeof raw.action_summary !== "string" ||
    typeof raw.deep_link_path !== "string" ||
    !raw.deep_link_path.startsWith("/")
  ) {
    return null;
  }
  return {
    notification_id: raw.notification_id,
    event_key: raw.event_key,
    recipient_app_user_id: raw.recipient_app_user_id,
    recipient_recruiter_id: raw.recipient_recruiter_id ?? null,
    worker_id: raw.worker_id,
    worker_display_name: raw.worker_display_name,
    source_entry_id: raw.source_entry_id,
    source_project_id: raw.source_project_id,
    source_project_name: raw.source_project_name,
    target_entry_id: raw.target_entry_id,
    target_project_id: raw.target_project_id,
    action_summary: raw.action_summary,
    deep_link_path: raw.deep_link_path,
  };
}

export const TEMPORARY_LOAN_LEGACY_MOBILE_WARNING =
  "KHÔNG chốt nghỉ ở dự án gốc; dùng Web BI hoặc cập nhật ứng dụng mới nhất để xác nhận tăng cường.";

function projectActorNotification(raw: unknown): ActorTransferNotification | null {
  if (!isRecord(raw)) return null;
  if (
    !isUuid(raw.notification_id) ||
    typeof raw.event_key !== "string" ||
    raw.event_key.length === 0 ||
    !isUuid(raw.worker_id) ||
    typeof raw.worker_display_name !== "string" ||
    !isUuid(raw.source_entry_id) ||
    typeof raw.source_project_id !== "string" ||
    typeof raw.source_project_name !== "string" ||
    !isUuid(raw.target_entry_id) ||
    typeof raw.target_project_id !== "string" ||
    typeof raw.action_summary !== "string" ||
    typeof raw.deep_link_path !== "string" ||
    !raw.deep_link_path.startsWith("/") ||
    typeof raw.channel_state !== "string" ||
    !isNullableString(raw.read_at ?? null) ||
    !isNullableString(raw.resolved_at ?? null) ||
    !isNullableString(raw.resolution_reason ?? null) ||
    typeof raw.created_at !== "string"
  ) {
    return null;
  }
  let notificationKind: TransferNotificationKind | undefined;
  if (raw.notification_kind !== undefined) {
    if (
      raw.notification_kind !== "PERMANENT_TRANSFER" &&
      raw.notification_kind !== "TEMPORARY_LOAN"
    ) {
      return null;
    }
    notificationKind = raw.notification_kind;
  }
  let targetProjectName: string | null | undefined;
  if (raw.target_project_name !== undefined) {
    if (!isNullableString(raw.target_project_name)) return null;
    targetProjectName = raw.target_project_name;
  }
  let targetFirstWorkDate: string | null | undefined;
  if (raw.target_first_work_date !== undefined) {
    if (!isNullableString(raw.target_first_work_date)) return null;
    targetFirstWorkDate = raw.target_first_work_date;
  }
  const actionSummary =
    notificationKind === "TEMPORARY_LOAN" &&
    !raw.action_summary.includes(TEMPORARY_LOAN_LEGACY_MOBILE_WARNING)
      ? raw.action_summary.trim().length > 0
        ? `${raw.action_summary.trimEnd()} ${TEMPORARY_LOAN_LEGACY_MOBILE_WARNING}`
        : TEMPORARY_LOAN_LEGACY_MOBILE_WARNING
      : raw.action_summary;
  return {
    notification_id: raw.notification_id,
    event_key: raw.event_key,
    ...(notificationKind !== undefined ? { notification_kind: notificationKind } : {}),
    worker_id: raw.worker_id,
    worker_display_name: raw.worker_display_name,
    source_entry_id: raw.source_entry_id,
    source_project_id: raw.source_project_id,
    source_project_name: raw.source_project_name,
    target_entry_id: raw.target_entry_id,
    target_project_id: raw.target_project_id,
    ...(targetProjectName !== undefined ? { target_project_name: targetProjectName } : {}),
    ...(targetFirstWorkDate !== undefined ? { target_first_work_date: targetFirstWorkDate } : {}),
    action_summary: actionSummary,
    deep_link_path: raw.deep_link_path,
    channel_state: raw.channel_state,
    read_at: (raw.read_at ?? null) as string | null,
    resolved_at: (raw.resolved_at ?? null) as string | null,
    resolution_reason: (raw.resolution_reason ?? null) as string | null,
    created_at: raw.created_at,
  };
}

function sanitizeExternalMessageId(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 128 || CONTROL_CHAR_RE.test(trimmed)) {
    return null;
  }
  return trimmed;
}

async function extractExternalMessageId(response: Response): Promise<string | null> {
  const fromHeader = sanitizeExternalMessageId(response.headers.get("x-message-id"));
  if (fromHeader) return fromHeader;
  const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
  if (!contentType.includes("application/json")) return null;
  try {
    const parsed: unknown = await response.json();
    if (!isRecord(parsed)) return null;
    return (
      sanitizeExternalMessageId(parsed.external_message_id) ??
      sanitizeExternalMessageId(parsed.message_id) ??
      sanitizeExternalMessageId(parsed.id)
    );
  } catch {
    return null;
  }
}

export async function runWorkerIdentityTransferCron(
  options: WorkerIdentityTransferCronOptions = {},
): Promise<WorkerIdentityTransferCronResult> {
  const env = options.env ?? process.env;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const rpc = resolveRpc(options.rpc);

  const asOfDate = options.asOfDate;
  if (asOfDate !== undefined && !isRealCalendarDate(asOfDate)) {
    throw new Error("INVALID_AS_OF_DATE");
  }
  const limit = options.limit ?? DEFAULT_CRON_LIMIT;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    throw new Error("INVALID_LIMIT");
  }

  const webhook = parseWebhookUrl(env.HRP_TRANSFER_NOTIFY_WEBHOOK_URL, env);
  const webhookApiKey = (env.HRP_TRANSFER_NOTIFY_API_KEY ?? "").trim();

  const activationRes = await rpc("worker_identity_activate_due_transfers", {
    p_as_of_date: asOfDate ?? null,
  });
  if (activationRes.error || !isRecord(activationRes.data)) {
    throw new Error("TRANSFER_ACTIVATE_FAILED");
  }

  const claimRes = await rpc("worker_identity_claim_notification_deliveries", {
    p_limit: limit,
    p_worker_id: "cron",
  });
  if (claimRes.error) {
    throw new Error("TRANSFER_CLAIM_FAILED");
  }

  const rawItems = Array.isArray(claimRes.data)
    ? claimRes.data
    : isRecord(claimRes.data) && Array.isArray(claimRes.data.items)
      ? claimRes.data.items
      : null;
  if (rawItems === null) {
    throw new Error("TRANSFER_CLAIM_MALFORMED");
  }

  const items: TransferNotificationDeliveryItem[] = [];
  for (const rawItem of rawItems) {
    const projected = projectDeliveryItem(rawItem);
    if (!projected) throw new Error("TRANSFER_CLAIM_MALFORMED");
    items.push(projected);
  }

  let delivered = 0;
  let failed = 0;
  let inAppOnly = 0;

  async function completeDelivery(args: {
    p_notification_id: string;
    p_success: boolean;
    p_external_message_id: string | null;
    p_error: string | null;
    p_in_app_only: boolean;
  }): Promise<boolean> {
    try {
      const completeRes = await rpc("worker_identity_complete_notification_delivery", args);
      if (completeRes.error) {
        console.error("[cron][worker-identity] completion RPC returned error", {
          notification_id: args.p_notification_id,
          code: completeRes.error.code ?? "UNKNOWN",
        });
        return false;
      }
      return true;
    } catch {
      console.error("[cron][worker-identity] completion RPC threw", {
        notification_id: args.p_notification_id,
      });
      return false;
    }
  }

  for (const item of items) {
    if (!webhook.configured) {
      const completed = await completeDelivery({
        p_notification_id: item.notification_id,
        p_success: true,
        p_external_message_id: null,
        p_error: null,
        p_in_app_only: true,
      });
      if (completed) inAppOnly += 1;
      else failed += 1;
      continue;
    }

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "Idempotency-Key": `${item.event_key}:${item.recipient_app_user_id}`,
      ...(webhookApiKey ? { "x-api-key": webhookApiKey } : {}),
    };
    const payload = {
      event_key: item.event_key,
      recipient_app_user_id: item.recipient_app_user_id,
      recipient_recruiter_id: item.recipient_recruiter_id,
      worker_id: item.worker_id,
      worker_display_name: item.worker_display_name,
      source_entry_id: item.source_entry_id,
      source_project_id: item.source_project_id,
      source_project_name: item.source_project_name,
      target_entry_id: item.target_entry_id,
      target_project_id: item.target_project_id,
      action_summary: item.action_summary,
      deep_link_path: item.deep_link_path,
    };

    let response: Response | null = null;
    let fetchError: string | null = null;
    try {
      response = await fetchImpl(webhook.url, {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
        redirect: "error",
        signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
      });
    } catch (caught) {
      const errorName = caught instanceof Error ? caught.name : "";
      fetchError =
        errorName === "TimeoutError" || errorName === "AbortError"
          ? "WEBHOOK_TIMEOUT"
          : "WEBHOOK_NETWORK_ERROR";
    }

    if (response?.ok) {
      const externalMessageId = await extractExternalMessageId(response);
      const completed = await completeDelivery({
        p_notification_id: item.notification_id,
        p_success: true,
        p_external_message_id: externalMessageId,
        p_error: null,
        p_in_app_only: false,
      });
      if (completed) delivered += 1;
      else failed += 1;
    } else {
      await completeDelivery({
        p_notification_id: item.notification_id,
        p_success: false,
        p_external_message_id: null,
        p_error: fetchError ?? `HTTP_${response?.status ?? 0}`,
        p_in_app_only: false,
      });
      failed += 1;
    }
  }

  return {
    ok: true,
    activation: activationRes.data,
    delivery: {
      outbound_channel: webhook.configured ? "webhook" : "in_app_only",
      claimed: items.length,
      delivered,
      failed,
      in_app_only: inAppOnly,
    },
  };
}

export async function listActorTransferNotifications(
  actorAppUserId: string,
  options: {
    includeResolved?: boolean;
    limit?: number;
    rpc?: WorkerIdentityTransferRpc;
  } = {},
): Promise<ActorTransferNotificationList> {
  if (!isUuid(actorAppUserId)) {
    throw new Error("INVALID_ACTOR_ID");
  }
  const includeResolved = options.includeResolved === true;
  const limit = options.limit ?? DEFAULT_LIST_LIMIT;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    throw new Error("INVALID_LIMIT");
  }

  const rpc = resolveRpc(options.rpc);
  const { data, error } = await rpc("worker_identity_list_transfer_notifications", {
    p_actor_app_user_id: actorAppUserId,
    p_include_resolved: includeResolved,
    p_limit: limit,
  });
  if (error || !isRecord(data) || !isNonNegativeSafeInt(data.unread_count) || !Array.isArray(data.items)) {
    throw new Error("TRANSFER_NOTIFICATIONS_UNAVAILABLE");
  }

  const items: ActorTransferNotification[] = [];
  for (const raw of data.items) {
    const projected = projectActorNotification(raw);
    if (!projected) throw new Error("TRANSFER_NOTIFICATIONS_UNAVAILABLE");
    items.push(projected);
  }
  return { unread_count: data.unread_count, items };
}

export async function markActorTransferNotificationRead(
  actorAppUserId: string,
  notificationId?: string | null,
  options: { rpc?: WorkerIdentityTransferRpc } = {},
): Promise<{ updated_count: number }> {
  if (!isUuid(actorAppUserId)) {
    throw new Error("INVALID_ACTOR_ID");
  }
  if (notificationId !== undefined && notificationId !== null && !isUuid(notificationId)) {
    throw new Error("INVALID_NOTIFICATION_ID");
  }

  const rpc = resolveRpc(options.rpc);
  const { data, error } = await rpc("worker_identity_mark_transfer_notification_read", {
    p_actor_app_user_id: actorAppUserId,
    p_notification_id: notificationId ?? null,
  });
  if (error || !isRecord(data) || !isNonNegativeSafeInt(data.updated_count)) {
    throw new Error("TRANSFER_NOTIFICATIONS_UNAVAILABLE");
  }
  return { updated_count: data.updated_count };
}

/* ---------- HTTP Route Handlers ---------- */

async function readBoundedJson(
  request: Request,
  options: { allowEmpty: boolean },
): Promise<{ ok: true; value: unknown; empty: boolean } | { ok: false; code: string; status: number }> {
  const declaredLength = request.headers.get("content-length");
  if (declaredLength !== null) {
    const trimmed = declaredLength.trim();
    if (!/^\d+$/.test(trimmed)) {
      return { ok: false, code: "INVALID_JSON", status: 400 };
    }
    const parsedLength = Number(trimmed);
    if (parsedLength > MAX_JSON_BODY_BYTES) {
      return { ok: false, code: "PAYLOAD_TOO_LARGE", status: 400 };
    }
    if (parsedLength === 0 && options.allowEmpty) {
      return { ok: true, value: {}, empty: true };
    }
  }
  if (!request.body) {
    return options.allowEmpty
      ? { ok: true, value: {}, empty: true }
      : { ok: false, code: "INVALID_JSON", status: 400 };
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_JSON_BODY_BYTES) {
        await reader.cancel();
        return { ok: false, code: "PAYLOAD_TOO_LARGE", status: 400 };
      }
      chunks.push(value);
    }
    if (size === 0) {
      return options.allowEmpty
        ? { ok: true, value: {}, empty: true }
        : { ok: false, code: "INVALID_JSON", status: 400 };
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    if (text.trim().length === 0 && options.allowEmpty) {
      return { ok: true, value: {}, empty: true };
    }
    return { ok: true, value: JSON.parse(text) as unknown, empty: false };
  } catch {
    return { ok: false, code: "INVALID_JSON", status: 400 };
  } finally {
    reader.releaseLock();
  }
}

export async function postWorkerIdentityCron(
  request: Request,
  deps: TransferCronApiDependencies = {},
): Promise<Response> {
  const env = deps.env ?? process.env;
  const auth = verifyCronSecret(request, env);
  if (!auth.ok) {
    return failJson(auth.code, auth.status);
  }

  const contentType = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  if (contentType !== undefined && contentType !== "" && contentType !== "application/json") {
    return failJson("CONTENT_TYPE_INVALID", 400);
  }

  const body = await readBoundedJson(request, { allowEmpty: true });
  if (!body.ok) return failJson(body.code, body.status);
  if (!isRecord(body.value)) return failJson("INVALID_CRON_PAYLOAD", 400);

  for (const key of Object.keys(body.value)) {
    if (key !== "as_of_date" && key !== "limit") {
      return failJson("INVALID_CRON_PAYLOAD", 400);
    }
  }

  let asOfDate: string | undefined;
  if (body.value.as_of_date !== undefined && body.value.as_of_date !== null) {
    if (typeof body.value.as_of_date !== "string" || !isRealCalendarDate(body.value.as_of_date)) {
      return failJson("INVALID_CRON_PAYLOAD", 400);
    }
    asOfDate = body.value.as_of_date;
  }

  let limit: number | undefined;
  if (body.value.limit !== undefined && body.value.limit !== null) {
    if (
      typeof body.value.limit !== "number" ||
      !Number.isSafeInteger(body.value.limit) ||
      body.value.limit < 1 ||
      body.value.limit > MAX_LIMIT
    ) {
      return failJson("INVALID_CRON_PAYLOAD", 400);
    }
    limit = body.value.limit;
  }

  try {
    const summary = await runWorkerIdentityTransferCron({
      asOfDate,
      limit,
      env,
      fetchImpl: deps.fetchImpl,
      rpc: deps.rpc,
    });
    return noStoreJson(summary, 200);
  } catch (caught) {
    const code = caught instanceof Error ? caught.message : "UNKNOWN";
    console.error("[cron][worker-identity] execution failed", { code });
    return failJson("WORKER_IDENTITY_CRON_FAILED", 500);
  }
}

async function resolveStaffActor(
  resolveSession: () => Promise<DirectEntrySessionResult>,
): Promise<
  { ok: true; auth_subject: string; app_user_id: string } | { ok: false; response: Response }
> {
  let session: DirectEntrySessionResult;
  try {
    session = await resolveSession();
  } catch {
    console.error("[direct-entry][worker-identity-notifications] session unavailable");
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
  return { ok: true, auth_subject: actor.auth_subject, app_user_id: actor.app_user_id };
}

export async function getWorkerTransferNotifications(
  request: Request,
  flag: string | undefined,
  deps: TransferNotificationApiDependencies,
): Promise<Response> {
  if (flag !== "true") return failJson("NOT_FOUND", 404);

  let includeResolved = false;
  let limit = DEFAULT_LIST_LIMIT;
  try {
    const params = new URL(request.url).searchParams;
    const keys = [...params.keys()];
    if (keys.length !== new Set(keys).size) {
      return failJson("WORKER_NOTIFICATION_QUERY_INVALID", 400);
    }
    for (const key of keys) {
      if (key !== "include_resolved" && key !== "limit") {
        return failJson("WORKER_NOTIFICATION_QUERY_INVALID", 400);
      }
    }
    const rawInclude = params.get("include_resolved");
    if (rawInclude !== null) {
      if (rawInclude === "true" || rawInclude === "1") includeResolved = true;
      else if (rawInclude === "false" || rawInclude === "0") includeResolved = false;
      else return failJson("WORKER_NOTIFICATION_QUERY_INVALID", 400);
    }
    const rawLimit = params.get("limit");
    if (rawLimit !== null) {
      if (!LIMIT_TEXT_RE.test(rawLimit)) {
        return failJson("WORKER_NOTIFICATION_QUERY_INVALID", 400);
      }
      const parsed = Number(rawLimit);
      if (parsed < 1 || parsed > MAX_LIMIT) {
        return failJson("WORKER_NOTIFICATION_QUERY_INVALID", 400);
      }
      limit = parsed;
    }
  } catch {
    return failJson("WORKER_NOTIFICATION_QUERY_INVALID", 400);
  }

  const actor = await resolveStaffActor(deps.resolveSession);
  if (!actor.ok) return actor.response;

  try {
    const result = await listActorTransferNotifications(actor.app_user_id, {
      includeResolved,
      limit,
      rpc: deps.rpc,
    });
    return noStoreJson({ ok: true, unread_count: result.unread_count, items: result.items }, 200);
  } catch {
    console.error("[direct-entry][worker-identity-notifications] list failed");
    return failJson("WORKER_IDENTITY_SERVICE_UNAVAILABLE", 503);
  }
}

export async function postWorkerTransferNotificationsRead(
  request: Request,
  flag: string | undefined,
  deps: TransferNotificationApiDependencies,
): Promise<Response> {
  if (flag !== "true") return failJson("NOT_FOUND", 404);

  const origin = checkSameOriginRequest({
    origin: request.headers.get("origin"),
    host: request.headers.get("host"),
    secFetchSite: request.headers.get("sec-fetch-site"),
  });
  if (!origin.ok) return failJson("CSRF_REJECTED", 403);

  const mediaType = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  if (mediaType !== "application/json") {
    return failJson("CONTENT_TYPE_INVALID", 400);
  }

  const body = await readBoundedJson(request, { allowEmpty: false });
  if (!body.ok) return failJson(body.code, body.status);
  if (!isRecord(body.value)) return failJson("WORKER_NOTIFICATION_PAYLOAD_INVALID", 400);
  if (!validateClientBusinessPayload(body.value).ok) {
    return failJson("CLIENT_AUTHORITY_FIELD_FORBIDDEN", 400);
  }

  const keys = Object.keys(body.value);
  let notificationId: string | null = null;
  if (keys.length === 1 && keys[0] === "notification_id") {
    if (!isUuid(body.value.notification_id)) {
      return failJson("WORKER_NOTIFICATION_PAYLOAD_INVALID", 400);
    }
    notificationId = body.value.notification_id;
  } else if (keys.length === 1 && keys[0] === "mark_all") {
    if (body.value.mark_all !== true) {
      return failJson("WORKER_NOTIFICATION_PAYLOAD_INVALID", 400);
    }
    notificationId = null;
  } else {
    return failJson("WORKER_NOTIFICATION_PAYLOAD_INVALID", 400);
  }

  const actor = await resolveStaffActor(deps.resolveSession);
  if (!actor.ok) return actor.response;

  try {
    const result = await markActorTransferNotificationRead(actor.app_user_id, notificationId, {
      rpc: deps.rpc,
    });
    return noStoreJson({ ok: true, updated_count: result.updated_count }, 200);
  } catch {
    console.error("[direct-entry][worker-identity-notifications] mark read failed");
    return failJson("WORKER_IDENTITY_SERVICE_UNAVAILABLE", 503);
  }
}

function projectTemporaryLoanDecision(raw: unknown): TemporaryLoanDecisionResult | null {
  if (!isRecord(raw)) return null;
  if (
    (raw.decision !== "APPROVE" && raw.decision !== "REJECT") ||
    typeof raw.changed !== "boolean" ||
    typeof raw.replayed !== "boolean" ||
    !isUuid(raw.target_entry_id) ||
    !isUuid(raw.home_entry_id) ||
    typeof raw.home_project_name !== "string" ||
    typeof raw.target_project_name !== "string" ||
    (raw.intake_confirmation_status !== "CONFIRMED" &&
      raw.intake_confirmation_status !== "PENDING") ||
    typeof raw.counts_for_recruitment_kpi !== "boolean" ||
    typeof raw.duplicate_kpi_suppressed !== "boolean" ||
    !isNonNegativeSafeInt(raw.notifications_resolved_count)
  ) {
    return null;
  }
  return {
    decision: raw.decision,
    changed: raw.changed,
    replayed: raw.replayed,
    ...(typeof raw.already_confirmed === "boolean"
      ? { already_confirmed: raw.already_confirmed }
      : {}),
    ...(typeof raw.already_rejected === "boolean"
      ? { already_rejected: raw.already_rejected }
      : {}),
    target_entry_id: raw.target_entry_id,
    home_entry_id: raw.home_entry_id,
    home_project_name: raw.home_project_name,
    target_project_name: raw.target_project_name,
    intake_confirmation_status: raw.intake_confirmation_status,
    counts_for_recruitment_kpi: raw.counts_for_recruitment_kpi,
    duplicate_kpi_suppressed: raw.duplicate_kpi_suppressed,
    notifications_resolved_count: raw.notifications_resolved_count,
  };
}

export async function postTemporaryLoanDecision(
  request: Request,
  entryIdRaw: string,
  flag: string | undefined,
  deps: TransferNotificationApiDependencies,
): Promise<Response> {
  if (flag !== "true") return failJson("NOT_FOUND", 404);
  const targetEntryId = typeof entryIdRaw === "string" ? entryIdRaw.trim() : "";
  if (!isUuid(targetEntryId)) return failJson("LOAN_TARGET_ENTRY_INVALID", 400);

  const origin = checkSameOriginRequest({
    origin: request.headers.get("origin"),
    host: request.headers.get("host"),
    secFetchSite: request.headers.get("sec-fetch-site"),
  });
  if (!origin.ok) return failJson("CSRF_REJECTED", 403);

  const mediaType = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  if (mediaType !== "application/json") {
    return failJson("CONTENT_TYPE_INVALID", 400);
  }

  const rawIdem = request.headers.get("idempotency-key");
  let idempotencyKey: string | null = null;
  if (rawIdem !== null) {
    const trimmed = rawIdem.trim();
    if (trimmed.length === 0 || trimmed.length > 128 || CONTROL_CHAR_RE.test(trimmed)) {
      return failJson("IDEMPOTENCY_KEY_INVALID", 400);
    }
    idempotencyKey = trimmed;
  }

  const body = await readBoundedJson(request, { allowEmpty: false });
  if (!body.ok) return failJson(body.code, body.status);
  if (!isRecord(body.value)) return failJson("LOAN_DECISION_INVALID", 400);
  if (!validateClientBusinessPayload(body.value).ok) {
    return failJson("CLIENT_AUTHORITY_FIELD_FORBIDDEN", 400);
  }
  for (const key of Object.keys(body.value)) {
    if (key !== "decision" && key !== "note") {
      return failJson("LOAN_DECISION_INVALID", 400);
    }
  }
  const decisionRaw =
    typeof body.value.decision === "string" ? body.value.decision.trim().toUpperCase() : "";
  if (decisionRaw !== "APPROVE" && decisionRaw !== "REJECT") {
    return failJson("LOAN_DECISION_INVALID", 400);
  }
  let note: string | null = null;
  if (body.value.note !== undefined && body.value.note !== null) {
    if (typeof body.value.note !== "string") return failJson("LOAN_NOTE_INVALID", 400);
    const trimmedNote = body.value.note.trim();
    if (trimmedNote.length > 1000 || CONTROL_CHAR_RE.test(trimmedNote)) {
      return failJson("LOAN_NOTE_INVALID", 400);
    }
    note = trimmedNote.length > 0 ? trimmedNote : null;
  }

  const actor = await resolveStaffActor(deps.resolveSession);
  if (!actor.ok) return actor.response;

  const rpc = resolveRpc(deps.rpc);
  try {
    const { data, error } = await rpc("worker_identity_confirm_temporary_loan", {
      p_auth_subject: actor.auth_subject,
      p_app_user_id: actor.app_user_id,
      p_target_entry_id: targetEntryId,
      p_decision: decisionRaw,
      p_note: note,
      p_idempotency_key: idempotencyKey,
    });
    if (error) {
      const code = typeof error.code === "string" ? error.code : "";
      const msg = typeof error.message === "string" ? error.message.trim() : "";
      if (code === "42501") return failJson("LOAN_APPROVAL_DENIED", 403);
      if (code === "P0002") return failJson("LOAN_TARGET_NOT_FOUND", 404);
      if (code === "PT409") {
        if (msg === "LOAN_ALREADY_CONFIRMED" || msg === "LOAN_ALREADY_REJECTED") {
          return failJson(msg, 409);
        }
        return failJson("VERSION_CONFLICT", 409);
      }
      if (code === "23505" || msg === "idempotency key reused with different input") {
        return failJson("IDEMPOTENCY_CONFLICT", 409);
      }
      if (code === "22023") {
        if (
          msg === "LOAN_TARGET_ENTRY_INVALID" ||
          msg === "LOAN_DECISION_INVALID" ||
          msg === "LOAN_NOTE_INVALID" ||
          msg === "IDEMPOTENCY_KEY_INVALID"
        ) {
          return failJson(msg, 400);
        }
        return failJson("LOAN_DECISION_INVALID", 400);
      }
      return failJson("WORKER_IDENTITY_SERVICE_UNAVAILABLE", 503);
    }
    const projected = projectTemporaryLoanDecision(data);
    if (!projected) return failJson("WORKER_IDENTITY_SERVICE_UNAVAILABLE", 503);
    return noStoreJson({ ok: true, ...projected }, 200);
  } catch {
    console.error("[direct-entry][temporary-loan] decision RPC failed");
    return failJson("WORKER_IDENTITY_SERVICE_UNAVAILABLE", 503);
  }
}
