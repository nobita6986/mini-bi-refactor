import "server-only";

import { cache } from "react";
import { headers } from "next/headers";
import { getDirectEntryActor } from "../auth/direct-entry-session.ts";
import type { DirectEntrySessionResult } from "../auth/direct-entry-session-core.ts";
import type { ActorResolution } from "../auth/direct-entry-v2.ts";
import { createDirectEntryActorRepository } from "../direct-entry/actor-context-repository.ts";
import { createServiceSupabaseClient } from "../supabase/server.ts";
import { isPublicWorkerAttendanceEnabled } from "../worker-attendance/route-deps.ts";
import {
  isWorkerAttendanceEnabled,
  isWorkerPortalEnabled,
} from "../worker-portal/feature-flags.ts";
import { resolveWorkerPortalSession } from "../worker-portal/session-context.ts";
import { createWorkerReferralsRepository } from "../worker-referrals/repository.ts";
import {
  normalizePortalHost,
  resolveCanonicalPublicJobOrigin,
  resolvePortalHostRole,
} from "./host.ts";
import {
  normalizeApplicantName,
  normalizeVietnamPhone,
  type SafeWorkerApplicant,
} from "./jobs-contract.ts";
import {
  PUBLIC_PORTAL_NAV_SESSION_TIMEOUT_MS,
  resolvePublicPortalNavFromActor,
  runWithNavSessionTimeout,
} from "./worker-nav-core.ts";

export type { SafeWorkerApplicant };

export type PublicWorkerNavUser = {
  displayName: string;
};

export type PublicPortalNavPartner = {
  displayName: string;
  partnerKind: "VENDOR" | "COLLABORATOR";
};

export type PublicWorkerNavContext = {
  workerLoginEnabled: boolean;
  partnerLoginEnabled: boolean;
  loginEnabled: boolean;
  attendanceEnabled: boolean;
  worker: PublicWorkerNavUser | null;
  partner: PublicPortalNavPartner | null;
};

export type ServerWorkerApplyContact = SafeWorkerApplicant & {
  phoneRaw: string | null;
};

export type WorkerReferralShareContext = {
  referralCode: string;
  shareBaseUrl: string;
};

const loadCachedPublicPortalActor = cache(
  async (): Promise<DirectEntrySessionResult | null> => {
    const result = await runWithNavSessionTimeout(
      (signal) =>
        getDirectEntryActor(createDirectEntryActorRepository(), {
          cookieWriteMode: "read-only",
          signal,
        }).catch(() => null),
      PUBLIC_PORTAL_NAV_SESSION_TIMEOUT_MS,
    );
    if (result.timedOut) {
      console.warn(
        "[portal-nav] public portal session lookup timed out; falling back to guest nav",
      );
      return null;
    }
    return result.value;
  },
);

export async function getPublicWorkerNavContext(options?: {
  host?: string | null;
  workerPortalEnabled?: string;
  workerAttendanceEnabled?: string;
  partnerPortalEnabled?: string;
}): Promise<PublicWorkerNavContext> {
  const host = options?.host !== undefined ? options.host : (await headers()).get("host");
  const workerLoginEnabled = isWorkerPortalEnabled(
    options?.workerPortalEnabled ?? process.env.WORKER_PORTAL_ENABLED,
  );
  const partnerLoginEnabled =
    (options?.partnerPortalEnabled ?? process.env.DIRECT_ENTRY_API_ENABLED) === "true";
  const loginEnabled = workerLoginEnabled || partnerLoginEnabled;
  const attendanceEnabled =
    workerLoginEnabled &&
    (isWorkerAttendanceEnabled(
      options?.workerAttendanceEnabled ?? process.env.WORKER_PORTAL_ATTENDANCE_ENABLED,
    ) ||
      isPublicWorkerAttendanceEnabled(host));

  if (!workerLoginEnabled && !partnerLoginEnabled) {
    return {
      workerLoginEnabled,
      partnerLoginEnabled,
      loginEnabled,
      attendanceEnabled,
      worker: null,
      partner: null,
    };
  }

  const actorResult = await loadCachedPublicPortalActor();
  const { worker, partner } = await resolvePublicPortalNavFromActor({
    actorResult,
    workerLoginEnabled,
    partnerLoginEnabled,
    resolveWorkerSession: resolveWorkerPortalSession,
  });

  return {
    workerLoginEnabled,
    partnerLoginEnabled,
    loginEnabled,
    attendanceEnabled,
    worker,
    partner,
  };
}

export function buildServerWorkerApplyContact(input: {
  fallbackDisplayName: string;
  rpcData: unknown;
}): ServerWorkerApplyContact | null {
  const record =
    input.rpcData && typeof input.rpcData === "object" && !Array.isArray(input.rpcData)
      ? (input.rpcData as Record<string, unknown>)
      : null;

  const rawName =
    typeof record?.display_name === "string" && record.display_name.trim() !== ""
      ? record.display_name
      : input.fallbackDisplayName;
  const displayName = normalizeApplicantName(rawName);
  if (!displayName) return null;

  const rawPhone = typeof record?.phone_raw === "string" ? record.phone_raw : null;
  const phoneRaw = rawPhone ? normalizeVietnamPhone(rawPhone) : null;
  const phoneMasked =
    phoneRaw && typeof record?.phone_masked === "string" && record.phone_masked.trim() !== ""
      ? record.phone_masked.trim()
      : null;

  return {
    displayName,
    phoneRaw,
    phoneMasked,
    hasValidPhone: phoneRaw !== null,
  };
}

