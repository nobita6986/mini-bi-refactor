import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import {
  NORMAL_VENDOR_FINANCE_ENTRY_TYPES,
  PG_BIGINT_MAX,
  PG_BIGINT_MIN,
  VENDOR_FINANCE_CONTRACT_VERSION,
  VENDOR_FINANCE_DOCUMENT_KINDS,
  VENDOR_FINANCE_ENTRY_TYPES,
  VENDOR_FINANCE_EVIDENCE_MAX_BYTES,
  VENDOR_FINANCE_EVIDENCE_MIME_TYPES,
  VENDOR_FINANCE_EVIDENCE_TARGET_KINDS,
  VENDOR_FINANCE_GLOBAL_ROLE_CODES,
  VENDOR_FINANCE_INTERNAL_DISCLAIMER_VI,
  VENDOR_FINANCE_LEDGER_SCOPES,
  VENDOR_FINANCE_MAX_REASON_LENGTH,
  VENDOR_FINANCE_MAX_SEARCH_LENGTH,
  checkForbiddenVendorFinanceClientFields,
  encodeVendorEntriesCursor,
  parseAssignGlobalRoleBody,
  parseAssignProjectAccountantBody,
  parseClassifyVendorSubLedgerBody,
  parseCreateVendorReconciliationBody,
  parseEndGlobalRoleBody,
  parseEndProjectAccountantBody,
  parseFinalizeVendorFinanceEvidenceBody,
  parseGetVendorFinanceVendorDetailQuery,
  parseListVendorFinanceEntriesQuery,
  parseListVendorFinanceVendorsQuery,
  parseListVendorReconciliationsQuery,
  parseMonthlyReportQuery,
  parseRecordPaymentWithOffsetBody,
  parseRecordVendorFinanceEntryBody,
  parseRecordVendorRefundBody,
  parseReserveVendorFinanceEvidenceBody,
  parseReverseVendorFinanceEntryBody,
  parseReverseSharedAdvanceMovementBody,
  parseApplySharedAdvanceOffsetBody,
  parseExportVendorFinanceVendorsQuery,
  parseFundSharedAdvanceBody,
  parseListSharedAdvanceMovementsQuery,
  encodeSharedAdvanceMovementsCursor,
} from "./vendor-finance-contract.ts";
import {
  ADMIN_GRANT_STATE_LABELS_VI,
  BALANCE_FILTER_LABELS_VI,
  DUE_STATUS_FILTER_LABELS_VI,
  GROUP_BY_LABELS_VI,
  PARTNER_KIND_FILTER_LABELS_VI,
  PARTNER_KIND_LABELS_VI,
  PROJECT_REVENUE_MISSING_SOURCE_LABEL_VI,
  TAX_TYPE_FILTER_LABELS_VI,
  VENDOR_FINANCE_EXPORT_XLSX_MIME,
  VFIN_UI_ACTIVE_FILTERS,
  VFIN_UI_BALANCE_FILTERS,
  VFIN_UI_CONTRACT_VERSION,
  VFIN_UI_CREATOR_NORMAL_ENTRY_TYPES,
  VFIN_UI_DEBT_INCREASING_ENTRY_TYPES,
  VFIN_UI_DOCUMENT_KINDS,
  VFIN_UI_DUE_STATUS_FILTERS,
  VFIN_UI_ENTRY_TYPES,
  VFIN_UI_EVIDENCE_MAX_BYTES,
  VFIN_UI_EVIDENCE_MIME_TYPES,
  buildReverseTaxSettlementRequest,
  buildSettleTaxEntriesRequest,
  buildTaxSettlementsUrl,
  buildUpdateEntryTaxRequest,
  computeTaxMinorFromRateBps,
  computeTotalCostMinor,
  formatTaxPayeeLabelVi,
  formatTaxRateBpsPercent,
  formatTaxSettlementPresentation,
  parseReverseTaxSettlementEnvelope,
  parseSettleTaxEntriesEnvelope,
  parseTaxLedgerItemsEnvelope,
  parseTaxRatePercentToBps,
  parseUpdateEntryTaxEnvelope,
  VFIN_UI_EVIDENCE_TARGET_KINDS,
  VFIN_UI_GLOBAL_ROLE_CODES,
  VFIN_UI_GROUP_BY_OPTIONS,
  VFIN_UI_INTERNAL_DISCLAIMER_VI,
  VFIN_UI_LEDGER_SCOPE_FILTERS,
  VFIN_UI_MAX_REASON_LENGTH,
  VFIN_UI_MAX_SEARCH_LENGTH,
  VFIN_UI_NORMAL_ENTRY_TYPES,
  VFIN_UI_NORMAL_SHARED_ADVANCE_MOVEMENT_TYPES,
  VFIN_UI_PARTNER_KINDS,
  VFIN_UI_PARTNER_KIND_FILTERS,
  VFIN_UI_PG_BIGINT_MAX,
  VFIN_UI_PG_BIGINT_MIN,
  VFIN_UI_REDACTED_FIELD_LABEL_VI,
  VFIN_UI_SHARED_ADVANCE_MOVEMENT_TYPES,
  VFIN_UI_TAX_TYPES,
  VFIN_UI_TAX_TYPE_FILTERS,
  applyRecordEntryDialogDraftEdit,
  applyRecordEntryMutationOutcome,
  attemptCloseRecordEntryDialog,
  buildAccountingPeriodsUrl,
  buildAdminEndGlobalRoleUrl,
  buildAdminEndProjectAccountantUrl,
  buildAdminGlobalRolesUrl,
  buildAdminProjectAccountantsUrl,
  buildApplySharedAdvanceOffsetRequest,
  buildApplyVendorSharedAdvanceOffsetUrl,
  buildAssignGlobalRoleRequest,
  buildAssignProjectAccountantRequest,
  buildClassifySubLedgerRequest,
  buildClassifySubLedgerUrl,
  buildCloseAccountingPeriodRequest,
  buildCloseAccountingPeriodUrl,
  buildCreateAccountingPeriodRequest,
  buildCreateAccountingPeriodUrl,
  buildCreateReconciliationRequest,
  buildDeleteAccountingPeriodRequest,
  buildDeleteAccountingPeriodUrl,
  buildDownloadEvidenceUrl,
  buildEndGlobalRoleRequest,
  buildEndProjectAccountantRequest,
  buildFinalizeEvidenceRequest,
  buildFinalizeEvidenceUrl,
  buildFundSharedAdvanceRequest,
  buildFundVendorSharedAdvanceUrl,
  buildMonthlyReportExportUrl,
  buildMonthlyReportUrl,
  buildRecordEntryRequest,
  buildRecordPaymentWithOffsetRequest,
  buildRecordVendorPaymentWithOffsetUrl,
  buildRecordVendorRefundRequest,
  buildRecordVendorRefundUrl,
  buildReopenAccountingPeriodRequest,
  buildReopenAccountingPeriodUrl,
  buildReserveEvidenceRequest,
  buildReserveEvidenceUrl,
  buildReverseEntryRequest,
  buildReverseEntryUrl,
  buildReverseSharedAdvanceMovementRequest,
  buildReverseVendorSharedAdvanceMovementUrl,
  buildSingleEntryUrl,
  buildUpdateAccountingPeriodRequest,
  buildUpdateAccountingPeriodUrl,
  buildUpdatePartnerTaxTypeRequest,
  buildUpdatePartnerTaxTypeUrl,
  buildVendorDetailUrl,
  buildVendorEntriesUrl,
  buildVendorExportUrl,
  buildVendorFinanceContextUrl,
  buildVendorListUrl,
  buildVendorReconciliationsUrl,
  buildVendorSharedAdvancesUrl,
  canDismissRecordEntryDialog,
  classifyVendorFinanceError,
  computeBrowserSha256Hex,
  computeReconciliationDifferencePreview,
  decideVendorFinancePageAccess,
  formatAbsoluteVndMinor,
  formatAggregatedVndMinor,
  formatDueStatusPresentation,
  formatPartnerKindLabelVi,
  formatSignedVndDelta,
  formatTaxTypeLabelVi,
  formatVendorBalancePresentation,
  formatVietnamDateLabel,
  formatVndMinor,
  hasVendorFinanceXlsxZipSignature,
  isAmbiguousMutationOutcome,
  isCanonicalUiProjectId,
  isCanonicalUiVendorId,
  isDebtIncreasingEntryType,
  isUsableVendorFinanceExportBlob,
  mergeUniqueSharedAdvanceMovements,
  normalizeNonNegativeVndInput,
  normalizePositiveVndInput,
  normalizeSignedVndInput,
  normalizeUiPartnerKindInput,
  parseAccountingPeriodDeleteEnvelope,
  parseAccountingPeriodMutationEnvelope,
  parseAccountingPeriodsEnvelope,
  parseAdminGlobalRolesEnvelope,
  parseAdminProjectAccountantsEnvelope,
  parseApplySharedAdvanceOffsetEnvelope,
  parseAssignGlobalRoleEnvelope,
  parseAssignProjectAccountantEnvelope,
  parseCanonicalSignedMoneyBigInt,
  parseClassifySubLedgerEnvelope,
  parseCreateReconciliationEnvelope,
  parseEndGlobalRoleEnvelope,
  parseEndProjectAccountantEnvelope,
  parseEvidenceDownloadEnvelope,
  parseEvidenceFinalizeEnvelope,
  parseEvidenceReserveEnvelope,
  parseFundSharedAdvanceEnvelope,
  parseMonthlyReportEnvelope,
  parseRecordEntryEnvelope,
  parseRecordPaymentWithOffsetEnvelope,
  parseRecordVendorRefundEnvelope,
  parseReverseEntryEnvelope,
  parseReverseSharedAdvanceMovementEnvelope,
  parseSharedAdvanceMovementProjection,
  parseSingleEntryEnvelope,
  parseUpdatePartnerTaxTypeEnvelope,
  parseVendorDetailEnvelope,
  parseVendorEntriesPageEnvelope,
  parseVendorFinanceContextEnvelope,
  parseVendorListEnvelope,
  parseVendorReconciliationsPageEnvelope,
  parseVendorSharedAdvancesPageEnvelope,
  reloadLedgerForAmbiguousRetryVerification,
  resolveActiveProjectSubLedgerForRecord,
  resolveVendorFinanceExportFilename,
  resolveVendorFinanceMonthlyReportExportFilename,
  shouldCommitSharedAdvanceLoadMore,
  summarizeMonthlyReportOpeningTotals,
  unlockRecordEntryDialogAfterLedgerReconciliation,
  uploadEvidenceForCommittedTarget,
  validateEvidenceFilePreflight,
  validateUiOptionalDueDate,
  validateUiOptionalReferenceDoc,
} from "./ui-model.ts";

const ENTRY_ID = "11111111-1111-4111-8111-111111111111";
const REVERSAL_ENTRY_ID = "22222222-2222-4222-8222-222222222222";
const RECONCILIATION_ID = "33333333-3333-4333-8333-333333333333";
const EVIDENCE_ID = "44444444-4444-4444-8444-444444444444";
const EVIDENCE_ID_2 = "55555555-5555-4555-8555-555555555555";
const BATCH_ID = "66666666-6666-4666-8666-666666666666";
const IDEMPOTENCY_KEY = "77777777-7777-4777-8777-777777777777";
const ACCOUNTANT_A_REF = "88888888-8888-4888-8888-888888888888";
const ASSIGNMENT_ID = "99999999-9999-4999-8999-999999999999";
const ROLE_GRANT_ID = "cdcdcdcd-cdcd-4dcd-8dcd-cdcdcdcdcdcd";
const PERIOD_ID = "dededede-dede-4ede-8ede-dededededede";
const PROJECT_ID = "PRJ-NORTH-01";
const SAMPLE_SHA256 = "a".repeat(64);

function makeActor({
  capabilities = [],
  scopes = [{ kind: "all" }],
} = {}) {
  return {
    ok: true,
    actor: {
      auth_subject: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      app_user_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      display_name: "Người Dùng Kiểm Thử",
      capabilities,
      scopes,
    },
  };
}

function makeEvidenceSummary(overrides = {}) {
  return {
    evidence_id: EVIDENCE_ID,
    status: "READY",
    mime_type: "image/png",
    size_bytes: 2048,
    checksum_sha256: SAMPLE_SHA256,
    finalized_at: "2026-10-25T09:15:00.000Z",
    ...overrides,
  };
}

function makeEntryProjection(overrides = {}) {
  return {
    entry_id: ENTRY_ID,
    vendor_id: "VND-001",
    vendor_display_name_snapshot: "Công ty TNHH Cung Ứng Nhân Lực Sao Việt",
    vendor_active: true,
    ledger_scope: "PROJECT_ACCOUNTANT",
    project_id: PROJECT_ID,
    project_display_name_snapshot: "Dự án Tuyển dụng Miền Bắc",
    accountant_ref: ACCOUNTANT_A_REF,
    responsible_accountant_display_name: "Nguyễn Thị Kế Toán A",
    contract_type: "SEASONAL",
    vendor_sequence: 3,
    cursor_sequence: 3,
    document_no: "VFIN-2026-000003",
    document_kind: "PAYMENT_VOUCHER",
    document_title_vi: "Phiếu ghi nhận thanh toán Vendor",
    entry_type: "PAYMENT_RECORDED",
    amount_minor: "5000000",
    balance_before_minor: "15000000",
    balance_delta_minor: "-5000000",
    balance_after_minor: "10000000",
    effective_date: "2026-10-25",
    reason: "Thanh toán đợt 1 theo bảng kê tháng 10/2026",
    opening_batch_id: null,
    reverses_entry_id: null,
    reverses_document_no: null,
    reversed_by_entry_id: null,
    reversed_by_document_no: null,
    can_reverse: true,
    can_attach_evidence: true,
    evidence: null,
    created_by_display_name: "Nguyễn Thị Kế Toán A",
    created_at: "2026-10-25T09:00:00.000Z",
    internal_disclaimer: VENDOR_FINANCE_INTERNAL_DISCLAIMER_VI,
    ...overrides,
  };
}

function makeReconciliationProjection(overrides = {}) {
  return {
    reconciliation_id: RECONCILIATION_ID,
    vendor_id: "VND-001",
    ledger_scope: "PROJECT_ACCOUNTANT",
    project_id: PROJECT_ID,
    project_display_name_snapshot: "Dự án Tuyển dụng Miền Bắc",
    accountant_ref: ACCOUNTANT_A_REF,
    responsible_accountant_display_name: "Nguyễn Thị Kế Toán A",
    contract_type: "SEASONAL",
    as_of_date: "2026-10-25",
    system_balance_minor: "10000000",
    confirmed_balance_minor: "10500000",
    difference_minor: "500000",
    ledger_sequence_at_reconciliation: 3,
    reason: "Đối chiếu biên bản cuối ngày với kế toán Vendor",
    can_attach_evidence: true,
    evidence: null,
    created_by_display_name: "Nguyễn Thị Kế Toán A",
    created_at: "2026-10-25T10:00:00.000Z",
    ...overrides,
  };
}

function makeFakeImageFile({
  name = "bien-nhan.png",
  type = "image/png",
  bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02]),
} = {}) {
  return {
    name,
    type,
    size: bytes.byteLength,
    async arrayBuffer() {
      return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    },
  };
}

test("browser-safe UI constants stay 100% synchronized with canonical backend contract", () => {
  assert.equal(VFIN_UI_CONTRACT_VERSION, VENDOR_FINANCE_CONTRACT_VERSION);
  assert.equal(VFIN_UI_INTERNAL_DISCLAIMER_VI, VENDOR_FINANCE_INTERNAL_DISCLAIMER_VI);
  assert.equal(VFIN_UI_MAX_REASON_LENGTH, VENDOR_FINANCE_MAX_REASON_LENGTH);
  assert.equal(VFIN_UI_MAX_SEARCH_LENGTH, VENDOR_FINANCE_MAX_SEARCH_LENGTH);
  assert.equal(VFIN_UI_EVIDENCE_MAX_BYTES, VENDOR_FINANCE_EVIDENCE_MAX_BYTES);
  assert.equal(VFIN_UI_PG_BIGINT_MAX, PG_BIGINT_MAX);
  assert.equal(VFIN_UI_PG_BIGINT_MIN, PG_BIGINT_MIN);
  assert.deepEqual(VFIN_UI_ENTRY_TYPES, VENDOR_FINANCE_ENTRY_TYPES);
  assert.deepEqual(VFIN_UI_NORMAL_ENTRY_TYPES, NORMAL_VENDOR_FINANCE_ENTRY_TYPES);
  assert.deepEqual(VFIN_UI_DOCUMENT_KINDS, VENDOR_FINANCE_DOCUMENT_KINDS);
  assert.deepEqual(VFIN_UI_EVIDENCE_MIME_TYPES, VENDOR_FINANCE_EVIDENCE_MIME_TYPES);
  assert.deepEqual(VFIN_UI_EVIDENCE_TARGET_KINDS, VENDOR_FINANCE_EVIDENCE_TARGET_KINDS);
  assert.deepEqual(VFIN_UI_LEDGER_SCOPE_FILTERS, ["all", ...VENDOR_FINANCE_LEDGER_SCOPES]);
  assert.deepEqual([...VFIN_UI_GLOBAL_ROLE_CODES].sort(), [...VENDOR_FINANCE_GLOBAL_ROLE_CODES].sort());
  assert.deepEqual(VFIN_UI_ACTIVE_FILTERS, ["all", "active", "inactive"]);
  assert.deepEqual(VFIN_UI_BALANCE_FILTERS, [
    "all",
    "payable",
    "advance",
    "nonzero",
    "has_entries",
    "uninitialized",
    "overdue",
    "unpaid_tax",
  ]);
  assert.equal(BALANCE_FILTER_LABELS_VI.has_entries, "Có bút toán");
  assert.equal(BALANCE_FILTER_LABELS_VI.uninitialized, "Chưa có bút toán phát sinh");
  assert.equal(PROJECT_REVENUE_MISSING_SOURCE_LABEL_VI, "Chưa có nguồn chuẩn");
});

