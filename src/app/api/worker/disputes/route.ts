import "server-only";

import { createApprovalRepository, createWorkerDisputesRepository } from "@/lib/approvals/repository";
import {
  handleWorkerPortalCreateDispute,
  handleWorkerPortalListDisputes,
} from "@/lib/approvals/worker-disputes-api";
import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function dependencies() {
  return {
    resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
    repository: createWorkerDisputesRepository(),
    approvalRepository: createApprovalRepository(),
  };
}

export async function GET(request: Request): Promise<Response> {
  return handleWorkerPortalListDisputes(
    request,
    process.env.WORKER_PORTAL_ENABLED,
    dependencies(),
  );
}

export async function POST(request: Request): Promise<Response> {
  return handleWorkerPortalCreateDispute(
    request,
    process.env.WORKER_PORTAL_ENABLED,
    dependencies(),
  );
}
