/**
 * P2.5-W03 - Repository boundary cho worker directory.
 *
 * - Goi mot RPC doc theo cau hinh Cong NLĐ, giu nguyen scope va phan trang.
 * - Khong doc table truc tiep (.from), khong goi helper/audience/assignment RPC.
 * - Actor lay tu server session mapping, khong bao gio tu client.
 * - Audience/filter/paging do RPC quyet dinh; projection o day chi xac nhan shape.
 * - Malformed/unknown response => unavailable (khong bao gio success).
 */
import "server-only";

import { projectWorkerDirectoryPage } from "./worker-directory-contract.ts";
import type { LaborType } from "../contracts/direct-entry-v1.ts";
import type {
  WorkerDirectoryIntakeConfirmationStatus,
  WorkerDirectoryPage,
  WorkerDirectoryQuery,
  WorkerDirectoryRow,
  WorkerProviderType,
} from "./worker-directory-contract.ts";
import { classifySubmissionTransitionError } from "./submission-transition-repository.ts";

type Rpc = (name: string, args: Record<string, unknown>) => Promise<{
  data: unknown;
  error: { code?: string; message?: string } | null;
}>;

type ActorRef = { auth_subject: string; app_user_id: string };

export type WorkerDirectoryOutcome<T> =
  | { ok: true; data: T }
  | { ok: false; kind: "denied" | "invalid" | "not-found" | "unavailable" };

/** Cung bang phan loai SQLSTATE voi cac read/mutation boundary khac. */
export const classifyWorkerDirectoryError = classifySubmissionTransitionError;

export const WORKER_DIRECTORY_RPC_NAMES: readonly string[] = Object.freeze([
  "direct_entry_list_workers",
  "direct_entry_list_workers_with_account_state",
  "worker_identity_get_worker_directory_by_entry",
  "worker_identity_list_workers_filtered",
]);

export type WorkerDirectoryListInput = ActorRef &
  Omit<
    WorkerDirectoryQuery,
    | "first_work_date_from"
    | "first_work_date_to"
    | "provider_type"
    | "labor_type"
    | "entry_id"
    | "worker_id"
    | "intake_confirmation_status"
    | "borrowed_id_only"
    | "has_worker_account_only"
  > & {
    first_work_date_from?: string | null;
    first_work_date_to?: string | null;
    provider_type?: WorkerProviderType | null;
    labor_type?: LaborType | null;
    entry_id?: string | null;
    worker_id?: string | null;
    intake_confirmation_status?: WorkerDirectoryIntakeConfirmationStatus | null;
    borrowed_id_only?: boolean;
    has_worker_account_only?: boolean;
  };

export type WorkerDirectoryRepository = {
  listWorkers(input: WorkerDirectoryListInput): Promise<WorkerDirectoryOutcome<WorkerDirectoryPage>>;
};

function serviceRoleRpc(): Rpc {
  const client = import("../supabase/server").then(({ createServiceSupabaseClient }) =>
    createServiceSupabaseClient()
  );
  return async (name, args) => (await client).rpc(name, args);
}

function normalizeKind(kind: "conflict" | "denied" | "invalid" | "not-found" | "unavailable") {
  return kind === "conflict" ? "unavailable" as const : kind;
}

function isMissingFilteredRpcError(
  error: { code?: string; message?: string } | null | undefined,
): boolean {
  if (!error) return false;
  const code = typeof error.code === "string" ? error.code.trim().toUpperCase() : "";
  if (code === "42883" || code === "PGRST202") return true;
  const message = typeof error.message === "string" ? error.message.toLowerCase() : "";
  return message.includes("does not exist") || message.includes("schema cache");
}

function summarizeRows(items: readonly WorkerDirectoryRow[]) {
  return {
    total_workers: items.length,
    project_count: new Set(items.map((row) => row.project_id)).size,
    recruiter_count: new Set(items.map((row) => row.recruiter_id)).size,
  };
}

function applySingleEntryDeepLinkFilters(
  page: WorkerDirectoryPage,
  input: Pick<
    WorkerDirectoryListInput,
    | "worker_id"
    | "intake_confirmation_status"
    | "employment_status"
    | "borrowed_id_only"
    | "has_worker_account_only"
  >,
): WorkerDirectoryPage {
  if (
    !input.worker_id &&
    !input.intake_confirmation_status &&
    !input.employment_status &&
    !input.borrowed_id_only &&
    !input.has_worker_account_only
  ) {
    return page;
  }
  const items = page.items.filter((row) => {
    if (input.worker_id && row.worker_id !== input.worker_id) return false;
    if (
      input.intake_confirmation_status &&
      (row.intake_confirmation_status ?? "CONFIRMED") !== input.intake_confirmation_status
    ) {
      return false;
    }
    if (input.employment_status && row.employment_status !== input.employment_status) {
      return false;
    }
    if (input.borrowed_id_only && row.is_borrowed_id !== true) {
      return false;
    }
    if (
      input.has_worker_account_only &&
      row.worker_account_state !== "EXISTS" &&
      row.worker_account_linked !== true
    ) {
      return false;
    }
    return true;
  });
  return {
    ...page,
    items,
    summary: summarizeRows(items),
  };
}

