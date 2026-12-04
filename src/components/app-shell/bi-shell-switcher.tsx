"use client";

import { useOptionalBiAppearancePreview } from "@/components/appearance/bi-appearance-preview";
import type { BiLayoutId } from "@/lib/appearance/skin-package-contract";

import type { AppShellLayoutProps } from "./shell-types";
import { SidebarShell } from "./sidebar-shell";
import { TopNavShell } from "./top-nav-shell";

export type BiShellSwitcherProps = AppShellLayoutProps & {
  serverLayoutId: BiLayoutId;
};

/**
 * Client layout dispatcher for the internal BI surface.
 * Honors tab-scoped session preview layout overrides while falling back to the
 * server-resolved layout identifier.
 */
export function BiShellSwitcher({
  serverLayoutId,
  navigation,
  ...rest
}: BiShellSwitcherProps) {
  const previewContext = useOptionalBiAppearancePreview();
  const previewLayoutId = previewContext?.preview?.layoutId;
  const effectiveLayoutId: BiLayoutId =
    previewLayoutId === "sidebar" || previewLayoutId === "topnav"
      ? previewLayoutId
      : serverLayoutId;

  const nextNavigation =
    navigation.layoutId === effectiveLayoutId
      ? navigation
      : { ...navigation, layoutId: effectiveLayoutId };

  if (effectiveLayoutId === "sidebar") {
    return <SidebarShell navigation={nextNavigation} {...rest} />;
  }

  return <TopNavShell navigation={nextNavigation} {...rest} />;
}
