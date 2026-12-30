import "server-only";

import { checkSameOriginRequest } from "../ai/gateway/http-guards.mjs";
import type { DirectEntrySessionResult } from "../auth/direct-entry-session-core.ts";
import { isUuid } from "../http/direct-entry-api-guard.ts";
import { extractClientIp } from "../portal/apply-rate-limit.ts";
import {
  resolveWorkerPortalSession,
  type WorkerPortalSessionActor,
} from "../worker-portal/session-context.ts";
import {
  WORKER_NOTIF_MAX_BODY_BYTES,
  isVietnamQuietHours,
  nextVietnamPromoSendTimeIso,
  parseCancelCampaignBody,
  parseCreateCampaignBody,
  parseDeleteWorkerPushDeviceRequest,
  parsePublishCampaignBody,
  parseTargetAudience,
  parseTestSendBody,
  parseTrackOpenBody,
  parseUpdateCampaignBody,
  parseUpsertWorkerPushDeviceBody,
  workerNotifHttpStatusForError,
  type WorkerNotifErrorCode,
} from "./contract.ts";
import {
  dispatchCampaignTestSend,
  scheduleCampaignDispatchInBackground,
  type WorkerNotifDispatcherDependencies,
} from "./dispatcher.ts";
import type { WorkerNotificationsRepository } from "./repository.ts";

const SECURITY_HEADERS = {
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
} as const;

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
  "x-worker-id",
  "x-worker-account-id",
] as const;

export type PublicRateLimiter = {
  check(key: string): { allowed: boolean; retryAfterSeconds: number };
};

export function createSimpleWindowRateLimiter(options: {
  windowMs?: number;
  maxRequests?: number;
} = {}): PublicRateLimiter {
  const windowMs = options.windowMs ?? 60_000;
  const maxRequests = options.maxRequests ?? 60;
  const hits = new Map<string, number[]>();

  return {
    check(key: string) {
      const now = Date.now();
      const cutoff = now - windowMs;
      const prev = hits.get(key) ?? [];
      const recent = prev.filter((ts) => ts > cutoff);
      if (recent.length >= maxRequests) {
        const retryAfterSeconds = Math.max(1, Math.ceil((recent[0] + windowMs - now) / 1000));
        hits.set(key, recent);
        return { allowed: false, retryAfterSeconds };
      }
      recent.push(now);
      hits.set(key, recent);
      if (hits.size > 5000) {
        for (const [k, v] of hits.entries()) {
          if (v.length === 0 || v[v.length - 1] <= cutoff) hits.delete(k);
        }
      }
      return { allowed: true, retryAfterSeconds: 0 };
    },
  };
}

export const defaultPublicNotifRateLimiter = createSimpleWindowRateLimiter({
  windowMs: 60_000,
  maxRequests: 60,
});

export type WorkerNotificationsApiDependencies = {
  repository: WorkerNotificationsRepository;
  resolveSession?: () => Promise<DirectEntrySessionResult>;
  rateLimiter?: PublicRateLimiter;
  dispatcherDeps?: WorkerNotifDispatcherDependencies;
  dispatchCampaignInBackground?: (campaignId: string) => void;
  now?: () => number;
};

function jsonResponse(body: unknown, status: number, extraHeaders?: Record<string, string>): Response {
  return Response.json(body, {
    status,
    headers: { ...SECURITY_HEADERS, ...extraHeaders },
  });
}

function fail(code: WorkerNotifErrorCode, status?: number): Response {
  return jsonResponse({ ok: false, code }, status ?? workerNotifHttpStatusForError(code));
}

