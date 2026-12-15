import { Suspense } from "react";
import Link from "next/link";

import { BiBrandLogo } from "@/components/appearance/bi-brand-logo";
import { ActivePageLabel } from "./active-page-label";
import { DesktopNav } from "./desktop-nav";
import { MobileNav } from "./mobile-nav";
import type { AppShellLayoutProps } from "./shell-types";

export type TopNavHeaderBarProps = Omit<AppShellLayoutProps, "children">;

/**
 * Server-safe TopNav header row shared between TopNavShell and BiShellSwitcher.
 */
export function TopNavHeaderBar({
  navigation,
  headerActions,
  notificationsControl,
  bulletinsControl,
  sessionControl,
  themeSelector,
}: TopNavHeaderBarProps) {
  return (
    <div className="mx-auto flex min-h-14 w-full max-w-[1440px] flex-wrap items-center gap-1 px-3 py-2 sm:gap-1.5 sm:px-4 lg:flex-nowrap lg:gap-1 lg:px-2.5 xl:gap-1.5 xl:px-4 2xl:gap-2.5 2xl:px-6">
      {/* Mobile: hamburger trigger */}
      <Suspense fallback={null}>
        <MobileNav items={navigation.mobileItems} />
      </Suspense>

      {/* Logo HRPartner */}
      <Link
        href={navigation.brand.href}
        data-bi-brand-link="true"
        className="inline-flex shrink-0 whitespace-nowrap items-center gap-1 rounded-full py-0.5 text-xs font-semibold tracking-tight text-[var(--navy)] focus:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 sm:gap-1.5 xl:text-[13px] 2xl:gap-2 2xl:text-sm"
      >
        <BiBrandLogo
          defaultName={navigation.brand.name}
          defaultLogoSrc={navigation.brand.logoSrc}
          fallbackLogoSrc={navigation.brand.fallbackLogoSrc}
          logoAlt={navigation.brand.logoAlt}
          logoWidth={navigation.brand.logoWidth}
          logoHeight={navigation.brand.logoHeight}
          className="h-6 w-auto xl:h-7 2xl:h-9"
          allowPreview={navigation.brand.allowPreview}
          showName={false}
        />
      </Link>

      {/* Desktop nav — ẩn trên mobile */}
      <Suspense fallback={null}>
        <DesktopNav items={navigation.desktopItems} />
      </Suspense>

      {/* Spacer */}
      <div className="flex-1" />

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
 * Server-safe TopNav chrome for AppShell across internal BI and portal surfaces.
 */
export function TopNavShell({
  navigation,
  children,
  ...barProps
}: AppShellLayoutProps) {
  return (
    <div
      data-ui-surface={navigation.surface}
      data-bi-layout="topnav"
      className="flex min-h-full flex-1 flex-col"
    >
      <header className="sticky top-0 z-20 border-b border-border/60 bg-background/88 backdrop-blur-md print:hidden">
        <TopNavHeaderBar navigation={navigation} {...barProps} />

        {/* Active page label — phụ trợ a11y cho screen-reader (A2: chỉ đọc từ danh sách đã lọc) */}
        <Suspense fallback={null}>
          <ActivePageLabel items={navigation.activeLabelItems} />
        </Suspense>
      </header>

      <main className="min-w-0 flex-1">{children}</main>
    </div>
  );
}
