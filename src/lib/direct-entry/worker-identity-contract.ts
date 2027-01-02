import { isRealCalendarDate } from "../analytics/identity/identity-shared.mjs";
import { validateClientBusinessPayload } from "../auth/direct-entry-v2.ts";
import { isCanonicalLaborTypeKey } from "../contracts/direct-entry-v1.ts";
import { isUuid } from "../http/direct-entry-api-guard.ts";

export const WORKER_IDENTITY_MAX_BODY_BYTES = 64 * 1024;
export const WORKER_IDENTITY_DEFAULT_PAGE_SIZE = 20;
export const WORKER_IDENTITY_MAX_PAGE_SIZE = 50;
export const WORKER_IDENTITY_MAX_OFFSET = 5000;

const CCCD_12_PATTERN = /^[0-9]{12}$/;
const ISO_DATE_PATTERN = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;
const CATALOG_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const WORKER_CODE_PATTERN = /^NLD-[0-9]{7,}$/;
const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;

const FORBIDDEN_PROFILE_FIELDS = new Set([
  "worker_code",
  "identity_status",
  "merged_into_worker_id",
  "profile_candidate_id",
  "version",
  "worker_id",
]);

const PROFILE_WRITABLE_KEYS = new Set([
  "national_id",
  "display_name",
  "date_of_birth",
  "gender",
  "phone",
  "address",
  "national_id_issued_at",
  "national_id_issued_place",
  "allow_without_national_id",
]);

const SEARCH_ALLOWED_KEYS = new Set([
  "query",
  "national_id",
  "code",
  "page_size",
  "offset",
  "only_unattached",
]);

const ATTACH_ALLOWED_KEYS = new Set([
  "project_id",
  "first_work_date",
  "recruiter_id",
  "team_id",
  "provider_type",
  "collaborator_id",
  "labor_type",
  "employment_status",
  "leave_date",
  "leave_reason_text",
  "general_note",
  "payment",
  "submission_state",
  "assignment_kind",
  "loan_home_entry_id",
  "loan_counts_for_recruitment_kpi",
  "is_borrowed_id",
  "borrowed_holder_full_name",
  "borrowed_holder_cccd",
]);

const PAYMENT_ALLOWED_KEYS = new Set([
  "state",
  "account_number",
  "bank_id",
  "bank_name",
  "account_holder_name",
]);

const SAFE_403_TOKENS = new Set<WorkerIdentityErrorCode>([
  "FORBIDDEN",
  "ACTOR_NOT_AVAILABLE",
  "CSRF_REJECTED",
  "WORKER_IDENTITY_ACCESS_DENIED",
  "WORKER_IDENTITY_INTAKE_DENIED",
  "WORKER_PROFILE_ACCESS_DENIED",
  "WORKER_CCCD_IMMUTABLE_IN_INTAKE",
  "WORKER_PRIVILEGED_EDIT_DENIED",
  "WORKER_PROFILE_MULTI_EPISODE_EDIT_DENIED",
  "PROJECT_SCOPE_DENIED",
  "CAPABILITY_DENIED",
]);

const SAFE_400_TOKENS = new Set<WorkerIdentityErrorCode>([
  "CONTENT_TYPE_INVALID",
  "INVALID_JSON",
  "PAYLOAD_TOO_LARGE",
  "IDEMPOTENCY_KEY_INVALID",
  "CLIENT_AUTHORITY_FIELD_FORBIDDEN",
  "WORKER_PROFILE_FIELD_FORBIDDEN",
  "WORKER_PROFILE_PAYLOAD_INVALID",
  "WORKER_PROFILE_ID_REQUIRED",
  "VERSION_REQUIRED",
  "WORKER_NATIONAL_ID_INVALID",
  "WORKER_DISPLAY_NAME_INVALID",
  "WORKER_DATE_OF_BIRTH_INVALID",
  "WORKER_GENDER_INVALID",
  "WORKER_PHONE_INVALID",
  "WORKER_ADDRESS_INVALID",
  "WORKER_ISSUED_AT_INVALID",
  "WORKER_ISSUED_PLACE_INVALID",
  "WORKER_EDIT_REASON_REQUIRED",
  "WORKER_SEARCH_PAGE_INVALID",
  "WORKER_SEARCH_QUERY_INVALID",
  "ATTACH_PAYLOAD_INVALID",
  "PROJECT_NOT_ACTIVE",
  "PROFILE_DATE_INVALID",
  "RECRUITER_NOT_ACTIVE",
  "RECRUITER_MEMBERSHIP_INVALID",
  "PROVIDER_TYPE_INVALID",
  "COLLABORATOR_REQUIRED",
  "LABOR_TYPE_INVALID",
  "SUBMISSION_STATE_INVALID",
  "EMPLOYMENT_STATUS_INVALID",
  "OFF_REQUIRES_DATE_AND_REASON",
  "GENERAL_NOTE_TOO_LONG",
  "PAYMENT_DETAILS_INVALID",
  "BANK_NOT_ACTIVE",
  "EMPLOYEE_CODE_SEQUENCE_EXHAUSTED",
  "WORKER_PROFILE_SNAPSHOT_INVALID",
  "ASSIGNMENT_KIND_INVALID",
  "LOAN_HOME_ENTRY_INVALID",
  "LOAN_INTERNAL_HRP_ONLY",
  "LOAN_REQUIRES_ACTIVE_STATUS",
  "LOAN_HOME_ENTRY_REQUIRED",
  "LOAN_HOME_ENTRY_NOT_ACTIVE",
  "LOAN_ZERO_KPI_RECRUITER_LOCKED",
  "BORROWED_HOLDER_NAME_REQUIRED",
  "BORROWED_HOLDER_CCCD_INVALID",
]);

const HELPER_400_ALIASES: Readonly<Record<string, WorkerIdentityErrorCode>> = Object.freeze({
  "team membership missing or ambiguous": "RECRUITER_MEMBERSHIP_INVALID",
  "provider membership missing, ambiguous, or mismatched": "RECRUITER_MEMBERSHIP_INVALID",
  "team is not active": "RECRUITER_MEMBERSHIP_INVALID",
  "recruiter is not active": "RECRUITER_NOT_ACTIVE",
  "project is not active": "PROJECT_NOT_ACTIVE",
  "collaborator is not active": "ATTACH_PAYLOAD_INVALID",
  "provider collaborator_id invalid": "ATTACH_PAYLOAD_INVALID",
});

export type WorkerIdentityErrorCode =
  | "NOT_FOUND"
  | "UNAUTHENTICATED"
  | "FORBIDDEN"
  | "ACTOR_NOT_AVAILABLE"
  | "CSRF_REJECTED"
  | "WORKER_IDENTITY_ACCESS_DENIED"
  | "WORKER_IDENTITY_INTAKE_DENIED"
  | "WORKER_PROFILE_ACCESS_DENIED"
  | "WORKER_CCCD_IMMUTABLE_IN_INTAKE"
  | "WORKER_PRIVILEGED_EDIT_DENIED"
  | "WORKER_PROFILE_MULTI_EPISODE_EDIT_DENIED"
  | "PROJECT_SCOPE_DENIED"
  | "CAPABILITY_DENIED"
  | "WORKER_PROFILE_NOT_FOUND"
  | "CONTENT_TYPE_INVALID"
  | "INVALID_JSON"
  | "PAYLOAD_TOO_LARGE"
  | "IDEMPOTENCY_KEY_INVALID"
  | "CLIENT_AUTHORITY_FIELD_FORBIDDEN"
  | "WORKER_PROFILE_FIELD_FORBIDDEN"
  | "WORKER_PROFILE_PAYLOAD_INVALID"
  | "WORKER_PROFILE_ID_REQUIRED"
  | "VERSION_REQUIRED"
  | "WORKER_NATIONAL_ID_INVALID"
  | "WORKER_DISPLAY_NAME_INVALID"
  | "WORKER_DATE_OF_BIRTH_INVALID"
  | "WORKER_GENDER_INVALID"
  | "WORKER_PHONE_INVALID"
  | "WORKER_ADDRESS_INVALID"
  | "WORKER_ISSUED_AT_INVALID"
  | "WORKER_ISSUED_PLACE_INVALID"
  | "WORKER_EDIT_REASON_REQUIRED"
  | "WORKER_SEARCH_PAGE_INVALID"
  | "WORKER_SEARCH_QUERY_INVALID"
  | "ATTACH_PAYLOAD_INVALID"
  | "PROJECT_NOT_ACTIVE"
  | "PROFILE_DATE_INVALID"
  | "RECRUITER_NOT_ACTIVE"
  | "RECRUITER_MEMBERSHIP_INVALID"
  | "PROVIDER_TYPE_INVALID"
  | "COLLABORATOR_REQUIRED"
  | "LABOR_TYPE_INVALID"
  | "SUBMISSION_STATE_INVALID"
  | "EMPLOYMENT_STATUS_INVALID"
  | "OFF_REQUIRES_DATE_AND_REASON"
  | "GENERAL_NOTE_TOO_LONG"
  | "PAYMENT_DETAILS_INVALID"
  | "BANK_NOT_ACTIVE"
  | "EMPLOYEE_CODE_SEQUENCE_EXHAUSTED"
  | "WORKER_PROFILE_SNAPSHOT_INVALID"
  | "ASSIGNMENT_KIND_INVALID"
  | "LOAN_HOME_ENTRY_INVALID"
  | "LOAN_INTERNAL_HRP_ONLY"
  | "LOAN_REQUIRES_ACTIVE_STATUS"
  | "LOAN_HOME_ENTRY_REQUIRED"
  | "LOAN_HOME_ENTRY_NOT_ACTIVE"
  | "LOAN_ZERO_KPI_RECRUITER_LOCKED"
  | "BORROWED_HOLDER_NAME_REQUIRED"
  | "BORROWED_HOLDER_CCCD_INVALID"
  | "LOAN_HOME_ENTRY_AMBIGUOUS"
  | "LOAN_ALREADY_ACTIVE_AT_PROJECT"
  | "VERSION_CONFLICT"
  | "IDEMPOTENCY_CONFLICT"
  | "WORKER_IDENTITY_REVIEW_REQUIRED"
  | "WORKER_IDENTITY_DUPLICATE_CCCD"
  | "WORKER_CCCD_LOCKED_BY_ACCOUNT"
  | "WORKER_DUPLICATE_EPISODE"
  | "WORKER_CLOSED_EPISODE_OVERLAP"
  | "INTAKE_PENDING_CANNOT_OFFBOARD"
  | "WORKER_IDENTITY_SERVICE_UNAVAILABLE";

export type WorkerIdentityStatus =
  | "VERIFIED"
  | "PENDING_VERIFICATION"
  | "LEGACY_UNVERIFIED";

export type WorkerNationalIdKind = "CCCD_12" | "CMND_9";
export type WorkerGender = "MALE" | "FEMALE" | "OTHER";

