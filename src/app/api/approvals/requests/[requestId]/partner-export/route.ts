import "server-only";

import { getPublicOrgAppearance } from "@/lib/appearance/server-appearance";
import { handleExportWorkdayPartnerXlsx } from "@/lib/approvals/api";
import { createApprovalRepository } from "@/lib/approvals/repository";
import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function dependencies() {
  return {
    resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
    repository: createApprovalRepository(),
    resolveBranding: async () =>
      (await getPublicOrgAppearance().catch(() => null))?.branding ?? null,
  };
}

export async function GET(
  request: Request,
  context: { params: Promise<{ requestId: string }> },
): Promise<Response> {
  const { requestId } = await context.params;
  return handleExportWorkdayPartnerXlsx(request, requestId, dependencies());
}
