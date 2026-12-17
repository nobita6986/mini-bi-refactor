import { isRealCalendarDate } from "../analytics/identity/identity-shared.mjs";

/**
 * Branch 360 (Phase 1) — Shared contract, strict request parsers/validators,
 * fail-closed response projectors, and sanitized Vietnamese error messages.
 *
 * Pure TypeScript module (ZERO `server-only` or `node:*` imports) so both
 * server routes and client UI components can import types and helpers safely.
 */

export const BRANCH_MAX_JSON_BYTES = 32 * 1024;
export const BRANCH_UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const BRANCH_CODE_PATTERN = /^[A-Z0-9][A-Z0-9._:-]{0,63}$/;
export const BRANCH_WAREHOUSE_CODE_PATTERN = /^[A-Z0-9][A-Z0-9._:-]{1,63}$/;
export const BRANCH_PROJECT_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;
export const BRANCH_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

const SINGLE_LINE_CONTROL_CHAR_PATTERN = /[\x00-\x1F\x7F]/;
const MULTILINE_CONTROL_CHAR_PATTERN = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/;

export const BRANCH_KINDS = ["HO", "BRANCH"] as const;
export type BranchKind = (typeof BRANCH_KINDS)[number];

export const BRANCH_LIFECYCLE_STATUSES = [
  "PREPARING",
  "ACTIVE",
  "PAUSED",
  "CLOSED",
] as const;
export type BranchLifecycleStatus = (typeof BRANCH_LIFECYCLE_STATUSES)[number];

export const BRANCH_LIFECYCLE_GROUPS = [
  "ALL",
  "ACTIVE",
  "PREPARING",
  "PAUSED",
  "CLOSED",
] as const;
export type BranchLifecycleGroup = (typeof BRANCH_LIFECYCLE_GROUPS)[number];

export const BRANCH_VIEWER_TIERS = [
  "EXECUTIVE",
  "HR_OPERATOR",
  "FINANCE",
  "BRANCH_MANAGER",
  "STAFF_DIRECTORY",
] as const;
export type BranchViewerTier = (typeof BRANCH_VIEWER_TIERS)[number];

export const BRANCH_LEADER_ROLE_KINDS = ["MANAGER", "CUSTODIAN"] as const;
export type BranchLeaderRoleKind = (typeof BRANCH_LEADER_ROLE_KINDS)[number];

export const BRANCH_WAREHOUSE_KINDS = ["PHYSICAL", "DIGITAL", "MIXED"] as const;
export type BranchWarehouseKind = (typeof BRANCH_WAREHOUSE_KINDS)[number];

export const BRANCH_ATTACHMENT_CATEGORIES = [
  "EXTERIOR_PHOTO",
  "INTERIOR_PHOTO",
  "LEASE_CONTRACT",
  "BUSINESS_LICENSE",
  "FIRE_SAFETY",
  "HANDOVER_DOC",
  "INVOICE",
  "GENERAL",
] as const;
export type BranchAttachmentCategory = (typeof BRANCH_ATTACHMENT_CATEGORIES)[number];

export type BranchPersonSummary = {
  app_user_id: string;
  display_name: string;
  personnel_code: string | null;
  phone: string | null;
};

export type BranchProvinceOption = {
  province_id: string;
  code: string;
  name: string;
};

export type BranchLeaseSummary = {
  monthly_rent_vnd: number | null;
  lease_end_date: string | null;
};

export type BranchLeaseDetail = {
  landlord_name: string | null;
  landlord_phone: string | null;
  area_sqm: number | null;
  monthly_rent_vnd: number | null;
  deposit_vnd: number | null;
  start_date: string | null;
  end_date: string | null;
  payment_day: number | null;
};

export type BranchListItem = {
  branch_id: string;
  branch_code: string;
  display_name: string;
  branch_kind: BranchKind;
  lifecycle_status: BranchLifecycleStatus;
  active: boolean;
  address: string;
  province_id: string | null;
  province_name: string | null;
  phone: string;
  email: string;
  latitude: number | null;
  longitude: number | null;
  geofence_radius_meters: number;
  opened_on: string | null;
  closed_on: string | null;
  current_manager: BranchPersonSummary | null;
  assigned_staff_count: number;
  warehouse_count: number;
  linked_project_count: number;
  lease_summary: BranchLeaseSummary | null;
  version: number;
  updated_at: string;
};

export type BranchListKpis = {
  total_branches: number;
  active_branches: number;
  total_assigned_staff: number;
  total_linked_projects: number;
  total_warehouses: number;
};

export type BranchListViewer = {
  tier: BranchViewerTier;
  can_create_branch: boolean;
  can_view_lease: boolean;
  managed_branch_ids: string[];
};

export type BranchListResult = {
  viewer: BranchListViewer;
  kpis: BranchListKpis;
  provinces: BranchProvinceOption[];
  employee_options: BranchPersonSummary[];
  items: BranchListItem[];
};

export type BranchDetailPermissions = {
  tier: BranchViewerTier;
  can_view_full_tabs: boolean;
  can_edit_branch_master: boolean;
  can_edit_lease: boolean;
  can_edit_operational_notes: boolean;
  can_view_lease: boolean;
  can_manage_leaders: boolean;
  can_manage_staff_assignments: boolean;
  can_create_warehouse: boolean;
  can_edit_warehouse: boolean;
  can_link_projects: boolean;
  can_manage_attachments: boolean;
};

export type BranchProfileDetail = {
  branch_id: string;
  branch_code: string;
  display_name: string;
  branch_kind: BranchKind;
  lifecycle_status: BranchLifecycleStatus;
  active: boolean;
  address: string;
  province_id: string | null;
  province_name: string | null;
  phone: string;
  email: string;
  latitude: number | null;
  longitude: number | null;
  geofence_radius_meters: number;
  opened_on: string | null;
  closed_on: string | null;
  operational_notes: string;
  current_manager: BranchPersonSummary | null;
  lease: BranchLeaseDetail | null;
  version: number;
  created_at: string;
  updated_at: string;
  updated_by_display_name: string | null;
};

export type BranchLeaderAssignmentItem = {
  assignment_id: string;
  branch_id: string;
  app_user_id: string;
  display_name: string;
  personnel_code: string | null;
  phone: string | null;
  role_kind: BranchLeaderRoleKind;
  valid_from: string;
  valid_to: string | null;
  effective: boolean;
  note: string;
  revoked_at: string | null;
  revoke_reason: string | null;
  assigned_by_display_name: string | null;
  version: number;
  created_at: string;
};

export type BranchStaffAssignmentItem = {
  assignment_id: string;
  app_user_id: string;
  display_name: string;
  personnel_code: string | null;
  phone: string | null;
  valid_from: string;
  valid_to: string | null;
  effective: boolean;
  checked_in_today: boolean;
  version: number;
};

