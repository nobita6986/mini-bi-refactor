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
  DEFAULT_THEME_ID,
  THEMES,
  THEME_STORAGE_KEY,
  dedupeCustomThemes,
  getThemeFromList,
  isPortalPathname,
  isThemeCompatibleWithLayout,
  isThemeIdValidInList,
  normalizeThemePolicy,
  resolveColor,
  resolveEffectiveThemeId,
  sanitizeSkinBackgroundUrl,
  tokensToCssVars,
  type ColorMode,
  type ColorSlot,
  type CustomThemeDef,
  type ThemeDef,
  type ThemeLayoutId,
  type ThemePolicy,
} from "./theme-registry";
import { useMounted } from "./use-mounted";

interface ThemeContextValue {
  themeId: string;
  theme: ThemeDef;
  mode: ColorMode;
  tokens: ThemeDef["light"];
  setTheme: (id: string) => void;
  resolveColor: (slot: ColorSlot) => string;
  policy: ThemePolicy;
  enabledThemes: readonly ThemeDef[];
  allowUserThemeOverride: boolean;
  canUserSelectTheme: boolean;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);
const DARK_MODE_QUERY = "(prefers-color-scheme: dark)";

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

export function ThemeProvider({
  children,
  initialPolicy,
  isBiHost = false,
  customThemes,
  activeLayoutId,
}: {
  children: ReactNode;
  initialPolicy?: Partial<ThemePolicy> | null;
  isBiHost?: boolean;
  customThemes?: readonly CustomThemeDef[];
  activeLayoutId?: ThemeLayoutId;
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

  const policy = useMemo(
    () => normalizeThemePolicy(initialPolicy, allThemes),
    [initialPolicy, allThemes],
  );
  const appearancePreview = useOptionalBiAppearancePreview();
  const previewCustomTheme =
    !isPortal && appearancePreview?.isPreviewActive
      ? (appearancePreview.preview?.customTheme ?? null)
      : null;
  const effectiveLayoutId =
    (!isPortal && appearancePreview?.isPreviewActive
      ? appearancePreview.preview?.layoutId
      : undefined) ?? activeLayoutId;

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

  const [selectedThemeId, setThemeId] = useState<string | null>(null);
  const baseRawId = selectedThemeId ?? (mounted ? readRawStoredThemeId() : null);
  const resolvedThemeId = mounted
    ? resolveEffectiveThemeId(baseRawId, policy, {
        enforceOrgPolicy,
        customThemes: dedupedCustomThemes,
        activeLayoutId: effectiveLayoutId,
      })
    : enforceOrgPolicy
      ? resolveEffectiveThemeId(null, policy, {
          enforceOrgPolicy: true,
          customThemes: dedupedCustomThemes,
          activeLayoutId: effectiveLayoutId,
        })
      : DEFAULT_THEME_ID;
  const themeId = previewThemeId ?? resolvedThemeId;

  const mode = useSyncExternalStore<ColorMode>(subscribeToMode, currentMode, () => "light");

  const applyThemeToDom = useCallback(
    (id: string, mode: ColorMode) => {
      const theme = getThemeFromList(id, themeLookupPool);
      const el = document.documentElement;
      el.setAttribute("data-theme", theme.id);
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
    if (mounted) applyThemeToDom(themeId, mode);
  }, [mounted, themeId, mode, applyThemeToDom]);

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
      try {
        window.localStorage.setItem(THEME_STORAGE_KEY, theme.id);
      } catch {
        /* storage không khả dụng -> vẫn áp dụng trong session */
      }
    },
    [allThemes, effectiveLayoutId, enforceOrgPolicy, policy],
  );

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
  const canUserSelectTheme = !enforceOrgPolicy || policy.allowUserThemeOverride;

  const value = useMemo<ThemeContextValue>(() => {
    const theme = getThemeFromList(themeId, themeLookupPool);
    return {
      themeId,
      theme,
      mode,
      tokens: mode === "dark" ? theme.dark : theme.light,
      setTheme,
      resolveColor: (slot: ColorSlot) => resolveColor(slot, theme, mode),
      policy,
      enabledThemes,
      allowUserThemeOverride: policy.allowUserThemeOverride,
      canUserSelectTheme,
    };
  }, [themeId, themeLookupPool, mode, setTheme, policy, enabledThemes, canUserSelectTheme]);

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
