import "server-only";

import { createServiceSupabaseClient } from "../supabase/server.ts";
import type {
  PayrollCompanyAlias,
  PayrollRecruiterAlias,
  WorkdayActorAccess,
  WorkdayErrorCode,
  WorkdayFinalizeBatchResult,
  WorkdayImportBatch,
  WorkdayImportRowRecord,
  WorkdayMatchingContext,
  WorkdayPayslipBatch,
  WorkdayPayslipBatchDetailResult,
  WorkdayPayslipEvidenceContext,
  WorkdayPayslipFrameResult,
  WorkdayPayslipMarkPaidResult,
  WorkdayPayslipPublishResult,
  WorkdayPayslipRowRecord,
  WorkdayProjectCycleSummary,
  WorkdayProjectCyclesResult,
  WorkdayReconPeriod,
  WorkdayReconPolicy,
  WorkdayReconPolicyRule,
  WorkdayRowListResult,
  WorkdayWorkerSearchResult,
} from "./contract.ts";

export type WorkdayActorRef = {
  auth_subject: string;
  app_user_id: string;
};

export type WorkdayRpc = (
  name: string,
  args: Record<string, unknown>,
) => Promise<{
  data: unknown;
  error: { code?: string | null; message?: string | null; details?: string | null } | null;
}>;

export type WorkdayOutcome<T> =
  | { ok: true; data: T }
  | { ok: false; code: WorkdayErrorCode };

export type UpsertPeriodInput = {
  period_id?: string | null;
  period_code?: string | null;
  label?: string | null;
  default_start_date?: string | null;
  default_end_date?: string | null;
  status?: "OPEN" | "CLOSED";
};

export type UpsertCompanyAliasInput = {
  alias_id?: string | null;
  raw_alias: string;
  normalized_alias?: string | null;
  project_id: string;
  active?: boolean;
};

export type UpsertRecruiterAliasInput = {
  alias_id?: string | null;
  raw_alias: string;
  normalized_alias?: string | null;
  target_app_user_id?: string | null;
  recruiter_id?: string | null;
  pool_code?: "SYSTEM_POOL" | null;
  active?: boolean;
};

export type CreatePolicyVersionInput = {
  project_id: string;
  labor_type: "TEMPORARY" | "PERMANENT" | "ALL";
  effective_from: string;
  effective_to?: string | null;
  cutoff_start_day?: number;
  carryover_prev_month_days?: number;
  daily_standard_rate_vnd?: number | null;
  rules: readonly WorkdayReconPolicyRule[];
};

export type CreateBatchInput = {
  period_id: string;
  file_name: string;
  file_sha256: string;
  r2_object_key: string;
  file_size_bytes: number;
  schema_version?: "schema_v1";
  summary_json: Record<string, unknown>;
  rows: ReadonlyArray<Record<string, unknown>>;
};

export type ListRowsInput = {
  batch_id: string;
  project_id?: string | null;
  match_tier?: string | null;
  search?: string | null;
  limit?: number;
  offset?: number;
};

export type CreatePayslipBatchInput = {
  period_id: string;
  project_id: string;
  source_workday_batch_id?: string | null;
  file_name: string;
  file_sha256: string;
  r2_object_key: string;
  file_size_bytes: number;
  rows: ReadonlyArray<Record<string, unknown>>;
};

export type MarkPayslipBatchPaidInput = {
  payslip_batch_id: string;
  payment_evidence_r2_key?: string | null;
  payment_evidence_file_name?: string | null;
  payment_evidence_mime_type?: string | null;
  payment_evidence_byte_size?: number | null;
  payment_evidence_sha256?: string | null;
  payment_note?: string | null;
};

