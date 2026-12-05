"use client";

import { useEffect, useRef, useState } from "react";

const DEFAULT_PORTAL_FALLBACK_LOGO_SRC = "/brand/hrpartner-logo.png";

export type PortalBrandLogoProps = {
  src?: string;
  fallbackSrc?: string;
  alt: string;
  className?: string;
};

/**
 * Renders the public jobs portal logo using a plain `<img>` so custom aspect
 * ratios (e.g. wide banners or tall marks) are preserved cleanly via CSS, with
 * automatic fallback to `fallbackSrc` on asset load failure (including
 * pre-hydration 404s). Never reads BI appearance preview context.
 */
export function PortalBrandLogo({
  src,
  fallbackSrc = DEFAULT_PORTAL_FALLBACK_LOGO_SRC,
  alt,
  className,
}: PortalBrandLogoProps) {
  const resolvedFallback =
    fallbackSrc?.trim() || DEFAULT_PORTAL_FALLBACK_LOGO_SRC;
  const effectiveSrc = src?.trim() || resolvedFallback;

  const imgRef = useRef<HTMLImageElement>(null);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const currentSrc =
    failedSrc === effectiveSrc ? resolvedFallback : effectiveSrc;

  useEffect(() => {
    const img = imgRef.current;
    if (
      img &&
      img.complete &&
      img.naturalWidth === 0 &&
      currentSrc !== resolvedFallback
    ) {
      queueMicrotask(() => {
        setFailedSrc(effectiveSrc);
      });
    }
  }, [currentSrc, effectiveSrc, resolvedFallback]);

  return (
    /* eslint-disable-next-line @next/next/no-img-element */
    <img
      ref={imgRef}
      src={currentSrc}
      alt={alt}
      className={className}
      onError={() => {
        if (currentSrc !== resolvedFallback) {
          setFailedSrc(effectiveSrc);
        }
      }}
    />
  );
}
