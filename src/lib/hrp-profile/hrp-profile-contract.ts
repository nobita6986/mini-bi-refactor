import { isRealCalendarDate } from "../analytics/identity/identity-shared.mjs";
import { isUuid } from "../http/direct-entry-api-guard.ts";

export const HRP_PROFILE_ERROR_CODES = [
  "NOT_FOUND",
  "PERSON_NOT_FOUND",
  "UNAUTHENTICATED",
  "ACTOR_NOT_AVAILABLE",
  "EXTERNAL_ACCOUNT_FORBIDDEN",
  "FORBIDDEN",
  "CSRF_REJECTED",
  "CLIENT_AUTHORITY_FIELD_FORBIDDEN",
  "CONTENT_TYPE_INVALID",
  "BODY_TOO_LARGE",
  "HRP_PROFILE_VALIDATION_ERROR",
  "ORG_VALIDATION_ERROR",
  "VERSION_CONFLICT",
  "IDEMPOTENCY_CONFLICT",
  "HRP_PROFILE_UNAVAILABLE",
] as const;

export type HrpProfileErrorCode = (typeof HRP_PROFILE_ERROR_CODES)[number];

export function hrpProfileErrorStatus(code: HrpProfileErrorCode): number {
  switch (code) {
    case "UNAUTHENTICATED":
      return 401;
    case "ACTOR_NOT_AVAILABLE":
    case "EXTERNAL_ACCOUNT_FORBIDDEN":
    case "FORBIDDEN":
    case "CSRF_REJECTED":
      return 403;
    case "NOT_FOUND":
    case "PERSON_NOT_FOUND":
      return 404;
    case "VERSION_CONFLICT":
    case "IDEMPOTENCY_CONFLICT":
      return 409;
    case "BODY_TOO_LARGE":
      return 413;
    case "CONTENT_TYPE_INVALID":
      return 415;
    case "CLIENT_AUTHORITY_FIELD_FORBIDDEN":
    case "HRP_PROFILE_VALIDATION_ERROR":
    case "ORG_VALIDATION_ERROR":
      return 400;
    case "HRP_PROFILE_UNAVAILABLE":
    default:
      return 500;
  }
}

export type HrpProfileState = "LINKED" | "PERSON_ONLY" | "UNLINKED_ACCOUNT";
export type HrpProfileViewerMode = "SELF" | "ADMIN";
export type HrpProfileDateSyncStatus =
  | "MATCH"
  | "ONLY_ORG_DATE"
  | "ONLY_LEAVE_DATE"
  | "MISMATCH"
  | "BOTH_MISSING";

export type HrpProfilePeriod = {
  from_date: string;
  to_date: string;
  as_of_date: string;
};

export type HrpProfilePerson = {
  person_id: string;
  employee_code: string;
  full_name: string;
  status: "ACTIVE" | "INACTIVE";
  joined_on: string | null;
  phone: string | null;
  contact_email: string | null;
  address: string | null;
  job_title: string | null;
  recruiter_id: string | null;
  deactivated_at: string | null;
  deactivate_reason: string | null;
  version: number;
  updated_at: string;
  missing_fields: string[];
};

export type HrpProfileEmploymentDates = {
  joined_on: string | null;
  org_joined_on: string | null;
  leave_work_start_date: string | null;
  leave_official_effective_date: string | null;
  leave_employment_status: "UNCONFIGURED" | "PROBATION" | "OFFICIAL";
  date_sync_status: HrpProfileDateSyncStatus;
};

export type HrpProfileAccount = {
  app_user_id: string;
  login_id: string | null;
  display_name: string | null;
  enabled: boolean;
  started_at: string | null;
  source_kind: string | null;
  evidence_date: string | null;
  account_created_at: string;
  created_at: string;
};

export type HrpProfileAccountLinkHistoryItem = {
  link_id: string;
  person_id: string;
  app_user_id: string;
  login_id: string | null;
  display_name: string | null;
  enabled: boolean;
  is_active: boolean;
  started_at: string;
  ended_at: string | null;
  source_kind: string;
  evidence_date: string | null;
  reason: string;
  ended_reason: string | null;
};

export type HrpProfileDepartmentRef = {
  membership_id: string;
  department_id: string;
  system_key: string | null;
  code: string;
  name: string;
  started_at: string;
  source_kind: string;
  evidence_date: string | null;
};

