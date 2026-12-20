import "server-only";

import { isOpaqueVfinEvidenceStorageKey } from "./r2-evidence-storage.ts";
import {
  VENDOR_FINANCE_EVIDENCE_MAX_BYTES,
  VENDOR_FINANCE_EVIDENCE_UPLOAD_URL_TTL_SECONDS,
  projectActorAccess,
  projectActorContextOptions,
  projectAccountingPeriodDeleteMutation,
  projectAccountingPeriodMutation,
  projectApplySharedAdvanceOffsetMutation,
  projectAssignProjectAccountantMutation,
  projectBodTaxBacklogSummary,
  projectClassifySubLedgerMutation,
  projectCreateReconciliationMutation,
  projectEndProjectAccountantMutation,
  projectEvidenceSummary,
  projectFundSharedAdvanceMutation,
  projectListAccountingPeriods,
  projectListProjectAccountantsAdmin,
  projectMonthlyReport,
  projectOpeningApplyMutation,
  projectOpeningPreview,
  projectRecordEntryMutation,
  projectRecordPaymentWithOffsetMutation,
  projectRecordVendorRefundMutation,
  projectReverseEntryMutation,
  projectReverseSharedAdvanceMovementMutation,
  projectReverseTaxSettlementMutation,
  projectSettleTaxEntriesMutation,
  projectSharedAdvanceMovementsPage,
  projectTaxLedgerItemsList,
  projectUpdateEntryTaxMutation,
  projectUpdatePartnerTaxTypeResponse,
  projectVendorFinanceBatchPreviewResponse,
  projectVendorFinanceBatchRecordResponse,
  projectVendorFinanceEntriesPage,
  projectVendorFinanceSingleEntry,
  projectVendorFinanceVendorDetail,
  projectVendorFinanceVendorExport,
  projectVendorFinanceVendorList,
  projectVendorReconciliationsPage,
  type ClassifiedVendorFinanceContractType,
  type FinanceAccountingPeriodDeleteResponse,
  type FinanceAccountingPeriodMutationResponse,
  type FinanceAccountingPeriodStatus,
  type FinanceListAccountingPeriodsResponse,
  type NormalVendorFinanceEntryType,
  type OpeningBatchItemInput,
  type VendorFinanceActiveFilter,
  type VendorFinanceActorAccessProjection,
  type VendorFinanceActorContextOptionsResponse,
  type VendorFinanceApplySharedAdvanceOffsetResponse,
  type VendorFinanceAssignProjectAccountantResponse,
  type VendorFinanceBalanceFilter,
  type VendorFinanceBatchEntryInputItem,
  type VendorFinanceBatchPreviewResponse,
  type VendorFinanceBatchRecordResponse,
  type VendorFinanceBodTaxBacklogSummary,
  type VendorFinanceClassifySubLedgerResponse,
  type VendorFinanceContractType,
  type VendorFinanceContractTypeFilter,
  type VendorFinanceDueStatus,
  type VendorFinanceEndProjectAccountantResponse,
  type VendorFinanceEntriesPageResponse,
  type VendorFinanceEntryProjection,
  type VendorFinanceEntryType,
  type VendorFinanceErrorCode,
  type VendorFinanceEvidenceFinalizeResponse,
  type VendorFinanceEvidenceMimeType,
  type VendorFinanceEvidenceTargetKind,
  type VendorFinanceFundSharedAdvanceResponse,
  type VendorFinanceGroupBy,
  type VendorFinanceLedgerScope,
  type VendorFinanceListPeriodMode,
  type VendorFinanceListProjectAccountantsAdminResponse,
  type VendorFinanceMonthlyPeriodMode,
  type VendorFinanceMonthlyReportResponse,
  type VendorFinanceMonthlyTaxStatusFilter,
  type VendorFinanceOpeningApplyResponse,
  type VendorFinanceOpeningPreviewResponse,
  type VendorFinancePartnerKind,
  type VendorFinancePartnerKindFilter,
  type VendorFinanceRecordPaymentWithOffsetResponse,
  type VendorFinanceRecordVendorRefundResponse,
  type VendorFinanceReconciliationProjection,
  type VendorFinanceReconciliationsPageResponse,
  type VendorFinanceReverseSharedAdvanceMovementResponse,
  type VendorFinanceReverseTaxSettlementResponse,
  type VendorFinanceSettleTaxEntriesResponse,
  type VendorFinanceSharedAdvanceMovementProjection,
  type VendorFinanceSharedAdvanceMovementType,
  type VendorFinanceSharedAdvanceMovementsPageResponse,
  type VendorFinanceSingleEntryResponse,
  type VendorFinanceTaxLedgerItemsResponse,
  type VendorFinanceTaxLedgerStatusFilter,
  type VendorFinanceTaxType,
  type VendorFinanceTaxTypeFilter,
  type VendorFinanceUpdatePartnerTaxTypeResponse,
  type VendorFinanceVendorDetailResponse,
  type VendorFinanceVendorExportResponse,
  type VendorFinanceVendorListResponse,
} from "./vendor-finance-contract.ts";

export type VendorFinanceRpcCaller = (
  fn: string,
  args: Record<string, unknown>,
) => Promise<{
  data: unknown;
  error: { code?: string; message?: string } | null;
}>;

export type VendorFinanceActorRef = {
  auth_subject: string;
  app_user_id: string;
};

export type VendorFinanceRepoResult<T> =
  | { ok: true; data: T }
  | { ok: false; code: VendorFinanceErrorCode };

export type EvidenceReservationRecord = {
  reservation: {
    evidence_id: string;
    target_kind: VendorFinanceEvidenceTargetKind;
    target_id: string;
    status: "RESERVED";
    storage_key: string;
    mime_type: VendorFinanceEvidenceMimeType;
    size_bytes: number;
    checksum_sha256: string;
    reserved_at: string;
    expires_at: string;
  };
  superseded_storage_keys: readonly string[];
  replayed: boolean;
};

export type EvidenceReservationInfoRecord = {
  evidence_id: string;
  target_kind: VendorFinanceEvidenceTargetKind;
  target_id: string;
  status: "RESERVED" | "READY" | "FAILED" | "EXPIRED";
  storage_key: string;
  mime_type: VendorFinanceEvidenceMimeType;
  size_bytes: number;
  checksum_sha256: string;
  expires_at: string;
  finalized_at: string | null;
  is_expired: boolean;
};

export type EvidenceDownloadRecord = {
  evidence_id: string;
  target_kind: VendorFinanceEvidenceTargetKind;
  target_id: string;
  storage_key: string;
  mime_type: VendorFinanceEvidenceMimeType;
  size_bytes: number;
  checksum_sha256: string;
  finalized_at: string;
};

