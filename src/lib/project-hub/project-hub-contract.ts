import { isRealCalendarDate } from "../analytics/identity/identity-shared.mjs";
import { hasExactKeysWithOptionalReason, projectOptionalActionReason } from "../direct-entry/action-reason.ts";

/**
 * Project Hub 360 — Shared contract, strict request validators,
 * fail-closed response projectors, and sanitized Vietnamese error messages.
 *
 * Pure module (no server-only / node:* imports) so client components and UI tests
 * can import types and error helpers directly.
 */

export const PROJECT_HUB_MAX_JSON_BYTES = 32 * 1024;
export const PROJECT_HUB_REASON_MAX_LENGTH = 4000;
export const PROJECT_HUB_SEARCH_MAX_LENGTH = 200;
export const PROJECT_HUB_TEXT_MAX_LENGTH = 256;
export const PROJECT_HUB_ADDRESS_MAX_LENGTH = 500;
export const PROJECT_HUB_NOTES_MAX_LENGTH = 4000;
export const PROJECT_HUB_DEFAULT_LIMIT = 50;
export const PROJECT_HUB_MAX_LIMIT = 100;
export const PROJECT_HUB_DEFAULT_TIMELINE_LIMIT = 30;
export const PROJECT_HUB_DEFAULT_RADIUS_METERS = 200;
export const PROJECT_HUB_MIN_RADIUS_METERS = 50;
export const PROJECT_HUB_MAX_RADIUS_METERS = 2000;

export const PROJECT_HUB_UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const PROJECT_HUB_PROJECT_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;
export const PROJECT_HUB_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const CONTROL_CHAR_PATTERN = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/;
const DECIMAL_STRING_PATTERN = /^-?\d+(?:\.\d+)?$/;

export const PROJECT_HUB_LIFECYCLE_STATUSES = [
  "PREPARING",
  "ACTIVE",
  "PAUSED",
  "CLOSED",
] as const;
export type ProjectHubLifecycleStatus = (typeof PROJECT_HUB_LIFECYCLE_STATUSES)[number];

export const PROJECT_HUB_LIFECYCLE_GROUPS = [
  "ALL",
  "ACTIVE",
  "PREPARING",
  "INACTIVE_OR_CLOSED",
  "PAUSED",
  "CLOSED",
] as const;
export type ProjectHubLifecycleGroup = (typeof PROJECT_HUB_LIFECYCLE_GROUPS)[number];

export const PROJECT_HUB_PRIORITY_LEVELS = ["URGENT", "HIGH", "NORMAL"] as const;
export type ProjectHubPriorityLevel = (typeof PROJECT_HUB_PRIORITY_LEVELS)[number];

export const PROJECT_HUB_REHIRE_POLICIES = [
  "ALLOWED",
  "AFTER_COOLDOWN",
  "NOT_ALLOWED",
] as const;
export type ProjectHubRehirePolicy = (typeof PROJECT_HUB_REHIRE_POLICIES)[number];

export const PROJECT_HUB_TIMELINE_EVENT_KINDS = [
  "PROJECT_REVISION",
  "TEAM_SCOPE_GRANTED",
  "TEAM_SCOPE_REVOKED",
  "ACCOUNTANT_ASSIGNED",
  "ACCOUNTANT_ENDED",
] as const;
export type ProjectHubTimelineEventKind = (typeof PROJECT_HUB_TIMELINE_EVENT_KINDS)[number];

export const PROJECT_HUB_ERROR_CODES = [
  "UNAUTHENTICATED",
  "ACTOR_NOT_AVAILABLE",
  "CSRF_REJECTED",
  "CLIENT_AUTHORITY_FIELD_FORBIDDEN",
  "CONTENT_TYPE_INVALID",
  "BODY_INVALID",
  "IDEMPOTENCY_KEY_MISMATCH",
  "PROJECT_HUB_FORBIDDEN",
  "PROJECT_ADMIN_DENIED",
  "PROJECT_GPS_DENIED",
  "PROJECT_TEAM_SCOPE_DENIED",
  "PROJECT_PAYROLL_SCHEDULE_DENIED",
  "PROJECT_NOT_FOUND",
  "PROVINCE_NOT_FOUND",
  "INDUSTRIAL_PARK_NOT_FOUND",
  "TEAM_NOT_FOUND",
  "PROJECT_ALREADY_EXISTS",
  "VERSION_CONFLICT",
  "IDEMPOTENCY_CONFLICT",
  "PROJECT_TEAM_MAPPING_CONFLICT",
  "PROJECT_INDUSTRIAL_PARK_PROVINCE_MISMATCH",
  "PROJECT_TEAM_SCOPE_STATUS_FORBIDDEN",
  "PROJECT_REHIRE_COOLDOWN_INVALID",
  "PROJECT_PROFILE_UNCHANGED",
  "PROJECT_LOCATION_INVALID",
  "PROJECT_PAYROLL_SCHEDULE_INVALID",
  "PROJECT_PAYROLL_SCHEDULE_ORDER_INVALID",
  "PROJECT_HUB_FILTER_INVALID",
  "PROJECT_INPUT_INVALID",
  "PROJECT_UNAVAILABLE",
] as const;
export type ProjectHubErrorCode = (typeof PROJECT_HUB_ERROR_CODES)[number];

export const PROJECT_HUB_ERROR_MESSAGES: Readonly<Record<ProjectHubErrorCode, string>> =
  Object.freeze({
    UNAUTHENTICATED: "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.",
    ACTOR_NOT_AVAILABLE: "Tài khoản chưa được kích hoạt hoặc không hợp lệ.",
    CSRF_REJECTED: "Yêu cầu không hợp lệ (sai nguồn gốc truy cập).",
    CLIENT_AUTHORITY_FIELD_FORBIDDEN: "Dữ liệu gửi lên chứa trường phân quyền không được phép.",
    CONTENT_TYPE_INVALID: "Định dạng dữ liệu yêu cầu phải là JSON.",
    BODY_INVALID: "Dữ liệu gửi lên không đúng định dạng JSON hợp lệ.",
    IDEMPOTENCY_KEY_MISMATCH: "Khóa chống gửi trùng (Idempotency-Key) không khớp.",
    PROJECT_HUB_FORBIDDEN: "Tài khoản không có quyền truy cập Trung tâm Dự án.",
    PROJECT_ADMIN_DENIED: "Bạn không có quyền quản trị hồ sơ dự án.",
    PROJECT_GPS_DENIED: "Bạn không có quyền cập nhật vị trí GPS chấm công của dự án này.",
    PROJECT_TEAM_SCOPE_DENIED: "Bạn không có quyền gán phạm vi tổ đội cho dự án.",
    PROJECT_PAYROLL_SCHEDULE_DENIED:
      "Bạn không có quyền cập nhật lịch chốt công & thanh toán lương của dự án này.",
    PROJECT_NOT_FOUND: "Không tìm thấy dự án yêu cầu.",
    PROVINCE_NOT_FOUND: "Không tìm thấy tỉnh/thành phố đã chọn.",
    INDUSTRIAL_PARK_NOT_FOUND: "Không tìm thấy khu công nghiệp đã chọn.",
    TEAM_NOT_FOUND: "Không tìm thấy tổ đội đã chọn.",
    PROJECT_ALREADY_EXISTS: "Mã dự án đã tồn tại trong hệ thống.",
    VERSION_CONFLICT: "Dữ liệu dự án đã được người khác cập nhật. Vui lòng tải lại trang rồi thử lại.",
    IDEMPOTENCY_CONFLICT: "Khóa chống gửi trùng đã được sử dụng cho một thao tác khác.",
    PROJECT_TEAM_MAPPING_CONFLICT: "Phạm vi tổ đội trên dự án đã tồn tại hoặc xung đột phiên bản.",
    PROJECT_INDUSTRIAL_PARK_PROVINCE_MISMATCH:
      "Khu công nghiệp đã chọn không thuộc tỉnh/thành phố tương ứng.",
    PROJECT_TEAM_SCOPE_STATUS_FORBIDDEN:
      "Chỉ được gán tổ đội cho dự án ở trạng thái Đang hoạt động hoặc Sắp triển khai.",
    PROJECT_REHIRE_COOLDOWN_INVALID:
      "Số ngày chờ tuyển lại không hợp lệ theo chính sách đã chọn.",
    PROJECT_PROFILE_UNCHANGED: "Hồ sơ dự án chưa có thay đổi nào cần lưu.",
    PROJECT_LOCATION_INVALID:
      "Tọa độ GPS hoặc bán kính chấm công không hợp lệ (bán kính 50–2000m).",
    PROJECT_PAYROLL_SCHEDULE_INVALID:
      "Thông tin lịch chốt công & thanh toán lương không hợp lệ (ngày 1–31, cửa sổ check 1–15 ngày, tháng T hoặc T+1).",
    PROJECT_PAYROLL_SCHEDULE_ORDER_INVALID:
      "Ngày thanh toán lương phải bằng hoặc sau ngày có bảng lương.",
    PROJECT_HUB_FILTER_INVALID: "Tham số lọc danh sách dự án không hợp lệ.",
    PROJECT_INPUT_INVALID: "Thông tin dự án nhập vào không hợp lệ.",
    PROJECT_UNAVAILABLE: "Hệ thống Trung tâm Dự án tạm thời gián đoạn. Vui lòng thử lại sau.",
  });

export function projectHubErrorMessage(code: ProjectHubErrorCode): string {
  return PROJECT_HUB_ERROR_MESSAGES[code] ?? PROJECT_HUB_ERROR_MESSAGES.PROJECT_UNAVAILABLE;
}

export function projectHubHttpStatusForError(code: ProjectHubErrorCode): number {
  switch (code) {
    case "UNAUTHENTICATED":
      return 401;
    case "ACTOR_NOT_AVAILABLE":
    case "CSRF_REJECTED":
    case "PROJECT_HUB_FORBIDDEN":
    case "PROJECT_ADMIN_DENIED":
    case "PROJECT_GPS_DENIED":
    case "PROJECT_TEAM_SCOPE_DENIED":
    case "PROJECT_PAYROLL_SCHEDULE_DENIED":
      return 403;
    case "PROJECT_NOT_FOUND":
    case "PROVINCE_NOT_FOUND":
    case "INDUSTRIAL_PARK_NOT_FOUND":
    case "TEAM_NOT_FOUND":
      return 404;
    case "PROJECT_ALREADY_EXISTS":
    case "VERSION_CONFLICT":
    case "IDEMPOTENCY_CONFLICT":
    case "PROJECT_TEAM_MAPPING_CONFLICT":
      return 409;
    case "CLIENT_AUTHORITY_FIELD_FORBIDDEN":
    case "CONTENT_TYPE_INVALID":
    case "BODY_INVALID":
    case "IDEMPOTENCY_KEY_MISMATCH":
    case "PROJECT_INDUSTRIAL_PARK_PROVINCE_MISMATCH":
    case "PROJECT_TEAM_SCOPE_STATUS_FORBIDDEN":
    case "PROJECT_REHIRE_COOLDOWN_INVALID":
    case "PROJECT_PROFILE_UNCHANGED":
    case "PROJECT_LOCATION_INVALID":
    case "PROJECT_PAYROLL_SCHEDULE_INVALID":
    case "PROJECT_PAYROLL_SCHEDULE_ORDER_INVALID":
    case "PROJECT_HUB_FILTER_INVALID":
    case "PROJECT_INPUT_INVALID":
      return 400;
    case "PROJECT_UNAVAILABLE":
    default:
      return 503;
  }
}

// ---------------------------------------------------------------------------
// Response Types
// ---------------------------------------------------------------------------

export const PROJECT_HUB_PAYROLL_CYCLE_STATUSES = [
  "NOT_STARTED",
  "WORKDAY_CHECKING",
  "WORKDAY_FINALIZED",
  "PAYSLIP_PUBLISHED",
  "PAID",
] as const;
export type ProjectHubPayrollCycleStatus =
  (typeof PROJECT_HUB_PAYROLL_CYCLE_STATUSES)[number];

export type ProjectHubPayrollSchedule = {
  workday_cutoff_day: number | null;
  workday_check_window_days: number | null;
  payroll_publish_day: number | null;
  payroll_publish_month_offset: 0 | 1;
  payroll_payout_day: number | null;
  payroll_payout_month_offset: 0 | 1;
};

export type ProjectHubLatestPayrollCycle = {
  cycle_id: string;
  period_id: string;
  period_code: string;
  period_label: string;
  cycle_status: ProjectHubPayrollCycleStatus;
  cutoff_due_date: string | null;
  check_deadline_at: string | null;
  payslip_due_date: string | null;
  payout_due_date: string | null;
  workday_published_at: string | null;
  workday_finalized_at: string | null;
  payslip_published_at: string | null;
  payroll_paid_at: string | null;
  latest_workday_batch_id: string | null;
  latest_payslip_batch_id: string | null;
};

export type ProjectHubPermissions = {
  can_create_project: boolean;
  can_edit_master: boolean;
  can_edit_gps: boolean;
  can_manage_pms: boolean;
  can_manage_team_scopes: boolean;
  can_manage_accountants: boolean;
  can_view_workforce_stats: boolean;
  can_view_finance_summary: boolean;
  can_create_recruitment_brief: boolean;
  can_manage_media: boolean;
  can_edit_payroll_schedule: boolean;
};

export type ProjectHubCatalogProvince = {
  province_id: string;
  province_code: string;
  display_name: string;
  active: boolean;
};

export type ProjectHubCatalogIndustrialPark = {
  industrial_park_id: string;
  industrial_park_code: string;
  province_id: string;
  display_name: string;
  active: boolean;
};

export type ProjectHubCatalogManagerCandidate = {
  recruiter_id: string;
  display_name: string;
  personnel_code: string | null;
  personnel_position: string | null;
};

export type ProjectHubCatalogAccountantCandidate = {
  app_user_id: string;
  display_name: string;
  employee_code: string | null;
  in_accounting_department: boolean;
};

