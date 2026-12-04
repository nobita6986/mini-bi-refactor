/**
 * Pure UI surface scope boundary resolvers for AppShell.
 *
 * Kept free of React and Next.js runtime imports so both Server Components and
 * pure Node unit tests can evaluate surface boundaries deterministically.
 */

import type { NavActorProjection } from "../navigation/registry-capability.ts";

/** Surfaces rendered inside AppShell. */
export type AppShellSurface = "bi_internal" | "worker_portal" | "partner_portal";

/**
 * Resolves the active AppShell surface.
 *
 * Explicit `surface` overrides always win so dedicated `/worker/*` and `/partner/*`
 * layouts retain their surface even when `actor` is null or session-expired.
 */
export function resolveAppShellSurface({
  surface,
  publicPortalHost,
  actor,
}: {
  surface?: AppShellSurface | null;
  publicPortalHost?: boolean;
  actor: NavActorProjection | null;
}): AppShellSurface {
  if (surface) {
    return surface;
  }
  if (publicPortalHost) {
    return "partner_portal";
  }
  if (actor?.worker_account) {
    return "worker_portal";
  }
  if (actor?.partner_account) {
    return "partner_portal";
  }
  return "bi_internal";
}

/**
 * Resolves the brand link target for the active AppShell surface.
 */
export function resolveAppShellBrandHref({
  surface,
  publicPortalHost,
  actor,
}: {
  surface: AppShellSurface;
  publicPortalHost?: boolean;
  actor: NavActorProjection | null;
}): string {
  switch (surface) {
    case "partner_portal":
      return actor?.partner_account
        ? "/partner"
        : publicPortalHost
          ? "/viec-lam"
          : "/partner";
    case "worker_portal":
      return "/worker/profile";
    case "bi_internal":
      return actor?.worker_account
        ? "/worker/profile"
        : actor?.partner_account
          ? "/partner"
          : "/dashboard";
  }
}

/**
 * Determines whether a navigation registry entry may appear inside the active surface.
 *
 * Dedicated portal surfaces fail closed when their corresponding actor account
 * projection is missing instead of falling back to BI internal entries.
 */
export function isAppShellEntryAllowedInSurface({
  surface,
  entryId,
  actor,
  partnerNavEntryIds,
  workerNavEntryIds,
}: {
  surface: AppShellSurface;
  entryId: string;
  actor: NavActorProjection | null;
  partnerNavEntryIds: ReadonlySet<string>;
  workerNavEntryIds: ReadonlySet<string>;
}): boolean {
  switch (surface) {
    case "partner_portal":
      return partnerNavEntryIds.has(entryId) && Boolean(actor?.partner_account);
    case "worker_portal":
      return workerNavEntryIds.has(entryId) && Boolean(actor?.worker_account);
    case "bi_internal":
      return !workerNavEntryIds.has(entryId) || Boolean(actor?.worker_account);
  }
}

/**
 * Returns true when the resolved AppShell surface is the internal BI workspace.
 */
export function isBiInternalSurface(surface: AppShellSurface): boolean {
  return surface === "bi_internal";
}
