"use client";
/* eslint-disable @next/next/no-img-element */

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import {
  ExternalLink,
  RotateCcw,
  RotateCw,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";

export type ImageLightboxTarget = {
  src: string;
  alt: string;
  title?: string;
  subtitle?: string;
};

export type ImageLightboxDialogProps = {
  target: ImageLightboxTarget | null;
  onClose: () => void;
};

const MIN_ZOOM = 50;
const MAX_ZOOM = 400;
const ZOOM_STEP = 25;

export function ImageLightboxDialog({
  target,
  onClose,
}: ImageLightboxDialogProps) {
  const [zoomPercent, setZoomPercent] = useState(100);
  const [rotationDeg, setRotationDeg] = useState(0);
  const targetSrc = target?.src ?? null;

  useEffect(() => {
    if (!targetSrc) return;
    queueMicrotask(() => {
      setZoomPercent(100);
      setRotationDeg(0);
    });
  }, [targetSrc]);

  useEffect(() => {
    if (!target) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      } else if (event.key === "+" || event.key === "=") {
        event.preventDefault();
        setZoomPercent((prev) => Math.min(MAX_ZOOM, prev + ZOOM_STEP));
      } else if (event.key === "-") {
        event.preventDefault();
        setZoomPercent((prev) => Math.max(MIN_ZOOM, prev - ZOOM_STEP));
      } else if (event.key === "0") {
        event.preventDefault();
        setZoomPercent(100);
        setRotationDeg(0);
      } else if (event.key.toLowerCase() === "r") {
        event.preventDefault();
        setRotationDeg((prev) => (prev + 90) % 360);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [target, onClose]);

  if (!target || typeof document === "undefined") {
    return null;
  }

  const zoomScale = zoomPercent / 100;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={target.title ?? target.alt}
      data-testid="bi-image-lightbox"
      className="fixed inset-0 z-[120] flex flex-col bg-black/88 backdrop-blur-sm"
      onClick={onClose}
    >
      {/* Top Toolbar */}
      <div
        className="flex flex-wrap items-center justify-between gap-2 border-b border-white/15 bg-black/75 px-4 py-2.5 text-white"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-semibold">
            {target.title ?? target.alt}
          </div>
          {target.subtitle ? (
            <div className="truncate text-xs text-white/70">
              {target.subtitle}
            </div>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            aria-label="Thu nhỏ"
            data-testid="bi-image-lightbox-zoom-out"
            disabled={zoomPercent <= MIN_ZOOM}
            onClick={() =>
              setZoomPercent((prev) => Math.max(MIN_ZOOM, prev - ZOOM_STEP))
            }
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-white/20 bg-white/10 text-white hover:bg-white/20 disabled:opacity-40"
            title="Thu nhỏ (-)"
          >
            <ZoomOut className="h-4 w-4" aria-hidden="true" />
          </button>

          <span
            data-testid="bi-image-lightbox-zoom-value"
            className="min-w-[3.25rem] text-center font-mono text-xs font-semibold tabular-nums"
          >
            {zoomPercent}%
          </span>

          <button
            type="button"
            aria-label="Phóng to"
            data-testid="bi-image-lightbox-zoom-in"
            disabled={zoomPercent >= MAX_ZOOM}
            onClick={() =>
              setZoomPercent((prev) => Math.min(MAX_ZOOM, prev + ZOOM_STEP))
            }
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-white/20 bg-white/10 text-white hover:bg-white/20 disabled:opacity-40"
            title="Phóng to (+)"
          >
            <ZoomIn className="h-4 w-4" aria-hidden="true" />
          </button>

          <button
            type="button"
            aria-label="Đặt lại tỷ lệ 100%"
            data-testid="bi-image-lightbox-reset"
            onClick={() => {
              setZoomPercent(100);
              setRotationDeg(0);
            }}
            className="inline-flex h-8 items-center gap-1 rounded-lg border border-white/20 bg-white/10 px-2.5 text-xs font-medium text-white hover:bg-white/20"
            title="Đặt lại 100% (phím 0)"
          >
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
            100%
          </button>

          <button
            type="button"
            aria-label="Xoay 90 độ"
            data-testid="bi-image-lightbox-rotate"
            onClick={() => setRotationDeg((prev) => (prev + 90) % 360)}
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-white/20 bg-white/10 text-white hover:bg-white/20"
            title="Xoay 90° (phím R)"
          >
            <RotateCw className="h-4 w-4" aria-hidden="true" />
          </button>

          <a
            href={target.src}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex h-8 items-center gap-1 rounded-lg border border-white/20 bg-white/10 px-2.5 text-xs font-medium text-white hover:bg-white/20"
            title="Mở ảnh gốc ở tab mới"
          >
            <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            Tab mới
          </a>

          <button
            type="button"
            aria-label="Đóng xem ảnh"
            data-testid="bi-image-lightbox-close"
            onClick={onClose}
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-white/25 bg-white/15 text-white hover:bg-white/25"
            title="Đóng (Esc)"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Scrollable Zoom Canvas */}
      <div
        className="flex-1 overflow-auto p-4 sm:p-6"
        onWheel={(event) => {
          event.preventDefault();
          const delta = event.deltaY < 0 ? ZOOM_STEP : -ZOOM_STEP;
          setZoomPercent((prev) =>
            Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, prev + delta))
          );
        }}
      >
        <div className="flex min-h-full min-w-full items-center justify-center">
          <img
            src={target.src}
            alt={target.alt}
            data-testid="bi-image-lightbox-img"
            onClick={(event) => {
              event.stopPropagation();
              setZoomPercent((prev) => (prev <= 110 ? 200 : 100));
            }}
            style={{
              transform: `scale(${zoomScale}) rotate(${rotationDeg}deg)`,
              transformOrigin: "center center",
            }}
            className={`max-h-[82vh] max-w-[92vw] rounded-lg bg-black/40 object-contain shadow-2xl transition-transform duration-150 ${
              zoomPercent > 110 ? "cursor-zoom-out" : "cursor-zoom-in"
            }`}
          />
        </div>
      </div>

      {/* Bottom Hint */}
      <div
        className="border-t border-white/10 bg-black/70 px-4 py-1.5 text-center text-[11px] text-white/65"
        onClick={(event) => event.stopPropagation()}
      >
        Bấm vào ảnh để phóng to 200% / thu về 100% · Cuộn chuột để thu phóng ·
        Nhấn R để xoay · Nhấn Esc hoặc vùng tối để đóng
      </div>
    </div>,
    document.body
  );
}
