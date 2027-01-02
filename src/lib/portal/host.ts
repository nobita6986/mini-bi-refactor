export const PUBLIC_JOB_HOST = "hrpartner.vn";
export const PUBLIC_JOB_ORIGIN = "https://" + PUBLIC_JOB_HOST;

const BUILTIN_BI_HOSTS = new Set(["bi.hrpartner.vn", "bi.hrpvietnam.vn", "bi.hrpvietnam.com"]);
const DEV_LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const DIRECT_LOOPBACK_IPS = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
const SEGMENT = "[a-zA-Z0-9-]{1,120}";

const publicVanityPage = new RegExp(`^/viec-lam(?:/${SEGMENT})?/?$`);
const publicInfoPage =
  /^\/(?:gioi-thieu|lien-he|chinh-sach-bao-mat|xoa-du-lieu|privacy|account-deletion)\/?$/;
const publicApi = new RegExp(`^/api/public/jobs(?:/${SEGMENT})?/?$`);
const publicPushDevicesApi = /^\/api\/public\/jobs\/push-devices\/?$/;
const publicNotificationsApi = /^\/api\/public\/jobs\/notifications\/?$/;
const publicNotificationTrackOpenApi =
  /^\/api\/public\/jobs\/notifications\/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\/track-open\/?$/;
const publicJobMediaApi = new RegExp(`^/api/public/jobs/${SEGMENT}/media/?$`);
const publicProjectPhotoApi =
  /^\/api\/public\/project-photos\/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\/?$/;
const publicApplyApi = new RegExp(`^/api/public/jobs/${SEGMENT}/apply/?$`);
const publicWorkerRegisterApi = /^\/api\/public\/worker-register\/?$/;
const publicBrandingAssetApi =
  /^\/api\/branding\/assets\/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\/?$/;
const legacyRedirectPath = new RegExp(
  `^(?:/|/viec-lam(?:/${SEGMENT})?/?|/(?:gioi-thieu|lien-he|chinh-sach-bao-mat|xoa-du-lieu|privacy|account-deletion)/?)$`,
);

const portalAuthReadPaths = /^\/(?:login|api\/auth\/session)\/?$/;
const portalAuthWritePaths = /^\/api\/auth\/(?:login|logout|change-password)\/?$/;
const christmasLoginSkinAsset = /^\/skins\/christmas-2006\/[a-z0-9-]+\.(?:jpg|svg|ttf)$/;
const portalAboutAsset = /^\/portal-about\/[a-z0-9-]+\.(?:webp|jpg|png)$/;

const workerPages = /^\/worker(?:\/(?:profile|history|account|attendance|payroll|salary-advances|complaints|referrals|notifications))?\/?$/;
const workerReadApis =
  /^\/api\/worker\/(?:profile|episodes(?:\/[a-fA-F0-9-]{36})?|attendance\/(?:context|history|photos\/[a-fA-F0-9-]{36})|disputes\/[a-fA-F0-9-]{36}|complaints\/[a-fA-F0-9-]{36}(?:\/photos\/[a-fA-F0-9-]{36})?|salary-advances(?:\/[a-fA-F0-9-]{36}\/evidence\/[1-9][0-9]{0,6}\/preview)?|workday-check|payslips(?:\/[a-fA-F0-9-]{36}\/evidence\/[a-fA-F0-9-]{36}\/preview)?|notifications)\/?$/;
const workerWriteApis =
  /^\/api\/worker\/(?:attendance\/punch|disputes\/[a-fA-F0-9-]{36}\/attachments|complaints\/[a-fA-F0-9-]{36}\/(?:messages|appeal)|workday-check\/confirm|payslips\/[a-fA-F0-9-]{36}\/confirm|notifications\/(?:[a-fA-F0-9-]{36}\/read|read-all))\/?$/;
const workerDisputesApi = /^\/api\/worker\/disputes\/?$/;
const workerComplaintsApi = /^\/api\/worker\/complaints\/?$/;
const workerReferralsApi = /^\/api\/worker\/referrals\/?$/;

