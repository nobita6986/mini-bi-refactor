import "server-only";

import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";
import {
  handleListProjectPayPeriods,
  handleUpsertProjectPayPeriodOrConfig,
} from "@/lib/workday-payroll/api";
import { createWorkdayPayrollRepository } from "@/lib/workday-payroll/repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function dependencies() {
  return {
    resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
    repository: createWorkdayPayrollRepository(),
  };
}

export async function GET(request: Request): Promise<Response> {
  return handleListProjectPayPeriods(request, dependencies());
}

export async function POST(request: Request): Promise<Response> {
  return handleUpsertProjectPayPeriodOrConfig(request, dependencies(), "POST");
}

export async function PATCH(request: Request): Promise<Response> {
  return handleUpsertProjectPayPeriodOrConfig(request, dependencies(), "PATCH");
}
