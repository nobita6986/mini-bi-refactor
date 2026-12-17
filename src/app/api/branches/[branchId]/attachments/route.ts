import "server-only";

import { handleUploadBranchAttachment } from "@/lib/branches/branch-api";
import { createDefaultBranchApiDependencies } from "@/lib/branches/branch-route-deps";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  context: { params: Promise<{ branchId: string }> },
): Promise<Response> {
  const { branchId } = await context.params;
  return handleUploadBranchAttachment(request, branchId, createDefaultBranchApiDependencies());
}