export type HrpProfileDepartmentHistoryItem = HrpProfileDepartmentRef & {
  is_active: boolean;
  ended_at: string | null;
  reason: string;
  ended_reason: string | null;
};

export type HrpProfileDepartmentHeadAssignment = {
  head_assignment_id: string;
  department_id: string;
  system_key: string | null;
  code: string;
  name: string;
  is_active: boolean;
  started_at: string;
  ended_at: string | null;
  source_kind: string;
  evidence_date: string | null;
};

export type HrpProfileTeamMembership = {
  membership_id: string;
  team_id: string;
  team_code: string;
  team_name: string;
  team_active: boolean;
  valid_from: string;
  valid_to: string | null;
  is_current: boolean;
};

export type HrpProfileRecruiter = {
  recruiter_id: string;
  personnel_code: string | null;
  display_name: string;
  personnel_position: string | null;
  active: boolean;
  link_verified: boolean;
  link_is_current: boolean;
  link_suspended_by_disable: boolean;
  current_teams: HrpProfileTeamMembership[];
  team_history: HrpProfileTeamMembership[];
};

export type HrpProfileTeamLeaderAssignment = {
  assignment_id: string;
  team_id: string;
  team_code: string;
  team_name: string;
  team_active: boolean;
  leader_app_user_id: string;
  leader_recruiter_id: string;
  valid_from: string;
  valid_to: string | null;
  is_current: boolean;
  suspended_by_account_disable: boolean;
  runtime_effective: boolean;
};

export type HrpProfileProjectManagerAssignment = {
  assignment_id: string;
  project_id: string;
  project_name: string;
  project_active: boolean;
  valid_from: string;
  valid_to: string | null;
  is_current: boolean;
  revoked_at: string | null;
  runtime_effective: boolean;
  drift_reason: string | null;
};

export type HrpProfileProjectAccountantAssignment = {
  assignment_id: string;
  project_id: string;
  project_name: string;
  project_active: boolean;
  accountant_user_id: string;
  valid_from: string;
  valid_to: string | null;
  is_current: boolean;
  ended_at: string | null;
  in_accounting_dept: boolean;
  runtime_effective: boolean;
};

export type HrpProfileAuthzGroup = {
  membership_id: string;
  group_id: string;
  group_code: string;
  group_name: string;
  is_system_admin: boolean;
  group_active: boolean;
  department_id: string;
  department_code: string;
  department_name: string;
  department_system_key: string | null;
  team_id: string | null;
  team_code: string | null;
  team_name: string | null;
  started_at: string;
  source_kind: string;
  is_protected: boolean;
  cross_department_drift: boolean;
};

export type HrpProfileOrganizationAndProjects = {
  active_department: HrpProfileDepartmentRef | null;
  department_history: HrpProfileDepartmentHistoryItem[];
  department_head_assignments: HrpProfileDepartmentHeadAssignment[];
  recruiter: HrpProfileRecruiter | null;
  team_leader_assignments: HrpProfileTeamLeaderAssignment[];
  project_manager_assignments: HrpProfileProjectManagerAssignment[];
  project_accountant_assignments: HrpProfileProjectAccountantAssignment[];
  business_roles: string[];
  app_authz_groups: HrpProfileAuthzGroup[];
};

export type HrpProfileKpiProjectRow = {
  project_id: string;
  project_name: string;
  hired_confirmed_count: number;
  hired_direct_count: number;
  hired_ctv_count: number;
};

export type HrpProfileKpiTeamRow = {
  team_id: string | null;
  team_code: string | null;
  team_name: string | null;
  team_active: boolean | null;
  hired_confirmed_count: number;
  hired_direct_count: number;
  hired_ctv_count: number;
};

export type HrpProfileHistoricalRecruiterLink = {
  app_user_id: string;
  recruiter_id: string;
  personnel_code: string | null;
  display_name: string;
  valid_from: string;
  valid_to: string | null;
  is_current: boolean;
  hired_confirmed_count_in_period: number;
};

