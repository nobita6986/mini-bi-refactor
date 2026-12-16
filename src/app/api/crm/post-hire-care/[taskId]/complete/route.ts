import "server-only";

import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";
import { handlePostCrmPostHireCompleteTask } from "@/lib/kpi/telesale-kpi-api";
import { createTelesaleKpiRepository } from "@/lib/kpi/telesale-kpi-repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function dependencies() {
  return {
    resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
    repository: createTelesaleKpiRepository(),
  };
}

export async function POST(
  request: Request,
  context: { params: Promise<{ taskId: string }> },
): Promise<Response> {
  const { taskId } = await context.params;
  return handlePostCrmPostHireCompleteTask(
    request,
    taskId,
    process.env.DIRECT_ENTRY_API_ENABLED,
    dependencies(),
  );
}
