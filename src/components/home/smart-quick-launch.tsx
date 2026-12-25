"use client";

import { useMemo, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { Pin, PinOff, SlidersHorizontal, Sparkles, X } from "lucide-react";
import { Popover } from "radix-ui";

import { useOrgBranding } from "@/lib/appearance/branding-context";
import {
  QUICK_LAUNCH_CATALOG_META,
  recordQuickLaunchVisit,
  resolveQuickLaunchShortLabel,
  resolveQuickLaunchSlots,
  type HomeCapabilitiesSummary,
  type HomeCardId,
  type QuickLaunchSlot,
  type QuickLaunchUsageMap,
} from "@/lib/home/home-contract";
import type { NavMenuEntry } from "@/lib/navigation/registry";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import styles from "./home-workspace.module.css";

export const HOME_QUICK_LAUNCH_MAX_SLOTS = 5;
export const HOME_QUICK_LAUNCH_MAX_PINS = 2;

const QUICK_LAUNCH_STORAGE_PREFIX = "bi:home-ql:v1:";

const FORBIDDEN_QUICK_LAUNCH_PATHS = new Set<string>(["/", "/crm"]);

const CATALOG_PATHS_BY_ID: Readonly<Record<string, string>> = {
  "direct-entry": "/direct-entry",
  "crm-leads": "/crm/leads",
  "crm-inbox": "/crm/inbox",
  "salary-advances": "/salary-advances",
  "worker-operations": "/direct-entry/workers",
  "recruitment-posts": "/recruitment-posts",
  "cccd-review": "/dashboard?tab=cccd-review",
  "worker-attendance-report": "/attendance/workers",
  "crm-management": "/crm/management",
  "leave-approvals": "/leave?tab=approvals",
  "attendance-report": "/admin/attendance",
  "work-report-reviews": "/work-reports/reviews",
  finance: "/finance/vendors",
  "finance-reports": "/finance/reports",
  "work-report-analytics": "/work-reports/analytics",
  "work-reports": "/work-reports",
  leave: "/leave",
  "attendance-explanations": "/leave?tab=explanations",
  bulletins: "/bulletins",
  "admin-users": "/admin/organization/persons",
  "admin-permission-groups": "/admin/access/groups",
  "admin-settings-appearance": "/admin/settings/appearance",
  approvals: "/approvals",
  "my-assets": "/assets?tab=my-holdings",
};

export type QuickLaunchStoredState = {
  pinnedIds: string[];
  usageMap: QuickLaunchUsageMap;
};

/**
 * Deterministic non-PII hash of `actor.app_user_id` for `localStorage` isolation on shared workstations.
 */
export function buildQuickLaunchStorageKey(
  appUserId: string,
  serverScopeKey?: string | null,
): string {
  const custom = serverScopeKey?.trim();
  if (custom) {
    return `${QUICK_LAUNCH_STORAGE_PREFIX}${custom}`;
  }
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  const input = `bi-home-ql:${appUserId}`;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b) >>> 0;
  }
  const digest = `${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(8, "0")}`;
  return `${QUICK_LAUNCH_STORAGE_PREFIX}${digest}`;
}

export function isCatalogEntryAllowedByCapabilities(
  entryId: string,
  caps: HomeCapabilitiesSummary,
): boolean {
  switch (entryId) {
    case "direct-entry":
      return caps.can_direct_entry;
    case "worker-operations":
      return caps.can_direct_entry || caps.is_project_manager || caps.allowed_worker_tabs.length > 0;
    case "recruitment-posts":
      return caps.can_direct_entry || caps.is_project_manager || caps.is_full_admin || caps.is_bod;
    case "cccd-review":
      return caps.can_direct_entry || caps.is_full_admin || caps.is_bod;
    case "worker-attendance-report":
      return caps.is_project_manager || caps.is_full_admin || caps.is_bod;
    case "crm-leads":
      return caps.can_operate_crm;
    case "crm-inbox":
      return caps.can_operate_crm || caps.can_manage_crm;
    case "crm-management":
      return caps.can_manage_crm || caps.can_view_crm_bod_analytics;
    case "leave-approvals":
      return caps.can_approve_leave_and_explanations;
    case "attendance-report":
      return caps.can_view_attendance_report;
    case "work-report-reviews":
      return caps.can_review_work_reports;
    case "finance":
    case "finance-reports":
      return caps.can_view_vendor_finance;
    case "salary-advances":
      return (
        caps.is_project_manager ||
        caps.is_project_accountant ||
        caps.is_bod ||
        caps.is_full_admin
      );
    case "work-report-analytics":
      return caps.is_bod || caps.is_full_admin;
    case "work-reports":
      return caps.has_work_report_obligations;
    case "leave":
    case "attendance-explanations":
      return caps.can_access_leave;
    case "bulletins":
    case "approvals":
    case "my-assets":
      return true;
    case "admin-users":
    case "admin-permission-groups":
    case "admin-settings-appearance":
      return caps.can_view_admin || caps.is_full_admin;
    case "dashboard":
    case "crm-today":
      return false;
    default:
      return false;
  }
}

