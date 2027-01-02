import { Suspense } from "react";
import { notFound } from "next/navigation";

import { ChristmasLoginShell } from "@/components/auth/christmas-login-shell";
import { LoginGate } from "@/components/auth/login-gate";
import type { LoginMode } from "@/components/auth/login-form";
import { resolvePublicPortalUrl } from "@/lib/portal/host";
import { DEFAULT_PORTAL_LOGO_SRC } from "@/lib/portal/portal-branding-contract";
import { isWorkerPortalEnabled } from "@/lib/worker-portal/feature-flags";

export function PublicWorkerLogin({
  allowedModes,
  workerPortalEnabled,
  partnerPortalEnabled,
  workerAttendanceEnabled = false,
  brandName,
  logoSrc,
  supportHotline,
}: {
  allowedModes?: ReadonlyArray<LoginMode>;
  workerPortalEnabled?: boolean;
  partnerPortalEnabled?: boolean;
  workerAttendanceEnabled?: boolean;
  brandName?: string;
  logoSrc?: string;
  supportHotline?: string;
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
      ? "Đăng nhập tài khoản NLĐ (CCCD, SĐT, mã NLĐ hoặc username) hoặc Đối tác Vendor/CTV."
      : resolvedWorkerEnabled
        ? "Đăng nhập bằng CCCD, SĐT, mã NLĐ hoặc username để xem hồ sơ, lịch sử làm việc và chấm công."
        : "Đăng nhập bằng Mã Vendor/CTV để truy cập cổng đối tác.";

  return (
    <ChristmasLoginShell
      portalKind="jobs"
      subtitle={subtitle}
      backHref={resolvePublicPortalUrl("/", { publicPortalHost: true })}
      backLabel="Về trang chủ"
      brandName={brandName}
      logoSrc={logoSrc}
      supportHotline={supportHotline}
      fallbackLogoSrc={DEFAULT_PORTAL_LOGO_SRC}
    >
      <Suspense fallback={<p className="xmas-gate-status">Đang tải…</p>}>
        <LoginGate
          allowedModes={modes}
          workerPortalEnabled={resolvedWorkerEnabled}
          workerAttendanceEnabled={workerAttendanceEnabled}
          publicPortalHost
        />
      </Suspense>
    </ChristmasLoginShell>
  );
}
