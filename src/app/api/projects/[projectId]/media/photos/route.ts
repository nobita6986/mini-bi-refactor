import "server-only";

import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";
import { handleUploadMediaPhotos } from "@/lib/project-hub/project-hub-media-api";
import { createProjectHubMediaRepository } from "@/lib/project-hub/project-hub-media-repository";
import { createProjectMediaStorage } from "@/lib/project-hub/project-hub-media-storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function dependencies() {
  return {
    resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
    repository: createProjectHubMediaRepository(),
    storage: createProjectMediaStorage(),
  };
}

export async function POST(
  request: Request,
  context: { params: Promise<{ projectId: string }> },
): Promise<Response> {
  const { projectId } = await context.params;
  return handleUploadMediaPhotos(request, projectId, dependencies());
}
