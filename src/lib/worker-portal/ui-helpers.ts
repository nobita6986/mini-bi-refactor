/**
 * Client-safe helpers, labels, sanitization, and error messages for Worker Portal UI.
 *
 * IMPORTANT: Never import runtime values from server modules or `./contract.ts`
 * (which holds server-only constants like WORKER_INITIAL_PASSWORD).
 */

import type { WorkerAccountState } from "../auth/direct-entry-v2.ts";
import type { WorkerPortalErrorCode } from "./contract.ts";

export const WORKER_DEFAULT_INITIAL_PASSWORD = "hrp12345";

export const WORKER_PORTAL_ERROR_MESSAGES: Readonly<
  Record<WorkerPortalErrorCode | "NETWORK_ERROR", string>
> = Object.freeze({
  UNAUTHENTICATED: "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.",
  ACTOR_DISABLED:
    "Tài khoản Người lao động hiện đang bị khóa hoặc chưa sẵn sàng sử dụng.",
  ACTOR_NOT_AVAILABLE: "Tài khoản chưa được cấp quyền truy cập.",
  WORKER_FORBIDDEN: "Bạn không có quyền truy cập chức năng Cổng Người lao động.",
  PARTNER_FORBIDDEN: "Tài khoản Đối tác không được phép truy cập thao tác này.",
  DIRECT_ENTRY_FORBIDDEN: "Bạn không có quyền thực hiện thao tác tạo tài khoản NLĐ.",
  CSRF_REJECTED: "Yêu cầu không hợp lệ. Vui lòng tải lại trang và thử lại.",
  CLIENT_AUTHORITY_FIELD_FORBIDDEN: "Yêu cầu chứa tham số không hợp lệ.",
  IDEMPOTENCY_KEY_MISMATCH: "Yêu cầu đang xung đột khóa thực thi. Vui lòng thử lại.",
  WORKER_INVALID: "Thông tin yêu cầu không hợp lệ.",
  WORKER_CCCD_INVALID:
    "Hồ sơ thiếu số CCCD 12 chữ số hợp lệ. Vui lòng cập nhật CCCD trước khi tạo tài khoản.",
  WORKER_CCCD_CONFIRMATION_REQUIRED: "Thiếu xác nhận đối chiếu CCCD.",
  WORKER_PASSWORD_INVALID: "Mật khẩu mới không hợp lệ.",
  WORKER_USERNAME_INVALID:
    "Username không hợp lệ (3–32 ký tự a-z, 0-9, ., _, -; không dấu cách, không dấu tiếng Việt).",
  WORKER_USERNAME_TAKEN:
    "Username này đã được sử dụng. Vui lòng chọn username khác.",
  WORKER_PROFILE_CHANGED:
    "Hồ sơ NLĐ vừa thay đổi trong lúc xem. Vui lòng tải lại hồ sơ và đối chiếu lại.",
  WORKER_RECONCILIATION_REQUIRED:
    "Hồ sơ đang có vướng mắc đối soát nên chưa thể cấp tài khoản hoặc gắn đợt làm việc.",
  WORKER_IDENTITY_REVIEW_REQUIRED:
    "Số CCCD này đang có hồ sơ chờ đối soát định danh. Vui lòng hoàn tất đối soát trước khi cập nhật.",
  WORKER_ACCOUNT_NOT_FOUND: "Không tìm thấy tài khoản Người lao động.",
  WORKER_ACCOUNT_LOCKED: "Tài khoản NLĐ của số CCCD này hiện đang bị khóa.",
  WORKER_ACCOUNT_ALREADY_PROVISIONED: "Hồ sơ đợt này đã được gắn với tài khoản NLĐ.",
  WORKER_AUTH_CONFLICT:
    "Xung đột dữ liệu định danh CCCD khi khởi tạo tài khoản. Vui lòng kiểm tra lại hồ sơ.",
  WORKER_PROVISION_INDETERMINATE:
    "Hệ thống chưa xác nhận hoàn tất khởi tạo tài khoản. Vui lòng tải lại trạng thái để kiểm tra.",
  WORKER_EPISODE_NOT_FOUND: "Không tìm thấy đợt làm việc đã xác minh phù hợp.",
  WORKDAY_ROW_NOT_FOUND: "Không tìm thấy dòng bảng công đã phát hành phù hợp.",
  WORKDAY_ROW_DISPUTED: "Dòng công này đang có khiếu nại nên không thể bấm xác nhận đúng.",
  WORKDAY_CHECK_FINALIZED: "Bảng công kỳ này đã được kế toán chốt sang làm lương.",
  WORKDAY_PAYSLIP_ROW_NOT_FOUND: "Không tìm thấy phiếu lương đã phát hành phù hợp.",
  WORKDAY_PAYSLIP_ROW_DISPUTED: "Phiếu lương này đang có khiếu nại nên không thể bấm xác nhận đúng.",
  NOT_FOUND: "Tính năng hoặc hồ sơ này hiện chưa khả dụng.",
  WORKER_UNAVAILABLE: "Hệ thống đang bận. Vui lòng thử lại sau ít phút.",
  NETWORK_ERROR:
    "Không kết nối được máy chủ. Vui lòng kiểm tra mạng và thử lại.",
});

