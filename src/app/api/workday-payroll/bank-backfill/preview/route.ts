import "server-only";

import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";
import { createWorkdayPayrollRepository } from "@/lib/workday-payroll/repository";
import { handlePreviewBankBackfill } from "@/lib/workday-payroll/wave4-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  return handlePreviewBankBackfill(request, {
    resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
    repository: createWorkdayPayrollRepository(),
  });
}
