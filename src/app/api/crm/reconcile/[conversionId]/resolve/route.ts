import "server-only";

import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { handlePostCrmResolveReconcile } from "@/lib/crm/crm-api";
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
  context: { params: Promise<{ conversionId: string }> },
): Promise<Response> {
  const { conversionId } = await context.params;
  return handlePostCrmResolveReconcile(
    request,
    conversionId,
    process.env.DIRECT_ENTRY_API_ENABLED,
    dependencies,
  );
}
