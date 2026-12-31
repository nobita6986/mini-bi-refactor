import "server-only";

import type { AccountOperationAuth } from "../admin/account-operation-auth.ts";
import type { WorkerAccountState } from "../auth/direct-entry-v2.ts";
import { generateInitialAccountPassword } from "../auth/initial-password.ts";
import type { WorkerIdentityStatus } from "../direct-entry/worker-identity-contract.ts";
import {
  type WorkerErrorDetails,
  type WorkerPortalErrorCode,
  type WorkerProvisionBeginData,
  type WorkerProvisionFinalizeData,
} from "./contract.ts";
import type { WorkerPortalRepoOutcome, WorkerPortalRepository } from "./repository.ts";

export const DEFAULT_WORKER_INITIAL_PASSWORD = "hrp12345";

export { generateInitialAccountPassword };

export type WorkerProvisionAuth = Pick<
  AccountOperationAuth,
  | "createAuthAccount"
  | "findAuthUserByLoginId"
  | "readAuthUserProvenance"
  | "resetAuthPassword"
  | "readWorkerPasswordResetToken"
  | "invalidateAuthSessions"
>;

export type WorkerProvisioningDeps = {
  repository: WorkerPortalRepository;
  auth: Pick<
    AccountOperationAuth,
    "createAuthAccount" | "findAuthUserByLoginId" | "readAuthUserProvenance"
  >;
  generateInitialPassword?: () => string;
};

export type ProvisionWorkerSuccess = {
  ok: true;
  provision: {
    mode: "PROVISION_AUTH" | "ALREADY_ACTIVE";
    worker_account_id: string;
    worker_id?: string | null;
    worker_code?: string | null;
    login_username?: string | null;
    initial_password?: string;
    profile_version?: number | null;
    identity_status?: WorkerIdentityStatus | null;
    app_user_id: string;
    entry_id: string | null;
    link_id: string | null;
    cccd_masked: string;
    cccd_last4: string;
    display_name: string;
    account_state: WorkerAccountState;
    must_change_password: boolean;
    activated_at: string | null;
    auto_links_created_count?: number;
    resumed: boolean;
  };
};

export type ProvisionWorkerOutcome =
  | ProvisionWorkerSuccess
  | {
      ok: false;
      code: WorkerPortalErrorCode;
      details?: WorkerErrorDetails;
    };

async function resolveOrCreateProvisionAuthSubject(
  beginData: WorkerProvisionBeginData,
  auth: WorkerProvisioningDeps["auth"],
  generateInitialPassword: () => string = () => DEFAULT_WORKER_INITIAL_PASSWORD,
): Promise<
  | { ok: true; authSubject: string; initialPassword: string }
  | { ok: false; code: WorkerPortalErrorCode }
> {
  if (!beginData.intent_id || !beginData.intent_token) {
    return { ok: false, code: "WORKER_UNAVAILABLE" };
  }

  let createdAuthSubject: string | null = null;
  let usedInitialPassword = DEFAULT_WORKER_INITIAL_PASSWORD;
  if (beginData.resumed) {
    const existing = await auth.findAuthUserByLoginId({
      login_id: beginData.internal_login_code,
      intent_token: beginData.intent_token,
    });
    if (existing.kind === "match") {
      createdAuthSubject = existing.auth_subject;
    } else if (existing.kind === "mismatch") {
      return { ok: false, code: "WORKER_AUTH_CONFLICT" };
    } else if (existing.kind === "unknown") {
      return { ok: false, code: "WORKER_PROVISION_INDETERMINATE" };
    }
  }

  if (createdAuthSubject === null) {
    const initialPassword = generateInitialPassword();
    usedInitialPassword = initialPassword;
    const created = await auth.createAuthAccount({
      login_id: beginData.internal_login_code,
      password: initialPassword,
      intent_token: beginData.intent_token,
    });

    if (created.kind === "created") {
      const provenance = await auth.readAuthUserProvenance({
        auth_subject: created.auth_subject,
        intent_token: beginData.intent_token,
      });
      if (provenance.kind === "match") {
        createdAuthSubject = created.auth_subject;
      } else if (provenance.kind === "mismatch") {
        return { ok: false, code: "WORKER_AUTH_CONFLICT" };
      } else {
        return { ok: false, code: "WORKER_PROVISION_INDETERMINATE" };
      }
    } else {
      const reconciled = await auth.findAuthUserByLoginId({
        login_id: beginData.internal_login_code,
        intent_token: beginData.intent_token,
      });
      if (reconciled.kind === "match") {
        createdAuthSubject = reconciled.auth_subject;
      } else if (reconciled.kind === "mismatch") {
        return { ok: false, code: "WORKER_AUTH_CONFLICT" };
      } else if (created.kind === "failure") {
        return { ok: false, code: "WORKER_AUTH_CONFLICT" };
      } else {
        return { ok: false, code: "WORKER_PROVISION_INDETERMINATE" };
      }
    }
  }

  return { ok: true, authSubject: createdAuthSubject, initialPassword: usedInitialPassword };
}

