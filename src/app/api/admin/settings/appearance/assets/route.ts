import "server-only";

import { handleUploadBrandingAsset } from "@/lib/appearance/appearance-api";
import { createBrandingStorage } from "@/lib/appearance/branding-storage";
import { createServiceAppearanceRepository } from "@/lib/appearance/repository";
import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  return handleUploadBrandingAsset(request, {
    resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
    repository: createServiceAppearanceRepository(),
    storage: createBrandingStorage(),
  });
}