const partnerPages = /^\/partner(?:\/(?:recruitment|workers|finance|profile|change-password))?\/?$/;
const partnerActivatePage = /^\/activate\/?$/;
const partnerActivateApi = /^\/api\/auth\/activate-partner\/?$/;
const partnerReadApis =
  /^\/api\/partner\/(?:recruitment\/summary|workers|finance(?:\/(?:transactions|monthly))?)\/?$/;
const partnerProfileApi = /^\/api\/partner\/profile\/?$/;

export type PortalHostRole = "public-jobs" | "legacy-redirect" | "bi" | "deny";

export type PortalHostOptions = {
  canonicalHost?: string;
  preview?: string;
  redirectHosts?: string;
  biHosts?: string;
  nodeEnv?: string;
  allowLoopback?: boolean;
};

export type PortalRouteOptions = PortalHostOptions & {
  workerPortalEnabled?: boolean;
  partnerPortalEnabled?: boolean;
};

export type PortalRouteAction =
  | "staff"
  | "redirect"
  | "rewrite"
  | "public"
  | "public-apply"
  | "public-push-devices"
  | "public-notification-track-open"
  | "worker-register"
  | "portal-auth-read"
  | "portal-auth-write"
  | "worker-read"
  | "worker-write"
  | "worker-disputes"
  | "worker-complaints"
  | "worker-referrals"
  | "partner-read"
  | "partner-write"
  | "partner-profile"
  | "deny";

export function normalizePortalHost(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const normalized = raw
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/\/.*$/, "")
    .replace(/:\d+$/, "")
    .replace(/\.+$/, "");
  return normalized || null;
}

function hostMatchesCsv(hostname: string, csv: string | undefined): boolean {
  if (!csv) return false;
  return csv.split(",").some((entry) => normalizePortalHost(entry) === hostname);
}

export function resolveCanonicalPublicJobHost(configured?: string): string {
  return normalizePortalHost(configured ?? process.env.PUBLIC_JOBS_CANONICAL_HOST) ?? PUBLIC_JOB_HOST;
}

export function resolveCanonicalPublicJobOrigin(configured?: string): string {
  return "https://" + resolveCanonicalPublicJobHost(configured);
}

export function resolvePublicPortalUrl(
  path: `/${string}` = "/",
  options?: { publicPortalHost?: boolean; canonicalHost?: string },
): string {
  const normalizedPath = path.startsWith("/") ? path : (`/${path}` as `/${string}`);
  if (options?.publicPortalHost) {
    return normalizedPath;
  }
  return `${resolveCanonicalPublicJobOrigin(options?.canonicalHost)}${normalizedPath}`;
}

export function isDirectLoopbackProxyRequest(headers: Pick<Headers, "get">): boolean {
  const host = normalizePortalHost(headers.get("host"));
  if (!host || !DEV_LOOPBACK_HOSTS.has(host)) {
    return false;
  }

  const forwardedFor = headers.get("x-forwarded-for")?.trim().toLowerCase() ?? "";
  if (forwardedFor !== "" && !DIRECT_LOOPBACK_IPS.has(forwardedFor)) {
    return false;
  }

  const forwardedProto = headers.get("x-forwarded-proto")?.trim().toLowerCase() ?? "";
  if (forwardedProto !== "" && forwardedProto !== "http") {
    return false;
  }

  const forwardedHostRaw = headers.get("x-forwarded-host")?.trim() ?? "";
  if (forwardedHostRaw !== "") {
    if (forwardedHostRaw.includes(",")) return false;
    const normalizedForwardedHost = normalizePortalHost(forwardedHostRaw);
    if (!normalizedForwardedHost || normalizedForwardedHost !== host) {
      return false;
    }
  }

  return true;
}

