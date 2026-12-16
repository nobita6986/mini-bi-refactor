import "server-only";

import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";
import {
  handleBiGetComplaint,
  handleBiUpdateComplaint,
} from "@/lib/worker-complaints/api";
import { createWorkerComplaintsRepository } from "@/lib/worker-complaints/repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function dependencies() {
  return {
    resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
    repository: createWorkerComplaintsRepository(),
  };
}

export async function GET(
  request: Request,
  ctx: RouteContext<"/api/worker-complaints/[complaintId]">,
): Promise<Response> {
  const { complaintId } = await ctx.params;
  return handleBiGetComplaint(
    request,
    complaintId,
    process.env.DIRECT_ENTRY_API_ENABLED,
    dependencies(),
  );
}

export async function PATCH(
  request: Request,
  ctx: RouteContext<"/api/worker-complaints/[complaintId]">,
): Promise<Response> {
  const { complaintId } = await ctx.params;
  return handleBiUpdateComplaint(
    request,
    complaintId,
    process.env.DIRECT_ENTRY_API_ENABLED,
    dependencies(),
  );
}
