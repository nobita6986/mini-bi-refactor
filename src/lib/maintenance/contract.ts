/**
 * Canonical contract for Organization Maintenance Mode (Web BI & Public Jobs Portal).
 *
 * Pure module (zero `server-only`, zero React imports) so both Server/Client
 * components, proxy guards, and Node `--test` suites can share defaults, types,
 * and validators.
 */

import {
  containsForbiddenAuthorityKey,
  isAppearanceUuid,
  isPlainRecord,
} from "../appearance/contract.ts";

export const DEFAULT_MAINTENANCE_MESSAGE =
  "Hệ thống đang bảo trì. Vui lòng quay lại sau.";
export const MAINTENANCE_MESSAGE_MAX_LENGTH = 500;
export const MAINTENANCE_JSON_MAX_BODY_BYTES = 8192;

// Disallows NUL and ASCII control chars while permitting `\n`, `\r`, `\t` for multiline notices.
const FORBIDDEN_MAINTENANCE_CONTROL_CHAR_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/;

export type MaintenanceScope = "bi" | "portal";

export type OrgMaintenanceState = {
  biEnabled: boolean;
  biMessage: string;
  portalEnabled: boolean;
  portalMessage: string;
  version: number;
  updatedBy: string | null;
  updatedByName: string | null;
  updatedAt: string;
};

export const DEFAULT_ORG_MAINTENANCE_STATE: OrgMaintenanceState = {
  biEnabled: false,
  biMessage: DEFAULT_MAINTENANCE_MESSAGE,
  portalEnabled: false,
  portalMessage: DEFAULT_MAINTENANCE_MESSAGE,
  version: 1,
  updatedBy: null,
  updatedByName: null,
  updatedAt: new Date(0).toISOString(),
};

export type UpdateOrgMaintenanceBody = {
  expected_version: number;
  bi_enabled: boolean;
  bi_message: string;
  portal_enabled: boolean;
  portal_message: string;
};

export const MAINTENANCE_ERROR_CODES = [
  "UNAUTHENTICATED",
  "ACTOR_NOT_AVAILABLE",
  "FORBIDDEN",
  "CSRF_REJECTED",
  "CLIENT_AUTHORITY_FIELD_FORBIDDEN",
  "CONTENT_TYPE_INVALID",
  "BODY_TOO_LARGE",
  "INVALID_JSON",
  "ORG_MAINTENANCE_VALIDATION_ERROR",
  "ORG_MAINTENANCE_VERSION_CONFLICT",
  "ORG_MAINTENANCE_UNAVAILABLE",
] as const;

export type MaintenanceErrorCode =
  (typeof MAINTENANCE_ERROR_CODES)[number];

export class MaintenanceValidationError extends Error {
  readonly code: MaintenanceErrorCode;

  constructor(code: MaintenanceErrorCode, message?: string) {
    super(message ?? maintenanceMessageForError(code));
    this.name = "MaintenanceValidationError";
    this.code = code;
  }
}

export function maintenanceHttpStatusForError(
  code: MaintenanceErrorCode,
): number {
  switch (code) {
    case "UNAUTHENTICATED":
      return 401;
    case "ACTOR_NOT_AVAILABLE":
    case "FORBIDDEN":
    case "CSRF_REJECTED":
      return 403;
    case "ORG_MAINTENANCE_VERSION_CONFLICT":
      return 409;
    case "BODY_TOO_LARGE":
      return 413;
    case "CONTENT_TYPE_INVALID":
      return 415;
    case "ORG_MAINTENANCE_UNAVAILABLE":
      return 503;
    case "CLIENT_AUTHORITY_FIELD_FORBIDDEN":
    case "INVALID_JSON":
    case "ORG_MAINTENANCE_VALIDATION_ERROR":
    default:
      return 400;
  }
}

export function maintenanceMessageForError(
  code: MaintenanceErrorCode,
  currentVersion?: number,
): string {
  switch (code) {
    case "UNAUTHENTICATED":
      return "Vui lòng đăng nhập để tiếp tục.";
    case "ACTOR_NOT_AVAILABLE":
      return "Tài khoản quản trị hiện không khả dụng.";
    case "FORBIDDEN":
      return "Bạn không có quyền quản lý chế độ bảo trì hệ thống.";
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
    case "ORG_MAINTENANCE_VERSION_CONFLICT":
      return currentVersion !== undefined
        ? `Cấu hình bảo trì đã được cập nhật bởi quản trị viên khác (phiên bản hiện tại: v${currentVersion}). Vui lòng tải bản mới nhất trước khi lưu.`
        : "Cấu hình bảo trì đã được cập nhật bởi quản trị viên khác. Vui lòng tải bản mới nhất.";
    case "ORG_MAINTENANCE_UNAVAILABLE":
      return "Hệ thống cấu hình bảo trì tạm thời không khả dụng.";
    case "ORG_MAINTENANCE_VALIDATION_ERROR":
    default:
      return "Dữ liệu cấu hình bảo trì không hợp lệ (thông báo từ 1 đến 500 ký tự).";
  }
}

