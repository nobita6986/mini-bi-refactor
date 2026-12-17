"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { usePathname } from "next/navigation";

import { useOptionalBiAppearancePreview } from "@/components/appearance/bi-appearance-preview";
import {
  BI_COLOR_MODE_COOKIE,
  BI_HIDDEN_THEMES_STORAGE_KEY,
  BI_LAYOUT_PREF_COOKIE,
  BI_THEME_PREF_COOKIE,
  THEMES,
  THEME_STORAGE_KEY,
  dedupeCustomThemes,
  getThemeFromList,
  isPortalPathname,
  isThemeCompatibleWithLayout,
  isThemeIdValidInList,
  normalizeHiddenThemeIds,
  normalizeThemePolicy,
  parseColorModePrefCookie,
  parseLayoutPrefCookie,
  resolveColor,
  resolveEffectiveColorMode,
  resolveEffectiveLayoutId,
  resolveEffectiveThemeId,
  sanitizeSkinBackgroundUrl,
  toggleHiddenThemeId,
  tokensToCssVars,
  type ColorMode,
  type ColorModePreference,
  type ColorSlot,
  type CustomThemeDef,
  type LayoutPreference,
  type ThemeDef,
  type ThemeLayoutId,
  type ThemePolicy,
} from "./theme-registry";
import { useMounted } from "./use-mounted";

export interface ThemeContextValue {
  themeId: string;
  theme: ThemeDef;
  mode: ColorMode;
  systemMode: ColorMode;
  tokens: ThemeDef["light"];
  setTheme: (id: string) => void;
  resolveColor: (slot: ColorSlot) => string;
  policy: ThemePolicy;
  enabledThemes: readonly ThemeDef[];
  visibleThemes: readonly ThemeDef[];
  hiddenThemeIds: readonly string[];
  allowUserThemeOverride: boolean;
  canUserSelectTheme: boolean;
  layoutPreference: LayoutPreference;
  effectiveLayoutId: ThemeLayoutId;
  setLayoutPreference: (pref: LayoutPreference) => void;
  allowUserLayoutOverride: boolean;
  canUserSelectLayout: boolean;
  isBiInternal: boolean;
  colorModePreference: ColorModePreference;
  setColorModePreference: (pref: ColorModePreference) => void;
  toggleThemeVisibility: (id: string) => void;
  resetPersonalPreferences: () => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);
const DARK_MODE_QUERY = "(prefers-color-scheme: dark)";
const PREF_COOKIE_MAX_AGE = 31536000;
const RESET_THEME_SENTINEL = "";

function currentMode(): ColorMode {
  if (typeof window === "undefined") return "light";
  try {
    return window.matchMedia(DARK_MODE_QUERY).matches ? "dark" : "light";
  } catch {
    return "light";
  }
}

function subscribeToMode(onChange: () => void) {
  const query = window.matchMedia?.(DARK_MODE_QUERY);
  query?.addEventListener("change", onChange);
  return () => query?.removeEventListener("change", onChange);
}

function readCookieValue(name: string): string | null {
  if (typeof document === "undefined") return null;
  try {
    const raw = document.cookie;
    if (!raw) return null;
    const prefix = `${name}=`;
    for (const part of raw.split(";")) {
      const trimmed = part.trim();
      if (trimmed.startsWith(prefix)) {
        return decodeURIComponent(trimmed.slice(prefix.length));
      }
    }
  } catch {
    // cookie không khả dụng
  }
  return null;
}

function writePrefCookie(name: string, value: string | null): void {
  if (typeof document === "undefined") return;
  try {
    const secure =
      typeof window !== "undefined" && window.location?.protocol === "https:"
        ? "; Secure"
        : "";
    document.cookie =
      value === null
        ? `${name}=; Path=/; Max-Age=0; SameSite=Lax${secure}`
        : `${name}=${encodeURIComponent(value)}; Path=/; Max-Age=${PREF_COOKIE_MAX_AGE}; SameSite=Lax${secure}`;
  } catch {
    // cookie không khả dụng -> vẫn áp dụng trong session
  }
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

function readRawStoredThemeId(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(THEME_STORAGE_KEY);
  } catch {
    return null;
  }
}

