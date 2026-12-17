import "server-only";

import type { PartnerErrorCode } from "./contract.ts";
import {
  projectPartnerFinanceMonthlyReport,
  projectPartnerFinanceOverview,
  projectPartnerFinanceTransactions,
  type PartnerFinanceContractTypeFilter,
  type PartnerFinanceDueStatus,
  type PartnerFinanceMonthlyReport,
  type PartnerFinanceOverview,
  type PartnerFinanceOverviewPeriodMode,
  type PartnerFinanceTransactionCategoryFilter,
  type PartnerFinanceTransactionsPage,
} from "./finance-contract.ts";
import {
  classifyPartnerRpcError,
  type PartnerRepoOutcome,
  type PartnerRpc,
} from "./repository.ts";

export type PartnerFinanceRepository = {
  getOverview(input: {
    auth_subject: string;
    app_user_id: string;
    project_id: string | null;
    contract_type: PartnerFinanceContractTypeFilter;
    period_mode?: PartnerFinanceOverviewPeriodMode | null;
    period_id?: string | null;
    month?: string | null;
    from_date?: string | null;
    to_date?: string | null;
  }): Promise<PartnerRepoOutcome<PartnerFinanceOverview>>;
  listTransactions(input: {
    auth_subject: string;
    app_user_id: string;
    project_id: string | null;
    contract_type: PartnerFinanceContractTypeFilter;
    month: string | null;
    period_id?: string | null;
    from_date?: string | null;
    to_date?: string | null;
    category: PartnerFinanceTransactionCategoryFilter;
    due_status?: PartnerFinanceDueStatus | null;
    page: number;
    page_size: number;
  }): Promise<PartnerRepoOutcome<PartnerFinanceTransactionsPage>>;
  getMonthlyReport(input: {
    auth_subject: string;
    app_user_id: string;
    month: string | null;
    period_id?: string | null;
    from_date?: string | null;
    to_date?: string | null;
    project_id: string | null;
    contract_type: PartnerFinanceContractTypeFilter;
  }): Promise<PartnerRepoOutcome<PartnerFinanceMonthlyReport>>;
};

function createServiceRoleRpc(): PartnerRpc {
  const client = import("../supabase/server").then(({ createServiceSupabaseClient }) =>
    createServiceSupabaseClient(),
  );
  return async (name, args) => (await client).rpc(name, args);
}

export function classifyPartnerFinanceRpcError(error: {
  code?: string;
  message?: string;
}): PartnerErrorCode {
  const msg = typeof error.message === "string" ? error.message : "";
  if (
    msg.includes("PARTNER_PORTAL_FORBIDDEN") ||
    msg.includes("VENDOR_FINANCE_ACCESS_DENIED") ||
    msg.includes("VENDOR_FINANCE_RECORD_DENIED") ||
    msg.includes("VENDOR_FINANCE_RECONCILE_DENIED") ||
    msg.includes("VENDOR_FINANCE_ADMIN_DENIED")
  ) {
    return "PARTNER_FORBIDDEN";
  }
  if (
    msg.includes("VENDOR_FINANCE_VENDOR_NOT_FOUND") ||
    msg.includes("PARTNER_VENDOR_NOT_FOUND") ||
    msg.includes("FINANCE_PERIOD_NOT_FOUND")
  ) {
    return "PARTNER_NOT_FOUND";
  }
  if (
    msg.includes("PARTNER_INVALID") ||
    msg.includes("VENDOR_FINANCE_INVALID_") ||
    msg.includes("VENDOR_FINANCE_MONTH_") ||
    msg.includes("VENDOR_FINANCE_DATE_INVALID") ||
    msg.includes("VENDOR_FINANCE_AMOUNT_")
  ) {
    return "PARTNER_INVALID";
  }
  return classifyPartnerRpcError(error);
}

export function createPartnerFinanceRepository(
  rpc?: PartnerRpc,
): PartnerFinanceRepository {
  let resolvedRpc = rpc;
  const callRpc: PartnerRpc = async (name, args) => {
    resolvedRpc ??= createServiceRoleRpc();
    return resolvedRpc(name, args);
  };

  async function call<T>(
    rpcName: string,
    args: Record<string, unknown>,
    project: (data: unknown) => T | null,
  ): Promise<PartnerRepoOutcome<T>> {
    try {
      const { data, error } = await callRpc(rpcName, args);
      if (error) {
        return { ok: false, code: classifyPartnerFinanceRpcError(error) };
      }
      const projected = project(data);
      if (projected === null) {
        return { ok: false, code: "PARTNER_UNAVAILABLE" };
      }
      return { ok: true, data: projected };
    } catch {
      console.error(`[partner-finance] RPC ${rpcName} failed`);
      return { ok: false, code: "PARTNER_UNAVAILABLE" };
    }
  }

  return {
    getOverview(input) {
      return call(
        "partner_vendor_finance_overview",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_project_id: input.project_id,
          p_contract_type: input.contract_type,
          p_period_mode: input.period_mode ?? null,
          p_period_id: input.period_id ?? null,
          p_month: input.month ?? null,
          p_from_date: input.from_date ?? null,
          p_to_date: input.to_date ?? null,
        },
        projectPartnerFinanceOverview,
      );
    },
    listTransactions(input) {
      return call(
        "partner_vendor_finance_list_transactions",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_project_id: input.project_id,
          p_contract_type: input.contract_type,
          p_month: input.month,
          p_transaction_category: input.category,
          p_page: input.page,
          p_page_size: input.page_size,
          p_period_id: input.period_id ?? null,
          p_from_date: input.from_date ?? null,
          p_to_date: input.to_date ?? null,
          p_due_status: input.due_status ?? null,
        },
        projectPartnerFinanceTransactions,
      );
    },
    getMonthlyReport(input) {
      return call(
        "partner_vendor_finance_monthly_report",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_month: input.month,
          p_project_id: input.project_id,
          p_contract_type: input.contract_type,
          p_period_id: input.period_id ?? null,
          p_from_date: input.from_date ?? null,
          p_to_date: input.to_date ?? null,
        },
        projectPartnerFinanceMonthlyReport,
      );
    },
  };
}