function isForbiddenPath(path: string): boolean {
  const basePath = path.split("?")[0] ?? path;
  return (
    FORBIDDEN_QUICK_LAUNCH_PATHS.has(path) ||
    FORBIDDEN_QUICK_LAUNCH_PATHS.has(basePath)
  );
}

/**
 * Zero-Leak RBAC filter: intersects optional server nav entries with live capabilities
 * and strips any retired/duplicate home routes.
 */
export function filterZeroLeakEntries(
  capabilities: HomeCapabilitiesSummary,
  allowedEntries?: readonly NavMenuEntry[],
): NavMenuEntry[] {
  if (allowedEntries && allowedEntries.length > 0) {
    const out: NavMenuEntry[] = [];
    for (const entry of allowedEntries) {
      if (isForbiddenPath(entry.path)) continue;
      if (!QUICK_LAUNCH_CATALOG_META[entry.id]) continue;
      if (!isCatalogEntryAllowedByCapabilities(entry.id, capabilities)) continue;
      out.push(entry);
    }
    return out;
  }

  const derived: NavMenuEntry[] = [];
  const orderedMeta = Object.values(QUICK_LAUNCH_CATALOG_META).sort(
    (a, b) => a.defaultOrder - b.defaultOrder,
  );
  for (const meta of orderedMeta) {
    const path = CATALOG_PATHS_BY_ID[meta.entryId];
    if (!path || isForbiddenPath(path)) continue;
    if (!isCatalogEntryAllowedByCapabilities(meta.entryId, capabilities)) continue;
    derived.push({
      id: meta.entryId,
      label: meta.shortLabel,
      path,
    });
  }
  return derived;
}

export function parseQuickLaunchStoredState(raw: string | null): QuickLaunchStoredState {
  if (!raw) return { pinnedIds: [], usageMap: {} };
  try {
    const parsed = JSON.parse(raw) as {
      pinnedIds?: unknown;
      usageMap?: unknown;
    } | null;
    if (!parsed || typeof parsed !== "object") {
      return { pinnedIds: [], usageMap: {} };
    }
    const pinnedIds = Array.isArray(parsed.pinnedIds)
      ? parsed.pinnedIds
          .filter((v): v is string => typeof v === "string" && v.length > 0)
          .slice(0, HOME_QUICK_LAUNCH_MAX_PINS)
      : [];
    const usageMap: QuickLaunchUsageMap = {};
    if (parsed.usageMap && typeof parsed.usageMap === "object" && !Array.isArray(parsed.usageMap)) {
      for (const [key, val] of Object.entries(parsed.usageMap)) {
        if (!val || typeof val !== "object") continue;
        const rec = val as { s?: unknown; t?: unknown };
        if (
          typeof rec.s === "number" &&
          Number.isFinite(rec.s) &&
          rec.s > 0 &&
          typeof rec.t === "number" &&
          Number.isFinite(rec.t) &&
          rec.t > 0
        ) {
          usageMap[key] = { s: rec.s, t: rec.t };
        }
      }
    }
    return { pinnedIds, usageMap };
  } catch {
    return { pinnedIds: [], usageMap: {} };
  }
}

export function toggleQuickLaunchPin(
  currentPinned: readonly string[],
  entryId: string,
  allowedIds: ReadonlySet<string>,
  maxPins = HOME_QUICK_LAUNCH_MAX_PINS,
): string[] {
  const sanitized = currentPinned.filter((id) => allowedIds.has(id));
  if (sanitized.includes(entryId)) {
    return sanitized.filter((id) => id !== entryId);
  }
  if (!allowedIds.has(entryId) || sanitized.length >= maxPins) {
    return sanitized;
  }
  return [...sanitized, entryId];
}

