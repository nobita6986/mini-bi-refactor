/**
 * Intake batches read + pending-confirmation cancel contract.
 *
 * Pure validator + projection: no I/O, no session access, no DB calls.
 * Authority (uploader or Full Admin for PENDING cancel; own/assigned-project/all-admin for read)
 * is strictly enforced inside PostgreSQL SECURITY DEFINER RPCs.
 */
import { isSubmissionState, type SubmissionState } from "./submission-transition-contract.ts";

export const INTAKE_BATCH_SCOPES = ["own", "all"] as const;
export type IntakeBatchScope = (typeof INTAKE_BATCH_SCOPES)[number];

export const INTAKE_BATCH_DEFAULT_PAGE_SIZE = 25;
export const INTAKE_BATCH_MAX_PAGE_SIZE = 50;

export const INTAKE_BATCH_LIST_QUERY_KEYS = [
  "scope",
  "only_pending",
  "search",
  "page_size",
  "cursor",
] as const;

const CURSOR = /^[0-9]{20}:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PAGE_SIZE_TEXT = /^[1-9][0-9]{0,2}$/;
const ISO_DATE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;
const CONTROL_CHARS = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const keys = Object.keys(value);
  return keys.length === expected.length && expected.every((key) => Object.hasOwn(value, key));
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isTimestampString(value: unknown): value is string {
  return typeof value === "string" && value.length >= 10 && !Number.isNaN(Date.parse(value));
}

export type IntakeBatchListQuery = {
  scope: IntakeBatchScope;
  only_pending: boolean;
  search: string | null;
  page_size: number;
  cursor: string | null;
};

export function projectIntakeBatchListQuery(
  searchParams: URLSearchParams,
): { ok: true; value: IntakeBatchListQuery } | { ok: false; code: "INTAKE_BATCH_QUERY_INVALID" } {
  const INVALID = { ok: false, code: "INTAKE_BATCH_QUERY_INVALID" } as const;
  const seen = new Set<string>();
  const allowed = new Set<string>(INTAKE_BATCH_LIST_QUERY_KEYS);
  for (const key of searchParams.keys()) {
    if (!allowed.has(key) || seen.has(key)) return INVALID;
    seen.add(key);
  }

  const rawScope = searchParams.get("scope") ?? "own";
  if (!(INTAKE_BATCH_SCOPES as readonly string[]).includes(rawScope)) return INVALID;

  const rawOnlyPending = searchParams.get("only_pending");
  if (rawOnlyPending !== null && rawOnlyPending !== "true" && rawOnlyPending !== "false") {
    return INVALID;
  }

  const rawSearch = searchParams.get("search");
  let search: string | null = null;
  if (rawSearch !== null) {
    const trimmed = rawSearch.trim();
    if (trimmed.length > 100 || CONTROL_CHARS.test(trimmed)) return INVALID;
    search = trimmed.length > 0 ? trimmed : null;
  }

  const rawSize = searchParams.get("page_size");
  let pageSize = INTAKE_BATCH_DEFAULT_PAGE_SIZE;
  if (rawSize !== null) {
    if (!PAGE_SIZE_TEXT.test(rawSize)) return INVALID;
    pageSize = Number.parseInt(rawSize, 10);
    if (pageSize < 1 || pageSize > INTAKE_BATCH_MAX_PAGE_SIZE) return INVALID;
  }

  const rawCursor = searchParams.get("cursor");
  if (rawCursor !== null && !CURSOR.test(rawCursor)) return INVALID;

  return {
    ok: true,
    value: {
      scope: rawScope as IntakeBatchScope,
      only_pending: rawOnlyPending === "true",
      search,
      page_size: pageSize,
      cursor: rawCursor,
    },
  };
}

export type IntakeBatchListItem = {
  submission_id: string;
  state: SubmissionState;
  version: number;
  created_at: string;
  updated_at: string;
  submitted_at: string | null;
  creator_user_id: string;
  creator_display_name: string;
  project_scoped: boolean;
  total_entry_count: number;
  active_entry_count: number;
  pending_confirmation_count: number;
  voided_entry_count: number;
  project_names: string[];
  sample_worker_names: string[];
  can_cancel_pending: boolean;
  allowed_transitions: SubmissionState[];
};

