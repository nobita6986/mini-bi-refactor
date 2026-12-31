import "server-only";

import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";
import {
  handleListPayslipPaymentEvidences,
  handleUploadPayslipPaymentEvidences,
} from "@/lib/workday-payroll/payslip-api";
import { createR2WorkdayPayrollStorage } from "@/lib/workday-payroll/r2-storage";
import { createWorkdayPayrollRepository } from "@/lib/workday-payroll/repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function dependencies() {
  return {
    resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
    repository: createWorkdayPayrollRepository(),
    storage: createR2WorkdayPayrollStorage(),
  };
}

export async function GET(
  request: Request,
  context: { params: Promise<{ payslipBatchId: string }> },
): Promise<Response> {
  const { payslipBatchId } = await context.params;
  return handleListPayslipPaymentEvidences(
    request,
    dependencies(),
    payslipBatchId,
  );
}

export async function POST(
  request: Request,
  context: { params: Promise<{ payslipBatchId: string }> },
): Promise<Response> {
  const { payslipBatchId } = await context.params;
  return handleUploadPayslipPaymentEvidences(
    request,
    dependencies(),
    payslipBatchId,
  );
}
