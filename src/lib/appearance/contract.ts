/**
 * Canonical contract for Web BI Appearance, Branding, Layout & Skin Packages (PR 2 + PR 3).
 *
 * Pure module (zero `server-only`, zero React imports) so both Server/Client
 * components and Node `--test` suites can share defaults, types, and validators.
 */

import {
  parseColorModePrefCookie,
  parseLayoutPrefCookie,
  type ColorModePreference,
  type LayoutPreference,
} from "../theme/theme-registry.ts";
import {
  AppearanceValidationError,
  CANONICAL_THEME_IDS,
  CONTROL_CHAR_PATTERN,
  DEFAULT_BI_LAYOUT_ID,
  containsForbiddenAuthorityKey,
  isAppearanceUuid,
  isBiLayoutId,
  isCanonicalThemeId,
  isPlainRecord,
  isValidSkinId,
  resolveSafeLayoutAndTheme,
  validateSkinModeTokens,
  type BiLayoutId,
  type InstalledSkinPackagePublic,
} from "./skin-package-contract.ts";

export {
  APPEARANCE_ERROR_CODES,
  AppearanceValidationError,
  CANONICAL_THEME_IDS,
  DEFAULT_BI_LAYOUT_ID,
  REGISTERED_BI_LAYOUT_IDS,
  SKIN_PACKAGE_MAX_BODY_BYTES,
  SKIN_PACKAGE_SCHEMA_VERSION,
  WCAG_MIN_CONTRAST_RATIO,
  appearanceHttpStatusForError,
  computeContrastRatio,
  containsForbiddenAuthorityKey,
  isAppearanceUuid,
  isBiLayoutId,
  isCanonicalThemeId,
  isPlainRecord,
  isThemeCompatibleWithLayout,
  isValidSkinId,
  resolveSafeLayoutAndTheme,
  validateSkinPackageManifest,
  type AppearanceErrorCode,
  type BiLayoutId,
  type CanonicalThemeId,
  type InstalledSkinPackagePublic,
  type SkinPackageManifest,
  type SkinPackageTokensInput,
  type ValidatedSkinPackageManifest,
} from "./skin-package-contract.ts";

export const DEFAULT_BI_BRAND_NAME = "HRPartner";
export const DEFAULT_BI_SHORT_NAME = "HRP";
export const DEFAULT_BI_COMPANY_LEGAL_NAME = "HRPartner";
export const DEFAULT_BI_SUPPORT_HOTLINE = "0366 060 116";
export const DEFAULT_BI_APP_TITLE = "Hệ thống báo cáo HRP";
export const DEFAULT_BI_LOGO_SRC = "/brand/hrpartner-logo.png";
export const DEFAULT_BI_FAVICON_SRC = "/favicon.ico";

export const BRAND_NAME_MAX_LENGTH = 80;
export const SHORT_NAME_MAX_LENGTH = 24;
export const COMPANY_LEGAL_NAME_MAX_LENGTH = 160;
export const SUPPORT_HOTLINE_MAX_LENGTH = 32;
export const APP_TITLE_MAX_LENGTH = 120;

export type OrgBrandingIdentity = {
  brandName: string;
  shortName: string;
  companyLegalName: string;
  supportHotline: string;
};

export const DEFAULT_ORG_BRANDING_IDENTITY: Readonly<OrgBrandingIdentity> =
  Object.freeze({
    brandName: DEFAULT_BI_BRAND_NAME,
    shortName: DEFAULT_BI_SHORT_NAME,
    companyLegalName: DEFAULT_BI_COMPANY_LEGAL_NAME,
    supportHotline: DEFAULT_BI_SUPPORT_HOTLINE,
  });
export const LOGO_MAX_BYTES = 2 * 1024 * 1024;
export const SKIN_RASTER_MAX_BYTES = 2 * 1024 * 1024;
export const PORTAL_LOGO_MAX_BYTES = 2 * 1024 * 1024;
export const FAVICON_MAX_BYTES = 512 * 1024;
export const LOGO_MIN_DIMENSION = 16;
export const LOGO_MAX_DIMENSION = 4096;
export const SKIN_RASTER_MIN_DIMENSION = 16;
export const SKIN_RASTER_MAX_DIMENSION = 4096;
export const PORTAL_LOGO_MIN_DIMENSION = 16;
export const PORTAL_LOGO_MAX_DIMENSION = 4096;
export const FAVICON_PNG_MIN_DIMENSION = 16;
export const FAVICON_PNG_MAX_DIMENSION = 512;
export const FAVICON_ICO_MIN_DIMENSION = 16;
export const FAVICON_ICO_MAX_DIMENSION = 256;
export const FAVICON_ICO_MAX_IMAGES = 32;
export const APPEARANCE_JSON_MAX_BODY_BYTES = 8192;
export const APPEARANCE_REVISIONS_HISTORY_LIMIT = 20;