export type BranchLinkedProjectItem = {
  project_id: string;
  project_code: string;
  project_name: string;
  lifecycle_status: string;
  active_worker_count: number;
  open_post_count: number;
};

export type BranchProjectOption = {
  project_id: string;
  project_code: string;
  project_name: string;
  lifecycle_status: string;
  current_branch_id: string | null;
  current_branch_name: string | null;
};

export type BranchWarehouseItem = {
  warehouse_id: string;
  branch_id: string;
  warehouse_code: string;
  display_name: string;
  warehouse_kind: BranchWarehouseKind;
  is_default: boolean;
  custodian_app_user_id: string | null;
  custodian_display_name: string | null;
  address_or_location: string;
  notes: string;
  active: boolean;
  version: number;
  updated_at: string;
};

export type BranchAttachmentItem = {
  attachment_id: string;
  category: BranchAttachmentCategory;
  title: string;
  file_name: string;
  mime_type: "image/webp" | "application/pdf";
  byte_size: number;
  uploaded_by_display_name: string | null;
  created_at: string;
};

export type BranchTimelineEventItem = {
  event_id: string;
  event_kind: string;
  summary: string;
  payload: Record<string, unknown>;
  actor_display_name: string | null;
  occurred_at: string;
};

export type BranchDetailResult = {
  permissions: BranchDetailPermissions;
  profile: BranchProfileDetail;
  provinces: BranchProvinceOption[];
  employee_options: BranchPersonSummary[];
  leaders: BranchLeaderAssignmentItem[];
  staff: {
    active_assigned_count: number;
    checked_in_today_count: number;
    assignments: BranchStaffAssignmentItem[];
  };
  projects: {
    linked_projects: BranchLinkedProjectItem[];
    project_options: BranchProjectOption[];
  };
  warehouses: BranchWarehouseItem[];
  attachments: BranchAttachmentItem[];
  events: BranchTimelineEventItem[];
};

export type BranchUpsertMutationResult = {
  replayed: boolean;
  branch_id: string;
  version: number;
};

export type BranchVersionMutationResult = {
  replayed: boolean;
  version: number;
};

export type BranchAssignmentMutationResult = {
  replayed: boolean;
  assignment_id: string;
};

export type BranchSimpleMutationResult = {
  replayed: boolean;
};

export type BranchWarehouseMutationResult = {
  replayed: boolean;
  warehouse_id: string;
  version: number;
};

export type BranchAttachmentMutationResult = {
  replayed: boolean;
  attachment: BranchAttachmentItem;
};

export type BranchAttachmentAccessMeta = {
  attachment_id: string;
  category: BranchAttachmentCategory;
  file_name: string;
  storage_key: string;
  mime_type: "image/webp" | "application/pdf";
  byte_size: number;
  sha256: string;
};

// ---------------------------------------------------------------------------
// Error Codes & HTTP Mapping
// ---------------------------------------------------------------------------

export const BRANCH_ERROR_CODES = [
  "UNAUTHENTICATED",
  "ACTOR_NOT_AVAILABLE",
  "CSRF_REJECTED",
  "CLIENT_AUTHORITY_FIELD_FORBIDDEN",
  "CONTENT_TYPE_INVALID",
  "BODY_INVALID",
  "IDEMPOTENCY_KEY_INVALID",
  "IDEMPOTENCY_KEY_MISMATCH",
  "IDEMPOTENCY_CONFLICT",
  "BRANCH_FORBIDDEN",
  "BRANCH_NOT_FOUND",
  "BRANCH_PROVINCE_NOT_FOUND",
  "BRANCH_PROJECT_NOT_FOUND",
  "BRANCH_WAREHOUSE_NOT_FOUND",
  "BRANCH_ASSIGNMENT_NOT_FOUND",
  "BRANCH_ATTACHMENT_NOT_FOUND",
  "BRANCH_CODE_CONFLICT",
  "BRANCH_SINGLE_HO_CONFLICT",
  "BRANCH_HO_IMMUTABLE",
  "BRANCH_VERSION_CONFLICT",
  "BRANCH_MANAGER_INTERVAL_OVERLAP",
  "BRANCH_STAFF_ASSIGNMENT_OVERLAP",
  "BRANCH_ASSIGNMENT_ALREADY_CLOSED",
  "BRANCH_WAREHOUSE_CODE_CONFLICT",
  "BRANCH_DEFAULT_WAREHOUSE_CANNOT_DEACTIVATE",
  "BRANCH_TARGET_USER_INVALID",
  "BRANCH_INACTIVE",
  "BRANCH_ATTACHMENT_INVALID",
  "BRANCH_STORAGE_UNAVAILABLE",
  "BRANCH_INPUT_INVALID",
  "BRANCH_UNAVAILABLE",
] as const;

export type BranchErrorCode = (typeof BRANCH_ERROR_CODES)[number];

