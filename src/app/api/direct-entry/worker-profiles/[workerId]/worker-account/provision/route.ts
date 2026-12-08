import "server-only";

import {
  createAuthAccount,
  findAuthUserByLoginId,
  readAuthUserProvenance,
} from "@/lib/admin/account-operation-auth";
import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";
import { handleProvisionProfileWorkerAccount } from "@/lib/worker-portal/api";
import { createWorkerPortalRepository } from "@/lib/worker-portal/repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  context: { params: Promise<{ workerId: string }> },
): Promise<Response> {
  const { workerId } = await context.params;
  return handleProvisionProfileWorkerAccount(
    request,
    workerId,
    process.env.WORKER_PORTAL_ENABLED,
    {
      resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
      repository: createWorkerPortalRepository(),
      auth: { createAuthAccount, findAuthUserByLoginId, readAuthUserProvenance },
    },
  );
}
