import "server-only";

import { handleUpdateBranchWarehouse } from "@/lib/branches/branch-api";
import { createDefaultBranchApiDependencies } from "@/lib/branches/branch-route-deps";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PATCH(
  request: Request,
  context: { params: Promise<{ branchId: string; warehouseId: string }> },
): Promise<Response> {
  const { branchId, warehouseId } = await context.params;
  return handleUpdateBranchWarehouse(
    request,
    branchId,
    warehouseId,
    createDefaultBranchApiDependencies(),
  );
}
