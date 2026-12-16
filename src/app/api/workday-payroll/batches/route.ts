import "server-only";

import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";
import {
  handleListWorkdayBatches,
  handleUploadWorkdayBatch,
} from "@/lib/workday-payroll/api";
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
  return handleListWorkdayBatches(request, dependencies());
}

export async function POST(request: Request): Promise<Response> {
  return handleUploadWorkdayBatch(request, dependencies());
}
