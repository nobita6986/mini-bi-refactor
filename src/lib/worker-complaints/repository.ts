import "server-only";

import { createServiceSupabaseClient } from "../supabase/server.ts";
import {
  WORKER_COMPLAINT_CLEAR_UUID_SENTINEL,
  isPlainObject,
  projectWorkerComplaintAnalyticsPayload,
  projectWorkerComplaintBiAccess,
  projectWorkerComplaintBiDetail,
  projectWorkerComplaintBiListPayload,
  projectWorkerComplaintBiMessage,
  projectWorkerComplaintDetail,
  projectWorkerComplaintMessage,
  projectWorkerComplaintPhotoMeta,
  projectWorkerComplaintsListPayload,
  type WorkerComplaintAnalyticsPayload,
  type WorkerComplaintBiAccess,
  type WorkerComplaintBiDetail,
  type WorkerComplaintBiListPayload,
  type WorkerComplaintBiMessage,
  type WorkerComplaintCategory,
  type WorkerComplaintDetail,
  type WorkerComplaintErrorCode,
  type WorkerComplaintMessage,
  type WorkerComplaintMessageVisibility,
  type WorkerComplaintPhotoMeta,
  type WorkerComplaintQualityVerdict,
  type WorkerComplaintQualityVerdictFilter,
  type WorkerComplaintRoutingTier,
  type WorkerComplaintStatus,
  type WorkerComplaintsListPayload,
} from "./contract.ts";

export type RepoOutcome<T> =
  | { ok: true; data: T }
  | { ok: false; code: WorkerComplaintErrorCode };

export type ComplaintPhotoUploadRecord = {
  photo_id: string;
  sort_order: number;
  storage_bucket: string;
  storage_key: string;
  mime_type: "image/jpeg" | "image/png" | "image/webp";
  size_bytes: number;
  sha256: string;
};