const EMPTY_STORED_STATE: QuickLaunchStoredState = {
  pinnedIds: [],
  usageMap: {},
};

const QUICK_LAUNCH_CHANGE_EVENT = "bi:home-quick-launch-changed";
const snapshotCache = new Map<string, { raw: string | null; parsed: QuickLaunchStoredState }>();

function readStoredQuickLaunchSnapshot(storageKey: string): QuickLaunchStoredState {
  if (typeof window === "undefined") return EMPTY_STORED_STATE;
  try {
    const raw = window.localStorage.getItem(storageKey);
    const cached = snapshotCache.get(storageKey);
    if (cached && cached.raw === raw) {
      return cached.parsed;
    }
    const parsed = parseQuickLaunchStoredState(raw);
    snapshotCache.set(storageKey, { raw, parsed });
    return parsed;
  } catch {
    return EMPTY_STORED_STATE;
  }
}

function getServerQuickLaunchSnapshot(): QuickLaunchStoredState {
  return EMPTY_STORED_STATE;
}

function subscribeQuickLaunchStore(listener: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const handler = () => listener();
  window.addEventListener("storage", handler);
  window.addEventListener(QUICK_LAUNCH_CHANGE_EVENT, handler);
  return () => {
    window.removeEventListener("storage", handler);
    window.removeEventListener(QUICK_LAUNCH_CHANGE_EVENT, handler);
  };
}

function writeStoredQuickLaunchState(
  storageKey: string,
  state: QuickLaunchStoredState,
): void {
  if (typeof window === "undefined") return;
  try {
    const raw = JSON.stringify(state);
    window.localStorage.setItem(storageKey, raw);
    snapshotCache.set(storageKey, { raw, parsed: state });
    window.dispatchEvent(new Event(QUICK_LAUNCH_CHANGE_EVENT));
  } catch {
    // Ignore quota / private mode storage failures
  }
}

function persistQuickLaunchVisit(
  storageKey: string,
  pinnedIds: readonly string[],
  usageMap: QuickLaunchUsageMap,
  entryId: string,
): void {
  const nextUsage = recordQuickLaunchVisit(usageMap, entryId, Date.now());
  if (nextUsage === usageMap) return;
  writeStoredQuickLaunchState(storageKey, {
    pinnedIds: [...pinnedIds],
    usageMap: nextUsage,
  });
}

function persistQuickLaunchPinToggle(
  storageKey: string,
  pinnedIds: readonly string[],
  usageMap: QuickLaunchUsageMap,
  entryId: string,
  allowedIds: ReadonlySet<string>,
): void {
  const nextPinned = toggleQuickLaunchPin(
    pinnedIds,
    entryId,
    allowedIds,
    HOME_QUICK_LAUNCH_MAX_PINS,
  );
  writeStoredQuickLaunchState(storageKey, {
    pinnedIds: nextPinned,
    usageMap,
  });
}

