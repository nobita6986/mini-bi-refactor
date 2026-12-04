import type { Metadata } from "next";
import { Suspense } from "react";
import { headers } from "next/headers";
import { notFound } from "next/navigation";

import { ChristmasLoginShell } from "@/components/auth/christmas-login-shell";
import { LoginGate } from "@/components/auth/login-gate";
import type { LoginMode } from "@/components/auth/login-form";
import { PublicWorkerLogin } from "@/components/worker-portal/public-worker-login";
import { isPublicJobHost, resolvePublicPortalUrl } from "@/lib/portal/host";
import { isPublicWorkerAttendanceEnabled } from "@/lib/worker-attendance/route-deps";
import {
  isWorkerAttendanceEnabled,
  isWorkerPortalEnabled,
} from "@/lib/worker-portal/feature-flags";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Đăng nhập — HRPartner" };

export default async function LoginPage() {
  const host = (await headers()).get("host");
  const workerPortalEnabled = isWorkerPortalEnabled(process.env.WORKER_PORTAL_ENABLED);
  const partnerPortalEnabled = process.env.DIRECT_ENTRY_API_ENABLED === "true";
  const workerAttendanceEnabled =
    workerPortalEnabled &&
    (isWorkerAttendanceEnabled(process.env.WORKER_PORTAL_ATTENDANCE_ENABLED) ||
      isPublicWorkerAttendanceEnabled(host));

  if (isPublicJobHost(host, process.env.PUBLIC_JOBS_PREVIEW_HOST)) {
    if (!workerPortalEnabled && !partnerPortalEnabled) {
      notFound();
    }
    const allowedModes: LoginMode[] = [
      ...(workerPortalEnabled ? (["worker"] as const) : []),
      ...(partnerPortalEnabled ? (["partner"] as const) : []),
    ];
    return (
      <div data-ui-surface="public_jobs" className="flex min-h-full flex-1 flex-col">
        <PublicWorkerLogin
          allowedModes={allowedModes}
          workerPortalEnabled={workerPortalEnabled}
          partnerPortalEnabled={partnerPortalEnabled}
          workerAttendanceEnabled={workerAttendanceEnabled}
        />
      </div>
    );
  }

  const homeHref = resolvePublicPortalUrl("/", { publicPortalHost: false });

  return (
    <div data-ui-surface="bi_login" className="flex min-h-full flex-1 flex-col">
      <ChristmasLoginShell
        portalKind="bi"
        subtitle="Đăng nhập để tiếp tục sử dụng hệ thống điều hành HRPartner."
        backHref={homeHref}
        backLabel="Về trang chủ"
      >
        <Suspense fallback={<p className="xmas-gate-status">Đang tải…</p>}>
          <LoginGate
            allowedModes={["hrp", "partner"]}
            workerPortalEnabled={workerPortalEnabled}
            workerAttendanceEnabled={workerAttendanceEnabled}
          />
        </Suspense>
      </ChristmasLoginShell>
    </div>
  );
}