test("decideVendorFinancePageAccess enforces feature flag, authentication, view vs record vs admin authority, narrow reconciler, and fail-closed errors", () => {
  const fullAdmin = makeActor({
    capabilities: ["entry_admin", "recruiter_master_manage", "team_master_manage"],
    scopes: [{ kind: "all" }],
  });
  const entryAdminOnly = makeActor({
    capabilities: ["entry_admin"],
    scopes: [{ kind: "all" }],
  });
  const directRecorder = makeActor({
    capabilities: ["vendor_finance_record"],
    scopes: [{ kind: "all" }],
  });
  const bodViewer = makeActor({
    capabilities: ["vendor_finance_view"],
    scopes: [{ kind: "all" }],
  });
  const accountingMember = makeActor({ capabilities: [], scopes: [] });
  const catalogAdminOnly = makeActor({
    capabilities: ["catalog_master_manage"],
    scopes: [{ kind: "all" }],
  });
  const wrongScopeViewer = makeActor({
    capabilities: ["vendor_finance_view"],
    scopes: [{ kind: "team" }],
  });

  // Feature off -> NOT_FOUND
  assert.equal(
    decideVendorFinancePageAccess({
      enabledFlag: "false",
      requiredMode: "view",
      actor: fullAdmin,
    }),
    "NOT_FOUND",
  );
  assert.equal(
    decideVendorFinancePageAccess({
      enabledFlag: undefined,
      requiredMode: "admin",
      actor: fullAdmin,
    }),
    "NOT_FOUND",
  );

  // Unauthenticated / unmapped / disabled / resolver failure
  assert.equal(
    decideVendorFinancePageAccess({
      enabledFlag: "true",
      requiredMode: "view",
      actor: { ok: false, reason: "UNAUTHENTICATED" },
    }),
    "REDIRECT_LOGIN",
  );
  assert.equal(
    decideVendorFinancePageAccess({
      enabledFlag: "true",
      requiredMode: "view",
      actor: { ok: false, reason: "ACTOR_MAPPING_MISSING" },
    }),
    "ACCOUNT_UNAVAILABLE",
  );
  assert.equal(
    decideVendorFinancePageAccess({
      enabledFlag: "true",
      requiredMode: "view",
      actor: { ok: false, reason: "ACTOR_DISABLED" },
    }),
    "ACCOUNT_UNAVAILABLE",
  );
  assert.equal(
    decideVendorFinancePageAccess({
      enabledFlag: "true",
      requiredMode: "view",
      actor: null,
    }),
    "TEMPORARY_UNAVAILABLE",
  );

  // Full Admin -> ALLOW on view, record, and admin
  assert.equal(
    decideVendorFinancePageAccess({ enabledFlag: "true", requiredMode: "view", actor: fullAdmin }),
    "ALLOW",
  );
  assert.equal(
    decideVendorFinancePageAccess({ enabledFlag: "true", requiredMode: "record", actor: fullAdmin }),
    "ALLOW",
  );
  assert.equal(
    decideVendorFinancePageAccess({ enabledFlag: "true", requiredMode: "admin", actor: fullAdmin }),
    "ALLOW",
  );

  // Direct vendor_finance_record @ all -> ALLOW view & record, ACCESS_DENIED on admin
  assert.equal(
    decideVendorFinancePageAccess({ enabledFlag: "true", requiredMode: "view", actor: directRecorder }),
    "ALLOW",
  );
  assert.equal(
    decideVendorFinancePageAccess({ enabledFlag: "true", requiredMode: "record", actor: directRecorder }),
    "ALLOW",
  );
  assert.equal(
    decideVendorFinancePageAccess({ enabledFlag: "true", requiredMode: "admin", actor: directRecorder }),
    "ACCESS_DENIED",
  );

  // Active Accounting Department member (Project Accountant) -> ALLOW view & record, ACCESS_DENIED admin
  assert.equal(
    decideVendorFinancePageAccess({
      enabledFlag: "true",
      requiredMode: "view",
      actor: accountingMember,
      serverAccess: { ok: true, can_view: true, can_record: true, can_reconcile: true },
    }),
    "ALLOW",
  );
  assert.equal(
    decideVendorFinancePageAccess({
      enabledFlag: "true",
      requiredMode: "record",
      actor: accountingMember,
      serverAccess: { ok: true, can_view: true, can_record: true, can_reconcile: true },
    }),
    "ALLOW",
  );
  assert.equal(
    decideVendorFinancePageAccess({
      enabledFlag: "true",
      requiredMode: "admin",
      actor: accountingMember,
      serverAccess: {
        ok: true,
        can_view: true,
        can_record: true,
        can_reconcile: true,
        can_manage_project_assignments: false,
      },
    }),
    "ACCESS_DENIED",
  );

  // BoD narrow reconciler (`GLOBAL_RECONCILER`: can_view=true, can_reconcile=true, can_record=false) -> ALLOW view, ACCESS_DENIED record & admin
  assert.equal(
    decideVendorFinancePageAccess({
      enabledFlag: "true",
      requiredMode: "view",
      actor: accountingMember,
      serverAccess: { ok: true, can_view: true, can_record: false, can_reconcile: true },
    }),
    "ALLOW",
  );
  assert.equal(
    decideVendorFinancePageAccess({
      enabledFlag: "true",
      requiredMode: "record",
      actor: accountingMember,
      serverAccess: { ok: true, can_view: true, can_record: false, can_reconcile: true },
    }),
    "ACCESS_DENIED",
  );

  // BoD / View-only (`vendor_finance_view @ all`) -> ALLOW on view, ACCESS_DENIED on record & admin
  assert.equal(
    decideVendorFinancePageAccess({
      enabledFlag: "true",
      requiredMode: "view",
      actor: bodViewer,
      serverAccess: { ok: true, can_view: true, can_record: false },
    }),
    "ALLOW",
  );
  assert.equal(
    decideVendorFinancePageAccess({
      enabledFlag: "true",
      requiredMode: "record",
      actor: bodViewer,
      serverAccess: { ok: true, can_view: true, can_record: false },
    }),
    "ACCESS_DENIED",
  );
  assert.equal(
    decideVendorFinancePageAccess({
      enabledFlag: "true",
      requiredMode: "admin",
      actor: bodViewer,
      serverAccess: { ok: true, can_view: true, can_record: false },
    }),
    "ACCESS_DENIED",
  );

  // Non-privileged roles (`entry_admin` alone, `catalog_master_manage`, non-all scopes) -> ACCESS_DENIED
  for (const actor of [entryAdminOnly, catalogAdminOnly, wrongScopeViewer, accountingMember]) {
    assert.equal(
      decideVendorFinancePageAccess({
        enabledFlag: "true",
        requiredMode: "view",
        actor,
        serverAccess: { ok: true, can_view: false, can_record: false },
      }),
      "ACCESS_DENIED",
    );
    assert.equal(
      decideVendorFinancePageAccess({
        enabledFlag: "true",
        requiredMode: "record",
        actor,
        serverAccess: { ok: false, code: "VENDOR_FINANCE_ACCESS_DENIED" },
      }),
      "ACCESS_DENIED",
    );
  }

  // Server access RPC transient error -> TEMPORARY_UNAVAILABLE (fail closed)
  assert.equal(
    decideVendorFinancePageAccess({
      enabledFlag: "true",
      requiredMode: "view",
      actor: accountingMember,
      serverAccess: { ok: false, code: "VENDOR_FINANCE_UNAVAILABLE" },
    }),
    "TEMPORARY_UNAVAILABLE",
  );
  assert.equal(
    decideVendorFinancePageAccess({
      enabledFlag: "true",
      requiredMode: "view",
      actor: accountingMember,
      serverAccess: { ok: false, code: "ACTOR_NOT_AVAILABLE" },
    }),
    "ACCOUNT_UNAVAILABLE",
  );
});

test("BigInt VND formatters, MULTI_LEDGER non-netting presentation, and normalizers preserve exact digits beyond Number.MAX_SAFE_INTEGER and reject decimals", () => {
  assert.equal(formatVndMinor("9007199254740993"), "9.007.199.254.740.993 ₫");
  assert.equal(formatVndMinor("9223372036854775807"), "9.223.372.036.854.775.807 ₫");
  assert.equal(formatVndMinor("-9223372036854775808"), "-9.223.372.036.854.775.808 ₫");
  assert.equal(formatVndMinor("0"), "0 ₫");
  assert.equal(formatVndMinor("-250000"), "-250.000 ₫");
  assert.equal(formatVndMinor("100.5"), "—");
  assert.equal(formatVndMinor("-0"), "—");

  assert.equal(formatSignedVndDelta("1500000"), "+1.500.000 ₫");
  assert.equal(formatSignedVndDelta("-1500000"), "-1.500.000 ₫");
  assert.equal(formatSignedVndDelta("0"), "0 ₫");
  assert.equal(formatAbsoluteVndMinor("-9007199254740993"), "9.007.199.254.740.993 ₫");

  // MULTI_LEDGER balance presentation never nets/offsets across project books!
  assert.deepEqual(
    formatVendorBalancePresentation({
      current_balance_minor: "0",
      balance_direction: "MULTI_LEDGER",
      entry_count: 4,
      has_opening_entry: true,
      sub_ledger_count: 2,
    }),
    {
      amountText: "2 sổ dự án riêng",
      signedText: "2 sổ dự án riêng",
      statusLabel: "Nhiều sổ dự án (không bù trừ)",
      tone: "primary",
    },
  );

  // Standard single-subledger balance presentation states
  assert.deepEqual(
    formatVendorBalancePresentation({
      current_balance_minor: "0",
      balance_direction: "BALANCED",
      entry_count: 0,
      has_opening_entry: false,
    }),
    {
      amountText: "0 ₫",
      signedText: "0 ₫",
      statusLabel: "Chưa khởi tạo đầu kỳ",
      tone: "neutral",
    },
  );
  assert.equal(
    formatVendorBalancePresentation({
      current_balance_minor: "2500000",
      balance_direction: "PAYABLE",
      entry_count: 2,
      has_opening_entry: true,
    }).statusLabel,
    "Phải trả Vendor",
  );
  assert.equal(
    formatVendorBalancePresentation({
      current_balance_minor: "-1200000",
      balance_direction: "ADVANCE",
      entry_count: 1,
      has_opening_entry: true,
    }).amountText,
    "1.200.000 ₫",
  );

  // Input normalization
  assert.deepEqual(normalizePositiveVndInput(" 1.500.000 "), {
    ok: true,
    canonical: "1500000",
    value: 1500000n,
  });
  assert.deepEqual(normalizePositiveVndInput("9007199254740993"), {
    ok: true,
    canonical: "9007199254740993",
    value: 9007199254740993n,
  });
  for (const invalid of ["", "0", "-500", "+500", "100.5", "100,50", "1.500,000", "00100", "1e6"]) {
    const res = normalizePositiveVndInput(invalid);
    assert.equal(res.ok, false, `expected ${invalid} to be rejected`);
    assert.equal(res.code, "VENDOR_FINANCE_AMOUNT_INVALID");
  }
  assert.equal(normalizePositiveVndInput("9223372036854775808").code, "VENDOR_FINANCE_AMOUNT_OVERFLOW");

  assert.deepEqual(normalizeNonNegativeVndInput("0"), {
    ok: true,
    canonical: "0",
    value: 0n,
  });
  assert.equal(normalizeNonNegativeVndInput("-1").ok, false);
  assert.equal(normalizeNonNegativeVndInput("12.34").ok, false);

  assert.deepEqual(normalizeSignedVndInput("-1.250.000"), {
    ok: true,
    canonical: "-1250000",
    value: -1250000n,
  });
  assert.deepEqual(normalizeSignedVndInput("-9223372036854775808"), {
    ok: true,
    canonical: "-9223372036854775808",
    value: -9223372036854775808n,
  });
  assert.equal(normalizeSignedVndInput("-0").ok, false);
  assert.equal(normalizeSignedVndInput("-9223372036854775809").code, "VENDOR_FINANCE_AMOUNT_OVERFLOW");

  assert.equal(
    computeReconciliationDifferencePreview("9007199254740991", "9007199254740995"),
    "4",
  );
  assert.equal(computeReconciliationDifferencePreview("10000000", "8500000"), "-1500000");
  assert.equal(
    computeReconciliationDifferencePreview("-9223372036854775808", "9223372036854775807"),
    null,
  );
  assert.equal(formatVietnamDateLabel("2026-10-25"), "25/10/2026");
});

test("URL and request builders round-trip cleanly through canonical VFIN-02 backend parsers with zero forbidden fields", () => {
  assert.equal(isCanonicalUiVendorId("__system_vendor__"), false);
  assert.equal(isCanonicalUiVendorId("VND-001"), true);
  assert.equal(isCanonicalUiProjectId(PROJECT_ID), true);
  assert.equal(isCanonicalUiProjectId(" bad id "), false);

  // 1. Vendor list URL -> parseListVendorFinanceVendorsQuery
  const listUrl = buildVendorListUrl({
    search: "  Sao Việt  ",
    active: "active",
    balance_filter: "payable",
    project_id: PROJECT_ID,
    accountant_ref: ACCOUNTANT_A_REF.toUpperCase(),
    ledger_scope: "PROJECT_ACCOUNTANT",
    contract_type: "SEASONAL",
    page: 2,
    page_size: 25,
  });
  const parsedListQuery = parseListVendorFinanceVendorsQuery(
    new URL(`http://localhost${listUrl}`),
  );
  assert.deepEqual(parsedListQuery, {
    ok: true,
    value: {
      search: "Sao Việt",
      active: "active",
      balance_filter: "payable",
      project_id: PROJECT_ID,
      accountant_ref: ACCOUNTANT_A_REF,
      ledger_scope: "PROJECT_ACCOUNTANT",
      contract_type: "SEASONAL",
      partner_kind: "ALL",
      tax_type: "all",
      group_by: "partner",
      overdue_only: false,
      page: 2,
      page_size: 25,
    },
  });

  // 2. Vendor detail URL -> parseGetVendorFinanceVendorDetailQuery
  const detailUrl = buildVendorDetailUrl("VND-001", {
    project_id: PROJECT_ID,
    accountant_ref: ACCOUNTANT_A_REF,
    ledger_scope: "PROJECT_ACCOUNTANT",
    contract_type: "OFFICIAL",
  });
  assert.deepEqual(parseGetVendorFinanceVendorDetailQuery(new URL(`http://localhost${detailUrl}`)), {
    ok: true,
    value: {
      partner_kind: "VENDOR",
      project_id: PROJECT_ID,
      accountant_ref: ACCOUNTANT_A_REF,
      ledger_scope: "PROJECT_ACCOUNTANT",
      contract_type: "OFFICIAL",
    },
  });

  // 3. Vendor entries URL (v3 scope-bound keyset cursor + month drill-down) -> parseListVendorFinanceEntriesQuery
  const cursor = encodeVendorEntriesCursor({
    vendor_id: "VND-001",
    before_sequence: 10,
    project_id: PROJECT_ID,
    accountant_ref: ACCOUNTANT_A_REF,
    ledger_scope: "PROJECT_ACCOUNTANT",
    contract_type: "SEASONAL",
    month: "2026-10",
  });
  const entriesUrl = buildVendorEntriesUrl("VND-001", {
    cursor,
    entry_type: "PAYROLL_RECORDED",
    project_id: PROJECT_ID,
    accountant_ref: ACCOUNTANT_A_REF,
    ledger_scope: "PROJECT_ACCOUNTANT",
    contract_type: "SEASONAL",
    month: "2026-10",
    page_size: 25,
  });
  const parsedEntriesQuery = parseListVendorFinanceEntriesQuery(
    new URL(`http://localhost${entriesUrl}`),
    "VND-001",
  );
  assert.deepEqual(parsedEntriesQuery, {
    ok: true,
    value: {
      partner_kind: "VENDOR",
      before_sequence: 10,
      entry_type: "PAYROLL_RECORDED",
      page_size: 25,
      project_id: PROJECT_ID,
      accountant_ref: ACCOUNTANT_A_REF,
      ledger_scope: "PROJECT_ACCOUNTANT",
      contract_type: "SEASONAL",
      month: "2026-10",
      period_id: null,
      from_date: null,
      to_date: null,
      due_status: null,
    },
  });

  // 4. Reconciliations URL & Monthly report URL
  const recUrl = buildVendorReconciliationsUrl("VND-001", {
    page: 3,
    page_size: 15,
    project_id: PROJECT_ID,
    accountant_ref: ACCOUNTANT_A_REF,
    ledger_scope: "PROJECT_ACCOUNTANT",
    contract_type: "OFFICIAL",
  });
  assert.deepEqual(parseListVendorReconciliationsQuery(new URL(`http://localhost${recUrl}`)), {
    ok: true,
    value: {
      partner_kind: "VENDOR",
      page: 3,
      page_size: 15,
      project_id: PROJECT_ID,
      accountant_ref: ACCOUNTANT_A_REF,
      ledger_scope: "PROJECT_ACCOUNTANT",
      contract_type: "OFFICIAL",
    },
  });

  const reportUrl = buildMonthlyReportUrl({
    month: "2026-10",
    project_id: PROJECT_ID,
    accountant_ref: ACCOUNTANT_A_REF,
    vendor_id: "VND-001",
    contract_type: "SEASONAL",
  });
  assert.deepEqual(parseMonthlyReportQuery(new URL(`http://localhost${reportUrl}`)), {
    ok: true,
    value: {
      month: "2026-10",
      period_id: null,
      from_date: null,
      to_date: null,
      project_id: PROJECT_ID,
      accountant_ref: ACCOUNTANT_A_REF,
      vendor_id: "VND-001",
      partner_id: "VND-001",
      partner_kind: "ALL",
      tax_type: "all",
      contract_type: "SEASONAL",
      group_by: "partner",
    },
  });

  const reportExportUrl = buildMonthlyReportExportUrl({
    month: "2026-11",
    project_id: PROJECT_ID,
    accountant_ref: ACCOUNTANT_A_REF,
    vendor_id: "VND-001",
    contract_type: "OFFICIAL",
  });
  assert.equal(
    reportExportUrl.startsWith("/api/vendor-finance/reports/monthly/export?"),
    true,
  );
  assert.deepEqual(parseMonthlyReportQuery(new URL(`http://localhost${reportExportUrl}`)), {
    ok: true,
    value: {
      month: "2026-11",
      period_id: null,
      from_date: null,
      to_date: null,
      project_id: PROJECT_ID,
      accountant_ref: ACCOUNTANT_A_REF,
      vendor_id: "VND-001",
      partner_id: "VND-001",
      partner_kind: "ALL",
      tax_type: "all",
      contract_type: "OFFICIAL",
      group_by: "partner",
    },
  });
  assert.equal(
    buildMonthlyReportExportUrl({ month: "2026-11", contract_type: "all" }),
    "/api/vendor-finance/reports/monthly/export?month=2026-11",
  );

  assert.equal(buildVendorFinanceContextUrl(), "/api/vendor-finance/context");
  assert.equal(buildVendorDetailUrl("VND-001"), "/api/vendor-finance/vendors/VND-001");
  assert.equal(
    buildClassifySubLedgerUrl("VND-001"),
    "/api/vendor-finance/vendors/VND-001/classify-contract-type",
  );
  assert.equal(buildSingleEntryUrl(ENTRY_ID), `/api/vendor-finance/entries/${ENTRY_ID}`);
  assert.equal(buildReverseEntryUrl(ENTRY_ID), `/api/vendor-finance/entries/${ENTRY_ID}/reverse`);
  assert.equal(buildReserveEvidenceUrl(), "/api/vendor-finance/evidence/reserve");
  assert.equal(buildFinalizeEvidenceUrl(EVIDENCE_ID), `/api/vendor-finance/evidence/${EVIDENCE_ID}/finalize`);
  assert.equal(buildDownloadEvidenceUrl(EVIDENCE_ID), `/api/vendor-finance/evidence/${EVIDENCE_ID}/download`);
  assert.equal(buildAdminProjectAccountantsUrl(), "/api/vendor-finance/admin/project-accountants");
  assert.equal(
    buildAdminEndProjectAccountantUrl(ASSIGNMENT_ID),
    `/api/vendor-finance/admin/project-accountants/${ASSIGNMENT_ID}/end`,
  );
  assert.equal(buildAdminGlobalRolesUrl(), "/api/vendor-finance/admin/global-roles");
  assert.equal(
    buildAdminEndGlobalRoleUrl(ROLE_GRANT_ID),
    `/api/vendor-finance/admin/global-roles/${ROLE_GRANT_ID}/end`,
  );

  // 5. Record entry request -> parseRecordVendorFinanceEntryBody (all 6 normal entry types + mandatory project_id + period_id + contract_type)
  for (const type of VFIN_UI_NORMAL_ENTRY_TYPES) {
    const built = buildRecordEntryRequest({
      project_id: PROJECT_ID,
      period_id: PERIOD_ID,
      contract_type: "SEASONAL",
      entry_type: type,
      amount_input: "12.500.000",
      effective_date: "2026-10-25",
      reason: "  Ghi nhận chứng từ kiểm thử  ",
      idempotency_key: IDEMPOTENCY_KEY.toUpperCase(),
      allowed_entry_types: VFIN_UI_NORMAL_ENTRY_TYPES,
    });
    assert.equal(built.ok, true);
    assert.deepEqual(checkForbiddenVendorFinanceClientFields(built.request.body), { ok: true });
    const serverParsed = parseRecordVendorFinanceEntryBody(
      built.request.body,
      built.request.headers["Idempotency-Key"],
    );
    assert.deepEqual(serverParsed, {
      ok: true,
      value: {
        partner_kind: "VENDOR",
        project_id: PROJECT_ID,
        period_id: PERIOD_ID,
        contract_type: "SEASONAL",
        entry_type: type,
        amount_minor: "12500000",
        effective_date: "2026-10-25",
        due_date: null,
        reference_document_no: null,
        reason: "Ghi nhận chứng từ kiểm thử",
        idempotency_key: IDEMPOTENCY_KEY,
      },
    });
  }

  // Missing period_id blocked before network call
  assert.equal(
    buildRecordEntryRequest({
      project_id: PROJECT_ID,
      period_id: "",
      contract_type: "SEASONAL",
      entry_type: "PAYMENT_RECORDED",
      amount_input: "1000000",
      effective_date: "2026-10-25",
      reason: "Thiếu kỳ công nợ",
      idempotency_key: IDEMPOTENCY_KEY,
    }).ok,
    false,
  );

  // Disallowed entry type for inactive vendor or missing project blocked before network call
  assert.equal(
    buildRecordEntryRequest({
      project_id: "",
      period_id: PERIOD_ID,
      contract_type: "SEASONAL",
      entry_type: "PAYMENT_RECORDED",
      amount_input: "1000000",
      effective_date: "2026-10-25",
      reason: "Thiếu dự án",
      idempotency_key: IDEMPOTENCY_KEY,
    }).ok,
    false,
  );
  assert.equal(
    buildRecordEntryRequest({
      project_id: PROJECT_ID,
      period_id: PERIOD_ID,
      contract_type: "OFFICIAL",
      entry_type: "DEBT_RECORDED",
      amount_input: "1000000",
      effective_date: "2026-10-25",
      reason: "Không cho phép nợ mới trên vendor inactive",
      idempotency_key: IDEMPOTENCY_KEY,
      allowed_entry_types: ["PAYMENT_RECORDED", "ADJUSTMENT_DECREASE"],
    }).ok,
    false,
  );

  // 6. Reverse entry request -> parseReverseVendorFinanceEntryBody
  const reverseBuilt = buildReverseEntryRequest({
    effective_date: "",
    reason: "Nhập nhầm số tiền đợt 1",
    idempotency_key: IDEMPOTENCY_KEY,
  });
  assert.equal(reverseBuilt.ok, true);
  assert.deepEqual(
    parseReverseVendorFinanceEntryBody(
      reverseBuilt.request.body,
      reverseBuilt.request.headers["Idempotency-Key"],
    ),
    {
      ok: true,
      value: {
        effective_date: null,
        reason: "Nhập nhầm số tiền đợt 1",
        idempotency_key: IDEMPOTENCY_KEY,
      },
    },
  );

  // 8. Create reconciliation & classify sub-ledger requests -> backend parsers
  const recBuilt = buildCreateReconciliationRequest({
    project_id: PROJECT_ID,
    accountant_ref: ACCOUNTANT_A_REF.toUpperCase(),
    contract_type: "OFFICIAL",
    as_of_date: "2026-10-25",
    confirmed_balance_input: "-3.500.000",
    reason: "Vendor xác nhận đang giữ dư ứng 3.5tr",
    idempotency_key: IDEMPOTENCY_KEY,
  });
  assert.equal(recBuilt.ok, true);
  assert.deepEqual(
    parseCreateVendorReconciliationBody(
      recBuilt.request.body,
      recBuilt.request.headers["Idempotency-Key"],
    ),
    {
      ok: true,
      value: {
        partner_kind: "VENDOR",
        project_id: PROJECT_ID,
        accountant_ref: ACCOUNTANT_A_REF,
        contract_type: "OFFICIAL",
        as_of_date: "2026-10-25",
        confirmed_balance_minor: "-3500000",
        reason: "Vendor xác nhận đang giữ dư ứng 3.5tr",
        idempotency_key: IDEMPOTENCY_KEY,
      },
    },
  );

  const classifyBuilt = buildClassifySubLedgerRequest({
    project_id: PROJECT_ID,
    accountant_ref: ACCOUNTANT_A_REF.toUpperCase(),
    target_contract_type: "SEASONAL",
    reason: "  Xác nhận chứng từ hợp đồng thời vụ tháng 09/2026  ",
    idempotency_key: IDEMPOTENCY_KEY,
  });
  assert.equal(classifyBuilt.ok, true);
  assert.deepEqual(
    parseClassifyVendorSubLedgerBody(
      classifyBuilt.request.body,
      classifyBuilt.request.headers["Idempotency-Key"],
    ),
    {
      ok: true,
      value: {
        partner_kind: "VENDOR",
        project_id: PROJECT_ID,
        accountant_ref: ACCOUNTANT_A_REF,
        target_contract_type: "SEASONAL",
        reason: "Xác nhận chứng từ hợp đồng thời vụ tháng 09/2026",
        idempotency_key: IDEMPOTENCY_KEY,
      },
    },
  );

  // 9. Admin governance requests -> backend parsers
  const todayVn = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Ho_Chi_Minh",
  }).format(new Date());
  const assignAcc = buildAssignProjectAccountantRequest({
    project_id: PROJECT_ID,
    accountant_ref: ACCOUNTANT_A_REF,
    valid_from: todayVn,
    expected_version: 0,
    reason: "Phân công kế toán dự án mới",
    idempotency_key: IDEMPOTENCY_KEY,
  });
  assert.equal(assignAcc.ok, true);
  assert.equal(
    parseAssignProjectAccountantBody(
      assignAcc.request.body,
      assignAcc.request.headers["Idempotency-Key"],
    ).ok,
    true,
  );

  const endAcc = buildEndProjectAccountantRequest({
    expected_version: 1,
    valid_to: todayVn,
    reason: "Bàn giao dự án sang kế toán B",
    idempotency_key: IDEMPOTENCY_KEY,
  });
  assert.equal(endAcc.ok, true);
  assert.equal(
    parseEndProjectAccountantBody(endAcc.request.body, endAcc.request.headers["Idempotency-Key"]).ok,
    true,
  );

  const assignRole = buildAssignGlobalRoleRequest({
    account_ref: ACCOUNTANT_A_REF,
    role_code: "GLOBAL_RECONCILER",
    valid_from: todayVn,
    expected_version: 0,
    reason: "Cấp quyền BoD đối soát toàn cục",
    idempotency_key: IDEMPOTENCY_KEY,
  });
  assert.equal(assignRole.ok, true);
  assert.equal(
    parseAssignGlobalRoleBody(
      assignRole.request.body,
      assignRole.request.headers["Idempotency-Key"],
    ).ok,
    true,
  );

  const endRole = buildEndGlobalRoleRequest({
    expected_version: 1,
    valid_to: null,
    reason: "Kết thúc quyền đối soát toàn cục",
    idempotency_key: IDEMPOTENCY_KEY,
  });
  assert.equal(endRole.ok, true);
  assert.equal(
    parseEndGlobalRoleBody(endRole.request.body, endRole.request.headers["Idempotency-Key"]).ok,
    true,
  );

  // 10. Reserve & finalize evidence requests -> server parsers
  const reserveBuilt = buildReserveEvidenceRequest({
    target_kind: "ENTRY",
    target_id: ENTRY_ID,
    mime_type: "image/jpeg",
    size_bytes: 512000,
    checksum_sha256: SAMPLE_SHA256.toUpperCase(),
    idempotency_key: IDEMPOTENCY_KEY,
  });
  assert.equal(reserveBuilt.ok, true);
  assert.equal(
    parseReserveVendorFinanceEvidenceBody(
      reserveBuilt.request.body,
      reserveBuilt.request.headers["Idempotency-Key"],
    ).ok,
    true,
  );
  assert.deepEqual(parseFinalizeVendorFinanceEvidenceBody(buildFinalizeEvidenceRequest().body), {
    ok: true,
  });
});

