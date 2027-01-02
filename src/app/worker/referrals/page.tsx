import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";

import { AccessDenied, AccountUnavailable } from "@/components/auth/access-denied";
import { TemporaryUnavailable } from "@/components/auth/temporary-unavailable";
import { WorkerPortalShell } from "@/components/worker-portal/worker-portal-shell";
import { WorkerReferralsWorkspace } from "@/components/worker-portal/worker-referrals-workspace";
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
  title: "Giới thiệu bạn bè — Cổng Người lao động",
};

export default async function WorkerReferralsPage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
} = {}) {
  await connection();
  const host = (await headers()).get("host");
  const resolvedSearchParams = searchParams ? await searchParams : undefined;
  const welcomeRaw = resolvedSearchParams?.welcome;
  const welcome =
    welcomeRaw === "1" || (Array.isArray(welcomeRaw) && welcomeRaw[0] === "1");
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
      redirect("/login?next=/worker/referrals");
    case "ACCOUNT_UNAVAILABLE":
      return <AccountUnavailable />;
    case "TEMPORARY_UNAVAILABLE":
      return <TemporaryUnavailable backHref="/worker/profile" backLabel="Về Cổng NLĐ" />;
    case "WORKER_FORBIDDEN":
      return <AccessDenied {...resolvePortalAccessDeniedProps({ publicPortalHost, actor })} />;
    case "ALLOW":
      return (
        <WorkerPortalShell
          title="Giới thiệu bạn bè"
          hideHeader
          activeTab="referrals"
          attendanceEnabled={attendanceEnabled}
        >
          <WorkerReferralsWorkspace welcome={welcome} />
        </WorkerPortalShell>
      );
  }
}
