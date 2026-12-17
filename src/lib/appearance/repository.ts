import {
  projectAdminAppearancePayload,
  projectPublicAppearance,
  projectStoredAssetRecord,
  projectUserAppearancePreferences,
  type AdminAppearanceSettingsPayload,
  type AppearanceErrorCode,
  type BiLayoutId,
  type BrandingAssetKind,
  type BrandingAssetMimeType,
  type PublicOrgAppearance,
  type SkinPackageManifest,
  type StoredBrandingAssetRecord,
  type UserAppearancePreferences,
} from "./contract.ts";

export type AppearanceRpcError = {
  code?: string | null;
  message?: string | null;
  details?: string | null;
};

export type AppearanceRpc = (
  name: string,
  args: Record<string, unknown>,
) => Promise<{
  data: unknown;
  error: AppearanceRpcError | null;
}>;

export type AppearanceOutcome<T> =
  | { ok: true; data: T }
  | { ok: false; code: AppearanceErrorCode; current_version?: number };

export type AppearanceRepository = {
  getPublicAppearance(): Promise<AppearanceOutcome<PublicOrgAppearance>>;
  getBrandingAsset(
    assetId: string,
  ): Promise<AppearanceOutcome<StoredBrandingAssetRecord | null>>;
  getAdminBrandingAsset(
    actorUserId: string,
    assetId: string,
  ): Promise<AppearanceOutcome<StoredBrandingAssetRecord | null>>;
  getAdminSettings(
    actorUserId: string,
    beforeRevisionNumber?: number,
  ): Promise<AppearanceOutcome<AdminAppearanceSettingsPayload>>;
  registerBrandingAsset(input: {
    actorUserId: string;
    assetId: string;
    kind: BrandingAssetKind;
    objectKey: string;
    mimeType: BrandingAssetMimeType;
    byteSize: number;
    width: number | null;
    height: number | null;
    sha256: string;
  }): Promise<AppearanceOutcome<StoredBrandingAssetRecord>>;
  saveBrandingRevision(input: {
    actorUserId: string;
    expectedVersion: number;
    brandName: string;
    shortName?: string;
    companyLegalName?: string;
    supportHotline?: string;
    appTitle: string;
    logoAssetId: string | null;
    faviconAssetId: string | null;
  }): Promise<AppearanceOutcome<AdminAppearanceSettingsPayload>>;
  restoreBrandingRevision(input: {
    actorUserId: string;
    expectedVersion: number;
    targetRevisionId: string;
  }): Promise<AppearanceOutcome<AdminAppearanceSettingsPayload>>;
  deleteBrandingRevision(input: {
    actorUserId: string;
    expectedVersion: number;
    targetRevisionId: string;
  }): Promise<AppearanceOutcome<AdminAppearanceSettingsPayload>>;
  saveThemeSettings(input: {
    actorUserId: string;
    expectedVersion: number;
    layoutId: BiLayoutId;
    defaultThemeId: string;
    enabledThemeIds: string[];
    allowUserThemeOverride: boolean;
    allowUserLayoutOverride?: boolean;
  }): Promise<AppearanceOutcome<AdminAppearanceSettingsPayload>>;
  installSkinPackage(input: {
    actorUserId: string;
    skinId: string;
    schemaVersion: number;
    name: string;
    supportedLayouts: BiLayoutId[];
    manifestJson: SkinPackageManifest;
    backgroundAssetId: string | null;
  }): Promise<AppearanceOutcome<AdminAppearanceSettingsPayload>>;
  deleteSkinPackage(input: {
    actorUserId: string;
    expectedThemeVersion: number;
    skinId: string;
  }): Promise<AppearanceOutcome<AdminAppearanceSettingsPayload>>;
  getUserPreferences(input: {
    authSubject: string;
    appUserId: string;
  }): Promise<AppearanceOutcome<UserAppearancePreferences>>;
  saveUserPreferences(input: {
    authSubject: string;
    appUserId: string;
    preferences: UserAppearancePreferences;
  }): Promise<AppearanceOutcome<UserAppearancePreferences>>;
};

