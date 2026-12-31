import "server-only";

import { isUuid } from "../http/direct-entry-api-guard.ts";
import {
  isRecord,
  projectEntryWorkerAccountStatus,
  projectProfileWorkerAccountStatus,
  projectWorkerCheckUsernameAvailable,
  projectWorkerCorrectCccd,
  projectWorkerPasswordResetBegin,
  projectWorkerPasswordResetFinalize,
  projectWorkerPortalConfirmPayslipResult,
  projectWorkerPortalConfirmWorkdayResult,
  projectWorkerPortalEpisodeDetail,
  projectWorkerPortalEpisodeList,
  projectWorkerPortalPayslipEvidenceContext,
  projectWorkerPortalPayslipList,
  projectWorkerPortalProfile,
  projectWorkerPortalSalaryAdvanceEvidencePreviewContext,
  projectWorkerPortalSalaryAdvanceList,
  projectWorkerPortalWorkdayCheckList,
  projectWorkerProvisionBegin,
  projectWorkerProvisionFinalize,
  projectWorkerReconcileLink,
  projectWorkerSetLocked,
  projectWorkerSetUsername,
  type ReconcileWorkerAction,
  type WorkerCheckUsernameAvailableResult,
  type WorkerCorrectCccdResult,
  type WorkerEntryAccountStatusDto,
  type WorkerErrorDetails,
  type WorkerPasswordResetBeginResult,
  type WorkerPasswordResetFinalizeResult,
  type WorkerPortalConfirmPayslipResult,
  type WorkerPortalConfirmWorkdayResult,
  type WorkerPortalEpisodeDetail,
  type WorkerPortalEpisodeList,
  type WorkerPortalErrorCode,
  type WorkerPortalPayslipAction,
  type WorkerPortalPayslipEvidenceContext,
  type WorkerPortalPayslipList,
  type WorkerPortalProfile,
  type WorkerPortalSalaryAdvanceEvidencePreviewContext,
  type WorkerPortalSalaryAdvanceList,
  type WorkerPortalWorkdayCheckList,
  type WorkerProfileAccountStatusDto,
  type WorkerProvisionBeginData,
  type WorkerProvisionFinalizeData,
  type WorkerReconcileLinkResult,
  type WorkerSetLockedResult,
  type WorkerSetUsernameResult,
} from "./contract.ts";

export type WorkerPortalRpc = (
  name: string,
  args: Record<string, unknown>,
) => Promise<{
  data: unknown;
  error: { code?: string; message?: string; details?: string | null } | null;
}>;

/** Internal metadata for reconciling an INDETERMINATE reset; never forwarded to HTTP clients. */
export type PendingWorkerPasswordReset = {
  intent_id: string;
  intent_token: string;
  idempotency_key: string;
  auth_subject: string;
};

export type WorkerPortalRepoOutcome<T> =
  | { ok: true; data: T }
  | {
      ok: false;
      code: WorkerPortalErrorCode;
      details?: WorkerErrorDetails;
      pending_reset?: PendingWorkerPasswordReset;
    };

