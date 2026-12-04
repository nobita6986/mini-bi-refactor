import { redirect } from "next/navigation";

import { AdminSettingsSubnav } from "@/components/admin/admin-settings-subnav";
import { PortalBrandingManager } from "@/components/admin/portal-branding-manager";
import { AccessDenied, AccountUnavailable } from "@/components/auth/access-denied";
import { TemporaryUnavailable } from "@/components/auth/temporary-unavailable";
import { decideEffectiveAccessPageAccess } from "@/lib/admin/effective-access-page-guard";
import { resolveActorForRequest } from "@/lib/navigation/resolve-nav-actor";

export const dynamic = "force-dynamic";

export const metadata = { title: "Thương hiệu cổng Việc làm" };

export default async function AdminPortalBrandingSettingsPage() {
  const actor = await resolveActorForRequest().catch(() => null);
  switch (decideEffectiveAccessPageAccess({ actor })) {
    case "REDIRECT_LOGIN":
      redirect("/login?next=/admin/settings/portal-branding");
    case "ACCOUNT_UNAVAILABLE":
      return <AccountUnavailable />;
    case "TEMPORARY_UNAVAILABLE":
      return <TemporaryUnavailable />;
    case "ACCESS_DENIED":
    case "NOT_FOUND":
      return <AccessDenied />;
    case "ALLOW":
      return (
        <>
          <AdminSettingsSubnav active="portal-branding" />
          <PortalBrandingManager />
        </>
      );
  }
}
