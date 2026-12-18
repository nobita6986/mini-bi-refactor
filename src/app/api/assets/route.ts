import "server-only";

import {
  handleCreateAsset,
  handleListAssets,
} from "@/lib/assets/asset-api";
import { createDefaultAssetApiDependencies } from "@/lib/assets/asset-route-deps";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleListAssets(request, createDefaultAssetApiDependencies());
}

export async function POST(request: Request): Promise<Response> {
  return handleCreateAsset(request, createDefaultAssetApiDependencies());
}
