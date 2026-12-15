import "server-only";

import { createApprovalAttachmentStorage } from "@/lib/approvals/attachment-storage";
import { createWorkerDisputesRepository } from "@/lib/approvals/repository";
import { handleWorkerPortalUploadDisputeAttachment } from "@/lib/approvals/worker-disputes-api";
import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function dependencies() {
  return {
    resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
    repository: createWorkerDisputesRepository(),
    storage: createApprovalAttachmentStorage(),
  };
}

export async function POST(
  request: Request,
  context: { params: Promise<{ requestId: string }> },
): Promise<Response> {
  const { requestId } = await context.params;
  return handleWorkerPortalUploadDisputeAttachment(
    request,
    requestId,
    process.env.WORKER_PORTAL_ENABLED,
    dependencies(),
  );
}
