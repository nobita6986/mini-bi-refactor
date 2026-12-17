import "server-only";

import { handleAcknowledgeAssetHolding } from "@/lib/assets/asset-api";
import { createDefaultAssetApiDependencies } from "@/lib/assets/asset-route-deps";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  context: { params: Promise<{ assetId: string }> },
): Promise<Response> {
  const { assetId } = await context.params;
  return handleAcknowledgeAssetHolding(request, assetId, createDefaultAssetApiDependencies());
}
