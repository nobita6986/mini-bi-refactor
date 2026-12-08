import { isRealCalendarDate } from "../analytics/identity/identity-shared.mjs";
import { validateClientBusinessPayload } from "../auth/direct-entry-v2.ts";
import { isCanonicalLaborTypeKey } from "../contracts/direct-entry-v1.ts";
import { isUuid } from "../http/direct-entry-api-guard.ts";
import {
  classifyWorkerIdentityRpcError,
  normalizeWorkerCccd12,
  type WorkerAttachPaymentPayload,
  type WorkerGender,
  type WorkerIdentityErrorCode,
  type WorkerIntakeConfirmationStatus,
} from "./worker-identity-contract.ts";

export const WORKER_IDENTITY_BATCH_MAX_ROWS = 100;
export const WORKER_IDENTITY_BATCH_PREVIEW_MAX_BODY_BYTES = 512 * 1024;
export const WORKER_IDENTITY_BATCH_COMMIT_MAX_BODY_BYTES = 2 * 1024 * 1024;

const ISO_DATE_PATTERN = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;
const CATALOG_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const WORKER_CODE_PATTERN = /^NLD-[0-9]{7,}$/;
const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;

const PREVIEW_ROW_KEYS = new Set([
  "row_index",
  "national_id",
  "project_id",
  "first_work_date",
]);

const COMMIT_ROW_KEYS = new Set([
  "row_index",
  "national_id",
  "display_name",
  "date_of_birth",
  "gender",
  "phone",
  "address",
  "national_id_issued_at",
  "national_id_issued_place",
  "project_id",
  "first_work_date",
  "recruiter_id",
  "labor_type",
  "team_id",
  "provider_type",
  "collaborator_id",
  "employment_status",
  "leave_date",
  "leave_reason_text",
  "general_note",
  "payment",
]);

const PAYMENT_ALLOWED_KEYS = new Set([
  "state",
  "account_number",
  "bank_id",
  "bank_name",
  "account_holder_name",
]);

export const BATCH_PREVIEW_STATUSES = [
  "INVALID_CCCD",
  "NEEDS_RECONCILIATION",
  "CREATE_NEW",
  "DUPLICATE_EPISODE",
  "USE_EXISTING",
] as const;

export type WorkerIdentityBatchPreviewStatus = (typeof BATCH_PREVIEW_STATUSES)[number];
export type WorkerIdentityBatchSubmissionState = "DRAFT" | "SUBMITTED";

export type WorkerIdentityBatchErrorCode =
  | WorkerIdentityErrorCode
  | "BATCH_SIZE_INVALID"
  | "BATCH_ROWS_INVALID"
  | "BATCH_ROW_INVALID"
  | "BATCH_ROW_LIMIT_EXCEEDED"
  | "BATCH_PREVIEW_PAYLOAD_INVALID"
  | "BATCH_COMMIT_PAYLOAD_INVALID";

export type BatchParseResult<T> =
  | { ok: true; value: T }
  | { ok: false; code: WorkerIdentityBatchErrorCode; row_index?: number };

export type WorkerIdentityBatchPreviewRowInput = {
  row_index: number;
  national_id: string;
  project_id: string;
  first_work_date: string;
};

export type WorkerIdentityBatchPreviewRequest = {
  rows: WorkerIdentityBatchPreviewRowInput[];
};

export type WorkerIdentityBatchPreviewRowResult = {
  row_index: number;
  national_id_normalized: string | null;
  status: WorkerIdentityBatchPreviewStatus;
  worker_id: string | null;
  worker_code: string | null;
  display_name: string | null;
  existing_entry_id: string | null;
  existing_employee_code: string | null;
  existing_visible: boolean;
  will_pend_confirmation: boolean;
  conflicting_project_name: string | null;
  in_batch_duplicate: boolean;
  reason_code: string | null;
};

export type WorkerIdentityBatchPreviewResult = {
  rows: WorkerIdentityBatchPreviewRowResult[];
};