export type WorkerPortalRepository = {
  getEntryWorkerAccountStatus(input: {
    auth_subject: string;
    actor_app_user_id: string;
    entry_id: string;
  }): Promise<WorkerPortalRepoOutcome<WorkerEntryAccountStatusDto>>;
  getProfileWorkerAccountStatus(input: {
    auth_subject: string;
    actor_app_user_id: string;
    worker_id: string;
  }): Promise<WorkerPortalRepoOutcome<WorkerProfileAccountStatusDto>>;
  provisionBegin(input: {
    auth_subject: string;
    actor_app_user_id: string;
    entry_id: string;
    expected_entry_version: number;
    reason: string | null;
    idempotency_key: string;
  }): Promise<WorkerPortalRepoOutcome<WorkerProvisionBeginData>>;
  provisionFinalize(input: {
    auth_subject: string;
    actor_app_user_id: string;
    entry_id: string;
    intent_id: string;
    intent_token: string;
    created_auth_subject: string;
    idempotency_key: string;
  }): Promise<WorkerPortalRepoOutcome<WorkerProvisionFinalizeData>>;
  provisionProfileBegin(input: {
    auth_subject: string;
    actor_app_user_id: string;
    worker_id: string;
    expected_profile_version: number;
    reason: string | null;
    idempotency_key: string;
  }): Promise<WorkerPortalRepoOutcome<WorkerProvisionBeginData>>;
  provisionProfileFinalize(input: {
    auth_subject: string;
    actor_app_user_id: string;
    worker_id: string;
    intent_id: string;
    intent_token: string;
    created_auth_subject: string;
    idempotency_key: string;
  }): Promise<WorkerPortalRepoOutcome<WorkerProvisionFinalizeData>>;
  reconcileEntryLink(input: {
    auth_subject: string;
    actor_app_user_id: string;
    entry_id: string;
    action: ReconcileWorkerAction;
    expected_entry_version: number;
    cccd_confirmed: boolean;
    worker_account_id: string | null;
    reason: string | null;
    idempotency_key: string;
  }): Promise<WorkerPortalRepoOutcome<WorkerReconcileLinkResult>>;
  setLockedAdmin(input: {
    auth_subject: string;
    actor_app_user_id: string;
    worker_account_id: string;
    locked: boolean;
    reason: string | null;
    idempotency_key: string;
  }): Promise<WorkerPortalRepoOutcome<WorkerSetLockedResult>>;
  beginPasswordResetAdmin(input: {
    auth_subject: string;
    actor_app_user_id: string;
    worker_account_id: string;
    reason: string | null;
    idempotency_key: string;
  }): Promise<WorkerPortalRepoOutcome<WorkerPasswordResetBeginResult>>;
  finalizePasswordResetAdmin(input: {
    auth_subject: string;
    actor_app_user_id: string;
    worker_account_id: string;
    intent_id: string;
    intent_token: string;
    outcome: "APPLIED" | "FAILED" | "INDETERMINATE";
    failure_code: string | null;
    idempotency_key: string;
  }): Promise<WorkerPortalRepoOutcome<WorkerPasswordResetFinalizeResult>>;
  correctCccdAdmin(input: {
    auth_subject: string;
    actor_app_user_id: string;
    worker_account_id: string;
    new_cccd: string;
    reason: string | null;
    idempotency_key: string;
  }): Promise<WorkerPortalRepoOutcome<WorkerCorrectCccdResult>>;
  checkUsernameAvailableAdmin?(input: {
    actor_app_user_id: string;
    username: string;
    exclude_worker_id?: string | null;
    exclude_worker_account_id?: string | null;
  }): Promise<WorkerPortalRepoOutcome<WorkerCheckUsernameAvailableResult>>;
  setUsernameAdmin?(input: {
    actor_app_user_id: string;
    worker_account_id: string;
    username: string | null;
  }): Promise<WorkerPortalRepoOutcome<WorkerSetUsernameResult>>;
  getPortalProfile(input: {
    auth_subject: string;
    app_user_id: string;
  }): Promise<WorkerPortalRepoOutcome<WorkerPortalProfile>>;
  listPortalEpisodes(input: {
    auth_subject: string;
    app_user_id: string;
    page: number;
    page_size: number;
  }): Promise<WorkerPortalRepoOutcome<WorkerPortalEpisodeList>>;
  getPortalEpisodeDetail(input: {
    auth_subject: string;
    app_user_id: string;
    entry_id: string;
  }): Promise<WorkerPortalRepoOutcome<WorkerPortalEpisodeDetail>>;
  listPortalSalaryAdvances(input: {
    auth_subject: string;
    app_user_id: string;
    month: string | null;
    page: number;
    page_size: number;
  }): Promise<WorkerPortalRepoOutcome<WorkerPortalSalaryAdvanceList>>;
  getPortalSalaryAdvanceEvidencePreviewContext(input: {
    auth_subject: string;
    app_user_id: string;
    request_id: string;
    evidence_version: number;
  }): Promise<WorkerPortalRepoOutcome<WorkerPortalSalaryAdvanceEvidencePreviewContext>>;
  listPortalWorkdayChecks(input: {
    auth_subject: string;
    period_id: string | null;
  }): Promise<WorkerPortalRepoOutcome<WorkerPortalWorkdayCheckList>>;
  confirmPortalWorkday(input: {
    auth_subject: string;
    row_id: string;
    worker_note: string | null;
  }): Promise<WorkerPortalRepoOutcome<WorkerPortalConfirmWorkdayResult>>;
  listPortalPayslips?(input: {
    auth_subject: string;
    period_id: string | null;
  }): Promise<WorkerPortalRepoOutcome<WorkerPortalPayslipList>>;
  getPortalPayslipEvidenceContext?(input: {
    auth_subject: string;
    payslip_row_id: string;
    evidence_id: string;
  }): Promise<WorkerPortalRepoOutcome<WorkerPortalPayslipEvidenceContext>>;
  confirmPortalPayslip?(input: {
    auth_subject: string;
    payslip_row_id: string;
    action: WorkerPortalPayslipAction;
    worker_note: string | null;
    reason_text: string | null;
    idempotency_key: string | null;
  }): Promise<WorkerPortalRepoOutcome<WorkerPortalConfirmPayslipResult>>;
};