test("HTTP response envelope parsers validate all 18 VFIN-02 endpoint contracts and fail closed on tampered invariants, fake revenue, or leaked fields", () => {
  const entry = makeEntryProjection({ evidence: makeEvidenceSummary() });
  const rec = makeReconciliationProjection({ evidence: makeEvidenceSummary() });

  // 0. Context options envelope
  assert.ok(
    parseVendorFinanceContextEnvelope({
      ok: true,
      data: {
        authorization_date: "2026-10-25",
        allowed_actions: {
          visibility_scope: "PROJECT_SCOPED",
          record_scope: "ASSIGNED_PROJECTS",
          reconcile_scope: "ASSIGNED_PROJECTS",
          can_view: true,
          can_record: true,
          can_reconcile: true,
          can_manage_project_assignments: false,
        },
        has_legacy_unallocated: false,
        projects: [
          {
            project_id: PROJECT_ID,
            display_name: "Dự án Tuyển dụng Miền Bắc",
            active: true,
            active_accountant_ref: ACCOUNTANT_A_REF,
            active_accountant_display_name: "Nguyễn Thị Kế Toán A",
            has_active_accountant: true,
            can_record_for_project: true,
            can_reconcile_for_project: true,
          },
        ],
        vendors: [{ vendor_id: "VND-001", display_name: "Sao Việt", active: true }],
        accountants: [
          {
            accountant_ref: ACCOUNTANT_A_REF,
            display_name: "Nguyễn Thị Kế Toán A",
          },
        ],
      },
    }),
  );

  // 1. Vendor list envelope (with MULTI_LEDGER sub_ledgers)
  const validList = {
    ok: true,
    data: {
      authorization_date: "2026-10-25",
      allowed_actions: {
        visibility_scope: "ALL",
        can_view: true,
        can_record: false,
        can_reconcile: true,
        can_manage_project_assignments: false,
        active_assigned_project_count: 0,
      },
      summary: {
        total_payable_minor: "30000000",
        total_advance_minor: "0",
        net_balance_minor: "30000000",
        vendors_with_payable_count: 1,
        vendors_with_advance_count: 0,
        vendors_with_nonzero_balance_count: 1,
        total_vendor_count: 1,
        uninitialized_vendor_count: 0,
        sub_ledger_count: 2,
      },
      filters: {
        search: null,
        active: "all",
        balance_filter: "all",
        project_id: null,
        accountant_ref: null,
        ledger_scope: "all",
        contract_type: "all",
      },
      page: 1,
      page_size: 25,
      total: 1,
      has_more: false,
      vendors: [
        {
          vendor_id: "VND-001",
          display_name: "Sao Việt",
          active: true,
          sub_ledger_count: 2,
          payable_total_minor: "30000000",
          advance_total_minor: "0",
          current_balance_minor: "0",
          balance_direction: "MULTI_LEDGER",
          entry_count: 3,
          has_opening_entry: true,
          eligible_for_opening: false,
          last_effective_date: "2026-10-25",
          last_entry_at: "2026-10-25T09:00:00.000Z",
          last_reconciled_as_of_date: "2026-10-25",
          sub_ledgers: [
            {
              ledger_scope: "PROJECT_ACCOUNTANT",
              project_id: PROJECT_ID,
              project_display_name: "Dự án Tuyển dụng Miền Bắc",
              accountant_ref: ACCOUNTANT_A_REF,
              responsible_accountant_display_name: "Nguyễn Thị Kế Toán A",
              contract_type: "SEASONAL",
              current_balance_minor: "10000000",
              balance_direction: "PAYABLE",
              entry_count: 2,
              has_opening_entry: true,
              eligible_for_opening: false,
              last_reconciled_as_of_date: "2026-10-25",
            },
          ],
        },
      ],
    },
  };
  assert.ok(parseVendorListEnvelope(validList));
  assert.equal(parseVendorListEnvelope({ ...validList, extra: 1 }), null);

  // 2. Vendor detail envelope
  const subLedgerDetail = {
    ledger_scope: "PROJECT_ACCOUNTANT",
    project_id: PROJECT_ID,
    project_display_name: "Dự án Tuyển dụng Miền Bắc",
    project_active: true,
    accountant_ref: ACCOUNTANT_A_REF,
    responsible_accountant_display_name: "Nguyễn Thị Kế Toán A",
    contract_type: "SEASONAL",
    is_active_assignment: true,
    current_balance_minor: "10000000",
    balance_direction: "PAYABLE",
    latest_sequence: 3,
    entry_count: 3,
    has_opening_entry: true,
    eligible_for_opening: false,
    can_record_entry: true,
    can_reconcile: true,
    can_classify_contract_type: false,
    classification: null,
  };
  const validDetail = {
    ok: true,
    data: {
      authorization_date: "2026-10-25",
      allowed_actions: {
        visibility_scope: "PROJECT_SCOPED",
        can_view: true,
        can_record: true,
        can_reconcile: true,
        can_manage_project_assignments: false,
        allowed_entry_types: ["DEBT_RECORDED", "PAYMENT_RECORDED"],
      },
      selected_sub_ledger: subLedgerDetail,
      sub_ledgers: [subLedgerDetail],
      vendor: {
        vendor_id: "VND-001",
        display_name: "Sao Việt",
        active: true,
        current_balance_minor: "10000000",
        balance_direction: "PAYABLE",
        latest_sequence: 3,
        entry_count: 3,
        has_opening_entry: true,
        eligible_for_opening: false,
        totals: {
          opening_payable_minor: "15000000",
          opening_advance_minor: "0",
          debt_recorded_minor: "0",
          payroll_recorded_minor: "0",
          payment_recorded_minor: "5000000",
          advance_recorded_minor: "0",
          adjustment_increase_minor: "0",
          adjustment_decrease_minor: "0",
          reversed_entry_count: 0,
        },
        latest_reconciliation: rec,
        recent_reconciliations: [rec],
      },
    },
  };
  assert.ok(parseVendorDetailEnvelope(validDetail));
  assert.ok(
    parseVendorDetailEnvelope({
      ok: true,
      data: {
        ...validDetail.data,
        selected_sub_ledger: { ...subLedgerDetail, can_apply_vendor_advance: true },
        sub_ledgers: [{ ...subLedgerDetail, can_apply_vendor_advance: true }],
      },
    }),
  );
  assert.equal(
    parseVendorDetailEnvelope({
      ok: true,
      data: {
        ...validDetail.data,
        selected_sub_ledger: { ...subLedgerDetail, can_apply_shared_advance_offset: true },
        sub_ledgers: [{ ...subLedgerDetail, can_apply_shared_advance_offset: true }],
      },
    }),
    null,
  );

  // 3. Entries page envelope + keyset cursor invariant
  const nextCursor = encodeVendorEntriesCursor({
    vendor_id: "VND-001",
    before_sequence: 3,
    project_id: PROJECT_ID,
    accountant_ref: ACCOUNTANT_A_REF,
    ledger_scope: "PROJECT_ACCOUNTANT",
    month: null,
  });
  assert.ok(
    parseVendorEntriesPageEnvelope({
      ok: true,
      data: {
        authorization_date: "2026-10-25",
        vendor_id: "VND-001",
        page_size: 25,
        has_more: true,
        next_cursor: nextCursor,
        entries: [entry],
      },
    }),
  );
  assert.equal(
    parseVendorEntriesPageEnvelope({
      ok: true,
      data: {
        authorization_date: "2026-10-25",
        vendor_id: "VND-001",
        page_size: 25,
        has_more: true,
        next_cursor: null,
        entries: [entry],
      },
    }),
    null,
  );

  // 4. Single entry, record entry, reverse entry envelopes
  assert.ok(
    parseSingleEntryEnvelope({
      ok: true,
      data: {
        authorization_date: "2026-10-25",
        allowed_actions: { visibility_scope: "PROJECT_SCOPED", can_view: true, can_record: false },
        entry,
      },
    }),
  );
  assert.ok(parseRecordEntryEnvelope({ ok: true, data: { entry, replayed: false } }));
  assert.ok(
    parseReverseEntryEnvelope({
      ok: true,
      data: {
        reversal_entry: makeEntryProjection({
          entry_id: REVERSAL_ENTRY_ID,
          vendor_sequence: 4,
          cursor_sequence: 4,
          document_no: "VFIN-2026-000004",
          entry_type: "REVERSAL",
          balance_before_minor: "10000000",
          balance_delta_minor: "5000000",
          balance_after_minor: "15000000",
          reverses_entry_id: ENTRY_ID,
          reverses_document_no: "VFIN-2026-000003",
          can_reverse: false,
        }),
        reversed_entry: makeEntryProjection({
          reversed_by_entry_id: REVERSAL_ENTRY_ID,
          reversed_by_document_no: "VFIN-2026-000004",
          can_reverse: false,
        }),
        replayed: false,
      },
    }),
  );

  // Broken ledger invariant (`before + delta !== after`) or modified disclaimer or leaked `app_user_id` MUST fail closed
  assert.equal(
    parseRecordEntryEnvelope({
      ok: true,
      data: {
        entry: makeEntryProjection({ balance_after_minor: "9999999" }),
        replayed: false,
      },
    }),
    null,
  );
  assert.equal(
    parseRecordEntryEnvelope({
      ok: true,
      data: {
        entry: makeEntryProjection({ internal_disclaimer: "Đã thanh toán qua ngân hàng" }),
        replayed: false,
      },
    }),
    null,
  );
  assert.equal(
    parseRecordEntryEnvelope({
      ok: true,
      data: {
        entry: { ...entry, app_user_id: ENTRY_ID },
        replayed: false,
      },
    }),
    null,
  );

  // 5b. Classify sub-ledger envelope
  assert.ok(
    parseClassifySubLedgerEnvelope({
      ok: true,
      data: {
        classification: {
          classification_id: BATCH_ID,
          vendor_id: "VND-001",
          project_id: PROJECT_ID,
          project_display_name_snapshot: "Dự án Tuyển dụng Miền Bắc",
          accountant_ref: ACCOUNTANT_A_REF,
          responsible_accountant_display_name: "Nguyễn Thị Kế Toán A",
          source_contract_type: "UNCLASSIFIED",
          target_contract_type: "OFFICIAL",
          classified_entry_count: 3,
          classified_reconciliation_count: 1,
          closing_balance_minor: "10000000",
          reason: "Đối chiếu hợp đồng gốc",
          classified_by_display_name: "Nguyễn Thị Kế Toán A",
          classified_at: "2026-10-25T10:30:00.000Z",
        },
        replayed: false,
      },
    }),
  );

  // 6. Reconciliations page & create envelopes + broken difference invariant check
  assert.ok(
    parseVendorReconciliationsPageEnvelope({
      ok: true,
      data: {
        authorization_date: "2026-10-25",
        vendor_id: "VND-001",
        page: 1,
        page_size: 15,
        total: 1,
        has_more: false,
        reconciliations: [rec],
      },
    }),
  );
  assert.ok(
    parseCreateReconciliationEnvelope({
      ok: true,
      data: { reconciliation: rec, replayed: false },
    }),
  );
  assert.equal(
    parseCreateReconciliationEnvelope({
      ok: true,
      data: {
        reconciliation: makeReconciliationProjection({ difference_minor: "999" }),
        replayed: false,
      },
    }),
    null,
  );

  // 7. Monthly project debt report envelope + fail-closed check against fake revenue ("0")
  const validMonthlyEnvelope = {
    ok: true,
    data: {
      authorization_date: "2026-10-25",
      allowed_actions: {
        visibility_scope: "ALL",
        can_view: true,
        can_record: false,
        can_reconcile: true,
        can_manage_project_assignments: false,
      },
      filters: {
        month: "2026-10",
        project_id: null,
        accountant_ref: null,
        vendor_id: null,
        contract_type: "all",
      },
      totals: {
        project_revenue_status: "MISSING_CANONICAL_SOURCE",
        project_revenue_minor: null,
        project_accountant_book_count: 1,
        sub_ledger_count: 1,
        obligations_in_month_minor: "15000000",
        paid_in_month_minor: "5000000",
        advanced_in_month_minor: "0",
        paid_and_advanced_in_month_minor: "5000000",
        closing_payable_minor: "10000000",
        closing_advance_minor: "0",
      },
      project_accountant_summaries: [
        {
          project_id: PROJECT_ID,
          project_display_name: "Dự án Tuyển dụng Miền Bắc",
          project_active: true,
          accountant_ref: ACCOUNTANT_A_REF,
          responsible_accountant_display_name: "Nguyễn Thị Kế Toán A",
          contract_type: "SEASONAL",
          is_currently_assigned: true,
          project_revenue_status: "MISSING_CANONICAL_SOURCE",
          project_revenue_minor: null,
          vendor_count: 1,
          obligations_in_month_minor: "15000000",
          paid_in_month_minor: "5000000",
          advanced_in_month_minor: "0",
          paid_and_advanced_in_month_minor: "5000000",
          closing_payable_minor: "10000000",
          closing_advance_minor: "0",
          in_month_entry_count: 2,
        },
      ],
      rows: [
        {
          project_id: PROJECT_ID,
          project_display_name: "Dự án Tuyển dụng Miền Bắc",
          project_active: true,
          accountant_ref: ACCOUNTANT_A_REF,
          responsible_accountant_display_name: "Nguyễn Thị Kế Toán A",
          contract_type: "SEASONAL",
          is_currently_assigned: true,
          vendor_id: "VND-001",
          vendor_display_name: "Sao Việt",
          vendor_active: true,
          project_revenue_status: "MISSING_CANONICAL_SOURCE",
          project_revenue_minor: null,
          balance_before_month_minor: "0",
          opening_payable_in_month_minor: "15000000",
          opening_advance_in_month_minor: "0",
          obligations_in_month_minor: "15000000",
          paid_in_month_minor: "5000000",
          advanced_in_month_minor: "0",
          paid_and_advanced_in_month_minor: "5000000",
          net_change_in_month_minor: "10000000",
          closing_balance_minor: "10000000",
          closing_direction: "PAYABLE",
          closing_payable_minor: "10000000",
          closing_advance_minor: "0",
          current_balance_minor: "10000000",
          in_month_entry_count: 2,
          total_entry_count: 2,
        },
      ],
      legacy_unallocated_rows: [],
    },
  };
  assert.ok(parseMonthlyReportEnvelope(validMonthlyEnvelope));
  // VFIN-04 monthly report payload with 9 allowed_actions fields + advance_offset_in_month_minor
  const validVfin04MonthlyEnvelope = {
    ok: true,
    data: {
      ...validMonthlyEnvelope.data,
      allowed_actions: {
        ...validMonthlyEnvelope.data.allowed_actions,
        can_view_shared_advance: true,
        can_fund_vendor_advance: false,
        can_record_vendor_refund: false,
        can_apply_vendor_advance: false,
        active_assigned_project_count: 0,
      },
      totals: {
        ...validMonthlyEnvelope.data.totals,
        advance_offset_in_month_minor: "3000000",
      },
      project_accountant_summaries: validMonthlyEnvelope.data.project_accountant_summaries.map((s) => ({
        ...s,
        advance_offset_in_month_minor: "3000000",
      })),
      rows: validMonthlyEnvelope.data.rows.map((r) => ({
        ...r,
        advance_offset_in_month_minor: "3000000",
      })),
    },
  };
  const parsedVfin04Monthly = parseMonthlyReportEnvelope(validVfin04MonthlyEnvelope);
  assert.ok(parsedVfin04Monthly);
  assert.equal(parsedVfin04Monthly.allowed_actions.can_apply_vendor_advance, false);
  assert.equal(parsedVfin04Monthly.totals.advance_offset_in_month_minor, "3000000");
  assert.equal(
    parseMonthlyReportEnvelope({
      ok: true,
      data: {
        ...validVfin04MonthlyEnvelope.data,
        totals: {
          ...validVfin04MonthlyEnvelope.data.totals,
          paid_and_offset_in_month_minor: "8000000",
        },
      },
    }),
    null,
    "unknown field paid_and_offset_in_month_minor must fail closed",
  );
  assert.equal(
    parseMonthlyReportEnvelope({
      ok: true,
      data: {
        ...validMonthlyEnvelope.data,
        totals: { ...validMonthlyEnvelope.data.totals, project_revenue_minor: "0" },
      },
    }),
    null,
  );
  // Month / custom range mode returns `period.label: null`
  const monthlyWithNullablePeriod = parseMonthlyReportEnvelope({
    ok: true,
    data: {
      ...validVfin04MonthlyEnvelope.data,
      period: {
        period_id: null,
        period_code: null,
        label: null,
        start_date: "2026-10-01",
        end_date: "2026-10-31",
        status: null,
        month: "2026-10",
      },
    },
  });
  assert.ok(monthlyWithNullablePeriod, "period.label = null in month/custom range mode must parse");
  assert.equal(monthlyWithNullablePeriod.period?.label, null);
  assert.equal(
    parseMonthlyReportEnvelope({
      ok: true,
      data: {
        ...validVfin04MonthlyEnvelope.data,
        period: {
          period_id: null,
          period_code: null,
          label: "",
          start_date: "2026-10-01",
          end_date: "2026-10-31",
          status: null,
          month: "2026-10",
        },
      },
    }),
    null,
    "empty string period.label must fail closed",
  );

  // 8. Admin governance envelopes (project accountants, vendor links, global roles)
  const sampleAccount = {
    account_ref: ACCOUNTANT_A_REF,
    display_name: "Nguyễn Thị Kế Toán A",
    login_id: "ketoan.a",
    personnel_code: "KT001",
    account_enabled: true,
  };
  const sampleAssignment = {
    assignment_id: ASSIGNMENT_ID,
    project_id: PROJECT_ID,
    version: 1,
    accountant: sampleAccount,
    accountant_in_accounting_department: true,
    valid_from: "2026-10-01",
    valid_to: null,
    state: "ACTIVE",
    assign_reason: "Phân công đầu kỳ",
    end_reason: null,
    created_at: "2026-10-01T08:00:00.000Z",
  };
  assert.ok(
    parseAdminProjectAccountantsEnvelope({
      ok: true,
      data: {
        authorization_date: "2026-10-25",
        eligible_accountants: [sampleAccount],
        page: 1,
        page_size: 25,
        total: 1,
        has_more: false,
        projects: [
          {
            project_id: PROJECT_ID,
            display_name: "Dự án Tuyển dụng Miền Bắc",
            active: true,
            next_version: 2,
            transacted_vendor_count: 1,
            current_assignment: sampleAssignment,
            assignments: [sampleAssignment],
          },
        ],
      },
    }),
  );
  assert.ok(
    parseAssignProjectAccountantEnvelope({
      ok: true,
      data: {
        assignment_id: ASSIGNMENT_ID,
        project_id: PROJECT_ID,
        version: 1,
        replayed: false,
      },
    }),
  );
  assert.ok(
    parseEndProjectAccountantEnvelope({
      ok: true,
      data: {
        assignment_id: ASSIGNMENT_ID,
        project_id: PROJECT_ID,
        valid_to: "2026-10-31",
        replayed: false,
      },
    }),
  );
  assert.ok(
    parseAdminGlobalRolesEnvelope({
      ok: true,
      data: {
        authorization_date: "2026-10-25",
        page: 1,
        page_size: 25,
        total: 1,
        has_more: false,
        roles: [
          {
            role_grant_id: ROLE_GRANT_ID,
            account: sampleAccount,
            role_code: "GLOBAL_RECONCILER",
            version: 1,
            valid_from: "2026-10-01",
            valid_to: null,
            state: "ACTIVE",
            grant_reason: "Cấp quyền BoD đối soát",
            end_reason: null,
            created_at: "2026-10-01T08:00:00.000Z",
          },
        ],
        candidates: [
          {
            account: sampleAccount,
            next_version: 2,
            has_open_role: true,
          },
        ],
      },
    }),
  );
  assert.ok(
    parseAssignGlobalRoleEnvelope({
      ok: true,
      data: {
        role_grant_id: ROLE_GRANT_ID,
        account_ref: ACCOUNTANT_A_REF,
        role_code: "GLOBAL_RECONCILER",
        version: 1,
        replayed: false,
      },
    }),
  );
  assert.ok(
    parseEndGlobalRoleEnvelope({
      ok: true,
      data: {
        role_grant_id: ROLE_GRANT_ID,
        account_ref: ACCOUNTANT_A_REF,
        valid_to: "2026-10-31",
        replayed: false,
      },
    }),
  );

  // 9. Evidence reserve, finalize & download envelopes + HTTPS enforcement
  assert.ok(
    parseEvidenceReserveEnvelope({
      ok: true,
      data: {
        evidence_id: EVIDENCE_ID,
        target_kind: "ENTRY",
        target_id: ENTRY_ID,
        mime_type: "image/png",
        size_bytes: 2048,
        checksum_sha256: SAMPLE_SHA256,
        upload: {
          method: "PUT",
          url: "https://r2.example.cloudflarestorage.com/vfin-evidence/object-1?sig=abc",
          expires_at: "2026-10-25T09:20:00.000Z",
          headers: { "Content-Type": "image/png" },
        },
        replayed: false,
      },
    }),
  );
  assert.equal(
    parseEvidenceDownloadEnvelope({
      ok: true,
      data: {
        evidence_id: EVIDENCE_ID,
        target_kind: "ENTRY",
        target_id: ENTRY_ID,
        mime_type: "image/png",
        size_bytes: 2048,
        checksum_sha256: SAMPLE_SHA256,
        download: {
          url: "http://insecure.example.com/object-1",
          expires_at: "2026-10-25T09:20:00.000Z",
        },
      },
    }),
    null,
  );
  assert.ok(
    parseEvidenceFinalizeEnvelope({
      ok: true,
      data: {
        evidence: {
          ...makeEvidenceSummary(),
          target_kind: "ENTRY",
          target_id: ENTRY_ID,
        },
        replayed: false,
      },
    }),
  );
  assert.ok(
    parseEvidenceDownloadEnvelope({
      ok: true,
      data: {
        evidence_id: EVIDENCE_ID,
        target_kind: "ENTRY",
        target_id: ENTRY_ID,
        mime_type: "image/png",
        size_bytes: 2048,
        checksum_sha256: SAMPLE_SHA256,
        download: {
          url: "https://r2.example.cloudflarestorage.com/vfin-evidence/object-1?sig=read",
          expires_at: "2026-10-25T09:17:00.000Z",
        },
      },
    }),
  );
});

