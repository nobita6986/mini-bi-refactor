import "server-only";

import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import {
  handleGetCrmDispatchWeights,
  handlePostCrmDispatchWeights,
} from "@/lib/crm/crm-api";
import { createCrmRepository } from "@/lib/crm/crm-repository";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const dependencies = {
  resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
  repository: createCrmRepository(),
};

export async function GET(request: Request): Promise<Response> {
  return handleGetCrmDispatchWeights(
    request,
    process.env.DIRECT_ENTRY_API_ENABLED,
    dependencies,
  );
}

export async function POST(request: Request): Promise<Response> {
  return handlePostCrmDispatchWeights(
    request,
    process.env.DIRECT_ENTRY_API_ENABLED,
    dependencies,
  );
}
