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
import {
  normalizeWorkerAttendanceHistoryPayload,
  type PunchInput,
  type WorkerAttendanceRepository,
} from "./repository.ts";
import {
  buildWorkerAttendanceReconciliationXlsx,
  WORKER_ATTENDANCE_EXPORT_XLSX_CONTENT_TYPE,
  workerAttendanceExportFilename,
} from "./export-xlsx.ts";
import {
  isWorkerAttendanceShiftStatus,
  WORKER_ATTENDANCE_REPORT_DEFAULT_PAGE_SIZE,
  WORKER_ATTENDANCE_REPORT_EXPORT_PAGE_SIZE,
  WORKER_ATTENDANCE_REPORT_MAX_EXPORT_ROWS,
  type WorkerAttendanceReconciliationItem,
  type WorkerAttendanceShiftStatus,
} from "./reconciliation-contract.ts";
import {
  activePhotoObjectKey,
  sanitizeWorkerAttendancePhoto,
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
  "Content-Security-Policy": "default-src 'none'; sandbox",
} as const;

const DISALLOWED_AUTHORITY_HEADERS = [
  "x-worker-account-id",
  "x-auth-subject",
  "x-app-user-id",
  "x-session-id",
  "x-client-time",
] as const;

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const CONTROL_CHARS_RE = /[\x00-\x1F\x7F]/;