export type WorkerIdentityBatchCommitRowInput = {
  row_index: number;
  national_id: string;
  display_name: string;
  date_of_birth: string | null;
  gender: WorkerGender | null;
  phone: string | null;
  address: string | null;
  national_id_issued_at: string | null;
  national_id_issued_place: string | null;
  project_id: string;
  first_work_date: string;
  recruiter_id: string;
  labor_type: string;
  team_id?: string | null;
  provider_type?: "hrp" | "vendor" | "ctv" | null;
  collaborator_id?: string | null;
  employment_status: "ON" | "UNCONFIRMED" | "OFF";
  leave_date?: string | null;
  leave_reason_text?: string | null;
  general_note?: string | null;
  payment?: WorkerAttachPaymentPayload | null;
};

export type WorkerIdentityBatchCommitRequest = {
  submission_state: WorkerIdentityBatchSubmissionState;
  rows: WorkerIdentityBatchCommitRowInput[];
};

export type WorkerIdentityBatchCommitItemResult = {
  row_index: number;
  worker_id: string;
  worker_code: string;
  entry_id: string;
  employee_code: string;
  created_profile: boolean;
  intake_confirmation_status: WorkerIntakeConfirmationStatus | null;
  transfer_source_entry_id: string | null;
  reconciliation_hold_id: string | null;
};

