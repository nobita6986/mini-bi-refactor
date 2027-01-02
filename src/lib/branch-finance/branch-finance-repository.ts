import "server-only";

import { createServiceSupabaseClient } from "../supabase/server.ts";
import type { BranchFinanceErrorCode } from "./branch-finance-contract.ts";

export type BranchFinanceActorRef = {
  auth_subject: string;
  app_user_id: string;
};

export type BranchFinanceRpcFn = (
  name: string,
  args: Record<string, unknown>,
) => Promise<{
  data: unknown;
  error: { code?: string | null; message?: string | null; details?: string | null } | null;
}>;

export type BranchFinanceOutcome<T> =
  | { ok: true; data: T }
  | { ok: false; code: BranchFinanceErrorCode };

export type BranchFinanceRepository = {
  listOverview(
    input: BranchFinanceActorRef & { period_month: string | null },
  ): Promise<BranchFinanceOutcome<Record<string, unknown>>>;
  getPeriodPnl(
    input: BranchFinanceActorRef & { branch_id: string; period_month: string | null },
  ): Promise<BranchFinanceOutcome<Record<string, unknown>>>;
  savePeriodPlan(
    input: BranchFinanceActorRef & {
      payload: Record<string, unknown>;
      idempotency_key: string;
    },
  ): Promise<BranchFinanceOutcome<Record<string, unknown>>>;
  createEntry(
    input: BranchFinanceActorRef & {
      payload: Record<string, unknown>;
      idempotency_key: string;
    },
  ): Promise<BranchFinanceOutcome<Record<string, unknown>>>;
  voidEntry(
    input: BranchFinanceActorRef & {
      payload: Record<string, unknown>;
      idempotency_key: string;
    },
  ): Promise<BranchFinanceOutcome<Record<string, unknown>>>;
  copyRecurringFromPrev(
    input: BranchFinanceActorRef & {
      payload: Record<string, unknown>;
      idempotency_key: string;
    },
  ): Promise<BranchFinanceOutcome<Record<string, unknown>>>;
  getPayrollCashoutSummary?(
    input: BranchFinanceActorRef & {
      branch_id: string | null;
      period_month: string | null;
    },
  ): Promise<BranchFinanceOutcome<Record<string, unknown>>>;
  syncPayrollPeriod?(
    input: BranchFinanceActorRef & {
      project_pay_period_id: string;
      note: string | null;
    },
  ): Promise<BranchFinanceOutcome<Record<string, unknown>>>;
};

const MESSAGE_TOKENS: ReadonlyArray<readonly [string, BranchFinanceErrorCode]> = [
  ["ASSET_SECRET_FORBIDDEN", "ASSET_SECRET_FORBIDDEN"],
  ["BRANCH_FINANCE_FORBIDDEN", "BRANCH_FINANCE_FORBIDDEN"],
  ["Direct entry actor mapping", "ACTOR_NOT_AVAILABLE"],
  ["IDEMPOTENCY_CONFLICT", "IDEMPOTENCY_CONFLICT"],
  ["IDEMPOTENCY_KEY_INVALID", "IDEMPOTENCY_KEY_INVALID"],
  ["VERSION_CONFLICT", "VERSION_CONFLICT"],
  ["BRANCH_PERIOD_LOCKED", "BRANCH_PERIOD_LOCKED"],
  ["BRANCH_ENTRY_ALREADY_VOIDED", "BRANCH_ENTRY_ALREADY_VOIDED"],
  ["BRANCH_FINANCE_ENTRY_NOT_FOUND", "BRANCH_FINANCE_ENTRY_NOT_FOUND"],
  ["PROJECT_PAY_PERIOD_NOT_FOUND", "PROJECT_PAY_PERIOD_NOT_FOUND"],
  ["BRANCH_FINANCE_PROJECT_NO_BRANCH", "BRANCH_FINANCE_PROJECT_NO_BRANCH"],
  ["BRANCH_FINANCE_NO_FINALIZED_PAYSLIP", "BRANCH_FINANCE_NO_FINALIZED_PAYSLIP"],
  ["BRANCH_NOT_FOUND", "BRANCH_NOT_FOUND"],
  ["BRANCH_FINANCE_INPUT_INVALID", "BRANCH_FINANCE_INPUT_INVALID"],
];

export function mapBranchFinanceRpcError(error: {
  code?: string | null;
  message?: string | null;
  details?: string | null;
}): BranchFinanceErrorCode {
  const haystack = `${error.message ?? ""} ${error.details ?? ""}`;
  for (const [token, mapped] of MESSAGE_TOKENS) {
    if (haystack.includes(token)) return mapped;
  }
  switch (error.code) {
    case "42501":
      return "BRANCH_FINANCE_FORBIDDEN";
    case "P0002":
      return "BRANCH_NOT_FOUND";
    case "40001":
    case "23505":
    case "PT409":
      return "VERSION_CONFLICT";
    case "22023":
    case "23514":
    case "22P02":
      return "BRANCH_FINANCE_INPUT_INVALID";
    default:
      return "BRANCH_FINANCE_UNAVAILABLE";
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function createBranchFinanceRepository(
  customRpc?: BranchFinanceRpcFn,
): BranchFinanceRepository {
  const rpc: BranchFinanceRpcFn =
    customRpc ??
    (async (name, args) => {
      const supabase = createServiceSupabaseClient();
      const res = await supabase.rpc(name, args);
      return { data: res.data, error: res.error };
    });

  async function callRecordRpc(
    fnName: string,
    args: Record<string, unknown>,
  ): Promise<BranchFinanceOutcome<Record<string, unknown>>> {
    const { data, error } = await rpc(fnName, args);
    if (error) return { ok: false, code: mapBranchFinanceRpcError(error) };
    const rec = asRecord(data);
    if (!rec) return { ok: false, code: "BRANCH_FINANCE_UNAVAILABLE" };
    return { ok: true, data: rec };
  }

  return {
    listOverview(input) {
      return callRecordRpc("branch_finance_list_overview_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_period_month: input.period_month,
      });
    },

    getPeriodPnl(input) {
      return callRecordRpc("branch_finance_get_period_pnl_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_branch_id: input.branch_id,
        p_period_month: input.period_month,
      });
    },

    savePeriodPlan(input) {
      return callRecordRpc("branch_finance_save_period_plan_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_payload: input.payload,
        p_idempotency_key: input.idempotency_key,
      });
    },

    createEntry(input) {
      return callRecordRpc("branch_finance_create_entry_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_payload: input.payload,
        p_idempotency_key: input.idempotency_key,
      });
    },

    voidEntry(input) {
      return callRecordRpc("branch_finance_void_entry_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_payload: input.payload,
        p_idempotency_key: input.idempotency_key,
      });
    },

    copyRecurringFromPrev(input) {
      return callRecordRpc("branch_finance_copy_recurring_from_prev_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_payload: input.payload,
        p_idempotency_key: input.idempotency_key,
      });
    },

    getPayrollCashoutSummary(input) {
      return callRecordRpc("branch_finance_get_payroll_cashout_summary_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_branch_id: input.branch_id,
        p_period_month: input.period_month,
      });
    },

    syncPayrollPeriod(input) {
      return callRecordRpc("branch_finance_sync_payroll_period_v1", {
        p_auth_subject: input.auth_subject,
        p_app_user_id: input.app_user_id,
        p_project_pay_period_id: input.project_pay_period_id,
        p_note: input.note,
      });
    },
  };
}
