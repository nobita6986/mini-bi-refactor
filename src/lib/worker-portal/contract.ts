import {
  validateClientBusinessPayload,
  type WorkerAccountState,
} from "../auth/direct-entry-v2.ts";
import {
  hasExactKeysWithOptionalReason,
  projectOptionalActionReason,
} from "../direct-entry/action-reason.ts";
import type { WorkerIdentityStatus } from "../direct-entry/worker-identity-contract.ts";
import { isUuid } from "../http/direct-entry-api-guard.ts";

/**
 * Initial password for newly provisioned Worker Portal accounts.
 * Server-only usage in provisioning/auth; NEVER log, audit, persist in DB, or return in any HTTP response.
 */
export const WORKER_INITIAL_PASSWORD = "hrp12345";

export const WORKER_MAX_BODY_BYTES = 16 * 1024;
export const WORKER_PASSWORD_MIN_LENGTH = 8;
export const WORKER_PASSWORD_MAX_BYTES = 1024;

export const WORKER_DISALLOWED_AUTHORITY_HEADERS = [
  "x-app-user-id",
  "x-actor-id",
  "x-auth-subject",
  "x-user-id",
  "x-capabilities",
  "x-scope",
  "x-authority-source",
  "x-department-id",
  "x-department-key",
  "x-vendor-id",
  "x-collaborator-id",
  "x-partner-id",
  "x-partner-kind",
  "x-worker-account-id",
] as const;

const FORBIDDEN_WORKER_OVERRIDE_KEYS = new Set([
  "workeraccountid",
  "partneraccountid",
  "partnerid",
  "partnerkind",
  "vendorid",
  "collaboratorid",
  "accountstate",
  "mustchangepassword",
  "activatedat",
  "enabled",
  "active",
  "sessionrevokedbefore",
  "internallogincode",
  "authemail",
  "verifiedcccdsnapshot",
  "linkstate",
]);

const CONTROL_CHAR_PATTERN = /[\x00-\x1f\x7f]/;
const CCCD_STRICT_12_PATTERN = /^[0-9]{12}$/;
const LOGIN_CODE_PATTERN = /^nld_[a-f0-9]{32}$/;
const WORKER_USERNAME_UID_PATTERN = /^[a-z0-9][a-z0-9._-]{2,31}$/;

/**
 * Normalizes and validates an optional custom worker UID username.
 * - `null` / `undefined` / blank string -> `{ ok: true, value: null }`
 * - Valid ASCII UID (`^[a-z0-9][a-z0-9._-]{2,31}$`, not 12-digit CCCD, not `nld_*`, not `__system_vendor__`)
 *   -> `{ ok: true, value: normalized }`
 * - Otherwise -> `{ ok: false }`
 */
export function normalizeWorkerUsername(
  raw: unknown,
): { ok: true; value: string | null } | { ok: false } {
  if (raw === null || raw === undefined) {
    return { ok: true, value: null };
  }
  if (typeof raw !== "string") {
    return { ok: false };
  }
  const trimmed = raw.trim();
  if (trimmed === "") {
    return { ok: true, value: null };
  }
  const lowered = trimmed.toLowerCase();
  if (
    !WORKER_USERNAME_UID_PATTERN.test(lowered) ||
    CCCD_STRICT_12_PATTERN.test(lowered) ||
    lowered.startsWith("nld_") ||
    lowered === "__system_vendor__"
  ) {
    return { ok: false };
  }
  return { ok: true, value: lowered };
}

/**
 * Normalizes a Vietnamese 12-digit CCCD string by stripping whitespace, `.`, and `-`,
 * preserving leading zeros strictly as ASCII text (never parsed as a number).
 */
export function normalizeWorkerCccd(raw: string): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw.replace(/[\s.-]+/g, "");
  return CCCD_STRICT_12_PATTERN.test(cleaned) ? cleaned : null;
}

/**
 * Masks a 12-digit CCCD as `********XXXX`. Returns `************` if input is not 12 ASCII digits.
 */
export function maskWorkerCccd(cccd: string): string {
  if (typeof cccd === "string" && CCCD_STRICT_12_PATTERN.test(cccd)) {
    return `********${cccd.slice(-4)}`;
  }
  return "************";
}

export type WorkerPortalErrorCode =
  | "NOT_FOUND"
  | "CSRF_REJECTED"
  | "UNAUTHENTICATED"
  | "ACTOR_DISABLED"
  | "ACTOR_NOT_AVAILABLE"
  | "CLIENT_AUTHORITY_FIELD_FORBIDDEN"
  | "IDEMPOTENCY_KEY_MISMATCH"
  | "WORKER_INVALID"
  | "WORKER_CCCD_INVALID"
  | "WORKER_CCCD_CONFIRMATION_REQUIRED"
  | "WORKER_PASSWORD_INVALID"
  | "WORKER_USERNAME_INVALID"
  | "WORKER_USERNAME_TAKEN"
  | "WORKER_PROFILE_CHANGED"
  | "WORKER_RECONCILIATION_REQUIRED"
  | "WORKER_IDENTITY_REVIEW_REQUIRED"
  | "WORKER_ACCOUNT_NOT_FOUND"
  | "WORKER_ACCOUNT_LOCKED"
  | "WORKER_ACCOUNT_ALREADY_PROVISIONED"
  | "WORKER_AUTH_CONFLICT"
  | "WORKER_PROVISION_INDETERMINATE"
  | "WORKER_EPISODE_NOT_FOUND"
  | "WORKDAY_ROW_NOT_FOUND"
  | "WORKDAY_ROW_DISPUTED"
  | "WORKDAY_CHECK_FINALIZED"
  | "WORKDAY_PAYSLIP_ROW_NOT_FOUND"
  | "WORKDAY_PAYSLIP_ROW_DISPUTED"
  | "WORKER_FORBIDDEN"
  | "PARTNER_FORBIDDEN"
  | "DIRECT_ENTRY_FORBIDDEN"
  | "WORKER_UNAVAILABLE";

export function workerPortalHttpStatusForError(code: WorkerPortalErrorCode): number {
  switch (code) {
    case "NOT_FOUND":
    case "WORKER_ACCOUNT_NOT_FOUND":
    case "WORKER_EPISODE_NOT_FOUND":
    case "WORKDAY_ROW_NOT_FOUND":
    case "WORKDAY_PAYSLIP_ROW_NOT_FOUND":
      return 404;
    case "UNAUTHENTICATED":
      return 401;
    case "CSRF_REJECTED":
    case "ACTOR_DISABLED":
    case "ACTOR_NOT_AVAILABLE":
    case "WORKER_FORBIDDEN":
    case "PARTNER_FORBIDDEN":
    case "DIRECT_ENTRY_FORBIDDEN":
      return 403;
    case "CLIENT_AUTHORITY_FIELD_FORBIDDEN":
    case "IDEMPOTENCY_KEY_MISMATCH":
    case "WORKER_INVALID":
    case "WORKER_CCCD_INVALID":
    case "WORKER_CCCD_CONFIRMATION_REQUIRED":
    case "WORKER_PASSWORD_INVALID":
    case "WORKER_USERNAME_INVALID":
      return 400;
    case "WORKER_USERNAME_TAKEN":
    case "WORKER_PROFILE_CHANGED":
    case "WORKER_RECONCILIATION_REQUIRED":
    case "WORKER_IDENTITY_REVIEW_REQUIRED":
    case "WORKER_ACCOUNT_LOCKED":
    case "WORKER_ACCOUNT_ALREADY_PROVISIONED":
    case "WORKER_AUTH_CONFLICT":
    case "WORKER_PROVISION_INDETERMINATE":
    case "WORKDAY_ROW_DISPUTED":
    case "WORKDAY_CHECK_FINALIZED":
    case "WORKDAY_PAYSLIP_ROW_DISPUTED":
      return 409;
    case "WORKER_UNAVAILABLE":
    default:
      return 503;
  }
}

export type WorkerErrorDetails = {
  current_version?: number;
  reasons?: string[];
};

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function containsForbiddenWorkerPayloadKey(value: unknown): boolean {
  if (!validateClientBusinessPayload(value).ok) {
    return true;
  }
  const seen = new Set<object>();
  const visit = (current: unknown): boolean => {
    if (Array.isArray(current)) {
      if (seen.has(current)) return false;
      seen.add(current);
      return current.some((item) => visit(item));
    }
    if (!isRecord(current)) return false;
    if (seen.has(current)) return false;
    seen.add(current);
    for (const [key, child] of Object.entries(current)) {
      const normalized = key.replace(/[-_]/g, "").toLowerCase();
      if (FORBIDDEN_WORKER_OVERRIDE_KEYS.has(normalized)) {
        return true;
      }
      if (visit(child)) return true;
    }
    return false;
  };
  return visit(value);
}

export type WorkerParseResult<T> =
  | { ok: true; value: T }
  | { ok: false; code: WorkerPortalErrorCode; status?: number };

function parseIdempotencyKey(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length < 1 || trimmed.length > 128 || CONTROL_CHAR_PATTERN.test(trimmed)) {
    return null;
  }
  return trimmed;
}

function parsePositiveSafeInt(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1
    ? value
    : null;
}

export function isValidWorkerPasswordLength(pw: unknown): pw is string {
  return (
    typeof pw === "string" &&
    pw.length >= WORKER_PASSWORD_MIN_LENGTH &&
    new TextEncoder().encode(pw).byteLength <= WORKER_PASSWORD_MAX_BYTES
  );
}

/* ---------- Request Parsers ---------- */

export type ProvisionWorkerBody = {
  expected_entry_version: number;
  reason: string | null;
  idempotency_key: string;
  username: string | null;
  initial_password: string | null;
};

export type ProvisionWorkerProfileBody = {
  expected_profile_version: number;
  reason: string | null;
  idempotency_key: string;
  username: string | null;
  initial_password: string | null;
};

function parseProvisionVersionedBody(
  body: unknown,
  versionKey: "expected_entry_version" | "expected_profile_version",
): WorkerParseResult<{
  version: number;
  reason: string | null;
  idempotency_key: string;
  username: string | null;
  initial_password: string | null;
}> {
  if (!isRecord(body)) {
    return { ok: false, code: "WORKER_INVALID", status: 400 };
  }
  const allowedKeys = new Set([
    versionKey,
    "reason",
    "idempotency_key",
    "username",
    "initial_password",
  ]);
  const keys = Object.keys(body);
  if (
    keys.some((k) => !allowedKeys.has(k)) ||
    !Object.hasOwn(body, versionKey) ||
    !Object.hasOwn(body, "idempotency_key")
  ) {
    return { ok: false, code: "WORKER_INVALID", status: 400 };
  }
  const version = parsePositiveSafeInt(body[versionKey]);
  if (version === null) {
    return { ok: false, code: "WORKER_INVALID", status: 400 };
  }
  const reason = projectOptionalActionReason(body.reason, 4000);
  const idempotency_key = parseIdempotencyKey(body.idempotency_key);
  if (!reason.ok || !idempotency_key) {
    return { ok: false, code: "WORKER_INVALID", status: 400 };
  }
  const usernameRes = Object.hasOwn(body, "username")
    ? normalizeWorkerUsername(body.username)
    : ({ ok: true as const, value: null });
  if (!usernameRes.ok) {
    return { ok: false, code: "WORKER_USERNAME_INVALID", status: 400 };
  }
  let initialPassword: string | null = null;
  if (
    Object.hasOwn(body, "initial_password") &&
    body.initial_password !== null &&
    body.initial_password !== undefined
  ) {
    if (typeof body.initial_password !== "string") {
      return { ok: false, code: "WORKER_PASSWORD_INVALID", status: 400 };
    }
    if (body.initial_password.length > 0) {
      const byteLen = new TextEncoder().encode(body.initial_password).byteLength;
      if (body.initial_password.length < 8 || byteLen > 1024) {
        return { ok: false, code: "WORKER_PASSWORD_INVALID", status: 400 };
      }
      initialPassword = body.initial_password;
    }
  }
  return {
    ok: true,
    value: {
      version,
      reason: reason.value,
      idempotency_key,
      username: usernameRes.value,
      initial_password: initialPassword,
    },
  };
}

export function parseProvisionWorkerBody(
  body: unknown,
): WorkerParseResult<ProvisionWorkerBody> {
  const parsed = parseProvisionVersionedBody(body, "expected_entry_version");
  if (!parsed.ok) return parsed;
  return {
    ok: true,
    value: {
      expected_entry_version: parsed.value.version,
      reason: parsed.value.reason,
      idempotency_key: parsed.value.idempotency_key,
      username: parsed.value.username,
      initial_password: parsed.value.initial_password,
    },
  };
}

export function parseProvisionWorkerProfileBody(
  body: unknown,
): WorkerParseResult<ProvisionWorkerProfileBody> {
  const parsed = parseProvisionVersionedBody(body, "expected_profile_version");
  if (!parsed.ok) return parsed;
  return {
    ok: true,
    value: {
      expected_profile_version: parsed.value.version,
      reason: parsed.value.reason,
      idempotency_key: parsed.value.idempotency_key,
      username: parsed.value.username,
      initial_password: parsed.value.initial_password,
    },
  };
}

export type AdminSetWorkerUsernameBody = {
  username: string | null;
};

export function parseAdminSetWorkerUsernameBody(
  body: unknown,
): WorkerParseResult<AdminSetWorkerUsernameBody> {
  if (!isRecord(body)) {
    return { ok: false, code: "WORKER_INVALID", status: 400 };
  }
  const keys = Object.keys(body);
  if (keys.length !== 1 || !Object.hasOwn(body, "username")) {
    return { ok: false, code: "WORKER_INVALID", status: 400 };
  }
  const normalized = normalizeWorkerUsername(body.username);
  if (!normalized.ok) {
    return { ok: false, code: "WORKER_USERNAME_INVALID", status: 400 };
  }
  return { ok: true, value: { username: normalized.value } };
}

export type ReconcileWorkerAction = "VERIFY_LINK" | "REVOKE_LINK";

export type ReconcileWorkerLinkBody = {
  action: ReconcileWorkerAction;
  expected_entry_version: number;
  cccd_confirmed: boolean;
  worker_account_id: string | null;
  reason: string | null;
  idempotency_key: string;
};

const RECONCILE_ALLOWED_KEYS = new Set([
  "action",
  "expected_entry_version",
  "cccd_confirmed",
  "worker_account_id",
  "reason",
  "idempotency_key",
]);

