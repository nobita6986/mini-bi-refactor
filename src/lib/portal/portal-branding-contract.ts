/**
 * Canonical contract for Public Jobs Portal independent branding.
 *
 * Pure module (zero `server-only`, zero React imports) so both Server/Client
 * components and Node `--test` suites can share defaults, types, and validators.
 */

import {
  DEFAULT_BI_BRAND_NAME,
  DEFAULT_BI_SUPPORT_HOTLINE,
  SUPPORT_HOTLINE_MAX_LENGTH,
  buildAdminBrandingAssetUrl,
  buildBrandingAssetUrl,
  containsForbiddenAuthorityKey,
  isAppearanceUuid,
  isPlainRecord,
  validatePositiveVersion,
} from "../appearance/contract.ts";
import { CONTROL_CHAR_PATTERN } from "../appearance/skin-package-contract.ts";
import { JOB_PORTAL_NAME } from "./brand.ts";

export const DEFAULT_PORTAL_BRAND_NAME = JOB_PORTAL_NAME;
export const DEFAULT_PORTAL_APP_TITLE = JOB_PORTAL_NAME;
export const DEFAULT_PORTAL_LOGIN_TITLE = "Đăng nhập — HRPartner";
export const DEFAULT_PORTAL_SLOGAN = "Bản đồ 3D Khu công nghiệp & Nhà máy";
export const DEFAULT_PORTAL_SUPPORT_HOTLINE = DEFAULT_BI_SUPPORT_HOTLINE;
export const DEFAULT_PORTAL_LOGO_SRC = "/brand/hrpartner-logo.png";
export const DEFAULT_PORTAL_REVISION_ID = "00000000-0000-4000-8000-000000000101";

export const PORTAL_BRAND_NAME_MAX_LENGTH = 80;
export const PORTAL_APP_TITLE_MAX_LENGTH = 120;
export const PORTAL_SLOGAN_MAX_LENGTH = 160;
export const PORTAL_SUPPORT_HOTLINE_MAX_LENGTH = SUPPORT_HOTLINE_MAX_LENGTH;
export const PORTAL_BRANDING_JSON_MAX_BODY_BYTES = 8192;
export const PORTAL_BRANDING_REVISIONS_HISTORY_LIMIT = 20;

export const PORTAL_BRANDING_ERROR_CODES = [
  "UNAUTHENTICATED",
  "ACTOR_NOT_AVAILABLE",
  "FORBIDDEN",
  "CSRF_REJECTED",
  "CLIENT_AUTHORITY_FIELD_FORBIDDEN",
  "CONTENT_TYPE_INVALID",
  "BODY_TOO_LARGE",
  "INVALID_JSON",
  "PORTAL_BRANDING_VALIDATION_ERROR",
  "PORTAL_BRANDING_ASSET_INVALID",
  "PORTAL_BRANDING_ASSET_NOT_FOUND",
  "PORTAL_BRANDING_REVISION_NOT_FOUND",
  "PORTAL_BRANDING_REVISION_ACTIVE",
  "PORTAL_BRANDING_VERSION_CONFLICT",
  "PORTAL_BRANDING_UNAVAILABLE",
] as const;

export type PortalBrandingErrorCode =
  (typeof PORTAL_BRANDING_ERROR_CODES)[number];

export function portalBrandingHttpStatusForError(
  code: PortalBrandingErrorCode,
): number {
  switch (code) {
    case "UNAUTHENTICATED":
      return 401;
    case "ACTOR_NOT_AVAILABLE":
    case "FORBIDDEN":
    case "CSRF_REJECTED":
      return 403;
    case "PORTAL_BRANDING_ASSET_NOT_FOUND":
    case "PORTAL_BRANDING_REVISION_NOT_FOUND":
      return 404;
    case "PORTAL_BRANDING_REVISION_ACTIVE":
    case "PORTAL_BRANDING_VERSION_CONFLICT":
      return 409;
    case "BODY_TOO_LARGE":
      return 413;
    case "CONTENT_TYPE_INVALID":
      return 415;
    case "PORTAL_BRANDING_UNAVAILABLE":
      return 503;
    case "CLIENT_AUTHORITY_FIELD_FORBIDDEN":
    case "INVALID_JSON":
    case "PORTAL_BRANDING_VALIDATION_ERROR":
    case "PORTAL_BRANDING_ASSET_INVALID":
    default:
      return 400;
  }
}

