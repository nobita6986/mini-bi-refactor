import "server-only";

import { createServiceSupabaseClient } from "../supabase/server.ts";
import type {
  AccountingKpiComputeResult,
  AccountingKpiErrorCode,
  AccountingKpiListResult,
  AccountingKpiLockResult,
  AccountingKpiRoleKind,
} from "./contract.ts";

export type AccountingKpiActorRef = {
  auth_subject: string;
  app_user_id: string;
};

export type AccountingKpiRpc = (
  name: string,
  args: Record<string, unknown>,
) => Promise<{
  data: unknown;
  error: { code?: string | null; message?: string | null; details?: string | null } | null;
}>;

export type AccountingKpiOutcome<T> =
  | { ok: true; data: T }
  | { ok: false; code: AccountingKpiErrorCode };

export type AccountingKpiRepository = {
  listSnapshots(
    input: AccountingKpiActorRef & {
      period_code: string;
      role_kind?: AccountingKpiRoleKind | null;
    },
  ): Promise<AccountingKpiOutcome<AccountingKpiListResult>>;
  computePeriod(
    input: AccountingKpiActorRef & {
      period_code: string;
      force_recompute?: boolean;
    },
  ): Promise<AccountingKpiOutcome<AccountingKpiComputeResult>>;
  setLock(
    input: AccountingKpiActorRef & {
      period_code: string;
      locked: boolean;
      reason: string;
    },
  ): Promise<AccountingKpiOutcome<AccountingKpiLockResult>>;
};

const MESSAGE_TOKENS: ReadonlyArray<readonly [string, AccountingKpiErrorCode]> = [
  ["ACCOUNTING_KPI_FORBIDDEN", "ACCOUNTING_KPI_FORBIDDEN"],
  ["APPROVAL_FORBIDDEN", "ACCOUNTING_KPI_FORBIDDEN"],
  ["Direct entry actor mapping", "ACTOR_NOT_AVAILABLE"],
  ["ACTOR_NOT_AVAILABLE", "ACTOR_NOT_AVAILABLE"],
  ["ACCOUNTING_KPI_PERIOD_LOCKED", "ACCOUNTING_KPI_PERIOD_LOCKED"],
  ["ACCOUNTING_KPI_INVALID_PERIOD", "ACCOUNTING_KPI_INVALID_PERIOD"],
  ["ACCOUNTING_KPI_INVALID_ROLE_KIND", "ACCOUNTING_KPI_INVALID_ROLE_KIND"],
  ["ACCOUNTING_KPI_REASON_REQUIRED", "ACCOUNTING_KPI_REASON_REQUIRED"],
  ["ACCOUNTING_KPI_NOT_FOUND", "ACCOUNTING_KPI_NOT_FOUND"],
  ["ACCOUNTING_KPI_INVALID_INPUT", "ACCOUNTING_KPI_INVALID_INPUT"],
];

export function classifyAccountingKpiError(
  error: { code?: string | null; message?: string | null } | null | undefined,
): AccountingKpiErrorCode {
  if (!error || typeof error !== "object") return "ACCOUNTING_KPI_UNAVAILABLE";

  const msg = typeof error.message === "string" ? error.message.trim() : "";
  if (msg.length > 0) {
    for (const [token, code] of MESSAGE_TOKENS) {
      if (msg.includes(token)) return code;
    }
  }

  const sqlstate = typeof error.code === "string" ? error.code.trim() : "";
  if (sqlstate === "42501") return "ACCOUNTING_KPI_FORBIDDEN";
  if (sqlstate === "PT409" || sqlstate === "40001") return "ACCOUNTING_KPI_PERIOD_LOCKED";
  if (sqlstate === "P0002") return "ACCOUNTING_KPI_NOT_FOUND";
  if (sqlstate === "22023" || sqlstate === "22P02" || sqlstate === "23514") {
    return "ACCOUNTING_KPI_INVALID_INPUT";
  }

  return "ACCOUNTING_KPI_UNAVAILABLE";
}

function serviceRoleRpc(): AccountingKpiRpc {
  return async (name, args) => {
    const client = createServiceSupabaseClient();
    const { data, error } = await client.rpc(name, args);
    return {
      data,
      error: error
        ? { code: error.code, message: error.message, details: error.details }
        : null,
    };
  };
}

export function createAccountingKpiRepository(
  rpc: AccountingKpiRpc = serviceRoleRpc(),
): AccountingKpiRepository {
  async function invoke<T>(
    name: string,
    args: Record<string, unknown>,
  ): Promise<AccountingKpiOutcome<T>> {
    try {
      const { data, error } = await rpc(name, args);
      if (error) {
        return { ok: false, code: classifyAccountingKpiError(error) };
      }
      if (!data || typeof data !== "object" || Array.isArray(data)) {
        return { ok: false, code: "ACCOUNTING_KPI_UNAVAILABLE" };
      }
      return { ok: true, data: data as T };
    } catch {
      return { ok: false, code: "ACCOUNTING_KPI_UNAVAILABLE" };
    }
  }

  return {
    listSnapshots(input) {
      return invoke<AccountingKpiListResult>("accounting_kpi_list_snapshots_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_period_code: input.period_code,
        p_role_kind: input.role_kind ?? null,
      });
    },

    computePeriod(input) {
      return invoke<AccountingKpiComputeResult>("accounting_kpi_compute_period_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_period_code: input.period_code,
        p_force_recompute: Boolean(input.force_recompute),
      });
    },

    setLock(input) {
      return invoke<AccountingKpiLockResult>("accounting_kpi_set_lock_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_period_code: input.period_code,
        p_locked: input.locked,
        p_reason: input.reason,
      });
    },
  };
}
