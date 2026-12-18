import "server-only";

import { createServiceSupabaseClient } from "../supabase/server.ts";
import { containsForbiddenAssetSecret, type AssetErrorCode } from "./asset-contract.ts";
import { mapAssetRpcError, type AssetRpcFn } from "./asset-repository.ts";

export type OffboardingAssetGuardInput = {
  auth_subject: string;
  app_user_id: string;
  person_id?: string | null;
  target_app_user_id?: string | null;
  expected_version?: number | null;
  override_reason?: string | null;
  idempotency_key?: string | null;
};

export type OffboardingAssetGuardResult =
  | {
      ok: true;
      allowed: true;
      unreturned_count: number;
      override_logged: boolean;
    }
  | {
      ok: true;
      allowed: false;
      code: "PERSON_HAS_UNRETURNED_ASSETS";
      unreturned_count: number;
      holdings: ReadonlyArray<Record<string, unknown>>;
    }
  | {
      ok: false;
      code: AssetErrorCode;
    };

export type OffboardingAssetGuardFn = (
  input: OffboardingAssetGuardInput,
) => Promise<OffboardingAssetGuardResult>;

export function createOffboardingAssetGuard(customRpc?: AssetRpcFn): OffboardingAssetGuardFn {
  const rpc: AssetRpcFn =
    customRpc ??
    (async (name, args) => {
      const supabase = createServiceSupabaseClient();
      const res = await supabase.rpc(name, args);
      return { data: res.data, error: res.error };
    });

  return async (input) => {
    if (containsForbiddenAssetSecret(input.override_reason)) {
      return { ok: false, code: "ASSET_SECRET_FORBIDDEN" };
    }

    const { data, error } = await rpc("asset_enforce_offboarding_guard_v1", {
      p_auth_subject: input.auth_subject,
      p_app_user_id: input.app_user_id,
      p_person_id: input.person_id ?? null,
      p_target_app_user_id: input.target_app_user_id ?? null,
      p_expected_version: input.expected_version ?? null,
      p_override_reason: input.override_reason ?? null,
      p_idempotency_key: input.idempotency_key ?? null,
    });

    if (error) {
      return { ok: false, code: mapAssetRpcError(error) };
    }

    if (typeof data !== "object" || data === null || Array.isArray(data)) {
      return { ok: false, code: "ASSET_UNAVAILABLE" };
    }

    const rec = data as Record<string, unknown>;
    const count =
      typeof rec.unreturned_count === "number" && Number.isFinite(rec.unreturned_count)
        ? Math.max(0, Math.trunc(rec.unreturned_count))
        : 0;

    if (rec.allowed === false) {
      const holdings = Array.isArray(rec.holdings)
        ? (rec.holdings.filter(
            (h): h is Record<string, unknown> =>
              typeof h === "object" && h !== null && !Array.isArray(h),
          ))
        : [];
      return {
        ok: true,
        allowed: false,
        code: "PERSON_HAS_UNRETURNED_ASSETS",
        unreturned_count: Math.max(1, count),
        holdings,
      };
    }

    return {
      ok: true,
      allowed: true,
      unreturned_count: count,
      override_logged: rec.override_logged === true,
    };
  };
}
