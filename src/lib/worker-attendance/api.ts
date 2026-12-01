import "server-only";

import { createHash } from "node:crypto";
import { checkSameOriginRequest } from "../ai/gateway/http-guards.mjs";
import type { DirectEntrySessionResult } from "../auth/direct-entry-session-core.ts";
import type { DirectEntryActor } from "../auth/direct-entry-v2.ts";
import { isUuid } from "../http/direct-entry-api-guard.ts";
import {
  resolveWorkerPortalSession,
  type WorkerPortalSessionActor,
} from "../worker-portal/session-context.ts";
import { confirmWorkerAttendanceIntent } from "./confirm-service.ts";
import type { WorkerAttendanceRepository } from "./repository.ts";
import {
  stagingPhotoObjectKey,
  WORKER_ATTENDANCE_PHOTO_MAX_BYTES,
  WORKER_ATTENDANCE_PHOTO_MIME_TYPES,
  type WorkerAttendancePhotoMimeType,
  type WorkerAttendanceStorage,
} from "./storage.ts";

const WORKER_ATTENDANCE_SECURITY_HEADERS = {
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
} as const;

const DISALLOWED_AUTHORITY_HEADERS = [
  "x-worker-account-id",
  "x-auth-subject",
  "x-app-user-id",
  "x-session-id",
  "x-client-time",
] as const;

const MAX_BODY_BYTES = 16 * 1024;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export type WorkerAttendanceApiDependencies = {
  resolveSession(): Promise<DirectEntrySessionResult>;
  repository: WorkerAttendanceRepository;
  storage: WorkerAttendanceStorage;
  policy?: {
    photo_required?: boolean;
    max_accuracy_meters?: number;
    max_gps_age_seconds?: number;
    max_shift_hours?: number;
  };
};

function attJson(body: unknown, status: number): Response {
  return Response.json(body, {
    status,
    headers: WORKER_ATTENDANCE_SECURITY_HEADERS,
  });
}

function attFail(code: string, status: number): Response {
  return attJson({ ok: false, code }, status);
}

function attOk(payload: Record<string, unknown>, status = 200): Response {
  return attJson({ ok: true, ...payload }, status);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function checkWorkerAttendanceGuards(
  request: Request,
  enabledFlags: {
    workerPortalEnabled?: string | undefined;
    workerAttendanceEnabled?: string | undefined;
    directEntryApiEnabled?: string | undefined;
    adminSurface?: boolean;
  },
  options: { requireSameOrigin?: boolean } = {},
): Response | null {
  const featureOn = enabledFlags.adminSurface
    ? enabledFlags.directEntryApiEnabled === "true" &&
      enabledFlags.workerAttendanceEnabled === "true"
    : enabledFlags.workerPortalEnabled === "true" &&
      enabledFlags.workerAttendanceEnabled === "true";

  if (!featureOn) {
    return attFail("NOT_FOUND", 404);
  }

  if (options.requireSameOrigin) {
    const origin = checkSameOriginRequest({
      origin: request.headers.get("origin"),
      host: request.headers.get("host"),
      secFetchSite: request.headers.get("sec-fetch-site"),
    });
    if (!origin.ok) {
      return attFail("CSRF_REJECTED", 403);
    }
  }

  for (const name of DISALLOWED_AUTHORITY_HEADERS) {
    if (request.headers.get(name) !== null) {
      return attFail("CLIENT_AUTHORITY_FIELD_FORBIDDEN", 400);
    }
  }

  return null;
}

async function readJsonBody(
  request: Request,
  allowEmpty = false,
): Promise<{ ok: true; value: Record<string, unknown> } | { ok: false; response: Response }> {
  if (!request.body && allowEmpty) {
    return { ok: true, value: {} };
  }
  const contentType = request.headers
    .get("content-type")
    ?.split(";")[0]
    ?.trim()
    .toLowerCase();
  if (contentType !== "application/json") {
    return {
      ok: false,
      response: attFail("WORKER_ATTENDANCE_INVALID", 400),
    };
  }
  const lenHeader = request.headers.get("content-length");
  if (lenHeader !== null) {
    const trimmed = lenHeader.trim();
    if (!/^\d+$/.test(trimmed) || Number(trimmed) > MAX_BODY_BYTES) {
      return {
        ok: false,
        response: attFail("WORKER_ATTENDANCE_INVALID", 400),
      };
    }
  }
  if (!request.body) {
    return {
      ok: false,
      response: attFail("WORKER_ATTENDANCE_INVALID", 400),
    };
  }
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_BODY_BYTES) {
        await reader.cancel();
        return {
          ok: false,
          response: attFail("WORKER_ATTENDANCE_INVALID", 400),
        };
      }
      chunks.push(value);
    }
    if (total === 0 && allowEmpty) {
      return { ok: true, value: {} };
    }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    const parsed: unknown = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(merged),
    );
    if (!isRecord(parsed)) {
      return {
        ok: false,
        response: attFail("WORKER_ATTENDANCE_INVALID", 400),
      };
    }
    return { ok: true, value: parsed };
  } catch {
    return {
      ok: false,
      response: attFail("WORKER_ATTENDANCE_INVALID", 400),
    };
  } finally {
    reader.releaseLock();
  }
}

