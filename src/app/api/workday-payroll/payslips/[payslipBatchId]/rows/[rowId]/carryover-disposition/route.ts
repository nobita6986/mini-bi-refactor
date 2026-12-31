import "server-only";

import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";
import { createWorkdayPayrollRepository } from "@/lib/workday-payroll/repository";
import { handleSaveNegativeCarryoverDisposition } from "@/lib/workday-payroll/wave3-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PATCH(
  request: Request,
  context: { params: Promise<{ payslipBatchId: string; rowId: string }> },
): Promise<Response> {
  const { payslipBatchId, rowId } = await context.params;
  return handleSaveNegativeCarryoverDisposition(
    request,
    {
      resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
      repository: createWorkdayPayrollRepository(),
    },
    payslipBatchId,
    rowId,
  );
}
