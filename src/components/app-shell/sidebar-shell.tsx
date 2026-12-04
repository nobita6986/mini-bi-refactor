import { Suspense } from "react";
import Link from "next/link";

import { BiBrandLogo } from "@/components/appearance/bi-brand-logo";
import { cn } from "@/lib/utils";
import { ActivePageLabel } from "./active-page-label";
import { MobileNav } from "./mobile-nav";
import type { AppShellLayoutProps } from "./shell-types";
import { SidebarNav } from "./sidebar-nav";

export type SidebarUtilityBarProps = Omit<AppShellLayoutProps, "children">;

export const SIDEBAR_HEADER_HEIGHT_CLASS = "lg:h-16";

/**
 * Server-safe sticky desktop sidebar aside shared between SidebarShell and BiShellSwitcher.
 */
export function SidebarAside({
  navigation,
}: {
  navigation: AppShellLayoutProps["navigation"];
}) {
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
    </aside>
  );
}

/**
 * Server-safe utility bar row shared between SidebarShell and BiShellSwitcher.
 */
export function SidebarUtilityBar({
  navigation,
  headerActions,
  notificationsControl,
  bulletinsControl,
  sessionControl,
  themeSelector,
}: SidebarUtilityBarProps) {
  return (
    <div className="mx-auto flex min-h-14 w-full max-w-[1440px] flex-wrap items-center gap-1.5 px-3 py-2 sm:px-4 lg:h-full lg:flex-nowrap lg:px-5 xl:px-6">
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

      {notificationsControl}
      {bulletinsControl}
      {sessionControl}

      {/* Desktop theme selector — mobile & tablet dùng footer trong drawer. */}
      <div className="hidden lg:block">{themeSelector}</div>
    </div>
  );
}

/**
 * Server-safe Sidebar chrome for internal Web BI layout.
 */
export function SidebarShell({
  navigation,
  children,
  ...barProps
}: AppShellLayoutProps) {
  return (
    <div
      data-ui-surface={navigation.surface}
      data-bi-layout="sidebar"
      className="flex min-h-full w-full flex-1 flex-col lg:flex-row"
    >
      <SidebarAside navigation={navigation} />

      <div className="flex min-h-full min-w-0 flex-1 flex-col">
        <header
          className={cn(
            "sticky top-0 z-20 border-b border-border/60 bg-background/88 backdrop-blur-md print:hidden",
            SIDEBAR_HEADER_HEIGHT_CLASS,
          )}
        >
          <SidebarUtilityBar navigation={navigation} {...barProps} />

          <Suspense fallback={null}>
            <ActivePageLabel items={navigation.activeLabelItems} />
          </Suspense>
        </header>

        <main className="min-w-0 flex-1">{children}</main>
      </div>
    </div>
  );
}
