"use client";

/**
 * P3-W07C-R6 - Editor ngay dung CHUNG cho moi be mat nhap ngay (DD/MM/YYYY).
 *
 * Ly do: input type="date" cua trinh duyet hien thi theo locale may (MM/DD/YYYY),
 * khong theo hop dong DD/MM/YYYY cua san pham. Component nay dung text input voi
 * placeholder DD/MM/YYYY, giu mot draft cuc bo de nguoi dung go tung ky tu, va chi
 * commit ISO khi ngay hop le — dong thoi tich hop lich chon nhanh (Thang/Nam/Ngay)
 * de chon ngay ma khong can go tay.
 *
 * Khong dung new Date("YYYY-MM-DD"). Chuyen doi qua formatDateToDDMM / parseDDMMToIso.
 */
import { useEffect, useRef, useState, type FocusEvent, type KeyboardEvent } from "react";
import { Calendar, ChevronLeft, ChevronRight } from "lucide-react";

import {
  DDMM_SETTLE_IDLE,
  canDdmmSettle,
  decideDdmmCommit,
  formatDateToDDMM,
  parseDDMMToIso,
  reduceDdmmSettle,
  type DdmmSettleAction,
  type DdmmSettleState,
} from "@/lib/direct-entry/direct-entry-date-format";
import {
  buildVnCalendarMonthCells,
  hcmTodayIso,
  resolveInitialCalendarMonth,
  shiftCalendarMonth,
} from "@/components/ui/vn-date-field";

export const DDMM_DATE_PLACEHOLDER = "DD/MM/YYYY";
const CALENDAR_WEEKDAYS = ["T2", "T3", "T4", "T5", "T6", "T7", "CN"] as const;
const CALENDAR_MONTH_LABELS = [
  "Tháng 1", "Tháng 2", "Tháng 3", "Tháng 4", "Tháng 5", "Tháng 6",
  "Tháng 7", "Tháng 8", "Tháng 9", "Tháng 10", "Tháng 11", "Tháng 12",
] as const;

export type DdmmDateInputProps = {
  /** Gia tri ISO "YYYY-MM-DD" dang luu. */
  value: string;
  /** Goi khi nguoi dung commit mot ngay hop le. */
  onCommit(iso: string): void;
  /**
   * Cap nhat draft hop le vao active row cua grid, chua ghi vao model cha.
   * Can thiet vi click vao vung khong focusable khong phat blur; grid se commit
   * active row khi click ra ngoai.
   */
  onDraftChange?: (iso: string | null) => void;
  ariaLabel: string;
  required?: boolean;
  disabled?: boolean;
  autoFocus?: boolean;
  /** Goi khi editor dong (Enter/blur/Escape) de react-data-grid dong cell editor. */
  onClose?: (commitChanges: boolean) => void;
  className?: string;
  /** Hien nut mo lich chon nhanh (mac dinh bat tren moi form, tat trong inline grid editor). */
  showCalendarButton?: boolean;
  dataTestId?: string;
};