export type WorkerIdentityAllowedActions = {
  can_intake_edit: boolean;
  can_privileged_edit: boolean;
  can_privileged_edit_cccd: boolean;
  can_attach_project: boolean;
};

export type WorkerAssignmentKind = "STANDARD" | "TEMPORARY_LOAN";

export type WorkerActiveOtherProject = {
  entry_id: string;
  project_id: string;
  project_name: string;
  first_work_date: string;
};

export type WorkerLoanHomeCandidate = {
  entry_id: string;
  project_id: string;
  project_name: string;
  first_work_date: string;
  // Home STANDARD attribution, copied verbatim by 0-KPI loans
  // (LOAN_ZERO_KPI_RECRUITER_LOCKED). Display names only — never phone/CCCD.
  recruiter_id?: string | null;
  recruiter_display_name?: string | null;
  // Projector emits only "hrp" | "vendor" | null; typed as string to match
  // WorkerIdentityEpisodeSummary.provider_type for client-side fallbacks.
  provider_type?: string | null;
  team_id?: string | null;
  collaborator_id?: string | null;
  collaborator_display_name?: string | null;
  vendor_id?: string | null;
  vendor_display_name?: string | null;
};

export type WorkerIdentityEpisodeSummary = {
  entry_id: string;
  employee_code: string;
  project_id: string;
  project_name: string;
  first_work_date: string;
  submission_id: string;
  submission_state: string;
  employment_status: string;
  labor_type: string;
  provider_type: string;
  recruiter_id: string;
  team_id: string | null;
  version: number;
  created_at: string;
  assignment_kind?: WorkerAssignmentKind;
  loan_home_entry_id?: string | null;
  loan_counts_for_recruitment_kpi?: boolean;
  is_borrowed_id?: boolean;
  borrowed_holder_full_name?: string | null;
  borrowed_holder_cccd_masked?: string | null;
};

export type WorkerProfileSummary = {
  worker_id: string;
  worker_code: string;
  identity_status: WorkerIdentityStatus;
  display_name: string;
  date_of_birth: string | null;
  gender: string | null;
  phone: string | null;
  phone_masked?: boolean;
  pii_redacted?: boolean;
  address: string | null;
  national_id_kind: WorkerNationalIdKind | null;
  national_id: string | null;
  national_id_masked: string | null;
  cccd_ref: string | null;
  national_id_issued_at: string | null;
  national_id_issued_place: string | null;
  version: number;
  cccd_locked: boolean;
  created_at: string;
  updated_at: string;
  allowed_actions: WorkerIdentityAllowedActions;
  episode_count: number;
  active_episodes: WorkerIdentityEpisodeSummary[];
  loan_home_candidates?: WorkerLoanHomeCandidate[];
  active_other_projects?: WorkerActiveOtherProject[];
};

export type WorkerLookupReconciliation = {
  reason: "HOLD_OPEN" | "UNMAPPED_LEGACY_ENTRIES";
  hold_id: string | null;
  hold_reason: string | null;
  unmapped_entry_count: number;
};

export type WorkerLookupResult = {
  status: "EXISTING_PROFILE" | "NOT_FOUND" | "NEEDS_RECONCILIATION";
  cccd_ref: string;
  national_id: string | null;
  national_id_masked: string;
  profile: WorkerProfileSummary | null;
  reconciliation: WorkerLookupReconciliation | null;
};

export type WorkerSearchAccountState =
  | "AVAILABLE"
  | "MISSING_CCCD"
  | "EXISTS"
  | "NEEDS_VERIFICATION";

export type WorkerSearchMatchedVia = "CCCD" | "CODE" | "NAME" | "PHONE" | "LIST";

export type WorkerSearchItem = {
  worker_id: string;
  worker_code: string;
  identity_status: WorkerIdentityStatus;
  display_name: string;
  date_of_birth: string | null;
  gender: string | null;
  phone: string | null;
  phone_masked?: boolean;
  pii_redacted?: boolean;
  address: string | null;
  national_id_kind: WorkerNationalIdKind | null;
  national_id_masked: string | null;
  national_id: string | null;
  cccd_ref: string | null;
  version: number;
  cccd_locked: boolean;
  in_my_scope?: boolean;
  worker_account_id?: string | null;
  worker_account_linked?: boolean;
  can_reset_worker_password?: boolean;
  worker_account_state?: WorkerSearchAccountState | null;
  worker_account_origin?: string | null;
  worker_registration_phone?: string | null;
  worker_login_username?: string | null;
  worker_account_has_cccd?: boolean;
  episode_count: number;
  active_episode_count?: number;
  off_episode_count?: number;
  matched_via: WorkerSearchMatchedVia;
  matched_entry_id: string | null;
  created_at: string;
  updated_at: string;
};

export type WorkerSearchResult = {
  items: WorkerSearchItem[];
  total: number;
  page_size: number;
  offset: number;
};

export type WorkerProfileRevision = {
  revision_id: string;
  version: number;
  source_flow: string;
  actor_user_id: string | null;
  actor_display_name: string | null;
  changed_fields: string[];
  before_snapshot: Record<string, unknown> | null;
  after_snapshot: Record<string, unknown>;
  reason_id: string | null;
  reason_note: string | null;
  created_at: string;
};

export type WorkerProfileDetail = Omit<WorkerProfileSummary, "active_episodes"> & {
  requested_worker_id: string;
  merged_from_worker_id: string | null;
  created_by_display_name?: string | null;
  episodes: WorkerIdentityEpisodeSummary[];
  revisions: WorkerProfileRevision[] | null;
};

export type WorkerCreateResult = {
  outcome: "CREATED" | "EXISTING_PROFILE";
  created: boolean;
  replayed: boolean;
  profile: WorkerProfileSummary;
};

export type WorkerIntakeUpdateResult = {
  worker_id: string;
  version: number;
  changed_fields: string[];
  replayed: boolean;
  profile: WorkerProfileSummary;
};

export type WorkerPrivilegedEditResult = {
  worker_id: string;
  version: number;
  changed_fields: string[];
  synced_entry_count: number;
  replayed: boolean;
  profile: WorkerProfileSummary;
};

export type WorkerIntakeConfirmationStatus = "CONFIRMED" | "PENDING";

export type WorkerAttachConflictingEpisode = {
  entry_id: string;
  project_id: string;
  project_name: string;
};

export type WorkerAttachProjectResult = {
  outcome: "CREATED" | "EXISTING_EPISODE";
  created: boolean;
  replayed: boolean;
  worker_id: string;
  worker_code: string;
  entry_id: string | null;
  employee_code: string | null;
  submission_id: string | null;
  submission_state: string;
  project_id: string;
  first_work_date: string;
  visible: boolean;
  intake_confirmation_status?: WorkerIntakeConfirmationStatus | null;
  intake_confirmed_at?: string | null;
  transfer_source_entry_id?: string | null;
  assignment_kind?: WorkerAssignmentKind | null;
  loan_home_entry_id?: string | null;
  counts_for_recruitment_kpi?: boolean | null;
  loan_counts_for_recruitment_kpi?: boolean | null;
  is_borrowed_id?: boolean | null;
  borrowed_holder_full_name?: string | null;
  borrowed_holder_cccd_masked?: string | null;
  conflicting_episode?: WorkerAttachConflictingEpisode | null;
  reconciliation_hold_id?: string | null;
};

export type WorkerLookupRequest = { national_id: string };

export type WorkerSearchRequest = {
  query: string | null;
  national_id: string | null;
  code: string | null;
  page_size: number;
  offset: number;
  only_unattached?: boolean;
};

export type WorkerCreateProfileRequest = {
  national_id: string | null;
  allow_without_national_id?: boolean;
  display_name: string;
  date_of_birth: string | null;
  gender: WorkerGender | null;
  phone: string | null;
  address: string | null;
  national_id_issued_at: string | null;
  national_id_issued_place: string | null;
};

export type WorkerProfilePatchPayload = Partial<{
  national_id: string | null;
  display_name: string;
  date_of_birth: string | null;
  gender: WorkerGender | null;
  phone: string | null;
  address: string | null;
  national_id_issued_at: string | null;
  national_id_issued_place: string | null;
}>;

export type WorkerIntakeUpdateRequest = {
  expected_version: number;
  patch: WorkerProfilePatchPayload;
};

export type WorkerPrivilegedEditRequest = {
  expected_version: number;
  patch: WorkerProfilePatchPayload;
  reason: string;
};

export type WorkerAttachPaymentPayload = {
  state: "omitted" | "unknown" | "intentionally_blank" | "provided";
  account_number?: string | null;
  bank_id?: string | null;
  bank_name?: string | null;
  account_holder_name?: string | null;
};

export type WorkerAttachProjectRequest = {
  project_id: string;
  first_work_date: string;
  recruiter_id: string;
  labor_type: string;
  team_id?: string | null;
  provider_type?: "hrp" | "vendor" | "ctv" | null;
  collaborator_id?: string | null;
  employment_status?: "ON" | "UNCONFIRMED" | "OFF";
  leave_date?: string | null;
  leave_reason_text?: string | null;
  general_note?: string | null;
  payment?: WorkerAttachPaymentPayload | null;
  submission_state?: "SUBMITTED" | "DRAFT";
  assignment_kind?: WorkerAssignmentKind;
  loan_home_entry_id?: string | null;
  loan_counts_for_recruitment_kpi?: boolean;
  is_borrowed_id?: boolean;
  borrowed_holder_full_name?: string | null;
  borrowed_holder_cccd?: string | null;
};

export type ParseResult<T> =
  | { ok: true; value: T }
  | { ok: false; code: WorkerIdentityErrorCode };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPositiveSafeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
}

function isNonNegativeSafeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

/**
 * Normalizes a 12-digit Vietnamese CCCD string, preserving leading zeros strictly as text.
 * Rejects numbers, non-12-digit strings, and the all-zero placeholder `000000000000`.
 */
export function normalizeWorkerCccd12(raw: unknown): string | null {
  if (typeof raw !== "string" || CONTROL_CHAR_PATTERN.test(raw)) return null;
  const cleaned = raw.replace(/[\s.-]+/g, "");
  if (!CCCD_12_PATTERN.test(cleaned) || cleaned === "000000000000") return null;
  return cleaned;
}

export function parseIdempotencyKeyHeader(raw: string | null): string | null {
  if (typeof raw !== "string" || raw.length > 128 || CONTROL_CHAR_PATTERN.test(raw)) return null;
  const trimmed = raw.trim();
  if (trimmed.length < 1 || trimmed.length > 128) return null;
  return trimmed;
}

export function parseWorkerIdParam(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return isUuid(trimmed) ? trimmed : null;
}

export function parseIncludeRevisionsParam(raw: string | null): ParseResult<boolean> {
  if (raw === null || raw === "" || raw === "false" || raw === "0") {
    return { ok: true, value: false };
  }
  if (raw === "true" || raw === "1") {
    return { ok: true, value: true };
  }
  return { ok: false, code: "WORKER_PROFILE_PAYLOAD_INVALID" };
}

