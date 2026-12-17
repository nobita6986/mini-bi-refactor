/**
 * P1-T1-W04-R6 — Global color theme registry (single source of truth).
 *
 * - 5 theme, mỗi theme có bộ token light + dark (dark được derive từ light).
 * - Semantic status colors cố định (emerald/amber/rose/sky/slate) độc lập theme.
 * - Thuần (không import React/value module khác) để Node test chạy được.
 * - Không chứa secret/PII.
 */

export type ColorMode = "light" | "dark";

export interface ThemeTokens {
  bg: string;
  fg: string;
  surface: string;
  muted: string;
  border: string;
  primary: string;
  secondary: string;
  accent: string;
  ring: string;
  tooltip: string;
  onPrimary: string;
  chart: string[];
}

export type ThemeLayoutId = "topnav" | "sidebar";

export interface ThemeDef {
  id: string;
  name: string;
  light: ThemeTokens;
  dark: ThemeTokens;
}

export type CustomThemeDef = ThemeDef & {
  supportedLayouts?: readonly ThemeLayoutId[];
  isCustom?: true;
  backgroundUrl?: string | null;
};

const SKIN_BACKGROUND_URL_PATTERN =
  /^\/api\/(?:branding\/assets|admin\/settings\/appearance\/assets)\/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}(?:\?v=[0-9a-f]{16})?$/i;

export function sanitizeSkinBackgroundUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return SKIN_BACKGROUND_URL_PATTERN.test(trimmed) ? trimmed : null;
}

// ---------------------------------------------------------------------------
// Color math (hex <-> HSL) — dùng để derive dark tokens từ light seeds.
// ---------------------------------------------------------------------------

