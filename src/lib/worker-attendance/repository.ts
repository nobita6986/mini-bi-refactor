import "server-only";

import { isUuid } from "../http/direct-entry-api-guard.ts";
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

export type IntentForConfirmRecord = {
  intent_id: string;
  status: "RESERVED" | "CONFIRMED" | "EXPIRED" | "ABORTED";
  photo_required: boolean;
  storage_bucket: string | null;
  photo_storage_key: string | null;
  committed_photo_storage_key: string | null;
  photo_sha256: string | null;
  photo_size_bytes: number | null;
  photo_mime_type: WorkerAttendancePhotoMimeType | null;
  expires_at: string;
  confirmed_result: ConfirmedPunchResult | null;
};

export type ConfirmedPunchResult = {
  action: "CONFIRMED" | "REPLAY_CONFIRMED";
  replayed: boolean;
  intent_id: string;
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
  staging_photo_storage_key: string | null;
  committed_photo_storage_key: string | null;
};

export type IntentCommitStateRecord = {
  found: boolean;
  intent_id: string;
  status: "RESERVED" | "CONFIRMED" | "EXPIRED" | "ABORTED" | null;
  confirmed: boolean;
  committed_event_id: string | null;
  committed_photo_id: string | null;
  committed_photo_referenced: boolean;
  safe_to_delete_active_copy: boolean;
  storage_bucket: string | null;
  photo_storage_key: string | null;
  committed_photo_storage_key: string | null;
  confirmed_result: ConfirmedPunchResult | null;
};

export type ClaimedExpiredIntentItem = {
  intent_id: string;
  worker_account_id: string;
  status: "RESERVED" | "EXPIRED" | "ABORTED";
  storage_bucket: string | null;
  photo_storage_key: string | null;
  committed_photo_storage_key: string | null;
  committed_photo_referenced: boolean;
  safe_to_delete_active_copy: boolean;
  expires_at: string;
  upload_url_expires_at: string | null;
  cleanup_eligible_final_at: string | null;
};

export type ClaimedExpiredIntentsBatch = {
  claim_token: string;
  claimed_count: number;
  items: ClaimedExpiredIntentItem[];
};

export type CompleteExpiredIntentResult = {
  ok: true;
  finalized: boolean;
  cleanup_pending: boolean;
  object_deleted: boolean;
  active_copy_cleaned: boolean;
  intent_id: string;
  status: "EXPIRED" | "ABORTED";
  abort_reason: string | null;
  reaped_at: string | null;
  next_reap_after: string | null;
  cleanup_eligible_final_at: string | null;
};

export type ClaimedExpiredPhotoItem = {
  photo_id: string;
  event_id: string;
  worker_account_id: string;
  storage_bucket: string;
  storage_key: string;
  expires_at: string;
};

export type ClaimedExpiredPhotosBatch = {
  claim_token: string;
  claimed_count: number;
  items: ClaimedExpiredPhotoItem[];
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
  "WORKER_ATTENDANCE_INTENT_NOT_FOUND",
  "WORKER_ATTENDANCE_INTENT_ABORTED",
  "WORKER_ATTENDANCE_INTENT_EXPIRED",
  "WORKER_ATTENDANCE_INTENT_ALREADY_CONFIRMED",
  "WORKER_ATTENDANCE_PHOTO_UPLOAD_REQUIRED",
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
  "WORKER_ATTENDANCE_INVALID_UPLOAD_GRACE",
  "WORKER_ATTENDANCE_REAPER_CLAIM_MISMATCH",
  "WORKER_ATTENDANCE_PHOTO_NOT_FOUND",
  "WORKER_ATTENDANCE_PHOTO_ALREADY_PURGED",
  "WORKER_ATTENDANCE_PHOTO_PURGE_IN_PROGRESS",
  "WORKER_ATTENDANCE_PHOTO_PURGE_CLAIM_MISMATCH",
  "WORKER_ATTENDANCE_LEGAL_HOLD_REASON_REQUIRED",
  "WORKER_ATTENDANCE_RANGE_INVALID",
  "WORKER_ATTENDANCE_PAGINATION_INVALID",
]);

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
    !isUuid(raw.intent_id) ||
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
    intent_id: raw.intent_id,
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
    staging_photo_storage_key:
      typeof raw.staging_photo_storage_key === "string"
        ? raw.staging_photo_storage_key
        : null,
    committed_photo_storage_key:
      typeof raw.committed_photo_storage_key === "string"
        ? raw.committed_photo_storage_key
        : null,
  };
}