export type HrpProfileRecruitmentKpi = {
  recruiter_id: string | null;
  has_recruiter_profile: boolean;
  hired_confirmed_count: number;
  hired_direct_count: number;
  hired_ctv_count: number;
  proxy_entered_by_others_count: number;
  entered_for_others_count: number;
  pending_transfer_count: number;
  by_project: HrpProfileKpiProjectRow[];
  by_team_snapshot: HrpProfileKpiTeamRow[];
  historical_account_recruiter_links: HrpProfileHistoricalRecruiterLink[];
};

export type HrpProfileLeaveBalance = {
  year: number;
  total_granted_units: number;
  carry_over_units: number;
  accrued_units: number;
  seniority_units: number;
  reserved_units: number;
  consumed_units: number;
  expired_units: number;
  available_units: number;
  unmaterialized_accrual_units: number;
};

export type HrpProfileLeaveRequestSummary = {
  request_id: string;
  status: string;
  pay_treatment: string;
  requested_units: number;
  start_date: string | null;
  end_date: string | null;
  leave_types: string[];
  submitted_at: string;
  decided_at: string | null;
};

export type HrpProfileLeaveSummary = {
  profile_configured: boolean;
  employment_status: "UNCONFIGURED" | "PROBATION" | "OFFICIAL";
  work_start_date: string | null;
  official_effective_date: string | null;
  next_seniority_effective_date: string | null;
  next_seniority_units: number;
  balance: HrpProfileLeaveBalance;
  recent_requests: HrpProfileLeaveRequestSummary[];
  routing_summary: Record<string, unknown> | null;
  deep_link: string;
  admin_deep_link: string;
};

export type HrpProfileAttendanceSummary = {
  branch_name: string;
  slot_policy_name: string;
  period_checkin_days_count: number;
  pending_explanations_count: number;
  approved_explanations_count: number;
  deep_link: string;
};

export type HrpProfileWorkReportsSummary = {
  active_obligations_count: number;
  overdue_obligations_count: number;
  submitted_in_period_count: number;
  active_delegations_count: number;
  deep_link: string;
};

export type HrpProfileApprovalResponsibility = {
  code: string;
  label: string;
  scope_summary: string;
  deep_link: string;
};

export type HrpProfileAttendanceLeaveWork = {
  leave: HrpProfileLeaveSummary;
  attendance: HrpProfileAttendanceSummary;
  work_reports: HrpProfileWorkReportsSummary;
  approval_responsibilities: HrpProfileApprovalResponsibility[];
};

export type HrpProfileAuditHistoryItem = {
  source: "ORG_AUDIT" | "ACCOUNT_REVISION";
  event_id: string;
  action: string;
  reason: string | null;
  actor_app_user_id: string | null;
  actor_display_name: string | null;
  target_app_user_id: string | null;
  version: number | null;
  before_snapshot: Record<string, unknown> | null;
  after_snapshot: Record<string, unknown> | null;
  created_at: string;
};

export type HrpProfilePayload = {
  profile_state: HrpProfileState;
  viewer_mode: HrpProfileViewerMode;
  can_edit_fields: boolean;
  guidance: string | null;
  period: HrpProfilePeriod;
  person: HrpProfilePerson | null;
  employment_dates: HrpProfileEmploymentDates;
  account: HrpProfileAccount | null;
  account_link_history: HrpProfileAccountLinkHistoryItem[];
  organization_and_projects: HrpProfileOrganizationAndProjects;
  recruitment_kpi: HrpProfileRecruitmentKpi;
  attendance_leave_work: HrpProfileAttendanceLeaveWork;
  audit_history: HrpProfileAuditHistoryItem[];
};

export type HrpProfilePatchResult = {
  replayed: boolean;
  person_id: string;
  version: number;
  phone: string | null;
  contact_email: string | null;
  address: string | null;
  job_title: string | null;
  updated_at: string;
  audit_event_id: string;
};

export type ParsedHrpProfileQuery = {
  from_date: string | null;
  to_date: string | null;
  as_of_date: string | null;
};

export type ParsedPatchHrpProfileBody = {
  expected_version: number;
  phone: string | null;
  contact_email: string | null;
  address: string | null;
  job_title: string | null;
  reason: string;
  idempotency_key: string;
};

export type ParseResult<T> =
  | { ok: true; value: T }
  | { ok: false; code: HrpProfileErrorCode };

const ALLOWED_QUERY_KEYS = new Set(["from", "to", "as_of"]);

