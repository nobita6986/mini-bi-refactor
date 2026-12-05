/**
 * Canonical contract for Web BI Appearance, Branding, Layout & Skin Packages (PR 2 + PR 3).
 *
 * Pure module (zero `server-only`, zero React imports) so both Server/Client
 * components and Node `--test` suites can share defaults, types, and validators.
 */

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
export const DEFAULT_BI_APP_TITLE = "Hệ thống báo cáo HRP";
export const DEFAULT_BI_LOGO_SRC = "/brand/hrpartner-logo.png";
export const DEFAULT_BI_FAVICON_SRC = "/favicon.ico";

export const BRAND_NAME_MAX_LENGTH = 80;
export const APP_TITLE_MAX_LENGTH = 120;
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
};

export const DEFAULT_THEME_POLICY: OrgThemePolicyPublic = {
  layoutId: DEFAULT_BI_LAYOUT_ID,
  defaultThemeId: "hr-partner",
  enabledThemeIds: [...CANONICAL_THEME_IDS],
  allowUserThemeOverride: true,
  version: 1,
};

export const DEFAULT_ORG_BRANDING_PUBLIC: OrgBrandingPublic = {
  brandName: DEFAULT_BI_BRAND_NAME,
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

export function validateBrandName(value: unknown): string {
  if (typeof value !== "string") {
    throw new AppearanceValidationError(
      "APPEARANCE_VALIDATION_ERROR",
      "brand_name must be a string",
    );
  }
  const trimmed = value.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > BRAND_NAME_MAX_LENGTH ||
    CONTROL_CHAR_PATTERN.test(trimmed)
  ) {
    throw new AppearanceValidationError(
      "APPEARANCE_VALIDATION_ERROR",
      "Invalid brand_name",
    );
  }
  return trimmed;
}

export function validateAppTitle(value: unknown): string {
  if (typeof value !== "string") {
    throw new AppearanceValidationError(
      "APPEARANCE_VALIDATION_ERROR",
      "app_title must be a string",
    );
  }
  const trimmed = value.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > APP_TITLE_MAX_LENGTH ||
    CONTROL_CHAR_PATTERN.test(trimmed)
  ) {
    throw new AppearanceValidationError(
      "APPEARANCE_VALIDATION_ERROR",
      "Invalid app_title",
    );
  }
  return trimmed;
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

  return {
    expected_version,
    layout_id,
    default_theme_id: raw.default_theme_id,
    enabled_theme_ids: dedupedEnabled,
    allow_user_theme_override: raw.allow_user_theme_override,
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

  const brandName =
    typeof b.brand_name === "string" && b.brand_name.trim().length > 0
      ? b.brand_name.trim()
      : DEFAULT_BI_BRAND_NAME;
  const appTitle =
    typeof b.app_title === "string" && b.app_title.trim().length > 0
      ? b.app_title.trim()
      : DEFAULT_BI_APP_TITLE;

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

  return {
    branding: {
      brandName,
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