function ok<T extends Record<string, unknown>>(payload: T, status = 200): Response {
  return jsonResponse({ ok: true, ...payload }, status);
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

async function readBoundedJson(
  request: Request,
  options: { optional?: boolean } = {},
): Promise<{ ok: true; value: unknown } | { ok: false; response: Response }> {
  const rawContentType = request.headers.get("content-type");
  const contentType = rawContentType?.split(";")[0]?.trim().toLowerCase() ?? "";

  if (options.optional && !rawContentType && !request.body) {
    return { ok: true, value: undefined };
  }
  if (contentType !== "application/json") {
    if (options.optional && contentType === "") {
      return { ok: true, value: undefined };
    }
    return { ok: false, response: fail("INVALID_JSON", 400) };
  }

  const declaredLength = request.headers.get("content-length");
  if (declaredLength !== null) {
    const trimmed = declaredLength.trim();
    if (!/^\d+$/.test(trimmed)) return { ok: false, response: fail("INVALID_JSON", 400) };
    if (Number(trimmed) > WORKER_NOTIF_MAX_BODY_BYTES) {
      return { ok: false, response: fail("PAYLOAD_TOO_LARGE", 413) };
    }
  }

  if (!request.body) {
    return options.optional
      ? { ok: true, value: undefined }
      : { ok: false, response: fail("INVALID_JSON", 400) };
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > WORKER_NOTIF_MAX_BODY_BYTES) {
        await reader.cancel();
        return { ok: false, response: fail("PAYLOAD_TOO_LARGE", 413) };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, response: fail("INVALID_JSON", 400) };
  } finally {
    reader.releaseLock();
  }

  if (total === 0) {
    return options.optional
      ? { ok: true, value: undefined }
      : { ok: false, response: fail("INVALID_JSON", 400) };
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    bytes.set(c, offset);
    offset += c.byteLength;
  }

  try {
    const decoded = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return { ok: true, value: JSON.parse(decoded) as unknown };
  } catch {
    return { ok: false, response: fail("INVALID_JSON", 400) };
  }
}

async function resolveOptionalWorkerAuthSubject(
  deps: Pick<WorkerNotificationsApiDependencies, "resolveSession">,
  workerPortalEnabled: string | undefined,
): Promise<string | null> {
  if (workerPortalEnabled !== "true" || !deps.resolveSession) return null;
  try {
    const session = await resolveWorkerPortalSession({
      resolveSession: deps.resolveSession,
      enabledFlag: workerPortalEnabled,
    });
    return session.ok ? session.worker.auth_subject : null;
  } catch {
    return null;
  }
}

async function resolveRequiredWorker(
  deps: Pick<WorkerNotificationsApiDependencies, "resolveSession">,
  workerPortalEnabled: string | undefined,
): Promise<{ ok: true; worker: WorkerPortalSessionActor } | { ok: false; response: Response }> {
  const res = await resolveWorkerPortalSession({
    resolveSession: deps.resolveSession,
    enabledFlag: workerPortalEnabled,
  });
  if (!res.ok) {
    return { ok: false, response: fail(res.code, res.status) };
  }
  return { ok: true, worker: res.worker };
}

async function resolveAdminActor(
  deps: Pick<WorkerNotificationsApiDependencies, "resolveSession">,
  directEntryEnabled: string | undefined,
): Promise<
  | { ok: true; auth_subject: string; app_user_id: string }
  | { ok: false; response: Response }
> {
  if (directEntryEnabled !== "true") {
    return { ok: false, response: fail("NOT_FOUND", 404) };
  }
  if (!deps.resolveSession) {
    return { ok: false, response: fail("WORKER_NOTIF_UNAVAILABLE", 503) };
  }
  let session: DirectEntrySessionResult;
  try {
    session = await deps.resolveSession();
  } catch {
    return { ok: false, response: fail("WORKER_NOTIF_UNAVAILABLE", 503) };
  }
  if (!session.actor.ok) {
    return {
      ok: false,
      response:
        session.actor.reason === "UNAUTHENTICATED"
          ? fail("UNAUTHENTICATED", 401)
          : fail("ACTOR_NOT_AVAILABLE", 403),
    };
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
    return { ok: false, response: fail("WORKER_NOTIF_FORBIDDEN", 403) };
  }
  return {
    ok: true,
    auth_subject: actor.auth_subject,
    app_user_id: actor.app_user_id,
  };
}

function parseIntParam(raw: string | null, fallback: number, min: number, max: number): number | null {
  if (raw === null || raw.trim() === "") return fallback;
  if (!/^\d+$/.test(raw.trim())) return null;
  const val = Number(raw.trim());
  if (!Number.isSafeInteger(val) || val < min || val > max) return null;
  return val;
}

// =============================================================================
// 1. PUBLIC ENDPOINTS (hrpartner.vn / x-ai.click)
// =============================================================================

