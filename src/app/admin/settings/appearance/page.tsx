import { redirect } from "next/navigation";

import { AdminSettingsSubnav } from "@/components/admin/admin-settings-subnav";
import { AppearanceSettingsManager } from "@/components/admin/appearance-settings-manager";
import { AccessDenied, AccountUnavailable } from "@/components/auth/access-denied";
import { TemporaryUnavailable } from "@/components/auth/temporary-unavailable";
import { decideEffectiveAccessPageAccess } from "@/lib/admin/effective-access-page-guard";
import { resolveActorForRequest } from "@/lib/navigation/resolve-nav-actor";

export const dynamic = "force-dynamic";

export const metadata = { title: "Giao diện & thương hiệu" };

export default async function AdminAppearanceSettingsPage() {
  const actor = await resolveActorForRequest().catch(() => null);
  switch (decideEffectiveAccessPageAccess({ actor })) {
    case "REDIRECT_LOGIN":
      redirect("/login?next=/admin/settings/appearance");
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
          <AdminSettingsSubnav active="appearance" />
          <AppearanceSettingsManager />
        </>
      );
  }
}
