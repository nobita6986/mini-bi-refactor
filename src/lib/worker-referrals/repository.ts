import "server-only";

import { createServiceSupabaseClient } from "../supabase/server.ts";
import {
  isPlainObject,
  projectWorkerReferralItem,
  projectWorkerReferralsBiListPayload,
  projectWorkerReferralsRpcPayload,
  type WorkerReferralErrorCode,
  type WorkerReferralItem,
  type WorkerReferralProgressStatus,
  type WorkerReferralSourceMode,
  type WorkerReferralsBiListPayload,
  type WorkerReferralsRpcPayload,
} from "./contract.ts";

export type ReferralRepoOutcome<T> =
  | { ok: true; data: T }
  | { ok: false; code: WorkerReferralErrorCode };

export type WorkerReferralsRepository = {
  getWorkerReferrals(input: {
    auth_subject: string;
    app_user_id: string;
    limit: number;
    offset: number;
  }): Promise<ReferralRepoOutcome<WorkerReferralsRpcPayload>>;
  createWorkerReferral(input: {
    auth_subject: string;
    app_user_id: string;
    candidate_name: string;
    candidate_phone: string;
    brief_id: string | null;
    note: string | null;
    idempotency_key: string;
  }): Promise<ReferralRepoOutcome<{ idempotent_replay: boolean; referral: WorkerReferralItem }>>;
  listBiReferrals(input: {
    auth_subject: string;
    app_user_id: string;
    status: WorkerReferralProgressStatus | null;
    source_mode: WorkerReferralSourceMode | null;
    project_id: string | null;
    search: string | null;
    limit: number;
    offset: number;
  }): Promise<ReferralRepoOutcome<WorkerReferralsBiListPayload>>;
};

const KNOWN_SQL_TOKENS: readonly WorkerReferralErrorCode[] = [
  "WORKER_REFERRAL_FORBIDDEN",
  "WORKER_REFERRAL_SELF_FORBIDDEN",
  "WORKER_REFERRAL_DUPLICATE_ACTIVE",
  "WORKER_REFERRAL_IDEMPOTENCY_INVALID",
  "WORKER_REFERRAL_IDEMPOTENCY_CONFLICT",
  "WORKER_REFERRAL_INVALID_INPUT",
];

export function mapWorkerReferralRpcError(error: {
  code?: string | null;
  message?: string | null;
}): WorkerReferralErrorCode {
  const msg = typeof error.message === "string" ? error.message : "";
  for (const token of KNOWN_SQL_TOKENS) {
    if (msg.includes(token)) return token;
  }
  if (msg.includes("WORKER_COMPLAINT_FORBIDDEN")) return "WORKER_REFERRAL_FORBIDDEN";
  if (msg.includes("WORKER_ACCOUNT_LOCKED") || msg.includes("ACTOR_DISABLED")) {
    return "ACTOR_DISABLED";
  }
  if (msg.includes("WORKER_FORBIDDEN") || msg.includes("WORKER_PORTAL_FORBIDDEN")) {
    return "WORKER_FORBIDDEN";
  }
  if (error.code === "42501") return "WORKER_REFERRAL_FORBIDDEN";
  if (error.code === "PT409") return "WORKER_REFERRAL_DUPLICATE_ACTIVE";
  if (error.code === "22023") return "WORKER_REFERRAL_INVALID_INPUT";
  return "WORKER_REFERRAL_UNAVAILABLE";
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

export function createWorkerReferralsRepository(
  invokeRpc: RpcInvoker = defaultRpcInvoker(),
): WorkerReferralsRepository {
  async function callRpc<T>(
    name: string,
    args: Record<string, unknown>,
    project: (raw: unknown) => T | null,
  ): Promise<ReferralRepoOutcome<T>> {
    try {
      const { data, error } = await invokeRpc(name, args);
      if (error) {
        return { ok: false, code: mapWorkerReferralRpcError(error) };
      }
      const projected = project(data);
      if (!projected) {
        return { ok: false, code: "WORKER_REFERRAL_UNAVAILABLE" };
      }
      return { ok: true, data: projected };
    } catch {
      return { ok: false, code: "WORKER_REFERRAL_UNAVAILABLE" };
    }
  }

  return {
    getWorkerReferrals(input) {
      return callRpc(
        "worker_portal_get_referrals_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_limit: input.limit,
          p_offset: input.offset,
        },
        projectWorkerReferralsRpcPayload,
      );
    },

    createWorkerReferral(input) {
      return callRpc(
        "worker_portal_create_referral_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_candidate_name: input.candidate_name,
          p_candidate_phone: input.candidate_phone,
          p_brief_id: input.brief_id,
          p_note: input.note,
          p_idempotency_key: input.idempotency_key,
        },
        (raw) => {
          if (!isPlainObject(raw) || typeof raw.idempotent_replay !== "boolean") return null;
          const referral = projectWorkerReferralItem(raw.referral);
          return referral ? { idempotent_replay: raw.idempotent_replay, referral } : null;
        },
      );
    },

    listBiReferrals(input) {
      return callRpc(
        "worker_portal_bi_list_referrals_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_status: input.status,
          p_source_mode: input.source_mode,
          p_project_id: input.project_id,
          p_search: input.search,
          p_limit: input.limit,
          p_offset: input.offset,
        },
        projectWorkerReferralsBiListPayload,
      );
    },
  };
}
