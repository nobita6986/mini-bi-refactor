import type { Metadata } from "next";
import { Suspense } from "react";
import { headers } from "next/headers";
import { notFound } from "next/navigation";

import { LoginGate } from "@/components/auth/login-gate";
import type { LoginMode } from "@/components/auth/login-form";
import { PublicWorkerLogin } from "@/components/worker-portal/public-worker-login";
import { isPublicJobHost } from "@/lib/portal/host";
import { isPublicWorkerAttendanceEnabled } from "@/lib/worker-attendance/route-deps";
import {
  isWorkerAttendanceEnabled,
  isWorkerPortalEnabled,
} from "@/lib/worker-portal/feature-flags";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Đăng nhập — HR Partner" };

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
      <PublicWorkerLogin
        allowedModes={allowedModes}
        workerPortalEnabled={workerPortalEnabled}
        partnerPortalEnabled={partnerPortalEnabled}
        workerAttendanceEnabled={workerAttendanceEnabled}
      />
    );
  }

  return (
    <main className="flex min-h-full flex-1 items-center justify-center p-4">
      <div className="w-full max-w-md rounded-[12px] border border-border border-t-2 border-t-primary bg-surface p-7 shadow-[var(--shadow-card-hover)]">
        <span className="inline-flex items-center rounded-md bg-[var(--selected-bg)] px-2.5 py-0.5 text-[11px] font-medium uppercase tracking-wider text-primary">
          HR Partner · Hệ thống điều hành
        </span>
        <h1 className="mt-2.5 mb-1 text-2xl font-semibold tracking-tight text-[var(--navy)]">Đăng nhập</h1>
        <p className="mb-6 text-sm text-muted">Đăng nhập để tiếp tục sử dụng hệ thống.</p>
        <Suspense fallback={<p className="text-sm text-muted">Đang tải…</p>}>
          <LoginGate
            allowedModes={["hrp", "partner"]}
            workerPortalEnabled={workerPortalEnabled}
            workerAttendanceEnabled={workerAttendanceEnabled}
          />
        </Suspense>
      </div>
    </main>
  );
}
