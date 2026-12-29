import "server-only";

import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";
import { handleUpdateProjectPayrollSchedule } from "@/lib/project-hub/project-hub-api";
import { createProjectHubRepository } from "@/lib/project-hub/project-hub-repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const dependencies = {
  resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
  repository: createProjectHubRepository(),
};

export async function PATCH(
  request: Request,
  context: { params: Promise<{ projectId: string }> },
): Promise<Response> {
  const { projectId } = await context.params;
  return handleUpdateProjectPayrollSchedule(request, projectId, dependencies);
}