export const BRANCH_ERROR_MESSAGES: Readonly<Record<BranchErrorCode, string>> =
  Object.freeze({
    UNAUTHENTICATED: "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.",
    ACTOR_NOT_AVAILABLE: "Tài khoản chưa được kích hoạt hoặc không hợp lệ.",
    CSRF_REJECTED: "Yêu cầu không hợp lệ (sai nguồn gốc truy cập).",
    CLIENT_AUTHORITY_FIELD_FORBIDDEN: "Dữ liệu gửi lên chứa trường phân quyền không được phép.",
    CONTENT_TYPE_INVALID: "Định dạng dữ liệu yêu cầu không hợp lệ.",
    BODY_INVALID: "Nội dung yêu cầu không đúng định dạng hoặc vượt quá giới hạn dung lượng.",
    IDEMPOTENCY_KEY_INVALID: "Thiếu hoặc sai định dạng khóa chống gửi trùng (Idempotency-Key UUID).",
    IDEMPOTENCY_KEY_MISMATCH: "Khóa chống gửi trùng (Idempotency-Key) giữa header và body không khớp.",
    IDEMPOTENCY_CONFLICT: "Khóa chống gửi trùng đã được sử dụng cho một nội dung thao tác khác.",
    BRANCH_FORBIDDEN: "Bạn không có quyền thực hiện thao tác này trên hồ sơ chi nhánh.",
    BRANCH_NOT_FOUND: "Không tìm thấy hồ sơ chi nhánh yêu cầu.",
    BRANCH_PROVINCE_NOT_FOUND: "Không tìm thấy tỉnh/thành phố đã chọn.",
    BRANCH_PROJECT_NOT_FOUND: "Không tìm thấy dự án yêu cầu.",
    BRANCH_WAREHOUSE_NOT_FOUND: "Không tìm thấy kho thuộc chi nhánh này.",
    BRANCH_ASSIGNMENT_NOT_FOUND: "Không tìm thấy bản ghi phân công yêu cầu.",
    BRANCH_ATTACHMENT_NOT_FOUND: "Không tìm thấy tệp đính kèm yêu cầu.",
    BRANCH_CODE_CONFLICT: "Mã chi nhánh đã tồn tại trong hệ thống.",
    BRANCH_SINGLE_HO_CONFLICT: "Hệ thống chỉ cho phép duy nhất một Trụ sở chính (HO).",
    BRANCH_HO_IMMUTABLE: "Trụ sở chính (HO) luôn giữ mã HO và trạng thái Đang hoạt động.",
    BRANCH_VERSION_CONFLICT: "Hồ sơ đã được người khác cập nhật. Vui lòng tải lại trang rồi thử lại.",
    BRANCH_MANAGER_INTERVAL_OVERLAP:
      "Khoảng thời gian bổ nhiệm Trưởng chi nhánh hoặc người phụ trách bị trùng lặp.",
    BRANCH_STAFF_ASSIGNMENT_OVERLAP:
      "Nhân sự này đang có lịch phân công chi nhánh trùng khoảng ngày hiệu lực.",
    BRANCH_ASSIGNMENT_ALREADY_CLOSED: "Bản ghi phân công này đã kết thúc hiệu lực trước đó.",
    BRANCH_WAREHOUSE_CODE_CONFLICT: "Mã kho đã tồn tại trong hệ thống.",
    BRANCH_DEFAULT_WAREHOUSE_CANNOT_DEACTIVATE:
      "Không thể ngừng hoạt động kho mặc định của chi nhánh hoặc Trụ sở chính.",
    BRANCH_TARGET_USER_INVALID:
      "Nhân sự được chọn không hợp lệ, đã nghỉ việc hoặc không phải nhân viên nội bộ.",
    BRANCH_INACTIVE: "Chỉ được gán nhân sự vào chi nhánh đang ở trạng thái hoạt động.",
    BRANCH_ATTACHMENT_INVALID:
      "Tệp đính kèm không hợp lệ (chỉ chấp nhận ảnh JPEG/PNG/WebP hoặc PDF tối đa 15MB).",
    BRANCH_STORAGE_UNAVAILABLE: "Kho lưu trữ tệp đính kèm tạm thời chưa sẵn sàng.",
    BRANCH_INPUT_INVALID: "Dữ liệu hồ sơ chi nhánh nhập vào không hợp lệ.",
    BRANCH_UNAVAILABLE: "Hệ thống Quản lý Chi nhánh tạm thời gián đoạn. Vui lòng thử lại sau.",
  });

export function branchErrorMessage(code: BranchErrorCode): string {
  return BRANCH_ERROR_MESSAGES[code] ?? BRANCH_ERROR_MESSAGES.BRANCH_UNAVAILABLE;
}

export function branchHttpStatusForError(code: BranchErrorCode): number {
  switch (code) {
    case "UNAUTHENTICATED":
      return 401;
    case "ACTOR_NOT_AVAILABLE":
    case "CSRF_REJECTED":
    case "BRANCH_FORBIDDEN":
      return 403;
    case "BRANCH_NOT_FOUND":
    case "BRANCH_PROVINCE_NOT_FOUND":
    case "BRANCH_PROJECT_NOT_FOUND":
    case "BRANCH_WAREHOUSE_NOT_FOUND":
    case "BRANCH_ASSIGNMENT_NOT_FOUND":
    case "BRANCH_ATTACHMENT_NOT_FOUND":
      return 404;
    case "IDEMPOTENCY_CONFLICT":
    case "BRANCH_CODE_CONFLICT":
    case "BRANCH_SINGLE_HO_CONFLICT":
    case "BRANCH_VERSION_CONFLICT":
    case "BRANCH_MANAGER_INTERVAL_OVERLAP":
    case "BRANCH_STAFF_ASSIGNMENT_OVERLAP":
    case "BRANCH_ASSIGNMENT_ALREADY_CLOSED":
    case "BRANCH_WAREHOUSE_CODE_CONFLICT":
      return 409;
    case "CLIENT_AUTHORITY_FIELD_FORBIDDEN":
    case "CONTENT_TYPE_INVALID":
    case "BODY_INVALID":
    case "IDEMPOTENCY_KEY_INVALID":
    case "IDEMPOTENCY_KEY_MISMATCH":
    case "BRANCH_HO_IMMUTABLE":
    case "BRANCH_DEFAULT_WAREHOUSE_CANNOT_DEACTIVATE":
    case "BRANCH_TARGET_USER_INVALID":
    case "BRANCH_INACTIVE":
    case "BRANCH_ATTACHMENT_INVALID":
    case "BRANCH_INPUT_INVALID":
      return 400;
    case "BRANCH_STORAGE_UNAVAILABLE":
    case "BRANCH_UNAVAILABLE":
    default:
      return 503;
  }
}

// ---------------------------------------------------------------------------
// Strict Input Parsers & Validators
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function normalizeZero(value: number): number {
  return Object.is(value, -0) ? 0 : value;
}

export function isBranchUuid(value: unknown): value is string {
  return typeof value === "string" && BRANCH_UUID_PATTERN.test(value.trim());
}

export function isValidBranchCalendarDate(value: unknown): value is string {
  return (
    typeof value === "string" &&
    BRANCH_DATE_PATTERN.test(value) &&
    isRealCalendarDate(value)
  );
}

function hasOnlyAllowedKeys(
  record: Record<string, unknown>,
  allowedKeys: ReadonlySet<string>,
): boolean {
  for (const key of Object.keys(record)) {
    if (!allowedKeys.has(key)) return false;
  }
  return true;
}

export function resolveBranchIdempotencyKey(
  headerKey: string | null | undefined,
  bodyKey?: unknown,
): { ok: true; key: string } | { ok: false; code: BranchErrorCode } {
  const normalizedHeader =
    typeof headerKey === "string" && headerKey.trim() !== ""
      ? headerKey.trim().toLowerCase()
      : null;

  if (normalizedHeader !== null && !BRANCH_UUID_PATTERN.test(normalizedHeader)) {
    return { ok: false, code: "IDEMPOTENCY_KEY_INVALID" };
  }

  let normalizedBody: string | null = null;
  if (bodyKey !== undefined && bodyKey !== null && bodyKey !== "") {
    if (typeof bodyKey !== "string" || !BRANCH_UUID_PATTERN.test(bodyKey.trim())) {
      return { ok: false, code: "IDEMPOTENCY_KEY_INVALID" };
    }
    normalizedBody = bodyKey.trim().toLowerCase();
  }

  if (
    normalizedHeader !== null &&
    normalizedBody !== null &&
    normalizedHeader !== normalizedBody
  ) {
    return { ok: false, code: "IDEMPOTENCY_KEY_MISMATCH" };
  }

  const resolved = normalizedHeader ?? normalizedBody;
  if (!resolved) {
    return { ok: false, code: "IDEMPOTENCY_KEY_INVALID" };
  }
  return { ok: true, key: resolved };
}

