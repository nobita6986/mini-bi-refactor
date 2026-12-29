import "server-only";

import { getPublicOrgAppearance } from "@/lib/appearance/server-appearance";
import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";
import { handleExportAccountingKpi } from "@/lib/accounting-kpi/api";
import { createAccountingKpiRepository } from "@/lib/accounting-kpi/repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function dependencies() {
  return {
    resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
    repository: createAccountingKpiRepository(),
    resolveBranding: async () =>
      (await getPublicOrgAppearance().catch(() => null))?.branding ?? null,
  };
}

export async function GET(request: Request): Promise<Response> {
  return handleExportAccountingKpi(request, dependencies());
}
