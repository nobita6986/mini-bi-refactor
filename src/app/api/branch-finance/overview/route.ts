import "server-only";

import { handleGetBranchFinanceOverview } from "@/lib/branch-finance/branch-finance-api";
import { createDefaultBranchFinanceApiDependencies } from "@/lib/branch-finance/branch-finance-route-deps";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleGetBranchFinanceOverview(
    request,
    createDefaultBranchFinanceApiDependencies(),
  );
}