export function parseReconcileWorkerLinkBody(
  body: unknown,
): WorkerParseResult<ReconcileWorkerLinkBody> {
  if (!isRecord(body)) {
    return { ok: false, code: "WORKER_INVALID", status: 400 };
  }
  const keys = Object.keys(body);
  if (
    keys.some((k) => !RECONCILE_ALLOWED_KEYS.has(k)) ||
    !Object.hasOwn(body, "action") ||
    !Object.hasOwn(body, "expected_entry_version") ||
    !Object.hasOwn(body, "idempotency_key")
  ) {
    return { ok: false, code: "WORKER_INVALID", status: 400 };
  }
  if (typeof body.action !== "string") {
    return { ok: false, code: "WORKER_INVALID", status: 400 };
  }
  const normalizedAction = body.action.trim().toUpperCase();
  if (normalizedAction !== "VERIFY_LINK" && normalizedAction !== "REVOKE_LINK") {
    return { ok: false, code: "WORKER_INVALID", status: 400 };
  }
  const expected_entry_version = parsePositiveSafeInt(body.expected_entry_version);
  if (expected_entry_version === null) {
    return { ok: false, code: "WORKER_INVALID", status: 400 };
  }

  let cccd_confirmed = false;
  if (Object.hasOwn(body, "cccd_confirmed") && body.cccd_confirmed !== undefined) {
    if (typeof body.cccd_confirmed !== "boolean") {
      return { ok: false, code: "WORKER_INVALID", status: 400 };
    }
    cccd_confirmed = body.cccd_confirmed;
  }
  if (normalizedAction === "VERIFY_LINK" && cccd_confirmed !== true) {
    return { ok: false, code: "WORKER_CCCD_CONFIRMATION_REQUIRED", status: 400 };
  }

  let worker_account_id: string | null = null;
  if (Object.hasOwn(body, "worker_account_id") && body.worker_account_id !== null && body.worker_account_id !== undefined) {
    if (!isUuid(body.worker_account_id)) {
      return { ok: false, code: "WORKER_INVALID", status: 400 };
    }
    worker_account_id = body.worker_account_id;
  }

  const reason = projectOptionalActionReason(body.reason, 4000);
  const idempotency_key = parseIdempotencyKey(body.idempotency_key);
  if (!reason.ok || !idempotency_key) {
    return { ok: false, code: "WORKER_INVALID", status: 400 };
  }

  return {
    ok: true,
    value: {
      action: normalizedAction,
      expected_entry_version,
      cccd_confirmed,
      worker_account_id,
      reason: reason.value,
      idempotency_key,
    },
  };
}

export type AdminWorkerReasonIdempotencyBody = {
  reason: string | null;
  idempotency_key: string;
};

export function parseAdminWorkerReasonIdempotencyBody(
  body: unknown,
  maxReasonLen = 4000,
): WorkerParseResult<AdminWorkerReasonIdempotencyBody> {
  if (
    !isRecord(body) ||
    !hasExactKeysWithOptionalReason(body, ["reason", "idempotency_key"])
  ) {
    return { ok: false, code: "WORKER_INVALID", status: 400 };
  }
  const reason = projectOptionalActionReason(body.reason, maxReasonLen);
  const idempotency_key = parseIdempotencyKey(body.idempotency_key);
  if (!reason.ok || !idempotency_key) {
    return { ok: false, code: "WORKER_INVALID", status: 400 };
  }
  return { ok: true, value: { reason: reason.value, idempotency_key } };
}

export type AdminResetWorkerPasswordBody = {
  password: string;
  reason: string | null;
  idempotency_key: string;
};

export function parseAdminResetWorkerPasswordBody(
  body: unknown,
): WorkerParseResult<AdminResetWorkerPasswordBody> {
  if (!isRecord(body)) {
    return { ok: false, code: "WORKER_INVALID", status: 400 };
  }
  const keys = Object.keys(body);
  const hasNewPair =
    Object.hasOwn(body, "new_password") && Object.hasOwn(body, "new_password_confirm");
  const hasLegacyPair =
    Object.hasOwn(body, "password") && Object.hasOwn(body, "password_confirm");
  if (hasNewPair === hasLegacyPair) {
    return { ok: false, code: "WORKER_INVALID", status: 400 };
  }

  const allowedKeys = hasNewPair
    ? new Set(["new_password", "new_password_confirm", "reason", "idempotency_key"])
    : new Set(["password", "password_confirm", "reason", "idempotency_key"]);
  if (keys.some((k) => !allowedKeys.has(k)) || !Object.hasOwn(body, "idempotency_key")) {
    return { ok: false, code: "WORKER_INVALID", status: 400 };
  }

  const rawPassword = hasNewPair ? body.new_password : body.password;
  const rawConfirm = hasNewPair ? body.new_password_confirm : body.password_confirm;
  if (
    typeof rawPassword !== "string" ||
    typeof rawConfirm !== "string" ||
    !isValidWorkerPasswordLength(rawPassword) ||
    rawPassword !== rawConfirm
  ) {
    return { ok: false, code: "WORKER_PASSWORD_INVALID", status: 400 };
  }

  const reason = projectOptionalActionReason(body.reason, 4000);
  const idempotency_key = parseIdempotencyKey(body.idempotency_key);
  if (!reason.ok || !idempotency_key) {
    return { ok: false, code: "WORKER_INVALID", status: 400 };
  }

  return {
    ok: true,
    value: {
      password: rawPassword,
      reason: reason.value,
      idempotency_key,
    },
  };
}

export type AdminCorrectWorkerCccdBody = {
  new_cccd: string;
  reason: string | null;
  idempotency_key: string;
};

export function parseAdminCorrectWorkerCccdBody(
  body: unknown,
): WorkerParseResult<AdminCorrectWorkerCccdBody> {
  if (
    !isRecord(body) ||
    !hasExactKeysWithOptionalReason(body, ["new_cccd", "reason", "idempotency_key"])
  ) {
    return { ok: false, code: "WORKER_INVALID", status: 400 };
  }
  if (typeof body.new_cccd !== "string") {
    return { ok: false, code: "WORKER_CCCD_INVALID", status: 400 };
  }
  const normalizedCccd = normalizeWorkerCccd(body.new_cccd);
  if (!normalizedCccd) {
    return { ok: false, code: "WORKER_CCCD_INVALID", status: 400 };
  }
  const reason = projectOptionalActionReason(body.reason, 4000);
  const idempotency_key = parseIdempotencyKey(body.idempotency_key);
  if (!reason.ok || !idempotency_key) {
    return { ok: false, code: "WORKER_INVALID", status: 400 };
  }
  return {
    ok: true,
    value: {
      new_cccd: normalizedCccd,
      reason: reason.value,
      idempotency_key,
    },
  };
}

const EPISODES_QUERY_KEYS = new Set(["page", "page_size"]);

export type WorkerEpisodesQuery = {
  page: number;
  page_size: number;
};

function parsePositiveIntQuery(
  raw: string | null,
  defaultValue: number,
  min: number,
  max: number,
): number | null {
  if (raw === null || raw.trim() === "") return defaultValue;
  const trimmed = raw.trim();
  if (!/^\d{1,6}$/.test(trimmed)) return null;
  const num = Number(trimmed);
  return num >= min && num <= max ? num : null;
}

export function parseWorkerEpisodesQuery(url: URL): WorkerParseResult<WorkerEpisodesQuery> {
  const seenKeys = new Set<string>();
  for (const key of url.searchParams.keys()) {
    const normalized = key.replace(/[-_]/g, "").toLowerCase();
    if (
      FORBIDDEN_WORKER_OVERRIDE_KEYS.has(normalized) ||
      normalized === "appuserid" ||
      normalized === "actorid" ||
      normalized === "authsubject"
    ) {
      return { ok: false, code: "CLIENT_AUTHORITY_FIELD_FORBIDDEN", status: 400 };
    }
    if (!EPISODES_QUERY_KEYS.has(key) || seenKeys.has(key)) {
      return { ok: false, code: "WORKER_INVALID", status: 400 };
    }
    seenKeys.add(key);
  }

  const page = parsePositiveIntQuery(url.searchParams.get("page"), 1, 1, 1000);
  const page_size = parsePositiveIntQuery(url.searchParams.get("page_size"), 25, 1, 100);
  if (page === null || page_size === null) {
    return { ok: false, code: "WORKER_INVALID", status: 400 };
  }
  return { ok: true, value: { page, page_size } };
}

/* ---------- Strict RPC DTOs & Projections ---------- */

export type WorkerEntryUiState =
  | "NOT_CREATED"
  | "ALREADY_CREATED"
  | "NEEDS_RECONCILIATION";

export type WorkerAccountSummaryDto = {
  worker_account_id: string;
  worker_id?: string | null;
  app_user_id: string | null;
  display_name: string;
  login_username?: string | null;
  account_origin?: string | null;
  registration_phone?: string | null;
  cccd_masked: string | null;
  cccd_last4: string | null;
  account_state: WorkerAccountState;
  must_change_password: boolean;
  activated_at: string | null;
  password_changed_at: string | null;
  locked_at: string | null;
  lock_reason: string | null;
  version: number;
  verified_episode_count: number;
};

export type WorkerEntryLinkSummaryDto = {
  link_id: string;
  worker_account_id: string;
  link_state: "VERIFIED" | "NEEDS_RECONCILIATION" | "REVOKED";
  verified_entry_version: number | null;
  verified_at: string | null;
  revoked_at: string | null;
  revocation_reason: string | null;
  reconciliation_reason: string | null;
};

export type WorkerEntryAccountStatusDto = {
  entry_id: string;
  entry_version: number;
  worker_id?: string | null;
  worker_code?: string | null;
  profile_version?: number | null;
  identity_status?: WorkerIdentityStatus | null;
  display_name: string;
  project_id: string;
  employee_code: string;
  cccd_masked: string | null;
  cccd_last4: string | null;
  cccd_valid: boolean;
  ui_state: WorkerEntryUiState;
  can_provision: boolean;
  can_manage_username?: boolean;
  entry_linked: boolean;
  reconciliation_reasons: string[];
  existing_account: WorkerAccountSummaryDto | null;
  links: WorkerEntryLinkSummaryDto[];
};

export type WorkerProfileAccountStatusDto = {
  worker_id: string;
  worker_code: string;
  profile_version: number;
  identity_status: WorkerIdentityStatus;
  display_name: string;
  cccd_masked: string | null;
  cccd_last4: string | null;
  cccd_valid: boolean;
  ui_state: WorkerEntryUiState;
  can_provision: boolean;
  can_manage_username?: boolean;
  account_linked: boolean;
  reconciliation_reasons: string[];
  eligible_episode_count: number;
  verified_episode_count: number;
  existing_account: WorkerAccountSummaryDto | null;
};

export type WorkerProvisionBeginData = {
  mode: "PROVISION_AUTH" | "ALREADY_ACTIVE";
  internal_login_code: string;
  auth_email: string;
  intent_id: string | null;
  intent_token: string | null;
  worker_account_id: string;
  worker_id?: string | null;
  worker_code?: string | null;
  login_username?: string | null;
  profile_version?: number | null;
  identity_status?: WorkerIdentityStatus | null;
  app_user_id: string | null;
  link_id: string | null;
  cccd_masked: string;
  cccd_last4: string;
  display_name: string;
  account_state: WorkerAccountState;
  auto_links_created_count?: number;
  resumed: boolean;
};

export type WorkerProvisionFinalizeData = {
  worker_account_id: string;
  worker_id?: string | null;
  worker_code?: string | null;
  login_username?: string | null;
  profile_version?: number | null;
  identity_status?: WorkerIdentityStatus | null;
  app_user_id: string;
  auth_subject: string;
  cccd_masked: string;
  cccd_last4: string;
  display_name: string;
  account_state: "ACTIVE";
  must_change_password: boolean;
  activated_at: string;
  version: number;
  link_id: string | null;
  entry_id: string | null;
  revision_id: string | null;
  intent_id: string;
  auto_links_created_count?: number;
  resumed?: boolean;
};

export type WorkerReconcileLinkResult =
  | {
      ok: true;
      action: "VERIFY_LINK";
      entry_id: string;
      worker_account_id: string;
      link_id: string;
      link_state: "VERIFIED";
      verified_entry_version: number;
      cccd_masked: string;
    }
  | {
      ok: true;
      action: "REVOKE_LINK";
      entry_id: string;
      worker_account_id: string;
      link_id: string;
      link_state: "REVOKED";
      revoked_at: string;
      cccd_masked: string;
    };

export type WorkerSetLockedResult = {
  ok: true;
  worker_account_id: string;
  app_user_id: string;
  cccd_masked: string | null;
  cccd_last4: string | null;
  account_state: WorkerAccountState;
  enabled: boolean;
  locked_at: string | null;
  lock_reason: string | null;
  session_revoked_before: string;
  version: number;
};

export type WorkerPasswordResetBeginResult = {
  ok: true;
  mode: "RESET_AUTH" | "ALREADY_APPLIED";
  replayed: boolean;
  intent_id: string;
  intent_token: string;
  worker_account_id: string;
  app_user_id: string;
  auth_subject: string;
  cccd_masked: string | null;
  cccd_last4: string | null;
  account_state: WorkerAccountState;
  session_revoked_before: string;
  version: number;
};

export type WorkerPasswordResetFinalizeResult = {
  ok: true;
  outcome: "APPLIED" | "FAILED" | "INDETERMINATE";
  intent_id: string;
  worker_account_id: string;
  app_user_id: string;
  auth_subject: string;
  cccd_masked: string | null;
  cccd_last4: string | null;
  account_state: WorkerAccountState;
  session_revoked_before: string;
  version: number;
};

export type WorkerSetUsernameResult = {
  worker_account_id: string;
  login_username: string | null;
};

export type WorkerCheckUsernameAvailableResult = {
  available: boolean;
  normalized_username: string | null;
};

export type WorkerCorrectCccdResult = {
  ok: true;
  worker_account_id: string;
  cccd_masked: string;
  cccd_last4: string;
  previous_cccd_masked: string | null;
  identity_status?: WorkerIdentityStatus | null;
  preserved_verified_link_count: number;
  version: number;
};

export type WorkerPortalProfile = {
  worker_account_id: string;
  worker_id?: string | null;
  worker_code?: string | null;
  app_user_id: string;
  display_name: string;
  cccd_masked: string | null;
  cccd_last4: string | null;
  login_username?: string | null;
  account_origin?: string | null;
  registration_phone?: string | null;
  referral_code?: string | null;
  account_state: WorkerAccountState;
  activated_at: string | null;
  must_change_password: boolean;
  password_changed_at: string | null;
  verified_episode_count: number;
  version: number;
};

export type WorkerPortalEpisodeSummary = {
  entry_id: string;
  link_id: string;
  employee_code: string;
  project_id: string;
  project_name: string;
  first_work_date: string;
  labor_type: string;
  labor_type_display: string;
  provider_type: string;
  employment_status: "ON" | "OFF" | "UNCONFIRMED";
  employment_status_effective_date: string | null;
  leave_date: string | null;
  verified_at: string;
  entry_version: number;
};

export type WorkerPortalEpisodeList = {
  worker_account_id: string;
  page: number;
  page_size: number;
  total: number;
  episodes: WorkerPortalEpisodeSummary[];
};

export type WorkerPortalEpisodeDetail = {
  worker_account_id: string;
  entry_id: string;
  link_id: string;
  verified_at: string;
  employee_code: string;
  project_id: string;
  project_name: string;
  first_work_date: string;
  labor_type: string;
  labor_type_display: string;
  provider_type: string;
  team_name: string | null;
  recruiter_name: string | null;
  employment_status: "ON" | "OFF" | "UNCONFIRMED";
  employment_status_effective_date: string | null;
  leave_date: string | null;
  display_name: string;
  gender: string | null;
  date_of_birth: string | null;
  cccd_masked: string | null;
  cccd_last4: string | null;
  address_masked: string | null;
  phone_masked: string | null;
  entry_version: number;
  employment_status_history: Array<{
    event_id: string;
    status: "ON" | "OFF" | "UNCONFIRMED";
    effective_date: string | null;
    leave_date: string | null;
    version: number;
    applied_at: string;
  }>;
};

function nonEmptyStr(v: unknown): string | null {
  return typeof v === "string" && v.trim() !== "" ? v : null;
}

function nullableStr(v: unknown): string | null | undefined {
  return v === null || v === undefined ? null : typeof v === "string" ? v : undefined;
}

function nonNegInt(v: unknown): number | null {
  return typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : null;
}