function parseIsoDate(raw: unknown, code: WorkerIdentityErrorCode): ParseResult<string | null> {
  if (raw === undefined || raw === null) return { ok: true, value: null };
  if (typeof raw !== "string") return { ok: false, code };
  const trimmed = raw.trim();
  if (trimmed === "") return { ok: true, value: null };
  if (!ISO_DATE_PATTERN.test(trimmed) || !isRealCalendarDate(trimmed)) {
    return { ok: false, code };
  }
  return { ok: true, value: trimmed };
}

function parseOptionalBoundedText(
  raw: unknown,
  maxLen: number,
  code: WorkerIdentityErrorCode,
): ParseResult<string | null> {
  if (raw === undefined || raw === null) return { ok: true, value: null };
  if (typeof raw !== "string") return { ok: false, code };
  const trimmed = raw.trim();
  if (trimmed === "") return { ok: true, value: null };
  if (trimmed.length > maxLen || CONTROL_CHAR_PATTERN.test(trimmed)) {
    return { ok: false, code };
  }
  return { ok: true, value: trimmed };
}

function parseDisplayName(raw: unknown): ParseResult<string> {
  if (typeof raw !== "string") return { ok: false, code: "WORKER_DISPLAY_NAME_INVALID" };
  const normalized = raw.normalize("NFC").trim().replace(/\s+/g, " ");
  if (
    normalized.length < 1 ||
    normalized.length > 256 ||
    CONTROL_CHAR_PATTERN.test(normalized)
  ) {
    return { ok: false, code: "WORKER_DISPLAY_NAME_INVALID" };
  }
  return { ok: true, value: normalized };
}

function parseOptionalGender(raw: unknown): ParseResult<WorkerGender | null> {
  if (raw === undefined || raw === null) return { ok: true, value: null };
  if (typeof raw !== "string") return { ok: false, code: "WORKER_GENDER_INVALID" };
  const trimmed = raw.trim();
  if (trimmed === "") return { ok: true, value: null };
  if (trimmed === "MALE" || trimmed === "FEMALE" || trimmed === "OTHER") {
    return { ok: true, value: trimmed };
  }
  return { ok: false, code: "WORKER_GENDER_INVALID" };
}

function hasForbiddenProfileKeys(record: Record<string, unknown>): boolean {
  return Object.keys(record).some((key) => FORBIDDEN_PROFILE_FIELDS.has(key));
}

export function parseWorkerLookupRequest(body: unknown): ParseResult<WorkerLookupRequest> {
  if (!isRecord(body)) return { ok: false, code: "WORKER_PROFILE_PAYLOAD_INVALID" };
  if (!validateClientBusinessPayload(body).ok) {
    return { ok: false, code: "CLIENT_AUTHORITY_FIELD_FORBIDDEN" };
  }
  const keys = Object.keys(body);
  if (keys.length !== 1 || keys[0] !== "national_id") {
    return { ok: false, code: "WORKER_PROFILE_PAYLOAD_INVALID" };
  }
  const normalized = normalizeWorkerCccd12(body.national_id);
  if (normalized === null) return { ok: false, code: "WORKER_NATIONAL_ID_INVALID" };
  return { ok: true, value: { national_id: normalized } };
}

export function parseWorkerSearchRequest(body: unknown): ParseResult<WorkerSearchRequest> {
  if (!isRecord(body)) return { ok: false, code: "WORKER_SEARCH_QUERY_INVALID" };
  if (!validateClientBusinessPayload(body).ok) {
    return { ok: false, code: "CLIENT_AUTHORITY_FIELD_FORBIDDEN" };
  }
  if (Object.keys(body).some((key) => !SEARCH_ALLOWED_KEYS.has(key))) {
    return { ok: false, code: "WORKER_SEARCH_QUERY_INVALID" };
  }

  let pageSize = WORKER_IDENTITY_DEFAULT_PAGE_SIZE;
  if (body.page_size !== undefined && body.page_size !== null) {
    if (
      typeof body.page_size !== "number" ||
      !Number.isSafeInteger(body.page_size) ||
      body.page_size < 1 ||
      body.page_size > WORKER_IDENTITY_MAX_PAGE_SIZE
    ) {
      return { ok: false, code: "WORKER_SEARCH_PAGE_INVALID" };
    }
    pageSize = body.page_size;
  }

  let offset = 0;
  if (body.offset !== undefined && body.offset !== null) {
    if (
      typeof body.offset !== "number" ||
      !Number.isSafeInteger(body.offset) ||
      body.offset < 0 ||
      body.offset > WORKER_IDENTITY_MAX_OFFSET
    ) {
      return { ok: false, code: "WORKER_SEARCH_PAGE_INVALID" };
    }
    offset = body.offset;
  }

  const query = parseOptionalBoundedText(body.query, 200, "WORKER_SEARCH_QUERY_INVALID");
  if (!query.ok) return query;

  const code = parseOptionalBoundedText(body.code, 64, "WORKER_SEARCH_QUERY_INVALID");
  if (!code.ok) return code;

  let nationalId: string | null = null;
  if (body.national_id !== undefined && body.national_id !== null) {
    if (typeof body.national_id !== "string") {
      return { ok: false, code: "WORKER_NATIONAL_ID_INVALID" };
    }
    const trimmed = body.national_id.trim();
    if (trimmed !== "") {
      if (trimmed.length > 64 || CONTROL_CHAR_PATTERN.test(trimmed)) {
        return { ok: false, code: "WORKER_SEARCH_QUERY_INVALID" };
      }
      const normalized = normalizeWorkerCccd12(trimmed);
      if (normalized === null) {
        return { ok: false, code: "WORKER_NATIONAL_ID_INVALID" };
      }
      nationalId = normalized;
    }
  }

  let onlyUnattached: boolean | undefined;
  if (body.only_unattached !== undefined) {
    if (typeof body.only_unattached !== "boolean") {
      return { ok: false, code: "WORKER_SEARCH_QUERY_INVALID" };
    }
    onlyUnattached = body.only_unattached;
  }

  return {
    ok: true,
    value: {
      query: query.value,
      national_id: nationalId,
      code: code.value,
      page_size: pageSize,
      offset,
      ...(onlyUnattached !== undefined ? { only_unattached: onlyUnattached } : {}),
    },
  };
}

export function parseCreateWorkerProfileRequest(
  body: unknown,
): ParseResult<WorkerCreateProfileRequest> {
  if (!isRecord(body)) return { ok: false, code: "WORKER_PROFILE_PAYLOAD_INVALID" };
  if (!validateClientBusinessPayload(body).ok) {
    return { ok: false, code: "CLIENT_AUTHORITY_FIELD_FORBIDDEN" };
  }
  if (hasForbiddenProfileKeys(body)) {
    return { ok: false, code: "WORKER_PROFILE_FIELD_FORBIDDEN" };
  }
  if (Object.keys(body).some((key) => !PROFILE_WRITABLE_KEYS.has(key))) {
    return { ok: false, code: "WORKER_PROFILE_PAYLOAD_INVALID" };
  }

  let allowWithoutNationalId = false;
  if (Object.hasOwn(body, "allow_without_national_id")) {
    if (typeof body.allow_without_national_id !== "boolean") {
      return { ok: false, code: "WORKER_PROFILE_PAYLOAD_INVALID" };
    }
    allowWithoutNationalId = body.allow_without_national_id;
  }

  let nationalId: string | null = null;
  const rawNationalIdBlank =
    body.national_id === undefined ||
    body.national_id === null ||
    (typeof body.national_id === "string" && body.national_id.trim() === "");
  if (allowWithoutNationalId && rawNationalIdBlank) {
    nationalId = null;
  } else {
    const normalized = normalizeWorkerCccd12(body.national_id);
    if (normalized === null) return { ok: false, code: "WORKER_NATIONAL_ID_INVALID" };
    nationalId = normalized;
  }

  const displayName = parseDisplayName(body.display_name);
  if (!displayName.ok) return displayName;

  const dob = parseIsoDate(body.date_of_birth, "WORKER_DATE_OF_BIRTH_INVALID");
  if (!dob.ok) return dob;

  const gender = parseOptionalGender(body.gender);
  if (!gender.ok) return gender;

  const phone = parseOptionalBoundedText(body.phone, 64, "WORKER_PHONE_INVALID");
  if (!phone.ok) return phone;

  const address = parseOptionalBoundedText(body.address, 1024, "WORKER_ADDRESS_INVALID");
  if (!address.ok) return address;

  const issuedAt = parseIsoDate(body.national_id_issued_at, "WORKER_ISSUED_AT_INVALID");
  if (!issuedAt.ok) return issuedAt;

  const issuedPlace = parseOptionalBoundedText(
    body.national_id_issued_place,
    256,
    "WORKER_ISSUED_PLACE_INVALID",
  );
  if (!issuedPlace.ok) return issuedPlace;

  return {
    ok: true,
    value: {
      national_id: nationalId,
      ...(allowWithoutNationalId ? { allow_without_national_id: true } : {}),
      display_name: displayName.value,
      date_of_birth: dob.value,
      gender: gender.value,
      phone: phone.value,
      address: address.value,
      national_id_issued_at: issuedAt.value,
      national_id_issued_place: issuedPlace.value,
    },
  };
}

