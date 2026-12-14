import { NextRequest, NextResponse } from "next/server";
import { evaluateProxyMaintenance } from "./lib/maintenance/maintenance-guard";
import { getServerMaintenanceState } from "./lib/maintenance/server-maintenance";
import {
  isDirectLoopbackProxyRequest,
  resolvePortalHostRole,
  resolvePortalProxyDecision,
} from "./lib/portal/host";

export async function proxy(request: NextRequest) {
  const host = request.headers.get("host");
  const pathname = request.nextUrl.pathname;
  const allowLoopback = isDirectLoopbackProxyRequest(request.headers);
  const hostOptions = {
    preview: process.env.PUBLIC_JOBS_PREVIEW_HOST,
    canonicalHost: process.env.PUBLIC_JOBS_CANONICAL_HOST,
    redirectHosts: process.env.PUBLIC_JOBS_LEGACY_REDIRECT_HOSTS,
    biHosts: process.env.BI_INTERNAL_HOSTS,
    allowLoopback,
  };

  const decision = resolvePortalProxyDecision({
    host,
    path: pathname,
    search: request.nextUrl.search,
    method: request.method,
    ...hostOptions,
    noIndex: process.env.PUBLIC_JOBS_NOINDEX === "true",
    workerPortalEnabled: process.env.WORKER_PORTAL_ENABLED === "true",
    partnerPortalEnabled: process.env.DIRECT_ENTRY_API_ENABLED === "true",
  });

  if (decision.kind === "deny") {
    return new NextResponse(null, { status: decision.status, headers: decision.headers });
  }

  const hostRole = resolvePortalHostRole(host, hostOptions);
  const maintenance = await getServerMaintenanceState();
  const maintenanceBlock = evaluateProxyMaintenance({
    pathname,
    hostRole,
    maintenance,
  });
  if (maintenanceBlock) {
    return maintenanceBlock;
  }

  if (decision.kind === "staff") {
    const requestHeaders = new Headers(request.headers);
    requestHeaders.set(
      "x-hrp-request-path",
      `${request.nextUrl.pathname}${request.nextUrl.search}`,
    );
    return NextResponse.next({ request: { headers: requestHeaders } });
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
