import { Suspense } from "react";
import Link from "next/link";

import { BiBrandLogo } from "@/components/appearance/bi-brand-logo";
import { cn } from "@/lib/utils";
import { ActivePageLabel } from "./active-page-label";
import {
  AppShellChromePlacementProvider,
  SidebarViewportGate,
} from "./chrome-placement-context";
import { MobileNav } from "./mobile-nav";
import type { AppShellLayoutProps } from "./shell-types";
import { SidebarNav } from "./sidebar-nav";

export type SidebarAsideProps = {
  navigation: AppShellLayoutProps["navigation"];
  notificationsControl?: AppShellLayoutProps["notificationsControl"];
  bulletinsControl?: AppShellLayoutProps["bulletinsControl"];
  sessionControl?: AppShellLayoutProps["sessionControl"];
  themeSelector?: AppShellLayoutProps["themeSelector"];
};

export type SidebarUtilityBarProps = Omit<
  AppShellLayoutProps,
  "children" | "themeSelector"
> & {
  themeSelector?: AppShellLayoutProps["themeSelector"];
};

export const SIDEBAR_HEADER_HEIGHT_CLASS = "lg:h-16";

/**
 * Server-safe sticky desktop sidebar aside shared between SidebarShell and BiShellSwitcher.
 * Houses the desktop (>= lg) utility cluster (notifications, bulletins, skin/theme selector,
 * and user session control) pinned at the bottom-left footer.
 */
export function SidebarAside({
  navigation,
  notificationsControl,
  bulletinsControl,
  sessionControl,
  themeSelector,
}: SidebarAsideProps) {
  const hasUtilityRow = Boolean(
    notificationsControl || bulletinsControl || themeSelector,
  );
  const hasFooter = hasUtilityRow || Boolean(sessionControl);

  return (
    <aside
      data-bi-chrome="sidebar"
      aria-label="Thanh bên điều hướng"
      className="hidden lg:sticky lg:top-0 lg:flex lg:h-dvh lg:w-60 lg:shrink-0 lg:flex-col lg:border-r lg:border-border/60 lg:bg-surface/92 lg:backdrop-blur-md xl:w-64 print:hidden"
    >
      <div className={cn("flex shrink-0 items-center border-b border-inherit px-3.5 py-2.5", SIDEBAR_HEADER_HEIGHT_CLASS)}>
        <Link
          href={navigation.brand.href}
          className="inline-flex min-w-0 items-center gap-2 rounded-full py-0.5 text-sm font-semibold tracking-tight text-[var(--navy)] focus:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
        >
          <BiBrandLogo
            defaultName={navigation.brand.name}
            defaultLogoSrc={navigation.brand.logoSrc}
            fallbackLogoSrc={navigation.brand.fallbackLogoSrc}
            logoAlt={navigation.brand.logoAlt}
            logoWidth={navigation.brand.logoWidth}
            logoHeight={navigation.brand.logoHeight}
            className="h-7 w-auto shrink-0"
            nameClassName="truncate"
            allowPreview={navigation.brand.allowPreview}
            showName
          />
        </Link>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-2.5 py-3">
        <Suspense fallback={null}>
          <SidebarNav items={navigation.desktopItems} />
        </Suspense>
      </div>

      {hasFooter ? (
        <div
          data-bi-chrome-part="sidebar-footer"
          className="shrink-0 border-t border-inherit px-2.5 py-2.5"
        >
          <SidebarViewportGate
            target="desktop"
            fallback={
              <div aria-hidden="true" className="flex flex-col gap-2">
                {hasUtilityRow ? (
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      {notificationsControl ? (
                        <span className="inline-block h-9 w-9 rounded-full bg-muted/20 xl:h-10 xl:w-10" />
                      ) : null}
                      {bulletinsControl ? (
                        <span className="inline-block h-9 w-9 rounded-full bg-muted/20 xl:h-10 xl:w-10" />
                      ) : null}
                    </div>
                    {themeSelector ? (
                      <span className="ml-auto inline-block h-9 w-9 rounded-full bg-muted/20 xl:h-10 xl:w-10" />
                    ) : null}
                  </div>
                ) : null}
                {sessionControl ? (
                  <span className="inline-block h-11 w-full rounded-xl bg-muted/20" />
                ) : null}
              </div>
            }
          >
            <AppShellChromePlacementProvider placement="sidebar-footer">
              <div className="flex flex-col gap-2">
                {hasUtilityRow ? (
                  <div className="flex items-center justify-between gap-2">
                    {notificationsControl || bulletinsControl ? (
                      <div className="flex items-center gap-1.5">
                        {notificationsControl}
                        {bulletinsControl}
                      </div>
                    ) : null}
                    {themeSelector ? (
                      <div className="ml-auto shrink-0">{themeSelector}</div>
                    ) : null}
                  </div>
                ) : null}
                {sessionControl ? (
                  <div className="min-w-0">{sessionControl}</div>
                ) : null}
              </div>
            </AppShellChromePlacementProvider>
          </SidebarViewportGate>
        </div>
      ) : null}
    </aside>
  );
}

