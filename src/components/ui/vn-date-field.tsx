"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { Calendar, ChevronLeft, ChevronRight } from "lucide-react";

import { formatVnDate, parseVnDateInputToIso } from "@/lib/vn-date-format";

export type VnDateFieldProps = {
  id?: string;
  name?: string;
  value: string;
  onChange: (iso: string) => void;
  onValidityChange?: (isValid: boolean) => void;
  ariaLabel?: string;
  "aria-label"?: string;
  className?: string;
  placeholder?: string;
  disabled?: boolean;
  required?: boolean;
  max?: string;
  min?: string;
  title?: string;
  "data-testid"?: string;
  showCalendarButton?: boolean;
  calendarButtonAriaLabel?: string;
  resetSeq?: number;
};

export type VnDateValidationResult =
  | { ok: true; iso: string; display: string }
  | { ok: false; error: string; display: string };

export type VnDateCommitDecision =
  | { kind: "commit"; iso: string; display: string }
  | { kind: "invalid"; error: string; display: string };

const COMPLETE_VN_DATE_SHAPE_RE = /^\d{1,2}\/\d{1,2}\/\d{4}$/;
const COMPLETE_ISO_DATE_SHAPE_RE = /^\d{4}-\d{1,2}-\d{1,2}$/;

function isCompleteDateShape(trimmed: string): boolean {
  return COMPLETE_VN_DATE_SHAPE_RE.test(trimmed) || COMPLETE_ISO_DATE_SHAPE_RE.test(trimmed);
}

/** Pure bounds check over ISO `YYYY-MM-DD` strings. */
export function isWithinVnDateBounds(
  iso: string,
  min?: string,
  max?: string,
): boolean {
  const minIso = min ? parseVnDateInputToIso(min) : null;
  const maxIso = max ? parseVnDateInputToIso(max) : null;
  if (minIso !== null && iso < minIso) return false;
  if (maxIso !== null && iso > maxIso) return false;
  return true;
}

/** Pure validation of any typed date draft (`dd/mm/yyyy`, `d/m/yyyy`, or `yyyy-mm-dd`). */
export function validateVnDateDraft(input: {
  draft: string;
  required?: boolean;
  min?: string;
  max?: string;
}): VnDateValidationResult {
  const trimmed = input.draft.trim();
  if (trimmed === "") {
    if (input.required) {
      return {
        ok: false,
        error: "Vui lòng nhập ngày hợp lệ (dd/mm/yyyy).",
        display: input.draft,
      };
    }
    return { ok: true, iso: "", display: "" };
  }

  const iso = parseVnDateInputToIso(trimmed);
  if (iso === null) {
    return {
      ok: false,
      error: "Ngày không hợp lệ (định dạng dd/mm/yyyy).",
      display: input.draft,
    };
  }

  const minIso = input.min ? parseVnDateInputToIso(input.min) : null;
  if (minIso !== null && iso < minIso) {
    return {
      ok: false,
      error: `Ngày không được trước ${formatVnDate(minIso, minIso)}.`,
      display: input.draft,
    };
  }

  const maxIso = input.max ? parseVnDateInputToIso(input.max) : null;
  if (maxIso !== null && iso > maxIso) {
    return {
      ok: false,
      error: `Ngày không được sau ${formatVnDate(maxIso, maxIso)}.`,
      display: input.draft,
    };
  }

  return { ok: true, iso, display: formatVnDate(iso, "") };
}

/** Pure decision for committing or keeping an invalid draft (never silently reverts). */
export function decideVnDateCommit(input: {
  draft: string;
  currentValue?: string;
  required?: boolean;
  min?: string;
  max?: string;
}): VnDateCommitDecision {
  const result = validateVnDateDraft(input);
  if (!result.ok) {
    return { kind: "invalid", error: result.error, display: input.draft };
  }
  return { kind: "commit", iso: result.iso, display: result.display };
}

