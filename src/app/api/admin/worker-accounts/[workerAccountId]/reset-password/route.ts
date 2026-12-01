import "server-only";

import {
  invalidateAuthSessions,
  readWorkerPasswordResetToken,
  resetAuthPassword,
} from "@/lib/admin/account-operation-auth";
import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";
import { handleAdminResetWorkerPassword } from "@/lib/worker-portal/api";
import { createWorkerPortalRepository } from "@/lib/worker-portal/repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  context: { params: Promise<{ workerAccountId: string }> },
): Promise<Response> {
  const { workerAccountId } = await context.params;
  return handleAdminResetWorkerPassword(
    request,
    workerAccountId,
    process.env.WORKER_PORTAL_ENABLED,
    {
      resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
      repository: createWorkerPortalRepository(),
      auth: {
        resetAuthPassword,
        readWorkerPasswordResetToken,
        invalidateAuthSessions,
      },
    },
  );
}
