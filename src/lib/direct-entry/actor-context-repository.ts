import "server-only";

import type {
  ActorRepository,
  PartnerSessionVerificationResult,
} from "../auth/direct-entry-v2";

const INVALID_REPOSITORY_RECORD = Object.freeze({ repository_error: true });

type ActorContextRpc = (authSubject: string) => Promise<{
  data: unknown;
  error: unknown;
}>;

type ServiceRpc = (
  name: string,
  args: Record<string, unknown>,
) => Promise<{
  data: unknown;
  error: unknown;
}>;

function createServiceRoleRpc(): ActorContextRpc {
  const client = import("../supabase/server").then(({ createServiceSupabaseClient }) =>
    createServiceSupabaseClient()
  );
  return async (authSubject) => {
    const { data, error } = await (await client).rpc(
      "direct_entry_resolve_actor_context",
      { p_auth_subject: authSubject },
    );
    return { data, error };
  };
}

function createServiceRoleNamedRpc(): ServiceRpc {
  const client = import("../supabase/server").then(({ createServiceSupabaseClient }) =>
    createServiceSupabaseClient()
  );
  return async (name, args) => (await client).rpc(name, args);
}

function normalizePartnerSessionVerification(
  data: unknown,
): PartnerSessionVerificationResult {
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    return { ok: false, reason: "UNAUTHENTICATED" };
  }
  const record = data as Record<string, unknown>;
  if (record.ok === true) {
    return { ok: true };
  }
  if (
    record.reason === "ACTOR_PENDING_ACTIVATION" ||
    record.reason === "ACTOR_DISABLED" ||
    record.reason === "UNAUTHENTICATED"
  ) {
    return { ok: false, reason: record.reason };
  }
  return { ok: false, reason: "UNAUTHENTICATED" };
}

export function createDirectEntryActorRepository(
  rpc?: ActorContextRpc,
  namedRpc?: ServiceRpc,
): ActorRepository {
  let resolvedRpc = rpc;
  let resolvedNamedRpc = namedRpc;
  return {
    async loadByAuthSubject(authSubject: string, at: string): Promise<unknown> {
      void at;
      try {
        resolvedRpc ??= createServiceRoleRpc();
        const { data, error } = await resolvedRpc(authSubject);
        if (error) {
          console.error("[direct-entry] actor context RPC failed");
          return INVALID_REPOSITORY_RECORD;
        }
        return data;
      } catch {
        console.error("[direct-entry] actor context RPC unavailable");
        return INVALID_REPOSITORY_RECORD;
      }
    },
    async verifyPartnerSession(
      authSubject: string,
      sessionId: string,
    ): Promise<PartnerSessionVerificationResult> {
      try {
        resolvedNamedRpc ??= createServiceRoleNamedRpc();
        const { data, error } = await resolvedNamedRpc(
          "partner_account_verify_session",
          {
            p_auth_subject: authSubject,
            p_session_id: sessionId,
          },
        );
        if (error) {
          console.error("[direct-entry] partner session verification RPC failed");
          return { ok: false, reason: "UNAUTHENTICATED" };
        }
        return normalizePartnerSessionVerification(data);
      } catch {
        console.error("[direct-entry] partner session verification RPC unavailable");
        return { ok: false, reason: "UNAUTHENTICATED" };
      }
    },
  };
}
