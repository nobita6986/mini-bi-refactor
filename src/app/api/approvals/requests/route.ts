import "server-only";

import {
  handleCreateApprovalRequest,
  handleGetApprovalInbox,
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

export async function GET(request: Request): Promise<Response> {
  return handleGetApprovalInbox(request, dependencies());
}

export async function POST(request: Request): Promise<Response> {
  return handleCreateApprovalRequest(request, dependencies());
}