export type WorkerIdentityBatchCommitResult = {
  replayed: boolean;
  submission_id: string;
  state: WorkerIdentityBatchSubmissionState;
  version: number;
  items: WorkerIdentityBatchCommitItemResult[];
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonNegativeSafeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isPositiveSafeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function parseIsoDate(
  raw: unknown,
  code: WorkerIdentityBatchErrorCode,
): { ok: true; value: string | null } | { ok: false; code: WorkerIdentityBatchErrorCode } {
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
  code: WorkerIdentityBatchErrorCode,
): { ok: true; value: string | null } | { ok: false; code: WorkerIdentityBatchErrorCode } {
  if (raw === undefined || raw === null) return { ok: true, value: null };
  if (typeof raw !== "string") return { ok: false, code };
  const trimmed = raw.trim();
  if (trimmed === "") return { ok: true, value: null };
  if (trimmed.length > maxLen || CONTROL_CHAR_PATTERN.test(trimmed)) {
    return { ok: false, code };
  }
  return { ok: true, value: trimmed };
}

function parseDisplayName(
  raw: unknown,
): { ok: true; value: string } | { ok: false; code: "WORKER_DISPLAY_NAME_INVALID" } {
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

function parseOptionalGender(
  raw: unknown,
): { ok: true; value: WorkerGender | null } | { ok: false; code: "WORKER_GENDER_INVALID" } {
  if (raw === undefined || raw === null) return { ok: true, value: null };
  if (typeof raw !== "string") return { ok: false, code: "WORKER_GENDER_INVALID" };
  const trimmed = raw.trim().toUpperCase();
  if (trimmed === "") return { ok: true, value: null };
  if (trimmed === "MALE" || trimmed === "FEMALE" || trimmed === "OTHER") {
    return { ok: true, value: trimmed };
  }
  return { ok: false, code: "WORKER_GENDER_INVALID" };
}

function parseBatchPayment(
  raw: unknown,
): { ok: true; value: WorkerAttachPaymentPayload | null } | { ok: false; code: "PAYMENT_DETAILS_INVALID" } {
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
  if (!accountNumber.ok) return { ok: false, code: "PAYMENT_DETAILS_INVALID" };
  const bankName = parseOptionalBoundedText(raw.bank_name, 256, "PAYMENT_DETAILS_INVALID");
  if (!bankName.ok) return { ok: false, code: "PAYMENT_DETAILS_INVALID" };
  const holderName = parseOptionalBoundedText(raw.account_holder_name, 256, "PAYMENT_DETAILS_INVALID");
  if (!holderName.ok) return { ok: false, code: "PAYMENT_DETAILS_INVALID" };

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

export function parseWorkerIdentityBatchPreviewRequest(
  body: unknown,
): BatchParseResult<WorkerIdentityBatchPreviewRequest> {
  if (!isRecord(body)) return { ok: false, code: "BATCH_PREVIEW_PAYLOAD_INVALID" };
  if (!validateClientBusinessPayload(body).ok) {
    return { ok: false, code: "CLIENT_AUTHORITY_FIELD_FORBIDDEN" };
  }
  const rootKeys = Object.keys(body);
  if (rootKeys.length !== 1 || rootKeys[0] !== "rows") {
    return { ok: false, code: "BATCH_PREVIEW_PAYLOAD_INVALID" };
  }
  if (
    !Array.isArray(body.rows) ||
    body.rows.length < 1 ||
    body.rows.length > WORKER_IDENTITY_BATCH_MAX_ROWS
  ) {
    return { ok: false, code: "BATCH_SIZE_INVALID" };
  }

  const seenIndices = new Set<number>();
  const rows: WorkerIdentityBatchPreviewRowInput[] = [];
  for (let i = 0; i < body.rows.length; i += 1) {
    const raw = body.rows[i];
    if (!isRecord(raw)) {
      return { ok: false, code: "BATCH_PREVIEW_PAYLOAD_INVALID", row_index: i };
    }
    const keys = Object.keys(raw);
    if (keys.some((key) => !PREVIEW_ROW_KEYS.has(key))) {
      return { ok: false, code: "BATCH_PREVIEW_PAYLOAD_INVALID", row_index: i };
    }
    if (!isNonNegativeSafeInt(raw.row_index) || seenIndices.has(raw.row_index)) {
      return { ok: false, code: "BATCH_PREVIEW_PAYLOAD_INVALID", row_index: i };
    }
    const rowIndex = raw.row_index;
    seenIndices.add(rowIndex);

    // Leading-zero CCCD MUST arrive as string (never number); invalid strings still flow to SQL for per-row INVALID_CCCD.
    if (
      typeof raw.national_id !== "string" ||
      raw.national_id.length > 64 ||
      CONTROL_CHAR_PATTERN.test(raw.national_id)
    ) {
      return { ok: false, code: "WORKER_NATIONAL_ID_INVALID", row_index: rowIndex };
    }

    if (typeof raw.project_id !== "string" || !CATALOG_ID_PATTERN.test(raw.project_id.trim())) {
      return { ok: false, code: "PROJECT_NOT_ACTIVE", row_index: rowIndex };
    }
    const projectId = raw.project_id.trim();

    const firstWorkDate = parseIsoDate(raw.first_work_date, "PROFILE_DATE_INVALID");
    if (!firstWorkDate.ok || firstWorkDate.value === null) {
      return { ok: false, code: "PROFILE_DATE_INVALID", row_index: rowIndex };
    }

    rows.push({
      row_index: rowIndex,
      national_id: raw.national_id.trim(),
      project_id: projectId,
      first_work_date: firstWorkDate.value,
    });
  }

  return { ok: true, value: { rows } };
}

export function parseWorkerIdentityBatchCommitRequest(
  body: unknown,
): BatchParseResult<WorkerIdentityBatchCommitRequest> {
  if (!isRecord(body)) return { ok: false, code: "BATCH_COMMIT_PAYLOAD_INVALID" };

  const rootKeys = Object.keys(body);
  if (
    rootKeys.some((key) => key !== "submission_state" && key !== "rows") ||
    !Object.hasOwn(body, "submission_state") ||
    !Object.hasOwn(body, "rows")
  ) {
    if (!validateClientBusinessPayload(body).ok) {
      return { ok: false, code: "CLIENT_AUTHORITY_FIELD_FORBIDDEN" };
    }
    return { ok: false, code: "BATCH_COMMIT_PAYLOAD_INVALID" };
  }

  if (body.submission_state !== "DRAFT" && body.submission_state !== "SUBMITTED") {
    return { ok: false, code: "SUBMISSION_STATE_INVALID" };
  }
  const submissionState: WorkerIdentityBatchSubmissionState = body.submission_state;

  if (
    !Array.isArray(body.rows) ||
    body.rows.length < 1 ||
    body.rows.length > WORKER_IDENTITY_BATCH_MAX_ROWS
  ) {
    return { ok: false, code: "BATCH_SIZE_INVALID" };
  }

  const seenIndices = new Set<number>();
  const rows: WorkerIdentityBatchCommitRowInput[] = [];
  for (let i = 0; i < body.rows.length; i += 1) {
    const raw = body.rows[i];
    if (!isRecord(raw)) {
      return { ok: false, code: "BATCH_COMMIT_PAYLOAD_INVALID", row_index: i };
    }

    // Match attach-project contract: strip only allowed row-level team_id/provider_type before recursive authority check.
    const authorityProbe: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(raw)) {
      if (key !== "team_id" && key !== "provider_type") {
        authorityProbe[key] = value;
      }
    }
    if (!validateClientBusinessPayload(authorityProbe).ok) {
      return {
        ok: false,
        code: "CLIENT_AUTHORITY_FIELD_FORBIDDEN",
        row_index: isNonNegativeSafeInt(raw.row_index) ? raw.row_index : i,
      };
    }

    if (!isNonNegativeSafeInt(raw.row_index) || seenIndices.has(raw.row_index)) {
      return { ok: false, code: "BATCH_COMMIT_PAYLOAD_INVALID", row_index: i };
    }
    const rowIndex = raw.row_index;
    seenIndices.add(rowIndex);

    if (Object.keys(raw).some((key) => !COMMIT_ROW_KEYS.has(key))) {
      return { ok: false, code: "BATCH_COMMIT_PAYLOAD_INVALID", row_index: rowIndex };
    }

    const nationalId = normalizeWorkerCccd12(raw.national_id);
    if (nationalId === null) {
      return { ok: false, code: "WORKER_NATIONAL_ID_INVALID", row_index: rowIndex };
    }

    const displayName = parseDisplayName(raw.display_name);
    if (!displayName.ok) return { ok: false, code: displayName.code, row_index: rowIndex };

    const dob = parseIsoDate(raw.date_of_birth, "WORKER_DATE_OF_BIRTH_INVALID");
    if (!dob.ok) return { ok: false, code: dob.code, row_index: rowIndex };

    const gender = parseOptionalGender(raw.gender);
    if (!gender.ok) return { ok: false, code: gender.code, row_index: rowIndex };

    const phone = parseOptionalBoundedText(raw.phone, 64, "WORKER_PHONE_INVALID");
    if (!phone.ok) return { ok: false, code: phone.code, row_index: rowIndex };

    const address = parseOptionalBoundedText(raw.address, 1024, "WORKER_ADDRESS_INVALID");
    if (!address.ok) return { ok: false, code: address.code, row_index: rowIndex };

    const issuedAt = parseIsoDate(raw.national_id_issued_at, "WORKER_ISSUED_AT_INVALID");
    if (!issuedAt.ok) return { ok: false, code: issuedAt.code, row_index: rowIndex };

    const issuedPlace = parseOptionalBoundedText(
      raw.national_id_issued_place,
      256,
      "WORKER_ISSUED_PLACE_INVALID",
    );
    if (!issuedPlace.ok) return { ok: false, code: issuedPlace.code, row_index: rowIndex };

    if (typeof raw.project_id !== "string" || !CATALOG_ID_PATTERN.test(raw.project_id.trim())) {
      return { ok: false, code: "PROJECT_NOT_ACTIVE", row_index: rowIndex };
    }
    const projectId = raw.project_id.trim();

    const firstWorkDate = parseIsoDate(raw.first_work_date, "PROFILE_DATE_INVALID");
    if (!firstWorkDate.ok || firstWorkDate.value === null) {
      return { ok: false, code: "PROFILE_DATE_INVALID", row_index: rowIndex };
    }

    if (typeof raw.recruiter_id !== "string" || !isUuid(raw.recruiter_id.trim())) {
      return { ok: false, code: "RECRUITER_NOT_ACTIVE", row_index: rowIndex };
    }
    const recruiterId = raw.recruiter_id.trim();

    if (typeof raw.labor_type !== "string" || !isCanonicalLaborTypeKey(raw.labor_type.trim())) {
      return { ok: false, code: "LABOR_TYPE_INVALID", row_index: rowIndex };
    }
    const laborType = raw.labor_type.trim();

    let teamId: string | null | undefined;
    if (Object.hasOwn(raw, "team_id")) {
      if (raw.team_id === null) {
        teamId = null;
      } else if (typeof raw.team_id === "string" && isUuid(raw.team_id.trim())) {
        teamId = raw.team_id.trim();
      } else {
        return { ok: false, code: "RECRUITER_MEMBERSHIP_INVALID", row_index: rowIndex };
      }
    }

    let providerType: "hrp" | "vendor" | "ctv" | null | undefined;
    if (Object.hasOwn(raw, "provider_type")) {
      if (raw.provider_type === null) {
        providerType = null;
      } else if (typeof raw.provider_type === "string") {
        const normalized = raw.provider_type.trim().toLowerCase();
        if (normalized === "hrp" || normalized === "vendor" || normalized === "ctv") {
          providerType = normalized;
        } else {
          return { ok: false, code: "PROVIDER_TYPE_INVALID", row_index: rowIndex };
        }
      } else {
        return { ok: false, code: "PROVIDER_TYPE_INVALID", row_index: rowIndex };
      }
    }

    let collaboratorId: string | null | undefined;
    if (Object.hasOwn(raw, "collaborator_id")) {
      if (raw.collaborator_id === null) {
        collaboratorId = null;
      } else if (typeof raw.collaborator_id === "string") {
        const trimmed = raw.collaborator_id.trim();
        if (trimmed === "") {
          collaboratorId = null;
        } else if (CATALOG_ID_PATTERN.test(trimmed)) {
          collaboratorId = trimmed;
        } else {
          return { ok: false, code: "BATCH_COMMIT_PAYLOAD_INVALID", row_index: rowIndex };
        }
      } else {
        return { ok: false, code: "BATCH_COMMIT_PAYLOAD_INVALID", row_index: rowIndex };
      }
    }
    if (providerType === "ctv" && !collaboratorId) {
      return { ok: false, code: "COLLABORATOR_REQUIRED", row_index: rowIndex };
    }

    let employmentStatus: "ON" | "UNCONFIRMED" | "OFF" = "ON";
    if (raw.employment_status !== undefined && raw.employment_status !== null) {
      if (typeof raw.employment_status !== "string") {
        return { ok: false, code: "EMPLOYMENT_STATUS_INVALID", row_index: rowIndex };
      }
      const normalized = raw.employment_status.trim().toUpperCase();
      if (normalized !== "ON" && normalized !== "UNCONFIRMED" && normalized !== "OFF") {
        return { ok: false, code: "EMPLOYMENT_STATUS_INVALID", row_index: rowIndex };
      }
      employmentStatus = normalized;
    }

    let leaveDate: string | null = null;
    let leaveReasonText: string | null = null;
    if (employmentStatus === "OFF") {
      const parsedLeave = parseIsoDate(raw.leave_date, "OFF_REQUIRES_DATE_AND_REASON");
      if (!parsedLeave.ok || parsedLeave.value === null || parsedLeave.value < firstWorkDate.value) {
        return { ok: false, code: "OFF_REQUIRES_DATE_AND_REASON", row_index: rowIndex };
      }
      if (typeof raw.leave_reason_text !== "string") {
        return { ok: false, code: "OFF_REQUIRES_DATE_AND_REASON", row_index: rowIndex };
      }
      const trimmedReason = raw.leave_reason_text.trim();
      if (trimmedReason.length < 1 || trimmedReason.length > 4000) {
        return { ok: false, code: "OFF_REQUIRES_DATE_AND_REASON", row_index: rowIndex };
      }
      leaveDate = parsedLeave.value;
      leaveReasonText = trimmedReason;
    } else if (
      (raw.leave_date !== undefined && raw.leave_date !== null) ||
      (raw.leave_reason_text !== undefined && raw.leave_reason_text !== null)
    ) {
      return { ok: false, code: "BATCH_COMMIT_PAYLOAD_INVALID", row_index: rowIndex };
    }

    let generalNote: string | null | undefined;
    if (Object.hasOwn(raw, "general_note")) {
      if (raw.general_note === null) {
        generalNote = null;
      } else if (typeof raw.general_note === "string") {
        const trimmed = raw.general_note.trim();
        if (trimmed.length > 4000) {
          return { ok: false, code: "GENERAL_NOTE_TOO_LONG", row_index: rowIndex };
        }
        generalNote = trimmed === "" ? null : trimmed;
      } else {
        return { ok: false, code: "GENERAL_NOTE_TOO_LONG", row_index: rowIndex };
      }
    }

    const payment = parseBatchPayment(raw.payment);
    if (!payment.ok) return { ok: false, code: payment.code, row_index: rowIndex };

    rows.push({
      row_index: rowIndex,
      national_id: nationalId,
      display_name: displayName.value,
      date_of_birth: dob.value,
      gender: gender.value,
      phone: phone.value,
      address: address.value,
      national_id_issued_at: issuedAt.value,
      national_id_issued_place: issuedPlace.value,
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
      ...(raw.payment !== undefined ? { payment: payment.value } : {}),
    });
  }

  return {
    ok: true,
    value: {
      submission_state: submissionState,
      rows,
    },
  };
}

export function projectWorkerIdentityBatchPreviewResult(
  value: unknown,
  expectedCount?: number,
): WorkerIdentityBatchPreviewResult | null {
  if (!isRecord(value) || !Array.isArray(value.rows)) return null;
  if (Object.hasOwn(value, "ok") && value.ok !== true) return null;
  if (expectedCount !== undefined && value.rows.length !== expectedCount) return null;

  const rows: WorkerIdentityBatchPreviewRowResult[] = [];
  for (const raw of value.rows) {
    if (!isRecord(raw)) return null;
    if (
      !isNonNegativeSafeInt(raw.row_index) ||
      !isNullableString(raw.national_id_normalized) ||
      typeof raw.status !== "string" ||
      !(BATCH_PREVIEW_STATUSES as readonly string[]).includes(raw.status) ||
      (raw.worker_id !== null && !isUuid(raw.worker_id)) ||
      (raw.worker_code !== null &&
        (typeof raw.worker_code !== "string" || !WORKER_CODE_PATTERN.test(raw.worker_code))) ||
      !isNullableString(raw.display_name) ||
      (raw.existing_entry_id !== null && !isUuid(raw.existing_entry_id)) ||
      !isNullableString(raw.existing_employee_code) ||
      typeof raw.existing_visible !== "boolean" ||
      typeof raw.will_pend_confirmation !== "boolean" ||
      !isNullableString(raw.conflicting_project_name) ||
      typeof raw.in_batch_duplicate !== "boolean" ||
      !isNullableString(raw.reason_code)
    ) {
      return null;
    }
    rows.push({
      row_index: raw.row_index,
      national_id_normalized: raw.national_id_normalized,
      status: raw.status as WorkerIdentityBatchPreviewStatus,
      worker_id: raw.worker_id,
      worker_code: raw.worker_code,
      display_name: raw.display_name,
      existing_entry_id: raw.existing_entry_id,
      existing_employee_code: raw.existing_employee_code,
      existing_visible: raw.existing_visible,
      will_pend_confirmation: raw.will_pend_confirmation,
      conflicting_project_name: raw.conflicting_project_name,
      in_batch_duplicate: raw.in_batch_duplicate,
      reason_code: raw.reason_code,
    });
  }

  return { rows };
}

export function projectWorkerIdentityBatchCommitResult(
  value: unknown,
  expectedCount?: number,
): WorkerIdentityBatchCommitResult | null {
  if (!isRecord(value)) return null;
  if (Object.hasOwn(value, "ok") && value.ok !== true) return null;
  if (
    typeof value.replayed !== "boolean" ||
    !isUuid(value.submission_id) ||
    (value.state !== "DRAFT" && value.state !== "SUBMITTED") ||
    !isPositiveSafeInt(value.version) ||
    !Array.isArray(value.items)
  ) {
    return null;
  }
  if (expectedCount !== undefined && value.items.length !== expectedCount) return null;

  const items: WorkerIdentityBatchCommitItemResult[] = [];
  for (const raw of value.items) {
    if (!isRecord(raw)) return null;
    const confirmationStatus = raw.intake_confirmation_status ?? null;
    if (
      !isNonNegativeSafeInt(raw.row_index) ||
      !isUuid(raw.worker_id) ||
      typeof raw.worker_code !== "string" ||
      !WORKER_CODE_PATTERN.test(raw.worker_code) ||
      !isUuid(raw.entry_id) ||
      typeof raw.employee_code !== "string" ||
      raw.employee_code.trim().length === 0 ||
      typeof raw.created_profile !== "boolean" ||
      (confirmationStatus !== null &&
        confirmationStatus !== "CONFIRMED" &&
        confirmationStatus !== "PENDING") ||
      (raw.transfer_source_entry_id !== null &&
        raw.transfer_source_entry_id !== undefined &&
        !isUuid(raw.transfer_source_entry_id)) ||
      (raw.reconciliation_hold_id !== null &&
        raw.reconciliation_hold_id !== undefined &&
        !isUuid(raw.reconciliation_hold_id))
    ) {
      return null;
    }
    items.push({
      row_index: raw.row_index,
      worker_id: raw.worker_id,
      worker_code: raw.worker_code,
      entry_id: raw.entry_id,
      employee_code: raw.employee_code,
      created_profile: raw.created_profile,
      intake_confirmation_status: confirmationStatus,
      transfer_source_entry_id: (raw.transfer_source_entry_id ?? null) as string | null,
      reconciliation_hold_id: (raw.reconciliation_hold_id ?? null) as string | null,
    });
  }

  return {
    replayed: value.replayed,
    submission_id: value.submission_id,
    state: value.state,
    version: value.version,
    items,
  };
}

export function classifyWorkerIdentityBatchRpcError(error: {
  code?: string;
  message?: string;
  details?: string | null;
}): { status: number; code: WorkerIdentityBatchErrorCode; row_index?: number } {
  const rawMessage = typeof error.message === "string" ? error.message.trim() : "";
  let message = rawMessage;
  let rowIndex: number | undefined;

  if (typeof error.details === "string" && error.details.trim().startsWith("{")) {
    try {
      const parsed: unknown = JSON.parse(error.details);
      if (isRecord(parsed)) {
        if (isNonNegativeSafeInt(parsed.row_index)) {
          rowIndex = parsed.row_index;
        }
        if (typeof parsed.code === "string" && parsed.code.trim().length > 0 && message.length === 0) {
          message = parsed.code.trim();
        }
      }
    } catch {
      // Ignore non-JSON PostgreSQL DETAIL strings.
    }
  }

  // Fallback for inline row error conventions like `ROW_ERROR:<idx>:<CODE>` or `<CODE>:row_index=<idx>`.
  const rowPrefixMatch = /^ROW_ERROR:(\d+):([A-Z0-9_]+)$/.exec(rawMessage);
  const rowSuffixMatch = /^([A-Z0-9_]+):(?:row|row_index)=(\d+)$/.exec(rawMessage);
  if (rowPrefixMatch) {
    rowIndex = Number(rowPrefixMatch[1]);
    message = rowPrefixMatch[2];
  } else if (rowSuffixMatch) {
    message = rowSuffixMatch[1];
    rowIndex = Number(rowSuffixMatch[2]);
  }

  if (message === "IDEMPOTENCY_CONFLICT") {
    return { status: 409, code: "IDEMPOTENCY_CONFLICT" };
  }
  if (message === "BATCH_SIZE_INVALID" || message === "BATCH_ROW_LIMIT_EXCEEDED") {
    return { status: 400, code: message };
  }
  if (
    message === "BATCH_PREVIEW_PAYLOAD_INVALID" ||
    message === "BATCH_COMMIT_PAYLOAD_INVALID" ||
    message === "BATCH_ROWS_INVALID" ||
    message === "BATCH_ROW_INVALID"
  ) {
    return {
      status: 400,
      code: message,
      ...(rowIndex !== undefined ? { row_index: rowIndex } : {}),
    };
  }

  const classified = classifyWorkerIdentityRpcError({ code: error.code, message });
  return {
    status: classified.status,
    code: classified.code,
    ...(rowIndex !== undefined ? { row_index: rowIndex } : {}),
  };
}