export type IntakeBatchListPage = {
  items: IntakeBatchListItem[];
  scope: IntakeBatchScope;
  is_full_admin: boolean;
  page_size: number;
  has_more: boolean;
  next_cursor: string | null;
};

const LIST_ITEM_KEYS = [
  "submission_id",
  "state",
  "version",
  "created_at",
  "updated_at",
  "submitted_at",
  "creator_user_id",
  "creator_display_name",
  "project_scoped",
  "total_entry_count",
  "active_entry_count",
  "pending_confirmation_count",
  "voided_entry_count",
  "project_names",
  "sample_worker_names",
  "can_cancel_pending",
  "allowed_transitions",
] as const;

const LIST_PAGE_KEYS = [
  "items",
  "scope",
  "is_full_admin",
  "page_size",
  "has_more",
  "next_cursor",
] as const;

function projectStringArray(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") return null;
    out.push(item);
  }
  return out;
}

export function projectIntakeBatchListItem(value: unknown): IntakeBatchListItem | null {
  if (!isRecord(value) || !hasExactKeys(value, LIST_ITEM_KEYS)) return null;
  if (typeof value.submission_id !== "string" || !UUID.test(value.submission_id)) return null;
  if (!isSubmissionState(value.state)) return null;
  if (typeof value.version !== "number" || !Number.isSafeInteger(value.version) || value.version < 1) {
    return null;
  }
  if (!isTimestampString(value.created_at) || !isTimestampString(value.updated_at)) return null;
  if (value.submitted_at !== null && !isTimestampString(value.submitted_at)) return null;
  if (typeof value.creator_user_id !== "string" || !UUID.test(value.creator_user_id)) return null;
  if (typeof value.creator_display_name !== "string" || value.creator_display_name.trim().length < 1) {
    return null;
  }
  if (typeof value.project_scoped !== "boolean") return null;
  if (!isNonNegativeInt(value.total_entry_count) ||
      !isNonNegativeInt(value.active_entry_count) ||
      !isNonNegativeInt(value.pending_confirmation_count) ||
      !isNonNegativeInt(value.voided_entry_count)) {
    return null;
  }
  if (typeof value.can_cancel_pending !== "boolean") return null;
  const projectNames = projectStringArray(value.project_names);
  const sampleWorkerNames = projectStringArray(value.sample_worker_names);
  if (projectNames === null || sampleWorkerNames === null) return null;
  if (!Array.isArray(value.allowed_transitions)) return null;
  const allowedTransitions: SubmissionState[] = [];
  for (const st of value.allowed_transitions) {
    if (!isSubmissionState(st)) return null;
    allowedTransitions.push(st);
  }

  return {
    submission_id: value.submission_id,
    state: value.state,
    version: value.version,
    created_at: value.created_at,
    updated_at: value.updated_at,
    submitted_at: value.submitted_at,
    creator_user_id: value.creator_user_id,
    creator_display_name: value.creator_display_name,
    project_scoped: value.project_scoped,
    total_entry_count: value.total_entry_count,
    active_entry_count: value.active_entry_count,
    pending_confirmation_count: value.pending_confirmation_count,
    voided_entry_count: value.voided_entry_count,
    project_names: projectNames,
    sample_worker_names: sampleWorkerNames,
    can_cancel_pending: value.can_cancel_pending,
    allowed_transitions: allowedTransitions,
  };
}

export function projectIntakeBatchListPage(
  value: unknown,
  expected: { page_size: number },
): IntakeBatchListPage | null {
  if (!isRecord(value) || !hasExactKeys(value, LIST_PAGE_KEYS)) return null;
  if (!(INTAKE_BATCH_SCOPES as readonly unknown[]).includes(value.scope)) return null;
  if (typeof value.is_full_admin !== "boolean") return null;
  if (typeof value.page_size !== "number" || value.page_size !== expected.page_size) return null;
  if (typeof value.has_more !== "boolean") return null;
  if (value.next_cursor !== null &&
      (typeof value.next_cursor !== "string" || !CURSOR.test(value.next_cursor))) {
    return null;
  }
  if (value.has_more !== (value.next_cursor !== null)) return null;
  if (!Array.isArray(value.items) || value.items.length > expected.page_size) return null;

  const items: IntakeBatchListItem[] = [];
  for (const raw of value.items) {
    const item = projectIntakeBatchListItem(raw);
    if (item === null) return null;
    items.push(item);
  }

  return {
    items,
    scope: value.scope as IntakeBatchScope,
    is_full_admin: value.is_full_admin,
    page_size: value.page_size,
    has_more: value.has_more,
    next_cursor: value.next_cursor,
  };
}

