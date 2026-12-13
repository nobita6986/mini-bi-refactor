"use client";

import { ChevronLeft, ChevronRight, Lock, X } from "lucide-react";
import { useEffect } from "react";
import { createPortal } from "react-dom";

import { cn } from "@/lib/utils";

export type ProjectMediaLightboxItem = {
  photoId: string;
  url: string;
  caption?: string | null;
  albumTitle?: string | null;
  isPublic?: boolean;
  width?: number;
  height?: number;
};

export type ProjectMediaLightboxProps = {
  open: boolean;
  items: readonly ProjectMediaLightboxItem[];
  currentIndex: number;
  onIndexChange: (nextIndex: number) => void;
  onClose: () => void;
  dataTestIdPrefix?: string;
};

export function ProjectMediaLightbox({
  open,
  items,
  currentIndex,
  onIndexChange,
  onClose,
  dataTestIdPrefix = "project-media",
}: ProjectMediaLightboxProps) {
  const total = items.length;
  const safeIndex =
    total > 0 ? Math.min(Math.max(0, currentIndex), total - 1) : 0;
  const current = total > 0 ? items[safeIndex] : null;
  const canNavigate = total > 1;

  useEffect(() => {
    if (!open || total === 0) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
        return;
      }
      if (event.key === "ArrowLeft" && total > 1) {
        event.preventDefault();
        event.stopPropagation();
        onIndexChange((safeIndex - 1 + total) % total);
        return;
      }
      if (event.key === "ArrowRight" && total > 1) {
        event.preventDefault();
        event.stopPropagation();
        onIndexChange((safeIndex + 1) % total);
      }
    };

    window.addEventListener("keydown", handleKeyDown, { capture: true });
    return () => {
      window.removeEventListener("keydown", handleKeyDown, { capture: true });
    };
  }, [onClose, onIndexChange, open, safeIndex, total]);

  if (!open || !current) return null;

  const content = (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={current.caption || current.albumTitle || "Xem ảnh dự án"}
      data-testid={`${dataTestIdPrefix}-lightbox`}
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
      className="pointer-events-auto fixed inset-0 z-[80] flex flex-col justify-between overflow-hidden bg-slate-950/92 p-3 text-white backdrop-blur-sm sm:p-5"
    >
      {/* Top Bar */}
      <div className="mx-auto flex w-full max-w-6xl min-w-0 items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {current.albumTitle ? (
            <span
              data-testid={`${dataTestIdPrefix}-lightbox-album`}
              className="truncate max-w-[60vw] text-sm font-semibold text-white sm:max-w-md"
            >
              {current.albumTitle}
            </span>
          ) : null}
          {current.isPublic === false ? (
            <span
              data-testid={`${dataTestIdPrefix}-lightbox-private-badge`}
              className="inline-flex shrink-0 items-center gap-1 rounded-full border border-amber-400/40 bg-amber-500/20 px-2.5 py-0.5 text-xs font-medium text-amber-200"
            >
              <Lock className="h-3 w-3" aria-hidden="true" />
              Chỉ nội bộ
            </span>
          ) : null}
          <span
            data-testid={`${dataTestIdPrefix}-lightbox-counter`}
            className="shrink-0 rounded-full bg-white/10 px-2.5 py-0.5 text-xs font-medium tabular-nums text-white/90"
          >
            {safeIndex + 1} / {total}
          </span>
        </div>

        <button
          type="button"
          onClick={onClose}
          aria-label="Đóng trình xem ảnh"
          data-testid={`${dataTestIdPrefix}-lightbox-close`}
          className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-white/20 bg-white/10 text-base font-medium text-white transition hover:bg-white/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60"
        >
          <span aria-hidden="true" className="sr-only">
            ✕
          </span>
          <X className="h-5 w-5" aria-hidden="true" />
        </button>
      </div>

      {/* Main Image Stage */}
      <div
        onClick={(event) => {
          if (event.target === event.currentTarget) {
            onClose();
          }
        }}
        className="relative mx-auto flex min-h-0 w-full max-w-6xl flex-1 items-center justify-center gap-2 py-3 sm:gap-4"
      >
        {canNavigate ? (
          <button
            type="button"
            onClick={() => onIndexChange((safeIndex - 1 + total) % total)}
            aria-label="Ảnh trước"
            data-testid={`${dataTestIdPrefix}-lightbox-prev`}
            className={cn(
              "inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-white/20 bg-black/50 text-white transition hover:bg-white/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60 sm:h-11 sm:w-11",
              "max-sm:absolute max-sm:left-1 max-sm:z-10",
            )}
          >
            <ChevronLeft className="h-5 w-5" aria-hidden="true" />
          </button>
        ) : null}

        <div className="flex min-w-0 max-w-full items-center justify-center">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={current.url}
            alt={current.caption || current.albumTitle || "Ảnh dự án"}
            data-testid={`${dataTestIdPrefix}-lightbox-image`}
            className="max-h-[75dvh] max-w-[90vw] rounded-xl object-contain shadow-2xl select-none"
          />
        </div>

        {canNavigate ? (
          <button
            type="button"
            onClick={() => onIndexChange((safeIndex + 1) % total)}
            aria-label="Ảnh tiếp theo"
            data-testid={`${dataTestIdPrefix}-lightbox-next`}
            className={cn(
              "inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-white/20 bg-black/50 text-white transition hover:bg-white/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60 sm:h-11 sm:w-11",
              "max-sm:absolute max-sm:right-1 max-sm:z-10",
            )}
          >
            <ChevronRight className="h-5 w-5" aria-hidden="true" />
          </button>
        ) : null}
      </div>

      {/* Caption Footer */}
      <div className="mx-auto flex min-h-8 w-full max-w-3xl min-w-0 items-center justify-center text-center">
        {current.caption ? (
          <p
            data-testid={`${dataTestIdPrefix}-lightbox-caption`}
            className="max-w-full break-words rounded-full bg-black/45 px-4 py-1.5 text-xs text-white/95 sm:text-sm"
          >
            {current.caption}
          </p>
        ) : null}
      </div>
    </div>
  );

  if (typeof document !== "undefined") {
    return createPortal(content, document.body);
  }
  return content;
}