function createServiceRoleRpc(): WorkerPortalRpc {
  const client = import("../supabase/server").then(({ createServiceSupabaseClient }) =>
    createServiceSupabaseClient(),
  );
  return async (name, args) => (await client).rpc(name, args);
}

function parseWorkerErrorDetails(
  details: string | null | undefined,
  code: WorkerPortalErrorCode,
  fallbackReason?: string,
): WorkerErrorDetails | undefined {
  if (typeof details === "string" && details.trim() !== "") {
    try {
      const parsed: unknown = JSON.parse(details);
      if (isRecord(parsed)) {
        if (
          code === "WORKER_PROFILE_CHANGED" &&
          typeof parsed.current_version === "number" &&
          Number.isSafeInteger(parsed.current_version) &&
          parsed.current_version >= 1
        ) {
          return { current_version: parsed.current_version };
        }
        if (
          code === "WORKER_RECONCILIATION_REQUIRED" &&
          Array.isArray(parsed.reasons) &&
          parsed.reasons.every((r) => typeof r === "string")
        ) {
          return { reasons: [...parsed.reasons] };
        }
      }
    } catch {
      // Fall through to optional fallback reason
    }
  }
  if (code === "WORKER_RECONCILIATION_REQUIRED" && fallbackReason) {
    return { reasons: [fallbackReason] };
  }
  return undefined;
}

function parsePendingWorkerPasswordReset(
  details: string | null | undefined,
): PendingWorkerPasswordReset | undefined {
  if (typeof details !== "string" || details.trim() === "") return undefined;
  try {
    const parsed: unknown = JSON.parse(details);
    if (
      isRecord(parsed) &&
      isUuid(parsed.intent_id) &&
      isUuid(parsed.intent_token) &&
      typeof parsed.idempotency_key === "string" &&
      parsed.idempotency_key.trim() !== "" &&
      isUuid(parsed.auth_subject)
    ) {
      return {
        intent_id: parsed.intent_id,
        intent_token: parsed.intent_token,
        idempotency_key: parsed.idempotency_key,
        auth_subject: parsed.auth_subject,
      };
    }
  } catch {
    // Ignore malformed details
  }
  return undefined;
}

