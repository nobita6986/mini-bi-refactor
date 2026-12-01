/**
 * Worker Portal feature flags (Wave 1 & Wave 2).
 *
 * Fail-closed by default: returns true only when explicitly `"true"` or `"1"`.
 */

export const WORKER_PORTAL_ENABLED_VAR = "WORKER_PORTAL_ENABLED" as const;
export const WORKER_PORTAL_ATTENDANCE_ENABLED_VAR =
  "WORKER_PORTAL_ATTENDANCE_ENABLED" as const;

function parseEnabledFlag(flag: string | null | undefined): boolean {
  if (typeof flag !== "string") return false;
  const normalized = flag.trim().toLowerCase();
  return normalized === "true" || normalized === "1";
}

export function isWorkerPortalEnabled(flag?: string | null): boolean {
  const raw =
    flag === undefined && typeof process !== "undefined"
      ? process.env?.[WORKER_PORTAL_ENABLED_VAR]
      : flag;
  return parseEnabledFlag(raw);
}

export function isWorkerAttendanceEnabled(flag?: string | null): boolean {
  const raw =
    flag === undefined && typeof process !== "undefined"
      ? process.env?.[WORKER_PORTAL_ATTENDANCE_ENABLED_VAR]
      : flag;
  return parseEnabledFlag(raw);
}
