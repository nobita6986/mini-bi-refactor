import { headers } from "next/headers";
import { isPublicWorkerAttendanceEnabled } from "@/lib/worker-attendance/route-deps";
import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";

import { AccessDenied, AccountUnavailable } from "@/components/auth/access-denied";
import { TemporaryUnavailable } from "@/components/auth/temporary-unavailable";
import { WorkerHistoryView } from "@/components/worker-portal/worker-history-view";
import { resolveActorForRequest } from "@/lib/navigation/resolve-nav-actor";
import {
  isWorkerAttendanceEnabled,
  isWorkerPortalEnabled,
} from "@/lib/worker-portal/feature-flags";
import { decideWorkerPortalPageAccess } from "@/lib/worker-portal/portal-access";

export const dynamic = "force-dynamic";
export const metadata = {
  title: "Lịch sử làm việc — Cổng Người lao động",
};

export default async function WorkerHistoryPage() {
  await connection();
  const actor = await resolveActorForRequest().catch(() => null);
  const workerPortalEnabled = isWorkerPortalEnabled(
    process.env.WORKER_PORTAL_ENABLED,
  );
  const attendanceEnabled = isWorkerAttendanceEnabled(
    process.env.WORKER_PORTAL_ATTENDANCE_ENABLED,
  ) ||
    isPublicWorkerAttendanceEnabled((await headers()).get("host"));
  const decision = decideWorkerPortalPageAccess({
    workerPortalEnabled,
    actor,
  });

  switch (decision) {
    case "NOT_FOUND":
      notFound();
    case "REDIRECT_LOGIN":
      redirect("/login?next=/worker/history");
    case "ACCOUNT_UNAVAILABLE":
      return <AccountUnavailable />;
    case "TEMPORARY_UNAVAILABLE":
      return <TemporaryUnavailable />;
    case "WORKER_FORBIDDEN":
      return <AccessDenied />;
    case "ALLOW":
      return <WorkerHistoryView attendanceEnabled={attendanceEnabled} />;
  }
}
