import "server-only";

import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";
import { handleWorkerAttendanceSetPhotoLegalHold } from "@/lib/worker-attendance/api";
import { createWorkerAttendanceRepository } from "@/lib/worker-attendance/repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  context: { params: Promise<{ photoId: string }> },
): Promise<Response> {
  const { photoId } = await context.params;
  return handleWorkerAttendanceSetPhotoLegalHold(
    request,
    photoId,
    {
      directEntryApiEnabled: process.env.DIRECT_ENTRY_API_ENABLED,
      workerAttendanceEnabled: process.env.WORKER_ATTENDANCE_ENABLED,
    },
    {
      resolveSession: () =>
        getDirectEntryActor(createDirectEntryActorRepository()),
      repository: createWorkerAttendanceRepository(),
    },
  );
}
