"use client";

import { useMemo, type ReactNode } from "react";

import {
  OrgBrandingProvider,
  useOptionalOrgBranding,
} from "@/lib/appearance/branding-context";
import { useOptionalBiAppearancePreview } from "./bi-appearance-preview";

/** Overlays tab-scoped preview branding fields onto OrgBrandingContext when active. */
export function BiBrandingPreviewBoundary({ children }: { children: ReactNode }) {
  const base = useOptionalOrgBranding();
  const previewContext = useOptionalBiAppearancePreview();
  const preview = previewContext?.isPreviewActive ? previewContext.preview : null;
  const merged = useMemo(() => {
    if (!base || !preview) return null;
    if (
      preview.brandName === undefined &&
      preview.shortName === undefined &&
      preview.companyLegalName === undefined &&
      preview.supportHotline === undefined
    ) {
      return null;
    }
    return {
      brandName: preview.brandName ?? base.brandName,
      shortName: preview.shortName ?? base.shortName,
      companyLegalName: preview.companyLegalName ?? base.companyLegalName,
      supportHotline: preview.supportHotline ?? base.supportHotline,
    };
  }, [base, preview]);

  if (!base) return children;
  return <OrgBrandingProvider value={merged ?? base}>{children}</OrgBrandingProvider>;
}
