import "server-only";

import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";
import { handleWorkerPortalListSalaryAdvances } from "@/lib/worker-portal/api";
import { createWorkerPortalRepository } from "@/lib/worker-portal/repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleWorkerPortalListSalaryAdvances(
    request,
    process.env.WORKER_PORTAL_ENABLED,
    {
      resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
      repository: createWorkerPortalRepository(),
    },
  );
}