export async function handlePutPublicPushDevice(
  request: Request,
  workerPortalEnabled: string | undefined,
  deps: WorkerNotificationsApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return fail("CLIENT_AUTHORITY_FIELD_FORBIDDEN", 400);
  }
  const ip = extractClientIp(request);
  const limit = (deps.rateLimiter ?? defaultPublicNotifRateLimiter).check(`push-put:${ip}`);
  if (!limit.allowed) {
    return jsonResponse(
      { ok: false, code: "RATE_LIMITED", retry_after_seconds: limit.retryAfterSeconds },
      429,
      { "Retry-After": String(limit.retryAfterSeconds) },
    );
  }

  const body = await readBoundedJson(request);
  if (!body.ok) return body.response;

  const parsed = parseUpsertWorkerPushDeviceBody(body.value);
  if (!parsed.ok) return fail(parsed.code);

  const authSubject = await resolveOptionalWorkerAuthSubject(deps, workerPortalEnabled);
  const res = await deps.repository.upsertDevice({
    ...parsed.value,
    auth_subject: authSubject,
  });
  if (!res.ok) return fail(res.code);
  return ok({ device: res.data }, 200);
}

export async function handleDeletePublicPushDevice(
  request: Request,
  deps: WorkerNotificationsApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return fail("CLIENT_AUTHORITY_FIELD_FORBIDDEN", 400);
  }
  const ip = extractClientIp(request);
  const limit = (deps.rateLimiter ?? defaultPublicNotifRateLimiter).check(`push-del:${ip}`);
  if (!limit.allowed) {
    return jsonResponse(
      { ok: false, code: "RATE_LIMITED", retry_after_seconds: limit.retryAfterSeconds },
      429,
      { "Retry-After": String(limit.retryAfterSeconds) },
    );
  }

  const url = parseUrl(request);
  if (!url) return fail("WORKER_NOTIF_INVALID_INPUT", 400);

  const body = await readBoundedJson(request, { optional: true });
  if (!body.ok) return body.response;

  const parsed = parseDeleteWorkerPushDeviceRequest(body.value, url.searchParams);
  if (!parsed.ok) return fail(parsed.code);

  const res = await deps.repository.deleteDevice(parsed.value);
  if (!res.ok) return fail(res.code);
  return ok({ device: res.data }, 200);
}

export async function handleGetPublicNotifications(
  request: Request,
  deps: WorkerNotificationsApiDependencies,
): Promise<Response> {
  const url = parseUrl(request);
  if (!url) return fail("WORKER_NOTIF_INVALID_INPUT", 400);

  const rawProvinceId = url.searchParams.get("province_id");
  let provinceId: string | null = null;
  if (rawProvinceId && rawProvinceId.trim() !== "") {
    if (!isUuid(rawProvinceId.trim())) return fail("WORKER_NOTIF_INVALID_INPUT", 400);
    provinceId = rawProvinceId.trim().toLowerCase();
  }

  const rawProvinceCode = url.searchParams.get("province_code")?.trim().toUpperCase() || null;
  const rawCategory = url.searchParams.get("category")?.trim().toUpperCase() || null;
  const limit = parseIntParam(url.searchParams.get("limit"), 20, 1, 50);
  const offset = parseIntParam(url.searchParams.get("offset"), 0, 0, 10000);
  if (limit === null || offset === null) {
    return fail("WORKER_NOTIF_INVALID_INPUT", 400);
  }

  const res = await deps.repository.listPublicFeed({
    province_id: provinceId,
    province_code: rawProvinceCode,
    category: rawCategory,
    limit,
    offset,
  });
  if (!res.ok) return fail(res.code);
  return ok({
    items: res.data.items,
    total: res.data.total,
    limit: res.data.limit,
    offset: res.data.offset,
  });
}

export async function handlePostTrackNotificationOpen(
  request: Request,
  campaignId: string,
  deps: WorkerNotificationsApiDependencies,
): Promise<Response> {
  if (!isUuid(campaignId)) {
    return fail("WORKER_NOTIF_INVALID_INPUT", 400);
  }
  const ip = extractClientIp(request);
  const limit = (deps.rateLimiter ?? defaultPublicNotifRateLimiter).check(`track-open:${ip}`);
  if (!limit.allowed) {
    return jsonResponse(
      { ok: false, code: "RATE_LIMITED", retry_after_seconds: limit.retryAfterSeconds },
      429,
      { "Retry-After": String(limit.retryAfterSeconds) },
    );
  }

  const body = await readBoundedJson(request);
  if (!body.ok) return body.response;

  const parsed = parseTrackOpenBody(body.value);
  if (!parsed.ok) return fail(parsed.code);

  const res = await deps.repository.trackOpen({
    campaign_id: campaignId.toLowerCase(),
    device_id: parsed.value.device_id,
  });
  if (!res.ok) return fail(res.code);
  return ok(res.data, 200);
}

