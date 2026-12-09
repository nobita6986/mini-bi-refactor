import "server-only";

import type {
  ActorRepository,
  InternalSessionVerificationResult,
  PartnerSessionVerificationResult,
  WorkerLoginIdentifierResult,
  WorkerSessionVerificationResult,
} from "../auth/direct-entry-v2";

const WORKER_LOGIN_CODE_PATTERN = /^nld_[a-f0-9]{32}$/;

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

function normalizeWorkerSessionVerification(
  data: unknown,
): WorkerSessionVerificationResult {
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    return { ok: false, reason: "UNAUTHENTICATED" };
  }
  const record = data as Record<string, unknown>;
  if (record.ok === true) {
    return { ok: true };
  }
  if (record.reason === "ACTOR_DISABLED") {
    return { ok: false, reason: "ACTOR_DISABLED" };
  }
  return { ok: false, reason: "UNAUTHENTICATED" };
}

function normalizeInternalSessionVerification(
  data: unknown,
): InternalSessionVerificationResult {
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    return { ok: false, reason: "UNAUTHENTICATED" };
  }
  const record = data as Record<string, unknown>;
  if (record.ok === true) {
    return { ok: true };
  }
  if (record.reason === "ACTOR_DISABLED") {
    return { ok: false, reason: "ACTOR_DISABLED" };
  }
  return { ok: false, reason: "UNAUTHENTICATED" };
}

function normalizeWorkerLoginIdentifier(
  data: unknown,
): WorkerLoginIdentifierResult {
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    return { ok: false, reason: "UNAVAILABLE" };
  }
  const record = data as Record<string, unknown>;
  if (record.found !== true) {
    return { ok: false, reason: "NOT_FOUND" };
  }
  if (
    typeof record.internal_login_code !== "string" ||
    !WORKER_LOGIN_CODE_PATTERN.test(record.internal_login_code) ||
    (record.account_state !== "ACTIVE" && record.account_state !== "LOCKED") ||
    typeof record.enabled !== "boolean"
  ) {
    return { ok: false, reason: "UNAVAILABLE" };
  }
  return {
    ok: true,
    internal_login_code: record.internal_login_code,
    account_state: record.account_state,
    enabled: record.enabled,
  };
}

export async function markWorkerPasswordChanged(
  input: { auth_subject: string; app_user_id: string },
  namedRpc?: ServiceRpc,
): Promise<{ ok: boolean }> {
  try {
    const call = namedRpc ?? createServiceRoleNamedRpc();
    const { data, error } = await call("worker_account_mark_password_changed", {
      p_auth_subject: input.auth_subject,
      p_app_user_id: input.app_user_id,
    });
    if (error || typeof data !== "object" || data === null || Array.isArray(data)) {
      return { ok: false };
    }
    return { ok: (data as Record<string, unknown>).ok === true };
  } catch {
    return { ok: false };
  }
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
    async verifyWorkerSession(
      authSubject: string,
      sessionId: string,
    ): Promise<WorkerSessionVerificationResult> {
      try {
        resolvedNamedRpc ??= createServiceRoleNamedRpc();
        const { data, error } = await resolvedNamedRpc(
          "worker_account_verify_session",
          {
            p_auth_subject: authSubject,
            p_session_id: sessionId,
          },
        );
        if (error) {
          console.error("[direct-entry] worker session verification RPC failed");
          return { ok: false, reason: "UNAUTHENTICATED" };
        }
        return normalizeWorkerSessionVerification(data);
      } catch {
        console.error("[direct-entry] worker session verification RPC unavailable");
        return { ok: false, reason: "UNAUTHENTICATED" };
      }
    },
    async verifyInternalSession(
      authSubject: string,
      sessionId: string,
    ): Promise<InternalSessionVerificationResult> {
      try {
        resolvedNamedRpc ??= createServiceRoleNamedRpc();
        const { data, error } = await resolvedNamedRpc(
          "direct_entry_verify_internal_session",
          {
            p_auth_subject: authSubject,
            p_session_id: sessionId,
          },
        );
        if (error) {
          console.error("[direct-entry] internal session verification RPC failed");
          return { ok: false, reason: "UNAUTHENTICATED" };
        }
        return normalizeInternalSessionVerification(data);
      } catch {
        console.error("[direct-entry] internal session verification RPC unavailable");
        return { ok: false, reason: "UNAUTHENTICATED" };
      }
    },
    async resolveWorkerLoginIdentifier(
      cccdNormalized: string,
    ): Promise<WorkerLoginIdentifierResult> {
      try {
        resolvedNamedRpc ??= createServiceRoleNamedRpc();
        const { data, error } = await resolvedNamedRpc(
          "worker_account_resolve_login_identifier",
          {
            p_cccd: cccdNormalized,
          },
        );
        if (error) {
          console.error("[direct-entry] worker login identifier RPC failed");
          return { ok: false, reason: "UNAVAILABLE" };
        }
        return normalizeWorkerLoginIdentifier(data);
      } catch {
        console.error("[direct-entry] worker login identifier RPC unavailable");
        return { ok: false, reason: "UNAVAILABLE" };
      }
    },
  };
}
