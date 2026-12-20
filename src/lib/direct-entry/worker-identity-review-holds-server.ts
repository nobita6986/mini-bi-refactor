import "server-only";

import { checkSameOriginRequest } from "../ai/gateway/http-guards.mjs";
import { isRealCalendarDate } from "../analytics/identity/identity-shared.mjs";
import type { DirectEntrySessionResult } from "../auth/direct-entry-session-core.ts";
import { validateClientBusinessPayload } from "../auth/direct-entry-v2.ts";
import { failJson, isUuid, noStoreJson } from "../http/direct-entry-api-guard.ts";
import {
  classifyWorkerIdentityRpcError,
  type WorkerIntakeConfirmationStatus,
} from "./worker-identity-contract.ts";

export type WorkerIdentityReviewHoldRpc = (
  name: string,
  args: Record<string, unknown>,
) => Promise<{
  data: unknown;
  error: { code?: string; message?: string } | null;
}>;

export type WorkerIdentityReviewHoldsApiDependencies = {
  resolveSession(): Promise<DirectEntrySessionResult>;
  rpc?: WorkerIdentityReviewHoldRpc;
};

export const WORKER_REVIEW_HOLD_STATUS_FILTERS = ["OPEN", "RESOLVED", "ALL"] as const;
export type WorkerReviewHoldStatusFilter = (typeof WORKER_REVIEW_HOLD_STATUS_FILTERS)[number];

export const WORKER_REVIEW_HOLD_RESOLUTIONS = [
  "ASSIGN_SOURCE",
  "RECONCILE_MERGE",
  "RESOLVED",
  "CONFIRMED_TARGET",
  "KEPT_PENDING",
  "MERGED",
  "DISMISSED",
] as const;
export type WorkerReviewHoldResolution = (typeof WORKER_REVIEW_HOLD_RESOLUTIONS)[number];

export const WORKER_REVIEW_HOLD_PROFILE_MODES = ["CREATE_NEW", "USE_EXISTING"] as const;
export type WorkerReviewHoldProfileMode = (typeof WORKER_REVIEW_HOLD_PROFILE_MODES)[number];

export type WorkerReviewHoldFieldCandidate = {
  value: string | null;
  last_modified_at: string | null;
  selected: boolean;
};

export type WorkerReviewHoldFieldProvenance = {
  source_kind?: string | null;
  source_entry_id?: string | null;
  source_employee_code?: string | null;
  chosen_at?: string | null;
  first_work_date?: string | null;
  entry_created_at?: string | null;
  value: string | null;
};

export type WorkerReviewHoldSourceEntry = {
  entry_id: string;
  entry_version?: number | null;
  submission_id?: string | null;
  employee_code: string | null;
  project_id: string | null;
  project_name: string | null;
  first_work_date: string | null;
  leave_date?: string | null;
  intake_confirmation_status?: WorkerIntakeConfirmationStatus | null;
  created_by_display_name?: string | null;
  recruiter_display_name?: string | null;
  created_at?: string | null;
  latest_status: string | null;
  voided: boolean;
  would_create_cycle?: boolean;
  display_name?: string | null;
  date_of_birth?: string | null;
  gender?: string | null;
  phone?: string | null;
  address?: string | null;
  national_id_issued_at?: string | null;
  national_id_issued_place?: string | null;
  worker_id?: string | null;
  field_candidates?: Record<string, WorkerReviewHoldFieldCandidate>;
};

export type WorkerReviewHoldItem = {
  hold_id: string;
  hold_status: "OPEN" | "RESOLVED";
  hold_reason: string;
  national_id: string | null;
  national_id_masked: string | null;
  cccd_ref: string | null;
  worker_id: string | null;
  worker_code: string | null;
  worker_display_name: string | null;
  existing_canonical_worker_id?: string | null;
  existing_canonical_worker_code?: string | null;
  target_entry_id: string | null;
  target_submission_id?: string | null;
  target_employee_code: string | null;
  target_project_id: string | null;
  target_project_name: string | null;
  target_first_work_date?: string | null;
  target_created_by_display_name?: string | null;
  target_recruiter_display_name?: string | null;
  target_intake_confirmation_status: WorkerIntakeConfirmationStatus | null;
  target_transfer_source_entry_id?: string | null;
  other_open_holds_for_worker_count?: number;
  source_entry_ids: string[];
  source_entries: WorkerReviewHoldSourceEntry[];
  proposed_fields?: Record<string, string | null>;
  proposed_field_provenance?: Record<string, WorkerReviewHoldFieldProvenance>;
  active_cross_project_on_count: number;
  active_source_on_count?: number;
  off_source_count?: number;
  unconfirmed_source_count?: number;
  can_confirm_target_now: boolean;
  source_reconciliation_ids: string[];
  resolved_worker_id: string | null;
  resolved_by_user_id: string | null;
  resolved_by_display_name: string | null;
  resolved_at: string | null;
  resolution_note: string | null;
  created_at: string;
  updated_at: string;
};

export type WorkerReviewHoldReconcileMergeResult = {
  hold_id: string;
  hold_status: "OPEN" | "RESOLVED";
  hold_reason: string;
  resolution: "RECONCILE_MERGE";
  resolution_note: string | null;
  resolved_by_user_id: string | null;
  resolved_at: string | null;
  worker_id: string;
  worker_code: string;
  created_profile: boolean;
  attached_entry_ids: string[];
  attached_count: number;
  aliases_created_count: number;
  remaining_entry_ids?: string[];
  remaining_count?: number;
  account_links_created_count?: number;
  field_provenance?: Record<string, WorkerReviewHoldFieldProvenance>;
};

export type WorkerReviewHoldResolveResult =
  | {
      hold_id: string;
      hold_status: "OPEN" | "RESOLVED";
      hold_reason: string;
      resolution: Exclude<WorkerReviewHoldResolution, "RECONCILE_MERGE">;
      resolution_note: string | null;
      resolved_by_user_id: string | null;
      resolved_at: string | null;
      target_entry_id: string | null;
      target_entry_confirmed: boolean;
      target_intake_confirmation_status: WorkerIntakeConfirmationStatus | null;
      target_intake_confirmed_at: string | null;
      assigned_source_entry_id: string | null;
      source_current_status: string | null;
      notifications_enqueued_count?: number;
    }
  | WorkerReviewHoldReconcileMergeResult;

export type WorkerReviewHoldsAutoMergeEligibleItem = {
  hold_id: string;
  hold_reason: string;
  cccd_masked: string | null;
  cccd_ref: string | null;
  profile_mode: WorkerReviewHoldProfileMode;
  existing_worker_id: string | null;
  existing_worker_code: string | null;
  unlinked_entry_count: number;
  active_entry_count: number;
};

export type WorkerReviewHoldsAutoMergeMergedItem = {
  hold_id: string;
  hold_reason: string;
  cccd_masked: string | null;
  cccd_ref: string | null;
  profile_mode: WorkerReviewHoldProfileMode;
  created_profile: boolean;
  worker_id: string;
  worker_code: string;
  attached_count: number;
  aliases_created_count: number;
  account_links_created_count: number;
};

export type WorkerReviewHoldsAutoMergeSkippedItem = {
  hold_id: string;
  hold_reason: string;
  cccd_masked: string | null;
  cccd_ref: string | null;
  reason: string;
  acct_reason: string | null;
};

export type WorkerReviewHoldsAutoMergeResult = {
  ok: true;
  dry_run: boolean;
  total_open_legacy_holds: number;
  transfer_holds_untouched_count: number;
  eligible_count: number;
  needs_manual_count: number;
  merged_count: number;
  created_profiles_count: number;
  reused_profiles_count: number;
  attached_entries_count: number;
  account_links_created_count: number;
  skipped_count: number;
  remaining_open_holds_count: number;
  remaining_by_reason: Record<string, number>;
  eligible_items: WorkerReviewHoldsAutoMergeEligibleItem[];
  merged_items: WorkerReviewHoldsAutoMergeMergedItem[];
  skipped_items: WorkerReviewHoldsAutoMergeSkippedItem[];
};

