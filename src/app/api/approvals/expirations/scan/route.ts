import "server-only";

import { handlePostApprovalsExpirationsScan } from "@/lib/approvals/api";
import { createApprovalRepository } from "@/lib/approvals/repository";
import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function dependencies() {
  return {
    resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
    repository: createApprovalRepository(),
    env: process.env,
  };
}

export async function POST(request: Request): Promise<Response> {
  return handlePostApprovalsExpirationsScan(request, dependencies());
}
