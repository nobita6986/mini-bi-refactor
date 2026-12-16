import "server-only";

import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";
import { handleBiGetComplaintsAccess } from "@/lib/worker-complaints/api";
import { createWorkerComplaintsRepository } from "@/lib/worker-complaints/repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleBiGetComplaintsAccess(
    request,
    process.env.DIRECT_ENTRY_API_ENABLED,
    {
      resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
      repository: createWorkerComplaintsRepository(),
    },
  );
}
