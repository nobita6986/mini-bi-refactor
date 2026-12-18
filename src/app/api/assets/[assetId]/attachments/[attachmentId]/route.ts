import "server-only";

import {
  handleDeleteAssetAttachment,
  handleDownloadAssetAttachment,
} from "@/lib/assets/asset-api";
import { createDefaultAssetApiDependencies } from "@/lib/assets/asset-route-deps";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  context: { params: Promise<{ assetId: string; attachmentId: string }> },
): Promise<Response> {
  const { assetId, attachmentId } = await context.params;
  return handleDownloadAssetAttachment(
    request,
    assetId,
    attachmentId,
    createDefaultAssetApiDependencies(),
  );
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ assetId: string; attachmentId: string }> },
): Promise<Response> {
  const { assetId, attachmentId } = await context.params;
  return handleDeleteAssetAttachment(
    request,
    assetId,
    attachmentId,
    createDefaultAssetApiDependencies(),
  );
}
