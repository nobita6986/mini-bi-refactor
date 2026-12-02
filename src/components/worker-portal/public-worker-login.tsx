import { Suspense } from "react";
import Image from "next/image";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";

import { LoginGate } from "@/components/auth/login-gate";
import type { LoginMode } from "@/components/auth/login-form";
import { JOB_PORTAL_NAME } from "@/lib/portal/brand";
import { isWorkerPortalEnabled } from "@/lib/worker-portal/feature-flags";

export function PublicWorkerLogin({
  allowedModes,
  workerPortalEnabled,
  partnerPortalEnabled,
  workerAttendanceEnabled = false,
}: {
  allowedModes?: ReadonlyArray<LoginMode>;
  workerPortalEnabled?: boolean;
  partnerPortalEnabled?: boolean;
  workerAttendanceEnabled?: boolean;
} = {}) {
  const resolvedWorkerEnabled =
    workerPortalEnabled ?? isWorkerPortalEnabled(process.env.WORKER_PORTAL_ENABLED);
  const resolvedPartnerEnabled =
    partnerPortalEnabled ?? process.env.DIRECT_ENTRY_API_ENABLED === "true";

  if (!resolvedWorkerEnabled && !resolvedPartnerEnabled) notFound();

  const modes: readonly LoginMode[] =
    allowedModes && allowedModes.length > 0
      ? allowedModes
      : [
          ...(resolvedWorkerEnabled ? (["worker"] as const) : []),
          ...(resolvedPartnerEnabled ? (["partner"] as const) : []),
        ];

  const subtitle =
    resolvedWorkerEnabled && resolvedPartnerEnabled
      ? "Đăng nhập tài khoản Người lao động (12 số CCCD) hoặc Đối tác Vendor/CTV."
      : resolvedWorkerEnabled
        ? "Đăng nhập bằng 12 số CCCD để xem hồ sơ, lịch sử làm việc và chấm công."
        : "Đăng nhập bằng Mã Vendor/CTV để truy cập cổng đối tác.";

  return (
    <main className="flex min-h-full flex-1 flex-col items-center justify-center p-4">
      <div className="w-full max-w-md rounded-[12px] border border-border border-t-2 border-t-primary bg-surface p-7 shadow-[var(--shadow-card-hover)]">
        <div className="flex items-center gap-2.5">
          <Image
            unoptimized
            src="/brand/hrpartner-logo.png"
            alt="HR Partner"
            width={2166}
            height={1706}
            className="h-9 w-auto"
          />
          <span className="inline-flex items-center rounded-md bg-[var(--selected-bg)] px-2.5 py-0.5 text-[11px] font-medium uppercase tracking-wider text-primary">
            {JOB_PORTAL_NAME}
          </span>
        </div>
        <h1 className="mt-3 mb-1 text-2xl font-semibold tracking-tight text-[var(--navy)]">
          Đăng nhập
        </h1>
        <p className="mb-6 text-sm text-muted">{subtitle}</p>
        <Suspense fallback={<p className="text-sm text-muted">Đang tải…</p>}>
          <LoginGate
            allowedModes={modes}
            workerPortalEnabled={resolvedWorkerEnabled}
            workerAttendanceEnabled={workerAttendanceEnabled}
            publicPortalHost
          />
        </Suspense>
        <div className="mt-5 border-t border-border/60 pt-4">
          <Link
            href="/viec-lam"
            className="inline-flex items-center gap-1.5 text-sm font-medium text-muted transition hover:text-primary"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden />
            <span>Quay lại {JOB_PORTAL_NAME}</span>
          </Link>
        </div>
      </div>
    </main>
  );
}
