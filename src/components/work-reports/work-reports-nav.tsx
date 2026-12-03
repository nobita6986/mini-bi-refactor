"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { cn } from "@/lib/utils";
import { parseWorkReportAssignmentTab } from "@/lib/work-reports/assignment-tab-model";

export type WorkReportsActiveKey =
  | "my"
  | "history"
  | "assignments"
  | "groups"
  | "analytics"
  | "reviews"
  | "templates"
  | "delegations";

export type WorkReportsSubNavLink = {
  href: string;
  label: string;
  activeKey: WorkReportsActiveKey;
};

export type WorkReportsNavLink = {
  href: string;
  label: string;
  activeKey: "my-reports-root" | "management" | "reviews" | "settings" | WorkReportsActiveKey;
  matchKeys?: readonly WorkReportsActiveKey[];
  subLinks?: readonly WorkReportsSubNavLink[];
};

const DEFAULT_LINKS: readonly WorkReportsNavLink[] = [
  {
    href: "/work-reports",
    label: "Báo cáo của tôi",
    activeKey: "my-reports-root",
    matchKeys: ["my", "history"],
    subLinks: [
      { href: "/work-reports", label: "Cần làm", activeKey: "my" },
      { href: "/work-reports/my-reports", label: "Lịch sử", activeKey: "history" },
    ],
  },
];

function resolveActiveKeyFromPathname(pathname: string | null): WorkReportsActiveKey {
  if (!pathname) return "my";
  if (pathname.startsWith("/work-reports/my-reports")) return "history";
  if (pathname.startsWith("/work-reports/assignments")) return "assignments";
  if (pathname.startsWith("/work-reports/analytics")) return "analytics";
  if (pathname.startsWith("/work-reports/reviews")) return "reviews";
  if (pathname.startsWith("/work-reports/templates")) return "templates";
  if (pathname.startsWith("/work-reports/delegations")) return "delegations";
  return "my";
}

export function WorkReportsModuleNav({
  active: activeProp,
  links = DEFAULT_LINKS,
}: {
  active?: WorkReportsActiveKey;
  links?: readonly WorkReportsNavLink[];
}) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const baseActive = activeProp ?? resolveActiveKeyFromPathname(pathname);

  const effectiveActiveKey: WorkReportsActiveKey =
    baseActive === "assignments" || baseActive === "groups"
      ? searchParams !== null
        ? parseWorkReportAssignmentTab(searchParams.get("tab"))
        : baseActive === "groups"
          ? "groups"
          : "assignments"
      : baseActive;

  const isTopItemActive = (item: WorkReportsNavLink) =>
    item.matchKeys
      ? item.matchKeys.includes(effectiveActiveKey)
      : item.activeKey === effectiveActiveKey;

  const allowedSubKeys: ReadonlySet<WorkReportsActiveKey> | null =
    effectiveActiveKey === "my" || effectiveActiveKey === "history"
      ? new Set<WorkReportsActiveKey>(["my", "history"])
      : effectiveActiveKey === "assignments" || effectiveActiveKey === "groups"
        ? new Set<WorkReportsActiveKey>(["assignments", "groups"])
        : null;

  if (!allowedSubKeys) {
    return null;
  }

  const activeTopItem = links.find(isTopItemActive);
  const subLinks = (activeTopItem?.subLinks ?? []).filter((sub) =>
    allowedSubKeys.has(sub.activeKey),
  );

  if (subLinks.length === 0) {
    return null;
  }

  const navLabel =
    effectiveActiveKey === "my" || effectiveActiveKey === "history"
      ? "Chuyển mục Báo cáo của tôi"
      : "Chuyển mục Giao báo cáo";

  return (
    <div className="mb-4">
      <nav
        aria-label={navLabel}
        className="inline-flex max-w-full flex-nowrap items-center gap-1 overflow-x-auto rounded-full border border-border/80 bg-surface p-1 shadow-[var(--shadow-card)]"
      >
        {subLinks.map((sub) => {
          const isSubActive = sub.activeKey === effectiveActiveKey;

          return (
            <Link
              key={sub.activeKey}
              href={sub.href}
              scroll={false}
              aria-current={isSubActive ? "page" : undefined}
              className={cn(
                "inline-flex min-h-11 shrink-0 items-center whitespace-nowrap rounded-full px-4 py-1.5 text-xs font-medium transition-[color,background-color,box-shadow,transform] duration-[var(--ui-motion-hover,160ms)] active:scale-[0.99] motion-reduce:transition-none motion-reduce:transform-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 sm:min-h-9",
                isSubActive
                  ? "bg-primary font-semibold text-on-primary shadow-[0_6px_16px_-6px_var(--primary)]"
                  : "text-muted hover:bg-surface-muted hover:text-[var(--navy)]",
              )}
            >
              {sub.label}
            </Link>
          );
        })}
      </nav>
    </div>
  );
}
