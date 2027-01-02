import "server-only";

import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";
import { createR2WorkdayPayrollStorage } from "@/lib/workday-payroll/r2-storage";
import { createWorkdayPayrollRepository } from "@/lib/workday-payroll/repository";
import { handleImportUnifiedPayslipBatchV2 } from "@/lib/workday-payroll/wave3-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  return handleImportUnifiedPayslipBatchV2(request, {
    resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
    repository: createWorkdayPayrollRepository(),
    storage: createR2WorkdayPayrollStorage(),
  });
}