// =============================================================================
// 2. WORKER PERSONAL INBOX ENDPOINTS (hrpartner.vn, Worker Portal Session)
// =============================================================================

export async function handleGetWorkerNotifications(
  request: Request,
  workerPortalEnabled: string | undefined,
  deps: WorkerNotificationsApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return fail("CLIENT_AUTHORITY_FIELD_FORBIDDEN", 400);
  }
  const workerRes = await resolveRequiredWorker(deps, workerPortalEnabled);
  if (!workerRes.ok) return workerRes.response;

  const url = parseUrl(request);
  if (!url) return fail("WORKER_NOTIF_INVALID_INPUT", 400);

  const unreadOnly = url.searchParams.get("unread_only") === "true";
  const limit = parseIntParam(url.searchParams.get("limit"), 20, 1, 50);
  const offset = parseIntParam(url.searchParams.get("offset"), 0, 0, 10000);
  if (limit === null || offset === null) {
    return fail("WORKER_NOTIF_INVALID_INPUT", 400);
  }

  const res = await deps.repository.listWorkerInbox({
    auth_subject: workerRes.worker.auth_subject,
    unread_only: unreadOnly,
    limit,
    offset,
  });
  if (!res.ok) return fail(res.code);
  return ok({
    items: res.data.items,
    unread_count: res.data.unread_count,
    total: res.data.total,
    limit: res.data.limit,
    offset: res.data.offset,
  });
}

export async function handlePostWorkerNotificationRead(
  request: Request,
  notificationId: string,
  workerPortalEnabled: string | undefined,
  deps: WorkerNotificationsApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return fail("CLIENT_AUTHORITY_FIELD_FORBIDDEN", 400);
  }
  if (workerPortalEnabled !== "true") {
    return fail("NOT_FOUND", 404);
  }
  const origin = checkSameOriginRequest({
    origin: request.headers.get("origin"),
    host: request.headers.get("host"),
    secFetchSite: request.headers.get("sec-fetch-site"),
  });
  if (!origin.ok) return fail("CSRF_REJECTED", 403);

  if (!isUuid(notificationId)) {
    return fail("WORKER_NOTIF_INVALID_INPUT", 400);
  }

  const workerRes = await resolveRequiredWorker(deps, workerPortalEnabled);
  if (!workerRes.ok) return workerRes.response;

  const res = await deps.repository.markRead({
    auth_subject: workerRes.worker.auth_subject,
    notification_id: notificationId.toLowerCase(),
  });
  if (!res.ok) return fail(res.code);
  return ok(res.data, 200);
}

export async function handlePostWorkerNotificationsReadAll(
  request: Request,
  workerPortalEnabled: string | undefined,
  deps: WorkerNotificationsApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return fail("CLIENT_AUTHORITY_FIELD_FORBIDDEN", 400);
  }
  if (workerPortalEnabled !== "true") {
    return fail("NOT_FOUND", 404);
  }
  const origin = checkSameOriginRequest({
    origin: request.headers.get("origin"),
    host: request.headers.get("host"),
    secFetchSite: request.headers.get("sec-fetch-site"),
  });
  if (!origin.ok) return fail("CSRF_REJECTED", 403);

  const workerRes = await resolveRequiredWorker(deps, workerPortalEnabled);
  if (!workerRes.ok) return workerRes.response;

  const res = await deps.repository.markAllRead({
    auth_subject: workerRes.worker.auth_subject,
  });
  if (!res.ok) return fail(res.code);
  return ok(res.data, 200);
}

// =============================================================================
// 3. BI ADMIN CMS ENDPOINTS (bi.hrpartner.vn ONLY, Staff RBAC)
// =============================================================================

