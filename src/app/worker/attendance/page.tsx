import { WorkerAttendanceView } from "@/components/worker-portal/worker-attendance-view";
import { headers } from "next/headers";
import { isPublicWorkerAttendanceEnabled } from "@/lib/worker-attendance/route-deps";
import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";

import { AccessDenied, AccountUnavailable } from "@/components/auth/access-denied";
import { TemporaryUnavailable } from "@/components/auth/temporary-unavailable";
import { Card, CardHeader } from "@/components/ui/card";
import { WorkerPortalShell } from "@/components/worker-portal/worker-portal-shell";
import { resolveActorForRequest } from "@/lib/navigation/resolve-nav-actor";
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
  const actor = await resolveActorForRequest().catch(() => null);
  const workerPortalEnabled = isWorkerPortalEnabled(
    process.env.WORKER_PORTAL_ENABLED,
  );
  const publicAttendance = isPublicWorkerAttendanceEnabled((await headers()).get("host"));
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
      return <TemporaryUnavailable />;
    case "WORKER_FORBIDDEN":
      return <AccessDenied />;
    case "ALLOW":
      return (
        <WorkerPortalShell
          title="Chấm công"
          description="Theo dõi bảng chấm công cá nhân của người lao động (Đợt 2)."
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
        </WorkerPortalShell>
      );
  }
}