function parseProfilePatchObject(
  rawPatch: unknown,
  mode: "intake" | "privileged",
): ParseResult<WorkerProfilePatchPayload> {
  if (!isRecord(rawPatch) || Object.keys(rawPatch).length === 0) {
    return { ok: false, code: "WORKER_PROFILE_PAYLOAD_INVALID" };
  }
  if (!validateClientBusinessPayload(rawPatch).ok) {
    return { ok: false, code: "CLIENT_AUTHORITY_FIELD_FORBIDDEN" };
  }
  if (hasForbiddenProfileKeys(rawPatch)) {
    return { ok: false, code: "WORKER_PROFILE_FIELD_FORBIDDEN" };
  }
  if (Object.keys(rawPatch).some((key) => !PROFILE_WRITABLE_KEYS.has(key) || key === "allow_without_national_id")) {
    return { ok: false, code: "WORKER_PROFILE_PAYLOAD_INVALID" };
  }

  const patch: WorkerProfilePatchPayload = {};

  if (Object.hasOwn(rawPatch, "national_id")) {
    if (mode === "privileged") {
      const cccd = normalizeWorkerCccd12(rawPatch.national_id);
      if (cccd === null) return { ok: false, code: "WORKER_NATIONAL_ID_INVALID" };
      patch.national_id = cccd;
    } else if (rawPatch.national_id === null) {
      // Forward null to SQL so clearing an already-saved CCCD returns 403 WORKER_CCCD_IMMUTABLE_IN_INTAKE.
      patch.national_id = null;
    } else if (typeof rawPatch.national_id === "string") {
      const trimmed = rawPatch.national_id.trim();
      if (trimmed.length > 64 || CONTROL_CHAR_PATTERN.test(trimmed)) {
        return { ok: false, code: "WORKER_NATIONAL_ID_INVALID" };
      }
      patch.national_id = trimmed === "" ? null : trimmed;
    } else {
      return { ok: false, code: "WORKER_NATIONAL_ID_INVALID" };
    }
  }

  if (Object.hasOwn(rawPatch, "display_name")) {
    const parsed = parseDisplayName(rawPatch.display_name);
    if (!parsed.ok) return parsed;
    patch.display_name = parsed.value;
  }
  if (Object.hasOwn(rawPatch, "date_of_birth")) {
    const parsed = parseIsoDate(rawPatch.date_of_birth, "WORKER_DATE_OF_BIRTH_INVALID");
    if (!parsed.ok) return parsed;
    patch.date_of_birth = parsed.value;
  }
  if (Object.hasOwn(rawPatch, "gender")) {
    const parsed = parseOptionalGender(rawPatch.gender);
    if (!parsed.ok) return parsed;
    patch.gender = parsed.value;
  }
  if (Object.hasOwn(rawPatch, "phone")) {
    const parsed = parseOptionalBoundedText(rawPatch.phone, 64, "WORKER_PHONE_INVALID");
    if (!parsed.ok) return parsed;
    if (mode === "privileged" && parsed.value !== null && parsed.value.includes("*")) {
      return { ok: false, code: "WORKER_PHONE_INVALID" };
    }
    patch.phone = parsed.value;
  }
  if (Object.hasOwn(rawPatch, "address")) {
    const parsed = parseOptionalBoundedText(rawPatch.address, 1024, "WORKER_ADDRESS_INVALID");
    if (!parsed.ok) return parsed;
    patch.address = parsed.value;
  }
  if (Object.hasOwn(rawPatch, "national_id_issued_at")) {
    const parsed = parseIsoDate(rawPatch.national_id_issued_at, "WORKER_ISSUED_AT_INVALID");
    if (!parsed.ok) return parsed;
    patch.national_id_issued_at = parsed.value;
  }
  if (Object.hasOwn(rawPatch, "national_id_issued_place")) {
    const parsed = parseOptionalBoundedText(
      rawPatch.national_id_issued_place,
      256,
      "WORKER_ISSUED_PLACE_INVALID",
    );
    if (!parsed.ok) return parsed;
    patch.national_id_issued_place = parsed.value;
  }

  return { ok: true, value: patch };
}

export function parseIntakeUpdateProfileRequest(
  body: unknown,
): ParseResult<WorkerIntakeUpdateRequest> {
  if (!isRecord(body)) return { ok: false, code: "WORKER_PROFILE_PAYLOAD_INVALID" };
  if (!validateClientBusinessPayload(body).ok) {
    return { ok: false, code: "CLIENT_AUTHORITY_FIELD_FORBIDDEN" };
  }
  const keys = Object.keys(body);
  if (keys.length !== 2 || !Object.hasOwn(body, "expected_version") || !Object.hasOwn(body, "patch")) {
    return { ok: false, code: "WORKER_PROFILE_PAYLOAD_INVALID" };
  }
  if (!isPositiveSafeInt(body.expected_version)) {
    return { ok: false, code: "VERSION_REQUIRED" };
  }
  const patch = parseProfilePatchObject(body.patch, "intake");
  if (!patch.ok) return patch;
  return {
    ok: true,
    value: {
      expected_version: body.expected_version,
      patch: patch.value,
    },
  };
}

export function parsePrivilegedEditProfileRequest(
  body: unknown,
): ParseResult<WorkerPrivilegedEditRequest> {
  if (!isRecord(body)) return { ok: false, code: "WORKER_PROFILE_PAYLOAD_INVALID" };
  if (!validateClientBusinessPayload(body).ok) {
    return { ok: false, code: "CLIENT_AUTHORITY_FIELD_FORBIDDEN" };
  }
  const keys = Object.keys(body);
  if (
    keys.length !== 3 ||
    !Object.hasOwn(body, "expected_version") ||
    !Object.hasOwn(body, "patch") ||
    !Object.hasOwn(body, "reason")
  ) {
    return { ok: false, code: "WORKER_PROFILE_PAYLOAD_INVALID" };
  }
  if (!isPositiveSafeInt(body.expected_version)) {
    return { ok: false, code: "VERSION_REQUIRED" };
  }
  if (typeof body.reason !== "string") {
    return { ok: false, code: "WORKER_EDIT_REASON_REQUIRED" };
  }
  const reason = body.reason.trim();
  if (reason.length < 1 || reason.length > 4000) {
    return { ok: false, code: "WORKER_EDIT_REASON_REQUIRED" };
  }
  const patch = parseProfilePatchObject(body.patch, "privileged");
  if (!patch.ok) return patch;
  return {
    ok: true,
    value: {
      expected_version: body.expected_version,
      patch: patch.value,
      reason,
    },
  };
}

function parseAttachPayment(raw: unknown): ParseResult<WorkerAttachPaymentPayload | null> {
  if (raw === undefined || raw === null) return { ok: true, value: null };
  if (!isRecord(raw) || Object.keys(raw).some((key) => !PAYMENT_ALLOWED_KEYS.has(key))) {
    return { ok: false, code: "PAYMENT_DETAILS_INVALID" };
  }
  const state = raw.state;
  if (
    state !== "omitted" &&
    state !== "unknown" &&
    state !== "intentionally_blank" &&
    state !== "provided"
  ) {
    return { ok: false, code: "PAYMENT_DETAILS_INVALID" };
  }

  const accountNumber = parseOptionalBoundedText(raw.account_number, 64, "PAYMENT_DETAILS_INVALID");
  if (!accountNumber.ok) return accountNumber;
  const bankName = parseOptionalBoundedText(raw.bank_name, 256, "PAYMENT_DETAILS_INVALID");
  if (!bankName.ok) return bankName;
  const holderName = parseOptionalBoundedText(raw.account_holder_name, 256, "PAYMENT_DETAILS_INVALID");
  if (!holderName.ok) return holderName;

  let bankId: string | null = null;
  if (raw.bank_id !== undefined && raw.bank_id !== null) {
    if (typeof raw.bank_id !== "string") return { ok: false, code: "PAYMENT_DETAILS_INVALID" };
    const trimmed = raw.bank_id.trim();
    if (trimmed !== "") {
      if (!CATALOG_ID_PATTERN.test(trimmed)) return { ok: false, code: "PAYMENT_DETAILS_INVALID" };
      bankId = trimmed;
    }
  }

  if (state !== "provided") {
    if (accountNumber.value || bankId || bankName.value || holderName.value) {
      return { ok: false, code: "PAYMENT_DETAILS_INVALID" };
    }
    return { ok: true, value: { state } };
  }

  if (!accountNumber.value && !bankName.value && !holderName.value && bankId) {
    return { ok: false, code: "PAYMENT_DETAILS_INVALID" };
  }

  return {
    ok: true,
    value: {
      state: "provided",
      account_number: accountNumber.value,
      bank_id: bankId,
      bank_name: bankName.value,
      account_holder_name: holderName.value,
    },
  };
}

