import "server-only";

import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";
import { createWorkdayPayrollRepository } from "@/lib/workday-payroll/repository";
import { handleSetAdvanceDeductPeriod } from "@/lib/workday-payroll/wave3-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PATCH(
  request: Request,
  context: { params: Promise<{ requestId: string }> },
): Promise<Response> {
  const { requestId } = await context.params;
  return handleSetAdvanceDeductPeriod(
    request,
    {
      resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
      repository: createWorkdayPayrollRepository(),
    },
    requestId,
  );
}