export type VendorFinanceRepository = {
  getActorAccess(
    actor: VendorFinanceActorRef,
  ): Promise<VendorFinanceRepoResult<VendorFinanceActorAccessProjection>>;

  listContextOptions(
    actor: VendorFinanceActorRef,
  ): Promise<VendorFinanceRepoResult<VendorFinanceActorContextOptionsResponse>>;

  listVendors(
    input: VendorFinanceActorRef & {
      search: string | null;
      active: VendorFinanceActiveFilter;
      balance_filter: VendorFinanceBalanceFilter;
      project_id: string | null;
      accountant_ref: string | null;
      ledger_scope: VendorFinanceLedgerScope | null;
      contract_type?: VendorFinanceContractTypeFilter;
      partner_kind?: VendorFinancePartnerKindFilter;
      tax_type?: VendorFinanceTaxTypeFilter;
      group_by?: VendorFinanceGroupBy;
      overdue_only?: boolean;
      period_mode?: VendorFinanceListPeriodMode;
      period_id?: string | null;
      month?: string | null;
      from_date?: string | null;
      to_date?: string | null;
      page: number;
      page_size: number;
    },
  ): Promise<VendorFinanceRepoResult<VendorFinanceVendorListResponse>>;

  exportVendors(
    input: VendorFinanceActorRef & {
      search: string | null;
      active: VendorFinanceActiveFilter;
      balance_filter: VendorFinanceBalanceFilter;
      project_id: string | null;
      accountant_ref: string | null;
      ledger_scope: VendorFinanceLedgerScope | null;
      contract_type?: VendorFinanceContractTypeFilter;
      partner_kind?: VendorFinancePartnerKindFilter;
      tax_type?: VendorFinanceTaxTypeFilter;
      group_by?: VendorFinanceGroupBy;
      overdue_only?: boolean;
      period_mode?: VendorFinanceListPeriodMode;
      period_id?: string | null;
      month?: string | null;
      from_date?: string | null;
      to_date?: string | null;
    },
  ): Promise<VendorFinanceRepoResult<VendorFinanceVendorExportResponse>>;

  getVendor(
    input: VendorFinanceActorRef & {
      vendor_id: string;
      partner_kind?: VendorFinancePartnerKind;
      project_id?: string | null;
      accountant_ref?: string | null;
      ledger_scope?: VendorFinanceLedgerScope | null;
      contract_type?: VendorFinanceContractType | null;
    },
  ): Promise<VendorFinanceRepoResult<VendorFinanceVendorDetailResponse>>;

  listVendorEntries(
    input: VendorFinanceActorRef & {
      vendor_id: string;
      partner_kind?: VendorFinancePartnerKind;
      before_sequence: number | null;
      entry_type: VendorFinanceEntryType | null;
      page_size: number;
      project_id?: string | null;
      accountant_ref?: string | null;
      ledger_scope?: VendorFinanceLedgerScope | null;
      contract_type?: VendorFinanceContractType | null;
      month?: string | null;
      period_id?: string | null;
      from_date?: string | null;
      to_date?: string | null;
      due_status?: VendorFinanceDueStatus | null;
    },
  ): Promise<VendorFinanceRepoResult<VendorFinanceEntriesPageResponse>>;

  listSharedAdvanceMovements(
    input: VendorFinanceActorRef & {
      vendor_id: string;
      partner_kind?: VendorFinancePartnerKind;
      before_sequence: number | null;
      movement_type: VendorFinanceSharedAdvanceMovementType | null;
      page_size: number;
    },
  ): Promise<VendorFinanceRepoResult<VendorFinanceSharedAdvanceMovementsPageResponse>>;

  getEntry(
    input: VendorFinanceActorRef & { entry_id: string },
  ): Promise<VendorFinanceRepoResult<VendorFinanceSingleEntryResponse>>;

  listVendorReconciliations(
    input: VendorFinanceActorRef & {
      vendor_id: string;
      partner_kind?: VendorFinancePartnerKind;
      page: number;
      page_size: number;
      project_id?: string | null;
      accountant_ref?: string | null;
      ledger_scope?: VendorFinanceLedgerScope | null;
      contract_type?: VendorFinanceContractType | null;
    },
  ): Promise<VendorFinanceRepoResult<VendorFinanceReconciliationsPageResponse>>;

  recordEntry(
    input: VendorFinanceActorRef & {
      partner_kind?: VendorFinancePartnerKind;
      project_id: string;
      period_id?: string | null;
      contract_type: ClassifiedVendorFinanceContractType;
      vendor_id: string;
      entry_type: NormalVendorFinanceEntryType;
      amount_minor: string;
      effective_date: string;
      due_date?: string | null;
      reference_document_no?: string | null;
      apply_tax?: boolean | null;
      tax_rate_bps?: number | null;
      tax_amount_minor?: string | null;
      settle_tax_immediately?: boolean;
      reason: string;
      idempotency_key: string;
      request_fingerprint: string;
    },
  ): Promise<
    VendorFinanceRepoResult<{ entry: VendorFinanceEntryProjection; replayed: boolean }>
  >;

  updateEntryTax(
    input: VendorFinanceActorRef & {
      entry_id: string;
      apply_tax: boolean;
      tax_rate_bps: number | null;
      tax_amount_minor: string | null;
      settle_tax_immediately: boolean;
      reason: string;
      idempotency_key: string;
      request_fingerprint: string;
    },
  ): Promise<
    VendorFinanceRepoResult<{ entry: VendorFinanceEntryProjection; replayed: boolean }>
  >;

  previewEntriesBatch(
    input: VendorFinanceActorRef & {
      items: readonly VendorFinanceBatchEntryInputItem[];
    },
  ): Promise<VendorFinanceRepoResult<VendorFinanceBatchPreviewResponse>>;

  recordEntriesBatch(
    input: VendorFinanceActorRef & {
      items: readonly VendorFinanceBatchEntryInputItem[];
      batch_reason: string;
      idempotency_key: string;
      request_fingerprint: string;
    },
  ): Promise<VendorFinanceRepoResult<VendorFinanceBatchRecordResponse>>;

  fundSharedAdvance(
    input: VendorFinanceActorRef & {
      partner_kind?: VendorFinancePartnerKind;
      vendor_id: string;
      amount_minor: string;
      effective_date: string;
      reason: string;
      idempotency_key: string;
      request_fingerprint: string;
    },
  ): Promise<VendorFinanceRepoResult<VendorFinanceFundSharedAdvanceResponse>>;

  recordVendorRefund(
    input: VendorFinanceActorRef & {
      partner_kind?: VendorFinancePartnerKind;
      vendor_id: string;
      amount_minor: string;
      effective_date: string;
      reason: string;
      idempotency_key: string;
      request_fingerprint: string;
    },
  ): Promise<VendorFinanceRepoResult<VendorFinanceRecordVendorRefundResponse>>;

  applySharedAdvanceOffset(
    input: VendorFinanceActorRef & {
      partner_kind?: VendorFinancePartnerKind;
      vendor_id: string;
      project_id: string;
      period_id?: string | null;
      contract_type: ClassifiedVendorFinanceContractType;
      amount_minor: string;
      effective_date: string;
      reference_document_no?: string | null;
      reason: string;
      idempotency_key: string;
      request_fingerprint: string;
    },
  ): Promise<VendorFinanceRepoResult<VendorFinanceApplySharedAdvanceOffsetResponse>>;

  recordPaymentWithOffset(
    input: VendorFinanceActorRef & {
      partner_kind?: VendorFinancePartnerKind;
      vendor_id: string;
      project_id: string;
      period_id?: string | null;
      contract_type: ClassifiedVendorFinanceContractType;
      payment_amount_minor: string;
      offset_amount_minor: string;
      effective_date: string;
      reference_document_no?: string | null;
      reason: string;
      idempotency_key: string;
      request_fingerprint: string;
    },
  ): Promise<VendorFinanceRepoResult<VendorFinanceRecordPaymentWithOffsetResponse>>;

  reverseEntry(
    input: VendorFinanceActorRef & {
      entry_id: string;
      effective_date: string | null;
      reason: string;
      idempotency_key: string;
      request_fingerprint: string;
    },
  ): Promise<
    VendorFinanceRepoResult<{
      reversal_entry: VendorFinanceEntryProjection;
      reversed_entry: VendorFinanceEntryProjection;
      reversal_movement?: VendorFinanceSharedAdvanceMovementProjection;
      reversed_movement?: VendorFinanceSharedAdvanceMovementProjection;
      shared_advance_balance_minor?: string;
      replayed: boolean;
    }>
  >;

  reverseSharedAdvanceMovement(
    input: VendorFinanceActorRef & {
      movement_id: string;
      effective_date: string | null;
      reason: string;
      idempotency_key: string;
      request_fingerprint: string;
    },
  ): Promise<VendorFinanceRepoResult<VendorFinanceReverseSharedAdvanceMovementResponse>>;

  previewOpeningBatch(
    input: VendorFinanceActorRef & {
      project_id: string;
      contract_type: ClassifiedVendorFinanceContractType;
      cutoff_date: string;
      items: readonly OpeningBatchItemInput[];
    },
  ): Promise<VendorFinanceRepoResult<VendorFinanceOpeningPreviewResponse>>;

  applyOpeningBatch(
    input: VendorFinanceActorRef & {
      project_id: string;
      contract_type: ClassifiedVendorFinanceContractType;
      cutoff_date: string;
      items: readonly OpeningBatchItemInput[];
      reason: string;
      idempotency_key: string;
      request_fingerprint: string;
    },
  ): Promise<VendorFinanceRepoResult<VendorFinanceOpeningApplyResponse>>;

  createReconciliation(
    input: VendorFinanceActorRef & {
      partner_kind?: VendorFinancePartnerKind;
      project_id: string;
      accountant_ref: string | null;
      contract_type: VendorFinanceContractType;
      vendor_id: string;
      as_of_date: string;
      confirmed_balance_minor: string;
      reason: string;
      idempotency_key: string;
      request_fingerprint: string;
    },
  ): Promise<
    VendorFinanceRepoResult<{
      reconciliation: VendorFinanceReconciliationProjection;
      replayed: boolean;
    }>
  >;

  classifyUnclassifiedSubLedger(
    input: VendorFinanceActorRef & {
      partner_kind?: VendorFinancePartnerKind;
      vendor_id: string;
      project_id: string;
      accountant_ref: string | null;
      target_contract_type: ClassifiedVendorFinanceContractType;
      reason: string;
      idempotency_key: string;
      request_fingerprint: string;
    },
  ): Promise<VendorFinanceRepoResult<VendorFinanceClassifySubLedgerResponse>>;

  updatePartnerTaxType(
    input: VendorFinanceActorRef & {
      partner_kind: VendorFinancePartnerKind;
      partner_id: string;
      tax_type: VendorFinanceTaxType | null;
      default_tax_rate_bps?: number | null;
      reason: string | null;
      idempotency_key: string;
      request_fingerprint: string;
    },
  ): Promise<VendorFinanceRepoResult<VendorFinanceUpdatePartnerTaxTypeResponse>>;

  listTaxLedgerItems(
    input: VendorFinanceActorRef & {
      tax_type?: "all" | VendorFinanceTaxType;
      status?: VendorFinanceTaxLedgerStatusFilter;
      partner_kind?: VendorFinancePartnerKindFilter;
      partner_id?: string | null;
      project_id?: string | null;
      period_id?: string | null;
      from_date?: string | null;
      to_date?: string | null;
      limit?: number;
    },
  ): Promise<VendorFinanceRepoResult<VendorFinanceTaxLedgerItemsResponse>>;

  settleTaxEntries(
    input: VendorFinanceActorRef & {
      tax_type: VendorFinanceTaxType;
      entry_ids: readonly string[];
      paid_date: string;
      reference_document_no: string | null;
      period_id: string | null;
      reason: string;
      idempotency_key: string;
      request_fingerprint: string;
    },
  ): Promise<VendorFinanceRepoResult<VendorFinanceSettleTaxEntriesResponse>>;

  reverseTaxSettlement(
    input: VendorFinanceActorRef & {
      settlement_id: string;
      paid_date: string | null;
      reason: string;
      idempotency_key: string;
      request_fingerprint: string;
    },
  ): Promise<VendorFinanceRepoResult<VendorFinanceReverseTaxSettlementResponse>>;

  getBodTaxBacklog(
    actor: VendorFinanceActorRef,
  ): Promise<VendorFinanceRepoResult<VendorFinanceBodTaxBacklogSummary | null>>;

  getMonthlyReport(
    input: VendorFinanceActorRef & {
      period_mode?: VendorFinanceMonthlyPeriodMode | null;
      month: string | null;
      period_id?: string | null;
      from_date?: string | null;
      to_date?: string | null;
      project_id: string | null;
      accountant_ref: string | null;
      vendor_id: string | null;
      partner_id?: string | null;
      partner_kind?: VendorFinancePartnerKindFilter;
      tax_type?: VendorFinanceTaxTypeFilter;
      tax_status?: VendorFinanceMonthlyTaxStatusFilter;
      contract_type?: VendorFinanceContractTypeFilter;
      group_by?: VendorFinanceGroupBy;
    },
  ): Promise<VendorFinanceRepoResult<VendorFinanceMonthlyReportResponse>>;

  listAccountingPeriods(
    input: VendorFinanceActorRef & {
      status?: FinanceAccountingPeriodStatus | null;
    },
  ): Promise<VendorFinanceRepoResult<FinanceListAccountingPeriodsResponse>>;

  createAccountingPeriod(
    input: VendorFinanceActorRef & {
      period_code?: string | null;
      label: string;
      start_date: string;
      end_date: string;
      idempotency_key: string;
      request_fingerprint: string;
    },
  ): Promise<VendorFinanceRepoResult<FinanceAccountingPeriodMutationResponse>>;

  updateAccountingPeriod(
    input: VendorFinanceActorRef & {
      period_id: string;
      expected_version: number;
      label: string;
      start_date: string;
      end_date: string;
      reason: string | null;
      idempotency_key: string;
      request_fingerprint: string;
    },
  ): Promise<VendorFinanceRepoResult<FinanceAccountingPeriodMutationResponse>>;

  deleteAccountingPeriod(
    input: VendorFinanceActorRef & {
      period_id: string;
      expected_version: number;
      reason: string | null;
      idempotency_key: string;
      request_fingerprint: string;
    },
  ): Promise<VendorFinanceRepoResult<FinanceAccountingPeriodDeleteResponse>>;

  closeAccountingPeriod(
    input: VendorFinanceActorRef & {
      period_id: string;
      expected_version: number;
      reason: string | null;
      idempotency_key: string;
      request_fingerprint: string;
    },
  ): Promise<VendorFinanceRepoResult<FinanceAccountingPeriodMutationResponse>>;

  reopenAccountingPeriod(
    input: VendorFinanceActorRef & {
      period_id: string;
      expected_version: number;
      reason: string;
      idempotency_key: string;
      request_fingerprint: string;
    },
  ): Promise<VendorFinanceRepoResult<FinanceAccountingPeriodMutationResponse>>;

  listProjectAccountantsAdmin(
    input: VendorFinanceActorRef & {
      search: string | null;
      include_history: boolean;
      page: number;
      page_size: number;
    },
  ): Promise<VendorFinanceRepoResult<VendorFinanceListProjectAccountantsAdminResponse>>;

  assignProjectAccountantAdmin(
    input: VendorFinanceActorRef & {
      project_id: string;
      accountant_ref: string;
      expected_version: number;
      valid_from: string | null;
      reason: string;
      idempotency_key: string;
      request_fingerprint: string;
    },
  ): Promise<VendorFinanceRepoResult<VendorFinanceAssignProjectAccountantResponse>>;

  endProjectAccountantAdmin(
    input: VendorFinanceActorRef & {
      assignment_id: string;
      expected_version: number;
      valid_to: string | null;
      reason: string;
      idempotency_key: string;
      request_fingerprint: string;
    },
  ): Promise<VendorFinanceRepoResult<VendorFinanceEndProjectAccountantResponse>>;

  reserveEvidence(
    input: VendorFinanceActorRef & {
      target_kind: VendorFinanceEvidenceTargetKind;
      target_id: string;
      mime_type: VendorFinanceEvidenceMimeType;
      size_bytes: number;
      checksum_sha256: string;
      ttl_seconds?: number;
      idempotency_key: string;
      request_fingerprint: string;
    },
  ): Promise<VendorFinanceRepoResult<EvidenceReservationRecord>>;

  getEvidenceReservationInfo(
    input: VendorFinanceActorRef & { evidence_id: string },
  ): Promise<VendorFinanceRepoResult<EvidenceReservationInfoRecord>>;

  finalizeEvidenceReady(
    input: VendorFinanceActorRef & { evidence_id: string },
  ): Promise<VendorFinanceRepoResult<VendorFinanceEvidenceFinalizeResponse>>;

  failEvidenceReservation(
    input: VendorFinanceActorRef & {
      evidence_id: string;
      failure_code: string;
    },
  ): Promise<VendorFinanceRepoResult<{ evidence_id: string; status: "FAILED" }>>;

  expireEvidenceReservation(
    input: VendorFinanceActorRef & {
      evidence_id: string;
      failure_code?: string;
    },
  ): Promise<VendorFinanceRepoResult<{ evidence_id: string; status: "EXPIRED" | "FAILED" }>>;

  getEvidenceDownload(
    input: VendorFinanceActorRef & { evidence_id: string },
  ): Promise<VendorFinanceRepoResult<EvidenceDownloadRecord>>;

  markEvidenceCleaned(
    input: VendorFinanceActorRef & { evidence_id: string },
  ): Promise<VendorFinanceRepoResult<{ evidence_id: string; cleaned: true }>>;
};

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256_HEX_REGEX = /^[0-9a-f]{64}$/i;