/**
 * Server-safe mobile/tablet (< lg) top utility bar for Sidebar layout.
 * Hidden at lg+ by its parent <header> so desktop right-column content has no sticky top bar.
 */
export function SidebarUtilityBar({
  navigation,
  headerActions,
  notificationsControl,
  bulletinsControl,
  sessionControl,
}: SidebarUtilityBarProps) {
  return (
    <div className="mx-auto flex min-h-14 w-full max-w-[1440px] flex-wrap items-center gap-1.5 px-3 py-2 sm:px-4">
      <Suspense fallback={null}>
        <MobileNav items={navigation.mobileItems} />
      </Suspense>

      <Link
        href={navigation.brand.href}
        data-bi-brand-link="true"
        className="inline-flex shrink-0 whitespace-nowrap items-center gap-1 rounded-full py-0.5 text-xs font-semibold tracking-tight text-[var(--navy)] focus:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 sm:gap-1.5 lg:hidden"
      >
        <BiBrandLogo
          defaultName={navigation.brand.name}
          defaultLogoSrc={navigation.brand.logoSrc}
          fallbackLogoSrc={navigation.brand.fallbackLogoSrc}
          logoAlt={navigation.brand.logoAlt}
          logoWidth={navigation.brand.logoWidth}
          logoHeight={navigation.brand.logoHeight}
          className="h-6 w-auto"
          allowPreview={navigation.brand.allowPreview}
          showName
        />
      </Link>

      <div className="min-w-0 flex-1" />

      {headerActions ? (
        <div className="order-last flex basis-full items-center justify-end gap-2 lg:order-none lg:basis-auto">
          {headerActions}
        </div>
      ) : null}

      <SidebarViewportGate target="mobile">
        {notificationsControl}
        {bulletinsControl}
        {sessionControl}
      </SidebarViewportGate>
    </div>
  );
}

/**
 * Server-safe Sidebar chrome for internal Web BI layout.
 */
export function SidebarShell({
  navigation,
  children,
  themeSelector,
  ...barProps
}: AppShellLayoutProps) {
  return (
    <div
      data-ui-surface={navigation.surface}
      data-bi-layout="sidebar"
      className="flex min-h-full w-full flex-1 flex-col lg:flex-row"
    >
      <SidebarAside
        navigation={navigation}
        notificationsControl={barProps.notificationsControl}
        bulletinsControl={barProps.bulletinsControl}
        sessionControl={barProps.sessionControl}
        themeSelector={themeSelector}
      />

      <div className="flex min-h-full min-w-0 flex-1 flex-col">
        <header
          data-bi-chrome="header"
          className="sticky top-0 z-20 border-b border-border/60 bg-background/88 backdrop-blur-md lg:hidden print:hidden"
        >
          <SidebarUtilityBar navigation={navigation} {...barProps} />
        </header>

        <Suspense fallback={null}>
          <ActivePageLabel items={navigation.activeLabelItems} />
        </Suspense>

        <main className="min-w-0 flex-1">{children}</main>
      </div>
    </div>
  );
}
