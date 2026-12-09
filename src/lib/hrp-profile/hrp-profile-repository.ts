import "server-only";

import {
  HRP_PROFILE_ERROR_CODES,
  projectHrpProfilePatchResponse,
  projectHrpProfileResponse,
  type HrpProfileErrorCode,
  type HrpProfilePatchResult,
  type HrpProfilePayload,
} from "./hrp-profile-contract.ts";

export type HrpProfileActorRef = {
  auth_subject: string;
  app_user_id: string;
};

export type GetMyHrpProfileInput = HrpProfileActorRef & {
  from_date: string | null;
  to_date: string | null;
  as_of_date: string | null;
};

export type GetHrpProfileDetailInput = GetMyHrpProfileInput & {
  person_id: string;
};

export type UpdateHrpProfileFieldsInput = HrpProfileActorRef & {
  person_id: string;
  expected_version: number;
  phone: string | null;
  contact_email: string | null;
  address: string | null;
  job_title: string | null;
  reason: string;
  idempotency_key: string;
};

export type HrpProfileRepoResult<T> =
  | { ok: true; data: T }
  | { ok: false; code: HrpProfileErrorCode };

export type HrpProfileRpcCaller = (
  name: string,
  args: Record<string, unknown>,
) => Promise<{ data: unknown; error: { code?: string; message?: string } | null }>;

export type HrpProfileRepository = {
  getMyProfile(input: GetMyHrpProfileInput): Promise<HrpProfileRepoResult<HrpProfilePayload>>;
  getProfileDetail(input: GetHrpProfileDetailInput): Promise<HrpProfileRepoResult<HrpProfilePayload>>;
  updateProfileFields(
    input: UpdateHrpProfileFieldsInput,
  ): Promise<HrpProfileRepoResult<HrpProfilePatchResult>>;
};

const KNOWN_RPC_TOKENS: ReadonlyMap<string, HrpProfileErrorCode> = new Map(
  HRP_PROFILE_ERROR_CODES.map((code) => [code, code] as const),
);

function serviceRoleRpc(): HrpProfileRpcCaller {
  const clientPromise = import("../supabase/server").then(({ createServiceSupabaseClient }) =>
    createServiceSupabaseClient(),
  );
  return async (name, args) => (await clientPromise).rpc(name, args);
}

export function classifyHrpProfileRpcError(error: {
  code?: string;
  message?: string;
}): HrpProfileErrorCode {
  const trimmed = typeof error.message === "string" ? error.message.trim() : "";
  const exact = KNOWN_RPC_TOKENS.get(trimmed);
  if (exact) return exact;

  for (const [token, mapped] of KNOWN_RPC_TOKENS.entries()) {
    if (trimmed.includes(token)) return mapped;
  }

  if (trimmed.includes("actor mapping denied")) {
    return "ACTOR_NOT_AVAILABLE";
  }
  if (trimmed.includes("Full Admin")) {
    return "FORBIDDEN";
  }

  if (error.code === "PT403" || error.code === "42501") return "FORBIDDEN";
  if (error.code === "PT404" || error.code === "P0002") return "PERSON_NOT_FOUND";
  if (error.code === "PT409" || error.code === "40001") return "VERSION_CONFLICT";
  if (error.code === "PT400" || error.code === "22023" || error.code === "23514") {
    return "HRP_PROFILE_VALIDATION_ERROR";
  }

  return "HRP_PROFILE_UNAVAILABLE";
}

export function createServiceHrpProfileRepository(
  rpc?: HrpProfileRpcCaller,
): HrpProfileRepository {
  let resolvedRpc = rpc;

  return {
    async getMyProfile(input) {
      try {
        resolvedRpc ??= serviceRoleRpc();
        const result = await resolvedRpc("hrp_profile_get_me", {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_from_date: input.from_date,
          p_to_date: input.to_date,
          p_as_of_date: input.as_of_date,
        });
        if (result.error) {
          return { ok: false, code: classifyHrpProfileRpcError(result.error) };
        }
        const projected = projectHrpProfileResponse(result.data);
        if (!projected) {
          console.error("[hrp-profile] getMyProfile returned non-canonical payload");
          return { ok: false, code: "HRP_PROFILE_UNAVAILABLE" };
        }
        return { ok: true, data: projected };
      } catch {
        console.error("[hrp-profile] getMyProfile RPC failed");
        return { ok: false, code: "HRP_PROFILE_UNAVAILABLE" };
      }
    },

    async getProfileDetail(input) {
      try {
        resolvedRpc ??= serviceRoleRpc();
        const result = await resolvedRpc("hrp_profile_get_detail_admin", {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_person_id: input.person_id,
          p_from_date: input.from_date,
          p_to_date: input.to_date,
          p_as_of_date: input.as_of_date,
        });
        if (result.error) {
          return { ok: false, code: classifyHrpProfileRpcError(result.error) };
        }
        const projected = projectHrpProfileResponse(result.data);
        if (!projected) {
          console.error("[hrp-profile] getProfileDetail returned non-canonical payload");
          return { ok: false, code: "HRP_PROFILE_UNAVAILABLE" };
        }
        return { ok: true, data: projected };
      } catch {
        console.error("[hrp-profile] getProfileDetail RPC failed");
        return { ok: false, code: "HRP_PROFILE_UNAVAILABLE" };
      }
    },

    async updateProfileFields(input) {
      try {
        resolvedRpc ??= serviceRoleRpc();
        const result = await resolvedRpc("hrp_profile_update_fields_admin", {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_person_id: input.person_id,
          p_expected_version: input.expected_version,
          p_phone: input.phone,
          p_contact_email: input.contact_email,
          p_address: input.address,
          p_job_title: input.job_title,
          p_reason: input.reason,
          p_idempotency_key: input.idempotency_key,
        });
        if (result.error) {
          return { ok: false, code: classifyHrpProfileRpcError(result.error) };
        }
        const projected = projectHrpProfilePatchResponse(result.data);
        if (!projected) {
          console.error("[hrp-profile] updateProfileFields returned non-canonical payload");
          return { ok: false, code: "HRP_PROFILE_UNAVAILABLE" };
        }
        return { ok: true, data: projected };
      } catch {
        console.error("[hrp-profile] updateProfileFields RPC failed");
        return { ok: false, code: "HRP_PROFILE_UNAVAILABLE" };
      }
    },
  };
}
