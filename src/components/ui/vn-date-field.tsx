"use client";

import { useState, type KeyboardEvent } from "react";

import { formatVnDate, parseVnDateInputToIso } from "@/lib/vn-date-format";

export type VnDateFieldProps = {
  id?: string;
  name?: string;
  value: string;
  onChange: (iso: string) => void;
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

export type VnDateCommitDecision =
  | { kind: "commit"; iso: string; display: string }
  | { kind: "revert"; display: string };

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

/** Pure decision for committing/reverting a draft on blur or Enter. */
export function decideVnDateCommit(input: {
  draft: string;
  currentValue: string;
  required?: boolean;
  min?: string;
  max?: string;
}): VnDateCommitDecision {
  const trimmed = input.draft.trim();
  if (trimmed === "") {
    if (input.required) {
      return { kind: "revert", display: formatVnDate(input.currentValue, "") };
    }
    return { kind: "commit", iso: "", display: "" };
  }

  const iso = parseVnDateInputToIso(trimmed);
  if (iso === null || !isWithinVnDateBounds(iso, input.min, input.max)) {
    return { kind: "revert", display: formatVnDate(input.currentValue, "") };
  }

  return { kind: "commit", iso, display: formatVnDate(iso, "") };
}

/**
 * Locale-independent Vietnamese date input (`dd/mm/yyyy`) backed by ISO `YYYY-MM-DD` state.
 * Never renders `<input type="date">`, preventing browser-locale MM/DD/YYYY drift.
 */
export function VnDateField({
  id,
  name,
  value,
  onChange,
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
  const [syncedValue, setSyncedValue] = useState(value);
  const [draft, setDraft] = useState(() => formatVnDate(value, ""));

  // Sync display when parent changes `value` externally (reset, preset, server reload).
  let currentDraft = draft;
  if (syncedValue !== value) {
    currentDraft = formatVnDate(value, "");
    setSyncedValue(value);
    setDraft(currentDraft);
  }

  const commit = (): boolean => {
    const decision = decideVnDateCommit({
      draft: currentDraft,
      currentValue: value,
      required,
      min,
      max,
    });
    if (decision.kind === "revert") {
      setSyncedValue(value);
      setDraft(decision.display);
      return false;
    }
    setSyncedValue(decision.iso);
    setDraft(decision.display);
    if (decision.iso !== value) {
      onChange(decision.iso);
    }
    return true;
  };

  const handleChange = (nextDraft: string) => {
    setDraft(nextDraft);
    const trimmed = nextDraft.trim();
    if (trimmed === "") {
      if (!required && value !== "") {
        setSyncedValue("");
        onChange("");
      }
      return;
    }
    const iso = parseVnDateInputToIso(trimmed);
    if (iso !== null && isWithinVnDateBounds(iso, min, max) && iso !== value) {
      setSyncedValue(iso);
      onChange(iso);
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      const committed = commit();
      if (!committed) event.preventDefault();
      return;
    }
    if (event.key === "Escape") {
      setSyncedValue(value);
      setDraft(formatVnDate(value, ""));
    }
  };

  return (
    <input
      id={id}
      name={name}
      type="text"
      inputMode="numeric"
      autoComplete="off"
      placeholder={placeholder}
      aria-label={ariaLabelProp ?? ariaLabel}
      className={className}
      disabled={disabled}
      required={required}
      title={title}
      data-testid={dataTestId}
      value={currentDraft}
      onChange={(event) => handleChange(event.currentTarget.value)}
      onBlur={() => {
        commit();
      }}
      onKeyDown={handleKeyDown}
    />
  );
}
