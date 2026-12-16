import "server-only";

import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";
import { handleWorkerGetComplaintPhoto } from "@/lib/worker-complaints/api";
import { createWorkerComplaintsRepository } from "@/lib/worker-complaints/repository";
import { createWorkerComplaintPhotoStorage } from "@/lib/worker-complaints/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  ctx: RouteContext<"/api/worker/complaints/[complaintId]/photos/[photoId]">,
): Promise<Response> {
  const { complaintId, photoId } = await ctx.params;
  return handleWorkerGetComplaintPhoto(
    request,
    complaintId,
    photoId,
    process.env.WORKER_PORTAL_ENABLED,
    {
      resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
      repository: createWorkerComplaintsRepository(),
      storage: createWorkerComplaintPhotoStorage(),
    },
  );
}
