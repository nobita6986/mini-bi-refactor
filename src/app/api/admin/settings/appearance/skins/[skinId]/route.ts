import "server-only";

import { handleDeleteSkinPackage } from "@/lib/appearance/appearance-api";
import { createServiceAppearanceRepository } from "@/lib/appearance/repository";
import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const dependencies = {
  resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
  repository: createServiceAppearanceRepository(),
};

export async function DELETE(
  request: Request,
  context: { params: Promise<{ skinId: string }> },
): Promise<Response> {
  const { skinId } = await context.params;
  return handleDeleteSkinPackage(request, skinId, dependencies);
}