export function portalBrandingMessageForError(
  code: PortalBrandingErrorCode,
  currentVersion?: number,
): string {
  switch (code) {
    case "UNAUTHENTICATED":
      return "Vui lòng đăng nhập để tiếp tục.";
    case "ACTOR_NOT_AVAILABLE":
      return "Tài khoản quản trị hiện không khả dụng.";
    case "FORBIDDEN":
      return "Bạn không có quyền quản lý thương hiệu cổng Việc làm.";
    case "CSRF_REJECTED":
      return "Yêu cầu không hợp lệ do kiểm tra nguồn gốc (CSRF).";
    case "CLIENT_AUTHORITY_FIELD_FORBIDDEN":
      return "Yêu cầu chứa trường phân quyền không được phép.";
    case "CONTENT_TYPE_INVALID":
      return "Định dạng dữ liệu gửi lên không hợp lệ.";
    case "BODY_TOO_LARGE":
      return "Dữ liệu gửi lên vượt quá giới hạn cho phép.";
    case "INVALID_JSON":
      return "Dữ liệu JSON không hợp lệ.";
    case "PORTAL_BRANDING_ASSET_INVALID":
      return "Logo cổng Việc làm không hợp lệ (chỉ chấp nhận tài sản portal_logo PNG/WebP).";
    case "PORTAL_BRANDING_ASSET_NOT_FOUND":
      return "Không tìm thấy logo đã chọn.";
    case "PORTAL_BRANDING_REVISION_NOT_FOUND":
      return "Không tìm thấy phiên bản thương hiệu.";
    case "PORTAL_BRANDING_REVISION_ACTIVE":
      return "Không thể xóa phiên bản đang áp dụng.";
    case "PORTAL_BRANDING_VERSION_CONFLICT":
      return currentVersion !== undefined
        ? `Cấu hình đã được cập nhật bởi quản trị viên khác (phiên bản hiện tại: v${currentVersion}). Vui lòng tải bản mới nhất trước khi áp dụng.`
        : "Cấu hình đã được cập nhật bởi quản trị viên khác. Vui lòng tải bản mới nhất.";
    case "PORTAL_BRANDING_UNAVAILABLE":
      return "Hệ thống cấu hình thương hiệu cổng Việc làm tạm thời không khả dụng.";
    case "PORTAL_BRANDING_VALIDATION_ERROR":
    default:
      return "Dữ liệu cấu hình thương hiệu cổng Việc làm không hợp lệ.";
  }
}

export class PortalBrandingValidationError extends Error {
  readonly code: PortalBrandingErrorCode;
  readonly status: number;

  constructor(
    code: PortalBrandingErrorCode,
    message?: string,
    status?: number,
  ) {
    super(message ?? portalBrandingMessageForError(code));
    this.name = "PortalBrandingValidationError";
    this.code = code;
    this.status = status ?? portalBrandingHttpStatusForError(code);
  }
}

export type PublicPortalBranding = {
  brandName: string;
  appTitle: string;
  slogan: string;
  supportHotline: string;
  logoUrl: string;
  logoAssetId: string | null;
  logoSha256: string | null;
  revisionId: string;
  revisionNumber: number;
  version: number;
  isDefault: boolean;
};

export type PortalBrandingRevisionSummary = {
  revisionId: string;
  revisionNumber: number;
  brandName: string;
  appTitle: string;
  slogan: string;
  supportHotline: string;
  logoAssetId: string | null;
  logoSha256: string | null;
  logoUrl: string;
  sourceRevisionId: string | null;
  createdBy: string | null;
  createdByName: string | null;
  createdAt: string;
  isActive: boolean;
  isDefault: boolean;
};

