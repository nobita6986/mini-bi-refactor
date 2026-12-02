import "server-only";

import { headers } from "next/headers";
import { getDirectEntryActor } from "../auth/direct-entry-session.ts";
import type { ActorResolution } from "../auth/direct-entry-v2.ts";
import { createDirectEntryActorRepository } from "../direct-entry/actor-context-repository.ts";
import { createServiceSupabaseClient } from "../supabase/server.ts";
import { isPublicWorkerAttendanceEnabled } from "../worker-attendance/route-deps.ts";
import {
  isWorkerAttendanceEnabled,
  isWorkerPortalEnabled,
} from "../worker-portal/feature-flags.ts";
import { resolveWorkerPortalSession } from "../worker-portal/session-context.ts";
import {
  normalizeApplicantName,
  normalizeVietnamPhone,
  type SafeWorkerApplicant,
} from "./jobs-contract.ts";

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

  let worker: PublicWorkerNavUser | null = null;
  if (workerLoginEnabled) {
    const resolved = await resolveWorkerPortalSession({
      enabledFlag: options?.workerPortalEnabled ?? process.env.WORKER_PORTAL_ENABLED,
    }).catch(() => null);
    if (resolved?.ok) {
      worker = { displayName: resolved.worker.display_name };
    }
  }

  let partner: PublicPortalNavPartner | null = null;
  if (!worker && partnerLoginEnabled) {
    const actorResult = await getDirectEntryActor(createDirectEntryActorRepository(), {
      cookieWriteMode: "read-only",
    }).catch(() => null);
    const actor = actorResult?.actor.ok ? actorResult.actor.actor : null;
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
  const session = await resolveWorkerPortalSession().catch(() => null);
  if (!session?.ok) return null;

  try {
    const client = createServiceSupabaseClient({
      fetch: (url, init) => fetch(url, { ...init, cache: "no-store" }),
    });
    const { data, error } = await client.rpc("worker_portal_get_apply_contact", {
      p_auth_subject: session.worker.auth_subject,
      p_app_user_id: session.worker.app_user_id,
    });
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