export type BrandingAssetKind = "logo" | "favicon" | "skin_raster" | "portal_logo";
export type BrandingAssetMimeType = "image/png" | "image/webp" | "image/x-icon";

export type OrgBrandingPublic = {
  brandName: string;
  shortName: string;
  companyLegalName: string;
  supportHotline: string;
  appTitle: string;
  logoUrl: string;
  faviconUrl: string;
  logoAssetId: string | null;
  faviconAssetId: string | null;
  revisionNumber: number;
  version: number;
};

export type OrgThemePolicyPublic = {
  layoutId: BiLayoutId;
  defaultThemeId: string;
  enabledThemeIds: readonly string[];
  allowUserThemeOverride: boolean;
  allowUserLayoutOverride: boolean;
  version: number;
};

export type PublicOrgAppearance = {
  branding: OrgBrandingPublic;
  theme: OrgThemePolicyPublic;
  skins: InstalledSkinPackagePublic[];
};

export const BRANDING_REVISION_PAGE_SIZE = 20;

export function readBrandingHistoryCursor(request: Request): number | undefined {
  const value = new URL(request.url).searchParams.get("before_revision_number");
  if (value === null) return undefined;
  return validatePositiveVersion(/^\d+$/.test(value) ? Number(value) : NaN);
}

export type BrandingRevisionSummary = {
  revisionId: string;
  revisionNumber: number;
  brandName: string;
  shortName: string;
  companyLegalName: string;
  supportHotline: string;
  appTitle: string;
  logoAssetId: string | null;
  faviconAssetId: string | null;
  logoUrl: string;
  faviconUrl: string;
  sourceRevisionId: string | null;
  createdBy: string | null;
  createdByName: string | null;
  createdAt: string;
  isActive: boolean;
};

export type AdminAppearanceSettingsPayload = {
  branding: OrgBrandingPublic;
  theme: OrgThemePolicyPublic;
  revisions: BrandingRevisionSummary[];
  skins: InstalledSkinPackagePublic[];
};

export type UploadedBrandingAsset = {
  assetId: string;
  kind: BrandingAssetKind;
  mimeType: BrandingAssetMimeType;
  byteSize: number;
  width: number | null;
  height: number | null;
  sha256: string;
  url: string;
};

export type StoredBrandingAssetRecord = {
  assetId: string;
  kind: BrandingAssetKind;
  objectKey: string;
  mimeType: BrandingAssetMimeType;
  byteSize: number;
  width: number | null;
  height: number | null;
  sha256: string;
};

export type ApplyBrandingBody = {
  action: "apply";
  expected_version: number;
  brand_name: string;
  short_name?: string;
  company_legal_name?: string;
  support_hotline?: string;
  app_title: string;
  logo_asset_id: string | null;
  favicon_asset_id: string | null;
};

export type RestoreBrandingBody = {
  action: "restore";
  expected_version: number;
  target_revision_id: string;
};

type DeleteBrandingBody = {
  action: "delete";
  expected_version: number;
  target_revision_id: string;
};

export type BrandingMutationBody =
  | ApplyBrandingBody
  | RestoreBrandingBody
  | DeleteBrandingBody;

export type SaveThemeSettingsBody = {
  expected_version: number;
  layout_id: BiLayoutId;
  default_theme_id: string;
  enabled_theme_ids: string[];
  allow_user_theme_override: boolean;
  allow_user_layout_override?: boolean;
};

export const USER_HIDDEN_THEMES_MAX_COUNT = 64;

export type UserAppearancePreferences = {
  layoutPreference: LayoutPreference;
  colorModePreference: ColorModePreference;
  themeId: string | null;
  hiddenThemeIds: string[];
};

export const DEFAULT_USER_APPEARANCE_PREFERENCES: Readonly<UserAppearancePreferences> =
  Object.freeze({
    layoutPreference: "system",
    colorModePreference: "system",
    themeId: null,
    hiddenThemeIds: [],
  });