export type VnCalendarDayCell =
  | { kind: "pad"; key: string }
  | {
      kind: "day";
      key: string;
      iso: string;
      day: number;
      isToday: boolean;
      isSelected: boolean;
      disabled: boolean;
    };

const VN_CALENDAR_WEEKDAYS = ["T2", "T3", "T4", "T5", "T6", "T7", "CN"] as const;
const VN_CALENDAR_MONTHS = [
  "Tháng 1",
  "Tháng 2",
  "Tháng 3",
  "Tháng 4",
  "Tháng 5",
  "Tháng 6",
  "Tháng 7",
  "Tháng 8",
  "Tháng 9",
  "Tháng 10",
  "Tháng 11",
  "Tháng 12",
] as const;

const HCM_ISO_FORMATTER = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Ho_Chi_Minh",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** Returns today's ISO date (`YYYY-MM-DD`) in `Asia/Ho_Chi_Minh`. */
export function hcmTodayIso(now: Date = new Date()): string {
  const parts = HCM_ISO_FORMATTER.formatToParts(now);
  const map: Record<string, string> = {};
  for (const part of parts) map[part.type] = part.value;
  return `${map.year}-${map.month}-${map.day}`;
}

export function parseIsoYearMonth(
  iso: string | undefined | null,
): { year: number; month: number } | null {
  if (!iso) return null;
  const parsed = parseVnDateInputToIso(iso);
  if (!parsed) return null;
  const [y, m] = parsed.split("-").map(Number);
  return { year: y, month: m };
}

export function shiftCalendarMonth(
  year: number,
  month: number,
  delta: number,
): { year: number; month: number } {
  const d = new Date(Date.UTC(year, month - 1 + delta, 1));
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1 };
}

export function resolveInitialCalendarMonth(input: {
  value?: string;
  draft?: string;
  min?: string;
  max?: string;
  todayIso?: string;
}): { year: number; month: number } {
  const fromValue = parseIsoYearMonth(input.value);
  if (fromValue) return fromValue;
  const fromDraft = parseIsoYearMonth(input.draft);
  if (fromDraft) return fromDraft;
  const today = input.todayIso ?? hcmTodayIso();
  const minIso = input.min ? parseVnDateInputToIso(input.min) : null;
  const maxIso = input.max ? parseVnDateInputToIso(input.max) : null;
  const clamped =
    minIso !== null && today < minIso
      ? minIso
      : maxIso !== null && today > maxIso
        ? maxIso
        : today;
  return parseIsoYearMonth(clamped) ?? { year: 2026, month: 1 };
}