export function classifyWorkerPortalRpcError(
  error: { code?: string; message?: string; details?: string | null },
  options: { portalContext?: boolean } = {},
): {
  code: WorkerPortalErrorCode;
  details?: WorkerErrorDetails;
  pending_reset?: PendingWorkerPasswordReset;
} {
  const msg = typeof error.message === "string" ? error.message : "";
  if (error.code === "42501") {
    if (options.portalContext || msg.includes("WORKER_PORTAL_FORBIDDEN")) {
      return { code: "WORKER_FORBIDDEN" };
    }
    return { code: "DIRECT_ENTRY_FORBIDDEN" };
  }
  if (error.code === "P0002") {
    if (msg.includes("WORKER_EPISODE_NOT_FOUND")) {
      return { code: "WORKER_EPISODE_NOT_FOUND" };
    }
    if (msg.includes("WORKER_ACCOUNT_NOT_FOUND")) {
      return { code: "WORKER_ACCOUNT_NOT_FOUND" };
    }
    return { code: "NOT_FOUND" };
  }
  if (error.code === "PT409" || error.code === "40001") {
    if (msg.includes("WORKER_PROFILE_CHANGED")) {
      const code = "WORKER_PROFILE_CHANGED";
      return {
        code,
        details: parseWorkerErrorDetails(error.details, code),
      };
    }
    if (msg.includes("WORKER_IDENTITY_REVIEW_REQUIRED")) {
      return { code: "WORKER_IDENTITY_REVIEW_REQUIRED" };
    }
    if (msg.includes("WORKER_RECONCILIATION_REQUIRED")) {
      const code = "WORKER_RECONCILIATION_REQUIRED";
      return {
        code,
        details: parseWorkerErrorDetails(error.details, code),
      };
    }
    if (msg.includes("WORKER_ENTRY_NOT_SUBMITTED")) {
      return {
        code: "WORKER_RECONCILIATION_REQUIRED",
        details: { reasons: ["ENTRY_NOT_SUBMITTED"] },
      };
    }
    if (msg.includes("WORKER_ENTRY_DELETED")) {
      return {
        code: "WORKER_RECONCILIATION_REQUIRED",
        details: { reasons: ["ENTRY_DELETED"] },
      };
    }
    if (msg.includes("WORKER_ENTRY_VOIDED")) {
      return {
        code: "WORKER_RECONCILIATION_REQUIRED",
        details: { reasons: ["ENTRY_VOIDED"] },
      };
    }
    if (msg.includes("WORKER_ACCOUNT_LOCKED")) {
      return { code: "WORKER_ACCOUNT_LOCKED" };
    }
    if (msg.includes("WORKER_ACCOUNT_ALREADY_PROVISIONED")) {
      return { code: "WORKER_ACCOUNT_ALREADY_PROVISIONED" };
    }
    if (msg.includes("WORKER_USERNAME_TAKEN")) {
      return { code: "WORKER_USERNAME_TAKEN" };
    }
    if (msg.includes("WORKER_PASSWORD_RESET_INDETERMINATE")) {
      const pending_reset = parsePendingWorkerPasswordReset(error.details);
      return {
        code: "WORKER_PROVISION_INDETERMINATE",
        ...(pending_reset ? { pending_reset } : {}),
      };
    }
    if (
      msg.includes("WORKER_PROVISION_INTENT_BLOCKED") ||
      msg.includes("WORKER_PROVISION_INTENT_NOT_CLAIMABLE") ||
      msg.includes("WORKER_PASSWORD_RESET_IN_FLIGHT")
    ) {
      return { code: "WORKER_PROVISION_INDETERMINATE" };
    }
    if (
      msg.includes("WORKER_CCCD_MISMATCH") ||
      msg.includes("WORKER_CCCD_CONFLICT") ||
      msg.includes("WORKER_LOGIN_CONFLICT") ||
      msg.includes("WORKER_AUTH_EMAIL_CONFLICT") ||
      msg.includes("WORKER_AUTH_SUBJECT_ALREADY_LINKED") ||
      msg.includes("WORKER_PROVISION_PROVENANCE_MISMATCH") ||
      msg.includes("WORKER_PASSWORD_RESET_NOT_CLAIMABLE") ||
      msg.includes("WORKER_ACCOUNT_NOT_PROVISIONED") ||
      msg.includes("WORKER_ACCOUNT_NOT_ACTIVE")
    ) {
      return { code: "WORKER_AUTH_CONFLICT" };
    }
    return { code: "WORKER_AUTH_CONFLICT" };
  }
  if (error.code === "23505") {
    return { code: "WORKER_AUTH_CONFLICT" };
  }
  if (error.code === "22023" || error.code === "23514") {
    if (msg.includes("WORKDAY_PAYSLIP_ROW_NOT_FOUND")) {
      return { code: "WORKDAY_PAYSLIP_ROW_NOT_FOUND" };
    }
    if (msg.includes("WORKDAY_PAYSLIP_ROW_DISPUTED")) {
      return { code: "WORKDAY_PAYSLIP_ROW_DISPUTED" };
    }
    if (msg.includes("WORKDAY_ROW_NOT_FOUND")) {
      return { code: "WORKDAY_ROW_NOT_FOUND" };
    }
    if (msg.includes("WORKDAY_ROW_DISPUTED")) {
      return { code: "WORKDAY_ROW_DISPUTED" };
    }
    if (msg.includes("WORKDAY_CHECK_FINALIZED")) {
      return { code: "WORKDAY_CHECK_FINALIZED" };
    }
    if (msg.includes("WORKER_CCCD_CONFIRMATION_REQUIRED")) {
      return { code: "WORKER_CCCD_CONFIRMATION_REQUIRED" };
    }
    if (msg.includes("WORKER_CCCD_INVALID")) {
      return { code: "WORKER_CCCD_INVALID" };
    }
    if (msg.includes("WORKER_USERNAME_INVALID")) {
      return { code: "WORKER_USERNAME_INVALID" };
    }
    if (msg.includes("idempotency key reused with different input")) {
      return { code: "WORKER_AUTH_CONFLICT" };
    }
    return { code: "WORKER_INVALID" };
  }
  return { code: "WORKER_UNAVAILABLE" };
}

