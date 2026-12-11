"use client";

import {
  createContext,
  useContext,
  useSyncExternalStore,
  type ReactNode,
} from "react";

export type AppShellChromePlacement = "header" | "sidebar-footer";

const DESKTOP_MEDIA_QUERY = "(min-width: 1024px)";

const AppShellChromePlacementContext =
  createContext<AppShellChromePlacement>("header");

export function AppShellChromePlacementProvider({
  placement,
  children,
}: {
  placement: AppShellChromePlacement;
  children: ReactNode;
}) {
  return (
    <AppShellChromePlacementContext.Provider value={placement}>
      {children}
    </AppShellChromePlacementContext.Provider>
  );
}

export function useAppShellChromePlacement(): AppShellChromePlacement {
  return useContext(AppShellChromePlacementContext);
}

function subscribeDesktopViewport(onStoreChange: () => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return () => {};
  }
  const mediaQuery = window.matchMedia(DESKTOP_MEDIA_QUERY);
  if (typeof mediaQuery.addEventListener === "function") {
    mediaQuery.addEventListener("change", onStoreChange);
    return () => mediaQuery.removeEventListener("change", onStoreChange);
  }
  mediaQuery.addListener(onStoreChange);
  return () => mediaQuery.removeListener(onStoreChange);
}

function getDesktopViewportSnapshot(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return true;
  }
  return window.matchMedia(DESKTOP_MEDIA_QUERY).matches;
}

function getDesktopViewportServerSnapshot(): null {
  return null;
}

/**
 * Mounts sidebar chrome controls in ONLY the active breakpoint slot (`desktop` >= lg
 * or `mobile` < lg) so client widgets like UserSessionControl and TransferNotificationsControl
 * never double-mount, double-fetch, or emit duplicate DOM triggers/testids.
 */
export function SidebarViewportGate({
  target,
  fallback = null,
  children,
}: {
  target: "desktop" | "mobile";
  fallback?: ReactNode;
  children: ReactNode;
}) {
  const isDesktop = useSyncExternalStore(
    subscribeDesktopViewport,
    getDesktopViewportSnapshot,
    getDesktopViewportServerSnapshot,
  );
  if (isDesktop === null) {
    return <>{fallback}</>;
  }
  if (target === "desktop" ? isDesktop : !isDesktop) {
    return <>{children}</>;
  }
  return null;
}