const MAX_JSON_BODY_BYTES = 16 * 1024;
const DEFAULT_LIST_LIMIT = 50;
const MAX_LIMIT = 100;
const MAX_RECONCILE_ENTRY_IDS = 100;
const LIMIT_TEXT_RE = /^[1-9][0-9]{0,2}$/;
const OFFSET_TEXT_RE = /^(?:0|[1-9][0-9]{0,6})$/;
const ISO_DATE_RE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;
const WORKER_CODE_RE = /^NLD-[0-9]{7,}$/;
const RESOLVE_ALLOWED_KEYS = new Set([
  "resolution",
  "note",
  "confirm_target_entry",
  "source_entry_id",
]);
const RECONCILE_MERGE_ALLOWED_KEYS = new Set([
  "resolution",
  "entry_ids",
  "profile_mode",
  "existing_worker_id",
  "display_name",
  "date_of_birth",
  "gender",
  "phone",
  "address",
  "national_id_issued_at",
  "national_id_issued_place",
  "note",
]);
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const REVIEW_HOLD_SOURCE_CYCLE_MESSAGE =
  "Không thể gắn đợt nguồn này vì sẽ tạo vòng phụ thuộc giữa các đợt chuyển dự án.";
const REVIEW_HOLD_LEGACY_UNRESOLVED_MESSAGE =
  "Không thể đóng phiếu khi vẫn còn đợt làm việc chưa gắn hồ sơ gốc (NLD-).";
const REVIEW_HOLD_ACCOUNT_CONFLICT_MESSAGE =
  "Không thể đóng phiếu đối chiếu vì tài khoản Cổng NLĐ đang có đợt làm việc đã xác minh thuộc hồ sơ NLĐ khác.";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function isNullableUuid(value: unknown): value is string | null {
  return value === null || isUuid(value);
}

function isUuidArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => isUuid(item));
}

function isNonNegativeSafeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isPositiveSafeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
}

function isNullableConfirmationStatus(
  value: unknown,
): value is WorkerIntakeConfirmationStatus | null {
  return value === null || value === "PENDING" || value === "CONFIRMED";
}

function createServiceRoleRpc(): WorkerIdentityReviewHoldRpc {
  const clientPromise = import("../supabase/server").then(({ createServiceSupabaseClient }) =>
    createServiceSupabaseClient(),
  );
  return async (name, args) => (await clientPromise).rpc(name as never, args as never);
}

function resolveRpc(rpc?: WorkerIdentityReviewHoldRpc): WorkerIdentityReviewHoldRpc {
  return rpc ?? createServiceRoleRpc();
}

async function readBoundedJson(
  request: Request,
  allowEmpty = false,
): Promise<{ ok: true; value: unknown; empty: boolean } | { ok: false; response: Response }> {
  const declaredLength = request.headers.get("content-length");
  if (declaredLength !== null) {
    const trimmed = declaredLength.trim();
    if (!/^\d+$/.test(trimmed)) {
      return { ok: false, response: failJson("INVALID_JSON", 400) };
    }
    const parsedLength = Number(trimmed);
    if (parsedLength > MAX_JSON_BODY_BYTES) {
      return { ok: false, response: failJson("PAYLOAD_TOO_LARGE", 400) };
    }
    if (parsedLength === 0 && allowEmpty) {
      return { ok: true, value: {}, empty: true };
    }
  }
  if (!request.body) {
    return allowEmpty
      ? { ok: true, value: {}, empty: true }
      : { ok: false, response: failJson("INVALID_JSON", 400) };
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_JSON_BODY_BYTES) {
        await reader.cancel();
        return { ok: false, response: failJson("PAYLOAD_TOO_LARGE", 400) };
      }
      chunks.push(value);
    }
    if (size === 0) {
      return allowEmpty
        ? { ok: true, value: {}, empty: true }
        : { ok: false, response: failJson("INVALID_JSON", 400) };
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    if (text.trim().length === 0 && allowEmpty) {
      return { ok: true, value: {}, empty: true };
    }
    return { ok: true, value: JSON.parse(text) as unknown, empty: false };
  } catch {
    return { ok: false, response: failJson("INVALID_JSON", 400) };
  } finally {
    reader.releaseLock();
  }
}

async function resolveStaffActor(
  action: string,
  resolveSession: () => Promise<DirectEntrySessionResult>,
): Promise<{ ok: true; app_user_id: string } | { ok: false; response: Response }> {
  let session: DirectEntrySessionResult;
  try {
    session = await resolveSession();
  } catch {
    console.error(`[direct-entry][worker-identity-review-holds] ${action} session unavailable`);
    return { ok: false, response: failJson("WORKER_IDENTITY_SERVICE_UNAVAILABLE", 503) };
  }
  if (!session.actor.ok) {
    return {
      ok: false,
      response:
        session.actor.reason === "UNAUTHENTICATED"
          ? failJson("UNAUTHENTICATED", 401)
          : failJson("ACTOR_NOT_AVAILABLE", 403),
    };
  }
  const actor = session.actor.actor;
  if (
    !actor ||
    actor.enabled === false ||
    actor.partner_account !== undefined ||
    actor.worker_account !== undefined ||
    !isUuid(actor.auth_subject) ||
    !isUuid(actor.app_user_id)
  ) {
    return { ok: false, response: failJson("ACTOR_NOT_AVAILABLE", 403) };
  }
  return { ok: true, app_user_id: actor.app_user_id };
}

function projectProposedFields(
  raw: unknown,
): Record<string, string | null> | null {
  if (!isRecord(raw)) return null;
  const out: Record<string, string | null> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!isNullableString(value)) return null;
    out[key] = value;
  }
  return out;
}

function projectFieldCandidates(
  raw: unknown,
): Record<string, WorkerReviewHoldFieldCandidate> | null {
  if (!isRecord(raw)) return null;
  const out: Record<string, WorkerReviewHoldFieldCandidate> = {};
  for (const [key, item] of Object.entries(raw)) {
    if (
      !isRecord(item) ||
      !isNullableString(item.value ?? null) ||
      !isNullableString(item.last_modified_at ?? null) ||
      typeof item.selected !== "boolean"
    ) {
      return null;
    }
    out[key] = {
      value: (item.value ?? null) as string | null,
      last_modified_at: (item.last_modified_at ?? null) as string | null,
      selected: item.selected,
    };
  }
  return out;
}

function projectFieldProvenance(
  raw: unknown,
): Record<string, WorkerReviewHoldFieldProvenance> | null {
  if (!isRecord(raw)) return null;
  const out: Record<string, WorkerReviewHoldFieldProvenance> = {};
  for (const [key, item] of Object.entries(raw)) {
    if (
      !isRecord(item) ||
      !isNullableString(item.value ?? null) ||
      (item.source_kind !== undefined && !isNullableString(item.source_kind)) ||
      (item.source_entry_id !== undefined && !isNullableUuid(item.source_entry_id)) ||
      (item.source_employee_code !== undefined && !isNullableString(item.source_employee_code)) ||
      (item.chosen_at !== undefined && !isNullableString(item.chosen_at)) ||
      (item.first_work_date !== undefined && !isNullableString(item.first_work_date)) ||
      (item.entry_created_at !== undefined && !isNullableString(item.entry_created_at))
    ) {
      return null;
    }
    out[key] = {
      value: (item.value ?? null) as string | null,
      ...(item.source_kind !== undefined ? { source_kind: item.source_kind } : {}),
      ...(item.source_entry_id !== undefined ? { source_entry_id: item.source_entry_id } : {}),
      ...(item.source_employee_code !== undefined
        ? { source_employee_code: item.source_employee_code }
        : {}),
      ...(item.chosen_at !== undefined ? { chosen_at: item.chosen_at } : {}),
      ...(item.first_work_date !== undefined ? { first_work_date: item.first_work_date } : {}),
      ...(item.entry_created_at !== undefined
        ? { entry_created_at: item.entry_created_at }
        : {}),
    };
  }
  return out;
}