export async function resolveServerWorkerApplyContact(): Promise<ServerWorkerApplyContact | null> {
  if (!isWorkerPortalEnabled(process.env.WORKER_PORTAL_ENABLED)) {
    return null;
  }
  const actorResult = await loadCachedPublicPortalActor();
  if (!actorResult) return null;
  const session = await resolveWorkerPortalSession({
    resolveSession: async () => actorResult,
  }).catch(() => null);
  if (!session?.ok) return null;

  try {
    const rpcLookup = await runWithNavSessionTimeout(async (signal) => {
      const client = createServiceSupabaseClient({
        signal,
        fetch: (url, init) => fetch(url, { ...init, cache: "no-store" }),
      });
      return await client.rpc("worker_portal_get_apply_contact", {
        p_auth_subject: session.worker.auth_subject,
        p_app_user_id: session.worker.app_user_id,
      });
    }, PUBLIC_PORTAL_NAV_SESSION_TIMEOUT_MS);

    if (rpcLookup.timedOut) {
      console.warn(
        "[portal-nav] worker apply contact lookup timed out; falling back to display name only",
      );
      return buildServerWorkerApplyContact({
        fallbackDisplayName: session.worker.display_name,
        rpcData: null,
      });
    }

    const { data, error } = rpcLookup.value;
    if (error) {
      const msg = typeof error.message === "string" ? error.message : "";
      if (error.code === "42501" || msg.includes("WORKER_PORTAL_FORBIDDEN")) {
        return null;
      }
      return buildServerWorkerApplyContact({
        fallbackDisplayName: session.worker.display_name,
        rpcData: null,
      });
    }
    return buildServerWorkerApplyContact({
      fallbackDisplayName: session.worker.display_name,
      rpcData: data,
    });
  } catch {
    return buildServerWorkerApplyContact({
      fallbackDisplayName: session.worker.display_name,
      rpcData: null,
    });
  }
}

export function resolvePortalAccessDeniedProps(input: {
  publicPortalHost: boolean;
  actor: ActorResolution | null;
}): { homeHref: string; homeLabel: string } {
  if (input.actor?.ok) {
    if (input.actor.actor.partner_account) {
      return {
        homeHref:
          input.actor.actor.partner_account.partner_kind === "VENDOR"
            ? "/partner/recruitment"
            : "/partner/profile",
        homeLabel: "Về cổng đối tác",
      };
    }
    if (input.actor.actor.worker_account) {
      return { homeHref: "/worker/profile", homeLabel: "Về hồ sơ của tôi" };
    }
  }
  return input.publicPortalHost
    ? { homeHref: "/viec-lam", homeLabel: "Về Việc làm" }
    : { homeHref: "/dashboard", homeLabel: "Về Dashboard" };
}

export async function resolveSafeWorkerApplicant(): Promise<SafeWorkerApplicant | null> {
  const contact = await resolveServerWorkerApplyContact();
  if (!contact) return null;
  return {
    displayName: contact.displayName,
    phoneMasked: contact.phoneMasked,
    hasValidPhone: contact.hasValidPhone,
  };
}

export async function resolveWorkerReferralShareContext(options?: {
  host?: string | null;
}): Promise<WorkerReferralShareContext | null> {
  if (!isWorkerPortalEnabled(process.env.WORKER_PORTAL_ENABLED)) {
    return null;
  }
  const actorResult = await loadCachedPublicPortalActor();
  if (!actorResult) return null;
  const session = await resolveWorkerPortalSession({
    resolveSession: async () => actorResult,
  }).catch(() => null);
  if (!session?.ok) return null;

  try {
    const host = options?.host !== undefined ? options.host : (await headers()).get("host");
    const normalizedHost = normalizePortalHost(host);
    const shareBaseUrl =
      normalizedHost && resolvePortalHostRole(normalizedHost) === "public-jobs"
        ? `https://${normalizedHost}`
        : resolveCanonicalPublicJobOrigin();

    const lookup = await runWithNavSessionTimeout(
      async () =>
        createWorkerReferralsRepository().getWorkerReferrals({
          auth_subject: session.worker.auth_subject,
          app_user_id: session.worker.app_user_id,
          limit: 0,
          offset: 0,
        }),
      PUBLIC_PORTAL_NAV_SESSION_TIMEOUT_MS,
    );
    if (lookup.timedOut || !lookup.value.ok) return null;
    return {
      referralCode: lookup.value.data.referral_code,
      shareBaseUrl,
    };
  } catch {
    return null;
  }
}
