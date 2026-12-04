import { headers } from "next/headers";
import { isPublicWorkerAttendanceEnabled } from "@/lib/worker-attendance/route-deps";
import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";

import { AccessDenied, AccountUnavailable } from "@/components/auth/access-denied";
import { TemporaryUnavailable } from "@/components/auth/temporary-unavailable";
import { WorkerAccountView } from "@/components/worker-portal/worker-account-view";
import type { WorkerActorContext } from "@/lib/auth/direct-entry-v2";
import { resolveActorForRequest } from "@/lib/navigation/resolve-nav-actor";
import { isPublicJobHost } from "@/lib/portal/host";
import { resolvePortalAccessDeniedProps } from "@/lib/portal/worker-nav";
import {
  isWorkerAttendanceEnabled,
  isWorkerPortalEnabled,
} from "@/lib/worker-portal/feature-flags";
import { decideWorkerPortalPageAccess } from "@/lib/worker-portal/portal-access";

export const dynamic = "force-dynamic";
export const metadata = {
  title: "Tài khoản — Cổng Người lao động",
};

export default async function WorkerAccountPage() {
  await connection();
  const host = (await headers()).get("host");
  const publicPortalHost = isPublicJobHost(host, process.env.PUBLIC_JOBS_PREVIEW_HOST);
  const actor = await resolveActorForRequest().catch(() => null);
  const workerPortalEnabled = isWorkerPortalEnabled(
    process.env.WORKER_PORTAL_ENABLED,
  );
  const attendanceEnabled = isWorkerAttendanceEnabled(
    process.env.WORKER_PORTAL_ATTENDANCE_ENABLED,
  ) ||
    isPublicWorkerAttendanceEnabled(host);
  const decision = decideWorkerPortalPageAccess({
    workerPortalEnabled,
    actor,
  });

  switch (decision) {
    case "NOT_FOUND":
      notFound();
    case "REDIRECT_LOGIN":
      redirect("/login?next=/worker/account");
    case "ACCOUNT_UNAVAILABLE":
      return <AccountUnavailable />;
    case "TEMPORARY_UNAVAILABLE":
      return <TemporaryUnavailable backHref="/worker/profile" backLabel="Về Cổng NLĐ" />;
    case "WORKER_FORBIDDEN":
      return <AccessDenied {...resolvePortalAccessDeniedProps({ publicPortalHost, actor })} />;
    case "ALLOW": {
      const rawWorkerAccount = actor?.ok
        ? ((
            actor.actor as {
              worker_account?: Partial<WorkerActorContext> | null;
            }
          ).worker_account ?? null)
        : null;
      const accountContext: Partial<WorkerActorContext> | null = rawWorkerAccount
        ? {
            ...(rawWorkerAccount.account_state !== undefined
              ? { account_state: rawWorkerAccount.account_state }
              : {}),
            ...(rawWorkerAccount.cccd_masked !== undefined
              ? { cccd_masked: rawWorkerAccount.cccd_masked }
              : {}),
          }
        : null;
      return (
        <WorkerAccountView
          attendanceEnabled={attendanceEnabled}
          accountContext={accountContext}
        />
      );
    }
  }
}
