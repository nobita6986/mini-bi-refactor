import "server-only";

import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";
import { handleGetPartnerFinanceMonthlyReport } from "@/lib/partner/finance-api";
import { createPartnerFinanceRepository } from "@/lib/partner/finance-repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleGetPartnerFinanceMonthlyReport(
    request,
    process.env.DIRECT_ENTRY_API_ENABLED,
    {
      resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
      repository: createPartnerFinanceRepository(),
    },
  );
}
