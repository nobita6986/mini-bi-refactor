import "server-only";

import { handleCreateBranchFinanceEntry } from "@/lib/branch-finance/branch-finance-api";
import { createDefaultBranchFinanceApiDependencies } from "@/lib/branch-finance/branch-finance-route-deps";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  return handleCreateBranchFinanceEntry(
    request,
    createDefaultBranchFinanceApiDependencies(),
  );
}