function projectReviewHoldSourceEntries(raw: unknown): WorkerReviewHoldSourceEntry[] | null {
  if (!Array.isArray(raw)) return null;
  const out: WorkerReviewHoldSourceEntry[] = [];
  for (const item of raw) {
    if (
      !isRecord(item) ||
      !isUuid(item.entry_id) ||
      (item.entry_version !== undefined &&
        item.entry_version !== null &&
        !isNonNegativeSafeInt(item.entry_version)) ||
      (item.submission_id !== undefined && !isNullableUuid(item.submission_id)) ||
      !isNullableString(item.employee_code ?? null) ||
      !isNullableString(item.project_id ?? null) ||
      !isNullableString(item.project_name ?? null) ||
      !isNullableString(item.first_work_date ?? null) ||
      (item.leave_date !== undefined && !isNullableString(item.leave_date)) ||
      (item.intake_confirmation_status !== undefined &&
        !isNullableConfirmationStatus(item.intake_confirmation_status)) ||
      (item.created_by_display_name !== undefined &&
        !isNullableString(item.created_by_display_name)) ||
      (item.recruiter_display_name !== undefined &&
        !isNullableString(item.recruiter_display_name)) ||
      (item.created_at !== undefined && !isNullableString(item.created_at)) ||
      !isNullableString(item.latest_status ?? null) ||
      typeof item.voided !== "boolean" ||
      (item.would_create_cycle !== undefined && typeof item.would_create_cycle !== "boolean") ||
      (item.display_name !== undefined && !isNullableString(item.display_name)) ||
      (item.date_of_birth !== undefined && !isNullableString(item.date_of_birth)) ||
      (item.gender !== undefined && !isNullableString(item.gender)) ||
      (item.phone !== undefined && !isNullableString(item.phone)) ||
      (item.address !== undefined && !isNullableString(item.address)) ||
      (item.national_id_issued_at !== undefined && !isNullableString(item.national_id_issued_at)) ||
      (item.national_id_issued_place !== undefined && !isNullableString(item.national_id_issued_place)) ||
      (item.worker_id !== undefined && !isNullableUuid(item.worker_id))
    ) {
      return null;
    }
    const fieldCandidates =
      item.field_candidates !== undefined
        ? projectFieldCandidates(item.field_candidates)
        : undefined;
    if (item.field_candidates !== undefined && fieldCandidates === null) {
      return null;
    }
    out.push({
      entry_id: item.entry_id,
      ...(item.entry_version !== undefined
        ? { entry_version: (item.entry_version ?? null) as number | null }
        : {}),
      ...(item.submission_id !== undefined
        ? { submission_id: (item.submission_id ?? null) as string | null }
        : {}),
      employee_code: (item.employee_code ?? null) as string | null,
      project_id: (item.project_id ?? null) as string | null,
      project_name: (item.project_name ?? null) as string | null,
      first_work_date: (item.first_work_date ?? null) as string | null,
      ...(item.leave_date !== undefined ? { leave_date: item.leave_date } : {}),
      ...(item.intake_confirmation_status !== undefined
        ? { intake_confirmation_status: item.intake_confirmation_status }
        : {}),
      ...(item.created_by_display_name !== undefined
        ? { created_by_display_name: item.created_by_display_name }
        : {}),
      ...(item.recruiter_display_name !== undefined
        ? { recruiter_display_name: item.recruiter_display_name }
        : {}),
      ...(item.created_at !== undefined ? { created_at: item.created_at } : {}),
      latest_status: (item.latest_status ?? null) as string | null,
      voided: item.voided,
      ...(item.would_create_cycle !== undefined
        ? { would_create_cycle: item.would_create_cycle }
        : {}),
      ...(item.display_name !== undefined ? { display_name: item.display_name } : {}),
      ...(item.date_of_birth !== undefined ? { date_of_birth: item.date_of_birth } : {}),
      ...(item.gender !== undefined ? { gender: item.gender } : {}),
      ...(item.phone !== undefined ? { phone: item.phone } : {}),
      ...(item.address !== undefined ? { address: item.address } : {}),
      ...(item.national_id_issued_at !== undefined
        ? { national_id_issued_at: item.national_id_issued_at }
        : {}),
      ...(item.national_id_issued_place !== undefined
        ? { national_id_issued_place: item.national_id_issued_place }
        : {}),
      ...(item.worker_id !== undefined ? { worker_id: item.worker_id } : {}),
      ...(fieldCandidates ? { field_candidates: fieldCandidates } : {}),
    });
  }
  return out;
}

function projectReviewHoldItem(raw: unknown): WorkerReviewHoldItem | null {
  if (!isRecord(raw)) return null;
  const sourceEntries = projectReviewHoldSourceEntries(raw.source_entries);
  const proposedFields =
    raw.proposed_fields !== undefined ? projectProposedFields(raw.proposed_fields) : undefined;
  const proposedProvenance =
    raw.proposed_field_provenance !== undefined
      ? projectFieldProvenance(raw.proposed_field_provenance)
      : undefined;
  if (
    !isUuid(raw.hold_id) ||
    (raw.hold_status !== "OPEN" && raw.hold_status !== "RESOLVED") ||
    typeof raw.hold_reason !== "string" ||
    raw.hold_reason.trim().length === 0 ||
    !isNullableString(raw.national_id ?? null) ||
    !isNullableString(raw.national_id_masked ?? null) ||
    !isNullableString(raw.cccd_ref ?? null) ||
    !isNullableUuid(raw.worker_id ?? null) ||
    (raw.worker_code !== null &&
      raw.worker_code !== undefined &&
      (typeof raw.worker_code !== "string" || !WORKER_CODE_RE.test(raw.worker_code))) ||
    !isNullableString(raw.worker_display_name ?? null) ||
    (raw.existing_canonical_worker_id !== undefined &&
      !isNullableUuid(raw.existing_canonical_worker_id)) ||
    (raw.existing_canonical_worker_code !== undefined &&
      raw.existing_canonical_worker_code !== null &&
      (typeof raw.existing_canonical_worker_code !== "string" ||
        !WORKER_CODE_RE.test(raw.existing_canonical_worker_code))) ||
    !isNullableUuid(raw.target_entry_id ?? null) ||
    (raw.target_submission_id !== undefined && !isNullableUuid(raw.target_submission_id)) ||
    !isNullableString(raw.target_employee_code ?? null) ||
    !isNullableString(raw.target_project_id ?? null) ||
    !isNullableString(raw.target_project_name ?? null) ||
    (raw.target_first_work_date !== undefined && !isNullableString(raw.target_first_work_date)) ||
    (raw.target_created_by_display_name !== undefined &&
      !isNullableString(raw.target_created_by_display_name)) ||
    (raw.target_recruiter_display_name !== undefined &&
      !isNullableString(raw.target_recruiter_display_name)) ||
    !isNullableConfirmationStatus(raw.target_intake_confirmation_status ?? null) ||
    (raw.target_transfer_source_entry_id !== undefined &&
      !isNullableUuid(raw.target_transfer_source_entry_id)) ||
    (raw.other_open_holds_for_worker_count !== undefined &&
      !isNonNegativeSafeInt(raw.other_open_holds_for_worker_count)) ||
    !isUuidArray(raw.source_entry_ids) ||
    sourceEntries === null ||
    (raw.proposed_fields !== undefined && proposedFields === null) ||
    (raw.proposed_field_provenance !== undefined && proposedProvenance === null) ||
    !isNonNegativeSafeInt(raw.active_cross_project_on_count) ||
    (raw.active_source_on_count !== undefined && !isNonNegativeSafeInt(raw.active_source_on_count)) ||
    (raw.off_source_count !== undefined && !isNonNegativeSafeInt(raw.off_source_count)) ||
    (raw.unconfirmed_source_count !== undefined &&
      !isNonNegativeSafeInt(raw.unconfirmed_source_count)) ||
    typeof raw.can_confirm_target_now !== "boolean" ||
    !isUuidArray(raw.source_reconciliation_ids) ||
    !isNullableUuid(raw.resolved_worker_id ?? null) ||
    !isNullableUuid(raw.resolved_by_user_id ?? null) ||
    !isNullableString(raw.resolved_by_display_name ?? null) ||
    !isNullableString(raw.resolved_at ?? null) ||
    !isNullableString(raw.resolution_note ?? null) ||
    typeof raw.created_at !== "string" ||
    typeof raw.updated_at !== "string"
  ) {
    return null;
  }
  return {
    hold_id: raw.hold_id,
    hold_status: raw.hold_status,
    hold_reason: raw.hold_reason,
    national_id: (raw.national_id ?? null) as string | null,
    national_id_masked: (raw.national_id_masked ?? null) as string | null,
    cccd_ref: (raw.cccd_ref ?? null) as string | null,
    worker_id: (raw.worker_id ?? null) as string | null,
    worker_code: (raw.worker_code ?? null) as string | null,
    worker_display_name: (raw.worker_display_name ?? null) as string | null,
    ...(raw.existing_canonical_worker_id !== undefined
      ? { existing_canonical_worker_id: raw.existing_canonical_worker_id }
      : {}),
    ...(raw.existing_canonical_worker_code !== undefined
      ? { existing_canonical_worker_code: raw.existing_canonical_worker_code }
      : {}),
    target_entry_id: (raw.target_entry_id ?? null) as string | null,
    ...(raw.target_submission_id !== undefined
      ? { target_submission_id: (raw.target_submission_id ?? null) as string | null }
      : {}),
    target_employee_code: (raw.target_employee_code ?? null) as string | null,
    target_project_id: (raw.target_project_id ?? null) as string | null,
    target_project_name: (raw.target_project_name ?? null) as string | null,
    ...(raw.target_first_work_date !== undefined
      ? { target_first_work_date: raw.target_first_work_date }
      : {}),
    ...(raw.target_created_by_display_name !== undefined
      ? { target_created_by_display_name: raw.target_created_by_display_name }
      : {}),
    ...(raw.target_recruiter_display_name !== undefined
      ? { target_recruiter_display_name: raw.target_recruiter_display_name }
      : {}),
    target_intake_confirmation_status: (raw.target_intake_confirmation_status ??
      null) as WorkerIntakeConfirmationStatus | null,
    ...(raw.target_transfer_source_entry_id !== undefined
      ? {
          target_transfer_source_entry_id: (raw.target_transfer_source_entry_id ?? null) as
            | string
            | null,
        }
      : {}),
    ...(raw.other_open_holds_for_worker_count !== undefined
      ? { other_open_holds_for_worker_count: raw.other_open_holds_for_worker_count }
      : {}),
    source_entry_ids: [...raw.source_entry_ids],
    source_entries: sourceEntries,
    ...(proposedFields ? { proposed_fields: proposedFields } : {}),
    ...(proposedProvenance ? { proposed_field_provenance: proposedProvenance } : {}),
    active_cross_project_on_count: raw.active_cross_project_on_count,
    ...(raw.active_source_on_count !== undefined
      ? { active_source_on_count: raw.active_source_on_count }
      : {}),
    ...(raw.off_source_count !== undefined ? { off_source_count: raw.off_source_count } : {}),
    ...(raw.unconfirmed_source_count !== undefined
      ? { unconfirmed_source_count: raw.unconfirmed_source_count }
      : {}),
    can_confirm_target_now: raw.can_confirm_target_now,
    source_reconciliation_ids: [...raw.source_reconciliation_ids],
    resolved_worker_id: (raw.resolved_worker_id ?? null) as string | null,
    resolved_by_user_id: (raw.resolved_by_user_id ?? null) as string | null,
    resolved_by_display_name: (raw.resolved_by_display_name ?? null) as string | null,
    resolved_at: (raw.resolved_at ?? null) as string | null,
    resolution_note: (raw.resolution_note ?? null) as string | null,
    created_at: raw.created_at,
    updated_at: raw.updated_at,
  };
}

