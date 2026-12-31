import "server-only";

import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";
import { handleUpsertProjectPaySubperiods } from "@/lib/workday-payroll/api";
import { createWorkdayPayrollRepository } from "@/lib/workday-payroll/repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function dependencies() {
  return {
    resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
    repository: createWorkdayPayrollRepository(),
  };
}

export async function PUT(
  request: Request,
  context: { params: Promise<{ projectPayPeriodId: string }> },
): Promise<Response> {
  const { projectPayPeriodId } = await context.params;
  return handleUpsertProjectPaySubperiods(request, dependencies(), projectPayPeriodId);
}

export async function POST(
  request: Request,
  context: { params: Promise<{ projectPayPeriodId: string }> },
): Promise<Response> {
  const { projectPayPeriodId } = await context.params;
  return handleUpsertProjectPaySubperiods(request, dependencies(), projectPayPeriodId);
}
