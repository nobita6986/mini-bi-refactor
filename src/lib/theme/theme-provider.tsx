"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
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
  BI_PREF_SCOPE_COOKIE,
  BI_PREF_SCOPE_STORAGE_KEY,
  BI_THEME_PREF_COOKIE,
  THEMES,
  THEME_STORAGE_KEY,
  clearPersonalAppearanceBrowserStorage,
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

type PersistedUserPrefsSnapshot = {
  scopeKey?: string | null;
  layoutPreference: LayoutPreference;
  colorModePreference: ColorModePreference;
  themeId: string | null;
  hiddenThemeIds: string[];
};

function syncScopedAppearanceBrowserStorage(
  scope: string,
  prefs: PersistedUserPrefsSnapshot,
): void {
  writePrefCookie(BI_PREF_SCOPE_COOKIE, scope);
  writePrefCookie(
    BI_LAYOUT_PREF_COOKIE,
    prefs.layoutPreference === "system" ? null : prefs.layoutPreference,
  );
  writePrefCookie(
    BI_COLOR_MODE_COOKIE,
    prefs.colorModePreference === "system" ? null : prefs.colorModePreference,
  );
  writePrefCookie(BI_THEME_PREF_COOKIE, prefs.themeId);
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(BI_PREF_SCOPE_STORAGE_KEY, scope);
    if (prefs.themeId) {
      window.localStorage.setItem(THEME_STORAGE_KEY, prefs.themeId);
    } else {
      window.localStorage.removeItem(THEME_STORAGE_KEY);
    }
    if (prefs.colorModePreference === "system") {
      window.localStorage.removeItem(BI_COLOR_MODE_COOKIE);
    } else {
      window.localStorage.setItem(BI_COLOR_MODE_COOKIE, prefs.colorModePreference);
    }
    if (prefs.hiddenThemeIds.length > 0) {
      window.localStorage.setItem(
        BI_HIDDEN_THEMES_STORAGE_KEY,
        JSON.stringify(prefs.hiddenThemeIds),
      );
    } else {
      window.localStorage.removeItem(BI_HIDDEN_THEMES_STORAGE_KEY);
    }
  } catch {
    // storage unavailable -> session state still active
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
  initialHiddenThemeIds,
  accountScopeKey,
}: {
  children: ReactNode;
  initialPolicy?: Partial<ThemePolicy> | null;
  isBiHost?: boolean;
  customThemes?: readonly CustomThemeDef[];
  activeLayoutId?: ThemeLayoutId;
  initialLayoutPreference?: LayoutPreference;
  initialColorModePreference?: ColorModePreference;
  initialThemeId?: string | null;
  initialHiddenThemeIds?: readonly string[];
  accountScopeKey?: string | null;
}) {
  const mounted = useMounted();
  const pathname = getOptionalPathname();
  const isPortal = isPortalPathname(pathname);
  const enforceOrgPolicy = Boolean(isBiHost && !isPortal);
  const hasScopeGate = accountScopeKey !== undefined;
  const activeAccountScope =
    typeof accountScopeKey === "string" && accountScopeKey.trim().length > 0
      ? accountScopeKey.trim()
      : null;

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

  const [prevScopeKey, setPrevScopeKey] = useState<string | null | undefined>(
    accountScopeKey,
  );
  const [layoutPrefOverride, setLayoutPrefOverride] =
    useState<LayoutPreference | null>(null);
  const [colorModeOverride, setColorModeOverride] =
    useState<ColorModePreference | null>(null);
  const [themeIdOverride, setThemeIdOverride] = useState<
    string | null | undefined
  >(undefined);
  const [rawHiddenOverride, setRawHiddenOverride] = useState<unknown>(undefined);

  const scopeChanged = prevScopeKey !== accountScopeKey;
  if (scopeChanged) {
    setPrevScopeKey(accountScopeKey);
    setLayoutPrefOverride(null);
    setColorModeOverride(null);
    setThemeIdOverride(undefined);
    setRawHiddenOverride(undefined);
  }

  const activeLayoutOverride = scopeChanged ? null : layoutPrefOverride;
  const activeColorModeOverride = scopeChanged ? null : colorModeOverride;
  const activeThemeIdOverride = scopeChanged ? undefined : themeIdOverride;
  const activeRawHiddenOverride = scopeChanged ? undefined : rawHiddenOverride;

  const canReadFallbackBrowserCache = !hasScopeGate
    ? mounted
    : activeAccountScope !== null &&
      mounted &&
      readCookieValue(BI_PREF_SCOPE_COOKIE) === activeAccountScope;

  const layoutPreference: LayoutPreference =
    activeLayoutOverride ??
    (initialLayoutPreference !== undefined
      ? parseLayoutPrefCookie(initialLayoutPreference)
      : canReadFallbackBrowserCache
        ? parseLayoutPrefCookie(readCookieValue(BI_LAYOUT_PREF_COOKIE))
        : "system");

  const colorModePreference: ColorModePreference =
    activeColorModeOverride ??
    (initialColorModePreference !== undefined
      ? parseColorModePrefCookie(initialColorModePreference)
      : canReadFallbackBrowserCache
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

  const rawPersonalCandidate: string | null =
    activeThemeIdOverride === RESET_THEME_SENTINEL
      ? null
      : activeThemeIdOverride !== undefined
        ? activeThemeIdOverride
        : initialThemeId !== undefined
          ? initialThemeId
          : canReadFallbackBrowserCache
            ? (readCookieValue(BI_THEME_PREF_COOKIE) ?? readRawStoredThemeId())
            : null;

  const resolvedThemeId = resolveEffectiveThemeId(rawPersonalCandidate, policy, {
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
        activeRawHiddenOverride !== undefined
          ? activeRawHiddenOverride
          : initialHiddenThemeIds !== undefined
            ? initialHiddenThemeIds
            : canReadFallbackBrowserCache
              ? readRawStoredHiddenThemeIds()
              : [],
        enabledIds,
        themeId,
      ),
    [
      activeRawHiddenOverride,
      initialHiddenThemeIds,
      canReadFallbackBrowserCache,
      enabledIds,
      themeId,
    ],
  );
  const visibleThemes = useMemo(() => {
    if (hiddenThemeIds.length === 0) return enabledThemes;
    const hiddenSet = new Set(hiddenThemeIds);
    return enabledThemes.filter((t) => !hiddenSet.has(t.id));
  }, [enabledThemes, hiddenThemeIds]);

  const personalThemeId =
    rawPersonalCandidate !== null &&
    isThemeIdValidInList(rawPersonalCandidate, allThemes)
      ? rawPersonalCandidate
      : null;

  const latestPrefsRef = useRef<PersistedUserPrefsSnapshot>({
    scopeKey: accountScopeKey,
    layoutPreference,
    colorModePreference,
    themeId: personalThemeId,
    hiddenThemeIds,
  });

  useEffect(() => {
    latestPrefsRef.current = {
      scopeKey: accountScopeKey,
      layoutPreference,
      colorModePreference,
      themeId: personalThemeId,
      hiddenThemeIds,
    };
  }, [
    accountScopeKey,
    layoutPreference,
    colorModePreference,
    personalThemeId,
    hiddenThemeIds,
  ]);

  const readBasePrefsSnapshot = useCallback(
    (): PersistedUserPrefsSnapshot =>
      latestPrefsRef.current.scopeKey === accountScopeKey
        ? latestPrefsRef.current
        : {
            scopeKey: accountScopeKey,
            layoutPreference,
            colorModePreference,
            themeId: personalThemeId,
            hiddenThemeIds,
          },
    [
      accountScopeKey,
      colorModePreference,
      hiddenThemeIds,
      layoutPreference,
      personalThemeId,
    ],
  );

  const saveAbortRef = useRef<AbortController | null>(null);
  const saveSeqRef = useRef(0);
  const lastSyncedScopeRef = useRef<string | null | undefined>(undefined);

  const persistPreferencesToServer = useCallback(
    (scope: string, prefs: PersistedUserPrefsSnapshot) => {
      saveAbortRef.current?.abort();
      const controller =
        typeof AbortController === "function" ? new AbortController() : null;
      saveAbortRef.current = controller;
      const seq = ++saveSeqRef.current;
      if (typeof fetch !== "function") return;
      void fetch("/api/appearance/preferences", {
        method: "PUT",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          layout_preference: prefs.layoutPreference,
          color_mode_preference: prefs.colorModePreference,
          theme_id: prefs.themeId,
          hidden_theme_ids: prefs.hiddenThemeIds,
        }),
        ...(controller ? { signal: controller.signal } : {}),
      })
        .then(() => {
          if (saveSeqRef.current === seq && saveAbortRef.current === controller) {
            saveAbortRef.current = null;
          }
        })
        .catch(() => {
          // Local UI and scoped browser cache are already updated; fail-safe on transient network/abort
          void scope;
        });
    },
    [],
  );

  useEffect(() => {
    if (!mounted || !hasScopeGate) return;
    if (
      lastSyncedScopeRef.current !== undefined &&
      lastSyncedScopeRef.current !== activeAccountScope
    ) {
      saveAbortRef.current?.abort();
      saveAbortRef.current = null;
    }
    lastSyncedScopeRef.current = activeAccountScope;

    if (activeAccountScope === null) {
      clearPersonalAppearanceBrowserStorage();
      return;
    }

    const ckScope = readCookieValue(BI_PREF_SCOPE_COOKIE);
    let lsScope: string | null = null;
    if (typeof window !== "undefined") {
      try {
        lsScope = window.localStorage.getItem(BI_PREF_SCOPE_STORAGE_KEY);
      } catch {
        lsScope = null;
      }
    }
    if (ckScope !== activeAccountScope || (lsScope && lsScope !== activeAccountScope)) {
      clearPersonalAppearanceBrowserStorage();
    }
    syncScopedAppearanceBrowserStorage(activeAccountScope, {
      scopeKey: accountScopeKey,
      layoutPreference,
      colorModePreference,
      themeId: personalThemeId,
      hiddenThemeIds,
    });
  }, [
    mounted,
    hasScopeGate,
    activeAccountScope,
    accountScopeKey,
    layoutPreference,
    colorModePreference,
    personalThemeId,
    hiddenThemeIds,
  ]);

  useEffect(() => {
    return () => {
      saveAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onStorage = (event: StorageEvent) => {
      if (hasScopeGate) {
        if (activeAccountScope === null) return;
        let storedScope: string | null = null;
        try {
          storedScope = window.localStorage.getItem(BI_PREF_SCOPE_STORAGE_KEY);
        } catch {
          storedScope = null;
        }
        if (storedScope !== activeAccountScope) return;
      }
      if (event.key === null || event.key === THEME_STORAGE_KEY) {
        setThemeIdOverride(event.newValue ?? RESET_THEME_SENTINEL);
      }
      if (event.key === null || event.key === BI_COLOR_MODE_COOKIE) {
        setColorModeOverride(parseColorModePrefCookie(event.newValue));
      }
      if (event.key === null || event.key === BI_HIDDEN_THEMES_STORAGE_KEY) {
        setRawHiddenOverride(
          event.key === null || event.newValue === null
            ? []
            : readRawStoredHiddenThemeIds(),
        );
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [hasScopeGate, activeAccountScope]);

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
      const basePrefs = readBasePrefsSnapshot();
      const nextHidden = normalizeHiddenThemeIds(
        basePrefs.hiddenThemeIds,
        enabledIds,
        theme.id,
      );
      const nextPrefs: PersistedUserPrefsSnapshot = {
        ...basePrefs,
        scopeKey: accountScopeKey,
        themeId: theme.id,
        hiddenThemeIds: nextHidden,
      };
      latestPrefsRef.current = nextPrefs;
      setThemeIdOverride(theme.id);
      if (nextHidden.length !== hiddenThemeIds.length) {
        setRawHiddenOverride(nextHidden);
      }
      if (activeAccountScope !== null) {
        syncScopedAppearanceBrowserStorage(activeAccountScope, nextPrefs);
        persistPreferencesToServer(activeAccountScope, nextPrefs);
      } else if (!hasScopeGate) {
        writePrefCookie(BI_THEME_PREF_COOKIE, theme.id);
        try {
          window.localStorage.setItem(THEME_STORAGE_KEY, theme.id);
        } catch {
          /* storage không khả dụng -> vẫn áp dụng trong session */
        }
      }
    },
    [
      accountScopeKey,
      activeAccountScope,
      allThemes,
      effectiveLayoutId,
      enabledIds,
      enforceOrgPolicy,
      hasScopeGate,
      hiddenThemeIds.length,
      persistPreferencesToServer,
      policy,
      readBasePrefsSnapshot,
    ],
  );

  const setLayoutPreference = useCallback(
    (pref: LayoutPreference) => {
      if (enforceOrgPolicy && !policy.allowUserLayoutOverride) {
        return;
      }
      const next = parseLayoutPrefCookie(pref);
      const nextPrefs: PersistedUserPrefsSnapshot = {
        ...readBasePrefsSnapshot(),
        scopeKey: accountScopeKey,
        layoutPreference: next,
      };
      latestPrefsRef.current = nextPrefs;
      setLayoutPrefOverride(next);
      if (activeAccountScope !== null) {
        syncScopedAppearanceBrowserStorage(activeAccountScope, nextPrefs);
        persistPreferencesToServer(activeAccountScope, nextPrefs);
      } else if (!hasScopeGate) {
        writePrefCookie(BI_LAYOUT_PREF_COOKIE, next === "system" ? null : next);
      }
    },
    [
      accountScopeKey,
      activeAccountScope,
      enforceOrgPolicy,
      hasScopeGate,
      persistPreferencesToServer,
      policy.allowUserLayoutOverride,
      readBasePrefsSnapshot,
    ],
  );

  const setColorModePreference = useCallback(
    (pref: ColorModePreference) => {
      const next = parseColorModePrefCookie(pref);
      const nextPrefs: PersistedUserPrefsSnapshot = {
        ...readBasePrefsSnapshot(),
        scopeKey: accountScopeKey,
        colorModePreference: next,
      };
      latestPrefsRef.current = nextPrefs;
      setColorModeOverride(next);
      if (activeAccountScope !== null) {
        syncScopedAppearanceBrowserStorage(activeAccountScope, nextPrefs);
        persistPreferencesToServer(activeAccountScope, nextPrefs);
      } else if (!hasScopeGate) {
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
      }
    },
    [
      accountScopeKey,
      activeAccountScope,
      hasScopeGate,
      persistPreferencesToServer,
      readBasePrefsSnapshot,
    ],
  );

  const toggleThemeVisibility = useCallback(
    (id: string) => {
      const basePrefs = readBasePrefsSnapshot();
      const next = toggleHiddenThemeId(
        basePrefs.hiddenThemeIds,
        id,
        enabledIds,
        themeId,
      );
      const nextPrefs: PersistedUserPrefsSnapshot = {
        ...basePrefs,
        scopeKey: accountScopeKey,
        hiddenThemeIds: next,
      };
      latestPrefsRef.current = nextPrefs;
      setRawHiddenOverride(next);
      if (activeAccountScope !== null) {
        syncScopedAppearanceBrowserStorage(activeAccountScope, nextPrefs);
        persistPreferencesToServer(activeAccountScope, nextPrefs);
      } else if (!hasScopeGate) {
        try {
          if (next.length === 0) {
            window.localStorage.removeItem(BI_HIDDEN_THEMES_STORAGE_KEY);
          } else {
            window.localStorage.setItem(
              BI_HIDDEN_THEMES_STORAGE_KEY,
              JSON.stringify(next),
            );
          }
        } catch {
          // storage không khả dụng
        }
      }
    },
    [
      accountScopeKey,
      activeAccountScope,
      enabledIds,
      hasScopeGate,
      persistPreferencesToServer,
      readBasePrefsSnapshot,
      themeId,
    ],
  );

  const resetPersonalPreferences = useCallback(() => {
    const nextPrefs: PersistedUserPrefsSnapshot = {
      scopeKey: accountScopeKey,
      layoutPreference: "system",
      colorModePreference: "system",
      themeId: null,
      hiddenThemeIds: [],
    };
    latestPrefsRef.current = nextPrefs;
    setThemeIdOverride(RESET_THEME_SENTINEL);
    setLayoutPrefOverride("system");
    setColorModeOverride("system");
    setRawHiddenOverride([]);
    if (activeAccountScope !== null) {
      syncScopedAppearanceBrowserStorage(activeAccountScope, nextPrefs);
      persistPreferencesToServer(activeAccountScope, nextPrefs);
    } else if (!hasScopeGate) {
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
    } else {
      clearPersonalAppearanceBrowserStorage();
    }
  }, [accountScopeKey, activeAccountScope, hasScopeGate, persistPreferencesToServer]);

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
