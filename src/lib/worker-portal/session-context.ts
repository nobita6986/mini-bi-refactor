import "server-only";

import type { DirectEntrySessionResult } from "../auth/direct-entry-session-core.ts";
import type { WorkerAccountState } from "../auth/direct-entry-v2.ts";
import { isUuid } from "../http/direct-entry-api-guard.ts";

export type WorkerPortalSessionActor = {
  auth_subject: string;
  app_user_id: string;
  worker_account_id: string;
  session_id?: string;
  display_name: string;
  cccd_masked: string | null;
  cccd_last4: string | null;
  login_username?: string | null;
  account_origin?: string | null;
  registration_phone?: string | null;
  referral_code?: string | null;
  account_state: WorkerAccountState;
  activated_at: string | null;
  must_change_password: boolean;
  verified_episode_count: number;
};

export type WorkerPortalSessionResult =
  | { ok: true; worker: WorkerPortalSessionActor }
  | {
      ok: false;
      status: 401 | 403 | 404;
      code: "UNAUTHENTICATED" | "ACTOR_DISABLED" | "WORKER_FORBIDDEN" | "NOT_FOUND";
    };

export type WorkerPortalSessionDeps = {
  resolveSession?: () => Promise<DirectEntrySessionResult>;
  enabledFlag?: string | undefined;
};

async function loadDefaultWorkerSession(): Promise<DirectEntrySessionResult> {
  const [{ getDirectEntryActor }, { createDirectEntryActorRepository }] = await Promise.all([
    import("../auth/direct-entry-session"),
    import("../direct-entry/actor-context-repository"),
  ]);
  return getDirectEntryActor(createDirectEntryActorRepository());
}

/**
 * Canonical T1C session resolver for Worker Portal pages & routes.
 * Fail-closed: rejects when WORKER_PORTAL_ENABLED !== "true" (404 NOT_FOUND),
 * unauthenticated/revoked sessions (401 UNAUTHENTICATED), locked/disabled worker
 * accounts (403 ACTOR_DISABLED), and HRP/Vendor/CTV sessions (403 WORKER_FORBIDDEN).
 */
export async function resolveWorkerPortalSession(
  deps: WorkerPortalSessionDeps = {},
): Promise<WorkerPortalSessionResult> {
  const enabledFlag = deps.enabledFlag ?? process.env.WORKER_PORTAL_ENABLED;
  if (enabledFlag !== "true") {
    return { ok: false, status: 404, code: "NOT_FOUND" };
  }

  let session: DirectEntrySessionResult;
  try {
    session = deps.resolveSession
      ? await deps.resolveSession()
      : await loadDefaultWorkerSession();
  } catch {
    return { ok: false, status: 401, code: "UNAUTHENTICATED" };
  }

  if (!session.actor.ok) {
    if (session.actor.reason === "UNAUTHENTICATED") {
      return { ok: false, status: 401, code: "UNAUTHENTICATED" };
    }
    if (session.actor.reason === "ACTOR_PENDING_ACTIVATION") {
      return { ok: false, status: 403, code: "WORKER_FORBIDDEN" };
    }
    return { ok: false, status: 403, code: "ACTOR_DISABLED" };
  }

  const actor = session.actor.actor;
  if (
    !actor ||
    actor.enabled !== true ||
    !isUuid(actor.auth_subject) ||
    !isUuid(actor.app_user_id)
  ) {
    return { ok: false, status: 403, code: "ACTOR_DISABLED" };
  }

  if (actor.partner_account !== undefined || !actor.worker_account) {
    return { ok: false, status: 403, code: "WORKER_FORBIDDEN" };
  }

  const wa = actor.worker_account;
  if (
    !isUuid(wa.worker_account_id) ||
    wa.account_state !== "ACTIVE" ||
    !wa.activated_at ||
    wa.activated_at.trim() === ""
  ) {
    return { ok: false, status: 403, code: "ACTOR_DISABLED" };
  }

  return {
    ok: true,
    worker: {
      auth_subject: actor.auth_subject,
      app_user_id: actor.app_user_id,
      worker_account_id: wa.worker_account_id,
      ...(typeof actor.verified_session_id === "string" && isUuid(actor.verified_session_id)
        ? { session_id: actor.verified_session_id }
        : {}),
      display_name: actor.display_name,
      cccd_masked: wa.cccd_masked ?? null,
      cccd_last4: wa.cccd_last4 ?? null,
      ...(wa.login_username !== undefined ? { login_username: wa.login_username } : {}),
      ...(wa.account_origin !== undefined ? { account_origin: wa.account_origin } : {}),
      ...(wa.registration_phone !== undefined
        ? { registration_phone: wa.registration_phone }
        : {}),
      ...(wa.referral_code !== undefined ? { referral_code: wa.referral_code } : {}),
      account_state: wa.account_state,
      activated_at: wa.activated_at,
      must_change_password: wa.must_change_password,
      verified_episode_count: wa.verified_episode_count,
    },
  };
}
