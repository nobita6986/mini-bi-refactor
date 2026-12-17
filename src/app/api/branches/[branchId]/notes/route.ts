import "server-only";

import { handleUpdateBranchNotes } from "@/lib/branches/branch-api";
import { createDefaultBranchApiDependencies } from "@/lib/branches/branch-route-deps";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PATCH(
  request: Request,
  context: { params: Promise<{ branchId: string }> },
): Promise<Response> {
  const { branchId } = await context.params;
  return handleUpdateBranchNotes(request, branchId, createDefaultBranchApiDependencies());
}
