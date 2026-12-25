import { handleBulkVerifyStocktake } from "@/lib/assets/asset-api";
import { createDefaultAssetApiDependencies } from "@/lib/assets/asset-route-deps";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  return handleBulkVerifyStocktake(request, createDefaultAssetApiDependencies());
}