const KNOWN_RPC_TOKENS: ReadonlyArray<readonly [string, VendorFinanceErrorCode]> = [
  ["VENDOR_FINANCE_SHARED_ADVANCE_MOVEMENT_TYPE_INVALID", "VENDOR_FINANCE_SHARED_ADVANCE_MOVEMENT_INVALID"],
  ["VENDOR_FINANCE_CONTRACT_TYPE_ALREADY_CLASSIFIED", "VENDOR_FINANCE_CONTRACT_TYPE_ALREADY_CLASSIFIED"],
  ["VENDOR_FINANCE_SHARED_ADVANCE_MOVEMENT_NOT_FOUND", "VENDOR_FINANCE_SHARED_ADVANCE_MOVEMENT_NOT_FOUND"],
  ["VENDOR_FINANCE_SHARED_ADVANCE_MOVEMENT_INVALID", "VENDOR_FINANCE_SHARED_ADVANCE_MOVEMENT_INVALID"],
  ["VENDOR_FINANCE_VENDOR_INACTIVE_ENTRY_FORBIDDEN", "VENDOR_FINANCE_VENDOR_INACTIVE_ENTRY_FORBIDDEN"],
  ["VENDOR_FINANCE_INSUFFICIENT_SUBLEDGER_PAYABLE", "VENDOR_FINANCE_INSUFFICIENT_SUBLEDGER_PAYABLE"],
  ["VENDOR_FINANCE_OPENING_BATCH_DUPLICATE_VENDOR", "VENDOR_FINANCE_OPENING_BATCH_DUPLICATE_VENDOR"],
  ["VENDOR_FINANCE_CONTRACT_TYPE_TARGET_NOT_EMPTY", "VENDOR_FINANCE_CONTRACT_TYPE_TARGET_NOT_EMPTY"],
  ["VENDOR_FINANCE_GLOBAL_ROLE_ALREADY_ASSIGNED", "VENDOR_FINANCE_GLOBAL_ROLE_ALREADY_ASSIGNED"],
  ["VENDOR_FINANCE_GLOBAL_ROLE_VERSION_CONFLICT", "VENDOR_FINANCE_GLOBAL_ROLE_VERSION_CONFLICT"],
  ["VENDOR_FINANCE_EVIDENCE_RESERVATION_EXPIRED", "VENDOR_FINANCE_EVIDENCE_RESERVATION_EXPIRED"],
  ["VENDOR_FINANCE_INSUFFICIENT_SHARED_ADVANCE", "VENDOR_FINANCE_INSUFFICIENT_SHARED_ADVANCE"],
  ["VENDOR_FINANCE_RESET_EVIDENCE_NOT_CLEANED", "VENDOR_FINANCE_RESET_EVIDENCE_NOT_CLEANED"],
  ["VENDOR_FINANCE_PROJECT_ACCOUNTANT_INACTIVE", "VENDOR_FINANCE_PROJECT_ACCOUNTANT_INACTIVE"],
  ["VENDOR_FINANCE_ASSIGNMENT_VERSION_CONFLICT", "VENDOR_FINANCE_ASSIGNMENT_VERSION_CONFLICT"],
  ["VENDOR_FINANCE_EXPORT_ROW_CAP_EXCEEDED", "VENDOR_FINANCE_EXPORT_ROW_CAP_EXCEEDED"],
  ["VENDOR_FINANCE_MOVEMENT_ALREADY_REVERSED", "VENDOR_FINANCE_MOVEMENT_ALREADY_REVERSED"],
  ["VENDOR_FINANCE_VENDOR_ALREADY_INITIALIZED", "VENDOR_FINANCE_VENDOR_ALREADY_INITIALIZED"],
  ["VENDOR_FINANCE_PROJECT_ASSIGNMENT_OVERLAP", "VENDOR_FINANCE_PROJECT_ASSIGNMENT_OVERLAP"],
  ["VENDOR_FINANCE_OPENING_BATCH_SIZE_INVALID", "VENDOR_FINANCE_OPENING_BATCH_SIZE_INVALID"],
  ["VENDOR_FINANCE_EVIDENCE_ALREADY_ATTACHED", "VENDOR_FINANCE_EVIDENCE_ALREADY_ATTACHED"],
  ["VENDOR_FINANCE_EVIDENCE_CHECKSUM_INVALID", "VENDOR_FINANCE_EVIDENCE_CHECKSUM_INVALID"],
  ["VENDOR_FINANCE_PROJECT_ALREADY_ASSIGNED", "VENDOR_FINANCE_PROJECT_ALREADY_ASSIGNED"],
  ["VENDOR_FINANCE_CANNOT_REVERSE_REVERSAL", "VENDOR_FINANCE_CANNOT_REVERSE_REVERSAL"],
  ["VENDOR_FINANCE_RECONCILIATION_NOT_FOUND", "VENDOR_FINANCE_RECONCILIATION_NOT_FOUND"],
  ["VENDOR_FINANCE_ACCOUNTANT_NOT_ELIGIBLE", "VENDOR_FINANCE_ACCOUNT_NOT_ELIGIBLE"],
  ["VENDOR_FINANCE_ENTRY_ALREADY_REVERSED", "VENDOR_FINANCE_ENTRY_ALREADY_REVERSED"],
  ["VENDOR_FINANCE_EVIDENCE_TARGET_INVALID", "VENDOR_FINANCE_EVIDENCE_TARGET_INVALID"],
  ["VENDOR_FINANCE_BATCH_INVALID_ITEMS", "VENDOR_FINANCE_BATCH_INVALID_ITEMS"],
  ["VENDOR_FINANCE_BATCH_LIMIT_EXCEEDED", "VENDOR_FINANCE_BATCH_LIMIT_EXCEEDED"],
  ["VENDOR_FINANCE_BATCH_ROW_INVALID", "VENDOR_FINANCE_BATCH_ROW_INVALID"],
  ["VENDOR_FINANCE_REFERENCE_DOC_INVALID", "VENDOR_FINANCE_REFERENCE_DOC_INVALID"],
  ["VENDOR_FINANCE_REVERSAL_DATE_INVALID", "VENDOR_FINANCE_REVERSAL_DATE_INVALID"],
  ["VENDOR_FINANCE_TAX_SETTLEMENT_ALREADY_REVERSED", "VENDOR_FINANCE_TAX_SETTLEMENT_ALREADY_REVERSED"],
  ["VENDOR_FINANCE_TAX_SETTLEMENT_ENTRY_INELIGIBLE", "VENDOR_FINANCE_TAX_SETTLEMENT_ENTRY_INELIGIBLE"],
  ["VENDOR_FINANCE_TAX_SETTLEMENT_DUPLICATE_ENTRY", "VENDOR_FINANCE_TAX_SETTLEMENT_DUPLICATE_ENTRY"],
  ["VENDOR_FINANCE_TAX_NOT_ALLOWED_ON_ENTRY_TYPE", "VENDOR_FINANCE_TAX_NOT_ALLOWED_ON_ENTRY_TYPE"],
  ["VENDOR_FINANCE_IMMEDIATE_TAX_SETTLE_INVALID", "VENDOR_FINANCE_IMMEDIATE_TAX_SETTLE_INVALID"],
  ["VENDOR_FINANCE_TAX_PAID_DATE_BEFORE_ENTRY", "VENDOR_FINANCE_TAX_PAID_DATE_BEFORE_ENTRY"],
  ["VENDOR_FINANCE_ENTRY_TAX_ALREADY_SETTLED", "VENDOR_FINANCE_ENTRY_TAX_ALREADY_SETTLED"],
  ["VENDOR_FINANCE_PARTNER_TAX_TYPE_REQUIRED", "VENDOR_FINANCE_PARTNER_TAX_TYPE_REQUIRED"],
  ["VENDOR_FINANCE_TAX_SETTLEMENT_NOT_FOUND", "VENDOR_FINANCE_TAX_SETTLEMENT_NOT_FOUND"],
  ["VENDOR_FINANCE_TAX_SETTLEMENT_EMPTY", "VENDOR_FINANCE_TAX_SETTLEMENT_EMPTY"],
  ["VENDOR_FINANCE_TAX_ALREADY_SETTLED", "VENDOR_FINANCE_TAX_ALREADY_SETTLED"],
  ["VENDOR_FINANCE_TAX_AMOUNT_INVALID", "VENDOR_FINANCE_TAX_AMOUNT_INVALID"],
  ["VENDOR_FINANCE_TAX_RATE_INVALID", "VENDOR_FINANCE_TAX_RATE_INVALID"],
  ["VENDOR_FINANCE_PARTNER_KIND_INVALID", "VENDOR_FINANCE_PARTNER_KIND_INVALID"],
  ["VENDOR_FINANCE_TAX_TYPE_INVALID", "VENDOR_FINANCE_TAX_TYPE_INVALID"],
  ["VENDOR_FINANCE_DUE_DATE_NOT_ALLOWED", "VENDOR_FINANCE_DUE_DATE_NOT_ALLOWED"],
  ["FINANCE_PERIOD_VERSION_CONFLICT", "FINANCE_PERIOD_VERSION_CONFLICT"],
  ["FINANCE_PERIOD_ALREADY_CLOSED", "FINANCE_PERIOD_ALREADY_CLOSED"],
  ["FINANCE_PERIOD_ALREADY_OPEN", "FINANCE_PERIOD_ALREADY_OPEN"],
  ["FINANCE_PERIOD_CODE_EXISTS", "FINANCE_PERIOD_CODE_EXISTS"],
  ["FINANCE_PERIOD_LABEL_INVALID", "FINANCE_PERIOD_LABEL_INVALID"],
  ["FINANCE_PERIOD_QUERY_INVALID", "FINANCE_PERIOD_QUERY_INVALID"],
  ["FINANCE_PERIOD_CODE_INVALID", "FINANCE_PERIOD_CODE_INVALID"],
  ["FINANCE_PERIOD_NOT_FOUND", "FINANCE_PERIOD_NOT_FOUND"],
  ["FINANCE_PERIOD_OVERLAP", "FINANCE_PERIOD_OVERLAP"],
  ["FINANCE_PERIOD_INVALID", "FINANCE_PERIOD_INVALID"],
  ["FINANCE_PERIOD_REQUIRED", "FINANCE_PERIOD_REQUIRED"],
  ["FINANCE_PERIOD_CLOSED", "FINANCE_PERIOD_CLOSED"],
  ["FINANCE_PERIOD_NOT_EMPTY", "FINANCE_PERIOD_NOT_EMPTY"],
  ["FINANCE_PERIOD_DATES_LOCKED_BY_ENTRIES", "FINANCE_PERIOD_DATES_LOCKED_BY_ENTRIES"],
  ["VENDOR_FINANCE_CONTRACT_TYPE_INVALID", "VENDOR_FINANCE_CONTRACT_TYPE_INVALID"],
  ["VENDOR_FINANCE_PROJECT_ACCESS_DENIED", "VENDOR_FINANCE_PROJECT_ACCESS_DENIED"],
  ["VENDOR_FINANCE_OPENING_BATCH_INVALID", "VENDOR_FINANCE_OPENING_BATCH_INVALID"],
  ["VENDOR_FINANCE_EVIDENCE_MIME_INVALID", "VENDOR_FINANCE_EVIDENCE_MIME_INVALID"],
  ["VENDOR_FINANCE_EVIDENCE_SIZE_INVALID", "VENDOR_FINANCE_EVIDENCE_SIZE_INVALID"],
  ["VENDOR_FINANCE_GLOBAL_ROLE_NOT_FOUND", "VENDOR_FINANCE_GLOBAL_ROLE_NOT_FOUND"],
  ["VENDOR_FINANCE_IDEMPOTENCY_CONFLICT", "VENDOR_FINANCE_IDEMPOTENCY_CONFLICT"],
  ["VENDOR_FINANCE_ACCOUNT_NOT_ELIGIBLE", "VENDOR_FINANCE_ACCOUNT_NOT_ELIGIBLE"],
  ["VENDOR_FINANCE_ASSIGNMENT_NOT_FOUND", "VENDOR_FINANCE_ASSIGNMENT_NOT_FOUND"],
  ["VENDOR_FINANCE_GLOBAL_ROLE_OVERLAP", "VENDOR_FINANCE_GLOBAL_ROLE_OVERLAP"],
  ["VENDOR_FINANCE_GLOBAL_ROLE_INVALID", "VENDOR_FINANCE_GLOBAL_ROLE_INVALID"],
  ["VENDOR_FINANCE_SUBLEDGER_NOT_FOUND", "VENDOR_FINANCE_SUBLEDGER_NOT_FOUND"],
  ["VENDOR_FINANCE_OPENING_BATCH_EMPTY", "VENDOR_FINANCE_OPENING_BATCH_EMPTY"],
  ["VENDOR_FINANCE_IDEMPOTENCY_INVALID", "IDEMPOTENCY_KEY_INVALID"],
  ["VENDOR_FINANCE_PROJECT_UNASSIGNED", "VENDOR_FINANCE_PROJECT_UNASSIGNED"],
  ["VENDOR_FINANCE_ASSIGNMENT_INVALID", "VENDOR_FINANCE_ASSIGNMENT_INVALID"],
  ["VENDOR_FINANCE_EVIDENCE_NOT_FOUND", "VENDOR_FINANCE_EVIDENCE_NOT_FOUND"],
  ["VENDOR_FINANCE_ENTRY_TYPE_INVALID", "VENDOR_FINANCE_ENTRY_TYPE_INVALID"],
  ["VENDOR_FINANCE_PROJECT_NOT_FOUND", "VENDOR_FINANCE_PROJECT_NOT_FOUND"],
  ["VENDOR_FINANCE_PROJECT_INACTIVE", "VENDOR_FINANCE_PROJECT_INACTIVE"],
  ["VENDOR_FINANCE_RECONCILE_DENIED", "VENDOR_FINANCE_RECONCILE_DENIED"],
  ["VENDOR_FINANCE_VENDOR_NOT_FOUND", "VENDOR_FINANCE_VENDOR_NOT_FOUND"],
  ["VENDOR_FINANCE_EVIDENCE_INVALID", "VENDOR_FINANCE_EVIDENCE_TARGET_INVALID"],
  ["VENDOR_FINANCE_PROJECT_INVALID", "VENDOR_FINANCE_PROJECT_INVALID"],
  ["VENDOR_FINANCE_ENTRY_NOT_FOUND", "VENDOR_FINANCE_ENTRY_NOT_FOUND"],
  ["VENDOR_FINANCE_AMOUNT_OVERFLOW", "VENDOR_FINANCE_AMOUNT_OVERFLOW"],
  ["VENDOR_FINANCE_AMOUNT_INVALID", "VENDOR_FINANCE_AMOUNT_INVALID"],
  ["VENDOR_FINANCE_REASON_INVALID", "VENDOR_FINANCE_REASON_INVALID"],
  ["VENDOR_FINANCE_SEARCH_INVALID", "VENDOR_FINANCE_SEARCH_INVALID"],
  ["VENDOR_FINANCE_VENDOR_INVALID", "VENDOR_FINANCE_VENDOR_INVALID"],
  ["VENDOR_FINANCE_ACCESS_DENIED", "VENDOR_FINANCE_ACCESS_DENIED"],
  ["VENDOR_FINANCE_RECORD_DENIED", "VENDOR_FINANCE_RECORD_DENIED"],
  ["VENDOR_FINANCE_ADMIN_DENIED", "VENDOR_FINANCE_ADMIN_DENIED"],
  ["VENDOR_FINANCE_QUERY_INVALID", "VENDOR_FINANCE_QUERY_INVALID"],
  ["VENDOR_FINANCE_ENTRY_INVALID", "VENDOR_FINANCE_ENTRY_INVALID"],
  ["VENDOR_FINANCE_DATE_INVALID", "VENDOR_FINANCE_DATE_INVALID"],
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length && actual.every((k, i) => k === expected[i]);
}

