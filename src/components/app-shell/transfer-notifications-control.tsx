"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { BellRing } from "lucide-react";
import { DropdownMenu } from "radix-ui";

import { formatHcmDateTime } from "@/lib/direct-entry/submission-lifecycle";

import styles from "./transfer-notifications-control.module.css";

export const WORKER_TRANSFER_NOTIFICATIONS_CHANGED_EVENT =
  "bi:worker-transfer-notifications-changed";

const NOTIFICATIONS_ENDPOINT = "/api/direct-entry/worker-profiles/notifications";
const FALLBACK_DEEP_LINK = "/direct-entry/workers?scope=managed";

export type TransferNotificationItem = {
  notification_id: string;
  event_key: string;
  worker_id: string;
  worker_display_name: string;
  source_entry_id: string;
  source_project_id: string;
  source_project_name: string;
  target_entry_id: string;
  target_project_id: string;
  action_summary: string;
  deep_link_path: string;
  channel_state: string;
  read_at: string | null;
  resolved_at: string | null;
  resolution_reason: string | null;
  created_at: string;
};

export type TransferNotificationsPayload = {
  unread_count: number;
  items: TransferNotificationItem[];
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function sanitizeTransferDeepLink(raw: string | null | undefined): string {
  if (typeof raw !== "string") return FALLBACK_DEEP_LINK;
  const trimmed = raw.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//") || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    return FALLBACK_DEEP_LINK;
  }
  return trimmed;
}

export function projectTransferNotificationsPayload(
  payload: unknown,
): TransferNotificationsPayload | null {
  if (!isRecord(payload) || payload.ok !== true) return null;
  if (
    typeof payload.unread_count !== "number" ||
    !Number.isSafeInteger(payload.unread_count) ||
    payload.unread_count < 0 ||
    !Array.isArray(payload.items)
  ) {
    return null;
  }
  const items: TransferNotificationItem[] = [];
  for (const raw of payload.items) {
    if (!isRecord(raw)) return null;
    if (
      typeof raw.notification_id !== "string" ||
      typeof raw.event_key !== "string" ||
      typeof raw.worker_id !== "string" ||
      typeof raw.worker_display_name !== "string" ||
      typeof raw.source_entry_id !== "string" ||
      typeof raw.source_project_id !== "string" ||
      typeof raw.source_project_name !== "string" ||
      typeof raw.target_entry_id !== "string" ||
      typeof raw.target_project_id !== "string" ||
      typeof raw.action_summary !== "string" ||
      typeof raw.deep_link_path !== "string" ||
      typeof raw.channel_state !== "string" ||
      (raw.read_at !== null && typeof raw.read_at !== "string") ||
      (raw.resolved_at !== null && typeof raw.resolved_at !== "string") ||
      (raw.resolution_reason !== null && typeof raw.resolution_reason !== "string") ||
      typeof raw.created_at !== "string"
    ) {
      return null;
    }
    items.push({
      notification_id: raw.notification_id,
      event_key: raw.event_key,
      worker_id: raw.worker_id,
      worker_display_name: raw.worker_display_name,
      source_entry_id: raw.source_entry_id,
      source_project_id: raw.source_project_id,
      source_project_name: raw.source_project_name,
      target_entry_id: raw.target_entry_id,
      target_project_id: raw.target_project_id,
      action_summary: raw.action_summary,
      deep_link_path: sanitizeTransferDeepLink(raw.deep_link_path),
      channel_state: raw.channel_state,
      read_at: raw.read_at,
      resolved_at: raw.resolved_at,
      resolution_reason: raw.resolution_reason,
      created_at: raw.created_at,
    });
  }
  return { unread_count: payload.unread_count, items };
}

export function formatTransferNotificationTime(isoTimestamp: string, nowMs = Date.now()): string {
  const timestamp = Date.parse(isoTimestamp);
  if (!Number.isFinite(timestamp)) {
    return formatHcmDateTime(isoTimestamp);
  }
  const diffMinutes = Math.floor((nowMs - timestamp) / 60_000);
  if (diffMinutes < 1) return "Vừa xong";
  if (diffMinutes < 60) return `${diffMinutes} phút trước`;
  const diffHours = Math.floor(diffMinutes / 60);
  if (diffHours < 24) return `${diffHours} giờ trước`;
  return formatHcmDateTime(isoTimestamp);
}

