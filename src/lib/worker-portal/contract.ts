/**
 * Wave 1 client/shared contract for Worker Portal & Worker Account Provisioning.
 *
 * Pure module (no I/O, no framework). Never exposes raw CCCD or default passwords.
 */

export const WORKER_ACCOUNT_STATES = [
  "UNPROVISIONED",
  "ACTIVE_MUST_CHANGE_PASSWORD",
  "ACTIVE",
  "SUSPENDED",
] as const;

export type WorkerAccountState = (typeof WORKER_ACCOUNT_STATES)[number];

export const WORKER_PROVISION_ELIGIBILITIES = [
  "ELIGIBLE",
  "ALREADY_PROVISIONED",
  "MISSING_CCCD",
  "CONFLICT_REVIEW_REQUIRED",
  "FORBIDDEN",
] as const;

export type WorkerProvisionEligibility =
  (typeof WORKER_PROVISION_ELIGIBILITIES)[number];

export const WORKER_EMPLOYMENT_STATUSES = [
  "ON",
  "OFF",
  "UNCONFIRMED",
] as const;

export type WorkerEmploymentStatus =
  (typeof WORKER_EMPLOYMENT_STATUSES)[number];

export type WorkerVerificationSummary = {
  display_name: string;
  employee_code: string;
  project_display: string;
  date_of_birth: string | null;
  masked_phone: string | null;
  masked_cccd: string | null;
  first_work_date: string;
};

export type WorkerEntryProvisionStatus = {
  eligibility: WorkerProvisionEligibility;
  account_state: WorkerAccountState;
  masked_cccd: string | null;
  has_account: boolean;
  created_at: string | null;
  activated_at: string | null;
  conflict_reason: string | null;
  entry_version: number;
  can_provision: boolean;
  verification_summary: WorkerVerificationSummary;
};

export type WorkerProvisionRequest = {
  expected_entry_version: number;
  cccd_verified: true;
  idempotency_key: string;
};

export type WorkerProvisionResult = {
  ok: true;
  account_state: WorkerAccountState;
  masked_cccd: string;
  resumed?: boolean;
  handover_steps?: readonly string[];
};

export type WorkerPortalBankSummary = {
  bank_name: string | null;
  account_holder_name: string | null;
  masked_account_number: string | null;
};

export type WorkerPortalProfile = {
  display_name: string;
  employee_code: string;
  masked_cccd: string | null;
  gender: string | null;
  masked_date_of_birth: string | null;
  masked_phone: string | null;
  employment_status: WorkerEmploymentStatus;
  current_project_display: string | null;
  first_work_date: string | null;
  labor_type_display: string | null;
  bank_summary?: WorkerPortalBankSummary | null;
  account_state: WorkerAccountState;
  must_change_password?: boolean;
  has_portrait: boolean;
  portrait_url?: string | null;
  verified_episode_count: number;
  updated_at: string | null;
};

export type WorkerPortalProjectTransfer = {
  from_project_display: string;
  to_project_display: string;
  changed_at: string;
};

export type WorkerPortalEpisode = {
  entry_id: string;
  employee_code: string;
  project_display: string;
  labor_type_display: string | null;
  first_work_date: string;
  leave_date: string | null;
  status: WorkerEmploymentStatus;
  verified: boolean;
  project_transfers?: readonly WorkerPortalProjectTransfer[];
};

export type WorkerPortalHistory = {
  episodes: readonly WorkerPortalEpisode[];
  total_episodes: number;
};

export type WorkerActorContext = {
  worker_account_id?: string;
  account_state: WorkerAccountState;
  must_change_password: boolean;
  masked_cccd?: string | null;
  activated_at?: string | null;
};

export const WORKER_CCCD_LOGIN_PATTERN = /^[0-9]{12}$/;
export const WORKER_CCCD_ZERO_SENTINEL = "000000000000";

/**
 * Normalizes a Worker Portal login CCCD string without converting to Number,
 * preserving leading zeroes. Returns the 12-digit string or `null` if invalid.
 */