export type AdminPortalBrandingSettingsPayload = {
  active: PublicPortalBranding;
  defaultRevisionId: string | null;
  revisions: PortalBrandingRevisionSummary[];
};

export type ApplyPortalBrandingBody = {
  action: "apply";
  expected_version: number;
  brand_name: string;
  app_title: string;
  slogan: string;
  support_hotline?: string;
  logo_asset_id: string | null;
};

export type RestorePortalBrandingBody = {
  action: "restore";
  expected_version: number;
  target_revision_id: string;
};

type DeletePortalBrandingBody = {
  action: "delete";
  expected_version: number;
  target_revision_id: string;
};

export type PortalBrandingMutationBody =
  | ApplyPortalBrandingBody
  | RestorePortalBrandingBody
  | DeletePortalBrandingBody;

export const DEFAULT_PORTAL_BRANDING: PublicPortalBranding = {
  brandName: DEFAULT_PORTAL_BRAND_NAME,
  appTitle: DEFAULT_PORTAL_APP_TITLE,
  slogan: DEFAULT_PORTAL_SLOGAN,
  supportHotline: DEFAULT_PORTAL_SUPPORT_HOTLINE,
  logoUrl: DEFAULT_PORTAL_LOGO_SRC,
  logoAssetId: null,
  logoSha256: null,
  revisionId: DEFAULT_PORTAL_REVISION_ID,
  revisionNumber: 1,
  version: 1,
  isDefault: true,
};

const SHA256_PATTERN = /^[0-9a-f]{64}$/i;

export function buildPortalLoginTitle(brandName?: string): string {
  const name =
    typeof brandName === "string" && brandName.trim().length > 0
      ? brandName.trim()
      : DEFAULT_BI_BRAND_NAME;
  return `Đăng nhập — ${name}`;
}

export function resolvePortalLoginDocumentTitle(
  branding: PublicPortalBranding,
): string {
  if (branding.isDefault) {
    return DEFAULT_PORTAL_LOGIN_TITLE;
  }
  return buildPortalLoginTitle(branding.appTitle);
}

function validateBoundedText(
  value: unknown,
  fieldName: string,
  maxLength: number,
  minLength = 1,
): string {
  if (typeof value !== "string") {
    throw new PortalBrandingValidationError(
      "PORTAL_BRANDING_VALIDATION_ERROR",
      `${fieldName} must be a string`,
    );
  }
  const trimmed = value.trim();
  if (
    trimmed.length < minLength ||
    trimmed.length > maxLength ||
    CONTROL_CHAR_PATTERN.test(trimmed)
  ) {
    throw new PortalBrandingValidationError(
      "PORTAL_BRANDING_VALIDATION_ERROR",
      `Invalid ${fieldName}`,
    );
  }
  return trimmed;
}

export function validatePortalBrandName(value: unknown): string {
  return validateBoundedText(
    value,
    "brand_name",
    PORTAL_BRAND_NAME_MAX_LENGTH,
  );
}

export function validatePortalAppTitle(value: unknown): string {
  return validateBoundedText(value, "app_title", PORTAL_APP_TITLE_MAX_LENGTH);
}

export function validatePortalSlogan(value: unknown): string {
  return validateBoundedText(value, "slogan", PORTAL_SLOGAN_MAX_LENGTH);
}

export function validatePortalSupportHotline(value: unknown): string {
  return validateBoundedText(
    value,
    "support_hotline",
    PORTAL_SUPPORT_HOTLINE_MAX_LENGTH,
    0,
  );
}

function validatePortalVersion(value: unknown): number {
  try {
    return validatePositiveVersion(value);
  } catch {
    throw new PortalBrandingValidationError(
      "PORTAL_BRANDING_VALIDATION_ERROR",
      "Invalid expected_version",
    );
  }
}

function validateNullableAssetId(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (!isAppearanceUuid(value)) {
    throw new PortalBrandingValidationError(
      "PORTAL_BRANDING_VALIDATION_ERROR",
      "Invalid logo_asset_id",
    );
  }
  return value.trim().toLowerCase();
}

