/**
 * Thin client helpers for Worker Portal & Worker Account Provisioning endpoints.
 *
 * Pure transport/projection layer (no React, no localStorage).
 */

import {
  WORKER_ACCOUNT_STATES,
  WORKER_EMPLOYMENT_STATUSES,
  WORKER_PROVISION_ELIGIBILITIES,
  sanitizeWorkerErrorMessage,
  sanitizeWorkerSensitiveText,
  type WorkerAccountState,
  type WorkerEmploymentStatus,
  type WorkerEntryProvisionStatus,
  type WorkerPortalBankSummary,
  type WorkerPortalEpisode,
  type WorkerPortalHistory,
  type WorkerPortalProfile,
  type WorkerPortalProjectTransfer,
  type WorkerProvisionEligibility,
  type WorkerProvisionRequest,
  type WorkerProvisionResult,
  type WorkerVerificationSummary,
} from "./contract.ts";

export type WorkerPortalFetch = (
  url: string,
  init: RequestInit,
) => Promise<Response>;

export type WorkerPortalClientResult<T> =
  | { ok: true; data: T }
  | {
      ok: false;
      kind: "session_expired";
      code: string;
      status: number;
      message: string;
    }
  | {
      ok: false;
      kind: "forbidden";
      code: string;
      status: number;
      message: string;
    }
  | {
      ok: false;
      kind: "stale_profile";
      code: string;
      status: number;
      message: string;
    }
  | {
      ok: false;
      kind: "disabled";
      code: string;
      status: number;
      message: string;
    }
  | {
      ok: false;
      kind: "error";
      code: string;
      status: number;
      message: string;
    }
  | {
      ok: false;
      kind: "network_error";
      code: "NETWORK_ERROR";
      message: string;
    };

const SESSION_EXPIRED_CODES = new Set([
  "AUTH_UNAUTHENTICATED",
  "UNAUTHENTICATED",
  "ACTOR_NOT_AVAILABLE",
]);

const STALE_PROFILE_CODES = new Set([
  "ENTRY_VERSION_CONFLICT",
  "WORKER_PROFILE_CHANGED",
  "VERSION_CONFLICT",
]);

const DISABLED_CODES = new Set([
  "WORKER_PORTAL_DISABLED",
  "WORKER_ATTENDANCE_DISABLED",
  "NOT_FOUND",
]);

const ACCOUNT_STATE_SET = new Set<string>(WORKER_ACCOUNT_STATES);
const ELIGIBILITY_SET = new Set<string>(WORKER_PROVISION_ELIGIBILITIES);
const EMPLOYMENT_STATUS_SET = new Set<string>(WORKER_EMPLOYMENT_STATUSES);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function defaultFetch(url: string, init: RequestInit): Promise<Response> {
  return fetch(url, init);
}

function readString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function readNullableString(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return typeof value === "string" ? value : null;
}

function readAccountState(value: unknown): WorkerAccountState | null {
  return typeof value === "string" && ACCOUNT_STATE_SET.has(value)
    ? (value as WorkerAccountState)
    : null;
}

function readEligibility(value: unknown): WorkerProvisionEligibility | null {
  return typeof value === "string" && ELIGIBILITY_SET.has(value)
    ? (value as WorkerProvisionEligibility)
    : null;
}

function readEmploymentStatus(value: unknown): WorkerEmploymentStatus | null {
  return typeof value === "string" && EMPLOYMENT_STATUS_SET.has(value)
    ? (value as WorkerEmploymentStatus)
    : null;
}

function extractErrorCode(body: unknown, status: number): string {
  if (isRecord(body) && typeof body.code === "string" && body.code.trim()) {
    return body.code.trim().toUpperCase();
  }
  if (status === 401) return "AUTH_UNAUTHENTICATED";
  if (status === 403) return "WORKER_FORBIDDEN";
  if (status === 404) return "NOT_FOUND";
  if (status === 409) return "VERSION_CONFLICT";
  return "WORKER_PORTAL_UNAVAILABLE";
}

