import "server-only";

import { handleUploadApprovalAttachment } from "@/lib/approvals/api";
import { createApprovalAttachmentStorage } from "@/lib/approvals/attachment-storage";
import { createApprovalRepository } from "@/lib/approvals/repository";
import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function dependencies() {
  return {
    resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
    repository: createApprovalRepository(),
    storage: createApprovalAttachmentStorage(),
  };
}

export async function POST(
  request: Request,
  context: { params: Promise<{ requestId: string }> },
): Promise<Response> {
  const { requestId } = await context.params;
  return handleUploadApprovalAttachment(request, requestId, dependencies());
}