export const DEFAULT_THEME_POLICY: OrgThemePolicyPublic = {
  layoutId: DEFAULT_BI_LAYOUT_ID,
  defaultThemeId: "hr-partner",
  enabledThemeIds: [...CANONICAL_THEME_IDS],
  allowUserThemeOverride: true,
  allowUserLayoutOverride: true,
  version: 1,
};

export const DEFAULT_ORG_BRANDING_PUBLIC: OrgBrandingPublic = {
  brandName: DEFAULT_BI_BRAND_NAME,
  shortName: DEFAULT_BI_SHORT_NAME,
  companyLegalName: DEFAULT_BI_COMPANY_LEGAL_NAME,
  supportHotline: DEFAULT_BI_SUPPORT_HOTLINE,
  appTitle: DEFAULT_BI_APP_TITLE,
  logoUrl: DEFAULT_BI_LOGO_SRC,
  faviconUrl: DEFAULT_BI_FAVICON_SRC,
  logoAssetId: null,
  faviconAssetId: null,
  revisionNumber: 1,
  version: 1,
};

export const DEFAULT_PUBLIC_ORG_APPEARANCE: PublicOrgAppearance = {
  branding: DEFAULT_ORG_BRANDING_PUBLIC,
  theme: DEFAULT_THEME_POLICY,
  skins: [],
};

const SHA256_PATTERN = /^[0-9a-f]{64}$/i;

export function buildBrandingAssetUrl(
  assetId: string,
  sha256?: string | null,
): string {
  const normalizedId = assetId.trim().toLowerCase();
  const versionSuffix =
    typeof sha256 === "string" && SHA256_PATTERN.test(sha256.trim())
      ? `?v=${sha256.trim().toLowerCase().slice(0, 16)}`
      : "";
  return `/api/branding/assets/${normalizedId}${versionSuffix}`;
}

export function buildAdminBrandingAssetUrl(
  assetId: string,
  sha256?: string | null,
): string {
  const normalizedId = assetId.trim().toLowerCase();
  const versionSuffix =
    typeof sha256 === "string" && SHA256_PATTERN.test(sha256.trim())
      ? `?v=${sha256.trim().toLowerCase().slice(0, 16)}`
      : "";
  return `/api/admin/settings/appearance/assets/${normalizedId}${versionSuffix}`;
}

export function validatePositiveVersion(value: unknown): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 1 ||
    value > 2_000_000_000
  ) {
    throw new AppearanceValidationError(
      "APPEARANCE_VALIDATION_ERROR",
      "Invalid expected_version",
    );
  }
  return value;
}

function readNonEmptyString(value: unknown, fallback: string): string {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : fallback;
}

export function resolveBrandingIdentity(
  input?: Partial<OrgBrandingIdentity> | null,
): OrgBrandingIdentity {
  return {
    brandName: readNonEmptyString(
      input?.brandName,
      DEFAULT_ORG_BRANDING_IDENTITY.brandName,
    ),
    shortName: readNonEmptyString(
      input?.shortName,
      DEFAULT_ORG_BRANDING_IDENTITY.shortName,
    ),
    companyLegalName: readNonEmptyString(
      input?.companyLegalName,
      DEFAULT_ORG_BRANDING_IDENTITY.companyLegalName,
    ),
    supportHotline:
      typeof input?.supportHotline === "string"
        ? input.supportHotline.trim()
        : DEFAULT_ORG_BRANDING_IDENTITY.supportHotline,
  };
}

export function formatHotlineHref(hotline: string): string {
  if (typeof hotline !== "string") return "";
  const stripped = hotline.trim().replace(/[^0-9+]/g, "");
  const normalized = stripped.startsWith("+")
    ? `+${stripped.slice(1).replace(/\+/g, "")}`
    : stripped.replace(/\+/g, "");
  return /\d/.test(normalized) ? `tel:${normalized}` : "";
}

function validateBoundedBrandingText(
  value: unknown,
  fieldName: string,
  minLength: number,
  maxLength: number,
): string {
  if (typeof value !== "string") {
    throw new AppearanceValidationError(
      "APPEARANCE_VALIDATION_ERROR",
      `${fieldName} must be a string`,
    );
  }
  const trimmed = value.trim();
  if (
    trimmed.length < minLength ||
    trimmed.length > maxLength ||
    CONTROL_CHAR_PATTERN.test(trimmed)
  ) {
    throw new AppearanceValidationError(
      "APPEARANCE_VALIDATION_ERROR",
      `Invalid ${fieldName}`,
    );
  }
  return trimmed;
}