export function resolvePortalHostRole(
  host: string | null | undefined,
  options?: PortalHostOptions,
): PortalHostRole {
  const isProduction = (options?.nodeEnv ?? process.env.NODE_ENV) === "production";
  const hostname = normalizePortalHost(host);
  if (!hostname) return "deny";

  if (
    BUILTIN_BI_HOSTS.has(hostname) ||
    hostMatchesCsv(hostname, options?.biHosts ?? process.env.BI_INTERNAL_HOSTS)
  ) {
    return "bi";
  }

  const canonicalHost = resolveCanonicalPublicJobHost(options?.canonicalHost);
  if (
    hostname !== canonicalHost &&
    hostMatchesCsv(hostname, options?.redirectHosts ?? process.env.PUBLIC_JOBS_LEGACY_REDIRECT_HOSTS)
  ) {
    return "legacy-redirect";
  }

  if (
    hostname === canonicalHost ||
    hostMatchesCsv(hostname, options?.preview ?? process.env.PUBLIC_JOBS_PREVIEW_HOST)
  ) {
    return "public-jobs";
  }

  if ((!isProduction || options?.allowLoopback === true) && DEV_LOOPBACK_HOSTS.has(hostname)) {
    return "bi";
  }

  return "deny";
}

export function isPublicJobHost(host: string | null | undefined, preview?: string): boolean {
  return resolvePortalHostRole(host, { preview }) === "public-jobs";
}

export function isIndexablePublicJobHost(
  host: string | null | undefined,
  options?: { canonicalHost?: string; noIndex?: boolean },
): boolean {
  return (
    normalizePortalHost(host) === PUBLIC_JOB_HOST &&
    resolveCanonicalPublicJobHost(options?.canonicalHost) === PUBLIC_JOB_HOST &&
    options?.noIndex !== true &&
    process.env.PUBLIC_JOBS_NOINDEX !== "true"
  );
}

export function portalRoute(
  host: string | null | undefined,
  path: string,
  previewOrOptions?: string | PortalRouteOptions,
  workerPortalEnabled = false,
): PortalRouteAction {
  const options: PortalRouteOptions =
    typeof previewOrOptions === "object" && previewOrOptions !== null
      ? previewOrOptions
      : { preview: previewOrOptions, workerPortalEnabled };

  const role = resolvePortalHostRole(host, options);
  if (role === "deny") {
    return "deny";
  }
  if (role === "bi") {
    return /^\/(?:portal|viec-lam|api\/public\/jobs|api\/public\/project-photos|api\/public\/worker-register|worker|api\/worker|partner|api\/partner|activate|api\/auth\/activate-partner)(?:\/|$)/.test(
      path,
    )
      ? "deny"
      : "staff";
  }

  if (role === "legacy-redirect") {
    return legacyRedirectPath.test(path) ? "redirect" : "deny";
  }

  const workerEnabled = options.workerPortalEnabled === true;
  const partnerEnabled = options.partnerPortalEnabled === true;

  if (workerEnabled || partnerEnabled) {
    if (portalAuthReadPaths.test(path)) return "portal-auth-read";
    if (portalAuthWritePaths.test(path)) return "portal-auth-write";
  }

  if (workerEnabled) {
    if (publicWorkerRegisterApi.test(path)) return "worker-register";
    if (workerDisputesApi.test(path)) return "worker-disputes";
    if (workerComplaintsApi.test(path)) return "worker-complaints";
    if (workerReferralsApi.test(path)) return "worker-referrals";
    if (workerWriteApis.test(path)) return "worker-write";
    if (workerPages.test(path) || workerReadApis.test(path)) return "worker-read";
  }

  if (partnerEnabled) {
    if (partnerProfileApi.test(path)) return "partner-profile";
    if (partnerActivateApi.test(path)) return "partner-write";
    if (partnerPages.test(path) || partnerActivatePage.test(path) || partnerReadApis.test(path)) {
      return "partner-read";
    }
  }

  if (
    path === "/" ||
    publicVanityPage.test(path) ||
    publicInfoPage.test(path) ||
    path === "/robots.txt" ||
    path === "/sitemap.xml" ||
    /^\/sitemap\/\d+$/.test(path)
  ) {
    return "rewrite";
  }
  if (publicApplyApi.test(path)) {
    return "public-apply";
  }
  if (publicPushDevicesApi.test(path)) {
    return "public-push-devices";
  }
  if (publicNotificationTrackOpenApi.test(path)) {
    return "public-notification-track-open";
  }
  if (
    publicNotificationsApi.test(path) ||
    publicApi.test(path) ||
    publicJobMediaApi.test(path) ||
    publicProjectPhotoApi.test(path) ||
    publicBrandingAssetApi.test(path) ||
    path.startsWith("/_next/static/") ||
    path === "/brand/hrpartner-logo.png" ||
    christmasLoginSkinAsset.test(path) ||
    portalAboutAsset.test(path) ||
    path === "/favicon.ico"
  ) {
    return "public";
  }
  return "deny";
}

