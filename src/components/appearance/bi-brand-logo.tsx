"use client";

import { useEffect, useRef, useState } from "react";

import { useOptionalBiAppearancePreview } from "./bi-appearance-preview";

const DEFAULT_FALLBACK_LOGO_SRC = "/brand/hrpartner-logo.png";

export type BiBrandLogoProps = {
  defaultName: string;
  defaultLogoSrc: string;
  fallbackLogoSrc?: string;
  logoAlt?: string;
  logoWidth?: number;
  logoHeight?: number;
  className?: string;
  nameClassName?: string;
  allowPreview?: boolean;
  showName?: boolean;
};

/**
 * Renders the organization brand mark (with automatic fallback to the static
 * HRPartner logo on asset error, including pre-hydration 404s) and optional
 * brand label, honoring tab-scoped appearance preview state only when
 * `allowPreview === true`.
 */
export function BiBrandLogo({
  defaultName,
  defaultLogoSrc,
  fallbackLogoSrc = DEFAULT_FALLBACK_LOGO_SRC,
  logoAlt,
  logoWidth,
  logoHeight,
  className,
  nameClassName,
  allowPreview = false,
  showName = true,
}: BiBrandLogoProps) {
  const previewContext = useOptionalBiAppearancePreview();
  const activePreview = allowPreview ? previewContext?.preview : null;

  const effectiveName = activePreview?.brandName?.trim() || defaultName;
  const effectiveLogoSrc = activePreview?.logoUrl?.trim() || defaultLogoSrc;
  const resolvedFallback = fallbackLogoSrc || DEFAULT_FALLBACK_LOGO_SRC;

  const imgRef = useRef<HTMLImageElement>(null);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const currentSrc =
    failedSrc === effectiveLogoSrc ? resolvedFallback : effectiveLogoSrc;

  useEffect(() => {
    const img = imgRef.current;
    if (
      img &&
      img.complete &&
      img.naturalWidth === 0 &&
      currentSrc !== resolvedFallback
    ) {
      queueMicrotask(() => {
        setFailedSrc(effectiveLogoSrc);
      });
    }
  }, [currentSrc, effectiveLogoSrc, resolvedFallback]);

  return (
    <>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        ref={imgRef}
        src={currentSrc}
        alt={logoAlt ?? effectiveName}
        width={logoWidth}
        height={logoHeight}
        className={className}
        onError={() => {
          if (currentSrc !== resolvedFallback) {
            setFailedSrc(effectiveLogoSrc);
          }
        }}
      />
      {showName ? <span className={nameClassName}>{effectiveName}</span> : null}
    </>
  );
}

/** Renders the organization brand name with optional tab-scoped preview override. */
export function BiBrandName({
  defaultName,
  className,
  allowPreview = false,
}: {
  defaultName: string;
  className?: string;
  allowPreview?: boolean;
}) {
  const previewContext = useOptionalBiAppearancePreview();
  const activePreview = allowPreview ? previewContext?.preview : null;
  const effectiveName = activePreview?.brandName?.trim() || defaultName;

  return <span className={className}>{effectiveName}</span>;
}
