import "server-only";

import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";
import { createWorkdayPayrollRepository } from "@/lib/workday-payroll/repository";
import {
  handleDeleteDeductionItem,
  handleListDeductionItems,
  handleUpsertDeductionItems,
} from "@/lib/workday-payroll/wave3-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function deps() {
  return {
    resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
    repository: createWorkdayPayrollRepository(),
  };
}

export async function GET(request: Request): Promise<Response> {
  return handleListDeductionItems(request, deps());
}

export async function POST(request: Request): Promise<Response> {
  return handleUpsertDeductionItems(request, deps());
}

export async function DELETE(request: Request): Promise<Response> {
  return handleDeleteDeductionItem(request, deps());
}