async function resolveWorkerActorWithSession(
  deps: Pick<WorkerAttendanceApiDependencies, "resolveSession">,
  workerPortalEnabled: string | undefined,
): Promise<
  | {
      ok: true;
      worker: WorkerPortalSessionActor & { session_id: string };
    }
  | { ok: false; response: Response }
> {
  const resolved = await resolveWorkerPortalSession({
    resolveSession: deps.resolveSession,
    enabledFlag: workerPortalEnabled,
  });
  if (!resolved.ok) {
    return {
      ok: false,
      response: attFail(resolved.code, resolved.status),
    };
  }
  if (!resolved.worker.session_id || !isUuid(resolved.worker.session_id)) {
    return {
      ok: false,
      response: attFail("UNAUTHENTICATED", 401),
    };
  }
  return {
    ok: true,
    worker: {
      ...resolved.worker,
      session_id: resolved.worker.session_id,
    },
  };
}

async function resolveInternalHrOrPmActor(
  deps: Pick<WorkerAttendanceApiDependencies, "resolveSession">,
): Promise<
  | { ok: true; actor: DirectEntryActor }
  | { ok: false; response: Response }
> {
  let session: DirectEntrySessionResult;
  try {
    session = await deps.resolveSession();
  } catch {
    return { ok: false, response: attFail("WORKER_ATTENDANCE_UNAVAILABLE", 503) };
  }
  if (!session.actor.ok) {
    if (session.actor.reason === "UNAUTHENTICATED") {
      return { ok: false, response: attFail("UNAUTHENTICATED", 401) };
    }
    if (session.actor.reason === "ACTOR_DISABLED") {
      return { ok: false, response: attFail("ACTOR_DISABLED", 403) };
    }
    return { ok: false, response: attFail("WORKER_ATTENDANCE_ACCESS_DENIED", 403) };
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
    return { ok: false, response: attFail("WORKER_ATTENDANCE_ACCESS_DENIED", 403) };
  }
  return { ok: true, actor };
}

function isPhotoMime(value: unknown): value is WorkerAttendancePhotoMimeType {
  return (
    typeof value === "string" &&
    (WORKER_ATTENDANCE_PHOTO_MIME_TYPES as readonly string[]).includes(value)
  );
}

/* ---------- 1. GET /api/worker/attendance/context ---------- */

export async function handleWorkerAttendanceGetContext(
  request: Request,
  flags: {
    workerPortalEnabled?: string | undefined;
    workerAttendanceEnabled?: string | undefined;
  },
  deps: Pick<
    WorkerAttendanceApiDependencies,
    "resolveSession" | "repository" | "policy"
  >,
): Promise<Response> {
  const guard = checkWorkerAttendanceGuards(request, flags);
  if (guard) return guard;

  const auth = await resolveWorkerActorWithSession(
    deps,
    flags.workerPortalEnabled,
  );
  if (!auth.ok) return auth.response;

  const maxShiftHours = deps.policy?.max_shift_hours ?? 16;
  const maxAccuracy = deps.policy?.max_accuracy_meters ?? 50;
  const maxGpsAge = deps.policy?.max_gps_age_seconds ?? 60;
  const photoRequired = deps.policy?.photo_required ?? true;

  const out = await deps.repository.getContext({
    auth_subject: auth.worker.auth_subject,
    app_user_id: auth.worker.app_user_id,
    session_id: auth.worker.session_id,
    max_shift_hours: maxShiftHours,
  });
  if (!out.ok) {
    return attFail(out.code, out.status);
  }

  return attOk({
    ...out.data,
    h_max_hours: maxShiftHours,
    photo_required: photoRequired,
    gps_policy: {
      max_radius_meters: 200,
      max_accuracy_meters: maxAccuracy,
      max_gps_age_seconds: maxGpsAge,
    },
  });
}

