"use client";

import Link from "next/link";

import { cn } from "@/lib/utils";

export type VendorFinanceSubnavKey = "vendors" | "reports" | "governance";

export function VendorFinanceSubnav({
  active,
  canManageProjectAssignments = false,
}: {
  active: VendorFinanceSubnavKey;
  canManageProjectAssignments?: boolean;
}) {
  const items: Array<{
    key: VendorFinanceSubnavKey;
    href: string;
    label: string;
    testId: string;
  }> = [
    {
      key: "vendors",
      href: "/finance/vendors",
      label: "Công nợ & Tạm ứng",
      testId: "vfin-subnav-vendors",
    },
    {
      key: "reports",
      href: "/finance/reports",
      label: "Báo cáo công nợ kỳ",
      testId: "vfin-monthly-report-cta",
    },
  ];

  if (canManageProjectAssignments || active === "governance") {
    items.push({
      key: "governance",
      href: "/finance/project-assignments",
      label: "Phân công & vai trò",
      testId: "vfin-governance-cta",
    });
  }

  return (
    <nav
      aria-label="Phân khu Công nợ đối tác"
      data-testid="vfin-subnav"
      className="max-w-full overflow-x-auto"
    >
      <ul className="inline-flex w-fit max-w-full flex-wrap items-center gap-1 rounded-[1.5rem] border border-border bg-surface p-1 shadow-[var(--shadow-card)]">
        {items.map((item) => {
          const isActive = active === item.key;
          return (
            <li key={item.key} className="shrink-0">
              <Link
                href={item.href}
                data-testid={item.testId}
                aria-current={isActive ? "page" : undefined}
                className={cn(
                  "inline-flex min-h-10 sm:min-h-9 items-center whitespace-nowrap rounded-full px-4 text-sm transition-[color,background-color,box-shadow] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
                  isActive
                    ? "bg-primary font-semibold text-on-primary shadow-[0_6px_16px_-6px_color-mix(in_srgb,var(--primary)_58%,transparent)]"
                    : "font-medium text-muted hover:bg-surface-muted hover:text-[var(--navy)]",
                )}
              >
                {item.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
