/**
 * VFIN-01 — Canonical Backend/API Contract for Vendor Finance & Debt Management.
 *
 * Principles (docs/plans/vendor-finance-agent-ready-masterplan.md):
 *  - Whole VND stored as `bigint`; API boundary transports money ONLY as canonical
 *    decimal strings (`"0"`, `"1500000"`, `"-500000"`) to avoid `Number.MAX_SAFE_INTEGER` loss.
 *  - Server derives sign (`balance_delta_minor`), `balance_before_minor`, `balance_after_minor`,
 *    `vendor_sequence`, `document_no`, `vendor_display_name_snapshot`, `system_balance_minor`,
 *    `difference_minor`, and actor identity. Client-supplied authority or computed balance/doc
 *    fields are strictly rejected (`CLIENT_AUTHORITY_FIELD_FORBIDDEN`).
 *  - Every response projection is FAIL-CLOSED (`null` on missing/extra/malformed fields) and
 *    never exposes `app_user_id`, `auth_subject`, email, `storage_key`, or raw SQL details.
 */

import { createHash } from "node:crypto";
import { isRealCalendarDate } from "../analytics/identity/identity-shared.mjs";
import { validateClientBusinessPayload } from "../auth/direct-entry-v2.ts";

export const VENDOR_FINANCE_CONTRACT_VERSION = "vendor-finance/1.0" as const;

export const VENDOR_FINANCE_INTERNAL_DISCLAIMER_VI =
  "Chứng từ ghi nhận nội bộ trên hệ thống BI, không phải xác nhận giao dịch ngân hàng hoặc chứng minh tiền đã được chuyển." as const;

export const VENDOR_FINANCE_MAX_REASON_LENGTH = 4000;
export const VENDOR_FINANCE_MAX_SEARCH_LENGTH = 120;
export const VENDOR_FINANCE_MAX_OPENING_BATCH_ITEMS = 200;
export const VENDOR_FINANCE_EXPORT_ROW_CAP = 10_000;
export const VENDOR_FINANCE_EVIDENCE_MAX_BYTES = 10 * 1024 * 1024; // 10 MiB = 10_485_760
export const VENDOR_FINANCE_EVIDENCE_UPLOAD_URL_TTL_SECONDS = 300;
export const VENDOR_FINANCE_EVIDENCE_DOWNLOAD_URL_TTL_SECONDS = 120;

export const PG_BIGINT_MAX = BigInt("9223372036854775807");
export const PG_BIGINT_MIN = BigInt("-9223372036854775808");
const ZERO_BIGINT = BigInt(0);
const ONE_BIGINT = BigInt(1);

export const VENDOR_FINANCE_ENTRY_TYPES = [
  "OPENING_PAYABLE",
  "OPENING_ADVANCE",
  "DEBT_RECORDED",
  "PAYROLL_RECORDED",
  "PAYMENT_RECORDED",
  "ADVANCE_RECORDED",
  "ADVANCE_OFFSET_RECORDED",
  "ADJUSTMENT_INCREASE",
  "ADJUSTMENT_DECREASE",
  "REVERSAL",
] as const;

export type VendorFinanceEntryType = (typeof VENDOR_FINANCE_ENTRY_TYPES)[number];

export const VENDOR_FINANCE_SHARED_ADVANCE_MOVEMENT_TYPES = [
  "ADVANCE_FUNDED",
  "VENDOR_REFUND_RECORDED",
  "PROJECT_OFFSET_APPLIED",
  "REVERSAL",
] as const;

export type VendorFinanceSharedAdvanceMovementType =
  (typeof VENDOR_FINANCE_SHARED_ADVANCE_MOVEMENT_TYPES)[number];

export const NORMAL_SHARED_ADVANCE_MOVEMENT_TYPES = [
  "ADVANCE_FUNDED",
  "VENDOR_REFUND_RECORDED",
  "PROJECT_OFFSET_APPLIED",
] as const;

export type NormalSharedAdvanceMovementType =
  (typeof NORMAL_SHARED_ADVANCE_MOVEMENT_TYPES)[number];

export const NORMAL_VENDOR_FINANCE_ENTRY_TYPES = [
  "DEBT_RECORDED",
  "PAYROLL_RECORDED",
  "PAYMENT_RECORDED",
  "ADVANCE_RECORDED",
  "ADJUSTMENT_INCREASE",
  "ADJUSTMENT_DECREASE",
] as const;

export type NormalVendorFinanceEntryType = (typeof NORMAL_VENDOR_FINANCE_ENTRY_TYPES)[number];

export const OPENING_VENDOR_FINANCE_ENTRY_TYPES = [
  "OPENING_PAYABLE",
  "OPENING_ADVANCE",
] as const;

export type OpeningVendorFinanceEntryType = (typeof OPENING_VENDOR_FINANCE_ENTRY_TYPES)[number];

export const VENDOR_FINANCE_DOCUMENT_KINDS = [
  "PAYROLL_VOUCHER",
  "PAYMENT_VOUCHER",
  "ADVANCE_VOUCHER",
  "VENDOR_REFUND_VOUCHER",
  "ADVANCE_OFFSET_VOUCHER",
  "DEBT_ADJUSTMENT_VOUCHER",
  "OPENING_BALANCE_VOUCHER",
] as const;

export type VendorFinanceDocumentKind = (typeof VENDOR_FINANCE_DOCUMENT_KINDS)[number];

export const VENDOR_FINANCE_EVIDENCE_MIME_TYPES = [
  "image/jpeg",
  "image/png",
] as const;

export type VendorFinanceEvidenceMimeType = (typeof VENDOR_FINANCE_EVIDENCE_MIME_TYPES)[number];

export const VENDOR_FINANCE_EVIDENCE_TARGET_KINDS = [
  "ENTRY",
  "RECONCILIATION",
] as const;

export type VendorFinanceEvidenceTargetKind = (typeof VENDOR_FINANCE_EVIDENCE_TARGET_KINDS)[number];

export type VendorFinanceBalanceDirection = "PAYABLE" | "BALANCED" | "ADVANCE";
export type VendorFinanceListBalanceDirection =
  | VendorFinanceBalanceDirection
  | "MULTI_LEDGER";
export type VendorFinanceActiveFilter = "all" | "active" | "inactive";
export const VENDOR_FINANCE_BALANCE_FILTERS = [
  "all",
  "payable",
  "advance",
  "nonzero",
  "has_entries",
  "uninitialized",
  "overdue",
  "unpaid_tax",
] as const;
export type VendorFinanceBalanceFilter = (typeof VENDOR_FINANCE_BALANCE_FILTERS)[number];

export const VENDOR_FINANCE_PARTNER_KINDS = ["VENDOR", "COLLABORATOR"] as const;
export type VendorFinancePartnerKind = (typeof VENDOR_FINANCE_PARTNER_KINDS)[number];
export type VendorFinancePartnerKindFilter = "ALL" | VendorFinancePartnerKind;

export const VENDOR_FINANCE_TAX_TYPES = ["VAT", "TNCN"] as const;
export type VendorFinanceTaxType = (typeof VENDOR_FINANCE_TAX_TYPES)[number];
export type VendorFinanceTaxTypeFilter = "all" | VendorFinanceTaxType | "UNCLASSIFIED";

export const VENDOR_FINANCE_TAX_PAYEE_KINDS = ["PARTNER_VAT", "STATE_PIT"] as const;
export type VendorFinanceTaxPayeeKind = (typeof VENDOR_FINANCE_TAX_PAYEE_KINDS)[number];

export const VENDOR_FINANCE_ENTRY_TAX_SETTLEMENT_STATUSES = ["NONE", "UNPAID", "PAID"] as const;
export type VendorFinanceEntryTaxSettlementStatus =
  (typeof VENDOR_FINANCE_ENTRY_TAX_SETTLEMENT_STATUSES)[number];

export const VENDOR_FINANCE_TAX_SETTLEMENT_KINDS = ["SETTLE", "REVERSAL"] as const;
export type VendorFinanceTaxSettlementKind =
  (typeof VENDOR_FINANCE_TAX_SETTLEMENT_KINDS)[number];

export const VENDOR_FINANCE_TAX_LEDGER_STATUS_FILTERS = ["ALL", "UNPAID", "PAID"] as const;
export type VendorFinanceTaxLedgerStatusFilter =
  (typeof VENDOR_FINANCE_TAX_LEDGER_STATUS_FILTERS)[number];

export const VENDOR_FINANCE_MONTHLY_TAX_STATUS_FILTERS = [
  "all",
  "unpaid",
  "settled",
  "has_tax",
] as const;
export type VendorFinanceMonthlyTaxStatusFilter =
  (typeof VENDOR_FINANCE_MONTHLY_TAX_STATUS_FILTERS)[number];

export const VENDOR_FINANCE_MONTHLY_PERIOD_MODES = [
  "all",
  "period",
  "month",
  "custom",
] as const;
export type VendorFinanceMonthlyPeriodMode =
  (typeof VENDOR_FINANCE_MONTHLY_PERIOD_MODES)[number];

export const MAX_VENDOR_FINANCE_TAX_SETTLEMENT_ITEMS = 200;

export const VENDOR_FINANCE_GROUP_BY_MODES = ["partner", "project"] as const;
export type VendorFinanceGroupBy = (typeof VENDOR_FINANCE_GROUP_BY_MODES)[number];

export const VENDOR_FINANCE_LIST_PERIOD_MODES = [
  "all",
  "current",
  "period",
  "month",
  "custom",
] as const;
export type VendorFinanceListPeriodMode = (typeof VENDOR_FINANCE_LIST_PERIOD_MODES)[number];
export type VendorFinanceResolvedPeriodMode = "all" | "period" | "month" | "custom";

export const VENDOR_FINANCE_DUE_STATUSES = [
  "PAID",
  "NO_DUE_DATE",
  "UPCOMING",
  "DUE_TODAY",
  "OVERDUE",
] as const;
export type VendorFinanceDueStatus = (typeof VENDOR_FINANCE_DUE_STATUSES)[number];

export const FINANCE_ACCOUNTING_PERIOD_STATUSES = ["OPEN", "CLOSED"] as const;
export type FinanceAccountingPeriodStatus =
  (typeof FINANCE_ACCOUNTING_PERIOD_STATUSES)[number];

export const DEBT_INCREASING_VENDOR_FINANCE_ENTRY_TYPES: ReadonlySet<NormalVendorFinanceEntryType> =
  new Set(["DEBT_RECORDED", "PAYROLL_RECORDED", "ADJUSTMENT_INCREASE"]);

export const VENDOR_FINANCE_LEDGER_SCOPES = [
  "PROJECT_ACCOUNTANT",
  "LEGACY_UNALLOCATED",
] as const;
export type VendorFinanceLedgerScope = (typeof VENDOR_FINANCE_LEDGER_SCOPES)[number];
export type VendorFinanceLedgerScopeFilter = "all" | VendorFinanceLedgerScope;

export const VENDOR_FINANCE_CONTRACT_TYPES = [
  "SEASONAL",
  "OFFICIAL",
  "UNCLASSIFIED",
] as const;
export type VendorFinanceContractType = (typeof VENDOR_FINANCE_CONTRACT_TYPES)[number];

export const CLASSIFIED_VENDOR_FINANCE_CONTRACT_TYPES = [
  "SEASONAL",
  "OFFICIAL",
] as const;
export type ClassifiedVendorFinanceContractType =
  (typeof CLASSIFIED_VENDOR_FINANCE_CONTRACT_TYPES)[number];
export type VendorFinanceClassifiedContractType = ClassifiedVendorFinanceContractType;

export const VENDOR_FINANCE_CONTRACT_TYPE_FILTERS = [
  "all",
  "SEASONAL",
  "OFFICIAL",
  "UNCLASSIFIED",
] as const;
export type VendorFinanceContractTypeFilter =
  (typeof VENDOR_FINANCE_CONTRACT_TYPE_FILTERS)[number];

export const VENDOR_FINANCE_VISIBILITY_SCOPES = [
  "ALL",
  "PROJECT_SCOPED",
  "NONE",
] as const;
export type VendorFinanceVisibilityScope = (typeof VENDOR_FINANCE_VISIBILITY_SCOPES)[number];

export const VENDOR_FINANCE_WRITE_SCOPES = [
  "ALL",
  "ASSIGNED_PROJECTS",
  "NONE",
] as const;
export type VendorFinanceWriteScope = (typeof VENDOR_FINANCE_WRITE_SCOPES)[number];

export const VENDOR_FINANCE_GLOBAL_ROLE_CODES = [
  "GLOBAL_VIEWER",
  "GLOBAL_RECONCILER",
  "CASH_HOLDER",
  "CASH_HOLDER_RECORD_BEHALF",
] as const;
export type VendorFinanceGlobalRoleCode = (typeof VENDOR_FINANCE_GLOBAL_ROLE_CODES)[number];

export const VENDOR_FINANCE_ADMIN_GRANT_STATES = [
  "ACTIVE",
  "SCHEDULED",
  "ENDED",
  "CANCELLED",
] as const;
export type VendorFinanceAdminGrantState = (typeof VENDOR_FINANCE_ADMIN_GRANT_STATES)[number];

export type VendorFinanceProjectRevenueStatus = "MISSING_CANONICAL_SOURCE";

export type VendorFinanceAuthoritySource =
  | "full_admin"
  | "accounting_department"
  | "direct_grant_record"
  | "direct_grant_view"
  | "cash_holder"
  | "cash_holder_record_behalf"
  | "global_reconciler"
  | "none";

export type VendorFinanceErrorCode =
  | "UNAUTHENTICATED"
  | "ACTOR_NOT_AVAILABLE"
  | "CSRF_ORIGIN_DENIED"
  | "CLIENT_AUTHORITY_FIELD_FORBIDDEN"
  | "REQUEST_BODY_TOO_LARGE"
  | "INVALID_JSON"
  | "IDEMPOTENCY_KEY_INVALID"
  | "IDEMPOTENCY_KEY_MISMATCH"
  | "VENDOR_FINANCE_ACCESS_DENIED"
  | "VENDOR_FINANCE_RECORD_DENIED"
  | "VENDOR_FINANCE_RECONCILE_DENIED"
  | "VENDOR_FINANCE_ADMIN_DENIED"
  | "VENDOR_FINANCE_PROJECT_ACCESS_DENIED"
  | "VENDOR_FINANCE_QUERY_INVALID"
  | "VENDOR_FINANCE_SEARCH_INVALID"
  | "VENDOR_FINANCE_CURSOR_INVALID"
  | "VENDOR_FINANCE_PAYLOAD_INVALID"
  | "VENDOR_FINANCE_PROJECT_INVALID"
  | "VENDOR_FINANCE_PROJECT_NOT_FOUND"
  | "VENDOR_FINANCE_PROJECT_INACTIVE"
  | "VENDOR_FINANCE_PROJECT_UNASSIGNED"
  | "VENDOR_FINANCE_PROJECT_ACCOUNTANT_INACTIVE"
  | "VENDOR_FINANCE_PROJECT_ALREADY_ASSIGNED"
  | "VENDOR_FINANCE_PROJECT_ASSIGNMENT_OVERLAP"
  | "VENDOR_FINANCE_SUBLEDGER_NOT_FOUND"
  | "VENDOR_FINANCE_CONTRACT_TYPE_INVALID"
  | "VENDOR_FINANCE_CONTRACT_TYPE_ALREADY_CLASSIFIED"
  | "VENDOR_FINANCE_CONTRACT_TYPE_TARGET_NOT_EMPTY"
  | "VENDOR_FINANCE_ASSIGNMENT_INVALID"
  | "VENDOR_FINANCE_ASSIGNMENT_NOT_FOUND"
  | "VENDOR_FINANCE_ASSIGNMENT_VERSION_CONFLICT"
  | "VENDOR_FINANCE_GLOBAL_ROLE_INVALID"
  | "VENDOR_FINANCE_GLOBAL_ROLE_NOT_FOUND"
  | "VENDOR_FINANCE_GLOBAL_ROLE_ALREADY_ASSIGNED"
  | "VENDOR_FINANCE_GLOBAL_ROLE_OVERLAP"
  | "VENDOR_FINANCE_GLOBAL_ROLE_VERSION_CONFLICT"
  | "VENDOR_FINANCE_ACCOUNT_NOT_ELIGIBLE"
  | "VENDOR_FINANCE_VENDOR_INVALID"
  | "VENDOR_FINANCE_VENDOR_NOT_FOUND"
  | "VENDOR_FINANCE_VENDOR_INACTIVE_ENTRY_FORBIDDEN"
  | "VENDOR_FINANCE_VENDOR_ALREADY_INITIALIZED"
  | "VENDOR_FINANCE_ENTRY_INVALID"
  | "VENDOR_FINANCE_ENTRY_NOT_FOUND"
  | "VENDOR_FINANCE_ENTRY_TYPE_INVALID"
  | "VENDOR_FINANCE_ENTRY_ALREADY_REVERSED"
  | "VENDOR_FINANCE_SHARED_ADVANCE_MOVEMENT_INVALID"
  | "VENDOR_FINANCE_SHARED_ADVANCE_MOVEMENT_NOT_FOUND"
  | "VENDOR_FINANCE_MOVEMENT_ALREADY_REVERSED"
  | "VENDOR_FINANCE_INSUFFICIENT_SHARED_ADVANCE"
  | "VENDOR_FINANCE_INSUFFICIENT_SUBLEDGER_PAYABLE"
  | "VENDOR_FINANCE_EXPORT_ROW_CAP_EXCEEDED"
  | "VENDOR_FINANCE_RESET_EVIDENCE_NOT_CLEANED"
  | "VENDOR_FINANCE_CANNOT_REVERSE_REVERSAL"
  | "VENDOR_FINANCE_AMOUNT_INVALID"
  | "VENDOR_FINANCE_AMOUNT_OVERFLOW"
  | "VENDOR_FINANCE_DATE_INVALID"
  | "VENDOR_FINANCE_REASON_INVALID"
  | "VENDOR_FINANCE_OPENING_BATCH_INVALID"
  | "VENDOR_FINANCE_OPENING_BATCH_SIZE_INVALID"
  | "VENDOR_FINANCE_OPENING_BATCH_DUPLICATE_VENDOR"
  | "VENDOR_FINANCE_OPENING_BATCH_EMPTY"
  | "VENDOR_FINANCE_BATCH_INVALID_ITEMS"
  | "VENDOR_FINANCE_BATCH_LIMIT_EXCEEDED"
  | "VENDOR_FINANCE_BATCH_ROW_INVALID"
  | "VENDOR_FINANCE_RECONCILIATION_NOT_FOUND"
  | "VENDOR_FINANCE_IDEMPOTENCY_CONFLICT"
  | "VENDOR_FINANCE_EVIDENCE_TARGET_INVALID"
  | "VENDOR_FINANCE_EVIDENCE_NOT_FOUND"
  | "VENDOR_FINANCE_EVIDENCE_MIME_INVALID"
  | "VENDOR_FINANCE_EVIDENCE_SIZE_INVALID"
  | "VENDOR_FINANCE_EVIDENCE_CHECKSUM_INVALID"
  | "VENDOR_FINANCE_EVIDENCE_CONTENT_INVALID"
  | "VENDOR_FINANCE_EVIDENCE_UPLOAD_MISSING"
  | "VENDOR_FINANCE_EVIDENCE_ALREADY_ATTACHED"
  | "VENDOR_FINANCE_EVIDENCE_RESERVATION_EXPIRED"
  | "VENDOR_FINANCE_PARTNER_KIND_INVALID"
  | "VENDOR_FINANCE_TAX_TYPE_INVALID"
  | "VENDOR_FINANCE_TAX_RATE_INVALID"
  | "VENDOR_FINANCE_TAX_AMOUNT_INVALID"
  | "VENDOR_FINANCE_TAX_NOT_ALLOWED_ON_ENTRY_TYPE"
  | "VENDOR_FINANCE_PARTNER_TAX_TYPE_REQUIRED"
  | "VENDOR_FINANCE_IMMEDIATE_TAX_SETTLE_INVALID"
  | "VENDOR_FINANCE_ENTRY_TAX_ALREADY_SETTLED"
  | "VENDOR_FINANCE_TAX_SETTLEMENT_INVALID"
  | "VENDOR_FINANCE_TAX_SETTLEMENT_NOT_FOUND"
  | "VENDOR_FINANCE_TAX_SETTLEMENT_EMPTY"
  | "VENDOR_FINANCE_TAX_SETTLEMENT_DUPLICATE_ENTRY"
  | "VENDOR_FINANCE_TAX_SETTLEMENT_ENTRY_INELIGIBLE"
  | "VENDOR_FINANCE_TAX_PAID_DATE_BEFORE_ENTRY"
  | "VENDOR_FINANCE_TAX_ALREADY_SETTLED"
  | "VENDOR_FINANCE_TAX_SETTLEMENT_ALREADY_REVERSED"
  | "VENDOR_FINANCE_DUE_DATE_NOT_ALLOWED"
  | "VENDOR_FINANCE_REFERENCE_DOC_INVALID"
  | "VENDOR_FINANCE_REVERSAL_DATE_INVALID"
  | "FINANCE_PERIOD_QUERY_INVALID"
  | "FINANCE_PERIOD_REQUIRED"
  | "FINANCE_PERIOD_INVALID"
  | "FINANCE_PERIOD_CODE_INVALID"
  | "FINANCE_PERIOD_LABEL_INVALID"
  | "FINANCE_PERIOD_NOT_FOUND"
  | "FINANCE_PERIOD_CLOSED"
  | "FINANCE_PERIOD_OVERLAP"
  | "FINANCE_PERIOD_CODE_EXISTS"
  | "FINANCE_PERIOD_VERSION_CONFLICT"
  | "FINANCE_PERIOD_ALREADY_CLOSED"
  | "FINANCE_PERIOD_ALREADY_OPEN"
  | "FINANCE_PERIOD_NOT_EMPTY"
  | "FINANCE_PERIOD_DATES_LOCKED_BY_ENTRIES"
  | "VENDOR_FINANCE_STORAGE_UNAVAILABLE"
  | "VENDOR_FINANCE_UNAVAILABLE";

export function vendorFinanceHttpStatusForError(code: VendorFinanceErrorCode): number {
  switch (code) {
    case "UNAUTHENTICATED":
      return 401;
    case "ACTOR_NOT_AVAILABLE":
    case "CSRF_ORIGIN_DENIED":
    case "VENDOR_FINANCE_ACCESS_DENIED":
    case "VENDOR_FINANCE_RECORD_DENIED":
    case "VENDOR_FINANCE_RECONCILE_DENIED":
    case "VENDOR_FINANCE_ADMIN_DENIED":
    case "VENDOR_FINANCE_PROJECT_ACCESS_DENIED":
      return 403;
    case "CLIENT_AUTHORITY_FIELD_FORBIDDEN":
    case "INVALID_JSON":
    case "IDEMPOTENCY_KEY_INVALID":
    case "IDEMPOTENCY_KEY_MISMATCH":
    case "VENDOR_FINANCE_QUERY_INVALID":
    case "VENDOR_FINANCE_SEARCH_INVALID":
    case "VENDOR_FINANCE_CURSOR_INVALID":
    case "VENDOR_FINANCE_PROJECT_INVALID":
    case "VENDOR_FINANCE_VENDOR_INVALID":
    case "VENDOR_FINANCE_PARTNER_KIND_INVALID":
    case "VENDOR_FINANCE_TAX_TYPE_INVALID":
    case "FINANCE_PERIOD_QUERY_INVALID":
    case "FINANCE_PERIOD_REQUIRED":
    case "FINANCE_PERIOD_INVALID":
    case "VENDOR_FINANCE_ENTRY_INVALID":
    case "VENDOR_FINANCE_SHARED_ADVANCE_MOVEMENT_INVALID":
    case "VENDOR_FINANCE_EVIDENCE_TARGET_INVALID":
    case "VENDOR_FINANCE_BATCH_INVALID_ITEMS":
    case "VENDOR_FINANCE_BATCH_LIMIT_EXCEEDED":
    case "VENDOR_FINANCE_TAX_SETTLEMENT_INVALID":
      return 400;
    case "VENDOR_FINANCE_PROJECT_NOT_FOUND":
    case "VENDOR_FINANCE_SUBLEDGER_NOT_FOUND":
    case "VENDOR_FINANCE_ASSIGNMENT_NOT_FOUND":
    case "VENDOR_FINANCE_GLOBAL_ROLE_NOT_FOUND":
    case "VENDOR_FINANCE_VENDOR_NOT_FOUND":
    case "VENDOR_FINANCE_ENTRY_NOT_FOUND":
    case "VENDOR_FINANCE_SHARED_ADVANCE_MOVEMENT_NOT_FOUND":
    case "VENDOR_FINANCE_RECONCILIATION_NOT_FOUND":
    case "VENDOR_FINANCE_EVIDENCE_NOT_FOUND":
    case "FINANCE_PERIOD_NOT_FOUND":
    case "VENDOR_FINANCE_TAX_SETTLEMENT_NOT_FOUND":
      return 404;
    case "VENDOR_FINANCE_PROJECT_UNASSIGNED":
    case "VENDOR_FINANCE_PROJECT_ACCOUNTANT_INACTIVE":
    case "VENDOR_FINANCE_PROJECT_ALREADY_ASSIGNED":
    case "VENDOR_FINANCE_PROJECT_ASSIGNMENT_OVERLAP":
    case "VENDOR_FINANCE_ASSIGNMENT_VERSION_CONFLICT":
    case "VENDOR_FINANCE_GLOBAL_ROLE_ALREADY_ASSIGNED":
    case "VENDOR_FINANCE_GLOBAL_ROLE_OVERLAP":
    case "VENDOR_FINANCE_GLOBAL_ROLE_VERSION_CONFLICT":
    case "VENDOR_FINANCE_VENDOR_INACTIVE_ENTRY_FORBIDDEN":
    case "VENDOR_FINANCE_VENDOR_ALREADY_INITIALIZED":
    case "VENDOR_FINANCE_CONTRACT_TYPE_ALREADY_CLASSIFIED":
    case "VENDOR_FINANCE_CONTRACT_TYPE_TARGET_NOT_EMPTY":
    case "VENDOR_FINANCE_ENTRY_ALREADY_REVERSED":
    case "VENDOR_FINANCE_ENTRY_TAX_ALREADY_SETTLED":
    case "VENDOR_FINANCE_TAX_ALREADY_SETTLED":
    case "VENDOR_FINANCE_TAX_SETTLEMENT_ALREADY_REVERSED":
    case "VENDOR_FINANCE_MOVEMENT_ALREADY_REVERSED":
    case "VENDOR_FINANCE_RESET_EVIDENCE_NOT_CLEANED":
    case "VENDOR_FINANCE_CANNOT_REVERSE_REVERSAL":
    case "VENDOR_FINANCE_IDEMPOTENCY_CONFLICT":
    case "VENDOR_FINANCE_EVIDENCE_ALREADY_ATTACHED":
    case "VENDOR_FINANCE_EVIDENCE_RESERVATION_EXPIRED":
    case "FINANCE_PERIOD_CLOSED":
    case "FINANCE_PERIOD_OVERLAP":
    case "FINANCE_PERIOD_CODE_EXISTS":
    case "FINANCE_PERIOD_VERSION_CONFLICT":
    case "FINANCE_PERIOD_ALREADY_CLOSED":
    case "FINANCE_PERIOD_ALREADY_OPEN":
    case "FINANCE_PERIOD_NOT_EMPTY":
    case "FINANCE_PERIOD_DATES_LOCKED_BY_ENTRIES":
      return 409;
    case "REQUEST_BODY_TOO_LARGE":
      return 413;
    case "VENDOR_FINANCE_PAYLOAD_INVALID":
    case "VENDOR_FINANCE_PROJECT_INACTIVE":
    case "VENDOR_FINANCE_CONTRACT_TYPE_INVALID":
    case "VENDOR_FINANCE_ASSIGNMENT_INVALID":
    case "VENDOR_FINANCE_GLOBAL_ROLE_INVALID":
    case "VENDOR_FINANCE_ACCOUNT_NOT_ELIGIBLE":
    case "VENDOR_FINANCE_ENTRY_TYPE_INVALID":
    case "VENDOR_FINANCE_DUE_DATE_NOT_ALLOWED":
    case "VENDOR_FINANCE_REFERENCE_DOC_INVALID":
    case "VENDOR_FINANCE_REVERSAL_DATE_INVALID":
    case "FINANCE_PERIOD_CODE_INVALID":
    case "FINANCE_PERIOD_LABEL_INVALID":
    case "VENDOR_FINANCE_INSUFFICIENT_SHARED_ADVANCE":
    case "VENDOR_FINANCE_INSUFFICIENT_SUBLEDGER_PAYABLE":
    case "VENDOR_FINANCE_EXPORT_ROW_CAP_EXCEEDED":
    case "VENDOR_FINANCE_AMOUNT_INVALID":
    case "VENDOR_FINANCE_AMOUNT_OVERFLOW":
    case "VENDOR_FINANCE_DATE_INVALID":
    case "VENDOR_FINANCE_REASON_INVALID":
    case "VENDOR_FINANCE_OPENING_BATCH_INVALID":
    case "VENDOR_FINANCE_OPENING_BATCH_SIZE_INVALID":
    case "VENDOR_FINANCE_OPENING_BATCH_DUPLICATE_VENDOR":
    case "VENDOR_FINANCE_OPENING_BATCH_EMPTY":
    case "VENDOR_FINANCE_BATCH_ROW_INVALID":
    case "VENDOR_FINANCE_EVIDENCE_MIME_INVALID":
    case "VENDOR_FINANCE_EVIDENCE_SIZE_INVALID":
    case "VENDOR_FINANCE_EVIDENCE_CHECKSUM_INVALID":
    case "VENDOR_FINANCE_EVIDENCE_CONTENT_INVALID":
    case "VENDOR_FINANCE_EVIDENCE_UPLOAD_MISSING":
    case "VENDOR_FINANCE_TAX_RATE_INVALID":
    case "VENDOR_FINANCE_TAX_AMOUNT_INVALID":
    case "VENDOR_FINANCE_TAX_NOT_ALLOWED_ON_ENTRY_TYPE":
    case "VENDOR_FINANCE_PARTNER_TAX_TYPE_REQUIRED":
    case "VENDOR_FINANCE_IMMEDIATE_TAX_SETTLE_INVALID":
    case "VENDOR_FINANCE_TAX_SETTLEMENT_EMPTY":
    case "VENDOR_FINANCE_TAX_SETTLEMENT_DUPLICATE_ENTRY":
    case "VENDOR_FINANCE_TAX_SETTLEMENT_ENTRY_INELIGIBLE":
    case "VENDOR_FINANCE_TAX_PAID_DATE_BEFORE_ENTRY":
      return 422;
    case "VENDOR_FINANCE_STORAGE_UNAVAILABLE":
    case "VENDOR_FINANCE_UNAVAILABLE":
      return 503;
  }
}

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const VENDOR_ID_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;
const PROJECT_ID_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;
const CALENDAR_MONTH_REGEX = /^([0-9]{4})-(0[1-9]|1[0-2])$/;
const DOCUMENT_NO_REGEX = /^VFIN-[0-9]{4}-[0-9]{6,}$/;
const TAX_DOCUMENT_NO_REGEX = /^VTAX-[0-9]{4}-[0-9]{6,}$/;
const POSITIVE_DECIMAL_REGEX = /^[1-9][0-9]{0,18}$/;
const SIGNED_DECIMAL_REGEX = /^-?(?:0|[1-9][0-9]{0,18})$/;
const SHA256_HEX_REGEX = /^[0-9a-f]{64}$/i;
const FORBIDDEN_TEXT_CONTROL_CHARS = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/;
const FORBIDDEN_SINGLE_LINE_CONTROL_CHARS = /[\x00-\x1F\x7F]/;

const FORBIDDEN_COMPUTED_FINANCE_FIELDS = new Set([
  "balancedelta",
  "balancedeltaminor",
  "balancebefore",
  "balancebeforeminor",
  "balanceafter",
  "balanceafterminor",
  "currentbalance",
  "currentbalanceminor",
  "documentno",
  "vendorsequence",
  "cursorsequence",
  "ledgercursorseq",
  "ledgerscope",
  "vendordisplaynamesnapshot",
  "projectdisplaynamesnapshot",
  "responsibleaccountantuserid",
  "responsibleaccountantdisplayname",
  "responsibleaccountantdisplaynamesnapshot",
  "systembalance",
  "systembalanceminor",
  "differenceminor",
  "ledgersequenceatreconciliation",
  "createdbydisplayname",
  "createdbydisplaynamesnapshot",
  "authoritysource",
  "storagekey",
  "openingbatchid",
  "reversesentryid",
  "classificationid",
  "sourcecontracttype",
  "classifiedentrycount",
  "classifiedreconciliationcount",
  "classifiedbydisplayname",
  "classifiedat",
  "sharedadvancebalanceminor",
  "sharedadvancebalance",
  "vendoradvancesequence",
  "movementcursorseq",
  "projectentryid",
  "reversesmovementid",
  "reversedbymovementid",
  "reversedbydocumentno",
  "canviewsharedadvance",
  "canfundvendoradvance",
  "canrecordvendorrefund",
  "canapplyvendoradvance",
  "canapplysharedadvance",
  "taxratebpssnapshot",
  "taxsigneddeltaminor",
  "taxpayeekind",
  "taxsettlementstatus",
  "taxpaiddate",
  "taxsettlementid",
  "taxsettlementdocumentno",
  "cansettletax",
  "canreversetaxsettlement",
  "canedittax",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length && actual.every((k, i) => k === expected[i]);
}

function requiredAndOptionalKeysOnly(
  value: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[],
): boolean {
  const allowed = new Set([...required, ...optional]);
  return (
    required.every((k) => k in value) &&
    Object.keys(value).every((k) => allowed.has(k))
  );
}

function allowedKeysOnly(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  const set = new Set(allowed);
  return Object.keys(value).every((key) => set.has(key));
}

function normalizeFieldKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function containsForbiddenFinanceField(value: unknown, depth = 0): boolean {
  if (depth > 8 || value === null || typeof value !== "object") return false;
  if (Array.isArray(value)) {
    return value.some((item) => containsForbiddenFinanceField(item, depth + 1));
  }
  for (const [key, child] of Object.entries(value)) {
    if (FORBIDDEN_COMPUTED_FINANCE_FIELDS.has(normalizeFieldKey(key))) {
      return true;
    }
    if (containsForbiddenFinanceField(child, depth + 1)) {
      return true;
    }
  }
  return false;
}

export function checkForbiddenVendorFinanceClientFields(
  payload: unknown,
): { ok: true } | { ok: false; code: "CLIENT_AUTHORITY_FIELD_FORBIDDEN" } {
  const baseCheck = validateClientBusinessPayload(payload);
  if (!baseCheck.ok) {
    return { ok: false, code: "CLIENT_AUTHORITY_FIELD_FORBIDDEN" };
  }
  if (containsForbiddenFinanceField(payload)) {
    return { ok: false, code: "CLIENT_AUTHORITY_FIELD_FORBIDDEN" };
  }
  return { ok: true };
}

export function isCanonicalVendorId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value !== "__system_vendor__" &&
    VENDOR_ID_REGEX.test(value)
  );
}

export function isCanonicalProjectId(value: unknown): value is string {
  return typeof value === "string" && PROJECT_ID_REGEX.test(value);
}

export function parseVendorIdParam(
  raw: unknown,
): { ok: true; vendor_id: string } | { ok: false; code: "VENDOR_FINANCE_VENDOR_INVALID" } {
  if (!isCanonicalVendorId(raw)) {
    return { ok: false, code: "VENDOR_FINANCE_VENDOR_INVALID" };
  }
  return { ok: true, vendor_id: raw };
}

export function parseProjectIdParam(
  raw: unknown,
): { ok: true; project_id: string } | { ok: false; code: "VENDOR_FINANCE_PROJECT_INVALID" } {
  if (!isCanonicalProjectId(raw)) {
    return { ok: false, code: "VENDOR_FINANCE_PROJECT_INVALID" };
  }
  return { ok: true, project_id: raw };
}

export function parseCalendarMonthParam(
  raw: unknown,
): { ok: true; month: string } | { ok: false; code: "VENDOR_FINANCE_DATE_INVALID" } {
  if (typeof raw !== "string" || !CALENDAR_MONTH_REGEX.test(raw)) {
    return { ok: false, code: "VENDOR_FINANCE_DATE_INVALID" };
  }
  const year = Number(raw.slice(0, 4));
  if (!Number.isInteger(year) || year < 1970 || year > 2999) {
    return { ok: false, code: "VENDOR_FINANCE_DATE_INVALID" };
  }
  return { ok: true, month: raw };
}

export function parseUuidParam<TCode extends VendorFinanceErrorCode>(
  raw: unknown,
  errorCode: TCode,
): { ok: true; id: string } | { ok: false; code: TCode } {
  if (typeof raw !== "string" || !UUID_REGEX.test(raw)) {
    return { ok: false, code: errorCode };
  }
  return { ok: true, id: raw.toLowerCase() };
}

/**
 * Parses a positive whole-VND decimal string (`"1"` .. `"9223372036854775807"`).
 * Rejects numbers/floats, `"0"`, negatives, leading `+` or `0`, scientific notation, and `bigint` overflow.
 */
export function parsePositiveMinorAmount(
  value: unknown,
):
  | { ok: true; canonical: string; value: bigint }
  | { ok: false; code: "VENDOR_FINANCE_AMOUNT_INVALID" | "VENDOR_FINANCE_AMOUNT_OVERFLOW" } {
  if (typeof value !== "string" || !POSITIVE_DECIMAL_REGEX.test(value)) {
    // Distinguish pure positive integer strings with >= 19 digits that overflow int8.
    if (typeof value === "string" && /^[1-9][0-9]{19,}$/.test(value)) {
      return { ok: false, code: "VENDOR_FINANCE_AMOUNT_OVERFLOW" };
    }
    return { ok: false, code: "VENDOR_FINANCE_AMOUNT_INVALID" };
  }
  const parsed = BigInt(value);
  if (parsed < ONE_BIGINT || parsed > PG_BIGINT_MAX) {
    return { ok: false, code: "VENDOR_FINANCE_AMOUNT_OVERFLOW" };
  }
  return { ok: true, canonical: parsed.toString(), value: parsed };
}

/**
 * Parses a non-negative whole-VND decimal string (`"0"` .. `"9223372036854775807"`)
 * used ONLY by opening balance batch rows where `"0"` is skipped per §4.2.
 */
export function parseNonNegativeMinorAmount(
  value: unknown,
):
  | { ok: true; canonical: string; value: bigint }
  | { ok: false; code: "VENDOR_FINANCE_AMOUNT_INVALID" | "VENDOR_FINANCE_AMOUNT_OVERFLOW" } {
  if (value === "0") {
    return { ok: true, canonical: "0", value: ZERO_BIGINT };
  }
  return parsePositiveMinorAmount(value);
}

/**
 * Parses a signed whole-VND decimal string (`"-9223372036854775808"` .. `"9223372036854775807"`)
 * used for reconciliation `confirmed_balance_minor` and response projections.
 */
export function parseSignedMinorAmount(
  value: unknown,
):
  | { ok: true; canonical: string; value: bigint }
  | { ok: false; code: "VENDOR_FINANCE_AMOUNT_INVALID" | "VENDOR_FINANCE_AMOUNT_OVERFLOW" } {
  if (typeof value !== "string" || value === "-0") {
    return { ok: false, code: "VENDOR_FINANCE_AMOUNT_INVALID" };
  }
  if (!SIGNED_DECIMAL_REGEX.test(value)) {
    if (/^-?[1-9][0-9]{19,}$/.test(value)) {
      return { ok: false, code: "VENDOR_FINANCE_AMOUNT_OVERFLOW" };
    }
    return { ok: false, code: "VENDOR_FINANCE_AMOUNT_INVALID" };
  }
  const parsed = BigInt(value);
  if (parsed < PG_BIGINT_MIN || parsed > PG_BIGINT_MAX) {
    return { ok: false, code: "VENDOR_FINANCE_AMOUNT_OVERFLOW" };
  }
  return { ok: true, canonical: parsed.toString(), value: parsed };
}

export function parseReasonText(
  value: unknown,
): { ok: true; reason: string } | { ok: false; code: "VENDOR_FINANCE_REASON_INVALID" } {
  if (typeof value !== "string") {
    return { ok: false, code: "VENDOR_FINANCE_REASON_INVALID" };
  }
  const trimmed = value.trim();
  if (
    trimmed.length < 1 ||
    trimmed.length > VENDOR_FINANCE_MAX_REASON_LENGTH ||
    FORBIDDEN_TEXT_CONTROL_CHARS.test(trimmed)
  ) {
    return { ok: false, code: "VENDOR_FINANCE_REASON_INVALID" };
  }
  return { ok: true, reason: trimmed };
}

export function parseBusinessCalendarDate(
  value: unknown,
): { ok: true; date: string } | { ok: false; code: "VENDOR_FINANCE_DATE_INVALID" } {
  if (typeof value !== "string" || !isRealCalendarDate(value)) {
    return { ok: false, code: "VENDOR_FINANCE_DATE_INVALID" };
  }
  const year = Number(value.slice(0, 4));
  if (!Number.isInteger(year) || year < 1970 || year > 2999) {
    return { ok: false, code: "VENDOR_FINANCE_DATE_INVALID" };
  }
  return { ok: true, date: value };
}

export function resolveIdempotencyKey(
  headerValue: string | null,
  bodyValue: unknown,
):
  | { ok: true; idempotency_key: string }
  | { ok: false; code: "IDEMPOTENCY_KEY_INVALID" | "IDEMPOTENCY_KEY_MISMATCH" } {
  if (typeof bodyValue !== "string" || !UUID_REGEX.test(bodyValue)) {
    return { ok: false, code: "IDEMPOTENCY_KEY_INVALID" };
  }
  const normalizedBody = bodyValue.toLowerCase();
  if (headerValue !== null) {
    const trimmedHeader = headerValue.trim();
    if (!UUID_REGEX.test(trimmedHeader)) {
      return { ok: false, code: "IDEMPOTENCY_KEY_INVALID" };
    }
    if (trimmedHeader.toLowerCase() !== normalizedBody) {
      return { ok: false, code: "IDEMPOTENCY_KEY_MISMATCH" };
    }
  }
  return { ok: true, idempotency_key: normalizedBody };
}

// -----------------------------------------------------------------------------
// Keyset cursor codec (`GET /api/vendor-finance/vendors/[vendorId]/entries`)
// -----------------------------------------------------------------------------
export type VendorEntriesCursorScope = {
  partner_kind?: VendorFinancePartnerKind;
  project_id?: string | null;
  accountant_ref?: string | null;
  ledger_scope?: VendorFinanceLedgerScope | null;
  contract_type?: VendorFinanceContractType | null;
  month?: string | null;
  period_id?: string | null;
  from_date?: string | null;
  to_date?: string | null;
  due_status?: VendorFinanceDueStatus | null;
};

export function encodeVendorEntriesCursor(input: {
  vendor_id: string;
  before_sequence: number;
  partner_kind?: VendorFinancePartnerKind;
  project_id?: string | null;
  accountant_ref?: string | null;
  ledger_scope?: VendorFinanceLedgerScope | null;
  contract_type?: VendorFinanceContractType | null;
  month?: string | null;
  period_id?: string | null;
  from_date?: string | null;
  to_date?: string | null;
  due_status?: VendorFinanceDueStatus | null;
}): string {
  const isV3 =
    (input.partner_kind !== undefined && input.partner_kind !== "VENDOR") ||
    input.period_id !== undefined && input.period_id !== null ||
    input.from_date !== undefined && input.from_date !== null ||
    input.to_date !== undefined && input.to_date !== null ||
    input.due_status !== undefined && input.due_status !== null;
  const payload = JSON.stringify(
    isV3
      ? {
          v: 3,
          partner_kind: input.partner_kind ?? "VENDOR",
          vendor_id: input.vendor_id,
          before_sequence: input.before_sequence,
          project_id: input.project_id ?? null,
          accountant_ref: input.accountant_ref ? input.accountant_ref.toLowerCase() : null,
          ledger_scope: input.ledger_scope ?? null,
          contract_type: input.contract_type ?? null,
          month: input.month ?? null,
          period_id: input.period_id ?? null,
          from_date: input.from_date ?? null,
          to_date: input.to_date ?? null,
          due_status: input.due_status ?? null,
        }
      : {
          v: 2,
          vendor_id: input.vendor_id,
          before_sequence: input.before_sequence,
          project_id: input.project_id ?? null,
          accountant_ref: input.accountant_ref ? input.accountant_ref.toLowerCase() : null,
          ledger_scope: input.ledger_scope ?? null,
          contract_type: input.contract_type ?? null,
          month: input.month ?? null,
        },
  );
  return Buffer.from(payload, "utf8").toString("base64url");
}

export function decodeVendorEntriesCursor(
  rawCursor: string,
  expectedVendorId: string,
  expectedScope?: VendorEntriesCursorScope,
):
  | { ok: true; before_sequence: number }
  | { ok: false; code: "VENDOR_FINANCE_CURSOR_INVALID" } {
  if (
    typeof rawCursor !== "string" ||
    rawCursor.length < 4 ||
    rawCursor.length > 1024 ||
    !/^[A-Za-z0-9_-]+$/.test(rawCursor)
  ) {
    return { ok: false, code: "VENDOR_FINANCE_CURSOR_INVALID" };
  }
  try {
    const decodedText = Buffer.from(rawCursor, "base64url").toString("utf8");
    const parsed: unknown = JSON.parse(decodedText);
    const expPartnerKind = expectedScope?.partner_kind ?? "VENDOR";
    const expProjectId = expectedScope?.project_id ?? null;
    const expAccountantRef = expectedScope?.accountant_ref
      ? expectedScope.accountant_ref.toLowerCase()
      : null;
    const expLedgerScope = expectedScope?.ledger_scope ?? null;
    const expContractType = expectedScope?.contract_type ?? null;
    const expMonth = expectedScope?.month ?? null;
    const expPeriodId = expectedScope?.period_id ?? null;
    const expFromDate = expectedScope?.from_date ?? null;
    const expToDate = expectedScope?.to_date ?? null;
    const expDueStatus = expectedScope?.due_status ?? null;

    if (!isRecord(parsed)) {
      return { ok: false, code: "VENDOR_FINANCE_CURSOR_INVALID" };
    }
    if (parsed.v === 3) {
      if (
        !exactKeys(parsed, [
          "v",
          "partner_kind",
          "vendor_id",
          "before_sequence",
          "project_id",
          "accountant_ref",
          "ledger_scope",
          "contract_type",
          "month",
          "period_id",
          "from_date",
          "to_date",
          "due_status",
        ]) ||
        parsed.partner_kind !== expPartnerKind ||
        parsed.vendor_id !== expectedVendorId ||
        parsed.project_id !== expProjectId ||
        parsed.accountant_ref !== expAccountantRef ||
        parsed.ledger_scope !== expLedgerScope ||
        parsed.contract_type !== expContractType ||
        parsed.month !== expMonth ||
        parsed.period_id !== expPeriodId ||
        parsed.from_date !== expFromDate ||
        parsed.to_date !== expToDate ||
        parsed.due_status !== expDueStatus ||
        typeof parsed.before_sequence !== "number" ||
        !Number.isSafeInteger(parsed.before_sequence) ||
        parsed.before_sequence < 1
      ) {
        return { ok: false, code: "VENDOR_FINANCE_CURSOR_INVALID" };
      }
      return { ok: true, before_sequence: parsed.before_sequence };
    }

    if (
      !exactKeys(parsed, [
        "v",
        "vendor_id",
        "before_sequence",
        "project_id",
        "accountant_ref",
        "ledger_scope",
        "contract_type",
        "month",
      ]) ||
      parsed.v !== 2 ||
      expPartnerKind !== "VENDOR" ||
      expPeriodId !== null ||
      expFromDate !== null ||
      expToDate !== null ||
      expDueStatus !== null ||
      parsed.vendor_id !== expectedVendorId ||
      parsed.project_id !== expProjectId ||
      parsed.accountant_ref !== expAccountantRef ||
      parsed.ledger_scope !== expLedgerScope ||
      parsed.contract_type !== expContractType ||
      parsed.month !== expMonth ||
      typeof parsed.before_sequence !== "number" ||
      !Number.isSafeInteger(parsed.before_sequence) ||
      parsed.before_sequence < 1
    ) {
      return { ok: false, code: "VENDOR_FINANCE_CURSOR_INVALID" };
    }
    return { ok: true, before_sequence: parsed.before_sequence };
  } catch {
    return { ok: false, code: "VENDOR_FINANCE_CURSOR_INVALID" };
  }
}

export function encodeSharedAdvanceMovementsCursor(input: {
  vendor_id: string;
  before_sequence: number;
  partner_kind?: VendorFinancePartnerKind;
  movement_type?: VendorFinanceSharedAdvanceMovementType | null;
}): string {
  const payload = JSON.stringify(
    input.partner_kind && input.partner_kind !== "VENDOR"
      ? {
          v: 2,
          kind: "shared_advance",
          partner_kind: input.partner_kind,
          vendor_id: input.vendor_id,
          before_sequence: input.before_sequence,
          movement_type: input.movement_type ?? null,
        }
      : {
          v: 1,
          kind: "shared_advance",
          vendor_id: input.vendor_id,
          before_sequence: input.before_sequence,
          movement_type: input.movement_type ?? null,
        },
  );
  return Buffer.from(payload, "utf8").toString("base64url");
}

export function decodeSharedAdvanceMovementsCursor(
  rawCursor: string,
  expectedVendorId: string,
  expectedMovementType?: VendorFinanceSharedAdvanceMovementType | null,
  expectedPartnerKind: VendorFinancePartnerKind = "VENDOR",
):
  | { ok: true; before_sequence: number }
  | { ok: false; code: "VENDOR_FINANCE_CURSOR_INVALID" } {
  if (
    typeof rawCursor !== "string" ||
    rawCursor.length < 4 ||
    rawCursor.length > 768 ||
    !/^[A-Za-z0-9_-]+$/.test(rawCursor)
  ) {
    return { ok: false, code: "VENDOR_FINANCE_CURSOR_INVALID" };
  }
  try {
    const decodedText = Buffer.from(rawCursor, "base64url").toString("utf8");
    const parsed: unknown = JSON.parse(decodedText);
    const expMovType = expectedMovementType ?? null;
    if (!isRecord(parsed)) {
      return { ok: false, code: "VENDOR_FINANCE_CURSOR_INVALID" };
    }
    if (parsed.v === 2) {
      if (
        !exactKeys(parsed, [
          "v",
          "kind",
          "partner_kind",
          "vendor_id",
          "before_sequence",
          "movement_type",
        ]) ||
        parsed.kind !== "shared_advance" ||
        parsed.partner_kind !== expectedPartnerKind ||
        parsed.vendor_id !== expectedVendorId ||
        parsed.movement_type !== expMovType ||
        typeof parsed.before_sequence !== "number" ||
        !Number.isSafeInteger(parsed.before_sequence) ||
        parsed.before_sequence < 1
      ) {
        return { ok: false, code: "VENDOR_FINANCE_CURSOR_INVALID" };
      }
      return { ok: true, before_sequence: parsed.before_sequence };
    }
    if (
      !exactKeys(parsed, [
        "v",
        "kind",
        "vendor_id",
        "before_sequence",
        "movement_type",
      ]) ||
      parsed.v !== 1 ||
      expectedPartnerKind !== "VENDOR" ||
      parsed.kind !== "shared_advance" ||
      parsed.vendor_id !== expectedVendorId ||
      parsed.movement_type !== expMovType ||
      typeof parsed.before_sequence !== "number" ||
      !Number.isSafeInteger(parsed.before_sequence) ||
      parsed.before_sequence < 1
    ) {
      return { ok: false, code: "VENDOR_FINANCE_CURSOR_INVALID" };
    }
    return { ok: true, before_sequence: parsed.before_sequence };
  } catch {
    return { ok: false, code: "VENDOR_FINANCE_CURSOR_INVALID" };
  }
}

// -----------------------------------------------------------------------------
// Query & Mutation Request Parsers
// -----------------------------------------------------------------------------
function parseUniqueAllowedQueryKeys(
  url: URL,
  allowedKeys: readonly string[],
): boolean {
  const allowed = new Set<string>(allowedKeys);
  const seen = new Set<string>();
  for (const key of url.searchParams.keys()) {
    if (!allowed.has(key) || seen.has(key)) {
      return false;
    }
    seen.add(key);
    if (url.searchParams.getAll(key).length > 1) {
      return false;
    }
  }
  return true;
}

function parseOptionalSearchQuery(
  url: URL,
): { ok: true; search: string | null } | { ok: false; code: "VENDOR_FINANCE_SEARCH_INVALID" } {
  const rawSearch = url.searchParams.get("search");
  if (rawSearch === null) return { ok: true, search: null };
  const trimmed = rawSearch.trim();
  if (trimmed.length === 0) return { ok: true, search: null };
  if (
    trimmed.length > VENDOR_FINANCE_MAX_SEARCH_LENGTH ||
    FORBIDDEN_SINGLE_LINE_CONTROL_CHARS.test(trimmed)
  ) {
    return { ok: false, code: "VENDOR_FINANCE_SEARCH_INVALID" };
  }
  return { ok: true, search: trimmed };
}

function parseOptionalProjectQuery(
  url: URL,
): { ok: true; project_id: string | null } | { ok: false; code: "VENDOR_FINANCE_PROJECT_INVALID" } {
  const raw = url.searchParams.get("project_id");
  if (raw === null || raw === "") return { ok: true, project_id: null };
  const parsed = parseProjectIdParam(raw);
  if (!parsed.ok) return parsed;
  return { ok: true, project_id: parsed.project_id };
}

function parseOptionalAccountantRefQuery(
  url: URL,
): { ok: true; accountant_ref: string | null } | { ok: false; code: "VENDOR_FINANCE_QUERY_INVALID" } {
  const raw = url.searchParams.get("accountant_ref");
  if (raw === null || raw === "") return { ok: true, accountant_ref: null };
  if (!UUID_REGEX.test(raw)) {
    return { ok: false, code: "VENDOR_FINANCE_QUERY_INVALID" };
  }
  return { ok: true, accountant_ref: raw.toLowerCase() };
}

function parseOptionalLedgerScopeQuery(
  url: URL,
  allowAll: boolean,
):
  | { ok: true; ledger_scope: VendorFinanceLedgerScope | null; filter: VendorFinanceLedgerScopeFilter }
  | { ok: false; code: "VENDOR_FINANCE_QUERY_INVALID" } {
  const raw = url.searchParams.get("ledger_scope");
  if (raw === null || raw === "") {
    return { ok: true, ledger_scope: null, filter: "all" };
  }
  if (allowAll && raw === "all") {
    return { ok: true, ledger_scope: null, filter: "all" };
  }
  if ((VENDOR_FINANCE_LEDGER_SCOPES as readonly string[]).includes(raw)) {
    const scope = raw as VendorFinanceLedgerScope;
    return { ok: true, ledger_scope: scope, filter: scope };
  }
  return { ok: false, code: "VENDOR_FINANCE_QUERY_INVALID" };
}

function parseOptionalContractTypeFilterQuery(
  url: URL,
):
  | { ok: true; contract_type: VendorFinanceContractTypeFilter }
  | { ok: false; code: "VENDOR_FINANCE_CONTRACT_TYPE_INVALID" } {
  const raw = url.searchParams.get("contract_type");
  if (raw === null || raw === "") {
    return { ok: true, contract_type: "all" };
  }
  if ((VENDOR_FINANCE_CONTRACT_TYPE_FILTERS as readonly string[]).includes(raw)) {
    return { ok: true, contract_type: raw as VendorFinanceContractTypeFilter };
  }
  return { ok: false, code: "VENDOR_FINANCE_CONTRACT_TYPE_INVALID" };
}

function parseOptionalSubLedgerContractTypeQuery(
  url: URL,
):
  | { ok: true; contract_type: VendorFinanceContractType | null }
  | { ok: false; code: "VENDOR_FINANCE_CONTRACT_TYPE_INVALID" } {
  const raw = url.searchParams.get("contract_type");
  if (raw === null || raw === "") {
    return { ok: true, contract_type: null };
  }
  if ((VENDOR_FINANCE_CONTRACT_TYPES as readonly string[]).includes(raw)) {
    return { ok: true, contract_type: raw as VendorFinanceContractType };
  }
  return { ok: false, code: "VENDOR_FINANCE_CONTRACT_TYPE_INVALID" };
}

function parseOptionalSinglePartnerKindValue(
  raw: unknown,
):
  | { ok: true; partner_kind: VendorFinancePartnerKind }
  | { ok: false; code: "VENDOR_FINANCE_PARTNER_KIND_INVALID" } {
  if (raw === undefined || raw === null || raw === "") {
    return { ok: true, partner_kind: "VENDOR" };
  }
  if (typeof raw !== "string") {
    return { ok: false, code: "VENDOR_FINANCE_PARTNER_KIND_INVALID" };
  }
  const upper = raw.trim().toUpperCase();
  if (upper === "VENDOR" || upper === "COLLABORATOR") {
    return { ok: true, partner_kind: upper };
  }
  return { ok: false, code: "VENDOR_FINANCE_PARTNER_KIND_INVALID" };
}

function parseOptionalPartnerKindFilterValue(
  raw: unknown,
):
  | { ok: true; partner_kind: VendorFinancePartnerKindFilter }
  | { ok: false; code: "VENDOR_FINANCE_PARTNER_KIND_INVALID" } {
  if (raw === undefined || raw === null || raw === "") {
    return { ok: true, partner_kind: "ALL" };
  }
  if (typeof raw !== "string") {
    return { ok: false, code: "VENDOR_FINANCE_PARTNER_KIND_INVALID" };
  }
  const upper = raw.trim().toUpperCase();
  if (upper === "ALL" || upper === "VENDOR" || upper === "COLLABORATOR") {
    return { ok: true, partner_kind: upper };
  }
  return { ok: false, code: "VENDOR_FINANCE_PARTNER_KIND_INVALID" };
}

function parseOptionalTaxTypeFilterValue(
  raw: unknown,
):
  | { ok: true; tax_type: VendorFinanceTaxTypeFilter }
  | { ok: false; code: "VENDOR_FINANCE_TAX_TYPE_INVALID" } {
  if (raw === undefined || raw === null || raw === "") {
    return { ok: true, tax_type: "all" };
  }
  if (typeof raw !== "string") {
    return { ok: false, code: "VENDOR_FINANCE_TAX_TYPE_INVALID" };
  }
  const trimmed = raw.trim();
  if (trimmed === "" || trimmed.toLowerCase() === "all") {
    return { ok: true, tax_type: "all" };
  }
  const upper = trimmed.toUpperCase();
  if (upper === "VAT" || upper === "TNCN" || upper === "UNCLASSIFIED") {
    return { ok: true, tax_type: upper };
  }
  return { ok: false, code: "VENDOR_FINANCE_TAX_TYPE_INVALID" };
}

function parseOptionalGroupByValue(
  raw: unknown,
): { ok: true; group_by: VendorFinanceGroupBy } | { ok: false; code: "VENDOR_FINANCE_QUERY_INVALID" } {
  if (raw === undefined || raw === null || raw === "") {
    return { ok: true, group_by: "partner" };
  }
  if (typeof raw !== "string") {
    return { ok: false, code: "VENDOR_FINANCE_QUERY_INVALID" };
  }
  const lower = raw.trim().toLowerCase();
  if (lower === "partner" || lower === "project") {
    return { ok: true, group_by: lower };
  }
  return { ok: false, code: "VENDOR_FINANCE_QUERY_INVALID" };
}

function parseOptionalDueStatusFilterValue(
  raw: unknown,
):
  | { ok: true; due_status: VendorFinanceDueStatus | null }
  | { ok: false; code: "VENDOR_FINANCE_QUERY_INVALID" } {
  if (raw === undefined || raw === null || raw === "") {
    return { ok: true, due_status: null };
  }
  if (typeof raw !== "string") {
    return { ok: false, code: "VENDOR_FINANCE_QUERY_INVALID" };
  }
  const upper = raw.trim().toUpperCase();
  if (upper === "" || upper === "ALL") {
    return { ok: true, due_status: null };
  }
  if ((VENDOR_FINANCE_DUE_STATUSES as readonly string[]).includes(upper)) {
    return { ok: true, due_status: upper as VendorFinanceDueStatus };
  }
  return { ok: false, code: "VENDOR_FINANCE_QUERY_INVALID" };
}

function parseOptionalReferenceDocumentNo(
  raw: unknown,
):
  | { ok: true; reference_document_no: string | null }
  | { ok: false; code: "VENDOR_FINANCE_REFERENCE_DOC_INVALID" } {
  if (raw === undefined || raw === null) {
    return { ok: true, reference_document_no: null };
  }
  if (typeof raw !== "string") {
    return { ok: false, code: "VENDOR_FINANCE_REFERENCE_DOC_INVALID" };
  }
  const trimmed = raw.trim();
  if (trimmed === "") {
    return { ok: true, reference_document_no: null };
  }
  if (trimmed.length > 128 || FORBIDDEN_TEXT_CONTROL_CHARS.test(trimmed)) {
    return { ok: false, code: "VENDOR_FINANCE_REFERENCE_DOC_INVALID" };
  }
  return { ok: true, reference_document_no: trimmed };
}

function parsePeriodWindowQueryParams(url: URL):
  | {
      ok: true;
      month: string | null;
      period_id: string | null;
      from_date: string | null;
      to_date: string | null;
    }
  | { ok: false; code: "VENDOR_FINANCE_QUERY_INVALID" | "VENDOR_FINANCE_DATE_INVALID" } {
  let month: string | null = null;
  const rawMonth = url.searchParams.get("month");
  if (rawMonth !== null && rawMonth !== "") {
    const parsedMonth = parseCalendarMonthParam(rawMonth);
    if (!parsedMonth.ok) return parsedMonth;
    month = parsedMonth.month;
  }

  let period_id: string | null = null;
  const rawPeriodId = url.searchParams.get("period_id");
  if (rawPeriodId !== null && rawPeriodId !== "") {
    if (!UUID_REGEX.test(rawPeriodId)) {
      return { ok: false, code: "VENDOR_FINANCE_QUERY_INVALID" };
    }
    period_id = rawPeriodId.toLowerCase();
  }

  let from_date: string | null = null;
  const rawFromDate = url.searchParams.get("from_date");
  if (rawFromDate !== null && rawFromDate !== "") {
    const parsedFrom = parseBusinessCalendarDate(rawFromDate);
    if (!parsedFrom.ok) return parsedFrom;
    from_date = parsedFrom.date;
  }

  let to_date: string | null = null;
  const rawToDate = url.searchParams.get("to_date");
  if (rawToDate !== null && rawToDate !== "") {
    const parsedTo = parseBusinessCalendarDate(rawToDate);
    if (!parsedTo.ok) return parsedTo;
    to_date = parsedTo.date;
  }

  if (period_id !== null && (month !== null || from_date !== null || to_date !== null)) {
    return { ok: false, code: "VENDOR_FINANCE_DATE_INVALID" };
  }
  if ((from_date !== null) !== (to_date !== null)) {
    return { ok: false, code: "VENDOR_FINANCE_DATE_INVALID" };
  }
  if (month !== null && (from_date !== null || to_date !== null)) {
    return { ok: false, code: "VENDOR_FINANCE_DATE_INVALID" };
  }
  if (from_date !== null && to_date !== null && to_date < from_date) {
    return { ok: false, code: "VENDOR_FINANCE_DATE_INVALID" };
  }

  return { ok: true, month, period_id, from_date, to_date };
}

export type ListVendorFinanceVendorsQuery = {
  search: string | null;
  active: VendorFinanceActiveFilter;
  balance_filter: VendorFinanceBalanceFilter;
  project_id: string | null;
  accountant_ref: string | null;
  ledger_scope: VendorFinanceLedgerScope | null;
  contract_type: VendorFinanceContractTypeFilter;
  partner_kind: VendorFinancePartnerKindFilter;
  tax_type: VendorFinanceTaxTypeFilter;
  group_by: VendorFinanceGroupBy;
  overdue_only: boolean;
  page: number;
  page_size: number;
  period_mode?: VendorFinanceListPeriodMode;
  period_id?: string | null;
  month?: string | null;
  from_date?: string | null;
  to_date?: string | null;
};

const LIST_VENDORS_QUERY_KEYS = [
  "search",
  "active",
  "balance_filter",
  "project_id",
  "accountant_ref",
  "ledger_scope",
  "contract_type",
  "partner_kind",
  "tax_type",
  "group_by",
  "overdue_only",
  "page",
  "page_size",
  "period_mode",
  "period_id",
  "month",
  "from_date",
  "to_date",
] as const;

function parseOptionalListPeriodQueryParams(url: URL):
  | {
      ok: true;
      hasPeriodFilter: boolean;
      period_mode?: VendorFinanceListPeriodMode;
      period_id: string | null;
      month: string | null;
      from_date: string | null;
      to_date: string | null;
    }
  | { ok: false; code: "VENDOR_FINANCE_QUERY_INVALID" | "VENDOR_FINANCE_DATE_INVALID" } {
  const windowRes = parsePeriodWindowQueryParams(url);
  if (!windowRes.ok) return windowRes;

  const rawMode = url.searchParams.get("period_mode");
  let explicitMode: VendorFinanceListPeriodMode | undefined;
  if (rawMode !== null && rawMode !== "") {
    const normalized = rawMode.trim().toLowerCase();
    if (!(VENDOR_FINANCE_LIST_PERIOD_MODES as readonly string[]).includes(normalized)) {
      return { ok: false, code: "VENDOR_FINANCE_QUERY_INVALID" };
    }
    explicitMode = normalized as VendorFinanceListPeriodMode;
  }

  const { period_id, month, from_date, to_date } = windowRes;
  const hasWindowArg =
    period_id !== null || month !== null || from_date !== null || to_date !== null;

  if (explicitMode === "all" || explicitMode === "current") {
    if (hasWindowArg) {
      return { ok: false, code: "VENDOR_FINANCE_DATE_INVALID" };
    }
    return {
      ok: true,
      hasPeriodFilter: true,
      period_mode: explicitMode,
      period_id: null,
      month: null,
      from_date: null,
      to_date: null,
    };
  }
  if (explicitMode === "period") {
    if (period_id === null) {
      return { ok: false, code: "VENDOR_FINANCE_DATE_INVALID" };
    }
    return {
      ok: true,
      hasPeriodFilter: true,
      period_mode: "period",
      period_id,
      month: null,
      from_date: null,
      to_date: null,
    };
  }
  if (explicitMode === "month") {
    if (month === null) {
      return { ok: false, code: "VENDOR_FINANCE_DATE_INVALID" };
    }
    return {
      ok: true,
      hasPeriodFilter: true,
      period_mode: "month",
      period_id: null,
      month,
      from_date: null,
      to_date: null,
    };
  }
  if (explicitMode === "custom") {
    if (from_date === null || to_date === null) {
      return { ok: false, code: "VENDOR_FINANCE_DATE_INVALID" };
    }
    return {
      ok: true,
      hasPeriodFilter: true,
      period_mode: "custom",
      period_id: null,
      month: null,
      from_date,
      to_date,
    };
  }

  if (!hasWindowArg) {
    return {
      ok: true,
      hasPeriodFilter: false,
      period_id: null,
      month: null,
      from_date: null,
      to_date: null,
    };
  }

  const inferredMode: VendorFinanceListPeriodMode =
    period_id !== null ? "period" : month !== null ? "month" : "custom";
  return {
    ok: true,
    hasPeriodFilter: true,
    period_mode: inferredMode,
    period_id,
    month,
    from_date,
    to_date,
  };
}

function parseBoundedIntParam(
  raw: string | null,
  defaultValue: number,
  min: number,
  max: number,
): number | null {
  if (raw === null) return defaultValue;
  if (!/^[1-9][0-9]{0,5}$/.test(raw)) return null;
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) return null;
  return parsed;
}

export function parseListVendorFinanceVendorsQuery(
  url: URL,
):
  | { ok: true; value: ListVendorFinanceVendorsQuery }
  | {
      ok: false;
      code:
        | "VENDOR_FINANCE_QUERY_INVALID"
        | "VENDOR_FINANCE_SEARCH_INVALID"
        | "VENDOR_FINANCE_PROJECT_INVALID"
        | "VENDOR_FINANCE_CONTRACT_TYPE_INVALID"
        | "VENDOR_FINANCE_PARTNER_KIND_INVALID"
        | "VENDOR_FINANCE_TAX_TYPE_INVALID"
        | "VENDOR_FINANCE_DATE_INVALID";
    } {
  if (!parseUniqueAllowedQueryKeys(url, LIST_VENDORS_QUERY_KEYS)) {
    return { ok: false, code: "VENDOR_FINANCE_QUERY_INVALID" };
  }

  const searchRes = parseOptionalSearchQuery(url);
  if (!searchRes.ok) return searchRes;

  const rawActive = url.searchParams.get("active") ?? "all";
  if (rawActive !== "all" && rawActive !== "active" && rawActive !== "inactive") {
    return { ok: false, code: "VENDOR_FINANCE_QUERY_INVALID" };
  }

  const rawBalance = url.searchParams.get("balance_filter") ?? "all";
  const balanceFilter = balanceFilterVal(rawBalance);
  if (balanceFilter === null) {
    return { ok: false, code: "VENDOR_FINANCE_QUERY_INVALID" };
  }

  const projectRes = parseOptionalProjectQuery(url);
  if (!projectRes.ok) return projectRes;

  const accountantRes = parseOptionalAccountantRefQuery(url);
  if (!accountantRes.ok) return accountantRes;

  const scopeRes = parseOptionalLedgerScopeQuery(url, true);
  if (!scopeRes.ok) return scopeRes;

  const contractTypeRes = parseOptionalContractTypeFilterQuery(url);
  if (!contractTypeRes.ok) return contractTypeRes;

  const partnerKindRes = parseOptionalPartnerKindFilterValue(url.searchParams.get("partner_kind"));
  if (!partnerKindRes.ok) return partnerKindRes;

  const taxTypeRes = parseOptionalTaxTypeFilterValue(url.searchParams.get("tax_type"));
  if (!taxTypeRes.ok) return taxTypeRes;

  const groupByRes = parseOptionalGroupByValue(url.searchParams.get("group_by"));
  if (!groupByRes.ok) return groupByRes;

  const overdueOnly = parseOptionalBoolQuery(url.searchParams.get("overdue_only"), false);
  if (overdueOnly === null) {
    return { ok: false, code: "VENDOR_FINANCE_QUERY_INVALID" };
  }

  const page = parseBoundedIntParam(url.searchParams.get("page"), 1, 1, 1000);
  const pageSize = parseBoundedIntParam(url.searchParams.get("page_size"), 25, 1, 100);
  if (page === null || pageSize === null) {
    return { ok: false, code: "VENDOR_FINANCE_QUERY_INVALID" };
  }

  const periodRes = parseOptionalListPeriodQueryParams(url);
  if (!periodRes.ok) return periodRes;

  return {
    ok: true,
    value: {
      search: searchRes.search,
      active: rawActive,
      balance_filter: balanceFilter,
      project_id: projectRes.project_id,
      accountant_ref: accountantRes.accountant_ref,
      ledger_scope: scopeRes.ledger_scope,
      contract_type: contractTypeRes.contract_type,
      partner_kind: partnerKindRes.partner_kind,
      tax_type: taxTypeRes.tax_type,
      group_by: groupByRes.group_by,
      overdue_only: overdueOnly,
      page,
      page_size: pageSize,
      ...(periodRes.hasPeriodFilter
        ? {
            period_mode: periodRes.period_mode,
            period_id: periodRes.period_id,
            month: periodRes.month,
            from_date: periodRes.from_date,
            to_date: periodRes.to_date,
          }
        : {}),
    },
  };
}

export type ExportVendorFinanceVendorsQuery = {
  search: string | null;
  active: VendorFinanceActiveFilter;
  balance_filter: VendorFinanceBalanceFilter;
  project_id: string | null;
  accountant_ref: string | null;
  ledger_scope: VendorFinanceLedgerScope | null;
  contract_type: VendorFinanceContractTypeFilter;
  partner_kind: VendorFinancePartnerKindFilter;
  tax_type: VendorFinanceTaxTypeFilter;
  group_by?: VendorFinanceGroupBy;
  overdue_only: boolean;
  include_tax?: boolean;
  period_mode?: VendorFinanceListPeriodMode;
  period_id?: string | null;
  month?: string | null;
  from_date?: string | null;
  to_date?: string | null;
};

const EXPORT_VENDORS_QUERY_KEYS = [
  "search",
  "active",
  "balance_filter",
  "project_id",
  "accountant_ref",
  "ledger_scope",
  "contract_type",
  "partner_kind",
  "tax_type",
  "group_by",
  "overdue_only",
  "include_tax",
  "period_mode",
  "period_id",
  "month",
  "from_date",
  "to_date",
] as const;

export function parseExportVendorFinanceVendorsQuery(
  url: URL,
):
  | { ok: true; value: ExportVendorFinanceVendorsQuery }
  | {
      ok: false;
      code:
        | "VENDOR_FINANCE_QUERY_INVALID"
        | "VENDOR_FINANCE_SEARCH_INVALID"
        | "VENDOR_FINANCE_PROJECT_INVALID"
        | "VENDOR_FINANCE_CONTRACT_TYPE_INVALID"
        | "VENDOR_FINANCE_PARTNER_KIND_INVALID"
        | "VENDOR_FINANCE_TAX_TYPE_INVALID"
        | "VENDOR_FINANCE_DATE_INVALID";
    } {
  if (!parseUniqueAllowedQueryKeys(url, EXPORT_VENDORS_QUERY_KEYS)) {
    return { ok: false, code: "VENDOR_FINANCE_QUERY_INVALID" };
  }

  const searchRes = parseOptionalSearchQuery(url);
  if (!searchRes.ok) return searchRes;

  const rawActive = url.searchParams.get("active") ?? "all";
  if (rawActive !== "all" && rawActive !== "active" && rawActive !== "inactive") {
    return { ok: false, code: "VENDOR_FINANCE_QUERY_INVALID" };
  }

  const rawBalance = url.searchParams.get("balance_filter") ?? "all";
  const balanceFilter = balanceFilterVal(rawBalance);
  if (balanceFilter === null) {
    return { ok: false, code: "VENDOR_FINANCE_QUERY_INVALID" };
  }

  const projectRes = parseOptionalProjectQuery(url);
  if (!projectRes.ok) return projectRes;

  const accountantRes = parseOptionalAccountantRefQuery(url);
  if (!accountantRes.ok) return accountantRes;

  const scopeRes = parseOptionalLedgerScopeQuery(url, true);
  if (!scopeRes.ok) return scopeRes;

  const contractTypeRes = parseOptionalContractTypeFilterQuery(url);
  if (!contractTypeRes.ok) return contractTypeRes;

  const partnerKindRes = parseOptionalPartnerKindFilterValue(url.searchParams.get("partner_kind"));
  if (!partnerKindRes.ok) return partnerKindRes;

  const taxTypeRes = parseOptionalTaxTypeFilterValue(url.searchParams.get("tax_type"));
  if (!taxTypeRes.ok) return taxTypeRes;

  const rawGroupBy = url.searchParams.get("group_by");
  const hasGroupBy = rawGroupBy !== null && rawGroupBy !== "";
  const groupByRes = parseOptionalGroupByValue(rawGroupBy);
  if (!groupByRes.ok) return groupByRes;

  const overdueOnly = parseOptionalBoolQuery(url.searchParams.get("overdue_only"), false);
  if (overdueOnly === null) {
    return { ok: false, code: "VENDOR_FINANCE_QUERY_INVALID" };
  }

  const rawIncludeTax = url.searchParams.get("include_tax");
  const hasIncludeTax = rawIncludeTax !== null && rawIncludeTax !== "";
  let includeTax = true;
  if (hasIncludeTax) {
    if (rawIncludeTax === "true" || rawIncludeTax === "1") includeTax = true;
    else if (rawIncludeTax === "false" || rawIncludeTax === "0") includeTax = false;
    else return { ok: false, code: "VENDOR_FINANCE_QUERY_INVALID" };
  }

  const periodRes = parseOptionalListPeriodQueryParams(url);
  if (!periodRes.ok) return periodRes;

  return {
    ok: true,
    value: {
      search: searchRes.search,
      active: rawActive,
      balance_filter: balanceFilter,
      project_id: projectRes.project_id,
      accountant_ref: accountantRes.accountant_ref,
      ledger_scope: scopeRes.ledger_scope,
      contract_type: contractTypeRes.contract_type,
      partner_kind: partnerKindRes.partner_kind,
      tax_type: taxTypeRes.tax_type,
      ...(hasGroupBy ? { group_by: groupByRes.group_by } : {}),
      overdue_only: overdueOnly,
      ...(hasIncludeTax ? { include_tax: includeTax } : {}),
      ...(periodRes.hasPeriodFilter
        ? {
            period_mode: periodRes.period_mode,
            period_id: periodRes.period_id,
            month: periodRes.month,
            from_date: periodRes.from_date,
            to_date: periodRes.to_date,
          }
        : {}),
    },
  };
}

export function parseExportVendorFinanceVendorsBody(
  body: unknown,
):
  | { ok: true; value: ExportVendorFinanceVendorsQuery }
  | {
      ok: false;
      code:
        | "CLIENT_AUTHORITY_FIELD_FORBIDDEN"
        | "VENDOR_FINANCE_PAYLOAD_INVALID"
        | "VENDOR_FINANCE_QUERY_INVALID"
        | "VENDOR_FINANCE_SEARCH_INVALID"
        | "VENDOR_FINANCE_PROJECT_INVALID"
        | "VENDOR_FINANCE_CONTRACT_TYPE_INVALID"
        | "VENDOR_FINANCE_PARTNER_KIND_INVALID"
        | "VENDOR_FINANCE_TAX_TYPE_INVALID"
        | "VENDOR_FINANCE_DATE_INVALID";
    } {
  const forbidden = checkForbiddenVendorFinanceClientFields(body);
  if (!forbidden.ok) return forbidden;
  if (!isRecord(body) || !allowedKeysOnly(body, EXPORT_VENDORS_QUERY_KEYS)) {
    return { ok: false, code: "VENDOR_FINANCE_PAYLOAD_INVALID" };
  }

  let search: string | null = null;
  if (body.search !== undefined && body.search !== null) {
    if (typeof body.search !== "string") {
      return { ok: false, code: "VENDOR_FINANCE_SEARCH_INVALID" };
    }
    const trimmed = body.search.trim();
    if (trimmed.length > 0) {
      if (
        trimmed.length > VENDOR_FINANCE_MAX_SEARCH_LENGTH ||
        FORBIDDEN_SINGLE_LINE_CONTROL_CHARS.test(trimmed)
      ) {
        return { ok: false, code: "VENDOR_FINANCE_SEARCH_INVALID" };
      }
      search = trimmed;
    }
  }

  const rawActive = body.active ?? "all";
  if (rawActive !== "all" && rawActive !== "active" && rawActive !== "inactive") {
    return { ok: false, code: "VENDOR_FINANCE_QUERY_INVALID" };
  }

  const rawBalance = body.balance_filter ?? "all";
  const balanceFilter = balanceFilterVal(rawBalance);
  if (balanceFilter === null) {
    return { ok: false, code: "VENDOR_FINANCE_QUERY_INVALID" };
  }

  let projectId: string | null = null;
  if (body.project_id !== undefined && body.project_id !== null && body.project_id !== "") {
    const parsedProject = parseProjectIdParam(body.project_id);
    if (!parsedProject.ok) return parsedProject;
    projectId = parsedProject.project_id;
  }

  let accountantRef: string | null = null;
  if (
    body.accountant_ref !== undefined &&
    body.accountant_ref !== null &&
    body.accountant_ref !== ""
  ) {
    if (typeof body.accountant_ref !== "string" || !UUID_REGEX.test(body.accountant_ref)) {
      return { ok: false, code: "VENDOR_FINANCE_QUERY_INVALID" };
    }
    accountantRef = body.accountant_ref.toLowerCase();
  }

  let ledgerScope: VendorFinanceLedgerScope | null = null;
  if (
    body.ledger_scope !== undefined &&
    body.ledger_scope !== null &&
    body.ledger_scope !== "" &&
    body.ledger_scope !== "all"
  ) {
    if (
      typeof body.ledger_scope !== "string" ||
      !(VENDOR_FINANCE_LEDGER_SCOPES as readonly string[]).includes(body.ledger_scope)
    ) {
      return { ok: false, code: "VENDOR_FINANCE_QUERY_INVALID" };
    }
    ledgerScope = body.ledger_scope as VendorFinanceLedgerScope;
  }

  let contractType: VendorFinanceContractTypeFilter = "all";
  if (
    body.contract_type !== undefined &&
    body.contract_type !== null &&
    body.contract_type !== ""
  ) {
    if (
      typeof body.contract_type !== "string" ||
      !(VENDOR_FINANCE_CONTRACT_TYPE_FILTERS as readonly string[]).includes(
        body.contract_type,
      )
    ) {
      return { ok: false, code: "VENDOR_FINANCE_CONTRACT_TYPE_INVALID" };
    }
    contractType = body.contract_type as VendorFinanceContractTypeFilter;
  }

  const partnerKindRes = parseOptionalPartnerKindFilterValue(body.partner_kind);
  if (!partnerKindRes.ok) return partnerKindRes;

  const taxTypeRes = parseOptionalTaxTypeFilterValue(body.tax_type);
  if (!taxTypeRes.ok) return taxTypeRes;

  const hasGroupBy = body.group_by !== undefined && body.group_by !== null && body.group_by !== "";
  const groupByRes = parseOptionalGroupByValue(body.group_by);
  if (!groupByRes.ok) return groupByRes;

  let overdueOnly = false;
  if (body.overdue_only !== undefined && body.overdue_only !== null) {
    if (typeof body.overdue_only !== "boolean") {
      return { ok: false, code: "VENDOR_FINANCE_QUERY_INVALID" };
    }
    overdueOnly = body.overdue_only;
  }

  const hasIncludeTax = body.include_tax !== undefined && body.include_tax !== null;
  let includeTax = true;
  if (hasIncludeTax) {
    if (typeof body.include_tax !== "boolean") {
      return { ok: false, code: "VENDOR_FINANCE_QUERY_INVALID" };
    }
    includeTax = body.include_tax;
  }

  const synthUrl = new URL("https://bi.local/export");
  for (const key of ["period_mode", "period_id", "month", "from_date", "to_date"] as const) {
    const rawVal = body[key];
    if (rawVal !== undefined && rawVal !== null && rawVal !== "") {
      if (typeof rawVal !== "string") {
        return { ok: false, code: "VENDOR_FINANCE_QUERY_INVALID" };
      }
      synthUrl.searchParams.set(key, rawVal);
    }
  }
  const periodRes = parseOptionalListPeriodQueryParams(synthUrl);
  if (!periodRes.ok) return periodRes;

  return {
    ok: true,
    value: {
      search,
      active: rawActive,
      balance_filter: balanceFilter,
      project_id: projectId,
      accountant_ref: accountantRef,
      ledger_scope: ledgerScope,
      contract_type: contractType,
      partner_kind: partnerKindRes.partner_kind,
      tax_type: taxTypeRes.tax_type,
      ...(hasGroupBy ? { group_by: groupByRes.group_by } : {}),
      overdue_only: overdueOnly,
      ...(hasIncludeTax ? { include_tax: includeTax } : {}),
      ...(periodRes.hasPeriodFilter
        ? {
            period_mode: periodRes.period_mode,
            period_id: periodRes.period_id,
            month: periodRes.month,
            from_date: periodRes.from_date,
            to_date: periodRes.to_date,
          }
        : {}),
    },
  };
}

export function parseNoQueryParams(
  url: URL,
): { ok: true } | { ok: false; code: "VENDOR_FINANCE_QUERY_INVALID" } {
  for (const _key of url.searchParams.keys()) {
    return { ok: false, code: "VENDOR_FINANCE_QUERY_INVALID" };
  }
  return { ok: true };
}

export type GetVendorFinanceVendorDetailQuery = {
  partner_kind: VendorFinancePartnerKind;
  project_id: string | null;
  accountant_ref: string | null;
  ledger_scope: VendorFinanceLedgerScope | null;
  contract_type: VendorFinanceContractType | null;
};

export function parseGetVendorFinanceVendorDetailQuery(
  url: URL,
):
  | { ok: true; value: GetVendorFinanceVendorDetailQuery }
  | {
      ok: false;
      code:
        | "VENDOR_FINANCE_QUERY_INVALID"
        | "VENDOR_FINANCE_PROJECT_INVALID"
        | "VENDOR_FINANCE_CONTRACT_TYPE_INVALID"
        | "VENDOR_FINANCE_PARTNER_KIND_INVALID";
    } {
  if (
    !parseUniqueAllowedQueryKeys(url, [
      "partner_kind",
      "project_id",
      "accountant_ref",
      "ledger_scope",
      "contract_type",
    ])
  ) {
    return { ok: false, code: "VENDOR_FINANCE_QUERY_INVALID" };
  }
  const partnerKindRes = parseOptionalSinglePartnerKindValue(url.searchParams.get("partner_kind"));
  if (!partnerKindRes.ok) return partnerKindRes;
  const projectRes = parseOptionalProjectQuery(url);
  if (!projectRes.ok) return projectRes;
  const accountantRes = parseOptionalAccountantRefQuery(url);
  if (!accountantRes.ok) return accountantRes;
  const scopeRes = parseOptionalLedgerScopeQuery(url, false);
  if (!scopeRes.ok) return scopeRes;
  const contractTypeRes = parseOptionalSubLedgerContractTypeQuery(url);
  if (!contractTypeRes.ok) return contractTypeRes;
  if (
    scopeRes.ledger_scope === "LEGACY_UNALLOCATED" &&
    (projectRes.project_id !== null ||
      accountantRes.accountant_ref !== null ||
      (contractTypeRes.contract_type !== null &&
        contractTypeRes.contract_type !== "UNCLASSIFIED"))
  ) {
    return { ok: false, code: "VENDOR_FINANCE_QUERY_INVALID" };
  }
  return {
    ok: true,
    value: {
      partner_kind: partnerKindRes.partner_kind,
      project_id: projectRes.project_id,
      accountant_ref: accountantRes.accountant_ref,
      ledger_scope: scopeRes.ledger_scope,
      contract_type: contractTypeRes.contract_type,
    },
  };
}

export type ListVendorFinanceEntriesQuery = {
  partner_kind: VendorFinancePartnerKind;
  before_sequence: number | null;
  entry_type: VendorFinanceEntryType | null;
  page_size: number;
  project_id: string | null;
  accountant_ref: string | null;
  ledger_scope: VendorFinanceLedgerScope | null;
  contract_type: VendorFinanceContractType | null;
  month: string | null;
  period_id: string | null;
  from_date: string | null;
  to_date: string | null;
  due_status: VendorFinanceDueStatus | null;
};

export function parseListVendorFinanceEntriesQuery(
  url: URL,
  vendorId: string,
):
  | { ok: true; value: ListVendorFinanceEntriesQuery }
  | {
      ok: false;
      code:
        | "VENDOR_FINANCE_QUERY_INVALID"
        | "VENDOR_FINANCE_CURSOR_INVALID"
        | "VENDOR_FINANCE_ENTRY_TYPE_INVALID"
        | "VENDOR_FINANCE_PROJECT_INVALID"
        | "VENDOR_FINANCE_CONTRACT_TYPE_INVALID"
        | "VENDOR_FINANCE_PARTNER_KIND_INVALID"
        | "VENDOR_FINANCE_DATE_INVALID";
    } {
  if (
    !parseUniqueAllowedQueryKeys(url, [
      "partner_kind",
      "cursor",
      "entry_type",
      "page_size",
      "project_id",
      "accountant_ref",
      "ledger_scope",
      "contract_type",
      "month",
      "period_id",
      "from_date",
      "to_date",
      "due_status",
    ])
  ) {
    return { ok: false, code: "VENDOR_FINANCE_QUERY_INVALID" };
  }

  const partnerKindRes = parseOptionalSinglePartnerKindValue(url.searchParams.get("partner_kind"));
  if (!partnerKindRes.ok) return partnerKindRes;
  const projectRes = parseOptionalProjectQuery(url);
  if (!projectRes.ok) return projectRes;
  const accountantRes = parseOptionalAccountantRefQuery(url);
  if (!accountantRes.ok) return accountantRes;
  const scopeRes = parseOptionalLedgerScopeQuery(url, false);
  if (!scopeRes.ok) return scopeRes;
  const contractTypeRes = parseOptionalSubLedgerContractTypeQuery(url);
  if (!contractTypeRes.ok) return contractTypeRes;
  if (
    scopeRes.ledger_scope === "LEGACY_UNALLOCATED" &&
    (projectRes.project_id !== null ||
      accountantRes.accountant_ref !== null ||
      (contractTypeRes.contract_type !== null &&
        contractTypeRes.contract_type !== "UNCLASSIFIED"))
  ) {
    return { ok: false, code: "VENDOR_FINANCE_QUERY_INVALID" };
  }

  const windowRes = parsePeriodWindowQueryParams(url);
  if (!windowRes.ok) return windowRes;

  const dueStatusRes = parseOptionalDueStatusFilterValue(url.searchParams.get("due_status"));
  if (!dueStatusRes.ok) return dueStatusRes;

  let beforeSequence: number | null = null;
  const rawCursor = url.searchParams.get("cursor");
  if (rawCursor !== null && rawCursor !== "") {
    const decoded = decodeVendorEntriesCursor(rawCursor, vendorId, {
      partner_kind: partnerKindRes.partner_kind,
      project_id: projectRes.project_id,
      accountant_ref: accountantRes.accountant_ref,
      ledger_scope: scopeRes.ledger_scope,
      contract_type: contractTypeRes.contract_type,
      month: windowRes.month,
      period_id: windowRes.period_id,
      from_date: windowRes.from_date,
      to_date: windowRes.to_date,
      due_status: dueStatusRes.due_status,
    });
    if (!decoded.ok) return decoded;
    beforeSequence = decoded.before_sequence;
  }

  let entryType: VendorFinanceEntryType | null = null;
  const rawEntryType = url.searchParams.get("entry_type");
  if (rawEntryType !== null && rawEntryType !== "") {
    if (!(VENDOR_FINANCE_ENTRY_TYPES as readonly string[]).includes(rawEntryType)) {
      return { ok: false, code: "VENDOR_FINANCE_ENTRY_TYPE_INVALID" };
    }
    entryType = rawEntryType as VendorFinanceEntryType;
  }

  const pageSize = parseBoundedIntParam(url.searchParams.get("page_size"), 25, 1, 100);
  if (pageSize === null) {
    return { ok: false, code: "VENDOR_FINANCE_QUERY_INVALID" };
  }

  return {
    ok: true,
    value: {
      partner_kind: partnerKindRes.partner_kind,
      before_sequence: beforeSequence,
      entry_type: entryType,
      page_size: pageSize,
      project_id: projectRes.project_id,
      accountant_ref: accountantRes.accountant_ref,
      ledger_scope: scopeRes.ledger_scope,
      contract_type: contractTypeRes.contract_type,
      month: windowRes.month,
      period_id: windowRes.period_id,
      from_date: windowRes.from_date,
      to_date: windowRes.to_date,
      due_status: dueStatusRes.due_status,
    },
  };
}

export type ListSharedAdvanceMovementsQuery = {
  partner_kind: VendorFinancePartnerKind;
  before_sequence: number | null;
  movement_type: VendorFinanceSharedAdvanceMovementType | null;
  page_size: number;
};

export function parseListSharedAdvanceMovementsQuery(
  url: URL,
  vendorId: string,
):
  | { ok: true; value: ListSharedAdvanceMovementsQuery }
  | {
      ok: false;
      code:
        | "VENDOR_FINANCE_QUERY_INVALID"
        | "VENDOR_FINANCE_CURSOR_INVALID"
        | "VENDOR_FINANCE_SHARED_ADVANCE_MOVEMENT_INVALID"
        | "VENDOR_FINANCE_PARTNER_KIND_INVALID";
    } {
  if (!parseUniqueAllowedQueryKeys(url, ["partner_kind", "cursor", "movement_type", "page_size"])) {
    return { ok: false, code: "VENDOR_FINANCE_QUERY_INVALID" };
  }

  const partnerKindRes = parseOptionalSinglePartnerKindValue(url.searchParams.get("partner_kind"));
  if (!partnerKindRes.ok) return partnerKindRes;

  let movementType: VendorFinanceSharedAdvanceMovementType | null = null;
  const rawMovementType = url.searchParams.get("movement_type");
  if (rawMovementType !== null && rawMovementType !== "") {
    if (
      !(VENDOR_FINANCE_SHARED_ADVANCE_MOVEMENT_TYPES as readonly string[]).includes(
        rawMovementType,
      )
    ) {
      return { ok: false, code: "VENDOR_FINANCE_SHARED_ADVANCE_MOVEMENT_INVALID" };
    }
    movementType = rawMovementType as VendorFinanceSharedAdvanceMovementType;
  }

  let beforeSequence: number | null = null;
  const rawCursor = url.searchParams.get("cursor");
  if (rawCursor !== null && rawCursor !== "") {
    const decoded = decodeSharedAdvanceMovementsCursor(
      rawCursor,
      vendorId,
      movementType,
      partnerKindRes.partner_kind,
    );
    if (!decoded.ok) return decoded;
    beforeSequence = decoded.before_sequence;
  }

  const pageSize = parseBoundedIntParam(url.searchParams.get("page_size"), 25, 1, 100);
  if (pageSize === null) {
    return { ok: false, code: "VENDOR_FINANCE_QUERY_INVALID" };
  }

  return {
    ok: true,
    value: {
      partner_kind: partnerKindRes.partner_kind,
      before_sequence: beforeSequence,
      movement_type: movementType,
      page_size: pageSize,
    },
  };
}

export type ListVendorReconciliationsQuery = {
  partner_kind: VendorFinancePartnerKind;
  page: number;
  page_size: number;
  project_id: string | null;
  accountant_ref: string | null;
  ledger_scope: VendorFinanceLedgerScope | null;
  contract_type: VendorFinanceContractType | null;
};

export function parseListVendorReconciliationsQuery(
  url: URL,
):
  | { ok: true; value: ListVendorReconciliationsQuery }
  | {
      ok: false;
      code:
        | "VENDOR_FINANCE_QUERY_INVALID"
        | "VENDOR_FINANCE_PROJECT_INVALID"
        | "VENDOR_FINANCE_CONTRACT_TYPE_INVALID"
        | "VENDOR_FINANCE_PARTNER_KIND_INVALID";
    } {
  if (
    !parseUniqueAllowedQueryKeys(url, [
      "partner_kind",
      "page",
      "page_size",
      "project_id",
      "accountant_ref",
      "ledger_scope",
      "contract_type",
    ])
  ) {
    return { ok: false, code: "VENDOR_FINANCE_QUERY_INVALID" };
  }
  const partnerKindRes = parseOptionalSinglePartnerKindValue(url.searchParams.get("partner_kind"));
  if (!partnerKindRes.ok) return partnerKindRes;
  const projectRes = parseOptionalProjectQuery(url);
  if (!projectRes.ok) return projectRes;
  const accountantRes = parseOptionalAccountantRefQuery(url);
  if (!accountantRes.ok) return accountantRes;
  const scopeRes = parseOptionalLedgerScopeQuery(url, false);
  if (!scopeRes.ok) return scopeRes;
  const contractTypeRes = parseOptionalSubLedgerContractTypeQuery(url);
  if (!contractTypeRes.ok) return contractTypeRes;
  if (
    scopeRes.ledger_scope === "LEGACY_UNALLOCATED" &&
    (projectRes.project_id !== null ||
      accountantRes.accountant_ref !== null ||
      (contractTypeRes.contract_type !== null &&
        contractTypeRes.contract_type !== "UNCLASSIFIED"))
  ) {
    return { ok: false, code: "VENDOR_FINANCE_QUERY_INVALID" };
  }
  const page = parseBoundedIntParam(url.searchParams.get("page"), 1, 1, 1000);
  const pageSize = parseBoundedIntParam(url.searchParams.get("page_size"), 25, 1, 100);
  if (page === null || pageSize === null) {
    return { ok: false, code: "VENDOR_FINANCE_QUERY_INVALID" };
  }
  return {
    ok: true,
    value: {
      partner_kind: partnerKindRes.partner_kind,
      page,
      page_size: pageSize,
      project_id: projectRes.project_id,
      accountant_ref: accountantRes.accountant_ref,
      ledger_scope: scopeRes.ledger_scope,
      contract_type: contractTypeRes.contract_type,
    },
  };
}

export type MonthlyVendorFinanceReportQuery = {
  period_mode?: VendorFinanceMonthlyPeriodMode;
  month: string | null;
  period_id: string | null;
  from_date: string | null;
  to_date: string | null;
  project_id: string | null;
  accountant_ref: string | null;
  vendor_id: string | null;
  partner_id: string | null;
  partner_kind: VendorFinancePartnerKindFilter;
  tax_type: VendorFinanceTaxTypeFilter;
  tax_status?: VendorFinanceMonthlyTaxStatusFilter;
  contract_type: VendorFinanceContractTypeFilter;
  group_by: VendorFinanceGroupBy;
  include_tax?: boolean;
};

export function parseMonthlyReportQuery(
  url: URL,
):
  | { ok: true; value: MonthlyVendorFinanceReportQuery }
  | {
      ok: false;
      code:
        | "VENDOR_FINANCE_QUERY_INVALID"
        | "VENDOR_FINANCE_DATE_INVALID"
        | "VENDOR_FINANCE_PROJECT_INVALID"
        | "VENDOR_FINANCE_VENDOR_INVALID"
        | "VENDOR_FINANCE_CONTRACT_TYPE_INVALID"
        | "VENDOR_FINANCE_PARTNER_KIND_INVALID"
        | "VENDOR_FINANCE_TAX_TYPE_INVALID";
    } {
  if (
    !parseUniqueAllowedQueryKeys(url, [
      "period_mode",
      "month",
      "period_id",
      "from_date",
      "to_date",
      "project_id",
      "accountant_ref",
      "vendor_id",
      "partner_id",
      "partner_kind",
      "tax_type",
      "tax_status",
      "contract_type",
      "group_by",
      "include_tax",
    ])
  ) {
    return { ok: false, code: "VENDOR_FINANCE_QUERY_INVALID" };
  }
  const rawPeriodMode = url.searchParams.get("period_mode");
  const hasPeriodMode = rawPeriodMode !== null && rawPeriodMode !== "";
  let periodMode: VendorFinanceMonthlyPeriodMode | undefined;
  if (hasPeriodMode) {
    if (
      !(VENDOR_FINANCE_MONTHLY_PERIOD_MODES as readonly string[]).includes(rawPeriodMode)
    ) {
      return { ok: false, code: "VENDOR_FINANCE_QUERY_INVALID" };
    }
    periodMode = rawPeriodMode as VendorFinanceMonthlyPeriodMode;
  }

  const windowRes = parsePeriodWindowQueryParams(url);
  if (!windowRes.ok) return windowRes;
  if (periodMode === "all") {
    if (
      windowRes.month !== null ||
      windowRes.period_id !== null ||
      windowRes.from_date !== null ||
      windowRes.to_date !== null
    ) {
      return { ok: false, code: "VENDOR_FINANCE_DATE_INVALID" };
    }
  } else {
    if (windowRes.month === null && windowRes.period_id === null && windowRes.from_date === null) {
      return { ok: false, code: "VENDOR_FINANCE_DATE_INVALID" };
    }
    if (periodMode === "period" && windowRes.period_id === null) {
      return { ok: false, code: "VENDOR_FINANCE_DATE_INVALID" };
    }
    if (
      periodMode === "month" &&
      (windowRes.month === null || windowRes.period_id !== null || windowRes.from_date !== null)
    ) {
      return { ok: false, code: "VENDOR_FINANCE_DATE_INVALID" };
    }
    if (periodMode === "custom" && windowRes.from_date === null) {
      return { ok: false, code: "VENDOR_FINANCE_DATE_INVALID" };
    }
  }

  const projectRes = parseOptionalProjectQuery(url);
  if (!projectRes.ok) return projectRes;

  const accountantRes = parseOptionalAccountantRefQuery(url);
  if (!accountantRes.ok) return accountantRes;

  let vendorId: string | null = null;
  const rawVendor = url.searchParams.get("vendor_id");
  if (rawVendor !== null && rawVendor !== "") {
    const parsedVendor = parseVendorIdParam(rawVendor);
    if (!parsedVendor.ok) return parsedVendor;
    vendorId = parsedVendor.vendor_id;
  }

  let partnerIdParam: string | null = null;
  const rawPartner = url.searchParams.get("partner_id");
  if (rawPartner !== null && rawPartner !== "") {
    const parsedPartner = parseVendorIdParam(rawPartner);
    if (!parsedPartner.ok) return parsedPartner;
    partnerIdParam = parsedPartner.vendor_id;
  }

  if (vendorId !== null && partnerIdParam !== null && vendorId !== partnerIdParam) {
    return { ok: false, code: "VENDOR_FINANCE_QUERY_INVALID" };
  }
  const resolvedPartnerId = partnerIdParam ?? vendorId;

  const partnerKindRes = parseOptionalPartnerKindFilterValue(url.searchParams.get("partner_kind"));
  if (!partnerKindRes.ok) return partnerKindRes;

  const taxTypeRes = parseOptionalTaxTypeFilterValue(url.searchParams.get("tax_type"));
  if (!taxTypeRes.ok) return taxTypeRes;

  const rawTaxStatus = url.searchParams.get("tax_status");
  const hasTaxStatus = rawTaxStatus !== null && rawTaxStatus !== "";
  let taxStatus: VendorFinanceMonthlyTaxStatusFilter | undefined;
  if (hasTaxStatus) {
    if (
      !(VENDOR_FINANCE_MONTHLY_TAX_STATUS_FILTERS as readonly string[]).includes(rawTaxStatus)
    ) {
      return { ok: false, code: "VENDOR_FINANCE_QUERY_INVALID" };
    }
    taxStatus = rawTaxStatus as VendorFinanceMonthlyTaxStatusFilter;
  }

  const contractTypeRes = parseOptionalContractTypeFilterQuery(url);
  if (!contractTypeRes.ok) return contractTypeRes;

  const groupByRes = parseOptionalGroupByValue(url.searchParams.get("group_by"));
  if (!groupByRes.ok) return groupByRes;

  const rawIncludeTax = url.searchParams.get("include_tax");
  const hasIncludeTax = rawIncludeTax !== null && rawIncludeTax !== "";
  let includeTax = true;
  if (hasIncludeTax) {
    if (rawIncludeTax === "true" || rawIncludeTax === "1") includeTax = true;
    else if (rawIncludeTax === "false" || rawIncludeTax === "0") includeTax = false;
    else return { ok: false, code: "VENDOR_FINANCE_QUERY_INVALID" };
  }

  return {
    ok: true,
    value: {
      ...(hasPeriodMode && periodMode ? { period_mode: periodMode } : {}),
      month: windowRes.month,
      period_id: windowRes.period_id,
      from_date: windowRes.from_date,
      to_date: windowRes.to_date,
      project_id: projectRes.project_id,
      accountant_ref: accountantRes.accountant_ref,
      vendor_id: resolvedPartnerId,
      partner_id: resolvedPartnerId,
      partner_kind: partnerKindRes.partner_kind,
      tax_type: taxTypeRes.tax_type,
      ...(hasTaxStatus && taxStatus ? { tax_status: taxStatus } : {}),
      contract_type: contractTypeRes.contract_type,
      group_by: groupByRes.group_by,
      ...(hasIncludeTax ? { include_tax: includeTax } : {}),
    },
  };
}

export type ListTaxLedgerItemsQuery = {
  tax_type: "all" | VendorFinanceTaxType;
  settlement_status: VendorFinanceTaxLedgerStatusFilter;
  partner_kind: VendorFinancePartnerKindFilter;
  partner_id: string | null;
  project_id: string | null;
  period_id: string | null;
  from_date: string | null;
  to_date: string | null;
  limit: number;
};

export function parseListTaxLedgerItemsQuery(
  url: URL,
):
  | { ok: true; value: ListTaxLedgerItemsQuery }
  | {
      ok: false;
      code:
        | "VENDOR_FINANCE_QUERY_INVALID"
        | "VENDOR_FINANCE_TAX_TYPE_INVALID"
        | "VENDOR_FINANCE_PARTNER_KIND_INVALID"
        | "VENDOR_FINANCE_VENDOR_INVALID"
        | "VENDOR_FINANCE_PROJECT_INVALID"
        | "VENDOR_FINANCE_DATE_INVALID";
    } {
  if (
    !parseUniqueAllowedQueryKeys(url, [
      "tax_type",
      "settlement_status",
      "partner_kind",
      "partner_id",
      "project_id",
      "period_id",
      "from_date",
      "to_date",
      "limit",
    ])
  ) {
    return { ok: false, code: "VENDOR_FINANCE_QUERY_INVALID" };
  }

  let taxType: "all" | VendorFinanceTaxType = "all";
  const rawTaxType = url.searchParams.get("tax_type");
  if (rawTaxType !== null && rawTaxType.trim() !== "") {
    const trimmed = rawTaxType.trim();
    if (trimmed.toLowerCase() === "all") {
      taxType = "all";
    } else if (trimmed === "VAT" || trimmed === "TNCN") {
      taxType = trimmed;
    } else {
      return { ok: false, code: "VENDOR_FINANCE_TAX_TYPE_INVALID" };
    }
  }

  let settlementStatus: VendorFinanceTaxLedgerStatusFilter = "UNPAID";
  const rawStatus = url.searchParams.get("settlement_status");
  if (rawStatus !== null && rawStatus.trim() !== "") {
    const upper = rawStatus.trim().toUpperCase();
    if (upper === "ALL" || upper === "UNPAID" || upper === "PAID") {
      settlementStatus = upper;
    } else {
      return { ok: false, code: "VENDOR_FINANCE_QUERY_INVALID" };
    }
  }

  const partnerKindRes = parseOptionalPartnerKindFilterValue(url.searchParams.get("partner_kind"));
  if (!partnerKindRes.ok) return partnerKindRes;

  let partnerId: string | null = null;
  const rawPartner = url.searchParams.get("partner_id");
  if (rawPartner !== null && rawPartner !== "") {
    const parsedPartner = parseVendorIdParam(rawPartner);
    if (!parsedPartner.ok) return parsedPartner;
    partnerId = parsedPartner.vendor_id;
  }

  const projectRes = parseOptionalProjectQuery(url);
  if (!projectRes.ok) return projectRes;

  let periodId: string | null = null;
  const rawPeriod = url.searchParams.get("period_id");
  if (rawPeriod !== null && rawPeriod !== "") {
    if (!UUID_REGEX.test(rawPeriod)) {
      return { ok: false, code: "VENDOR_FINANCE_QUERY_INVALID" };
    }
    periodId = rawPeriod.toLowerCase();
  }

  const rawFrom = url.searchParams.get("from_date");
  const rawTo = url.searchParams.get("to_date");
  let fromDate: string | null = null;
  let toDate: string | null = null;
  if ((rawFrom !== null && rawFrom !== "") || (rawTo !== null && rawTo !== "")) {
    if (!rawFrom || !rawTo) {
      return { ok: false, code: "VENDOR_FINANCE_DATE_INVALID" };
    }
    const parsedFrom = parseBusinessCalendarDate(rawFrom);
    if (!parsedFrom.ok) return parsedFrom;
    const parsedTo = parseBusinessCalendarDate(rawTo);
    if (!parsedTo.ok) return parsedTo;
    if (parsedTo.date < parsedFrom.date) {
      return { ok: false, code: "VENDOR_FINANCE_DATE_INVALID" };
    }
    fromDate = parsedFrom.date;
    toDate = parsedTo.date;
  }

  const limit = parseBoundedIntParam(url.searchParams.get("limit"), 200, 1, 200);
  if (limit === null) {
    return { ok: false, code: "VENDOR_FINANCE_QUERY_INVALID" };
  }

  return {
    ok: true,
    value: {
      tax_type: taxType,
      settlement_status: settlementStatus,
      partner_kind: partnerKindRes.partner_kind,
      partner_id: partnerId,
      project_id: projectRes.project_id,
      period_id: periodId,
      from_date: fromDate,
      to_date: toDate,
      limit,
    },
  };
}

export type ListAccountingPeriodsQuery = {
  status: FinanceAccountingPeriodStatus | null;
};

export function parseListAccountingPeriodsQuery(
  url: URL,
):
  | { ok: true; value: ListAccountingPeriodsQuery }
  | { ok: false; code: "FINANCE_PERIOD_QUERY_INVALID" } {
  if (!parseUniqueAllowedQueryKeys(url, ["status"])) {
    return { ok: false, code: "FINANCE_PERIOD_QUERY_INVALID" };
  }
  const rawStatus = url.searchParams.get("status");
  if (rawStatus === null || rawStatus.trim() === "") {
    return { ok: true, value: { status: null } };
  }
  const upper = rawStatus.trim().toUpperCase();
  if (upper === "ALL") {
    return { ok: true, value: { status: null } };
  }
  if (upper === "OPEN" || upper === "CLOSED") {
    return { ok: true, value: { status: upper } };
  }
  return { ok: false, code: "FINANCE_PERIOD_QUERY_INVALID" };
}

function parseOptionalBoolQuery(raw: string | null, defaultValue: boolean): boolean | null {
  if (raw === null || raw === "") return defaultValue;
  if (raw === "true") return true;
  if (raw === "false") return false;
  return null;
}

export type ListProjectAccountantsAdminQuery = {
  search: string | null;
  include_history: boolean;
  page: number;
  page_size: number;
};

export function parseListProjectAccountantsAdminQuery(
  url: URL,
):
  | { ok: true; value: ListProjectAccountantsAdminQuery }
  | { ok: false; code: "VENDOR_FINANCE_QUERY_INVALID" | "VENDOR_FINANCE_SEARCH_INVALID" } {
  if (!parseUniqueAllowedQueryKeys(url, ["search", "include_history", "page", "page_size"])) {
    return { ok: false, code: "VENDOR_FINANCE_QUERY_INVALID" };
  }
  const searchRes = parseOptionalSearchQuery(url);
  if (!searchRes.ok) return searchRes;
  const includeHistory = parseOptionalBoolQuery(url.searchParams.get("include_history"), true);
  const page = parseBoundedIntParam(url.searchParams.get("page"), 1, 1, 1000);
  const pageSize = parseBoundedIntParam(url.searchParams.get("page_size"), 25, 1, 100);
  if (includeHistory === null || page === null || pageSize === null) {
    return { ok: false, code: "VENDOR_FINANCE_QUERY_INVALID" };
  }
  return {
    ok: true,
    value: {
      search: searchRes.search,
      include_history: includeHistory,
      page,
      page_size: pageSize,
    },
  };
}

export type ListGlobalRolesAdminQuery = {
  search: string | null;
  include_history: boolean;
  page: number;
  page_size: number;
};

export function parseListGlobalRolesAdminQuery(
  url: URL,
):
  | { ok: true; value: ListGlobalRolesAdminQuery }
  | { ok: false; code: "VENDOR_FINANCE_QUERY_INVALID" | "VENDOR_FINANCE_SEARCH_INVALID" } {
  if (!parseUniqueAllowedQueryKeys(url, ["search", "include_history", "page", "page_size"])) {
    return { ok: false, code: "VENDOR_FINANCE_QUERY_INVALID" };
  }
  const searchRes = parseOptionalSearchQuery(url);
  if (!searchRes.ok) return searchRes;
  const includeHistory = parseOptionalBoolQuery(url.searchParams.get("include_history"), true);
  const page = parseBoundedIntParam(url.searchParams.get("page"), 1, 1, 1000);
  const pageSize = parseBoundedIntParam(url.searchParams.get("page_size"), 25, 1, 100);
  if (includeHistory === null || page === null || pageSize === null) {
    return { ok: false, code: "VENDOR_FINANCE_QUERY_INVALID" };
  }
  return {
    ok: true,
    value: {
      search: searchRes.search,
      include_history: includeHistory,
      page,
      page_size: pageSize,
    },
  };
}

// 1. Record Entry (`POST /api/vendor-finance/vendors/[vendorId]/entries`)
export type RecordVendorFinanceEntryBody = {
  partner_kind: VendorFinancePartnerKind;
  project_id: string;
  period_id: string;
  contract_type: ClassifiedVendorFinanceContractType;
  entry_type: NormalVendorFinanceEntryType;
  amount_minor: string;
  effective_date: string;
  due_date: string | null;
  reference_document_no: string | null;
  apply_tax?: boolean | null;
  tax_rate_bps?: number | null;
  tax_amount_minor?: string | null;
  settle_tax_immediately?: boolean;
  reason: string;
  idempotency_key: string;
};

function parseOptionalEntryTaxInputFields(
  raw: Record<string, unknown>,
  entryType?: string | null,
):
  | {
      ok: true;
      has_tax_fields: boolean;
      apply_tax?: boolean | null;
      tax_rate_bps?: number | null;
      tax_amount_minor?: string | null;
      settle_tax_immediately?: boolean;
    }
  | { ok: false; code: VendorFinanceErrorCode } {
  let hasTaxFields = false;
  let applyTax: boolean | null | undefined;
  if ("apply_tax" in raw && raw.apply_tax !== undefined) {
    hasTaxFields = true;
    if (raw.apply_tax === null) {
      applyTax = null;
    } else if (typeof raw.apply_tax === "boolean") {
      applyTax = raw.apply_tax;
    } else {
      return { ok: false, code: "VENDOR_FINANCE_PAYLOAD_INVALID" };
    }
  }

  let taxRateBps: number | null | undefined;
  if ("tax_rate_bps" in raw && raw.tax_rate_bps !== undefined) {
    hasTaxFields = true;
    if (raw.tax_rate_bps === null) {
      taxRateBps = null;
    } else if (
      typeof raw.tax_rate_bps === "number" &&
      Number.isSafeInteger(raw.tax_rate_bps) &&
      raw.tax_rate_bps >= 0 &&
      raw.tax_rate_bps <= 10000
    ) {
      taxRateBps = raw.tax_rate_bps;
    } else {
      return { ok: false, code: "VENDOR_FINANCE_TAX_RATE_INVALID" };
    }
  }

  let taxAmountMinor: string | null | undefined;
  if ("tax_amount_minor" in raw && raw.tax_amount_minor !== undefined) {
    hasTaxFields = true;
    if (raw.tax_amount_minor === null || raw.tax_amount_minor === "") {
      taxAmountMinor = null;
    } else {
      const parsedTaxAmt = parseNonNegativeMinorAmount(raw.tax_amount_minor);
      if (!parsedTaxAmt.ok) {
        return {
          ok: false,
          code:
            parsedTaxAmt.code === "VENDOR_FINANCE_AMOUNT_OVERFLOW"
              ? "VENDOR_FINANCE_AMOUNT_OVERFLOW"
              : "VENDOR_FINANCE_TAX_AMOUNT_INVALID",
        };
      }
      taxAmountMinor = parsedTaxAmt.canonical;
    }
  }

  let settleImmediately: boolean | undefined;
  if ("settle_tax_immediately" in raw && raw.settle_tax_immediately !== undefined) {
    hasTaxFields = true;
    if (raw.settle_tax_immediately === null) {
      settleImmediately = false;
    } else if (typeof raw.settle_tax_immediately === "boolean") {
      settleImmediately = raw.settle_tax_immediately;
    } else {
      return { ok: false, code: "VENDOR_FINANCE_PAYLOAD_INVALID" };
    }
  }

  const taxEligibleTypes = new Set([
    "OPENING_PAYABLE",
    "DEBT_RECORDED",
    "PAYROLL_RECORDED",
    "ADJUSTMENT_INCREASE",
    "ADJUSTMENT_DECREASE",
  ]);
  if (entryType && !taxEligibleTypes.has(entryType)) {
    if (
      applyTax === true ||
      (typeof taxRateBps === "number" && taxRateBps > 0) ||
      (typeof taxAmountMinor === "string" && taxAmountMinor !== "0")
    ) {
      return { ok: false, code: "VENDOR_FINANCE_TAX_NOT_ALLOWED_ON_ENTRY_TYPE" };
    }
    if (settleImmediately === true) {
      return { ok: false, code: "VENDOR_FINANCE_IMMEDIATE_TAX_SETTLE_INVALID" };
    }
  }

  if (
    settleImmediately === true &&
    (applyTax === false ||
      taxAmountMinor === "0" ||
      (entryType !== undefined &&
        entryType !== null &&
        entryType !== "OPENING_PAYABLE" &&
        entryType !== "DEBT_RECORDED" &&
        entryType !== "PAYROLL_RECORDED" &&
        entryType !== "ADJUSTMENT_INCREASE"))
  ) {
    return { ok: false, code: "VENDOR_FINANCE_IMMEDIATE_TAX_SETTLE_INVALID" };
  }

  return {
    ok: true,
    has_tax_fields: hasTaxFields,
    ...(applyTax !== undefined ? { apply_tax: applyTax } : {}),
    ...(taxRateBps !== undefined ? { tax_rate_bps: taxRateBps } : {}),
    ...(taxAmountMinor !== undefined ? { tax_amount_minor: taxAmountMinor } : {}),
    ...(settleImmediately !== undefined ? { settle_tax_immediately: settleImmediately } : {}),
  };
}

function parseRequiredPeriodId(
  value: unknown,
):
  | { ok: true; period_id: string }
  | { ok: false; code: "FINANCE_PERIOD_REQUIRED" | "FINANCE_PERIOD_INVALID" } {
  if (
    value === undefined ||
    value === null ||
    (typeof value === "string" && value.trim() === "")
  ) {
    return { ok: false, code: "FINANCE_PERIOD_REQUIRED" };
  }
  if (typeof value !== "string" || !UUID_REGEX.test(value.trim())) {
    return { ok: false, code: "FINANCE_PERIOD_INVALID" };
  }
  return { ok: true, period_id: value.trim().toLowerCase() };
}

function parseOptionalPeriodId(
  value: unknown,
):
  | { ok: true; period_id: string | null }
  | { ok: false; code: "FINANCE_PERIOD_INVALID" } {
  if (
    value === undefined ||
    value === null ||
    (typeof value === "string" && value.trim() === "")
  ) {
    return { ok: true, period_id: null };
  }
  if (typeof value !== "string" || !UUID_REGEX.test(value.trim())) {
    return { ok: false, code: "FINANCE_PERIOD_INVALID" };
  }
  return { ok: true, period_id: value.trim().toLowerCase() };
}

export function parseRecordVendorFinanceEntryBody(
  body: unknown,
  idempotencyHeader: string | null,
):
  | { ok: true; value: RecordVendorFinanceEntryBody }
  | { ok: false; code: VendorFinanceErrorCode } {
  const forbidden = checkForbiddenVendorFinanceClientFields(body);
  if (!forbidden.ok) return forbidden;
  if (
    !isRecord(body) ||
    !requiredAndOptionalKeysOnly(
      body,
      [
        "project_id",
        "contract_type",
        "entry_type",
        "amount_minor",
        "effective_date",
        "reason",
        "idempotency_key",
      ],
      [
        "partner_kind",
        "period_id",
        "due_date",
        "reference_document_no",
        "apply_tax",
        "tax_rate_bps",
        "tax_amount_minor",
        "settle_tax_immediately",
      ],
    )
  ) {
    return { ok: false, code: "VENDOR_FINANCE_PAYLOAD_INVALID" };
  }

  const partnerKindRes = parseOptionalSinglePartnerKindValue(body.partner_kind);
  if (!partnerKindRes.ok) return partnerKindRes;

  const projectId = parseProjectIdParam(body.project_id);
  if (!projectId.ok) return projectId;

  const periodRes = parseRequiredPeriodId(body.period_id);
  if (!periodRes.ok) return periodRes;

  if (
    typeof body.contract_type !== "string" ||
    !(CLASSIFIED_VENDOR_FINANCE_CONTRACT_TYPES as readonly string[]).includes(
      body.contract_type,
    )
  ) {
    return { ok: false, code: "VENDOR_FINANCE_CONTRACT_TYPE_INVALID" };
  }

  if (
    typeof body.entry_type !== "string" ||
    !(NORMAL_VENDOR_FINANCE_ENTRY_TYPES as readonly string[]).includes(body.entry_type)
  ) {
    return { ok: false, code: "VENDOR_FINANCE_ENTRY_TYPE_INVALID" };
  }
  const entryType = body.entry_type as NormalVendorFinanceEntryType;

  const amount = parsePositiveMinorAmount(body.amount_minor);
  if (!amount.ok) return amount;

  const effectiveDate = parseBusinessCalendarDate(body.effective_date);
  if (!effectiveDate.ok) return effectiveDate;

  let dueDate: string | null = null;
  if (body.due_date !== undefined && body.due_date !== null && body.due_date !== "") {
    if (!DEBT_INCREASING_VENDOR_FINANCE_ENTRY_TYPES.has(entryType)) {
      return { ok: false, code: "VENDOR_FINANCE_DUE_DATE_NOT_ALLOWED" };
    }
    const parsedDue = parseBusinessCalendarDate(body.due_date);
    if (!parsedDue.ok) return parsedDue;
    if (parsedDue.date < effectiveDate.date) {
      return { ok: false, code: "VENDOR_FINANCE_DATE_INVALID" };
    }
    dueDate = parsedDue.date;
  }

  const refDocRes = parseOptionalReferenceDocumentNo(body.reference_document_no);
  if (!refDocRes.ok) return refDocRes;

  const taxFieldsRes = parseOptionalEntryTaxInputFields(body, entryType);
  if (!taxFieldsRes.ok) return taxFieldsRes;

  const reason = parseReasonText(body.reason);
  if (!reason.ok) return reason;

  const idem = resolveIdempotencyKey(idempotencyHeader, body.idempotency_key);
  if (!idem.ok) return idem;

  return {
    ok: true,
    value: {
      partner_kind: partnerKindRes.partner_kind,
      project_id: projectId.project_id,
      period_id: periodRes.period_id,
      contract_type: body.contract_type as ClassifiedVendorFinanceContractType,
      entry_type: entryType,
      amount_minor: amount.canonical,
      effective_date: effectiveDate.date,
      due_date: dueDate,
      reference_document_no: refDocRes.reference_document_no,
      ...(taxFieldsRes.apply_tax !== undefined ? { apply_tax: taxFieldsRes.apply_tax } : {}),
      ...(taxFieldsRes.tax_rate_bps !== undefined
        ? { tax_rate_bps: taxFieldsRes.tax_rate_bps }
        : {}),
      ...(taxFieldsRes.tax_amount_minor !== undefined
        ? { tax_amount_minor: taxFieldsRes.tax_amount_minor }
        : {}),
      ...(taxFieldsRes.settle_tax_immediately !== undefined
        ? { settle_tax_immediately: taxFieldsRes.settle_tax_immediately }
        : {}),
      reason: reason.reason,
      idempotency_key: idem.idempotency_key,
    },
  };
}

export const MAX_VENDOR_FINANCE_BATCH_ITEMS = 500;

export type VendorFinanceBatchEntryInputItem = {
  row_number?: number;
  partner_kind: VendorFinancePartnerKind;
  partner_id: string;
  project_id: string;
  period_id: string;
  contract_type: ClassifiedVendorFinanceContractType;
  entry_type: NormalVendorFinanceEntryType;
  amount_minor: string;
  effective_date: string;
  due_date: string | null;
  reference_document_no: string | null;
  apply_tax?: boolean | null;
  tax_rate_bps?: number | null;
  tax_amount_minor?: string | null;
  settle_tax_immediately?: boolean;
  reason: string;
};

export type PreviewVendorFinanceEntriesBatchBody = {
  items: readonly VendorFinanceBatchEntryInputItem[];
};

export type RecordVendorFinanceEntriesBatchBody = {
  items: readonly VendorFinanceBatchEntryInputItem[];
  batch_reason: string;
  idempotency_key: string;
};

function parseVendorFinanceBatchEntryItem(
  rawItem: unknown,
  fallbackRowNumber: number,
):
  | { ok: true; value: VendorFinanceBatchEntryInputItem }
  | { ok: false; code: VendorFinanceErrorCode } {
  const forbidden = checkForbiddenVendorFinanceClientFields(rawItem);
  if (!forbidden.ok) return forbidden;

  if (!isRecord(rawItem)) {
    return { ok: false, code: "VENDOR_FINANCE_BATCH_INVALID_ITEMS" };
  }

  for (const key of Object.keys(rawItem)) {
    if (
      key !== "row_number" &&
      key !== "partner_kind" &&
      key !== "partner_id" &&
      key !== "vendor_id" &&
      key !== "project_id" &&
      key !== "period_id" &&
      key !== "contract_type" &&
      key !== "entry_type" &&
      key !== "amount_minor" &&
      key !== "effective_date" &&
      key !== "due_date" &&
      key !== "reference_document_no" &&
      key !== "apply_tax" &&
      key !== "tax_rate_bps" &&
      key !== "tax_amount_minor" &&
      key !== "settle_tax_immediately" &&
      key !== "reason"
    ) {
      return { ok: false, code: "VENDOR_FINANCE_BATCH_INVALID_ITEMS" };
    }
  }

  let rowNumber = fallbackRowNumber;
  if (rawItem.row_number !== undefined && rawItem.row_number !== null) {
    if (
      typeof rawItem.row_number !== "number" ||
      !Number.isSafeInteger(rawItem.row_number) ||
      rawItem.row_number < 1
    ) {
      return { ok: false, code: "VENDOR_FINANCE_BATCH_INVALID_ITEMS" };
    }
    rowNumber = rawItem.row_number;
  }

  const partnerKindRes = parseOptionalSinglePartnerKindValue(rawItem.partner_kind);
  if (!partnerKindRes.ok) return partnerKindRes;

  const rawPartnerId =
    rawItem.partner_id !== undefined && rawItem.partner_id !== null
      ? rawItem.partner_id
      : rawItem.vendor_id;
  const partnerId = parseVendorIdParam(rawPartnerId);
  if (!partnerId.ok) return partnerId;

  if (
    rawItem.partner_id !== undefined &&
    rawItem.partner_id !== null &&
    rawItem.vendor_id !== undefined &&
    rawItem.vendor_id !== null &&
    rawItem.partner_id !== rawItem.vendor_id
  ) {
    return { ok: false, code: "VENDOR_FINANCE_VENDOR_INVALID" };
  }

  const projectId = parseProjectIdParam(rawItem.project_id);
  if (!projectId.ok) return projectId;

  const periodRes = parseRequiredPeriodId(rawItem.period_id);
  if (!periodRes.ok) return periodRes;

  if (
    typeof rawItem.contract_type !== "string" ||
    !(CLASSIFIED_VENDOR_FINANCE_CONTRACT_TYPES as readonly string[]).includes(
      rawItem.contract_type,
    )
  ) {
    return { ok: false, code: "VENDOR_FINANCE_CONTRACT_TYPE_INVALID" };
  }

  if (
    typeof rawItem.entry_type !== "string" ||
    !(NORMAL_VENDOR_FINANCE_ENTRY_TYPES as readonly string[]).includes(rawItem.entry_type)
  ) {
    return { ok: false, code: "VENDOR_FINANCE_ENTRY_TYPE_INVALID" };
  }
  const entryType = rawItem.entry_type as NormalVendorFinanceEntryType;

  const amount = parsePositiveMinorAmount(rawItem.amount_minor);
  if (!amount.ok) return amount;

  const effectiveDate = parseBusinessCalendarDate(rawItem.effective_date);
  if (!effectiveDate.ok) return effectiveDate;

  let dueDate: string | null = null;
  if (rawItem.due_date !== undefined && rawItem.due_date !== null && rawItem.due_date !== "") {
    if (!DEBT_INCREASING_VENDOR_FINANCE_ENTRY_TYPES.has(entryType)) {
      return { ok: false, code: "VENDOR_FINANCE_DUE_DATE_NOT_ALLOWED" };
    }
    const parsedDue = parseBusinessCalendarDate(rawItem.due_date);
    if (!parsedDue.ok) return parsedDue;
    if (parsedDue.date < effectiveDate.date) {
      return { ok: false, code: "VENDOR_FINANCE_DATE_INVALID" };
    }
    dueDate = parsedDue.date;
  }

  const refDocRes = parseOptionalReferenceDocumentNo(rawItem.reference_document_no);
  if (!refDocRes.ok) return refDocRes;

  const taxFieldsRes = parseOptionalEntryTaxInputFields(rawItem, entryType);
  if (!taxFieldsRes.ok) return taxFieldsRes;

  const reason = parseReasonText(rawItem.reason);
  if (!reason.ok) return reason;

  return {
    ok: true,
    value: {
      row_number: rowNumber,
      partner_kind: partnerKindRes.partner_kind,
      partner_id: partnerId.vendor_id,
      project_id: projectId.project_id,
      period_id: periodRes.period_id,
      contract_type: rawItem.contract_type as ClassifiedVendorFinanceContractType,
      entry_type: entryType,
      amount_minor: amount.canonical,
      effective_date: effectiveDate.date,
      due_date: dueDate,
      reference_document_no: refDocRes.reference_document_no,
      ...(taxFieldsRes.apply_tax !== undefined ? { apply_tax: taxFieldsRes.apply_tax } : {}),
      ...(taxFieldsRes.tax_rate_bps !== undefined
        ? { tax_rate_bps: taxFieldsRes.tax_rate_bps }
        : {}),
      ...(taxFieldsRes.tax_amount_minor !== undefined
        ? { tax_amount_minor: taxFieldsRes.tax_amount_minor }
        : {}),
      ...(taxFieldsRes.settle_tax_immediately !== undefined
        ? { settle_tax_immediately: taxFieldsRes.settle_tax_immediately }
        : {}),
      reason: reason.reason,
    },
  };
}

function parseVendorFinanceBatchItemsArray(
  rawItems: unknown,
):
  | { ok: true; items: VendorFinanceBatchEntryInputItem[] }
  | { ok: false; code: VendorFinanceErrorCode } {
  if (!Array.isArray(rawItems) || rawItems.length < 1) {
    return { ok: false, code: "VENDOR_FINANCE_BATCH_INVALID_ITEMS" };
  }
  if (rawItems.length > MAX_VENDOR_FINANCE_BATCH_ITEMS) {
    return { ok: false, code: "VENDOR_FINANCE_BATCH_LIMIT_EXCEEDED" };
  }

  const items: VendorFinanceBatchEntryInputItem[] = [];
  for (let i = 0; i < rawItems.length; i += 1) {
    const parsed = parseVendorFinanceBatchEntryItem(rawItems[i], i + 1);
    if (!parsed.ok) return parsed;
    items.push(parsed.value);
  }
  return { ok: true, items };
}

export function parsePreviewVendorFinanceEntriesBatchBody(
  body: unknown,
):
  | { ok: true; value: PreviewVendorFinanceEntriesBatchBody }
  | { ok: false; code: VendorFinanceErrorCode } {
  const forbidden = checkForbiddenVendorFinanceClientFields(body);
  if (!forbidden.ok) return forbidden;
  if (!isRecord(body) || !requiredAndOptionalKeysOnly(body, ["items"], [])) {
    return { ok: false, code: "VENDOR_FINANCE_PAYLOAD_INVALID" };
  }
  const itemsRes = parseVendorFinanceBatchItemsArray(body.items);
  if (!itemsRes.ok) return itemsRes;
  return { ok: true, value: { items: itemsRes.items } };
}

export function parseRecordVendorFinanceEntriesBatchBody(
  body: unknown,
  idempotencyHeader: string | null,
):
  | { ok: true; value: RecordVendorFinanceEntriesBatchBody }
  | { ok: false; code: VendorFinanceErrorCode } {
  const forbidden = checkForbiddenVendorFinanceClientFields(body);
  if (!forbidden.ok) return forbidden;
  if (
    !isRecord(body) ||
    !requiredAndOptionalKeysOnly(body, ["items", "batch_reason", "idempotency_key"], [])
  ) {
    return { ok: false, code: "VENDOR_FINANCE_PAYLOAD_INVALID" };
  }
  const itemsRes = parseVendorFinanceBatchItemsArray(body.items);
  if (!itemsRes.ok) return itemsRes;

  const batchReason = parseReasonText(body.batch_reason);
  if (!batchReason.ok) return batchReason;

  const idem = resolveIdempotencyKey(idempotencyHeader, body.idempotency_key);
  if (!idem.ok) return idem;

  return {
    ok: true,
    value: {
      items: itemsRes.items,
      batch_reason: batchReason.reason,
      idempotency_key: idem.idempotency_key,
    },
  };
}

// 2. Reverse Entry (`POST /api/vendor-finance/entries/[entryId]/reverse`)
export type ReverseVendorFinanceEntryBody = {
  effective_date: string | null;
  reason: string;
  idempotency_key: string;
};

export function parseReverseVendorFinanceEntryBody(
  body: unknown,
  idempotencyHeader: string | null,
):
  | { ok: true; value: ReverseVendorFinanceEntryBody }
  | { ok: false; code: VendorFinanceErrorCode } {
  const forbidden = checkForbiddenVendorFinanceClientFields(body);
  if (!forbidden.ok) return forbidden;
  if (
    !isRecord(body) ||
    !allowedKeysOnly(body, ["effective_date", "reason", "idempotency_key"]) ||
    !("reason" in body) ||
    !("idempotency_key" in body)
  ) {
    return { ok: false, code: "VENDOR_FINANCE_PAYLOAD_INVALID" };
  }

  let effectiveDate: string | null = null;
  if (body.effective_date !== undefined && body.effective_date !== null) {
    const parsedDate = parseBusinessCalendarDate(body.effective_date);
    if (!parsedDate.ok) return parsedDate;
    effectiveDate = parsedDate.date;
  }

  const reason = parseReasonText(body.reason);
  if (!reason.ok) return reason;

  const idem = resolveIdempotencyKey(idempotencyHeader, body.idempotency_key);
  if (!idem.ok) return idem;

  return {
    ok: true,
    value: {
      effective_date: effectiveDate,
      reason: reason.reason,
      idempotency_key: idem.idempotency_key,
    },
  };
}

// 2b. Update Entry Tax in Open Period (`POST /api/vendor-finance/entries/[entryId]/tax`)
export type UpdateVendorFinanceEntryTaxBody = {
  apply_tax: boolean;
  tax_rate_bps: number | null;
  tax_amount_minor: string | null;
  settle_tax_immediately: boolean;
  reason: string;
  idempotency_key: string;
};

export function parseUpdateVendorFinanceEntryTaxBody(
  body: unknown,
  idempotencyHeader: string | null,
):
  | { ok: true; value: UpdateVendorFinanceEntryTaxBody }
  | { ok: false; code: VendorFinanceErrorCode } {
  const forbidden = checkForbiddenVendorFinanceClientFields(body);
  if (!forbidden.ok) return forbidden;
  if (
    !isRecord(body) ||
    !requiredAndOptionalKeysOnly(
      body,
      ["apply_tax", "reason", "idempotency_key"],
      ["tax_rate_bps", "tax_amount_minor", "settle_tax_immediately"],
    )
  ) {
    return { ok: false, code: "VENDOR_FINANCE_PAYLOAD_INVALID" };
  }

  if (typeof body.apply_tax !== "boolean") {
    return { ok: false, code: "VENDOR_FINANCE_PAYLOAD_INVALID" };
  }

  const taxFieldsRes = parseOptionalEntryTaxInputFields(body);
  if (!taxFieldsRes.ok) return taxFieldsRes;

  const reason = parseReasonText(body.reason);
  if (!reason.ok) return reason;

  const idem = resolveIdempotencyKey(idempotencyHeader, body.idempotency_key);
  if (!idem.ok) return idem;

  return {
    ok: true,
    value: {
      apply_tax: body.apply_tax,
      tax_rate_bps: body.apply_tax ? (taxFieldsRes.tax_rate_bps ?? null) : 0,
      tax_amount_minor: body.apply_tax ? (taxFieldsRes.tax_amount_minor ?? null) : "0",
      settle_tax_immediately: body.apply_tax
        ? Boolean(taxFieldsRes.settle_tax_immediately)
        : false,
      reason: reason.reason,
      idempotency_key: idem.idempotency_key,
    },
  };
}

// 2c. Settle Tax Entries & Reverse Tax Settlement (`/api/vendor-finance/tax-settlements*`)
export type SettleTaxEntriesBody = {
  tax_type: VendorFinanceTaxType;
  entry_ids: readonly string[];
  paid_date: string;
  period_id: string | null;
  reference_document_no: string | null;
  reason: string;
  idempotency_key: string;
};

export function parseSettleTaxEntriesBody(
  body: unknown,
  idempotencyHeader: string | null,
):
  | { ok: true; value: SettleTaxEntriesBody }
  | { ok: false; code: VendorFinanceErrorCode } {
  const forbidden = checkForbiddenVendorFinanceClientFields(body);
  if (!forbidden.ok) return forbidden;
  if (
    !isRecord(body) ||
    !requiredAndOptionalKeysOnly(
      body,
      ["tax_type", "entry_ids", "paid_date", "reason", "idempotency_key"],
      ["period_id", "reference_document_no"],
    )
  ) {
    return { ok: false, code: "VENDOR_FINANCE_PAYLOAD_INVALID" };
  }

  if (body.tax_type !== "VAT" && body.tax_type !== "TNCN") {
    return { ok: false, code: "VENDOR_FINANCE_TAX_TYPE_INVALID" };
  }

  if (!Array.isArray(body.entry_ids) || body.entry_ids.length < 1) {
    return { ok: false, code: "VENDOR_FINANCE_TAX_SETTLEMENT_EMPTY" };
  }
  if (body.entry_ids.length > MAX_VENDOR_FINANCE_TAX_SETTLEMENT_ITEMS) {
    return { ok: false, code: "VENDOR_FINANCE_BATCH_LIMIT_EXCEEDED" };
  }

  const normalizedIds: string[] = [];
  const seenIds = new Set<string>();
  for (const rawId of body.entry_ids) {
    if (typeof rawId !== "string" || !UUID_REGEX.test(rawId)) {
      return { ok: false, code: "VENDOR_FINANCE_ENTRY_INVALID" };
    }
    const lower = rawId.toLowerCase();
    if (seenIds.has(lower)) {
      return { ok: false, code: "VENDOR_FINANCE_TAX_SETTLEMENT_DUPLICATE_ENTRY" };
    }
    seenIds.add(lower);
    normalizedIds.push(lower);
  }

  const paidDate = parseBusinessCalendarDate(body.paid_date);
  if (!paidDate.ok) return paidDate;

  const periodRes = parseOptionalPeriodId(body.period_id);
  if (!periodRes.ok) return periodRes;

  const refDocRes = parseOptionalReferenceDocumentNo(body.reference_document_no);
  if (!refDocRes.ok) return refDocRes;

  const reason = parseReasonText(body.reason);
  if (!reason.ok) return reason;

  const idem = resolveIdempotencyKey(idempotencyHeader, body.idempotency_key);
  if (!idem.ok) return idem;

  return {
    ok: true,
    value: {
      tax_type: body.tax_type,
      entry_ids: normalizedIds,
      paid_date: paidDate.date,
      period_id: periodRes.period_id,
      reference_document_no: refDocRes.reference_document_no,
      reason: reason.reason,
      idempotency_key: idem.idempotency_key,
    },
  };
}

export type ReverseTaxSettlementBody = {
  paid_date: string | null;
  reason: string;
  idempotency_key: string;
};

export function parseReverseTaxSettlementBody(
  body: unknown,
  idempotencyHeader: string | null,
):
  | { ok: true; value: ReverseTaxSettlementBody }
  | { ok: false; code: VendorFinanceErrorCode } {
  const forbidden = checkForbiddenVendorFinanceClientFields(body);
  if (!forbidden.ok) return forbidden;
  if (
    !isRecord(body) ||
    !requiredAndOptionalKeysOnly(body, ["reason", "idempotency_key"], ["paid_date"])
  ) {
    return { ok: false, code: "VENDOR_FINANCE_PAYLOAD_INVALID" };
  }

  let paidDate: string | null = null;
  if (body.paid_date !== undefined && body.paid_date !== null && body.paid_date !== "") {
    const parsedDate = parseBusinessCalendarDate(body.paid_date);
    if (!parsedDate.ok) return parsedDate;
    paidDate = parsedDate.date;
  }

  const reason = parseReasonText(body.reason);
  if (!reason.ok) return reason;

  const idem = resolveIdempotencyKey(idempotencyHeader, body.idempotency_key);
  if (!idem.ok) return idem;

  return {
    ok: true,
    value: {
      paid_date: paidDate,
      reason: reason.reason,
      idempotency_key: idem.idempotency_key,
    },
  };
}

// 3. Retired Opening Balance Batch types (kept solely for pre-v2 PGlite migration test fixtures)
export type OpeningBatchItemInput = {
  vendor_id: string;
  entry_type: OpeningVendorFinanceEntryType;
  amount_minor: string;
};

// 3b. Global Accounting Periods (`POST /api/vendor-finance/periods`, `/[periodId]/update`, `/delete`, `/close`, `/reopen`)
export type CreateAccountingPeriodBody = {
  period_code?: string | null;
  label: string;
  start_date: string;
  end_date: string;
  idempotency_key: string;
};

export function parseCreateAccountingPeriodBody(
  body: unknown,
  idempotencyHeader: string | null,
):
  | { ok: true; value: CreateAccountingPeriodBody }
  | { ok: false; code: VendorFinanceErrorCode } {
  const forbidden = checkForbiddenVendorFinanceClientFields(body);
  if (!forbidden.ok) return forbidden;
  if (
    !isRecord(body) ||
    !requiredAndOptionalKeysOnly(
      body,
      ["label", "start_date", "end_date", "idempotency_key"],
      ["period_code"],
    )
  ) {
    return { ok: false, code: "VENDOR_FINANCE_PAYLOAD_INVALID" };
  }
  if (body.period_code !== undefined && body.period_code !== null && typeof body.period_code !== "string") {
    return { ok: false, code: "FINANCE_PERIOD_CODE_INVALID" };
  }
  if (typeof body.label !== "string") {
    return { ok: false, code: "FINANCE_PERIOD_LABEL_INVALID" };
  }
  const label = body.label.trim();
  if (label.length === 0 || label.length > 128 || FORBIDDEN_TEXT_CONTROL_CHARS.test(label)) {
    return { ok: false, code: "FINANCE_PERIOD_LABEL_INVALID" };
  }
  const startDate = parseBusinessCalendarDate(body.start_date);
  if (!startDate.ok) return startDate;
  const endDate = parseBusinessCalendarDate(body.end_date);
  if (!endDate.ok) return endDate;
  if (endDate.date < startDate.date) {
    return { ok: false, code: "VENDOR_FINANCE_DATE_INVALID" };
  }
  const idem = resolveIdempotencyKey(idempotencyHeader, body.idempotency_key);
  if (!idem.ok) return idem;
  return {
    ok: true,
    value: {
      period_code: null,
      label,
      start_date: startDate.date,
      end_date: endDate.date,
      idempotency_key: idem.idempotency_key,
    },
  };
}

export type UpdateAccountingPeriodBody = {
  expected_version: number;
  label: string;
  start_date: string;
  end_date: string;
  reason: string | null;
  idempotency_key: string;
};

export function parseUpdateAccountingPeriodBody(
  body: unknown,
  idempotencyHeader: string | null,
):
  | { ok: true; value: UpdateAccountingPeriodBody }
  | { ok: false; code: VendorFinanceErrorCode } {
  const forbidden = checkForbiddenVendorFinanceClientFields(body);
  if (!forbidden.ok) return forbidden;
  if (
    !isRecord(body) ||
    !requiredAndOptionalKeysOnly(
      body,
      ["expected_version", "label", "start_date", "end_date", "idempotency_key"],
      ["reason"],
    )
  ) {
    return { ok: false, code: "VENDOR_FINANCE_PAYLOAD_INVALID" };
  }
  if (
    typeof body.expected_version !== "number" ||
    !Number.isSafeInteger(body.expected_version) ||
    body.expected_version < 1
  ) {
    return { ok: false, code: "FINANCE_PERIOD_INVALID" };
  }
  if (typeof body.label !== "string") {
    return { ok: false, code: "FINANCE_PERIOD_LABEL_INVALID" };
  }
  const label = body.label.trim();
  if (label.length === 0 || label.length > 128 || FORBIDDEN_TEXT_CONTROL_CHARS.test(label)) {
    return { ok: false, code: "FINANCE_PERIOD_LABEL_INVALID" };
  }
  const startDate = parseBusinessCalendarDate(body.start_date);
  if (!startDate.ok) return startDate;
  const endDate = parseBusinessCalendarDate(body.end_date);
  if (!endDate.ok) return endDate;
  if (endDate.date < startDate.date) {
    return { ok: false, code: "VENDOR_FINANCE_DATE_INVALID" };
  }
  let reason: string | null = null;
  if (body.reason !== undefined && body.reason !== null) {
    if (typeof body.reason !== "string") {
      return { ok: false, code: "VENDOR_FINANCE_REASON_INVALID" };
    }
    const trimmed = body.reason.trim();
    if (trimmed.length > 0) {
      const parsedReason = parseReasonText(trimmed);
      if (!parsedReason.ok) return parsedReason;
      reason = parsedReason.reason;
    }
  }
  const idem = resolveIdempotencyKey(idempotencyHeader, body.idempotency_key);
  if (!idem.ok) return idem;
  return {
    ok: true,
    value: {
      expected_version: body.expected_version,
      label,
      start_date: startDate.date,
      end_date: endDate.date,
      reason,
      idempotency_key: idem.idempotency_key,
    },
  };
}

export type DeleteAccountingPeriodBody = {
  expected_version: number;
  reason: string | null;
  idempotency_key: string;
};

export function parseDeleteAccountingPeriodBody(
  body: unknown,
  idempotencyHeader: string | null,
):
  | { ok: true; value: DeleteAccountingPeriodBody }
  | { ok: false; code: VendorFinanceErrorCode } {
  const forbidden = checkForbiddenVendorFinanceClientFields(body);
  if (!forbidden.ok) return forbidden;
  if (
    !isRecord(body) ||
    !requiredAndOptionalKeysOnly(body, ["expected_version", "idempotency_key"], ["reason"])
  ) {
    return { ok: false, code: "VENDOR_FINANCE_PAYLOAD_INVALID" };
  }
  if (
    typeof body.expected_version !== "number" ||
    !Number.isSafeInteger(body.expected_version) ||
    body.expected_version < 1
  ) {
    return { ok: false, code: "FINANCE_PERIOD_INVALID" };
  }
  let reason: string | null = null;
  if (body.reason !== undefined && body.reason !== null) {
    if (typeof body.reason !== "string") {
      return { ok: false, code: "VENDOR_FINANCE_REASON_INVALID" };
    }
    const trimmed = body.reason.trim();
    if (trimmed.length > 0) {
      const parsedReason = parseReasonText(trimmed);
      if (!parsedReason.ok) return parsedReason;
      reason = parsedReason.reason;
    }
  }
  const idem = resolveIdempotencyKey(idempotencyHeader, body.idempotency_key);
  if (!idem.ok) return idem;
  return {
    ok: true,
    value: {
      expected_version: body.expected_version,
      reason,
      idempotency_key: idem.idempotency_key,
    },
  };
}

export type CloseAccountingPeriodBody = {
  expected_version: number;
  reason: string | null;
  idempotency_key: string;
};

export function parseCloseAccountingPeriodBody(
  body: unknown,
  idempotencyHeader: string | null,
):
  | { ok: true; value: CloseAccountingPeriodBody }
  | { ok: false; code: VendorFinanceErrorCode } {
  const forbidden = checkForbiddenVendorFinanceClientFields(body);
  if (!forbidden.ok) return forbidden;
  if (
    !isRecord(body) ||
    !requiredAndOptionalKeysOnly(body, ["expected_version", "idempotency_key"], ["reason"])
  ) {
    return { ok: false, code: "VENDOR_FINANCE_PAYLOAD_INVALID" };
  }
  if (
    typeof body.expected_version !== "number" ||
    !Number.isSafeInteger(body.expected_version) ||
    body.expected_version < 1
  ) {
    return { ok: false, code: "FINANCE_PERIOD_INVALID" };
  }
  let reason: string | null = null;
  if (body.reason !== undefined && body.reason !== null) {
    if (typeof body.reason !== "string") {
      return { ok: false, code: "VENDOR_FINANCE_REASON_INVALID" };
    }
    const trimmed = body.reason.trim();
    if (trimmed.length > 0) {
      const parsedReason = parseReasonText(trimmed);
      if (!parsedReason.ok) return parsedReason;
      reason = parsedReason.reason;
    }
  }
  const idem = resolveIdempotencyKey(idempotencyHeader, body.idempotency_key);
  if (!idem.ok) return idem;
  return {
    ok: true,
    value: {
      expected_version: body.expected_version,
      reason,
      idempotency_key: idem.idempotency_key,
    },
  };
}

export type ReopenAccountingPeriodBody = {
  expected_version: number;
  reason: string;
  idempotency_key: string;
};

export function parseReopenAccountingPeriodBody(
  body: unknown,
  idempotencyHeader: string | null,
):
  | { ok: true; value: ReopenAccountingPeriodBody }
  | { ok: false; code: VendorFinanceErrorCode } {
  const forbidden = checkForbiddenVendorFinanceClientFields(body);
  if (!forbidden.ok) return forbidden;
  if (
    !isRecord(body) ||
    !exactKeys(body, ["expected_version", "reason", "idempotency_key"])
  ) {
    return { ok: false, code: "VENDOR_FINANCE_PAYLOAD_INVALID" };
  }
  if (
    typeof body.expected_version !== "number" ||
    !Number.isSafeInteger(body.expected_version) ||
    body.expected_version < 1
  ) {
    return { ok: false, code: "FINANCE_PERIOD_INVALID" };
  }
  const reason = parseReasonText(body.reason);
  if (!reason.ok) return reason;
  const idem = resolveIdempotencyKey(idempotencyHeader, body.idempotency_key);
  if (!idem.ok) return idem;
  return {
    ok: true,
    value: {
      expected_version: body.expected_version,
      reason: reason.reason,
      idempotency_key: idem.idempotency_key,
    },
  };
}

// 4. Create Reconciliation (`POST /api/vendor-finance/vendors/[vendorId]/reconciliations`)
export type CreateVendorReconciliationBody = {
  partner_kind: VendorFinancePartnerKind;
  project_id: string;
  accountant_ref: string | null;
  contract_type: VendorFinanceContractType;
  as_of_date: string;
  confirmed_balance_minor: string;
  reason: string;
  idempotency_key: string;
};

export function parseCreateVendorReconciliationBody(
  body: unknown,
  idempotencyHeader: string | null,
):
  | { ok: true; value: CreateVendorReconciliationBody }
  | { ok: false; code: VendorFinanceErrorCode } {
  const forbidden = checkForbiddenVendorFinanceClientFields(body);
  if (!forbidden.ok) return forbidden;
  if (
    !isRecord(body) ||
    !allowedKeysOnly(body, [
      "partner_kind",
      "project_id",
      "accountant_ref",
      "contract_type",
      "as_of_date",
      "confirmed_balance_minor",
      "reason",
      "idempotency_key",
    ]) ||
    !("project_id" in body) ||
    !("contract_type" in body) ||
    !("as_of_date" in body) ||
    !("confirmed_balance_minor" in body) ||
    !("reason" in body) ||
    !("idempotency_key" in body)
  ) {
    return { ok: false, code: "VENDOR_FINANCE_PAYLOAD_INVALID" };
  }

  const partnerKindRes = parseOptionalSinglePartnerKindValue(body.partner_kind);
  if (!partnerKindRes.ok) return partnerKindRes;

  const projectId = parseProjectIdParam(body.project_id);
  if (!projectId.ok) return projectId;

  let accountantRef: string | null = null;
  if (body.accountant_ref !== undefined && body.accountant_ref !== null) {
    if (typeof body.accountant_ref !== "string" || !UUID_REGEX.test(body.accountant_ref)) {
      return { ok: false, code: "VENDOR_FINANCE_PAYLOAD_INVALID" };
    }
    accountantRef = body.accountant_ref.toLowerCase();
  }

  if (
    typeof body.contract_type !== "string" ||
    !(VENDOR_FINANCE_CONTRACT_TYPES as readonly string[]).includes(body.contract_type)
  ) {
    return { ok: false, code: "VENDOR_FINANCE_CONTRACT_TYPE_INVALID" };
  }

  const asOfDate = parseBusinessCalendarDate(body.as_of_date);
  if (!asOfDate.ok) return asOfDate;

  const confirmed = parseSignedMinorAmount(body.confirmed_balance_minor);
  if (!confirmed.ok) return confirmed;

  const reason = parseReasonText(body.reason);
  if (!reason.ok) return reason;

  const idem = resolveIdempotencyKey(idempotencyHeader, body.idempotency_key);
  if (!idem.ok) return idem;

  return {
    ok: true,
    value: {
      partner_kind: partnerKindRes.partner_kind,
      project_id: projectId.project_id,
      accountant_ref: accountantRef,
      contract_type: body.contract_type as VendorFinanceContractType,
      as_of_date: asOfDate.date,
      confirmed_balance_minor: confirmed.canonical,
      reason: reason.reason,
      idempotency_key: idem.idempotency_key,
    },
  };
}

// 4b. Classify Unclassified Sub-Ledger (`POST /api/vendor-finance/vendors/[vendorId]/classify-contract-type`)
export type ClassifyVendorSubLedgerBody = {
  partner_kind: VendorFinancePartnerKind;
  project_id: string;
  accountant_ref: string | null;
  target_contract_type: ClassifiedVendorFinanceContractType;
  reason: string;
  idempotency_key: string;
};

export function parseClassifyVendorSubLedgerBody(
  body: unknown,
  idempotencyHeader: string | null,
):
  | { ok: true; value: ClassifyVendorSubLedgerBody }
  | { ok: false; code: VendorFinanceErrorCode } {
  const forbidden = checkForbiddenVendorFinanceClientFields(body);
  if (!forbidden.ok) return forbidden;
  if (
    !isRecord(body) ||
    !allowedKeysOnly(body, [
      "partner_kind",
      "project_id",
      "accountant_ref",
      "target_contract_type",
      "reason",
      "idempotency_key",
    ]) ||
    !("project_id" in body) ||
    !("target_contract_type" in body) ||
    !("reason" in body) ||
    !("idempotency_key" in body)
  ) {
    return { ok: false, code: "VENDOR_FINANCE_PAYLOAD_INVALID" };
  }

  const partnerKindRes = parseOptionalSinglePartnerKindValue(body.partner_kind);
  if (!partnerKindRes.ok) return partnerKindRes;

  const projectId = parseProjectIdParam(body.project_id);
  if (!projectId.ok) return projectId;

  let accountantRef: string | null = null;
  if (body.accountant_ref !== undefined && body.accountant_ref !== null) {
    if (typeof body.accountant_ref !== "string" || !UUID_REGEX.test(body.accountant_ref)) {
      return { ok: false, code: "VENDOR_FINANCE_PAYLOAD_INVALID" };
    }
    accountantRef = body.accountant_ref.toLowerCase();
  }

  if (
    typeof body.target_contract_type !== "string" ||
    !(CLASSIFIED_VENDOR_FINANCE_CONTRACT_TYPES as readonly string[]).includes(
      body.target_contract_type,
    )
  ) {
    return { ok: false, code: "VENDOR_FINANCE_CONTRACT_TYPE_INVALID" };
  }

  const reason = parseReasonText(body.reason);
  if (!reason.ok) return reason;

  const idem = resolveIdempotencyKey(idempotencyHeader, body.idempotency_key);
  if (!idem.ok) return idem;

  return {
    ok: true,
    value: {
      partner_kind: partnerKindRes.partner_kind,
      project_id: projectId.project_id,
      accountant_ref: accountantRef,
      target_contract_type: body.target_contract_type as ClassifiedVendorFinanceContractType,
      reason: reason.reason,
      idempotency_key: idem.idempotency_key,
    },
  };
}

// 4c. Update Partner Tax Type (`POST /api/vendor-finance/vendors/[vendorId]/tax-type`)
export const VENDOR_FINANCE_TAX_TYPE_REASON_MAX_LENGTH = 500;

export type UpdatePartnerTaxTypeBody = {
  partner_kind?: VendorFinancePartnerKind;
  tax_type: VendorFinanceTaxType | null;
  default_tax_rate_bps?: number | null;
  reason?: string | null;
  idempotency_key?: string;
};

export type ParsedUpdatePartnerTaxTypeBody = {
  partner_kind: VendorFinancePartnerKind;
  tax_type: VendorFinanceTaxType | null;
  default_tax_rate_bps?: number | null;
  reason: string | null;
  idempotency_key: string;
};

export function parseUpdatePartnerTaxTypeBody(
  body: unknown,
  idempotencyHeader: string | null,
):
  | { ok: true; value: ParsedUpdatePartnerTaxTypeBody }
  | { ok: false; code: VendorFinanceErrorCode } {
  const forbidden = checkForbiddenVendorFinanceClientFields(body);
  if (!forbidden.ok) return forbidden;
  if (
    !isRecord(body) ||
    !requiredAndOptionalKeysOnly(
      body,
      ["tax_type"],
      ["partner_kind", "default_tax_rate_bps", "reason", "idempotency_key"],
    )
  ) {
    return { ok: false, code: "VENDOR_FINANCE_PAYLOAD_INVALID" };
  }

  const partnerKindRes = parseOptionalSinglePartnerKindValue(body.partner_kind);
  if (!partnerKindRes.ok) return partnerKindRes;

  const taxType = nullableTaxTypeVal(body.tax_type);
  if (taxType === undefined) {
    return { ok: false, code: "VENDOR_FINANCE_TAX_TYPE_INVALID" };
  }

  const hasRateBps = "default_tax_rate_bps" in body && body.default_tax_rate_bps !== undefined;
  let defaultTaxRateBps: number | null | undefined;
  if (hasRateBps) {
    if (body.default_tax_rate_bps === null) {
      defaultTaxRateBps = null;
    } else if (
      typeof body.default_tax_rate_bps === "number" &&
      Number.isSafeInteger(body.default_tax_rate_bps) &&
      body.default_tax_rate_bps >= 0 &&
      body.default_tax_rate_bps <= 10000 &&
      !(taxType === null && body.default_tax_rate_bps !== 0)
    ) {
      defaultTaxRateBps = body.default_tax_rate_bps;
    } else {
      return { ok: false, code: "VENDOR_FINANCE_TAX_RATE_INVALID" };
    }
  }

  let reason: string | null = null;
  if (body.reason !== undefined && body.reason !== null) {
    if (typeof body.reason !== "string") {
      return { ok: false, code: "VENDOR_FINANCE_REASON_INVALID" };
    }
    const trimmed = body.reason.trim();
    if (trimmed.length > 0) {
      if (
        trimmed.length > VENDOR_FINANCE_TAX_TYPE_REASON_MAX_LENGTH ||
        FORBIDDEN_TEXT_CONTROL_CHARS.test(trimmed)
      ) {
        return { ok: false, code: "VENDOR_FINANCE_REASON_INVALID" };
      }
      reason = trimmed;
    }
  }

  let idempotencyKey: string;
  if ("idempotency_key" in body && body.idempotency_key !== undefined) {
    const idem = resolveIdempotencyKey(idempotencyHeader, body.idempotency_key);
    if (!idem.ok) return idem;
    idempotencyKey = idem.idempotency_key;
  } else {
    if (typeof idempotencyHeader !== "string" || !UUID_REGEX.test(idempotencyHeader.trim())) {
      return { ok: false, code: "IDEMPOTENCY_KEY_INVALID" };
    }
    idempotencyKey = idempotencyHeader.trim().toLowerCase();
  }

  return {
    ok: true,
    value: {
      partner_kind: partnerKindRes.partner_kind,
      tax_type: taxType,
      ...(hasRateBps ? { default_tax_rate_bps: defaultTaxRateBps } : {}),
      reason,
      idempotency_key: idempotencyKey,
    },
  };
}

// 5. Evidence Reserve & Finalize (`POST /api/vendor-finance/evidence/reserve` & `/finalize`)
export type ReserveVendorFinanceEvidenceBody = {
  target_kind: VendorFinanceEvidenceTargetKind;
  target_id: string;
  mime_type: VendorFinanceEvidenceMimeType;
  size_bytes: number;
  checksum_sha256: string;
  idempotency_key: string;
};

export function parseReserveVendorFinanceEvidenceBody(
  body: unknown,
  idempotencyHeader: string | null,
):
  | { ok: true; value: ReserveVendorFinanceEvidenceBody }
  | { ok: false; code: VendorFinanceErrorCode } {
  const forbidden = checkForbiddenVendorFinanceClientFields(body);
  if (!forbidden.ok) return forbidden;
  if (
    !isRecord(body) ||
    !exactKeys(body, [
      "target_kind",
      "target_id",
      "mime_type",
      "size_bytes",
      "checksum_sha256",
      "idempotency_key",
    ])
  ) {
    return { ok: false, code: "VENDOR_FINANCE_PAYLOAD_INVALID" };
  }

  if (
    typeof body.target_kind !== "string" ||
    !(VENDOR_FINANCE_EVIDENCE_TARGET_KINDS as readonly string[]).includes(body.target_kind) ||
    typeof body.target_id !== "string" ||
    !UUID_REGEX.test(body.target_id)
  ) {
    return { ok: false, code: "VENDOR_FINANCE_EVIDENCE_TARGET_INVALID" };
  }

  if (
    typeof body.mime_type !== "string" ||
    !(VENDOR_FINANCE_EVIDENCE_MIME_TYPES as readonly string[]).includes(body.mime_type)
  ) {
    return { ok: false, code: "VENDOR_FINANCE_EVIDENCE_MIME_INVALID" };
  }

  if (
    typeof body.size_bytes !== "number" ||
    !Number.isSafeInteger(body.size_bytes) ||
    body.size_bytes < 1 ||
    body.size_bytes > VENDOR_FINANCE_EVIDENCE_MAX_BYTES
  ) {
    return { ok: false, code: "VENDOR_FINANCE_EVIDENCE_SIZE_INVALID" };
  }

  if (typeof body.checksum_sha256 !== "string" || !SHA256_HEX_REGEX.test(body.checksum_sha256)) {
    return { ok: false, code: "VENDOR_FINANCE_EVIDENCE_CHECKSUM_INVALID" };
  }

  const idem = resolveIdempotencyKey(idempotencyHeader, body.idempotency_key);
  if (!idem.ok) return idem;

  return {
    ok: true,
    value: {
      target_kind: body.target_kind as VendorFinanceEvidenceTargetKind,
      target_id: body.target_id.toLowerCase(),
      mime_type: body.mime_type as VendorFinanceEvidenceMimeType,
      size_bytes: body.size_bytes,
      checksum_sha256: body.checksum_sha256.toLowerCase(),
      idempotency_key: idem.idempotency_key,
    },
  };
}

export function parseFinalizeVendorFinanceEvidenceBody(
  body: unknown,
): { ok: true } | { ok: false; code: VendorFinanceErrorCode } {
  const forbidden = checkForbiddenVendorFinanceClientFields(body);
  if (!forbidden.ok) return forbidden;
  if (!isRecord(body) || !exactKeys(body, [])) {
    return { ok: false, code: "VENDOR_FINANCE_PAYLOAD_INVALID" };
  }
  return { ok: true };
}

function resolveVendorFinanceBusinessTodayVn(todayVn?: string | null): string {
  if (typeof todayVn === "string" && isRealCalendarDate(todayVn)) {
    return todayVn;
  }
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Ho_Chi_Minh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

// 6. Full-Admin Project Accountant Assignment & End
export type AssignProjectAccountantBody = {
  project_id: string;
  accountant_ref: string;
  valid_from: string | null;
  expected_version: number;
  reason: string;
  idempotency_key: string;
};

export function parseAssignProjectAccountantBody(
  body: unknown,
  idempotencyHeader: string | null,
  todayVn?: string | null,
):
  | { ok: true; value: AssignProjectAccountantBody }
  | { ok: false; code: VendorFinanceErrorCode } {
  const forbidden = checkForbiddenVendorFinanceClientFields(body);
  if (!forbidden.ok) return forbidden;
  if (
    !isRecord(body) ||
    !allowedKeysOnly(body, [
      "project_id",
      "accountant_ref",
      "valid_from",
      "expected_version",
      "reason",
      "idempotency_key",
    ]) ||
    !("project_id" in body) ||
    !("accountant_ref" in body) ||
    !("expected_version" in body) ||
    !("reason" in body) ||
    !("idempotency_key" in body)
  ) {
    return { ok: false, code: "VENDOR_FINANCE_PAYLOAD_INVALID" };
  }

  const projectId = parseProjectIdParam(body.project_id);
  if (!projectId.ok) return projectId;

  if (typeof body.accountant_ref !== "string" || !UUID_REGEX.test(body.accountant_ref)) {
    return { ok: false, code: "VENDOR_FINANCE_ASSIGNMENT_INVALID" };
  }

  const businessToday = resolveVendorFinanceBusinessTodayVn(todayVn);
  let validFrom: string | null = null;
  if (body.valid_from !== undefined && body.valid_from !== null) {
    const parsedDate = parseBusinessCalendarDate(body.valid_from);
    if (!parsedDate.ok) return parsedDate;
    if (parsedDate.date !== businessToday) {
      return { ok: false, code: "VENDOR_FINANCE_DATE_INVALID" };
    }
    validFrom = parsedDate.date;
  }

  if (
    typeof body.expected_version !== "number" ||
    !Number.isSafeInteger(body.expected_version) ||
    body.expected_version < 0
  ) {
    return { ok: false, code: "VENDOR_FINANCE_ASSIGNMENT_INVALID" };
  }

  const reason = parseReasonText(body.reason);
  if (!reason.ok) return reason;

  const idem = resolveIdempotencyKey(idempotencyHeader, body.idempotency_key);
  if (!idem.ok) return idem;

  return {
    ok: true,
    value: {
      project_id: projectId.project_id,
      accountant_ref: body.accountant_ref.toLowerCase(),
      valid_from: validFrom,
      expected_version: body.expected_version,
      reason: reason.reason,
      idempotency_key: idem.idempotency_key,
    },
  };
}

export type EndProjectAccountantBody = {
  expected_version: number;
  valid_to: string | null;
  reason: string;
  idempotency_key: string;
};

export function parseEndProjectAccountantBody(
  body: unknown,
  idempotencyHeader: string | null,
  todayVn?: string | null,
):
  | { ok: true; value: EndProjectAccountantBody }
  | { ok: false; code: VendorFinanceErrorCode } {
  const forbidden = checkForbiddenVendorFinanceClientFields(body);
  if (!forbidden.ok) return forbidden;
  if (
    !isRecord(body) ||
    !allowedKeysOnly(body, ["expected_version", "valid_to", "reason", "idempotency_key"]) ||
    !("expected_version" in body) ||
    !("reason" in body) ||
    !("idempotency_key" in body)
  ) {
    return { ok: false, code: "VENDOR_FINANCE_PAYLOAD_INVALID" };
  }

  if (
    typeof body.expected_version !== "number" ||
    !Number.isSafeInteger(body.expected_version) ||
    body.expected_version < 1
  ) {
    return { ok: false, code: "VENDOR_FINANCE_ASSIGNMENT_INVALID" };
  }

  const businessToday = resolveVendorFinanceBusinessTodayVn(todayVn);
  let validTo: string | null = null;
  if (body.valid_to !== undefined && body.valid_to !== null) {
    const parsedDate = parseBusinessCalendarDate(body.valid_to);
    if (!parsedDate.ok) return parsedDate;
    if (parsedDate.date !== businessToday) {
      return { ok: false, code: "VENDOR_FINANCE_DATE_INVALID" };
    }
    validTo = parsedDate.date;
  }

  const reason = parseReasonText(body.reason);
  if (!reason.ok) return reason;

  const idem = resolveIdempotencyKey(idempotencyHeader, body.idempotency_key);
  if (!idem.ok) return idem;

  return {
    ok: true,
    value: {
      expected_version: body.expected_version,
      valid_to: validTo,
      reason: reason.reason,
      idempotency_key: idem.idempotency_key,
    },
  };
}

export type AssignGlobalRoleBody = {
  account_ref: string;
  role_code: VendorFinanceGlobalRoleCode;
  valid_from: string | null;
  expected_version: number;
  reason: string;
  idempotency_key: string;
};

export function parseAssignGlobalRoleBody(
  body: unknown,
  idempotencyHeader: string | null,
  todayVn?: string | null,
):
  | { ok: true; value: AssignGlobalRoleBody }
  | { ok: false; code: VendorFinanceErrorCode } {
  const forbidden = checkForbiddenVendorFinanceClientFields(body);
  if (!forbidden.ok) return forbidden;
  if (
    !isRecord(body) ||
    !allowedKeysOnly(body, [
      "account_ref",
      "role_code",
      "valid_from",
      "expected_version",
      "reason",
      "idempotency_key",
    ]) ||
    !("account_ref" in body) ||
    !("role_code" in body) ||
    !("expected_version" in body) ||
    !("reason" in body) ||
    !("idempotency_key" in body)
  ) {
    return { ok: false, code: "VENDOR_FINANCE_PAYLOAD_INVALID" };
  }

  if (typeof body.account_ref !== "string" || !UUID_REGEX.test(body.account_ref)) {
    return { ok: false, code: "VENDOR_FINANCE_GLOBAL_ROLE_INVALID" };
  }

  if (
    typeof body.role_code !== "string" ||
    !(VENDOR_FINANCE_GLOBAL_ROLE_CODES as readonly string[]).includes(body.role_code)
  ) {
    return { ok: false, code: "VENDOR_FINANCE_GLOBAL_ROLE_INVALID" };
  }

  const businessToday = resolveVendorFinanceBusinessTodayVn(todayVn);
  let validFrom: string | null = null;
  if (body.valid_from !== undefined && body.valid_from !== null) {
    const parsedDate = parseBusinessCalendarDate(body.valid_from);
    if (!parsedDate.ok) return parsedDate;
    if (parsedDate.date !== businessToday) {
      return { ok: false, code: "VENDOR_FINANCE_DATE_INVALID" };
    }
    validFrom = parsedDate.date;
  }

  if (
    typeof body.expected_version !== "number" ||
    !Number.isSafeInteger(body.expected_version) ||
    body.expected_version < 0
  ) {
    return { ok: false, code: "VENDOR_FINANCE_GLOBAL_ROLE_INVALID" };
  }

  const reason = parseReasonText(body.reason);
  if (!reason.ok) return reason;

  const idem = resolveIdempotencyKey(idempotencyHeader, body.idempotency_key);
  if (!idem.ok) return idem;

  return {
    ok: true,
    value: {
      account_ref: body.account_ref.toLowerCase(),
      role_code: body.role_code as VendorFinanceGlobalRoleCode,
      valid_from: validFrom,
      expected_version: body.expected_version,
      reason: reason.reason,
      idempotency_key: idem.idempotency_key,
    },
  };
}

export type EndGlobalRoleBody = {
  expected_version: number;
  valid_to: string | null;
  reason: string;
  idempotency_key: string;
};

export function parseEndGlobalRoleBody(
  body: unknown,
  idempotencyHeader: string | null,
  todayVn?: string | null,
):
  | { ok: true; value: EndGlobalRoleBody }
  | { ok: false; code: VendorFinanceErrorCode } {
  const parsed = parseEndProjectAccountantBody(body, idempotencyHeader, todayVn);
  if (!parsed.ok && parsed.code === "VENDOR_FINANCE_ASSIGNMENT_INVALID") {
    return { ok: false, code: "VENDOR_FINANCE_GLOBAL_ROLE_INVALID" };
  }
  return parsed;
}

// 7. VFIN-04 Shared Vendor Advance & Offset Mutation Bodies
export type FundSharedAdvanceBody = {
  partner_kind: VendorFinancePartnerKind;
  amount_minor: string;
  effective_date: string;
  reason: string;
  idempotency_key: string;
};

export function parseFundSharedAdvanceBody(
  body: unknown,
  idempotencyHeader: string | null,
):
  | { ok: true; value: FundSharedAdvanceBody }
  | { ok: false; code: VendorFinanceErrorCode } {
  const forbidden = checkForbiddenVendorFinanceClientFields(body);
  if (!forbidden.ok) return forbidden;
  if (
    isRecord(body) &&
    ("project_id" in body || "accountant_ref" in body || "contract_type" in body)
  ) {
    return { ok: false, code: "CLIENT_AUTHORITY_FIELD_FORBIDDEN" };
  }
  if (
    !isRecord(body) ||
    !requiredAndOptionalKeysOnly(
      body,
      ["amount_minor", "effective_date", "reason", "idempotency_key"],
      ["partner_kind"],
    )
  ) {
    return { ok: false, code: "VENDOR_FINANCE_PAYLOAD_INVALID" };
  }

  const partnerKindRes = parseOptionalSinglePartnerKindValue(body.partner_kind);
  if (!partnerKindRes.ok) return partnerKindRes;

  const amount = parsePositiveMinorAmount(body.amount_minor);
  if (!amount.ok) return amount;

  const effectiveDate = parseBusinessCalendarDate(body.effective_date);
  if (!effectiveDate.ok) return effectiveDate;

  const reason = parseReasonText(body.reason);
  if (!reason.ok) return reason;

  const idem = resolveIdempotencyKey(idempotencyHeader, body.idempotency_key);
  if (!idem.ok) return idem;

  return {
    ok: true,
    value: {
      partner_kind: partnerKindRes.partner_kind,
      amount_minor: amount.canonical,
      effective_date: effectiveDate.date,
      reason: reason.reason,
      idempotency_key: idem.idempotency_key,
    },
  };
}

export type RecordVendorRefundBody = FundSharedAdvanceBody;

export function parseRecordVendorRefundBody(
  body: unknown,
  idempotencyHeader: string | null,
):
  | { ok: true; value: RecordVendorRefundBody }
  | { ok: false; code: VendorFinanceErrorCode } {
  return parseFundSharedAdvanceBody(body, idempotencyHeader);
}

export type ApplySharedAdvanceOffsetBody = {
  partner_kind: VendorFinancePartnerKind;
  project_id: string;
  period_id: string | null;
  contract_type: ClassifiedVendorFinanceContractType;
  amount_minor: string;
  effective_date: string;
  reference_document_no: string | null;
  reason: string;
  idempotency_key: string;
};

export function parseApplySharedAdvanceOffsetBody(
  body: unknown,
  idempotencyHeader: string | null,
):
  | { ok: true; value: ApplySharedAdvanceOffsetBody }
  | { ok: false; code: VendorFinanceErrorCode } {
  const forbidden = checkForbiddenVendorFinanceClientFields(body);
  if (!forbidden.ok) return forbidden;
  if (
    !isRecord(body) ||
    !requiredAndOptionalKeysOnly(
      body,
      [
        "project_id",
        "contract_type",
        "amount_minor",
        "effective_date",
        "reason",
        "idempotency_key",
      ],
      ["partner_kind", "period_id", "reference_document_no"],
    )
  ) {
    return { ok: false, code: "VENDOR_FINANCE_PAYLOAD_INVALID" };
  }

  const partnerKindRes = parseOptionalSinglePartnerKindValue(body.partner_kind);
  if (!partnerKindRes.ok) return partnerKindRes;

  const projectId = parseProjectIdParam(body.project_id);
  if (!projectId.ok) return projectId;

  const periodRes = parseOptionalPeriodId(body.period_id);
  if (!periodRes.ok) return periodRes;

  if (
    typeof body.contract_type !== "string" ||
    !(CLASSIFIED_VENDOR_FINANCE_CONTRACT_TYPES as readonly string[]).includes(
      body.contract_type,
    )
  ) {
    return { ok: false, code: "VENDOR_FINANCE_CONTRACT_TYPE_INVALID" };
  }

  const amount = parsePositiveMinorAmount(body.amount_minor);
  if (!amount.ok) return amount;

  const effectiveDate = parseBusinessCalendarDate(body.effective_date);
  if (!effectiveDate.ok) return effectiveDate;

  const refDocRes = parseOptionalReferenceDocumentNo(body.reference_document_no);
  if (!refDocRes.ok) return refDocRes;

  const reason = parseReasonText(body.reason);
  if (!reason.ok) return reason;

  const idem = resolveIdempotencyKey(idempotencyHeader, body.idempotency_key);
  if (!idem.ok) return idem;

  return {
    ok: true,
    value: {
      partner_kind: partnerKindRes.partner_kind,
      project_id: projectId.project_id,
      period_id: periodRes.period_id,
      contract_type: body.contract_type as ClassifiedVendorFinanceContractType,
      amount_minor: amount.canonical,
      effective_date: effectiveDate.date,
      reference_document_no: refDocRes.reference_document_no,
      reason: reason.reason,
      idempotency_key: idem.idempotency_key,
    },
  };
}

export type ReverseSharedAdvanceMovementBody = ReverseVendorFinanceEntryBody;

export function parseReverseSharedAdvanceMovementBody(
  body: unknown,
  idempotencyHeader: string | null,
):
  | { ok: true; value: ReverseSharedAdvanceMovementBody }
  | { ok: false; code: VendorFinanceErrorCode } {
  return parseReverseVendorFinanceEntryBody(body, idempotencyHeader);
}

export type RecordPaymentWithOffsetBody = {
  partner_kind: VendorFinancePartnerKind;
  project_id: string;
  period_id: string;
  contract_type: ClassifiedVendorFinanceContractType;
  payment_amount_minor: string;
  offset_amount_minor: string;
  effective_date: string;
  reference_document_no: string | null;
  reason: string;
  idempotency_key: string;
};

export function parseRecordPaymentWithOffsetBody(
  body: unknown,
  idempotencyHeader: string | null,
):
  | { ok: true; value: RecordPaymentWithOffsetBody }
  | { ok: false; code: VendorFinanceErrorCode } {
  const forbidden = checkForbiddenVendorFinanceClientFields(body);
  if (!forbidden.ok) return forbidden;
  if (
    !isRecord(body) ||
    !requiredAndOptionalKeysOnly(
      body,
      [
        "project_id",
        "contract_type",
        "payment_amount_minor",
        "offset_amount_minor",
        "effective_date",
        "reason",
        "idempotency_key",
      ],
      ["partner_kind", "period_id", "reference_document_no"],
    )
  ) {
    return { ok: false, code: "VENDOR_FINANCE_PAYLOAD_INVALID" };
  }

  const partnerKindRes = parseOptionalSinglePartnerKindValue(body.partner_kind);
  if (!partnerKindRes.ok) return partnerKindRes;

  const projectId = parseProjectIdParam(body.project_id);
  if (!projectId.ok) return projectId;

  const periodRes = parseRequiredPeriodId(body.period_id);
  if (!periodRes.ok) return periodRes;

  if (
    typeof body.contract_type !== "string" ||
    !(CLASSIFIED_VENDOR_FINANCE_CONTRACT_TYPES as readonly string[]).includes(
      body.contract_type,
    )
  ) {
    return { ok: false, code: "VENDOR_FINANCE_CONTRACT_TYPE_INVALID" };
  }

  const paymentAmount = parsePositiveMinorAmount(body.payment_amount_minor);
  if (!paymentAmount.ok) return paymentAmount;

  const offsetAmount = parsePositiveMinorAmount(body.offset_amount_minor);
  if (!offsetAmount.ok) return offsetAmount;

  if (paymentAmount.value + offsetAmount.value > PG_BIGINT_MAX) {
    return { ok: false, code: "VENDOR_FINANCE_AMOUNT_OVERFLOW" };
  }

  const effectiveDate = parseBusinessCalendarDate(body.effective_date);
  if (!effectiveDate.ok) return effectiveDate;

  const refDocRes = parseOptionalReferenceDocumentNo(body.reference_document_no);
  if (!refDocRes.ok) return refDocRes;

  const reason = parseReasonText(body.reason);
  if (!reason.ok) return reason;

  const idem = resolveIdempotencyKey(idempotencyHeader, body.idempotency_key);
  if (!idem.ok) return idem;

  return {
    ok: true,
    value: {
      partner_kind: partnerKindRes.partner_kind,
      project_id: projectId.project_id,
      period_id: periodRes.period_id,
      contract_type: body.contract_type as ClassifiedVendorFinanceContractType,
      payment_amount_minor: paymentAmount.canonical,
      offset_amount_minor: offsetAmount.canonical,
      effective_date: effectiveDate.date,
      reference_document_no: refDocRes.reference_document_no,
      reason: reason.reason,
      idempotency_key: idem.idempotency_key,
    },
  };
}

// -----------------------------------------------------------------------------
// Deterministic SHA-256 Request Fingerprints
// -----------------------------------------------------------------------------
function sha256Json(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value), "utf8").digest("hex");
}

export function computeRecordEntryFingerprint(input: {
  partner_kind?: VendorFinancePartnerKind;
  project_id?: string;
  period_id?: string | null;
  contract_type?: ClassifiedVendorFinanceContractType;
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
}): string {
  return sha256Json({
    op: "RECORD_ENTRY",
    ...(input.partner_kind && input.partner_kind !== "VENDOR"
      ? { partner_kind: input.partner_kind }
      : {}),
    ...(input.project_id !== undefined ? { project_id: input.project_id } : {}),
    ...(input.period_id ? { period_id: input.period_id } : {}),
    ...(input.contract_type !== undefined ? { contract_type: input.contract_type } : {}),
    vendor_id: input.vendor_id,
    entry_type: input.entry_type,
    amount_minor: input.amount_minor,
    effective_date: input.effective_date,
    ...(input.due_date ? { due_date: input.due_date } : {}),
    ...(input.reference_document_no ? { reference_document_no: input.reference_document_no } : {}),
    ...(input.apply_tax !== undefined && input.apply_tax !== null
      ? { apply_tax: input.apply_tax }
      : {}),
    ...(input.tax_rate_bps !== undefined && input.tax_rate_bps !== null
      ? { tax_rate_bps: input.tax_rate_bps }
      : {}),
    ...(input.tax_amount_minor !== undefined && input.tax_amount_minor !== null
      ? { tax_amount_minor: input.tax_amount_minor }
      : {}),
    ...(input.settle_tax_immediately === true
      ? { settle_tax_immediately: true }
      : {}),
    reason: input.reason,
  });
}

export function computeRecordEntriesBatchFingerprint(input: {
  batch_reason: string;
  items: readonly VendorFinanceBatchEntryInputItem[];
}): string {
  return sha256Json({
    op: "RECORD_ENTRIES_BATCH",
    batch_reason: input.batch_reason,
    items: input.items.map((item) => ({
      partner_kind: item.partner_kind,
      partner_id: item.partner_id,
      project_id: item.project_id,
      period_id: item.period_id,
      contract_type: item.contract_type,
      entry_type: item.entry_type,
      amount_minor: item.amount_minor,
      effective_date: item.effective_date,
      ...(item.due_date ? { due_date: item.due_date } : {}),
      ...(item.reference_document_no ? { reference_document_no: item.reference_document_no } : {}),
      ...(item.apply_tax !== undefined && item.apply_tax !== null
        ? { apply_tax: item.apply_tax }
        : {}),
      ...(item.tax_rate_bps !== undefined && item.tax_rate_bps !== null
        ? { tax_rate_bps: item.tax_rate_bps }
        : {}),
      ...(item.tax_amount_minor !== undefined && item.tax_amount_minor !== null
        ? { tax_amount_minor: item.tax_amount_minor }
        : {}),
      ...(item.settle_tax_immediately === true
        ? { settle_tax_immediately: true }
        : {}),
      reason: item.reason,
    })),
  });
}

export function computeUpdateEntryTaxFingerprint(input: {
  entry_id: string;
  apply_tax: boolean;
  tax_rate_bps: number | null;
  tax_amount_minor: string | null;
  settle_tax_immediately: boolean;
  reason: string;
}): string {
  return sha256Json({
    op: "UPDATE_ENTRY_TAX",
    entry_id: input.entry_id,
    apply_tax: input.apply_tax,
    tax_rate_bps: input.tax_rate_bps,
    tax_amount_minor: input.tax_amount_minor,
    settle_tax_immediately: input.settle_tax_immediately,
    reason: input.reason,
  });
}

export function computeSettleTaxEntriesFingerprint(input: {
  tax_type: VendorFinanceTaxType;
  entry_ids: readonly string[];
  paid_date: string;
  period_id: string | null;
  reference_document_no: string | null;
  reason: string;
}): string {
  const sortedIds = [...input.entry_ids].map((id) => id.toLowerCase()).sort();
  return sha256Json({
    op: "SETTLE_TAX_ENTRIES",
    tax_type: input.tax_type,
    entry_ids: sortedIds,
    paid_date: input.paid_date,
    period_id: input.period_id ?? null,
    reference_document_no: input.reference_document_no ?? null,
    reason: input.reason,
  });
}

export function computeReverseTaxSettlementFingerprint(input: {
  settlement_id: string;
  paid_date: string | null;
  reason: string;
}): string {
  return sha256Json({
    op: "REVERSE_TAX_SETTLEMENT",
    settlement_id: input.settlement_id,
    paid_date: input.paid_date,
    reason: input.reason,
  });
}

export function computeReverseEntryFingerprint(input: {
  entry_id: string;
  effective_date: string | null;
  reason: string;
}): string {
  return sha256Json({
    op: "REVERSE_ENTRY",
    entry_id: input.entry_id,
    effective_date: input.effective_date,
    reason: input.reason,
  });
}

export function computeApplyOpeningBatchFingerprint(input: {
  project_id?: string;
  contract_type?: ClassifiedVendorFinanceContractType;
  cutoff_date: string;
  items: readonly OpeningBatchItemInput[];
  reason: string;
}): string {
  const normalizedItems = [...input.items]
    .filter((item) => item.amount_minor !== "0")
    .sort((a, b) => a.vendor_id.localeCompare(b.vendor_id))
    .map((item) => ({
      vendor_id: item.vendor_id,
      entry_type: item.entry_type,
      amount_minor: item.amount_minor,
    }));
  return sha256Json({
    op: "APPLY_OPENING_BATCH",
    ...(input.project_id !== undefined ? { project_id: input.project_id } : {}),
    ...(input.contract_type !== undefined ? { contract_type: input.contract_type } : {}),
    cutoff_date: input.cutoff_date,
    items: normalizedItems,
    reason: input.reason,
  });
}

export function computeCreateAccountingPeriodFingerprint(input: {
  period_code?: string | null;
  label: string;
  start_date: string;
  end_date: string;
}): string {
  return sha256Json({
    op: "CREATE_ACCOUNTING_PERIOD",
    label: input.label,
    start_date: input.start_date,
    end_date: input.end_date,
  });
}

export function computeUpdateAccountingPeriodFingerprint(input: {
  period_id: string;
  expected_version: number;
  label: string;
  start_date: string;
  end_date: string;
  reason: string | null;
}): string {
  return sha256Json({
    op: "UPDATE_ACCOUNTING_PERIOD",
    period_id: input.period_id,
    expected_version: input.expected_version,
    label: input.label,
    start_date: input.start_date,
    end_date: input.end_date,
    reason: input.reason,
  });
}

export function computeDeleteAccountingPeriodFingerprint(input: {
  period_id: string;
  expected_version: number;
  reason: string | null;
}): string {
  return sha256Json({
    op: "DELETE_ACCOUNTING_PERIOD",
    period_id: input.period_id,
    expected_version: input.expected_version,
    reason: input.reason,
  });
}

export function computeCloseAccountingPeriodFingerprint(input: {
  period_id: string;
  expected_version: number;
  reason: string | null;
}): string {
  return sha256Json({
    op: "CLOSE_ACCOUNTING_PERIOD",
    period_id: input.period_id,
    expected_version: input.expected_version,
    reason: input.reason,
  });
}

export function computeReopenAccountingPeriodFingerprint(input: {
  period_id: string;
  expected_version: number;
  reason: string;
}): string {
  return sha256Json({
    op: "REOPEN_ACCOUNTING_PERIOD",
    period_id: input.period_id,
    expected_version: input.expected_version,
    reason: input.reason,
  });
}

export function computeCreateReconciliationFingerprint(input: {
  partner_kind?: VendorFinancePartnerKind;
  project_id?: string;
  accountant_ref?: string | null;
  contract_type?: VendorFinanceContractType;
  vendor_id: string;
  as_of_date: string;
  confirmed_balance_minor: string;
  reason: string;
}): string {
  return sha256Json({
    op: "CREATE_RECONCILIATION",
    ...(input.partner_kind && input.partner_kind !== "VENDOR"
      ? { partner_kind: input.partner_kind }
      : {}),
    ...(input.project_id !== undefined
      ? {
          project_id: input.project_id,
          accountant_ref: input.accountant_ref ?? null,
        }
      : {}),
    ...(input.contract_type !== undefined ? { contract_type: input.contract_type } : {}),
    vendor_id: input.vendor_id,
    as_of_date: input.as_of_date,
    confirmed_balance_minor: input.confirmed_balance_minor,
    reason: input.reason,
  });
}

export function computeClassifySubLedgerFingerprint(input: {
  partner_kind?: VendorFinancePartnerKind;
  project_id: string;
  accountant_ref: string | null;
  vendor_id: string;
  target_contract_type: ClassifiedVendorFinanceContractType;
  reason: string;
}): string {
  return sha256Json({
    op: "CLASSIFY_SUBLEDGER_CONTRACT_TYPE",
    ...(input.partner_kind && input.partner_kind !== "VENDOR"
      ? { partner_kind: input.partner_kind }
      : {}),
    project_id: input.project_id,
    accountant_ref: input.accountant_ref ?? null,
    vendor_id: input.vendor_id,
    target_contract_type: input.target_contract_type,
    reason: input.reason,
  });
}

export function computeUpdatePartnerTaxTypeFingerprint(input: {
  partner_kind: VendorFinancePartnerKind;
  partner_id: string;
  tax_type: VendorFinanceTaxType | null;
  default_tax_rate_bps?: number | null;
  reason: string | null;
}): string {
  return sha256Json({
    op: "UPDATE_PARTNER_TAX_TYPE",
    partner_kind: input.partner_kind,
    partner_id: input.partner_id,
    tax_type: input.tax_type,
    ...(input.default_tax_rate_bps !== undefined
      ? { default_tax_rate_bps: input.default_tax_rate_bps }
      : {}),
    reason: input.reason ?? null,
  });
}

export function computeReserveEvidenceFingerprint(input: {
  target_kind: VendorFinanceEvidenceTargetKind;
  target_id: string;
  mime_type: VendorFinanceEvidenceMimeType;
  size_bytes: number;
  checksum_sha256: string;
}): string {
  return sha256Json({
    op: "RESERVE_EVIDENCE",
    target_kind: input.target_kind,
    target_id: input.target_id,
    mime_type: input.mime_type,
    size_bytes: input.size_bytes,
    checksum_sha256: input.checksum_sha256,
  });
}

export function computeAssignProjectAccountantFingerprint(input: {
  project_id: string;
  accountant_ref: string;
  valid_from: string | null;
  expected_version: number;
  reason: string;
}): string {
  return sha256Json({
    op: "ASSIGN_PROJECT_ACCOUNTANT",
    project_id: input.project_id,
    accountant_ref: input.accountant_ref,
    valid_from: input.valid_from,
    expected_version: input.expected_version,
    reason: input.reason,
  });
}

export function computeEndProjectAccountantFingerprint(input: {
  assignment_id: string;
  expected_version: number;
  valid_to: string | null;
  reason: string;
}): string {
  return sha256Json({
    op: "END_PROJECT_ACCOUNTANT",
    assignment_id: input.assignment_id,
    expected_version: input.expected_version,
    valid_to: input.valid_to,
    reason: input.reason,
  });
}

export function computeAssignGlobalRoleFingerprint(input: {
  account_ref: string;
  role_code: VendorFinanceGlobalRoleCode;
  valid_from: string | null;
  expected_version: number;
  reason: string;
}): string {
  return sha256Json({
    op: "ASSIGN_GLOBAL_ROLE",
    account_ref: input.account_ref,
    role_code: input.role_code,
    valid_from: input.valid_from,
    expected_version: input.expected_version,
    reason: input.reason,
  });
}

export function computeEndGlobalRoleFingerprint(input: {
  role_grant_id: string;
  expected_version: number;
  valid_to: string | null;
  reason: string;
}): string {
  return sha256Json({
    op: "END_GLOBAL_ROLE",
    role_grant_id: input.role_grant_id,
    expected_version: input.expected_version,
    valid_to: input.valid_to,
    reason: input.reason,
  });
}

export function computeFundSharedAdvanceFingerprint(input: {
  partner_kind?: VendorFinancePartnerKind;
  vendor_id: string;
  amount_minor: string;
  effective_date: string;
  reason: string;
}): string {
  return sha256Json({
    op: "FUND_SHARED_ADVANCE",
    ...(input.partner_kind && input.partner_kind !== "VENDOR"
      ? { partner_kind: input.partner_kind }
      : {}),
    vendor_id: input.vendor_id,
    amount_minor: input.amount_minor,
    effective_date: input.effective_date,
    reason: input.reason,
  });
}

export function computeRecordVendorRefundFingerprint(input: {
  partner_kind?: VendorFinancePartnerKind;
  vendor_id: string;
  amount_minor: string;
  effective_date: string;
  reason: string;
}): string {
  return sha256Json({
    op: "RECORD_VENDOR_REFUND",
    ...(input.partner_kind && input.partner_kind !== "VENDOR"
      ? { partner_kind: input.partner_kind }
      : {}),
    vendor_id: input.vendor_id,
    amount_minor: input.amount_minor,
    effective_date: input.effective_date,
    reason: input.reason,
  });
}

export function computeApplySharedAdvanceOffsetFingerprint(input: {
  partner_kind?: VendorFinancePartnerKind;
  vendor_id: string;
  project_id: string;
  period_id?: string | null;
  contract_type: ClassifiedVendorFinanceContractType;
  amount_minor: string;
  effective_date: string;
  reference_document_no?: string | null;
  reason: string;
}): string {
  return sha256Json({
    op: "APPLY_SHARED_ADVANCE_OFFSET",
    ...(input.partner_kind && input.partner_kind !== "VENDOR"
      ? { partner_kind: input.partner_kind }
      : {}),
    vendor_id: input.vendor_id,
    project_id: input.project_id,
    ...(input.period_id ? { period_id: input.period_id } : {}),
    contract_type: input.contract_type,
    amount_minor: input.amount_minor,
    effective_date: input.effective_date,
    ...(input.reference_document_no ? { reference_document_no: input.reference_document_no } : {}),
    reason: input.reason,
  });
}

export function computeRecordPaymentWithOffsetFingerprint(input: {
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
}): string {
  return sha256Json({
    op: "RECORD_PAYMENT_WITH_OFFSET",
    ...(input.partner_kind && input.partner_kind !== "VENDOR"
      ? { partner_kind: input.partner_kind }
      : {}),
    vendor_id: input.vendor_id,
    project_id: input.project_id,
    ...(input.period_id ? { period_id: input.period_id } : {}),
    contract_type: input.contract_type,
    payment_amount_minor: input.payment_amount_minor,
    offset_amount_minor: input.offset_amount_minor,
    effective_date: input.effective_date,
    ...(input.reference_document_no ? { reference_document_no: input.reference_document_no } : {}),
    reason: input.reason,
  });
}

export function computeReverseSharedAdvanceMovementFingerprint(input: {
  movement_id: string;
  effective_date: string | null;
  reason: string;
}): string {
  return sha256Json({
    op: "REVERSE_SHARED_ADVANCE",
    movement_id: input.movement_id,
    effective_date: input.effective_date,
    reason: input.reason,
  });
}

// -----------------------------------------------------------------------------
// Fail-Closed Response Projections (Server -> Client Contract)
// -----------------------------------------------------------------------------
export type FinancePartnerSafeAccountingPeriod = {
  period_id: string;
  period_code: string;
  label: string;
  start_date: string;
  end_date: string;
  status: FinanceAccountingPeriodStatus;
};

export type FinanceAccountingPeriod = FinancePartnerSafeAccountingPeriod & {
  entry_count?: number;
  closed_at: string | null;
  closed_by_display_name: string | null;
  close_reason: string | null;
  reopened_at: string | null;
  reopened_by_display_name: string | null;
  reopen_reason: string | null;
  version: number;
  created_at: string;
  updated_at: string;
};

export type FinanceResolvedPeriodWindow = {
  mode?: VendorFinanceResolvedPeriodMode;
  period_id: string | null;
  period_code: string | null;
  label: string | null;
  start_date: string;
  end_date: string;
  status: FinanceAccountingPeriodStatus | null;
  month: string | null;
};

export type FinanceListAccountingPeriodsResponse = {
  authorization_date: string;
  can_manage_periods?: boolean;
  periods: readonly (FinanceAccountingPeriod | FinancePartnerSafeAccountingPeriod)[];
};

export type FinanceAccountingPeriodMutationResponse = {
  period: FinanceAccountingPeriod;
  replayed: boolean;
};

export type FinanceAccountingPeriodDeleteResponse = {
  deleted_period_id: string;
  deleted_period_code: string;
  deleted_label: string;
  replayed: boolean;
};

export type VendorFinanceActorAccessProjection = {
  authorization_date: string;
  allowed: boolean;
  can_view: boolean;
  can_record: boolean;
  can_reconcile: boolean;
  can_manage_project_assignments: boolean;
  can_manage_periods?: boolean;
  can_manage_partner_tax_type?: boolean;
  can_view_shared_advance: boolean;
  can_fund_vendor_advance: boolean;
  can_record_vendor_refund: boolean;
  can_apply_vendor_advance: boolean;
  visibility_scope: VendorFinanceVisibilityScope;
  record_scope: VendorFinanceWriteScope;
  reconcile_scope: VendorFinanceWriteScope;
  global_role_code: VendorFinanceGlobalRoleCode | null;
  active_assigned_project_count: number;
  authority_source: VendorFinanceAuthoritySource;
};

export type VendorFinanceAccountSummary = {
  account_ref: string;
  display_name: string;
  login_id: string | null;
  personnel_code: string | null;
  account_enabled: boolean;
};

export type VendorFinanceContextVendorOption = {
  vendor_id: string;
  display_name: string;
  active: boolean;
  tax_type?: VendorFinanceTaxType | null;
  default_tax_rate_bps?: number;
  account_username?: string | null;
};

export type VendorFinanceContextCollaboratorOption = {
  collaborator_id: string;
  display_name: string;
  active: boolean;
  tax_type: VendorFinanceTaxType | null;
  default_tax_rate_bps?: number;
  account_username?: string | null;
};

export type VendorFinanceContextPartnerOption = {
  partner_kind: VendorFinancePartnerKind;
  partner_id: string;
  display_name: string;
  active: boolean;
  tax_type: VendorFinanceTaxType | null;
  default_tax_rate_bps?: number;
  account_username?: string | null;
};

export type VendorFinanceContextProjectOption = {
  project_id: string;
  display_name: string;
  active: boolean;
  active_accountant_ref: string | null;
  active_accountant_display_name: string | null;
  has_active_accountant: boolean;
  can_record_for_project: boolean;
  can_reconcile_for_project: boolean;
};

export type VendorFinanceContextAccountantOption = {
  accountant_ref: string;
  display_name: string;
};

export type VendorFinanceActorContextOptionsResponse = {
  authorization_date: string;
  allowed_actions: {
    visibility_scope: VendorFinanceVisibilityScope;
    record_scope: VendorFinanceWriteScope;
    reconcile_scope: VendorFinanceWriteScope;
    can_view: boolean;
    can_record: boolean;
    can_reconcile: boolean;
    can_manage_project_assignments: boolean;
    can_manage_periods?: boolean;
    can_manage_partner_tax_type?: boolean;
    can_view_shared_advance: boolean;
    can_fund_vendor_advance: boolean;
    can_record_vendor_refund: boolean;
    can_apply_vendor_advance: boolean;
  };
  has_legacy_unallocated: boolean;
  projects: readonly VendorFinanceContextProjectOption[];
  vendors: readonly VendorFinanceContextVendorOption[];
  collaborators?: readonly VendorFinanceContextCollaboratorOption[];
  partners?: readonly VendorFinanceContextPartnerOption[];
  accountants: readonly VendorFinanceContextAccountantOption[];
  periods?: readonly FinancePartnerSafeAccountingPeriod[];
};

export type VendorFinanceEvidenceSummary = {
  evidence_id: string;
  status: "READY";
  mime_type: VendorFinanceEvidenceMimeType;
  size_bytes: number;
  checksum_sha256: string;
  finalized_at: string;
};

export type VendorFinanceEntryProjection = {
  entry_id: string;
  partner_kind?: VendorFinancePartnerKind;
  partner_id?: string;
  partner_display_name_snapshot?: string;
  partner_active?: boolean;
  vendor_id: string;
  vendor_display_name_snapshot: string;
  vendor_active: boolean;
  tax_type?: VendorFinanceTaxType | null;
  tax_rate_bps?: number;
  tax_amount_minor?: string;
  tax_signed_delta_minor?: string;
  tax_payee_kind?: VendorFinanceTaxPayeeKind | null;
  tax_settlement_status?: VendorFinanceEntryTaxSettlementStatus;
  tax_paid_date?: string | null;
  tax_settlement_id?: string | null;
  tax_settlement_document_no?: string | null;
  can_settle_tax?: boolean;
  can_reverse_tax_settlement?: boolean;
  can_edit_tax?: boolean;
  period_id?: string | null;
  period_code?: string | null;
  period_label?: string | null;
  due_date?: string | null;
  reference_document_no?: string | null;
  remaining_payable_minor?: string | null;
  due_status?: VendorFinanceDueStatus | null;
  overdue_days?: number | null;
  ledger_scope: VendorFinanceLedgerScope;
  project_id: string | null;
  project_display_name_snapshot: string | null;
  accountant_ref: string | null;
  responsible_accountant_display_name: string | null;
  contract_type: VendorFinanceContractType;
  vendor_sequence: number;
  cursor_sequence: number;
  document_no: string;
  document_kind: VendorFinanceDocumentKind;
  document_title_vi: string;
  entry_type: VendorFinanceEntryType;
  amount_minor: string;
  balance_before_minor: string;
  balance_delta_minor: string;
  balance_after_minor: string;
  effective_date: string;
  reason: string;
  opening_batch_id: string | null;
  reverses_entry_id: string | null;
  reverses_document_no: string | null;
  reversed_by_entry_id: string | null;
  reversed_by_document_no: string | null;
  is_reversed_as_of?: boolean;
  can_reverse: boolean;
  can_attach_evidence: boolean;
  evidence: VendorFinanceEvidenceSummary | null;
  created_by_display_name: string;
  created_at: string;
  internal_disclaimer: string;
};

export type VendorFinanceSharedAdvanceMovementProjection = {
  movement_id: string;
  partner_kind?: VendorFinancePartnerKind;
  partner_id?: string;
  partner_display_name_snapshot?: string;
  partner_active?: boolean;
  vendor_id: string;
  vendor_display_name_snapshot: string;
  vendor_active: boolean;
  tax_type?: VendorFinanceTaxType | null;
  vendor_advance_sequence: number;
  cursor_sequence: number;
  document_no: string;
  document_kind: VendorFinanceDocumentKind;
  document_title_vi: string;
  movement_type: VendorFinanceSharedAdvanceMovementType;
  amount_minor: string;
  balance_before_minor: string;
  balance_delta_minor: string;
  balance_after_minor: string;
  effective_date: string;
  reason: string | null;
  project_entry_id: string | null;
  project_id: string | null;
  project_display_name_snapshot: string | null;
  accountant_ref: string | null;
  responsible_accountant_display_name: string | null;
  contract_type: ClassifiedVendorFinanceContractType | null;
  reverses_movement_id: string | null;
  reverses_document_no: string | null;
  reversed_by_movement_id: string | null;
  reversed_by_document_no: string | null;
  can_reverse: boolean;
  can_attach_evidence: boolean;
  evidence: VendorFinanceEvidenceSummary | null;
  created_by_display_name: string | null;
  created_at: string;
  internal_disclaimer: string;
};

export type VendorFinanceReconciliationProjection = {
  reconciliation_id: string;
  partner_kind?: VendorFinancePartnerKind;
  partner_id?: string;
  vendor_id: string;
  ledger_scope: VendorFinanceLedgerScope;
  project_id: string | null;
  project_display_name_snapshot: string | null;
  accountant_ref: string | null;
  responsible_accountant_display_name: string | null;
  contract_type: VendorFinanceContractType;
  as_of_date: string;
  system_balance_minor: string;
  confirmed_balance_minor: string;
  difference_minor: string;
  ledger_sequence_at_reconciliation: number;
  reason: string;
  can_attach_evidence: boolean;
  evidence: VendorFinanceEvidenceSummary | null;
  created_by_display_name: string;
  created_at: string;
};

export type VendorFinanceSubLedgerClassificationProjection = {
  classification_id: string;
  partner_kind?: VendorFinancePartnerKind;
  partner_id?: string;
  vendor_id: string;
  project_id: string;
  project_display_name_snapshot: string;
  accountant_ref: string;
  responsible_accountant_display_name: string;
  source_contract_type: "UNCLASSIFIED";
  target_contract_type: ClassifiedVendorFinanceContractType;
  classified_entry_count: number;
  classified_reconciliation_count: number;
  closing_balance_minor: string;
  reason: string;
  classified_by_display_name: string;
  classified_at: string;
};

export type VendorFinanceListPeriodWindow = {
  mode: VendorFinanceResolvedPeriodMode;
  period_id: string | null;
  period_code: string | null;
  label: string | null;
  start_date: string | null;
  end_date: string | null;
  status: FinanceAccountingPeriodStatus | null;
  month: string | null;
};

export type VendorFinanceCompanySummary = {
  total_opening_balance_minor?: string;
  total_period_payable_minor?: string;
  total_period_tax_minor?: string;
  total_period_vat_tax_minor?: string;
  total_period_tncn_tax_minor?: string;
  total_period_tax_paid_minor?: string;
  total_unpaid_tax_minor?: string;
  total_unpaid_vat_tax_minor?: string;
  total_unpaid_tncn_tax_minor?: string;
  unpaid_tax_entry_count?: number;
  partners_with_unpaid_tax_count?: number;
  total_period_paid_minor?: string;
  total_payable_minor: string;
  total_advance_minor: string;
  total_shared_advance_minor: string;
  net_balance_minor: string;
  total_overdue_payable_minor?: string;
  overdue_entry_count?: number;
  partners_with_overdue_count?: number;
  vendors_with_payable_count: number;
  vendors_with_advance_count: number;
  vendors_with_nonzero_balance_count: number;
  total_vendor_count: number;
  total_partner_count?: number;
  vendor_count?: number;
  collaborator_count?: number;
  uninitialized_vendor_count: number;
  sub_ledger_count: number;
};

export type VendorFinanceNonProjectSummary = {
  shared_advance_total_minor: string;
  shared_advance_partner_count: number;
  legacy_payable_minor: string;
  legacy_advance_minor: string;
  legacy_overdue_payable_minor: string;
  legacy_entry_count: number;
};

export type VendorFinanceListSubLedgerItem = {
  partner_kind?: VendorFinancePartnerKind;
  partner_id?: string;
  ledger_scope: VendorFinanceLedgerScope;
  project_id: string | null;
  project_display_name: string | null;
  accountant_ref: string | null;
  responsible_accountant_display_name: string | null;
  contract_type: VendorFinanceContractType;
  opening_balance_minor?: string;
  period_payable_minor?: string;
  period_tax_minor?: string;
  period_vat_tax_minor?: string;
  period_tncn_tax_minor?: string;
  period_tax_paid_minor?: string;
  unpaid_tax_minor?: string;
  unpaid_vat_tax_minor?: string;
  unpaid_tncn_tax_minor?: string;
  unpaid_tax_entry_count?: number;
  period_paid_minor?: string;
  period_payment_minor?: string;
  period_advance_offset_minor?: string;
  period_entry_count?: number;
  current_balance_minor: string;
  balance_direction: VendorFinanceBalanceDirection;
  overdue_payable_minor?: string;
  overdue_entry_count?: number;
  entry_count: number;
  has_opening_entry: boolean;
  eligible_for_opening: boolean;
  last_reconciled_as_of_date: string | null;
};

export type VendorFinanceProjectSubLedgerItem = {
  partner_kind: VendorFinancePartnerKind;
  partner_id: string;
  partner_display_name: string;
  partner_active: boolean;
  tax_type: VendorFinanceTaxType | null;
  default_tax_rate_bps?: number;
  ledger_scope: VendorFinanceLedgerScope;
  accountant_ref: string | null;
  responsible_accountant_display_name: string | null;
  contract_type: VendorFinanceContractType;
  opening_balance_minor?: string;
  period_payable_minor?: string;
  period_tax_minor?: string;
  period_vat_tax_minor?: string;
  period_tncn_tax_minor?: string;
  period_tax_paid_minor?: string;
  unpaid_tax_minor?: string;
  unpaid_vat_tax_minor?: string;
  unpaid_tncn_tax_minor?: string;
  unpaid_tax_entry_count?: number;
  period_paid_minor?: string;
  period_payment_minor?: string;
  period_advance_offset_minor?: string;
  period_entry_count?: number;
  current_balance_minor: string;
  balance_direction: VendorFinanceBalanceDirection;
  overdue_payable_minor: string;
  overdue_entry_count: number;
  entry_count: number;
  last_reconciled_as_of_date: string | null;
};

export type VendorFinanceProjectGroupItem = {
  project_id: string;
  project_display_name: string;
  project_active: boolean;
  partner_count: number;
  sub_ledger_count: number;
  opening_balance_total_minor?: string;
  period_payable_total_minor?: string;
  period_tax_total_minor?: string;
  period_vat_tax_total_minor?: string;
  period_tncn_tax_total_minor?: string;
  period_tax_paid_total_minor?: string;
  unpaid_tax_minor?: string;
  unpaid_vat_tax_minor?: string;
  unpaid_tncn_tax_minor?: string;
  unpaid_tax_entry_count?: number;
  period_paid_total_minor?: string;
  payable_total_minor: string;
  advance_total_minor: string;
  overdue_payable_minor: string;
  overdue_entry_count: number;
  entry_count: number;
  period_entry_count?: number;
  last_effective_date: string | null;
  sub_ledgers: readonly VendorFinanceProjectSubLedgerItem[];
};

export type VendorFinanceListItem = {
  partner_kind?: VendorFinancePartnerKind;
  partner_id?: string;
  vendor_id: string;
  display_name: string;
  active: boolean;
  tax_type?: VendorFinanceTaxType | null;
  default_tax_rate_bps?: number;
  sub_ledger_count: number;
  opening_balance_total_minor?: string;
  period_payable_total_minor?: string;
  period_tax_total_minor?: string;
  period_vat_tax_total_minor?: string;
  period_tncn_tax_total_minor?: string;
  period_tax_paid_total_minor?: string;
  unpaid_tax_minor?: string;
  unpaid_vat_tax_minor?: string;
  unpaid_tncn_tax_minor?: string;
  unpaid_tax_entry_count?: number;
  period_paid_total_minor?: string;
  payable_total_minor: string;
  advance_total_minor: string;
  shared_advance_balance_minor: string;
  overdue_payable_minor?: string;
  overdue_entry_count?: number;
  current_balance_minor: string;
  balance_direction: VendorFinanceListBalanceDirection;
  entry_count: number;
  period_entry_count?: number;
  has_opening_entry: boolean;
  eligible_for_opening: boolean;
  last_effective_date: string | null;
  last_entry_at: string | null;
  last_reconciled_as_of_date: string | null;
  sub_ledgers: readonly VendorFinanceListSubLedgerItem[];
};

export type VendorFinanceVendorListResponse = {
  authorization_date: string;
  period_window?: VendorFinanceListPeriodWindow;
  allowed_actions: {
    visibility_scope: VendorFinanceVisibilityScope;
    can_view: boolean;
    can_record: boolean;
    can_reconcile: boolean;
    can_manage_project_assignments: boolean;
    can_manage_periods?: boolean;
    can_manage_partner_tax_type?: boolean;
    can_view_shared_advance: boolean;
    can_fund_vendor_advance: boolean;
    can_record_vendor_refund: boolean;
    can_apply_vendor_advance: boolean;
    active_assigned_project_count: number;
  };
  summary: VendorFinanceCompanySummary;
  non_project_summary?: VendorFinanceNonProjectSummary;
  filters: {
    search: string | null;
    active: VendorFinanceActiveFilter;
    balance_filter: VendorFinanceBalanceFilter;
    project_id: string | null;
    accountant_ref: string | null;
    ledger_scope: VendorFinanceLedgerScopeFilter;
    contract_type: VendorFinanceContractTypeFilter;
    partner_kind?: VendorFinancePartnerKindFilter;
    tax_type?: VendorFinanceTaxTypeFilter;
    group_by?: VendorFinanceGroupBy;
    overdue_only?: boolean;
    period_mode?: VendorFinanceListPeriodMode;
    period_id?: string | null;
    month?: string | null;
    from_date?: string | null;
    to_date?: string | null;
  };
  page: number;
  page_size: number;
  total: number;
  has_more: boolean;
  vendors: readonly VendorFinanceListItem[];
  projects?: readonly VendorFinanceProjectGroupItem[];
};

export type VendorFinanceExportVendorItem = {
  partner_kind?: VendorFinancePartnerKind;
  partner_id?: string;
  vendor_id: string;
  display_name: string;
  tax_type?: VendorFinanceTaxType | null;
  default_tax_rate_bps?: number;
  active: boolean;
  sub_ledger_count: number;
  opening_balance_total_minor?: string;
  period_payable_total_minor?: string;
  period_tax_total_minor?: string;
  period_vat_tax_total_minor?: string;
  period_tncn_tax_total_minor?: string;
  period_tax_paid_total_minor?: string;
  unpaid_tax_minor?: string;
  unpaid_vat_tax_minor?: string;
  unpaid_tncn_tax_minor?: string;
  unpaid_tax_entry_count?: number;
  period_paid_total_minor?: string;
  payable_total_minor: string;
  advance_total_minor?: string;
  shared_advance_balance_minor: string;
  overdue_payable_minor?: string;
  overdue_entry_count?: number;
  period_entry_count?: number;
  last_effective_date: string | null;
};

export type VendorFinanceExportProjectItem = Omit<VendorFinanceProjectGroupItem, "sub_ledgers">;

export type VendorFinanceVendorExportResponse = {
  authorization_date: string;
  period_window?: VendorFinanceListPeriodWindow;
  filters: {
    search: string | null;
    active: VendorFinanceActiveFilter;
    balance_filter: VendorFinanceBalanceFilter;
    project_id: string | null;
    accountant_ref: string | null;
    ledger_scope: VendorFinanceLedgerScopeFilter;
    contract_type: VendorFinanceContractTypeFilter;
    partner_kind?: VendorFinancePartnerKindFilter;
    tax_type?: VendorFinanceTaxTypeFilter;
    group_by?: VendorFinanceGroupBy;
    overdue_only?: boolean;
    period_mode?: VendorFinanceListPeriodMode;
    period_id?: string | null;
    month?: string | null;
    from_date?: string | null;
    to_date?: string | null;
  };
  group_by?: VendorFinanceGroupBy;
  row_cap: number;
  total: number;
  vendors: readonly VendorFinanceExportVendorItem[];
  projects?: readonly VendorFinanceExportProjectItem[];
};

export type VendorFinanceUpdatePartnerTaxTypeResponse = {
  authorization_date: string;
  partner_kind: VendorFinancePartnerKind;
  partner_id: string;
  vendor_id: string;
  display_name: string;
  active: boolean;
  previous_tax_type: VendorFinanceTaxType | null;
  tax_type: VendorFinanceTaxType | null;
  previous_default_tax_rate_bps?: number;
  default_tax_rate_bps?: number;
  changed: boolean;
  replayed: boolean;
};

export type VendorFinanceCategoryTotals = {
  opening_payable_minor: string;
  opening_advance_minor: string;
  debt_recorded_minor: string;
  payroll_recorded_minor: string;
  payment_recorded_minor: string;
  advance_recorded_minor: string;
  advance_offset_recorded_minor: string;
  adjustment_increase_minor: string;
  adjustment_decrease_minor: string;
  tax_incurred_minor?: string;
  tax_paid_minor?: string;
  unpaid_tax_minor?: string;
  reversed_entry_count: number;
};

export type VendorFinanceDetailSubLedger = {
  partner_kind?: VendorFinancePartnerKind;
  partner_id?: string;
  ledger_scope: VendorFinanceLedgerScope;
  project_id: string | null;
  project_display_name: string | null;
  project_active: boolean | null;
  accountant_ref: string | null;
  responsible_accountant_display_name: string | null;
  contract_type: VendorFinanceContractType;
  is_active_assignment: boolean;
  current_balance_minor: string;
  balance_direction: VendorFinanceBalanceDirection;
  overdue_payable_minor?: string;
  overdue_entry_count?: number;
  unpaid_tax_minor?: string;
  unpaid_vat_tax_minor?: string;
  unpaid_tncn_tax_minor?: string;
  unpaid_tax_entry_count?: number;
  latest_sequence: number;
  entry_count: number;
  has_opening_entry: boolean;
  eligible_for_opening: boolean;
  can_record_entry: boolean;
  can_apply_vendor_advance: boolean;
  can_reconcile: boolean;
  can_classify_contract_type: boolean;
  classification: VendorFinanceSubLedgerClassificationProjection | null;
};

export type VendorFinanceVendorDetailResponse = {
  authorization_date: string;
  allowed_actions: {
    visibility_scope: VendorFinanceVisibilityScope;
    can_view: boolean;
    can_record: boolean;
    can_reconcile: boolean;
    can_manage_project_assignments: boolean;
    can_manage_periods?: boolean;
    can_manage_partner_tax_type?: boolean;
    can_view_shared_advance: boolean;
    can_fund_vendor_advance: boolean;
    can_record_vendor_refund: boolean;
    can_apply_vendor_advance: boolean;
    allowed_entry_types: readonly NormalVendorFinanceEntryType[];
  };
  selected_sub_ledger: VendorFinanceDetailSubLedger | null;
  sub_ledgers: readonly VendorFinanceDetailSubLedger[];
  partner?: {
    partner_kind: VendorFinancePartnerKind;
    partner_id: string;
    display_name: string;
    active: boolean;
    tax_type: VendorFinanceTaxType | null;
    default_tax_rate_bps?: number;
  };
  vendor: {
    partner_kind?: VendorFinancePartnerKind;
    partner_id?: string;
    vendor_id: string;
    display_name: string;
    active: boolean;
    tax_type?: VendorFinanceTaxType | null;
    default_tax_rate_bps?: number;
    shared_advance_balance_minor: string;
    shared_advance_latest_sequence: number;
    shared_advance_movement_count: number;
    current_balance_minor: string;
    balance_direction: VendorFinanceListBalanceDirection;
    overdue_payable_minor?: string;
    overdue_entry_count?: number;
    total_overdue_payable_minor?: string;
    total_overdue_entry_count?: number;
    unpaid_tax_minor?: string;
    unpaid_vat_tax_minor?: string;
    unpaid_tncn_tax_minor?: string;
    unpaid_tax_entry_count?: number;
    total_unpaid_tax_minor?: string;
    total_unpaid_vat_tax_minor?: string;
    total_unpaid_tncn_tax_minor?: string;
    total_unpaid_tax_entry_count?: number;
    latest_sequence: number;
    entry_count: number;
    has_opening_entry: boolean;
    eligible_for_opening: boolean;
    totals: VendorFinanceCategoryTotals;
    latest_reconciliation: VendorFinanceReconciliationProjection | null;
    recent_reconciliations: readonly VendorFinanceReconciliationProjection[];
  };
};

export type VendorFinanceEntriesPageResponse = {
  authorization_date: string;
  partner_kind?: VendorFinancePartnerKind;
  partner_id?: string;
  vendor_id: string;
  as_of_date?: string;
  page_size: number;
  has_more: boolean;
  next_cursor: string | null;
  entries: readonly VendorFinanceEntryProjection[];
};

export type VendorFinanceSharedAdvanceMovementsPageResponse = {
  authorization_date: string;
  partner_kind?: VendorFinancePartnerKind;
  partner_id?: string;
  vendor_id: string;
  tax_type?: VendorFinanceTaxType | null;
  shared_advance_balance_minor: string;
  page_size: number;
  has_more: boolean;
  next_cursor: string | null;
  movements: readonly VendorFinanceSharedAdvanceMovementProjection[];
};

export type VendorFinanceFundSharedAdvanceResponse = {
  movement: VendorFinanceSharedAdvanceMovementProjection;
  shared_advance_balance_minor: string;
  replayed: boolean;
};

export type VendorFinanceRecordVendorRefundResponse = {
  movement: VendorFinanceSharedAdvanceMovementProjection;
  shared_advance_balance_minor: string;
  replayed: boolean;
};

export type VendorFinanceApplySharedAdvanceOffsetResponse = {
  movement: VendorFinanceSharedAdvanceMovementProjection;
  entry: VendorFinanceEntryProjection;
  shared_advance_balance_minor: string;
  replayed: boolean;
};

export type VendorFinanceRecordPaymentWithOffsetResponse = {
  payment_entry: VendorFinanceEntryProjection;
  offset_entry: VendorFinanceEntryProjection;
  movement: VendorFinanceSharedAdvanceMovementProjection;
  shared_advance_balance_minor: string;
  replayed: boolean;
};

export type VendorFinanceReverseSharedAdvanceMovementResponse = {
  reversal_movement: VendorFinanceSharedAdvanceMovementProjection;
  reversed_movement: VendorFinanceSharedAdvanceMovementProjection;
  shared_advance_balance_minor: string;
  reversal_entry?: VendorFinanceEntryProjection;
  reversed_entry?: VendorFinanceEntryProjection;
  replayed: boolean;
};

export type VendorFinanceSingleEntryResponse = {
  authorization_date: string;
  allowed_actions: {
    visibility_scope: VendorFinanceVisibilityScope;
    can_view: boolean;
    can_record: boolean;
  };
  entry: VendorFinanceEntryProjection;
};

export type VendorFinanceReconciliationsPageResponse = {
  authorization_date: string;
  partner_kind?: VendorFinancePartnerKind;
  partner_id?: string;
  vendor_id: string;
  page: number;
  page_size: number;
  total: number;
  has_more: boolean;
  reconciliations: readonly VendorFinanceReconciliationProjection[];
};

export type VendorFinanceOpeningPreviewItem = {
  vendor_id: string;
  display_name: string;
  active: boolean;
  entry_type: OpeningVendorFinanceEntryType;
  amount_minor: string;
  balance_delta_minor: string;
};

export type VendorFinanceOpeningPreviewResponse = {
  authorization_date: string;
  project_id: string;
  project_display_name: string;
  accountant_ref: string;
  responsible_accountant_display_name: string;
  contract_type: ClassifiedVendorFinanceContractType;
  cutoff_date: string;
  vendor_count: number;
  skipped_zero_count: number;
  total_payable_minor: string;
  total_advance_minor: string;
  net_balance_minor: string;
  items: readonly VendorFinanceOpeningPreviewItem[];
};

export type VendorFinanceOpeningBatchHeader = {
  batch_id: string;
  ledger_scope: VendorFinanceLedgerScope;
  project_id: string | null;
  project_display_name_snapshot: string | null;
  accountant_ref: string | null;
  responsible_accountant_display_name: string | null;
  contract_type: VendorFinanceContractType;
  cutoff_date: string;
  vendor_count: number;
  skipped_zero_count: number;
  total_payable_minor: string;
  total_advance_minor: string;
  net_balance_minor: string;
  reason: string;
  created_by_display_name: string;
  created_at: string;
};

export type VendorFinanceOpeningApplyResponse = {
  batch: VendorFinanceOpeningBatchHeader;
  entries: readonly VendorFinanceEntryProjection[];
  replayed: boolean;
};

export type VendorFinanceClassifySubLedgerResponse = {
  classification: VendorFinanceSubLedgerClassificationProjection;
  replayed: boolean;
};

export type VendorFinanceMonthlyTaxRollupFields = {
  opening_unpaid_tax_minor?: string;
  tax_in_month_minor?: string;
  vat_tax_in_month_minor?: string;
  tncn_tax_in_month_minor?: string;
  tax_paid_in_month_minor?: string;
  vat_tax_paid_in_month_minor?: string;
  tncn_tax_paid_in_month_minor?: string;
  closing_unpaid_tax_minor?: string;
  closing_unpaid_vat_minor?: string;
  closing_unpaid_tncn_minor?: string;
  unpaid_tax_entry_count?: number;
};

export type VendorFinanceMonthlyPeriodTaxSummary = {
  period_key: string;
  period_id: string | null;
  period_code: string | null;
  period_label: string;
  start_date: string;
  end_date: string;
  base_obligations_minor: string;
  remaining_payable_minor: string;
  tax_incurred_minor: string;
  vat_tax_incurred_minor: string;
  tncn_tax_incurred_minor: string;
  tax_paid_minor: string;
  vat_tax_paid_minor: string;
  tncn_tax_paid_minor: string;
  unpaid_tax_minor: string;
  unpaid_vat_minor: string;
  unpaid_tncn_minor: string;
  unpaid_tax_entry_count: number;
};

export type VendorFinanceMonthlyReportAccountantSummary = VendorFinanceMonthlyTaxRollupFields & {
  project_id: string;
  project_display_name: string;
  project_active: boolean;
  accountant_ref: string;
  responsible_accountant_display_name: string;
  contract_type: VendorFinanceContractType;
  is_currently_assigned: boolean;
  project_revenue_status: VendorFinanceProjectRevenueStatus;
  project_revenue_minor: null;
  vendor_count: number;
  partner_count?: number;
  obligations_in_month_minor: string;
  paid_in_month_minor: string;
  advanced_in_month_minor: string;
  advance_offset_in_month_minor: string;
  paid_and_advanced_in_month_minor: string;
  closing_payable_minor: string;
  closing_advance_minor: string;
  overdue_payable_minor?: string;
  overdue_entry_count?: number;
  in_month_entry_count: number;
};

export type VendorFinanceMonthlyProjectSummary = VendorFinanceMonthlyTaxRollupFields & {
  project_id: string;
  project_display_name: string;
  project_active: boolean;
  partner_count: number;
  sub_ledger_count: number;
  obligations_in_month_minor: string;
  paid_in_month_minor: string;
  advanced_in_month_minor: string;
  advance_offset_in_month_minor: string;
  paid_and_advanced_in_month_minor: string;
  closing_payable_minor: string;
  closing_advance_minor: string;
  overdue_payable_minor: string;
  overdue_entry_count: number;
  in_month_entry_count: number;
};

export type VendorFinanceMonthlyPartnerSummary = VendorFinanceMonthlyTaxRollupFields & {
  partner_kind: VendorFinancePartnerKind;
  partner_id: string;
  display_name: string;
  tax_type: VendorFinanceTaxType | null;
  default_tax_rate_bps?: number;
  sub_ledger_count: number;
  obligations_in_month_minor: string;
  paid_in_month_minor: string;
  advanced_in_month_minor: string;
  advance_offset_in_month_minor: string;
  paid_and_advanced_in_month_minor: string;
  closing_payable_minor: string;
  closing_advance_minor: string;
  shared_advance_closing_minor: string;
  overdue_payable_minor: string;
  overdue_entry_count: number;
  in_month_entry_count: number;
};

export type VendorFinanceMonthlySharedAdvanceRow = {
  partner_kind: VendorFinancePartnerKind;
  partner_id: string;
  display_name: string;
  tax_type: VendorFinanceTaxType | null;
  opening_balance_minor: string;
  funded_in_period_minor: string;
  refunded_in_period_minor: string;
  offset_in_period_minor: string;
  closing_balance_minor: string;
};

export type VendorFinanceMonthlyReportRow = VendorFinanceMonthlyTaxRollupFields & {
  project_id: string;
  project_display_name: string;
  project_active: boolean;
  accountant_ref: string;
  responsible_accountant_display_name: string;
  contract_type: VendorFinanceContractType;
  is_currently_assigned: boolean;
  partner_kind?: VendorFinancePartnerKind;
  partner_id?: string;
  vendor_id: string;
  vendor_display_name: string;
  partner_display_name?: string;
  vendor_active: boolean;
  partner_active?: boolean;
  tax_type?: VendorFinanceTaxType | null;
  default_tax_rate_bps?: number;
  project_revenue_status: VendorFinanceProjectRevenueStatus;
  project_revenue_minor: null;
  balance_before_month_minor: string;
  opening_payable_in_month_minor: string;
  opening_advance_in_month_minor: string;
  opening_payable_minor?: string;
  opening_advance_minor?: string;
  obligations_in_month_minor: string;
  paid_in_month_minor: string;
  advanced_in_month_minor: string;
  advance_offset_in_month_minor: string;
  paid_and_advanced_in_month_minor: string;
  net_change_in_month_minor: string;
  closing_balance_minor: string;
  closing_direction: VendorFinanceBalanceDirection;
  closing_payable_minor: string;
  closing_advance_minor: string;
  overdue_payable_minor?: string;
  overdue_entry_count?: number;
  current_balance_minor: string;
  in_month_entry_count: number;
  total_entry_count: number;
};

export type VendorFinanceMonthlyLegacyRow = {
  partner_kind?: VendorFinancePartnerKind;
  partner_id?: string;
  vendor_id: string;
  vendor_display_name: string;
  partner_display_name?: string;
  vendor_active: boolean;
  partner_active?: boolean;
  tax_type?: VendorFinanceTaxType | null;
  balance_before_month_minor: string;
  obligations_in_month_minor: string;
  paid_and_advanced_in_month_minor: string;
  closing_balance_minor: string;
  closing_direction: VendorFinanceBalanceDirection;
  overdue_payable_minor?: string;
  overdue_entry_count?: number;
  opening_unpaid_tax_minor?: string;
  tax_in_month_minor?: string;
  tax_paid_in_month_minor?: string;
  closing_unpaid_tax_minor?: string;
  closing_unpaid_vat_minor?: string;
  closing_unpaid_tncn_minor?: string;
  unpaid_tax_entry_count?: number;
  in_month_entry_count: number;
};

export type VendorFinanceMonthlyReportResponse = {
  authorization_date: string;
  allowed_actions: {
    visibility_scope: VendorFinanceVisibilityScope;
    can_view: boolean;
    can_record: boolean;
    can_reconcile: boolean;
    can_manage_project_assignments: boolean;
    can_manage_periods?: boolean;
    can_manage_partner_tax_type?: boolean;
    can_view_shared_advance: boolean;
    can_fund_vendor_advance: boolean;
    can_record_vendor_refund: boolean;
    can_apply_vendor_advance: boolean;
    active_assigned_project_count?: number;
  };
  period?: FinanceResolvedPeriodWindow;
  filters: {
    period_mode?: VendorFinanceMonthlyPeriodMode;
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
    contract_type: VendorFinanceContractTypeFilter;
    group_by?: VendorFinanceGroupBy;
  };
  totals: VendorFinanceMonthlyTaxRollupFields & {
    project_revenue_status: VendorFinanceProjectRevenueStatus;
    project_revenue_minor: null;
    project_accountant_book_count: number;
    sub_ledger_count: number;
    obligations_in_month_minor: string;
    paid_in_month_minor: string;
    advanced_in_month_minor: string;
    advance_offset_in_month_minor: string;
    paid_and_advanced_in_month_minor: string;
    closing_payable_minor: string;
    closing_advance_minor: string;
    overdue_payable_minor?: string;
    overdue_entry_count?: number;
    shared_advance_closing_minor?: string;
  };
  project_accountant_summaries: readonly VendorFinanceMonthlyReportAccountantSummary[];
  project_summaries?: readonly VendorFinanceMonthlyProjectSummary[];
  partner_summaries?: readonly VendorFinanceMonthlyPartnerSummary[];
  period_tax_summaries?: readonly VendorFinanceMonthlyPeriodTaxSummary[];
  rows: readonly VendorFinanceMonthlyReportRow[];
  legacy_unallocated_rows: readonly VendorFinanceMonthlyLegacyRow[];
  shared_advance_rows?: readonly VendorFinanceMonthlySharedAdvanceRow[];
};

export type VendorFinanceTaxSettlementProjection = {
  settlement_id: string;
  document_no: string;
  settlement_kind: VendorFinanceTaxSettlementKind;
  tax_type: VendorFinanceTaxType;
  tax_payee_kind: VendorFinanceTaxPayeeKind;
  paid_date: string;
  period_id: string | null;
  period_code: string | null;
  period_label: string | null;
  entry_count: number;
  entry_ids: readonly string[];
  total_tax_amount_minor: string;
  signed_tax_settled_minor: string;
  reference_document_no: string | null;
  reason: string;
  reverses_settlement_id: string | null;
  reverses_document_no: string | null;
  reversed_by_settlement_id: string | null;
  reversed_by_document_no: string | null;
  created_by_display_name: string;
  created_at: string;
};

export type VendorFinanceSettleTaxEntriesResponse = {
  settlement: VendorFinanceTaxSettlementProjection;
  entries: readonly VendorFinanceEntryProjection[];
  replayed: boolean;
};

export type VendorFinanceReverseTaxSettlementResponse = {
  reversal_settlement: VendorFinanceTaxSettlementProjection;
  reversed_settlement: VendorFinanceTaxSettlementProjection;
  entries: readonly VendorFinanceEntryProjection[];
  replayed: boolean;
};

export type VendorFinanceTaxLedgerItem = {
  entry_id: string;
  document_no: string;
  entry_type: VendorFinanceEntryType;
  partner_kind: VendorFinancePartnerKind;
  partner_id: string;
  partner_display_name: string;
  project_id: string | null;
  project_display_name: string | null;
  contract_type: VendorFinanceContractType;
  period_id: string | null;
  period_code: string | null;
  period_label: string | null;
  effective_date: string;
  base_amount_minor: string;
  tax_type: VendorFinanceTaxType;
  tax_payee_kind: VendorFinanceTaxPayeeKind;
  tax_rate_bps: number;
  tax_amount_minor: string;
  tax_settlement_status: "UNPAID" | "PAID";
  tax_paid_date: string | null;
  tax_settlement_id: string | null;
  tax_settlement_document_no: string | null;
  reference_document_no: string | null;
  reason: string;
  can_settle_tax: boolean;
  can_reverse_tax_settlement: boolean;
};

export type VendorFinanceTaxLedgerItemsResponse = {
  authorization_date: string;
  summary: {
    unpaid_total_minor: string;
    unpaid_vat_minor: string;
    unpaid_tncn_minor: string;
    paid_total_minor: string;
    paid_vat_minor: string;
    paid_tncn_minor: string;
    unpaid_count: number;
    paid_count: number;
  };
  items: readonly VendorFinanceTaxLedgerItem[];
};

export type VendorFinanceBodTaxBacklogSummary = {
  unpaid_tax_total_minor: number;
  unpaid_vat_minor: number;
  unpaid_tncn_minor: number;
  unpaid_entry_count: number;
  partners_with_unpaid_tax_count: number;
};

export type VendorFinanceProjectAccountantAssignmentItem = {
  assignment_id: string;
  project_id: string;
  version: number;
  accountant: VendorFinanceAccountSummary;
  accountant_in_accounting_department: boolean;
  valid_from: string;
  valid_to: string | null;
  state: VendorFinanceAdminGrantState;
  assign_reason: string;
  end_reason: string | null;
  created_at: string;
};

export type VendorFinanceProjectAccountantsAdminProject = {
  project_id: string;
  display_name: string;
  active: boolean;
  next_version: number;
  transacted_vendor_count: number;
  current_assignment: VendorFinanceProjectAccountantAssignmentItem | null;
  assignments: readonly VendorFinanceProjectAccountantAssignmentItem[];
};

export type VendorFinanceListProjectAccountantsAdminResponse = {
  authorization_date: string;
  eligible_accountants: readonly VendorFinanceAccountSummary[];
  page: number;
  page_size: number;
  total: number;
  has_more: boolean;
  projects: readonly VendorFinanceProjectAccountantsAdminProject[];
};

export type VendorFinanceAssignProjectAccountantResponse = {
  assignment_id: string;
  project_id: string;
  version: number;
  replayed: boolean;
};

export type VendorFinanceEndProjectAccountantResponse = {
  assignment_id: string;
  project_id: string;
  valid_to: string;
  replayed: boolean;
};

export type VendorFinanceGlobalRoleGrantItem = {
  role_grant_id: string;
  account: VendorFinanceAccountSummary;
  role_code: VendorFinanceGlobalRoleCode;
  version: number;
  valid_from: string;
  valid_to: string | null;
  state: VendorFinanceAdminGrantState;
  grant_reason: string;
  end_reason: string | null;
  created_at: string;
};

export type VendorFinanceGlobalRoleCandidateItem = {
  account: VendorFinanceAccountSummary;
  next_version: number;
  has_open_role: boolean;
};

export type VendorFinanceListGlobalRolesAdminResponse = {
  authorization_date: string;
  page: number;
  page_size: number;
  total: number;
  has_more: boolean;
  roles: readonly VendorFinanceGlobalRoleGrantItem[];
  candidates: readonly VendorFinanceGlobalRoleCandidateItem[];
};

export type VendorFinanceAssignGlobalRoleResponse = {
  role_grant_id: string;
  account_ref: string;
  role_code: VendorFinanceGlobalRoleCode;
  version: number;
  replayed: boolean;
};

export type VendorFinanceEndGlobalRoleResponse = {
  role_grant_id: string;
  account_ref: string;
  valid_to: string;
  replayed: boolean;
};

export type VendorFinanceEvidenceReserveResponse = {
  evidence_id: string;
  target_kind: VendorFinanceEvidenceTargetKind;
  target_id: string;
  mime_type: VendorFinanceEvidenceMimeType;
  size_bytes: number;
  checksum_sha256: string;
  upload: {
    method: "PUT";
    url: string;
    expires_at: string;
    headers: Readonly<Record<string, string>>;
  };
  replayed: boolean;
};

export type VendorFinanceEvidenceFinalizeResponse = {
  evidence: VendorFinanceEvidenceSummary & {
    target_kind: VendorFinanceEvidenceTargetKind;
    target_id: string;
  };
  replayed: boolean;
};

export type VendorFinanceEvidenceDownloadResponse = {
  evidence_id: string;
  target_kind: VendorFinanceEvidenceTargetKind;
  target_id: string;
  mime_type: VendorFinanceEvidenceMimeType;
  size_bytes: number;
  checksum_sha256: string;
  download: {
    url: string;
    expires_at: string;
  };
};

// Internal projection helpers
function nonEmptyStr(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

function nullableStr(value: unknown): string | null | undefined {
  return value === null ? null : (nonEmptyStr(value) ?? undefined);
}

function nonNegInt(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function posInt(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1 ? value : null;
}

function boolVal(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

function signedMoneyStr(value: unknown): string | null {
  const parsed = parseSignedMinorAmount(value);
  return parsed.ok ? parsed.canonical : null;
}

function nonNegativeMoneyStr(value: unknown): string | null {
  const parsed = parseNonNegativeMinorAmount(value);
  return parsed.ok ? parsed.canonical : null;
}

function positiveMoneyStr(value: unknown): string | null {
  const parsed = parsePositiveMinorAmount(value);
  return parsed.ok ? parsed.canonical : null;
}

function uuidStr(value: unknown): string | null {
  return typeof value === "string" && UUID_REGEX.test(value) ? value.toLowerCase() : null;
}

function nullableUuidStr(value: unknown): string | null | undefined {
  return value === null ? null : (uuidStr(value) ?? undefined);
}

function dateStr(value: unknown): string | null {
  const parsed = parseBusinessCalendarDate(value);
  return parsed.ok ? parsed.date : null;
}

function nullableDateStr(value: unknown): string | null | undefined {
  return value === null ? null : (dateStr(value) ?? undefined);
}

function ledgerScopeVal(value: unknown): VendorFinanceLedgerScope | null {
  return value === "PROJECT_ACCOUNTANT" || value === "LEGACY_UNALLOCATED" ? value : null;
}

function contractTypeVal(value: unknown): VendorFinanceContractType | null {
  return value === "SEASONAL" || value === "OFFICIAL" || value === "UNCLASSIFIED"
    ? value
    : null;
}

function classifiedContractTypeVal(
  value: unknown,
): ClassifiedVendorFinanceContractType | null {
  return value === "SEASONAL" || value === "OFFICIAL" ? value : null;
}

function contractTypeFilterVal(value: unknown): VendorFinanceContractTypeFilter | null {
  return value === "all" ||
    value === "SEASONAL" ||
    value === "OFFICIAL" ||
    value === "UNCLASSIFIED"
    ? value
    : null;
}

function visibilityScopeVal(value: unknown): VendorFinanceVisibilityScope | null {
  return value === "ALL" || value === "PROJECT_SCOPED" || value === "NONE" ? value : null;
}

function writeScopeVal(value: unknown): VendorFinanceWriteScope | null {
  return value === "ALL" || value === "ASSIGNED_PROJECTS" || value === "NONE" ? value : null;
}

function authoritySourceVal(value: unknown): VendorFinanceAuthoritySource | null {
  return value === "full_admin" ||
    value === "accounting_department" ||
    value === "direct_grant_record" ||
    value === "direct_grant_view" ||
    value === "cash_holder" ||
    value === "cash_holder_record_behalf" ||
    value === "global_reconciler" ||
    value === "none"
    ? value
    : null;
}

function globalRoleVal(value: unknown): VendorFinanceGlobalRoleCode | null {
  return typeof value === "string" &&
    (VENDOR_FINANCE_GLOBAL_ROLE_CODES as readonly string[]).includes(value)
    ? (value as VendorFinanceGlobalRoleCode)
    : null;
}

function adminGrantStateVal(value: unknown): VendorFinanceAdminGrantState | null {
  return typeof value === "string" &&
    (VENDOR_FINANCE_ADMIN_GRANT_STATES as readonly string[]).includes(value)
    ? (value as VendorFinanceAdminGrantState)
    : null;
}

function balanceDirectionVal(value: unknown): VendorFinanceBalanceDirection | null {
  return value === "PAYABLE" || value === "BALANCED" || value === "ADVANCE" ? value : null;
}

function listBalanceDirectionVal(value: unknown): VendorFinanceListBalanceDirection | null {
  return value === "PAYABLE" ||
    value === "BALANCED" ||
    value === "ADVANCE" ||
    value === "MULTI_LEDGER"
    ? value
    : null;
}

function partnerKindVal(value: unknown): VendorFinancePartnerKind | null {
  return value === "VENDOR" || value === "COLLABORATOR" ? value : null;
}

function partnerKindFilterVal(value: unknown): VendorFinancePartnerKindFilter | null {
  return value === "ALL" || value === "VENDOR" || value === "COLLABORATOR" ? value : null;
}

function nullableTaxTypeVal(value: unknown): VendorFinanceTaxType | null | undefined {
  if (value === null) return null;
  if (value === "VAT" || value === "TNCN") return value;
  return undefined;
}

function taxTypeFilterVal(value: unknown): VendorFinanceTaxTypeFilter | null {
  return value === "all" || value === "VAT" || value === "TNCN" || value === "UNCLASSIFIED"
    ? value
    : null;
}

function groupByVal(value: unknown): VendorFinanceGroupBy | null {
  return value === "partner" || value === "project" ? value : null;
}

function nullableDueStatusVal(value: unknown): VendorFinanceDueStatus | null | undefined {
  if (value === null) return null;
  return typeof value === "string" &&
    (VENDOR_FINANCE_DUE_STATUSES as readonly string[]).includes(value)
    ? (value as VendorFinanceDueStatus)
    : undefined;
}

function periodStatusVal(value: unknown): FinanceAccountingPeriodStatus | null {
  return value === "OPEN" || value === "CLOSED" ? value : null;
}

function balanceFilterVal(value: unknown): VendorFinanceBalanceFilter | null {
  return typeof value === "string" &&
    (VENDOR_FINANCE_BALANCE_FILTERS as readonly string[]).includes(value)
    ? (value as VendorFinanceBalanceFilter)
    : null;
}

function taxRateBpsVal(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= 10000
    ? value
    : null;
}

function nullableTaxPayeeKindVal(value: unknown): VendorFinanceTaxPayeeKind | null | undefined {
  if (value === null) return null;
  if (value === "PARTNER_VAT" || value === "STATE_PIT") return value;
  return undefined;
}

function taxSettlementStatusVal(value: unknown): VendorFinanceEntryTaxSettlementStatus | null {
  return value === "NONE" || value === "UNPAID" || value === "PAID" ? value : null;
}

function nullableTaxDocNoStr(value: unknown): string | null | undefined {
  if (value === null) return null;
  return typeof value === "string" && TAX_DOCUMENT_NO_REGEX.test(value) ? value : undefined;
}

function monthlyTaxStatusFilterVal(value: unknown): VendorFinanceMonthlyTaxStatusFilter | null {
  return typeof value === "string" &&
    (VENDOR_FINANCE_MONTHLY_TAX_STATUS_FILTERS as readonly string[]).includes(value)
    ? (value as VendorFinanceMonthlyTaxStatusFilter)
    : null;
}

function monthlyPeriodModeVal(value: unknown): VendorFinanceMonthlyPeriodMode | null {
  return typeof value === "string" &&
    (VENDOR_FINANCE_MONTHLY_PERIOD_MODES as readonly string[]).includes(value)
    ? (value as VendorFinanceMonthlyPeriodMode)
    : null;
}

function parseOptionalBoolFlag(
  record: Record<string, unknown>,
  key: string,
): { ok: true; present: boolean; value: boolean | undefined } | { ok: false } {
  if (!(key in record)) {
    return { ok: true, present: false, value: undefined };
  }
  const parsed = boolVal(record[key]);
  if (parsed === null) {
    return { ok: false };
  }
  return { ok: true, present: true, value: parsed };
}

export function projectPartnerSafePeriod(
  value: unknown,
): FinancePartnerSafeAccountingPeriod | null {
  if (
    !isRecord(value) ||
    !exactKeys(value, [
      "period_id",
      "period_code",
      "label",
      "start_date",
      "end_date",
      "status",
    ])
  ) {
    return null;
  }
  const periodId = uuidStr(value.period_id);
  const periodCode = nonEmptyStr(value.period_code);
  const label = nonEmptyStr(value.label);
  const startDate = dateStr(value.start_date);
  const endDate = dateStr(value.end_date);
  const status = periodStatusVal(value.status);
  if (
    periodId === null ||
    periodCode === null ||
    label === null ||
    startDate === null ||
    endDate === null ||
    status === null
  ) {
    return null;
  }
  return {
    period_id: periodId,
    period_code: periodCode,
    label,
    start_date: startDate,
    end_date: endDate,
    status,
  };
}

export function projectAccountingPeriod(value: unknown): FinanceAccountingPeriod | null {
  if (
    !isRecord(value) ||
    !requiredAndOptionalKeysOnly(
      value,
      [
        "period_id",
        "period_code",
        "label",
        "start_date",
        "end_date",
        "status",
        "closed_at",
        "closed_by_display_name",
        "close_reason",
        "reopened_at",
        "reopened_by_display_name",
        "reopen_reason",
        "version",
        "created_at",
        "updated_at",
      ],
      ["entry_count"],
    )
  ) {
    return null;
  }
  const hasEntryCount = "entry_count" in value;
  const entryCountRaw = value.entry_count;
  const entryCount =
    !hasEntryCount
      ? undefined
      : typeof entryCountRaw === "number" &&
          Number.isSafeInteger(entryCountRaw) &&
          entryCountRaw >= 0
        ? entryCountRaw
        : null;
  if (entryCount === null) {
    return null;
  }
  const periodId = uuidStr(value.period_id);
  const periodCode = nonEmptyStr(value.period_code);
  const label = nonEmptyStr(value.label);
  const startDate = dateStr(value.start_date);
  const endDate = dateStr(value.end_date);
  const status = periodStatusVal(value.status);
  const closedAt = nullableStr(value.closed_at);
  const closedBy = nullableStr(value.closed_by_display_name);
  const closeReason = nullableStr(value.close_reason);
  const reopenedAt = nullableStr(value.reopened_at);
  const reopenedBy = nullableStr(value.reopened_by_display_name);
  const reopenReason = nullableStr(value.reopen_reason);
  const version = posInt(value.version);
  const createdAt = nonEmptyStr(value.created_at);
  const updatedAt = nonEmptyStr(value.updated_at);
  if (
    periodId === null ||
    periodCode === null ||
    label === null ||
    startDate === null ||
    endDate === null ||
    status === null ||
    closedAt === undefined ||
    closedBy === undefined ||
    closeReason === undefined ||
    reopenedAt === undefined ||
    reopenedBy === undefined ||
    reopenReason === undefined ||
    version === null ||
    createdAt === null ||
    updatedAt === null
  ) {
    return null;
  }
  return {
    period_id: periodId,
    period_code: periodCode,
    label,
    start_date: startDate,
    end_date: endDate,
    status,
    ...(entryCount !== undefined ? { entry_count: entryCount } : {}),
    closed_at: closedAt,
    closed_by_display_name: closedBy,
    close_reason: closeReason,
    reopened_at: reopenedAt,
    reopened_by_display_name: reopenedBy,
    reopen_reason: reopenReason,
    version,
    created_at: createdAt,
    updated_at: updatedAt,
  };
}

export function projectResolvedPeriodWindow(
  value: unknown,
): FinanceResolvedPeriodWindow | null {
  if (
    !isRecord(value) ||
    !requiredAndOptionalKeysOnly(
      value,
      [
        "period_id",
        "period_code",
        "label",
        "start_date",
        "end_date",
        "status",
        "month",
      ],
      ["mode"],
    )
  ) {
    return null;
  }
  const hasMode = "mode" in value;
  const mode = hasMode
    ? value.mode === "all" ||
      value.mode === "period" ||
      value.mode === "month" ||
      value.mode === "custom"
      ? value.mode
      : null
    : undefined;
  const periodId = nullableUuidStr(value.period_id);
  const periodCode = nullableStr(value.period_code);
  const label = nullableStr(value.label);
  const startDate = dateStr(value.start_date);
  const endDate = dateStr(value.end_date);
  const status = value.status === null ? null : periodStatusVal(value.status) ?? undefined;
  let month: string | null | undefined = undefined;
  if (value.month === null) {
    month = null;
  } else {
    const parsedMonth = parseCalendarMonthParam(value.month);
    if (parsedMonth.ok) month = parsedMonth.month;
  }
  if (
    (hasMode && mode === null) ||
    periodId === undefined ||
    periodCode === undefined ||
    label === undefined ||
    startDate === null ||
    endDate === null ||
    status === undefined ||
    month === undefined
  ) {
    return null;
  }
  return {
    ...(hasMode && mode ? { mode } : {}),
    period_id: periodId,
    period_code: periodCode,
    label,
    start_date: startDate,
    end_date: endDate,
    status,
    month,
  };
}

export function projectListAccountingPeriods(
  value: unknown,
): FinanceListAccountingPeriodsResponse | null {
  if (
    !isRecord(value) ||
    !requiredAndOptionalKeysOnly(
      value,
      ["authorization_date", "periods"],
      ["can_manage_periods"],
    ) ||
    !Array.isArray(value.periods)
  ) {
    return null;
  }
  const authorizationDate = dateStr(value.authorization_date);
  const hasCanManage = "can_manage_periods" in value;
  const canManage = hasCanManage ? boolVal(value.can_manage_periods) : undefined;
  if (authorizationDate === null || (hasCanManage && canManage === null)) {
    return null;
  }
  const periods: (FinanceAccountingPeriod | FinancePartnerSafeAccountingPeriod)[] = [];
  for (const item of value.periods) {
    const p = hasCanManage
      ? projectAccountingPeriod(item)
      : projectPartnerSafePeriod(item);
    if (!p) return null;
    periods.push(p);
  }
  return {
    authorization_date: authorizationDate,
    ...(hasCanManage && canManage !== undefined && canManage !== null
      ? { can_manage_periods: canManage }
      : {}),
    periods,
  };
}

export function projectAccountingPeriodMutation(
  value: unknown,
): FinanceAccountingPeriodMutationResponse | null {
  if (!isRecord(value) || !exactKeys(value, ["period", "replayed"])) return null;
  const period = projectAccountingPeriod(value.period);
  const replayed = boolVal(value.replayed);
  if (!period || replayed === null) return null;
  return { period, replayed };
}

export function projectAccountingPeriodDeleteMutation(
  value: unknown,
): FinanceAccountingPeriodDeleteResponse | null {
  if (
    !isRecord(value) ||
    !exactKeys(value, [
      "deleted_period_id",
      "deleted_period_code",
      "deleted_label",
      "replayed",
    ])
  ) {
    return null;
  }
  const deletedPeriodId = uuidStr(value.deleted_period_id);
  const deletedPeriodCode = nonEmptyStr(value.deleted_period_code);
  const deletedLabel = nonEmptyStr(value.deleted_label);
  const replayed = boolVal(value.replayed);
  if (!deletedPeriodId || !deletedPeriodCode || !deletedLabel || replayed === null) {
    return null;
  }
  return {
    deleted_period_id: deletedPeriodId,
    deleted_period_code: deletedPeriodCode,
    deleted_label: deletedLabel,
    replayed,
  };
}

function projectAccountSummary(value: unknown): VendorFinanceAccountSummary | null {
  if (
    !isRecord(value) ||
    !exactKeys(value, [
      "account_ref",
      "display_name",
      "login_id",
      "personnel_code",
      "account_enabled",
    ])
  ) {
    return null;
  }
  const accountRef = uuidStr(value.account_ref);
  const displayName = nonEmptyStr(value.display_name);
  const loginId = nullableStr(value.login_id);
  const personnelCode = nullableStr(value.personnel_code);
  const accountEnabled = boolVal(value.account_enabled);
  if (
    accountRef === null ||
    displayName === null ||
    loginId === undefined ||
    personnelCode === undefined ||
    accountEnabled === null
  ) {
    return null;
  }
  return {
    account_ref: accountRef,
    display_name: displayName,
    login_id: loginId,
    personnel_code: personnelCode,
    account_enabled: accountEnabled,
  };
}

export function projectActorAccess(value: unknown): VendorFinanceActorAccessProjection | null {
  if (
    !isRecord(value) ||
    !requiredAndOptionalKeysOnly(
      value,
      [
        "allowed",
        "authority_source",
        "visibility_scope",
        "record_scope",
        "reconcile_scope",
        "global_role_code",
        "can_view",
        "can_record",
        "can_reconcile",
        "can_manage_project_assignments",
        "active_assigned_project_count",
        "authorization_date",
      ],
      [
        "can_manage_periods",
        "can_manage_partner_tax_type",
        "can_view_shared_advance",
        "can_fund_vendor_advance",
        "can_record_vendor_refund",
        "can_apply_vendor_advance",
      ],
    )
  ) {
    return null;
  }
  const authorizationDate = dateStr(value.authorization_date);
  const allowed = boolVal(value.allowed);
  const canView = boolVal(value.can_view);
  const canRecord = boolVal(value.can_record);
  const canReconcile = boolVal(value.can_reconcile);
  const canManage = boolVal(value.can_manage_project_assignments);
  const hasCanManagePeriods = "can_manage_periods" in value;
  const canManagePeriods = hasCanManagePeriods
    ? boolVal(value.can_manage_periods)
    : undefined;
  const taxTypeManageFlag = parseOptionalBoolFlag(value, "can_manage_partner_tax_type");
  const visScope = visibilityScopeVal(value.visibility_scope);
  const recScope = writeScopeVal(value.record_scope);
  const reconScope = writeScopeVal(value.reconcile_scope);
  const roleCode =
    value.global_role_code === null ? null : globalRoleVal(value.global_role_code);
  const assignedCount = nonNegInt(value.active_assigned_project_count);
  const source = authoritySourceVal(value.authority_source);
  if (
    authorizationDate === null ||
    allowed === null ||
    canView === null ||
    canRecord === null ||
    canReconcile === null ||
    canManage === null ||
    (hasCanManagePeriods && canManagePeriods === null) ||
    !taxTypeManageFlag.ok ||
    visScope === null ||
    recScope === null ||
    reconScope === null ||
    (value.global_role_code !== null && roleCode === null) ||
    assignedCount === null ||
    source === null
  ) {
    return null;
  }
  const defaultFund =
    source === "full_admin" ||
    source === "direct_grant_record" ||
    source === "cash_holder" ||
    source === "cash_holder_record_behalf";
  const canViewShared =
    "can_view_shared_advance" in value
      ? boolVal(value.can_view_shared_advance)
      : canView;
  const canFund =
    "can_fund_vendor_advance" in value
      ? boolVal(value.can_fund_vendor_advance)
      : defaultFund;
  const canRefund =
    "can_record_vendor_refund" in value
      ? boolVal(value.can_record_vendor_refund)
      : defaultFund;
  const canApply =
    "can_apply_vendor_advance" in value
      ? boolVal(value.can_apply_vendor_advance)
      : canRecord;
  if (
    canViewShared === null ||
    canFund === null ||
    canRefund === null ||
    canApply === null
  ) {
    return null;
  }
  if ((canRecord || canReconcile || canManage || canFund || canRefund || canApply) && !canView) {
    return null;
  }
  if (allowed !== canView) return null;
  return {
    authorization_date: authorizationDate,
    allowed,
    can_view: canView,
    can_record: canRecord,
    can_reconcile: canReconcile,
    can_manage_project_assignments: canManage,
    ...(hasCanManagePeriods && canManagePeriods !== null && canManagePeriods !== undefined
      ? { can_manage_periods: canManagePeriods }
      : {}),
    ...(taxTypeManageFlag.present && taxTypeManageFlag.value !== undefined
      ? { can_manage_partner_tax_type: taxTypeManageFlag.value }
      : {}),
    can_view_shared_advance: canViewShared,
    can_fund_vendor_advance: canFund,
    can_record_vendor_refund: canRefund,
    can_apply_vendor_advance: canApply,
    visibility_scope: visScope,
    record_scope: recScope,
    reconcile_scope: reconScope,
    global_role_code: roleCode,
    active_assigned_project_count: assignedCount,
    authority_source: source,
  };
}

export function projectActorContextOptions(
  value: unknown,
): VendorFinanceActorContextOptionsResponse | null {
  if (
    !isRecord(value) ||
    !requiredAndOptionalKeysOnly(
      value,
      [
        "authorization_date",
        "allowed_actions",
        "has_legacy_unallocated",
        "projects",
        "vendors",
        "accountants",
      ],
      ["collaborators", "partners", "periods"],
    ) ||
    !isRecord(value.allowed_actions) ||
    !requiredAndOptionalKeysOnly(
      value.allowed_actions,
      [
        "visibility_scope",
        "record_scope",
        "reconcile_scope",
        "can_view",
        "can_record",
        "can_reconcile",
        "can_manage_project_assignments",
      ],
      [
        "can_manage_periods",
        "can_manage_partner_tax_type",
        "can_view_shared_advance",
        "can_fund_vendor_advance",
        "can_record_vendor_refund",
        "can_apply_vendor_advance",
      ],
    ) ||
    !Array.isArray(value.projects) ||
    !Array.isArray(value.vendors) ||
    !Array.isArray(value.accountants)
  ) {
    return null;
  }
  const authorizationDate = dateStr(value.authorization_date);
  const visScope = visibilityScopeVal(value.allowed_actions.visibility_scope);
  const recScope = writeScopeVal(value.allowed_actions.record_scope);
  const reconScope = writeScopeVal(value.allowed_actions.reconcile_scope);
  const canView = boolVal(value.allowed_actions.can_view);
  const canRecord = boolVal(value.allowed_actions.can_record);
  const canReconcile = boolVal(value.allowed_actions.can_reconcile);
  const canManage = boolVal(value.allowed_actions.can_manage_project_assignments);
  const hasCanManagePeriods = "can_manage_periods" in value.allowed_actions;
  const canManagePeriods = hasCanManagePeriods
    ? boolVal(value.allowed_actions.can_manage_periods)
    : undefined;
  const taxTypeManageFlag = parseOptionalBoolFlag(
    value.allowed_actions,
    "can_manage_partner_tax_type",
  );
  const canViewShared =
    "can_view_shared_advance" in value.allowed_actions
      ? boolVal(value.allowed_actions.can_view_shared_advance)
      : true;
  const canFund =
    "can_fund_vendor_advance" in value.allowed_actions
      ? boolVal(value.allowed_actions.can_fund_vendor_advance)
      : recScope === "ALL";
  const canRefund =
    "can_record_vendor_refund" in value.allowed_actions
      ? boolVal(value.allowed_actions.can_record_vendor_refund)
      : recScope === "ALL";
  const canApply =
    "can_apply_vendor_advance" in value.allowed_actions
      ? boolVal(value.allowed_actions.can_apply_vendor_advance)
      : canRecord;
  const hasLegacy = boolVal(value.has_legacy_unallocated);
  if (
    authorizationDate === null ||
    visScope === null ||
    recScope === null ||
    reconScope === null ||
    canView !== true ||
    canRecord === null ||
    canReconcile === null ||
    canManage === null ||
    (hasCanManagePeriods && canManagePeriods === null) ||
    !taxTypeManageFlag.ok ||
    canViewShared === null ||
    canFund === null ||
    canRefund === null ||
    canApply === null ||
    hasLegacy === null
  ) {
    return null;
  }

  const projects: VendorFinanceContextProjectOption[] = [];
  for (const rawProj of value.projects) {
    if (
      !isRecord(rawProj) ||
      !exactKeys(rawProj, [
        "project_id",
        "display_name",
        "active",
        "active_accountant_ref",
        "active_accountant_display_name",
        "has_active_accountant",
        "can_record_for_project",
        "can_reconcile_for_project",
      ])
    ) {
      return null;
    }
    const projectId = isCanonicalProjectId(rawProj.project_id) ? rawProj.project_id : null;
    const displayName = nonEmptyStr(rawProj.display_name);
    const active = boolVal(rawProj.active);
    const activeAccountantRef = nullableUuidStr(rawProj.active_accountant_ref);
    const activeAccountantName = nullableStr(rawProj.active_accountant_display_name);
    const hasActiveAccountant = boolVal(rawProj.has_active_accountant);
    const canRecordProject = boolVal(rawProj.can_record_for_project);
    const canReconcileProject = boolVal(rawProj.can_reconcile_for_project);
    if (
      projectId === null ||
      displayName === null ||
      active === null ||
      activeAccountantRef === undefined ||
      activeAccountantName === undefined ||
      hasActiveAccountant === null ||
      canRecordProject === null ||
      canReconcileProject === null
    ) {
      return null;
    }
    projects.push({
      project_id: projectId,
      display_name: displayName,
      active,
      active_accountant_ref: activeAccountantRef,
      active_accountant_display_name: activeAccountantName,
      has_active_accountant: hasActiveAccountant,
      can_record_for_project: canRecordProject,
      can_reconcile_for_project: canReconcileProject,
    });
  }

  const vendors: VendorFinanceContextVendorOption[] = [];
  for (const rawVendor of value.vendors) {
    if (
      !isRecord(rawVendor) ||
      !requiredAndOptionalKeysOnly(
        rawVendor,
        ["vendor_id", "display_name", "active"],
        ["tax_type", "default_tax_rate_bps", "account_username"],
      )
    ) {
      return null;
    }
    const vendorId = isCanonicalVendorId(rawVendor.vendor_id) ? rawVendor.vendor_id : null;
    const displayName = nonEmptyStr(rawVendor.display_name);
    const active = boolVal(rawVendor.active);
    const hasTaxType = "tax_type" in rawVendor;
    const taxType = hasTaxType ? nullableTaxTypeVal(rawVendor.tax_type) : undefined;
    const hasTaxRate = "default_tax_rate_bps" in rawVendor;
    const taxRateBps = hasTaxRate ? taxRateBpsVal(rawVendor.default_tax_rate_bps) : undefined;
    const hasAccountUsername = "account_username" in rawVendor;
    const accountUsername = hasAccountUsername ? nullableStr(rawVendor.account_username) : undefined;
    if (
      vendorId === null ||
      displayName === null ||
      active === null ||
      (hasTaxType && taxType === undefined) ||
      (hasTaxRate && taxRateBps === null) ||
      (hasAccountUsername && accountUsername === undefined)
    ) {
      return null;
    }
    vendors.push({
      vendor_id: vendorId,
      display_name: displayName,
      active,
      ...(hasTaxType ? { tax_type: taxType } : {}),
      ...(hasTaxRate && taxRateBps !== null && taxRateBps !== undefined
        ? { default_tax_rate_bps: taxRateBps }
        : {}),
      ...(hasAccountUsername ? { account_username: accountUsername } : {}),
    });
  }

  let collaborators: VendorFinanceContextCollaboratorOption[] | undefined;
  if ("collaborators" in value) {
    if (!Array.isArray(value.collaborators)) return null;
    collaborators = [];
    for (const rawCollab of value.collaborators) {
      if (
        !isRecord(rawCollab) ||
        !requiredAndOptionalKeysOnly(
          rawCollab,
          ["collaborator_id", "display_name", "active", "tax_type"],
          ["default_tax_rate_bps", "account_username"],
        )
      ) {
        return null;
      }
      const collaboratorId = isCanonicalVendorId(rawCollab.collaborator_id)
        ? rawCollab.collaborator_id
        : null;
      const displayName = nonEmptyStr(rawCollab.display_name);
      const active = boolVal(rawCollab.active);
      const taxType = nullableTaxTypeVal(rawCollab.tax_type);
      const hasTaxRate = "default_tax_rate_bps" in rawCollab;
      const taxRateBps = hasTaxRate ? taxRateBpsVal(rawCollab.default_tax_rate_bps) : undefined;
      const hasAccountUsername = "account_username" in rawCollab;
      const accountUsername = hasAccountUsername ? nullableStr(rawCollab.account_username) : undefined;
      if (
        collaboratorId === null ||
        displayName === null ||
        active === null ||
        taxType === undefined ||
        (hasTaxRate && taxRateBps === null) ||
        (hasAccountUsername && accountUsername === undefined)
      ) {
        return null;
      }
      collaborators.push({
        collaborator_id: collaboratorId,
        display_name: displayName,
        active,
        tax_type: taxType,
        ...(hasTaxRate && taxRateBps !== null && taxRateBps !== undefined
          ? { default_tax_rate_bps: taxRateBps }
          : {}),
        ...(hasAccountUsername ? { account_username: accountUsername } : {}),
      });
    }
  }

  let partners: VendorFinanceContextPartnerOption[] | undefined;
  if ("partners" in value) {
    if (!Array.isArray(value.partners)) return null;
    partners = [];
    for (const rawPartner of value.partners) {
      if (
        !isRecord(rawPartner) ||
        !requiredAndOptionalKeysOnly(
          rawPartner,
          ["partner_kind", "partner_id", "display_name", "active", "tax_type"],
          ["default_tax_rate_bps", "account_username"],
        )
      ) {
        return null;
      }
      const partnerKind = partnerKindVal(rawPartner.partner_kind);
      const partnerId = isCanonicalVendorId(rawPartner.partner_id)
        ? rawPartner.partner_id
        : null;
      const displayName = nonEmptyStr(rawPartner.display_name);
      const active = boolVal(rawPartner.active);
      const taxType = nullableTaxTypeVal(rawPartner.tax_type);
      const hasTaxRate = "default_tax_rate_bps" in rawPartner;
      const taxRateBps = hasTaxRate ? taxRateBpsVal(rawPartner.default_tax_rate_bps) : undefined;
      const hasAccountUsername = "account_username" in rawPartner;
      const accountUsername = hasAccountUsername ? nullableStr(rawPartner.account_username) : undefined;
      if (
        partnerKind === null ||
        partnerId === null ||
        displayName === null ||
        active === null ||
        taxType === undefined ||
        (hasTaxRate && taxRateBps === null) ||
        (hasAccountUsername && accountUsername === undefined)
      ) {
        return null;
      }
      partners.push({
        partner_kind: partnerKind,
        partner_id: partnerId,
        display_name: displayName,
        active,
        tax_type: taxType,
        ...(hasTaxRate && taxRateBps !== null && taxRateBps !== undefined
          ? { default_tax_rate_bps: taxRateBps }
          : {}),
        ...(hasAccountUsername ? { account_username: accountUsername } : {}),
      });
    }
  }

  const accountants: VendorFinanceContextAccountantOption[] = [];
  for (const rawAcc of value.accountants) {
    if (!isRecord(rawAcc) || !exactKeys(rawAcc, ["accountant_ref", "display_name"])) {
      return null;
    }
    const accountantRef = uuidStr(rawAcc.accountant_ref);
    const displayName = nonEmptyStr(rawAcc.display_name);
    if (accountantRef === null || displayName === null) return null;
    accountants.push({ accountant_ref: accountantRef, display_name: displayName });
  }

  let periods: FinancePartnerSafeAccountingPeriod[] | undefined;
  if ("periods" in value) {
    if (!Array.isArray(value.periods)) return null;
    periods = [];
    for (const rawPer of value.periods) {
      const p = projectPartnerSafePeriod(rawPer);
      if (!p) return null;
      periods.push(p);
    }
  }

  return {
    authorization_date: authorizationDate,
    allowed_actions: {
      visibility_scope: visScope,
      record_scope: recScope,
      reconcile_scope: reconScope,
      can_view: true,
      can_record: canRecord,
      can_reconcile: canReconcile,
      can_manage_project_assignments: canManage,
      ...(hasCanManagePeriods && canManagePeriods !== null && canManagePeriods !== undefined
        ? { can_manage_periods: canManagePeriods }
        : {}),
      ...(taxTypeManageFlag.present && taxTypeManageFlag.value !== undefined
        ? { can_manage_partner_tax_type: taxTypeManageFlag.value }
        : {}),
      can_view_shared_advance: canViewShared,
      can_fund_vendor_advance: canFund,
      can_record_vendor_refund: canRefund,
      can_apply_vendor_advance: canApply,
    },
    has_legacy_unallocated: hasLegacy,
    projects,
    vendors,
    ...(collaborators !== undefined ? { collaborators } : {}),
    ...(partners !== undefined ? { partners } : {}),
    accountants,
    ...(periods !== undefined ? { periods } : {}),
  };
}

export function projectEvidenceSummary(value: unknown): VendorFinanceEvidenceSummary | null {
  if (
    !isRecord(value) ||
    !exactKeys(value, [
      "evidence_id",
      "status",
      "mime_type",
      "size_bytes",
      "checksum_sha256",
      "finalized_at",
    ])
  ) {
    return null;
  }
  const evidenceId = uuidStr(value.evidence_id);
  const mimeType =
    value.mime_type === "image/jpeg" || value.mime_type === "image/png" ? value.mime_type : null;
  const sizeBytes = posInt(value.size_bytes);
  const checksum =
    typeof value.checksum_sha256 === "string" && SHA256_HEX_REGEX.test(value.checksum_sha256)
      ? value.checksum_sha256.toLowerCase()
      : null;
  const finalizedAt = nonEmptyStr(value.finalized_at);
  if (
    value.status !== "READY" ||
    evidenceId === null ||
    mimeType === null ||
    sizeBytes === null ||
    sizeBytes > VENDOR_FINANCE_EVIDENCE_MAX_BYTES ||
    checksum === null ||
    finalizedAt === null
  ) {
    return null;
  }
  return {
    evidence_id: evidenceId,
    status: "READY",
    mime_type: mimeType,
    size_bytes: sizeBytes,
    checksum_sha256: checksum,
    finalized_at: finalizedAt,
  };
}

export function projectVendorFinanceEntry(value: unknown): VendorFinanceEntryProjection | null {
  if (
    !isRecord(value) ||
    !requiredAndOptionalKeysOnly(
      value,
      [
        "entry_id",
        "vendor_id",
        "vendor_display_name_snapshot",
        "vendor_active",
        "ledger_scope",
        "project_id",
        "project_display_name_snapshot",
        "accountant_ref",
        "responsible_accountant_display_name",
        "contract_type",
        "vendor_sequence",
        "cursor_sequence",
        "document_no",
        "document_kind",
        "document_title_vi",
        "entry_type",
        "amount_minor",
        "balance_before_minor",
        "balance_delta_minor",
        "balance_after_minor",
        "effective_date",
        "reason",
        "opening_batch_id",
        "reverses_entry_id",
        "reverses_document_no",
        "reversed_by_entry_id",
        "reversed_by_document_no",
        "can_reverse",
        "can_attach_evidence",
        "evidence",
        "created_by_display_name",
        "created_at",
        "internal_disclaimer",
      ],
      [
        "partner_kind",
        "partner_id",
        "partner_display_name_snapshot",
        "partner_active",
        "tax_type",
        "tax_rate_bps",
        "tax_amount_minor",
        "tax_signed_delta_minor",
        "tax_payee_kind",
        "tax_settlement_status",
        "tax_paid_date",
        "tax_settlement_id",
        "tax_settlement_document_no",
        "can_settle_tax",
        "can_reverse_tax_settlement",
        "can_edit_tax",
        "period_id",
        "period_code",
        "period_label",
        "due_date",
        "reference_document_no",
        "remaining_payable_minor",
        "due_status",
        "overdue_days",
        "is_reversed_as_of",
      ],
    )
  ) {
    return null;
  }
  const entryId = uuidStr(value.entry_id);
  const vendorId = isCanonicalVendorId(value.vendor_id) ? value.vendor_id : null;
  const vendorDisplayNameSnapshot = nonEmptyStr(value.vendor_display_name_snapshot);
  const vendorActive = boolVal(value.vendor_active);
  const hasPartnerKind = "partner_kind" in value;
  const partnerKind = hasPartnerKind ? partnerKindVal(value.partner_kind) : undefined;
  const hasPartnerId = "partner_id" in value;
  const partnerId = hasPartnerId
    ? isCanonicalVendorId(value.partner_id)
      ? value.partner_id
      : null
    : undefined;
  const hasPartnerName = "partner_display_name_snapshot" in value;
  const partnerName = hasPartnerName ? nonEmptyStr(value.partner_display_name_snapshot) : undefined;
  const hasPartnerActive = "partner_active" in value;
  const partnerActive = hasPartnerActive ? boolVal(value.partner_active) : undefined;
  const hasTaxType = "tax_type" in value;
  const taxType = hasTaxType ? nullableTaxTypeVal(value.tax_type) : undefined;
  const hasTaxRateBps = "tax_rate_bps" in value;
  const taxRateBps = hasTaxRateBps ? taxRateBpsVal(value.tax_rate_bps) : undefined;
  const hasTaxAmountMinor = "tax_amount_minor" in value;
  const taxAmountMinor = hasTaxAmountMinor
    ? nonNegativeMoneyStr(value.tax_amount_minor)
    : undefined;
  const hasTaxSignedDeltaMinor = "tax_signed_delta_minor" in value;
  const taxSignedDeltaMinor = hasTaxSignedDeltaMinor
    ? signedMoneyStr(value.tax_signed_delta_minor)
    : undefined;
  const hasTaxPayeeKind = "tax_payee_kind" in value;
  const taxPayeeKind = hasTaxPayeeKind
    ? nullableTaxPayeeKindVal(value.tax_payee_kind)
    : undefined;
  const hasTaxSettlementStatus = "tax_settlement_status" in value;
  const taxSettlementStatus = hasTaxSettlementStatus
    ? taxSettlementStatusVal(value.tax_settlement_status)
    : undefined;
  const hasTaxPaidDate = "tax_paid_date" in value;
  const taxPaidDate = hasTaxPaidDate ? nullableDateStr(value.tax_paid_date) : undefined;
  const hasTaxSettlementId = "tax_settlement_id" in value;
  const taxSettlementId = hasTaxSettlementId
    ? nullableUuidStr(value.tax_settlement_id)
    : undefined;
  const hasTaxSettlementDocNo = "tax_settlement_document_no" in value;
  const taxSettlementDocNo = hasTaxSettlementDocNo
    ? nullableTaxDocNoStr(value.tax_settlement_document_no)
    : undefined;
  const hasCanSettleTax = "can_settle_tax" in value;
  const canSettleTax = hasCanSettleTax ? boolVal(value.can_settle_tax) : undefined;
  const hasCanReverseTaxSettlement = "can_reverse_tax_settlement" in value;
  const canReverseTaxSettlement = hasCanReverseTaxSettlement
    ? boolVal(value.can_reverse_tax_settlement)
    : undefined;
  const hasCanEditTax = "can_edit_tax" in value;
  const canEditTax = hasCanEditTax ? boolVal(value.can_edit_tax) : undefined;
  const hasPeriodId = "period_id" in value;
  const periodId = hasPeriodId ? nullableUuidStr(value.period_id) : undefined;
  const hasPeriodCode = "period_code" in value;
  const periodCode = hasPeriodCode ? nullableStr(value.period_code) : undefined;
  const hasPeriodLabel = "period_label" in value;
  const periodLabel = hasPeriodLabel ? nullableStr(value.period_label) : undefined;
  const hasDueDate = "due_date" in value;
  const dueDate = hasDueDate ? nullableDateStr(value.due_date) : undefined;
  const hasRefDocNo = "reference_document_no" in value;
  const refDocNo = hasRefDocNo ? nullableStr(value.reference_document_no) : undefined;
  const hasRemaining = "remaining_payable_minor" in value;
  const remainingPayable = hasRemaining
    ? value.remaining_payable_minor === null
      ? null
      : nonNegativeMoneyStr(value.remaining_payable_minor)
    : undefined;
  const hasDueStatus = "due_status" in value;
  const dueStatus = hasDueStatus ? nullableDueStatusVal(value.due_status) : undefined;
  const hasOverdueDays = "overdue_days" in value;
  const overdueDays = hasOverdueDays
    ? value.overdue_days === null
      ? null
      : nonNegInt(value.overdue_days)
    : undefined;
  const ledgerScope = ledgerScopeVal(value.ledger_scope);
  const projectId =
    value.project_id === null
      ? null
      : isCanonicalProjectId(value.project_id)
        ? value.project_id
        : undefined;
  const projectDisplayNameSnapshot = nullableStr(value.project_display_name_snapshot);
  const accountantRef = nullableUuidStr(value.accountant_ref);
  const responsibleAccountantName = nullableStr(value.responsible_accountant_display_name);
  const contractType = contractTypeVal(value.contract_type);
  const vendorSequence = posInt(value.vendor_sequence);
  const cursorSequence = posInt(value.cursor_sequence);
  const documentNo =
    typeof value.document_no === "string" && DOCUMENT_NO_REGEX.test(value.document_no)
      ? value.document_no
      : null;
  const documentKind =
    typeof value.document_kind === "string" &&
    (VENDOR_FINANCE_DOCUMENT_KINDS as readonly string[]).includes(value.document_kind)
      ? (value.document_kind as VendorFinanceDocumentKind)
      : null;
  const documentTitleVi = nonEmptyStr(value.document_title_vi);
  const entryType =
    typeof value.entry_type === "string" &&
    (VENDOR_FINANCE_ENTRY_TYPES as readonly string[]).includes(value.entry_type)
      ? (value.entry_type as VendorFinanceEntryType)
      : null;
  const amountMinor = positiveMoneyStr(value.amount_minor);
  const balanceBeforeMinor = signedMoneyStr(value.balance_before_minor);
  const balanceDeltaMinor = signedMoneyStr(value.balance_delta_minor);
  const balanceAfterMinor = signedMoneyStr(value.balance_after_minor);
  const effectiveDate = dateStr(value.effective_date);
  const reason = nonEmptyStr(value.reason);
  const openingBatchId = nullableUuidStr(value.opening_batch_id);
  const reversesEntryId = nullableUuidStr(value.reverses_entry_id);
  const reversesDocNo = nullableStr(value.reverses_document_no);
  const reversedByEntryId = nullableUuidStr(value.reversed_by_entry_id);
  const reversedByDocNo = nullableStr(value.reversed_by_document_no);
  const hasIsReversedAsOf = "is_reversed_as_of" in value;
  const isReversedAsOf = hasIsReversedAsOf ? boolVal(value.is_reversed_as_of) : undefined;
  const canReverse = boolVal(value.can_reverse);
  const canAttachEvidence = boolVal(value.can_attach_evidence);
  const evidence = value.evidence === null ? null : projectEvidenceSummary(value.evidence);
  const createdByDisplayName = nonEmptyStr(value.created_by_display_name);
  const createdAt = nonEmptyStr(value.created_at);
  const disclaimer =
    value.internal_disclaimer === VENDOR_FINANCE_INTERNAL_DISCLAIMER_VI
      ? VENDOR_FINANCE_INTERNAL_DISCLAIMER_VI
      : null;

  if (
    entryId === null ||
    vendorId === null ||
    vendorDisplayNameSnapshot === null ||
    vendorActive === null ||
    (hasPartnerKind && partnerKind === null) ||
    (hasPartnerId && partnerId === null) ||
    (hasPartnerName && partnerName === null) ||
    (hasPartnerActive && partnerActive === null) ||
    (hasTaxType && taxType === undefined) ||
    (hasTaxRateBps && taxRateBps === null) ||
    (hasTaxAmountMinor && taxAmountMinor === null) ||
    (hasTaxSignedDeltaMinor && taxSignedDeltaMinor === null) ||
    (hasTaxPayeeKind && taxPayeeKind === undefined) ||
    (hasTaxSettlementStatus && taxSettlementStatus === null) ||
    (hasTaxPaidDate && taxPaidDate === undefined) ||
    (hasTaxSettlementId && taxSettlementId === undefined) ||
    (hasTaxSettlementDocNo && taxSettlementDocNo === undefined) ||
    (hasCanSettleTax && canSettleTax === null) ||
    (hasCanReverseTaxSettlement && canReverseTaxSettlement === null) ||
    (hasCanEditTax && canEditTax === null) ||
    (hasPeriodId && periodId === undefined) ||
    (hasPeriodCode && periodCode === undefined) ||
    (hasPeriodLabel && periodLabel === undefined) ||
    (hasDueDate && dueDate === undefined) ||
    (hasRefDocNo && refDocNo === undefined) ||
    (hasRemaining && remainingPayable === null && value.remaining_payable_minor !== null) ||
    (hasDueStatus && dueStatus === undefined) ||
    (hasOverdueDays && overdueDays === null && value.overdue_days !== null) ||
    ledgerScope === null ||
    projectId === undefined ||
    projectDisplayNameSnapshot === undefined ||
    accountantRef === undefined ||
    responsibleAccountantName === undefined ||
    contractType === null ||
    vendorSequence === null ||
    cursorSequence === null ||
    documentNo === null ||
    documentKind === null ||
    documentTitleVi === null ||
    entryType === null ||
    amountMinor === null ||
    balanceBeforeMinor === null ||
    balanceDeltaMinor === null ||
    balanceAfterMinor === null ||
    effectiveDate === null ||
    reason === null ||
    openingBatchId === undefined ||
    reversesEntryId === undefined ||
    reversesDocNo === undefined ||
    reversedByEntryId === undefined ||
    reversedByDocNo === undefined ||
    (hasIsReversedAsOf && isReversedAsOf === null) ||
    canReverse === null ||
    canAttachEvidence === null ||
    (value.evidence !== null && evidence === null) ||
    createdByDisplayName === null ||
    createdAt === null ||
    disclaimer === null
  ) {
    return null;
  }

  if (
    ledgerScope === "PROJECT_ACCOUNTANT" &&
    (projectId === null ||
      projectDisplayNameSnapshot === null ||
      accountantRef === null ||
      responsibleAccountantName === null)
  ) {
    return null;
  }
  if (
    ledgerScope === "LEGACY_UNALLOCATED" &&
    (projectId !== null ||
      projectDisplayNameSnapshot !== null ||
      accountantRef !== null ||
      responsibleAccountantName !== null ||
      contractType !== "UNCLASSIFIED")
  ) {
    return null;
  }

  if (BigInt(balanceBeforeMinor) + BigInt(balanceDeltaMinor) !== BigInt(balanceAfterMinor)) {
    return null;
  }

  return {
    entry_id: entryId,
    ...(hasPartnerKind && partnerKind ? { partner_kind: partnerKind } : {}),
    ...(hasPartnerId && partnerId ? { partner_id: partnerId } : {}),
    ...(hasPartnerName && partnerName ? { partner_display_name_snapshot: partnerName } : {}),
    ...(hasPartnerActive && partnerActive !== null && partnerActive !== undefined
      ? { partner_active: partnerActive }
      : {}),
    vendor_id: vendorId,
    vendor_display_name_snapshot: vendorDisplayNameSnapshot,
    vendor_active: vendorActive,
    ...(hasTaxType && taxType !== undefined ? { tax_type: taxType } : {}),
    ...(hasTaxRateBps && taxRateBps !== null && taxRateBps !== undefined
      ? { tax_rate_bps: taxRateBps }
      : {}),
    ...(hasTaxAmountMinor && taxAmountMinor !== null && taxAmountMinor !== undefined
      ? { tax_amount_minor: taxAmountMinor }
      : {}),
    ...(hasTaxSignedDeltaMinor && taxSignedDeltaMinor !== null && taxSignedDeltaMinor !== undefined
      ? { tax_signed_delta_minor: taxSignedDeltaMinor }
      : {}),
    ...(hasTaxPayeeKind && taxPayeeKind !== undefined ? { tax_payee_kind: taxPayeeKind } : {}),
    ...(hasTaxSettlementStatus && taxSettlementStatus !== null && taxSettlementStatus !== undefined
      ? { tax_settlement_status: taxSettlementStatus }
      : {}),
    ...(hasTaxPaidDate && taxPaidDate !== undefined ? { tax_paid_date: taxPaidDate } : {}),
    ...(hasTaxSettlementId && taxSettlementId !== undefined
      ? { tax_settlement_id: taxSettlementId }
      : {}),
    ...(hasTaxSettlementDocNo && taxSettlementDocNo !== undefined
      ? { tax_settlement_document_no: taxSettlementDocNo }
      : {}),
    ...(hasCanSettleTax && canSettleTax !== null && canSettleTax !== undefined
      ? { can_settle_tax: canSettleTax }
      : {}),
    ...(hasCanReverseTaxSettlement &&
    canReverseTaxSettlement !== null &&
    canReverseTaxSettlement !== undefined
      ? { can_reverse_tax_settlement: canReverseTaxSettlement }
      : {}),
    ...(hasCanEditTax && canEditTax !== null && canEditTax !== undefined
      ? { can_edit_tax: canEditTax }
      : {}),
    ...(hasPeriodId && periodId !== undefined ? { period_id: periodId } : {}),
    ...(hasPeriodCode && periodCode !== undefined ? { period_code: periodCode } : {}),
    ...(hasPeriodLabel && periodLabel !== undefined ? { period_label: periodLabel } : {}),
    ...(hasDueDate && dueDate !== undefined ? { due_date: dueDate } : {}),
    ...(hasRefDocNo && refDocNo !== undefined ? { reference_document_no: refDocNo } : {}),
    ...(hasRemaining ? { remaining_payable_minor: remainingPayable } : {}),
    ...(hasDueStatus && dueStatus !== undefined ? { due_status: dueStatus } : {}),
    ...(hasOverdueDays ? { overdue_days: overdueDays } : {}),
    ledger_scope: ledgerScope,
    project_id: projectId,
    project_display_name_snapshot: projectDisplayNameSnapshot,
    accountant_ref: accountantRef,
    responsible_accountant_display_name: responsibleAccountantName,
    contract_type: contractType,
    vendor_sequence: vendorSequence,
    cursor_sequence: cursorSequence,
    document_no: documentNo,
    document_kind: documentKind,
    document_title_vi: documentTitleVi,
    entry_type: entryType,
    amount_minor: amountMinor,
    balance_before_minor: balanceBeforeMinor,
    balance_delta_minor: balanceDeltaMinor,
    balance_after_minor: balanceAfterMinor,
    effective_date: effectiveDate,
    reason,
    opening_batch_id: openingBatchId,
    reverses_entry_id: reversesEntryId,
    reverses_document_no: reversesDocNo,
    reversed_by_entry_id: reversedByEntryId,
    reversed_by_document_no: reversedByDocNo,
    ...(hasIsReversedAsOf && isReversedAsOf !== null && isReversedAsOf !== undefined
      ? { is_reversed_as_of: isReversedAsOf }
      : {}),
    can_reverse: canReverse,
    can_attach_evidence: canAttachEvidence,
    evidence,
    created_by_display_name: createdByDisplayName,
    created_at: createdAt,
    internal_disclaimer: disclaimer,
  };
}

export function projectSharedAdvanceMovement(
  value: unknown,
): VendorFinanceSharedAdvanceMovementProjection | null {
  if (
    !isRecord(value) ||
    !requiredAndOptionalKeysOnly(
      value,
      [
        "movement_id",
        "vendor_id",
        "vendor_display_name_snapshot",
        "vendor_active",
        "vendor_advance_sequence",
        "cursor_sequence",
        "document_no",
        "document_kind",
        "document_title_vi",
        "movement_type",
        "amount_minor",
        "balance_before_minor",
        "balance_delta_minor",
        "balance_after_minor",
        "effective_date",
        "reason",
        "project_entry_id",
        "project_id",
        "project_display_name_snapshot",
        "accountant_ref",
        "responsible_accountant_display_name",
        "contract_type",
        "reverses_movement_id",
        "reverses_document_no",
        "reversed_by_movement_id",
        "reversed_by_document_no",
        "can_reverse",
        "can_attach_evidence",
        "evidence",
        "created_by_display_name",
        "created_at",
        "internal_disclaimer",
      ],
      [
        "partner_kind",
        "partner_id",
        "partner_display_name_snapshot",
        "partner_active",
        "tax_type",
      ],
    )
  ) {
    return null;
  }

  const movementId = uuidStr(value.movement_id);
  const vendorId = isCanonicalVendorId(value.vendor_id) ? value.vendor_id : null;
  const vendorDisplayNameSnapshot = nonEmptyStr(value.vendor_display_name_snapshot);
  const vendorActive = boolVal(value.vendor_active);
  const hasPartnerKind = "partner_kind" in value;
  const partnerKind = hasPartnerKind ? partnerKindVal(value.partner_kind) : undefined;
  const hasPartnerId = "partner_id" in value;
  const partnerId = hasPartnerId
    ? isCanonicalVendorId(value.partner_id)
      ? value.partner_id
      : null
    : undefined;
  const hasPartnerName = "partner_display_name_snapshot" in value;
  const partnerName = hasPartnerName ? nonEmptyStr(value.partner_display_name_snapshot) : undefined;
  const hasPartnerActive = "partner_active" in value;
  const partnerActive = hasPartnerActive ? boolVal(value.partner_active) : undefined;
  const hasTaxType = "tax_type" in value;
  const taxType = hasTaxType ? nullableTaxTypeVal(value.tax_type) : undefined;
  const vendorAdvanceSequence = posInt(value.vendor_advance_sequence);
  const cursorSequence = posInt(value.cursor_sequence);
  const documentNo =
    typeof value.document_no === "string" && DOCUMENT_NO_REGEX.test(value.document_no)
      ? value.document_no
      : null;
  const documentKind =
    typeof value.document_kind === "string" &&
    (VENDOR_FINANCE_DOCUMENT_KINDS as readonly string[]).includes(value.document_kind)
      ? (value.document_kind as VendorFinanceDocumentKind)
      : null;
  const documentTitleVi = nonEmptyStr(value.document_title_vi);
  const movementType =
    typeof value.movement_type === "string" &&
    (VENDOR_FINANCE_SHARED_ADVANCE_MOVEMENT_TYPES as readonly string[]).includes(
      value.movement_type,
    )
      ? (value.movement_type as VendorFinanceSharedAdvanceMovementType)
      : null;
  const amountMinor = positiveMoneyStr(value.amount_minor);
  const balanceBeforeMinor = nonNegativeMoneyStr(value.balance_before_minor);
  const balanceDeltaMinor = signedMoneyStr(value.balance_delta_minor);
  const balanceAfterMinor = nonNegativeMoneyStr(value.balance_after_minor);
  const effectiveDate = dateStr(value.effective_date);
  const reason = nullableStr(value.reason);
  const projectEntryId = nullableUuidStr(value.project_entry_id);
  const projectId =
    value.project_id === null
      ? null
      : isCanonicalProjectId(value.project_id)
        ? value.project_id
        : undefined;
  const projectDisplayNameSnapshot = nullableStr(value.project_display_name_snapshot);
  const accountantRef = nullableUuidStr(value.accountant_ref);
  const responsibleAccountantName = nullableStr(value.responsible_accountant_display_name);
  const contractType =
    value.contract_type === null
      ? null
      : classifiedContractTypeVal(value.contract_type) ?? undefined;
  const reversesMovementId = nullableUuidStr(value.reverses_movement_id);
  const reversesDocNo = nullableStr(value.reverses_document_no);
  const reversedByMovementId = nullableUuidStr(value.reversed_by_movement_id);
  const reversedByDocNo = nullableStr(value.reversed_by_document_no);
  const canReverse = boolVal(value.can_reverse);
  const canAttachEvidence = value.can_attach_evidence === false ? false : null;
  const evidence = value.evidence === null ? null : undefined;
  const createdByDisplayName = nullableStr(value.created_by_display_name);
  const createdAt = nonEmptyStr(value.created_at);
  const disclaimer =
    value.internal_disclaimer === VENDOR_FINANCE_INTERNAL_DISCLAIMER_VI
      ? VENDOR_FINANCE_INTERNAL_DISCLAIMER_VI
      : null;

  if (
    movementId === null ||
    vendorId === null ||
    vendorDisplayNameSnapshot === null ||
    vendorActive === null ||
    (hasPartnerKind && partnerKind === null) ||
    (hasPartnerId && partnerId === null) ||
    (hasPartnerName && partnerName === null) ||
    (hasPartnerActive && partnerActive === null) ||
    (hasTaxType && taxType === undefined) ||
    vendorAdvanceSequence === null ||
    cursorSequence === null ||
    documentNo === null ||
    documentKind === null ||
    documentTitleVi === null ||
    movementType === null ||
    amountMinor === null ||
    balanceBeforeMinor === null ||
    balanceDeltaMinor === null ||
    balanceAfterMinor === null ||
    effectiveDate === null ||
    reason === undefined ||
    projectEntryId === undefined ||
    projectId === undefined ||
    projectDisplayNameSnapshot === undefined ||
    accountantRef === undefined ||
    responsibleAccountantName === undefined ||
    contractType === undefined ||
    reversesMovementId === undefined ||
    reversesDocNo === undefined ||
    reversedByMovementId === undefined ||
    reversedByDocNo === undefined ||
    canReverse === null ||
    canAttachEvidence !== false ||
    evidence !== null ||
    createdByDisplayName === undefined ||
    (reason === null) !== (createdByDisplayName === null) ||
    createdAt === null ||
    disclaimer === null
  ) {
    return null;
  }

  if (BigInt(balanceBeforeMinor) + BigInt(balanceDeltaMinor) !== BigInt(balanceAfterMinor)) {
    return null;
  }

  const projectFields = [
    projectEntryId,
    projectId,
    projectDisplayNameSnapshot,
    accountantRef,
    responsibleAccountantName,
    contractType,
  ];
  const allProjectFieldsNonNull = projectFields.every((f) => f !== null);
  const allProjectFieldsNull = projectFields.every((f) => f === null);

  if (allProjectFieldsNonNull && (reason === null || createdByDisplayName === null)) {
    return null;
  }

  if (movementType === "PROJECT_OFFSET_APPLIED") {
    if (!allProjectFieldsNonNull && !allProjectFieldsNull) {
      return null;
    }
  } else if (
    movementType === "ADVANCE_FUNDED" ||
    movementType === "VENDOR_REFUND_RECORDED"
  ) {
    if (!allProjectFieldsNull) {
      return null;
    }
  } else if (!allProjectFieldsNonNull && !allProjectFieldsNull) {
    return null;
  }

  return {
    movement_id: movementId,
    ...(hasPartnerKind && partnerKind ? { partner_kind: partnerKind } : {}),
    ...(hasPartnerId && partnerId ? { partner_id: partnerId } : {}),
    ...(hasPartnerName && partnerName ? { partner_display_name_snapshot: partnerName } : {}),
    ...(hasPartnerActive && partnerActive !== null && partnerActive !== undefined
      ? { partner_active: partnerActive }
      : {}),
    vendor_id: vendorId,
    vendor_display_name_snapshot: vendorDisplayNameSnapshot,
    vendor_active: vendorActive,
    ...(hasTaxType && taxType !== undefined ? { tax_type: taxType } : {}),
    vendor_advance_sequence: vendorAdvanceSequence,
    cursor_sequence: cursorSequence,
    document_no: documentNo,
    document_kind: documentKind,
    document_title_vi: documentTitleVi,
    movement_type: movementType,
    amount_minor: amountMinor,
    balance_before_minor: balanceBeforeMinor,
    balance_delta_minor: balanceDeltaMinor,
    balance_after_minor: balanceAfterMinor,
    effective_date: effectiveDate,
    reason,
    project_entry_id: projectEntryId,
    project_id: projectId,
    project_display_name_snapshot: projectDisplayNameSnapshot,
    accountant_ref: accountantRef,
    responsible_accountant_display_name: responsibleAccountantName,
    contract_type: contractType,
    reverses_movement_id: reversesMovementId,
    reverses_document_no: reversesDocNo,
    reversed_by_movement_id: reversedByMovementId,
    reversed_by_document_no: reversedByDocNo,
    can_reverse: canReverse,
    can_attach_evidence: canAttachEvidence,
    evidence,
    created_by_display_name: createdByDisplayName,
    created_at: createdAt,
    internal_disclaimer: disclaimer,
  };
}

export function projectVendorReconciliation(
  value: unknown,
): VendorFinanceReconciliationProjection | null {
  if (
    !isRecord(value) ||
    !requiredAndOptionalKeysOnly(
      value,
      [
        "reconciliation_id",
        "vendor_id",
        "ledger_scope",
        "project_id",
        "project_display_name_snapshot",
        "accountant_ref",
        "responsible_accountant_display_name",
        "contract_type",
        "as_of_date",
        "system_balance_minor",
        "confirmed_balance_minor",
        "difference_minor",
        "ledger_sequence_at_reconciliation",
        "reason",
        "can_attach_evidence",
        "evidence",
        "created_by_display_name",
        "created_at",
      ],
      ["partner_kind", "partner_id"],
    )
  ) {
    return null;
  }
  const reconciliationId = uuidStr(value.reconciliation_id);
  const hasPartnerKind = "partner_kind" in value;
  const partnerKind = hasPartnerKind ? partnerKindVal(value.partner_kind) : undefined;
  const hasPartnerId = "partner_id" in value;
  const partnerId = hasPartnerId
    ? isCanonicalVendorId(value.partner_id)
      ? value.partner_id
      : null
    : undefined;
  const vendorId = isCanonicalVendorId(value.vendor_id) ? value.vendor_id : null;
  const ledgerScope = ledgerScopeVal(value.ledger_scope);
  const projectId =
    value.project_id === null
      ? null
      : isCanonicalProjectId(value.project_id)
        ? value.project_id
        : undefined;
  const projectDisplayNameSnapshot = nullableStr(value.project_display_name_snapshot);
  const accountantRef = nullableUuidStr(value.accountant_ref);
  const responsibleAccountantName = nullableStr(value.responsible_accountant_display_name);
  const contractType = contractTypeVal(value.contract_type);
  const asOfDate = dateStr(value.as_of_date);
  const systemBalanceMinor = signedMoneyStr(value.system_balance_minor);
  const confirmedBalanceMinor = signedMoneyStr(value.confirmed_balance_minor);
  const differenceMinor = signedMoneyStr(value.difference_minor);
  const ledgerSeq = nonNegInt(value.ledger_sequence_at_reconciliation);
  const reason = nonEmptyStr(value.reason);
  const canAttachEvidence = boolVal(value.can_attach_evidence);
  const evidence = value.evidence === null ? null : projectEvidenceSummary(value.evidence);
  const createdByDisplayName = nonEmptyStr(value.created_by_display_name);
  const createdAt = nonEmptyStr(value.created_at);

  if (
    reconciliationId === null ||
    (hasPartnerKind && partnerKind === null) ||
    (hasPartnerId && partnerId === null) ||
    vendorId === null ||
    ledgerScope === null ||
    projectId === undefined ||
    projectDisplayNameSnapshot === undefined ||
    accountantRef === undefined ||
    responsibleAccountantName === undefined ||
    contractType === null ||
    asOfDate === null ||
    systemBalanceMinor === null ||
    confirmedBalanceMinor === null ||
    differenceMinor === null ||
    ledgerSeq === null ||
    reason === null ||
    canAttachEvidence === null ||
    (value.evidence !== null && evidence === null) ||
    createdByDisplayName === null ||
    createdAt === null
  ) {
    return null;
  }

  if (
    ledgerScope === "PROJECT_ACCOUNTANT" &&
    (projectId === null ||
      projectDisplayNameSnapshot === null ||
      accountantRef === null ||
      responsibleAccountantName === null)
  ) {
    return null;
  }
  if (
    ledgerScope === "LEGACY_UNALLOCATED" &&
    (projectId !== null ||
      projectDisplayNameSnapshot !== null ||
      accountantRef !== null ||
      responsibleAccountantName !== null ||
      contractType !== "UNCLASSIFIED")
  ) {
    return null;
  }

  if (BigInt(confirmedBalanceMinor) - BigInt(systemBalanceMinor) !== BigInt(differenceMinor)) {
    return null;
  }

  return {
    reconciliation_id: reconciliationId,
    ...(hasPartnerKind && partnerKind ? { partner_kind: partnerKind } : {}),
    ...(hasPartnerId && partnerId ? { partner_id: partnerId } : {}),
    vendor_id: vendorId,
    ledger_scope: ledgerScope,
    project_id: projectId,
    project_display_name_snapshot: projectDisplayNameSnapshot,
    accountant_ref: accountantRef,
    responsible_accountant_display_name: responsibleAccountantName,
    contract_type: contractType,
    as_of_date: asOfDate,
    system_balance_minor: systemBalanceMinor,
    confirmed_balance_minor: confirmedBalanceMinor,
    difference_minor: differenceMinor,
    ledger_sequence_at_reconciliation: ledgerSeq,
    reason,
    can_attach_evidence: canAttachEvidence,
    evidence,
    created_by_display_name: createdByDisplayName,
    created_at: createdAt,
  };
}

export function projectSubLedgerClassification(
  value: unknown,
): VendorFinanceSubLedgerClassificationProjection | null {
  if (
    !isRecord(value) ||
    !requiredAndOptionalKeysOnly(
      value,
      [
        "classification_id",
        "vendor_id",
        "project_id",
        "project_display_name_snapshot",
        "accountant_ref",
        "responsible_accountant_display_name",
        "source_contract_type",
        "target_contract_type",
        "classified_entry_count",
        "classified_reconciliation_count",
        "closing_balance_minor",
        "reason",
        "classified_by_display_name",
        "classified_at",
      ],
      ["partner_kind", "partner_id"],
    )
  ) {
    return null;
  }
  const classificationId = uuidStr(value.classification_id);
  const hasPartnerKind = "partner_kind" in value;
  const partnerKind = hasPartnerKind ? partnerKindVal(value.partner_kind) : undefined;
  const hasPartnerId = "partner_id" in value;
  const partnerId = hasPartnerId
    ? isCanonicalVendorId(value.partner_id)
      ? value.partner_id
      : null
    : undefined;
  const vendorId = isCanonicalVendorId(value.vendor_id) ? value.vendor_id : null;
  const projectId = isCanonicalProjectId(value.project_id) ? value.project_id : null;
  const projectDisplayNameSnapshot = nonEmptyStr(value.project_display_name_snapshot);
  const accountantRef = uuidStr(value.accountant_ref);
  const responsibleAccountantName = nonEmptyStr(value.responsible_accountant_display_name);
  const sourceContractType = value.source_contract_type === "UNCLASSIFIED" ? "UNCLASSIFIED" : null;
  const targetContractType = classifiedContractTypeVal(value.target_contract_type);
  const classifiedEntryCount = posInt(value.classified_entry_count);
  const classifiedReconciliationCount = nonNegInt(value.classified_reconciliation_count);
  const closingBalanceMinor = signedMoneyStr(value.closing_balance_minor);
  const reason = nonEmptyStr(value.reason);
  const classifiedByDisplayName = nonEmptyStr(value.classified_by_display_name);
  const classifiedAt = nonEmptyStr(value.classified_at);

  if (
    classificationId === null ||
    (hasPartnerKind && partnerKind === null) ||
    (hasPartnerId && partnerId === null) ||
    vendorId === null ||
    projectId === null ||
    projectDisplayNameSnapshot === null ||
    accountantRef === null ||
    responsibleAccountantName === null ||
    sourceContractType === null ||
    targetContractType === null ||
    classifiedEntryCount === null ||
    classifiedReconciliationCount === null ||
    closingBalanceMinor === null ||
    reason === null ||
    classifiedByDisplayName === null ||
    classifiedAt === null
  ) {
    return null;
  }

  return {
    classification_id: classificationId,
    ...(hasPartnerKind && partnerKind ? { partner_kind: partnerKind } : {}),
    ...(hasPartnerId && partnerId ? { partner_id: partnerId } : {}),
    vendor_id: vendorId,
    project_id: projectId,
    project_display_name_snapshot: projectDisplayNameSnapshot,
    accountant_ref: accountantRef,
    responsible_accountant_display_name: responsibleAccountantName,
    source_contract_type: sourceContractType,
    target_contract_type: targetContractType,
    classified_entry_count: classifiedEntryCount,
    classified_reconciliation_count: classifiedReconciliationCount,
    closing_balance_minor: closingBalanceMinor,
    reason,
    classified_by_display_name: classifiedByDisplayName,
    classified_at: classifiedAt,
  };
}

const SUBLEDGER_PERIOD_METRIC_KEYS = [
  "opening_balance_minor",
  "period_payable_minor",
  "period_tax_minor",
  "period_vat_tax_minor",
  "period_tncn_tax_minor",
  "period_tax_paid_minor",
  "unpaid_tax_minor",
  "unpaid_vat_tax_minor",
  "unpaid_tncn_tax_minor",
  "unpaid_tax_entry_count",
  "period_paid_minor",
  "period_payment_minor",
  "period_advance_offset_minor",
  "period_entry_count",
] as const;

const ROLLUP_PERIOD_METRIC_KEYS = [
  "opening_balance_total_minor",
  "period_payable_total_minor",
  "period_tax_total_minor",
  "period_vat_tax_total_minor",
  "period_tncn_tax_total_minor",
  "period_tax_paid_total_minor",
  "unpaid_tax_minor",
  "unpaid_vat_tax_minor",
  "unpaid_tncn_tax_minor",
  "unpaid_tax_entry_count",
  "period_paid_total_minor",
  "period_entry_count",
] as const;

const LIST_FILTER_PERIOD_KEYS = [
  "period_mode",
  "period_id",
  "month",
  "from_date",
  "to_date",
] as const;

function projectListPeriodWindow(value: unknown): VendorFinanceListPeriodWindow | null {
  if (
    !isRecord(value) ||
    !exactKeys(value, [
      "mode",
      "period_id",
      "period_code",
      "label",
      "start_date",
      "end_date",
      "status",
      "month",
    ])
  ) {
    return null;
  }
  const mode =
    value.mode === "all" ||
    value.mode === "period" ||
    value.mode === "month" ||
    value.mode === "custom"
      ? value.mode
      : null;
  const periodId = nullableUuidStr(value.period_id);
  const periodCode = nullableStr(value.period_code);
  const label = nullableStr(value.label);
  const startDate = mode === "all" ? nullableDateStr(value.start_date) : dateStr(value.start_date);
  const endDate = mode === "all" ? nullableDateStr(value.end_date) : dateStr(value.end_date);
  const status = value.status === null ? null : (periodStatusVal(value.status) ?? undefined);
  let month: string | null | undefined = undefined;
  if (value.month === null) {
    month = null;
  } else {
    const parsedMonth = parseCalendarMonthParam(value.month);
    if (parsedMonth.ok) month = parsedMonth.month;
  }
  if (
    mode === null ||
    periodId === undefined ||
    periodCode === undefined ||
    label === undefined ||
    startDate === undefined ||
    endDate === undefined ||
    (mode !== "all" && (startDate === null || endDate === null)) ||
    (mode === "all" && (startDate !== null || endDate !== null)) ||
    status === undefined ||
    month === undefined
  ) {
    return null;
  }
  return {
    mode,
    period_id: periodId,
    period_code: periodCode,
    label,
    start_date: startDate,
    end_date: endDate,
    status,
    month,
  };
}

function projectOptionalListFilterPeriodFields(rawFilters: Record<string, unknown>): {
  period_mode?: VendorFinanceListPeriodMode;
  period_id?: string | null;
  month?: string | null;
  from_date?: string | null;
  to_date?: string | null;
} | null {
  const out: {
    period_mode?: VendorFinanceListPeriodMode;
    period_id?: string | null;
    month?: string | null;
    from_date?: string | null;
    to_date?: string | null;
  } = {};
  if ("period_mode" in rawFilters) {
    if (
      typeof rawFilters.period_mode !== "string" ||
      !(VENDOR_FINANCE_LIST_PERIOD_MODES as readonly string[]).includes(rawFilters.period_mode)
    ) {
      return null;
    }
    out.period_mode = rawFilters.period_mode as VendorFinanceListPeriodMode;
  }
  if ("period_id" in rawFilters) {
    const pid = nullableUuidStr(rawFilters.period_id);
    if (pid === undefined) return null;
    out.period_id = pid;
  }
  if ("month" in rawFilters) {
    if (rawFilters.month === null) {
      out.month = null;
    } else {
      const m = parseCalendarMonthParam(rawFilters.month);
      if (!m.ok) return null;
      out.month = m.month;
    }
  }
  if ("from_date" in rawFilters) {
    const fd = nullableDateStr(rawFilters.from_date);
    if (fd === undefined) return null;
    out.from_date = fd;
  }
  if ("to_date" in rawFilters) {
    const td = nullableDateStr(rawFilters.to_date);
    if (td === undefined) return null;
    out.to_date = td;
  }
  return out;
}

function projectOptionalSubLedgerPeriodMetrics(raw: Record<string, unknown>): {
  opening_balance_minor?: string;
  period_payable_minor?: string;
  period_tax_minor?: string;
  period_vat_tax_minor?: string;
  period_tncn_tax_minor?: string;
  period_tax_paid_minor?: string;
  unpaid_tax_minor?: string;
  unpaid_vat_tax_minor?: string;
  unpaid_tncn_tax_minor?: string;
  unpaid_tax_entry_count?: number;
  period_paid_minor?: string;
  period_payment_minor?: string;
  period_advance_offset_minor?: string;
  period_entry_count?: number;
} | null {
  const out: {
    opening_balance_minor?: string;
    period_payable_minor?: string;
    period_tax_minor?: string;
    period_vat_tax_minor?: string;
    period_tncn_tax_minor?: string;
    period_tax_paid_minor?: string;
    unpaid_tax_minor?: string;
    unpaid_vat_tax_minor?: string;
    unpaid_tncn_tax_minor?: string;
    unpaid_tax_entry_count?: number;
    period_paid_minor?: string;
    period_payment_minor?: string;
    period_advance_offset_minor?: string;
    period_entry_count?: number;
  } = {};
  for (const key of [
    "opening_balance_minor",
    "period_payable_minor",
    "period_tax_minor",
    "period_vat_tax_minor",
    "period_tncn_tax_minor",
    "period_tax_paid_minor",
    "period_paid_minor",
    "period_payment_minor",
    "period_advance_offset_minor",
  ] as const) {
    if (key in raw) {
      const parsed = signedMoneyStr(raw[key]);
      if (parsed === null) return null;
      out[key] = parsed;
    }
  }
  for (const key of [
    "unpaid_tax_minor",
    "unpaid_vat_tax_minor",
    "unpaid_tncn_tax_minor",
  ] as const) {
    if (key in raw) {
      const parsed = nonNegativeMoneyStr(raw[key]);
      if (parsed === null) return null;
      out[key] = parsed;
    }
  }
  if ("unpaid_tax_entry_count" in raw) {
    const cnt = nonNegInt(raw.unpaid_tax_entry_count);
    if (cnt === null) return null;
    out.unpaid_tax_entry_count = cnt;
  }
  if ("period_entry_count" in raw) {
    const cnt = nonNegInt(raw.period_entry_count);
    if (cnt === null) return null;
    out.period_entry_count = cnt;
  }
  return out;
}

function projectOptionalRollupPeriodMetrics(raw: Record<string, unknown>): {
  opening_balance_total_minor?: string;
  period_payable_total_minor?: string;
  period_tax_total_minor?: string;
  period_vat_tax_total_minor?: string;
  period_tncn_tax_total_minor?: string;
  period_tax_paid_total_minor?: string;
  unpaid_tax_minor?: string;
  unpaid_vat_tax_minor?: string;
  unpaid_tncn_tax_minor?: string;
  unpaid_tax_entry_count?: number;
  period_paid_total_minor?: string;
  period_entry_count?: number;
} | null {
  const out: {
    opening_balance_total_minor?: string;
    period_payable_total_minor?: string;
    period_tax_total_minor?: string;
    period_vat_tax_total_minor?: string;
    period_tncn_tax_total_minor?: string;
    period_tax_paid_total_minor?: string;
    unpaid_tax_minor?: string;
    unpaid_vat_tax_minor?: string;
    unpaid_tncn_tax_minor?: string;
    unpaid_tax_entry_count?: number;
    period_paid_total_minor?: string;
    period_entry_count?: number;
  } = {};
  for (const key of [
    "opening_balance_total_minor",
    "period_payable_total_minor",
    "period_tax_total_minor",
    "period_vat_tax_total_minor",
    "period_tncn_tax_total_minor",
    "period_tax_paid_total_minor",
    "period_paid_total_minor",
  ] as const) {
    if (key in raw) {
      const parsed = signedMoneyStr(raw[key]);
      if (parsed === null) return null;
      out[key] = parsed;
    }
  }
  for (const key of [
    "unpaid_tax_minor",
    "unpaid_vat_tax_minor",
    "unpaid_tncn_tax_minor",
  ] as const) {
    if (key in raw) {
      const parsed = nonNegativeMoneyStr(raw[key]);
      if (parsed === null) return null;
      out[key] = parsed;
    }
  }
  if ("unpaid_tax_entry_count" in raw) {
    const cnt = nonNegInt(raw.unpaid_tax_entry_count);
    if (cnt === null) return null;
    out.unpaid_tax_entry_count = cnt;
  }
  if ("period_entry_count" in raw) {
    const cnt = nonNegInt(raw.period_entry_count);
    if (cnt === null) return null;
    out.period_entry_count = cnt;
  }
  return out;
}

function projectExportProjectSummaryFields(
  rawProj: Record<string, unknown>,
): VendorFinanceExportProjectItem | null {
  const pId = isCanonicalProjectId(rawProj.project_id) ? rawProj.project_id : null;
  const pName = nonEmptyStr(rawProj.project_display_name);
  const pActive = boolVal(rawProj.project_active);
  const pPartnerCount = nonNegInt(rawProj.partner_count);
  const pSlCount = nonNegInt(rawProj.sub_ledger_count);
  const pPayable = nonNegativeMoneyStr(rawProj.payable_total_minor);
  const pAdvance = nonNegativeMoneyStr(rawProj.advance_total_minor);
  const pOverduePay = nonNegativeMoneyStr(rawProj.overdue_payable_minor);
  const pOverdueCount = nonNegInt(rawProj.overdue_entry_count);
  const pEntries = nonNegInt(rawProj.entry_count);
  const pLastEff = nullableDateStr(rawProj.last_effective_date);
  const periodMetrics = projectOptionalRollupPeriodMetrics(rawProj);
  if (
    pId === null ||
    pName === null ||
    pActive === null ||
    pPartnerCount === null ||
    pSlCount === null ||
    pPayable === null ||
    pAdvance === null ||
    pOverduePay === null ||
    pOverdueCount === null ||
    pEntries === null ||
    pLastEff === undefined ||
    periodMetrics === null
  ) {
    return null;
  }
  return {
    project_id: pId,
    project_display_name: pName,
    project_active: pActive,
    partner_count: pPartnerCount,
    sub_ledger_count: pSlCount,
    ...periodMetrics,
    payable_total_minor: pPayable,
    advance_total_minor: pAdvance,
    overdue_payable_minor: pOverduePay,
    overdue_entry_count: pOverdueCount,
    entry_count: pEntries,
    last_effective_date: pLastEff,
  };
}

export function projectVendorFinanceVendorList(
  value: unknown,
): VendorFinanceVendorListResponse | null {
  if (
    !isRecord(value) ||
    !requiredAndOptionalKeysOnly(
      value,
      [
        "authorization_date",
        "allowed_actions",
        "summary",
        "filters",
        "page",
        "page_size",
        "total",
        "has_more",
        "vendors",
      ],
      ["non_project_summary", "projects", "period_window"],
    )
  ) {
    return null;
  }

  const authorizationDate = dateStr(value.authorization_date);
  let periodWindow: VendorFinanceListPeriodWindow | undefined;
  if ("period_window" in value && value.period_window !== undefined) {
    const parsedWindow = projectListPeriodWindow(value.period_window);
    if (!parsedWindow) return null;
    periodWindow = parsedWindow;
  }
  if (
    !isRecord(value.allowed_actions) ||
    !requiredAndOptionalKeysOnly(
      value.allowed_actions,
      [
        "visibility_scope",
        "can_view",
        "can_record",
        "can_reconcile",
        "can_manage_project_assignments",
        "active_assigned_project_count",
      ],
      [
        "can_manage_periods",
        "can_manage_partner_tax_type",
        "can_view_shared_advance",
        "can_fund_vendor_advance",
        "can_record_vendor_refund",
        "can_apply_vendor_advance",
      ],
    ) ||
    !isRecord(value.summary) ||
    !requiredAndOptionalKeysOnly(
      value.summary,
      [
        "total_payable_minor",
        "total_advance_minor",
        "net_balance_minor",
        "vendors_with_payable_count",
        "vendors_with_advance_count",
        "vendors_with_nonzero_balance_count",
        "total_vendor_count",
        "uninitialized_vendor_count",
        "sub_ledger_count",
      ],
      [
        "total_opening_balance_minor",
        "total_period_payable_minor",
        "total_period_tax_minor",
        "total_period_vat_tax_minor",
        "total_period_tncn_tax_minor",
        "total_period_tax_paid_minor",
        "total_unpaid_tax_minor",
        "total_unpaid_vat_tax_minor",
        "total_unpaid_tncn_tax_minor",
        "unpaid_tax_entry_count",
        "partners_with_unpaid_tax_count",
        "total_period_paid_minor",
        "total_shared_advance_minor",
        "total_overdue_payable_minor",
        "overdue_entry_count",
        "partners_with_overdue_count",
        "total_partner_count",
        "vendor_count",
        "collaborator_count",
      ],
    ) ||
    !isRecord(value.filters) ||
    !requiredAndOptionalKeysOnly(
      value.filters,
      [
        "search",
        "active",
        "balance_filter",
        "project_id",
        "accountant_ref",
        "ledger_scope",
        "contract_type",
      ],
      ["partner_kind", "tax_type", "group_by", "overdue_only", ...LIST_FILTER_PERIOD_KEYS],
    ) ||
    !Array.isArray(value.vendors)
  ) {
    return null;
  }

  const visScope = visibilityScopeVal(value.allowed_actions.visibility_scope);
  const canView = boolVal(value.allowed_actions.can_view);
  const canRecord = boolVal(value.allowed_actions.can_record);
  const canReconcile = boolVal(value.allowed_actions.can_reconcile);
  const canManage = boolVal(value.allowed_actions.can_manage_project_assignments);
  const hasCanManagePeriods = "can_manage_periods" in value.allowed_actions;
  const canManagePeriods = hasCanManagePeriods
    ? boolVal(value.allowed_actions.can_manage_periods)
    : undefined;
  const taxTypeManageFlag = parseOptionalBoolFlag(
    value.allowed_actions,
    "can_manage_partner_tax_type",
  );
  const canViewShared =
    "can_view_shared_advance" in value.allowed_actions
      ? boolVal(value.allowed_actions.can_view_shared_advance)
      : true;
  const canFund =
    "can_fund_vendor_advance" in value.allowed_actions
      ? boolVal(value.allowed_actions.can_fund_vendor_advance)
      : false;
  const canRefund =
    "can_record_vendor_refund" in value.allowed_actions
      ? boolVal(value.allowed_actions.can_record_vendor_refund)
      : false;
  const canApply =
    "can_apply_vendor_advance" in value.allowed_actions
      ? boolVal(value.allowed_actions.can_apply_vendor_advance)
      : canRecord;
  const assignedCount = nonNegInt(value.allowed_actions.active_assigned_project_count);

  const hasTotalOpening = "total_opening_balance_minor" in value.summary;
  const totalOpening = hasTotalOpening
    ? signedMoneyStr(value.summary.total_opening_balance_minor)
    : undefined;
  const hasTotalPeriodPayable = "total_period_payable_minor" in value.summary;
  const totalPeriodPayable = hasTotalPeriodPayable
    ? signedMoneyStr(value.summary.total_period_payable_minor)
    : undefined;
  const hasTotalPeriodTax = "total_period_tax_minor" in value.summary;
  const totalPeriodTax = hasTotalPeriodTax
    ? signedMoneyStr(value.summary.total_period_tax_minor)
    : undefined;
  const hasTotalPeriodVatTax = "total_period_vat_tax_minor" in value.summary;
  const totalPeriodVatTax = hasTotalPeriodVatTax
    ? signedMoneyStr(value.summary.total_period_vat_tax_minor)
    : undefined;
  const hasTotalPeriodTncnTax = "total_period_tncn_tax_minor" in value.summary;
  const totalPeriodTncnTax = hasTotalPeriodTncnTax
    ? signedMoneyStr(value.summary.total_period_tncn_tax_minor)
    : undefined;
  const hasTotalPeriodTaxPaid = "total_period_tax_paid_minor" in value.summary;
  const totalPeriodTaxPaid = hasTotalPeriodTaxPaid
    ? signedMoneyStr(value.summary.total_period_tax_paid_minor)
    : undefined;
  const hasTotalUnpaidTax = "total_unpaid_tax_minor" in value.summary;
  const totalUnpaidTax = hasTotalUnpaidTax
    ? nonNegativeMoneyStr(value.summary.total_unpaid_tax_minor)
    : undefined;
  const hasTotalUnpaidVatTax = "total_unpaid_vat_tax_minor" in value.summary;
  const totalUnpaidVatTax = hasTotalUnpaidVatTax
    ? nonNegativeMoneyStr(value.summary.total_unpaid_vat_tax_minor)
    : undefined;
  const hasTotalUnpaidTncnTax = "total_unpaid_tncn_tax_minor" in value.summary;
  const totalUnpaidTncnTax = hasTotalUnpaidTncnTax
    ? nonNegativeMoneyStr(value.summary.total_unpaid_tncn_tax_minor)
    : undefined;
  const hasUnpaidTaxEntryCount = "unpaid_tax_entry_count" in value.summary;
  const unpaidTaxEntryCount = hasUnpaidTaxEntryCount
    ? nonNegInt(value.summary.unpaid_tax_entry_count)
    : undefined;
  const hasPartnersUnpaidTax = "partners_with_unpaid_tax_count" in value.summary;
  const partnersUnpaidTaxCount = hasPartnersUnpaidTax
    ? nonNegInt(value.summary.partners_with_unpaid_tax_count)
    : undefined;
  const hasTotalPeriodPaid = "total_period_paid_minor" in value.summary;
  const totalPeriodPaid = hasTotalPeriodPaid
    ? signedMoneyStr(value.summary.total_period_paid_minor)
    : undefined;
  const totalPayable = nonNegativeMoneyStr(value.summary.total_payable_minor);
  const totalAdvance = nonNegativeMoneyStr(value.summary.total_advance_minor);
  const totalSharedAdvance =
    "total_shared_advance_minor" in value.summary
      ? nonNegativeMoneyStr(value.summary.total_shared_advance_minor)
      : "0";
  const netBalance = signedMoneyStr(value.summary.net_balance_minor);
  const hasSumOverduePay = "total_overdue_payable_minor" in value.summary;
  const sumOverduePay = hasSumOverduePay
    ? nonNegativeMoneyStr(value.summary.total_overdue_payable_minor)
    : undefined;
  const hasSumOverdueCount = "overdue_entry_count" in value.summary;
  const sumOverdueCount = hasSumOverdueCount
    ? nonNegInt(value.summary.overdue_entry_count)
    : undefined;
  const hasPartnersOverdue = "partners_with_overdue_count" in value.summary;
  const partnersOverdueCount = hasPartnersOverdue
    ? nonNegInt(value.summary.partners_with_overdue_count)
    : undefined;
  const payableCount = nonNegInt(value.summary.vendors_with_payable_count);
  const advanceCount = nonNegInt(value.summary.vendors_with_advance_count);
  const nonzeroCount = nonNegInt(value.summary.vendors_with_nonzero_balance_count);
  const totalVendorCount = nonNegInt(value.summary.total_vendor_count);
  const hasTotalPartnerCount = "total_partner_count" in value.summary;
  const totalPartnerCount = hasTotalPartnerCount
    ? nonNegInt(value.summary.total_partner_count)
    : undefined;
  const hasVendorCount = "vendor_count" in value.summary;
  const vendorCount = hasVendorCount ? nonNegInt(value.summary.vendor_count) : undefined;
  const hasCollaboratorCount = "collaborator_count" in value.summary;
  const collaboratorCount = hasCollaboratorCount
    ? nonNegInt(value.summary.collaborator_count)
    : undefined;
  const uninitializedCount = nonNegInt(value.summary.uninitialized_vendor_count);
  const subLedgerCount = nonNegInt(value.summary.sub_ledger_count);

  let nonProjectSummary: VendorFinanceNonProjectSummary | undefined;
  if ("non_project_summary" in value) {
    const npr = value.non_project_summary;
    if (
      !isRecord(npr) ||
      !exactKeys(npr, [
        "shared_advance_total_minor",
        "shared_advance_partner_count",
        "legacy_payable_minor",
        "legacy_advance_minor",
        "legacy_overdue_payable_minor",
        "legacy_entry_count",
      ])
    ) {
      return null;
    }
    const saTotal = nonNegativeMoneyStr(npr.shared_advance_total_minor);
    const saPartners = nonNegInt(npr.shared_advance_partner_count);
    const legPayable = nonNegativeMoneyStr(npr.legacy_payable_minor);
    const legAdvance = nonNegativeMoneyStr(npr.legacy_advance_minor);
    const legOverdue = nonNegativeMoneyStr(npr.legacy_overdue_payable_minor);
    const legEntries = nonNegInt(npr.legacy_entry_count);
    if (
      saTotal === null ||
      saPartners === null ||
      legPayable === null ||
      legAdvance === null ||
      legOverdue === null ||
      legEntries === null
    ) {
      return null;
    }
    nonProjectSummary = {
      shared_advance_total_minor: saTotal,
      shared_advance_partner_count: saPartners,
      legacy_payable_minor: legPayable,
      legacy_advance_minor: legAdvance,
      legacy_overdue_payable_minor: legOverdue,
      legacy_entry_count: legEntries,
    };
  }

  const search = nullableStr(value.filters.search);
  const active = value.filters.active;
  const balanceFilter = balanceFilterVal(value.filters.balance_filter);
  const filterProjectId =
    value.filters.project_id === null
      ? null
      : isCanonicalProjectId(value.filters.project_id)
        ? value.filters.project_id
        : undefined;
  const filterAccountantRef = nullableUuidStr(value.filters.accountant_ref);
  const filterLedgerScope = value.filters.ledger_scope;
  const filterContractType = contractTypeFilterVal(value.filters.contract_type);
  const hasFilterPartnerKind = "partner_kind" in value.filters;
  const filterPartnerKind = hasFilterPartnerKind
    ? partnerKindFilterVal(value.filters.partner_kind)
    : undefined;
  const hasFilterTaxType = "tax_type" in value.filters;
  const filterTaxType = hasFilterTaxType
    ? taxTypeFilterVal(value.filters.tax_type)
    : undefined;
  const hasFilterGroupBy = "group_by" in value.filters;
  const filterGroupBy = hasFilterGroupBy ? groupByVal(value.filters.group_by) : undefined;
  const hasFilterOverdueOnly = "overdue_only" in value.filters;
  const filterOverdueOnly = hasFilterOverdueOnly
    ? boolVal(value.filters.overdue_only)
    : undefined;
  const filterPeriodFields = projectOptionalListFilterPeriodFields(value.filters);
  const page = posInt(value.page);
  const pageSize = posInt(value.page_size);
  const total = nonNegInt(value.total);
  const hasMore = boolVal(value.has_more);

  if (
    authorizationDate === null ||
    visScope === null ||
    canView !== true ||
    canRecord === null ||
    canReconcile === null ||
    canManage === null ||
    (hasCanManagePeriods && canManagePeriods === null) ||
    !taxTypeManageFlag.ok ||
    canViewShared === null ||
    canFund === null ||
    canRefund === null ||
    canApply === null ||
    assignedCount === null ||
    (hasTotalOpening && totalOpening === null) ||
    (hasTotalPeriodPayable && totalPeriodPayable === null) ||
    (hasTotalPeriodTax && totalPeriodTax === null) ||
    (hasTotalPeriodVatTax && totalPeriodVatTax === null) ||
    (hasTotalPeriodTncnTax && totalPeriodTncnTax === null) ||
    (hasTotalPeriodTaxPaid && totalPeriodTaxPaid === null) ||
    (hasTotalUnpaidTax && totalUnpaidTax === null) ||
    (hasTotalUnpaidVatTax && totalUnpaidVatTax === null) ||
    (hasTotalUnpaidTncnTax && totalUnpaidTncnTax === null) ||
    (hasUnpaidTaxEntryCount && unpaidTaxEntryCount === null) ||
    (hasPartnersUnpaidTax && partnersUnpaidTaxCount === null) ||
    (hasTotalPeriodPaid && totalPeriodPaid === null) ||
    filterPeriodFields === null ||
    totalPayable === null ||
    totalAdvance === null ||
    totalSharedAdvance === null ||
    netBalance === null ||
    (hasSumOverduePay && sumOverduePay === null) ||
    (hasSumOverdueCount && sumOverdueCount === null) ||
    (hasPartnersOverdue && partnersOverdueCount === null) ||
    payableCount === null ||
    advanceCount === null ||
    nonzeroCount === null ||
    totalVendorCount === null ||
    (hasTotalPartnerCount && totalPartnerCount === null) ||
    (hasVendorCount && vendorCount === null) ||
    (hasCollaboratorCount && collaboratorCount === null) ||
    uninitializedCount === null ||
    subLedgerCount === null ||
    search === undefined ||
    (active !== "all" && active !== "active" && active !== "inactive") ||
    balanceFilter === null ||
    filterProjectId === undefined ||
    filterAccountantRef === undefined ||
    (filterLedgerScope !== "all" &&
      filterLedgerScope !== "PROJECT_ACCOUNTANT" &&
      filterLedgerScope !== "LEGACY_UNALLOCATED") ||
    filterContractType === null ||
    (hasFilterPartnerKind && filterPartnerKind === null) ||
    (hasFilterTaxType && filterTaxType === null) ||
    (hasFilterGroupBy && filterGroupBy === null) ||
    (hasFilterOverdueOnly && filterOverdueOnly === null) ||
    page === null ||
    pageSize === null ||
    total === null ||
    hasMore === null
  ) {
    return null;
  }

  const vendors: VendorFinanceListItem[] = [];
  for (const item of value.vendors) {
    if (
      !isRecord(item) ||
      !requiredAndOptionalKeysOnly(
        item,
        [
          "vendor_id",
          "display_name",
          "active",
          "sub_ledger_count",
          "payable_total_minor",
          "advance_total_minor",
          "current_balance_minor",
          "balance_direction",
          "entry_count",
          "has_opening_entry",
          "eligible_for_opening",
          "last_effective_date",
          "last_entry_at",
          "last_reconciled_as_of_date",
          "sub_ledgers",
        ],
        [
          "partner_kind",
          "partner_id",
          "tax_type",
          "default_tax_rate_bps",
          "shared_advance_balance_minor",
          "overdue_payable_minor",
          "overdue_entry_count",
          ...ROLLUP_PERIOD_METRIC_KEYS,
        ],
      ) ||
      !Array.isArray(item.sub_ledgers)
    ) {
      return null;
    }
    const itemPeriodMetrics = projectOptionalRollupPeriodMetrics(item);
    if (itemPeriodMetrics === null) return null;
    const hasItemPartnerKind = "partner_kind" in item;
    const itemPartnerKind = hasItemPartnerKind ? partnerKindVal(item.partner_kind) : undefined;
    const hasItemPartnerId = "partner_id" in item;
    const itemPartnerId = hasItemPartnerId
      ? isCanonicalVendorId(item.partner_id)
        ? item.partner_id
        : null
      : undefined;
    const vendorId = isCanonicalVendorId(item.vendor_id) ? item.vendor_id : null;
    const displayName = nonEmptyStr(item.display_name);
    const itemActive = boolVal(item.active);
    const hasItemTaxType = "tax_type" in item;
    const itemTaxType = hasItemTaxType ? nullableTaxTypeVal(item.tax_type) : undefined;
    const hasItemTaxRate = "default_tax_rate_bps" in item;
    const itemTaxRate = hasItemTaxRate ? taxRateBpsVal(item.default_tax_rate_bps) : undefined;
    const itemSubLedgerCount = nonNegInt(item.sub_ledger_count);
    const itemPayableTotal = nonNegativeMoneyStr(item.payable_total_minor);
    const itemAdvanceTotal = nonNegativeMoneyStr(item.advance_total_minor);
    const itemSharedAdvance =
      "shared_advance_balance_minor" in item
        ? nonNegativeMoneyStr(item.shared_advance_balance_minor)
        : "0";
    const hasItemOverduePay = "overdue_payable_minor" in item;
    const itemOverduePay = hasItemOverduePay
      ? nonNegativeMoneyStr(item.overdue_payable_minor)
      : undefined;
    const hasItemOverdueCount = "overdue_entry_count" in item;
    const itemOverdueCount = hasItemOverdueCount ? nonNegInt(item.overdue_entry_count) : undefined;
    const currentBalance = signedMoneyStr(item.current_balance_minor);
    const direction = listBalanceDirectionVal(item.balance_direction);
    const entryCount = nonNegInt(item.entry_count);
    const hasOpening = boolVal(item.has_opening_entry);
    const eligible = boolVal(item.eligible_for_opening);
    const lastEffectiveDate = nullableDateStr(item.last_effective_date);
    const lastEntryAt = nullableStr(item.last_entry_at);
    const lastReconciled = nullableDateStr(item.last_reconciled_as_of_date);

    if (
      (hasItemPartnerKind && itemPartnerKind === null) ||
      (hasItemPartnerId && itemPartnerId === null) ||
      vendorId === null ||
      displayName === null ||
      itemActive === null ||
      (hasItemTaxType && itemTaxType === undefined) ||
      (hasItemTaxRate && itemTaxRate === null) ||
      itemSubLedgerCount === null ||
      itemPayableTotal === null ||
      itemAdvanceTotal === null ||
      itemSharedAdvance === null ||
      (hasItemOverduePay && itemOverduePay === null) ||
      (hasItemOverdueCount && itemOverdueCount === null) ||
      currentBalance === null ||
      direction === null ||
      entryCount === null ||
      hasOpening === null ||
      eligible === null ||
      lastEffectiveDate === undefined ||
      lastEntryAt === undefined ||
      lastReconciled === undefined
    ) {
      return null;
    }

    const subLedgers: VendorFinanceListSubLedgerItem[] = [];
    for (const rawSl of item.sub_ledgers) {
      if (
        !isRecord(rawSl) ||
        !requiredAndOptionalKeysOnly(
          rawSl,
          [
            "ledger_scope",
            "project_id",
            "project_display_name",
            "accountant_ref",
            "responsible_accountant_display_name",
            "contract_type",
            "current_balance_minor",
            "balance_direction",
            "entry_count",
            "has_opening_entry",
            "eligible_for_opening",
            "last_reconciled_as_of_date",
          ],
          [
            "partner_kind",
            "partner_id",
            "overdue_payable_minor",
            "overdue_entry_count",
            ...SUBLEDGER_PERIOD_METRIC_KEYS,
          ],
        )
      ) {
        return null;
      }
      const slPeriodMetrics = projectOptionalSubLedgerPeriodMetrics(rawSl);
      if (slPeriodMetrics === null) return null;
      const hasSlPartnerKind = "partner_kind" in rawSl;
      const slPartnerKind = hasSlPartnerKind ? partnerKindVal(rawSl.partner_kind) : undefined;
      const hasSlPartnerId = "partner_id" in rawSl;
      const slPartnerId = hasSlPartnerId
        ? isCanonicalVendorId(rawSl.partner_id)
          ? rawSl.partner_id
          : null
        : undefined;
      const slScope = ledgerScopeVal(rawSl.ledger_scope);
      const slProjectId =
        rawSl.project_id === null
          ? null
          : isCanonicalProjectId(rawSl.project_id)
            ? rawSl.project_id
            : undefined;
      const slProjectName = nullableStr(rawSl.project_display_name);
      const slAccountantRef = nullableUuidStr(rawSl.accountant_ref);
      const slAccountantName = nullableStr(rawSl.responsible_accountant_display_name);
      const slContractType = contractTypeVal(rawSl.contract_type);
      const slBalance = signedMoneyStr(rawSl.current_balance_minor);
      const slDirection = balanceDirectionVal(rawSl.balance_direction);
      const hasSlOverduePay = "overdue_payable_minor" in rawSl;
      const slOverduePay = hasSlOverduePay
        ? nonNegativeMoneyStr(rawSl.overdue_payable_minor)
        : undefined;
      const hasSlOverdueCount = "overdue_entry_count" in rawSl;
      const slOverdueCount = hasSlOverdueCount
        ? nonNegInt(rawSl.overdue_entry_count)
        : undefined;
      const slEntries = nonNegInt(rawSl.entry_count);
      const slHasOpening = boolVal(rawSl.has_opening_entry);
      const slEligible = boolVal(rawSl.eligible_for_opening);
      const slLastRec = nullableDateStr(rawSl.last_reconciled_as_of_date);
      if (
        (hasSlPartnerKind && slPartnerKind === null) ||
        (hasSlPartnerId && slPartnerId === null) ||
        slScope === null ||
        slProjectId === undefined ||
        slProjectName === undefined ||
        slAccountantRef === undefined ||
        slAccountantName === undefined ||
        slContractType === null ||
        slBalance === null ||
        slDirection === null ||
        (hasSlOverduePay && slOverduePay === null) ||
        (hasSlOverdueCount && slOverdueCount === null) ||
        slEntries === null ||
        slHasOpening === null ||
        slEligible === null ||
        slLastRec === undefined
      ) {
        return null;
      }
      subLedgers.push({
        ...(hasSlPartnerKind && slPartnerKind ? { partner_kind: slPartnerKind } : {}),
        ...(hasSlPartnerId && slPartnerId ? { partner_id: slPartnerId } : {}),
        ledger_scope: slScope,
        project_id: slProjectId,
        project_display_name: slProjectName,
        accountant_ref: slAccountantRef,
        responsible_accountant_display_name: slAccountantName,
        contract_type: slContractType,
        ...slPeriodMetrics,
        current_balance_minor: slBalance,
        balance_direction: slDirection,
        ...(hasSlOverduePay && slOverduePay !== null && slOverduePay !== undefined
          ? { overdue_payable_minor: slOverduePay }
          : {}),
        ...(hasSlOverdueCount && slOverdueCount !== null && slOverdueCount !== undefined
          ? { overdue_entry_count: slOverdueCount }
          : {}),
        entry_count: slEntries,
        has_opening_entry: slHasOpening,
        eligible_for_opening: slEligible,
        last_reconciled_as_of_date: slLastRec,
      });
    }

    vendors.push({
      ...(hasItemPartnerKind && itemPartnerKind ? { partner_kind: itemPartnerKind } : {}),
      ...(hasItemPartnerId && itemPartnerId ? { partner_id: itemPartnerId } : {}),
      vendor_id: vendorId,
      display_name: displayName,
      active: itemActive,
      ...(hasItemTaxType && itemTaxType !== undefined ? { tax_type: itemTaxType } : {}),
      ...(hasItemTaxRate && itemTaxRate !== null && itemTaxRate !== undefined
        ? { default_tax_rate_bps: itemTaxRate }
        : {}),
      sub_ledger_count: itemSubLedgerCount,
      ...itemPeriodMetrics,
      payable_total_minor: itemPayableTotal,
      advance_total_minor: itemAdvanceTotal,
      shared_advance_balance_minor: itemSharedAdvance,
      ...(hasItemOverduePay && itemOverduePay !== null && itemOverduePay !== undefined
        ? { overdue_payable_minor: itemOverduePay }
        : {}),
      ...(hasItemOverdueCount && itemOverdueCount !== null && itemOverdueCount !== undefined
        ? { overdue_entry_count: itemOverdueCount }
        : {}),
      current_balance_minor: currentBalance,
      balance_direction: direction,
      entry_count: entryCount,
      has_opening_entry: hasOpening,
      eligible_for_opening: eligible,
      last_effective_date: lastEffectiveDate,
      last_entry_at: lastEntryAt,
      last_reconciled_as_of_date: lastReconciled,
      sub_ledgers: subLedgers,
    });
  }

  let projects: VendorFinanceProjectGroupItem[] | undefined;
  if ("projects" in value) {
    if (!Array.isArray(value.projects)) return null;
    projects = [];
    for (const rawProj of value.projects) {
      if (
        !isRecord(rawProj) ||
        !requiredAndOptionalKeysOnly(
          rawProj,
          [
            "project_id",
            "project_display_name",
            "project_active",
            "partner_count",
            "sub_ledger_count",
            "payable_total_minor",
            "advance_total_minor",
            "overdue_payable_minor",
            "overdue_entry_count",
            "entry_count",
            "last_effective_date",
            "sub_ledgers",
          ],
          ROLLUP_PERIOD_METRIC_KEYS,
        ) ||
        !Array.isArray(rawProj.sub_ledgers)
      ) {
        return null;
      }
      const scalar = projectExportProjectSummaryFields(rawProj);
      if (!scalar) {
        return null;
      }
      const projSls: VendorFinanceProjectSubLedgerItem[] = [];
      for (const rawSl of rawProj.sub_ledgers) {
        if (
          !isRecord(rawSl) ||
          !requiredAndOptionalKeysOnly(
            rawSl,
            [
              "partner_kind",
              "partner_id",
              "partner_display_name",
              "partner_active",
              "tax_type",
              "ledger_scope",
              "accountant_ref",
              "responsible_accountant_display_name",
              "contract_type",
              "current_balance_minor",
              "balance_direction",
              "overdue_payable_minor",
              "overdue_entry_count",
              "entry_count",
              "last_reconciled_as_of_date",
            ],
            ["default_tax_rate_bps", ...SUBLEDGER_PERIOD_METRIC_KEYS],
          )
        ) {
          return null;
        }
        const slPeriodMetrics = projectOptionalSubLedgerPeriodMetrics(rawSl);
        if (slPeriodMetrics === null) return null;
        const slKind = partnerKindVal(rawSl.partner_kind);
        const slPid = isCanonicalVendorId(rawSl.partner_id) ? rawSl.partner_id : null;
        const slPname = nonEmptyStr(rawSl.partner_display_name);
        const slPactive = boolVal(rawSl.partner_active);
        const slTax = nullableTaxTypeVal(rawSl.tax_type);
        const hasSlTaxRate = "default_tax_rate_bps" in rawSl;
        const slTaxRate = hasSlTaxRate ? taxRateBpsVal(rawSl.default_tax_rate_bps) : undefined;
        const slScope = ledgerScopeVal(rawSl.ledger_scope);
        const slAccRef = nullableUuidStr(rawSl.accountant_ref);
        const slAccName = nullableStr(rawSl.responsible_accountant_display_name);
        const slContract = contractTypeVal(rawSl.contract_type);
        const slBal = signedMoneyStr(rawSl.current_balance_minor);
        const slDir = balanceDirectionVal(rawSl.balance_direction);
        const slOverPay = nonNegativeMoneyStr(rawSl.overdue_payable_minor);
        const slOverCount = nonNegInt(rawSl.overdue_entry_count);
        const slEntryCount = nonNegInt(rawSl.entry_count);
        const slLastRec = nullableDateStr(rawSl.last_reconciled_as_of_date);
        if (
          slKind === null ||
          slPid === null ||
          slPname === null ||
          slPactive === null ||
          slTax === undefined ||
          (hasSlTaxRate && slTaxRate === null) ||
          slScope === null ||
          slAccRef === undefined ||
          slAccName === undefined ||
          slContract === null ||
          slBal === null ||
          slDir === null ||
          slOverPay === null ||
          slOverCount === null ||
          slEntryCount === null ||
          slLastRec === undefined
        ) {
          return null;
        }
        projSls.push({
          partner_kind: slKind,
          partner_id: slPid,
          partner_display_name: slPname,
          partner_active: slPactive,
          tax_type: slTax,
          ...(hasSlTaxRate && slTaxRate !== null && slTaxRate !== undefined
            ? { default_tax_rate_bps: slTaxRate }
            : {}),
          ledger_scope: slScope,
          accountant_ref: slAccRef,
          responsible_accountant_display_name: slAccName,
          contract_type: slContract,
          ...slPeriodMetrics,
          current_balance_minor: slBal,
          balance_direction: slDir,
          overdue_payable_minor: slOverPay,
          overdue_entry_count: slOverCount,
          entry_count: slEntryCount,
          last_reconciled_as_of_date: slLastRec,
        });
      }
      projects.push({
        ...scalar,
        sub_ledgers: projSls,
      });
    }
  }

  return {
    authorization_date: authorizationDate,
    ...(periodWindow ? { period_window: periodWindow } : {}),
    allowed_actions: {
      visibility_scope: visScope,
      can_view: true,
      can_record: canRecord,
      can_reconcile: canReconcile,
      can_manage_project_assignments: canManage,
      ...(hasCanManagePeriods && canManagePeriods !== null && canManagePeriods !== undefined
        ? { can_manage_periods: canManagePeriods }
        : {}),
      ...(taxTypeManageFlag.present && taxTypeManageFlag.value !== undefined
        ? { can_manage_partner_tax_type: taxTypeManageFlag.value }
        : {}),
      can_view_shared_advance: canViewShared,
      can_fund_vendor_advance: canFund,
      can_record_vendor_refund: canRefund,
      can_apply_vendor_advance: canApply,
      active_assigned_project_count: assignedCount,
    },
    summary: {
      ...(hasTotalOpening && totalOpening !== null && totalOpening !== undefined
        ? { total_opening_balance_minor: totalOpening }
        : {}),
      ...(hasTotalPeriodPayable && totalPeriodPayable !== null && totalPeriodPayable !== undefined
        ? { total_period_payable_minor: totalPeriodPayable }
        : {}),
      ...(hasTotalPeriodTax && totalPeriodTax !== null && totalPeriodTax !== undefined
        ? { total_period_tax_minor: totalPeriodTax }
        : {}),
      ...(hasTotalPeriodVatTax && totalPeriodVatTax !== null && totalPeriodVatTax !== undefined
        ? { total_period_vat_tax_minor: totalPeriodVatTax }
        : {}),
      ...(hasTotalPeriodTncnTax && totalPeriodTncnTax !== null && totalPeriodTncnTax !== undefined
        ? { total_period_tncn_tax_minor: totalPeriodTncnTax }
        : {}),
      ...(hasTotalPeriodTaxPaid && totalPeriodTaxPaid !== null && totalPeriodTaxPaid !== undefined
        ? { total_period_tax_paid_minor: totalPeriodTaxPaid }
        : {}),
      ...(hasTotalUnpaidTax && totalUnpaidTax !== null && totalUnpaidTax !== undefined
        ? { total_unpaid_tax_minor: totalUnpaidTax }
        : {}),
      ...(hasTotalUnpaidVatTax && totalUnpaidVatTax !== null && totalUnpaidVatTax !== undefined
        ? { total_unpaid_vat_tax_minor: totalUnpaidVatTax }
        : {}),
      ...(hasTotalUnpaidTncnTax && totalUnpaidTncnTax !== null && totalUnpaidTncnTax !== undefined
        ? { total_unpaid_tncn_tax_minor: totalUnpaidTncnTax }
        : {}),
      ...(hasUnpaidTaxEntryCount &&
      unpaidTaxEntryCount !== null &&
      unpaidTaxEntryCount !== undefined
        ? { unpaid_tax_entry_count: unpaidTaxEntryCount }
        : {}),
      ...(hasPartnersUnpaidTax &&
      partnersUnpaidTaxCount !== null &&
      partnersUnpaidTaxCount !== undefined
        ? { partners_with_unpaid_tax_count: partnersUnpaidTaxCount }
        : {}),
      ...(hasTotalPeriodPaid && totalPeriodPaid !== null && totalPeriodPaid !== undefined
        ? { total_period_paid_minor: totalPeriodPaid }
        : {}),
      total_payable_minor: totalPayable,
      total_advance_minor: totalAdvance,
      total_shared_advance_minor: totalSharedAdvance,
      net_balance_minor: netBalance,
      ...(hasSumOverduePay && sumOverduePay !== null && sumOverduePay !== undefined
        ? { total_overdue_payable_minor: sumOverduePay }
        : {}),
      ...(hasSumOverdueCount && sumOverdueCount !== null && sumOverdueCount !== undefined
        ? { overdue_entry_count: sumOverdueCount }
        : {}),
      ...(hasPartnersOverdue && partnersOverdueCount !== null && partnersOverdueCount !== undefined
        ? { partners_with_overdue_count: partnersOverdueCount }
        : {}),
      vendors_with_payable_count: payableCount,
      vendors_with_advance_count: advanceCount,
      vendors_with_nonzero_balance_count: nonzeroCount,
      total_vendor_count: totalVendorCount,
      ...(hasTotalPartnerCount && totalPartnerCount !== null && totalPartnerCount !== undefined
        ? { total_partner_count: totalPartnerCount }
        : {}),
      ...(hasVendorCount && vendorCount !== null && vendorCount !== undefined
        ? { vendor_count: vendorCount }
        : {}),
      ...(hasCollaboratorCount && collaboratorCount !== null && collaboratorCount !== undefined
        ? { collaborator_count: collaboratorCount }
        : {}),
      uninitialized_vendor_count: uninitializedCount,
      sub_ledger_count: subLedgerCount,
    },
    ...(nonProjectSummary ? { non_project_summary: nonProjectSummary } : {}),
    filters: {
      search,
      active,
      balance_filter: balanceFilter,
      project_id: filterProjectId,
      accountant_ref: filterAccountantRef,
      ledger_scope: filterLedgerScope,
      contract_type: filterContractType,
      ...(hasFilterPartnerKind && filterPartnerKind ? { partner_kind: filterPartnerKind } : {}),
      ...(hasFilterTaxType && filterTaxType ? { tax_type: filterTaxType } : {}),
      ...(hasFilterGroupBy && filterGroupBy ? { group_by: filterGroupBy } : {}),
      ...(hasFilterOverdueOnly && filterOverdueOnly !== null && filterOverdueOnly !== undefined
        ? { overdue_only: filterOverdueOnly }
        : {}),
      ...filterPeriodFields,
    },
    page,
    page_size: pageSize,
    total,
    has_more: hasMore,
    vendors,
    ...(projects !== undefined ? { projects } : {}),
  };
}

export function projectVendorFinanceVendorExport(
  value: unknown,
): VendorFinanceVendorExportResponse | null {
  if (
    !isRecord(value) ||
    !requiredAndOptionalKeysOnly(
      value,
      ["authorization_date", "filters", "row_cap", "total", "vendors"],
      ["group_by", "projects", "period_window"],
    ) ||
    !isRecord(value.filters) ||
    !requiredAndOptionalKeysOnly(
      value.filters,
      [
        "search",
        "active",
        "balance_filter",
        "project_id",
        "accountant_ref",
        "ledger_scope",
        "contract_type",
      ],
      ["partner_kind", "tax_type", "group_by", "overdue_only", ...LIST_FILTER_PERIOD_KEYS],
    ) ||
    !Array.isArray(value.vendors)
  ) {
    return null;
  }

  const authorizationDate = dateStr(value.authorization_date);
  let exportPeriodWindow: VendorFinanceListPeriodWindow | undefined;
  if ("period_window" in value && value.period_window !== undefined) {
    const parsedWindow = projectListPeriodWindow(value.period_window);
    if (!parsedWindow) return null;
    exportPeriodWindow = parsedWindow;
  }
  const exportFilterPeriodFields = projectOptionalListFilterPeriodFields(value.filters);
  if (exportFilterPeriodFields === null) return null;
  const search = nullableStr(value.filters.search);
  const active = value.filters.active;
  const balanceFilter = balanceFilterVal(value.filters.balance_filter);
  const filterProjectId =
    value.filters.project_id === null
      ? null
      : isCanonicalProjectId(value.filters.project_id)
        ? value.filters.project_id
        : undefined;
  const filterAccountantRef = nullableUuidStr(value.filters.accountant_ref);
  const filterLedgerScope = value.filters.ledger_scope;
  const filterContractType = contractTypeFilterVal(value.filters.contract_type);
  const hasFilterPartnerKind = "partner_kind" in value.filters;
  const filterPartnerKind = hasFilterPartnerKind
    ? partnerKindFilterVal(value.filters.partner_kind)
    : undefined;
  const hasFilterTaxType = "tax_type" in value.filters;
  const filterTaxType = hasFilterTaxType ? taxTypeFilterVal(value.filters.tax_type) : undefined;
  const hasFilterGroupBy = "group_by" in value.filters;
  const filterGroupBy = hasFilterGroupBy ? groupByVal(value.filters.group_by) : undefined;
  const hasFilterOverdueOnly = "overdue_only" in value.filters;
  const filterOverdueOnly = hasFilterOverdueOnly
    ? boolVal(value.filters.overdue_only)
    : undefined;
  const hasTopGroupBy = "group_by" in value;
  const topGroupBy = hasTopGroupBy ? groupByVal(value.group_by) : undefined;
  const hasProjects = "projects" in value;
  const rowCap = posInt(value.row_cap);
  const total = nonNegInt(value.total);

  if (
    authorizationDate === null ||
    search === undefined ||
    (active !== "all" && active !== "active" && active !== "inactive") ||
    balanceFilter === null ||
    filterProjectId === undefined ||
    filterAccountantRef === undefined ||
    (filterLedgerScope !== "all" &&
      filterLedgerScope !== "PROJECT_ACCOUNTANT" &&
      filterLedgerScope !== "LEGACY_UNALLOCATED") ||
    filterContractType === null ||
    (hasFilterPartnerKind && filterPartnerKind === null) ||
    (hasFilterTaxType && filterTaxType === null) ||
    (hasFilterGroupBy && filterGroupBy === null) ||
    (hasFilterOverdueOnly && filterOverdueOnly === null) ||
    (hasTopGroupBy && topGroupBy === null) ||
    (hasProjects && !Array.isArray(value.projects)) ||
    rowCap !== VENDOR_FINANCE_EXPORT_ROW_CAP ||
    total === null ||
    total > VENDOR_FINANCE_EXPORT_ROW_CAP
  ) {
    return null;
  }

  const effectiveGroupBy: VendorFinanceGroupBy = topGroupBy ?? filterGroupBy ?? "partner";
  if (effectiveGroupBy === "project") {
    if (!hasProjects || value.vendors.length !== 0 || (value.projects as unknown[]).length !== total) {
      return null;
    }
  } else if (
    value.vendors.length !== total ||
    (hasProjects && (value.projects as unknown[]).length !== 0)
  ) {
    return null;
  }

  const vendors: VendorFinanceExportVendorItem[] = [];
  for (const item of value.vendors) {
    if (
      !isRecord(item) ||
      !requiredAndOptionalKeysOnly(
        item,
        [
          "vendor_id",
          "display_name",
          "active",
          "sub_ledger_count",
          "payable_total_minor",
          "shared_advance_balance_minor",
          "last_effective_date",
        ],
        [
          "partner_kind",
          "partner_id",
          "tax_type",
          "default_tax_rate_bps",
          "advance_total_minor",
          "overdue_payable_minor",
          "overdue_entry_count",
          ...ROLLUP_PERIOD_METRIC_KEYS,
        ],
      )
    ) {
      return null;
    }
    const itemPeriodMetrics = projectOptionalRollupPeriodMetrics(item);
    if (itemPeriodMetrics === null) return null;
    const hasKind = "partner_kind" in item;
    const itemKind = hasKind ? partnerKindVal(item.partner_kind) : undefined;
    const hasPid = "partner_id" in item;
    const itemPid = hasPid
      ? isCanonicalVendorId(item.partner_id)
        ? item.partner_id
        : null
      : undefined;
    const vendorId = isCanonicalVendorId(item.vendor_id) ? item.vendor_id : null;
    const displayName = nonEmptyStr(item.display_name);
    const hasTax = "tax_type" in item;
    const itemTax = hasTax ? nullableTaxTypeVal(item.tax_type) : undefined;
    const hasTaxRate = "default_tax_rate_bps" in item;
    const itemTaxRate = hasTaxRate ? taxRateBpsVal(item.default_tax_rate_bps) : undefined;
    const itemActive = boolVal(item.active);
    const subLedgerCount = nonNegInt(item.sub_ledger_count);
    const payableTotal = nonNegativeMoneyStr(item.payable_total_minor);
    const hasAdvanceTotal = "advance_total_minor" in item;
    const advanceTotal = hasAdvanceTotal
      ? nonNegativeMoneyStr(item.advance_total_minor)
      : undefined;
    const sharedAdvance = nonNegativeMoneyStr(item.shared_advance_balance_minor);
    const hasOverduePay = "overdue_payable_minor" in item;
    const overduePay = hasOverduePay
      ? nonNegativeMoneyStr(item.overdue_payable_minor)
      : undefined;
    const hasOverdueCount = "overdue_entry_count" in item;
    const overdueCount = hasOverdueCount ? nonNegInt(item.overdue_entry_count) : undefined;
    const lastEffectiveDate = nullableDateStr(item.last_effective_date);
    if (
      (hasKind && itemKind === null) ||
      (hasPid && itemPid === null) ||
      vendorId === null ||
      displayName === null ||
      (hasTax && itemTax === undefined) ||
      (hasTaxRate && itemTaxRate === null) ||
      itemActive === null ||
      subLedgerCount === null ||
      payableTotal === null ||
      (hasAdvanceTotal && advanceTotal === null) ||
      sharedAdvance === null ||
      (hasOverduePay && overduePay === null) ||
      (hasOverdueCount && overdueCount === null) ||
      lastEffectiveDate === undefined
    ) {
      return null;
    }
    vendors.push({
      ...(hasKind && itemKind ? { partner_kind: itemKind } : {}),
      ...(hasPid && itemPid ? { partner_id: itemPid } : {}),
      vendor_id: vendorId,
      display_name: displayName,
      ...(hasTax && itemTax !== undefined ? { tax_type: itemTax } : {}),
      ...(hasTaxRate && itemTaxRate !== null && itemTaxRate !== undefined
        ? { default_tax_rate_bps: itemTaxRate }
        : {}),
      active: itemActive,
      sub_ledger_count: subLedgerCount,
      ...itemPeriodMetrics,
      payable_total_minor: payableTotal,
      ...(hasAdvanceTotal && advanceTotal !== null && advanceTotal !== undefined
        ? { advance_total_minor: advanceTotal }
        : {}),
      shared_advance_balance_minor: sharedAdvance,
      ...(hasOverduePay && overduePay !== null && overduePay !== undefined
        ? { overdue_payable_minor: overduePay }
        : {}),
      ...(hasOverdueCount && overdueCount !== null && overdueCount !== undefined
        ? { overdue_entry_count: overdueCount }
        : {}),
      last_effective_date: lastEffectiveDate,
    });
  }

  let projects: VendorFinanceExportProjectItem[] | undefined;
  if (hasProjects) {
    projects = [];
    for (const rawProj of value.projects as unknown[]) {
      if (
        !isRecord(rawProj) ||
        !requiredAndOptionalKeysOnly(
          rawProj,
          [
            "project_id",
            "project_display_name",
            "project_active",
            "partner_count",
            "sub_ledger_count",
            "payable_total_minor",
            "advance_total_minor",
            "overdue_payable_minor",
            "overdue_entry_count",
            "entry_count",
            "last_effective_date",
          ],
          ROLLUP_PERIOD_METRIC_KEYS,
        )
      ) {
        return null;
      }
      const projected = projectExportProjectSummaryFields(rawProj);
      if (!projected) return null;
      projects.push(projected);
    }
  }

  return {
    authorization_date: authorizationDate,
    ...(exportPeriodWindow ? { period_window: exportPeriodWindow } : {}),
    filters: {
      search,
      active,
      balance_filter: balanceFilter,
      project_id: filterProjectId,
      accountant_ref: filterAccountantRef,
      ledger_scope: filterLedgerScope,
      contract_type: filterContractType,
      ...(hasFilterPartnerKind && filterPartnerKind ? { partner_kind: filterPartnerKind } : {}),
      ...(hasFilterTaxType && filterTaxType ? { tax_type: filterTaxType } : {}),
      ...(hasFilterGroupBy && filterGroupBy ? { group_by: filterGroupBy } : {}),
      ...(hasFilterOverdueOnly && filterOverdueOnly !== null && filterOverdueOnly !== undefined
        ? { overdue_only: filterOverdueOnly }
        : {}),
      ...exportFilterPeriodFields,
    },
    ...(hasTopGroupBy && topGroupBy ? { group_by: topGroupBy } : {}),
    row_cap: rowCap,
    total,
    vendors,
    ...(projects !== undefined ? { projects } : {}),
  };
}

function projectDetailSubLedger(value: unknown): VendorFinanceDetailSubLedger | null {
  if (
    !isRecord(value) ||
    !requiredAndOptionalKeysOnly(
      value,
      [
        "ledger_scope",
        "project_id",
        "project_display_name",
        "project_active",
        "accountant_ref",
        "responsible_accountant_display_name",
        "contract_type",
        "is_active_assignment",
        "current_balance_minor",
        "balance_direction",
        "latest_sequence",
        "entry_count",
        "has_opening_entry",
        "eligible_for_opening",
        "can_record_entry",
        "can_reconcile",
        "can_classify_contract_type",
        "classification",
      ],
      [
        "partner_kind",
        "partner_id",
        "overdue_payable_minor",
        "overdue_entry_count",
        "unpaid_tax_minor",
        "unpaid_vat_tax_minor",
        "unpaid_tncn_tax_minor",
        "unpaid_tax_entry_count",
        "can_apply_vendor_advance",
      ],
    )
  ) {
    return null;
  }
  const hasPartnerKind = "partner_kind" in value;
  const partnerKind = hasPartnerKind ? partnerKindVal(value.partner_kind) : undefined;
  const hasPartnerId = "partner_id" in value;
  const partnerId = hasPartnerId
    ? isCanonicalVendorId(value.partner_id)
      ? value.partner_id
      : null
    : undefined;
  const ledgerScope = ledgerScopeVal(value.ledger_scope);
  const projectId =
    value.project_id === null
      ? null
      : isCanonicalProjectId(value.project_id)
        ? value.project_id
        : undefined;
  const projectName = nullableStr(value.project_display_name);
  const projectActive =
    value.project_active === null ? null : (boolVal(value.project_active) ?? undefined);
  const accountantRef = nullableUuidStr(value.accountant_ref);
  const accountantName = nullableStr(value.responsible_accountant_display_name);
  const contractType = contractTypeVal(value.contract_type);
  const isActiveAssignment = boolVal(value.is_active_assignment);
  const currentBalance = signedMoneyStr(value.current_balance_minor);
  const direction = balanceDirectionVal(value.balance_direction);
  const hasOverduePay = "overdue_payable_minor" in value;
  const overduePay = hasOverduePay
    ? nonNegativeMoneyStr(value.overdue_payable_minor)
    : undefined;
  const hasOverdueCount = "overdue_entry_count" in value;
  const overdueCount = hasOverdueCount ? nonNegInt(value.overdue_entry_count) : undefined;
  const hasUnpaidTax = "unpaid_tax_minor" in value;
  const unpaidTax = hasUnpaidTax ? nonNegativeMoneyStr(value.unpaid_tax_minor) : undefined;
  const hasUnpaidVat = "unpaid_vat_tax_minor" in value;
  const unpaidVat = hasUnpaidVat ? nonNegativeMoneyStr(value.unpaid_vat_tax_minor) : undefined;
  const hasUnpaidTncn = "unpaid_tncn_tax_minor" in value;
  const unpaidTncn = hasUnpaidTncn ? nonNegativeMoneyStr(value.unpaid_tncn_tax_minor) : undefined;
  const hasUnpaidTaxCount = "unpaid_tax_entry_count" in value;
  const unpaidTaxCount = hasUnpaidTaxCount ? nonNegInt(value.unpaid_tax_entry_count) : undefined;
  const latestSeq = nonNegInt(value.latest_sequence);
  const entryCount = nonNegInt(value.entry_count);
  const hasOpening = boolVal(value.has_opening_entry);
  const eligible = boolVal(value.eligible_for_opening);
  const canRecordEntry = boolVal(value.can_record_entry);
  const canApplyVendorAdvance =
    "can_apply_vendor_advance" in value
      ? boolVal(value.can_apply_vendor_advance)
      : Boolean(canRecordEntry && direction === "PAYABLE" && contractType !== "UNCLASSIFIED");
  const canReconcile = boolVal(value.can_reconcile);
  const canClassify = boolVal(value.can_classify_contract_type);
  const classification =
    value.classification === null
      ? null
      : projectSubLedgerClassification(value.classification);
  if (
    (hasPartnerKind && partnerKind === null) ||
    (hasPartnerId && partnerId === null) ||
    ledgerScope === null ||
    projectId === undefined ||
    projectName === undefined ||
    projectActive === undefined ||
    accountantRef === undefined ||
    accountantName === undefined ||
    contractType === null ||
    isActiveAssignment === null ||
    currentBalance === null ||
    direction === null ||
    (hasOverduePay && overduePay === null) ||
    (hasOverdueCount && overdueCount === null) ||
    (hasUnpaidTax && unpaidTax === null) ||
    (hasUnpaidVat && unpaidVat === null) ||
    (hasUnpaidTncn && unpaidTncn === null) ||
    (hasUnpaidTaxCount && unpaidTaxCount === null) ||
    latestSeq === null ||
    entryCount === null ||
    hasOpening === null ||
    eligible === null ||
    canRecordEntry === null ||
    canApplyVendorAdvance === null ||
    canReconcile === null ||
    canClassify === null ||
    (value.classification !== null && classification === null)
  ) {
    return null;
  }
  return {
    ...(hasPartnerKind && partnerKind ? { partner_kind: partnerKind } : {}),
    ...(hasPartnerId && partnerId ? { partner_id: partnerId } : {}),
    ledger_scope: ledgerScope,
    project_id: projectId,
    project_display_name: projectName,
    project_active: projectActive,
    accountant_ref: accountantRef,
    responsible_accountant_display_name: accountantName,
    contract_type: contractType,
    is_active_assignment: isActiveAssignment,
    current_balance_minor: currentBalance,
    balance_direction: direction,
    ...(hasOverduePay && overduePay !== null && overduePay !== undefined
      ? { overdue_payable_minor: overduePay }
      : {}),
    ...(hasOverdueCount && overdueCount !== null && overdueCount !== undefined
      ? { overdue_entry_count: overdueCount }
      : {}),
    ...(hasUnpaidTax && unpaidTax !== null && unpaidTax !== undefined
      ? { unpaid_tax_minor: unpaidTax }
      : {}),
    ...(hasUnpaidVat && unpaidVat !== null && unpaidVat !== undefined
      ? { unpaid_vat_tax_minor: unpaidVat }
      : {}),
    ...(hasUnpaidTncn && unpaidTncn !== null && unpaidTncn !== undefined
      ? { unpaid_tncn_tax_minor: unpaidTncn }
      : {}),
    ...(hasUnpaidTaxCount && unpaidTaxCount !== null && unpaidTaxCount !== undefined
      ? { unpaid_tax_entry_count: unpaidTaxCount }
      : {}),
    latest_sequence: latestSeq,
    entry_count: entryCount,
    has_opening_entry: hasOpening,
    eligible_for_opening: eligible,
    can_record_entry: canRecordEntry,
    can_apply_vendor_advance: canApplyVendorAdvance,
    can_reconcile: canReconcile,
    can_classify_contract_type: canClassify,
    classification,
  };
}

export function projectVendorFinanceVendorDetail(
  value: unknown,
): VendorFinanceVendorDetailResponse | null {
  if (
    !isRecord(value) ||
    !requiredAndOptionalKeysOnly(
      value,
      [
        "authorization_date",
        "allowed_actions",
        "selected_sub_ledger",
        "sub_ledgers",
        "vendor",
      ],
      ["partner"],
    ) ||
    !isRecord(value.allowed_actions) ||
    !requiredAndOptionalKeysOnly(
      value.allowed_actions,
      [
        "visibility_scope",
        "can_view",
        "can_record",
        "can_reconcile",
        "can_manage_project_assignments",
        "allowed_entry_types",
      ],
      [
        "can_manage_periods",
        "can_manage_partner_tax_type",
        "can_view_shared_advance",
        "can_fund_vendor_advance",
        "can_record_vendor_refund",
        "can_apply_vendor_advance",
      ],
    ) ||
    !Array.isArray(value.allowed_actions.allowed_entry_types) ||
    !Array.isArray(value.sub_ledgers) ||
    !isRecord(value.vendor) ||
    !requiredAndOptionalKeysOnly(
      value.vendor,
      [
        "vendor_id",
        "display_name",
        "active",
        "current_balance_minor",
        "balance_direction",
        "latest_sequence",
        "entry_count",
        "has_opening_entry",
        "eligible_for_opening",
        "totals",
        "latest_reconciliation",
        "recent_reconciliations",
      ],
      [
        "partner_kind",
        "partner_id",
        "tax_type",
        "default_tax_rate_bps",
        "shared_advance_balance_minor",
        "shared_advance_latest_sequence",
        "shared_advance_movement_count",
        "overdue_payable_minor",
        "overdue_entry_count",
        "total_overdue_payable_minor",
        "total_overdue_entry_count",
        "unpaid_tax_minor",
        "unpaid_vat_tax_minor",
        "unpaid_tncn_tax_minor",
        "unpaid_tax_entry_count",
        "total_unpaid_tax_minor",
        "total_unpaid_vat_tax_minor",
        "total_unpaid_tncn_tax_minor",
        "total_unpaid_tax_entry_count",
      ],
    ) ||
    !isRecord(value.vendor.totals) ||
    !requiredAndOptionalKeysOnly(
      value.vendor.totals,
      [
        "opening_payable_minor",
        "opening_advance_minor",
        "debt_recorded_minor",
        "payroll_recorded_minor",
        "payment_recorded_minor",
        "advance_recorded_minor",
        "adjustment_increase_minor",
        "adjustment_decrease_minor",
        "reversed_entry_count",
      ],
      ["advance_offset_recorded_minor", "tax_incurred_minor", "tax_paid_minor", "unpaid_tax_minor"],
    ) ||
    !Array.isArray(value.vendor.recent_reconciliations)
  ) {
    return null;
  }

  let partnerSummary:
    | {
        partner_kind: VendorFinancePartnerKind;
        partner_id: string;
        display_name: string;
        active: boolean;
        tax_type: VendorFinanceTaxType | null;
        default_tax_rate_bps?: number;
      }
    | undefined;
  if ("partner" in value) {
    const p = value.partner;
    if (
      !isRecord(p) ||
      !requiredAndOptionalKeysOnly(
        p,
        ["partner_kind", "partner_id", "display_name", "active", "tax_type"],
        ["default_tax_rate_bps"],
      )
    ) {
      return null;
    }
    const pk = partnerKindVal(p.partner_kind);
    const pid = isCanonicalVendorId(p.partner_id) ? p.partner_id : null;
    const pname = nonEmptyStr(p.display_name);
    const pactive = boolVal(p.active);
    const ptax = nullableTaxTypeVal(p.tax_type);
    const hasPrate = "default_tax_rate_bps" in p;
    const prate = hasPrate ? taxRateBpsVal(p.default_tax_rate_bps) : undefined;
    if (
      pk === null ||
      pid === null ||
      pname === null ||
      pactive === null ||
      ptax === undefined ||
      (hasPrate && prate === null)
    ) {
      return null;
    }
    partnerSummary = {
      partner_kind: pk,
      partner_id: pid,
      display_name: pname,
      active: pactive,
      tax_type: ptax,
      ...(hasPrate && prate !== null && prate !== undefined
        ? { default_tax_rate_bps: prate }
        : {}),
    };
  }

  const authorizationDate = dateStr(value.authorization_date);
  const visScope = visibilityScopeVal(value.allowed_actions.visibility_scope);
  const canView = boolVal(value.allowed_actions.can_view);
  const canRecord = boolVal(value.allowed_actions.can_record);
  const canReconcile = boolVal(value.allowed_actions.can_reconcile);
  const canManage = boolVal(value.allowed_actions.can_manage_project_assignments);
  const hasCanManagePeriods = "can_manage_periods" in value.allowed_actions;
  const canManagePeriods = hasCanManagePeriods
    ? boolVal(value.allowed_actions.can_manage_periods)
    : undefined;
  const taxTypeManageFlag = parseOptionalBoolFlag(
    value.allowed_actions,
    "can_manage_partner_tax_type",
  );
  const canViewShared =
    "can_view_shared_advance" in value.allowed_actions
      ? boolVal(value.allowed_actions.can_view_shared_advance)
      : true;
  const canFund =
    "can_fund_vendor_advance" in value.allowed_actions
      ? boolVal(value.allowed_actions.can_fund_vendor_advance)
      : false;
  const canRefund =
    "can_record_vendor_refund" in value.allowed_actions
      ? boolVal(value.allowed_actions.can_record_vendor_refund)
      : false;
  const canApply =
    "can_apply_vendor_advance" in value.allowed_actions
      ? boolVal(value.allowed_actions.can_apply_vendor_advance)
      : canRecord;
  const allowedEntryTypes: NormalVendorFinanceEntryType[] = [];
  for (const rawType of value.allowed_actions.allowed_entry_types) {
    if (
      typeof rawType !== "string" ||
      !(NORMAL_VENDOR_FINANCE_ENTRY_TYPES as readonly string[]).includes(rawType)
    ) {
      return null;
    }
    allowedEntryTypes.push(rawType as NormalVendorFinanceEntryType);
  }

  const selectedSubLedger =
    value.selected_sub_ledger === null
      ? null
      : projectDetailSubLedger(value.selected_sub_ledger);
  if (value.selected_sub_ledger !== null && selectedSubLedger === null) return null;

  const subLedgers: VendorFinanceDetailSubLedger[] = [];
  for (const rawSl of value.sub_ledgers) {
    const projected = projectDetailSubLedger(rawSl);
    if (!projected) return null;
    subLedgers.push(projected);
  }

  const v = value.vendor;
  if (!isRecord(v.totals) || !Array.isArray(v.recent_reconciliations)) {
    return null;
  }
  const hasVKind = "partner_kind" in v;
  const vKind = hasVKind ? partnerKindVal(v.partner_kind) : undefined;
  const hasVPid = "partner_id" in v;
  const vPid = hasVPid ? (isCanonicalVendorId(v.partner_id) ? v.partner_id : null) : undefined;
  const vendorId = isCanonicalVendorId(v.vendor_id) ? v.vendor_id : null;
  const displayName = nonEmptyStr(v.display_name);
  const active = boolVal(v.active);
  const hasVTax = "tax_type" in v;
  const vTax = hasVTax ? nullableTaxTypeVal(v.tax_type) : undefined;
  const hasVTaxRate = "default_tax_rate_bps" in v;
  const vTaxRate = hasVTaxRate ? taxRateBpsVal(v.default_tax_rate_bps) : undefined;
  const sharedAdvanceBalance =
    "shared_advance_balance_minor" in v
      ? nonNegativeMoneyStr(v.shared_advance_balance_minor)
      : "0";
  const sharedAdvanceLatestSeq =
    "shared_advance_latest_sequence" in v
      ? nonNegInt(v.shared_advance_latest_sequence)
      : 0;
  const sharedAdvanceMovCount =
    "shared_advance_movement_count" in v
      ? nonNegInt(v.shared_advance_movement_count)
      : 0;
  const currentBalance = signedMoneyStr(v.current_balance_minor);
  const direction = listBalanceDirectionVal(v.balance_direction);
  const hasVOverduePay = "overdue_payable_minor" in v;
  const vOverduePay = hasVOverduePay ? nonNegativeMoneyStr(v.overdue_payable_minor) : undefined;
  const hasVOverdueCount = "overdue_entry_count" in v;
  const vOverdueCount = hasVOverdueCount ? nonNegInt(v.overdue_entry_count) : undefined;
  const hasVTotalOverduePay = "total_overdue_payable_minor" in v;
  const vTotalOverduePay = hasVTotalOverduePay
    ? nonNegativeMoneyStr(v.total_overdue_payable_minor)
    : undefined;
  const hasVTotalOverdueCount = "total_overdue_entry_count" in v;
  const vTotalOverdueCount = hasVTotalOverdueCount
    ? nonNegInt(v.total_overdue_entry_count)
    : undefined;
  const hasVUnpaidTax = "unpaid_tax_minor" in v;
  const vUnpaidTax = hasVUnpaidTax ? nonNegativeMoneyStr(v.unpaid_tax_minor) : undefined;
  const hasVUnpaidVat = "unpaid_vat_tax_minor" in v;
  const vUnpaidVat = hasVUnpaidVat ? nonNegativeMoneyStr(v.unpaid_vat_tax_minor) : undefined;
  const hasVUnpaidTncn = "unpaid_tncn_tax_minor" in v;
  const vUnpaidTncn = hasVUnpaidTncn ? nonNegativeMoneyStr(v.unpaid_tncn_tax_minor) : undefined;
  const hasVUnpaidTaxCount = "unpaid_tax_entry_count" in v;
  const vUnpaidTaxCount = hasVUnpaidTaxCount ? nonNegInt(v.unpaid_tax_entry_count) : undefined;
  const hasVTotalUnpaidTax = "total_unpaid_tax_minor" in v;
  const vTotalUnpaidTax = hasVTotalUnpaidTax
    ? nonNegativeMoneyStr(v.total_unpaid_tax_minor)
    : undefined;
  const hasVTotalUnpaidVat = "total_unpaid_vat_tax_minor" in v;
  const vTotalUnpaidVat = hasVTotalUnpaidVat
    ? nonNegativeMoneyStr(v.total_unpaid_vat_tax_minor)
    : undefined;
  const hasVTotalUnpaidTncn = "total_unpaid_tncn_tax_minor" in v;
  const vTotalUnpaidTncn = hasVTotalUnpaidTncn
    ? nonNegativeMoneyStr(v.total_unpaid_tncn_tax_minor)
    : undefined;
  const hasVTotalUnpaidTaxCount = "total_unpaid_tax_entry_count" in v;
  const vTotalUnpaidTaxCount = hasVTotalUnpaidTaxCount
    ? nonNegInt(v.total_unpaid_tax_entry_count)
    : undefined;
  const latestSeq = nonNegInt(v.latest_sequence);
  const entryCount = nonNegInt(v.entry_count);
  const hasOpening = boolVal(v.has_opening_entry);
  const eligible = boolVal(v.eligible_for_opening);

  const t = v.totals;
  const openingPayable = nonNegativeMoneyStr(t.opening_payable_minor);
  const openingAdvance = nonNegativeMoneyStr(t.opening_advance_minor);
  const debtRecorded = nonNegativeMoneyStr(t.debt_recorded_minor);
  const payrollRecorded = nonNegativeMoneyStr(t.payroll_recorded_minor);
  const paymentRecorded = nonNegativeMoneyStr(t.payment_recorded_minor);
  const advanceRecorded = nonNegativeMoneyStr(t.advance_recorded_minor);
  const advanceOffsetRecorded =
    "advance_offset_recorded_minor" in t
      ? nonNegativeMoneyStr(t.advance_offset_recorded_minor)
      : "0";
  const adjustmentInc = nonNegativeMoneyStr(t.adjustment_increase_minor);
  const adjustmentDec = nonNegativeMoneyStr(t.adjustment_decrease_minor);
  const hasTTaxIncurred = "tax_incurred_minor" in t;
  const tTaxIncurred = hasTTaxIncurred ? nonNegativeMoneyStr(t.tax_incurred_minor) : undefined;
  const hasTTaxPaid = "tax_paid_minor" in t;
  const tTaxPaid = hasTTaxPaid ? nonNegativeMoneyStr(t.tax_paid_minor) : undefined;
  const hasTUnpaidTax = "unpaid_tax_minor" in t;
  const tUnpaidTax = hasTUnpaidTax ? nonNegativeMoneyStr(t.unpaid_tax_minor) : undefined;
  const reversedCount = nonNegInt(t.reversed_entry_count);

  const latestRec =
    v.latest_reconciliation === null
      ? null
      : projectVendorReconciliation(v.latest_reconciliation);

  const recentRecs: VendorFinanceReconciliationProjection[] = [];
  for (const item of v.recent_reconciliations) {
    const projected = projectVendorReconciliation(item);
    if (!projected) return null;
    recentRecs.push(projected);
  }

  if (
    authorizationDate === null ||
    visScope === null ||
    canView !== true ||
    canRecord === null ||
    canReconcile === null ||
    canManage === null ||
    (hasCanManagePeriods && canManagePeriods === null) ||
    !taxTypeManageFlag.ok ||
    canViewShared === null ||
    canFund === null ||
    canRefund === null ||
    canApply === null ||
    (hasVKind && vKind === null) ||
    (hasVPid && vPid === null) ||
    vendorId === null ||
    displayName === null ||
    active === null ||
    (hasVTax && vTax === undefined) ||
    (hasVTaxRate && vTaxRate === null) ||
    sharedAdvanceBalance === null ||
    sharedAdvanceLatestSeq === null ||
    sharedAdvanceMovCount === null ||
    currentBalance === null ||
    direction === null ||
    (hasVOverduePay && vOverduePay === null) ||
    (hasVOverdueCount && vOverdueCount === null) ||
    (hasVTotalOverduePay && vTotalOverduePay === null) ||
    (hasVTotalOverdueCount && vTotalOverdueCount === null) ||
    (hasVUnpaidTax && vUnpaidTax === null) ||
    (hasVUnpaidVat && vUnpaidVat === null) ||
    (hasVUnpaidTncn && vUnpaidTncn === null) ||
    (hasVUnpaidTaxCount && vUnpaidTaxCount === null) ||
    (hasVTotalUnpaidTax && vTotalUnpaidTax === null) ||
    (hasVTotalUnpaidVat && vTotalUnpaidVat === null) ||
    (hasVTotalUnpaidTncn && vTotalUnpaidTncn === null) ||
    (hasVTotalUnpaidTaxCount && vTotalUnpaidTaxCount === null) ||
    latestSeq === null ||
    entryCount === null ||
    hasOpening === null ||
    eligible === null ||
    openingPayable === null ||
    openingAdvance === null ||
    debtRecorded === null ||
    payrollRecorded === null ||
    paymentRecorded === null ||
    advanceRecorded === null ||
    advanceOffsetRecorded === null ||
    adjustmentInc === null ||
    adjustmentDec === null ||
    (hasTTaxIncurred && tTaxIncurred === null) ||
    (hasTTaxPaid && tTaxPaid === null) ||
    (hasTUnpaidTax && tUnpaidTax === null) ||
    reversedCount === null ||
    (v.latest_reconciliation !== null && latestRec === null)
  ) {
    return null;
  }

  return {
    authorization_date: authorizationDate,
    allowed_actions: {
      visibility_scope: visScope,
      can_view: true,
      can_record: canRecord,
      can_reconcile: canReconcile,
      can_manage_project_assignments: canManage,
      ...(hasCanManagePeriods && canManagePeriods !== null && canManagePeriods !== undefined
        ? { can_manage_periods: canManagePeriods }
        : {}),
      ...(taxTypeManageFlag.present && taxTypeManageFlag.value !== undefined
        ? { can_manage_partner_tax_type: taxTypeManageFlag.value }
        : {}),
      can_view_shared_advance: canViewShared,
      can_fund_vendor_advance: canFund,
      can_record_vendor_refund: canRefund,
      can_apply_vendor_advance: canApply,
      allowed_entry_types: allowedEntryTypes,
    },
    selected_sub_ledger: selectedSubLedger,
    sub_ledgers: subLedgers,
    ...(partnerSummary ? { partner: partnerSummary } : {}),
    vendor: {
      ...(hasVKind && vKind ? { partner_kind: vKind } : {}),
      ...(hasVPid && vPid ? { partner_id: vPid } : {}),
      vendor_id: vendorId,
      display_name: displayName,
      active,
      ...(hasVTax && vTax !== undefined ? { tax_type: vTax } : {}),
      ...(hasVTaxRate && vTaxRate !== null && vTaxRate !== undefined
        ? { default_tax_rate_bps: vTaxRate }
        : {}),
      shared_advance_balance_minor: sharedAdvanceBalance,
      shared_advance_latest_sequence: sharedAdvanceLatestSeq,
      shared_advance_movement_count: sharedAdvanceMovCount,
      current_balance_minor: currentBalance,
      balance_direction: direction,
      ...(hasVOverduePay && vOverduePay !== null && vOverduePay !== undefined
        ? { overdue_payable_minor: vOverduePay }
        : {}),
      ...(hasVOverdueCount && vOverdueCount !== null && vOverdueCount !== undefined
        ? { overdue_entry_count: vOverdueCount }
        : {}),
      ...(hasVTotalOverduePay && vTotalOverduePay !== null && vTotalOverduePay !== undefined
        ? { total_overdue_payable_minor: vTotalOverduePay }
        : {}),
      ...(hasVTotalOverdueCount && vTotalOverdueCount !== null && vTotalOverdueCount !== undefined
        ? { total_overdue_entry_count: vTotalOverdueCount }
        : {}),
      ...(hasVUnpaidTax && vUnpaidTax !== null && vUnpaidTax !== undefined
        ? { unpaid_tax_minor: vUnpaidTax }
        : {}),
      ...(hasVUnpaidVat && vUnpaidVat !== null && vUnpaidVat !== undefined
        ? { unpaid_vat_tax_minor: vUnpaidVat }
        : {}),
      ...(hasVUnpaidTncn && vUnpaidTncn !== null && vUnpaidTncn !== undefined
        ? { unpaid_tncn_tax_minor: vUnpaidTncn }
        : {}),
      ...(hasVUnpaidTaxCount && vUnpaidTaxCount !== null && vUnpaidTaxCount !== undefined
        ? { unpaid_tax_entry_count: vUnpaidTaxCount }
        : {}),
      ...(hasVTotalUnpaidTax && vTotalUnpaidTax !== null && vTotalUnpaidTax !== undefined
        ? { total_unpaid_tax_minor: vTotalUnpaidTax }
        : {}),
      ...(hasVTotalUnpaidVat && vTotalUnpaidVat !== null && vTotalUnpaidVat !== undefined
        ? { total_unpaid_vat_tax_minor: vTotalUnpaidVat }
        : {}),
      ...(hasVTotalUnpaidTncn && vTotalUnpaidTncn !== null && vTotalUnpaidTncn !== undefined
        ? { total_unpaid_tncn_tax_minor: vTotalUnpaidTncn }
        : {}),
      ...(hasVTotalUnpaidTaxCount &&
      vTotalUnpaidTaxCount !== null &&
      vTotalUnpaidTaxCount !== undefined
        ? { total_unpaid_tax_entry_count: vTotalUnpaidTaxCount }
        : {}),
      latest_sequence: latestSeq,
      entry_count: entryCount,
      has_opening_entry: hasOpening,
      eligible_for_opening: eligible,
      totals: {
        opening_payable_minor: openingPayable,
        opening_advance_minor: openingAdvance,
        debt_recorded_minor: debtRecorded,
        payroll_recorded_minor: payrollRecorded,
        payment_recorded_minor: paymentRecorded,
        advance_recorded_minor: advanceRecorded,
        advance_offset_recorded_minor: advanceOffsetRecorded,
        adjustment_increase_minor: adjustmentInc,
        adjustment_decrease_minor: adjustmentDec,
        ...(hasTTaxIncurred && tTaxIncurred !== null && tTaxIncurred !== undefined
          ? { tax_incurred_minor: tTaxIncurred }
          : {}),
        ...(hasTTaxPaid && tTaxPaid !== null && tTaxPaid !== undefined
          ? { tax_paid_minor: tTaxPaid }
          : {}),
        ...(hasTUnpaidTax && tUnpaidTax !== null && tUnpaidTax !== undefined
          ? { unpaid_tax_minor: tUnpaidTax }
          : {}),
        reversed_entry_count: reversedCount,
      },
      latest_reconciliation: latestRec,
      recent_reconciliations: recentRecs,
    },
  };
}

export function projectVendorFinanceEntriesPage(
  value: unknown,
  cursorScope?: VendorEntriesCursorScope,
): VendorFinanceEntriesPageResponse | null {
  if (
    !isRecord(value) ||
    !requiredAndOptionalKeysOnly(
      value,
      [
        "authorization_date",
        "vendor_id",
        "page_size",
        "has_more",
        "next_before_sequence",
        "entries",
      ],
      ["partner_kind", "partner_id", "as_of_date"],
    ) ||
    !Array.isArray(value.entries)
  ) {
    return null;
  }

  const authorizationDate = dateStr(value.authorization_date);
  const hasPartnerKind = "partner_kind" in value;
  const partnerKind = hasPartnerKind ? partnerKindVal(value.partner_kind) : undefined;
  const hasPartnerId = "partner_id" in value;
  const partnerId = hasPartnerId
    ? isCanonicalVendorId(value.partner_id)
      ? value.partner_id
      : null
    : undefined;
  const hasAsOfDate = "as_of_date" in value;
  const asOfDate = hasAsOfDate ? dateStr(value.as_of_date) : undefined;
  const vendorId = isCanonicalVendorId(value.vendor_id) ? value.vendor_id : null;
  const pageSize = posInt(value.page_size);
  const hasMore = boolVal(value.has_more);
  const nextBeforeSeq =
    value.next_before_sequence === null ? null : posInt(value.next_before_sequence);

  if (
    authorizationDate === null ||
    (hasPartnerKind && partnerKind === null) ||
    (hasPartnerId && partnerId === null) ||
    (hasAsOfDate && asOfDate === null) ||
    vendorId === null ||
    pageSize === null ||
    hasMore === null ||
    (value.next_before_sequence !== null && nextBeforeSeq === null) ||
    (hasMore && nextBeforeSeq === null) ||
    (!hasMore && nextBeforeSeq !== null)
  ) {
    return null;
  }

  const entries: VendorFinanceEntryProjection[] = [];
  for (const item of value.entries) {
    const projected = projectVendorFinanceEntry(item);
    if (!projected || projected.vendor_id !== vendorId) return null;
    entries.push(projected);
  }

  return {
    authorization_date: authorizationDate,
    ...(hasPartnerKind && partnerKind ? { partner_kind: partnerKind } : {}),
    ...(hasPartnerId && partnerId ? { partner_id: partnerId } : {}),
    vendor_id: vendorId,
    ...(hasAsOfDate && asOfDate ? { as_of_date: asOfDate } : {}),
    page_size: pageSize,
    has_more: hasMore,
    next_cursor:
      hasMore && nextBeforeSeq !== null
        ? encodeVendorEntriesCursor({
            vendor_id: vendorId,
            before_sequence: nextBeforeSeq,
            partner_kind: cursorScope?.partner_kind ?? partnerKind ?? "VENDOR",
            project_id: cursorScope?.project_id ?? null,
            accountant_ref: cursorScope?.accountant_ref ?? null,
            ledger_scope: cursorScope?.ledger_scope ?? null,
            contract_type: cursorScope?.contract_type ?? null,
            month: cursorScope?.month ?? null,
            period_id: cursorScope?.period_id ?? null,
            from_date: cursorScope?.from_date ?? null,
            to_date: cursorScope?.to_date ?? null,
            due_status: cursorScope?.due_status ?? null,
          })
        : null,
    entries,
  };
}

export function projectVendorFinanceSingleEntry(
  value: unknown,
): VendorFinanceSingleEntryResponse | null {
  if (
    !isRecord(value) ||
    !exactKeys(value, ["authorization_date", "allowed_actions", "entry"]) ||
    !isRecord(value.allowed_actions) ||
    !exactKeys(value.allowed_actions, ["visibility_scope", "can_view", "can_record"])
  ) {
    return null;
  }
  const authorizationDate = dateStr(value.authorization_date);
  const visScope = visibilityScopeVal(value.allowed_actions.visibility_scope);
  const canView = boolVal(value.allowed_actions.can_view);
  const canRecord = boolVal(value.allowed_actions.can_record);
  const entry = projectVendorFinanceEntry(value.entry);
  if (
    authorizationDate === null ||
    visScope === null ||
    canView !== true ||
    canRecord === null ||
    entry === null
  ) {
    return null;
  }
  return {
    authorization_date: authorizationDate,
    allowed_actions: { visibility_scope: visScope, can_view: true, can_record: canRecord },
    entry,
  };
}

export function projectVendorReconciliationsPage(
  value: unknown,
): VendorFinanceReconciliationsPageResponse | null {
  if (
    !isRecord(value) ||
    !requiredAndOptionalKeysOnly(
      value,
      [
        "authorization_date",
        "vendor_id",
        "page",
        "page_size",
        "total",
        "has_more",
        "reconciliations",
      ],
      ["partner_kind", "partner_id"],
    ) ||
    !Array.isArray(value.reconciliations)
  ) {
    return null;
  }
  const authorizationDate = dateStr(value.authorization_date);
  const hasPartnerKind = "partner_kind" in value;
  const partnerKind = hasPartnerKind ? partnerKindVal(value.partner_kind) : undefined;
  const hasPartnerId = "partner_id" in value;
  const partnerId = hasPartnerId
    ? isCanonicalVendorId(value.partner_id)
      ? value.partner_id
      : null
    : undefined;
  const vendorId = isCanonicalVendorId(value.vendor_id) ? value.vendor_id : null;
  const page = posInt(value.page);
  const pageSize = posInt(value.page_size);
  const total = nonNegInt(value.total);
  const hasMore = boolVal(value.has_more);
  if (
    authorizationDate === null ||
    (hasPartnerKind && partnerKind === null) ||
    (hasPartnerId && partnerId === null) ||
    vendorId === null ||
    page === null ||
    pageSize === null ||
    total === null ||
    hasMore === null
  ) {
    return null;
  }
  const reconciliations: VendorFinanceReconciliationProjection[] = [];
  for (const item of value.reconciliations) {
    const projected = projectVendorReconciliation(item);
    if (!projected || projected.vendor_id !== vendorId) return null;
    reconciliations.push(projected);
  }
  return {
    authorization_date: authorizationDate,
    ...(hasPartnerKind && partnerKind ? { partner_kind: partnerKind } : {}),
    ...(hasPartnerId && partnerId ? { partner_id: partnerId } : {}),
    vendor_id: vendorId,
    page,
    page_size: pageSize,
    total,
    has_more: hasMore,
    reconciliations,
  };
}

export function projectRecordEntryMutation(
  value: unknown,
): { entry: VendorFinanceEntryProjection; replayed: boolean } | null {
  if (!isRecord(value) || !exactKeys(value, ["entry", "replayed"])) return null;
  const entry = projectVendorFinanceEntry(value.entry);
  const replayed = boolVal(value.replayed);
  if (!entry || replayed === null) return null;
  return { entry, replayed };
}

export function projectUpdateEntryTaxMutation(
  value: unknown,
): { entry: VendorFinanceEntryProjection; replayed: boolean } | null {
  return projectRecordEntryMutation(value);
}

export function projectSharedAdvanceMovementsPage(
  value: unknown,
  movementType?: VendorFinanceSharedAdvanceMovementType | null,
  partnerKindScope?: VendorFinancePartnerKind,
): VendorFinanceSharedAdvanceMovementsPageResponse | null {
  if (
    !isRecord(value) ||
    !requiredAndOptionalKeysOnly(
      value,
      [
        "authorization_date",
        "vendor_id",
        "shared_advance_balance_minor",
        "page_size",
        "has_more",
        "next_before_sequence",
        "movements",
      ],
      ["partner_kind", "partner_id", "tax_type", "shared_advance_latest_sequence"],
    ) ||
    !Array.isArray(value.movements)
  ) {
    return null;
  }

  const authorizationDate = dateStr(value.authorization_date);
  const hasPartnerKind = "partner_kind" in value;
  const partnerKind = hasPartnerKind ? partnerKindVal(value.partner_kind) : undefined;
  const hasPartnerId = "partner_id" in value;
  const partnerId = hasPartnerId
    ? isCanonicalVendorId(value.partner_id)
      ? value.partner_id
      : null
    : undefined;
  const hasTaxType = "tax_type" in value;
  const taxType = hasTaxType ? nullableTaxTypeVal(value.tax_type) : undefined;
  const vendorId = isCanonicalVendorId(value.vendor_id) ? value.vendor_id : null;
  const sharedAdvanceBalance = nonNegativeMoneyStr(value.shared_advance_balance_minor);
  const pageSize = posInt(value.page_size);
  const hasMore = boolVal(value.has_more);
  const nextBeforeSeq =
    value.next_before_sequence === null ? null : posInt(value.next_before_sequence);

  if (
    authorizationDate === null ||
    (hasPartnerKind && partnerKind === null) ||
    (hasPartnerId && partnerId === null) ||
    (hasTaxType && taxType === undefined) ||
    vendorId === null ||
    sharedAdvanceBalance === null ||
    pageSize === null ||
    hasMore === null ||
    (value.next_before_sequence !== null && nextBeforeSeq === null) ||
    (hasMore && nextBeforeSeq === null) ||
    (!hasMore && nextBeforeSeq !== null)
  ) {
    return null;
  }

  const movements: VendorFinanceSharedAdvanceMovementProjection[] = [];
  for (const item of value.movements) {
    const projected = projectSharedAdvanceMovement(item);
    if (!projected || projected.vendor_id !== vendorId) return null;
    movements.push(projected);
  }

  return {
    authorization_date: authorizationDate,
    ...(hasPartnerKind && partnerKind ? { partner_kind: partnerKind } : {}),
    ...(hasPartnerId && partnerId ? { partner_id: partnerId } : {}),
    vendor_id: vendorId,
    ...(hasTaxType && taxType !== undefined ? { tax_type: taxType } : {}),
    shared_advance_balance_minor: sharedAdvanceBalance,
    page_size: pageSize,
    has_more: hasMore,
    next_cursor:
      hasMore && nextBeforeSeq !== null
        ? encodeSharedAdvanceMovementsCursor({
            vendor_id: vendorId,
            before_sequence: nextBeforeSeq,
            partner_kind: partnerKindScope ?? partnerKind ?? "VENDOR",
            movement_type: movementType ?? null,
          })
        : null,
    movements,
  };
}

export function projectFundSharedAdvanceMutation(
  value: unknown,
): VendorFinanceFundSharedAdvanceResponse | null {
  if (
    !isRecord(value) ||
    !exactKeys(value, ["movement", "shared_advance_balance_minor", "replayed"])
  ) {
    return null;
  }
  const movement = projectSharedAdvanceMovement(value.movement);
  const balance = nonNegativeMoneyStr(value.shared_advance_balance_minor);
  const replayed = boolVal(value.replayed);
  if (!movement || balance === null || replayed === null) return null;
  return { movement, shared_advance_balance_minor: balance, replayed };
}

export function projectRecordVendorRefundMutation(
  value: unknown,
): VendorFinanceRecordVendorRefundResponse | null {
  return projectFundSharedAdvanceMutation(value);
}

export function projectApplySharedAdvanceOffsetMutation(
  value: unknown,
): VendorFinanceApplySharedAdvanceOffsetResponse | null {
  if (
    !isRecord(value) ||
    !exactKeys(value, [
      "movement",
      "entry",
      "shared_advance_balance_minor",
      "replayed",
    ])
  ) {
    return null;
  }
  const movement = projectSharedAdvanceMovement(value.movement);
  const entry = projectVendorFinanceEntry(value.entry);
  const balance = nonNegativeMoneyStr(value.shared_advance_balance_minor);
  const replayed = boolVal(value.replayed);
  if (!movement || !entry || balance === null || replayed === null) return null;
  return { movement, entry, shared_advance_balance_minor: balance, replayed };
}

export function projectRecordPaymentWithOffsetMutation(
  value: unknown,
): VendorFinanceRecordPaymentWithOffsetResponse | null {
  if (
    !isRecord(value) ||
    !exactKeys(value, [
      "payment_entry",
      "offset_entry",
      "movement",
      "shared_advance_balance_minor",
      "replayed",
    ])
  ) {
    return null;
  }
  const paymentEntry = projectVendorFinanceEntry(value.payment_entry);
  const offsetEntry = projectVendorFinanceEntry(value.offset_entry);
  const movement = projectSharedAdvanceMovement(value.movement);
  const balance = nonNegativeMoneyStr(value.shared_advance_balance_minor);
  const replayed = boolVal(value.replayed);
  if (
    !paymentEntry ||
    !offsetEntry ||
    !movement ||
    balance === null ||
    replayed === null ||
    paymentEntry.entry_type !== "PAYMENT_RECORDED" ||
    offsetEntry.entry_type !== "ADVANCE_OFFSET_RECORDED" ||
    movement.movement_type !== "PROJECT_OFFSET_APPLIED" ||
    movement.project_entry_id !== offsetEntry.entry_id ||
    paymentEntry.entry_id === offsetEntry.entry_id
  ) {
    return null;
  }
  return {
    payment_entry: paymentEntry,
    offset_entry: offsetEntry,
    movement,
    shared_advance_balance_minor: balance,
    replayed,
  };
}

export function projectReverseEntryMutation(
  value: unknown,
): {
  reversal_entry: VendorFinanceEntryProjection;
  reversed_entry: VendorFinanceEntryProjection;
  reversal_movement?: VendorFinanceSharedAdvanceMovementProjection;
  reversed_movement?: VendorFinanceSharedAdvanceMovementProjection;
  shared_advance_balance_minor?: string;
  replayed: boolean;
} | null {
  if (
    !isRecord(value) ||
    !requiredAndOptionalKeysOnly(
      value,
      ["reversal_entry", "reversed_entry", "replayed"],
      ["reversal_movement", "reversed_movement", "shared_advance_balance_minor"],
    )
  ) {
    return null;
  }
  const reversal = projectVendorFinanceEntry(value.reversal_entry);
  const reversed = projectVendorFinanceEntry(value.reversed_entry);
  const replayed = boolVal(value.replayed);
  if (!reversal || !reversed || replayed === null) return null;

  const hasMovFields =
    "reversal_movement" in value ||
    "reversed_movement" in value ||
    "shared_advance_balance_minor" in value;
  if (hasMovFields) {
    const revMov = projectSharedAdvanceMovement(value.reversal_movement);
    const origMov = projectSharedAdvanceMovement(value.reversed_movement);
    const sharedBalance = nonNegativeMoneyStr(value.shared_advance_balance_minor);
    if (!revMov || !origMov || sharedBalance === null) return null;
    return {
      reversal_entry: reversal,
      reversed_entry: reversed,
      reversal_movement: revMov,
      reversed_movement: origMov,
      shared_advance_balance_minor: sharedBalance,
      replayed,
    };
  }

  return { reversal_entry: reversal, reversed_entry: reversed, replayed };
}

export function projectReverseSharedAdvanceMovementMutation(
  value: unknown,
): VendorFinanceReverseSharedAdvanceMovementResponse | null {
  if (
    !isRecord(value) ||
    !requiredAndOptionalKeysOnly(
      value,
      [
        "reversal_movement",
        "reversed_movement",
        "shared_advance_balance_minor",
        "replayed",
      ],
      ["reversal_entry", "reversed_entry"],
    )
  ) {
    return null;
  }
  const revMov = projectSharedAdvanceMovement(value.reversal_movement);
  const origMov = projectSharedAdvanceMovement(value.reversed_movement);
  const sharedBalance = nonNegativeMoneyStr(value.shared_advance_balance_minor);
  const replayed = boolVal(value.replayed);
  if (!revMov || !origMov || sharedBalance === null || replayed === null) return null;

  const hasEntryFields = "reversal_entry" in value || "reversed_entry" in value;
  if (hasEntryFields) {
    const revEntry = projectVendorFinanceEntry(value.reversal_entry);
    const origEntry = projectVendorFinanceEntry(value.reversed_entry);
    if (!revEntry || !origEntry) return null;
    return {
      reversal_movement: revMov,
      reversed_movement: origMov,
      shared_advance_balance_minor: sharedBalance,
      reversal_entry: revEntry,
      reversed_entry: origEntry,
      replayed,
    };
  }

  return {
    reversal_movement: revMov,
    reversed_movement: origMov,
    shared_advance_balance_minor: sharedBalance,
    replayed,
  };
}

export function projectOpeningPreview(
  value: unknown,
): VendorFinanceOpeningPreviewResponse | null {
  if (
    !isRecord(value) ||
    !exactKeys(value, [
      "authorization_date",
      "project_id",
      "project_display_name",
      "accountant_ref",
      "responsible_accountant_display_name",
      "contract_type",
      "cutoff_date",
      "vendor_count",
      "skipped_zero_count",
      "total_payable_minor",
      "total_advance_minor",
      "net_balance_minor",
      "items",
    ]) ||
    !Array.isArray(value.items)
  ) {
    return null;
  }
  const authorizationDate = dateStr(value.authorization_date);
  const projectId = isCanonicalProjectId(value.project_id) ? value.project_id : null;
  const projectDisplayName = nonEmptyStr(value.project_display_name);
  const accountantRef = uuidStr(value.accountant_ref);
  const accountantName = nonEmptyStr(value.responsible_accountant_display_name);
  const contractType = classifiedContractTypeVal(value.contract_type);
  const cutoffDate = dateStr(value.cutoff_date);
  const vendorCount = posInt(value.vendor_count);
  const skippedZero = nonNegInt(value.skipped_zero_count);
  const totalPayable = nonNegativeMoneyStr(value.total_payable_minor);
  const totalAdvance = nonNegativeMoneyStr(value.total_advance_minor);
  const netBalance = signedMoneyStr(value.net_balance_minor);
  if (
    authorizationDate === null ||
    projectId === null ||
    projectDisplayName === null ||
    accountantRef === null ||
    accountantName === null ||
    contractType === null ||
    cutoffDate === null ||
    vendorCount === null ||
    skippedZero === null ||
    totalPayable === null ||
    totalAdvance === null ||
    netBalance === null
  ) {
    return null;
  }
  const items: VendorFinanceOpeningPreviewItem[] = [];
  for (const rawItem of value.items) {
    if (
      !isRecord(rawItem) ||
      !exactKeys(rawItem, [
        "vendor_id",
        "display_name",
        "active",
        "entry_type",
        "amount_minor",
        "balance_delta_minor",
      ])
    ) {
      return null;
    }
    const vendorId = isCanonicalVendorId(rawItem.vendor_id) ? rawItem.vendor_id : null;
    const displayName = nonEmptyStr(rawItem.display_name);
    const active = boolVal(rawItem.active);
    const entryType =
      rawItem.entry_type === "OPENING_PAYABLE" || rawItem.entry_type === "OPENING_ADVANCE"
        ? rawItem.entry_type
        : null;
    const amountMinor = positiveMoneyStr(rawItem.amount_minor);
    const deltaMinor = signedMoneyStr(rawItem.balance_delta_minor);
    if (
      vendorId === null ||
      displayName === null ||
      active === null ||
      entryType === null ||
      amountMinor === null ||
      deltaMinor === null
    ) {
      return null;
    }
    items.push({
      vendor_id: vendorId,
      display_name: displayName,
      active,
      entry_type: entryType,
      amount_minor: amountMinor,
      balance_delta_minor: deltaMinor,
    });
  }
  if (items.length !== vendorCount) return null;
  return {
    authorization_date: authorizationDate,
    project_id: projectId,
    project_display_name: projectDisplayName,
    accountant_ref: accountantRef,
    responsible_accountant_display_name: accountantName,
    contract_type: contractType,
    cutoff_date: cutoffDate,
    vendor_count: vendorCount,
    skipped_zero_count: skippedZero,
    total_payable_minor: totalPayable,
    total_advance_minor: totalAdvance,
    net_balance_minor: netBalance,
    items,
  };
}

export function projectOpeningApplyMutation(
  value: unknown,
): VendorFinanceOpeningApplyResponse | null {
  if (
    !isRecord(value) ||
    !exactKeys(value, ["batch", "entries", "replayed"]) ||
    !isRecord(value.batch) ||
    !exactKeys(value.batch, [
      "batch_id",
      "ledger_scope",
      "project_id",
      "project_display_name_snapshot",
      "accountant_ref",
      "responsible_accountant_display_name",
      "contract_type",
      "cutoff_date",
      "vendor_count",
      "skipped_zero_count",
      "total_payable_minor",
      "total_advance_minor",
      "net_balance_minor",
      "reason",
      "created_by_display_name",
      "created_at",
    ]) ||
    !Array.isArray(value.entries)
  ) {
    return null;
  }

  const b = value.batch;
  const batchId = uuidStr(b.batch_id);
  const ledgerScope = ledgerScopeVal(b.ledger_scope);
  const projectId =
    b.project_id === null
      ? null
      : isCanonicalProjectId(b.project_id)
        ? b.project_id
        : undefined;
  const projectDisplayName = nullableStr(b.project_display_name_snapshot);
  const accountantRef = nullableUuidStr(b.accountant_ref);
  const accountantName = nullableStr(b.responsible_accountant_display_name);
  const contractType = contractTypeVal(b.contract_type);
  const cutoffDate = dateStr(b.cutoff_date);
  const vendorCount = posInt(b.vendor_count);
  const skippedZero = nonNegInt(b.skipped_zero_count);
  const totalPayable = nonNegativeMoneyStr(b.total_payable_minor);
  const totalAdvance = nonNegativeMoneyStr(b.total_advance_minor);
  const netBalance = signedMoneyStr(b.net_balance_minor);
  const reason = nonEmptyStr(b.reason);
  const createdBy = nonEmptyStr(b.created_by_display_name);
  const createdAt = nonEmptyStr(b.created_at);
  const replayed = boolVal(value.replayed);

  if (
    batchId === null ||
    ledgerScope === null ||
    projectId === undefined ||
    projectDisplayName === undefined ||
    accountantRef === undefined ||
    accountantName === undefined ||
    contractType === null ||
    cutoffDate === null ||
    vendorCount === null ||
    skippedZero === null ||
    totalPayable === null ||
    totalAdvance === null ||
    netBalance === null ||
    reason === null ||
    createdBy === null ||
    createdAt === null ||
    replayed === null
  ) {
    return null;
  }

  const entries: VendorFinanceEntryProjection[] = [];
  for (const item of value.entries) {
    const projected = projectVendorFinanceEntry(item);
    if (!projected) return null;
    entries.push(projected);
  }
  if (entries.length !== vendorCount) return null;

  return {
    batch: {
      batch_id: batchId,
      ledger_scope: ledgerScope,
      project_id: projectId,
      project_display_name_snapshot: projectDisplayName,
      accountant_ref: accountantRef,
      responsible_accountant_display_name: accountantName,
      contract_type: contractType,
      cutoff_date: cutoffDate,
      vendor_count: vendorCount,
      skipped_zero_count: skippedZero,
      total_payable_minor: totalPayable,
      total_advance_minor: totalAdvance,
      net_balance_minor: netBalance,
      reason,
      created_by_display_name: createdBy,
      created_at: createdAt,
    },
    entries,
    replayed,
  };
}

export function projectCreateReconciliationMutation(
  value: unknown,
): { reconciliation: VendorFinanceReconciliationProjection; replayed: boolean } | null {
  if (!isRecord(value) || !exactKeys(value, ["reconciliation", "replayed"])) return null;
  const reconciliation = projectVendorReconciliation(value.reconciliation);
  const replayed = boolVal(value.replayed);
  if (!reconciliation || replayed === null) return null;
  return { reconciliation, replayed };
}

export function projectClassifySubLedgerMutation(
  value: unknown,
): VendorFinanceClassifySubLedgerResponse | null {
  if (!isRecord(value) || !exactKeys(value, ["classification", "replayed"])) return null;
  const classification = projectSubLedgerClassification(value.classification);
  const replayed = boolVal(value.replayed);
  if (!classification || replayed === null) return null;
  return { classification, replayed };
}

export function projectUpdatePartnerTaxTypeResponse(
  value: unknown,
): VendorFinanceUpdatePartnerTaxTypeResponse | null {
  if (
    !isRecord(value) ||
    !requiredAndOptionalKeysOnly(
      value,
      [
        "authorization_date",
        "partner_kind",
        "partner_id",
        "vendor_id",
        "display_name",
        "active",
        "previous_tax_type",
        "tax_type",
        "changed",
        "replayed",
      ],
      ["previous_default_tax_rate_bps", "default_tax_rate_bps"],
    )
  ) {
    return null;
  }
  const authorizationDate = dateStr(value.authorization_date);
  const partnerKind = partnerKindVal(value.partner_kind);
  const partnerId = isCanonicalVendorId(value.partner_id) ? value.partner_id : null;
  const vendorId = isCanonicalVendorId(value.vendor_id) ? value.vendor_id : null;
  const displayName = nonEmptyStr(value.display_name);
  const active = boolVal(value.active);
  const previousTaxType = nullableTaxTypeVal(value.previous_tax_type);
  const taxType = nullableTaxTypeVal(value.tax_type);
  const hasPrevRate = "previous_default_tax_rate_bps" in value;
  const prevRate = hasPrevRate ? taxRateBpsVal(value.previous_default_tax_rate_bps) : undefined;
  const hasRate = "default_tax_rate_bps" in value;
  const rate = hasRate ? taxRateBpsVal(value.default_tax_rate_bps) : undefined;
  const changed = boolVal(value.changed);
  const replayed = boolVal(value.replayed);
  if (
    authorizationDate === null ||
    partnerKind === null ||
    partnerId === null ||
    vendorId === null ||
    displayName === null ||
    active === null ||
    previousTaxType === undefined ||
    taxType === undefined ||
    (hasPrevRate && prevRate === null) ||
    (hasRate && rate === null) ||
    changed === null ||
    replayed === null
  ) {
    return null;
  }
  return {
    authorization_date: authorizationDate,
    partner_kind: partnerKind,
    partner_id: partnerId,
    vendor_id: vendorId,
    display_name: displayName,
    active,
    previous_tax_type: previousTaxType,
    tax_type: taxType,
    ...(hasPrevRate && prevRate !== null && prevRate !== undefined
      ? { previous_default_tax_rate_bps: prevRate }
      : {}),
    ...(hasRate && rate !== null && rate !== undefined ? { default_tax_rate_bps: rate } : {}),
    changed,
    replayed,
  };
}

const MONTHLY_TAX_ROLLUP_KEYS = [
  "opening_unpaid_tax_minor",
  "tax_in_month_minor",
  "vat_tax_in_month_minor",
  "tncn_tax_in_month_minor",
  "tax_paid_in_month_minor",
  "vat_tax_paid_in_month_minor",
  "tncn_tax_paid_in_month_minor",
  "closing_unpaid_tax_minor",
  "closing_unpaid_vat_minor",
  "closing_unpaid_tncn_minor",
  "unpaid_tax_entry_count",
] as const;

function projectOptionalMonthlyTaxRollupFields(
  raw: Record<string, unknown>,
): VendorFinanceMonthlyTaxRollupFields | null {
  const out: VendorFinanceMonthlyTaxRollupFields = {};
  for (const key of [
    "opening_unpaid_tax_minor",
    "closing_unpaid_tax_minor",
    "closing_unpaid_vat_minor",
    "closing_unpaid_tncn_minor",
  ] as const) {
    if (key in raw) {
      const parsed = nonNegativeMoneyStr(raw[key]);
      if (parsed === null) return null;
      out[key] = parsed;
    }
  }
  for (const key of [
    "tax_in_month_minor",
    "vat_tax_in_month_minor",
    "tncn_tax_in_month_minor",
    "tax_paid_in_month_minor",
    "vat_tax_paid_in_month_minor",
    "tncn_tax_paid_in_month_minor",
  ] as const) {
    if (key in raw) {
      const parsed = signedMoneyStr(raw[key]);
      if (parsed === null) return null;
      out[key] = parsed;
    }
  }
  if ("unpaid_tax_entry_count" in raw) {
    const cnt = nonNegInt(raw.unpaid_tax_entry_count);
    if (cnt === null) return null;
    out.unpaid_tax_entry_count = cnt;
  }
  return out;
}

export function projectMonthlyReport(value: unknown): VendorFinanceMonthlyReportResponse | null {
  if (
    !isRecord(value) ||
    !requiredAndOptionalKeysOnly(
      value,
      [
        "authorization_date",
        "allowed_actions",
        "filters",
        "totals",
        "project_accountant_summaries",
        "rows",
        "legacy_unallocated_rows",
      ],
      [
        "period",
        "project_summaries",
        "partner_summaries",
        "period_tax_summaries",
        "shared_advance_rows",
      ],
    ) ||
    !isRecord(value.allowed_actions) ||
    !requiredAndOptionalKeysOnly(
      value.allowed_actions,
      [
        "visibility_scope",
        "can_view",
        "can_record",
        "can_reconcile",
        "can_manage_project_assignments",
      ],
      [
        "can_manage_periods",
        "can_manage_partner_tax_type",
        "can_view_shared_advance",
        "can_fund_vendor_advance",
        "can_record_vendor_refund",
        "can_apply_vendor_advance",
        "active_assigned_project_count",
      ],
    ) ||
    !isRecord(value.filters) ||
    !requiredAndOptionalKeysOnly(
      value.filters,
      ["month", "project_id", "accountant_ref", "vendor_id", "contract_type"],
      [
        "period_mode",
        "period_id",
        "from_date",
        "to_date",
        "partner_id",
        "partner_kind",
        "tax_type",
        "tax_status",
        "group_by",
      ],
    ) ||
    !isRecord(value.totals) ||
    !requiredAndOptionalKeysOnly(
      value.totals,
      [
        "project_revenue_status",
        "project_revenue_minor",
        "project_accountant_book_count",
        "sub_ledger_count",
        "obligations_in_month_minor",
        "paid_in_month_minor",
        "advanced_in_month_minor",
        "paid_and_advanced_in_month_minor",
        "closing_payable_minor",
        "closing_advance_minor",
      ],
      [
        "advance_offset_in_month_minor",
        "overdue_payable_minor",
        "overdue_entry_count",
        "shared_advance_closing_minor",
        ...MONTHLY_TAX_ROLLUP_KEYS,
      ],
    ) ||
    !Array.isArray(value.project_accountant_summaries) ||
    !Array.isArray(value.rows) ||
    !Array.isArray(value.legacy_unallocated_rows)
  ) {
    return null;
  }

  let periodWindow: FinanceResolvedPeriodWindow | undefined;
  if ("period" in value) {
    const parsedPeriod = projectResolvedPeriodWindow(value.period);
    if (!parsedPeriod) return null;
    periodWindow = parsedPeriod;
  }

  const authorizationDate = dateStr(value.authorization_date);
  const visScope = visibilityScopeVal(value.allowed_actions.visibility_scope);
  const canView = boolVal(value.allowed_actions.can_view);
  const canRecord = boolVal(value.allowed_actions.can_record);
  const canReconcile = boolVal(value.allowed_actions.can_reconcile);
  const canManage = boolVal(value.allowed_actions.can_manage_project_assignments);
  const hasCanManagePeriods = "can_manage_periods" in value.allowed_actions;
  const canManagePeriods = hasCanManagePeriods
    ? boolVal(value.allowed_actions.can_manage_periods)
    : undefined;
  const taxTypeManageFlag = parseOptionalBoolFlag(
    value.allowed_actions,
    "can_manage_partner_tax_type",
  );
  const canViewShared =
    "can_view_shared_advance" in value.allowed_actions
      ? boolVal(value.allowed_actions.can_view_shared_advance)
      : true;
  const canFund =
    "can_fund_vendor_advance" in value.allowed_actions
      ? boolVal(value.allowed_actions.can_fund_vendor_advance)
      : false;
  const canRefund =
    "can_record_vendor_refund" in value.allowed_actions
      ? boolVal(value.allowed_actions.can_record_vendor_refund)
      : false;
  const canApply =
    "can_apply_vendor_advance" in value.allowed_actions
      ? boolVal(value.allowed_actions.can_apply_vendor_advance)
      : canRecord;
  const assignedCount =
    "active_assigned_project_count" in value.allowed_actions
      ? nonNegInt(value.allowed_actions.active_assigned_project_count)
      : undefined;

  const hasFilterPeriodMode = "period_mode" in value.filters;
  const filterPeriodMode = hasFilterPeriodMode
    ? monthlyPeriodModeVal(value.filters.period_mode)
    : undefined;
  let filterMonth: string | null | undefined = undefined;
  if (value.filters.month === null) {
    filterMonth = null;
  } else {
    const monthParsed = parseCalendarMonthParam(value.filters.month);
    if (monthParsed.ok) filterMonth = monthParsed.month;
  }
  const hasFilterPeriodId = "period_id" in value.filters;
  const filterPeriodId = hasFilterPeriodId
    ? nullableUuidStr(value.filters.period_id)
    : undefined;
  const hasFilterFromDate = "from_date" in value.filters;
  const filterFromDate = hasFilterFromDate ? nullableDateStr(value.filters.from_date) : undefined;
  const hasFilterToDate = "to_date" in value.filters;
  const filterToDate = hasFilterToDate ? nullableDateStr(value.filters.to_date) : undefined;
  const filterProjectId =
    value.filters.project_id === null
      ? null
      : isCanonicalProjectId(value.filters.project_id)
        ? value.filters.project_id
        : undefined;
  const filterAccountantRef = nullableUuidStr(value.filters.accountant_ref);
  const filterVendorId =
    value.filters.vendor_id === null
      ? null
      : isCanonicalVendorId(value.filters.vendor_id)
        ? value.filters.vendor_id
        : undefined;
  const hasFilterPartnerId = "partner_id" in value.filters;
  const filterPartnerId = hasFilterPartnerId
    ? value.filters.partner_id === null
      ? null
      : isCanonicalVendorId(value.filters.partner_id)
        ? value.filters.partner_id
        : undefined
    : undefined;
  const hasFilterPartnerKind = "partner_kind" in value.filters;
  const filterPartnerKind = hasFilterPartnerKind
    ? partnerKindFilterVal(value.filters.partner_kind)
    : undefined;
  const hasFilterTaxType = "tax_type" in value.filters;
  const filterTaxType = hasFilterTaxType ? taxTypeFilterVal(value.filters.tax_type) : undefined;
  const hasFilterTaxStatus = "tax_status" in value.filters;
  const filterTaxStatus = hasFilterTaxStatus
    ? monthlyTaxStatusFilterVal(value.filters.tax_status)
    : undefined;
  const filterContractType = contractTypeFilterVal(value.filters.contract_type);
  const hasFilterGroupBy = "group_by" in value.filters;
  const filterGroupBy = hasFilterGroupBy ? groupByVal(value.filters.group_by) : undefined;

  const t = value.totals;
  const bookCount = nonNegInt(t.project_accountant_book_count);
  const subLedgerCount = nonNegInt(t.sub_ledger_count);
  const obligationsMinor = nonNegativeMoneyStr(t.obligations_in_month_minor);
  const paidMinor = nonNegativeMoneyStr(t.paid_in_month_minor);
  const advancedMinor = nonNegativeMoneyStr(t.advanced_in_month_minor);
  const advanceOffsetMinor =
    "advance_offset_in_month_minor" in t
      ? nonNegativeMoneyStr(t.advance_offset_in_month_minor)
      : "0";
  const paidAndAdvMinor = nonNegativeMoneyStr(t.paid_and_advanced_in_month_minor);
  const closingPayableMinor = nonNegativeMoneyStr(t.closing_payable_minor);
  const closingAdvanceMinor = nonNegativeMoneyStr(t.closing_advance_minor);
  const hasTotalsOverduePay = "overdue_payable_minor" in t;
  const totalsOverduePay = hasTotalsOverduePay
    ? nonNegativeMoneyStr(t.overdue_payable_minor)
    : undefined;
  const hasTotalsOverdueCount = "overdue_entry_count" in t;
  const totalsOverdueCount = hasTotalsOverdueCount ? nonNegInt(t.overdue_entry_count) : undefined;
  const hasTotalsSharedClose = "shared_advance_closing_minor" in t;
  const totalsSharedClose = hasTotalsSharedClose
    ? nonNegativeMoneyStr(t.shared_advance_closing_minor)
    : undefined;
  const totalsTaxFields = projectOptionalMonthlyTaxRollupFields(t);

  if (
    authorizationDate === null ||
    visScope === null ||
    canView !== true ||
    canRecord === null ||
    canReconcile === null ||
    canManage === null ||
    (hasCanManagePeriods && canManagePeriods === null) ||
    !taxTypeManageFlag.ok ||
    canViewShared === null ||
    canFund === null ||
    canRefund === null ||
    canApply === null ||
    assignedCount === null ||
    (hasFilterPeriodMode && filterPeriodMode === null) ||
    filterMonth === undefined ||
    (hasFilterPeriodId && filterPeriodId === undefined) ||
    (hasFilterFromDate && filterFromDate === undefined) ||
    (hasFilterToDate && filterToDate === undefined) ||
    filterProjectId === undefined ||
    filterAccountantRef === undefined ||
    filterVendorId === undefined ||
    (hasFilterPartnerId && filterPartnerId === undefined) ||
    (hasFilterPartnerKind && filterPartnerKind === null) ||
    (hasFilterTaxType && filterTaxType === null) ||
    (hasFilterTaxStatus && filterTaxStatus === null) ||
    filterContractType === null ||
    (hasFilterGroupBy && filterGroupBy === null) ||
    t.project_revenue_status !== "MISSING_CANONICAL_SOURCE" ||
    t.project_revenue_minor !== null ||
    bookCount === null ||
    subLedgerCount === null ||
    obligationsMinor === null ||
    paidMinor === null ||
    advancedMinor === null ||
    advanceOffsetMinor === null ||
    paidAndAdvMinor === null ||
    closingPayableMinor === null ||
    closingAdvanceMinor === null ||
    (hasTotalsOverduePay && totalsOverduePay === null) ||
    (hasTotalsOverdueCount && totalsOverdueCount === null) ||
    (hasTotalsSharedClose && totalsSharedClose === null) ||
    totalsTaxFields === null
  ) {
    return null;
  }

  const summaries: VendorFinanceMonthlyReportAccountantSummary[] = [];
  for (const rawSum of value.project_accountant_summaries) {
    if (
      !isRecord(rawSum) ||
      !requiredAndOptionalKeysOnly(
        rawSum,
        [
          "project_id",
          "project_display_name",
          "project_active",
          "accountant_ref",
          "responsible_accountant_display_name",
          "contract_type",
          "is_currently_assigned",
          "project_revenue_status",
          "project_revenue_minor",
          "vendor_count",
          "obligations_in_month_minor",
          "paid_in_month_minor",
          "advanced_in_month_minor",
          "paid_and_advanced_in_month_minor",
          "closing_payable_minor",
          "closing_advance_minor",
          "in_month_entry_count",
        ],
        [
          "partner_count",
          "advance_offset_in_month_minor",
          "overdue_payable_minor",
          "overdue_entry_count",
          ...MONTHLY_TAX_ROLLUP_KEYS,
        ],
      )
    ) {
      return null;
    }
    const sumTaxFields = projectOptionalMonthlyTaxRollupFields(rawSum);
    if (sumTaxFields === null) return null;
    const projectId = isCanonicalProjectId(rawSum.project_id) ? rawSum.project_id : null;
    const projectName = nonEmptyStr(rawSum.project_display_name);
    const projectActive = boolVal(rawSum.project_active);
    const accountantRef = uuidStr(rawSum.accountant_ref);
    const accountantName = nonEmptyStr(rawSum.responsible_accountant_display_name);
    const contractType = contractTypeVal(rawSum.contract_type);
    const isCurrentlyAssigned = boolVal(rawSum.is_currently_assigned);
    const vendorCount = nonNegInt(rawSum.vendor_count);
    const hasSumPartnerCount = "partner_count" in rawSum;
    const sumPartnerCount = hasSumPartnerCount ? nonNegInt(rawSum.partner_count) : undefined;
    const sObligations = nonNegativeMoneyStr(rawSum.obligations_in_month_minor);
    const sPaid = nonNegativeMoneyStr(rawSum.paid_in_month_minor);
    const sAdv = nonNegativeMoneyStr(rawSum.advanced_in_month_minor);
    const sAdvOffset =
      "advance_offset_in_month_minor" in rawSum
        ? nonNegativeMoneyStr(rawSum.advance_offset_in_month_minor)
        : "0";
    const sPaidAdv = nonNegativeMoneyStr(rawSum.paid_and_advanced_in_month_minor);
    const sClosingPayable = nonNegativeMoneyStr(rawSum.closing_payable_minor);
    const sClosingAdvance = nonNegativeMoneyStr(rawSum.closing_advance_minor);
    const hasSumOverPay = "overdue_payable_minor" in rawSum;
    const sOverPay = hasSumOverPay ? nonNegativeMoneyStr(rawSum.overdue_payable_minor) : undefined;
    const hasSumOverCount = "overdue_entry_count" in rawSum;
    const sOverCount = hasSumOverCount ? nonNegInt(rawSum.overdue_entry_count) : undefined;
    const sEntryCount = nonNegInt(rawSum.in_month_entry_count);
    if (
      projectId === null ||
      projectName === null ||
      projectActive === null ||
      accountantRef === null ||
      accountantName === null ||
      contractType === null ||
      isCurrentlyAssigned === null ||
      rawSum.project_revenue_status !== "MISSING_CANONICAL_SOURCE" ||
      rawSum.project_revenue_minor !== null ||
      vendorCount === null ||
      (hasSumPartnerCount && sumPartnerCount === null) ||
      sObligations === null ||
      sPaid === null ||
      sAdv === null ||
      sAdvOffset === null ||
      sPaidAdv === null ||
      sClosingPayable === null ||
      sClosingAdvance === null ||
      (hasSumOverPay && sOverPay === null) ||
      (hasSumOverCount && sOverCount === null) ||
      sEntryCount === null
    ) {
      return null;
    }
    summaries.push({
      project_id: projectId,
      project_display_name: projectName,
      project_active: projectActive,
      accountant_ref: accountantRef,
      responsible_accountant_display_name: accountantName,
      contract_type: contractType,
      is_currently_assigned: isCurrentlyAssigned,
      project_revenue_status: "MISSING_CANONICAL_SOURCE",
      project_revenue_minor: null,
      vendor_count: vendorCount,
      ...(hasSumPartnerCount && sumPartnerCount !== null && sumPartnerCount !== undefined
        ? { partner_count: sumPartnerCount }
        : {}),
      obligations_in_month_minor: sObligations,
      paid_in_month_minor: sPaid,
      advanced_in_month_minor: sAdv,
      advance_offset_in_month_minor: sAdvOffset,
      paid_and_advanced_in_month_minor: sPaidAdv,
      closing_payable_minor: sClosingPayable,
      closing_advance_minor: sClosingAdvance,
      ...(hasSumOverPay && sOverPay !== null && sOverPay !== undefined
        ? { overdue_payable_minor: sOverPay }
        : {}),
      ...(hasSumOverCount && sOverCount !== null && sOverCount !== undefined
        ? { overdue_entry_count: sOverCount }
        : {}),
      ...sumTaxFields,
      in_month_entry_count: sEntryCount,
    });
  }

  let projectSummaries: VendorFinanceMonthlyProjectSummary[] | undefined;
  if ("project_summaries" in value) {
    if (!Array.isArray(value.project_summaries)) return null;
    projectSummaries = [];
    for (const rawPs of value.project_summaries) {
      if (
        !isRecord(rawPs) ||
        !requiredAndOptionalKeysOnly(
          rawPs,
          [
            "project_id",
            "project_display_name",
            "project_active",
            "partner_count",
            "sub_ledger_count",
            "obligations_in_month_minor",
            "paid_in_month_minor",
            "advanced_in_month_minor",
            "advance_offset_in_month_minor",
            "paid_and_advanced_in_month_minor",
            "closing_payable_minor",
            "closing_advance_minor",
            "overdue_payable_minor",
            "overdue_entry_count",
            "in_month_entry_count",
          ],
          MONTHLY_TAX_ROLLUP_KEYS,
        )
      ) {
        return null;
      }
      const psTaxFields = projectOptionalMonthlyTaxRollupFields(rawPs);
      if (psTaxFields === null) return null;
      const pId = isCanonicalProjectId(rawPs.project_id) ? rawPs.project_id : null;
      const pName = nonEmptyStr(rawPs.project_display_name);
      const pActive = boolVal(rawPs.project_active);
      const pPartners = nonNegInt(rawPs.partner_count);
      const pSlCount = nonNegInt(rawPs.sub_ledger_count);
      const pOblig = nonNegativeMoneyStr(rawPs.obligations_in_month_minor);
      const pPaid = nonNegativeMoneyStr(rawPs.paid_in_month_minor);
      const pAdv = nonNegativeMoneyStr(rawPs.advanced_in_month_minor);
      const pAdvOff = nonNegativeMoneyStr(rawPs.advance_offset_in_month_minor);
      const pPaidAdv = nonNegativeMoneyStr(rawPs.paid_and_advanced_in_month_minor);
      const pClosePay = nonNegativeMoneyStr(rawPs.closing_payable_minor);
      const pCloseAdv = nonNegativeMoneyStr(rawPs.closing_advance_minor);
      const pOverPay = nonNegativeMoneyStr(rawPs.overdue_payable_minor);
      const pOverCount = nonNegInt(rawPs.overdue_entry_count);
      const pInMonth = nonNegInt(rawPs.in_month_entry_count);
      if (
        pId === null ||
        pName === null ||
        pActive === null ||
        pPartners === null ||
        pSlCount === null ||
        pOblig === null ||
        pPaid === null ||
        pAdv === null ||
        pAdvOff === null ||
        pPaidAdv === null ||
        pClosePay === null ||
        pCloseAdv === null ||
        pOverPay === null ||
        pOverCount === null ||
        pInMonth === null
      ) {
        return null;
      }
      projectSummaries.push({
        project_id: pId,
        project_display_name: pName,
        project_active: pActive,
        partner_count: pPartners,
        sub_ledger_count: pSlCount,
        obligations_in_month_minor: pOblig,
        paid_in_month_minor: pPaid,
        advanced_in_month_minor: pAdv,
        advance_offset_in_month_minor: pAdvOff,
        paid_and_advanced_in_month_minor: pPaidAdv,
        closing_payable_minor: pClosePay,
        closing_advance_minor: pCloseAdv,
        overdue_payable_minor: pOverPay,
        overdue_entry_count: pOverCount,
        ...psTaxFields,
        in_month_entry_count: pInMonth,
      });
    }
  }

  let partnerSummaries: VendorFinanceMonthlyPartnerSummary[] | undefined;
  if ("partner_summaries" in value) {
    if (!Array.isArray(value.partner_summaries)) return null;
    partnerSummaries = [];
    for (const rawPt of value.partner_summaries) {
      if (
        !isRecord(rawPt) ||
        !requiredAndOptionalKeysOnly(
          rawPt,
          [
            "partner_kind",
            "partner_id",
            "display_name",
            "tax_type",
            "sub_ledger_count",
            "obligations_in_month_minor",
            "paid_in_month_minor",
            "advanced_in_month_minor",
            "advance_offset_in_month_minor",
            "paid_and_advanced_in_month_minor",
            "closing_payable_minor",
            "closing_advance_minor",
            "shared_advance_closing_minor",
            "overdue_payable_minor",
            "overdue_entry_count",
            "in_month_entry_count",
          ],
          ["default_tax_rate_bps", ...MONTHLY_TAX_ROLLUP_KEYS],
        )
      ) {
        return null;
      }
      const ptTaxFields = projectOptionalMonthlyTaxRollupFields(rawPt);
      if (ptTaxFields === null) return null;
      const ptKind = partnerKindVal(rawPt.partner_kind);
      const ptId = isCanonicalVendorId(rawPt.partner_id) ? rawPt.partner_id : null;
      const ptName = nonEmptyStr(rawPt.display_name);
      const ptTax = nullableTaxTypeVal(rawPt.tax_type);
      const hasPtRate = "default_tax_rate_bps" in rawPt;
      const ptRate = hasPtRate ? taxRateBpsVal(rawPt.default_tax_rate_bps) : undefined;
      const ptSlCount = nonNegInt(rawPt.sub_ledger_count);
      const ptOblig = nonNegativeMoneyStr(rawPt.obligations_in_month_minor);
      const ptPaid = nonNegativeMoneyStr(rawPt.paid_in_month_minor);
      const ptAdv = nonNegativeMoneyStr(rawPt.advanced_in_month_minor);
      const ptAdvOff = nonNegativeMoneyStr(rawPt.advance_offset_in_month_minor);
      const ptPaidAdv = nonNegativeMoneyStr(rawPt.paid_and_advanced_in_month_minor);
      const ptClosePay = nonNegativeMoneyStr(rawPt.closing_payable_minor);
      const ptCloseAdv = nonNegativeMoneyStr(rawPt.closing_advance_minor);
      const ptSharedClose = nonNegativeMoneyStr(rawPt.shared_advance_closing_minor);
      const ptOverPay = nonNegativeMoneyStr(rawPt.overdue_payable_minor);
      const ptOverCount = nonNegInt(rawPt.overdue_entry_count);
      const ptInMonth = nonNegInt(rawPt.in_month_entry_count);
      if (
        ptKind === null ||
        ptId === null ||
        ptName === null ||
        ptTax === undefined ||
        (hasPtRate && ptRate === null) ||
        ptSlCount === null ||
        ptOblig === null ||
        ptPaid === null ||
        ptAdv === null ||
        ptAdvOff === null ||
        ptPaidAdv === null ||
        ptClosePay === null ||
        ptCloseAdv === null ||
        ptSharedClose === null ||
        ptOverPay === null ||
        ptOverCount === null ||
        ptInMonth === null
      ) {
        return null;
      }
      partnerSummaries.push({
        partner_kind: ptKind,
        partner_id: ptId,
        display_name: ptName,
        tax_type: ptTax,
        ...(hasPtRate && ptRate !== null && ptRate !== undefined
          ? { default_tax_rate_bps: ptRate }
          : {}),
        sub_ledger_count: ptSlCount,
        obligations_in_month_minor: ptOblig,
        paid_in_month_minor: ptPaid,
        advanced_in_month_minor: ptAdv,
        advance_offset_in_month_minor: ptAdvOff,
        paid_and_advanced_in_month_minor: ptPaidAdv,
        closing_payable_minor: ptClosePay,
        closing_advance_minor: ptCloseAdv,
        shared_advance_closing_minor: ptSharedClose,
        overdue_payable_minor: ptOverPay,
        overdue_entry_count: ptOverCount,
        ...ptTaxFields,
        in_month_entry_count: ptInMonth,
      });
    }
  }

  let periodTaxSummaries: VendorFinanceMonthlyPeriodTaxSummary[] | undefined;
  if ("period_tax_summaries" in value) {
    if (!Array.isArray(value.period_tax_summaries)) return null;
    periodTaxSummaries = [];
    for (const rawPts of value.period_tax_summaries) {
      if (
        !isRecord(rawPts) ||
        !exactKeys(rawPts, [
          "period_key",
          "period_id",
          "period_code",
          "period_label",
          "start_date",
          "end_date",
          "base_obligations_minor",
          "remaining_payable_minor",
          "tax_incurred_minor",
          "vat_tax_incurred_minor",
          "tncn_tax_incurred_minor",
          "tax_paid_minor",
          "vat_tax_paid_minor",
          "tncn_tax_paid_minor",
          "unpaid_tax_minor",
          "unpaid_vat_minor",
          "unpaid_tncn_minor",
          "unpaid_tax_entry_count",
        ])
      ) {
        return null;
      }
      const pKey = nonEmptyStr(rawPts.period_key);
      const pId = nullableUuidStr(rawPts.period_id);
      const pCode = nullableStr(rawPts.period_code);
      const pLabel = nonEmptyStr(rawPts.period_label);
      const pStart = dateStr(rawPts.start_date);
      const pEnd = dateStr(rawPts.end_date);
      const baseOblig = signedMoneyStr(rawPts.base_obligations_minor);
      const remPay = nonNegativeMoneyStr(rawPts.remaining_payable_minor);
      const taxInc = signedMoneyStr(rawPts.tax_incurred_minor);
      const vatInc = signedMoneyStr(rawPts.vat_tax_incurred_minor);
      const tncnInc = signedMoneyStr(rawPts.tncn_tax_incurred_minor);
      const taxPaid = signedMoneyStr(rawPts.tax_paid_minor);
      const vatPaid = signedMoneyStr(rawPts.vat_tax_paid_minor);
      const tncnPaid = signedMoneyStr(rawPts.tncn_tax_paid_minor);
      const unpTax = nonNegativeMoneyStr(rawPts.unpaid_tax_minor);
      const unpVat = nonNegativeMoneyStr(rawPts.unpaid_vat_minor);
      const unpTncn = nonNegativeMoneyStr(rawPts.unpaid_tncn_minor);
      const unpCnt = nonNegInt(rawPts.unpaid_tax_entry_count);
      if (
        pKey === null ||
        pId === undefined ||
        pCode === undefined ||
        pLabel === null ||
        pStart === null ||
        pEnd === null ||
        baseOblig === null ||
        remPay === null ||
        taxInc === null ||
        vatInc === null ||
        tncnInc === null ||
        taxPaid === null ||
        vatPaid === null ||
        tncnPaid === null ||
        unpTax === null ||
        unpVat === null ||
        unpTncn === null ||
        unpCnt === null
      ) {
        return null;
      }
      periodTaxSummaries.push({
        period_key: pKey,
        period_id: pId,
        period_code: pCode,
        period_label: pLabel,
        start_date: pStart,
        end_date: pEnd,
        base_obligations_minor: baseOblig,
        remaining_payable_minor: remPay,
        tax_incurred_minor: taxInc,
        vat_tax_incurred_minor: vatInc,
        tncn_tax_incurred_minor: tncnInc,
        tax_paid_minor: taxPaid,
        vat_tax_paid_minor: vatPaid,
        tncn_tax_paid_minor: tncnPaid,
        unpaid_tax_minor: unpTax,
        unpaid_vat_minor: unpVat,
        unpaid_tncn_minor: unpTncn,
        unpaid_tax_entry_count: unpCnt,
      });
    }
  }

  const rows: VendorFinanceMonthlyReportRow[] = [];
  for (const rawRow of value.rows) {
    if (
      !isRecord(rawRow) ||
      !requiredAndOptionalKeysOnly(
        rawRow,
        [
          "project_id",
          "project_display_name",
          "project_active",
          "accountant_ref",
          "responsible_accountant_display_name",
          "contract_type",
          "is_currently_assigned",
          "vendor_id",
          "vendor_display_name",
          "vendor_active",
          "project_revenue_status",
          "project_revenue_minor",
          "balance_before_month_minor",
          "opening_payable_in_month_minor",
          "opening_advance_in_month_minor",
          "obligations_in_month_minor",
          "paid_in_month_minor",
          "advanced_in_month_minor",
          "paid_and_advanced_in_month_minor",
          "net_change_in_month_minor",
          "closing_balance_minor",
          "closing_direction",
          "closing_payable_minor",
          "closing_advance_minor",
          "current_balance_minor",
          "in_month_entry_count",
          "total_entry_count",
        ],
        [
          "partner_kind",
          "partner_id",
          "partner_display_name",
          "partner_active",
          "tax_type",
          "default_tax_rate_bps",
          "opening_payable_minor",
          "opening_advance_minor",
          "advance_offset_in_month_minor",
          "overdue_payable_minor",
          "overdue_entry_count",
          ...MONTHLY_TAX_ROLLUP_KEYS,
        ],
      )
    ) {
      return null;
    }
    const rowTaxFields = projectOptionalMonthlyTaxRollupFields(rawRow);
    if (rowTaxFields === null) return null;
    const projectId = isCanonicalProjectId(rawRow.project_id) ? rawRow.project_id : null;
    const projectName = nonEmptyStr(rawRow.project_display_name);
    const projectActive = boolVal(rawRow.project_active);
    const accountantRef = uuidStr(rawRow.accountant_ref);
    const accountantName = nonEmptyStr(rawRow.responsible_accountant_display_name);
    const contractType = contractTypeVal(rawRow.contract_type);
    const isCurrentlyAssigned = boolVal(rawRow.is_currently_assigned);
    const hasRowKind = "partner_kind" in rawRow;
    const rKind = hasRowKind ? partnerKindVal(rawRow.partner_kind) : undefined;
    const hasRowPid = "partner_id" in rawRow;
    const rPid = hasRowPid
      ? isCanonicalVendorId(rawRow.partner_id)
        ? rawRow.partner_id
        : null
      : undefined;
    const vendorId = isCanonicalVendorId(rawRow.vendor_id) ? rawRow.vendor_id : null;
    const vendorName = nonEmptyStr(rawRow.vendor_display_name);
    const hasRowPname = "partner_display_name" in rawRow;
    const rPname = hasRowPname ? nonEmptyStr(rawRow.partner_display_name) : undefined;
    const vendorActive = boolVal(rawRow.vendor_active);
    const hasRowPactive = "partner_active" in rawRow;
    const rPactive = hasRowPactive ? boolVal(rawRow.partner_active) : undefined;
    const hasRowTax = "tax_type" in rawRow;
    const rTax = hasRowTax ? nullableTaxTypeVal(rawRow.tax_type) : undefined;
    const hasRowRate = "default_tax_rate_bps" in rawRow;
    const rRate = hasRowRate ? taxRateBpsVal(rawRow.default_tax_rate_bps) : undefined;
    const balBefore = signedMoneyStr(rawRow.balance_before_month_minor);
    const openPay = nonNegativeMoneyStr(rawRow.opening_payable_in_month_minor);
    const openAdv = nonNegativeMoneyStr(rawRow.opening_advance_in_month_minor);
    const hasOpenNetPay = "opening_payable_minor" in rawRow;
    const rOpenNetPay = hasOpenNetPay
      ? nonNegativeMoneyStr(rawRow.opening_payable_minor)
      : undefined;
    const hasOpenNetAdv = "opening_advance_minor" in rawRow;
    const rOpenNetAdv = hasOpenNetAdv
      ? nonNegativeMoneyStr(rawRow.opening_advance_minor)
      : undefined;
    const rObligations = nonNegativeMoneyStr(rawRow.obligations_in_month_minor);
    const rPaid = nonNegativeMoneyStr(rawRow.paid_in_month_minor);
    const rAdv = nonNegativeMoneyStr(rawRow.advanced_in_month_minor);
    const rAdvOffset =
      "advance_offset_in_month_minor" in rawRow
        ? nonNegativeMoneyStr(rawRow.advance_offset_in_month_minor)
        : "0";
    const rPaidAdv = nonNegativeMoneyStr(rawRow.paid_and_advanced_in_month_minor);
    const netChange = signedMoneyStr(rawRow.net_change_in_month_minor);
    const closingBal = signedMoneyStr(rawRow.closing_balance_minor);
    const closingDir = balanceDirectionVal(rawRow.closing_direction);
    const rClosingPay = nonNegativeMoneyStr(rawRow.closing_payable_minor);
    const rClosingAdv = nonNegativeMoneyStr(rawRow.closing_advance_minor);
    const hasRowOverPay = "overdue_payable_minor" in rawRow;
    const rOverPay = hasRowOverPay ? nonNegativeMoneyStr(rawRow.overdue_payable_minor) : undefined;
    const hasRowOverCount = "overdue_entry_count" in rawRow;
    const rOverCount = hasRowOverCount ? nonNegInt(rawRow.overdue_entry_count) : undefined;
    const currentBal = signedMoneyStr(rawRow.current_balance_minor);
    const inMonthEntries = nonNegInt(rawRow.in_month_entry_count);
    const totalEntries = nonNegInt(rawRow.total_entry_count);

    if (
      projectId === null ||
      projectName === null ||
      projectActive === null ||
      accountantRef === null ||
      accountantName === null ||
      contractType === null ||
      isCurrentlyAssigned === null ||
      (hasRowKind && rKind === null) ||
      (hasRowPid && rPid === null) ||
      vendorId === null ||
      vendorName === null ||
      (hasRowPname && rPname === null) ||
      vendorActive === null ||
      (hasRowPactive && rPactive === null) ||
      (hasRowTax && rTax === undefined) ||
      (hasRowRate && rRate === null) ||
      rawRow.project_revenue_status !== "MISSING_CANONICAL_SOURCE" ||
      rawRow.project_revenue_minor !== null ||
      balBefore === null ||
      openPay === null ||
      openAdv === null ||
      (hasOpenNetPay && rOpenNetPay === null) ||
      (hasOpenNetAdv && rOpenNetAdv === null) ||
      rObligations === null ||
      rPaid === null ||
      rAdv === null ||
      rAdvOffset === null ||
      rPaidAdv === null ||
      netChange === null ||
      closingBal === null ||
      closingDir === null ||
      rClosingPay === null ||
      rClosingAdv === null ||
      (hasRowOverPay && rOverPay === null) ||
      (hasRowOverCount && rOverCount === null) ||
      currentBal === null ||
      inMonthEntries === null ||
      totalEntries === null
    ) {
      return null;
    }

    rows.push({
      project_id: projectId,
      project_display_name: projectName,
      project_active: projectActive,
      accountant_ref: accountantRef,
      responsible_accountant_display_name: accountantName,
      contract_type: contractType,
      is_currently_assigned: isCurrentlyAssigned,
      ...(hasRowKind && rKind ? { partner_kind: rKind } : {}),
      ...(hasRowPid && rPid ? { partner_id: rPid } : {}),
      vendor_id: vendorId,
      vendor_display_name: vendorName,
      ...(hasRowPname && rPname ? { partner_display_name: rPname } : {}),
      vendor_active: vendorActive,
      ...(hasRowPactive && rPactive !== null && rPactive !== undefined
        ? { partner_active: rPactive }
        : {}),
      ...(hasRowTax && rTax !== undefined ? { tax_type: rTax } : {}),
      ...(hasRowRate && rRate !== null && rRate !== undefined
        ? { default_tax_rate_bps: rRate }
        : {}),
      project_revenue_status: "MISSING_CANONICAL_SOURCE",
      project_revenue_minor: null,
      balance_before_month_minor: balBefore,
      opening_payable_in_month_minor: openPay,
      opening_advance_in_month_minor: openAdv,
      ...(hasOpenNetPay && rOpenNetPay !== null && rOpenNetPay !== undefined
        ? { opening_payable_minor: rOpenNetPay }
        : {}),
      ...(hasOpenNetAdv && rOpenNetAdv !== null && rOpenNetAdv !== undefined
        ? { opening_advance_minor: rOpenNetAdv }
        : {}),
      obligations_in_month_minor: rObligations,
      paid_in_month_minor: rPaid,
      advanced_in_month_minor: rAdv,
      advance_offset_in_month_minor: rAdvOffset,
      paid_and_advanced_in_month_minor: rPaidAdv,
      net_change_in_month_minor: netChange,
      closing_balance_minor: closingBal,
      closing_direction: closingDir,
      closing_payable_minor: rClosingPay,
      closing_advance_minor: rClosingAdv,
      ...(hasRowOverPay && rOverPay !== null && rOverPay !== undefined
        ? { overdue_payable_minor: rOverPay }
        : {}),
      ...(hasRowOverCount && rOverCount !== null && rOverCount !== undefined
        ? { overdue_entry_count: rOverCount }
        : {}),
      ...rowTaxFields,
      current_balance_minor: currentBal,
      in_month_entry_count: inMonthEntries,
      total_entry_count: totalEntries,
    });
  }

  const legacyRows: VendorFinanceMonthlyLegacyRow[] = [];
  for (const rawLeg of value.legacy_unallocated_rows) {
    if (
      !isRecord(rawLeg) ||
      !requiredAndOptionalKeysOnly(
        rawLeg,
        [
          "vendor_id",
          "vendor_display_name",
          "vendor_active",
          "balance_before_month_minor",
          "obligations_in_month_minor",
          "paid_and_advanced_in_month_minor",
          "closing_balance_minor",
          "closing_direction",
          "in_month_entry_count",
        ],
        [
          "partner_kind",
          "partner_id",
          "partner_display_name",
          "partner_active",
          "tax_type",
          "overdue_payable_minor",
          "overdue_entry_count",
          "opening_unpaid_tax_minor",
          "tax_in_month_minor",
          "tax_paid_in_month_minor",
          "closing_unpaid_tax_minor",
          "closing_unpaid_vat_minor",
          "closing_unpaid_tncn_minor",
          "unpaid_tax_entry_count",
        ],
      )
    ) {
      return null;
    }
    const legTaxFields = projectOptionalMonthlyTaxRollupFields(rawLeg);
    if (legTaxFields === null) return null;
    const hasLegKind = "partner_kind" in rawLeg;
    const legKind = hasLegKind ? partnerKindVal(rawLeg.partner_kind) : undefined;
    const hasLegPid = "partner_id" in rawLeg;
    const legPid = hasLegPid
      ? isCanonicalVendorId(rawLeg.partner_id)
        ? rawLeg.partner_id
        : null
      : undefined;
    const vendorId = isCanonicalVendorId(rawLeg.vendor_id) ? rawLeg.vendor_id : null;
    const vendorName = nonEmptyStr(rawLeg.vendor_display_name);
    const hasLegPname = "partner_display_name" in rawLeg;
    const legPname = hasLegPname ? nonEmptyStr(rawLeg.partner_display_name) : undefined;
    const vendorActive = boolVal(rawLeg.vendor_active);
    const hasLegPactive = "partner_active" in rawLeg;
    const legPactive = hasLegPactive ? boolVal(rawLeg.partner_active) : undefined;
    const hasLegTax = "tax_type" in rawLeg;
    const legTax = hasLegTax ? nullableTaxTypeVal(rawLeg.tax_type) : undefined;
    const balBefore = signedMoneyStr(rawLeg.balance_before_month_minor);
    const obligations = nonNegativeMoneyStr(rawLeg.obligations_in_month_minor);
    const paidAdv = nonNegativeMoneyStr(rawLeg.paid_and_advanced_in_month_minor);
    const closingBal = signedMoneyStr(rawLeg.closing_balance_minor);
    const closingDir = balanceDirectionVal(rawLeg.closing_direction);
    const hasLegOverPay = "overdue_payable_minor" in rawLeg;
    const legOverPay = hasLegOverPay
      ? nonNegativeMoneyStr(rawLeg.overdue_payable_minor)
      : undefined;
    const hasLegOverCount = "overdue_entry_count" in rawLeg;
    const legOverCount = hasLegOverCount ? nonNegInt(rawLeg.overdue_entry_count) : undefined;
    const entryCount = nonNegInt(rawLeg.in_month_entry_count);
    if (
      (hasLegKind && legKind === null) ||
      (hasLegPid && legPid === null) ||
      vendorId === null ||
      vendorName === null ||
      (hasLegPname && legPname === null) ||
      vendorActive === null ||
      (hasLegPactive && legPactive === null) ||
      (hasLegTax && legTax === undefined) ||
      balBefore === null ||
      obligations === null ||
      paidAdv === null ||
      closingBal === null ||
      closingDir === null ||
      (hasLegOverPay && legOverPay === null) ||
      (hasLegOverCount && legOverCount === null) ||
      entryCount === null
    ) {
      return null;
    }
    legacyRows.push({
      ...(hasLegKind && legKind ? { partner_kind: legKind } : {}),
      ...(hasLegPid && legPid ? { partner_id: legPid } : {}),
      vendor_id: vendorId,
      vendor_display_name: vendorName,
      ...(hasLegPname && legPname ? { partner_display_name: legPname } : {}),
      vendor_active: vendorActive,
      ...(hasLegPactive && legPactive !== null && legPactive !== undefined
        ? { partner_active: legPactive }
        : {}),
      ...(hasLegTax && legTax !== undefined ? { tax_type: legTax } : {}),
      balance_before_month_minor: balBefore,
      obligations_in_month_minor: obligations,
      paid_and_advanced_in_month_minor: paidAdv,
      closing_balance_minor: closingBal,
      closing_direction: closingDir,
      ...(hasLegOverPay && legOverPay !== null && legOverPay !== undefined
        ? { overdue_payable_minor: legOverPay }
        : {}),
      ...(hasLegOverCount && legOverCount !== null && legOverCount !== undefined
        ? { overdue_entry_count: legOverCount }
        : {}),
      ...legTaxFields,
      in_month_entry_count: entryCount,
    });
  }

  let sharedAdvanceRows: VendorFinanceMonthlySharedAdvanceRow[] | undefined;
  if ("shared_advance_rows" in value) {
    if (!Array.isArray(value.shared_advance_rows)) return null;
    sharedAdvanceRows = [];
    for (const rawSa of value.shared_advance_rows) {
      if (
        !isRecord(rawSa) ||
        !exactKeys(rawSa, [
          "partner_kind",
          "partner_id",
          "display_name",
          "tax_type",
          "opening_balance_minor",
          "funded_in_period_minor",
          "refunded_in_period_minor",
          "offset_in_period_minor",
          "closing_balance_minor",
        ])
      ) {
        return null;
      }
      const saKind = partnerKindVal(rawSa.partner_kind);
      const saId = isCanonicalVendorId(rawSa.partner_id) ? rawSa.partner_id : null;
      const saName = nonEmptyStr(rawSa.display_name);
      const saTax = nullableTaxTypeVal(rawSa.tax_type);
      const saOpen = nonNegativeMoneyStr(rawSa.opening_balance_minor);
      const saFund = nonNegativeMoneyStr(rawSa.funded_in_period_minor);
      const saRef = nonNegativeMoneyStr(rawSa.refunded_in_period_minor);
      const saOff = nonNegativeMoneyStr(rawSa.offset_in_period_minor);
      const saClose = nonNegativeMoneyStr(rawSa.closing_balance_minor);
      if (
        saKind === null ||
        saId === null ||
        saName === null ||
        saTax === undefined ||
        saOpen === null ||
        saFund === null ||
        saRef === null ||
        saOff === null ||
        saClose === null
      ) {
        return null;
      }
      sharedAdvanceRows.push({
        partner_kind: saKind,
        partner_id: saId,
        display_name: saName,
        tax_type: saTax,
        opening_balance_minor: saOpen,
        funded_in_period_minor: saFund,
        refunded_in_period_minor: saRef,
        offset_in_period_minor: saOff,
        closing_balance_minor: saClose,
      });
    }
  }

  return {
    authorization_date: authorizationDate,
    allowed_actions: {
      visibility_scope: visScope,
      can_view: true,
      can_record: canRecord,
      can_reconcile: canReconcile,
      can_manage_project_assignments: canManage,
      ...(hasCanManagePeriods && canManagePeriods !== null && canManagePeriods !== undefined
        ? { can_manage_periods: canManagePeriods }
        : {}),
      ...(taxTypeManageFlag.present && taxTypeManageFlag.value !== undefined
        ? { can_manage_partner_tax_type: taxTypeManageFlag.value }
        : {}),
      can_view_shared_advance: canViewShared,
      can_fund_vendor_advance: canFund,
      can_record_vendor_refund: canRefund,
      can_apply_vendor_advance: canApply,
      ...(assignedCount !== undefined
        ? { active_assigned_project_count: assignedCount }
        : {}),
    },
    ...(periodWindow ? { period: periodWindow } : {}),
    filters: {
      ...(hasFilterPeriodMode && filterPeriodMode ? { period_mode: filterPeriodMode } : {}),
      month: filterMonth,
      ...(hasFilterPeriodId ? { period_id: filterPeriodId } : {}),
      ...(hasFilterFromDate ? { from_date: filterFromDate } : {}),
      ...(hasFilterToDate ? { to_date: filterToDate } : {}),
      project_id: filterProjectId,
      accountant_ref: filterAccountantRef,
      vendor_id: filterVendorId,
      ...(hasFilterPartnerId ? { partner_id: filterPartnerId } : {}),
      ...(hasFilterPartnerKind && filterPartnerKind ? { partner_kind: filterPartnerKind } : {}),
      ...(hasFilterTaxType && filterTaxType ? { tax_type: filterTaxType } : {}),
      ...(hasFilterTaxStatus && filterTaxStatus ? { tax_status: filterTaxStatus } : {}),
      contract_type: filterContractType,
      ...(hasFilterGroupBy && filterGroupBy ? { group_by: filterGroupBy } : {}),
    },
    totals: {
      project_revenue_status: "MISSING_CANONICAL_SOURCE",
      project_revenue_minor: null,
      project_accountant_book_count: bookCount,
      sub_ledger_count: subLedgerCount,
      obligations_in_month_minor: obligationsMinor,
      paid_in_month_minor: paidMinor,
      advanced_in_month_minor: advancedMinor,
      advance_offset_in_month_minor: advanceOffsetMinor,
      paid_and_advanced_in_month_minor: paidAndAdvMinor,
      closing_payable_minor: closingPayableMinor,
      closing_advance_minor: closingAdvanceMinor,
      ...(hasTotalsOverduePay && totalsOverduePay !== null && totalsOverduePay !== undefined
        ? { overdue_payable_minor: totalsOverduePay }
        : {}),
      ...(hasTotalsOverdueCount && totalsOverdueCount !== null && totalsOverdueCount !== undefined
        ? { overdue_entry_count: totalsOverdueCount }
        : {}),
      ...(hasTotalsSharedClose && totalsSharedClose !== null && totalsSharedClose !== undefined
        ? { shared_advance_closing_minor: totalsSharedClose }
        : {}),
      ...totalsTaxFields,
    },
    project_accountant_summaries: summaries,
    ...(projectSummaries !== undefined ? { project_summaries: projectSummaries } : {}),
    ...(partnerSummaries !== undefined ? { partner_summaries: partnerSummaries } : {}),
    ...(periodTaxSummaries !== undefined ? { period_tax_summaries: periodTaxSummaries } : {}),
    rows,
    legacy_unallocated_rows: legacyRows,
    ...(sharedAdvanceRows !== undefined ? { shared_advance_rows: sharedAdvanceRows } : {}),
  };
}

function projectAssignmentItem(
  value: unknown,
): VendorFinanceProjectAccountantAssignmentItem | null {
  if (
    !isRecord(value) ||
    !exactKeys(value, [
      "assignment_id",
      "project_id",
      "version",
      "accountant",
      "accountant_in_accounting_department",
      "valid_from",
      "valid_to",
      "state",
      "assign_reason",
      "end_reason",
      "created_at",
    ])
  ) {
    return null;
  }
  const assignmentId = uuidStr(value.assignment_id);
  const projectId = isCanonicalProjectId(value.project_id) ? value.project_id : null;
  const version = posInt(value.version);
  const accountant = projectAccountSummary(value.accountant);
  const inAccountingDept = boolVal(value.accountant_in_accounting_department);
  const validFrom = dateStr(value.valid_from);
  const validTo = nullableDateStr(value.valid_to);
  const state = adminGrantStateVal(value.state);
  const assignReason = nonEmptyStr(value.assign_reason);
  const endReason = nullableStr(value.end_reason);
  const createdAt = nonEmptyStr(value.created_at);
  if (
    assignmentId === null ||
    projectId === null ||
    version === null ||
    accountant === null ||
    inAccountingDept === null ||
    validFrom === null ||
    validTo === undefined ||
    state === null ||
    assignReason === null ||
    endReason === undefined ||
    createdAt === null
  ) {
    return null;
  }
  return {
    assignment_id: assignmentId,
    project_id: projectId,
    version,
    accountant,
    accountant_in_accounting_department: inAccountingDept,
    valid_from: validFrom,
    valid_to: validTo,
    state,
    assign_reason: assignReason,
    end_reason: endReason,
    created_at: createdAt,
  };
}

export function projectListProjectAccountantsAdmin(
  value: unknown,
): VendorFinanceListProjectAccountantsAdminResponse | null {
  if (
    !isRecord(value) ||
    !exactKeys(value, [
      "authorization_date",
      "eligible_accountants",
      "page",
      "page_size",
      "total",
      "has_more",
      "projects",
    ]) ||
    !Array.isArray(value.eligible_accountants) ||
    !Array.isArray(value.projects)
  ) {
    return null;
  }
  const authorizationDate = dateStr(value.authorization_date);
  const page = posInt(value.page);
  const pageSize = posInt(value.page_size);
  const total = nonNegInt(value.total);
  const hasMore = boolVal(value.has_more);
  if (
    authorizationDate === null ||
    page === null ||
    pageSize === null ||
    total === null ||
    hasMore === null
  ) {
    return null;
  }

  const eligibleAccountants: VendorFinanceAccountSummary[] = [];
  for (const item of value.eligible_accountants) {
    const projected = projectAccountSummary(item);
    if (!projected) return null;
    eligibleAccountants.push(projected);
  }

  const projects: VendorFinanceProjectAccountantsAdminProject[] = [];
  for (const rawProj of value.projects) {
    if (
      !isRecord(rawProj) ||
      !exactKeys(rawProj, [
        "project_id",
        "display_name",
        "active",
        "next_version",
        "transacted_vendor_count",
        "current_assignment",
        "assignments",
      ]) ||
      !Array.isArray(rawProj.assignments)
    ) {
      return null;
    }
    const projectId = isCanonicalProjectId(rawProj.project_id) ? rawProj.project_id : null;
    const displayName = nonEmptyStr(rawProj.display_name);
    const active = boolVal(rawProj.active);
    const nextVersion = posInt(rawProj.next_version);
    const transactedCount = nonNegInt(rawProj.transacted_vendor_count);
    const currentAssignment =
      rawProj.current_assignment === null
        ? null
        : projectAssignmentItem(rawProj.current_assignment);
    if (
      projectId === null ||
      displayName === null ||
      active === null ||
      nextVersion === null ||
      transactedCount === null ||
      (rawProj.current_assignment !== null && currentAssignment === null)
    ) {
      return null;
    }
    const assignments: VendorFinanceProjectAccountantAssignmentItem[] = [];
    for (const rawAss of rawProj.assignments) {
      const projected = projectAssignmentItem(rawAss);
      if (!projected || projected.project_id !== projectId) return null;
      assignments.push(projected);
    }
    projects.push({
      project_id: projectId,
      display_name: displayName,
      active,
      next_version: nextVersion,
      transacted_vendor_count: transactedCount,
      current_assignment: currentAssignment,
      assignments,
    });
  }

  return {
    authorization_date: authorizationDate,
    eligible_accountants: eligibleAccountants,
    page,
    page_size: pageSize,
    total,
    has_more: hasMore,
    projects,
  };
}

export function projectAssignProjectAccountantMutation(
  value: unknown,
): VendorFinanceAssignProjectAccountantResponse | null {
  if (
    !isRecord(value) ||
    !exactKeys(value, ["assignment_id", "project_id", "version", "replayed"])
  ) {
    return null;
  }
  const assignmentId = uuidStr(value.assignment_id);
  const projectId = isCanonicalProjectId(value.project_id) ? value.project_id : null;
  const version = posInt(value.version);
  const replayed = boolVal(value.replayed);
  if (assignmentId === null || projectId === null || version === null || replayed === null) {
    return null;
  }
  return { assignment_id: assignmentId, project_id: projectId, version, replayed };
}

export function projectEndProjectAccountantMutation(
  value: unknown,
): VendorFinanceEndProjectAccountantResponse | null {
  if (
    !isRecord(value) ||
    !exactKeys(value, ["assignment_id", "project_id", "valid_to", "replayed"])
  ) {
    return null;
  }
  const assignmentId = uuidStr(value.assignment_id);
  const projectId = isCanonicalProjectId(value.project_id) ? value.project_id : null;
  const validTo = dateStr(value.valid_to);
  const replayed = boolVal(value.replayed);
  if (assignmentId === null || projectId === null || validTo === null || replayed === null) {
    return null;
  }
  return { assignment_id: assignmentId, project_id: projectId, valid_to: validTo, replayed };
}

export function projectListGlobalRolesAdmin(
  value: unknown,
): VendorFinanceListGlobalRolesAdminResponse | null {
  if (
    !isRecord(value) ||
    !exactKeys(value, [
      "authorization_date",
      "page",
      "page_size",
      "total",
      "has_more",
      "roles",
      "candidates",
    ]) ||
    !Array.isArray(value.roles) ||
    !Array.isArray(value.candidates)
  ) {
    return null;
  }
  const authorizationDate = dateStr(value.authorization_date);
  const page = posInt(value.page);
  const pageSize = posInt(value.page_size);
  const total = nonNegInt(value.total);
  const hasMore = boolVal(value.has_more);
  if (
    authorizationDate === null ||
    page === null ||
    pageSize === null ||
    total === null ||
    hasMore === null
  ) {
    return null;
  }

  const roles: VendorFinanceGlobalRoleGrantItem[] = [];
  for (const rawRole of value.roles) {
    if (
      !isRecord(rawRole) ||
      !exactKeys(rawRole, [
        "role_grant_id",
        "account",
        "role_code",
        "version",
        "valid_from",
        "valid_to",
        "state",
        "grant_reason",
        "end_reason",
        "created_at",
      ])
    ) {
      return null;
    }
    const roleGrantId = uuidStr(rawRole.role_grant_id);
    const account = projectAccountSummary(rawRole.account);
    const roleCode = globalRoleVal(rawRole.role_code);
    const version = posInt(rawRole.version);
    const validFrom = dateStr(rawRole.valid_from);
    const validTo = nullableDateStr(rawRole.valid_to);
    const state = adminGrantStateVal(rawRole.state);
    const grantReason = nonEmptyStr(rawRole.grant_reason);
    const endReason = nullableStr(rawRole.end_reason);
    const createdAt = nonEmptyStr(rawRole.created_at);
    if (
      roleGrantId === null ||
      account === null ||
      roleCode === null ||
      version === null ||
      validFrom === null ||
      validTo === undefined ||
      state === null ||
      grantReason === null ||
      endReason === undefined ||
      createdAt === null
    ) {
      return null;
    }
    roles.push({
      role_grant_id: roleGrantId,
      account,
      role_code: roleCode,
      version,
      valid_from: validFrom,
      valid_to: validTo,
      state,
      grant_reason: grantReason,
      end_reason: endReason,
      created_at: createdAt,
    });
  }

  const candidates: VendorFinanceGlobalRoleCandidateItem[] = [];
  for (const rawCand of value.candidates) {
    if (
      !isRecord(rawCand) ||
      !exactKeys(rawCand, ["account", "next_version", "has_open_role"])
    ) {
      return null;
    }
    const account = projectAccountSummary(rawCand.account);
    const nextVersion = posInt(rawCand.next_version);
    const hasOpenRole = boolVal(rawCand.has_open_role);
    if (account === null || nextVersion === null || hasOpenRole === null) {
      return null;
    }
    candidates.push({ account, next_version: nextVersion, has_open_role: hasOpenRole });
  }

  return {
    authorization_date: authorizationDate,
    page,
    page_size: pageSize,
    total,
    has_more: hasMore,
    roles,
    candidates,
  };
}

export function projectAssignGlobalRoleMutation(
  value: unknown,
): VendorFinanceAssignGlobalRoleResponse | null {
  if (
    !isRecord(value) ||
    !exactKeys(value, ["role_grant_id", "account_ref", "role_code", "version", "replayed"])
  ) {
    return null;
  }
  const roleGrantId = uuidStr(value.role_grant_id);
  const accountRef = uuidStr(value.account_ref);
  const roleCode = globalRoleVal(value.role_code);
  const version = posInt(value.version);
  const replayed = boolVal(value.replayed);
  if (
    roleGrantId === null ||
    accountRef === null ||
    roleCode === null ||
    version === null ||
    replayed === null
  ) {
    return null;
  }
  return {
    role_grant_id: roleGrantId,
    account_ref: accountRef,
    role_code: roleCode,
    version,
    replayed,
  };
}

export function projectEndGlobalRoleMutation(
  value: unknown,
): VendorFinanceEndGlobalRoleResponse | null {
  if (
    !isRecord(value) ||
    !exactKeys(value, ["role_grant_id", "account_ref", "valid_to", "replayed"])
  ) {
    return null;
  }
  const roleGrantId = uuidStr(value.role_grant_id);
  const accountRef = uuidStr(value.account_ref);
  const validTo = dateStr(value.valid_to);
  const replayed = boolVal(value.replayed);
  if (roleGrantId === null || accountRef === null || validTo === null || replayed === null) {
    return null;
  }
  return {
    role_grant_id: roleGrantId,
    account_ref: accountRef,
    valid_to: validTo,
    replayed,
  };
}

export type VendorFinanceBatchPreviewRow = {
  row_index: number;
  row_number: number;
  valid: boolean;
  error_code: string | null;
  error_message: string | null;
  partner_kind: VendorFinancePartnerKind | null;
  partner_id: string | null;
  partner_display_name: string | null;
  tax_type?: VendorFinanceTaxType | null;
  tax_rate_bps?: number | null;
  tax_amount_minor?: string | null;
  tax_signed_delta_minor?: string | null;
  project_id: string | null;
  project_display_name: string | null;
  period_id: string | null;
  period_code: string | null;
  period_label: string | null;
  responsible_accountant_user_id: string | null;
  responsible_accountant_display_name: string | null;
  contract_type: ClassifiedVendorFinanceContractType | null;
  entry_type: NormalVendorFinanceEntryType | null;
  amount_minor: string | null;
  effective_date: string | null;
  due_date: string | null;
  reference_document_no: string | null;
  reason: string | null;
  balance_before_minor: string | null;
  balance_delta_minor: string | null;
  balance_after_minor: string | null;
  projected_sequence: number | null;
  existing_subledger: boolean;
};

export type VendorFinanceBatchPreviewError = {
  row_index: number;
  row_number: number;
  error_code: string;
  error_message: string;
};

export type VendorFinanceBatchPreviewResponse = {
  total_rows: number;
  valid_rows: number;
  invalid_rows: number;
  can_commit: boolean;
  total_positive_minor: string;
  total_negative_minor: string;
  net_delta_minor: string;
  total_tax_minor?: string;
  rows: readonly VendorFinanceBatchPreviewRow[];
  errors: readonly VendorFinanceBatchPreviewError[];
};

export type VendorFinanceBatchRecordResponse = {
  batch_id: string;
  entry_count: number;
  total_positive_minor: string;
  total_negative_minor: string;
  net_delta_minor: string;
  total_tax_minor?: string;
  entries: readonly VendorFinanceEntryProjection[];
  replayed: boolean;
};

function nullableBatchRawStr(value: unknown): string | null | undefined {
  if (value === null) return null;
  return typeof value === "string" ? value : undefined;
}

export function projectVendorFinanceBatchPreviewResponse(
  value: unknown,
): VendorFinanceBatchPreviewResponse | null {
  if (
    !isRecord(value) ||
    !requiredAndOptionalKeysOnly(
      value,
      [
        "total_rows",
        "valid_rows",
        "invalid_rows",
        "can_commit",
        "total_positive_minor",
        "total_negative_minor",
        "net_delta_minor",
        "rows",
        "errors",
      ],
      ["total_tax_minor"],
    ) ||
    !Array.isArray(value.rows) ||
    !Array.isArray(value.errors)
  ) {
    return null;
  }

  const totalRows = posInt(value.total_rows);
  const validRows = nonNegInt(value.valid_rows);
  const invalidRows = nonNegInt(value.invalid_rows);
  const canCommit = boolVal(value.can_commit);
  const totalPositive = nonNegativeMoneyStr(value.total_positive_minor);
  const totalNegative = nonNegativeMoneyStr(value.total_negative_minor);
  const netDelta = signedMoneyStr(value.net_delta_minor);
  const hasTotalTax = "total_tax_minor" in value;
  const totalTax = hasTotalTax ? signedMoneyStr(value.total_tax_minor) : undefined;

  if (
    totalRows === null ||
    validRows === null ||
    invalidRows === null ||
    canCommit === null ||
    totalPositive === null ||
    totalNegative === null ||
    netDelta === null ||
    (hasTotalTax && totalTax === null)
  ) {
    return null;
  }

  const rows: VendorFinanceBatchPreviewRow[] = [];
  for (const rawRow of value.rows) {
    if (
      !isRecord(rawRow) ||
      !requiredAndOptionalKeysOnly(
        rawRow,
        [
          "row_index",
          "row_number",
          "valid",
          "error_code",
          "error_message",
          "partner_kind",
          "partner_id",
          "partner_display_name",
          "project_id",
          "project_display_name",
          "period_id",
          "period_code",
          "period_label",
          "responsible_accountant_user_id",
          "responsible_accountant_display_name",
          "contract_type",
          "entry_type",
          "amount_minor",
          "effective_date",
          "due_date",
          "reference_document_no",
          "reason",
          "balance_before_minor",
          "balance_delta_minor",
          "balance_after_minor",
          "projected_sequence",
          "existing_subledger",
        ],
        ["tax_type", "tax_rate_bps", "tax_amount_minor", "tax_signed_delta_minor"],
      )
    ) {
      return null;
    }

    const rowIndex = nonNegInt(rawRow.row_index);
    const rowNumber = posInt(rawRow.row_number);
    const valid = boolVal(rawRow.valid);
    const errorCode = nullableBatchRawStr(rawRow.error_code);
    const errorMessage = nullableBatchRawStr(rawRow.error_message);
    const partnerKind =
      rawRow.partner_kind === null ? null : partnerKindVal(rawRow.partner_kind);
    const partnerId = nullableBatchRawStr(rawRow.partner_id);
    const partnerDisplayName = nullableBatchRawStr(rawRow.partner_display_name);
    const hasRowTaxType = "tax_type" in rawRow;
    const rowTaxType = hasRowTaxType ? nullableTaxTypeVal(rawRow.tax_type) : undefined;
    const hasRowTaxRate = "tax_rate_bps" in rawRow;
    const rowTaxRate = hasRowTaxRate
      ? rawRow.tax_rate_bps === null
        ? null
        : taxRateBpsVal(rawRow.tax_rate_bps)
      : undefined;
    const hasRowTaxAmount = "tax_amount_minor" in rawRow;
    const rowTaxAmount = hasRowTaxAmount
      ? rawRow.tax_amount_minor === null
        ? null
        : nonNegativeMoneyStr(rawRow.tax_amount_minor)
      : undefined;
    const hasRowTaxDelta = "tax_signed_delta_minor" in rawRow;
    const rowTaxDelta = hasRowTaxDelta
      ? rawRow.tax_signed_delta_minor === null
        ? null
        : signedMoneyStr(rawRow.tax_signed_delta_minor)
      : undefined;
    const projectId = nullableBatchRawStr(rawRow.project_id);
    const projectDisplayName = nullableBatchRawStr(rawRow.project_display_name);
    const periodId = nullableBatchRawStr(rawRow.period_id);
    const periodCode = nullableBatchRawStr(rawRow.period_code);
    const periodLabel = nullableBatchRawStr(rawRow.period_label);
    const acctId =
      rawRow.responsible_accountant_user_id === null
        ? null
        : uuidStr(rawRow.responsible_accountant_user_id);
    const acctName = nullableBatchRawStr(rawRow.responsible_accountant_display_name);
    const contractType =
      rawRow.contract_type === null
        ? null
        : classifiedContractTypeVal(rawRow.contract_type);
    const entryType =
      rawRow.entry_type === null
        ? null
        : typeof rawRow.entry_type === "string" &&
            (NORMAL_VENDOR_FINANCE_ENTRY_TYPES as readonly string[]).includes(rawRow.entry_type)
          ? (rawRow.entry_type as NormalVendorFinanceEntryType)
          : undefined;
    const amountMinor = nullableBatchRawStr(rawRow.amount_minor);
    const effectiveDate = nullableBatchRawStr(rawRow.effective_date);
    const dueDate = nullableBatchRawStr(rawRow.due_date);
    const refDocNo = nullableBatchRawStr(rawRow.reference_document_no);
    const reason = nullableBatchRawStr(rawRow.reason);
    const balanceBefore =
      rawRow.balance_before_minor === null ? null : signedMoneyStr(rawRow.balance_before_minor);
    const balanceDelta =
      rawRow.balance_delta_minor === null ? null : signedMoneyStr(rawRow.balance_delta_minor);
    const balanceAfter =
      rawRow.balance_after_minor === null ? null : signedMoneyStr(rawRow.balance_after_minor);
    const projectedSeq =
      rawRow.projected_sequence === null ? null : posInt(rawRow.projected_sequence);
    const existingSubledger = boolVal(rawRow.existing_subledger);

    if (
      rowIndex === null ||
      rowNumber === null ||
      valid === null ||
      errorCode === undefined ||
      errorMessage === undefined ||
      (partnerKind === null && rawRow.partner_kind !== null) ||
      partnerId === undefined ||
      partnerDisplayName === undefined ||
      (hasRowTaxType && rowTaxType === undefined) ||
      (hasRowTaxRate && rowTaxRate === null && rawRow.tax_rate_bps !== null) ||
      (hasRowTaxAmount && rowTaxAmount === null && rawRow.tax_amount_minor !== null) ||
      (hasRowTaxDelta && rowTaxDelta === null && rawRow.tax_signed_delta_minor !== null) ||
      projectId === undefined ||
      projectDisplayName === undefined ||
      periodId === undefined ||
      periodCode === undefined ||
      periodLabel === undefined ||
      (acctId === null && rawRow.responsible_accountant_user_id !== null) ||
      acctName === undefined ||
      (contractType === null && rawRow.contract_type !== null) ||
      entryType === undefined ||
      amountMinor === undefined ||
      effectiveDate === undefined ||
      dueDate === undefined ||
      refDocNo === undefined ||
      reason === undefined ||
      (balanceBefore === null && rawRow.balance_before_minor !== null) ||
      (balanceDelta === null && rawRow.balance_delta_minor !== null) ||
      (balanceAfter === null && rawRow.balance_after_minor !== null) ||
      (projectedSeq === null && rawRow.projected_sequence !== null) ||
      existingSubledger === null
    ) {
      return null;
    }

    rows.push({
      row_index: rowIndex,
      row_number: rowNumber,
      valid,
      error_code: errorCode,
      error_message: errorMessage,
      partner_kind: partnerKind,
      partner_id: partnerId,
      partner_display_name: partnerDisplayName,
      ...(hasRowTaxType && rowTaxType !== undefined ? { tax_type: rowTaxType } : {}),
      ...(hasRowTaxRate && rowTaxRate !== undefined ? { tax_rate_bps: rowTaxRate } : {}),
      ...(hasRowTaxAmount && rowTaxAmount !== undefined ? { tax_amount_minor: rowTaxAmount } : {}),
      ...(hasRowTaxDelta && rowTaxDelta !== undefined
        ? { tax_signed_delta_minor: rowTaxDelta }
        : {}),
      project_id: projectId,
      project_display_name: projectDisplayName,
      period_id: periodId,
      period_code: periodCode,
      period_label: periodLabel,
      responsible_accountant_user_id: acctId,
      responsible_accountant_display_name: acctName,
      contract_type: contractType,
      entry_type: entryType,
      amount_minor: amountMinor,
      effective_date: effectiveDate,
      due_date: dueDate,
      reference_document_no: refDocNo,
      reason,
      balance_before_minor: balanceBefore,
      balance_delta_minor: balanceDelta,
      balance_after_minor: balanceAfter,
      projected_sequence: projectedSeq,
      existing_subledger: existingSubledger,
    });
  }

  const errors: VendorFinanceBatchPreviewError[] = [];
  for (const rawErr of value.errors) {
    if (
      !isRecord(rawErr) ||
      !exactKeys(rawErr, ["row_index", "row_number", "error_code", "error_message"])
    ) {
      return null;
    }
    const rowIndex = nonNegInt(rawErr.row_index);
    const rowNumber = posInt(rawErr.row_number);
    const errorCode = nonEmptyStr(rawErr.error_code);
    const errorMessage = typeof rawErr.error_message === "string" ? rawErr.error_message : null;
    if (rowIndex === null || rowNumber === null || errorCode === null || errorMessage === null) {
      return null;
    }
    errors.push({
      row_index: rowIndex,
      row_number: rowNumber,
      error_code: errorCode,
      error_message: errorMessage,
    });
  }

  return {
    total_rows: totalRows,
    valid_rows: validRows,
    invalid_rows: invalidRows,
    can_commit: canCommit,
    total_positive_minor: totalPositive,
    total_negative_minor: totalNegative,
    net_delta_minor: netDelta,
    ...(hasTotalTax && totalTax !== null && totalTax !== undefined
      ? { total_tax_minor: totalTax }
      : {}),
    rows,
    errors,
  };
}

export function projectVendorFinanceBatchRecordResponse(
  value: unknown,
): VendorFinanceBatchRecordResponse | null {
  if (
    !isRecord(value) ||
    !requiredAndOptionalKeysOnly(
      value,
      [
        "batch_id",
        "entry_count",
        "total_positive_minor",
        "total_negative_minor",
        "net_delta_minor",
        "entries",
        "replayed",
      ],
      ["total_tax_minor"],
    ) ||
    !Array.isArray(value.entries)
  ) {
    return null;
  }

  const batchId = uuidStr(value.batch_id);
  const entryCount = posInt(value.entry_count);
  const totalPositive = nonNegativeMoneyStr(value.total_positive_minor);
  const totalNegative = nonNegativeMoneyStr(value.total_negative_minor);
  const netDelta = signedMoneyStr(value.net_delta_minor);
  const hasTotalTax = "total_tax_minor" in value;
  const totalTax = hasTotalTax ? signedMoneyStr(value.total_tax_minor) : undefined;
  const replayed = boolVal(value.replayed);

  if (
    batchId === null ||
    entryCount === null ||
    totalPositive === null ||
    totalNegative === null ||
    netDelta === null ||
    (hasTotalTax && totalTax === null) ||
    replayed === null
  ) {
    return null;
  }

  const entries: VendorFinanceEntryProjection[] = [];
  for (const rawEntry of value.entries) {
    const projected = projectVendorFinanceEntry(rawEntry);
    if (!projected) return null;
    entries.push(projected);
  }

  return {
    batch_id: batchId,
    entry_count: entryCount,
    total_positive_minor: totalPositive,
    total_negative_minor: totalNegative,
    net_delta_minor: netDelta,
    ...(hasTotalTax && totalTax !== null && totalTax !== undefined
      ? { total_tax_minor: totalTax }
      : {}),
    entries,
    replayed,
  };
}

export function projectTaxSettlement(value: unknown): VendorFinanceTaxSettlementProjection | null {
  if (
    !isRecord(value) ||
    !exactKeys(value, [
      "settlement_id",
      "document_no",
      "settlement_kind",
      "tax_type",
      "tax_payee_kind",
      "paid_date",
      "period_id",
      "period_code",
      "period_label",
      "entry_count",
      "entry_ids",
      "total_tax_amount_minor",
      "signed_tax_settled_minor",
      "reference_document_no",
      "reason",
      "reverses_settlement_id",
      "reverses_document_no",
      "reversed_by_settlement_id",
      "reversed_by_document_no",
      "created_by_display_name",
      "created_at",
    ]) ||
    !Array.isArray(value.entry_ids)
  ) {
    return null;
  }
  const settlementId = uuidStr(value.settlement_id);
  const documentNo =
    typeof value.document_no === "string" && TAX_DOCUMENT_NO_REGEX.test(value.document_no)
      ? value.document_no
      : null;
  const settlementKind =
    value.settlement_kind === "SETTLE" || value.settlement_kind === "REVERSAL"
      ? value.settlement_kind
      : null;
  const taxType = value.tax_type === "VAT" || value.tax_type === "TNCN" ? value.tax_type : null;
  const taxPayeeKind =
    value.tax_payee_kind === "PARTNER_VAT" || value.tax_payee_kind === "STATE_PIT"
      ? value.tax_payee_kind
      : null;
  const paidDate = dateStr(value.paid_date);
  const periodId = nullableUuidStr(value.period_id);
  const periodCode = nullableStr(value.period_code);
  const periodLabel = nullableStr(value.period_label);
  const entryCount = posInt(value.entry_count);
  const totalTaxMinor = positiveMoneyStr(value.total_tax_amount_minor);
  const signedSettledMinor = signedMoneyStr(value.signed_tax_settled_minor);
  const refDocNo = nullableStr(value.reference_document_no);
  const reason = nonEmptyStr(value.reason);
  const reversesId = nullableUuidStr(value.reverses_settlement_id);
  const reversesDoc = nullableTaxDocNoStr(value.reverses_document_no);
  const reversedById = nullableUuidStr(value.reversed_by_settlement_id);
  const reversedByDoc = nullableTaxDocNoStr(value.reversed_by_document_no);
  const createdBy = nonEmptyStr(value.created_by_display_name);
  const createdAt = nonEmptyStr(value.created_at);

  if (
    settlementId === null ||
    documentNo === null ||
    settlementKind === null ||
    taxType === null ||
    taxPayeeKind === null ||
    paidDate === null ||
    periodId === undefined ||
    periodCode === undefined ||
    periodLabel === undefined ||
    entryCount === null ||
    totalTaxMinor === null ||
    signedSettledMinor === null ||
    refDocNo === undefined ||
    reason === null ||
    reversesId === undefined ||
    reversesDoc === undefined ||
    reversedById === undefined ||
    reversedByDoc === undefined ||
    createdBy === null ||
    createdAt === null
  ) {
    return null;
  }

  const entryIds: string[] = [];
  for (const rawId of value.entry_ids) {
    const eid = uuidStr(rawId);
    if (!eid) return null;
    entryIds.push(eid);
  }
  if (entryIds.length !== entryCount) return null;

  return {
    settlement_id: settlementId,
    document_no: documentNo,
    settlement_kind: settlementKind,
    tax_type: taxType,
    tax_payee_kind: taxPayeeKind,
    paid_date: paidDate,
    period_id: periodId,
    period_code: periodCode,
    period_label: periodLabel,
    entry_count: entryCount,
    entry_ids: entryIds,
    total_tax_amount_minor: totalTaxMinor,
    signed_tax_settled_minor: signedSettledMinor,
    reference_document_no: refDocNo,
    reason,
    reverses_settlement_id: reversesId,
    reverses_document_no: reversesDoc,
    reversed_by_settlement_id: reversedById,
    reversed_by_document_no: reversedByDoc,
    created_by_display_name: createdBy,
    created_at: createdAt,
  };
}

export function projectSettleTaxEntriesMutation(
  value: unknown,
): VendorFinanceSettleTaxEntriesResponse | null {
  if (
    !isRecord(value) ||
    !exactKeys(value, ["settlement", "entries", "replayed"]) ||
    !Array.isArray(value.entries)
  ) {
    return null;
  }
  const settlement = projectTaxSettlement(value.settlement);
  const replayed = boolVal(value.replayed);
  if (!settlement || replayed === null) return null;
  const entries: VendorFinanceEntryProjection[] = [];
  for (const rawEntry of value.entries) {
    const projected = projectVendorFinanceEntry(rawEntry);
    if (!projected) return null;
    entries.push(projected);
  }
  return { settlement, entries, replayed };
}

export function projectReverseTaxSettlementMutation(
  value: unknown,
): VendorFinanceReverseTaxSettlementResponse | null {
  if (
    !isRecord(value) ||
    !exactKeys(value, ["reversal_settlement", "reversed_settlement", "entries", "replayed"]) ||
    !Array.isArray(value.entries)
  ) {
    return null;
  }
  const reversal = projectTaxSettlement(value.reversal_settlement);
  const reversed = projectTaxSettlement(value.reversed_settlement);
  const replayed = boolVal(value.replayed);
  if (!reversal || !reversed || replayed === null) return null;
  const entries: VendorFinanceEntryProjection[] = [];
  for (const rawEntry of value.entries) {
    const projected = projectVendorFinanceEntry(rawEntry);
    if (!projected) return null;
    entries.push(projected);
  }
  return {
    reversal_settlement: reversal,
    reversed_settlement: reversed,
    entries,
    replayed,
  };
}

export function projectTaxLedgerItemsList(
  value: unknown,
): VendorFinanceTaxLedgerItemsResponse | null {
  if (
    !isRecord(value) ||
    !exactKeys(value, ["authorization_date", "summary", "items"]) ||
    !isRecord(value.summary) ||
    !exactKeys(value.summary, [
      "unpaid_total_minor",
      "unpaid_vat_minor",
      "unpaid_tncn_minor",
      "paid_total_minor",
      "paid_vat_minor",
      "paid_tncn_minor",
      "unpaid_count",
      "paid_count",
    ]) ||
    !Array.isArray(value.items)
  ) {
    return null;
  }
  const authorizationDate = dateStr(value.authorization_date);
  const s = value.summary;
  const unpaidTotal = nonNegativeMoneyStr(s.unpaid_total_minor);
  const unpaidVat = nonNegativeMoneyStr(s.unpaid_vat_minor);
  const unpaidTncn = nonNegativeMoneyStr(s.unpaid_tncn_minor);
  const paidTotal = nonNegativeMoneyStr(s.paid_total_minor);
  const paidVat = nonNegativeMoneyStr(s.paid_vat_minor);
  const paidTncn = nonNegativeMoneyStr(s.paid_tncn_minor);
  const unpaidCount = nonNegInt(s.unpaid_count);
  const paidCount = nonNegInt(s.paid_count);
  if (
    authorizationDate === null ||
    unpaidTotal === null ||
    unpaidVat === null ||
    unpaidTncn === null ||
    paidTotal === null ||
    paidVat === null ||
    paidTncn === null ||
    unpaidCount === null ||
    paidCount === null
  ) {
    return null;
  }

  const items: VendorFinanceTaxLedgerItem[] = [];
  for (const rawItem of value.items) {
    if (
      !isRecord(rawItem) ||
      !exactKeys(rawItem, [
        "entry_id",
        "document_no",
        "entry_type",
        "partner_kind",
        "partner_id",
        "partner_display_name",
        "project_id",
        "project_display_name",
        "contract_type",
        "period_id",
        "period_code",
        "period_label",
        "effective_date",
        "base_amount_minor",
        "tax_type",
        "tax_payee_kind",
        "tax_rate_bps",
        "tax_amount_minor",
        "tax_settlement_status",
        "tax_paid_date",
        "tax_settlement_id",
        "tax_settlement_document_no",
        "reference_document_no",
        "reason",
        "can_settle_tax",
        "can_reverse_tax_settlement",
      ])
    ) {
      return null;
    }
    const entryId = uuidStr(rawItem.entry_id);
    const documentNo =
      typeof rawItem.document_no === "string" && DOCUMENT_NO_REGEX.test(rawItem.document_no)
        ? rawItem.document_no
        : null;
    const entryType =
      typeof rawItem.entry_type === "string" &&
      (VENDOR_FINANCE_ENTRY_TYPES as readonly string[]).includes(rawItem.entry_type)
        ? (rawItem.entry_type as VendorFinanceEntryType)
        : null;
    const partnerKind = partnerKindVal(rawItem.partner_kind);
    const partnerId = isCanonicalVendorId(rawItem.partner_id) ? rawItem.partner_id : null;
    const partnerName = nonEmptyStr(rawItem.partner_display_name);
    const projectId =
      rawItem.project_id === null
        ? null
        : isCanonicalProjectId(rawItem.project_id)
          ? rawItem.project_id
          : undefined;
    const projectName = nullableStr(rawItem.project_display_name);
    const contractType = contractTypeVal(rawItem.contract_type);
    const periodId = nullableUuidStr(rawItem.period_id);
    const periodCode = nullableStr(rawItem.period_code);
    const periodLabel = nullableStr(rawItem.period_label);
    const effectiveDate = dateStr(rawItem.effective_date);
    const baseAmount = positiveMoneyStr(rawItem.base_amount_minor);
    const taxType =
      rawItem.tax_type === "VAT" || rawItem.tax_type === "TNCN" ? rawItem.tax_type : null;
    const taxPayeeKind =
      rawItem.tax_payee_kind === "PARTNER_VAT" || rawItem.tax_payee_kind === "STATE_PIT"
        ? rawItem.tax_payee_kind
        : null;
    const taxRate = taxRateBpsVal(rawItem.tax_rate_bps);
    const taxAmount = positiveMoneyStr(rawItem.tax_amount_minor);
    const settlementStatus =
      rawItem.tax_settlement_status === "UNPAID" || rawItem.tax_settlement_status === "PAID"
        ? rawItem.tax_settlement_status
        : null;
    const taxPaidDate = nullableDateStr(rawItem.tax_paid_date);
    const settlementId = nullableUuidStr(rawItem.tax_settlement_id);
    const settlementDocNo = nullableTaxDocNoStr(rawItem.tax_settlement_document_no);
    const refDocNo = nullableStr(rawItem.reference_document_no);
    const reason = nonEmptyStr(rawItem.reason);
    const canSettle = boolVal(rawItem.can_settle_tax);
    const canReverse = boolVal(rawItem.can_reverse_tax_settlement);

    if (
      entryId === null ||
      documentNo === null ||
      entryType === null ||
      partnerKind === null ||
      partnerId === null ||
      partnerName === null ||
      projectId === undefined ||
      projectName === undefined ||
      contractType === null ||
      periodId === undefined ||
      periodCode === undefined ||
      periodLabel === undefined ||
      effectiveDate === null ||
      baseAmount === null ||
      taxType === null ||
      taxPayeeKind === null ||
      taxRate === null ||
      taxAmount === null ||
      settlementStatus === null ||
      taxPaidDate === undefined ||
      settlementId === undefined ||
      settlementDocNo === undefined ||
      refDocNo === undefined ||
      reason === null ||
      canSettle === null ||
      canReverse === null
    ) {
      return null;
    }

    items.push({
      entry_id: entryId,
      document_no: documentNo,
      entry_type: entryType,
      partner_kind: partnerKind,
      partner_id: partnerId,
      partner_display_name: partnerName,
      project_id: projectId,
      project_display_name: projectName,
      contract_type: contractType,
      period_id: periodId,
      period_code: periodCode,
      period_label: periodLabel,
      effective_date: effectiveDate,
      base_amount_minor: baseAmount,
      tax_type: taxType,
      tax_payee_kind: taxPayeeKind,
      tax_rate_bps: taxRate,
      tax_amount_minor: taxAmount,
      tax_settlement_status: settlementStatus,
      tax_paid_date: taxPaidDate,
      tax_settlement_id: settlementId,
      tax_settlement_document_no: settlementDocNo,
      reference_document_no: refDocNo,
      reason,
      can_settle_tax: canSettle,
      can_reverse_tax_settlement: canReverse,
    });
  }

  return {
    authorization_date: authorizationDate,
    summary: {
      unpaid_total_minor: unpaidTotal,
      unpaid_vat_minor: unpaidVat,
      unpaid_tncn_minor: unpaidTncn,
      paid_total_minor: paidTotal,
      paid_vat_minor: paidVat,
      paid_tncn_minor: paidTncn,
      unpaid_count: unpaidCount,
      paid_count: paidCount,
    },
    items,
  };
}

export function projectBodTaxBacklogSummary(
  value: unknown,
): VendorFinanceBodTaxBacklogSummary | null {
  if (
    !isRecord(value) ||
    !exactKeys(value, [
      "unpaid_tax_total_minor",
      "unpaid_vat_minor",
      "unpaid_tncn_minor",
      "unpaid_entry_count",
      "partners_with_unpaid_tax_count",
    ])
  ) {
    return null;
  }
  const unpaidTotal = nonNegInt(value.unpaid_tax_total_minor);
  const unpaidVat = nonNegInt(value.unpaid_vat_minor);
  const unpaidTncn = nonNegInt(value.unpaid_tncn_minor);
  const entryCount = nonNegInt(value.unpaid_entry_count);
  const partnerCount = nonNegInt(value.partners_with_unpaid_tax_count);
  if (
    unpaidTotal === null ||
    unpaidVat === null ||
    unpaidTncn === null ||
    entryCount === null ||
    partnerCount === null
  ) {
    return null;
  }
  return {
    unpaid_tax_total_minor: unpaidTotal,
    unpaid_vat_minor: unpaidVat,
    unpaid_tncn_minor: unpaidTncn,
    unpaid_entry_count: entryCount,
    partners_with_unpaid_tax_count: partnerCount,
  };
}