export async function handleAdminListCampaigns(
  request: Request,
  directEntryEnabled: string | undefined,
  deps: WorkerNotificationsApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return fail("CLIENT_AUTHORITY_FIELD_FORBIDDEN", 400);
  }
  const actor = await resolveAdminActor(deps, directEntryEnabled);
  if (!actor.ok) return actor.response;

  const url = parseUrl(request);
  if (!url) return fail("WORKER_NOTIF_INVALID_INPUT", 400);

  const mode = url.searchParams.get("mode")?.trim().toLowerCase() ?? "";
  if (mode === "hot-jobs") {
    const q = url.searchParams.get("q")?.trim() || null;
    const rawProvinceId = url.searchParams.get("province_id")?.trim() || null;
    if (rawProvinceId && !isUuid(rawProvinceId)) {
      return fail("WORKER_NOTIF_INVALID_INPUT", 400);
    }
    const limit = parseIntParam(url.searchParams.get("limit"), 20, 1, 50);
    if (limit === null) return fail("WORKER_NOTIF_INVALID_INPUT", 400);
    const hotJobs = await deps.repository.adminSearchHotJobs({
      ...actor,
      q,
      province_id: rawProvinceId?.toLowerCase() ?? null,
      limit,
    });
    if (!hotJobs.ok) return fail(hotJobs.code);
    return ok({ items: hotJobs.data.items });
  }

  if (mode === "filter-options") {
    const opts = await deps.repository.adminListFilterOptions(actor);
    if (!opts.ok) return fail(opts.code);
    return ok({
      provinces: opts.data.provinces,
      projects: opts.data.projects,
    });
  }

  const q = url.searchParams.get("q")?.trim() || null;
  const status = url.searchParams.get("status")?.trim().toUpperCase() || null;
  const category = url.searchParams.get("category")?.trim().toUpperCase() || null;
  const limit = parseIntParam(url.searchParams.get("limit"), 20, 1, 100);
  const offset = parseIntParam(url.searchParams.get("offset"), 0, 0, 100000);
  if (limit === null || offset === null) {
    return fail("WORKER_NOTIF_INVALID_INPUT", 400);
  }

  const includeMeta = url.searchParams.get("include_meta") === "true";
  const [listRes, metaRes] = await Promise.all([
    deps.repository.adminListCampaigns({
      ...actor,
      q,
      status,
      category,
      limit,
      offset,
    }),
    includeMeta ? deps.repository.adminListFilterOptions(actor) : Promise.resolve(null),
  ]);

  if (!listRes.ok) return fail(listRes.code);
  const nowMs = deps.now?.() ?? Date.now();
  return ok({
    items: listRes.data.items,
    summary: listRes.data.summary,
    total: listRes.data.total,
    limit: listRes.data.limit,
    offset: listRes.data.offset,
    quiet_hours: {
      is_active: isVietnamQuietHours(nowMs),
      window_label: "21:30 - 07:30 (GMT+7)",
      next_allowed_at: nextVietnamPromoSendTimeIso(nowMs),
    },
    ...(metaRes && metaRes.ok ? { filter_options: metaRes.data } : {}),
  });
}

export async function handleAdminCreateCampaign(
  request: Request,
  directEntryEnabled: string | undefined,
  deps: WorkerNotificationsApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return fail("CLIENT_AUTHORITY_FIELD_FORBIDDEN", 400);
  }
  if (directEntryEnabled !== "true") return fail("NOT_FOUND", 404);
  const origin = checkSameOriginRequest({
    origin: request.headers.get("origin"),
    host: request.headers.get("host"),
    secFetchSite: request.headers.get("sec-fetch-site"),
  });
  if (!origin.ok) return fail("CSRF_REJECTED", 403);

  const actor = await resolveAdminActor(deps, directEntryEnabled);
  if (!actor.ok) return actor.response;

  const body = await readBoundedJson(request);
  if (!body.ok) return body.response;

  const parsed = parseCreateCampaignBody(body.value, request.headers.get("idempotency-key"));
  if (!parsed.ok) return fail(parsed.code);

  const res = await deps.repository.adminCreateCampaign({
    ...actor,
    payload: parsed.value,
  });
  if (!res.ok) return fail(res.code);
  return ok(
    { replayed: res.data.replayed, campaign: res.data.campaign },
    res.data.replayed ? 200 : 201,
  );
}

export async function handleAdminGetCampaign(
  request: Request,
  campaignId: string,
  directEntryEnabled: string | undefined,
  deps: WorkerNotificationsApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return fail("CLIENT_AUTHORITY_FIELD_FORBIDDEN", 400);
  }
  if (!isUuid(campaignId)) return fail("WORKER_NOTIF_INVALID_INPUT", 400);

  const actor = await resolveAdminActor(deps, directEntryEnabled);
  if (!actor.ok) return actor.response;

  const res = await deps.repository.adminGetCampaign({
    ...actor,
    campaign_id: campaignId.toLowerCase(),
  });
  if (!res.ok) return fail(res.code);
  return ok({ campaign: res.data }, 200);
}