export function parseAttachProjectRequest(
  body: unknown,
): ParseResult<WorkerAttachProjectRequest> {
  if (!isRecord(body)) return { ok: false, code: "ATTACH_PAYLOAD_INVALID" };

  // Attach project allows top-level provider_type ("hrp"|"vendor"|"ctv") and optional team_id
  // (server re-verifies against recruiter_id); strip only those two top-level keys before the
  // recursive authority check so nested authority fields are still rejected.
  const authorityProbe: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(body)) {
    if (key !== "team_id" && key !== "provider_type") {
      authorityProbe[key] = value;
    }
  }
  if (!validateClientBusinessPayload(authorityProbe).ok) {
    return { ok: false, code: "CLIENT_AUTHORITY_FIELD_FORBIDDEN" };
  }
  if (Object.keys(body).some((key) => !ATTACH_ALLOWED_KEYS.has(key))) {
    return { ok: false, code: "ATTACH_PAYLOAD_INVALID" };
  }

  if (typeof body.project_id !== "string" || !CATALOG_ID_PATTERN.test(body.project_id.trim())) {
    return { ok: false, code: "PROJECT_NOT_ACTIVE" };
  }
  const projectId = body.project_id.trim();

  const firstWorkDate = parseIsoDate(body.first_work_date, "PROFILE_DATE_INVALID");
  if (!firstWorkDate.ok || firstWorkDate.value === null) {
    return { ok: false, code: "PROFILE_DATE_INVALID" };
  }

  if (typeof body.recruiter_id !== "string" || !isUuid(body.recruiter_id.trim())) {
    return { ok: false, code: "RECRUITER_NOT_ACTIVE" };
  }
  const recruiterId = body.recruiter_id.trim();

  if (typeof body.labor_type !== "string" || !isCanonicalLaborTypeKey(body.labor_type.trim())) {
    return { ok: false, code: "LABOR_TYPE_INVALID" };
  }
  const laborType = body.labor_type.trim();

  let teamId: string | null | undefined;
  if (Object.hasOwn(body, "team_id")) {
    if (body.team_id === null) {
      teamId = null;
    } else if (typeof body.team_id === "string" && isUuid(body.team_id.trim())) {
      teamId = body.team_id.trim();
    } else {
      return { ok: false, code: "RECRUITER_MEMBERSHIP_INVALID" };
    }
  }

  let providerType: "hrp" | "vendor" | "ctv" | null | undefined;
  if (Object.hasOwn(body, "provider_type")) {
    if (body.provider_type === null) {
      providerType = null;
    } else if (typeof body.provider_type === "string") {
      const normalized = body.provider_type.trim().toLowerCase();
      if (normalized === "hrp" || normalized === "vendor" || normalized === "ctv") {
        providerType = normalized;
      } else {
        return { ok: false, code: "PROVIDER_TYPE_INVALID" };
      }
    } else {
      return { ok: false, code: "PROVIDER_TYPE_INVALID" };
    }
  }

  let collaboratorId: string | null | undefined;
  if (Object.hasOwn(body, "collaborator_id")) {
    if (body.collaborator_id === null) {
      collaboratorId = null;
    } else if (typeof body.collaborator_id === "string") {
      const trimmed = body.collaborator_id.trim();
      if (trimmed === "") {
        collaboratorId = null;
      } else if (CATALOG_ID_PATTERN.test(trimmed)) {
        collaboratorId = trimmed;
      } else {
        return { ok: false, code: "ATTACH_PAYLOAD_INVALID" };
      }
    } else {
      return { ok: false, code: "ATTACH_PAYLOAD_INVALID" };
    }
  }
  if (providerType === "ctv" && !collaboratorId) {
    return { ok: false, code: "COLLABORATOR_REQUIRED" };
  }

  let submissionState: "SUBMITTED" | "DRAFT" = "SUBMITTED";
  if (body.submission_state !== undefined && body.submission_state !== null) {
    if (typeof body.submission_state !== "string") {
      return { ok: false, code: "SUBMISSION_STATE_INVALID" };
    }
    const normalized = body.submission_state.trim().toUpperCase();
    if (normalized !== "SUBMITTED" && normalized !== "DRAFT") {
      return { ok: false, code: "SUBMISSION_STATE_INVALID" };
    }
    submissionState = normalized;
  }

  let employmentStatus: "ON" | "UNCONFIRMED" | "OFF" = "ON";
  if (body.employment_status !== undefined && body.employment_status !== null) {
    if (typeof body.employment_status !== "string") {
      return { ok: false, code: "EMPLOYMENT_STATUS_INVALID" };
    }
    const normalized = body.employment_status.trim().toUpperCase();
    if (normalized !== "ON" && normalized !== "UNCONFIRMED" && normalized !== "OFF") {
      return { ok: false, code: "EMPLOYMENT_STATUS_INVALID" };
    }
    employmentStatus = normalized;
  }

  let leaveDate: string | null = null;
  let leaveReasonText: string | null = null;
  if (employmentStatus === "OFF") {
    const parsedLeave = parseIsoDate(body.leave_date, "OFF_REQUIRES_DATE_AND_REASON");
    if (!parsedLeave.ok || parsedLeave.value === null || parsedLeave.value < firstWorkDate.value) {
      return { ok: false, code: "OFF_REQUIRES_DATE_AND_REASON" };
    }
    if (typeof body.leave_reason_text !== "string") {
      return { ok: false, code: "OFF_REQUIRES_DATE_AND_REASON" };
    }
    const trimmedReason = body.leave_reason_text.trim();
    if (trimmedReason.length < 1 || trimmedReason.length > 4000) {
      return { ok: false, code: "OFF_REQUIRES_DATE_AND_REASON" };
    }
    leaveDate = parsedLeave.value;
    leaveReasonText = trimmedReason;
  } else if (
    (body.leave_date !== undefined && body.leave_date !== null) ||
    (body.leave_reason_text !== undefined && body.leave_reason_text !== null)
  ) {
    return { ok: false, code: "ATTACH_PAYLOAD_INVALID" };
  }

  let generalNote: string | null | undefined;
  if (Object.hasOwn(body, "general_note")) {
    if (body.general_note === null) {
      generalNote = null;
    } else if (typeof body.general_note === "string") {
      const trimmed = body.general_note.trim();
      if (trimmed.length > 4000) return { ok: false, code: "GENERAL_NOTE_TOO_LONG" };
      generalNote = trimmed === "" ? null : trimmed;
    } else {
      return { ok: false, code: "GENERAL_NOTE_TOO_LONG" };
    }
  }

  const payment = parseAttachPayment(body.payment);
  if (!payment.ok) return payment;

  let assignmentKind: WorkerAssignmentKind | undefined;
  if (body.assignment_kind !== undefined && body.assignment_kind !== null) {
    if (typeof body.assignment_kind !== "string") {
      return { ok: false, code: "ASSIGNMENT_KIND_INVALID" };
    }
    const normalized = body.assignment_kind.trim().toUpperCase();
    if (normalized !== "STANDARD" && normalized !== "TEMPORARY_LOAN") {
      return { ok: false, code: "ASSIGNMENT_KIND_INVALID" };
    }
    assignmentKind = normalized;
  }

  let loanHomeEntryId: string | null | undefined;
  if (Object.hasOwn(body, "loan_home_entry_id")) {
    if (body.loan_home_entry_id === null || body.loan_home_entry_id === "") {
      loanHomeEntryId = null;
    } else if (typeof body.loan_home_entry_id === "string" && isUuid(body.loan_home_entry_id.trim())) {
      loanHomeEntryId = body.loan_home_entry_id.trim();
    } else {
      return { ok: false, code: "LOAN_HOME_ENTRY_INVALID" };
    }
  }

  let loanCountsForRecruitmentKpi: boolean | undefined;
  if (body.loan_counts_for_recruitment_kpi !== undefined && body.loan_counts_for_recruitment_kpi !== null) {
    if (typeof body.loan_counts_for_recruitment_kpi !== "boolean") {
      return { ok: false, code: "ATTACH_PAYLOAD_INVALID" };
    }
    loanCountsForRecruitmentKpi = body.loan_counts_for_recruitment_kpi;
  }

  const effectiveAssignmentKind: WorkerAssignmentKind = assignmentKind ?? "STANDARD";
  if (effectiveAssignmentKind !== "TEMPORARY_LOAN" && loanCountsForRecruitmentKpi === false) {
    return { ok: false, code: "ATTACH_PAYLOAD_INVALID" };
  }
  if (effectiveAssignmentKind === "STANDARD" && loanHomeEntryId) {
    return { ok: false, code: "ATTACH_PAYLOAD_INVALID" };
  }
  if (effectiveAssignmentKind === "TEMPORARY_LOAN") {
    // +1-KPI loans stay HRP-only. 0-KPI loans may copy a vendor/CTV home
    // attribution; the DB enforces LOAN_ZERO_KPI_RECRUITER_LOCKED.
    if (
      loanCountsForRecruitmentKpi !== false &&
      (providerType === "vendor" || providerType === "ctv" || collaboratorId)
    ) {
      return { ok: false, code: "LOAN_INTERNAL_HRP_ONLY" };
    }
    if (employmentStatus !== "ON") {
      return { ok: false, code: "LOAN_REQUIRES_ACTIVE_STATUS" };
    }
  }

  let isBorrowedId: boolean | undefined;
  let borrowedHolderFullName: string | null | undefined;
  let borrowedHolderCccd: string | null | undefined;
  if (body.is_borrowed_id !== undefined && body.is_borrowed_id !== null) {
    if (typeof body.is_borrowed_id !== "boolean") {
      return { ok: false, code: "ATTACH_PAYLOAD_INVALID" };
    }
    isBorrowedId = body.is_borrowed_id;
  }
  if (isBorrowedId === true) {
    if (typeof body.borrowed_holder_full_name !== "string") {
      return { ok: false, code: "BORROWED_HOLDER_NAME_REQUIRED" };
    }
    const normalizedName = body.borrowed_holder_full_name.normalize("NFC").trim().replace(/\s+/g, " ");
    if (
      normalizedName.length < 1 ||
      normalizedName.length > 256 ||
      CONTROL_CHAR_PATTERN.test(normalizedName)
    ) {
      return { ok: false, code: "BORROWED_HOLDER_NAME_REQUIRED" };
    }
    const normalizedBorrowedCccd = normalizeWorkerCccd12(body.borrowed_holder_cccd);
    if (normalizedBorrowedCccd === null) {
      return { ok: false, code: "BORROWED_HOLDER_CCCD_INVALID" };
    }
    borrowedHolderFullName = normalizedName;
    borrowedHolderCccd = normalizedBorrowedCccd;
  } else {
    const rawBorrowedName = body.borrowed_holder_full_name;
    const rawBorrowedCccd = body.borrowed_holder_cccd;
    if (
      (rawBorrowedName !== undefined &&
        rawBorrowedName !== null &&
        !(typeof rawBorrowedName === "string" && rawBorrowedName.trim() === "")) ||
      (rawBorrowedCccd !== undefined &&
        rawBorrowedCccd !== null &&
        !(typeof rawBorrowedCccd === "string" && rawBorrowedCccd.trim() === ""))
    ) {
      return { ok: false, code: "ATTACH_PAYLOAD_INVALID" };
    }
    if (isBorrowedId === false) {
      borrowedHolderFullName = null;
      borrowedHolderCccd = null;
    }
  }

  return {
    ok: true,
    value: {
      project_id: projectId,
      first_work_date: firstWorkDate.value,
      recruiter_id: recruiterId,
      labor_type: laborType,
      ...(teamId !== undefined ? { team_id: teamId } : {}),
      ...(providerType !== undefined ? { provider_type: providerType } : {}),
      ...(collaboratorId !== undefined ? { collaborator_id: collaboratorId } : {}),
      employment_status: employmentStatus,
      ...(employmentStatus === "OFF"
        ? { leave_date: leaveDate, leave_reason_text: leaveReasonText }
        : {}),
      ...(generalNote !== undefined ? { general_note: generalNote } : {}),
      ...(body.payment !== undefined ? { payment: payment.value } : {}),
      submission_state: submissionState,
      ...(assignmentKind !== undefined ? { assignment_kind: assignmentKind } : {}),
      ...(loanHomeEntryId !== undefined ? { loan_home_entry_id: loanHomeEntryId } : {}),
      ...(loanCountsForRecruitmentKpi !== undefined
        ? { loan_counts_for_recruitment_kpi: loanCountsForRecruitmentKpi }
        : {}),
      ...(isBorrowedId !== undefined ? { is_borrowed_id: isBorrowedId } : {}),
      ...(borrowedHolderFullName !== undefined
        ? { borrowed_holder_full_name: borrowedHolderFullName }
        : {}),
      ...(borrowedHolderCccd !== undefined
        ? { borrowed_holder_cccd: borrowedHolderCccd }
        : {}),
    },
  };
}

export function workerIdentityHttpStatusForError(code: WorkerIdentityErrorCode): number {
  if (code === "UNAUTHENTICATED") return 401;
  if (code === "NOT_FOUND" || code === "WORKER_PROFILE_NOT_FOUND") return 404;
  if (SAFE_403_TOKENS.has(code)) return 403;
  if (SAFE_400_TOKENS.has(code)) return 400;
  if (
    code === "VERSION_CONFLICT" ||
    code === "IDEMPOTENCY_CONFLICT" ||
    code === "WORKER_IDENTITY_REVIEW_REQUIRED" ||
    code === "WORKER_IDENTITY_DUPLICATE_CCCD" ||
    code === "WORKER_CCCD_LOCKED_BY_ACCOUNT" ||
    code === "WORKER_DUPLICATE_EPISODE" ||
    code === "WORKER_CLOSED_EPISODE_OVERLAP" ||
    code === "LOAN_HOME_ENTRY_AMBIGUOUS" ||
    code === "LOAN_ALREADY_ACTIVE_AT_PROJECT" ||
    code === "INTAKE_PENDING_CANNOT_OFFBOARD"
  ) {
    return 409;
  }
  return 503;
}

