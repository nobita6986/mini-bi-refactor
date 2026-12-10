import "server-only";

import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { handlePostCrmResolveDispute } from "@/lib/crm/crm-api";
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
  context: { params: Promise<{ disputeId: string }> },
): Promise<Response> {
  const { disputeId } = await context.params;
  return handlePostCrmResolveDispute(
    request,
    disputeId,
    process.env.DIRECT_ENTRY_API_ENABLED,
    dependencies,
  );
}
