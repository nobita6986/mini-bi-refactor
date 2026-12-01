import "server-only";

import { getDirectEntryActor } from "@/lib/auth/direct-entry-session";
import { createDirectEntryActorRepository } from "@/lib/direct-entry/actor-context-repository";
import { isPublicJobHost } from "@/lib/portal/host";
import { createWorkerAttendanceRepository } from "./repository";
import { createWorkerAttendanceStorage } from "./storage";

export function isPublicWorkerAttendanceEnabled(host: string | null) {
  return process.env.WORKER_ATTENDANCE_ENABLED === "true" &&
    isPublicJobHost(host, process.env.PUBLIC_JOBS_PREVIEW_HOST);
}

export function workerAttendanceFlags(request: Request) {
  return {
    workerPortalEnabled: process.env.WORKER_PORTAL_ENABLED,
    workerAttendanceEnabled: String(isPublicWorkerAttendanceEnabled(request.headers.get("host"))),
  };
}

export function createWorkerAttendanceRouteDeps() {
  return {
    resolveSession: () => getDirectEntryActor(createDirectEntryActorRepository()),
    repository: createWorkerAttendanceRepository(),
    storage: createWorkerAttendanceStorage(),
  };
}
