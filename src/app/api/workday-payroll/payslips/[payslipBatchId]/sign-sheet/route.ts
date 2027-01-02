import "server-only";

import { getPublicOrgAppearance } from "@/lib/appearance/server-appearance";
import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";
import { handleDownloadPayslipSignSheet } from "@/lib/workday-payroll/payslip-api";
import { createWorkdayPayrollRepository } from "@/lib/workday-payroll/repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function dependencies() {
  return {
    resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
    repository: createWorkdayPayrollRepository(),
    resolveBranding: async () =>
      (await getPublicOrgAppearance().catch(() => null))?.branding ?? null,
  };
}

export async function GET(
  request: Request,
  context: { params: Promise<{ payslipBatchId: string }> },
): Promise<Response> {
  const { payslipBatchId } = await context.params;
  return handleDownloadPayslipSignSheet(request, dependencies(), payslipBatchId);
}
