/**
 * Shared Vietnamese date & datetime formatting helpers (`DD/MM/YYYY` and `DD/MM/YYYY HH:mm`).
 *
 * Pure string parsing for `YYYY-MM-DD` avoids `new Date("YYYY-MM-DD")` timezone drift;
 * ISO timestamps are formatted explicitly in `Asia/Ho_Chi_Minh` (GMT+7, 24-hour).
 */

const ISO_DATE_ONLY_RE = /^(\d{4})-(\d{1,2})-(\d{1,2})$/;
const VN_DATE_ONLY_RE = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/;
const VN_DATETIME_RE = /^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{1,2})$/;
const ISO_TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/;

const VN_DATE_FORMATTER = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Ho_Chi_Minh",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

const VN_DATETIME_FORMATTER = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Ho_Chi_Minh",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function isValidCalendarDateParts(year: number, month: number, day: number): boolean {
  if (year < 1 || month < 1 || month > 12 || day < 1) return false;
  const isLeap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const maxDay =
    month === 2
      ? isLeap
        ? 29
        : 28
      : month === 4 || month === 6 || month === 9 || month === 11
        ? 30
        : 31;
  return day <= maxDay;
}

function parseCalendarDateParts(
  trimmed: string,
): { year: number; month: number; day: number } | null {
  const isoMatch = ISO_DATE_ONLY_RE.exec(trimmed);
  if (isoMatch) {
    const year = Number(isoMatch[1]);
    const month = Number(isoMatch[2]);
    const day = Number(isoMatch[3]);
    return isValidCalendarDateParts(year, month, day) ? { year, month, day } : null;
  }

  const vnMatch = VN_DATE_ONLY_RE.exec(trimmed);
  if (vnMatch) {
    const day = Number(vnMatch[1]);
    const month = Number(vnMatch[2]);
    const year = Number(vnMatch[3]);
    return isValidCalendarDateParts(year, month, day) ? { year, month, day } : null;
  }

  return null;
}

function parseDateOnlyToVn(trimmed: string): string | null {
  const parts = parseCalendarDateParts(trimmed);
  if (parts === null) return null;
  return `${pad2(parts.day)}/${pad2(parts.month)}/${String(parts.year).padStart(4, "0")}`;
}

function parseVnDateTimeOnly(trimmed: string): string | null {
  const match = VN_DATETIME_RE.exec(trimmed);
  if (!match) return null;
  const day = Number(match[1]);
  const month = Number(match[2]);
  const year = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  if (!isValidCalendarDateParts(year, month, day)) return null;
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  return `${pad2(day)}/${pad2(month)}/${String(year).padStart(4, "0")} ${pad2(hour)}:${pad2(minute)}`;
}

/**
 * Parses `D/M/YYYY`, `DD/MM/YYYY`, `YYYY-M-D`, or `YYYY-MM-DD` (validating real calendar dates)
 * into strict ISO `YYYY-MM-DD`, or `null` when empty/invalid.
 */
export function parseVnDateInputToIso(raw: string): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  const parts = parseCalendarDateParts(trimmed);
  if (parts === null) return null;
  return `${String(parts.year).padStart(4, "0")}-${pad2(parts.month)}-${pad2(parts.day)}`;
}

function extractParts(
  formatter: Intl.DateTimeFormat,
  date: Date,
): Record<string, string> {
  const map: Record<string, string> = {};
  for (const part of formatter.formatToParts(date)) {
    map[part.type] = part.value;
  }
  return map;
}

/**
 * Formats `YYYY-M-D` / `YYYY-MM-DD` and `D/M/YYYY` / `DD/MM/YYYY` via pure string parsing
 * to strictly zero-padded `DD/MM/YYYY` (zero TZ drift), ISO timestamps (`YYYY-MM-DDTHH:mm...`)
 * in `Asia/Ho_Chi_Minh` to `DD/MM/YYYY`, preserves invalid/legacy strings verbatim, and
 * returns `fallback` for null/empty.
 */
export function formatVnDate(
  value: string | null | undefined,
  fallback = "—",
): string {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim();
  if (trimmed === "") return fallback;

  const dateOnly = parseDateOnlyToVn(trimmed);
  if (dateOnly !== null) return dateOnly;

  if (ISO_TIMESTAMP_RE.test(trimmed)) {
    const parsed = new Date(trimmed);
    if (!Number.isNaN(parsed.getTime())) {
      const p = extractParts(VN_DATE_FORMATTER, parsed);
      return `${p.day}/${p.month}/${p.year}`;
    }
  }

  return value;
}

/**
 * Formats ISO timestamps in `Asia/Ho_Chi_Minh` and `D/M/YYYY H:m` / `DD/MM/YYYY HH:mm`
 * as strictly zero-padded `DD/MM/YYYY HH:mm` (24-hour). For date-only inputs, returns
 * `DD/MM/YYYY`. Preserves invalid/non-date strings verbatim.
 */
export function formatVnDateTime(
  value: string | null | undefined,
  fallback = "—",
): string {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim();
  if (trimmed === "") return fallback;

  const dateOnly = parseDateOnlyToVn(trimmed);
  if (dateOnly !== null) return dateOnly;

  const vnDateTime = parseVnDateTimeOnly(trimmed);
  if (vnDateTime !== null) return vnDateTime;

  if (ISO_TIMESTAMP_RE.test(trimmed)) {
    const parsed = new Date(trimmed);
    if (!Number.isNaN(parsed.getTime())) {
      const p = extractParts(VN_DATETIME_FORMATTER, parsed);
      return `${p.day}/${p.month}/${p.year} ${p.hour}:${p.minute}`;
    }
  }

  return value;
}

/** Formats dates for Excel or optional cells (`""` when empty). */
export function formatVnDateOrEmpty(value: string | null | undefined): string {
  return formatVnDate(value, "");
}
