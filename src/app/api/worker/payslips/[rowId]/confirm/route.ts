import "server-only";

import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";
import { handleWorkerPortalConfirmPayslip } from "@/lib/worker-portal/api";
import { createWorkerPortalRepository } from "@/lib/worker-portal/repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  context: { params: Promise<{ rowId: string }> },
): Promise<Response> {
  const { rowId } = await context.params;
  return handleWorkerPortalConfirmPayslip(
    request,
    rowId,
    process.env.WORKER_PORTAL_ENABLED,
    {
      resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
      repository: createWorkerPortalRepository(),
    },
  );
}
