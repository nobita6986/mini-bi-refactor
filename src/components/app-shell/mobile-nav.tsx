"use client";

/**
 * MobileNav — Client Component.
 *
 * Hiển thị trigger button (hamburger) trên mobile, mở Sheet drawer bên trái.
 * Sheet được build trực tiếp trên `radix-ui` Dialog (shadcn-style pattern).
 *
 * - Trigger: button với `aria-controls`, `aria-expanded`.
 * - Overlay: Dialog Overlay (backdrop) mờ.
 * - ESC đóng + focus return: Dialog.Root lo.
 *
 * Danh sách nav được lọc tại AppShell Server Component và truyền qua props.
 */

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { Dialog } from "radix-ui";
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
  ClipboardCheck,
  ClipboardList,
  Clock,
  Factory,
  FileCheck2,
  FileDiff,
  FileSpreadsheet,
  GitCompareArrows,
  History,
  KeyRound,
  Landmark,
  LayoutDashboard,
  LayoutTemplate,
  ListChecks,
  MapPin,
  Menu,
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
  X,
} from "lucide-react";

import {
  findActiveNavEntry,
  groupNavEntries,
  NAV_SUBGROUP_LABELS,
  type NavMenuEntry,
  type NavSubGroupId,
} from "@/lib/navigation/registry";
import { subscribeLeavePendingApprovalCount } from "@/lib/leave/leave-pending-count-sync";
import { cn } from "@/lib/utils";
import { ThemeSelector } from "@/components/dashboard/theme-selector";

type MobileNavItem = NavMenuEntry;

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

