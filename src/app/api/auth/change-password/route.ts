import "server-only";

import { createChangePasswordResponse } from "@/lib/auth/change-password-core";
import { createChangePasswordDependencies } from "@/lib/auth/change-password-route-composition";
import { getServerMaintenanceState } from "@/lib/maintenance/server-maintenance";
import { resolvePortalHostRole } from "@/lib/portal/host";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  const hostScope =
    resolvePortalHostRole(request.headers.get("host")) === "public-jobs" ? "public-jobs" : "bi";
  return createChangePasswordResponse(request, {
    ...createChangePasswordDependencies(),
    hostScope,
    getMaintenanceState: () => getServerMaintenanceState(),
  });
}
