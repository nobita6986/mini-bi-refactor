"use client";

import type { ReportingBucket } from "@/lib/reporting/p1-reporting";
import { stableColorForKey } from "@/lib/reporting/p1-chart-data";
import { slotToCssVar } from "@/lib/theme/theme-registry";

export function TeamBucketChart({
  buckets,
  highlightedKey = null,
  selectedKey = null,
  onHoverKey,
  onFocusKey,
  onSelect,
  listAriaLabel = "Danh sách nhóm báo cáo",
}: {
  buckets: ReportingBucket[];
  highlightedKey?: string | null;
  selectedKey?: string | null;
  onHoverKey?: (key: string | null) => void;
  onFocusKey?: (key: string | null) => void;
  onSelect?: (key: string) => void;
  listAriaLabel?: string;
}) {
  const max = Math.max(...buckets.map((bucket) => bucket.recruitedCount), 0);
  const total = buckets.reduce((sum, bucket) => sum + bucket.recruitedCount, 0);

  if (onSelect) {
    return (
      <ul aria-label={listAriaLabel} className="space-y-2">
        {buckets.map((bucket) => {
          const isSelected = selectedKey === bucket.key;
          const isHighlighted = highlightedKey === bucket.key;
          const isDimmed = highlightedKey !== null && !isHighlighted;
          const pct = total > 0 ? Math.round((bucket.recruitedCount / total) * 100) : 0;
          return (
            <li key={bucket.key}>
              <button
                type="button"
                aria-pressed={selectedKey === bucket.key}
                data-bi-highlighted={isHighlighted ? "true" : undefined}
                onMouseEnter={onHoverKey ? () => onHoverKey(bucket.key) : undefined}
                onMouseLeave={onHoverKey ? () => onHoverKey(null) : undefined}
                onFocus={onFocusKey ? () => onFocusKey(bucket.key) : undefined}
                onBlur={onFocusKey ? () => onFocusKey(null) : undefined}
                onClick={() => onSelect(bucket.key)}
                className={`cursor-pointer text-left min-h-11 sm:min-h-9 w-full grid grid-cols-1 gap-1 rounded-lg border px-2.5 py-1.5 transition-colors duration-[var(--ui-motion-hover,160ms)] focus:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 sm:grid-cols-[minmax(0,13rem)_minmax(0,1fr)_auto] sm:items-center sm:gap-3 ${
                  isSelected
                    ? "border-primary bg-primary/10 ring-1 ring-primary/30"
                    : isHighlighted
                      ? "border-primary/40 bg-primary/5"
                      : "border-transparent hover:border-border hover:bg-muted/10"
                }`}
              >
                <span className="min-w-0 break-words text-sm text-foreground" title={bucket.display}>
                  {bucket.display}
                </span>
                <div className="h-4 overflow-hidden rounded border border-border bg-muted/15">
                  <div
                    className="h-full min-w-0 rounded transition-opacity duration-[var(--ui-motion-hover,160ms)]"
                    style={{
                      width: max > 0 ? `${Math.round((bucket.recruitedCount / max) * 100)}%` : "0%",
                      background: slotToCssVar(stableColorForKey(bucket.key)),
                      opacity: isDimmed ? 0.35 : 1,
                    }}
                  />
                </div>
                <span className="text-right text-sm font-mono tabular-nums text-foreground">
                  {bucket.recruitedCount}
                  {buckets.length > 1 && total > 0 ? (
                    <span className="ml-1 text-xs font-normal text-muted">
                      ({pct}%)
                    </span>
                  ) : null}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    );
  }

  return (
    <div role="img" aria-label="Biểu đồ số tuyển theo nhóm" className="space-y-3">
      {buckets.map((bucket) => {
        const isHighlighted = highlightedKey === bucket.key;
        const isDimmed = highlightedKey !== null && !isHighlighted;
        return (
          <div
            key={bucket.key}
            data-bi-highlighted={isHighlighted ? "true" : undefined}
            onMouseEnter={onHoverKey ? () => onHoverKey(bucket.key) : undefined}
            onMouseLeave={onHoverKey ? () => onHoverKey(null) : undefined}
            className={`grid grid-cols-1 gap-1 rounded-lg px-2 py-1 transition-colors duration-[var(--ui-motion-hover,160ms)] sm:grid-cols-[minmax(0,13rem)_minmax(0,1fr)_auto] sm:items-center sm:gap-3 ${
              isHighlighted ? "bg-primary/10 ring-1 ring-primary/30" : ""
            }`}
          >
            <span className="min-w-0 break-words text-sm text-foreground" title={bucket.display}>
              {bucket.display}
            </span>
            <div className="h-4 overflow-hidden rounded border border-border bg-muted/15">
              <div
                className="h-full min-w-0 rounded transition-opacity duration-[var(--ui-motion-hover,160ms)]"
                style={{
                  width: max > 0 ? `${Math.round((bucket.recruitedCount / max) * 100)}%` : "0%",
                  background: slotToCssVar(stableColorForKey(bucket.key)),
                  opacity: isDimmed ? 0.35 : 1,
                }}
              />
            </div>
            <span className="text-right text-sm font-mono tabular-nums text-foreground">
              {bucket.recruitedCount}
            </span>
          </div>
        );
      })}
    </div>
  );
}
