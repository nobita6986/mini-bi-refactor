import "server-only";

import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";
import { handleWorkerAttendanceConfirmIntent } from "@/lib/worker-attendance/api";
import { createWorkerAttendanceRepository } from "@/lib/worker-attendance/repository";
import { createWorkerAttendanceStorage } from "@/lib/worker-attendance/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  context: { params: Promise<{ intentId: string }> },
): Promise<Response> {
  const { intentId } = await context.params;
  return handleWorkerAttendanceConfirmIntent(
    request,
    intentId,
    {
      workerPortalEnabled: process.env.WORKER_PORTAL_ENABLED,
      workerAttendanceEnabled: process.env.WORKER_ATTENDANCE_ENABLED,
    },
    {
      resolveSession: () =>
        getDirectEntryActor(createDirectEntryActorRepository()),
      repository: createWorkerAttendanceRepository(),
      storage: createWorkerAttendanceStorage(process.env),
    },
  );
}
