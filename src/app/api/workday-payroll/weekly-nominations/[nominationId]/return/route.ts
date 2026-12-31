import "server-only";

import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";
import { handleReturnWeeklyNomination } from "@/lib/workday-payroll/payslip-api";
import { createWorkdayPayrollRepository } from "@/lib/workday-payroll/repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function dependencies() {
  return {
    resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
    repository: createWorkdayPayrollRepository(),
  };
}

export async function POST(
  request: Request,
  context: { params: Promise<{ nominationId: string }> },
): Promise<Response> {
  const { nominationId } = await context.params;
  return handleReturnWeeklyNomination(request, dependencies(), nominationId);
}
