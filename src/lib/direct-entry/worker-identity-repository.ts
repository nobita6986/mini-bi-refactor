import "server-only";

import { createHash } from "node:crypto";

import {
  classifyWorkerIdentityRpcError,
  projectWorkerAttachProjectResult,
  projectWorkerCreateResult,
  projectWorkerIntakeUpdateResult,
  projectWorkerLookupResult,
  projectWorkerPrivilegedEditResult,
  projectWorkerProfileDetail,
  projectWorkerSearchResult,
  type WorkerAttachProjectRequest,
  type WorkerAttachProjectResult,
  type WorkerCreateProfileRequest,
  type WorkerCreateResult,
  type WorkerIdentityErrorCode,
  type WorkerIntakeUpdateResult,
  type WorkerLookupResult,
  type WorkerPrivilegedEditResult,
  type WorkerProfileDetail,
  type WorkerProfilePatchPayload,
  type WorkerSearchRequest,
  type WorkerSearchResult,
} from "./worker-identity-contract.ts";

export type WorkerIdentityRpc = (
  name: string,
  args: Record<string, unknown>,
) => Promise<{
  data: unknown;
  error: { code?: string; message?: string } | null;
}>;

type ActorRef = {
  auth_subject: string;
  app_user_id: string;
};

export type WorkerIdentityRepoOutcome<T> =
  | { ok: true; data: T }
  | {
      ok: false;
      status: number;
      code: WorkerIdentityErrorCode;
      sqlstate?: string;
      error_fingerprint?: string;
    };

export const WORKER_IDENTITY_RPC_NAMES: readonly string[] = Object.freeze([
  "worker_identity_lookup_by_cccd",
  "worker_identity_search_profiles_v2",
  "worker_identity_get_profile",
  "worker_identity_create_profile",
  "worker_identity_update_profile_intake",
  "worker_identity_privileged_edit_profile",
  "worker_identity_attach_project",
]);

export type WorkerIdentityRepository = {
  lookupByCccd(input: ActorRef & {
    national_id: string;
  }): Promise<WorkerIdentityRepoOutcome<WorkerLookupResult>>;

  searchProfiles(input: ActorRef & WorkerSearchRequest): Promise<
    WorkerIdentityRepoOutcome<WorkerSearchResult>
  >;

  getProfile(input: ActorRef & {
    worker_id: string;
    include_revisions: boolean;
  }): Promise<WorkerIdentityRepoOutcome<WorkerProfileDetail>>;

  createProfile(input: ActorRef & {
    payload: WorkerCreateProfileRequest;
    idempotency_key: string;
  }): Promise<WorkerIdentityRepoOutcome<WorkerCreateResult>>;

  updateProfileIntake(input: ActorRef & {
    worker_id: string;
    expected_version: number;
    patch: WorkerProfilePatchPayload;
    idempotency_key: string;
  }): Promise<WorkerIdentityRepoOutcome<WorkerIntakeUpdateResult>>;

  privilegedEditProfile(input: ActorRef & {
    worker_id: string;
    expected_version: number;
    patch: WorkerProfilePatchPayload;
    reason: string;
    idempotency_key: string;
  }): Promise<WorkerIdentityRepoOutcome<WorkerPrivilegedEditResult>>;

  attachProject(input: ActorRef & {
    worker_id: string;
    payload: WorkerAttachProjectRequest;
    idempotency_key: string;
  }): Promise<WorkerIdentityRepoOutcome<WorkerAttachProjectResult>>;
};

function serviceRoleRpc(): WorkerIdentityRpc {
  const client = import("../supabase/server").then(({ createServiceSupabaseClient }) =>
    createServiceSupabaseClient(),
  );
  return async (name, args) => (await client).rpc(name as never, args as never);
}

function fingerprintError(message: string | undefined): string {
  return createHash("sha256").update(message ?? "", "utf8").digest("hex");
}

export function createWorkerIdentityRepository(
  rpc?: WorkerIdentityRpc,
): WorkerIdentityRepository {
  let resolvedRpc: WorkerIdentityRpc | undefined = rpc;
  const callRpc: WorkerIdentityRpc = async (name, args) => {
    resolvedRpc ??= serviceRoleRpc();
    return resolvedRpc(name, args);
  };

  async function invoke<T>(
    rpcName: string,
    args: Record<string, unknown>,
    project: (value: unknown) => T | null,
  ): Promise<WorkerIdentityRepoOutcome<T>> {
    try {
      const { data, error } = await callRpc(rpcName, args);
      if (error) {
        const classified = classifyWorkerIdentityRpcError(error);
        return {
          ok: false,
          status: classified.status,
          code: classified.code,
          sqlstate: typeof error.code === "string" ? error.code : "UNKNOWN",
          error_fingerprint: fingerprintError(error.message),
        };
      }
      const projected = project(data);
      if (projected === null) {
        return {
          ok: false,
          status: 503,
          code: "WORKER_IDENTITY_SERVICE_UNAVAILABLE",
          sqlstate: "MALFORMED_PROJECTION",
          error_fingerprint: fingerprintError(`${rpcName}:malformed_projection`),
        };
      }
      return { ok: true, data: projected };
    } catch (caught) {
      const msg = caught instanceof Error ? caught.message : "rpc_threw";
      return {
        ok: false,
        status: 503,
        code: "WORKER_IDENTITY_SERVICE_UNAVAILABLE",
        sqlstate: "RPC_EXCEPTION",
        error_fingerprint: fingerprintError(msg),
      };
    }
  }

  return {
    lookupByCccd(input) {
      return invoke(
        "worker_identity_lookup_by_cccd",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_national_id: input.national_id,
        },
        projectWorkerLookupResult,
      );
    },

    searchProfiles(input) {
      return invoke(
        "worker_identity_search_profiles_v2",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_query: input.query,
          p_national_id: input.national_id,
          p_code: input.code,
          p_page_size: input.page_size,
          p_offset: input.offset,
          p_only_unattached: input.only_unattached === true,
        },
        projectWorkerSearchResult,
      );
    },

    getProfile(input) {
      return invoke(
        "worker_identity_get_profile",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_worker_id: input.worker_id,
          p_include_revisions: input.include_revisions,
        },
        projectWorkerProfileDetail,
      );
    },

    createProfile(input) {
      return invoke(
        "worker_identity_create_profile",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_payload: input.payload,
          p_idempotency_key: input.idempotency_key,
        },
        projectWorkerCreateResult,
      );
    },

    updateProfileIntake(input) {
      return invoke(
        "worker_identity_update_profile_intake",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_worker_id: input.worker_id,
          p_expected_version: input.expected_version,
          p_patch: input.patch,
          p_idempotency_key: input.idempotency_key,
        },
        projectWorkerIntakeUpdateResult,
      );
    },

    privilegedEditProfile(input) {
      return invoke(
        "worker_identity_privileged_edit_profile",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_worker_id: input.worker_id,
          p_expected_version: input.expected_version,
          p_patch: input.patch,
          p_reason: input.reason,
          p_idempotency_key: input.idempotency_key,
        },
        projectWorkerPrivilegedEditResult,
      );
    },

    attachProject(input) {
      return invoke(
        "worker_identity_attach_project",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_worker_id: input.worker_id,
          p_payload: input.payload,
          p_idempotency_key: input.idempotency_key,
        },
        projectWorkerAttachProjectResult,
      );
    },
  };
}
