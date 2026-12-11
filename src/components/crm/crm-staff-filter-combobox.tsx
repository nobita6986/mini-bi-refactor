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

export type CrmStaffOption = {
  app_user_id: string;
  display_name: string;
  keywords?: string | null;
};

export type CrmStaffFilterEntry = {
  app_user_id: string;
  display_name: string;
};

const ALL_STAFF_DEFAULT_LABEL = "Tất cả nhân sự";

function normalizeStaffDisplayName(
  displayName: string | null | undefined,
  fallbackId: string,
): string {
  const trimmed = (displayName ?? "").trim();
  return trimmed.length > 0 ? trimmed : fallbackId;
}

/**
 * Sort CRM assignees in Vietnamese locale order (so e.g. "Đào Xuân Hải" sorts
 * with D/Đ rather than after lowercase ASCII usernames under SQL C-collation).
 */
export function sortCrmAssigneesVi<
  T extends { app_user_id: string; display_name: string },
>(assignees: readonly T[]): T[] {
  return [...assignees].sort((a, b) => {
    const aName = normalizeStaffDisplayName(a.display_name, a.app_user_id);
    const bName = normalizeStaffDisplayName(b.display_name, b.app_user_id);
    const baseCmp = aName.localeCompare(bName, "vi", { sensitivity: "base" });
    if (baseCmp !== 0) return baseCmp;
    const exactCmp = aName.localeCompare(bName, "vi");
    if (exactCmp !== 0) return exactCmp;
    return a.app_user_id.localeCompare(b.app_user_id);
  });
}

function filterPreSortedCrmStaffOptions(
  sorted: readonly CrmStaffOption[],
  rawQuery: string,
  emptyOptionLabel: string | null,
): CrmStaffFilterEntry[] {
  const searchable = [
    ...(emptyOptionLabel !== null
      ? [
          {
            id: "",
            label: emptyOptionLabel,
            keywords: undefined as string | undefined,
            app_user_id: "",
            display_name: emptyOptionLabel,
          },
        ]
      : []),
    ...sorted.map((item) => {
      const displayName = normalizeStaffDisplayName(
        item.display_name,
        item.app_user_id,
      );
      return {
        // Keep `id` empty so filterCatalogSearchOptions does not match hex substrings of UUIDs.
        id: "",
        label: displayName,
        keywords: item.keywords?.trim() || undefined,
        app_user_id: item.app_user_id,
        display_name: displayName,
      };
    }),
  ];

  return filterCatalogSearchOptions(searchable, rawQuery).map(
    ({ app_user_id, display_name }) => ({ app_user_id, display_name }),
  );
}

/**
 * Filter sorted CRM staff options using the shared Vietnamese diacritic- and
 * case-insensitive matcher without matching random UUID characters in app_user_id.
 */
export function filterCrmStaffOptions(
  assignees: readonly CrmStaffOption[],
  rawQuery: string,
  allLabel = ALL_STAFF_DEFAULT_LABEL,
): CrmStaffFilterEntry[] {
  return filterPreSortedCrmStaffOptions(
    sortCrmAssigneesVi(assignees),
    rawQuery,
    allLabel,
  );
}