export type IntakeBatchEntryItem = {
  entry_id: string;
  employee_code: string;
  worker_id: string | null;
  worker_code: string | null;
  worker_profile_voided: boolean;
  display_name: string;
  cccd_masked: string | null;
  project_id: string;
  project_display: string;
  first_work_date: string | null;
  labor_type: string;
  labor_type_display: string;
  recruiter_id: string;
  recruiter_display: string;
  provider_type: "hrp" | "vendor";
  collaborator_display_name: string | null;
  vendor_display_name: string | null;
  employment_status: "ON" | "OFF" | "UNCONFIRMED" | null;
  intake_confirmation_status: "PENDING" | "CONFIRMED" | null;
  assignment_kind: "STANDARD" | "TEMPORARY_LOAN" | null;
  loan_home_project_name: string | null;
  voided_at: string | null;
  voided_by_display_name: string | null;
  void_reason_text: string | null;
  can_cancel_pending_entry: boolean;
};

export type IntakeBatchDetail = {
  submission_id: string;
  state: SubmissionState;
  version: number;
  created_at: string;
  updated_at: string;
  submitted_at: string | null;
  creator_user_id: string;
  creator_display_name: string;
  project_scoped: boolean;
  total_entry_count: number;
  active_entry_count: number;
  pending_confirmation_count: number;
  voided_entry_count: number;
  can_cancel_pending: boolean;
  entries: IntakeBatchEntryItem[];
};

const DETAIL_KEYS = [
  "submission_id",
  "state",
  "version",
  "created_at",
  "updated_at",
  "submitted_at",
  "creator_user_id",
  "creator_display_name",
  "project_scoped",
  "total_entry_count",
  "active_entry_count",
  "pending_confirmation_count",
  "voided_entry_count",
  "can_cancel_pending",
  "entries",
] as const;

const ENTRY_KEYS = [
  "entry_id",
  "employee_code",
  "worker_id",
  "worker_code",
  "worker_profile_voided",
  "display_name",
  "cccd_masked",
  "project_id",
  "project_display",
  "first_work_date",
  "labor_type",
  "labor_type_display",
  "recruiter_id",
  "recruiter_display",
  "provider_type",
  "collaborator_display_name",
  "vendor_display_name",
  "employment_status",
  "intake_confirmation_status",
  "assignment_kind",
  "loan_home_project_name",
  "voided_at",
  "voided_by_display_name",
  "void_reason_text",
  "can_cancel_pending_entry",
] as const;

