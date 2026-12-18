import "server-only";

import { handleGetBranchPeriodPnl } from "@/lib/branch-finance/branch-finance-api";
import { createDefaultBranchFinanceApiDependencies } from "@/lib/branch-finance/branch-finance-route-deps";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  context: { params: Promise<{ branchId: string }> },
): Promise<Response> {
  const { branchId } = await context.params;
  return handleGetBranchPeriodPnl(
    request,
    branchId,
    createDefaultBranchFinanceApiDependencies(),
  );
}
