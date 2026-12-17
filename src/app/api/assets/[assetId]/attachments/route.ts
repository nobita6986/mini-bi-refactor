import "server-only";

import {
  handleListAssetAttachments,
  handleUploadAssetAttachment,
} from "@/lib/assets/asset-api";
import { createDefaultAssetApiDependencies } from "@/lib/assets/asset-route-deps";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  context: { params: Promise<{ assetId: string }> },
): Promise<Response> {
  const { assetId } = await context.params;
  return handleListAssetAttachments(request, assetId, createDefaultAssetApiDependencies());
}

export async function POST(
  request: Request,
  context: { params: Promise<{ assetId: string }> },
): Promise<Response> {
  const { assetId } = await context.params;
  return handleUploadAssetAttachment(request, assetId, createDefaultAssetApiDependencies());
}
