import "server-only";

import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";
import { createR2SalaryAdvanceEvidenceStorage } from "@/lib/salary-advance/r2-salary-advance-evidence-storage";
import { handleWorkerPortalPreviewSalaryAdvanceEvidence } from "@/lib/worker-portal/api";
import { createWorkerPortalRepository } from "@/lib/worker-portal/repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  ctx: RouteContext<"/api/worker/salary-advances/[requestId]/evidence/[version]/preview">,
): Promise<Response> {
  const { requestId, version } = await ctx.params;
  return handleWorkerPortalPreviewSalaryAdvanceEvidence(
    request,
    requestId,
    version,
    process.env.WORKER_PORTAL_ENABLED,
    {
      resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
      repository: createWorkerPortalRepository(),
      storage: createR2SalaryAdvanceEvidenceStorage(),
    },
  );
}
