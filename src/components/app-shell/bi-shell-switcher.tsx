"use client";

import { Suspense, useEffect, useLayoutEffect } from "react";

import { useOptionalBiAppearancePreview } from "@/components/appearance/bi-appearance-preview";
import type { BiLayoutId } from "@/lib/appearance/skin-package-contract";
import {
  useOptionalTheme,
  type SyncedUserAppearancePreferences,
} from "@/lib/theme/theme-provider";
import { cn } from "@/lib/utils";

import { ActivePageLabel } from "./active-page-label";
import type { AppShellLayoutProps } from "./shell-types";
import { SidebarAside, SidebarUtilityBar } from "./sidebar-shell";
import { TopNavHeaderBar } from "./top-nav-shell";

const useIsomorphicLayoutEffect =
  typeof window !== "undefined" ? useLayoutEffect : useEffect;

export type BiShellSwitcherProps = AppShellLayoutProps & {
  serverLayoutId: BiLayoutId;
  serverAccountScopeKey?: string | null;
  serverUserPreferences?: SyncedUserAppearancePreferences | null;
};

/**
 * Client layout dispatcher for the internal BI surface.
 * Uses a single reconciliation-stable tree around the main content slot so
 * switching between `topnav` and `sidebar` (during preview, cancel, or apply)
 * never unmounts page state inside `children`.
 */
export function BiShellSwitcher({
  serverLayoutId,
  serverAccountScopeKey,
  serverUserPreferences,
  navigation,
  children,
  headerActions,
  notificationsControl,
  bulletinsControl,
  sessionControl,
  themeSelector,
}: BiShellSwitcherProps) {
  const previewContext = useOptionalBiAppearancePreview();
  const themeContext = useOptionalTheme();
  const previewLayoutId = previewContext?.preview?.layoutId;
  const normalizedServerScope =
    serverAccountScopeKey === undefined
      ? undefined
      : typeof serverAccountScopeKey === "string" &&
          serverAccountScopeKey.trim().length > 0
        ? serverAccountScopeKey.trim()
        : null;
  const isScopeMismatch =
    normalizedServerScope !== undefined &&
    themeContext !== null &&
    themeContext.accountScopeKey !== normalizedServerScope;

  const syncServerAccountPreferences =
    themeContext?.syncServerAccountPreferences;
  const currentContextScope = themeContext?.accountScopeKey;

  useIsomorphicLayoutEffect(() => {
    if (
      normalizedServerScope === undefined ||
      !syncServerAccountPreferences ||
      currentContextScope === normalizedServerScope
    ) {
      return;
    }
    syncServerAccountPreferences(
      normalizedServerScope,
      serverUserPreferences ?? null,
    );
  }, [
    currentContextScope,
    normalizedServerScope,
    serverUserPreferences,
    syncServerAccountPreferences,
  ]);

  const userLayoutId =
    !isScopeMismatch && themeContext?.isBiInternal
      ? themeContext.effectiveLayoutId
      : undefined;
  const effectiveLayoutId: BiLayoutId =
    previewLayoutId === "sidebar" || previewLayoutId === "topnav"
      ? previewLayoutId
      : userLayoutId === "sidebar" || userLayoutId === "topnav"
        ? userLayoutId
        : serverLayoutId;

  const nextNavigation =
    navigation.layoutId === effectiveLayoutId
      ? navigation
      : { ...navigation, layoutId: effectiveLayoutId };
  const isSidebar = effectiveLayoutId === "sidebar";

  return (
    <div
      data-ui-surface={nextNavigation.surface}
      data-bi-layout={effectiveLayoutId}
      className={
        isSidebar
          ? "flex min-h-full w-full flex-1 flex-col lg:flex-row"
          : "flex min-h-full flex-1 flex-col"
      }
    >
      {isSidebar ? (
        <SidebarAside
          key="bi-shell-aside"
          navigation={nextNavigation}
          notificationsControl={notificationsControl}
          bulletinsControl={bulletinsControl}
          sessionControl={sessionControl}
          themeSelector={themeSelector}
        />
      ) : null}

      <div
        key="bi-shell-main-column"
        className="flex min-h-full min-w-0 flex-1 flex-col"
      >
        <header
          data-bi-chrome="header"
          className={cn(
            "sticky top-0 z-20 border-b border-border/60 bg-background/88 backdrop-blur-md print:hidden",
            isSidebar && "lg:hidden",
          )}
        >
          {isSidebar ? (
            <SidebarUtilityBar
              navigation={nextNavigation}
              headerActions={headerActions}
              notificationsControl={notificationsControl}
              bulletinsControl={bulletinsControl}
              sessionControl={sessionControl}
            />
          ) : (
            <TopNavHeaderBar
              navigation={nextNavigation}
              headerActions={headerActions}
              notificationsControl={notificationsControl}
              bulletinsControl={bulletinsControl}
              sessionControl={sessionControl}
              themeSelector={themeSelector}
            />
          )}
        </header>

        <Suspense fallback={null}>
          <ActivePageLabel items={nextNavigation.activeLabelItems} />
        </Suspense>

        <main className="min-w-0 flex-1">{children}</main>
      </div>
    </div>
  );
}