export type PortalProxyDecision =
  | { kind: "staff" }
  | { kind: "deny"; status: 404; headers: Record<string, string> }
  | { kind: "redirect"; status: 308; location: string; headers: Record<string, string> }
  | { kind: "rewrite"; rewritePathname: string; headers: Record<string, string> }
  | { kind: "next"; headers: Record<string, string> };

export function resolvePortalProxyDecision(input: {
  host: string | null | undefined;
  path: string;
  search?: string;
  method: string;
  preview: string | undefined;
  canonicalHost?: string;
  redirectHosts?: string;
  biHosts?: string;
  nodeEnv?: string;
  allowLoopback?: boolean;
  noIndex?: boolean;
  workerPortalEnabled?: boolean;
  partnerPortalEnabled?: boolean;
}): PortalProxyDecision {
  const { host, path, method } = input;
  const action = portalRoute(host, path, {
    canonicalHost: input.canonicalHost,
    preview: input.preview,
    redirectHosts: input.redirectHosts,
    biHosts: input.biHosts,
    nodeEnv: input.nodeEnv,
    allowLoopback: input.allowLoopback,
    workerPortalEnabled: input.workerPortalEnabled,
    partnerPortalEnabled: input.partnerPortalEnabled,
  });

  if (action === "staff") return { kind: "staff" };

  const upperMethod = method.toUpperCase();
  const isReadMethod = upperMethod === "GET" || upperMethod === "HEAD";

  if (action === "redirect") {
    if (!isReadMethod) {
      return { kind: "deny", status: 404, headers: { "Cache-Control": "no-store" } };
    }
    const origin = resolveCanonicalPublicJobOrigin(input.canonicalHost);
    const targetPath = path === "/" ? "/" : path;
    return {
      kind: "redirect",
      status: 308,
      location: `${origin}${targetPath}${input.search ?? ""}`,
      headers: { "Cache-Control": "no-store" },
    };
  }

  let methodAllowed = false;
  if (
    action === "public-apply" ||
    action === "public-notification-track-open" ||
    action === "worker-register" ||
    action === "portal-auth-write" ||
    action === "worker-write" ||
    action === "partner-write"
  ) {
    methodAllowed = upperMethod === "POST";
  } else if (action === "public-push-devices") {
    methodAllowed = upperMethod === "PUT" || upperMethod === "DELETE";
  } else if (
    action === "worker-disputes" ||
    action === "worker-complaints" ||
    action === "worker-referrals"
  ) {
    methodAllowed = isReadMethod || upperMethod === "POST";
  } else if (action === "partner-profile") {
    methodAllowed = isReadMethod || upperMethod === "PATCH";
  } else if (action !== "deny") {
    methodAllowed = isReadMethod;
  }

  if (action === "deny" || !methodAllowed) {
    return { kind: "deny", status: 404, headers: { "Cache-Control": "no-store" } };
  }

  const headers: Record<string, string> = {};
  if (!path.startsWith("/_next/static/") && !publicProjectPhotoApi.test(path)) {
    headers["Cache-Control"] = "no-store";
  }
  if (
    !isIndexablePublicJobHost(host, {
      canonicalHost: input.canonicalHost,
      noIndex: input.noIndex,
    })
  ) {
    headers["X-Robots-Tag"] = "noindex, nofollow";
  }
  if (
    action === "worker-register" ||
    action.startsWith("portal-auth-") ||
    action.startsWith("worker-") ||
    action.startsWith("partner-")
  ) {
    headers["Cache-Control"] = "private, no-store";
    headers["X-Robots-Tag"] = "noindex, nofollow";
  }
  if (action === "rewrite") {
    return {
      kind: "rewrite",
      rewritePathname: "/portal" + (path === "/" ? "/viec-lam" : path),
      headers,
    };
  }
  return { kind: "next", headers };
}