export function validateBrandName(value: unknown): string {
  return validateBoundedBrandingText(value, "brand_name", 1, BRAND_NAME_MAX_LENGTH);
}

export function validateShortName(value: unknown): string {
  return validateBoundedBrandingText(value, "short_name", 1, SHORT_NAME_MAX_LENGTH);
}

export function validateCompanyLegalName(value: unknown): string {
  return validateBoundedBrandingText(
    value,
    "company_legal_name",
    1,
    COMPANY_LEGAL_NAME_MAX_LENGTH,
  );
}

export function validateSupportHotline(value: unknown): string {
  return validateBoundedBrandingText(
    value,
    "support_hotline",
    0,
    SUPPORT_HOTLINE_MAX_LENGTH,
  );
}

export function validateAppTitle(value: unknown): string {
  return validateBoundedBrandingText(value, "app_title", 1, APP_TITLE_MAX_LENGTH);
}

function validateNullableAssetId(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (!isAppearanceUuid(value)) {
    throw new AppearanceValidationError(
      "APPEARANCE_VALIDATION_ERROR",
      "Invalid asset id",
    );
  }
  return value.trim().toLowerCase();
}

export function validateBrandingMutationBody(raw: unknown): BrandingMutationBody {
  if (!isPlainRecord(raw)) {
    throw new AppearanceValidationError("INVALID_JSON", "Request body must be an object");
  }
  if (containsForbiddenAuthorityKey(raw)) {
    throw new AppearanceValidationError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }

  const action = raw.action;
  const expected_version = validatePositiveVersion(raw.expected_version);

  if (action === "apply") {
    const allowedKeys = new Set([
      "action",
      "expected_version",
      "brand_name",
      "short_name",
      "company_legal_name",
      "support_hotline",
      "app_title",
      "logo_asset_id",
      "favicon_asset_id",
    ]);
    for (const key of Object.keys(raw)) {
      if (!allowedKeys.has(key)) {
        throw new AppearanceValidationError(
          "APPEARANCE_VALIDATION_ERROR",
          `Unexpected field: ${key}`,
        );
      }
    }
    return {
      action: "apply",
      expected_version,
      brand_name: validateBrandName(raw.brand_name),
      ...(raw.short_name !== undefined
        ? { short_name: validateShortName(raw.short_name) }
        : {}),
      ...(raw.company_legal_name !== undefined
        ? { company_legal_name: validateCompanyLegalName(raw.company_legal_name) }
        : {}),
      ...(raw.support_hotline !== undefined
        ? { support_hotline: validateSupportHotline(raw.support_hotline) }
        : {}),
      app_title: validateAppTitle(raw.app_title),
      logo_asset_id: validateNullableAssetId(raw.logo_asset_id),
      favicon_asset_id: validateNullableAssetId(raw.favicon_asset_id),
    };
  }

  if (action === "restore" || action === "delete") {
    const allowedKeys = new Set([
      "action",
      "expected_version",
      "target_revision_id",
    ]);
    for (const key of Object.keys(raw)) {
      if (!allowedKeys.has(key)) {
        throw new AppearanceValidationError(
          "APPEARANCE_VALIDATION_ERROR",
          `Unexpected field: ${key}`,
        );
      }
    }
    if (!isAppearanceUuid(raw.target_revision_id)) {
      throw new AppearanceValidationError(
        "APPEARANCE_VALIDATION_ERROR",
        "Invalid target_revision_id",
      );
    }
    return {
      action,
      expected_version,
      target_revision_id: raw.target_revision_id.trim().toLowerCase(),
    };
  }

  throw new AppearanceValidationError(
    "APPEARANCE_VALIDATION_ERROR",
    "Invalid branding action",
  );
}

