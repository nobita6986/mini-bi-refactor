import "server-only";

import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { handleDeleteCrmPreset } from "@/lib/crm/crm-api";
import { createCrmRepository } from "@/lib/crm/crm-repository";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const dependencies = {
  resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
  repository: createCrmRepository(),
};

export async function DELETE(
  request: Request,
  context: { params: Promise<{ presetId: string }> },
): Promise<Response> {
  const { presetId } = await context.params;
  return handleDeleteCrmPreset(
    request,
    presetId,
    process.env.DIRECT_ENTRY_API_ENABLED,
    dependencies,
  );
}