/* ---------- 2. POST /api/worker/attendance/intents ---------- */

export async function handleWorkerAttendanceReserveIntent(
  request: Request,
  flags: {
    workerPortalEnabled?: string | undefined;
    workerAttendanceEnabled?: string | undefined;
  },
  deps: WorkerAttendanceApiDependencies,
): Promise<Response> {
  const guard = checkWorkerAttendanceGuards(request, flags, {
    requireSameOrigin: true,
  });
  if (guard) return guard;

  const auth = await resolveWorkerActorWithSession(
    deps,
    flags.workerPortalEnabled,
  );
  if (!auth.ok) return auth.response;

  const bodyRes = await readJsonBody(request, false);
  if (!bodyRes.ok) return bodyRes.response;
  const body = bodyRes.value;

  const clientRequestId = body.client_request_id;
  const punchType = body.punch_type;
  const entryId = body.entry_id === undefined ? null : body.entry_id;
  const pairedCheckinId =
    body.paired_checkin_id === undefined ? null : body.paired_checkin_id;
  const latitude = body.latitude;
  const longitude = body.longitude;
  const accuracyMeters = body.accuracy_meters;
  const gpsCapturedAt = body.gps_captured_at;

  if (
    !isUuid(clientRequestId) ||
    (punchType !== "CHECK_IN" && punchType !== "CHECK_OUT") ||
    (entryId !== null && !isUuid(entryId)) ||
    (pairedCheckinId !== null && !isUuid(pairedCheckinId)) ||
    typeof latitude !== "number" ||
    !Number.isFinite(latitude) ||
    typeof longitude !== "number" ||
    !Number.isFinite(longitude) ||
    typeof accuracyMeters !== "number" ||
    !Number.isFinite(accuracyMeters) ||
    typeof gpsCapturedAt !== "string" ||
    Number.isNaN(Date.parse(gpsCapturedAt))
  ) {
    return attFail("WORKER_ATTENDANCE_INVALID", 400);
  }

  const photoRequired = deps.policy?.photo_required ?? true;
  let stagingKey: string | null = null;
  let storageBucket: string | null = null;
  let photoSha256: string | null = null;
  let photoSizeBytes: number | null = null;
  let photoMimeType: WorkerAttendancePhotoMimeType | null = null;

  if (photoRequired) {
    if (!deps.storage.available()) {
      return attFail("WORKER_ATTENDANCE_STORAGE_UNAVAILABLE", 503);
    }
    const env = deps.storage.environment();
    storageBucket = deps.storage.bucket();
    if (!env || !storageBucket) {
      return attFail("WORKER_ATTENDANCE_STORAGE_UNAVAILABLE", 503);
    }
    if (
      typeof body.photo_sha256 !== "string" ||
      !SHA256_HEX_RE.test(body.photo_sha256) ||
      typeof body.photo_size_bytes !== "number" ||
      !Number.isSafeInteger(body.photo_size_bytes) ||
      body.photo_size_bytes < 1 ||
      body.photo_size_bytes > WORKER_ATTENDANCE_PHOTO_MAX_BYTES ||
      !isPhotoMime(body.photo_mime_type)
    ) {
      return attFail("WORKER_ATTENDANCE_PHOTO_METADATA_INVALID", 400);
    }
    photoSha256 = body.photo_sha256;
    photoSizeBytes = body.photo_size_bytes;
    photoMimeType = body.photo_mime_type;
    stagingKey = stagingPhotoObjectKey(
      env,
      auth.worker.worker_account_id,
      clientRequestId,
      photoMimeType,
    );
  }

  const fingerprint = createHash("sha256")
    .update(
      JSON.stringify({
        punch_type: punchType,
        entry_id: entryId,
        paired_checkin_id: pairedCheckinId,
        latitude,
        longitude,
        accuracy_meters: accuracyMeters,
        gps_captured_at: gpsCapturedAt,
        photo_sha256: photoSha256,
        photo_size_bytes: photoSizeBytes,
        photo_mime_type: photoMimeType,
      }),
    )
    .digest("hex");

  const reserved = await deps.repository.reserveIntent({
    auth_subject: auth.worker.auth_subject,
    app_user_id: auth.worker.app_user_id,
    session_id: auth.worker.session_id,
    entry_id: entryId,
    punch_type: punchType,
    paired_checkin_id: pairedCheckinId,
    client_request_id: clientRequestId,
    request_fingerprint: fingerprint,
    latitude,
    longitude,
    accuracy_meters: accuracyMeters,
    gps_captured_at: gpsCapturedAt,
    photo_required: photoRequired,
    photo_storage_key: stagingKey,
    photo_sha256: photoSha256,
    photo_size_bytes: photoSizeBytes,
    photo_mime_type: photoMimeType,
    storage_bucket: storageBucket,
    max_accuracy_m: deps.policy?.max_accuracy_meters ?? 50,
    max_gps_age_s: deps.policy?.max_gps_age_seconds ?? 60,
    max_shift_hours: deps.policy?.max_shift_hours ?? 16,
  });

  if (!reserved.ok) {
    return attFail(reserved.code, reserved.status);
  }

  const action = reserved.data.action;
  if (action === "UPLOAD_PHOTO_REQUIRED" || action === "REPLAY_RESERVED") {
    const keyToSign = reserved.data.photo_storage_key;
    if (
      typeof keyToSign !== "string" ||
      !photoMimeType ||
      photoSizeBytes === null
    ) {
      return attFail("WORKER_ATTENDANCE_STORAGE_UNAVAILABLE", 503);
    }
    const upload = await deps.storage.createStagingUploadUrl({
      storage_key: keyToSign,
      mime_type: photoMimeType,
      size_bytes: photoSizeBytes,
    });
    return attOk(
      {
        ...reserved.data,
        upload,
      },
      action === "UPLOAD_PHOTO_REQUIRED" ? 201 : 200,
    );
  }

  return attOk(reserved.data, 200);
}

