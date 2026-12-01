import "server-only";

import { Buffer } from "node:buffer";
import { createHash, randomUUID } from "node:crypto";
import { readBoundedMultipartBody } from "../attendance/attendance-api.ts";
import { isSameOriginAuthRequest } from "../auth/same-origin-auth-request.ts";
import type { DirectEntrySessionResult } from "../auth/direct-entry-session-core.ts";
import type { DirectEntryActor } from "../auth/direct-entry-v2.ts";
import { isUuid } from "../http/direct-entry-api-guard.ts";
import {
  resolveWorkerPortalSession,
  type WorkerPortalSessionActor,
} from "../worker-portal/session-context.ts";
import type { PunchInput, WorkerAttendanceRepository } from "./repository.ts";
import {
  activePhotoObjectKey,
  verifyAttendancePhotoBytes,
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

type AttendanceFlags = {
  workerPortalEnabled?: string;
  workerAttendanceEnabled?: string;
};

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

  if (options.requireSameOrigin && !isSameOriginAuthRequest(request)) {
    return attFail("CSRF_REJECTED", 403);
  }

  for (const name of DISALLOWED_AUTHORITY_HEADERS) {
    if (request.headers.get(name) !== null) {
      return attFail("CLIENT_AUTHORITY_FIELD_FORBIDDEN", 400);
    }
  }

  return null;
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


/* ---------- Online punch (one browser request) ---------- */

export async function handleWorkerAttendancePunch(
  request: Request,
  flags: AttendanceFlags,
  deps: WorkerAttendanceApiDependencies,
): Promise<Response> {
  const guard = checkWorkerAttendanceGuards(request, flags, { requireSameOrigin: true });
  if (guard) return guard;
  const auth = await resolveWorkerActorWithSession(deps, flags.workerPortalEnabled);
  if (!auth.ok) return auth.response;

  const type = request.headers.get("content-type");
  if (!type?.toLowerCase().startsWith("multipart/form-data;")) {
    return attFail("WORKER_ATTENDANCE_INVALID", 400);
  }
  const body = await readBoundedMultipartBody(request, WORKER_ATTENDANCE_PHOTO_MAX_BYTES + 32 * 1024);
  if (!body.ok) return attFail("WORKER_ATTENDANCE_INVALID", body.kind === "too-large" ? 413 : 400);

  let form: FormData;
  let metadata: unknown;
  try {
    form = await new Request(request.url, {
      method: "POST",
      headers: { "content-type": type },
      body: Buffer.from(body.bytes),
    }).formData();
    const raw = form.get("metadata");
    if (typeof raw !== "string" || raw.length > 4096) return attFail("WORKER_ATTENDANCE_INVALID", 400);
    metadata = JSON.parse(raw);
  } catch {
    return attFail("WORKER_ATTENDANCE_INVALID", 400);
  }

  const photoRequired = deps.policy?.photo_required ?? true;
  const file = form.get("photo");
  if ([...form.keys()].length !== (photoRequired ? 2 : 1) ||
      (photoRequired && !(file instanceof File)) || (!photoRequired && file !== null)) {
    return attFail("WORKER_ATTENDANCE_PHOTO_METADATA_INVALID", 400);
  }
  if (!isRecord(metadata)) return attFail("WORKER_ATTENDANCE_INVALID", 400);
  const {
    client_request_id, punch_type, latitude, longitude, accuracy_meters, gps_captured_at,
    entry_id = null, paired_checkin_id = null,
  } = metadata;
  if (
    !isUuid(client_request_id) ||
    (punch_type !== "CHECK_IN" && punch_type !== "CHECK_OUT") ||
    (entry_id !== null && !isUuid(entry_id)) ||
    (paired_checkin_id !== null && !isUuid(paired_checkin_id)) ||
    typeof latitude !== "number" || !Number.isFinite(latitude) ||
    typeof longitude !== "number" || !Number.isFinite(longitude) ||
    typeof accuracy_meters !== "number" || !Number.isFinite(accuracy_meters) ||
    typeof gps_captured_at !== "string" ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(gps_captured_at) ||
    !Number.isFinite(Date.parse(gps_captured_at))
  ) {
    return attFail("WORKER_ATTENDANCE_INVALID", 400);
  }

  let photo: { bytes: Uint8Array; key: string; mimeType: WorkerAttendancePhotoMimeType; sha256: string } | null = null;
  const storageBucket = file instanceof File ? deps.storage.bucket() : null;
  if (file instanceof File) {
    const env = deps.storage.environment();
    if (!env || !storageBucket) return attFail("WORKER_ATTENDANCE_STORAGE_UNAVAILABLE", 503);
    if (!isPhotoMime(file.type) || file.size < 1 || file.size > WORKER_ATTENDANCE_PHOTO_MAX_BYTES) {
      return attFail("WORKER_ATTENDANCE_PHOTO_METADATA_INVALID", 400);
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const verified = verifyAttendancePhotoBytes({
      bytes, mime_type: file.type, expected_size_bytes: file.size, expected_sha256: sha256,
    });
    if (!verified.ok) return attFail(verified.code, 400);
    photo = {
      bytes, mimeType: file.type, sha256,
      key: activePhotoObjectKey(env, auth.worker.worker_account_id, randomUUID(), file.type),
    };
  }

  const gps = { punch_type, entry_id, paired_checkin_id, latitude, longitude, accuracy_meters, gps_captured_at };
  let input: PunchInput = {
    ...gps,
    punch_type,
    auth_subject: auth.worker.auth_subject,
    app_user_id: auth.worker.app_user_id,
    session_id: auth.worker.session_id,
    client_request_id,
    request_fingerprint: createHash("sha256")
      .update(JSON.stringify({ ...gps, photo_sha256: photo?.sha256 ?? null })).digest("hex"),
    photo_required: photoRequired,
    photo_storage_key: photo?.key ?? null,
    photo_sha256: photo?.sha256 ?? null,
    photo_size_bytes: photo?.bytes.byteLength ?? null,
    photo_mime_type: photo?.mimeType ?? null,
    storage_bucket: storageBucket,
    max_accuracy_m: deps.policy?.max_accuracy_meters ?? 50,
    max_gps_age_s: deps.policy?.max_gps_age_seconds ?? 60,
    max_shift_hours: deps.policy?.max_shift_hours ?? 16,
    commit: true,
  };

  if (photo) {
    const preflight = await deps.repository.recordPunch({ ...input, commit: false });
    if (!preflight.ok) return attFail(preflight.code, preflight.status);
    if (preflight.data.action !== "VALIDATED") return publicPunch(preflight.data);
    input = {
      ...input, entry_id: preflight.data.entry_id,
      expected_project_id: preflight.data.project_id,
      expected_project_version: preflight.data.project_version,
    };
    try {
      await deps.storage.putPhoto(photo);
    } catch {
      return attFail("WORKER_ATTENDANCE_STORAGE_UNAVAILABLE", 503);
    }
  }

  const result = await deps.repository.recordPunch(input);
  if (!result.ok) {
    // Each request owns a distinct object; an unknown commit outcome must preserve it.
    if (result.kind === "db_rejected" && photo) await deps.storage.deleteObject(photo.key).catch(() => {});
    return attFail(result.code, result.status);
  }
  if (result.data.action === "VALIDATED") return attFail("WORKER_ATTENDANCE_UNAVAILABLE", 503);
  if (photo && result.data.committed_photo_storage_key !== photo.key) {
    await deps.storage.deleteObject(photo.key).catch(() => {});
  }
  return publicPunch(result.data);
}

function publicPunch(result: Extract<Awaited<ReturnType<WorkerAttendanceRepository["recordPunch"]>>, { ok: true }>["data"]) {
  if (result.action === "VALIDATED") return attFail("WORKER_ATTENDANCE_UNAVAILABLE", 503);
  return attOk({
    event_id: result.event_id,
    punch_type: result.punch_type,
    recorded_at: result.recorded_at,
    replayed: result.replayed,
  });
}

export async function handleWorkerAttendanceHistory(
  request: Request,
  flags: AttendanceFlags,
  deps: Pick<WorkerAttendanceApiDependencies, "resolveSession" | "repository">,
): Promise<Response> {
  const guard = checkWorkerAttendanceGuards(request, flags);
  if (guard) return guard;
  const auth = await resolveWorkerActorWithSession(deps, flags.workerPortalEnabled);
  if (!auth.ok) return auth.response;
  const page = Number(new URL(request.url).searchParams.get("page") ?? "1");
  if (!Number.isSafeInteger(page) || page < 1 || page > 10000) return attFail("WORKER_ATTENDANCE_INVALID", 400);
  const out = await deps.repository.listHistory({
    auth_subject: auth.worker.auth_subject, app_user_id: auth.worker.app_user_id,
    session_id: auth.worker.session_id, page,
  });
  return out.ok ? attOk(out.data) : attFail(out.code, out.status);
}

export async function handleWorkerAttendancePhoto(
  request: Request,
  eventId: string,
  flags: AttendanceFlags,
  deps: WorkerAttendanceApiDependencies,
): Promise<Response> {
  const guard = checkWorkerAttendanceGuards(request, flags);
  if (guard) return guard;
  const auth = await resolveWorkerActorWithSession(deps, flags.workerPortalEnabled);
  if (!auth.ok) return auth.response;
  if (!isUuid(eventId)) return attFail("WORKER_ATTENDANCE_INVALID", 400);
  const out = await deps.repository.getPhoto({
    auth_subject: auth.worker.auth_subject, app_user_id: auth.worker.app_user_id,
    session_id: auth.worker.session_id, event_id: eventId,
  });
  if (!out.ok) return attFail(out.code, out.status);
  if (out.data.state === "EXPIRED") return attFail("WORKER_ATTENDANCE_PHOTO_EXPIRED", 410);
  if (out.data.state !== "AVAILABLE") return attFail("NOT_FOUND", 404);
  if (
    typeof out.data.storage_key !== "string" || !isPhotoMime(out.data.mime_type) ||
    typeof out.data.storage_bucket !== "string" || out.data.storage_bucket !== deps.storage.bucket()
  ) {
    return attFail("WORKER_ATTENDANCE_STORAGE_UNAVAILABLE", 503);
  }
  try {
    const photo = await deps.storage.readObject(out.data.storage_key);
    if (!photo) return attFail("NOT_FOUND", 404);
    return new Response(Buffer.from(photo), {
      headers: { ...WORKER_ATTENDANCE_SECURITY_HEADERS, "Content-Type": out.data.mime_type },
    });
  } catch {
    return attFail("WORKER_ATTENDANCE_STORAGE_UNAVAILABLE", 503);
  }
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
