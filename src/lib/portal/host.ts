export const PUBLIC_JOB_HOST = "vieclammienbac.com.vn";
export const PUBLIC_JOB_ORIGIN = "https://" + PUBLIC_JOB_HOST;

export function normalizePortalHost(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const normalized = raw
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/\/.*$/, "")
    .replace(/:\d+$/, "");
  return normalized || null;
}

export function isPublicJobHost(host: string | null | undefined, preview: string | undefined): boolean {
  const hostname = normalizePortalHost(host);
  return hostname !== null && (hostname === PUBLIC_JOB_HOST || (preview ?? "")
    .split(",")
    .some((entry) => normalizePortalHost(entry) === hostname));
}

const workerPages = /^\/worker(?:\/(?:profile|history|account|attendance))?\/?$/;
const workerReadApis = /^\/api\/worker\/(?:profile|episodes(?:\/[a-fA-F0-9-]{36})?|attendance\/(?:context|history|photos\/[a-fA-F0-9-]{36}))\/?$/;
const workerWriteApis = /^\/api\/(?:auth\/(?:login|logout|change-password)|worker\/attendance\/punch)\/?$/;

export function portalRoute(
  host: string | null | undefined,
  path: string,
  preview: string | undefined,
  workerPortalEnabled = false,
): "staff" | "rewrite" | "public" | "public-apply" | "worker-read" | "worker-write" | "worker-login" | "deny" {
  const segment = "[a-zA-Z0-9-]{1,120}";
  const vanity = new RegExp("^/viec-lam(?:/" + segment + ")?/?$");
  const publicApi = new RegExp("^/api/public/jobs(?:/" + segment + ")?/?$");
  const publicApplyApi = new RegExp("^/api/public/jobs/" + segment + "/apply/?$");
  if (!isPublicJobHost(host, preview)) {
    return /^\/(?:portal|viec-lam|api\/public\/jobs)(?:\/|$)/.test(path) ? "deny" : "staff";
  }
  if (workerPortalEnabled) {
    if (/^\/login\/?$/.test(path)) return "worker-login";
    if (workerWriteApis.test(path)) return "worker-write";
    if (workerPages.test(path) || workerReadApis.test(path)) return "worker-read";
  }
  if (
    path === "/" ||
    vanity.test(path) ||
    /^\/(?:gioi-thieu|lien-he)\/?$/.test(path) ||
    path === "/robots.txt" ||
    path === "/sitemap.xml" ||
    /^\/sitemap\/\d+$/.test(path)
  ) {
    return "rewrite";
  }
  if (publicApplyApi.test(path)) {
    return "public-apply";
  }
  if (
    publicApi.test(path) ||
    path.startsWith("/_next/static/") ||
    path === "/brand/hrpartner-logo.png" ||
    path === "/favicon.ico"
  ) {
    return "public";
  }
  return "deny";
}

export type PortalProxyDecision =
  | { kind: "staff" }
  | { kind: "deny"; status: 404; headers: Record<string, string> }
  | { kind: "rewrite"; rewritePathname: string; headers: Record<string, string> }
  | { kind: "next"; headers: Record<string, string> };

export function resolvePortalProxyDecision(input: {
  host: string | null | undefined;
  path: string;
  method: string;
  preview: string | undefined;
  workerPortalEnabled?: boolean;
}): PortalProxyDecision {
  const { host, path, method, preview } = input;
  const action = portalRoute(host, path, preview, input.workerPortalEnabled);
  if (action === "staff") return { kind: "staff" };
  const upperMethod = method.toUpperCase();
  const methodAllowed =
    action === "public-apply" || action === "worker-write"
      ? upperMethod === "POST"
      : action !== "deny" && (upperMethod === "GET" || upperMethod === "HEAD");
  if (action === "deny" || !methodAllowed) {
    return { kind: "deny", status: 404, headers: { "Cache-Control": "no-store" } };
  }
  const headers: Record<string, string> = {};
  if (!path.startsWith("/_next/static/")) {
    headers["Cache-Control"] = "no-store";
  }
  if (normalizePortalHost(host) !== PUBLIC_JOB_HOST) {
    headers["X-Robots-Tag"] = "noindex, nofollow";
  }
  if (action.startsWith("worker-")) {
    headers["Cache-Control"] = "private, no-store";
    headers["X-Robots-Tag"] = "noindex, nofollow";
  }
  if (action === "worker-login") {
    return { kind: "rewrite", rewritePathname: "/portal/login", headers };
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