function readRawStoredHiddenThemeIds(): unknown {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(BI_HIDDEN_THEMES_STORAGE_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

export function ThemeProvider({
  children,
  initialPolicy,
  isBiHost = false,
  customThemes,
  activeLayoutId,
  initialLayoutPreference,
  initialColorModePreference,
  initialThemeId,
}: {
  children: ReactNode;
  initialPolicy?: Partial<ThemePolicy> | null;
  isBiHost?: boolean;
  customThemes?: readonly CustomThemeDef[];
  activeLayoutId?: ThemeLayoutId;
  initialLayoutPreference?: LayoutPreference;
  initialColorModePreference?: ColorModePreference;
  initialThemeId?: string | null;
}) {
  const mounted = useMounted();
  const pathname = getOptionalPathname();
  const isPortal = isPortalPathname(pathname);
  const enforceOrgPolicy = Boolean(isBiHost && !isPortal);

  const dedupedCustomThemes = useMemo(
    () => (enforceOrgPolicy ? dedupeCustomThemes(customThemes) : []),
    [enforceOrgPolicy, customThemes],
  );
  const allThemes = useMemo<readonly (ThemeDef | CustomThemeDef)[]>(
    () => (enforceOrgPolicy ? [...THEMES, ...dedupedCustomThemes] : THEMES),
    [enforceOrgPolicy, dedupedCustomThemes],
  );

  const policy = useMemo(() => {
    const merged =
      activeLayoutId && !initialPolicy?.layoutId
        ? { ...initialPolicy, layoutId: activeLayoutId }
        : initialPolicy;
    return normalizeThemePolicy(merged, allThemes);
  }, [activeLayoutId, initialPolicy, allThemes]);

  const appearancePreview = useOptionalBiAppearancePreview();
  const previewCustomTheme =
    !isPortal && appearancePreview?.isPreviewActive
      ? (appearancePreview.preview?.customTheme ?? null)
      : null;

  const [layoutPrefOverride, setLayoutPrefOverride] =
    useState<LayoutPreference | null>(null);
  const layoutPreference: LayoutPreference =
    layoutPrefOverride ??
    (initialLayoutPreference !== undefined
      ? parseLayoutPrefCookie(initialLayoutPreference)
      : mounted
        ? parseLayoutPrefCookie(readCookieValue(BI_LAYOUT_PREF_COOKIE))
        : "system");

  const [colorModeOverride, setColorModeOverride] =
    useState<ColorModePreference | null>(null);
  const colorModePreference: ColorModePreference =
    colorModeOverride ??
    (initialColorModePreference !== undefined
      ? parseColorModePrefCookie(initialColorModePreference)
      : mounted
        ? parseColorModePrefCookie(readCookieValue(BI_COLOR_MODE_COOKIE))
        : "system");

  const previewLayoutId =
    !isPortal && appearancePreview?.isPreviewActive
      ? appearancePreview.preview?.layoutId
      : undefined;
  const resolvedLayoutId = resolveEffectiveLayoutId(
    layoutPreference,
    policy,
    enforceOrgPolicy,
  );
  const effectiveLayoutId: ThemeLayoutId =
    previewLayoutId === "topnav" || previewLayoutId === "sidebar"
      ? previewLayoutId
      : resolvedLayoutId;

  const themeLookupPool = useMemo<readonly (ThemeDef | CustomThemeDef)[]>(
    () => (previewCustomTheme ? [...allThemes, previewCustomTheme] : allThemes),
    [allThemes, previewCustomTheme],
  );

  const rawPreviewThemeId =
    !isPortal && appearancePreview?.isPreviewActive
      ? (appearancePreview.preview?.themeId ?? previewCustomTheme?.id ?? null)
      : null;
  const previewThemeId = isThemeIdValidInList(rawPreviewThemeId, themeLookupPool)
    ? rawPreviewThemeId
    : null;

  const [selectedThemeId, setThemeId] = useState<string | null>(
    () => initialThemeId ?? null,
  );
  const baseRawId =
    selectedThemeId === RESET_THEME_SENTINEL
      ? null
      : (selectedThemeId ??
        (mounted
          ? (readCookieValue(BI_THEME_PREF_COOKIE) ?? readRawStoredThemeId())
          : null));
  const resolvedThemeId = resolveEffectiveThemeId(baseRawId, policy, {
    enforceOrgPolicy,
    customThemes: dedupedCustomThemes,
    activeLayoutId: effectiveLayoutId,
  });
  const themeId = previewThemeId ?? resolvedThemeId;

  const systemMode = useSyncExternalStore<ColorMode>(
    subscribeToMode,
    currentMode,
    () => "light",
  );
  const mode = resolveEffectiveColorMode(colorModePreference, systemMode);

  const applyThemeToDom = useCallback(
    (id: string, mode: ColorMode) => {
      const theme = getThemeFromList(id, themeLookupPool);
      const el = document.documentElement;
      el.setAttribute("data-theme", theme.id);
      el.setAttribute("data-color-mode", mode);
      el.style.colorScheme = mode;
      const bgUrl = enforceOrgPolicy
        ? sanitizeSkinBackgroundUrl((theme as CustomThemeDef).backgroundUrl)
        : null;
      if (bgUrl) {
        el.setAttribute("data-bi-skin-bg", "true");
        el.style.setProperty("--bi-skin-bg-image", `url("${bgUrl}")`);
      } else {
        el.removeAttribute("data-bi-skin-bg");
        el.style.removeProperty("--bi-skin-bg-image");
      }
      const vars = tokensToCssVars(theme, mode);
      for (const name of Object.keys(vars)) el.style.setProperty(name, vars[name]);
    },
    [enforceOrgPolicy, themeLookupPool],
  );

  useEffect(() => {
    if (!mounted) return;
    applyThemeToDom(themeId, mode);
    const meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
    if (meta) {
      meta.content = colorModePreference === "system" ? "light dark" : colorModePreference;
    }
  }, [mounted, themeId, mode, colorModePreference, applyThemeToDom]);

  const [rawHiddenOverride, setRawHiddenOverride] = useState<string[] | null>(null);
  const [, setStorageSyncTick] = useState(0);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onStorage = (event: StorageEvent) => {
      if (
        event.key === null ||
        event.key === THEME_STORAGE_KEY ||
        event.key === BI_COLOR_MODE_COOKIE ||
        event.key === BI_HIDDEN_THEMES_STORAGE_KEY
      ) {
        if (event.key === null || event.key === THEME_STORAGE_KEY) {
          setThemeId(event.newValue ?? RESET_THEME_SENTINEL);
        }
        if (event.key === null || event.key === BI_COLOR_MODE_COOKIE) {
          setColorModeOverride(parseColorModePrefCookie(event.newValue));
        }
        if (event.key === null || event.key === BI_HIDDEN_THEMES_STORAGE_KEY) {
          setRawHiddenOverride(null);
        }
        setStorageSyncTick((n) => n + 1);
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  const setTheme = useCallback(
    (id: string) => {
      if (!isThemeIdValidInList(id, allThemes)) {
        return;
      }
      const candidate = allThemes.find((t) => t.id === id);
      if (
        enforceOrgPolicy &&
        (!policy.allowUserThemeOverride ||
          !policy.enabledThemeIds.includes(id) ||
          !isThemeCompatibleWithLayout(candidate, effectiveLayoutId))
      ) {
        return;
      }
      const theme = getThemeFromList(id, allThemes);
      setThemeId(theme.id);
      writePrefCookie(BI_THEME_PREF_COOKIE, theme.id);
      try {
        window.localStorage.setItem(THEME_STORAGE_KEY, theme.id);
      } catch {
        /* storage không khả dụng -> vẫn áp dụng trong session */
      }
    },
    [allThemes, effectiveLayoutId, enforceOrgPolicy, policy],
  );

  const setLayoutPreference = useCallback(
    (pref: LayoutPreference) => {
      if (enforceOrgPolicy && !policy.allowUserLayoutOverride) {
        return;
      }
      const next = parseLayoutPrefCookie(pref);
      setLayoutPrefOverride(next);
      writePrefCookie(BI_LAYOUT_PREF_COOKIE, next === "system" ? null : next);
    },
    [enforceOrgPolicy, policy.allowUserLayoutOverride],
  );

  const setColorModePreference = useCallback((pref: ColorModePreference) => {
    const next = parseColorModePrefCookie(pref);
    setColorModeOverride(next);
    writePrefCookie(BI_COLOR_MODE_COOKIE, next === "system" ? null : next);
    try {
      if (next === "system") {
        window.localStorage.removeItem(BI_COLOR_MODE_COOKIE);
      } else {
        window.localStorage.setItem(BI_COLOR_MODE_COOKIE, next);
      }
    } catch {
      // storage không khả dụng
    }
  }, []);

  const enabledThemes = useMemo(
    () =>
      enforceOrgPolicy
        ? allThemes.filter(
            (t) =>
              policy.enabledThemeIds.includes(t.id) &&
              isThemeCompatibleWithLayout(t, effectiveLayoutId),
          )
        : THEMES,
    [allThemes, effectiveLayoutId, enforceOrgPolicy, policy],
  );
  const enabledIds = useMemo(() => enabledThemes.map((t) => t.id), [enabledThemes]);
  const hiddenThemeIds = useMemo(
    () =>
      normalizeHiddenThemeIds(
        rawHiddenOverride ?? (mounted ? readRawStoredHiddenThemeIds() : []),
        enabledIds,
        themeId,
      ),
    [rawHiddenOverride, mounted, enabledIds, themeId],
  );
  const visibleThemes = useMemo(() => {
    if (hiddenThemeIds.length === 0) return enabledThemes;
    const hiddenSet = new Set(hiddenThemeIds);
    return enabledThemes.filter((t) => !hiddenSet.has(t.id));
  }, [enabledThemes, hiddenThemeIds]);

  const toggleThemeVisibility = useCallback(
    (id: string) => {
      const next = toggleHiddenThemeId(hiddenThemeIds, id, enabledIds, themeId);
      setRawHiddenOverride(next);
      try {
        if (next.length === 0) {
          window.localStorage.removeItem(BI_HIDDEN_THEMES_STORAGE_KEY);
        } else {
          window.localStorage.setItem(BI_HIDDEN_THEMES_STORAGE_KEY, JSON.stringify(next));
        }
      } catch {
        // storage không khả dụng
      }
    },
    [enabledIds, hiddenThemeIds, themeId],
  );

  const resetPersonalPreferences = useCallback(() => {
    setThemeId(RESET_THEME_SENTINEL);
    setLayoutPrefOverride("system");
    setColorModeOverride("system");
    setRawHiddenOverride([]);
    writePrefCookie(BI_THEME_PREF_COOKIE, null);
    writePrefCookie(BI_LAYOUT_PREF_COOKIE, null);
    writePrefCookie(BI_COLOR_MODE_COOKIE, null);
    try {
      window.localStorage.removeItem(THEME_STORAGE_KEY);
      window.localStorage.removeItem(BI_COLOR_MODE_COOKIE);
      window.localStorage.removeItem(BI_HIDDEN_THEMES_STORAGE_KEY);
    } catch {
      // storage không khả dụng
    }
  }, []);

  const canUserSelectTheme = !enforceOrgPolicy || policy.allowUserThemeOverride;
  const canUserSelectLayout = enforceOrgPolicy && policy.allowUserLayoutOverride;

  const value = useMemo<ThemeContextValue>(() => {
    const theme = getThemeFromList(themeId, themeLookupPool);
    return {
      themeId,
      theme,
      mode,
      systemMode,
      tokens: mode === "dark" ? theme.dark : theme.light,
      setTheme,
      resolveColor: (slot: ColorSlot) => resolveColor(slot, theme, mode),
      policy,
      enabledThemes,
      visibleThemes,
      hiddenThemeIds,
      allowUserThemeOverride: policy.allowUserThemeOverride,
      canUserSelectTheme,
      layoutPreference,
      effectiveLayoutId,
      setLayoutPreference,
      allowUserLayoutOverride: policy.allowUserLayoutOverride,
      canUserSelectLayout,
      isBiInternal: enforceOrgPolicy,
      colorModePreference,
      setColorModePreference,
      toggleThemeVisibility,
      resetPersonalPreferences,
    };
  }, [
    themeId,
    themeLookupPool,
    mode,
    systemMode,
    setTheme,
    policy,
    enabledThemes,
    visibleThemes,
    hiddenThemeIds,
    canUserSelectTheme,
    layoutPreference,
    effectiveLayoutId,
    setLayoutPreference,
    canUserSelectLayout,
    enforceOrgPolicy,
    colorModePreference,
    setColorModePreference,
    toggleThemeVisibility,
    resetPersonalPreferences,
  ]);

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useOptionalTheme(): ThemeContextValue | null {
  return useContext(ThemeContext);
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error("useTheme phải dùng bên trong <ThemeProvider>");
  return ctx;
}
