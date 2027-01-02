import "server-only";

import { getPublicOrgAppearance } from "@/lib/appearance/server-appearance";
import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";
import { createWorkdayPayrollRepository } from "@/lib/workday-payroll/repository";
import { handleDownloadCanonicalTemplateV2 } from "@/lib/workday-payroll/wave3-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleDownloadCanonicalTemplateV2(request, {
    resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
    repository: createWorkdayPayrollRepository(),
    resolveBranding: async () =>
      (await getPublicOrgAppearance().catch(() => null))?.branding ?? null,
  });
}
