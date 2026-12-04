/**
 * Canonical contract for Web BI Appearance & Branding (PR 2).
 *
 * Pure module (zero `server-only`, zero React imports) so both Server/Client
 * components and Node `--test` suites can share defaults, types, and validators.
 */

export const DEFAULT_BI_BRAND_NAME = "HRPartner";
export const DEFAULT_BI_APP_TITLE = "Hệ thống báo cáo HRP";
export const DEFAULT_BI_LOGO_SRC = "/brand/hrpartner-logo.png";
export const DEFAULT_BI_FAVICON_SRC = "/favicon.ico";

export const CANONICAL_THEME_IDS = [
  "hr-partner",
  "royal-navy",
  "ocean-trust",
  "emerald-growth",
  "violet-future",
  "executive-gold",
] as const;

export type CanonicalThemeId = (typeof CANONICAL_THEME_IDS)[number];

export const BRAND_NAME_MAX_LENGTH = 80;
export const APP_TITLE_MAX_LENGTH = 120;
export const LOGO_MAX_BYTES = 2 * 1024 * 1024;
export const FAVICON_MAX_BYTES = 512 * 1024;
export const LOGO_MIN_DIMENSION = 16;
export const LOGO_MAX_DIMENSION = 4096;
export const FAVICON_PNG_MIN_DIMENSION = 16;
export const FAVICON_PNG_MAX_DIMENSION = 512;
export const FAVICON_ICO_MIN_DIMENSION = 16;
export const FAVICON_ICO_MAX_DIMENSION = 256;
export const FAVICON_ICO_MAX_IMAGES = 32;
export const APPEARANCE_JSON_MAX_BODY_BYTES = 8192;
export const APPEARANCE_REVISIONS_HISTORY_LIMIT = 20;

export type BrandingAssetKind = "logo" | "favicon";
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
  defaultThemeId: string;
  enabledThemeIds: readonly string[];
  allowUserThemeOverride: boolean;
  version: number;
};

export type PublicOrgAppearance = {
  branding: OrgBrandingPublic;
  theme: OrgThemePolicyPublic;
};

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

export type BrandingMutationBody = ApplyBrandingBody | RestoreBrandingBody;

export type SaveThemeSettingsBody = {
  expected_version: number;
  default_theme_id: CanonicalThemeId;
  enabled_theme_ids: CanonicalThemeId[];
  allow_user_theme_override: boolean;
};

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
  "ORG_BRANDING_VERSION_CONFLICT",
  "ORG_THEME_VERSION_CONFLICT",
  "BRANDING_STORAGE_UNAVAILABLE",
  "APPEARANCE_UNAVAILABLE",
  "NOT_FOUND",
] as const;

export type AppearanceErrorCode = (typeof APPEARANCE_ERROR_CODES)[number];

export const DEFAULT_THEME_POLICY: OrgThemePolicyPublic = {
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
};

const CANONICAL_THEME_SET = new Set<string>(CANONICAL_THEME_IDS);
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CONTROL_CHAR_PATTERN = /[\x00-\x1f\x7f]/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/i;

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
    case "NOT_FOUND":
      return 404;
    case "ORG_BRANDING_VERSION_CONFLICT":
    case "ORG_THEME_VERSION_CONFLICT":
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
    default:
      return 400;
  }
}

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

  if (action === "restore") {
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
      action: "restore",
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

  if (!Array.isArray(raw.enabled_theme_ids) || raw.enabled_theme_ids.length === 0) {
    throw new AppearanceValidationError(
      "APPEARANCE_VALIDATION_ERROR",
      "enabled_theme_ids must be a non-empty array",
    );
  }

  const dedupedEnabled: CanonicalThemeId[] = [];
  const seen = new Set<string>();
  for (const item of raw.enabled_theme_ids) {
    if (!isCanonicalThemeId(item)) {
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

  if (!isCanonicalThemeId(raw.default_theme_id) || !seen.has(raw.default_theme_id)) {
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

  const rawEnabled = Array.isArray(t.enabled_theme_ids)
    ? t.enabled_theme_ids.filter(isCanonicalThemeId)
    : [];
  const enabledThemeIds: CanonicalThemeId[] =
    rawEnabled.length > 0 ? Array.from(new Set(rawEnabled)) : [...CANONICAL_THEME_IDS];

  const rawDefault = t.default_theme_id;
  const defaultThemeId =
    isCanonicalThemeId(rawDefault) && enabledThemeIds.includes(rawDefault)
      ? rawDefault
      : enabledThemeIds[0];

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
      defaultThemeId,
      enabledThemeIds,
      allowUserThemeOverride,
      version: readPositiveInt(t.version, 1),
    },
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

  return {
    branding: base.branding,
    theme: base.theme,
    revisions,
  };
}

export function projectStoredAssetRecord(
  raw: unknown,
): StoredBrandingAssetRecord | null {
  if (!isPlainRecord(raw)) return null;
  if (
    !isAppearanceUuid(raw.asset_id) ||
    (raw.kind !== "logo" && raw.kind !== "favicon") ||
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