function projectBatchEntryItem(value: unknown): IntakeBatchEntryItem | null {
  if (!isRecord(value) || !hasExactKeys(value, ENTRY_KEYS)) return null;
  if (typeof value.entry_id !== "string" || !UUID.test(value.entry_id)) return null;
  if (typeof value.employee_code !== "string" || value.employee_code.length < 1) return null;
  if (value.worker_id !== null && (typeof value.worker_id !== "string" || !UUID.test(value.worker_id))) {
    return null;
  }
  if (value.worker_code !== null && typeof value.worker_code !== "string") return null;
  if (typeof value.worker_profile_voided !== "boolean") return null;
  if (typeof value.display_name !== "string" || value.display_name.trim().length < 1) return null;
  if (value.cccd_masked !== null && typeof value.cccd_masked !== "string") return null;
  if (typeof value.project_id !== "string" || value.project_id.length < 1) return null;
  if (typeof value.project_display !== "string" || value.project_display.length < 1) return null;
  if (value.first_work_date !== null &&
      (typeof value.first_work_date !== "string" || !ISO_DATE.test(value.first_work_date))) {
    return null;
  }
  if (typeof value.labor_type !== "string" || typeof value.labor_type_display !== "string") return null;
  if (typeof value.recruiter_id !== "string" || !UUID.test(value.recruiter_id)) return null;
  if (typeof value.recruiter_display !== "string" || value.recruiter_display.length < 1) return null;
  if (value.provider_type !== "hrp" && value.provider_type !== "vendor") return null;
  if (value.collaborator_display_name !== null && typeof value.collaborator_display_name !== "string") {
    return null;
  }
  if (value.vendor_display_name !== null && typeof value.vendor_display_name !== "string") {
    return null;
  }
  if (value.employment_status !== null &&
      value.employment_status !== "ON" &&
      value.employment_status !== "OFF" &&
      value.employment_status !== "UNCONFIRMED") {
    return null;
  }
  if (value.intake_confirmation_status !== null &&
      value.intake_confirmation_status !== "PENDING" &&
      value.intake_confirmation_status !== "CONFIRMED") {
    return null;
  }
  if (value.assignment_kind !== null &&
      value.assignment_kind !== "STANDARD" &&
      value.assignment_kind !== "TEMPORARY_LOAN") {
    return null;
  }
  if (value.loan_home_project_name !== null && typeof value.loan_home_project_name !== "string") {
    return null;
  }
  if (value.voided_at !== null && !isTimestampString(value.voided_at)) return null;
  if (value.voided_by_display_name !== null && typeof value.voided_by_display_name !== "string") {
    return null;
  }
  if (value.void_reason_text !== null && typeof value.void_reason_text !== "string") {
    return null;
  }
  if (typeof value.can_cancel_pending_entry !== "boolean") return null;

  return {
    entry_id: value.entry_id,
    employee_code: value.employee_code,
    worker_id: value.worker_id,
    worker_code: value.worker_code,
    worker_profile_voided: value.worker_profile_voided,
    display_name: value.display_name,
    cccd_masked: value.cccd_masked,
    project_id: value.project_id,
    project_display: value.project_display,
    first_work_date: value.first_work_date,
    labor_type: value.labor_type,
    labor_type_display: value.labor_type_display,
    recruiter_id: value.recruiter_id,
    recruiter_display: value.recruiter_display,
    provider_type: value.provider_type,
    collaborator_display_name: value.collaborator_display_name,
    vendor_display_name: value.vendor_display_name,
    employment_status: value.employment_status,
    intake_confirmation_status: value.intake_confirmation_status,
    assignment_kind: value.assignment_kind,
    loan_home_project_name: value.loan_home_project_name,
    voided_at: value.voided_at,
    voided_by_display_name: value.voided_by_display_name,
    void_reason_text: value.void_reason_text,
    can_cancel_pending_entry: value.can_cancel_pending_entry,
  };
}

export function projectIntakeBatchDetail(
  value: unknown,
  expected: { submission_id: string },
): IntakeBatchDetail | null {
  if (!isRecord(value) || !hasExactKeys(value, DETAIL_KEYS)) return null;
  if (typeof value.submission_id !== "string" ||
      value.submission_id.toLowerCase() !== expected.submission_id.toLowerCase()) {
    return null;
  }
  if (!isSubmissionState(value.state)) return null;
  if (typeof value.version !== "number" || !Number.isSafeInteger(value.version) || value.version < 1) {
    return null;
  }
  if (!isTimestampString(value.created_at) || !isTimestampString(value.updated_at)) return null;
  if (value.submitted_at !== null && !isTimestampString(value.submitted_at)) return null;
  if (typeof value.creator_user_id !== "string" || !UUID.test(value.creator_user_id)) return null;
  if (typeof value.creator_display_name !== "string" || value.creator_display_name.trim().length < 1) {
    return null;
  }
  if (typeof value.project_scoped !== "boolean") return null;
  if (!isNonNegativeInt(value.total_entry_count) ||
      !isNonNegativeInt(value.active_entry_count) ||
      !isNonNegativeInt(value.pending_confirmation_count) ||
      !isNonNegativeInt(value.voided_entry_count)) {
    return null;
  }
  if (typeof value.can_cancel_pending !== "boolean") return null;
  if (!Array.isArray(value.entries)) return null;

  const entries: IntakeBatchEntryItem[] = [];
  for (const raw of value.entries) {
    const entry = projectBatchEntryItem(raw);
    if (entry === null) return null;
    entries.push(entry);
  }

  return {
    submission_id: value.submission_id,
    state: value.state,
    version: value.version,
    created_at: value.created_at,
    updated_at: value.updated_at,
    submitted_at: value.submitted_at,
    creator_user_id: value.creator_user_id,
    creator_display_name: value.creator_display_name,
    project_scoped: value.project_scoped,
    total_entry_count: value.total_entry_count,
    active_entry_count: value.active_entry_count,
    pending_confirmation_count: value.pending_confirmation_count,
    voided_entry_count: value.voided_entry_count,
    can_cancel_pending: value.can_cancel_pending,
    entries,
  };
}

