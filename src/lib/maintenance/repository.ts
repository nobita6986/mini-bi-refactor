import {
  projectOrgMaintenanceState,
  type MaintenanceErrorCode,
  type OrgMaintenanceState,
} from "./contract.ts";

export type MaintenanceRpcError = {
  code?: string | null;
  message?: string | null;
  details?: string | null;
};

export type MaintenanceRpc = (
  name: string,
  args: Record<string, unknown>,
) => Promise<{
  data: unknown;
  error: MaintenanceRpcError | null;
}>;

export type MaintenanceOutcome<T> =
  | { ok: true; data: T }
  | {
      ok: false;
      code: MaintenanceErrorCode;
      current_version?: number;
      schemaAbsent?: boolean;
    };

export type MaintenanceRepository = {
  getPublicState(): Promise<MaintenanceOutcome<OrgMaintenanceState>>;
  getAdminSettings(
    actorUserId: string,
  ): Promise<MaintenanceOutcome<OrgMaintenanceState>>;
  updateSettings(input: {
    actorUserId: string;
    expectedVersion: number;
    biEnabled: boolean;
    biMessage: string;
    portalEnabled: boolean;
    portalMessage: string;
  }): Promise<MaintenanceOutcome<OrgMaintenanceState>>;
};

const MAINTENANCE_CONFLICT_RE = /ORG_MAINTENANCE_VERSION_CONFLICT:(\d+)/;

export function isSchemaOrMigrationAbsentRpcError(
  error: MaintenanceRpcError | null | undefined,
): boolean {
  if (!error || typeof error !== "object") return false;
  const code = typeof error.code === "string" ? error.code.trim().toUpperCase() : "";
  const msg = typeof error.message === "string" ? error.message.toLowerCase() : "";
  return (
    code === "PGRST202" ||
    code === "42883" ||
    code === "42P01" ||
    msg.includes("could not find the function") ||
    msg.includes("org_maintenance_get_public_v1") && msg.includes("does not exist") ||
    msg.includes("org_maintenance_settings") && msg.includes("does not exist")
  );
}

export function classifyMaintenanceRpcError(
  error: MaintenanceRpcError | null | undefined,
): { code: MaintenanceErrorCode; current_version?: number; schemaAbsent?: boolean } {
  if (!error || typeof error !== "object") {
    return { code: "ORG_MAINTENANCE_UNAVAILABLE" };
  }

  const rawMessage = typeof error.message === "string" ? error.message.trim() : "";

  const conflict = MAINTENANCE_CONFLICT_RE.exec(rawMessage);
  if (conflict) {
    const currentVersion = Number(conflict[1]);
    return Number.isSafeInteger(currentVersion)
      ? { code: "ORG_MAINTENANCE_VERSION_CONFLICT", current_version: currentVersion }
      : { code: "ORG_MAINTENANCE_VERSION_CONFLICT" };
  }

  if (
    rawMessage.includes("ORG_MAINTENANCE_VERSION_CONFLICT") ||
    error.code === "PT409"
  ) {
    return { code: "ORG_MAINTENANCE_VERSION_CONFLICT" };
  }
  if (rawMessage.includes("ORG_MAINTENANCE_VALIDATION_ERROR")) {
    return { code: "ORG_MAINTENANCE_VALIDATION_ERROR" };
  }
  if (rawMessage.includes("APPEARANCE_FORBIDDEN") || error.code === "42501") {
    return { code: "FORBIDDEN" };
  }
  if (error.code === "22023" || error.code === "23514") {
    return { code: "ORG_MAINTENANCE_VALIDATION_ERROR" };
  }
  if (isSchemaOrMigrationAbsentRpcError(error)) {
    return { code: "ORG_MAINTENANCE_UNAVAILABLE", schemaAbsent: true };
  }

  return { code: "ORG_MAINTENANCE_UNAVAILABLE" };
}

function defaultServiceRpc(): MaintenanceRpc {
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

export function createServiceMaintenanceRepository(
  rpc?: MaintenanceRpc,
): MaintenanceRepository {
  let resolvedRpc: MaintenanceRpc | undefined = rpc;
  const callRpc: MaintenanceRpc = async (name, args) => {
    resolvedRpc ??= defaultServiceRpc();
    return resolvedRpc(name, args);
  };

  async function invoke<T>(
    name: string,
    args: Record<string, unknown>,
    project: (raw: unknown) => T | null,
  ): Promise<MaintenanceOutcome<T>> {
    try {
      const { data, error } = await callRpc(name, args);
      if (error) {
        const classified = classifyMaintenanceRpcError(error);
        return {
          ok: false,
          code: classified.code,
          ...(classified.current_version !== undefined
            ? { current_version: classified.current_version }
            : {}),
          ...(classified.schemaAbsent ? { schemaAbsent: true } : {}),
        };
      }
      const projected = project(data);
      if (projected === null) {
        return { ok: false, code: "ORG_MAINTENANCE_UNAVAILABLE" };
      }
      return { ok: true, data: projected };
    } catch {
      return { ok: false, code: "ORG_MAINTENANCE_UNAVAILABLE" };
    }
  }

  return {
    getPublicState() {
      return invoke(
        "org_maintenance_get_public_v1",
        {},
        projectOrgMaintenanceState,
      );
    },

    getAdminSettings(actorUserId) {
      return invoke(
        "org_maintenance_admin_get_v1",
        { p_actor_user_id: actorUserId },
        projectOrgMaintenanceState,
      );
    },

    updateSettings(input) {
      return invoke(
        "org_maintenance_update_v1",
        {
          p_actor_user_id: input.actorUserId,
          p_expected_version: input.expectedVersion,
          p_bi_enabled: input.biEnabled,
          p_bi_message: input.biMessage,
          p_portal_enabled: input.portalEnabled,
          p_portal_message: input.portalMessage,
        },
        projectOrgMaintenanceState,
      );
    },
  };
}
