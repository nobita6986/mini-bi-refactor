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

import {
  isPortalPathname,
  isValidThemeId,
  sanitizeSkinBackgroundUrl,
  type CustomThemeDef,
  type ThemeLayoutId,
  type ThemeTokens,
} from "@/lib/theme/theme-registry";

export const BI_APPEARANCE_PREVIEW_STORAGE_KEY = "mini-bi-appearance-preview-v1";

export type BiAppearancePreviewState = {
  brandName?: string;
  shortName?: string;
  companyLegalName?: string;
  supportHotline?: string;
  appTitle?: string;
  logoUrl?: string;
  faviconUrl?: string;
  themeId?: string;
  layoutId?: ThemeLayoutId;
  customTheme?: CustomThemeDef;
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

const HEX_COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/;
const PREVIEW_THEME_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,79}$/i;

function sanitizeHexColor(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  return HEX_COLOR_PATTERN.test(trimmed) ? trimmed : undefined;
}

function sanitizePreviewThemeTokens(raw: unknown): ThemeTokens | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const bg = sanitizeHexColor(r.bg);
  const fg = sanitizeHexColor(r.fg);
  const surface = sanitizeHexColor(r.surface);
  const muted = sanitizeHexColor(r.muted);
  const border = sanitizeHexColor(r.border);
  const primary = sanitizeHexColor(r.primary);
  const secondary = sanitizeHexColor(r.secondary);
  const accent = sanitizeHexColor(r.accent);
  const ring = sanitizeHexColor(r.ring);
  const tooltip = sanitizeHexColor(r.tooltip);
  const onPrimary = sanitizeHexColor(r.onPrimary);
  if (
    !bg ||
    !fg ||
    !surface ||
    !muted ||
    !border ||
    !primary ||
    !secondary ||
    !accent ||
    !ring ||
    !tooltip ||
    !onPrimary
  ) {
    return undefined;
  }
  if (!Array.isArray(r.chart) || r.chart.length !== 8) {
    return undefined;
  }
  const chart: string[] = [];
  for (const item of r.chart) {
    const hex = sanitizeHexColor(item);
    if (!hex) return undefined;
    chart.push(hex);
  }
  return {
    bg,
    fg,
    surface,
    muted,
    border,
    primary,
    secondary,
    accent,
    ring,
    tooltip,
    onPrimary,
    chart,
  };
}

function sanitizePreviewCustomTheme(raw: unknown): CustomThemeDef | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const rawId = typeof r.id === "string" ? r.id.trim() : "";
  if (!rawId || !PREVIEW_THEME_ID_PATTERN.test(rawId)) return undefined;
  const name = sanitizePreviewText(r.name, 80);
  if (!name) return undefined;
  const light = sanitizePreviewThemeTokens(r.light);
  const dark = sanitizePreviewThemeTokens(r.dark);
  if (!light || !dark) return undefined;

  const supportedLayouts = Array.isArray(r.supportedLayouts)
    ? Array.from(
        new Set(
          r.supportedLayouts.filter(
            (item): item is ThemeLayoutId => item === "topnav" || item === "sidebar",
          ),
        ),
      )
    : undefined;

  const backgroundUrl = sanitizeSkinBackgroundUrl(r.backgroundUrl);

  return {
    id: rawId,
    name,
    light,
    dark,
    ...(supportedLayouts && supportedLayouts.length > 0 ? { supportedLayouts } : {}),
    ...(r.isCustom === true ? { isCustom: true as const } : {}),
    ...(backgroundUrl ? { backgroundUrl } : {}),
  };
}

function sanitizePreviewState(raw: unknown): BiAppearancePreviewState {
  if (typeof raw !== "object" || raw === null) return null;
  const record = raw as Record<string, unknown>;
  const brandName = sanitizePreviewText(record.brandName, 80);
  const shortName = sanitizePreviewText(record.shortName, 24);
  const companyLegalName = sanitizePreviewText(record.companyLegalName, 160);
  const supportHotline =
    typeof record.supportHotline === "string"
      ? record.supportHotline.trim().slice(0, 32)
      : undefined;
  const appTitle = sanitizePreviewText(record.appTitle);
  const logoUrl = sanitizePreviewAssetUrl(record.logoUrl);
  const faviconUrl = sanitizePreviewAssetUrl(record.faviconUrl);
  const layoutId =
    record.layoutId === "topnav" || record.layoutId === "sidebar"
      ? record.layoutId
      : undefined;
  const customTheme = sanitizePreviewCustomTheme(record.customTheme);
  const rawThemeId =
    typeof record.themeId === "string" ? record.themeId.trim() : undefined;
  const themeId =
    isValidThemeId(rawThemeId) || (customTheme && rawThemeId === customTheme.id)
      ? rawThemeId
      : undefined;

  if (
    !brandName &&
    !shortName &&
    !companyLegalName &&
    supportHotline === undefined &&
    !appTitle &&
    !logoUrl &&
    !faviconUrl &&
    !themeId &&
    !layoutId &&
    !customTheme
  ) {
    return null;
  }
  return {
    ...(brandName ? { brandName } : {}),
    ...(shortName ? { shortName } : {}),
    ...(companyLegalName ? { companyLegalName } : {}),
    ...(supportHotline !== undefined ? { supportHotline } : {}),
    ...(appTitle ? { appTitle } : {}),
    ...(logoUrl ? { logoUrl } : {}),
    ...(faviconUrl ? { faviconUrl } : {}),
    ...(themeId ? { themeId } : {}),
    ...(layoutId ? { layoutId } : {}),
    ...(customTheme ? { customTheme } : {}),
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
