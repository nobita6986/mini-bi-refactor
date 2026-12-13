import "server-only";

import { isUuid } from "../http/direct-entry-api-guard.ts";
import type {
  WorkerAttendanceReconciliationItem,
  WorkerAttendanceReconciliationPage,
  WorkerAttendanceShiftStatus,
} from "./reconciliation-contract.ts";
import type { WorkerAttendancePhotoMimeType } from "./storage.ts";

export type WorkerAttendanceRpcError = {
  code?: string;
  message?: string;
  details?: string | null;
};

export type WorkerAttendanceRpc = (
  name: string,
  args: Record<string, unknown>,
) => Promise<{ data: unknown; error: WorkerAttendanceRpcError | null }>;

type WorkerSession = { auth_subject: string; app_user_id: string; session_id: string };

export type PunchInput = WorkerSession & {
  entry_id: string | null;
  punch_type: "CHECK_IN" | "CHECK_OUT";
  paired_checkin_id: string | null;
  client_request_id: string;
  request_fingerprint: string;
  latitude: number;
  longitude: number;
  accuracy_meters: number;
  gps_captured_at: string;
  photo_required: boolean;
  photo_storage_key: string | null;
  photo_sha256: string | null;
  photo_size_bytes: number | null;
  photo_mime_type: WorkerAttendancePhotoMimeType | null;
  storage_bucket: string | null;
  max_accuracy_m: number;
  max_gps_age_s: number;
  max_shift_hours: number;
  commit: boolean;
  expected_project_id?: string;
  expected_project_version?: number;
};

type ConfirmedPunchResult = {
  action: "CONFIRMED" | "REPLAY_CONFIRMED";
  replayed: boolean;
  event_id: string;
  photo_id: string | null;
  punch_type: "CHECK_IN" | "CHECK_OUT";
  entry_id: string;
  project_id: string;
  project_version: number;
  shift_business_date: string;
  recorded_at: string;
  distance_meters_exact: number;
  auto_closed_prior_checkin_id: string | null;
  committed_photo_storage_key: string | null;
};

type PunchResult = ConfirmedPunchResult | {
  action: "VALIDATED";
  entry_id: string;
  project_id: string;
  project_version: number;
};

export type RepoOutcome<T> =
  | { ok: true; data: T }
  | {
      ok: false;
      kind: "db_rejected" | "ambiguous";
      status: number;
      code: string;
    };

const KNOWN_BUSINESS_CODES = new Set([
  "WORKER_PORTAL_FORBIDDEN",
  "WORKER_ATTENDANCE_ACCESS_DENIED",
  "WORKER_ATTENDANCE_PHOTO_METADATA_INVALID",
  "WORKER_ATTENDANCE_EPISODE_NOT_FOUND",
  "WORKER_ATTENDANCE_EPISODE_SELECTION_REQUIRED",
  "WORKER_ATTENDANCE_EPISODE_NOT_STARTED",
  "WORKER_ATTENDANCE_EPISODE_NOT_ACTIVE",
  "WORKER_ATTENDANCE_PROJECT_LOCATION_UNCONFIRMED",
  "WORKER_ATTENDANCE_PROJECT_CHANGED",
  "WORKER_ATTENDANCE_GPS_INVALID",
  "WORKER_ATTENDANCE_GPS_ACCURACY_TOO_POOR",
  "WORKER_ATTENDANCE_GPS_FUTURE_TIMESTAMP",
  "WORKER_ATTENDANCE_GPS_STALE",
  "WORKER_ATTENDANCE_OUT_OF_RADIUS",
  "WORKER_ATTENDANCE_OPEN_SHIFT_EXISTS",
  "WORKER_ATTENDANCE_NO_OPEN_SHIFT",
  "WORKER_ATTENDANCE_PAIR_NOT_FOUND",
  "WORKER_ATTENDANCE_CROSS_WORKER_PAIRING_FORBIDDEN",
  "WORKER_ATTENDANCE_INVALID_PAIRING",
  "WORKER_ATTENDANCE_SHIFT_ALREADY_CLOSED",
  "WORKER_ATTENDANCE_SHIFT_ALREADY_AUTO_CLOSED",
  "WORKER_ATTENDANCE_SHIFT_PAIR_WINDOW_EXCEEDED",
  "WORKER_ATTENDANCE_EPISODE_MISMATCH",
  "WORKER_ATTENDANCE_SHIFT_PROJECT_MISMATCH",
  "WORKER_ATTENDANCE_IDEMPOTENCY_CONFLICT",
  "WORKER_ATTENDANCE_IDEMPOTENCY_INVALID",
  "WORKER_ATTENDANCE_PUNCH_TYPE_INVALID",
  "WORKER_ATTENDANCE_INVALID_SHIFT_WINDOW",
  "WORKER_ATTENDANCE_RANGE_INVALID",
  "WORKER_ATTENDANCE_PAGINATION_INVALID",
  "WORKER_ATTENDANCE_SEARCH_INVALID",
  "WORKER_ATTENDANCE_STATUS_INVALID",
  "WORKER_ATTENDANCE_EXPORT_LIMIT_EXCEEDED",
]);

