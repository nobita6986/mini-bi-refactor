import { handleListActiveHoldings } from "@/lib/assets/asset-api";
import { createDefaultAssetApiDependencies } from "@/lib/assets/asset-route-deps";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  return handleListActiveHoldings(request, createDefaultAssetApiDependencies());
}
