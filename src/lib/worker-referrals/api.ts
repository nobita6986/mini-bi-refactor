import "server-only";

import { readBoundedMultipartBody } from "../attendance/attendance-api.ts";
import type { DirectEntrySessionResult } from "../auth/direct-entry-session-core.ts";
import { validateClientBusinessPayload, type DirectEntryActor } from "../auth/direct-entry-v2.ts";
import { isSameOriginAuthRequest } from "../auth/same-origin-auth-request.ts";
import { isUuid } from "../http/direct-entry-api-guard.ts";
import {
  normalizePortalHost,
  resolveCanonicalPublicJobOrigin,
  resolvePortalHostRole,
} from "../portal/host.ts";
import {
  resolveWorkerPortalSession,
  type WorkerPortalSessionActor,
} from "../worker-portal/session-context.ts";
import {
  WORKER_REFERRAL_JSON_MAX_BYTES,
  parseBiReferralsListQuery,
  parseWorkerCreateReferralBody,
  parseWorkerReferralsListQuery,
  workerReferralErrorMessage,
  workerReferralHttpStatus,
  type WorkerReferralErrorCode,
} from "./contract.ts";
import type { WorkerReferralsRepository } from "./repository.ts";
import { notifyWorkerReferralMilestone } from "../worker-notifications/push-bridge.ts";

const JSON_SECURITY_HEADERS = {
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
} as const;

const DISALLOWED_AUTHORITY_HEADERS = [
  "x-worker-account-id",
  "x-auth-subject",
  "x-app-user-id",
  "x-actor-id",
  "x-user-id",
  "x-capabilities",
  "x-scope",
  "x-authority-source",
] as const;

export type WorkerReferralsApiDependencies = {
  resolveSession(): Promise<DirectEntrySessionResult>;
  repository: WorkerReferralsRepository;
  shareBaseUrl?: string;
};

function referralJson(body: unknown, status: number): Response {
  return Response.json(body, { status, headers: JSON_SECURITY_HEADERS });
}

function referralError(code: WorkerReferralErrorCode, statusOverride?: number): Response {
  return referralJson(
    { code, message: workerReferralErrorMessage(code) },
    statusOverride ?? workerReferralHttpStatus(code),
  );
}

function hasDisallowedAuthorityHeaders(request: Request): boolean {
  return DISALLOWED_AUTHORITY_HEADERS.some((name) => request.headers.get(name) !== null);
}

function parseUrl(request: Request): URL | null {
  try {
    return new URL(request.url);
  } catch {
    return null;
  }
}

function resolveShareBaseUrl(request: Request, explicit?: string): string {
  if (explicit && explicit.trim() !== "") {
    return explicit.replace(/\/+$/, "");
  }
  const hostHeader = request.headers.get("host");
  const normalizedHost = normalizePortalHost(hostHeader);
  if (normalizedHost && resolvePortalHostRole(normalizedHost) === "public-jobs") {
    return `https://${normalizedHost}`;
  }
  return resolveCanonicalPublicJobOrigin();
}

async function resolveWorker(
  deps: Pick<WorkerReferralsApiDependencies, "resolveSession">,
  workerPortalEnabled: string | undefined,
): Promise<{ ok: true; worker: WorkerPortalSessionActor } | { ok: false; response: Response }> {
  const resolved = await resolveWorkerPortalSession({
    resolveSession: deps.resolveSession,
    enabledFlag: workerPortalEnabled,
  });
  if (!resolved.ok) {
    return { ok: false, response: referralError(resolved.code, resolved.status) };
  }
  return { ok: true, worker: resolved.worker };
}

async function resolveInternalStaff(
  deps: Pick<WorkerReferralsApiDependencies, "resolveSession">,
  directEntryApiEnabled: string | undefined,
): Promise<{ ok: true; actor: DirectEntryActor } | { ok: false; response: Response }> {
  if (directEntryApiEnabled !== "true") {
    return { ok: false, response: referralError("NOT_FOUND", 404) };
  }
  let session: DirectEntrySessionResult;
  try {
    session = await deps.resolveSession();
  } catch {
    return { ok: false, response: referralError("WORKER_REFERRAL_UNAVAILABLE", 503) };
  }
  if (!session.actor.ok) {
    if (session.actor.reason === "UNAUTHENTICATED") {
      return { ok: false, response: referralError("UNAUTHENTICATED", 401) };
    }
    if (session.actor.reason === "ACTOR_DISABLED") {
      return { ok: false, response: referralError("ACTOR_DISABLED", 403) };
    }
    return { ok: false, response: referralError("WORKER_REFERRAL_FORBIDDEN", 403) };
  }
  const actor = session.actor.actor;
  if (
    !actor ||
    actor.enabled !== true ||
    !isUuid(actor.auth_subject) ||
    !isUuid(actor.app_user_id) ||
    actor.worker_account !== undefined ||
    actor.partner_account !== undefined
  ) {
    return { ok: false, response: referralError("WORKER_REFERRAL_FORBIDDEN", 403) };
  }
  return { ok: true, actor };
}

