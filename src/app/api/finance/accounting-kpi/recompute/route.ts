import "server-only";

import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";
import { handleRecomputeAccountingKpi } from "@/lib/accounting-kpi/api";
import { createAccountingKpiRepository } from "@/lib/accounting-kpi/repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function dependencies() {
  return {
    resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
    repository: createAccountingKpiRepository(),
  };
}

export async function POST(request: Request): Promise<Response> {
  return handleRecomputeAccountingKpi(request, dependencies());
}
