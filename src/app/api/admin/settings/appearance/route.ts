import "server-only";

import { handleGetAdminAppearance } from "@/lib/appearance/appearance-api";
import { createServiceAppearanceRepository } from "@/lib/appearance/repository";
import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const dependencies = {
  resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
  repository: createServiceAppearanceRepository(),
};

export async function GET(request: Request): Promise<Response> {
  return handleGetAdminAppearance(request, dependencies);
}
