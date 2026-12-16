import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";
import { Lock } from "lucide-react";

import { AccessDenied, AccountUnavailable } from "@/components/auth/access-denied";
import { TemporaryUnavailable } from "@/components/auth/temporary-unavailable";
import { StatusBadge } from "@/components/ui/badge";
import { Card, CardHeader } from "@/components/ui/card";
import { WorkerAttendanceView } from "@/components/worker-portal/worker-attendance-view";
import { WorkerDisputesPanel } from "@/components/worker-portal/worker-disputes-panel";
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
  title: "Chấm công — Cổng Người lao động",
};

export default async function WorkerAttendancePage() {
  await connection();
  const host = (await headers()).get("host");
  const publicPortalHost = isPublicJobHost(host, process.env.PUBLIC_JOBS_PREVIEW_HOST);
  const actor = await resolveActorForRequest().catch(() => null);
  const workerPortalEnabled = isWorkerPortalEnabled(
    process.env.WORKER_PORTAL_ENABLED,
  );
  const publicAttendance = isPublicWorkerAttendanceEnabled(host);
  const workerAttendanceEnabled = isWorkerAttendanceEnabled(
    process.env.WORKER_PORTAL_ATTENDANCE_ENABLED,
  ) || publicAttendance;
  const decision = decideWorkerPortalPageAccess({
    workerPortalEnabled,
    actor,
    requireAttendanceWave2: true,
    workerAttendanceEnabled,
  });

  switch (decision) {
    case "NOT_FOUND":
      notFound();
    case "REDIRECT_LOGIN":
      redirect("/login?next=/worker/attendance");
    case "ACCOUNT_UNAVAILABLE":
      return <AccountUnavailable />;
    case "TEMPORARY_UNAVAILABLE":
      return <TemporaryUnavailable backHref="/worker/profile" backLabel="Về Cổng NLĐ" />;
    case "WORKER_FORBIDDEN":
      return <AccessDenied {...resolvePortalAccessDeniedProps({ publicPortalHost, actor })} />;
    case "ALLOW":
      return (
        <WorkerPortalShell
          title="Chấm công"
          description="Tra cứu toàn bộ lịch sử các lượt chấm công của bạn xuyên suốt các dự án, kể cả khi đã chuyển dự án."
          badge={
            <StatusBadge tone="neutral">
              <Lock className="h-3 w-3" aria-hidden />
              <span>Chỉ đọc</span>
            </StatusBadge>
          }
          activeTab="attendance"
          attendanceEnabled={workerAttendanceEnabled}
        >
          {publicAttendance ? <WorkerAttendanceView /> : (
            <Card>
              <CardHeader
                title="Phân hệ Chấm công (Đợt 2)"
                description="Tính năng chấm công cá nhân đã sẵn sàng mở rộng ở Đợt 2."
              />
              <p className="text-sm text-muted">
                Dữ liệu chấm công chi tiết sẽ được hiển thị tại đây khi phân hệ Đợt 2
                hoàn tất đồng bộ.
              </p>
            </Card>
          )}
          <div className="mt-4">
            <WorkerDisputesPanel mode="attendance" />
          </div>
        </WorkerPortalShell>
      );
  }
}
