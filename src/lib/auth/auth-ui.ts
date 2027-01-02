/**
 * P3-W03-S01B - Pure helpers cho login UI (khong I/O, khong framework).
 */
export const BI_MAINTENANCE_ADMIN_PATH = "/admin/settings/maintenance";

export const SAFE_AUTH_DESTINATIONS = [
  "/",
  "/dashboard",
  "/dashboard/account/password",
  "/profile",
  "/direct-entry",
  "/direct-entry/workers",
  "/direct-entry/change-requests",
  "/direct-entry/projects",
  "/recruitment-posts",
  "/crm",
  "/crm/leads",
  "/crm/inbox",
  "/crm/re-engagement",
  "/crm/management",
  "/workforce/offboarding",
  "/bulletins",
  "/salary-advances",
  "/attendance/workers",
  "/leave",
  "/leave/admin",
  "/work-reports",
  "/work-reports/my-reports",
  "/work-reports/assignments",
  "/work-reports/analytics",
  "/work-reports/reviews",
  "/work-reports/templates",
  "/work-reports/delegations",
  "/finance",
  "/finance/vendors",
  "/finance/reports",
  "/finance/opening-balance",
  "/finance/project-assignments",
  "/admin",
  "/admin/organization/persons",
  "/admin/access/groups",
  "/admin/access/effective",
  "/admin/access/accounts",
  "/admin/departments",
  "/admin/worker-edit-history",
  "/admin/catalog/personnel",
  "/admin/catalog/teams",
  "/admin/catalog/labor-types",
  "/admin/catalog/provinces",
  "/admin/catalog/industrial-parks",
  "/admin/catalog/project-team-scopes",
  "/admin/catalog/vendors",
  "/admin/catalog/collaborators",
  "/admin/attendance",
  "/admin/attendance/config",
  "/admin/settings",
  "/admin/settings/appearance",
  "/admin/settings/portal-branding",
  "/admin/settings/maintenance",
] as const;

const STATIC_SAFE_AUTH_DESTINATION_SET: ReadonlySet<string> = new Set(SAFE_AUTH_DESTINATIONS);

const ALLOWED_ROUTE_TABS: Readonly<Record<string, ReadonlySet<string>>> = {
  "/dashboard": new Set([
    "general",
    "deep",
    "team",
    "cccd-review",
    "offboarding",
  ]),
  "/leave": new Set(["approvals", "explanations"]),
  "/leave/admin": new Set(["admin", "reports"]),
  "/work-reports/assignments": new Set(["assignments", "groups"]),
  "/work-reports/analytics": new Set(["summary", "submissions"]),
  "/admin/attendance": new Set([
    "checkins",
    "monthly-matrix",
    "explanations",
    "branches",
    "config",
    "worker-attendance",
  ]),
  "/admin/attendance/config": new Set(["branches", "config"]),
  "/crm/management": new Set(["queue", "reconcile", "settings", "analytics", "weights"]),
};

const ADMIN_DEPARTMENT_DETAIL_PATH_RE =
  /^\/admin\/departments\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
const ADMIN_PERSON_DETAIL_PATH_RE =
  /^\/admin\/organization\/persons\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
const ADMIN_PERSON_ACCOUNT_DETAIL_PATH_RE =
  /^\/admin\/organization\/persons\/account\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

const UUID_PARAM_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SAFE_PROJECT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const RAW_NATIONAL_ID_RE = /^[0-9]{9,12}$/;
const WORKER_DIRECTORY_SCOPES = new Set(["managed", "recruited", "team", "all"]);
const INTAKE_CONFIRMATION_STATUSES = new Set(["PENDING", "CONFIRMED"]);
const WORKER_OPERATIONS_PAGE_TABS = new Set(["profiles", "review-holds", "crm-handoff"]);
export type WorkerOperationsPageTab = "workers" | "profiles" | "review-holds" | "crm-handoff";

function sanitizeUuidParam(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return UUID_PARAM_RE.test(trimmed) ? trimmed.toLowerCase() : null;
}

function sanitizeProjectIdParam(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!SAFE_PROJECT_ID_RE.test(trimmed) || RAW_NATIONAL_ID_RE.test(trimmed)) {
    return null;
  }
  return UUID_PARAM_RE.test(trimmed) ? trimmed.toLowerCase() : trimmed;
}

const ISO_DATE_PARAM_RE = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/;

function sanitizeIsoDateParam(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  const match = ISO_DATE_PARAM_RE.exec(trimmed);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const d = new Date(Date.UTC(year, month - 1, day));
  if (
    d.getUTCFullYear() !== year ||
    d.getUTCMonth() + 1 !== month ||
    d.getUTCDate() !== day
  ) {
    return null;
  }
  return trimmed;
}

