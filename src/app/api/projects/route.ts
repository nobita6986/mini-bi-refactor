import "server-only";

import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";
import { handleCreateProject, handleListProjects } from "@/lib/project-hub/project-hub-api";
import { createProjectHubRepository } from "@/lib/project-hub/project-hub-repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const dependencies = {
  resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
  repository: createProjectHubRepository(),
};

export async function GET(request: Request): Promise<Response> {
  return handleListProjects(request, dependencies);
}

export async function POST(request: Request): Promise<Response> {
  return handleCreateProject(request, dependencies);
}
