import "server-only";

import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";
import { createHomeRepository, handleGetHomeSummary } from "@/lib/home/home-repository";
import { getServerMaintenanceState } from "@/lib/maintenance/server-maintenance";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const dependencies = {
  resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
  repository: createHomeRepository(),
  getMaintenanceState: () => getServerMaintenanceState(),
};

export async function GET(request: Request): Promise<Response> {
  return handleGetHomeSummary(request, dependencies);
}
