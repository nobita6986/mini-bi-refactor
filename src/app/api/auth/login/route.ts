import "server-only";

import { createAuthLoginResponse } from "@/lib/auth/auth-session-core";
import { createAuthDependencies } from "@/lib/auth/auth-route-composition";
import { getServerMaintenanceState } from "@/lib/maintenance/server-maintenance";
import { resolvePortalHostRole } from "@/lib/portal/host";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  const hostScope =
    resolvePortalHostRole(request.headers.get("host")) === "public-jobs" ? "public-jobs" : "bi";
  return createAuthLoginResponse(request, {
    ...createAuthDependencies(),
    hostScope,
    partnerPortalEnabled: process.env.DIRECT_ENTRY_API_ENABLED === "true",
    getMaintenanceState: () => getServerMaintenanceState(),
  });
}
