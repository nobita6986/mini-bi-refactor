import "server-only";

import { handleDryRunAdminApprovalVersion } from "@/lib/approvals/api";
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

export async function POST(
  request: Request,
  context: { params: Promise<{ templateId: string; versionId: string }> },
): Promise<Response> {
  const { templateId, versionId } = await context.params;
  return handleDryRunAdminApprovalVersion(request, templateId, versionId, dependencies());
}
