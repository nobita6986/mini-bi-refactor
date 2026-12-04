import type { Metadata } from "next";
import { headers } from "next/headers";
import {
  isIndexablePublicJobHost,
  resolveCanonicalPublicJobOrigin,
} from "@/lib/portal/host";
import { JOB_PORTAL_NAME } from "@/lib/portal/brand";
import { getPublicWorkerNavContext } from "@/lib/portal/worker-nav";
import { PortalHeader } from "@/components/portal/portal-header";
import { FloatingContactActions } from "@/components/portal/floating-contact-actions";
import { PortalNoelProvider } from "@/components/portal/portal-noel-provider";
import "./portal.css";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const host = (await headers()).get("host");
  const origin = resolveCanonicalPublicJobOrigin();
  const indexable = isIndexablePublicJobHost(host);
  return {
    metadataBase: new URL(origin),
    title: JOB_PORTAL_NAME,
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
  const workerNav = await getPublicWorkerNavContext();
  return (
    <div data-ui-surface="public_jobs" className="flex min-h-full flex-1 flex-col">
      <PortalNoelProvider>
        <PortalHeader
          loginEnabled={workerNav.loginEnabled}
          workerLoginEnabled={workerNav.workerLoginEnabled}
          attendanceEnabled={workerNav.attendanceEnabled}
          worker={workerNav.worker}
          partner={workerNav.partner}
        />
        {children}
        <FloatingContactActions />
      </PortalNoelProvider>
    </div>
  );
}