const EXACT_UTC_MILLIS_ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const PARSEABLE_ISO_TIMESTAMP_RE =
  /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}(?::?\d{2})?)$/i;

export function normalizeWorkerAttendanceTimestampIso(value: string): string {
  const trimmed = value.trim();
  if (EXACT_UTC_MILLIS_ISO_RE.test(trimmed)) return trimmed;
  if (!PARSEABLE_ISO_TIMESTAMP_RE.test(trimmed)) return value;
  const canonical = trimmed
    .replace(" ", "T")
    .replace(/(\.\d{3})\d+/, "$1")
    .replace(/([+-]\d{2})$/, "$1:00");
  const parsedMs = Date.parse(canonical);
  if (!Number.isFinite(parsedMs)) return value;
  return new Date(parsedMs).toISOString();
}

export function normalizeWorkerAttendanceHistoryPayload(
  data: Record<string, unknown>,
): Record<string, unknown> {
  if (!Array.isArray(data.items)) return data;
  return {
    ...data,
    items: data.items.map((item) => {
      if (!isRecord(item)) return item;
      return {
        ...item,
        ...(typeof item.recorded_at === "string"
          ? { recorded_at: normalizeWorkerAttendanceTimestampIso(item.recorded_at) }
          : {}),
        ...(typeof item.checkout_at === "string"
          ? { checkout_at: normalizeWorkerAttendanceTimestampIso(item.checkout_at) }
          : {}),
      };
    }),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function extractKnownErrorCode(message: string): string | null {
  for (const code of KNOWN_BUSINESS_CODES) {
    if (message.includes(code)) return code;
  }
  return null;
}

export function classifyWorkerAttendanceRpcError(
  error: WorkerAttendanceRpcError | null | undefined,
): { kind: "db_rejected" | "ambiguous"; status: number; code: string } {
  const sqlstate = typeof error?.code === "string" ? error.code : "";
  const message = typeof error?.message === "string" ? error.message : "";
  const matched = extractKnownErrorCode(message);

  if (sqlstate === "42501") {
    return {
      kind: "db_rejected",
      status: 403,
      code: matched ?? "WORKER_PORTAL_FORBIDDEN",
    };
  }
  if (sqlstate === "P0002") {
    return {
      kind: "db_rejected",
      status: 404,
      code: matched ?? "NOT_FOUND",
    };
  }
  if (sqlstate === "PT409") {
    return {
      kind: "db_rejected",
      status: 409,
      code: matched ?? "WORKER_ATTENDANCE_CONFLICT",
    };
  }
  if (matched === "WORKER_ATTENDANCE_EXPORT_LIMIT_EXCEEDED") {
    return {
      kind: "db_rejected",
      status: 422,
      code: matched,
    };
  }
  if (sqlstate === "22023" || sqlstate === "22P02") {
    return {
      kind: "db_rejected",
      status: 400,
      code: matched ?? "WORKER_ATTENDANCE_INVALID",
    };
  }
  if (sqlstate === "55000") {
    return {
      kind: "db_rejected",
      status: 409,
      code: matched ?? "WORKER_ATTENDANCE_IMMUTABLE",
    };
  }
  if (matched) {
    return {
      kind: "db_rejected",
      status: 400,
      code: matched,
    };
  }
  return {
    kind: "ambiguous",
    status: 503,
    code: "WORKER_ATTENDANCE_COMMIT_INDETERMINATE",
  };
}

function parseConfirmedPunchResult(raw: unknown): ConfirmedPunchResult | null {
  if (!isRecord(raw)) return null;
  if (
    (raw.action !== "CONFIRMED" && raw.action !== "REPLAY_CONFIRMED") ||
    typeof raw.replayed !== "boolean" ||
    !isUuid(raw.event_id) ||
    (raw.photo_id !== null && !isUuid(raw.photo_id)) ||
    (raw.punch_type !== "CHECK_IN" && raw.punch_type !== "CHECK_OUT") ||
    !isUuid(raw.entry_id) ||
    typeof raw.project_id !== "string" ||
    typeof raw.project_version !== "number" ||
    typeof raw.shift_business_date !== "string" ||
    typeof raw.recorded_at !== "string" ||
    typeof raw.distance_meters_exact !== "number"
  ) {
    return null;
  }
  return {
    action: raw.action,
    replayed: raw.replayed,
    event_id: raw.event_id,
    photo_id: raw.photo_id,
    punch_type: raw.punch_type,
    entry_id: raw.entry_id,
    project_id: raw.project_id,
    project_version: raw.project_version,
    shift_business_date: raw.shift_business_date,
    recorded_at: raw.recorded_at,
    distance_meters_exact: raw.distance_meters_exact,
    auto_closed_prior_checkin_id:
      typeof raw.auto_closed_prior_checkin_id === "string"
        ? raw.auto_closed_prior_checkin_id
        : null,
    committed_photo_storage_key:
      typeof raw.committed_photo_storage_key === "string"
        ? raw.committed_photo_storage_key
        : null,
  };
}

export type WorkerAttendanceRepository = {
  getContext(input: WorkerSession & { max_shift_hours?: number }): Promise<RepoOutcome<Record<string, unknown>>>;
  recordPunch(input: PunchInput): Promise<RepoOutcome<PunchResult>>;
  listHistory(input: WorkerSession & { page: number }): Promise<RepoOutcome<Record<string, unknown>>>;
  getPhoto(input: WorkerSession & { event_id: string }): Promise<RepoOutcome<Record<string, unknown>>>;
  hasReconciliationAccess(input: {
    auth_subject: string;
    app_user_id: string;
  }): Promise<RepoOutcome<boolean>>;
  listReconciliation(input: {
    auth_subject: string;
    app_user_id: string;
    from_date: string | null;
    to_date: string | null;
    project_id: string | null;
    search?: string | null;
    status?: WorkerAttendanceShiftStatus | string | null;
    page: number;
    page_size: number;
    max_shift_hours?: number;
  }): Promise<RepoOutcome<WorkerAttendanceReconciliationPage>>;
  exportReconciliation?(input: {
    auth_subject: string;
    app_user_id: string;
    from_date: string | null;
    to_date: string | null;
    project_id: string | null;
    search?: string | null;
    status?: WorkerAttendanceShiftStatus | string | null;
    max_shift_hours?: number;
    max_rows?: number;
  }): Promise<
    RepoOutcome<{
      actor_scope: string;
      scope_sources: string[];
      from_date: string;
      to_date: string;
      total_count: number;
      items: WorkerAttendanceReconciliationItem[];
    }>
  >;
};

function createServiceRoleRpc(): WorkerAttendanceRpc {
  const client = import("../supabase/server").then(
    ({ createServiceSupabaseClient }) => createServiceSupabaseClient(),
  );
  return async (name, args) => (await client).rpc(name, args);
}

async function callRpc<T>(
  rpc: WorkerAttendanceRpc,
  fnName: string,
  args: Record<string, unknown>,
  project: (data: unknown) => T | null,
): Promise<RepoOutcome<T>> {
  let response: { data: unknown; error: WorkerAttendanceRpcError | null };
  try {
    response = await rpc(fnName, args);
  } catch {
    return {
      ok: false,
      kind: "ambiguous",
      status: 503,
      code: "WORKER_ATTENDANCE_COMMIT_INDETERMINATE",
    };
  }
  if (response.error) {
    const classified = classifyWorkerAttendanceRpcError(response.error);
    return { ok: false, ...classified };
  }
  const projected = project(response.data);
  if (projected === null) {
    return {
      ok: false,
      kind: "ambiguous",
      status: 503,
      code: "WORKER_ATTENDANCE_COMMIT_INDETERMINATE",
    };
  }
  return { ok: true, data: projected };
}

export function createWorkerAttendanceRepository(
  rpc: WorkerAttendanceRpc = createServiceRoleRpc(),
): WorkerAttendanceRepository {
  return {
    getContext(input) {
      return callRpc(
        rpc,
        "worker_attendance_get_context",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_session_id: input.session_id,
          p_max_shift_hours: input.max_shift_hours ?? 16,
        },
        (data) => (isRecord(data) ? data : null),
      );
    },
    recordPunch(input) {
      return callRpc(
        rpc,
        "worker_attendance_record_punch",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_session_id: input.session_id,
          p_entry_id: input.entry_id,
          p_punch_type: input.punch_type,
          p_paired_checkin_id: input.paired_checkin_id,
          p_client_request_id: input.client_request_id,
          p_request_fingerprint: input.request_fingerprint,
          p_latitude: input.latitude,
          p_longitude: input.longitude,
          p_accuracy_meters: input.accuracy_meters,
          p_gps_captured_at: input.gps_captured_at,
          p_photo_required: input.photo_required,
          p_photo_storage_key: input.photo_storage_key,
          p_photo_sha256: input.photo_sha256,
          p_photo_size_bytes: input.photo_size_bytes,
          p_photo_mime_type: input.photo_mime_type,
          p_storage_bucket: input.storage_bucket,
          p_max_accuracy_m: input.max_accuracy_m,
          p_max_gps_age_s: input.max_gps_age_s,
          p_max_shift_hours: input.max_shift_hours,
          p_commit: input.commit,
          p_expected_project_id: input.expected_project_id ?? null,
          p_expected_project_version: input.expected_project_version ?? null,
        },
        (data): PunchResult | null => {
          if (isRecord(data) && data.action === "VALIDATED" && isUuid(data.entry_id) &&
            typeof data.project_id === "string" && typeof data.project_version === "number") {
            return { action: "VALIDATED", entry_id: data.entry_id, project_id: data.project_id, project_version: data.project_version };
          }
          return parseConfirmedPunchResult(data);
        },
      );
    },
    listHistory(input) {
      return callRpc(
        rpc,
        "worker_attendance_list_history",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_session_id: input.session_id,
          p_page: input.page,
        },
        (data) => (isRecord(data) ? normalizeWorkerAttendanceHistoryPayload(data) : null),
      );
    },
    getPhoto(input) {
      return callRpc(rpc, "worker_attendance_get_photo", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_session_id: input.session_id,
        p_event_id: input.event_id,
      }, (data) => isRecord(data) ? data : null);
    },
    hasReconciliationAccess(input) {
      return callRpc(
        rpc,
        "worker_attendance_has_reconciliation_access",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
        },
        (data) => (typeof data === "boolean" ? data : null),
      );
    },
    listReconciliation(input) {
      return callRpc(
        rpc,
        "worker_attendance_reconciliation_list_v2",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_from_date: input.from_date,
          p_to_date: input.to_date,
          p_project_id: input.project_id,
          p_search: input.search ?? null,
          p_status: input.status ?? null,
          p_page: input.page,
          p_page_size: input.page_size,
          p_max_shift_hours: input.max_shift_hours ?? 16,
        },
        (data) =>
          isRecord(data)
            ? (data as unknown as WorkerAttendanceReconciliationPage)
            : null,
      );
    },
    exportReconciliation(input) {
      return callRpc(
        rpc,
        "worker_attendance_reconciliation_export",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_from_date: input.from_date,
          p_to_date: input.to_date,
          p_project_id: input.project_id,
          p_search: input.search ?? null,
          p_status: input.status ?? null,
          p_max_shift_hours: input.max_shift_hours ?? 16,
          p_max_rows: input.max_rows ?? 10000,
        },
        (data) =>
          isRecord(data) && Array.isArray(data.items)
            ? (data as {
                actor_scope: string;
                scope_sources: string[];
                from_date: string;
                to_date: string;
                total_count: number;
                items: WorkerAttendanceReconciliationItem[];
              })
            : null,
      );
    },
  };
}