function classifyFailure(
  status: number,
  body: unknown,
): Exclude<WorkerPortalClientResult<never>, { ok: true } | { ok: false; kind: "network_error" }> {
  const code = extractErrorCode(body, status);
  const message = sanitizeWorkerErrorMessage(code, status);

  if (status === 401 || SESSION_EXPIRED_CODES.has(code)) {
    return { ok: false, kind: "session_expired", code, status, message };
  }
  if (status === 403) {
    return { ok: false, kind: "forbidden", code, status, message };
  }
  if (status === 409 && STALE_PROFILE_CODES.has(code)) {
    return { ok: false, kind: "stale_profile", code, status, message };
  }
  if (status === 404 || DISABLED_CODES.has(code)) {
    return { ok: false, kind: "disabled", code, status, message };
  }
  return { ok: false, kind: "error", code, status, message };
}

async function readJsonSafe(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

function unwrapDataEnvelope(body: unknown): unknown {
  if (isRecord(body) && "data" in body && isRecord(body.data)) {
    return body.data;
  }
  return body;
}

function projectVerificationSummary(
  value: unknown,
): WorkerVerificationSummary | null {
  if (!isRecord(value)) return null;
  const display_name = readString(value.display_name);
  const employee_code = readString(value.employee_code);
  const project_display = readString(value.project_display);
  const first_work_date = readString(value.first_work_date);
  if (
    display_name === null ||
    employee_code === null ||
    project_display === null ||
    first_work_date === null
  ) {
    return null;
  }
  return {
    display_name,
    employee_code,
    project_display,
    date_of_birth: readNullableString(value.date_of_birth),
    masked_phone: readNullableString(value.masked_phone),
    masked_cccd: readNullableString(value.masked_cccd),
    first_work_date,
  };
}

function projectProvisionStatus(
  raw: unknown,
): WorkerEntryProvisionStatus | null {
  const payload = unwrapDataEnvelope(raw);
  if (!isRecord(payload)) return null;
  const eligibility = readEligibility(payload.eligibility);
  const account_state = readAccountState(payload.account_state);
  const verification_summary = projectVerificationSummary(
    payload.verification_summary,
  );
  if (!eligibility || !account_state || !verification_summary) return null;
  if (typeof payload.has_account !== "boolean") return null;
  if (typeof payload.can_provision !== "boolean") return null;
  if (
    typeof payload.entry_version !== "number" ||
    !Number.isSafeInteger(payload.entry_version) ||
    payload.entry_version < 0
  ) {
    return null;
  }
  return {
    eligibility,
    account_state,
    masked_cccd: readNullableString(payload.masked_cccd),
    has_account: payload.has_account,
    created_at: readNullableString(payload.created_at),
    activated_at: readNullableString(payload.activated_at),
    conflict_reason:
      typeof payload.conflict_reason === "string"
        ? sanitizeWorkerSensitiveText(payload.conflict_reason)
        : null,
    entry_version: payload.entry_version,
    can_provision: payload.can_provision,
    verification_summary,
  };
}

function projectProvisionResult(raw: unknown): WorkerProvisionResult | null {
  const payload = unwrapDataEnvelope(raw);
  if (!isRecord(payload)) return null;
  if (payload.ok !== true) return null;
  const account_state = readAccountState(payload.account_state);
  const masked_cccd = readString(payload.masked_cccd);
  if (!account_state || !masked_cccd) return null;

  const result: WorkerProvisionResult = {
    ok: true,
    account_state,
    masked_cccd,
  };
  if (typeof payload.resumed === "boolean") {
    result.resumed = payload.resumed;
  }
  if (Array.isArray(payload.handover_steps)) {
    result.handover_steps = payload.handover_steps
      .filter((step): step is string => typeof step === "string")
      .map((step) => sanitizeWorkerSensitiveText(step));
  }
  return result;
}

function projectBankSummary(value: unknown): WorkerPortalBankSummary | null {
  if (value === null || value === undefined) return null;
  if (!isRecord(value)) return null;
  return {
    bank_name: readNullableString(value.bank_name),
    account_holder_name: readNullableString(value.account_holder_name),
    masked_account_number: readNullableString(value.masked_account_number),
  };
}

function projectPortalProfile(raw: unknown): WorkerPortalProfile | null {
  const payload = unwrapDataEnvelope(raw);
  if (!isRecord(payload)) return null;
  const display_name = readString(payload.display_name);
  const employee_code = readString(payload.employee_code);
  const employment_status = readEmploymentStatus(payload.employment_status);
  const account_state = readAccountState(payload.account_state);
  if (
    display_name === null ||
    employee_code === null ||
    !employment_status ||
    !account_state
  ) {
    return null;
  }
  if (typeof payload.has_portrait !== "boolean") return null;
  if (
    typeof payload.verified_episode_count !== "number" ||
    !Number.isSafeInteger(payload.verified_episode_count) ||
    payload.verified_episode_count < 0
  ) {
    return null;
  }
  return {
    display_name,
    employee_code,
    masked_cccd: readNullableString(payload.masked_cccd),
    gender: readNullableString(payload.gender),
    masked_date_of_birth: readNullableString(payload.masked_date_of_birth),
    masked_phone: readNullableString(payload.masked_phone),
    employment_status,
    current_project_display: readNullableString(payload.current_project_display),
    first_work_date: readNullableString(payload.first_work_date),
    labor_type_display: readNullableString(payload.labor_type_display),
    bank_summary: projectBankSummary(payload.bank_summary),
    account_state,
    ...(typeof payload.must_change_password === "boolean"
      ? { must_change_password: payload.must_change_password }
      : {}),
    has_portrait: payload.has_portrait,
    ...(payload.portrait_url !== undefined
      ? { portrait_url: readNullableString(payload.portrait_url) }
      : {}),
    verified_episode_count: payload.verified_episode_count,
    updated_at: readNullableString(payload.updated_at),
  };
}

function projectTransfer(value: unknown): WorkerPortalProjectTransfer | null {
  if (!isRecord(value)) return null;
  const from_project_display = readString(value.from_project_display);
  const to_project_display = readString(value.to_project_display);
  const changed_at = readString(value.changed_at);
  if (!from_project_display || !to_project_display || !changed_at) return null;
  return { from_project_display, to_project_display, changed_at };
}

function projectEpisode(value: unknown): WorkerPortalEpisode | null {
  if (!isRecord(value)) return null;
  const entry_id = readString(value.entry_id);
  const employee_code = readString(value.employee_code);
  const project_display = readString(value.project_display);
  const first_work_date = readString(value.first_work_date);
  const status = readEmploymentStatus(value.status);
  if (
    !entry_id ||
    !employee_code ||
    !project_display ||
    !first_work_date ||
    !status ||
    typeof value.verified !== "boolean"
  ) {
    return null;
  }
  const transfers = Array.isArray(value.project_transfers)
    ? value.project_transfers
        .map(projectTransfer)
        .filter((item): item is WorkerPortalProjectTransfer => item !== null)
    : undefined;
  return {
    entry_id,
    employee_code,
    project_display,
    labor_type_display: readNullableString(value.labor_type_display),
    first_work_date,
    leave_date: readNullableString(value.leave_date),
    status,
    verified: value.verified,
    ...(transfers ? { project_transfers: transfers } : {}),
  };
}

function projectPortalHistory(raw: unknown): WorkerPortalHistory | null {
  const payload = unwrapDataEnvelope(raw);
  if (!isRecord(payload)) return null;
  if (!Array.isArray(payload.episodes)) return null;
  const episodes: WorkerPortalEpisode[] = [];
  for (const rawEpisode of payload.episodes) {
    const projected = projectEpisode(rawEpisode);
    if (!projected) return null;
    episodes.push(projected);
  }
  const total_episodes =
    typeof payload.total_episodes === "number" &&
    Number.isSafeInteger(payload.total_episodes) &&
    payload.total_episodes >= 0
      ? payload.total_episodes
      : episodes.length;
  return { episodes, total_episodes };
}

async function performRequest<T>(input: {
  url: string;
  init: RequestInit;
  fetchImpl: WorkerPortalFetch;
  project: (raw: unknown) => T | null;
}): Promise<WorkerPortalClientResult<T>> {
  let response: Response;
  try {
    response = await input.fetchImpl(input.url, input.init);
  } catch {
    return {
      ok: false,
      kind: "network_error",
      code: "NETWORK_ERROR",
      message: sanitizeWorkerErrorMessage("NETWORK_ERROR"),
    };
  }

  const body = await readJsonSafe(response);
  if (!response.ok) {
    return classifyFailure(response.status, body);
  }

  const projected = input.project(body);
  if (!projected) {
    return {
      ok: false,
      kind: "error",
      code: "INVALID_RESPONSE",
      status: response.status,
      message: sanitizeWorkerErrorMessage("INVALID_RESPONSE", response.status),
    };
  }
  return { ok: true, data: projected };
}

export async function fetchWorkerProvisionStatus(
  entryId: string,
  fetchImpl: WorkerPortalFetch = defaultFetch,
): Promise<WorkerPortalClientResult<WorkerEntryProvisionStatus>> {
  const trimmedId = typeof entryId === "string" ? entryId.trim() : "";
  if (!trimmedId) {
    return {
      ok: false,
      kind: "error",
      code: "INVALID_ENTRY_ID",
      status: 400,
      message: sanitizeWorkerErrorMessage("INVALID_ENTRY_ID", 400),
    };
  }
  return performRequest({
    url: `/api/direct-entry/entries/${encodeURIComponent(trimmedId)}/worker-account`,
    init: {
      method: "GET",
      cache: "no-store",
      credentials: "same-origin",
      headers: { Accept: "application/json" },
    },
    fetchImpl,
    project: projectProvisionStatus,
  });
}

export async function submitWorkerAccountProvision(
  entryId: string,
  body: WorkerProvisionRequest,
  fetchImpl: WorkerPortalFetch = defaultFetch,
): Promise<WorkerPortalClientResult<WorkerProvisionResult>> {
  const trimmedId = typeof entryId === "string" ? entryId.trim() : "";
  if (!trimmedId) {
    return {
      ok: false,
      kind: "error",
      code: "INVALID_ENTRY_ID",
      status: 400,
      message: sanitizeWorkerErrorMessage("INVALID_ENTRY_ID", 400),
    };
  }
  if (
    !body ||
    typeof body.expected_entry_version !== "number" ||
    !Number.isSafeInteger(body.expected_entry_version) ||
    body.expected_entry_version < 0 ||
    body.cccd_verified !== true ||
    typeof body.idempotency_key !== "string" ||
    body.idempotency_key.trim().length === 0
  ) {
    return {
      ok: false,
      kind: "error",
      code: "INVALID_PROVISION_REQUEST",
      status: 400,
      message: sanitizeWorkerErrorMessage("INVALID_PROVISION_REQUEST", 400),
    };
  }

  return performRequest({
    url: `/api/direct-entry/entries/${encodeURIComponent(trimmedId)}/worker-account`,
    init: {
      method: "POST",
      cache: "no-store",
      credentials: "same-origin",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        expected_entry_version: body.expected_entry_version,
        cccd_verified: true,
        idempotency_key: body.idempotency_key.trim(),
      }),
    },
    fetchImpl,
    project: projectProvisionResult,
  });
}

export async function fetchWorkerPortalProfile(
  fetchImpl: WorkerPortalFetch = defaultFetch,
): Promise<WorkerPortalClientResult<WorkerPortalProfile>> {
  return performRequest({
    url: "/api/worker/profile",
    init: {
      method: "GET",
      cache: "no-store",
      credentials: "same-origin",
      headers: { Accept: "application/json" },
    },
    fetchImpl,
    project: projectPortalProfile,
  });
}

export async function fetchWorkerPortalHistory(
  fetchImpl: WorkerPortalFetch = defaultFetch,
): Promise<WorkerPortalClientResult<WorkerPortalHistory>> {
  return performRequest({
    url: "/api/worker/history",
    init: {
      method: "GET",
      cache: "no-store",
      credentials: "same-origin",
      headers: { Accept: "application/json" },
    },
    fetchImpl,
    project: projectPortalHistory,
  });
}
