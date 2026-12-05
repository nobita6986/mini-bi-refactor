import "server-only";

import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";
import {
  getWorkerProfileDetail,
  patchWorkerProfileIntake,
} from "@/lib/direct-entry/worker-identity-api";
import { createWorkerIdentityRepository } from "@/lib/direct-entry/worker-identity-repository";
import { failJson } from "@/lib/http/direct-entry-api-guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  context: { params: Promise<{ workerId: string }> },
): Promise<Response> {
  if (process.env.DIRECT_ENTRY_API_ENABLED !== "true") {
    return failJson("NOT_FOUND", 404);
  }
  const { workerId } = await context.params;
  return getWorkerProfileDetail(request, workerId, "true", {
    resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
    repository: createWorkerIdentityRepository(),
  });
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ workerId: string }> },
): Promise<Response> {
  if (process.env.DIRECT_ENTRY_API_ENABLED !== "true") {
    return failJson("NOT_FOUND", 404);
  }
  const { workerId } = await context.params;
  return patchWorkerProfileIntake(request, workerId, "true", {
    resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
    repository: createWorkerIdentityRepository(),
  });
}