export async function handleAdminPatchCampaign(
  request: Request,
  campaignId: string,
  directEntryEnabled: string | undefined,
  deps: WorkerNotificationsApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return fail("CLIENT_AUTHORITY_FIELD_FORBIDDEN", 400);
  }
  if (directEntryEnabled !== "true") return fail("NOT_FOUND", 404);
  const origin = checkSameOriginRequest({
    origin: request.headers.get("origin"),
    host: request.headers.get("host"),
    secFetchSite: request.headers.get("sec-fetch-site"),
  });
  if (!origin.ok) return fail("CSRF_REJECTED", 403);
  if (!isUuid(campaignId)) return fail("WORKER_NOTIF_INVALID_INPUT", 400);

  const actor = await resolveAdminActor(deps, directEntryEnabled);
  if (!actor.ok) return actor.response;

  const body = await readBoundedJson(request);
  if (!body.ok) return body.response;

  const parsed = parseUpdateCampaignBody(body.value);
  if (!parsed.ok) return fail(parsed.code);

  const res = await deps.repository.adminUpdateCampaign({
    ...actor,
    campaign_id: campaignId.toLowerCase(),
    payload: parsed.value,
  });
  if (!res.ok) return fail(res.code);
  return ok({ campaign: res.data }, 200);
}

export async function handleAdminEstimateAudience(
  request: Request,
  directEntryEnabled: string | undefined,
  deps: WorkerNotificationsApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return fail("CLIENT_AUTHORITY_FIELD_FORBIDDEN", 400);
  }
  if (directEntryEnabled !== "true") return fail("NOT_FOUND", 404);
  const origin = checkSameOriginRequest({
    origin: request.headers.get("origin"),
    host: request.headers.get("host"),
    secFetchSite: request.headers.get("sec-fetch-site"),
  });
  if (!origin.ok) return fail("CSRF_REJECTED", 403);

  const actor = await resolveAdminActor(deps, directEntryEnabled);
  if (!actor.ok) return actor.response;

  const body = await readBoundedJson(request);
  if (!body.ok) return body.response;

  const rawAudience =
    body.value && typeof body.value === "object" && !Array.isArray(body.value) && "target_audience" in body.value
      ? (body.value as Record<string, unknown>).target_audience
      : body.value;
  const parsed = parseTargetAudience(rawAudience);
  if (!parsed.ok) return fail(parsed.code);

  const res = await deps.repository.adminEstimateAudience({
    ...actor,
    target_audience: parsed.value,
  });
  if (!res.ok) return fail(res.code);
  return ok({ estimate: res.data }, 200);
}

export async function handleAdminTestSendCampaign(
  request: Request,
  campaignId: string,
  directEntryEnabled: string | undefined,
  deps: WorkerNotificationsApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return fail("CLIENT_AUTHORITY_FIELD_FORBIDDEN", 400);
  }
  if (directEntryEnabled !== "true") return fail("NOT_FOUND", 404);
  const origin = checkSameOriginRequest({
    origin: request.headers.get("origin"),
    host: request.headers.get("host"),
    secFetchSite: request.headers.get("sec-fetch-site"),
  });
  if (!origin.ok) return fail("CSRF_REJECTED", 403);
  if (!isUuid(campaignId)) return fail("WORKER_NOTIF_INVALID_INPUT", 400);

  const actor = await resolveAdminActor(deps, directEntryEnabled);
  if (!actor.ok) return actor.response;

  const body = await readBoundedJson(request, { optional: true });
  if (!body.ok) return body.response;
  const parsed = parseTestSendBody(body.value);
  if (!parsed.ok) return fail(parsed.code);

  const campaignRes = await deps.repository.adminGetCampaign({
    ...actor,
    campaign_id: campaignId.toLowerCase(),
  });
  if (!campaignRes.ok) return fail(campaignRes.code);

  let devices = [];
  if (parsed.value.push_token && parsed.value.platform) {
    devices = [
      {
        device_registration_id: "00000000-0000-4000-8000-000000000000",
        platform: parsed.value.platform,
        device_id: parsed.value.device_id ?? "manual-test-device",
        push_token: parsed.value.push_token,
        apns_environment: parsed.value.apns_environment,
      },
    ];
  } else {
    const devRes = await deps.repository.listTestDevices({
      ...actor,
      device_id: parsed.value.device_id,
    });
    if (!devRes.ok) return fail(devRes.code);
    devices = devRes.data.devices;
  }

  if (devices.length === 0) {
    return fail("WORKER_NOTIF_NO_TEST_DEVICE", 400);
  }

  const sendResult = await dispatchCampaignTestSend(
    { campaign: campaignRes.data, devices },
    {
      ...deps.dispatcherDeps,
      repository: deps.repository,
    },
  );
  return ok({ delivery: sendResult, target_device_count: devices.length }, 200);
}

