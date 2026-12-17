import "server-only";

import {
  handleDeleteBranchAttachment,
  handleDownloadBranchAttachment,
} from "@/lib/branches/branch-api";
import { createDefaultBranchApiDependencies } from "@/lib/branches/branch-route-deps";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  context: { params: Promise<{ branchId: string; attachmentId: string }> },
): Promise<Response> {
  const { branchId, attachmentId } = await context.params;
  return handleDownloadBranchAttachment(
    request,
    branchId,
    attachmentId,
    createDefaultBranchApiDependencies(),
  );
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ branchId: string; attachmentId: string }> },
): Promise<Response> {
  const { branchId, attachmentId } = await context.params;
  return handleDeleteBranchAttachment(
    request,
    branchId,
    attachmentId,
    createDefaultBranchApiDependencies(),
  );
}
