import "server-only";

import {
  handleGetAssetDetail,
  handleUpdateAsset,
} from "@/lib/assets/asset-api";
import { createDefaultAssetApiDependencies } from "@/lib/assets/asset-route-deps";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  context: { params: Promise<{ assetId: string }> },
): Promise<Response> {
  const { assetId } = await context.params;
  return handleGetAssetDetail(request, assetId, createDefaultAssetApiDependencies());
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ assetId: string }> },
): Promise<Response> {
  const { assetId } = await context.params;
  return handleUpdateAsset(request, assetId, createDefaultAssetApiDependencies());
}