export function classifyWorkerIdentityRpcError(error: {
  code?: string;
  message?: string;
}): { status: number; code: WorkerIdentityErrorCode } {
  const sqlstate = typeof error.code === "string" ? error.code : "";
  const message = typeof error.message === "string" ? error.message.trim() : "";

  if (sqlstate === "42501") {
    const code = SAFE_403_TOKENS.has(message as WorkerIdentityErrorCode)
      ? (message as WorkerIdentityErrorCode)
      : "FORBIDDEN";
    return { status: 403, code };
  }
  if (sqlstate === "P0002") {
    return { status: 404, code: "WORKER_PROFILE_NOT_FOUND" };
  }
  if (sqlstate === "PT409" || sqlstate === "40001") {
    if (
      message === "WORKER_IDENTITY_REVIEW_REQUIRED" ||
      message === "WORKER_CCCD_LOCKED_BY_ACCOUNT" ||
      message === "WORKER_IDENTITY_DUPLICATE_CCCD" ||
      message === "WORKER_DUPLICATE_EPISODE" ||
      message === "WORKER_CLOSED_EPISODE_OVERLAP" ||
      message === "LOAN_HOME_ENTRY_AMBIGUOUS" ||
      message === "LOAN_ALREADY_ACTIVE_AT_PROJECT" ||
      message === "INTAKE_PENDING_CANNOT_OFFBOARD"
    ) {
      return { status: 409, code: message };
    }
    return { status: 409, code: "VERSION_CONFLICT" };
  }
  if (sqlstate === "23P01") {
    if (
      message === "worker_closed_episode_overlap" ||
      message === "WORKER_CLOSED_EPISODE_OVERLAP"
    ) {
      return { status: 409, code: "WORKER_CLOSED_EPISODE_OVERLAP" };
    }
    return { status: 409, code: "VERSION_CONFLICT" };
  }
  if (sqlstate === "23505") {
    if (
      message === "WORKER_IDENTITY_DUPLICATE_CCCD" ||
      message.includes("worker_profiles_active_cccd12_uidx")
    ) {
      return { status: 409, code: "WORKER_IDENTITY_DUPLICATE_CCCD" };
    }
    return { status: 409, code: "IDEMPOTENCY_CONFLICT" };
  }
  if (sqlstate === "22023" || sqlstate === "23514" || sqlstate === "22008") {
    if (message === "idempotency key reused with different input") {
      return { status: 409, code: "IDEMPOTENCY_CONFLICT" };
    }
    const alias = HELPER_400_ALIASES[message];
    if (alias !== undefined) {
      return { status: 400, code: alias };
    }
    const code = SAFE_400_TOKENS.has(message as WorkerIdentityErrorCode)
      ? (message as WorkerIdentityErrorCode)
      : "WORKER_PROFILE_PAYLOAD_INVALID";
    return { status: 400, code };
  }
  return { status: 503, code: "WORKER_IDENTITY_SERVICE_UNAVAILABLE" };
}

/* ---------- Strict RPC Response Projectors ---------- */

function projectAllowedActions(value: unknown): WorkerIdentityAllowedActions | null {
  if (!isRecord(value)) return null;
  if (
    typeof value.can_intake_edit !== "boolean" ||
    typeof value.can_privileged_edit !== "boolean" ||
    typeof value.can_privileged_edit_cccd !== "boolean" ||
    typeof value.can_attach_project !== "boolean"
  ) {
    return null;
  }
  return {
    can_intake_edit: value.can_intake_edit,
    can_privileged_edit: value.can_privileged_edit,
    can_privileged_edit_cccd: value.can_privileged_edit_cccd,
    can_attach_project: value.can_attach_project,
  };
}

function projectEpisodeSummary(value: unknown): WorkerIdentityEpisodeSummary | null {
  if (!isRecord(value)) return null;
  if (
    !isUuid(value.entry_id) ||
    typeof value.employee_code !== "string" ||
    typeof value.project_id !== "string" ||
    typeof value.project_name !== "string" ||
    typeof value.first_work_date !== "string" ||
    !isUuid(value.submission_id) ||
    typeof value.submission_state !== "string" ||
    typeof value.employment_status !== "string" ||
    typeof value.labor_type !== "string" ||
    typeof value.provider_type !== "string" ||
    !isUuid(value.recruiter_id) ||
    (value.team_id !== null && !isUuid(value.team_id)) ||
    !isPositiveSafeInt(value.version) ||
    typeof value.created_at !== "string"
  ) {
    return null;
  }
  let assignmentKind: WorkerAssignmentKind | undefined;
  if (Object.hasOwn(value, "assignment_kind")) {
    if (value.assignment_kind !== "STANDARD" && value.assignment_kind !== "TEMPORARY_LOAN") {
      return null;
    }
    assignmentKind = value.assignment_kind;
  }
  let loanHomeEntryId: string | null | undefined;
  if (Object.hasOwn(value, "loan_home_entry_id")) {
    if (value.loan_home_entry_id !== null && !isUuid(value.loan_home_entry_id)) {
      return null;
    }
    loanHomeEntryId = value.loan_home_entry_id;
  }
  let isBorrowedId: boolean | undefined;
  if (Object.hasOwn(value, "is_borrowed_id")) {
    if (typeof value.is_borrowed_id !== "boolean") return null;
    isBorrowedId = value.is_borrowed_id;
  }
  let borrowedHolderFullName: string | null | undefined;
  if (Object.hasOwn(value, "borrowed_holder_full_name")) {
    if (!isNullableString(value.borrowed_holder_full_name)) return null;
    borrowedHolderFullName = value.borrowed_holder_full_name;
  }
  let borrowedHolderCccdMasked: string | null | undefined;
  if (Object.hasOwn(value, "borrowed_holder_cccd_masked")) {
    if (!isNullableString(value.borrowed_holder_cccd_masked)) return null;
    borrowedHolderCccdMasked = value.borrowed_holder_cccd_masked;
  }
  return {
    entry_id: value.entry_id,
    employee_code: value.employee_code,
    project_id: value.project_id,
    project_name: value.project_name,
    first_work_date: value.first_work_date,
    submission_id: value.submission_id,
    submission_state: value.submission_state,
    employment_status: value.employment_status,
    labor_type: value.labor_type,
    provider_type: value.provider_type,
    recruiter_id: value.recruiter_id,
    team_id: value.team_id,
    version: value.version,
    created_at: value.created_at,
    ...(assignmentKind !== undefined ? { assignment_kind: assignmentKind } : {}),
    ...(loanHomeEntryId !== undefined ? { loan_home_entry_id: loanHomeEntryId } : {}),
    ...(isBorrowedId !== undefined ? { is_borrowed_id: isBorrowedId } : {}),
    ...(borrowedHolderFullName !== undefined
      ? { borrowed_holder_full_name: borrowedHolderFullName }
      : {}),
    ...(borrowedHolderCccdMasked !== undefined
      ? { borrowed_holder_cccd_masked: borrowedHolderCccdMasked }
      : {}),
  };
}

function projectIdentityStatus(value: unknown): WorkerIdentityStatus | null {
  if (
    value === "VERIFIED" ||
    value === "PENDING_VERIFICATION" ||
    value === "LEGACY_UNVERIFIED"
  ) {
    return value;
  }
  return null;
}

function projectNationalIdKind(value: unknown): WorkerNationalIdKind | null | undefined {
  if (value === null) return null;
  if (value === "CCCD_12" || value === "CMND_9") return value;
  return undefined;
}

function projectProfileBase(value: Record<string, unknown>) {
  const identityStatus = projectIdentityStatus(value.identity_status);
  const nationalIdKind = projectNationalIdKind(value.national_id_kind);
  const allowedActions = projectAllowedActions(value.allowed_actions);
  if (
    !isUuid(value.worker_id) ||
    typeof value.worker_code !== "string" ||
    !WORKER_CODE_PATTERN.test(value.worker_code) ||
    identityStatus === null ||
    typeof value.display_name !== "string" ||
    !isNullableString(value.date_of_birth) ||
    !isNullableString(value.gender) ||
    !isNullableString(value.phone) ||
    (value.phone_masked !== undefined && typeof value.phone_masked !== "boolean") ||
    (value.pii_redacted !== undefined && typeof value.pii_redacted !== "boolean") ||
    !isNullableString(value.address) ||
    nationalIdKind === undefined ||
    !isNullableString(value.national_id) ||
    !isNullableString(value.national_id_masked) ||
    !isNullableString(value.cccd_ref) ||
    !isNullableString(value.national_id_issued_at) ||
    !isNullableString(value.national_id_issued_place) ||
    !isPositiveSafeInt(value.version) ||
    typeof value.cccd_locked !== "boolean" ||
    typeof value.created_at !== "string" ||
    typeof value.updated_at !== "string" ||
    allowedActions === null ||
    !isNonNegativeSafeInt(value.episode_count)
  ) {
    return null;
  }
  return {
    worker_id: value.worker_id,
    worker_code: value.worker_code,
    identity_status: identityStatus,
    display_name: value.display_name,
    date_of_birth: value.date_of_birth,
    gender: value.gender,
    phone: value.phone,
    ...(typeof value.phone_masked === "boolean"
      ? { phone_masked: value.phone_masked }
      : {}),
    ...(typeof value.pii_redacted === "boolean"
      ? { pii_redacted: value.pii_redacted }
      : {}),
    address: value.address,
    national_id_kind: nationalIdKind,
    national_id: value.national_id,
    national_id_masked: value.national_id_masked,
    cccd_ref: value.cccd_ref,
    national_id_issued_at: value.national_id_issued_at,
    national_id_issued_place: value.national_id_issued_place,
    version: value.version,
    cccd_locked: value.cccd_locked,
    created_at: value.created_at,
    updated_at: value.updated_at,
    allowed_actions: allowedActions,
    episode_count: value.episode_count,
  };
}

function optionalNonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function projectLoanHomeCandidates(value: unknown): WorkerLoanHomeCandidate[] | null | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) return null;
  const out: WorkerLoanHomeCandidate[] = [];
  for (const item of value) {
    if (
      !isRecord(item) ||
      !isUuid(item.entry_id) ||
      typeof item.project_id !== "string" ||
      item.project_id.length === 0 ||
      typeof item.project_name !== "string" ||
      typeof item.first_work_date !== "string"
    ) {
      return null;
    }
    out.push({
      entry_id: item.entry_id,
      project_id: item.project_id,
      project_name: item.project_name,
      first_work_date: item.first_work_date,
      recruiter_id: optionalNonEmptyString(item.recruiter_id),
      recruiter_display_name: optionalNonEmptyString(item.recruiter_display_name),
      provider_type:
        item.provider_type === "hrp" || item.provider_type === "vendor" ? item.provider_type : null,
      team_id: optionalNonEmptyString(item.team_id),
      collaborator_id: optionalNonEmptyString(item.collaborator_id),
      collaborator_display_name: optionalNonEmptyString(item.collaborator_display_name),
      vendor_id: optionalNonEmptyString(item.vendor_id),
      vendor_display_name: optionalNonEmptyString(item.vendor_display_name),
    });
  }
  return out;
}

