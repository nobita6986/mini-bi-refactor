import type { ActorResolution } from "../auth/direct-entry-v2.ts";

export type InternalBiPartnerBlock = "REDIRECT_CHANGE_PASSWORD" | "ACCESS_DENIED";

/**
 * Shared server-page guard for internal BI routes:
 * - Returns null for BI employees (no `partner_account` / `worker_account`) or non-OK resolutions.
 * - Denies partner and worker accounts with `<AccessDenied />`.
 */
export function resolveInternalBiPartnerBlock(
  actor: ActorResolution | null | undefined,
): InternalBiPartnerBlock | null {
  if (!actor?.ok || (!actor.actor.partner_account && !actor.actor.worker_account)) {
    return null;
  }
  return "ACCESS_DENIED";
}
