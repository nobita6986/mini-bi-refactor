import type { DirectEntrySessionResult } from "../auth/direct-entry-session-core.ts";
import type { WorkerPortalSessionResult } from "../worker-portal/session-context.ts";

export const PUBLIC_PORTAL_NAV_SESSION_TIMEOUT_MS = 3_500;

export type NavUserSummary = {
  displayName: string;
};

export type NavPartnerSummary = {
  displayName: string;
  partnerKind: "VENDOR" | "COLLABORATOR";
};

/**
 * Runs an async lookup with a bounded AbortSignal timeout so a slow or hung
 * upstream auth/session check degrades gracefully instead of stalling public SSR.
 */
export async function runWithNavSessionTimeout<T>(
  task: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number = PUBLIC_PORTAL_NAV_SESSION_TIMEOUT_MS,
): Promise<{ timedOut: false; value: T } | { timedOut: true; value: null }> {
  const safeTimeoutMs =
    Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.max(1, Math.floor(timeoutMs)) : 1;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;

  const taskPromise = Promise.resolve().then(() => task(controller.signal));
  // Swallow late rejections after a timeout so aborted background fetches never crash Node.
  taskPromise.catch(() => null);

  const timeoutPromise = new Promise<{ timedOut: true; value: null }>((resolve) => {
    timer = setTimeout(() => {
      controller.abort(new Error("PUBLIC_PORTAL_NAV_SESSION_TIMEOUT"));
      resolve({ timedOut: true, value: null });
    }, safeTimeoutMs);
  });

  try {
    return await Promise.race([
      taskPromise.then((value) => ({ timedOut: false as const, value })),
      timeoutPromise,
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

/**
 * Derives public portal worker/partner nav identity from a single resolved
 * auth actor result, keeping partner and worker checks strictly isolated.
 */
export async function resolvePublicPortalNavFromActor(input: {
  actorResult: DirectEntrySessionResult | null;
  workerLoginEnabled: boolean;
  partnerLoginEnabled: boolean;
  resolveWorkerSession: (deps: {
    enabledFlag: string;
    resolveSession: () => Promise<DirectEntrySessionResult>;
  }) => Promise<WorkerPortalSessionResult>;
}): Promise<{
  worker: NavUserSummary | null;
  partner: NavPartnerSummary | null;
}> {
  if (!input.actorResult) {
    return { worker: null, partner: null };
  }

  let worker: NavUserSummary | null = null;
  if (input.workerLoginEnabled) {
    const resolved = await input
      .resolveWorkerSession({
        enabledFlag: "true",
        resolveSession: async () => input.actorResult!,
      })
      .catch(() => null);
    if (resolved?.ok) {
      worker = { displayName: resolved.worker.display_name };
    }
  }

  let partner: NavPartnerSummary | null = null;
  if (!worker && input.partnerLoginEnabled) {
    const actor = input.actorResult.actor.ok ? input.actorResult.actor.actor : null;
    const pa = actor?.partner_account;
    if (
      actor &&
      actor.enabled === true &&
      !actor.worker_account &&
      pa &&
      pa.partner_active &&
      (pa.account_state === "ACTIVE" || pa.account_state === "ACTIVE_MUST_CHANGE_PASSWORD")
    ) {
      partner = {
        displayName: actor.display_name,
        partnerKind: pa.partner_kind,
      };
    }
  }

  return { worker, partner };
}