function posInt(v: unknown): number | null {
  return typeof v === "number" && Number.isSafeInteger(v) && v >= 1 ? v : null;
}

function nullablePosInt(v: unknown): number | null | undefined {
  if (v === null || v === undefined) return null;
  return posInt(v) ?? undefined;
}

function nullableUuid(v: unknown): string | null | undefined {
  if (v === null || v === undefined) return null;
  return isUuid(v) ? v : undefined;
}

function workerStateVal(v: unknown): WorkerAccountState | null {
  return v === "PROVISIONING" || v === "ACTIVE" || v === "LOCKED" ? v : null;
}

function cccdMaskedVal(v: unknown): string | null {
  return typeof v === "string" && /^(\*{8}[0-9]{4}|\*{12})$/.test(v) ? v : null;
}

function cccdLast4Val(v: unknown): string | null {
  return typeof v === "string" && /^[0-9]{4}$/.test(v) ? v : null;
}

function nullableCccdMaskedVal(v: unknown): string | null | undefined {
  if (v === null || v === undefined) return null;
  return cccdMaskedVal(v) ?? undefined;
}

function nullableCccdLast4Val(v: unknown): string | null | undefined {
  if (v === null || v === undefined) return null;
  return cccdLast4Val(v) ?? undefined;
}

function employmentStatusVal(v: unknown): "ON" | "OFF" | "UNCONFIRMED" | null {
  return v === "ON" || v === "OFF" || v === "UNCONFIRMED" ? v : null;
}

function identityStatusVal(v: unknown): WorkerIdentityStatus | null {
  return v === "VERIFIED" || v === "PENDING_VERIFICATION" || v === "LEGACY_UNVERIFIED"
    ? v
    : null;
}

function nullableIdentityStatusVal(v: unknown): WorkerIdentityStatus | null | undefined {
  if (v === null || v === undefined) return null;
  return identityStatusVal(v) ?? undefined;
}

function uiStateVal(v: unknown): WorkerEntryUiState | null {
  return v === "NOT_CREATED" || v === "ALREADY_CREATED" || v === "NEEDS_RECONCILIATION"
    ? v
    : null;
}

function projectOptionalRootProfileFields(raw: Record<string, unknown>): {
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
  if (raw.worker_id !== undefined) {
    const worker_id = nullableUuid(raw.worker_id);
    if (worker_id === undefined) return { ok: false };
    fields.worker_id = worker_id;
  }
  if (raw.worker_code !== undefined) {
    const worker_code = nullableStr(raw.worker_code);
    if (worker_code === undefined || (worker_code !== null && worker_code.trim() === "")) {
      return { ok: false };
    }
    fields.worker_code = worker_code;
  }
  if (raw.profile_version !== undefined) {
    const profile_version = nullablePosInt(raw.profile_version);
    if (profile_version === undefined) return { ok: false };
    fields.profile_version = profile_version;
  }
  if (raw.identity_status !== undefined) {
    const identity_status = nullableIdentityStatusVal(raw.identity_status);
    if (identity_status === undefined) return { ok: false };
    fields.identity_status = identity_status;
  }
  return { ok: true, fields };
}

function projectWorkerAccountSummary(raw: unknown): WorkerAccountSummaryDto | null {
  if (!isRecord(raw)) return null;
  const worker_id = raw.worker_id !== undefined ? nullableUuid(raw.worker_id) : undefined;
  const app_user_id = nullableUuid(raw.app_user_id);
  const display_name = nonEmptyStr(raw.display_name);
  const login_username =
    raw.login_username !== undefined ? nullableStr(raw.login_username) : undefined;
  const account_origin =
    raw.account_origin !== undefined ? nullableStr(raw.account_origin) : undefined;
  const registration_phone =
    raw.registration_phone !== undefined ? nullableStr(raw.registration_phone) : undefined;
  const cccd_masked = nullableCccdMaskedVal(raw.cccd_masked);
  const cccd_last4 = nullableCccdLast4Val(raw.cccd_last4);
  const account_state = workerStateVal(raw.account_state);
  const activated_at = nullableStr(raw.activated_at);
  const password_changed_at = nullableStr(raw.password_changed_at);
  const locked_at = nullableStr(raw.locked_at);
  const lock_reason = nullableStr(raw.lock_reason);
  const version = posInt(raw.version);
  const verified_episode_count = nonNegInt(raw.verified_episode_count);
  if (
    !isUuid(raw.worker_account_id) ||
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
    worker_account_id: raw.worker_account_id,
    ...(raw.worker_id !== undefined ? { worker_id: worker_id as string | null } : {}),
    app_user_id,
    display_name,
    ...(raw.login_username !== undefined
      ? { login_username: login_username as string | null }
      : {}),
    ...(raw.account_origin !== undefined
      ? { account_origin: account_origin as string | null }
      : {}),
    ...(raw.registration_phone !== undefined
      ? { registration_phone: registration_phone as string | null }
      : {}),
    cccd_masked,
    cccd_last4,
    account_state,
    must_change_password: raw.must_change_password,
    activated_at,
    password_changed_at,
    locked_at,
    lock_reason,
    version,
    verified_episode_count,
  };
}

function projectEntryLinkSummary(raw: unknown): WorkerEntryLinkSummaryDto | null {
  if (!isRecord(raw)) return null;
  const link_state =
    raw.link_state === "VERIFIED" ||
    raw.link_state === "NEEDS_RECONCILIATION" ||
    raw.link_state === "REVOKED"
      ? raw.link_state
      : null;
  const verified_entry_version = nullablePosInt(raw.verified_entry_version);
  const verified_at = nullableStr(raw.verified_at);
  const revoked_at = nullableStr(raw.revoked_at);
  const revocation_reason = nullableStr(raw.revocation_reason);
  const reconciliation_reason = nullableStr(raw.reconciliation_reason);
  if (
    !isUuid(raw.link_id) ||
    !isUuid(raw.worker_account_id) ||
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
    link_id: raw.link_id,
    worker_account_id: raw.worker_account_id,
    link_state,
    verified_entry_version,
    verified_at,
    revoked_at,
    revocation_reason,
    reconciliation_reason,
  };
}

export function projectEntryWorkerAccountStatus(
  raw: unknown,
): WorkerEntryAccountStatusDto | null {
  if (!isRecord(raw)) return null;
  const entry_version = posInt(raw.entry_version);
  const rootMeta = projectOptionalRootProfileFields(raw);
  const display_name = nonEmptyStr(raw.display_name);
  const project_id = nonEmptyStr(raw.project_id);
  const employee_code = nonEmptyStr(raw.employee_code);
  const cccd_masked = nullableCccdMaskedVal(raw.cccd_masked);
  const cccd_last4 = nullableCccdLast4Val(raw.cccd_last4);
  const ui_state = uiStateVal(raw.ui_state);
  if (
    !isUuid(raw.entry_id) ||
    entry_version === null ||
    !rootMeta.ok ||
    !display_name ||
    !project_id ||
    !employee_code ||
    cccd_masked === undefined ||
    cccd_last4 === undefined ||
    typeof raw.cccd_valid !== "boolean" ||
    !ui_state ||
    typeof raw.can_provision !== "boolean" ||
    (raw.can_manage_username !== undefined && typeof raw.can_manage_username !== "boolean") ||
    typeof raw.entry_linked !== "boolean" ||
    !Array.isArray(raw.reconciliation_reasons) ||
    !raw.reconciliation_reasons.every((r) => typeof r === "string") ||
    !Array.isArray(raw.links)
  ) {
    return null;
  }

  let existing_account: WorkerAccountSummaryDto | null = null;
  if (raw.existing_account !== null && raw.existing_account !== undefined) {
    existing_account = projectWorkerAccountSummary(raw.existing_account);
    if (!existing_account) return null;
  }

  const links: WorkerEntryLinkSummaryDto[] = [];
  for (const item of raw.links) {
    const projected = projectEntryLinkSummary(item);
    if (!projected) return null;
    links.push(projected);
  }

  return {
    entry_id: raw.entry_id,
    entry_version,
    ...rootMeta.fields,
    display_name,
    project_id,
    employee_code,
    cccd_masked,
    cccd_last4,
    cccd_valid: raw.cccd_valid,
    ui_state,
    can_provision: raw.can_provision,
    ...(typeof raw.can_manage_username === "boolean"
      ? { can_manage_username: raw.can_manage_username }
      : {}),
    entry_linked: raw.entry_linked,
    reconciliation_reasons: [...raw.reconciliation_reasons],
    existing_account,
    links,
  };
}

export function projectProfileWorkerAccountStatus(
  raw: unknown,
): WorkerProfileAccountStatusDto | null {
  if (!isRecord(raw)) return null;
  const worker_code = nonEmptyStr(raw.worker_code);
  const profile_version = posInt(raw.profile_version);
  const identity_status = identityStatusVal(raw.identity_status);
  const display_name = nonEmptyStr(raw.display_name);
  const cccd_masked = nullableCccdMaskedVal(raw.cccd_masked);
  const cccd_last4 = nullableCccdLast4Val(raw.cccd_last4);
  const ui_state = uiStateVal(raw.ui_state);
  const eligible_episode_count = nonNegInt(raw.eligible_episode_count);
  const verified_episode_count = nonNegInt(raw.verified_episode_count);
  if (
    !isUuid(raw.worker_id) ||
    !worker_code ||
    profile_version === null ||
    !identity_status ||
    !display_name ||
    cccd_masked === undefined ||
    cccd_last4 === undefined ||
    typeof raw.cccd_valid !== "boolean" ||
    !ui_state ||
    typeof raw.can_provision !== "boolean" ||
    (raw.can_manage_username !== undefined && typeof raw.can_manage_username !== "boolean") ||
    typeof raw.account_linked !== "boolean" ||
    !Array.isArray(raw.reconciliation_reasons) ||
    !raw.reconciliation_reasons.every((r) => typeof r === "string") ||
    eligible_episode_count === null ||
    verified_episode_count === null
  ) {
    return null;
  }

  let existing_account: WorkerAccountSummaryDto | null = null;
  if (raw.existing_account !== null && raw.existing_account !== undefined) {
    existing_account = projectWorkerAccountSummary(raw.existing_account);
    if (!existing_account) return null;
  }

  return {
    worker_id: raw.worker_id,
    worker_code,
    profile_version,
    identity_status,
    display_name,
    cccd_masked,
    cccd_last4,
    cccd_valid: raw.cccd_valid,
    ui_state,
    can_provision: raw.can_provision,
    ...(typeof raw.can_manage_username === "boolean"
      ? { can_manage_username: raw.can_manage_username }
      : {}),
    account_linked: raw.account_linked,
    reconciliation_reasons: [...raw.reconciliation_reasons],
    eligible_episode_count,
    verified_episode_count,
    existing_account,
  };
}

export function projectWorkerProvisionBegin(
  raw: unknown,
): WorkerProvisionBeginData | null {
  if (!isRecord(raw)) return null;
  const mode =
    raw.mode === "PROVISION_AUTH" || raw.mode === "ALREADY_ACTIVE" ? raw.mode : null;
  const intent_id = nullableUuid(raw.intent_id);
  const intent_token = nullableUuid(raw.intent_token);
  const rootMeta = projectOptionalRootProfileFields(raw);
  const login_username =
    raw.login_username !== undefined ? nullableStr(raw.login_username) : undefined;
  const app_user_id = nullableUuid(raw.app_user_id);
  const link_id = nullableUuid(raw.link_id);
  const cccd_masked = cccdMaskedVal(raw.cccd_masked);
  const cccd_last4 = cccdLast4Val(raw.cccd_last4);
  const display_name = nonEmptyStr(raw.display_name);
  const account_state = workerStateVal(raw.account_state);
  const auto_links_created_count =
    raw.auto_links_created_count !== undefined
      ? nonNegInt(raw.auto_links_created_count)
      : undefined;
  if (
    !mode ||
    typeof raw.internal_login_code !== "string" ||
    !LOGIN_CODE_PATTERN.test(raw.internal_login_code) ||
    !nonEmptyStr(raw.auth_email) ||
    intent_id === undefined ||
    intent_token === undefined ||
    !isUuid(raw.worker_account_id) ||
    !rootMeta.ok ||
    (raw.login_username !== undefined && login_username === undefined) ||
    app_user_id === undefined ||
    link_id === undefined ||
    !cccd_masked ||
    !cccd_last4 ||
    !display_name ||
    !account_state ||
    (raw.auto_links_created_count !== undefined && auto_links_created_count === null) ||
    typeof raw.resumed !== "boolean"
  ) {
    return null;
  }
  if (mode === "PROVISION_AUTH" && (!intent_id || !intent_token)) {
    return null;
  }
  if (mode === "ALREADY_ACTIVE" && !app_user_id) {
    return null;
  }
  return {
    mode,
    internal_login_code: raw.internal_login_code,
    auth_email: raw.auth_email as string,
    intent_id,
    intent_token,
    worker_account_id: raw.worker_account_id,
    ...rootMeta.fields,
    ...(raw.login_username !== undefined
      ? { login_username: login_username as string | null }
      : {}),
    app_user_id,
    link_id,
    cccd_masked,
    cccd_last4,
    display_name,
    account_state,
    ...(auto_links_created_count !== undefined && auto_links_created_count !== null
      ? { auto_links_created_count }
      : {}),
    resumed: raw.resumed,
  };
}

export function projectWorkerProvisionFinalize(
  raw: unknown,
): WorkerProvisionFinalizeData | null {
  if (!isRecord(raw)) return null;
  const rootMeta = projectOptionalRootProfileFields(raw);
  const login_username =
    raw.login_username !== undefined ? nullableStr(raw.login_username) : undefined;
  const cccd_masked = cccdMaskedVal(raw.cccd_masked);
  const cccd_last4 = cccdLast4Val(raw.cccd_last4);
  const display_name = nonEmptyStr(raw.display_name);
  const activated_at = nonEmptyStr(raw.activated_at);
  const version = posInt(raw.version);
  const link_id = nullableUuid(raw.link_id);
  const entry_id = nullableUuid(raw.entry_id);
  const revision_id = nullableUuid(raw.revision_id);
  const auto_links_created_count =
    raw.auto_links_created_count !== undefined
      ? nonNegInt(raw.auto_links_created_count)
      : undefined;
  if (
    !isUuid(raw.worker_account_id) ||
    !rootMeta.ok ||
    (raw.login_username !== undefined && login_username === undefined) ||
    !isUuid(raw.app_user_id) ||
    !isUuid(raw.auth_subject) ||
    !cccd_masked ||
    !cccd_last4 ||
    !display_name ||
    raw.account_state !== "ACTIVE" ||
    typeof raw.must_change_password !== "boolean" ||
    !activated_at ||
    version === null ||
    link_id === undefined ||
    entry_id === undefined ||
    revision_id === undefined ||
    !isUuid(raw.intent_id) ||
    (raw.auto_links_created_count !== undefined && auto_links_created_count === null) ||
    (raw.resumed !== undefined && typeof raw.resumed !== "boolean")
  ) {
    return null;
  }
  return {
    worker_account_id: raw.worker_account_id,
    ...rootMeta.fields,
    ...(raw.login_username !== undefined
      ? { login_username: login_username as string | null }
      : {}),
    app_user_id: raw.app_user_id,
    auth_subject: raw.auth_subject,
    cccd_masked,
    cccd_last4,
    display_name,
    account_state: "ACTIVE",
    must_change_password: raw.must_change_password,
    activated_at,
    version,
    link_id,
    entry_id,
    revision_id,
    intent_id: raw.intent_id,
    ...(auto_links_created_count !== undefined && auto_links_created_count !== null
      ? { auto_links_created_count }
      : {}),
    ...(raw.resumed !== undefined ? { resumed: raw.resumed } : {}),
  };
}

