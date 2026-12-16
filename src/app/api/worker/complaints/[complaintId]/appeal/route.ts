import "server-only";

import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";
import { handleWorkerAppealComplaint } from "@/lib/worker-complaints/api";
import { createWorkerComplaintsRepository } from "@/lib/worker-complaints/repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  ctx: RouteContext<"/api/worker/complaints/[complaintId]/appeal">,
): Promise<Response> {
  const { complaintId } = await ctx.params;
  return handleWorkerAppealComplaint(
    request,
    complaintId,
    process.env.WORKER_PORTAL_ENABLED,
    {
      resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
      repository: createWorkerComplaintsRepository(),
    },
  );
}