function serviceRoleRpc(): VendorFinanceRpcCaller {
  const clientPromise = import("../supabase/server").then(({ createServiceSupabaseClient }) =>
    createServiceSupabaseClient(),
  );
  return async (name, args) => (await clientPromise).rpc(name, args);
}

export function classifyVendorFinanceRpcError(
  error: { code?: string; message?: string },
  mode: "read" | "mutation",
): VendorFinanceErrorCode {
  const trimmed = typeof error.message === "string" ? error.message.trim() : "";

  for (const [token, mapped] of KNOWN_RPC_TOKENS) {
    if (trimmed === token) {
      return mapped;
    }
  }
  for (const [token, mapped] of KNOWN_RPC_TOKENS) {
    if (trimmed.includes(token)) {
      return mapped;
    }
  }

  if (trimmed.includes("actor mapping denied")) {
    return "ACTOR_NOT_AVAILABLE";
  }
  if (
    trimmed.includes("admin capability denied") ||
    trimmed.includes("AUTHZ_FORBIDDEN") ||
    trimmed.includes("actor is not a Full Admin")
  ) {
    return "VENDOR_FINANCE_ADMIN_DENIED";
  }

  if (error.code === "42501") {
    return mode === "mutation"
      ? "VENDOR_FINANCE_RECORD_DENIED"
      : "VENDOR_FINANCE_ACCESS_DENIED";
  }
  if (error.code === "P0002") {
    return "VENDOR_FINANCE_VENDOR_NOT_FOUND";
  }
  if (error.code === "22003") {
    return "VENDOR_FINANCE_AMOUNT_OVERFLOW";
  }
  if (error.code === "23505") {
    if (trimmed.includes("vendor_finance_tax_settlement_items_active_entry_uidx")) {
      return "VENDOR_FINANCE_TAX_ALREADY_SETTLED";
    }
    if (trimmed.includes("overlap") || trimmed.includes("finance_accounting_periods")) {
      return "FINANCE_PERIOD_OVERLAP";
    }
    return "VENDOR_FINANCE_IDEMPOTENCY_CONFLICT";
  }
  if (error.code === "PT409") {
    return "FINANCE_PERIOD_VERSION_CONFLICT";
  }
  if (error.code === "P0001") {
    if (trimmed.includes("CLOSED")) return "FINANCE_PERIOD_CLOSED";
  }
  if (error.code === "40900") {
    return "VENDOR_FINANCE_EVIDENCE_RESERVATION_EXPIRED";
  }
  if (error.code === "22023" || error.code === "23514") {
    return mode === "mutation"
      ? "VENDOR_FINANCE_PAYLOAD_INVALID"
      : "VENDOR_FINANCE_QUERY_INVALID";
  }

  return "VENDOR_FINANCE_UNAVAILABLE";
}