export function TransferNotificationsControl() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [unreadCount, setUnreadCount] = useState(0);
  const [items, setItems] = useState<TransferNotificationItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [unavailable, setUnavailable] = useState(false);
  const [markingAll, setMarkingAll] = useState(false);

  const loadNotifications = useCallback(async () => {
    try {
      const response = await fetch(NOTIFICATIONS_ENDPOINT, {
        cache: "no-store",
        credentials: "same-origin",
        headers: { accept: "application/json" },
      });
      if (!response.ok) {
        setUnavailable(true);
        return;
      }
      const payload = (await response.json().catch(() => null)) as unknown;
      const projected = projectTransferNotificationsPayload(payload);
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
    window.addEventListener(WORKER_TRANSFER_NOTIFICATIONS_CHANGED_EVENT, handleRefresh);
    return () => {
      cancelled = true;
      window.removeEventListener("focus", handleRefresh);
      window.removeEventListener(WORKER_TRANSFER_NOTIFICATIONS_CHANGED_EVENT, handleRefresh);
    };
  }, [loadNotifications]);

  async function markReadAndNavigate(item: TransferNotificationItem): Promise<void> {
    const destination = sanitizeTransferDeepLink(item.deep_link_path);
    setOpen(false);
    if (item.read_at === null) {
      const nowIso = new Date().toISOString();
      setItems((current) =>
        current.map((entry) =>
          entry.notification_id === item.notification_id
            ? { ...entry, read_at: nowIso }
            : entry,
        ),
      );
      setUnreadCount((count) => Math.max(0, count - 1));
      try {
        await fetch(NOTIFICATIONS_ENDPOINT, {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json" },
          credentials: "same-origin",
          keepalive: true,
          body: JSON.stringify({ notification_id: item.notification_id }),
        });
      } catch {
        // Best-effort mark-read; deep-link navigation still proceeds cleanly.
      }
    }
    router.push(destination);
  }

  async function markAllRead(): Promise<void> {
    if (markingAll || unreadCount === 0) return;
    setMarkingAll(true);
    try {
      const response = await fetch(NOTIFICATIONS_ENDPOINT, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ mark_all: true }),
      });
      if (response.ok) {
        const nowIso = new Date().toISOString();
        setUnreadCount(0);
        setItems((current) =>
          current.map((item) => (item.read_at === null ? { ...item, read_at: nowIso } : item)),
        );
      }
    } catch {
      // Ignore transient network errors; next open reloads authoritative state.
    } finally {
      setMarkingAll(false);
    }
  }

  const badgeText = unreadCount > 99 ? "99+" : String(unreadCount);
  const triggerLabel =
    unreadCount > 0
      ? `Thông báo chuyển dự án (${unreadCount} chưa đọc)`
      : "Thông báo chuyển dự án";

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
        data-testid="transfer-notifications-trigger"
        className="relative inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-border/80 bg-surface text-foreground shadow-[var(--shadow-card)] transition-colors hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 lg:h-9 lg:w-9 xl:h-10 xl:w-10"
      >
        <BellRing className="h-4 w-4" aria-hidden="true" />
        {unreadCount > 0 ? (
          <span
            data-testid="transfer-notifications-badge"
            className="absolute -right-1 -top-1 inline-flex min-h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1 text-[11px] font-bold leading-none text-on-primary shadow-xs font-mono tabular-nums"
          >
            {badgeText}
          </span>
        ) : null}
      </DropdownMenu.Trigger>

      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          sideOffset={8}
          collisionPadding={12}
          data-testid="transfer-notifications-menu"
          className="z-50 w-80 max-w-[calc(100vw-2rem)] rounded-[18px] border border-border/80 bg-surface p-2 shadow-[var(--shadow-card-hover)]"
        >
          <div className={styles.menuHeader}>
            <span className="text-xs font-semibold uppercase tracking-wider text-[var(--navy)]">
              Thông báo chuyển dự án
            </span>
            {unreadCount > 0 ? (
              <div className={styles.headerMeta}>
                <span className="shrink-0 whitespace-nowrap rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-semibold text-primary font-mono tabular-nums">
                  {unreadCount} chưa đọc
                </span>
                <button
                  type="button"
                  data-testid="transfer-notifications-mark-all"
                  className={styles.markAllBtn}
                  disabled={markingAll}
                  onClick={() => void markAllRead()}
                >
                  Đọc hết
                </button>
              </div>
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
                Không có cảnh báo chuyển dự án chờ xử lý.
              </p>
            ) : (
              items.map((item) => {
                const isUnread = item.read_at === null;
                const isResolved = item.resolved_at !== null;
                return (
                  <DropdownMenu.Item
                    key={item.notification_id}
                    asChild
                    onSelect={(event) => {
                      event.preventDefault();
                      void markReadAndNavigate(item);
                    }}
                  >
                    <button
                      type="button"
                      data-testid={`transfer-notification-item-${item.notification_id}`}
                      className={styles.itemButton}
                    >
                      <span
                        aria-hidden="true"
                        className={
                          isUnread
                            ? "mt-1.5 h-2 w-2 shrink-0 rounded-full bg-primary"
                            : "mt-1.5 h-2 w-2 shrink-0 rounded-full bg-transparent"
                        }
                      />
                      <span className={styles.itemBody}>
                        <span className={styles.itemTopRow}>
                          <span className="truncate text-xs font-semibold text-[var(--navy)]">
                            {item.worker_display_name}
                          </span>
                          <span
                            className={
                              isResolved ? styles.statusPillResolved : styles.statusPillPending
                            }
                          >
                            {isResolved ? "Đã xử lý" : "Chờ xử lý"}
                          </span>
                        </span>
                        <span className="block truncate text-xs font-medium text-foreground">
                          Dự án cũ: {item.source_project_name}
                        </span>
                        <span className={styles.summaryText}>{item.action_summary}</span>
                        <span className="text-[11px] text-muted font-mono tabular-nums">
                          {formatTransferNotificationTime(item.created_at)}
                        </span>
                      </span>
                    </button>
                  </DropdownMenu.Item>
                );
              })
            )}
          </div>

          <div className="border-t border-border/75 pt-1.5">
            <DropdownMenu.Item asChild>
              <Link
                href={FALLBACK_DEEP_LINK}
                onClick={() => setOpen(false)}
                className="flex h-10 items-center justify-center rounded-xl px-3 text-xs font-semibold text-primary outline-none data-[highlighted]:bg-[var(--selected-bg)]"
              >
                Mở Dự án tôi quản lý
              </Link>
            </DropdownMenu.Item>
          </div>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