test("classifyVendorFinanceError maps VFIN-01 and VFIN-02 error codes to sanitized Vietnamese guidance without leaking internal strings", () => {
  const batchConflict = classifyVendorFinanceError(
    {
      ok: false,
      code: "VENDOR_FINANCE_VENDOR_ALREADY_INITIALIZED",
      internal_sql_detail: "DETAIL: Key (vendor_id)=(VND-001) already exists",
    },
    409,
  );
  assert.equal(batchConflict.code, "VENDOR_FINANCE_VENDOR_ALREADY_INITIALIZED");
  assert.equal(batchConflict.isWholeBatchRollback, true);
  assert.equal(batchConflict.shouldRotateIdempotencyKey, true);
  assert.doesNotMatch(batchConflict.message, /Key \(vendor_id\)/);

  const projectDenied = classifyVendorFinanceError(
    { ok: false, code: "VENDOR_FINANCE_PROJECT_ACCESS_DENIED" },
    403,
  );
  assert.equal(projectDenied.shouldRotateIdempotencyKey, false);
  assert.match(projectDenied.message, /dự án do bạn trực tiếp phụ trách/);

  const storageTemp = classifyVendorFinanceError(
    { ok: false, code: "VENDOR_FINANCE_STORAGE_UNAVAILABLE" },
    503,
  );
  assert.equal(storageTemp.shouldRotateIdempotencyKey, false);
  assert.equal(storageTemp.isWholeBatchRollback, false);

  const recordDenied = classifyVendorFinanceError(
    { ok: false, code: "VENDOR_FINANCE_RECORD_DENIED" },
    403,
  );
  assert.equal(recordDenied.shouldRotateIdempotencyKey, false);
  assert.match(recordDenied.message, /không có quyền ghi nhận/);
});

