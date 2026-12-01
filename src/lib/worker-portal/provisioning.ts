import "server-only";

import type { AccountOperationAuth } from "../admin/account-operation-auth.ts";
import type { WorkerAccountState } from "../auth/direct-entry-v2.ts";
import {
  WORKER_INITIAL_PASSWORD,
  type WorkerErrorDetails,
  type WorkerPortalErrorCode,
} from "./contract.ts";
import type { WorkerPortalRepository } from "./repository.ts";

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
};

export type ProvisionWorkerSuccess = {
  ok: true;
  provision: {
    mode: "PROVISION_AUTH" | "ALREADY_ACTIVE";
    worker_account_id: string;
    app_user_id: string;
    entry_id: string;
    link_id: string;
    cccd_masked: string;
    cccd_last4: string;
    display_name: string;
    account_state: WorkerAccountState;
    must_change_password: boolean;
    activated_at: string | null;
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

/**
 * Orchestrates Worker Portal account provisioning + verified entry linking.
 * - If the worker account already exists in `ACTIVE` state for the normalized CCCD,
 *   `provisionBegin` links this episode immediately (`mode === "ALREADY_ACTIVE"`) and
 *   returns without calling Supabase Auth Admin.
 * - Otherwise creates the opaque `nld_<32hex>` Auth user with `WORKER_INITIAL_PASSWORD`
 *   (with safe resume when Auth succeeded before an interrupted finalize) and finalizes
 *   in PostgreSQL. Never logs or returns `internal_login_code`, raw CCCD, or passwords.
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
  const began = await deps.repository.provisionBegin(input);
  if (!began.ok) {
    return {
      ok: false,
      code: began.code,
      ...(began.details ? { details: began.details } : {}),
    };
  }
  const beginData = began.data;

  if (beginData.mode === "ALREADY_ACTIVE") {
    if (!beginData.app_user_id || !beginData.link_id) {
      return { ok: false, code: "WORKER_UNAVAILABLE" };
    }
    return {
      ok: true,
      provision: {
        mode: "ALREADY_ACTIVE",
        worker_account_id: beginData.worker_account_id,
        app_user_id: beginData.app_user_id,
        entry_id: input.entry_id,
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

  if (!beginData.intent_id || !beginData.intent_token) {
    return { ok: false, code: "WORKER_UNAVAILABLE" };
  }

  let createdAuthSubject: string | null = null;
  if (beginData.resumed) {
    const existing = await deps.auth.findAuthUserByLoginId({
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
    const created = await deps.auth.createAuthAccount({
      login_id: beginData.internal_login_code,
      password: WORKER_INITIAL_PASSWORD,
      intent_token: beginData.intent_token,
    });

    if (created.kind === "created") {
      const provenance = await deps.auth.readAuthUserProvenance({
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
      const reconciled = await deps.auth.findAuthUserByLoginId({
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

  const finalized = await deps.repository.provisionFinalize({
    auth_subject: input.auth_subject,
    actor_app_user_id: input.actor_app_user_id,
    entry_id: input.entry_id,
    intent_id: beginData.intent_id,
    intent_token: beginData.intent_token,
    created_auth_subject: createdAuthSubject,
    idempotency_key: input.idempotency_key,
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
      app_user_id: finalized.data.app_user_id,
      entry_id: finalized.data.entry_id,
      link_id: finalized.data.link_id,
      cccd_masked: finalized.data.cccd_masked,
      cccd_last4: finalized.data.cccd_last4,
      display_name: finalized.data.display_name,
      account_state: finalized.data.account_state,
      must_change_password: finalized.data.must_change_password,
      activated_at: finalized.data.activated_at,
      resumed: beginData.resumed,
    },
  };
}
