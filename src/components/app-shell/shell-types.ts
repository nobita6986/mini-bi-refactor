import type { ReactNode } from "react";

import type { BiLayoutId } from "@/lib/appearance/skin-package-contract";
import type { AppShellSurface } from "@/lib/app-shell/surface-scope";
import type { NavMenuEntry } from "@/lib/navigation/registry";

/** Brand link and logo metadata rendered by AppShell layout components. */
export type AppShellBrandModel = {
  href: string;
  logoSrc: string;
  fallbackLogoSrc?: string;
  logoAlt: string;
  logoWidth: number;
  logoHeight: number;
  unoptimized: boolean;
  name: string;
  allowPreview?: boolean;
};

/** Pre-filtered, surface-scoped navigation state passed from AppShell to a layout shell. */
export type AppShellNavigationModel = {
  surface: AppShellSurface;
  layoutId?: BiLayoutId;
  brand: AppShellBrandModel;
  desktopItems: ReadonlyArray<NavMenuEntry>;
  mobileItems: ReadonlyArray<NavMenuEntry>;
  activeLabelItems: ReadonlyArray<Pick<NavMenuEntry, "id" | "label">>;
};

/** Shared chrome props consumed by AppShell layout renderers. */
export type AppShellLayoutProps = {
  navigation: AppShellNavigationModel;
  children: ReactNode;
  headerActions?: ReactNode;
  notificationsControl?: ReactNode;
  bulletinsControl?: ReactNode;
  sessionControl: ReactNode;
  themeSelector: ReactNode;
};
