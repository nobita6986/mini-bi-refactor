import "server-only";

import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";
import { handleCreateMediaAlbum } from "@/lib/project-hub/project-hub-media-api";
import { createProjectHubMediaRepository } from "@/lib/project-hub/project-hub-media-repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function dependencies() {
  return {
    resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
    repository: createProjectHubMediaRepository(),
  };
}

export async function POST(
  request: Request,
  context: { params: Promise<{ projectId: string }> },
): Promise<Response> {
  const { projectId } = await context.params;
  return handleCreateMediaAlbum(request, projectId, dependencies());
}
