import "server-only";

import { handleN8nWorkdayMatchSuggestionCallback } from "@/lib/approvals/n8n-outbox";
import { createApprovalRepository } from "@/lib/approvals/repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  context: { params: Promise<{ rowId: string }> },
): Promise<Response> {
  const { rowId } = await context.params;
  return handleN8nWorkdayMatchSuggestionCallback(request, rowId, {
    repository: createApprovalRepository(),
  });
}