export type CancelPendingIntakeRequest = {
  entry_id: string | null;
  reason: string;
  idempotency_key: string;
};

export function projectCancelPendingIntakeRequest(
  value: unknown,
):
  | { ok: true; value: CancelPendingIntakeRequest }
  | { ok: false; code: "INTAKE_CANCEL_PAYLOAD_INVALID" | "INTAKE_CANCEL_REASON_INVALID" | "IDEMPOTENCY_KEY_INVALID" } {
  if (!isRecord(value)) return { ok: false, code: "INTAKE_CANCEL_PAYLOAD_INVALID" };
  const allowedKeys = new Set(["entry_id", "reason", "idempotency_key"]);
  const keys = Object.keys(value);
  if (keys.some((key) => !allowedKeys.has(key))) {
    return { ok: false, code: "INTAKE_CANCEL_PAYLOAD_INVALID" };
  }

  let entryId: string | null = null;
  if (Object.hasOwn(value, "entry_id") && value.entry_id !== null && value.entry_id !== undefined) {
    if (typeof value.entry_id !== "string" || !UUID.test(value.entry_id)) {
      return { ok: false, code: "INTAKE_CANCEL_PAYLOAD_INVALID" };
    }
    entryId = value.entry_id;
  }

  if (typeof value.reason !== "string") {
    return { ok: false, code: "INTAKE_CANCEL_REASON_INVALID" };
  }
  const reason = value.reason.trim();
  if (reason.length < 3 || reason.length > 2000 || CONTROL_CHARS.test(reason)) {
    return { ok: false, code: "INTAKE_CANCEL_REASON_INVALID" };
  }

  if (typeof value.idempotency_key !== "string") {
    return { ok: false, code: "IDEMPOTENCY_KEY_INVALID" };
  }
  const idempotencyKey = value.idempotency_key.trim();
  if (idempotencyKey.length < 1 || idempotencyKey.length > 128 || CONTROL_CHARS.test(idempotencyKey)) {
    return { ok: false, code: "IDEMPOTENCY_KEY_INVALID" };
  }

  return {
    ok: true,
    value: {
      entry_id: entryId,
      reason,
      idempotency_key: idempotencyKey,
    },
  };
}

export type CancelPendingIntakeResult = {
  ok: true;
  replayed: boolean;
  submission_id: string;
  cancelled_entry_ids: string[];
  cancelled_count: number;
  remaining_pending_count: number;
  archived_profile_count: number;
  reverted_profile_count: number;
};

const CANCEL_RESULT_KEYS = [
  "ok",
  "replayed",
  "submission_id",
  "cancelled_entry_ids",
  "cancelled_count",
  "remaining_pending_count",
  "archived_profile_count",
  "reverted_profile_count",
] as const;

export function projectCancelPendingIntakeResult(
  value: unknown,
  expected: { submission_id: string },
): CancelPendingIntakeResult | null {
  if (!isRecord(value) || !hasExactKeys(value, CANCEL_RESULT_KEYS)) return null;
  if (value.ok !== true || typeof value.replayed !== "boolean") return null;
  if (typeof value.submission_id !== "string" ||
      value.submission_id.toLowerCase() !== expected.submission_id.toLowerCase()) {
    return null;
  }
  if (!Array.isArray(value.cancelled_entry_ids)) return null;
  const cancelledIds: string[] = [];
  for (const id of value.cancelled_entry_ids) {
    if (typeof id !== "string" || !UUID.test(id)) return null;
    cancelledIds.push(id);
  }
  if (!isNonNegativeInt(value.cancelled_count) ||
      !isNonNegativeInt(value.remaining_pending_count) ||
      !isNonNegativeInt(value.archived_profile_count) ||
      !isNonNegativeInt(value.reverted_profile_count)) {
    return null;
  }

  return {
    ok: true,
    replayed: value.replayed,
    submission_id: value.submission_id,
    cancelled_entry_ids: cancelledIds,
    cancelled_count: value.cancelled_count,
    remaining_pending_count: value.remaining_pending_count,
    archived_profile_count: value.archived_profile_count,
    reverted_profile_count: value.reverted_profile_count,
  };
}
