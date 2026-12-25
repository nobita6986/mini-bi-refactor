import "server-only";

import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { isSameOriginAuthRequest } from "@/lib/auth/same-origin-auth-request";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";
import { failJson, isUuid, noStoreJson } from "@/lib/http/direct-entry-api-guard";
import { createServiceSupabaseClient } from "@/lib/supabase/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const DISALLOWED_AUTHORITY_HEADERS = [
  "x-app-user-id",
  "x-actor-id",
  "x-auth-subject",
  "x-user-id",
  "x-capabilities",
  "x-scope",
  "x-authority-source",
] as const;

const KNOWN_ERROR_MAP: Readonly<Record<string, number>> = {
  EPISODE_DELETE_FORBIDDEN: 403,
  EPISODE_DELETE_INVALID_INPUT: 400,
  EPISODE_DELETE_REASON_INVALID: 400,
  EPISODE_NOT_FOUND: 404,
  EPISODE_ALREADY_DELETED: 409,
  EPISODE_NOT_SUBMITTED: 409,
  EPISODE_VERSION_CONFLICT: 409,
  EPISODE_HAS_SALARY_ADVANCES: 409,
  EPISODE_HAS_ACTIVE_LOAN: 409,
  EPISODE_HAS_PAYROLL_RECORDS: 409,
};

function mapRpcError(error: { code?: string; message?: string }): {
  code: string;
  status: number;
} {
  const msg = typeof error.message === "string" ? error.message.trim() : "";
  for (const [known, status] of Object.entries(KNOWN_ERROR_MAP)) {
    if (msg === known || msg.includes(known)) {
      return { code: known, status };
    }
  }
  if (error.code === "42501") {
    return { code: "EPISODE_DELETE_FORBIDDEN", status: 403 };
  }
  if (error.code === "P0002") {
    return { code: "EPISODE_NOT_FOUND", status: 404 };
  }
  if (error.code === "PT409" || error.code === "40001" || error.code === "23505") {
    return { code: "EPISODE_VERSION_CONFLICT", status: 409 };
  }
  if (error.code === "22023") {
    return { code: "EPISODE_DELETE_INVALID_INPUT", status: 400 };
  }
  return { code: "EPISODE_DELETE_UNAVAILABLE", status: 503 };
}

export async function POST(
  request: Request,
  context: { params: Promise<{ entryId: string }> },
): Promise<Response> {
  if (process.env.DIRECT_ENTRY_API_ENABLED !== "true") {
    return failJson("NOT_FOUND", 404);
  }

  for (const headerName of DISALLOWED_AUTHORITY_HEADERS) {
    if (request.headers.get(headerName) !== null) {
      return failJson("CLIENT_AUTHORITY_FIELD_FORBIDDEN", 400);
    }
  }

  if (!isSameOriginAuthRequest(request)) {
    return failJson("CSRF_ORIGIN_DENIED", 403);
  }

  const { entryId } = await context.params;
  if (!isUuid(entryId)) {
    return failJson("EPISODE_DELETE_INVALID_INPUT", 400);
  }

  const session = await getDirectEntryActor(createDirectEntryActorRepository());
  if (!session.actor.ok) {
    return session.actor.reason === "UNAUTHENTICATED"
      ? failJson("UNAUTHENTICATED", 401)
      : failJson("ACTOR_NOT_AVAILABLE", 403);
  }

  const actor = session.actor.actor;
  if (
    !actor ||
    actor.enabled !== true ||
    actor.partner_account !== undefined ||
    actor.worker_account !== undefined ||
    !isUuid(actor.auth_subject) ||
    !isUuid(actor.app_user_id)
  ) {
    return failJson("ACTOR_NOT_AVAILABLE", 403);
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return failJson("INVALID_JSON", 400);
  }

  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return failJson("EPISODE_DELETE_INVALID_INPUT", 400);
  }

  const record = body as Record<string, unknown>;
  const expectedVersion = record.expected_version;
  const reason = typeof record.reason === "string" ? record.reason.trim() : "";
  const idempotencyKey =
    typeof record.idempotency_key === "string" && record.idempotency_key.trim().length > 0
      ? record.idempotency_key.trim()
      : null;

  if (
    typeof expectedVersion !== "number" ||
    !Number.isSafeInteger(expectedVersion) ||
    expectedVersion < 1
  ) {
    return failJson("EPISODE_DELETE_INVALID_INPUT", 400);
  }

  if (reason.length < 3 || reason.length > 500 || /[\u0000-\u001f\u007f-\u009f]/u.test(reason)) {
    return failJson("EPISODE_DELETE_REASON_INVALID", 400);
  }

  if (
    idempotencyKey !== null &&
    (idempotencyKey.length > 128 || /[\u0000-\u001f\u007f-\u009f]/u.test(idempotencyKey))
  ) {
    return failJson("EPISODE_DELETE_INVALID_INPUT", 400);
  }

  const supabase = createServiceSupabaseClient();
  const { data, error } = await supabase.rpc(
    "direct_entry_admin_delete_episode" as never,
    {
      p_auth_subject: actor.auth_subject.toLowerCase(),
      p_app_user_id: actor.app_user_id.toLowerCase(),
      p_entry_id: entryId.toLowerCase(),
      p_expected_version: expectedVersion,
      p_reason: reason,
      p_idempotency_key: idempotencyKey,
    } as never,
  );

  if (error) {
    const mapped = mapRpcError({
      code: typeof error.code === "string" ? error.code : undefined,
      message: typeof error.message === "string" ? error.message : undefined,
    });
    return failJson(mapped.code, mapped.status);
  }

  return noStoreJson({ ok: true, result: data }, 200);
}