export type WorkerAttendanceRepository = {
  getContext(input: {
    auth_subject: string;
    app_user_id: string;
    session_id: string;
    max_shift_hours?: number;
  }): Promise<RepoOutcome<Record<string, unknown>>>;
  reserveIntent(input: {
    auth_subject: string;
    app_user_id: string;
    session_id: string;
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
    upload_inflight_grace_s?: number;
  }): Promise<RepoOutcome<Record<string, unknown>>>;
  getIntentForConfirm(input: {
    auth_subject: string;
    app_user_id: string;
    session_id: string;
    intent_id: string;
  }): Promise<RepoOutcome<IntentForConfirmRecord>>;
  confirmIntent(input: {
    auth_subject: string;
    app_user_id: string;
    session_id: string;
    intent_id: string;
    photo_uploaded: boolean;
  }): Promise<RepoOutcome<ConfirmedPunchResult>>;
  abortIntent(input: {
    auth_subject: string;
    app_user_id: string;
    session_id: string;
    intent_id: string;
    reason?: string | null;
  }): Promise<RepoOutcome<Record<string, unknown>>>;
  inspectIntentCommitState(input: {
    intent_id: string;
  }): Promise<RepoOutcome<IntentCommitStateRecord>>;
  claimExpiredIntents(input: {
    limit?: number;
    claim_stale_minutes?: number;
  }): Promise<RepoOutcome<ClaimedExpiredIntentsBatch>>;
  completeExpiredIntent(input: {
    intent_id: string;
    claim_token: string;
    reason?: string;
    object_deleted: boolean;
    recheck_delay_seconds?: number;
    active_copy_cleaned: boolean;
  }): Promise<RepoOutcome<CompleteExpiredIntentResult>>;
  claimExpiredPhotos(input: {
    limit?: number;
    claim_stale_minutes?: number;
  }): Promise<RepoOutcome<ClaimedExpiredPhotosBatch>>;
  completePhotoPurge(input: {
    photo_id: string;
    claim_token: string;
    purge_reason?: string;
  }): Promise<RepoOutcome<Record<string, unknown>>>;
  setPhotoLegalHold(input: {
    auth_subject: string;
    app_user_id: string;
    photo_id: string;
    hold: boolean;
    reason: string | null;
  }): Promise<RepoOutcome<Record<string, unknown>>>;
  listReconciliation(input: {
    auth_subject: string;
    app_user_id: string;
    from_date: string | null;
    to_date: string | null;
    project_id: string | null;
    page: number;
    page_size: number;
    max_shift_hours?: number;
  }): Promise<RepoOutcome<Record<string, unknown>>>;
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
    reserveIntent(input) {
      return callRpc(
        rpc,
        "worker_attendance_reserve_intent",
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
          p_upload_inflight_grace_s: input.upload_inflight_grace_s ?? 300,
        },
        (data) => (isRecord(data) ? data : null),
      );
    },
    getIntentForConfirm(input) {
      return callRpc(
        rpc,
        "worker_attendance_get_intent_for_confirm",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_session_id: input.session_id,
          p_intent_id: input.intent_id,
        },
        (data) => {
          if (!isRecord(data) || !isUuid(data.intent_id)) return null;
          if (
            data.status !== "RESERVED" &&
            data.status !== "CONFIRMED" &&
            data.status !== "EXPIRED" &&
            data.status !== "ABORTED"
          ) {
            return null;
          }
          const confirmedResult =
            data.confirmed_result === null
              ? null
              : parseConfirmedPunchResult(data.confirmed_result);
          if (data.confirmed_result !== null && confirmedResult === null) {
            return null;
          }
          return {
            intent_id: data.intent_id,
            status: data.status,
            photo_required: Boolean(data.photo_required),
            storage_bucket:
              typeof data.storage_bucket === "string"
                ? data.storage_bucket
                : null,
            photo_storage_key:
              typeof data.photo_storage_key === "string"
                ? data.photo_storage_key
                : null,
            committed_photo_storage_key:
              typeof data.committed_photo_storage_key === "string"
                ? data.committed_photo_storage_key
                : null,
            photo_sha256:
              typeof data.photo_sha256 === "string" ? data.photo_sha256 : null,
            photo_size_bytes:
              typeof data.photo_size_bytes === "number"
                ? data.photo_size_bytes
                : null,
            photo_mime_type:
              data.photo_mime_type === "image/jpeg" ||
              data.photo_mime_type === "image/png" ||
              data.photo_mime_type === "image/webp"
                ? data.photo_mime_type
                : null,
            expires_at:
              typeof data.expires_at === "string" ? data.expires_at : "",
            confirmed_result: confirmedResult,
          };
        },
      );
    },
    confirmIntent(input) {
      return callRpc(
        rpc,
        "worker_attendance_confirm_intent",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_session_id: input.session_id,
          p_intent_id: input.intent_id,
          p_photo_uploaded: input.photo_uploaded,
        },
        parseConfirmedPunchResult,
      );
    },
    abortIntent(input) {
      return callRpc(
        rpc,
        "worker_attendance_abort_intent",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_session_id: input.session_id,
          p_intent_id: input.intent_id,
          p_reason: input.reason ?? "CLIENT_ABORTED",
        },
        (data) => (isRecord(data) ? data : null),
      );
    },
    inspectIntentCommitState(input) {
      return callRpc(
        rpc,
        "worker_attendance_inspect_intent_commit_state",
        { p_intent_id: input.intent_id },
        (data) => {
          if (!isRecord(data) || typeof data.found !== "boolean") return null;
          if (!isUuid(data.intent_id)) return null;
          const confirmedResult =
            data.confirmed_result === null
              ? null
              : parseConfirmedPunchResult(data.confirmed_result);
          return {
            found: data.found,
            intent_id: data.intent_id,
            status:
              data.status === "RESERVED" ||
              data.status === "CONFIRMED" ||
              data.status === "EXPIRED" ||
              data.status === "ABORTED"
                ? data.status
                : null,
            confirmed: Boolean(data.confirmed),
            committed_event_id:
              typeof data.committed_event_id === "string"
                ? data.committed_event_id
                : null,
            committed_photo_id:
              typeof data.committed_photo_id === "string"
                ? data.committed_photo_id
                : null,
            committed_photo_referenced: Boolean(
              data.committed_photo_referenced,
            ),
            safe_to_delete_active_copy: Boolean(
              data.safe_to_delete_active_copy,
            ),
            storage_bucket:
              typeof data.storage_bucket === "string"
                ? data.storage_bucket
                : null,
            photo_storage_key:
              typeof data.photo_storage_key === "string"
                ? data.photo_storage_key
                : null,
            committed_photo_storage_key:
              typeof data.committed_photo_storage_key === "string"
                ? data.committed_photo_storage_key
                : null,
            confirmed_result: confirmedResult,
          };
        },
      );
    },
    claimExpiredIntents(input = {}) {
      return callRpc(
        rpc,
        "worker_attendance_claim_expired_intents",
        {
          p_limit: input.limit ?? 50,
          p_claim_stale_minutes: input.claim_stale_minutes ?? 10,
        },
        (data) => {
          if (
            !isRecord(data) ||
            typeof data.claim_token !== "string" ||
            typeof data.claimed_count !== "number" ||
            !Array.isArray(data.items)
          ) {
            return null;
          }
          const items: ClaimedExpiredIntentItem[] = [];
          for (const entry of data.items) {
            if (!isRecord(entry) || !isUuid(entry.intent_id)) return null;
            items.push({
              intent_id: entry.intent_id,
              worker_account_id: String(entry.worker_account_id ?? ""),
              status:
                entry.status === "RESERVED" ||
                entry.status === "EXPIRED" ||
                entry.status === "ABORTED"
                  ? entry.status
                  : "EXPIRED",
              storage_bucket:
                typeof entry.storage_bucket === "string"
                  ? entry.storage_bucket
                  : null,
              photo_storage_key:
                typeof entry.photo_storage_key === "string"
                  ? entry.photo_storage_key
                  : null,
              committed_photo_storage_key:
                typeof entry.committed_photo_storage_key === "string"
                  ? entry.committed_photo_storage_key
                  : null,
              committed_photo_referenced: Boolean(
                entry.committed_photo_referenced,
              ),
              safe_to_delete_active_copy: Boolean(
                entry.safe_to_delete_active_copy,
              ),
              expires_at:
                typeof entry.expires_at === "string" ? entry.expires_at : "",
              upload_url_expires_at:
                typeof entry.upload_url_expires_at === "string"
                  ? entry.upload_url_expires_at
                  : null,
              cleanup_eligible_final_at:
                typeof entry.cleanup_eligible_final_at === "string"
                  ? entry.cleanup_eligible_final_at
                  : null,
            });
          }
          return {
            claim_token: data.claim_token,
            claimed_count: data.claimed_count,
            items,
          };
        },
      );
    },
    completeExpiredIntent(input) {
      return callRpc(
        rpc,
        "worker_attendance_complete_expired_intent",
        {
          p_intent_id: input.intent_id,
          p_claim_token: input.claim_token,
          p_reason: input.reason ?? "TTL_EXPIRED",
          p_object_deleted: input.object_deleted,
          p_recheck_delay_seconds: input.recheck_delay_seconds ?? 60,
          p_active_copy_cleaned: input.active_copy_cleaned,
        },
        (data) => {
          if (!isRecord(data) || !isUuid(data.intent_id)) return null;
          return {
            ok: true,
            finalized: Boolean(data.finalized),
            cleanup_pending: Boolean(data.cleanup_pending),
            object_deleted: Boolean(data.object_deleted),
            active_copy_cleaned: Boolean(data.active_copy_cleaned),
            intent_id: data.intent_id,
            status: data.status === "ABORTED" ? "ABORTED" : "EXPIRED",
            abort_reason:
              typeof data.abort_reason === "string" ? data.abort_reason : null,
            reaped_at:
              typeof data.reaped_at === "string" ? data.reaped_at : null,
            next_reap_after:
              typeof data.next_reap_after === "string"
                ? data.next_reap_after
                : null,
            cleanup_eligible_final_at:
              typeof data.cleanup_eligible_final_at === "string"
                ? data.cleanup_eligible_final_at
                : null,
          };
        },
      );
    },
    claimExpiredPhotos(input = {}) {
      return callRpc(
        rpc,
        "worker_attendance_claim_expired_photos",
        {
          p_limit: input.limit ?? 50,
          p_claim_stale_minutes: input.claim_stale_minutes ?? 10,
        },
        (data) => {
          if (
            !isRecord(data) ||
            typeof data.claim_token !== "string" ||
            typeof data.claimed_count !== "number" ||
            !Array.isArray(data.items)
          ) {
            return null;
          }
          const items: ClaimedExpiredPhotoItem[] = [];
          for (const entry of data.items) {
            if (
              !isRecord(entry) ||
              !isUuid(entry.photo_id) ||
              !isUuid(entry.event_id) ||
              typeof entry.storage_key !== "string"
            ) {
              return null;
            }
            items.push({
              photo_id: entry.photo_id,
              event_id: entry.event_id,
              worker_account_id: String(entry.worker_account_id ?? ""),
              storage_bucket: String(entry.storage_bucket ?? ""),
              storage_key: entry.storage_key,
              expires_at: String(entry.expires_at ?? ""),
            });
          }
          return {
            claim_token: data.claim_token,
            claimed_count: data.claimed_count,
            items,
          };
        },
      );
    },
    completePhotoPurge(input) {
      return callRpc(
        rpc,
        "worker_attendance_complete_photo_purge",
        {
          p_photo_id: input.photo_id,
          p_claim_token: input.claim_token,
          p_purge_reason: input.purge_reason ?? "RETENTION_60D_EXPIRED",
        },
        (data) => (isRecord(data) ? data : null),
      );
    },
    setPhotoLegalHold(input) {
      return callRpc(
        rpc,
        "worker_attendance_set_photo_legal_hold",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_photo_id: input.photo_id,
          p_hold: input.hold,
          p_reason: input.reason,
        },
        (data) => (isRecord(data) ? data : null),
      );
    },
    listReconciliation(input) {
      return callRpc(
        rpc,
        "worker_attendance_reconciliation_list",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_from_date: input.from_date,
          p_to_date: input.to_date,
          p_project_id: input.project_id,
          p_page: input.page,
          p_page_size: input.page_size,
          p_max_shift_hours: input.max_shift_hours ?? 16,
        },
        (data) => (isRecord(data) ? data : null),
      );
    },
  };
}
