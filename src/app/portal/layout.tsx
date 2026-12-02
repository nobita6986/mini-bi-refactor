import type { Metadata } from "next";
import { headers } from "next/headers";
import {
  isIndexablePublicJobHost,
  resolveCanonicalPublicJobOrigin,
} from "@/lib/portal/host";
import { getPublicWorkerNavContext } from "@/lib/portal/worker-nav";
import { PortalHeader } from "@/components/portal/portal-header";
import { FloatingContactActions } from "@/components/portal/floating-contact-actions";
import "./portal.css";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const host = (await headers()).get("host");
  const origin = resolveCanonicalPublicJobOrigin();
  const indexable = isIndexablePublicJobHost(host);
  return {
    metadataBase: new URL(origin),
    title: "Việc làm miền Bắc",
    description: "Tìm việc làm tại các khu công nghiệp miền Bắc.",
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
    <div className="jobs-portal">
      <PortalHeader
        loginEnabled={workerNav.loginEnabled}
        workerLoginEnabled={workerNav.workerLoginEnabled}
        attendanceEnabled={workerNav.attendanceEnabled}
        worker={workerNav.worker}
        partner={workerNav.partner}
      />
      {children}
      <FloatingContactActions />
    </div>
  );
}
