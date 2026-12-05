/**
 * Pure contract & validator for Web BI Layout Selection & JSON Skin Packages (PR 3).
 *
 * Zero `server-only`, zero React imports so both Server/Client components
 * and Node `--test` suites can share types, contrast math, and validators.
 */

import type { ThemeTokens } from "../theme/theme-registry.ts";

export const CANONICAL_THEME_IDS = [
  "hr-partner",
  "royal-navy",
  "ocean-trust",
  "emerald-growth",
  "violet-future",
  "executive-gold",
] as const;

export type CanonicalThemeId = (typeof CANONICAL_THEME_IDS)[number];

export const REGISTERED_BI_LAYOUT_IDS = ["topnav", "sidebar"] as const;
export type BiLayoutId = (typeof REGISTERED_BI_LAYOUT_IDS)[number];
export const DEFAULT_BI_LAYOUT_ID: BiLayoutId = "topnav";

export const SKIN_PACKAGE_SCHEMA_VERSION = 1 as const;
export const SKIN_PACKAGE_MAX_BODY_BYTES = 32_768;
export const WCAG_MIN_CONTRAST_RATIO = 4.5;
export const SKIN_NAME_MAX_LENGTH = 60;
export const SKIN_CHART_LENGTH = 8;

export const APPEARANCE_ERROR_CODES = [
  "UNAUTHENTICATED",
  "ACTOR_NOT_AVAILABLE",
  "FORBIDDEN",
  "CSRF_REJECTED",
  "CLIENT_AUTHORITY_FIELD_FORBIDDEN",
  "CONTENT_TYPE_INVALID",
  "BODY_TOO_LARGE",
  "INVALID_JSON",
  "APPEARANCE_VALIDATION_ERROR",
  "BRANDING_ASSET_INVALID",
  "BRANDING_ASSET_TOO_LARGE",
  "BRANDING_ASSET_NOT_FOUND",
  "BRANDING_REVISION_NOT_FOUND",
  "BRANDING_REVISION_ACTIVE",
  "ORG_BRANDING_VERSION_CONFLICT",
  "ORG_THEME_VERSION_CONFLICT",
  "BRANDING_STORAGE_UNAVAILABLE",
  "APPEARANCE_UNAVAILABLE",
  "NOT_FOUND",
  "SKIN_PACKAGE_SCHEMA_INVALID",
  "SKIN_PACKAGE_BUILTIN_ID_FORBIDDEN",
  "SKIN_PACKAGE_ID_CONFLICT",
  "SKIN_PACKAGE_CONTRAST_TOO_LOW",
  "SKIN_PACKAGE_UNSUPPORTED_LAYOUT",
  "SKIN_LAYOUT_INCOMPATIBLE",
  "SKIN_PACKAGE_NOT_FOUND",
  "SKIN_PACKAGE_IN_USE",
] as const;

export type AppearanceErrorCode = (typeof APPEARANCE_ERROR_CODES)[number];

export function appearanceHttpStatusForError(code: AppearanceErrorCode): number {
  switch (code) {
    case "UNAUTHENTICATED":
      return 401;
    case "ACTOR_NOT_AVAILABLE":
    case "FORBIDDEN":
    case "CSRF_REJECTED":
      return 403;
    case "BRANDING_ASSET_NOT_FOUND":
    case "BRANDING_REVISION_NOT_FOUND":
    case "SKIN_PACKAGE_NOT_FOUND":
    case "NOT_FOUND":
      return 404;
    case "BRANDING_REVISION_ACTIVE":
    case "ORG_BRANDING_VERSION_CONFLICT":
    case "ORG_THEME_VERSION_CONFLICT":
    case "SKIN_PACKAGE_ID_CONFLICT":
    case "SKIN_PACKAGE_IN_USE":
      return 409;
    case "BODY_TOO_LARGE":
    case "BRANDING_ASSET_TOO_LARGE":
      return 413;
    case "CONTENT_TYPE_INVALID":
      return 415;
    case "BRANDING_STORAGE_UNAVAILABLE":
    case "APPEARANCE_UNAVAILABLE":
      return 503;
    case "CLIENT_AUTHORITY_FIELD_FORBIDDEN":
    case "INVALID_JSON":
    case "APPEARANCE_VALIDATION_ERROR":
    case "BRANDING_ASSET_INVALID":
    case "SKIN_PACKAGE_SCHEMA_INVALID":
    case "SKIN_PACKAGE_BUILTIN_ID_FORBIDDEN":
    case "SKIN_PACKAGE_CONTRAST_TOO_LOW":
    case "SKIN_PACKAGE_UNSUPPORTED_LAYOUT":
    case "SKIN_LAYOUT_INCOMPATIBLE":
    default:
      return 400;
  }
}

