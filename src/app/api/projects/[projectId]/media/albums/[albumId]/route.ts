import "server-only";

import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";
import {
  handleDeleteMediaAlbum,
  handleUpdateMediaAlbum,
} from "@/lib/project-hub/project-hub-media-api";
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

export async function PATCH(
  request: Request,
  context: { params: Promise<{ projectId: string; albumId: string }> },
): Promise<Response> {
  const { projectId, albumId } = await context.params;
  return handleUpdateMediaAlbum(request, projectId, albumId, dependencies());
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ projectId: string; albumId: string }> },
): Promise<Response> {
  const { projectId, albumId } = await context.params;
  return handleDeleteMediaAlbum(request, projectId, albumId, dependencies());
}