export function validateSaveThemeSettingsBody(raw: unknown): SaveThemeSettingsBody {
  if (!isPlainRecord(raw)) {
    throw new AppearanceValidationError("INVALID_JSON", "Request body must be an object");
  }
  if (containsForbiddenAuthorityKey(raw)) {
    throw new AppearanceValidationError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }

  const allowedKeys = new Set([
    "expected_version",
    "layout_id",
    "default_theme_id",
    "enabled_theme_ids",
    "allow_user_theme_override",
    "allow_user_layout_override",
  ]);
  for (const key of Object.keys(raw)) {
    if (!allowedKeys.has(key)) {
      throw new AppearanceValidationError(
        "APPEARANCE_VALIDATION_ERROR",
        `Unexpected field: ${key}`,
      );
    }
  }

  const expected_version = validatePositiveVersion(raw.expected_version);

  let layout_id: BiLayoutId = DEFAULT_BI_LAYOUT_ID;
  if (raw.layout_id !== undefined) {
    if (!isBiLayoutId(raw.layout_id)) {
      throw new AppearanceValidationError(
        "APPEARANCE_VALIDATION_ERROR",
        "Invalid layout_id",
      );
    }
    layout_id = raw.layout_id;
  }

  if (!Array.isArray(raw.enabled_theme_ids) || raw.enabled_theme_ids.length === 0) {
    throw new AppearanceValidationError(
      "APPEARANCE_VALIDATION_ERROR",
      "enabled_theme_ids must be a non-empty array",
    );
  }

  const dedupedEnabled: string[] = [];
  const seen = new Set<string>();
  for (const item of raw.enabled_theme_ids) {
    if (!isCanonicalThemeId(item) && !isValidSkinId(item)) {
      throw new AppearanceValidationError(
        "APPEARANCE_VALIDATION_ERROR",
        "Invalid theme id in enabled_theme_ids",
      );
    }
    if (!seen.has(item)) {
      seen.add(item);
      dedupedEnabled.push(item);
    }
  }

  if (
    typeof raw.default_theme_id !== "string" ||
    (!isCanonicalThemeId(raw.default_theme_id) && !isValidSkinId(raw.default_theme_id)) ||
    !seen.has(raw.default_theme_id)
  ) {
    throw new AppearanceValidationError(
      "APPEARANCE_VALIDATION_ERROR",
      "default_theme_id must be one of enabled_theme_ids",
    );
  }

  if (typeof raw.allow_user_theme_override !== "boolean") {
    throw new AppearanceValidationError(
      "APPEARANCE_VALIDATION_ERROR",
      "allow_user_theme_override must be boolean",
    );
  }

  let allow_user_layout_override: boolean | undefined;
  if (raw.allow_user_layout_override !== undefined) {
    if (typeof raw.allow_user_layout_override !== "boolean") {
      throw new AppearanceValidationError(
        "APPEARANCE_VALIDATION_ERROR",
        "allow_user_layout_override must be boolean",
      );
    }
    allow_user_layout_override = raw.allow_user_layout_override;
  }

  return {
    expected_version,
    layout_id,
    default_theme_id: raw.default_theme_id,
    enabled_theme_ids: dedupedEnabled,
    allow_user_theme_override: raw.allow_user_theme_override,
    ...(allow_user_layout_override !== undefined
      ? { allow_user_layout_override }
      : {}),
  };
}

function readPositiveInt(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1
    ? value
    : fallback;
}

function projectSkinsList(
  rawSkins: unknown,
  buildUrl: (assetId: string, sha256?: string | null) => string,
): InstalledSkinPackagePublic[] {
  if (!Array.isArray(rawSkins)) {
    return [];
  }
  const projected: InstalledSkinPackagePublic[] = [];

  for (const item of rawSkins) {
    if (!isPlainRecord(item)) continue;
    if (!isValidSkinId(item.skin_id)) continue;
    if (item.schema_version !== 1) continue;
    if (typeof item.name !== "string" || item.name.trim().length === 0) continue;
    if (!Array.isArray(item.supported_layouts)) continue;

    const supportedLayouts: BiLayoutId[] = [];
    for (const layout of item.supported_layouts) {
      if (isBiLayoutId(layout) && !supportedLayouts.includes(layout)) {
        supportedLayouts.push(layout);
      }
    }
    if (supportedLayouts.length === 0) continue;

    if (!isPlainRecord(item.tokens)) continue;
    let lightTokens;
    let darkTokens;
    try {
      lightTokens = validateSkinModeTokens(item.tokens.light, "light");
      darkTokens = validateSkinModeTokens(item.tokens.dark, "dark");
    } catch {
      continue;
    }

    const backgroundAssetId = isAppearanceUuid(item.background_asset_id)
      ? item.background_asset_id.trim().toLowerCase()
      : null;
    const backgroundSha256 =
      typeof item.background_sha256 === "string" ? item.background_sha256 : null;

    projected.push({
      skinId: item.skin_id,
      schemaVersion: 1,
      name: item.name.trim(),
      supportedLayouts,
      tokens: {
        light: lightTokens,
        dark: darkTokens,
      },
      backgroundAssetId,
      backgroundUrl: backgroundAssetId
        ? buildUrl(backgroundAssetId, backgroundSha256)
        : null,
      enabled: item.enabled === true,
      createdAt:
        typeof item.created_at === "string"
          ? item.created_at
          : new Date(0).toISOString(),
    });
  }

  return projected;
}

