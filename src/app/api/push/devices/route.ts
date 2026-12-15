import "server-only";

import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";
import {
  handleDeletePushDevice,
  handlePostPushDevice,
} from "@/lib/push/push-api";
import { createPushRepository } from "@/lib/push/push-repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const dependencies = {
  resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
  repository: createPushRepository(),
};

export async function POST(request: Request): Promise<Response> {
  return handlePostPushDevice(
    request,
    process.env.DIRECT_ENTRY_API_ENABLED,
    dependencies,
  );
}

export async function DELETE(request: Request): Promise<Response> {
  return handleDeletePushDevice(
    request,
    process.env.DIRECT_ENTRY_API_ENABLED,
    dependencies,
  );
}
