/**
 * Pure period-filter helpers & browser persistence for `/salary-advances`.
 *
 * Intentionally free of React / `server-only` / `node:*` imports so both
 * Client Components and `node --test` suites can import directly.
 */

export const SALARY_ADVANCE_PERIOD_FILTER_KEY =
  "hrp_bi.salary_advance.period_filter.v1" as const;

export type SalaryAdvanceQuickPeriodPreset =
  | "THIS_WEEK"
  | "THIS_MONTH"
  | "LAST_MONTH"
  | "ALL"
  | "MONTH"
  | "CUSTOM";

export type SalaryAdvancePeriodFilterState = {
  preset: SalaryAdvanceQuickPeriodPreset;
  month: string; // "YYYY-MM" or ""
  fromDate: string; // "YYYY-MM-DD" or ""
  toDate: string; // "YYYY-MM-DD" or ""
};

export type SalaryAdvanceQuickPeriodChip = Readonly<{
  preset: "THIS_WEEK" | "THIS_MONTH" | "LAST_MONTH" | "ALL";
  label: string;
  testId: string;
}>;

export const SALARY_ADVANCE_QUICK_PERIOD_CHIPS: readonly SalaryAdvanceQuickPeriodChip[] =
  Object.freeze([
    {
      preset: "THIS_WEEK",
      label: "Tuần này",
      testId: "salary-advance-period-chip-this-week",
    },
    {
      preset: "THIS_MONTH",
      label: "Tháng này",
      testId: "salary-advance-period-chip-this-month",
    },
    {
      preset: "LAST_MONTH",
      label: "Tháng trước",
      testId: "salary-advance-period-chip-last-month",
    },
    {
      preset: "ALL",
      label: "Tất cả",
      testId: "salary-advance-period-chip-all",
    },
  ]);

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const YEAR_MONTH_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;
const VN_MONTH_RE = /^(0[1-9]|1[0-2])\/(\d{4})$/;
const VALID_PRESETS = new Set<SalaryAdvanceQuickPeriodPreset>([
  "THIS_WEEK",
  "THIS_MONTH",
  "LAST_MONTH",
  "ALL",
  "MONTH",
  "CUSTOM",
]);

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

function daysInMonthUtc(year: number, month1Based: number): number {
  return new Date(Date.UTC(year, month1Based, 0)).getUTCDate();
}

