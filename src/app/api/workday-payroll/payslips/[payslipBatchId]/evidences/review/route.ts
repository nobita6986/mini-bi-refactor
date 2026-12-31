import "server-only";

import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";
import { handleReviewPayslipPaymentEvidences } from "@/lib/workday-payroll/payslip-api";
import { createWorkdayPayrollRepository } from "@/lib/workday-payroll/repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function dependencies() {
  return {
    resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
    repository: createWorkdayPayrollRepository(),
  };
}

export async function POST(
  request: Request,
  context: { params: Promise<{ payslipBatchId: string }> },
): Promise<Response> {
  const { payslipBatchId } = await context.params;
  return handleReviewPayslipPaymentEvidences(
    request,
    dependencies(),
    payslipBatchId,
  );
}