export type WorkdayPayrollRepository = {
  getActorAccess(actor: WorkdayActorRef): Promise<WorkdayOutcome<WorkdayActorAccess>>;
  listPeriods(
    input: WorkdayActorRef & { status?: "OPEN" | "CLOSED" | null },
  ): Promise<WorkdayOutcome<WorkdayReconPeriod[]>>;
  upsertPeriod(
    input: WorkdayActorRef & UpsertPeriodInput,
  ): Promise<WorkdayOutcome<WorkdayReconPeriod>>;
  listCompanyAliases(
    input: WorkdayActorRef & { include_inactive?: boolean },
  ): Promise<WorkdayOutcome<PayrollCompanyAlias[]>>;
  upsertCompanyAlias(
    input: WorkdayActorRef & UpsertCompanyAliasInput,
  ): Promise<WorkdayOutcome<PayrollCompanyAlias>>;
  deleteCompanyAlias(
    input: WorkdayActorRef & { alias_id: string },
  ): Promise<WorkdayOutcome<{ deleted: boolean; alias_id: string }>>;
  listRecruiterAliases(
    input: WorkdayActorRef & { include_inactive?: boolean },
  ): Promise<WorkdayOutcome<PayrollRecruiterAlias[]>>;
  upsertRecruiterAlias(
    input: WorkdayActorRef & UpsertRecruiterAliasInput,
  ): Promise<WorkdayOutcome<PayrollRecruiterAlias>>;
  deleteRecruiterAlias(
    input: WorkdayActorRef & { alias_id: string },
  ): Promise<WorkdayOutcome<{ deleted: boolean; alias_id: string }>>;
  listPolicies(
    input: WorkdayActorRef & { project_id?: string | null; active_only?: boolean },
  ): Promise<WorkdayOutcome<WorkdayReconPolicy[]>>;
  createPolicyVersion(
    input: WorkdayActorRef & CreatePolicyVersionInput,
  ): Promise<WorkdayOutcome<WorkdayReconPolicy>>;
  listBatches(
    input: WorkdayActorRef & { period_id?: string | null },
  ): Promise<WorkdayOutcome<WorkdayImportBatch[]>>;
  getBatch(
    input: WorkdayActorRef & { batch_id: string },
  ): Promise<WorkdayOutcome<{ batch: WorkdayImportBatch; period: WorkdayReconPeriod }>>;
  createBatch(
    input: WorkdayActorRef & CreateBatchInput,
  ): Promise<WorkdayOutcome<WorkdayImportBatch>>;
  rematchBatch(
    input: WorkdayActorRef & {
      batch_id: string;
      row_updates: ReadonlyArray<Record<string, unknown>>;
    },
  ): Promise<WorkdayOutcome<WorkdayImportBatch>>;
  publishBatch(
    input: WorkdayActorRef & { batch_id: string },
  ): Promise<
    WorkdayOutcome<{
      batch: WorkdayImportBatch;
      stale_batch_count: number;
      stale_item_count?: number;
      stale_kpi_snapshot_count?: number;
      cycle?: WorkdayProjectCycleSummary | null;
    }>
  >;
  rejectBatch(
    input: WorkdayActorRef & { batch_id: string; reason: string },
  ): Promise<WorkdayOutcome<WorkdayImportBatch>>;
  finalizeWorkdayBatch(
    input: WorkdayActorRef & { batch_id: string; force_before_deadline?: boolean },
  ): Promise<WorkdayOutcome<WorkdayFinalizeBatchResult>>;
  listProjectCycles(
    input: WorkdayActorRef & { period_id: string; project_id?: string | null },
  ): Promise<WorkdayOutcome<WorkdayProjectCyclesResult>>;
  getPayslipFrame?(
    input: WorkdayActorRef & { period_id: string; project_id: string },
  ): Promise<WorkdayOutcome<WorkdayPayslipFrameResult>>;
  createPayslipBatch?(
    input: WorkdayActorRef & CreatePayslipBatchInput,
  ): Promise<WorkdayOutcome<{ batch: WorkdayPayslipBatch; rows: WorkdayPayslipRowRecord[] }>>;
  listPayslipBatches?(
    input: WorkdayActorRef & { period_id?: string | null; project_id?: string | null },
  ): Promise<WorkdayOutcome<WorkdayPayslipBatch[]>>;
  getPayslipBatch?(
    input: WorkdayActorRef & { payslip_batch_id: string },
  ): Promise<WorkdayOutcome<WorkdayPayslipBatchDetailResult>>;
  publishPayslipBatch?(
    input: WorkdayActorRef & { payslip_batch_id: string },
  ): Promise<WorkdayOutcome<WorkdayPayslipPublishResult>>;
  rejectPayslipBatch?(
    input: WorkdayActorRef & { payslip_batch_id: string; reason: string },
  ): Promise<WorkdayOutcome<WorkdayPayslipBatch>>;
  markPayslipBatchPaid?(
    input: WorkdayActorRef & MarkPayslipBatchPaidInput,
  ): Promise<WorkdayOutcome<WorkdayPayslipMarkPaidResult>>;
  getPayslipEvidenceContext?(
    input: WorkdayActorRef & { payslip_batch_id: string },
  ): Promise<WorkdayOutcome<WorkdayPayslipEvidenceContext>>;
  getMatchingContext(
    input: WorkdayActorRef & { period_id: string; project_ids?: string[] | null },
  ): Promise<WorkdayOutcome<WorkdayMatchingContext>>;
  listRows(
    input: WorkdayActorRef & ListRowsInput,
  ): Promise<WorkdayOutcome<WorkdayRowListResult>>;
  confirmRowMatch(
    input: WorkdayActorRef & { row_id: string; worker_id: string },
  ): Promise<WorkdayOutcome<{ row: Partial<WorkdayImportRowRecord>; batch: WorkdayImportBatch }>>;
  searchWorkers(
    input: WorkdayActorRef & { project_id: string; search?: string | null; limit?: number },
  ): Promise<WorkdayOutcome<WorkdayWorkerSearchResult>>;
};