const BRANDING_CONFLICT_RE = /ORG_BRANDING_VERSION_CONFLICT:(\d+)/;
const THEME_CONFLICT_RE = /ORG_THEME_VERSION_CONFLICT:(\d+)/;

export function classifyAppearanceRpcError(
  error: AppearanceRpcError | null | undefined,
): { code: AppearanceErrorCode; current_version?: number } {
  if (!error || typeof error !== "object") {
    return { code: "APPEARANCE_UNAVAILABLE" };
  }

  const rawMessage = typeof error.message === "string" ? error.message.trim() : "";

  const brandingConflict = BRANDING_CONFLICT_RE.exec(rawMessage);
  if (brandingConflict) {
    const currentVersion = Number(brandingConflict[1]);
    return Number.isSafeInteger(currentVersion)
      ? { code: "ORG_BRANDING_VERSION_CONFLICT", current_version: currentVersion }
      : { code: "ORG_BRANDING_VERSION_CONFLICT" };
  }

  const themeConflict = THEME_CONFLICT_RE.exec(rawMessage);
  if (themeConflict) {
    const currentVersion = Number(themeConflict[1]);
    return Number.isSafeInteger(currentVersion)
      ? { code: "ORG_THEME_VERSION_CONFLICT", current_version: currentVersion }
      : { code: "ORG_THEME_VERSION_CONFLICT" };
  }

  if (rawMessage.includes("ORG_BRANDING_VERSION_CONFLICT")) {
    return { code: "ORG_BRANDING_VERSION_CONFLICT" };
  }
  if (rawMessage.includes("ORG_THEME_VERSION_CONFLICT")) {
    return { code: "ORG_THEME_VERSION_CONFLICT" };
  }
  if (rawMessage.includes("SKIN_PACKAGE_BUILTIN_ID_FORBIDDEN")) {
    return { code: "SKIN_PACKAGE_BUILTIN_ID_FORBIDDEN" };
  }
  if (rawMessage.includes("SKIN_PACKAGE_ID_CONFLICT") || error.code === "23505") {
    return { code: "SKIN_PACKAGE_ID_CONFLICT" };
  }
  if (rawMessage.includes("SKIN_PACKAGE_SCHEMA_INVALID")) {
    return { code: "SKIN_PACKAGE_SCHEMA_INVALID" };
  }
  if (rawMessage.includes("SKIN_PACKAGE_CONTRAST_TOO_LOW")) {
    return { code: "SKIN_PACKAGE_CONTRAST_TOO_LOW" };
  }
  if (rawMessage.includes("SKIN_PACKAGE_UNSUPPORTED_LAYOUT")) {
    return { code: "SKIN_PACKAGE_UNSUPPORTED_LAYOUT" };
  }
  if (rawMessage.includes("SKIN_LAYOUT_INCOMPATIBLE")) {
    return { code: "SKIN_LAYOUT_INCOMPATIBLE" };
  }
  if (rawMessage.includes("SKIN_PACKAGE_NOT_FOUND")) {
    return { code: "SKIN_PACKAGE_NOT_FOUND" };
  }
  if (rawMessage.includes("SKIN_PACKAGE_IN_USE")) {
    return { code: "SKIN_PACKAGE_IN_USE" };
  }
  if (rawMessage.includes("BRANDING_ASSET_NOT_FOUND")) {
    return { code: "BRANDING_ASSET_NOT_FOUND" };
  }
  if (rawMessage.includes("BRANDING_REVISION_NOT_FOUND")) {
    return { code: "BRANDING_REVISION_NOT_FOUND" };
  }
  if (rawMessage.includes("BRANDING_REVISION_ACTIVE")) {
    return { code: "BRANDING_REVISION_ACTIVE" };
  }
  if (rawMessage.includes("BRANDING_ASSET_TOO_LARGE")) {
    return { code: "BRANDING_ASSET_TOO_LARGE" };
  }
  if (rawMessage.includes("BRANDING_ASSET_INVALID")) {
    return { code: "BRANDING_ASSET_INVALID" };
  }
  if (
    rawMessage.includes("APPEARANCE_VALIDATION_ERROR") ||
    rawMessage.includes("APPEARANCE_PREFERENCES_INVALID")
  ) {
    return { code: "APPEARANCE_VALIDATION_ERROR" };
  }
  if (
    rawMessage.includes("APPEARANCE_FORBIDDEN") ||
    rawMessage.includes("APPEARANCE_PREFERENCES_FORBIDDEN") ||
    error.code === "42501"
  ) {
    return { code: "FORBIDDEN" };
  }

  if (error.code === "22023" || error.code === "23514") {
    return { code: "APPEARANCE_VALIDATION_ERROR" };
  }

  return { code: "APPEARANCE_UNAVAILABLE" };
}

