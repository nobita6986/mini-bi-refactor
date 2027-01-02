import "server-only";

import { createServiceSupabaseClient } from "../supabase/server.ts";
import type {
  AdvanceRecoveryDisposition,
  BackfillFactoryCodesInputItem,
  BackfillFactoryCodesResult,
  BankBackfillApplyInputItem,
  BankBackfillApplyResult,
  BankBackfillPreviewResult,
  BankPayoutListResult,
  BccOffboardingInputItem,
  BccOffboardingResult,
  BccProfileArchetype,
  BccReconciliationDiffResult,
  NegativeCarryoverDisposition,
  PaymentEvidenceAddResult,
  PaymentEvidenceContextRecord,
  PaymentEvidenceListResult,
  PaymentEvidenceRole,
  PayrollCompanyAlias,
  PayrollDeductionItemType,
  PayrollDeductionItemsListResult,
  PayrollDeductionItemsUpsertResult,
  PayrollDeductionRoutingTarget,
  PayrollRecruiterAlias,
  PayslipPayoutScope,
  PmProofReviewResult,
  ProjectBccProfile,
  ProjectCycleType,
  ProjectPayCycleConfig,
  ProjectPayPeriod,
  ProjectPayPeriodStatus,
  ProjectPayPeriodsListResult,
  ProjectPaySubperiodStatus,
  ProjectPayTrack,
  RecruiterAliasResolveResult,
  SaveNegativeCarryoverDispositionResult,
  SetAdvanceDeductPeriodResult,
  UnifiedLedgerFrameResult,
  VendorSettlementSummaryResult,
  WeeklyCandidatesListResult,
  WeeklyNominationReturnResult,
  WeeklyNominationStatus,
  WeeklyNominationSubmitResult,
  WeeklyNominationTimesheetAttachment,
  WeeklyNominationsListResult,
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
  WorkerPayrollModeSnapshotResult,
  WorkerPayrollModeSwitchResult,
  WorkerPayrollModeTransitionRecord,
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
  target_recruiter_id?: string | null;
  target_app_user_id?: string | null;
  target_vendor_id?: string | null;
  recruiter_id?: string | null;
  pool_code?: "SYSTEM_POOL" | null;
  alias_source?: "SEED_EXACT" | "MANUAL" | "IMPORT_QUICK_MAP";
  active?: boolean;
};

export type UpdateProjectPayCycleConfigInput = {
  project_id: string;
  expected_version: number;
  temp_cycle_type?: ProjectCycleType;
  temp_cycle_anchor_day?: number;
  perm_cycle_type?: ProjectCycleType;
  perm_cycle_anchor_day?: number;
  perm_fee_duration_days?: number;
  weekly_payroll_enabled?: boolean;
  weekly_holdback_workdays?: number;
  advance_allowed_weekdays?: number[] | null;
  weekly_payroll_allowed_weekdays?: number[] | null;
  reason: string;
  idempotency_key: string;
};

export type UpsertProjectPayPeriodInput = {
  project_pay_period_id?: string | null;
  project_id: string;
  labor_track: ProjectPayTrack;
  period_month: string;
  cycle_start_date?: string | null;
  cycle_end_date?: string | null;
  status?: ProjectPayPeriodStatus;
  auto_generate_subperiods?: boolean;
};

export type UpsertProjectPaySubperiodItem = {
  subperiod_id?: string | null;
  week_index: number;
  label: string;
  start_date: string;
  end_date: string;
  status?: ProjectPaySubperiodStatus;
};

export type UpsertBccProfileInput = {
  profile_id?: string | null;
  project_id: string;
  labor_track?: "TEMPORARY" | "PERMANENT" | "ALL";
  profile_name: string;
  archetype: BccProfileArchetype;
  config_json: Record<string, unknown>;
  is_default?: boolean;
  active?: boolean;
};

export type CreateBccBatchV2Input = {
  period_id?: string | null;
  project_pay_period_id?: string | null;
  scope_project_id?: string | null;
  bcc_profile_id?: string | null;
  file_name: string;
  file_sha256: string;
  r2_object_key: string;
  file_size_bytes: number;
  source_file_ext: "xlsx" | "xls" | "csv";
  invoice_split_label?: string | null;
  schema_version?: string;
  summary_json: Record<string, unknown>;
  rows: ReadonlyArray<Record<string, unknown>>;
};

