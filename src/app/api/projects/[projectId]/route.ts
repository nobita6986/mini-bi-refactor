import "server-only";

import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";
import {
  handleGetProjectDetail,
  handleUpdateProjectProfile,
} from "@/lib/project-hub/project-hub-api";
import { createProjectHubRepository } from "@/lib/project-hub/project-hub-repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const dependencies = {
  resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
  repository: createProjectHubRepository(),
};

export async function GET(
  request: Request,
  context: { params: Promise<{ projectId: string }> },
): Promise<Response> {
  const { projectId } = await context.params;
  return handleGetProjectDetail(request, projectId, dependencies);
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ projectId: string }> },
): Promise<Response> {
  const { projectId } = await context.params;
  return handleUpdateProjectProfile(request, projectId, dependencies);
}
