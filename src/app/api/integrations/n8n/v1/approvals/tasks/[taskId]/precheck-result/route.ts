import "server-only";

import { handleN8nPrecheckCallback } from "@/lib/approvals/n8n-outbox";
import { createApprovalRepository } from "@/lib/approvals/repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  context: { params: Promise<{ taskId: string }> },
): Promise<Response> {
  const { taskId } = await context.params;
  return handleN8nPrecheckCallback(request, taskId, {
    repository: createApprovalRepository(),
  });
}
