import { Suspense } from "react";
import { redirect } from "next/navigation";
import { connection } from "next/server";

import { AccessDenied, AccountUnavailable } from "@/components/auth/access-denied";
import { TemporaryUnavailable } from "@/components/auth/temporary-unavailable";
import { BranchFinanceOverviewWorkspace } from "@/components/branch-finance/branch-finance-overview-workspace";
import { isValidPeriodMonth } from "@/components/branch-finance/branch-finance-ui-model";
import { decideSessionPageAccess } from "@/lib/auth/session-page-access";
import { resolveInternalBiPartnerBlock } from "@/lib/navigation/partner-page-guard";
import {
  branchFinanceNavPredicate,
  type NavActorProjection,
} from "@/lib/navigation/registry-capability";
import {
  resolveActorForRequest,
  resolveApprovalConfigAccessForRequest,
} from "@/lib/navigation/resolve-nav-actor";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Tài chính Chi nhánh & Trụ sở chính (HO)",
};

type SearchParams = Record<string, string | string[] | undefined>;

export default async function BranchFinanceOverviewPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  await connection();

  const [params, actor] = await Promise.all([
    searchParams,
    resolveActorForRequest().catch(() => null),
  ]);

  const rawPeriod = Array.isArray(params?.period_month)
    ? params.period_month[0]
    : params?.period_month;
  const requestedPeriod = isValidPeriodMonth(rawPeriod) ? rawPeriod.trim() : null;

  switch (decideSessionPageAccess(actor)) {
    case "REDIRECT_LOGIN": {
      const nextPath = requestedPeriod
        ? `/finance/branches?period_month=${encodeURIComponent(requestedPeriod)}`
        : "/finance/branches";
      redirect(`/login?next=${encodeURIComponent(nextPath)}`);
    }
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

  const baseProjection: NavActorProjection = {
    capabilities: actor.actor.capabilities,
    scopes: actor.actor.scopes.map((s) => ({ kind: s.kind })),
    ...(actor.actor.effective_grants !== undefined
      ? { effective_grants: actor.actor.effective_grants }
      : {}),
  };

  let authorized = branchFinanceNavPredicate(baseProjection);
  if (!authorized) {
    const approvalAccess = await resolveApprovalConfigAccessForRequest();
    authorized = approvalAccess.canViewBranchFinance === true;
  }

  if (!authorized) {
    return <AccessDenied />;
  }

  return (
    <Suspense fallback={null}>
      <BranchFinanceOverviewWorkspace initialPeriodMonth={requestedPeriod} />
    </Suspense>
  );
}