export function CrmStaffFilterCombobox({
  id,
  ariaLabel = "Lọc theo nhân sự xử lý",
  allLabel = ALL_STAFF_DEFAULT_LABEL,
  placeholder,
  includeEmptyOption = true,
  allowClear = true,
  searchPlaceholder = "Tìm tên nhân sự...",
  emptyLabel = "Không tìm thấy nhân sự phù hợp",
  assignees,
  value,
  disabled = false,
  onChange,
  dataTestId = "inbox-assignee-filter",
  initialOpen = false,
  side = "bottom",
  align = "start",
  className,
  triggerClassName,
}: {
  id?: string;
  ariaLabel?: string;
  allLabel?: string;
  placeholder?: string;
  includeEmptyOption?: boolean;
  allowClear?: boolean;
  searchPlaceholder?: string;
  emptyLabel?: string;
  assignees: readonly CrmStaffOption[];
  value: string;
  disabled?: boolean;
  onChange: (nextAppUserId: string) => void;
  dataTestId?: string;
  initialOpen?: boolean;
  side?: "top" | "right" | "bottom" | "left";
  align?: "start" | "center" | "end";
  className?: string;
  triggerClassName?: string;
}) {
  const generatedId = useId();
  const baseId = id ?? `crm-staff-filter-${generatedId}`;
  const listboxId = `${baseId}-listbox`;
  const triggerPlaceholder = placeholder ?? allLabel;

  const [open, setOpen] = useState(initialOpen);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(-1);

  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLUListElement | null>(null);

  const sortedAssignees = useMemo(
    () => sortCrmAssigneesVi(assignees),
    [assignees],
  );

  const visible = useMemo(
    () =>
      filterPreSortedCrmStaffOptions(
        sortedAssignees,
        query,
        includeEmptyOption ? allLabel : null,
      ),
    [sortedAssignees, query, includeEmptyOption, allLabel],
  );

  const selectedLabel = useMemo(() => {
    if (!value) return "";
    const match = sortedAssignees.find((u) => u.app_user_id === value);
    return match
      ? normalizeStaffDisplayName(match.display_name, match.app_user_id)
      : "";
  }, [sortedAssignees, value]);

  const effectiveActiveIndex =
    activeIndex >= 0 && activeIndex < visible.length ? activeIndex : -1;
  const activeEntry =
    effectiveActiveIndex >= 0 ? visible[effectiveActiveIndex] : undefined;
  const activeOptionDomId = activeEntry
    ? `${listboxId}-${activeEntry.app_user_id || "__all__"}`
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
      triggerRef.current?.focus();
    }
  };

  const handleOpenChange = (nextOpen: boolean) => {
    if (disabled && nextOpen) return;
    setOpen(nextOpen);
    if (!nextOpen) {
      setQuery("");
      setActiveIndex(-1);
    } else {
      const selectedIdx = visible.findIndex((opt) => opt.app_user_id === value);
      setActiveIndex(selectedIdx >= 0 ? selectedIdx : 0);
    }
  };

  const selectOption = (nextAppUserId: string) => {
    if (nextAppUserId !== value) {
      onChange(nextAppUserId);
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
        selectOption(target.app_user_id);
      }
    } else if (action === "close") {
      event.preventDefault();
      closePopover(true);
    } else if (action === "tab") {
      closePopover(false);
    }
  };

  const hasSelection = value !== "";
  const showClearBtn = allowClear && hasSelection && !disabled;
  const showResetFooter =
    includeEmptyOption &&
    allowClear &&
    hasSelection &&
    !visible.some((option) => option.app_user_id === "");

  return (
    <Popover.Root open={open} onOpenChange={handleOpenChange} modal={false}>
      <div className={cn(styles.staffFilterWrap, className ?? "w-full")}>
        <Popover.Trigger asChild>
          <button
            ref={triggerRef}
            id={baseId}
            type="button"
            disabled={disabled}
            aria-label={selectedLabel ? `${ariaLabel}: ${selectedLabel}` : ariaLabel}
            aria-haspopup="listbox"
            aria-expanded={open}
            aria-controls={open ? listboxId : undefined}
            title={selectedLabel || triggerPlaceholder}
            data-testid={dataTestId}
            data-has-selection={hasSelection ? "true" : undefined}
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
              aria-label="Tìm nhân sự theo tên"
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
                aria-label="Xóa từ khóa tìm nhân sự"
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
                const optionKey = option.app_user_id || "__all__";
                const isSelected = option.app_user_id === value;
                const isHighlighted = index === effectiveActiveIndex;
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
                    onClick={() => selectOption(option.app_user_id)}
                  >
                    <span className="min-w-0 flex-1 truncate">
                      {option.display_name}
                    </span>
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