test("uploadEvidenceForCommittedTarget executes reserve -> PUT -> finalize and safely resumes PUT or finalize without ever calling money mutation endpoints", async () => {
  const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xaa, 0xbb]);
  const expectedSha256 = createHash("sha256").update(pngBytes).digest("hex");
  const file = makeFakeImageFile({ bytes: pngBytes });

  assert.equal(
    await computeBrowserSha256Hex(await file.arrayBuffer()),
    expectedSha256,
  );
  assert.equal(
    validateEvidenceFilePreflight({ name: "doc.pdf", type: "application/pdf", size: 100 }).ok,
    false,
  );
  assert.equal(
    validateEvidenceFilePreflight({
      name: "huge.jpg",
      type: "image/jpeg",
      size: VFIN_UI_EVIDENCE_MAX_BYTES + 1,
    }).ok,
    false,
  );

  const nowFixed = Date.parse("2026-10-25T09:00:00.000Z");
  const futureExpiry = "2026-10-25T09:05:00.000Z";
  const presignedPutUrl = "https://r2.example.cloudflarestorage.com/vfin-evidence/put-1";
  const presignedPutUrl2 = "https://r2.example.cloudflarestorage.com/vfin-evidence/put-2";

  const callsA = [];
  let putAttemptA = 0;
  const fakeFetchA = async (url, init = {}) => {
    callsA.push({ url: String(url), method: init.method ?? "GET" });
    if (url === "/api/vendor-finance/evidence/reserve") {
      return new Response(
        JSON.stringify({
          ok: true,
          data: {
            evidence_id: EVIDENCE_ID,
            target_kind: "ENTRY",
            target_id: ENTRY_ID,
            mime_type: "image/png",
            size_bytes: pngBytes.byteLength,
            checksum_sha256: expectedSha256,
            upload: {
              method: "PUT",
              url: presignedPutUrl,
              expires_at: futureExpiry,
              headers: { "Content-Type": "image/png" },
            },
            replayed: false,
          },
        }),
        { status: 201 },
      );
    }
    if (url === presignedPutUrl) {
      putAttemptA += 1;
      if (putAttemptA === 1) {
        throw new TypeError("Failed to fetch");
      }
      return new Response(null, { status: 200 });
    }
    if (url === `/api/vendor-finance/evidence/${EVIDENCE_ID}/finalize`) {
      return new Response(
        JSON.stringify({
          ok: true,
          data: {
            evidence: {
              evidence_id: EVIDENCE_ID,
              target_kind: "ENTRY",
              target_id: ENTRY_ID,
              status: "READY",
              mime_type: "image/png",
              size_bytes: pngBytes.byteLength,
              checksum_sha256: expectedSha256,
              finalized_at: "2026-10-25T09:01:00.000Z",
            },
            replayed: false,
          },
        }),
        { status: 200 },
      );
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const firstAttempt = await uploadEvidenceForCommittedTarget({
    target_kind: "ENTRY",
    target_id: ENTRY_ID,
    file,
    fetchImpl: fakeFetchA,
    createIdempotencyKey: () => IDEMPOTENCY_KEY,
    nowMs: () => nowFixed,
  });
  assert.equal(firstAttempt.ok, false);
  assert.equal(firstAttempt.stage, "put");
  assert.ok(firstAttempt.resumeState);
  assert.equal(firstAttempt.resumeState.put_completed, false);

  const retryAttempt = await uploadEvidenceForCommittedTarget({
    target_kind: "ENTRY",
    target_id: ENTRY_ID,
    file,
    resumeState: firstAttempt.resumeState,
    fetchImpl: fakeFetchA,
    createIdempotencyKey: () => IDEMPOTENCY_KEY,
    nowMs: () => nowFixed,
  });
  assert.equal(retryAttempt.ok, true);
  assert.equal(retryAttempt.evidence.evidence_id, EVIDENCE_ID);
  assert.deepEqual(callsA, [
    { url: "/api/vendor-finance/evidence/reserve", method: "POST" },
    { url: presignedPutUrl, method: "PUT" },
    { url: presignedPutUrl, method: "PUT" },
    { url: `/api/vendor-finance/evidence/${EVIDENCE_ID}/finalize`, method: "POST" },
  ]);

  const callsB = [];
  let finalizeAttemptB = 0;
  const fakeFetchB = async (url, init = {}) => {
    callsB.push({ url: String(url), method: init.method ?? "GET" });
    if (url === "/api/vendor-finance/evidence/reserve") {
      const nextId = callsB.filter((c) => c.url.endsWith("/reserve")).length === 1
        ? EVIDENCE_ID
        : EVIDENCE_ID_2;
      const nextPut = nextId === EVIDENCE_ID ? presignedPutUrl : presignedPutUrl2;
      return new Response(
        JSON.stringify({
          ok: true,
          data: {
            evidence_id: nextId,
            target_kind: "RECONCILIATION",
            target_id: RECONCILIATION_ID,
            mime_type: "image/png",
            size_bytes: pngBytes.byteLength,
            checksum_sha256: expectedSha256,
            upload: {
              method: "PUT",
              url: nextPut,
              expires_at: futureExpiry,
              headers: { "Content-Type": "image/png" },
            },
            replayed: false,
          },
        }),
        { status: 201 },
      );
    }
    if (url === presignedPutUrl || url === presignedPutUrl2) {
      return new Response(null, { status: 200 });
    }
    if (url === `/api/vendor-finance/evidence/${EVIDENCE_ID}/finalize`) {
      finalizeAttemptB += 1;
      if (finalizeAttemptB === 1) {
        return new Response(
          JSON.stringify({ ok: false, code: "VENDOR_FINANCE_STORAGE_UNAVAILABLE" }),
          { status: 503 },
        );
      }
      return new Response(
        JSON.stringify({ ok: false, code: "VENDOR_FINANCE_EVIDENCE_RESERVATION_EXPIRED" }),
        { status: 409 },
      );
    }
    if (url === `/api/vendor-finance/evidence/${EVIDENCE_ID_2}/finalize`) {
      return new Response(
        JSON.stringify({
          ok: true,
          data: {
            evidence: {
              evidence_id: EVIDENCE_ID_2,
              target_kind: "RECONCILIATION",
              target_id: RECONCILIATION_ID,
              status: "READY",
              mime_type: "image/png",
              size_bytes: pngBytes.byteLength,
              checksum_sha256: expectedSha256,
              finalized_at: "2026-10-25T09:02:00.000Z",
            },
            replayed: false,
          },
        }),
        { status: 200 },
      );
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const firstB = await uploadEvidenceForCommittedTarget({
    target_kind: "RECONCILIATION",
    target_id: RECONCILIATION_ID,
    file,
    fetchImpl: fakeFetchB,
    createIdempotencyKey: () => IDEMPOTENCY_KEY,
    nowMs: () => nowFixed,
  });
  assert.equal(firstB.ok, false);
  assert.equal(firstB.stage, "finalize");
  assert.ok(firstB.resumeState);
  assert.equal(firstB.resumeState.put_completed, true);

  const secondB = await uploadEvidenceForCommittedTarget({
    target_kind: "RECONCILIATION",
    target_id: RECONCILIATION_ID,
    file,
    resumeState: firstB.resumeState,
    fetchImpl: fakeFetchB,
    createIdempotencyKey: () => IDEMPOTENCY_KEY,
    nowMs: () => nowFixed,
  });
  assert.equal(secondB.ok, true);
  assert.equal(secondB.evidence.evidence_id, EVIDENCE_ID_2);
  assert.deepEqual(callsB, [
    { url: "/api/vendor-finance/evidence/reserve", method: "POST" },
    { url: presignedPutUrl, method: "PUT" },
    { url: `/api/vendor-finance/evidence/${EVIDENCE_ID}/finalize`, method: "POST" },
    { url: `/api/vendor-finance/evidence/${EVIDENCE_ID}/finalize`, method: "POST" },
    { url: "/api/vendor-finance/evidence/reserve", method: "POST" },
    { url: presignedPutUrl2, method: "PUT" },
    { url: `/api/vendor-finance/evidence/${EVIDENCE_ID_2}/finalize`, method: "POST" },
  ]);

  for (const call of [...callsA, ...callsB]) {
    assert.doesNotMatch(call.url, /\/vendors\/.*\/(entries|reconciliations)/);
  }
});

test("VFIN-04: Shared advance URL/request builders, redaction-aware envelope parsers, and XLSX blob/filename helpers", async () => {
  assert.equal(VFIN_UI_CREATOR_NORMAL_ENTRY_TYPES.includes("ADVANCE_RECORDED"), false);
  assert.deepEqual(VFIN_UI_SHARED_ADVANCE_MOVEMENT_TYPES, [
    "ADVANCE_FUNDED",
    "VENDOR_REFUND_RECORDED",
    "PROJECT_OFFSET_APPLIED",
    "REVERSAL",
  ]);
  assert.deepEqual(VFIN_UI_NORMAL_SHARED_ADVANCE_MOVEMENT_TYPES, [
    "ADVANCE_FUNDED",
    "VENDOR_REFUND_RECORDED",
    "PROJECT_OFFSET_APPLIED",
  ]);
  assert.equal(VFIN_UI_REDACTED_FIELD_LABEL_VI, "Không hiển thị theo phạm vi quyền");

  // 1. Export URL carries active filters and never sends page / page_size
  const exportUrl = buildVendorExportUrl({
    search: "  Alpha  ",
    active: "active",
    balance_filter: "payable",
    project_id: PROJECT_ID,
    accountant_ref: ACCOUNTANT_A_REF.toUpperCase(),
    ledger_scope: "PROJECT_ACCOUNTANT",
    contract_type: "SEASONAL",
  });
  assert.doesNotMatch(exportUrl, /page=|page_size=/);
  assert.deepEqual(parseExportVendorFinanceVendorsQuery(new URL(`http://localhost${exportUrl}`)), {
    ok: true,
    value: {
      search: "Alpha",
      active: "active",
      balance_filter: "payable",
      project_id: PROJECT_ID,
      accountant_ref: ACCOUNTANT_A_REF,
      ledger_scope: "PROJECT_ACCOUNTANT",
      contract_type: "SEASONAL",
      partner_kind: "ALL",
      tax_type: "all",
      overdue_only: false,
    },
  });

  // 2. Shared advances URL & endpoints
  const movCursor = encodeSharedAdvanceMovementsCursor({
    vendor_id: "VND-001",
    before_sequence: 7,
    movement_type: "PROJECT_OFFSET_APPLIED",
  });
  const sharedAdvUrl = buildVendorSharedAdvancesUrl("VND-001", {
    cursor: movCursor,
    movement_type: "PROJECT_OFFSET_APPLIED",
    page_size: 25,
  });
  assert.deepEqual(
    parseListSharedAdvanceMovementsQuery(
      new URL(`http://localhost${sharedAdvUrl}`),
      "VND-001",
    ),
    {
      ok: true,
      value: {
        partner_kind: "VENDOR",
        before_sequence: 7,
        movement_type: "PROJECT_OFFSET_APPLIED",
        page_size: 25,
      },
    },
  );
  assert.equal(
    buildFundVendorSharedAdvanceUrl("VND-001"),
    "/api/vendor-finance/vendors/VND-001/shared-advances/fund",
  );
  assert.equal(
    buildRecordVendorRefundUrl("VND-001"),
    "/api/vendor-finance/vendors/VND-001/shared-advances/refund",
  );
  assert.equal(
    buildApplyVendorSharedAdvanceOffsetUrl("VND-001"),
    "/api/vendor-finance/vendors/VND-001/shared-advances/apply-offset",
  );
  assert.equal(
    buildReverseVendorSharedAdvanceMovementUrl(ENTRY_ID),
    `/api/vendor-finance/shared-advances/${ENTRY_ID}/reverse`,
  );

  // 3. Shared advance request builders round-trip through backend parsers
  const fundReq = buildFundSharedAdvanceRequest({
    amount_input: "50.000.000",
    effective_date: "2026-10-25",
    reason: "  Ứng tiền đợt 1 cho Vendor  ",
    idempotency_key: IDEMPOTENCY_KEY,
  });
  assert.equal(fundReq.ok, true);
  assert.equal("project_id" in fundReq.request.body, false);
  assert.equal("contract_type" in fundReq.request.body, false);
  assert.equal(
    parseFundSharedAdvanceBody(
      fundReq.request.body,
      fundReq.request.headers["Idempotency-Key"],
    ).ok,
    true,
  );

  const refundOverCap = buildRecordVendorRefundRequest({
    amount_input: "60.000.000",
    effective_date: "2026-10-25",
    reason: "Hoàn ứng vượt số dư",
    idempotency_key: IDEMPOTENCY_KEY,
    available_shared_advance_minor: "50000000",
  });
  assert.equal(refundOverCap.ok, false);
  assert.match(refundOverCap.message, /vượt quá số dư ứng dùng chung/);

  const refundReq = buildRecordVendorRefundRequest({
    amount_input: "20.000.000",
    effective_date: "2026-10-25",
    reason: "Vendor hoàn ứng tiền mặt",
    idempotency_key: IDEMPOTENCY_KEY,
    available_shared_advance_minor: "50000000",
  });
  assert.equal(refundReq.ok, true);
  assert.equal(
    parseRecordVendorRefundBody(
      refundReq.request.body,
      refundReq.request.headers["Idempotency-Key"],
    ).ok,
    true,
  );

  const offsetOverPayable = buildApplySharedAdvanceOffsetRequest({
    project_id: PROJECT_ID,
    contract_type: "SEASONAL",
    amount_input: "30.000.000",
    effective_date: "2026-10-25",
    reason: "Khấu trừ vượt công nợ phải trả",
    idempotency_key: IDEMPOTENCY_KEY,
    available_shared_advance_minor: "50000000",
    current_subledger_payable_minor: "25000000",
  });
  assert.equal(offsetOverPayable.ok, false);
  assert.match(offsetOverPayable.message, /vượt quá công nợ phải trả/);

  const offsetReq = buildApplySharedAdvanceOffsetRequest({
    project_id: PROJECT_ID,
    contract_type: "SEASONAL",
    amount_input: "25.000.000",
    effective_date: "2026-10-25",
    reason: "Khấu trừ ứng vào sổ thời vụ",
    idempotency_key: IDEMPOTENCY_KEY,
    available_shared_advance_minor: "50000000",
    current_subledger_payable_minor: "25000000",
  });
  assert.equal(offsetReq.ok, true);
  assert.equal(
    parseApplySharedAdvanceOffsetBody(
      offsetReq.request.body,
      offsetReq.request.headers["Idempotency-Key"],
    ).ok,
    true,
  );

  const revMovReq = buildReverseSharedAdvanceMovementRequest({
    effective_date: "2026-10-25",
    reason: "Hoàn tác giao dịch ứng",
    idempotency_key: IDEMPOTENCY_KEY,
  });
  assert.equal(revMovReq.ok, true);
  assert.equal(
    parseReverseSharedAdvanceMovementBody(
      revMovReq.request.body,
      revMovReq.request.headers["Idempotency-Key"],
    ).ok,
    true,
  );

  // 4. Shared advance movement projection parser (unredacted + cross-project redacted)
  const baseMovement = {
    movement_id: ENTRY_ID,
    vendor_id: "VND-001",
    vendor_display_name_snapshot: "Công ty Alpha",
    vendor_active: true,
    vendor_advance_sequence: 1,
    cursor_sequence: 1,
    document_no: "VFIN-2026-000001",
    document_kind: "ADVANCE_VOUCHER",
    document_title_vi: "Phiếu ứng tiền dùng chung Vendor",
    movement_type: "ADVANCE_FUNDED",
    amount_minor: "50000000",
    balance_before_minor: "0",
    balance_delta_minor: "50000000",
    balance_after_minor: "50000000",
    effective_date: "2026-10-25",
    reason: "Ứng tiền đợt 1",
    project_entry_id: null,
    project_id: null,
    project_display_name_snapshot: null,
    accountant_ref: null,
    responsible_accountant_display_name: null,
    contract_type: null,
    reverses_movement_id: null,
    reverses_document_no: null,
    reversed_by_movement_id: null,
    reversed_by_document_no: null,
    can_reverse: true,
    can_attach_evidence: false,
    evidence: null,
    created_by_display_name: "Lê Thu Ngân",
    created_at: "2026-10-25T08:00:00.000Z",
    internal_disclaimer: VFIN_UI_INTERNAL_DISCLAIMER_VI,
  };
  assert.ok(parseSharedAdvanceMovementProjection(baseMovement));
  // Rejects can_attach_evidence: true on shared advance movements
  assert.equal(
    parseSharedAdvanceMovementProjection({ ...baseMovement, can_attach_evidence: true }),
    null,
  );

  // Redacted cross-project PROJECT_OFFSET_APPLIED movement (null project_id, reason, created_by_display_name)
  const redactedOffsetMovement = {
    ...baseMovement,
    movement_type: "PROJECT_OFFSET_APPLIED",
    balance_delta_minor: "-10000000",
    balance_before_minor: "50000000",
    balance_after_minor: "40000000",
    reason: null,
    created_by_display_name: null,
    can_reverse: false,
  };
  assert.ok(parseSharedAdvanceMovementProjection(redactedOffsetMovement));

  assert.ok(
    parseVendorSharedAdvancesPageEnvelope({
      ok: true,
      data: {
        authorization_date: "2026-10-25",
        vendor_id: "VND-001",
        shared_advance_balance_minor: "40000000",
        page_size: 25,
        next_cursor: null,
        has_more: false,
        movements: [baseMovement, redactedOffsetMovement],
      },
    }),
  );
  assert.ok(
    parseFundSharedAdvanceEnvelope({
      ok: true,
      data: {
        movement: baseMovement,
        shared_advance_balance_minor: "50000000",
        replayed: false,
      },
    }),
  );
  assert.ok(
    parseRecordVendorRefundEnvelope({
      ok: true,
      data: {
        movement: {
          ...baseMovement,
          movement_id: "30303030-3030-4030-8030-303030303030",
          document_kind: "VENDOR_REFUND_VOUCHER",
          document_title_vi: "Phiếu hoàn ứng tiền dùng chung Vendor",
          movement_type: "VENDOR_REFUND_RECORDED",
          amount_minor: "10000000",
          balance_delta_minor: "-10000000",
          balance_before_minor: "50000000",
          balance_after_minor: "40000000",
        },
        shared_advance_balance_minor: "40000000",
        replayed: false,
      },
    }),
  );

  // 4b. parseApplySharedAdvanceOffsetEnvelope: positive + fail-closed cases
  const offsetEntryId = "40404040-4040-4040-8040-404040404040";
  const offsetMovementId = "50505050-5050-4050-8050-505050505050";
  const offsetEntry = makeEntryProjection({
    entry_id: offsetEntryId,
    vendor_id: "VND-001",
    document_no: "VFIN-2026-000010",
    document_kind: "ADVANCE_OFFSET_VOUCHER",
    document_title_vi: "Phiếu khấu trừ ứng dùng chung vào công nợ dự án",
    entry_type: "ADVANCE_OFFSET_RECORDED",
    amount_minor: "10000000",
    balance_before_minor: "25000000",
    balance_delta_minor: "-10000000",
    balance_after_minor: "15000000",
    can_attach_evidence: false,
  });
  const offsetMovement = {
    ...baseMovement,
    movement_id: offsetMovementId,
    vendor_advance_sequence: 2,
    cursor_sequence: 2,
    document_no: "VFIN-2026-000011",
    document_kind: "ADVANCE_OFFSET_VOUCHER",
    document_title_vi: "Phiếu khấu trừ ứng dùng chung vào công nợ dự án",
    movement_type: "PROJECT_OFFSET_APPLIED",
    amount_minor: "10000000",
    balance_before_minor: "50000000",
    balance_delta_minor: "-10000000",
    balance_after_minor: "40000000",
    project_entry_id: offsetEntryId,
    project_id: PROJECT_ID,
    project_display_name_snapshot: "Dự án Tuyển dụng Miền Bắc",
    accountant_ref: ACCOUNTANT_A_REF,
    responsible_accountant_display_name: "Nguyễn Thị Kế Toán A",
    contract_type: "SEASONAL",
  };

  const parsedApplyOffset = parseApplySharedAdvanceOffsetEnvelope({
    ok: true,
    data: {
      movement: offsetMovement,
      entry: offsetEntry,
      shared_advance_balance_minor: "40000000",
      replayed: false,
    },
  });
  assert.ok(parsedApplyOffset);
  assert.equal(parsedApplyOffset.movement.movement_id, offsetMovementId);
  assert.equal(parsedApplyOffset.entry.entry_id, offsetEntryId);
  assert.equal(parsedApplyOffset.shared_advance_balance_minor, "40000000");

  // Malformed / fail-closed cases for parseApplySharedAdvanceOffsetEnvelope
  assert.equal(
    parseApplySharedAdvanceOffsetEnvelope({
      ok: true,
      data: {
        movement: offsetMovement,
        shared_advance_balance_minor: "40000000",
        replayed: false,
      },
    }),
    null,
  );
  assert.equal(
    parseApplySharedAdvanceOffsetEnvelope({
      ok: true,
      data: {
        movement: offsetMovement,
        entry: { ...offsetEntry, vendor_id: "VND-002" },
        shared_advance_balance_minor: "40000000",
        replayed: false,
      },
    }),
    null,
  );
  assert.equal(
    parseApplySharedAdvanceOffsetEnvelope({
      ok: true,
      data: {
        movement: baseMovement,
        entry: offsetEntry,
        shared_advance_balance_minor: "40000000",
        replayed: false,
      },
    }),
    null,
  );
  assert.equal(
    parseApplySharedAdvanceOffsetEnvelope({
      ok: true,
      data: {
        movement: offsetMovement,
        entry: { ...offsetEntry, entry_type: "PAYMENT_RECORDED" },
        shared_advance_balance_minor: "40000000",
        replayed: false,
      },
    }),
    null,
  );
  assert.equal(
    parseApplySharedAdvanceOffsetEnvelope({
      ok: true,
      data: {
        movement: { ...offsetMovement, project_entry_id: ENTRY_ID },
        entry: offsetEntry,
        shared_advance_balance_minor: "40000000",
        replayed: false,
      },
    }),
    null,
  );
  assert.equal(
    parseApplySharedAdvanceOffsetEnvelope({
      ok: true,
      data: {
        movement: offsetMovement,
        entry: {
          ...offsetEntry,
          amount_minor: "5000000",
          balance_delta_minor: "-5000000",
          balance_after_minor: "20000000",
        },
        shared_advance_balance_minor: "40000000",
        replayed: false,
      },
    }),
    null,
  );
  assert.equal(
    parseApplySharedAdvanceOffsetEnvelope({
      ok: true,
      data: {
        movement: offsetMovement,
        entry: offsetEntry,
        shared_advance_balance_minor: "-1",
        replayed: false,
      },
    }),
    null,
  );

  // 4c. parseReverseSharedAdvanceMovementEnvelope: positive (movement-only & coupled entry pair) + fail-closed one-sided entry pair
  const reversalMovementId = "60606060-6060-4060-8060-606060606060";
  const reversedFundMovement = {
    ...baseMovement,
    reversed_by_movement_id: reversalMovementId,
    reversed_by_document_no: "VFIN-2026-000012",
    can_reverse: false,
  };
  const reversalFundMovement = {
    ...baseMovement,
    movement_id: reversalMovementId,
    vendor_advance_sequence: 3,
    cursor_sequence: 3,
    document_no: "VFIN-2026-000012",
    document_kind: "ADVANCE_VOUCHER",
    document_title_vi: "Phiếu điều chỉnh đảo giao dịch ứng dùng chung",
    movement_type: "REVERSAL",
    amount_minor: "50000000",
    balance_before_minor: "50000000",
    balance_delta_minor: "-50000000",
    balance_after_minor: "0",
    reverses_movement_id: baseMovement.movement_id,
    reverses_document_no: baseMovement.document_no,
    can_reverse: false,
  };

  const parsedReverseFund = parseReverseSharedAdvanceMovementEnvelope({
    ok: true,
    data: {
      reversal_movement: reversalFundMovement,
      reversed_movement: reversedFundMovement,
      shared_advance_balance_minor: "0",
      replayed: false,
    },
  });
  assert.ok(parsedReverseFund);
  assert.equal(parsedReverseFund.reversal_movement.movement_id, reversalMovementId);
  assert.equal("reversal_entry" in parsedReverseFund, false);

  const reversedOffsetMov = {
    ...offsetMovement,
    reversed_by_movement_id: reversalMovementId,
    reversed_by_document_no: "VFIN-2026-000012",
    can_reverse: false,
  };
  const reversalOffsetMov = {
    ...offsetMovement,
    movement_id: reversalMovementId,
    vendor_advance_sequence: 3,
    cursor_sequence: 3,
    document_no: "VFIN-2026-000012",
    document_kind: "ADVANCE_OFFSET_VOUCHER",
    document_title_vi: "Phiếu điều chỉnh đảo giao dịch ứng dùng chung",
    movement_type: "REVERSAL",
    amount_minor: "10000000",
    balance_before_minor: "40000000",
    balance_delta_minor: "10000000",
    balance_after_minor: "50000000",
    project_entry_id: REVERSAL_ENTRY_ID,
    reverses_movement_id: offsetMovement.movement_id,
    reverses_document_no: offsetMovement.document_no,
    can_reverse: false,
  };
  const reversedOffsetEntry = {
    ...offsetEntry,
    reversed_by_entry_id: REVERSAL_ENTRY_ID,
    reversed_by_document_no: "VFIN-2026-000013",
    can_reverse: false,
  };
  const reversalOffsetEntry = makeEntryProjection({
    entry_id: REVERSAL_ENTRY_ID,
    vendor_id: "VND-001",
    vendor_sequence: 4,
    cursor_sequence: 4,
    document_no: "VFIN-2026-000013",
    document_kind: "ADVANCE_OFFSET_VOUCHER",
    document_title_vi: "Phiếu điều chỉnh đảo bút toán Vendor",
    entry_type: "REVERSAL",
    amount_minor: "10000000",
    balance_before_minor: "15000000",
    balance_delta_minor: "10000000",
    balance_after_minor: "25000000",
    reverses_entry_id: offsetEntryId,
    reverses_document_no: offsetEntry.document_no,
    can_reverse: false,
    can_attach_evidence: false,
  });

  const parsedReverseOffset = parseReverseSharedAdvanceMovementEnvelope({
    ok: true,
    data: {
      reversal_movement: reversalOffsetMov,
      reversed_movement: reversedOffsetMov,
      shared_advance_balance_minor: "50000000",
      reversal_entry: reversalOffsetEntry,
      reversed_entry: reversedOffsetEntry,
      replayed: false,
    },
  });
  assert.ok(parsedReverseOffset);
  assert.equal(parsedReverseOffset.reversal_entry?.entry_id, REVERSAL_ENTRY_ID);
  assert.equal(parsedReverseOffset.reversed_entry?.entry_id, offsetEntryId);

  // Fail-closed: optional entry pair MUST NOT miss one side
  assert.equal(
    parseReverseSharedAdvanceMovementEnvelope({
      ok: true,
      data: {
        reversal_movement: reversalOffsetMov,
        reversed_movement: reversedOffsetMov,
        shared_advance_balance_minor: "50000000",
        reversal_entry: reversalOffsetEntry,
        replayed: false,
      },
    }),
    null,
  );
  assert.equal(
    parseReverseSharedAdvanceMovementEnvelope({
      ok: true,
      data: {
        reversal_movement: reversalOffsetMov,
        reversed_movement: reversedOffsetMov,
        shared_advance_balance_minor: "50000000",
        reversed_entry: reversedOffsetEntry,
        replayed: false,
      },
    }),
    null,
  );
  assert.equal(
    parseReverseSharedAdvanceMovementEnvelope({
      ok: true,
      data: {
        reversal_movement: reversalOffsetMov,
        reversed_movement: reversedOffsetMov,
        shared_advance_balance_minor: "50000000",
        reversal_entry: reversalOffsetEntry,
        reversed_entry: null,
        replayed: false,
      },
    }),
    null,
  );
  assert.equal(
    parseReverseSharedAdvanceMovementEnvelope({
      ok: true,
      data: {
        reversal_movement: { ...reversalOffsetMov, reverses_movement_id: ENTRY_ID },
        reversed_movement: reversedOffsetMov,
        shared_advance_balance_minor: "50000000",
        replayed: false,
      },
    }),
    null,
  );

  // 4d. Stale "Tải thêm" request-generation guard & deduplicating merge regression tests
  assert.equal(
    shouldCommitSharedAdvanceLoadMore({
      requestGeneration: 1,
      currentGeneration: 2,
      aborted: false,
      canViewSharedAdvance: true,
      requestVendorId: "VND-001",
      currentVendorId: "VND-001",
      responseVendorId: "VND-001",
    }),
    false,
  );
  assert.equal(
    shouldCommitSharedAdvanceLoadMore({
      requestGeneration: 2,
      currentGeneration: 2,
      aborted: true,
      canViewSharedAdvance: true,
      requestVendorId: "VND-001",
      currentVendorId: "VND-001",
      responseVendorId: "VND-001",
    }),
    false,
  );
  assert.equal(
    shouldCommitSharedAdvanceLoadMore({
      requestGeneration: 2,
      currentGeneration: 2,
      aborted: false,
      canViewSharedAdvance: false,
      requestVendorId: "VND-001",
      currentVendorId: "VND-001",
      responseVendorId: "VND-001",
    }),
    false,
  );
  assert.equal(
    shouldCommitSharedAdvanceLoadMore({
      requestGeneration: 2,
      currentGeneration: 2,
      aborted: false,
      canViewSharedAdvance: true,
      requestVendorId: "VND-001",
      currentVendorId: "VND-002",
      responseVendorId: "VND-001",
    }),
    false,
  );
  assert.equal(
    shouldCommitSharedAdvanceLoadMore({
      requestGeneration: 2,
      currentGeneration: 2,
      aborted: false,
      canViewSharedAdvance: true,
      requestVendorId: "VND-001",
      currentVendorId: "VND-001",
      responseVendorId: "VND-001",
    }),
    true,
  );
  const mergedMovements = mergeUniqueSharedAdvanceMovements(
    [baseMovement],
    [baseMovement, offsetMovement],
  );
  assert.equal(mergedMovements.length, 2);
  assert.equal(mergedMovements[0].movement_id, baseMovement.movement_id);
  assert.equal(mergedMovements[1].movement_id, offsetMovement.movement_id);

  // 5. XLSX zip signature & filename helpers
  const validZip = new Uint8Array([0x50, 0x4b, 0x03, 0x04, ...new Array(30).fill(0)]);
  assert.equal(hasVendorFinanceXlsxZipSignature(validZip), true);
  assert.equal(hasVendorFinanceXlsxZipSignature(new Uint8Array([0x7b, 0x22])), false);
  const validBlob = new Blob([validZip], { type: VENDOR_FINANCE_EXPORT_XLSX_MIME });
  assert.equal(await isUsableVendorFinanceExportBlob(validBlob, VENDOR_FINANCE_EXPORT_XLSX_MIME), true);
  const fakeJsonBlob = new Blob(['{"ok":false,"code":"VENDOR_FINANCE_UNAVAILABLE"}'], {
    type: "application/json",
  });
  assert.equal(await isUsableVendorFinanceExportBlob(fakeJsonBlob, "application/json"), false);

  assert.equal(
    resolveVendorFinanceExportFilename(
      'attachment; filename="danh-sach-vendor-cong-no-2026-10-25.xlsx"',
      "2026-10-24",
    ),
    "danh-sach-vendor-cong-no-2026-10-25.xlsx",
  );
  assert.equal(
    resolveVendorFinanceExportFilename(null, "2026-10-25"),
    "danh-sach-vendor-cong-no-2026-10-25.xlsx",
  );
  assert.equal(
    resolveVendorFinanceMonthlyReportExportFilename(
      'attachment; filename="bao-cao-cong-no-vendor-2026-11.xlsx"',
      "2026-10",
    ),
    "bao-cao-cong-no-vendor-2026-11.xlsx",
  );
  assert.equal(
    resolveVendorFinanceMonthlyReportExportFilename(
      'attachment; filename="../secret.xlsx"',
      "2026-11",
    ),
    "bao-cao-cong-no-vendor-2026-11.xlsx",
  );
  assert.equal(
    resolveVendorFinanceMonthlyReportExportFilename(null, "2026-11"),
    "bao-cao-cong-no-vendor-2026-11.xlsx",
  );

  // 6. VFIN-05 Combined Payment + Shared Advance Offset request builder & envelope parser
  assert.equal(
    buildRecordVendorPaymentWithOffsetUrl("VND-001"),
    "/api/vendor-finance/vendors/VND-001/shared-advances/settle-with-offset",
  );

  // PAYMENT_RECORDED client-side payable ceiling check vs ADJUSTMENT_DECREASE
  assert.equal(
    buildRecordEntryRequest({
      project_id: "PRJ-01",
      period_id: PERIOD_ID,
      contract_type: "SEASONAL",
      entry_type: "PAYMENT_RECORDED",
      amount_input: "11000000",
      effective_date: "2026-10-25",
      reason: "Vượt công nợ",
      idempotency_key: IDEMPOTENCY_KEY,
      current_subledger_payable_minor: "10000000",
    }).ok,
    false,
  );
  assert.equal(
    buildRecordEntryRequest({
      project_id: "PRJ-01",
      period_id: PERIOD_ID,
      contract_type: "SEASONAL",
      entry_type: "ADJUSTMENT_DECREASE",
      amount_input: "11000000",
      effective_date: "2026-10-25",
      reason: "Điều chỉnh giảm được phép vượt",
      idempotency_key: IDEMPOTENCY_KEY,
      current_subledger_payable_minor: "10000000",
    }).ok,
    true,
  );

  const builtSettle = buildRecordPaymentWithOffsetRequest({
    project_id: "PRJ-01",
    period_id: PERIOD_ID,
    contract_type: "SEASONAL",
    payment_amount_input: "6.000.000",
    offset_amount_input: "4.000.000",
    effective_date: "2026-10-25",
    reason: "  Thanh toán COASIA 6tr + khấu trừ ứng 4tr  ",
    idempotency_key: IDEMPOTENCY_KEY,
    available_shared_advance_minor: "4000000",
    current_subledger_payable_minor: "10000000",
  });
  assert.equal(builtSettle.ok, true);
  assert.deepEqual(
    parseRecordPaymentWithOffsetBody(builtSettle.request.body, builtSettle.request.headers["Idempotency-Key"]),
    {
      ok: true,
      value: {
        partner_kind: "VENDOR",
        project_id: "PRJ-01",
        period_id: PERIOD_ID,
        contract_type: "SEASONAL",
        payment_amount_minor: "6000000",
        offset_amount_minor: "4000000",
        effective_date: "2026-10-25",
        reference_document_no: null,
        reason: "Thanh toán COASIA 6tr + khấu trừ ứng 4tr",
        idempotency_key: IDEMPOTENCY_KEY,
      },
    },
  );

  // Exceeding payable (6M + 5M > 10M) or exceeding shared advance (5M > 4M)
  assert.equal(
    buildRecordPaymentWithOffsetRequest({
      project_id: "PRJ-01",
      period_id: PERIOD_ID,
      contract_type: "SEASONAL",
      payment_amount_input: "6000000",
      offset_amount_input: "5000000",
      effective_date: "2026-10-25",
      reason: "Vượt dư ứng",
      idempotency_key: IDEMPOTENCY_KEY,
      available_shared_advance_minor: "4000000",
      current_subledger_payable_minor: "15000000",
    }).ok,
    false,
  );
  assert.equal(
    buildRecordPaymentWithOffsetRequest({
      project_id: "PRJ-01",
      period_id: PERIOD_ID,
      contract_type: "SEASONAL",
      payment_amount_input: "7000000",
      offset_amount_input: "4000000",
      effective_date: "2026-10-25",
      reason: "Tổng vượt công nợ phải trả",
      idempotency_key: IDEMPOTENCY_KEY,
      available_shared_advance_minor: "4000000",
      current_subledger_payable_minor: "10000000",
    }).ok,
    false,
  );

  const settlePaymentEntry = {
    ...offsetEntry,
    entry_id: ENTRY_ID,
    vendor_sequence: 2,
    cursor_sequence: 2,
    document_no: "VFIN-2026-000002",
    document_kind: "PAYMENT_VOUCHER",
    document_title_vi: "Phiếu thanh toán cho Vendor",
    entry_type: "PAYMENT_RECORDED",
    amount_minor: "6000000",
    balance_before_minor: "10000000",
    balance_delta_minor: "-6000000",
    balance_after_minor: "4000000",
    can_attach_evidence: true,
  };
  const settleOffsetEntry = {
    ...offsetEntry,
    entry_id: offsetEntryId,
    vendor_sequence: 3,
    cursor_sequence: 3,
    document_no: "VFIN-2026-000003",
    document_kind: "ADVANCE_OFFSET_VOUCHER",
    document_title_vi: "Phiếu khấu trừ ứng Vendor vào công nợ dự án",
    entry_type: "ADVANCE_OFFSET_RECORDED",
    amount_minor: "4000000",
    balance_before_minor: "4000000",
    balance_delta_minor: "-4000000",
    balance_after_minor: "0",
    can_attach_evidence: false,
  };
  const settleMovement = {
    ...offsetMovement,
    amount_minor: "4000000",
    balance_before_minor: "4000000",
    balance_delta_minor: "-4000000",
    balance_after_minor: "0",
    project_entry_id: offsetEntryId,
  };

  const parsedSettleEnv = parseRecordPaymentWithOffsetEnvelope({
    ok: true,
    data: {
      payment_entry: settlePaymentEntry,
      offset_entry: settleOffsetEntry,
      movement: settleMovement,
      shared_advance_balance_minor: "0",
      replayed: false,
    },
  });
  assert.ok(parsedSettleEnv);
  assert.equal(parsedSettleEnv.payment_entry.amount_minor, "6000000");
  assert.equal(parsedSettleEnv.offset_entry.amount_minor, "4000000");
  assert.equal(parsedSettleEnv.offset_entry.balance_after_minor, "0");
  assert.equal(parsedSettleEnv.shared_advance_balance_minor, "0");

  // Fail-closed: broken balance chain between payment_entry and offset_entry returns null
  assert.equal(
    parseRecordPaymentWithOffsetEnvelope({
      ok: true,
      data: {
        payment_entry: settlePaymentEntry,
        offset_entry: { ...settleOffsetEntry, balance_before_minor: "5000000" },
        movement: settleMovement,
        shared_advance_balance_minor: "0",
        replayed: false,
      },
    }),
    null,
  );

  // 7. Lost-response / ambiguous outcome retry lock (prevents duplicate payment after network drop)
  assert.equal(isAmbiguousMutationOutcome({ kind: "network_error" }), true);
  assert.equal(isAmbiguousMutationOutcome({ kind: "invalid_ok_envelope" }), true);
  const classified503 = classifyVendorFinanceError(
    { ok: false, code: "VENDOR_FINANCE_UNAVAILABLE", message: "Lost connection" },
    503,
  );
  assert.equal(
    isAmbiguousMutationOutcome({
      kind: "http_error",
      http_status: 503,
      classified: classified503,
    }),
    true,
  );
  const classified409Insufficient = classifyVendorFinanceError(
    {
      ok: false,
      code: "VENDOR_FINANCE_INSUFFICIENT_SUBLEDGER_PAYABLE",
      message: "Vượt công nợ",
    },
    409,
  );
  assert.equal(
    isAmbiguousMutationOutcome({
      kind: "http_error",
      http_status: 409,
      classified: classified409Insufficient,
    }),
    false,
  );

  const initialDraft = {
    project_id: "PRJ-01",
    contract_type: "SEASONAL",
    entry_type: "PAYMENT_RECORDED",
    amount_input: "6000000",
    offset_amount_input: "4000000",
    effective_date: "2026-10-25",
    reason: "Đợt thanh toán 1",
    idempotency_key: IDEMPOTENCY_KEY,
    ambiguous_retry_locked: true,
  };
  let rotateCalls = 0;
  const AttemptedEditAfterLostResponse = applyRecordEntryDialogDraftEdit(
    initialDraft,
    {
      reason: "Đợt thanh toán 1 (sửa diễn giải)",
      amount_input: "5000000",
    },
    () => {
      rotateCalls += 1;
      return "88888888-8888-4888-8888-999999999999";
    },
  );
  assert.equal(rotateCalls, 0, "must not rotate idempotency key while ambiguous retry lock is active");
  assert.equal(AttemptedEditAfterLostResponse, initialDraft);
  assert.equal(AttemptedEditAfterLostResponse.idempotency_key, IDEMPOTENCY_KEY);
  assert.equal(AttemptedEditAfterLostResponse.reason, "Đợt thanh toán 1");
  assert.equal(AttemptedEditAfterLostResponse.amount_input, "6000000");

  // Once unlocked (e.g. normal draft or after definitive 4xx), editing updates field and rotates key
  const unlockedDraft = { ...initialDraft, ambiguous_retry_locked: false };
  const editedDraft = applyRecordEntryDialogDraftEdit(
    unlockedDraft,
    { reason: "Đợt thanh toán điều chỉnh" },
    () => {
      rotateCalls += 1;
      return "abababab-abab-4bab-8bab-abababababab";
    },
  );
  assert.equal(rotateCalls, 1);
  assert.equal(editedDraft.reason, "Đợt thanh toán điều chỉnh");
  assert.equal(editedDraft.idempotency_key, "abababab-abab-4bab-8bab-abababababab");

  // 8. Active accountant sub-ledger resolution after project handover (never falls back to old accountant's book)
  const newAccountantRef = "79797979-7979-4979-8979-797979797979";
  const historicalOldAccountantSubLedger = {
    ledger_scope: "PROJECT_ACCOUNTANT",
    project_id: PROJECT_ID,
    project_display_name: "Dự án Tuyển dụng Miền Bắc",
    project_active: true,
    accountant_ref: ACCOUNTANT_A_REF,
    responsible_accountant_display_name: "Nguyễn Thị Kế Toán Cũ",
    contract_type: "SEASONAL",
    is_active_assignment: false,
    current_balance_minor: "10000000",
    balance_direction: "PAYABLE",
    payable_amount_minor: "10000000",
    advance_amount_minor: "0",
    entry_count: 3,
    last_effective_date: "2026-10-20",
    last_reconciliation: null,
    eligible_for_opening: false,
    can_record_entry: false,
    can_reconcile: false,
    can_classify_contract_type: false,
    can_apply_vendor_advance: false,
  };

  const handoverProjectOption = {
    project_id: PROJECT_ID,
    display_name: "Dự án Tuyển dụng Miền Bắc",
    active: true,
    active_accountant_ref: newAccountantRef,
    active_accountant_display_name: "Trần Văn Kế Toán Mới",
    is_assigned_to_actor: true,
    can_record_entry: true,
    can_reconcile: true,
  };

  const resolvedAfterHandover = resolveActiveProjectSubLedgerForRecord({
    sub_ledgers: [historicalOldAccountantSubLedger],
    project_id: PROJECT_ID,
    contract_type: "SEASONAL",
    active_accountant_ref: handoverProjectOption.active_accountant_ref,
  });
  assert.equal(
    resolvedAfterHandover.sub_ledger,
    null,
    "must not pick historical accountant sub-ledger when new accountant has no book yet",
  );
  assert.equal(resolvedAfterHandover.current_payable_minor, "0");

  // Preflight must reject payment/offset against the new accountant's empty book (0 payable), even though old accountant had 10M
  assert.equal(
    buildRecordEntryRequest({
      project_id: PROJECT_ID,
      period_id: PERIOD_ID,
      contract_type: "SEASONAL",
      entry_type: "PAYMENT_RECORDED",
      amount_input: "5000000",
      effective_date: "2026-10-25",
      reason: "Thanh toán nhầm theo số dư sổ cũ",
      idempotency_key: IDEMPOTENCY_KEY,
      current_subledger_payable_minor: resolvedAfterHandover.current_payable_minor,
    }).ok,
    false,
  );
  assert.equal(
    buildRecordPaymentWithOffsetRequest({
      project_id: PROJECT_ID,
      period_id: PERIOD_ID,
      contract_type: "SEASONAL",
      payment_amount_input: "3000000",
      offset_amount_input: "2000000",
      effective_date: "2026-10-25",
      reason: "Thanh toán + khấu trừ nhầm theo sổ cũ",
      idempotency_key: IDEMPOTENCY_KEY,
      available_shared_advance_minor: "4000000",
      current_subledger_payable_minor: resolvedAfterHandover.current_payable_minor,
    }).ok,
    false,
  );
  // Recording new debt on the new accountant's empty book remains allowed
  assert.equal(
    buildRecordEntryRequest({
      project_id: PROJECT_ID,
      period_id: PERIOD_ID,
      contract_type: "SEASONAL",
      entry_type: "DEBT_RECORDED",
      amount_input: "8000000",
      effective_date: "2026-10-25",
      reason: "Ghi nhận công nợ mới cho kế toán mới",
      idempotency_key: IDEMPOTENCY_KEY,
      current_subledger_payable_minor: resolvedAfterHandover.current_payable_minor,
    }).ok,
    true,
  );

  // When the new active accountant's book exists alongside the historical book, it resolves the active book
  const activeNewAccountantSubLedger = {
    ...historicalOldAccountantSubLedger,
    accountant_ref: newAccountantRef,
    responsible_accountant_display_name: "Trần Văn Kế Toán Mới",
    is_active_assignment: true,
    current_balance_minor: "6000000",
    payable_amount_minor: "6000000",
    can_record_entry: true,
    can_apply_vendor_advance: true,
  };
  const resolvedWithActiveBook = resolveActiveProjectSubLedgerForRecord({
    sub_ledgers: [historicalOldAccountantSubLedger, activeNewAccountantSubLedger],
    project_id: PROJECT_ID,
    contract_type: "SEASONAL",
    active_accountant_ref: handoverProjectOption.active_accountant_ref,
  });
  assert.equal(resolvedWithActiveBook.sub_ledger, activeNewAccountantSubLedger);
  assert.equal(resolvedWithActiveBook.current_payable_minor, "6000000");

  // 9. Regression: Server commits payment batch, response is lost, then user attempts to close dialog
  //    (Hủy / × / Escape / backdrop click must NOT lose payload or Idempotency-Key)
  const draftDefaults = {
    project_id: PROJECT_ID,
    contract_type: "SEASONAL",
    entry_type: "PAYMENT_RECORDED",
    effective_date: "2026-10-25",
  };
  const preSubmitDraft = {
    project_id: PROJECT_ID,
    contract_type: "SEASONAL",
    entry_type: "PAYMENT_RECORDED",
    amount_input: "6000000",
    offset_amount_input: "4000000",
    effective_date: "2026-10-25",
    reason: "Thanh toán COASIA 6tr + khấu trừ ứng 4tr",
    idempotency_key: IDEMPOTENCY_KEY,
    ambiguous_retry_locked: false,
  };

  // Step 1: Server commits the batch (payable drops 10M -> 0, shared advance drops 4M -> 0),
  //         but browser loses the HTTP response (`network_error`).
  let keyRotationsDuringLock = 0;
  const lockedDraftAfterLostCommitResponse = applyRecordEntryMutationOutcome(
    preSubmitDraft,
    { kind: "network_error" },
    () => {
      keyRotationsDuringLock += 1;
      return "90909090-9090-4090-8090-909090909090";
    },
  );
  assert.equal(lockedDraftAfterLostCommitResponse.ambiguous_retry_locked, true);
  assert.equal(lockedDraftAfterLostCommitResponse.idempotency_key, IDEMPOTENCY_KEY);
  assert.equal(lockedDraftAfterLostCommitResponse.amount_input, "6000000");
  assert.equal(lockedDraftAfterLostCommitResponse.offset_amount_input, "4000000");
  assert.equal(lockedDraftAfterLostCommitResponse.reason, "Thanh toán COASIA 6tr + khấu trừ ứng 4tr");
  assert.equal(keyRotationsDuringLock, 0);

  // Step 2: User attempts to dismiss dialog via Hủy / × / Escape / backdrop click
  assert.equal(
    canDismissRecordEntryDialog({
      submitting: false,
      retrying_evidence: false,
      reloading_ledger: false,
      ambiguous_retry_locked: lockedDraftAfterLostCommitResponse.ambiguous_retry_locked,
    }),
    false,
  );
  const closeAttemptResult = attemptCloseRecordEntryDialog(
    lockedDraftAfterLostCommitResponse,
    draftDefaults,
    { submitting: false, retrying_evidence: false, reloading_ledger: false },
    () => {
      keyRotationsDuringLock += 1;
      return "91919191-9191-4191-8191-919191919191";
    },
  );
  assert.equal(
    closeAttemptResult.allow_close,
    false,
    "closing dialog via Hủy/×/Escape/backdrop must be blocked when ambiguous_retry_locked is true",
  );
  assert.equal(
    closeAttemptResult.next_state,
    lockedDraftAfterLostCommitResponse,
    "attempting to close must preserve the exact draft state reference",
  );
  assert.equal(closeAttemptResult.next_state.idempotency_key, IDEMPOTENCY_KEY);
  assert.equal(closeAttemptResult.next_state.amount_input, "6000000");
  assert.equal(closeAttemptResult.next_state.offset_amount_input, "4000000");
  assert.equal(closeAttemptResult.next_state.reason, "Thanh toán COASIA 6tr + khấu trừ ứng 4tr");
  assert.equal(keyRotationsDuringLock, 0);

  // Step 3: Attempting to unlock without a completed ledger reconciliation snapshot is rejected
  const prematureUnlockAttempt = unlockRecordEntryDialogAfterLedgerReconciliation(
    lockedDraftAfterLostCommitResponse,
    null,
    draftDefaults,
    () => {
      keyRotationsDuringLock += 1;
      return "92929292-9292-4292-8292-929292929292";
    },
  );
  assert.equal(prematureUnlockAttempt.unlocked, false);
  assert.equal(prematureUnlockAttempt.next_state, lockedDraftAfterLostCommitResponse);
  assert.equal(keyRotationsDuringLock, 0);

  // Step 4: If retry encounters another ambiguous error (503), lock and key remain intact
  const stillLockedAfter503 = applyRecordEntryMutationOutcome(
    lockedDraftAfterLostCommitResponse,
    {
      kind: "http_error",
      http_status: 503,
      classified: classified503,
    },
    () => {
      keyRotationsDuringLock += 1;
      return "93939393-9393-4393-8393-939393939393";
    },
  );
  assert.equal(stillLockedAfter503.ambiguous_retry_locked, true);
  assert.equal(stillLockedAfter503.idempotency_key, IDEMPOTENCY_KEY);
  assert.equal(keyRotationsDuringLock, 0);

  // Step 5: Retry with the preserved payload and idempotency_key succeeds even though server
  //         payable is now 0 (because retry skips client-side preflight balance ceiling and
  //         replays the committed idempotent response on the server).
  const retryRequestBuilt = buildRecordPaymentWithOffsetRequest({
    project_id: stillLockedAfter503.project_id,
    period_id: PERIOD_ID,
    contract_type: stillLockedAfter503.contract_type,
    payment_amount_input: stillLockedAfter503.amount_input,
    offset_amount_input: stillLockedAfter503.offset_amount_input,
    effective_date: stillLockedAfter503.effective_date,
    reason: stillLockedAfter503.reason,
    idempotency_key: stillLockedAfter503.idempotency_key,
    available_shared_advance_minor: stillLockedAfter503.ambiguous_retry_locked ? null : "0",
    current_subledger_payable_minor: stillLockedAfter503.ambiguous_retry_locked ? null : "0",
  });
  assert.equal(retryRequestBuilt.ok, true);
  assert.equal(retryRequestBuilt.request.headers["Idempotency-Key"], IDEMPOTENCY_KEY);
  assert.equal(retryRequestBuilt.request.body.idempotency_key, IDEMPOTENCY_KEY);

  const unlockedAfterReplayOk = applyRecordEntryMutationOutcome(
    stillLockedAfter503,
    { kind: "ok" },
  );
  assert.equal(unlockedAfterReplayOk.ambiguous_retry_locked, false);
  assert.equal(unlockedAfterReplayOk.idempotency_key, IDEMPOTENCY_KEY);

  // Step 6: "Tải lại sổ để đối chiếu" awaits both detail and entries endpoints, fails closed on
  //         reload error, and exposes the committed ledger state before allowing a new request.
  const failedReload = await reloadLedgerForAmbiguousRetryVerification({
    vendor_id: "VND-001",
    project_id: PROJECT_ID,
    contract_type: "SEASONAL",
    active_accountant_ref: ACCOUNTANT_A_REF,
    fetch_impl: async () => new Response("Unavailable", { status: 503 }),
  });
  assert.equal(failedReload.ok, false);

  const postCommitSubLedger = {
    ledger_scope: "PROJECT_ACCOUNTANT",
    project_id: PROJECT_ID,
    project_display_name: "Dự án Tuyển dụng Miền Bắc",
    project_active: true,
    accountant_ref: ACCOUNTANT_A_REF,
    responsible_accountant_display_name: "Nguyễn Thị Kế Toán A",
    contract_type: "SEASONAL",
    is_active_assignment: true,
    current_balance_minor: "0",
    balance_direction: "BALANCED",
    latest_sequence: 5,
    entry_count: 5,
    has_opening_entry: true,
    eligible_for_opening: false,
    can_record_entry: true,
    can_reconcile: true,
    can_classify_contract_type: false,
    can_apply_vendor_advance: true,
    classification: null,
  };
  const postCommitDetailEnvelope = {
    ok: true,
    data: {
      authorization_date: "2026-10-25",
      allowed_actions: {
        visibility_scope: "PROJECT_SCOPED",
        can_view: true,
        can_record: true,
        can_reconcile: true,
        can_manage_project_assignments: false,
        can_view_shared_advance: true,
        can_fund_vendor_advance: false,
        can_record_vendor_refund: false,
        can_apply_vendor_advance: true,
        allowed_entry_types: ["DEBT_RECORDED", "PAYMENT_RECORDED"],
      },
      selected_sub_ledger: postCommitSubLedger,
      sub_ledgers: [postCommitSubLedger],
      vendor: {
        vendor_id: "VND-001",
        display_name: "COASIA",
        active: true,
        current_balance_minor: "0",
        balance_direction: "BALANCED",
        shared_advance_balance_minor: "0",
        latest_sequence: 5,
        entry_count: 5,
        has_opening_entry: true,
        eligible_for_opening: false,
        totals: {
          opening_payable_minor: "15000000",
          opening_advance_minor: "0",
          debt_recorded_minor: "0",
          payroll_recorded_minor: "0",
          payment_recorded_minor: "11000000",
          advance_recorded_minor: "4000000",
          adjustment_increase_minor: "0",
          adjustment_decrease_minor: "0",
          reversed_entry_count: 0,
        },
        latest_reconciliation: null,
        recent_reconciliations: [],
      },
    },
  };
  const postCommitEntriesEnvelope = {
    ok: true,
    data: {
      authorization_date: "2026-10-25",
      vendor_id: "VND-001",
      page_size: 25,
      next_cursor: null,
      has_more: false,
      entries: [settleOffsetEntry, settlePaymentEntry],
    },
  };

  const succeededReload = await reloadLedgerForAmbiguousRetryVerification({
    vendor_id: "VND-001",
    project_id: PROJECT_ID,
    contract_type: "SEASONAL",
    active_accountant_ref: ACCOUNTANT_A_REF,
    fetch_impl: async (url) => {
      const urlStr = String(url);
      if (urlStr.includes("/entries")) {
        return new Response(JSON.stringify(postCommitEntriesEnvelope), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify(postCommitDetailEnvelope), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    },
  });
  assert.equal(succeededReload.ok, true);
  assert.equal(succeededReload.snapshot.has_active_book, true);
  assert.equal(succeededReload.snapshot.current_payable_minor, "0");
  assert.equal(succeededReload.snapshot.shared_advance_balance_minor, "0");
  assert.equal(succeededReload.snapshot.latest_entries.length, 2);
  assert.equal(succeededReload.snapshot.latest_entries[0].document_no, settleOffsetEntry.document_no);
  assert.equal(succeededReload.snapshot.latest_entries[1].document_no, settlePaymentEntry.document_no);

  const unlockedAfterReconcile = unlockRecordEntryDialogAfterLedgerReconciliation(
    lockedDraftAfterLostCommitResponse,
    succeededReload.snapshot,
    draftDefaults,
    () => "94949494-9494-4494-8494-949494949494",
  );
  assert.equal(unlockedAfterReconcile.unlocked, true);
  assert.equal(unlockedAfterReconcile.next_state.ambiguous_retry_locked, false);
  assert.equal(
    unlockedAfterReconcile.next_state.idempotency_key,
    "94949494-9494-4494-8494-949494949494",
  );
  assert.equal(unlockedAfterReconcile.next_state.amount_input, "");
  assert.equal(unlockedAfterReconcile.next_state.offset_amount_input, "");
});

test("summarizeMonthlyReportOpeningTotals aggregates non-netted effective openings, REQ Nov case, flips from negative carry-in, BigInt > PostgreSQL int8 bounds, and empty/zero cases", () => {
  // 1. REQ Nov UAT benchmark (Mở nợ 5.339.360.371 ₫ + Tồn trước tháng 1.240.355.660 ₫ = Đầu kỳ & mở sổ 6.579.716.031 ₫)
  const reqOpeningTotals = summarizeMonthlyReportOpeningTotals([
    {
      balance_before_month_minor: "1240355660",
      opening_payable_in_month_minor: "4000000000",
      opening_advance_in_month_minor: "0",
    },
    {
      balance_before_month_minor: "0",
      opening_payable_in_month_minor: "1339360371",
      opening_advance_in_month_minor: "0",
    },
  ]);
  assert.deepEqual(reqOpeningTotals, {
    opening_payable_minor: "6579716031",
    opening_advance_minor: "0",
    opening_payable_in_month_minor: "5339360371",
    opening_advance_in_month_minor: "0",
    has_in_month_opening: true,
  });
  assert.equal(formatAggregatedVndMinor(reqOpeningTotals.opening_payable_minor), "6.579.716.031 ₫");
  assert.equal(
    formatAggregatedVndMinor(reqOpeningTotals.opening_payable_in_month_minor),
    "5.339.360.371 ₫",
  );

  // 2. Mixed payable + advance books (strictly non-netted) plus negative carry-in flipped positive by larger in-month opening payable
  assert.deepEqual(
    summarizeMonthlyReportOpeningTotals([
      {
        // -300_000 + 1_000_000 - 0 = +700_000 (payable)
        balance_before_month_minor: "-300000",
        opening_payable_in_month_minor: "1000000",
        opening_advance_in_month_minor: "0",
      },
      {
        // +500_000 + 0 - 0 = +500_000 (payable)
        balance_before_month_minor: "500000",
        opening_payable_in_month_minor: "0",
        opening_advance_in_month_minor: "0",
      },
      {
        // -200_000 + 0 - 400_000 = -600_000 (advance)
        balance_before_month_minor: "-200000",
        opening_payable_in_month_minor: "0",
        opening_advance_in_month_minor: "400000",
      },
    ]),
    {
      opening_payable_minor: "1200000",
      opening_advance_minor: "600000",
      opening_payable_in_month_minor: "1000000",
      opening_advance_in_month_minor: "400000",
      has_in_month_opening: true,
    },
  );

  // 3. Large integers above Number.MAX_SAFE_INTEGER and above PostgreSQL int8 max when summed across valid ledgers
  assert.deepEqual(
    summarizeMonthlyReportOpeningTotals([
      {
        balance_before_month_minor: "9007199254740993",
        opening_payable_in_month_minor: "1000000000000001",
        opening_advance_in_month_minor: "0",
      },
    ]),
    {
      opening_payable_minor: "10007199254740994",
      opening_advance_minor: "0",
      opening_payable_in_month_minor: "1000000000000001",
      opening_advance_in_month_minor: "0",
      has_in_month_opening: true,
    },
  );

  // Two valid sub-ledgers each with 4700000000000000000 -> total 9400000000000000000 (> int8 max)
  const aboveInt8Totals = summarizeMonthlyReportOpeningTotals([
    {
      balance_before_month_minor: "4700000000000000000",
      opening_payable_in_month_minor: "0",
      opening_advance_in_month_minor: "0",
    },
    {
      balance_before_month_minor: "4700000000000000000",
      opening_payable_in_month_minor: "0",
      opening_advance_in_month_minor: "0",
    },
  ]);
  assert.equal(aboveInt8Totals.opening_payable_minor, "9400000000000000000");
  assert.equal(
    formatAggregatedVndMinor(aboveInt8Totals.opening_payable_minor),
    "9.400.000.000.000.000.000 ₫",
  );
  // Single-entry int8 formatters and parsers MUST keep rejecting sums beyond PostgreSQL bigint
  assert.equal(formatVndMinor(aboveInt8Totals.opening_payable_minor), "—");
  assert.equal(parseCanonicalSignedMoneyBigInt(aboveInt8Totals.opening_payable_minor), null);

  // 20-digit sum, negative unbounded aggregate, and invalid inputs
  assert.equal(
    formatAggregatedVndMinor("14100000000000000000"),
    "14.100.000.000.000.000.000 ₫",
  );
  assert.equal(
    formatAggregatedVndMinor("-9400000000000000000"),
    "-9.400.000.000.000.000.000 ₫",
  );
  assert.equal(formatAggregatedVndMinor("0"), "0 ₫");
  assert.equal(formatAggregatedVndMinor("-0"), "—");
  assert.equal(formatAggregatedVndMinor("100.5"), "—");
  assert.equal(formatAggregatedVndMinor("0123"), "—");

  // 4. Zero in-month opening (carried balances only) -> has_in_month_opening: false
  assert.deepEqual(
    summarizeMonthlyReportOpeningTotals([
      {
        balance_before_month_minor: "1500000",
        opening_payable_in_month_minor: "0",
        opening_advance_in_month_minor: "0",
      },
      {
        balance_before_month_minor: "-250000",
        opening_payable_in_month_minor: "0",
        opening_advance_in_month_minor: "0",
      },
    ]),
    {
      opening_payable_minor: "1500000",
      opening_advance_minor: "250000",
      opening_payable_in_month_minor: "0",
      opening_advance_in_month_minor: "0",
      has_in_month_opening: false,
    },
  );

  // 5. Empty rows array
  assert.deepEqual(summarizeMonthlyReportOpeningTotals([]), {
    opening_payable_minor: "0",
    opening_advance_minor: "0",
    opening_payable_in_month_minor: "0",
    opening_advance_in_month_minor: "0",
    has_in_month_opening: false,
  });
});

test("Finance v2: CTV partner_kind, tax_type, global accounting periods, due_date/overdue, reference_document_no, and group_by builders/parsers", () => {
  assert.deepEqual(VFIN_UI_PARTNER_KINDS, ["VENDOR", "COLLABORATOR"]);
  assert.deepEqual(VFIN_UI_PARTNER_KIND_FILTERS, ["ALL", "VENDOR", "COLLABORATOR"]);
  assert.deepEqual(VFIN_UI_TAX_TYPES, ["VAT", "TNCN"]);
  assert.deepEqual(VFIN_UI_TAX_TYPE_FILTERS, ["all", "VAT", "TNCN", "UNCLASSIFIED"]);
  assert.deepEqual(VFIN_UI_GROUP_BY_OPTIONS, ["partner", "project"]);
  assert.deepEqual(VFIN_UI_DUE_STATUS_FILTERS, [
    "all",
    "OVERDUE",
    "DUE_TODAY",
    "UPCOMING",
    "PAID",
    "NO_DUE_DATE",
  ]);
  assert.deepEqual(VFIN_UI_DEBT_INCREASING_ENTRY_TYPES, [
    "DEBT_RECORDED",
    "PAYROLL_RECORDED",
    "ADJUSTMENT_INCREASE",
  ]);
  assert.equal(PARTNER_KIND_LABELS_VI.COLLABORATOR, "CTV");
  assert.equal(PARTNER_KIND_FILTER_LABELS_VI.ALL, "Tất cả đối tác");
  assert.equal(TAX_TYPE_FILTER_LABELS_VI.UNCLASSIFIED, "Chưa phân loại");
  assert.equal(GROUP_BY_LABELS_VI.project, "Theo dự án");
  assert.equal(DUE_STATUS_FILTER_LABELS_VI.OVERDUE, "Quá hạn");

  assert.equal(formatPartnerKindLabelVi("VENDOR"), "Vendor");
  assert.equal(formatPartnerKindLabelVi("COLLABORATOR"), "CTV");
  assert.equal(formatTaxTypeLabelVi("VAT"), "VAT");
  assert.equal(formatTaxTypeLabelVi("TNCN"), "TNCN");
  assert.equal(formatTaxTypeLabelVi(null), "Chưa phân loại");
  assert.equal(normalizeUiPartnerKindInput("COLLABORATOR"), "COLLABORATOR");
  assert.equal(normalizeUiPartnerKindInput("VENDOR"), "VENDOR");
  assert.equal(normalizeUiPartnerKindInput("unexpected"), "VENDOR");
  assert.equal(isDebtIncreasingEntryType("DEBT_RECORDED"), true);
  assert.equal(isDebtIncreasingEntryType("PAYROLL_RECORDED"), true);
  assert.equal(isDebtIncreasingEntryType("ADJUSTMENT_INCREASE"), true);
  assert.equal(isDebtIncreasingEntryType("PAYMENT_RECORDED"), false);

  assert.deepEqual(
    formatDueStatusPresentation({ due_status: "OVERDUE", overdue_days: 5, due_date: "2026-10-20" }),
    { label: "Quá hạn 5 ngày", tone: "danger" },
  );
  assert.deepEqual(formatDueStatusPresentation({ due_status: "DUE_TODAY" }), {
    label: "Đến hạn hôm nay",
    tone: "warning",
  });
  assert.deepEqual(formatDueStatusPresentation({ due_status: "UPCOMING" }), {
    label: "Chưa đến hạn",
    tone: "info",
  });
  assert.deepEqual(formatDueStatusPresentation({ due_status: "PAID" }), {
    label: "Đã trả hết",
    tone: "success",
  });
  assert.deepEqual(formatDueStatusPresentation({ due_status: "NO_DUE_DATE" }), {
    label: "Chưa đặt hạn",
    tone: "neutral",
  });

  // due_date & reference_document_no validation
  assert.deepEqual(
    validateUiOptionalDueDate({
      entry_type: "DEBT_RECORDED",
      effective_date: "2026-10-15",
      due_date: "2026-10-20",
    }),
    { ok: true, value: "2026-10-20" },
  );
  assert.equal(
    validateUiOptionalDueDate({
      entry_type: "DEBT_RECORDED",
      effective_date: "2026-10-15",
      due_date: "2026-10-14",
    }).ok,
    false,
  );
  assert.equal(
    validateUiOptionalDueDate({
      entry_type: "PAYMENT_RECORDED",
      effective_date: "2026-10-15",
      due_date: "2026-10-20",
    }).ok,
    false,
  );
  assert.deepEqual(validateUiOptionalReferenceDoc("  HD-2026-001  "), {
    ok: true,
    value: "HD-2026-001",
  });
  assert.equal(validateUiOptionalReferenceDoc("X".repeat(121)).ok, false);

  // URL builders carry v2 params cleanly
  const listUrl = buildVendorListUrl({
    partner_kind: "COLLABORATOR",
    tax_type: "TNCN",
    group_by: "project",
    overdue_only: true,
    balance_filter: "overdue",
  });
  assert.match(listUrl, /partner_kind=COLLABORATOR/);
  assert.match(listUrl, /tax_type=TNCN/);
  assert.match(listUrl, /group_by=project/);
  assert.match(listUrl, /overdue_only=true/);
  assert.match(listUrl, /balance_filter=overdue/);

  const detailUrl = buildVendorDetailUrl("CTV-001", { partner_kind: "COLLABORATOR" });
  assert.equal(detailUrl, "/api/vendor-finance/vendors/CTV-001?partner_kind=COLLABORATOR");

  const entriesUrl = buildVendorEntriesUrl("CTV-001", {
    partner_kind: "COLLABORATOR",
    period_id: IDEMPOTENCY_KEY,
    due_status: "OVERDUE",
  });
  assert.match(entriesUrl, /partner_kind=COLLABORATOR/);
  assert.match(entriesUrl, new RegExp(`period_id=${IDEMPOTENCY_KEY}`));
  assert.match(entriesUrl, /due_status=OVERDUE/);

  const singleUrl = buildSingleEntryUrl(ENTRY_ID, { partner_kind: "COLLABORATOR" });
  assert.equal(singleUrl, `/api/vendor-finance/entries/${ENTRY_ID}?partner_kind=COLLABORATOR`);

  const reportUrl = buildMonthlyReportUrl({
    from_date: "2026-10-01",
    to_date: "2026-10-31",
    partner_kind: "COLLABORATOR",
    tax_type: "TNCN",
    group_by: "project",
  });
  assert.match(reportUrl, /from_date=2026-10-01/);
  assert.match(reportUrl, /to_date=2026-10-31/);
  assert.match(reportUrl, /partner_kind=COLLABORATOR/);
  assert.match(reportUrl, /tax_type=TNCN/);
  assert.match(reportUrl, /group_by=project/);

  // Accounting periods URL/request/envelope helpers
  assert.equal(buildAccountingPeriodsUrl(), "/api/vendor-finance/periods");
  assert.equal(buildAccountingPeriodsUrl({ status: "CLOSED" }), "/api/vendor-finance/periods?status=CLOSED");
  assert.equal(buildCreateAccountingPeriodUrl(), "/api/vendor-finance/periods");
  assert.equal(
    buildCloseAccountingPeriodUrl(IDEMPOTENCY_KEY),
    `/api/vendor-finance/periods/${IDEMPOTENCY_KEY}/close`,
  );
  assert.equal(
    buildReopenAccountingPeriodUrl(IDEMPOTENCY_KEY),
    `/api/vendor-finance/periods/${IDEMPOTENCY_KEY}/reopen`,
  );
  assert.equal(
    buildUpdateAccountingPeriodUrl(IDEMPOTENCY_KEY),
    `/api/vendor-finance/periods/${IDEMPOTENCY_KEY}/update`,
  );
  assert.equal(
    buildDeleteAccountingPeriodUrl(IDEMPOTENCY_KEY),
    `/api/vendor-finance/periods/${IDEMPOTENCY_KEY}/delete`,
  );

  const createPeriodBuilt = buildCreateAccountingPeriodRequest({
    label: " Tháng 11/2026 ",
    start_date: "2026-11-01",
    end_date: "2026-11-30",
    idempotency_key: IDEMPOTENCY_KEY,
  });
  assert.equal(createPeriodBuilt.ok, true);
  if (createPeriodBuilt.ok) {
    assert.equal("period_code" in createPeriodBuilt.request.body, false);
  }
  assert.equal(
    buildCreateAccountingPeriodRequest({
      label: "Tháng 11/2026",
      start_date: "2026-12-01",
      end_date: "2026-11-30",
      idempotency_key: IDEMPOTENCY_KEY,
    }).ok,
    false,
  );

  const updatePeriodBuilt = buildUpdateAccountingPeriodRequest({
    expected_version: 2,
    label: " Kỳ nửa đầu 11/2026 ",
    start_date: "2026-11-01",
    end_date: "2026-11-15",
    reason: " Tách kỳ ",
    idempotency_key: IDEMPOTENCY_KEY,
  });
  assert.equal(updatePeriodBuilt.ok, true);
  assert.equal(
    buildUpdateAccountingPeriodRequest({
      expected_version: 2,
      label: "Kỳ lỗi",
      start_date: "2026-11-20",
      end_date: "2026-11-10",
      idempotency_key: IDEMPOTENCY_KEY,
    }).ok,
    false,
  );
  const deletePeriodBuilt = buildDeleteAccountingPeriodRequest({
    expected_version: 1,
    reason: " Xóa kỳ thừa ",
    idempotency_key: IDEMPOTENCY_KEY,
  });
  assert.equal(deletePeriodBuilt.ok, true);
  assert.deepEqual(
    parseAccountingPeriodDeleteEnvelope({
      ok: true,
      data: {
        deleted_period_id: IDEMPOTENCY_KEY,
        deleted_period_code: "2026-10",
        deleted_label: "Tháng 10/2026",
        replayed: false,
      },
    }),
    {
      deleted_period_id: IDEMPOTENCY_KEY,
      deleted_period_code: "2026-10",
      deleted_label: "Tháng 10/2026",
      replayed: false,
    },
  );
  const closePeriodBuilt = buildCloseAccountingPeriodRequest({
    expected_version: 1,
    reason: "  Khóa sổ tháng 10  ",
    idempotency_key: IDEMPOTENCY_KEY,
  });
  assert.equal(closePeriodBuilt.ok, true);
  const reopenPeriodBuilt = buildReopenAccountingPeriodRequest({
    expected_version: 2,
    reason: "   ",
    idempotency_key: IDEMPOTENCY_KEY,
  });
  assert.equal(reopenPeriodBuilt.ok, false, "reopen period requires a reason");

  const samplePeriod = {
    period_id: IDEMPOTENCY_KEY,
    period_code: "2026-10",
    label: "Tháng 10/2026",
    start_date: "2026-10-01",
    end_date: "2026-10-31",
    status: "OPEN",
    version: 1,
    entry_count: 2,
    closed_at: null,
    closed_by_display_name: null,
    close_reason: null,
    reopened_at: null,
    reopened_by_display_name: null,
    reopen_reason: null,
    created_at: "2026-10-01T00:00:00.000Z",
    updated_at: "2026-10-01T00:00:00.000Z",
  };
  assert.ok(
    parseAccountingPeriodsEnvelope({
      ok: true,
      data: {
        authorization_date: "2026-10-25",
        periods: [samplePeriod],
        can_manage_periods: true,
      },
    }),
  );
  assert.ok(
    parseAccountingPeriodMutationEnvelope({
      ok: true,
      data: {
        period: samplePeriod,
        replayed: false,
      },
    }),
  );
  const periodRequiredErr = classifyVendorFinanceError(
    { ok: false, error: { code: "FINANCE_PERIOD_REQUIRED" } },
    400,
  );
  assert.equal(periodRequiredErr.code, "FINANCE_PERIOD_REQUIRED");
  assert.match(periodRequiredErr.message, /chọn Kỳ công nợ/);

  const periodClosedErr = classifyVendorFinanceError(
    { ok: false, error: { code: "FINANCE_PERIOD_CLOSED" } },
    409,
  );
  assert.equal(periodClosedErr.code, "FINANCE_PERIOD_CLOSED");
  assert.match(periodClosedErr.message, /Kỳ công nợ được chọn đã khóa sổ/);
  assert.match(periodClosedErr.message, /Kỳ công nợ đang mở/);
  assert.match(periodClosedErr.message, /Full Admin/);

  const periodNotEmptyErr = classifyVendorFinanceError(
    { ok: false, error: { code: "FINANCE_PERIOD_NOT_EMPTY" } },
    409,
  );
  assert.equal(periodNotEmptyErr.code, "FINANCE_PERIOD_NOT_EMPTY");
  assert.match(periodNotEmptyErr.message, /đã có bút toán/);

  const periodDatesLockedErr = classifyVendorFinanceError(
    { ok: false, error: { code: "FINANCE_PERIOD_DATES_LOCKED_BY_ENTRIES" } },
    409,
  );
  assert.equal(periodDatesLockedErr.code, "FINANCE_PERIOD_DATES_LOCKED_BY_ENTRIES");
  assert.match(periodDatesLockedErr.message, /bút toán/);

  // is_reversed_as_of optional boolean parsing in UI entry projection
  const singleEnvelope = (entryOverrides = {}) => ({
    ok: true,
    data: {
      authorization_date: "2026-10-25",
      allowed_actions: { visibility_scope: "ALL", can_view: true, can_record: true },
      entry: makeEntryProjection(entryOverrides),
    },
  });

  const singleOmitted = parseSingleEntryEnvelope(singleEnvelope());
  assert.ok(singleOmitted);
  assert.equal("is_reversed_as_of" in singleOmitted.entry, false);

  const singleAsOfFalse = parseSingleEntryEnvelope(
    singleEnvelope({
      reversed_by_entry_id: REVERSAL_ENTRY_ID,
      reversed_by_document_no: "VFIN-2027-000001",
      is_reversed_as_of: false,
      can_reverse: false,
    }),
  );
  assert.ok(singleAsOfFalse);
  assert.equal(singleAsOfFalse.entry.is_reversed_as_of, false);
  assert.equal(singleAsOfFalse.entry.can_reverse, false);

  const singleAsOfTrue = parseSingleEntryEnvelope(
    singleEnvelope({
      reversed_by_entry_id: REVERSAL_ENTRY_ID,
      reversed_by_document_no: "VFIN-2027-000001",
      is_reversed_as_of: true,
      can_reverse: false,
    }),
  );
  assert.ok(singleAsOfTrue);
  assert.equal(singleAsOfTrue.entry.is_reversed_as_of, true);

  for (const invalidVal of ["true", "false", 1, 0, null]) {
    assert.equal(
      parseSingleEntryEnvelope(singleEnvelope({ is_reversed_as_of: invalidVal })),
      null,
      `expected null for non-boolean is_reversed_as_of=${String(invalidVal)}`,
    );
  }
});

test("Finance v2 UAT R2: mixed PAYMENT_RECORDED/DEBT_RECORDED entry page (All-Time & Monthly), has_entries + group_by=project export URL, and Partner Tax Type UI-model", () => {
  // 1. Item #3: Mixed-entry ledger page with null remaining_payable_minor / due_status / overdue_days on PAYMENT_RECORDED
  const debtEntry = makeEntryProjection({
    entry_type: "DEBT_RECORDED",
    document_kind: "DEBT_ADJUSTMENT_VOUCHER",
    due_date: "2026-10-30",
    reference_document_no: "INV-001",
    remaining_payable_minor: "500000",
    due_status: "OVERDUE",
    overdue_days: 5,
  });
  const paymentEntry = makeEntryProjection({
    entry_id: REVERSAL_ENTRY_ID,
    vendor_sequence: 2,
    cursor_sequence: 2,
    document_no: "VFIN-2026-000002",
    document_kind: "PAYMENT_VOUCHER",
    document_title_vi: "Phiếu thanh toán công nợ Vendor",
    entry_type: "PAYMENT_RECORDED",
    amount_minor: "500000",
    balance_before_minor: "15000000",
    balance_delta_minor: "-500000",
    balance_after_minor: "14500000",
    due_date: null,
    reference_document_no: null,
    remaining_payable_minor: null,
    due_status: null,
    overdue_days: null,
  });

  // All-Time (no as_of_date)
  const allTimePage = parseVendorEntriesPageEnvelope({
    ok: true,
    data: {
      authorization_date: "2026-11-04",
      partner_kind: "VENDOR",
      partner_id: "VND-001",
      vendor_id: "VND-001",
      page_size: 25,
      has_more: false,
      next_cursor: null,
      entries: [paymentEntry, debtEntry],
    },
  });
  assert.ok(allTimePage);
  assert.equal(allTimePage.entries.length, 2);
  assert.equal(allTimePage.entries[0].remaining_payable_minor, null);
  assert.equal(allTimePage.entries[0].due_status, null);
  assert.equal(allTimePage.entries[0].overdue_days, null);
  assert.equal(allTimePage.entries[1].remaining_payable_minor, "500000");
  assert.equal(allTimePage.entries[1].overdue_days, 5);

  // Monthly (with as_of_date)
  const monthlyPage = parseVendorEntriesPageEnvelope({
    ok: true,
    data: {
      authorization_date: "2026-11-04",
      partner_kind: "COLLABORATOR",
      partner_id: "VND-001",
      vendor_id: "VND-001",
      as_of_date: "2026-10-31",
      page_size: 25,
      has_more: false,
      next_cursor: null,
      entries: [paymentEntry, debtEntry],
    },
  });
  assert.ok(monthlyPage);
  assert.equal(monthlyPage.as_of_date, "2026-10-31");

  // Reject invalid non-null remaining_payable_minor & overdue_days
  for (const badRemaining of ["-1", "abc", 100, "01"]) {
    assert.equal(
      parseVendorEntriesPageEnvelope({
        ok: true,
        data: {
          authorization_date: "2026-11-04",
          vendor_id: "VND-001",
          page_size: 25,
          has_more: false,
          next_cursor: null,
          entries: [makeEntryProjection({ remaining_payable_minor: badRemaining })],
        },
      }),
      null,
    );
  }
  for (const badOverdueDays of [-1, 1.5, "3", true]) {
    assert.equal(
      parseVendorEntriesPageEnvelope({
        ok: true,
        data: {
          authorization_date: "2026-11-04",
          vendor_id: "VND-001",
          page_size: 25,
          has_more: false,
          next_cursor: null,
          entries: [makeEntryProjection({ overdue_days: badOverdueDays })],
        },
      }),
      null,
    );
  }

  // 2. Item #2: has_entries filter + group_by=project export URL round-trip
  const projExportUrl = buildVendorExportUrl({
    balance_filter: "has_entries",
    group_by: "project",
    partner_kind: "COLLABORATOR",
  });
  assert.match(projExportUrl, /balance_filter=has_entries/);
  assert.match(projExportUrl, /group_by=project/);
  assert.deepEqual(
    parseExportVendorFinanceVendorsQuery(new URL(`http://localhost${projExportUrl}`)),
    {
      ok: true,
      value: {
        search: null,
        active: "all",
        balance_filter: "has_entries",
        project_id: null,
        accountant_ref: null,
        ledger_scope: null,
        contract_type: "all",
        partner_kind: "COLLABORATOR",
        tax_type: "all",
        group_by: "project",
        overdue_only: false,
      },
    },
  );

  // 3. Item #5: Partner Tax Type URL, request builder, and envelope parser
  assert.equal(
    buildUpdatePartnerTaxTypeUrl("CTV/001"),
    "/api/vendor-finance/vendors/CTV%2F001/tax-type",
  );
  const taxReqBuilt = buildUpdatePartnerTaxTypeRequest({
    partner_kind: "COLLABORATOR",
    tax_type: "TNCN",
    reason: "  Phân loại CTV khấu trừ TNCN  ",
    idempotency_key: IDEMPOTENCY_KEY.toUpperCase(),
  });
  assert.equal(taxReqBuilt.ok, true);
  assert.equal(taxReqBuilt.request.headers["Idempotency-Key"], IDEMPOTENCY_KEY);
  assert.deepEqual(taxReqBuilt.request.body, {
    partner_kind: "COLLABORATOR",
    tax_type: "TNCN",
    reason: "Phân loại CTV khấu trừ TNCN",
  });

  const parsedTaxEnv = parseUpdatePartnerTaxTypeEnvelope({
    ok: true,
    data: {
      authorization_date: "2026-11-04",
      partner_kind: "COLLABORATOR",
      partner_id: "VND-001",
      vendor_id: "VND-001",
      display_name: "CTV Minh",
      active: true,
      previous_tax_type: null,
      tax_type: "TNCN",
      changed: true,
      replayed: false,
    },
  });
  assert.ok(parsedTaxEnv);
  assert.equal(parsedTaxEnv.tax_type, "TNCN");
  assert.equal(
    parseUpdatePartnerTaxTypeEnvelope({
      ok: true,
      data: {
        authorization_date: "2026-11-04",
        partner_kind: "COLLABORATOR",
        partner_id: "VND-001",
        vendor_id: "VND-001",
        display_name: "CTV Minh",
        active: true,
        previous_tax_type: null,
        tax_type: "INVALID",
        changed: true,
        replayed: false,
      },
    }),
    null,
  );

  const ctxWithLogin = parseVendorFinanceContextEnvelope({
    ok: true,
    data: {
      authorization_date: "2026-12-08",
      allowed_actions: {
        visibility_scope: "ALL",
        record_scope: "ALL",
        reconcile_scope: "ALL",
        can_view: true,
        can_record: true,
        can_reconcile: true,
        can_manage_project_assignments: true,
      },
      has_legacy_unallocated: false,
      projects: [],
      vendors: [{ vendor_id: "VND-001", display_name: "Sao Việt", active: true, tax_type: "VAT", account_username: null }],
      collaborators: [{ collaborator_id: "CTV-001", display_name: "Nguyễn Văn Điệp", active: true, tax_type: "TNCN", account_username: "diep.vd" }],
      partners: [{ partner_kind: "COLLABORATOR", partner_id: "CTV-001", display_name: "Nguyễn Văn Điệp", active: true, tax_type: "TNCN", account_username: "diep.vd" }],
      accountants: [],
    },
  });
  assert.ok(ctxWithLogin);
  assert.equal(ctxWithLogin.vendors[0].account_username, null);
  assert.equal(ctxWithLogin.collaborators[0].account_username, "diep.vd");
  assert.equal(ctxWithLogin.partners[0].account_username, "diep.vd");
});

test("legacy SCHEDULED admin grant label uses Chưa kích hoạt and retires legacy scheduled label", () => {
  assert.deepEqual(ADMIN_GRANT_STATE_LABELS_VI.SCHEDULED, {
    label: "Chưa kích hoạt",
    tone: "info",
  });
  for (const entry of Object.values(ADMIN_GRANT_STATE_LABELS_VI)) {
    assert.doesNotMatch(entry.label, /sắp hiệu lực/i);
  }
});

test("Vendor list & export URL builders and parseVendorListEnvelope round-trip period_mode, period_window, and sub-ledger period metrics", () => {
  const periodUuid = "AAAAAAAA-BBBB-4CCC-8DDD-EEEEEEEEEEEE";
  const curUrl = buildVendorListUrl({ period_mode: "current", group_by: "project" });
  assert.equal(curUrl, "/api/vendor-finance/vendors?group_by=project&period_mode=current");
  assert.equal(
    parseListVendorFinanceVendorsQuery(new URL(`https://bi.local${curUrl}`)).ok,
    true,
  );

  const perExportUrl = buildVendorExportUrl({ period_id: periodUuid });
  assert.equal(
    perExportUrl,
    `/api/vendor-finance/vendors/export?period_mode=period&period_id=${periodUuid.toLowerCase()}`,
  );
  assert.equal(
    parseExportVendorFinanceVendorsQuery(new URL(`https://bi.local${perExportUrl}`)).ok,
    true,
  );

  const allParsed = parseVendorListEnvelope({
    ok: true,
    data: {
      authorization_date: "2026-12-15",
      period_window: {
        mode: "all",
        period_id: null,
        period_code: null,
        label: "Tất cả các kỳ",
        start_date: null,
        end_date: null,
        status: null,
        month: null,
      },
      allowed_actions: {
        visibility_scope: "ALL",
        can_view: true,
        can_record: false,
        can_reconcile: false,
        can_manage_project_assignments: false,
        active_assigned_project_count: 0,
      },
      summary: {
        total_opening_balance_minor: "0",
        total_period_payable_minor: "15000000",
        total_period_paid_minor: "5000000",
        total_payable_minor: "10000000",
        total_advance_minor: "0",
        net_balance_minor: "10000000",
        vendors_with_payable_count: 1,
        vendors_with_advance_count: 0,
        vendors_with_nonzero_balance_count: 1,
        total_vendor_count: 1,
        uninitialized_vendor_count: 0,
        sub_ledger_count: 1,
      },
      filters: {
        search: null,
        active: "all",
        balance_filter: "all",
        project_id: null,
        accountant_ref: null,
        ledger_scope: "all",
        contract_type: "all",
        group_by: "project",
        period_mode: "all",
        period_id: null,
        month: null,
        from_date: null,
        to_date: null,
      },
      page: 1,
      page_size: 25,
      total: 1,
      has_more: false,
      vendors: [],
      projects: [
        {
          project_id: "PRJ-COMPAL",
          project_display_name: "Công Ty Tnhh Compal (Việt Nam)",
          project_active: true,
          partner_count: 1,
          sub_ledger_count: 1,
          opening_balance_total_minor: "0",
          period_payable_total_minor: "15000000",
          period_paid_total_minor: "5000000",
          payable_total_minor: "10000000",
          advance_total_minor: "0",
          overdue_payable_minor: "0",
          overdue_entry_count: 0,
          entry_count: 2,
          period_entry_count: 2,
          last_effective_date: "2026-12-14",
          sub_ledgers: [
            {
              partner_kind: "VENDOR",
              partner_id: "VND-DHR",
              partner_display_name: "VD DHR",
              partner_active: true,
              tax_type: null,
              ledger_scope: "PROJECT_ACCOUNTANT",
              accountant_ref: "33333333-4444-4555-8666-777777777777",
              responsible_accountant_display_name: "Dương Thị Lan",
              contract_type: "SEASONAL",
              opening_balance_minor: "0",
              period_payable_minor: "15000000",
              period_paid_minor: "5000000",
              period_payment_minor: "5000000",
              period_advance_offset_minor: "0",
              period_entry_count: 2,
              current_balance_minor: "10000000",
              balance_direction: "PAYABLE",
              overdue_payable_minor: "0",
              overdue_entry_count: 0,
              entry_count: 2,
              last_reconciled_as_of_date: null,
            },
          ],
        },
      ],
    },
  });
  assert.ok(allParsed);
  assert.equal(allParsed.period_window?.mode, "all");
  assert.equal(allParsed.projects?.[0]?.sub_ledgers[0]?.period_payable_minor, "15000000");
  assert.equal(allParsed.projects?.[0]?.sub_ledgers[0]?.period_paid_minor, "5000000");

  // Non-null start_date when mode === 'all' must fail closed
  assert.equal(
    parseVendorListEnvelope({
      ok: true,
      data: {
        ...allParsed,
        period_window: { ...allParsed.period_window, start_date: "2026-12-01" },
      },
    }),
    null,
  );
});

test("Tax Ledger & Total Cost UI helpers: BigInt math, % -> bps parsing, settlement presentation, request builders, and envelope parsers", () => {
  assert.equal(computeTotalCostMinor("15000000", "1200000", true), "16200000");
  assert.equal(computeTotalCostMinor("15000000", "1200000", false), "15000000");
  assert.equal(computeTotalCostMinor("15000000", null, true), "15000000");
  assert.equal(computeTaxMinorFromRateBps("15000000", 800), "1200000");
  assert.equal(computeTaxMinorFromRateBps("15000005", 1000), "1500001"); // half-up rounding
  assert.equal(computeTaxMinorFromRateBps("15000000", 0), "0");

  assert.deepEqual(parseTaxRatePercentToBps("8"), { ok: true, bps: 800 });
  assert.deepEqual(parseTaxRatePercentToBps("10%"), { ok: true, bps: 1000 });
  assert.deepEqual(parseTaxRatePercentToBps("8,5"), { ok: true, bps: 850 });
  assert.deepEqual(parseTaxRatePercentToBps(""), { ok: true, bps: 0 });
  assert.equal(parseTaxRatePercentToBps("105").ok, false);
  assert.equal(parseTaxRatePercentToBps("-1").ok, false);

  assert.equal(formatTaxRateBpsPercent(800), "8%");
  assert.equal(formatTaxRateBpsPercent(850), "8,5%");
  assert.equal(formatTaxRateBpsPercent(0), "0%");
  assert.equal(formatTaxPayeeLabelVi("VAT"), "Trả cho Đối tác");
  assert.equal(formatTaxPayeeLabelVi("TNCN"), "Nộp Nhà nước");

  assert.deepEqual(
    formatTaxSettlementPresentation({ tax_settlement_status: "UNPAID", tax_type: "TNCN" }),
    { label: "Chưa nộp TNCN", tone: "warning" },
  );
  assert.deepEqual(
    formatTaxSettlementPresentation({
      tax_settlement_status: "PAID",
      tax_type: "VAT",
      tax_paid_date: "2026-12-18",
    }),
    { label: "Đã TT VAT (18/12/2026)", tone: "success" },
  );

  const builtEditTax = buildUpdateEntryTaxRequest({
    apply_tax: true,
    tax_rate_bps: 800,
    settle_tax_immediately: true,
    tax_paid_date: "2026-12-18",
    reason: "Bổ sung thuế VAT 8% cho chứng từ kỳ mở",
    idempotency_key: "11111111-2222-4333-8444-555555555555",
  });
  assert.equal(builtEditTax.ok, true);
  assert.equal(builtEditTax.request.body.tax_rate_bps, 800);
  assert.equal(builtEditTax.request.body.settle_tax_immediately, true);

  const builtSettle = buildSettleTaxEntriesRequest({
    tax_type: "TNCN",
    entry_ids: ["22222222-3333-4444-8555-666666666666"],
    paid_date: "2026-12-18",
    reference_document_no: "GNT-KBNN-Q4",
    reason: "Nộp thuế TNCN quý 4 cho Kho bạc Nhà nước",
    idempotency_key: "11111111-2222-4333-8444-555555555555",
  });
  assert.equal(builtSettle.ok, true);
  assert.equal(builtSettle.request.body.tax_type, "TNCN");

  const builtReverse = buildReverseTaxSettlementRequest({
    paid_date: "2026-12-18",
    reason: "Hoàn tác phiếu nộp thuế do sai kỳ",
    idempotency_key: "11111111-2222-4333-8444-555555555555",
  });
  assert.equal(builtReverse.ok, true);

  assert.equal(
    buildTaxSettlementsUrl({
      tax_type: "TNCN",
      settlement_status: "UNPAID",
      partner_kind: "COLLABORATOR",
      limit: 50,
    }),
    "/api/vendor-finance/tax-settlements?tax_type=TNCN&settlement_status=UNPAID&partner_kind=COLLABORATOR&limit=50",
  );

  const settlementSample = {
    settlement_id: "77777777-8888-4999-8aaa-bbbbbbbbbbbb",
    document_no: "VTAX-2026-000001",
    settlement_kind: "SETTLE",
    tax_type: "TNCN",
    tax_payee_kind: "STATE_PIT",
    paid_date: "2026-12-18",
    period_id: null,
    period_code: null,
    period_label: null,
    entry_count: 1,
    entry_ids: ["22222222-3333-4444-8555-666666666666"],
    total_tax_amount_minor: "1500000",
    signed_tax_settled_minor: "1500000",
    reference_document_no: "GNT-01",
    reason: "Nộp thuế TNCN",
    reverses_settlement_id: null,
    reverses_document_no: null,
    reversed_by_settlement_id: null,
    reversed_by_document_no: null,
    created_by_display_name: "Kế toán A",
    created_at: "2026-12-18T03:00:00.000Z",
  };
  assert.ok(
    parseSettleTaxEntriesEnvelope({
      ok: true,
      data: {
        settlement: settlementSample,
        entries: [],
        replayed: false,
      },
    }),
  );
  assert.ok(
    parseReverseTaxSettlementEnvelope({
      ok: true,
      data: {
        reversal_settlement: {
          ...settlementSample,
          settlement_kind: "REVERSAL",
          signed_tax_settled_minor: "-1500000",
        },
        reversed_settlement: settlementSample,
        entries: [],
        replayed: false,
      },
    }),
  );
  assert.ok(
    parseTaxLedgerItemsEnvelope({
      ok: true,
      data: {
        authorization_date: "2026-12-18",
        summary: {
          unpaid_total_minor: "2300000",
          unpaid_vat_minor: "800000",
          unpaid_tncn_minor: "1500000",
          paid_total_minor: "0",
          paid_vat_minor: "0",
          paid_tncn_minor: "0",
          unpaid_count: 2,
          paid_count: 0,
        },
        items: [],
      },
    }),
  );
  assert.equal(parseUpdateEntryTaxEnvelope({ ok: false }), null);
});
