import { redirect } from "next/navigation";

import { AccessDenied, AccountUnavailable } from "@/components/auth/access-denied";
import { TemporaryUnavailable } from "@/components/auth/temporary-unavailable";
import { decideSessionPageAccess } from "@/lib/auth/session-page-access";
import { resolveInternalBiPartnerBlock } from "@/lib/navigation/partner-page-guard";
import { resolveActorForRequest } from "@/lib/navigation/resolve-nav-actor";

/**
 * Legacy `/direct-entry/projects` route now redirects authenticated internal BI
 * accounts to Project Hub 360 (`/projects`). Partner and worker accounts are denied.
 */
export const dynamic = "force-dynamic";

export const metadata = { title: "Quản lý dự án" };

export default async function ProjectOperationsPage() {
  const actor = await resolveActorForRequest().catch(() => null);

  switch (decideSessionPageAccess(actor)) {
    case "REDIRECT_LOGIN":
      redirect("/login?next=/direct-entry/projects");
    case "ACCOUNT_UNAVAILABLE":
      return <AccountUnavailable />;
    case "TEMPORARY_UNAVAILABLE":
      return <TemporaryUnavailable />;
    case "ALLOW":
      if (resolveInternalBiPartnerBlock(actor) !== null) {
        return <AccessDenied />;
      }
      redirect("/projects");
  }
}