export function projectPublicAppearance(raw: unknown): PublicOrgAppearance | null {
  if (!isPlainRecord(raw)) return null;
  if (!isPlainRecord(raw.branding) || !isPlainRecord(raw.theme)) {
    return null;
  }

  const b = raw.branding;
  const t = raw.theme;

  const brandName = readNonEmptyString(b.brand_name, DEFAULT_BI_BRAND_NAME);
  const shortName = readNonEmptyString(b.short_name, DEFAULT_BI_SHORT_NAME);
  const companyLegalName = readNonEmptyString(
    b.company_legal_name,
    DEFAULT_BI_COMPANY_LEGAL_NAME,
  );
  const supportHotline =
    typeof b.support_hotline === "string"
      ? b.support_hotline.trim()
      : DEFAULT_BI_SUPPORT_HOTLINE;
  const appTitle = readNonEmptyString(b.app_title, DEFAULT_BI_APP_TITLE);

  const logoAssetId = isAppearanceUuid(b.logo_asset_id)
    ? b.logo_asset_id.trim().toLowerCase()
    : null;
  const faviconAssetId = isAppearanceUuid(b.favicon_asset_id)
    ? b.favicon_asset_id.trim().toLowerCase()
    : null;

  const logoSha256 = typeof b.logo_sha256 === "string" ? b.logo_sha256 : null;
  const faviconSha256 = typeof b.favicon_sha256 === "string" ? b.favicon_sha256 : null;

  const skins = projectSkinsList(raw.skins, buildBrandingAssetUrl).filter(
    (skin) => skin.enabled,
  );
  const enabledSkinIds = new Set(skins.map((skin) => skin.skinId));

  const rawEnabled = Array.isArray(t.enabled_theme_ids)
    ? t.enabled_theme_ids.filter(
        (id): id is string =>
          typeof id === "string" &&
          (isCanonicalThemeId(id) || enabledSkinIds.has(id)),
      )
    : [];
  const enabledThemeIdsBase: string[] =
    rawEnabled.length > 0 ? Array.from(new Set(rawEnabled)) : [...CANONICAL_THEME_IDS];

  const resolvedLayoutAndTheme = resolveSafeLayoutAndTheme(
    {
      layoutId: t.layout_id,
      defaultThemeId: t.default_theme_id,
      enabledThemeIds: enabledThemeIdsBase,
    },
    skins,
  );

  const enabledThemeIds = enabledThemeIdsBase.includes(
    resolvedLayoutAndTheme.defaultThemeId,
  )
    ? enabledThemeIdsBase
    : [resolvedLayoutAndTheme.defaultThemeId, ...enabledThemeIdsBase];

  const allowUserThemeOverride =
    typeof t.allow_user_theme_override === "boolean"
      ? t.allow_user_theme_override
      : true;
  const allowUserLayoutOverride =
    typeof t.allow_user_layout_override === "boolean"
      ? t.allow_user_layout_override
      : true;

  return {
    branding: {
      brandName,
      shortName,
      companyLegalName,
      supportHotline,
      appTitle,
      logoUrl: logoAssetId
        ? buildBrandingAssetUrl(logoAssetId, logoSha256)
        : DEFAULT_BI_LOGO_SRC,
      faviconUrl: faviconAssetId
        ? buildBrandingAssetUrl(faviconAssetId, faviconSha256)
        : DEFAULT_BI_FAVICON_SRC,
      logoAssetId,
      faviconAssetId,
      revisionNumber: readPositiveInt(b.revision_number, 1),
      version: readPositiveInt(b.version, 1),
    },
    theme: {
      layoutId: resolvedLayoutAndTheme.layoutId,
      defaultThemeId: resolvedLayoutAndTheme.defaultThemeId,
      enabledThemeIds,
      allowUserThemeOverride,
      allowUserLayoutOverride,
      version: readPositiveInt(t.version, 1),
    },
    skins,
  };
}

