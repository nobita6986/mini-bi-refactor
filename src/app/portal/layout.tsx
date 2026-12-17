import type { Metadata } from "next";
import { headers } from "next/headers";
import {
  isIndexablePublicJobHost,
  resolveCanonicalPublicJobOrigin,
} from "@/lib/portal/host";
import { OrgBrandingProvider } from "@/lib/appearance/branding-context";
import { resolveBrandingIdentity } from "@/lib/appearance/contract";
import {
  DEFAULT_PORTAL_BRANDING,
  DEFAULT_PORTAL_BRAND_NAME,
  DEFAULT_PORTAL_SUPPORT_HOTLINE,
} from "@/lib/portal/portal-branding-contract";
import { getPublicPortalBranding } from "@/lib/portal/server-portal-branding";
import { getPublicWorkerNavContext } from "@/lib/portal/worker-nav";
import { PortalHeader } from "@/components/portal/portal-header";
import { FloatingContactActions } from "@/components/portal/floating-contact-actions";
import { PortalNoelProvider } from "@/components/portal/portal-noel-provider";
import "./portal.css";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const [host, portalBranding] = await Promise.all([
    headers().then((h) => h.get("host")),
    getPublicPortalBranding().catch(() => DEFAULT_PORTAL_BRANDING),
  ]);
  const origin = resolveCanonicalPublicJobOrigin();
  const indexable = isIndexablePublicJobHost(host);
  return {
    metadataBase: new URL(origin),
    title: portalBranding.appTitle,
    description: "Tìm việc làm tại các khu công nghiệp miền Bắc.",
    icons: { icon: "/favicon.ico" },
    ...(indexable ? {} : { robots: { index: false, follow: false } }),
  };
}

export default async function PortalLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const [workerNav, portalBranding] = await Promise.all([
    getPublicWorkerNavContext(),
    getPublicPortalBranding().catch(() => DEFAULT_PORTAL_BRANDING),
  ]);
  const isCustomBrandName = portalBranding.brandName !== DEFAULT_PORTAL_BRAND_NAME;
  const trimmedHotline = portalBranding.supportHotline.trim();
  const portalBrandingIdentity = resolveBrandingIdentity({
    brandName: portalBranding.brandName,
    companyLegalName: isCustomBrandName ? portalBranding.brandName : undefined,
    supportHotline: trimmedHotline,
  });
  const customSupportHotline =
    trimmedHotline !== DEFAULT_PORTAL_SUPPORT_HOTLINE ? trimmedHotline : undefined;
  return (
    <OrgBrandingProvider value={portalBrandingIdentity}>
      <div data-ui-surface="public_jobs" className="flex min-h-full flex-1 flex-col">
        <PortalNoelProvider>
          <PortalHeader
            loginEnabled={workerNav.loginEnabled}
            workerLoginEnabled={workerNav.workerLoginEnabled}
            attendanceEnabled={workerNav.attendanceEnabled}
            worker={workerNav.worker}
            partner={workerNav.partner}
            portalBranding={portalBranding}
          />
          {children}
          <FloatingContactActions
            brandName={isCustomBrandName ? portalBranding.brandName : undefined}
            supportHotline={customSupportHotline}
          />
        </PortalNoelProvider>
      </div>
    </OrgBrandingProvider>
  );
}
