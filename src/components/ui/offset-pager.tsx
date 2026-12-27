import { cn } from "@/lib/utils";

const PAGER_BUTTON_CLASS =
  "inline-flex min-h-11 sm:min-h-9 items-center justify-center rounded-lg border border-border bg-surface px-3.5 text-xs sm:text-sm font-medium text-foreground whitespace-nowrap shrink-0 " +
  "hover:bg-muted/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 disabled:cursor-not-allowed disabled:opacity-50";

export function OffsetPager({
  page,
  pageCount,
  total,
  ariaLabel = "Phân trang danh sách",
  previousLabel = "Trang trước",
  nextLabel = "Trang sau",
  previousDisabled,
  nextDisabled,
  disabled = false,
  pageSize,
  pageSizeOptions,
  pageSizeUnitLabel = "hồ sơ / trang",
  pageSizeAriaLabel = "Số dòng mỗi trang",
  pageSizeTestId,
  onPageSizeChange,
  onPageChange,
  className,
}: {
  page: number;
  pageCount: number;
  total?: number;
  ariaLabel?: string;
  previousLabel?: string;
  nextLabel?: string;
  previousDisabled?: boolean;
  nextDisabled?: boolean;
  disabled?: boolean;
  pageSize?: number;
  pageSizeOptions?: readonly number[];
  pageSizeUnitLabel?: string;
  pageSizeAriaLabel?: string;
  pageSizeTestId?: string;
  onPageSizeChange?: (nextPageSize: number) => void;
  onPageChange: (nextPage: number) => void;
  className?: string;
}) {
  const safePageCount = Math.max(1, pageCount);
  const showPageSizeSelector =
    typeof pageSize === "number" &&
    Array.isArray(pageSizeOptions) &&
    pageSizeOptions.length > 0 &&
    typeof onPageSizeChange === "function";
  return (
    <div
      className={cn(
        "mt-4 flex flex-col gap-3 border-t border-border pt-3 text-xs sm:text-sm sm:flex-row sm:items-center sm:justify-between",
        className,
      )}
    >
      <p aria-live="polite" className="text-muted font-mono tabular-nums">
        Trang {page} / {safePageCount}
        {typeof total === "number" ? ` · ${total} kết quả` : ""}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {showPageSizeSelector ? (
          <select
            aria-label={pageSizeAriaLabel}
            data-testid={pageSizeTestId}
            disabled={disabled}
            value={pageSize}
            onChange={(e) => onPageSizeChange(Number(e.target.value))}
            className="min-h-11 sm:min-h-9 rounded-lg border border-border bg-surface px-2.5 text-xs sm:text-sm font-medium text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {pageSizeOptions.map((opt) => (
              <option key={opt} value={opt}>
                {opt} {pageSizeUnitLabel}
              </option>
            ))}
          </select>
        ) : null}
        <nav aria-label={ariaLabel} className="flex items-center gap-2">
          <button
            type="button"
            className={PAGER_BUTTON_CLASS}
            disabled={previousDisabled ?? (disabled || page <= 1)}
            onClick={() => onPageChange(Math.max(1, page - 1))}
          >
            {previousLabel}
          </button>
          <button
            type="button"
            className={PAGER_BUTTON_CLASS}
            disabled={nextDisabled ?? (disabled || page >= safePageCount)}
            onClick={() => onPageChange(Math.min(safePageCount, page + 1))}
          >
            {nextLabel}
          </button>
        </nav>
      </div>
    </div>
  );
}
