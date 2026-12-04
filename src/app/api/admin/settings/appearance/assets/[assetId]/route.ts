import "server-only";

import { handleGetAdminBrandingAsset } from "@/lib/appearance/appearance-api";
import { createBrandingStorage } from "@/lib/appearance/branding-storage";
import { createServiceAppearanceRepository } from "@/lib/appearance/repository";
import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  context: { params: Promise<{ assetId: string }> },
): Promise<Response> {
  const { assetId } = await context.params;
  return handleGetAdminBrandingAsset(request, assetId, {
    resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
    repository: createServiceAppearanceRepository(),
    storage: createBrandingStorage(),
  });
}
