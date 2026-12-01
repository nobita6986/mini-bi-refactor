import { handleWorkerAttendancePhoto } from "@/lib/worker-attendance/api";
import { createWorkerAttendanceRouteDeps, workerAttendanceFlags } from "@/lib/worker-attendance/route-deps";

export const runtime = "nodejs";

export async function GET(request: Request, { params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = await params;
  return handleWorkerAttendancePhoto(request, eventId, workerAttendanceFlags(request), createWorkerAttendanceRouteDeps());
}
