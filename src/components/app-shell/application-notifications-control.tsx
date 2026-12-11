"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { FileText } from "lucide-react";
import { DropdownMenu } from "radix-ui";

import {
  projectApplicationNotifications,
  type ApplicationNotificationItem,
} from "@/lib/recruitment-posts/applications-contract";
import { formatRecruitmentPostTimestampVi } from "@/lib/recruitment-posts/recruitment-post-ui-model";

import { useAppShellChromePlacement } from "@/components/app-shell/chrome-placement-context";

export const JOB_APPLICATIONS_CHANGED_EVENT = "bi:job-applications-changed";

function formatRelativeSubmittedAt(isoTimestamp: string): string {
  const timestamp = Date.parse(isoTimestamp);
  if (!Number.isFinite(timestamp)) {
    return formatRecruitmentPostTimestampVi(isoTimestamp);
  }
  const diffMinutes = Math.floor((Date.now() - timestamp) / 60_000);
  if (diffMinutes < 1) return "Vừa xong";
  if (diffMinutes < 60) return `${diffMinutes} phút trước`;
  const diffHours = Math.floor(diffMinutes / 60);
  if (diffHours < 24) return `${diffHours} giờ trước`;
  return formatRecruitmentPostTimestampVi(isoTimestamp);
}

