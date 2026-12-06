import "server-only";

import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";
import { postWorkerProfileBatchPreview } from "@/lib/direct-entry/worker-identity-batch-server";
import { failJson } from "@/lib/http/direct-entry-api-guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  if (process.env.DIRECT_ENTRY_API_ENABLED !== "true") {
    return failJson("NOT_FOUND", 404);
  }
  return postWorkerProfileBatchPreview(request, "true", {
    resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
  });
}