export async function handleAdminPublishCampaign(
  request: Request,
  campaignId: string,
  directEntryEnabled: string | undefined,
  deps: WorkerNotificationsApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return fail("CLIENT_AUTHORITY_FIELD_FORBIDDEN", 400);
  }
  if (directEntryEnabled !== "true") return fail("NOT_FOUND", 404);
  const origin = checkSameOriginRequest({
    origin: request.headers.get("origin"),
    host: request.headers.get("host"),
    secFetchSite: request.headers.get("sec-fetch-site"),
  });
  if (!origin.ok) return fail("CSRF_REJECTED", 403);
  if (!isUuid(campaignId)) return fail("WORKER_NOTIF_INVALID_INPUT", 400);

  const actor = await resolveAdminActor(deps, directEntryEnabled);
  if (!actor.ok) return actor.response;

  const body = await readBoundedJson(request);
  if (!body.ok) return body.response;
  const parsed = parsePublishCampaignBody(body.value);
  if (!parsed.ok) return fail(parsed.code);

  const nowMs = deps.now?.() ?? Date.now();
  let effectiveScheduledAt = parsed.value.scheduled_at;
  let quietHoursDeferred = false;

  // Enforce quiet hours (21:30 - 07:30 GMT+7) for promo campaigns unless bypass_quiet_hours is explicitly set
  if (!effectiveScheduledAt && !parsed.value.bypass_quiet_hours && isVietnamQuietHours(nowMs)) {
    effectiveScheduledAt = nextVietnamPromoSendTimeIso(nowMs);
    quietHoursDeferred = true;
  }

  const res = await deps.repository.adminPublishCampaign({
    ...actor,
    campaign_id: campaignId.toLowerCase(),
    expected_version: parsed.value.expected_version,
    scheduled_at: effectiveScheduledAt,
  });
  if (!res.ok) return fail(res.code);

  if (res.data.mode === "SENDING") {
    if (deps.dispatchCampaignInBackground) {
      deps.dispatchCampaignInBackground(campaignId.toLowerCase());
    } else {
      scheduleCampaignDispatchInBackground(campaignId.toLowerCase(), {
        ...deps.dispatcherDeps,
        repository: deps.repository,
      });
    }
  }

  return ok(
    {
      mode: res.data.mode,
      quiet_hours_deferred: quietHoursDeferred,
      enqueued_count: res.data.enqueued_count,
      skipped_cap_count: res.data.skipped_cap_count,
      campaign: res.data.campaign,
    },
    200,
  );
}

export async function handleAdminCancelCampaign(
  request: Request,
  campaignId: string,
  directEntryEnabled: string | undefined,
  deps: WorkerNotificationsApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return fail("CLIENT_AUTHORITY_FIELD_FORBIDDEN", 400);
  }
  if (directEntryEnabled !== "true") return fail("NOT_FOUND", 404);
  const origin = checkSameOriginRequest({
    origin: request.headers.get("origin"),
    host: request.headers.get("host"),
    secFetchSite: request.headers.get("sec-fetch-site"),
  });
  if (!origin.ok) return fail("CSRF_REJECTED", 403);
  if (!isUuid(campaignId)) return fail("WORKER_NOTIF_INVALID_INPUT", 400);

  const actor = await resolveAdminActor(deps, directEntryEnabled);
  if (!actor.ok) return actor.response;

  const body = await readBoundedJson(request);
  if (!body.ok) return body.response;
  const parsed = parseCancelCampaignBody(body.value);
  if (!parsed.ok) return fail(parsed.code);

  const res = await deps.repository.adminCancelCampaign({
    ...actor,
    campaign_id: campaignId.toLowerCase(),
    expected_version: parsed.value.expected_version,
  });
  if (!res.ok) return fail(res.code);
  return ok({ campaign: res.data }, 200);
}
