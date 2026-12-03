import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";

import { WorkerAttendanceReconciliationPanel } from "@/components/admin/worker-attendance-reconciliation-panel";
import { AccessDenied, AccountUnavailable } from "@/components/auth/access-denied";
import { TemporaryUnavailable } from "@/components/auth/temporary-unavailable";
import { PageHeader, PageShell } from "@/components/ui/page-shell";
import {
  resolveActorForRequest,
  resolveWorkerAttendanceReportAccessForRequest,
} from "@/lib/navigation/resolve-nav-actor";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Chấm công NLĐ — Hệ thống báo cáo HRP",
};

export default async function WorkerAttendanceReportPage() {
  const enabled =
    process.env.DIRECT_ENTRY_API_ENABLED === "true" &&
    process.env.WORKER_ATTENDANCE_ENABLED === "true";
  if (!enabled) {
    notFound();
  }

  await connection();
  const actor = await resolveActorForRequest().catch(() => null);
  if (!actor) {
    return <TemporaryUnavailable />;
  }
  if (!actor.ok) {
    if (actor.reason === "UNAUTHENTICATED") {
      redirect("/login?next=/attendance/workers");
    }
    if (
      actor.reason === "ACTOR_MAPPING_MISSING" ||
      actor.reason === "ACTOR_DISABLED"
    ) {
      return <AccountUnavailable />;
    }
    return <TemporaryUnavailable />;
  }
  if (actor.actor.partner_account || actor.actor.worker_account) {
    return <AccessDenied />;
  }

  const access = await resolveWorkerAttendanceReportAccessForRequest().catch(
    () => null,
  );
  if (!access) {
    return <TemporaryUnavailable />;
  }
  if (!access.canAccess) {
    return <AccessDenied />;
  }

  return (
    <PageShell>
      <PageHeader
        eyebrow="Quản trị vận hành · Dự án"
        title="Chấm công NLĐ"
        description="Theo dõi và đối soát lượt chấm công ca làm việc của Người lao động theo phạm vi dự án được giao."
      />
      <WorkerAttendanceReconciliationPanel loginRedirectPath="/attendance/workers" />
    </PageShell>
  );
}
