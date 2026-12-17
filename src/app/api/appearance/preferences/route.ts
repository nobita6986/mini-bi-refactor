import "server-only";

import {
  handleGetUserAppearancePreferences,
  handlePutUserAppearancePreferences,
} from "@/lib/appearance/appearance-api";
import { createServiceAppearanceRepository } from "@/lib/appearance/repository";
import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const dependencies = {
  resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
  repository: createServiceAppearanceRepository(),
};

export async function GET(request: Request): Promise<Response> {
  return handleGetUserAppearancePreferences(request, dependencies);
}

export async function PUT(request: Request): Promise<Response> {
  return handlePutUserAppearancePreferences(request, dependencies);
}
