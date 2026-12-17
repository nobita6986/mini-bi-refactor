import {
  projectAdminPortalBrandingPayload,
  projectPublicPortalBranding,
  type AdminPortalBrandingSettingsPayload,
  type PortalBrandingErrorCode,
  type PublicPortalBranding,
} from "./portal-branding-contract.ts";

export type PortalBrandingRpcError = {
  code?: string | null;
  message?: string | null;
  details?: string | null;
};

export type PortalBrandingRpc = (
  name: string,
  args: Record<string, unknown>,
) => Promise<{
  data: unknown;
  error: PortalBrandingRpcError | null;
}>;

export type PortalBrandingOutcome<T> =
  | { ok: true; data: T }
  | { ok: false; code: PortalBrandingErrorCode; current_version?: number };

export type PortalBrandingRepository = {
  getPublicPortalBranding(): Promise<PortalBrandingOutcome<PublicPortalBranding>>;
  getAdminSettings(
    actorUserId: string,
    beforeRevisionNumber?: number,
  ): Promise<PortalBrandingOutcome<AdminPortalBrandingSettingsPayload>>;
  saveRevision(input: {
    actorUserId: string;
    expectedVersion: number;
    brandName: string;
    appTitle: string;
    slogan: string;
    supportHotline?: string;
    logoAssetId: string | null;
  }): Promise<PortalBrandingOutcome<AdminPortalBrandingSettingsPayload>>;
  restoreRevision(input: {
    actorUserId: string;
    expectedVersion: number;
    targetRevisionId: string;
  }): Promise<PortalBrandingOutcome<AdminPortalBrandingSettingsPayload>>;
  deleteRevision(input: {
    actorUserId: string;
    expectedVersion: number;
    targetRevisionId: string;
  }): Promise<PortalBrandingOutcome<AdminPortalBrandingSettingsPayload>>;
};

const PORTAL_BRANDING_CONFLICT_RE = /PORTAL_BRANDING_VERSION_CONFLICT:(\d+)/;

export function classifyPortalBrandingRpcError(
  error: PortalBrandingRpcError | null | undefined,
): { code: PortalBrandingErrorCode; current_version?: number } {
  if (!error || typeof error !== "object") {
    return { code: "PORTAL_BRANDING_UNAVAILABLE" };
  }

  const rawMessage = typeof error.message === "string" ? error.message.trim() : "";

  const conflict = PORTAL_BRANDING_CONFLICT_RE.exec(rawMessage);
  if (conflict) {
    const currentVersion = Number(conflict[1]);
    return Number.isSafeInteger(currentVersion)
      ? {
          code: "PORTAL_BRANDING_VERSION_CONFLICT",
          current_version: currentVersion,
        }
      : { code: "PORTAL_BRANDING_VERSION_CONFLICT" };
  }

  if (rawMessage.includes("PORTAL_BRANDING_VERSION_CONFLICT")) {
    return { code: "PORTAL_BRANDING_VERSION_CONFLICT" };
  }
  if (rawMessage.includes("PORTAL_BRANDING_ASSET_NOT_FOUND")) {
    return { code: "PORTAL_BRANDING_ASSET_NOT_FOUND" };
  }
  if (rawMessage.includes("PORTAL_BRANDING_REVISION_NOT_FOUND")) {
    return { code: "PORTAL_BRANDING_REVISION_NOT_FOUND" };
  }
  if (rawMessage.includes("PORTAL_BRANDING_REVISION_ACTIVE")) {
    return { code: "PORTAL_BRANDING_REVISION_ACTIVE" };
  }
  if (rawMessage.includes("PORTAL_BRANDING_ASSET_INVALID")) {
    return { code: "PORTAL_BRANDING_ASSET_INVALID" };
  }
  if (rawMessage.includes("PORTAL_BRANDING_VALIDATION_ERROR")) {
    return { code: "PORTAL_BRANDING_VALIDATION_ERROR" };
  }
  if (rawMessage.includes("APPEARANCE_FORBIDDEN") || error.code === "42501") {
    return { code: "FORBIDDEN" };
  }

  if (error.code === "22023" || error.code === "23514") {
    return { code: "PORTAL_BRANDING_VALIDATION_ERROR" };
  }

  return { code: "PORTAL_BRANDING_UNAVAILABLE" };
}

function defaultServiceRpc(): PortalBrandingRpc {
  return async (name, args) => {
    const { createServiceSupabaseClient } = await import("../supabase/server.ts");
    const client = createServiceSupabaseClient();
    const { data, error } = await client.rpc(name, args);
    return {
      data,
      error: error
        ? {
            code: error.code,
            message: error.message,
            details: error.details,
          }
        : null,
    };
  };
}

export function createServicePortalBrandingRepository(
  rpc?: PortalBrandingRpc,
): PortalBrandingRepository {
  let resolvedRpc: PortalBrandingRpc | undefined = rpc;
  const callRpc: PortalBrandingRpc = async (name, args) => {
    resolvedRpc ??= defaultServiceRpc();
    return resolvedRpc(name, args);
  };

  async function invoke<T>(
    name: string,
    args: Record<string, unknown>,
    project: (raw: unknown) => T | null,
  ): Promise<PortalBrandingOutcome<T>> {
    try {
      const { data, error } = await callRpc(name, args);
      if (error) {
        const classified = classifyPortalBrandingRpcError(error);
        return {
          ok: false,
          code: classified.code,
          ...(classified.current_version !== undefined
            ? { current_version: classified.current_version }
            : {}),
        };
      }
      const projected = project(data);
      if (projected === null) {
        return { ok: false, code: "PORTAL_BRANDING_UNAVAILABLE" };
      }
      return { ok: true, data: projected };
    } catch {
      return { ok: false, code: "PORTAL_BRANDING_UNAVAILABLE" };
    }
  }

  return {
    getPublicPortalBranding() {
      return invoke(
        "portal_branding_get_public_v1",
        {},
        projectPublicPortalBranding,
      );
    },

    getAdminSettings(actorUserId, beforeRevisionNumber) {
      if (beforeRevisionNumber !== undefined) {
        return invoke(
          "branding_revisions_before_v1",
          {
            p_actor_user_id: actorUserId,
            p_scope: "portal",
            p_before_revision_number: beforeRevisionNumber,
          },
          projectAdminPortalBrandingPayload,
        );
      }
      return invoke(
        "portal_branding_admin_get_v1",
        { p_actor_user_id: actorUserId },
        projectAdminPortalBrandingPayload,
      );
    },

    saveRevision(input) {
      return invoke(
        "portal_branding_save_revision_v2",
        {
          p_actor_user_id: input.actorUserId,
          p_expected_version: input.expectedVersion,
          p_brand_name: input.brandName,
          p_app_title: input.appTitle,
          p_slogan: input.slogan,
          p_logo_asset_id: input.logoAssetId,
          p_support_hotline: input.supportHotline ?? null,
        },
        projectAdminPortalBrandingPayload,
      );
    },

    restoreRevision(input) {
      return invoke(
        "portal_branding_restore_revision_v1",
        {
          p_actor_user_id: input.actorUserId,
          p_expected_version: input.expectedVersion,
          p_target_revision_id: input.targetRevisionId,
        },
        projectAdminPortalBrandingPayload,
      );
    },

    deleteRevision(input) {
      return invoke(
        "portal_branding_delete_revision_v1",
        {
          p_actor_user_id: input.actorUserId,
          p_expected_version: input.expectedVersion,
          p_target_revision_id: input.targetRevisionId,
        },
        projectAdminPortalBrandingPayload,
      );
    },
  };
}
