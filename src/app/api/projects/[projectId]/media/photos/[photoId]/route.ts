import "server-only";

import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";
import {
  handleDeleteMediaPhoto,
  handleGetInternalMediaPhoto,
  handleUpdateMediaPhoto,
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

export async function GET(
  request: Request,
  context: { params: Promise<{ projectId: string; photoId: string }> },
): Promise<Response> {
  const { projectId, photoId } = await context.params;
  return handleGetInternalMediaPhoto(request, projectId, photoId, dependencies());
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ projectId: string; photoId: string }> },
): Promise<Response> {
  const { projectId, photoId } = await context.params;
  return handleUpdateMediaPhoto(request, projectId, photoId, dependencies());
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ projectId: string; photoId: string }> },
): Promise<Response> {
  const { projectId, photoId } = await context.params;
  return handleDeleteMediaPhoto(request, projectId, photoId, dependencies());
}
