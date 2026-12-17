import "server-only";

import {
  handleGetBranchDetail,
  handleUpdateBranch,
} from "@/lib/branches/branch-api";
import { createDefaultBranchApiDependencies } from "@/lib/branches/branch-route-deps";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  context: { params: Promise<{ branchId: string }> },
): Promise<Response> {
  const { branchId } = await context.params;
  return handleGetBranchDetail(request, branchId, createDefaultBranchApiDependencies());
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ branchId: string }> },
): Promise<Response> {
  const { branchId } = await context.params;
  return handleUpdateBranch(request, branchId, createDefaultBranchApiDependencies());
}