function projectActiveOtherProjects(
  value: unknown,
): WorkerActiveOtherProject[] | null | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) return null;
  const out: WorkerActiveOtherProject[] = [];
  for (const item of value) {
    if (
      !isRecord(item) ||
      !isUuid(item.entry_id) ||
      typeof item.project_id !== "string" ||
      item.project_id.length === 0 ||
      typeof item.project_name !== "string" ||
      typeof item.first_work_date !== "string"
    ) {
      return null;
    }
    out.push({
      entry_id: item.entry_id,
      project_id: item.project_id,
      project_name: item.project_name,
      first_work_date: item.first_work_date,
    });
  }
  return out;
}

export function projectWorkerProfileSummary(value: unknown): WorkerProfileSummary | null {
  if (!isRecord(value) || !Array.isArray(value.active_episodes)) return null;
  const base = projectProfileBase(value);
  if (!base) return null;
  const activeEpisodes: WorkerIdentityEpisodeSummary[] = [];
  for (const rawEp of value.active_episodes) {
    const ep = projectEpisodeSummary(rawEp);
    if (!ep) return null;
    activeEpisodes.push(ep);
  }
  const loanHomeCandidates = projectLoanHomeCandidates(value.loan_home_candidates);
  if (loanHomeCandidates === null) return null;
  const activeOtherProjects = projectActiveOtherProjects(value.active_other_projects);
  if (activeOtherProjects === null) return null;
  return {
    ...base,
    active_episodes: activeEpisodes,
    ...(loanHomeCandidates !== undefined ? { loan_home_candidates: loanHomeCandidates } : {}),
    ...(activeOtherProjects !== undefined ? { active_other_projects: activeOtherProjects } : {}),
  };
}

export function projectWorkerLookupResult(value: unknown): WorkerLookupResult | null {
  if (!isRecord(value)) return null;
  if (
    value.status !== "EXISTING_PROFILE" &&
    value.status !== "NOT_FOUND" &&
    value.status !== "NEEDS_RECONCILIATION"
  ) {
    return null;
  }
  if (
    typeof value.cccd_ref !== "string" ||
    !isNullableString(value.national_id) ||
    typeof value.national_id_masked !== "string"
  ) {
    return null;
  }
  let profile: WorkerProfileSummary | null = null;
  if (value.profile !== null) {
    profile = projectWorkerProfileSummary(value.profile);
    if (!profile) return null;
  }
  let reconciliation: WorkerLookupReconciliation | null = null;
  if (value.reconciliation !== null) {
    const rec = value.reconciliation;
    if (
      !isRecord(rec) ||
      (rec.reason !== "HOLD_OPEN" && rec.reason !== "UNMAPPED_LEGACY_ENTRIES") ||
      (rec.hold_id !== null && !isUuid(rec.hold_id)) ||
      !isNullableString(rec.hold_reason) ||
      !isNonNegativeSafeInt(rec.unmapped_entry_count)
    ) {
      return null;
    }
    reconciliation = {
      reason: rec.reason,
      hold_id: rec.hold_id,
      hold_reason: rec.hold_reason,
      unmapped_entry_count: rec.unmapped_entry_count,
    };
  }
  return {
    status: value.status,
    cccd_ref: value.cccd_ref,
    national_id: value.national_id,
    national_id_masked: value.national_id_masked,
    profile,
    reconciliation,
  };
}

function projectSearchAccountState(
  value: unknown,
): WorkerSearchAccountState | null | undefined {
  if (value === null) return null;
  if (
    value === "AVAILABLE" ||
    value === "MISSING_CCCD" ||
    value === "EXISTS" ||
    value === "NEEDS_VERIFICATION"
  ) {
    return value;
  }
  return undefined;
}

export function projectWorkerSearchResult(value: unknown): WorkerSearchResult | null {
  if (
    !isRecord(value) ||
    !Array.isArray(value.items) ||
    !isNonNegativeSafeInt(value.total) ||
    !isPositiveSafeInt(value.page_size) ||
    !isNonNegativeSafeInt(value.offset)
  ) {
    return null;
  }
  const items: WorkerSearchItem[] = [];
  for (const raw of value.items) {
    if (!isRecord(raw)) return null;
    const identityStatus = projectIdentityStatus(raw.identity_status);
    const nationalIdKind = projectNationalIdKind(raw.national_id_kind);
    const searchAccountState =
      raw.worker_account_state !== undefined
        ? projectSearchAccountState(raw.worker_account_state)
        : undefined;
    if (
      !isUuid(raw.worker_id) ||
      typeof raw.worker_code !== "string" ||
      !WORKER_CODE_PATTERN.test(raw.worker_code) ||
      identityStatus === null ||
      typeof raw.display_name !== "string" ||
      !isNullableString(raw.date_of_birth) ||
      !isNullableString(raw.gender) ||
      !isNullableString(raw.phone) ||
      (raw.phone_masked !== undefined && typeof raw.phone_masked !== "boolean") ||
      !isNullableString(raw.address) ||
      nationalIdKind === undefined ||
      !isNullableString(raw.national_id_masked) ||
      !isNullableString(raw.national_id) ||
      !isNullableString(raw.cccd_ref) ||
      !isPositiveSafeInt(raw.version) ||
      typeof raw.cccd_locked !== "boolean" ||
      (raw.in_my_scope !== undefined && typeof raw.in_my_scope !== "boolean") ||
      (raw.worker_account_id !== undefined &&
        raw.worker_account_id !== null &&
        !isUuid(raw.worker_account_id)) ||
      (raw.worker_account_linked !== undefined &&
        typeof raw.worker_account_linked !== "boolean") ||
      (raw.can_reset_worker_password !== undefined &&
        typeof raw.can_reset_worker_password !== "boolean") ||
      (raw.worker_account_state !== undefined && searchAccountState === undefined) ||
      (raw.worker_account_origin !== undefined && !isNullableString(raw.worker_account_origin)) ||
      (raw.worker_registration_phone !== undefined &&
        !isNullableString(raw.worker_registration_phone)) ||
      (raw.worker_login_username !== undefined && !isNullableString(raw.worker_login_username)) ||
      (raw.worker_account_has_cccd !== undefined &&
        typeof raw.worker_account_has_cccd !== "boolean") ||
      !isNonNegativeSafeInt(raw.episode_count) ||
      (raw.active_episode_count !== undefined && !isNonNegativeSafeInt(raw.active_episode_count)) ||
      (raw.off_episode_count !== undefined && !isNonNegativeSafeInt(raw.off_episode_count)) ||
      (raw.matched_via !== "CCCD" &&
        raw.matched_via !== "CODE" &&
        raw.matched_via !== "NAME" &&
        raw.matched_via !== "PHONE" &&
        raw.matched_via !== "LIST") ||
      (raw.matched_entry_id !== null && !isUuid(raw.matched_entry_id)) ||
      typeof raw.created_at !== "string" ||
      typeof raw.updated_at !== "string"
    ) {
      return null;
    }
    items.push({
      worker_id: raw.worker_id,
      worker_code: raw.worker_code,
      identity_status: identityStatus,
      display_name: raw.display_name,
      date_of_birth: raw.date_of_birth,
      gender: raw.gender,
      phone: raw.phone,
      ...(raw.phone_masked !== undefined ? { phone_masked: raw.phone_masked } : {}),
      address: raw.address,
      national_id_kind: nationalIdKind,
      national_id_masked: raw.national_id_masked,
      national_id: raw.national_id,
      cccd_ref: raw.cccd_ref,
      version: raw.version,
      cccd_locked: raw.cccd_locked,
      ...(raw.in_my_scope !== undefined ? { in_my_scope: raw.in_my_scope } : {}),
      ...(raw.worker_account_id !== undefined
        ? { worker_account_id: raw.worker_account_id }
        : {}),
      ...(raw.worker_account_linked !== undefined
        ? { worker_account_linked: raw.worker_account_linked }
        : {}),
      ...(raw.can_reset_worker_password !== undefined
        ? { can_reset_worker_password: raw.can_reset_worker_password }
        : {}),
      ...(raw.worker_account_state !== undefined
        ? { worker_account_state: searchAccountState as WorkerSearchAccountState | null }
        : {}),
      ...(raw.worker_account_origin !== undefined
        ? { worker_account_origin: raw.worker_account_origin as string | null }
        : {}),
      ...(raw.worker_registration_phone !== undefined
        ? { worker_registration_phone: raw.worker_registration_phone as string | null }
        : {}),
      ...(raw.worker_login_username !== undefined
        ? { worker_login_username: raw.worker_login_username as string | null }
        : {}),
      ...(raw.worker_account_has_cccd !== undefined
        ? { worker_account_has_cccd: raw.worker_account_has_cccd }
        : {}),
      episode_count: raw.episode_count,
      ...(raw.active_episode_count !== undefined
        ? { active_episode_count: raw.active_episode_count }
        : {}),
      ...(raw.off_episode_count !== undefined ? { off_episode_count: raw.off_episode_count } : {}),
      matched_via: raw.matched_via,
      matched_entry_id: raw.matched_entry_id,
      created_at: raw.created_at,
      updated_at: raw.updated_at,
    });
  }
  return {
    items,
    total: value.total,
    page_size: value.page_size,
    offset: value.offset,
  };
}

function projectProfileRevision(value: unknown): WorkerProfileRevision | null {
  if (!isRecord(value)) return null;
  if (
    !isUuid(value.revision_id) ||
    !isPositiveSafeInt(value.version) ||
    typeof value.source_flow !== "string" ||
    (value.actor_user_id !== null && !isUuid(value.actor_user_id)) ||
    !isNullableString(value.actor_display_name) ||
    !Array.isArray(value.changed_fields) ||
    !value.changed_fields.every((field) => typeof field === "string") ||
    (value.before_snapshot !== null && !isRecord(value.before_snapshot)) ||
    !isRecord(value.after_snapshot) ||
    (value.reason_id !== null && !isUuid(value.reason_id)) ||
    !isNullableString(value.reason_note) ||
    typeof value.created_at !== "string"
  ) {
    return null;
  }
  return {
    revision_id: value.revision_id,
    version: value.version,
    source_flow: value.source_flow,
    actor_user_id: value.actor_user_id,
    actor_display_name: value.actor_display_name,
    changed_fields: [...value.changed_fields],
    before_snapshot: value.before_snapshot ? { ...value.before_snapshot } : null,
    after_snapshot: { ...value.after_snapshot },
    reason_id: value.reason_id,
    reason_note: value.reason_note,
    created_at: value.created_at,
  };
}