export function normalizeWorkerLoginCccd(input: string): string | null {
  if (typeof input !== "string") return null;
  const trimmed = input.trim();
  if (!WORKER_CCCD_LOGIN_PATTERN.test(trimmed)) return null;
  if (trimmed === WORKER_CCCD_ZERO_SENTINEL) return null;
  return trimmed;
}

export function isValidWorkerLoginCccd(input: string): boolean {
  return normalizeWorkerLoginCccd(input) !== null;
}

/**
 * Masks a CCCD/ID string as `••••••••XXXX` when at least 4 trailing digits exist;
 * otherwise returns `null`. Preserves leading zeroes in the trailing 4 digits.
 */
export function maskWorkerCccd(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const digits = value.replace(/[^0-9]/g, "");
  if (digits.length < 4) return null;
  return `••••••••${digits.slice(-4)}`;
}

const SENSITIVE_KEY_VALUE_PATTERN =
  /\b(default_password|initial_password|raw_password|password|mat_khau|cccd|national_id|so_cccd)\b\s*[:=]\s*[^\s,;]+/gi;
const SENSITIVE_KEY_ONLY_PATTERN =
  /\b(default_password|initial_password|raw_password|mat_khau|national_id|so_cccd)\b/gi;

/**
 * Strips contiguous 9+ digit sequences and sensitive credential keys from text
 * so raw CCCD numbers or default passwords never leak into UI alerts or logs.
 */
export function sanitizeWorkerSensitiveText(raw: string): string {
  return raw
    .replace(SENSITIVE_KEY_VALUE_PATTERN, "[đã ẩn]")
    .replace(SENSITIVE_KEY_ONLY_PATTERN, "[đã ẩn]")
    .replace(/\d{9,}/g, "••••••••");
}

