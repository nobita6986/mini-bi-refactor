import "server-only";

import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";
import { createR2WorkdayPayrollStorage } from "@/lib/workday-payroll/r2-storage";
import { handleWorkerPortalPreviewPayslipEvidence } from "@/lib/worker-portal/api";
import { createWorkerPortalRepository } from "@/lib/worker-portal/repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  context: { params: Promise<{ rowId: string; evidenceId: string }> },
): Promise<Response> {
  const { rowId, evidenceId } = await context.params;
  return handleWorkerPortalPreviewPayslipEvidence(
    request,
    rowId,
    evidenceId,
    process.env.WORKER_PORTAL_ENABLED,
    {
      resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
      repository: createWorkerPortalRepository(),
      storage: createR2WorkdayPayrollStorage(),
    },
  );
}