function projectEvidenceReservationRecord(value: unknown): EvidenceReservationRecord | null {
  if (
    !isRecord(value) ||
    !exactKeys(value, ["reservation", "superseded_storage_keys", "replayed"]) ||
    !isRecord(value.reservation) ||
    !exactKeys(value.reservation, [
      "evidence_id",
      "target_kind",
      "target_id",
      "status",
      "storage_key",
      "mime_type",
      "size_bytes",
      "checksum_sha256",
      "reserved_at",
      "expires_at",
    ]) ||
    !Array.isArray(value.superseded_storage_keys) ||
    typeof value.replayed !== "boolean"
  ) {
    return null;
  }

  const r = value.reservation;
  if (
    typeof r.evidence_id !== "string" ||
    !UUID_REGEX.test(r.evidence_id) ||
    (r.target_kind !== "ENTRY" && r.target_kind !== "RECONCILIATION") ||
    typeof r.target_id !== "string" ||
    !UUID_REGEX.test(r.target_id) ||
    r.status !== "RESERVED" ||
    !isOpaqueVfinEvidenceStorageKey(r.storage_key) ||
    (r.mime_type !== "image/jpeg" && r.mime_type !== "image/png") ||
    typeof r.size_bytes !== "number" ||
    !Number.isSafeInteger(r.size_bytes) ||
    r.size_bytes < 1 ||
    r.size_bytes > VENDOR_FINANCE_EVIDENCE_MAX_BYTES ||
    typeof r.checksum_sha256 !== "string" ||
    !SHA256_HEX_REGEX.test(r.checksum_sha256) ||
    typeof r.reserved_at !== "string" ||
    r.reserved_at.length === 0 ||
    typeof r.expires_at !== "string" ||
    r.expires_at.length === 0
  ) {
    return null;
  }

  const superseded: string[] = [];
  for (const item of value.superseded_storage_keys) {
    if (!isOpaqueVfinEvidenceStorageKey(item)) {
      return null;
    }
    superseded.push(item);
  }

  return {
    reservation: {
      evidence_id: r.evidence_id.toLowerCase(),
      target_kind: r.target_kind,
      target_id: r.target_id.toLowerCase(),
      status: "RESERVED",
      storage_key: r.storage_key,
      mime_type: r.mime_type,
      size_bytes: r.size_bytes,
      checksum_sha256: r.checksum_sha256.toLowerCase(),
      reserved_at: r.reserved_at,
      expires_at: r.expires_at,
    },
    superseded_storage_keys: superseded,
    replayed: value.replayed,
  };
}

function projectEvidenceReservationInfoRecord(
  value: unknown,
): EvidenceReservationInfoRecord | null {
  if (
    !isRecord(value) ||
    !exactKeys(value, [
      "evidence_id",
      "target_kind",
      "target_id",
      "status",
      "storage_key",
      "mime_type",
      "size_bytes",
      "checksum_sha256",
      "expires_at",
      "finalized_at",
      "is_expired",
    ])
  ) {
    return null;
  }

  if (
    typeof value.evidence_id !== "string" ||
    !UUID_REGEX.test(value.evidence_id) ||
    (value.target_kind !== "ENTRY" && value.target_kind !== "RECONCILIATION") ||
    typeof value.target_id !== "string" ||
    !UUID_REGEX.test(value.target_id) ||
    (value.status !== "RESERVED" &&
      value.status !== "READY" &&
      value.status !== "FAILED" &&
      value.status !== "EXPIRED") ||
    !isOpaqueVfinEvidenceStorageKey(value.storage_key) ||
    (value.mime_type !== "image/jpeg" && value.mime_type !== "image/png") ||
    typeof value.size_bytes !== "number" ||
    !Number.isSafeInteger(value.size_bytes) ||
    value.size_bytes < 1 ||
    value.size_bytes > VENDOR_FINANCE_EVIDENCE_MAX_BYTES ||
    typeof value.checksum_sha256 !== "string" ||
    !SHA256_HEX_REGEX.test(value.checksum_sha256) ||
    typeof value.expires_at !== "string" ||
    value.expires_at.length === 0 ||
    (value.finalized_at !== null &&
      (typeof value.finalized_at !== "string" || value.finalized_at.length === 0)) ||
    typeof value.is_expired !== "boolean"
  ) {
    return null;
  }

  return {
    evidence_id: value.evidence_id.toLowerCase(),
    target_kind: value.target_kind,
    target_id: value.target_id.toLowerCase(),
    status: value.status,
    storage_key: value.storage_key,
    mime_type: value.mime_type,
    size_bytes: value.size_bytes,
    checksum_sha256: value.checksum_sha256.toLowerCase(),
    expires_at: value.expires_at,
    finalized_at: value.finalized_at,
    is_expired: value.is_expired,
  };
}

function projectEvidenceFinalizeRecord(
  value: unknown,
): VendorFinanceEvidenceFinalizeResponse | null {
  if (
    !isRecord(value) ||
    !exactKeys(value, ["evidence", "replayed"]) ||
    !isRecord(value.evidence) ||
    typeof value.replayed !== "boolean"
  ) {
    return null;
  }

  const ev = value.evidence;
  if (
    !exactKeys(ev, [
      "evidence_id",
      "target_kind",
      "target_id",
      "status",
      "mime_type",
      "size_bytes",
      "checksum_sha256",
      "finalized_at",
    ]) ||
    (ev.target_kind !== "ENTRY" && ev.target_kind !== "RECONCILIATION") ||
    typeof ev.target_id !== "string" ||
    !UUID_REGEX.test(ev.target_id)
  ) {
    return null;
  }

  const summary = projectEvidenceSummary({
    evidence_id: ev.evidence_id,
    status: ev.status,
    mime_type: ev.mime_type,
    size_bytes: ev.size_bytes,
    checksum_sha256: ev.checksum_sha256,
    finalized_at: ev.finalized_at,
  });
  if (!summary) return null;

  return {
    evidence: {
      ...summary,
      target_kind: ev.target_kind,
      target_id: ev.target_id.toLowerCase(),
    },
    replayed: value.replayed,
  };
}

function projectEvidenceDownloadRecord(value: unknown): EvidenceDownloadRecord | null {
  if (
    !isRecord(value) ||
    !exactKeys(value, [
      "evidence_id",
      "target_kind",
      "target_id",
      "storage_key",
      "mime_type",
      "size_bytes",
      "checksum_sha256",
      "finalized_at",
    ])
  ) {
    return null;
  }

  if (
    typeof value.evidence_id !== "string" ||
    !UUID_REGEX.test(value.evidence_id) ||
    (value.target_kind !== "ENTRY" && value.target_kind !== "RECONCILIATION") ||
    typeof value.target_id !== "string" ||
    !UUID_REGEX.test(value.target_id) ||
    !isOpaqueVfinEvidenceStorageKey(value.storage_key) ||
    (value.mime_type !== "image/jpeg" && value.mime_type !== "image/png") ||
    typeof value.size_bytes !== "number" ||
    !Number.isSafeInteger(value.size_bytes) ||
    value.size_bytes < 1 ||
    value.size_bytes > VENDOR_FINANCE_EVIDENCE_MAX_BYTES ||
    typeof value.checksum_sha256 !== "string" ||
    !SHA256_HEX_REGEX.test(value.checksum_sha256) ||
    typeof value.finalized_at !== "string" ||
    value.finalized_at.length === 0
  ) {
    return null;
  }

  return {
    evidence_id: value.evidence_id.toLowerCase(),
    target_kind: value.target_kind,
    target_id: value.target_id.toLowerCase(),
    storage_key: value.storage_key,
    mime_type: value.mime_type,
    size_bytes: value.size_bytes,
    checksum_sha256: value.checksum_sha256.toLowerCase(),
    finalized_at: value.finalized_at,
  };
}

