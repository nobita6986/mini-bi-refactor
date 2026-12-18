import "server-only";

import { handleVoidBranchFinanceEntry } from "@/lib/branch-finance/branch-finance-api";
import { createDefaultBranchFinanceApiDependencies } from "@/lib/branch-finance/branch-finance-route-deps";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  context: { params: Promise<{ entryId: string }> },
): Promise<Response> {
  const { entryId } = await context.params;
  return handleVoidBranchFinanceEntry(
    request,
    entryId,
    createDefaultBranchFinanceApiDependencies(),
  );
}
