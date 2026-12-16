import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";

import { AccessDenied, AccountUnavailable } from "@/components/auth/access-denied";
import { TemporaryUnavailable } from "@/components/auth/temporary-unavailable";
import { InternalWorkerReferralsWorkspace } from "@/components/worker-referrals/internal-worker-referrals-workspace";
import { decideSessionPageAccess } from "@/lib/auth/session-page-access";
import { resolveInternalBiPartnerBlock } from "@/lib/navigation/partner-page-guard";
import {
  resolveActorForRequest,
  resolveWorkerReferralsAccessForRequest,
} from "@/lib/navigation/resolve-nav-actor";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Giới thiệu NLĐ",
};

export default async function InternalWorkerReferralsPage() {
  await connection();
  if (process.env.DIRECT_ENTRY_API_ENABLED !== "true") {
    notFound();
  }

  const actor = await resolveActorForRequest().catch(() => null);
  const sessionDecision = decideSessionPageAccess(actor);
  if (sessionDecision === "REDIRECT_LOGIN") {
    redirect("/login?next=%2Fworker-referrals");
  }
  if (sessionDecision === "ACCOUNT_UNAVAILABLE") {
    return <AccountUnavailable />;
  }
  if (sessionDecision === "TEMPORARY_UNAVAILABLE" || !actor?.ok) {
    return <TemporaryUnavailable />;
  }

  const partnerBlock = resolveInternalBiPartnerBlock(actor);
  if (partnerBlock === "REDIRECT_CHANGE_PASSWORD") {
    redirect("/partner/change-password");
  }
  if (partnerBlock === "ACCESS_DENIED" || actor.actor.worker_account !== undefined) {
    return <AccessDenied />;
  }

  const access = await resolveWorkerReferralsAccessForRequest().catch(() => null);
  if (!access) {
    return <TemporaryUnavailable />;
  }
  if (!access.canAccess) {
    return <AccessDenied />;
  }

  return <InternalWorkerReferralsWorkspace />;
}