export type ParsedBranchListQuery = {
  search: string | null;
  lifecycle_group: BranchLifecycleGroup;
  branch_kind: "ALL" | BranchKind;
};

const ALLOWED_LIST_QUERY_KEYS = new Set(["q", "lifecycle_group", "branch_kind"]);

export function parseBranchListQuery(
  searchParams: URLSearchParams,
): { ok: true; value: ParsedBranchListQuery } | { ok: false; code: BranchErrorCode } {
  for (const key of searchParams.keys()) {
    if (!ALLOWED_LIST_QUERY_KEYS.has(key)) {
      return { ok: false, code: "BRANCH_INPUT_INVALID" };
    }
  }

  const rawQ = searchParams.get("q");
  let search: string | null = null;
  if (rawQ !== null) {
    const trimmed = rawQ.trim();
    if (trimmed.length > 160 || SINGLE_LINE_CONTROL_CHAR_PATTERN.test(trimmed)) {
      return { ok: false, code: "BRANCH_INPUT_INVALID" };
    }
    search = trimmed === "" ? null : trimmed;
  }

  const rawLifecycle = (searchParams.get("lifecycle_group") ?? "ALL").trim().toUpperCase();
  if (!(BRANCH_LIFECYCLE_GROUPS as readonly string[]).includes(rawLifecycle)) {
    return { ok: false, code: "BRANCH_INPUT_INVALID" };
  }

  const rawKind = (searchParams.get("branch_kind") ?? "ALL").trim().toUpperCase();
  if (rawKind !== "ALL" && !(BRANCH_KINDS as readonly string[]).includes(rawKind)) {
    return { ok: false, code: "BRANCH_INPUT_INVALID" };
  }

  return {
    ok: true,
    value: {
      search,
      lifecycle_group: rawLifecycle as BranchLifecycleGroup,
      branch_kind: rawKind as "ALL" | BranchKind,
    },
  };
}

export type ParsedUpsertBranchInput = {
  branch_code: string;
  display_name: string;
  branch_kind: BranchKind;
  lifecycle_status: BranchLifecycleStatus;
  address: string;
  province_id: string | null;
  phone: string;
  email: string;
  latitude: number | null;
  longitude: number | null;
  geofence_radius_meters: number;
  opened_on: string | null;
  closed_on: string | null;
  operational_notes: string | null;
  expected_version: number;
  idempotency_key: string;
};

const CREATE_BRANCH_ALLOWED_KEYS = new Set([
  "branch_code",
  "display_name",
  "branch_kind",
  "lifecycle_status",
  "address",
  "province_id",
  "phone",
  "email",
  "latitude",
  "longitude",
  "geofence_radius_meters",
  "opened_on",
  "closed_on",
  "operational_notes",
  "idempotency_key",
]);

const UPDATE_BRANCH_ALLOWED_KEYS = new Set([
  ...CREATE_BRANCH_ALLOWED_KEYS,
  "expected_version",
]);

function parseCommonBranchMasterFields(
  body: Record<string, unknown>,
  mode: "create" | "update",
): { ok: true; value: Omit<ParsedUpsertBranchInput, "idempotency_key"> } | { ok: false; code: BranchErrorCode } {
  const branchCode =
    typeof body.branch_code === "string" ? body.branch_code.trim().toUpperCase() : "";
  const displayName =
    typeof body.display_name === "string" ? body.display_name.trim() : "";

  if (
    !BRANCH_CODE_PATTERN.test(branchCode) ||
    displayName.length < 1 ||
    displayName.length > 256 ||
    SINGLE_LINE_CONTROL_CHAR_PATTERN.test(displayName)
  ) {
    return { ok: false, code: "BRANCH_INPUT_INVALID" };
  }

  const rawKind =
    body.branch_kind === undefined || body.branch_kind === null
      ? "BRANCH"
      : typeof body.branch_kind === "string"
        ? body.branch_kind.trim().toUpperCase()
        : "";
  if (!(BRANCH_KINDS as readonly string[]).includes(rawKind)) {
    return { ok: false, code: "BRANCH_INPUT_INVALID" };
  }

  const rawLifecycle =
    body.lifecycle_status === undefined || body.lifecycle_status === null
      ? mode === "create"
        ? "ACTIVE"
        : ""
      : typeof body.lifecycle_status === "string"
        ? body.lifecycle_status.trim().toUpperCase()
        : "";
  if (!(BRANCH_LIFECYCLE_STATUSES as readonly string[]).includes(rawLifecycle)) {
    return { ok: false, code: "BRANCH_INPUT_INVALID" };
  }

  const address =
    body.address === undefined || body.address === null
      ? ""
      : typeof body.address === "string"
        ? body.address.trim()
        : null;
  if (address === null || address.length > 500 || MULTILINE_CONTROL_CHAR_PATTERN.test(address)) {
    return { ok: false, code: "BRANCH_INPUT_INVALID" };
  }

  let provinceId: string | null = null;
  if (body.province_id !== undefined && body.province_id !== null && body.province_id !== "") {
    if (!isBranchUuid(body.province_id)) {
      return { ok: false, code: "BRANCH_INPUT_INVALID" };
    }
    provinceId = body.province_id.trim().toLowerCase();
  }

  const phone =
    body.phone === undefined || body.phone === null
      ? ""
      : typeof body.phone === "string"
        ? body.phone.trim()
        : null;
  if (phone === null || phone.length > 32 || SINGLE_LINE_CONTROL_CHAR_PATTERN.test(phone)) {
    return { ok: false, code: "BRANCH_INPUT_INVALID" };
  }

  const email =
    body.email === undefined || body.email === null
      ? ""
      : typeof body.email === "string"
        ? body.email.trim()
        : null;
  if (email === null || email.length > 160 || SINGLE_LINE_CONTROL_CHAR_PATTERN.test(email)) {
    return { ok: false, code: "BRANCH_INPUT_INVALID" };
  }

  const rawLat = body.latitude === undefined ? null : body.latitude;
  const rawLon = body.longitude === undefined ? null : body.longitude;
  if ((rawLat === null) !== (rawLon === null)) {
    return { ok: false, code: "BRANCH_INPUT_INVALID" };
  }
  let latitude: number | null = null;
  let longitude: number | null = null;
  if (rawLat !== null && rawLon !== null) {
    if (
      !isFiniteNumber(rawLat) ||
      rawLat < -90 ||
      rawLat > 90 ||
      !isFiniteNumber(rawLon) ||
      rawLon < -180 ||
      rawLon > 180
    ) {
      return { ok: false, code: "BRANCH_INPUT_INVALID" };
    }
    latitude = normalizeZero(rawLat);
    longitude = normalizeZero(rawLon);
  }

  const radius =
    body.geofence_radius_meters === undefined || body.geofence_radius_meters === null
      ? 200
      : body.geofence_radius_meters;
  if (
    typeof radius !== "number" ||
    !Number.isSafeInteger(radius) ||
    radius < 50 ||
    radius > 2000
  ) {
    return { ok: false, code: "BRANCH_INPUT_INVALID" };
  }

  let openedOn: string | null = null;
  if (body.opened_on !== undefined && body.opened_on !== null && body.opened_on !== "") {
    if (!isValidBranchCalendarDate(body.opened_on)) {
      return { ok: false, code: "BRANCH_INPUT_INVALID" };
    }
    openedOn = body.opened_on;
  }

  let closedOn: string | null = null;
  if (body.closed_on !== undefined && body.closed_on !== null && body.closed_on !== "") {
    if (!isValidBranchCalendarDate(body.closed_on)) {
      return { ok: false, code: "BRANCH_INPUT_INVALID" };
    }
    closedOn = body.closed_on;
  }

  if (openedOn !== null && closedOn !== null && closedOn < openedOn) {
    return { ok: false, code: "BRANCH_INPUT_INVALID" };
  }

  let operationalNotes: string | null = mode === "create" ? "" : null;
  if (body.operational_notes !== undefined && body.operational_notes !== null) {
    if (typeof body.operational_notes !== "string") {
      return { ok: false, code: "BRANCH_INPUT_INVALID" };
    }
    const trimmedNotes = body.operational_notes.trim();
    if (trimmedNotes.length > 4000 || MULTILINE_CONTROL_CHAR_PATTERN.test(trimmedNotes)) {
      return { ok: false, code: "BRANCH_INPUT_INVALID" };
    }
    operationalNotes = trimmedNotes;
  }

  let expectedVersion = 0;
  if (mode === "update") {
    if (
      typeof body.expected_version !== "number" ||
      !Number.isSafeInteger(body.expected_version) ||
      body.expected_version < 1
    ) {
      return { ok: false, code: "BRANCH_INPUT_INVALID" };
    }
    expectedVersion = body.expected_version;
  }

  return {
    ok: true,
    value: {
      branch_code: branchCode,
      display_name: displayName,
      branch_kind: rawKind as BranchKind,
      lifecycle_status: rawLifecycle as BranchLifecycleStatus,
      address,
      province_id: provinceId,
      phone,
      email,
      latitude,
      longitude,
      geofence_radius_meters: radius,
      opened_on: openedOn,
      closed_on: closedOn,
      operational_notes: operationalNotes,
      expected_version: expectedVersion,
    },
  };
}

