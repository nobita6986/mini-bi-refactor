"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { usePathname } from "next/navigation";

import { isPortalPathname, isValidThemeId } from "@/lib/theme/theme-registry";

export const BI_APPEARANCE_PREVIEW_STORAGE_KEY = "mini-bi-appearance-preview-v1";

export type BiAppearancePreviewState = {
  brandName?: string;
  appTitle?: string;
  logoUrl?: string;
  faviconUrl?: string;
  themeId?: string;
} | null;

export type BiAppearancePreviewContextValue = {
  preview: BiAppearancePreviewState;
  isPreviewActive: boolean;
  setPreview: (next: BiAppearancePreviewState) => void;
  clearPreview: () => void;
};

const BiAppearancePreviewContext =
  createContext<BiAppearancePreviewContextValue | null>(null);

const previewListeners = new Set<() => void>();
let cachedRawSnapshot: string | null | undefined;
let cachedParsedSnapshot: BiAppearancePreviewState = null;

function notifyPreviewListeners(): void {
  for (const listener of previewListeners) {
    listener();
  }
}

function sanitizePreviewText(raw: unknown, maxLength = 120): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  return trimmed.slice(0, maxLength);
}

function sanitizePreviewAssetUrl(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 1024) return undefined;
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) {
    return trimmed;
  }
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }
  return undefined;
}

function sanitizePreviewState(raw: unknown): BiAppearancePreviewState {
  if (typeof raw !== "object" || raw === null) return null;
  const record = raw as Record<string, unknown>;
  const brandName = sanitizePreviewText(record.brandName);
  const appTitle = sanitizePreviewText(record.appTitle);
  const logoUrl = sanitizePreviewAssetUrl(record.logoUrl);
  const faviconUrl = sanitizePreviewAssetUrl(record.faviconUrl);
  const themeId = isValidThemeId(record.themeId as string | null | undefined)
    ? (record.themeId as string)
    : undefined;

  if (!brandName && !appTitle && !logoUrl && !faviconUrl && !themeId) {
    return null;
  }
  return {
    ...(brandName ? { brandName } : {}),
    ...(appTitle ? { appTitle } : {}),
    ...(logoUrl ? { logoUrl } : {}),
    ...(faviconUrl ? { faviconUrl } : {}),
    ...(themeId ? { themeId } : {}),
  };
}

function parsePreviewJson(raw: string | null): BiAppearancePreviewState {
  if (!raw) return null;
  try {
    return sanitizePreviewState(JSON.parse(raw));
  } catch {
    return null;
  }
}

function readPreviewSnapshot(): BiAppearancePreviewState {
  if (typeof window === "undefined") return null;
  let raw: string | null = null;
  try {
    raw = window.sessionStorage.getItem(BI_APPEARANCE_PREVIEW_STORAGE_KEY);
  } catch {
    raw = null;
  }
  if (raw === cachedRawSnapshot) {
    return cachedParsedSnapshot;
  }
  cachedRawSnapshot = raw;
  cachedParsedSnapshot = parsePreviewJson(raw);
  return cachedParsedSnapshot;
}

function subscribePreviewStore(listener: () => void): () => void {
  previewListeners.add(listener);
  return () => {
    previewListeners.delete(listener);
  };
}

function getServerPreviewSnapshot(): BiAppearancePreviewState {
  return null;
}

function getOptionalPathname(): string | null {
  try {
    // eslint-disable-next-line react-hooks/rules-of-hooks
    const pathname = usePathname();
    if (pathname) return pathname;
  } catch {
    // Router context unavailable in isolated unit tests
  }
  if (typeof window !== "undefined") {
    try {
      return window.location.pathname || null;
    } catch {
      return null;
    }
  }
  return null;
}

/** Clears tab-scoped BI appearance preview state from sessionStorage (safe on SSR/logout). */
export function clearBiAppearancePreviewStorage(): void {
  cachedRawSnapshot = null;
  cachedParsedSnapshot = null;
  if (typeof window !== "undefined") {
    try {
      window.sessionStorage.removeItem(BI_APPEARANCE_PREVIEW_STORAGE_KEY);
    } catch {
      // sessionStorage may be disabled
    }
  }
  notifyPreviewListeners();
}

function writeBiAppearancePreviewStorage(next: BiAppearancePreviewState): void {
  const sanitized = sanitizePreviewState(next);
  if (!sanitized) {
    clearBiAppearancePreviewStorage();
    return;
  }
  const serialized = JSON.stringify(sanitized);
  cachedRawSnapshot = serialized;
  cachedParsedSnapshot = sanitized;
  if (typeof window !== "undefined") {
    try {
      window.sessionStorage.setItem(BI_APPEARANCE_PREVIEW_STORAGE_KEY, serialized);
    } catch {
      // keep in-memory snapshot even if sessionStorage quota/access fails
    }
  }
  notifyPreviewListeners();
}

