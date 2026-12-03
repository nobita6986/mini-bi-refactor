export const WORKER_ATTENDANCE_REPORT_MAX_EXPORT_ROWS = 10000;
export const WORKER_ATTENDANCE_REPORT_EXPORT_PAGE_SIZE = 100;
export const WORKER_ATTENDANCE_REPORT_DEFAULT_PAGE_SIZE = 25;

export const WORKER_ATTENDANCE_SHIFT_STATUSES = [
  "COMPLETED",
  "OPEN",
  "MISSING_CHECKOUT",
  "PROJECT_CHANGED_MID_SHIFT",
] as const;

export type WorkerAttendanceShiftStatus =
  (typeof WORKER_ATTENDANCE_SHIFT_STATUSES)[number];

export const WORKER_ATTENDANCE_SHIFT_STATUS_LABELS: Record<
  WorkerAttendanceShiftStatus,
  string
> = {
  COMPLETED: "Đủ lượt",
  OPEN: "Đang trong ca",
  MISSING_CHECKOUT: "Thiếu lượt Ra",
  PROJECT_CHANGED_MID_SHIFT: "Đổi dự án giữa ca",
};

export type WorkerAttendanceReconciliationProjectOption = {
  project_id: string;
  display_name: string;
};

export type WorkerAttendanceReconciliationItem = {
  checkin_event_id: string;
  checkout_event_id: string | null;
  worker_account_id: string;
  entry_id: string;
  worker_full_name: string;
  employee_code_snapshot: string;
  project_id: string;
  project_display_name: string;
  project_version_snapshot: number;
  current_entry_project_id: string | null;
  current_entry_project_display_name: string | null;
  project_changed_mid_shift: boolean;
  needs_reconciliation: boolean;
  shift_business_date: string;
  checkin_at: string;
  checkout_at: string | null;
  checkin_distance_meters_exact: number;
  checkout_distance_meters_exact: number | null;
  shift_status: WorkerAttendanceShiftStatus;
  auto_closed: boolean;
  auto_closed_by_checkin_id: string | null;
  checkin_photo_id: string | null;
  checkin_photo_status: string | null;
  checkout_photo_id: string | null;
  checkout_photo_status: string | null;
};

export type WorkerAttendanceReconciliationSummary = {
  total_shifts: number;
  completed_count: number;
  open_count: number;
  missing_checkout_count: number;
  project_changed_mid_shift_count: number;
};

export type WorkerAttendanceReconciliationPagination = {
  page: number;
  page_size: number;
  total_count: number;
  total_pages: number;
};

export type WorkerAttendanceReconciliationPage = {
  actor_scope: string;
  scope_sources: string[];
  from_date: string;
  to_date: string;
  project_id: string | null;
  search?: string | null;
  status?: WorkerAttendanceShiftStatus | null;
  available_projects: WorkerAttendanceReconciliationProjectOption[];
  summary: WorkerAttendanceReconciliationSummary;
  pagination: WorkerAttendanceReconciliationPagination;
  items: WorkerAttendanceReconciliationItem[];
};

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

const vnDateTimeFormatter = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Ho_Chi_Minh",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

export function isWorkerAttendanceShiftStatus(
  value: unknown,
): value is WorkerAttendanceShiftStatus {
  return (
    typeof value === "string" &&
    (WORKER_ATTENDANCE_SHIFT_STATUSES as readonly string[]).includes(value)
  );
}

export function formatWorkerShiftDateVi(isoDate: string): string {
  const match = ISO_DATE_RE.exec(isoDate.trim());
  if (!match) return isoDate.trim() || "—";
  return `${match[3]}/${match[2]}/${match[1]}`;
}

export function formatWorkerShiftTimeVi(
  isoTimestamp: string | null,
  shiftBusinessDate: string,
): string {
  if (!isoTimestamp || isoTimestamp.trim() === "") return "—";
  const parsed = new Date(isoTimestamp);
  if (Number.isNaN(parsed.getTime())) return "—";

  const parts = vnDateTimeFormatter.formatToParts(parsed);
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? "";

  const year = get("year");
  const month = get("month");
  const day = get("day");
  const hour = get("hour");
  const minute = get("minute");
  const timeText = `${hour}:${minute}`;
  const vnDate = `${year}-${month}-${day}`;

  const baseMatch = ISO_DATE_RE.exec(shiftBusinessDate.trim());
  if (!baseMatch) {
    return `${timeText} (${day}/${month}/${year})`;
  }
  if (vnDate === baseMatch[0]) {
    return timeText;
  }

  const targetUtc = Date.UTC(Number(year), Number(month) - 1, Number(day));
  const baseUtc = Date.UTC(
    Number(baseMatch[1]),
    Number(baseMatch[2]) - 1,
    Number(baseMatch[3]),
  );
  const diffDays = Math.round((targetUtc - baseUtc) / 86_400_000);
  if (diffDays > 0) {
    return `${timeText} (+${diffDays} ngày, ${day}/${month})`;
  }
  return `${timeText} (${day}/${month}/${year})`;
}

export function formatWorkerShiftStatusLabel(
  status: WorkerAttendanceShiftStatus | string,
): string {
  if (isWorkerAttendanceShiftStatus(status)) {
    return WORKER_ATTENDANCE_SHIFT_STATUS_LABELS[status];
  }
  return status;
}
