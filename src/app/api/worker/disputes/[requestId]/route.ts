import "server-only";

import { createWorkerDisputesRepository } from "@/lib/approvals/repository";
import { handleWorkerPortalGetDispute } from "@/lib/approvals/worker-disputes-api";
import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function dependencies() {
  return {
    resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
    repository: createWorkerDisputesRepository(),
  };
}

export async function GET(
  request: Request,
  context: { params: Promise<{ requestId: string }> },
): Promise<Response> {
  const { requestId } = await context.params;
  return handleWorkerPortalGetDispute(
    request,
    requestId,
    process.env.WORKER_PORTAL_ENABLED,
    dependencies(),
  );
}