export type WorkerComplaintsRepository = {
  listWorkerComplaints(input: {
    auth_subject: string;
    app_user_id: string;
    status: WorkerComplaintStatus | null;
    limit: number;
    offset: number;
  }): Promise<RepoOutcome<WorkerComplaintsListPayload>>;
  createWorkerComplaint(input: {
    auth_subject: string;
    app_user_id: string;
    category: WorkerComplaintCategory;
    title?: string | null;
    description: string;
    entry_id: string | null;
    is_confidential_to_pm: boolean;
    photos: ComplaintPhotoUploadRecord[];
    idempotency_key: string;
    complaint_id: string;
  }): Promise<RepoOutcome<{ idempotent_replay: boolean; complaint: WorkerComplaintDetail }>>;
  getWorkerComplaint(input: {
    auth_subject: string;
    app_user_id: string;
    complaint_id: string;
  }): Promise<RepoOutcome<{ complaint: WorkerComplaintDetail }>>;
  addWorkerComplaintMessage(input: {
    auth_subject: string;
    app_user_id: string;
    complaint_id: string;
    body: string;
    idempotency_key: string;
  }): Promise<RepoOutcome<{ idempotent_replay: boolean; message: WorkerComplaintMessage }>>;
  appealWorkerComplaint(input: {
    auth_subject: string;
    app_user_id: string;
    complaint_id: string;
    reason: string;
    idempotency_key: string;
  }): Promise<RepoOutcome<{ idempotent_replay: boolean; complaint: WorkerComplaintDetail }>>;
  getWorkerComplaintPhotoMeta(input: {
    auth_subject: string;
    app_user_id: string;
    complaint_id: string;
    photo_id: string;
  }): Promise<RepoOutcome<WorkerComplaintPhotoMeta>>;

  // Internal BI
  getBiAccess(input: {
    auth_subject: string;
    app_user_id: string;
  }): Promise<RepoOutcome<WorkerComplaintBiAccess>>;
  listBiComplaints(input: {
    auth_subject: string;
    app_user_id: string;
    status: WorkerComplaintStatus | null;
    category: WorkerComplaintCategory | null;
    project_id: string | null;
    routing_tier: WorkerComplaintRoutingTier | null;
    search: string | null;
    assignee?: string | null;
    appealed_only?: boolean;
    quality_verdict?: WorkerComplaintQualityVerdictFilter | null;
    limit: number;
    offset: number;
  }): Promise<RepoOutcome<WorkerComplaintBiListPayload>>;
  getBiComplaint(input: {
    auth_subject: string;
    app_user_id: string;
    complaint_id: string;
  }): Promise<RepoOutcome<{ complaint: WorkerComplaintBiDetail; access: WorkerComplaintBiAccess }>>;
  updateBiComplaint(input: {
    auth_subject: string;
    app_user_id: string;
    complaint_id: string;
    expected_version: number;
    status: WorkerComplaintStatus | null;
    resolution_summary: string | null;
    has_resolution_summary: boolean;
    escalate_to_hr_bod: boolean;
    claim_self?: boolean;
    has_assigned_app_user_id?: boolean;
    assigned_app_user_id?: string | null;
    has_quality_verdict?: boolean;
    quality_verdict?: WorkerComplaintQualityVerdict | null;
    has_quality_verdict_note?: boolean;
    quality_verdict_note?: string | null;
    has_target_pm_app_user_id?: boolean;
    target_pm_app_user_id?: string | null;
    idempotency_key: string | null;
  }): Promise<RepoOutcome<{ complaint: WorkerComplaintBiDetail }>>;
  addBiComplaintMessage(input: {
    auth_subject: string;
    app_user_id: string;
    complaint_id: string;
    body: string;
    visibility: WorkerComplaintMessageVisibility;
    idempotency_key: string | null;
  }): Promise<RepoOutcome<{ idempotent_replay: boolean; message: WorkerComplaintBiMessage }>>;
  getBiComplaintPhotoMeta(input: {
    auth_subject: string;
    app_user_id: string;
    complaint_id: string;
    photo_id: string;
  }): Promise<RepoOutcome<WorkerComplaintPhotoMeta>>;
  getBiComplaintsAnalytics(input: {
    auth_subject: string;
    app_user_id: string;
    from_date: string | null;
    to_date: string | null;
  }): Promise<RepoOutcome<WorkerComplaintAnalyticsPayload>>;
};

const KNOWN_SQL_ERROR_TOKENS: readonly WorkerComplaintErrorCode[] = [
  "WORKER_COMPLAINT_FORBIDDEN",
  "WORKER_COMPLAINT_NOT_FOUND",
  "WORKER_COMPLAINT_PHOTO_NOT_FOUND",
  "WORKER_COMPLAINT_CLOSED",
  "WORKER_COMPLAINT_APPEAL_NOT_ALLOWED",
  "WORKER_COMPLAINT_ENTRY_INVALID",
  "WORKER_COMPLAINT_TOO_MANY_PHOTOS",
  "WORKER_COMPLAINT_PHOTO_INVALID",
  "WORKER_COMPLAINT_IDEMPOTENCY_INVALID",
  "WORKER_COMPLAINT_IDEMPOTENCY_CONFLICT",
  "WORKER_COMPLAINT_VERSION_CONFLICT",
  "WORKER_COMPLAINT_INVALID_INPUT",
];

export function mapWorkerComplaintRpcError(error: {
  code?: string | null;
  message?: string | null;
}): WorkerComplaintErrorCode {
  const msg = typeof error.message === "string" ? error.message : "";
  for (const token of KNOWN_SQL_ERROR_TOKENS) {
    if (msg.includes(token)) return token;
  }
  if (msg.includes("WORKER_ACCOUNT_LOCKED") || msg.includes("ACTOR_DISABLED")) {
    return "ACTOR_DISABLED";
  }
  if (msg.includes("WORKER_FORBIDDEN") || msg.includes("WORKER_PORTAL_FORBIDDEN")) {
    return "WORKER_FORBIDDEN";
  }
  if (error.code === "42501") return "WORKER_COMPLAINT_FORBIDDEN";
  if (error.code === "P0002") return "WORKER_COMPLAINT_NOT_FOUND";
  if (error.code === "PT409") return "WORKER_COMPLAINT_VERSION_CONFLICT";
  if (error.code === "22023") return "WORKER_COMPLAINT_INVALID_INPUT";
  return "WORKER_COMPLAINT_UNAVAILABLE";
}

