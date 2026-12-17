import "server-only";

import { getPublicOrgAppearance } from "@/lib/appearance/server-appearance";
import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";
import { handleWorkerAttendanceReconciliationExport } from "@/lib/worker-attendance/api";
import { buildWorkerAttendanceReconciliationXlsx } from "@/lib/worker-attendance/export-xlsx";
import { createWorkerAttendanceRepository } from "@/lib/worker-attendance/repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleWorkerAttendanceReconciliationExport(
    request,
    {
      directEntryApiEnabled: process.env.DIRECT_ENTRY_API_ENABLED,
      workerAttendanceEnabled: process.env.WORKER_ATTENDANCE_ENABLED,
    },
    {
      resolveSession: () =>
        getDirectEntryActor(createDirectEntryActorRepository()),
      repository: createWorkerAttendanceRepository(),
      buildReconciliationXlsx: async (rows) =>
        buildWorkerAttendanceReconciliationXlsx(
          rows,
          (await getPublicOrgAppearance().catch(() => null))?.branding,
        ),
    },
  );
}