const FORBIDDEN_AUTHORITY_KEYS = new Set([
  "auth_subject",
  "app_user_id",
  "actor_id",
  "actor_app_user_id",
  "actor_user_id",
  "user_id",
  "capabilities",
  "scopes",
  "scope",
  "roles",
  "role",
  "groups",
  "group_ids",
  "is_admin",
  "is_full_admin",
  "viewer_mode",
  "can_edit_fields",
  "effective_grants",
]);

const ALLOWED_PATCH_KEYS = new Set([
  "expected_version",
  "phone",
  "contact_email",
  "address",
  "job_title",
  "reason",
  "idempotency_key",
]);

const PHONE_REGEX = /^[0-9+() .-]+$/;
const EMAIL_REGEX = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const STRICT_CTRL_REGEX = /[\x00-\x1F\x7F]/;
const REASON_CTRL_REGEX = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseHrpProfileQuery(url: URL): ParseResult<ParsedHrpProfileQuery> {
  const seen = new Set<string>();
  for (const key of url.searchParams.keys()) {
    const normalizedKey = key.trim().toLowerCase();
    if (FORBIDDEN_AUTHORITY_KEYS.has(normalizedKey)) {
      return { ok: false, code: "CLIENT_AUTHORITY_FIELD_FORBIDDEN" };
    }
    if (!ALLOWED_QUERY_KEYS.has(key)) {
      return { ok: false, code: "HRP_PROFILE_VALIDATION_ERROR" };
    }
    if (seen.has(key)) {
      return { ok: false, code: "HRP_PROFILE_VALIDATION_ERROR" };
    }
    seen.add(key);
  }

  const readIsoDate = (name: string): ParseResult<string | null> => {
    const all = url.searchParams.getAll(name);
    if (all.length === 0) return { ok: true, value: null };
    if (all.length > 1) return { ok: false, code: "HRP_PROFILE_VALIDATION_ERROR" };
    const trimmed = all[0].trim();
    if (trimmed === "") return { ok: false, code: "HRP_PROFILE_VALIDATION_ERROR" };
    if (!isRealCalendarDate(trimmed)) {
      return { ok: false, code: "HRP_PROFILE_VALIDATION_ERROR" };
    }
    return { ok: true, value: trimmed };
  };

  const fromDate = readIsoDate("from");
  if (!fromDate.ok) return fromDate;
  const toDate = readIsoDate("to");
  if (!toDate.ok) return toDate;
  const asOfDate = readIsoDate("as_of");
  if (!asOfDate.ok) return asOfDate;

  if (fromDate.value !== null && toDate.value !== null && fromDate.value > toDate.value) {
    return { ok: false, code: "HRP_PROFILE_VALIDATION_ERROR" };
  }

  return {
    ok: true,
    value: {
      from_date: fromDate.value,
      to_date: toDate.value,
      as_of_date: asOfDate.value,
    },
  };
}

function parseNullableTrimmedText(
  value: unknown,
): { ok: true; value: string | null } | { ok: false } {
  if (value === null) return { ok: true, value: null };
  if (typeof value !== "string") return { ok: false };
  const trimmed = value.trim();
  return { ok: true, value: trimmed === "" ? null : trimmed };
}

const DEFAULT_SELF_PATCH_REASON = "Tự cập nhật thông tin cá nhân";