export type WorkerOperationsDeepLinkParams = {
  initialPageTab?: WorkerOperationsPageTab;
  initialScope?: "managed" | "recruited" | "team" | "all";
  initialProjectId?: string;
  initialEntryId?: string;
  initialWorkerId?: string;
  initialIntakeConfirmationStatus?: "PENDING" | "CONFIRMED";
  initialFirstWorkDateFrom?: string;
  initialFirstWorkDateTo?: string;
};

function firstParamValue(
  source: URLSearchParams | Record<string, string | string[] | undefined>,
  key: string,
): string | null {
  if (source instanceof URLSearchParams) {
    return source.get(key);
  }
  const value = source[key];
  if (typeof value === "string") return value;
  if (Array.isArray(value) && typeof value[0] === "string") return value[0];
  return null;
}

export function parseWorkerOperationsDeepLink(
  source: URLSearchParams | Record<string, string | string[] | undefined>,
): WorkerOperationsDeepLinkParams {
  const out: WorkerOperationsDeepLinkParams = {};
  const rawTab = (firstParamValue(source, "tab") ?? firstParamValue(source, "page_tab"))?.trim();
  const rawOnlyUnattached = firstParamValue(source, "only_unattached")?.trim();
  if (rawTab && WORKER_OPERATIONS_PAGE_TABS.has(rawTab)) {
    out.initialPageTab = rawTab as "profiles" | "review-holds" | "crm-handoff";
  } else if (rawOnlyUnattached === "true") {
    out.initialPageTab = "profiles";
  }
  const rawScope = firstParamValue(source, "scope")?.trim();
  if (rawScope && WORKER_DIRECTORY_SCOPES.has(rawScope)) {
    out.initialScope = rawScope as WorkerOperationsDeepLinkParams["initialScope"];
  }
  const projectId = sanitizeProjectIdParam(firstParamValue(source, "project_id"));
  if (projectId) out.initialProjectId = projectId;
  const entryId = sanitizeUuidParam(firstParamValue(source, "entry_id"));
  if (entryId) out.initialEntryId = entryId;
  const workerId = sanitizeUuidParam(firstParamValue(source, "worker_id"));
  if (workerId) out.initialWorkerId = workerId;
  const rawStatus = firstParamValue(source, "intake_confirmation_status")?.trim();
  if (rawStatus && INTAKE_CONFIRMATION_STATUSES.has(rawStatus)) {
    out.initialIntakeConfirmationStatus =
      rawStatus as WorkerOperationsDeepLinkParams["initialIntakeConfirmationStatus"];
  }
  const firstWorkDateFrom = sanitizeIsoDateParam(firstParamValue(source, "first_work_date_from"));
  if (firstWorkDateFrom) out.initialFirstWorkDateFrom = firstWorkDateFrom;
  const firstWorkDateTo = sanitizeIsoDateParam(firstParamValue(source, "first_work_date_to"));
  if (firstWorkDateTo) out.initialFirstWorkDateTo = firstWorkDateTo;
  return out;
}

function serializeWorkerOperationsDeepLink(deep: WorkerOperationsDeepLinkParams): string {
  const reconstructed = new URLSearchParams();
  if (deep.initialScope) reconstructed.set("scope", deep.initialScope);
  if (deep.initialProjectId) reconstructed.set("project_id", deep.initialProjectId);
  if (deep.initialEntryId) reconstructed.set("entry_id", deep.initialEntryId);
  if (deep.initialWorkerId) reconstructed.set("worker_id", deep.initialWorkerId);
  if (deep.initialIntakeConfirmationStatus) {
    reconstructed.set("intake_confirmation_status", deep.initialIntakeConfirmationStatus);
  }
  if (deep.initialFirstWorkDateFrom) {
    reconstructed.set("first_work_date_from", deep.initialFirstWorkDateFrom);
  }
  if (deep.initialFirstWorkDateTo) {
    reconstructed.set("first_work_date_to", deep.initialFirstWorkDateTo);
  }
  if (
    deep.initialPageTab === "profiles" ||
    deep.initialPageTab === "review-holds" ||
    deep.initialPageTab === "crm-handoff"
  ) {
    reconstructed.set("tab", deep.initialPageTab);
  }
  return reconstructed.toString();
}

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
  "/worker/complaints",
  "/worker/referrals",
] as const;

