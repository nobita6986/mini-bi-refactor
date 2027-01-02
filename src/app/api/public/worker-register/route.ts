import "server-only";

import { readVerifiedSupabaseSessionId } from "@/lib/auth/direct-entry-session-core";
import {
  projectClientCapabilities,
  projectClientScopes,
  resolveActor,
} from "@/lib/auth/direct-entry-v2";
import { createSupabaseAuthClient } from "@/lib/auth/supabase-auth-client";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";
import { resolvePortalHostRole } from "@/lib/portal/host";
import {
  buildFallbackSelfRegisteredActor,
  handlePublicWorkerRegister,
  mapWorkerRegisterRpcError,
  type WorkerSelfRegisterBeginResult,
  type WorkerSelfRegisterFinalizeResult,
} from "@/lib/portal/worker-register-handler";
import { defaultWorkerRegisterRateLimiter } from "@/lib/portal/worker-register-rate-limit";
import { createServiceSupabaseClient } from "@/lib/supabase/server";
import { isWorkerPortalEnabled } from "@/lib/worker-portal/feature-flags";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function projectBeginResult(raw: unknown): WorkerSelfRegisterBeginResult | null {
  if (!isRecord(raw)) return null;
  if (
    typeof raw.intent_id !== "string" ||
    typeof raw.intent_token !== "string" ||
    typeof raw.internal_login_code !== "string" ||
    typeof raw.internal_email !== "string" ||
    typeof raw.display_name !== "string" ||
    typeof raw.registration_phone !== "string" ||
    typeof raw.login_username !== "string" ||
    (raw.cccd_normalized !== null && typeof raw.cccd_normalized !== "string") ||
    typeof raw.expires_at !== "string"
  ) {
    return null;
  }
  return {
    intent_id: raw.intent_id,
    intent_token: raw.intent_token,
    internal_login_code: raw.internal_login_code,
    internal_email: raw.internal_email,
    display_name: raw.display_name,
    registration_phone: raw.registration_phone,
    login_username: raw.login_username,
    cccd_normalized: raw.cccd_normalized,
    expires_at: raw.expires_at,
  };
}

function projectFinalizeResult(raw: unknown): WorkerSelfRegisterFinalizeResult | null {
  if (!isRecord(raw)) return null;
  if (
    typeof raw.worker_account_id !== "string" ||
    typeof raw.app_user_id !== "string" ||
    typeof raw.worker_id !== "string" ||
    typeof raw.worker_code !== "string" ||
    typeof raw.login_username !== "string" ||
    typeof raw.registration_phone !== "string" ||
    typeof raw.referral_code !== "string" ||
    (raw.cccd_masked !== null && typeof raw.cccd_masked !== "string") ||
    (raw.cccd_last4 !== null && typeof raw.cccd_last4 !== "string")
  ) {
    return null;
  }
  return {
    worker_account_id: raw.worker_account_id,
    app_user_id: raw.app_user_id,
    worker_id: raw.worker_id,
    worker_code: raw.worker_code,
    login_username: raw.login_username,
    registration_phone: raw.registration_phone,
    referral_code: raw.referral_code,
    account_origin: "SELF_REGISTERED",
    cccd_masked: raw.cccd_masked,
    cccd_last4: raw.cccd_last4,
  };
}

