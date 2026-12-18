import "server-only";

import { handleListPersonAssetHoldings } from "@/lib/assets/asset-api";
import { createDefaultAssetApiDependencies } from "@/lib/assets/asset-route-deps";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleListPersonAssetHoldings(request, createDefaultAssetApiDependencies());
}
