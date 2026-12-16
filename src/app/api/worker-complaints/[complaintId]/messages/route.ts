import "server-only";

import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";
import { handleBiAddComplaintMessage } from "@/lib/worker-complaints/api";
import { createWorkerComplaintsRepository } from "@/lib/worker-complaints/repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  ctx: RouteContext<"/api/worker-complaints/[complaintId]/messages">,
): Promise<Response> {
  const { complaintId } = await ctx.params;
  return handleBiAddComplaintMessage(
    request,
    complaintId,
    process.env.DIRECT_ENTRY_API_ENABLED,
    {
      resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
      repository: createWorkerComplaintsRepository(),
    },
  );
}
