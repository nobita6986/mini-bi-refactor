import "server-only";

import {
  handleDeleteApprovalAttachment,
  handleDownloadApprovalAttachment,
} from "@/lib/approvals/api";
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

export async function GET(
  request: Request,
  context: { params: Promise<{ requestId: string; attachmentId: string }> },
): Promise<Response> {
  const { requestId, attachmentId } = await context.params;
  return handleDownloadApprovalAttachment(request, requestId, attachmentId, dependencies());
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ requestId: string; attachmentId: string }> },
): Promise<Response> {
  const { requestId, attachmentId } = await context.params;
  return handleDeleteApprovalAttachment(request, requestId, attachmentId, dependencies());
}
