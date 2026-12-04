import "server-only";

import { handleMutateAdminBranding } from "@/lib/appearance/appearance-api";
import { createServiceAppearanceRepository } from "@/lib/appearance/repository";
import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const dependencies = {
  resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
  repository: createServiceAppearanceRepository(),
};

export async function POST(request: Request): Promise<Response> {
  return handleMutateAdminBranding(request, dependencies);
}