function validatePositiveVersion(value: unknown): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 1 ||
    value > 2_000_000_000
  ) {
    throw new MaintenanceValidationError(
      "ORG_MAINTENANCE_VALIDATION_ERROR",
      "Invalid expected_version",
    );
  }
  return value;
}

export function validateMaintenanceMessage(
  value: unknown,
  fieldName = "message",
): string {
  if (typeof value !== "string") {
    throw new MaintenanceValidationError(
      "ORG_MAINTENANCE_VALIDATION_ERROR",
      `${fieldName} must be a string`,
    );
  }
  const trimmed = value.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > MAINTENANCE_MESSAGE_MAX_LENGTH ||
    FORBIDDEN_MAINTENANCE_CONTROL_CHAR_RE.test(trimmed)
  ) {
    throw new MaintenanceValidationError(
      "ORG_MAINTENANCE_VALIDATION_ERROR",
      `Invalid ${fieldName}`,
    );
  }
  return trimmed;
}

export function validateUpdateMaintenanceBody(
  raw: unknown,
): UpdateOrgMaintenanceBody {
  if (!isPlainRecord(raw)) {
    throw new MaintenanceValidationError(
      "INVALID_JSON",
      "Request body must be an object",
    );
  }
  if (containsForbiddenAuthorityKey(raw)) {
    throw new MaintenanceValidationError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }

  const allowedKeys = new Set([
    "expected_version",
    "bi_enabled",
    "bi_message",
    "portal_enabled",
    "portal_message",
  ]);
  for (const key of Object.keys(raw)) {
    if (!allowedKeys.has(key)) {
      throw new MaintenanceValidationError(
        "ORG_MAINTENANCE_VALIDATION_ERROR",
        `Unexpected field: ${key}`,
      );
    }
  }

  const expected_version = validatePositiveVersion(raw.expected_version);
  if (typeof raw.bi_enabled !== "boolean") {
    throw new MaintenanceValidationError(
      "ORG_MAINTENANCE_VALIDATION_ERROR",
      "bi_enabled must be boolean",
    );
  }
  if (typeof raw.portal_enabled !== "boolean") {
    throw new MaintenanceValidationError(
      "ORG_MAINTENANCE_VALIDATION_ERROR",
      "portal_enabled must be boolean",
    );
  }

  return {
    expected_version,
    bi_enabled: raw.bi_enabled,
    bi_message: validateMaintenanceMessage(raw.bi_message, "bi_message"),
    portal_enabled: raw.portal_enabled,
    portal_message: validateMaintenanceMessage(raw.portal_message, "portal_message"),
  };
}

function readPositiveInt(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1
    ? value
    : fallback;
}

function readMaintenanceMessage(value: unknown): string {
  if (typeof value !== "string") return DEFAULT_MAINTENANCE_MESSAGE;
  const trimmed = value.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > MAINTENANCE_MESSAGE_MAX_LENGTH ||
    FORBIDDEN_MAINTENANCE_CONTROL_CHAR_RE.test(trimmed)
  ) {
    return DEFAULT_MAINTENANCE_MESSAGE;
  }
  return trimmed;
}

export function projectOrgMaintenanceState(
  raw: unknown,
): OrgMaintenanceState | null {
  if (!isPlainRecord(raw)) return null;
  if (
    typeof raw.bi_enabled !== "boolean" ||
    typeof raw.portal_enabled !== "boolean"
  ) {
    return null;
  }

  return {
    biEnabled: raw.bi_enabled,
    biMessage: readMaintenanceMessage(raw.bi_message),
    portalEnabled: raw.portal_enabled,
    portalMessage: readMaintenanceMessage(raw.portal_message),
    version: readPositiveInt(raw.version, 1),
    updatedBy: isAppearanceUuid(raw.updated_by)
      ? raw.updated_by.trim().toLowerCase()
      : null,
    updatedByName:
      typeof raw.updated_by_name === "string" &&
      raw.updated_by_name.trim() !== ""
        ? raw.updated_by_name.trim()
        : null,
    updatedAt:
      typeof raw.updated_at === "string" && raw.updated_at.trim() !== ""
        ? raw.updated_at
        : new Date(0).toISOString(),
  };
}
