import "server-only";

import { handleGetApprovalCounts } from "@/lib/approvals/api";
import { createApprovalRepository } from "@/lib/approvals/repository";
import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const dependencies = {
  resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
  repository: createApprovalRepository(),
};

export async function GET(request: Request): Promise<Response> {
  return handleGetApprovalCounts(request, dependencies);
}
