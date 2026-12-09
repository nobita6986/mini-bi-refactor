"use client";

import { useMemo, useState } from "react";
import { Check, Plus, Tag, X } from "lucide-react";
import { Popover } from "radix-ui";

import type { CrmStage, CrmTagColorKey, CrmTagRef } from "@/lib/crm/crm-contract";
import { cn } from "@/lib/utils";
import styles from "./crm-shared.module.css";

export const CRM_TAG_COLOR_OPTIONS: ReadonlyArray<{
  key: CrmTagColorKey;
  label: string;
  dotHex: string;
}> = [
  { key: "sky", label: "Xanh trời", dotHex: "#0284c7" },
  { key: "teal", label: "Xanh ngọc", dotHex: "#0d9488" },
  { key: "blue", label: "Xanh dương", dotHex: "#2563eb" },
  { key: "indigo", label: "Chàm", dotHex: "#4f46e5" },
  { key: "amber", label: "Vàng hổ phách", dotHex: "#d97706" },
  { key: "emerald", label: "Xanh lá", dotHex: "#059669" },
  { key: "orange", label: "Cam", dotHex: "#ea580c" },
  { key: "rose", label: "Hồng đỏ", dotHex: "#e11d48" },
  { key: "violet", label: "Tím", dotHex: "#7c3aed" },
  { key: "slate", label: "Xám đá", dotHex: "#64748b" },
] as const;

export function CrmTagBadge({
  tag,
  compact,
  onRemove,
}: {
  tag: Pick<CrmTagRef, "tag_id" | "label" | "color_key">;
  compact?: boolean;
  onRemove?: () => void;
}) {
  return (
    <span
      className={styles.tagPill}
      data-color={tag.color_key}
      data-compact={compact ? "true" : undefined}
    >
      <span aria-hidden="true" className={styles.tagDot} />
      <span className="truncate max-w-[11rem]">{tag.label}</span>
      {onRemove ? (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onRemove();
          }}
          aria-label={`Gỡ tag ${tag.label}`}
          className={styles.tagRemoveBtn}
        >
          <X className="h-3 w-3" />
        </button>
      ) : null}
    </span>
  );
}

export function CrmTagPickerPopover({
  tags,
  selectedTagIds,
  currentStage,
  onToggleTag,
  busy,
  align = "left",
}: {
  tags: readonly CrmTagRef[];
  selectedTagIds: readonly string[];
  currentStage?: CrmStage | null;
  onToggleTag: (tagId: string, nextSelected: boolean) => void;
  busy?: boolean;
  align?: "left" | "right";
}) {
  const [open, setOpen] = useState(false);
  const selectedSet = useMemo(() => new Set(selectedTagIds), [selectedTagIds]);

  const { suggested, others } = useMemo(() => {
    const sug: CrmTagRef[] = [];
    const rest: CrmTagRef[] = [];
    for (const tag of tags) {
      if (currentStage && tag.stage_hint === currentStage) {
        sug.push(tag);
      } else {
        rest.push(tag);
      }
    }
    return { suggested: sug, others: rest };
  }, [tags, currentStage]);

  const renderItem = (tag: CrmTagRef) => {
    const active = selectedSet.has(tag.tag_id);
    return (
      <button
        key={tag.tag_id}
        type="button"
        disabled={busy}
        onClick={() => onToggleTag(tag.tag_id, !active)}
        className={cn(
          "flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition-colors",
          "hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
          "disabled:cursor-not-allowed disabled:opacity-50",
          active && "bg-[var(--selected-bg)] font-semibold",
        )}
      >
        <CrmTagBadge tag={tag} compact />
        <span
          aria-hidden="true"
          className={cn(
            "inline-flex h-4 w-4 shrink-0 items-center justify-center rounded border",
            active
              ? "border-primary bg-primary text-on-primary"
              : "border-border bg-surface",
          )}
        >
          {active ? <Check className="h-3 w-3" /> : null}
        </span>
      </button>
    );
  };

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          disabled={busy || tags.length === 0}
          onClick={(e) => e.stopPropagation()}
          className={cn(
            "inline-flex items-center gap-1 rounded-full border border-dashed border-border bg-surface px-2 py-0.5 text-[11px] font-medium text-muted transition-colors",
            "hover:border-primary hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
            "disabled:cursor-not-allowed disabled:opacity-50",
          )}
          aria-label="Gắn hoặc gỡ tag chăm sóc"
        >
          <Plus className="h-3 w-3" />
          <span>Tag</span>
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align={align === "right" ? "end" : "start"}
          sideOffset={6}
          data-ui-popover-motion="true"
          onClick={(e) => e.stopPropagation()}
          className={styles.popoverSurface}
        >
          <div className="mb-2 flex items-center justify-between gap-2 border-b border-border pb-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--navy)]">
              <Tag className="h-3.5 w-3.5 text-primary" />
              Tag chăm sóc
            </span>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="rounded-full p-1 text-muted hover:bg-surface-muted hover:text-foreground"
              aria-label="Đóng"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="max-h-64 space-y-2 overflow-y-auto pr-0.5">
            {suggested.length > 0 ? (
              <div className="space-y-1">
                <p className="px-1 text-[11px] font-semibold text-primary">
                  Gợi ý theo giai đoạn
                </p>
                {suggested.map(renderItem)}
              </div>
            ) : null}
            {others.length > 0 ? (
              <div className="space-y-1">
                {suggested.length > 0 ? (
                  <p className="px-1 pt-1 text-[11px] font-medium text-muted">
                    Tag khác
                  </p>
                ) : null}
                {others.map(renderItem)}
              </div>
            ) : null}
            {tags.length === 0 ? (
              <p className="py-3 text-center text-xs text-muted">
                Chưa có tag đang hoạt động.
              </p>
            ) : null}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