function isValidIsoCalendarDate(value: string): boolean {
  if (!ISO_DATE_RE.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export type WorkerAttendanceApiDependencies = {
  resolveSession(): Promise<DirectEntrySessionResult>;
  repository: WorkerAttendanceRepository;
  storage: WorkerAttendanceStorage;
  buildReconciliationXlsx?: (
    rows: readonly WorkerAttendanceReconciliationItem[],
  ) => Promise<Uint8Array>;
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
    const rawBytes = new Uint8Array(await file.arrayBuffer());
    const sanitized = await sanitizeWorkerAttendancePhoto({
      bytes: rawBytes,
      mime_type: file.type,
      expected_size_bytes: file.size,
    });
    if (!sanitized.ok) return attFail(sanitized.code, 400);
    photo = {
      bytes: sanitized.bytes,
      mimeType: sanitized.mime_type,
      sha256: sanitized.sha256,
      key: activePhotoObjectKey(env, auth.worker.worker_account_id, randomUUID(), sanitized.mime_type),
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
  return out.ok
    ? attOk(normalizeWorkerAttendanceHistoryPayload(out.data))
    : attFail(out.code, out.status);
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
    const expectedSha256 =
      typeof out.data.sha256 === "string"
        ? out.data.sha256
        : typeof out.data.photo_sha256 === "string"
          ? out.data.photo_sha256
          : undefined;
    const expectedSizeBytes =
      typeof out.data.size_bytes === "number"
        ? out.data.size_bytes
        : typeof out.data.photo_size_bytes === "number"
          ? out.data.photo_size_bytes
          : undefined;
    const verifiedOnRead = verifyAttendancePhotoBytes({
      bytes: photo,
      mime_type: out.data.mime_type,
      ...(expectedSizeBytes !== undefined ? { expected_size_bytes: expectedSizeBytes } : {}),
      ...(expectedSha256 !== undefined ? { expected_sha256: expectedSha256 } : {}),
    });
    if (!verifiedOnRead.ok) {
      return attFail("WORKER_ATTENDANCE_STORAGE_UNAVAILABLE", 503);
    }
    return new Response(Buffer.from(photo), {
      headers: { ...WORKER_ATTENDANCE_SECURITY_HEADERS, "Content-Type": out.data.mime_type },
    });
  } catch {
    return attFail("WORKER_ATTENDANCE_STORAGE_UNAVAILABLE", 503);
  }
}

/* ---------- 5. GET /api/worker-attendance/reconciliation & export ---------- */

type ParsedReconciliationQuery = {
  from_date: string | null;
  to_date: string | null;
  project_id: string | null;
  search: string | null;
  status: WorkerAttendanceShiftStatus | null;
  page: number;
  page_size: number;
};

function parseReconciliationQuery(
  request: Request,
  options: { requirePagination: boolean },
): { ok: true; value: ParsedReconciliationQuery } | { ok: false; response: Response } {
  let url: URL;
  try {
    url = new URL(request.url);
  } catch {
    return { ok: false, response: attFail("WORKER_ATTENDANCE_INVALID", 400) };
  }

  const fromDate = url.searchParams.get("from_date");
  const toDate = url.searchParams.get("to_date");
  const rawProjectId = url.searchParams.get("project_id");
  const rawSearch = url.searchParams.get("search");
  const rawStatus = url.searchParams.get("status");

  if (
    (fromDate !== null && !isValidIsoCalendarDate(fromDate)) ||
    (toDate !== null && !isValidIsoCalendarDate(toDate))
  ) {
    return { ok: false, response: attFail("WORKER_ATTENDANCE_INVALID", 400) };
  }

  if (fromDate !== null && toDate !== null && fromDate > toDate) {
    return { ok: false, response: attFail("WORKER_ATTENDANCE_RANGE_INVALID", 400) };
  }

  let projectId: string | null = null;
  if (rawProjectId !== null) {
    if (CONTROL_CHARS_RE.test(rawProjectId)) {
      return { ok: false, response: attFail("WORKER_ATTENDANCE_INVALID", 400) };
    }
    const trimmedProject = rawProjectId.trim();
    if (trimmedProject.length > 100) {
      return { ok: false, response: attFail("WORKER_ATTENDANCE_INVALID", 400) };
    }
    projectId = trimmedProject === "" ? null : trimmedProject;
  }

  let search: string | null = null;
  if (rawSearch !== null) {
    if (CONTROL_CHARS_RE.test(rawSearch)) {
      return { ok: false, response: attFail("WORKER_ATTENDANCE_SEARCH_INVALID", 400) };
    }
    const trimmedSearch = rawSearch.trim();
    if (trimmedSearch.length > 100) {
      return { ok: false, response: attFail("WORKER_ATTENDANCE_SEARCH_INVALID", 400) };
    }
    search = trimmedSearch === "" ? null : trimmedSearch;
  }

  let status: WorkerAttendanceShiftStatus | null = null;
  if (rawStatus !== null) {
    if (CONTROL_CHARS_RE.test(rawStatus)) {
      return { ok: false, response: attFail("WORKER_ATTENDANCE_STATUS_INVALID", 400) };
    }
    const trimmedStatus = rawStatus.trim();
    if (trimmedStatus !== "") {
      if (!isWorkerAttendanceShiftStatus(trimmedStatus)) {
        return { ok: false, response: attFail("WORKER_ATTENDANCE_STATUS_INVALID", 400) };
      }
      status = trimmedStatus;
    }
  }

  let page = 1;
  let pageSize = WORKER_ATTENDANCE_REPORT_DEFAULT_PAGE_SIZE;
  if (options.requirePagination) {
    const pageRaw = url.searchParams.get("page") ?? "1";
    const pageSizeRaw =
      url.searchParams.get("page_size") ??
      String(WORKER_ATTENDANCE_REPORT_DEFAULT_PAGE_SIZE);
    if (!/^\d+$/.test(pageRaw) || !/^\d+$/.test(pageSizeRaw)) {
      return { ok: false, response: attFail("WORKER_ATTENDANCE_INVALID", 400) };
    }
    page = Number(pageRaw);
    pageSize = Number(pageSizeRaw);
    if (
      !Number.isSafeInteger(page) ||
      page < 1 ||
      page > 10000 ||
      !Number.isSafeInteger(pageSize) ||
      pageSize < 1 ||
      pageSize > 100
    ) {
      return {
        ok: false,
        response: attFail("WORKER_ATTENDANCE_PAGINATION_INVALID", 400),
      };
    }
  }

  return {
    ok: true,
    value: {
      from_date: fromDate,
      to_date: toDate,
      project_id: projectId,
      search,
      status,
      page,
      page_size: pageSize,
    },
  };
}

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

  const parsed = parseReconciliationQuery(request, { requirePagination: true });
  if (!parsed.ok) return parsed.response;

  const out = await deps.repository.listReconciliation({
    auth_subject: auth.actor.auth_subject,
    app_user_id: auth.actor.app_user_id,
    from_date: parsed.value.from_date,
    to_date: parsed.value.to_date,
    project_id: parsed.value.project_id,
    search: parsed.value.search,
    status: parsed.value.status,
    page: parsed.value.page,
    page_size: parsed.value.page_size,
    max_shift_hours: deps.policy?.max_shift_hours ?? 16,
  });

  if (!out.ok) {
    return attFail(out.code, out.status);
  }
  return attOk(out.data, 200);
}

export async function handleWorkerAttendanceReconciliationExport(
  request: Request,
  flags: {
    directEntryApiEnabled?: string | undefined;
    workerAttendanceEnabled?: string | undefined;
  },
  deps: Pick<
    WorkerAttendanceApiDependencies,
    "resolveSession" | "repository" | "policy" | "buildReconciliationXlsx"
  >,
): Promise<Response> {
  const guard = checkWorkerAttendanceGuards(request, {
    ...flags,
    adminSurface: true,
  });
  if (guard) return guard;

  const auth = await resolveInternalHrOrPmActor(deps);
  if (!auth.ok) return auth.response;

  const parsed = parseReconciliationQuery(request, { requirePagination: false });
  if (!parsed.ok) return parsed.response;

  const rows: WorkerAttendanceReconciliationItem[] = [];
  let resolvedFromDate = parsed.value.from_date ?? "";
  let resolvedToDate = parsed.value.to_date ?? "";
  const maxShiftHours = deps.policy?.max_shift_hours ?? 16;

  if (typeof deps.repository.exportReconciliation === "function") {
    const out = await deps.repository.exportReconciliation({
      auth_subject: auth.actor.auth_subject,
      app_user_id: auth.actor.app_user_id,
      from_date: parsed.value.from_date,
      to_date: parsed.value.to_date,
      project_id: parsed.value.project_id,
      search: parsed.value.search,
      status: parsed.value.status,
      max_shift_hours: maxShiftHours,
      max_rows: WORKER_ATTENDANCE_REPORT_MAX_EXPORT_ROWS,
    });
    if (!out.ok) {
      if (
        out.code === "WORKER_ATTENDANCE_EXPORT_LIMIT_EXCEEDED" ||
        out.status === 422
      ) {
        return attJson(
          {
            ok: false,
            code: "WORKER_ATTENDANCE_EXPORT_LIMIT_EXCEEDED",
            limit: WORKER_ATTENDANCE_REPORT_MAX_EXPORT_ROWS,
          },
          422,
        );
      }
      return attFail(out.code, out.status);
    }
    resolvedFromDate = out.data.from_date || resolvedFromDate;
    resolvedToDate = out.data.to_date || resolvedToDate;
    if (
      out.data.total_count > WORKER_ATTENDANCE_REPORT_MAX_EXPORT_ROWS ||
      out.data.items.length > WORKER_ATTENDANCE_REPORT_MAX_EXPORT_ROWS
    ) {
      return attJson(
        {
          ok: false,
          code: "WORKER_ATTENDANCE_EXPORT_LIMIT_EXCEEDED",
          limit: WORKER_ATTENDANCE_REPORT_MAX_EXPORT_ROWS,
        },
        422,
      );
    }
    rows.push(...out.data.items);
  } else {
    let lockedFromDate = parsed.value.from_date;
    let lockedToDate = parsed.value.to_date;
    let expectedTotalCount: number | null = null;
    const seenIds = new Set<string>();
    let page = 1;

    while (true) {
      const out = await deps.repository.listReconciliation({
        auth_subject: auth.actor.auth_subject,
        app_user_id: auth.actor.app_user_id,
        from_date: lockedFromDate,
        to_date: lockedToDate,
        project_id: parsed.value.project_id,
        search: parsed.value.search,
        status: parsed.value.status,
        page,
        page_size: WORKER_ATTENDANCE_REPORT_EXPORT_PAGE_SIZE,
        max_shift_hours: maxShiftHours,
      });
      if (!out.ok) {
        return attFail(out.code, out.status);
      }

      const pageTotalCount =
        typeof out.data.pagination?.total_count === "number"
          ? out.data.pagination.total_count
          : null;

      if (page === 1) {
        resolvedFromDate = out.data.from_date || resolvedFromDate;
        resolvedToDate = out.data.to_date || resolvedToDate;
        lockedFromDate = out.data.from_date || lockedFromDate;
        lockedToDate = out.data.to_date || lockedToDate;
        expectedTotalCount = pageTotalCount;
      } else if (
        expectedTotalCount !== null &&
        pageTotalCount !== null &&
        pageTotalCount !== expectedTotalCount
      ) {
        return attFail("WORKER_ATTENDANCE_EXPORT_SNAPSHOT_CHANGED", 409);
      }

      const effectiveTotal = pageTotalCount ?? rows.length + out.data.items.length;
      if (
        effectiveTotal > WORKER_ATTENDANCE_REPORT_MAX_EXPORT_ROWS ||
        rows.length + out.data.items.length > WORKER_ATTENDANCE_REPORT_MAX_EXPORT_ROWS
      ) {
        return attJson(
          {
            ok: false,
            code: "WORKER_ATTENDANCE_EXPORT_LIMIT_EXCEEDED",
            limit: WORKER_ATTENDANCE_REPORT_MAX_EXPORT_ROWS,
          },
          422,
        );
      }

      for (const item of out.data.items) {
        if (seenIds.has(item.checkin_event_id)) {
          return attFail("WORKER_ATTENDANCE_EXPORT_SNAPSHOT_CHANGED", 409);
        }
        seenIds.add(item.checkin_event_id);
      }
      rows.push(...out.data.items);

      const totalPages =
        typeof out.data.pagination?.total_pages === "number"
          ? out.data.pagination.total_pages
          : 1;
      if (out.data.items.length === 0 || page >= totalPages) {
        break;
      }
      page += 1;
    }

    if (expectedTotalCount !== null && rows.length !== expectedTotalCount) {
      return attFail("WORKER_ATTENDANCE_EXPORT_SNAPSHOT_CHANGED", 409);
    }
  }

  const buildXlsx =
    deps.buildReconciliationXlsx ?? buildWorkerAttendanceReconciliationXlsx;
  let bytes: Uint8Array;
  try {
    bytes = await buildXlsx(rows);
  } catch {
    return attFail("WORKER_ATTENDANCE_UNAVAILABLE", 503);
  }

  const xlsxBody = bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  );
  return new Response(xlsxBody as ArrayBuffer, {
    status: 200,
    headers: {
      ...WORKER_ATTENDANCE_SECURITY_HEADERS,
      "Content-Type": WORKER_ATTENDANCE_EXPORT_XLSX_CONTENT_TYPE,
      "Content-Disposition": `attachment; filename="${workerAttendanceExportFilename(resolvedFromDate, resolvedToDate)}"`,
    },
  });
}
