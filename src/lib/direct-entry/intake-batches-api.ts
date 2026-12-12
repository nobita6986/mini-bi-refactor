/**
 * API boundary for GET /api/direct-entry/intake-batches,
 * GET /api/direct-entry/intake-batches/[submissionId], and
 * POST /api/direct-entry/intake-batches/[submissionId]/cancel-pending.
 */
import { validateClientBusinessPayload } from "../auth/direct-entry-v2.ts";
import type { DirectEntrySessionResult } from "../auth/direct-entry-session-core.ts";
import { checkSameOriginRequest } from "../ai/gateway/http-guards.mjs";
import {
  projectCancelPendingIntakeRequest,
  projectIntakeBatchListQuery,
} from "./intake-batches-contract.ts";
import type { IntakeBatchesRepository } from "./intake-batches-repository.ts";
import { readBoundedJson } from "./write-api.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type IntakeBatchesApiDependencies = {
  resolveSession(): Promise<DirectEntrySessionResult>;
  repository: IntakeBatchesRepository;
};

type TrustedActor = { auth_subject: string; app_user_id: string };

function respond(body: unknown, status: number): Response {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
}

function fail(code: string, status: number): Response {
  return respond({ ok: false, code }, status);
}

async function resolveTrustedActor(
  dependencies: IntakeBatchesApiDependencies,
): Promise<{ ok: true; actor: TrustedActor } | { ok: false; response: Response }> {
  try {
    const session = await dependencies.resolveSession();
    if (!session.actor.ok) {
      return {
        ok: false,
        response: session.actor.reason === "UNAUTHENTICATED"
          ? fail("UNAUTHENTICATED", 401)
          : fail("ACTOR_NOT_AVAILABLE", 403),
      };
    }
    const actor = session.actor.actor;
    if (!actor ||
        typeof actor.auth_subject !== "string" || !UUID.test(actor.auth_subject) ||
        typeof actor.app_user_id !== "string" || !UUID.test(actor.app_user_id)) {
      return { ok: false, response: fail("ACTOR_NOT_AVAILABLE", 403) };
    }
    return {
      ok: true,
      actor: { auth_subject: actor.auth_subject, app_user_id: actor.app_user_id },
    };
  } catch {
    console.error("[direct-entry] intake batches session unavailable");
    return { ok: false, response: fail("INTAKE_BATCH_UNAVAILABLE", 500) };
  }
}

export async function listIntakeBatches(
  request: Request,
  flag: string | undefined,
  dependencies: IntakeBatchesApiDependencies,
): Promise<Response> {
  if (flag !== "true") return fail("NOT_FOUND", 404);

  let parsed: ReturnType<typeof projectIntakeBatchListQuery>;
  try {
    parsed = projectIntakeBatchListQuery(new URL(request.url).searchParams);
  } catch {
    return fail("INTAKE_BATCH_QUERY_INVALID", 400);
  }
  if (!parsed.ok) return fail(parsed.code, 400);

  const session = await resolveTrustedActor(dependencies);
  if (!session.ok) return session.response;

  const result = await dependencies.repository.listIntakeBatches({
    ...session.actor,
    ...parsed.value,
  });
  if (!result.ok) {
    if (result.kind === "invalid") return fail("INTAKE_BATCH_QUERY_INVALID", 400);
    if (result.kind === "denied") return fail("INTAKE_BATCH_READ_DENIED", 403);
    if (result.kind === "not-found") return fail("INTAKE_BATCH_NOT_FOUND", 404);
    return fail("INTAKE_BATCH_UNAVAILABLE", 500);
  }

  return respond({ ok: true, ...result.data }, 200);
}

export async function getIntakeBatchEntries(
  request: Request,
  submissionId: string,
  flag: string | undefined,
  dependencies: IntakeBatchesApiDependencies,
): Promise<Response> {
  if (flag !== "true") return fail("NOT_FOUND", 404);

  if (typeof submissionId !== "string" || !UUID.test(submissionId)) {
    return fail("SUBMISSION_ID_INVALID", 400);
  }
  if (new URL(request.url).searchParams.keys().next().done !== true) {
    return fail("INTAKE_BATCH_QUERY_INVALID", 400);
  }

  const session = await resolveTrustedActor(dependencies);
  if (!session.ok) return session.response;

  const result = await dependencies.repository.getIntakeBatchEntries({
    ...session.actor,
    submission_id: submissionId,
  });
  if (!result.ok) {
    if (result.kind === "invalid") return fail("SUBMISSION_ID_INVALID", 400);
    if (result.kind === "denied") return fail("INTAKE_BATCH_READ_DENIED", 403);
    if (result.kind === "not-found") return fail("INTAKE_BATCH_NOT_FOUND", 404);
    return fail("INTAKE_BATCH_UNAVAILABLE", 500);
  }

  return respond({ ok: true, ...result.data }, 200);
}

export async function cancelPendingIntake(
  request: Request,
  submissionId: string,
  flag: string | undefined,
  dependencies: IntakeBatchesApiDependencies,
): Promise<Response> {
  if (flag !== "true") return fail("NOT_FOUND", 404);

  const origin = checkSameOriginRequest({
    origin: request.headers.get("origin"),
    host: request.headers.get("host"),
    secFetchSite: request.headers.get("sec-fetch-site"),
  });
  if (!origin.ok) return fail("CSRF_REJECTED", 403);

  if (typeof submissionId !== "string" || !UUID.test(submissionId)) {
    return fail("SUBMISSION_ID_INVALID", 400);
  }

  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    return fail("CONTENT_TYPE_INVALID", 400);
  }
  const body = await readBoundedJson(request);
  if (body === null) return fail("BODY_INVALID", 400);

  let parsed: ReturnType<typeof projectCancelPendingIntakeRequest>;
  try {
    if (!validateClientBusinessPayload(body).ok) {
      return fail("CLIENT_AUTHORITY_FIELD_FORBIDDEN", 400);
    }
    parsed = projectCancelPendingIntakeRequest(body);
  } catch {
    return fail("INTAKE_CANCEL_PAYLOAD_INVALID", 400);
  }
  if (!parsed.ok) return fail(parsed.code, 400);

  const headerKey = request.headers.get("idempotency-key");
  if (headerKey !== null && headerKey !== parsed.value.idempotency_key) {
    return fail("IDEMPOTENCY_KEY_MISMATCH", 400);
  }

  const session = await resolveTrustedActor(dependencies);
  if (!session.ok) return session.response;

  const result = await dependencies.repository.cancelPendingIntake({
    ...session.actor,
    submission_id: submissionId,
    ...parsed.value,
  });
  if (!result.ok) {
    if (result.kind === "denied") return fail("INTAKE_CANCEL_FORBIDDEN", 403);
    if (result.kind === "not-found") return fail("INTAKE_BATCH_NOT_FOUND", 404);
    if (result.kind === "conflict") {
      return fail(result.code ?? "INTAKE_CANCEL_CONFLICT", 409);
    }
    if (result.kind === "invalid") return fail("INTAKE_CANCEL_PAYLOAD_INVALID", 400);
    return fail("INTAKE_BATCH_UNAVAILABLE", 500);
  }

  return respond(result.data, 200);
}