export function parsePatchHrpProfileBody(
  raw: unknown,
  headerIdempotencyKey: string | null,
  options?: { allowEmptyReason?: boolean },
): ParseResult<ParsedPatchHrpProfileBody> {
  if (!isRecord(raw)) {
    return { ok: false, code: "HRP_PROFILE_VALIDATION_ERROR" };
  }

  for (const key of Object.keys(raw)) {
    if (FORBIDDEN_AUTHORITY_KEYS.has(key.trim().toLowerCase())) {
      return { ok: false, code: "CLIENT_AUTHORITY_FIELD_FORBIDDEN" };
    }
    if (!ALLOWED_PATCH_KEYS.has(key)) {
      return { ok: false, code: "HRP_PROFILE_VALIDATION_ERROR" };
    }
  }

  const expectedVersion = raw.expected_version;
  if (
    typeof expectedVersion !== "number" ||
    !Number.isSafeInteger(expectedVersion) ||
    expectedVersion < 1
  ) {
    return { ok: false, code: "HRP_PROFILE_VALIDATION_ERROR" };
  }

  if (
    !Object.hasOwn(raw, "phone") ||
    !Object.hasOwn(raw, "contact_email") ||
    !Object.hasOwn(raw, "address") ||
    !Object.hasOwn(raw, "job_title")
  ) {
    return { ok: false, code: "HRP_PROFILE_VALIDATION_ERROR" };
  }

  const phone = parseNullableTrimmedText(raw.phone);
  const contactEmail = parseNullableTrimmedText(raw.contact_email);
  const address = parseNullableTrimmedText(raw.address);
  const jobTitle = parseNullableTrimmedText(raw.job_title);
  if (!phone.ok || !contactEmail.ok || !address.ok || !jobTitle.ok) {
    return { ok: false, code: "HRP_PROFILE_VALIDATION_ERROR" };
  }

  if (
    phone.value !== null &&
    (phone.value.length < 8 ||
      phone.value.length > 32 ||
      !PHONE_REGEX.test(phone.value) ||
      phone.value.replace(/[^0-9]/g, "").length < 8 ||
      STRICT_CTRL_REGEX.test(phone.value))
  ) {
    return { ok: false, code: "HRP_PROFILE_VALIDATION_ERROR" };
  }

  if (
    contactEmail.value !== null &&
    (contactEmail.value.length < 3 ||
      contactEmail.value.length > 254 ||
      !EMAIL_REGEX.test(contactEmail.value) ||
      STRICT_CTRL_REGEX.test(contactEmail.value))
  ) {
    return { ok: false, code: "HRP_PROFILE_VALIDATION_ERROR" };
  }

  if (
    address.value !== null &&
    (address.value.length < 1 ||
      address.value.length > 400 ||
      STRICT_CTRL_REGEX.test(address.value))
  ) {
    return { ok: false, code: "HRP_PROFILE_VALIDATION_ERROR" };
  }

  if (
    jobTitle.value !== null &&
    (jobTitle.value.length < 1 ||
      jobTitle.value.length > 120 ||
      STRICT_CTRL_REGEX.test(jobTitle.value))
  ) {
    return { ok: false, code: "HRP_PROFILE_VALIDATION_ERROR" };
  }

  let reason: string;
  if (raw.reason === undefined || raw.reason === null) {
    if (!options?.allowEmptyReason) {
      return { ok: false, code: "HRP_PROFILE_VALIDATION_ERROR" };
    }
    reason = DEFAULT_SELF_PATCH_REASON;
  } else if (typeof raw.reason !== "string") {
    return { ok: false, code: "HRP_PROFILE_VALIDATION_ERROR" };
  } else {
    const trimmedReason = raw.reason.trim();
    if (trimmedReason.length === 0) {
      if (!options?.allowEmptyReason) {
        return { ok: false, code: "HRP_PROFILE_VALIDATION_ERROR" };
      }
      reason = DEFAULT_SELF_PATCH_REASON;
    } else if (trimmedReason.length > 500 || REASON_CTRL_REGEX.test(trimmedReason)) {
      return { ok: false, code: "HRP_PROFILE_VALIDATION_ERROR" };
    } else {
      reason = trimmedReason;
    }
  }

  let bodyIdem: string | null = null;
  if (Object.hasOwn(raw, "idempotency_key") && raw.idempotency_key !== undefined) {
    if (typeof raw.idempotency_key !== "string") {
      return { ok: false, code: "HRP_PROFILE_VALIDATION_ERROR" };
    }
    const trimmed = raw.idempotency_key.trim();
    if (trimmed.length === 0) {
      return { ok: false, code: "HRP_PROFILE_VALIDATION_ERROR" };
    }
    bodyIdem = trimmed;
  }

  const headerIdem =
    typeof headerIdempotencyKey === "string" && headerIdempotencyKey.trim().length > 0
      ? headerIdempotencyKey.trim()
      : null;

  if (bodyIdem !== null && headerIdem !== null && bodyIdem !== headerIdem) {
    return { ok: false, code: "HRP_PROFILE_VALIDATION_ERROR" };
  }

  const idempotencyKey = bodyIdem ?? headerIdem;
  if (
    idempotencyKey === null ||
    idempotencyKey.length < 1 ||
    idempotencyKey.length > 128 ||
    STRICT_CTRL_REGEX.test(idempotencyKey)
  ) {
    return { ok: false, code: "HRP_PROFILE_VALIDATION_ERROR" };
  }

  return {
    ok: true,
    value: {
      expected_version: expectedVersion,
      phone: phone.value,
      contact_email: contactEmail.value,
      address: address.value,
      job_title: jobTitle.value,
      reason,
      idempotency_key: idempotencyKey,
    },
  };
}