function projectReconcileMergeResult(raw: unknown): WorkerReviewHoldReconcileMergeResult | null {
  if (!isRecord(raw)) return null;
  if (Object.hasOwn(raw, "ok") && raw.ok !== true) return null;
  const fieldProvenance =
    raw.field_provenance !== undefined ? projectFieldProvenance(raw.field_provenance) : undefined;
  if (
    !isUuid(raw.hold_id) ||
    (raw.hold_status !== "OPEN" && raw.hold_status !== "RESOLVED") ||
    typeof raw.hold_reason !== "string" ||
    raw.hold_reason.trim().length === 0 ||
    raw.resolution !== "RECONCILE_MERGE" ||
    !isNullableString(raw.resolution_note ?? null) ||
    !isNullableUuid(raw.resolved_by_user_id ?? null) ||
    !isNullableString(raw.resolved_at ?? null) ||
    !isUuid(raw.worker_id) ||
    typeof raw.worker_code !== "string" ||
    !WORKER_CODE_RE.test(raw.worker_code) ||
    typeof raw.created_profile !== "boolean" ||
    !isUuidArray(raw.attached_entry_ids) ||
    !isNonNegativeSafeInt(raw.attached_count) ||
    !isNonNegativeSafeInt(raw.aliases_created_count) ||
    (raw.remaining_entry_ids !== undefined && !isUuidArray(raw.remaining_entry_ids)) ||
    (raw.remaining_count !== undefined && !isNonNegativeSafeInt(raw.remaining_count)) ||
    (raw.account_links_created_count !== undefined &&
      !isNonNegativeSafeInt(raw.account_links_created_count)) ||
    (raw.field_provenance !== undefined && fieldProvenance === null)
  ) {
    return null;
  }
  return {
    hold_id: raw.hold_id,
    hold_status: raw.hold_status,
    hold_reason: raw.hold_reason,
    resolution: "RECONCILE_MERGE",
    resolution_note: (raw.resolution_note ?? null) as string | null,
    resolved_by_user_id: (raw.resolved_by_user_id ?? null) as string | null,
    resolved_at: (raw.resolved_at ?? null) as string | null,
    worker_id: raw.worker_id,
    worker_code: raw.worker_code,
    created_profile: raw.created_profile,
    attached_entry_ids: [...raw.attached_entry_ids],
    attached_count: raw.attached_count,
    aliases_created_count: raw.aliases_created_count,
    ...(raw.remaining_entry_ids !== undefined
      ? { remaining_entry_ids: [...raw.remaining_entry_ids] }
      : {}),
    ...(raw.remaining_count !== undefined ? { remaining_count: raw.remaining_count } : {}),
    ...(raw.account_links_created_count !== undefined
      ? { account_links_created_count: raw.account_links_created_count }
      : {}),
    ...(fieldProvenance ? { field_provenance: fieldProvenance } : {}),
  };
}

function projectResolveReviewHoldResult(
  raw: unknown,
  requestedResolution: WorkerReviewHoldResolution,
): WorkerReviewHoldResolveResult | null {
  if (requestedResolution === "RECONCILE_MERGE") {
    return projectReconcileMergeResult(raw);
  }
  if (!isRecord(raw)) return null;
  if (Object.hasOwn(raw, "ok") && raw.ok !== true) return null;
  const resolvedResolution =
    raw.resolution === undefined && requestedResolution === "ASSIGN_SOURCE"
      ? "ASSIGN_SOURCE"
      : raw.resolution;
  if (
    !isUuid(raw.hold_id) ||
    (raw.hold_status !== "OPEN" && raw.hold_status !== "RESOLVED") ||
    typeof raw.hold_reason !== "string" ||
    raw.hold_reason.trim().length === 0 ||
    typeof resolvedResolution !== "string" ||
    resolvedResolution === "RECONCILE_MERGE" ||
    !(WORKER_REVIEW_HOLD_RESOLUTIONS as readonly string[]).includes(resolvedResolution) ||
    !isNullableString(raw.resolution_note ?? null) ||
    !isNullableUuid(raw.resolved_by_user_id ?? null) ||
    !isNullableString(raw.resolved_at ?? null) ||
    !isNullableUuid(raw.target_entry_id ?? null) ||
    typeof raw.target_entry_confirmed !== "boolean" ||
    !isNullableConfirmationStatus(raw.target_intake_confirmation_status ?? null) ||
    !isNullableString(raw.target_intake_confirmed_at ?? null) ||
    !isNullableUuid(raw.assigned_source_entry_id ?? null) ||
    !isNullableString(raw.source_current_status ?? null)
  ) {
    return null;
  }
  if (resolvedResolution === "ASSIGN_SOURCE" && !isUuid(raw.assigned_source_entry_id)) {
    return null;
  }
  if (
    raw.notifications_enqueued_count !== undefined &&
    !isNonNegativeSafeInt(raw.notifications_enqueued_count)
  ) {
    return null;
  }
  return {
    hold_id: raw.hold_id,
    hold_status: raw.hold_status,
    hold_reason: raw.hold_reason,
    resolution: resolvedResolution as Exclude<WorkerReviewHoldResolution, "RECONCILE_MERGE">,
    resolution_note: (raw.resolution_note ?? null) as string | null,
    resolved_by_user_id: (raw.resolved_by_user_id ?? null) as string | null,
    resolved_at: (raw.resolved_at ?? null) as string | null,
    target_entry_id: (raw.target_entry_id ?? null) as string | null,
    target_entry_confirmed: raw.target_entry_confirmed,
    target_intake_confirmation_status: (raw.target_intake_confirmation_status ??
      null) as WorkerIntakeConfirmationStatus | null,
    target_intake_confirmed_at: (raw.target_intake_confirmed_at ?? null) as string | null,
    assigned_source_entry_id: (raw.assigned_source_entry_id ?? null) as string | null,
    source_current_status: (raw.source_current_status ?? null) as string | null,
    ...(raw.notifications_enqueued_count !== undefined
      ? { notifications_enqueued_count: raw.notifications_enqueued_count }
      : {}),
  };
}

