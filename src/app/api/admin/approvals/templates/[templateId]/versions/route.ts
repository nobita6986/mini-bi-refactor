import "server-only";

import {
  handleListAdminApprovalVersions,
  handleUpsertAdminApprovalVersion,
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

export async function GET(
  request: Request,
  context: { params: Promise<{ templateId: string }> },
): Promise<Response> {
  const { templateId } = await context.params;
  return handleListAdminApprovalVersions(request, templateId, dependencies());
}

export async function POST(
  request: Request,
  context: { params: Promise<{ templateId: string }> },
): Promise<Response> {
  const { templateId } = await context.params;
  return handleUpsertAdminApprovalVersion(request, templateId, dependencies());
}
