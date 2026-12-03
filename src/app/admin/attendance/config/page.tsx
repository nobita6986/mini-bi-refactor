import { Suspense } from "react";
import { redirect } from "next/navigation";

import { AttendanceReportManager } from "@/components/admin/attendance-report-manager";
import { AccessDenied, AccountUnavailable } from "@/components/auth/access-denied";
import { TemporaryUnavailable } from "@/components/auth/temporary-unavailable";
import {
  resolveAttendanceLoginNextPath,
  resolveEffectiveAttendanceAdminWorkspaceTab,
} from "@/lib/attendance/attendance-monthly-matrix-ui-model";
import { decideAttendanceReportPageAccess } from "@/lib/auth/direct-entry-page-access";
import { attendanceFullAdminOrBodNavPredicate } from "@/lib/navigation/registry-capability";
import { resolveActorForRequest } from "@/lib/navigation/resolve-nav-actor";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Cấu hình chấm công — Hệ thống báo cáo HRP",
};

export default async function AdminAttendanceConfigPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const actor = await resolveActorForRequest().catch(() => null);
  switch (decideAttendanceReportPageAccess({ actor })) {
    case "REDIRECT_LOGIN": {
      const resolvedSearchParams = await searchParams;
      const nextPath = resolveAttendanceLoginNextPath("config", resolvedSearchParams?.tab);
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
      if (!actor?.ok || !attendanceFullAdminOrBodNavPredicate(actor.actor)) {
        return <AccessDenied />;
      }
      const resolvedSearchParams = await searchParams;
      const rawTab =
        typeof resolvedSearchParams?.tab === "string"
          ? resolvedSearchParams.tab
          : Array.isArray(resolvedSearchParams?.tab)
            ? resolvedSearchParams.tab[0]
            : undefined;
      const initialTab = resolveEffectiveAttendanceAdminWorkspaceTab(rawTab, "full", {
        surface: "config",
      });

      return (
        <Suspense fallback={null}>
          <AttendanceReportManager
            surface="config"
            workspaceMode="full"
            initialTab={initialTab}
          />
        </Suspense>
      );
    }
  }
}