export function parseCreateBranchBody(
  body: unknown,
  headerIdempotencyKey?: string | null,
): { ok: true; value: ParsedUpsertBranchInput } | { ok: false; code: BranchErrorCode } {
  if (!isRecord(body) || !hasOnlyAllowedKeys(body, CREATE_BRANCH_ALLOWED_KEYS)) {
    return { ok: false, code: "BRANCH_INPUT_INVALID" };
  }
  const idem = resolveBranchIdempotencyKey(headerIdempotencyKey, body.idempotency_key);
  if (!idem.ok) return idem;
  const parsed = parseCommonBranchMasterFields(body, "create");
  if (!parsed.ok) return parsed;
  return { ok: true, value: { ...parsed.value, idempotency_key: idem.key } };
}

export function parseUpdateBranchBody(
  body: unknown,
  headerIdempotencyKey?: string | null,
): { ok: true; value: ParsedUpsertBranchInput } | { ok: false; code: BranchErrorCode } {
  if (!isRecord(body) || !hasOnlyAllowedKeys(body, UPDATE_BRANCH_ALLOWED_KEYS)) {
    return { ok: false, code: "BRANCH_INPUT_INVALID" };
  }
  const idem = resolveBranchIdempotencyKey(headerIdempotencyKey, body.idempotency_key);
  if (!idem.ok) return idem;
  const parsed = parseCommonBranchMasterFields(body, "update");
  if (!parsed.ok) return parsed;
  return { ok: true, value: { ...parsed.value, idempotency_key: idem.key } };
}

export type ParsedUpdateBranchNotesInput = {
  operational_notes: string;
  expected_version: number;
  idempotency_key: string;
};

const UPDATE_NOTES_ALLOWED_KEYS = new Set([
  "operational_notes",
  "expected_version",
  "idempotency_key",
]);

export function parseUpdateBranchNotesBody(
  body: unknown,
  headerIdempotencyKey?: string | null,
): { ok: true; value: ParsedUpdateBranchNotesInput } | { ok: false; code: BranchErrorCode } {
  if (!isRecord(body) || !hasOnlyAllowedKeys(body, UPDATE_NOTES_ALLOWED_KEYS)) {
    return { ok: false, code: "BRANCH_INPUT_INVALID" };
  }
  const idem = resolveBranchIdempotencyKey(headerIdempotencyKey, body.idempotency_key);
  if (!idem.ok) return idem;

  if (typeof body.operational_notes !== "string") {
    return { ok: false, code: "BRANCH_INPUT_INVALID" };
  }
  const notes = body.operational_notes.trim();
  if (notes.length > 4000 || MULTILINE_CONTROL_CHAR_PATTERN.test(notes)) {
    return { ok: false, code: "BRANCH_INPUT_INVALID" };
  }
  if (
    typeof body.expected_version !== "number" ||
    !Number.isSafeInteger(body.expected_version) ||
    body.expected_version < 1
  ) {
    return { ok: false, code: "BRANCH_INPUT_INVALID" };
  }

  return {
    ok: true,
    value: {
      operational_notes: notes,
      expected_version: body.expected_version,
      idempotency_key: idem.key,
    },
  };
}

export type ParsedUpdateBranchLeaseInput = {
  landlord_name: string | null;
  landlord_phone: string | null;
  area_sqm: number | null;
  monthly_rent_vnd: number | null;
  deposit_vnd: number | null;
  start_date: string | null;
  end_date: string | null;
  payment_day: number | null;
  expected_version: number;
  idempotency_key: string;
};

const UPDATE_LEASE_ALLOWED_KEYS = new Set([
  "landlord_name",
  "landlord_phone",
  "area_sqm",
  "monthly_rent_vnd",
  "deposit_vnd",
  "start_date",
  "end_date",
  "payment_day",
  "expected_version",
  "idempotency_key",
]);