function defaultServiceRpc(): AppearanceRpc {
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

export function createServiceAppearanceRepository(
  rpc?: AppearanceRpc,
): AppearanceRepository {
  let resolvedRpc: AppearanceRpc | undefined = rpc;
  const callRpc: AppearanceRpc = async (name, args) => {
    resolvedRpc ??= defaultServiceRpc();
    return resolvedRpc(name, args);
  };

  async function invoke<T>(
    name: string,
    args: Record<string, unknown>,
    project: (raw: unknown) => T | null,
  ): Promise<AppearanceOutcome<T>> {
    try {
      const { data, error } = await callRpc(name, args);
      if (error) {
        const classified = classifyAppearanceRpcError(error);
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
        return { ok: false, code: "APPEARANCE_UNAVAILABLE" };
      }
      return { ok: true, data: projected };
    } catch {
      return { ok: false, code: "APPEARANCE_UNAVAILABLE" };
    }
  }

  return {
    getPublicAppearance() {
      return invoke("org_appearance_get_public_v1", {}, projectPublicAppearance);
    },

    async getBrandingAsset(assetId) {
      try {
        const { data, error } = await callRpc("org_branding_get_asset_v1", {
          p_asset_id: assetId,
        });
        if (error) {
          const classified = classifyAppearanceRpcError(error);
          return { ok: false, code: classified.code };
        }
        if (data === null) {
          return { ok: true, data: null };
        }
        const projected = projectStoredAssetRecord(data);
        if (!projected) {
          return { ok: false, code: "APPEARANCE_UNAVAILABLE" };
        }
        return { ok: true, data: projected };
      } catch {
        return { ok: false, code: "APPEARANCE_UNAVAILABLE" };
      }
    },

    async getAdminBrandingAsset(actorUserId, assetId) {
      try {
        const { data, error } = await callRpc("org_branding_get_admin_asset_v1", {
          p_actor_user_id: actorUserId,
          p_asset_id: assetId,
        });
        if (error) {
          const classified = classifyAppearanceRpcError(error);
          return { ok: false, code: classified.code };
        }
        if (data === null) {
          return { ok: true, data: null };
        }
        const projected = projectStoredAssetRecord(data);
        if (!projected) {
          return { ok: false, code: "APPEARANCE_UNAVAILABLE" };
        }
        return { ok: true, data: projected };
      } catch {
        return { ok: false, code: "APPEARANCE_UNAVAILABLE" };
      }
    },

    getAdminSettings(actorUserId, beforeRevisionNumber) {
      if (beforeRevisionNumber !== undefined) {
        return invoke(
          "branding_revisions_before_v1",
          {
            p_actor_user_id: actorUserId,
            p_scope: "bi",
            p_before_revision_number: beforeRevisionNumber,
          },
          projectAdminAppearancePayload,
        );
      }
      return invoke(
        "org_appearance_admin_get_v1",
        { p_actor_user_id: actorUserId },
        projectAdminAppearancePayload,
      );
    },

    registerBrandingAsset(input) {
      return invoke(
        "org_branding_register_asset_v1",
        {
          p_actor_user_id: input.actorUserId,
          p_asset_id: input.assetId,
          p_kind: input.kind,
          p_object_key: input.objectKey,
          p_mime_type: input.mimeType,
          p_byte_size: input.byteSize,
          p_width: input.width,
          p_height: input.height,
          p_sha256: input.sha256,
        },
        projectStoredAssetRecord,
      );
    },

    saveBrandingRevision(input) {
      return invoke(
        "org_branding_save_revision_v2",
        {
          p_actor_user_id: input.actorUserId,
          p_expected_version: input.expectedVersion,
          p_brand_name: input.brandName,
          p_app_title: input.appTitle,
          p_logo_asset_id: input.logoAssetId,
          p_favicon_asset_id: input.faviconAssetId,
          p_short_name: input.shortName ?? null,
          p_company_legal_name: input.companyLegalName ?? null,
          p_support_hotline: input.supportHotline ?? null,
        },
        projectAdminAppearancePayload,
      );
    },

    restoreBrandingRevision(input) {
      return invoke(
        "org_branding_restore_revision_v1",
        {
          p_actor_user_id: input.actorUserId,
          p_expected_version: input.expectedVersion,
          p_target_revision_id: input.targetRevisionId,
        },
        projectAdminAppearancePayload,
      );
    },

    deleteBrandingRevision(input) {
      return invoke(
        "org_branding_delete_revision_v1",
        {
          p_actor_user_id: input.actorUserId,
          p_expected_version: input.expectedVersion,
          p_target_revision_id: input.targetRevisionId,
        },
        projectAdminAppearancePayload,
      );
    },

    saveThemeSettings(input) {
      return invoke(
        "org_theme_layout_settings_save_v3",
        {
          p_actor_user_id: input.actorUserId,
          p_expected_version: input.expectedVersion,
          p_layout_id: input.layoutId,
          p_default_theme_id: input.defaultThemeId,
          p_enabled_theme_ids: input.enabledThemeIds,
          p_allow_user_theme_override: input.allowUserThemeOverride,
          p_allow_user_layout_override: input.allowUserLayoutOverride ?? null,
        },
        projectAdminAppearancePayload,
      );
    },

    installSkinPackage(input) {
      return invoke(
        "org_skin_package_install_v1",
        {
          p_actor_user_id: input.actorUserId,
          p_skin_id: input.skinId,
          p_schema_version: input.schemaVersion,
          p_name: input.name,
          p_supported_layouts: input.supportedLayouts,
          p_manifest_json: input.manifestJson,
          p_background_asset_id: input.backgroundAssetId,
        },
        projectAdminAppearancePayload,
      );
    },

    deleteSkinPackage(input) {
      return invoke(
        "org_skin_package_delete_v1",
        {
          p_actor_user_id: input.actorUserId,
          p_expected_theme_version: input.expectedThemeVersion,
          p_skin_id: input.skinId,
        },
        projectAdminAppearancePayload,
      );
    },

    getUserPreferences(input) {
      return invoke(
        "user_appearance_preferences_get_v1",
        {
          p_auth_subject: input.authSubject,
          p_app_user_id: input.appUserId,
        },
        projectUserAppearancePreferences,
      );
    },

    saveUserPreferences(input) {
      return invoke(
        "user_appearance_preferences_save_v1",
        {
          p_auth_subject: input.authSubject,
          p_app_user_id: input.appUserId,
          p_layout_preference: input.preferences.layoutPreference,
          p_color_mode_preference: input.preferences.colorModePreference,
          p_theme_id: input.preferences.themeId,
          p_hidden_theme_ids: input.preferences.hiddenThemeIds,
        },
        projectUserAppearancePreferences,
      );
    },
  };
}
