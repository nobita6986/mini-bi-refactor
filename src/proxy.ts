import { NextRequest, NextResponse } from "next/server";
import { resolvePortalProxyDecision } from "./lib/portal/host";

export function proxy(request: NextRequest) {
  const decision = resolvePortalProxyDecision({
    host: request.headers.get("host"),
    path: request.nextUrl.pathname,
    search: request.nextUrl.search,
    method: request.method,
    preview: process.env.PUBLIC_JOBS_PREVIEW_HOST,
    canonicalHost: process.env.PUBLIC_JOBS_CANONICAL_HOST,
    redirectHosts: process.env.PUBLIC_JOBS_LEGACY_REDIRECT_HOSTS,
    biHosts: process.env.BI_INTERNAL_HOSTS,
    noIndex: process.env.PUBLIC_JOBS_NOINDEX === "true",
    workerPortalEnabled: process.env.WORKER_PORTAL_ENABLED === "true",
    partnerPortalEnabled: process.env.DIRECT_ENTRY_API_ENABLED === "true",
  });
  if (decision.kind === "staff") {
    const requestHeaders = new Headers(request.headers);
    requestHeaders.set(
      "x-hrp-request-path",
      `${request.nextUrl.pathname}${request.nextUrl.search}`,
    );
    return NextResponse.next({ request: { headers: requestHeaders } });
  }
  if (decision.kind === "deny") {
    return new NextResponse(null, { status: decision.status, headers: decision.headers });
  }
  let response: NextResponse;
  if (decision.kind === "redirect") {
    response = NextResponse.redirect(decision.location, decision.status);
  } else if (decision.kind === "rewrite") {
    const url = request.nextUrl.clone();
    url.pathname = decision.rewritePathname;
    response = NextResponse.rewrite(url);
  } else {
    response = NextResponse.next();
  }
  for (const [key, value] of Object.entries(decision.headers)) {
    response.headers.set(key, value);
  }
  return response;
}