/* ---------- 3. POST /api/worker/attendance/intents/:intentId/confirm ---------- */

export async function handleWorkerAttendanceConfirmIntent(
  request: Request,
  intentId: string,
  flags: {
    workerPortalEnabled?: string | undefined;
    workerAttendanceEnabled?: string | undefined;
  },
  deps: Pick<
    WorkerAttendanceApiDependencies,
    "resolveSession" | "repository" | "storage"
  >,
): Promise<Response> {
  const guard = checkWorkerAttendanceGuards(request, flags, {
    requireSameOrigin: true,
  });
  if (guard) return guard;

  if (!isUuid(intentId)) {
    return attFail("WORKER_ATTENDANCE_INVALID", 400);
  }

  const auth = await resolveWorkerActorWithSession(
    deps,
    flags.workerPortalEnabled,
  );
  if (!auth.ok) return auth.response;

  const outcome = await confirmWorkerAttendanceIntent({
    repository: deps.repository,
    storage: deps.storage,
    auth_subject: auth.worker.auth_subject,
    app_user_id: auth.worker.app_user_id,
    session_id: auth.worker.session_id,
    intent_id: intentId,
  });

  if (!outcome.ok) {
    return attFail(outcome.code, outcome.status);
  }

  return attOk(
    outcome.data,
    outcome.data.action === "CONFIRMED" ? 201 : 200,
  );
}

/* ---------- 4. POST /api/worker/attendance/intents/:intentId/abort ---------- */

export async function handleWorkerAttendanceAbortIntent(
  request: Request,
  intentId: string,
  flags: {
    workerPortalEnabled?: string | undefined;
    workerAttendanceEnabled?: string | undefined;
  },
  deps: Pick<
    WorkerAttendanceApiDependencies,
    "resolveSession" | "repository"
  >,
): Promise<Response> {
  const guard = checkWorkerAttendanceGuards(request, flags, {
    requireSameOrigin: true,
  });
  if (guard) return guard;

  if (!isUuid(intentId)) {
    return attFail("WORKER_ATTENDANCE_INVALID", 400);
  }

  const auth = await resolveWorkerActorWithSession(
    deps,
    flags.workerPortalEnabled,
  );
  if (!auth.ok) return auth.response;

  const bodyRes = await readJsonBody(request, true);
  if (!bodyRes.ok) return bodyRes.response;

  const rawReason = bodyRes.value.reason;
  const reason =
    typeof rawReason === "string" && rawReason.trim() !== ""
      ? rawReason.trim().slice(0, 120)
      : "CLIENT_ABORTED";

  const out = await deps.repository.abortIntent({
    auth_subject: auth.worker.auth_subject,
    app_user_id: auth.worker.app_user_id,
    session_id: auth.worker.session_id,
    intent_id: intentId,
    reason,
  });
  if (!out.ok) {
    return attFail(out.code, out.status);
  }
  return attOk(out.data, 200);
}