export class AppearanceValidationError extends Error {
  readonly code: AppearanceErrorCode;
  readonly status: number;

  constructor(
    code: AppearanceErrorCode,
    message?: string,
    status?: number,
  ) {
    super(message ?? code);
    this.name = "AppearanceValidationError";
    this.code = code;
    this.status = status ?? appearanceHttpStatusForError(code);
  }
}

export type SkinPackageTokensInput = {
  light: ThemeTokens;
  dark: ThemeTokens;
};

export type SkinPackageManifest = {
  schemaVersion: 1;
  id: string;
  name: string;
  supportedLayouts: BiLayoutId[];
  tokens: SkinPackageTokensInput;
  assets?: {
    backgroundAssetId?: string | null;
  };
};

export type ValidatedSkinPackageManifest = {
  schemaVersion: 1;
  id: string;
  name: string;
  supportedLayouts: BiLayoutId[];
  tokens: SkinPackageTokensInput;
  backgroundAssetId: string | null;
  manifestJson: SkinPackageManifest;
};

export type InstalledSkinPackagePublic = {
  skinId: string;
  schemaVersion: 1;
  name: string;
  supportedLayouts: BiLayoutId[];
  tokens: {
    light: ThemeTokens;
    dark: ThemeTokens;
  };
  backgroundAssetId: string | null;
  backgroundUrl: string | null;
  enabled: boolean;
  createdAt: string;
};

export const CANONICAL_THEME_SET = new Set<string>(CANONICAL_THEME_IDS);
const REGISTERED_LAYOUT_SET = new Set<string>(REGISTERED_BI_LAYOUT_IDS);
export const SKIN_ID_PATTERN = /^[a-z0-9][a-z0-9-]{1,47}$/;
const HEX6_PATTERN = /^#[0-9a-f]{6}$/i;
const HEX3_OR_6_PATTERN = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;
export const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const CONTROL_CHAR_PATTERN = /[\x00-\x1f\x7f]/;

const FORBIDDEN_CLIENT_AUTHORITY_KEYS = new Set([
  "app_user_id",
  "actor_id",
  "auth_subject",
  "user_id",
  "capabilities",
  "scopes",
  "scope",
  "scope_kind",
  "scope_id",
  "effective_grants",
  "authority_source",
  "created_by",
  "updated_by",
]);

const SKIN_MANIFEST_TOP_KEYS = new Set([
  "schemaVersion",
  "id",
  "name",
  "supportedLayouts",
  "tokens",
  "assets",
]);

const TOKEN_COLOR_KEYS = [
  "bg",
  "fg",
  "surface",
  "muted",
  "border",
  "primary",
  "secondary",
  "accent",
  "ring",
  "tooltip",
  "onPrimary",
] as const;

const TOKEN_MODE_KEYS = new Set<string>([...TOKEN_COLOR_KEYS, "chart"]);

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function isAppearanceUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_PATTERN.test(value.trim());
}

export function isCanonicalThemeId(value: unknown): value is CanonicalThemeId {
  return typeof value === "string" && CANONICAL_THEME_SET.has(value);
}

export function isBiLayoutId(value: unknown): value is BiLayoutId {
  return typeof value === "string" && REGISTERED_LAYOUT_SET.has(value);
}

export function isValidSkinId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    SKIN_ID_PATTERN.test(value) &&
    !CANONICAL_THEME_SET.has(value)
  );
}

