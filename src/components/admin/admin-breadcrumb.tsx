"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";

import { resolveAdminBreadcrumbs } from "@/lib/admin/admin-navigation";
import { useOrgBranding } from "@/lib/appearance/branding-context";

export function AdminBreadcrumb() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const branding = useOrgBranding();
  const items = resolveAdminBreadcrumbs(pathname, searchParams, branding);

  if (items.length === 0) return null;

  return (
    <nav
      aria-label="Đường dẫn ngữ cảnh"
      data-admin-subnav="true"
      className="mb-4 sm:mb-5"
    >
      <ol className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted sm:text-sm">
        {items.map((item, index) => {
          const isLast = index === items.length - 1;
          return (
            <li key={`${index}-${item.label}`} className="flex items-center gap-x-2">
              {index > 0 ? (
                <span aria-hidden="true" className="select-none text-muted/65">
                  /
                </span>
              ) : null}
              {isLast ? (
                <span aria-current="page" className="font-semibold text-[var(--navy)]">
                  {item.label}
                </span>
              ) : item.href ? (
                <Link
                  href={item.href}
                  className="rounded-sm font-medium text-muted underline-offset-4 transition-colors hover:text-[var(--navy)] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                >
                  {item.label}
                </Link>
              ) : (
                <span>{item.label}</span>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
