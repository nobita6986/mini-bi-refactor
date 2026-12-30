"use client";

/**
 * DesktopNav — Client Component.
 * Hiển thị navigation bar ngang (compact) trong header.
 * Ẩn trên mobile (md breakpoint) — mobile dùng Sheet ở MobileNav.
 *
 * Active state được tính từ usePathname() + useSearchParams() qua
 * findActiveNavEntry (hỗ trợ query + matchPaths + longest-prefix).
 *
 * Nhận danh sách đã được lọc tại AppShell; không tự filter path, không tự
 * quyết định visibility.
 */

import { useEffect, useState, type KeyboardEvent } from "react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import {
  ArrowLeftRight,
  Banknote,
  BarChart3,
  BellRing,
  Boxes,
  Briefcase,
  Building2,
  CalendarClock,
  CalendarDays,
  CheckCircle2,
  ChevronDown,
  ClipboardCheck,
  ClipboardList,
  Clock,
  Factory,
  FileCheck2,
  FileDiff,
  FileSpreadsheet,
  GitCompareArrows,
  HeartHandshake,
  History,
  KeyRound,
  Landmark,
  LayoutDashboard,
  LayoutTemplate,
  ListChecks,
  MapPin,
  MessageSquareWarning,
  MessagesSquare,
  Network,
  Newspaper,
  NotebookPen,
  Palette,
  PhoneCall,
  Receipt,
  ScanSearch,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  Store,
  UserCheck,
  UserPlus,
  Users,
} from "lucide-react";
import { DropdownMenu } from "radix-ui";

import {
  findActiveNavEntry,
  groupNavEntries,
  NAV_SUBGROUP_LABELS,
  type NavGroupId,
  type NavMenuEntry,
  type NavSubGroupId,
} from "@/lib/navigation/registry";
import { subscribeLeavePendingApprovalCount } from "@/lib/leave/leave-pending-count-sync";
import { cn } from "@/lib/utils";

type DesktopNavItem = NavMenuEntry;

const NAV_ICONS: Record<string, typeof LayoutDashboard> = {
  dashboard: LayoutDashboard,
  "direct-entry": ClipboardList,
  "worker-operations": Users,
  "change-requests": FileDiff,
  "project-operations": Building2,
  "recruitment-posts": ListChecks,
  "cccd-review": ScanSearch,
  "worker-edit-history": History,
  "worker-complaints": MessageSquareWarning,
  "worker-referrals": UserPlus,
  "worker-notifications": BellRing,
  "catalog-personnel": UserCheck,
  "catalog-teams": Users,
  "catalog-labor-types": FileSpreadsheet,
  "catalog-provinces": MapPin,
  "catalog-industrial-parks": Factory,
  "catalog-project-team-scopes": GitCompareArrows,
  "catalog-vendors": Store,
  "catalog-collaborators": UserPlus,
  "crm-today": CalendarClock,
  "crm-leads": PhoneCall,
  "crm-inbox": MessagesSquare,
  "crm-management": SlidersHorizontal,
  leave: CalendarDays,
  "leave-approvals": CheckCircle2,
  "attendance-explanations": MessageSquareWarning,
  "attendance-report": CalendarDays,
  "worker-attendance-report": Clock,
  "leave-admin": CalendarDays,
  "attendance-config": Settings,
  "work-reports": NotebookPen,
  "work-report-assignments": ClipboardList,
  "work-report-reviews": FileCheck2,
  "work-report-analytics": BarChart3,
  "work-report-templates": LayoutTemplate,
  "work-report-delegations": ArrowLeftRight,
  bulletins: Newspaper,
  approvals: ClipboardCheck,
  finance: Receipt,
  "finance-reports": BarChart3,
  "salary-advances": Banknote,
  "workday-payroll": FileSpreadsheet,
  "branch-finance": Landmark,
  "admin-users": Users,
  "admin-permission-groups": ShieldCheck,
  "admin-departments": Network,
  "admin-branches": Building2,
  assets: Boxes,
  "admin-settings-appearance": Palette,
  "admin-approvals": SlidersHorizontal,
  "partner-public-jobs": ClipboardList,
  "partner-recruitment": Briefcase,
  "partner-workers": Users,
  "partner-finance": Receipt,
  "partner-profile": UserCheck,
  "worker-profile": UserCheck,
  "worker-history": History,
  "worker-account": KeyRound,
  "worker-attendance": Clock,
} as const;

const GROUP_ICONS: Record<NavGroupId, typeof LayoutDashboard> = {
  recruitment: Briefcase,
  crm: HeartHandshake,
  "attendance-leave": CalendarDays,
  work: ClipboardList,
  "finance": Landmark,
  admin: ShieldCheck,
  "my-work": ClipboardList,
};

