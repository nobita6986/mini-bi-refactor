"use client";

import { useMemo, useState, type KeyboardEvent } from "react";

import { filterCatalogSearchOptions } from "@/lib/direct-entry/catalog-search";
import { moveTypeaheadIndex, typeaheadKeyAction } from "@/lib/direct-entry/typeahead";

export type CatalogFilterOption = { id: string; label: string; keywords?: string };

const inputClass =
  "h-11 w-full rounded-lg border border-border bg-surface px-2.5 text-sm font-normal text-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring/30 disabled:cursor-not-allowed disabled:opacity-65";

/** Searchable single-select; only the stable catalog id is committed as a filter. */
export function CatalogFilterCombobox({
  id, label, allLabel, placeholder, options, value, disabled = false, onChange,
  includeAllOption = true,
  hideLabel = false,
  allowClear = false,
  clearLabel = "Xóa lựa chọn",
  searchOptionId = true,
  dataTestId,
  containerClassName = "relative flex min-w-0 flex-col gap-1 text-sm",
  labelClassName = "font-medium text-muted",
  inputClassName = inputClass,
}: {
  id: string;
  label: string;
  allLabel: string;
  placeholder: string;
  options: readonly CatalogFilterOption[];
  value: string;
  disabled?: boolean;
  onChange: (nextValue: string) => void;
  includeAllOption?: boolean;
  hideLabel?: boolean;
  allowClear?: boolean;
  clearLabel?: string;
  searchOptionId?: boolean;
  dataTestId?: string;
  containerClassName?: string;
  labelClassName?: string;
  inputClassName?: string;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(-1);
  const listId = id + "-listbox";
  const entries = useMemo<CatalogFilterOption[]>(
    () => (includeAllOption ? [{ id: "", label: allLabel }, ...options] : [...options]),
    [allLabel, includeAllOption, options],
  );
  const searchableEntries = useMemo(
    () =>
      entries.map((entry) => ({
        ...entry,
        searchId: entry.id,
        id: searchOptionId ? entry.id : "",
      })),
    [entries, searchOptionId],
  );
  const visible = useMemo<CatalogFilterOption[]>(
    () =>
      filterCatalogSearchOptions(searchableEntries, query).map((entry) => ({
        id: entry.searchId,
        label: entry.label,
        keywords: entry.keywords,
      })),
    [query, searchableEntries],
  );
  const activeId = activeIndex >= 0 && activeIndex < visible.length ? visible[activeIndex].id : undefined;
  const selectedLabel = value === "" ? ""
    : (options.find((option) => option.id === value)?.label ?? "");
  const showClearButton = allowClear && value !== "" && !disabled;

  const choose = (nextValue: string) => {
    setQuery("");
    setOpen(false);
    setActiveIndex(-1);
    onChange(nextValue);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (disabled) return;
    const action = typeaheadKeyAction(event.key, event.nativeEvent.isComposing);
    if (action === null || action === "ignore") return;
    if (action === "up" || action === "down") {
      event.preventDefault();
      setOpen(true);
      setActiveIndex((index) => moveTypeaheadIndex(index, visible.length, action));
    } else if (action === "commit") {
      if (activeId !== undefined) {
        event.preventDefault();
        choose(activeId);
      }
    } else if (action === "close") {
      if (open) {
        event.preventDefault();
        event.stopPropagation?.();
      }
      setOpen(false);
      setActiveIndex(-1);
    } else if (action === "tab") {
      setOpen(false);
      setActiveIndex(-1);
    }
  };

  return (
    <div className={containerClassName}>
      {hideLabel ? null : <label htmlFor={id} className={labelClassName}>{label}</label>}
      <div className="relative flex min-w-0 items-center">
        <input
          id={id}
          data-testid={dataTestId}
          data-selected-value={value}
          type="text"
          role="combobox"
          aria-autocomplete="list"
          aria-controls={listId}
          aria-expanded={open}
          aria-activedescendant={open && activeId !== undefined
            ? listId + "-" + encodeURIComponent(activeId) : undefined}
          className={showClearButton ? `${inputClassName} pr-8` : inputClassName}
          placeholder={placeholder}
          disabled={disabled}
          value={open ? query : selectedLabel}
          onChange={(event) => {
            if (disabled) return;
            setQuery(event.target.value);
            setActiveIndex(-1);
            setOpen(true);
          }}
          onFocus={() => {
            if (disabled) return;
            setQuery("");
            setOpen(true);
            setActiveIndex(-1);
          }}
          onClick={() => {
            if (!open && !disabled) {
              setQuery("");
              setOpen(true);
              setActiveIndex(-1);
            }
          }}
          onKeyDown={onKeyDown}
          onBlur={() => { setOpen(false); setActiveIndex(-1); }}
        />
        {showClearButton ? (
          <button
            type="button"
            aria-label={clearLabel}
            data-testid={dataTestId ? `${dataTestId}-clear` : undefined}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => choose("")}
            className="absolute right-1.5 top-1/2 -translate-y-1/2 inline-flex h-7 w-7 items-center justify-center rounded-md text-sm font-medium text-muted transition hover:bg-surface-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
          >
            <span aria-hidden="true">×</span>
          </button>
        ) : null}
      </div>
      {open ? (
        <ul id={listId} role="listbox" aria-label={label + " — gợi ý"}
          data-bi-overlay=""
          data-testid={dataTestId ? `${dataTestId}-listbox` : undefined}
          className="absolute top-full z-50 mt-1 max-h-64 w-full overflow-y-auto rounded-lg border border-border bg-surface py-1 font-normal shadow-lg">
          {visible.length === 0 ? (
            <li role="presentation" className="px-3 py-2 text-sm text-muted">Không có kết quả phù hợp</li>
          ) : visible.map((option) => (
            <li
              key={option.id === "" ? "__all__" : option.id}
              id={listId + "-" + encodeURIComponent(option.id)}
              data-option-value={option.id}
              role="option"
              aria-selected={activeId === option.id}
              className="cursor-pointer px-3 py-2 text-sm hover:bg-surface-hover aria-selected:bg-surface-hover"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => choose(option.id)}
            >
              {option.label}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