type RpcInvoker = (
  name: string,
  args: Record<string, unknown>,
) => Promise<{ data: unknown; error: { code?: string | null; message?: string | null } | null }>;

function defaultRpcInvoker(): RpcInvoker {
  return async (name, args) => {
    const client = createServiceSupabaseClient({
      fetch: (url, init) => fetch(url, { ...init, cache: "no-store" }),
    });
    const result = await client.rpc(name, args);
    return {
      data: result.data,
      error: result.error
        ? { code: result.error.code ?? null, message: result.error.message ?? null }
        : null,
    };
  };
}

export function createWorkerComplaintsRepository(
  invokeRpc: RpcInvoker = defaultRpcInvoker(),
): WorkerComplaintsRepository {
  async function callRpc<T>(
    name: string,
    args: Record<string, unknown>,
    project: (raw: unknown) => T | null,
  ): Promise<RepoOutcome<T>> {
    try {
      const { data, error } = await invokeRpc(name, args);
      if (error) {
        return { ok: false, code: mapWorkerComplaintRpcError(error) };
      }
      const projected = project(data);
      if (!projected) {
        return { ok: false, code: "WORKER_COMPLAINT_UNAVAILABLE" };
      }
      return { ok: true, data: projected };
    } catch {
      return { ok: false, code: "WORKER_COMPLAINT_UNAVAILABLE" };
    }
  }

  return {
    listWorkerComplaints(input) {
      return callRpc(
        "worker_portal_list_complaints_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_status: input.status,
          p_limit: input.limit,
          p_offset: input.offset,
        },
        projectWorkerComplaintsListPayload,
      );
    },

    createWorkerComplaint(input) {
      return callRpc(
        "worker_portal_create_complaint_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_category: input.category,
          p_title: input.title ?? null,
          p_description: input.description,
          p_entry_id: input.entry_id,
          p_is_confidential_to_pm: input.is_confidential_to_pm,
          p_photos: input.photos,
          p_idempotency_key: input.idempotency_key,
          p_complaint_id: input.complaint_id,
        },
        (raw) => {
          if (!isPlainObject(raw) || typeof raw.idempotent_replay !== "boolean") return null;
          const complaint = projectWorkerComplaintDetail(raw.complaint);
          if (!complaint) return null;
          return { idempotent_replay: raw.idempotent_replay, complaint };
        },
      );
    },

    getWorkerComplaint(input) {
      return callRpc(
        "worker_portal_get_complaint_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_complaint_id: input.complaint_id,
        },
        (raw) => {
          if (!isPlainObject(raw)) return null;
          const complaint = projectWorkerComplaintDetail(raw.complaint);
          return complaint ? { complaint } : null;
        },
      );
    },

    addWorkerComplaintMessage(input) {
      return callRpc(
        "worker_portal_add_complaint_message_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_complaint_id: input.complaint_id,
          p_body: input.body,
          p_idempotency_key: input.idempotency_key,
        },
        (raw) => {
          if (!isPlainObject(raw) || typeof raw.idempotent_replay !== "boolean") return null;
          const message = projectWorkerComplaintMessage(raw.message);
          return message ? { idempotent_replay: raw.idempotent_replay, message } : null;
        },
      );
    },

    appealWorkerComplaint(input) {
      return callRpc(
        "worker_portal_appeal_complaint_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_complaint_id: input.complaint_id,
          p_reason: input.reason,
          p_idempotency_key: input.idempotency_key,
        },
        (raw) => {
          if (!isPlainObject(raw) || typeof raw.idempotent_replay !== "boolean") return null;
          const complaint = projectWorkerComplaintDetail(raw.complaint);
          return complaint ? { idempotent_replay: raw.idempotent_replay, complaint } : null;
        },
      );
    },

    getWorkerComplaintPhotoMeta(input) {
      return callRpc(
        "worker_portal_get_complaint_photo_meta_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_complaint_id: input.complaint_id,
          p_photo_id: input.photo_id,
        },
        projectWorkerComplaintPhotoMeta,
      );
    },

    getBiAccess(input) {
      return callRpc(
        "worker_portal_bi_get_complaints_access_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
        },
        projectWorkerComplaintBiAccess,
      );
    },

    listBiComplaints(input) {
      return callRpc(
        "worker_portal_bi_list_complaints_v2",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_status: input.status,
          p_category: input.category,
          p_project_id: input.project_id,
          p_routing_tier: input.routing_tier,
          p_search: input.search,
          p_assignee: input.assignee ?? null,
          p_appealed_only: input.appealed_only ?? false,
          p_quality_verdict: input.quality_verdict ?? null,
          p_limit: input.limit,
          p_offset: input.offset,
        },
        projectWorkerComplaintBiListPayload,
      );
    },

    getBiComplaint(input) {
      return callRpc(
        "worker_portal_bi_get_complaint_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_complaint_id: input.complaint_id,
        },
        (raw) => {
          if (!isPlainObject(raw)) return null;
          const complaint = projectWorkerComplaintBiDetail(raw.complaint);
          const access = projectWorkerComplaintBiAccess(raw.access);
          return complaint && access ? { complaint, access } : null;
        },
      );
    },

    updateBiComplaint(input) {
      return callRpc(
        "worker_portal_bi_manage_complaint_v2",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_complaint_id: input.complaint_id,
          p_expected_version: input.expected_version,
          p_status: input.status,
          p_resolution_summary: input.has_resolution_summary ? (input.resolution_summary ?? "") : null,
          p_escalate_to_hr_bod: input.escalate_to_hr_bod,
          p_claim_self: input.claim_self ?? false,
          p_assigned_app_user_id: input.has_assigned_app_user_id
            ? (input.assigned_app_user_id ?? WORKER_COMPLAINT_CLEAR_UUID_SENTINEL)
            : null,
          p_quality_verdict: input.has_quality_verdict ? (input.quality_verdict ?? "") : null,
          p_quality_verdict_note: input.has_quality_verdict_note
            ? (input.quality_verdict_note ?? "")
            : null,
          p_target_pm_app_user_id: input.has_target_pm_app_user_id
            ? (input.target_pm_app_user_id ?? WORKER_COMPLAINT_CLEAR_UUID_SENTINEL)
            : null,
          p_idempotency_key: input.idempotency_key,
        },
        (raw) => {
          if (!isPlainObject(raw)) return null;
          const complaint = projectWorkerComplaintBiDetail(raw.complaint);
          return complaint ? { complaint } : null;
        },
      );
    },

    addBiComplaintMessage(input) {
      return callRpc(
        "worker_portal_bi_add_complaint_message_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_complaint_id: input.complaint_id,
          p_body: input.body,
          p_visibility: input.visibility,
          p_idempotency_key: input.idempotency_key,
        },
        (raw) => {
          if (!isPlainObject(raw) || typeof raw.idempotent_replay !== "boolean") return null;
          const message = projectWorkerComplaintBiMessage(raw.message);
          return message ? { idempotent_replay: raw.idempotent_replay, message } : null;
        },
      );
    },

    getBiComplaintPhotoMeta(input) {
      return callRpc(
        "worker_portal_bi_get_complaint_photo_meta_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_complaint_id: input.complaint_id,
          p_photo_id: input.photo_id,
        },
        projectWorkerComplaintPhotoMeta,
      );
    },

    getBiComplaintsAnalytics(input) {
      return callRpc(
        "worker_portal_bi_complaints_analytics_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_from_date: input.from_date,
          p_to_date: input.to_date,
        },
        projectWorkerComplaintAnalyticsPayload,
      );
    },
  };
}
