import type { Metadata } from "next";
import type { ReactNode } from "react";
import { headers } from "next/headers";
import { connection } from "next/server";

import { AppShell } from "@/components/app-shell/app-shell";
import { isDirectEntryUiEnabled } from "@/lib/direct-entry/ui-model";
import { resolveNavActorForAppShell } from "@/lib/navigation/resolve-nav-actor";
import { isPublicJobHost } from "@/lib/portal/host";

export const metadata: Metadata = {
  icons: { icon: "/favicon.ico" },
};

export default async function PartnerLayout({ children }: { children: ReactNode }) {
  await connection();
  const publicPortalHost = isPublicJobHost(
    (await headers()).get("host"),
    process.env.PUBLIC_JOBS_PREVIEW_HOST,
  );
  const directEntryEnabled = isDirectEntryUiEnabled(process.env.DIRECT_ENTRY_UI_ENABLED);
  const actor = await resolveNavActorForAppShell({
    directEntryEnabled,
    adminNavigationEnabled: !publicPortalHost,
  });
  return (
    <AppShell actor={actor} publicPortalHost={publicPortalHost} surface="partner_portal">
      {children}
    </AppShell>
  );
}
