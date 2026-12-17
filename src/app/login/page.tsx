import type { Metadata } from "next";
import { Suspense } from "react";
import { headers } from "next/headers";
import { notFound } from "next/navigation";

import { ChristmasLoginShell } from "@/components/auth/christmas-login-shell";
import { LoginGate } from "@/components/auth/login-gate";
import type { LoginMode } from "@/components/auth/login-form";
import { PublicWorkerLogin } from "@/components/worker-portal/public-worker-login";
import { OrgBrandingProvider } from "@/lib/appearance/branding-context";
import {
  DEFAULT_BI_APP_TITLE,
  DEFAULT_BI_BRAND_NAME,
  DEFAULT_BI_LOGO_SRC,
  resolveBrandingIdentity,
} from "@/lib/appearance/contract";
import { getPublicOrgAppearance } from "@/lib/appearance/server-appearance";
import { getServerMaintenanceState } from "@/lib/maintenance/server-maintenance";
import { isPublicJobHost, resolvePublicPortalUrl } from "@/lib/portal/host";
import {
  DEFAULT_PORTAL_BRANDING,
  buildPortalLoginTitle,
  resolvePortalLoginDocumentTitle,
} from "@/lib/portal/portal-branding-contract";
import { getPublicPortalBranding } from "@/lib/portal/server-portal-branding";
import { isPublicWorkerAttendanceEnabled } from "@/lib/worker-attendance/route-deps";
import {
  isWorkerAttendanceEnabled,
  isWorkerPortalEnabled,
} from "@/lib/worker-portal/feature-flags";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  let host: string | null = null;
  try {
    host = (await headers()).get("host");
  } catch {
    return { title: { absolute: buildPortalLoginTitle(DEFAULT_BI_BRAND_NAME) } };
  }
  if (isPublicJobHost(host, process.env.PUBLIC_JOBS_PREVIEW_HOST)) {
    const portalBranding = await getPublicPortalBranding().catch(
      () => DEFAULT_PORTAL_BRANDING,
    );
    return {
      title: { absolute: resolvePortalLoginDocumentTitle(portalBranding) },
    };
  }
  const appearance = await getPublicOrgAppearance().catch(() => null);
  const appTitle = appearance?.branding.appTitle ?? DEFAULT_BI_APP_TITLE;
  return { title: { absolute: buildPortalLoginTitle(appTitle) } };
}

export default async function LoginPage() {
  const host = (await headers()).get("host");
  const workerPortalEnabled = isWorkerPortalEnabled(process.env.WORKER_PORTAL_ENABLED);
  const partnerPortalEnabled = process.env.DIRECT_ENTRY_API_ENABLED === "true";
  const workerAttendanceEnabled =
    workerPortalEnabled &&
    (isWorkerAttendanceEnabled(process.env.WORKER_PORTAL_ATTENDANCE_ENABLED) ||
      isPublicWorkerAttendanceEnabled(host));

  if (isPublicJobHost(host, process.env.PUBLIC_JOBS_PREVIEW_HOST)) {
    if (!workerPortalEnabled && !partnerPortalEnabled) {
      notFound();
    }
    const allowedModes: LoginMode[] = [
      ...(workerPortalEnabled ? (["worker"] as const) : []),
      ...(partnerPortalEnabled ? (["partner"] as const) : []),
    ];
    const portalBranding = await getPublicPortalBranding().catch(
      () => DEFAULT_PORTAL_BRANDING,
    );
    const portalBrandingIdentity = resolveBrandingIdentity({
      brandName: portalBranding.brandName,
      companyLegalName: portalBranding.isDefault
        ? undefined
        : portalBranding.brandName,
      supportHotline: portalBranding.supportHotline,
    });
    return (
      <OrgBrandingProvider value={portalBrandingIdentity}>
        <div data-ui-surface="public_jobs" className="flex min-h-full flex-1 flex-col">
          <PublicWorkerLogin
            allowedModes={allowedModes}
            workerPortalEnabled={workerPortalEnabled}
            partnerPortalEnabled={partnerPortalEnabled}
            workerAttendanceEnabled={workerAttendanceEnabled}
            brandName={portalBranding.brandName}
            logoSrc={portalBranding.logoUrl}
            supportHotline={portalBranding.supportHotline}
          />
        </div>
      </OrgBrandingProvider>
    );
  }

  const homeHref = resolvePublicPortalUrl("/", { publicPortalHost: false });
  const [appearance, maintenance] = await Promise.all([
    getPublicOrgAppearance().catch(() => null),
    getServerMaintenanceState().catch(() => null),
  ]);
  const branding = resolveBrandingIdentity(appearance?.branding);
  const biMaintenanceActive = maintenance?.biEnabled === true;
  const biMaintenanceMessage = biMaintenanceActive
    ? maintenance.biMessage
    : null;

  return (
    <div data-ui-surface="bi_login" className="flex min-h-full flex-1 flex-col">
      <ChristmasLoginShell
        portalKind="bi"
        subtitle={`Đăng nhập để tiếp tục sử dụng hệ thống điều hành ${branding.brandName}.`}
        backHref={homeHref}
        backLabel="Về trang chủ"
        brandName={branding.brandName}
        companyLegalName={branding.companyLegalName}
        supportHotline={appearance?.branding.supportHotline}
        logoSrc={appearance?.branding.logoUrl}
        fallbackLogoSrc={DEFAULT_BI_LOGO_SRC}
      >
        <Suspense fallback={<p className="xmas-gate-status">Đang tải…</p>}>
          <LoginGate
            allowedModes={["hrp"]}
            workerPortalEnabled={workerPortalEnabled}
            workerAttendanceEnabled={workerAttendanceEnabled}
            biMaintenanceActive={biMaintenanceActive}
            biMaintenanceMessage={biMaintenanceMessage}
          />
        </Suspense>
      </ChristmasLoginShell>
    </div>
  );
}
