import type { OrgBrandingIdentity } from "../appearance/contract.ts";
import type {
  WorkdayMatchTier,
  WorkdayParseIssue,
  WorkdayReconPeriod,
  WorkdayReconPolicy,
  WorkdayScenarioCode,
} from "./contract.ts";
import {
  buildPartnerExportDownloadHeaders,
  buildPartnerReconciliationExportXlsx,
  partnerExportFilename,
  type PartnerExportRow,
} from "./partner-export-xlsx.ts";
import {
  evaluateWorkdayReconciliation,
  type ReconAttendanceRecord,
  type ReconBatchContext,
  type ReconBiWorkerInput,
  type ReconEvaluationResult,
  type ReconPayrollRowInput,
} from "./recon-engine.ts";

export type ReconServiceBatchStatusInput = {
  batch_id?: string | null;
  revision?: number | null;
  status?: ReconBatchContext["status"] | string | null;
  is_stale?: boolean | null;
  file_error_code?: "FILE-02" | "FILE-03" | null;
  file_audit_flags?: readonly WorkdayScenarioCode[];
  unmapped_company_count?: number;
  unmapped_recruiter_count?: number;
} | null;

export type ReconServicePartnerRowInput = {
  row_index?: number;
  project_id?: string | null;
  company_raw?: string | null;
  worker_name_raw?: string | null;
  worker_name_clean?: string | null;
  factory_worker_code_raw?: string | null;
  team_leader_raw?: string | null;
  duplicate_marker?: string | null;
  has_extracted_cccd?: boolean;
  join_date?: string | null;
  leave_date?: string | null;
  is_currently_working?: boolean;
  prev_month_workdays?: number | string | null;
  hc_workdays?: number | string | null;
  cn_workdays?: number | string | null;
  holiday_workdays?: number | string | null;
  total_workdays?: number | string | null;
  total_hours?: number | string | null;
  recruiter_raw?: string | null;
  resolved_recruiter_user_id?: string | null;
  recruiter_pool_code?: "SYSTEM_POOL" | null;
  note_raw?: string | null;
  resolved_worker_id?: string | null;
  match_tier?: WorkdayMatchTier | string | null;
  match_score?: number | string | null;
  has_cccd_name_mismatch?: boolean;
  matched_via_temporary_loan?: boolean;
  disambiguated_by_recruiter?: boolean;
  parse_issues?: readonly WorkdayParseIssue[];
};

export type ReconServiceBiWorkerInput = {
  worker_id: string;
  worker_code?: string | null;
  full_name?: string | null;
  project_id: string;
  labor_type?: string | null;
  join_date?: string | null;
  leave_date?: string | null;
  episode_type?: string | null;
  episode_count_in_period?: number;
  recruiter_user_id?: string | null;
  episodes?: ReadonlyArray<{
    project_id?: string | null;
    assignment_kind?: string | null;
    join_date?: string | null;
    leave_date?: string | null;
  }>;
  attendance_dates?: readonly string[];
  attendance_records?: readonly ReconAttendanceRecord[];
};

export type BuildItemReconEvaluationInput = {
  requesterChannel?: "STAFF" | "WORKER";
  period: Pick<WorkdayReconPeriod, "period_code" | "default_start_date" | "default_end_date">;
  policy: WorkdayReconPolicy | null;
  batchStatus: ReconServiceBatchStatusInput;
  partnerRows: readonly ReconServicePartnerRowInput[];
  biWorker: ReconServiceBiWorkerInput;
  compensationAmountVnd?: number | null;
  dailyRateVnd?: number | null;
};

export type BuiltItemReconEvaluation = {
  evaluation: ReconEvaluationResult;
  engine_result_json: Record<string, unknown>;
  policy_snapshot_json: Record<string, unknown>;
};

function toNullableNumber(val: number | string | null | undefined): number | null {
  if (val === null || val === undefined || val === "") return null;
  const n = typeof val === "number" ? val : Number(val);
  return Number.isFinite(n) ? n : null;
}