export const WORKER_RECONCILIATION_REASON_LABELS: Readonly<Record<string, string>> =
  Object.freeze({
    MISSING_CCCD: "Hồ sơ chưa có số CCCD.",
    INVALID_CCCD: "Số CCCD chưa đúng định dạng 12 chữ số.",
    PROFILE_NOT_FOUND: "Không tìm thấy hồ sơ gốc của người lao động.",
    PROFILE_NOT_VERIFIED:
      "Hồ sơ gốc chưa được xác minh CCCD (đang ở trạng thái hồ sơ cũ chưa xác minh). Vui lòng xác minh/đối soát hồ sơ trước khi cấp tài khoản.",
    IDENTITY_REVIEW_HOLD_OPEN:
      "Hồ sơ đang có phiếu đối soát định danh chờ xử lý. Vui lòng hoàn tất đối soát trước khi cấp tài khoản.",
    PROFILE_NOT_LINKED:
      "Đợt làm việc này chưa được gắn vào hồ sơ gốc (mã NLD-). Vui lòng gắn hồ sơ gốc trước khi cấp tài khoản.",
    ACCOUNT_MAPPING_REVIEW_REQUIRED:
      "Tài khoản NLĐ cũ theo số CCCD này đang cần đối chiếu lại với hồ sơ gốc trước khi liên kết.",
    ENTRY_DELETED: "Hồ sơ đợt làm việc đã bị xóa.",
    ENTRY_VOIDED: "Hồ sơ đợt làm việc đã bị hủy hiệu lực.",
    CONFLICTING_DISPLAY_NAME:
      "Cùng số CCCD nhưng họ và tên đang khác với hồ sơ khác trên hệ thống.",
    CONFLICTING_BIRTH_DATE:
      "Cùng số CCCD nhưng ngày sinh đang mâu thuẫn với hồ sơ khác trên hệ thống.",
    SAME_PROJECT_ACTIVE_DUPLICATE:
      "Số CCCD này đang có hồ sơ khác chưa nghỉ việc tại cùng dự án.",
    LINK_NEEDS_RECONCILIATION: "Liên kết đợt làm việc cần quản trị viên đối soát lại.",
  });

export const WORKER_ACCOUNT_STATE_LABELS: Readonly<
  Record<WorkerAccountState, string>
> = Object.freeze({
  PROVISIONING: "Đang khởi tạo",
  ACTIVE: "Đang hoạt động",
  LOCKED: "Đã khóa",
});

/**
 * Strips whitespace, dots, and dashes from user CCCD input while preserving
 * leading zeroes strictly as an ASCII string. Returns null if not 12 ASCII digits.
 */
export function normalizeWorkerLoginCccd(raw: string): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw.replace(/[\s.-]+/g, "");
  return /^[0-9]{12}$/.test(cleaned) ? cleaned : null;
}

/**
 * Normalizes a 10-digit Vietnamese phone number (`0xxxxxxxxx`, `+84xxxxxxxxx`, `84xxxxxxxxx`),
 * returning null if not a valid 10-digit VN phone.
 */
export function normalizeWorkerLoginPhone(raw: string): string | null {
  if (typeof raw !== "string") return null;
  let cleaned = raw.replace(/[\s.-]+/g, "");
  if (cleaned.startsWith("+84")) {
    cleaned = `0${cleaned.slice(3)}`;
  } else if (/^84[0-9]{9}$/.test(cleaned)) {
    cleaned = `0${cleaned.slice(2)}`;
  }
  return /^0[0-9]{9}$/.test(cleaned) ? cleaned : null;
}

/**
 * Masks any 12-digit CCCD or already-masked CCCD for safe client display (`********XXXX`).
 */
export function maskWorkerCccdClient(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (/^\*{8}[0-9]{4}$/.test(trimmed) || /^\*{12}$/.test(trimmed)) {
    return trimmed;
  }
  const normalized = normalizeWorkerLoginCccd(trimmed);
  if (normalized) {
    return `********${normalized.slice(-4)}`;
  }
  return "************";
}

