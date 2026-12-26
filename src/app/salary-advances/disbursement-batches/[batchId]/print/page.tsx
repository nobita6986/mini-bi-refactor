import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";

import {
  AccessDenied,
  AccountUnavailable,
} from "@/components/auth/access-denied";
import { TemporaryUnavailable } from "@/components/auth/temporary-unavailable";
import { SalaryAdvanceDisbursementBatchPrintView } from "@/components/salary-advances/salary-advance-disbursement-batch-print-view";
import { resolveInternalBiPartnerBlock } from "@/lib/navigation/partner-page-guard";
import {
  resolveActorForRequest,
  resolveSalaryAdvanceAccessForRequest,
} from "@/lib/navigation/resolve-nav-actor";
import { decideSalaryAdvancePageAccess } from "@/lib/salary-advance/salary-advance-ui-model";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "In phiếu chi gộp ứng lương NLĐ",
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

export default async function SalaryAdvanceDisbursementBatchPrintPage({
  params,
}: {
  params: Promise<{ batchId: string }>;
}) {
  await connection();
  const { batchId } = await params;
  const safeId = normalizeBatchId(batchId);
  const nextPath = safeId
    ? `/salary-advances/disbursement-batches/${encodeURIComponent(safeId)}/print`
    : "/salary-advances";

  const actor = await resolveActorForRequest().catch(() => null);
  if (process.env.DIRECT_ENTRY_API_ENABLED === "true") {
    const partnerBlock = resolveInternalBiPartnerBlock(actor);
    if (partnerBlock === "REDIRECT_CHANGE_PASSWORD") {
      redirect("/partner/change-password");
    }
    if (partnerBlock === "ACCESS_DENIED") {
      return <AccessDenied />;
    }
  }

  const access =
    actor?.ok && process.env.DIRECT_ENTRY_API_ENABLED === "true"
      ? await resolveSalaryAdvanceAccessForRequest().catch(() => null)
      : null;
  const decision = decideSalaryAdvancePageAccess({
    enabledFlag: process.env.DIRECT_ENTRY_API_ENABLED,
    actor,
    canAccess: access ? access.canAccess : null,
  });

  switch (decision) {
    case "NOT_FOUND":
      notFound();
    case "REDIRECT_LOGIN":
      redirect(`/login?next=${encodeURIComponent(nextPath)}`);
    case "ACCOUNT_UNAVAILABLE":
      return <AccountUnavailable />;
    case "TEMPORARY_UNAVAILABLE":
      return <TemporaryUnavailable />;
    case "ACCESS_DENIED":
      return <AccessDenied />;
    case "ALLOW":
      if (!safeId) {
        notFound();
      }
      return <SalaryAdvanceDisbursementBatchPrintView batchId={safeId} />;
  }
}
