/**
 * Pure UI surface scope and layout boundary resolvers.
 *
 * Kept free of React and Next.js runtime imports so both Server Components and
 * pure Node unit tests can evaluate surface boundaries deterministically.
 */

import type { NavActorProjection } from "../navigation/registry-capability.ts";

/** Top-level UI surface scopes recognized across the application. */
export type UiSurfaceScope =
  | "bi_internal"
  | "bi_login"
  | "public_jobs"
  | "worker_portal"
  | "partner_portal";

/** Surfaces rendered inside AppShell. */
export type AppShellSurface = "bi_internal" | "worker_portal" | "partner_portal";

/** Supported BI AppShell layout variants. */
export type BiLayoutId = "topnav";

const PUBLIC_JOBS_PATH_PREFIXES = [
  "/portal",
  "/viec-lam",
  "/gioi-thieu",
  "/lien-he",
] as const;

function normalizePathname(pathname?: string | null): string {
  const trimmed = pathname?.trim();
  if (!trimmed) return "/";
  const withoutQueryOrHash = trimmed.split(/[?#]/)[0] ?? "";
  if (!withoutQueryOrHash) return "/";
  const withLeadingSlash = withoutQueryOrHash.startsWith("/")
    ? withoutQueryOrHash
    : `/${withoutQueryOrHash}`;
  if (withLeadingSlash.length > 1 && withLeadingSlash.endsWith("/")) {
    return withLeadingSlash.replace(/\/+$/, "") || "/";
  }
  return withLeadingSlash;
}

function matchesPathPrefix(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

/**
 * Resolves the UI surface scope from an optional layout override, pathname, and host flag.
 */
export function resolveUiSurfaceScope({
  pathname,
  publicPortalHost,
  layoutSurface,
}: {
  pathname?: string | null;
  publicPortalHost?: boolean;
  layoutSurface?: UiSurfaceScope | null;
}): UiSurfaceScope {
  if (layoutSurface) {
    return layoutSurface;
  }

  const normalized = normalizePathname(pathname);
  if (matchesPathPrefix(normalized, "/worker")) {
    return "worker_portal";
  }
  if (matchesPathPrefix(normalized, "/partner")) {
    return "partner_portal";
  }
  if (PUBLIC_JOBS_PATH_PREFIXES.some((prefix) => matchesPathPrefix(normalized, prefix))) {
    return "public_jobs";
  }
  if (matchesPathPrefix(normalized, "/login")) {
    return publicPortalHost ? "public_jobs" : "bi_login";
  }
  return publicPortalHost ? "public_jobs" : "bi_internal";
}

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
 * Resolves the effective BI layout variant for the current AppShell surface.
 */
export function resolveEffectiveBiLayout({
  surface,
  requestedLayout,
}: {
  surface: AppShellSurface;
  requestedLayout?: BiLayoutId | null;
}): BiLayoutId {
  if (surface !== "bi_internal") {
    return "topnav";
  }
  return requestedLayout === "topnav" ? "topnav" : "topnav";
}

/**
 * Returns true when the resolved AppShell surface is the internal BI workspace.
 */
export function isBiInternalSurface(surface: AppShellSurface): boolean {
  return surface === "bi_internal";
}
