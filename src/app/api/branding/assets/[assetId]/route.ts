import "server-only";

import { handleGetPublicBrandingAsset } from "@/lib/appearance/appearance-api";
import { createBrandingStorage } from "@/lib/appearance/branding-storage";
import { createServiceAppearanceRepository } from "@/lib/appearance/repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  context: { params: Promise<{ assetId: string }> },
): Promise<Response> {
  const { assetId } = await context.params;
  return handleGetPublicBrandingAsset(request, assetId, {
    repository: createServiceAppearanceRepository(),
    storage: createBrandingStorage(),
  });
}