function classifyReviewHoldError(
  error: { code?: string; message?: string },
  invalidFallbackCode: string,
): { status: number; code: string; message?: string } {
  const sqlstate = typeof error.code === "string" ? error.code : "";
  const message = typeof error.message === "string" ? error.message.trim() : "";
  if (sqlstate === "42501" && message === "WORKER_REVIEW_HOLD_ACCESS_DENIED") {
    return { status: 403, code: "WORKER_REVIEW_HOLD_ACCESS_DENIED" };
  }
  if (sqlstate === "P0002") {
    if (message === "WORKER_PROFILE_NOT_FOUND") {
      return { status: 404, code: "WORKER_PROFILE_NOT_FOUND" };
    }
    return { status: 404, code: "WORKER_REVIEW_HOLD_NOT_FOUND" };
  }
  if (sqlstate === "PT409" || sqlstate === "40001") {
    if (message === "REVIEW_HOLD_SOURCE_CYCLE") {
      return {
        status: 409,
        code: "REVIEW_HOLD_SOURCE_CYCLE",
        message: REVIEW_HOLD_SOURCE_CYCLE_MESSAGE,
      };
    }
    if (message === "REVIEW_HOLD_LEGACY_UNRESOLVED") {
      return {
        status: 409,
        code: "REVIEW_HOLD_LEGACY_UNRESOLVED",
        message: REVIEW_HOLD_LEGACY_UNRESOLVED_MESSAGE,
      };
    }
    if (message === "REVIEW_HOLD_ACCOUNT_CONFLICT") {
      return {
        status: 409,
        code: "REVIEW_HOLD_ACCOUNT_CONFLICT",
        message: REVIEW_HOLD_ACCOUNT_CONFLICT_MESSAGE,
      };
    }
    if (
      message === "REVIEW_HOLD_ALREADY_RESOLVED" ||
      message === "WORKER_REVIEW_HOLD_ALREADY_RESOLVED" ||
      message === "REVIEW_HOLD_SOURCE_STILL_ACTIVE" ||
      message === "REVIEW_HOLD_TRANSFER_UNRESOLVED" ||
      message === "WORKER_IDENTITY_DUPLICATE_CCCD" ||
      message === "REVIEW_HOLD_ENTRY_ALREADY_LINKED"
    ) {
      return { status: 409, code: message };
    }
    return { status: 409, code: "WORKER_REVIEW_HOLD_CONFLICT" };
  }
  if (sqlstate === "23505" && message === "WORKER_IDENTITY_DUPLICATE_CCCD") {
    return { status: 409, code: "WORKER_IDENTITY_DUPLICATE_CCCD" };
  }
  if (sqlstate === "22023" && message === "REVIEW_HOLD_SOURCE_INVALID") {
    return { status: 400, code: "WORKER_REVIEW_HOLD_SOURCE_INVALID" };
  }
  if (sqlstate === "22023" && message === "REVIEW_HOLD_LEGACY_MERGE_REQUIRED") {
    return { status: 400, code: "WORKER_REVIEW_HOLD_LEGACY_MERGE_REQUIRED" };
  }
  if (sqlstate === "22023" || sqlstate === "23514" || message === "REVIEW_HOLD_RESOLUTION_INVALID") {
    return { status: 400, code: invalidFallbackCode };
  }
  const classified = classifyWorkerIdentityRpcError(error);
  return { status: classified.status, code: classified.code };
}

function parseReviewHoldNote(raw: unknown): { ok: true; value: string | null } | { ok: false } {
  if (raw === undefined || raw === null) return { ok: true, value: null };
  if (typeof raw !== "string") return { ok: false };
  const trimmed = raw.trim();
  if (trimmed.length > 1000 || CONTROL_CHAR_RE.test(trimmed)) return { ok: false };
  return { ok: true, value: trimmed.length === 0 ? null : trimmed };
}

function projectAutoMergeEligibleItems(
  raw: unknown,
): WorkerReviewHoldsAutoMergeEligibleItem[] | null {
  if (!Array.isArray(raw)) return null;
  const out: WorkerReviewHoldsAutoMergeEligibleItem[] = [];
  for (const item of raw) {
    if (
      !isRecord(item) ||
      !isUuid(item.hold_id) ||
      typeof item.hold_reason !== "string" ||
      item.hold_reason.trim().length === 0 ||
      !isNullableString(item.cccd_masked ?? null) ||
      !isNullableString(item.cccd_ref ?? null) ||
      (item.profile_mode !== "CREATE_NEW" && item.profile_mode !== "USE_EXISTING") ||
      !isNullableUuid(item.existing_worker_id ?? null) ||
      (item.existing_worker_code !== null &&
        item.existing_worker_code !== undefined &&
        (typeof item.existing_worker_code !== "string" ||
          !WORKER_CODE_RE.test(item.existing_worker_code))) ||
      !isNonNegativeSafeInt(item.unlinked_entry_count) ||
      !isNonNegativeSafeInt(item.active_entry_count)
    ) {
      return null;
    }
    out.push({
      hold_id: item.hold_id,
      hold_reason: item.hold_reason,
      cccd_masked: (item.cccd_masked ?? null) as string | null,
      cccd_ref: (item.cccd_ref ?? null) as string | null,
      profile_mode: item.profile_mode,
      existing_worker_id: (item.existing_worker_id ?? null) as string | null,
      existing_worker_code: (item.existing_worker_code ?? null) as string | null,
      unlinked_entry_count: item.unlinked_entry_count,
      active_entry_count: item.active_entry_count,
    });
  }
  return out;
}

function projectAutoMergeMergedItems(raw: unknown): WorkerReviewHoldsAutoMergeMergedItem[] | null {
  if (!Array.isArray(raw)) return null;
  const out: WorkerReviewHoldsAutoMergeMergedItem[] = [];
  for (const item of raw) {
    if (
      !isRecord(item) ||
      !isUuid(item.hold_id) ||
      typeof item.hold_reason !== "string" ||
      item.hold_reason.trim().length === 0 ||
      !isNullableString(item.cccd_masked ?? null) ||
      !isNullableString(item.cccd_ref ?? null) ||
      (item.profile_mode !== "CREATE_NEW" && item.profile_mode !== "USE_EXISTING") ||
      typeof item.created_profile !== "boolean" ||
      !isUuid(item.worker_id) ||
      typeof item.worker_code !== "string" ||
      !WORKER_CODE_RE.test(item.worker_code) ||
      !isNonNegativeSafeInt(item.attached_count) ||
      !isNonNegativeSafeInt(item.aliases_created_count) ||
      !isNonNegativeSafeInt(item.account_links_created_count)
    ) {
      return null;
    }
    out.push({
      hold_id: item.hold_id,
      hold_reason: item.hold_reason,
      cccd_masked: (item.cccd_masked ?? null) as string | null,
      cccd_ref: (item.cccd_ref ?? null) as string | null,
      profile_mode: item.profile_mode,
      created_profile: item.created_profile,
      worker_id: item.worker_id,
      worker_code: item.worker_code,
      attached_count: item.attached_count,
      aliases_created_count: item.aliases_created_count,
      account_links_created_count: item.account_links_created_count,
    });
  }
  return out;
}