export function projectWorkerSetUsername(
  raw: unknown,
): WorkerSetUsernameResult | null {
  if (!isRecord(raw) || !isUuid(raw.worker_account_id)) return null;
  const login_username = nullableStr(raw.login_username);
  if (login_username === undefined) return null;
  return {
    worker_account_id: raw.worker_account_id,
    login_username,
  };
}

export function projectWorkerCheckUsernameAvailable(
  raw: unknown,
): WorkerCheckUsernameAvailableResult | null {
  if (!isRecord(raw) || typeof raw.available !== "boolean") return null;
  const normalized_username = nullableStr(raw.normalized_username);
  if (normalized_username === undefined) return null;
  return {
    available: raw.available,
    normalized_username,
  };
}

export function projectWorkerReconcileLink(
  raw: unknown,
): WorkerReconcileLinkResult | null {
  if (!isRecord(raw) || raw.ok !== true) return null;
  const cccd_masked = cccdMaskedVal(raw.cccd_masked);
  if (
    !isUuid(raw.entry_id) ||
    !isUuid(raw.worker_account_id) ||
    !isUuid(raw.link_id) ||
    !cccd_masked
  ) {
    return null;
  }
  if (raw.action === "VERIFY_LINK" && raw.link_state === "VERIFIED") {
    const verified_entry_version = posInt(raw.verified_entry_version);
    if (verified_entry_version === null) return null;
    return {
      ok: true,
      action: "VERIFY_LINK",
      entry_id: raw.entry_id,
      worker_account_id: raw.worker_account_id,
      link_id: raw.link_id,
      link_state: "VERIFIED",
      verified_entry_version,
      cccd_masked,
    };
  }
  if (raw.action === "REVOKE_LINK" && raw.link_state === "REVOKED") {
    const revoked_at = nonEmptyStr(raw.revoked_at);
    if (!revoked_at) return null;
    return {
      ok: true,
      action: "REVOKE_LINK",
      entry_id: raw.entry_id,
      worker_account_id: raw.worker_account_id,
      link_id: raw.link_id,
      link_state: "REVOKED",
      revoked_at,
      cccd_masked,
    };
  }
  return null;
}

export function projectWorkerSetLocked(
  raw: unknown,
): WorkerSetLockedResult | null {
  if (!isRecord(raw) || raw.ok !== true) return null;
  const cccd_masked = nullableCccdMaskedVal(raw.cccd_masked);
  const cccd_last4 = nullableCccdLast4Val(raw.cccd_last4);
  const account_state = workerStateVal(raw.account_state);
  const locked_at = nullableStr(raw.locked_at);
  const lock_reason = nullableStr(raw.lock_reason);
  const session_revoked_before = nonEmptyStr(raw.session_revoked_before);
  const version = posInt(raw.version);
  if (
    !isUuid(raw.worker_account_id) ||
    !isUuid(raw.app_user_id) ||
    cccd_masked === undefined ||
    cccd_last4 === undefined ||
    !account_state ||
    typeof raw.enabled !== "boolean" ||
    locked_at === undefined ||
    lock_reason === undefined ||
    !session_revoked_before ||
    version === null
  ) {
    return null;
  }
  return {
    ok: true,
    worker_account_id: raw.worker_account_id,
    app_user_id: raw.app_user_id,
    cccd_masked,
    cccd_last4,
    account_state,
    enabled: raw.enabled,
    locked_at,
    lock_reason,
    session_revoked_before,
    version,
  };
}

export function projectWorkerPasswordResetBegin(
  raw: unknown,
): WorkerPasswordResetBeginResult | null {
  if (!isRecord(raw) || raw.ok !== true) return null;
  if (raw.mode !== "RESET_AUTH" && raw.mode !== "ALREADY_APPLIED") return null;
  if (typeof raw.replayed !== "boolean") return null;
  const cccd_masked = nullableCccdMaskedVal(raw.cccd_masked);
  const cccd_last4 = nullableCccdLast4Val(raw.cccd_last4);
  const account_state = workerStateVal(raw.account_state);
  const session_revoked_before = nonEmptyStr(raw.session_revoked_before);
  const version = posInt(raw.version);
  if (
    !isUuid(raw.intent_id) ||
    !isUuid(raw.intent_token) ||
    !isUuid(raw.worker_account_id) ||
    !isUuid(raw.app_user_id) ||
    !isUuid(raw.auth_subject) ||
    cccd_masked === undefined ||
    cccd_last4 === undefined ||
    !account_state ||
    !session_revoked_before ||
    version === null
  ) {
    return null;
  }
  return {
    ok: true,
    mode: raw.mode,
    replayed: raw.replayed,
    intent_id: raw.intent_id,
    intent_token: raw.intent_token,
    worker_account_id: raw.worker_account_id,
    app_user_id: raw.app_user_id,
    auth_subject: raw.auth_subject,
    cccd_masked,
    cccd_last4,
    account_state,
    session_revoked_before,
    version,
  };
}

export function projectWorkerPasswordResetFinalize(
  raw: unknown,
): WorkerPasswordResetFinalizeResult | null {
  if (!isRecord(raw) || raw.ok !== true) return null;
  if (
    raw.outcome !== "APPLIED" &&
    raw.outcome !== "FAILED" &&
    raw.outcome !== "INDETERMINATE"
  ) {
    return null;
  }
  const cccd_masked = nullableCccdMaskedVal(raw.cccd_masked);
  const cccd_last4 = nullableCccdLast4Val(raw.cccd_last4);
  const account_state = workerStateVal(raw.account_state);
  const session_revoked_before = nonEmptyStr(raw.session_revoked_before);
  const version = posInt(raw.version);
  if (
    !isUuid(raw.intent_id) ||
    !isUuid(raw.worker_account_id) ||
    !isUuid(raw.app_user_id) ||
    !isUuid(raw.auth_subject) ||
    cccd_masked === undefined ||
    cccd_last4 === undefined ||
    !account_state ||
    !session_revoked_before ||
    version === null
  ) {
    return null;
  }
  return {
    ok: true,
    outcome: raw.outcome,
    intent_id: raw.intent_id,
    worker_account_id: raw.worker_account_id,
    app_user_id: raw.app_user_id,
    auth_subject: raw.auth_subject,
    cccd_masked,
    cccd_last4,
    account_state,
    session_revoked_before,
    version,
  };
}

export function projectWorkerCorrectCccd(
  raw: unknown,
): WorkerCorrectCccdResult | null {
  if (!isRecord(raw) || raw.ok !== true) return null;
  const cccd_masked = cccdMaskedVal(raw.cccd_masked);
  const cccd_last4 = cccdLast4Val(raw.cccd_last4);
  const previous_cccd_masked = nullableCccdMaskedVal(raw.previous_cccd_masked);
  const identity_status =
    raw.identity_status !== undefined
      ? nullableIdentityStatusVal(raw.identity_status)
      : undefined;
  const preserved_verified_link_count = nonNegInt(raw.preserved_verified_link_count);
  const version = posInt(raw.version);
  if (
    !isUuid(raw.worker_account_id) ||
    !cccd_masked ||
    !cccd_last4 ||
    previous_cccd_masked === undefined ||
    (raw.identity_status !== undefined && identity_status === undefined) ||
    preserved_verified_link_count === null ||
    version === null
  ) {
    return null;
  }
  return {
    ok: true,
    worker_account_id: raw.worker_account_id,
    cccd_masked,
    cccd_last4,
    previous_cccd_masked,
    ...(raw.identity_status !== undefined
      ? { identity_status: identity_status as WorkerIdentityStatus | null }
      : {}),
    preserved_verified_link_count,
    version,
  };
}

export function projectWorkerPortalProfile(
  raw: unknown,
): WorkerPortalProfile | null {
  if (!isRecord(raw)) return null;
  const worker_id = raw.worker_id !== undefined ? nullableUuid(raw.worker_id) : undefined;
  const worker_code = raw.worker_code !== undefined ? nullableStr(raw.worker_code) : undefined;
  const login_username =
    raw.login_username !== undefined ? nullableStr(raw.login_username) : undefined;
  const account_origin =
    raw.account_origin !== undefined ? nullableStr(raw.account_origin) : undefined;
  const registration_phone =
    raw.registration_phone !== undefined ? nullableStr(raw.registration_phone) : undefined;
  const referral_code =
    raw.referral_code !== undefined ? nullableStr(raw.referral_code) : undefined;
  const display_name = nonEmptyStr(raw.display_name);
  const cccd_masked = nullableCccdMaskedVal(raw.cccd_masked);
  const cccd_last4 = nullableCccdLast4Val(raw.cccd_last4);
  const account_state = workerStateVal(raw.account_state);
  const activated_at = nullableStr(raw.activated_at);
  const password_changed_at = nullableStr(raw.password_changed_at);
  const verified_episode_count = nonNegInt(raw.verified_episode_count);
  const version = posInt(raw.version);
  if (
    !isUuid(raw.worker_account_id) ||
    (raw.worker_id !== undefined && worker_id === undefined) ||
    (raw.worker_code !== undefined &&
      (worker_code === undefined || (worker_code !== null && worker_code.trim() === ""))) ||
    (raw.login_username !== undefined && login_username === undefined) ||
    (raw.account_origin !== undefined && account_origin === undefined) ||
    (raw.registration_phone !== undefined && registration_phone === undefined) ||
    (raw.referral_code !== undefined && referral_code === undefined) ||
    !isUuid(raw.app_user_id) ||
    !display_name ||
    cccd_masked === undefined ||
    cccd_last4 === undefined ||
    !account_state ||
    activated_at === undefined ||
    typeof raw.must_change_password !== "boolean" ||
    password_changed_at === undefined ||
    verified_episode_count === null ||
    version === null
  ) {
    return null;
  }
  return {
    worker_account_id: raw.worker_account_id,
    ...(raw.worker_id !== undefined ? { worker_id: worker_id as string | null } : {}),
    ...(raw.worker_code !== undefined ? { worker_code: worker_code as string | null } : {}),
    ...(raw.login_username !== undefined
      ? { login_username: login_username as string | null }
      : {}),
    ...(raw.account_origin !== undefined
      ? { account_origin: account_origin as string | null }
      : {}),
    ...(raw.registration_phone !== undefined
      ? { registration_phone: registration_phone as string | null }
      : {}),
    ...(raw.referral_code !== undefined
      ? { referral_code: referral_code as string | null }
      : {}),
    app_user_id: raw.app_user_id,
    display_name,
    cccd_masked,
    cccd_last4,
    account_state,
    activated_at,
    must_change_password: raw.must_change_password,
    password_changed_at,
    verified_episode_count,
    version,
  };
}

export function projectWorkerPortalEpisodeList(
  raw: unknown,
): WorkerPortalEpisodeList | null {
  if (!isRecord(raw)) return null;
  const page = posInt(raw.page);
  const page_size = posInt(raw.page_size);
  const total = nonNegInt(raw.total);
  if (
    !isUuid(raw.worker_account_id) ||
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
    const employee_code = nonEmptyStr(item.employee_code);
    const project_id = nonEmptyStr(item.project_id);
    const project_name = nonEmptyStr(item.project_name);
    const first_work_date = nonEmptyStr(item.first_work_date);
    const labor_type = nonEmptyStr(item.labor_type);
    const labor_type_display = nonEmptyStr(item.labor_type_display);
    const provider_type = nonEmptyStr(item.provider_type);
    const employment_status = employmentStatusVal(item.employment_status);
    const employment_status_effective_date = nullableStr(
      item.employment_status_effective_date,
    );
    const leave_date = nullableStr(item.leave_date);
    const verified_at = nonEmptyStr(item.verified_at);
    const entry_version = posInt(item.entry_version);
    if (
      !isUuid(item.entry_id) ||
      !isUuid(item.link_id) ||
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
      entry_id: item.entry_id,
      link_id: item.link_id,
      employee_code,
      project_id,
      project_name,
      first_work_date,
      labor_type,
      labor_type_display,
      provider_type,
      employment_status,
      employment_status_effective_date,
      leave_date,
      verified_at,
      entry_version,
    });
  }
  return {
    worker_account_id: raw.worker_account_id,
    page,
    page_size,
    total,
    episodes,
  };
}

export function projectWorkerPortalEpisodeDetail(
  raw: unknown,
): WorkerPortalEpisodeDetail | null {
  if (!isRecord(raw)) return null;
  // Fail closed if any out-of-scope sensitive field leaks into RPC output.
  if (
    "payment" in raw ||
    "documents" in raw ||
    "phone" in raw ||
    "address" in raw ||
    "notes" in raw ||
    "internal_notes" in raw ||
    "leave_reason_text" in raw
  ) {
    return null;
  }
  const verified_at = nonEmptyStr(raw.verified_at);
  const employee_code = nonEmptyStr(raw.employee_code);
  const project_id = nonEmptyStr(raw.project_id);
  const project_name = nonEmptyStr(raw.project_name);
  const first_work_date = nonEmptyStr(raw.first_work_date);
  const labor_type = nonEmptyStr(raw.labor_type);
  const labor_type_display = nonEmptyStr(raw.labor_type_display);
  const provider_type = nonEmptyStr(raw.provider_type);
  const team_name = nullableStr(raw.team_name);
  const recruiter_name = nullableStr(raw.recruiter_name);
  const employment_status = employmentStatusVal(raw.employment_status);
  const employment_status_effective_date = nullableStr(
    raw.employment_status_effective_date,
  );
  const leave_date = nullableStr(raw.leave_date);
  const display_name = nonEmptyStr(raw.display_name);
  const gender = nullableStr(raw.gender);
  const date_of_birth = nullableStr(raw.date_of_birth);
  const cccd_masked = nullableCccdMaskedVal(raw.cccd_masked);
  const cccd_last4 = nullableCccdLast4Val(raw.cccd_last4);
  const address_masked = nullableStr(raw.address_masked);
  const phone_masked = nullableStr(raw.phone_masked);
  const entry_version = posInt(raw.entry_version);
  if (
    !isUuid(raw.worker_account_id) ||
    !isUuid(raw.entry_id) ||
    !isUuid(raw.link_id) ||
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
    !Array.isArray(raw.employment_status_history)
  ) {
    return null;
  }

  const employment_status_history: WorkerPortalEpisodeDetail["employment_status_history"] = [];
  for (const ev of raw.employment_status_history) {
    if (!isRecord(ev) || "leave_reason_text" in ev) return null;
    const status = employmentStatusVal(ev.status);
    const effective_date = nullableStr(ev.effective_date);
    const ev_leave_date = nullableStr(ev.leave_date);
    const version = posInt(ev.version);
    const applied_at = nonEmptyStr(ev.applied_at);
    if (
      !isUuid(ev.event_id) ||
      !status ||
      effective_date === undefined ||
      ev_leave_date === undefined ||
      version === null ||
      !applied_at
    ) {
      return null;
    }
    employment_status_history.push({
      event_id: ev.event_id,
      status,
      effective_date,
      leave_date: ev_leave_date,
      version,
      applied_at,
    });
  }

  return {
    worker_account_id: raw.worker_account_id,
    entry_id: raw.entry_id,
    link_id: raw.link_id,
    verified_at,
    employee_code,
    project_id,
    project_name,
    first_work_date,
    labor_type,
    labor_type_display,
    provider_type,
    team_name,
    recruiter_name,
    employment_status,
    employment_status_effective_date,
    leave_date,
    display_name,
    gender,
    date_of_birth,
    cccd_masked,
    cccd_last4,
    address_masked,
    phone_masked,
    entry_version,
    employment_status_history,
  };
}

