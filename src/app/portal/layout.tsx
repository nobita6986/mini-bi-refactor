import type { Metadata } from "next";
import { PUBLIC_JOB_ORIGIN } from "@/lib/portal/host";
import { getPublicWorkerNavContext } from "@/lib/portal/worker-nav";
import { PortalHeader } from "@/components/portal/portal-header";
import { FloatingContactActions } from "@/components/portal/floating-contact-actions";
import "./portal.css";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  metadataBase: new URL(PUBLIC_JOB_ORIGIN),
  title: "Việc làm miền Bắc",
  description: "Tìm việc làm tại các khu công nghiệp miền Bắc.",
};
export default async function PortalLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const workerNav = await getPublicWorkerNavContext();
  return (
    <div className="jobs-portal">
      <PortalHeader
        workerLoginEnabled={workerNav.workerLoginEnabled}
        attendanceEnabled={workerNav.attendanceEnabled}
        worker={workerNav.worker}
      />
      {children}
      <FloatingContactActions />
    </div>
  );
}
