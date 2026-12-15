import "server-only";

import { createServiceSupabaseClient } from "../supabase/server.ts";
import {
  projectApprovalCountsResult,
  projectApprovalInboxResult,
  type ApprovalCountsResult,
  type ApprovalErrorCode,
  type ApprovalInboxQuery,
  type ApprovalInboxResult,
} from "./contract.ts";

export type ApprovalActorRef = {
  auth_subject: string;
  app_user_id: string;
};

export type ApprovalRpc = (
  name: string,
  args: Record<string, unknown>,
) => Promise<{
  data: unknown;
  error: { code?: string | null; message?: string | null; details?: string | null } | null;
}>;

export type ApprovalOutcome<T> =
  | { ok: true; data: T }
  | { ok: false; code: ApprovalErrorCode };

export type ApprovalRepository = {
  listInbox(
    input: ApprovalActorRef & ApprovalInboxQuery,
  ): Promise<ApprovalOutcome<ApprovalInboxResult>>;
  getCounts(actor: ApprovalActorRef): Promise<ApprovalOutcome<ApprovalCountsResult>>;
};

const MESSAGE_TOKENS: ReadonlyArray<readonly [string, ApprovalErrorCode]> = [
  ["APPROVAL_FORBIDDEN", "APPROVAL_FORBIDDEN"],
  ["Direct entry actor mapping", "ACTOR_NOT_AVAILABLE"],
  ["ACTOR_NOT_AVAILABLE", "ACTOR_NOT_AVAILABLE"],
  ["APPROVAL_INVALID_QUERY", "APPROVAL_INVALID_QUERY"],
];

export function classifyApprovalError(
  error: { code?: string | null; message?: string | null } | null | undefined,
): ApprovalErrorCode {
  if (!error || typeof error !== "object") return "APPROVAL_UNAVAILABLE";

  const message = typeof error.message === "string" ? error.message.trim() : "";
  if (message.length > 0) {
    for (const [token, mapped] of MESSAGE_TOKENS) {
      if (message.includes(token)) return mapped;
    }
  }

  const sqlstate = typeof error.code === "string" ? error.code.trim() : "";
  if (sqlstate === "42501") return "APPROVAL_FORBIDDEN";
  if (sqlstate === "22023" || sqlstate === "22P02") return "APPROVAL_INVALID_QUERY";

  return "APPROVAL_UNAVAILABLE";
}

function serviceRoleRpc(): ApprovalRpc {
  return async (name, args) => {
    const client = createServiceSupabaseClient();
    const { data, error } = await client.rpc(name, args);
    return {
      data,
      error: error
        ? { code: error.code, message: error.message, details: error.details }
        : null,
    };
  };
}

export function createApprovalRepository(rpc?: ApprovalRpc): ApprovalRepository {
  const callRpc = rpc ?? serviceRoleRpc();

  async function call<T>(
    name: string,
    args: Record<string, unknown>,
    project: (data: unknown) => T | null,
  ): Promise<ApprovalOutcome<T>> {
    try {
      const { data, error } = await callRpc(name, args);
      if (error) {
        return { ok: false, code: classifyApprovalError(error) };
      }
      const projected = project(data);
      if (projected === null) {
        return { ok: false, code: "APPROVAL_UNAVAILABLE" };
      }
      return { ok: true, data: projected };
    } catch {
      return { ok: false, code: "APPROVAL_UNAVAILABLE" };
    }
  }

  return {
    listInbox(input) {
      return call(
        "approval_hub_list_inbox_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_tab: input.tab,
          p_source_kind: input.source_kind,
          p_project_id: input.project_id,
          p_search: input.search,
          p_limit: input.limit,
          p_offset: input.offset,
        },
        projectApprovalInboxResult,
      );
    },

    getCounts(actor) {
      return call(
        "approval_hub_get_counts_v1",
        {
          p_auth_subject: actor.auth_subject,
          p_app_user_id: actor.app_user_id,
        },
        projectApprovalCountsResult,
      );
    },
  };
}
