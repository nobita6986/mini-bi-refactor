import { handleWorkerAttendanceHistory } from "@/lib/worker-attendance/api";
import { createWorkerAttendanceRouteDeps, workerAttendanceFlags } from "@/lib/worker-attendance/route-deps";

export const runtime = "nodejs";

export async function GET(request: Request) {
  return handleWorkerAttendanceHistory(request, workerAttendanceFlags(request), createWorkerAttendanceRouteDeps());
}
