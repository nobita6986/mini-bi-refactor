import "server-only";

import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";
import {
  executeWorkerReviewHoldsAutoMerge,
  previewWorkerReviewHoldsAutoMerge,
} from "@/lib/direct-entry/worker-identity-review-holds-server";
import { failJson } from "@/lib/http/direct-entry-api-guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const resolveSession = () => getDirectEntryActor(createDirectEntryActorRepository());

export async function GET(request: Request): Promise<Response> {
  if (process.env.DIRECT_ENTRY_API_ENABLED !== "true") {
    return failJson("NOT_FOUND", 404);
  }
  return previewWorkerReviewHoldsAutoMerge(request, "true", { resolveSession });
}

export async function POST(request: Request): Promise<Response> {
  if (process.env.DIRECT_ENTRY_API_ENABLED !== "true") {
    return failJson("NOT_FOUND", 404);
  }
  return executeWorkerReviewHoldsAutoMerge(request, "true", { resolveSession });
}
