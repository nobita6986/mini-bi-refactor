"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";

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
}: VnDateFieldProps) {
  const generatedErrorId = useId();
  const errorId = id ? `${id}-vn-date-error` : generatedErrorId;

  const [syncedValue, setSyncedValue] = useState(value);
  const [draft, setDraft] = useState(() => formatVnDate(value, ""));
  const [showError, setShowError] = useState(false);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const lastReportedValidityRef = useRef<boolean | null>(null);
  const onValidityChangeRef = useRef(onValidityChange);

  // Sync display when parent changes `value` externally (reset, preset, server reload).
  let currentDraft = draft;
  let currentShowError = showError;
  if (syncedValue !== value) {
    currentDraft = formatVnDate(value, "");
    currentShowError = false;
    setSyncedValue(value);
    setDraft(currentDraft);
    setShowError(false);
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
      const restored = formatVnDate(value, "");
      latestRef.current = { draft: restored, required, min, max };
      setShowError(false);
      setSyncedValue(value);
      setDraft(restored);
    }
  };

  const isFullWidth = typeof className === "string" && /\bw-full\b/.test(className);
  const wrapperClass = isFullWidth ? "flex w-full min-w-0 flex-col" : "inline-flex min-w-0 flex-col";
  const inputClassName = [
    className ?? "",
    visibleError !== null
      ? "border-rose-600 focus-visible:ring-rose-500/30 dark:border-rose-400"
      : "",
  ]
    .filter(Boolean)
    .join(" ") || undefined;

  return (
    <span className={wrapperClass}>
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
        disabled={disabled}
        required={required}
        title={title}
        data-testid={dataTestId}
        value={currentDraft}
        onChange={(event) => handleChange(event.currentTarget.value)}
        onBlur={handleBlur}
        onKeyDown={handleKeyDown}
      />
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
