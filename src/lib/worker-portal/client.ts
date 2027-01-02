/**
 * Pure client-side access decision & transport helpers for Worker Portal (`/worker/**`)
 * and Direct Entry NLĐ provisioning controls.
 *
 * Uses strictly `import type` from `./contract.ts` so server constants never enter
 * client JavaScript bundles.
 */

import type { WorkerAccountState } from "../auth/direct-entry-v2.ts";
import type { WorkerIdentityStatus } from "../direct-entry/worker-identity-contract.ts";
import type {
  WorkerAccountSummaryDto,
  WorkerEntryAccountStatusDto,
  WorkerEntryLinkSummaryDto,
  WorkerEntryUiState,
  WorkerPortalEpisodeDetail,
  WorkerPortalEpisodeList,
  WorkerPortalEpisodeSummary,
  WorkerPortalProfile,
  WorkerPortalSalaryAdvanceEvidenceKind,
  WorkerPortalSalaryAdvanceEvidenceMimeType,
  WorkerPortalSalaryAdvanceEvidencePhoto,
  WorkerPortalSalaryAdvanceEvidenceReviewState,
  WorkerPortalSalaryAdvanceItem,
  WorkerPortalSalaryAdvanceList,
  WorkerPortalSalaryAdvancePaymentMethod,
  WorkerPortalSalaryAdvanceRequestState,
  WorkerPortalSalaryAdvanceSummary,
  WorkerPortalWorkdayCheckItem,
  WorkerPortalWorkdayCheckList,
  WorkerPortalWorkdayCheckPeriod,
  WorkerPortalWorkdayCheckWindowStatus,
  WorkerPortalWorkdayConfirmation,
  WorkerPortalWorkdayConfirmationState,
  WorkerPortalConfirmWorkdayResult,
  WorkerPortalConfirmPayslipBody,
  WorkerPortalConfirmPayslipResult,
  WorkerPortalPayslipAction,
  WorkerPortalPayslipBatchKind,
  WorkerPortalPayslipBatchKindFilter,
  WorkerPortalPayslipConfirmation,
  WorkerPortalPayslipConfirmationState,
  WorkerPortalPayslipDisputeSummary,
  WorkerPortalPayslipItem,
  WorkerPortalPayslipList,
  WorkerPortalPayslipNetDisposition,
  WorkerPortalPayslipPaymentStatus,
  WorkerPortalPayslipVisibleEvidence,
  WorkerProfileAccountStatusDto,
} from "./contract.ts";
import {
  sanitizeWorkerErrorMessage,
  sanitizeWorkerSensitiveText,
} from "./ui-helpers.ts";

export type {
  WorkerAccountState,
  WorkerAccountSummaryDto,
  WorkerEntryAccountStatusDto,
  WorkerEntryLinkSummaryDto,
  WorkerEntryUiState,
  WorkerIdentityStatus,
  WorkerPortalEpisodeDetail,
  WorkerPortalEpisodeList,
  WorkerPortalEpisodeSummary,
  WorkerPortalProfile,
  WorkerPortalSalaryAdvanceEvidenceKind,
  WorkerPortalSalaryAdvanceEvidenceMimeType,
  WorkerPortalSalaryAdvanceEvidencePhoto,
  WorkerPortalSalaryAdvanceEvidenceReviewState,
  WorkerPortalSalaryAdvanceItem,
  WorkerPortalSalaryAdvanceList,
  WorkerPortalSalaryAdvancePaymentMethod,
  WorkerPortalSalaryAdvanceRequestState,
  WorkerPortalSalaryAdvanceSummary,
  WorkerPortalWorkdayCheckItem,
  WorkerPortalWorkdayCheckList,
  WorkerPortalWorkdayCheckPeriod,
  WorkerPortalWorkdayCheckWindowStatus,
  WorkerPortalWorkdayConfirmation,
  WorkerPortalWorkdayConfirmationState,
  WorkerPortalConfirmWorkdayResult,
  WorkerPortalConfirmPayslipBody,
  WorkerPortalConfirmPayslipResult,
  WorkerPortalPayslipAction,
  WorkerPortalPayslipBatchKind,
  WorkerPortalPayslipBatchKindFilter,
  WorkerPortalPayslipConfirmation,
  WorkerPortalPayslipConfirmationState,
  WorkerPortalPayslipDisputeSummary,
  WorkerPortalPayslipItem,
  WorkerPortalPayslipList,
  WorkerPortalPayslipNetDisposition,
  WorkerPortalPayslipPaymentStatus,
  WorkerPortalPayslipVisibleEvidence,
  WorkerProfileAccountStatusDto,
};

export type WorkerProvisionResponseDto = {
  mode: "PROVISION_AUTH" | "ALREADY_ACTIVE";
  worker_account_id: string;
  worker_id?: string | null;
  worker_code?: string | null;
  login_username?: string | null;
  initial_password?: string;
  profile_version?: number | null;
  identity_status?: WorkerIdentityStatus | null;
  app_user_id: string;
  entry_id: string;
  link_id: string;
  cccd_masked: string;
  cccd_last4: string;
  display_name: string;
  account_state: WorkerAccountState;
  must_change_password: boolean;
  activated_at: string | null;
  auto_links_created_count?: number;
  resumed: boolean;
};

export type WorkerProfileProvisionResponseDto = Omit<
  WorkerProvisionResponseDto,
  "entry_id" | "link_id"
> & {
  entry_id: string | null;
  link_id: string | null;
};

export type WorkerProvisionRequestPayload = {
  expected_entry_version: number;
  reason?: string | null;
  idempotency_key: string;
  username?: string | null;
  initial_password?: string | null;
};

export type WorkerProfileProvisionRequestPayload = {
  expected_profile_version: number;
  reason?: string | null;
  idempotency_key: string;
  username?: string | null;
  initial_password?: string | null;
};

export type WorkerAdminSetUsernameResponseDto = {
  worker_account_id: string;
  login_username: string | null;
};

export type WorkerAdminResetPasswordRequestPayload = {
  new_password: string;
  new_password_confirm: string;
  reason?: string | null;
  idempotency_key: string;
};

export type WorkerAdminResetPasswordResponseDto = {
  replayed: boolean;
  worker_account_id: string;
  app_user_id: string;
  cccd_masked: string | null;
  cccd_last4: string | null;
  account_state: WorkerAccountState;
  session_revoked_before: string;
  version: number;
};

export type WorkerPortalFetch = (
  url: string,
  init: RequestInit,
) => Promise<Response>;

