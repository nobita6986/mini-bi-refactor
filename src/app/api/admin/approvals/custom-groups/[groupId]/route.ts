import "server-only";

import {
  handleDeleteAdminApprovalCustomGroup,
  handleUpsertAdminApprovalCustomGroup,
} from "@/lib/approvals/api";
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
  context: { params: Promise<{ groupId: string }> },
): Promise<Response> {
  const { groupId } = await context.params;
  return handleUpsertAdminApprovalCustomGroup(request, groupId, dependencies());
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ groupId: string }> },
): Promise<Response> {
  const { groupId } = await context.params;
  return handleDeleteAdminApprovalCustomGroup(request, groupId, dependencies());
}
