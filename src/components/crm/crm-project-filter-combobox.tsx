"use client";

import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { Check, ChevronDown, Search, X } from "lucide-react";
import { Popover } from "radix-ui";

import { filterCatalogSearchOptions } from "@/lib/direct-entry/catalog-search";
import {
  moveTypeaheadIndex,
  typeaheadKeyAction,
} from "@/lib/direct-entry/typeahead";
import { cn } from "@/lib/utils";
import styles from "./crm-inbox.module.css";

export type CrmProjectOption = {
  project_id: string;
  display_name: string;
};

export type CrmProjectFilterEntry = {
  project_id: string;
  display_name: string;
};

const ALL_PROJECTS_DEFAULT_LABEL = "Tất cả dự án";

function normalizeProjectDisplayName(
  displayName: string | null | undefined,
  fallbackId: string,
): string {
  const trimmed = (displayName ?? "").trim();
  return trimmed.length > 0 ? trimmed : fallbackId;
}

/**
 * Sort CRM project options in Vietnamese locale order.
 */
export function sortCrmProjectsVi<T extends CrmProjectOption>(
  projects: readonly T[],
): T[] {
  return [...projects].sort((a, b) => {
    const aName = normalizeProjectDisplayName(a.display_name, a.project_id);
    const bName = normalizeProjectDisplayName(b.display_name, b.project_id);
    const baseCmp = aName.localeCompare(bName, "vi", { sensitivity: "base" });
    if (baseCmp !== 0) return baseCmp;
    const exactCmp = aName.localeCompare(bName, "vi");
    if (exactCmp !== 0) return exactCmp;
    return a.project_id.localeCompare(b.project_id);
  });
}

function filterPreSortedCrmProjectOptions(
  sorted: readonly CrmProjectOption[],
  rawQuery: string,
  emptyOptionLabel: string | null,
): CrmProjectFilterEntry[] {
  const searchable = [
    ...(emptyOptionLabel !== null
      ? [
          {
            id: "",
            label: emptyOptionLabel,
            project_id: "",
            display_name: emptyOptionLabel,
          },
        ]
      : []),
    ...sorted.map((item) => {
      const displayName = normalizeProjectDisplayName(
        item.display_name,
        item.project_id,
      );
      return {
        // Keep `id: item.project_id` so users can search by both project display name and project code.
        id: item.project_id,
        label: displayName,
        project_id: item.project_id,
        display_name: displayName,
      };
    }),
  ];

  return filterCatalogSearchOptions(searchable, rawQuery).map(
    ({ project_id, display_name }) => ({ project_id, display_name }),
  );
}

/**
 * Filter sorted CRM project options using Vietnamese diacritic- and
 * case-insensitive matching across both project display name and project code.
 */
export function filterCrmProjectOptions(
  projects: readonly CrmProjectOption[],
  rawQuery: string,
  allLabel: string | null = ALL_PROJECTS_DEFAULT_LABEL,
): CrmProjectFilterEntry[] {
  return filterPreSortedCrmProjectOptions(
    sortCrmProjectsVi(projects),
    rawQuery,
    allLabel,
  );
}