export function projectHrpProfileResponse(raw: unknown): HrpProfilePayload | null {
  if (!isRecord(raw)) return null;
  if (
    raw.profile_state !== "LINKED" &&
    raw.profile_state !== "PERSON_ONLY" &&
    raw.profile_state !== "UNLINKED_ACCOUNT"
  ) {
    return null;
  }
  if (raw.viewer_mode !== "SELF" && raw.viewer_mode !== "ADMIN") return null;
  if (typeof raw.can_edit_fields !== "boolean") return null;
  if (raw.guidance !== null && typeof raw.guidance !== "string") return null;

  if (
    !isRecord(raw.period) ||
    typeof raw.period.from_date !== "string" ||
    typeof raw.period.to_date !== "string" ||
    typeof raw.period.as_of_date !== "string"
  ) {
    return null;
  }

  if (raw.person !== null && (!isRecord(raw.person) || !isUuid(raw.person.person_id))) {
    return null;
  }
  if (raw.profile_state === "UNLINKED_ACCOUNT" && raw.person !== null) return null;
  if (raw.profile_state !== "UNLINKED_ACCOUNT" && raw.person === null) return null;

  if (!isRecord(raw.employment_dates)) return null;
  const rawDates = raw.employment_dates;
  if (
    rawDates.joined_on !== undefined &&
    rawDates.joined_on !== null &&
    typeof rawDates.joined_on !== "string"
  ) {
    return null;
  }
  const effectiveJoinedOn =
    (typeof rawDates.joined_on === "string" ? rawDates.joined_on : null) ??
    (typeof rawDates.org_joined_on === "string" ? rawDates.org_joined_on : null) ??
    (typeof rawDates.leave_work_start_date === "string" ? rawDates.leave_work_start_date : null) ??
    null;

  if (raw.account !== null && (!isRecord(raw.account) || !isUuid(raw.account.app_user_id))) {
    return null;
  }
  if (!Array.isArray(raw.account_link_history)) return null;
  if (!isRecord(raw.organization_and_projects)) return null;
  if (!isRecord(raw.recruitment_kpi)) return null;
  if (
    !isRecord(raw.attendance_leave_work) ||
    !isRecord(raw.attendance_leave_work.leave) ||
    !isRecord(raw.attendance_leave_work.attendance) ||
    !isRecord(raw.attendance_leave_work.work_reports) ||
    !Array.isArray(raw.attendance_leave_work.approval_responsibilities)
  ) {
    return null;
  }
  if (!Array.isArray(raw.audit_history)) return null;

  return {
    ...(raw as HrpProfilePayload),
    employment_dates: {
      ...(rawDates as HrpProfileEmploymentDates),
      joined_on: effectiveJoinedOn,
    },
  };
}

export function projectHrpProfilePatchResponse(raw: unknown): HrpProfilePatchResult | null {
  if (!isRecord(raw)) return null;
  if (
    typeof raw.replayed !== "boolean" ||
    !isUuid(raw.person_id) ||
    typeof raw.version !== "number" ||
    !Number.isSafeInteger(raw.version) ||
    raw.version < 1 ||
    (raw.phone !== null && typeof raw.phone !== "string") ||
    (raw.contact_email !== null && typeof raw.contact_email !== "string") ||
    (raw.address !== null && typeof raw.address !== "string") ||
    (raw.job_title !== null && typeof raw.job_title !== "string") ||
    typeof raw.updated_at !== "string" ||
    !isUuid(raw.audit_event_id)
  ) {
    return null;
  }
  return {
    replayed: raw.replayed,
    person_id: raw.person_id,
    version: raw.version,
    phone: raw.phone,
    contact_email: raw.contact_email,
    address: raw.address,
    job_title: raw.job_title,
    updated_at: raw.updated_at,
    audit_event_id: raw.audit_event_id,
  };
}