function normalizePartnerRow(
  row: ReconServicePartnerRowInput,
  fallbackIndex: number,
  workerId: string,
  projectId: string,
): ReconPayrollRowInput {
  const rawTier = String(row.match_tier ?? "UNMATCHED").toUpperCase();
  const matchTier: WorkdayMatchTier =
    rawTier === "AUTO_DETERMINISTIC" ||
    rawTier === "AI_SUGGESTED" ||
    rawTier === "CONFIRMED_MANUAL" ||
    rawTier === "AMBIGUOUS"
      ? rawTier
      : "UNMATCHED";

  return {
    row_index: row.row_index ?? fallbackIndex + 1,
    project_id: row.project_id ?? projectId,
    company_raw: row.company_raw ?? "",
    worker_name_clean: row.worker_name_clean ?? row.worker_name_raw ?? "",
    factory_worker_code_raw: row.factory_worker_code_raw ?? null,
    team_leader_raw: row.team_leader_raw ?? null,
    duplicate_marker: row.duplicate_marker ?? null,
    has_embedded_cccd: Boolean(row.has_extracted_cccd),
    join_date: row.join_date ?? null,
    leave_date: row.leave_date ?? null,
    is_currently_working: row.is_currently_working ?? row.leave_date === null,
    prev_month_workdays: toNullableNumber(row.prev_month_workdays),
    hc_workdays: toNullableNumber(row.hc_workdays),
    cn_workdays: toNullableNumber(row.cn_workdays),
    holiday_workdays: toNullableNumber(row.holiday_workdays),
    total_workdays: toNullableNumber(row.total_workdays),
    total_hours: toNullableNumber(row.total_hours),
    recruiter_raw: row.recruiter_raw ?? undefined,
    resolved_recruiter_user_id: row.resolved_recruiter_user_id ?? null,
    recruiter_pool_code: row.recruiter_pool_code ?? null,
    note_raw: row.note_raw ?? undefined,
    resolved_worker_id:
      row.resolved_worker_id !== undefined
        ? row.resolved_worker_id
        : matchTier === "AUTO_DETERMINISTIC" || matchTier === "CONFIRMED_MANUAL"
          ? workerId
          : null,
    match_tier: matchTier,
    match_score: toNullableNumber(row.match_score) ?? undefined,
    has_cccd_name_mismatch: row.has_cccd_name_mismatch,
    matched_via_temporary_loan: row.matched_via_temporary_loan,
    disambiguated_by_recruiter: row.disambiguated_by_recruiter,
    parse_issues: row.parse_issues ?? [],
  };
}

function normalizeBiWorker(input: ReconServiceBiWorkerInput): ReconBiWorkerInput {
  const projectEpisodes = (input.episodes ?? []).filter(
    (ep) => !ep.project_id || ep.project_id === input.project_id,
  );
  const primaryEp = projectEpisodes[0] ?? input.episodes?.[0];
  const attendanceRecords: ReconAttendanceRecord[] =
    input.attendance_records && input.attendance_records.length > 0
      ? [...input.attendance_records]
      : (input.attendance_dates ?? []).map((work_date) => ({
          work_date,
          shift_kind: "HC",
          workdays_value: 1,
          project_id: input.project_id,
        }));

  return {
    worker_id: input.worker_id,
    worker_code: input.worker_code ?? "",
    full_name: input.full_name ?? "",
    project_id: input.project_id,
    labor_type: input.labor_type ?? null,
    join_date: input.join_date ?? primaryEp?.join_date ?? null,
    leave_date: input.leave_date !== undefined ? input.leave_date : (primaryEp?.leave_date ?? null),
    episode_type:
      input.episode_type ??
      (projectEpisodes.some((e) => e.assignment_kind === "TEMPORARY_LOAN")
        ? "TEMPORARY_LOAN"
        : "PRIMARY"),
    episode_count_in_period:
      input.episode_count_in_period ?? (projectEpisodes.length > 1 ? projectEpisodes.length : 1),
    recruiter_user_id: input.recruiter_user_id ?? null,
    attendance_records: attendanceRecords,
  };
}

/**
 * Evaluates a single `workday_recon_items` record against `recon-engine.ts`,
 * returning deterministic 32-scenario results, per-row detail + aggregate summary,
 * and immutable `engine_result_json` / `policy_snapshot_json` payloads for storage.
 */
