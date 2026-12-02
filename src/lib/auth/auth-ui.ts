/**
 * P3-W03-S01B - Pure helpers cho login UI (khong I/O, khong framework).
 */
export const SAFE_AUTH_DESTINATIONS = ["/dashboard", "/direct-entry"] as const;
export const SAFE_PARTNER_DESTINATIONS = [
  "/partner",
  "/partner/recruitment",
  "/partner/workers",
  "/partner/finance",
  "/partner/profile",
  "/partner/change-password",
] as const;
export const SAFE_WORKER_DESTINATIONS = [
  "/worker",
  "/worker/profile",
  "/worker/history",
  "/worker/account",
  "/worker/attendance",
] as const;

function extractPathname(next: string | null | undefined): string | null {
  if (typeof next !== "string" || next.length === 0) return null;
  if (!next.startsWith("/") || next.startsWith("//")) return null;
  return next.split(/[?#]/)[0];
}

/** Chi cho phep destination noi bo exact trong allowlist; moi thu khac ve /dashboard. */
export function resolveSafeAuthDestination(next: string | null | undefined): string {
  const path = extractPathname(next);
  if (!path) return "/dashboard";
  return (SAFE_AUTH_DESTINATIONS as readonly string[]).includes(path) ? path : "/dashboard";
}

export type PostLoginActorLike = {
  partner_account?: {
    partner_kind?: string;
    account_state?: string;
    must_change_password?: boolean;
  } | null;
  worker_account?: {
    account_state?: string;
    must_change_password?: boolean;
  } | null;
};

export type PostLoginActorInput =
  | { ok: true; actor: PostLoginActorLike }
  | { ok: false; reason?: string }
  | { actor: PostLoginActorLike }
  | PostLoginActorLike
  | null
  | undefined;

function extractPartnerAccount(input: PostLoginActorInput): PostLoginActorLike["partner_account"] {
  if (!input || typeof input !== "object") return undefined;
  if ("ok" in input && typeof input.ok === "boolean") {
    return input.ok ? input.actor?.partner_account : undefined;
  }
  if ("actor" in input && input.actor && typeof input.actor === "object") {
    return input.actor.partner_account;
  }
  if ("partner_account" in input) {
    return input.partner_account;
  }
  return undefined;
}

function extractWorkerAccount(input: PostLoginActorInput): PostLoginActorLike["worker_account"] {
  if (!input || typeof input !== "object") return undefined;
  if ("ok" in input && typeof input.ok === "boolean") {
    return input.ok ? input.actor?.worker_account : undefined;
  }
  if ("actor" in input && input.actor && typeof input.actor === "object") {
    return input.actor.worker_account;
  }
  if ("worker_account" in input) {
    return input.worker_account;
  }
  return undefined;
}

/**
 * Resolves the safe post-login redirect path for BI employees, Partner accounts, and Worker accounts.
 * - Worker accounts (`worker_account`): allows `SAFE_WORKER_DESTINATIONS` (gating `/worker/attendance`
 *   behind `options?.workerAttendanceEnabled === true`), defaulting to `/worker/profile`. Never routes to `/dashboard` or `/partner`.
 * - BI employees (no `partner_account` or `worker_account`): delegates strictly to `resolveSafeAuthDestination`.
 * - VENDOR accounts: allows `SAFE_PARTNER_DESTINATIONS`, defaulting to `/partner/recruitment`.
 * - COLLABORATOR accounts: allows `/partner`, `/partner/profile`, `/partner/change-password`, defaulting to `/partner/profile`.
 */
export function resolvePostLoginDestination(
  actorProjectionOrResolution: PostLoginActorInput,
  next?: string | null | undefined,
  options?: { workerAttendanceEnabled?: boolean },
): string {
  const workerAccount = extractWorkerAccount(actorProjectionOrResolution);
  if (workerAccount) {
    const path = extractPathname(next);
    if (path && (SAFE_WORKER_DESTINATIONS as readonly string[]).includes(path)) {
      if (path === "/worker/attendance" && options?.workerAttendanceEnabled !== true) {
        return "/worker/profile";
      }
      return path;
    }
    return "/worker/profile";
  }

  const partnerAccount = extractPartnerAccount(actorProjectionOrResolution);
  if (!partnerAccount) {
    return resolveSafeAuthDestination(next);
  }
  const defaultDest =
    partnerAccount.partner_kind === "VENDOR"
      ? "/partner/recruitment"
      : partnerAccount.partner_kind === "COLLABORATOR"
        ? "/partner/profile"
        : "/partner";
  const path = extractPathname(next);
  if (path && (SAFE_PARTNER_DESTINATIONS as readonly string[]).includes(path)) {
    if (
      partnerAccount.partner_kind === "COLLABORATOR" &&
      (path === "/partner/recruitment" || path === "/partner/workers" || path === "/partner/finance")
    ) {
      return "/partner/profile";
    }
    return path;
  }
  return defaultDest;
}

export const AUTH_UI_ERROR_MESSAGES: Readonly<Record<string, string>> = Object.freeze({
  AUTH_REQUEST_INVALID: "Thông tin đăng nhập chưa hợp lệ.",
  AUTH_INVALID_CREDENTIALS: "Email hoặc mật khẩu không đúng.",
  AUTH_LOGIN_MODE_MISMATCH: "Tài khoản không thuộc nhóm đăng nhập đã chọn. Vui lòng chọn đúng loại tài khoản.",
  AUTH_RATE_LIMITED: "Bạn đã thử đăng nhập quá nhiều lần. Vui lòng chờ ít phút rồi thử lại.",
  AUTH_INVALID_CURRENT_PASSWORD: "Mật khẩu hiện tại không đúng.",
  AUTH_PASSWORD_TOO_WEAK: "Mật khẩu mới cần tối thiểu 8 ký tự và khác mật khẩu hiện tại.",
  AUTH_UNAUTHENTICATED: "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.",
  ACCOUNT_NOT_AVAILABLE: "Tài khoản chưa được cấp quyền sử dụng hệ thống.",
  ACCOUNT_PENDING_ACTIVATION: "Tài khoản đối tác hiện chưa sẵn sàng đăng nhập. Vui lòng liên hệ quản trị viên.",
  PARTNER_ACTIVATION_INVALID: "Mã đối tác hoặc mã kích hoạt không hợp lệ hoặc đã hết hạn.",
  PARTNER_ACTIVATION_IN_PROGRESS: "Tài khoản đang có yêu cầu kích hoạt khác xử lý. Vui lòng chờ giây lát rồi thử lại.",
  PARTNER_ACTIVATION_INDETERMINATE: "Chưa xác nhận được kết quả lưu mật khẩu mới; tài khoản vẫn được khóa an toàn để bạn thử lại.",
  PARTNER_PASSWORD_INVALID: "Không được đặt mật khẩu mới trùng mật khẩu khởi tạo mặc định.",
  PASSWORD_CHANGE_REQUIRED: "Bạn có thể đổi mật khẩu bất kỳ lúc nào trong phần Hồ sơ của tôi.",
  PARTNER_FORBIDDEN: "Tài khoản của bạn không có quyền truy cập chức năng cổng đối tác này.",
  PARTNER_CODE_CONFLICT: "Mã đối tác bị trùng giữa danh mục Vendor và Cộng tác viên.",
  WORKER_PORTAL_DISABLED: "Cổng Người lao động hiện chưa được mở.",
  WORKER_ACCOUNT_NOT_AVAILABLE: "Tài khoản Người lao động hiện chưa sẵn sàng hoặc đã bị tạm khóa.",
  WORKER_CCCD_INVALID: "Số CCCD không hợp lệ. Vui lòng nhập đúng 12 chữ số.",
  WORKER_FORBIDDEN: "Tài khoản của bạn không có quyền truy cập cổng Người lao động.",
  WORKER_PASSWORD_INVALID: "Không được đặt mật khẩu mới trùng mật khẩu khởi tạo mặc định.",
  AUTH_UNAVAILABLE: "Hệ thống xác thực tạm thời không khả dụng.",
  CSRF_REJECTED: "Phiên hoặc yêu cầu không hợp lệ. Vui lòng tải lại trang.",
});

/** P3-W03-S02B: auth hop le nhung thieu capability cho resource. */
export const ACCESS_DENIED_MESSAGE = "Bạn không có quyền truy cập chức năng này.";

export function authUiErrorMessage(code: string): string {
  return AUTH_UI_ERROR_MESSAGES[code] ?? AUTH_UI_ERROR_MESSAGES.AUTH_UNAVAILABLE;
}

export function authUiLoginErrorMessage(
  code: string,
  loginMode: "hrp" | "partner" | "worker",
): string {
  if (code === "AUTH_INVALID_CREDENTIALS" && loginMode === "partner") {
    return "Mã Vendor/CTV hoặc mật khẩu không đúng.";
  }
  if (code === "AUTH_INVALID_CREDENTIALS" && loginMode === "worker") {
    return "Số CCCD hoặc mật khẩu không đúng.";
  }
  return authUiErrorMessage(code);
}
