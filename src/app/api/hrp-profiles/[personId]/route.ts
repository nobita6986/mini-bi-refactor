import "server-only";

import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";
import {
  getHrpProfileDetail,
  patchHrpProfileFields,
} from "@/lib/hrp-profile/hrp-profile-api";
import { createServiceHrpProfileRepository } from "@/lib/hrp-profile/hrp-profile-repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const dependencies = {
  resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
  repository: createServiceHrpProfileRepository(),
};

export async function GET(
  request: Request,
  context: { params: Promise<{ personId: string }> },
): Promise<Response> {
  const { personId } = await context.params;
  return getHrpProfileDetail(
    request,
    personId,
    process.env.DIRECT_ENTRY_API_ENABLED,
    dependencies,
  );
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ personId: string }> },
): Promise<Response> {
  const { personId } = await context.params;
  return patchHrpProfileFields(
    request,
    personId,
    process.env.DIRECT_ENTRY_API_ENABLED,
    dependencies,
  );
}