export function projectAdminAppearancePayload(
  raw: unknown,
): AdminAppearanceSettingsPayload | null {
  const base = projectPublicAppearance(raw);
  if (!base || !isPlainRecord(raw)) return null;

  const rawRevisions = Array.isArray(raw.revisions) ? raw.revisions : [];
  const revisions: BrandingRevisionSummary[] = [];

  for (const item of rawRevisions) {
    if (!isPlainRecord(item) || !isAppearanceUuid(item.revision_id)) {
      continue;
    }
    const logoAssetId = isAppearanceUuid(item.logo_asset_id)
      ? item.logo_asset_id.trim().toLowerCase()
      : null;
    const faviconAssetId = isAppearanceUuid(item.favicon_asset_id)
      ? item.favicon_asset_id.trim().toLowerCase()
      : null;
    const logoSha256 =
      typeof item.logo_sha256 === "string" ? item.logo_sha256 : null;
    const faviconSha256 =
      typeof item.favicon_sha256 === "string" ? item.favicon_sha256 : null;

    revisions.push({
      revisionId: item.revision_id.trim().toLowerCase(),
      revisionNumber: readPositiveInt(item.revision_number, 1),
      brandName:
        typeof item.brand_name === "string"
          ? item.brand_name
          : DEFAULT_BI_BRAND_NAME,
      shortName: readNonEmptyString(item.short_name, DEFAULT_BI_SHORT_NAME),
      companyLegalName: readNonEmptyString(
        item.company_legal_name,
        DEFAULT_BI_COMPANY_LEGAL_NAME,
      ),
      supportHotline:
        typeof item.support_hotline === "string"
          ? item.support_hotline.trim()
          : DEFAULT_BI_SUPPORT_HOTLINE,
      appTitle:
        typeof item.app_title === "string"
          ? item.app_title
          : DEFAULT_BI_APP_TITLE,
      logoAssetId,
      faviconAssetId,
      logoUrl: logoAssetId
        ? buildAdminBrandingAssetUrl(logoAssetId, logoSha256)
        : DEFAULT_BI_LOGO_SRC,
      faviconUrl: faviconAssetId
        ? buildAdminBrandingAssetUrl(faviconAssetId, faviconSha256)
        : DEFAULT_BI_FAVICON_SRC,
      sourceRevisionId: isAppearanceUuid(item.source_revision_id)
        ? item.source_revision_id.trim().toLowerCase()
        : null,
      createdBy: isAppearanceUuid(item.created_by)
        ? item.created_by.trim().toLowerCase()
        : null,
      createdByName:
        typeof item.created_by_name === "string" && item.created_by_name.trim() !== ""
          ? item.created_by_name.trim()
          : null,
      createdAt:
        typeof item.created_at === "string" ? item.created_at : new Date(0).toISOString(),
      isActive: item.is_active === true,
    });
  }

  const skins = projectSkinsList(raw.skins, buildAdminBrandingAssetUrl);

  return {
    branding: base.branding,
    theme: base.theme,
    revisions,
    skins,
  };
}

export function projectStoredAssetRecord(
  raw: unknown,
): StoredBrandingAssetRecord | null {
  if (!isPlainRecord(raw)) return null;
  if (
    !isAppearanceUuid(raw.asset_id) ||
    (raw.kind !== "logo" &&
      raw.kind !== "favicon" &&
      raw.kind !== "skin_raster" &&
      raw.kind !== "portal_logo") ||
    typeof raw.object_key !== "string" ||
    raw.object_key.trim() === "" ||
    (raw.mime_type !== "image/png" &&
      raw.mime_type !== "image/webp" &&
      raw.mime_type !== "image/x-icon") ||
    typeof raw.byte_size !== "number" ||
    !Number.isSafeInteger(raw.byte_size) ||
    raw.byte_size < 1 ||
    typeof raw.sha256 !== "string" ||
    !SHA256_PATTERN.test(raw.sha256.trim())
  ) {
    return null;
  }

  return {
    assetId: raw.asset_id.trim().toLowerCase(),
    kind: raw.kind,
    objectKey: raw.object_key,
    mimeType: raw.mime_type,
    byteSize: raw.byte_size,
    width:
      typeof raw.width === "number" && Number.isSafeInteger(raw.width)
        ? raw.width
        : null,
    height:
      typeof raw.height === "number" && Number.isSafeInteger(raw.height)
        ? raw.height
        : null,
    sha256: raw.sha256.trim().toLowerCase(),
  };
}

