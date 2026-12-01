import "server-only";

import { handleWorkerAttendanceGetContext } from "@/lib/worker-attendance/api";
import { createWorkerAttendanceRouteDeps, workerAttendanceFlags } from "@/lib/worker-attendance/route-deps";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleWorkerAttendanceGetContext(
    request,
    workerAttendanceFlags(request),
    createWorkerAttendanceRouteDeps(),
  );
}