export function createWorkerPortalRepository(
  rpc?: WorkerPortalRpc,
): WorkerPortalRepository {
  let resolvedRpc = rpc;
  const callRpc: WorkerPortalRpc = async (name, args) => {
    resolvedRpc ??= createServiceRoleRpc();
    return resolvedRpc(name, args);
  };

  async function call<T>(
    rpcName: string,
    args: Record<string, unknown>,
    project: (data: unknown) => T | null,
    options: { portalContext?: boolean } = {},
  ): Promise<WorkerPortalRepoOutcome<T>> {
    try {
      const { data, error } = await callRpc(rpcName, args);
      if (error) {
        const classified = classifyWorkerPortalRpcError(error, options);
        return {
          ok: false,
          code: classified.code,
          ...(classified.details ? { details: classified.details } : {}),
          ...(classified.pending_reset ? { pending_reset: classified.pending_reset } : {}),
        };
      }
      const projected = project(data);
      if (projected === null) {
        return { ok: false, code: "WORKER_UNAVAILABLE" };
      }
      return { ok: true, data: projected };
    } catch {
      console.error(`[worker-portal] RPC ${rpcName} failed`);
      return { ok: false, code: "WORKER_UNAVAILABLE" };
    }
  }

  return {
    getEntryWorkerAccountStatus(input) {
      return call(
        "worker_account_get_entry_status",
        {
          p_auth_subject: input.auth_subject,
          p_actor_app_user_id: input.actor_app_user_id,
          p_entry_id: input.entry_id,
        },
        projectEntryWorkerAccountStatus,
      );
    },
    getProfileWorkerAccountStatus(input) {
      return call(
        "worker_account_get_profile_status",
        {
          p_auth_subject: input.auth_subject,
          p_actor_app_user_id: input.actor_app_user_id,
          p_worker_id: input.worker_id,
        },
        projectProfileWorkerAccountStatus,
      );
    },
    provisionBegin(input) {
      return call(
        "worker_account_provision_begin",
        {
          p_auth_subject: input.auth_subject,
          p_actor_app_user_id: input.actor_app_user_id,
          p_entry_id: input.entry_id,
          p_expected_entry_version: input.expected_entry_version,
          p_reason: input.reason,
          p_idempotency_key: input.idempotency_key,
        },
        projectWorkerProvisionBegin,
      );
    },
    provisionFinalize(input) {
      return call(
        "worker_account_provision_finalize",
        {
          p_auth_subject: input.auth_subject,
          p_actor_app_user_id: input.actor_app_user_id,
          p_entry_id: input.entry_id,
          p_intent_id: input.intent_id,
          p_intent_token: input.intent_token,
          p_created_auth_subject: input.created_auth_subject,
          p_idempotency_key: input.idempotency_key,
        },
        projectWorkerProvisionFinalize,
      );
    },
    provisionProfileBegin(input) {
      return call(
        "worker_account_provision_profile_begin",
        {
          p_auth_subject: input.auth_subject,
          p_actor_app_user_id: input.actor_app_user_id,
          p_worker_id: input.worker_id,
          p_expected_profile_version: input.expected_profile_version,
          p_reason: input.reason,
          p_idempotency_key: input.idempotency_key,
        },
        projectWorkerProvisionBegin,
      );
    },
    provisionProfileFinalize(input) {
      return call(
        "worker_account_provision_profile_finalize",
        {
          p_auth_subject: input.auth_subject,
          p_actor_app_user_id: input.actor_app_user_id,
          p_worker_id: input.worker_id,
          p_intent_id: input.intent_id,
          p_intent_token: input.intent_token,
          p_created_auth_subject: input.created_auth_subject,
          p_idempotency_key: input.idempotency_key,
        },
        projectWorkerProvisionFinalize,
      );
    },
    reconcileEntryLink(input) {
      return call(
        "worker_account_reconcile_entry_link",
        {
          p_auth_subject: input.auth_subject,
          p_actor_app_user_id: input.actor_app_user_id,
          p_entry_id: input.entry_id,
          p_action: input.action,
          p_expected_entry_version: input.expected_entry_version,
          p_cccd_confirmed: input.cccd_confirmed,
          p_worker_account_id: input.worker_account_id,
          p_reason: input.reason,
          p_idempotency_key: input.idempotency_key,
        },
        projectWorkerReconcileLink,
      );
    },
    setLockedAdmin(input) {
      return call(
        "worker_account_set_locked_admin",
        {
          p_auth_subject: input.auth_subject,
          p_actor_app_user_id: input.actor_app_user_id,
          p_worker_account_id: input.worker_account_id,
          p_locked: input.locked,
          p_reason: input.reason,
          p_idempotency_key: input.idempotency_key,
        },
        projectWorkerSetLocked,
      );
    },
    beginPasswordResetAdmin(input) {
      return call(
        "worker_account_password_reset_begin",
        {
          p_auth_subject: input.auth_subject,
          p_actor_app_user_id: input.actor_app_user_id,
          p_worker_account_id: input.worker_account_id,
          p_reason: input.reason,
          p_idempotency_key: input.idempotency_key,
        },
        projectWorkerPasswordResetBegin,
      );
    },
    finalizePasswordResetAdmin(input) {
      return call(
        "worker_account_password_reset_finalize",
        {
          p_auth_subject: input.auth_subject,
          p_actor_app_user_id: input.actor_app_user_id,
          p_worker_account_id: input.worker_account_id,
          p_intent_id: input.intent_id,
          p_intent_token: input.intent_token,
          p_outcome: input.outcome,
          p_failure_code: input.failure_code,
          p_idempotency_key: input.idempotency_key,
        },
        projectWorkerPasswordResetFinalize,
      );
    },
    correctCccdAdmin(input) {
      return call(
        "worker_account_correct_cccd_admin",
        {
          p_auth_subject: input.auth_subject,
          p_actor_app_user_id: input.actor_app_user_id,
          p_worker_account_id: input.worker_account_id,
          p_new_cccd: input.new_cccd,
          p_reason: input.reason,
          p_idempotency_key: input.idempotency_key,
        },
        projectWorkerCorrectCccd,
      );
    },
    checkUsernameAvailableAdmin(input) {
      return call(
        "worker_account_check_username_available_admin",
        {
          p_actor_app_user_id: input.actor_app_user_id,
          p_username: input.username,
          p_exclude_worker_id: input.exclude_worker_id ?? null,
          p_exclude_worker_account_id: input.exclude_worker_account_id ?? null,
        },
        projectWorkerCheckUsernameAvailable,
      );
    },
    setUsernameAdmin(input) {
      return call(
        "worker_account_set_username_admin",
        {
          p_actor_app_user_id: input.actor_app_user_id,
          p_worker_account_id: input.worker_account_id,
          p_username: input.username,
        },
        projectWorkerSetUsername,
      );
    },
    getPortalProfile(input) {
      return call(
        "worker_portal_get_profile",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
        },
        projectWorkerPortalProfile,
        { portalContext: true },
      );
    },
    listPortalEpisodes(input) {
      return call(
        "worker_portal_list_episodes",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_page: input.page,
          p_page_size: input.page_size,
        },
        projectWorkerPortalEpisodeList,
        { portalContext: true },
      );
    },
    getPortalEpisodeDetail(input) {
      return call(
        "worker_portal_get_episode_detail",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_entry_id: input.entry_id,
        },
        projectWorkerPortalEpisodeDetail,
        { portalContext: true },
      );
    },
    listPortalSalaryAdvances(input) {
      return call(
        "worker_portal_list_salary_advances",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_month: input.month,
          p_page: input.page,
          p_page_size: input.page_size,
        },
        projectWorkerPortalSalaryAdvanceList,
        { portalContext: true },
      );
    },
    getPortalSalaryAdvanceEvidencePreviewContext(input) {
      return call(
        "worker_portal_get_salary_advance_evidence_preview_context",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_request_id: input.request_id,
          p_evidence_version: input.evidence_version,
        },
        projectWorkerPortalSalaryAdvanceEvidencePreviewContext,
        { portalContext: true },
      );
    },
    listPortalWorkdayChecks(input) {
      return call(
        "worker_portal_list_workday_checks_v1",
        {
          p_auth_subject: input.auth_subject,
          p_period_id: input.period_id,
        },
        projectWorkerPortalWorkdayCheckList,
        { portalContext: true },
      );
    },
    confirmPortalWorkday(input) {
      return call(
        "worker_portal_confirm_workday_v1",
        {
          p_auth_subject: input.auth_subject,
          p_row_id: input.row_id,
          p_worker_note: input.worker_note,
        },
        projectWorkerPortalConfirmWorkdayResult,
        { portalContext: true },
      );
    },
    listPortalPayslips(input) {
      return call(
        "worker_portal_list_payslips_v1",
        {
          p_auth_subject: input.auth_subject,
          p_period_id: input.period_id,
        },
        projectWorkerPortalPayslipList,
        { portalContext: true },
      );
    },
    getPortalPayslipEvidenceContext(input) {
      return call(
        "worker_portal_get_payslip_evidence_context_v1",
        {
          p_auth_subject: input.auth_subject,
          p_payslip_row_id: input.payslip_row_id,
          p_evidence_id: input.evidence_id,
        },
        projectWorkerPortalPayslipEvidenceContext,
        { portalContext: true },
      );
    },
    confirmPortalPayslip(input) {
      return call(
        "worker_portal_confirm_payslip_v1",
        {
          p_auth_subject: input.auth_subject,
          p_payslip_row_id: input.payslip_row_id,
          p_action: input.action,
          p_worker_note: input.worker_note,
          p_reason_text: input.reason_text,
          p_idempotency_key: input.idempotency_key,
        },
        projectWorkerPortalConfirmPayslipResult,
        { portalContext: true },
      );
    },
  };
}