function isValidPreferenceThemeOrSkinId(value: unknown): value is string {
  if (typeof value !== "string" || CONTROL_CHAR_PATTERN.test(value)) {
    return false;
  }
  const trimmed = value.trim();
  return (
    trimmed.length >= 1 &&
    trimmed.length <= 64 &&
    (isCanonicalThemeId(trimmed) || isValidSkinId(trimmed))
  );
}

export function validateSaveUserPreferencesBody(
  raw: unknown,
): UserAppearancePreferences {
  if (!isPlainRecord(raw)) {
    throw new AppearanceValidationError(
      "INVALID_JSON",
      "Request body must be an object",
    );
  }
  if (containsForbiddenAuthorityKey(raw)) {
    throw new AppearanceValidationError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }

  const allowedKeys = new Set([
    "layout_preference",
    "color_mode_preference",
    "theme_id",
    "hidden_theme_ids",
  ]);
  for (const key of Object.keys(raw)) {
    if (!allowedKeys.has(key)) {
      throw new AppearanceValidationError(
        "APPEARANCE_VALIDATION_ERROR",
        `Unexpected field: ${key}`,
      );
    }
  }

  if (
    raw.layout_preference !== "system" &&
    raw.layout_preference !== "topnav" &&
    raw.layout_preference !== "sidebar"
  ) {
    throw new AppearanceValidationError(
      "APPEARANCE_VALIDATION_ERROR",
      "Invalid layout_preference",
    );
  }

  if (
    raw.color_mode_preference !== "system" &&
    raw.color_mode_preference !== "light" &&
    raw.color_mode_preference !== "dark"
  ) {
    throw new AppearanceValidationError(
      "APPEARANCE_VALIDATION_ERROR",
      "Invalid color_mode_preference",
    );
  }

  let themeId: string | null = null;
  if (raw.theme_id !== null && raw.theme_id !== undefined) {
    if (!isValidPreferenceThemeOrSkinId(raw.theme_id)) {
      throw new AppearanceValidationError(
        "APPEARANCE_VALIDATION_ERROR",
        "Invalid theme_id",
      );
    }
    themeId = raw.theme_id.trim();
  }

  if (
    !Array.isArray(raw.hidden_theme_ids) ||
    raw.hidden_theme_ids.length > USER_HIDDEN_THEMES_MAX_COUNT
  ) {
    throw new AppearanceValidationError(
      "APPEARANCE_VALIDATION_ERROR",
      "Invalid hidden_theme_ids",
    );
  }

  const hiddenThemeIds: string[] = [];
  const seen = new Set<string>();
  for (const item of raw.hidden_theme_ids) {
    if (!isValidPreferenceThemeOrSkinId(item)) {
      throw new AppearanceValidationError(
        "APPEARANCE_VALIDATION_ERROR",
        "Invalid item in hidden_theme_ids",
      );
    }
    const normalized = item.trim();
    if (themeId !== null && normalized === themeId) {
      continue;
    }
    if (!seen.has(normalized)) {
      seen.add(normalized);
      hiddenThemeIds.push(normalized);
    }
  }

  return {
    layoutPreference: raw.layout_preference,
    colorModePreference: raw.color_mode_preference,
    themeId,
    hiddenThemeIds,
  };
}

export function projectUserAppearancePreferences(
  raw: unknown,
): UserAppearancePreferences | null {
  if (!isPlainRecord(raw)) return null;

  const layoutPreference = parseLayoutPrefCookie(
    typeof raw.layout_preference === "string" ? raw.layout_preference : null,
  );
  const colorModePreference = parseColorModePrefCookie(
    typeof raw.color_mode_preference === "string"
      ? raw.color_mode_preference
      : null,
  );
  const themeId = isValidPreferenceThemeOrSkinId(raw.theme_id)
    ? raw.theme_id.trim()
    : null;

  const hiddenThemeIds: string[] = [];
  if (Array.isArray(raw.hidden_theme_ids)) {
    const seen = new Set<string>();
    for (const item of raw.hidden_theme_ids) {
      if (!isValidPreferenceThemeOrSkinId(item)) continue;
      const normalized = item.trim();
      if (themeId !== null && normalized === themeId) continue;
      if (!seen.has(normalized)) {
        seen.add(normalized);
        hiddenThemeIds.push(normalized);
        if (hiddenThemeIds.length >= USER_HIDDEN_THEMES_MAX_COUNT) break;
      }
    }
  }

  return {
    layoutPreference,
    colorModePreference,
    themeId,
    hiddenThemeIds,
  };
}