export function containsForbiddenAuthorityKey(value: unknown, depth = 0): boolean {
  if (depth > 8 || value === null || typeof value !== "object") {
    return false;
  }
  if (Array.isArray(value)) {
    return value.some((item) => containsForbiddenAuthorityKey(item, depth + 1));
  }
  for (const [key, nested] of Object.entries(value)) {
    if (FORBIDDEN_CLIENT_AUTHORITY_KEYS.has(key.toLowerCase())) {
      return true;
    }
    if (containsForbiddenAuthorityKey(nested, depth + 1)) {
      return true;
    }
  }
  return false;
}

function parseHexRgb(hex: string): [number, number, number] {
  if (typeof hex !== "string" || !HEX3_OR_6_PATTERN.test(hex.trim())) {
    throw new AppearanceValidationError(
      "SKIN_PACKAGE_SCHEMA_INVALID",
      `Invalid hex color: ${String(hex)}`,
    );
  }
  let body = hex.trim().slice(1);
  if (body.length === 3) {
    body = body
      .split("")
      .map((ch) => ch + ch)
      .join("");
  }
  const n = Number.parseInt(body, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = parseHexRgb(hex).map((channel) => {
    const srgb = channel / 255;
    return srgb <= 0.04045
      ? srgb / 12.92
      : Math.pow((srgb + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function computeContrastRatio(hexA: string, hexB: string): number {
  const lumA = relativeLuminance(hexA);
  const lumB = relativeLuminance(hexB);
  const lighter = Math.max(lumA, lumB);
  const darker = Math.min(lumA, lumB);
  return (lighter + 0.05) / (darker + 0.05);
}

function validateStrictHex6(value: unknown, fieldPath: string): string {
  if (typeof value !== "string" || !HEX6_PATTERN.test(value)) {
    throw new AppearanceValidationError(
      "SKIN_PACKAGE_SCHEMA_INVALID",
      `${fieldPath} must be a #RRGGBB hex color`,
    );
  }
  return value.toLowerCase();
}

export function validateSkinModeTokens(
  raw: unknown,
  modeName: "light" | "dark",
): ThemeTokens {
  if (!isPlainRecord(raw)) {
    throw new AppearanceValidationError(
      "SKIN_PACKAGE_SCHEMA_INVALID",
      `tokens.${modeName} must be an object`,
    );
  }

  const keys = Object.keys(raw);
  for (const key of keys) {
    if (!TOKEN_MODE_KEYS.has(key)) {
      throw new AppearanceValidationError(
        "SKIN_PACKAGE_SCHEMA_INVALID",
        `Unexpected key tokens.${modeName}.${key}`,
      );
    }
  }

  const normalized: Partial<ThemeTokens> = {};
  for (const key of TOKEN_COLOR_KEYS) {
    if (!(key in raw)) {
      throw new AppearanceValidationError(
        "SKIN_PACKAGE_SCHEMA_INVALID",
        `Missing key tokens.${modeName}.${key}`,
      );
    }
    normalized[key] = validateStrictHex6(raw[key], `tokens.${modeName}.${key}`);
  }

  if (!Array.isArray(raw.chart) || raw.chart.length !== SKIN_CHART_LENGTH) {
    throw new AppearanceValidationError(
      "SKIN_PACKAGE_SCHEMA_INVALID",
      `tokens.${modeName}.chart must contain exactly ${SKIN_CHART_LENGTH} #RRGGBB colors`,
    );
  }

  const chart = raw.chart.map((entry, idx) =>
    validateStrictHex6(entry, `tokens.${modeName}.chart[${idx}]`),
  );

  return {
    bg: normalized.bg!,
    fg: normalized.fg!,
    surface: normalized.surface!,
    muted: normalized.muted!,
    border: normalized.border!,
    primary: normalized.primary!,
    secondary: normalized.secondary!,
    accent: normalized.accent!,
    ring: normalized.ring!,
    tooltip: normalized.tooltip!,
    onPrimary: normalized.onPrimary!,
    chart,
  };
}

function assertModeContrast(tokens: ThemeTokens, modeName: "light" | "dark"): void {
  const checks: Array<[string, string, string]> = [
    ["fg/bg", tokens.fg, tokens.bg],
    ["fg/surface", tokens.fg, tokens.surface],
    ["onPrimary/primary", tokens.onPrimary, tokens.primary],
  ];

  for (const [label, fg, bg] of checks) {
    const ratio = computeContrastRatio(fg, bg);
    if (ratio < WCAG_MIN_CONTRAST_RATIO) {
      throw new AppearanceValidationError(
        "SKIN_PACKAGE_CONTRAST_TOO_LOW",
        `Contrast too low for ${modeName} ${label} (${ratio.toFixed(2)} < ${WCAG_MIN_CONTRAST_RATIO})`,
      );
    }
  }
}

export function validateSkinPackageManifest(
  raw: unknown,
): ValidatedSkinPackageManifest {
  if (!isPlainRecord(raw)) {
    throw new AppearanceValidationError(
      "SKIN_PACKAGE_SCHEMA_INVALID",
      "Skin package manifest must be a JSON object",
    );
  }
  if (containsForbiddenAuthorityKey(raw)) {
    throw new AppearanceValidationError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }

  for (const key of Object.keys(raw)) {
    if (!SKIN_MANIFEST_TOP_KEYS.has(key)) {
      throw new AppearanceValidationError(
        "SKIN_PACKAGE_SCHEMA_INVALID",
        `Unexpected field in skin package: ${key}`,
      );
    }
  }

  if (raw.schemaVersion !== SKIN_PACKAGE_SCHEMA_VERSION) {
    throw new AppearanceValidationError(
      "SKIN_PACKAGE_SCHEMA_INVALID",
      "schemaVersion must equal 1",
    );
  }

  if (typeof raw.id !== "string") {
    throw new AppearanceValidationError(
      "SKIN_PACKAGE_SCHEMA_INVALID",
      "id must be a string",
    );
  }
  if (CANONICAL_THEME_SET.has(raw.id)) {
    throw new AppearanceValidationError(
      "SKIN_PACKAGE_BUILTIN_ID_FORBIDDEN",
      `Skin id '${raw.id}' collides with built-in theme`,
    );
  }
  if (!SKIN_ID_PATTERN.test(raw.id)) {
    throw new AppearanceValidationError(
      "SKIN_PACKAGE_SCHEMA_INVALID",
      "id must match ^[a-z0-9][a-z0-9-]{1,47}$",
    );
  }
  const id = raw.id;

  if (typeof raw.name !== "string") {
    throw new AppearanceValidationError(
      "SKIN_PACKAGE_SCHEMA_INVALID",
      "name must be a string",
    );
  }
  const name = raw.name.trim();
  if (
    name.length === 0 ||
    name.length > SKIN_NAME_MAX_LENGTH ||
    CONTROL_CHAR_PATTERN.test(name)
  ) {
    throw new AppearanceValidationError(
      "SKIN_PACKAGE_SCHEMA_INVALID",
      "name must be 1..60 printable characters",
    );
  }

  if (!Array.isArray(raw.supportedLayouts) || raw.supportedLayouts.length === 0) {
    throw new AppearanceValidationError(
      "SKIN_PACKAGE_UNSUPPORTED_LAYOUT",
      "supportedLayouts must be a non-empty array",
    );
  }
  const supportedLayouts: BiLayoutId[] = [];
  const seenLayouts = new Set<BiLayoutId>();
  for (const layout of raw.supportedLayouts) {
    if (!isBiLayoutId(layout)) {
      throw new AppearanceValidationError(
        "SKIN_PACKAGE_UNSUPPORTED_LAYOUT",
        `Unsupported layout in supportedLayouts: ${String(layout)}`,
      );
    }
    if (!seenLayouts.has(layout)) {
      seenLayouts.add(layout);
      supportedLayouts.push(layout);
    }
  }

  if (!isPlainRecord(raw.tokens)) {
    throw new AppearanceValidationError(
      "SKIN_PACKAGE_SCHEMA_INVALID",
      "tokens must be an object with light and dark modes",
    );
  }
  const tokenKeys = Object.keys(raw.tokens);
  if (
    tokenKeys.length !== 2 ||
    !("light" in raw.tokens) ||
    !("dark" in raw.tokens)
  ) {
    throw new AppearanceValidationError(
      "SKIN_PACKAGE_SCHEMA_INVALID",
      "tokens must contain exactly light and dark keys",
    );
  }

  const light = validateSkinModeTokens(raw.tokens.light, "light");
  const dark = validateSkinModeTokens(raw.tokens.dark, "dark");
  assertModeContrast(light, "light");
  assertModeContrast(dark, "dark");

  let backgroundAssetId: string | null = null;
  if (raw.assets !== undefined) {
    if (!isPlainRecord(raw.assets)) {
      throw new AppearanceValidationError(
        "SKIN_PACKAGE_SCHEMA_INVALID",
        "assets must be an object",
      );
    }
    for (const key of Object.keys(raw.assets)) {
      if (key !== "backgroundAssetId") {
        throw new AppearanceValidationError(
          "SKIN_PACKAGE_SCHEMA_INVALID",
          `Unexpected field in assets: ${key}`,
        );
      }
    }
    if (
      raw.assets.backgroundAssetId !== undefined &&
      raw.assets.backgroundAssetId !== null
    ) {
      if (!isAppearanceUuid(raw.assets.backgroundAssetId)) {
        throw new AppearanceValidationError(
          "SKIN_PACKAGE_SCHEMA_INVALID",
          "assets.backgroundAssetId must be a valid UUID",
        );
      }
      backgroundAssetId = raw.assets.backgroundAssetId.trim().toLowerCase();
    }
  }

  const manifestJson: SkinPackageManifest = {
    schemaVersion: 1,
    id,
    name,
    supportedLayouts,
    tokens: { light, dark },
    ...(backgroundAssetId ? { assets: { backgroundAssetId } } : {}),
  };

  return {
    schemaVersion: 1,
    id,
    name,
    supportedLayouts,
    tokens: { light, dark },
    backgroundAssetId,
    manifestJson,
  };
}

export function isThemeCompatibleWithLayout(
  themeId: string,
  layoutId: BiLayoutId,
  skins: readonly InstalledSkinPackagePublic[],
): boolean {
  if (CANONICAL_THEME_SET.has(themeId)) {
    return true;
  }
  const skin = skins.find((item) => item.skinId === themeId);
  if (!skin) {
    return false;
  }
  return skin.supportedLayouts.includes(layoutId);
}

export function resolveSafeLayoutAndTheme(
  policy: {
    layoutId?: unknown;
    defaultThemeId?: unknown;
    enabledThemeIds?: readonly unknown[];
  },
  skins: readonly InstalledSkinPackagePublic[],
): { layoutId: BiLayoutId; defaultThemeId: string } {
  const layoutId: BiLayoutId = isBiLayoutId(policy.layoutId)
    ? policy.layoutId
    : DEFAULT_BI_LAYOUT_ID;

  const enabledIds = Array.isArray(policy.enabledThemeIds)
    ? policy.enabledThemeIds.filter(
        (id): id is string =>
          typeof id === "string" &&
          (CANONICAL_THEME_SET.has(id) ||
            skins.some((skin) => skin.skinId === id)),
      )
    : [];

  if (
    typeof policy.defaultThemeId === "string" &&
    enabledIds.includes(policy.defaultThemeId) &&
    isThemeCompatibleWithLayout(policy.defaultThemeId, layoutId, skins)
  ) {
    return { layoutId, defaultThemeId: policy.defaultThemeId };
  }

  const firstCompatible = enabledIds.find((id) =>
    isThemeCompatibleWithLayout(id, layoutId, skins),
  );
  if (firstCompatible) {
    return { layoutId, defaultThemeId: firstCompatible };
  }

  return {
    layoutId: DEFAULT_BI_LAYOUT_ID,
    defaultThemeId: "hr-partner",
  };
}