export function parseUpdateBranchLeaseBody(
  body: unknown,
  headerIdempotencyKey?: string | null,
): { ok: true; value: ParsedUpdateBranchLeaseInput } | { ok: false; code: BranchErrorCode } {
  if (!isRecord(body) || !hasOnlyAllowedKeys(body, UPDATE_LEASE_ALLOWED_KEYS)) {
    return { ok: false, code: "BRANCH_INPUT_INVALID" };
  }
  const idem = resolveBranchIdempotencyKey(headerIdempotencyKey, body.idempotency_key);
  if (!idem.ok) return idem;

  let landlordName: string | null = null;
  if (body.landlord_name !== undefined && body.landlord_name !== null) {
    if (typeof body.landlord_name !== "string") {
      return { ok: false, code: "BRANCH_INPUT_INVALID" };
    }
    const trimmed = body.landlord_name.trim();
    if (trimmed.length > 256 || SINGLE_LINE_CONTROL_CHAR_PATTERN.test(trimmed)) {
      return { ok: false, code: "BRANCH_INPUT_INVALID" };
    }
    landlordName = trimmed === "" ? null : trimmed;
  }

  let landlordPhone: string | null = null;
  if (body.landlord_phone !== undefined && body.landlord_phone !== null) {
    if (typeof body.landlord_phone !== "string") {
      return { ok: false, code: "BRANCH_INPUT_INVALID" };
    }
    const trimmed = body.landlord_phone.trim();
    if (trimmed.length > 32 || SINGLE_LINE_CONTROL_CHAR_PATTERN.test(trimmed)) {
      return { ok: false, code: "BRANCH_INPUT_INVALID" };
    }
    landlordPhone = trimmed === "" ? null : trimmed;
  }

  let areaSqm: number | null = null;
  if (body.area_sqm !== undefined && body.area_sqm !== null) {
    if (!isFiniteNumber(body.area_sqm) || body.area_sqm <= 0 || body.area_sqm > 1_000_000) {
      return { ok: false, code: "BRANCH_INPUT_INVALID" };
    }
    areaSqm = Math.round(body.area_sqm * 100) / 100;
  }

  let monthlyRentVnd: number | null = null;
  if (body.monthly_rent_vnd !== undefined && body.monthly_rent_vnd !== null) {
    if (
      typeof body.monthly_rent_vnd !== "number" ||
      !Number.isSafeInteger(body.monthly_rent_vnd) ||
      body.monthly_rent_vnd < 0 ||
      body.monthly_rent_vnd > 100_000_000_000
    ) {
      return { ok: false, code: "BRANCH_INPUT_INVALID" };
    }
    monthlyRentVnd = body.monthly_rent_vnd;
  }

  let depositVnd: number | null = null;
  if (body.deposit_vnd !== undefined && body.deposit_vnd !== null) {
    if (
      typeof body.deposit_vnd !== "number" ||
      !Number.isSafeInteger(body.deposit_vnd) ||
      body.deposit_vnd < 0 ||
      body.deposit_vnd > 100_000_000_000
    ) {
      return { ok: false, code: "BRANCH_INPUT_INVALID" };
    }
    depositVnd = body.deposit_vnd;
  }

  let startDate: string | null = null;
  if (body.start_date !== undefined && body.start_date !== null && body.start_date !== "") {
    if (!isValidBranchCalendarDate(body.start_date)) {
      return { ok: false, code: "BRANCH_INPUT_INVALID" };
    }
    startDate = body.start_date;
  }

  let endDate: string | null = null;
  if (body.end_date !== undefined && body.end_date !== null && body.end_date !== "") {
    if (!isValidBranchCalendarDate(body.end_date)) {
      return { ok: false, code: "BRANCH_INPUT_INVALID" };
    }
    endDate = body.end_date;
  }

  if (startDate !== null && endDate !== null && endDate < startDate) {
    return { ok: false, code: "BRANCH_INPUT_INVALID" };
  }

  let paymentDay: number | null = null;
  if (body.payment_day !== undefined && body.payment_day !== null) {
    if (
      typeof body.payment_day !== "number" ||
      !Number.isSafeInteger(body.payment_day) ||
      body.payment_day < 1 ||
      body.payment_day > 31
    ) {
      return { ok: false, code: "BRANCH_INPUT_INVALID" };
    }
    paymentDay = body.payment_day;
  }

  if (
    typeof body.expected_version !== "number" ||
    !Number.isSafeInteger(body.expected_version) ||
    body.expected_version < 1
  ) {
    return { ok: false, code: "BRANCH_INPUT_INVALID" };
  }

  return {
    ok: true,
    value: {
      landlord_name: landlordName,
      landlord_phone: landlordPhone,
      area_sqm: areaSqm,
      monthly_rent_vnd: monthlyRentVnd,
      deposit_vnd: depositVnd,
      start_date: startDate,
      end_date: endDate,
      payment_day: paymentDay,
      expected_version: body.expected_version,
      idempotency_key: idem.key,
    },
  };
}

export type ParsedAssignBranchLeaderInput = {
  app_user_id: string;
  role_kind: BranchLeaderRoleKind;
  valid_from: string;
  note: string;
  idempotency_key: string;
};

const ASSIGN_LEADER_ALLOWED_KEYS = new Set([
  "app_user_id",
  "role_kind",
  "valid_from",
  "note",
  "idempotency_key",
]);

export function parseAssignBranchLeaderBody(
  body: unknown,
  headerIdempotencyKey?: string | null,
): { ok: true; value: ParsedAssignBranchLeaderInput } | { ok: false; code: BranchErrorCode } {
  if (!isRecord(body) || !hasOnlyAllowedKeys(body, ASSIGN_LEADER_ALLOWED_KEYS)) {
    return { ok: false, code: "BRANCH_INPUT_INVALID" };
  }
  const idem = resolveBranchIdempotencyKey(headerIdempotencyKey, body.idempotency_key);
  if (!idem.ok) return idem;

  if (!isBranchUuid(body.app_user_id) || !isValidBranchCalendarDate(body.valid_from)) {
    return { ok: false, code: "BRANCH_INPUT_INVALID" };
  }

  const roleKind =
    typeof body.role_kind === "string" ? body.role_kind.trim().toUpperCase() : "";
  if (!(BRANCH_LEADER_ROLE_KINDS as readonly string[]).includes(roleKind)) {
    return { ok: false, code: "BRANCH_INPUT_INVALID" };
  }

  const note =
    body.note === undefined || body.note === null
      ? ""
      : typeof body.note === "string"
        ? body.note.trim()
        : null;
  if (note === null || note.length > 1000 || MULTILINE_CONTROL_CHAR_PATTERN.test(note)) {
    return { ok: false, code: "BRANCH_INPUT_INVALID" };
  }

  return {
    ok: true,
    value: {
      app_user_id: body.app_user_id.trim().toLowerCase(),
      role_kind: roleKind as BranchLeaderRoleKind,
      valid_from: body.valid_from,
      note,
      idempotency_key: idem.key,
    },
  };
}

