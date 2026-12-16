import "server-only";

import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";
import { handlePostTelesaleKpiRecompute } from "@/lib/kpi/telesale-kpi-api";
import { createTelesaleKpiRepository } from "@/lib/kpi/telesale-kpi-repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function dependencies() {
  return {
    resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
    repository: createTelesaleKpiRepository(),
  };
}

export async function POST(request: Request): Promise<Response> {
  return handlePostTelesaleKpiRecompute(
    request,
    process.env.DIRECT_ENTRY_API_ENABLED,
    dependencies(),
  );
}
