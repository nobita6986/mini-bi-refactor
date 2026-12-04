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
  getTheme,
  isPortalPathname,
  isValidThemeId,
  normalizeThemePolicy,
  resolveColor,
  resolveEffectiveThemeId,
  tokensToCssVars,
  type ColorMode,
  type ColorSlot,
  type ThemeDef,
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

function applyThemeToDom(themeId: string, mode: ColorMode) {
  const theme = getTheme(themeId);
  const el = document.documentElement;
  el.setAttribute("data-theme", theme.id);
  el.style.colorScheme = mode;
  const vars = tokensToCssVars(theme, mode);
  for (const name of Object.keys(vars)) el.style.setProperty(name, vars[name]);
}

export function ThemeProvider({
  children,
  initialPolicy,
  isBiHost = false,
}: {
  children: ReactNode;
  initialPolicy?: Partial<ThemePolicy> | null;
  isBiHost?: boolean;
}) {
  const mounted = useMounted();
  const pathname = getOptionalPathname();
  const isPortal = isPortalPathname(pathname);
  const enforceOrgPolicy = Boolean(isBiHost && !isPortal);

  const policy = useMemo(
    () => normalizeThemePolicy(initialPolicy),
    [initialPolicy],
  );
  const appearancePreview = useOptionalBiAppearancePreview();
  const previewThemeId =
    !isPortal &&
    appearancePreview?.isPreviewActive &&
    isValidThemeId(appearancePreview.preview?.themeId)
      ? appearancePreview.preview.themeId
      : null;

  const [selectedThemeId, setThemeId] = useState<string | null>(null);
  const baseRawId = selectedThemeId ?? (mounted ? readRawStoredThemeId() : null);
  const resolvedThemeId = mounted
    ? resolveEffectiveThemeId(baseRawId, policy, { enforceOrgPolicy })
    : enforceOrgPolicy
      ? resolveEffectiveThemeId(null, policy, { enforceOrgPolicy: true })
      : DEFAULT_THEME_ID;
  const themeId = previewThemeId ?? resolvedThemeId;

  const mode = useSyncExternalStore<ColorMode>(subscribeToMode, currentMode, () => "light");

  useEffect(() => {
    if (mounted) applyThemeToDom(themeId, mode);
  }, [mounted, themeId, mode]);

  const setTheme = useCallback(
    (id: string) => {
      if (
        enforceOrgPolicy &&
        (!policy.allowUserThemeOverride || !policy.enabledThemeIds.includes(id))
      ) {
        return;
      }
      const theme = getTheme(id);
      setThemeId(theme.id);
      try {
        window.localStorage.setItem(THEME_STORAGE_KEY, theme.id);
      } catch {
        /* storage không khả dụng -> vẫn áp dụng trong session */
      }
    },
    [enforceOrgPolicy, policy],
  );

  const enabledThemes = useMemo(
    () =>
      enforceOrgPolicy
        ? THEMES.filter((t) => policy.enabledThemeIds.includes(t.id))
        : THEMES,
    [enforceOrgPolicy, policy],
  );
  const canUserSelectTheme = !enforceOrgPolicy || policy.allowUserThemeOverride;

  const value = useMemo<ThemeContextValue>(() => {
    const theme = getTheme(themeId);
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
  }, [themeId, mode, setTheme, policy, enabledThemes, canUserSelectTheme]);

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