export function DdmmDateInput(props: DdmmDateInputProps) {
  const {
    value,
    onCommit,
    ariaLabel,
    required = false,
    disabled = false,
    autoFocus = false,
    onClose,
    className,
    dataTestId,
  } = props;
  const showCalendarButton = props.showCalendarButton ?? !onClose;
  const [draft, setDraft] = useState(() => formatDateToDDMM(value));
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [viewMonth, setViewMonth] = useState(() =>
    resolveInitialCalendarMonth({ value, draft: formatDateToDDMM(value) }),
  );
  const inputRef = useRef<HTMLInputElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  // Dong bo khi gia tri ISO ben ngoai doi (reload/undo/commit o noi khac). Dung mau
  // "adjust state when a prop changes" cua React thay vi setState trong effect.
  const [syncedValue, setSyncedValue] = useState(value);
  if (syncedValue !== value) {
    setSyncedValue(value);
    setDraft(formatDateToDDMM(value));
  }
  useEffect(() => { if (autoFocus) inputRef.current?.focus(); }, [autoFocus]);

  useEffect(() => {
    if (!showCalendarButton || !calendarOpen || typeof document === "undefined") return;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && containerRef.current?.contains(target)) return;
      setCalendarOpen(false);
    };
    const handleDocKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        setCalendarOpen(false);
      }
    };
    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleDocKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleDocKeyDown);
    };
  }, [showCalendarButton, calendarOpen]);

  // Chan double-commit Enter -> blur, nhung van cho phep commit o luot ke tiep.
  const settle = useRef<DdmmSettleState>(DDMM_SETTLE_IDLE);
  const dispatchSettle = (action: DdmmSettleAction) => {
    settle.current = reduceDdmmSettle(settle.current, action);
  };

  const commit = (): void => {
    if (!canDdmmSettle(settle.current)) return;
    dispatchSettle("settle");
    const decision = decideDdmmCommit(draft, value);
    if (!decision.ok) {
      // Ngay sai/rong: KHONG ghi de gia tri cu; tra hien thi ve gia tri dang luu.
      setDraft(formatDateToDDMM(value));
      onClose?.(false);
      return;
    }
    if (decision.iso === value && !props.onDraftChange) {
      // Khong doi gi: chi dong editor, khong ban commit thua.
      setDraft(formatDateToDDMM(value));
      onClose?.(false);
      return;
    }
    // Co thay doi that: bao len tren. Voi react-data-grid, onCommit se dong editor
    // qua onRowChange(row, true) nen khong goi onClose them lan nua.
    onCommit(decision.iso);
    setDraft(formatDateToDDMM(decision.iso));
  };

  const commitFromCalendar = (iso: string): void => {
    if (disabled) return;
    if (iso === "" && required) return;
    dispatchSettle("edit");
    dispatchSettle("settle");
    setCalendarOpen(false);
    setDraft(formatDateToDDMM(iso));
    if (props.onDraftChange) {
      props.onDraftChange(iso === "" ? null : iso);
    }
    if (iso !== value || props.onDraftChange) {
      onCommit(iso);
    }
  };

  const toggleCalendar = () => {
    if (disabled) return;
    setCalendarOpen((prev) => {
      const nextOpen = !prev;
      if (nextOpen) {
        setViewMonth(resolveInitialCalendarMonth({ value, draft }));
      }
      return nextOpen;
    });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      setCalendarOpen(false);
      commit();
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      if (calendarOpen) {
        setCalendarOpen(false);
        return;
      }
      dispatchSettle("escape");
      setDraft(formatDateToDDMM(value));
      onClose?.(false);
    }
  };

  const onBlur = (event: FocusEvent<HTMLInputElement>) => {
    if (
      showCalendarButton &&
      containerRef.current &&
      event.relatedTarget instanceof Node &&
      containerRef.current.contains(event.relatedTarget)
    ) {
      return;
    }
    commit();
  };

  const inputClassName = [
    className ?? "",
    showCalendarButton ? "w-full pr-10" : "",
  ]
    .filter(Boolean)
    .join(" ") || undefined;

  const inputEl = (
    <input
      ref={inputRef}
      className={inputClassName}
      style={showCalendarButton ? { paddingRight: 40 } : undefined}
      type="text"
      inputMode="numeric"
      autoComplete="off"
      placeholder={DDMM_DATE_PLACEHOLDER}
      aria-label={ariaLabel}
      data-testid={dataTestId}
      required={required}
      disabled={disabled}
      value={draft}
      onChange={(event) => {
        const nextDraft = event.currentTarget.value;
        dispatchSettle("edit");
        setDraft(nextDraft);
        if (props.onDraftChange) {
          const iso = parseDDMMToIso(nextDraft);
          props.onDraftChange(iso === "" ? null : iso);
        }
      }}
      onFocus={() => { dispatchSettle("focus"); }}
      onKeyDown={onKeyDown}
      onBlur={onBlur}
    />
  );

  if (!showCalendarButton) {
    return inputEl;
  }

  const todayIso = calendarOpen ? hcmTodayIso() : "";
  const currentYear = todayIso ? Number(todayIso.slice(0, 4)) : 2026;
  const maxYear = Math.max(currentYear + 5, viewMonth.year);
  const minYear = Math.min(1940, viewMonth.year);
  const yearOptions: number[] = [];
  if (calendarOpen) {
    for (let y = maxYear; y >= minYear; y -= 1) {
      yearOptions.push(y);
    }
  }
  const parsedDraftIso = parseDDMMToIso(draft);
  const selectedIso = parsedDraftIso || value;
  const calendarCells = calendarOpen
    ? buildVnCalendarMonthCells({
        year: viewMonth.year,
        month: viewMonth.month,
        selectedIso,
        todayIso,
      })
    : [];

  return (
    <div ref={containerRef} className="relative flex w-full min-w-0 items-center">
      {inputEl}
      <button
        type="button"
        disabled={disabled}
        aria-label={`Mở lịch chọn ngày (${ariaLabel})`}
        aria-expanded={calendarOpen}
        aria-haspopup="dialog"
        data-testid={dataTestId ? `${dataTestId}-calendar-btn` : undefined}
        onMouseDown={(event) => {
          event.preventDefault();
        }}
        onClick={toggleCalendar}
        className="absolute right-1 top-1/2 -translate-y-1/2 inline-flex h-8 w-8 touch-manipulation items-center justify-center rounded-md text-muted transition hover:bg-surface-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 disabled:pointer-events-none disabled:opacity-40"
      >
        <Calendar className="h-4 w-4" aria-hidden="true" />
      </button>
      {calendarOpen ? (
        <div
          role="dialog"
          aria-label={`Lịch chọn ngày (${ariaLabel})`}
          data-testid={dataTestId ? `${dataTestId}-calendar-popover` : undefined}
          className="absolute left-0 top-full z-50 mt-1.5 w-72 max-w-[calc(100vw-2rem)] rounded-xl border border-border bg-surface p-3 shadow-lg"
        >
          <div className="mb-2 flex items-center justify-between gap-1.5">
            <button
              type="button"
              aria-label="Tháng trước"
              onMouseDown={(event) => { event.preventDefault(); }}
              onClick={() => setViewMonth((cur) => shiftCalendarMonth(cur.year, cur.month, -1))}
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-border bg-surface text-foreground hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
            >
              <ChevronLeft className="h-4 w-4" aria-hidden="true" />
            </button>
            <div className="flex min-w-0 flex-1 items-center justify-center gap-1">
              <select
                aria-label="Chọn tháng"
                value={viewMonth.month}
                onChange={(event) => {
                  const nextMonth = Number(event.currentTarget.value);
                  setViewMonth((cur) => ({ ...cur, month: nextMonth }));
                }}
                className="h-8 rounded-md border border-border bg-surface px-1.5 text-xs font-semibold text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
              >
                {CALENDAR_MONTH_LABELS.map((label, index) => (
                  <option key={label} value={index + 1}>
                    {label}
                  </option>
                ))}
              </select>
              <select
                aria-label="Chọn năm"
                value={viewMonth.year}
                onChange={(event) => {
                  const nextYear = Number(event.currentTarget.value);
                  setViewMonth((cur) => ({ ...cur, year: nextYear }));
                }}
                className="h-8 rounded-md border border-border bg-surface px-1.5 text-xs font-semibold text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
              >
                {yearOptions.map((yearOption) => (
                  <option key={yearOption} value={yearOption}>
                    {yearOption}
                  </option>
                ))}
              </select>
            </div>
            <button
              type="button"
              aria-label="Tháng sau"
              onMouseDown={(event) => { event.preventDefault(); }}
              onClick={() => setViewMonth((cur) => shiftCalendarMonth(cur.year, cur.month, 1))}
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-border bg-surface text-foreground hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
            >
              <ChevronRight className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
          <div className="grid grid-cols-7 gap-1 text-center text-[11px] font-semibold text-muted">
            {CALENDAR_WEEKDAYS.map((weekday) => (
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
                  aria-label={formatDateToDDMM(cell.iso)}
                  aria-pressed={cell.isSelected}
                  data-testid={dataTestId ? `${dataTestId}-day-${cell.iso}` : undefined}
                  onMouseDown={(event) => { event.preventDefault(); }}
                  onClick={() => commitFromCalendar(cell.iso)}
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
              data-testid={dataTestId ? `${dataTestId}-calendar-today` : undefined}
              onMouseDown={(event) => { event.preventDefault(); }}
              onClick={() => commitFromCalendar(todayIso)}
              className="rounded-md px-2 py-1 text-xs font-medium text-primary hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
            >
              Hôm nay
            </button>
            {!required ? (
              <button
                type="button"
                data-testid={dataTestId ? `${dataTestId}-calendar-clear` : undefined}
                onMouseDown={(event) => { event.preventDefault(); }}
                onClick={() => commitFromCalendar("")}
                className="rounded-md px-2 py-1 text-xs font-medium text-muted hover:bg-surface-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
              >
                Xóa ngày
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
