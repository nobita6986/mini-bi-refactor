"use client";

import Link from "next/link";
import { Globe2, Palette } from "lucide-react";

import { cn } from "@/lib/utils";

export type AdminSettingsTab = "appearance" | "portal-branding";

const SETTINGS_TABS: ReadonlyArray<{
  id: AdminSettingsTab;
  label: string;
  href: string;
  scopeBadge: string;
  icon: typeof Palette;
}> = [
  {
    id: "appearance",
    label: "Giao diện & thương hiệu (BI)",
    href: "/admin/settings/appearance",
    scopeBadge: "BI nội bộ",
    icon: Palette,
  },
  {
    id: "portal-branding",
    label: "Thương hiệu cổng Việc làm",
    href: "/admin/settings/portal-branding",
    scopeBadge: "Công khai",
    icon: Globe2,
  },
];

/**
 * Thanh chuyển tab độc lập giữa Cài đặt Web BI nội bộ và Thương hiệu cổng Việc làm công khai.
 */
export function AdminSettingsSubnav({
  active,
  className,
}: {
  active: AdminSettingsTab;
  className?: string;
}) {
  const scopeNote =
    active === "appearance"
      ? "Phạm vi độc lập: chỉ áp dụng cho Web BI nội bộ & Login BI (không ảnh hưởng cổng Việc làm)."
      : "Phạm vi độc lập: chỉ áp dụng cho Cổng Việc làm công khai & Login Việc làm (không ảnh hưởng Web BI).";

  return (
    <div
      className={cn(
        "mx-auto w-full max-w-[1440px] px-4 pt-1 sm:px-6",
        className,
      )}
    >
      <div className="flex flex-col gap-2.5 lg:flex-row lg:items-center lg:justify-between">
        <nav
          aria-label="Phạm vi cài đặt hệ thống"
          data-testid="admin-settings-subnav"
          className="overflow-x-auto"
        >
          <ul className="flex w-max max-w-full flex-nowrap items-center gap-1 whitespace-nowrap rounded-full border border-border/80 bg-surface p-1.5 shadow-[var(--shadow-card)] sm:gap-1.5">
            {SETTINGS_TABS.map((tab) => {
              const Icon = tab.icon;
              const isCurrent = active === tab.id;
              return (
                <li key={tab.id} className="shrink-0">
                  <Link
                    href={tab.href}
                    data-testid={`admin-settings-tab-${tab.id}`}
                    aria-current={isCurrent ? "page" : undefined}
                    className={cn(
                      "inline-flex min-h-11 sm:min-h-9 items-center gap-2 whitespace-nowrap rounded-full border border-transparent px-3.5 text-sm font-medium transition-[color,background-color,border-color,transform] duration-[var(--ui-motion-tab,200ms)] ease-[var(--ui-motion-ease,cubic-bezier(0.22,1,0.36,1))] motion-reduce:transition-none motion-reduce:transform-none active:scale-[0.99] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
                      isCurrent
                        ? "border-primary bg-primary/10 font-semibold text-primary shadow-2xs"
                        : "text-muted hover:bg-surface-muted hover:text-[var(--navy)]",
                    )}
                  >
                    <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>{tab.label}</span>
                    <span
                      className={cn(
                        "hidden rounded-full px-2 py-0.5 text-[11px] font-medium sm:inline-flex",
                        isCurrent
                          ? "bg-primary/15 text-primary"
                          : "bg-surface-muted text-muted",
                      )}
                    >
                      {tab.scopeBadge}
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>

        <p
          data-testid="admin-settings-scope-note"
          className="text-xs text-muted lg:text-right"
        >
          {scopeNote}
        </p>
      </div>
    </div>
  );
}