export function createWorkerDirectoryRepository(
  rpc?: Rpc,
  includeWorkerAccountState = false,
): WorkerDirectoryRepository {
  let resolvedRpc: Rpc | undefined = rpc;
  const callRpc: Rpc = async (name, args) => {
    resolvedRpc ??= serviceRoleRpc();
    return resolvedRpc(name, args);
  };
  return {
    async listWorkers(input) {
      try {
        if (input.entry_id) {
          const { data, error } = await callRpc("worker_identity_get_worker_directory_by_entry", {
            p_actor_app_user_id: input.app_user_id,
            p_scope: input.scope,
            p_entry_id: input.entry_id,
            p_project_id: input.project_id ?? null,
            p_authorization_date: null,
          });
          if (error) return { ok: false, kind: normalizeKind(classifyWorkerDirectoryError(error)) };
          if (typeof data !== "object" || data === null || Array.isArray(data)) {
            return { ok: false, kind: "unavailable" };
          }
          const raw = data as Record<string, unknown>;
          const rawPageSize = raw.page_size;
          if (
            rawPageSize !== 1 &&
            rawPageSize !== input.page_size
          ) {
            return { ok: false, kind: "unavailable" };
          }
          if (
            raw.has_more !== false ||
            raw.next_cursor !== null ||
            !Array.isArray(raw.items) ||
            raw.items.length > 1
          ) {
            return { ok: false, kind: "unavailable" };
          }
          const normalized = projectWorkerDirectoryPage(
            { ...raw, page_size: input.page_size },
            { scope: input.scope, page_size: input.page_size },
          );
          if (!normalized) return { ok: false, kind: "unavailable" };
          return { ok: true, data: applySingleEntryDeepLinkFilters(normalized, input) };
        }

        const primaryRes = await callRpc("worker_identity_list_workers_filtered", {
          p_actor_app_user_id: input.app_user_id,
          p_scope: input.scope,
          p_worker_id: input.worker_id ?? null,
          p_intake_confirmation_status: input.intake_confirmation_status ?? null,
          p_project_id: input.project_id,
          p_search: input.search,
          p_page_size: input.page_size,
          p_authorization_date: null,
          p_recruiter_id: input.recruiter_id,
          p_employment_status: input.employment_status,
          p_cursor: input.cursor,
          p_first_work_date_from: input.first_work_date_from ?? null,
          p_first_work_date_to: input.first_work_date_to ?? null,
          p_provider_type: input.provider_type ?? null,
          p_labor_type: input.labor_type ?? null,
          p_include_worker_account_state: includeWorkerAccountState,
          ...(input.borrowed_id_only === true ? { p_borrowed_id_only: true } : {}),
          ...(input.has_worker_account_only === true ? { p_has_worker_account_only: true } : {}),
        });
        let resolvedRes = primaryRes;
        if (
          primaryRes.error &&
          !input.worker_id &&
          !input.intake_confirmation_status &&
          !input.borrowed_id_only &&
          !input.has_worker_account_only &&
          isMissingFilteredRpcError(primaryRes.error)
        ) {
          const legacyRpcName = includeWorkerAccountState
            ? "direct_entry_list_workers_with_account_state"
            : "direct_entry_list_workers";
          resolvedRes = await callRpc(legacyRpcName, {
            p_auth_subject: input.auth_subject,
            p_app_user_id: input.app_user_id,
            p_scope: input.scope,
            p_project_id: input.project_id,
            p_recruiter_id: input.recruiter_id,
            p_employment_status: input.employment_status,
            p_search: input.search,
            p_cursor: input.cursor,
            p_page_size: input.page_size,
            p_first_work_date_from: input.first_work_date_from ?? null,
            p_first_work_date_to: input.first_work_date_to ?? null,
            p_provider_type: input.provider_type ?? null,
            p_labor_type: input.labor_type ?? null,
          });
        }
        if (resolvedRes.error) {
          return { ok: false, kind: normalizeKind(classifyWorkerDirectoryError(resolvedRes.error)) };
        }
        const page = projectWorkerDirectoryPage(resolvedRes.data, {
          scope: input.scope,
          page_size: input.page_size,
        });
        return page ? { ok: true, data: page } : { ok: false, kind: "unavailable" };
      } catch {
        console.error("[direct-entry] worker directory RPC failed");
        return { ok: false, kind: "unavailable" };
      }
    },
  };
}