function handleTopNavKeyDown(event: KeyboardEvent<HTMLElement>) {
  if (
    event.key !== "ArrowRight" &&
    event.key !== "ArrowLeft" &&
    event.key !== "Home" &&
    event.key !== "End"
  ) {
    return;
  }
  const nav = event.currentTarget.closest("nav");
  if (!nav) return;
  const items = Array.from(
    nav.querySelectorAll<HTMLElement>('[data-nav-top-item="true"]'),
  );
  if (items.length === 0) return;
  const currentIndex = items.indexOf(event.currentTarget);
  if (currentIndex === -1) return;

  let nextIndex = currentIndex;
  if (event.key === "ArrowRight") nextIndex = (currentIndex + 1) % items.length;
  else if (event.key === "ArrowLeft") nextIndex = (currentIndex - 1 + items.length) % items.length;
  else if (event.key === "Home") nextIndex = 0;
  else if (event.key === "End") nextIndex = items.length - 1;

  event.preventDefault();
  items[nextIndex]?.focus();
}

export function DesktopNav({
  items,
}: {
  items: ReadonlyArray<DesktopNavItem>;
}) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const active = findActiveNavEntry(pathname, items, searchParams);
  const leaveApprovalsItem = items.find((item) => item.id === "leave-approvals");
  const serverLeaveBadgeCount =
    typeof leaveApprovalsItem?.badgeCount === "number" &&
    Number.isFinite(leaveApprovalsItem.badgeCount) &&
    leaveApprovalsItem.badgeCount > 0
      ? Math.trunc(leaveApprovalsItem.badgeCount)
      : 0;
  const [badgeSync, setBadgeSync] = useState<{
    prevItems: ReadonlyArray<DesktopNavItem>;
    prevServerCount: number;
    override: number | null;
  }>({
    prevItems: items,
    prevServerCount: serverLeaveBadgeCount,
    override: null,
  });
  if (
    badgeSync.prevItems !== items ||
    badgeSync.prevServerCount !== serverLeaveBadgeCount
  ) {
    setBadgeSync({
      prevItems: items,
      prevServerCount: serverLeaveBadgeCount,
      override: null,
    });
  }

  useEffect(() => {
    return subscribeLeavePendingApprovalCount((count) => {
      setBadgeSync((prev) => ({ ...prev, override: count }));
    });
  }, []);

  return (
    <nav
      aria-label="Điều hướng chính"
      className="ml-1 hidden shrink-0 items-center gap-0.5 rounded-full border border-border/80 bg-surface p-1 shadow-[var(--shadow-card)] lg:flex xl:ml-1.5 2xl:ml-2 2xl:gap-1"
    >
      {groupNavEntries(items).map((item) => {
        if (item.type === "entry") {
          const entry = item.entry;
          const Icon = NAV_ICONS[entry.id];
          if (!Icon) throw new Error(`Missing desktop navigation icon for "${entry.id}"`);
          const isActive = active?.id === entry.id;
          const linkClassName = cn(
            "inline-flex h-9 shrink-0 whitespace-nowrap items-center gap-1 rounded-full px-1.5 text-xs transition-[color,background-color,box-shadow] duration-[var(--ui-motion-hover,160ms)] ease-[var(--ui-motion-ease,cubic-bezier(0.22,1,0.36,1))] motion-reduce:transition-none xl:px-2 xl:text-[13px] 2xl:gap-1.5 2xl:px-3 2xl:text-sm",
            "focus:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
            isActive
              ? "bg-primary font-semibold text-on-primary shadow-[0_6px_16px_-6px_var(--primary)]"
              : "font-medium text-muted hover:bg-surface-muted hover:text-[var(--navy)]"
          );
          if (!entry.path.startsWith("/")) {
            return (
              <a
                key={entry.id}
                href={entry.path}
                data-nav-top-item="true"
                onKeyDown={handleTopNavKeyDown}
                className={linkClassName}
              >
                <Icon className="hidden h-3.5 w-3.5 shrink-0 xl:block 2xl:h-4 2xl:w-4" aria-hidden />
                <span>{entry.label}</span>
              </a>
            );
          }
          return (
            <Link
              key={entry.id}
              href={entry.path}
              data-nav-top-item="true"
              onKeyDown={handleTopNavKeyDown}
              aria-current={isActive ? "page" : undefined}
              className={linkClassName}
            >
              <Icon className="hidden h-3.5 w-3.5 shrink-0 xl:block 2xl:h-4 2xl:w-4" aria-hidden />
              <span>{entry.label}</span>
            </Link>
          );
        }

        const Icon = GROUP_ICONS[item.id];
        const isActive = item.entries.some((entry) => active?.id === entry.id);
        let lastSubGroup: NavSubGroupId | undefined;
        return (
          <DropdownMenu.Root key={item.id} modal={false}>
            <DropdownMenu.Trigger
              aria-label={item.label}
              data-nav-top-item="true"
              onKeyDown={handleTopNavKeyDown}
              className={cn(
                "inline-flex h-9 shrink-0 whitespace-nowrap items-center gap-1 rounded-full px-1.5 text-xs transition-[color,background-color,box-shadow] duration-[var(--ui-motion-hover,160ms)] ease-[var(--ui-motion-ease,cubic-bezier(0.22,1,0.36,1))] motion-reduce:transition-none xl:px-2 xl:text-[13px] 2xl:gap-1.5 2xl:px-3 2xl:text-sm",
                "focus:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
                isActive
                  ? "bg-primary font-semibold text-on-primary shadow-[0_6px_16px_-6px_var(--primary)]"
                  : "font-medium text-muted hover:bg-surface-muted hover:text-[var(--navy)]"
              )}
            >
              <Icon className="hidden h-3.5 w-3.5 shrink-0 xl:block 2xl:h-4 2xl:w-4" aria-hidden />
              <span>{item.label}</span>
              <ChevronDown className="h-3 w-3 shrink-0 xl:h-3.5 xl:w-3.5" aria-hidden />
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content
                data-bi-overlay="true"
                align="start"
                sideOffset={8}
                className="z-50 flex max-h-[min(78vh,640px)] min-w-60 flex-col gap-1 overflow-y-auto rounded-[18px] border border-border/80 bg-surface p-1.5 shadow-[var(--shadow-card-hover)]"
              >
                {item.entries.map((entry, index) => {
                  const EntryIcon = NAV_ICONS[entry.id];
                  if (!EntryIcon) throw new Error(`Missing desktop navigation icon for "${entry.id}"`);
                  const entryActive = active?.id === entry.id;
                  const showSubGroupHeading =
                    entry.subGroup !== undefined && entry.subGroup !== lastSubGroup;
                  if (entry.subGroup) {
                    lastSubGroup = entry.subGroup;
                  }
                  const resolvedBadgeCount =
                    entry.id === "leave-approvals"
                      ? (badgeSync.override ?? serverLeaveBadgeCount)
                      : entry.badgeCount;
                  const hasBadge =
                    typeof resolvedBadgeCount === "number" && resolvedBadgeCount > 0;
                  return (
                    <div key={entry.id}>
                      {showSubGroupHeading && entry.subGroup ? (
                        <>
                          {index > 0 ? (
                            <DropdownMenu.Separator className="my-1.5 h-px bg-border/80" />
                          ) : null}
                          <DropdownMenu.Label className="select-none px-3 py-1 text-[11px] font-semibold uppercase tracking-wide text-muted">
                            {NAV_SUBGROUP_LABELS[entry.subGroup]}
                          </DropdownMenu.Label>
                        </>
                      ) : null}
                      <DropdownMenu.Item asChild>
                        <Link
                          href={entry.path}
                          aria-current={entryActive ? "page" : undefined}
                          className={cn(
                            "flex min-h-10 items-center gap-3 rounded-xl px-3 py-2 text-sm font-medium outline-none transition-colors duration-[var(--ui-motion-hover,160ms)] ease-[var(--ui-motion-ease,cubic-bezier(0.22,1,0.36,1))] motion-reduce:transition-none",
                            "focus-visible:ring-2 focus-visible:ring-ring/40",
                            entryActive
                              ? "bg-[var(--selected-bg)] font-semibold text-primary ring-1 ring-primary/15 data-[highlighted]:bg-[var(--selected-bg)] data-[highlighted]:text-primary"
                              : "text-muted hover:bg-surface-hover hover:text-[var(--navy)] data-[highlighted]:bg-surface-hover data-[highlighted]:text-[var(--navy)]"
                          )}
                        >
                          <EntryIcon className="h-4 w-4 shrink-0" aria-hidden />
                          <span className="whitespace-nowrap">{entry.label}</span>
                          {hasBadge ? (
                            <span
                              data-testid="leave-approvals-nav-badge"
                              className="ml-auto inline-flex min-h-5 min-w-5 items-center justify-center rounded-full bg-primary/15 px-1.5 font-mono text-[11px] font-semibold tabular-nums text-primary"
                            >
                              {resolvedBadgeCount! > 99 ? "99+" : resolvedBadgeCount}
                              <span className="sr-only"> ({resolvedBadgeCount} chờ duyệt)</span>
                            </span>
                          ) : null}
                        </Link>
                      </DropdownMenu.Item>
                    </div>
                  );
                })}
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
        );
      })}
    </nav>
  );
}
