import "server-only";

import { handleIntakeAssetFromApproval } from "@/lib/assets/asset-api";
import { createDefaultAssetApiDependencies } from "@/lib/assets/asset-route-deps";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  return handleIntakeAssetFromApproval(request, createDefaultAssetApiDependencies());
}