/* ---------- 10. Worker Portal: Salary Advance History & Evidence ---------- */

export const WORKER_SALARY_ADVANCE_MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;
export const WORKER_SALARY_ADVANCE_EVIDENCE_MAX_VERSION = 1_000_000;

const SALARY_ADVANCE_QUERY_KEYS = new Set(["month", "page", "page_size"]);

export type WorkerPortalSalaryAdvanceQuery = {
  month: string | null;
  page: number;
  page_size: number;
};

export function parseWorkerPortalSalaryAdvancesQuery(
  url: URL,
): WorkerParseResult<WorkerPortalSalaryAdvanceQuery> {
  const seenKeys = new Set<string>();
  for (const key of url.searchParams.keys()) {
    const normalized = key.replace(/[-_]/g, "").toLowerCase();
    if (
      FORBIDDEN_WORKER_OVERRIDE_KEYS.has(normalized) ||
      normalized === "appuserid" ||
      normalized === "actorid" ||
      normalized === "authsubject"
    ) {
      return { ok: false, code: "CLIENT_AUTHORITY_FIELD_FORBIDDEN", status: 400 };
    }
    if (!SALARY_ADVANCE_QUERY_KEYS.has(key) || seenKeys.has(key)) {
      return { ok: false, code: "WORKER_INVALID", status: 400 };
    }
    seenKeys.add(key);
  }

  let month: string | null = null;
  const rawMonth = url.searchParams.get("month");
  if (rawMonth !== null) {
    const trimmed = rawMonth.trim();
    if (trimmed !== "" && trimmed.toUpperCase() !== "ALL") {
      if (!WORKER_SALARY_ADVANCE_MONTH_PATTERN.test(trimmed)) {
        return { ok: false, code: "WORKER_INVALID", status: 400 };
      }
      month = trimmed;
    }
  }

  const page = parsePositiveIntQuery(url.searchParams.get("page"), 1, 1, 1000);
  const page_size = parsePositiveIntQuery(url.searchParams.get("page_size"), 25, 1, 100);
  if (page === null || page_size === null) {
    return { ok: false, code: "WORKER_INVALID", status: 400 };
  }

  return { ok: true, value: { month, page, page_size } };
}

export function parseWorkerPortalEvidenceVersionParam(
  raw: string,
): WorkerParseResult<number> {
  if (typeof raw !== "string") {
    return { ok: false, code: "WORKER_INVALID", status: 400 };
  }
  const trimmed = raw.trim();
  if (!/^[1-9]\d{0,6}$/.test(trimmed)) {
    return { ok: false, code: "WORKER_INVALID", status: 400 };
  }
  const num = Number(trimmed);
  if (
    !Number.isSafeInteger(num) ||
    num < 1 ||
    num > WORKER_SALARY_ADVANCE_EVIDENCE_MAX_VERSION
  ) {
    return { ok: false, code: "WORKER_INVALID", status: 400 };
  }
  return { ok: true, value: num };
}

export type WorkerPortalSalaryAdvancePaymentMethod = "CASH" | "BANK_TRANSFER";
export type WorkerPortalSalaryAdvanceRequestState =
  | "OPEN"
  | "NEEDS_INFO"
  | "APPROVED"
  | "REJECTED"
  | "HANDLED_EXTERNALLY";
export type WorkerPortalSalaryAdvanceEvidenceReviewState =
  | "NOT_UPLOADED"
  | "PENDING_REVIEW"
  | "REVIEWED"
  | "RETAKE_REQUIRED";
export type WorkerPortalSalaryAdvanceEvidenceKind =
  | "CASH_HANDOVER_PHOTO"
  | "BANK_TRANSFER_RECEIPT";
export type WorkerPortalSalaryAdvanceEvidenceMimeType = "image/jpeg" | "image/png";

export type WorkerPortalSalaryAdvanceEvidencePhoto = {
  version: number;
  evidence_kind: WorkerPortalSalaryAdvanceEvidenceKind;
  mime_type: WorkerPortalSalaryAdvanceEvidenceMimeType;
  size_bytes: number;
  uploaded_at: string;
  preview_url: string;
};

export type WorkerPortalSalaryAdvanceSummary = {
  total_count: number;
  approved_count: number;
  approved_amount_vnd: string;
  disbursed_count: number;
  disbursed_amount_vnd: string;
  pending_count: number;
  this_month_amount_vnd: string;
};

export type WorkerPortalSalaryAdvanceItem = {
  request_id: string;
  voucher_code: string;
  worker_entry_id: string;
  employee_code: string;
  project_id: string;
  project_name: string;
  requested_amount_vnd: string;
  payment_method: WorkerPortalSalaryAdvancePaymentMethod;
  request_state: WorkerPortalSalaryAdvanceRequestState;
  evidence_review_state: WorkerPortalSalaryAdvanceEvidenceReviewState;
  is_disbursed: boolean;
  disbursed_at: string | null;
  decided_at: string | null;
  created_at: string;
  effective_date: string;
  evidence_photos: WorkerPortalSalaryAdvanceEvidencePhoto[];
};

export type WorkerPortalSalaryAdvanceList = {
  worker_account_id: string;
  page: number;
  page_size: number;
  total: number;
  month: string | null;
  available_months: string[];
  summary: WorkerPortalSalaryAdvanceSummary;
  items: WorkerPortalSalaryAdvanceItem[];
};

export type WorkerPortalSalaryAdvanceEvidencePreviewContext = {
  storage_key: string;
  mime_type: WorkerPortalSalaryAdvanceEvidenceMimeType;
  size_bytes: number;
  checksum_sha256: string;
  evidence_version: number;
  evidence_kind: WorkerPortalSalaryAdvanceEvidenceKind;
};

function nonNegDecimalStr(v: unknown): string | null {
  return typeof v === "string" && /^\d+$/.test(v) ? v : null;
}

function monthStr(v: unknown): string | null {
  return typeof v === "string" && WORKER_SALARY_ADVANCE_MONTH_PATTERN.test(v) ? v : null;
}

function salaryAdvancePaymentMethodVal(
  v: unknown,
): WorkerPortalSalaryAdvancePaymentMethod | null {
  return v === "CASH" || v === "BANK_TRANSFER" ? v : null;
}

function salaryAdvanceRequestStateVal(
  v: unknown,
): WorkerPortalSalaryAdvanceRequestState | null {
  return v === "OPEN" ||
    v === "NEEDS_INFO" ||
    v === "APPROVED" ||
    v === "REJECTED" ||
    v === "HANDLED_EXTERNALLY"
    ? v
    : null;
}

function salaryAdvanceEvidenceReviewStateVal(
  v: unknown,
): WorkerPortalSalaryAdvanceEvidenceReviewState | null {
  return v === "NOT_UPLOADED" ||
    v === "PENDING_REVIEW" ||
    v === "REVIEWED" ||
    v === "RETAKE_REQUIRED"
    ? v
    : null;
}

function salaryAdvanceEvidenceKindVal(
  v: unknown,
): WorkerPortalSalaryAdvanceEvidenceKind | null {
  return v === "CASH_HANDOVER_PHOTO" || v === "BANK_TRANSFER_RECEIPT" ? v : null;
}

function salaryAdvanceEvidenceMimeTypeVal(
  v: unknown,
): WorkerPortalSalaryAdvanceEvidenceMimeType | null {
  return v === "image/jpeg" || v === "image/png" ? v : null;
}