export const WORKER_PORTAL_ERROR_MESSAGES: Readonly<Record<string, string>> =
  Object.freeze({
    AUTH_UNAUTHENTICATED:
      "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.",
    UNAUTHENTICATED: "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.",
    ACTOR_NOT_AVAILABLE:
      "Phiên hoặc tài khoản hiện không khả dụng. Vui lòng đăng nhập lại.",
    ACCOUNT_NOT_AVAILABLE:
      "Tài khoản chưa được cấp quyền hoặc đã bị tạm ngưng.",
    WORKER_PORTAL_DISABLED: "Cổng Người lao động hiện chưa được mở.",
    WORKER_ATTENDANCE_DISABLED:
      "Tính năng chấm công Đợt 2 hiện chưa được mở.",
    NOT_FOUND: "Cổng Người lao động hoặc dữ liệu yêu cầu hiện không khả dụng.",
    WORKER_FORBIDDEN: "Bạn không có quyền thực hiện thao tác này.",
    FORBIDDEN: "Bạn không có quyền thực hiện thao tác này.",
    MISSING_CCCD:
      "Hồ sơ chưa có số CCCD hợp lệ nên chưa thể cấp tài khoản NLĐ.",
    WORKER_CCCD_MISSING:
      "Hồ sơ chưa có số CCCD hợp lệ nên chưa thể cấp tài khoản NLĐ.",
    WORKER_CCCD_INVALID:
      "Số CCCD không hợp lệ. Vui lòng kiểm tra lại đúng 12 chữ số.",
    CONFLICT_REVIEW_REQUIRED:
      "Số CCCD đang trùng với hồ sơ khác. Vui lòng đối soát trước khi cấp tài khoản.",
    WORKER_CCCD_CONFLICT:
      "Số CCCD đang trùng với hồ sơ khác. Vui lòng đối soát trước khi cấp tài khoản.",
    ALREADY_PROVISIONED:
      "Người lao động này đã được cấp tài khoản trước đó.",
    WORKER_ALREADY_PROVISIONED:
      "Người lao động này đã được cấp tài khoản trước đó.",
    WORKER_PROVISION_NOT_ELIGIBLE:
      "Hồ sơ hiện chưa đủ điều kiện cấp tài khoản NLĐ.",
    ENTRY_VERSION_CONFLICT:
      "Hồ sơ vừa được cập nhật. Vui lòng tải lại dữ liệu mới nhất trước khi tiếp tục.",
    WORKER_PROFILE_CHANGED:
      "Hồ sơ vừa được cập nhật. Vui lòng tải lại dữ liệu mới nhất trước khi tiếp tục.",
    VERSION_CONFLICT:
      "Dữ liệu vừa thay đổi ở nơi khác. Vui lòng tải lại trang.",
    ENTRY_NOT_FOUND: "Không tìm thấy hồ sơ người lao động.",
    WORKER_NOT_FOUND: "Không tìm thấy hồ sơ người lao động.",
    INVALID_ENTRY_ID: "Mã hồ sơ người lao động không hợp lệ.",
    INVALID_PROVISION_REQUEST:
      "Yêu cầu cấp tài khoản chưa hợp lệ. Vui lòng xác nhận lại CCCD.",
    WORKER_ACCOUNT_NOT_AVAILABLE:
      "Tài khoản Người lao động hiện không khả dụng hoặc đang bị tạm khóa.",
    WORKER_ACCOUNT_SUSPENDED:
      "Tài khoản Người lao động đang bị tạm khóa. Vui lòng liên hệ quản trị viên.",
    IDEMPOTENCY_KEY_MISMATCH:
      "Yêu cầu cấp tài khoản không khớp với lần thao tác trước. Vui lòng tải lại trang.",
    CSRF_REJECTED:
      "Phiên hoặc yêu cầu không hợp lệ. Vui lòng tải lại trang.",
    AUTH_RATE_LIMITED:
      "Bạn thao tác quá nhiều lần. Vui lòng chờ ít phút rồi thử lại.",
    AUTH_INVALID_CURRENT_PASSWORD: "Mật khẩu hiện tại không đúng.",
    AUTH_PASSWORD_TOO_WEAK:
      "Mật khẩu mới cần tối thiểu 8 ký tự và khác mật khẩu hiện tại.",
    WORKER_PASSWORD_INVALID:
      "Không được đặt mật khẩu mới trùng mật khẩu khởi tạo mặc định.",
    INVALID_RESPONSE:
      "Phản hồi từ máy chủ không hợp lệ. Vui lòng thử lại sau.",
    NETWORK_ERROR:
      "Không thể kết nối máy chủ. Vui lòng kiểm tra mạng và thử lại.",
    WORKER_PORTAL_UNAVAILABLE:
      "Hệ thống cổng Người lao động tạm thời không khả dụng. Vui lòng thử lại sau.",
    TEMPORARY_UNAVAILABLE:
      "Hệ thống tạm thời không khả dụng. Vui lòng thử lại sau.",
  });

function fallbackMessageForStatus(status?: number): string {
  switch (status) {
    case 401:
      return WORKER_PORTAL_ERROR_MESSAGES.AUTH_UNAUTHENTICATED;
    case 403:
      return WORKER_PORTAL_ERROR_MESSAGES.WORKER_FORBIDDEN;
    case 404:
      return WORKER_PORTAL_ERROR_MESSAGES.NOT_FOUND;
    case 409:
      return WORKER_PORTAL_ERROR_MESSAGES.VERSION_CONFLICT;
    case 400:
    case 422:
      return "Yêu cầu chưa hợp lệ. Vui lòng kiểm tra lại thông tin.";
    default:
      return WORKER_PORTAL_ERROR_MESSAGES.WORKER_PORTAL_UNAVAILABLE;
  }
}

/**
 * Returns a standard Vietnamese error message for a worker-portal error code/status,
 * stripping any contiguous 9-12 digit sequences or sensitive credential tokens.
 */
export function sanitizeWorkerErrorMessage(
  code: string | null | undefined,
  status?: number,
): string {
  const normalizedCode =
    typeof code === "string" ? code.trim().toUpperCase() : "";
  const mapped =
    normalizedCode.length > 0
      ? WORKER_PORTAL_ERROR_MESSAGES[normalizedCode]
      : undefined;
  return sanitizeWorkerSensitiveText(
    mapped ?? fallbackMessageForStatus(status),
  );
}
