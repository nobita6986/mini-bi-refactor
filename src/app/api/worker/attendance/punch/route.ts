import { handleWorkerAttendancePunch } from "@/lib/worker-attendance/api";
import { createWorkerAttendanceRouteDeps, workerAttendanceFlags } from "@/lib/worker-attendance/route-deps";

export const runtime = "nodejs";

export async function POST(request: Request) {
  return handleWorkerAttendancePunch(request, workerAttendanceFlags(request), createWorkerAttendanceRouteDeps());
}
