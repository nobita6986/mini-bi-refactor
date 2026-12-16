import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";
import { ShieldCheck } from "lucide-react";

import { AccessDenied, AccountUnavailable } from "@/components/auth/access-denied";
import { TemporaryUnavailable } from "@/components/auth/temporary-unavailable";
import { StatusBadge } from "@/components/ui/badge";
import { WorkerComplaintsWorkspace } from "@/components/worker-portal/worker-complaints-workspace";
import { WorkerPortalShell } from "@/components/worker-portal/worker-portal-shell";
import { resolveActorForRequest } from "@/lib/navigation/resolve-nav-actor";
import { isPublicJobHost } from "@/lib/portal/host";
import { resolvePortalAccessDeniedProps } from "@/lib/portal/worker-nav";
import { isPublicWorkerAttendanceEnabled } from "@/lib/worker-attendance/route-deps";
import {
  isWorkerAttendanceEnabled,
  isWorkerPortalEnabled,
} from "@/lib/worker-portal/feature-flags";
import { decideWorkerPortalPageAccess } from "@/lib/worker-portal/portal-access";

export const dynamic = "force-dynamic";
export const metadata = {
  title: "Khiếu nại / Phản ánh — Cổng Người lao động",
};

export default async function WorkerComplaintsPage() {
  await connection();
  const host = (await headers()).get("host");
  const publicPortalHost = isPublicJobHost(host, process.env.PUBLIC_JOBS_PREVIEW_HOST);
  const actor = await resolveActorForRequest().catch(() => null);
  const workerPortalEnabled = isWorkerPortalEnabled(
    process.env.WORKER_PORTAL_ENABLED,
  );
  const attendanceEnabled =
    isWorkerAttendanceEnabled(process.env.WORKER_PORTAL_ATTENDANCE_ENABLED) ||
    isPublicWorkerAttendanceEnabled(host);
  const decision = decideWorkerPortalPageAccess({
    workerPortalEnabled,
    actor,
  });

  switch (decision) {
    case "NOT_FOUND":
      notFound();
    case "REDIRECT_LOGIN":
      redirect("/login?next=/worker/complaints");
    case "ACCOUNT_UNAVAILABLE":
      return <AccountUnavailable />;
    case "TEMPORARY_UNAVAILABLE":
      return <TemporaryUnavailable backHref="/worker/profile" backLabel="Về Cổng NLĐ" />;
    case "WORKER_FORBIDDEN":
      return <AccessDenied {...resolvePortalAccessDeniedProps({ publicPortalHost, actor })} />;
    case "ALLOW":
      return (
        <WorkerPortalShell
          title="Khiếu nại / Phản ánh"
          description="Gửi phản ánh về chấm công, lương, môi trường làm việc hoặc quản lý dự án và theo dõi tiến độ xử lý trực tiếp."
          badge={
            <StatusBadge tone="primary">
              <ShieldCheck className="h-3 w-3" aria-hidden />
              <span>Bảo mật theo tuyến xử lý</span>
            </StatusBadge>
          }
          activeTab="complaints"
          attendanceEnabled={attendanceEnabled}
        >
          <WorkerComplaintsWorkspace />
        </WorkerPortalShell>
      );
  }
}
