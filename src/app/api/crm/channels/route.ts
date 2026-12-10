import "server-only";

import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import {
  handleGetCrmChannels,
  handlePostCrmChannels,
} from "@/lib/crm/crm-inbox-api";
import { createCrmInboxRepository } from "@/lib/crm/crm-inbox-repository";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const dependencies = {
  resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
  repository: createCrmInboxRepository(),
};

export async function GET(request: Request): Promise<Response> {
  return handleGetCrmChannels(
    request,
    process.env.DIRECT_ENTRY_API_ENABLED,
    dependencies,
  );
}

export async function POST(request: Request): Promise<Response> {
  return handlePostCrmChannels(
    request,
    process.env.DIRECT_ENTRY_API_ENABLED,
    dependencies,
  );
}
