import "server-only";

import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";
import { postResolveWorkerReviewHold } from "@/lib/direct-entry/worker-identity-review-holds-server";
import { failJson } from "@/lib/http/direct-entry-api-guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  context: { params: Promise<{ holdId: string }> },
): Promise<Response> {
  if (process.env.DIRECT_ENTRY_API_ENABLED !== "true") {
    return failJson("NOT_FOUND", 404);
  }
  const { holdId } = await context.params;
  return postResolveWorkerReviewHold(request, holdId, "true", {
    resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
  });
}
