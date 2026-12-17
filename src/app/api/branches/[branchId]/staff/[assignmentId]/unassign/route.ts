import "server-only";

import { handleUnassignBranchStaff } from "@/lib/branches/branch-api";
import { createDefaultBranchApiDependencies } from "@/lib/branches/branch-route-deps";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  context: { params: Promise<{ branchId: string; assignmentId: string }> },
): Promise<Response> {
  const { branchId, assignmentId } = await context.params;
  return handleUnassignBranchStaff(
    request,
    branchId,
    assignmentId,
    createDefaultBranchApiDependencies(),
  );
}