export async function POST(request: Request): Promise<Response> {
  const isPublicJobsHost =
    resolvePortalHostRole(request.headers.get("host")) === "public-jobs";
  const workerPortalEnabled = isWorkerPortalEnabled(
    process.env.WORKER_PORTAL_ENABLED,
  );

  if (!isPublicJobsHost || !workerPortalEnabled) {
    return handlePublicWorkerRegister(request, {
      isPublicJobsHost,
      workerPortalEnabled,
      rateLimiter: defaultWorkerRegisterRateLimiter,
      begin: async () => ({ ok: false, code: "REGISTRATION_UNAVAILABLE" }),
      createAuthUser: async () => ({
        ok: false,
        code: "REGISTRATION_UNAVAILABLE",
        error_code: "disabled",
      }),
      deleteAuthUser: async () => undefined,
      finalize: async () => ({ ok: false, code: "REGISTRATION_UNAVAILABLE" }),
      fail: async () => undefined,
      signInAndProjectActor: async () => ({ ok: false }),
    });
  }

  const serviceClient = createServiceSupabaseClient();

  return handlePublicWorkerRegister(request, {
    isPublicJobsHost,
    workerPortalEnabled,
    rateLimiter: defaultWorkerRegisterRateLimiter,
    async begin(input) {
      const { data, error } = await serviceClient.rpc(
        "worker_account_self_register_begin",
        {
          p_display_name: input.display_name,
          p_phone: input.phone,
          p_username: input.username,
          p_cccd: input.cccd,
          p_idempotency_key: input.idempotency_key,
        },
      );
      if (error) {
        return { ok: false, code: mapWorkerRegisterRpcError(error) };
      }
      const projected = projectBeginResult(data);
      if (!projected) {
        return { ok: false, code: "REGISTRATION_UNAVAILABLE" };
      }
      return { ok: true, data: projected };
    },
    async createAuthUser(input) {
      try {
        const { data, error } = await serviceClient.auth.admin.createUser({
          email: input.email,
          password: input.password,
          email_confirm: true,
          app_metadata: { account_intent: input.intent_token },
        });
        if (error || !data?.user?.id) {
          const code =
            typeof error?.code === "string" && error.code.trim()
              ? error.code.trim().toLowerCase().slice(0, 64)
              : "auth_create_failed";
          return { ok: false, code: "REGISTRATION_UNAVAILABLE", error_code: code };
        }
        return { ok: true, auth_subject: data.user.id };
      } catch {
        return {
          ok: false,
          code: "REGISTRATION_UNAVAILABLE",
          error_code: "auth_create_exception",
        };
      }
    },
    async deleteAuthUser(authSubject) {
      await serviceClient.auth.admin.deleteUser(authSubject);
    },
    async finalize(input) {
      const { data, error } = await serviceClient.rpc(
        "worker_account_self_register_finalize",
        {
          p_intent_id: input.intent_id,
          p_intent_token: input.intent_token,
          p_created_auth_subject: input.created_auth_subject,
        },
      );
      if (error) {
        return { ok: false, code: mapWorkerRegisterRpcError(error) };
      }
      const projected = projectFinalizeResult(data);
      if (!projected) {
        return { ok: false, code: "REGISTRATION_UNAVAILABLE" };
      }
      return { ok: true, data: projected };
    },
    async fail(input) {
      await serviceClient.rpc("worker_account_self_register_fail", {
        p_intent_id: input.intent_id,
        p_intent_token: input.intent_token,
        p_error_code: input.error_code,
      });
    },
    async signInAndProjectActor(input) {
      const authClient = await createSupabaseAuthClient();
      const signedIn = await authClient.auth.signInWithPassword({
        email: input.email,
        password: input.password,
      });
      if (signedIn.error || !signedIn.data.user?.id) {
        return { ok: false };
      }
      const userId = signedIn.data.user.id;
      const accessToken = signedIn.data.session?.access_token ?? undefined;
      const resolved = await resolveActor({
        session: {
          auth_subject: userId,
          provider: "supabase",
          authenticated_at: null,
          read_session_id: () =>
            readVerifiedSupabaseSessionId(authClient, userId, accessToken),
        },
        repository: createDirectEntryActorRepository(),
        at: new Date().toISOString(),
      });
      if (!resolved.ok || !resolved.actor.worker_account) {
        return {
          ok: true,
          actor: buildFallbackSelfRegisteredActor(input.finalized, input.display_name),
        };
      }
      const actor = resolved.actor;
      const wa = actor.worker_account!;
      return {
        ok: true,
        actor: {
          app_user_id: actor.app_user_id,
          display_name: actor.display_name,
          capabilities: projectClientCapabilities(actor),
          scopes: projectClientScopes(actor),
          self_recruiter_suggestion: actor.self_recruiter_suggestion,
          worker_account: {
            cccd_masked: wa.cccd_masked ?? null,
            cccd_last4: wa.cccd_last4 ?? null,
            login_username: wa.login_username ?? input.finalized.login_username,
            account_origin: wa.account_origin ?? "SELF_REGISTERED",
            registration_phone: wa.registration_phone ?? input.finalized.registration_phone,
            referral_code: wa.referral_code ?? input.finalized.referral_code,
            account_state: wa.account_state,
            must_change_password: wa.must_change_password,
            verified_episode_count: wa.verified_episode_count,
          },
        },
      };
    },
  });
}