/* ---------- 5. GET /api/worker-attendance/reconciliation ---------- */

export async function handleWorkerAttendanceReconciliationList(
  request: Request,
  flags: {
    directEntryApiEnabled?: string | undefined;
    workerAttendanceEnabled?: string | undefined;
  },
  deps: Pick<
    WorkerAttendanceApiDependencies,
    "resolveSession" | "repository" | "policy"
  >,
): Promise<Response> {
  const guard = checkWorkerAttendanceGuards(request, {
    ...flags,
    adminSurface: true,
  });
  if (guard) return guard;

  const auth = await resolveInternalHrOrPmActor(deps);
  if (!auth.ok) return auth.response;

  let url: URL;
  try {
    url = new URL(request.url);
  } catch {
    return attFail("WORKER_ATTENDANCE_INVALID", 400);
  }

  const fromDate = url.searchParams.get("from_date");
  const toDate = url.searchParams.get("to_date");
  const projectId = url.searchParams.get("project_id");
  const pageRaw = url.searchParams.get("page") ?? "1";
  const pageSizeRaw = url.searchParams.get("page_size") ?? "25";

  if (
    (fromDate !== null && !ISO_DATE_RE.test(fromDate)) ||
    (toDate !== null && !ISO_DATE_RE.test(toDate)) ||
    !/^\d+$/.test(pageRaw) ||
    !/^\d+$/.test(pageSizeRaw)
  ) {
    return attFail("WORKER_ATTENDANCE_INVALID", 400);
  }

  const out = await deps.repository.listReconciliation({
    auth_subject: auth.actor.auth_subject,
    app_user_id: auth.actor.app_user_id,
    from_date: fromDate,
    to_date: toDate,
    project_id: projectId && projectId.trim() !== "" ? projectId.trim() : null,
    page: Number(pageRaw),
    page_size: Number(pageSizeRaw),
    max_shift_hours: deps.policy?.max_shift_hours ?? 16,
  });

  if (!out.ok) {
    return attFail(out.code, out.status);
  }
  return attOk(out.data, 200);
}

/* ---------- 6. POST /api/worker-attendance/photos/:photoId/legal-hold ---------- */

export async function handleWorkerAttendanceSetPhotoLegalHold(
  request: Request,
  photoId: string,
  flags: {
    directEntryApiEnabled?: string | undefined;
    workerAttendanceEnabled?: string | undefined;
  },
  deps: Pick<
    WorkerAttendanceApiDependencies,
    "resolveSession" | "repository"
  >,
): Promise<Response> {
  const guard = checkWorkerAttendanceGuards(
    request,
    { ...flags, adminSurface: true },
    { requireSameOrigin: true },
  );
  if (guard) return guard;

  if (!isUuid(photoId)) {
    return attFail("WORKER_ATTENDANCE_INVALID", 400);
  }

  const auth = await resolveInternalHrOrPmActor(deps);
  if (!auth.ok) return auth.response;

  const bodyRes = await readJsonBody(request, false);
  if (!bodyRes.ok) return bodyRes.response;

  const hold = bodyRes.value.hold;
  const reason = bodyRes.value.reason;
  if (
    typeof hold !== "boolean" ||
    (reason !== null && reason !== undefined && typeof reason !== "string")
  ) {
    return attFail("WORKER_ATTENDANCE_INVALID", 400);
  }

  const out = await deps.repository.setPhotoLegalHold({
    auth_subject: auth.actor.auth_subject,
    app_user_id: auth.actor.app_user_id,
    photo_id: photoId,
    hold,
    reason: typeof reason === "string" ? reason : null,
  });
  if (!out.ok) {
    return attFail(out.code, out.status);
  }
  return attOk(out.data, 200);
}
