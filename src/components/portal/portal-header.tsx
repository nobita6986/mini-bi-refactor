"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Briefcase, Info, Phone } from "lucide-react";

import { ThemeSelector } from "@/components/dashboard/theme-selector";
import { PortalBrandLogo } from "@/components/portal/portal-brand-logo";
import {
  PortalNoelControlButton,
  PortalNoelLogoBadge,
} from "@/components/portal/portal-noel-decor";
import {
  PublicWorkerMenu,
  type PublicPortalMenuPartner,
  type PublicWorkerMenuUser,
} from "@/components/worker-portal/public-worker-nav";
import {
  DEFAULT_PORTAL_BRANDING,
  DEFAULT_PORTAL_LOGO_SRC,
  type PublicPortalBranding,
} from "@/lib/portal/portal-branding-contract";
import { useOptionalTheme } from "@/lib/theme/theme-provider";

const PORTAL_TOP_LINKS = [
  { href: "/viec-lam", label: "Việc làm", icon: Briefcase },
  { href: "/gioi-thieu", label: "Giới thiệu", icon: Info },
  { href: "/lien-he", label: "Liên hệ", icon: Phone },
] as const;

export function PortalHeader({
  loginEnabled,
  workerLoginEnabled = false,
  attendanceEnabled = false,
  worker = null,
  partner = null,
  portalBranding = DEFAULT_PORTAL_BRANDING,
}: {
  loginEnabled?: boolean;
  workerLoginEnabled?: boolean;
  attendanceEnabled?: boolean;
  worker?: PublicWorkerMenuUser | null;
  partner?: PublicPortalMenuPartner | null;
  portalBranding?: PublicPortalBranding;
}) {
  const pathname = usePathname();
  const theme = useOptionalTheme();
  const normalized = pathname?.replace(/\/+$/, "") || "/";
  if (
    normalized === "/" ||
    normalized === "/viec-lam" ||
    normalized === "/portal" ||
    normalized === "/portal/viec-lam"
  ) {
    return null;
  }
  const isCustomLogo = portalBranding.logoUrl !== DEFAULT_PORTAL_LOGO_SRC;

  return (
    <header className="sticky top-0 z-20 border-b border-border/60 bg-background/88 backdrop-blur-md print:hidden">
      <div className="mx-auto flex min-h-14 w-full max-w-7xl flex-wrap items-center gap-x-2 gap-y-2 px-3 py-2 sm:gap-3 sm:px-6 sm:py-2.5">
        <Link
          href="/viec-lam"
          className="inline-flex min-w-0 max-w-full shrink-0 items-center gap-2 rounded-full py-0.5 text-sm font-semibold tracking-tight text-[var(--navy)] focus:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
        >
          <PortalNoelLogoBadge isCustomLogo={isCustomLogo}>
            <PortalBrandLogo
              src={portalBranding.logoUrl}
              alt={portalBranding.brandName}
              className="portal-header-brand-logo"
            />
          </PortalNoelLogoBadge>
          <span className="truncate max-w-[132px] text-[13px] sm:max-w-[260px] sm:text-sm">
            {portalBranding.brandName}
          </span>
        </Link>

        <nav
          aria-label="Điều hướng"
          className="order-last flex basis-full items-center justify-between gap-1 overflow-x-auto rounded-full border border-border/80 bg-surface p-1 shadow-[var(--shadow-card)] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden md:order-none md:ml-2 md:basis-auto md:justify-start"
        >
          {PORTAL_TOP_LINKS.map((item) => {
            const Icon = item.icon;
            const portalAlt = `/portal${item.href}`;
            const isActive =
              normalized === item.href ||
              normalized.startsWith(`${item.href}/`) ||
              normalized === portalAlt ||
              normalized.startsWith(`${portalAlt}/`);
            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={isActive ? "page" : undefined}
                className={
                  isActive
                    ? "inline-flex h-8 flex-1 shrink-0 items-center justify-center gap-1.5 rounded-full bg-primary px-2.5 text-xs font-semibold text-on-primary shadow-[0_6px_16px_-6px_var(--primary)] transition-[color,background-color,box-shadow] focus:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 sm:h-9 sm:flex-none sm:gap-2 sm:px-3.5 sm:text-sm"
                    : "inline-flex h-8 flex-1 shrink-0 items-center justify-center gap-1.5 rounded-full px-2.5 text-xs font-medium text-muted transition-[color,background-color,box-shadow] hover:bg-surface-muted hover:text-[var(--navy)] focus:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 sm:h-9 sm:flex-none sm:gap-2 sm:px-3.5 sm:text-sm"
                }
              >
                <Icon className="h-4 w-4 shrink-0" aria-hidden />
                <span>{item.label}</span>
              </Link>
            );
          })}
        </nav>

        <div className="flex-1" />

        <div className="flex shrink-0 items-center gap-1.5 sm:gap-2.5">
          <PublicWorkerMenu
            worker={worker}
            partner={partner}
            loginEnabled={loginEnabled ?? workerLoginEnabled}
            workerLoginEnabled={workerLoginEnabled}
            attendanceEnabled={attendanceEnabled}
            showWorkMenu
            guestClassName="inline-flex h-8 items-center rounded-full border border-border/80 bg-surface px-3 text-xs font-medium text-foreground shadow-[var(--shadow-card)] transition hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 sm:h-10 sm:px-4 sm:text-sm"
          />
          <PortalNoelControlButton variant="subpage" />
          {theme ? (
            <div className="hidden md:block">
              <ThemeSelector />
            </div>
          ) : null}
        </div>
      </div>
    </header>
  );
}