function buildAlreadyActiveFields(
  beginData: WorkerProvisionBeginData,
): Pick<
  ProvisionWorkerSuccess["provision"],
  | "worker_id"
  | "worker_code"
  | "login_username"
  | "profile_version"
  | "identity_status"
  | "auto_links_created_count"
> {
  return {
    ...(beginData.worker_id !== undefined ? { worker_id: beginData.worker_id } : {}),
    ...(beginData.worker_code !== undefined ? { worker_code: beginData.worker_code } : {}),
    ...(beginData.login_username !== undefined
      ? { login_username: beginData.login_username }
      : {}),
    ...(beginData.profile_version !== undefined
      ? { profile_version: beginData.profile_version }
      : {}),
    ...(beginData.identity_status !== undefined
      ? { identity_status: beginData.identity_status }
      : {}),
    ...(beginData.auto_links_created_count !== undefined
      ? { auto_links_created_count: beginData.auto_links_created_count }
      : {}),
  };
}

function buildFinalizedFields(
  finalized: WorkerProvisionFinalizeData,
): Pick<
  ProvisionWorkerSuccess["provision"],
  | "worker_id"
  | "worker_code"
  | "login_username"
  | "profile_version"
  | "identity_status"
  | "auto_links_created_count"
> {
  return {
    ...(finalized.worker_id !== undefined ? { worker_id: finalized.worker_id } : {}),
    ...(finalized.worker_code !== undefined ? { worker_code: finalized.worker_code } : {}),
    ...(finalized.login_username !== undefined
      ? { login_username: finalized.login_username }
      : {}),
    ...(finalized.profile_version !== undefined
      ? { profile_version: finalized.profile_version }
      : {}),
    ...(finalized.identity_status !== undefined
      ? { identity_status: finalized.identity_status }
      : {}),
    ...(finalized.auto_links_created_count !== undefined
      ? { auto_links_created_count: finalized.auto_links_created_count }
      : {}),
  };
}

