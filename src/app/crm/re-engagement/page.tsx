import { notFound, redirect } from "next/navigation";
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
  title: "Quản lý CRM | CRM",
};

export default async function CrmReEngagementPage() {
  await connection();
  if (process.env.DIRECT_ENTRY_API_ENABLED !== "true") notFound();
  const actor = await resolveActorForRequest().catch(() => null);
  switch (decideSessionPageAccess(actor)) {
    case "REDIRECT_LOGIN":
      redirect("/login?next=/crm/re-engagement");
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
  const crmAccess = await resolveCrmAccessForRequest();
  redirect(
    crmAccess?.canManageCrm
      ? "/crm/management?tab=queue"
      : crmAccess?.canOperateLeads
        ? "/crm/leads"
        : crmAccess?.canResolveDisputes
          ? "/crm/management?tab=reconcile"
          : crmAccess?.canViewBodAnalytics
            ? "/crm/management?tab=analytics"
            : "/dashboard",
  );
}