export function validatePortalBrandingMutationBody(
  raw: unknown,
): PortalBrandingMutationBody {
  if (!isPlainRecord(raw)) {
    throw new PortalBrandingValidationError(
      "INVALID_JSON",
      "Request body must be an object",
    );
  }
  if (containsForbiddenAuthorityKey(raw)) {
    throw new PortalBrandingValidationError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }

  const action = raw.action;
  const expected_version = validatePortalVersion(raw.expected_version);

  if (action === "apply") {
    const allowedKeys = new Set([
      "action",
      "expected_version",
      "brand_name",
      "app_title",
      "slogan",
      "support_hotline",
      "logo_asset_id",
    ]);
    for (const key of Object.keys(raw)) {
      if (!allowedKeys.has(key)) {
        throw new PortalBrandingValidationError(
          "PORTAL_BRANDING_VALIDATION_ERROR",
          `Unexpected field: ${key}`,
        );
      }
    }
    return {
      action: "apply",
      expected_version,
      brand_name: validatePortalBrandName(raw.brand_name),
      app_title: validatePortalAppTitle(raw.app_title),
      slogan: validatePortalSlogan(raw.slogan),
      ...(raw.support_hotline !== undefined
        ? { support_hotline: validatePortalSupportHotline(raw.support_hotline) }
        : {}),
      logo_asset_id: validateNullableAssetId(raw.logo_asset_id),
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
        throw new PortalBrandingValidationError(
          "PORTAL_BRANDING_VALIDATION_ERROR",
          `Unexpected field: ${key}`,
        );
      }
    }
    if (!isAppearanceUuid(raw.target_revision_id)) {
      throw new PortalBrandingValidationError(
        "PORTAL_BRANDING_VALIDATION_ERROR",
        "Invalid target_revision_id",
      );
    }
    return {
      action,
      expected_version,
      target_revision_id: raw.target_revision_id.trim().toLowerCase(),
    };
  }

  throw new PortalBrandingValidationError(
    "PORTAL_BRANDING_VALIDATION_ERROR",
    "Invalid portal branding action",
  );
}

function readPositiveInt(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1
    ? value
    : fallback;
}

function computeIsDefaultPortalBranding(input: {
  brandName: string;
  appTitle: string;
  slogan: string;
  supportHotline: string;
  logoAssetId: string | null;
}): boolean {
  return (
    input.logoAssetId === null &&
    input.brandName.trim() === DEFAULT_PORTAL_BRAND_NAME &&
    input.appTitle.trim() === DEFAULT_PORTAL_APP_TITLE &&
    input.slogan.trim() === DEFAULT_PORTAL_SLOGAN &&
    input.supportHotline.trim() === DEFAULT_PORTAL_SUPPORT_HOTLINE
  );
}

export function projectPublicPortalBranding(
  raw: unknown,
): PublicPortalBranding | null {
  if (!isPlainRecord(raw)) return null;

  const brandName =
    typeof raw.brand_name === "string" && raw.brand_name.trim().length > 0
      ? raw.brand_name.trim()
      : DEFAULT_PORTAL_BRAND_NAME;
  const appTitle =
    typeof raw.app_title === "string" && raw.app_title.trim().length > 0
      ? raw.app_title.trim()
      : DEFAULT_PORTAL_APP_TITLE;
  const slogan =
    typeof raw.slogan === "string" && raw.slogan.trim().length > 0
      ? raw.slogan.trim()
      : DEFAULT_PORTAL_SLOGAN;
  const supportHotline =
    typeof raw.support_hotline === "string"
      ? raw.support_hotline.trim()
      : DEFAULT_PORTAL_SUPPORT_HOTLINE;

  const logoAssetId = isAppearanceUuid(raw.logo_asset_id)
    ? raw.logo_asset_id.trim().toLowerCase()
    : null;
  const logoSha256 =
    typeof raw.logo_sha256 === "string" &&
    SHA256_PATTERN.test(raw.logo_sha256.trim())
      ? raw.logo_sha256.trim().toLowerCase()
      : null;

  const revisionId = isAppearanceUuid(raw.revision_id)
    ? raw.revision_id.trim().toLowerCase()
    : DEFAULT_PORTAL_REVISION_ID;

  const isDefault =
    typeof raw.is_default === "boolean"
      ? raw.is_default
      : computeIsDefaultPortalBranding({
          brandName,
          appTitle,
          slogan,
          supportHotline,
          logoAssetId,
        });

  return {
    brandName,
    appTitle,
    slogan,
    supportHotline,
    logoUrl: logoAssetId
      ? buildBrandingAssetUrl(logoAssetId, logoSha256)
      : DEFAULT_PORTAL_LOGO_SRC,
    logoAssetId,
    logoSha256,
    revisionId,
    revisionNumber: readPositiveInt(raw.revision_number, 1),
    version: readPositiveInt(raw.version, 1),
    isDefault,
  };
}

