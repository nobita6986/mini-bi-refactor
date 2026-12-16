import "server-only";

import { createApprovalRepository } from "@/lib/approvals/repository";
import { handleListWorkdayKpiSnapshots } from "@/lib/approvals/workday-kpi-api";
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
  return handleListWorkdayKpiSnapshots(request, dependencies());
}
