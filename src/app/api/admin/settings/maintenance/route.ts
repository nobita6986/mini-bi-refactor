import "server-only";

import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";
import {
  handleGetAdminMaintenance,
  handleUpdateAdminMaintenance,
} from "@/lib/maintenance/maintenance-api";
import { createServiceMaintenanceRepository } from "@/lib/maintenance/repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const dependencies = {
  resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
  repository: createServiceMaintenanceRepository(),
};

export async function GET(request: Request): Promise<Response> {
  return handleGetAdminMaintenance(request, dependencies);
}

export async function POST(request: Request): Promise<Response> {
  return handleUpdateAdminMaintenance(request, dependencies);
}