export function projectAdminPortalBrandingPayload(
  raw: unknown,
): AdminPortalBrandingSettingsPayload | null {
  if (!isPlainRecord(raw)) return null;

  const activeSource = isPlainRecord(raw.active) ? raw.active : raw;
  const active = projectPublicPortalBranding(activeSource);
  if (!active) return null;

  const defaultRevisionId = isAppearanceUuid(raw.default_revision_id)
    ? raw.default_revision_id.trim().toLowerCase()
    : null;

  const rawRevisions = Array.isArray(raw.revisions) ? raw.revisions : [];
  const revisions: PortalBrandingRevisionSummary[] = [];

  for (const item of rawRevisions) {
    if (!isPlainRecord(item) || !isAppearanceUuid(item.revision_id)) {
      continue;
    }
    const brandName =
      typeof item.brand_name === "string" && item.brand_name.trim().length > 0
        ? item.brand_name.trim()
        : DEFAULT_PORTAL_BRAND_NAME;
    const appTitle =
      typeof item.app_title === "string" && item.app_title.trim().length > 0
        ? item.app_title.trim()
        : DEFAULT_PORTAL_APP_TITLE;
    const slogan =
      typeof item.slogan === "string" && item.slogan.trim().length > 0
        ? item.slogan.trim()
        : DEFAULT_PORTAL_SLOGAN;
    const supportHotline =
      typeof item.support_hotline === "string"
        ? item.support_hotline.trim()
        : DEFAULT_PORTAL_SUPPORT_HOTLINE;
    const logoAssetId = isAppearanceUuid(item.logo_asset_id)
      ? item.logo_asset_id.trim().toLowerCase()
      : null;
    const logoSha256 =
      typeof item.logo_sha256 === "string" &&
      SHA256_PATTERN.test(item.logo_sha256.trim())
        ? item.logo_sha256.trim().toLowerCase()
        : null;

    revisions.push({
      revisionId: item.revision_id.trim().toLowerCase(),
      revisionNumber: readPositiveInt(item.revision_number, 1),
      brandName,
      appTitle,
      slogan,
      supportHotline,
      logoAssetId,
      logoSha256,
      logoUrl: logoAssetId
        ? buildAdminBrandingAssetUrl(logoAssetId, logoSha256)
        : DEFAULT_PORTAL_LOGO_SRC,
      sourceRevisionId: isAppearanceUuid(item.source_revision_id)
        ? item.source_revision_id.trim().toLowerCase()
        : null,
      createdBy: isAppearanceUuid(item.created_by)
        ? item.created_by.trim().toLowerCase()
        : null,
      createdByName:
        typeof item.created_by_name === "string" &&
        item.created_by_name.trim() !== ""
          ? item.created_by_name.trim()
          : null,
      createdAt:
        typeof item.created_at === "string"
          ? item.created_at
          : new Date(0).toISOString(),
      isActive: item.is_active === true,
      isDefault:
        typeof item.is_default === "boolean"
          ? item.is_default
          : computeIsDefaultPortalBranding({
              brandName,
              appTitle,
              slogan,
              supportHotline,
              logoAssetId,
            }),
    });
  }

  return {
    active,
    defaultRevisionId,
    revisions,
  };
}