export type ProjectHubCatalogTeam = {
  team_id: string;
  code: string;
  display_name: string;
  active: boolean;
};

export type ProjectHubFilterCatalogs = {
  provinces: readonly ProjectHubCatalogProvince[];
  industrial_parks: readonly ProjectHubCatalogIndustrialPark[];
  manager_candidates: readonly ProjectHubCatalogManagerCandidate[];
  accountant_candidates: readonly ProjectHubCatalogAccountantCandidate[];
  teams: readonly ProjectHubCatalogTeam[];
  permissions: ProjectHubPermissions;
};

export type ProjectHubListFacets = {
  total_count: number;
  active_count: number;
  preparing_count: number;
  paused_count: number;
  closed_count: number;
  inactive_or_closed_count: number;
  my_projects_count: number;
  missing_gps_count: number;
  filtered_count: number;
  limit: number;
  offset: number;
  has_more: boolean;
};

export type ProjectHubListManagerSummary = {
  recruiter_id: string;
  display_name: string;
};

export type ProjectHubListAccountantSummary = {
  app_user_id: string;
  display_name: string;
};

export type ProjectHubListItem = {
  project_id: string;
  display_name: string;
  active: boolean;
  version: number;
  lifecycle_status: ProjectHubLifecycleStatus;
  priority_level: ProjectHubPriorityLevel;
  customer_name: string | null;
  manufacturing_industry: string | null;
  default_province_id: string | null;
  default_province_name: string | null;
  default_industrial_park_id: string | null;
  default_industrial_park_name: string | null;
  rehire_policy: ProjectHubRehirePolicy;
  rehire_cooldown_days: number | null;
  workday_cutoff_day: number | null;
  workday_check_window_days: number | null;
  payroll_publish_day: number | null;
  payroll_publish_month_offset: 0 | 1;
  payroll_payout_day: number | null;
  payroll_payout_month_offset: 0 | 1;
  has_gps: boolean;
  location_address: string | null;
  location_radius_meters: number | null;
  location_confirmed_at: string | null;
  active_managers: readonly ProjectHubListManagerSummary[];
  active_accountants: readonly ProjectHubListAccountantSummary[];
  active_team_count: number;
  active_on_worker_count: number | null;
  published_brief_count: number;
  is_my_project: boolean;
  updated_at: string | null;
};

export type ProjectHubListResult = {
  facets: ProjectHubListFacets;
  permissions: ProjectHubPermissions;
  items: readonly ProjectHubListItem[];
};

export type ProjectHubLocation = {
  address: string | null;
  latitude: number;
  longitude: number;
  radius_meters: number;
  confirmed_at: string | null;
  confirmed_by_user_id: string | null;
  confirmed_by_display_name: string | null;
};

export type ProjectHubPayCycleType = "CALENDAR_MONTH" | "CUSTOM_ANCHOR_DAY";

export type ProjectHubPayCycleConfigFields = {
  temp_cycle_type?: ProjectHubPayCycleType;
  temp_cycle_anchor_day?: number;
  perm_cycle_type?: ProjectHubPayCycleType;
  perm_cycle_anchor_day?: number;
  perm_fee_duration_days?: number;
  weekly_payroll_enabled?: boolean;
  weekly_holdback_workdays?: number;
  advance_allowed_weekdays?: readonly number[] | null;
  weekly_payroll_allowed_weekdays?: readonly number[] | null;
};

export type ProjectHubProfile = {
  project_id: string;
  display_name: string;
  active: boolean;
  version: number;
  lifecycle_status: ProjectHubLifecycleStatus;
  priority_level: ProjectHubPriorityLevel;
  customer_name: string | null;
  manufacturing_industry: string | null;
  default_province_id: string | null;
  default_province_code: string | null;
  default_province_name: string | null;
  default_industrial_park_id: string | null;
  default_industrial_park_code: string | null;
  default_industrial_park_name: string | null;
  rehire_policy: ProjectHubRehirePolicy;
  rehire_cooldown_days: number | null;
  operational_notes: string | null;
  workday_cutoff_day: number | null;
  workday_check_window_days: number | null;
  payroll_publish_day: number | null;
  payroll_publish_month_offset: 0 | 1;
  payroll_payout_day: number | null;
  payroll_payout_month_offset: 0 | 1;
  latest_payroll_cycle: ProjectHubLatestPayrollCycle | null;
  location: ProjectHubLocation | null;
  created_at: string | null;
  updated_at: string | null;
} & ProjectHubPayCycleConfigFields;

export type ProjectHubOrganizationManager = {
  assignment_id: string;
  project_id: string;
  project_version: number;
  manager_recruiter_id: string;
  display_name: string;
  personnel_code: string | null;
  personnel_position: string | null;
  valid_from: string;
  valid_to: string | null;
  effective: boolean;
  version: number;
  revoked_at: string | null;
  created_at: string;
  updated_at: string;
};

export type ProjectHubOrganizationAccountant = {
  assignment_id: string;
  project_id: string;
  version: number;
  accountant_user_id: string;
  display_name: string;
  employee_code: string | null;
  in_accounting_department: boolean;
  valid_from: string;
  valid_to: string | null;
  state: string;
  ended_at: string | null;
  created_at: string;
  updated_at: string;
};

export type ProjectHubOrganizationTeamScope = {
  mapping_id: string;
  project_id: string;
  team_id: string;
  team_code: string;
  team_display_name: string;
  team_active: boolean;
  valid_from: string;
  valid_to: string | null;
  is_current: boolean;
  effective: boolean;
  version: number;
  revoked_at: string | null;
  created_at: string;
  updated_at: string;
};

export type ProjectHubOrganization = {
  managers: readonly ProjectHubOrganizationManager[];
  accountants: readonly ProjectHubOrganizationAccountant[];
  next_accountant_version: number;
  team_scopes: readonly ProjectHubOrganizationTeamScope[];
};

export type ProjectHubWorkforceChannelSplit = {
  hrp_self_on: number;
  hrp_ads_on: number;
  hrp_ctv_on: number;
  vendor_on: number;
  temp_loan_in_on: number;
  temp_loan_out_on: number;
};

export type ProjectHubAttendanceAnomaliesBreakdown = {
  missing_checkout_count: number;
  project_changed_mid_shift_count: number;
  out_of_radius_count: number;
  open_shift_count: number;
};

export type ProjectHubWorkforceSummary = {
  active_on_count: number;
  unconfirmed_count: number;
  off_count: number;
  pending_confirm_count: number;
  channel_split: ProjectHubWorkforceChannelSplit;
  hired_30d_count: number;
  off_30d_count: number;
  early_off_lt_7d_30d_count: number;
  avg_off_reporting_lag_days_60d: number | null;
  attendance_anomalies_7d: number;
  attendance_anomalies_breakdown: ProjectHubAttendanceAnomaliesBreakdown;
};

export type ProjectHubCrmFunnel = {
  open_total: number;
  new_count: number;
  contacting_count: number;
  interview_scheduled_count: number;
  converted_count: number;
  closed_no_convert_count: number;
  waiting_entry_handoffs_count: number;
  pending_reconcile_conversions: number;
  active_desired_leads_count: number;
  open_attribution_disputes_count: number;
};

export type ProjectHubRecruitmentBriefSummary = {
  brief_id: string;
  status: string;
  version: number;
  customer_name: string | null;
  shift_pattern: string | null;
  expected_headcount: number | null;
  base_salary_vnd: string | null;
  average_income_min_vnd: string | null;
  average_income_max_vnd: string | null;
  industrial_park_id: string | null;
  industrial_park_name: string | null;
  published_at: string | null;
  updated_at: string | null;
  withdrawn_at: string | null;
  application_count: number;
  unread_application_count: number;
};

export type ProjectHubRecruitmentCrmSummary = {
  published_brief_count: number;
  withdrawn_brief_count: number;
  total_applications_count: number;
  unread_applications_count: number;
  crm_funnel: ProjectHubCrmFunnel;
  briefs: readonly ProjectHubRecruitmentBriefSummary[];
};

export type ProjectHubFinanceOpenPeriod = {
  period_id: string;
  period_code: string;
  label: string;
  start_date: string;
  end_date: string;
  status: string;
};

export type ProjectHubSalaryAdvanceSummary = {
  open_count: number;
  open_amount_vnd: string;
  approved_count: number;
  approved_amount_vnd: string;
  pending_evidence_count: number;
};

export type ProjectHubFinanceSummary = {
  total_payable_minor: string;
  total_advance_minor: string;
  net_balance_minor: string;
  overdue_payable_minor: string;
  overdue_entry_count: number;
  due_today_payable_minor: string;
  due_today_entry_count: number;
  open_periods: readonly ProjectHubFinanceOpenPeriod[];
  latest_payroll_cycle: ProjectHubLatestPayrollCycle | null;
  salary_advance_summary: ProjectHubSalaryAdvanceSummary;
};

export type ProjectHubDetail = {
  profile: ProjectHubProfile;
  permissions: ProjectHubPermissions;
  organization: ProjectHubOrganization;
  workforce_summary: ProjectHubWorkforceSummary | null;
  recruitment_crm_summary: ProjectHubRecruitmentCrmSummary;
  finance_summary: ProjectHubFinanceSummary | null;
};

export type ProjectHubProfileMutationResult = {
  project_id: string;
  display_name: string;
  active: boolean;
  version: number;
  revision_id: string;
  lifecycle_status: ProjectHubLifecycleStatus;
  priority_level: ProjectHubPriorityLevel;
  customer_name: string | null;
  manufacturing_industry: string | null;
  default_province_id: string | null;
  default_industrial_park_id: string | null;
  rehire_policy: ProjectHubRehirePolicy;
  rehire_cooldown_days: number | null;
  operational_notes: string | null;
  workday_cutoff_day: number | null;
  workday_check_window_days: number | null;
  payroll_publish_day: number | null;
  payroll_publish_month_offset: 0 | 1;
  payroll_payout_day: number | null;
  payroll_payout_month_offset: 0 | 1;
};

export type ProjectHubPayrollScheduleMutationResult = {
  project_id: string;
  version: number;
  revision_id: string;
  workday_cutoff_day: number | null;
  workday_check_window_days: number | null;
  payroll_publish_day: number | null;
  payroll_publish_month_offset: 0 | 1;
  payroll_payout_day: number | null;
  payroll_payout_month_offset: 0 | 1;
  updated_at: string | null;
};

export type ProjectHubCreateResult = ProjectHubProfileMutationResult & {
  created: boolean;
};

export type ProjectHubLocationMutationResult = {
  project_id: string;
  display_name: string;
  active: boolean;
  version: number;
  revision_id: string;
  location: Omit<ProjectHubLocation, "confirmed_by_display_name"> | null;
};

export type ProjectHubTeamScopeGrantResult = {
  mapping_id: string;
  project_id: string;
  team_id: string;
  valid_from: string;
  valid_to: string | null;
  version: number;
  is_current: boolean;
  created_at: string;
};

export type ProjectHubTimelineItem = {
  event_id: string;
  event_kind: ProjectHubTimelineEventKind;
  occurred_at: string;
  actor_user_id: string | null;
  actor_display_name: string | null;
  reason: string | null;
  summary: string;
  metadata: Readonly<Record<string, unknown>> | null;
};

export type ProjectHubTimelineResult = {
  project_id: string;
  total_count: number;
  limit: number;
  offset: number;
  has_more: boolean;
  items: readonly ProjectHubTimelineItem[];
};

// ---------------------------------------------------------------------------
// Request Types & Validators
// ---------------------------------------------------------------------------

export type ProjectHubParsed<T> =
  | { ok: true; value: T }
  | { ok: false; code: ProjectHubErrorCode };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).sort().join(",") === [...keys].sort().join(",");
}

function fail<T = never>(code: ProjectHubErrorCode): ProjectHubParsed<T> {
  return { ok: false, code };
}

function isUuid(value: unknown): value is string {
  return typeof value === "string" && PROJECT_HUB_UUID_PATTERN.test(value);
}

function isOneOf<T extends string>(value: unknown, allowed: readonly T[]): value is T {
  return typeof value === "string" && (allowed as readonly string[]).includes(value);
}

function normalizeText(
  value: unknown,
  max: number,
  options: { allowNewlines?: boolean } = {},
): string | null | undefined {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") return undefined;
  const pattern = options.allowNewlines ? CONTROL_CHAR_PATTERN : /[\x00-\x1F\x7F]/;
  if (pattern.test(value)) return undefined;
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  return trimmed.length <= max ? trimmed : undefined;
}

function parseRequiredReason(value: unknown): string | null {
  const res = projectOptionalActionReason(value, PROJECT_HUB_REASON_MAX_LENGTH);
  if (!res.ok || res.value === null) return null;
  if (CONTROL_CHAR_PATTERN.test(res.value)) return null;
  return res.value;
}