type SavedIconEntry = {
  link: HTMLLinkElement;
  prevHref: string | null;
  created: boolean;
};

/**
 * Provides tab-scoped appearance preview state (non-PII, sessionStorage-backed)
 * and renders a dismissible banner on internal BI / BI login routes when active.
 */
export function BiAppearancePreviewProvider({ children }: { children: ReactNode }) {
  const preview = useSyncExternalStore(
    subscribePreviewStore,
    readPreviewSnapshot,
    getServerPreviewSnapshot,
  );
  const pathname = getOptionalPathname();
  const isPortal = isPortalPathname(pathname);
  const activePreview = !isPortal ? preview : null;
  const isPreviewActive = activePreview !== null;

  const originalTitleRef = useRef<string | null>(null);
  const savedIconsRef = useRef<SavedIconEntry[] | null>(null);

  const setPreview = useCallback((next: BiAppearancePreviewState) => {
    writeBiAppearancePreviewStorage(next);
  }, []);

  const clearPreview = useCallback(() => {
    clearBiAppearancePreviewStorage();
  }, []);

  useEffect(() => {
    const nextTitle = activePreview?.appTitle;
    if (nextTitle) {
      if (originalTitleRef.current === null) {
        originalTitleRef.current = document.title;
      }
      const baseTitle = originalTitleRef.current;
      const sep = " — ";
      const sepIndex = baseTitle.lastIndexOf(sep);
      document.title =
        sepIndex !== -1
          ? `${baseTitle.slice(0, sepIndex + sep.length)}${nextTitle}`
          : nextTitle;
    } else if (originalTitleRef.current !== null) {
      document.title = originalTitleRef.current;
      originalTitleRef.current = null;
    }

    return () => {
      if (originalTitleRef.current !== null) {
        document.title = originalTitleRef.current;
        originalTitleRef.current = null;
      }
    };
  }, [activePreview?.appTitle, pathname]);

  useEffect(() => {
    const restoreIcons = () => {
      if (!savedIconsRef.current) return;
      for (const entry of savedIconsRef.current) {
        if (entry.created) {
          entry.link.remove();
        } else if (entry.prevHref !== null) {
          entry.link.setAttribute("href", entry.prevHref);
        }
      }
      savedIconsRef.current = null;
    };

    const nextFavicon = activePreview?.faviconUrl;
    if (!nextFavicon) {
      restoreIcons();
      return;
    }

    if (!savedIconsRef.current) {
      const existing = Array.from(
        document.head.querySelectorAll<HTMLLinkElement>(
          'link[rel="icon"], link[rel="shortcut icon"]',
        ),
      );
      if (existing.length > 0) {
        savedIconsRef.current = existing.map((link) => ({
          link,
          prevHref: link.getAttribute("href"),
          created: false,
        }));
      } else {
        const createdLink = document.createElement("link");
        createdLink.setAttribute("rel", "icon");
        document.head.appendChild(createdLink);
        savedIconsRef.current = [
          { link: createdLink, prevHref: null, created: true },
        ];
      }
    }

    for (const entry of savedIconsRef.current) {
      entry.link.setAttribute("href", nextFavicon);
    }

    return restoreIcons;
  }, [activePreview?.faviconUrl]);

  const value = useMemo<BiAppearancePreviewContextValue>(
    () => ({
      preview: activePreview,
      isPreviewActive,
      setPreview,
      clearPreview,
    }),
    [activePreview, isPreviewActive, setPreview, clearPreview],
  );

  return (
    <BiAppearancePreviewContext.Provider value={value}>
      {isPreviewActive ? (
        <div
          role="status"
          data-testid="bi-appearance-preview-banner"
          className="relative z-40 border-b border-primary/25 bg-primary/10 px-4 py-2 text-xs text-foreground backdrop-blur sm:text-sm print:hidden"
        >
          <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-2">
            <span className="font-medium">
              Đang xem trước giao diện &amp; thương hiệu (chỉ trong phiên làm việc này)
            </span>
            <button
              type="button"
              onClick={clearPreview}
              className="inline-flex min-h-9 shrink-0 items-center rounded-full border border-border bg-surface px-3 py-1 text-xs font-semibold text-foreground hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
            >
              Thoát xem trước
            </button>
          </div>
        </div>
      ) : null}
      {children}
    </BiAppearancePreviewContext.Provider>
  );
}

/** Returns preview context when inside BiAppearancePreviewProvider, or null otherwise. */
export function useOptionalBiAppearancePreview(): BiAppearancePreviewContextValue | null {
  return useContext(BiAppearancePreviewContext);
}
