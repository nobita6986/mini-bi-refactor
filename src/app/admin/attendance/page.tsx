import { Suspense } from "react";
import { redirect } from "next/navigation";

import { AttendanceReportManager } from "@/components/admin/attendance-report-manager";
import { AccessDenied, AccountUnavailable } from "@/components/auth/access-denied";
import { TemporaryUnavailable } from "@/components/auth/temporary-unavailable";
import {
  resolveAttendanceAdminLegacyTabRedirect,
  resolveAttendanceAdminWorkspaceMode,
  resolveAttendanceLoginNextPath,
  resolveEffectiveAttendanceAdminWorkspaceTab,
} from "@/lib/attendance/attendance-monthly-matrix-ui-model";
import { decideAttendanceReportPageAccess } from "@/lib/auth/direct-entry-page-access";
import { resolveActorForRequest } from "@/lib/navigation/resolve-nav-actor";

export const dynamic = "force-dynamic";

export default async function AdminAttendanceReportPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const actor = await resolveActorForRequest().catch(() => null);
  switch (decideAttendanceReportPageAccess({ actor })) {
    case "REDIRECT_LOGIN": {
      const resolvedSearchParams = await searchParams;
      const nextPath = resolveAttendanceLoginNextPath("report", resolvedSearchParams?.tab);
      redirect(`/login?next=${encodeURIComponent(nextPath)}`);
    }
    case "ACCOUNT_UNAVAILABLE":
      return <AccountUnavailable />;
    case "TEMPORARY_UNAVAILABLE":
      return <TemporaryUnavailable />;
    case "ACCESS_DENIED":
    case "NOT_FOUND":
      return <AccessDenied />;
    case "ALLOW": {
      const resolvedSearchParams = await searchParams;
      const legacyRedirect = resolveAttendanceAdminLegacyTabRedirect(resolvedSearchParams?.tab);
      if (legacyRedirect) {
        redirect(legacyRedirect);
      }

      const workspaceMode = resolveAttendanceAdminWorkspaceMode(
        actor?.ok ? actor.actor : null,
      );
      const rawTab =
        typeof resolvedSearchParams?.tab === "string"
          ? resolvedSearchParams.tab
          : Array.isArray(resolvedSearchParams?.tab)
            ? resolvedSearchParams.tab[0]
            : undefined;
      const initialTab = resolveEffectiveAttendanceAdminWorkspaceTab(rawTab, workspaceMode, {
        surface: "report",
      });

      return (
        <Suspense fallback={null}>
          <AttendanceReportManager
            surface="report"
            workspaceMode={workspaceMode}
            initialTab={initialTab}
          />
        </Suspense>
      );
    }
  }
}