const MESSAGE_TOKENS: ReadonlyArray<readonly [string, WorkdayErrorCode]> = [
  ["WORKDAY_DISBURSE_FORBIDDEN", "WORKDAY_DISBURSE_FORBIDDEN"],
  ["WORKDAY_CROSS_PROJECT_ROW_FORBIDDEN", "WORKDAY_CROSS_PROJECT_ROW_FORBIDDEN"],
  ["WORKDAY_FORBIDDEN", "WORKDAY_FORBIDDEN"],
  ["APPROVAL_FORBIDDEN", "WORKDAY_FORBIDDEN"],
  ["Direct entry actor mapping", "ACTOR_NOT_AVAILABLE"],
  ["ACTOR_NOT_AVAILABLE", "ACTOR_NOT_AVAILABLE"],
  ["WORKDAY_POLICY_IMMUTABLE", "WORKDAY_POLICY_IMMUTABLE"],
  ["WORKDAY_INVALID_POLICY", "WORKDAY_INVALID_POLICY"],
  ["WORKDAY_INVALID_QUERY", "WORKDAY_INVALID_QUERY"],
  ["WORKDAY_PERIOD_CLOSED", "WORKDAY_PERIOD_CLOSED"],
  ["WORKDAY_PERIOD_NOT_FOUND", "WORKDAY_PERIOD_NOT_FOUND"],
  ["WORKDAY_PROJECT_NOT_FOUND", "WORKDAY_PROJECT_NOT_FOUND"],
  ["WORKDAY_ALIAS_NOT_FOUND", "WORKDAY_ALIAS_NOT_FOUND"],
  ["WORKDAY_PAYSLIP_BATCH_NOT_FOUND", "WORKDAY_PAYSLIP_BATCH_NOT_FOUND"],
  ["WORKDAY_PAYSLIP_NOT_PUBLISHED", "WORKDAY_PAYSLIP_NOT_PUBLISHED"],
  ["WORKDAY_PAYSLIP_ALREADY_PAID", "WORKDAY_PAYSLIP_ALREADY_PAID"],
  ["WORKDAY_PAYSLIP_STALE", "WORKDAY_PAYSLIP_STALE"],
  ["WORKDAY_EVIDENCE_NOT_FOUND", "WORKDAY_EVIDENCE_NOT_FOUND"],
  ["WORKDAY_BATCH_NOT_FOUND", "WORKDAY_BATCH_NOT_FOUND"],
  ["WORKDAY_BATCH_NOT_PUBLISHED", "WORKDAY_BATCH_NOT_PUBLISHED"],
  ["WORKDAY_BATCH_STALE", "WORKDAY_BATCH_STALE"],
  ["WORKDAY_BATCH_REJECTED", "WORKDAY_BATCH_REJECTED"],
  ["WORKDAY_BATCH_ALREADY_PUBLISHED", "WORKDAY_BATCH_ALREADY_PUBLISHED"],
  ["WORKDAY_BATCH_ALREADY_FINALIZED", "WORKDAY_BATCH_ALREADY_FINALIZED"],
  ["WORKDAY_CHECK_WINDOW_ACTIVE", "WORKDAY_CHECK_WINDOW_ACTIVE"],
  ["WORKDAY_ROW_NOT_FOUND", "WORKDAY_ROW_NOT_FOUND"],
  ["WORKDAY_ROW_DISPUTED", "WORKDAY_ROW_DISPUTED"],
  ["WORKDAY_CHECK_FINALIZED", "WORKDAY_CHECK_FINALIZED"],
  ["WORKDAY_WORKER_NOT_FOUND", "WORKDAY_WORKER_NOT_FOUND"],
  ["WORKDAY_INVALID_INPUT", "WORKDAY_INVALID_INPUT"],
];