export function projectWorkerProfileDetail(value: unknown): WorkerProfileDetail | null {
  if (!isRecord(value) || !Array.isArray(value.episodes)) return null;
  const base = projectProfileBase(value);
  if (
    !base ||
    !isUuid(value.requested_worker_id) ||
    (value.merged_from_worker_id !== null && !isUuid(value.merged_from_worker_id))
  ) {
    return null;
  }
  const episodes: WorkerIdentityEpisodeSummary[] = [];
  for (const rawEp of value.episodes) {
    const ep = projectEpisodeSummary(rawEp);
    if (!ep) return null;
    episodes.push(ep);
  }
  const loanHomeCandidates = projectLoanHomeCandidates(value.loan_home_candidates);
  if (loanHomeCandidates === null) return null;
  const activeOtherProjects = projectActiveOtherProjects(value.active_other_projects);
  if (activeOtherProjects === null) return null;
  let revisions: WorkerProfileRevision[] | null = null;
  if (value.revisions !== null) {
    if (!Array.isArray(value.revisions)) return null;
    revisions = [];
    for (const rawRev of value.revisions) {
      const rev = projectProfileRevision(rawRev);
      if (!rev) return null;
      revisions.push(rev);
    }
  }
  let createdByDisplayName: string | null | undefined;
  if (value.created_by_display_name !== undefined) {
    if (value.created_by_display_name !== null && typeof value.created_by_display_name !== "string") {
      return null;
    }
    createdByDisplayName = value.created_by_display_name;
  }
  return {
    ...base,
    requested_worker_id: value.requested_worker_id,
    merged_from_worker_id: value.merged_from_worker_id,
    ...(createdByDisplayName !== undefined ? { created_by_display_name: createdByDisplayName } : {}),
    episodes,
    ...(loanHomeCandidates !== undefined ? { loan_home_candidates: loanHomeCandidates } : {}),
    ...(activeOtherProjects !== undefined ? { active_other_projects: activeOtherProjects } : {}),
    revisions,
  };
}

export function projectWorkerCreateResult(value: unknown): WorkerCreateResult | null {
  if (
    !isRecord(value) ||
    (value.outcome !== "CREATED" && value.outcome !== "EXISTING_PROFILE") ||
    typeof value.created !== "boolean" ||
    typeof value.replayed !== "boolean"
  ) {
    return null;
  }
  const profile = projectWorkerProfileSummary(value.profile);
  if (!profile) return null;
  return {
    outcome: value.outcome,
    created: value.created,
    replayed: value.replayed,
    profile,
  };
}

export function projectWorkerIntakeUpdateResult(value: unknown): WorkerIntakeUpdateResult | null {
  if (
    !isRecord(value) ||
    !isUuid(value.worker_id) ||
    !isPositiveSafeInt(value.version) ||
    !Array.isArray(value.changed_fields) ||
    !value.changed_fields.every((field) => typeof field === "string") ||
    typeof value.replayed !== "boolean"
  ) {
    return null;
  }
  const profile = projectWorkerProfileSummary(value.profile);
  if (!profile) return null;
  return {
    worker_id: value.worker_id,
    version: value.version,
    changed_fields: [...value.changed_fields],
    replayed: value.replayed,
    profile,
  };
}

export function projectWorkerPrivilegedEditResult(
  value: unknown,
): WorkerPrivilegedEditResult | null {
  if (
    !isRecord(value) ||
    !isUuid(value.worker_id) ||
    !isPositiveSafeInt(value.version) ||
    !Array.isArray(value.changed_fields) ||
    !value.changed_fields.every((field) => typeof field === "string") ||
    !isNonNegativeSafeInt(value.synced_entry_count) ||
    typeof value.replayed !== "boolean"
  ) {
    return null;
  }
  const profile = projectWorkerProfileSummary(value.profile);
  if (!profile) return null;
  return {
    worker_id: value.worker_id,
    version: value.version,
    changed_fields: [...value.changed_fields],
    synced_entry_count: value.synced_entry_count,
    replayed: value.replayed,
    profile,
  };
}

export function projectWorkerAttachProjectResult(
  value: unknown,
): WorkerAttachProjectResult | null {
  if (
    !isRecord(value) ||
    (value.outcome !== "CREATED" && value.outcome !== "EXISTING_EPISODE") ||
    typeof value.created !== "boolean" ||
    typeof value.replayed !== "boolean" ||
    !isUuid(value.worker_id) ||
    typeof value.worker_code !== "string" ||
    !WORKER_CODE_PATTERN.test(value.worker_code) ||
    (value.entry_id !== null && !isUuid(value.entry_id)) ||
    !isNullableString(value.employee_code) ||
    (value.submission_id !== null && !isUuid(value.submission_id)) ||
    typeof value.submission_state !== "string" ||
    typeof value.project_id !== "string" ||
    typeof value.first_work_date !== "string" ||
    typeof value.visible !== "boolean"
  ) {
    return null;
  }

  let intakeConfirmationStatus: WorkerIntakeConfirmationStatus | null | undefined;
  if (Object.hasOwn(value, "intake_confirmation_status")) {
    if (
      value.intake_confirmation_status !== null &&
      value.intake_confirmation_status !== "CONFIRMED" &&
      value.intake_confirmation_status !== "PENDING"
    ) {
      return null;
    }
    intakeConfirmationStatus = value.intake_confirmation_status;
  }

  let intakeConfirmedAt: string | null | undefined;
  if (Object.hasOwn(value, "intake_confirmed_at")) {
    if (!isNullableString(value.intake_confirmed_at)) return null;
    intakeConfirmedAt = value.intake_confirmed_at;
  }

  let transferSourceEntryId: string | null | undefined;
  if (Object.hasOwn(value, "transfer_source_entry_id")) {
    if (value.transfer_source_entry_id !== null && !isUuid(value.transfer_source_entry_id)) {
      return null;
    }
    transferSourceEntryId = value.transfer_source_entry_id;
  }

  let conflictingEpisode: WorkerAttachConflictingEpisode | null | undefined;
  if (Object.hasOwn(value, "conflicting_episode")) {
    if (value.conflicting_episode === null) {
      conflictingEpisode = null;
    } else if (
      isRecord(value.conflicting_episode) &&
      isUuid(value.conflicting_episode.entry_id) &&
      typeof value.conflicting_episode.project_id === "string" &&
      value.conflicting_episode.project_id.length > 0 &&
      typeof value.conflicting_episode.project_name === "string"
    ) {
      conflictingEpisode = {
        entry_id: value.conflicting_episode.entry_id,
        project_id: value.conflicting_episode.project_id,
        project_name: value.conflicting_episode.project_name,
      };
    } else {
      return null;
    }
  }

  let reconciliationHoldId: string | null | undefined;
  if (Object.hasOwn(value, "reconciliation_hold_id")) {
    if (value.reconciliation_hold_id !== null && !isUuid(value.reconciliation_hold_id)) {
      return null;
    }
    reconciliationHoldId = value.reconciliation_hold_id;
  }

  let assignmentKind: WorkerAssignmentKind | null | undefined;
  if (Object.hasOwn(value, "assignment_kind")) {
    if (
      value.assignment_kind !== null &&
      value.assignment_kind !== "STANDARD" &&
      value.assignment_kind !== "TEMPORARY_LOAN"
    ) {
      return null;
    }
    assignmentKind = value.assignment_kind;
  }

  let loanHomeEntryId: string | null | undefined;
  if (Object.hasOwn(value, "loan_home_entry_id")) {
    if (value.loan_home_entry_id !== null && !isUuid(value.loan_home_entry_id)) {
      return null;
    }
    loanHomeEntryId = value.loan_home_entry_id;
  }

  let countsForRecruitmentKpi: boolean | null | undefined;
  if (Object.hasOwn(value, "counts_for_recruitment_kpi")) {
    if (
      value.counts_for_recruitment_kpi !== null &&
      typeof value.counts_for_recruitment_kpi !== "boolean"
    ) {
      return null;
    }
    countsForRecruitmentKpi = value.counts_for_recruitment_kpi;
  }

  let loanCountsForRecruitmentKpi: boolean | null | undefined;
  if (Object.hasOwn(value, "loan_counts_for_recruitment_kpi")) {
    if (
      value.loan_counts_for_recruitment_kpi !== null &&
      typeof value.loan_counts_for_recruitment_kpi !== "boolean"
    ) {
      return null;
    }
    loanCountsForRecruitmentKpi = value.loan_counts_for_recruitment_kpi;
  }

  let isBorrowedId: boolean | null | undefined;
  if (Object.hasOwn(value, "is_borrowed_id")) {
    if (value.is_borrowed_id !== null && typeof value.is_borrowed_id !== "boolean") {
      return null;
    }
    isBorrowedId = value.is_borrowed_id;
  }

  let borrowedHolderFullName: string | null | undefined;
  if (Object.hasOwn(value, "borrowed_holder_full_name")) {
    if (!isNullableString(value.borrowed_holder_full_name)) return null;
    borrowedHolderFullName = value.borrowed_holder_full_name;
  }

  let borrowedHolderCccdMasked: string | null | undefined;
  if (Object.hasOwn(value, "borrowed_holder_cccd_masked")) {
    if (!isNullableString(value.borrowed_holder_cccd_masked)) return null;
    borrowedHolderCccdMasked = value.borrowed_holder_cccd_masked;
  }

  return {
    outcome: value.outcome,
    created: value.created,
    replayed: value.replayed,
    worker_id: value.worker_id,
    worker_code: value.worker_code,
    entry_id: value.entry_id,
    employee_code: value.employee_code,
    submission_id: value.submission_id,
    submission_state: value.submission_state,
    project_id: value.project_id,
    first_work_date: value.first_work_date,
    visible: value.visible,
    ...(intakeConfirmationStatus !== undefined
      ? { intake_confirmation_status: intakeConfirmationStatus }
      : {}),
    ...(intakeConfirmedAt !== undefined ? { intake_confirmed_at: intakeConfirmedAt } : {}),
    ...(transferSourceEntryId !== undefined
      ? { transfer_source_entry_id: transferSourceEntryId }
      : {}),
    ...(assignmentKind !== undefined ? { assignment_kind: assignmentKind } : {}),
    ...(loanHomeEntryId !== undefined ? { loan_home_entry_id: loanHomeEntryId } : {}),
    ...(countsForRecruitmentKpi !== undefined
      ? { counts_for_recruitment_kpi: countsForRecruitmentKpi }
      : {}),
    ...(loanCountsForRecruitmentKpi !== undefined
      ? { loan_counts_for_recruitment_kpi: loanCountsForRecruitmentKpi }
      : {}),
    ...(isBorrowedId !== undefined ? { is_borrowed_id: isBorrowedId } : {}),
    ...(borrowedHolderFullName !== undefined
      ? { borrowed_holder_full_name: borrowedHolderFullName }
      : {}),
    ...(borrowedHolderCccdMasked !== undefined
      ? { borrowed_holder_cccd_masked: borrowedHolderCccdMasked }
      : {}),
    ...(conflictingEpisode !== undefined ? { conflicting_episode: conflictingEpisode } : {}),
    ...(reconciliationHoldId !== undefined
      ? { reconciliation_hold_id: reconciliationHoldId }
      : {}),
  };
}
