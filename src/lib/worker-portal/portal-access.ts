/**
 * Pure server-side page access decision helper for Worker Portal (`/worker/**`).
 *
 * Mirrors the fail-closed pattern of `src/lib/partner/portal-access.ts`.
 */

import type { ActorResolution, DirectEntryActor } from "../auth/direct-entry-v2.ts";
import type { WorkerActorContext } from "./contract.ts";

export type WorkerPortalAccessDecision =
  | "NOT_FOUND"
  | "REDIRECT_LOGIN"
  | "ACCOUNT_UNAVAILABLE"
  | "TEMPORARY_UNAVAILABLE"
  | "WORKER_FORBIDDEN"
  | "ALLOW";

export type WorkerPortalActorResolution =
  | ActorResolution
  | {
      ok: true;
      actor: Partial<DirectEntryActor> & {
        enabled?: boolean;
        worker_account?: Partial<WorkerActorContext> | null;
      };
    };

export function decideWorkerPortalPageAccess(input: {
  workerPortalEnabled: boolean;
  actor: WorkerPortalActorResolution | null;
  requireAttendanceWave2?: boolean;
  workerAttendanceEnabled?: boolean;
}): WorkerPortalAccessDecision {
  if (!input.workerPortalEnabled) {
    return "NOT_FOUND";
  }
  if (input.requireAttendanceWave2 && !input.workerAttendanceEnabled) {
    return "NOT_FOUND";
  }

  const resolution = input.actor;
  if (!resolution) {
    return "TEMPORARY_UNAVAILABLE";
  }
  if (!resolution.ok) {
    if (resolution.reason === "UNAUTHENTICATED") {
      return "REDIRECT_LOGIN";
    }
    if (
      resolution.reason === "ACTOR_DISABLED" ||
      resolution.reason === "ACTOR_MAPPING_MISSING" ||
      resolution.reason === "ACTOR_PENDING_ACTIVATION"
    ) {
      return "ACCOUNT_UNAVAILABLE";
    }
    return "TEMPORARY_UNAVAILABLE";
  }

  const workerAccount = (
    resolution.actor as {
      worker_account?: Partial<WorkerActorContext> | null;
    }
  ).worker_account;

  if (!workerAccount) {
    return "WORKER_FORBIDDEN";
  }

  if (
    resolution.actor.enabled === false ||
    workerAccount.account_state === "SUSPENDED" ||
    workerAccount.account_state === "UNPROVISIONED"
  ) {
    return "ACCOUNT_UNAVAILABLE";
  }

  return "ALLOW";
}