export type WorkerPortalClientFailure =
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
      current_version?: number;
    }
  | {
      ok: false;
      kind: "already_provisioned";
      code: string;
      status: number;
      message: string;
    }
  | {
      ok: false;
      kind: "reconciliation_required";
      code: string;
      status: number;
      message: string;
      reasons: string[];
    }
  | {
      ok: false;
      kind: "account_locked";
      code: string;
      status: number;
      message: string;
    }
  | {
      ok: false;
      kind: "invalid_cccd";
      code: string;
      status: number;
      message: string;
    }
  | {
      ok: false;
      kind: "indeterminate";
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

export type WorkerPortalClientResult<T> =
  | { ok: true; data: T }
  | WorkerPortalClientFailure;

const SESSION_EXPIRED_CODES = new Set([
  "UNAUTHENTICATED",
  "AUTH_UNAUTHENTICATED",
]);

const DISABLED_CODES = new Set([
  "NOT_FOUND",
  "WORKER_PORTAL_DISABLED",
  "WORKER_ATTENDANCE_DISABLED",
  "WORKER_ACCOUNT_NOT_FOUND",
  "WORKER_EPISODE_NOT_FOUND",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function defaultFetch(url: string, init: RequestInit): Promise<Response> {
  return fetch(url, init);
}

function readString(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

function readNullableString(value: unknown): string | null | undefined {
  if (value === null || value === undefined) return null;
  return typeof value === "string" ? value : undefined;
}

function readPosInt(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1
    ? value
    : null;
}

function readNonNegInt(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : null;
}

function readAccountState(value: unknown): WorkerAccountState | null {
  return value === "PROVISIONING" || value === "ACTIVE" || value === "LOCKED"
    ? value
    : null;
}

function readUiState(value: unknown): WorkerEntryUiState | null {
  return value === "NOT_CREATED" ||
    value === "ALREADY_CREATED" ||
    value === "NEEDS_RECONCILIATION"
    ? value
    : null;
}

function readEmploymentStatus(value: unknown): "ON" | "OFF" | "UNCONFIRMED" | null {
  return value === "ON" || value === "OFF" || value === "UNCONFIRMED"
    ? value
    : null;
}

function readIdentityStatus(value: unknown): WorkerIdentityStatus | null {
  return value === "VERIFIED" ||
    value === "PENDING_VERIFICATION" ||
    value === "LEGACY_UNVERIFIED"
    ? value
    : null;
}

function readOptionalRootProfileFields(payload: Record<string, unknown>): {
  ok: true;
  fields: {
    worker_id?: string | null;
    worker_code?: string | null;
    profile_version?: number | null;
    identity_status?: WorkerIdentityStatus | null;
  };
} | { ok: false } {
  const fields: {
    worker_id?: string | null;
    worker_code?: string | null;
    profile_version?: number | null;
    identity_status?: WorkerIdentityStatus | null;
  } = {};
  if (payload.worker_id !== undefined) {
    const worker_id = readNullableString(payload.worker_id);
    if (worker_id === undefined) return { ok: false };
    fields.worker_id = worker_id;
  }
  if (payload.worker_code !== undefined) {
    const worker_code = readNullableString(payload.worker_code);
    if (worker_code === undefined || (worker_code !== null && worker_code.trim() === "")) {
      return { ok: false };
    }
    fields.worker_code = worker_code;
  }
  if (payload.profile_version !== undefined) {
    if (payload.profile_version === null) {
      fields.profile_version = null;
    } else {
      const profile_version = readPosInt(payload.profile_version);
      if (profile_version === null) return { ok: false };
      fields.profile_version = profile_version;
    }
  }
  if (payload.identity_status !== undefined) {
    if (payload.identity_status === null) {
      fields.identity_status = null;
    } else {
      const identity_status = readIdentityStatus(payload.identity_status);
      if (!identity_status) return { ok: false };
      fields.identity_status = identity_status;
    }
  }
  return { ok: true, fields };
}

function extractErrorCode(body: unknown, status: number): string {
  if (isRecord(body) && typeof body.code === "string" && body.code.trim()) {
    return body.code.trim().toUpperCase();
  }
  if (status === 401) return "UNAUTHENTICATED";
  if (status === 403) return "WORKER_FORBIDDEN";
  if (status === 404) return "NOT_FOUND";
  if (status === 409) return "WORKER_PROFILE_CHANGED";
  return "WORKER_UNAVAILABLE";
}

function classifyFailure(
  status: number,
  body: unknown,
): Exclude<WorkerPortalClientFailure, { kind: "network_error" }> {
  const code = extractErrorCode(body, status);
  const message = sanitizeWorkerErrorMessage(code, status);

  if (status === 401 || SESSION_EXPIRED_CODES.has(code)) {
    return { ok: false, kind: "session_expired", code, status, message };
  }
  if (status === 403) {
    return { ok: false, kind: "forbidden", code, status, message };
  }
  if (status === 409) {
    if (code === "WORKER_PROFILE_CHANGED") {
      const current_version =
        isRecord(body) && typeof body.current_version === "number"
          ? body.current_version
          : undefined;
      return {
        ok: false,
        kind: "stale_profile",
        code,
        status,
        message,
        ...(current_version !== undefined ? { current_version } : {}),
      };
    }
    if (code === "WORKER_ACCOUNT_ALREADY_PROVISIONED") {
      return { ok: false, kind: "already_provisioned", code, status, message };
    }
    if (code === "WORKER_RECONCILIATION_REQUIRED") {
      const reasons =
        isRecord(body) && Array.isArray(body.reasons)
          ? body.reasons
              .filter((r): r is string => typeof r === "string")
              .map((r) => sanitizeWorkerSensitiveText(r))
          : [];
      return {
        ok: false,
        kind: "reconciliation_required",
        code,
        status,
        message,
        reasons,
      };
    }
    if (code === "WORKER_ACCOUNT_LOCKED") {
      return { ok: false, kind: "account_locked", code, status, message };
    }
    if (code === "WORKER_PROVISION_INDETERMINATE") {
      return { ok: false, kind: "indeterminate", code, status, message };
    }
  }
  if (status === 400 && code === "WORKER_CCCD_INVALID") {
    return { ok: false, kind: "invalid_cccd", code, status, message };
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

function projectAccountSummary(raw: unknown): WorkerAccountSummaryDto | null {
  if (!isRecord(raw)) return null;
  const worker_account_id = readString(raw.worker_account_id);
  const worker_id =
    raw.worker_id !== undefined ? readNullableString(raw.worker_id) : undefined;
  const app_user_id = readNullableString(raw.app_user_id);
  const display_name = readString(raw.display_name);
  const login_username =
    raw.login_username !== undefined ? readNullableString(raw.login_username) : undefined;
  const account_origin =
    raw.account_origin !== undefined ? readNullableString(raw.account_origin) : undefined;
  const registration_phone =
    raw.registration_phone !== undefined ? readNullableString(raw.registration_phone) : undefined;
  const cccd_masked = readNullableString(raw.cccd_masked);
  const cccd_last4 = readNullableString(raw.cccd_last4);
  const account_state = readAccountState(raw.account_state);
  const activated_at = readNullableString(raw.activated_at);
  const password_changed_at = readNullableString(raw.password_changed_at);
  const locked_at = readNullableString(raw.locked_at);
  const lock_reason = readNullableString(raw.lock_reason);
  const version = readPosInt(raw.version);
  const verified_episode_count = readNonNegInt(raw.verified_episode_count);
  if (
    !worker_account_id ||
    (raw.worker_id !== undefined && worker_id === undefined) ||
    app_user_id === undefined ||
    !display_name ||
    (raw.login_username !== undefined && login_username === undefined) ||
    (raw.account_origin !== undefined && account_origin === undefined) ||
    (raw.registration_phone !== undefined && registration_phone === undefined) ||
    cccd_masked === undefined ||
    cccd_last4 === undefined ||
    !account_state ||
    typeof raw.must_change_password !== "boolean" ||
    activated_at === undefined ||
    password_changed_at === undefined ||
    locked_at === undefined ||
    lock_reason === undefined ||
    version === null ||
    verified_episode_count === null
  ) {
    return null;
  }
  return {
    worker_account_id,
    ...(raw.worker_id !== undefined ? { worker_id: worker_id as string | null } : {}),
    app_user_id,
    display_name: sanitizeWorkerSensitiveText(display_name),
    ...(raw.login_username !== undefined
      ? { login_username: login_username as string | null }
      : {}),
    ...(raw.account_origin !== undefined
      ? { account_origin: account_origin as string | null }
      : {}),
    ...(raw.registration_phone !== undefined
      ? { registration_phone: registration_phone as string | null }
      : {}),
    cccd_masked: cccd_masked ? sanitizeWorkerSensitiveText(cccd_masked) : null,
    cccd_last4,
    account_state,
    must_change_password: raw.must_change_password,
    activated_at,
    password_changed_at,
    locked_at,
    lock_reason: lock_reason ? sanitizeWorkerSensitiveText(lock_reason) : null,
    version,
    verified_episode_count,
  };
}

function projectLinkSummary(raw: unknown): WorkerEntryLinkSummaryDto | null {
  if (!isRecord(raw)) return null;
  const link_id = readString(raw.link_id);
  const worker_account_id = readString(raw.worker_account_id);
  const link_state =
    raw.link_state === "VERIFIED" ||
    raw.link_state === "NEEDS_RECONCILIATION" ||
    raw.link_state === "REVOKED"
      ? raw.link_state
      : null;
  const verified_entry_version =
    raw.verified_entry_version === null || raw.verified_entry_version === undefined
      ? null
      : readPosInt(raw.verified_entry_version) ?? undefined;
  const verified_at = readNullableString(raw.verified_at);
  const revoked_at = readNullableString(raw.revoked_at);
  const revocation_reason = readNullableString(raw.revocation_reason);
  const reconciliation_reason = readNullableString(raw.reconciliation_reason);
  if (
    !link_id ||
    !worker_account_id ||
    !link_state ||
    verified_entry_version === undefined ||
    verified_at === undefined ||
    revoked_at === undefined ||
    revocation_reason === undefined ||
    reconciliation_reason === undefined
  ) {
    return null;
  }
  return {
    link_id,
    worker_account_id,
    link_state,
    verified_entry_version,
    verified_at,
    revoked_at,
    revocation_reason: revocation_reason
      ? sanitizeWorkerSensitiveText(revocation_reason)
      : null,
    reconciliation_reason: reconciliation_reason
      ? sanitizeWorkerSensitiveText(reconciliation_reason)
      : null,
  };
}

export function projectWorkerEntryStatusResponse(
  raw: unknown,
): WorkerEntryAccountStatusDto | null {
  const payload = isRecord(raw) && isRecord(raw.status) ? raw.status : raw;
  if (!isRecord(payload)) return null;
  const entry_id = readString(payload.entry_id);
  const entry_version = readPosInt(payload.entry_version);
  const rootMeta = readOptionalRootProfileFields(payload);
  const display_name = readString(payload.display_name);
  const project_id = readString(payload.project_id);
  const employee_code = readString(payload.employee_code);
  const cccd_masked = readNullableString(payload.cccd_masked);
  const cccd_last4 = readNullableString(payload.cccd_last4);
  const ui_state = readUiState(payload.ui_state);
  if (
    !entry_id ||
    entry_version === null ||
    !rootMeta.ok ||
    !display_name ||
    !project_id ||
    !employee_code ||
    cccd_masked === undefined ||
    cccd_last4 === undefined ||
    typeof payload.cccd_valid !== "boolean" ||
    !ui_state ||
    typeof payload.can_provision !== "boolean" ||
    (payload.can_manage_username !== undefined &&
      typeof payload.can_manage_username !== "boolean") ||
    typeof payload.entry_linked !== "boolean" ||
    !Array.isArray(payload.reconciliation_reasons) ||
    !payload.reconciliation_reasons.every((r) => typeof r === "string") ||
    !Array.isArray(payload.links)
  ) {
    return null;
  }

  let existing_account: WorkerAccountSummaryDto | null = null;
  if (payload.existing_account !== null && payload.existing_account !== undefined) {
    existing_account = projectAccountSummary(payload.existing_account);
    if (!existing_account) return null;
  }

  const links: WorkerEntryLinkSummaryDto[] = [];
  for (const item of payload.links) {
    const projected = projectLinkSummary(item);
    if (!projected) return null;
    links.push(projected);
  }

  return {
    entry_id,
    entry_version,
    ...rootMeta.fields,
    display_name: sanitizeWorkerSensitiveText(display_name),
    project_id,
    employee_code,
    cccd_masked: cccd_masked ? sanitizeWorkerSensitiveText(cccd_masked) : null,
    cccd_last4,
    cccd_valid: payload.cccd_valid,
    ui_state,
    can_provision: payload.can_provision,
    ...(typeof payload.can_manage_username === "boolean"
      ? { can_manage_username: payload.can_manage_username }
      : {}),
    entry_linked: payload.entry_linked,
    reconciliation_reasons: payload.reconciliation_reasons.map((r) =>
      sanitizeWorkerSensitiveText(r),
    ),
    existing_account,
    links,
  };
}

export function projectWorkerProfileStatusResponse(
  raw: unknown,
): WorkerProfileAccountStatusDto | null {
  const payload = isRecord(raw) && isRecord(raw.status) ? raw.status : raw;
  if (!isRecord(payload)) return null;
  const worker_id = readString(payload.worker_id);
  const worker_code = readString(payload.worker_code);
  const profile_version = readPosInt(payload.profile_version);
  const identity_status = readIdentityStatus(payload.identity_status);
  const display_name = readString(payload.display_name);
  const cccd_masked = readNullableString(payload.cccd_masked);
  const cccd_last4 = readNullableString(payload.cccd_last4);
  const ui_state = readUiState(payload.ui_state);
  const eligible_episode_count = readNonNegInt(payload.eligible_episode_count);
  const verified_episode_count = readNonNegInt(payload.verified_episode_count);
  if (
    !worker_id ||
    !worker_code ||
    profile_version === null ||
    !identity_status ||
    !display_name ||
    cccd_masked === undefined ||
    cccd_last4 === undefined ||
    typeof payload.cccd_valid !== "boolean" ||
    !ui_state ||
    typeof payload.can_provision !== "boolean" ||
    (payload.can_manage_username !== undefined &&
      typeof payload.can_manage_username !== "boolean") ||
    typeof payload.account_linked !== "boolean" ||
    !Array.isArray(payload.reconciliation_reasons) ||
    !payload.reconciliation_reasons.every((r) => typeof r === "string") ||
    eligible_episode_count === null ||
    verified_episode_count === null
  ) {
    return null;
  }

  let existing_account: WorkerAccountSummaryDto | null = null;
  if (payload.existing_account !== null && payload.existing_account !== undefined) {
    existing_account = projectAccountSummary(payload.existing_account);
    if (!existing_account) return null;
  }

  return {
    worker_id,
    worker_code,
    profile_version,
    identity_status,
    display_name: sanitizeWorkerSensitiveText(display_name),
    cccd_masked: cccd_masked ? sanitizeWorkerSensitiveText(cccd_masked) : null,
    cccd_last4,
    cccd_valid: payload.cccd_valid,
    ui_state,
    can_provision: payload.can_provision,
    ...(typeof payload.can_manage_username === "boolean"
      ? { can_manage_username: payload.can_manage_username }
      : {}),
    account_linked: payload.account_linked,
    reconciliation_reasons: payload.reconciliation_reasons.map((r) =>
      sanitizeWorkerSensitiveText(r),
    ),
    eligible_episode_count,
    verified_episode_count,
    existing_account,
  };
}

function projectProvisionEnvelope(
  raw: unknown,
  requireEntryAndLink: boolean,
): WorkerProfileProvisionResponseDto | null {
  if (!isRecord(raw) || raw.ok !== true || !isRecord(raw.provision)) return null;
  const p = raw.provision;
  const mode =
    p.mode === "PROVISION_AUTH" || p.mode === "ALREADY_ACTIVE" ? p.mode : null;
  const worker_account_id = readString(p.worker_account_id);
  const rootMeta = readOptionalRootProfileFields(p);
  const login_username =
    p.login_username !== undefined ? readNullableString(p.login_username) : undefined;
  const initial_password =
    p.initial_password !== undefined ? readString(p.initial_password) : undefined;
  const app_user_id = readString(p.app_user_id);
  const entry_id = readNullableString(p.entry_id);
  const link_id = readNullableString(p.link_id);
  const cccd_masked = readString(p.cccd_masked);
  const cccd_last4 = readString(p.cccd_last4);
  const display_name = readString(p.display_name);
  const account_state = readAccountState(p.account_state);
  const activated_at = readNullableString(p.activated_at);
  const auto_links_created_count =
    p.auto_links_created_count !== undefined
      ? readNonNegInt(p.auto_links_created_count)
      : undefined;
  if (
    !mode ||
    !worker_account_id ||
    !rootMeta.ok ||
    (p.login_username !== undefined && login_username === undefined) ||
    (p.initial_password !== undefined && !initial_password) ||
    !app_user_id ||
    entry_id === undefined ||
    link_id === undefined ||
    (requireEntryAndLink && (!entry_id || !link_id)) ||
    !cccd_masked ||
    !cccd_last4 ||
    !display_name ||
    !account_state ||
    typeof p.must_change_password !== "boolean" ||
    activated_at === undefined ||
    (p.auto_links_created_count !== undefined && auto_links_created_count === null) ||
    typeof p.resumed !== "boolean"
  ) {
    return null;
  }
  return {
    mode,
    worker_account_id,
    ...rootMeta.fields,
    ...(p.login_username !== undefined
      ? { login_username: login_username as string | null }
      : {}),
    ...(mode === "PROVISION_AUTH" && initial_password
      ? { initial_password }
      : {}),
    app_user_id,
    entry_id,
    link_id,
    cccd_masked: sanitizeWorkerSensitiveText(cccd_masked),
    cccd_last4,
    display_name: sanitizeWorkerSensitiveText(display_name),
    account_state,
    must_change_password: p.must_change_password,
    activated_at,
    ...(auto_links_created_count !== undefined && auto_links_created_count !== null
      ? { auto_links_created_count }
      : {}),
    resumed: p.resumed,
  };
}

export function projectWorkerProvisionResponse(
  raw: unknown,
): WorkerProvisionResponseDto | null {
  const projected = projectProvisionEnvelope(raw, true);
  if (!projected || !projected.entry_id || !projected.link_id) return null;
  return projected as WorkerProvisionResponseDto;
}

export function projectWorkerProfileProvisionResponse(
  raw: unknown,
): WorkerProfileProvisionResponseDto | null {
  return projectProvisionEnvelope(raw, false);
}

export function projectWorkerPortalProfileResponse(
  raw: unknown,
): WorkerPortalProfile | null {
  const p = isRecord(raw) && isRecord(raw.profile) ? raw.profile : raw;
  if (!isRecord(p)) return null;
  const worker_account_id = readString(p.worker_account_id);
  const rootMeta = readOptionalRootProfileFields(p);
  const app_user_id = readString(p.app_user_id);
  const display_name = readString(p.display_name);
  const login_username =
    p.login_username !== undefined ? readNullableString(p.login_username) : undefined;
  const account_origin =
    p.account_origin !== undefined ? readNullableString(p.account_origin) : undefined;
  const registration_phone =
    p.registration_phone !== undefined ? readNullableString(p.registration_phone) : undefined;
  const referral_code =
    p.referral_code !== undefined ? readNullableString(p.referral_code) : undefined;
  const cccd_masked = readNullableString(p.cccd_masked);
  const cccd_last4 = readNullableString(p.cccd_last4);
  const account_state = readAccountState(p.account_state);
  const activated_at = readNullableString(p.activated_at);
  const password_changed_at = readNullableString(p.password_changed_at);
  const verified_episode_count = readNonNegInt(p.verified_episode_count);
  const version = readPosInt(p.version);
  if (
    !worker_account_id ||
    !rootMeta.ok ||
    !app_user_id ||
    !display_name ||
    (p.login_username !== undefined && login_username === undefined) ||
    (p.account_origin !== undefined && account_origin === undefined) ||
    (p.registration_phone !== undefined && registration_phone === undefined) ||
    (p.referral_code !== undefined && referral_code === undefined) ||
    cccd_masked === undefined ||
    cccd_last4 === undefined ||
    !account_state ||
    activated_at === undefined ||
    typeof p.must_change_password !== "boolean" ||
    password_changed_at === undefined ||
    verified_episode_count === null ||
    version === null
  ) {
    return null;
  }
  return {
    worker_account_id,
    ...(rootMeta.fields.worker_id !== undefined
      ? { worker_id: rootMeta.fields.worker_id }
      : {}),
    ...(rootMeta.fields.worker_code !== undefined
      ? { worker_code: rootMeta.fields.worker_code }
      : {}),
    ...(p.login_username !== undefined
      ? { login_username: login_username as string | null }
      : {}),
    ...(p.account_origin !== undefined
      ? { account_origin: account_origin as string | null }
      : {}),
    ...(p.registration_phone !== undefined
      ? { registration_phone: registration_phone as string | null }
      : {}),
    ...(p.referral_code !== undefined
      ? { referral_code: referral_code as string | null }
      : {}),
    app_user_id,
    display_name: sanitizeWorkerSensitiveText(display_name),
    cccd_masked: cccd_masked ? sanitizeWorkerSensitiveText(cccd_masked) : null,
    cccd_last4,
    account_state,
    activated_at,
    must_change_password: p.must_change_password,
    password_changed_at,
    verified_episode_count,
    version,
  };
}

export function projectWorkerPortalEpisodesResponse(
  raw: unknown,
): WorkerPortalEpisodeList | null {
  if (!isRecord(raw)) return null;
  const worker_account_id = readString(raw.worker_account_id);
  const page = readPosInt(raw.page);
  const page_size = readPosInt(raw.page_size);
  const total = readNonNegInt(raw.total);
  if (
    !worker_account_id ||
    page === null ||
    page_size === null ||
    total === null ||
    !Array.isArray(raw.episodes)
  ) {
    return null;
  }
  const episodes: WorkerPortalEpisodeSummary[] = [];
  for (const item of raw.episodes) {
    if (!isRecord(item)) return null;
    const entry_id = readString(item.entry_id);
    const link_id = readString(item.link_id);
    const employee_code = readString(item.employee_code);
    const project_id = readString(item.project_id);
    const project_name = readString(item.project_name);
    const first_work_date = readString(item.first_work_date);
    const labor_type = readString(item.labor_type);
    const labor_type_display = readString(item.labor_type_display);
    const provider_type = readString(item.provider_type);
    const employment_status = readEmploymentStatus(item.employment_status);
    const employment_status_effective_date = readNullableString(
      item.employment_status_effective_date,
    );
    const leave_date = readNullableString(item.leave_date);
    const verified_at = readString(item.verified_at);
    const entry_version = readPosInt(item.entry_version);
    if (
      !entry_id ||
      !link_id ||
      !employee_code ||
      !project_id ||
      !project_name ||
      !first_work_date ||
      !labor_type ||
      !labor_type_display ||
      !provider_type ||
      !employment_status ||
      employment_status_effective_date === undefined ||
      leave_date === undefined ||
      !verified_at ||
      entry_version === null
    ) {
      return null;
    }
    episodes.push({
      entry_id,
      link_id,
      employee_code,
      project_id,
      project_name: sanitizeWorkerSensitiveText(project_name),
      first_work_date,
      labor_type,
      labor_type_display: sanitizeWorkerSensitiveText(labor_type_display),
      provider_type,
      employment_status,
      employment_status_effective_date,
      leave_date,
      verified_at,
      entry_version,
    });
  }
  return {
    worker_account_id,
    page,
    page_size,
    total,
    episodes,
  };
}

export function projectWorkerPortalEpisodeDetailResponse(
  raw: unknown,
): WorkerPortalEpisodeDetail | null {
  const e = isRecord(raw) && isRecord(raw.episode) ? raw.episode : raw;
  if (!isRecord(e)) return null;
  const worker_account_id = readString(e.worker_account_id);
  const entry_id = readString(e.entry_id);
  const link_id = readString(e.link_id);
  const verified_at = readString(e.verified_at);
  const employee_code = readString(e.employee_code);
  const project_id = readString(e.project_id);
  const project_name = readString(e.project_name);
  const first_work_date = readString(e.first_work_date);
  const labor_type = readString(e.labor_type);
  const labor_type_display = readString(e.labor_type_display);
  const provider_type = readString(e.provider_type);
  const team_name = readNullableString(e.team_name);
  const recruiter_name = readNullableString(e.recruiter_name);
  const employment_status = readEmploymentStatus(e.employment_status);
  const employment_status_effective_date = readNullableString(
    e.employment_status_effective_date,
  );
  const leave_date = readNullableString(e.leave_date);
  const display_name = readString(e.display_name);
  const gender = readNullableString(e.gender);
  const date_of_birth = readNullableString(e.date_of_birth);
  const cccd_masked = readNullableString(e.cccd_masked);
  const cccd_last4 = readNullableString(e.cccd_last4);
  const address_masked = readNullableString(e.address_masked);
  const phone_masked = readNullableString(e.phone_masked);
  const entry_version = readPosInt(e.entry_version);
  if (
    !worker_account_id ||
    !entry_id ||
    !link_id ||
    !verified_at ||
    !employee_code ||
    !project_id ||
    !project_name ||
    !first_work_date ||
    !labor_type ||
    !labor_type_display ||
    !provider_type ||
    team_name === undefined ||
    recruiter_name === undefined ||
    !employment_status ||
    employment_status_effective_date === undefined ||
    leave_date === undefined ||
    !display_name ||
    gender === undefined ||
    date_of_birth === undefined ||
    cccd_masked === undefined ||
    cccd_last4 === undefined ||
    address_masked === undefined ||
    phone_masked === undefined ||
    entry_version === null ||
    !Array.isArray(e.employment_status_history)
  ) {
    return null;
  }

  const employment_status_history: WorkerPortalEpisodeDetail["employment_status_history"] =
    [];
  for (const ev of e.employment_status_history) {
    if (!isRecord(ev) || "leave_reason_text" in ev) return null;
    const event_id = readString(ev.event_id);
    const status = readEmploymentStatus(ev.status);
    const effective_date = readNullableString(ev.effective_date);
    const ev_leave_date = readNullableString(ev.leave_date);
    const version = readPosInt(ev.version);
    const applied_at = readString(ev.applied_at);
    if (
      !event_id ||
      !status ||
      effective_date === undefined ||
      ev_leave_date === undefined ||
      version === null ||
      !applied_at
    ) {
      return null;
    }
    employment_status_history.push({
      event_id,
      status,
      effective_date,
      leave_date: ev_leave_date,
      version,
      applied_at,
    });
  }

  return {
    worker_account_id,
    entry_id,
    link_id,
    verified_at,
    employee_code,
    project_id,
    project_name: sanitizeWorkerSensitiveText(project_name),
    first_work_date,
    labor_type,
    labor_type_display: sanitizeWorkerSensitiveText(labor_type_display),
    provider_type,
    team_name: team_name ? sanitizeWorkerSensitiveText(team_name) : null,
    recruiter_name: recruiter_name ? sanitizeWorkerSensitiveText(recruiter_name) : null,
    employment_status,
    employment_status_effective_date,
    leave_date,
    display_name: sanitizeWorkerSensitiveText(display_name),
    gender,
    date_of_birth,
    cccd_masked: cccd_masked ? sanitizeWorkerSensitiveText(cccd_masked) : null,
    cccd_last4,
    address_masked: address_masked ? sanitizeWorkerSensitiveText(address_masked) : null,
    phone_masked: phone_masked ? sanitizeWorkerSensitiveText(phone_masked) : null,
    entry_version,
    employment_status_history,
  };
}

async function performWorkerRequest<T>(
  url: string,
  init: RequestInit,
  projector: (raw: unknown) => T | null,
  fetchFn: WorkerPortalFetch = defaultFetch,
): Promise<WorkerPortalClientResult<T>> {
  let response: Response;
  try {
    response = await fetchFn(url, init);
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

  const projected = projector(body);
  if (!projected) {
    return {
      ok: false,
      kind: "error",
      code: "WORKER_UNAVAILABLE",
      status: response.status,
      message: sanitizeWorkerErrorMessage("WORKER_UNAVAILABLE"),
    };
  }
  return { ok: true, data: projected };
}

export async function fetchWorkerProvisionStatus(
  entryId: string,
  fetchFn: WorkerPortalFetch = defaultFetch,
): Promise<WorkerPortalClientResult<WorkerEntryAccountStatusDto>> {
  return performWorkerRequest(
    `/api/direct-entry/entries/${encodeURIComponent(entryId)}/worker-account`,
    { method: "GET", credentials: "same-origin", cache: "no-store" },
    projectWorkerEntryStatusResponse,
    fetchFn,
  );
}

export async function submitWorkerAccountProvision(
  entryId: string,
  body: WorkerProvisionRequestPayload,
  fetchFn: WorkerPortalFetch = defaultFetch,
): Promise<WorkerPortalClientResult<WorkerProvisionResponseDto>> {
  return performWorkerRequest(
    `/api/direct-entry/entries/${encodeURIComponent(entryId)}/worker-account/provision`,
    {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": body.idempotency_key,
      },
      body: JSON.stringify({
        expected_entry_version: body.expected_entry_version,
        reason: body.reason ?? null,
        idempotency_key: body.idempotency_key,
        ...(body.username !== undefined && body.username !== null && body.username.trim() !== ""
          ? { username: body.username.trim().toLowerCase() }
          : {}),
        ...(body.initial_password !== undefined &&
        body.initial_password !== null &&
        body.initial_password.length > 0
          ? { initial_password: body.initial_password }
          : {}),
      }),
    },
    projectWorkerProvisionResponse,
    fetchFn,
  );
}

export async function fetchWorkerProfileAccountStatus(
  workerId: string,
  fetchFn: WorkerPortalFetch = defaultFetch,
): Promise<WorkerPortalClientResult<WorkerProfileAccountStatusDto>> {
  return performWorkerRequest(
    `/api/direct-entry/worker-profiles/${encodeURIComponent(workerId)}/worker-account`,
    { method: "GET", credentials: "same-origin", cache: "no-store" },
    projectWorkerProfileStatusResponse,
    fetchFn,
  );
}

export async function submitWorkerProfileAccountProvision(
  workerId: string,
  body: WorkerProfileProvisionRequestPayload,
  fetchFn: WorkerPortalFetch = defaultFetch,
): Promise<WorkerPortalClientResult<WorkerProfileProvisionResponseDto>> {
  return performWorkerRequest(
    `/api/direct-entry/worker-profiles/${encodeURIComponent(workerId)}/worker-account/provision`,
    {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": body.idempotency_key,
      },
      body: JSON.stringify({
        expected_profile_version: body.expected_profile_version,
        reason: body.reason ?? null,
        idempotency_key: body.idempotency_key,
        ...(body.username !== undefined && body.username !== null && body.username.trim() !== ""
          ? { username: body.username.trim().toLowerCase() }
          : {}),
        ...(body.initial_password !== undefined &&
        body.initial_password !== null &&
        body.initial_password.length > 0
          ? { initial_password: body.initial_password }
          : {}),
      }),
    },
    projectWorkerProfileProvisionResponse,
    fetchFn,
  );
}

export function projectWorkerAdminResetPasswordResponse(
  raw: unknown,
): WorkerAdminResetPasswordResponseDto | null {
  if (!isRecord(raw) || raw.ok !== true || !isRecord(raw.reset)) return null;
  const r = raw.reset;
  const worker_account_id = readString(r.worker_account_id);
  const app_user_id = readString(r.app_user_id);
  const cccd_masked = readNullableString(r.cccd_masked);
  const cccd_last4 = readNullableString(r.cccd_last4);
  const account_state = readAccountState(r.account_state);
  const session_revoked_before = readString(r.session_revoked_before);
  const version = readPosInt(r.version);
  if (
    !worker_account_id ||
    !app_user_id ||
    cccd_masked === undefined ||
    cccd_last4 === undefined ||
    !account_state ||
    !session_revoked_before ||
    version === null
  ) {
    return null;
  }
  return {
    replayed: raw.replayed === true,
    worker_account_id,
    app_user_id,
    cccd_masked: cccd_masked ? sanitizeWorkerSensitiveText(cccd_masked) : null,
    cccd_last4,
    account_state,
    session_revoked_before,
    version,
  };
}

export type WorkerAdminCorrectCccdResponseDto = {
  worker_account_id: string;
  cccd_masked: string;
  cccd_last4: string;
  previous_cccd_masked: string | null;
  identity_status?: WorkerIdentityStatus | null;
  preserved_verified_link_count: number;
  version: number;
};

export function projectWorkerAdminCorrectCccdResponse(
  raw: unknown,
): WorkerAdminCorrectCccdResponseDto | null {
  if (!isRecord(raw) || raw.ok !== true || !isRecord(raw.correction)) return null;
  const c = raw.correction;
  const worker_account_id = readString(c.worker_account_id);
  const cccd_masked = readString(c.cccd_masked);
  const cccd_last4 = readString(c.cccd_last4);
  const previous_cccd_masked = readNullableString(c.previous_cccd_masked);
  const identity_status =
    c.identity_status !== undefined
      ? c.identity_status === null
        ? null
        : readIdentityStatus(c.identity_status) ?? undefined
      : undefined;
  const preserved_verified_link_count = readNonNegInt(c.preserved_verified_link_count);
  const version = readPosInt(c.version);
  if (
    !worker_account_id ||
    !cccd_masked ||
    !cccd_last4 ||
    previous_cccd_masked === undefined ||
    (c.identity_status !== undefined && identity_status === undefined) ||
    preserved_verified_link_count === null ||
    version === null
  ) {
    return null;
  }
  return {
    worker_account_id,
    cccd_masked: sanitizeWorkerSensitiveText(cccd_masked),
    cccd_last4,
    previous_cccd_masked: previous_cccd_masked
      ? sanitizeWorkerSensitiveText(previous_cccd_masked)
      : null,
    ...(c.identity_status !== undefined
      ? { identity_status: identity_status as WorkerIdentityStatus | null }
      : {}),
    preserved_verified_link_count,
    version,
  };
}

export async function submitAdminCorrectWorkerCccd(
  workerAccountId: string,
  body: {
    new_cccd: string;
    reason?: string | null;
    idempotency_key: string;
  },
  fetchFn: WorkerPortalFetch = defaultFetch,
): Promise<WorkerPortalClientResult<WorkerAdminCorrectCccdResponseDto>> {
  return performWorkerRequest(
    `/api/admin/worker-accounts/${encodeURIComponent(workerAccountId)}/correct-cccd`,
    {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": body.idempotency_key,
      },
      body: JSON.stringify({
        new_cccd: body.new_cccd,
        reason: body.reason ?? null,
        idempotency_key: body.idempotency_key,
      }),
    },
    projectWorkerAdminCorrectCccdResponse,
    fetchFn,
  );
}

export async function submitAdminResetWorkerPassword(
  workerAccountId: string,
  body: WorkerAdminResetPasswordRequestPayload,
  fetchFn: WorkerPortalFetch = defaultFetch,
): Promise<WorkerPortalClientResult<WorkerAdminResetPasswordResponseDto>> {
  return performWorkerRequest(
    `/api/admin/worker-accounts/${encodeURIComponent(workerAccountId)}/reset-password`,
    {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": body.idempotency_key,
      },
      body: JSON.stringify({
        new_password: body.new_password,
        new_password_confirm: body.new_password_confirm,
        reason: body.reason ?? null,
        idempotency_key: body.idempotency_key,
      }),
    },
    projectWorkerAdminResetPasswordResponse,
    fetchFn,
  );
}

export function projectWorkerAdminSetUsernameResponse(
  raw: unknown,
): WorkerAdminSetUsernameResponseDto | null {
  if (!isRecord(raw) || raw.ok !== true) return null;
  const worker_account_id = readString(raw.worker_account_id);
  const login_username = readNullableString(raw.login_username);
  if (!worker_account_id || login_username === undefined) return null;
  return {
    worker_account_id,
    login_username,
  };
}

export async function submitAdminSetWorkerUsername(
  workerAccountId: string,
  username: string | null,
  fetchFn: WorkerPortalFetch = defaultFetch,
): Promise<WorkerPortalClientResult<WorkerAdminSetUsernameResponseDto>> {
  return performWorkerRequest(
    `/api/admin/worker-accounts/${encodeURIComponent(workerAccountId)}/username`,
    {
      method: "PATCH",
      credentials: "same-origin",
      cache: "no-store",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        username: username !== null && username.trim() !== "" ? username.trim().toLowerCase() : null,
      }),
    },
    projectWorkerAdminSetUsernameResponse,
    fetchFn,
  );
}

export async function fetchWorkerPortalProfile(
  fetchFn: WorkerPortalFetch = defaultFetch,
): Promise<WorkerPortalClientResult<WorkerPortalProfile>> {
  return performWorkerRequest(
    "/api/worker/profile",
    { method: "GET", credentials: "same-origin", cache: "no-store" },
    projectWorkerPortalProfileResponse,
    fetchFn,
  );
}

export async function fetchWorkerPortalEpisodes(
  params?: { page?: number; pageSize?: number },
  fetchFn: WorkerPortalFetch = defaultFetch,
): Promise<WorkerPortalClientResult<WorkerPortalEpisodeList>> {
  const page = params?.page ?? 1;
  const pageSize = params?.pageSize ?? 25;
  return performWorkerRequest(
    `/api/worker/episodes?page=${encodeURIComponent(String(page))}&page_size=${encodeURIComponent(String(pageSize))}`,
    { method: "GET", credentials: "same-origin", cache: "no-store" },
    projectWorkerPortalEpisodesResponse,
    fetchFn,
  );
}

export async function fetchWorkerPortalEpisodeDetail(
  entryId: string,
  fetchFn: WorkerPortalFetch = defaultFetch,
): Promise<WorkerPortalClientResult<WorkerPortalEpisodeDetail>> {
  return performWorkerRequest(
    `/api/worker/episodes/${encodeURIComponent(entryId)}`,
    { method: "GET", credentials: "same-origin", cache: "no-store" },
    projectWorkerPortalEpisodeDetailResponse,
    fetchFn,
  );
}

const SALARY_ADVANCE_MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const SALARY_ADVANCE_DATE_RE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

function readNonNegDecimalString(value: unknown): string | null {
  return typeof value === "string" && /^\d+$/.test(value) ? value : null;
}

export function projectWorkerPortalSalaryAdvancesResponse(
  raw: unknown,
): WorkerPortalSalaryAdvanceList | null {
  if (!isRecord(raw)) return null;
  const worker_account_id = readString(raw.worker_account_id);
  const page = readPosInt(raw.page);
  const page_size = readPosInt(raw.page_size);
  const total = readNonNegInt(raw.total);
  const month =
    raw.month === null
      ? null
      : typeof raw.month === "string" && SALARY_ADVANCE_MONTH_RE.test(raw.month)
        ? raw.month
        : undefined;
  if (
    !worker_account_id ||
    page === null ||
    page_size === null ||
    total === null ||
    month === undefined ||
    !Array.isArray(raw.available_months) ||
    !isRecord(raw.summary) ||
    !Array.isArray(raw.items)
  ) {
    return null;
  }

  const available_months: string[] = [];
  for (const m of raw.available_months) {
    if (typeof m !== "string" || !SALARY_ADVANCE_MONTH_RE.test(m)) return null;
    available_months.push(m);
  }

  const s = raw.summary;
  const total_count = readNonNegInt(s.total_count);
  const approved_count = readNonNegInt(s.approved_count);
  const approved_amount_vnd = readNonNegDecimalString(s.approved_amount_vnd);
  const disbursed_count = readNonNegInt(s.disbursed_count);
  const disbursed_amount_vnd = readNonNegDecimalString(s.disbursed_amount_vnd);
  const pending_count = readNonNegInt(s.pending_count);
  const this_month_amount_vnd = readNonNegDecimalString(s.this_month_amount_vnd);
  if (
    total_count === null ||
    approved_count === null ||
    approved_amount_vnd === null ||
    disbursed_count === null ||
    disbursed_amount_vnd === null ||
    pending_count === null ||
    this_month_amount_vnd === null
  ) {
    return null;
  }

  const items: WorkerPortalSalaryAdvanceItem[] = [];
  for (const entry of raw.items) {
    if (!isRecord(entry)) return null;
    const request_id = readString(entry.request_id);
    const voucher_code = readString(entry.voucher_code);
    const worker_entry_id = readString(entry.worker_entry_id);
    const employee_code = readString(entry.employee_code);
    const project_id = readString(entry.project_id);
    const project_name = readString(entry.project_name);
    const requested_amount_vnd = readNonNegDecimalString(entry.requested_amount_vnd);
    const payment_method =
      entry.payment_method === "CASH" || entry.payment_method === "BANK_TRANSFER"
        ? entry.payment_method
        : null;
    const request_state =
      entry.request_state === "OPEN" ||
      entry.request_state === "NEEDS_INFO" ||
      entry.request_state === "APPROVED" ||
      entry.request_state === "REJECTED" ||
      entry.request_state === "HANDLED_EXTERNALLY"
        ? entry.request_state
        : null;
    const evidence_review_state =
      entry.evidence_review_state === "NOT_UPLOADED" ||
      entry.evidence_review_state === "PENDING_REVIEW" ||
      entry.evidence_review_state === "REVIEWED" ||
      entry.evidence_review_state === "RETAKE_REQUIRED"
        ? entry.evidence_review_state
        : null;
    const is_disbursed =
      typeof entry.is_disbursed === "boolean" ? entry.is_disbursed : null;
    const disbursed_at = readNullableString(entry.disbursed_at);
    const decided_at = readNullableString(entry.decided_at);
    const created_at = readString(entry.created_at);
    const effective_date =
      typeof entry.effective_date === "string" &&
      SALARY_ADVANCE_DATE_RE.test(entry.effective_date)
        ? entry.effective_date
        : null;
    if (
      !request_id ||
      !voucher_code ||
      !worker_entry_id ||
      !employee_code ||
      !project_id ||
      !project_name ||
      !requested_amount_vnd ||
      !payment_method ||
      !request_state ||
      !evidence_review_state ||
      is_disbursed === null ||
      disbursed_at === undefined ||
      decided_at === undefined ||
      !created_at ||
      !effective_date ||
      !Array.isArray(entry.evidence_photos)
    ) {
      return null;
    }

    const evidence_photos: WorkerPortalSalaryAdvanceEvidencePhoto[] = [];
    for (const p of entry.evidence_photos) {
      if (!isRecord(p)) return null;
      const version = readPosInt(p.version);
      const evidence_kind =
        p.evidence_kind === "CASH_HANDOVER_PHOTO" ||
        p.evidence_kind === "BANK_TRANSFER_RECEIPT"
          ? p.evidence_kind
          : null;
      const mime_type =
        p.mime_type === "image/jpeg" || p.mime_type === "image/png"
          ? p.mime_type
          : null;
      const size_bytes = readPosInt(p.size_bytes);
      const uploaded_at = readString(p.uploaded_at);
      const preview_url = readString(p.preview_url);
      const expectedPrefix = `/api/worker/salary-advances/${request_id}/evidence/${version}/preview`;
      if (
        version === null ||
        version > 1_000_000 ||
        !evidence_kind ||
        !mime_type ||
        size_bytes === null ||
        !uploaded_at ||
        preview_url !== expectedPrefix
      ) {
        return null;
      }
      evidence_photos.push({
        version,
        evidence_kind,
        mime_type,
        size_bytes,
        uploaded_at,
        preview_url,
      });
    }

    items.push({
      request_id,
      voucher_code: sanitizeWorkerSensitiveText(voucher_code),
      worker_entry_id,
      employee_code: sanitizeWorkerSensitiveText(employee_code),
      project_id: sanitizeWorkerSensitiveText(project_id),
      project_name: sanitizeWorkerSensitiveText(project_name),
      requested_amount_vnd,
      payment_method,
      request_state,
      evidence_review_state,
      is_disbursed,
      disbursed_at,
      decided_at,
      created_at,
      effective_date,
      evidence_photos,
    });
  }

  return {
    worker_account_id,
    page,
    page_size,
    total,
    month,
    available_months,
    summary: {
      total_count,
      approved_count,
      approved_amount_vnd,
      disbursed_count,
      disbursed_amount_vnd,
      pending_count,
      this_month_amount_vnd,
    },
    items,
  };
}

export async function fetchWorkerPortalSalaryAdvances(
  params?: { month?: string | null; page?: number; pageSize?: number },
  fetchFn: WorkerPortalFetch = defaultFetch,
): Promise<WorkerPortalClientResult<WorkerPortalSalaryAdvanceList>> {
  const page = params?.page ?? 1;
  const pageSize = params?.pageSize ?? 25;
  const search = new URLSearchParams();
  search.set("page", String(page));
  search.set("page_size", String(pageSize));
  if (params?.month && params.month !== "ALL") {
    search.set("month", params.month);
  }
  return performWorkerRequest(
    `/api/worker/salary-advances?${search.toString()}`,
    { method: "GET", credentials: "same-origin", cache: "no-store" },
    projectWorkerPortalSalaryAdvancesResponse,
    fetchFn,
  );
}