export function SmartQuickLaunch({
  appUserId,
  storageScopeKey,
  capabilities,
  activeCardIds,
  allowedEntries,
  referenceNowMs,
}: {
  appUserId: string;
  storageScopeKey?: string;
  capabilities: HomeCapabilitiesSummary;
  activeCardIds: readonly HomeCardId[];
  allowedEntries?: readonly NavMenuEntry[];
  referenceNowMs?: number;
}) {
  const branding = useOrgBranding();
  const storageKey = useMemo(
    () => buildQuickLaunchStorageKey(appUserId, storageScopeKey),
    [appUserId, storageScopeKey],
  );
  const safeEntries = useMemo(
    () => filterZeroLeakEntries(capabilities, allowedEntries),
    [capabilities, allowedEntries],
  );
  const allowedIdSet = useMemo(
    () => new Set(safeEntries.map((entry) => entry.id)),
    [safeEntries],
  );

  const stored = useSyncExternalStore(
    subscribeQuickLaunchStore,
    () => readStoredQuickLaunchSnapshot(storageKey),
    getServerQuickLaunchSnapshot,
  );
  const [customizeOpen, setCustomizeOpen] = useState(false);

  const effectivePinnedIds = useMemo(
    () => stored.pinnedIds.filter((id) => allowedIdSet.has(id)).slice(0, HOME_QUICK_LAUNCH_MAX_PINS),
    [stored.pinnedIds, allowedIdSet],
  );

  const slots: QuickLaunchSlot[] = useMemo(
    () =>
      resolveQuickLaunchSlots({
        allowedEntries: safeEntries,
        activeCardIds,
        pinnedIds: effectivePinnedIds,
        usageMap: stored.usageMap,
        nowMs: referenceNowMs,
        maxSlots: HOME_QUICK_LAUNCH_MAX_SLOTS,
        branding,
      }),
    [safeEntries, activeCardIds, effectivePinnedIds, stored.usageMap, referenceNowMs, branding],
  );

  if (slots.length === 0) {
    return null;
  }

  const handleVisit = (entryId: string) => {
    persistQuickLaunchVisit(storageKey, effectivePinnedIds, stored.usageMap, entryId);
  };

  const handleTogglePin = (entryId: string) => {
    persistQuickLaunchPinToggle(
      storageKey,
      effectivePinnedIds,
      stored.usageMap,
      entryId,
      allowedIdSet,
    );
  };

  const pinsFull = effectivePinnedIds.length >= HOME_QUICK_LAUNCH_MAX_PINS;

  return (
    <section
      aria-label="Lối tắt hay truy cập"
      data-testid="smart-quick-launch"
      data-bi-panel="card"
      className={styles.quickLaunchBar}
    >
      <div className={styles.quickLaunchHeader}>
        <span className={styles.quickLaunchTitle}>
          <Sparkles className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
          <span>Truy cập nhanh</span>
        </span>

        <div className={styles.quickLaunchCustomize}>
        <Popover.Root open={customizeOpen} onOpenChange={setCustomizeOpen}>
          <Popover.Trigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              data-home-touch="true"
              data-testid="quick-launch-customize-btn"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Ghim ({effectivePinnedIds.length}/{HOME_QUICK_LAUNCH_MAX_PINS})</span>
            </Button>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content
              align="end"
              sideOffset={6}
              data-bi-overlay="true"
              data-ui-popover-motion="true"
              className={cn(styles.popoverSurface, "w-[min(22rem,calc(100vw-1.5rem))]")}
            >
              <div className="mb-2 flex items-center justify-between gap-2 border-b border-border pb-2">
                <div>
                  <p className="text-xs font-semibold text-[var(--navy)]">
                    Ghim lối tắt ưu tiên
                  </p>
                  <p className="text-[11px] text-muted">
                    Chọn tối đa {HOME_QUICK_LAUNCH_MAX_PINS} lối tắt cố định đầu hàng.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setCustomizeOpen(false)}
                  className="inline-flex h-7 w-7 items-center justify-center rounded-full text-muted hover:bg-surface-muted hover:text-foreground"
                  aria-label="Đóng"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>

              <div className="max-h-64 space-y-1 overflow-y-auto pr-0.5">
                {safeEntries.map((entry) => {
                  const isPinned = effectivePinnedIds.includes(entry.id);
                  const shortLabel = resolveQuickLaunchShortLabel(
                    entry.id,
                    entry.label,
                    branding,
                  );
                  const disabled = !isPinned && pinsFull;
                  return (
                    <button
                      key={entry.id}
                      type="button"
                      disabled={disabled}
                      onClick={() => handleTogglePin(entry.id)}
                      data-testid={`quick-launch-pin-option-${entry.id}`}
                      className={cn(
                        "flex min-h-11 w-full items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left text-xs transition-colors md:min-h-9",
                        isPinned
                          ? "border-primary/40 bg-[var(--selected-bg)] font-semibold text-primary"
                          : "border-border bg-surface-muted text-foreground hover:bg-surface-hover",
                        disabled && "cursor-not-allowed opacity-50",
                      )}
                    >
                      <span className="truncate">{shortLabel}</span>
                      {isPinned ? (
                        <PinOff className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      ) : (
                        <Pin className="h-3.5 w-3.5 shrink-0 text-muted" aria-hidden="true" />
                      )}
                    </button>
                  );
                })}
              </div>
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
        </div>
      </div>

      <div className={styles.quickLaunchTrack}>
        {slots.map((slot) => (
          <Link
            key={slot.entryId}
            href={slot.path}
            onClick={() => handleVisit(slot.entryId)}
            data-home-touch="true"
            data-pinned={slot.pinned ? "true" : "false"}
            data-testid={`quick-launch-slot-${slot.entryId}`}
            className={styles.quickLaunchPill}
          >
            {slot.pinned ? (
              <Pin className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />
            ) : null}
            <span>{slot.shortLabel}</span>
          </Link>
        ))}
      </div>
    </section>
  );
}
