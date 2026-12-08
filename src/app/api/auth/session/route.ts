import "server-only";

import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createAuthSessionResponse } from "@/lib/auth/auth-session-core";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";
import { getServerMaintenanceState } from "@/lib/maintenance/server-maintenance";
import { resolvePortalHostRole } from "@/lib/portal/host";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  const hostScope =
    resolvePortalHostRole(request.headers.get("host")) === "public-jobs" ? "public-jobs" : "bi";
  return createAuthSessionResponse(
    () => getDirectEntryActor(createDirectEntryActorRepository()),
    {
      hostScope,
      getMaintenanceState: () => getServerMaintenanceState(),
    },
  );
}