/**
 * Redacts 12-digit CCCD numbers, internal worker login codes, and password key-value fragments.
 */
export function sanitizeWorkerSensitiveText(raw: string | null | undefined): string {
  if (typeof raw !== "string") return "";
  return raw
    .replace(/\b\d{12}\b/g, "********[redacted]")
    .replace(/\bnld_[a-f0-9]{8,}\b/gi, "[redacted-login]")
    .replace(
      /(["']?(?:initial_password|default_password|temp_password|reset_password|password)["']?\s*[:=]\s*["']?)([^\s"',}\]]+)/gi,
      "$1[redacted]",
    );
}

export function sanitizeWorkerErrorMessage(
  code: string | null | undefined,
  httpStatus?: number,
): string {
  const normalizedCode = typeof code === "string" ? code.trim().toUpperCase() : "";
  if (
    normalizedCode &&
    Object.prototype.hasOwnProperty.call(WORKER_PORTAL_ERROR_MESSAGES, normalizedCode)
  ) {
    return WORKER_PORTAL_ERROR_MESSAGES[
      normalizedCode as WorkerPortalErrorCode | "NETWORK_ERROR"
    ];
  }
  if (httpStatus === 401) {
    return WORKER_PORTAL_ERROR_MESSAGES.UNAUTHENTICATED;
  }
  if (httpStatus === 403) {
    return WORKER_PORTAL_ERROR_MESSAGES.WORKER_FORBIDDEN;
  }
  if (httpStatus === 409) {
    return WORKER_PORTAL_ERROR_MESSAGES.WORKER_PROFILE_CHANGED;
  }
  if (httpStatus === 404) {
    return WORKER_PORTAL_ERROR_MESSAGES.NOT_FOUND;
  }
  return WORKER_PORTAL_ERROR_MESSAGES.WORKER_UNAVAILABLE;
}

export function describeReconciliationReason(reason: string): string {
  return (
    WORKER_RECONCILIATION_REASON_LABELS[reason] ??
    sanitizeWorkerSensitiveText(reason)
  );
}

/**
 * Client-side strict UID validation for custom worker login usernames.
 * Empty/whitespace returns `{ ok: true, normalized: null }` (optional/clear).
 */
export function validateWorkerUsernameClient(raw: string):
  | { ok: true; normalized: string | null }
  | { ok: false; message: string } {
  const trimmed = raw.trim();
  if (trimmed === "") {
    return { ok: true, normalized: null };
  }
  if (/\s/.test(trimmed)) {
    return { ok: false, message: "Username không được chứa dấu cách." };
  }
  if (/[^\x20-\x7e]/.test(trimmed)) {
    return {
      ok: false,
      message: "Username không được chứa dấu tiếng Việt hoặc ký tự đặc biệt.",
    };
  }
  const lowered = trimmed.toLowerCase();
  if (!/^[a-z0-9][a-z0-9._-]{2,31}$/.test(lowered)) {
    return {
      ok: false,
      message:
        "Username dài 3–32 ký tự, bắt đầu bằng chữ/số và chỉ gồm a-z, 0-9, ., _, -.",
    };
  }
  if (/^[0-9]{12}$/.test(lowered)) {
    return {
      ok: false,
      message: "Username không được trùng định dạng 12 số CCCD.",
    };
  }
  if (lowered.startsWith("nld_")) {
    return { ok: false, message: "Username không được bắt đầu bằng nld_." };
  }
  if (lowered === "__system_vendor__") {
    return { ok: false, message: "Username này được hệ thống bảo lưu." };
  }
  return { ok: true, normalized: lowered };
}

export function buildWorkerCredentialsCopyText(input: {
  displayName: string;
  cccdMasked?: string | null;
  workerCode?: string | null;
  loginUsername?: string | null;
  initialPassword?: string | null;
}): string {
  const lines: string[] = [
    `Thông tin đăng nhập App Việc làm (mục NLĐ):`,
    `Họ tên: ${sanitizeWorkerSensitiveText(input.displayName)}`,
    `Đăng nhập bằng 1 trong các cách sau:`,
  ];
  if (input.loginUsername) {
    lines.push(`- Username: ${input.loginUsername}`);
  }
  if (input.workerCode) {
    lines.push(`- Mã NLĐ: ${input.workerCode}`);
  }
  lines.push(
    `- Số CCCD: 12 số CCCD của bạn${input.cccdMasked ? ` (${maskWorkerCccdClient(input.cccdMasked) ?? "********"})` : ""}`,
  );
  if (input.initialPassword) {
    lines.push(`Mật khẩu: ${input.initialPassword}`);
  }
  return lines.join("\n");
}