export function buildItemReconEvaluation(
  input: BuildItemReconEvaluationInput,
): BuiltItemReconEvaluation {
  const biWorker = normalizeBiWorker(input.biWorker);
  const batch: ReconBatchContext | null = input.batchStatus
    ? {
        batch_id: input.batchStatus.batch_id ?? null,
        status: (input.batchStatus.status as ReconBatchContext["status"]) ?? null,
        revision: input.batchStatus.revision ?? 1,
        is_stale: Boolean(input.batchStatus.is_stale),
        file_error_code: input.batchStatus.file_error_code ?? null,
        file_audit_flags: input.batchStatus.file_audit_flags,
        unmapped_company_count: input.batchStatus.unmapped_company_count,
        unmapped_recruiter_count: input.batchStatus.unmapped_recruiter_count,
      }
    : null;

  const payrollRows = input.partnerRows.map((row, index) =>
    normalizePartnerRow(row, index, biWorker.worker_id, biWorker.project_id),
  );

  const evaluation = evaluateWorkdayReconciliation({
    requester_channel: input.requesterChannel ?? "STAFF",
    period: input.period,
    policy: input.policy,
    batch,
    payroll_rows: payrollRows,
    bi_worker: biWorker,
    compensation_amount_vnd: input.compensationAmountVnd,
    daily_rate_vnd: input.dailyRateVnd,
  });

  const engine_result_json: Record<string, unknown> = {
    outcome_code: evaluation.outcome_code,
    recommended_decision: evaluation.recommended_decision,
    scenario_codes: evaluation.scenario_codes,
    requires_bod_approval: evaluation.requires_bod_approval,
    can_expose_payroll_to_worker: evaluation.can_expose_payroll_to_worker,
    payroll_workdays: evaluation.payroll_aggregate.total_workdays,
    bi_workdays: evaluation.bi_summary.bi_effective_workdays,
    discrepancy_workdays: evaluation.discrepancy_workdays,
    recommended_compensation_vnd: evaluation.recommended_compensation_vnd,
    effective_window: evaluation.effective_window,
    bi_summary: evaluation.bi_summary,
    payroll_aggregate: evaluation.payroll_aggregate,
    row_comparisons: evaluation.row_comparisons,
    policy_checks: evaluation.policy_checks,
  };

  const policy_snapshot_json: Record<string, unknown> = input.policy
    ? {
        policy_id: input.policy.policy_id,
        project_id: input.policy.project_id,
        labor_type: input.policy.labor_type,
        version: input.policy.version,
        effective_from: input.policy.effective_from,
        effective_to: input.policy.effective_to,
        cutoff_start_day: input.policy.cutoff_start_day,
        carryover_prev_month_days: input.policy.carryover_prev_month_days,
        daily_standard_rate_vnd: input.policy.daily_standard_rate_vnd ?? null,
        rules: input.policy.rules,
      }
    : {
        policy_id: null,
        project_id: biWorker.project_id,
        version: null,
        cutoff_start_day: evaluation.effective_window.cutoff_start_day,
        carryover_prev_month_days: evaluation.effective_window.carryover_prev_month_days,
        rules: [],
      };

  return {
    evaluation,
    engine_result_json,
    policy_snapshot_json,
  };
}

export const evaluateItemComparison = buildItemReconEvaluation;

export type PartnerExportInput = {
  period_code?: string | null;
  request_code?: string | null;
  request?: { request_code?: string | null } | null;
  rows: ReadonlyArray<{
    period_code?: string | null;
    request_code?: string | null;
    project_name?: string | null;
    worker_code?: string | null;
    worker_name?: string | null;
    bi_join_date?: string | null;
    bi_leave_date?: string | null;
    payroll_workdays?: number | string | null;
    bi_workdays?: number | string | null;
    discrepancy_workdays?: number | string | null;
    scenario_codes?: readonly string[] | null;
    decision_label?: string | null;
    note?: string | null;
  }>;
};

export async function buildPartnerExportWorkbook(
  exportData: PartnerExportInput,
  branding: Partial<OrgBrandingIdentity> | null = null,
): Promise<{
  bytes: Uint8Array;
  filename: string;
  headers: Record<string, string>;
}> {
  const periodCode = exportData.period_code?.trim() || exportData.rows[0]?.period_code?.trim() || "period";
  const requestCode =
    exportData.request_code?.trim() ||
    exportData.request?.request_code?.trim() ||
    exportData.rows[0]?.request_code?.trim() ||
    undefined;

  const normalizedRows: PartnerExportRow[] = exportData.rows.map((r) => ({
    period_code: r.period_code ?? periodCode,
    request_code: r.request_code ?? requestCode ?? "",
    project_name: r.project_name ?? "",
    worker_code: r.worker_code ?? "",
    worker_name: r.worker_name ?? "",
    bi_join_date: r.bi_join_date ?? null,
    bi_leave_date: r.bi_leave_date ?? null,
    payroll_workdays: toNullableNumber(r.payroll_workdays) ?? 0,
    bi_workdays: toNullableNumber(r.bi_workdays) ?? 0,
    discrepancy_workdays: toNullableNumber(r.discrepancy_workdays) ?? 0,
    scenario_codes: Array.isArray(r.scenario_codes) ? r.scenario_codes : [],
    decision_label: r.decision_label ?? "",
    note: r.note ?? null,
  }));

  const bytes = await buildPartnerReconciliationExportXlsx(normalizedRows, branding);
  const filename = partnerExportFilename(periodCode, requestCode);
  const headers = buildPartnerExportDownloadHeaders(filename, bytes.byteLength);
  return { bytes, filename, headers };
}