export type ParsedRevokeBranchLeaderInput = {
  valid_to: string | null;
  reason: string | null;
  expected_version: number;
  idempotency_key: string;
};

const REVOKE_LEADER_ALLOWED_KEYS = new Set([
  "valid_to",
  "reason",
  "expected_version",
  "idempotency_key",
]);

export function parseRevokeBranchLeaderBody(
  body: unknown,
  headerIdempotencyKey?: string | null,
): { ok: true; value: ParsedRevokeBranchLeaderInput } | { ok: false; code: BranchErrorCode } {
  if (!isRecord(body) || !hasOnlyAllowedKeys(body, REVOKE_LEADER_ALLOWED_KEYS)) {
    return { ok: false, code: "BRANCH_INPUT_INVALID" };
  }
  const idem = resolveBranchIdempotencyKey(headerIdempotencyKey, body.idempotency_key);
  if (!idem.ok) return idem;

  let validTo: string | null = null;
  if (body.valid_to !== undefined && body.valid_to !== null && body.valid_to !== "") {
    if (!isValidBranchCalendarDate(body.valid_to)) {
      return { ok: false, code: "BRANCH_INPUT_INVALID" };
    }
    validTo = body.valid_to;
  }

  let reason: string | null = null;
  if (body.reason !== undefined && body.reason !== null) {
    if (typeof body.reason !== "string") {
      return { ok: false, code: "BRANCH_INPUT_INVALID" };
    }
    const trimmed = body.reason.trim();
    if (trimmed.length > 1000 || MULTILINE_CONTROL_CHAR_PATTERN.test(trimmed)) {
      return { ok: false, code: "BRANCH_INPUT_INVALID" };
    }
    reason = trimmed === "" ? null : trimmed;
  }

  if (
    typeof body.expected_version !== "number" ||
    !Number.isSafeInteger(body.expected_version) ||
    body.expected_version < 1
  ) {
    return { ok: false, code: "BRANCH_INPUT_INVALID" };
  }

  return {
    ok: true,
    value: {
      valid_to: validTo,
      reason,
      expected_version: body.expected_version,
      idempotency_key: idem.key,
    },
  };
}

export type ParsedAssignBranchStaffInput = {
  app_user_id: string;
  valid_from: string;
  idempotency_key: string;
};

const ASSIGN_STAFF_ALLOWED_KEYS = new Set([
  "app_user_id",
  "valid_from",
  "idempotency_key",
]);

export function parseAssignBranchStaffBody(
  body: unknown,
  headerIdempotencyKey?: string | null,
): { ok: true; value: ParsedAssignBranchStaffInput } | { ok: false; code: BranchErrorCode } {
  if (!isRecord(body) || !hasOnlyAllowedKeys(body, ASSIGN_STAFF_ALLOWED_KEYS)) {
    return { ok: false, code: "BRANCH_INPUT_INVALID" };
  }
  const idem = resolveBranchIdempotencyKey(headerIdempotencyKey, body.idempotency_key);
  if (!idem.ok) return idem;

  if (!isBranchUuid(body.app_user_id) || !isValidBranchCalendarDate(body.valid_from)) {
    return { ok: false, code: "BRANCH_INPUT_INVALID" };
  }

  return {
    ok: true,
    value: {
      app_user_id: body.app_user_id.trim().toLowerCase(),
      valid_from: body.valid_from,
      idempotency_key: idem.key,
    },
  };
}

export type ParsedUnassignBranchStaffInput = {
  valid_to: string | null;
  expected_version: number;
  idempotency_key: string;
};

const UNASSIGN_STAFF_ALLOWED_KEYS = new Set([
  "valid_to",
  "expected_version",
  "idempotency_key",
]);

export function parseUnassignBranchStaffBody(
  body: unknown,
  headerIdempotencyKey?: string | null,
): { ok: true; value: ParsedUnassignBranchStaffInput } | { ok: false; code: BranchErrorCode } {
  if (!isRecord(body) || !hasOnlyAllowedKeys(body, UNASSIGN_STAFF_ALLOWED_KEYS)) {
    return { ok: false, code: "BRANCH_INPUT_INVALID" };
  }
  const idem = resolveBranchIdempotencyKey(headerIdempotencyKey, body.idempotency_key);
  if (!idem.ok) return idem;

  let validTo: string | null = null;
  if (body.valid_to !== undefined && body.valid_to !== null && body.valid_to !== "") {
    if (!isValidBranchCalendarDate(body.valid_to)) {
      return { ok: false, code: "BRANCH_INPUT_INVALID" };
    }
    validTo = body.valid_to;
  }

  if (
    typeof body.expected_version !== "number" ||
    !Number.isSafeInteger(body.expected_version) ||
    body.expected_version < 1
  ) {
    return { ok: false, code: "BRANCH_INPUT_INVALID" };
  }

  return {
    ok: true,
    value: {
      valid_to: validTo,
      expected_version: body.expected_version,
      idempotency_key: idem.key,
    },
  };
}

export type ParsedCreateBranchWarehouseInput = {
  warehouse_code: string;
  display_name: string;
  warehouse_kind: BranchWarehouseKind;
  custodian_app_user_id: string | null;
  address_or_location: string;
  notes: string;
  idempotency_key: string;
};

const CREATE_WAREHOUSE_ALLOWED_KEYS = new Set([
  "warehouse_code",
  "display_name",
  "warehouse_kind",
  "custodian_app_user_id",
  "address_or_location",
  "notes",
  "idempotency_key",
]);