function projectAutoMergeSkippedItems(raw: unknown): WorkerReviewHoldsAutoMergeSkippedItem[] | null {
  if (!Array.isArray(raw)) return null;
  const out: WorkerReviewHoldsAutoMergeSkippedItem[] = [];
  for (const item of raw) {
    if (
      !isRecord(item) ||
      !isUuid(item.hold_id) ||
      typeof item.hold_reason !== "string" ||
      item.hold_reason.trim().length === 0 ||
      !isNullableString(item.cccd_masked ?? null) ||
      !isNullableString(item.cccd_ref ?? null) ||
      typeof item.reason !== "string" ||
      item.reason.trim().length === 0 ||
      !isNullableString(item.acct_reason ?? null)
    ) {
      return null;
    }
    out.push({
      hold_id: item.hold_id,
      hold_reason: item.hold_reason,
      cccd_masked: (item.cccd_masked ?? null) as string | null,
      cccd_ref: (item.cccd_ref ?? null) as string | null,
      reason: item.reason,
      acct_reason: (item.acct_reason ?? null) as string | null,
    });
  }
  return out;
}

function projectRemainingByReason(raw: unknown): Record<string, number> | null {
  if (!isRecord(raw)) return null;
  const out: Record<string, number> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (key.trim().length === 0 || !isNonNegativeSafeInt(value)) {
      return null;
    }
    out[key] = value;
  }
  return out;
}

function projectAutoMergeResult(
  raw: unknown,
  expectedDryRun: boolean,
): WorkerReviewHoldsAutoMergeResult | null {
  if (!isRecord(raw) || raw.ok !== true || raw.dry_run !== expectedDryRun) return null;
  const remainingByReason = projectRemainingByReason(raw.remaining_by_reason);
  const eligibleItems = projectAutoMergeEligibleItems(raw.eligible_items);
  const mergedItems = projectAutoMergeMergedItems(raw.merged_items);
  const skippedItems = projectAutoMergeSkippedItems(raw.skipped_items);
  if (
    !isNonNegativeSafeInt(raw.total_open_legacy_holds) ||
    !isNonNegativeSafeInt(raw.transfer_holds_untouched_count) ||
    !isNonNegativeSafeInt(raw.eligible_count) ||
    !isNonNegativeSafeInt(raw.needs_manual_count) ||
    !isNonNegativeSafeInt(raw.merged_count) ||
    !isNonNegativeSafeInt(raw.created_profiles_count) ||
    !isNonNegativeSafeInt(raw.reused_profiles_count) ||
    !isNonNegativeSafeInt(raw.attached_entries_count) ||
    !isNonNegativeSafeInt(raw.account_links_created_count) ||
    !isNonNegativeSafeInt(raw.skipped_count) ||
    !isNonNegativeSafeInt(raw.remaining_open_holds_count) ||
    remainingByReason === null ||
    eligibleItems === null ||
    mergedItems === null ||
    skippedItems === null
  ) {
    return null;
  }
  return {
    ok: true,
    dry_run: raw.dry_run,
    total_open_legacy_holds: raw.total_open_legacy_holds,
    transfer_holds_untouched_count: raw.transfer_holds_untouched_count,
    eligible_count: raw.eligible_count,
    needs_manual_count: raw.needs_manual_count,
    merged_count: raw.merged_count,
    created_profiles_count: raw.created_profiles_count,
    reused_profiles_count: raw.reused_profiles_count,
    attached_entries_count: raw.attached_entries_count,
    account_links_created_count: raw.account_links_created_count,
    skipped_count: raw.skipped_count,
    remaining_open_holds_count: raw.remaining_open_holds_count,
    remaining_by_reason: remainingByReason,
    eligible_items: eligibleItems,
    merged_items: mergedItems,
    skipped_items: skippedItems,
  };
}

function classifyRpcFailureResponse(
  action: string,
  error: { code?: string; message?: string },
  invalidFallbackCode: string,
): Response {
  const classified = classifyReviewHoldError(error, invalidFallbackCode);
  if (classified.status >= 500) {
    console.error(`[direct-entry][worker-identity-review-holds] ${action} RPC failed`, {
      code: classified.code,
      sqlstate: error.code ?? "UNKNOWN",
    });
  }
  return classified.message
    ? noStoreJson(
        { ok: false, code: classified.code, message: classified.message },
        classified.status,
      )
    : failJson(classified.code, classified.status);
}

type ParsedReconcileMergePayload = {
  entry_ids: string[];
  profile_mode: WorkerReviewHoldProfileMode;
  existing_worker_id: string | null;
  display_name: string | null;
  date_of_birth: string | null;
  gender: "MALE" | "FEMALE" | "OTHER" | null;
  phone: string | null;
  address: string | null;
  national_id_issued_at: string | null;
  national_id_issued_place: string | null;
};

function parseOptionalReconcileText(raw: unknown, maxLen: number): { ok: true; value: string | null } | { ok: false } {
  if (raw === undefined || raw === null) return { ok: true, value: null };
  if (typeof raw !== "string") return { ok: false };
  const trimmed = raw.trim();
  if (trimmed === "") return { ok: true, value: null };
  if (trimmed.length > maxLen || CONTROL_CHAR_RE.test(trimmed)) return { ok: false };
  return { ok: true, value: trimmed };
}

function parseOptionalReconcileIsoDate(raw: unknown): { ok: true; value: string | null } | { ok: false } {
  if (raw === undefined || raw === null) return { ok: true, value: null };
  if (typeof raw !== "string") return { ok: false };
  const trimmed = raw.trim();
  if (trimmed === "") return { ok: true, value: null };
  if (!ISO_DATE_RE.test(trimmed) || !isRealCalendarDate(trimmed)) return { ok: false };
  return { ok: true, value: trimmed };
}

function parseReconcileMergePayload(body: Record<string, unknown>): ParsedReconcileMergePayload | null {
  if (Object.keys(body).some((key) => !RECONCILE_MERGE_ALLOWED_KEYS.has(key))) {
    return null;
  }

  if (
    !Array.isArray(body.entry_ids) ||
    body.entry_ids.length < 1 ||
    body.entry_ids.length > MAX_RECONCILE_ENTRY_IDS
  ) {
    return null;
  }
  const entryIds: string[] = [];
  const seenEntries = new Set<string>();
  for (const rawEntryId of body.entry_ids) {
    if (typeof rawEntryId !== "string") return null;
    const trimmedId = rawEntryId.trim();
    if (!isUuid(trimmedId) || seenEntries.has(trimmedId)) return null;
    seenEntries.add(trimmedId);
    entryIds.push(trimmedId);
  }

  if (body.profile_mode !== "CREATE_NEW" && body.profile_mode !== "USE_EXISTING") {
    return null;
  }
  const profileMode: WorkerReviewHoldProfileMode = body.profile_mode;

  let existingWorkerId: string | null = null;
  if (body.existing_worker_id !== undefined && body.existing_worker_id !== null) {
    if (typeof body.existing_worker_id !== "string") return null;
    const trimmedWorkerId = body.existing_worker_id.trim();
    if (!isUuid(trimmedWorkerId)) return null;
    existingWorkerId = trimmedWorkerId;
  }
  if (profileMode === "USE_EXISTING" && existingWorkerId === null) return null;
  if (profileMode === "CREATE_NEW" && existingWorkerId !== null) return null;

  let displayName: string | null = null;
  if (body.display_name !== undefined && body.display_name !== null) {
    if (typeof body.display_name !== "string") return null;
    const normalized = body.display_name.normalize("NFC").trim().replace(/\s+/g, " ");
    if (normalized !== "") {
      if (normalized.length > 256 || CONTROL_CHAR_RE.test(normalized)) return null;
      displayName = normalized;
    }
  }
  if (profileMode === "CREATE_NEW" && displayName === null) return null;

  const dob = parseOptionalReconcileIsoDate(body.date_of_birth);
  if (!dob.ok) return null;

  let gender: "MALE" | "FEMALE" | "OTHER" | null = null;
  if (body.gender !== undefined && body.gender !== null) {
    if (typeof body.gender !== "string") return null;
    const trimmedGender = body.gender.trim();
    if (trimmedGender !== "") {
      if (trimmedGender !== "MALE" && trimmedGender !== "FEMALE" && trimmedGender !== "OTHER") {
        return null;
      }
      gender = trimmedGender;
    }
  }

  const phone = parseOptionalReconcileText(body.phone, 64);
  if (!phone.ok) return null;
  const address = parseOptionalReconcileText(body.address, 1024);
  if (!address.ok) return null;
  const issuedAt = parseOptionalReconcileIsoDate(body.national_id_issued_at);
  if (!issuedAt.ok) return null;
  const issuedPlace = parseOptionalReconcileText(body.national_id_issued_place, 256);
  if (!issuedPlace.ok) return null;

  return {
    entry_ids: entryIds,
    profile_mode: profileMode,
    existing_worker_id: existingWorkerId,
    display_name: displayName,
    date_of_birth: dob.value,
    gender,
    phone: phone.value,
    address: address.value,
    national_id_issued_at: issuedAt.value,
    national_id_issued_place: issuedPlace.value,
  };
}

