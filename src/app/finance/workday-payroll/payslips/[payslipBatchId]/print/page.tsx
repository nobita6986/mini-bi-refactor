import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";

import {
  AccessDenied,
  AccountUnavailable,
} from "@/components/auth/access-denied";
import { TemporaryUnavailable } from "@/components/auth/temporary-unavailable";
import { WorkdayPayrollSignSheetPrintView } from "@/components/workday-payroll/workday-payroll-sign-sheet-print-view";
import { getPublicOrgAppearance } from "@/lib/appearance/server-appearance";
import { decideSessionPageAccess } from "@/lib/auth/session-page-access";
import { resolveInternalBiPartnerBlock } from "@/lib/navigation/partner-page-guard";
import { resolveActorForRequest } from "@/lib/navigation/resolve-nav-actor";
import { createWorkdayPayrollRepository } from "@/lib/workday-payroll/repository";
import { buildPayoutSignSheetInputFromBatchDetail } from "@/lib/workday-payroll/weekly-payout-sheet-xlsx";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "In giấy ký nhận lương",
};

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function normalizeBatchId(raw: string): string | null {
  try {
    const decoded = decodeURIComponent(raw).trim();
    return UUID_REGEX.test(decoded) ? decoded.toLowerCase() : null;
  } catch {
    return null;
  }
}

export default async function WorkdayPayrollPayslipPrintPage({
  params,
}: {
  params: Promise<{ payslipBatchId: string }>;
}) {
  await connection();

  const [{ payslipBatchId }, actor] = await Promise.all([
    params,
    resolveActorForRequest().catch(() => null),
  ]);

  const safeBatchId = normalizeBatchId(payslipBatchId);
  const nextPath = safeBatchId
    ? `/finance/workday-payroll/payslips/${encodeURIComponent(safeBatchId)}/print`
    : "/finance/workday-payroll";

  switch (decideSessionPageAccess(actor)) {
    case "REDIRECT_LOGIN":
      redirect(`/login?next=${encodeURIComponent(nextPath)}`);
    case "ACCOUNT_UNAVAILABLE":
      return <AccountUnavailable />;
    case "TEMPORARY_UNAVAILABLE":
      return <TemporaryUnavailable />;
    case "ALLOW":
      break;
  }

  const partnerBlock = resolveInternalBiPartnerBlock(actor);
  if (partnerBlock === "REDIRECT_CHANGE_PASSWORD") {
    redirect("/partner/change-password");
  }
  if (
    partnerBlock === "ACCESS_DENIED" ||
    !actor?.ok ||
    actor.actor.partner_account !== undefined ||
    actor.actor.worker_account !== undefined
  ) {
    return <AccessDenied />;
  }

  if (!safeBatchId) {
    notFound();
  }

  const repo = createWorkdayPayrollRepository();
  if (!repo.getPayslipBatch) {
    return <TemporaryUnavailable />;
  }

  const [batchOutcome, appearance] = await Promise.all([
    repo
      .getPayslipBatch({
        auth_subject: actor.actor.auth_subject,
        app_user_id: actor.actor.app_user_id,
        payslip_batch_id: safeBatchId,
      })
      .catch(() => null),
    getPublicOrgAppearance().catch(() => null),
  ]);

  if (!batchOutcome) {
    return <TemporaryUnavailable />;
  }

  if (!batchOutcome.ok) {
    if (batchOutcome.code === "WORKDAY_PAYSLIP_BATCH_NOT_FOUND") {
      notFound();
    }
    if (batchOutcome.code === "WORKDAY_FORBIDDEN") {
      return <AccessDenied />;
    }
    return <TemporaryUnavailable />;
  }

  const sheetInput = buildPayoutSignSheetInputFromBatchDetail(batchOutcome.data);

  return (
    <WorkdayPayrollSignSheetPrintView
      data={sheetInput}
      branding={appearance?.branding ?? null}
      logoUrl={appearance?.branding.logoUrl ?? null}
    />
  );
}