export function createVendorFinanceRepository(
  rpc?: VendorFinanceRpcCaller,
): VendorFinanceRepository {
  let resolvedRpc = rpc;

  async function callProjected<T>(
    operation: string,
    mode: "read" | "mutation",
    fnName: string,
    args: Record<string, unknown>,
    projector: (raw: unknown) => T | null,
  ): Promise<VendorFinanceRepoResult<T>> {
    try {
      resolvedRpc ??= serviceRoleRpc();
      const result = await resolvedRpc(fnName, args);
      if (result.error) {
        return {
          ok: false,
          code: classifyVendorFinanceRpcError(result.error, mode),
        };
      }
      const projected = projector(result.data);
      if (!projected) {
        console.error(`[vendor-finance] ${operation} returned non-canonical projection`);
        return { ok: false, code: "VENDOR_FINANCE_UNAVAILABLE" };
      }
      return { ok: true, data: projected };
    } catch {
      console.error(`[vendor-finance] ${operation} RPC failed`);
      return { ok: false, code: "VENDOR_FINANCE_UNAVAILABLE" };
    }
  }

  return {
    getActorAccess(actor) {
      return callProjected(
        "getActorAccess",
        "read",
        "vendor_finance_get_actor_access",
        {
          p_auth_subject: actor.auth_subject,
          p_app_user_id: actor.app_user_id,
        },
        projectActorAccess,
      );
    },

    listContextOptions(actor) {
      return callProjected(
        "listContextOptions",
        "read",
        "vendor_finance_list_actor_context_options",
        {
          p_auth_subject: actor.auth_subject,
          p_app_user_id: actor.app_user_id,
        },
        projectActorContextOptions,
      );
    },

    listVendors(input) {
      return callProjected(
        "listVendors",
        "read",
        "vendor_finance_list_vendors",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_search: input.search,
          p_active_filter: input.active,
          p_balance_filter: input.balance_filter,
          p_project_id: input.project_id,
          p_accountant_user_id: input.accountant_ref,
          p_ledger_scope: input.ledger_scope ?? "all",
          p_page: input.page,
          p_page_size: input.page_size,
          p_contract_type: input.contract_type ?? "all",
          ...(input.partner_kind && input.partner_kind !== "ALL"
            ? { p_partner_kind: input.partner_kind }
            : {}),
          ...(input.tax_type && input.tax_type !== "all"
            ? { p_tax_type: input.tax_type }
            : {}),
          ...(input.group_by && input.group_by !== "partner"
            ? { p_group_by: input.group_by }
            : {}),
          ...(input.overdue_only ? { p_overdue_only: true } : {}),
          ...(input.period_mode ? { p_period_mode: input.period_mode } : {}),
          ...(input.period_id ? { p_period_id: input.period_id } : {}),
          ...(input.month ? { p_month: input.month } : {}),
          ...(input.from_date ? { p_from_date: input.from_date } : {}),
          ...(input.to_date ? { p_to_date: input.to_date } : {}),
        },
        projectVendorFinanceVendorList,
      );
    },

    exportVendors(input) {
      return callProjected(
        "exportVendors",
        "read",
        "vendor_finance_export_vendors",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_search: input.search,
          p_active_filter: input.active,
          p_balance_filter: input.balance_filter,
          p_project_id: input.project_id,
          p_accountant_user_id: input.accountant_ref,
          p_ledger_scope: input.ledger_scope ?? "all",
          p_contract_type: input.contract_type ?? "all",
          ...(input.partner_kind && input.partner_kind !== "ALL"
            ? { p_partner_kind: input.partner_kind }
            : {}),
          ...(input.tax_type && input.tax_type !== "all"
            ? { p_tax_type: input.tax_type }
            : {}),
          ...(input.overdue_only ? { p_overdue_only: true } : {}),
          p_group_by: input.group_by ?? "partner",
          ...(input.period_mode ? { p_period_mode: input.period_mode } : {}),
          ...(input.period_id ? { p_period_id: input.period_id } : {}),
          ...(input.month ? { p_month: input.month } : {}),
          ...(input.from_date ? { p_from_date: input.from_date } : {}),
          ...(input.to_date ? { p_to_date: input.to_date } : {}),
        },
        projectVendorFinanceVendorExport,
      );
    },

    getVendor(input) {
      return callProjected(
        "getVendor",
        "read",
        "vendor_finance_get_vendor",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_vendor_id: input.vendor_id,
          p_project_id: input.project_id ?? null,
          p_accountant_user_id: input.accountant_ref ?? null,
          p_ledger_scope: input.ledger_scope ?? null,
          p_contract_type: input.contract_type ?? null,
          ...(input.partner_kind && input.partner_kind !== "VENDOR"
            ? { p_partner_kind: input.partner_kind, p_partner_id: input.vendor_id }
            : {}),
        },
        projectVendorFinanceVendorDetail,
      );
    },

    listVendorEntries(input) {
      return callProjected(
        "listVendorEntries",
        "read",
        "vendor_finance_list_vendor_entries",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_vendor_id: input.vendor_id,
          p_before_sequence: input.before_sequence,
          p_entry_type: input.entry_type,
          p_page_size: input.page_size,
          p_project_id: input.project_id ?? null,
          p_accountant_user_id: input.accountant_ref ?? null,
          p_ledger_scope: input.ledger_scope ?? null,
          p_month: input.month ?? null,
          p_contract_type: input.contract_type ?? null,
          ...(input.partner_kind && input.partner_kind !== "VENDOR"
            ? { p_partner_kind: input.partner_kind, p_partner_id: input.vendor_id }
            : {}),
          ...(input.period_id ? { p_period_id: input.period_id } : {}),
          ...(input.from_date ? { p_from_date: input.from_date } : {}),
          ...(input.to_date ? { p_to_date: input.to_date } : {}),
          ...(input.due_status ? { p_due_status: input.due_status } : {}),
        },
        (raw) =>
          projectVendorFinanceEntriesPage(raw, {
            partner_kind: input.partner_kind ?? "VENDOR",
            project_id: input.project_id ?? null,
            accountant_ref: input.accountant_ref ?? null,
            ledger_scope: input.ledger_scope ?? null,
            contract_type: input.contract_type ?? null,
            month: input.month ?? null,
            period_id: input.period_id ?? null,
            from_date: input.from_date ?? null,
            to_date: input.to_date ?? null,
            due_status: input.due_status ?? null,
          }),
      );
    },

    getEntry(input) {
      return callProjected(
        "getEntry",
        "read",
        "vendor_finance_get_entry",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_entry_id: input.entry_id,
        },
        projectVendorFinanceSingleEntry,
      );
    },

    listVendorReconciliations(input) {
      return callProjected(
        "listVendorReconciliations",
        "read",
        "vendor_finance_list_vendor_reconciliations",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_vendor_id: input.vendor_id,
          p_page: input.page,
          p_page_size: input.page_size,
          p_project_id: input.project_id ?? null,
          p_accountant_user_id: input.accountant_ref ?? null,
          p_ledger_scope: input.ledger_scope ?? null,
          p_contract_type: input.contract_type ?? null,
          ...(input.partner_kind && input.partner_kind !== "VENDOR"
            ? { p_partner_kind: input.partner_kind, p_partner_id: input.vendor_id }
            : {}),
        },
        projectVendorReconciliationsPage,
      );
    },

    listSharedAdvanceMovements(input) {
      return callProjected(
        "listSharedAdvanceMovements",
        "read",
        "vendor_finance_list_shared_advance_movements",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_vendor_id: input.vendor_id,
          p_before_sequence: input.before_sequence,
          p_movement_type: input.movement_type,
          p_page_size: input.page_size,
          ...(input.partner_kind && input.partner_kind !== "VENDOR"
            ? { p_partner_kind: input.partner_kind, p_partner_id: input.vendor_id }
            : {}),
        },
        (raw) =>
          projectSharedAdvanceMovementsPage(
            raw,
            input.movement_type,
            input.partner_kind ?? "VENDOR",
          ),
      );
    },

    fundSharedAdvance(input) {
      return callProjected(
        "fundSharedAdvance",
        "mutation",
        "vendor_finance_fund_shared_advance",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_vendor_id: input.vendor_id,
          p_amount_minor: input.amount_minor,
          p_effective_date: input.effective_date,
          p_reason: input.reason,
          p_idempotency_key: input.idempotency_key,
          p_request_fingerprint: input.request_fingerprint,
          ...(input.partner_kind && input.partner_kind !== "VENDOR"
            ? { p_partner_kind: input.partner_kind, p_partner_id: input.vendor_id }
            : {}),
        },
        projectFundSharedAdvanceMutation,
      );
    },

    recordVendorRefund(input) {
      return callProjected(
        "recordVendorRefund",
        "mutation",
        "vendor_finance_record_vendor_refund",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_vendor_id: input.vendor_id,
          p_amount_minor: input.amount_minor,
          p_effective_date: input.effective_date,
          p_reason: input.reason,
          p_idempotency_key: input.idempotency_key,
          p_request_fingerprint: input.request_fingerprint,
          ...(input.partner_kind && input.partner_kind !== "VENDOR"
            ? { p_partner_kind: input.partner_kind, p_partner_id: input.vendor_id }
            : {}),
        },
        projectRecordVendorRefundMutation,
      );
    },

    applySharedAdvanceOffset(input) {
      return callProjected(
        "applySharedAdvanceOffset",
        "mutation",
        "vendor_finance_apply_shared_advance_offset",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_vendor_id: input.vendor_id,
          p_project_id: input.project_id,
          p_contract_type: input.contract_type,
          p_amount_minor: input.amount_minor,
          p_effective_date: input.effective_date,
          p_reason: input.reason,
          p_idempotency_key: input.idempotency_key,
          p_request_fingerprint: input.request_fingerprint,
          ...(input.partner_kind && input.partner_kind !== "VENDOR"
            ? { p_partner_kind: input.partner_kind, p_partner_id: input.vendor_id }
            : {}),
          ...(input.reference_document_no
            ? { p_reference_document_no: input.reference_document_no }
            : {}),
          ...(input.period_id !== undefined ? { p_period_id: input.period_id } : {}),
        },
        projectApplySharedAdvanceOffsetMutation,
      );
    },

    recordPaymentWithOffset(input) {
      return callProjected(
        "recordPaymentWithOffset",
        "mutation",
        "vendor_finance_record_payment_with_offset",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_vendor_id: input.vendor_id,
          p_project_id: input.project_id,
          p_contract_type: input.contract_type,
          p_payment_amount_minor: input.payment_amount_minor,
          p_offset_amount_minor: input.offset_amount_minor,
          p_effective_date: input.effective_date,
          p_reason: input.reason,
          p_idempotency_key: input.idempotency_key,
          p_request_fingerprint: input.request_fingerprint,
          ...(input.partner_kind && input.partner_kind !== "VENDOR"
            ? { p_partner_kind: input.partner_kind, p_partner_id: input.vendor_id }
            : {}),
          ...(input.reference_document_no
            ? { p_reference_document_no: input.reference_document_no }
            : {}),
          ...(input.period_id !== undefined ? { p_period_id: input.period_id } : {}),
        },
        projectRecordPaymentWithOffsetMutation,
      );
    },

    reverseSharedAdvanceMovement(input) {
      return callProjected(
        "reverseSharedAdvanceMovement",
        "mutation",
        "vendor_finance_reverse_shared_advance_movement",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_movement_id: input.movement_id,
          p_effective_date: input.effective_date,
          p_reason: input.reason,
          p_idempotency_key: input.idempotency_key,
          p_request_fingerprint: input.request_fingerprint,
        },
        projectReverseSharedAdvanceMovementMutation,
      );
    },

    recordEntry(input) {
      return callProjected(
        "recordEntry",
        "mutation",
        "vendor_finance_record_entry",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_vendor_id: input.vendor_id,
          p_project_id: input.project_id,
          p_entry_type: input.entry_type,
          p_amount_minor: input.amount_minor,
          p_effective_date: input.effective_date,
          p_reason: input.reason,
          p_idempotency_key: input.idempotency_key,
          p_request_fingerprint: input.request_fingerprint,
          p_contract_type: input.contract_type,
          ...(input.partner_kind && input.partner_kind !== "VENDOR"
            ? { p_partner_kind: input.partner_kind, p_partner_id: input.vendor_id }
            : {}),
          ...(input.due_date ? { p_due_date: input.due_date } : {}),
          ...(input.reference_document_no
            ? { p_reference_document_no: input.reference_document_no }
            : {}),
          ...(input.period_id !== undefined ? { p_period_id: input.period_id } : {}),
          ...(input.apply_tax !== undefined ? { p_apply_tax: input.apply_tax } : {}),
          ...(input.tax_rate_bps !== undefined ? { p_tax_rate_bps: input.tax_rate_bps } : {}),
          ...(input.tax_amount_minor !== undefined
            ? { p_tax_amount_minor: input.tax_amount_minor }
            : {}),
          ...(input.settle_tax_immediately !== undefined
            ? { p_settle_tax_immediately: input.settle_tax_immediately }
            : {}),
        },
        projectRecordEntryMutation,
      );
    },

    updateEntryTax(input) {
      return callProjected(
        "updateEntryTax",
        "mutation",
        "vendor_finance_update_entry_tax_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_entry_id: input.entry_id,
          p_apply_tax: input.apply_tax,
          p_tax_rate_bps: input.tax_rate_bps,
          p_tax_amount_minor: input.tax_amount_minor,
          p_settle_tax_immediately: input.settle_tax_immediately,
          p_reason: input.reason,
          p_idempotency_key: input.idempotency_key,
          p_request_fingerprint: input.request_fingerprint,
        },
        projectUpdateEntryTaxMutation,
      );
    },

    previewEntriesBatch(input) {
      return callProjected(
        "previewEntriesBatch",
        "read",
        "vendor_finance_preview_entries_batch",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_items: input.items.map((item) => ({
            ...(item.row_number !== undefined ? { row_number: item.row_number } : {}),
            partner_kind: item.partner_kind,
            partner_id: item.partner_id,
            project_id: item.project_id,
            period_id: item.period_id,
            contract_type: item.contract_type,
            entry_type: item.entry_type,
            amount_minor: item.amount_minor,
            effective_date: item.effective_date,
            due_date: item.due_date,
            reference_document_no: item.reference_document_no,
            ...(item.apply_tax !== undefined ? { apply_tax: item.apply_tax } : {}),
            ...(item.tax_rate_bps !== undefined ? { tax_rate_bps: item.tax_rate_bps } : {}),
            ...(item.tax_amount_minor !== undefined
              ? { tax_amount_minor: item.tax_amount_minor }
              : {}),
            ...(item.settle_tax_immediately !== undefined
              ? { settle_tax_immediately: item.settle_tax_immediately }
              : {}),
            reason: item.reason,
          })),
        },
        projectVendorFinanceBatchPreviewResponse,
      );
    },

    recordEntriesBatch(input) {
      return callProjected(
        "recordEntriesBatch",
        "mutation",
        "vendor_finance_record_entries_batch",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_items: input.items.map((item) => ({
            ...(item.row_number !== undefined ? { row_number: item.row_number } : {}),
            partner_kind: item.partner_kind,
            partner_id: item.partner_id,
            project_id: item.project_id,
            period_id: item.period_id,
            contract_type: item.contract_type,
            entry_type: item.entry_type,
            amount_minor: item.amount_minor,
            effective_date: item.effective_date,
            due_date: item.due_date,
            reference_document_no: item.reference_document_no,
            ...(item.apply_tax !== undefined ? { apply_tax: item.apply_tax } : {}),
            ...(item.tax_rate_bps !== undefined ? { tax_rate_bps: item.tax_rate_bps } : {}),
            ...(item.tax_amount_minor !== undefined
              ? { tax_amount_minor: item.tax_amount_minor }
              : {}),
            ...(item.settle_tax_immediately !== undefined
              ? { settle_tax_immediately: item.settle_tax_immediately }
              : {}),
            reason: item.reason,
          })),
          p_batch_reason: input.batch_reason,
          p_idempotency_key: input.idempotency_key,
          p_request_fingerprint: input.request_fingerprint,
        },
        projectVendorFinanceBatchRecordResponse,
      );
    },

    reverseEntry(input) {
      return callProjected(
        "reverseEntry",
        "mutation",
        "vendor_finance_reverse_entry",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_entry_id: input.entry_id,
          p_effective_date: input.effective_date,
          p_reason: input.reason,
          p_idempotency_key: input.idempotency_key,
          p_request_fingerprint: input.request_fingerprint,
        },
        projectReverseEntryMutation,
      );
    },

    previewOpeningBatch(input) {
      return callProjected(
        "previewOpeningBatch",
        "mutation",
        "vendor_finance_preview_opening_batch",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_project_id: input.project_id,
          p_cutoff_date: input.cutoff_date,
          p_items: input.items,
          p_contract_type: input.contract_type,
        },
        projectOpeningPreview,
      );
    },

    applyOpeningBatch(input) {
      return callProjected(
        "applyOpeningBatch",
        "mutation",
        "vendor_finance_apply_opening_batch",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_project_id: input.project_id,
          p_cutoff_date: input.cutoff_date,
          p_items: input.items,
          p_reason: input.reason,
          p_idempotency_key: input.idempotency_key,
          p_request_fingerprint: input.request_fingerprint,
          p_contract_type: input.contract_type,
        },
        projectOpeningApplyMutation,
      );
    },

    createReconciliation(input) {
      return callProjected(
        "createReconciliation",
        "mutation",
        "vendor_finance_create_reconciliation",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_vendor_id: input.vendor_id,
          p_project_id: input.project_id,
          p_accountant_user_id: input.accountant_ref,
          p_as_of_date: input.as_of_date,
          p_confirmed_balance_minor: input.confirmed_balance_minor,
          p_reason: input.reason,
          p_idempotency_key: input.idempotency_key,
          p_request_fingerprint: input.request_fingerprint,
          p_contract_type: input.contract_type,
          ...(input.partner_kind && input.partner_kind !== "VENDOR"
            ? { p_partner_kind: input.partner_kind, p_partner_id: input.vendor_id }
            : {}),
        },
        projectCreateReconciliationMutation,
      );
    },

    classifyUnclassifiedSubLedger(input) {
      return callProjected(
        "classifyUnclassifiedSubLedger",
        "mutation",
        "vendor_finance_classify_unclassified_subledger",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_vendor_id: input.vendor_id,
          p_project_id: input.project_id,
          p_accountant_user_id: input.accountant_ref,
          p_target_contract_type: input.target_contract_type,
          p_reason: input.reason,
          p_idempotency_key: input.idempotency_key,
          p_request_fingerprint: input.request_fingerprint,
          ...(input.partner_kind && input.partner_kind !== "VENDOR"
            ? { p_partner_kind: input.partner_kind, p_partner_id: input.vendor_id }
            : {}),
        },
        projectClassifySubLedgerMutation,
      );
    },

    updatePartnerTaxType(input) {
      return callProjected(
        "updatePartnerTaxType",
        "mutation",
        "vendor_finance_update_partner_tax_type",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_partner_kind: input.partner_kind,
          p_partner_id: input.partner_id,
          p_tax_type: input.tax_type,
          p_reason: input.reason,
          p_idempotency_key: input.idempotency_key,
          p_request_fingerprint: input.request_fingerprint,
          ...(input.default_tax_rate_bps !== undefined
            ? { p_default_tax_rate_bps: input.default_tax_rate_bps }
            : {}),
        },
        projectUpdatePartnerTaxTypeResponse,
      );
    },

    listTaxLedgerItems(input) {
      return callProjected(
        "listTaxLedgerItems",
        "read",
        "vendor_finance_list_tax_ledger_items_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_tax_type: input.tax_type ?? "all",
          p_settlement_status: input.status ?? "UNPAID",
          p_partner_kind: input.partner_kind ?? "ALL",
          p_partner_id: input.partner_id ?? null,
          p_project_id: input.project_id ?? null,
          p_period_id: input.period_id ?? null,
          p_from_date: input.from_date ?? null,
          p_to_date: input.to_date ?? null,
          p_limit: input.limit ?? 200,
        },
        projectTaxLedgerItemsList,
      );
    },

    settleTaxEntries(input) {
      return callProjected(
        "settleTaxEntries",
        "mutation",
        "vendor_finance_settle_tax_entries_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_tax_type: input.tax_type,
          p_entry_ids: [...input.entry_ids],
          p_paid_date: input.paid_date,
          p_reference_document_no: input.reference_document_no,
          p_period_id: input.period_id,
          p_reason: input.reason,
          p_idempotency_key: input.idempotency_key,
          p_request_fingerprint: input.request_fingerprint,
        },
        projectSettleTaxEntriesMutation,
      );
    },

    reverseTaxSettlement(input) {
      return callProjected(
        "reverseTaxSettlement",
        "mutation",
        "vendor_finance_reverse_tax_settlement_v1",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_settlement_id: input.settlement_id,
          p_paid_date: input.paid_date,
          p_reason: input.reason,
          p_idempotency_key: input.idempotency_key,
          p_request_fingerprint: input.request_fingerprint,
        },
        projectReverseTaxSettlementMutation,
      );
    },

    async getBodTaxBacklog(actor) {
      try {
        resolvedRpc ??= serviceRoleRpc();
        const result = await resolvedRpc("vendor_finance_get_bod_tax_backlog_v1", {
          p_auth_subject: actor.auth_subject,
          p_app_user_id: actor.app_user_id,
        });
        if (result.error) {
          return {
            ok: false,
            code: classifyVendorFinanceRpcError(result.error, "read"),
          };
        }
        if (result.data === null) {
          return { ok: true, data: null };
        }
        const projected = projectBodTaxBacklogSummary(result.data);
        if (!projected) {
          console.error("[vendor-finance] getBodTaxBacklog returned non-canonical projection");
          return { ok: false, code: "VENDOR_FINANCE_UNAVAILABLE" };
        }
        return { ok: true, data: projected };
      } catch {
        console.error("[vendor-finance] getBodTaxBacklog RPC failed");
        return { ok: false, code: "VENDOR_FINANCE_UNAVAILABLE" };
      }
    },

    getMonthlyReport(input) {
      return callProjected(
        "getMonthlyReport",
        "read",
        "vendor_finance_get_monthly_report",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_month: input.month,
          p_project_id: input.project_id,
          p_accountant_user_id: input.accountant_ref,
          p_vendor_id: input.vendor_id,
          p_contract_type: input.contract_type ?? "all",
          ...(input.partner_kind && input.partner_kind !== "ALL"
            ? { p_partner_kind: input.partner_kind }
            : {}),
          ...(input.partner_id ? { p_partner_id: input.partner_id } : {}),
          ...(input.tax_type && input.tax_type !== "all"
            ? { p_tax_type: input.tax_type }
            : {}),
          ...(input.period_id ? { p_period_id: input.period_id } : {}),
          ...(input.from_date ? { p_from_date: input.from_date } : {}),
          ...(input.to_date ? { p_to_date: input.to_date } : {}),
          ...(input.group_by && input.group_by !== "partner"
            ? { p_group_by: input.group_by }
            : {}),
          ...(input.period_mode ? { p_period_mode: input.period_mode } : {}),
          ...(input.tax_status && input.tax_status !== "all"
            ? { p_tax_status: input.tax_status }
            : {}),
        },
        projectMonthlyReport,
      );
    },

    listAccountingPeriods(input) {
      return callProjected(
        "listAccountingPeriods",
        "read",
        "finance_list_accounting_periods",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_status: input.status ?? null,
        },
        projectListAccountingPeriods,
      );
    },

    createAccountingPeriod(input) {
      return callProjected(
        "createAccountingPeriod",
        "mutation",
        "finance_create_accounting_period",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_period_code: null,
          p_label: input.label,
          p_start_date: input.start_date,
          p_end_date: input.end_date,
          p_idempotency_key: input.idempotency_key,
          p_request_fingerprint: input.request_fingerprint,
        },
        projectAccountingPeriodMutation,
      );
    },

    updateAccountingPeriod(input) {
      return callProjected(
        "updateAccountingPeriod",
        "mutation",
        "finance_update_accounting_period",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_period_id: input.period_id,
          p_expected_version: input.expected_version,
          p_label: input.label,
          p_start_date: input.start_date,
          p_end_date: input.end_date,
          p_reason: input.reason,
          p_idempotency_key: input.idempotency_key,
          p_request_fingerprint: input.request_fingerprint,
        },
        projectAccountingPeriodMutation,
      );
    },

    deleteAccountingPeriod(input) {
      return callProjected(
        "deleteAccountingPeriod",
        "mutation",
        "finance_delete_accounting_period",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_period_id: input.period_id,
          p_expected_version: input.expected_version,
          p_reason: input.reason,
          p_idempotency_key: input.idempotency_key,
          p_request_fingerprint: input.request_fingerprint,
        },
        projectAccountingPeriodDeleteMutation,
      );
    },

    closeAccountingPeriod(input) {
      return callProjected(
        "closeAccountingPeriod",
        "mutation",
        "finance_close_accounting_period",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_period_id: input.period_id,
          p_expected_version: input.expected_version,
          p_reason: input.reason,
          p_idempotency_key: input.idempotency_key,
          p_request_fingerprint: input.request_fingerprint,
        },
        projectAccountingPeriodMutation,
      );
    },

    reopenAccountingPeriod(input) {
      return callProjected(
        "reopenAccountingPeriod",
        "mutation",
        "finance_reopen_accounting_period",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_period_id: input.period_id,
          p_expected_version: input.expected_version,
          p_reason: input.reason,
          p_idempotency_key: input.idempotency_key,
          p_request_fingerprint: input.request_fingerprint,
        },
        projectAccountingPeriodMutation,
      );
    },

    listProjectAccountantsAdmin(input) {
      return callProjected(
        "listProjectAccountantsAdmin",
        "read",
        "vendor_finance_list_project_accountants_admin",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_search: input.search,
          p_include_history: input.include_history,
          p_page: input.page,
          p_page_size: input.page_size,
        },
        projectListProjectAccountantsAdmin,
      );
    },

    assignProjectAccountantAdmin(input) {
      return callProjected(
        "assignProjectAccountantAdmin",
        "mutation",
        "vendor_finance_assign_project_accountant_admin",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_project_id: input.project_id,
          p_accountant_user_id: input.accountant_ref,
          p_expected_version: input.expected_version,
          p_valid_from: input.valid_from,
          p_reason: input.reason,
          p_idempotency_key: input.idempotency_key,
          p_request_fingerprint: input.request_fingerprint,
        },
        projectAssignProjectAccountantMutation,
      );
    },

    endProjectAccountantAdmin(input) {
      return callProjected(
        "endProjectAccountantAdmin",
        "mutation",
        "vendor_finance_end_project_accountant_admin",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_assignment_id: input.assignment_id,
          p_expected_version: input.expected_version,
          p_valid_to: input.valid_to,
          p_reason: input.reason,
          p_idempotency_key: input.idempotency_key,
          p_request_fingerprint: input.request_fingerprint,
        },
        projectEndProjectAccountantMutation,
      );
    },

    reserveEvidence(input) {
      return callProjected(
        "reserveEvidence",
        "mutation",
        "vendor_finance_reserve_evidence",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_target_kind: input.target_kind,
          p_target_id: input.target_id,
          p_mime_type: input.mime_type,
          p_size_bytes: input.size_bytes,
          p_checksum_sha256: input.checksum_sha256,
          p_ttl_seconds: input.ttl_seconds ?? VENDOR_FINANCE_EVIDENCE_UPLOAD_URL_TTL_SECONDS,
          p_idempotency_key: input.idempotency_key,
          p_request_fingerprint: input.request_fingerprint,
        },
        projectEvidenceReservationRecord,
      );
    },

    getEvidenceReservationInfo(input) {
      return callProjected(
        "getEvidenceReservationInfo",
        "mutation",
        "vendor_finance_complete_evidence",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_evidence_id: input.evidence_id,
          p_outcome: "INFO",
          p_failure_code: null,
        },
        projectEvidenceReservationInfoRecord,
      );
    },

    async finalizeEvidenceReady(input) {
      try {
        resolvedRpc ??= serviceRoleRpc();
        const result = await resolvedRpc("vendor_finance_complete_evidence", {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_evidence_id: input.evidence_id,
          p_outcome: "READY",
          p_failure_code: null,
        });
        if (result.error) {
          return {
            ok: false,
            code: classifyVendorFinanceRpcError(result.error, "mutation"),
          };
        }
        if (
          isRecord(result.data) &&
          result.data.expired === true &&
          result.data.status === "EXPIRED"
        ) {
          return { ok: false, code: "VENDOR_FINANCE_EVIDENCE_RESERVATION_EXPIRED" };
        }
        const projected = projectEvidenceFinalizeRecord(result.data);
        if (!projected) {
          console.error("[vendor-finance] finalizeEvidenceReady returned non-canonical projection");
          return { ok: false, code: "VENDOR_FINANCE_UNAVAILABLE" };
        }
        return { ok: true, data: projected };
      } catch {
        console.error("[vendor-finance] finalizeEvidenceReady RPC failed");
        return { ok: false, code: "VENDOR_FINANCE_UNAVAILABLE" };
      }
    },

    failEvidenceReservation(input) {
      return callProjected(
        "failEvidenceReservation",
        "mutation",
        "vendor_finance_complete_evidence",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_evidence_id: input.evidence_id,
          p_outcome: "FAILED",
          p_failure_code: input.failure_code,
        },
        (raw) => {
          if (
            !isRecord(raw) ||
            !exactKeys(raw, ["evidence_id", "status", "failure_code"]) ||
            typeof raw.evidence_id !== "string" ||
            !UUID_REGEX.test(raw.evidence_id) ||
            raw.status !== "FAILED"
          ) {
            return null;
          }
          return { evidence_id: raw.evidence_id.toLowerCase(), status: "FAILED" as const };
        },
      );
    },

    expireEvidenceReservation(input) {
      return callProjected(
        "expireEvidenceReservation",
        "mutation",
        "vendor_finance_complete_evidence",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_evidence_id: input.evidence_id,
          p_outcome: "EXPIRED",
          p_failure_code: input.failure_code ?? "RESERVATION_TTL_EXPIRED",
        },
        (raw) => {
          if (
            !isRecord(raw) ||
            !exactKeys(raw, ["evidence_id", "status", "failure_code"]) ||
            typeof raw.evidence_id !== "string" ||
            !UUID_REGEX.test(raw.evidence_id) ||
            (raw.status !== "EXPIRED" && raw.status !== "FAILED")
          ) {
            return null;
          }
          return {
            evidence_id: raw.evidence_id.toLowerCase(),
            status: raw.status,
          };
        },
      );
    },

    getEvidenceDownload(input) {
      return callProjected(
        "getEvidenceDownload",
        "read",
        "vendor_finance_get_evidence_download",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_evidence_id: input.evidence_id,
        },
        projectEvidenceDownloadRecord,
      );
    },

    markEvidenceCleaned(input) {
      return callProjected(
        "markEvidenceCleaned",
        "mutation",
        "vendor_finance_mark_evidence_cleaned",
        {
          p_auth_subject: input.auth_subject,
          p_app_user_id: input.app_user_id,
          p_evidence_id: input.evidence_id,
        },
        (raw) => {
          if (
            !isRecord(raw) ||
            !exactKeys(raw, ["evidence_id", "cleaned"]) ||
            typeof raw.evidence_id !== "string" ||
            !UUID_REGEX.test(raw.evidence_id) ||
            raw.cleaned !== true
          ) {
            return null;
          }
          return { evidence_id: raw.evidence_id.toLowerCase(), cleaned: true as const };
        },
      );
    },
  };
}
