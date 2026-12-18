import "server-only";

import { handleSaveBranchPeriodPlan } from "@/lib/branch-finance/branch-finance-api";
import { createDefaultBranchFinanceApiDependencies } from "@/lib/branch-finance/branch-finance-route-deps";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PUT(request: Request): Promise<Response> {
  return handleSaveBranchPeriodPlan(
    request,
    createDefaultBranchFinanceApiDependencies(),
  );
}