function extractPathname(next: string | null | undefined): string | null {
  if (typeof next !== "string" || next.length === 0) return null;
  if (!next.startsWith("/") || next.startsWith("//")) return null;
  return next.split(/[?#]/)[0];
}

function splitPathAndQuery(
  next: string | null | undefined,
): { path: string; searchParams: URLSearchParams } | null {
  if (typeof next !== "string" || next.length === 0) return null;
  if (!next.startsWith("/") || next.startsWith("//")) return null;
  const withoutHash = next.split("#")[0] ?? "";
  const queryIndex = withoutHash.indexOf("?");
  if (queryIndex < 0) {
    return { path: withoutHash, searchParams: new URLSearchParams() };
  }
  return {
    path: withoutHash.slice(0, queryIndex),
    searchParams: new URLSearchParams(withoutHash.slice(queryIndex + 1)),
  };
}

/**
 * Chi cho phep destination noi bo da xac thuc va tai tao lai query param
 * trong allowlist cua tung route; moi thu khac ve /.
 */
export function resolveSafeAuthDestination(next: string | null | undefined): string {
  const parsed = splitPathAndQuery(next);
  if (!parsed) return "/";
  const { path, searchParams } = parsed;

  const deptMatch = ADMIN_DEPARTMENT_DETAIL_PATH_RE.exec(path);
  if (deptMatch) {
    const canonicalPath = `/admin/departments/${deptMatch[1].toLowerCase()}`;
    const reconstructed = new URLSearchParams();
    if (searchParams.get("view") === "teams") {
      reconstructed.set("view", "teams");
    }
    if (searchParams.get("from") === "catalog-teams") {
      reconstructed.set("from", "catalog-teams");
    }
    const qs = reconstructed.toString();
    return qs ? `${canonicalPath}?${qs}` : canonicalPath;
  }

  const personMatch = ADMIN_PERSON_DETAIL_PATH_RE.exec(path);
  if (personMatch) {
    return `/admin/organization/persons/${personMatch[1].toLowerCase()}`;
  }

  const personAccountMatch = ADMIN_PERSON_ACCOUNT_DETAIL_PATH_RE.exec(path);
  if (personAccountMatch) {
    return `/admin/organization/persons/account/${personAccountMatch[1].toLowerCase()}`;
  }

  if (!STATIC_SAFE_AUTH_DESTINATION_SET.has(path)) {
    return "/";
  }

  if (path === "/") {
    return searchParams.get("focus") === "crm" ? "/?focus=crm" : "/";
  }

  if (path === "/direct-entry/workers") {
    const qs = serializeWorkerOperationsDeepLink(parseWorkerOperationsDeepLink(searchParams));
    return qs ? `${path}?${qs}` : path;
  }

  if (path === "/direct-entry") {
    const reconstructed = new URLSearchParams();
    const projectId = sanitizeProjectIdParam(searchParams.get("project_id"));
    if (projectId) reconstructed.set("project_id", projectId);
    const workerId = sanitizeUuidParam(searchParams.get("worker_id"));
    if (workerId) reconstructed.set("worker_id", workerId);
    const recruiterId = sanitizeUuidParam(searchParams.get("recruiter_id"));
    if (recruiterId) reconstructed.set("recruiter_id", recruiterId);
    const qs = reconstructed.toString();
    return qs ? `${path}?${qs}` : path;
  }

  if (path === "/crm/inbox") {
    const conversationId = sanitizeUuidParam(searchParams.get("conversationId"));
    return conversationId ? `${path}?conversationId=${conversationId}` : path;
  }

  const allowedTabs = ALLOWED_ROUTE_TABS[path];
  if (!allowedTabs) {
    return path;
  }
  const rawTab = searchParams.get("tab");
  if (rawTab && allowedTabs.has(rawTab)) {
    return `${path}?tab=${rawTab}`;
  }
  return path;
}

/** Resolves a safe `/admin*` login redirect target from the proxy-stamped request path. */
export function resolveSafeAdminLoginNext(rawPath: string | null | undefined): string {
  const safe = resolveSafeAuthDestination(rawPath);
  return safe.startsWith("/admin") ? safe : "/admin";
}

/** Resolves a safe `/direct-entry/workers` login redirect target, preserving allowlisted deep-link params. */
export function resolveSafeWorkersLoginNext(
  rawHeaderPath: string | null | undefined,
  searchParams?: Record<string, string | string[] | undefined>,
): string {
  if (typeof rawHeaderPath === "string" && rawHeaderPath.length > 0) {
    const safe = resolveSafeAuthDestination(rawHeaderPath);
    if (safe === "/direct-entry/workers" || safe.startsWith("/direct-entry/workers?")) {
      return safe;
    }
  }
  if (searchParams) {
    const qs = serializeWorkerOperationsDeepLink(parseWorkerOperationsDeepLink(searchParams));
    return qs ? `/direct-entry/workers?${qs}` : "/direct-entry/workers";
  }
  return "/direct-entry/workers";
}

export type PostLoginActorLike = {
  capabilities?: readonly string[] | null;
  scopes?: readonly { kind?: string | null }[] | null;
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

const FULL_ADMIN_CAPABILITIES = [
  "entry_admin",
  "recruiter_master_manage",
  "team_master_manage",
] as const;

function extractPostLoginActor(input: PostLoginActorInput): PostLoginActorLike | undefined {
  if (!input || typeof input !== "object") return undefined;
  if ("ok" in input && typeof input.ok === "boolean") {
    return input.ok && input.actor && typeof input.actor === "object" ? input.actor : undefined;
  }
  if ("actor" in input) {
    return input.actor && typeof input.actor === "object" ? input.actor : undefined;
  }
  return input as PostLoginActorLike;
}

function isProjectedFullAdminActor(actor: PostLoginActorLike | undefined): boolean {
  if (!actor || actor.partner_account || actor.worker_account) {
    return false;
  }
  const { capabilities, scopes } = actor;
  if (!Array.isArray(capabilities) || !Array.isArray(scopes)) {
    return false;
  }
  const hasAllCapabilities = FULL_ADMIN_CAPABILITIES.every((capability) =>
    capabilities.includes(capability),
  );
  const hasAllScope = scopes.some(
    (scope) => Boolean(scope && typeof scope === "object" && scope.kind === "all"),
  );
  return hasAllCapabilities && hasAllScope;
}

/**
 * Resolves the safe post-login redirect path for BI employees, Partner accounts, and Worker accounts.
 * - Worker accounts (`worker_account`): allows `SAFE_WORKER_DESTINATIONS` (gating `/worker/attendance`
 *   behind `options?.workerAttendanceEnabled === true`), defaulting to `/worker/profile`. Never routes to `/dashboard` or `/partner` or maintenance recovery.
 * - BI employees (no `partner_account` or `worker_account`): routes Full Admin actors to `BI_MAINTENANCE_ADMIN_PATH`
 *   when `options?.biMaintenanceActive === true`, otherwise delegates strictly to `resolveSafeAuthDestination`.
 * - VENDOR accounts: allows `SAFE_PARTNER_DESTINATIONS`, defaulting to `/partner/recruitment`.
 * - COLLABORATOR accounts: allows `/partner`, `/partner/profile`, `/partner/finance`, `/partner/change-password`, defaulting to `/partner/profile`.
 */
export function resolvePostLoginDestination(
  actorProjectionOrResolution: PostLoginActorInput,
  next?: string | null | undefined,
  options?: { workerAttendanceEnabled?: boolean; biMaintenanceActive?: boolean },
): string {
  const actor = extractPostLoginActor(actorProjectionOrResolution);
  const workerAccount = actor?.worker_account;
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

  const partnerAccount = actor?.partner_account;
  if (!partnerAccount) {
    if (options?.biMaintenanceActive === true && isProjectedFullAdminActor(actor)) {
      return BI_MAINTENANCE_ADMIN_PATH;
    }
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
      (path === "/partner/recruitment" || path === "/partner/workers")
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
  WORKER_CCCD_TAKEN: "Số CCCD này đã được đăng ký tài khoản. Vui lòng đăng nhập hoặc liên hệ quản lý.",
  WORKER_DISPLAY_NAME_INVALID: "Họ và tên chưa hợp lệ (tối thiểu 2 ký tự).",
  WORKER_PHONE_INVALID: "Số điện thoại chưa hợp lệ. Vui lòng nhập đúng 10 chữ số Việt Nam (VD: 0912345678).",
  WORKER_PHONE_TAKEN: "Số điện thoại này đã được đăng ký tài khoản.",
  WORKER_USERNAME_INVALID: "Username không hợp lệ (3–32 ký tự chữ thường, số, ., _, -; không dấu, không khoảng trắng).",
  WORKER_USERNAME_TAKEN: "Username này đã được sử dụng. Vui lòng chọn username khác.",
  WORKER_PASSWORD_WEAK: "Mật khẩu cần tối thiểu 8 ký tự.",
  RATE_LIMITED: "Bạn đã thử đăng ký quá nhiều lần. Vui lòng chờ ít phút rồi thử lại.",
  REGISTRATION_UNAVAILABLE: "Đăng ký tài khoản tạm thời chưa khả dụng. Vui lòng thử lại sau.",
  WORKER_FORBIDDEN: "Tài khoản của bạn không có quyền truy cập cổng Người lao động.",
  WORKER_PASSWORD_INVALID: "Không được đặt mật khẩu mới trùng mật khẩu khởi tạo mặc định.",
  MAINTENANCE_MODE: "Hệ thống đang bảo trì. Vui lòng quay lại sau.",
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
    return "CCCD, SĐT, mã NLĐ, username hoặc mật khẩu không đúng.";
  }
  if (code === "AUTH_REQUEST_INVALID" && loginMode === "worker") {
    return "CCCD, SĐT, mã NLĐ hoặc username chưa hợp lệ (không dấu, không khoảng trắng).";
  }
  return authUiErrorMessage(code);
}