function formatUtcDate(date: Date): string {
  return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`;
}

export function resolveSalaryAdvanceTodayIso(
  authorizationDate?: string | null,
  nowMs: number = Date.now(),
): string {
  if (authorizationDate && ISO_DATE_RE.test(authorizationDate.trim())) {
    return authorizationDate.trim();
  }
  return new Date(nowMs + 7 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

/**
 * Accepts either `"YYYY-MM"` or Vietnamese `"MM/YYYY"` and returns canonical `"YYYY-MM"`.
 */
export function normalizePeriodMonthInput(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const ym = YEAR_MONTH_RE.exec(trimmed);
  if (ym) return `${ym[1]}-${ym[2]}`;
  const vn = VN_MONTH_RE.exec(trimmed);
  if (vn) return `${vn[2]}-${vn[1]}`;
  return null;
}

export function formatPeriodMonthVi(yearMonth: string | null | undefined): string {
  const normalized = normalizePeriodMonthInput(yearMonth);
  if (!normalized) return "";
  const [year, month] = normalized.split("-");
  return `${month}/${year}`;
}

export function computeMonthPeriodRange(
  rawYearMonth: string,
): { fromDate: string; toDate: string; month: string } | null {
  const normalized = normalizePeriodMonthInput(rawYearMonth);
  if (!normalized) return null;
  const [yearStr, monthStr] = normalized.split("-");
  const year = Number(yearStr);
  const month = Number(monthStr);
  const lastDay = daysInMonthUtc(year, month);
  return {
    month: normalized,
    fromDate: `${yearStr}-${monthStr}-01`,
    toDate: `${yearStr}-${monthStr}-${pad2(lastDay)}`,
  };
}

export function computeQuickPeriodRange(
  preset: "THIS_WEEK" | "THIS_MONTH" | "LAST_MONTH" | "ALL",
  todayIso: string,
): SalaryAdvancePeriodFilterState {
  if (preset === "ALL") {
    return {
      preset: "ALL",
      month: "",
      fromDate: "",
      toDate: "",
    };
  }

  const safeToday = ISO_DATE_RE.test(todayIso)
    ? todayIso
    : resolveSalaryAdvanceTodayIso(null);
  const [yStr, mStr, dStr] = safeToday.split("-");
  const year = Number(yStr);
  const month = Number(mStr);
  const day = Number(dStr);

  if (preset === "THIS_WEEK") {
    const base = new Date(Date.UTC(year, month - 1, day));
    const utcDow = base.getUTCDay(); // 0=Sun, 1=Mon..6=Sat
    const diffToMonday = utcDow === 0 ? -6 : 1 - utcDow;
    const monday = new Date(base.getTime() + diffToMonday * 24 * 60 * 60 * 1000);
    const sunday = new Date(monday.getTime() + 6 * 24 * 60 * 60 * 1000);
    return {
      preset: "THIS_WEEK",
      month: "",
      fromDate: formatUtcDate(monday),
      toDate: formatUtcDate(sunday),
    };
  }

  if (preset === "THIS_MONTH") {
    const ym = `${yStr}-${mStr}`;
    const range = computeMonthPeriodRange(ym)!;
    return {
      preset: "THIS_MONTH",
      month: range.month,
      fromDate: range.fromDate,
      toDate: range.toDate,
    };
  }

  // LAST_MONTH
  const prevYear = month === 1 ? year - 1 : year;
  const prevMonth = month === 1 ? 12 : month - 1;
  const ym = `${prevYear}-${pad2(prevMonth)}`;
  const range = computeMonthPeriodRange(ym)!;
  return {
    preset: "LAST_MONTH",
    month: range.month,
    fromDate: range.fromDate,
    toDate: range.toDate,
  };
}

export function buildRecentPeriodMonthOptions(
  todayIso: string,
  count = 18,
  ensureYearMonth?: string | null,
): Array<{ value: string; label: string }> {
  const safeToday = ISO_DATE_RE.test(todayIso)
    ? todayIso
    : resolveSalaryAdvanceTodayIso(null);
  const [yStr, mStr] = safeToday.split("-");
  let year = Number(yStr);
  let month = Number(mStr);

  const options: Array<{ value: string; label: string }> = [];
  const seen = new Set<string>();
  const safeCount = Math.max(1, Math.min(36, Math.floor(count)));

  for (let i = 0; i < safeCount; i += 1) {
    const value = `${year}-${pad2(month)}`;
    if (!seen.has(value)) {
      seen.add(value);
      options.push({ value, label: `${pad2(month)}/${year}` });
    }
    month -= 1;
    if (month < 1) {
      month = 12;
      year -= 1;
    }
  }

  const normalizedExtra = normalizePeriodMonthInput(ensureYearMonth);
  if (normalizedExtra && !seen.has(normalizedExtra)) {
    options.push({
      value: normalizedExtra,
      label: formatPeriodMonthVi(normalizedExtra),
    });
    options.sort((a, b) => b.value.localeCompare(a.value));
  }

  return options;
}

export function detectSalaryAdvancePeriodPreset(
  fromDate: string,
  toDate: string,
  todayIso: string,
): { preset: SalaryAdvanceQuickPeriodPreset; month: string } {
  const cleanFrom = fromDate.trim();
  const cleanTo = toDate.trim();
  if (!cleanFrom && !cleanTo) {
    return { preset: "ALL", month: "" };
  }

  for (const preset of ["THIS_WEEK", "THIS_MONTH", "LAST_MONTH"] as const) {
    const range = computeQuickPeriodRange(preset, todayIso);
    if (range.fromDate === cleanFrom && range.toDate === cleanTo) {
      return { preset, month: range.month };
    }
  }

  if (ISO_DATE_RE.test(cleanFrom) && ISO_DATE_RE.test(cleanTo)) {
    const ym = cleanFrom.slice(0, 7);
    const monthRange = computeMonthPeriodRange(ym);
    if (
      monthRange &&
      monthRange.fromDate === cleanFrom &&
      monthRange.toDate === cleanTo
    ) {
      return { preset: "MONTH", month: monthRange.month };
    }
  }

  return { preset: "CUSTOM", month: "" };
}

type StorageReader = Pick<Storage, "getItem">;
type StorageWriter = Pick<Storage, "setItem">;

function getBrowserLocalStorage(): Storage | null {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

export function readSavedSalaryAdvancePeriodFilter(
  todayIso: string,
  storage?: StorageReader | null,
): SalaryAdvancePeriodFilterState | null {
  const targetStorage = storage === undefined ? getBrowserLocalStorage() : storage;
  if (!targetStorage) return null;

  try {
    const raw = targetStorage.getItem(SALARY_ADVANCE_PERIOD_FILTER_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SalaryAdvancePeriodFilterState> | null;
    if (!parsed || typeof parsed !== "object") return null;

    const preset = parsed.preset;
    if (!preset || !VALID_PRESETS.has(preset)) return null;

    if (
      preset === "THIS_WEEK" ||
      preset === "THIS_MONTH" ||
      preset === "LAST_MONTH" ||
      preset === "ALL"
    ) {
      return computeQuickPeriodRange(preset, todayIso);
    }

    if (preset === "MONTH") {
      const normalizedMonth = normalizePeriodMonthInput(parsed.month);
      if (!normalizedMonth) return null;
      const range = computeMonthPeriodRange(normalizedMonth);
      if (!range) return null;
      return {
        preset: "MONTH",
        month: range.month,
        fromDate: range.fromDate,
        toDate: range.toDate,
      };
    }

    const fromDate =
      typeof parsed.fromDate === "string" && ISO_DATE_RE.test(parsed.fromDate.trim())
        ? parsed.fromDate.trim()
        : "";
    const toDate =
      typeof parsed.toDate === "string" && ISO_DATE_RE.test(parsed.toDate.trim())
        ? parsed.toDate.trim()
        : "";
    if (!fromDate && !toDate) {
      return computeQuickPeriodRange("ALL", todayIso);
    }
    return {
      preset: "CUSTOM",
      month: "",
      fromDate,
      toDate,
    };
  } catch {
    return null;
  }
}

export function writeSavedSalaryAdvancePeriodFilter(
  state: SalaryAdvancePeriodFilterState,
  storage?: StorageWriter | null,
): void {
  const targetStorage = storage === undefined ? getBrowserLocalStorage() : storage;
  if (!targetStorage) return;
  try {
    targetStorage.setItem(
      SALARY_ADVANCE_PERIOD_FILTER_KEY,
      JSON.stringify({
        preset: state.preset,
        month: state.month,
        fromDate: state.fromDate,
        toDate: state.toDate,
      }),
    );
  } catch {
    // Ignore storage quota or private-mode errors safely.
  }
}
