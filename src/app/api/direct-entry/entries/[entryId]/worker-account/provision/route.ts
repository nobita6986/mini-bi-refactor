import "server-only";

import {
  createAuthAccount,
  findAuthUserByLoginId,
  readAuthUserProvenance,
} from "@/lib/admin/account-operation-auth";
import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";
import { handleProvisionEntryWorkerAccount } from "@/lib/worker-portal/api";
import { createWorkerPortalRepository } from "@/lib/worker-portal/repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  context: { params: Promise<{ entryId: string }> },
): Promise<Response> {
  const { entryId } = await context.params;
  return handleProvisionEntryWorkerAccount(
    request,
    entryId,
    process.env.DIRECT_ENTRY_API_ENABLED,
    {
      resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
      repository: createWorkerPortalRepository(),
      auth: { createAuthAccount, findAuthUserByLoginId, readAuthUserProvenance },
    },
  );
}