export function ApplicationNotificationsControl() {
  const isSidebarFooter = useAppShellChromePlacement() === "sidebar-footer";
  const [open, setOpen] = useState(false);
  const [unreadCount, setUnreadCount] = useState(0);
  const [items, setItems] = useState<ApplicationNotificationItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [unavailable, setUnavailable] = useState(false);

  const loadNotifications = useCallback(async () => {
    try {
      const response = await fetch(
        "/api/recruitment-posts/applications/notifications",
        {
          cache: "no-store",
          credentials: "same-origin",
        },
      );
      if (!response.ok) {
        setUnavailable(true);
        return;
      }
      const payload = (await response.json().catch(() => null)) as {
        ok?: unknown;
        data?: unknown;
      } | null;
      if (!payload || payload.ok !== true) {
        setUnavailable(true);
        return;
      }
      const projected = projectApplicationNotifications(payload.data);
      if (!projected) {
        setUnavailable(true);
        return;
      }
      setUnavailable(false);
      setUnreadCount(projected.unread_count);
      setItems(projected.items);
    } catch {
      setUnavailable(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) {
        void loadNotifications();
      }
    });

    const handleRefresh = () => {
      void loadNotifications();
    };
    window.addEventListener("focus", handleRefresh);
    window.addEventListener(JOB_APPLICATIONS_CHANGED_EVENT, handleRefresh);
    return () => {
      cancelled = true;
      window.removeEventListener("focus", handleRefresh);
      window.removeEventListener(JOB_APPLICATIONS_CHANGED_EVENT, handleRefresh);
    };
  }, [loadNotifications]);

  const badgeText = unreadCount > 99 ? "99+" : String(unreadCount);
  const triggerLabel =
    unreadCount > 0 ? `Đơn ứng tuyển (${unreadCount} mới)` : "Đơn ứng tuyển";

  return (
    <DropdownMenu.Root
      modal={false}
      open={open}
      onOpenChange={(nextOpen) => {
        setOpen(nextOpen);
        if (nextOpen) {
          void loadNotifications();
        }
      }}
    >
      <DropdownMenu.Trigger
        aria-label={triggerLabel}
        title={triggerLabel}
        data-testid="application-notifications-trigger"
        className="relative inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-border/80 bg-surface text-foreground shadow-[var(--shadow-card)] transition-colors hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 lg:h-9 lg:w-9 xl:h-10 xl:w-10"
      >
        <FileText className="h-4 w-4" aria-hidden="true" />
        {unreadCount > 0 ? (
          <span
            data-testid="application-notifications-badge"
            className="absolute -right-1 -top-1 inline-flex min-h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1 text-[11px] font-bold leading-none text-on-primary shadow-xs font-mono tabular-nums"
          >
            {badgeText}
          </span>
        ) : null}
      </DropdownMenu.Trigger>

      <DropdownMenu.Portal>
        <DropdownMenu.Content
          data-bi-overlay="true"
          side={isSidebarFooter ? "top" : "bottom"}
          align={isSidebarFooter ? "start" : "end"}
          sideOffset={8}
          collisionPadding={12}
          data-testid="application-notifications-menu"
          className="z-[100] w-80 max-w-[calc(100vw-2rem)] rounded-[18px] border border-border/80 bg-surface p-2 shadow-[var(--shadow-card-hover)]"
        >
          <div className="flex items-center justify-between gap-2 border-b border-border/75 px-2.5 pb-2 pt-1">
            <span className="text-xs font-semibold uppercase tracking-wider text-[var(--navy)]">
              Thông báo đơn ứng tuyển
            </span>
            {unreadCount > 0 ? (
              <span className="shrink-0 whitespace-nowrap rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-semibold text-primary font-mono tabular-nums">
                {unreadCount} chưa đọc
              </span>
            ) : null}
          </div>

          <div className="max-h-80 overflow-y-auto py-1">
            {loading ? (
              <p className="px-3 py-4 text-center text-xs text-muted">
                Đang tải thông báo…
              </p>
            ) : unavailable ? (
              <p className="px-3 py-4 text-center text-xs text-muted">
                Chưa thể tải thông báo lúc này.
              </p>
            ) : items.length === 0 ? (
              <p className="px-3 py-4 text-center text-xs text-muted">
                Chưa có đơn ứng tuyển mới.
              </p>
            ) : (
              items.map((item) => {
                const isUnread = item.read_at === null;
                return (
                  <DropdownMenu.Item key={item.application_id} asChild>
                    <Link
                      href={`/recruitment-posts?tab=applications&applicationId=${encodeURIComponent(item.application_id)}`}
                      onClick={() => setOpen(false)}
                      data-testid={`application-notification-item-${item.application_id}`}
                      className="flex items-start gap-2.5 rounded-xl px-2.5 py-2 text-sm text-foreground outline-none transition-colors data-[highlighted]:bg-[var(--selected-bg)]"
                    >
                      <span
                        aria-hidden="true"
                        className={
                          isUnread
                            ? "mt-1.5 h-2 w-2 shrink-0 rounded-full bg-primary"
                            : "mt-1.5 h-2 w-2 shrink-0 rounded-full bg-transparent"
                        }
                      />
                      <span className="min-w-0 flex-1 space-y-0.5">
                        <span className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-[var(--navy)]">
                            Đơn ứng tuyển mới
                          </span>
                          <span className="shrink-0 text-[11px] text-muted font-mono tabular-nums">
                            {formatRelativeSubmittedAt(item.submitted_at)}
                          </span>
                        </span>
                        <span className="block truncate text-xs text-foreground">
                          {item.customer_name} · {item.industrial_park_name}
                        </span>
                        <span className="block truncate text-[11px] text-muted">
                          {item.province_name}
                          {item.post_status === "WITHDRAWN" ? " (Đã rút)" : ""}
                        </span>
                      </span>
                    </Link>
                  </DropdownMenu.Item>
                );
              })
            )}
          </div>

          <div className="border-t border-border/75 pt-1.5">
            <DropdownMenu.Item asChild>
              <Link
                href="/recruitment-posts?tab=applications"
                onClick={() => setOpen(false)}
                className="flex h-10 items-center justify-center rounded-xl px-3 text-xs font-semibold text-primary outline-none data-[highlighted]:bg-[var(--selected-bg)]"
              >
                Mở hộp thư Đơn ứng tuyển
              </Link>
            </DropdownMenu.Item>
          </div>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
