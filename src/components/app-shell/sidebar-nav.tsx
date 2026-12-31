"use client";

/**
 * SidebarNav — Client Component.
 * Hiển thị thanh điều hướng dọc (accordion theo nhóm) trong SidebarShell desktop (>= lg).
 *
 * Active state được tính từ usePathname() + useSearchParams() qua
 * findActiveNavEntry (hỗ trợ query + matchPaths + longest-prefix).
 *
 * Nhận danh sách đã được lọc tại AppShell; không tự filter path, không tự
 * quyết định visibility.
 */

import { useEffect, useState } from "react";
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

type SidebarNavItem = NavMenuEntry;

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
  finance: Landmark,
  admin: ShieldCheck,
  "my-work": ClipboardList,
};

export function SidebarNav({
  items,
}: {
  items: ReadonlyArray<SidebarNavItem>;
}) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const active = findActiveNavEntry(pathname, items, searchParams);
  const activeGroupId = active?.group ?? null;

  const [openGroups, setOpenGroups] = useState<Partial<Record<NavGroupId, boolean>>>(() =>
    activeGroupId ? { [activeGroupId]: true } : {},
  );

  useEffect(() => {
    if (!activeGroupId) return;
    queueMicrotask(() => {
      setOpenGroups((prev) =>
        prev[activeGroupId] === true ? prev : { ...prev, [activeGroupId]: true },
      );
    });
  }, [activeGroupId]);

  const leaveApprovalsItem = items.find((item) => item.id === "leave-approvals");
  const serverLeaveBadgeCount =
    typeof leaveApprovalsItem?.badgeCount === "number" &&
    Number.isFinite(leaveApprovalsItem.badgeCount) &&
    leaveApprovalsItem.badgeCount > 0
      ? Math.trunc(leaveApprovalsItem.badgeCount)
      : 0;

  const [badgeOverride, setBadgeOverride] = useState<{
    serverCount: number;
    count: number;
  } | null>(null);

  useEffect(() => {
    return subscribeLeavePendingApprovalCount((count) => {
      setBadgeOverride({ serverCount: serverLeaveBadgeCount, count });
    });
  }, [serverLeaveBadgeCount]);

  const effectiveLeaveBadgeCount =
    badgeOverride && badgeOverride.serverCount === serverLeaveBadgeCount
      ? badgeOverride.count
      : serverLeaveBadgeCount;

  const renderBadge = (entry: SidebarNavItem) => {
    const resolvedBadgeCount =
      entry.id === "leave-approvals"
        ? effectiveLeaveBadgeCount
        : entry.badgeCount;
    const hasBadge =
      typeof resolvedBadgeCount === "number" && resolvedBadgeCount > 0;
    if (!hasBadge) return null;
    return (
      <span
        data-testid="leave-approvals-nav-badge"
        className="ml-auto inline-flex min-h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-primary/15 px-1.5 font-mono text-[11px] font-semibold tabular-nums text-primary"
      >
        {resolvedBadgeCount! > 99 ? "99+" : resolvedBadgeCount}
        <span className="sr-only"> ({resolvedBadgeCount} chờ duyệt)</span>
      </span>
    );
  };

  return (
    <nav aria-label="Điều hướng chính" className="flex flex-col gap-1.5">
      {groupNavEntries(items).map((item) => {
        if (item.type === "entry") {
          const entry = item.entry;
          const Icon = NAV_ICONS[entry.id];
          if (!Icon) {
            throw new Error(`Missing sidebar navigation icon for "${entry.id}"`);
          }
          const isActive = active?.id === entry.id;
          const linkClassName = cn(
            "flex min-h-10 items-center gap-2.5 rounded-xl px-3 py-2 text-sm transition-[color,background-color,box-shadow] duration-[var(--ui-motion-hover,160ms)] ease-[var(--ui-motion-ease,cubic-bezier(0.22,1,0.36,1))] motion-reduce:transition-none",
            "focus:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
            isActive
              ? "bg-primary font-semibold text-on-primary shadow-[0_6px_16px_-6px_var(--primary)]"
              : "font-medium text-muted hover:bg-surface-muted hover:text-[var(--navy)]",
          );

          if (!entry.path.startsWith("/")) {
            return (
              <a key={entry.id} href={entry.path} className={linkClassName}>
                <Icon className="h-4 w-4 shrink-0" aria-hidden />
                <span className="truncate">{entry.label}</span>
              </a>
            );
          }

          return (
            <Link
              key={entry.id}
              href={entry.path}
              aria-current={isActive ? "page" : undefined}
              className={linkClassName}
            >
              <Icon className="h-4 w-4 shrink-0" aria-hidden />
              <span className="truncate">{entry.label}</span>
              {renderBadge(entry)}
            </Link>
          );
        }

        const GroupIcon = GROUP_ICONS[item.id];
        const hasActiveChild = item.entries.some((entry) => active?.id === entry.id);
        const isExpanded = Boolean(openGroups[item.id]);
        const panelId = `sidebar-group-${item.id}`;
        let lastSubGroup: NavSubGroupId | undefined;

        return (
          <section key={item.id} aria-label={item.label} className="flex flex-col">
            <button
              type="button"
              aria-expanded={isExpanded}
              aria-controls={panelId}
              onClick={() =>
                setOpenGroups((prev) => ({
                  ...prev,
                  [item.id]: !isExpanded,
                }))
              }
              className={cn(
                "flex min-h-10 w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-sm transition-[color,background-color] duration-[var(--ui-motion-hover,160ms)] ease-[var(--ui-motion-ease,cubic-bezier(0.22,1,0.36,1))] motion-reduce:transition-none",
                "focus:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
                hasActiveChild
                  ? "bg-[var(--selected-bg)] font-semibold text-primary"
                  : "font-semibold text-foreground/85 hover:bg-surface-muted hover:text-[var(--navy)]",
              )}
            >
              <GroupIcon className="h-4 w-4 shrink-0" aria-hidden />
              <span className="min-w-0 flex-1 truncate">{item.label}</span>
              <ChevronDown
                className={cn(
                  "h-4 w-4 shrink-0 transition-transform duration-200 motion-reduce:transition-none",
                  isExpanded && "rotate-180",
                )}
                aria-hidden
              />
            </button>

            {isExpanded ? (
              <div
                id={panelId}
                className="ml-3 mt-1 flex flex-col gap-0.5 border-l border-border/70 pl-2.5"
              >
                {item.entries.map((entry, index) => {
                  const EntryIcon = NAV_ICONS[entry.id];
                  if (!EntryIcon) {
                    throw new Error(`Missing sidebar navigation icon for "${entry.id}"`);
                  }
                  const entryActive = active?.id === entry.id;
                  const showSubGroupHeading =
                    entry.subGroup !== undefined && entry.subGroup !== lastSubGroup;
                  if (entry.subGroup) {
                    lastSubGroup = entry.subGroup;
                  }

                  const entryClassName = cn(
                    "flex min-h-9 items-center gap-2.5 rounded-xl px-2.5 py-1.5 text-[13px] transition-[color,background-color] duration-[var(--ui-motion-hover,160ms)] ease-[var(--ui-motion-ease,cubic-bezier(0.22,1,0.36,1))] motion-reduce:transition-none",
                    "focus:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
                    entryActive
                      ? "bg-[var(--selected-bg)] font-semibold text-primary"
                      : "font-medium text-muted hover:bg-surface-hover hover:text-[var(--navy)]",
                  );

                  return (
                    <div key={entry.id} className="flex flex-col">
                      {showSubGroupHeading && entry.subGroup ? (
                        <div
                          className={cn(
                            "select-none px-2.5 pb-1 text-[11px] font-semibold uppercase tracking-wide text-muted",
                            index > 0 && "mt-1.5 border-t border-border/60 pt-2",
                          )}
                        >
                          {NAV_SUBGROUP_LABELS[entry.subGroup]}
                        </div>
                      ) : null}
                      {!entry.path.startsWith("/") ? (
                        <a href={entry.path} className={entryClassName}>
                          <EntryIcon className="h-4 w-4 shrink-0" aria-hidden />
                          <span className="min-w-0 flex-1 truncate">{entry.label}</span>
                        </a>
                      ) : (
                        <Link
                          href={entry.path}
                          aria-current={entryActive ? "page" : undefined}
                          className={entryClassName}
                        >
                          <EntryIcon className="h-4 w-4 shrink-0" aria-hidden />
                          <span className="min-w-0 flex-1 truncate">{entry.label}</span>
                          {renderBadge(entry)}
                        </Link>
                      )}
                    </div>
                  );
                })}
              </div>
            ) : null}
          </section>
        );
      })}
    </nav>
  );
}