export function parseCreateBranchWarehouseBody(
  body: unknown,
  headerIdempotencyKey?: string | null,
): { ok: true; value: ParsedCreateBranchWarehouseInput } | { ok: false; code: BranchErrorCode } {
  if (!isRecord(body) || !hasOnlyAllowedKeys(body, CREATE_WAREHOUSE_ALLOWED_KEYS)) {
    return { ok: false, code: "BRANCH_INPUT_INVALID" };
  }
  const idem = resolveBranchIdempotencyKey(headerIdempotencyKey, body.idempotency_key);
  if (!idem.ok) return idem;

  const code =
    typeof body.warehouse_code === "string" ? body.warehouse_code.trim().toUpperCase() : "";
  const displayName =
    typeof body.display_name === "string" ? body.display_name.trim() : "";
  const kind =
    typeof body.warehouse_kind === "string" ? body.warehouse_kind.trim().toUpperCase() : "";

  if (
    !BRANCH_WAREHOUSE_CODE_PATTERN.test(code) ||
    displayName.length < 1 ||
    displayName.length > 256 ||
    SINGLE_LINE_CONTROL_CHAR_PATTERN.test(displayName) ||
    !(BRANCH_WAREHOUSE_KINDS as readonly string[]).includes(kind)
  ) {
    return { ok: false, code: "BRANCH_INPUT_INVALID" };
  }

  let custodianId: string | null = null;
  if (
    body.custodian_app_user_id !== undefined &&
    body.custodian_app_user_id !== null &&
    body.custodian_app_user_id !== ""
  ) {
    if (!isBranchUuid(body.custodian_app_user_id)) {
      return { ok: false, code: "BRANCH_INPUT_INVALID" };
    }
    custodianId = body.custodian_app_user_id.trim().toLowerCase();
  }

  const addr =
    body.address_or_location === undefined || body.address_or_location === null
      ? ""
      : typeof body.address_or_location === "string"
        ? body.address_or_location.trim()
        : null;
  const notes =
    body.notes === undefined || body.notes === null
      ? ""
      : typeof body.notes === "string"
        ? body.notes.trim()
        : null;

  if (
    addr === null ||
    addr.length > 500 ||
    MULTILINE_CONTROL_CHAR_PATTERN.test(addr) ||
    notes === null ||
    notes.length > 2000 ||
    MULTILINE_CONTROL_CHAR_PATTERN.test(notes)
  ) {
    return { ok: false, code: "BRANCH_INPUT_INVALID" };
  }

  return {
    ok: true,
    value: {
      warehouse_code: code,
      display_name: displayName,
      warehouse_kind: kind as BranchWarehouseKind,
      custodian_app_user_id: custodianId,
      address_or_location: addr,
      notes,
      idempotency_key: idem.key,
    },
  };
}

export type ParsedUpdateBranchWarehouseInput = {
  display_name: string;
  warehouse_kind: BranchWarehouseKind;
  custodian_app_user_id: string | null;
  address_or_location: string;
  notes: string;
  active: boolean;
  expected_version: number;
  idempotency_key: string;
};

const UPDATE_WAREHOUSE_ALLOWED_KEYS = new Set([
  "display_name",
  "warehouse_kind",
  "custodian_app_user_id",
  "address_or_location",
  "notes",
  "active",
  "expected_version",
  "idempotency_key",
]);

export function parseUpdateBranchWarehouseBody(
  body: unknown,
  headerIdempotencyKey?: string | null,
): { ok: true; value: ParsedUpdateBranchWarehouseInput } | { ok: false; code: BranchErrorCode } {
  if (!isRecord(body) || !hasOnlyAllowedKeys(body, UPDATE_WAREHOUSE_ALLOWED_KEYS)) {
    return { ok: false, code: "BRANCH_INPUT_INVALID" };
  }
  const idem = resolveBranchIdempotencyKey(headerIdempotencyKey, body.idempotency_key);
  if (!idem.ok) return idem;

  const displayName =
    typeof body.display_name === "string" ? body.display_name.trim() : "";
  const kind =
    typeof body.warehouse_kind === "string" ? body.warehouse_kind.trim().toUpperCase() : "";

  if (
    displayName.length < 1 ||
    displayName.length > 256 ||
    SINGLE_LINE_CONTROL_CHAR_PATTERN.test(displayName) ||
    !(BRANCH_WAREHOUSE_KINDS as readonly string[]).includes(kind) ||
    typeof body.active !== "boolean" ||
    typeof body.expected_version !== "number" ||
    !Number.isSafeInteger(body.expected_version) ||
    body.expected_version < 1
  ) {
    return { ok: false, code: "BRANCH_INPUT_INVALID" };
  }

  let custodianId: string | null = null;
  if (
    body.custodian_app_user_id !== undefined &&
    body.custodian_app_user_id !== null &&
    body.custodian_app_user_id !== ""
  ) {
    if (!isBranchUuid(body.custodian_app_user_id)) {
      return { ok: false, code: "BRANCH_INPUT_INVALID" };
    }
    custodianId = body.custodian_app_user_id.trim().toLowerCase();
  }

  const addr =
    body.address_or_location === undefined || body.address_or_location === null
      ? ""
      : typeof body.address_or_location === "string"
        ? body.address_or_location.trim()
        : null;
  const notes =
    body.notes === undefined || body.notes === null
      ? ""
      : typeof body.notes === "string"
        ? body.notes.trim()
        : null;

  if (
    addr === null ||
    addr.length > 500 ||
    MULTILINE_CONTROL_CHAR_PATTERN.test(addr) ||
    notes === null ||
    notes.length > 2000 ||
    MULTILINE_CONTROL_CHAR_PATTERN.test(notes)
  ) {
    return { ok: false, code: "BRANCH_INPUT_INVALID" };
  }

  return {
    ok: true,
    value: {
      display_name: displayName,
      warehouse_kind: kind as BranchWarehouseKind,
      custodian_app_user_id: custodianId,
      address_or_location: addr,
      notes,
      active: body.active,
      expected_version: body.expected_version,
      idempotency_key: idem.key,
    },
  };
}

export type ParsedSetBranchProjectInput = {
  project_id: string;
  linked: boolean;
  idempotency_key: string;
};

const SET_PROJECT_ALLOWED_KEYS = new Set(["project_id", "linked", "idempotency_key"]);

export function parseSetBranchProjectBody(
  body: unknown,
  headerIdempotencyKey?: string | null,
): { ok: true; value: ParsedSetBranchProjectInput } | { ok: false; code: BranchErrorCode } {
  if (!isRecord(body) || !hasOnlyAllowedKeys(body, SET_PROJECT_ALLOWED_KEYS)) {
    return { ok: false, code: "BRANCH_INPUT_INVALID" };
  }
  const idem = resolveBranchIdempotencyKey(headerIdempotencyKey, body.idempotency_key);
  if (!idem.ok) return idem;

  const projectId =
    typeof body.project_id === "string" ? body.project_id.trim() : "";
  if (!BRANCH_PROJECT_ID_PATTERN.test(projectId) || typeof body.linked !== "boolean") {
    return { ok: false, code: "BRANCH_INPUT_INVALID" };
  }

  return {
    ok: true,
    value: {
      project_id: projectId,
      linked: body.linked,
      idempotency_key: idem.key,
    },
  };
}

export function parseBranchAttachmentCategory(
  raw: unknown,
): BranchAttachmentCategory | null {
  if (typeof raw !== "string") return null;
  const upper = raw.trim().toUpperCase();
  return (BRANCH_ATTACHMENT_CATEGORIES as readonly string[]).includes(upper)
    ? (upper as BranchAttachmentCategory)
    : null;
}

export function parseBranchAttachmentTitle(raw: unknown): string | null {
  if (raw === undefined || raw === null) return "";
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (trimmed.length > 256 || SINGLE_LINE_CONTROL_CHAR_PATTERN.test(trimmed)) {
    return null;
  }
  return trimmed;
}