export function projectWorkerPortalSalaryAdvanceList(
  raw: unknown,
): WorkerPortalSalaryAdvanceList | null {
  if (!isRecord(raw)) return null;
  const worker_account_id = isUuid(raw.worker_account_id) ? raw.worker_account_id : null;
  const page = posInt(raw.page);
  const page_size = posInt(raw.page_size);
  const total = nonNegInt(raw.total);
  const month = raw.month === null ? null : monthStr(raw.month);
  if (
    !worker_account_id ||
    page === null ||
    page > 1000 ||
    page_size === null ||
    page_size > 100 ||
    total === null ||
    (raw.month !== null && month === null) ||
    !Array.isArray(raw.available_months) ||
    !isRecord(raw.summary) ||
    !Array.isArray(raw.items)
  ) {
    return null;
  }

  const available_months: string[] = [];
  for (const m of raw.available_months) {
    const parsedMonth = monthStr(m);
    if (!parsedMonth) return null;
    available_months.push(parsedMonth);
  }

  const s = raw.summary;
  const total_count = nonNegInt(s.total_count);
  const approved_count = nonNegInt(s.approved_count);
  const approved_amount_vnd = nonNegDecimalStr(s.approved_amount_vnd);
  const disbursed_count = nonNegInt(s.disbursed_count);
  const disbursed_amount_vnd = nonNegDecimalStr(s.disbursed_amount_vnd);
  const pending_count = nonNegInt(s.pending_count);
  const this_month_amount_vnd = nonNegDecimalStr(s.this_month_amount_vnd);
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
    const request_id = isUuid(entry.request_id) ? entry.request_id : null;
    const voucher_code = nonEmptyStr(entry.voucher_code);
    const worker_entry_id = isUuid(entry.worker_entry_id) ? entry.worker_entry_id : null;
    const employee_code = nonEmptyStr(entry.employee_code);
    const project_id = nonEmptyStr(entry.project_id);
    const project_name = nonEmptyStr(entry.project_name);
    const requested_amount_vnd = nonNegDecimalStr(entry.requested_amount_vnd);
    const payment_method = salaryAdvancePaymentMethodVal(entry.payment_method);
    const request_state = salaryAdvanceRequestStateVal(entry.request_state);
    const evidence_review_state = salaryAdvanceEvidenceReviewStateVal(
      entry.evidence_review_state,
    );
    const is_disbursed =
      typeof entry.is_disbursed === "boolean" ? entry.is_disbursed : null;
    const disbursed_at = nullableStr(entry.disbursed_at);
    const decided_at = nullableStr(entry.decided_at);
    const created_at = nonEmptyStr(entry.created_at);
    const effective_date =
      typeof entry.effective_date === "string" &&
      /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(entry.effective_date)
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
      const version = posInt(p.version);
      const evidence_kind = salaryAdvanceEvidenceKindVal(p.evidence_kind);
      const mime_type = salaryAdvanceEvidenceMimeTypeVal(p.mime_type);
      const size_bytes = posInt(p.size_bytes);
      const uploaded_at = nonEmptyStr(p.uploaded_at);
      const expectedPreviewUrl = `/api/worker/salary-advances/${request_id}/evidence/${version}/preview`;
      const preview_url = nonEmptyStr(p.preview_url);
      if (
        version === null ||
        version > WORKER_SALARY_ADVANCE_EVIDENCE_MAX_VERSION ||
        !evidence_kind ||
        !mime_type ||
        size_bytes === null ||
        !uploaded_at ||
        preview_url !== expectedPreviewUrl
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
      voucher_code,
      worker_entry_id,
      employee_code,
      project_id,
      project_name,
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

export function projectWorkerPortalSalaryAdvanceEvidencePreviewContext(
  raw: unknown,
): WorkerPortalSalaryAdvanceEvidencePreviewContext | null {
  if (!isRecord(raw)) return null;
  const storage_key = nonEmptyStr(raw.storage_key);
  const mime_type = salaryAdvanceEvidenceMimeTypeVal(raw.mime_type);
  const size_bytes = posInt(raw.size_bytes);
  const checksum_sha256 =
    typeof raw.checksum_sha256 === "string" && /^[0-9a-f]{64}$/.test(raw.checksum_sha256)
      ? raw.checksum_sha256
      : null;
  const evidence_version = posInt(raw.evidence_version);
  const evidence_kind = salaryAdvanceEvidenceKindVal(raw.evidence_kind);
  if (
    !storage_key ||
    !mime_type ||
    size_bytes === null ||
    !checksum_sha256 ||
    evidence_version === null ||
    evidence_version > WORKER_SALARY_ADVANCE_EVIDENCE_MAX_VERSION ||
    !evidence_kind
  ) {
    return null;
  }
  return {
    storage_key,
    mime_type,
    size_bytes,
    checksum_sha256,
    evidence_version,
    evidence_kind,
  };
}

export type WorkerPortalWorkdayCheckWindowStatus = "OPEN" | "EXPIRED" | "FINALIZED";
export type WorkerPortalWorkdayConfirmationState =
  | "CONFIRMED_BY_WORKER"
  | "DISPUTED"
  | "AUTO_CONFIRMED";

export type WorkerPortalWorkdayCheckQuery = {
  period_id: string | null;
};

export type WorkerPortalConfirmWorkdayBody = {
  row_id: string;
  worker_note: string | null;
};

export type WorkerPortalWorkdayCheckWorker = {
  worker_account_id: string;
  worker_id: string | null;
  worker_code: string | null;
  display_name: string;
};

export type WorkerPortalWorkdayCheckPeriod = {
  period_id: string;
  period_code: string;
  label: string;
  default_start_date: string;
  default_end_date: string;
  status: "OPEN" | "CLOSED";
};

export type WorkerPortalWorkdayCheckItem = {
  row_id: string;
  batch_id: string;
  period_id: string;
  period_code: string;
  period_label: string;
  project_id: string;
  project_name: string;
  entry_id: string;
  employee_code: string;
  total_workdays: number | null;
  hc_workdays: number | null;
  cn_workdays: number | null;
  holiday_workdays: number | null;
  prev_month_workdays: number | null;
  total_hours: number | null;
  daily_breakdown_json?: Record<string, Record<string, unknown>> | null;
  shift_hours_json?: Record<string, number | null> | null;
  match_tier: "AUTO_DETERMINISTIC" | "CONFIRMED_MANUAL";
  published_at: string | null;
  check_opened_at: string | null;
  check_deadline_at: string | null;
  workday_finalized_at: string | null;
  check_window_days: number;
  check_window_status: WorkerPortalWorkdayCheckWindowStatus;
  confirmation_state: WorkerPortalWorkdayConfirmationState | null;
  confirmed_at: string | null;
  worker_note: string | null;
  dispute_request_id: string | null;
  dispute_request_code: string | null;
  dispute_status: string | null;
  can_confirm: boolean;
  can_dispute: boolean;
};

export type WorkerPortalWorkdayCheckList = {
  worker: WorkerPortalWorkdayCheckWorker;
  periods: WorkerPortalWorkdayCheckPeriod[];
  items: WorkerPortalWorkdayCheckItem[];
};

export type WorkerPortalWorkdayConfirmation = {
  confirmation_id: string;
  row_id: string;
  period_id: string;
  project_id: string;
  confirmation_state: WorkerPortalWorkdayConfirmationState;
  confirmed_at: string;
  worker_note: string | null;
};

export type WorkerPortalConfirmWorkdayResult = {
  confirmation: WorkerPortalWorkdayConfirmation;
  already_confirmed: boolean;
};

const WORKDAY_CHECK_QUERY_KEYS = new Set(["period_id"]);
const WORKDAY_CONFIRM_ALLOWED_KEYS = new Set(["row_id", "worker_note"]);
const WORKDAY_NOTE_CONTROL_CHAR_PATTERN = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/;

export function parseWorkerPortalWorkdayCheckQuery(
  url: URL,
): WorkerParseResult<WorkerPortalWorkdayCheckQuery> {
  const seenKeys = new Set<string>();
  for (const key of url.searchParams.keys()) {
    const normalized = key.replace(/[-_]/g, "").toLowerCase();
    if (
      FORBIDDEN_WORKER_OVERRIDE_KEYS.has(normalized) ||
      normalized === "appuserid" ||
      normalized === "actorid" ||
      normalized === "authsubject"
    ) {
      return { ok: false, code: "CLIENT_AUTHORITY_FIELD_FORBIDDEN", status: 400 };
    }
    if (!WORKDAY_CHECK_QUERY_KEYS.has(key) || seenKeys.has(key)) {
      return { ok: false, code: "WORKER_INVALID", status: 400 };
    }
    seenKeys.add(key);
  }

  const rawPeriodId = url.searchParams.get("period_id");
  if (rawPeriodId === null || rawPeriodId.trim() === "") {
    return { ok: true, value: { period_id: null } };
  }
  const periodId = rawPeriodId.trim();
  if (!isUuid(periodId)) {
    return { ok: false, code: "WORKER_INVALID", status: 400 };
  }
  return { ok: true, value: { period_id: periodId } };
}

export function parseWorkerPortalConfirmWorkdayBody(
  body: unknown,
): WorkerParseResult<WorkerPortalConfirmWorkdayBody> {
  if (!isRecord(body)) {
    return { ok: false, code: "WORKER_INVALID", status: 400 };
  }
  const keys = Object.keys(body);
  if (keys.some((k) => !WORKDAY_CONFIRM_ALLOWED_KEYS.has(k)) || !Object.hasOwn(body, "row_id")) {
    return { ok: false, code: "WORKER_INVALID", status: 400 };
  }
  if (!isUuid(body.row_id)) {
    return { ok: false, code: "WORKER_INVALID", status: 400 };
  }

  let worker_note: string | null = null;
  if (Object.hasOwn(body, "worker_note") && body.worker_note !== null && body.worker_note !== undefined) {
    if (typeof body.worker_note !== "string") {
      return { ok: false, code: "WORKER_INVALID", status: 400 };
    }
    if (WORKDAY_NOTE_CONTROL_CHAR_PATTERN.test(body.worker_note)) {
      return { ok: false, code: "WORKER_INVALID", status: 400 };
    }
    const trimmed = body.worker_note.trim();
    if (trimmed.length > 1000) {
      return { ok: false, code: "WORKER_INVALID", status: 400 };
    }
    worker_note = trimmed.length > 0 ? trimmed : null;
  }

  return {
    ok: true,
    value: {
      row_id: body.row_id,
      worker_note,
    },
  };
}

function nullableFiniteNumeric(v: unknown): number | null | undefined {
  if (v === null || v === undefined) return null;
  if (typeof v === "number" && Number.isFinite(v)) {
    return Object.is(v, -0) ? 0 : v;
  }
  if (typeof v === "string" && /^-?\d+(?:\.\d+)?$/.test(v.trim())) {
    const n = Number(v.trim());
    return Number.isFinite(n) ? (Object.is(n, -0) ? 0 : n) : undefined;
  }
  return undefined;
}

function workdayCheckWindowStatusVal(
  v: unknown,
): WorkerPortalWorkdayCheckWindowStatus | null {
  return v === "OPEN" || v === "EXPIRED" || v === "FINALIZED" ? v : null;
}

function workdayConfirmationStateVal(
  v: unknown,
): WorkerPortalWorkdayConfirmationState | null {
  return v === "CONFIRMED_BY_WORKER" || v === "DISPUTED" || v === "AUTO_CONFIRMED"
    ? v
    : null;
}

function exactObjectKeys(
  obj: Record<string, unknown>,
  requiredKeys: readonly string[],
  optionalKeys: readonly string[] = [],
): boolean {
  const allowed = new Set([...requiredKeys, ...optionalKeys]);
  const actual = Object.keys(obj);
  for (const k of actual) {
    if (!allowed.has(k)) return false;
  }
  for (const k of requiredKeys) {
    if (!Object.hasOwn(obj, k)) return false;
  }
  return true;
}

export function projectWorkerPortalWorkdayCheckList(
  raw: unknown,
): WorkerPortalWorkdayCheckList | null {
  if (!isRecord(raw) || !exactObjectKeys(raw, ["worker", "periods", "items"])) {
    return null;
  }

  const rawWorker = raw.worker;
  if (
    !isRecord(rawWorker) ||
    !exactObjectKeys(rawWorker, ["worker_account_id", "worker_id", "worker_code", "display_name"])
  ) {
    return null;
  }
  const worker_account_id = isUuid(rawWorker.worker_account_id)
    ? rawWorker.worker_account_id
    : null;
  const worker_id = nullableUuid(rawWorker.worker_id);
  const worker_code = nullableStr(rawWorker.worker_code);
  const display_name = nonEmptyStr(rawWorker.display_name);
  if (!worker_account_id || worker_id === undefined || worker_code === undefined || !display_name) {
    return null;
  }

  if (!Array.isArray(raw.periods) || !Array.isArray(raw.items)) {
    return null;
  }

  const periods: WorkerPortalWorkdayCheckPeriod[] = [];
  for (const p of raw.periods) {
    if (
      !isRecord(p) ||
      !exactObjectKeys(p, [
        "period_id",
        "period_code",
        "label",
        "default_start_date",
        "default_end_date",
        "status",
      ])
    ) {
      return null;
    }
    const period_id = isUuid(p.period_id) ? p.period_id : null;
    const period_code = nonEmptyStr(p.period_code);
    const label = nonEmptyStr(p.label);
    const default_start_date = nonEmptyStr(p.default_start_date);
    const default_end_date = nonEmptyStr(p.default_end_date);
    const status = p.status === "OPEN" || p.status === "CLOSED" ? p.status : null;
    if (
      !period_id ||
      !period_code ||
      !label ||
      !default_start_date ||
      !default_end_date ||
      !status
    ) {
      return null;
    }
    periods.push({
      period_id,
      period_code,
      label,
      default_start_date,
      default_end_date,
      status,
    });
  }

  const itemKeys = [
    "row_id",
    "batch_id",
    "period_id",
    "period_code",
    "period_label",
    "project_id",
    "project_name",
    "entry_id",
    "employee_code",
    "total_workdays",
    "hc_workdays",
    "cn_workdays",
    "holiday_workdays",
    "prev_month_workdays",
    "total_hours",
    "match_tier",
    "published_at",
    "check_opened_at",
    "check_deadline_at",
    "workday_finalized_at",
    "check_window_days",
    "check_window_status",
    "confirmation_state",
    "confirmed_at",
    "worker_note",
    "dispute_request_id",
    "dispute_request_code",
    "dispute_status",
    "can_confirm",
    "can_dispute",
  ] as const;

  const optionalItemKeys = [
    "daily_breakdown_json",
    "shift_hours_json",
  ] as const;

  const items: WorkerPortalWorkdayCheckItem[] = [];
  for (const it of raw.items) {
    if (!isRecord(it) || !exactObjectKeys(it, itemKeys, optionalItemKeys)) {
      return null;
    }
    const row_id = isUuid(it.row_id) ? it.row_id : null;
    const batch_id = isUuid(it.batch_id) ? it.batch_id : null;
    const period_id = isUuid(it.period_id) ? it.period_id : null;
    const period_code = nonEmptyStr(it.period_code);
    const period_label = nonEmptyStr(it.period_label);
    const project_id = nonEmptyStr(it.project_id);
    const project_name = nonEmptyStr(it.project_name);
    const entry_id = isUuid(it.entry_id) ? it.entry_id : null;
    const employee_code = nonEmptyStr(it.employee_code);
    const total_workdays = nullableFiniteNumeric(it.total_workdays);
    const hc_workdays = nullableFiniteNumeric(it.hc_workdays);
    const cn_workdays = nullableFiniteNumeric(it.cn_workdays);
    const holiday_workdays = nullableFiniteNumeric(it.holiday_workdays);
    const prev_month_workdays = nullableFiniteNumeric(it.prev_month_workdays);
    const total_hours = nullableFiniteNumeric(it.total_hours);
    const match_tier =
      it.match_tier === "AUTO_DETERMINISTIC" || it.match_tier === "CONFIRMED_MANUAL"
        ? it.match_tier
        : null;
    const published_at = nullableStr(it.published_at);
    const check_opened_at = nullableStr(it.check_opened_at);
    const check_deadline_at = nullableStr(it.check_deadline_at);
    const workday_finalized_at = nullableStr(it.workday_finalized_at);
    const check_window_days = posInt(it.check_window_days);
    const check_window_status = workdayCheckWindowStatusVal(it.check_window_status);
    const confirmation_state =
      it.confirmation_state === null
        ? null
        : (workdayConfirmationStateVal(it.confirmation_state) ?? undefined);
    const confirmed_at = nullableStr(it.confirmed_at);
    const worker_note = nullableStr(it.worker_note);
    const dispute_request_id = nullableUuid(it.dispute_request_id);
    const dispute_request_code = nullableStr(it.dispute_request_code);
    const dispute_status = nullableStr(it.dispute_status);
    const can_confirm = typeof it.can_confirm === "boolean" ? it.can_confirm : null;
    const can_dispute = typeof it.can_dispute === "boolean" ? it.can_dispute : null;

    const daily_breakdown_json =
      it.daily_breakdown_json === undefined || it.daily_breakdown_json === null
        ? null
        : isRecord(it.daily_breakdown_json)
          ? (it.daily_breakdown_json as Record<string, Record<string, unknown>>)
          : undefined;
    let shift_hours_json: Record<string, number | null> | null | undefined = null;
    if (it.shift_hours_json !== undefined && it.shift_hours_json !== null) {
      if (!isRecord(it.shift_hours_json)) {
        shift_hours_json = undefined;
      } else {
        const cleanShift: Record<string, number | null> = {};
        for (const [k, v] of Object.entries(it.shift_hours_json)) {
          const parsedNum = nullableFiniteNumeric(v);
          if (parsedNum === undefined) {
            shift_hours_json = undefined;
            break;
          }
          cleanShift[k] = parsedNum;
        }
        if (shift_hours_json !== undefined) {
          shift_hours_json = cleanShift;
        }
      }
    }

    if (
      !row_id ||
      !batch_id ||
      !period_id ||
      !period_code ||
      !period_label ||
      !project_id ||
      !project_name ||
      !entry_id ||
      !employee_code ||
      total_workdays === undefined ||
      hc_workdays === undefined ||
      cn_workdays === undefined ||
      holiday_workdays === undefined ||
      prev_month_workdays === undefined ||
      total_hours === undefined ||
      daily_breakdown_json === undefined ||
      shift_hours_json === undefined ||
      !match_tier ||
      published_at === undefined ||
      check_opened_at === undefined ||
      check_deadline_at === undefined ||
      workday_finalized_at === undefined ||
      check_window_days === null ||
      !check_window_status ||
      confirmation_state === undefined ||
      confirmed_at === undefined ||
      worker_note === undefined ||
      dispute_request_id === undefined ||
      dispute_request_code === undefined ||
      dispute_status === undefined ||
      can_confirm === null ||
      can_dispute === null
    ) {
      return null;
    }

    items.push({
      row_id,
      batch_id,
      period_id,
      period_code,
      period_label,
      project_id,
      project_name,
      entry_id,
      employee_code,
      total_workdays,
      hc_workdays,
      cn_workdays,
      holiday_workdays,
      prev_month_workdays,
      total_hours,
      ...(it.daily_breakdown_json !== undefined ? { daily_breakdown_json } : {}),
      ...(it.shift_hours_json !== undefined ? { shift_hours_json } : {}),
      match_tier,
      published_at,
      check_opened_at,
      check_deadline_at,
      workday_finalized_at,
      check_window_days,
      check_window_status,
      confirmation_state,
      confirmed_at,
      worker_note,
      dispute_request_id,
      dispute_request_code,
      dispute_status,
      can_confirm,
      can_dispute,
    });
  }

  return {
    worker: {
      worker_account_id,
      worker_id,
      worker_code,
      display_name,
    },
    periods,
    items,
  };
}

export function projectWorkerPortalConfirmWorkdayResult(
  raw: unknown,
): WorkerPortalConfirmWorkdayResult | null {
  if (!isRecord(raw) || !exactObjectKeys(raw, ["confirmation", "already_confirmed"])) {
    return null;
  }
  if (typeof raw.already_confirmed !== "boolean") return null;
  const conf = raw.confirmation;
  if (
    !isRecord(conf) ||
    !exactObjectKeys(conf, [
      "confirmation_id",
      "row_id",
      "period_id",
      "project_id",
      "confirmation_state",
      "confirmed_at",
      "worker_note",
    ])
  ) {
    return null;
  }
  const confirmation_id = isUuid(conf.confirmation_id) ? conf.confirmation_id : null;
  const row_id = isUuid(conf.row_id) ? conf.row_id : null;
  const period_id = isUuid(conf.period_id) ? conf.period_id : null;
  const project_id = nonEmptyStr(conf.project_id);
  const confirmation_state = workdayConfirmationStateVal(conf.confirmation_state);
  const confirmed_at = nonEmptyStr(conf.confirmed_at);
  const worker_note = nullableStr(conf.worker_note);
  if (
    !confirmation_id ||
    !row_id ||
    !period_id ||
    !project_id ||
    !confirmation_state ||
    !confirmed_at ||
    worker_note === undefined
  ) {
    return null;
  }
  return {
    confirmation: {
      confirmation_id,
      row_id,
      period_id,
      project_id,
      confirmation_state,
      confirmed_at,
      worker_note,
    },
    already_confirmed: raw.already_confirmed,
  };
}

export type WorkerPortalPayslipPaymentStatus = "UNPAID" | "PAID";
export type WorkerPortalPayslipConfirmationState = "CONFIRMED_BY_WORKER" | "DISPUTED";
export type WorkerPortalPayslipAction = "CONFIRM" | "DISPUTE";
export type WorkerPortalPayslipBatchKind = "MONTHLY" | "WEEKLY";
export type WorkerPortalPayslipBatchKindFilter = "ALL" | "WEEKLY" | "MONTHLY";
export type WorkerPortalPayslipNetDisposition =
  | "PAYABLE"
  | "ZERO_SETTLED"
  | "NEGATIVE_CARRYOVER_NEXT"
  | "PM_RECOVERY";

export type WorkerPortalPayslipVisibleEvidence = {
  evidence_id: string;
  file_name: string;
  mime_type: string;
  byte_size: number;
  created_at: string | null;
};

export type WorkerPortalPayslipEvidenceContext = {
  evidence_id: string;
  payslip_row_id: string;
  payslip_batch_id: string;
  project_id: string;
  evidence_role: "PM_INDIVIDUAL_PROOF";
  visibility: "WORKER_VISIBLE";
  storage_key: string;
  file_name: string;
  mime_type: string;
  byte_size: number;
  sha256: string | null;
};

export type WorkerPortalPayslipsQuery = {
  period_id: string | null;
  batch_kind: WorkerPortalPayslipBatchKindFilter;
  period_month: string | null;
};

export type WorkerPortalConfirmPayslipBody = {
  action: WorkerPortalPayslipAction;
  worker_note: string | null;
  reason_text: string | null;
  idempotency_key: string | null;
};

export type WorkerPortalPayslipItem = {
  payslip_row_id: string;
  payslip_batch_id: string;
  batch_kind?: WorkerPortalPayslipBatchKind;
  project_pay_period_id?: string | null;
  subperiod_id?: string | null;
  subperiod_label?: string | null;
  period_id: string;
  period_code: string;
  period_label: string;
  period_month?: string | null;
  project_id: string;
  project_name: string;
  entry_id: string;
  employee_code: string;
  total_work_hours?: number | null;
  total_workdays: number | null;
  carryover_prev_hours?: number | null;
  carryover_prev_pay_vnd?: string;
  base_salary_vnd: string;
  overtime_salary_vnd: string;
  allowance_bonus_vnd: string;
  gross_income_vnd: string;
  advance_deduction_vnd: string;
  system_advance_deduction_vnd: string;
  weekly_paid_w1_vnd?: string;
  weekly_paid_w2_vnd?: string;
  weekly_paid_w3_vnd?: string;
  weekly_paid_w4_vnd?: string;
  weekly_paid_w5_vnd?: string;
  system_weekly_paid_total_vnd?: string;
  uniform_gear_deduction_vnd?: string;
  late_penalty_deduction_vnd?: string;
  prev_negative_carryover_vnd?: string;
  other_deduction_vnd: string;
  net_pay_vnd: string;
  net_disposition?: WorkerPortalPayslipNetDisposition;
  payment_status: WorkerPortalPayslipPaymentStatus;
  published_at: string | null;
  paid_at: string | null;
  confirmation_state: WorkerPortalPayslipConfirmationState | null;
  confirmed_at: string | null;
  worker_note: string | null;
  dispute_request_id: string | null;
  dispute_request_code: string | null;
  dispute_status: string | null;
  can_confirm: boolean;
  can_dispute: boolean;
  worker_visible_evidences?: WorkerPortalPayslipVisibleEvidence[];
};

export type WorkerPortalPayslipList = {
  worker: WorkerPortalWorkdayCheckWorker;
  periods: WorkerPortalWorkdayCheckPeriod[];
  items: WorkerPortalPayslipItem[];
};

export type WorkerPortalPayslipConfirmation = {
  confirmation_id: string;
  payslip_row_id: string;
  period_id: string;
  project_id: string;
  confirmation_state: WorkerPortalPayslipConfirmationState;
  confirmed_at: string;
  dispute_request_id: string | null;
  worker_note: string | null;
};

export type WorkerPortalPayslipDisputeSummary = {
  request_id: string;
  request_code: string;
  status: string;
  project_id: string;
  period_id: string;
  created_at: string | null;
};

export type WorkerPortalConfirmPayslipResult = {
  confirmation: WorkerPortalPayslipConfirmation;
  already_confirmed: boolean;
  dispute: WorkerPortalPayslipDisputeSummary | null;
};

const PAYSLIP_CONFIRM_ALLOWED_KEYS = new Set([
  "action",
  "worker_note",
  "reason_text",
  "idempotency_key",
]);

const PAYSLIP_QUERY_KEYS = new Set(["period_id", "batch_kind", "period_month"]);
const PAYSLIP_PERIOD_MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;

export function parseWorkerPortalPayslipsQuery(
  url: URL,
): WorkerParseResult<WorkerPortalPayslipsQuery> {
  const seenKeys = new Set<string>();
  for (const key of url.searchParams.keys()) {
    const normalized = key.replace(/[-_]/g, "").toLowerCase();
    if (
      FORBIDDEN_WORKER_OVERRIDE_KEYS.has(normalized) ||
      normalized === "appuserid" ||
      normalized === "actorid" ||
      normalized === "authsubject"
    ) {
      return { ok: false, code: "CLIENT_AUTHORITY_FIELD_FORBIDDEN", status: 400 };
    }
    if (!PAYSLIP_QUERY_KEYS.has(key) || seenKeys.has(key)) {
      return { ok: false, code: "WORKER_INVALID", status: 400 };
    }
    seenKeys.add(key);
  }

  let period_id: string | null = null;
  const rawPeriodId = url.searchParams.get("period_id");
  if (rawPeriodId !== null && rawPeriodId.trim() !== "") {
    const trimmed = rawPeriodId.trim();
    if (!isUuid(trimmed)) {
      return { ok: false, code: "WORKER_INVALID", status: 400 };
    }
    period_id = trimmed;
  }

  let batch_kind: WorkerPortalPayslipBatchKindFilter = "ALL";
  const rawKind = url.searchParams.get("batch_kind");
  if (rawKind !== null && rawKind.trim() !== "") {
    const upper = rawKind.trim().toUpperCase();
    if (upper !== "ALL" && upper !== "WEEKLY" && upper !== "MONTHLY") {
      return { ok: false, code: "WORKER_INVALID", status: 400 };
    }
    batch_kind = upper;
  }

  let period_month: string | null = null;
  const rawMonth = url.searchParams.get("period_month");
  if (rawMonth !== null && rawMonth.trim() !== "") {
    const trimmed = rawMonth.trim();
    if (!PAYSLIP_PERIOD_MONTH_PATTERN.test(trimmed)) {
      return { ok: false, code: "WORKER_INVALID", status: 400 };
    }
    period_month = trimmed;
  }

  return { ok: true, value: { period_id, batch_kind, period_month } };
}

export function parseWorkerPortalConfirmPayslipBody(
  body: unknown,
): WorkerParseResult<WorkerPortalConfirmPayslipBody> {
  if (!isRecord(body)) {
    return { ok: false, code: "WORKER_INVALID", status: 400 };
  }
  const keys = Object.keys(body);
  if (keys.some((k) => !PAYSLIP_CONFIRM_ALLOWED_KEYS.has(k))) {
    return { ok: false, code: "WORKER_INVALID", status: 400 };
  }

  let action: WorkerPortalPayslipAction = "CONFIRM";
  if (Object.hasOwn(body, "action") && body.action !== undefined && body.action !== null) {
    if (typeof body.action !== "string") {
      return { ok: false, code: "WORKER_INVALID", status: 400 };
    }
    const upper = body.action.trim().toUpperCase();
    if (upper !== "CONFIRM" && upper !== "DISPUTE") {
      return { ok: false, code: "WORKER_INVALID", status: 400 };
    }
    action = upper;
  }

  const parseOptionalText = (raw: unknown): string | null | undefined => {
    if (raw === undefined || raw === null) return null;
    if (typeof raw !== "string" || WORKDAY_NOTE_CONTROL_CHAR_PATTERN.test(raw)) {
      return undefined;
    }
    const trimmed = raw.trim();
    if (trimmed.length > 1000) return undefined;
    return trimmed.length > 0 ? trimmed : null;
  };

  const worker_note = parseOptionalText(body.worker_note);
  const reason_text = parseOptionalText(body.reason_text);
  if (worker_note === undefined || reason_text === undefined) {
    return { ok: false, code: "WORKER_INVALID", status: 400 };
  }

  let idempotency_key: string | null = null;
  if (
    Object.hasOwn(body, "idempotency_key") &&
    body.idempotency_key !== undefined &&
    body.idempotency_key !== null
  ) {
    const parsedKey = parseIdempotencyKey(body.idempotency_key);
    if (!parsedKey) {
      return { ok: false, code: "WORKER_INVALID", status: 400 };
    }
    idempotency_key = parsedKey;
  }

  if (action === "DISPUTE") {
    const effectiveReason = reason_text ?? worker_note;
    if (!effectiveReason || effectiveReason.length < 2) {
      return { ok: false, code: "WORKER_INVALID", status: 400 };
    }
  }

  return {
    ok: true,
    value: {
      action,
      worker_note,
      reason_text,
      idempotency_key,
    },
  };
}

function vndDecimalStr(v: unknown): string | null {
  if (typeof v === "string" && /^-?\d+(?:\.\d+)?$/.test(v.trim())) {
    return v.trim();
  }
  if (typeof v === "number" && Number.isFinite(v)) {
    return String(Math.round(Object.is(v, -0) ? 0 : v));
  }
  return null;
}

function payslipConfirmationStateVal(
  v: unknown,
): WorkerPortalPayslipConfirmationState | null {
  return v === "CONFIRMED_BY_WORKER" || v === "DISPUTED" ? v : null;
}

export function projectWorkerPortalPayslipList(
  raw: unknown,
): WorkerPortalPayslipList | null {
  if (!isRecord(raw) || !exactObjectKeys(raw, ["worker", "periods", "items"])) {
    return null;
  }

  const rawWorker = raw.worker;
  if (
    !isRecord(rawWorker) ||
    !exactObjectKeys(rawWorker, ["worker_account_id", "worker_id", "worker_code", "display_name"])
  ) {
    return null;
  }
  const worker_account_id = isUuid(rawWorker.worker_account_id)
    ? rawWorker.worker_account_id
    : null;
  const worker_id = nullableUuid(rawWorker.worker_id);
  const worker_code = nullableStr(rawWorker.worker_code);
  const display_name = nonEmptyStr(rawWorker.display_name);
  if (!worker_account_id || worker_id === undefined || worker_code === undefined || !display_name) {
    return null;
  }

  if (!Array.isArray(raw.periods) || !Array.isArray(raw.items)) {
    return null;
  }

  const periods: WorkerPortalWorkdayCheckPeriod[] = [];
  for (const p of raw.periods) {
    if (
      !isRecord(p) ||
      !exactObjectKeys(p, [
        "period_id",
        "period_code",
        "label",
        "default_start_date",
        "default_end_date",
        "status",
      ])
    ) {
      return null;
    }
    const period_id = isUuid(p.period_id) ? p.period_id : null;
    const period_code = nonEmptyStr(p.period_code);
    const label = nonEmptyStr(p.label);
    const default_start_date = nonEmptyStr(p.default_start_date);
    const default_end_date = nonEmptyStr(p.default_end_date);
    const status = p.status === "OPEN" || p.status === "CLOSED" ? p.status : null;
    if (
      !period_id ||
      !period_code ||
      !label ||
      !default_start_date ||
      !default_end_date ||
      !status
    ) {
      return null;
    }
    periods.push({
      period_id,
      period_code,
      label,
      default_start_date,
      default_end_date,
      status,
    });
  }

  const itemKeys = [
    "payslip_row_id",
    "payslip_batch_id",
    "period_id",
    "period_code",
    "period_label",
    "project_id",
    "project_name",
    "entry_id",
    "employee_code",
    "total_workdays",
    "base_salary_vnd",
    "overtime_salary_vnd",
    "allowance_bonus_vnd",
    "gross_income_vnd",
    "advance_deduction_vnd",
    "system_advance_deduction_vnd",
    "other_deduction_vnd",
    "net_pay_vnd",
    "payment_status",
    "published_at",
    "paid_at",
    "confirmation_state",
    "confirmed_at",
    "worker_note",
    "dispute_request_id",
    "dispute_request_code",
    "dispute_status",
    "can_confirm",
    "can_dispute",
  ] as const;

  const optionalItemKeys = [
    "batch_kind",
    "project_pay_period_id",
    "subperiod_id",
    "subperiod_label",
    "period_month",
    "total_work_hours",
    "carryover_prev_hours",
    "carryover_prev_pay_vnd",
    "weekly_paid_w1_vnd",
    "weekly_paid_w2_vnd",
    "weekly_paid_w3_vnd",
    "weekly_paid_w4_vnd",
    "weekly_paid_w5_vnd",
    "system_weekly_paid_total_vnd",
    "uniform_gear_deduction_vnd",
    "late_penalty_deduction_vnd",
    "prev_negative_carryover_vnd",
    "net_disposition",
    "worker_visible_evidences",
  ] as const;

  const items: WorkerPortalPayslipItem[] = [];
  for (const it of raw.items) {
    if (!isRecord(it) || !exactObjectKeys(it, itemKeys, optionalItemKeys)) {
      return null;
    }
    const payslip_row_id = isUuid(it.payslip_row_id) ? it.payslip_row_id : null;
    const payslip_batch_id = isUuid(it.payslip_batch_id) ? it.payslip_batch_id : null;
    const period_id = isUuid(it.period_id) ? it.period_id : null;
    const period_code = nonEmptyStr(it.period_code);
    const period_label = nonEmptyStr(it.period_label);
    const project_id = nonEmptyStr(it.project_id);
    const project_name = nonEmptyStr(it.project_name);
    const entry_id = isUuid(it.entry_id) ? it.entry_id : null;
    const employee_code = nonEmptyStr(it.employee_code);
    const total_workdays = nullableFiniteNumeric(it.total_workdays);
    const base_salary_vnd = vndDecimalStr(it.base_salary_vnd);
    const overtime_salary_vnd = vndDecimalStr(it.overtime_salary_vnd);
    const allowance_bonus_vnd = vndDecimalStr(it.allowance_bonus_vnd);
    const gross_income_vnd = vndDecimalStr(it.gross_income_vnd);
    const advance_deduction_vnd = vndDecimalStr(it.advance_deduction_vnd);
    const system_advance_deduction_vnd = vndDecimalStr(it.system_advance_deduction_vnd);
    const other_deduction_vnd = vndDecimalStr(it.other_deduction_vnd);
    const net_pay_vnd = vndDecimalStr(it.net_pay_vnd);
    const payment_status =
      it.payment_status === "UNPAID" || it.payment_status === "PAID"
        ? it.payment_status
        : null;
    const published_at = nullableStr(it.published_at);
    const paid_at = nullableStr(it.paid_at);
    const confirmation_state =
      it.confirmation_state === null
        ? null
        : (payslipConfirmationStateVal(it.confirmation_state) ?? undefined);
    const confirmed_at = nullableStr(it.confirmed_at);
    const worker_note = nullableStr(it.worker_note);
    const dispute_request_id = nullableUuid(it.dispute_request_id);
    const dispute_request_code = nullableStr(it.dispute_request_code);
    const dispute_status = nullableStr(it.dispute_status);
    const can_confirm = typeof it.can_confirm === "boolean" ? it.can_confirm : null;
    const can_dispute = typeof it.can_dispute === "boolean" ? it.can_dispute : null;

    const batch_kind =
      it.batch_kind === undefined
        ? undefined
        : it.batch_kind === "MONTHLY" || it.batch_kind === "WEEKLY"
          ? it.batch_kind
          : null;
    const project_pay_period_id =
      it.project_pay_period_id === undefined
        ? undefined
        : nullableUuid(it.project_pay_period_id);
    const subperiod_id =
      it.subperiod_id === undefined ? undefined : nullableUuid(it.subperiod_id);
    const subperiod_label =
      it.subperiod_label === undefined ? undefined : nullableStr(it.subperiod_label);
    const period_month =
      it.period_month === undefined ? undefined : nullableStr(it.period_month);
    const total_work_hours =
      it.total_work_hours === undefined
        ? undefined
        : nullableFiniteNumeric(it.total_work_hours);
    const carryover_prev_hours =
      it.carryover_prev_hours === undefined
        ? undefined
        : nullableFiniteNumeric(it.carryover_prev_hours);
    const carryover_prev_pay_vnd =
      it.carryover_prev_pay_vnd === undefined
        ? undefined
        : vndDecimalStr(it.carryover_prev_pay_vnd);
    const weekly_paid_w1_vnd =
      it.weekly_paid_w1_vnd === undefined ? undefined : vndDecimalStr(it.weekly_paid_w1_vnd);
    const weekly_paid_w2_vnd =
      it.weekly_paid_w2_vnd === undefined ? undefined : vndDecimalStr(it.weekly_paid_w2_vnd);
    const weekly_paid_w3_vnd =
      it.weekly_paid_w3_vnd === undefined ? undefined : vndDecimalStr(it.weekly_paid_w3_vnd);
    const weekly_paid_w4_vnd =
      it.weekly_paid_w4_vnd === undefined ? undefined : vndDecimalStr(it.weekly_paid_w4_vnd);
    const weekly_paid_w5_vnd =
      it.weekly_paid_w5_vnd === undefined ? undefined : vndDecimalStr(it.weekly_paid_w5_vnd);
    const system_weekly_paid_total_vnd =
      it.system_weekly_paid_total_vnd === undefined
        ? undefined
        : vndDecimalStr(it.system_weekly_paid_total_vnd);
    const uniform_gear_deduction_vnd =
      it.uniform_gear_deduction_vnd === undefined
        ? undefined
        : vndDecimalStr(it.uniform_gear_deduction_vnd);
    const late_penalty_deduction_vnd =
      it.late_penalty_deduction_vnd === undefined
        ? undefined
        : vndDecimalStr(it.late_penalty_deduction_vnd);
    const prev_negative_carryover_vnd =
      it.prev_negative_carryover_vnd === undefined
        ? undefined
        : vndDecimalStr(it.prev_negative_carryover_vnd);
    const net_disposition =
      it.net_disposition === undefined
        ? undefined
        : it.net_disposition === "PAYABLE" ||
            it.net_disposition === "ZERO_SETTLED" ||
            it.net_disposition === "NEGATIVE_CARRYOVER_NEXT" ||
            it.net_disposition === "PM_RECOVERY"
          ? it.net_disposition
          : null;

    let worker_visible_evidences: WorkerPortalPayslipVisibleEvidence[] | undefined;
    if (it.worker_visible_evidences !== undefined) {
      if (!Array.isArray(it.worker_visible_evidences)) {
        return null;
      }
      worker_visible_evidences = [];
      for (const ev of it.worker_visible_evidences) {
        if (
          !isRecord(ev) ||
          !exactObjectKeys(ev, [
            "evidence_id",
            "file_name",
            "mime_type",
            "byte_size",
            "created_at",
          ])
        ) {
          return null;
        }
        const evidence_id = isUuid(ev.evidence_id) ? ev.evidence_id : null;
        const file_name = nonEmptyStr(ev.file_name);
        const mime_type = nonEmptyStr(ev.mime_type);
        const byte_size = posInt(ev.byte_size);
        const created_at = nullableStr(ev.created_at);
        if (!evidence_id || !file_name || !mime_type || byte_size === null || created_at === undefined) {
          return null;
        }
        worker_visible_evidences.push({
          evidence_id,
          file_name,
          mime_type,
          byte_size,
          created_at,
        });
      }
    }

    if (
      !payslip_row_id ||
      !payslip_batch_id ||
      batch_kind === null ||
      (it.project_pay_period_id !== undefined && project_pay_period_id === undefined) ||
      (it.subperiod_id !== undefined && subperiod_id === undefined) ||
      (it.subperiod_label !== undefined && subperiod_label === undefined) ||
      (it.period_month !== undefined && period_month === undefined) ||
      (it.total_work_hours !== undefined && total_work_hours === undefined) ||
      (it.carryover_prev_hours !== undefined && carryover_prev_hours === undefined) ||
      carryover_prev_pay_vnd === null ||
      weekly_paid_w1_vnd === null ||
      weekly_paid_w2_vnd === null ||
      weekly_paid_w3_vnd === null ||
      weekly_paid_w4_vnd === null ||
      weekly_paid_w5_vnd === null ||
      system_weekly_paid_total_vnd === null ||
      uniform_gear_deduction_vnd === null ||
      late_penalty_deduction_vnd === null ||
      prev_negative_carryover_vnd === null ||
      net_disposition === null ||
      !period_id ||
      !period_code ||
      !period_label ||
      !project_id ||
      !project_name ||
      !entry_id ||
      !employee_code ||
      total_workdays === undefined ||
      base_salary_vnd === null ||
      overtime_salary_vnd === null ||
      allowance_bonus_vnd === null ||
      gross_income_vnd === null ||
      advance_deduction_vnd === null ||
      system_advance_deduction_vnd === null ||
      other_deduction_vnd === null ||
      net_pay_vnd === null ||
      !payment_status ||
      published_at === undefined ||
      paid_at === undefined ||
      confirmation_state === undefined ||
      confirmed_at === undefined ||
      worker_note === undefined ||
      dispute_request_id === undefined ||
      dispute_request_code === undefined ||
      dispute_status === undefined ||
      can_confirm === null ||
      can_dispute === null
    ) {
      return null;
    }

    items.push({
      payslip_row_id,
      payslip_batch_id,
      ...(batch_kind !== undefined ? { batch_kind } : {}),
      ...(it.project_pay_period_id !== undefined ? { project_pay_period_id } : {}),
      ...(it.subperiod_id !== undefined ? { subperiod_id } : {}),
      ...(it.subperiod_label !== undefined ? { subperiod_label } : {}),
      period_id,
      period_code,
      period_label,
      ...(it.period_month !== undefined ? { period_month } : {}),
      project_id,
      project_name,
      entry_id,
      employee_code,
      ...(it.total_work_hours !== undefined ? { total_work_hours } : {}),
      total_workdays,
      ...(it.carryover_prev_hours !== undefined ? { carryover_prev_hours } : {}),
      ...(carryover_prev_pay_vnd !== undefined ? { carryover_prev_pay_vnd } : {}),
      base_salary_vnd,
      overtime_salary_vnd,
      allowance_bonus_vnd,
      gross_income_vnd,
      advance_deduction_vnd,
      system_advance_deduction_vnd,
      ...(weekly_paid_w1_vnd !== undefined ? { weekly_paid_w1_vnd } : {}),
      ...(weekly_paid_w2_vnd !== undefined ? { weekly_paid_w2_vnd } : {}),
      ...(weekly_paid_w3_vnd !== undefined ? { weekly_paid_w3_vnd } : {}),
      ...(weekly_paid_w4_vnd !== undefined ? { weekly_paid_w4_vnd } : {}),
      ...(weekly_paid_w5_vnd !== undefined ? { weekly_paid_w5_vnd } : {}),
      ...(system_weekly_paid_total_vnd !== undefined
        ? { system_weekly_paid_total_vnd }
        : {}),
      ...(uniform_gear_deduction_vnd !== undefined ? { uniform_gear_deduction_vnd } : {}),
      ...(late_penalty_deduction_vnd !== undefined ? { late_penalty_deduction_vnd } : {}),
      ...(prev_negative_carryover_vnd !== undefined
        ? { prev_negative_carryover_vnd }
        : {}),
      other_deduction_vnd,
      net_pay_vnd,
      ...(net_disposition !== undefined ? { net_disposition } : {}),
      payment_status,
      published_at,
      paid_at,
      confirmation_state,
      confirmed_at,
      worker_note,
      dispute_request_id,
      dispute_request_code,
      dispute_status,
      can_confirm,
      can_dispute,
      ...(worker_visible_evidences !== undefined ? { worker_visible_evidences } : {}),
    });
  }

  return {
    worker: {
      worker_account_id,
      worker_id,
      worker_code,
      display_name,
    },
    periods,
    items,
  };
}

export function projectWorkerPortalConfirmPayslipResult(
  raw: unknown,
): WorkerPortalConfirmPayslipResult | null {
  if (!isRecord(raw) || !exactObjectKeys(raw, ["confirmation", "already_confirmed", "dispute"])) {
    return null;
  }
  if (typeof raw.already_confirmed !== "boolean") return null;
  const conf = raw.confirmation;
  if (
    !isRecord(conf) ||
    !exactObjectKeys(conf, [
      "confirmation_id",
      "payslip_row_id",
      "period_id",
      "project_id",
      "confirmation_state",
      "confirmed_at",
      "dispute_request_id",
      "worker_note",
    ])
  ) {
    return null;
  }
  const confirmation_id = isUuid(conf.confirmation_id) ? conf.confirmation_id : null;
  const payslip_row_id = isUuid(conf.payslip_row_id) ? conf.payslip_row_id : null;
  const period_id = isUuid(conf.period_id) ? conf.period_id : null;
  const project_id = nonEmptyStr(conf.project_id);
  const confirmation_state = payslipConfirmationStateVal(conf.confirmation_state);
  const confirmed_at = nonEmptyStr(conf.confirmed_at);
  const dispute_request_id = nullableUuid(conf.dispute_request_id);
  const worker_note = nullableStr(conf.worker_note);
  if (
    !confirmation_id ||
    !payslip_row_id ||
    !period_id ||
    !project_id ||
    !confirmation_state ||
    !confirmed_at ||
    dispute_request_id === undefined ||
    worker_note === undefined
  ) {
    return null;
  }

  // Strip internal assignee user IDs (new_task_assignee_ids) from dispute summary
  let dispute: WorkerPortalPayslipDisputeSummary | null = null;
  if (raw.dispute !== null) {
    if (!isRecord(raw.dispute)) return null;
    const request_id = isUuid(raw.dispute.request_id) ? raw.dispute.request_id : null;
    const request_code = nonEmptyStr(raw.dispute.request_code);
    const status = nonEmptyStr(raw.dispute.status);
    const dProj = nonEmptyStr(raw.dispute.project_id);
    const dPeriod = isUuid(raw.dispute.period_id) ? raw.dispute.period_id : null;
    const created_at = nullableStr(raw.dispute.created_at);
    if (!request_id || !request_code || !status || !dProj || !dPeriod || created_at === undefined) {
      return null;
    }
    dispute = {
      request_id,
      request_code,
      status,
      project_id: dProj,
      period_id: dPeriod,
      created_at,
    };
  }

  return {
    confirmation: {
      confirmation_id,
      payslip_row_id,
      period_id,
      project_id,
      confirmation_state,
      confirmed_at,
      dispute_request_id,
      worker_note,
    },
    already_confirmed: raw.already_confirmed,
    dispute,
  };
}

/**
 * Ironclad Worker Evidence PII Guard projection:
 * Accepts ONLY `visibility === "WORKER_VISIBLE"` AND `evidence_role === "PM_INDIVIDUAL_PROOF"`.
 * Rejects `PM_GROUP_SHEET`, `DISBURSEMENT_BILL`, or `INTERNAL_ONLY` unconditionally.
 */
export function projectWorkerPortalPayslipEvidenceContext(
  raw: unknown,
): WorkerPortalPayslipEvidenceContext | null {
  if (
    !isRecord(raw) ||
    !exactObjectKeys(raw, [
      "evidence_id",
      "payslip_row_id",
      "payslip_batch_id",
      "project_id",
      "evidence_role",
      "visibility",
      "storage_key",
      "file_name",
      "mime_type",
      "byte_size",
      "sha256",
    ])
  ) {
    return null;
  }
  const evidence_id = isUuid(raw.evidence_id) ? raw.evidence_id : null;
  const payslip_row_id = isUuid(raw.payslip_row_id) ? raw.payslip_row_id : null;
  const payslip_batch_id = isUuid(raw.payslip_batch_id) ? raw.payslip_batch_id : null;
  const project_id = nonEmptyStr(raw.project_id);
  const storage_key = nonEmptyStr(raw.storage_key);
  const file_name = nonEmptyStr(raw.file_name);
  const mime_type = nonEmptyStr(raw.mime_type);
  const byte_size = posInt(raw.byte_size);
  const sha256 = nullableStr(raw.sha256);

  if (
    raw.evidence_role !== "PM_INDIVIDUAL_PROOF" ||
    raw.visibility !== "WORKER_VISIBLE"
  ) {
    return null;
  }

  if (
    !evidence_id ||
    !payslip_row_id ||
    !payslip_batch_id ||
    !project_id ||
    !storage_key ||
    !file_name ||
    !mime_type ||
    byte_size === null ||
    sha256 === undefined
  ) {
    return null;
  }

  return {
    evidence_id,
    payslip_row_id,
    payslip_batch_id,
    project_id,
    evidence_role: "PM_INDIVIDUAL_PROOF",
    visibility: "WORKER_VISIBLE",
    storage_key,
    file_name,
    mime_type,
    byte_size,
    sha256,
  };
}

/* ---------- Canonical T1B JSON Fixtures (Masked CCCD Only, Zero Secrets) ---------- */

export const WORKER_PORTAL_T1B_FIXTURES = Object.freeze({
  NOT_CREATED: {
    ok: true as const,
    status: {
      entry_id: "10000000-0000-4000-8000-000000000101",
      entry_version: 2,
      display_name: "Nguyễn Văn An",
      project_id: "PRJ_ALPHA",
      employee_code: "hrp-2026-000101",
      cccd_masked: "********0123",
      cccd_last4: "0123",
      cccd_valid: true,
      ui_state: "NOT_CREATED" as const,
      can_provision: true,
      entry_linked: false,
      reconciliation_reasons: [] as string[],
      existing_account: null,
      links: [] as WorkerEntryLinkSummaryDto[],
    },
  },
  ALREADY_CREATED: {
    ok: true as const,
    status: {
      entry_id: "10000000-0000-4000-8000-000000000102",
      entry_version: 2,
      display_name: "Trần Thị Bình",
      project_id: "PRJ_ALPHA",
      employee_code: "hrp-2026-000102",
      cccd_masked: "********0456",
      cccd_last4: "0456",
      cccd_valid: true,
      ui_state: "ALREADY_CREATED" as const,
      can_provision: true,
      entry_linked: true,
      reconciliation_reasons: [] as string[],
      existing_account: {
        worker_account_id: "20000000-0000-4000-8000-000000000202",
        app_user_id: "30000000-0000-4000-8000-000000000302",
        display_name: "Trần Thị Bình",
        cccd_masked: "********0456",
        cccd_last4: "0456",
        account_state: "ACTIVE" as const,
        must_change_password: false,
        activated_at: "2026-12-01T08:00:00.000Z",
        password_changed_at: null,
        locked_at: null,
        lock_reason: null,
        version: 1,
        verified_episode_count: 1,
      },
      links: [
        {
          link_id: "40000000-0000-4000-8000-000000000402",
          worker_account_id: "20000000-0000-4000-8000-000000000202",
          link_state: "VERIFIED" as const,
          verified_entry_version: 2,
          verified_at: "2026-12-01T08:00:00.000Z",
          revoked_at: null,
          revocation_reason: null,
          reconciliation_reason: null,
        },
      ],
    },
  },
  NEEDS_RECONCILIATION: {
    ok: true as const,
    status: {
      entry_id: "10000000-0000-4000-8000-000000000103",
      entry_version: 4,
      display_name: "Lê Minh Châu",
      project_id: "PRJ_BETA",
      employee_code: "hrp-2026-000103",
      cccd_masked: "********0789",
      cccd_last4: "0789",
      cccd_valid: true,
      ui_state: "NEEDS_RECONCILIATION" as const,
      can_provision: true,
      entry_linked: false,
      reconciliation_reasons: ["CONFLICTING_DISPLAY_NAME"],
      existing_account: {
        worker_account_id: "20000000-0000-4000-8000-000000000203",
        app_user_id: "30000000-0000-4000-8000-000000000303",
        display_name: "Lê Minh C.",
        cccd_masked: "********0789",
        cccd_last4: "0789",
        account_state: "ACTIVE" as const,
        must_change_password: false,
        activated_at: "2026-11-20T09:00:00.000Z",
        password_changed_at: "2026-11-21T10:00:00.000Z",
        locked_at: null,
        lock_reason: null,
        version: 2,
        verified_episode_count: 1,
      },
      links: [] as WorkerEntryLinkSummaryDto[],
    },
  },
  PROFILE_CHANGED: {
    ok: false as const,
    code: "WORKER_PROFILE_CHANGED" as const,
    current_version: 5,
  },
});