export function classifyWorkdayError(
  error: { code?: string | null; message?: string | null } | null | undefined,
): WorkdayErrorCode {
  if (!error || typeof error !== "object") return "WORKDAY_UNAVAILABLE";

  const msg = typeof error.message === "string" ? error.message.trim() : "";
  if (msg.length > 0) {
    for (const [token, code] of MESSAGE_TOKENS) {
      if (msg.includes(token)) return code;
    }
  }

  const sqlstate = typeof error.code === "string" ? error.code.trim() : "";
  if (sqlstate === "42501") return "WORKDAY_FORBIDDEN";
  if (sqlstate === "55000") return "WORKDAY_POLICY_IMMUTABLE";
  if (sqlstate === "22023" || sqlstate === "22P02" || sqlstate === "23514" || sqlstate === "23503") {
    return "WORKDAY_INVALID_INPUT";
  }

  return "WORKDAY_UNAVAILABLE";
}

function serviceRoleRpc(): WorkdayRpc {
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

function asObject(val: unknown): Record<string, unknown> {
  return val && typeof val === "object" && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : {};
}

export function createWorkdayPayrollRepository(
  rpc: WorkdayRpc = serviceRoleRpc(),
): WorkdayPayrollRepository {
  async function invoke<T>(
    name: string,
    args: Record<string, unknown>,
    project: (data: unknown) => T,
  ): Promise<WorkdayOutcome<T>> {
    try {
      const { data, error } = await rpc(name, args);
      if (error) {
        return { ok: false, code: classifyWorkdayError(error) };
      }
      return { ok: true, data: project(data) };
    } catch {
      return { ok: false, code: "WORKDAY_UNAVAILABLE" };
    }
  }

  return {
    getActorAccess(actor) {
      return invoke(
        "workday_payroll_get_actor_access_v1",
        { p_auth_subject: actor.auth_subject, p_app_user_id: actor.app_user_id },
        (d) => d as WorkdayActorAccess,
      );
    },

    listPeriods(input) {
      return invoke(
        "workday_payroll_list_periods_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_status: input.status ?? null,
        },
        (d) => (asObject(d).periods as WorkdayReconPeriod[]) ?? [],
      );
    },

    upsertPeriod(input) {
      return invoke(
        "workday_payroll_upsert_period_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_period_id: input.period_id ?? null,
          p_period_code: input.period_code ?? null,
          p_label: input.label ?? null,
          p_default_start_date: input.default_start_date ?? null,
          p_default_end_date: input.default_end_date ?? null,
          p_status: input.status ?? "OPEN",
        },
        (d) => asObject(d).period as WorkdayReconPeriod,
      );
    },

    listCompanyAliases(input) {
      return invoke(
        "workday_payroll_list_company_aliases_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_include_inactive: Boolean(input.include_inactive),
        },
        (d) => (asObject(d).aliases as PayrollCompanyAlias[]) ?? [],
      );
    },

    upsertCompanyAlias(input) {
      return invoke(
        "workday_payroll_upsert_company_alias_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_alias_id: input.alias_id ?? null,
          p_raw_alias: input.raw_alias,
          p_normalized_alias: input.normalized_alias ?? null,
          p_project_id: input.project_id,
          p_active: input.active ?? true,
        },
        (d) => asObject(d).alias as PayrollCompanyAlias,
      );
    },

    deleteCompanyAlias(input) {
      return invoke(
        "workday_payroll_delete_company_alias_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_alias_id: input.alias_id,
        },
        (d) => d as { deleted: boolean; alias_id: string },
      );
    },

    listRecruiterAliases(input) {
      return invoke(
        "workday_payroll_list_recruiter_aliases_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_include_inactive: Boolean(input.include_inactive),
        },
        (d) => (asObject(d).aliases as PayrollRecruiterAlias[]) ?? [],
      );
    },

    upsertRecruiterAlias(input) {
      return invoke(
        "workday_payroll_upsert_recruiter_alias_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_alias_id: input.alias_id ?? null,
          p_raw_alias: input.raw_alias,
          p_normalized_alias: input.normalized_alias ?? null,
          p_target_app_user_id: input.target_app_user_id ?? null,
          p_recruiter_id: input.recruiter_id ?? null,
          p_pool_code: input.pool_code ?? null,
          p_active: input.active ?? true,
        },
        (d) => asObject(d).alias as PayrollRecruiterAlias,
      );
    },

    deleteRecruiterAlias(input) {
      return invoke(
        "workday_payroll_delete_recruiter_alias_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_alias_id: input.alias_id,
        },
        (d) => d as { deleted: boolean; alias_id: string },
      );
    },

    listPolicies(input) {
      return invoke(
        "workday_payroll_list_policies_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_project_id: input.project_id ?? null,
          p_active_only: input.active_only ?? true,
        },
        (d) => (asObject(d).policies as WorkdayReconPolicy[]) ?? [],
      );
    },

    createPolicyVersion(input) {
      return invoke(
        "workday_payroll_create_policy_version_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_project_id: input.project_id,
          p_labor_type: input.labor_type,
          p_effective_from: input.effective_from,
          p_effective_to: input.effective_to ?? null,
          p_cutoff_start_day: input.cutoff_start_day ?? 1,
          p_carryover_prev_month_days: input.carryover_prev_month_days ?? 0,
          p_daily_standard_rate_vnd: input.daily_standard_rate_vnd ?? null,
          p_rules: input.rules,
        },
        (d) => asObject(d).policy as WorkdayReconPolicy,
      );
    },

    listBatches(input) {
      return invoke(
        "workday_payroll_list_batches_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_period_id: input.period_id ?? null,
        },
        (d) => (asObject(d).batches as WorkdayImportBatch[]) ?? [],
      );
    },

    getBatch(input) {
      return invoke(
        "workday_payroll_get_batch_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_batch_id: input.batch_id,
        },
        (d) => d as { batch: WorkdayImportBatch; period: WorkdayReconPeriod },
      );
    },

    createBatch(input) {
      return invoke(
        "workday_payroll_create_batch_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_period_id: input.period_id,
          p_file_name: input.file_name,
          p_file_sha256: input.file_sha256,
          p_r2_object_key: input.r2_object_key,
          p_file_size_bytes: input.file_size_bytes,
          p_schema_version: input.schema_version ?? "schema_v1",
          p_summary_json: input.summary_json,
          p_rows: input.rows,
        },
        (d) => asObject(d).batch as WorkdayImportBatch,
      );
    },

    rematchBatch(input) {
      return invoke(
        "workday_payroll_rematch_batch_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_batch_id: input.batch_id,
          p_row_updates: input.row_updates,
        },
        (d) => asObject(d).batch as WorkdayImportBatch,
      );
    },

    publishBatch(input) {
      return invoke(
        "workday_payroll_publish_batch_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_batch_id: input.batch_id,
        },
        (d) =>
          d as {
            batch: WorkdayImportBatch;
            stale_batch_count: number;
            stale_item_count?: number;
            stale_kpi_snapshot_count?: number;
            cycle?: WorkdayProjectCycleSummary | null;
          },
      );
    },

    rejectBatch(input) {
      return invoke(
        "workday_payroll_reject_batch_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_batch_id: input.batch_id,
          p_reason: input.reason,
        },
        (d) => asObject(d).batch as WorkdayImportBatch,
      );
    },

    finalizeWorkdayBatch(input) {
      return invoke(
        "workday_payroll_finalize_workday_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_batch_id: input.batch_id,
          p_force_before_deadline: Boolean(input.force_before_deadline),
        },
        (d) => d as WorkdayFinalizeBatchResult,
      );
    },

    listProjectCycles(input) {
      return invoke(
        "workday_payroll_list_project_cycles_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_period_id: input.period_id,
          p_project_id: input.project_id ?? null,
        },
        (d) => d as WorkdayProjectCyclesResult,
      );
    },

    getPayslipFrame(input) {
      return invoke(
        "workday_payroll_get_payslip_frame_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_period_id: input.period_id,
          p_project_id: input.project_id,
        },
        (d) => d as WorkdayPayslipFrameResult,
      );
    },

    createPayslipBatch(input) {
      return invoke(
        "workday_payroll_create_payslip_batch_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_period_id: input.period_id,
          p_project_id: input.project_id,
          p_source_workday_batch_id: input.source_workday_batch_id ?? null,
          p_file_name: input.file_name,
          p_file_sha256: input.file_sha256,
          p_r2_object_key: input.r2_object_key,
          p_file_size_bytes: input.file_size_bytes,
          p_rows: input.rows,
        },
        (d) => d as { batch: WorkdayPayslipBatch; rows: WorkdayPayslipRowRecord[] },
      );
    },

    listPayslipBatches(input) {
      return invoke(
        "workday_payroll_list_payslip_batches_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_period_id: input.period_id ?? null,
          p_project_id: input.project_id ?? null,
        },
        (d) => (asObject(d).batches as WorkdayPayslipBatch[]) ?? [],
      );
    },

    getPayslipBatch(input) {
      return invoke(
        "workday_payroll_get_payslip_batch_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_payslip_batch_id: input.payslip_batch_id,
        },
        (d) => d as WorkdayPayslipBatchDetailResult,
      );
    },

    publishPayslipBatch(input) {
      return invoke(
        "workday_payroll_publish_payslip_batch_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_payslip_batch_id: input.payslip_batch_id,
        },
        (d) => d as WorkdayPayslipPublishResult,
      );
    },

    rejectPayslipBatch(input) {
      return invoke(
        "workday_payroll_reject_payslip_batch_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_payslip_batch_id: input.payslip_batch_id,
          p_reason: input.reason,
        },
        (d) => asObject(d).batch as WorkdayPayslipBatch,
      );
    },

    markPayslipBatchPaid(input) {
      return invoke(
        "workday_payroll_mark_payslip_batch_paid_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_payslip_batch_id: input.payslip_batch_id,
          p_payment_evidence_r2_key: input.payment_evidence_r2_key ?? null,
          p_payment_evidence_file_name: input.payment_evidence_file_name ?? null,
          p_payment_evidence_mime_type: input.payment_evidence_mime_type ?? null,
          p_payment_evidence_byte_size: input.payment_evidence_byte_size ?? null,
          p_payment_evidence_sha256: input.payment_evidence_sha256 ?? null,
          p_payment_note: input.payment_note ?? null,
        },
        (d) => d as WorkdayPayslipMarkPaidResult,
      );
    },

    getPayslipEvidenceContext(input) {
      return invoke(
        "workday_payroll_get_payslip_evidence_context_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_payslip_batch_id: input.payslip_batch_id,
        },
        (d) => d as WorkdayPayslipEvidenceContext,
      );
    },

    getMatchingContext(input) {
      return invoke(
        "workday_payroll_get_matching_context_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_period_id: input.period_id,
          p_project_ids: input.project_ids ?? null,
        },
        (d) => d as WorkdayMatchingContext,
      );
    },

    listRows(input) {
      return invoke(
        "workday_payroll_list_rows_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_batch_id: input.batch_id,
          p_project_id: input.project_id ?? null,
          p_match_tier: input.match_tier ?? null,
          p_search: input.search ?? null,
          p_limit: input.limit ?? 100,
          p_offset: input.offset ?? 0,
        },
        (d) => d as WorkdayRowListResult,
      );
    },

    confirmRowMatch(input) {
      return invoke(
        "workday_payroll_confirm_row_match_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_row_id: input.row_id,
          p_worker_id: input.worker_id,
        },
        (d) => d as { row: Partial<WorkdayImportRowRecord>; batch: WorkdayImportBatch },
      );
    },

    searchWorkers(input) {
      return invoke(
        "workday_payroll_search_workers_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_project_id: input.project_id,
          p_search: input.search ?? null,
          p_limit: input.limit ?? 20,
        },
        (d) => d as WorkdayWorkerSearchResult,
      );
    },
  };
}