export async function getWorkerReviewHolds(
  request: Request,
  flag: string | undefined,
  deps: WorkerIdentityReviewHoldsApiDependencies,
): Promise<Response> {
  if (flag !== "true") return failJson("NOT_FOUND", 404);

  let statusFilter: WorkerReviewHoldStatusFilter = "OPEN";
  let limit = DEFAULT_LIST_LIMIT;
  let offset = 0;
  try {
    const params = new URL(request.url).searchParams;
    const keys = [...params.keys()];
    if (keys.length !== new Set(keys).size) {
      return failJson("WORKER_REVIEW_HOLD_QUERY_INVALID", 400);
    }
    for (const key of keys) {
      if (key !== "status" && key !== "limit" && key !== "offset") {
        return failJson("WORKER_REVIEW_HOLD_QUERY_INVALID", 400);
      }
    }
    const rawStatus = params.get("status");
    if (rawStatus !== null) {
      if (!(WORKER_REVIEW_HOLD_STATUS_FILTERS as readonly string[]).includes(rawStatus)) {
        return failJson("WORKER_REVIEW_HOLD_QUERY_INVALID", 400);
      }
      statusFilter = rawStatus as WorkerReviewHoldStatusFilter;
    }
    const rawLimit = params.get("limit");
    if (rawLimit !== null) {
      if (!LIMIT_TEXT_RE.test(rawLimit)) {
        return failJson("WORKER_REVIEW_HOLD_QUERY_INVALID", 400);
      }
      const parsed = Number(rawLimit);
      if (parsed < 1 || parsed > MAX_LIMIT) {
        return failJson("WORKER_REVIEW_HOLD_QUERY_INVALID", 400);
      }
      limit = parsed;
    }
    const rawOffset = params.get("offset");
    if (rawOffset !== null) {
      if (!OFFSET_TEXT_RE.test(rawOffset)) {
        return failJson("WORKER_REVIEW_HOLD_QUERY_INVALID", 400);
      }
      offset = Number(rawOffset);
    }
  } catch {
    return failJson("WORKER_REVIEW_HOLD_QUERY_INVALID", 400);
  }

  const actor = await resolveStaffActor("list", deps.resolveSession);
  if (!actor.ok) return actor.response;

  try {
    const rpc = resolveRpc(deps.rpc);
    const { data, error } = await rpc("worker_identity_list_review_holds_paged", {
      p_actor_app_user_id: actor.app_user_id,
      p_status: statusFilter,
      p_limit: limit,
      p_offset: offset,
    });
    if (error) {
      const classified = classifyReviewHoldError(error, "WORKER_REVIEW_HOLD_QUERY_INVALID");
      if (classified.status >= 500) {
        console.error("[direct-entry][worker-identity-review-holds] list RPC failed", {
          code: classified.code,
          sqlstate: error.code ?? "UNKNOWN",
        });
      }
      return classified.message
        ? noStoreJson(
            { ok: false, code: classified.code, message: classified.message },
            classified.status,
          )
        : failJson(classified.code, classified.status);
    }
    if (
      !isRecord(data) ||
      (Object.hasOwn(data, "ok") && data.ok !== true) ||
      !Array.isArray(data.items) ||
      !isNonNegativeSafeInt(data.total_count) ||
      !isPositiveSafeInt(data.limit) ||
      !isNonNegativeSafeInt(data.offset)
    ) {
      console.error("[direct-entry][worker-identity-review-holds] list RPC malformed projection");
      return failJson("WORKER_IDENTITY_SERVICE_UNAVAILABLE", 503);
    }
    const items: WorkerReviewHoldItem[] = [];
    for (const rawItem of data.items) {
      const projected = projectReviewHoldItem(rawItem);
      if (!projected) {
        console.error("[direct-entry][worker-identity-review-holds] list item malformed");
        return failJson("WORKER_IDENTITY_SERVICE_UNAVAILABLE", 503);
      }
      items.push(projected);
    }
    return noStoreJson(
      {
        ok: true,
        total_count: data.total_count,
        limit: data.limit,
        offset: data.offset,
        items,
      },
      200,
    );
  } catch {
    console.error("[direct-entry][worker-identity-review-holds] list RPC threw");
    return failJson("WORKER_IDENTITY_SERVICE_UNAVAILABLE", 503);
  }
}