export function CrmProjectFilterCombobox({
  id,
  ariaLabel = "Lọc theo dự án",
  allLabel = ALL_PROJECTS_DEFAULT_LABEL,
  placeholder,
  includeEmptyOption = true,
  allowClear,
  required = false,
  searchPlaceholder = "Tìm tên hoặc mã dự án...",
  emptyLabel = "Không tìm thấy dự án phù hợp",
  projects,
  value,
  disabled = false,
  onChange,
  dataTestId = "crm-project-filter",
  initialOpen = false,
  side = "bottom",
  align = "start",
  className,
  triggerClassName,
  triggerRef: externalTriggerRef,
}: {
  id?: string;
  ariaLabel?: string;
  allLabel?: string;
  placeholder?: string;
  includeEmptyOption?: boolean;
  allowClear?: boolean;
  required?: boolean;
  searchPlaceholder?: string;
  emptyLabel?: string;
  projects: readonly CrmProjectOption[];
  value: string;
  disabled?: boolean;
  onChange: (nextProjectId: string) => void;
  dataTestId?: string;
  initialOpen?: boolean;
  side?: "top" | "right" | "bottom" | "left";
  align?: "start" | "center" | "end";
  className?: string;
  triggerClassName?: string;
  triggerRef?: (node: HTMLButtonElement | null) => void;
}) {
  const generatedId = useId();
  const baseId = id ?? `crm-project-filter-${generatedId}`;
  const listboxId = `${baseId}-listbox`;
  const triggerPlaceholder = placeholder ?? allLabel;
  const effectiveAllowClear = allowClear ?? (includeEmptyOption && !required);

  const [open, setOpen] = useState(initialOpen);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(-1);

  const internalTriggerRef = useRef<HTMLButtonElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLUListElement | null>(null);

  const assignTriggerRef = (node: HTMLButtonElement | null) => {
    internalTriggerRef.current = node;
    externalTriggerRef?.(node);
  };

  const sortedProjects = useMemo(
    () => sortCrmProjectsVi(projects),
    [projects],
  );

  const visible = useMemo(
    () =>
      filterPreSortedCrmProjectOptions(
        sortedProjects,
        query,
        includeEmptyOption ? allLabel : null,
      ),
    [sortedProjects, query, includeEmptyOption, allLabel],
  );

  const selectedLabel = useMemo(() => {
    if (!value) return "";
    const match = sortedProjects.find((p) => p.project_id === value);
    return match
      ? normalizeProjectDisplayName(match.display_name, match.project_id)
      : value;
  }, [sortedProjects, value]);

  const effectiveActiveIndex =
    activeIndex >= 0 && activeIndex < visible.length ? activeIndex : -1;
  const activeEntry =
    effectiveActiveIndex >= 0 ? visible[effectiveActiveIndex] : undefined;
  const activeOptionDomId = activeEntry
    ? `${listboxId}-${activeEntry.project_id || "__all__"}`
    : undefined;

  useEffect(() => {
    if (!open || effectiveActiveIndex < 0) return;
    const activeEl = listRef.current?.querySelector<HTMLElement>(
      '[data-active="true"]',
    );
    activeEl?.scrollIntoView?.({ block: "nearest" });
  }, [open, effectiveActiveIndex]);

  const closePopover = (restoreFocus = false) => {
    setOpen(false);
    setQuery("");
    setActiveIndex(-1);
    if (restoreFocus) {
      internalTriggerRef.current?.focus();
    }
  };

  const handleOpenChange = (nextOpen: boolean) => {
    if (disabled && nextOpen) return;
    setOpen(nextOpen);
    if (!nextOpen) {
      setQuery("");
      setActiveIndex(-1);
    } else {
      const selectedIdx = visible.findIndex((opt) => opt.project_id === value);
      setActiveIndex(selectedIdx >= 0 ? selectedIdx : 0);
    }
  };

  const selectOption = (nextProjectId: string) => {
    if (nextProjectId !== value) {
      onChange(nextProjectId);
    }
    closePopover(true);
  };

  const handleTriggerKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      handleOpenChange(true);
    }
  };

  const handleSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    const action = typeaheadKeyAction(event.key, event.nativeEvent.isComposing);
    if (action === null || action === "ignore") return;
    if (action === "down" || action === "up") {
      event.preventDefault();
      setActiveIndex((current) =>
        moveTypeaheadIndex(current, visible.length, action),
      );
    } else if (action === "commit") {
      event.preventDefault();
      const target =
        activeEntry ?? (visible.length > 0 ? visible[0] : undefined);
      if (target) {
        selectOption(target.project_id);
      }
    } else if (action === "close") {
      event.preventDefault();
      closePopover(true);
    } else if (action === "tab") {
      closePopover(false);
    }
  };

  const hasSelection = value !== "";
  const showClearBtn = effectiveAllowClear && hasSelection && !disabled;
  const showResetFooter =
    includeEmptyOption &&
    effectiveAllowClear &&
    hasSelection &&
    !visible.some((option) => option.project_id === "");

  return (
    <Popover.Root open={open} onOpenChange={handleOpenChange} modal={false}>
      <div className={cn(styles.staffFilterWrap, className ?? "w-full")}>
        <Popover.Trigger asChild>
          <button
            ref={assignTriggerRef}
            id={baseId}
            type="button"
            role="combobox"
            disabled={disabled}
            aria-label={selectedLabel ? `${ariaLabel}: ${selectedLabel}` : ariaLabel}
            aria-haspopup="listbox"
            aria-expanded={open}
            aria-controls={listboxId}
            aria-required={required ? "true" : undefined}
            title={selectedLabel || triggerPlaceholder}
            data-testid={dataTestId}
            data-has-selection={hasSelection ? "true" : undefined}
            data-required={required ? "true" : undefined}
            className={cn(
              styles.staffFilterTrigger,
              triggerClassName ?? "min-h-11 md:min-h-[2.125rem]",
              showClearBtn && styles.staffFilterTriggerHasClear,
            )}
            onKeyDown={handleTriggerKeyDown}
          >
            <span
              className={cn(
                "min-w-0 flex-1 truncate text-left",
                !selectedLabel && !includeEmptyOption && "text-muted",
              )}
            >
              {selectedLabel || triggerPlaceholder}
            </span>
            {!showClearBtn ? (
              <ChevronDown
                className="h-3.5 w-3.5 shrink-0 text-muted"
                aria-hidden="true"
              />
            ) : null}
          </button>
        </Popover.Trigger>

        {showClearBtn ? (
          <button
            type="button"
            aria-label={`Xóa lựa chọn (${triggerPlaceholder})`}
            title={triggerPlaceholder}
            data-testid={`${dataTestId}-clear`}
            className={styles.staffFilterClearBtn}
            onClick={() => {
              onChange("");
              closePopover(false);
            }}
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        ) : null}
      </div>

      <Popover.Portal>
        <Popover.Content
          side={side}
          align={align}
          sideOffset={6}
          collisionPadding={12}
          avoidCollisions
          data-bi-overlay="true"
          data-ui-popover-motion="true"
          data-testid={`${dataTestId}-popover`}
          className={cn(styles.staffPopoverSurface, "z-[100]")}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            inputRef.current?.focus();
          }}
          onEscapeKeyDown={(event) => {
            if (event.isComposing) event.preventDefault();
          }}
        >
          <div className={styles.staffSearchWrap}>
            <Search
              className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted"
              aria-hidden="true"
            />
            <input
              ref={inputRef}
              type="text"
              role="combobox"
              aria-autocomplete="list"
              aria-expanded={open}
              aria-controls={listboxId}
              aria-activedescendant={activeOptionDomId}
              aria-required={required ? "true" : undefined}
              aria-label="Tìm dự án theo tên hoặc mã"
              data-testid={`${dataTestId}-search`}
              placeholder={searchPlaceholder}
              className={styles.staffSearchInput}
              value={query}
              onChange={(event) => {
                const nextQuery = event.target.value;
                setQuery(nextQuery);
                setActiveIndex(nextQuery.trim() !== "" ? 0 : -1);
              }}
              onKeyDown={handleSearchKeyDown}
            />
            {query ? (
              <button
                type="button"
                aria-label="Xóa từ khóa tìm dự án"
                className={styles.staffSearchClearBtn}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  setQuery("");
                  setActiveIndex(0);
                  inputRef.current?.focus();
                }}
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            ) : null}
          </div>

          <ul
            ref={listRef}
            id={listboxId}
            role="listbox"
            aria-label={ariaLabel}
            data-testid={`${dataTestId}-listbox`}
            className={styles.staffListbox}
          >
            {visible.length === 0 ? (
              <li
                role="presentation"
                className="px-3 py-3 text-center text-xs text-muted"
              >
                {emptyLabel}
              </li>
            ) : (
              visible.map((option, index) => {
                const optionKey = option.project_id || "__all__";
                const isSelected = option.project_id === value;
                const isHighlighted = index === effectiveActiveIndex;
                const showCodeHint =
                  option.project_id !== "" &&
                  option.project_id.toLowerCase() !==
                    option.display_name.toLowerCase();
                return (
                  <li
                    key={optionKey}
                    id={`${listboxId}-${optionKey}`}
                    role="option"
                    aria-selected={isSelected}
                    data-selected={isSelected ? "true" : undefined}
                    data-active={isHighlighted ? "true" : undefined}
                    data-testid={`${dataTestId}-option-${optionKey}`}
                    className={styles.staffOption}
                    onMouseEnter={() => setActiveIndex(index)}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => selectOption(option.project_id)}
                  >
                    <span className="min-w-0 flex-1 truncate">
                      {option.display_name}
                    </span>
                    {showCodeHint ? (
                      <span className="shrink-0 font-mono text-[10px] text-muted">
                        {option.project_id}
                      </span>
                    ) : null}
                    {isSelected ? (
                      <Check
                        className="h-3.5 w-3.5 shrink-0 text-primary"
                        aria-hidden="true"
                      />
                    ) : null}
                  </li>
                );
              })
            )}
          </ul>

          {showResetFooter ? (
            <div className={styles.staffPopoverFooter}>
              <button
                type="button"
                data-testid={`${dataTestId}-reset`}
                className={styles.staffResetBtn}
                onClick={() => selectOption("")}
              >
                {allLabel}
              </button>
            </div>
          ) : null}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