export function MobileNav({
  items,
}: {
  items: ReadonlyArray<MobileNavItem>;
}) {
  const [open, setOpen] = useState(false);
  const [dialogContent, setDialogContent] = useState<HTMLDivElement | null>(null);
  const [themePickerOpen, setThemePickerOpen] = useState(false);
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
    prevItems: ReadonlyArray<MobileNavItem>;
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

  const renderEntry = (entry: MobileNavItem) => {
    const Icon = NAV_ICONS[entry.id];
    if (!Icon) throw new Error(`Missing mobile navigation icon for "${entry.id}"`);
    const isActive = active?.id === entry.id;
    const resolvedBadgeCount =
      entry.id === "leave-approvals"
        ? (badgeSync.override ?? serverLeaveBadgeCount)
        : entry.badgeCount;
    const hasBadge =
      typeof resolvedBadgeCount === "number" && resolvedBadgeCount > 0;
    const linkClassName = cn(
      "inline-flex min-h-11 h-10 shrink-0 items-center gap-3 rounded-md px-3 text-sm font-medium transition-colors duration-[var(--ui-motion-hover,160ms)] ease-[var(--ui-motion-ease,cubic-bezier(0.22,1,0.36,1))] motion-reduce:transition-none",
      "focus:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
      isActive
        ? "bg-primary/10 font-semibold text-foreground"
        : "text-muted hover:bg-surface-hover hover:text-foreground"
    );
    if (!entry.path.startsWith("/")) {
      return (
        <a
          key={entry.id}
          href={entry.path}
          onClick={() => setOpen(false)}
          className={linkClassName}
        >
          <Icon className="h-4 w-4 shrink-0" aria-hidden />
          <span>{entry.label}</span>
        </a>
      );
    }
    return (
      <Link
        key={entry.id}
        href={entry.path}
        aria-current={isActive ? "page" : undefined}
        onClick={() => setOpen(false)}
        className={linkClassName}
      >
        <Icon className="h-4 w-4 shrink-0" aria-hidden />
        <span>{entry.label}</span>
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
    );
  };

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setThemePickerOpen(false);
      }}
    >
      {/* Trigger chỉ hiện dưới lg (mobile + tablet <1024px) */}
      <Dialog.Trigger asChild>
        <button
          type="button"
          aria-label="Mở menu điều hướng"
          aria-controls="mobile-nav-sheet"
          className={cn(
            "inline-flex min-h-11 min-w-11 h-9 w-9 items-center justify-center rounded-md text-foreground transition-colors duration-[var(--ui-motion-hover,160ms)] ease-[var(--ui-motion-ease,cubic-bezier(0.22,1,0.36,1))] motion-reduce:transition-none",
            "hover:bg-surface-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
            "lg:hidden"
          )}
        >
          <Menu className="h-5 w-5" aria-hidden />
        </button>
      </Dialog.Trigger>

      <Dialog.Portal>
        <Dialog.Overlay
          data-ui-overlay-motion="true"
          className={cn(
            "fixed inset-0 z-30 bg-black/40 backdrop-blur-sm motion-reduce:animate-none",
            "data-[state=open]:animate-in data-[state=closed]:animate-out",
            "data-[state=open]:fade-in-0 data-[state=closed]:fade-out-0"
          )}
        />
        <Dialog.Content
          ref={setDialogContent}
          onEscapeKeyDown={(event) => {
            if (themePickerOpen) event.preventDefault();
          }}
          id="mobile-nav-sheet"
          data-ui-drawer-motion="left"
          data-bi-overlay="true"
          aria-describedby={undefined}
          className={cn(
            "fixed inset-y-0 left-0 z-40 flex w-72 max-w-[85vw] flex-col gap-2 border-r border-border bg-surface p-4 shadow-xl motion-reduce:animate-none",
            "data-[state=open]:animate-in data-[state=closed]:animate-out",
            "data-[state=open]:slide-in-from-left data-[state=closed]:slide-out-to-left",
            "duration-200"
          )}
        >
          <div className="flex items-center justify-between">
            <span className="text-sm font-semibold text-foreground">Điều hướng</span>
            <Dialog.Close asChild>
              <button
                type="button"
                aria-label="Đóng menu"
                className={cn(
                  "inline-flex min-h-11 min-w-11 h-9 w-9 items-center justify-center rounded-md text-foreground transition-colors duration-[var(--ui-motion-hover,160ms)] ease-[var(--ui-motion-ease,cubic-bezier(0.22,1,0.36,1))] motion-reduce:transition-none",
                  "hover:bg-surface-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                )}
              >
                <X className="h-5 w-5" aria-hidden />
              </button>
            </Dialog.Close>
          </div>

          <nav aria-label="Điều hướng chính (di động)" className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto">
            {groupNavEntries(items).map((item) => {
              if (item.type === "entry") {
                return renderEntry(item.entry);
              }
              let lastSubGroup: NavSubGroupId | undefined;
              return (
                <section key={item.id} aria-label={item.label} className="mt-2">
                  <h2 className="px-3 pb-1 text-xs font-semibold uppercase tracking-wide text-muted">
                    {item.label}
                  </h2>
                  <div className="ml-2 flex flex-col gap-1 border-l border-border pl-2">
                    {item.entries.map((entry, index) => {
                      const showSubGroupHeading =
                        entry.subGroup !== undefined && entry.subGroup !== lastSubGroup;
                      if (entry.subGroup) {
                        lastSubGroup = entry.subGroup;
                      }
                      return (
                        <div key={entry.id} className="flex flex-col">
                          {showSubGroupHeading && entry.subGroup ? (
                            <h3
                              className={cn(
                                "px-3 pb-1 text-[11px] font-semibold uppercase tracking-wide text-muted",
                                index > 0 && "mt-1.5 border-t border-border/60 pt-2",
                              )}
                            >
                              {NAV_SUBGROUP_LABELS[entry.subGroup]}
                            </h3>
                          ) : null}
                          {renderEntry(entry)}
                        </div>
                      );
                    })}
                  </div>
                </section>
              );
            })}
          </nav>

          <Dialog.Title className="sr-only">Menu điều hướng chính</Dialog.Title>
          <div className="mt-auto flex justify-end border-t border-border pt-3">
            <ThemeSelector
              compact
              portalContainer={dialogContent}
              onOpenChange={setThemePickerOpen}
            />
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
