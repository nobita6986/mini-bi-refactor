import "server-only";

import { handlePostApprovalsSlaCron } from "@/lib/approvals/n8n-outbox";
import { createApprovalRepository } from "@/lib/approvals/repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  return handlePostApprovalsSlaCron(request, {
    repository: createApprovalRepository(),
  });
}
