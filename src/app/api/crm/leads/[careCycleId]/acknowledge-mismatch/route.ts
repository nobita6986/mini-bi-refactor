import "server-only";

import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { handlePostCrmAcknowledgeIntakeMismatch } from "@/lib/crm/crm-api";
import { createCrmRepository } from "@/lib/crm/crm-repository";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const dependencies = {
  resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
  repository: createCrmRepository(),
};

export async function POST(
  request: Request,
  context: { params: Promise<{ careCycleId: string }> },
): Promise<Response> {
  const { careCycleId } = await context.params;
  return handlePostCrmAcknowledgeIntakeMismatch(
    request,
    careCycleId,
    process.env.DIRECT_ENTRY_API_ENABLED,
    dependencies,
  );
}
