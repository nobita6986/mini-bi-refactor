import type { ReactNode } from "react";
import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";

import { AppShell } from "@/components/app-shell/app-shell";
import { AccessDenied, AccountUnavailable } from "@/components/auth/access-denied";
import { TemporaryUnavailable } from "@/components/auth/temporary-unavailable";
import { isDirectEntryUiEnabled } from "@/lib/direct-entry/ui-model";
import { resolveInternalBiPartnerBlock } from "@/lib/navigation/partner-page-guard";
import {
  resolveActorForRequest,
  resolveCrmAccessForRequest,
  resolveNavActorForAppShell,
} from "@/lib/navigation/resolve-nav-actor";

export const dynamic = "force-dynamic";

export default async function CrmLayout({ children }: { children: ReactNode }) {
  await connection();
  if (process.env.DIRECT_ENTRY_API_ENABLED !== "true") {
    notFound();
  }

  const [navActor, actor] = await Promise.all([
    resolveNavActorForAppShell({
      directEntryEnabled: isDirectEntryUiEnabled(process.env.DIRECT_ENTRY_UI_ENABLED),
      adminNavigationEnabled: true,
    }),
    resolveActorForRequest().catch(() => null),
  ]);

  if (!actor) {
    return (
      <AppShell actor={navActor}>
        <TemporaryUnavailable />
      </AppShell>
    );
  }

  if (!actor.ok) {
    if (actor.reason === "UNAUTHENTICATED") {
      redirect("/login?next=/crm");
    }
    return (
      <AppShell actor={navActor}>
        <AccountUnavailable />
      </AppShell>
    );
  }

  const partnerBlock = resolveInternalBiPartnerBlock(actor);
  if (partnerBlock === "REDIRECT_CHANGE_PASSWORD") {
    redirect("/partner/change-password");
  }
  if (partnerBlock === "ACCESS_DENIED" || actor.actor.worker_account) {
    return (
      <AppShell actor={navActor}>
        <AccessDenied />
      </AppShell>
    );
  }

  const crmAccess = await resolveCrmAccessForRequest();
  if (!crmAccess.canAccess) {
    return (
      <AppShell actor={navActor}>
        <AccessDenied />
      </AppShell>
    );
  }

  return <AppShell actor={navActor}>{children}</AppShell>;
}
