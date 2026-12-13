import "server-only";

import { handleGetPublicProjectPhoto } from "@/lib/project-hub/project-hub-media-api";
import { createProjectHubMediaRepository } from "@/lib/project-hub/project-hub-media-repository";
import { createProjectMediaStorage } from "@/lib/project-hub/project-hub-media-storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  context: { params: Promise<{ photoId: string }> },
): Promise<Response> {
  const { photoId } = await context.params;
  return handleGetPublicProjectPhoto(request, photoId, {
    repository: createProjectHubMediaRepository(),
    storage: createProjectMediaStorage(),
  });
}
