import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";
import { Receipt } from "lucide-react";

import { AccessDenied, AccountUnavailable } from "@/components/auth/access-denied";
import { TemporaryUnavailable } from "@/components/auth/temporary-unavailable";
import { Alert } from "@/components/ui/alert";
import { StatusBadge } from "@/components/ui/badge";
import { Card, CardHeader } from "@/components/ui/card";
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
  title: "Bảng lương — Cổng Người lao động",
};

export default async function WorkerPayrollPage() {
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
      redirect("/login?next=/worker/payroll");
    case "ACCOUNT_UNAVAILABLE":
      return <AccountUnavailable />;
    case "TEMPORARY_UNAVAILABLE":
      return <TemporaryUnavailable backHref="/worker/profile" backLabel="Về Cổng NLĐ" />;
    case "WORKER_FORBIDDEN":
      return <AccessDenied {...resolvePortalAccessDeniedProps({ publicPortalHost, actor })} />;
    case "ALLOW":
      return (
        <WorkerPortalShell
          title="Bảng lương"
          description="Tra cứu bảng lương hàng tháng và chi tiết thu nhập theo từng kỳ công."
          badge={<StatusBadge tone="info" dot>Chờ triển khai</StatusBadge>}
          activeTab="payroll"
          attendanceEnabled={attendanceEnabled}
        >
          <Alert tone="info" title="Tính năng đang chờ triển khai">
            <p>
              Bảng lương chi tiết từng kỳ công của bạn đang được chuẩn bị kết nối
              và sẽ hiển thị tại đây khi mở chính thức.
            </p>
          </Alert>
          <Card>
            <CardHeader
              title="Bảng lương cá nhân"
              description="Khu vực giữ chỗ dành riêng cho dữ liệu lương theo kỳ của người lao động."
              action={
                <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-primary/10 text-primary">
                  <Receipt className="h-4 w-4" aria-hidden />
                </span>
              }
            />
            <p className="text-sm text-muted">
              Hiện chưa có dữ liệu bảng lương phát hành trên cổng Người lao động. Vui lòng
              quay lại sau khi tính năng được kích hoạt.
            </p>
          </Card>
        </WorkerPortalShell>
      );
  }
}