function parseVersion(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

export function parseProjectIdParam(raw: unknown): ProjectHubParsed<string> {
  if (typeof raw !== "string" || !PROJECT_HUB_PROJECT_ID_PATTERN.test(raw)) {
    return fail("PROJECT_INPUT_INVALID");
  }
  return { ok: true, value: raw };
}

export type ProjectHubListQuery = {
  search: string | null;
  lifecycle_group: ProjectHubLifecycleGroup;
  priority_level: ProjectHubPriorityLevel | null;
  province_id: string | null;
  industrial_park_id: string | null;
  manager_recruiter_id: string | null;
  accountant_user_id: string | null;
  missing_gps_only: boolean;
  only_my_projects: boolean;
  limit: number;
  offset: number;
};

const LIST_QUERY_ALLOWED_KEYS = new Set([
  "search",
  "lifecycle_group",
  "priority_level",
  "province_id",
  "industrial_park_id",
  "manager_recruiter_id",
  "accountant_user_id",
  "missing_gps_only",
  "only_my_projects",
  "limit",
  "offset",
]);

function parseOptionalBoolParam(raw: string | null, fallback: boolean): boolean | null {
  if (raw === null || raw === "") return fallback;
  if (raw === "true" || raw === "1") return true;
  if (raw === "false" || raw === "0") return false;
  return null;
}

function parseIntQueryParam(
  raw: string | null,
  fallback: number,
  min: number,
  max: number,
): number | null {
  if (raw === null || raw === "") return fallback;
  if (!/^\d+$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n >= min && n <= max ? n : null;
}

function parseOptionalUuidParam(raw: string | null): string | null | undefined {
  if (raw === null || raw.trim() === "") return null;
  return isUuid(raw.trim()) ? raw.trim() : undefined;
}

export function parseProjectHubListQuery(url: URL): ProjectHubParsed<ProjectHubListQuery> {
  const seen = new Set<string>();
  for (const key of url.searchParams.keys()) {
    if (!LIST_QUERY_ALLOWED_KEYS.has(key) || seen.has(key)) {
      return fail("PROJECT_HUB_FILTER_INVALID");
    }
    seen.add(key);
  }

  const rawSearch = url.searchParams.get("search");
  const search = normalizeText(rawSearch, PROJECT_HUB_SEARCH_MAX_LENGTH);
  if (search === undefined) return fail("PROJECT_HUB_FILTER_INVALID");

  const rawLifecycleGroup = url.searchParams.get("lifecycle_group");
  const lifecycle_group =
    rawLifecycleGroup === null || rawLifecycleGroup === ""
      ? "ALL"
      : isOneOf(rawLifecycleGroup, PROJECT_HUB_LIFECYCLE_GROUPS)
        ? rawLifecycleGroup
        : null;
  if (lifecycle_group === null) return fail("PROJECT_HUB_FILTER_INVALID");

  const rawPriority = url.searchParams.get("priority_level");
  const priority_level =
    rawPriority === null || rawPriority === ""
      ? null
      : isOneOf(rawPriority, PROJECT_HUB_PRIORITY_LEVELS)
        ? rawPriority
        : undefined;
  if (priority_level === undefined) return fail("PROJECT_HUB_FILTER_INVALID");

  const province_id = parseOptionalUuidParam(url.searchParams.get("province_id"));
  const industrial_park_id = parseOptionalUuidParam(url.searchParams.get("industrial_park_id"));
  const manager_recruiter_id = parseOptionalUuidParam(url.searchParams.get("manager_recruiter_id"));
  const accountant_user_id = parseOptionalUuidParam(url.searchParams.get("accountant_user_id"));
  if (
    province_id === undefined ||
    industrial_park_id === undefined ||
    manager_recruiter_id === undefined ||
    accountant_user_id === undefined
  ) {
    return fail("PROJECT_HUB_FILTER_INVALID");
  }

  const missing_gps_only = parseOptionalBoolParam(
    url.searchParams.get("missing_gps_only"),
    false,
  );
  const only_my_projects = parseOptionalBoolParam(
    url.searchParams.get("only_my_projects"),
    false,
  );
  const limit = parseIntQueryParam(
    url.searchParams.get("limit"),
    PROJECT_HUB_DEFAULT_LIMIT,
    1,
    PROJECT_HUB_MAX_LIMIT,
  );
  const offset = parseIntQueryParam(url.searchParams.get("offset"), 0, 0, 100_000);

  if (
    missing_gps_only === null ||
    only_my_projects === null ||
    limit === null ||
    offset === null
  ) {
    return fail("PROJECT_HUB_FILTER_INVALID");
  }

  return {
    ok: true,
    value: {
      search,
      lifecycle_group,
      priority_level,
      province_id,
      industrial_park_id,
      manager_recruiter_id,
      accountant_user_id,
      missing_gps_only,
      only_my_projects,
      limit,
      offset,
    },
  };
}

export type ProjectHubTimelineQuery = {
  limit: number;
  offset: number;
};

export function parseProjectHubTimelineQuery(url: URL): ProjectHubParsed<ProjectHubTimelineQuery> {
  const seen = new Set<string>();
  for (const key of url.searchParams.keys()) {
    if ((key !== "limit" && key !== "offset") || seen.has(key)) {
      return fail("PROJECT_HUB_FILTER_INVALID");
    }
    seen.add(key);
  }
  const limit = parseIntQueryParam(
    url.searchParams.get("limit"),
    PROJECT_HUB_DEFAULT_TIMELINE_LIMIT,
    1,
    PROJECT_HUB_MAX_LIMIT,
  );
  const offset = parseIntQueryParam(url.searchParams.get("offset"), 0, 0, 100_000);
  if (limit === null || offset === null) return fail("PROJECT_HUB_FILTER_INVALID");
  return { ok: true, value: { limit, offset } };
}

export type CreateProjectHubBody = {
  project_id: string;
  display_name: string;
  lifecycle_status: ProjectHubLifecycleStatus;
  priority_level: ProjectHubPriorityLevel;
  customer_name: string | null;
  manufacturing_industry: string | null;
  default_province_id: string | null;
  default_industrial_park_id: string | null;
  rehire_policy: ProjectHubRehirePolicy;
  rehire_cooldown_days: number | null;
  operational_notes: string | null;
  reason: string;
  idempotency_key: string;
};

const CREATE_ALLOWED_KEYS = new Set([
  "project_id",
  "display_name",
  "lifecycle_status",
  "priority_level",
  "customer_name",
  "manufacturing_industry",
  "default_province_id",
  "default_industrial_park_id",
  "rehire_policy",
  "rehire_cooldown_days",
  "operational_notes",
  "reason",
  "idempotency_key",
]);

function validateRehirePair(
  policy: ProjectHubRehirePolicy,
  cooldownRaw: unknown,
): { ok: true; days: number | null } | { ok: false } {
  if (cooldownRaw === undefined || cooldownRaw === null) {
    return policy === "AFTER_COOLDOWN" ? { ok: false } : { ok: true, days: null };
  }
  if (
    typeof cooldownRaw !== "number" ||
    !Number.isSafeInteger(cooldownRaw) ||
    cooldownRaw < 1 ||
    cooldownRaw > 3650
  ) {
    return { ok: false };
  }
  return policy === "AFTER_COOLDOWN" ? { ok: true, days: cooldownRaw } : { ok: false };
}

export function parseCreateProjectBody(body: unknown): ProjectHubParsed<CreateProjectHubBody> {
  if (!isRecord(body)) return fail("PROJECT_INPUT_INVALID");
  if (Object.keys(body).some((k) => !CREATE_ALLOWED_KEYS.has(k))) {
    return fail("PROJECT_INPUT_INVALID");
  }

  const project_id =
    typeof body.project_id === "string" && PROJECT_HUB_PROJECT_ID_PATTERN.test(body.project_id)
      ? body.project_id
      : null;
  const display_name = normalizeText(body.display_name, PROJECT_HUB_TEXT_MAX_LENGTH);
  const reason = parseRequiredReason(body.reason);
  const idempotency_key = isUuid(body.idempotency_key) ? body.idempotency_key : null;

  if (!project_id || !display_name || !reason || !idempotency_key) {
    return fail("PROJECT_INPUT_INVALID");
  }

  const lifecycle_status =
    body.lifecycle_status === undefined
      ? "ACTIVE"
      : isOneOf(body.lifecycle_status, PROJECT_HUB_LIFECYCLE_STATUSES)
        ? body.lifecycle_status
        : null;
  const priority_level =
    body.priority_level === undefined
      ? "NORMAL"
      : isOneOf(body.priority_level, PROJECT_HUB_PRIORITY_LEVELS)
        ? body.priority_level
        : null;
  const rehire_policy =
    body.rehire_policy === undefined
      ? "ALLOWED"
      : isOneOf(body.rehire_policy, PROJECT_HUB_REHIRE_POLICIES)
        ? body.rehire_policy
        : null;

  if (!lifecycle_status || !priority_level || !rehire_policy) {
    return fail("PROJECT_INPUT_INVALID");
  }

  const rehireCheck = validateRehirePair(rehire_policy, body.rehire_cooldown_days);
  if (!rehireCheck.ok) return fail("PROJECT_REHIRE_COOLDOWN_INVALID");

  const customer_name = normalizeText(body.customer_name, PROJECT_HUB_TEXT_MAX_LENGTH);
  const manufacturing_industry = normalizeText(
    body.manufacturing_industry,
    PROJECT_HUB_TEXT_MAX_LENGTH,
  );
  const operational_notes = normalizeText(body.operational_notes, PROJECT_HUB_NOTES_MAX_LENGTH, {
    allowNewlines: true,
  });

  const default_province_id =
    body.default_province_id === undefined || body.default_province_id === null
      ? null
      : isUuid(body.default_province_id)
        ? body.default_province_id
        : undefined;
  const default_industrial_park_id =
    body.default_industrial_park_id === undefined || body.default_industrial_park_id === null
      ? null
      : isUuid(body.default_industrial_park_id)
        ? body.default_industrial_park_id
        : undefined;

  if (
    customer_name === undefined ||
    manufacturing_industry === undefined ||
    operational_notes === undefined ||
    default_province_id === undefined ||
    default_industrial_park_id === undefined
  ) {
    return fail("PROJECT_INPUT_INVALID");
  }

  return {
    ok: true,
    value: {
      project_id,
      display_name,
      lifecycle_status,
      priority_level,
      customer_name,
      manufacturing_industry,
      default_province_id,
      default_industrial_park_id,
      rehire_policy,
      rehire_cooldown_days: rehireCheck.days,
      operational_notes,
      reason,
      idempotency_key,
    },
  };
}

export type ProjectHubProfilePatch = {
  display_name?: string;
  lifecycle_status?: ProjectHubLifecycleStatus;
  priority_level?: ProjectHubPriorityLevel;
  customer_name?: string | null;
  manufacturing_industry?: string | null;
  default_province_id?: string | null;
  default_industrial_park_id?: string | null;
  rehire_policy?: ProjectHubRehirePolicy;
  rehire_cooldown_days?: number | null;
  operational_notes?: string | null;
  workday_cutoff_day?: number | null;
  workday_check_window_days?: number | null;
  payroll_publish_day?: number | null;
  payroll_publish_month_offset?: 0 | 1;
  payroll_payout_day?: number | null;
  payroll_payout_month_offset?: 0 | 1;
};

export type UpdateProjectProfileBody = {
  expected_version: number;
  patch: ProjectHubProfilePatch;
  reason: string;
  idempotency_key: string;
};

const PATCH_ALLOWED_KEYS = new Set([
  "display_name",
  "lifecycle_status",
  "priority_level",
  "customer_name",
  "manufacturing_industry",
  "default_province_id",
  "default_industrial_park_id",
  "rehire_policy",
  "rehire_cooldown_days",
  "operational_notes",
  "workday_cutoff_day",
  "workday_check_window_days",
  "payroll_publish_day",
  "payroll_publish_month_offset",
  "payroll_payout_day",
  "payroll_payout_month_offset",
]);

const UPDATE_ENVELOPE_KEYS = new Set([
  "expected_version",
  "patch",
  "reason",
  "idempotency_key",
]);

export function parseUpdateProjectProfileBody(
  body: unknown,
): ProjectHubParsed<UpdateProjectProfileBody> {
  if (!isRecord(body)) return fail("PROJECT_INPUT_INVALID");

  const expected_version = parseVersion(body.expected_version);
  const reason = parseRequiredReason(body.reason);
  const idempotency_key = isUuid(body.idempotency_key) ? body.idempotency_key : null;
  if (expected_version === null || !reason || !idempotency_key) {
    return fail("PROJECT_INPUT_INVALID");
  }

  let rawPatch: Record<string, unknown>;
  if ("patch" in body) {
    if (Object.keys(body).some((k) => !UPDATE_ENVELOPE_KEYS.has(k)) || !isRecord(body.patch)) {
      return fail("PROJECT_INPUT_INVALID");
    }
    rawPatch = body.patch;
  } else {
    rawPatch = {};
    for (const [k, v] of Object.entries(body)) {
      if (k === "expected_version" || k === "reason" || k === "idempotency_key") continue;
      if (!PATCH_ALLOWED_KEYS.has(k)) return fail("PROJECT_INPUT_INVALID");
      rawPatch[k] = v;
    }
  }

  const patchKeys = Object.keys(rawPatch);
  if (patchKeys.length === 0) return fail("PROJECT_PROFILE_UNCHANGED");
  if (patchKeys.some((k) => !PATCH_ALLOWED_KEYS.has(k))) {
    return fail("PROJECT_INPUT_INVALID");
  }

  const patch: ProjectHubProfilePatch = {};

  if ("display_name" in rawPatch) {
    const v = normalizeText(rawPatch.display_name, PROJECT_HUB_TEXT_MAX_LENGTH);
    if (!v) return fail("PROJECT_INPUT_INVALID");
    patch.display_name = v;
  }
  if ("lifecycle_status" in rawPatch) {
    if (!isOneOf(rawPatch.lifecycle_status, PROJECT_HUB_LIFECYCLE_STATUSES)) {
      return fail("PROJECT_INPUT_INVALID");
    }
    patch.lifecycle_status = rawPatch.lifecycle_status;
  }
  if ("priority_level" in rawPatch) {
    if (!isOneOf(rawPatch.priority_level, PROJECT_HUB_PRIORITY_LEVELS)) {
      return fail("PROJECT_INPUT_INVALID");
    }
    patch.priority_level = rawPatch.priority_level;
  }
  if ("customer_name" in rawPatch) {
    const v = normalizeText(rawPatch.customer_name, PROJECT_HUB_TEXT_MAX_LENGTH);
    if (v === undefined) return fail("PROJECT_INPUT_INVALID");
    patch.customer_name = v;
  }
  if ("manufacturing_industry" in rawPatch) {
    const v = normalizeText(rawPatch.manufacturing_industry, PROJECT_HUB_TEXT_MAX_LENGTH);
    if (v === undefined) return fail("PROJECT_INPUT_INVALID");
    patch.manufacturing_industry = v;
  }
  if ("default_province_id" in rawPatch) {
    const raw = rawPatch.default_province_id;
    if (raw !== null && !isUuid(raw)) return fail("PROJECT_INPUT_INVALID");
    patch.default_province_id = raw;
  }
  if ("default_industrial_park_id" in rawPatch) {
    const raw = rawPatch.default_industrial_park_id;
    if (raw !== null && !isUuid(raw)) return fail("PROJECT_INPUT_INVALID");
    patch.default_industrial_park_id = raw;
  }
  if ("rehire_policy" in rawPatch) {
    if (!isOneOf(rawPatch.rehire_policy, PROJECT_HUB_REHIRE_POLICIES)) {
      return fail("PROJECT_INPUT_INVALID");
    }
    patch.rehire_policy = rawPatch.rehire_policy;
  }
  if ("rehire_cooldown_days" in rawPatch) {
    const raw = rawPatch.rehire_cooldown_days;
    if (
      raw !== null &&
      (typeof raw !== "number" || !Number.isSafeInteger(raw) || raw < 1 || raw > 3650)
    ) {
      return fail("PROJECT_REHIRE_COOLDOWN_INVALID");
    }
    patch.rehire_cooldown_days = raw;
  }
  if ("rehire_policy" in patch && "rehire_cooldown_days" in patch) {
    if (!validateRehirePair(patch.rehire_policy!, patch.rehire_cooldown_days).ok) {
      return fail("PROJECT_REHIRE_COOLDOWN_INVALID");
    }
  }
  if ("operational_notes" in rawPatch) {
    const v = normalizeText(rawPatch.operational_notes, PROJECT_HUB_NOTES_MAX_LENGTH, {
      allowNewlines: true,
    });
    if (v === undefined) return fail("PROJECT_INPUT_INVALID");
    patch.operational_notes = v;
  }
  if ("workday_cutoff_day" in rawPatch) {
    const v = parseNullableIntInRange(rawPatch.workday_cutoff_day, 1, 31);
    if (v === undefined) return fail("PROJECT_PAYROLL_SCHEDULE_INVALID");
    patch.workday_cutoff_day = v;
  }
  if ("workday_check_window_days" in rawPatch) {
    const v = parseNullableIntInRange(rawPatch.workday_check_window_days, 1, 15);
    if (v === undefined) return fail("PROJECT_PAYROLL_SCHEDULE_INVALID");
    patch.workday_check_window_days = v;
  }
  if ("payroll_publish_day" in rawPatch) {
    const v = parseNullableIntInRange(rawPatch.payroll_publish_day, 1, 31);
    if (v === undefined) return fail("PROJECT_PAYROLL_SCHEDULE_INVALID");
    patch.payroll_publish_day = v;
  }
  if ("payroll_publish_month_offset" in rawPatch) {
    const v = parseMonthOffset(rawPatch.payroll_publish_month_offset);
    if (v === null) return fail("PROJECT_PAYROLL_SCHEDULE_INVALID");
    patch.payroll_publish_month_offset = v;
  }
  if ("payroll_payout_day" in rawPatch) {
    const v = parseNullableIntInRange(rawPatch.payroll_payout_day, 1, 31);
    if (v === undefined) return fail("PROJECT_PAYROLL_SCHEDULE_INVALID");
    patch.payroll_payout_day = v;
  }
  if ("payroll_payout_month_offset" in rawPatch) {
    const v = parseMonthOffset(rawPatch.payroll_payout_month_offset);
    if (v === null) return fail("PROJECT_PAYROLL_SCHEDULE_INVALID");
    patch.payroll_payout_month_offset = v;
  }
  const publishDay = patch.payroll_publish_day;
  const payoutDay = patch.payroll_payout_day;
  if (
    publishDay !== undefined &&
    publishDay !== null &&
    payoutDay !== undefined &&
    payoutDay !== null
  ) {
    const publishOffset = patch.payroll_publish_month_offset ?? 1;
    const payoutOffset = patch.payroll_payout_month_offset ?? 1;
    if (payoutOffset * 31 + payoutDay < publishOffset * 31 + publishDay) {
      return fail("PROJECT_PAYROLL_SCHEDULE_ORDER_INVALID");
    }
  }

  return {
    ok: true,
    value: { expected_version, patch, reason, idempotency_key },
  };
}

function parseNullableIntInRange(
  raw: unknown,
  min: number,
  max: number,
): number | null | undefined {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== "number" || !Number.isSafeInteger(raw) || raw < min || raw > max) {
    return undefined;
  }
  return raw;
}

function parseMonthOffset(raw: unknown): 0 | 1 | null {
  if (raw === 0 || raw === 1) return raw;
  return null;
}

export type UpdateProjectPayrollScheduleBody = {
  expected_version: number;
  workday_cutoff_day: number | null;
  workday_check_window_days: number | null;
  payroll_publish_day: number | null;
  payroll_publish_month_offset: 0 | 1;
  payroll_payout_day: number | null;
  payroll_payout_month_offset: 0 | 1;
  reason: string;
  idempotency_key: string;
};

const PAYROLL_SCHEDULE_ALLOWED_KEYS = new Set([
  "expected_version",
  "workday_cutoff_day",
  "workday_check_window_days",
  "payroll_publish_day",
  "payroll_publish_month_offset",
  "payroll_payout_day",
  "payroll_payout_month_offset",
  "reason",
  "idempotency_key",
]);

export function parseUpdateProjectPayrollScheduleBody(
  body: unknown,
): ProjectHubParsed<UpdateProjectPayrollScheduleBody> {
  if (!isRecord(body)) return fail("PROJECT_PAYROLL_SCHEDULE_INVALID");
  if (Object.keys(body).some((k) => !PAYROLL_SCHEDULE_ALLOWED_KEYS.has(k))) {
    return fail("PROJECT_PAYROLL_SCHEDULE_INVALID");
  }

  const expected_version = parseVersion(body.expected_version);
  const reason = parseRequiredReason(body.reason);
  const idempotency_key = isUuid(body.idempotency_key) ? body.idempotency_key : null;
  if (expected_version === null || expected_version < 1 || !reason || !idempotency_key) {
    return fail("PROJECT_INPUT_INVALID");
  }

  const workday_cutoff_day = parseNullableIntInRange(body.workday_cutoff_day, 1, 31);
  const workday_check_window_days = parseNullableIntInRange(body.workday_check_window_days, 1, 15);
  const payroll_publish_day = parseNullableIntInRange(body.payroll_publish_day, 1, 31);
  const payroll_payout_day = parseNullableIntInRange(body.payroll_payout_day, 1, 31);

  const payroll_publish_month_offset =
    body.payroll_publish_month_offset === undefined || body.payroll_publish_month_offset === null
      ? 1
      : parseMonthOffset(body.payroll_publish_month_offset);
  const payroll_payout_month_offset =
    body.payroll_payout_month_offset === undefined || body.payroll_payout_month_offset === null
      ? 1
      : parseMonthOffset(body.payroll_payout_month_offset);

  if (
    workday_cutoff_day === undefined ||
    workday_check_window_days === undefined ||
    payroll_publish_day === undefined ||
    payroll_payout_day === undefined ||
    payroll_publish_month_offset === null ||
    payroll_payout_month_offset === null
  ) {
    return fail("PROJECT_PAYROLL_SCHEDULE_INVALID");
  }

  if (
    payroll_publish_day !== null &&
    payroll_payout_day !== null &&
    payroll_payout_month_offset * 31 + payroll_payout_day <
      payroll_publish_month_offset * 31 + payroll_publish_day
  ) {
    return fail("PROJECT_PAYROLL_SCHEDULE_ORDER_INVALID");
  }

  return {
    ok: true,
    value: {
      expected_version,
      workday_cutoff_day,
      workday_check_window_days,
      payroll_publish_day,
      payroll_publish_month_offset,
      payroll_payout_day,
      payroll_payout_month_offset,
      reason,
      idempotency_key,
    },
  };
}

export type UpdateProjectLocationBody = {
  expected_version: number;
  address: string | null;
  latitude: number | null;
  longitude: number | null;
  radius_meters: number;
  clear: boolean;
  reason: string;
  idempotency_key: string;
};

const LOCATION_FLAT_KEYS = new Set([
  "expected_version",
  "address",
  "latitude",
  "longitude",
  "radius_meters",
  "clear",
  "reason",
  "idempotency_key",
]);
const LOCATION_NESTED_OUTER_KEYS = new Set([
  "expected_version",
  "location",
  "reason",
  "idempotency_key",
]);
const LOCATION_NESTED_INNER_KEYS = new Set([
  "address",
  "latitude",
  "longitude",
  "radius_meters",
]);

export function parseUpdateProjectLocationBody(
  body: unknown,
): ProjectHubParsed<UpdateProjectLocationBody> {
  if (!isRecord(body)) return fail("PROJECT_LOCATION_INVALID");
  const expected_version = parseVersion(body.expected_version);
  const reason = parseRequiredReason(body.reason);
  const idempotency_key = isUuid(body.idempotency_key) ? body.idempotency_key : null;
  if (expected_version === null || !reason || !idempotency_key) {
    return fail("PROJECT_INPUT_INVALID");
  }

  let source: Record<string, unknown>;
  let clearFlag = false;

  if ("location" in body) {
    if (Object.keys(body).some((k) => !LOCATION_NESTED_OUTER_KEYS.has(k))) {
      return fail("PROJECT_LOCATION_INVALID");
    }
    if (body.location === null) {
      return {
        ok: true,
        value: {
          expected_version,
          address: null,
          latitude: null,
          longitude: null,
          radius_meters: PROJECT_HUB_DEFAULT_RADIUS_METERS,
          clear: true,
          reason,
          idempotency_key,
        },
      };
    }
    if (
      !isRecord(body.location) ||
      Object.keys(body.location).some((k) => !LOCATION_NESTED_INNER_KEYS.has(k))
    ) {
      return fail("PROJECT_LOCATION_INVALID");
    }
    source = body.location;
  } else {
    if (Object.keys(body).some((k) => !LOCATION_FLAT_KEYS.has(k))) {
      return fail("PROJECT_LOCATION_INVALID");
    }
    if ("clear" in body && typeof body.clear !== "boolean") {
      return fail("PROJECT_LOCATION_INVALID");
    }
    clearFlag = body.clear === true;
    source = body;
  }

  if (clearFlag) {
    if (
      (source.latitude !== undefined && source.latitude !== null) ||
      (source.longitude !== undefined && source.longitude !== null) ||
      (source.address !== undefined && source.address !== null && String(source.address).trim() !== "")
    ) {
      return fail("PROJECT_LOCATION_INVALID");
    }
    return {
      ok: true,
      value: {
        expected_version,
        address: null,
        latitude: null,
        longitude: null,
        radius_meters: PROJECT_HUB_DEFAULT_RADIUS_METERS,
        clear: true,
        reason,
        idempotency_key,
      },
    };
  }

  const rawLat = source.latitude;
  const rawLon = source.longitude;
  if (
    typeof rawLat !== "number" ||
    !Number.isFinite(rawLat) ||
    rawLat < -90 ||
    rawLat > 90 ||
    typeof rawLon !== "number" ||
    !Number.isFinite(rawLon) ||
    rawLon < -180 ||
    rawLon > 180
  ) {
    return fail("PROJECT_LOCATION_INVALID");
  }

  const address = normalizeText(source.address, PROJECT_HUB_ADDRESS_MAX_LENGTH);
  if (address === undefined) return fail("PROJECT_LOCATION_INVALID");

  let radius_meters = PROJECT_HUB_DEFAULT_RADIUS_METERS;
  if (source.radius_meters !== undefined && source.radius_meters !== null) {
    if (
      typeof source.radius_meters !== "number" ||
      !Number.isSafeInteger(source.radius_meters) ||
      source.radius_meters < PROJECT_HUB_MIN_RADIUS_METERS ||
      source.radius_meters > PROJECT_HUB_MAX_RADIUS_METERS
    ) {
      return fail("PROJECT_LOCATION_INVALID");
    }
    radius_meters = source.radius_meters;
  }

  return {
    ok: true,
    value: {
      expected_version,
      address,
      latitude: Number((Object.is(rawLat, -0) ? 0 : rawLat).toFixed(7)),
      longitude: Number((Object.is(rawLon, -0) ? 0 : rawLon).toFixed(7)),
      radius_meters,
      clear: false,
      reason,
      idempotency_key,
    },
  };
}

export type GrantTeamScopeBody = {
  team_id: string;
  expected_pair_version: number;
  effective_from: string | null;
  reason: string;
  idempotency_key: string;
};

const GRANT_TEAM_SCOPE_ALLOWED_KEYS = new Set([
  "team_id",
  "expected_pair_version",
  "effective_from",
  "reason",
  "idempotency_key",
]);

export function parseGrantTeamScopeBody(body: unknown): ProjectHubParsed<GrantTeamScopeBody> {
  if (!isRecord(body) || Object.keys(body).some((k) => !GRANT_TEAM_SCOPE_ALLOWED_KEYS.has(k))) {
    return fail("PROJECT_INPUT_INVALID");
  }
  const team_id = isUuid(body.team_id) ? body.team_id : null;
  const expected_pair_version =
    body.expected_pair_version === undefined ? 0 : parseVersion(body.expected_pair_version);
  const reason = parseRequiredReason(body.reason);
  const idempotency_key = isUuid(body.idempotency_key) ? body.idempotency_key : null;

  let effective_from: string | null = null;
  if (body.effective_from !== undefined && body.effective_from !== null) {
    if (
      typeof body.effective_from !== "string" ||
      !PROJECT_HUB_DATE_PATTERN.test(body.effective_from) ||
      !isRealCalendarDate(body.effective_from)
    ) {
      return fail("PROJECT_INPUT_INVALID");
    }
    effective_from = body.effective_from;
  }

  if (!team_id || expected_pair_version === null || !reason || !idempotency_key) {
    return fail("PROJECT_INPUT_INVALID");
  }

  return {
    ok: true,
    value: {
      team_id,
      expected_pair_version,
      effective_from,
      reason,
      idempotency_key,
    },
  };
}

// ---------------------------------------------------------------------------
// Strict Response Projectors
// ---------------------------------------------------------------------------

function str(v: unknown): string | null {
  return typeof v === "string" && v.trim() !== "" ? v : null;
}

function nullableStr(v: unknown): string | null | undefined {
  if (v === null) return null;
  return typeof v === "string" ? (v.trim() === "" ? null : v) : undefined;
}

function rawStr(v: unknown): string | null {
  return typeof v === "string" ? v : null;
}

function bool(v: unknown): boolean | null {
  return typeof v === "boolean" ? v : null;
}

function nonNegInt(v: unknown): number | null {
  return typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : null;
}

function nullableNonNegInt(v: unknown): number | null | undefined {
  return v === null ? null : (nonNegInt(v) ?? undefined);
}

function finiteNum(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? (Object.is(v, -0) ? 0 : v) : null;
}

function decimalString(v: unknown): string | null {
  if (typeof v === "string" && DECIMAL_STRING_PATTERN.test(v)) return v;
  if (typeof v === "number" && Number.isFinite(v)) return String(Object.is(v, -0) ? 0 : v);
  return null;
}

function nullableDecimalString(v: unknown): string | null | undefined {
  return v === null ? null : (decimalString(v) ?? undefined);
}

function projectArray<T>(
  raw: unknown,
  itemProjector: (item: unknown) => T | null,
): T[] | null {
  if (!Array.isArray(raw)) return null;
  const out: T[] = [];
  for (const item of raw) {
    const projected = itemProjector(item);
    if (projected === null) return null;
    out.push(projected);
  }
  return out;
}

const PERMISSION_REQUIRED_KEYS = [
  "can_create_project",
  "can_edit_master",
  "can_edit_gps",
  "can_manage_pms",
  "can_manage_team_scopes",
  "can_manage_accountants",
  "can_view_workforce_stats",
  "can_view_finance_summary",
  "can_create_recruitment_brief",
  "can_manage_media",
] as const;

const PERMISSION_ALL_KEYS = new Set<string>([
  ...PERMISSION_REQUIRED_KEYS,
  "can_edit_payroll_schedule",
]);

function hasOnlyAllowedKeys(
  value: Record<string, unknown>,
  required: readonly string[],
  allowed: ReadonlySet<string>,
): boolean {
  for (const k of required) {
    if (!(k in value)) return false;
  }
  for (const k of Object.keys(value)) {
    if (!allowed.has(k)) return false;
  }
  return true;
}

const PAY_CYCLE_CONFIG_KEYS = [
  "temp_cycle_type",
  "temp_cycle_anchor_day",
  "perm_cycle_type",
  "perm_cycle_anchor_day",
  "perm_fee_duration_days",
  "weekly_payroll_enabled",
  "weekly_holdback_workdays",
  "advance_allowed_weekdays",
  "weekly_payroll_allowed_weekdays",
] as const;

const PAY_CYCLE_TYPES = ["CALENDAR_MONTH", "CUSTOM_ANCHOR_DAY"] as const;

function parseNullableWeekdays(value: unknown): number[] | null | undefined {
  if (value === null) return null;
  if (!Array.isArray(value)) return undefined;
  const out: number[] = [];
  for (const item of value) {
    if (typeof item !== "number" || !Number.isInteger(item) || item < 1 || item > 7) {
      return undefined;
    }
    out.push(item);
  }
  return out;
}

function projectPayCycleConfigFields(
  value: Record<string, unknown>,
): ProjectHubPayCycleConfigFields | null {
  const out: ProjectHubPayCycleConfigFields = {};
  if ("temp_cycle_type" in value) {
    if (!isOneOf(value.temp_cycle_type, PAY_CYCLE_TYPES)) return null;
    out.temp_cycle_type = value.temp_cycle_type;
  }
  if ("temp_cycle_anchor_day" in value) {
    const v = parseNullableIntInRange(value.temp_cycle_anchor_day, 1, 28);
    if (v === undefined || v === null) return null;
    out.temp_cycle_anchor_day = v;
  }
  if ("perm_cycle_type" in value) {
    if (!isOneOf(value.perm_cycle_type, PAY_CYCLE_TYPES)) return null;
    out.perm_cycle_type = value.perm_cycle_type;
  }
  if ("perm_cycle_anchor_day" in value) {
    const v = parseNullableIntInRange(value.perm_cycle_anchor_day, 1, 28);
    if (v === undefined || v === null) return null;
    out.perm_cycle_anchor_day = v;
  }
  if ("perm_fee_duration_days" in value) {
    const v = parseNullableIntInRange(value.perm_fee_duration_days, 30, 365);
    if (v === undefined || v === null) return null;
    out.perm_fee_duration_days = v;
  }
  if ("weekly_payroll_enabled" in value) {
    const v = bool(value.weekly_payroll_enabled);
    if (v === null) return null;
    out.weekly_payroll_enabled = v;
  }
  if ("weekly_holdback_workdays" in value) {
    const v = parseNullableIntInRange(value.weekly_holdback_workdays, 0, 14);
    if (v === undefined || v === null) return null;
    out.weekly_holdback_workdays = v;
  }
  if ("advance_allowed_weekdays" in value) {
    const v = parseNullableWeekdays(value.advance_allowed_weekdays);
    if (v === undefined) return null;
    out.advance_allowed_weekdays = v;
  }
  if ("weekly_payroll_allowed_weekdays" in value) {
    const v = parseNullableWeekdays(value.weekly_payroll_allowed_weekdays);
    if (v === undefined) return null;
    out.weekly_payroll_allowed_weekdays = v;
  }
  return out;
}

const SCHEDULE_KEYS = [
  "workday_cutoff_day",
  "workday_check_window_days",
  "payroll_publish_day",
  "payroll_publish_month_offset",
  "payroll_payout_day",
  "payroll_payout_month_offset",
] as const;

function projectScheduleFields(
  value: Record<string, unknown>,
): ProjectHubPayrollSchedule | null {
  const workday_cutoff_day =
    "workday_cutoff_day" in value
      ? parseNullableIntInRange(value.workday_cutoff_day, 1, 31)
      : null;
  const workday_check_window_days =
    "workday_check_window_days" in value
      ? parseNullableIntInRange(value.workday_check_window_days, 1, 15)
      : null;
  const payroll_publish_day =
    "payroll_publish_day" in value
      ? parseNullableIntInRange(value.payroll_publish_day, 1, 31)
      : null;
  const payroll_publish_month_offset =
    "payroll_publish_month_offset" in value
      ? parseMonthOffset(value.payroll_publish_month_offset)
      : 1;
  const payroll_payout_day =
    "payroll_payout_day" in value
      ? parseNullableIntInRange(value.payroll_payout_day, 1, 31)
      : null;
  const payroll_payout_month_offset =
    "payroll_payout_month_offset" in value
      ? parseMonthOffset(value.payroll_payout_month_offset)
      : 1;

  if (
    workday_cutoff_day === undefined ||
    workday_check_window_days === undefined ||
    payroll_publish_day === undefined ||
    payroll_publish_month_offset === null ||
    payroll_payout_day === undefined ||
    payroll_payout_month_offset === null
  ) {
    return null;
  }

  return {
    workday_cutoff_day,
    workday_check_window_days,
    payroll_publish_day,
    payroll_publish_month_offset,
    payroll_payout_day,
    payroll_payout_month_offset,
  };
}

function projectLatestPayrollCycle(value: unknown): ProjectHubLatestPayrollCycle | null {
  if (
    !isRecord(value) ||
    !exactKeys(value, [
      "cycle_id",
      "period_id",
      "period_code",
      "period_label",
      "cycle_status",
      "cutoff_due_date",
      "check_deadline_at",
      "payslip_due_date",
      "payout_due_date",
      "workday_published_at",
      "workday_finalized_at",
      "payslip_published_at",
      "payroll_paid_at",
      "latest_workday_batch_id",
      "latest_payslip_batch_id",
    ])
  ) {
    return null;
  }
  const cycle_id = isUuid(value.cycle_id) ? value.cycle_id : null;
  const period_id = isUuid(value.period_id) ? value.period_id : null;
  const period_code = str(value.period_code);
  const period_label = str(value.period_label);
  const cycle_status = isOneOf(value.cycle_status, PROJECT_HUB_PAYROLL_CYCLE_STATUSES)
    ? value.cycle_status
    : null;
  const cutoff_due_date = nullableStr(value.cutoff_due_date);
  const check_deadline_at = nullableStr(value.check_deadline_at);
  const payslip_due_date = nullableStr(value.payslip_due_date);
  const payout_due_date = nullableStr(value.payout_due_date);
  const workday_published_at = nullableStr(value.workday_published_at);
  const workday_finalized_at = nullableStr(value.workday_finalized_at);
  const payslip_published_at = nullableStr(value.payslip_published_at);
  const payroll_paid_at = nullableStr(value.payroll_paid_at);
  const latest_workday_batch_id =
    value.latest_workday_batch_id === null
      ? null
      : isUuid(value.latest_workday_batch_id)
        ? value.latest_workday_batch_id
        : undefined;
  const latest_payslip_batch_id =
    value.latest_payslip_batch_id === null
      ? null
      : isUuid(value.latest_payslip_batch_id)
        ? value.latest_payslip_batch_id
        : undefined;

  if (
    !cycle_id ||
    !period_id ||
    !period_code ||
    !period_label ||
    !cycle_status ||
    cutoff_due_date === undefined ||
    check_deadline_at === undefined ||
    payslip_due_date === undefined ||
    payout_due_date === undefined ||
    workday_published_at === undefined ||
    workday_finalized_at === undefined ||
    payslip_published_at === undefined ||
    payroll_paid_at === undefined ||
    latest_workday_batch_id === undefined ||
    latest_payslip_batch_id === undefined
  ) {
    return null;
  }

  return {
    cycle_id,
    period_id,
    period_code,
    period_label,
    cycle_status,
    cutoff_due_date,
    check_deadline_at,
    payslip_due_date,
    payout_due_date,
    workday_published_at,
    workday_finalized_at,
    payslip_published_at,
    payroll_paid_at,
    latest_workday_batch_id,
    latest_payslip_batch_id,
  };
}

export function projectProjectHubPermissions(value: unknown): ProjectHubPermissions | null {
  if (!isRecord(value) || !hasOnlyAllowedKeys(value, PERMISSION_REQUIRED_KEYS, PERMISSION_ALL_KEYS)) {
    return null;
  }
  const out: Record<string, boolean> = {};
  for (const key of PERMISSION_REQUIRED_KEYS) {
    const b = bool(value[key]);
    if (b === null) return null;
    out[key] = b;
  }
  if ("can_edit_payroll_schedule" in value) {
    const b = bool(value.can_edit_payroll_schedule);
    if (b === null) return null;
    out.can_edit_payroll_schedule = b;
  } else {
    out.can_edit_payroll_schedule = false;
  }
  return out as ProjectHubPermissions;
}

export function projectProjectHubFilterCatalogs(
  value: unknown,
): ProjectHubFilterCatalogs | null {
  if (
    !isRecord(value) ||
    !exactKeys(value, [
      "provinces",
      "industrial_parks",
      "manager_candidates",
      "accountant_candidates",
      "teams",
      "permissions",
    ])
  ) {
    return null;
  }

  const provinces = projectArray(value.provinces, (row): ProjectHubCatalogProvince | null => {
    if (
      !isRecord(row) ||
      !exactKeys(row, ["province_id", "province_code", "display_name", "active"])
    ) {
      return null;
    }
    const province_id = isUuid(row.province_id) ? row.province_id : null;
    const province_code = str(row.province_code);
    const display_name = str(row.display_name);
    const active = bool(row.active);
    if (!province_id || !province_code || !display_name || active === null) return null;
    return { province_id, province_code, display_name, active };
  });

  const industrial_parks = projectArray(
    value.industrial_parks,
    (row): ProjectHubCatalogIndustrialPark | null => {
      if (
        !isRecord(row) ||
        !exactKeys(row, [
          "industrial_park_id",
          "industrial_park_code",
          "province_id",
          "display_name",
          "active",
        ])
      ) {
        return null;
      }
      const industrial_park_id = isUuid(row.industrial_park_id) ? row.industrial_park_id : null;
      const industrial_park_code = str(row.industrial_park_code);
      const province_id = isUuid(row.province_id) ? row.province_id : null;
      const display_name = str(row.display_name);
      const active = bool(row.active);
      if (
        !industrial_park_id ||
        !industrial_park_code ||
        !province_id ||
        !display_name ||
        active === null
      ) {
        return null;
      }
      return {
        industrial_park_id,
        industrial_park_code,
        province_id,
        display_name,
        active,
      };
    },
  );

  const manager_candidates = projectArray(
    value.manager_candidates,
    (row): ProjectHubCatalogManagerCandidate | null => {
      if (
        !isRecord(row) ||
        !exactKeys(row, [
          "recruiter_id",
          "display_name",
          "personnel_code",
          "personnel_position",
        ])
      ) {
        return null;
      }
      const recruiter_id = isUuid(row.recruiter_id) ? row.recruiter_id : null;
      const display_name = str(row.display_name);
      const personnel_code = nullableStr(row.personnel_code);
      const personnel_position = nullableStr(row.personnel_position);
      if (
        !recruiter_id ||
        !display_name ||
        personnel_code === undefined ||
        personnel_position === undefined
      ) {
        return null;
      }
      return { recruiter_id, display_name, personnel_code, personnel_position };
    },
  );

  const accountant_candidates = projectArray(
    value.accountant_candidates,
    (row): ProjectHubCatalogAccountantCandidate | null => {
      if (
        !isRecord(row) ||
        !exactKeys(row, [
          "app_user_id",
          "display_name",
          "employee_code",
          "in_accounting_department",
        ])
      ) {
        return null;
      }
      const app_user_id = isUuid(row.app_user_id) ? row.app_user_id : null;
      const display_name = str(row.display_name);
      const employee_code = nullableStr(row.employee_code);
      const in_accounting_department = bool(row.in_accounting_department);
      if (
        !app_user_id ||
        !display_name ||
        employee_code === undefined ||
        in_accounting_department === null
      ) {
        return null;
      }
      return {
        app_user_id,
        display_name,
        employee_code,
        in_accounting_department,
      };
    },
  );

  const teams = projectArray(value.teams, (row): ProjectHubCatalogTeam | null => {
    if (!isRecord(row) || !exactKeys(row, ["team_id", "code", "display_name", "active"])) {
      return null;
    }
    const team_id = isUuid(row.team_id) ? row.team_id : null;
    const code = rawStr(row.code);
    const display_name = str(row.display_name);
    const active = bool(row.active);
    if (!team_id || code === null || !display_name || active === null) return null;
    return { team_id, code, display_name, active };
  });

  const permissions = projectProjectHubPermissions(value.permissions);

  if (
    !provinces ||
    !industrial_parks ||
    !manager_candidates ||
    !accountant_candidates ||
    !teams ||
    !permissions
  ) {
    return null;
  }

  return {
    provinces,
    industrial_parks,
    manager_candidates,
    accountant_candidates,
    teams,
    permissions,
  };
}

function projectListFacets(value: unknown): ProjectHubListFacets | null {
  const keys = [
    "total_count",
    "active_count",
    "preparing_count",
    "paused_count",
    "closed_count",
    "inactive_or_closed_count",
    "my_projects_count",
    "missing_gps_count",
    "filtered_count",
    "limit",
    "offset",
    "has_more",
  ] as const;
  if (!isRecord(value) || !exactKeys(value, keys)) return null;
  const has_more = bool(value.has_more);
  if (has_more === null) return null;
  const nums: Record<string, number> = {};
  for (const k of keys) {
    if (k === "has_more") continue;
    const n = nonNegInt(value[k]);
    if (n === null) return null;
    nums[k] = n;
  }
  return { ...(nums as Omit<ProjectHubListFacets, "has_more">), has_more };
}

function projectListItem(value: unknown): ProjectHubListItem | null {
  const keys = [
    "project_id",
    "display_name",
    "active",
    "version",
    "lifecycle_status",
    "priority_level",
    "customer_name",
    "manufacturing_industry",
    "default_province_id",
    "default_province_name",
    "default_industrial_park_id",
    "default_industrial_park_name",
    "rehire_policy",
    "rehire_cooldown_days",
    "has_gps",
    "location_address",
    "location_radius_meters",
    "location_confirmed_at",
    "active_managers",
    "active_accountants",
    "active_team_count",
    "active_on_worker_count",
    "published_brief_count",
    "is_my_project",
    "updated_at",
  ] as const;
  const allowedKeys = new Set<string>([...keys, ...SCHEDULE_KEYS]);
  if (!isRecord(value) || !hasOnlyAllowedKeys(value, keys, allowedKeys)) return null;
  const schedule = projectScheduleFields(value);
  if (!schedule) return null;

  const project_id = str(value.project_id);
  const display_name = str(value.display_name);
  const active = bool(value.active);
  const version = nonNegInt(value.version);
  const lifecycle_status = isOneOf(value.lifecycle_status, PROJECT_HUB_LIFECYCLE_STATUSES)
    ? value.lifecycle_status
    : null;
  const priority_level = isOneOf(value.priority_level, PROJECT_HUB_PRIORITY_LEVELS)
    ? value.priority_level
    : null;
  const customer_name = nullableStr(value.customer_name);
  const manufacturing_industry = nullableStr(value.manufacturing_industry);
  const default_province_id =
    value.default_province_id === null
      ? null
      : isUuid(value.default_province_id)
        ? value.default_province_id
        : undefined;
  const default_province_name = nullableStr(value.default_province_name);
  const default_industrial_park_id =
    value.default_industrial_park_id === null
      ? null
      : isUuid(value.default_industrial_park_id)
        ? value.default_industrial_park_id
        : undefined;
  const default_industrial_park_name = nullableStr(value.default_industrial_park_name);
  const rehire_policy = isOneOf(value.rehire_policy, PROJECT_HUB_REHIRE_POLICIES)
    ? value.rehire_policy
    : null;
  const rehire_cooldown_days = nullableNonNegInt(value.rehire_cooldown_days);
  const has_gps = bool(value.has_gps);
  const location_address = nullableStr(value.location_address);
  const location_radius_meters = nullableNonNegInt(value.location_radius_meters);
  const location_confirmed_at = nullableStr(value.location_confirmed_at);
  const active_team_count = nonNegInt(value.active_team_count);
  const active_on_worker_count = nullableNonNegInt(value.active_on_worker_count);
  const published_brief_count = nonNegInt(value.published_brief_count);
  const is_my_project = bool(value.is_my_project);
  const updated_at = nullableStr(value.updated_at);

  const active_managers = projectArray(
    value.active_managers,
    (m): ProjectHubListManagerSummary | null => {
      if (!isRecord(m) || !exactKeys(m, ["recruiter_id", "display_name"])) return null;
      const recruiter_id = isUuid(m.recruiter_id) ? m.recruiter_id : null;
      const mName = str(m.display_name);
      return recruiter_id && mName ? { recruiter_id, display_name: mName } : null;
    },
  );
  const active_accountants = projectArray(
    value.active_accountants,
    (a): ProjectHubListAccountantSummary | null => {
      if (!isRecord(a) || !exactKeys(a, ["app_user_id", "display_name"])) return null;
      const app_user_id = isUuid(a.app_user_id) ? a.app_user_id : null;
      const aName = str(a.display_name);
      return app_user_id && aName ? { app_user_id, display_name: aName } : null;
    },
  );

  if (
    !project_id ||
    !display_name ||
    active === null ||
    version === null ||
    !lifecycle_status ||
    !priority_level ||
    customer_name === undefined ||
    manufacturing_industry === undefined ||
    default_province_id === undefined ||
    default_province_name === undefined ||
    default_industrial_park_id === undefined ||
    default_industrial_park_name === undefined ||
    !rehire_policy ||
    rehire_cooldown_days === undefined ||
    has_gps === null ||
    location_address === undefined ||
    location_radius_meters === undefined ||
    location_confirmed_at === undefined ||
    !active_managers ||
    !active_accountants ||
    active_team_count === null ||
    active_on_worker_count === undefined ||
    published_brief_count === null ||
    is_my_project === null ||
    updated_at === undefined
  ) {
    return null;
  }

  return {
    project_id,
    display_name,
    active,
    version,
    lifecycle_status,
    priority_level,
    customer_name,
    manufacturing_industry,
    default_province_id,
    default_province_name,
    default_industrial_park_id,
    default_industrial_park_name,
    rehire_policy,
    rehire_cooldown_days,
    ...schedule,
    has_gps,
    location_address,
    location_radius_meters,
    location_confirmed_at,
    active_managers,
    active_accountants,
    active_team_count,
    active_on_worker_count,
    published_brief_count,
    is_my_project,
    updated_at,
  };
}

export function projectProjectHubListResult(value: unknown): ProjectHubListResult | null {
  if (!isRecord(value) || !exactKeys(value, ["facets", "permissions", "items"])) return null;
  const facets = projectListFacets(value.facets);
  const permissions = projectProjectHubPermissions(value.permissions);
  const items = projectArray(value.items, projectListItem);
  if (!facets || !permissions || !items) return null;
  return { facets, permissions, items };
}

function projectLocation(value: unknown): ProjectHubLocation | null {
  if (
    !isRecord(value) ||
    !exactKeys(value, [
      "address",
      "latitude",
      "longitude",
      "radius_meters",
      "confirmed_at",
      "confirmed_by_user_id",
      "confirmed_by_display_name",
    ])
  ) {
    return null;
  }
  const address = nullableStr(value.address);
  const latitude = finiteNum(value.latitude);
  const longitude = finiteNum(value.longitude);
  const radius_meters = nonNegInt(value.radius_meters);
  const confirmed_at = nullableStr(value.confirmed_at);
  const confirmed_by_user_id =
    value.confirmed_by_user_id === null
      ? null
      : isUuid(value.confirmed_by_user_id)
        ? value.confirmed_by_user_id
        : undefined;
  const confirmed_by_display_name = nullableStr(value.confirmed_by_display_name);

  if (
    address === undefined ||
    latitude === null ||
    latitude < -90 ||
    latitude > 90 ||
    longitude === null ||
    longitude < -180 ||
    longitude > 180 ||
    radius_meters === null ||
    radius_meters < PROJECT_HUB_MIN_RADIUS_METERS ||
    radius_meters > PROJECT_HUB_MAX_RADIUS_METERS ||
    confirmed_at === undefined ||
    confirmed_by_user_id === undefined ||
    confirmed_by_display_name === undefined
  ) {
    return null;
  }

  return {
    address,
    latitude,
    longitude,
    radius_meters,
    confirmed_at,
    confirmed_by_user_id,
    confirmed_by_display_name,
  };
}

function projectProfile(value: unknown): ProjectHubProfile | null {
  const keys = [
    "project_id",
    "display_name",
    "active",
    "version",
    "lifecycle_status",
    "priority_level",
    "customer_name",
    "manufacturing_industry",
    "default_province_id",
    "default_province_code",
    "default_province_name",
    "default_industrial_park_id",
    "default_industrial_park_code",
    "default_industrial_park_name",
    "rehire_policy",
    "rehire_cooldown_days",
    "operational_notes",
    "location",
    "created_at",
    "updated_at",
  ] as const;
  const allowedKeys = new Set<string>([
    ...keys,
    ...SCHEDULE_KEYS,
    ...PAY_CYCLE_CONFIG_KEYS,
    "latest_payroll_cycle",
  ]);
  if (!isRecord(value) || !hasOnlyAllowedKeys(value, keys, allowedKeys)) return null;
  const schedule = projectScheduleFields(value);
  if (!schedule) return null;
  const payCycleConfig = projectPayCycleConfigFields(value);
  if (!payCycleConfig) return null;
  const latest_payroll_cycle =
    !("latest_payroll_cycle" in value) || value.latest_payroll_cycle === null
      ? null
      : projectLatestPayrollCycle(value.latest_payroll_cycle);
  if (
    "latest_payroll_cycle" in value &&
    value.latest_payroll_cycle !== null &&
    latest_payroll_cycle === null
  ) {
    return null;
  }

  const project_id = str(value.project_id);
  const display_name = str(value.display_name);
  const active = bool(value.active);
  const version = nonNegInt(value.version);
  const lifecycle_status = isOneOf(value.lifecycle_status, PROJECT_HUB_LIFECYCLE_STATUSES)
    ? value.lifecycle_status
    : null;
  const priority_level = isOneOf(value.priority_level, PROJECT_HUB_PRIORITY_LEVELS)
    ? value.priority_level
    : null;
  const customer_name = nullableStr(value.customer_name);
  const manufacturing_industry = nullableStr(value.manufacturing_industry);
  const default_province_id =
    value.default_province_id === null
      ? null
      : isUuid(value.default_province_id)
        ? value.default_province_id
        : undefined;
  const default_province_code = nullableStr(value.default_province_code);
  const default_province_name = nullableStr(value.default_province_name);
  const default_industrial_park_id =
    value.default_industrial_park_id === null
      ? null
      : isUuid(value.default_industrial_park_id)
        ? value.default_industrial_park_id
        : undefined;
  const default_industrial_park_code = nullableStr(value.default_industrial_park_code);
  const default_industrial_park_name = nullableStr(value.default_industrial_park_name);
  const rehire_policy = isOneOf(value.rehire_policy, PROJECT_HUB_REHIRE_POLICIES)
    ? value.rehire_policy
    : null;
  const rehire_cooldown_days = nullableNonNegInt(value.rehire_cooldown_days);
  const operational_notes = nullableStr(value.operational_notes);
  const location = value.location === null ? null : projectLocation(value.location);
  const created_at = nullableStr(value.created_at);
  const updated_at = nullableStr(value.updated_at);

  if (
    !project_id ||
    !display_name ||
    active === null ||
    version === null ||
    !lifecycle_status ||
    !priority_level ||
    customer_name === undefined ||
    manufacturing_industry === undefined ||
    default_province_id === undefined ||
    default_province_code === undefined ||
    default_province_name === undefined ||
    default_industrial_park_id === undefined ||
    default_industrial_park_code === undefined ||
    default_industrial_park_name === undefined ||
    !rehire_policy ||
    rehire_cooldown_days === undefined ||
    operational_notes === undefined ||
    (value.location !== null && location === null) ||
    created_at === undefined ||
    updated_at === undefined
  ) {
    return null;
  }

  return {
    project_id,
    display_name,
    active,
    version,
    lifecycle_status,
    priority_level,
    customer_name,
    manufacturing_industry,
    default_province_id,
    default_province_code,
    default_province_name,
    default_industrial_park_id,
    default_industrial_park_code,
    default_industrial_park_name,
    rehire_policy,
    rehire_cooldown_days,
    operational_notes,
    ...schedule,
    ...payCycleConfig,
    latest_payroll_cycle,
    location,
    created_at,
    updated_at,
  };
}

function projectOrganization(value: unknown): ProjectHubOrganization | null {
  if (
    !isRecord(value) ||
    !exactKeys(value, ["managers", "accountants", "next_accountant_version", "team_scopes"])
  ) {
    return null;
  }

  const managers = projectArray(value.managers, (row): ProjectHubOrganizationManager | null => {
    if (
      !isRecord(row) ||
      !exactKeys(row, [
        "assignment_id",
        "project_id",
        "project_version",
        "manager_recruiter_id",
        "display_name",
        "personnel_code",
        "personnel_position",
        "valid_from",
        "valid_to",
        "effective",
        "version",
        "revoked_at",
        "created_at",
        "updated_at",
      ])
    ) {
      return null;
    }
    const assignment_id = isUuid(row.assignment_id) ? row.assignment_id : null;
    const project_id = str(row.project_id);
    const project_version = nonNegInt(row.project_version);
    const manager_recruiter_id = isUuid(row.manager_recruiter_id) ? row.manager_recruiter_id : null;
    const display_name = str(row.display_name);
    const personnel_code = nullableStr(row.personnel_code);
    const personnel_position = nullableStr(row.personnel_position);
    const valid_from = str(row.valid_from);
    const valid_to = nullableStr(row.valid_to);
    const effective = bool(row.effective);
    const version = nonNegInt(row.version);
    const revoked_at = nullableStr(row.revoked_at);
    const created_at = str(row.created_at);
    const updated_at = str(row.updated_at);
    if (
      !assignment_id ||
      !project_id ||
      project_version === null ||
      !manager_recruiter_id ||
      !display_name ||
      personnel_code === undefined ||
      personnel_position === undefined ||
      !valid_from ||
      valid_to === undefined ||
      effective === null ||
      version === null ||
      revoked_at === undefined ||
      !created_at ||
      !updated_at
    ) {
      return null;
    }
    return {
      assignment_id,
      project_id,
      project_version,
      manager_recruiter_id,
      display_name,
      personnel_code,
      personnel_position,
      valid_from,
      valid_to,
      effective,
      version,
      revoked_at,
      created_at,
      updated_at,
    };
  });

  const accountants = projectArray(
    value.accountants,
    (row): ProjectHubOrganizationAccountant | null => {
      if (
        !isRecord(row) ||
        !exactKeys(row, [
          "assignment_id",
          "project_id",
          "version",
          "accountant_user_id",
          "display_name",
          "employee_code",
          "in_accounting_department",
          "valid_from",
          "valid_to",
          "state",
          "ended_at",
          "created_at",
          "updated_at",
        ])
      ) {
        return null;
      }
      const assignment_id = isUuid(row.assignment_id) ? row.assignment_id : null;
      const project_id = str(row.project_id);
      const version = nonNegInt(row.version);
      const accountant_user_id = isUuid(row.accountant_user_id) ? row.accountant_user_id : null;
      const display_name = str(row.display_name);
      const employee_code = nullableStr(row.employee_code);
      const in_accounting_department = bool(row.in_accounting_department);
      const valid_from = str(row.valid_from);
      const valid_to = nullableStr(row.valid_to);
      const state = str(row.state);
      const ended_at = nullableStr(row.ended_at);
      const created_at = str(row.created_at);
      const updated_at = str(row.updated_at);
      if (
        !assignment_id ||
        !project_id ||
        version === null ||
        !accountant_user_id ||
        !display_name ||
        employee_code === undefined ||
        in_accounting_department === null ||
        !valid_from ||
        valid_to === undefined ||
        !state ||
        ended_at === undefined ||
        !created_at ||
        !updated_at
      ) {
        return null;
      }
      return {
        assignment_id,
        project_id,
        version,
        accountant_user_id,
        display_name,
        employee_code,
        in_accounting_department,
        valid_from,
        valid_to,
        state,
        ended_at,
        created_at,
        updated_at,
      };
    },
  );

  const next_accountant_version = nonNegInt(value.next_accountant_version);

  const team_scopes = projectArray(
    value.team_scopes,
    (row): ProjectHubOrganizationTeamScope | null => {
      if (
        !isRecord(row) ||
        !exactKeys(row, [
          "mapping_id",
          "project_id",
          "team_id",
          "team_code",
          "team_display_name",
          "team_active",
          "valid_from",
          "valid_to",
          "is_current",
          "effective",
          "version",
          "revoked_at",
          "created_at",
          "updated_at",
        ])
      ) {
        return null;
      }
      const mapping_id = isUuid(row.mapping_id) ? row.mapping_id : null;
      const project_id = str(row.project_id);
      const team_id = isUuid(row.team_id) ? row.team_id : null;
      const team_code = rawStr(row.team_code);
      const team_display_name = str(row.team_display_name);
      const team_active = bool(row.team_active);
      const valid_from = str(row.valid_from);
      const valid_to = nullableStr(row.valid_to);
      const is_current = bool(row.is_current);
      const effective = bool(row.effective);
      const version = nonNegInt(row.version);
      const revoked_at = nullableStr(row.revoked_at);
      const created_at = str(row.created_at);
      const updated_at = str(row.updated_at);
      if (
        !mapping_id ||
        !project_id ||
        !team_id ||
        team_code === null ||
        !team_display_name ||
        team_active === null ||
        !valid_from ||
        valid_to === undefined ||
        is_current === null ||
        effective === null ||
        version === null ||
        revoked_at === undefined ||
        !created_at ||
        !updated_at
      ) {
        return null;
      }
      return {
        mapping_id,
        project_id,
        team_id,
        team_code,
        team_display_name,
        team_active,
        valid_from,
        valid_to,
        is_current,
        effective,
        version,
        revoked_at,
        created_at,
        updated_at,
      };
    },
  );

  if (!managers || !accountants || next_accountant_version === null || !team_scopes) {
    return null;
  }
  return { managers, accountants, next_accountant_version, team_scopes };
}

function projectWorkforceSummary(value: unknown): ProjectHubWorkforceSummary | null {
  if (
    !isRecord(value) ||
    !exactKeys(value, [
      "active_on_count",
      "unconfirmed_count",
      "off_count",
      "pending_confirm_count",
      "channel_split",
      "hired_30d_count",
      "off_30d_count",
      "early_off_lt_7d_30d_count",
      "avg_off_reporting_lag_days_60d",
      "attendance_anomalies_7d",
      "attendance_anomalies_breakdown",
    ])
  ) {
    return null;
  }

  const active_on_count = nonNegInt(value.active_on_count);
  const unconfirmed_count = nonNegInt(value.unconfirmed_count);
  const off_count = nonNegInt(value.off_count);
  const pending_confirm_count = nonNegInt(value.pending_confirm_count);
  const hired_30d_count = nonNegInt(value.hired_30d_count);
  const off_30d_count = nonNegInt(value.off_30d_count);
  const early_off_lt_7d_30d_count = nonNegInt(value.early_off_lt_7d_30d_count);
  const avg_off_reporting_lag_days_60d =
    value.avg_off_reporting_lag_days_60d === null
      ? null
      : finiteNum(value.avg_off_reporting_lag_days_60d);
  const attendance_anomalies_7d = nonNegInt(value.attendance_anomalies_7d);

  if (!isRecord(value.channel_split) || !isRecord(value.attendance_anomalies_breakdown)) {
    return null;
  }
  const channelKeys = [
    "hrp_self_on",
    "hrp_ads_on",
    "hrp_ctv_on",
    "vendor_on",
    "temp_loan_in_on",
    "temp_loan_out_on",
  ] as const;
  if (!exactKeys(value.channel_split, channelKeys)) return null;
  const channel_split: Record<string, number> = {};
  for (const k of channelKeys) {
    const n = nonNegInt(value.channel_split[k]);
    if (n === null) return null;
    channel_split[k] = n;
  }

  const anomalyKeys = [
    "missing_checkout_count",
    "project_changed_mid_shift_count",
    "out_of_radius_count",
    "open_shift_count",
  ] as const;
  if (!exactKeys(value.attendance_anomalies_breakdown, anomalyKeys)) return null;
  const attendance_anomalies_breakdown: Record<string, number> = {};
  for (const k of anomalyKeys) {
    const n = nonNegInt(value.attendance_anomalies_breakdown[k]);
    if (n === null) return null;
    attendance_anomalies_breakdown[k] = n;
  }

  if (
    active_on_count === null ||
    unconfirmed_count === null ||
    off_count === null ||
    pending_confirm_count === null ||
    hired_30d_count === null ||
    off_30d_count === null ||
    early_off_lt_7d_30d_count === null ||
    (value.avg_off_reporting_lag_days_60d !== null &&
      avg_off_reporting_lag_days_60d === null) ||
    attendance_anomalies_7d === null
  ) {
    return null;
  }

  return {
    active_on_count,
    unconfirmed_count,
    off_count,
    pending_confirm_count,
    channel_split: channel_split as ProjectHubWorkforceChannelSplit,
    hired_30d_count,
    off_30d_count,
    early_off_lt_7d_30d_count,
    avg_off_reporting_lag_days_60d,
    attendance_anomalies_7d,
    attendance_anomalies_breakdown:
      attendance_anomalies_breakdown as ProjectHubAttendanceAnomaliesBreakdown,
  };
}

function projectRecruitmentCrmSummary(value: unknown): ProjectHubRecruitmentCrmSummary | null {
  if (
    !isRecord(value) ||
    !exactKeys(value, [
      "published_brief_count",
      "withdrawn_brief_count",
      "total_applications_count",
      "unread_applications_count",
      "crm_funnel",
      "briefs",
    ])
  ) {
    return null;
  }

  const published_brief_count = nonNegInt(value.published_brief_count);
  const withdrawn_brief_count = nonNegInt(value.withdrawn_brief_count);
  const total_applications_count = nonNegInt(value.total_applications_count);
  const unread_applications_count = nonNegInt(value.unread_applications_count);

  const funnelKeys = [
    "open_total",
    "new_count",
    "contacting_count",
    "interview_scheduled_count",
    "converted_count",
    "closed_no_convert_count",
    "waiting_entry_handoffs_count",
    "pending_reconcile_conversions",
    "active_desired_leads_count",
    "open_attribution_disputes_count",
  ] as const;
  if (!isRecord(value.crm_funnel) || !exactKeys(value.crm_funnel, funnelKeys)) return null;
  const crm_funnel: Record<string, number> = {};
  for (const k of funnelKeys) {
    const n = nonNegInt(value.crm_funnel[k]);
    if (n === null) return null;
    crm_funnel[k] = n;
  }

  const briefs = projectArray(
    value.briefs,
    (row): ProjectHubRecruitmentBriefSummary | null => {
      if (
        !isRecord(row) ||
        !exactKeys(row, [
          "brief_id",
          "status",
          "version",
          "customer_name",
          "shift_pattern",
          "expected_headcount",
          "base_salary_vnd",
          "average_income_min_vnd",
          "average_income_max_vnd",
          "industrial_park_id",
          "industrial_park_name",
          "published_at",
          "updated_at",
          "withdrawn_at",
          "application_count",
          "unread_application_count",
        ])
      ) {
        return null;
      }
      const brief_id = isUuid(row.brief_id) ? row.brief_id : null;
      const status = str(row.status);
      const version = nonNegInt(row.version);
      const customer_name = nullableStr(row.customer_name);
      const shift_pattern = nullableStr(row.shift_pattern);
      const expected_headcount = nullableNonNegInt(row.expected_headcount);
      const base_salary_vnd = nullableDecimalString(row.base_salary_vnd);
      const average_income_min_vnd = nullableDecimalString(row.average_income_min_vnd);
      const average_income_max_vnd = nullableDecimalString(row.average_income_max_vnd);
      const industrial_park_id =
        row.industrial_park_id === null
          ? null
          : isUuid(row.industrial_park_id)
            ? row.industrial_park_id
            : undefined;
      const industrial_park_name = nullableStr(row.industrial_park_name);
      const published_at = nullableStr(row.published_at);
      const updated_at = nullableStr(row.updated_at);
      const withdrawn_at = nullableStr(row.withdrawn_at);
      const application_count = nonNegInt(row.application_count);
      const unread_application_count = nonNegInt(row.unread_application_count);

      if (
        !brief_id ||
        !status ||
        version === null ||
        customer_name === undefined ||
        shift_pattern === undefined ||
        expected_headcount === undefined ||
        base_salary_vnd === undefined ||
        average_income_min_vnd === undefined ||
        average_income_max_vnd === undefined ||
        industrial_park_id === undefined ||
        industrial_park_name === undefined ||
        published_at === undefined ||
        updated_at === undefined ||
        withdrawn_at === undefined ||
        application_count === null ||
        unread_application_count === null
      ) {
        return null;
      }

      return {
        brief_id,
        status,
        version,
        customer_name,
        shift_pattern,
        expected_headcount,
        base_salary_vnd,
        average_income_min_vnd,
        average_income_max_vnd,
        industrial_park_id,
        industrial_park_name,
        published_at,
        updated_at,
        withdrawn_at,
        application_count,
        unread_application_count,
      };
    },
  );

  if (
    published_brief_count === null ||
    withdrawn_brief_count === null ||
    total_applications_count === null ||
    unread_applications_count === null ||
    !briefs
  ) {
    return null;
  }

  return {
    published_brief_count,
    withdrawn_brief_count,
    total_applications_count,
    unread_applications_count,
    crm_funnel: crm_funnel as ProjectHubCrmFunnel,
    briefs,
  };
}

function projectFinanceSummary(value: unknown): ProjectHubFinanceSummary | null {
  const requiredKeys = [
    "total_payable_minor",
    "total_advance_minor",
    "net_balance_minor",
    "overdue_payable_minor",
    "overdue_entry_count",
    "due_today_payable_minor",
    "due_today_entry_count",
    "open_periods",
    "salary_advance_summary",
  ] as const;
  const allowedKeys = new Set<string>([...requiredKeys, "latest_payroll_cycle"]);
  if (!isRecord(value) || !hasOnlyAllowedKeys(value, requiredKeys, allowedKeys)) {
    return null;
  }
  const latest_payroll_cycle =
    !("latest_payroll_cycle" in value) || value.latest_payroll_cycle === null
      ? null
      : projectLatestPayrollCycle(value.latest_payroll_cycle);
  if (
    "latest_payroll_cycle" in value &&
    value.latest_payroll_cycle !== null &&
    latest_payroll_cycle === null
  ) {
    return null;
  }

  const total_payable_minor = decimalString(value.total_payable_minor);
  const total_advance_minor = decimalString(value.total_advance_minor);
  const net_balance_minor = decimalString(value.net_balance_minor);
  const overdue_payable_minor = decimalString(value.overdue_payable_minor);
  const overdue_entry_count = nonNegInt(value.overdue_entry_count);
  const due_today_payable_minor = decimalString(value.due_today_payable_minor);
  const due_today_entry_count = nonNegInt(value.due_today_entry_count);

  const open_periods = projectArray(
    value.open_periods,
    (row): ProjectHubFinanceOpenPeriod | null => {
      if (
        !isRecord(row) ||
        !exactKeys(row, ["period_id", "period_code", "label", "start_date", "end_date", "status"])
      ) {
        return null;
      }
      const period_id = isUuid(row.period_id) ? row.period_id : null;
      const period_code = str(row.period_code);
      const label = str(row.label);
      const start_date = str(row.start_date);
      const end_date = str(row.end_date);
      const status = str(row.status);
      if (!period_id || !period_code || !label || !start_date || !end_date || !status) {
        return null;
      }
      return { period_id, period_code, label, start_date, end_date, status };
    },
  );

  if (
    !isRecord(value.salary_advance_summary) ||
    !exactKeys(value.salary_advance_summary, [
      "open_count",
      "open_amount_vnd",
      "approved_count",
      "approved_amount_vnd",
      "pending_evidence_count",
    ])
  ) {
    return null;
  }
  const sa = value.salary_advance_summary;
  const open_count = nonNegInt(sa.open_count);
  const open_amount_vnd = decimalString(sa.open_amount_vnd);
  const approved_count = nonNegInt(sa.approved_count);
  const approved_amount_vnd = decimalString(sa.approved_amount_vnd);
  const pending_evidence_count = nonNegInt(sa.pending_evidence_count);

  if (
    total_payable_minor === null ||
    total_advance_minor === null ||
    net_balance_minor === null ||
    overdue_payable_minor === null ||
    overdue_entry_count === null ||
    due_today_payable_minor === null ||
    due_today_entry_count === null ||
    !open_periods ||
    open_count === null ||
    open_amount_vnd === null ||
    approved_count === null ||
    approved_amount_vnd === null ||
    pending_evidence_count === null
  ) {
    return null;
  }

  return {
    total_payable_minor,
    total_advance_minor,
    net_balance_minor,
    overdue_payable_minor,
    overdue_entry_count,
    due_today_payable_minor,
    due_today_entry_count,
    open_periods,
    latest_payroll_cycle,
    salary_advance_summary: {
      open_count,
      open_amount_vnd,
      approved_count,
      approved_amount_vnd,
      pending_evidence_count,
    },
  };
}

export function projectProjectHubDetail(value: unknown): ProjectHubDetail | null {
  if (
    !isRecord(value) ||
    !exactKeys(value, [
      "profile",
      "permissions",
      "organization",
      "workforce_summary",
      "recruitment_crm_summary",
      "finance_summary",
    ])
  ) {
    return null;
  }

  const profile = projectProfile(value.profile);
  const permissions = projectProjectHubPermissions(value.permissions);
  const organization = projectOrganization(value.organization);
  const recruitment_crm_summary = projectRecruitmentCrmSummary(value.recruitment_crm_summary);

  if (!profile || !permissions || !organization || !recruitment_crm_summary) {
    return null;
  }

  // Fail-closed isolation: when permission is false, NEVER expose workforce/finance data.
  let workforce_summary: ProjectHubWorkforceSummary | null = null;
  if (permissions.can_view_workforce_stats && value.workforce_summary !== null) {
    workforce_summary = projectWorkforceSummary(value.workforce_summary);
    if (workforce_summary === null) return null;
  }

  let finance_summary: ProjectHubFinanceSummary | null = null;
  if (permissions.can_view_finance_summary && value.finance_summary !== null) {
    finance_summary = projectFinanceSummary(value.finance_summary);
    if (finance_summary === null) return null;
  }

  return {
    profile,
    permissions,
    organization,
    workforce_summary,
    recruitment_crm_summary,
    finance_summary,
  };
}

const PROFILE_MUTATION_KEYS = [
  "project_id",
  "display_name",
  "active",
  "version",
  "revision_id",
  "lifecycle_status",
  "priority_level",
  "customer_name",
  "manufacturing_industry",
  "default_province_id",
  "default_industrial_park_id",
  "rehire_policy",
  "rehire_cooldown_days",
  "operational_notes",
] as const;

function projectProfileMutationBase(
  value: Record<string, unknown>,
): ProjectHubProfileMutationResult | null {
  const project_id = str(value.project_id);
  const display_name = str(value.display_name);
  const active = bool(value.active);
  const version = nonNegInt(value.version);
  const revision_id = isUuid(value.revision_id) ? value.revision_id : null;
  const lifecycle_status = isOneOf(value.lifecycle_status, PROJECT_HUB_LIFECYCLE_STATUSES)
    ? value.lifecycle_status
    : null;
  const priority_level = isOneOf(value.priority_level, PROJECT_HUB_PRIORITY_LEVELS)
    ? value.priority_level
    : null;
  const customer_name = nullableStr(value.customer_name);
  const manufacturing_industry = nullableStr(value.manufacturing_industry);
  const default_province_id =
    value.default_province_id === null
      ? null
      : isUuid(value.default_province_id)
        ? value.default_province_id
        : undefined;
  const default_industrial_park_id =
    value.default_industrial_park_id === null
      ? null
      : isUuid(value.default_industrial_park_id)
        ? value.default_industrial_park_id
        : undefined;
  const rehire_policy = isOneOf(value.rehire_policy, PROJECT_HUB_REHIRE_POLICIES)
    ? value.rehire_policy
    : null;
  const rehire_cooldown_days = nullableNonNegInt(value.rehire_cooldown_days);
  const operational_notes = nullableStr(value.operational_notes);

  if (
    !project_id ||
    !display_name ||
    active === null ||
    version === null ||
    !revision_id ||
    !lifecycle_status ||
    !priority_level ||
    customer_name === undefined ||
    manufacturing_industry === undefined ||
    default_province_id === undefined ||
    default_industrial_park_id === undefined ||
    !rehire_policy ||
    rehire_cooldown_days === undefined ||
    operational_notes === undefined
  ) {
    return null;
  }

  const schedule = projectScheduleFields(value);
  if (!schedule) return null;

  return {
    project_id,
    display_name,
    active,
    version,
    revision_id,
    lifecycle_status,
    priority_level,
    customer_name,
    manufacturing_industry,
    default_province_id,
    default_industrial_park_id,
    rehire_policy,
    rehire_cooldown_days,
    operational_notes,
    ...schedule,
  };
}

const CREATE_RESULT_ALLOWED_KEYS = new Set<string>([
  ...PROFILE_MUTATION_KEYS,
  ...SCHEDULE_KEYS,
  "created",
]);

const UPDATE_PROFILE_RESULT_ALLOWED_KEYS = new Set<string>([
  ...PROFILE_MUTATION_KEYS,
  ...SCHEDULE_KEYS,
]);

export function projectProjectHubCreateResult(value: unknown): ProjectHubCreateResult | null {
  if (
    !isRecord(value) ||
    !hasOnlyAllowedKeys(value, [...PROFILE_MUTATION_KEYS, "created"], CREATE_RESULT_ALLOWED_KEYS)
  ) {
    return null;
  }
  const base = projectProfileMutationBase(value);
  const created = bool(value.created);
  if (!base || created === null) return null;
  return { ...base, created };
}

export function projectProjectHubUpdateProfileResult(
  value: unknown,
): ProjectHubProfileMutationResult | null {
  if (
    !isRecord(value) ||
    !hasOnlyAllowedKeys(value, PROFILE_MUTATION_KEYS, UPDATE_PROFILE_RESULT_ALLOWED_KEYS)
  ) {
    return null;
  }
  return projectProfileMutationBase(value);
}

export function projectProjectHubPayrollScheduleResult(
  value: unknown,
): ProjectHubPayrollScheduleMutationResult | null {
  if (
    !isRecord(value) ||
    !exactKeys(value, [
      "project_id",
      "version",
      "revision_id",
      "workday_cutoff_day",
      "workday_check_window_days",
      "payroll_publish_day",
      "payroll_publish_month_offset",
      "payroll_payout_day",
      "payroll_payout_month_offset",
      "updated_at",
    ])
  ) {
    return null;
  }
  const project_id = str(value.project_id);
  const version = nonNegInt(value.version);
  const revision_id = isUuid(value.revision_id) ? value.revision_id : null;
  const schedule = projectScheduleFields(value);
  const updated_at = nullableStr(value.updated_at);
  if (!project_id || version === null || !revision_id || !schedule || updated_at === undefined) {
    return null;
  }
  return {
    project_id,
    version,
    revision_id,
    ...schedule,
    updated_at,
  };
}

export function projectProjectHubLocationResult(
  value: unknown,
): ProjectHubLocationMutationResult | null {
  if (
    !isRecord(value) ||
    !exactKeys(value, ["project_id", "display_name", "active", "version", "revision_id", "location"])
  ) {
    return null;
  }
  const project_id = str(value.project_id);
  const display_name = str(value.display_name);
  const active = bool(value.active);
  const version = nonNegInt(value.version);
  const revision_id = isUuid(value.revision_id) ? value.revision_id : null;
  if (!project_id || !display_name || active === null || version === null || !revision_id) {
    return null;
  }

  if (value.location === null) {
    return { project_id, display_name, active, version, revision_id, location: null };
  }
  const loc = value.location;
  if (
    !isRecord(loc) ||
    !exactKeys(loc, [
      "address",
      "latitude",
      "longitude",
      "radius_meters",
      "confirmed_at",
      "confirmed_by_user_id",
    ])
  ) {
    return null;
  }
  const address = nullableStr(loc.address);
  const latitude = finiteNum(loc.latitude);
  const longitude = finiteNum(loc.longitude);
  const radius_meters = nonNegInt(loc.radius_meters);
  const confirmed_at = nullableStr(loc.confirmed_at);
  const confirmed_by_user_id =
    loc.confirmed_by_user_id === null
      ? null
      : isUuid(loc.confirmed_by_user_id)
        ? loc.confirmed_by_user_id
        : undefined;
  if (
    address === undefined ||
    latitude === null ||
    latitude < -90 ||
    latitude > 90 ||
    longitude === null ||
    longitude < -180 ||
    longitude > 180 ||
    radius_meters === null ||
    radius_meters < PROJECT_HUB_MIN_RADIUS_METERS ||
    radius_meters > PROJECT_HUB_MAX_RADIUS_METERS ||
    confirmed_at === undefined ||
    confirmed_by_user_id === undefined
  ) {
    return null;
  }

  return {
    project_id,
    display_name,
    active,
    version,
    revision_id,
    location: {
      address,
      latitude,
      longitude,
      radius_meters,
      confirmed_at,
      confirmed_by_user_id,
    },
  };
}

export function projectProjectHubTeamScopeGrantResult(
  value: unknown,
): ProjectHubTeamScopeGrantResult | null {
  if (
    !isRecord(value) ||
    !exactKeys(value, [
      "mapping_id",
      "project_id",
      "team_id",
      "valid_from",
      "valid_to",
      "version",
      "is_current",
      "created_at",
    ])
  ) {
    return null;
  }
  const mapping_id = isUuid(value.mapping_id) ? value.mapping_id : null;
  const project_id = str(value.project_id);
  const team_id = isUuid(value.team_id) ? value.team_id : null;
  const valid_from = str(value.valid_from);
  const valid_to = nullableStr(value.valid_to);
  const version = nonNegInt(value.version);
  const is_current = bool(value.is_current);
  const created_at = str(value.created_at);
  if (
    !mapping_id ||
    !project_id ||
    !team_id ||
    !valid_from ||
    valid_to === undefined ||
    version === null ||
    is_current === null ||
    !created_at
  ) {
    return null;
  }
  return {
    mapping_id,
    project_id,
    team_id,
    valid_from,
    valid_to,
    version,
    is_current,
    created_at,
  };
}

export function projectProjectHubTimelineResult(
  value: unknown,
): ProjectHubTimelineResult | null {
  if (
    !isRecord(value) ||
    !exactKeys(value, ["project_id", "total_count", "limit", "offset", "has_more", "items"])
  ) {
    return null;
  }
  const project_id = str(value.project_id);
  const total_count = nonNegInt(value.total_count);
  const limit = nonNegInt(value.limit);
  const offset = nonNegInt(value.offset);
  const has_more = bool(value.has_more);
  const items = projectArray(value.items, (row): ProjectHubTimelineItem | null => {
    if (
      !isRecord(row) ||
      !exactKeys(row, [
        "event_id",
        "event_kind",
        "occurred_at",
        "actor_user_id",
        "actor_display_name",
        "reason",
        "summary",
        "metadata",
      ])
    ) {
      return null;
    }
    const event_id = str(row.event_id);
    const event_kind = isOneOf(row.event_kind, PROJECT_HUB_TIMELINE_EVENT_KINDS)
      ? row.event_kind
      : null;
    const occurred_at = str(row.occurred_at);
    const actor_user_id =
      row.actor_user_id === null
        ? null
        : isUuid(row.actor_user_id)
          ? row.actor_user_id
          : undefined;
    const actor_display_name = nullableStr(row.actor_display_name);
    const reason = nullableStr(row.reason);
    const summary = str(row.summary);
    const metadata =
      row.metadata === null
        ? null
        : isRecord(row.metadata)
          ? row.metadata
          : undefined;
    if (
      !event_id ||
      !event_kind ||
      !occurred_at ||
      actor_user_id === undefined ||
      actor_display_name === undefined ||
      reason === undefined ||
      !summary ||
      metadata === undefined
    ) {
      return null;
    }
    return {
      event_id,
      event_kind,
      occurred_at,
      actor_user_id,
      actor_display_name,
      reason,
      summary,
      metadata,
    };
  });

  if (
    !project_id ||
    total_count === null ||
    limit === null ||
    offset === null ||
    has_more === null ||
    !items
  ) {
    return null;
  }
  return { project_id, total_count, limit, offset, has_more, items };
}

export { hasExactKeysWithOptionalReason };