export async function postResolveWorkerReviewHold(
  request: Request,
  holdIdRaw: string,
  flag: string | undefined,
  deps: WorkerIdentityReviewHoldsApiDependencies,
): Promise<Response> {
  if (flag !== "true") return failJson("NOT_FOUND", 404);

  const holdId = typeof holdIdRaw === "string" ? holdIdRaw.trim() : "";
  if (!isUuid(holdId)) {
    return failJson("WORKER_REVIEW_HOLD_ID_INVALID", 400);
  }

  const origin = checkSameOriginRequest({
    origin: request.headers.get("origin"),
    host: request.headers.get("host"),
    secFetchSite: request.headers.get("sec-fetch-site"),
  });
  if (!origin.ok) return failJson("CSRF_REJECTED", 403);

  const mediaType = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  if (mediaType !== "application/json") {
    return failJson("CONTENT_TYPE_INVALID", 400);
  }

  const body = await readBoundedJson(request);
  if (!body.ok) return body.response;
  if (!isRecord(body.value)) {
    return failJson("WORKER_REVIEW_HOLD_PAYLOAD_INVALID", 400);
  }
  if (!validateClientBusinessPayload(body.value).ok) {
    return failJson("CLIENT_AUTHORITY_FIELD_FORBIDDEN", 400);
  }

  if (
    typeof body.value.resolution !== "string" ||
    !(WORKER_REVIEW_HOLD_RESOLUTIONS as readonly string[]).includes(body.value.resolution)
  ) {
    return failJson("WORKER_REVIEW_HOLD_PAYLOAD_INVALID", 400);
  }
  const resolution = body.value.resolution as WorkerReviewHoldResolution;

  const parsedNote = parseReviewHoldNote(body.value.note);
  if (!parsedNote.ok) {
    return failJson("WORKER_REVIEW_HOLD_PAYLOAD_INVALID", 400);
  }
  const note = parsedNote.value;

  let confirmTargetEntry = false;
  let sourceEntryId: string | null = null;
  let reconcileMergePayload: ParsedReconcileMergePayload | null = null;

  if (resolution === "RECONCILE_MERGE") {
    reconcileMergePayload = parseReconcileMergePayload(body.value);
    if (!reconcileMergePayload) {
      return failJson("WORKER_REVIEW_HOLD_PAYLOAD_INVALID", 400);
    }
  } else {
    if (Object.keys(body.value).some((key) => !RESOLVE_ALLOWED_KEYS.has(key))) {
      return failJson("WORKER_REVIEW_HOLD_PAYLOAD_INVALID", 400);
    }

    if (body.value.confirm_target_entry !== undefined) {
      if (typeof body.value.confirm_target_entry !== "boolean") {
        return failJson("WORKER_REVIEW_HOLD_PAYLOAD_INVALID", 400);
      }
      confirmTargetEntry = body.value.confirm_target_entry;
    }

    if (body.value.source_entry_id !== undefined && body.value.source_entry_id !== null) {
      if (typeof body.value.source_entry_id !== "string") {
        return failJson("WORKER_REVIEW_HOLD_PAYLOAD_INVALID", 400);
      }
      const trimmedSource = body.value.source_entry_id.trim();
      if (!isUuid(trimmedSource)) {
        return failJson("WORKER_REVIEW_HOLD_PAYLOAD_INVALID", 400);
      }
      sourceEntryId = trimmedSource;
    }

    if (resolution === "ASSIGN_SOURCE") {
      if (sourceEntryId === null || confirmTargetEntry) {
        return failJson("WORKER_REVIEW_HOLD_PAYLOAD_INVALID", 400);
      }
    } else {
      if (sourceEntryId !== null) {
        return failJson("WORKER_REVIEW_HOLD_PAYLOAD_INVALID", 400);
      }
      if (
        ((resolution === "KEPT_PENDING" || resolution === "DISMISSED") && confirmTargetEntry) ||
        (resolution === "CONFIRMED_TARGET" && !confirmTargetEntry)
      ) {
        return failJson("WORKER_REVIEW_HOLD_PAYLOAD_INVALID", 400);
      }
    }
  }

  const actor = await resolveStaffActor("resolve", deps.resolveSession);
  if (!actor.ok) return actor.response;

  try {
    const rpc = resolveRpc(deps.rpc);
    const { data, error } =
      resolution === "RECONCILE_MERGE" && reconcileMergePayload !== null
        ? await rpc("worker_identity_reconcile_legacy_hold", {
            p_actor_app_user_id: actor.app_user_id,
            p_hold_id: holdId,
            p_entry_ids: reconcileMergePayload.entry_ids,
            p_profile_mode: reconcileMergePayload.profile_mode,
            p_existing_worker_id: reconcileMergePayload.existing_worker_id,
            p_display_name: reconcileMergePayload.display_name,
            p_date_of_birth: reconcileMergePayload.date_of_birth,
            p_gender: reconcileMergePayload.gender,
            p_phone: reconcileMergePayload.phone,
            p_address: reconcileMergePayload.address,
            p_national_id_issued_at: reconcileMergePayload.national_id_issued_at,
            p_national_id_issued_place: reconcileMergePayload.national_id_issued_place,
            p_note: note,
          })
        : resolution === "ASSIGN_SOURCE"
          ? await rpc("worker_identity_assign_review_hold_source", {
              p_actor_app_user_id: actor.app_user_id,
              p_hold_id: holdId,
              p_source_entry_id: sourceEntryId,
              p_note: note,
            })
          : await rpc("worker_identity_resolve_review_hold", {
              p_actor_app_user_id: actor.app_user_id,
              p_hold_id: holdId,
              p_resolution: resolution,
              p_note: note,
              p_confirm_target_entry: confirmTargetEntry,
            });
    if (error) {
      return classifyRpcFailureResponse("resolve", error, "WORKER_REVIEW_HOLD_PAYLOAD_INVALID");
    }
    const projected = projectResolveReviewHoldResult(data, resolution);
    if (!projected) {
      console.error("[direct-entry][worker-identity-review-holds] resolve RPC malformed projection");
      return failJson("WORKER_IDENTITY_SERVICE_UNAVAILABLE", 503);
    }
    return noStoreJson({ ok: true, ...projected }, 200);
  } catch {
    console.error("[direct-entry][worker-identity-review-holds] resolve RPC threw");
    return failJson("WORKER_IDENTITY_SERVICE_UNAVAILABLE", 503);
  }
}

export async function previewWorkerReviewHoldsAutoMerge(
  request: Request,
  flag: string | undefined,
  deps: WorkerIdentityReviewHoldsApiDependencies,
): Promise<Response> {
  if (flag !== "true") return failJson("NOT_FOUND", 404);

  try {
    const params = new URL(request.url).searchParams;
    if ([...params.keys()].length > 0) {
      return failJson("WORKER_REVIEW_HOLD_QUERY_INVALID", 400);
    }
  } catch {
    return failJson("WORKER_REVIEW_HOLD_QUERY_INVALID", 400);
  }

  const actor = await resolveStaffActor("auto-merge-preview", deps.resolveSession);
  if (!actor.ok) return actor.response;

  try {
    const rpc = resolveRpc(deps.rpc);
    const { data, error } = await rpc("worker_identity_auto_merge_legacy_holds", {
      p_actor_app_user_id: actor.app_user_id,
      p_dry_run: true,
      p_note: null,
    });
    if (error) {
      return classifyRpcFailureResponse("auto-merge-preview", error, "WORKER_REVIEW_HOLD_QUERY_INVALID");
    }
    const projected = projectAutoMergeResult(data, true);
    if (!projected) {
      console.error("[direct-entry][worker-identity-review-holds] auto-merge preview malformed projection");
      return failJson("WORKER_IDENTITY_SERVICE_UNAVAILABLE", 503);
    }
    return noStoreJson(projected, 200);
  } catch {
    console.error("[direct-entry][worker-identity-review-holds] auto-merge preview RPC threw");
    return failJson("WORKER_IDENTITY_SERVICE_UNAVAILABLE", 503);
  }
}

export async function executeWorkerReviewHoldsAutoMerge(
  request: Request,
  flag: string | undefined,
  deps: WorkerIdentityReviewHoldsApiDependencies,
): Promise<Response> {
  if (flag !== "true") return failJson("NOT_FOUND", 404);

  const origin = checkSameOriginRequest({
    origin: request.headers.get("origin"),
    host: request.headers.get("host"),
    secFetchSite: request.headers.get("sec-fetch-site"),
  });
  if (!origin.ok) return failJson("CSRF_REJECTED", 403);

  const mediaType = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  if (mediaType !== undefined && mediaType !== "" && mediaType !== "application/json") {
    return failJson("CONTENT_TYPE_INVALID", 400);
  }

  const body = await readBoundedJson(request, true);
  if (!body.ok) return body.response;
  if (!body.empty && mediaType !== "application/json") {
    return failJson("CONTENT_TYPE_INVALID", 400);
  }
  if (!isRecord(body.value)) {
    return failJson("WORKER_REVIEW_HOLD_PAYLOAD_INVALID", 400);
  }
  if (!validateClientBusinessPayload(body.value).ok) {
    return failJson("CLIENT_AUTHORITY_FIELD_FORBIDDEN", 400);
  }
  if (Object.keys(body.value).some((key) => key !== "note")) {
    return failJson("WORKER_REVIEW_HOLD_PAYLOAD_INVALID", 400);
  }
  const parsedNote = parseReviewHoldNote(body.value.note);
  if (!parsedNote.ok) {
    return failJson("WORKER_REVIEW_HOLD_PAYLOAD_INVALID", 400);
  }

  const actor = await resolveStaffActor("auto-merge-execute", deps.resolveSession);
  if (!actor.ok) return actor.response;

  try {
    const rpc = resolveRpc(deps.rpc);
    const { data, error } = await rpc("worker_identity_auto_merge_legacy_holds", {
      p_actor_app_user_id: actor.app_user_id,
      p_dry_run: false,
      p_note: parsedNote.value,
    });
    if (error) {
      return classifyRpcFailureResponse("auto-merge-execute", error, "WORKER_REVIEW_HOLD_PAYLOAD_INVALID");
    }
    const projected = projectAutoMergeResult(data, false);
    if (!projected) {
      console.error("[direct-entry][worker-identity-review-holds] auto-merge execute malformed projection");
      return failJson("WORKER_IDENTITY_SERVICE_UNAVAILABLE", 503);
    }
    return noStoreJson(projected, 200);
  } catch {
    console.error("[direct-entry][worker-identity-review-holds] auto-merge execute RPC threw");
    return failJson("WORKER_IDENTITY_SERVICE_UNAVAILABLE", 503);
  }
}
