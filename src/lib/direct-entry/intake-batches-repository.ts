/**
 * Repository boundary for intake batch list, batch worker entries detail, and
 * pending-confirmation intake cancellation.
 */
import "server-only";

import {
  projectCancelPendingIntakeResult,
  projectIntakeBatchDetail,
  projectIntakeBatchListPage,
  type CancelPendingIntakeRequest,
  type CancelPendingIntakeResult,
  type IntakeBatchDetail,
  type IntakeBatchListPage,
  type IntakeBatchListQuery,
} from "./intake-batches-contract.ts";
import { classifySubmissionTransitionError } from "./submission-transition-repository.ts";

type Rpc = (name: string, args: Record<string, unknown>) => Promise<{
  data: unknown;
  error: { code?: string; message?: string } | null;
}>;

type ActorRef = { auth_subject: string; app_user_id: string };

export type IntakeBatchReadOutcome<T> =
  | { ok: true; data: T }
  | { ok: false; kind: "denied" | "invalid" | "not-found" | "unavailable" };

export type IntakeBatchCancelOutcome =
  | { ok: true; data: CancelPendingIntakeResult }
  | {
      ok: false;
      kind: "denied" | "invalid" | "not-found" | "conflict" | "unavailable";
      code?: string;
    };

export const INTAKE_BATCHES_RPC_NAMES = Object.freeze([
  "direct_entry_list_intake_batches",
  "direct_entry_get_intake_batch_entries",
  "direct_entry_cancel_pending_intake",
] as const);

const SAFE_CANCEL_CONFLICT_MESSAGES = new Set([
  "INTAKE_BATCH_NOT_SUBMITTED",
  "INTAKE_ALREADY_VOIDED",
  "INTAKE_NOT_PENDING_CONFIRMATION",
  "INTAKE_NO_PENDING_ENTRIES",
  "INTAKE_HAS_APPROVED_SALARY_ADVANCE",
]);

export type IntakeBatchesRepository = {
  listIntakeBatches(input: ActorRef & IntakeBatchListQuery):
    Promise<IntakeBatchReadOutcome<IntakeBatchListPage>>;
  getIntakeBatchEntries(input: ActorRef & { submission_id: string }):
    Promise<IntakeBatchReadOutcome<IntakeBatchDetail>>;
  cancelPendingIntake(input: ActorRef & { submission_id: string } & CancelPendingIntakeRequest):
    Promise<IntakeBatchCancelOutcome>;
};

function serviceRoleRpc(): Rpc {
  const client = import("../supabase/server").then(({ createServiceSupabaseClient }) =>
    createServiceSupabaseClient(),
  );
  return async (name, args) => (await client).rpc(name, args);
}

function normalizeReadKind(
  kind: "conflict" | "denied" | "invalid" | "not-found" | "unavailable",
): "denied" | "invalid" | "not-found" | "unavailable" {
  return kind === "conflict" ? "unavailable" : kind;
}

export function createIntakeBatchesRepository(rpc?: Rpc): IntakeBatchesRepository {
  let resolvedRpc: Rpc | undefined = rpc;
  const callRpc: Rpc = async (name, args) => {
    resolvedRpc ??= serviceRoleRpc();
    return resolvedRpc(name, args);
  };

  return {
    async listIntakeBatches(input) {
      try {
        const { data, error } = await callRpc("direct_entry_list_intake_batches", {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_scope: input.scope,
          p_only_pending_confirmation: input.only_pending,
          p_search: input.search,
          p_page_size: input.page_size,
          p_cursor: input.cursor,
        });
        if (error) {
          return { ok: false, kind: normalizeReadKind(classifySubmissionTransitionError(error)) };
        }
        const projected = projectIntakeBatchListPage(data, { page_size: input.page_size });
        return projected ? { ok: true, data: projected } : { ok: false, kind: "unavailable" };
      } catch {
        console.error("[direct-entry] list intake batches RPC failed");
        return { ok: false, kind: "unavailable" };
      }
    },

    async getIntakeBatchEntries(input) {
      try {
        const { data, error } = await callRpc("direct_entry_get_intake_batch_entries", {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_submission_id: input.submission_id,
        });
        if (error) {
          return { ok: false, kind: normalizeReadKind(classifySubmissionTransitionError(error)) };
        }
        const projected = projectIntakeBatchDetail(data, { submission_id: input.submission_id });
        return projected ? { ok: true, data: projected } : { ok: false, kind: "unavailable" };
      } catch {
        console.error("[direct-entry] get intake batch entries RPC failed");
        return { ok: false, kind: "unavailable" };
      }
    },

    async cancelPendingIntake(input) {
      try {
        const { data, error } = await callRpc("direct_entry_cancel_pending_intake", {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_submission_id: input.submission_id,
          p_entry_id: input.entry_id,
          p_reason: input.reason,
          p_idempotency_key: input.idempotency_key,
        });
        if (error) {
          const kind = classifySubmissionTransitionError(error);
          const msg = typeof error.message === "string" ? error.message.trim() : "";
          return {
            ok: false,
            kind,
            ...(kind === "conflict" && SAFE_CANCEL_CONFLICT_MESSAGES.has(msg) ? { code: msg } : {}),
          };
        }
        const projected = projectCancelPendingIntakeResult(data, {
          submission_id: input.submission_id,
        });
        return projected ? { ok: true, data: projected } : { ok: false, kind: "unavailable" };
      } catch {
        console.error("[direct-entry] cancel pending intake RPC failed");
        return { ok: false, kind: "unavailable" };
      }
    },
  };
}
