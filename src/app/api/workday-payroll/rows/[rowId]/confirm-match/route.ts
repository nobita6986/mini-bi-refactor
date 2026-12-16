import "server-only";

import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";
import { handleConfirmWorkdayRowMatch } from "@/lib/workday-payroll/api";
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
  context: { params: Promise<{ rowId: string }> },
): Promise<Response> {
  const { rowId } = await context.params;
  return handleConfirmWorkdayRowMatch(request, dependencies(), rowId);
}
