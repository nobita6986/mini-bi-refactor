import { redirect } from "next/navigation";
import { connection } from "next/server";

import { AccessDenied, AccountUnavailable } from "@/components/auth/access-denied";
import { TemporaryUnavailable } from "@/components/auth/temporary-unavailable";
import { decideSessionPageAccess } from "@/lib/auth/session-page-access";
import {
  resolveActorForRequest,
  resolveCrmAccessForRequest,
} from "@/lib/navigation/resolve-nav-actor";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "CRM Hôm nay",
};

export default async function CrmTodayPage() {
  await connection();
  const actor = await resolveActorForRequest().catch(() => null);

  switch (decideSessionPageAccess(actor)) {
    case "REDIRECT_LOGIN":
      redirect("/login?next=%2F%3Ffocus%3Dcrm");
    case "ACCOUNT_UNAVAILABLE":
      return <AccountUnavailable />;
    case "TEMPORARY_UNAVAILABLE":
      return <TemporaryUnavailable />;
    case "ALLOW":
      break;
  }

  if (!actor?.ok) {
    return <TemporaryUnavailable />;
  }
  if (actor.actor.partner_account) {
    redirect("/partner");
  }
  if (actor.actor.worker_account) {
    return <AccessDenied />;
  }

  const access = await resolveCrmAccessForRequest();
  if (access.canOperateLeads) {
    redirect("/?focus=crm");
  }
  if (access.canResolveDisputes) {
    redirect("/crm/management?tab=reconcile");
  }
  if (access.canViewBodAnalytics) {
    redirect("/crm/management?tab=analytics");
  }
  return <AccessDenied />;
}
