import "server-only";

import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";
import {
  handleDeleteCompanyAlias,
  handleUpsertCompanyAlias,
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

export async function PATCH(
  request: Request,
  context: { params: Promise<{ aliasId: string }> },
): Promise<Response> {
  const { aliasId } = await context.params;
  return handleUpsertCompanyAlias(request, dependencies(), aliasId);
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ aliasId: string }> },
): Promise<Response> {
  const { aliasId } = await context.params;
  return handleDeleteCompanyAlias(request, dependencies(), aliasId);
}
