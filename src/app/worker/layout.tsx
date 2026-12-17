import type { Metadata } from "next";
import type { ReactNode } from "react";
import { connection } from "next/server";
import { headers } from "next/headers";

import { AppShell } from "@/components/app-shell/app-shell";
import { OrgBrandingProvider } from "@/lib/appearance/branding-context";
import { resolveBrandingIdentity } from "@/lib/appearance/contract";
import { getPublicOrgAppearance } from "@/lib/appearance/server-appearance";
import { isDirectEntryUiEnabled } from "@/lib/direct-entry/ui-model";
import { resolveNavActorForAppShell } from "@/lib/navigation/resolve-nav-actor";
import { isPublicJobHost } from "@/lib/portal/host";
import { getPublicWorkerNavContext } from "@/lib/portal/worker-nav";
import { PublicWorkerNav } from "@/components/worker-portal/public-worker-nav";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  icons: { icon: "/favicon.ico" },
};

export default async function WorkerLayout({ children }: { children: ReactNode }) {
  await connection();
  const host = (await headers()).get("host");
  if (isPublicJobHost(host, process.env.PUBLIC_JOBS_PREVIEW_HOST)) {
    const [workerNav, appearance] = await Promise.all([
      getPublicWorkerNavContext({ host }),
      getPublicOrgAppearance().catch(() => null),
    ]);
    const branding = resolveBrandingIdentity(appearance?.branding);
    return (
      <div data-ui-surface="worker_portal" className="flex min-h-full flex-1 flex-col">
        <OrgBrandingProvider value={branding}>
          <PublicWorkerNav
            worker={workerNav.worker}
            partner={workerNav.partner}
            loginEnabled={workerNav.loginEnabled}
            attendanceEnabled={workerNav.attendanceEnabled}
          />
          {children}
        </OrgBrandingProvider>
      </div>
    );
  }
  const directEntryEnabled = isDirectEntryUiEnabled(
    process.env.DIRECT_ENTRY_UI_ENABLED,
  );
  const actor = await resolveNavActorForAppShell({
    directEntryEnabled,
    adminNavigationEnabled: true,
  });
  return (
    <AppShell actor={actor} surface="worker_portal">
      {children}
    </AppShell>
  );
}