export async function handleWorkerGetReferrals(
  request: Request,
  workerPortalEnabled: string | undefined,
  deps: WorkerReferralsApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return referralError("CLIENT_AUTHORITY_FIELD_FORBIDDEN", 400);
  }
  const workerRes = await resolveWorker(deps, workerPortalEnabled);
  if (!workerRes.ok) return workerRes.response;

  const url = parseUrl(request);
  if (!url) return referralError("WORKER_REFERRAL_INVALID_INPUT", 422);
  const query = parseWorkerReferralsListQuery(url);
  if (!query.ok) return referralError(query.code);

  const outcome = await deps.repository.getWorkerReferrals({
    auth_subject: workerRes.worker.auth_subject,
    app_user_id: workerRes.worker.app_user_id,
    limit: query.value.limit,
    offset: query.value.offset,
  });
  if (!outcome.ok) return referralError(outcome.code);

  return referralJson(
    {
      worker_account_id: outcome.data.worker_account_id,
      referral_code: outcome.data.referral_code,
      share_base_url: resolveShareBaseUrl(request, deps.shareBaseUrl),
      counts: outcome.data.counts,
      total: outcome.data.total,
      limit: outcome.data.limit,
      offset: outcome.data.offset,
      items: outcome.data.items,
      active_jobs: outcome.data.active_jobs,
    },
    200,
  );
}

export async function handleWorkerCreateReferral(
  request: Request,
  workerPortalEnabled: string | undefined,
  deps: WorkerReferralsApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return referralError("CLIENT_AUTHORITY_FIELD_FORBIDDEN", 400);
  }
  if (workerPortalEnabled !== "true") {
    return referralError("NOT_FOUND", 404);
  }
  if (!isSameOriginAuthRequest(request)) {
    return referralError("CSRF_REJECTED", 403);
  }
  const workerRes = await resolveWorker(deps, workerPortalEnabled);
  if (!workerRes.ok) return workerRes.response;

  const contentType =
    request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
  if (contentType !== "application/json") {
    return referralError("WORKER_REFERRAL_INVALID_INPUT", 400);
  }
  const bounded = await readBoundedMultipartBody(request, WORKER_REFERRAL_JSON_MAX_BYTES);
  if (!bounded.ok) {
    return referralError(
      bounded.kind === "too-large"
        ? "WORKER_REFERRAL_BODY_TOO_LARGE"
        : "WORKER_REFERRAL_INVALID_INPUT",
      bounded.kind === "too-large" ? 413 : 400,
    );
  }

  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bounded.bytes));
  } catch {
    return referralError("WORKER_REFERRAL_INVALID_INPUT", 400);
  }

  try {
    if (!validateClientBusinessPayload(body).ok) {
      return referralError("CLIENT_AUTHORITY_FIELD_FORBIDDEN", 400);
    }
  } catch {
    return referralError("WORKER_REFERRAL_INVALID_INPUT", 422);
  }

  const parsed = parseWorkerCreateReferralBody(body, request.headers.get("idempotency-key"));
  if (!parsed.ok) return referralError(parsed.code);

  const outcome = await deps.repository.createWorkerReferral({
    auth_subject: workerRes.worker.auth_subject,
    app_user_id: workerRes.worker.app_user_id,
    ...parsed.value,
  });
  if (!outcome.ok) return referralError(outcome.code);

  // Trigger #6 (fail-open): referral recorded
  if (!outcome.data.idempotent_replay && outcome.data.referral?.referral_id) {
    void notifyWorkerReferralMilestone({
      ref_id: outcome.data.referral.referral_id,
      milestone: "RECEIVED",
    }).catch(() => undefined);
  }

  return referralJson(outcome.data, outcome.data.idempotent_replay ? 200 : 201);
}

export async function handleBiListReferrals(
  request: Request,
  directEntryApiEnabled: string | undefined,
  deps: WorkerReferralsApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return referralError("CLIENT_AUTHORITY_FIELD_FORBIDDEN", 400);
  }
  const staffRes = await resolveInternalStaff(deps, directEntryApiEnabled);
  if (!staffRes.ok) return staffRes.response;

  const url = parseUrl(request);
  if (!url) return referralError("WORKER_REFERRAL_INVALID_INPUT", 422);
  const query = parseBiReferralsListQuery(url);
  if (!query.ok) return referralError(query.code);

  const outcome = await deps.repository.listBiReferrals({
    auth_subject: staffRes.actor.auth_subject,
    app_user_id: staffRes.actor.app_user_id,
    ...query.value,
  });
  if (!outcome.ok) return referralError(outcome.code);
  return referralJson(outcome.data, 200);
}