async function runProvisionSaga(
  params: {
    begin(): Promise<WorkerPortalRepoOutcome<WorkerProvisionBeginData>>;
    finalize(args: {
      intent_id: string;
      intent_token: string;
      created_auth_subject: string;
    }): Promise<WorkerPortalRepoOutcome<WorkerProvisionFinalizeData>>;
    entryId: string | null;
    requireEntryLink: boolean;
  },
  auth: WorkerProvisioningDeps["auth"],
  generateInitialPassword?: () => string,
): Promise<ProvisionWorkerOutcome> {
  const began = await params.begin();
  if (!began.ok) {
    return {
      ok: false,
      code: began.code,
      ...(began.details ? { details: began.details } : {}),
    };
  }
  const beginData = began.data;

  if (beginData.mode === "ALREADY_ACTIVE") {
    if (!beginData.app_user_id || (params.requireEntryLink && !beginData.link_id)) {
      return { ok: false, code: "WORKER_UNAVAILABLE" };
    }
    return {
      ok: true,
      provision: {
        mode: "ALREADY_ACTIVE",
        worker_account_id: beginData.worker_account_id,
        ...buildAlreadyActiveFields(beginData),
        app_user_id: beginData.app_user_id,
        entry_id: params.entryId,
        link_id: beginData.link_id,
        cccd_masked: beginData.cccd_masked,
        cccd_last4: beginData.cccd_last4,
        display_name: beginData.display_name,
        account_state: beginData.account_state,
        must_change_password: false,
        activated_at: null,
        resumed: beginData.resumed,
      },
    };
  }

  const authResult = await resolveOrCreateProvisionAuthSubject(
    beginData,
    auth,
    generateInitialPassword,
  );
  if (!authResult.ok) {
    return { ok: false, code: authResult.code };
  }

  const finalized = await params.finalize({
    intent_id: beginData.intent_id!,
    intent_token: beginData.intent_token!,
    created_auth_subject: authResult.authSubject,
  });

  if (!finalized.ok) {
    return {
      ok: false,
      code: finalized.code,
      ...(finalized.details ? { details: finalized.details } : {}),
    };
  }

  return {
    ok: true,
    provision: {
      mode: "PROVISION_AUTH",
      worker_account_id: finalized.data.worker_account_id,
      ...buildFinalizedFields(finalized.data),
      initial_password: authResult.initialPassword,
      app_user_id: finalized.data.app_user_id,
      entry_id: finalized.data.entry_id,
      link_id: finalized.data.link_id,
      cccd_masked: finalized.data.cccd_masked,
      cccd_last4: finalized.data.cccd_last4,
      display_name: finalized.data.display_name,
      account_state: finalized.data.account_state,
      must_change_password: finalized.data.must_change_password,
      activated_at: finalized.data.activated_at,
      resumed: Boolean(beginData.resumed || finalized.data.resumed),
    },
  };
}

/**
 * Orchestrates Worker Portal account provisioning + verified entry linking.
 * - If the worker account already exists in `ACTIVE` state for the normalized CCCD,
 *   `provisionBegin` links this episode immediately (`mode === "ALREADY_ACTIVE"`) and
 *   returns without calling Supabase Auth Admin.
 * - Otherwise creates the opaque `nld_<32hex>` Auth user with a cryptographically
 *   random per-account initial password (with safe resume when Auth succeeded before
 *   an interrupted finalize) and finalizes in PostgreSQL. Never logs or returns
 *   `internal_login_code`, raw CCCD, or passwords.
 */
export async function provisionWorkerAccount(
  input: {
    auth_subject: string;
    actor_app_user_id: string;
    entry_id: string;
    expected_entry_version: number;
    reason: string | null;
    idempotency_key: string;
  },
  deps: WorkerProvisioningDeps,
): Promise<ProvisionWorkerOutcome> {
  return runProvisionSaga(
    {
      begin: () => deps.repository.provisionBegin(input),
      finalize: ({ intent_id, intent_token, created_auth_subject }) =>
        deps.repository.provisionFinalize({
          auth_subject: input.auth_subject,
          actor_app_user_id: input.actor_app_user_id,
          entry_id: input.entry_id,
          intent_id,
          intent_token,
          created_auth_subject,
          idempotency_key: input.idempotency_key,
        }),
      entryId: input.entry_id,
      requireEntryLink: true,
    },
    deps.auth,
    deps.generateInitialPassword,
  );
}

/**
 * Orchestrates Worker Portal account provisioning from canonical root profile (`worker_profiles`),
 * supporting 0-episode, OFF, or multi-episode workers and auto-linking eligible SUBMITTED episodes.
 */
export async function provisionWorkerProfileAccount(
  input: {
    auth_subject: string;
    actor_app_user_id: string;
    worker_id: string;
    expected_profile_version: number;
    reason: string | null;
    idempotency_key: string;
  },
  deps: WorkerProvisioningDeps,
): Promise<ProvisionWorkerOutcome> {
  return runProvisionSaga(
    {
      begin: () => deps.repository.provisionProfileBegin(input),
      finalize: ({ intent_id, intent_token, created_auth_subject }) =>
        deps.repository.provisionProfileFinalize({
          auth_subject: input.auth_subject,
          actor_app_user_id: input.actor_app_user_id,
          worker_id: input.worker_id,
          intent_id,
          intent_token,
          created_auth_subject,
          idempotency_key: input.idempotency_key,
        }),
      entryId: null,
      requireEntryLink: false,
    },
    deps.auth,
    deps.generateInitialPassword,
  );
}
