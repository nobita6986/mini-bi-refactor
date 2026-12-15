import "server-only";

import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";
import { handlePostCrmInboxConversationRead } from "@/lib/push/push-api";
import { createPushRepository } from "@/lib/push/push-repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const dependencies = {
  resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
  repository: createPushRepository(),
};

export async function POST(
  request: Request,
  context: { params: Promise<{ conversationId: string }> },
): Promise<Response> {
  const { conversationId } = await context.params;
  return handlePostCrmInboxConversationRead(
    request,
    conversationId,
    process.env.DIRECT_ENTRY_API_ENABLED,
    dependencies,
  );
}
