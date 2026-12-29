import "server-only";

import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";
import { handleGetEmployeeLeaveHistory } from "@/lib/leave/leave-api";
import { createLeaveRepository } from "@/lib/leave/leave-repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const dependencies = {
  resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
  repository: createLeaveRepository(),
};

export async function GET(
  request: Request,
  context: { params: Promise<{ appUserId: string }> },
): Promise<Response> {
  const { appUserId } = await context.params;
  return handleGetEmployeeLeaveHistory(
    request,
    appUserId,
    process.env.DIRECT_ENTRY_API_ENABLED,
    dependencies,
  );
}