function hexToRgb(hex: string): [number, number, number] {
  let h = hex.replace("#", "");
  if (h.length === 3) h = h.split("").map((c) => c + c).join("");
  const n = parseInt(h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255, gn = g / 255, bn = b / 255;
  const max = Math.max(rn, gn, bn), min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h: number;
  if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
  else if (max === gn) h = (bn - rn) / d + 2;
  else h = (rn - gn) / d + 4;
  return [h / 6, s, l];
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  if (s === 0) {
    const v = Math.round(l * 255);
    return [v, v, v];
  }
  const hue2rgb = (p: number, q: number, t: number): number => {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [
    Math.round(hue2rgb(p, q, h + 1 / 3) * 255),
    Math.round(hue2rgb(p, q, h) * 255),
    Math.round(hue2rgb(p, q, h - 1 / 3) * 255),
  ];
}

function rgbToHex(r: number, g: number, b: number): string {
  const to = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
  return "#" + to(r) + to(g) + to(b);
}

/** Tăng lightness về phía trắng (amount 0..1). */
export function lighten(hex: string, amount: number): string {
  const [r, g, b] = hexToRgb(hex);
  const [h, s, l] = rgbToHsl(r, g, b);
  const nl = Math.min(1, l + (1 - l) * amount);
  const [nr, ng, nb] = hslToRgb(h, s, nl);
  return rgbToHex(nr, ng, nb);
}

/** Giảm lightness về phía đen (amount 0..1). */
export function darken(hex: string, amount: number): string {
  const [r, g, b] = hexToRgb(hex);
  const [h, s, l] = rgbToHsl(r, g, b);
  const nl = Math.max(0, l * (1 - amount));
  const [nr, ng, nb] = hslToRgb(h, s, nl);
  return rgbToHex(nr, ng, nb);
}

// ---------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------

const LIGHT_NEUTRALS: Omit<ThemeTokens, "bg" | "primary" | "secondary" | "accent" | "chart"> = {
  fg: "#0f172a",
  surface: "#ffffff",
  muted: "#475569",
  border: "#e2e8f0",
  ring: "#c2410c", // placeholder — ghi đè bằng primary bên dưới
  tooltip: "#ffffff",
  onPrimary: "#ffffff",
};

const DARK_NEUTRALS: Omit<ThemeTokens, "primary" | "secondary" | "accent" | "chart"> = {
  bg: "#0b1220",
  fg: "#e2e8f0",
  surface: "#0f172a",
  muted: "#94a3b8",
  border: "#1e293b",
  ring: "#818cf8", // placeholder — ghi đè bằng primary dark bên dưới
  tooltip: "#1e293b",
  onPrimary: "#0f172a",
};

function deriveDark(light: ThemeTokens): ThemeTokens {
  return {
    ...DARK_NEUTRALS,
    primary: lighten(light.primary, 0.5),
    secondary: lighten(light.secondary, 0.5),
    accent: lighten(light.accent, 0.45),
    ring: lighten(light.primary, 0.5),
    chart: light.chart.map((c) => lighten(c, 0.45)),
  };
}

function defineTheme(
  id: string,
  name: string,
  bg: string,
  primary: string,
  secondary: string,
  accent: string,
  chart: string[]
): ThemeDef {
  const light: ThemeTokens = { ...LIGHT_NEUTRALS, bg, primary, secondary, accent, ring: primary, chart };
  return { id, name, light, dark: deriveDark(light) };
}

export const THEMES: ThemeDef[] = [
  defineTheme("hr-partner", "HR Partner", "#FFF5EC", "#C2410C", "#7C2D12", "#EA580C", [
    "#C2410C", "#EA580C", "#D97706", "#9A3412", "#059669", "#0369A1", "#7C3AED", "#475569",
  ]),
  defineTheme("royal-navy", "Royal Navy", "#EEF2FB", "#0738CD", "#042280", "#FF0065", [
    "#3745A5", "#0738CD", "#EA580C", "#E11D48", "#059669", "#7C3AED", "#CA8A04", "#475569",
  ]),
  defineTheme("ocean-trust", "Ocean Trust", "#EFF8FF", "#075985", "#0E7490", "#0F766E", [
    "#0369A1", "#0891B2", "#0F766E", "#2563EB", "#65A30D", "#9333EA", "#D97706", "#475569",
  ]),
  defineTheme("emerald-growth", "Emerald Growth", "#EFFAF5", "#047857", "#0F766E", "#1D4ED8", [
    "#059669", "#0D9488", "#2563EB", "#65A30D", "#7C3AED", "#CA8A04", "#DC2626", "#475569",
  ]),
  defineTheme("violet-future", "Violet Future", "#F5F2FF", "#6D28D9", "#4F46E5", "#BE185D", [
    "#7C3AED", "#4F46E5", "#C026D3", "#DB2777", "#0891B2", "#059669", "#D97706", "#475569",
  ]),
  defineTheme("executive-gold", "Executive Gold", "#F1F5F9", "#0F172A", "#334155", "#B45309", [
    "#1E3A8A", "#0F766E", "#B45309", "#7C3AED", "#BE123C", "#0369A1", "#4D7C0F", "#64748B",
  ]),
];

export const DEFAULT_THEME_ID = "hr-partner";
export const DEFAULT_LAYOUT_ID: ThemeLayoutId = "topnav";
export const THEME_STORAGE_KEY = "mini-bi-theme";

export const BI_LAYOUT_PREF_COOKIE = "bi_pref_layout";
export const BI_COLOR_MODE_COOKIE = "bi_pref_color_mode";
export const BI_THEME_PREF_COOKIE = "bi_pref_theme";
export const BI_PREF_SCOPE_COOKIE = "bi_pref_scope";
export const BI_PREF_SCOPE_STORAGE_KEY = "bi_pref_scope";
export const BI_HIDDEN_THEMES_STORAGE_KEY = "bi_pref_hidden_themes";

export function clearPersonalAppearanceBrowserStorage(): void {
  if (typeof document !== "undefined") {
    let secure = "";
    try {
      if (typeof window !== "undefined" && window.location?.protocol === "https:") {
        secure = "; Secure";
      }
    } catch {
      // ignore location error
    }
    for (const name of [
      BI_PREF_SCOPE_COOKIE,
      BI_LAYOUT_PREF_COOKIE,
      BI_COLOR_MODE_COOKIE,
      BI_THEME_PREF_COOKIE,
    ]) {
      try {
        document.cookie = `${name}=; Path=/; Max-Age=0; SameSite=Lax${secure}`;
      } catch {
        // cookie unavailable
      }
    }
  }
  if (typeof window !== "undefined") {
    for (const storageKey of [
      BI_PREF_SCOPE_STORAGE_KEY,
      THEME_STORAGE_KEY,
      BI_COLOR_MODE_COOKIE,
      BI_HIDDEN_THEMES_STORAGE_KEY,
    ]) {
      try {
        window.localStorage.removeItem(storageKey);
      } catch {
        // storage unavailable
      }
    }
  }
}

export type LayoutPreference = "system" | ThemeLayoutId;
export type ColorModePreference = "system" | ColorMode;

export type ThemePolicy = {
  layoutId: ThemeLayoutId;
  defaultThemeId: string;
  enabledThemeIds: readonly string[];
  allowUserThemeOverride: boolean;
  allowUserLayoutOverride: boolean;
};

export const DEFAULT_THEME_POLICY: ThemePolicy = {
  layoutId: DEFAULT_LAYOUT_ID,
  defaultThemeId: DEFAULT_THEME_ID,
  enabledThemeIds: THEMES.map((t) => t.id),
  allowUserThemeOverride: true,
  allowUserLayoutOverride: true,
};

const PORTAL_PATH_PREFIXES = [
  "/portal",
  "/viec-lam",
  "/gioi-thieu",
  "/lien-he",
  "/worker",
  "/partner",
] as const;

export function isBiAuthPublicPathname(
  pathname: string | null | undefined,
): boolean {
  if (typeof pathname !== "string" || !pathname) return false;
  const clean =
    pathname.split("?")[0].split("#")[0].replace(/\/+$/, "") || "/";
  return clean === "/login" || clean === "/activate";
}

export function isThemeIdValidInList(
  id: string | null | undefined,
  themes: readonly ThemeDef[],
): id is string {
  return typeof id === "string" && themes.some((t) => t.id === id);
}

export function getThemeFromList(
  id: string | null | undefined,
  themes: readonly ThemeDef[],
): ThemeDef {
  return (
    themes.find((t) => t.id === id) ??
    themes.find((t) => t.id === DEFAULT_THEME_ID) ??
    themes[0] ??
    THEMES[0]
  );
}

export function isValidThemeId(id: string | null | undefined): id is string {
  return isThemeIdValidInList(id, THEMES);
}

export function dedupeCustomThemes(
  customThemes?: readonly CustomThemeDef[] | null,
): CustomThemeDef[] {
  if (!Array.isArray(customThemes) || customThemes.length === 0) return [];
  const seen = new Set<string>(THEMES.map((t) => t.id));
  const result: CustomThemeDef[] = [];
  for (const item of customThemes) {
    if (!item || typeof item.id !== "string" || !item.id || seen.has(item.id)) {
      continue;
    }
    seen.add(item.id);
    const rawLayouts: readonly unknown[] | undefined = Array.isArray(item.supportedLayouts)
      ? item.supportedLayouts
      : undefined;
    const supportedLayouts: ThemeLayoutId[] | undefined = rawLayouts
      ? Array.from(
          new Set<ThemeLayoutId>(
            rawLayouts.filter(
              (l): l is ThemeLayoutId => l === "topnav" || l === "sidebar",
            ),
          ),
        )
      : undefined;
    const backgroundUrl = sanitizeSkinBackgroundUrl(item.backgroundUrl);
    result.push({
      id: item.id,
      name: typeof item.name === "string" && item.name.trim() ? item.name.trim() : item.id,
      light: item.light,
      dark: item.dark,
      isCustom: true,
      ...(supportedLayouts && supportedLayouts.length > 0 ? { supportedLayouts } : {}),
      ...(backgroundUrl ? { backgroundUrl } : {}),
    });
  }
  return result;
}

export function isThemeCompatibleWithLayout(
  theme: ThemeDef | CustomThemeDef | undefined,
  activeLayoutId?: ThemeLayoutId | null,
): boolean {
  if (!theme) return false;
  if (!activeLayoutId) return true;
  const supported = (theme as CustomThemeDef).supportedLayouts;
  if (!supported || supported.length === 0) return true;
  return supported.includes(activeLayoutId);
}

/** Chuẩn hóa policy cấu hình theme từ tổ chức — an toàn trước dữ liệu thiếu/sai. */
export function normalizeThemePolicy(
  input?: Partial<ThemePolicy> | null,
  availableThemes: readonly ThemeDef[] = THEMES,
): ThemePolicy {
  const defaultThemeId = isThemeIdValidInList(input?.defaultThemeId, availableThemes)
    ? input.defaultThemeId
    : DEFAULT_THEME_ID;

  const rawEnabled = input?.enabledThemeIds;
  const hasEnabledArray = Array.isArray(rawEnabled);
  const filteredEnabled = hasEnabledArray
    ? Array.from(
        new Set(
          rawEnabled.filter((id): id is string =>
            isThemeIdValidInList(id, availableThemes),
          ),
        ),
      )
    : [];

  const enabledThemeIds =
    filteredEnabled.length > 0
      ? filteredEnabled
      : hasEnabledArray
        ? [defaultThemeId]
        : [...DEFAULT_THEME_POLICY.enabledThemeIds];

  const layoutId: ThemeLayoutId =
    input?.layoutId === "topnav" || input?.layoutId === "sidebar"
      ? input.layoutId
      : DEFAULT_THEME_POLICY.layoutId;

  const allowUserThemeOverride =
    typeof input?.allowUserThemeOverride === "boolean"
      ? input.allowUserThemeOverride
      : DEFAULT_THEME_POLICY.allowUserThemeOverride;

  const allowUserLayoutOverride =
    typeof input?.allowUserLayoutOverride === "boolean"
      ? input.allowUserLayoutOverride
      : DEFAULT_THEME_POLICY.allowUserLayoutOverride;

  return {
    layoutId,
    defaultThemeId,
    enabledThemeIds,
    allowUserThemeOverride,
    allowUserLayoutOverride,
  };
}

export function parseLayoutPrefCookie(
  raw: string | null | undefined,
): LayoutPreference {
  const value = typeof raw === "string" ? raw.trim() : "";
  return value === "topnav" || value === "sidebar" ? value : "system";
}

export function parseColorModePrefCookie(
  raw: string | null | undefined,
): ColorModePreference {
  const value = typeof raw === "string" ? raw.trim() : "";
  return value === "light" || value === "dark" ? value : "system";
}

export function resolveEffectiveLayoutId(
  pref: LayoutPreference,
  policy: Pick<ThemePolicy, "layoutId" | "allowUserLayoutOverride">,
  enforceOrgPolicy = true,
): ThemeLayoutId {
  // Portals always keep the default topnav shell and ignore BI layout prefs/policy.
  if (!enforceOrgPolicy) return DEFAULT_LAYOUT_ID;
  const base: ThemeLayoutId =
    policy?.layoutId === "topnav" || policy?.layoutId === "sidebar"
      ? policy.layoutId
      : DEFAULT_LAYOUT_ID;
  if (policy?.allowUserLayoutOverride === false) return base;
  return pref === "topnav" || pref === "sidebar" ? pref : base;
}

export function resolveEffectiveColorMode(
  pref: ColorModePreference,
  systemMode: ColorMode,
): ColorMode {
  return pref === "light" || pref === "dark" ? pref : systemMode;
}

export function normalizeHiddenThemeIds(
  raw: unknown,
  enabledIds: readonly string[],
  activeThemeId: string,
): string[] {
  const enabled = Array.from(
    new Set(enabledIds.filter((id): id is string => typeof id === "string" && id.length > 0)),
  );
  if (!Array.isArray(raw) || enabled.length === 0) return [];
  const enabledSet = new Set(enabled);
  const seen = new Set<string>();
  const hidden: string[] = [];
  for (const item of raw) {
    if (
      typeof item === "string" &&
      enabledSet.has(item) &&
      item !== activeThemeId &&
      !seen.has(item)
    ) {
      seen.add(item);
      hidden.push(item);
    }
  }
  if (hidden.length >= enabled.length) {
    const keepId = enabledSet.has(DEFAULT_THEME_ID) ? DEFAULT_THEME_ID : enabled[0];
    return hidden.filter((id) => id !== keepId);
  }
  return hidden;
}

export function toggleHiddenThemeId(
  currentHidden: readonly string[],
  targetId: string,
  enabledIds: readonly string[],
  activeThemeId: string,
): string[] {
  const normalized = normalizeHiddenThemeIds(currentHidden, enabledIds, activeThemeId);
  if (normalized.includes(targetId)) {
    return normalized.filter((id) => id !== targetId);
  }
  if (targetId === activeThemeId) return normalized;
  const enabled = Array.from(
    new Set(enabledIds.filter((id): id is string => typeof id === "string" && id.length > 0)),
  );
  if (!enabled.includes(targetId) || enabled.length - normalized.length <= 1) {
    return normalized;
  }
  return normalizeHiddenThemeIds([...normalized, targetId], enabled, activeThemeId);
}

/**
 * Trả true cho các tuyến thuộc Public Jobs / Worker Portal / Partner Portal
 * (khớp chính xác hoặc tiền tố `/.../`), để bỏ qua policy/preview nội bộ BI.
 */
export function isPortalPathname(pathname: string | null | undefined): boolean {
  if (typeof pathname !== "string") return false;
  const withoutQuery = pathname.split("?")[0]?.split("#")[0] ?? "";
  const trimmed = withoutQuery.trim();
  if (!trimmed) return false;
  const normalized = trimmed.replace(/\/+$/, "") || "/";
  return PORTAL_PATH_PREFIXES.some(
    (prefix) => normalized === prefix || normalized.startsWith(`${prefix}/`),
  );
}

/** Trả theme theo id; id sai/thiếu fallback về default. */
export function getTheme(id: string | null | undefined): ThemeDef {
  return getThemeFromList(id, THEMES);
}

/** Chuẩn hóa giá trị persist thô (localStorage) — sai/null => default. */
export function resolveThemeId(raw: string | null | undefined): string {
  return isValidThemeId(raw) ? (raw as string) : DEFAULT_THEME_ID;
}

/**
 * Quyết định theme hiệu lực theo policy tổ chức, layout BI hiện tại và lựa chọn cá nhân trong localStorage.
 * - `enforceOrgPolicy === false` (Public Jobs / Worker / Partner): chỉ xét hợp lệ localStorage trong 6 theme chuẩn -> fallback DEFAULT_THEME_ID.
 * - `enforceOrgPolicy !== false` (BI internal / BI Login): xét cả customThemes & tính tương thích với activeLayoutId:
 *   1. allowUserThemeOverride && rawLocalId hợp lệ + bật + tương thích layout
 *   2. policy.defaultThemeId được bật + tương thích layout
 *   3. Phần tử đầu tiên trong policy.enabledThemeIds tương thích layout
 *   4. DEFAULT_THEME_ID ("hr-partner")
 */
export function resolveEffectiveThemeId(
  rawLocalId: string | null | undefined,
  policy?: Partial<ThemePolicy> | null,
  options?: {
    enforceOrgPolicy?: boolean;
    customThemes?: readonly CustomThemeDef[];
    activeLayoutId?: ThemeLayoutId;
  },
): string {
  if (options?.enforceOrgPolicy === false) {
    return isValidThemeId(rawLocalId) ? rawLocalId : DEFAULT_THEME_ID;
  }
  const pool: readonly (ThemeDef | CustomThemeDef)[] = [
    ...THEMES,
    ...dedupeCustomThemes(options?.customThemes),
  ];
  const normalized = normalizeThemePolicy(policy, pool);
  const activeLayoutId = options?.activeLayoutId;
  const isThemeCompatible = (id: string): boolean => {
    const found = pool.find((item) => item.id === id);
    return isThemeCompatibleWithLayout(found, activeLayoutId);
  };

  if (
    normalized.allowUserThemeOverride &&
    isThemeIdValidInList(rawLocalId, pool) &&
    normalized.enabledThemeIds.includes(rawLocalId) &&
    isThemeCompatible(rawLocalId)
  ) {
    return rawLocalId;
  }
  if (
    normalized.enabledThemeIds.includes(normalized.defaultThemeId) &&
    isThemeCompatible(normalized.defaultThemeId)
  ) {
    return normalized.defaultThemeId;
  }
  for (const candidateId of normalized.enabledThemeIds) {
    if (isThemeCompatible(candidateId)) {
      return candidateId;
    }
  }
  return DEFAULT_THEME_ID;
}

// ---------------------------------------------------------------------------
// Semantic colors cố định (độc lập theme) — emerald/amber/rose/sky/slate.
// ---------------------------------------------------------------------------

export type SemanticKey = "success" | "warning" | "error" | "running" | "slate";

export const SEMANTIC_COLORS: Record<SemanticKey, Record<ColorMode, string>> = {
  success: { light: "#047857", dark: "#34d399" }, // emerald
  warning: { light: "#b45309", dark: "#fbbf24" }, // amber (unknown / partial)
  error: { light: "#be123c", dark: "#fb7185" }, // rose (invalid / failed)
  running: { light: "#0369a1", dark: "#38bdf8" }, // sky
  slate: { light: "#64748b", dark: "#94a3b8" }, // slate (no-run / "Khác")
};

// ---------------------------------------------------------------------------
// Color slot (chart category + semantic status) — do chart-data trả về.
// ---------------------------------------------------------------------------

export type ChartSlot = "chart-1" | "chart-2" | "chart-3" | "chart-4" | "chart-5" | "chart-6" | "chart-7" | "chart-8";
export type ColorSlot = ChartSlot | SemanticKey;

export const CHART_SLOT_COUNT = 8;

function isSemantic(slot: ColorSlot): slot is SemanticKey {
  return slot === "success" || slot === "warning" || slot === "error" || slot === "running" || slot === "slate";
}

/** Resolve slot -> hex theo theme + mode. */
export function resolveColor(slot: ColorSlot, theme: ThemeDef, mode: ColorMode): string {
  if (isSemantic(slot)) return SEMANTIC_COLORS[slot][mode];
  const n = Number(slot.slice("chart-".length));
  return (mode === "dark" ? theme.dark.chart : theme.light.chart)[n - 1];
}

/** Slot -> CSS var string (cho inline style của element không phải recharts). */
export function slotToCssVar(slot: ColorSlot): string {
  if (slot === "success") return "var(--semantic-success)";
  if (slot === "warning") return "var(--semantic-warning)";
  if (slot === "error") return "var(--semantic-error)";
  if (slot === "running") return "var(--semantic-running)";
  if (slot === "slate") return "var(--semantic-slate)";
  return "var(--" + slot + ")";
}

/** Slot chart -> index 0..7 (để resolve adjacency trong project donut). */
export function chartSlotIndex(slot: ColorSlot): number {
  return Number(slot.slice("chart-".length)) - 1;
}

export function isChartSlot(slot: ColorSlot): slot is ChartSlot {
  return !isSemantic(slot);
}

// ---------------------------------------------------------------------------
// CSS custom property bridge (theme -> các biến semantic dùng ở UI/chart).
// ---------------------------------------------------------------------------

export interface CssVars {
  [name: string]: string;
}

/** Token active (theme × mode) -> CSS custom properties (không gồm --semantic-*). */
export function themeTokensToCssVars(theme: ThemeDef, mode: ColorMode): CssVars {
  const t = mode === "dark" ? theme.dark : theme.light;
  const vars: CssVars = {
    "--background": t.bg,
    "--foreground": t.fg,
    "--surface": t.surface,
    "--muted": t.muted,
    "--border": t.border,
    "--primary": t.primary,
    "--secondary": t.secondary,
    "--accent": t.accent,
    "--ring": t.ring,
    "--tooltip": t.tooltip,
    "--on-primary": t.onPrimary,
  };
  for (let i = 0; i < t.chart.length; i++) vars["--chart-" + (i + 1)] = t.chart[i];
  return vars;
}

/** Toàn bộ CSS vars (theme + semantic) cho một (theme, mode). */
export function tokensToCssVars(theme: ThemeDef, mode: ColorMode): CssVars {
  const vars = themeTokensToCssVars(theme, mode);
  for (const key of Object.keys(SEMANTIC_COLORS) as SemanticKey[]) {
    vars["--semantic-" + key] = SEMANTIC_COLORS[key][mode];
  }
  return vars;
}

function serializeForInlineScript(value: unknown): string {
  return JSON.stringify(value).replaceAll("<", "\\u003c");
}

function sanitizeCustomThemesForInitScript(
  customThemes?: readonly CustomThemeDef[],
): Array<{
  id: string;
  name: string;
  light: ThemeTokens;
  dark: ThemeTokens;
  sl?: readonly ThemeLayoutId[];
  backgroundUrl?: string;
}> {
  const deduped = dedupeCustomThemes(customThemes);
  return deduped.map((item) => ({
    id: item.id,
    name: item.name,
    light: {
      bg: item.light.bg,
      fg: item.light.fg,
      surface: item.light.surface,
      muted: item.light.muted,
      border: item.light.border,
      primary: item.light.primary,
      secondary: item.light.secondary,
      accent: item.light.accent,
      ring: item.light.ring,
      tooltip: item.light.tooltip,
      onPrimary: item.light.onPrimary,
      chart: [...item.light.chart],
    },
    dark: {
      bg: item.dark.bg,
      fg: item.dark.fg,
      surface: item.dark.surface,
      muted: item.dark.muted,
      border: item.dark.border,
      primary: item.dark.primary,
      secondary: item.dark.secondary,
      accent: item.dark.accent,
      ring: item.dark.ring,
      tooltip: item.dark.tooltip,
      onPrimary: item.dark.onPrimary,
      chart: [...item.dark.chart],
    },
    ...(item.supportedLayouts && item.supportedLayouts.length > 0
      ? { sl: [...item.supportedLayouts] }
      : {}),
    ...(item.backgroundUrl ? { backgroundUrl: item.backgroundUrl } : {}),
  }));
}

/**
 * Inline script chạy TRƯỚC paint (đặt trong <head>) để áp theme + mode mà
 * không flash theme mặc định và không gây hydration mismatch.
 * Sinh ra từ registry (single source of truth), không chứa credential.
 */
export function buildThemeInitScript(options?: {
  policy?: Partial<ThemePolicy> | null;
  isBiHost?: boolean;
  customThemes?: readonly CustomThemeDef[];
  activeLayoutId?: ThemeLayoutId;
  accountScopeKey?: string | null;
  serverPreferences?: {
    layoutPreference: LayoutPreference;
    colorModePreference: ColorModePreference;
    themeId: string | null;
    hiddenThemeIds?: readonly string[];
  } | null;
}): string {
  const isBiHost = Boolean(options?.isBiHost);
  const customForBi =
    isBiHost && options?.customThemes && options.customThemes.length > 0
      ? sanitizeCustomThemesForInitScript(options.customThemes)
      : [];
  const policyPool: ThemeDef[] =
    customForBi.length > 0 ? [...THEMES, ...customForBi] : THEMES;
  const themesJson = serializeForInlineScript(THEMES);
  const customJson = serializeForInlineScript(customForBi);
  const semanticJson = serializeForInlineScript(SEMANTIC_COLORS);
  const policyJson = serializeForInlineScript(
    normalizeThemePolicy(options?.policy, policyPool),
  );
  const portalPrefixesJson = serializeForInlineScript(PORTAL_PATH_PREFIXES);
  const activeLayout =
    isBiHost &&
    (options?.activeLayoutId === "topnav" || options?.activeLayoutId === "sidebar")
      ? options.activeLayoutId
      : "";
  const hasScopeGate =
    options !== undefined &&
    "accountScopeKey" in options &&
    options.accountScopeKey !== undefined;
  const normalizedScope =
    hasScopeGate &&
    typeof options?.accountScopeKey === "string" &&
    options.accountScopeKey.trim().length > 0
      ? options.accountScopeKey.trim()
      : null;
  const scopeJson = serializeForInlineScript(normalizedScope);
  const sanitizedServerPrefs =
    normalizedScope !== null && options?.serverPreferences
      ? {
          layoutPreference: parseLayoutPrefCookie(
            options.serverPreferences.layoutPreference,
          ),
          colorModePreference: parseColorModePrefCookie(
            options.serverPreferences.colorModePreference,
          ),
          themeId:
            typeof options.serverPreferences.themeId === "string" &&
            options.serverPreferences.themeId.trim().length > 0
              ? options.serverPreferences.themeId.trim()
              : null,
          hiddenThemeIds: Array.isArray(options.serverPreferences.hiddenThemeIds)
            ? options.serverPreferences.hiddenThemeIds.filter(
                (item): item is string =>
                  typeof item === "string" && item.trim().length > 0,
              )
            : [],
        }
      : null;
  const serverPrefsJson = serializeForInlineScript(sanitizedServerPrefs);
  const key = THEME_STORAGE_KEY;
  const defaultId = DEFAULT_THEME_ID;
  const themeCk = BI_THEME_PREF_COOKIE;
  const modeCk = BI_COLOR_MODE_COOKIE;
  const layoutCk = BI_LAYOUT_PREF_COOKIE;
  const scopeCk = BI_PREF_SCOPE_COOKIE;
  const scopeKey = BI_PREF_SCOPE_STORAGE_KEY;
  const hiddenKey = BI_HIDDEN_THEMES_STORAGE_KEY;
  return `(function(){try{var t=${themesJson},ct=${customJson},sem=${semanticJson},pol=${policyJson},pf=${portalPrefixesJson},bh=${isBiHost ? "true" : "false"},lay="${activeLayout}",key="${key}",def="${defaultId}",tCk="${themeCk}",mCk="${modeCk}",lCk="${layoutCk}",sCk="${scopeCk}",sKey="${scopeKey}",hKey="${hiddenKey}",hasScope=${hasScopeGate ? "true" : "false"},scope=${scopeJson},srv=${serverPrefsJson};function findIn(arr,x){if(typeof x!=="string")return null;for(var i=0;i<arr.length;i++){if(arr[i].id===x)return arr[i];}return null;}function inArr(a,x){if(!a||typeof x!=="string")return false;for(var i=0;i<a.length;i++){if(a[i]===x)return true;}return false;}function getCk(n){try{var cs=document.cookie?document.cookie.split(";"):[];for(var i=0;i<cs.length;i++){var s=cs[i].trim();if(s.indexOf(n+"=")===0)return decodeURIComponent(s.slice(n.length+1));}}catch(e){}return null;}var sec="";try{if(window.location&&window.location.protocol==="https:")sec="; Secure";}catch(e){}function setCk(n,v){try{document.cookie=v?n+"="+encodeURIComponent(v)+"; Path=/; Max-Age=31536000; SameSite=Lax"+sec:n+"=; Path=/; Max-Age=0; SameSite=Lax"+sec;}catch(e){}}function clrAll(){setCk(sCk,null);setCk(lCk,null);setCk(mCk,null);setCk(tCk,null);try{localStorage.removeItem(sKey);localStorage.removeItem(key);localStorage.removeItem(mCk);localStorage.removeItem(hKey);}catch(e){}}var p="";try{p=String((window.location&&window.location.pathname)||"");}catch(e){}p=p.split("?")[0].split("#")[0].replace(/\\/+$/,"")||"/";var isPortal=false;for(var k=0;k<pf.length;k++){if(p===pf[k]||p.indexOf(pf[k]+"/")===0){isPortal=true;break;}}var isAuthPub=p==="/login"||p==="/activate";var enforce=bh&&!isPortal;var raw=null,cMode=null,cLay=null;if(!hasScope){raw=getCk(tCk);if(!raw){try{raw=localStorage.getItem(key);}catch(e){}}cMode=getCk(mCk);cLay=getCk(lCk);}else if(scope===null||isAuthPub){clrAll();}else{var ckScope=getCk(sCk),lsScope=null;try{lsScope=localStorage.getItem(sKey);}catch(e){}if(ckScope!==scope||(lsScope&&lsScope!==scope)){clrAll();ckScope=null;}if(srv){raw=srv.themeId||null;cMode=srv.colorModePreference||"system";cLay=srv.layoutPreference||"system";setCk(sCk,scope);setCk(lCk,cLay==="topnav"||cLay==="sidebar"?cLay:null);setCk(mCk,cMode==="light"||cMode==="dark"?cMode:null);setCk(tCk,raw);try{localStorage.setItem(sKey,scope);if(raw)localStorage.setItem(key,raw);else localStorage.removeItem(key);if(cMode==="light"||cMode==="dark")localStorage.setItem(mCk,cMode);else localStorage.removeItem(mCk);if(srv.hiddenThemeIds&&srv.hiddenThemeIds.length)localStorage.setItem(hKey,JSON.stringify(srv.hiddenThemeIds));else localStorage.removeItem(hKey);}catch(e){}}else if(ckScope===scope){raw=getCk(tCk);if(!raw){try{raw=localStorage.getItem(key);}catch(e){}}cMode=getCk(mCk);cLay=getCk(lCk);}}if(enforce&&pol.allowUserLayoutOverride){if(cLay==="topnav"||cLay==="sidebar")lay=cLay;}var pool=enforce&&ct.length?t.concat(ct):t;function isCompat(x){var item=findIn(pool,x);if(!item)return false;if(!item.sl||!lay)return true;return inArr(item.sl,lay);}var id=def;if(!enforce){id=findIn(t,raw)?raw:def;}else if(pol.allowUserThemeOverride&&inArr(pol.enabledThemeIds,raw)&&isCompat(raw)){id=raw;}else if(inArr(pol.enabledThemeIds,pol.defaultThemeId)&&isCompat(pol.defaultThemeId)){id=pol.defaultThemeId;}else{var matched=null;for(var eIdx=0;eIdx<pol.enabledThemeIds.length;eIdx++){if(isCompat(pol.enabledThemeIds[eIdx])){matched=pol.enabledThemeIds[eIdx];break;}}id=matched||def;}var m="";if(cMode==="light"||cMode==="dark"){m=cMode;}else{var dark=false;try{dark=window.matchMedia&&window.matchMedia("(prefers-color-scheme: dark)").matches;}catch(e){}m=dark?"dark":"light";}var th=findIn(pool,id)||t[0];var tk=m==="dark"?th.dark:th.light;var el=document.documentElement;el.setAttribute("data-theme",id);el.setAttribute("data-color-mode",m);el.style.colorScheme=m;var mc=document.querySelector&&document.querySelector('meta[name="color-scheme"]');if(mc)mc.setAttribute("content",cMode==="light"||cMode==="dark"?cMode:"light dark");if(enforce&&th&&typeof th.backgroundUrl==="string"&&th.backgroundUrl){el.setAttribute("data-bi-skin-bg","true");el.style.setProperty("--bi-skin-bg-image",'url("'+th.backgroundUrl+'")');}else{if(el.removeAttribute)el.removeAttribute("data-bi-skin-bg");if(el.style&&el.style.removeProperty)el.style.removeProperty("--bi-skin-bg-image");}var vars={"--background":tk.bg,"--foreground":tk.fg,"--surface":tk.surface,"--muted":tk.muted,"--border":tk.border,"--primary":tk.primary,"--secondary":tk.secondary,"--accent":tk.accent,"--ring":tk.ring,"--tooltip":tk.tooltip,"--on-primary":tk.onPrimary};for(var c=0;c<tk.chart.length;c++){vars["--chart-"+(c+1)]=tk.chart[c];}var ks=Object.keys(sem);for(var s=0;s<ks.length;s++){vars["--semantic-"+ks[s]]=sem[ks[s]][m];}var names=Object.keys(vars);for(var v=0;v<names.length;v++){el.style.setProperty(names[v],vars[names[v]]);}}catch(e){}})();`;
}
