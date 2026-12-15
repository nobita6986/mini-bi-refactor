import "server-only";

import { createServiceSupabaseClient } from "../supabase/server.ts";
import type {
  CrmPushEventType,
  DeletePushDeviceInput,
  MarkConversationReadInput,
  MarkConversationReadResult,
  PushDeviceDeleteResult,
  PushDeviceUpsertResult,
  PushErrorCode,
  ResolvedPushTargetsPayload,
  UpsertPushDeviceInput,
} from "./push-contract.ts";

export type PushActorRef = {
  auth_subject: string;
  app_user_id: string;
};

export type PushRepoResult<T> =
  | { ok: true; data: T }
  | { ok: false; code: PushErrorCode };

export type PushRpcCaller = (
  fn: string,
  args: Record<string, unknown>,
) => Promise<{
  data: unknown;
  error: { code?: string | null; message?: string | null; details?: string | null } | null;
}>;

export function mapPushRpcError(error: {
  code?: string | null;
  message?: string | null;
}): PushErrorCode {
  const code = (error.code ?? "").trim();
  const message = (error.message ?? "").trim();

  if (message.includes("CONVERSATION_NOT_FOUND")) {
    return "CONVERSATION_NOT_FOUND";
  }
  if (message.includes("CRM_FORBIDDEN")) {
    return "CRM_FORBIDDEN";
  }
  if (message.includes("PUSH_FORBIDDEN") || code === "42501" || code === "PT403") {
    return "FORBIDDEN";
  }
  if (
    message.includes("PUSH_VALIDATION_ERROR") ||
    message.includes("CRM_VALIDATION_ERROR") ||
    code === "PT400" ||
    code === "22P02" ||
    code === "23514"
  ) {
    return "PUSH_VALIDATION_ERROR";
  }
  if (code === "P0002") {
    return "CONVERSATION_NOT_FOUND";
  }
  return "PUSH_UNAVAILABLE";
}

function defaultServiceRpc(): PushRpcCaller {
  return async (fn, args) => {
    const client = createServiceSupabaseClient();
    const { data, error } = await client.rpc(fn, args);
    return {
      data,
      error: error
        ? { code: error.code, message: error.message, details: error.details }
        : null,
    };
  };
}

async function callPushRpc<T>(
  rpc: PushRpcCaller,
  fn: string,
  args: Record<string, unknown>,
): Promise<PushRepoResult<T>> {
  try {
    const { data, error } = await rpc(fn, args);
    if (error) {
      return { ok: false, code: mapPushRpcError(error) };
    }
    if (data === null || data === undefined) {
      return { ok: false, code: "PUSH_UNAVAILABLE" };
    }
    return { ok: true, data: data as T };
  } catch {
    return { ok: false, code: "PUSH_UNAVAILABLE" };
  }
}

export type PushRepository = {
  upsertPushDevice(
    input: PushActorRef & UpsertPushDeviceInput,
  ): Promise<PushRepoResult<PushDeviceUpsertResult>>;
  deletePushDevice(
    input: PushActorRef & DeletePushDeviceInput,
  ): Promise<PushRepoResult<PushDeviceDeleteResult>>;
  deactivatePushTokens(tokens: readonly string[]): Promise<PushRepoResult<number>>;
  markConversationRead(
    input: PushActorRef & MarkConversationReadInput,
  ): Promise<PushRepoResult<MarkConversationReadResult>>;
  resolveCrmInboxPushTargets(input: {
    conversation_id: string;
    event_type: CrmPushEventType;
    actor_app_user_id?: string | null;
  }): Promise<PushRepoResult<ResolvedPushTargetsPayload>>;
};

export function createPushRepository(
  rpc: PushRpcCaller = defaultServiceRpc(),
): PushRepository {
  return {
    upsertPushDevice(input) {
      return callPushRpc<PushDeviceUpsertResult>(rpc, "push_device_upsert_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_platform: input.platform,
        p_device_id: input.device_id,
        p_push_token: input.push_token,
        p_apns_environment: input.apns_environment,
        p_app_bundle_id: input.app_bundle_id,
        p_app_version: input.app_version,
      });
    },

    deletePushDevice(input) {
      return callPushRpc<PushDeviceDeleteResult>(rpc, "push_device_delete_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_platform: input.platform,
        p_device_id: input.device_id,
      });
    },

    deactivatePushTokens(tokens) {
      const normalized = Array.from(
        new Set(tokens.map((t) => t.trim()).filter((t) => t.length > 0)),
      );
      if (normalized.length === 0) {
        return Promise.resolve({ ok: true, data: 0 });
      }
      return callPushRpc<number>(rpc, "push_device_deactivate_tokens_internal_v1", {
        p_tokens: normalized,
      });
    },

    markConversationRead(input) {
      return callPushRpc<MarkConversationReadResult>(
        rpc,
        "crm_inbox_mark_conversation_read_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_conversation_id: input.conversation_id,
          p_read_through_at: input.read_through_at,
        },
      );
    },

    resolveCrmInboxPushTargets(input) {
      return callPushRpc<ResolvedPushTargetsPayload>(
        rpc,
        "crm_inbox_resolve_push_targets_internal_v1",
        {
          p_conversation_id: input.conversation_id,
          p_event_type: input.event_type,
          p_actor_app_user_id: input.actor_app_user_id ?? null,
        },
      );
    },
  };
}
