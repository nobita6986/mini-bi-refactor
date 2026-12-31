import "server-only";

import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";
import {
  handleListWeeklyNominations,
  handleSubmitWeeklyNomination,
} from "@/lib/workday-payroll/payslip-api";
import { createR2WorkdayPayrollStorage } from "@/lib/workday-payroll/r2-storage";
import { createWorkdayPayrollRepository } from "@/lib/workday-payroll/repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function dependencies() {
  return {
    resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
    repository: createWorkdayPayrollRepository(),
    storage: createR2WorkdayPayrollStorage(),
  };
}

export async function GET(request: Request): Promise<Response> {
  return handleListWeeklyNominations(request, dependencies());
}

export async function POST(request: Request): Promise<Response> {
  return handleSubmitWeeklyNomination(request, dependencies());
}
