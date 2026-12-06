/**
 * Shared Vietnamese date & datetime formatting helpers (`DD/MM/YYYY` and `DD/MM/YYYY HH:mm`).
 *
 * Pure string parsing for `YYYY-MM-DD` avoids `new Date("YYYY-MM-DD")` timezone drift;
 * ISO timestamps are formatted explicitly in `Asia/Ho_Chi_Minh` (GMT+7, 24-hour).
 */

const ISO_DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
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

function isValidCalendarDateParts(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1) return false;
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

function parseIsoDateOnly(trimmed: string): string | null {
  const match = ISO_DATE_ONLY_RE.exec(trimmed);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!isValidCalendarDateParts(year, month, day)) return null;
  return `${match[3]}/${match[2]}/${match[1]}`;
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
 * Formats `YYYY-MM-DD` via pure string parsing to `DD/MM/YYYY` (zero TZ drift),
 * ISO timestamps (`YYYY-MM-DDTHH:mm...`) in `Asia/Ho_Chi_Minh` to `DD/MM/YYYY`,
 * preserves non-ISO legacy strings verbatim, and returns `fallback` for null/empty.
 */
export function formatVnDate(
  value: string | null | undefined,
  fallback = "—",
): string {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim();
  if (trimmed === "") return fallback;

  const dateOnly = parseIsoDateOnly(trimmed);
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
 * Formats ISO timestamps in `Asia/Ho_Chi_Minh` as `DD/MM/YYYY HH:mm` (24-hour, zero-padded).
 * For date-only `YYYY-MM-DD`, returns `DD/MM/YYYY`. Preserves non-ISO strings verbatim.
 */
export function formatVnDateTime(
  value: string | null | undefined,
  fallback = "—",
): string {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim();
  if (trimmed === "") return fallback;

  const dateOnly = parseIsoDateOnly(trimmed);
  if (dateOnly !== null) return dateOnly;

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