/** Builds Monday-first (`T2..CN`) calendar cells with inclusive `min`/`max` bounds. */
export function buildVnCalendarMonthCells(input: {
  year: number;
  month: number;
  selectedIso?: string | null;
  todayIso?: string;
  min?: string;
  max?: string;
}): VnCalendarDayCell[] {
  const { year, month } = input;
  const todayIso = input.todayIso ?? hcmTodayIso();
  const selectedIso = input.selectedIso ? parseVnDateInputToIso(input.selectedIso) : null;
  const firstWeekdayMon0 = (new Date(Date.UTC(year, month - 1, 1)).getUTCDay() + 6) % 7;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const ymPrefix = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}`;

  const cells: VnCalendarDayCell[] = [];
  for (let i = 0; i < firstWeekdayMon0; i += 1) {
    cells.push({ kind: "pad", key: `${ymPrefix}-pad-${i}` });
  }
  for (let day = 1; day <= daysInMonth; day += 1) {
    const iso = `${ymPrefix}-${String(day).padStart(2, "0")}`;
    cells.push({
      kind: "day",
      key: iso,
      iso,
      day,
      isToday: iso === todayIso,
      isSelected: selectedIso !== null && iso === selectedIso,
      disabled: !isWithinVnDateBounds(iso, input.min, input.max),
    });
  }
  return cells;
}

/**
 * Locale-independent Vietnamese date input (`dd/mm/yyyy`) backed by ISO `YYYY-MM-DD` state.
 * Never renders `<input type="date">` and never silently reverts an invalid edit back to the
 * previous valid date; preserves the user's draft, renders an inline error, and blocks form
 * submission via both Save button clicks (including `<form noValidate>`) and `Enter`.
 */
export function VnDateField({
  id,
  name,
  value,
  onChange,
  onValidityChange,
  ariaLabel,
  "aria-label": ariaLabelProp,
  className,
  placeholder = "dd/mm/yyyy",
  disabled,
  required,
  max,
  min,
  title,
  "data-testid": dataTestId,
  showCalendarButton = false,
  calendarButtonAriaLabel = "Chọn ngày từ lịch",
  resetSeq = 0,
}: VnDateFieldProps) {
  const generatedErrorId = useId();
  const errorId = id ? `${id}-vn-date-error` : generatedErrorId;

  const [syncedValue, setSyncedValue] = useState(value);
  const [syncedResetSeq, setSyncedResetSeq] = useState(resetSeq);
  const [draft, setDraft] = useState(() => formatVnDate(value, ""));
  const [showError, setShowError] = useState(false);
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [viewMonth, setViewMonth] = useState(() =>
    resolveInitialCalendarMonth({ value, draft: formatVnDate(value, ""), min, max }),
  );

  // `inputRef` must stay the first ref slot for test-harness form/focus inspection.
  const inputRef = useRef<HTMLInputElement | null>(null);
  const lastReportedValidityRef = useRef<boolean | null>(null);
  const onValidityChangeRef = useRef(onValidityChange);
  const containerRef = useRef<HTMLSpanElement | null>(null);

  // Sync display when parent changes `value` or bumps `resetSeq` externally (reset, preset, reload).
  let currentDraft = draft;
  let currentShowError = showError;
  if (syncedValue !== value || syncedResetSeq !== resetSeq) {
    currentDraft = formatVnDate(value, "");
    currentShowError = false;
    setSyncedValue(value);
    setSyncedResetSeq(resetSeq);
    setDraft(currentDraft);
    setShowError(false);
    setCalendarOpen(false);
  }

  const latestRef = useRef({ draft: currentDraft, required, min, max });

  const validation = validateVnDateDraft({ draft: currentDraft, required, min, max });
  const validationError = validation.ok ? "" : validation.error;
  const visibleError =
    !validation.ok && (currentShowError || isCompleteDateShape(currentDraft.trim()))
      ? validationError
      : null;

  useEffect(() => {
    latestRef.current = { draft: currentDraft, required, min, max };
  }, [currentDraft, required, min, max]);

  useEffect(() => {
    onValidityChangeRef.current = onValidityChange;
  }, [onValidityChange]);

  useEffect(() => {
    const inputEl = inputRef.current;
    if (inputEl && typeof inputEl.setCustomValidity === "function") {
      inputEl.setCustomValidity(validationError);
    }
    if (lastReportedValidityRef.current !== validation.ok) {
      lastReportedValidityRef.current = validation.ok;
      onValidityChangeRef.current?.(validation.ok);
    }
  }, [validation.ok, validationError]);

  useEffect(() => {
    const form = inputRef.current?.form;
    if (!form || typeof form.addEventListener !== "function") return;
    const handleFormSubmit = (event: SubmitEvent) => {
      const check = validateVnDateDraft(latestRef.current);
      if (!check.ok) {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        setShowError(true);
        inputRef.current?.focus();
      }
    };
    form.addEventListener("submit", handleFormSubmit, true);
    return () => {
      form.removeEventListener("submit", handleFormSubmit, true);
    };
  }, []);

  useEffect(() => {
    if (!showCalendarButton || !calendarOpen || typeof document === "undefined") return;
    const handlePointerDown = (event: Event) => {
      const target = event.target as Node | null;
      if (containerRef.current && target && containerRef.current.contains(target)) {
        return;
      }
      setCalendarOpen(false);
    };
    const handleDocumentKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        setCalendarOpen(false);
      }
    };
    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleDocumentKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleDocumentKeyDown);
    };
  }, [showCalendarButton, calendarOpen]);

  const handleChange = (nextDraft: string) => {
    latestRef.current = { draft: nextDraft, required, min, max };
    setDraft(nextDraft);
    const nextCheck = validateVnDateDraft({ draft: nextDraft, required, min, max });
    if (nextCheck.ok) {
      setShowError(false);
      if (nextCheck.iso !== value) {
        setSyncedValue(nextCheck.iso);
        onChange(nextCheck.iso);
      }
    }
  };

  const handleBlur = () => {
    const check = validateVnDateDraft({ draft: currentDraft, required, min, max });
    if (!check.ok) {
      setShowError(true);
      return;
    }
    latestRef.current = { draft: check.display, required, min, max };
    setShowError(false);
    setDraft(check.display);
    if (check.iso !== value) {
      setSyncedValue(check.iso);
      onChange(check.iso);
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      const check = validateVnDateDraft({ draft: currentDraft, required, min, max });
      if (!check.ok) {
        event.preventDefault();
        event.stopPropagation();
        setShowError(true);
        return;
      }
      latestRef.current = { draft: check.display, required, min, max };
      setShowError(false);
      setDraft(check.display);
      if (check.iso !== value) {
        setSyncedValue(check.iso);
        onChange(check.iso);
      }
      return;
    }
    if (event.key === "Escape") {
      if (calendarOpen) {
        event.stopPropagation();
        setCalendarOpen(false);
        return;
      }
      const restored = formatVnDate(value, "");
      latestRef.current = { draft: restored, required, min, max };
      setShowError(false);
      setSyncedValue(value);
      setDraft(restored);
    }
  };

  const toggleCalendar = () => {
    if (disabled) return;
    setCalendarOpen((prev) => {
      const nextOpen = !prev;
      if (nextOpen) {
        setViewMonth(resolveInitialCalendarMonth({ value, draft: currentDraft, min, max }));
      }
      return nextOpen;
    });
  };

  const commitCalendarIso = (nextIso: string) => {
    if (disabled) return;
    if (nextIso === "") {
      if (required) return;
      latestRef.current = { draft: "", required, min, max };
      setShowError(false);
      setDraft("");
      setCalendarOpen(false);
      if (value !== "") {
        setSyncedValue("");
        onChange("");
      }
      return;
    }
    if (!isWithinVnDateBounds(nextIso, min, max)) return;
    const nextDisplay = formatVnDate(nextIso, "");
    latestRef.current = { draft: nextDisplay, required, min, max };
    setShowError(false);
    setDraft(nextDisplay);
    setCalendarOpen(false);
    if (nextIso !== value) {
      setSyncedValue(nextIso);
      onChange(nextIso);
    }
  };

  const isFullWidth = typeof className === "string" && /\bw-full\b/.test(className);
  const wrapperClass = isFullWidth ? "flex w-full min-w-0 flex-col" : "inline-flex min-w-0 flex-col";
  const inputClassName = [
    className ?? "",
    showCalendarButton ? "pr-11 sm:pr-10" : "",
    visibleError !== null
      ? "border-rose-600 focus-visible:ring-rose-500/30 dark:border-rose-400"
      : "",
  ]
    .filter(Boolean)
    .join(" ") || undefined;

  const inputEl = (
    <input
      ref={inputRef}
      id={id}
      name={name}
      type="text"
      inputMode="numeric"
      autoComplete="off"
      placeholder={placeholder}
      aria-label={ariaLabelProp ?? ariaLabel}
      aria-invalid={visibleError !== null ? "true" : undefined}
      aria-describedby={visibleError !== null ? errorId : undefined}
      data-vn-date-invalid={!validation.ok ? "true" : undefined}
      className={inputClassName}
      style={showCalendarButton ? { paddingRight: 40 } : undefined}
      disabled={disabled}
      required={required}
      title={title}
      data-testid={dataTestId}
      value={currentDraft}
      onChange={(event) => handleChange(event.currentTarget.value)}
      onBlur={handleBlur}
      onKeyDown={handleKeyDown}
    />
  );

  const todayIso = showCalendarButton && calendarOpen ? hcmTodayIso() : "";
  const currentYear = todayIso ? Number(todayIso.slice(0, 4)) : 2026;
  const maxYear = Math.max(currentYear + 5, viewMonth.year);
  const minYear = Math.min(1940, viewMonth.year);
  const yearOptions: number[] = [];
  if (showCalendarButton && calendarOpen) {
    for (let y = maxYear; y >= minYear; y -= 1) {
      yearOptions.push(y);
    }
  }
  const calendarCells =
    showCalendarButton && calendarOpen
      ? buildVnCalendarMonthCells({
          year: viewMonth.year,
          month: viewMonth.month,
          selectedIso: validation.ok ? validation.iso : value,
          todayIso,
          min,
          max,
        })
      : [];
  const canPickToday = showCalendarButton && calendarOpen && isWithinVnDateBounds(todayIso, min, max);

  return (
    <span ref={containerRef} className={wrapperClass}>
      {showCalendarButton ? (
        <div className="relative flex w-full min-w-0 items-center">
          {inputEl}
          <button
            type="button"
            disabled={disabled}
            aria-label={calendarButtonAriaLabel}
            aria-expanded={calendarOpen}
            aria-haspopup="dialog"
            data-testid={dataTestId ? `${dataTestId}-calendar-btn` : undefined}
            onClick={toggleCalendar}
            className="absolute right-1 top-1/2 -translate-y-1/2 inline-flex h-9 w-9 sm:h-8 sm:w-8 touch-manipulation items-center justify-center rounded-md text-muted transition hover:bg-surface-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 disabled:pointer-events-none disabled:opacity-40"
          >
            <Calendar className="h-4 w-4" aria-hidden="true" />
          </button>
          {calendarOpen ? (
            <div
              role="dialog"
              aria-label={`Lịch chọn ngày (${ariaLabelProp ?? ariaLabel ?? "dd/mm/yyyy"})`}
              data-testid={dataTestId ? `${dataTestId}-calendar-popover` : undefined}
              className="absolute right-0 top-full z-40 mt-1.5 w-72 max-w-[calc(100vw-2rem)] rounded-xl border border-border bg-surface p-3 shadow-lg"
            >
              <div className="mb-2 flex items-center justify-between gap-2">
                <button
                  type="button"
                  aria-label="Tháng trước"
                  data-testid={dataTestId ? `${dataTestId}-calendar-prev` : undefined}
                  onClick={() => setViewMonth((cur) => shiftCalendarMonth(cur.year, cur.month, -1))}
                  className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-border bg-surface text-foreground hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                >
                  <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                </button>
                <span
                  data-testid={dataTestId ? `${dataTestId}-calendar-title` : undefined}
                  className="text-sm font-semibold text-foreground"
                >
                  Tháng {viewMonth.month}/{viewMonth.year}
                </span>
                <button
                  type="button"
                  aria-label="Tháng sau"
                  data-testid={dataTestId ? `${dataTestId}-calendar-next` : undefined}
                  onClick={() => setViewMonth((cur) => shiftCalendarMonth(cur.year, cur.month, 1))}
                  className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-border bg-surface text-foreground hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                >
                  <ChevronRight className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
              <div className="mb-2 grid grid-cols-2 gap-1.5">
                <select
                  aria-label="Chọn tháng"
                  data-testid={dataTestId ? `${dataTestId}-calendar-month` : undefined}
                  value={viewMonth.month}
                  onChange={(event) => {
                    const nextMonth = Number(event.currentTarget.value);
                    if (Number.isInteger(nextMonth) && nextMonth >= 1 && nextMonth <= 12) {
                      setViewMonth((cur) => ({ ...cur, month: nextMonth }));
                    }
                  }}
                  className="h-7 w-full rounded-md border border-border bg-surface px-1.5 text-xs font-medium text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                >
                  {VN_CALENDAR_MONTHS.map((label, idx) => (
                    <option key={label} value={idx + 1}>
                      {label}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Chọn năm"
                  data-testid={dataTestId ? `${dataTestId}-calendar-year` : undefined}
                  value={viewMonth.year}
                  onChange={(event) => {
                    const nextYear = Number(event.currentTarget.value);
                    if (Number.isInteger(nextYear) && nextYear >= 1900 && nextYear <= 2100) {
                      setViewMonth((cur) => ({ ...cur, year: nextYear }));
                    }
                  }}
                  className="h-7 w-full rounded-md border border-border bg-surface px-1.5 text-xs font-medium text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                >
                  {yearOptions.map((y) => (
                    <option key={y} value={y}>
                      {y}
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-7 gap-1 text-center text-[11px] font-semibold text-muted">
                {VN_CALENDAR_WEEKDAYS.map((weekday) => (
                  <span key={weekday} className="py-1">
                    {weekday}
                  </span>
                ))}
              </div>
              <div className="mt-1 grid grid-cols-7 gap-1">
                {calendarCells.map((cell) =>
                  cell.kind === "pad" ? (
                    <span key={cell.key} className="h-8 w-full" aria-hidden="true" />
                  ) : (
                    <button
                      key={cell.key}
                      type="button"
                      disabled={cell.disabled}
                      aria-label={formatVnDate(cell.iso, cell.iso)}
                      aria-pressed={cell.isSelected}
                      data-testid={dataTestId ? `${dataTestId}-day-${cell.iso}` : undefined}
                      onClick={() => commitCalendarIso(cell.iso)}
                      className={[
                        "inline-flex h-8 w-full items-center justify-center rounded-md text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
                        cell.isSelected
                          ? "bg-primary text-on-primary shadow-sm"
                          : cell.isToday
                            ? "border border-primary/60 text-primary hover:bg-surface-muted"
                            : "text-foreground hover:bg-surface-muted",
                        cell.disabled ? "cursor-not-allowed opacity-35 hover:bg-transparent" : "",
                      ]
                        .filter(Boolean)
                        .join(" ")}
                    >
                      {cell.day}
                    </button>
                  ),
                )}
              </div>
              <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-border pt-2">
                <button
                  type="button"
                  disabled={!canPickToday}
                  data-testid={dataTestId ? `${dataTestId}-calendar-today` : undefined}
                  onClick={() => commitCalendarIso(todayIso)}
                  className="rounded-md px-2 py-1 text-xs font-medium text-primary hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  Hôm nay
                </button>
                {!required ? (
                  <button
                    type="button"
                    data-testid={dataTestId ? `${dataTestId}-calendar-clear` : undefined}
                    onClick={() => commitCalendarIso("")}
                    className="rounded-md px-2 py-1 text-xs font-medium text-muted hover:bg-surface-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                  >
                    Xóa ngày
                  </button>
                ) : null}
              </div>
            </div>
          ) : null}
        </div>
      ) : (
        inputEl
      )}
      {visibleError !== null ? (
        <p
          id={errorId}
          role="alert"
          data-testid={dataTestId ? `${dataTestId}-error` : undefined}
          className="mt-1 text-xs text-rose-700 dark:text-rose-400"
        >
          {visibleError}
        </p>
      ) : null}
    </span>
  );
}
