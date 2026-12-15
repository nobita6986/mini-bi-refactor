import "server-only";

import { handleReviewWorkdayReconItem } from "@/lib/approvals/api";
import { createApprovalRepository } from "@/lib/approvals/repository";
import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function dependencies() {
  return {
    resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
    repository: createApprovalRepository(),
  };
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ requestId: string; itemId: string }> },
): Promise<Response> {
  const { requestId, itemId } = await context.params;
  return handleReviewWorkdayReconItem(request, requestId, itemId, dependencies());
}
