import type { Metadata } from "next";
import type { ReactNode } from "react";
import { headers } from "next/headers";
import { connection } from "next/server";

import { AppShell } from "@/components/app-shell/app-shell";
import { OrgBrandingProvider } from "@/lib/appearance/branding-context";
import { resolveBrandingIdentity } from "@/lib/appearance/contract";
import { getPublicOrgAppearance } from "@/lib/appearance/server-appearance";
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
  const [actor, appearance] = await Promise.all([
    resolveNavActorForAppShell({
      directEntryEnabled,
      adminNavigationEnabled: !publicPortalHost,
    }),
    publicPortalHost ? getPublicOrgAppearance().catch(() => null) : Promise.resolve(null),
  ]);
  const shell = (
    <AppShell actor={actor} publicPortalHost={publicPortalHost} surface="partner_portal">
      {children}
    </AppShell>
  );
  if (publicPortalHost) {
    return (
      <OrgBrandingProvider value={resolveBrandingIdentity(appearance?.branding)}>
        {shell}
      </OrgBrandingProvider>
    );
  }
  return shell;
}