export type CreateBccBatchV2Result = {
  batch: WorkdayImportBatch;
  matching_summary: {
    total_rows?: number;
    auto_deterministic_count?: number;
    ambiguous_count?: number;
    unmatched_count?: number;
    recruiter_mismatch_count?: number;
    borrowed_cccd_match_count?: number;
    auto_backfilled_factory_codes_count?: number;
  };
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

export type SubmitWeeklyNominationInput = {
  project_id: string;
  subperiod_id: string;
  pm_accuracy_confirmed: boolean;
  rows: ReadonlyArray<{
    worker_entry_id: string;
    submitted_work_hours: number;
    submitted_workdays: number;
    pm_guaranteed?: boolean;
    pm_guarantee_note?: string | null;
  }>;
  timesheet_attachments?: ReadonlyArray<WeeklyNominationTimesheetAttachment>;
  pm_note?: string | null;
};

export type CreateWeeklyPayslipBatchInput = {
  project_id: string;
  subperiod_id: string;
  nomination_id?: string | null;
  payout_scope?: PayslipPayoutScope;
  file_name?: string | null;
  file_sha256?: string | null;
  r2_object_key?: string | null;
  file_size_bytes?: number | null;
  rows: ReadonlyArray<Record<string, unknown>>;
};

export type AddPaymentEvidenceInput = {
  payslip_batch_id: string;
  evidence_role: PaymentEvidenceRole;
  r2_object_key: string;
  file_name: string;
  mime_type: string;
  byte_size: number;
  sha256?: string | null;
  note?: string | null;
  payslip_row_ids?: readonly string[] | null;
};

export type ReviewPmProofInput = {
  payslip_batch_id: string;
  decision: "APPROVE" | "NEEDS_REUPLOAD";
  payslip_row_ids?: readonly string[] | null;
  evidence_id?: string | null;
  review_note?: string | null;
};

export type UpsertDeductionItemInput = {
  deduction_item_id?: string | null;
  worker_entry_id: string;
  item_type: PayrollDeductionItemType;
  amount_vnd: number;
  note?: string | null;
};

export type ImportUnifiedPayslipBatchV2Input = {
  project_pay_period_id: string;
  source_workday_batch_id?: string | null;
  file_name?: string | null;
  file_sha256?: string | null;
  r2_object_key?: string | null;
  file_size_bytes?: number | null;
  rows: ReadonlyArray<Record<string, unknown>>;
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
  listProjectPayPeriods?(
    input: WorkdayActorRef & {
      project_id?: string | null;
      period_month?: string | null;
      labor_track?: ProjectPayTrack | null;
      status?: ProjectPayPeriodStatus | null;
    },
  ): Promise<WorkdayOutcome<ProjectPayPeriodsListResult>>;
  upsertProjectPayPeriod?(
    input: WorkdayActorRef & UpsertProjectPayPeriodInput,
  ): Promise<WorkdayOutcome<ProjectPayPeriod>>;
  upsertProjectPaySubperiods?(
    input: WorkdayActorRef & {
      project_pay_period_id: string;
      subperiods: readonly UpsertProjectPaySubperiodItem[];
    },
  ): Promise<WorkdayOutcome<ProjectPayPeriod>>;
  updateProjectPayCycleConfig?(
    input: WorkdayActorRef & UpdateProjectPayCycleConfigInput,
  ): Promise<WorkdayOutcome<ProjectPayCycleConfig & { revision_id?: string }>>;
  listBccProfiles?(
    input: WorkdayActorRef & {
      project_id?: string | null;
      labor_track?: "TEMPORARY" | "PERMANENT" | "ALL" | null;
      include_inactive?: boolean;
    },
  ): Promise<WorkdayOutcome<ProjectBccProfile[]>>;
  upsertBccProfile?(
    input: WorkdayActorRef & UpsertBccProfileInput,
  ): Promise<WorkdayOutcome<ProjectBccProfile>>;
  resolveRecruiterAliases?(
    input: WorkdayActorRef & {
      raw_aliases: readonly string[];
      project_id?: string | null;
      include_directory?: boolean;
    },
  ): Promise<WorkdayOutcome<RecruiterAliasResolveResult>>;
  upsertRecruiterAliasV2?(
    input: WorkdayActorRef & UpsertRecruiterAliasInput,
  ): Promise<WorkdayOutcome<PayrollRecruiterAlias>>;
  createBccBatchV2?(
    input: WorkdayActorRef & CreateBccBatchV2Input,
  ): Promise<WorkdayOutcome<CreateBccBatchV2Result>>;
  listWeeklyCandidates?(
    input: WorkdayActorRef & {
      project_id: string;
      subperiod_id: string;
      search?: string | null;
    },
  ): Promise<WorkdayOutcome<WeeklyCandidatesListResult>>;
  submitWeeklyNomination?(
    input: WorkdayActorRef & SubmitWeeklyNominationInput,
  ): Promise<WorkdayOutcome<WeeklyNominationSubmitResult>>;
  listWeeklyNominations?(
    input: WorkdayActorRef & {
      project_id?: string | null;
      project_pay_period_id?: string | null;
      subperiod_id?: string | null;
      status?: WeeklyNominationStatus | null;
    },
  ): Promise<WorkdayOutcome<WeeklyNominationsListResult>>;
  returnWeeklyNomination?(
    input: WorkdayActorRef & {
      nomination_id: string;
      return_reason: string;
    },
  ): Promise<WorkdayOutcome<WeeklyNominationReturnResult>>;
  createWeeklyPayslipBatch?(
    input: WorkdayActorRef & CreateWeeklyPayslipBatchInput,
  ): Promise<WorkdayOutcome<{ batch: WorkdayPayslipBatch; rows: WorkdayPayslipRowRecord[] }>>;
  getWorkerPayrollModeSwitchSnapshot?(
    input: WorkdayActorRef & {
      worker_entry_id: string;
    },
  ): Promise<WorkdayOutcome<WorkerPayrollModeSnapshotResult>>;
  switchWorkerPayrollMode?(
    input: WorkdayActorRef & {
      worker_entry_id: string;
      to_mode: "MONTHLY_ADVANCE" | "WEEKLY_PAYROLL";
      effective_from_date: string;
      reason_note: string;
    },
  ): Promise<WorkdayOutcome<WorkerPayrollModeSwitchResult>>;
  listWorkerPayrollModeTransitions?(
    input: WorkdayActorRef & {
      project_id?: string | null;
      worker_entry_id?: string | null;
      limit?: number;
    },
  ): Promise<WorkdayOutcome<{ transitions: WorkerPayrollModeTransitionRecord[] }>>;
  addPaymentEvidence?(
    input: WorkdayActorRef & AddPaymentEvidenceInput,
  ): Promise<WorkdayOutcome<PaymentEvidenceAddResult>>;
  listPaymentEvidences?(
    input: WorkdayActorRef & {
      payslip_batch_id: string;
    },
  ): Promise<WorkdayOutcome<PaymentEvidenceListResult>>;
  getPaymentEvidenceContext?(
    input: WorkdayActorRef & {
      evidence_id: string;
    },
  ): Promise<WorkdayOutcome<PaymentEvidenceContextRecord>>;
  reviewPmProof?(
    input: WorkdayActorRef & ReviewPmProofInput,
  ): Promise<WorkdayOutcome<PmProofReviewResult>>;
  getUnifiedLedgerFrameV2?(
    input: WorkdayActorRef & { project_pay_period_id: string },
  ): Promise<WorkdayOutcome<UnifiedLedgerFrameResult>>;
  listDeductionItems?(
    input: WorkdayActorRef & {
      project_pay_period_id: string;
      routing_target?: PayrollDeductionRoutingTarget | null;
    },
  ): Promise<WorkdayOutcome<PayrollDeductionItemsListResult>>;
  upsertDeductionItems?(
    input: WorkdayActorRef & {
      project_pay_period_id: string;
      items: readonly UpsertDeductionItemInput[];
    },
  ): Promise<WorkdayOutcome<PayrollDeductionItemsUpsertResult>>;
  deleteDeductionItem?(
    input: WorkdayActorRef & { deduction_item_id: string },
  ): Promise<
    WorkdayOutcome<{
      deleted: boolean;
      deduction_item_id: string;
      project_pay_period_id: string;
    }>
  >;
  setAdvanceDeductPeriod?(
    input: WorkdayActorRef & {
      request_id: string;
      deduct_in_period_month: string | null;
      recovery_disposition?: AdvanceRecoveryDisposition;
      note?: string | null;
    },
  ): Promise<WorkdayOutcome<SetAdvanceDeductPeriodResult>>;
  saveNegativeCarryoverDisposition?(
    input: WorkdayActorRef & {
      payslip_row_id: string;
      disposition: NegativeCarryoverDisposition;
      note?: string | null;
    },
  ): Promise<WorkdayOutcome<SaveNegativeCarryoverDispositionResult>>;
  importUnifiedPayslipBatchV2?(
    input: WorkdayActorRef & ImportUnifiedPayslipBatchV2Input,
  ): Promise<WorkdayOutcome<WorkdayPayslipBatchDetailResult>>;
  getVendorSettlementSummary?(
    input: WorkdayActorRef & {
      project_pay_period_id: string;
      payslip_batch_id?: string | null;
    },
  ): Promise<WorkdayOutcome<VendorSettlementSummaryResult>>;
  getBankPayoutList?(
    input: WorkdayActorRef & {
      payslip_batch_id: string;
      include_vendor?: boolean;
    },
  ): Promise<WorkdayOutcome<BankPayoutListResult>>;
  getBccReconciliationDiff?(
    input: WorkdayActorRef & { batch_id: string },
  ): Promise<WorkdayOutcome<BccReconciliationDiffResult>>;
  backfillFactoryCodes?(
    input: WorkdayActorRef & {
      batch_id: string;
      items?: BackfillFactoryCodesInputItem[] | null;
      overwrite_existing?: boolean;
    },
  ): Promise<WorkdayOutcome<BackfillFactoryCodesResult>>;
  applyBccOffboarding?(
    input: WorkdayActorRef & {
      batch_id: string;
      items: BccOffboardingInputItem[];
      default_reason?: string | null;
    },
  ): Promise<WorkdayOutcome<BccOffboardingResult>>;
  previewBankBackfill?(
    input: WorkdayActorRef & {
      project_id: string;
      rows: ReadonlyArray<Record<string, unknown>>;
    },
  ): Promise<WorkdayOutcome<BankBackfillPreviewResult>>;
  applyBankBackfill?(
    input: WorkdayActorRef & {
      project_id: string;
      items: ReadonlyArray<BankBackfillApplyInputItem>;
      allow_overwrite?: boolean;
    },
  ): Promise<WorkdayOutcome<BankBackfillApplyResult>>;
};

const MESSAGE_TOKENS: ReadonlyArray<readonly [string, WorkdayErrorCode]> = [
  ["WORKDAY_DISBURSE_FORBIDDEN", "WORKDAY_DISBURSE_FORBIDDEN"],
  ["WORKDAY_CROSS_PROJECT_ROW_FORBIDDEN", "WORKDAY_CROSS_PROJECT_ROW_FORBIDDEN"],
  ["PROJECT_PAYROLL_SCHEDULE_DENIED", "WORKDAY_FORBIDDEN"],
  ["WORKDAY_FORBIDDEN", "WORKDAY_FORBIDDEN"],
  ["APPROVAL_FORBIDDEN", "WORKDAY_FORBIDDEN"],
  ["Direct entry actor mapping", "ACTOR_NOT_AVAILABLE"],
  ["ACTOR_NOT_AVAILABLE", "ACTOR_NOT_AVAILABLE"],
  ["WORKDAY_POLICY_IMMUTABLE", "WORKDAY_POLICY_IMMUTABLE"],
  ["WORKDAY_INVALID_POLICY", "WORKDAY_INVALID_POLICY"],
  ["WORKDAY_INVALID_QUERY", "WORKDAY_INVALID_QUERY"],
  ["PROJECT_PAY_PERIOD_NOT_FOUND", "PROJECT_PAY_PERIOD_NOT_FOUND"],
  ["SUBPERIOD_OUT_OF_PARENT_BOUNDS", "SUBPERIOD_OUT_OF_PARENT_BOUNDS"],
  ["SUBPERIOD_DATE_OVERLAP", "SUBPERIOD_DATE_OVERLAP"],
  ["WORKDAY_SUBPERIOD_CLOSED_LOCKED", "WORKDAY_SUBPERIOD_CLOSED_LOCKED"],
  ["WORKDAY_BCC_PROFILE_NOT_FOUND", "WORKDAY_BCC_PROFILE_NOT_FOUND"],
  ["WORKDAY_RECRUITER_NOT_FOUND", "WORKDAY_RECRUITER_NOT_FOUND"],
  ["WORKDAY_VENDOR_NOT_FOUND", "WORKDAY_VENDOR_NOT_FOUND"],
  ["PROJECT_PAY_CYCLE_CONFIG_INVALID", "PROJECT_PAY_CYCLE_CONFIG_INVALID"],
  ["VERSION_CONFLICT", "VERSION_CONFLICT"],
  ["PROJECT_PROFILE_UNCHANGED", "WORKDAY_INVALID_INPUT"],
  ["WORKDAY_PERIOD_CLOSED", "WORKDAY_PERIOD_CLOSED"],
  ["WORKDAY_PERIOD_NOT_FOUND", "WORKDAY_PERIOD_NOT_FOUND"],
  ["WORKDAY_PROJECT_NOT_FOUND", "WORKDAY_PROJECT_NOT_FOUND"],
  ["PROJECT_NOT_FOUND", "WORKDAY_PROJECT_NOT_FOUND"],
  ["WORKDAY_ALIAS_NOT_FOUND", "WORKDAY_ALIAS_NOT_FOUND"],
  ["WORKDAY_PAYSLIP_BATCH_NOT_FOUND", "WORKDAY_PAYSLIP_BATCH_NOT_FOUND"],
  ["WORKDAY_PAYSLIP_NOT_PUBLISHED", "WORKDAY_PAYSLIP_NOT_PUBLISHED"],
  ["WORKDAY_PAYSLIP_ALREADY_PAID", "WORKDAY_PAYSLIP_ALREADY_PAID"],
  ["WORKDAY_PAYSLIP_STALE", "WORKDAY_PAYSLIP_STALE"],
  ["WORKDAY_EVIDENCE_NOT_FOUND", "WORKDAY_EVIDENCE_NOT_FOUND"],
  ["WORKDAY_INDIVIDUAL_PROOF_SINGLE_ROW_ONLY", "WORKDAY_INDIVIDUAL_PROOF_SINGLE_ROW_ONLY"],
  ["WORKDAY_EVIDENCE_VISIBILITY_FORBIDDEN", "WORKDAY_EVIDENCE_VISIBILITY_FORBIDDEN"],
  ["WEEKLY_NOMINATION_PM_ONLY", "WEEKLY_NOMINATION_PM_ONLY"],
  ["WEEKLY_NOMINATION_NOT_FOUND", "WEEKLY_NOMINATION_NOT_FOUND"],
  ["WEEKLY_NOMINATION_ACCURACY_CONFIRM_REQUIRED", "WEEKLY_NOMINATION_ACCURACY_CONFIRM_REQUIRED"],
  ["WEEKLY_NOMINATION_PM_GUARANTEE_REQUIRED", "WEEKLY_NOMINATION_PM_GUARANTEE_REQUIRED"],
  ["WEEKLY_NOMINATION_VENDOR_BLOCKED", "WEEKLY_NOMINATION_VENDOR_BLOCKED"],
  ["WEEKLY_NOMINATION_MONTHLY_WORKER_BLOCKED", "WEEKLY_NOMINATION_MONTHLY_WORKER_BLOCKED"],
  ["WEEKLY_NOMINATION_DUPLICATE_SUBPERIOD", "WEEKLY_NOMINATION_DUPLICATE_SUBPERIOD"],
  ["WEEKLY_NOMINATION_OVERLAPPING_SUBPERIOD", "WEEKLY_NOMINATION_OVERLAPPING_SUBPERIOD"],
  ["WEEKLY_PAYROLL_DISABLED", "WEEKLY_PAYROLL_DISABLED"],
  ["WEEKLY_SUBPERIOD_CLOSED", "WEEKLY_SUBPERIOD_CLOSED"],
  ["PAYROLL_MODE_SWITCH_FORBIDDEN", "PAYROLL_MODE_SWITCH_FORBIDDEN"],
  ["PAYROLL_MODE_ALREADY_TARGET", "PAYROLL_MODE_ALREADY_TARGET"],
  ["PAYROLL_MODE_SWITCH_BLOCKED_OPEN_ADVANCE", "PAYROLL_MODE_SWITCH_BLOCKED_OPEN_ADVANCE"],
  ["PAYROLL_MODE_SWITCH_BLOCKED_OPEN_WEEKLY_NOMINATION", "PAYROLL_MODE_SWITCH_BLOCKED_OPEN_WEEKLY_NOMINATION"],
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
  ["WORKDAY_WORKER_ENTRY_NOT_FOUND", "WORKDAY_WORKER_ENTRY_NOT_FOUND"],
  ["WORKDAY_DEDUCTION_ITEM_NOT_FOUND", "WORKDAY_DEDUCTION_ITEM_NOT_FOUND"],
  ["SALARY_ADVANCE_NOT_FOUND", "SALARY_ADVANCE_NOT_FOUND"],
  ["SALARY_ADVANCE_NOT_APPROVED", "SALARY_ADVANCE_NOT_APPROVED"],
  ["WORKDAY_PAYSLIP_ROW_NOT_FOUND", "WORKDAY_PAYSLIP_ROW_NOT_FOUND"],
  ["WORKDAY_ROW_NOT_NEGATIVE", "WORKDAY_ROW_NOT_NEGATIVE"],
  ["WORKDAY_ROW_UNMATCHED_WORKER", "WORKDAY_ROW_UNMATCHED_WORKER"],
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

    listProjectPayPeriods(input) {
      return invoke(
        "workday_payroll_list_project_pay_periods_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_project_id: input.project_id ?? null,
          p_period_month: input.period_month ?? null,
          p_labor_track: input.labor_track ?? null,
          p_status: input.status ?? null,
        },
        (d) => {
          const obj = asObject(d);
          return {
            periods: (obj.periods as ProjectPayPeriod[]) ?? [],
            can_manage_scoped_payroll: Boolean(obj.can_manage_scoped_payroll),
          };
        },
      );
    },

    upsertProjectPayPeriod(input) {
      return invoke(
        "workday_payroll_upsert_project_pay_period_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_project_id: input.project_id,
          p_labor_track: input.labor_track,
          p_period_month: input.period_month,
          p_cycle_start_date: input.cycle_start_date ?? null,
          p_cycle_end_date: input.cycle_end_date ?? null,
          p_status: input.status ?? "OPEN",
          p_auto_generate_subperiods: Boolean(input.auto_generate_subperiods),
          p_project_pay_period_id: input.project_pay_period_id ?? null,
        },
        (d) => asObject(d).period as ProjectPayPeriod,
      );
    },

    upsertProjectPaySubperiods(input) {
      return invoke(
        "workday_payroll_upsert_project_pay_subperiods_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_project_pay_period_id: input.project_pay_period_id,
          p_subperiods: input.subperiods,
        },
        (d) => asObject(d).period as ProjectPayPeriod,
      );
    },

    updateProjectPayCycleConfig(input) {
      return invoke(
        "project_hub_update_pay_cycle_config_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_project_id: input.project_id,
          p_expected_version: input.expected_version,
          p_temp_cycle_type: input.temp_cycle_type ?? "CALENDAR_MONTH",
          p_temp_cycle_anchor_day: input.temp_cycle_anchor_day ?? 1,
          p_perm_cycle_type: input.perm_cycle_type ?? "CUSTOM_ANCHOR_DAY",
          p_perm_cycle_anchor_day: input.perm_cycle_anchor_day ?? 26,
          p_perm_fee_duration_days: input.perm_fee_duration_days ?? 90,
          p_weekly_payroll_enabled: input.weekly_payroll_enabled ?? true,
          p_weekly_holdback_workdays: input.weekly_holdback_workdays ?? 3,
          p_advance_allowed_weekdays: input.advance_allowed_weekdays ?? null,
          p_weekly_payroll_allowed_weekdays: input.weekly_payroll_allowed_weekdays ?? null,
          p_reason: input.reason,
          p_idempotency_key: input.idempotency_key,
        },
        (d) => d as ProjectPayCycleConfig & { revision_id?: string },
      );
    },

    listBccProfiles(input) {
      return invoke(
        "workday_payroll_list_bcc_profiles_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_project_id: input.project_id ?? null,
          p_labor_track: input.labor_track ?? null,
          p_include_inactive: Boolean(input.include_inactive),
        },
        (d) => (asObject(d).profiles as ProjectBccProfile[]) ?? [],
      );
    },

    upsertBccProfile(input) {
      return invoke(
        "workday_payroll_upsert_bcc_profile_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_profile_id: input.profile_id ?? null,
          p_project_id: input.project_id,
          p_labor_track: input.labor_track ?? "TEMPORARY",
          p_profile_name: input.profile_name,
          p_archetype: input.archetype,
          p_config_json: input.config_json,
          p_is_default: input.is_default ?? true,
          p_active: input.active ?? true,
        },
        (d) => asObject(d).profile as ProjectBccProfile,
      );
    },

    resolveRecruiterAliases(input) {
      return invoke(
        "workday_payroll_resolve_recruiter_aliases_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_raw_aliases: input.raw_aliases,
          p_project_id: input.project_id ?? null,
          p_include_directory: Boolean(input.include_directory),
        },
        (d) => {
          const obj = asObject(d);
          return {
            results: (obj.results as RecruiterAliasResolveResult["results"]) ?? [],
            mapped_count: Number(obj.mapped_count ?? 0),
            unmapped_count: Number(obj.unmapped_count ?? 0),
            recruiter_options:
              (obj.recruiter_options as RecruiterAliasResolveResult["recruiter_options"]) ?? [],
          };
        },
      );
    },

    upsertRecruiterAliasV2(input) {
      return invoke(
        "workday_payroll_upsert_recruiter_alias_v2",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_alias_id: input.alias_id ?? null,
          p_raw_alias: input.raw_alias,
          p_normalized_alias: input.normalized_alias ?? null,
          p_target_recruiter_id: input.target_recruiter_id ?? null,
          p_target_app_user_id: input.target_app_user_id ?? null,
          p_target_vendor_id: input.target_vendor_id ?? null,
          p_pool_code: input.pool_code ?? null,
          p_alias_source: input.alias_source ?? "MANUAL",
          p_active: input.active ?? true,
        },
        (d) => asObject(d).alias as PayrollRecruiterAlias,
      );
    },

    createBccBatchV2(input) {
      return invoke(
        "workday_payroll_create_bcc_batch_v2",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_period_id: input.period_id ?? null,
          p_project_pay_period_id: input.project_pay_period_id ?? null,
          p_scope_project_id: input.scope_project_id ?? null,
          p_bcc_profile_id: input.bcc_profile_id ?? null,
          p_file_name: input.file_name,
          p_file_sha256: input.file_sha256,
          p_r2_object_key: input.r2_object_key,
          p_file_size_bytes: input.file_size_bytes,
          p_source_file_ext: input.source_file_ext,
          p_invoice_split_label: input.invoice_split_label ?? null,
          p_schema_version: input.schema_version ?? "bcc_universal_v2",
          p_summary_json: input.summary_json,
          p_rows: input.rows,
        },
        (d) => d as CreateBccBatchV2Result,
      );
    },

    listWeeklyCandidates(input) {
      return invoke(
        "workday_payroll_list_weekly_candidates_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_project_id: input.project_id,
          p_subperiod_id: input.subperiod_id,
          p_search: input.search ?? null,
        },
        (d) => d as WeeklyCandidatesListResult,
      );
    },

    submitWeeklyNomination(input) {
      return invoke(
        "workday_payroll_submit_weekly_nomination_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_project_id: input.project_id,
          p_subperiod_id: input.subperiod_id,
          p_pm_accuracy_confirmed: input.pm_accuracy_confirmed,
          p_rows: input.rows,
          p_timesheet_attachments: input.timesheet_attachments ?? [],
          p_pm_note: input.pm_note ?? null,
        },
        (d) => d as WeeklyNominationSubmitResult,
      );
    },

    listWeeklyNominations(input) {
      return invoke(
        "workday_payroll_list_weekly_nominations_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_project_id: input.project_id ?? null,
          p_project_pay_period_id: input.project_pay_period_id ?? null,
          p_subperiod_id: input.subperiod_id ?? null,
          p_status: input.status ?? null,
        },
        (d) => ({
          nominations: (asObject(d).nominations as WeeklyNominationsListResult["nominations"]) ?? [],
        }),
      );
    },

    returnWeeklyNomination(input) {
      return invoke(
        "workday_payroll_return_weekly_nomination_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_nomination_id: input.nomination_id,
          p_return_reason: input.return_reason,
        },
        (d) => d as WeeklyNominationReturnResult,
      );
    },

    createWeeklyPayslipBatch(input) {
      return invoke(
        "workday_payroll_create_weekly_payslip_batch_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_project_id: input.project_id,
          p_subperiod_id: input.subperiod_id,
          p_nomination_id: input.nomination_id ?? null,
          p_payout_scope: input.payout_scope ?? "PM_HANDOVER",
          p_file_name: input.file_name ?? null,
          p_file_sha256: input.file_sha256 ?? null,
          p_r2_object_key: input.r2_object_key ?? null,
          p_file_size_bytes: input.file_size_bytes ?? null,
          p_rows: input.rows,
        },
        (d) => d as { batch: WorkdayPayslipBatch; rows: WorkdayPayslipRowRecord[] },
      );
    },

    getWorkerPayrollModeSwitchSnapshot(input) {
      return invoke(
        "worker_payroll_mode_get_switch_snapshot_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_worker_entry_id: input.worker_entry_id,
        },
        (d) => d as WorkerPayrollModeSnapshotResult,
      );
    },

    switchWorkerPayrollMode(input) {
      return invoke(
        "worker_payroll_mode_switch_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_worker_entry_id: input.worker_entry_id,
          p_to_mode: input.to_mode,
          p_effective_from_date: input.effective_from_date,
          p_reason_note: input.reason_note,
        },
        (d) => d as WorkerPayrollModeSwitchResult,
      );
    },

    listWorkerPayrollModeTransitions(input) {
      return invoke(
        "worker_payroll_mode_list_transitions_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_project_id: input.project_id ?? null,
          p_worker_entry_id: input.worker_entry_id ?? null,
          p_limit: input.limit ?? 50,
        },
        (d) => ({
          transitions:
            (asObject(d).transitions as WorkerPayrollModeTransitionRecord[]) ?? [],
        }),
      );
    },

    addPaymentEvidence(input) {
      return invoke(
        "workday_payroll_add_payment_evidence_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_payslip_batch_id: input.payslip_batch_id,
          p_evidence_role: input.evidence_role,
          p_r2_object_key: input.r2_object_key,
          p_file_name: input.file_name,
          p_mime_type: input.mime_type,
          p_byte_size: input.byte_size,
          p_sha256: input.sha256 ?? null,
          p_note: input.note ?? null,
          p_payslip_row_ids: input.payslip_row_ids ?? null,
        },
        (d) => d as PaymentEvidenceAddResult,
      );
    },

    listPaymentEvidences(input) {
      return invoke(
        "workday_payroll_list_payment_evidences_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_payslip_batch_id: input.payslip_batch_id,
        },
        (d) => d as PaymentEvidenceListResult,
      );
    },

    getPaymentEvidenceContext(input) {
      return invoke(
        "workday_payroll_get_payment_evidence_context_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_evidence_id: input.evidence_id,
        },
        (d) => d as PaymentEvidenceContextRecord,
      );
    },

    reviewPmProof(input) {
      return invoke(
        "workday_payroll_review_pm_proof_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_payslip_batch_id: input.payslip_batch_id,
          p_decision: input.decision,
          p_payslip_row_ids: input.payslip_row_ids ?? null,
          p_evidence_id: input.evidence_id ?? null,
          p_review_note: input.review_note ?? null,
        },
        (d) => d as PmProofReviewResult,
      );
    },

    getUnifiedLedgerFrameV2(input) {
      return invoke(
        "workday_payroll_get_unified_ledger_frame_v2",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_project_pay_period_id: input.project_pay_period_id,
        },
        (d) => {
          const raw = asObject(d);
          const t = asObject(raw.totals);
          const hrpUniform = Number(t.sum_hrp_uniform_gear_vnd ?? 0) || 0;
          const hrpLate = Number(t.sum_hrp_late_penalty_vnd ?? 0) || 0;
          return {
            ...(raw as unknown as UnifiedLedgerFrameResult),
            totals: {
              total_workers: Number(t.total_workers ?? t.total_rows ?? 0),
              hrp_workers: Number(t.hrp_workers ?? t.hrp_count ?? 0),
              vendor_workers: Number(t.vendor_workers ?? t.vendor_count ?? 0),
              missing_bank_count: Number(t.missing_bank_count ?? 0),
              overpaid_weekly_warning_count: Number(
                t.overpaid_weekly_warning_count ?? t.overpaid_weekly_count ?? 0,
              ),
              total_system_advance_vnd: String(
                t.total_system_advance_vnd ?? t.sum_advance_vnd ?? "0",
              ),
              total_weekly_paid_vnd: String(
                t.total_weekly_paid_vnd ?? t.sum_weekly_paid_vnd ?? "0",
              ),
              total_prev_negative_carryover_vnd: String(
                t.total_prev_negative_carryover_vnd ??
                  t.sum_prev_negative_carryover_vnd ??
                  "0",
              ),
              total_hrp_deductions_vnd: String(
                t.total_hrp_deductions_vnd ?? String(hrpUniform + hrpLate),
              ),
              total_vendor_deductions_vnd: String(
                t.total_vendor_deductions_vnd ??
                  t.sum_vendor_routed_deduction_vnd ??
                  "0",
              ),
            },
          };
        },
      );
    },

    listDeductionItems(input) {
      return invoke(
        "workday_payroll_list_deduction_items_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_project_pay_period_id: input.project_pay_period_id,
          p_routing_target: input.routing_target ?? null,
        },
        (d) => d as PayrollDeductionItemsListResult,
      );
    },

    upsertDeductionItems(input) {
      return invoke(
        "workday_payroll_upsert_deduction_items_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_project_pay_period_id: input.project_pay_period_id,
          p_items: input.items,
        },
        (d) => d as PayrollDeductionItemsUpsertResult,
      );
    },

    deleteDeductionItem(input) {
      return invoke(
        "workday_payroll_delete_deduction_item_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_deduction_item_id: input.deduction_item_id,
        },
        (d) =>
          d as {
            deleted: boolean;
            deduction_item_id: string;
            project_pay_period_id: string;
          },
      );
    },

    setAdvanceDeductPeriod(input) {
      return invoke(
        "workday_payroll_set_advance_deduct_period_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_request_id: input.request_id,
          p_deduct_in_period_month: input.deduct_in_period_month ?? null,
          p_recovery_disposition: input.recovery_disposition ?? "NORMAL_DEDUCT",
          p_note: input.note ?? null,
        },
        (d) => d as SetAdvanceDeductPeriodResult,
      );
    },

    saveNegativeCarryoverDisposition(input) {
      return invoke(
        "workday_payroll_save_negative_carryover_disposition_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_payslip_row_id: input.payslip_row_id,
          p_disposition: input.disposition,
          p_note: input.note ?? null,
        },
        (d) => d as SaveNegativeCarryoverDispositionResult,
      );
    },

    importUnifiedPayslipBatchV2(input) {
      return invoke(
        "workday_payroll_import_unified_payslip_batch_v2",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_project_pay_period_id: input.project_pay_period_id,
          p_source_workday_batch_id: input.source_workday_batch_id ?? null,
          p_file_name: input.file_name ?? null,
          p_file_sha256: input.file_sha256 ?? null,
          p_r2_object_key: input.r2_object_key ?? null,
          p_file_size_bytes: input.file_size_bytes ?? null,
          p_rows: input.rows,
        },
        (d) => d as WorkdayPayslipBatchDetailResult,
      );
    },

    getVendorSettlementSummary(input) {
      return invoke(
        "workday_payroll_get_vendor_settlement_summary_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_project_pay_period_id: input.project_pay_period_id,
          p_payslip_batch_id: input.payslip_batch_id ?? null,
        },
        (d) => {
          const raw = asObject(d);
          const rawVendors = Array.isArray(raw.vendors) ? raw.vendors : [];
          const vendors = rawVendors.map((vRaw) => {
            const v = asObject(vRaw);
            const rawRows = Array.isArray(v.rows) ? v.rows : [];
            const rows = rawRows.map((rRaw) => {
              const r = asObject(rRaw);
              const adv = Number(r.imported_advance_deduction_vnd ?? 0) || 0;
              const wk = Number(r.system_weekly_paid_total_vnd ?? 0) || 0;
              return {
                payslip_row_id: String(r.payslip_row_id ?? ""),
                worker_id: (r.worker_id ?? r.resolved_worker_id ?? null) as string | null,
                worker_entry_id: (r.worker_entry_id ?? null) as string | null,
                worker_code: (r.worker_code ?? r.worker_code_raw ?? null) as string | null,
                employee_code: (r.employee_code ?? r.employee_code_raw ?? null) as
                  | string
                  | null,
                full_name: String(r.full_name ?? r.worker_name_raw ?? ""),
                total_work_hours: Number(r.total_work_hours ?? 0),
                total_workdays: Number(r.total_workdays ?? 0),
                gross_income_vnd: String(r.gross_income_vnd ?? "0"),
                advances_and_weekly_vnd: String(
                  r.advances_and_weekly_vnd ?? String(adv + wk),
                ),
                other_deduction_vnd: String(r.other_deduction_vnd ?? "0"),
                net_pay_vnd: String(r.net_pay_vnd ?? "0"),
                ...(r.vendor_deduction_vnd !== undefined
                  ? { vendor_deduction_vnd: String(r.vendor_deduction_vnd) }
                  : {}),
                note_raw: (r.note_raw ?? null) as string | null,
              };
            });
            return {
              ...(v as unknown as VendorSettlementSummaryResult["vendors"][number]),
              rows,
            };
          });
          return {
            ...(raw as unknown as VendorSettlementSummaryResult),
            vendors,
          };
        },
      );
    },

    getBankPayoutList(input) {
      return invoke(
        "workday_payroll_get_bank_payout_list_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_payslip_batch_id: input.payslip_batch_id,
          p_include_vendor: Boolean(input.include_vendor),
        },
        (d) => {
          const raw = asObject(d);
          const t = asObject(raw.totals);
          return {
            ...(raw as unknown as BankPayoutListResult),
            totals: {
              payable_with_bank_count: Number(t.payable_with_bank_count ?? 0),
              payable_with_bank_vnd: String(
                t.payable_with_bank_vnd ?? t.payable_with_bank_total_vnd ?? "0",
              ),
              missing_bank_count: Number(t.missing_bank_count ?? 0),
              missing_bank_vnd: String(
                t.missing_bank_vnd ?? t.missing_bank_total_vnd ?? "0",
              ),
            },
          };
        },
      );
    },

    getBccReconciliationDiff(input) {
      return invoke(
        "workday_payroll_get_bcc_reconciliation_diff_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_batch_id: input.batch_id,
        },
        (d) => {
          const raw = asObject(d);
          const s = asObject(raw.summary);
          return {
            batch_id: String(raw.batch_id ?? input.batch_id),
            project_id: String(raw.project_id ?? ""),
            period_start: String(raw.period_start ?? ""),
            period_end: String(raw.period_end ?? ""),
            summary: {
              factory_code_candidates_count: Number(s.factory_code_candidates_count ?? 0),
              factory_code_fill_null_count: Number(s.factory_code_fill_null_count ?? 0),
              factory_code_overwrite_count: Number(s.factory_code_overwrite_count ?? 0),
              bcc_left_but_bi_still_on_count: Number(s.bcc_left_but_bi_still_on_count ?? 0),
              bi_off_before_period_but_worked_count: Number(
                s.bi_off_before_period_but_worked_count ?? 0,
              ),
              ghost_on_in_bi_count: Number(s.ghost_on_in_bi_count ?? 0),
              unmatched_bcc_rows_count: Number(s.unmatched_bcc_rows_count ?? 0),
              unmatched_other_project_count: Number(s.unmatched_other_project_count ?? 0),
              unmatched_legacy_pre_bi_count: Number(s.unmatched_legacy_pre_bi_count ?? 0),
              missing_bank_count: Number(s.missing_bank_count ?? 0),
            },
            factory_code_candidates: Array.isArray(raw.factory_code_candidates)
              ? (raw.factory_code_candidates as BccReconciliationDiffResult["factory_code_candidates"])
              : [],
            bcc_left_but_bi_still_on: Array.isArray(raw.bcc_left_but_bi_still_on)
              ? (raw.bcc_left_but_bi_still_on as BccReconciliationDiffResult["bcc_left_but_bi_still_on"])
              : [],
            bi_off_before_period_but_worked: Array.isArray(raw.bi_off_before_period_but_worked)
              ? (raw.bi_off_before_period_but_worked as BccReconciliationDiffResult["bi_off_before_period_but_worked"])
              : [],
            ghost_on_in_bi: Array.isArray(raw.ghost_on_in_bi)
              ? (raw.ghost_on_in_bi as BccReconciliationDiffResult["ghost_on_in_bi"])
              : [],
            unmatched_bcc_rows: Array.isArray(raw.unmatched_bcc_rows)
              ? (raw.unmatched_bcc_rows as BccReconciliationDiffResult["unmatched_bcc_rows"])
              : [],
          };
        },
      );
    },

    backfillFactoryCodes(input) {
      return invoke(
        "workday_payroll_backfill_factory_codes_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_batch_id: input.batch_id,
          p_items: input.items ?? null,
          p_overwrite_existing: Boolean(input.overwrite_existing),
        },
        (d) => {
          const raw = asObject(d);
          return {
            batch_id: String(raw.batch_id ?? input.batch_id),
            filled_count: Number(raw.filled_count ?? 0),
            overwritten_count: Number(raw.overwritten_count ?? 0),
            unchanged_count: Number(raw.unchanged_count ?? 0),
            skipped_existing_count: Number(raw.skipped_existing_count ?? 0),
            skipped_invalid_count: Number(raw.skipped_invalid_count ?? 0),
            skipped_ambiguous_count: Number(raw.skipped_ambiguous_count ?? 0),
            results: Array.isArray(raw.results)
              ? (raw.results as Array<Record<string, unknown>>)
              : [],
          };
        },
      );
    },

    applyBccOffboarding(input) {
      return invoke(
        "workday_payroll_apply_bcc_offboarding_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_batch_id: input.batch_id,
          p_items: input.items,
          p_default_reason: input.default_reason ?? "Đồng bộ nghỉ việc theo BCC nhà máy",
        },
        (d) => {
          const raw = asObject(d);
          return {
            batch_id: String(raw.batch_id ?? input.batch_id),
            applied_count: Number(raw.applied_count ?? 0),
            already_off_count: Number(raw.already_off_count ?? 0),
            skipped_count: Number(raw.skipped_count ?? 0),
            results: Array.isArray(raw.results)
              ? (raw.results as Array<Record<string, unknown>>)
              : [],
          };
        },
      );
    },

    previewBankBackfill(input) {
      return invoke(
        "workday_payroll_preview_bank_backfill_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_project_id: input.project_id,
          p_rows: input.rows,
        },
        (d) => {
          const raw = asObject(d);
          const s = asObject(raw.summary);
          return {
            project_id: String(raw.project_id ?? input.project_id),
            summary: {
              total_rows: Number(s.total_rows ?? 0),
              will_fill_count: Number(s.will_fill_count ?? 0),
              already_matches_count: Number(s.already_matches_count ?? 0),
              conflict_existing_bank_count: Number(s.conflict_existing_bank_count ?? 0),
              ambiguous_name_count: Number(s.ambiguous_name_count ?? 0),
              unmatched_count: Number(s.unmatched_count ?? 0),
            },
            rows: Array.isArray(raw.rows)
              ? (raw.rows as BankBackfillPreviewResult["rows"])
              : [],
          };
        },
      );
    },

    applyBankBackfill(input) {
      return invoke(
        "workday_payroll_apply_bank_backfill_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_project_id: input.project_id,
          p_items: input.items,
          p_allow_overwrite: Boolean(input.allow_overwrite),
        },
        (d) => {
          const raw = asObject(d);
          return {
            project_id: String(raw.project_id ?? input.project_id),
            filled_count: Number(raw.filled_count ?? 0),
            overwritten_count: Number(raw.overwritten_count ?? 0),
            skipped_conflict_count: Number(raw.skipped_conflict_count ?? 0),
            skipped_invalid_count: Number(raw.skipped_invalid_count ?? 0),
            unchanged_count: Number(raw.unchanged_count ?? 0),
            results: Array.isArray(raw.results)
              ? (raw.results as Array<Record<string, unknown>>)
              : [],
          };
        },
      );
    },
  };
}
