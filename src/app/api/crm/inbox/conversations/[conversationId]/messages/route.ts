import "server-only";

import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { handlePostCrmInboxConversationMessage } from "@/lib/crm/crm-inbox-api";
import { createCrmInboxRepository } from "@/lib/crm/crm-inbox-repository";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";
import { createPushRepository } from "@/lib/push/push-repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const dependencies = {
  resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
  repository: createCrmInboxRepository(),
  pushRepository: createPushRepository(),
};

export async function POST(
  request: Request,
  context: { params: Promise<{ conversationId: string }> },
): Promise<Response> {
  const { conversationId } = await context.params;
  return handlePostCrmInboxConversationMessage(
    request,
    conversationId,
    process.env.DIRECT_ENTRY_API_ENABLED,
    dependencies,
  );
}
